/**
 * Auth module — register, login, session management, Sleeper token encryption.
 *
 * Passwords:  PBKDF2-SHA-256, 100k iterations, random salt.
 * Token enc:  AES-256-GCM with TOKEN_ENCRYPTION_KEY Worker secret (base64 32 bytes).
 * Sessions:   random 64-char hex token stored in D1, set as HttpOnly cookie sh_session.
 * ESPN:       espn_s2 is stored AES-256-GCM encrypted with the same key
 *             (sealSecret / openSecret, "enc:v1:" prefix in the existing column).
 * Email:      6-digit OTP for signup verification, a single-use emailed link for
 *             password reset. Sent with Cloudflare Email Service (the EMAIL
 *             send_email binding — no API key). Admin gets notified on every
 *             account created/deleted.
 */

const SESSION_TTL    = 30 * 24 * 60 * 60;      // seconds
const SESSION_TTL_MS = SESSION_TTL * 1000;

const OTP_TTL_MS       = 15 * 60 * 1000;  // code validity window
const OTP_RESEND_MS    = 45 * 1000;       // min gap between sends
const OTP_MAX_ATTEMPTS = 5;

// password_hash of an account created through Google sign-in: never a valid hash.
export const OAUTH_NO_PASSWORD = '!';

const RESET_TTL_MS = 30 * 60 * 1000;      // reset link validity window
const RESET_PAGE   = 'https://helper.ffhistorian.com/reset-password';

const CORS = {
  'Access-Control-Allow-Origin':  '*',
  'Access-Control-Allow-Methods': 'GET, POST, PATCH, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

// ── Password ──────────────────────────────────────────────────────────────────

function validatePassword(pw) {
  if (!pw || pw.length < 12)    return 'Password must be at least 12 characters';
  if (!/[A-Z]/.test(pw))        return 'Password must contain an uppercase letter';
  if (!/[a-z]/.test(pw))        return 'Password must contain a lowercase letter';
  if (!/[0-9]/.test(pw))        return 'Password must contain a number';
  if (!/[^A-Za-z0-9]/.test(pw)) return 'Password must contain a symbol';
  return null;
}

async function hashPassword(password) {
  const salt   = crypto.getRandomValues(new Uint8Array(32));
  const saltB64 = btoa(String.fromCharCode(...salt));
  const keyMat = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits   = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: 100000, hash: 'SHA-256' }, keyMat, 256);
  return { hash: btoa(String.fromCharCode(...new Uint8Array(bits))), salt: saltB64 };
}

async function verifyPassword(password, storedHash, storedSalt) {
  const salt   = Uint8Array.from(atob(storedSalt), c => c.charCodeAt(0));
  const keyMat = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits   = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt, iterations: 100000, hash: 'SHA-256' }, keyMat, 256);
  return btoa(String.fromCharCode(...new Uint8Array(bits))) === storedHash;
}

// ── Token encryption ──────────────────────────────────────────────────────────

async function importEncKey(secret) {
  const raw = Uint8Array.from(atob(secret), c => c.charCodeAt(0));
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

async function encryptToken(token, secret) {
  const key = await importEncKey(secret);
  const iv  = crypto.getRandomValues(new Uint8Array(12));
  const enc = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(token));
  return {
    enc: btoa(String.fromCharCode(...new Uint8Array(enc))),
    iv:  btoa(String.fromCharCode(...iv)),
  };
}

export async function decryptStoredToken(encB64, ivB64, secret) {
  const key = await importEncKey(secret);
  const enc = Uint8Array.from(atob(encB64), c => c.charCodeAt(0));
  const iv  = Uint8Array.from(atob(ivB64),  c => c.charCodeAt(0));
  const dec = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, enc);
  return new TextDecoder().decode(dec);
}

// ── Stored secrets (ESPN espn_s2) ─────────────────────────────────────────────
// One column holds "enc:v1:{iv}:{ciphertext}". A value without the prefix is a
// row written before encryption existed: openSecret returns it as-is so nothing
// breaks, and encryptLegacyEspnRows() rewrites those rows.

