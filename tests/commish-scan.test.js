// Run with: node --test tests/*.test.js
const test = require('node:test');
const assert = require('node:assert');
const { cmScanTeam, cmWorst } = require('../pages/commish-scan.js');

const P = (name, pos, extra = {}) => ({ pid: name, name, pos, team: 'KC', inj: null, proj: 10, ppg: 10, gp: 8,
  locked: false, bye: false, nflFa: false, ...extra });
const slot = (label, elig, cur) => ({ label, elig, cur });
const base = () => ({
  slots: [slot('QB', ['QB'], P('Q1', 'QB', { proj: 20 })), slot('RB', ['RB'], P('R1', 'RB')),
          slot('RB', ['RB'], P('R2', 'RB')), slot('WR', ['WR'], P('W1', 'WR')),
          slot('FLEX', ['RB', 'WR', 'TE'], P('W2', 'WR'))],
  bench: [P('RB3', 'RB', { proj: 9 }), P('WR3', 'WR', { proj: 8 })],
});

test('a clean lineup has no issues', () => {
  assert.deepStrictEqual(cmScanTeam(base()), []);
});

test('Out starter with a healthy bench replacement is red, with the fix', () => {
  const t = base(); Object.assign(t.slots[1].cur, { inj: 'Out', proj: 0 });
  const [x] = cmScanTeam(t);
  assert.strictEqual(x.level, 'red');
  assert.deepStrictEqual(x.reasons, ['Out']);
  assert.strictEqual(x.fix.player.name, 'RB3');
});

test('bye, NFL free agent and projected 0 are each flagged', () => {
  const t = base();
  t.slots[1].cur.bye = true;
  t.slots[2].cur.nflFa = true; t.slots[2].cur.team = null;
  t.slots[3].cur.proj = 0;
  const r = cmScanTeam(t).map(x => x.reasons[0]);
  assert.deepStrictEqual(r, ['on bye', 'not on an NFL team', 'projected 0']);
});

test('nothing on the bench can fix it → yellow (only one RB on the roster)', () => {
  const t = base(); t.slots[2].cur = null; t.bench = [P('WR3', 'WR')];
  t.slots[4].cur = P('W2', 'WR');
  const [x] = cmScanTeam(t);
  assert.strictEqual(x.kind, 'empty');
  assert.strictEqual(x.level, 'yellow');
});

test('an empty RB slot is fixable through the flex: flex RB slides over, bench WR takes the flex', () => {
  const t = base(); t.slots[2].cur = null; t.slots[4].cur = P('R4', 'RB'); t.bench = [P('WR3', 'WR')];
  const [x] = cmScanTeam(t);
  assert.strictEqual(x.level, 'red');
  assert.strictEqual(x.fix.player.name, 'WR3');
  assert.strictEqual(x.fix.via.player.name, 'R4');
});

test('a bench player whose game has started can\'t be the fix: too late → orange, not caution', () => {
  const t = base(); t.slots[1].cur.bye = true; t.bench = [P('RB3', 'RB', { locked: true })];
  const [x] = cmScanTeam(t);
  assert.strictEqual(x.level, 'orange');
  assert.strictEqual(x.fix, null);
  const e = base(); e.slots[1].cur = null; e.bench = [P('RB3', 'RB', { locked: true })];
  assert.strictEqual(cmScanTeam(e)[0].level, 'orange');
});

test('after kickoff a problem starter is orange', () => {
  const t = base(); Object.assign(t.slots[1].cur, { inj: 'Out', locked: true, proj: 0 });
  const [x] = cmScanTeam(t);   // RB3 on the bench was a usable fix before kickoff
  assert.strictEqual(x.level, 'orange');
});

test('Chase on the bench behind a 3-point starter is flagged; a close call is not', () => {
  const t = base();
  t.slots[3].cur = P('Tremayne', 'WR', { proj: 3, ppg: 2.1 });
  t.bench.push(P('Chase', 'WR', { proj: 16, ppg: 19 }));
  const [x] = cmScanTeam(t);
  assert.strictEqual(x.kind, 'bench');
  assert.strictEqual(x.fix.player.name, 'Chase');

  const close = base(); close.slots[3].cur.proj = 11; close.bench.push(P('WR9', 'WR', { proj: 15, ppg: 14 }));
  assert.deepStrictEqual(cmScanTeam(close), []);
});

