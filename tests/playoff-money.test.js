// This week's bracket games priced live, on the Scoreboard's own maths (playoff-money.js).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const pages = path.join(__dirname, '..', 'pages');
const src = ['shared-core.js', 'shared-utils.js', 'league-engine.js', 'miracle.js', 'matchup-tracker.js', 'league-matchups.js', 'playoff-money.js']
  .map(f => fs.readFileSync(path.join(pages, f), 'utf8')).join('\n');
const P = (id, team, position = 'QB') => [id, { player_id: id, full_name: 'Player ' + id, team, position, fantasy_positions: [position] }];
const ctx = { console, URLSearchParams, location: { hostname: 'helper.ffhistorian.com' }, addEventListener() {}, API: '/api',
  localStorage: { getItem: () => null, setItem() {} }, mnmName: p => p,
  S: { leagueDetails: {}, leagues: [], rid: {}, espnSkips: [], userId: 'me', season: '2026', week: 16, espnSettings: { swid: '{ME}' },
    nflState: { season: '2026', season_type: 'regular', leg: 16, week: 16, display_week: 16 },
    playerMap: Object.fromEntries([P('a', 'PHI'), P('b', 'PHI'), P('c', 'DET'), P('d', 'DET')]) },
  LS: { brackets: {}, leagueData: {} } };
