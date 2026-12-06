// The shared ranking-sheet reader (rankSheetParse) and the value curve
// (rankValue / rankBoardValues) in shared-core.js.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const src = fs.readFileSync(path.join(__dirname, '..', 'pages', 'shared-core.js'), 'utf8');
const ctx = { console, location: { hostname: 'helper.ffhistorian.com' } };
vm.createContext(ctx);
const E = vm.runInContext(`${src}\n;({ rankSheetParse, rankSheetSplitName, rankValue, rankBoardValues })`, ctx);
const plain = v => JSON.parse(JSON.stringify(v));

test('columns in any order, loose headers, extras ignored', () => {
  const r = E.rankSheetParse('Tm,Notes,Player Name,Pos.,Overall Rank,Tier\nBUF,x,Josh Allen,QB,1,1\nCIN,,"Ja\'Marr Chase",WR,2,1\n');
  assert.deepStrictEqual(plain(r.rows.map(x => [x.name, x.team, x.pos, x.rank, x.tier])),
    [['Josh Allen', 'BUF', 'QB', 1, 1], ["Ja'Marr Chase", 'CIN', 'WR', 2, 1]]);
  assert.deepStrictEqual(plain(r.unused), ['Notes']);
  assert.strictEqual(r.rankFrom, 'column');
});

test('header row below a title row; # as rank', () => {
  const r = E.rankSheetParse('Week 9 Rankings,,\n#,Player,Team\n1,Bijan Robinson,ATL\n2,Puka Nacua,LAR\n');
  assert.deepStrictEqual(plain(r.rows.map(x => [x.rank, x.name])), [[1, 'Bijan Robinson'], [2, 'Puka Nacua']]);
});

test('RB12 in a rank column becomes position + positional rank', () => {
  const r = E.rankSheetParse('Name,Pos Rank\nBijan Robinson,RB1\nJahmyr Gibbs,RB2\n', { requireRank: 'rankOrTier' });
  assert.deepStrictEqual(plain(r.rows.map(x => [x.pos, x.posRank, x.rank])), [['RB', 1, 1], ['RB', 2, 2]]);
});

test('team and position inside the name cell', () => {
  assert.deepStrictEqual(plain(E.rankSheetSplitName('Josh Allen (BUF - QB)')), { name: 'Josh Allen', team: 'BUF', pos: 'QB' });
  assert.deepStrictEqual(plain(E.rankSheetSplitName('Josh Allen BUF QB')), { name: 'Josh Allen', team: 'BUF', pos: 'QB' });
  assert.deepStrictEqual(plain(E.rankSheetSplitName('Kenneth Walker III')), { name: 'Kenneth Walker III', team: '', pos: '' });
  assert.deepStrictEqual(plain(E.rankSheetSplitName('AJ Brown')), { name: 'AJ Brown', team: '', pos: '' });
});

test('tier only: rank follows tier, row order inside it', () => {
  const r = E.rankSheetParse('player,tier\nB,2\nA,1\nC,2\n');
  assert.strictEqual(r.rankFrom, 'tier');
  assert.deepStrictEqual(plain(r.rows.map(x => [x.name, x.rank])), [['B', 2], ['A', 1], ['C', 3]]);
});

test('one name per line is a list in order', () => {
  const r = E.rankSheetParse('Player\n1. Josh Allen\nLamar Jackson\n');
  assert.deepStrictEqual(plain(r.rows.map(x => [x.rank, x.name])), [[1, 'Josh Allen'], [2, 'Lamar Jackson']]);
});

test('missing columns say what was found', () => {
  assert.throws(() => E.rankSheetParse('Player,Team\nJosh Allen,BUF\n'), /no rank or tier column.*"Player", "Team"/);
  assert.throws(() => E.rankSheetParse('Player,Tier\nJosh Allen,1\n', { requireRank: 'rank' }), /no rank column/);
  assert.throws(() => E.rankSheetParse('a,b\n1,2\n'), /player-name column/);
});

test('values: $ and commas stripped', () => {
  const r = E.rankSheetParse('Player,Rank,Value\nJosh Allen,1,"$9,500"\n');
  assert.strictEqual(r.rows[0].value, 9500);
});

test('value curve: hits 0 at FC list end, tracks FC shape', () => {
  assert.strictEqual(E.rankValue(400, 'dynasty'), 0);
  assert.strictEqual(E.rankValue(195, 'redraft'), 0);
  const near = (a, b, tol) => assert.ok(Math.abs(a - b) <= tol, `${a} vs ${b}`);
  near(E.rankValue(50, 'dynasty'), 3377, 150);
  near(E.rankValue(100, 'dynasty'), 1970, 150);
  near(E.rankValue(24, 'redraft'), 4948, 200);
  assert.ok(E.rankValue(60, 'redraft') < E.rankValue(60, 'dynasty'), 'redraft depth is worth less');
});

test('board values: player → tier → auto, tier value at its middle rank', () => {
  const rows = [{ player_name: 'A', tier: 1 }, { player_name: 'B', tier: 1 }, { player_name: 'C', tier: 1 },
                { player_name: 'D', tier: 2 }, { player_name: 'E', tier: 2, value: 1234 }];
  const v = E.rankBoardValues(rows, { format: 'dynasty', tier_values: { 2: 5000 } });
  assert.strictEqual(v.tiers[1].mid, 2);
  assert.strictEqual(v.byName.A.value, E.rankValue(2, 'dynasty'));
  assert.strictEqual(v.byName.A.src, 'auto');
  assert.deepStrictEqual(plain(v.byName.D), { value: 5000, src: 'tier' });
  assert.deepStrictEqual(plain(v.byName.E), { value: 1234, src: 'player' });
});
