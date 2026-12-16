// Waiver claims: claim vs immediate add, who gets dropped, and what is sent.
const test = require('node:test');
const assert = require('node:assert');
const W = require('../pages/waiver-claims.js');

// Week 15 2026, kickoffs in UTC. Thu 17 Dec 8:15 PM ET … Mon 21 Dec 8:15 PM ET
const games = [
  { home: 'SEA', away: 'LAR', kickoff: '2026-12-18T01:15Z' },
  { home: 'BUF', away: 'MIA', kickoff: '2026-12-20T18:00Z' },
  { home: 'DAL', away: 'NYG', kickoff: '2026-12-22T01:15Z' },
];
const pt = (d, h, m = 0) => W.wcZoned(2026, 12, d, h, m, 'America/Los_Angeles');
const base4 = s => parseInt(s, 4);
const st = (days, hour, now, o = {}) => W.wcStatus({ now, team: o.team === undefined ? 'BUF' : o.team, clearsAt: o.clearsAt,
  lock: W.wcWeekLock(games, o.dow ?? 2, now),
  settings: { daily_waivers: days ? 1 : 0, daily_waivers_days: days ? base4(days) : 5461, daily_waivers_hour: hour } });

test('zoned time, both sides of daylight saving', () => {
  assert.strictEqual(new Date(W.wcZoned(2026, 12, 16, 8, 5, 'America/Los_Angeles')).toISOString(), '2026-12-16T16:05:00.000Z');
  assert.strictEqual(new Date(W.wcZoned(2026, 9, 16, 8, 5, 'America/Los_Angeles')).toISOString(), '2026-09-16T15:05:00.000Z');
  assert.strictEqual(new Date(W.wcZoned(2026, 12, 33, 0, 5, 'America/Los_Angeles')).toISOString(), '2027-01-02T08:05:00.000Z');
});

test('weekly lock: from kickoff to Wed 3:05 AM ET', () => {
  const lock = W.wcWeekLock(games, 2, pt(18, 12));
  assert.strictEqual(new Date(lock.until).toISOString(), '2026-12-23T08:05:00.000Z');
  assert.strictEqual(new Date(W.wcWeekLock(games, 1, pt(18, 12)).until).toISOString(), '2026-12-22T08:05:00.000Z');
  assert.ok(W.wcGameLock(lock, 'SEA', pt(18, 12)));
  assert.strictEqual(W.wcGameLock(lock, 'BUF', pt(18, 12)), 0);
  assert.ok(W.wcGameLock(lock, null, pt(21, 20)));           // last game started: everyone
  assert.strictEqual(W.wcGameLock(lock, 'SEA', pt(23, 1)), 0);
  assert.strictEqual(W.wcWeekLock(null, 2, 0), null);        // no schedule: unknown, not "unlocked"
});

test('weekly league: free agent until his game starts', () => {
  assert.strictEqual(st('', 0, pt(18, 12)).status, 'free_agent');
  const s = st('', 0, pt(18, 12), { team: 'SEA' });
  assert.deepStrictEqual(s, { status: 'waiver', clearAt: Date.parse('2026-12-23T08:05Z') });
});

test('daily leagues', () => {
  // Every day at 8 AM Pacific
  assert.deepStrictEqual(st('1111111', 8, pt(17, 7)), { status: 'waiver', clearAt: pt(17, 8, 5) });
  assert.deepStrictEqual(st('1111111', 8, pt(17, 9)), { status: 'waiver', clearAt: pt(18, 8, 5) });
  // Mon open, Tue locked, Wed waivers then open, Thu–Sun open
  assert.deepStrictEqual(st('0230000', 8, pt(22, 12)), { status: 'waiver', clearAt: pt(23, 8, 5) });
  assert.deepStrictEqual(st('0230000', 8, pt(23, 7)), { status: 'waiver', clearAt: pt(23, 8, 5) });
  assert.strictEqual(st('0230000', 8, pt(23, 9)).status, 'free_agent');
  assert.strictEqual(st('0230000', 8, pt(18, 12)).status, 'free_agent');
  assert.deepStrictEqual(st('0230000', 8, pt(18, 12), { team: 'SEA' }), { status: 'waiver', clearAt: pt(23, 8, 5) });
  assert.strictEqual(st('2222222', 0, pt(18, 12)).status, 'locked');
});

test('a player dropped recently is on waivers, whatever the day', () => {
  const clearsAt = pt(19, 0, 5) / 1000;
  assert.deepStrictEqual(st('', 0, pt(18, 12), { clearsAt }), { status: 'waiver', clearAt: clearsAt * 1000 });
  assert.strictEqual(st('', 0, pt(20, 1), { clearsAt }).status, 'free_agent');
});

// ── Rosters ──
const league = (o = {}) => ({ status: 'in_season', roster_positions: ['QB', 'RB', 'FLEX', 'BN', 'BN', 'BN'],
  settings: { type: 2, waiver_type: 2, waiver_budget: 1000, waiver_bid_min: 1, ...o } });
