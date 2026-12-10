// ════════════════════════════════════════════════════════════════════════════
// Final-week "What It Takes" — what each team needs in the last regular-season
// week to lock up the 1 seed, a bye, a playoff spot (and last place in Max PF).
//
// ONE copy, pure apart from playoffSeeds() (league-engine.js, load it first):
//   • the Record Book's League Recap (ffhistorian/pages/recap.js, which loads
//     this file from helper beside shared-utils.js + league-engine.js)
//   • the League Analyzer (analyzer.html), for your own team
// ════════════════════════════════════════════════════════════════════════════

const SCEN_RULES_DEFAULT = { tiebreak: "pf", format: "top", divSeed: "top" };
const scenPts = v => v == null ? "—" : Number(v).toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 });

// ── Final-week scenarios (pure apart from playoffSeeds) ─────────────────────
//
// With ONE regular-season week left, what each team needs that week to lock up
// the 1 seed, a bye and a playoff spot under the page's rules.
//
// Every win/loss of the week's real matchups is enumerated, and in a median
// league every way the top half can fall (a winner always outscores the team it
// beat, so a loser in the top half means the winner is too). Ties aren't played out.
// Records are then fixed; what's left is points for, which only matters through
// who finishes AHEAD of whom. For a team X and each rival Y that comparison is
//   certain — Y was forced below X this week (X beat Y, or X topped the median
//              and Y didn't) and already trails on PF, or the mirror image
//   depends — on the margin: X ahead iff X outscores Y by more than pfY − pfX.
// A gap of SCEN_REACH (200) or more is treated as settled — nobody makes that
// up in one week — which keeps the lines to the margins that can really happen.
// Seeds are read off helper's playoffSeeds() with a synthetic PF that encodes the
// chosen comparisons, so every rule (H2H tiebreak, divisions, the PF spot) is
// the same code the odds use. Assumed: X's seed depends on how X compares with
// each rival, not on how two rivals compare with each other (always true for
// "top N" with a PF tiebreak; close enough for the others).
//
// Per team and goal, each outcome is yes / no / "yes if X finishes ahead on PF
// of these teams". The answer is the minimal combinations of results (≤ 3) that
// guarantee a yes, then those that guarantee it given a PF condition.
const SCEN_MAX = 3;          // results per combination
const SCEN_SHOW = 4;         // combinations listed per goal
const SCEN_BEAM = 120;       // partial combinations carried to the next length
const SCEN_REACH = 200;
const SCEN_PF_MAX = 4;       // most PF conditions on one line      // a PF gap this big can't be closed in one week

