// ════════════════════════════════════════════════════════════════════════════
// Per-player and per-roster scoring helpers.
//
// These once backed a "Contender Rank" column on League Summaries and the
// League Analyzer. That column is gone — playoff odds answer the same question
// ("how good is this team right now") without leaning on ADP, which moves
// around too much to compare leagues against each other. What's left has three
// live consumers:
//   • the Scout tab (index.html)         → crPlayerPpg, for positional ranks
//   • the guillotine Power Score          → crScoreRoster, projections mode only
//   • the Analyzer's Trade Targets panel  → crScoreClay / crScoreSleeper
//
// Two valuation modes survive because Scout still uses both:
//   'adp'         → aggregate consensus ADP (JuiceBoxOne sheet: FantasyPros/
//                   ESPN/Sleeper/Yahoo blend, 1000 / √rank decay), falling back
//                   to Sleeper's own search_rank for anyone the sheet doesn't
//                   cover (it's offense-only, ~200 players — no IDP, no deep bench).
//   'projections' → equal-weight average of Clay (ESPN), Sleeper season
//                   projections, and the user's own projections, each scored
//                   with the league's own scoring_settings.
//
// crScoreRoster sums a roster's best starters under a position-aware selection:
// 2 QB if SF (else 1), (RB/WR/TE slots + 1) each, then the best remaining
// flex-eligible players up to (starter_count + 3).
// ════════════════════════════════════════════════════════════════════════════

// Which positions can fill a flex-type roster slot, and the order to fill them:
// narrowest first, so a wide slot never takes a player only a narrow one could use.
const SLOT_ELIG = {
  FLEX:       ['RB', 'WR', 'TE'],
  WRRB_FLEX:  ['RB', 'WR'],
  REC_FLEX:   ['WR', 'TE'],
  SUPER_FLEX: ['QB', 'RB', 'WR', 'TE'],
  IDP_FLEX:   ['DL', 'LB', 'DB'],
};
const FLEX_ORDER = ['WRRB_FLEX', 'REC_FLEX', 'FLEX', 'SUPER_FLEX', 'IDP_FLEX'];

// Every position a Sleeper player can be slotted at: his `position` plus his
// `fantasy_positions` (an LB listed DL/LB can start in a DL slot — Sleeper's own
// slot picker only lists primary DLs, but the write is accepted). `norm` maps a
// raw position to a slot position (crNormPos by default); unknowns drop out.
function playerPosList(p, norm = crNormPos) {
  if (!p) return [];
  const out = [];
  for (const raw of [p.position, ...(p.fantasy_positions || [])]) {
    const n = norm(raw);
    if (n && !out.includes(n)) out.push(n);
  }
  return out;
}

// Fixes what a slot-by-slot greedy fill gets wrong once one player can play two
// positions: slots LB, DL with X (DL/LB 10), Y (LB 8), Z (DL 2) — greedy puts X at
// LB and Z at DL (12) when X at DL + Y at LB is 18. Repeats the best single move
// until none helps: a bench player c takes slot i, and the man there either goes
// to the bench or slides into another slot j, benching whoever held j.
//   assign    slot → item | null (mutated)      bench  unused items (mutated)
//   fits(item, slotIdx)    val(item) → number, or null = not comparable (never moved)
//   canChange(slotIdx)
function lineupImprove(assign, bench, fits, val, canChange = () => true) {
  const v = it => (it == null ? 0 : val(it));
  for (let guard = 0; guard < 100; guard++) {
    let best = null;
    for (const c of bench) {
      const vc = v(c);
      if (vc == null) continue;
      for (let i = 0; i < assign.length; i++) {
        if (!canChange(i) || !fits(c, i)) continue;
        const a = assign[i], va = v(a);
        if (va == null) continue;
        if (vc - va > 1e-9 && (!best || vc - va > best.gain)) best = { gain: vc - va, c, i };
        if (a == null) continue;
        for (let j = 0; j < assign.length; j++) {
          if (j === i || !canChange(j) || !fits(a, j)) continue;
          const vb = v(assign[j]);
          if (vb == null) continue;
          if (vc - vb > 1e-9 && (!best || vc - vb > best.gain)) best = { gain: vc - vb, c, i, j };
        }
      }
    }
    if (!best) return assign;
    const { c, i, j } = best;
    bench.splice(bench.indexOf(c), 1);
    const out = j == null ? assign[i] : assign[j];
    if (j != null) assign[j] = assign[i];
    assign[i] = c;
    if (out != null) bench.push(out);
  }
  return assign;
}

function crNormPos(raw) {
  if (!raw) return null;
  const p = String(raw).toUpperCase();
  if (['QB','RB','WR','TE'].includes(p))           return p;
  if (['DE','DT','NT','IDL','DL'].includes(p))     return 'DL';
  if (['LB','ILB','OLB','MLB'].includes(p))        return 'LB';
  if (['CB','S','SS','FS','SAF','DB'].includes(p)) return 'DB';
  return null;
}

// Per-game points from Clay's season-total stat line, scored to this league.
function crScoreClay(clay, scoring) {
  if (!clay || !clay.gm) return null;
  const pts =
    (clay.pass_yds || 0) * (scoring.pass_yd  ?? 0.04) +
    (clay.pass_td  || 0) * (scoring.pass_td  ?? 4)    +
    (clay.int      || 0) * (scoring.pass_int ?? -2)   +
    (clay.rush_yds || 0) * (scoring.rush_yd  ?? 0.1)  +
    (clay.rush_td  || 0) * (scoring.rush_td  ?? 6)    +
    (clay.rec      || 0) * (scoring.rec      ?? 1)    +
    (clay.rec_yds  || 0) * (scoring.rec_yd   ?? 0.1)  +
    (clay.rec_td   || 0) * (scoring.rec_td   ?? 6);
  return pts / clay.gm;
}

// Per-game points from Sleeper's projected stat line, scored to this league.
// Weekly projections have no gp → treat the line as already per-game.
function crScoreSleeper(proj, scoring) {
  if (!proj) return null;
  const pts =
    (proj.pass_yd  || 0) * (scoring.pass_yd  ?? 0.04) +
    (proj.pass_td  || 0) * (scoring.pass_td  ?? 4)    +
    (proj.pass_int || 0) * (scoring.pass_int ?? -2)   +
    (proj.rush_yd  || 0) * (scoring.rush_yd  ?? 0.1)  +
    (proj.rush_td  || 0) * (scoring.rush_td  ?? 6)    +
    (proj.rec      || 0) * (scoring.rec      ?? 1)    +
    (proj.rec_yd   || 0) * (scoring.rec_yd   ?? 0.1)  +
    (proj.rec_td   || 0) * (scoring.rec_td   ?? 6)    +
    (proj.bonus_rec_te || 0) * (scoring.bonus_rec_te ?? 0);
  const gp = proj.gp || 1;
  return pts / gp;
}

// A single player's value for the active mode.
// ctx = { mode, players, clayMap, sleeperProjMap, userProjMap, scoring, aggAdpMap }
function crPlayerPpg(pid, ctx) {
  if (ctx.mode === 'adp') {
    // Prefer the aggregate consensus sheet; fall back to Sleeper's own
    // search_rank for anyone it doesn't cover (IDP, deep bench).
    const rank = ctx.aggAdpMap?.[pid] ?? ctx.players?.[pid]?.search_rank;
    return rank ? 1000 / Math.sqrt(rank) : 0;
  }
  const vals = [];
  const clay = ctx.clayMap?.[pid];
  if (clay) { const v = crScoreClay(clay.stats, ctx.scoring); if (v !== null) vals.push(v); }
  const slp = ctx.sleeperProjMap?.[pid];
  if (slp) { const v = crScoreSleeper(slp, ctx.scoring); if (v !== null) vals.push(v); }
  const usr = ctx.userProjMap?.[pid];
  if (usr?.ppg != null) vals.push(usr.ppg); // pre-computed PPR; approximate
  return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : 0;
}

// Summed starter value for one roster's player ids.
// ctx additionally carries { rosterPositions }.
function crScoreRoster(playerIds, ctx) {
  const starterSlots = (ctx.rosterPositions || []).filter(p => !['BN','IR','TAXI'].includes(p));
  const starterCount = starterSlots.length;

  const isSF = starterSlots.includes('SUPER_FLEX');
  const qbTarget = isSF ? 2 : 1;
  const rbTarget = starterSlots.filter(s => s === 'RB').length + 1;
  const wrTarget = starterSlots.filter(s => s === 'WR').length + 1;
  const teTarget = starterSlots.filter(s => s === 'TE').length + 1;
  const fixedCount = qbTarget + rbTarget + wrTarget + teTarget;
  const flexTarget = Math.max(0, (starterCount + 3) - fixedCount);

  const scored = (playerIds || []).map(pid => {
    const pos = crNormPos(ctx.players?.[pid]?.position);
    if (!['QB','RB','WR','TE'].includes(pos)) return null;
    return { pid, pos, ppg: crPlayerPpg(pid, ctx) };
  }).filter(Boolean);

  const byPos = { QB: [], RB: [], WR: [], TE: [] };
  for (const p of scored) byPos[p.pos].push(p);
  for (const pos of ['QB','RB','WR','TE']) byPos[pos].sort((a, b) => b.ppg - a.ppg);

  const used = new Set();
  let total = 0;
  const take = (pos, n) => {
    let taken = 0;
    for (const p of byPos[pos]) {
      if (taken >= n) break;
      if (used.has(p.pid)) continue;
      used.add(p.pid); total += p.ppg; taken++;
    }
  };
  take('QB', qbTarget);
  take('RB', rbTarget);
  take('WR', wrTarget);
  take('TE', teTarget);

  if (flexTarget > 0) {
    const remaining = scored
      .filter(p => !used.has(p.pid) && ['RB','WR','TE'].includes(p.pos))
      .sort((a, b) => b.ppg - a.ppg);
    for (let i = 0; i < Math.min(flexTarget, remaining.length); i++) {
      total += remaining[i].ppg;
    }
  }
  return total;
}

// Fetch + index the three projection sources, keyed by Sleeper player id.
// opts = { apiBase, season, authed, byName }  (byName: lowercased name → sleeperId)
// Returns { clayMap, sleeperProjMap, userProjMap }.
async function crLoadProjectionData(opts) {
  const { apiBase, season, authed, byName } = opts;
  const clayMap = {}, sleeperProjMap = {}, userProjMap = {};

  const fetches = [
    fetch(`${apiBase}/projections/external?source=clay&season=${season}`).then(r => r.ok ? r.json() : null).catch(() => null),
    fetch(`${apiBase}/sleeper/projections/nfl/regular/${season}/1`).then(r => r.ok ? r.json() : null).catch(() => null),
  ];
  if (authed) fetches.push(
    fetch(`${apiBase}/projections/ppg?season=${season}`, { credentials: 'include' }).then(r => r.ok ? r.json() : null).catch(() => null)
  );
  const [clayRes, sleeperRes, userRes] = await Promise.all(fetches);

  if (clayRes?.players) {
    for (const p of clayRes.players) {
      const pid = byName[normName(p.player_name)];
      if (pid) clayMap[pid] = { stats: p };
    }
  }
  if (sleeperRes && typeof sleeperRes === 'object') {
    for (const [pid, proj] of Object.entries(sleeperRes)) {
      if (proj && typeof proj === 'object') sleeperProjMap[pid] = proj;
    }
  }
  if (userRes && typeof userRes === 'object') {
    for (const [name, ppg] of Object.entries(userRes)) {
      const pid = byName[normName(name)];
      if (pid) userProjMap[pid] = { ppg };
    }
  }
  return { clayMap, sleeperProjMap, userProjMap };
}

// ── ESPN scoring settings → Sleeper-shaped scoring_settings ───────────────────
// ESPN's league scoring (settings.scoringSettings.scoringItems) is keyed by a
// numeric statId, not field names. This maps the ones that matter for
// QB/RB/WR/TE valuation onto the SAME field names Sleeper's own scoring_settings
// (and its player stat-projection lines) use, so crScoreSleeper()/
// computeProjPts() work on ESPN leagues completely unchanged — no separate
// ESPN scoring formula needed. Kicker/D-ST/return-TD categories are
// intentionally not mapped: crScoreRoster only ever scores QB/RB/WR/TE, and an
// unmapped statId is a silent no-op (crScoreSleeper only applies a
// scoring_settings key that also exists on the stat line), never a wrong number.
//
// statId source: SETTINGS_SCORING_FORMAT_MAP in the public espn-api project
// (github.com/cwendt94/espn-api/blob/master/espn_api/football/constant.py) —
// cross-checked against a real league's live scoringItems response (a
// 0.5-PPR, 1QB, no-TEP league) before trusting it: statId 53→0.5 matched the
// league's known half-PPR setting, statId 6→0.5 ("every 10 passing yards")
// and lineupSlotCounts confirmed 1QB (no slot 0 or 7... — see numQbs below).
const ESPN_STAT_TO_FIELD = {
  4: 'pass_td', 20: 'pass_int', 19: 'pass_2pt',
  25: 'rush_td', 26: 'rush_2pt',
  43: 'rec_td', 44: 'rec_2pt',
  72: 'fum_lost',
};
// Yardage categories: ESPN lets a league pick EITHER a flat per-yard rate (the
// "direct" statId) OR a bucketed "every N yards" rate (a different statId per
// N) — never both for the same category. Both normalize to a continuous
// per-yard rate (points ÷ N for the bucketed form) to match Sleeper's shape.
const ESPN_YARDAGE_STATS = {
  pass_yd: { direct: 3,  everyN: { 5: 5, 6: 10, 7: 20, 8: 25, 9: 50, 10: 100 } },
  rush_yd: { direct: 24, everyN: { 27: 5, 28: 10, 29: 20, 30: 25, 31: 50, 32: 100 } },
  rec_yd:  { direct: 42, everyN: { 47: 5, 48: 10, 49: 20, 50: 25, 51: 50, 52: 100 } },
};
// "Each reception" (53) is what ESPN's UI actually writes for the PPR dial in
// practice (confirmed live); 41 ("Receptions") is the same category under a
// slightly different label in the reference table and is mapped defensively
// in case a league is ever configured through it instead.
const ESPN_REC_STAT_IDS = [53, 41];
const ESPN_TE_POSITION_ID = 6; // POSITION_MAP: TE — pointsOverrides key for a TE-specific reception bonus (TEP)

// opts = { settings } — the `settings` object from an ESPN mSettings response.
// Returns { scoring, numQbs, ppr, bonusRecTe }.
function crParseEspnScoring(settings) {
  const items = settings?.scoringSettings?.scoringItems || [];
  const scoring = {};
  let bonusRecTe = 0;

  for (const item of items) {
    if (ESPN_REC_STAT_IDS.includes(item.statId)) {
      scoring.rec = item.points ?? 0;
      const teOverride = item.pointsOverrides?.[String(ESPN_TE_POSITION_ID)];
      if (teOverride != null) bonusRecTe = teOverride - (item.points ?? 0);
      continue;
    }
    const field = ESPN_STAT_TO_FIELD[item.statId];
    if (field) { scoring[field] = item.points ?? 0; continue; }
    for (const [ydField, cfg] of Object.entries(ESPN_YARDAGE_STATS)) {
      if (item.statId === cfg.direct) { scoring[ydField] = item.points ?? 0; break; }
      const n = cfg.everyN[item.statId];
      if (n) { scoring[ydField] = (item.points ?? 0) / n; break; }
    }
  }

  // POSITION_MAP: QB=0 (lineup slot), OP=7 (the true superflex/"any offensive
  // player" slot — NOT the generic RB/WR/TE flex slots, which are 3/5/23).
  const lineupSlots = settings?.rosterSettings?.lineupSlotCounts || {};
  const numQbs = ((lineupSlots['0'] ?? 0) >= 2 || (lineupSlots['7'] ?? 0) > 0) ? 2 : 1;

  // ESPN models TE premium as a pointsOverride on the reception category rather
  // than a stat of its own, so it falls out of the statId loop above as a bare
  // number. Sleeper's own scoring_settings AND its projection stat lines both use
  // a `bonus_rec_te` key, so putting it back into `scoring` under that name is
  // all any consumer needs — crScoreSleeper already reads it, and
  // computeProjPts is a plain dot product over the stat line. Still returned
  // separately as well, since the FantasyCalc value multipliers in analyzer.html
  // / trade-analyzer.html want the raw bonus, not a scoring key.
  if (bonusRecTe) scoring.bonus_rec_te = bonusRecTe;

  return { scoring, numQbs, ppr: scoring.rec ?? 1, bonusRecTe };
}