const roster = (o = {}) => ({ roster_id: 3, players: ['1', '2', '3', '4', '5', '6', '7'], starters: ['1', '2', '3'], reserve: ['7'], taxi: null,
  settings: { waiver_budget_used: 770 }, ...o });
const people = { 1: ['Star QB', 'QB', 9000], 2: ['Bad Starter', 'RB', 1], 3: ['Flex Guy', 'WR', 500], 4: ['Deep WR', 'WR', 40],
  5: ['Good Stash', 'RB', 900], 6: ['Kicker', 'K', 0], 7: ['Hurt TE', 'TE', 0] };
const info = pid => ({ name: people[pid][0], pos: people[pid][1], value: people[pid][2], team: pid === '4' ? 'SEA' : 'BUF' });
const choices = (o = {}) => W.wcDropChoices({ league: o.league || league(), roster: o.roster || roster(), info, lock: W.wcWeekLock(games, 2, 0), at: o.at || 0 });

test('default drop: lowest-value bench player, never a starter, kicker or IR', () => {
  assert.strictEqual(W.wcOpenSpots(league(), roster()), 0);
  assert.strictEqual(W.wcDefaultDrop(0, choices(), true), '4');
  assert.strictEqual(W.wcDefaultDrop(1, choices(), true), '');
  assert.strictEqual(W.wcDefaultDrop(0, choices(), false), null);   // values didn't load: don't guess
  assert.strictEqual(W.wcDefaultDrop(0, choices({ at: pt(18, 12) }), true), '5');    // SEA has kicked off
  assert.strictEqual(W.wcDefaultDrop(0, choices({ at: pt(23, 8) }), true), '4');     // a claim clearing after the week
  assert.strictEqual(W.wcDefaultDrop(0, choices({ league: league({ best_ball: 1 }) }), true), '2');   // best ball has no starters
});

test('FAAB left', () => {
  assert.deepStrictEqual(W.wcBudget(league(), roster()), { total: 1000, left: 230, min: 1 });
  assert.strictEqual(W.wcBudget(league({ waiver_type: 0 }), roster()), null);
});

test('leagues that take no adds', () => {
  assert.strictEqual(W.wcLeagueBlock(league(), roster()), '');
  assert.match(W.wcLeagueBlock(league({ disable_adds: 1 }), roster()), /turned off/);
  assert.match(W.wcLeagueBlock({ ...league(), status: 'complete' }, roster()), /closed/);
  assert.match(W.wcLeagueBlock(league(), roster({ reserve: [] })), /1 over/);
  assert.strictEqual(W.wcPosAllowed(league(), 'K'), false);
  assert.strictEqual(W.wcPosAllowed(league(), 'WR'), true);
});

test('what stops a claim', () => {
  const chk = o => W.wcCheck({ league: league(o.lg), roster: roster(), budget: W.wcBudget(league(), roster()), kind: 'waiver', bid: '5', drop: '4', choices: choices(), addPos: 'RB', ...o });
  assert.strictEqual(chk({}), '');
  assert.match(chk({ bid: '0' }), /minimum/);
  assert.match(chk({ bid: '231' }), /only have \$230/);
  assert.match(chk({ bid: '2.5' }), /whole-dollar/);
  assert.match(chk({ bid: '' }), /whole-dollar/);
  assert.match(chk({ drop: null }), /full/);
  assert.match(chk({ drop: '7' }), /IR or taxi/);
  assert.match(chk({ drop: '99' }), /no longer/);
  assert.match(chk({ choices: choices({ at: pt(18, 12) }) }), /has started/);
  assert.match(chk({ kind: undefined }), /Can’t tell/);
  assert.strictEqual(chk({ kind: 'free_agent', bid: null }), '');
  assert.match(chk({ lg: { position_limit_qb: 1 }, addPos: 'QB' }), /allows 1 QB/);
  assert.strictEqual(chk({ lg: { position_limit_qb: 1 }, addPos: 'QB', drop: '1' }), '');
});

test('requests match what sleeper.com sends', () => {
  const c = W.wcClaimRequest({ leagueId: '123', rosterId: 3, add: '13346', drop: '5995', bid: 12 });
  assert.deepStrictEqual(c.variables, { leagueId: '123', k_adds: ['13346'], v_adds: [3], k_drops: ['5995'], v_drops: [3], k_settings: ['waiver_bid'], v_settings: [12] });
  const w = W.wcClaimRequest({ leagueId: '123', rosterId: 3, add: 'DEN', drop: null, bid: null });
  assert.ok(!('k_settings' in w.variables));
  assert.deepStrictEqual(w.variables.k_drops, []);
  const a = W.wcAddRequest({ leagueId: '123', rosterId: 3, add: '1', drop: '2' });
  assert.strictEqual(a.variables.type, 'free_agent');
  assert.ok(!('k_settings' in a.variables));
  assert.match(W.wcCancelRequest({ leagueId: '123', transactionId: '456', leg: 15 }).query, /league_id: "123", leg: 15, transaction_id: "456"/);
  for (const bad of [{ leagueId: 'espn_1' }, { rosterId: 0 }, { add: '1"' }, { add: null }, { bid: -1 }, { bid: 1.5 }])
    assert.throws(() => W.wcClaimRequest({ leagueId: '123', rosterId: 3, add: '1', drop: '2', bid: 1, ...bad }));
  assert.throws(() => W.wcCancelRequest({ leagueId: '123', transactionId: '4"', leg: 1 }));
});

