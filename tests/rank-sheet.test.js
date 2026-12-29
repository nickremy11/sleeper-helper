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
const E = vm.runInContext(`${src}\n;({ rankSheetParse, rankSheetSplitName, rankValue, rankBoardValues, rookiePickSlots, rookieSlotLabel, rookieClass })`, ctx);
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

// ── Rookie boards ──
const pk = (name, value) => ({ player: { name, position: 'PICK' }, value });
const BANDS = [pk('2027 1st (Early)', 5000), pk('2027 1st (Mid)', 3000), pk('2027 1st', 2900), pk('2027 1st (Late)', 2000),
               pk('2027 2nd (Early)', 1800), pk('2027 2nd (Mid)', 1500), pk('2027 2nd (Late)', 1200), pk('2028 1st', 2300)];

test('rookie pick slots: early / mid / late until picks are priced one by one', () => {
  const b = E.rookiePickSlots(BANDS);
  assert.strictEqual(b.year, 2027);
  assert.strictEqual(b.src, 'bands');
  assert.strictEqual(b.slots.length, 24);
  assert.deepStrictEqual(plain([0, 3, 4, 7, 8, 11, 12].map(i => b.slots[i])), [5000, 5000, 3000, 3000, 2000, 2000, 1800]);
  const x = E.rookiePickSlots([...BANDS, pk('2027 Pick 1.01', 7000), pk('2027 Pick 1.10', 2100)]);
  assert.strictEqual(x.src, 'picks');
  assert.deepStrictEqual(plain([0, 1, 9].map(i => x.slots[i])), [7000, 5000, 2100]);
  assert.strictEqual(E.rookiePickSlots([]), null);
  assert.deepStrictEqual([1, 6, 12, 13].map(n => E.rookieSlotLabel(n)), ['1.01', '1.06', '1.12', '2.01']);
});

test('rookie board: a tier covering 1.03–1.06 is worth the average of those picks', () => {
  const picks = [6000, 5000, 4000, 3600, 3200, 2800];
  const rookiePicks = E.rookiePickSlots(picks.map((v, i) => pk(`2027 Pick 1.0${i + 1}`, v)));
  const rows = ['A', 'B', 'C', 'D', 'E', 'F'].map((n, i) => ({ player_name: n, tier: i < 2 ? 1 : 2 }));
  const v = E.rankBoardValues(rows, { format: 'rookie' }, { rookiePicks });
  assert.strictEqual(v.format, 'rookie');
  assert.strictEqual(v.tiers[1].value, 5500);
  assert.strictEqual(v.tiers[2].value, 3400);
  assert.deepStrictEqual(plain([v.tiers[2].from, v.tiers[2].to]), [3, 6]);
  assert.strictEqual(v.byName.F.value, 3400);
  // No pick prices: no made-up value, but a typed one still counts.
  const none = E.rankBoardValues(rows, { format: 'rookie', tier_values: { 1: 9000 } });
  assert.strictEqual(none.byName.C.value, null);
  assert.strictEqual(none.byName.A.value, 9000);
});

test('rookie class: the pick year when listed, else the newest class; undrafted dated by experience', () => {
  const pl = (name, value, yoe, year) => ({ player: { name, position: 'WR', maybeYoe: yoe, maybeDraftInfo: year ? { year } : null }, value });
  const c26 = [1, 2, 3, 4, 5].map(i => pl('R' + i, i * 100, 0, 2026)), c25 = [1, 2, 3, 4, 5, 6].map(i => pl('S' + i, i * 200, 1, 2025));
  const now = E.rookieClass([...c25, ...c26, pl('Undrafted', 950, 0, null)], 2027);
  assert.strictEqual(now.year, 2026);
  assert.strictEqual(now.items[0].player.name, 'Undrafted');
  assert.strictEqual(now.items.length, 6);
  const c27 = [1, 2, 3, 4, 5].map(i => pl('T' + i, i * 300, null, null));
  assert.strictEqual(E.rookieClass([...c25, ...c26, ...c27], 2027).year, 2027);
});