// POSITION_MAP-derived (see crParseEspnScoring's source comment above):
// converts ESPN's lineupSlotCounts into the same Sleeper-shaped flat
// rosterPositions array Sleeper's own roster_positions field already is
// (['QB','RB','RB',...,'FLEX','BN',...]) — used by both pages' playoff-odds
// lineup optimizers. D/ST(16) and K(17) slots are dropped — this app never
// scores kickers/defense in either sim (crNormPos() drops them for Sleeper
// too), so it's a pre-existing, consistent gap, not new for ESPN.
// ESPN defaultPositionId → position (5 = kicker, 16 = D/ST).
const ESPN_POS_MAP = { 1:'QB', 2:'RB', 3:'WR', 4:'TE', 5:'K', 6:'DL', 7:'LB', 8:'DB', 9:'DL', 10:'DL', 12:'LB', 13:'LB', 14:'DB', 15:'DB', 16:'DEF' };
// ESPN proTeamId → NFL abbreviation (Sleeper-compatible).
const ESPN_TEAM_MAP = {1:'ATL',2:'BUF',3:'CHI',4:'CIN',5:'CLE',6:'DAL',7:'DEN',8:'DET',9:'GB',10:'TEN',11:'IND',12:'KC',13:'LV',14:'LAR',15:'MIA',16:'MIN',17:'NE',18:'NO',19:'NYG',20:'NYJ',21:'PHI',22:'ARI',23:'PIT',24:'LAC',25:'SF',26:'SEA',27:'TB',28:'WAS',29:'CAR',30:'JAX',33:'BAL',34:'HOU'};

const ESPN_SLOT = {
  0:'QB', 2:'RB', 4:'WR', 6:'TE',
  3:'WRRB_FLEX', 5:'REC_FLEX', 23:'FLEX', 7:'SUPER_FLEX',
  16:'DEF', 17:'K',
  8:'DL', 9:'DL', 11:'DL', 10:'LB', 12:'DB', 13:'DB', 14:'DB', 15:'IDP_FLEX',
  20:'BN', 21:'IR', 24:'IR',
};
// One roster position per slot in ESPN's lineupSlotCounts. `fold` maps a slot name
// to what the tool wants, or to null to leave it out.
function espnSlotList(lineupSlotCounts, fold = n => n) {
  const out = [];
  for (const [slotId, count] of Object.entries(lineupSlotCounts || {})) {
    const label = ESPN_SLOT[Number(slotId)] && fold(ESPN_SLOT[Number(slotId)]);
    if (!label) continue;
    for (let i = 0; i < count; i++) out.push(label);
  }
  return out;
}
const ESPN_ODDS_SLOT = { QB:'QB', RB:'RB', WR:'WR', TE:'TE', FLEX:'FLEX', WRRB_FLEX:'FLEX', REC_FLEX:'FLEX', SUPER_FLEX:'SUPER_FLEX', BN:'BN', IR:'IR' };
function espnRosterPositionsFromSlotCounts(lineupSlotCounts) {
  return espnSlotList(lineupSlotCounts, n => ESPN_ODDS_SLOT[n]);
}

// The team in an ESPN league that belongs to this SWID. Co-owners count, and ESPN
// doesn't always agree with itself on the case of the {GUID}.
function espnIsMyTeam(team, swid) {
  const me = String(swid || '').toUpperCase();
  if (!me || !team) return false;
  return String(team.primaryOwner || '').toUpperCase() === me
      || (team.owners || []).some(o => String(o).toUpperCase() === me);
}
function espnMyTeam(teams, swid) {
  return (teams || []).find(t => espnIsMyTeam(t, swid)) || null;
}

// ── League format ───────────────────────────────────────────────────────────
function leagueIsDynasty(lg) {
  if (!lg || lg.source === 'espn' || String(lg.league_id || '').startsWith('espn_')) return false;
  return lg.settings?.type === 2;
}
// "Dynasty", "Keeper", "Redraft" — best ball and ESPN are each caller's own wording.
function leagueFormatLabel(lg) {
  if (leagueIsDynasty(lg)) return 'Dynasty';
  return lg?.source !== 'espn' && lg?.settings?.type === 1 ? 'Keeper' : 'Redraft';
}

// The Format / Mode / Type pill groups on the Weekly Recap and Live Matchups.
const LEAGUE_SCOPE_FILTERS = [
  { key: 'fmt',    lbl: 'Format', opts: [['all', 'All'], ['dynasty', 'Dynasty'], ['redraft', 'Redraft']] },
  { key: 'role',   lbl: 'Mode',   opts: [['all', 'All'], ['contender', 'Contenders'], ['rebuilder', 'Rebuilders']] },
  { key: 'lineup', lbl: 'Type',   opts: [['all', 'All'], ['lineup', 'Lineup'], ['bestball', 'Best Ball']] },
];

// Contender/rebuilder prefs as stored: the server's copy when signed in, this
// browser's otherwise. {lgId: {value, contender}}. What an untagged league means
// differs per page, so each caller applies its own default.
async function loadStoredLeaguePrefs(signedIn) {
  if (signedIn) {
    try {
      const r = await fetch(`${SH_API}/rootforme/prefs`, { credentials: 'include' });
      if (r.ok) return (await r.json()).prefs || {};
    } catch {}
    return {};
  }
  try { return JSON.parse(localStorage.getItem('rfm_prefs') || '{}'); } catch { return {}; }
}

// Save ONE league's pref, merged over what's stored, so a checkbox that only
// knows "contending?" never wipes the $ value set in the profile (and vice
// versa). The server upserts per league; signed out, this browser's copy.
// Returns the merged pref. `patch` is {contender?, value?}.
async function saveLeaguePref(signedIn, lgId, patch) {
  const stored = await loadStoredLeaguePrefs(signedIn);
  const pref = { value: 0, contender: true, ...(stored[lgId] || {}), ...patch };
  if (signedIn) {
    const r = await fetch(`${SH_API}/rootforme/prefs`, {
      method: 'POST', credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prefs: { [lgId]: pref } }),
    });
    if (!r.ok) throw new Error('Could not save');
  } else {
    stored[lgId] = pref;
    try { localStorage.setItem('rfm_prefs', JSON.stringify(stored)); } catch {}
  }
  return pref;
}

// Where contending leagues and $ stakes are edited (profile → Contending tab).
const PREFS_SETUP_URL = 'https://ffhistorian.com/profile/#contending';

// ESPN has no per-week matchup endpoint like Sleeper's — mMatchupScore returns
// the WHOLE season's schedule in one call (data.schedule[], each entry
// {matchupPeriodId, home:{teamId,totalPoints}, away:{teamId,totalPoints}}) —
// verified against espn-api's own scoreboard()/Matchup source, not guessed.
// Fetch once per league; a bye week's entry has no `away` key.
async function crFetchEspnSchedule(apiBase, espnLeagueId) {
  const r = await fetch(`${apiBase}/espn/fantasy/${espnLeagueId}?view=mMatchupScore`, { credentials: 'include' });
  if (!r.ok) throw new Error('ESPN schedule unavailable');
  const d = await r.json();
  return d.schedule || [];
}

// Groups a raw schedule (from crFetchEspnSchedule) into the SAME
// {week: [{roster_id, matchup_id}, ...]} shape Sleeper's matchups endpoint
// returns, for the given weeks — so the Sleeper-shaped simulation functions in
// both pages need zero ESPN-specific branching. Byes are dropped (no win/loss
// added that week, which is the correct simulation behavior).
function crEspnScheduleToMatchupsByWeek(schedule, weeks) {
  const byWeek = {};
  for (const w of weeks) {
    byWeek[w] = [];
    for (const m of schedule) {
      if (m.matchupPeriodId !== w || !m.home || !m.away) continue;
      const mid = `${w}_${m.home.teamId}`;
      byWeek[w].push({ roster_id: m.home.teamId, matchup_id: mid });
      byWeek[w].push({ roster_id: m.away.teamId, matchup_id: mid });
    }
  }
  return byWeek;
}

// Fetch + index the aggregate consensus ADP sheet, keyed by Sleeper player id.
// opts = { apiBase, byName }. Returns { [pid]: rank }. Offense-only (~200
// players) — anyone not found here is left for crPlayerPpg's search_rank fallback.
async function crLoadAggregateAdp(opts) {
  const { apiBase, byName } = opts;
  const aggAdpMap = {};
  try {
    const res  = await fetch(`${apiBase}/aggregate-adp`);
    const rows = res.ok ? await res.json() : null;
    if (Array.isArray(rows)) {
      for (const row of rows) {
        const pid = byName[normName(row.name)];
        if (pid) aggAdpMap[pid] = row.rank;
      }
    }
  } catch (_) {}
  return aggAdpMap;
}


// ── Sleeper trades ────────────────────────────────────────────────────────────
// A trade is a flat list of assets, each moving between two roster ids:
//   {kind:'player', pid, from, to}
//   {kind:'pick', season, round, orig, from, to}   orig = the roster the pick originally belonged to
// One shape for all three consumers: the Trades tab's "Analyze" deep link, the trade
// analyzer's "Propose in Sleeper", and (next) mass offers. Callers may hang a `label`
// on an asset for display; nothing here reads it.

// Every offer this app sends is a 2-day exploding offer. Sleeper's own "2 Days"
// option sends exactly send-time + 48h.
const SLEEPER_TRADE_EXPIRY_SECS = 2 * 86400;

// Sleeper's propose_trade, mirrored from a request captured on sleeper.com. The
// players go in variables as parallel key/value arrays (k_adds[i] lands on roster
// v_adds[i]; k_drops[i] leaves roster v_drops[i]); everything else is inlined into
// the query, as Sleeper's client does:
//   draft_picks   "orig,season,round,to,from"   — the same string the Trades tab parses
//   waiver_budget "from,to,amount"               — no FAAB support yet, so always []
//   expires_at    unix seconds
//   reject_transaction_id / _leg   the open offer this one replaces ({transaction_id, leg}
//                  as `replaces`). Sleeper's own Counter (an offer to me) and Modify (one
//                  I sent) are both this: one request that closes the old offer and
//                  sends the new one. Read from sleeper.com's client, 2026-12-16.
// Inlined values are validated first, so nothing but digits reaches the query text.
function sleeperProposeTradeBody(leagueId, assets, expiresAt, replaces) {
  const lg = String(leagueId);
  if (!/^\d+$/.test(lg)) throw new Error('Not a Sleeper league: ' + lg);
  const rid = v => { const n = Number(v); if (!Number.isInteger(n) || n <= 0) throw new Error('Bad roster id: ' + v); return n; };
  if (!assets?.length) throw new Error('Trade has no players or picks');
  const players = [], picks = [];
  for (const a of assets) {
    const from = rid(a.from), to = rid(a.to);
    if (from === to) throw new Error('An asset cannot move to the team sending it');
    if (a.kind === 'player') {
      if (!/^[A-Za-z0-9_]+$/.test(String(a.pid))) throw new Error('Bad player id: ' + a.pid);
      players.push({ pid: String(a.pid), from, to });
    } else if (a.kind === 'pick') {
      if (!/^\d{4}$/.test(String(a.season))) throw new Error('Bad pick season: ' + a.season);
      picks.push(`${rid(a.orig)},${a.season},${rid(a.round)},${to},${from}`);
    } else {
      throw new Error('Unknown trade asset: ' + a.kind);
    }
  }
  const exp = Math.floor(Number(expiresAt));
  if (!Number.isFinite(exp)) throw new Error('Bad expiry');
  let reject = '';
  if (replaces) {
    const id = String(replaces.transaction_id), leg = Number(replaces.leg);
    if (!/^\d+$/.test(id) || !Number.isInteger(leg) || leg < 0) throw new Error('Bad offer to replace: ' + id);
    reject = `,reject_transaction_id: "${id}",reject_transaction_leg: ${leg}`;
  }
  const query = `mutation propose_trade($k_adds: [String], $v_adds: [Int], $k_drops: [String], $v_drops: [Int]) {
        propose_trade(league_id: "${lg}",draft_picks: ${JSON.stringify(picks)},k_adds: $k_adds,v_adds: $v_adds,k_drops: $k_drops,v_drops: $v_drops,waiver_budget: [],expires_at: ${exp}${reject}){
          adds
          consenter_ids
          created
          creator
          drops
          league_id
          leg
          metadata
          roster_ids
          settings
          status
          status_updated
          transaction_id
          draft_picks
          type
          player_map
          waiver_budget
        }
      }`;
  return {
    operationName: 'propose_trade',
    variables: {
      k_adds:  players.map(p => p.pid), v_adds:  players.map(p => p.to),
      k_drops: players.map(p => p.pid), v_drops: players.map(p => p.from),
    },
    query,
  };
}

// One Sleeper GraphQL call through the worker proxy, which uses the signed-in
// user's stored token when no `token` is passed. Resolves to `data`; throws with
// Sleeper's own error message when it refuses.
async function sleeperGql({ apiBase, op, query, variables = {}, token }) {
  const headers = { 'Content-Type': 'application/json', 'X-Sleeper-Graphql-Op': op };
  if (token) headers['Authorization'] = token;
  const r = await fetch(`${apiBase}/graphql`, {
    method: 'POST', headers, credentials: 'include',
    body: JSON.stringify({ operationName: op, variables, query }),
  });
  const json = await r.json().catch(() => null);
  if (json?.errors?.length) throw new Error(json.errors[0].message || `Sleeper refused ${op}`);
  if (!r.ok) throw new Error(`Sleeper HTTP ${r.status} (${op})`);
  return json?.data;
}

// Sends the offer. Resolves to Sleeper's transaction
// ({transaction_id, status:'proposed', settings.expires_at, …}).
// `replaces` (an open transaction) makes it a counter — see sleeperProposeTradeBody.
async function sleeperProposeTrade({ apiBase, leagueId, assets, token, expiresAt, replaces }) {
  const exp  = expiresAt ?? Math.floor(Date.now() / 1000) + SLEEPER_TRADE_EXPIRY_SECS;
  const body = sleeperProposeTradeBody(leagueId, assets, exp, replaces);
  const data = await sleeperGql({ apiBase, op: body.operationName, query: body.query, variables: body.variables, token });
  const tx = data?.propose_trade;
  if (!tx?.transaction_id) throw new Error('Sleeper did not confirm the trade');
  return tx;
}

// ── Offer timer ──
// 'kickoff' (the default): the offer expires TRADE_KICKOFF_LEAD_SECS before the first
// game of any player IN THE TRADE, so it dies before any of them locks and needs no
// manual pull. 'eod': 11:59 PM today in the browser's time zone. '2d': Sleeper's own
// "2 Days". Sleeper's propose_trade takes any unix time (a kickoff-timed offer was sent
// and confirmed 2026-12-18); its presets are just a menu.
const TRADE_KICKOFF_LEAD_SECS = 30 * 60;
const TRADE_TIMERS = [
  { id: 'kickoff', label: '30 min before kickoff' },
  { id: 'eod',     label: 'End of today' },
  { id: '2d',      label: '2 days' },
];

// The NFL teams (Sleeper codes) of the players a trade moves; picks have none.
// teamOf(pid) is the host's lookup; a DEF's pid is its team code.
function tradeTeams(assets, teamOf) {
  const out = new Set();
  for (const a of assets || []) {
    if (a.kind !== 'player') continue;
    const t = teamOf?.(a.pid) || (/^[A-Z]{2,3}$/.test(String(a.pid)) ? String(a.pid) : null);
    if (t) out.add(t);
  }
  return out;
}

// Earliest kickoff still ahead of `nowMs` in /api/espn/games rows, in ms, or null —
// only games one of `teams` plays in when a set is given. A game that has started
// (state 'in'/'post', or a kickoff in the past) never counts: that player has already
// played this week, so his next game is next week's.
function tradeNextKickoff(games, nowMs = Date.now(), teams = null) {
  let best = null;
  for (const g of games || []) {
    if (g?.state && g.state !== 'pre') continue;
    if (teams && !teams.has(g?.home) && !teams.has(g?.away)) continue;
    const t = Date.parse(g?.kickoff);
    if (!Number.isFinite(t) || t <= nowMs) continue;
    if (best == null || t < best) best = t;
  }
  return best;
}

// First kickoff for `teams` across the loaded weeks (this week, then next): every
// player who still plays this week counts before anyone's next-week game.
function tradeTeamsKickoff(weeks, teams, nowMs = Date.now()) {
  if (!teams?.size) return null;
  for (const rows of weeks || []) {
    const k = tradeNextKickoff(rows, nowMs, teams);
    if (k) return k;
  }
  return null;
}

// The expires_at (unix seconds) for a timer, or {error} when it can't be honoured.
// A kickoff timer never quietly moves to a later game: if the first game is too close,
// that player is about to lock, which is exactly what the timer is for.
function tradeTimerExpiry(timer, { nowMs = Date.now(), kickoffMs = null } = {}) {
  if (timer === 'eod') {
    const d = new Date(nowMs); d.setHours(23, 59, 0, 0);
    if (d.getTime() < nowMs + 5 * 60 * 1000) return { error: 'Less than 5 minutes left in the day' };
    return { secs: Math.floor(d.getTime() / 1000) };
  }
  if (timer !== 'kickoff') return { secs: Math.floor(nowMs / 1000) + SLEEPER_TRADE_EXPIRY_SECS };
  if (!kickoffMs) return { error: 'No player in this trade has an upcoming game' };
  const secs = Math.floor(kickoffMs / 1000) - TRADE_KICKOFF_LEAD_SECS;
  if (secs * 1000 < nowMs + 60 * 1000) return { error: 'A player in this trade kicks off in under 31 minutes — too late for a kickoff timer' };
  return { secs };
}

