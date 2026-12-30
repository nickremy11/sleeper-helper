// Run with: node --test tests/*.test.js
const test = require('node:test');
const assert = require('node:assert');
const { lmRootScores } = require('../pages/matchup-tracker.js');

const row = (id, mine, theirs, bb) => ({
  league: { league_id: id, settings: { best_ball: bb ? 1 : 0 } },
  myMatchup: bb ? { players: mine } : { starters: mine },
  oppMatchup: bb ? { players: theirs } : { starters: theirs },
});

test('root score = share of contending $ on my side', () => {
  const prefs = { a: { value: 30, contender: true }, b: { value: 10, contender: true }, c: { value: 500, contender: false } };
  const r = lmRootScores([row('a', ['1'], ['2']), row('b', ['2'], ['1']), row('c', ['2'], ['1'])], prefs);
  assert.deepStrictEqual(r['1'], { score: 75, mine: 1, theirs: 1 });   // rebuilding league c ignored
  assert.deepStrictEqual(r['2'], { score: 25, mine: 1, theirs: 1 });
});

test('no $ set: 100 if I start him anywhere, else 0; empty slots skipped', () => {
  const prefs = { a: { value: 0, contender: true } };
  const r = lmRootScores([row('a', ['1', '0', null], ['2'])], prefs);
  assert.strictEqual(r['1'].score, 100);
  assert.strictEqual(r['2'].score, 0);
  assert.strictEqual(r['0'], undefined);
});

test('best ball counts the whole roster', () => {
  const r = lmRootScores([row('a', ['1', '3'], ['2'], true)], { a: { value: 5, contender: true } });
  assert.strictEqual(r['3'].score, 100);
});

test('a playoff bye counts for nothing', () => {
  const prefs = { a: { value: 10, contender: true }, b: { value: 90, contender: true } };
  const r = lmRootScores([row('a', ['2'], ['1']), { ...row('b', ['1', '3'], []), bye: true }], prefs);
  assert.strictEqual(r['1'].score, 0);
  assert.strictEqual(r['3'], undefined);
});

// league-matchups.js is a plain page script: run it in a context with a mocked fetch.
async function readWeek(settings, matchups, week) {
  const ctx = require('node:vm').createContext({
    API: '', S: { userId: 'me', season: '2026', week, rid: { L: 1 }, leagues: [] },
    localStorage: { setItem() {}, getItem: () => null }, fetch: async () => ({ json: async () => matchups }),
  });
  require('node:vm').runInContext(
    require('node:fs').readFileSync(require('node:path').join(__dirname, '../pages/league-matchups.js'), 'utf8'), ctx);
  return ctx.fetchLeagueMatchup({ league_id: 'L', settings }, week);
}

test('idle playoff teams are a bye, never each other\'s opponent', async () => {
  const idle = [{ roster_id: 1, matchup_id: null }, { roster_id: 2, matchup_id: null }];
  const bye = await readWeek({ playoff_week_start: 15 }, idle, 15);
  assert.strictEqual(bye.bye, true);
  assert.strictEqual(bye.oppMatchup, null);
  assert.strictEqual((await readWeek({ playoff_week_start: 15 }, idle, 14)).bye, false);
  assert.strictEqual((await readWeek({ playoff_week_start: 0 }, idle, 15)).bye, false);
  const game = await readWeek({ playoff_week_start: 15 }, [{ roster_id: 1, matchup_id: 4 }, { roster_id: 2, matchup_id: 4 }], 15);
  assert.strictEqual(game.bye, false);
  assert.strictEqual(game.oppMatchup.roster_id, 2);
});

const { lmLine, lmProjectSide, lmFillOptimal } = require('../pages/matchup-tracker.js');

test('an Out player projects nothing and is neither live nor to go', () => {
  const pre = lmLine({ pid: 'a', pts: 0, proj: 15, pos: 'WR', f: 1, out: true });
  assert.strictEqual(pre.rest, 0);
  assert.strictEqual(pre.toGo, false);
  const mid = lmLine({ pid: 'a', pts: 4, proj: 15, pos: 'WR', f: 0.5, out: true, live: true });
  assert.strictEqual(mid.expFinal, 4);   // points already scored still count
  assert.strictEqual(mid.live, false);
});