const SEALED_PREFIX = 'enc:v1:';

export async function sealSecret(value, env) {
  const { enc, iv } = await encryptToken(String(value), env.TOKEN_ENCRYPTION_KEY);
  return `${SEALED_PREFIX}${iv}:${enc}`;
}

export async function openSecret(stored, env) {
  if (!stored) return '';
  if (!stored.startsWith(SEALED_PREFIX)) return stored;
  const [iv, enc] = stored.slice(SEALED_PREFIX.length).split(':');
  return decryptStoredToken(enc, iv, env.TOKEN_ENCRYPTION_KEY);
}

// Encrypts every espn_s2 still stored in plain text. Safe to run repeatedly:
// the daily cron calls it, and so does POST /api/auth/admin/encrypt-espn.
export async function encryptLegacyEspnRows(env) {
  const { results } = await env.DB.prepare(
    `SELECT user_id, espn_s2 FROM espn_settings
     WHERE espn_s2 IS NOT NULL AND espn_s2 != '' AND espn_s2 NOT LIKE '${SEALED_PREFIX}%'`
  ).all();
  for (const row of results) {
    const sealed = await sealSecret(row.espn_s2, env);
    // Only overwrite the exact value read, so a save racing this can't be clobbered.
    await env.DB.prepare('UPDATE espn_settings SET espn_s2 = ? WHERE user_id = ? AND espn_s2 = ?')
      .bind(sealed, row.user_id, row.espn_s2).run();
  }
  return results.length;
}

// ── Email sending (Cloudflare Email Service) ──────────────────────────────────
// env.EMAIL is the send_email binding in wrangler.toml; ffhistorian.com is
// onboarded for Email Sending, so any @ffhistorian.com sender works.

async function sendMail(env, { to, subject, html, text }) {
  await env.EMAIL.send({ to, from: { email: 'noreply@ffhistorian.com', name: 'League Assist' }, subject, html, text });
}

export async function notifyAdmin(env, subject, text) {
  if (!env.ADMIN_EMAIL) { console.warn('notifyAdmin skipped: ADMIN_EMAIL secret not set'); return; }
  try {
    await env.EMAIL.send({
      to: env.ADMIN_EMAIL, from: { email: 'alerts@ffhistorian.com', name: 'League Assist' },
      subject, text, html: `<p>${text}</p>`,
    });
  } catch (e) {
    console.error('notifyAdmin failed:', e.code, e);
  }
}

// ── One-time passcodes (email verification) ──────────────────────────────────

function generateOtp() {
  const n = crypto.getRandomValues(new Uint32Array(1))[0] % 1000000;
  return String(n).padStart(6, '0');
}

async function hashOtp(code) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(code));
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

function otpEmailHtml(heading, code) {
  return `<div style="font-family:Georgia,serif;max-width:480px">
    <h2>${heading}</h2>
    <p style="font-size:28px;font-weight:bold;letter-spacing:4px;">${code}</p>
    <p>This code expires in 15 minutes.</p>
  </div>`;
}

function otpEmailText(heading, code) {
  return `${heading}\n\nYour code: ${code}\n\nThis code expires in 15 minutes.`;
}

// Upserts a fresh code into `table` for `userId` and emails it, unless one was
// already sent within OTP_RESEND_MS (in which case it's a no-op — the previous
// code is still valid). Returns true if a new code was actually sent.
async function issueOtp(env, table, userId, email, heading) {
  const existing = await env.DB.prepare(`SELECT sent_at FROM ${table} WHERE user_id = ?`).bind(userId).first();
  const now = Date.now();
  if (existing && now - existing.sent_at < OTP_RESEND_MS) return false;

  const code     = generateOtp();
  const codeHash = await hashOtp(code);
  await env.DB.prepare(
    `INSERT INTO ${table} (user_id, code_hash, expires_at, attempts, sent_at) VALUES (?, ?, ?, 0, ?)
     ON CONFLICT(user_id) DO UPDATE SET code_hash = excluded.code_hash, expires_at = excluded.expires_at, attempts = 0, sent_at = excluded.sent_at`
  ).bind(userId, codeHash, now + OTP_TTL_MS, now).run();

  await sendMail(env, {
    to: email,
    subject: heading,
    html: otpEmailHtml(heading, code),
    text: otpEmailText(heading, code),
  });
  return true;
}