// This week's and next week's /api/espn/games rows ([] outside the regular season —
// that endpoint only reads regular-season weeks). Memoised 5 min; throws when the week
// or the schedule can't be read, so an empty list always means "no games".
let _tradeSchedP = null, _tradeSchedAt = 0;
function tradeLoadSchedule(apiBase) {
  if (_tradeSchedP && Date.now() - _tradeSchedAt < 5 * 60 * 1000) return _tradeSchedP;
  _tradeSchedAt = Date.now();
  _tradeSchedP = (async () => {
    const st = await fetch(`${apiBase}/sleeper/state/nfl`).then(r => r.ok ? r.json() : null).catch(() => null);
    if (!st) throw new Error('Couldn’t read the NFL week');
    if (st.season_type !== 'regular') return [];
    const w0 = Math.max(1, Number(st.week) || 1);
    const weeks = [];
    for (let w = w0; w <= Math.min(w0 + 1, 18); w++) {
      const rows = await fetch(`${apiBase}/espn/games?week=${w}&season=${st.season}`).then(r => r.ok ? r.json() : null).catch(() => null);
      if (!Array.isArray(rows) || !rows.length) throw new Error('The NFL schedule didn’t load');
      weeks.push(rows);
    }
    return weeks;
  })();
  _tradeSchedP.catch(() => { _tradeSchedP = null; });
  return _tradeSchedP;
}

// One page's timer choice, shared by the Trade Analyzer and Mass Offers. Starts on
// 'kickoff', resolved per trade from its own players (teamOf(pid) → NFL team code).
// While the user hasn't picked a timer themselves, a trade the kickoff timer can't
// honour (picks only, nobody with a game ahead, too close, schedule unreadable) uses
// 2 days with a note instead of blocking Send. A timer the user picked is never
// changed for them. onChange redraws the host.
function tradeTimerCtl(apiBase, onChange, teamOf) {
  const c = { timer: 'kickoff', picked: false, sched: null };
  c.ensure = () => {
    if (c.timer !== 'kickoff' || (c.sched && !c.sched.err) || c.sched?.loading) return;
    c.sched = { loading: true };
    tradeLoadSchedule(apiBase)
      .then(weeks => { c.sched = { weeks }; })
      .catch(e => { c.sched = { err: e.message }; })
      .then(() => onChange?.());
  };
  c.set = v => {
    c.timer = TRADE_TIMERS.some(t => t.id === v) ? v : 'kickoff';
    c.picked = true;
    if (c.timer === 'kickoff' && c.sched?.err) c.sched = null;   // asked again: retry the read
    c.ensure();
    onChange?.();
  };
  const fallBack = (e) => c.picked || !e.error ? e
    : { ...tradeTimerExpiry('2d'), note: e.error + ' — using 2 days' };
  // {secs, note?} | {wait} | {error} for one trade's assets.
  c.expiryFor = (assets, nowMs = Date.now()) => {
    if (c.timer !== 'kickoff') return tradeTimerExpiry(c.timer, { nowMs });
    if (!c.sched || c.sched.loading) return { wait: true };
    if (c.sched.err) return fallBack({ error: c.sched.err });
    const kickoffMs = tradeTeamsKickoff(c.sched.weeks, tradeTeams(assets, teamOf), nowMs);
    return fallBack(tradeTimerExpiry('kickoff', { nowMs, kickoffMs }));
  };
  // At send: re-reads the schedule (memoised) so the time is current, not the panel's.
  c.resolve = async (assets) => {
    if (c.timer !== 'kickoff') return tradeTimerExpiry(c.timer);
    let weeks;
    try { weeks = await tradeLoadSchedule(apiBase); } catch (e) { return fallBack({ error: e.message }); }
    const kickoffMs = tradeTeamsKickoff(weeks, tradeTeams(assets, teamOf));
    return fallBack(tradeTimerExpiry('kickoff', { kickoffMs }));
  };
  // Send is allowed when at least one trade has a time.
  c.ready = (trades) => (trades || []).some(a => c.expiryFor(a).secs);
  // The select + when the offer(s) expire. `trades` is a list of asset lists: one for
  // the Trade Analyzer, one per offer for Mass Offers (then the line gives the range).
  c.html = ({ onchange, cls = '', trades = [] } = {}) => {
    const fmt = secs => new Date(secs * 1000).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    const opts = TRADE_TIMERS.map(t => `<option value="${t.id}" ${t.id === c.timer ? 'selected' : ''}>${esc(t.label)}</option>`).join('');
    const es = trades.map(a => c.expiryFor(a));
    const err = s => `<span style="color:var(--c-red);font-weight:600;">${esc(s)}</span>`;
    let when;
    if (es.some(e => e.wait)) when = 'reading the NFL schedule…';
    else if (es.length <= 1) {
      const e = es[0] || {};
      when = e.secs ? `expires ~${esc(fmt(e.secs))}${e.note ? ` <span style="opacity:.8;">(${esc(e.note)})</span>` : ''}` : err(e.error || '');
    } else {
      const ok = es.filter(e => e.secs).map(e => e.secs).sort((a, b) => a - b);
      const bad = es.filter(e => e.error).length, fb = es.filter(e => e.note).length;
      when = !ok.length ? err(es[0].error)
        : (ok[0] === ok[ok.length - 1] ? `all expire ~${esc(fmt(ok[0]))}` : `each its own time, ~${esc(fmt(ok[0]))} to ~${esc(fmt(ok[ok.length - 1]))}`)
          + (fb ? ` · ${fb} on 2 days (no player game ahead)` : '')
          + (bad ? ` · ${err(`${bad} can’t be timed and won’t send`)}` : '');
    }
    return `<div class="${cls}" style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
      <label>Offer timer <select onchange="${onchange}">${opts}</select></label><span>${when}</span></div>`;
  };
  return c;
}

// Every offer of mine still open in one Sleeper league, sent or received. Throws when
// Sleeper can't be read, so "none" always means none.
const tradeOfferLive = tx => tx?.status === 'proposed'
  && !(tx.settings?.expires_at && tx.settings.expires_at * 1000 <= Date.now());
async function sleeperOpenTrades({ apiBase, leagueId, rosterId, token }) {
  if (!/^\d+$/.test(String(leagueId)) || !Number.isInteger(Number(rosterId))) throw new Error('Bad league or roster');
  const op = 'league_transactions_filtered';
  const data = await sleeperGql({ apiBase, op, token, query: `query ${op} {
        ${op}(league_id: "${leagueId}", roster_id_filters: [${Number(rosterId)}], type_filters: ["trade"], leg_filters: [], status_filters: []){
          adds consenter_ids created creator draft_picks drops league_id leg metadata roster_ids settings status status_updated transaction_id type waiver_budget
        }
      }` });
  if (!Array.isArray(data?.[op])) throw new Error('Sleeper returned no trades');
  return data[op].filter(tradeOfferLive);
}

// One of them by transaction id, or null when it is no longer open (accepted,
// declined, withdrawn, expired).
async function sleeperOpenTrade({ txId, ...league }) {
  return (await sleeperOpenTrades(league)).find(t => String(t.transaction_id) === String(txId)) || null;
}

// ESPN's open offers (the mTransactions2 view) in Sleeper's transaction shape, with
// ESPN team and player ids. A proposal someone has already answered can stay in the
// list, so one that a later accept / decline names is dropped.
function espnOpenTrades(res) {
  const all = res?.transactions || [];
  const answered = new Set(all.filter(t => t.type !== 'TRADE_PROPOSAL' && t.relatedTransactionId).map(t => t.relatedTransactionId));
  const seen = new Set();
  return all.filter(t => t.type === 'TRADE_PROPOSAL' && t.status === 'PENDING' && !answered.has(t.id)
                      && !seen.has(t.id) && seen.add(t.id)).map(t => {
    const adds = {}, drops = {};
    for (const it of (t.items || [])) {
      if (!(it.fromTeamId > 0) || !(it.toTeamId > 0)) continue;   // a cut made to fit the trade, not part of it
      adds[it.playerId] = it.toTeamId; drops[it.playerId] = it.fromTeamId;
    }
    return { transaction_id: t.id, type: 'trade', status: 'proposed', from_roster: t.teamId,
             roster_ids: [...new Set([t.teamId, ...Object.values(adds), ...Object.values(drops)])],
             adds, drops, draft_picks: [], waiver_budget: [], created: t.proposedDate || null,
             settings: { expires_at: t.expirationDate ? Math.floor(t.expirationDate / 1000) : null } };
  }).filter(tradeOfferLive);
}

// The open offers between me and any of `withRids`, newest first: {tx, mine, rids}.
// Sleeper says who sent one by user id; the other platforms by roster (from_roster).
function tradeOffersWith(txs, { myRid, myUserId, withRids }) {
  return (txs || []).filter(tradeOfferLive).map(tx => ({
    tx,
    mine: tx.from_roster != null ? Number(tx.from_roster) === Number(myRid) : String(tx.creator) === String(myUserId),
    rids: [...new Set([...(tx.roster_ids || []), ...tradeAssetsFromSleeperTx(tx).flatMap(a => [a.from, a.to])].map(Number))],
  })).filter(o => o.rids.includes(Number(myRid)) && withRids.some(r => Number(r) !== Number(myRid) && o.rids.includes(Number(r))))
    .sort((a, b) => (b.tx.created || 0) - (a.tx.created || 0));
}

// FAAB in a trade: [{from, to, amount}], from either of Sleeper's two spellings.
const tradeFaab = tx => (tx?.waiver_budget || []).map(w => {
  const [from, to, amount] = typeof w === 'string' ? w.split(',') : [w.sender, w.receiver, w.amount];
  return { from: Number(from), to: Number(to), amount };
});

// ── Trade DM ──
// Proposing a trade does NOT message anyone — sleeper.com follows propose_trade
// with two more calls, mirrored here from a capture:
//   1. get_dm_by_members(members: [other user ids])  → the DM's dm_id, or nothing
//      when you've never messaged them — then create_dm(dm_type:"single") makes one
//   2. create_message(parent_type:"dm", attachment_type:"trade_dm", …) — the trade
//      card, whose attachment is a key/value list:
//        status                "proposed"
//        transactions_by_roster JSON {rosterId: {adds:[player], drops, added_picks,
//                                dropped_picks, added_budget, dropped_budget, status, user}}
//                                — everything is keyed by the roster RECEIVING it; the
//                                drops/dropped_* lists stay empty even for assets going out.
//                                added_picks: {roster_id: ORIGINAL roster, season, round,
//                                owner_id, previous_owner_id, original_owner_id} — all strings,
//                                and the *_owner_id fields are USER ids, not roster ids.
//                                added_budget: [{amount:"11"}] (no FAAB in our trades yet)
//        transaction_id / league_id
//        users_in_league_map   JSON {user_id: league user} — /league/{id}/users rows

// Player fields the card carries, in Sleeper's order.
const SLEEPER_DM_PLAYER_FIELDS = ['position','status','number','first_name','last_name','sport','team','player_id',
  'fantasy_positions','team_abbr','team_changed_at','injury_status','years_exp','news_updated'];

// opts = {tx, assets, leagueId, leagueUsers, rosterOwners:{rosterId: user_id}, players:{pid: Sleeper player}}
function sleeperTradeDmAttachment({ tx, assets, leagueId, leagueUsers, rosterOwners, players }) {
  const userById = Object.fromEntries((leagueUsers || []).map(u => [u.user_id, u]));
  const rids = [...new Set(assets.flatMap(a => [a.from, a.to]))].sort((a, b) => a - b);
  const byRoster = {};
  for (const rid of rids) {
    const user = userById[rosterOwners[rid]];
    if (!user) throw new Error(`no league user for roster ${rid}`);
    const adds = assets.filter(a => a.kind === 'player' && a.to === rid).map(a => {
      const p = players[a.pid] || {};
      const out = {};
      for (const f of SLEEPER_DM_PLAYER_FIELDS) out[f] = p[f] ?? null;
      out.player_id = String(a.pid);
      return out;
    });
    const added_picks = assets.filter(a => a.kind === 'pick' && a.to === rid).map(a => ({
      roster_id: String(a.orig), season: String(a.season), round: String(a.round),
      owner_id: rosterOwners[a.to] ?? null, previous_owner_id: rosterOwners[a.from] ?? null,
      original_owner_id: rosterOwners[a.orig] ?? null,
    }));
    byRoster[rid] = { adds, drops: [], added_picks, dropped_picks: [], added_budget: [], dropped_budget: [], status: 'proposed', user };
  }
  return {
    k: ['status', 'transactions_by_roster', 'transaction_id', 'league_id', 'users_in_league_map'],
    v: ['proposed', JSON.stringify(byRoster), String(tx.transaction_id), String(leagueId), JSON.stringify(userById)],
  };
}

