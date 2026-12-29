// The adjusted Root For Me score: only matchups a player can still change, $ x swing.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path'), vm = require('vm');
// One context, as on the page: best ball re-picks its lineup with shared-utils' slot tables.
const src = ['shared-core.js', 'shared-utils.js', 'matchup-tracker.js'].map(f => fs.readFileSync(path.join(__dirname, '../pages', f), 'utf8')).join('\n');
const ctx = { console, URLSearchParams, location: { hostname: 'helper.ffhistorian.com' }, addEventListener() {} };
ctx.window = ctx;
const { lmLine, lmProjectSide, lmSwing, lmAdjustedRoots, lmLateWeek } = vm.runInContext(
  `${src}\n;({ lmLine, lmProjectSide, lmSwing, lmAdjustedRoots, lmLateWeek })`, vm.createContext(ctx));

const P = (pid, pos, proj, pts = 0, f = 1) => lmLine({ pid, pos, proj, pts, f });
const side = (now, ...lines) => lmProjectSide({ lines, now });
const alone = (lead, pos, proj, pts = 0, f = 1) => {
  const l = P('x', pos, proj, pts, f);
  return lmSwing(side(100 + lead, l), side(100), l);
};

test('last man left: from -2.5 (QB -5) up to 3x his projection', () => {
  assert.equal(alone(2, 'RB', 15).live, true);
  assert.equal(alone(3, 'RB', 15).live, false);
  assert.equal(alone(4, 'QB', 20).live, true);
  assert.equal(alone(6, 'QB', 20).live, false);
  assert.equal(alone(-44, 'WR', 15).live, true);
  assert.equal(alone(-46, 'WR', 15).live, false);
});

test('swing peaks when he decides it, and a long shot barely counts', () => {
  assert.ok(alone(-15, 'RB', 15).swing > 0.95);
  const mid = alone(-25, 'RB', 15).swing, far = alone(-44, 'RB', 15).swing;
  assert.ok(mid > 0.1 && mid < 0.3, String(mid));
  assert.ok(far > 0 && far < 0.01, String(far));
});

test('the ceiling shrinks with the game left; a finished or Out player has no swing', () => {
  assert.equal(alone(-30, 'WR', 15, 0, 1).live, true);
  assert.equal(alone(-30, 'WR', 15, 0, 0.5).live, false);
  assert.equal(alone(-1, 'WR', 15, 9, 0).live, false);
  const out = lmLine({ pid: 'x', pos: 'WR', proj: 15, pts: 0, f: 1, out: true });
  assert.equal(lmSwing(side(90, out), side(100), out).live, false);
});

test('others still playing dilute him', () => {
  const x = P('x', 'RB', 15), y = P('y', 'WR', 15), z = P('z', 'WR', 15);
  const s = lmSwing(side(85, x, y), side(100, z), x);
  assert.ok(s.live && s.swing > 0.2 && s.swing < 0.6, String(s.swing));
});

test('a small swing still counts; one that moves nothing is struck', () => {
  // Real matchup, 8:42 left in the 4th: up 16, a TE and a WR against his RB.
  const te = P('te', 'TE', 14.816, 5.5, 0.145), wr = P('wr', 'WR', 18.013, 10, 0.145), rb = P('rb', 'RB', 27.233, 23.2, 0.145);
  const at = now => { const my = side(now, te, wr), opp = side(189.64, rb); return [lmSwing(my, opp, te), lmSwing(my, opp, wr), lmSwing(opp, my, rb)]; };
  for (const s of at(205.98)) assert.ok(s.live && s.swing > 0.004 && s.swing < 0.02, String(s.swing));
  for (const s of at(240)) assert.equal(s.live, false);
});

test('best ball: stuck behind better scores = struck; a flex he can win counts', () => {
  const bb = { rosterPositions: ['WR', 'BN', 'BN'] };
  const mk = done => {
    const x = P('x', 'WR', 6), y = P('y', 'WR', 10, done, 0);
    return lmSwing(lmProjectSide({ lines: [x, y], now: done, bestBall: true, ...bb }), side(done + 3), x, bb);
  };
  assert.equal(mk(30).live, false);
  assert.equal(mk(4).live, true);
});

test('score = share of $ x swing; dead leagues drop out; nobody to change = null', () => {
  const lg = id => ({ league: { league_id: id, settings: {} } });
  const x = P('x', 'RB', 15);
  const sides = {
    big: { my: side(72, x), opp: side(100) },      // $100, needs 28
    small: { my: side(100), opp: side(85, x) },    // $25, a coin flip on him
    dead: { my: side(20, x), opp: side(100) },     // $500, gone
    solo: { my: side(20, x), opp: null },
  };
  const prefs = Object.fromEntries([['big', 100], ['small', 25], ['dead', 500], ['solo', 50]].map(([k, value]) => [k, { value, contender: true }]));
  const run = (...ids) => lmAdjustedRoots(ids.map(lg), prefs, r => sides[r.league.league_id]).x;
  const r = run('big', 'small', 'dead', 'solo');
  assert.ok(r.score > 10 && r.score < 45, String(r.score));
  assert.equal(r.mine, 1); assert.equal(r.theirs, 1);
  assert.equal(r.leagues.dead.my.live, false);
  assert.equal(r.leagues.solo.my.live, false);
  assert.equal(run('dead').score, null);
  assert.equal(run('big', 'dead').score, 100);
  // no $ on what's left: swing alone
  assert.equal(lmAdjustedRoots([lg('small')], { small: { value: 0, contender: true } }, r2 => sides[r2.league.league_id]).x.score, 0);
});

test('switches on once only Sunday night and Monday games are unfinished', () => {
  const g = (kickoff, f) => ({ kickoff, f });
  const late = g('2026-12-27T21:25:00Z', 0), snf = g('2026-12-28T01:20:00Z', 1), mnf = g('2026-12-29T01:15:00Z', 1);
  const on = gs => lmLateWeek(gs, x => x.f);
  assert.equal(on([late, snf, mnf]), true);
  assert.equal(on([{ ...late, f: 0.1 }, snf, mnf]), false);
  assert.equal(on([late, { ...snf, f: 0 }, mnf]), true);
  assert.equal(on([late, { ...snf, f: 0 }, { ...mnf, f: 0 }]), false);
});
