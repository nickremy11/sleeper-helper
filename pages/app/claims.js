// Waiver claims panel (Waivers tab) — add one player across leagues: per league a
// bid, FAAB left and who to drop, reviewed and then sent one at a time.
// Rules and requests are in /waiver-claims.js (wc*); this file loads and draws.
// Opens in a player's expanded row (wcStart from wvToggle) or over the ranks grid
// (wcOpenModal). One panel at a time: it always draws into #wc-panel.

const WC = {
  pid: null,
  rows: [],        // one per Sleeper league he is free in — see wcStart
  others: [],      // names of the ESPN / MFL / Yahoo leagues he is free in
  step: 'edit',    // 'edit' | 'review' | 'sending'
  seq: 0,          // bumped when the panel changes player, so a stale load can't draw
  games: {},       // {week: {at, rows}}
};
const WC_GAP_MS = 600;        // between sends
const WC_GAMES_TTL = 60 * 1000;

const wcToken = () => S.token || undefined;
const wcGql = req => sleeperGql({ apiBase: '/api', token: wcToken(), ...req });

async function wcGames(week) {
  const hit = WC.games[week];
  if (hit && Date.now() - hit.at < WC_GAMES_TTL) return hit.rows;
  const r = await fetch(`/api/espn/games?week=${week}&season=${S.nflState?.season || ''}`);
  const rows = r.ok ? await r.json() : null;
  if (!Array.isArray(rows) || !rows.length) throw new Error('The NFL schedule didn’t load');
  WC.games[week] = { at: Date.now(), rows };
  return rows;
}

// Everything about one league, read fresh: used to fill a row and again right
// before it is sent. Throws when waiver status can't be established.
async function wcLoadLeague(lgId, pid) {
  const [league, rosters] = await Promise.all([api('/league/' + lgId), api(`/league/${lgId}/rosters`)]);
  const roster = (rosters || []).find(r => r.owner_id === S.userId) || (rosters || []).find(r => (r.co_owners || []).includes(S.userId));
  const p = S.players[pid] || {}, pos = luNormPos(p.position) || p.position;
  const ctx = { league, roster, pos, rosterId: roster?.roster_id };
  ctx.block = wcLeagueBlock(league, roster)
    || ((rosters || []).some(r => (r.players || []).includes(pid)) ? 'Already on a roster' : '')
    || (wcPosAllowed(league, pos) ? '' : `No ${pos} spots in this league`);
  if (ctx.block) return ctx;

  const now = Date.now();
  const [games, lp, pending] = await Promise.all([
    wcGames(league.settings?.leg || S.nflState?.leg),
    wcGql(wcPlayersRequest(lgId)),
    // Only a warning and the Cancel button depend on this one.
    wcGql(wcPendingRequest(lgId, roster.roster_id)).then(d => d?.league_transactions_filtered || []).catch(() => null),
  ]);
  if (!Array.isArray(lp?.league_players)) throw new Error('Sleeper didn’t say who is on waivers');
  const lock = wcWeekLock(games, league.settings?.waiver_day_of_week, now);
  if (!lock) throw new Error('The NFL schedule didn’t load');
  const st = wcStatus({ clearsAt: lp.league_players.find(x => String(x.player_id) === pid)?.settings?.waiver_clears_at,
    team: p.team, lock, settings: league.settings, now });
  if (st.status === 'locked') { ctx.block = 'Adds are locked in this league right now'; return ctx; }

  const dynasty = league.settings?.type === 2;
  const ss = league.scoring_settings || null;
  const fc = Object.keys(WV.fcMap || {}).length ? WV.fcMap : RS.fcMap;
  const info = id => {
    const x = S.players[id] || {};
    const ppg = playerSeasonPpg(id, ss);
    const value = dynasty ? (fc[id] ?? 0) : ppg;
    // A devy league names its college players with a nickname on the placeholder.
    const nick = roster.metadata?.['p_nick_' + id];
    return { name: (x.full_name || sleeperName(x) || id) + (nick ? ` “${nick}”` : ''), pos: luNormPos(x.position) || x.position || '?', team: x.team || null,
      value, ppg, rank: x.search_rank ?? null,
      label: dynasty ? (fc[id] || 0).toLocaleString() : ppg != null ? ppg.toFixed(1) + ' ppg' : 'no games' };
  };
  Object.assign(ctx, {
    kind: st.status, clearAt: st.clearAt, budget: wcBudget(league, roster), open: wcOpenSpots(league, roster),
    choices: wcDropChoices({ league, roster, info, lock, at: st.clearAt || now }),
    hasValues: dynasty ? Object.keys(fc || {}).length > 0 : Object.keys(_seasonStats || {}).length > 0,
    pending,
  });
  // Two claims dropping the same player can't both go through, so say so in the menu.
  const going = new Set((pending || []).flatMap(t => Object.keys(t.drops || {})));
  for (const c of ctx.choices) if (going.has(c.pid)) c.tag = [c.tag, 'in a pending claim'].filter(Boolean).join(', ');
  ctx.mine = (pending || []).find(t => t.adds && pid in t.adds) || null;
  ctx.pendingBids = (pending || []).reduce((n, t) => n + Number(t.settings?.waiver_bid || 0), 0);
  return ctx;
}