// Sends the trade card into the DM with the other manager(s). Call after
// sleeperProposeTrade resolves; a failure here leaves the trade itself untouched.
// opts = sleeperTradeDmAttachment's opts + {apiBase, token?, leagueName, myUserId}
async function sleeperSendTradeDm(opts) {
  const { apiBase, token, tx, assets, leagueName, leagueUsers, rosterOwners, myUserId } = opts;
  const att = sleeperTradeDmAttachment(opts);
  const me  = (leagueUsers || []).find(u => u.user_id === myUserId);
  if (!me) throw new Error('couldn’t find you in this league’s users');
  const others = [...new Set(assets.flatMap(a => [a.from, a.to]))]
    .map(rid => rosterOwners[rid]).filter(uid => uid && uid !== myUserId);
  if (!others.length || others.some(uid => !/^\d+$/.test(String(uid)))) throw new Error('couldn’t identify the other manager');

  const dmData = await sleeperGql({ apiBase, token, op: 'get_dm_by_members', query: `query get_dm_by_members {
        get_dm_by_members(members: ${JSON.stringify(others.map(String))}){
          dm_id
          dm_type
          hidden_at
          last_author_avatar
          last_author_display_name
          last_author_real_name
          last_author_id
          last_message_id
          last_message_text
          last_message_text_map
          last_message_time
          last_pinned_message_id
          last_read_id
          member_can_invite
          recent_users
          title
        }
      }` });
  let dmId = dmData?.get_dm_by_members?.dm_id;
  if (!dmId) {
    // Never messaged them — sleeper.com creates the DM here. Only the one-on-one
    // form has been captured, so a 3-team trade with no existing group DM stops.
    if (others.length !== 1) throw new Error('no existing group DM with these managers');
    const created = await sleeperGql({ apiBase, token, op: 'create_dm', query: `mutation create_dm {
        create_dm(dm_type: "single", members: ${JSON.stringify(others.map(String))}){
          dm_id
          dm_type
          last_author_avatar
          last_author_display_name
          last_author_real_name
          last_author_id
          last_message_id
          last_message_text
          last_message_text_map
          last_message_time
          last_pinned_message_id
          last_read_id
          member_can_invite
          hidden_at
          recent_users
          title
        }
      }` });
    dmId = created?.create_dm?.dm_id;
  }
  if (!dmId || !/^\d+$/.test(String(dmId))) throw new Error('Sleeper returned no DM with this manager');

  const clientId = (crypto.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`);
  const data = await sleeperGql({ apiBase, token, op: 'create_message',
    variables: { text: `@${me.display_name} has proposed a trade in ${leagueName}`, k_attachment_data: att.k, v_attachment_data: att.v },
    query: `mutation create_message($text: String,$k_attachment_data: [String],$v_attachment_data: [String]) {
        create_message(parent_id: "${dmId}",client_id: "${clientId}",parent_type: "dm",text: $text,shard_min: null,shard_max: null,attachment_type: "trade_dm",k_attachment_data: $k_attachment_data,v_attachment_data: $v_attachment_data) {
          attachment
          author_avatar
          author_display_name
          author_real_name
          author_id
          author_is_bot
          author_role_id
          client_id
          created
          message_id
          parent_id
          parent_type
          pinned
          reactions
          user_reactions
          text
          text_map
        }
      }` });
  const msg = data?.create_message;
  if (!msg?.message_id) throw new Error('Sleeper did not confirm the message');
  return msg;
}

// Trade assets from a Sleeper transaction (GraphQL league_transactions_filtered or
// REST /transactions). Players: adds = where each lands, drops = where it left.
// Picks come as "orig,season,round,to,from" strings from GraphQL, or as
// {season, round, roster_id, owner_id, previous_owner_id} objects from REST.
// FAAB is ignored.
function tradeAssetsFromSleeperTx(tx) {
  const out = [];
  for (const [pid, to] of Object.entries(tx?.adds || {})) {
    const from = tx.drops?.[pid];
    if (from != null) out.push({ kind: 'player', pid: String(pid), from: Number(from), to: Number(to) });
  }
  for (const pk of (tx?.draft_picks || [])) {
    if (typeof pk === 'string') {
      const [orig, season, round, to, from] = pk.split(',');
      out.push({ kind: 'pick', season: String(season), round: Number(round), orig: Number(orig), from: Number(from), to: Number(to) });
    } else if (pk && typeof pk === 'object') {
      out.push({ kind: 'pick', season: String(pk.season), round: Number(pk.round), orig: Number(pk.roster_id),
                 from: Number(pk.previous_owner_id), to: Number(pk.owner_id) });
    }
  }
  return out;
}

// Compact URL form of a trade, for /trade-analyzer?league={id}&t={param}:
//   player  p{pid}~{from}~{to}
//   pick    k{season}.{round}.{orig}~{from}~{to}
// comma-joined. Unparseable tokens are dropped on read.
function tradeAssetsToParam(assets) {
  return (assets || []).map(a => a.kind === 'player'
    ? `p${a.pid}~${a.from}~${a.to}`
    : `k${a.season}.${a.round}.${a.orig}~${a.from}~${a.to}`).join(',');
}
function tradeAssetsFromParam(str) {
  const out = [];
  for (const tok of String(str || '').split(',')) {
    let m = tok.match(/^p([A-Za-z0-9_]+)~(\d+)~(\d+)$/);
    if (m) { out.push({ kind: 'player', pid: m[1], from: Number(m[2]), to: Number(m[3]) }); continue; }
    m = tok.match(/^k(\d{4})\.(\d+)\.(\d+)~(\d+)~(\d+)$/);
    if (m) out.push({ kind: 'pick', season: m[1], round: Number(m[2]), orig: Number(m[3]), from: Number(m[4]), to: Number(m[5]) });
  }
  return out;
}

// ── League ownership ─────────────────────────────────────────────────────────
// Everyone rostered by ANYONE in a league (its complement is the free-agent
// pool) plus one user's own roster — one fetch per league on either platform.
// Returns **null** when the league can't be read, never an empty pair: an empty
// `owned` reads as "nobody owns anyone", which paints a whole grid as free
// agents and inflates every availability count downstream.
//   espnId   — the NUMERIC ESPN id (not the 'espn_' prefixed one)
//   rosters  — an already-fetched Sleeper /rosters array, to skip the fetch
// copies: how many teams may roster the same player (MFL's rostersPerPlayer; 1
// everywhere else). `owned` holds players with no copy left to add, so "not in
// owned" still means "available" in a multi-copy league.
async function crLoadLeagueOwnership({ apiBase, leagueId, espn, espnId, season, swid,
                                       byName, sleeperUserId, rosters, copies = 1, espnPid }) {
  try {
    const owned = new Set(), mine = new Set();
    if (espn) {
      const id = espnId || String(leagueId).replace('espn_', '');
      const yr = season || String(new Date().getFullYear());
      const r  = await fetch(`${apiBase}/espn/fantasy/${id}?view=mRoster&view=mTeam&seasonId=${yr}`, { credentials: 'include' });
      if (!r.ok) return null;
      const d = await r.json();
      for (const team of (d.teams || [])) {
        const isMine = espnIsMyTeam(team, swid);
        for (const entry of (team.roster?.entries || [])) {
          const pl = entry.playerPoolEntry?.playerPoolEntry?.player || entry.playerPoolEntry?.player;
          if (!pl) continue;
          // A D/ST ("Chargers D/ST") never matches by name — Sleeper's DEF
          // player_id IS the team code, so map ESPN's proTeamId straight to it.
          const nm  = pl.fullName || `${pl.firstName || ''} ${pl.lastName || ''}`.trim();
          const pid = espnPid ? espnPid(pl) : pl.defaultPositionId === 16
            ? (ESPN_TEAM_MAP[pl.proTeamId] || null)
            : byName?.[normName(nm)];
          if (!pid) continue;
          owned.add(String(pid));
          if (isMine) mine.add(String(pid));
        }
      }
    } else {
      let list = rosters;
      if (!list?.length) {
        const r = await fetch(`${apiBase}/sleeper/league/${leagueId}/rosters`);
        if (!r.ok) return null;
        list = await r.json() || [];
      }
      const count = {};
      for (const roster of list) {
        const isMine = !!sleeperUserId && roster.owner_id === sleeperUserId;
        for (const pid of (roster.players || [])) {
          count[pid] = (count[pid] || 0) + 1;
          if (count[pid] >= (copies || 1)) owned.add(String(pid));
          if (isMine) mine.add(String(pid));
        }
      }
    }
    return { owned, mine };
  } catch { return null; }
}

// ════════════════════════════════════════════════════════════════════════════
// MY RANKS BADGES (mrb*)
// ════════════════════════════════════════════════════════════════════════════
// "RB12 · #27" beside a player's name, read off one of your My Ranks sets, on
// the two standalone pages that value rosters — analyzer.html and
// trade-analyzer.html. It is an IDENTIFIER, not a valuation: FantasyCalc still
// drives every number those pages sum, because a rank is ordinal and a roster
// total is a sum (WR1 + WR2 is not 3). This just says where your own board has
// the player, next to the market's price for him.
//
// The set is picked PER FORMAT and remembered per format (mrbSourceKey): a
// dynasty league and a redraft league want different boards, and choosing one
// must not re-point the other. My Ranks has no dynasty/redraft flag of its own
// — a set is just {id, name} — so "the dynasty source" means whichever named
// set you pick while looking at a dynasty league.
//
// HOW PRECISE THE NUMBER IS. My Ranks stores a tier per player and nothing
// else, so the order INSIDE a tier is the FantasyCalc tiebreak, not an opinion
// your board ever expressed — the same fact the grid's delta handles by
// comparing tier midpoints. Here the overall number is a locator rather than a
// measurement, so it is shown as-is and the tier rides along in the tooltip;
// read a gap of a few spots inside one tier as noise.

const MRB_LS_PREFIX = 'mrb_source_';   // + 'dynasty' | 'redraft'

const MRB = {
  sources:     null,   // [{id, label, rankings?}] — fetched once per page
  index:       {},     // {pid: {overall, posRank, tier, pos}}
  cache:       {},     // {sourceId: index} — switching back does not refetch
  sourceId:    null,
  sourceLabel: '',
  format:      'redraft',
  unmatched:   0,
  error:       null,
};

// The set list from myranks.ffhistorian.com. Pure — it RETURNS the list rather
// than assigning it, so the grid (mrgLoadSources) and the badges share one
// definition of the id scheme instead of drifting apart.
async function mrbFetchSources() {
  const [dataRes, setsRes] = await Promise.all([
    fetch(MYRANKS_API + '/api/myranks/data',  { credentials: 'include' }),
    fetch(MYRANKS_API + '/api/myranks/sets',  { credentials: 'include' }),
  ]);
  if (!dataRes.ok || !setsRes.ok) throw new Error('Could not load your My Ranks sets — sign in at myranks.ffhistorian.com');
  const [data, sets] = await Promise.all([dataRes.json(), setsRes.json()]);

  const out = [];
  if (data.rankings?.length) out.push({ id: 'primary', label: data.name || 'My Rankings', rankings: data.rankings });
  for (const s of (sets.sets || [])) out.push({ id: 'set:' + s.id, label: s.name });
  for (const s of (sets.sharedSets || [])) {
    out.push({
      id: String(s.id),
      label: s.is_primary
        ? (s.owner_name ? `${s.owner_name}'s Rankings` : 'Shared Rankings')
        : (s.owner_name ? `${s.name} (${s.owner_name})` : s.name),
    });
  }
  return out;
}

// One set's rows. `sources` is consulted first because the primary board
// already arrived inline with the list.
async function mrbFetchRanksFor(id, sources) {
  const src = (sources || []).find(s => s.id === id);
  if (src?.rankings) return src.rankings;
  const url = id.startsWith('primary:') ? `/api/myranks/data?owner_id=${encodeURIComponent(id.slice(8))}`
            : id.startsWith('set:')     ? `/api/myranks/sets/${id.slice(4)}/data`
            :                             `/api/myranks/sets/${id}/data`;
  const r = await fetch(MYRANKS_API + url, { credentials: 'include' });
  if (!r.ok) throw new Error('Could not load that ranking set');
  return (await r.json()).rankings || [];
}

// THE ordering rule for a My Ranks set, in one place: tier, then FantasyCalc
// value descending, then name. Without the FantasyCalc tiebreak a tier would
// read alphabetically, which looks like a ranking and is not one. Rows come
// back carrying `overall` (1..N over the whole set) and `posRank` (1..N within
// the player's position) — the two numbers the badge shows.
function mrbRankRows(rankings, ctx = {}) {
  const byName = ctx.byName || {}, players = ctx.players || {}, fc = ctx.fcMap || {};
  const rows = (rankings || []).map(r => {
    const pid = byName[normName(r.player_name)] || null;
    const p   = pid ? players[pid] : null;
    return {
      pid,
      name: p?.full_name || r.player_name,
      team: p?.team || r.team || '',
      pos:  crNormPos(p?.position) || crNormPos(r.position) || null,
      tier: Number(r.tier) || 0,
      fc:   pid ? (fc[String(pid)] ?? 0) : 0,
    };
  });
  rows.sort((a, b) => a.tier !== b.tier ? a.tier - b.tier
                    : b.fc   !== a.fc   ? b.fc - a.fc
                    : a.name.localeCompare(b.name));
  const posN = {};
  rows.forEach((r, i) => {
    r.overall = i + 1;
    r.posRank = r.pos ? (posN[r.pos] = (posN[r.pos] || 0) + 1) : null;
  });
  return rows;
}

// Ranked rows → {pid: {overall, posRank, tier, pos}}. First row for a pid wins;
// a set listing someone twice is a data error, not two ranks.
function mrbIndexRows(rows) {
  const idx = {};
  for (const r of rows) {
    const k = r.pid ? String(r.pid) : '';
    if (k && !idx[k]) idx[k] = { overall: r.overall, posRank: r.posRank, tier: r.tier, pos: r.pos };
  }
  return idx;
}

function mrbSourceKey(format) { return MRB_LS_PREFIX + (format === 'dynasty' ? 'dynasty' : 'redraft'); }

function mrbStoredSource(format) {
  try { return localStorage.getItem(mrbSourceKey(format)) || null; } catch (_) { return null; }
}

// Load the badge index for one league format. Safe to call repeatedly: the set
// list is fetched once per page and an already-indexed set is served from
// MRB.cache. Never throws — a signed-out user or a dead feed leaves an empty
// index and a message in MRB.error, and every badge simply renders as ''.
// ctx: {dynasty, players, byName, fcMap, sourceId?}
async function mrbLoad(ctx = {}) {
  const format = ctx.dynasty ? 'dynasty' : 'redraft';
  MRB.format = format;
  MRB.error  = null;
  try {
    if (!MRB.sources) MRB.sources = await mrbFetchSources();
    if (!MRB.sources.length) { MRB.index = {}; MRB.sourceId = null; MRB.sourceLabel = ''; return MRB; }

    let id = ctx.sourceId || mrbStoredSource(format);
    if (!id || !MRB.sources.some(s => s.id === id)) id = MRB.sources[0].id;
    MRB.sourceId    = id;
    MRB.sourceLabel = MRB.sources.find(s => s.id === id)?.label || '';

    if (MRB.cache[id]) { MRB.index = MRB.cache[id].index; MRB.unmatched = MRB.cache[id].unmatched; return MRB; }
    const rows = mrbRankRows(await mrbFetchRanksFor(id, MRB.sources), ctx);
    MRB.index      = mrbIndexRows(rows);
    MRB.unmatched  = rows.filter(r => !r.pid).length;
    MRB.cache[id]  = { index: MRB.index, unmatched: MRB.unmatched };
  } catch (e) {
    MRB.error = e.message || String(e);
    MRB.index = {};
  }
  return MRB;
}

// Remember the chosen set for this format, then reload it.
async function mrbSelectSource(id, ctx = {}) {
  try { localStorage.setItem(mrbSourceKey(ctx.dynasty ? 'dynasty' : 'redraft'), id); } catch (_) {}
  return mrbLoad({ ...ctx, sourceId: id });
}

// "RB12 · #27", or just "RB12" with opts.posOnly. Returns '' for anyone the set
// does not rank, so a caller can concatenate it unconditionally.
//
// analyzer.html passes posOnly: its roster rows are narrow (they sit inside a
// team card, several to a screen) and carrying both numbers pushed long names
// into an ellipsis. The positional rank is the one that reads at a glance
// there; the overall still rides along in the tooltip. trade-analyzer.html has
// the width for both, so it shows both.
function mrbBadge(pid, opts = {}) {
  const e = pid == null ? null : MRB.index?.[String(pid)];
  if (!e) return '';
  const pr = e.pos && e.posRank ? `${e.pos}${e.posRank}` : '';
  // posOnly with no positional rank leaves nothing to draw — an empty badge
  // would still take the row's gap and spacer.
  if (opts.posOnly && !pr) return '';
  const title = `My Ranks${MRB.sourceLabel ? ' · ' + MRB.sourceLabel : ''}`
              + `${e.tier ? ` · tier ${e.tier}` : ''}`
              + `${pr ? ` · ${pr}` : ''} · overall #${e.overall}`;
  return `<span class="mrb-badge" title="${esc(title)}">`
       + (pr ? `<b>${pr}</b>` : '')
       + (opts.posOnly ? '' : (pr ? '<i>·</i>' : '') + `#${e.overall}`)
       + `</span>`;
}

// The <select> of ranking sets. `onchange` is the name of a page-level handler
// taking the new id; the page owns the reload + redraw because only it knows
// what to redraw.
// The "My Ranks: [set]" bar above a roster. The host passes its change handler's name.
function mrbSourceBarHtml(onchange) {
  if (!MRB.sources?.length) return '';
  const n = Object.keys(MRB.index || {}).length;
  const note = MRB.error ? esc(MRB.error)
    : !n ? 'no players in this set matched'
    : `${n} ranked${MRB.unmatched ? ` · ${MRB.unmatched} unmatched` : ''} · ${MRB.format} board`;
  return `<div class="mrb-bar" style="margin:8px 0 2px;">
    <label>My Ranks</label>
    ${mrbSourceSelectHtml(onchange)}
    <span class="mrb-note">${note}</span>
  </div>`;
}

function mrbSourceSelectHtml(onchange, cls = 'mrb-select') {
  if (!MRB.sources?.length) return '';
  const opts = MRB.sources.map(s =>
    `<option value="${esc(s.id)}"${s.id === MRB.sourceId ? ' selected' : ''}>${esc(s.label)}</option>`).join('');
  return `<select class="${cls}" onchange="${onchange}(this.value)">${opts}</select>`;
}

// ════════════════════════════════════════════════════════════════════════════
// MY RANKS GRID (mrg*)
// ════════════════════════════════════════════════════════════════════════════
// A ranking set from myranks.ffhistorian.com, laid out as a grid with ONE
// league's ownership painted on it: green = on my roster, yellow = nobody in the
// league owns him, everything else plain. Lives here rather than in a page
// because two very different hosts show it — the Waivers tab (index.html) and
// the League Analyzer (analyzer.html) — and the only thing either supplies is
// context. Both already load shared-styles.css, which carries the .mrg-* rules.
//
// Two views, and the tiering is the difference between them:
//   all — every ranked player in one list, cut into as many adjacent columns as
//         the screen will hold, so the whole board reads in one screenful.
//   pos — QB / RB·RB / WR·WR / TE, each column's tiers RECALCULATED (mrgPosCols)
//         so a position's tier 1 is its own top group, not whichever overall
//         tier its best player happened to land in.
//
// My Ranks stores a TIER per player and nothing else — no ordering inside a
// tier (its API returns tier, then name). So the order within a tier here is
// FantasyCalc value, best first; without that the list would read alphabetically
// inside each band, which looks like a ranking and isn't one.

// Each cell also carries a VS-CONSENSUS delta — ▲/▼ and a number saying how far
// your board is from the market's. The source follows the league's format:
// FantasyCalc dynasty values for a dynasty league, FantasyPros rest-of-season
// ECR for a redraft one (mrgConsSource), overridable with the Consensus pills.
//
// Both sides of that comparison are re-ranked over THE SAME SUBSET — your board
// restricted to players the source covers (mrgApplyDeltas). Comparing your #140
// of 150 against FantasyPros' #260 of 402 would show a huge negative delta that
// is really just the two lists being different lengths; re-ranking makes the
// number mean "relative to these same players, I'm N spots higher/lower", which
// is the only reading that holds at the bottom of a board.
//
// Read it as a TIER signal, not a pick-by-pick one. My Ranks stores no order
// inside a tier, so your position within a band is FantasyCalc's own ordering
// (see above) — the delta is driven by which tier you put a player in, and
// against FP ROS a slice of it is FantasyCalc's tiebreak rather than your view.

