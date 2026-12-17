// Sleeper trade requests (sleeper* in shared-utils.js): proposals, counters, reading an open offer.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const pages = path.join(__dirname, '..', 'pages');
const src = ['shared-core.js', 'shared-utils.js'].map(f => fs.readFileSync(path.join(pages, f), 'utf8')).join('\n');

let reply, sent;
const fetchMock = async (url, init) => { sent = JSON.parse(init.body); return { ok: true, json: async () => reply }; };
const T = new Function('window', 'document', 'location', 'localStorage', 'fetch',
  src + '\nreturn { sleeperProposeTradeBody, sleeperProposeTrade, sleeperOpenTrade };')(
  { addEventListener() {} }, { addEventListener() {}, querySelector: () => null, documentElement: {} }, { hostname: 'x', search: '' },
  { getItem: () => null, setItem() {} }, fetchMock);

const assets = [{ kind: 'player', pid: '4034', from: 1, to: 2 }, { kind: 'pick', season: '2027', round: 1, orig: 3, from: 2, to: 1 }];

test('a plain proposal rejects nothing', () => {
  const b = T.sleeperProposeTradeBody('123', assets, 1000);
  assert.ok(!/reject_/.test(b.query));
  assert.match(b.query, /draft_picks: \["3,2027,1,1,2"\]/);
});

test('a counter names the offer it replaces, the way sleeper.com does', async () => {
  reply = { data: { propose_trade: { transaction_id: '9' } } };
  await T.sleeperProposeTrade({ apiBase: '', leagueId: '123', assets, expiresAt: 1000, replaces: { transaction_id: '555', leg: 14 } });
  assert.match(sent.query, /expires_at: 1000,reject_transaction_id: "555",reject_transaction_leg: 14\)\{/);
});

test('a malformed offer id or leg never reaches the query', () => {
  for (const r of [{ transaction_id: '5") {x}', leg: 1 }, { transaction_id: '5', leg: 'x' }, { transaction_id: '5' }]) {
    assert.throws(() => T.sleeperProposeTradeBody('123', assets, 1000, r), /Bad offer/);
  }
});

test('only a live proposed offer counts as open', async () => {
  const open = async t => { reply = { data: { league_transactions_filtered: [t] } }; return T.sleeperOpenTrade({ apiBase: '', leagueId: '1', rosterId: 2, txId: '5' }); };
  const soon = Date.now() / 1000 + 60;
  assert.equal((await open({ transaction_id: '5', status: 'proposed', settings: { expires_at: soon } })).transaction_id, '5');
  assert.ok(await open({ transaction_id: '5', status: 'proposed', settings: null }));
  assert.equal(await open({ transaction_id: '5', status: 'proposed', settings: { expires_at: soon - 120 } }), null);
  assert.equal(await open({ transaction_id: '5', status: 'rejected' }), null);
  assert.equal(await open({ transaction_id: '6', status: 'proposed' }), null);
  reply = { data: {} };
  await assert.rejects(T.sleeperOpenTrade({ apiBase: '', leagueId: '1', rosterId: 2, txId: '5' }), /no trades/);
});