function finalWeekScenarios(inp) {
  const { teams, pairs, median, playoffTeams, byeSlots } = inp;
  const rules = inp.rules || SCEN_RULES_DEFAULT;
  const div = rules.format === "div" ? inp.divisions || null : null;
  const pfSpot = rules.format === "pf";
  const n = teams.length;
  if (!n || !pairs?.length || typeof playoffSeeds !== "function") return null;
  const ids = teams.map(t => t.rid);
  const idx = new Map(ids.map((r, i) => [r, i]));
  const base = teams.map(t => t.w + (t.t || 0) / 2);
  const pf = teams.map(t => t.pf || 0);
  const P = pairs.filter(([a, b]) => idx.has(a) && idx.has(b) && a !== b).map(([a, b]) => [idx.get(a), idx.get(b)]);
  if (!P.length) return null;
  const opp = new Array(n).fill(-1);
  P.forEach(([a, b]) => { opp[a] = b; opp[b] = a; });
  const loners = ids.map((_, i) => i).filter(i => opp[i] < 0);

  // ── Outcomes: win[o][pair] = 0 (first team won) / 1; above[o][team] = top half.
  const outW = [], outA = [];
  const half = Math.floor(n / 2);
  for (let mask = 0; mask < (1 << P.length); mask++) {
    const w = P.map((_, i) => (mask >> i) & 1);
    if (!median) { outW.push(w); outA.push(null); continue; }
    const ab = new Array(n).fill(0);
    const rec = (i, count) => {
      if (i === P.length) {
        // Teams with no game this week fill whatever's left of the top half.
        const need = half - count;
        if (need < 0 || need > loners.length) return;
        const pick = (j, left) => {
          if (left > loners.length - j) return;
          if (j === loners.length) { if (!left) { outW.push(w); outA.push(ab.slice()); } return; }
          if (left) { ab[loners[j]] = 1; pick(j + 1, left - 1); }
          ab[loners[j]] = 0; pick(j + 1, left);
        };
        pick(0, need);
        return;
      }
      const winner = P[i][w[i]], loser = P[i][1 - w[i]];
      for (const [aw, al] of [[1, 1], [1, 0], [0, 0]]) {
        ab[winner] = aw; ab[loser] = al;
        rec(i + 1, count + aw + al);
      }
      ab[winner] = 0; ab[loser] = 0;
    };
    rec(0, 0);
  }
  const N = outW.length, words = (N + 31) >>> 5;

  // Neighbouring outcomes, to find which results can change an answer: flipping a
  // game (the two teams swap median results too, which keeps it valid), and in a
  // median league two teams trading places across the median line.
  const code = o => {
    let c = 0;
    for (let i = 0; i < P.length; i++) c += outW[o][i] * 2 ** i;
    if (median) for (let t = 0; t < n; t++) c += outA[o][t] * 2 ** (P.length + t);
    return c;
  };
  const byCode = new Map();
  for (let o = 0; o < N; o++) byCode.set(code(o), o);
  const edges = [];          // [o, o2, variable, variable2 (or -1)]
  for (let o = 0; o < N; o++) {
    const c = code(o);
    for (let i = 0; i < P.length; i++) {
      let c2 = c + (outW[o][i] ? -1 : 1) * 2 ** i;
      if (median) {
        const [a, b] = P[i];
        if (outA[o][a] !== outA[o][b]) {
          c2 += (outA[o][b] - outA[o][a]) * 2 ** (P.length + a) + (outA[o][a] - outA[o][b]) * 2 ** (P.length + b);
        }
      }
      const o2 = byCode.get(c2);
      if (o2 > o) edges.push(o, o2, i, -1);
    }
    if (median) for (let t = 0; t < n; t++) {
      if (!outA[o][t]) continue;
      for (let u = 0; u < n; u++) {
        if (outA[o][u]) continue;
        const o2 = byCode.get(c - 2 ** (P.length + t) + 2 ** (P.length + u));
        if (o2 != null) edges.push(o, o2, P.length + t, P.length + u);
      }
    }
  }
  const relevantVars = T => {
    const on = o => (T[o >>> 5] >>> (o & 31)) & 1;
    const out = new Set();
    for (let e = 0; e < edges.length; e += 4) {
      if (on(edges[e]) !== on(edges[e + 1])) { out.add(edges[e + 2]); if (edges[e + 3] >= 0) out.add(edges[e + 3]); }
    }
    return out;
  };
  const bs = () => new Uint32Array(words);
  const set = (b, o) => { b[o >>> 5] |= 1 << (o & 31); };

  // Literals: for pair i, 2i = first team wins, 2i+1 = second; then per team
  // (median only) 2P + 2t = beats the median, +1 = loses to it.
  const lits = [];
  P.forEach(([a, b], i) => {
    for (const [w, l] of [[a, b], [b, a]]) lits.push({ v: i, vars: [i], kind: "h2h", w: ids[w], l: ids[l], m: bs() });
  });
  if (median) for (let t = 0; t < n; t++) {
    for (const up of [true, false]) lits.push({ v: P.length + t, vars: [P.length + t], kind: "med", t: ids[t], up, m: bs() });
  }
  for (let o = 0; o < N; o++) {
    for (let i = 0; i < P.length; i++) set(lits[2 * i + outW[o][i]].m, o);
    if (median) for (let t = 0; t < n; t++) {
      set(lits[2 * P.length + 2 * t + (outA[o][t] ? 0 : 1)].m, o);
    }
  }

  const goals = [{ key: "seed1", k: 1 }];
  if (byeSlots > 1) goals.push({ key: "bye", k: byeSlots });
  goals.push({ key: "playoff", k: playoffTeams });

  // Per team, per goal: yes (guaranteed), possible (best PF case), pf conditions.
  const st = ids.map(() => Object.fromEntries(goals.map(g => [g.key, { yes: bs(), possible: bs(), pf: new Map() }])));
  const wins = {}, pts = {};
  const H = inp.h2h || {};
  const beat = new Array(n).fill(-1);
  const h2hFn = (a, b) => (H[a]?.[b] || 0) + (beat[idx.get(a)] === idx.get(b) ? 1 : 0);
  const useH2h = rules.tiebreak === "h2h";
  const W = new Array(n).fill(0), hw = new Array(n).fill(0), PT = new Array(n).fill(0);
  const seedSlow = (x, ahead) => {
    for (let y = 0; y < n; y++) pts[ids[y]] = PT[y];
    const { seeds } = playoffSeeds(ids, wins, pts, playoffTeams, rules, h2hFn, div);
    const p = seeds.indexOf(ids[x]);
    return p < 0 ? Infinity : p;
  };
  // Same order as helper's recordOrder()/playoffSeeds() without divisions, on
  // plain arrays (this runs hundreds of thousands of times in a median league).
  const before = (b, a) => W[b] !== W[a] ? W[b] > W[a]
    : useH2h && hw[b] !== hw[a] ? hw[b] > hw[a] : PT[b] > PT[a];
  const recRank = a => { let r = 0; for (let b = 0; b < n; b++) if (b !== a && before(b, a)) r++; return r; };
  const nSeeds = Math.min(playoffTeams, n);
  const seedFast = x => {
    const r = recRank(x);
    if (!pfSpot || nSeeds <= 1) return r < nSeeds ? r : Infinity;
    if (r < nSeeds - 1) return r;
    for (let y = 0; y < n; y++) if (y !== x && PT[y] > 0 && recRank(y) >= nSeeds - 1) return Infinity;
    return nSeeds - 1;
  };
  const seedOf = (x, ahead) => {
    for (let y = 0; y < n; y++) PT[y] = y === x ? 0 : (ahead[y] ? 1000 : -1000) + pf[y] * 1e-4;
    if (div || inp.slow) return seedSlow(x, ahead);
    const f = seedFast(x);
    if (inp.check && f !== seedSlow(x, ahead)) throw new Error("fast seed mismatch");
    return f;
  };

  for (let o = 0; o < N; o++) {
    const w = outW[o], ab = outA[o];
    beat.fill(-1);
    const won = new Array(n).fill(0);
    P.forEach(([a, b], i) => { const W = w[i] ? b : a, L = w[i] ? a : b; won[W] = 1; beat[W] = L; });
    for (let t = 0; t < n; t++) wins[ids[t]] = W[t] = base[t] + won[t] + (ab ? ab[t] : 0);
    if (useH2h) for (let a = 0; a < n; a++) {
      hw[a] = 0;
      for (let b = 0; b < n; b++) if (b !== a && W[b] === W[a]) hw[a] += h2hFn(ids[a], ids[b]);
    }
    // Under the PF spot: the record of the (N-1)th best team; anyone at or below
    // it can land in the pool that the last spot is decided on PF from.
    const poolCut = pfSpot ? ids.map(r => wins[r]).sort((a, b) => b - a)[Math.max(0, playoffTeams - 2)] : 0;

    for (let x = 0; x < n; x++) {
      // rel[y]: 1 = Y certainly behind X on PF, -1 = certainly ahead, 0 = depends.
      const rel = new Array(n).fill(0), D = [];
      for (let y = 0; y < n; y++) {
        if (y === x) continue;
        const below = (opp[x] === y && won[x]) || (ab && ab[x] && !ab[y]);
        const over  = (opp[x] === y && won[y]) || (ab && !ab[x] && ab[y]);
        if (pf[x] - pf[y] >= SCEN_REACH) rel[y] = 1;          // too far to bridge
        else if (pf[y] - pf[x] >= SCEN_REACH) rel[y] = -1;
        else if (below && pf[x] >= pf[y]) rel[y] = 1;
        else if (over && pf[y] >= pf[x]) rel[y] = -1;
        else D.push(y);
      }
      const best = rel.map(r => r === -1), worst = rel.map((r, y) => y !== x && r !== 1);
      const sBest = seedOf(x, best), sWorst = seedOf(x, worst);
      for (const g of goals) {
        const s = st[x][g.key];
        const gb = sBest < g.k, gw = sWorst < g.k;
        if (gb) set(s.possible, o);
        if (gw) { set(s.yes, o); continue; }
        if (!gb) continue;
        // Depends on PF. Only rivals who can meet X on PF matter: equal records
        // (the tiebreak), plus, under the PF spot, anyone who can end up in the
        // pool outside the top N-1 records.
        let R = D.filter(y => wins[ids[y]] === wins[ids[x]] || (pfSpot && wins[ids[y]] <= poolCut));
        R = R.sort((a, b) => Math.abs(pf[a] - pf[x]) - Math.abs(pf[b] - pf[x])).slice(0, 8);
        const inR = new Set(R);
        const restAhead = rel.map((r, y) => y !== x && (r === -1 || (r === 0 && !inR.has(y))));
        // Threshold m: every way up to m of R pass X still works. Passing never
        // helps X, so checking each subset of exactly size k is enough.
        let m = -1;
        const combos = (k, from, cur, fn) => {
          if (cur.length === k) return fn(cur);
          for (let i = from; i <= R.length - (k - cur.length); i++) if (!combos(k, i + 1, cur.concat(R[i]), fn)) return false;
          return true;
        };
        for (let k = 0; k <= R.length; k++) {
          const ok = combos(k, 0, [], sub => {
            const ahead = restAhead.slice();
            for (const y of sub) ahead[y] = true;
            return seedOf(x, ahead) < g.k;
          });
          if (!ok) break;
          m = k;
        }
        if (m < 0) continue;                      // no PF finish among R guarantees it
        if (m >= R.length) { set(s.yes, o); continue; }
        const key = `${R.map(y => ids[y]).sort((a, b) => String(a).localeCompare(String(b))).join(",")}|${m}`;
        if (!s.pf.has(key)) s.pf.set(key, { R: R.map(y => ids[y]), m, mask: bs() });
        set(s.pf.get(key).mask, o);
      }
    }
  }

  // ── Minimal combinations of results that put every outcome inside T.
  const any = b => { for (let i = 0; i < words; i++) if (b[i]) return true; return false; };
  const full = bs();
  for (let o = 0; o < N; o++) set(full, o);
  const isAll = b => { for (let i = 0; i < words; i++) if (b[i] !== full[i]) return false; return true; };
  const scratch = bs(), scratch2 = bs();
  const andInto = (a, b) => { for (let i = 0; i < words; i++) scratch2[i] = a[i] & b[i]; return scratch2; };
  const pop = b => { let c = 0; for (let i = 0; i < words; i++) { let v = b[i]; v -= (v >>> 1) & 0x55555555; v = (v & 0x33333333) + ((v >>> 2) & 0x33333333); c += (((v + (v >>> 4)) & 0x0F0F0F0F) * 0x01010101) >>> 24; } return c; };
  const inside = (a, T) => { for (let i = 0; i < words; i++) if (a[i] & ~T[i]) return false; return true; };
  const hits = (a, b) => { for (let i = 0; i < words; i++) if (a[i] & b[i]) return true; return false; };

  function covers(T, must, skip) {
    const rv = relevantVars(T);
    const usable = lits.map((_, j) => j).filter(j => lits[j].vars.some(v => rv.has(v)) && hits(lits[j].m, T));
    const masks = [];
    const found = [], keys = new Set(skip || []);
    const covered = bs();
    let frontier = [{ l: [], m: full }];
    if (inside(full, T) && (!must || any(must))) {   // the PF finish alone does it
      keys.add(""); found.push([]); masks.push(full); frontier = [];
      for (let i = 0; i < words; i++) covered[i] = full[i];
    }
    for (let size = 1; size <= SCEN_MAX && frontier.length; size++) {
      const next = [];
      for (const f of frontier) {
        const last = f.l.length ? f.l[f.l.length - 1] : -1;
        for (const j of usable) {
          if (j <= last || f.l.some(i => lits[i].v === lits[j].v)) continue;
          const l = f.l.concat(j);
          if (l.some((_, k) => keys.has(l.filter((__, q) => q !== k).join(",")))) continue;
          const lm = lits[j].m;
          for (let i = 0; i < words; i++) scratch[i] = f.m[i] & lm[i];
          if (!any(scratch) || !hits(scratch, T) || (must && !hits(scratch, must))) continue;
          const m = scratch.slice();
          if (inside(m, T)) {
            keys.add(l.join(","));
            // Same outcomes as one already listed ("a loss + a median win" vs
            // "a loss + at least one win") — keep the first.
            if (masks.some(x => x.every((v, i) => v === m[i]))) continue;
            masks.push(m);
            found.push(l);
            for (let i = 0; i < words; i++) covered[i] |= m[i];
          } else next.push({ l, m });
        }
      }
      // Beam: in a 14-team median league there are ~100k three-result combinations
      // per answer; carry on only with the pairs that already decide the most.
      if (next.length > SCEN_BEAM) {
        for (const f of next) f.q = pop(andInto(f.m, T)) / pop(f.m);
        next.sort((a, b) => b.q - a.q).length = SCEN_BEAM;
      }
      frontier = next;
    }
    // A line implied by another one no longer than it says nothing new ("a win"
    // next to "at least one win").
    const keep = found.map((_, i) => !found.some((g, j) => j !== i && g.length <= found[i].length
      && inside(masks[i], masks[j]) && (j < i || !inside(masks[j], masks[i]))));
    const kept = found.filter((_, i) => keep[i]);
    found.length = 0; found.push(...kept);
    // "…or other combinations" when the short lists don't reach every way in.
    const target = must || T;
    let complete = true;
    for (let i = 0; i < words; i++) if (target[i] & ~covered[i]) { complete = false; break; }
    return { found, complete, keys };
  }

  // PF lines. Each outcome that comes down to PF needs X ahead of all but m of a
  // set R of rivals — and that set changes with every other game, which is how
  // "a win" used to split into five lines of "at least 1 of these". Instead, for
  // each combination of results, find the SMALLEST set S of rivals such that
  // "X finishes ahead of everyone in S" settles every outcome under it
  // (|R \ S| <= m each time). One plain condition per line, always enough on
  // its own; occasionally stricter than the bare minimum in a corner case.
  function pfLines(s, yesFound) {
    const pfs = [...s.pf.values()];
    const lines = [];
    if (!pfs.length) return lines;
    const pfAny = bs(), T = bs();
    for (const c of pfs) for (let i = 0; i < words; i++) pfAny[i] |= c.mask[i];
    for (let i = 0; i < words; i++) T[i] = s.yes[i] | pfAny[i];
    const maskOf = l => { const m = full.slice(); for (const j of l) for (let i = 0; i < words; i++) m[i] &= lits[j].m[i]; return m; };
    const yesMasks = yesFound.map(maskOf);
    // Not pruned with relevantVars(T): a result can leave T unchanged and still
    // make the PF condition cheaper ("D beats C" drops C from the tie).
    const usable = lits.map((_, j) => j).filter(j => hits(lits[j].m, pfAny));
    const minS = m => {
      const cs = pfs.filter(c => hits(c.mask, m));
      const cand = [...new Set(cs.flatMap(c => c.R))].sort((a, b) => Math.abs(pfOf0[a] - pfOf0[ids[x0]]) - Math.abs(pfOf0[b] - pfOf0[ids[x0]]));
      const ok = S => cs.every(c => c.R.filter(y => !S.includes(y)).length <= c.m);
      for (let k = 0; k <= Math.min(SCEN_PF_MAX, cand.length); k++) {
        let hit = null;
        const pick = (from, cur) => {
          if (hit) return;
          if (cur.length === k) { if (ok(cur)) hit = cur.slice(); return; }
          for (let i = from; i <= cand.length - (k - cur.length); i++) pick(i + 1, cur.concat(cand[i]));
        };
        pick(0, []);
        if (hit) return hit;
      }
      return null;
    };
    const covered = bs();
    yesMasks.forEach(m => { for (let i = 0; i < words; i++) covered[i] |= m[i]; });
    let frontier = [{ l: [], m: full }];
    for (let size = 0; frontier.length; size++) {
      for (const f of frontier) {
        if (!inside(f.m, T) || !hits(f.m, pfAny)) continue;
        if (yesMasks.some(Y => inside(f.m, Y))) continue;
        const S = minS(f.m);
        if (!S || !S.length) continue;
        if (lines.some(o => inside(f.m, o.m) && o.pf.R.every(y => S.includes(y)))) continue;
        lines.push({ lits: f.l, m: f.m, pf: { R: S, m: 0 } });
        for (let i = 0; i < words; i++) covered[i] |= f.m[i];
      }
      if (size === SCEN_MAX) break;
      const next = [];
      for (const f of frontier) {
        const last = f.l.length ? f.l[f.l.length - 1] : -1;
        for (const j of usable) {
          if (j <= last || f.l.some(i => lits[i].v === lits[j].v)) continue;
          const m = bs();
          for (let i = 0; i < words; i++) m[i] = f.m[i] & lits[j].m[i];
          if (!hits(m, pfAny)) continue;
          next.push({ l: f.l.concat(j), m });
        }
      }
      if (next.length > SCEN_BEAM) {
        for (const f of next) f.q = pop(andInto(f.m, T)) / pop(f.m);
        next.sort((a, b) => b.q - a.q).length = SCEN_BEAM;
      }
      frontier = next;
    }
    // Keep the simplest: fewest results, then fewest PF conditions.
    lines.sort((a, b) => a.lits.length + a.pf.R.length - b.lits.length - b.pf.R.length || a.lits.length - b.lits.length);
    // "…+ Mattrk23 beats Tlermageeler" only to drop one of an existing line's PF
    // conditions is a variant of that line, not a new way in: hide it.
    const plain = lines.filter((B, bi) => !lines.some((A, ai) => ai !== bi && A.lits.length < B.lits.length
      && A.lits.every(j => B.lits.includes(j)) && B.pf.R.every(y => A.pf.R.includes(y))));
    const shown = plain.slice(0, Math.max(2, SCEN_SHOW - yesFound.length));
    let more = plain.length > shown.length;
    for (let i = 0; i < words && !more; i++) if (T[i] & ~covered[i]) more = true;
    shown.more = more;
    return shown;
  }

  const out = {};
  const pfOf0 = Object.fromEntries(teams.map(t => [t.rid, t.pf || 0]));
  let x0 = 0;
  teams.forEach((t, x) => {
    x0 = x;
    const res = {};
    for (const g of goals) {
      const s = st[x][g.key];
      if (isAll(s.yes)) { res[g.key] = { clinched: true }; continue; }
      if (!any(s.possible)) { res[g.key] = { out: true }; continue; }
      const yes = covers(s.yes);
      const cond = pfLines(s, yes.found);
      // Shortest first; among equals, the ones about this team's own game first.
      const own = l => l.filter(i => { const L = lits[i]; return L.w === t.rid || L.l === t.rid || L.t === t.rid; }).length;
      const rank = (a, b) => a.length - b.length || own(b) - own(a);
      const orderLits = l => l.slice().sort((a, b) => own([b]) - own([a]));
      res[g.key] = {
        yes: yes.found.sort(rank).map(l => ({ lits: orderLits(l) })),
        pf: cond.map(c => ({ ...c, lits: orderLits(c.lits) })),
        more: cond.more || !yes.complete || (!yes.found.length && !cond.length),
      };
    }
    out[t.rid] = res;
  });

  const pfOf = Object.fromEntries(teams.map(t => [t.rid, t.pf || 0]));
  return {
    goals: goals.map(g => g.key), byRid: out, lits, pfOf, median,
    opp: Object.fromEntries(ids.map((r, i) => [r, opp[i] >= 0 ? ids[opp[i]] : null])),
    outcomes: N,
  };
}

