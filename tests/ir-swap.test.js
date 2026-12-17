// node --test tests/*.test.js
const test = require('node:test');
const assert = require('node:assert');
const I = require('../pages/app/ir-swap.js');

// 4 active spots, 1 IR. Player ids say their status.
const league = (st = {}) => ({ roster_positions: ['QB', 'RB', 'BN', 'BN', 'IR'], settings: { reserve_slots: 1, reserve_allow_out: 1, ...st } });
const status = { q: 'Questionable', ok: '', out: 'Out', ir: 'IR', dbt: 'Doubtful' };
const run = (o = {}) => I.irCheck({ league: o.league || league(), lineup: o.lineup || ['qb', 'rb'], locked: o.locked || (() => false),
  statusOf: p => p === 'ghost' ? undefined : status[p.split('_')[0]] ?? '',
  roster: { players: ['qb', 'rb', 'ok_1', 'out_1', 'q_ir'], reserve: ['q_ir'], taxi: null, ...o.roster } });

test('IR and PUP always qualify; the rest follow the league', () => {
  assert.ok(I.irEligible('IR', {}) && I.irEligible('PUP', {}));
  assert.ok(!I.irEligible('Out', {}) && I.irEligible('Out', { reserve_allow_out: 1 }));
  assert.ok(I.irEligible('Sus', { reserve_allow_sus: 1 }) && !I.irEligible('Sus', { reserve_allow_out: 1 }));
  for (const s of ['Questionable', '', null, 'DNP']) assert.ok(!I.irEligible(s, { reserve_allow_out: 1, reserve_allow_doubtful: 1 }));
});

test('healthy IR, no IR slots, or an unknown player is no problem', () => {
  assert.equal(run({ roster: { reserve: ['ir_1'] } }), null);
  assert.equal(run({ league: league({ reserve_slots: 0 }) }), null);
  assert.equal(run({ roster: { reserve: ['ghost'] } }), null);
  assert.equal(run({ roster: { reserve: null } }), null);
});

test('full roster: the eligible bench player must take the spot', () => {
  const c = run();
  assert.deepEqual([c.off, c.on, c.open, c.need, c.why], [['q_ir'], ['out_1'], 0, 1, '']);
  assert.deepEqual(I.irNewReserve(c, ['q_ir'], [{ off: 'q_ir', on: 'out_1' }]), ['out_1']);
  assert.throws(() => I.irNewReserve(c, ['q_ir'], [{ off: 'q_ir', on: '' }]), /full/);
  assert.throws(() => I.irNewReserve(c, ['q_ir'], [{ off: 'q_ir', on: 'ok_1' }]), /changed/);
});

test('open spot: he can simply come off', () => {
  const c = run({ roster: { players: ['qb', 'rb', 'ok_1', 'q_ir'] } });
  assert.deepEqual([c.open, c.need, c.on, c.why], [1, 0, [], '']);
  assert.deepEqual(I.irNewReserve(c, ['q_ir'], [{ off: 'q_ir', on: '' }]), []);
});

test('nobody can take it: starting, kicked off, or not eligible', () => {
  assert.match(run({ lineup: ['qb', 'out_1'] }).why, /free to take/);
  assert.match(run({ locked: () => true }).why, /kicked off/);
  assert.match(run({ league: league({ reserve_allow_out: 0 }) }).why, /qualifies/);
  assert.match(run({ roster: { players: ['qb', 'rb', 'ok_1', 'out_1', 'ok_2', 'q_ir'] } }).why, /1 over/);
});

test('taxi players neither count nor get picked; IR before Out', () => {
  const c = run({ roster: { players: ['qb', 'rb', 'out_1', 'ir_2', 'ir_taxi', 'q_ir'], taxi: ['ir_taxi'] } });
  assert.deepEqual([c.open, c.on], [0, ['ir_2', 'out_1']]);
});

test('two to fix: different players, others on IR kept', () => {
  const c = run({ league: league({ reserve_slots: 3 }), roster: { players: ['qb', 'rb', 'ir_2', 'out_1', 'q_ir', 'ok_ir', 'ir_keep'], reserve: ['q_ir', 'ir_keep', 'ok_ir'] } });
  assert.equal(c.need, 2);
  assert.deepEqual(I.irNewReserve(c, ['q_ir', 'ir_keep', 'ok_ir'], [{ off: 'q_ir', on: 'ir_2' }, { off: 'ok_ir', on: 'out_1' }]), ['ir_keep', 'ir_2', 'out_1']);
  assert.throws(() => I.irNewReserve(c, [], [{ off: 'q_ir', on: 'ir_2' }, { off: 'ok_ir', on: 'ir_2' }]), /same player/);
});

test('the request', () => {
  assert.match(I.irReserveQuery('123', 4, ['11', 'SEA']), /roster_update_reserve\(league_id: "123", roster_id: 4, reserve: \["11","SEA"\]\)/);
  assert.throws(() => I.irReserveQuery('espn_1', 4, []), /Sleeper/);
  assert.throws(() => I.irReserveQuery('123', 4, ['1"']), /player id/);
});
