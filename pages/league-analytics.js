// League analytics: WAR, position tiers and adjusted points allowed. Pure, no
// DOM. Needs SLOT_ELIG / FLEX_ORDER (shared-utils.js). Data: worker nfl-log.js.
//
// WAR, week by week:
//   1. Fill every team's offensive slots with that week's top scorers, dedicated
//      slots first, then flexes narrowest first.
//   2. Replacement = the best player at the position left out.
//   3. A slot's average and spread cover everyone who filled it, whatever their
//      position. A player is measured against the slots he can fill, weighted by
//      how many the league has.
//   4. spread = Σ slots × that slot's standard deviation, over EVERY starting slot:
//      K, D/ST and IDP make a matchup swing too, so they make each point worth less
//      WAR += Φ((pts − avg) / spread) − Φ((replacement − avg) / spread)
// This reproduces Dynasty Daddy's WAR to about 0.01 in three offence-only leagues
// and to 0.05-0.08 in two with K + D/ST, where its K and D/ST points don't match
// the ones Sleeper awards (ours do). Dec 2026.

const LA_POS = ['QB', 'RB', 'WR', 'TE'];
const LA_LAST_WEEK = 17;          // fantasy seasons end here; week 18 is rest week
const LA_FIRST_SEASON = 2023;
const LA_MIN_GAMES = 4;           // games before a defence gets a colour

// The yardsticks a league is compared with (the user's definitions): one for
// leagues that can start two QBs, one for 1QB leagues. Same teams and scoring.
const LA_BASE_SCORING = { pass_yd: 0.04, pass_td: 6, pass_int: -3, rush_yd: 0.1, rush_td: 6, rec: 1, rec_yd: 0.1, rec_td: 6,
  bonus_rec_te: 0.5, fum_lost: -2, pass_2pt: 2, rush_2pt: 2, rec_2pt: 2 };
const LA_BASELINES = {
  sf: { label: 'superflex', teams: 12, scoring: LA_BASE_SCORING,
    rosterPositions: ['QB', 'RB', 'RB', 'WR', 'WR', 'WR', 'TE', 'FLEX', 'FLEX', 'SUPER_FLEX'],
    text: '12 teams, superflex, 10 starters (1 QB, 2 RB, 3 WR, 1 TE, 2 FLEX, 1 SF)' },
  oneQb: { label: '1QB', teams: 12, scoring: LA_BASE_SCORING,
    rosterPositions: ['QB', 'RB', 'RB', 'WR', 'WR', 'TE', 'FLEX'],
    text: '12 teams, 1QB, 7 starters (1 QB, 2 RB, 2 WR, 1 TE, 1 FLEX)' },
};
const LA_BASE_SCORING_TEXT = 'full PPR + 0.5 TE premium, 6-point passing TDs, −3 interceptions';
function laBaseline(rosterPositions) {
  const n = p => (rosterPositions || []).filter(x => x === p).length;
  return n('SUPER_FLEX') || n('QB') > 1 ? LA_BASELINES.sf : LA_BASELINES.oneQb;
}

function laPhi(z) {               // normal CDF (Abramowitz–Stegun 7.1.26)
  const x = Math.abs(z) / Math.SQRT2, t = 1 / (1 + 0.3275911 * x);
  const e = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return z < 0 ? (1 - e) / 2 : (1 + e) / 2;
}
const laMean = a => a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0;
const laSd = a => { const m = laMean(a); return Math.sqrt(laMean(a.map(x => (x - m) ** 2))); };

// Packed [key, value, …] pairs from index `from`, priced in one league's scoring.
function laScore(row, from, keys, pos, scoring) {
  let pts = 0;
  const bonus = scoring['bonus_rec_' + pos.toLowerCase()] || 0;
  for (let i = from; i < row.length; i += 2) {
    const k = keys[row[i]];
    pts += row[i + 1] * ((scoring[k] || 0) + (k === 'rec' ? bonus : 0));
  }
  return pts;
}

