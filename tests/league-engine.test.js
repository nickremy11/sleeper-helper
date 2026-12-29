// Run with: node --test tests/*.test.js
// Loads the browser scripts the way a page does (no module system) and tests the
// rules that have broken before.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const pages = path.join(__dirname, '..', 'pages');
const src = ['shared-core.js', 'shared-utils.js', 'league-engine.js'].map(f => fs.readFileSync(path.join(pages, f), 'utf8')).join('\n');
const ctx = { console, URLSearchParams, location: { hostname: 'helper.ffhistorian.com' }, window: { addEventListener() {} } };
vm.createContext(ctx);
const E = vm.runInContext(`${src}\n;({ rankLineupVal, SLOT_ELIG, lineupImprove, optimalLineupAndSigma, pickOptimalLineup, bracketByeSlots, runSimulation, finalStandingOdds, revaluePicksByOdds, playoffSeeds, sleeperMaxPf, ownedPicks, rosterOwnerNames, getPickValue, buildPickValueMap, fcTeMult, fcApplyTeMult, teSlotCount, ESPN_POS_MAP, crNormPos, normName, csvTable, espnMyTeam, espnSlotList, estimatePickSlots, bracketTitleOdds, bracketActiveRound, playoffRoundWeeks, bracketRosterIds, sleeperBracketSeeds, espnWinnersBracket, playoffLineupState, espnPlayoffLineupState })`, ctx);

const plain = v => JSON.parse(JSON.stringify(v));

test('bracket byes follow the real bracket', () => {
  assert.deepStrictEqual([4, 5, 6, 7, 8, 12].map(E.bracketByeSlots), [0, 3, 2, 1, 0, 4]);
  assert.strictEqual(E.bracketByeSlots(0), 0);
});

test('every flex slot gets filled, narrowest first', () => {
  const pool = [
    { pid: 'r1', pos: 'RB', pts: 20 }, { pid: 'w1', pos: 'WR', pts: 18 },
    { pid: 'w2', pos: 'WR', pts: 15 }, { pid: 't1', pos: 'TE', pts: 12 },
    { pid: 'r2', pos: 'RB', pts: 9 },
  ];
  const { starters, bench } = E.pickOptimalLineup(pool, ['RB', 'WR', 'FLEX', 'WRRB_FLEX', 'REC_FLEX', 'BN']);
  assert.deepStrictEqual(plain(starters.map(s => [s.slot, s.pid])),
    [['RB', 'r1'], ['WR', 'w1'], ['WRRB_FLEX', 'w2'], ['REC_FLEX', 't1'], ['FLEX', 'r2']]);
  assert.strictEqual(bench.length, 0);
});

test('a lineup picked by rank starts ranked players first, then unranked by fallback', () => {
  const rank = { r1: 40, r2: 5, w1: 12 };
  const proj = { r1: 22, r2: 3, w1: 8, w2: 30, w3: 10 };
  const pool = ['r1', 'r2', 'w1', 'w2', 'w3'].map(pid => ({
    pid, pos: pid[0] === 'r' ? 'RB' : 'WR', pts: E.rankLineupVal(rank[pid], proj[pid]) }));
  const { starters } = E.pickOptimalLineup(pool, ['RB', 'WR', 'FLEX', 'WR', 'BN']);
  assert.deepStrictEqual(plain(starters.map(s => [s.slot, s.pid])),
    [['RB', 'r2'], ['WR', 'w1'], ['WR', 'w2'], ['FLEX', 'r1']]);
});

test('a lineup counts its WRRB_FLEX starter in mu', () => {
  const players = { a: { position: 'RB' }, b: { position: 'WR' } };
  const proj = { a: { x: 10 }, b: { x: 7 } };
  const { mu } = E.optimalLineupAndSigma(['a', 'b'], proj, { x: 1 }, ['RB', 'WRRB_FLEX'], players);
  assert.strictEqual(mu, 17);
});

function miniLeague(playoffTeams, opts) {
  const teams = [1, 2, 3, 4, 5, 6, 7, 8].map(r => ({ rosterId: r, wins: 0, fpts: 100, maxPf: 100 + r * 10 }));
  const games = [[1, 2], [3, 4], [5, 6], [7, 8]];
  const week = games.flatMap(([a, b], i) => [{ matchup_id: i + 1, roster_id: a }, { matchup_id: i + 1, roster_id: b }]);
  const mu = {}, sig = {};
  for (const t of teams) { mu[t.rosterId] = { 1: 100 }; sig[t.rosterId] = { 1: 10 }; }
  return E.runSimulation(teams, { 1: week }, mu, sig, [1], playoffTeams, opts, 400);
}

test('sim: bye is null when the bracket has none, and sums to the slots when it does', () => {
  assert.strictEqual(miniLeague(4).bye, null);
  const sum = Object.values(miniLeague(6).bye).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(sum - 2) < 1e-9);
});

