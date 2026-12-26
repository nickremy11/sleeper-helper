// The Weekly Recap in the playoffs: which games count, place odds, expected winnings.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const pages = path.join(__dirname, '..', 'pages');
const src = ['shared-core.js', 'shared-utils.js', 'league-engine.js', 'miracle.js', 'matchup-tracker.js', 'league-matchups.js', 'playoff-money.js', 'app/roi.js', 'app/league-summaries.js']
  .map(f => fs.readFileSync(path.join(pages, f), 'utf8')).join('\n');
const ctx = { console, URLSearchParams, location: { hostname: 'helper.ffhistorian.com' }, window: { addEventListener() {} },
  localStorage: { getItem: () => null, setItem() {} }, API: '/api',
  mapLimit: (xs, n, fn) => Promise.all(xs.map(fn)),
  S: { leagueDetails: {}, leagues: [], auth: { email: 'x' }, nflState: { season: '2026', season_type: 'regular', leg: 17, week: 17 } }, LS: { brackets: {}, leagueData: {} } };
vm.createContext(ctx);
const E = vm.runInContext(`${src}\n;({ ROI, lsFetchBrackets, lsMoney, lsNeedsFacts, bracketPlaceOdds, sleeperBracketSeeds, espnWinnersBracket, lsRecapSnaps })`, ctx);
ctx.lsIsGuillotine = () => false;
const plain = o => JSON.parse(JSON.stringify(o));
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} vs ${b}`);
const sum = o => Object.values(o).reduce((a, b) => a + b, 0);

const BR = () => [
  { r: 1, m: 1, t1: 3, t2: 6, w: null, l: null }, { r: 1, m: 2, t1: 4, t2: 5, w: null, l: null },
  { r: 2, m: 3, t1: 1, t2: null, t2_from: { w: 2 }, w: null, l: null }, { r: 2, m: 4, t1: 2, t2: null, t2_from: { w: 1 }, w: null, l: null },
  { r: 2, m: 5, t1: null, t2: null, t1_from: { l: 1 }, t2_from: { l: 2 }, w: null, l: null, p: 5 },
  { r: 3, m: 6, t1_from: { w: 3 }, t2_from: { w: 4 }, w: null, l: null, p: 1 },
  { r: 3, m: 7, t1_from: { l: 3 }, t2_from: { l: 4 }, w: null, l: null, p: 3 },
];

test('place odds: coin flips, with or without a listed 3rd place game', () => {
  for (const b of [BR(), BR().filter(m => m.p !== 3)]) {
    const o = E.bracketPlaceOdds(b, () => 0.5);
    for (const k of ['first', 'second', 'third']) { near(sum(o[k]), 1); near(o[k][1], 0.25); near(o[k][3], 0.125); }
  }
});

test('place odds: a re-seeding bracket sends the semi losers to the 3rd place game', () => {
  const b = BR().filter(m => m.r === 1).concat({ r: 2, m: 3, t1: 1 }, { r: 2, m: 4, t1: 2 }, { r: 3, m: 6, t1_from: { w: 3 }, t2_from: { w: 4 }, p: 1 });
  const o = E.bracketPlaceOdds(b, (x, y) => (x < y ? 1 : 0), [1, 2, 3, 4, 5, 6]);   // chalk
  assert.deepStrictEqual(plain(o), { first: { 1: 1 }, second: { 2: 1 }, third: { 3: 1 } });
  const c = E.bracketPlaceOdds(b, () => 0.5, [1, 2, 3, 4, 5, 6]);
  for (const k of ['first', 'second', 'third']) { near(sum(c[k]), 1); near(c[k][1], 0.25); }
});

test('place odds: ESPN finds the 3rd place game among its consolation games', () => {
  const g = (id, wk, h, a, winner, tier = 'WINNERS_BRACKET') => ({ id, matchupPeriodId: wk, playoffTierType: tier, home: { teamId: h }, away: { teamId: a }, winner });
  const semis = [g(1, 15, 1, 4, 'HOME'), g(2, 15, 2, 3, 'AWAY')];
  for (const reseed of [true, false]) {
    const at = s => { const b = E.espnWinnersBracket({ schedule: s, regWeeks: 14, playoffTeams: 4, reseed, seedOf: { 1: 1, 2: 2, 3: 3, 4: 4 } }); return plain(E.bracketPlaceOdds(b.bracket, () => 0.5, b.seeds)); };
    assert.deepStrictEqual(at(semis).third, { 2: 0.5, 4: 0.5 });
    assert.deepStrictEqual(at([...semis, g(3, 16, 1, 3, 'UNDECIDED'), g(4, 16, 2, 4, 'AWAY', 'WINNERS_CONSOLATION_LADDER')]).third, { 4: 1 });
  }
});

// Weeks 15 and 16 are done. Scores: a roster's points each week.
const load = async (me, bracket, weeks, settings = {}) => {
  const lg = { league_id: 'L', name: 'L' };
  ctx.S.leagues = [lg];
  ctx.S.leagueDetails.L = { league_id: 'L', settings: { playoff_week_start: 15, playoff_teams: 6, ...settings } };
  const d = { myRosterId: me, playoffTeams: 6, banked: 14, rosterStats: {}, weekly: { 14: { w: 1, l: 0, t: 0, apW: 5, apL: 6 } } };
  ctx.LS.leagueData = { L: d }; ctx.LS.brackets = {};
  const asked = [];
  ctx.apiRetry = async p => { const w = +p.split('/').pop(); asked.push(w); return weeks[w]; };
  ctx.api = async () => bracket;
  await E.lsFetchBrackets();
  return { d, asked, lg };
};
const wk = games => games.flatMap(([a, pa, b, pb], i) => [{ roster_id: a, matchup_id: pb == null ? null : i + 1, points: pa }, ...(b ? [{ roster_id: b, matchup_id: i + 1, points: pb }] : [])]);
const done = () => { const b = BR(); Object.assign(b[0], { w: 3, l: 6 }); Object.assign(b[1], { w: 4, l: 5 });
  Object.assign(b[2], { t2: 4, w: 1, l: 4 }); Object.assign(b[3], { t2: 3, w: 3, l: 2 }); Object.assign(b[4], { t1: 6, t2: 5, w: 6, l: 5 }); return b; };
const W15 = wk([[3, 110, 6, 90], [4, 120, 5, 100], [1, 130], [2, 95]]);
const W16 = wk([[1, 140, 4, 90], [2, 100, 3, 101], [6, 80, 5, 70]]);

test('recap: title-path games count, byes and 5th place games do not', async () => {
  let { d, asked } = await load(4, done(), { 15: W15, 16: W16 });
  assert.deepStrictEqual(asked, [15, 16]);
  assert.deepStrictEqual([d.weekly[15].w, d.weekly[15].opp, d.weekly[16].l], [1, 100, 1]);
  assert.deepStrictEqual([15, 16].map(w => d.weekly[w].apW + d.weekly[w].apL + d.weekly[w].apT), [0, 0]);   // no all-play in the playoffs
  assert.strictEqual(d.weekly[14].po, undefined);
  ({ d } = await load(1, done(), { 15: W15, 16: W16 }));
  assert.strictEqual(d.weekly[15], undefined);      // bye
  assert.strictEqual(d.weekly[16].w, 1);
  ({ d } = await load(6, done(), { 15: W15, 16: W16 }));
  assert.strictEqual(d.weekly[15].l, 1);
  assert.strictEqual(d.weekly[16], undefined);      // 5th place game
  ({ d, asked } = await load(9, done(), { 15: W15, 16: W16 }));
  assert.deepStrictEqual([asked, Object.keys(d.weekly)], [[], ['14']]);   // missed it
});

test('recap: a two-week round is one game, a tie goes the way the bracket did, a failed read is flagged', async () => {
  let { d } = await load(4, done(), { 15: W15, 16: wk([[4, 50, 5, 80], [3, 1, 6, 2]]) }, { playoff_round_type: 2 });
  assert.strictEqual(d.weekly[15], undefined);
  assert.deepStrictEqual([d.weekly[16].pts, d.weekly[16].opp, d.weekly[16].l], [170, 180, 1]);
  ({ d } = await load(4, done(), { 15: wk([[4, 100, 5, 100]]), 16: W16 }));
  assert.deepStrictEqual([d.weekly[15].w, d.weekly[15].t], [1, 0]);
  ({ d } = await load(4, done(), { 15: W15 }));
  assert.ok(d.poFail && d.weekly[15] && !d.weekly[16]);
});

test('expected winnings: won + projected, gaps counted', () => {
  const R = E.ROI;
  Object.assign(R, { cur: 2026, owner: 'x', loaded: true, leagues: {}, seasons: {} });
  ctx.LS.roiFacts = {};
  const lgs = [], odds = {};
  const add = (id, prizes, season, r, l = {}) => {
    lgs.push({ league_id: id, name: id });
    if (prizes) R.leagues['r' + id] = { id: 'r' + id, name: id, platform: 'sleeper', prizes, ...l };
    if (prizes) R.seasons['r' + id + '|2026'] = { league_id: 'r' + id, season: 2026, ext_id: id, dues: 50, winnings: null, finish: null, auto_finish: null, auto_facts: null, ...season };
    if (r) odds[id] = { made: true, p: 0, second: 0, third: 0, ...r };
  };
  const P = { first: 500, second: 200, third: 100, playoffs: 25, weekly: 10 };
  add('alive', P, { auto_facts: { po: true, w: 3 } }, { p: 0.5, second: 0.2, third: 0.1 });   // 55 + 300
  add('champ', P, { auto_facts: { po: true, w: 0 } }, { p: 1 });                              // 525, not closed yet
  add('closed', P, { auto_finish: 2, auto_facts: { po: true, w: 0, done: true } }, { second: 1 });   // 225, once
  add('typed', P, { winnings: 700 }, { p: 1 });                                               // the typed figure only
  add('missed', P, { auto_facts: { po: false, w: 1 } }, { made: false });                     // 10
  add('hidden', P, { winnings: 999 }, { p: 1 }, { hidden: true });
  add('noPay', {}, {}, { p: 0.3 });                                                           // missing
  add('free', {}, {}, { p: 0.3 }, { buy_in: 0 });                                             // nothing to enter
  add('notInLedger', null, null, { p: 0.3 });                                                 // missing
  add('noPayMissed', {}, {}, { made: false });
  add('unread', P, { auto_facts: { po: true, w: 0 } }, null);                                 // 25, places unknown
  const m = E.lsMoney(lgs, odds);
  near(m.won, 55 + 525 + 225 + 700 + 10 + 25);
  near(m.proj, 300);
  near(m.dues, 9 * 50);   // every ledger league but the hidden one
  assert.deepStrictEqual([m.missing, m.unpriced, m.any], [2, 1, true]);
  R.leagues = {}; R.seasons = {};
  assert.strictEqual(E.lsMoney(lgs, odds).any, false);
});

test('expected winnings: when the ledger is behind on prize facts', () => {
  const l = p => ({ prizes: p });
  assert.strictEqual(E.lsNeedsFacts(l({ first: 100 }), {}), false);
  assert.strictEqual(E.lsNeedsFacts(l({ playoffs: 10 }), {}), true);
  assert.strictEqual(E.lsNeedsFacts(l({ playoffs: 10 }), { auto_facts: { po: false } }), false);
  assert.strictEqual(E.lsNeedsFacts(l({ weekly: 10 }), { auto_facts: { po: true } }), true);
});