// {slot: count} in fill order. Bench, K, D/ST and IDP slots drop out.
function laSlots(rosterPositions) {
  const n = {};
  for (const p of rosterPositions || []) n[p] = (n[p] || 0) + 1;
  const out = {};
  for (const p of [...LA_POS, ...FLEX_ORDER.filter(f => f !== 'IDP_FLEX')]) if (n[p]) out[p] = n[p];
  return out;
}
// The rest of a lineup, which only widens the spread. {slot: count}.
function laOtherSlots(rosterPositions) {
  const out = {};
  for (const p of ['K', 'DEF', 'DL', 'LB', 'DB', 'IDP_FLEX']) {
    const n = (rosterPositions || []).filter(x => x === p).length;
    if (n) out[p] = n;
  }
  return out;
}
// ESPN's settings parser reads offence only, so its K and D/ST use the usual
// scoring (the same values as miracle.js's MNM_KDEF_DEFAULT, not loaded here).
const LA_KDEF_SCORING = {
  fgm_0_19: 3, fgm_20_29: 3, fgm_30_39: 3, fgm_40_49: 4, fgm_50p: 5, xpm: 1, fgmiss: -1, xpmiss: -1,
  sack: 1, int: 2, fum_rec: 2, def_td: 6, safe: 2, blk_kick: 2, ff: 1, def_st_td: 6,
  pts_allow_0: 10, pts_allow_1_6: 7, pts_allow_7_13: 4, pts_allow_14_20: 1, pts_allow_28_34: -1, pts_allow_35p: -4,
};
// {week: spread added by those slots}, filled like every other slot.
function laOtherSpread(file, slots, scoring, teams) {
  const by = {}, out = {};
  for (const row of file.rows) (by[row[1]] ||= []).push({ pos: row[0], v: laScore(row, 2, file.keys, row[0], scoring) });
  for (const [w, list] of Object.entries(by)) out[w] = laFill(list.sort((a, b) => b.v - a.v), slots, teams).spread;
  return out;
}
const laElig = slot => SLOT_ELIG[slot] || [slot];

// Fill the league's slots from a list sorted best first ({pos, v}).
function laFill(sorted, slots, teams) {
  const used = new Set(), fill = {};
  for (const [slot, n] of Object.entries(slots)) {
    const elig = laElig(slot), take = [];
    for (const x of sorted) {
      if (take.length >= n * teams) break;
      if (!used.has(x) && elig.includes(x.pos)) { used.add(x); take.push(x); }
    }
    fill[slot] = take;
  }
  const rep = {}, avg = {}, count = {};
  for (const p of LA_POS) {
    rep[p] = sorted.find(x => x.pos === p && !used.has(x)) || null;
    count[p] = [...used].filter(x => x.pos === p).length;
    let sum = 0, w = 0;
    for (const [slot, n] of Object.entries(slots)) {
      if (!laElig(slot).includes(p) || !fill[slot].length) continue;
      sum += n * laMean(fill[slot].map(x => x.v)); w += n;
    }
    avg[p] = w ? sum / w : null;    // no slot takes him: no value in this league
  }
  const spread = Object.entries(slots).reduce((s, [slot, n]) => s + n * laSd(fill[slot].map(x => x.v)), 0);
  return { rep, avg, count, spread };
}

