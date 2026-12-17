// node --test tests/*.test.js
const test = require('node:test');
const assert = require('node:assert');
const I = require('../pages/app/ir-swap.js');

// 4 active spots, 1 IR. Player ids say their status.
const league = (st = {}) => ({ roster_positions: ['QB', 'RB', 'BN', 'BN', 'IR'], settings: { reserve_slots: 1, reserve_allow_out: 1, ...st } });
const status = { q: 'Questionable', ok: '', out: 'Out', ir: 'IR', dbt: 'Doubtful' };
const run = (o = {}) => I.irCheck({ league: o.league || league(), lineup: o.lineup || ['qb', 'rb'], locked: o.locked || (() => false), bring: o.bring,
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

test('starting someone on IR: he comes off whatever his status, with the same rules', () => {
  const r = { reserve: ['ir_x'], players: ['qb', 'rb', 'ok_1', 'out_1', 'ir_x'] };
  assert.equal(run({ roster: r }), null);                                     // left alone otherwise
  const c = run({ roster: r, bring: ['ir_x'], lineup: ['qb', 'ir_x'] });
  assert.deepEqual([c.off, c.on, c.need, c.why, c.bring], [['ir_x'], ['out_1'], 1, '', ['ir_x']]);
  assert.deepEqual(I.irNewReserve(c, ['ir_x'], [{ off: 'ir_x', on: 'out_1' }]), ['out_1']);
  assert.match(run({ roster: { ...r, players: ['qb', 'rb', 'ok_1', 'ok_2', 'ir_x'] }, bring: ['ir_x'] }).why, /nobody on your active roster/);
  assert.equal(run({ roster: { ...r, players: ['qb', 'rb', 'ok_1', 'ir_x'] }, bring: ['ir_x'] }).open, 1);
  assert.deepEqual(run({ roster: r, bring: ['rb'] }), null);                  // not on IR
});

test('pending claims that need the open spot', () => {
  const roster = { reserve: ['r1'], taxi: ['t1'] };
  const w = I.irSpotClaims([{ adds: { a: 1 }, drops: null }, { adds: { b: 1 }, drops: { x: 1 } }, { adds: { c: 1 }, drops: { r1: 1 } }], roster);
  assert.deepEqual(w, ['a', 'c']);
  assert.deepEqual(I.irSpotClaims(null, roster), []);
  const off = { off: 'q', on: '' };
  assert.ok(I.irSqueezes({ open: 1 }, [off], ['a']));
  assert.ok(!I.irSqueezes({ open: 2 }, [off], ['a']));
  assert.ok(!I.irSqueezes({ open: 1 }, [{ off: 'q', on: 'z' }], ['a']));
  assert.ok(!I.irSqueezes({ open: 1 }, [off], []));
});

test('the request', () => {
  assert.match(I.irReserveQuery('123', 4, ['11', 'SEA']), /roster_update_reserve\(league_id: "123", roster_id: 4, reserve: \["11","SEA"\]\)/);
  assert.throws(() => I.irReserveQuery('espn_1', 4, []), /Sleeper/);
  assert.throws(() => I.irReserveQuery('123', 4, ['1"']), /player id/);
});