async function wcFill(r) {
  r.state = 'loading'; r.err = '';
  try {
    Object.assign(r, { ctx: await wcLoadLeague(r.lgId, WC.pid), state: 'ready' });
    const c = r.ctx;
    if (!c.block) {
      r.bid  = c.kind === 'waiver' && c.budget ? String(c.budget.min) : null;
      r.drop = wcDefaultDrop(c.open, c.choices, c.hasValues);
    }
  } catch (e) { r.state = 'error'; r.err = e.message; }
}

// `lgIds` narrows it to the league on screen; default = every league of this mode.
async function wcStart(pid, lgIds) {
  const seq = ++WC.seq;
  const free = wvLeagues().filter(lg => {
    const owned = WV.rosteredByLeague[lg.league_id];
    return owned && !owned.has(pid) && (!lgIds || lgIds.includes(lg.league_id));
  });
  const isSl = lg => !lg.source || lg.source === 'sleeper';
  Object.assign(WC, { pid, step: 'edit', others: free.filter(lg => !isSl(lg)).map(lg => lg.name || lg.league_id),
    rows: free.filter(isSl).map(lg => ({ lgId: lg.league_id, name: lg.name || lg.league_id, state: 'loading', sel: false, bid: null, drop: null, sent: '', err: '' })) });
  if (!luCanWrite()) return;
  const rows = WC.rows, queue = [...rows];
  await Promise.all(Array.from({ length: 6 }, async () => {
    while (queue.length && seq === WC.seq) { await wcFill(queue.shift()); if (seq === WC.seq) wcDraw(); }
  }));
}
function wcStop() { WC.seq++; WC.pid = null; WC.rows = []; WC.others = []; WC.step = 'edit'; }

// ── Drawing ──
function wcRowError(r) {
  const c = r.ctx;
  return wcCheck({ league: c.league, roster: c.roster, budget: c.budget, kind: c.kind, bid: r.bid, drop: r.drop, choices: c.choices, addPos: c.pos });
}
const wcOpenRow   = r => r.state === 'ready' && !r.ctx.block && !r.ctx.mine && !r.sent;
const wcPicked    = () => WC.rows.filter(r => r.sel && wcOpenRow(r));
const wcWhen      = ms => new Date(ms).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' });
const wcDropName  = r => r.drop ? r.ctx.choices.find(c => c.pid === r.drop)?.name || 'that player' : '';
const wcAddName   = () => S.players[WC.pid]?.full_name || sleeperName(S.players[WC.pid]) || WC.pid;

function wcDropSelect(r, i) {
  const opt = c => `<option value="${esc(c.pid)}"${c.pid === r.drop ? ' selected' : ''}${c.group === 'started' ? ' disabled' : ''}>${esc(c.name)} · ${esc(c.pos)} · ${esc(c.label)}${c.tag ? ` (${c.tag})` : ''}${c.group === 'started' ? ' (game started)' : ''}</option>`;
  const grp = (k, label) => { const l = r.ctx.choices.filter(c => c.group === k); return l.length ? `<optgroup label="${label}">${l.map(opt).join('')}</optgroup>` : ''; };
  return `<select class="wc-drop" aria-label="Player to drop in ${esc(r.name)}" onchange="wcSet(${i},'drop',this.value)">
    ${r.ctx.open > 0 ? `<option value=""${r.drop === '' ? ' selected' : ''}>No drop (${r.ctx.open} open spot${r.ctx.open === 1 ? '' : 's'})</option>`
      : r.drop == null ? '<option value="" selected disabled>Pick a player to drop</option>' : ''}
    ${grp('bench', 'Bench, lowest value first')}${grp('special', 'K, D/ST and IDP')}${grp('other', 'Starting, IR and taxi')}${grp('started', 'Game started')}
  </select>`;
}