const MRG_POS_COLS      = [['QB', 1], ['RB', 2], ['WR', 2], ['TE', 1]];   // [position, columns]
const MRG_POS_KEYS      = new Set(['QB', 'RB', 'WR', 'TE']);
const MRG_TRACK_MIN     = 170;   // px a track needs before names start ellipsizing
const MRG_TRACK_MIN_CONS = 196;  // …and with the ▲/▼ column taking its share of the row
const MRG_GAP           = 10;    // must match .mrg-wrap's gap
const MRG_ROW_H         = 21;    // rendered height of one .mrg-cell
const MRG_ALL_MIN_ROWS  = 15;    // a part shorter than this reads as a stub, not a column
const MRG_ALL_MAX_PARTS = 10;
const MRG_LS_SOURCE     = 'mrg_source';
const MRG_LS_VIEW       = 'mrg_view';
const MRG_LS_CONS       = 'mrg_cons';
// FantasyPros publishes no half-PPR-per-league board, so one scoring is picked
// for everyone. Half is the middle of the three and the one rest-of-season
// consensus is most often quoted in.
const MRG_FP_SCORING    = 'half';
const MRG_CONS_PILLS    = [['auto', 'Auto'], ['fc', 'FantasyCalc'], ['fp', 'FP ROS'], ['off', 'Off']];

const MRG = {
  mount: null,            // element id to render into
  apiBase: '/api',
  wideEl: null, wideClass: null,   // host's "go full width" hook (.main/wide, .az-wrap/az-wide)
  stickyTop: null,        // px the sticky column heads sit below the top of the viewport
  onClose: null,          // renders a back button when set (the analyzer's "done")

  leagues: [],            // [{id, name, espn}] — the league dropdown
  leagueId: null, leagueName: '',
  sources: null,          // [{id, label}] — the ranking-set dropdown
  sourceId: null, sourceName: '',
  view: 'all',
  cons: 'auto',           // 'auto' | 'fc' | 'fp' | 'off' — which consensus the delta is against
  leagueDynasty: null,    // host-supplied fallback when the league list carries no format

  rows: [],               // built by mrgBuildRows
  unmatched: 0,

  players: null, byName: null, fcMap: null,
  fpMap: null, fpMeta: null, fpError: '',   // FantasyPros ROS: pid → ECR rank
  sleeperUserId: null, swid: null, season: null,

  rosters: {},            // lgId → {owned:Set, mine:Set} | null (null = load failed)
  stats: null,            // Sleeper season-to-date stat lines, pid → line ({} = load failed)
  scoring: {},            // lgId → scoring map | null (null = couldn't read it → no PPG)
  scoringFor: null,       // optional host hook: lgId → scoring map it already holds
  names: {},              // pid → {name, pos} for EVERY position (players is QB–TE only
                          // when the grid fetched it), so the unranked line can name a K
  _namesTried: false,
  loading: false, error: '',
  _idTried: false, _sig: null, _espnCfg: null,
};

// ── Entry point ──────────────────────────────────────────────────────────────
// Everything is optional but `mount`: what the host doesn't hand over, the grid
// fetches for itself, so the analyzer (which shares no state with anything) can
// open it with a mount id and a league.
async function mrgInit(opts = {}) {
  Object.assign(MRG, {
    leagues: [], leagueId: null, leagueName: '', sources: null, sourceId: null, sourceName: '',
    rows: [], unmatched: 0, error: '', _sig: null,
    // An earlier open that couldn't reach the consensus feed shouldn't poison
    // this one: drop the failed map so it gets fetched again.
    fpMap: MRG.fpError ? null : MRG.fpMap, fpError: '',
  }, opts);
  if (!MRG.view) MRG.view = 'all';
  if (!MRG.cons) MRG.cons = 'auto';
  try { MRG.view = localStorage.getItem(MRG_LS_VIEW) || MRG.view; } catch {}
  try { MRG.cons = localStorage.getItem(MRG_LS_CONS) || MRG.cons; } catch {}
  try { MRG.sourceId = MRG.sourceId || localStorage.getItem(MRG_LS_SOURCE); } catch {}

  mrgRender(`<div class="loading-state"><div class="spinner"></div>Loading rankings…</div>`);
  try {
    // Identity before leagues, not alongside it: the league list needs the same
    // Sleeper user id and season, and running both would fetch each twice.
    await Promise.all([mrgEnsureRefData(), mrgEnsureIdentity()]);
    await mrgEnsureLeagues();
    await mrgLoadSources();
    await mrgLoadRanks();
    await Promise.all([mrgEnsureRosters(MRG.leagueId).then(() => mrgEnsureNames(MRG.leagueId)),
                       mrgEnsureCons(), mrgEnsureStats(), mrgEnsureScoring(MRG.leagueId)]);
  } catch (e) {
    MRG.error = e.message || String(e);
  }
  mrgDraw();
}

function mrgRender(html) {
  const el = document.getElementById(MRG.mount);
  if (el) el.innerHTML = html;
}

function mrgApplyWide(on) {
  if (!MRG.wideEl || !MRG.wideClass) return;
  document.querySelector(MRG.wideEl)?.classList.toggle(MRG.wideClass, on);
}

// ── Reference data ───────────────────────────────────────────────────────────
async function mrgEnsureRefData() {
  if (!MRG.players || !MRG.byName) {
    const res = await fetch(`${MRG.apiBase}/players`).then(r => r.json());
    const players = {}, byName = {};
    const rankOf = p => (p.search_rank != null && p.search_rank < 9999999) ? p.search_rank : Infinity;
    mrgIndexNames(res);
    for (const [pid, p] of Object.entries(res || {})) {
      if (!MRG_POS_KEYS.has(p.position)) continue;
      players[pid] = p;
      const nm = p.full_name || `${p.first_name || ''} ${p.last_name || ''}`.trim();
      if (!nm) continue;
      // Same collision rule the other name-matchers use: keep the more
      // fantasy-relevant of two players who normalize to the same name.
      const key = normName(nm);
      if (byName[key] == null || rankOf(p) < rankOf(players[byName[key]])) byName[key] = pid;
    }
    MRG.players = players;
    MRG.byName  = byName;
  }
  if (!MRG.fcMap) {
    try {
      const fc  = await fetch(`${MRG.apiBase}/fantasycalc`).then(r => r.ok ? r.json() : []);
      const map = {};
      for (const item of (fc || [])) {
        const sid = item.player?.sleeperId || item.player?.maybeSleeperID;
        if (sid) map[String(sid)] = item.value ?? 0;
      }
      MRG.fcMap = map;
    } catch { MRG.fcMap = {}; }
  }
}

// Who "my roster" is. Resolved once and cached — a failure here costs the green
// highlight, not the grid, so nothing throws.
async function mrgEnsureIdentity() {
  if (MRG._idTried) return;
  MRG._idTried = true;
  const user = window.SharedAuth?.getUser?.();
  const jobs = [];
  if (!MRG.sleeperUserId && user?.sleeper_username) {
    jobs.push(fetch(`${MRG.apiBase}/sleeper/user/${encodeURIComponent(user.sleeper_username)}`)
      .then(r => r.json()).then(u => { MRG.sleeperUserId = u?.user_id || null; }).catch(() => {}));
  }
  if (!MRG.swid || !MRG._espnCfg) {
    // Kept on MRG: mrgEnsureLeagues wants league_ids off the same response.
    jobs.push(fetch(`${MRG.apiBase}/espn/settings`, { credentials: 'include' })
      .then(r => r.ok ? r.json() : null)
      .then(c => { MRG._espnCfg = c || null; MRG.swid = MRG.swid || c?.swid || null; })
      .catch(() => {}));
  }
  if (!MRG.season) {
    jobs.push(fetch(`${MRG.apiBase}/sleeper/state/nfl`).then(r => r.json())
      .then(s => { MRG.season = s?.season || String(new Date().getFullYear()); }).catch(() => {}));
  }
  await Promise.all(jobs);
}

// The league dropdown. A host with its own league list (index.html's S.leagues)
// passes it in; the analyzer doesn't have one, so it's assembled here the same
// way the trade analyzer's picker does it — Sleeper via the username, ESPN via
// the saved credentials.
async function mrgEnsureLeagues() {
  if (MRG.leagues?.length) {
    MRG.leagues = MRG.leagues.map(lg => lg.id
      ? lg
      : { id: lg.league_id, name: lg.name || lg.league_id, espn: lg.source === 'espn',
          dynasty: leagueIsDynasty(lg), copies: lg._mfl?.copies || 1 });
    return;
  }
  const out  = [];
  const user = window.SharedAuth?.getUser?.();
  if (MRG.sleeperUserId || user?.sleeper_username) {
    try {
      // mrgEnsureIdentity has normally resolved both of these already.
      const uid = MRG.sleeperUserId
        || (await fetch(`${MRG.apiBase}/sleeper/user/${encodeURIComponent(user.sleeper_username)}`).then(r => r.json()))?.user_id;
      const season = MRG.season || (await fetch(`${MRG.apiBase}/sleeper/state/nfl`).then(r => r.json()))?.season;
      MRG.sleeperUserId = MRG.sleeperUserId || uid || null;
      const leagues = await fetch(`${MRG.apiBase}/sleeper/user/${uid}/leagues/nfl/${season}`).then(r => r.json());
      for (const lg of (leagues || [])) out.push({
        id: lg.league_id, name: lg.name || lg.league_id, espn: false,
        dynasty: lg.settings?.type === 2,
      });
    } catch {}
  }
  try {
    const cfg = MRG._espnCfg
      || await fetch(`${MRG.apiBase}/espn/settings`, { credentials: 'include' }).then(r => r.ok ? r.json() : null);
    if (cfg?.has_credentials && cfg.league_ids?.length) {
      const found = await Promise.all(cfg.league_ids.map(id =>
        fetch(`${MRG.apiBase}/espn/fantasy/${id}?view=mSettings&view=mTeam`, { credentials: 'include' })
          .then(r => r.ok ? r.json() : null)
          .then(d => d ? { id: 'espn_' + id, name: d.settings?.name || `ESPN ${id}`, espn: true, dynasty: false } : null)
          .catch(() => null)));
      for (const lg of found) if (lg) out.push(lg);
    }
  } catch {}
  // The page may have been opened on a league the list doesn't carry (signed
  // out, or a league that's no longer in the Sleeper season) — it still has to
  // be selectable, since it's the one on screen.
  if (MRG.leagueId && !out.some(l => l.id === MRG.leagueId)) {
    out.unshift({ id: MRG.leagueId, name: MRG.leagueName || 'This league',
                  espn: String(MRG.leagueId).startsWith('espn_'), dynasty: MRG.leagueDynasty });
  }
  MRG.leagues = out;
  if (!MRG.leagueId && out.length) MRG.leagueId = out[0].id;
}

// ── Ranking sets ─────────────────────────────────────────────────────────────
// Same id scheme the Draft Tracker's picker uses: 'primary' | 'primary:{userId}'
// (a board shared with me) | 'set:{id}' (mine) | '{id}' (a named set shared with me).
// Both of these are the mrb* definitions — the set-id scheme and the fetch
// shape live once (see MY RANKS BADGES) so the grid and the badges cannot drift.
async function mrgLoadSources() {
  const out = await mrbFetchSources();
  MRG.sources = out;
  if (!out.some(s => s.id === MRG.sourceId)) MRG.sourceId = out[0]?.id || null;
}

function mrgFetchRanks(id) { return mrbFetchRanksFor(id, MRG.sources); }

async function mrgLoadRanks() {
  if (!MRG.sourceId) { MRG.rows = []; return; }
  const list = await mrgFetchRanks(MRG.sourceId);
  MRG.sourceName = (MRG.sources || []).find(s => s.id === MRG.sourceId)?.label || '';
  MRG.rows = mrgBuildRows(list);
  MRG.unmatched = MRG.rows.filter(r => !r.pid).length;
}

// Tier → FantasyCalc desc → name, and the `overall` that falls out of it. The
// rule itself is mrbRankRows (see MY RANKS BADGES); this just feeds it MRG's
// context. Rows also carry `posRank`, which the grid does not use.
function mrgBuildRows(rankings) {
  return mrbRankRows(rankings, { byName: MRG.byName, players: MRG.players, fcMap: MRG.fcMap });
}

// ── Columns ──────────────────────────────────────────────────────────────────
// Tiers are recalculated per position by DENSE-RANKING the overall tiers that
// actually appear at that position: if no QB sits in overall tiers 2 or 3, the
// QB from overall tier 4 is QB tier 2. Dense rather than a re-slice, because
// once the other positions are gone the gaps between a position's tiers carry
// no information — and it's the tier NUMBERS that move, never the order.
function mrgPosCols(rows) {
  const cols = {};
  for (const r of rows) {
    if (!r.pos || !MRG_POS_KEYS.has(r.pos)) continue;
    (cols[r.pos] = cols[r.pos] || []).push(r);
  }
  for (const pos in cols) {
    const seen = [...new Set(cols[pos].map(r => r.tier))].sort((a, b) => a - b);
    const map  = new Map(seen.map((t, i) => [t, i + 1]));
    cols[pos].forEach((r, i) => { r._rank = i + 1; r._tier = map.get(r.tier); });
  }
  return cols;
}

function mrgAllCol(rows) {
  rows.forEach(r => { r._rank = r.overall; r._tier = r.tier; });
  return rows;
}

// The grid's real content width — measured, not derived from window.innerWidth,
// because the host's wide cap is itself viewport-relative and the mount is
// exactly the box the grid lays out in.
function mrgWidth() {
  const w = document.getElementById(MRG.mount)?.clientWidth || 0;
  return w > 320 ? w : Math.max(320, (window.innerWidth || 1200) - 64);
}
// The delta column eats into the name, so a track needs more room when it's on
// — otherwise turning the consensus on silently starts ellipsizing every name.
const mrgTrackMin = () => (mrgConsSource() ? MRG_TRACK_MIN_CONS : MRG_TRACK_MIN);
const mrgFits = tracks => (mrgWidth() - MRG_GAP * (tracks - 1)) / tracks >= mrgTrackMin();

// How many adjacent columns the ALL list is cut into. Enough that the whole
// board fits one screenful if the viewport can hold it, capped by how many
// tracks still show a full name and floored so no part is a stub.
function mrgAllParts(n) {
  const byWidth  = Math.max(1, Math.floor((mrgWidth() + MRG_GAP) / (mrgTrackMin() + MRG_GAP)));
  const perScreen = Math.max(12, Math.floor(((window.innerHeight || 900) - 240) / MRG_ROW_H));
  let parts = Math.min(byWidth, Math.max(1, Math.ceil(n / perScreen)), MRG_ALL_MAX_PARTS);
  while (parts > 1 && n / parts < MRG_ALL_MIN_ROWS) parts--;
  return parts;
}

// ── Ownership ────────────────────────────────────────────────────────────────
// Everyone rostered by ANYONE in the league (its complement is the free-agent
// pool) and my own roster. A failed fetch stores NULL, not an empty Set — an
// empty one reads as "nobody owns anyone", which would paint the whole board
// yellow.
async function mrgEnsureRosters(lgId) {
  if (!lgId || MRG.rosters[lgId] !== undefined) return;
  const lg = (MRG.leagues || []).find(l => l.id === lgId);
  MRG.rosters[lgId] = await crLoadLeagueOwnership({
    apiBase: MRG.apiBase,
    leagueId: lgId,
    espn: !!lg?.espn || String(lgId).startsWith('espn_'),
    season: MRG.season,
    swid: MRG.swid,
    byName: MRG.byName,
    sleeperUserId: MRG.sleeperUserId,
    copies: lg?.copies || 1,
  });
}

// Names for every position, off a raw /api/players map.
function mrgIndexNames(all) {
  for (const [pid, p] of Object.entries(all || {})) {
    const name = p.full_name || `${p.first_name || ''} ${p.last_name || ''}`.trim();
    if (name) MRG.names[pid] = { name, pos: p.position || '' };
  }
}

// The unranked line names every rostered player, kickers and IDP included. The
// host's player map usually covers them (index.html keeps K/DEF/IDP); when it
// doesn't, pull the full map once — it's KV-cached, so this is cheap.
async function mrgEnsureNames(lgId) {
  const mine = MRG.rosters[lgId]?.mine;
  if (!mine || MRG._namesTried) return;
  const missing = [...mine].some(pid => String(pid) !== '0'
    && !MRG.players?.[pid] && !MRG.names[pid] && !/^[A-Z]{2,3}$/.test(String(pid)));
  if (!missing) return;
  MRG._namesTried = true;
  try { mrgIndexNames(await fetch(`${MRG.apiBase}/players`).then(r => r.json())); } catch {}
}

// ── Season-to-date PPG ───────────────────────────────────────────────────────
// What a player has ACTUALLY averaged this season, scored with the selected
// league's own settings — the same definition index.html's playerSeasonPpg
// uses (generic multiply-every-scored-key, divided by games played), so a
// player reads the same here as on the lineup rows. The grid is QB/RB/WR/TE
// only, so the ESPN K/D-ST coverage guard that helper carries isn't needed.
async function mrgEnsureStats() {
  if (MRG.stats) return;
  try {
    const season = MRG.season || String(new Date().getFullYear());
    const r = await fetch(`${MRG.apiBase}/sleeper/stats/nfl/regular/${season}`);
    MRG.stats = r.ok ? (await r.json() || {}) : {};
  } catch { MRG.stats = {}; }
}