// Validates `code` against the pending row in `table` for `userId`. Returns an
// error message string on failure, or null on success (and consumes the row).
async function checkOtp(env, table, userId, code) {
  const row = await env.DB.prepare(`SELECT * FROM ${table} WHERE user_id = ?`).bind(userId).first();
  if (!row) return 'No pending code — request a new one';
  if (row.attempts >= OTP_MAX_ATTEMPTS) return 'Too many attempts — request a new code';
  if (Date.now() > row.expires_at) return 'Code expired — request a new one';

  const hash = await hashOtp(String(code || '').trim());
  if (hash !== row.code_hash) {
    await env.DB.prepare(`UPDATE ${table} SET attempts = attempts + 1 WHERE user_id = ?`).bind(userId).run();
    return 'Incorrect code';
  }
  await env.DB.prepare(`DELETE FROM ${table} WHERE user_id = ?`).bind(userId).run();
  return null;
}

// ── Account deletion ───────────────────────────────────────────────────────────

async function deleteUserAccount(userId, env) {
  const user = await env.DB.prepare('SELECT email FROM users WHERE id = ?').bind(userId).first();
  if (!user) return null;
  await env.DB.batch([
    env.DB.prepare('DELETE FROM league_preferences WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM scoreboard_favorites WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM commish_leagues WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM commish_bylaws WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM commish_dues WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM playoff_pool_members WHERE user_id = ?').bind(userId),
    // Their pools keep running for everyone else; the commissioner code still works
    env.DB.prepare('UPDATE playoff_pools SET owner_user_id = NULL WHERE owner_user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM espn_settings WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM mfl_settings WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM yahoo_settings WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM roi_seasons WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM roi_leagues WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM user_rankings WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM user_tier_picks WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM user_rankings_meta WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM ranking_values WHERE owner_user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM named_ranking_players WHERE set_id IN (SELECT id FROM named_ranking_sets WHERE owner_user_id = ?)').bind(userId),
    env.DB.prepare('DELETE FROM named_ranking_set_shares WHERE set_id IN (SELECT id FROM named_ranking_sets WHERE owner_user_id = ?) OR shared_with_user_id = ?').bind(userId, userId),
    env.DB.prepare('DELETE FROM named_ranking_sets WHERE owner_user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM user_rankings_shares WHERE owner_user_id = ? OR shared_with_user_id = ?').bind(userId, userId),
    env.DB.prepare('DELETE FROM player_projections WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM team_projections WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM scoring_presets WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM player_projection_scores WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM email_verifications WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM password_resets WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM user_identities WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM user_activity WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM users WHERE id = ?').bind(userId),
  ]);
  // Going Once auctions keep running for everyone else. Apart from the batch above,
  // so these tables can never stop an account from being deleted.
  await env.DB.batch([
    env.DB.prepare('DELETE FROM auction_members WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM auction_invites WHERE email = ?').bind(user.email.toLowerCase()),
    env.DB.prepare('UPDATE auctions SET owner_user_id = NULL WHERE owner_user_id = ?').bind(userId),
  ]).catch(e => console.warn('[delete account] auctions:', e.message));
  return user.email;
}

// ── Session helpers ───────────────────────────────────────────────────────────

export function randomHex(bytes = 32) {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), b => b.toString(16).padStart(2, '0')).join('');
}

function getSessionId(request) {
  const cookie = request.headers.get('Cookie') || '';
  const match  = cookie.match(/(?:^|;\s*)sh_session=([^;]+)/);
  return match ? match[1] : null;
}