test('sim: odds sum to the playoff field, and last place reads banked Max PF', () => {
  const r = miniLeague(6);
  assert.ok(Math.abs(Object.values(r.odds).reduce((a, b) => a + b, 0) - 6) < 1e-9);
  assert.ok(r.lastPf[1] > r.lastPf[8]);
});

test('final standings use the same bracket and Max PF rules', () => {
  const teams = [
    { rosterId: 1, wins: 9, fpts: 200, maxPf: 300 }, { rosterId: 2, wins: 8, fpts: 300, maxPf: 250 },
    { rosterId: 3, wins: 5, fpts: 150, maxPf: 400 }, { rosterId: 4, wins: 2, fpts: 100, maxPf: 280 },
  ];
  const r = plain(E.finalStandingOdds(teams, 3));
  assert.deepStrictEqual(r.odds, { 1: 1, 2: 1, 3: 1, 4: 0 });
  assert.deepStrictEqual(r.bye, { 1: 1, 2: 0, 3: 0, 4: 0 });
  assert.deepStrictEqual(r.lastPf, { 1: 0, 2: 1, 3: 0, 4: 0 });
});

test('playoff rules: H2H tiebreak, division winners, last spot on points', () => {
  // 1: 9-x, 2/3/4 tied at 7 wins (PF order 2 > 3 > 4), 5: 6 wins with the most PF, 6: 4 wins.
  const ids = [1, 2, 3, 4, 5, 6];
  const wins = { 1: 9, 2: 7, 3: 7, 4: 7, 5: 6, 6: 4 };
  const pts  = { 1: 1500, 2: 1400, 3: 1300, 4: 1200, 5: 1600, 6: 1100 };
  const h2h  = (a, b) => ({ '4_2': 1, '4_3': 1, '3_2': 1 })[a + '_' + b] || 0;
  const seeds = (rules, h, div) => plain(E.playoffSeeds(ids, wins, pts, 4, rules, h, div).seeds);

  assert.deepStrictEqual(seeds({ tiebreak: 'pf', format: 'top' }), [1, 2, 3, 4]);
  assert.deepStrictEqual(seeds({ tiebreak: 'h2h', format: 'top' }, h2h), [1, 4, 3, 2]);
  // Last spot to the most PF among everyone not in the top 3 records.
  assert.deepStrictEqual(seeds({ tiebreak: 'pf', format: 'pf' }), [1, 2, 3, 5]);
  // Divisions {1,2,3} and {4,5,6}: 4 wins its division and is seeded 2nd (gets a bye first).
  const div = { 1: 'A', 2: 'A', 3: 'A', 4: 'B', 5: 'B', 6: 'B' };
  assert.deepStrictEqual(seeds({ tiebreak: 'pf', format: 'div' }, null, div), [1, 4, 2, 3]);
  // 6 wins division C over nobody: a 4-win division winner still gets in.
  const div3 = { 1: 'A', 2: 'A', 3: 'B', 4: 'B', 5: 'A', 6: 'C' };
  assert.deepStrictEqual(seeds({ tiebreak: 'pf', format: 'div' }, null, div3), [1, 3, 6, 2]);
  // divSeed 'record': 6 still gets in, but is seeded by record (last).
  assert.deepStrictEqual(seeds({ tiebreak: 'pf', format: 'div', divSeed: 'record' }, null, div3), [1, 2, 3, 6]);
  assert.deepStrictEqual(seeds({ tiebreak: 'pf', format: 'div', divSeed: 'record' }, null, div), [1, 2, 3, 4]);
  // No divisions → top records.
  assert.deepStrictEqual(seeds({ tiebreak: 'pf', format: 'div' }, null, null), [1, 2, 3, 4]);
});

test('final standings + sim apply the playoff rules', () => {
  const teams = [
    { rosterId: 1, wins: 9, fpts: 200 }, { rosterId: 2, wins: 8, fpts: 150 },
    { rosterId: 3, wins: 5, fpts: 100 }, { rosterId: 4, wins: 2, fpts: 400 },
  ];
  const r = plain(E.finalStandingOdds(teams, 3, { rules: { tiebreak: 'pf', format: 'pf' } }));
  assert.deepStrictEqual(r.odds, { 1: 1, 2: 1, 3: 0, 4: 1 });
  // Sim, top-N-1 + PF: still exactly playoffTeams teams in per sim.
  const s = miniLeague(6, { rules: { tiebreak: 'h2h', format: 'pf' }, h2h: {} });
  assert.ok(Math.abs(Object.values(s.odds).reduce((a, b) => a + b, 0) - 6) < 1e-9);
});

test('sleeperMaxPf reads ppts + decimal, null before anything is scored', () => {
  assert.strictEqual(E.sleeperMaxPf({ settings: { ppts: 100, ppts_decimal: 50 } }), 100.5);
  assert.strictEqual(E.sleeperMaxPf({ settings: {} }), null);
});