test('IDP needs 2.5×, not 1.75×', () => {
  const t = { slots: [slot('LB', ['LB'], P('LB1', 'LB', { proj: 8, ppg: 6 }))], bench: [P('LB2', 'LB', { proj: 16, ppg: 9 })] };
  assert.deepStrictEqual(cmScanTeam(t), []);           // 2.0× — not enough for IDP
  t.bench[0].proj = 20;
  assert.strictEqual(cmScanTeam(t)[0].kind, 'bench');  // 2.5×
});

test('season PPG has to agree when both have played 2+ games', () => {
  const t = base();
  t.slots[3].cur = P('Hot', 'WR', { proj: 5, ppg: 18 });
  t.bench.push(P('Proj', 'WR', { proj: 14, ppg: 9 }));
  assert.deepStrictEqual(cmScanTeam(t), []);
  t.slots[3].cur.gp = 1;   // too few games to argue with the projection
  assert.strictEqual(cmScanTeam(t).length, 1);
});

test('ruled Out after his game started (still projected) → ignored; Out before kickoff (proj 0) still orange', () => {
  const t = base(); Object.assign(t.slots[0].cur, { inj: 'Out', locked: true, proj: 22.3 });
  t.bench.push(P('Q2', 'QB', { proj: 18, locked: true }));
  assert.deepStrictEqual(cmScanTeam(t), []);
  t.slots[0].cur.proj = 0;
  assert.strictEqual(cmScanTeam(t)[0].level, 'orange');
});

test('kicked-off QB projected 0 with only 0-projected QBs behind him → caution, not orange', () => {
  const t = base(); Object.assign(t.slots[0].cur, { name: 'Gabriel', proj: 0, locked: true });
  t.bench = [P('QB2', 'QB', { proj: 0 }), P('QB3', 'QB', { proj: 0, locked: true })];
  const [x] = cmScanTeam(t);
  assert.strictEqual(x.level, 'yellow');
  t.bench.push(P('QB4', 'QB', { proj: 14, locked: true }));
  assert.strictEqual(cmScanTeam(t)[0].level, 'orange');
});

test('locked starter with a clearly better benched player → orange', () => {
  const t = base();
  t.slots[3].cur = P('Tremayne', 'WR', { proj: 3, ppg: 2, locked: true });
  t.bench.push(P('Chase', 'WR', { proj: 16, ppg: 19, locked: true }));
  assert.strictEqual(cmScanTeam(t)[0].level, 'orange');
});

test('no projection feed → no projected-0 or bench flags', () => {
  const t = base(); t.slots[3].cur.proj = null; t.bench.push(P('Chase', 'WR', { proj: 30 }));
  assert.deepStrictEqual(cmScanTeam(t, { projKnown: false }), []);
});

test('an unidentified starter is never flagged; a multi-position bench player can fill', () => {
  const t = base(); t.slots[1].cur = { name: 'TMRB', pos: '', unknown: true, proj: null };
  assert.deepStrictEqual(cmScanTeam(t), []);
  const u = base(); Object.assign(u.slots[0].cur, { inj: 'Out', proj: 0 }); u.bench = [P('Taysom', 'TE', { poss: ['TE', 'QB'] })];
  assert.strictEqual(cmScanTeam(u)[0].level, 'red');
});

test('Out / IR with a projection is ignored until the projection is 0', () => {
  const t = base(); Object.assign(t.slots[1].cur, { inj: 'IR', proj: 12 });
  assert.deepStrictEqual(cmScanTeam(t), []);
  t.slots[1].cur.proj = 0;
  assert.deepStrictEqual(cmScanTeam(t)[0].reasons, ['on IR']);
  // A projected bench player tagged Out still counts as a replacement.
  const u = base(); Object.assign(u.slots[1].cur, { inj: 'Out', proj: 0 });
  u.bench = [P('RB3', 'RB', { inj: 'Out', proj: 9 })];
  assert.strictEqual(cmScanTeam(u)[0].fix.player.name, 'RB3');
  // No projection feed: the tag is all we have.
  const v = base(); v.slots[1].cur.inj = 'Out';
  assert.deepStrictEqual(cmScanTeam(v, { projKnown: false })[0].reasons, ['Out']);
});

test('cmWorst picks red over orange over yellow', () => {
  assert.strictEqual(cmWorst([{ level: 'yellow' }, { level: 'orange' }]), 'orange');
  assert.strictEqual(cmWorst([{ level: 'yellow' }, { level: 'red' }]), 'red');
  assert.strictEqual(cmWorst([]), null);
});