export async function getAuthUser(request, env) {
  const sessionId = getSessionId(request);
  if (!sessionId) return null;
  const row = await env.DB.prepare(
    `SELECT s.user_id, s.expires_at, u.email, u.name, u.sleeper_username, u.token_enc, u.token_iv, u.is_admin
     FROM sessions s JOIN users u ON s.user_id = u.id WHERE s.id = ?`
  ).bind(sessionId).first();
  if (!row) return null;
  if (row.expires_at < Date.now()) {
    await env.DB.prepare('DELETE FROM sessions WHERE id = ?').bind(sessionId).run();
    return null;
  }
  await touchActivity(row.user_id, env, false);
  return row;
}

// ── Last sign-in / last seen (user_activity, shown on the Site Lead page) ──────
// "Seen" = any signed-in request to this worker (every page on every site asks
// /api/auth/me, so that covers them all). Written at most once per
// ACTIVITY_EVERY_MS per user: the isolate remembers its last write, and the SQL
// guard stops a write when another isolate already made one. Never allowed to
// break sign-in — a failure (table not created yet) is ignored.
const ACTIVITY_EVERY_MS = 5 * 60 * 1000;
const _activityTouched = new Map();
async function touchActivity(userId, env, login) {
  const now = Date.now();
  if (!login && now - (_activityTouched.get(userId) || 0) < ACTIVITY_EVERY_MS) return;
  _activityTouched.set(userId, now);
  try {
    if (login) {
      await env.DB.prepare(
        `INSERT INTO user_activity (user_id, last_login_at, last_seen_at) VALUES (?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET last_login_at = excluded.last_login_at, last_seen_at = excluded.last_seen_at`
      ).bind(userId, now, now).run();
    } else {
      await env.DB.prepare(
        `INSERT INTO user_activity (user_id, last_seen_at) VALUES (?, ?)
         ON CONFLICT(user_id) DO UPDATE SET last_seen_at = excluded.last_seen_at
         WHERE user_activity.last_seen_at IS NULL OR user_activity.last_seen_at < ?`
      ).bind(userId, now, now - ACTIVITY_EVERY_MS).run();
    }
  } catch (e) {
    console.warn('[activity]', e.message);
  }
}

// ── Response helpers ──────────────────────────────────────────────────────────

function jsonRes(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json;charset=UTF-8', ...extra },
  });
}

function errRes(msg, status = 400) {
  return jsonRes({ error: msg }, status);
}

// ── Session creation ──────────────────────────────────────────────────────────

export async function createSession(userId, env) {
  const id = randomHex(32);
  await env.DB.prepare('INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)')
    .bind(id, userId, Date.now() + SESSION_TTL_MS).run();
  await touchActivity(userId, env, true);
  return `sh_session=${id}; HttpOnly; Secure; SameSite=Strict; Domain=.ffhistorian.com; Max-Age=${SESSION_TTL}; Path=/`;
}

// ── Route handlers ────────────────────────────────────────────────────────────

async function register(request, env) {
  let body;
  try { body = await request.json(); } catch { return errRes('Invalid JSON'); }
  const { email, password } = body ?? {};
  if (!email || !String(email).includes('@')) return errRes('Valid email required');
  const normalizedEmail = String(email).toLowerCase();

  const pwErr = validatePassword(password);
  if (pwErr) return errRes(pwErr);

  const existing = await env.DB.prepare('SELECT id, email_verified FROM users WHERE email = ?')
    .bind(normalizedEmail).first();
  if (existing && existing.email_verified) return errRes('An account with that email already exists');

  const { hash, salt } = await hashPassword(String(password));
  const userId = existing ? existing.id : randomHex(16);

  if (existing) {
    // Unverified account from an abandoned signup — restart it with the new password.
    await env.DB.prepare('UPDATE users SET password_hash = ?, password_salt = ? WHERE id = ?')
      .bind(hash, salt, userId).run();
  } else {
    await env.DB.prepare(
      'INSERT INTO users (id, email, password_hash, password_salt, created_at, email_verified) VALUES (?, ?, ?, ?, ?, 0)'
    ).bind(userId, normalizedEmail, hash, salt, Date.now()).run();
  }

  try {
    await issueOtp(env, 'email_verifications', userId, normalizedEmail, 'Verify your email');
  } catch (e) {
    return errRes('Could not send the verification email — try again shortly', 502);
  }

  return jsonRes({ ok: true, needsVerification: true, email: normalizedEmail });
}

