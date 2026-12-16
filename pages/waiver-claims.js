// Waiver claims — the rules and the requests. Pure: no DOM, no fetch.
// UI: app/claims.js. Tests: tests/waiver-claims.test.js.
//
// Sleeper has two different writes: submit_waiver_claim (a bid that processes
// later and can be cancelled) and league_create_transaction (an add that happens
// NOW). Which one applies is per league AND per player. wcStatus() mirrors the
// rule in Sleeper's own web client; the day/hour decoding was checked against the
// times real claims processed in 78 leagues (Dec 2026). If an input is missing,
// callers must not guess: an immediate add can't be undone.

const WC_TZ = 'America/Los_Angeles';   // waiver hours are Pacific
const WC_ET = 'America/New_York';      // the weekly game lock is Eastern
const WC_DAY = { FA: '0', WAIVER: '1', LOCKED: '2', WAIVER_FA: '3' };

// ── Clock helpers ──
function wcParts(ms, tz) {
  const o = {};
  for (const p of new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', weekday: 'short',
    year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }).formatToParts(new Date(ms))) o[p.type] = p.value;
  return { y: +o.year, m: +o.month, d: +o.day, h: +o.hour, min: +o.minute,
           dow: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(o.weekday) };
}
// Wall-clock time in tz → epoch ms. Day overflow (d + 3) is fine.
function wcZoned(y, m, d, h, min, tz) {
  const want = Date.UTC(y, m - 1, d, h, min);
  let t = want;
  for (let i = 0; i < 2; i++) {
    const p = wcParts(t, tz);
    t += want - Date.UTC(p.y, p.m - 1, p.d, p.h, p.min);
  }
  return t;
}

// ── The weekly game lock ──
// Once a team kicks off, its free agents are on waivers until the league's clear
// day (waiver_day_of_week 1 Tue · 2 Wed · 3 Thu, 3:05 AM ET). Once the last game
// has started, so is everyone else. games = /api/espn/games rows for the league's
// current week; null = unknown, and the caller must not go on.
function wcWeekLock(games, dow, now) {
  if (!games?.length) return null;
  const ks = games.map(g => +new Date(g.kickoff)).filter(Number.isFinite).sort((a, b) => a - b);
  if (!ks.length) return null;
  const last = ks[ks.length - 1];
  const target = { 1: 2, 2: 3, 3: 4 }[dow] || 2;
  const first = wcParts(ks[0], WC_ET);
  let add = 1;
  const dowAt = n => (first.dow + n) % 7;
  while (dowAt(add) !== 2) add++;
  while (dowAt(add) !== target) add++;
  let until = wcZoned(first.y, first.m, first.d + add, 3, 5, WC_ET);
  // A game after the clear time (a Wednesday kickoff) holds the lock to the end of its day.
  if (last > until && ks[0] <= now) { const p = wcParts(last, WC_ET); until = wcZoned(p.y, p.m, p.d + 1, 0, 0, WC_ET); }
  const kick = {};
  for (const g of games) kick[g.home] = kick[g.away] = +new Date(g.kickoff);
  return { active: [1, 2, 3].includes(dow), until, last, kick };
}
// Locked by the week's games right now → when that ends, else 0.
function wcGameLock(lock, team, now) {
  if (!lock.active || now >= lock.until) return 0;
  if (now >= lock.last) return lock.until;
  return team && lock.kick[team] <= now ? lock.until : 0;
}
// Can't be dropped at `at`: his game has started and the week isn't over.
function wcStarted(lock, team, at) {
  return !!(lock && team && lock.kick[team] <= at && at < lock.until);
}

function wcDays(n) { return n == null ? '1111111' : Number(n).toString(4).padStart(7, '0'); }   // Monday first

// → { status: 'free_agent' | 'waiver' | 'locked', clearAt }
function wcStatus({ clearsAt, team, lock, settings, now }) {
  const st = settings || {};
  let status = 'free_agent', u = 0;
  const own = clearsAt ? Number(clearsAt) * 1000 : 0;   // dropped recently
  if (own > now) { u = own; status = 'waiver'; }
  const game = wcGameLock(lock, team, now);
  if (game > u) { u = game; status = 'waiver'; }
  if (st.daily_waivers) {
    const days = wcDays(st.daily_waivers_days);
    if (days === '2222222') return { status: 'locked', clearAt: 0 };
    const p = wcParts(u || now, WC_TZ);
    const at = n => wcZoned(p.y, p.m, p.d + n, st.daily_waivers_hour || 0, 5, WC_TZ);
    const monFirst = (p.dow + 6) % 7;
    let passed = false;
    for (let n = 0; n < 8; n++) {
      const day = days[(monFirst + n) % 7], t = at(n);
      if (day === WC_DAY.WAIVER || (passed && (day === WC_DAY.WAIVER_FA || day === WC_DAY.FA))) {
        if (t >= u && t >= now) { u = t; status = 'waiver'; break; }
        passed = true;
      } else if (day === WC_DAY.WAIVER_FA) {
        if (t > u && t > now) { u = t; status = 'waiver'; }
        break;
      } else if (day === WC_DAY.FA) break;
    }
  }
  return { status, clearAt: status === 'waiver' ? u : 0 };
}