test('picks: traded picks move holders and name the original OWNER, not the team', () => {
  const rosters = [{ roster_id: 1, owner_id: 'u1' }, { roster_id: 2, owner_id: 'u2' }];
  const users = [
    { user_id: 'u1', display_name: 'nick', metadata: { team_name: 'Team A' } },
    { user_id: 'u2', display_name: 'sam', metadata: { team_name: 'Team B' } },
  ];
  const tradedPicks = [{ season: '2027', round: 1, roster_id: 2, owner_id: 1 }];
  const ownerNames = E.rosterOwnerNames(rosters, users);
  const mine = plain(E.ownedPicks({ rosterId: 1, rosters, tradedPicks, firstSeason: 2027, seasons: 1, rounds: 1, ownerNames }));
  assert.deepStrictEqual(mine, [
    { season: '2027', round: 1, orig: 1, viaName: null },
    { season: '2027', round: 1, orig: 2, viaName: 'sam' },
  ]);
  const theirs = plain(E.ownedPicks({ rosterId: 2, rosters, tradedPicks, firstSeason: 2027, seasons: 1, rounds: 1, ownerNames }));
  assert.deepStrictEqual(theirs, []);
});

test('picks: the window can widen to a traded season, unless windowOnly', () => {
  const rosters = [{ roster_id: 1 }];
  const tradedPicks = [{ season: '2031', round: 1, roster_id: 1, owner_id: 1 }];
  const base = { rosterId: 1, rosters, tradedPicks, firstSeason: 2027, seasons: 1, rounds: 1 };
  assert.deepStrictEqual(plain(E.ownedPicks(base).map(p => p.season)), ['2027', '2031']);
  assert.deepStrictEqual(plain(E.ownedPicks({ ...base, windowOnly: true }).map(p => p.season)), ['2027']);
});

test('pick value: a banded entry never gets overwritten by the unqualified one', () => {
  const fc = [
    { player: { name: '2027 1st (Mid)', position: 'PI' }, value: 3070 },
    { player: { name: '2027 1st', position: 'PI' }, value: 2899 },
  ];
  const map = E.buildPickValueMap(fc);
  assert.strictEqual(map['2027_1_mid'], 3070);
  assert.strictEqual(map['2027_1'], 2899);
  assert.strictEqual(E.getPickValue('2027', 1, 1, null, 12, map, 'mid'), 3070);
  assert.strictEqual(E.getPickValue('2027', 5, 1, null, 12, map), 0);
});

// FantasyCalc's shape around rookie drafts (July 2026): every pick on its own, the flat
// round price beside them, no Early / Mid / Late.
const singlePicks = (year, n = 12, rounds = 4) => Array.from({ length: rounds * n }, (_, i) => ({
  player: { name: `${year} Pick ${Math.floor(i / n) + 1}.${String(i % n + 1).padStart(2, '0')}`, position: 'PICK' }, value: 7000 - i * 100,
}));
const flat = (name, value) => ({ player: { name, position: 'PICK' }, value });

test('pick value: single picks keep their own keys and never touch the round price', () => {
  const map = E.buildPickValueMap([flat('2027 1st', 2904), ...singlePicks('2027'), flat('2027 2nd', 1728)]);
  assert.strictEqual(map['2027_1'], 2904);
  assert.strictEqual(map['2027_2'], 1728);
  assert.strictEqual(map['2027_1.1'], 7000);
  assert.strictEqual(map['2027_1.10'], 6100);
  // no flat price listed → no bare key invented
  assert.strictEqual(E.buildPickValueMap(singlePicks('2027'))['2027_1'], undefined);
});

test('pick value: bands come from the average of their slots when FC lists only single picks', () => {
  const map = E.buildPickValueMap([flat('2027 1st', 2904), ...singlePicks('2027')]);
  assert.strictEqual(map['2027_1_early'], 6850);   // 1.01–1.04
  assert.strictEqual(map['2027_1_mid'], 6450);
  assert.strictEqual(map['2027_1_late'], 6050);
  assert.strictEqual(E.getPickValue('2027', 1, 5, null, 12, map), 6450);   // no known slot
  // a 10-team list bands by 10
  assert.strictEqual(E.buildPickValueMap(singlePicks('2027', 10))['2027_1_late'], 6250);   // 1.07–1.10
  // FC's own bands are never replaced
  assert.strictEqual(E.buildPickValueMap([...singlePicks('2027'), flat('2027 1st (Early)', 5244)])['2027_1_early'], 5244);
});

test('pick value: a known slot takes the exact price, last season\'s order only a band', () => {
  const map = E.buildPickValueMap(singlePicks('2027'));
  assert.strictEqual(E.getPickValue('2027', 1, 5, null, 12, map, null, 1), 7000);
  assert.strictEqual(E.getPickValue('2027', 1, 5, null, 14, map, 'late', 13), 6050);   // slot FC doesn't list
  assert.strictEqual(E.getPickValue('2027', 1, 5, { 5: 1 }, 12, map), 6850);
  assert.strictEqual(E.getPickValue('2027', 5, 5, null, 12, map, null, 1), 0);
  const only = E.buildPickValueMap([flat('2027 Pick 1.12', 2100)]);
  assert.strictEqual(E.getPickValue('2027', 1, 5, null, 12, only), 2100);
});