async function login(request, env) {
  let body;
  try { body = await request.json(); } catch { return errRes('Invalid JSON'); }
  const { email, password } = body ?? {};
  if (!email || !password) return errRes('Email and password required');

  const user = await env.DB.prepare('SELECT * FROM users WHERE email = ?')
    .bind(String(email).toLowerCase()).first();
  if (!user) return errRes('Invalid email or password');
  const ok = await verifyPassword(String(password), user.password_hash, user.password_salt);
  if (!ok) return errRes('Invalid email or password');

  if (!user.email_verified) {
    try {
      await issueOtp(env, 'email_verifications', user.id, user.email, 'Verify your email');
    } catch (e) {
      return errRes('Could not send the verification email — try again shortly', 502);
    }
    return jsonRes({ ok: true, needsVerification: true, email: user.email });
  }

  const cookie = await createSession(user.id, env);
  return jsonRes({ ok: true, user: { email: user.email, name: user.name || null, sleeper_username: user.sleeper_username, is_admin: !!user.is_admin } }, 200, { 'Set-Cookie': cookie });
}

async function verifyEmail(request, env) {
  let body;
  try { body = await request.json(); } catch { return errRes('Invalid JSON'); }
  const { email, code } = body ?? {};
  if (!email || !code) return errRes('Email and code required');

  const user = await env.DB.prepare('SELECT * FROM users WHERE email = ?')
    .bind(String(email).toLowerCase()).first();
  if (!user) return errRes('Invalid email or code');

  const err = await checkOtp(env, 'email_verifications', user.id, code);
  if (err) return errRes(err);

  await env.DB.prepare('UPDATE users SET email_verified = 1 WHERE id = ?').bind(user.id).run();
  await notifyAdmin(env, 'New account registered', `New sleeper-helper account registered: ${user.email}`);
  const cookie = await createSession(user.id, env);
  return jsonRes({ ok: true, user: { email: user.email, name: user.name || null, sleeper_username: user.sleeper_username, is_admin: !!user.is_admin } }, 200, { 'Set-Cookie': cookie });
}

async function resendCode(request, env) {
  let body;
  try { body = await request.json(); } catch { return errRes('Invalid JSON'); }
  const { email } = body ?? {};
  if (!email) return errRes('Email required');

  const user = await env.DB.prepare('SELECT id, email, email_verified FROM users WHERE email = ?')
    .bind(String(email).toLowerCase()).first();
  if (!user || user.email_verified) return jsonRes({ ok: true }); // don't leak account state

  try {
    const sent = await issueOtp(env, 'email_verifications', user.id, user.email, 'Verify your email');
    if (!sent) return errRes('Please wait a bit before requesting another code');
  } catch (e) {
    return errRes('Could not send the verification email — try again shortly', 502);
  }
  return jsonRes({ ok: true });
}

