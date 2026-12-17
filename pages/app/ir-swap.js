// IR check when a lineup is set (Sleeper only).
//
// Sleeper locks a roster while someone on IR no longer qualifies for it, so the
// lineup can't be set until he comes off. irCheck() finds him and who could take
// the spot; luIrAsk() asks; luIrApply() makes the move just before the lineup.
// Same for a player on IR the new lineup starts (`bring`): he has to come off first.
// Called from luPutStarters and the "apply all" buttons (app/lineups.js).
// The rules and the request are the ones sleeper.com uses. Tests: tests/ir-swap.test.js.

// ── Rules (pure) ──
const IR_ALWAYS = ['IR', 'PUP'];
const IR_BY_SETTING = { OUT: 'reserve_allow_out', DOUBTFUL: 'reserve_allow_doubtful', SUS: 'reserve_allow_sus',
                        NA: 'reserve_allow_na', DNR: 'reserve_allow_dnr', COV: 'reserve_allow_cov' };
function irEligible(status, settings) {
  const s = String(status || '').toUpperCase();
  return IR_ALWAYS.includes(s) || !!(IR_BY_SETTING[s] && settings?.[IR_BY_SETTING[s]]);
}
// Longest absence first: an Out player may not qualify again next week.
function irRank(status) {
  const i = ['IR', 'PUP', 'NA', 'DNR', 'SUS', 'COV', 'OUT', 'DOUBTFUL'].indexOf(String(status || '').toUpperCase());
  return i < 0 ? 99 : i;
}

// league = {settings, roster_positions}; roster = {players, reserve, taxi};
// statusOf(pid) → injury status, '' when healthy, undefined when the player is unknown
// (Sleeper skips those too); lineup = the starters about to be set; locked(pid) = game started.
// bring = players on IR this lineup wants to start; they come off whatever their status.
// → null when IR is fine, else {off, on, open, need, why, bring}. `why` = it can't be fixed here.
function irCheck({ league, roster, statusOf, lineup, locked, bring = [] }) {
  const st = league?.settings || {};
  if (!(st.reserve_slots > 0) || !league.roster_positions?.length) return null;
  const ids = a => (a || []).map(String).filter(p => p && p !== '0');
  const reserve = ids(roster.reserve), taxi = ids(roster.taxi), players = ids(roster.players);
  bring = reserve.filter(p => ids(bring).includes(p));
  const off = reserve.filter(p => { if (bring.includes(p)) return true; const s = statusOf(p); return s !== undefined && !irEligible(s, st); });
  if (!off.length) return null;

  const size = league.roster_positions.filter(p => p !== 'IR' && p !== 'TAXI').length;
  const open = size - (players.length - reserve.length - taxi.length);
  const need = Math.max(0, off.length - open);      // how many must go on IR to make room
  const away = new Set([...reserve, ...taxi]), starting = new Set(ids(lineup));
  const all = players.filter(p => !away.has(p) && irEligible(statusOf(p), st));
  const on = all.filter(p => !starting.has(p) && !locked(p)).sort((a, b) => irRank(statusOf(a)) - irRank(statusOf(b)));
  let why = '';
  if (open < 0) why = `your roster is also ${-open} over the limit`;
  else if (on.length < need) {
    why = !all.length ? 'nobody on your active roster qualifies for IR'
      : all.every(p => locked(p)) ? 'the only IR-eligible players have already kicked off'
      : 'not enough IR-eligible players are free to take the spot';
  }
  return { off, on, open, need, why, bring };
}

// moves = [{off, on}], on '' = he just takes an open roster spot. Checked against the
// roster as it is now; → the new reserve list, or throws.
function irNewReserve(chk, reserve, moves) {
  if (!chk || chk.why) throw new Error('Your IR changed since you were asked: check it and try again');
  const offs = moves.map(m => m.off), ons = moves.map(m => m.on).filter(Boolean);
  if (offs.length !== chk.off.length || !chk.off.every(p => offs.includes(p)) || !ons.every(p => chk.on.includes(p)))
    throw new Error('Your IR changed since you were asked: check it and try again');
  if (new Set(ons).size !== ons.length) throw new Error('The same player can’t take two IR spots');
  if (ons.length < chk.need) throw new Error('Your roster is full, so someone has to go on IR');
  return [...reserve.map(String).filter(p => p && p !== '0' && !offs.includes(p)), ...ons];
}

