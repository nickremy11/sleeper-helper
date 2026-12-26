// "Use payouts entered by another leaguemate" (worker/src/roi-share.js): who gets
// offered what.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');

const load = () => import(path.join(__dirname, '../worker/src/roi-share.js'));
const KEYS = ['first', 'weekly'];
const mine = [
  { id: 'a', platform: 'sleeper', ext_id: '1', season: 2025 },
  { id: 'a', platform: 'sleeper', ext_id: '2', season: 2026 },
  { id: 'b', platform: 'sleeper', ext_id: '3', season: 2026 },
];
const donor = (ext_id, first, updated_at, who) => ({ ext_id, prizes: JSON.stringify({ first, junk: 'x' }), updated_at, who });
const members = ids => async (p, ext) => ids.includes(ext) ? async d => d.who !== 'stranger' : null;

test('newest entry from a real member wins, and only prize amounts come back', async () => {
  const { pickSuggestions } = await load();
  const out = await pickSuggestions(mine,
    [donor('1', 100, 1, 'mate'), donor('1', 200, 2, 'mate'), donor('1', 999, 3, 'stranger')], members(['1', '2']), KEYS);
  assert.deepStrictEqual(out, { a: { first: 200 } });
});

test('nothing when I am not shown to be a member, or the prizes are empty', async () => {
  const { pickSuggestions } = await load();
  assert.deepStrictEqual(await pickSuggestions(mine, [donor('3', 100, 1, 'mate')], members([]), KEYS), {});
  assert.deepStrictEqual(await pickSuggestions(mine, [donor('3', 0, 1, 'mate')], members(['3']), KEYS), {});
});

test('a league that fails to read is skipped, not fatal', async () => {
  const { pickSuggestions } = await load();
  const check = async (p, ext) => { if (ext === '3') throw new Error('down'); return async () => true; };
  assert.deepStrictEqual(await pickSuggestions(mine, [donor('2', 50, 1, 'mate'), donor('3', 60, 1, 'mate')], check, KEYS), { a: { first: 50 } });
});