// Emails a single-use reset link. password_resets holds one row per user:
// code_hash is the SHA-256 of the link's token, so the database alone can't
// produce a working link. The token rides in the URL fragment, which browsers
// never send to a server, so it stays out of request logs and Referer headers.
async function forgotPassword(request, env) {
  let body;
  try { body = await request.json(); } catch { return errRes('Invalid JSON'); }
  const { email } = body ?? {};
  if (!email) return errRes('Email required');

  const user = await env.DB.prepare('SELECT id, email FROM users WHERE email = ?')
    .bind(String(email).toLowerCase()).first();
  if (user) {
    try {
      const now = Date.now();
      const existing = await env.DB.prepare('SELECT sent_at FROM password_resets WHERE user_id = ?').bind(user.id).first();
      if (!existing || now - existing.sent_at >= OTP_RESEND_MS) {
        const token = randomHex(32);
        await env.DB.prepare(
          `INSERT INTO password_resets (user_id, code_hash, expires_at, attempts, sent_at) VALUES (?, ?, ?, 0, ?)
           ON CONFLICT(user_id) DO UPDATE SET code_hash = excluded.code_hash, expires_at = excluded.expires_at, attempts = 0, sent_at = excluded.sent_at`
        ).bind(user.id, await hashOtp(token), now + RESET_TTL_MS, now).run();
        const link = `${RESET_PAGE}#t=${token}`;
        await sendMail(env, {
          to: user.email,
          subject: 'Reset your password',
          html: `<div style="font-family:Georgia,serif;max-width:480px">
            <h2>Reset your password</h2>
            <p><a href="${link}">Choose a new password</a></p>
            <p>This link works once and expires in 30 minutes. If you didn't ask for it, ignore this email and your password stays as it is.</p>
          </div>`,
          text: `Reset your password\n\nChoose a new password: ${link}\n\nThis link works once and expires in 30 minutes. If you didn't ask for it, ignore this email and your password stays as it is.`,
        });
      }
    } catch (e) { console.error('forgotPassword send failed:', e.code, e); }
  }
  // Always respond ok — don't reveal whether the email has an account.
  return jsonRes({ ok: true });
}

async function resetPassword(request, env) {
  let body;
  try { body = await request.json(); } catch { return errRes('Invalid JSON'); }
  const { token, newPassword } = body ?? {};
  if (!token || !newPassword) return errRes('Reset link and new password required');

  const badLink = 'This reset link is invalid or has expired — request a new one';
  const row = await env.DB.prepare('SELECT user_id, expires_at FROM password_resets WHERE code_hash = ?')
    .bind(await hashOtp(String(token))).first();
  if (!row || Date.now() > row.expires_at) return errRes(badLink);

  // Checked before the link is consumed, so a rejected password can be retried.
  const pwErr = validatePassword(String(newPassword));
  if (pwErr) return errRes(pwErr);

  const user = await env.DB.prepare('SELECT id, email, name, sleeper_username, is_admin FROM users WHERE id = ?')
    .bind(row.user_id).first();
  if (!user) return errRes(badLink);

  const { hash, salt } = await hashPassword(String(newPassword));
  await env.DB.batch([
    env.DB.prepare('UPDATE users SET password_hash = ?, password_salt = ? WHERE id = ?').bind(hash, salt, user.id),
    env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(user.id),
    env.DB.prepare('DELETE FROM password_resets WHERE user_id = ?').bind(user.id),
  ]);
  const cookie = await createSession(user.id, env);
  return jsonRes({ ok: true, user: { email: user.email, name: user.name || null, sleeper_username: user.sleeper_username, is_admin: !!user.is_admin } }, 200, { 'Set-Cookie': cookie });
}

async function deleteAccount(request, env) {
  const user = await getAuthUser(request, env);
  if (!user) return errRes('Not authenticated', 401);
  let body;
  try { body = await request.json(); } catch { return errRes('Invalid JSON'); }
  const { password, confirm } = body ?? {};
  const fullUser = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(user.user_id).first();
  if (fullUser.password_hash === OAUTH_NO_PASSWORD) {
    // Google-only account: no password to confirm with, so the user types DELETE.
    if (String(confirm || '').trim().toUpperCase() !== 'DELETE') return errRes('Type DELETE to confirm');
  } else {
    if (!password) return errRes('Password required');
    const ok = await verifyPassword(String(password), fullUser.password_hash, fullUser.password_salt);
    if (!ok) return errRes('Incorrect password');
  }

  const email = await deleteUserAccount(user.user_id, env);
  await notifyAdmin(env, 'Account deleted', `Account deleted: ${email}`);

  const clear = 'sh_session=; HttpOnly; Secure; SameSite=Strict; Domain=.ffhistorian.com; Max-Age=0; Path=/';
  return jsonRes({ ok: true }, 200, { 'Set-Cookie': clear });
}

