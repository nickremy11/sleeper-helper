// The League Summaries rules that only show up once the regular season ends.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const pages = path.join(__dirname, '..', 'pages');
const src = ['shared-core.js', 'shared-utils.js', 'league-engine.js', 'app/league-summaries.js'].map(f => fs.readFileSync(path.join(pages, f), 'utf8')).join('\n');
const ctx = { console, URLSearchParams, location: { hostname: 'helper.ffhistorian.com' }, window: { addEventListener() {} },
  S: { leagueDetails: {}, leagues: [] }, LS: { brackets: {} }, rsLeagueCategory: () => 'dynasty' };
vm.createContext(ctx);
const E = vm.runInContext(`${src}\n;({ lsProjPick, lsClinched, lsClinchLevel, lsFetchBrackets })`, ctx);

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