function wcRowHtml(r, i) {
  const name = `<span class="wc-lg">${esc(r.name)}</span>`;
  const line = (cls, body) => `<div class="wc-row ${cls}"><span></span>${name}<span class="wc-msg">${body}</span></div>`;
  if (r.sent) return line('sent', `<span class="mo-ok">✓ ${esc(r.sent)}</span>${r.ctx.mine ? wcCancelBtn(r, i) : ''}`);
  if (r.state === 'loading') return line('off', 'Checking…');
  if (r.state === 'error') return line('', `<span class="mo-bad">${esc(r.err)}</span> <button class="ghost-btn" onclick="wcRetry(${i})">Retry</button>`);
  const c = r.ctx;
  if (c.block) return line('off', esc(c.block));
  if (c.mine) {
    const d = Object.keys(c.mine.drops || {})[0];
    return line('', `Claim pending${c.budget ? ` for $${Number(c.mine.settings?.waiver_bid || 0)}` : ''}${d ? `, dropping ${esc(S.players[d]?.full_name || d)}` : ''}${wcCancelBtn(r, i)}${r.err ? ` <span class="mo-bad">${esc(r.err)}</span>` : ''}`);
  }
  const bid = c.kind === 'waiver' && c.budget
    ? `<label class="wc-bid">$<input type="number" inputmode="numeric" min="${c.budget.min}" max="${c.budget.left}" step="1" value="${esc(r.bid)}" aria-label="Bid in ${esc(r.name)}" oninput="wcSet(${i},'bid',this.value)"></label>
       <span class="wc-left" title="FAAB left out of the season budget${c.pendingBids ? `. You have $${c.pendingBids} in other pending bids here` : ''}">$${c.budget.left}/$${c.budget.total}${c.pendingBids ? ` <em>($${c.pendingBids} pending)</em>` : ''}</span>`
    : `<span class="wc-left">${c.kind === 'waiver' ? 'Waiver order, no bid' : c.budget ? `No bid needed · $${c.budget.left}/$${c.budget.total}` : 'No bid needed'}</span>`;
  const when = c.kind === 'waiver' ? `Claim · clears ${wcWhen(c.clearAt)}` : '<strong class="wc-now">Adds now</strong>';
  const err = r.err || (r.sel ? wcRowError(r) : '');
  return `<div class="wc-row${r.sel ? ' on' : ''}" id="wc-row-${i}">
    <input type="checkbox" ${r.sel ? 'checked' : ''} aria-label="Include ${esc(r.name)}" onchange="wcSet(${i},'sel',this.checked)">
    <span class="wc-lg">${esc(r.name)}<small>${when}${c.pending ? '' : ' · couldn’t check for pending claims'}</small></span>
    <span class="wc-money">${bid}</span>${wcDropSelect(r, i)}
    <span class="wc-err mo-bad" id="wc-err-${i}">${esc(err)}</span></div>`;
}
function wcCancelBtn(r, i) {
  return ` <button class="ghost-btn" ${r.cancelling || WC.step === 'sending' ? 'disabled' : ''} onclick="wcCancel(${i})">${r.cancelling ? 'Cancelling…' : 'Cancel claim'}</button>`;
}