// Every player's season in one league: {players: {pid: …}, pos: {QB: …}, weeks}.
// `war`/`porp` are week by week; `warS`/`porpS` use season averages against the
// season's first player left out, as if he were there every week.
// `other` (the K / D/ST / IDP file) is needed when `otherSlots` has any.
function laWar(log, { scoring, rosterPositions, teams, otherSlots = {}, otherScoring = scoring, other = null }) {
  const slots = laSlots(rosterPositions), weeks = log.weeks.filter(w => w <= LA_LAST_WEEK);
  const byWeek = {}, players = {};
  for (const w of weeks) byWeek[w] = [];
  for (const row of log.rows) {
    if (!byWeek[row[1]]) continue;
    const [name, pos] = log.players[row[0]];
    byWeek[row[1]].push({ pid: row[0], name, pos, opp: row[3], team: row[2], v: laScore(row, 4, log.keys, pos, scoring) });
  }
  const extra = other && Object.keys(otherSlots).length ? laOtherSpread(other, otherSlots, otherScoring, teams) : {};
  const spreads = [], reps = {}, counts = {};
  for (const p of LA_POS) { reps[p] = []; counts[p] = []; }
  for (const w of weeks) {
    const list = byWeek[w].sort((a, b) => b.v - a.v);
    const f = laFill(list, slots, teams);
    f.spread += extra[w] || 0;
    spreads.push(f.spread);
    for (const p of LA_POS) { reps[p].push(f.rep[p]?.v ?? 0); counts[p].push(f.count[p]); }
    for (const x of list) {
      const r = f.rep[x.pos]?.v ?? 0, a = f.avg[x.pos];
      const me = players[x.pid] || (players[x.pid] = { pid: x.pid, name: x.name, pos: x.pos, g: 0, pts: 0, porp: 0, war: 0, usable: 0, strong: 0, weeks: [] });
      me.g++; me.pts += x.v; me.team = x.team;
      if (a != null) {
        me.porp += x.v - r;
        if (f.spread) me.war += laPhi((x.v - a) / f.spread) - laPhi((r - a) / f.spread);
        if (x.v > r) me.usable++;
        if (x.v >= a) me.strong++;
      }
      me.weeks.push({ w, pts: x.v, opp: x.opp, rep: r });
    }
  }
  const all = Object.values(players);
  for (const p of all) { p.ppg = p.pts / p.g; p.usable /= p.g; p.strong /= p.g; }
  // Season-long: one fill on season totals, compared per game.
  const s = laFill(all.map(p => ({ pos: p.pos, v: p.ppg, tot: p.pts })).sort((a, b) => b.tot - a.tot), slots, teams);
  const spread = laMean(spreads);
  for (const p of all) {
    const r = s.rep[p.pos]?.v ?? 0, a = s.avg[p.pos];
    p.porpS = a == null ? 0 : (p.ppg - r) * p.g;
    p.warS = a == null || !spread ? 0 : p.g * (laPhi((p.ppg - a) / spread) - laPhi((r - a) / spread));
  }
  for (const pos of LA_POS) for (const [k, out] of [['war', 'rank'], ['warS', 'rankS']]) {
    all.filter(p => p.pos === pos).sort((a, b) => b[k] - a[k]).forEach((p, i) => { p[out] = i + 1; });
  }
  const pos = {};
  for (const p of LA_POS) pos[p] = { rep: laMean(reps[p]), repS: s.rep[p]?.v ?? 0, started: laMean(counts[p]) };
  return { players, pos, weeks, season: log.season, teams, slots };
}

// Natural tiers of a descending list: the fewest groups that explain most of
// the differences (Jenks breaks), so the sizes come from the players, not from
// us. Returns [[start, end)] index pairs.
function laTiers(vals, { fit = 0.93, max = 6 } = {}) {
  const n = vals.length;
  if (!n) return [];
  const S = [0], Q = [0];
  vals.forEach((v, i) => { S.push(S[i] + v); Q.push(Q[i] + v * v); });
  const sse = (a, b) => Q[b] - Q[a] - (S[b] - S[a]) ** 2 / (b - a);
  const total = sse(0, n);
  if (total < 1e-9) return [[0, n]];
  let prev = Array.from({ length: n + 1 }, (_, j) => j ? sse(0, j) : 0);
  const cuts = [];
  for (let k = 1; ; k++) {
    if (1 - prev[n] / total >= fit || k >= Math.min(max, n)) {
      const out = []; let end = n;
      for (let c = cuts.length - 1; c >= 0; c--) { out.unshift([cuts[c][end], end]); end = cuts[c][end]; }
      return [[0, end], ...out];
    }
    const cur = Array(n + 1).fill(Infinity), cut = Array(n + 1).fill(0);
    for (let j = k + 1; j <= n; j++) for (let i = k; i < j; i++) {
      const v = prev[i] + sse(i, j);
      if (v < cur[j]) { cur[j] = v; cut[j] = i; }
    }
    cuts.push(cut); prev = cur;
  }
}

// One position's tiers among the players the league starts in a week.
function laPosTiers(res, pos, key = 'war') {
  const list = Object.values(res.players).filter(p => p.pos === pos).sort((a, b) => b[key] - a[key]).slice(0, Math.round(res.pos[pos].started));
  return laTiers(list.map(p => p[key])).map(([a, b]) => list.slice(a, b));
}