test('next-year picks with single-pick prices: slot price, else the band for the odds, never a multiplier', () => {
  const map = E.buildPickValueMap([flat('2027 1st', 2904), ...singlePicks('2027'), flat('2028 1st', 2392)]);
  const run = (p, odds) => { const t = { pickList: [{ round: 1, originalRosterId: 1, val: 2904, ...p }] }; E.revaluePicksByOdds([t], odds, { nextSeason: '2027', ridToSlot: null, numTeams: 12, fcPickMap: map }); return t.draft; };
  assert.strictEqual(run({ season: '2027', estSlot: 3 }, { 1: 0 }), 6800);
  assert.strictEqual(run({ season: '2027' }, { 1: 0 }), 6850);
  assert.strictEqual(run({ season: '2027' }, { 1: 1 }), 6050);
  assert.strictEqual(run({ season: '2028', val: 2392 }, { 1: 0 }), 2392);
});

test('ESPN position 16 is D/ST, so it never counts as a DB', () => {
  assert.strictEqual(E.ESPN_POS_MAP[16], 'DEF');
  assert.strictEqual(E.crNormPos(E.ESPN_POS_MAP[16]), null);
});

test('normName: one rule for punctuation, hyphens, accents, suffixes and aliases', () => {
  for (const [a, b] of [
    ['Amon-Ra St. Brown', 'Amon Ra St Brown'], ['C.J. Stroud', 'CJ Stroud'], ["Tre' Harris", 'Tre Harris'],
    ['Michael Pittman Jr.', 'Michael Pittman'], ['José Ramírez', 'Jose Ramirez'], ['Kenneth Gainwell', 'Kenny Gainwell'],
  ]) assert.strictEqual(E.normName(a), E.normName(b));
});

test('csvTable handles a quoted comma, CRLF and a BOM', () => {
  assert.deepStrictEqual(plain(E.csvTable('﻿name,tier\r\n"Smith, Jr",1\r\n\r\n Bob , 2 ')),
    [['name', 'tier'], ['Smith, Jr', '1'], ['Bob', '2']]);
});

test('ESPN "my team" matches co-owners and ignores case, but never an empty SWID', () => {
  const teams = [{ id: 1, primaryOwner: '{AAA}' }, { id: 2, primaryOwner: '{BBB}', owners: ['{BBB}', '{ccc}'] }];
  assert.strictEqual(E.espnMyTeam(teams, '{aaa}').id, 1);
  assert.strictEqual(E.espnMyTeam(teams, '{CCC}').id, 2);
  assert.strictEqual(E.espnMyTeam(teams, ''), null);
});

test('one ESPN slot table folds per tool', () => {
  const counts = { 0: 1, 3: 1, 16: 1, 20: 2 };
  assert.deepStrictEqual(plain(E.espnSlotList(counts)), ['QB', 'WRRB_FLEX', 'DEF', 'BN', 'BN']);
});

test('TE premium follows FantasyCalc: te+ at 0.5, te++ at 1.0, scaled between', () => {
  const r = v => Math.round(v * 10000) / 10000;
  assert.strictEqual(E.fcTeMult(0, 1), 1);
  assert.strictEqual(E.fcTeMult(undefined, 1), 1);
  assert.strictEqual(r(E.fcTeMult(0.5, 1)), 1.149);
  assert.strictEqual(r(E.fcTeMult(1, 1)), 1.29);
  assert.strictEqual(r(E.fcTeMult(1.5, 1)), 1.29);          // capped at te++
  assert.strictEqual(r(E.fcTeMult(0.75, 1)), 1.2195);       // halfway between the two
  assert.strictEqual(r(E.fcTeMult(0.25, 1)), 1.0745);       // halfway to te+
});

test('a 2-TE league takes a further 1.2 on top of the premium', () => {
  const r = v => Math.round(v * 10000) / 10000;
  assert.strictEqual(r(E.fcTeMult(0, 2)), 1.2);
  assert.strictEqual(r(E.fcTeMult(1, 2)), 1.548);           // 1.29 x 1.2
  assert.strictEqual(E.teSlotCount(['QB', 'TE', 'FLEX', 'TE', 'BN']), 2);
});

test('the TE multiplier moves tight ends only', () => {
  const players = { t: { position: 'TE' }, w: { position: 'WR' } };
  const fc = { t: 7782, w: 10437, x: 500 };
  assert.deepStrictEqual(plain(E.fcApplyTeMult(fc, players, E.fcTeMult(1, 2))), { t: 12047, w: 10437, x: 500 });
  assert.strictEqual(E.fcApplyTeMult(fc, players, 1), fc);   // no premium: the same map back
});

const PP = vm.runInContext('({ normCdf, playoffWeeksFor, playoffPowerScores })', ctx);

test('normal CDF matches the table', () => {
  assert.ok(Math.abs(PP.normCdf(0) - 0.5) < 1e-7);
  assert.ok(Math.abs(PP.normCdf(1) - 0.841345) < 1e-6);
  assert.ok(Math.abs(PP.normCdf(-1.96) - 0.024998) < 1e-6);
});