// One league's scoring map, cached. The host may already hold it (index.html's
// S.leagueDetails); otherwise Sleeper's league object, or ESPN's mSettings run
// through the same crParseEspnScoring every other ESPN consumer uses.
async function mrgEnsureScoring(lgId) {
  if (!lgId || MRG.scoring[lgId] !== undefined) return;
  const hinted = MRG.scoringFor?.(lgId);
  if (hinted && Object.keys(hinted).length) { MRG.scoring[lgId] = hinted; return; }
  let ss = null;
  try {
    if (String(lgId).startsWith('espn_')) {
      const r = await fetch(`${MRG.apiBase}/espn/fantasy/${String(lgId).slice(5)}?view=mSettings`, { credentials: 'include' });
      if (r.ok) ss = crParseEspnScoring((await r.json())?.settings).scoring;
    } else {
      const r = await fetch(`${MRG.apiBase}/sleeper/league/${lgId}`);
      if (r.ok) ss = (await r.json())?.scoring_settings || null;
    }
  } catch {}
  MRG.scoring[lgId] = ss && Object.keys(ss).length ? ss : null;
}

// Null when there's no line, he hasn't played, or the league's scoring is
// unknown — the cell then shows nothing rather than a number scored to nobody's
// league. Once he has played it's reported as-is, 0.0 and negatives included.
function mrgPpg(pid) {
  const line = MRG.stats?.[pid];
  const ss   = MRG.scoring[MRG.leagueId];
  if (!ss || !line || !(line.gp > 0)) return null;
  let pts = 0;
  for (const [k, v] of Object.entries(line)) if (typeof v === 'number' && ss[k]) pts += v * ss[k];
  return pts / line.gp;
}

// My rostered players who appear nowhere on the board on screen. The board is
// the whole ranking set, so they're invisible rather than merely low — usually
// a format thing (K, D/ST, IDP aren't laid out) or a player the set just doesn't
// cover. `onBoard` is the pids the columns actually render.
const MRG_UN_ORDER = ['QB', 'RB', 'WR', 'TE', 'K', 'DEF'];
function mrgUnrankedHtml(mine, onBoard) {
  if (!mine || !mine.size) return '';
  const rows = [];
  for (const raw of mine) {
    const pid = String(raw);
    if (pid === '0' || onBoard.has(pid)) continue;
    const p   = MRG.players?.[pid];
    const n   = MRG.names[pid];
    // A team defence's Sleeper id IS the team abbreviation.
    const isDef = /^[A-Z]{2,3}$/.test(pid);
    const pos  = p?.position || n?.pos || (isDef ? 'DEF' : '');
    const name = isDef ? `${pid} D/ST`
               : (p && (p.full_name || `${p.first_name || ''} ${p.last_name || ''}`.trim()))
                 || n?.name || `Player ${pid}`;
    const oi  = MRG_UN_ORDER.indexOf(pos);
    rows.push({ name, pos, oi: oi < 0 ? MRG_UN_ORDER.length : oi, ppg: mrgPpg(pid) });
  }
  if (!rows.length) return '';
  rows.sort((a, b) => a.oi - b.oi || (b.ppg ?? -Infinity) - (a.ppg ?? -Infinity) || a.name.localeCompare(b.name));
  const items = rows.map(e => `<span class="mrg-un-p" title="${esc(e.pos)}">${esc(e.name)}`
    + (e.ppg != null ? `<em>${e.ppg.toFixed(1)}</em>` : '') + `</span>`);
  return `<div class="mrg-unranked" title="On your roster in this league but not on this board as shown — not in the ranking set, or a position the grid does not lay out (K, D/ST, IDP). The number is his season PPG in this league.">
      <b>Your roster, not ranked:</b>${items.join('<span class="mrg-un-sep">·</span>')}
    </div>`;
}

// ── Consensus (the ▲/▼ column) ───────────────────────────────────────────────
// Which market to measure the board against. 'auto' follows the selected
// league's format, because that's the only thing that makes one source right
// and the other wrong: FantasyCalc prices a player's whole remaining career,
// FantasyPros ROS prices the rest of this season, and reading a redraft league
// off dynasty values would hand every 23-year-old a ▼ he hasn't earned.
function mrgLeagueIsDynasty() {
  const lg = (MRG.leagues || []).find(l => l.id === MRG.leagueId);
  if (lg && lg.dynasty != null) return !!lg.dynasty;
  if (lg?.espn) return false;
  return MRG.leagueDynasty != null ? !!MRG.leagueDynasty : null;   // null = couldn't tell
}

function mrgConsSource() {
  if (MRG.cons === 'off') return null;
  if (MRG.cons === 'fc' || MRG.cons === 'fp') return MRG.cons;
  const dyn = mrgLeagueIsDynasty();
  // Unknown format falls to FantasyPros: a season-long consensus is the safer
  // thing to show against a board we can't classify, and it's the one whose
  // coverage gaps are visible (a missing player simply has no delta).
  return dyn === true ? 'fc' : 'fp';
}

function mrgConsLabel(src) {
  return src === 'fc' ? 'FantasyCalc dynasty value'
       : src === 'fp' ? `FantasyPros ROS (${MRG_FP_SCORING === 'half' ? 'half PPR' : MRG_FP_SCORING.toUpperCase()})`
       : '';
}

// Fetched lazily and only when something is actually comparing against it —
// most opens of this grid are dynasty, and a redraft board is one pill away.
async function mrgEnsureCons() {
  if (mrgConsSource() !== 'fp' || MRG.fpMap) return;
  MRG.fpError = '';
  try {
    const r = await fetch(`${MRG.apiBase}/fantasypros/ros?scoring=${MRG_FP_SCORING}`);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const d = await r.json();
    const byName = MRG.byName || {}, map = {};
    for (const p of (d.players || [])) {
      const pid = byName[normName(p.name)];
      // First one in wins: the list is already in rank order, so a duplicate
      // name can only be a worse-ranked player of the same name.
      if (pid && map[pid] == null) map[pid] = p.rank;
    }
    MRG.fpMap  = map;
    MRG.fpMeta = { updated: d.updated || null, experts: d.experts || null, count: d.count || 0, matched: Object.keys(map).length };
  } catch (e) {
    // A dead consensus feed costs the delta column, never the grid.
    MRG.fpMap  = {};
    MRG.fpMeta = null;
    MRG.fpError = 'rest-of-season consensus ranks could not be loaded — no deltas shown';
  }
}

// The source's own ordering key for one row, LOWER IS BETTER, or null when the
// source doesn't cover him. FantasyCalc is a value (negate it); FantasyPros is
// already a rank. Nothing downstream knows which source it got.
function mrgConsKey(r, src) {
  if (!r.pid) return null;
  if (src === 'fc') return r.fc > 0 ? -r.fc : null;
  if (src === 'fp') return MRG.fpMap?.[String(r.pid)] ?? null;
  return null;
}

// Writes `_delta` onto every row of one column: positive = I have him that many
// spots HIGHER than the consensus does, null = not covered, so no claim.
//
// Both sides are ranked over the covered subset only. The consensus rank is the
// position after re-sorting that subset by its key. My rank is the tier's
// MIDPOINT: the players in a My Ranks tier are UNORDERED, so a tier holding
// positions 1-3 makes all three of them rank 2.
//
// The midpoint is what keeps the delta honest. Ranking them 1, 2, 3 would
// measure the FantasyCalc tiebreak that put them in that within-tier order (see
// the note on mrgBuildRows) — not an opinion the board ever expressed. Collapsed
// to a midpoint, a tier's deltas spread around 0 exactly as far as the consensus
// disagrees with the TIER, which is the only claim the board is making, and the
// spread still shows which member of the tier the market likes most.
function mrgApplyDeltas(list, src) {
  for (const r of list) r._delta = null;
  if (!src) return;
  const covered = [];
  for (const r of list) {
    const k = mrgConsKey(r, src);
    if (k != null) covered.push({ r, k });
  }

  // Midpoint per run of equal tier. Positions are counted within `covered`, so
  // a tier whose other members aren't priced by the source doesn't drag the
  // midpoint somewhere the comparison can't see.
  for (let i = 0; i < covered.length; ) {
    let j = i;
    while (j < covered.length && covered[j].r._tier === covered[i].r._tier) j++;
    const mid = (i + 1 + j) / 2;   // positions i+1 … j
    for (let k = i; k < j; k++) covered[k].my = mid;
    i = j;
  }
  // A delta is a whole number of spots or it isn't a spot count, and an
  // even-sized tier puts every one of its midpoints on a .5 — so round, but
  // round a HALF toward zero. Math.round takes .5 upward, which would hand a
  // two-player tier the consensus agrees with a ▲1 and a 0 instead of the two
  // zeroes it earned; toward zero, half a spot of disagreement reads as level.
  const spots = d => Math.abs(d % 1) === 0.5 ? Math.trunc(d) : Math.round(d);
  [...covered].sort((a, b) => a.k - b.k)
    .forEach((c, i) => { c.r._delta = spots((i + 1) - c.my); });
}

function mrgDeltaHtml(r) {
  if (r._delta == null) return '<span class="mrg-delta mrg-d-none">·</span>';
  if (r._delta === 0)   return '<span class="mrg-delta mrg-d-even">–</span>';
  const up = r._delta > 0;
  return `<span class="mrg-delta ${up ? 'mrg-d-up' : 'mrg-d-down'}">${up ? '▲' : '▼'}${Math.abs(r._delta)}</span>`;
}

// ── Handlers ─────────────────────────────────────────────────────────────────
function mrgSetView(v) {
  MRG.view = v;
  try { localStorage.setItem(MRG_LS_VIEW, v); } catch {}
  mrgDraw();
}
async function mrgSetLeague(id) {
  MRG.leagueId = id;
  // Under 'auto' the new league may want the other consensus, so both loads are
  // conditional and both are cheap after the first time.
  const needCons = mrgConsSource() === 'fp' && !MRG.fpMap;
  if (MRG.rosters[id] === undefined || needCons || MRG.scoring[id] === undefined || !MRG.stats) {
    mrgDraw('Loading rosters…');
    await Promise.all([mrgEnsureRosters(id).then(() => mrgEnsureNames(id)),
                       mrgEnsureCons(), mrgEnsureStats(), mrgEnsureScoring(id)]);
  }
  mrgDraw();
}

async function mrgSetCons(v) {
  MRG.cons = v;
  try { localStorage.setItem(MRG_LS_CONS, v); } catch {}
  // A failed fetch leaves an empty map so the grid stops waiting on it — which
  // would also mean never retrying. Picking the pill again is the retry.
  if (MRG.fpError) MRG.fpMap = null;
  if (mrgConsSource() === 'fp' && !MRG.fpMap) {
    mrgDraw('Loading consensus ranks…');
    await mrgEnsureCons();
  }
  mrgDraw();
}
async function mrgSetSource(id) {
  MRG.sourceId = id;
  try { localStorage.setItem(MRG_LS_SOURCE, id); } catch {}
  mrgDraw('Loading rankings…');
  try { MRG.error = ''; await mrgLoadRanks(); }
  catch (e) { MRG.error = e.message || String(e); }
  mrgDraw();
}
function mrgClose() {
  mrgApplyWide(false);
  MRG.onClose?.();
}

// A resize changes how many parts fit, so the ALL view has to be re-allocated —
// but only redraw when the allocation actually moved, since a redraw throws away
// the scroll position.
let mrgResizeTimer = null;
window.addEventListener('resize', () => {
  if (!document.getElementById(MRG.mount)) return;
  clearTimeout(mrgResizeTimer);
  mrgResizeTimer = setTimeout(() => {
    if (!document.getElementById(MRG.mount) || !MRG.rows.length) return;
    if (mrgSig() !== MRG._sig) mrgDraw();
  }, 150);
});
function mrgSig() {
  if (MRG.view === 'all') return 'all:' + mrgAllParts(MRG.rows.length);
  const byPos = mrgPosCols(MRG.rows);
  const wide  = mrgFits(6);
  return 'pos:' + MRG_POS_COLS.map(([pos, parts]) => {
    const n = (byPos[pos] || []).length;
    return n && wide && n >= parts * MRG_ALL_MIN_ROWS ? parts : (n ? 1 : 0);
  }).join(',');
}

// ── Draw ─────────────────────────────────────────────────────────────────────
function mrgDraw(busy = '') {
  const el = document.getElementById(MRG.mount);
  if (!el) return;
  mrgApplyWide(true);   // both views want more than the site's normal column

  const srcSel = (MRG.sources || []).length
    ? `<select class="mrg-select" onchange="mrgSetSource(this.value)">
         ${MRG.sources.map(s => `<option value="${esc(s.id)}"${s.id === MRG.sourceId ? ' selected' : ''}>${esc(s.label)}</option>`).join('')}
       </select>`
    : `<span class="mrg-note">no ranking sets found</span>`;

  const lgSel = (MRG.leagues || []).length
    ? `<select class="mrg-select" onchange="mrgSetLeague(this.value)">
         ${MRG.leagues.map(l => `<option value="${esc(l.id)}"${l.id === MRG.leagueId ? ' selected' : ''}>${esc(l.name)}${l.espn ? ' (ESPN)' : ''}</option>`).join('')}
       </select>`
    : `<span class="mrg-note">no leagues loaded</span>`;

  const viewPills = [['all', 'All'], ['pos', 'By position']].map(([v, label]) =>
    `<button class="mrg-pill${MRG.view === v ? ' on' : ''}" onclick="mrgSetView('${v}')">${label}</button>`).join('');

  const consSrc   = mrgConsSource();
  const consPills = MRG_CONS_PILLS.map(([v, label]) =>
    `<button class="mrg-pill${MRG.cons === v ? ' on' : ''}" onclick="mrgSetCons('${v}')">${label}</button>`).join('');

  const rost = MRG.leagueId ? MRG.rosters[MRG.leagueId] : undefined;
  // A league nobody has drafted yet reports almost the whole player pool as
  // free — which would paint the board yellow and mean nothing. Below this the
  // highlight switches off rather than lying.
  const drafted = !!rost && rost.owned.size >= 20;
  const owned   = drafted ? rost.owned : null;
  const mine    = drafted ? rost.mine  : null;
  const state = r => {
    const pid = r.pid ? String(r.pid) : null;
    if (!pid || !owned) return 'unk';
    if (mine.has(pid)) return 'mine';
    return owned.has(pid) ? 'taken' : 'fa';
  };

  let nMine = 0, nFa = 0;
  for (const r of MRG.rows) { const s = state(r); if (s === 'mine') nMine++; else if (s === 'fa') nFa++; }

  const note = MRG.error       ? `<span class="mrg-note err">${esc(MRG.error)}</span>`
             : rost === null   ? `<span class="mrg-note err">rosters didn't load for this league — nothing highlighted</span>`
             : rost && !drafted ? `<span class="mrg-note">this league looks undrafted — nothing highlighted</span>`
             // No green at all is a real state (a league you're not in) but far
             // more often it means we couldn't tell which team is yours, so say
             // which it is rather than showing a silently empty board.
             : drafted && !mine.size ? `<span class="mrg-note">couldn't identify your team in this league — free agents still shown</span>`
             : MRG.unmatched   ? `<span class="mrg-note">${MRG.unmatched} ranked row${MRG.unmatched === 1 ? '' : 's'} matched no Sleeper player</span>`
             : '';

  // Auto picked the source silently, so name it — otherwise a ▲ means nothing.
  // A manual pill that disagrees with the league's format is called out, since
  // dynasty values on a redraft board is a real answer to a different question.
  const dyn = mrgLeagueIsDynasty();
  const mismatch = consSrc && MRG.cons !== 'auto' && dyn != null
    && ((consSrc === 'fc') !== (dyn === true));
  const consNote = !consSrc ? ''
    : MRG.fpError && consSrc === 'fp' ? `<span class="mrg-note err">${esc(MRG.fpError)}</span>`
    : `<span class="mrg-note">▲▼ vs ${esc(mrgConsLabel(consSrc))}${
        MRG.fpMeta?.updated && consSrc === 'fp'
          ? ` · updated ${new Date(MRG.fpMeta.updated).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}` : ''
      }${mismatch ? ` — this league is ${dyn ? 'dynasty' : 'redraft'}` : ''
      // Spelled out because the midpoint rule is genuinely surprising: three
      // players in one tier reading ▼1 · – · ▲1 looks like a board that ordered
      // them when it didn't. It's the consensus doing the ordering, not you.
      }, comparing each tier as a block</span>`;

  const controls = `<div class="mrg-controls">
      ${MRG.onClose ? `<button class="mrg-pill" onclick="mrgClose()">← Back</button>` : ''}
      <span class="mrg-lbl">Ranks</span>${srcSel}
      <span class="mrg-lbl">League</span>${lgSel}
      <span class="mrg-lbl">View</span>${viewPills}
      <span class="mrg-lbl">Consensus</span>${consPills}
      <span style="flex:1;"></span>
      <span class="mrg-legend">
        <span><i class="mrg-sw-on"></i>my roster ${nMine}</span>
        <span><i class="mrg-sw-fa"></i>free agent ${nFa}</span>
      </span>
    </div>${note || consNote ? `<div class="mrg-noterow">${[note, consNote].filter(Boolean).join(' <span class="mrg-note">·</span> ')}</div>` : ''}`;

  if (busy) { el.innerHTML = controls + `<div class="loading-state"><div class="spinner"></div>${esc(busy)}</div>`; return; }
  if (!MRG.rows.length) {
    el.innerHTML = controls + `<div class="empty-state"><p>${MRG.error
      ? 'Nothing to show.'
      : 'This ranking set is empty — build one at <a href="https://myranks.ffhistorian.com" target="_blank" style="color:var(--gold);">My Ranks</a>.'}</p></div>`;
    return;
  }

  let cols;
  if (MRG.view === 'all') {
    cols = [{ key: 'ALL', label: MRG.sourceName || 'Overall', list: mrgAllCol(MRG.rows), parts: mrgAllParts(MRG.rows.length) }];
  } else {
    // The RB/WR second column is bought with screen width; below that every
    // column runs as one, which the .mrg-wrap media rules then stack.
    const byPos = mrgPosCols(MRG.rows);
    const wide  = mrgFits(6);
    cols = MRG_POS_COLS.map(([pos, parts]) => {
      const list = byPos[pos] || [];
      // Same stub rule the ALL view uses: two columns of four names read worse
      // than one column of eight, so a short position stays whole.
      const p = (wide && list.length >= parts * MRG_ALL_MIN_ROWS) ? parts : 1;
      return { key: pos, label: pos, list, parts: p };
    }).filter(c => c.list.length);
  }

  MRG._sig    = mrgSig();
  const tracks = cols.reduce((n, c) => n + Math.max(1, c.parts), 0);
  const top    = MRG.stickyTop != null ? MRG.stickyTop : (document.querySelector('.tab-bar')?.offsetHeight || 0);

  const hasPpg  = !!MRG.scoring[MRG.leagueId];
  const onBoard = new Set();
  for (const c of cols) for (const r of c.list) if (r.pid) onBoard.add(String(r.pid));

  const grid = `<div class="mrg-wrap${consSrc ? ' mrg-cons-on' : ''}" style="--mrg-tracks:${tracks};">${cols.map(col => {
    // Bands flip on every tier change, computed over the FULL column before the
    // split so the stripes carry across parts instead of restarting — and each
    // part keeps its rows' true indices for the same reason.
    const bands = [];
    for (let i = 0, b = 0; i < col.list.length; i++) {
      if (i > 0 && col.list[i]._tier !== col.list[i - 1]._tier) b ^= 1;
      bands.push(b);
    }
    // Per column, so the positional view compares against the source's ordering
    // of THAT position — which is what makes a QB's ▲ mean something next to a
    // board where the overall list is mostly running backs.
    mrgApplyDeltas(col.list, consSrc);
    const cell = (r, i) => {
      const st  = state(r);
      const cls = st === 'mine' ? ' mrg-on' : st === 'fa' ? ' mrg-fa' : st === 'unk' ? ' mrg-unk' : '';
      const ppg = r.pid ? mrgPpg(String(r.pid)) : null;
      const gp  = ppg != null ? MRG.stats[String(r.pid)].gp : 0;
      const tip = [r.name, r.team, 'tier ' + r._tier,
                   ppg != null ? `${ppg.toFixed(1)} PPG in this league over ${gp} game${gp === 1 ? '' : 's'}` : '',
                   // In the positional view the tier shown is the recalculated
                   // one, so name the overall tier it came from too.
                   r._tier !== r.tier ? 'overall tier ' + r.tier : '',
                   !consSrc ? ''
                     : r._delta == null ? `not ranked by ${mrgConsLabel(consSrc)}`
                     : r._delta === 0   ? `level with ${mrgConsLabel(consSrc)}`
                     : `${Math.abs(r._delta)} spot${Math.abs(r._delta) === 1 ? '' : 's'} `
                       + `${r._delta > 0 ? 'higher' : 'lower'} than ${mrgConsLabel(consSrc)}`,
                   st === 'unk' ? 'no Sleeper match' : ''].filter(Boolean).join(' · ');
      return `<div class="mrg-cell${bands[i] ? ' mrg-band' : ''}${cls}" title="${esc(tip)}">
        <span class="mrg-rank">${r._rank}</span>
        <span class="mrg-name">${esc(r.name)}</span>
        <span class="mrg-team">${esc(r.team)}</span>
        ${hasPpg ? `<span class="mrg-ppg">${ppg != null ? ppg.toFixed(1) : ''}</span>` : ''}
        ${consSrc ? mrgDeltaHtml(r) : ''}
        <span class="mrg-tier">${r._tier}</span>
      </div>`;
    };
    const parts = Math.max(1, col.parts);
    const per   = Math.ceil(col.list.length / parts);
    const body  = parts > 1
      ? `<div class="mrg-parts">${Array.from({ length: parts }, (_, p) =>
          `<div class="mrg-part">${col.list.slice(p * per, (p + 1) * per).map((r, i) => cell(r, p * per + i)).join('')}</div>`).join('')}</div>`
      : col.list.map((r, i) => cell(r, i)).join('');
    return `<div class="mrg-col${parts > 1 ? ' mrg-split' : ''}" style="--mrg-parts:${parts};">
      <div class="mrg-head" style="top:${top}px;">${esc(col.label)} <em>${col.list.length}</em></div>${body}</div>`;
  }).join('')}</div>`;

  el.innerHTML = controls + mrgUnrankedHtml(mine, onBoard) + grid;
}

