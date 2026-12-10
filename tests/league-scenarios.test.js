// Run with: node --test tests/*.test.js
// The final-week helpers in league-scenarios.js that the League Analyzer's live
// What It Takes panel reads (the scenario search itself is tested in the Record Book).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const pages = path.join(__dirname, '..', 'pages');
const src = ['shared-core.js', 'shared-utils.js', 'league-engine.js', 'league-scenarios.js'].map(f => fs.readFileSync(path.join(pages, f), 'utf8')).join('\n');
const ctx = { console, URLSearchParams, location: { hostname: 'helper.ffhistorian.com' }, window: { addEventListener() {} } };
vm.createContext(ctx);
const E = vm.runInContext(`${src}\n;({ scenStanding, scenLastMaxPf })`, ctx);
const plain = v => JSON.parse(JSON.stringify(v));

const inp = {
  teams: [{ rid: 1, w: 9, pf: 1500 }, { rid: 2, w: 9, pf: 1400 }, { rid: 3, w: 8, pf: 1450 }, { rid: 4, w: 4, pf: 1100, maxPf: 1300 }],
  pairs: [[1, 2], [3, 4]], median: false, playoffTeams: 2,
};

test('scenStanding plays the week out from the scores given', () => {
  const s = E.scenStanding(inp, { 1: 90, 2: 120, 3: 100, 4: 80 });
  assert.deepStrictEqual(plain(s.seeds), [2, 1]);          // 2 at 10 wins; 1 and 3 tie at 9, 1 leads on PF (1590 v 1550)
  assert.strictEqual(s.seedOf[3], undefined);
  assert.strictEqual(s.lastMaxPf, 4);
});

test('a tied game is half a win each; median adds the top half', () => {
  const s = E.scenStanding({ ...inp, median: true }, { 1: 100, 2: 100, 3: 50, 4: 60 });
  assert.strictEqual(s.wins[1], 10.5);                       // half the game + the median
  assert.strictEqual(s.wins[2], 10.5);
  assert.strictEqual(s.wins[4], 5);                          // beat 3, below the median
});

test('scenLastMaxPf words points for when asked', () => {
  const g = E.scenLastMaxPf([{ rid: 1, maxPf: 1000 }, { rid: 2, maxPf: 990 }], 1, r => 'T' + r, 'Last in points for', 'score');
  assert.strictEqual(g.label, 'Last in points for');
  assert.match(g.lines[0], /T2's score tops T1's by 10\.0\+/);
});