test('playoff weeks follow bracket size and round type', () => {
  assert.deepStrictEqual(plain(PP.playoffWeeksFor({ start: 15, playoffTeams: 6 })), [15, 16, 17]);
  assert.deepStrictEqual(plain(PP.playoffWeeksFor({ start: 15, playoffTeams: 4 })), [15, 16]);
  assert.deepStrictEqual(plain(PP.playoffWeeksFor({ start: 14, playoffTeams: 4, roundType: 1 })), [14, 15, 16]);
  assert.deepStrictEqual(plain(PP.playoffWeeksFor({ start: 15, playoffTeams: 8, roundType: 2 })), [15, 16, 17, 18]);
  assert.deepStrictEqual(plain(PP.playoffWeeksFor({ start: 0, playoffTeams: 6 })), []);
});

test('playoff power: bell curve — close stays close, 30 back lands near 12', () => {
  const row = (rid, mus, sigma = 33) => ({ rid, weeks: mus.map(mu => ({ mu, sigma })) });
  const s = PP.playoffPowerScores([
    row('best', [130, 130, 130]), row('close', [125.6, 125.6, 125.6]),
    row('mid', [120, 120, 120]), row('weak', [100, 100, 100]),
  ]);
  assert.strictEqual(s.best.score, 100);
  assert.ok(s.close.score >= 94 && s.close.score <= 98, `close ${s.close.score}`);
  assert.ok(s.mid.score >= 75 && s.mid.score <= 83, `mid ${s.mid.score}`);
  assert.ok(s.weak.score >= 9 && s.weak.score <= 15, `weak ${s.weak.score}`);
  assert.strictEqual(Math.round(s.mid.ppw), 120);
  // Adding weeks doesn't make an even gap harsher.
  const two = PP.playoffPowerScores([row('best', [130, 130]), row('mid', [120, 120])]);
  assert.ok(Math.abs(two.mid.score - s.mid.score) <= 1, `2wk ${two.mid.score} vs 3wk ${s.mid.score}`);
});

test('playoff power: teams that trade the top spot can both read 100', () => {
  const row = (rid, mus) => ({ rid, weeks: mus.map(mu => ({ mu, sigma: 33 })) });
  const s = PP.playoffPowerScores([row('a', [140, 120, 130]), row('b', [120, 140, 130]), row('c', [110, 110, 110])]);
  assert.strictEqual(s.a.score, 100);
  assert.strictEqual(s.b.score, 100);
  assert.ok(s.c.score < 50, `c ${s.c.score}`);
  // A one-week hole still costs.
  const h = PP.playoffPowerScores([row('top', [130, 130, 130]), row('hole', [130, 130, 90])]);
  assert.ok(h.hole.score < 90 && h.hole.score > 30, `hole ${h.hole.score}`);
});

test('a DL/LB player fills whichever IDP slot the lineup needs him in', () => {
  const pool = [
    { pid: 'x', pos: 'LB', poss: ['LB', 'DL'], pts: 10 },
    { pid: 'y', pos: 'LB', pts: 8 },
    { pid: 'z', pos: 'DL', pts: 2 },
  ];
  const { starters, bench } = E.pickOptimalLineup(pool, ['LB', 'DL', 'BN']);
  assert.deepStrictEqual(plain(starters.map(s => [s.slot, s.pid])), [['LB', 'y'], ['DL', 'x']]);
  assert.deepStrictEqual(plain(bench.map(p => p.pid)), ['z']);
});

test('lineupImprove slides a player to free his slot for a better bench player', () => {
  const fits = { x: [0, 1], y: [0], z: [1] };
  const assign = ['x', 'z'], bench = ['y'];
  const val = { x: 10, y: 8, z: 2 };
  E.lineupImprove(assign, bench, (p, k) => fits[p].includes(k), p => val[p]);
  assert.deepStrictEqual(assign, ['y', 'x']);
  assert.deepStrictEqual(bench, ['z']);
});

// 6-team bracket: 1 and 2 have byes; 3v6 and 4v5 in round 1.
const BR = () => [
  { r: 1, m: 1, t1: 3, t2: 6, w: null, l: null },
  { r: 1, m: 2, t1: 4, t2: 5, w: null, l: null },
  { r: 2, m: 3, t1: 1, t2_from: { w: 2 }, w: null, l: null },
  { r: 2, m: 4, t1: 2, t2_from: { w: 1 }, w: null, l: null },
  { r: 3, m: 5, t1_from: { w: 3 }, t2_from: { w: 4 }, w: null, l: null, p: 1 },
  { r: 3, m: 6, t1_from: { l: 3 }, t2_from: { l: 4 }, w: null, l: null, p: 3 },
];

test('title odds: coin flips split a 6-team bracket the way byes imply', () => {
  const o = E.bracketTitleOdds(BR(), () => 0.5);
  assert.ok(Math.abs(o[1] - 0.25) < 1e-9 && Math.abs(o[2] - 0.25) < 1e-9);
  assert.ok(Math.abs(o[3] - 0.125) < 1e-9 && Math.abs(o[6] - 0.125) < 1e-9);
  assert.ok(Math.abs(Object.values(o).reduce((a, b) => a + b, 0) - 1) < 1e-9);
});