// The ends of a colour scale around 0, each side scaled to its own extreme.
// `floor` keeps a list where everything is near 0 from being painted boldly.
const laRange = (vals, floor) => ({ hi: Math.max(floor, ...vals), lo: Math.min(-floor, ...vals) });

// Background for a −1…1 position on such a scale.
function laShade(heat) {
  const pct = Math.round(Math.min(1, Math.abs(heat)) * 60);
  return pct ? `background:color-mix(in srgb, var(${heat > 0 ? '--c-green' : '--c-red'}) ${pct}%, transparent)` : '';
}

// Adjusted points allowed: for each game, what the offence's position group
// scored minus its average in its OTHER games, averaged over the defence's games.
// → {QB: {MIN: {adj, raw, g, rank, of, heat}}}; rank 1 = toughest. heat runs from
// −1 (the toughest defence) through 0 (no effect) to 1 (the easiest).
function laDefense(file, scoring) {
  const off = {}, out = {};
  for (const row of file.rows) (off[row[0] + '|' + row[2]] ||= []).push({ d: row[3], v: laScore(row, 4, file.keys, row[0], scoring) });
  const acc = {};
  for (const [id, games] of Object.entries(off)) {
    if (games.length < 2) continue;
    const pos = id.split('|')[0], sum = games.reduce((s, g) => s + g.v, 0);
    for (const g of games) {
      const a = ((acc[pos] ||= {})[g.d] ||= { adj: 0, raw: 0, g: 0 });
      a.adj += g.v - (sum - g.v) / (games.length - 1); a.raw += g.v; a.g++;
    }
  }
  for (const [pos, teams] of Object.entries(acc)) {
    out[pos] = teams;
    for (const t of Object.values(teams)) { t.adj /= t.g; t.raw /= t.g; }
    const order = Object.values(teams).sort((a, b) => a.adj - b.adj);
    order.forEach((t, i) => { t.rank = i + 1; t.of = order.length; });
    const { hi, lo } = laRange(order.map(t => t.adj), 1);
    for (const t of order) t.heat = t.adj > 0 ? t.adj / hi : -t.adj / lo;
  }
  return out;
}

// ── Loading (shared by the analyzer, Lineups and the Scoreboard) ─────────────
const LA_FILES = {};
function laFetch(apiBase, kind, season) {
  const k = kind + season;
  return LA_FILES[k] ||= fetch(`${apiBase}/nfl/${kind}?season=${season}`)
    .then(r => { if (!r.ok) throw new Error('NFL stats could not be loaded'); return r.json(); })
    .catch(e => { delete LA_FILES[k]; throw e; });
}

// Matchup colours: load once, then laOppAttrs() is synchronous. A failed load
// just leaves opponents uncoloured.
const LA_MATCH = { file: null, by: new Map() };
async function laLoadMatchups(apiBase, season) {
  try { LA_MATCH.file = await laFetch(apiBase, 'defense', season); LA_MATCH.by.clear(); } catch (_) {}
  return !!LA_MATCH.file;
}
function laMatchup(scoring, pos, opp) {
  if (!LA_MATCH.file?.rows.length || !scoring || !LA_POS.includes(pos)) return null;
  const team = String(opp || '').replace(/^(vs |@)/, '');
  const key = JSON.stringify(scoring);
  if (!LA_MATCH.by.has(key)) LA_MATCH.by.set(key, Object.values(scoring).some(Boolean) ? laDefense(LA_MATCH.file, scoring) : {});
  return LA_MATCH.by.get(key)[pos]?.[team] || null;
}
const laSigned = (v, d = 1) => (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(d);
// An opponent label's look: {style, title}: a green (easy) or red (tough)
// background, lighter the closer the matchup is to average; ±0 stays plain.
function laOppLook(scoring, pos, opp) {
  const m = laMatchup(scoring, pos, opp);
  if (!m || m.g < LA_MIN_GAMES) return { style: '', title: "This week's opponent" };
  const team = String(opp).replace(/^(vs |@)/, '');
  const bg = laShade(m.heat);
  return { style: bg && bg + ';color:var(--card-text);padding:1px 6px;border-radius:4px',
    title: `${team} vs ${pos}s: ${laSigned(m.adj)} adjusted points allowed, ${m.rank} of ${m.of} (1 = toughest) in this league's scoring` };
}

if (typeof module !== 'undefined') module.exports = {};