function wcCounts(rows) {
  const n = k => rows.filter(r => r.ctx.kind === k).length, s = (x, w) => `${x} ${w}${x === 1 ? '' : 's'}`;
  return [n('waiver') && s(n('waiver'), 'claim'), n('free_agent') && s(n('free_agent'), 'immediate add')].filter(Boolean).join(' and ');
}
function wcBarHtml() {
  const picked = wcPicked();
  if (WC.step === 'sending') return `<div class="mo-bar"><span>Sending… keep this page open.</span></div>`;
  if (!WC.rows.some(wcOpenRow)) return '';
  const bad = picked.filter(wcRowError).length;
  return `<div class="mo-bar"><button class="setup-btn" onclick="wcReview()" ${!picked.length || bad ? 'disabled' : ''}>Review ${picked.length ? wcCounts(picked) : 'claims'}</button>
    <button class="ghost-btn" onclick="wcAll(true)">Select all</button><button class="ghost-btn" onclick="wcAll(false)">Clear</button>
    ${bad ? `<span class="mo-bad">${bad} need${bad === 1 ? 's' : ''} a fix first</span>` : ''}</div>`;
}
function wcReviewHtml() {
  const picked = wcPicked(), now = picked.filter(r => r.ctx.kind === 'free_agent').length;
  return `<div class="wc-review"><div class="rs-expand-title">Add ${esc(wcAddName())}: check before sending</div>
    <ul>${picked.map(r => `<li><strong>${esc(r.name)}</strong>: ${r.ctx.kind === 'waiver' ? `claim${r.ctx.budget ? ` for $${Number(r.bid)}` : ''}` : '<strong class="wc-now">add now</strong>'}, ${r.drop ? 'drop ' + esc(wcDropName(r)) : 'no drop'}${r.ctx.kind === 'waiver' ? ` · clears ${wcWhen(r.ctx.clearAt)}` : ''}</li>`).join('')}</ul>
    ${now ? `<p class="mo-bad">${now === 1 ? 'One of these is' : now + ' of these are'} immediate: the add and drop happen as soon as you send, and can’t be cancelled.</p>` : ''}
    <div class="mo-bar"><button class="setup-btn" onclick="wcSend()">Send ${wcCounts(picked)}</button><button class="ghost-btn" onclick="wcBack()">← Back</button></div></div>`;
}
function wcHtml() {
  const tags = names => `<div class="rs-expand-leagues">${names.map(n => `<span class="rs-expand-tag">${esc(n)}</span>`).join('')}</div>`;
  if (!WC.rows.length && !WC.others.length) return `<div class="rs-expand-title">Available in</div><span class="mo-note">Rostered in every league</span>`;
  if (!luCanWrite()) return `<div class="rs-expand-title">Available in</div>${tags([...WC.rows.map(r => r.name), ...WC.others])}
    ${WC.rows.length ? `<p class="wv-note" style="margin:8px 0 0;">To claim him from here, ${S.auth ? 'add your Sleeper token in <a href="https://ffhistorian.com/profile/#connections">your profile</a>' : 'sign in and add your Sleeper token'}.</p>` : ''}`;
  const order = r => wcOpenRow(r) || r.state === 'loading' || r.sent || r.ctx?.mine ? 0 : r.state === 'error' ? 1 : 2;
  const idx = WC.rows.map((r, i) => [r, i]).sort((a, b) => order(a[0]) - order(b[0]));
  const others = WC.others.length ? `<div class="rs-expand-title" style="margin-top:12px;">Also free here: claim on that site</div>${tags(WC.others)}` : '';
  if (WC.step === 'review') return wcReviewHtml();
  return (WC.rows.length ? `<div class="rs-expand-title">Claim ${esc(wcAddName())}</div>
    <div class="wc-list"${WC.step === 'sending' ? ' inert' : ''}>${idx.map(([r, i]) => wcRowHtml(r, i)).join('')}</div><div id="wc-bar">${wcBarHtml()}</div>` : '') + others;
}
function wcPanelHtml() { return `<div class="wc-panel" id="wc-panel">${wcHtml()}</div>`; }
function wcDraw() {
  const el = document.getElementById('wc-panel');
  if (!el) return;
  // Leagues load one by one: don't take the cursor out of a bid being typed.
  const a = document.activeElement, key = el.contains(a) && a.getAttribute('aria-label');
  const top = el.querySelector('.wc-list')?.scrollTop || 0;
  el.innerHTML = wcHtml();
  const list = el.querySelector('.wc-list');
  if (list) list.scrollTop = top;
  if (key) [...el.querySelectorAll('[aria-label]')].find(x => x.getAttribute('aria-label') === key)?.focus({ preventScroll: true });
}

// The list and the review differ a lot in height: after switching, bring the top back.
function wcStep(step) {
  WC.step = step; wcDraw();
  const el = document.getElementById('wc-panel');
  if (el && el.getBoundingClientRect().top < 90) el.scrollIntoView({ block: 'start' });
}

// ── Editing ──
function wcSet(i, what, v) {
  const r = WC.rows[i];
  if (!r || WC.step !== 'edit' || !wcOpenRow(r)) return;
  r[what] = v; r.err = '';
  if (what !== 'sel') r.sel = true;   // editing a league means you want it
  // Patched in place: a redraw would interrupt typing.
  const row = document.getElementById('wc-row-' + i);
  row?.classList.toggle('on', r.sel);
  const box = row?.querySelector('input[type=checkbox]'); if (box) box.checked = r.sel;
  const e = document.getElementById('wc-err-' + i); if (e) e.textContent = r.sel ? wcRowError(r) : '';
  const bar = document.getElementById('wc-bar'); if (bar) bar.innerHTML = wcBarHtml();
}
function wcAll(on) { for (const r of WC.rows) if (wcOpenRow(r)) r.sel = on; wcDraw(); }
function wcRetry(i) { const r = WC.rows[i], seq = WC.seq; wcFill(r).then(() => { if (seq === WC.seq) wcDraw(); }); wcDraw(); }
function wcReview() { const p = wcPicked(); if (!p.length || p.some(wcRowError)) return; wcStep('review'); }
function wcBack() { wcStep('edit'); }