test('title odds: decided games are certain, eliminated teams drop out', () => {
  const b = BR();
  b[0].w = 3; b[0].l = 6; b[1].w = 5; b[1].l = 4;
  const o = E.bracketTitleOdds(b, () => 0.5);
  assert.strictEqual(o[6], undefined);
  assert.strictEqual(o[4], undefined);
  assert.ok(Math.abs(o[1] - 0.25) < 1e-9 && Math.abs(o[5] - 0.25) < 1e-9);
  assert.strictEqual(E.bracketActiveRound(b), 2);
  // A favourite moves the number
  const fav = E.bracketTitleOdds(b, (a, c) => (a === 1 ? 0.8 : c === 1 ? 0.2 : 0.5));
  assert.ok(fav[1] > 0.25);
});

test('pick slots: lowest Max PF picks first; playoff teams get none', () => {
  const rs = [1, 2, 3, 4, 5, 6].map((id, i) => ({ roster_id: id, settings: { wins: 6 - i, fpts: 1000 - i, ppts: 1500 - i * 50 } }));
  const r = E.estimatePickSlots({ rosters: rs, bracket: BR(), playoffTeams: 6 });
  assert.strictEqual(r, null);   // everyone made it
  const rs2 = rs.concat([7, 8].map((id, i) => ({ roster_id: id, settings: { wins: 0, fpts: 800, ppts: 1200 + i * 100 } })));
  const r2 = E.estimatePickSlots({ rosters: rs2, bracket: BR() });
  assert.deepStrictEqual(JSON.parse(JSON.stringify(r2.slots)), { 7: 1, 8: 2 });
  // No bracket: falls back to the top N by record
  const r3 = E.estimatePickSlots({ rosters: rs2, bracket: [], playoffTeams: 6 });
  assert.deepStrictEqual(JSON.parse(JSON.stringify(r3.slots)), { 7: 1, 8: 2 });
  // A roster with no Max PF → can't tell
  rs2[6].settings.ppts = 0;
  assert.strictEqual(E.estimatePickSlots({ rosters: rs2, bracket: BR() }), null);
});

test('season over: a team moved into the bracket counts as in, the one it replaced as out', () => {
  const teams = [1, 2, 3, 4, 5, 6, 7, 8].map((id, i) => ({ rosterId: id, wins: 14 - i, fpts: 1000 - i, maxPf: 1500 - i }));
  const b = BR().map(m => ({ ...m, t1: m.t1 === 6 ? 7 : m.t1, t2: m.t2 === 6 ? 7 : m.t2 }));   // 7 for 6
  const r = plain(E.finalStandingOdds(teams, 6, { bracket: b }));
  assert.deepStrictEqual(r.odds, { 1: 1, 2: 1, 3: 1, 4: 1, 5: 1, 6: 0, 7: 1, 8: 0 });
  assert.deepStrictEqual(r.bye, { 1: 1, 2: 1, 3: 0, 4: 0, 5: 0, 6: 0, 7: 0, 8: 0 });
  // No bracket: the standings, as before
  for (const bracket of [null, []]) assert.deepStrictEqual(plain(E.finalStandingOdds(teams, 6, { bracket })).odds, { 1: 1, 2: 1, 3: 1, 4: 1, 5: 1, 6: 1, 7: 0, 8: 0 });
});

test('next-year picks: an estimated slot sets the band, else playoff odds', () => {
  const map = { '2027_1_early': 4000, '2027_1_mid': 3000, '2027_1_late': 2000, '2027_1': 2900, '2028_1': 2500 };
  const pick = (season, rid, estSlot) => ({ season, round: 1, originalRosterId: rid, estSlot, val: 2900 });
  const val = (p, odds, m = map) => { const t = { pickList: [p] }; E.revaluePicksByOdds([t], odds, { nextSeason: '2027', ridToSlot: null, numTeams: 12, fcPickMap: m }); return t.draft; };
  assert.strictEqual(val(pick('2027', 1, 4), { 1: 0 }), 4000);
  assert.strictEqual(val(pick('2027', 1, 6), { 1: 0 }), 3000);
  assert.strictEqual(val(pick('2027', 1, null), { 1: 1 }), 2000);
  assert.strictEqual(val(pick('2027', 1, null), { 1: 0 }), 4000);
  assert.strictEqual(val(pick('2027', 1, null), {}), 2900);
  assert.strictEqual(val(pick('2028', 1, 1), { 1: 0 }), 2900);   // two years out is untouched
  assert.strictEqual(val(pick('2027', 1, 6), { 1: 0 }, { '2027_1': 2900 }), 4060);   // unbanded: ×1.4
});