// Pending waiver claims that need an open roster spot: nobody dropped, or only someone
// on IR / taxi, which frees nothing. claims = Sleeper transactions → the players claimed.
function irSpotClaims(claims, roster) {
  const away = new Set([...(roster.reserve || []), ...(roster.taxi || [])].map(String));
  return (claims || []).filter(t => Object.keys(t.drops || {}).every(p => away.has(p))).flatMap(t => Object.keys(t.adds || {}));
}
// Would these moves take a spot one of those claims needs?
function irSqueezes(chk, moves, waiting) {
  const used = moves.filter(m => !m.on).length;
  return used > 0 && waiting.length > chk.open - used;
}

function irReserveQuery(leagueId, rosterId, reserve) {
  if (!/^\d+$/.test(String(leagueId)) || !/^\d+$/.test(String(rosterId))) throw new Error('Not a Sleeper roster');
  if (!reserve.every(p => /^[A-Za-z0-9]+$/.test(p))) throw new Error('Bad player id');
  return `mutation roster_update_reserve {
    roster_update_reserve(league_id: "${leagueId}", roster_id: ${rosterId}, reserve: ${JSON.stringify(reserve)}) { league_id roster_id players reserve taxi starters }
  }`;
}

// ── Reading a league ──
const irLeague = fix => S.leagueDetails[fix.leagueId];
function irRun(fix, roster, map, lineup) {
  const cur = new Set((fix.starters || []).map(String));
  return irCheck({ league: irLeague(fix), roster, lineup, locked: luLocked, bring: (lineup || []).map(String).filter(p => !cur.has(p)),
    statusOf: p => { const x = map?.[p] || S.players[p]; return x ? x.injury_status || '' : undefined; } });
}
// From what the tab already loaded: no request. Only decides whether to look closer.
function luIrSuspect(fix, lineup) {
  return !luReadOnly(fix) && fix._roster ? irRun(fix, fix._roster, null, lineup) : null;
}
// The roster as Sleeper has it now. Sleeper's own player_map carries up-to-the-minute
// injury statuses; our player list can be a couple of hours old.
async function luIrFresh(fix, lineup) {
  let mine = null;
  try {
    const d = await gql('league_rosters', `query league_rosters { league_rosters(league_id: "${fix.leagueId}") { roster_id players reserve taxi player_map } }`);
    mine = (d?.league_rosters || []).find(r => r.roster_id === fix.rosterId);
  } catch (_) {}
  if (!mine?.players) mine = ((await api('/league/' + fix.leagueId + '/rosters')) || []).find(r => r.roster_id === fix.rosterId);
  if (!mine) throw new Error('Your roster didn’t load');
  fix._roster = { players: mine.players || [], reserve: mine.reserve || [], taxi: mine.taxi || [] };
  fix._irMap = mine.player_map || null;
  fix.excluded = new Set([...fix._roster.reserve, ...fix._roster.taxi].map(String));
  return irRun(fix, fix._roster, fix._irMap, lineup);
}

// Players in my pending claims that need an open spot (the Waivers tab's own read); null = couldn't check.
async function luIrWaiting(fix) {
  try {
    const q = wcPendingRequest(fix.leagueId, fix.rosterId);
    const list = (await gql(q.op, q.query))?.league_transactions_filtered;
    return Array.isArray(list) ? irSpotClaims(list, fix._roster) : null;
  } catch (_) { return null; }
}
function luIrClaimText(pids) {
  return `your pending waiver claim${pids.length > 1 ? 's' : ''} for ${pids.map(luPlayerName).join(', ')}, with nobody set to be dropped`;
}

