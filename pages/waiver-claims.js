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
// ir = wcIrState: someone on IR who has to come off holds a spot like anyone else, so dropping him makes room.
function wcDropChoices({ league, roster, info, lock, at, now = at, ir = null }) {
  const kept = new Set([...(roster.reserve || []), ...(roster.taxi || [])].map(String));
  const starting = new Set(league.settings?.best_ball ? [] : (roster.starters || []).map(String));
  const rows = (roster.players || []).map(String).map(pid => {
    const p = info(pid);
    const group = wcStarted(lock, p.team, at) ? 'started'
      : kept.has(pid) || starting.has(pid) ? 'other'
      : !['QB', 'RB', 'WR', 'TE'].includes(p.pos) ? 'special' : 'bench';
    // An IR or taxi player doesn't hold an active spot, so dropping him makes no room.
    const off = !!ir?.off.includes(pid);
    return { pid, ...p, group, frees: !kept.has(pid) || off, nowLocked: wcStarted(lock, p.team, now),
      tag: off ? 'has to come off IR' : kept.has(pid) ? 'IR/taxi' : starting.has(pid) ? 'starting' : '' };
  });
  const v = r => r.value ?? -1;
  return rows.sort((a, b) => v(a) - v(b) || (a.ppg ?? -1) - (b.ppg ?? -1) || (b.rank ?? 1e9) - (a.rank ?? 1e9));
}

// ── Making room ──
// A row's `picks` is one entry per spot that has to be made (at least one): a player
// id = drop him, 'ir:' + id = move him to IR, '' = nothing, null = not chosen yet.

// IR as Sleeper sees it (the rules are irEligible's, passed in as eligible(pid) → true /
// false, undefined = unknown player, skipped as Sleeper does).
// off = on IR but no longer qualifies: Sleeper takes no adds until he is off it.
// on = could go on IR. free = IR spots once `off` have left.
function wcIrState({ league, roster, eligible, lock, now, info }) {
  const slots = Number(league.settings?.reserve_slots || 0);
  const ids = a => (a || []).map(String).filter(p => p && p !== '0');
  const reserve = ids(roster.reserve), away = new Set([...reserve, ...ids(roster.taxi)]);
  if (!(slots > 0)) return { off: [], on: [], free: 0, reserve };
  const off = reserve.filter(p => eligible(p) === false);
  const starting = new Set(league.settings?.best_ball ? [] : ids(roster.starters));
  const on = ids(roster.players).filter(p => !away.has(p) && eligible(p)).map(pid => {
    const p = info(pid);
    return { pid, ...p, why: wcStarted(lock, p.team, now) ? 'game started' : starting.has(pid) ? 'starting: bench him first' : '' };
  });
  return { off, on, free: Math.max(0, slots - (reserve.length - off.length)), reserve };
}
// Spots to make: one for him, one for everybody coming off IR, plus any the roster is already over by.
function wcNeed(open, ir) { return Math.max(0, 1 + (ir?.off.length || 0) - open); }

// IR first, since that loses nobody, then the lowest-value bench players.
function wcDefaultPicks(open, choices, hasValues, ir) {
  const need = wcNeed(open, ir);
  if (!need) return [''];
  const picks = (ir?.on || []).filter(p => !p.why && ['QB', 'RB', 'WR', 'TE'].includes(p.pos))
    .sort((a, b) => (a.irRank ?? 99) - (b.irRank ?? 99)).slice(0, Math.min(need, ir?.free || 0)).map(p => 'ir:' + p.pid);
  const bench = hasValues ? choices.filter(c => c.group === 'bench' && !picks.includes('ir:' + c.pid)) : [];
  while (picks.length < need) picks.push(bench.shift()?.pid ?? null);
  return picks;
}

// What the picks mean, in the order it is done:
//   now    dropped right away, before the claim: Sleeper takes nothing while the IR is
//          wrong, and the man coming off it needs a spot today, not when the claim clears
//   on/off the IR move, also right away. reserve = the new IR list, null = leave it alone
//   later  dropped by the claim (or add) itself, so only if it goes through
function wcPlan({ open, choices, ir, picks }) {
  const ids = (picks || []).filter(Boolean);
  const on = ids.filter(p => p.startsWith('ir:')).map(p => p.slice(3)), drops = ids.filter(p => !p.startsWith('ir:'));
  const off = (ir?.off || []).filter(p => !drops.includes(p));
  let now = [], later = drops;
  if (ir?.off.length) {
    now = drops.filter(p => ir.off.includes(p));
    let short = off.length - on.length - open;
    later = drops.filter(p => !now.includes(p));
    // Someone whose game has started can still go later, with the claim.
    while (short-- > 0 && later.length) now.push(later.splice(Math.max(0, later.findIndex(p => !choices.find(c => c.pid === p)?.nowLocked)), 1)[0]);
  }
  const reserve = on.length || off.length ? [...ir.reserve.filter(p => !off.includes(p) && !now.includes(p)), ...on] : null;
  return { now, on, off, later, reserve };
}