// ── Sending ──
// One at a time, re-reading each league first. If what was reviewed no longer
// holds (he was claimed, the drop is gone, a claim turned into an immediate add)
// that league fails with the reason and nothing is sent for it.
async function wcSend() {
  if (WC.step !== 'review') return;
  const batch = wcPicked(), pid = WC.pid;
  if (!batch.length) return;
  wcStep('sending');
  for (const [i, r] of batch.entries()) {
    if (i) await new Promise(ok => setTimeout(ok, WC_GAP_MS));
    const was = r.ctx;
    try {
      const c = await wcLoadLeague(r.lgId, pid);
      if (c.block) throw new Error(c.block);
      if (c.mine) { r.ctx = c; throw new Error('You already have a claim in for him'); }
      const changed = c.kind !== was.kind;
      r.ctx = c;
      if (changed) {
        r.bid = c.kind === 'waiver' && c.budget ? String(c.budget.min) : null;
        throw new Error(c.kind === 'waiver' ? 'He is on waivers here now. Check the bid and send again' : 'He can be added immediately here now. Review and send again');
      }
      const bad = wcRowError(r);
      if (bad) throw new Error(bad);
      const base = { leagueId: r.lgId, rosterId: c.rosterId, add: pid, drop: r.drop || null };
      const req = c.kind === 'waiver' ? wcClaimRequest({ ...base, bid: c.budget ? Number(r.bid) : null }) : wcAddRequest(base);
      const tx = (await wcGql(req))?.[req.op];
      if (!tx?.transaction_id) throw new Error('Sleeper didn’t confirm this. Check the league before trying again');
      if (tx.status === 'failed') throw new Error('Sleeper refused it');
      r.sel = false; r.err = '';
      const dropped = r.drop ? `, dropping ${wcDropName(r)}` : '';
      if (c.kind === 'waiver') {
        c.mine = { adds: {}, drops: {}, settings: {}, leg: c.league.settings?.leg, ...tx };
        r.sent = `Claim in${c.budget ? ` for $${Number(r.bid)}` : ''}${dropped}`;
      } else {
        r.sent = `Added${dropped}`;
        const all = WV.rosteredByLeague[r.lgId], me = WV.myByLeague[r.lgId];
        all?.add(pid); me?.add(pid);
        if (r.drop) { all?.delete(r.drop); me?.delete(r.drop); }
        // The Players tab may hold this roster already.
        const held = (RS.leagueRosters[r.lgId] || []).find(x => x.roster_id === c.rosterId);
        if (held) held.players = [...(held.players || []).filter(x => x !== r.drop), pid];
      }
    } catch (e) { r.err = e.message; r.sel = false; }
    wcDraw();
  }
  WC.step = 'edit'; wcDraw();
}

async function wcCancel(i) {
  const r = WC.rows[i], tx = r?.ctx?.mine;
  if (!tx || r.cancelling) return;
  const seq = WC.seq;
  r.cancelling = true; r.err = ''; wcDraw();
  try {
    const req = wcCancelRequest({ leagueId: r.lgId, transactionId: tx.transaction_id, leg: tx.leg });
    if (!(await wcGql(req))?.[req.op]) throw new Error('Sleeper didn’t confirm the cancel');
    r.sent = ''; r.ctx.mine = null;
    await wcFill(r);
  } catch (e) { r.err = e.message; r.sent = ''; }
  r.cancelling = false;
  if (seq === WC.seq) wcDraw();
}

// ── Over the ranks grid ──
function wcOpenModal(pid, lgId) {
  if (WC.step === 'sending') return;
  wcCloseModal();
  wcStart(String(pid), [lgId]);
  const ov = document.createElement('div');
  ov.id = 'wc-modal';
  ov.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.6);z-index:9999;display:flex;align-items:center;justify-content:center;padding:20px;';
  ov.innerHTML = `<div class="lu-modal wc-modal" role="dialog" aria-modal="true" aria-label="Waiver claim">${wcPanelHtml()}<div style="text-align:right;margin-top:12px;"><button class="ghost-btn" onclick="wcCloseModal()">Close</button></div></div>`;
  ov.addEventListener('click', e => { if (e.target === ov) wcCloseModal(); });
  document.body.appendChild(ov);
}
function wcCloseModal() {
  const ov = document.getElementById('wc-modal');
  if (!ov || WC.step === 'sending') return;
  ov.remove(); wcStop(); wvRedrawBody();   // an add moved him onto my roster
}