// ── Doing it ──
async function luIrApply(fix, moves, lineup) {
  const chk = await luIrFresh(fix, lineup);
  if (!chk) return;                       // sorted out in Sleeper meanwhile
  const want = irNewReserve(chk, fix._roster.reserve, moves);
  let res;
  try { res = (await gql('roster_update_reserve', irReserveQuery(fix.leagueId, fix.rosterId, want)))?.roster_update_reserve; }
  catch (e) {
    const waiting = await luIrWaiting(fix);
    if (waiting?.length && irSqueezes(chk, moves, waiting)) throw new Error(`${e.message}. The IR move failed, and your open roster spot may be held for ${luIrClaimText(waiting)}`);
    throw e;
  }
  const got = (res?.reserve || []).map(String);
  if (!res || got.length !== want.length || !want.every(p => got.includes(p))) throw new Error('Sleeper didn’t confirm the IR move, so the lineup wasn’t set');
  fix._roster.reserve = got;
  fix.excluded = new Set([...got, ...fix._roster.taxi.map(String)]);
  fix._prop = null; fix._fa = null;       // the player off IR can start now
  fix._irNote = moves.map(m => m.on ? `${luPlayerName(m.on)} to IR for ${luPlayerName(m.off)}` : `${luPlayerName(m.off)} off IR`).join(', ');
}
// " · IR: …" once, for the line that reports a write.
function luIrNote(fix) {
  const n = fix?._irNote; if (fix) fix._irNote = null;
  return n ? ' · ' + n : '';
}
function luIrWhy(fix, chk) {
  if (chk.bring.length) return `${chk.bring.map(luPlayerName).join(', ')} can’t come off IR: ${irFull(chk)}${chk.why}`;
  return `${chk.off.map(luPlayerName).join(', ')} no longer qualif${chk.off.length > 1 ? 'y' : 'ies'} for IR, and ${chk.why}. Fix it in Sleeper first.`;
}

const irFull = chk => chk.need && chk.off.length === 1 ? 'your roster is full and ' : '';

// ── A player on IR I want to start ──
function luOnIr(fix, pid) {
  pid = String(pid);
  return (fix._roster?.reserve || []).map(String).includes(pid) || !!fix._espnIr?.has(pid);
}
// Why he can't come off IR here, whoever he'd replace; '' = he can.
function luIrStuck(fix, pid) {
  if (luReadOnly(fix)) return `on IR, so activate him in ${luPlatform(fix)} first`;
  const chk = luIrSuspect(fix, [pid]);
  if (!chk) return 'on IR';
  if (!chk.why) return '';
  const also = chk.off.filter(p => p !== String(pid)).map(luPlayerName).join(', ');
  return also ? `on IR; ${also} has to come off IR too, and ${chk.why}` : `on IR, ${irFull(chk)}${chk.why}`;
}
// What makes room for him, for the league row: 'on IR, Out Guy can take his spot'.
function luIrRoom(chk) {
  if (!chk) return '';
  const [first, ...rest] = chk.on;
  return chk.open >= chk.off.length ? 'on IR, and you have an open roster spot'
    : `on IR, and ${luPlayerName(first)}${rest.length ? ` or ${rest.length} other${rest.length > 1 ? 's' : ''}` : ''} can take his IR spot`;
}

// Before a bulk write: one question covering every league that needs it. `list` is
// [{fix, lineup}]. Leaves each answer on fix._ir for luPutStarters; false = cancelled.
async function luIrPrepare(list) {
  const rows = (await Promise.all(list.filter(x => luIrSuspect(x.fix, x.lineup)).map(async x => {
    try { return { fix: x.fix, chk: await luIrFresh(x.fix, x.lineup) }; } catch (_) { return null; }
  }))).filter(r => r?.chk && !r.chk.why);
  if (!rows.length) return true;
  const ans = await luIrAsk(rows);
  if (!ans) return false;
  rows.forEach((r, i) => { r.fix._ir = { moves: ans[i] }; });
  return true;
}
function luIrDone(list) { list.forEach(x => { x.fix._ir = null; }); }