// ── League + roster facts ──
function wcActiveSize(league) {
  return (league?.roster_positions || []).filter(p => p !== 'IR' && p !== 'TAXI').length;
}
// Negative = already over the limit.
function wcOpenSpots(league, roster) {
  return wcActiveSize(league) - (roster.players || []).length + (roster.reserve || []).length + (roster.taxi || []).length;
}
// null when the league doesn't use FAAB.
function wcBudget(league, roster) {
  const st = league?.settings || {};
  if (st.waiver_type !== 2) return null;
  const total = Number(st.waiver_budget ?? 100);
  return { total, left: Math.max(0, total - Number(roster.settings?.waiver_budget_used || 0)), min: Number(st.waiver_bid_min || 0) };
}
// Why this league takes no adds at all, or ''.
function wcLeagueBlock(league, roster) {
  const st = league?.settings || {};
  if (!league?.roster_positions) return 'League settings didn’t load';
  if (!roster) return 'Your team wasn’t found';
  if (roster.settings?.eliminated) return 'Your team is eliminated';
  if (st.disable_adds) return 'The commissioner has turned off adds';
  const live = ['in_season', 'post_season'].includes(league.status)
    || (league.status === 'pre_draft' && (st.type === 1 || st.type === 2) && st.offseason_adds === 1 && league.previous_league_id);
  if (!live) return 'Adds are closed in this league right now';
  if (wcOpenSpots(league, roster) < 0) return `Your roster is already ${-wcOpenSpots(league, roster)} over the limit`;
  return '';
}
const WC_SPECIAL = { K: ['K'], DEF: ['DEF'], DL: ['DL', 'DE', 'DT', 'IDP_FLEX'], LB: ['LB', 'IDP_FLEX'], DB: ['DB', 'CB', 'S', 'IDP_FLEX'] };
function wcPosAllowed(league, pos) {
  const need = WC_SPECIAL[pos];
  return !need || (league.roster_positions || []).some(p => need.includes(p));
}

// Who could be dropped. `info(pid)` → {name, pos, team, value, label, rank}; value null = unknown.
// group: 'bench' (the only one auto-picked from) · 'special' · 'other' · 'started'
// Kickers, D/ST and IDP are never auto-picked: FantasyCalc doesn't price them, and
// in a devy league they are placeholders for college players.
function wcDropChoices({ league, roster, info, lock, at }) {
  const kept = new Set([...(roster.reserve || []), ...(roster.taxi || [])].map(String));
  const starting = new Set(league.settings?.best_ball ? [] : (roster.starters || []).map(String));
  const rows = (roster.players || []).map(String).map(pid => {
    const p = info(pid);
    const group = wcStarted(lock, p.team, at) ? 'started'
      : kept.has(pid) || starting.has(pid) ? 'other'
      : !['QB', 'RB', 'WR', 'TE'].includes(p.pos) ? 'special' : 'bench';
    // An IR or taxi player doesn't hold an active spot, so dropping him makes no room.
    return { pid, ...p, group, frees: !kept.has(pid), tag: kept.has(pid) ? 'IR/taxi' : starting.has(pid) ? 'starting' : '' };
  });
  const v = r => r.value ?? -1;
  return rows.sort((a, b) => v(a) - v(b) || (a.ppg ?? -1) - (b.ppg ?? -1) || (b.rank ?? 1e9) - (a.rank ?? 1e9));
}
// '' = no drop. null = a drop is needed but none can be suggested.
function wcDefaultDrop(open, choices, hasValues) {
  if (open > 0) return '';
  return hasValues ? (choices.find(c => c.group === 'bench')?.pid ?? null) : null;
}

// Why this claim can't be sent, or ''.
function wcCheck({ league, roster, budget, kind, bid, drop, choices, addPos }) {
  if (kind !== 'waiver' && kind !== 'free_agent') return 'Can’t tell if he is on waivers here';
  const d = drop ? choices.find(c => c.pid === String(drop)) : null;
  if (drop && !d) return 'The player to drop is no longer on your roster';
  if (d?.group === 'started') return `${d.name}’s game has started, so he can’t be dropped`;
  if (wcOpenSpots(league, roster) <= 0 && !d) return 'Your roster is full: pick a player to drop';
  if (wcOpenSpots(league, roster) <= 0 && !d.frees) return `${d.name} is on IR or taxi, so dropping him doesn’t open a spot`;
  const limit = league.settings?.['position_limit_' + String(addPos).toLowerCase()];
  if (limit > 0) {
    const n = choices.filter(c => c.pos === addPos).length + 1 - (d?.pos === addPos ? 1 : 0);
    if (n > limit) return `This league allows ${limit} ${addPos}${limit === 1 ? '' : 's'}: drop one to add another`;
  }
  if (kind === 'waiver' && budget) {
    if (bid === '' || bid == null || !/^\d+$/.test(String(bid))) return 'Enter a whole-dollar bid';
    if (Number(bid) < budget.min) return `The minimum bid is $${budget.min}`;
    if (Number(bid) > budget.left) return `You only have $${budget.left} left`;
  }
  return '';
}

