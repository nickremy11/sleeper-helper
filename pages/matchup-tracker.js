// ── Live Matchups engine (scoreboard.html) ────────────────────────────────────
// Pure functions, no DOM. Each starter's final = what he has now + his projection
// scaled to the part of his game still to play; each side is a normal around the
// sum of those; a matchup's win % is the margin's normal CDF. A closed form on
// purpose: this reruns for ~70 leagues on every Refresh, and the question is "how
// is my week tracking", not a stat line — that's what /miracle.js's joint sim is for.
// Players are treated as independent, so a stack's swing is a little understated.
(function (root) {
'use strict';

// Weekly stdev as a share of projection. QB…DB match index.html's LS_POS_CV, so a
// player is as volatile here as in the playoff-odds sim.
const LM_POS_CV = { QB: 0.43, RB: 0.50, WR: 0.52, TE: 0.58, DL: 0.55, LB: 0.55, DB: 0.55, K: 0.55, DEF: 0.80 };
const LM_SD_FLOOR = 2;  // a 3-point flex play can still go off; pure CV says he can't

const LM_POS_NORM = { DE: 'DL', DT: 'DL', NT: 'DL', ILB: 'LB', OLB: 'LB', MLB: 'LB', CB: 'DB', S: 'DB', SS: 'DB', FS: 'DB', SAF: 'DB', DST: 'DEF' };
// Every position a line can fill (a DL/LB fits a DL slot); old lines carry only pos.
const lmFits = (l, elig) => (l.poss || [l.pos]).some(x => elig.includes(x));
const lmPos = p => { const u = String(p || '').toUpperCase(); return LM_POS_NORM[u] || u; };

// Toss-up = 35% to 65% to win, by the whole percent shown on the row.
const LM_TOSS_BAND = 15;
// A lock takes BOTH: the margin is 2+ stdevs of the whole matchup, and no single
// player's 3-stdev game erases it — "multiple stdevs from multiple players". The
// second test is what stops one remaining player, 2 stdevs short, reading as a lock.
const LM_LOCK_Z = 2;
const LM_LOCK_SOLO = 3;

const LM_TIERS = [
  { key: 'lock', label: 'Mortal Locks' },
  { key: 'good', label: 'Looking Good' },
  { key: 'toss', label: 'Toss-Ups' },
  { key: 'bad',  label: 'Looking Bad' },
  { key: 'dead', label: 'Lost Causes' },
];

// Abramowitz & Stegun 26.2.17.
function lmPhi(z) {
  const a = Math.abs(z), t = 1 / (1 + 0.2316419 * a);
  const d = Math.exp(-a * a / 2) / Math.sqrt(2 * Math.PI);
  const q = d * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return z >= 0 ? 1 - q : q;
}

// One starter. `f` is the fraction of his game left (mnmRemainingFrac); `live` is
// whether that game is being played right now (falls back to 0 < f < 1). An `out`
// player projects nothing more at any point — not playing is not playing, and a
// projection lags a scratch — but points he has already scored are his.
function lmLine({ pid, name, pts, proj, pos, poss, f, out, live }) {
  const P = lmPos(pos);
  const now = pts || 0;
  const expected = out ? 0 : (proj || 0);
  // A D/ST's score carries its points-allowed bucket, so it opens the game at a
  // shutout's bonus and gives it back. Adding its projection on top would double
  // count that, so it drifts from where it is toward its projection instead.
  // An Out D/ST isn't a thing, so `out` never reaches that branch in practice.
  const rest = P === 'DEF' && !out ? f * (expected - now) : f * expected;
  const sd = expected > 0 ? Math.max((LM_POS_CV[P] ?? 0.50) * expected, LM_SD_FLOOR) * Math.sqrt(f) : 0;
  const isLive = live ?? (f > 0 && f < 1);
  return {
    pid, name, pos: P, poss: [...new Set([P, ...(poss || []).map(lmPos)])], pts: now, rest, sd, f, expFinal: now + rest, out: !!out,
    expected,                               // his full-game projection (0 when Out)
    live: !out && f > 0 && isLive,          // on the field now
    toGo: !out && f > 0 && !isLive,         // game still to kick off
    left: !out && f > 0 && expected > 0,
  };
}

// The best lineup a manager could still set, by projected final. Locked players
// (game kicked off) stay in their slot; every other slot is re-filled from the
// unlocked starters + bench, narrowest slot first, which is exact because slot
// eligibilities nest (QB ⊂ SF, RB ⊂ W/R ⊂ FLEX ⊂ SF). `slots` = [{elig, cur}],
// `bench` = lines; each line carries `locked`. → one line (or null) per slot.
function lmFillOptimal(slots, bench) {
  const out = slots.map(s => (s.cur && s.cur.locked ? s.cur : null));
  // A bench player only competes if he projects for something — filling an empty
  // slot with a bye-week 0 changes nothing and reads as a move. The sort is stable
  // and starters go in first, so a tie keeps the man already in the lineup.
  const pool = [...slots.map(s => s.cur).filter(l => l && !l.locked), ...bench.filter(l => l && !l.locked && l.expFinal > 0)]
    .sort((a, b) => b.expFinal - a.expFinal);
  const open = slots.map((s, i) => i).filter(i => !out[i])
    .sort((a, b) => slots[a].elig.length - slots[b].elig.length || a - b);
  for (const i of open) {
    const k = pool.findIndex(l => lmFits(l, slots[i].elig));
    if (k >= 0) out[i] = pool.splice(k, 1)[0];
  }
  // A DL/LB player breaks the nesting the narrowest-first fill relies on.
  const fix = root.lineupImprove || (typeof lineupImprove === 'function' ? lineupImprove : null);
  if (fix) {
    const free = new Set(open);
    fix(out, pool, (l, i) => lmFits(l, slots[i].elig), l => l.expFinal, i => free.has(i));
  }
  return out;
}

// Best ball scores an optimal lineup re-picked after the fact, so the projection
// has to pick one too rather than sum `starters`. Greedy is exact here: dedicated
// slots first, then flexes narrowest-first, and those eligibilities nest.
function lmBestLineup(lines, rosterPositions) {
  const slots = (rosterPositions || []).map(lmPos).filter(s => !['BN', 'IR', 'TAXI'].includes(s));
  const dedicated = slots.filter(s => !SLOT_ELIG[s]);
  const flexes = slots.filter(s => SLOT_ELIG[s]).sort((a, b) => FLEX_ORDER.indexOf(a) - FLEX_ORDER.indexOf(b));
  const pool = [...lines].sort((a, b) => b.expFinal - a.expFinal);
  const order = [...dedicated, ...flexes];
  const eligOf = slot => SLOT_ELIG[slot] || [slot];
  const out = order.map(slot => {
    const i = pool.findIndex(l => lmFits(l, eligOf(slot)));
    return i >= 0 ? pool.splice(i, 1)[0] : null;
  });
  const fix = root.lineupImprove || (typeof lineupImprove === 'function' ? lineupImprove : null);
  if (fix) fix(out, pool, (l, k) => lmFits(l, eligOf(order[k])), l => l.expFinal);
  return out.filter(Boolean);
}

// `now` is the platform's own team score. `lines` may carry extra display fields
// (slot, team, inj) — they ride along untouched. A lineup's final builds on it so a player
// we couldn't price still counts; best ball sums its re-picked lineup instead.
function lmProjectSide({ lines, now, bestBall, rosterPositions }) {
  const counted = bestBall ? lmBestLineup(lines, rosterPositions) : lines;
  const base = bestBall ? counted.reduce((s, l) => s + l.pts, 0) : (now || 0);
  return {
    now: now || 0,
    proj: base + counted.reduce((s, l) => s + l.rest, 0),
    sd: Math.sqrt(counted.reduce((s, l) => s + l.sd * l.sd, 0)),
    maxSd: counted.reduce((m, l) => Math.max(m, l.sd), 0),
    left: counted.filter(l => l.left).length,
    live: counted.filter(l => l.live).length,   // playing right now (Out players never count)
    toGo: counted.filter(l => l.toGo).length,   // still to kick off
    done: lines.every(l => l.f <= 0),
    lines,      // every priced line, for the click-in lineup view
    counted,    // the lines the score is built from — all of them, or best ball's re-picked lineup
  };
}

function lmTier(mu, sd, maxSd, p) {
  if (sd <= 0) return mu > 0 ? 'lock' : mu < 0 ? 'dead' : 'toss';
  if (Math.abs(Math.round(p * 100) - 50) <= LM_TOSS_BAND) return 'toss';
  const safe = Math.abs(mu) >= LM_LOCK_Z * sd && Math.abs(mu) >= LM_LOCK_SOLO * maxSd;
  if (mu > 0) return safe ? 'lock' : 'good';
  return safe ? 'dead' : 'bad';
}

function lmEvaluate(my, opp) {
  const mu = my.proj - opp.proj;
  const sd = Math.sqrt(my.sd * my.sd + opp.sd * opp.sd);
  const p = sd > 0 ? lmPhi(mu / sd) : (mu > 0 ? 1 : mu < 0 ? 0 : 0.5);
  return { mu, sd, p, tier: lmTier(mu, sd, Math.max(my.maxSd, opp.maxSd), p), final: my.done && opp.done };
}


// P(I finish in the league's top half this week), which is what a median game pays.
// Sampled, unlike H2H: the rank of one team in a field has no tidy closed form. The
// seed is fixed so a Refresh with unchanged scores doesn't reshuffle the number.
function lmMedianOdds(teams, myIdx, sims = 2000) {
  const n = teams.length, top = Math.floor(n / 2);
  if (!top || !teams[myIdx]) return null;
  const r = mnmRng(0x4c4d);
  const z = () => { let u = 0; while (!u) u = r(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * r()); };
  let wins = 0;
  const draw = new Array(n);
  for (let s = 0; s < sims; s++) {
    for (let i = 0; i < n; i++) draw[i] = teams[i].proj + (teams[i].sd > 0 ? teams[i].sd * z() : 0);
    let above = 0;
    for (let i = 0; i < n; i++) if (i !== myIdx && draw[i] > draw[myIdx]) above++;
    if (above < top) wins++;
  }
  return wins / sims;
}

// Headline numbers for whichever rows the filters left in. A median game is its own
// W/L, so it stays out of the H2H record — exactly how the page reports the two.
function lmSummary(rows) {
  const s = { w: 0, l: 0, t: 0, exp: 0, medW: 0, medL: 0, medN: 0, medExp: 0, upW: 0, upL: 0, upT: 0, started: false, tiers: {} };
  for (const t of LM_TIERS) s.tiers[t.key] = 0;
  for (const r of rows) {
    s.tiers[r.tier]++;
    s.exp += r.p;
    if (r.mu > 0) s.w++; else if (r.mu < 0) s.l++; else s.t++;
    const gap = r.my.now - r.opp.now;
    if (gap > 0) s.upW++; else if (gap < 0) s.upL++; else s.upT++;
    if (r.my.now !== 0 || r.opp.now !== 0) s.started = true;
    if (r.medianP != null) {
      s.medN++;
      s.medExp += r.medianP;
      if (r.medianP >= 0.5) s.medW++; else s.medL++;
    }
  }
  return s;
}

// Root For Me's score per player: of the $ riding on him across CONTENDING
// leagues, the share that's on my side (0 = root hard against, 100 = root hard
// for). With no $ set anywhere it's 100 if I start him somewhere, else 0.
// ONE definition: Root For Me's game cards and the Scoreboard's lineups both
// read it. `results` are fetchLeagueMatchup() rows; best ball counts the whole
// roster, as it scores whoever comes out best. A playoff bye (`r.bye`) or
// a game outside the title chase (`r.out`) counts for nothing.
// → {pid: {score, mine, theirs}} (counts of matchups on each side).
function lmRootScores(results, prefs) {
  const acc = {};
  for (const r of results || []) {
    if (r.bye || r.out) continue;
    const pref = prefs?.[r.league?.league_id];
    if (!pref?.contender) continue;
    const value = +pref.value || 0;
    const bb = r.league?.settings?.best_ball === 1;
    const add = (m, mine) => {
      for (const pid of ((bb ? m?.players : m?.starters) || [])) {
        if (!pid || pid === '0') continue;
        const a = acc[pid] || (acc[pid] = { mineV: 0, theirsV: 0, mine: 0, theirs: 0 });
        if (mine) { a.mine++; a.mineV += value; } else { a.theirs++; a.theirsV += value; }
      }
    };
    add(r.myMatchup, true);
    add(r.oppMatchup, false);
  }
  const out = {};
  for (const [pid, a] of Object.entries(acc)) {
    const total = a.mineV + a.theirsV;
    out[pid] = { score: total ? Math.round(a.mineV / total * 100) : (a.mine ? 100 : 0), mine: a.mine, theirs: a.theirs };
  }
  return out;
}

// ── Adjusted root score (Sunday night on) ─────────────────────────────────────
// Late in the week most matchups are over, or beyond any one player. The adjusted
// score is the same share as lmRootScores, but each matchup weighs $ × SWING: how far
// my win % moves between him beating his median and falling short of it. A matchup he
// can't flip inside his realistic range counts for nothing (struck through on the page).
//
// The range is the user's: at worst he LOSES a few points from here (-2.5 RB/WR/TE, -5
// QB), at best he finishes on 3x his projection (scaled to the game he has left).
const LM_ADJ_DOWN = { QB: 5, RB: 2.5, WR: 2.5, TE: 2.5, K: 2, DL: 1, LB: 1, DB: 1 };
const LM_ADJ_UP = 3;
// With others still to play nothing is certain, so "can flip it" = worst to best moves
// my win % by at least this much. Kept low (1 point): $ x swing already makes a small
// one count for little, and a higher bar split teammates in the same matchup.
// When he's the last one left it's simply yes or no.
const LM_ADJ_MIN = 0.01;

// How far he can move from here, as [worst, best] rest-of-game points.
function lmAdjRange(l) {
  // A D/ST opens on a shutout's bonus and gives it back: down to about -5 on the night.
  const down = l.pos === 'DEF' ? Math.min(14, Math.max(0, l.pts + 5)) : (LM_ADJ_DOWN[l.pos] ?? 2.5);
  return [-down, LM_ADJ_UP * l.expected * l.f];
}

// One player's swing in one matchup. `side` is the lmProjectSide() he plays on, `other`
// the one he plays against; `best` = {rosterPositions} in best ball. The result is
// about his own side's win %, which moves mine by the same amount either way.
// → {swing, live}
function lmSwing(side, other, line, best) {
  if (!line || line.f <= 0 || !(line.sd > 0)) return { swing: 0, live: false };
  // Margin at his final x, and the spread of everyone else still playing.
  let marginAt, sdRest;
  if (best) {
    // A re-picked lineup is worth max(without him, with him in it), so two picks say it all.
    const sum = ls => ls.reduce((s, l) => s + l.expFinal, 0);
    const vr = ls => ls.reduce((s, l) => s + (l === line ? 0 : l.sd * l.sd), 0);
    const others = side.lines.filter(l => l !== line);
    const without = lmBestLineup(others, best.rosterPositions);
    const forced = { ...line, expFinal: 1e6 };
    const withHim = lmBestLineup([...others, forced], best.rosterPositions);
    const t0 = sum(without);
    const inIt = withHim.includes(forced);
    const rest = withHim.filter(l => l !== forced), t1 = sum(rest);
    marginAt = x => Math.max(t0, inIt ? t1 + x : -Infinity) - other.proj;
    sdRest = x => Math.sqrt(vr(inIt && t1 + x > t0 ? rest : without) + other.sd * other.sd);
  } else {
    const base = side.proj - other.proj - line.expFinal;
    const sd = Math.sqrt(Math.max(0, side.sd * side.sd - line.sd * line.sd) + other.sd * other.sd);
    marginAt = x => base + x;
    sdRest = () => (sd < 1e-6 ? 0 : sd);
  }
  const winAt = x => {
    const m = marginAt(x), sd = sdRest(x);
    return sd > 0 ? lmPhi(m / sd) : (m > 1e-9 ? 1 : m < -1e-9 ? 0 : 0.5);
  };
  const [lo, hi] = lmAdjRange(line);
  if (winAt(line.pts + hi) - winAt(line.pts + lo) < LM_ADJ_MIN) return { swing: 0, live: false };
  let up = 0, down = 0, w = 0;
  for (let z = 0.025; z < 4; z += 0.05) {
    const pdf = Math.exp(-z * z / 2);
    const at = k => winAt(line.pts + Math.max(lo, Math.min(hi, line.rest + k * line.sd)));
    up += pdf * at(z); down += pdf * at(-z); w += pdf;
  }
  // Possible but a real long shot still counts for a sliver, so it can break a tie.
  return { swing: Math.max(0.001, (up - down) / w), live: true };
}

// `sidesOf(r)` → {my, opp} as lmProjectSide() returns them (opp null = no opponent).
// Only players with game left are returned; anyone finished keeps his full-week score.
// → {pid: {score, mine, theirs, adj: true, leagues: {lgId: {my?: {swing, live}, opp?: …}}}}
//   score null = no matchup left that he can change.
function lmAdjustedRoots(results, prefs, sidesOf) {
  const acc = {};
  for (const r of results || []) {
    if (r.bye || r.out) continue;
    const lgId = r.league?.league_id, pref = prefs?.[lgId];
    if (!pref?.contender) continue;
    const { my, opp } = sidesOf(r) || {};
    const best = r.league?.settings?.best_ball === 1 ? { rosterPositions: r.league.roster_positions } : null;
    const add = (side, other, key) => {
      for (const l of side?.lines || []) {
        if (!l.pid || l.f <= 0) continue;
        const a = acc[l.pid] || (acc[l.pid] = { mineV: 0, theirsV: 0, mineS: 0, theirsS: 0, mine: 0, theirs: 0, leagues: {} });
        const s = other ? lmSwing(side, other, l, best) : { swing: 0, live: false };
        (a.leagues[lgId] || (a.leagues[lgId] = {}))[key] = s;
        if (!s.live) continue;
        const v = (+pref.value || 0) * s.swing;
        if (key === 'my') { a.mine++; a.mineV += v; a.mineS += s.swing; } else { a.theirs++; a.theirsV += v; a.theirsS += s.swing; }
      }
    };
    add(my, opp, 'my');
    add(opp, my, 'opp');
  }
  const out = {};
  for (const [pid, a] of Object.entries(acc)) {
    // No $ on any matchup still live → swing alone decides.
    const [m, t] = a.mineV + a.theirsV > 0 ? [a.mineV, a.theirsV] : [a.mineS, a.theirsS];
    out[pid] = { score: m + t > 0 ? Math.round(m / (m + t) * 100) : null, mine: a.mine, theirs: a.theirs, adj: true, leagues: a.leagues };
  }
  return out;
}

// True once every game still to finish is Sunday night's or later (7pm Eastern on).
// `fracOf(game)` = share of the game left.
function lmLateWeek(games, fracOf) {
  const left = (games || []).filter(g => fracOf(g) > 0);
  return left.length > 0 && left.every(g => {
    const k = new Date(g.kickoff);
    if (isNaN(k)) return false;
    const [day, hour] = ['weekday', 'hour'].map(t => new Intl.DateTimeFormat('en-US',
      { timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', hourCycle: 'h23' }).formatToParts(k).find(x => x.type === t).value);
    return day === 'Mon' || day === 'Tue' || (day === 'Sun' && +hour >= 19);
  });
}

const api = { LM_TIERS, lmPhi, lmLine, lmFillOptimal, lmBestLineup, lmProjectSide, lmTier, lmEvaluate, lmMedianOdds, lmSummary, lmRootScores, lmSwing, lmAdjustedRoots, lmLateWeek };
Object.assign(root, api);
if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
