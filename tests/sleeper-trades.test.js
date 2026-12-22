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
  src + '\nreturn { sleeperProposeTradeBody, sleeperProposeTrade, sleeperOpenTrade, sleeperOpenTrades, espnOpenTrades, tradeOffersWith, tradeFaab, tradeAssetsFromSleeperTx, tradeNextKickoff, tradeTimerExpiry, TRADE_KICKOFF_LEAD_SECS, TRADE_TIMERS, tradeTeams, tradeTeamsKickoff };')(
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

test('open offers with a team: sent vs received, newest first, other teams and dead ones left out', () => {
  const tx = (id, o) => ({ transaction_id: id, status: 'proposed', roster_ids: [1, 2], created: Number(id), creator: 'me', ...o });
  const got = T.tradeOffersWith([
    tx('1', {}), tx('2', { creator: 'them' }), tx('3', { roster_ids: [1, 5] }), tx('4', { status: 'complete' }),
    tx('5', { settings: { expires_at: 1 } }), tx('6', { roster_ids: [2, 5] }),
    tx('7', { creator: undefined, from_roster: 2 }), tx('8', { creator: undefined, from_roster: 1 }),
  ], { myRid: 1, myUserId: 'me', withRids: [1, 2] });
  assert.deepEqual(got.map(o => [o.tx.transaction_id, o.mine]), [['8', true], ['7', false], ['2', false], ['1', true]]);
  assert.deepEqual(T.tradeOffersWith(null, { myRid: 1, withRids: [2] }), []);
});

test('FAAB reads from both of Sleeper\'s spellings', () => {
  assert.deepEqual(T.tradeFaab({ waiver_budget: ['1,2,30', { sender: 2, receiver: 1, amount: 5 }] }),
    [{ from: 1, to: 2, amount: '30' }, { from: 2, to: 1, amount: 5 }]);
});

test('ESPN: only unanswered, unexpired proposals, once each; cuts are not trade pieces', () => {
  const later = Date.now() + 36e5;
  const p = (id, o) => ({ id, type: 'TRADE_PROPOSAL', status: 'PENDING', teamId: 4, proposedDate: 1000, expirationDate: later,
    items: [{ type: 'TRADE', playerId: 10, fromTeamId: 4, toTeamId: 7 }, { type: 'TRADE', playerId: 11, fromTeamId: 7, toTeamId: 4 },
            { type: 'DROP', playerId: 12, fromTeamId: 7, toTeamId: 0 }], ...o });
  const got = T.espnOpenTrades({ transactions: [p('a'), p('a'), p('b', { status: 'CANCELED' }), p('c', { expirationDate: 5000 }), p('d'),
    { id: 'x', type: 'TRADE_DECLINE', status: 'EXECUTED', relatedTransactionId: 'd' }] });
  assert.deepEqual(got.map(t => t.transaction_id), ['a']);
  assert.deepEqual(got[0].roster_ids, [4, 7]);
  assert.deepEqual(T.tradeAssetsFromSleeperTx(got[0]), [{ kind: 'player', pid: '10', from: 4, to: 7 }, { kind: 'player', pid: '11', from: 7, to: 4 }]);
  assert.deepEqual(T.espnOpenTrades({}), []);
});

test('next kickoff skips games that have started and picks the earliest ahead', () => {
  const now = Date.parse('2026-12-19T15:00:00Z');
  const games = [
    { kickoff: '2026-12-19T13:00:00Z', state: 'post' },
    { kickoff: '2026-12-20T18:00:00Z', state: 'pre' },
    { kickoff: '2026-12-19T21:30:00Z', state: 'pre' },
    { kickoff: '2026-12-19T14:59:00Z', state: 'pre' },   // stale 'pre' but already kicked off
    { kickoff: '2026-12-19T20:00:00Z', state: 'in' },
  ];
  assert.strictEqual(T.tradeNextKickoff(games, now), Date.parse('2026-12-19T21:30:00Z'));
  assert.strictEqual(T.tradeNextKickoff([{ kickoff: '2026-12-19T13:00:00Z', state: 'post' }], now), null);
});

test('kickoff timer expires 30 minutes before kickoff; 2 days is unchanged', () => {
  const now = Date.parse('2026-12-19T15:00:00Z'), kick = Date.parse('2026-12-20T18:00:00Z');
  assert.strictEqual(T.tradeTimerExpiry('kickoff', { nowMs: now, kickoffMs: kick }).secs, kick / 1000 - 30 * 60);
  assert.strictEqual(T.tradeTimerExpiry('2d', { nowMs: now }).secs, now / 1000 + 2 * 86400);
  assert.ok(T.tradeTimerExpiry('kickoff', { nowMs: now, kickoffMs: null }).error);
  // 20 minutes out: too late, and never silently moved to a later game
  assert.ok(T.tradeTimerExpiry('kickoff', { nowMs: now, kickoffMs: now + 20 * 60 * 1000 }).error);
});

test('end of today is 11:59 PM local; kickoff is the default option', () => {
  const now = new Date(2026, 11, 19, 9, 0).getTime();
  assert.strictEqual(T.tradeTimerExpiry('eod', { nowMs: now }).secs * 1000, new Date(2026, 11, 19, 23, 59).getTime());
  assert.ok(T.tradeTimerExpiry('eod', { nowMs: new Date(2026, 11, 19, 23, 56).getTime() }).error);
  assert.deepStrictEqual(T.TRADE_TIMERS.map(t => t.id), ['kickoff', 'eod', '2d']);
});

test('kickoff timer follows the first game of a player in the trade, not the next game overall', () => {
  const now = Date.parse('2026-12-19T15:00:00Z');
  const wk = [
    { home: 'PHI', away: 'SEA', kickoff: '2026-12-19T22:00:00Z', state: 'pre' },   // Saturday, nobody in the trade
    { home: 'BUF', away: 'CHI', kickoff: '2026-12-20T18:00:00Z', state: 'pre' },
    { home: 'KC',  away: 'DEN', kickoff: '2026-12-21T01:20:00Z', state: 'pre' },
    { home: 'DAL', away: 'NYG', kickoff: '2026-12-18T01:15:00Z', state: 'post' },  // Thursday, already played
  ];
  const next = [{ home: 'DAL', away: 'WAS', kickoff: '2026-12-25T18:00:00Z', state: 'pre' }];
  const teamOf = pid => ({ a: 'KC', b: 'CHI', c: 'DAL' })[pid];
  const trade = [{ kind: 'player', pid: 'a' }, { kind: 'player', pid: 'b' }, { kind: 'pick', season: '2027', round: 1 }];
  assert.strictEqual(T.tradeTeamsKickoff([wk, next], T.tradeTeams(trade, teamOf), now), Date.parse('2026-12-20T18:00:00Z'));
  // a player whose game this week is over times to his next-week game
  assert.strictEqual(T.tradeTeamsKickoff([wk, next], T.tradeTeams([{ kind: 'player', pid: 'c' }], teamOf), now), Date.parse('2026-12-25T18:00:00Z'));
  // picks only: nothing to time to
  assert.strictEqual(T.tradeTeamsKickoff([wk, next], T.tradeTeams([trade[2]], teamOf), now), null);
  // a DEF's pid is its team
  assert.deepStrictEqual([...T.tradeTeams([{ kind: 'player', pid: 'BUF' }], () => null)], ['BUF']);
});
