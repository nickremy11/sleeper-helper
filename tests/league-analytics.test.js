// WAR, tiers and adjusted points allowed (pages/league-analytics.js) plus the
// worker's file builder (worker/src/nfl-log.js).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const pages = path.join(__dirname, '..', 'pages');
const src = ['shared-core.js', 'shared-utils.js', 'league-analytics.js'].map(f => fs.readFileSync(path.join(pages, f), 'utf8')).join('\n');
const ctx = { console, URLSearchParams, location: { hostname: 'helper.ffhistorian.com' }, window: { addEventListener() {} } };
vm.createContext(ctx);
const E = vm.runInContext(`${src}\n;({ laPhi, laSlots, laWar, laTiers, laDefense, laOtherSlots, laPosTiers, laFill, LA_MATCH, laOppLook, laBaseline })`, ctx);
const plain = v => JSON.parse(JSON.stringify(v));
const worker = import('../worker/src/nfl-log.js');
const near = (a, b, e = 1e-6) => assert.ok(Math.abs(a - b) < e, `${a} vs ${b}`);

const logOf = async games => {
  const { buildFiles } = await worker;
  const by = {};
  for (const [w, pid, pos, team, opp, yd] of games) (by[w] ||= []).push({ pid, name: pid, pos, team, opp, s: { rec_yd: yd } });
  return plain(buildFiles(2026, by));
};
const PT = { rec_yd: 1 };

test('normal curve', () => { near(E.laPhi(0), 0.5, 1e-6); near(E.laPhi(1.96), 0.975, 1e-4); near(E.laPhi(-1), 1 - E.laPhi(1), 1e-9); });

test('slots: offence only, dedicated before flexes, narrowest flex first', () => {
  assert.deepEqual(Object.keys(plain(E.laSlots(['SUPER_FLEX', 'FLEX', 'REC_FLEX', 'WR', 'QB', 'K', 'DL', 'IDP_FLEX', 'BN']))), ['QB', 'WR', 'REC_FLEX', 'FLEX', 'SUPER_FLEX']);
});

test('replacement is the best player left out, and slots average every position in them', () => {
  const l = [['QB', 30], ['WR', 20], ['QB', 18], ['WR', 10], ['QB', 4]].map(([pos, v]) => ({ pos, v }));
  const f = plain(E.laFill(l, { QB: 1, SUPER_FLEX: 1 }, 1));
  assert.equal(f.rep.QB.v, 18); assert.equal(f.rep.WR.v, 10);
  assert.equal(f.avg.QB, 25);   // (QB slot 30 + superflex 20) / 2
  assert.equal(f.avg.WR, 20);   // superflex only
});

test('a position no slot takes is worth nothing', async () => {
  const { log } = await logOf([[1, 'q', 'QB', 'A', 'B', 50], [1, 'w1', 'WR', 'A', 'B', 20], [1, 'w2', 'WR', 'B', 'A', 5]]);
  const r = E.laWar(log, { scoring: PT, rosterPositions: ['WR'], teams: 1 });
  assert.equal(r.players.q.war, 0); assert.equal(r.players.w1.porp, 15);
});

test('week 18 never counts', async () => {
  const { log } = await logOf([[17, 'a', 'WR', 'A', 'B', 20], [18, 'a', 'WR', 'A', 'B', 90]]);
  assert.equal(E.laWar(log, { scoring: PT, rosterPositions: ['WR'], teams: 1 }).players.a.g, 1);
});

test('baseline: 1QB leagues get their own, anything that can start two QBs gets superflex', () => {
  const b = (...p) => E.laBaseline([...p, 'RB', 'WR', 'BN']).label;
  assert.equal(b('QB', 'FLEX'), '1QB'); assert.equal(b('QB', 'SUPER_FLEX'), 'superflex');
  assert.equal(E.laBaseline(['QB']).scoring.bonus_rec_te, undefined); assert.equal(E.laBaseline(['SUPER_FLEX']).scoring.bonus_rec_te, 0.5);
  assert.equal(b('SUPER_FLEX'), 'superflex'); assert.equal(b('QB', 'QB'), 'superflex');
});

