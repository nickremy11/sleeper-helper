// Auction Tracker reading a Going Once, Going Twice auction (pages/auction-go.js)
const test = require('node:test');
const assert = require('node:assert');
const { goRows, goApply, goSpendable } = require('../pages/auction-go.js');

const norm = s => s.toLowerCase().replace(/[^a-z]/g, '');
const pool = [{ id: '1', n: 'A.J. Back', pos: 'RB', tm: 'DET' }, { id: '2', n: 'Josh Same', pos: 'QB', tm: 'BUF' }, { id: '3', n: 'Josh Same', pos: 'WR', tm: 'NYJ' }, { id: '4', n: 'No Sheet', pos: 'DEF', tm: 'SF' }];
const row = (name, pos, myVal, o = {}) => ({ name, pos, myVal, nflTeam: '', _sleeperId: '', ...o });
const csv = [row('AJ Back', 'RB', 40), row('Josh Same', 'WR', 10), row('Rostered Vet', 'WR', 60), row('Wrong Spelling', 'QB', 20, { _sleeperId: '2' })];
const feed = (lots, t2 = {}) => ({ teams: [{ id: 1, name: 'One', budget: 200, spots: 2 }, { id: 2, name: 'Two', budget: 150, spots: 1, ...t2 }], lots });
const lot = (pid, price, leader, status = 'sold') => ({ pid, price, leader, status });

test('only players in the auction are kept, matched by id, then name and position', () => {
  const r = goRows(csv, pool, norm);
  assert.deepEqual(r.rows.map(p => p._sleeperId), ['1', '3', '2']);
  assert.equal(r.left, 1); assert.equal(r.rows[0].nflTeam, 'DET');
});

test('sales, open bids, and a sold player missing from the spreadsheet', () => {
  const { rows } = goRows(csv, pool, norm), a = goApply(rows, feed([lot('1', 50, 1), lot('4', 7, 2), lot('3', 12, 1, 'open')]), pool);
  const by = id => a.players.find(p => p._sleeperId === id);
  assert.deepEqual([by('1').drafted, by('1').price, by('1').teamId], [true, 50, '1']);
  assert.deepEqual([by('4').name, by('4').pos, by('4').myVal], ['No Sheet', 'DST', 0]);
  assert.deepEqual([by('3').drafted, by('3')._up], [false, { price: 12, team: '1' }]);
  assert.deepEqual(a.teams.map(t => [t.spent, t.draftedCount]), [[50, 1], [7, 1]]);      // an open bid isn't spent
  assert.deepEqual(a.teams.map(goSpendable), [150, 0]);                                  // team two is full
});

test('reading again changes nothing, and an undone win is given back', () => {
  const { rows } = goRows(csv, pool, norm), f = feed([lot('1', 50, 1), lot('4', 7, 2)]);
  const a = goApply(rows, f, pool), b = goApply(a.players, f, pool);
  assert.deepEqual(b, a);
  const c = goApply(b.players, feed([], { budget: 90 }), pool);
  assert.deepEqual(c.players.map(p => p.drafted), [false, false, false]);
  assert.deepEqual(c.teams.map(t => [t.spent, goSpendable(t)]), [[0, 200], [0, 90]]);
});

test('tags survive when the list of players changes', () => {
  const a = goRows(csv, pool, norm).rows.map(p => p._sleeperId === '1' ? { ...p, note: 'target', myPpg: 15 } : p);
  const b = goRows(csv, pool.slice(0, 1), norm, a).rows;
  assert.deepEqual(b.map(p => [p._sleeperId, p.note, p.myPpg]), [['1', 'target', 15]]);
});