// ── The panel's loader and sender (app/claims.js), with Sleeper stubbed ──
const vm = require('node:vm'), fs = require('node:fs'), path = require('node:path');
function panel({ pending = [], rosters, days = '1111111' } = {}) {
  const sent = [], lg = { ...league({ leg: 15, daily_waivers: 1, daily_waivers_days: base4(days), daily_waivers_hour: 8 }), scoring_settings: {} };
  const state = { rosters: rosters || [{ ...roster(), owner_id: 'me' }] };
  const ctx = { ...W, console, setTimeout, Date, document: { getElementById: () => null, activeElement: null },
    S: { userId: 'me', players: Object.fromEntries([...Object.entries(people), ['50', ['New Guy', 'WR']]].map(([id, p]) => [id, { full_name: p[0], position: p[1], team: 'BUF' }])), nflState: { season: '2026', leg: 15 } },
    WV: { fcMap: Object.fromEntries(Object.entries(people).map(([id, p]) => [id, p[2]])), rosteredByLeague: { 77: new Set() }, myByLeague: { 77: new Set() } }, RS: { leagueRosters: {} }, _seasonStats: { 1: {} },
    api: async p => p.endsWith('/rosters') ? state.rosters : lg, luNormPos: p => p, sleeperName: p => p?.full_name, playerSeasonPpg: () => 5, luCanWrite: () => true, esc: String,
    wvLeagues: () => [{ league_id: '77', name: 'L' }],
    // Every game a day away, so nothing is locked whenever this runs.
    fetch: async () => ({ ok: true, json: async () => games.map(g => ({ ...g, kickoff: new Date(Date.now() + 864e5).toISOString() })) }),
    sleeperGql: async ({ op, variables }) => {
      if (op === 'league_players') return { league_players: [] };
      if (op === 'league_transactions_filtered') return { [op]: pending };
      sent.push({ op, variables }); return { [op]: { transaction_id: '9', status: 'pending', adds: { 50: 3 }, settings: {} } };
    } };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../pages/app/claims.js'), 'utf8') + ';this.WC = WC;', ctx);
  return { ctx, sent, state };
}

test('panel: a player already going in another claim is labelled', async () => {
  const { ctx } = panel({ pending: [{ adds: { 60: 3 }, drops: { 4: 3 }, settings: { waiver_bid: 12 } }] });
  await ctx.wcStart('50');
  const r = ctx.WC.rows[0];
  assert.strictEqual(r.state, 'ready', r.err);
  assert.strictEqual(r.ctx.choices.find(c => c.pid === '4').tag, 'in a pending claim');
  assert.strictEqual(r.ctx.pendingBids, 12);
});

test('panel: sends the reviewed claim once; sends nothing if he was taken meanwhile', async () => {
  let p = panel();
  await p.ctx.wcStart('50');
  Object.assign(p.ctx.WC.rows[0], { sel: true, bid: '12' }); p.ctx.WC.step = 'review';
  await p.ctx.wcSend();
  assert.strictEqual(p.sent.length, 1);
  assert.strictEqual(p.sent[0].op, 'submit_waiver_claim');
  assert.deepStrictEqual(p.sent[0].variables.k_drops, ['4']);
  assert.match(p.ctx.WC.rows[0].sent, /Claim in for \$12, dropping Deep WR/);

  p = panel();
  await p.ctx.wcStart('50');
  p.ctx.WC.rows[0].sel = true; p.ctx.WC.step = 'review';
  p.state.rosters = [...p.state.rosters, { roster_id: 4, owner_id: 'x', players: ['50'] }];
  await p.ctx.wcSend();
  assert.strictEqual(p.sent.length, 0);
  assert.match(p.ctx.WC.rows[0].err, /Already on a roster/);
});

test('panel: a claim that turned into an immediate add is not sent', async () => {
  const p = panel({ days: '0000000' });
  await p.ctx.wcStart('50');
  const r = p.ctx.WC.rows[0];
  assert.strictEqual(r.ctx.kind, 'free_agent');
  r.ctx.kind = 'waiver'; r.bid = '5'; r.sel = true; p.ctx.WC.step = 'review';
  await p.ctx.wcSend();
  assert.strictEqual(p.sent.length, 0);
  assert.match(r.err, /added immediately here now/);
});