ctx.window = ctx;
vm.createContext(ctx);
const E = vm.runInContext(`${src}\n;({ lsSetLive, lsRoundWin, lsTitleOddsFor, lmSide, lmEvaluate, lmGameFrac, fetchLeagueMatchup, LM_ESPN_WEEK })`, ctx);
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} vs ${b}`);
const G = (home, state) => ({ home, away: home + 'x', state, period: 1, clock: '15:00', kickoff: '2026-12-25T18:00Z' });

const lg = { league_id: 'L', name: 'L', roster_positions: ['QB'], scoring_settings: { pass_yd: 0.1 }, settings: { playoff_week_start: 16, playoff_teams: 4 } };
const team = (rid, mid, pid, pts) => ({ roster_id: rid, matchup_id: mid, starters: [pid], players: [pid], players_points: { [pid]: pts }, points: pts });
const setup = (games, settings = {}) => {
  const l = { ...lg, settings: { ...lg.settings, ...settings } };
  ctx.S.leagueDetails.L = l; ctx.S.nflGames = games;
  ctx.S.mnmProj = { a: { pass_yd: 200 }, b: { pass_yd: 150 }, c: { pass_yd: 220 }, d: { pass_yd: 180 } };
  const all = [team(1, 1, 'a', 30), team(4, 1, 'b', 10), team(2, 2, 'c', 0), team(3, 2, 'd', 0)];
  const row = { league: l, scoring: l.scoring_settings, allMatchups: all, myMatchup: all[0], oppMatchup: all[1] };
  ctx.LS.titleMode = null;
  ctx.LS.brackets.L = { data: [{ r: 1, m: 1, t1: 1, t2: 4, w: null, l: null }, { r: 1, m: 2, t1: 2, t2: 3, w: null, l: null },
    { r: 2, m: 3, t1_from: { w: 1 }, t2_from: { w: 2 }, w: null, l: null, p: 1 }, { r: 2, m: 4, t1_from: { l: 1 }, t2_from: { l: 2 }, w: null, l: null, p: 3 }] };
  const wk = mu => ({ mu, sigma: 10 });
  const d = ctx.LS.leagueData.L = { myRosterId: 1, playoffTeams: 4, rosterStats: {},
    pp: { weeks: [16, 17], rows: [1, 2, 3, 4].map(rid => ({ rid, weeks: [wk(rid === 1 ? 5 : 100), wk(rid === 1 ? 110 : 100)] })) } };
  E.lsSetLive(16, [row], ['L', 'gone']);
  return { l, d, row };
};

test('live: a game is the Scoreboard\'s win %, not the pre-week projection', () => {
  const { l, d, row } = setup([G('PHI', 'in'), G('DET', 'pre')]);
  const f = E.lmGameFrac(), board = E.lmEvaluate(E.lmSide(row.myMatchup, row, f), E.lmSide(row.oppMatchup, row, f)).p;
  assert.ok(board > 0.5 && board < 1);
  near(E.lsRoundWin(l, d, 1, 4, [16]).p, board);
  near(E.lsTitleOddsFor(l, 'active').p, board * 0.5);
  near(E.lsTitleOddsFor(l, 'coin').p, 0.25);
  assert.ok(E.lsTitleOddsFor(l, 'proj').p > board * 0.5);   // favoured in Week 17
  assert.strictEqual(ctx.LS.live.missed, 1);
});

test('live: a finished game is settled in every mode, before the bracket says so', () => {
  const { l } = setup([G('PHI', 'post'), G('DET', 'pre')]);
  for (const m of ['coin', 'active']) { const o = E.lsTitleOddsFor(l, m); near(o.p, 0.5); near(o.second, 0.5); near(o.third, 0); }
});

test('live: no schedule or no projections falls back to projections, never to "all over"', () => {
  const { l, d } = setup([]);
  assert.strictEqual(ctx.LS.live.ok, false);
  const g = E.lsRoundWin(l, d, 1, 4, [16]);
  assert.ok(!g.final && g.p < 0.01);   // 5 v 100 projected
});

test('live: the second week of a two-week round carries the first week\'s scores', () => {
  const { l, d } = setup([G('PHI', 'post'), G('DET', 'pre')], { playoff_week_start: 15, playoff_round_type: 2 });
  d.poRows = { 15: [{ rid: 1, pts: 50 }, { rid: 4, pts: 75 }] };
  const g = E.lsRoundWin(l, d, 1, 4, [15, 16]);   // 80 v 85
  assert.ok(g.final); near(g.p, 0); near(g.mu, -5);
});

test('ESPN: my matchup reads as before, and the other teams can be priced too', async () => {
  const pl = (id, team, slot, pts, proj) => ({ lineupSlotId: slot, playerPoolEntry: { player: { fullName: 'Player ' + id, defaultPositionId: 1, proTeamId: team,
    stats: [{ statSourceId: 0, scoringPeriodId: 16, appliedTotal: pts, statSplitTypeId: 1 }, { statSourceId: 1, scoringPeriodId: 16, appliedTotal: proj, statSplitTypeId: 1 }] } } });
  const g = (h, a) => ({ matchupPeriodId: 16, playoffTierType: 'WINNERS_BRACKET', winner: 'UNDECIDED', home: { teamId: h }, away: { teamId: a } });
  const data = { settings: { scheduleSettings: { matchupPeriodCount: 15, playoffTeamCount: 4 } }, schedule: [g(1, 4), g(2, 3)],
    teams: [['a', 30, 20], ['c', 0, 22], ['d', 0, 18], ['b', 10, 15]].map(([p, pts, proj], i) => ({ id: i + 1, primaryOwner: i ? '{X}' : '{ME}', roster: { entries: [pl(p, 0, 0, pts, proj), pl(p, 0, 21, 99, 99)] } })) };
  ctx.fetch = async () => ({ ok: true, json: async () => data });
  ctx.S.nflGames = [G('PHI', 'in'), G('DET', 'pre')]; ctx.S.mnmProj = {};
  const l = { league_id: 'espn_9', name: 'E', source: 'espn' };
  const r = await E.fetchLeagueMatchup(l, 16);
  assert.deepStrictEqual([r.myMatchup.points, r.oppMatchup.points, r.bye, r.out], [30, 10, false, false]);
  E.lsSetLive(16, [r], ['espn_9']);
  const f = E.lmGameFrac(), d = { myRosterId: 1 };
  near(E.lsRoundWin(l, d, 1, 4, [16]).p, E.lmEvaluate(E.lmSide(r.myMatchup, r, f), E.lmSide(r.oppMatchup, r, f)).p);
  assert.ok(E.lsRoundWin(l, d, 2, 3, [16]).p > 0.5);
  // No game this week: still priced off the league's read, and not counted as missed
  data.schedule = [g(2, 3)];
  assert.strictEqual(await E.fetchLeagueMatchup(l, 16), null);
  E.lsSetLive(16, [], ['espn_9']);
  assert.ok(E.lsRoundWin(l, d, 2, 3, [16]).p > 0.5);
  assert.strictEqual(ctx.LS.live.missed, 0);
});
