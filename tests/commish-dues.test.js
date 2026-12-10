// Run with: node --test tests/*.test.js
const test = require('node:test');
const assert = require('node:assert');
const { cdPreset, cdSettings, cdLedger, cdRecordTrades, cdGrid, cdTogglePaid, cdChatText } = require('../pages/commish-dues.js');

const grid = (data, settings, season = 2026) => cdGrid({ data, settings, season, rosterIds: [1, 2], pickTrading: true });
const state = (g, rid, y) => g.cells[rid][y].state;

test('settings: preset from by-laws until the commissioner chooses', () => {
  assert.deepStrictEqual(cdPreset(null), { ahead: 0, picks: 'all' });
  assert.deepStrictEqual(cdPreset({ prepay: true, pickDues: 'half' }), { ahead: 1, picks: 'all' });
  assert.deepStrictEqual(cdPreset({ prepay: false, pickDues: 'none' }), { ahead: 0, picks: 'none' });
  assert.deepStrictEqual(cdSettings({ settings: { ahead: 0, picks: '1' } }, { prepay: true }), { ahead: 0, picks: '1' });
});

test('current season owed; one ahead adds the next', () => {
  const d = cdLedger(null, 2026);
  let g = grid(d, { ahead: 0, picks: 'all' });
  assert.deepStrictEqual(g.seasons, [2026, 2027, 2028, 2029]);
  assert.strictEqual(state(g, 1, 2026), 'owed');
  assert.strictEqual(state(g, 1, 2027), 'none');
  g = grid(d, { ahead: 1, picks: 'all' });
  assert.strictEqual(state(g, 1, 2027), 'owed');
});

test('a traded-away own pick flags that season, and sticks after it comes back', () => {
  const d = cdLedger(null, 2026);
  assert.strictEqual(cdRecordTrades(d, [{ season: '2028', round: 1, roster_id: 1, owner_id: 2 }], 2026), true);
  assert.strictEqual(cdRecordTrades(d, [{ season: '2028', round: 1, roster_id: 1, owner_id: 2 }], 2026), false);
  cdRecordTrades(d, [{ season: '2028', round: 1, roster_id: 1, owner_id: 1 }], 2026);   // back home
  const g = grid(d, { ahead: 0, picks: 'all' });
  assert.strictEqual(state(g, 1, 2028), 'owed');
  assert.strictEqual(state(g, 2, 2028), 'none');   // holding someone's pick owes nothing
});

test('the round setting is applied at display time', () => {
  const d = cdLedger(null, 2026);
  cdRecordTrades(d, [{ season: '2027', round: 3, roster_id: 1, owner_id: 2 }, { season: '2028', round: 2, roster_id: 2, owner_id: 1 }], 2026);
  const s = picks => { const g = grid(d, { ahead: 0, picks }); return [g.cells[1][2027]?.state, g.cells[2][2028]?.state]; };
  assert.deepStrictEqual(s('all'), ['owed', 'owed']);
  assert.deepStrictEqual(s('12'), ['none', 'owed']);
  assert.deepStrictEqual(s('1'), ['none', 'none']);
  assert.deepStrictEqual(grid(d, { ahead: 0, picks: 'none' }).seasons, [2026]);
});

test('paid toggles, survives the season rolling over, and can be paid early', () => {
  const d = cdLedger(null, 2026);
  cdTogglePaid(d, 2026, 1);
  cdTogglePaid(d, 2028, 2);
  let g = grid(d, { ahead: 0, picks: 'all' }, 2027);
  assert.strictEqual(state(g, 1, 2026), 'paid');
  assert.strictEqual(state(g, 2, 2026), 'owed');   // still owed a year later
  assert.strictEqual(state(g, 2, 2028), 'paid');
  cdTogglePaid(d, 2026, 1);
  assert.strictEqual(state(grid(d, { ahead: 0, picks: 'all' }, 2027), 1, 2026), 'owed');
});

test('chat text lists who owes what', () => {
  const d = cdLedger(null, 2026);
  cdRecordTrades(d, [{ season: '2028', round: 1, roster_id: 1, owner_id: 2 }], 2026);
  cdTogglePaid(d, 2026, 2);
  const text = cdChatText('Dynasty', grid(d, { ahead: 0, picks: 'all' }), [{ rid: 1, name: 'al' }, { rid: 2, name: 'bo' }], 100);
  assert.strictEqual(text, 'Dues owed — Dynasty\n• al: 2026, 2028 (traded 1st) — $200');
});