// ── The question ── resolves to one entry per row (moves, or null = leave IR alone),
// or null when cancelled.
async function luIrAsk(rows) {
  // Only an open roster spot can clash with a claim.
  await Promise.all(rows.map(async r => { r.waiting = r.chk.open > 0 ? await luIrWaiting(r.fix) : []; }));
  return new Promise(resolve => {
    const tag = (r, p) => {
      const x = r.fix._irMap?.[p] || S.players[p] || {};
      return [luNormPos(S.players[p]?.position), x.injury_status || 'no injury status'].filter(Boolean).join(', ');
    };
    const many = rows.length > 1;
    const must = rows.every(r => r.chk.bring.length);   // a lineup starting someone on IR can't go without the move
    const ov = document.createElement('div');
    ov.id = 'lu-ir-modal';
    ov.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.6);z-index:10000;display:flex;align-items:center;justify-content:center;padding:20px;';
    ov.innerHTML = `<div class="lu-modal" role="dialog" aria-modal="true" aria-labelledby="lu-ir-title">
      <div class="lu-modal-title" id="lu-ir-title">${must ? 'Take him off IR?' : 'Fix IR first?'}</div>
      <div class="ir-lede">${must ? 'He has to come off IR before he can start.' : 'Sleeper won’t take a lineup while someone on IR no longer qualifies for it.'} ${many ? 'Make these moves' : 'Make this move'} along with the lineup${many ? 's' : ''}?</div>
      ${rows.map((r, i) => `<div class="lu-modal-box ir-lg">
        <label class="ir-name"><input type="checkbox" data-row="${i}" checked${many ? '' : ' hidden'}> ${esc(r.fix.leagueName)}</label>
        ${r.chk.off.map((p, j) => `<div class="ir-move">
          <div><b>${esc(luPlayerName(p))}</b> <span class="ir-sub">(${esc(tag(r, p))})</span> comes off IR ${r.chk.bring.includes(p) ? 'and starts' : 'to your bench'}</div>
          <label>To IR: <select data-row="${i}" data-off="${esc(p)}">
            ${r.chk.on.map((q, k) => `<option value="${esc(q)}"${k === j ? ' selected' : ''}>${esc(luPlayerName(q))} (${esc(tag(r, q))})</option>`).join('')}
            ${r.chk.open > 0 ? `<option value=""${j >= r.chk.on.length ? ' selected' : ''}>Nobody: use an open roster spot</option>` : ''}
          </select></label>
        </div>`).join('')}
        <div class="ir-warn" data-warn="${i}" role="status"></div>
        <div class="ir-err" data-err="${i}" role="alert"></div>
      </div>`).join('')}
      <div class="ir-btns">
        <button class="setup-btn go" data-act="yes">${many ? 'Make checked IR moves + set lineups' : 'Make IR move + set lineup'}</button>
        ${must ? '' : `<button class="ghost-btn" data-act="no">Set lineup${many ? 's' : ''} only</button>`}
        <button class="ghost-btn" data-act="cancel">Cancel</button>
      </div></div>`;
    const movesOf = i => [...ov.querySelectorAll(`select[data-row="${i}"]`)].map(s => ({ off: s.dataset.off, on: s.value }));
    const warn = () => rows.forEach((r, i) => {
      const moves = movesOf(i);
      ov.querySelector(`[data-warn="${i}"]`).textContent = r.waiting === null
        ? (moves.some(m => !m.on) ? '⚠ Couldn’t check for pending waiver claims that need this spot.' : '')
        : irSqueezes(r.chk, moves, r.waiting) ? `⚠ This takes the roster spot needed by ${luIrClaimText(r.waiting)}. The claim could fail${r.chk.on.length ? ' unless you move someone to IR instead' : ''}.` : '';
    });
    ov.addEventListener('change', warn);
    warn();
    const done = v => { document.removeEventListener('keydown', onKey); ov.remove(); resolve(v); };
    const onKey = e => { if (e.key === 'Escape') done(null); };
    ov.addEventListener('click', e => {
      if (e.target === ov) return done(null);
      const act = e.target.dataset?.act;
      if (act === 'cancel') return done(null);
      if (act === 'no') return done(rows.map(() => null));
      if (act !== 'yes') return;
      let bad = false;
      const out = rows.map((r, i) => {
        const err = ov.querySelector(`[data-err="${i}"]`); err.textContent = '';
        if (!ov.querySelector(`input[data-row="${i}"]`).checked) return null;
        const moves = movesOf(i);
        try { irNewReserve(r.chk, r.fix._roster.reserve, moves); } catch (x) { err.textContent = x.message; bad = true; }
        return moves;
      });
      if (!bad) done(out);
    });
    document.addEventListener('keydown', onKey);
    document.body.appendChild(ov);
    ov.querySelector('[data-act="yes"]').focus();
  });
}

if (typeof module !== 'undefined') module.exports = { irEligible, irCheck, irNewReserve, irReserveQuery, irSpotClaims, irSqueezes };