// ── Devy leagues (devy*) ─────────────────────────────────────────────────────
// Sleeper has no college players, so a devy league rosters each one as a
// placeholder — every K and every IDP player on a roster is one, whatever slot
// Sleeper shows it in. The league's Google Sheet (GET /api/devy, allowlisted in
// worker/src/devy.js) is the source of truth for WHO they are:
//
//   - the "Devy Players" tab: each manager's current devy players, in blocks of
//     columns headed by Sleeper usernames (plus a Player/College/Position table)
//   - draft tabs ("Startup", "2025 Draft"…): placeholder NFL player → devy player
//
// Ownership is Sleeper's: the placeholder is what moves in a trade. The sheet
// supplies names; when it lists a player under a different manager, that's
// flagged (`note`), not obeyed.
//
// Which placeholder is which devy player, in order of trust:
//   1. the manager's Sleeper nickname on the placeholder (roster.metadata
//      p_nick_{pid}) that matches a name on THEIR sheet list
//   2. a draft-tab row for this placeholder whose devy player is on their list
//   3. the nickname matching someone on ANOTHER manager's list → conflict note
//   4. the nickname alone, else the newest draft-tab row → "not on the sheet"
//   5. nothing → unnamed
// Draft tabs are only a hint: placeholders get reused after a player graduates,
// and the logs carry typos ("Yunghoe Koo"), hence the fuzzy name match.

const DEVY_PLACEHOLDER_POS = new Set(['K','P','DL','LB','DB','DE','DT','CB','S','FS','SS','IDL','OLB','ILB','MLB','SAF','NT']);

function devyIsPlaceholder(rawPlayer) { return !!rawPlayer && DEVY_PLACEHOLDER_POS.has(rawPlayer.position); }

// Edit distance where swapping two adjacent letters costs 1 ("Rueben" →
// "Reuban" is a swap + one letter = 2), same rule as index.html's luFuzzyMatch.
function devyLev(a, b) {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > 3) return 9;
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

// Does a candidate (normName'd, possibly "name + school" from a nickname)
// refer to the sheet name `key`? Typos up to 1 edit (2 for 10+ letters), and a
// candidate that runs on past the name ("kemario taylor mississippi st").
function devyNameMatch(cand, key) {
  if (!cand || !key) return false;
  if (cand === key) return true;
  const tol = key.length >= 10 ? 2 : 1;
  if (key.length >= 6 && devyLev(cand, key) <= tol) return true;
  if (cand.length > key.length && cand[key.length] === ' ' && devyLev(cand.slice(0, key.length), key) <= 1) return true;
  return false;
}