test('tiers follow the gaps: 2 elite, 7 good, 12 meh', () => {
  const v = [2.0, 1.9, ...[1.05, 1.03, 1.0, 1.0, 0.98, 0.96, 0.95], ...Array.from({ length: 12 }, (_, i) => 0.3 - i * 0.01)];
  assert.deepEqual(plain(E.laTiers(v)), [[0, 2], [2, 9], [9, 21]]);
  assert.deepEqual(plain(E.laTiers([1, 1, 1])), [[0, 3]]);
  assert.deepEqual(plain(E.laTiers([])), []);
});

test('points allowed compares each offence with its other games', async () => {
  // A scores 10 and 20 elsewhere (avg 15), 6 against D → −9. B scores 30 elsewhere, 33 against D → +3.
  const { defense } = await logOf([[1, 'a', 'WR', 'A', 'X', 10], [2, 'a', 'WR', 'A', 'Y', 20], [3, 'a', 'WR', 'A', 'D', 6],
    [1, 'b', 'WR', 'B', 'X', 30], [2, 'b', 'WR', 'B', 'D', 33]]);
  const d = plain(E.laDefense(defense, PT)).WR.D;
  near(d.adj, -3); near(d.raw, 19.5); assert.equal(d.g, 2); 
  const w = plain(E.laDefense(defense, PT)).WR;   // the ends of the scale are the extremes
  assert.equal(Math.max(...Object.values(w).map(t => t.heat)), 1); assert.equal(Math.min(...Object.values(w).map(t => t.heat)), -1);
});

test('worker: a season with no games yet is empty, a missing week is an error', async () => {
  const { handleNflLog } = await worker;
  const p = { first_name: 'A', last_name: 'B', position: 'WR' };
  const full = Array.from({ length: 250 }, (_, i) => ({ player_id: i, player: p, team: 'KC', opponent: 'LV', stats: { gp: 1, rec: 1 } }));
  const run = async (state, week) => {
    const kv = {}, real = globalThis.fetch;
    const env = { SLEEPER_KV: { get: async () => null, getWithMetadata: async () => ({ value: null }), put: async (k, v, o) => { kv[k] = o; } } };
    globalThis.fetch = async u => Response.json(String(u).includes('/state/') ? state : week(Number(String(u).match(/\/(\d+)\?/)[1])));
    try { const r = await handleNflLog(env, new URL('https://x/api/nfl/log?season=2027')); return { status: r.status, body: await r.text(), kv }; }
    finally { globalThis.fetch = real; }
  };
  const off = await run({ season: '2027', season_type: 'off', week: 0 }, () => []);
  assert.equal(off.status, 200); assert.deepEqual(JSON.parse(off.body).weeks, []); assert.ok(off.kv.nfl_log_v1_2027.expirationTtl);
  const on = { season: '2027', season_type: 'regular', week: 5 };
  assert.deepEqual(JSON.parse((await run(on, () => full)).body).weeks, [1, 2, 3, 4]);
  const hole = await run(on, w => w === 3 ? [] : full);
  assert.equal(hole.status, 502); assert.equal(hole.kv.nfl_log_v1_2027, undefined);
});

test('worker: only finished weeks, players who played, no rates', async () => {
  const { completedWeeks, weekRows } = await worker;
  assert.equal(completedWeeks({ season: '2026', season_type: 'regular', week: 17 }, 2026), 16);
  assert.equal(completedWeeks({ season: '2026', season_type: 'pre', week: 2 }, 2026), 0);
  assert.equal(completedWeeks({ season: '2026', season_type: 'post', week: 2 }, 2026), 18);
  assert.equal(completedWeeks({ season: '2026', season_type: 'regular', week: 3 }, 2024), 18);
  const p = { first_name: 'A', last_name: 'B', position: 'FB' };
  const rows = weekRows([{ player_id: 1, player: p, team: 'KC', opponent: 'LV', stats: { gp: 1, rush_yd: 9, rush_ypa: 3, bonus_rec_rb: 1, bonus_rush_yd_100: 1, pts_ppr: 4, rec: 0 } },
    { player_id: 2, player: p, team: 'KC', opponent: 'LV', stats: { gms_active: 1 } }]);
  assert.deepEqual(rows.map(r => [r.pos, r.s]), [['RB', { rush_yd: 9, bonus_rush_yd_100: 1 }]]);
});

