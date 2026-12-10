// Live drafts (pages/app/drafts.js): the draft-season window, pick order and
// how far off my next pick is.
const test = require('node:test');
const assert = require('node:assert');
const { draftSeasonNow, draftOrder, draftPosition, draftSort, draftCounts } = require('../pages/app/drafts.js');

const snake = { type: 'snake', settings: { teams: 4, rounds: 3 }, slot_to_roster_id: { 1: 1, 2: 2, 3: 3, 4: 4 } };

test('draft season runs from the NFL draft to week 1', () => {
  const on = (m, d, season_type, week) => draftSeasonNow({ season_type, week }, new Date(2027, m - 1, d));
  assert.equal(on(3, 1, 'off', 0), false);
  assert.equal(on(5, 1, 'off', 0), true);
  assert.equal(on(8, 20, 'pre', 2), true);
  assert.equal(on(9, 8, 'regular', 1), true);
  assert.equal(on(9, 15, 'regular', 2), false);
  assert.equal(on(12, 9, 'regular', 14), false);
  assert.equal(on(1, 10, 'post', 1), false);
});

test('snake order with a traded pick', () => {
  const order = draftOrder(snake, [{ round: 2, roster_id: 4, owner_id: 1 }]);
  assert.deepStrictEqual(order, [1, 2, 3, 4, 1, 3, 2, 1, 1, 2, 3, 4]);
});

test('no order for auctions or a missing slot map', () => {
  assert.equal(draftOrder({ ...snake, type: 'auction' }, []), null);
  assert.equal(draftOrder({ ...snake, slot_to_roster_id: null }, []), null);
});

test('picks until my turn skips keeper slots already filled', () => {
  const order = draftOrder(snake, []);
  assert.deepStrictEqual(draftPosition(order, new Set([1]), 4, 12), { next: 1, until: 2 });
  assert.deepStrictEqual(draftPosition(order, new Set([1, 3]), 4, 12), { next: 1, until: 1 });
  assert.deepStrictEqual(draftPosition(order, new Set([1, 2, 3]), 4, 12), { next: 3, until: 0 });
  assert.equal(draftPosition(order, new Set([1, 2, 3, 4, 5, 6, 7, 8, 9]), 1, 12).until, -1);
  assert.deepStrictEqual(draftPosition(null, new Set([1]), 4, 12), { next: 1, until: null });
});

test('soonest first, and the counts', () => {
  const d = (name, until) => ({ name, until });
  const rows = [d('e', null), d('d', -1), d('c', 9), d('b', 5), d('a', 0)].sort(draftSort);
  assert.deepStrictEqual(rows.map(r => r.name), ['a', 'b', 'c', 'd', 'e']);
  assert.deepStrictEqual(draftCounts(rows), { live: 5, soon: 2, now: 1 });
});