test('round weeks follow playoff_round_type', () => {
  const j = v => JSON.parse(JSON.stringify(v));
  assert.deepStrictEqual(j(E.playoffRoundWeeks({ start: 15, playoffTeams: 6, roundType: 0 })), [[15], [16], [17]]);
  assert.deepStrictEqual(j(E.playoffRoundWeeks({ start: 15, playoffTeams: 6, roundType: 1 })), [[15], [16], [17, 18]]);
  assert.deepStrictEqual(j(E.playoffRoundWeeks({ start: 14, playoffTeams: 4, roundType: 2 })), [[14, 15], [16, 17]]);
});

// Sleeper's shape for a re-seeding league: no links into round 2.
const RS6 = () => [
  { r: 1, m: 1, t1: 4, t2: 5, w: null, l: null }, { r: 1, m: 2, t1: 6, t2: 3, w: null, l: null },
  { r: 2, m: 3, t1: 1, t2: null, w: null, l: null }, { r: 2, m: 4, t1: 2, t2: null, w: null, l: null },
  { r: 2, m: 5, t1: null, t2: null, w: null, l: null, p: 5 },
  { r: 3, m: 6, t1: null, t2: null, t1_from: { w: 3 }, t2_from: { w: 4 }, w: null, l: null, p: 1 },
];

test('title odds: a re-seeding bracket pairs the best seed with the worst left', () => {
  const seeds = E.sleeperBracketSeeds(RS6());
  assert.deepStrictEqual(plain(seeds), [1, 2, 3, 4, 5, 6]);
  const coin = E.bracketTitleOdds(RS6(), () => 0.5, seeds);
  assert.deepStrictEqual([1, 2, 3, 4, 5, 6].map(i => coin[i]), [0.25, 0.25, 0.125, 0.125, 0.125, 0.125]);
  // 6 always beats 3, so 1 must draw 6 in round 2, never 4 or 5.
  const met = new Set();
  E.bracketTitleOdds(RS6(), (a, b, r) => { if (r === 2 && (a === 1 || b === 1)) met.add(a === 1 ? b : a); return a === 6 ? 1 : b === 6 ? 0 : 0.5; }, seeds);
  assert.deepStrictEqual([...met], [6]);
});

test('title odds: a re-seeding bracket keeps working as Sleeper fills it in', () => {
  const b = RS6();
  Object.assign(b[0], { w: 5, l: 4 }); Object.assign(b[1], { w: 3, l: 6 });
  const before = E.bracketTitleOdds(b, () => 0.5, E.sleeperBracketSeeds(b));
  b[2].t2 = 5; b[3].t2 = 3;
  Object.assign(b[4], { t1: 4, t2: 6 });   // 5th-place game between losers
  const after = E.bracketTitleOdds(b, () => 0.5, E.sleeperBracketSeeds(b));
  for (const o of [before, after]) assert.deepStrictEqual(plain(o), { 1: 0.25, 2: 0.25, 3: 0.25, 5: 0.25 });
});

// ESPN schedule rows, as a real 6-team league lists them (team id = seed).
const EG = (id, wk, h, a, winner = 'UNDECIDED', tier = 'WINNERS_BRACKET') =>
  ({ id, matchupPeriodId: wk, playoffTierType: tier, home: { teamId: h }, ...(a ? { away: { teamId: a } } : {}), winner });
const E6 = (w1 = 'UNDECIDED', w2 = 'UNDECIDED') => [EG(1, 15, 1), EG(2, 15, 4, 5, w1), EG(3, 15, 3, 6, w2), EG(4, 15, 2), EG(5, 15, 8, 7, 'HOME', 'LOSERS_CONSOLATION_LADDER')];
const espnOdds = (schedule, reseed, pWin = () => 0.5, regWeeks = 14, playoffTeams = 6, seedOf) => {
  const b = E.espnWinnersBracket({ schedule, regWeeks, playoffTeams, reseed, seedOf });
  return plain(E.bracketTitleOdds(b.bracket, pWin, b.seeds));
};
const round2 = (schedule, reseed) => {
  const met = new Set();
  espnOdds(schedule, reseed, (a, b, r) => { if (r === 2) met.add([a, b].sort().join('v')); return 0.5; });
  return [...met].sort();
};

test('ESPN bracket: byes, fixed v re-seeded round 2', () => {
  assert.strictEqual(E.espnWinnersBracket({ schedule: [], regWeeks: 14, playoffTeams: 6 }), null);
  for (const rs of [true, false]) assert.deepStrictEqual(espnOdds(E6(), rs), { 1: 0.25, 2: 0.25, 3: 0.125, 4: 0.125, 5: 0.125, 6: 0.125 });
  assert.deepStrictEqual(round2(E6('HOME', 'AWAY'), true), ['1v6', '2v4']);
  assert.deepStrictEqual(round2(E6('HOME', 'AWAY'), false), ['1v4', '2v6']);
});