test('opponent colour: none with too few games, a shade by strength after that', async () => {
  const rows = [];
  for (let wk = 1; wk <= 6; wk++) for (const [t, o, base] of [['A', 'D', 30], ['B', 'E', 10], ['C', 'F', 20]]) {
    rows.push([wk * 2 - 1, t, 'WR', t, o, base], [wk * 2, t, 'WR', t, 'Z' + wk, 20]);
  }
  E.LA_MATCH.file = (await logOf(rows)).defense; E.LA_MATCH.by.clear();
  assert.match(E.laOppLook(PT, 'WR', 'vs D').style, /--c-green\) 60%/);
  assert.match(E.laOppLook(PT, 'WR', '@E').style, /--c-red\) 60%/);
  assert.equal(E.laOppLook(PT, 'WR', 'F').style, '');      // exactly average
  assert.equal(E.laOppLook(PT, 'WR', 'Z1').style, '');     // one game
  assert.equal(E.laOppLook(PT, 'K', 'D').style, '');
});

test('IDP slots widen the spread, K and D/ST never count: WAR shrinks, points over replacement stay', async () => {
  const { buildOther } = await worker;
  const { log } = await logOf([[1, 'a', 'WR', 'A', 'B', 30], [1, 'b', 'WR', 'B', 'A', 20], [1, 'c', 'WR', 'C', 'D', 8]]);
  const other = plain(buildOther(2026, { 1: [{ pos: 'DL', s: { idp_tkl: 14 } }, { pos: 'DL', s: { idp_tkl: 4 } }, { pos: 'DL', s: { idp_tkl: 1 } }, { pos: 'K', s: { idp_tkl: 99 } }] })).other;
  const opts = { scoring: { ...PT, idp_tkl: 1 }, rosterPositions: ['WR', 'K', 'DEF', 'DL', 'BN'], teams: 2 };
  const off = E.laWar(log, opts).players.a, on = E.laWar(log, { ...opts, otherSlots: E.laOtherSlots(opts.rosterPositions), other }).players.a;
  assert.equal(on.porp, off.porp);
  near(off.war, E.laPhi(5 / 5) - E.laPhi(-17 / 5)); near(on.war, E.laPhi(5 / 10) - E.laPhi(-17 / 10));   // DL spread: sd(14, 4) = 5
  assert.deepEqual(plain(E.laOtherSlots(['QB', 'FLEX', 'K', 'DEF', 'BN'])), {});
  assert.equal(E.laWar(log, { ...opts, otherSlots: {}, other }).players.a.war, off.war);                 // devy: no slots, no change
});

test('worker: K, D/ST and IDP lines keep what a league scores', async () => {
  const { otherRows } = await worker;
  const row = (position, stats) => ({ player: { position }, stats: { gp: 1, ...stats } });
  assert.deepEqual(otherRows([row('CB', { idp_tkl_solo: 3, idp_tkl_loss: 1, pts_idp: 9, def_snp: 60 }), row('DEF', { pts_allow_0: 1, pts_allow: 0, pts_std: 12, fan_pts_allow_qb: 9 }), row('QB', { pass_yd: 9 })]),
    [{ pos: 'DB', s: { idp_tkl_solo: 3, idp_tkl_loss: 1 } }, { pos: 'DEF', s: { pts_allow_0: 1 } }]);
});

test('tiers skip players with under a quarter of the games', () => {
  const p = (pid, war, g) => ({ pid, pos: 'TE', war, g });
  const res = { weeks: Array(16), pos: { TE: { started: 2 } }, players: { a: p('a', 1, 15), b: p('b', -0.1, 14), c: p('c', 0, 1) } };
  assert.deepEqual(plain(E.laPosTiers(res, 'TE')).flat().map(x => x.pid), ['a', 'b']);
});
