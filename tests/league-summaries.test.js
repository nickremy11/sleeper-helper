// The League Summaries rules that only show up once the regular season ends.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const pages = path.join(__dirname, '..', 'pages');
const src = ['shared-core.js', 'shared-utils.js', 'league-engine.js', 'playoff-money.js', 'app/league-summaries.js'].map(f => fs.readFileSync(path.join(pages, f), 'utf8')).join('\n');
const ctx = { console, URLSearchParams, location: { hostname: 'helper.ffhistorian.com' }, window: { addEventListener() {} },
  mapLimit: (xs, n, fn) => Promise.all(xs.map(fn)), S: { leagueDetails: {}, leagues: [] }, LS: { brackets: {} }, rsLeagueCategory: () => 'dynasty' };
vm.createContext(ctx);
const E = vm.runInContext(`${src}\n;({ lsProjPick, lsClinched, lsClinchLevel, lsFetchBrackets, lsTradeDeadline, lsDeadlineCell, lsTradesClosed, LS_SORT_KEYS })`, ctx);

// 8 teams, 4 make it. Max PF is lowest for playoff team 4, so it used to push everyone below it down a slot.
const stats = (wins, maxPf) => Object.fromEntries(wins.map((w, i) => [i + 1, { wins: w, fpts: 1000 - i, maxPf: maxPf[i] }]));
const league = (my, banked) => ({ myRosterId: my, banked, playoffTeams: 4, standing: my,
  rosterStats: stats([12, 11, 10, 9, 8, 5, 3, 1], [2000, 1900, 1800, 1100, 1700, 1600, 1300, 1200]) });
const lg = { league_id: 'L' };
ctx.S.leagueDetails.L = { settings: { playoff_week_start: 15, playoff_teams: 4 } };

test('pick if missed: every team during the season, non-playoff teams once it ends', () => {
  ctx.LS.brackets = {};
  assert.strictEqual(E.lsProjPick(lg, league(5, 13)).pick, 5);
  assert.strictEqual(E.lsProjPick(lg, league(5, 14)).pick, 4);
  assert.strictEqual(E.lsProjPick(lg, league(5, 14)).of, 4);
  assert.strictEqual(E.lsProjPick(lg, league(4, 14)), null);   // made it
  // The bracket beats the record order: team 5 in, team 4 out
  ctx.LS.brackets = { L: { data: [{ r: 1, m: 1, t1: 1, t2: 5 }, { r: 1, m: 2, t1: 2, t2: 3 }] } };
  assert.strictEqual(E.lsProjPick(lg, league(5, 14)), null);
  assert.strictEqual(E.lsProjPick(lg, league(4, 14)).pick, 1);
});

test('clinched: a tie counts against me until no games are left', () => {
  const d = { myRosterId: 4, standing: 4, playoffTeams: 4, banked: 13, rosterStats: stats([12, 11, 10, 8, 8, 5, 3, 1], Array(8).fill(1)) };
  assert.strictEqual(E.lsClinched(d, 14), false);
  assert.strictEqual(E.lsClinched({ ...d, banked: 14 }, 14), true);
  assert.strictEqual(E.lsClinched({ ...d, banked: 14, standing: 5, myRosterId: 5 }, 14), false);
  assert.strictEqual(E.lsClinched({ ...d, banked: 14, standing: 1 }, -1), false);   // no playoffs
});

test('clinch level: 1 seed, then bye, then playoffs', () => {
  const at = (my, banked = 14) => E.lsClinchLevel(lg, { ...league(my, banked), playoffTeams: 6 });   // 6 teams: 2 byes
  assert.deepStrictEqual([1, 2, 3, 6, 7].map(my => at(my)), ['one', 'bye', 'po', 'po', null]);
  assert.strictEqual(at(1, 13), 'bye');   // team 2 can still tie for the top
});