test('ESPN bracket: later rounds as ESPN lists them, and a decided title', () => {
  const s = [...E6('HOME', 'AWAY'), EG(6, 16, 1, 6, 'AWAY'), EG(7, 16, 2, 4), EG(8, 16, 3, 5, 'AWAY', 'WINNERS_CONSOLATION_LADDER')];
  for (const rs of [true, false]) assert.deepStrictEqual(espnOdds(s, rs), { 2: 0.25, 4: 0.25, 6: 0.5 });
  const done = s.map(g => (g.id === 7 ? { ...g, winner: 'AWAY' } : g)).concat(EG(9, 17, 4, 6, 'AWAY'));
  for (const rs of [true, false]) assert.deepStrictEqual(espnOdds(done, rs), { 6: 1 });
});

test('ESPN bracket: 4 and 8 teams, fixed', () => {
  assert.deepStrictEqual(espnOdds([EG(1, 16, 1, 4), EG(2, 16, 2, 3, 'AWAY')], false, () => 0.5, 15, 4, { 1: 1, 2: 2, 3: 3, 4: 4 }), { 1: 0.25, 3: 0.5, 4: 0.25 });
  const seedOf = Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8].map(i => [i, i]));
  const s = [EG(1, 15, 1, 8, 'HOME'), EG(2, 15, 4, 5, 'HOME'), EG(3, 15, 3, 6, 'HOME'), EG(4, 15, 2, 7, 'HOME')];
  const b = E.espnWinnersBracket({ schedule: s, regWeeks: 14, playoffTeams: 8, seedOf });
  assert.deepStrictEqual(plain(b.bracket.filter(m => m.r === 2).map(m => [m.t1, m.t2])), [[1, 4], [2, 3]]);
});

test('playoffLineupState: who still plays for the title this week', () => {
  // 6-team bracket: 1 and 2 on byes, 3v6 and 4v5 in round 1; 3rd-place game p:3 later.
  const b = [{ r: 1, m: 1, t1: 3, t2: 6, w: null, l: null }, { r: 1, m: 2, t1: 4, t2: 5, w: null, l: null },
             { r: 2, m: 3, t1: 1, t2: null, t2_from: { w: 2 }, w: null, l: null }, { r: 2, m: 4, t1: 2, t2: null, t2_from: { w: 1 }, w: null, l: null }];
  const st = (rid, mid, extra = {}) => E.playoffLineupState({ start: 15, week: 15, matchup: { matchup_id: mid }, bracket: b, rid, ...extra });
  assert.strictEqual(st(1, null), 'bye');          // 1 seed on a bye
  assert.strictEqual(st(4, 2), 'alive');           // 4 seed playing round 1
  assert.strictEqual(st(8, 5), 'out');             // loser's bracket / consolation
  assert.strictEqual(st(9, null), 'out');          // missed, no game at all
  assert.strictEqual(st(4, 2, { week: 14 }), null); // regular season
  assert.strictEqual(st(4, 2, { start: 0 }), null);  // points-only league
  assert.strictEqual(st(4, 2, { bracket: [] }), null); // unreadable bracket: count it
  assert.strictEqual(st(4, null, { bracket: null }), 'bye');
  // Round 2: 5 lost to 4, now in a 5th-place game → out; 4 plays 1 → alive.
  const b2 = b.map(m => m.m === 2 ? { ...m, w: 4, l: 5 } : m.m === 1 ? { ...m, w: 3, l: 6 } : m.m === 3 ? { ...m, t2: 4 } : { ...m, t2: 3 });
  b2.push({ r: 2, m: 5, t1: 6, t2: 5, p: 5, w: null, l: null });
  assert.strictEqual(E.playoffLineupState({ start: 15, week: 16, matchup: { matchup_id: 3 }, bracket: b2, rid: 5 }), 'out');
  assert.strictEqual(E.playoffLineupState({ start: 15, week: 16, matchup: { matchup_id: 1 }, bracket: b2, rid: 4 }), 'alive');
});

test('espnPlayoffLineupState', () => {
  const W = 'WINNERS_BRACKET';
  const sched = [{ matchupPeriodId: 15, playoffTierType: W, home: { teamId: 3 }, away: { teamId: 6 }, winner: 'UNDECIDED' },
                 { matchupPeriodId: 15, playoffTierType: 'LOSERS_CONSOLATION_LADDER', home: { teamId: 8 }, away: { teamId: 9 }, winner: 'UNDECIDED' },
                 { matchupPeriodId: 14, playoffTierType: 'NONE', home: { teamId: 1 }, away: { teamId: 2 }, winner: 'HOME' }];
  const st = (teamId, seed, week = 15) => E.espnPlayoffLineupState({ schedule: sched, regWeeks: 14, week, teamId, seed, playoffTeams: 6 });
  assert.strictEqual(st(3, 3), 'alive');
  assert.strictEqual(st(1, 1), 'bye');
  assert.strictEqual(st(8, 8), 'out');
  assert.strictEqual(st(3, 3, 14), null);
  const lost = [{ ...sched[0], winner: 'HOME' }];
  assert.strictEqual(E.espnPlayoffLineupState({ schedule: lost, regWeeks: 14, week: 16, teamId: 6, seed: 6, playoffTeams: 6 }), 'out');
});