// "Nate Sheppard RB Duke" · "Jojo Trader, NC State" · "Devin Neal - RB Kansas"
// · "DJ Lagway, UF, QB" · "Jaron-Keawe Sagapolutele,QBcal" → {name, pos, school}
function devyParseNick(raw) {
  const s = String(raw || '').replace(/["“”]/g, '').replace(/\s+/g, ' ').trim();
  if (!s) return null;
  const parts = s.split(/\s*,\s*|\s+[-–—]\s+/).filter(Boolean);
  let name = parts[0] || '', pos = null, school = null;
  const m = name.match(/^(.*?)\s+(QB|RB|WR|TE)\b\s*(.*)$/i);
  if (m) { name = m[1]; pos = m[2].toUpperCase(); school = m[3] || null; }
  for (const p of parts.slice(1)) {
    const pm = p.match(/^(QB|RB|WR|TE)\b\s*(.*)$/i) || p.match(/^(.*?)\s*\b(QB|RB|WR|TE)$/i);
    if (pm && /^(QB|RB|WR|TE)$/i.test(pm[1])) { pos = pos || pm[1].toUpperCase(); school = school || pm[2] || null; }
    else if (pm) { pos = pos || pm[2].toUpperCase(); school = school || pm[1] || null; }
    else school = school || p;
  }
  return { name: name.trim(), pos, school: school ? school.trim() : null };
}

// tabs: [{name, csv}] from /api/devy; users: Sleeper /league/{id}/users.
// → { owners: {userId: [name]}, info: {key: {name, pos, school}}, log: [{ph, devy, year}] newest first }
function devyParseSheet(tabs, users, { rename = {} } = {}) {
  // Sheet typos fixed by the league config (worker/src/devy.js `rename`), applied to every name read.
  const fixes = {};
  for (const [from, to] of Object.entries(rename || {})) fixes[normName(from)] = to;
  const fix = n => fixes[normName(n)] || n;
  const uKey = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const ulist = (users || []).map(u => ({ id: u.user_id, k: uKey(u.display_name) })).filter(u => u.k);
  const matchUser = cell => {
    const c = uKey(cell);
    if (c.length < 3) return null;
    const exact = ulist.filter(u => u.k === c);
    if (exact.length === 1) return exact[0].id;
    const pre = ulist.filter(u => Math.min(u.k.length, c.length) >= 5 && (u.k.startsWith(c) || c.startsWith(u.k)));
    if (pre.length === 1) return pre[0].id;
    const fz = ulist.filter(u => c.length >= 6 && devyLev(u.k, c) <= 2);
    return fz.length === 1 ? fz[0].id : null;
  };
  const owners = {}, info = {}, log = [];
  const addInfo = (name, pos, school) => {
    const key = normName(name); if (!key) return;
    const cur = info[key] || (info[key] = { name: name.trim(), pos: null, school: null });
    cur.pos = cur.pos || pos || null; cur.school = cur.school || school || null;
  };
  for (const tab of tabs || []) {
    const rows = csvRows(tab.csv).map(r => r.map(c => (c || '').trim()));
    const lc = r => r.map(c => c.toLowerCase());
    // A table header: Player/Devy Player + College or Position.
    const tableCols = new Set();
    rows.forEach((r, hi) => {
      const L = lc(r);
      const devyC = L.indexOf('devy player') !== -1 ? L.indexOf('devy player') : L.indexOf('player');
      const isLog = L.includes('devy player') && (L.includes('placeholder') || L.includes('player'));
      if (devyC === -1 || (!isLog && L.indexOf('college') === -1 && L.indexOf('position') === -1)) return;
      const colC = L.indexOf('college'), posC = L.indexOf('position');
      const phC = L.indexOf('placeholder') !== -1 ? L.indexOf('placeholder') : (L.indexOf('devy player') !== -1 ? L.indexOf('player') : -1);
      const mgrC = L.indexOf('manager');
      [devyC, colC, posC, phC, mgrC, L.indexOf('pick'), L.indexOf('startup pick')].forEach(c => { if (c >= 0) tableCols.add(c); });
      const ym = String(tab.name || '').match(/(\d{4})/);
      for (let i = hi + 1; i < rows.length; i++) {
        const r2 = rows[i], nm = r2[devyC];
        if (!nm) continue;
        if (lc(r2).includes('player') && lc(r2).includes('college')) break;   // next table
        addInfo(fix(nm), posC >= 0 ? r2[posC] : null, colC >= 0 ? r2[colC] : null);
        if (phC >= 0 && r2[phC]) log.push({ ph: normName(r2[phC]), devy: fix(nm), year: ym ? +ym[1] : 0 });
      }
    });
    // Manager blocks: a row with 2+ cells naming league users (outside the
    // table columns above) heads a block; names run down until the next one.
    const heads = [];
    rows.forEach((r, i) => {
      const cols = [];
      r.forEach((c, j) => { if (!tableCols.has(j)) { const id = matchUser(c); if (id) cols.push([j, id]); } });
      if (cols.length >= 2) heads.push({ i, cols });
    });
    heads.forEach((h, n) => {
      const end = n + 1 < heads.length ? heads[n + 1].i : rows.length;
      for (const [j, id] of h.cols) {
        const list = owners[id] || (owners[id] = []);
        for (let i = h.i + 1; i < end; i++) { const v = rows[i][j]; if (v) list.push(fix(v)); }
      }
    });
  }
  log.sort((a, b) => b.year - a.year);
  return { owners, info, log };
}

// Has this devy player already reached the NFL? Sleeper's player map is the
// test: an offensive player with his name at his position, whose record is a
// real one (a college or a team — Sleeper keeps bare stubs for some prospects).
// College is NOT required to match: transfers are routine (Jaydn Ott Cal →
// Oklahoma), and the sheet keeps the school he was drafted from.
// Position must match, or "Ryan Williams" WR Alabama graduates as an NFL RB.
function devyNflIndex(allPlayers) {
  const idx = {};
  for (const p of Object.values(allPlayers || {})) {
    if (!['QB','RB','WR','TE'].includes(p?.position) || !(p.college || p.team)) continue;
    const k = normName(p.full_name || `${p.first_name || ''} ${p.last_name || ''}`);
    if (k) (idx[k] = idx[k] || []).push(p);
  }
  return idx;
}
function devyInNfl(nflIdx, name, pos) {
  const hits = nflIdx[normName(name || '')];
  if (!hits?.length) return false;
  const want = String(pos || '').toUpperCase().split(/[\/, ]+/).filter(Boolean);
  return want.length > 0 && hits.some(p => want.includes(p.position));
}

// → { byPid: {pid: {name, pos, school, src, note, nfl?}}, missing: {rosterId: [{name, pos, school}]} }
// src: 'sheet' (on the owner's list) | 'other' (on another manager's list) | 'nick' | 'log' | null
// nfl: true = he has graduated (or the placeholder IS a former devy player, e.g.
// Travis Hunter). hidden: graduated or on the config's ignore list — the slot is
// dead weight and hosts skip it entirely (not listed, not tradeable). Hidden
// names are dropped from `missing` too, whose entries carry a `note` on why.
function devyResolve({ rosters, users, allPlayers, sheet, ignore = [] }) {
  const userName = {};
  for (const u of users || []) userName[u.user_id] = u.display_name || u.user_id;
  const remaining = {};   // userId → Map(key → sheet name)
  for (const [uid, names] of Object.entries(sheet.owners)) {
    remaining[uid] = new Map(names.map(n => [normName(n), n]));
  }
  const fullName = p => p.full_name || `${p.first_name || ''} ${p.last_name || ''}`.trim();
  const slots = [];       // {pid, uid, rid, nick, logs}
  for (const r of rosters || []) {
    for (const pid of r.players || []) {
      const p = allPlayers?.[pid];
      if (!devyIsPlaceholder(p)) continue;
      const nick = devyParseNick(r.metadata?.[`p_nick_${pid}`]);
      const phKey = normName(fullName(p));
      const logs = sheet.log.filter(l => devyNameMatch(phKey, l.ph) || devyNameMatch(l.ph, phKey));
      slots.push({ pid, uid: r.owner_id, rid: r.roster_id, nick, logs });
    }
  }
  const byPid = {};
  const take = (map, cand) => {
    if (!map || !cand) return null;
    const c = normName(cand);
    for (const [k, v] of map) if (devyNameMatch(c, k)) { map.delete(k); return v; }
    return null;
  };
  const describe = (name, extra) => {
    const i = sheet.info[normName(name)] || {};
    return { name, pos: i.pos || extra?.pos || null, school: i.school || extra?.school || null };
  };
  const open = () => slots.filter(s => !byPid[s.pid]);
  const logSays = (s, name) => s.logs.find(l => devyNameMatch(normName(name), normName(l.devy)));
  // 0: nickname AND a draft-tab row agree — claims first, so when two
  // placeholders carry the same nickname (one stale), the one the draft tab
  // backs gets the name (muffdaddy1: Cole Murphy, not Stephen Hauschka, is Duce Robinson).
  for (const s of open()) {
    if (!s.nick?.name || !logSays(s, s.nick.name)) continue;
    const n = take(remaining[s.uid], s.nick.name);
    if (n) byPid[s.pid] = { ...describe(n, s.nick), src: 'sheet', note: null };
  }
  // 1 + 2: the owner's own list, nickname first, then the draft logs.
  for (const s of open()) { const n = take(remaining[s.uid], s.nick?.name); if (n) byPid[s.pid] = { ...describe(n, s.nick), src: 'sheet', note: null }; }
  for (const s of open()) {
    for (const l of s.logs) { const n = take(remaining[s.uid], l.devy); if (n) { byPid[s.pid] = { ...describe(n), src: 'sheet', note: null }; break; } }
  }
  // 3: nickname on another manager's list — Sleeper wins, sheet is flagged.
  for (const s of open()) {
    if (!s.nick) continue;
    for (const [uid, map] of Object.entries(remaining)) {
      if (uid === s.uid) continue;
      const n = take(map, s.nick.name);
      if (n) { byPid[s.pid] = { ...describe(n, s.nick), src: 'other', note: `Sheet lists him under ${userName[uid] || 'another manager'}` }; break; }
    }
  }
  // 4 + 5
  const claimed = new Map();   // normName → placeholder full name, for the duplicate note
  for (const s of slots) if (byPid[s.pid]?.name) claimed.set(normName(byPid[s.pid].name), fullName(allPlayers[s.pid]));
  for (const s of open()) {
    const dup = s.nick?.name && [...claimed].find(([k]) => devyNameMatch(normName(s.nick.name), k));
    const logged = s.nick?.name && logSays(s, s.nick.name);
    if (dup) byPid[s.pid] = { ...describe(s.nick.name, s.nick), src: 'nick', note: `Duplicate: ${dup[1]} already holds this nickname (likely a stale placeholder)` };
    else if (logged) byPid[s.pid] = { ...describe(s.nick.name, s.nick), src: 'log', note: `In the ${logged.year || 'startup'} draft tab — not on the manager's current list` };
    else if (s.nick?.name) byPid[s.pid] = { ...describe(s.nick.name, s.nick), src: 'nick', note: 'Named by Sleeper nickname — not on the sheet' };
    else if (s.logs[0]) byPid[s.pid] = { ...describe(s.logs[0].devy), src: 'log', note: `From the ${s.logs[0].year || 'startup'} draft tab — not on the current sheet` };
    else byPid[s.pid] = { name: null, pos: null, school: null, src: null, note: 'No name on Sleeper or the sheet' };
  }
  // Graduates. An unnamed placeholder that is itself a former devy player
  // (in the sheet's player table) has graduated onto his own roster spot.
  const nflIdx = devyNflIndex(allPlayers);
  const ignoreSet = new Set((ignore || []).map(normName));
  const ignored = n => ignoreSet.has(normName(n));
  for (const s of slots) {
    const d = byPid[s.pid];
    if (d.name ? devyInNfl(nflIdx, d.name, d.pos) : !!sheet.info[normName(fullName(allPlayers[s.pid]))]) d.nfl = true;
    if (d.nfl || (d.name && ignored(d.name))) d.hidden = true;
  }
  // Sheet names with no placeholder: say what happened to the one he was
  // drafted with, when a draft tab names it — dropped, or now on another
  // roster under a different devy name (placeholders get recycled).
  const rosterOf = {}, rosterOwner = {};
  for (const r of rosters || []) { rosterOwner[r.roster_id] = r.owner_id; for (const pid of r.players || []) rosterOf[pid] = r.roster_id; }
  const phByName = {};
  for (const [pid, p] of Object.entries(allPlayers || {})) {
    if (!devyIsPlaceholder(p)) continue;
    const k = normName(fullName(p));
    if (k && (!phByName[k] || rosterOf[pid])) phByName[k] = pid;
  }
  const whyMissing = name => {
    const l = sheet.log.find(x => devyNameMatch(normName(name), normName(x.devy)));
    if (!l) return 'No placeholder on Sleeper';
    const pid = phByName[l.ph];
    const ph = pid ? fullName(allPlayers[pid]) : l.ph;
    const where = `Drafted with ${ph} (${l.year || 'startup'})`;
    if (!pid || !rosterOf[pid]) return `${where} — since dropped; no placeholder on Sleeper`;
    const now = byPid[pid]?.name;
    return `${where} — now on ${userName[rosterOwner[rosterOf[pid]]] || 'another'}'s roster${now ? ` as ${now}` : ''}`;
  };
  const missing = {};
  for (const r of rosters || []) {
    const left = [...(remaining[r.owner_id]?.values() || [])].map(n => describe(n))
      .filter(m => !devyInNfl(nflIdx, m.name, m.pos) && !ignored(m.name))
      .map(m => ({ ...m, note: whyMissing(m.name) }));
    if (left.length) missing[r.roster_id] = left;
  }
  return { byPid, missing };
}

// Fetch + resolve. null for a league with no devy sheet (or on any failure —
// a devy league then just looks like it did before this existed).
async function devyLoad({ apiBase, leagueId, prevLeagueId, rosters, users, allPlayers }) {
  try {
    const qs = `league=${encodeURIComponent(leagueId)}${prevLeagueId ? `&prev=${encodeURIComponent(prevLeagueId)}` : ''}`;
    const res = await fetch(`${apiBase}/devy?${qs}`).then(r => r.ok ? r.json() : null);
    if (!res?.devy) return null;
    const sheet = devyParseSheet(res.tabs, users, { rename: res.rename });
    return { ...devyResolve({ rosters, users, allPlayers, sheet, ignore: res.ignore }), sheetUrl: res.sheetUrl };
  } catch (e) {
    console.warn('[devy] load failed', e);
    return null;
  }
}

// ── ESPN enrichment ── current position / school / class / season stats for
// every devy name, from ESPN's college-football search + athlete detail.
// Called FROM THE BROWSER: ESPN's site APIs send Access-Control-Allow-Origin: *,
// and a Worker-side proxy came back empty in production (ESPN answering
// Cloudflare egress differently), which a browser fetch sidesteps.
// The sheet's school is where he was drafted from; ESPN's is where he plays now.
// Fills `d.espn` in place on byPid and missing entries (object, or false = no
// confident match); `d.espnError` when ESPN couldn't be reached (never cached).
// Results are cached per player in localStorage: 7 days for a match, 6 h for
// a miss. Never throws; the sheet's pos/school stay the fallback.
const DEVY_ESPN_SEARCH = q => `https://site.web.api.espn.com/apis/search/v2?query=${encodeURIComponent(q)}&limit=15&type=player`;
const DEVY_ESPN_ATHLETE = id => `https://site.web.api.espn.com/apis/common/v3/sports/football/college-football/athletes/${id}`;
const DEVY_ESPN_TTL_HIT = 7 * 86400e3, DEVY_ESPN_TTL_MISS = 6 * 3600e3;
const DEVY_POS_GROUP = { QB: 'QB', RB: 'RB', HB: 'RB', FB: 'RB', WR: 'WR', TE: 'TE', ATH: 'ATH' };
const DEVY_SKILL = new Set(['QB', 'RB', 'WR', 'TE', 'ATH']);

// Name: exact, one typo ("Eyiss" in the sheet, "Elyiss" at ESPN), or the same
// first + last token ("Ryan Coleman-Williams" is Ryan Williams).
function devyEspnNameMatch(want, got) {
  const A = normName(want), B = normName(got), a = A.split(' '), b = B.split(' ');
  if (!a[0] || !b[0]) return false;
  if (A === B || (A.length >= 8 && devyLev(A, B) <= 1)) return true;
  return a[0] === b[0] && a[a.length - 1] === b[b.length - 1];
}
function devyEspnSchoolMatch(sheetSchool, subtitle) {
  const sch = normName(sheetSchool), t = normName(subtitle);
  if (!sch || !t) return false;
  return t === sch || t.startsWith(sch + ' ') || (sch.length >= 4 && t.split(' ').slice(0, 3).join(' ').includes(sch));
}
// College-football results whose name matches, newest ESPN id first (current
// players have the highest ids — a 2015 namesake at Mercer sorts last).
function devyEspnCandidates(searchJson, name) {
  const out = [];
  for (const g of searchJson?.results || []) for (const c of g.contents || []) {
    if (c.defaultLeagueSlug !== 'college-football' || !devyEspnNameMatch(name, c.displayName)) continue;
    const id = (String(c.uid || '').match(/~a:(\d+)/) || [])[1];
    if (id) out.push({ id, name: c.displayName, team: c.subtitle || '' });
  }
  return out.sort((x, y) => +y.id - +x.id);
}
function devyEspnAthlete(a, id) {
  const stats = (a?.statsSummary?.statistics || []).slice(0, 4).map(st => `${st.displayValue} ${st.abbreviation}`).join(' · ');
  return {
    espnId: id, name: a?.displayName || null, pos: a?.position?.abbreviation || null,
    team: a?.team?.location || a?.team?.displayName || null, teamFull: a?.team?.displayName || null,
    cls: a?.displayExperience || null, jersey: a?.jersey || null,
    stats: stats || null, statsLabel: a?.statsSummary?.displayName || null,
    url: `https://www.espn.com/college-football/player/_/id/${id}`,
  };
}
// One player. Throws when ESPN can't be reached (so it isn't cached as a miss).
// Same school → any skill position (he can move TE → WR: Duce Robinson).
// Different school (a transfer, or a namesake) → exact position + a class +
// stats, unless he's the ONLY exact-name college player ESPN has.
async function devyEspnLookup({ n, pos, sch }) {
  const get = async url => { const r = await fetch(url); if (!r.ok) throw new Error(`ESPN ${r.status}`); return r.json(); };
  const res = await get(DEVY_ESPN_SEARCH(n));
  let cands = devyEspnCandidates(res, n);
  if (!cands.length && res?.didYouMean && normName(res.didYouMean) !== normName(n)) cands = devyEspnCandidates(await get(DEVY_ESPN_SEARCH(res.didYouMean)), n);
  if (!cands.length) return null;
  const want = String(pos || '').toUpperCase().split(/[\/, ]+/).map(x => DEVY_POS_GROUP[x] || x).filter(Boolean);
  const bySchool = cands.filter(c => devyEspnSchoolMatch(sch, c.team));
  const lone = cands.length === 1 && normName(cands[0].name) === normName(n);
  for (const c of [...bySchool, ...cands.filter(c => !bySchool.includes(c))].slice(0, 3)) {
    const a = (await get(DEVY_ESPN_ATHLETE(c.id)))?.athlete;
    if (!a) continue;
    const info = devyEspnAthlete(a, c.id), g = DEVY_POS_GROUP[info.pos] || info.pos, schoolHit = bySchool.includes(c);
    const ok = schoolHit ? DEVY_SKILL.has(g)
      : lone ? DEVY_SKILL.has(g) && !!info.cls
      : want.includes(g) && !!info.cls && !!info.stats;
    if (ok) return { ...info, schoolMatched: schoolHit };
  }
  return null;
}

async function devyEnrich({ devy, onUpdate }) {
  if (!devy) return;
  const entries = [...Object.values(devy.byPid).filter(d => !d.hidden && d.name), ...Object.values(devy.missing).flat()];
  const byName = new Map();
  for (const e of entries) { if (!byName.has(e.name)) byName.set(e.name, []); byName.get(e.name).push(e); }
  const cacheKey = q => `devy_espn_v4|${normName(q.n)}|${String(q.pos || '').toUpperCase()}|${normName(q.sch)}`;
  const todo = [];
  for (const [n, list] of byName) {
    const q = { n, pos: list[0].pos || '', sch: list[0].school || '' };
    let c = null;
    try { c = JSON.parse(localStorage.getItem(cacheKey(q)) || 'null'); } catch {}
    if (c && Date.now() - c.at < (c.hit ? DEVY_ESPN_TTL_HIT : DEVY_ESPN_TTL_MISS)) { for (const e of list) e.espn = c.hit || false; }
    else todo.push(q);
  }
  // Four players at a time — polite to ESPN, ~10 s for a cold 150-player league.
  let i = 0;
  const worker = async () => {
    while (i < todo.length) {
      const q = todo[i++];
      try {
        const hit = await devyEspnLookup(q);
        for (const e of byName.get(q.n)) e.espn = hit || false;
        try { localStorage.setItem(cacheKey(q), JSON.stringify({ at: Date.now(), hit })); } catch {}
      } catch (err) {
        for (const e of byName.get(q.n)) e.espnError = String(err?.message || err);
      }
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
  try { onUpdate?.(); } catch {}
}

const DEVY_CLS = { freshman: 'Fr', sophomore: 'So', junior: 'Jr', senior: 'Sr', graduate: 'Gr' };
function devyClsShort(c) {
  if (!c) return '';
  const m = String(c).toLowerCase().match(/(redshirt\s+)?(freshman|sophomore|junior|senior|graduate)/);
  return m ? (m[1] ? 'RS ' : '') + DEVY_CLS[m[2]] : c;
}

// First NFL draft a devy player can enter: three seasons out of high school.
// ESPN reports academic class only (no redshirt flag), so this is the EARLIEST
// eligible year — a redshirt sophomore is eligible a year before it says, and
// a junior may go back to school. A senior (or anyone past year 4) is out of
// eligibility: `final`. When ESPN's latest stats are an older season ("2025
// season stats"), the class is aged forward to the current one.
// → {year, final, yrs} or null. `now` is injectable for tests.
const DEVY_CLASS_YRS = { freshman: 1, sophomore: 2, junior: 3, senior: 4, graduate: 5 };
function devyDraftYear(e, now = new Date()) {
  const m = String(e?.cls || '').toLowerCase().match(/(redshirt\s+)?(freshman|sophomore|junior|senior|graduate)/);
  if (!m) return null;
  const season = now.getMonth() >= 2 ? now.getFullYear() : now.getFullYear() - 1;   // CFB season the stats belong to
  const statsYr = +(String(e.statsLabel || '').match(/(\d{4})/) || [])[1] || season;
  const yrs = DEVY_CLASS_YRS[m[2]] + (m[1] ? 1 : 0) + Math.max(0, season - statsYr);
  const next = season + 1;
  return { year: next + Math.max(0, 3 - yrs), final: yrs >= 4, yrs };
}

// What to show for one devy entry: `line` ("QB · UCLA · Sr"), `draftYear` /
// `draftFinal` (devyDraftYear), `stats`
// ("982 YDS · 4 TD · 4 INT"), `moved` (a transfer since the sheet was written,
// or a match ESPN made at a different school — worth a glance), `title`, `url`.
function devyInfo(d) {
  const e = d?.espn;
  if (!e) {
    return { line: [d?.pos, d?.school].filter(Boolean).join(' · '), stats: '', moved: false, url: null, draftYear: null, draftFinal: false,
             title: d?.espnError ? `ESPN lookup failed (${d.espnError}) — position/school from the sheet`
                  : e === false ? 'Not found on ESPN — position/school from the sheet' : 'Position/school from the sheet' };
  }
  const moved = !e.schoolMatched && !!d.school;
  const line = [e.pos || d.pos, e.team, devyClsShort(e.cls)].filter(Boolean).join(' · ');
  const dy = devyDraftYear(e);
  const draftTitle = !dy ? '' : dy.final
    ? `Draft: ${dy.year} — out of college eligibility after this season`
    : `Draft: eligible ${dy.year} at the earliest (${dy.yrs === 3 ? 'can declare or return to school' : 'a year earlier if he redshirted'})`;
  const title = [
    draftTitle,
    `ESPN: ${e.name}${e.jersey ? ' #' + e.jersey : ''} · ${e.pos || '?'} · ${e.teamFull || e.team || '?'}${e.cls ? ' · ' + e.cls : ''}`,
    e.stats ? `${e.statsLabel || 'Season'}: ${e.stats}` : '',
    d.school ? `Sheet: ${[d.pos, d.school].filter(Boolean).join(' · ')}${moved ? ' — transferred (or check the match)' : ''}` : '',
  ].filter(Boolean).join('\n');
  return { line, stats: e.stats || '', moved, title, url: e.url, draftYear: dy?.year || null, draftFinal: !!dy?.final };
}

// One line of label for a resolved placeholder: "Arch Manning" + "QB · Texas".
// Devy list order: QB, RB, WR, TE (ESPN's current position, else the sheet's;
// "RB/WR" sorts by its first), then earliest draft year, then name.
// Takes devy entries (byPid / missing items) — `name` is read off them.
const DEVY_POS_ORDER = ['QB', 'RB', 'WR', 'TE'];
function devyCompare(a, b) {
  const posIdx = d => {
    const p = String(d?.espn?.pos || d?.pos || '').toUpperCase().split(/[\/, ]+/)[0];
    const i = DEVY_POS_ORDER.indexOf(DEVY_POS_GROUP[p] || p);
    return i === -1 ? 9 : i;
  };
  const yr = d => devyDraftYear(d?.espn)?.year || 9999;
  return posIdx(a) - posIdx(b) || yr(a) - yr(b) || String(a?.name || '').localeCompare(String(b?.name || ''));
}

// "'27" chip for the earliest draft year; solid when he has no eligibility left.
function devyDraftChip(info) {
  if (!info?.draftYear) return '';
  return `<span class="devy-yr${info.draftFinal ? ' devy-yr-final' : ''}">'${String(info.draftYear).slice(2)}</span>`;
}

function devyLabel(d, placeholderName) {
  return {
    name: d?.name || `Unnamed devy (${placeholderName || '?'})`,
    sub: [d?.pos, d?.school].filter(Boolean).join(' · '),
  };
}
