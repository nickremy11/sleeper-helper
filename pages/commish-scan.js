// ── Commish's Corner — the lineup scan (pure, no DOM, no fetches) ───────────
// Loaded by commishcorner.ffhistorian.com from helper, and by tests/commish-scan.test.js.
//
// A team is {slots, bench}:
//   slots: [{label, elig: ['RB','WR'], cur: P | null}]   — starting slots, in order
//   bench: [P]                                             — bench only (IR / taxi left out)
//   P = {pid, name, pos, team, inj, proj, ppg, gp, locked, bye, nflFa}
//     proj   — this week's projection in the league's scoring (null = none published)
//     ppg/gp — season-to-date average in the league's scoring / games played
//     locked — his game has kicked off (can't be moved in or out any more)
//     bye    — his NFL team has no game this week
//     nflFa  — on no NFL team
//     poss   — every position he can play (optional; default [pos])
//     unknown — we couldn't identify him: never flagged, never offered as a fix
// opts: {projKnown, byesKnown} — false switches the projection / bye checks off
//   (a failed feed must not flag every starter).
//
// Returns issues: [{level, kind, slot, player, reasons, fix}]
//   level 'red'    — a problem the roster can fix right now
//         'yellow' — a problem nothing on the bench can (or could) fix — "Caution", drawn BLUE
//         'orange' — too late: kicked off, though a fix existed before kickoff
//   kind  'empty' | 'problem' | 'bench'

const CM_OUT = new Set(['OUT', 'IR', 'SUS', 'NA', 'PUP', 'DNR', 'COV', 'DNP', 'O',
  'SUSPENSION', 'INJURY_RESERVE', 'INJURED_RESERVE']);

// A bench player clearly better than a starter: BOTH tests, and season PPG agreeing
// when both have played 2+ games. Strict on purpose — this flags "forgot to start
// Chase", never a defensible start/sit call.
const CM_BENCH_MIN_GAIN  = 6;      // projected points
const CM_BENCH_MIN_RATIO = 1.75;   // bench proj ÷ starter proj
const CM_BENCH_IDP_RATIO = 2.5;    // IDP: Sleeper's IDP projections are too noisy for 1.75×
const CM_IDP = new Set(['DL', 'LB', 'DB']);
const CM_PPG_MIN_GP      = 2;

// Out with a real projection and his game under way = ruled out after kickoff.
const cmHurtInGame = p => !!p.locked && cmIsOut(p.inj) && p.proj > 0;
const cmIsOut = s => CM_OUT.has(String(s || '').toUpperCase().replace(/\s+/g, '_'));

// Sleeper is slow to clear a status, so an Out / IR tag only counts once the
// projection agrees (0). Projected points = he's expected to play (the user's call).
// With no projection feed the tag is all there is, so it counts.
const cmOutNow = (p, opts = {}) => cmIsOut(p.inj) && (opts.projKnown === false || !(p.proj > 0));

// Why this player shouldn't be in a lineup this week ([] = nothing wrong).
function cmProblems(p, opts = {}) {
  const r = [];
  if (p.unknown) return r;
  if (cmOutNow(p, opts)) r.push(cmInjLabel(p.inj));
  if (p.nflFa) r.push('not on an NFL team');
  else if (p.bye && opts.byesKnown !== false) r.push('on bye');
  if (opts.projKnown !== false && !(p.proj > 0) && !p.bye && !p.nflFa && !cmOutNow(p, opts)) r.push('projected 0');
  return r;
}
function cmInjLabel(s) {
  const u = String(s || '').toUpperCase().replace(/\s+/g, '_');
  return ({ O: 'Out', OUT: 'Out', IR: 'on IR', INJURY_RESERVE: 'on IR', INJURED_RESERVE: 'on IR', PUP: 'on PUP',
    SUS: 'suspended', SUSPENSION: 'suspended', NA: 'NA (not active)', DNR: 'DNR', COV: 'COVID list', DNP: 'DNP' })[u] || u;
}

// Someone who could be put in today: healthy, has a game, a projection, not kicked off.
// opts.ignoreLock asks "was there a fix before kickoff?" — for the orange case.
const cmStartable = (p, opts) => (!p.locked || opts.ignoreLock) && !p.unknown && cmProblems(p, opts).length === 0;
const cmFits = (elig, p) => (p.poss && p.poss.length ? p.poss : [p.pos]).some(x => elig.includes(x));

// Every way bench player b can take slot i: directly, or by sliding a starter from
// another slot into i and b into the slot he leaves (one hop — a flex is the widest
// slot there is, so a second hop never widens the pool). Returns the move or null.
function cmFillPlan(team, i, b) {
  const s = team.slots[i];
  if (cmFits(s.elig, b)) return { via: null };
  for (let j = 0; j < team.slots.length; j++) {
    if (j === i) continue;
    const t = team.slots[j], c = t.cur;
    if (!c || c.locked) continue;
    if (cmFits(s.elig, c) && cmFits(t.elig, b)) return { via: { player: c, from: t.label } };
  }
  return null;
}

