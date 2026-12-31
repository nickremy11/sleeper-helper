// Weekly NFL stat lines for the League Analyzer's Analytics view and the
// matchup colours in Lineups / the Scoreboard. Three files per season, all built
// from Sleeper's weekly stats and all free of any league's scoring:
//
//   GET /api/nfl/log?season=      every QB/RB/WR/TE's stat line, one row a game
//   GET /api/nfl/defense?season=  the same lines summed per offence + position,
//                                 one row a game: what each defence gave up
//   GET /api/nfl/other?season=    K, team D/ST and IDP lines, [pos, week, …stats].
//                                 Only read for leagues that start them
//
// Fantasy scoring is a dot product over these stats, so one file prices every
// league in the browser. A finished season never changes and is built once; the
// current one is rebuilt daily (stat corrections) and when a week completes.
import { jsonBody, CORS, cacheFor } from './http.js';

const STATS = 'https://api.sleeper.com/stats/nfl';
const STATE = 'https://api.sleeper.app/v1/state/nfl';
export const NFL_LOG_FIRST = 2023;
const LAST_WEEK = 18;
const POS = { QB: 'QB', RB: 'RB', FB: 'RB', WR: 'WR', TE: 'TE' };
const PAST_BROWSER = 60 * 60 * 24 * 30;
const LIVE_BROWSER = 60 * 15;

// Rates, ranks, snap counts and Sleeper's own totals: nothing a league scores.
// bonus_rec_{pos} is only receptions again; the reader prices it off `rec`.
const DROP = /^(pos_rank|rank_|pts_|tm_|gms|idp_|anytime|first_td|cmp_pct|penalty)|_(snp|ypa|ypc|ypr|ypt|lng|rtg|yar|yac|btkl)$|_rz_|_air_yd$|_tkl_loss|^(gs|gp|bonus_rec_(qb|rb|wr|te))$/;

const OTHER_POS = { K: 'K', DEF: 'DEF', DL: 'DL', DE: 'DL', DT: 'DL', NT: 'DL', LB: 'LB', ILB: 'LB', OLB: 'LB', MLB: 'LB', DB: 'DB', CB: 'DB', S: 'DB', SS: 'DB', FS: 'DB' };
// As above, but idp_* and pts_allow_* are exactly what these positions score.
const OTHER_DROP = /^(pos_rank|rank_|pts_(std|ppr|half_ppr|idp)$|tm_|gms|fan_pts|anytime|first_td|penalty|h1_|q1_)|_(snp|lng|ypa|pct)$|^(gs|gp)$/;

// The weeks of `season` that are completely played. Sleeper's `week` moves on
// once the prior week has finished; a half-played week would make replacement
// level meaningless, so it never counts.
export function completedWeeks(state, season) {
  const cur = Number(state.season);
  if (season < cur) return LAST_WEEK;
  if (season > cur || state.season_type === 'pre') return 0;
  if (state.season_type !== 'regular') return LAST_WEEK;
  return Math.max(0, Math.min(LAST_WEEK, (Number(state.week) || 1) - 1));
}

// One Sleeper week → [{pid, name, pos, team, opp, s}], players who played only.
export function weekRows(raw) {
  const out = [];
  for (const x of raw || []) {
    const pos = POS[x.player?.position];
    if (!pos || !x.stats?.gp || !x.team || !x.opponent) continue;
    const s = {};
    for (const [k, v] of Object.entries(x.stats)) if (typeof v === 'number' && v && !DROP.test(k)) s[k] = v;
    out.push({ pid: String(x.player_id), name: `${x.player.first_name || ''} ${x.player.last_name || ''}`.trim(), pos, team: x.team, opp: x.opponent, s });
  }
  return out;
}

export function otherRows(raw) {
  const out = [];
  for (const x of raw || []) {
    const pos = OTHER_POS[x.player?.position];
    if (!pos || !x.stats?.gp) continue;
    const s = {};
    for (const [k, v] of Object.entries(x.stats)) if (typeof v === 'number' && v && !OTHER_DROP.test(k)) s[k] = v;
    out.push({ pos, s });
  }
  return out;
}

// Stats as flat [keyIndex, value, …] pairs, sharing one key list per file.
function packer() {
  const keys = [], at = {};
  const pack = s => Object.entries(s).flatMap(([k, v]) => {
    if (at[k] === undefined) { at[k] = keys.length; keys.push(k); }
    return [at[k], Math.round(v * 100) / 100];
  });
  return { keys, pack };
}
const weeksOf = byWeek => Object.keys(byWeek).map(Number).sort((a, b) => a - b);

export function buildOther(season, byWeek) {
  const { keys, pack } = packer(), weeks = weeksOf(byWeek);
  return { other: { season, weeks, keys, rows: weeks.flatMap(w => byWeek[w].map(r => [r.pos, w, ...pack(r.s)])) } };
}

