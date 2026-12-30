// Trade History engine (pages/trade-history.js)
const test = require('node:test');
const assert = require('node:assert');
const T = require('../pages/trade-history.js');

const owners = { 1: { id: 'me', name: 'me' }, 2: { id: 'bob', name: 'bob', team: 'Bobcats' }, 3: { id: 'cat', co: ['dan'], name: 'cat' } };
const ref = { lid: 'L1', season: '2025', name: 'Dynasty One', src: 'sleeper' };
const tx = (id, rids, more = {}) => ({ transaction_id: id, roster_ids: rids, adds: {}, draft_picks: [], waiver_budget: [], status_updated: Number(id), ...more });
const ctx = { nameOf: p => 'P' + p, ownerName: r => owners[r].name, draftFor: () => null };

test('all of my trades, or only those with one manager', () => {
  const hist = { owners, trades: [tx('1', [1, 2]), tx('2', [2, 3]), tx('3', [3, 1]), tx('4', [1, 2, 3])] };
  const ids = withId => T.thTradesOf(ref, hist, { myId: 'me', withId }).map(r => r.tx.transaction_id);
  assert.deepEqual(ids(null), ['1', '3', '4']);
  assert.deepEqual(ids('bob'), ['1', '4']);
  assert.deepEqual(ids('dan'), ['3', '4']);        // a co-owner
  assert.deepEqual(ids('nobody'), []);
  assert.deepEqual(T.thTradesOf(ref, hist, { myId: 'stranger' }), []);
});

test('my side comes first, and newest trades first', () => {
  const rows = T.thTradesOf(ref, { owners, trades: [tx('5', [3, 2, 1]), tx('9', [2, 1])] }, { myId: 'me' });
  assert.deepEqual(rows[0].rids, [1, 3, 2]);
  assert.deepEqual(T.thSort(rows).map(r => r.tx.transaction_id), ['9', '5']);
});

test('ESPN ids match whatever their case; MFL says which roster was mine', () => {
  assert.equal(T.thRosterOf({ 4: { id: '{ABC}' } }, '{abc}'), 4);
  assert.equal(T.thRosterOf({ 4: { id: null } }, undefined), null);
  assert.equal(T.thTradesOf(ref, { owners, me: 3, trades: [tx('1', [3, 2])] }, { myId: 'other' }).length, 1);
});

const pick = (o = {}) => ({ season: '2025', round: 1, roster_id: 3, owner_id: 1, previous_owner_id: 2, ...o });
test('what a side received: players, picks and FAAB', () => {
  const [row] = T.thTradesOf(ref, { owners, trades: [tx('1', [1, 2], { adds: { 10: 1, 11: 2 }, draft_picks: [pick()], waiver_budget: [{ sender: 2, receiver: 1, amount: 15 }] })] }, { myId: 'me' });
  const text = (rid, c = ctx) => T.thReceived(row, rid, c).map(i => i.text);
  assert.deepEqual(text(1), ['P10', '2025 Round 1 (via cat)', '$15 FAAB']);
  assert.deepEqual(text(2), ['P11']);
  const draft = T.thDraft({ draft_order: { 3: 4 }, picks: [{ round: 1, draft_slot: 4, player_id: 77 }] }, true);
  assert.deepEqual(text(1, { ...ctx, draftFor: s => s === '2025' ? draft : null }), ['P10', '2025 1.04: P77', '$15 FAAB']);
});

test('a dynasty startup draft names no traded pick', () => {
  const d = { draft_order: { 1: 1 }, picks: [{ round: 20, draft_slot: 1, player_id: 5 }] };
  assert.equal(T.thDraft(d, true), null);
  assert.ok(T.thDraft(d, false));
});

test('values: then and now, and who holds more today', () => {
  const [row] = T.thTradesOf(ref, { owners, trades: [tx('1', [1, 2], { adds: { 10: 1, 11: 2 }, draft_picks: [pick({ owner_id: 2, previous_owner_id: 1 })] })] }, { myId: 'me' });
  const c = { frozen: { source: 'FC', players: { 10: 1000, 11: 800 }, picks: { '2025:1:3': 200 } }, fc: { players: { 10: 2000, 11: 400 }, picks: { '2025_1_mid': 300 } }, draftFor: () => null };
  const [me, bob] = T.thVerdict(T.thValue(row, 1, c), T.thValue(row, 2, c), c);
  assert.deepEqual([me.then, me.now, me.boost, me.delta, me.cls], [1100, 2200, 10, 100, 'win']);   // one piece for two
  assert.deepEqual([bob.then, bob.now, bob.boost, bob.delta, bob.cls], [1000, 700, 0, -30, 'lose']);
  assert.deepEqual(T.thVerdict({ then: 0, now: 100, pieces: 1 }, { then: 0, now: 95, pieces: 1 }, c).map(v => v.cls), ['even', 'even']);
});

test('no values when a side holds someone FantasyCalc doesn’t price', () => {
  const pos = { 10: 'QB', 11: 'LB' }, row = adds => ({ tx: tx('1', [1, 2], { adds, draft_picks: [pick()] }) });
  assert.ok(T.thPriced(row({ 10: 1 }), () => null, p => pos[p]));
  assert.ok(!T.thPriced(row({ 10: 1, 11: 2 }), () => null, p => pos[p]));
});

test('ESPN: executed accepts and upheld proposals count, vetoed and pending ones don’t', () => {
  const items = [{ type: 'TRADE', playerId: 7, fromTeamId: 1, toTeamId: 2 }, { type: 'TRADE', playerId: 8, fromTeamId: 2, toTeamId: 1 }, { type: 'DROP', playerId: 9, fromTeamId: 1, toTeamId: 0 }];
  const t = (id, type, rel, more) => ({ id, type, relatedTransactionId: rel, items, ...more });
  const got = T.thEspnTrades([
    t('a', 'TRADE_PROPOSAL', null), t('a2', 'TRADE_ACCEPT', 'a', { status: 'EXECUTED', processDate: 5 }), t('a2', 'TRADE_ACCEPT', 'a', { status: 'EXECUTED', processDate: 5 }),
    t('b', 'TRADE_PROPOSAL', null, { proposedDate: 3 }), t('b2', 'TRADE_UPHOLD', 'b'),
    t('c2', 'TRADE_ACCEPT', 'c', { status: 'EXECUTED' }), t('c3', 'TRADE_VETO', 'c'),
    t('d', 'TRADE_PROPOSAL', null)]);
  assert.deepEqual(got.map(g => [g.transaction_id, g.status_updated]), [['a', 5], ['b', 3]]);
  assert.deepEqual(got[0].adds, { e7: 2, e8: 1 });
  assert.deepEqual(got[0].roster_ids, [1, 2]);
});

test('filters: season and every word', () => {
  assert.ok(T.thMatches({ ref }, { season: '2025', q: 'bob  one' }, 'dynasty one bob'));
  assert.ok(!T.thMatches({ ref }, { season: '2024', q: '' }, ''));
  assert.ok(!T.thMatches({ ref }, { q: 'bob x1' }, 'dynasty one bob'));
});