// Authorized either by the shared X-Admin-Secret header (scripts/curl) or by a
// logged-in session belonging to an is_admin user (the Site Lead dashboard).
export async function requireAdmin(request, env) {
  const secret = request.headers.get('X-Admin-Secret');
  if (secret && secret === env.ADMIN_SECRET) return true;
  const user = await getAuthUser(request, env);
  return !!(user && user.is_admin);
}

async function adminListUsers(request, env) {
  if (!(await requireAdmin(request, env))) return errRes('Not authorized', 401);
  // Before user_activity existed nothing was recorded, so a user with no row
  // falls back to their newest session's start (expires_at − session length),
  // flagged login_estimated. Nobody signed in since then reads as never.
  const { results } = await env.DB.prepare(
    `SELECT u.id, u.email, u.name, u.sleeper_username, u.email_verified, u.is_admin, u.created_at,
            a.last_login_at, a.last_seen_at,
            (SELECT MAX(s.expires_at) - ? FROM sessions s WHERE s.user_id = u.id) AS session_start
     FROM users u LEFT JOIN user_activity a ON a.user_id = u.id
     ORDER BY u.created_at DESC`
  ).bind(SESSION_TTL_MS).all();
  const users = results.map(({ session_start, ...u }) => {
    if (u.last_login_at == null && session_start != null) { u.last_login_at = session_start; u.login_estimated = true; }
    if (u.last_seen_at == null) u.last_seen_at = u.last_login_at;
    return u;
  });
  return jsonRes({ users });
}

async function adminDeleteUser(request, env) {
  if (!(await requireAdmin(request, env))) return errRes('Not authorized', 401);

  let body;
  try { body = await request.json(); } catch { return errRes('Invalid JSON'); }
  const { email } = body ?? {};
  if (!email) return errRes('Email required');

  const target = await env.DB.prepare('SELECT id FROM users WHERE email = ?')
    .bind(String(email).toLowerCase()).first();
  if (!target) return errRes('No account with that email', 404);

  const deletedEmail = await deleteUserAccount(target.id, env);
  await notifyAdmin(env, 'Account deleted (admin)', `Account deleted by admin action: ${deletedEmail}`);
  return jsonRes({ ok: true });
}

async function adminEncryptEspn(request, env) {
  if (!(await requireAdmin(request, env))) return errRes('Not authorized', 401);
  return jsonRes({ ok: true, encrypted: await encryptLegacyEspnRows(env) });
}

async function me(request, env) {
  const user = await getAuthUser(request, env);
  if (!user) return jsonRes({ user: null });
  // An account made by Google sign-in has no password ('!' can never verify);
  // the profile offers "set one with a reset link" instead of Change Password.
  const [pw, ids] = await Promise.all([
    env.DB.prepare('SELECT password_hash FROM users WHERE id = ?').bind(user.user_id).first(),
    env.DB.prepare('SELECT provider FROM user_identities WHERE user_id = ?').bind(user.user_id).all().catch(() => ({ results: [] })),
  ]);
  return jsonRes({
    user: {
      has_password:     pw?.password_hash !== OAUTH_NO_PASSWORD,
      providers:        (ids.results || []).map(r => r.provider),
      email:            user.email,
      name:             user.name || null,
      sleeper_username: user.sleeper_username,
      has_token:        !!user.token_enc,
      is_admin:         !!user.is_admin,
    },
  });
}