test('a side counts live and to-go starters separately', () => {
  const side = lmProjectSide({ now: 10, lines: [
    lmLine({ pid: 'a', pts: 10, proj: 12, pos: 'RB', f: 0.4, live: true }),
    lmLine({ pid: 'b', pts: 0, proj: 12, pos: 'WR', f: 1, live: false }),
    lmLine({ pid: 'c', pts: 0, proj: 9, pos: 'WR', f: 1, out: true }),
    lmLine({ pid: 'd', pts: 7, proj: 9, pos: 'TE', f: 0 }),
  ] });
  assert.strictEqual(side.live, 1);
  assert.strictEqual(side.toGo, 1);
});

test('optimal fill keeps locked starters and promotes the best bench player', () => {
  const L = (pid, pos, expFinal, locked = false) => ({ pid, pos, expFinal, locked });
  const slots = [
    { elig: ['QB'], cur: L('qb', 'QB', 20, true) },
    { elig: ['WR'], cur: L('w1', 'WR', 0) },            // Out, unlocked
    { elig: ['RB', 'WR', 'TE'], cur: L('r1', 'RB', 8) },
  ];
  const bench = [L('w2', 'WR', 11), L('t1', 'TE', 9), L('w3', 'WR', 30, true)];   // w3 already played: can't come in
  const got = lmFillOptimal(slots, bench).map(l => l && l.pid);
  assert.deepStrictEqual(got, ['qb', 'w2', 't1']);
});

test('optimal fill never swaps in a bench player projected for nothing', () => {
  const L = (pid, pos, expFinal, locked = false) => ({ pid, pos, expFinal, locked });
  const got = lmFillOptimal([{ elig: ['DL'], cur: null }, { elig: ['WR'], cur: L('w1', 'WR', 0) }], [L('bye', 'DL', 0), L('w2', 'WR', 0)]);
  assert.deepStrictEqual(got.map(l => l && l.pid), [null, 'w1']);
});

// ── Playoffs: only title-chase and 3rd place games count ──
const lmPage = (fetch) => {
  const ctx = require('node:vm').createContext({ API: '', S: { userId: 'me', rid: { L: 1 }, leagues: [] },
    localStorage: { setItem() {}, getItem: () => null }, fetch });
  require('node:vm').runInContext(
    require('node:fs').readFileSync(require('node:path').join(__dirname, '../pages/league-matchups.js'), 'utf8'), ctx);
  return ctx;
};
// 6 teams, 1 and 2 on byes, all played: 1 beat 4, 3 beat 2 in the semis.
const SIX = [
  { r: 1, m: 1, t1: 4, t2: 5, w: 4, l: 5 }, { r: 1, m: 2, t1: 3, t2: 6, w: 3, l: 6 },
  { r: 2, m: 3, t1: 1, t2: 4, w: 1, l: 4 }, { r: 2, m: 4, t1: 2, t2: 3, w: 3, l: 2 }, { r: 2, m: 5, t1: 5, t2: 6, p: 5, w: 5, l: 6 },
  { r: 3, m: 6, t1: 1, t2: 3, p: 1, w: null, l: null }, { r: 3, m: 7, t1: 4, t2: 2, p: 3, w: null, l: null },
];

test('lmPlayoffGame: title, 3rd place, 5th place, missed the playoffs', () => {
  const { lmPlayoffGame: k } = lmPage();
  assert.strictEqual(k(SIX, 4, 5), 'title');   // looking back at a week I've since been knocked out
  assert.strictEqual(k(SIX, 5, 4), 'title');
  assert.strictEqual(k(SIX, 2, 3), 'title');
  assert.strictEqual(k(SIX, 1, 3), 'title');
  assert.strictEqual(k(SIX, 4, 2), 'third');
  assert.strictEqual(k(SIX, 5, 6), 'out');
  assert.strictEqual(k(SIX, 7, 8), 'out');
  assert.strictEqual(k([], 1, 2), null);
  assert.strictEqual(k(null, 1, 2), null);
});

test('lmMedal: only the final is gold; a semi or first round is not', () => {
  const { lmPlayoffGame: k, lmMedal: m } = lmPage();
  const medal = (a, b, round, bracket = SIX) => m(k(bracket, a, b, { round }), round, { bracket, teams: 6 });
  assert.strictEqual(medal(1, 3, 3), 'gold');
  assert.strictEqual(medal(1, 3, 4), 'gold');    // second week of a two-week final
  assert.strictEqual(medal(4, 2, 3), 'bronze');
  assert.strictEqual(medal(1, 4, 2), null);
  assert.strictEqual(medal(4, 5, 1), null);
  assert.strictEqual(medal(5, 6, 2), null);
  // No final listed: the number of playoff teams says which round it is.
  const noFinal = SIX.filter(g => g.r < 3);
  assert.strictEqual(medal(1, 4, 2, noFinal), null);
  assert.strictEqual(medal(1, 3, 3, noFinal), 'gold');
  assert.strictEqual(m(null, 3, { teams: 6 }), null);
  assert.strictEqual(m('title', 1, {}), null);
});