test('season over: odds and clinches follow the bracket, and an edit to it', async () => {
  const entry = my => ({ ...league(my, 14), allPlayoffOdds: {} });
  const read = async (my, data) => {
    const d = entry(my);
    Object.assign(ctx.S, { leagues: [lg], nflState: { season_type: 'regular', leg: 15, week: 15 } });
    ctx.lsIsGuillotine = () => false;
    ctx.LS.leagueData = { L: d }; ctx.LS.brackets = {};
    ctx.api = async () => data;
    const both = await Promise.all([E.lsFetchBrackets(), E.lsFetchBrackets()]);
    assert.deepStrictEqual([...both], [true, true]);
    return d;
  };
  const orig  = [{ r: 1, m: 1, t1: 1, t2: 4 }, { r: 1, m: 2, t1: 2, t2: 3 }];
  const moved = [{ r: 1, m: 1, t1: 1, t2: 5 }, { r: 1, m: 2, t1: 2, t2: 3 }];
  const got = [];
  for (const [my, b] of [[4, orig], [5, orig], [4, moved], [5, moved], [5, []], [1, moved]]) {
    const d = await read(my, b);
    got.push([d.playoffOdds, E.lsClinchLevel(lg, d)]);
  }
  // No bracket to read: no change to the odds here, and clinches come from the standings
  assert.deepStrictEqual(got, [[1, 'po'], [0, null], [0, null], [1, 'po'], [0, null], [1, 'one']]);
});

test('trade deadline: every platform, passed / upcoming / none / off / unknown', () => {
  const now = new Date(2026, 10, 10, 12);   // Tue Nov 10 2026 = week 10
  ctx.S.nflState = { season: '2026', season_type: 'regular', leg: 10, week: 10, season_start_date: '2026-09-09' };
  const sl = (settings, status = 'in_season') => {
    ctx.S.leagueDetails.T = { settings, status };
    return E.lsTradeDeadline({ league_id: 'T' }, null, now);
  };
  const is = (t, o) => { for (const k in o) assert.strictEqual(t[k], o[k], k); };
  is(sl({ trade_deadline: 12 }), { kind: 'on', week: 12, passed: false, now: false });
  is(sl({ trade_deadline: 10 }), { passed: false, now: true });
  is(sl({ trade_deadline: 9 }), { passed: true });
  is(sl({ trade_deadline: 12 }, 'complete'), { passed: true });
  is(sl({ trade_deadline: 99 }), { kind: 'none' });
  is(sl({ trade_deadline: 12, disable_trades: 1 }), { kind: 'off' });
  assert.strictEqual(sl({}), null);

  // Closed = passed or trades off. Unread, none and a league renewed for next season stay open.
  const closed = (settings, extra) => { ctx.S.leagueDetails.T = { settings, status: 'in_season', ...extra }; return E.lsTradesClosed({ league_id: 'T' }, null, now); };
  assert.deepStrictEqual([{ trade_deadline: 9 }, { disable_trades: 1 }, { trade_deadline: 10 }, { trade_deadline: 99 }, {}].map(s => closed(s)), [true, true, false, false, false]);
  assert.strictEqual(closed({ trade_deadline: 9 }, { season: '2027', status: 'pre_draft' }), false);

  const espn = ts => E.lsTradeDeadline({ league_id: 'E', source: 'espn' }, { _espn: { settings: { tradeSettings: ts } } }, now);
  is(espn({ deadlineDate: +new Date(2026, 10, 18, 12) }), { week: 11, passed: false, now: false });
  is(espn({ deadlineDate: +new Date(2026, 10, 9, 12) }), { week: 9, passed: true });   // Monday still belongs to week 9
  is(espn({}), { kind: 'none' });
  assert.strictEqual(E.lsTradeDeadline({ league_id: 'E', source: 'espn' }, null, now), null);

  const via = (src, extra) => E.lsTradeDeadline({ league_id: 'P', source: src, settings: { trade_deadline: 99 }, ...extra }, null, now);
  is(via('mfl', { _mfl: { trade_deadline_at: +new Date(2026, 10, 14) } }), { week: 10, now: true });
  is(via('mfl', { _mfl: { trade_deadline_at: 0 } }), { kind: 'none' });
  assert.strictEqual(via('mfl', { _mfl: {} }), null);   // unread, not "none"
  is(via('yahoo', { _yahoo: { trade_end_date: '2026-11-10' } }), { week: 10, passed: false });   // good through the day
  is(via('yahoo', { _yahoo: { trade_end_date: '2026-11-09' } }), { passed: true });
  assert.strictEqual(via('yahoo', { _yahoo: {} }), null);

  const key = t => E.LS_SORT_KEYS.deadline({ deadline: t });
  const order = [sl({ trade_deadline: 10 }), sl({ trade_deadline: 12 }), sl({ trade_deadline: 9 }), sl({ trade_deadline: 99 }), sl({ disable_trades: 1 })].map(key);
  assert.deepStrictEqual([...order].sort((a, b) => b - a), order);
  assert.match(E.lsDeadlineCell(espn({ deadlineDate: +new Date(2026, 10, 9, 12) })), /Week 9.*Nov 9 · passed/);
  assert.match(E.lsDeadlineCell(null), /—/);
});