// ── Requests ── the operations sleeper.com sends. Each → {op, query, variables} for sleeperGql.
function wcIds(leagueId, rosterId, add, drop) {
  if (!/^\d+$/.test(String(leagueId))) throw new Error('Not a Sleeper league: ' + leagueId);
  const rid = Number(rosterId);
  if (!Number.isInteger(rid) || rid <= 0) throw new Error('Bad roster id: ' + rosterId);
  for (const p of [add, drop]) if (p && !/^[A-Za-z0-9]+$/.test(String(p))) throw new Error('Bad player id: ' + p);
  if (!add) throw new Error('No player to add');
  return { leagueId: String(leagueId), k_adds: [String(add)], v_adds: [rid], k_drops: drop ? [String(drop)] : [], v_drops: drop ? [rid] : [] };
}
const WC_TX_FIELDS = 'transaction_id type status leg adds drops roster_ids settings created';
function wcClaimRequest({ leagueId, rosterId, add, drop, bid }) {
  const variables = wcIds(leagueId, rosterId, add, drop);
  if (bid != null) {
    if (!Number.isInteger(bid) || bid < 0) throw new Error('Bad bid: ' + bid);
    variables.k_settings = ['waiver_bid']; variables.v_settings = [bid];
  }
  return { op: 'submit_waiver_claim', variables, query: `mutation submit_waiver_claim($leagueId: String!, $k_adds: [String], $v_adds: [Int], $k_drops: [String], $v_drops: [Int], $k_settings: [String], $v_settings: [Int]) {
    submit_waiver_claim(league_id: $leagueId, k_adds: $k_adds, v_adds: $v_adds, k_drops: $k_drops, v_drops: $v_drops, k_settings: $k_settings, v_settings: $v_settings) { ${WC_TX_FIELDS} }
  }` };
}
function wcAddRequest({ leagueId, rosterId, add, drop }) {
  return { op: 'league_create_transaction', variables: { ...wcIds(leagueId, rosterId, add, drop), type: 'free_agent' },
    query: `mutation league_create_transaction($leagueId: String!, $type: String!, $k_adds: [String], $v_adds: [Int], $k_drops: [String], $v_drops: [Int]) {
    league_create_transaction(league_id: $leagueId, type: $type, k_adds: $k_adds, v_adds: $v_adds, k_drops: $k_drops, v_drops: $v_drops) { ${WC_TX_FIELDS} }
  }` };
}
function wcCancelRequest({ leagueId, transactionId, leg }) {
  if (![leagueId, transactionId, leg].every(v => /^\d+$/.test(String(v)))) throw new Error('Bad claim id');
  return { op: 'cancel_waiver_claim', variables: {}, query: `mutation cancel_waiver_claim {
    cancel_waiver_claim(league_id: "${leagueId}", leg: ${leg}, transaction_id: "${transactionId}") { ${WC_TX_FIELDS} }
  }` };
}
// Per-player waiver clocks for one league.
function wcPlayersRequest(leagueId) {
  if (!/^\d+$/.test(String(leagueId))) throw new Error('Not a Sleeper league: ' + leagueId);
  return { op: 'league_players', variables: {}, query: `query league_players { league_players(league_id: "${leagueId}") { player_id settings } }` };
}
function wcPendingRequest(leagueId, rosterId) {
  wcIds(leagueId, rosterId, '1');
  return { op: 'league_transactions_filtered', variables: {}, query: `query league_transactions_filtered {
    league_transactions_filtered(league_id: "${leagueId}", roster_id_filters: [${Number(rosterId)}], type_filters: ["waiver"], leg_filters: [], status_filters: ["pending"]) { ${WC_TX_FIELDS} }
  }` };
}

if (typeof module !== 'undefined') module.exports = { wcParts, wcZoned, wcWeekLock, wcGameLock, wcStarted, wcStatus, wcOpenSpots, wcBudget,
  wcLeagueBlock, wcPosAllowed, wcDropChoices, wcDefaultDrop, wcCheck, wcClaimRequest, wcAddRequest, wcCancelRequest, wcPlayersRequest, wcPendingRequest };