// The best startable bench player for slot i (by projection), with how he gets there.
function cmBestFill(team, i, opts, pred = () => true) {
  let best = null;
  for (const b of team.bench || []) {
    if (!cmStartable(b, opts) || !pred(b)) continue;
    const plan = cmFillPlan(team, i, b);
    if (!plan) continue;
    if (!best || (b.proj || 0) > (best.player.proj || 0)) best = { player: b, via: plan.via };
  }
  return best;
}

function cmClearlyBetter(b, c) {
  const bp = b.proj || 0, cp = Math.max(0, c.proj || 0);
  const ratio = CM_IDP.has(b.pos) || CM_IDP.has(c.pos) ? CM_BENCH_IDP_RATIO : CM_BENCH_MIN_RATIO;
  if (bp < cp + CM_BENCH_MIN_GAIN || bp < cp * ratio) return false;
  if ((b.gp || 0) >= CM_PPG_MIN_GP && (c.gp || 0) >= CM_PPG_MIN_GP && b.ppg != null && c.ppg != null) {
    return b.ppg > c.ppg;
  }
  return true;
}

function cmScanTeam(team, opts = {}) {
  const issues = [];
  team.slots.forEach((s, i) => {
    const c = s.cur;
    // No fix now, but one before kickoff: too late, not a roster hole → orange.
    const late = () => cmBestFill(team, i, { ...opts, ignoreLock: true });
    if (!c) {
      const fix = cmBestFill(team, i, opts);
      if (fix) { issues.push({ level: 'red', kind: 'empty', slot: s.label, player: null, reasons: ['empty slot'], fix }); return; }
      const was = late();
      issues.push(was
        ? { level: 'orange', kind: 'empty', slot: s.label, player: null, reasons: ['empty slot — everyone who could fill it has played'], fix: null }
        : { level: 'yellow', kind: 'empty', slot: s.label, player: null, reasons: ['empty slot — nothing on the bench can fill it'], fix: null });
      return;
    }
    // Hurt during his game: Out now, but he was projected and his game has started,
    // so he was a fine start when the lineup locked. Not a lineup problem this week.
    if (cmHurtInGame(c)) return;
    const reasons = cmProblems(c, opts);
    if (reasons.length) {
      if (c.locked) {
        // Kicked off: orange if the bench had a usable replacement before kickoff,
        // caution if it didn't (e.g. a QB projected 0 with only 0-projected QBs behind him).
        issues.push(late()
          ? { level: 'orange', kind: 'problem', slot: s.label, player: c, reasons, fix: null }
          : { level: 'yellow', kind: 'problem', slot: s.label, player: c, reasons: [...reasons, 'nothing on the bench could replace him'], fix: null });
        return;
      }
      const fix = cmBestFill(team, i, opts);
      if (fix) { issues.push({ level: 'red', kind: 'problem', slot: s.label, player: c, reasons, fix }); return; }
      const was = late();
      issues.push(was
        ? { level: 'orange', kind: 'problem', slot: s.label, player: c, reasons: [...reasons, 'everyone who could replace him has played'], fix: null }
        : { level: 'yellow', kind: 'problem', slot: s.label, player: c, reasons: [...reasons, 'nothing on the bench can replace him'], fix: null });
      return;
    }
    if (opts.projKnown === false || c.unknown) return;
    // A clearly better player left on the bench. After kickoff (starter locked) the
    // bench player may have played too — still worth showing, in orange.
    if (c.locked) {
      let best = null;
      for (const b of team.bench || []) {
        if (b.unknown || cmProblems(b, opts).length || !cmClearlyBetter(b, c)) continue;
        const plan = cmFillPlan(team, i, b);
        if (plan && (!best || b.proj > best.player.proj)) best = { player: b, via: plan.via };
      }
      if (best) issues.push({ level: 'orange', kind: 'bench', slot: s.label, player: c, reasons: ['a clearly better player sat'], fix: best });
      return;
    }
    const fix = cmBestFill(team, i, opts, b => cmClearlyBetter(b, c));
    if (fix) issues.push({ level: 'red', kind: 'bench', slot: s.label, player: c, reasons: ['clearly better player on the bench'], fix });
  });
  return issues;
}

const CM_LEVEL_RANK = { red: 0, orange: 1, yellow: 2 };
function cmWorst(issues) {
  let w = null;
  for (const x of issues) if (w == null || CM_LEVEL_RANK[x.level] < CM_LEVEL_RANK[w]) w = x.level;
  return w;
}

const cmApi = { CM_OUT, CM_BENCH_MIN_GAIN, CM_BENCH_MIN_RATIO, CM_BENCH_IDP_RATIO, CM_PPG_MIN_GP,
  cmIsOut, cmHurtInGame, cmProblems, cmFillPlan, cmBestFill, cmClearlyBetter, cmScanTeam, cmWorst };
if (typeof module !== 'undefined' && module.exports) module.exports = cmApi;