// Plain words for a scenario, from team `rid`'s point of view.
function scenLitText(sc, lit, rid, name) {
  if (lit.kind === "h2h") {
    if (lit.w === rid) return "a win";
    if (lit.l === rid) return "a loss";
    return `${name(lit.w)} beats ${name(lit.l)}`;
  }
  if (lit.t === rid) return lit.up ? "a median win" : "a median loss";
  return `${name(lit.t)} ${lit.up ? "beats" : "loses to"} the median`;
}
// "if X outscores Y by more than 10.0" when X trails Y on PF; "unless Y outscores
// X by 40.0+" when X leads (the same condition, said the way it reads).
function scenPfText(c, rid, pfOf, name) {
  const need = [], unless = [];
  for (const y of c.R) {
    const d = pfOf[rid] - pfOf[y];
    if (d > 0) unless.push({ y, d, t: `${name(y)} outscores ${name(rid)} by ${scenPts(d)}+` });
    else need.push({ y, d, t: d < 0 ? `${name(rid)} outscores ${name(y)} by ${scenPts(-d)}+` : `${name(rid)} outscores ${name(y)}` });
  }
  if (c.m > 0) {
    const parts = need.map(x => x.t).concat(unless.map(x => `${name(x.y)} doesn't outscore ${name(rid)} by ${scenPts(x.d)}+`));
    return `if at least ${c.R.length - c.m} of these: ${parts.join("; ")}`;
  }
  need.sort((a, b) => b.d - a.d);
  unless.sort((a, b) => a.d - b.d);
  const ifs = need.map((x, i) => i ? (x.d < 0 ? `${name(x.y)} by ${scenPts(-x.d)}+` : name(x.y)) : x.t);
  return [need.length ? `if ${ifs.length > 1 ? ifs.slice(0, -1).join(", ") + " and " + ifs.at(-1) : ifs[0]}` : "",
          unless.length ? `unless ${unless.map(x => x.t).join(" or ")}` : ""].filter(Boolean).join(", ");
}
// [{goal, label, clinched?, out?, lines: [text]}] for one team.
function scenLines(sc, rid, name, playoffTeams) {
  const res = sc.byRid[rid];
  const labels = { seed1: sc.goals.includes("bye") ? "The 1 seed" : "The 1 seed (bye)", bye: "A bye", playoff: "A playoff spot" };
  const order = sc.goals.slice();                         // best goal first
  const firstClinched = order.findIndex(g => res[g].clinched);
  const show = firstClinched < 0 ? order : order.slice(0, firstClinched + 1);
  return show.map(g => {
    const r = res[g];
    if (r.clinched) return { goal: g, label: labels[g], clinched: true, lines: [] };
    if (r.out) return { goal: g, label: labels[g], out: true, lines: [] };
    const txt = l => l.map(i => scenLitText(sc, sc.lits[i], rid, name)).join(" + ");
    const lines = r.yes.map(s => txt(s.lits))
      .concat(r.pf.map(s => `${s.lits.length ? txt(s.lits) : "any result"}, ${scenPfText(s.pf, rid, sc.pfOf, name)}`));
    return { goal: g, label: labels[g], lines: lines.slice(0, SCEN_SHOW), more: r.more || lines.length > SCEN_SHOW };
  });
}