test('lmPlayoffGame: untagged consolation semis and the 7th place game are out', () => {
  const { lmPlayoffGame: k } = lmPage();
  const eight = [
    { r: 1, t1: 1, t2: 8, w: 1, l: 8 }, { r: 1, t1: 4, t2: 5, w: 4, l: 5 }, { r: 1, t1: 2, t2: 7, w: 2, l: 7 }, { r: 1, t1: 3, t2: 6, w: 3, l: 6 },
    { r: 2, t1: 1, t2: 4, w: 1, l: 4 }, { r: 2, t1: 2, t2: 3, w: 2, l: 3 },
    { r: 2, t1: 8, t2: 5, w: 5, l: 8 }, { r: 2, t1: 7, t2: 6, w: 6, l: 7 },
    { r: 3, p: 1, t1: 1, t2: 2 }, { r: 3, p: 3, t1: 4, t2: 3 }, { r: 3, p: 5, t1: 5, t2: 6 }, { r: 3, p: 7, t1: 8, t2: 7 },
  ];
  assert.strictEqual(k(eight, 8, 5), 'out');
  assert.strictEqual(k(eight, 1, 4), 'title');
  assert.strictEqual(k(eight, 4, 3), 'third');
  assert.strictEqual(k(eight, 5, 6), 'out');
  assert.strictEqual(k(eight, 8, 7), 'out');
});

test('lmPlayoffGame: links into the final beat a hand-edited Round 1 result', () => {
  const { lmPlayoffGame: k } = lmPage();
  // Real shape (2 Way Insanity, 2026): the commissioner swapped 1 back in for 14.
  const b = [
    { m: 1, r: 1, t1: 1, t2: 14, w: 14, l: 1 }, { m: 2, r: 1, t1: 11, t2: 8, w: 8, l: 11 },
    { m: 3, r: 1, t1: 3, t2: 7, w: 7, l: 3 }, { m: 4, r: 1, t1: 4, t2: 12, w: 12, l: 4 },
    { m: 5, r: 2, t1: 1, t2: 12 }, { m: 6, r: 2, t1: 4, t2: 8 }, { m: 7, r: 2, t1: 14, t2: 11 }, { m: 8, r: 2, t1: 7, t2: 3 },
    { m: 9, r: 3, p: 1, t1: null, t2: null, t1_from: { w: 5 }, t2_from: { w: 6 } },
    { m: 10, r: 3, p: 3, t1: null, t2: null, t1_from: { l: 5 }, t2_from: { l: 6 } },
    { m: 11, r: 3, p: 5, t1: null, t2: null, t1_from: { w: 7 }, t2_from: { w: 8 } },
  ];
  assert.strictEqual(k(b, 1, 12), 'title');
  assert.strictEqual(k(b, 14, 11), 'out');
  assert.strictEqual(k(b, 1, 14), 'title');
  // 3 and 7 met in Round 1 and again in the consolation semi: the week tells them apart.
  assert.strictEqual(k(b, 3, 7, { round: 1 }), 'title');
  assert.strictEqual(k(b, 3, 7, { round: 2 }), 'out');
});

test('a consolation game is read as out, a failed bracket keeps the game', async () => {
  const read = async (me, opp, bracket, settings = { playoff_week_start: 15 }, week = 16) => {
    const ctx = lmPage(async url => url.endsWith('winners_bracket')
      ? { ok: !!bracket, json: async () => bracket }
      : { ok: true, json: async () => [{ roster_id: me, matchup_id: 3 }, { roster_id: opp, matchup_id: 3 }] });
    ctx.S.rid.L = me;
    return ctx.fetchLeagueMatchup({ league_id: 'L', settings }, week);
  };
  assert.strictEqual((await read(5, 6, SIX)).out, true);
  assert.strictEqual(JSON.stringify((await read(5, 6, SIX)).po), JSON.stringify({ kind: 'out', in: true, round: 2, last: 3 }));
  assert.strictEqual((await read(7, 8, SIX)).po.in, false);
  assert.strictEqual((await read(1, 4, SIX)).out, false);
  const bad = await read(5, 6, null);
  assert.deepStrictEqual([bad.out, bad.poUnread], [false, true]);
  const regular = await read(5, 6, SIX, { playoff_week_start: 15 }, 14);
  assert.deepStrictEqual([regular.out, regular.poUnread], [false, false]);
  const prefs = { L: { value: 10, contender: true } };
  const r = { ...row('L', ['1'], ['2']), out: true };
  assert.deepStrictEqual(lmRootScores([r], prefs), {});
});

