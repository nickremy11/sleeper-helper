// ROI Tracker: "Use payouts entered by another leaguemate". A one-time suggestion
// for a league with no payouts, from another account whose ledger holds the same
// platform league. Both accounts have to check out as members of it. Only the
// prize amounts ever leave the other account.

const ESPN_FFL = 'https://lm-api-reads.fantasy.espn.com/apis/v3/games/ffl/seasons';
const MAX_LEAGUES = 60;   // bounds the upstream reads one request can make
const MAX_TRIES = 4;      // other accounts checked per league before giving up

const prizesOf = (raw, keys) => {
  let v; try { v = JSON.parse(raw); } catch { return null; }
  const out = {};
  for (const k of keys) if (Number(v?.[k]) > 0) out[k] = Number(v[k]);
  return Object.keys(out).length ? out : null;
};

// mine:   [{id, platform, ext_id, season}] — my leagues still without payouts
// donors: [{ext_id, prizes, updated_at, …}] — other accounts' rows for those ids
// check(platform, extId, season) → null if I can't be shown to be in it, else (donor) => bool
export async function pickSuggestions(mine, donors, check, keys) {
  const byExt = new Map();
  for (const d of donors) {
    const prizes = prizesOf(d.prizes, keys);
    if (!prizes) continue;
    if (!byExt.has(d.ext_id)) byExt.set(d.ext_id, []);
    byExt.get(d.ext_id).push({ ...d, prizes });
  }
  const byLeague = new Map();
  for (const m of mine) if (byExt.has(m.ext_id)) {
    if (!byLeague.has(m.id)) byLeague.set(m.id, []);
    byLeague.get(m.id).push(m);
  }
  const out = {};
  for (const [id, rows] of [...byLeague].slice(0, MAX_LEAGUES)) {
    rows.sort((a, b) => b.season - a.season);   // newest season first
    for (const row of rows.slice(0, 2)) {
      try {
        const isMember = await check(row.platform, row.ext_id, row.season);
        if (!isMember) continue;
        const list = byExt.get(row.ext_id).slice().sort((a, b) => b.updated_at - a.updated_at);
        for (const d of list.slice(0, MAX_TRIES)) {
          if (await isMember(d)) { out[id] = d.prizes; break; }
        }
      } catch { /* a league that can't be read gets no suggestion */ }
      if (out[id]) break;
    }
  }
  return out;
}

async function cachedJson(env, key, ttl, url) {
  const hit = await env.SLEEPER_KV.get(key, 'json');
  if (hit) return hit;
  const r = await fetch(url);
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const data = await r.json();
  if (data) await env.SLEEPER_KV.put(key, JSON.stringify(data), { expirationTtl: ttl });
  return data;
}

// Membership is asked of the platform itself, never taken from the ledger's ids.
function membershipCheck(env, me, openSecret) {
  const userIds = new Map();
  const sleeperId = name => {
    const n = String(name || '').trim().toLowerCase();
    if (!n) return Promise.resolve(null);
    if (!userIds.has(n)) userIds.set(n, cachedJson(env, 'roi_uid:' + n, 86400,
      'https://api.sleeper.app/v1/user/' + encodeURIComponent(n)).then(u => u?.user_id || null).catch(() => null));
    return userIds.get(n);
  };
  let espnCookie;
  return async (platform, extId, season) => {
    if (platform === 'sleeper') {
      if (!/^\d+$/.test(extId)) return null;
      const users = await cachedJson(env, 'roi_members:' + extId, 21600, `https://api.sleeper.app/v1/league/${extId}/users`);
      const ids = new Set((users || []).map(u => u.user_id));
      const mine = await sleeperId(me.sleeper_username);
      if (!mine || !ids.has(mine)) return null;
      return async d => ids.has(await sleeperId(d.sleeper_username));
    }
    const id = /^espn_(\d+)$/.exec(extId)?.[1];
    if (!id || !me.espn_s2 || !me.swid) return null;
    espnCookie ||= `espn_s2=${await openSecret(me.espn_s2, env)}; SWID=${me.swid}`;
    // Read with MY cookies: a private league only answers a member.
    const r = await fetch(`${ESPN_FFL}/${Number(season)}/segments/0/leagues/${id}?view=mTeam`,
      { headers: { Cookie: espnCookie, 'User-Agent': 'sleeper-helper/1.0' } });
    if (!r.ok) return null;
    const data = await r.json();
    const owners = new Set((data.teams || []).flatMap(t => [t.primaryOwner, ...(t.owners || [])]).filter(Boolean).map(s => s.toUpperCase()));
    const has = swid => !!swid && owners.has(String(swid).toUpperCase());
    return has(me.swid) ? async d => has(d.swid) : null;
  };
}

export async function roiSuggestions(env, uid, keys, openSecret) {
  const mine = (await env.DB.prepare(
    `SELECT l.id, l.platform, l.prizes, s.ext_id, s.season FROM roi_leagues l
     JOIN roi_seasons s ON s.user_id = l.user_id AND s.league_id = l.id
     WHERE l.user_id = ? AND l.platform IN ('sleeper','espn') AND l.hidden = 0 AND l.left_league = 0
       AND l.suggest_off = 0 AND s.ext_id IS NOT NULL`
  ).bind(uid).all()).results.filter(r => !prizesOf(r.prizes, keys));
  const ids = [...new Set(mine.map(r => r.ext_id))];
  const donors = [];
  for (let i = 0; i < ids.length; i += 90) {   // D1 allows 100 bound values
    const chunk = ids.slice(i, i + 90);
    donors.push(...(await env.DB.prepare(
      `SELECT s.ext_id, l.prizes, l.updated_at, u.sleeper_username, e.swid FROM roi_seasons s
       JOIN roi_leagues l ON l.user_id = s.user_id AND l.id = s.league_id
       JOIN users u ON u.id = s.user_id
       LEFT JOIN espn_settings e ON e.user_id = s.user_id
       WHERE s.user_id != ? AND l.prizes IS NOT NULL AND s.ext_id IN (${chunk.map(() => '?').join(',')})`
    ).bind(uid, ...chunk).all()).results);
  }
  if (!donors.length) return {};
  const me = await env.DB.prepare(
    `SELECT u.sleeper_username, e.espn_s2, e.swid FROM users u
     LEFT JOIN espn_settings e ON e.user_id = u.id WHERE u.id = ?`
  ).bind(uid).first();
  return pickSuggestions(mine, donors, membershipCheck(env, me || {}, openSecret), keys);
}

export function roiDismissSuggestion(env, uid, leagueId) {
  return env.DB.prepare('UPDATE roi_leagues SET suggest_off = 1 WHERE user_id = ? AND id = ?').bind(uid, leagueId).run();
}