// Last place in Max PF (Sleeper's `ppts`; pass pf as maxPf where there's none)
// after the final week. Max PF isn't a game — it's each team's best possible
// lineup — so the only question is margins: X stays below rival Y unless X's
// best lineup this week tops Y's by more than the gap between them. A gap of
// SCEN_REACH or more counts as settled, like the PF lines above.
// ESPN has no Max PF: pass points for as maxPf, label "Last in points for", what "score".
// teams: [{rid, maxPf}]. Returns a scenLines()-shaped goal, or null with no rivals.
function scenLastMaxPf(teams, rid, name, label = "Last in Max PF", what = "best lineup") {
  const me = teams.find(t => t.rid === rid);
  if (!me || teams.length < 2) return null;
  const mx = me.maxPf ?? 0;
  const goal = { goal: "lastPf", label, lines: [] };
  const below = [], above = [];
  for (const t of teams) {
    if (t.rid === rid) continue;
    const gap = (t.maxPf ?? 0) - mx;            // > 0: they're above me
    if (gap <= -SCEN_REACH) return { ...goal, out: true };
    if (gap >= SCEN_REACH) continue;
    (gap > 0 ? above : below).push({ t, gap });
  }
  if (!below.length && !above.length) return { ...goal, clinched: true };
  below.sort((a, b) => a.gap - b.gap);          // furthest below me first
  above.sort((a, b) => a.gap - b.gap);          // closest above me first
  const me$ = `${name(rid)}'s`;
  const ifs = below.map((x, i) => i ? `${name(x.t.rid)}'s by ${scenPts(-x.gap)}+`
    : `${name(x.t.rid)}'s ${what} tops ${me$} by ${scenPts(-x.gap)}+`);
  const unl = above.map((x, i) => `${i ? "" : `${me$} ${what} tops `}${name(x.t.rid)}'s by ${scenPts(x.gap)}+`);
  const line = [ifs.length ? `if ${ifs.length > 1 ? ifs.slice(0, -1).join(", ") + " and " + ifs.at(-1) : ifs[0]}` : "",
                unl.length ? `unless ${unl.join(" or ")}` : ""].filter(Boolean).join(", ");
  goal.lines = [below.length ? line.replace(/^if /, "") : `any result, ${line}`];
  return goal;
}