test('ESPN: a week read says which playoff game it is', async () => {
  const g = (matchupPeriodId, h, a, winner, playoffTierType) => ({ matchupPeriodId, home: { teamId: h }, away: { teamId: a }, winner, playoffTierType });
  const W = 'WINNERS_BRACKET', C = 'WINNERS_CONSOLATION_LADDER';
  const schedule = [g(15, 4, 5, 'HOME', W), g(15, 3, 6, 'HOME', W), g(16, 1, 4, 'HOME', W), g(16, 2, 3, 'AWAY', W), g(16, 5, 6, 'HOME', C),
    g(16, 7, 8, 'HOME', 'LOSERS_CONSOLATION_LADDER'), g(17, 1, 3, 'UNDECIDED', W), g(17, 4, 2, 'UNDECIDED', C)];
  const read = async (me, week, sched = schedule) => {
    const ctx = lmPage(async () => ({ ok: true, json: async () => ({ schedule: sched, teams: [1, 2, 3, 4, 5, 6, 7, 8].map(id => ({ id })),
      settings: { scheduleSettings: { matchupPeriodCount: 14, playoffTeamCount: 6 } } }) }));
    ctx.S.espnSkips = [];
    ctx.espnMyTeam = teams => teams.find(t => t.id === me);
    ctx.shEspnLabel = () => 'x';
    const r = await ctx.fetchEspnLeagueMatchup({ league_id: 'espn_1', source: 'espn' }, week);
    return [r.po && `${r.po.kind} ${r.po.in} ${r.po.round}/${r.po.last}`, r.medal, r.poUnread];
  };
  assert.deepStrictEqual(await read(1, 16), ['title true 2/3', null, false]);
  assert.deepStrictEqual(await read(5, 16), ['out true 2/3', null, false]);
  assert.deepStrictEqual(await read(7, 16), ['out false 2/3', null, false]);
  assert.deepStrictEqual(await read(1, 17), ['title true 3/3', 'gold', false]);
  assert.deepStrictEqual(await read(4, 17), ['third true 3/3', 'bronze', false]);
  assert.deepStrictEqual(await read(1, 17, schedule.map(({ playoffTierType, ...x }) => x)), [null, null, true]);
});

test('playoff toggle: the stage is where most leagues are', () => {
  const { lmPoStage: st } = lmPage();
  const at = (round, last) => ({ po: { kind: 'title', in: true, round, last } });
  assert.strictEqual(st([{ po: null }, {}]), null);
  assert.strictEqual(st([at(1, 3), at(1, 3), at(1, 2)]), null);
  assert.strictEqual(st([at(2, 3), at(2, 3), at(2, 2)]), 'mid');
  assert.strictEqual(st([at(3, 3), at(2, 2), at(1, 2), { po: null }]), 'final');
  assert.strictEqual(st([at(4, 3)]), 'final');   // second week of a two-week final
});

test('playoff toggle: which games each pick shows', () => {
  const { lmPoFits: fits } = lmPage();
  const g = (kind, inn, medal = null) => ({ po: { kind, in: inn }, medal });
  const semi = g('title', true), fifth = g('out', true), missed = g('out', false), final = g('title', true, 'gold'), third = g('third', true, 'bronze');
  const reg = { po: null }, unread = { po: null, poUnread: true };
  const show = (stage, pick, paid) => [semi, fifth, missed, final, third, reg, unread].map(r => +fits(stage, pick, r, paid)).join('');
  assert.strictEqual(show('mid', 'all'),        '1111111');
  assert.strictEqual(show('mid', 'playoffs'),   '1101101');
  assert.strictEqual(show('mid', 'winners'),    '1001001');
  assert.strictEqual(show('final', 'playoffs'), '1101101');
  assert.strictEqual(show('final', 'champ', true),  '0001001');
  assert.strictEqual(show('final', 'money', true),  '0001101');
  assert.strictEqual(show('final', 'money', false), '0001001');
  assert.strictEqual(show(null, undefined),     '1001111');   // no toggle: as before
});