async function updateMe(request, env) {
  const user = await getAuthUser(request, env);
  if (!user) return errRes('Not authenticated', 401);
  let body;
  try { body = await request.json(); } catch { return errRes('Invalid JSON'); }

  const stmts = [];
  if ('name' in body) {
    stmts.push(
      env.DB.prepare('UPDATE users SET name = ? WHERE id = ?')
        .bind(body.name ? String(body.name).trim().slice(0, 64) : null, user.user_id)
    );
  }
  if ('sleeper_username' in body) {
    stmts.push(
      env.DB.prepare('UPDATE users SET sleeper_username = ? WHERE id = ?')
        .bind(body.sleeper_username || null, user.user_id)
    );
  }
  if ('token' in body) {
    if (body.token) {
      const { enc, iv } = await encryptToken(String(body.token), env.TOKEN_ENCRYPTION_KEY);
      stmts.push(
        env.DB.prepare('UPDATE users SET token_enc = ?, token_iv = ? WHERE id = ?')
          .bind(enc, iv, user.user_id)
      );
    } else {
      stmts.push(
        env.DB.prepare('UPDATE users SET token_enc = NULL, token_iv = NULL WHERE id = ?')
          .bind(user.user_id)
      );
    }
  }
  if (stmts.length) await env.DB.batch(stmts);
  return jsonRes({ ok: true });
}

async function logout(request, env) {
  const sessionId = getSessionId(request);
  if (sessionId) await env.DB.prepare('DELETE FROM sessions WHERE id = ?').bind(sessionId).run();
  const clear = 'sh_session=; HttpOnly; Secure; SameSite=Strict; Domain=.ffhistorian.com; Max-Age=0; Path=/';
  return jsonRes({ ok: true }, 200, { 'Set-Cookie': clear });
}

async function changePassword(request, env) {
  const user = await getAuthUser(request, env);
  if (!user) return errRes('Not authenticated', 401);
  let body;
  try { body = await request.json(); } catch { return errRes('Invalid JSON'); }
  const { currentPassword, newPassword } = body ?? {};
  if (!currentPassword || !newPassword) return errRes('currentPassword and newPassword required');

  const fullUser = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(user.user_id).first();
  const ok = await verifyPassword(String(currentPassword), fullUser.password_hash, fullUser.password_salt);
  if (!ok) return errRes('Current password is incorrect');

  const pwErr = validatePassword(String(newPassword));
  if (pwErr) return errRes(pwErr);

  const { hash, salt } = await hashPassword(String(newPassword));
  const sessionId = getSessionId(request);
  await env.DB.batch([
    env.DB.prepare('UPDATE users SET password_hash = ?, password_salt = ? WHERE id = ?').bind(hash, salt, user.user_id),
    env.DB.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').bind(user.user_id, sessionId),
  ]);
  return jsonRes({ ok: true });
}

// ── Router ────────────────────────────────────────────────────────────────────

export async function handleAuth(request, env, url) {
  const p = url.pathname;
  if (p === '/api/auth/register' && request.method === 'POST')  return register(request, env);
  if (p === '/api/auth/login'    && request.method === 'POST')  return login(request, env);
  if (p === '/api/auth/verify-email'      && request.method === 'POST') return verifyEmail(request, env);
  if (p === '/api/auth/resend-code'       && request.method === 'POST') return resendCode(request, env);
  if (p === '/api/auth/forgot-password'   && request.method === 'POST') return forgotPassword(request, env);
  if (p === '/api/auth/reset-password'    && request.method === 'POST') return resetPassword(request, env);
  if (p === '/api/auth/delete-account'    && request.method === 'POST') return deleteAccount(request, env);
  if (p === '/api/auth/admin/users'       && request.method === 'GET')  return adminListUsers(request, env);
  if (p === '/api/auth/admin/delete-user' && request.method === 'POST') return adminDeleteUser(request, env);
  if (p === '/api/auth/admin/encrypt-espn' && request.method === 'POST') return adminEncryptEspn(request, env);
  if (p === '/api/auth/me'       && request.method === 'GET')   return me(request, env);
  if (p === '/api/auth/me'       && request.method === 'PATCH') return updateMe(request, env);
  if (p === '/api/auth/logout'          && request.method === 'POST')  return logout(request, env);
  if (p === '/api/auth/change-password' && request.method === 'POST')  return changePassword(request, env);
  return errRes('Not found', 404);
}
