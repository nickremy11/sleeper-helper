// Run with: node --test tests/*.test.js
const test = require('node:test');
const assert = require('node:assert');
const { mnmBuild, mnmProjMargin } = require('../pages/miracle.js');

// Monday 2026-12-21, 8:15 PM ET; the game hasn't started.
const games = [{ home: 'DAL', away: 'PHI', kickoff: '2026-12-22T01:15:00Z', state: 'pre' }];
const players = { '1': { position: 'WR', team: 'DAL' }, '2': { position: 'WR', team: 'PHI' } };
const proj = { '1': { rec: 6, rec_yd: 80 }, '2': { rec: 4, rec_yd: 50 } };
const ppr = { rec: 1, rec_yd: 0.1, rec_td: 6 };
const side = (total, starters) => ({ total, starters, pts: {} });

test('projected margin = margin now + Monday players at projection', () => {
  const ctx = mnmBuild({
    games, players, proj, stats: {}, now: Date.parse('2026-12-21T20:00:00Z'),
    matchups: [{ id: 'a', name: 'A', value: 10, scoring: ppr, my: side(100, ['1']), opp: side(95, ['2']) }],
  });
  assert.strictEqual(ctx.live.length, 1);
  // 5 up, then 14 for mine vs 9 for theirs → +10
  assert.ok(Math.abs(mnmProjMargin(ctx, ctx.live[0]) - 10) < 1e-9);
});

test('a matchup left out of mnmBuild is gone from live and the $ at stake', () => {
  const m = [
    { id: 'a', name: 'A', value: 10, scoring: ppr, my: side(100, ['1']), opp: side(95, ['2']) },
    { id: 'b', name: 'B', value: 40, scoring: ppr, my: side(150, ['1']), opp: side(60, []) },
  ];
  const ctx = mnmBuild({ games, players, proj, stats: {}, now: Date.parse('2026-12-21T20:00:00Z'), matchups: m.filter(x => x.id !== 'b') });
  assert.deepStrictEqual(ctx.live.map(r => r.id), ['a']);
  assert.strictEqual(ctx.unit, '$');
});