// Where everyone lands if the final week ends with these scores. `inp` is
// finalWeekScenarios' input (teams carry w/t/pf, plus maxPf where there is one);
// `pts` = {rid: this week's points}. Median: the top half of `pts` take a win.
// A tie splits the game. → {seeds: [rid], seedOf: {rid: 1-based}, wins, pf, lastMaxPf: rid}
function scenStanding(inp, pts) {
  const { teams, pairs, median, playoffTeams } = inp;
  const rules = inp.rules || SCEN_RULES_DEFAULT;
  if (!teams?.length || typeof playoffSeeds !== "function") return null;
  const ids = teams.map(t => t.rid);
  const p = r => +pts?.[r] || 0;
  const wins = {}, pf = {}, mx = {};
  for (const t of teams) { wins[t.rid] = t.w + (t.t || 0) / 2; pf[t.rid] = (t.pf || 0) + p(t.rid); mx[t.rid] = (t.maxPf ?? t.pf ?? 0) + p(t.rid); }
  for (const [a, b] of pairs || []) {
    if (!(a in wins) || !(b in wins)) continue;
    if (p(a) > p(b)) wins[a]++; else if (p(b) > p(a)) wins[b]++; else { wins[a] += 0.5; wins[b] += 0.5; }
  }
  if (median) {
    const half = Math.floor(ids.length / 2);
    [...ids].sort((a, b) => p(b) - p(a)).slice(0, half).forEach(r => { wins[r]++; });
  }
  const { seeds } = playoffSeeds(ids, wins, pf, playoffTeams, rules, inp.h2h || null, inp.divisions || null);
  const seedOf = Object.fromEntries(seeds.map((r, i) => [r, i + 1]));
  const lastMaxPf = ids.reduce((lo, r) => (lo == null || mx[r] < mx[lo] ? r : lo), null);
  return { seeds, seedOf, wins, pf, lastMaxPf };
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { finalWeekScenarios, scenLines, scenLitText, scenPfText, scenLastMaxPf, scenStanding, SCEN_RULES_DEFAULT };
}