// {week: rows} → the two files.
export function buildFiles(season, byWeek) {
  const { keys, pack } = packer(), weeks = weeksOf(byWeek);
  const players = {}, rows = [], groups = new Map();
  for (const w of weeks) for (const r of byWeek[w]) {
    players[r.pid] = [r.name, r.pos];
    rows.push([r.pid, w, r.team, r.opp, ...pack(r.s)]);
    const id = `${w}|${r.team}|${r.opp}|${r.pos}`;
    const g = groups.get(id) || groups.set(id, {}).get(id);
    for (const [k, v] of Object.entries(r.s)) g[k] = (g[k] || 0) + v;
  }
  const drows = [...groups].map(([id, s]) => { const [w, t, o, p] = id.split('|'); return [p, +w, t, o, ...pack(s)]; });
  return { log: { season, weeks, keys, players, rows }, defense: { season, weeks, keys, rows: drows } };
}

async function getJson(url) {
  const r = await fetch(url, { headers: { 'User-Agent': 'sleeper-helper/1.0' } });
  if (!r.ok) throw new Error(`Sleeper stats answered ${r.status}`);
  return r.json();
}

// The two pulls: which positions to ask for, how to read a week, what to store.
const SKILL = { positions: ['QB', 'RB', 'WR', 'TE'], read: weekRows, files: buildFiles };
const OTHER = { positions: ['K', 'DEF', 'DL', 'LB', 'DB'], read: otherRows, files: buildOther };

async function build(env, season, through, set) {
  let byWeek = {}, empty = false;
  const queue = Array.from({ length: through }, (_, i) => i + 1);
  const pos = set.positions.map(p => `position[]=${p}`).join('&');
  // Three at a time: each week is ~700 KB of JSON and is trimmed as it lands.
  await Promise.all([0, 1, 2].map(async () => {
    for (let w; (w = queue.shift());) {
      const rows = set.read(await getJson(`${STATS}/${season}/${w}?season_type=regular&${pos}`));
      // In the offseason Sleeper can already be on a season with no games yet.
      if (w === 1 && !rows.length) empty = true;
      if (empty) { queue.length = 0; return; }
      // A short week is a bad read, not a quiet one: fail rather than store a hole.
      if (rows.length < 200) { if (w > 1 && !rows.length && !byWeek[1]) continue; throw new Error(`Week ${w} of ${season} came back with ${rows.length} players`); }
      byWeek[w] = rows;
    }
  }));
  if (empty) byWeek = {};
  else if (Object.keys(byWeek).length !== through) throw new Error(`${season} came back with weeks missing`);
  const files = set.files(season, byWeek);
  const opts = { metadata: { through }, ...(empty ? { expirationTtl: 21600 } : {}) };
  const out = Object.fromEntries(Object.entries(files).map(([k, v]) => [k, JSON.stringify(v)]));
  await Promise.all(Object.entries(out).map(([k, v]) => env.SLEEPER_KV.put(`nfl_${k}_v1_${season}`, v, opts)));
  return out;
}

export async function rebuildNflLog(env) {
  const state = await getJson(STATE), season = Number(state.season);
  const through = completedWeeks(state, season);
  if (through) {
    await build(env, season, through, SKILL);
    await build(env, season, through, OTHER);
  }
  return { season, through };
}

export async function handleNflLog(env, url) {
  const kind = url.pathname.replace('/api/nfl/', '');
  if (!['log', 'defense', 'other'].includes(kind)) return new Response('Not found', { status: 404, headers: CORS });
  const season = Number(url.searchParams.get('season'));
  try {
    let state = await env.SLEEPER_KV.get('nfl_log_state', 'json');
    if (!state) {
      state = await getJson(STATE);
      await env.SLEEPER_KV.put('nfl_log_state', JSON.stringify(state), { expirationTtl: 900 });
    }
    if (!Number.isInteger(season) || season < NFL_LOG_FIRST || season > Number(state.season)) {
      return new Response('Unknown season', { status: 400, headers: CORS });
    }
    const through = completedWeeks(state, season);
    const cache = cacheFor(season < Number(state.season) ? PAST_BROWSER : LIVE_BROWSER);
    if (!through) return jsonBody(JSON.stringify({ season, weeks: [], keys: [], players: {}, rows: [] }), cache);
    const hit = await env.SLEEPER_KV.getWithMetadata(`nfl_${kind}_v1_${season}`, 'text');
    if (hit.value && hit.metadata?.through >= through) return jsonBody(hit.value, { 'X-Cache': 'HIT', ...cache });
    try {
      return jsonBody((await build(env, season, through, kind === 'other' ? OTHER : SKILL))[kind], { 'X-Cache': 'MISS', ...cache });
    } catch (e) {
      // Last week's numbers beat none while Sleeper is unwell.
      if (hit.value) return jsonBody(hit.value, { 'X-Cache': 'STALE' });
      throw e;
    }
  } catch (e) {
    return new Response(e?.message || 'Upstream error', { status: 502, headers: CORS });
  }
}