test('ESPN: the week read asks for mMatchupScore, the only view with playoffTierType', async () => {
  const urls = [];
  const ctx = lmPage(async u => { urls.push(u); return { ok: false, status: 500 }; });
  ctx.S.espnSkips = [];
  await ctx.fetchEspnLeagueMatchup({ league_id: 'espn_1', source: 'espn' }, 17);
  assert.match(urls[0], /[?&]view=mMatchupScore(&|$)/);
});

test('ESPN: 3rd place is told apart from 5th in the consolation ladder', () => {
  const { lmEspnPlayoffGame: k } = lmPage();
  const g = (matchupPeriodId, h, a, winner, playoffTierType = 'WINNERS_BRACKET') =>
    ({ matchupPeriodId, home: { teamId: h }, ...(a ? { away: { teamId: a } } : {}), winner, playoffTierType });
  const LADDER = 'WINNERS_CONSOLATION_LADDER';
  const fifth = g(16, 5, 6, 'HOME', LADDER), third = g(17, 4, 2, 'UNDECIDED', LADDER), last = g(17, 5, 6, 'UNDECIDED', LADDER);
  const sched = [g(3, 1, 2, 'HOME', 'NONE'), g(15, 1), g(15, 4, 5, 'HOME'), g(15, 3, 6, 'HOME'), g(15, 2),
    g(16, 1, 4, 'HOME'), g(16, 2, 3, 'AWAY'), fifth, g(17, 1, 3, 'UNDECIDED'), third, last];
  const st = { scheduleSettings: { matchupPeriodCount: 14, playoffTeamCount: 6 } };
  assert.strictEqual(k(sched, sched[0], st), null);
  assert.strictEqual(k(sched, sched[5], st), 'title');
  assert.strictEqual(k(sched, fifth, st), 'out');
  assert.strictEqual(k(sched, third, st), 'third');
  assert.strictEqual(k(sched, last, st), 'out');
  assert.strictEqual(k(sched, g(16, 7, 8, 'HOME', 'LOSERS_CONSOLATION_LADDER'), st), 'out');
});

test('toss-up runs from 35% to 65%, by the percent shown', () => {
  const { lmTier } = require('../pages/matchup-tracker.js');
  const t = p => lmTier(p > 0.5 ? 5 : -5, 28, 10, p);
  assert.deepStrictEqual([0.34, 0.35, 0.5, 0.65, 0.654, 0.66].map(t), ['bad', 'toss', 'toss', 'toss', 'toss', 'good']);
});

test('team ranks: standings before the playoffs, bracket seeds in them', () => {
  const ctx = {};
  require('node:vm').runInNewContext(
    require('node:fs').readFileSync(require('node:path').join(__dirname, '../pages/league-matchups.js'), 'utf8'), ctx);
  const T = (id, w, l, pf, seed) => ({ id, w, l, t: 0, pf, seed });
  const at = (r, id) => r[id] && [r[id].n, r[id].seed];
  const teams = [T(1, 9, 5, 1500), T(2, 9, 5, 1600), T(3, 12, 2, 1400), T(4, 3, 11, 1700)];
  let r = ctx.lmTeamRanks(teams);
  assert.deepStrictEqual([at(r, 3), at(r, 2), at(r, 1), at(r, 4), r[1].rec], [[1, false], [2, false], [3, false], [4, false], '9–5']);
  assert.deepStrictEqual(at(ctx.lmTeamRanks(teams, { seeds: [2, 3] }), 2), [1, true]);        // a division winner seeded ahead
  r = ctx.lmTeamRanks(teams, { inIds: new Set([3, 4]) });                                     // 4 moved in by hand
  assert.deepStrictEqual([at(r, 4), at(r, 2)], [[2, true], [2, false]]);
  assert.deepStrictEqual(at(ctx.lmTeamRanks([T(1, 1, 0, 9, 2), T(2, 0, 1, 5, 1)]), 2), [1, false]);   // ESPN's own order
  assert.strictEqual(Object.keys(ctx.lmTeamRanks([T(1, 0, 0, 0), T(2, 0, 0, 0)])).length, 0);
});