// Why this claim can't be sent, or ''.
function wcCheck({ league, budget, kind, bid, picks, choices, addPos, open, ir }) {
  if (kind !== 'waiver' && kind !== 'free_agent') return 'Can’t tell if he is on waivers here';
  const need = wcNeed(open, ir), plan = wcPlan({ open, choices, ir, picks });
  const drops = [...plan.now, ...plan.later], find = p => choices.find(c => c.pid === p);
  if (new Set([...drops, ...plan.on]).size !== drops.length + plan.on.length) return 'The same player is picked twice';
  for (const p of plan.on) {
    const x = ir?.on.find(q => q.pid === p);
    if (!x) return `${find(p)?.name || 'That player'} can’t go on IR any more`;
    if (x.why) return `${x.name} can’t go on IR (${x.why})`;
  }
  if (plan.on.length > (ir?.free || 0)) return ir?.free ? `You only have ${ir.free} IR spot${ir.free === 1 ? '' : 's'}` : 'You have no free IR spot';
  for (const p of drops) {
    const d = find(p);
    if (!d) return 'The player to drop is no longer on your roster';
    if (d.group === 'started' || (plan.now.includes(p) && d.nowLocked)) return `${d.name}’s game has started, so he can’t be dropped`;
    if (need && !d.frees) return `${d.name} is on IR or taxi, so dropping him doesn’t open a spot`;
  }
  const short = need - drops.length - plan.on.length;
  if (short > 0) return need === 1 ? 'Your roster is full: pick a player to drop' : `You need ${need} spots: pick ${short} more player${short === 1 ? '' : 's'}`;
  const limit = league.settings?.['position_limit_' + String(addPos).toLowerCase()];
  if (limit > 0) {
    // IR and taxi don't count toward it (Sleeper's rule).
    const n = 1 + choices.filter(c => c.pos === addPos && c.frees && !drops.includes(c.pid) && !plan.on.includes(c.pid)).length;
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
function wcIds(leagueId, rosterId, add, drops = []) {
  if (!/^\d+$/.test(String(leagueId))) throw new Error('Not a Sleeper league: ' + leagueId);
  const rid = Number(rosterId);
  if (!Number.isInteger(rid) || rid <= 0) throw new Error('Bad roster id: ' + rosterId);
  for (const p of [add, ...drops]) if (p != null && !/^[A-Za-z0-9]+$/.test(String(p))) throw new Error('Bad player id: ' + p);
  if (!add && !drops.length) throw new Error('No player to add');
  return { leagueId: String(leagueId), k_adds: add ? [String(add)] : [], v_adds: add ? [rid] : [], k_drops: drops.map(String), v_drops: drops.map(() => rid) };
}
const WC_TX_FIELDS = 'transaction_id type status leg adds drops roster_ids settings created';
function wcClaimRequest({ leagueId, rosterId, add, drops, bid }) {
  if (!add) throw new Error('No player to add');
  const variables = wcIds(leagueId, rosterId, add, drops);
  if (bid != null) {
    if (!Number.isInteger(bid) || bid < 0) throw new Error('Bad bid: ' + bid);
    variables.k_settings = ['waiver_bid']; variables.v_settings = [bid];
  }
  return { op: 'submit_waiver_claim', variables, query: `mutation submit_waiver_claim($leagueId: String!, $k_adds: [String], $v_adds: [Int], $k_drops: [String], $v_drops: [Int], $k_settings: [String], $v_settings: [Int]) {
    submit_waiver_claim(league_id: $leagueId, k_adds: $k_adds, v_adds: $v_adds, k_drops: $k_drops, v_drops: $v_drops, k_settings: $k_settings, v_settings: $v_settings) { ${WC_TX_FIELDS} }
  }` };
}
// Happens at once. add = null only drops.
function wcAddRequest({ leagueId, rosterId, add, drops }) {
  return { op: 'league_create_transaction', variables: { ...wcIds(leagueId, rosterId, add, drops), type: 'free_agent' },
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
// The rosters as they are this second, with current injury statuses (REST can be a few seconds behind).
function wcRosterRequest(leagueId) {
  if (!/^\d+$/.test(String(leagueId))) throw new Error('Not a Sleeper league: ' + leagueId);
  return { op: 'league_rosters', variables: {}, query: `query league_rosters { league_rosters(league_id: "${leagueId}") { roster_id players starters reserve taxi player_map } }` };
}
function wcPendingRequest(leagueId, rosterId) {
  wcIds(leagueId, rosterId, '1');
  return { op: 'league_transactions_filtered', variables: {}, query: `query league_transactions_filtered {
    league_transactions_filtered(league_id: "${leagueId}", roster_id_filters: [${Number(rosterId)}], type_filters: ["waiver"], leg_filters: [], status_filters: ["pending"]) { ${WC_TX_FIELDS} }
  }` };
}

if (typeof module !== 'undefined') module.exports = { wcParts, wcZoned, wcWeekLock, wcGameLock, wcStarted, wcStatus, wcOpenSpots, wcBudget,
  wcLeagueBlock, wcPosAllowed, wcDropChoices, wcIrState, wcNeed, wcDefaultPicks, wcPlan, wcCheck, wcClaimRequest, wcAddRequest, wcCancelRequest, wcPlayersRequest, wcRosterRequest, wcPendingRequest };
