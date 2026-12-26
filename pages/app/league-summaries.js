// League Summaries tab: odds, guillotine, Weekly Recap

// ── League Summaries ──────────────────────────────────────────────────────────

async function renderLeagueSummaries() {
  if (!S.leagues.length) {
    setC('<div class="empty-state"><p>No leagues found for this user</p></div>');
    return;
  }
  if (LS.loaded) { lsDrawTable(); return; }
  // Already loading (the user left and came back): show that, and let the
  // running load paint the table when it lands.
  if (LS.loading) { setC(loading('Loading league standings…')); return; }
  LS.loading = true;
  // Ensure prefs are loaded (reuse RS.prefs; rsLoadPrefs populates it)
  // Only skip if Rostership has already been visited (which sets RS.selectedLeagues).
  // Don't gate on RS.prefs being empty — ESPN entries from loadEspnLeagues can
  // populate it before we get here, causing prefs to never load for Sleeper leagues.
  if (RS.selectedLeagues === null) {
    RS.selectedLeagues = new Set(S.leagues.map(lg => lg.league_id));
    await rsLoadPrefs();
  }
  if (S.tab === 'leagues') setC(loading('Loading league standings…'));
  try {
    await Promise.all([lsLoadData(), loadPlayers()]);
    LS.loaded = true;
    lsRestoreOddsCache();
  } catch(e) {
    if (S.tab === 'leagues') setC(errHtml(e));
    LS.loading = false;
    return;
  }
  LS.loading = false;
  lsDrawTable();
  // A new week just finished and nothing's cached for it → generate its recap
  // odds now rather than waiting for a button press.
  if (!LS._autoOdds && !LS.oddsLoading && (lsRecapNeedsOdds() || lsPowerMissing())) {
    LS._autoOdds = true;
    LS._oddsUseCache = true;
    lsSimulateAllLeagues();
  }
}

// Leagues read at once by lsLoadData (each also fans out a read per week).
const LS_FETCH_LIMIT = 8;

// Leagues whose rosters couldn't be read even after retries: named above the
// table with a Retry, instead of a silent row of dashes.
async function lsRetryFailed() {
  const ids = [...(LS.failed || [])];
  if (!ids.length) return;
  LS.retrying = true; lsDrawTable();
  try { await lsLoadData({ only: ids }); } catch (_) {}
  LS.retrying = false;
  lsDrawTable();
  // Odds for the ones that came back (cached leagues aren't re-simulated).
  const got = ids.filter(id => LS.leagueData[id]);
  if (got.length) lsEnsureOddsFor(got).then(() => lsDrawTable()).catch(() => {});
}

// opts.only: just these league ids (MFL leagues that arrived after a load).
async function lsLoadData(opts = {}) {
  await getNflState();
  await loadPlayers(); // ESPN roster→Sleeper-id name matching below needs S._playersByName ready
  const lgs = opts.only ? S.leagues.filter(l => opts.only.includes(l.league_id)) : S.leagues;
  // loadUser() fires the league-detail fetches without awaiting them, but banked
  // weeks (median games), the recap filters and the sim all read settings.
  // Capped and retried: ~80 leagues fired at once get spurious 404s back from
  // Sleeper, and each one used to leave a league blank with no message.
  await mapLimit(lgs.filter(lg => lg.source !== 'espn' && !S.leagueDetails[lg.league_id]), LS_FETCH_LIMIT,
    lg => apiRetry('/league/' + lg.league_id).then(dd => { if (dd) S.leagueDetails[lg.league_id] = dd; }).catch(() => {}));
  if (!opts.only) LS.failed = new Set();
  await mapLimit(lgs, LS_FETCH_LIMIT, async lg => {
    if (lg.source === 'espn') return lsLoadEspnLeague(lg);
    try {
      const rosters = await apiRetry('/league/' + lg.league_id + '/rosters');
      LS.failed?.delete(lg.league_id);
      if (!rosters?.length) return;
      const mine = rosters.find(r => r.owner_id === S.userId);
      if (!mine) return;
      const numTeams = rosters.length;
      const detail = S.leagueDetails[lg.league_id];
      const playoffTeams = detail?.settings?.playoff_teams ?? Math.floor(numTeams / 2);
      // Sort by wins desc → points-for desc
      const sorted = [...rosters].sort((a, b) => {
        const wa = a.settings?.wins || 0, wb = b.settings?.wins || 0;
        if (wb !== wa) return wb - wa;
        const pfA = (a.settings?.fpts || 0) + (a.settings?.fpts_decimal || 0) / 100;
        const pfB = (b.settings?.fpts || 0) + (b.settings?.fpts_decimal || 0) / 100;
        return pfB - pfA;
      });
      const standing = sorted.findIndex(r => r.roster_id === mine.roster_id) + 1;
      const rosterPlayers = {}, rosterStats = {}, rosterOwners = {};
      for (const r of rosters) {
        rosterPlayers[r.roster_id] = r.players || [];
        rosterOwners[r.roster_id]  = r.owner_id || null;
        rosterStats[r.roster_id]   = {
          wins:  r.settings?.wins  || 0,
          fpts:  (r.settings?.fpts || 0) + (r.settings?.fpts_decimal || 0) / 100,
          maxPf: sleeperMaxPf(r) || 0,  // Sleeper "potential points"
        };
      }
      // No potential points yet (Sleeper fills ppts in after scoring) → rank Max PF on PF.
      if (!Object.values(rosterStats).some(s => s.maxPf > 0)) {
        for (const s of Object.values(rosterStats)) s.maxPf = s.fpts;
      }
      const median = detail?.settings?.league_average_match === 1;
      const played = (mine.settings?.wins || 0) + (mine.settings?.losses || 0) + (mine.settings?.ties || 0);
      LS.leagueData[lg.league_id] = {
        standing, numTeams, playoffTeams,
        wins:   mine.settings?.wins   || 0,
        losses: mine.settings?.losses || 0,
        myRosterId: mine.roster_id,
        apWins: null, apLosses: null,
        rosterPlayers, rosterStats, rosterOwners,
        median,
        // Weeks already in the records — derived from the records themselves, not
        // the NFL calendar, so the sim can never re-simulate (or skip) a week that
        // Sleeper has or hasn't processed yet. A median league plays 2 games a week.
        banked: Math.round(played / (median ? 2 : 1)),
        weekly: {},
      };
    } catch(_) { LS.failed?.add(lg.league_id); }
  });
  // Per-week results + all-play (Sleeper — ESPN builds its own in lsLoadEspnLeague
  // from the schedule it already fetched)
  await mapLimit(lgs, LS_FETCH_LIMIT, async lg => {
    if (lg.source === 'espn') return;
    const d = LS.leagueData[lg.league_id];
    if (!d) return;
    d.weekly = await lsLoadWeekly(lg.league_id, d);
    lsApplyApTotals(d);
  });
  // ESPN leagues append to S.leagues whenever they finish loading, and the list above
  // was read long ago. Pick up any that landed during this load: loadEspnLeagues()
  // only backfills once LS.loaded is set, so nothing else would ever fill them in.
  if (opts.only) { lsRecapSnapshot(); return; }
  const tried = new Set();
  for (;;) {
    const late = S.leagues.filter(lg => ['espn', 'mfl', 'yahoo'].includes(lg.source) && !LS.leagueData[lg.league_id] && !tried.has(lg.league_id));
    if (!late.length) break;
    late.forEach(lg => tried.add(lg.league_id));
    const lateMfl = late.filter(lg => lg.source === 'mfl' || lg.source === 'yahoo').map(lg => lg.league_id);
    await Promise.all([...late.filter(lg => lg.source === 'espn').map(lsLoadEspnLeague),
                       lateMfl.length ? lsLoadData({ only: lateMfl }) : null]);
  }
  lsRecapSnapshot();
}

// ESPN counterpart to the Sleeper branch above — populates LS.leagueData the
// same shape (standing/numTeams/playoffTeams/wins/losses/myRosterId/
// rosterPlayers/rosterStats) plus an `_espn` stash (settings + numeric league
// id) the playoff-odds simulation below needs. Rosters are matched to Sleeper
// player ids by name — same pattern as rsBuildRows()'s ESPN branch.
async function lsLoadEspnLeague(lg) {
  const espnId  = S.leagueDetails[lg.league_id]?._espnId;
  const season  = S.nflState?.season || new Date().getFullYear().toString();
  try {
    // mMatchupScore adds the whole season schedule (with scores) — all-play, the
    // weekly recap and the odds sim's future matchups all read it from one call.
    const r = await fetch(`/api/espn/fantasy/${espnId}?view=mRoster&view=mTeam&view=mSettings&view=mMatchupScore&seasonId=${season}`, { credentials: 'include' });
    if (!r.ok) { console.warn(`[League Summaries] ${lg.name}: ESPN returned ${r.status}`); return; }
    const d = await r.json();
    const mySWID = S.espnSettings?.swid || '';
    const teams  = d.teams || [];
    const myTeam = espnMyTeam(teams, mySWID);
    if (!myTeam) { console.warn(`[League Summaries] ${lg.name}: no team matches your SWID`); return; }

    const numTeams     = teams.length;
    const playoffTeams = d.settings?.scheduleSettings?.playoffTeamCount ?? Math.floor(numTeams / 2);

    const sorted = [...teams].sort((a, b) => {
      const wa = a.record?.overall?.wins || 0, wb = b.record?.overall?.wins || 0;
      if (wb !== wa) return wb - wa;
      return (b.record?.overall?.pointsFor || 0) - (a.record?.overall?.pointsFor || 0);
    });
    const standing = sorted.findIndex(t => t.id === myTeam.id) + 1;

    const rosterPlayers = {}, rosterStats = {}, rosterNames = {}, seedOf = {};
    for (const t of teams) {
      // Team name first, owner (ESPN display name, from members) second. Scout renders these on its result cards — ESPN has no /users
      // endpoint to resolve a team id against the way Sleeper does.
      rosterNames[t.id] = shEspnLabel(d, t, 'Team ' + t.id);
      const pids = [];
      for (const entry of (t.roster?.entries || [])) {
        const pl  = entry.playerPoolEntry?.playerPoolEntry?.player || entry.playerPoolEntry?.player;
        const pid = pl ? S._playersByName[normName(pl.fullName)] : null;
        if (pid) pids.push(pid);
      }
      rosterPlayers[t.id] = pids;
      seedOf[t.id] = t.playoffSeed;
      rosterStats[t.id]   = {
        wins:  t.record?.overall?.wins || 0,
        fpts:  t.record?.overall?.pointsFor || 0,
        maxPf: t.record?.overall?.pointsFor || 0,  // ESPN exposes no potential points here — PF stands in
      };
    }

    const rec      = myTeam.record?.overall || {};
    // ESPN's record can go on counting in the playoffs; banked is regular season only.
    const banked   = Math.min((rec.wins || 0) + (rec.losses || 0) + (rec.ties || 0), d.settings?.scheduleSettings?.matchupPeriodCount || Infinity);
    const schedule = d.schedule || [];
    const weekly   = {};
    for (let w = 1; w <= banked; w++) {
      const rows = [];
      for (const m of schedule) {
        if (m.matchupPeriodId !== w || !m.home) continue;
        const mid = m.away ? `${w}_${m.home.teamId}` : null;   // no away = bye
        rows.push({ rid: m.home.teamId, mid, pts: m.home.totalPoints || 0 });
        if (m.away) rows.push({ rid: m.away.teamId, mid, pts: m.away.totalPoints || 0 });
      }
      const res = lsWeekResult(rows, myTeam.id, false);
      if (res) weekly[w] = res;
    }

    LS.leagueData[lg.league_id] = {
      standing, numTeams, playoffTeams,
      wins:   rec.wins   || 0,
      losses: rec.losses || 0,
      myRosterId: myTeam.id,
      apWins: null, apLosses: null,
      rosterPlayers, rosterStats, rosterNames,
      median: false, banked, weekly,
      _espn: { id: espnId, settings: d.settings, schedule, seedOf },
    };
    lsApplyApTotals(LS.leagueData[lg.league_id]);
  } catch (e) {
    console.warn(`[League Summaries] ${lg.name}: ESPN load failed`, e);
  }
}

// One week, one league, from my seat. `rows` = [{rid, mid, pts}] for every team
// (mid null = no opponent). Median leagues add a second game: top half wins.
// Returns null for a week that isn't scored for me yet.
function lsWeekResult(rows, myRid, median) {
  const mine = rows.find(r => r.rid === myRid);
  if (!mine || !(mine.pts > 0)) return null;
  const others = rows.filter(r => r.rid !== myRid);
  const opp = mine.mid != null ? others.find(r => r.mid === mine.mid) : null;
  const g = { pts: mine.pts, opp: opp ? opp.pts : null, w: 0, l: 0, t: 0, apW: 0, apL: 0, apT: 0 };
  if (opp) {
    if (mine.pts > opp.pts) g.w++; else if (mine.pts < opp.pts) g.l++; else g.t++;
  }
  for (const o of others) {
    if (mine.pts > o.pts) g.apW++; else if (mine.pts < o.pts) g.apL++; else g.apT++;
  }
  if (median && others.length) {
    if (g.apL < Math.floor(rows.length / 2)) g.w++; else g.l++;
  }
  return g;
}

async function lsLoadWeekly(lgId, d) {
  const weekly = {};
  const res = await Promise.allSettled(
    Array.from({ length: d.banked }, (_, i) => apiRetry('/league/' + lgId + '/matchups/' + (i + 1)))
  );
  res.forEach((r, i) => {
    if (r.status !== 'fulfilled' || !Array.isArray(r.value)) return;
    const rows = r.value.map(m => ({ rid: m.roster_id, mid: m.matchup_id ?? null, pts: m.points || 0 }));
    const g = lsWeekResult(rows, d.myRosterId, d.median);
    if (g) weekly[i + 1] = g;
  });
  return weekly;
}

function lsApplyApTotals(d) {
  const wks = Object.values(d.weekly || {}).filter(g => !g.po);   // the column is the regular season
  d.apWins   = wks.reduce((s, g) => s + g.apW, 0);
  d.apLosses = wks.reduce((s, g) => s + g.apL, 0);
}

// ── Playoff simulation (ported from analyzer.html) ───────────────────────────

// espnRosterPositionsFromSlotCounts / crFetchEspnSchedule /
// crEspnScheduleToMatchupsByWeek now live in shared-utils.js (analyzer.html's
// own ESPN odds sim needs them too). Thin wrapper kept here so existing call
// sites below don't need to change.
async function lsFetchEspnScheduleByWeek(espnLeagueId, weeks) {
  const schedule = await crFetchEspnSchedule('/api', espnLeagueId);
  return crEspnScheduleToMatchupsByWeek(schedule, weeks);
}

// Season-over fallback: final standings (wins → PF) and final max PF, as 1/0
// maps in the same shape runSimulation returns, so the Scout tab and the recap
// can read them without a live simulation. Who made the playoffs is the league's
// real bracket once it's read (`d.bracket`, lsFetchBrackets): a commissioner can
// move a team in by hand, which the standings don't show.
function lsFinalStandings(d) {
  const teams = Object.entries(d.rosterStats || {}).map(([rid, s]) => ({ rosterId: Number(rid), ...s }));
  return finalStandingOdds(teams, d.playoffTeams, { bracket: d.bracket });
}

// Clinched outright: fewer than `playoffTeams` rivals can still reach my win
// total even by winning out. A rival who could only TIE me still counts against
// me — ties break on points, which isn't guaranteed. With no games left the ties
// are already broken, so the final standing decides.
function lsClinched(d, regularSeasonWeeks, spots = d.playoffTeams) {
  if (!(spots > 0) || !(regularSeasonWeeks > 0)) return false;   // 0 = a league with no playoffs
  const me = d.rosterStats?.[d.myRosterId];
  if (!me) return false;
  const left = Math.max(0, regularSeasonWeeks - d.banked) * (d.median ? 2 : 1);
  if (!left && d.bracket?.length) return lsFinalStandings(d).odds[d.myRosterId] === 1 && (spots >= d.playoffTeams || d.standing <= spots);
  if (!left) return d.standing <= spots;
  const catchers = Object.entries(d.rosterStats)
    .filter(([rid, s]) => Number(rid) !== d.myRosterId && s.wins + left >= me.wins).length;
  return catchers < spots;
}

// Same test against the bracket's bye slots (none → never clinched).
function lsClinchedBye(d, regularSeasonWeeks) {
  if (d.bracket?.length && regularSeasonWeeks > 0 && d.banked >= regularSeasonWeeks) return lsFinalStandings(d).bye?.[d.myRosterId] === 1;
  return lsClinched(d, regularSeasonWeeks, bracketByeSlots(d.playoffTeams) || 0);
}

// The Standing column's box and the legend above the table, best first.
const LS_SEED_MARKS = [
  { key: 'one', lbl: 'Clinched 1 seed' },
  { key: 'bye', lbl: 'Clinched bye' },
  { key: 'po',  lbl: 'Clinched playoffs' },
  { key: 'in',  lbl: 'In playoff position' },
];

// The best thing my team has clinched: 'one' | 'bye' | 'po' | null. Nothing to
// clinch in a league with no bracket.
function lsClinchLevel(lg, d) {
  if (!d || POINTS_ONLY_LEAGUES.has(lg.league_id) || LS_BIG_POOL_LEAGUES.has(lg.league_id)) return null;
  const weeks = lsRegularSeasonWeeks(lg, d, S.leagueDetails[lg.league_id]);
  if (!lsClinched(d, weeks)) return null;
  return lsClinched(d, weeks, 1) ? 'one' : lsClinchedBye(d, weeks) ? 'bye' : 'po';
}

// Writes a sim result onto the league entry (mine + every roster).
function lsApplyOdds(d, res) {
  d.playoffOdds    = res.odds?.[d.myRosterId] ?? null;
  d.byeOdds        = res.bye ? (res.bye[d.myRosterId] ?? null) : null;
  d.lastPfOdds     = res.lastPf?.[d.myRosterId] ?? null;
  d.allPlayoffOdds = res.odds;    // {rosterId: frac} — every team, for the Scout tab
  d.allByeOdds     = res.bye;
  d.allLastPfOdds  = res.lastPf;
  // Playoff Power rides in the same result (and the same cache entry). Re-apply
  // an existing one even when this result has none: its rank depends on the odds.
  if (res.power !== undefined) lsApplyPower(d, res.power);
  else if (d.pp) lsApplyPower(d, d.pp);
}

// ── Playoff Power ─────────────────────────────────────────────────────────────
// The League Analyzer's Playoff Power column, for MY team in each league: the
// same engine call (playoffPowerScores over each roster's optimal lineup for
// the league's playoff weeks still to come). Computed inside the odds run,
// which already has the projections, scoring and roster positions.

// analyzer.html's BIG_POOL_LEAGUES, under another name: that one is a top-level
// const in a page script, so declaring it in a shared file would be a redeclaration.
const LS_BIG_POOL_LEAGUES = new Set(['1366390746625642496']); // SFB16

// NFL weeks this league's bracket is played in, from this week on. Points-only
// and big-pool leagues have no bracket to be strong for (the analyzer skips them too).
function lsPlayoffWeeks(lg, d, detail) {
  if (POINTS_ONLY_LEAGUES.has(lg.league_id) || LS_BIG_POOL_LEAGUES.has(lg.league_id)) return [];
  let weeks;
  if (lg.source === 'espn') {
    const ss = d?._espn?.settings?.scheduleSettings || {};
    weeks = playoffWeeksFor({ start: (ss.matchupPeriodCount ?? 14) + 1, playoffTeams: ss.playoffTeamCount ?? d?.playoffTeams,
      roundType: (ss.playoffMatchupPeriodLength ?? 1) > 1 ? 2 : 0 });
  } else {
    weeks = playoffWeeksFor({ start: detail?.settings?.playoff_week_start ?? 15, playoffTeams: d?.playoffTeams,
      roundType: detail?.settings?.playoff_round_type ?? 0 });
  }
  const cur = Number(S.nflState?.week) || 0;
  return weeks.filter(w => w >= cur);
}

// → {weeks, scores: {rid: {score, ppw, gap}}}, or null when there's nothing to
// score (no playoff weeks left, or projections empty — never an FC fallback).
function lsPlayoffPower(d, weeks, projByWeek, scoring, rosterPositions) {
  if (!weeks.length) return null;
  const rows = Object.entries(d.rosterPlayers || {}).map(([rid, pids]) => ({
    rid: Number(rid),
    weeks: weeks.map(w => optimalLineupAndSigma(pids, projByWeek[w] || {}, scoring, rosterPositions, S.players)),
  }));
  if (!rows.length) return null;
  const avg = rows.reduce((s, r) => s + r.weeks.reduce((a, w) => a + w.mu, 0), 0) / (rows.length * weeks.length);
  if (avg < 20) return null;
  // rows ({rid, weeks:[{mu, sigma}]}) ride along: the Recap's title odds read them.
  return { weeks, scores: playoffPowerScores(rows), rows };
}

// My score, plus a rank among teams still alive (odds ≥ PP_ALIVE_MIN; no odds
// yet = alive). An eliminated team keeps its score but gets no rank.
function lsApplyPower(d, power) {
  d.pp = power || null;
  d.ppScore = d.ppPpw = d.ppRank = d.ppOf = null;
  const mine = power?.scores?.[d.myRosterId];
  if (!mine) return;
  d.ppScore = mine.score; d.ppPpw = mine.ppw;
  const odds = d.allPlayoffOdds;
  const alive = Object.entries(power.scores)
    .filter(([rid]) => !odds || odds[rid] == null || odds[rid] >= PP_ALIVE_MIN)
    .sort((a, b) => b[1].score - a[1].score);
  d.ppOf = alive.length;
  const i = alive.findIndex(([rid]) => Number(rid) === Number(d.myRosterId));
  d.ppRank = i >= 0 ? i + 1 : null;
}

// Leagues with playoff weeks ahead whose Playoff Power hasn't been worked out
// (an odds cache written before the column existed) — start-up runs the odds
// for these, reusing the cached odds and computing only the power.
function lsPowerMissing() {
  return S.leagues.some(lg => {
    const d = LS.leagueData[lg.league_id];
    if (!d || lsIsGuillotine(lg.league_id)) return false;
    // An entry cached before rows were kept has a score but nothing to project titles from.
    if (d.pp !== undefined && !(d.pp && !d.pp.rows)) return false;
    return lsPlayoffWeeks(lg, d, S.leagueDetails[lg.league_id]).length > 0;
  });
}

// Keyed to banked weeks, so a new week of results invalidates it immediately
// instead of serving last week's odds for up to 24h.
function lsOddsCacheKey(lg, d, detail) {
  const season = S.nflState?.season || String(new Date().getFullYear());
  return `ls_odds_v3_${lg.league_id}_${season}_b${d.banked ?? 0}_w${lsRegularSeasonWeeks(lg, d, detail)}`;
}

// Regular-season-length lookup shared by lsRestoreOddsCache/lsSimulateAllLeagues —
// Sleeper: detail.settings.playoff_week_start - 1. ESPN: settings.scheduleSettings.
// matchupPeriodCount is already the regular-season week count directly (no -1).
function lsRegularSeasonWeeks(lg, d, detail) {
  return lg.source === 'espn'
    ? (d?._espn?.settings?.scheduleSettings?.matchupPeriodCount ?? 14)
    : (detail?.settings?.playoff_week_start ?? 15) - 1;
}

function lsReadOddsCache(lg, d, detail) {
  try {
    const cached = JSON.parse(localStorage.getItem(lsOddsCacheKey(lg, d, detail)) || 'null');
    if (cached && Date.now() - cached.ts < 24 * 3600 * 1000 && cached.odds) return cached;
  } catch (_) {}
  return null;
}

function lsRestoreOddsCache() {
  let anyRestored = false;
  for (const lg of S.leagues) {
    const d      = LS.leagueData[lg.league_id];
    const detail = S.leagueDetails[lg.league_id];
    if (!d || (lg.source !== 'espn' && !detail)) continue;
    const cached = lsReadOddsCache(lg, d, detail);
    if (cached) { lsApplyOdds(d, cached); anyRestored = true; }
  }
  if (anyRestored) {
    LS.oddsLoaded = true;
    lsRecapSnapshot();
  }
}

// Make sure League Summaries' per-roster odds (d.allPlayoffOdds) exist for these
// leagues — the one simulation, driven the way Scout drives it: lsLoadData for
// the inputs, the 24h localStorage cache reused, a re-sim only for what the
// cache didn't cover. Waits out a run already in flight (lsSimulateAllLeagues
// no-ops during one, so awaiting it directly would read as a failure). Returns
// '' on success, else a message. Used by Mass Offers and Player Finder.
async function lsEnsureOddsFor(lgIds) {
  const missing = () => lgIds.filter(id => !LS.leagueData[id]?.allPlayoffOdds).length;
  if (!LS.loaded) { await lsLoadData(); LS.loaded = true; }
  lsRestoreOddsCache();
  if (!missing()) return '';
  while (LS.oddsLoading) await new Promise(r => setTimeout(r, 500));
  lsRestoreOddsCache();
  if (missing()) { LS._oddsUseCache = true; await lsSimulateAllLeagues(); }
  return missing() ? (LS.oddsError || 'Playoff odds couldn’t be calculated for every league') : '';
}

async function lsSimulateAllLeagues() {
  if (LS.oddsLoading) return;
  LS.oddsLoading = true;
  LS.oddsError   = null;
  lsDrawTable();

  try {
    await loadPlayers();
    await lsFetchBrackets();   // final odds read who's really in
    const nflSeason      = S.nflState?.season || String(new Date().getFullYear());

    // Collect unique future weeks across all leagues. Each league simulates from
    // its own banked weeks (what its records already include), not the calendar.
    const leagueInfos = [];
    for (const lg of S.leagues) {
      const d      = LS.leagueData[lg.league_id];
      const detail = S.leagueDetails[lg.league_id];
      if (!d || (lg.source !== 'espn' && !detail)) continue;
      const regularSeasonWeeks = lsRegularSeasonWeeks(lg, d, detail);
      const futureWeeks        = [];
      for (let w = (d.banked ?? 0) + 1; w <= regularSeasonWeeks; w++) futureWeeks.push(w);
      const ppWeeks = lsPlayoffWeeks(lg, d, detail);
      leagueInfos.push({ lg, lgId: lg.league_id, isEspn: lg.source === 'espn', d, detail, regularSeasonWeeks, futureWeeks, ppWeeks });
    }

    const allFutureWeeks = [...new Set(leagueInfos.flatMap(li => li.futureWeeks))].sort((a, b) => a - b);
    // Playoff Power's weeks ride along; a failed fetch for one of those only
    // costs the power column, never the odds.
    const ppOnlyWeeks = [...new Set(leagueInfos.flatMap(li => li.ppWeeks))].filter(w => !allFutureWeeks.includes(w));

    // Fetch projections for each unique future week (shared across all leagues)
    let projectionsByWeek = {};
    if (allFutureWeeks.length > 0) {
      const projResults = await Promise.all(
        allFutureWeeks.map(w =>
          fetch(`/api/sleeper/projections/nfl/regular/${nflSeason}/${w}`)
            .then(r => { if (!r.ok) throw new Error(`projections week ${w} failed`); return r.json(); })
        )
      );
      allFutureWeeks.forEach((w, i) => { projectionsByWeek[w] = projResults[i] || {}; });

      // Validate projection data is non-empty
      const sampleProj = projResults.find(p => p && Object.keys(p).length > 0);
      if (!sampleProj) throw new Error('No projection data available — try again once the season begins');
    }
    const ppResults = await Promise.all(ppOnlyWeeks.map(w =>
      fetch(`/api/sleeper/projections/nfl/regular/${nflSeason}/${w}`).then(r => r.ok ? r.json() : {}).catch(() => ({}))));
    ppOnlyWeeks.forEach((w, i) => { projectionsByWeek[w] = ppResults[i] || {}; });

    // Per league: fetch future matchup schedules and run simulation
    await Promise.allSettled(leagueInfos.map(async ({ lg, lgId, isEspn, d, detail, regularSeasonWeeks, futureWeeks, ppWeeks }) => {
      let power;
      try {
        const scoringSettings = isEspn
          ? crParseEspnScoring(d._espn.settings).scoring
          : (detail.scoring_settings || {});
        const rosterPositions = isEspn
          ? espnRosterPositionsFromSlotCounts(d._espn.settings?.rosterSettings?.lineupSlotCounts)
          : (detail.roster_positions || []);

        // Recalculate always re-runs; the cache only saves work within one run
        // (e.g. the ESPN backfill re-running for just the late leagues). A
        // cache entry from before Playoff Power existed gets just the power added.
        const cached = LS._oddsUseCache ? lsReadOddsCache(lg, d, detail) : null;
        if (cached && cached.power !== undefined && !(cached.power && !cached.power.rows && ppWeeks.length)) { lsApplyOdds(d, cached); return; }
        power = lsPlayoffPower(d, ppWeeks, projectionsByWeek, scoringSettings, rosterPositions);
        if (cached) {
          lsApplyOdds(d, { ...cached, power });
          try { localStorage.setItem(lsOddsCacheKey(lg, d, detail), JSON.stringify({ ...cached, power })); } catch (_) {}
          return;
        }

        if (futureWeeks.length === 0) {
          // Season is over — standings are final
          lsApplyOdds(d, { ...lsFinalStandings(d), power });
          return;
        }

        // Fetch the future-weeks schedule structure (who plays whom). Sleeper
        // has one endpoint per week; ESPN returns the whole season in one call
        // (already fetched by lsLoadEspnLeague).
        let matchupsByWeek;
        if (isEspn) {
          matchupsByWeek = d._espn.schedule?.length
            ? crEspnScheduleToMatchupsByWeek(d._espn.schedule, futureWeeks)
            : await lsFetchEspnScheduleByWeek(d._espn.id, futureWeeks);
        } else {
          const matchupResults = await Promise.all(
            futureWeeks.map(w =>
              api('/league/' + lgId + '/matchups/' + w)
                .then(r => { if (!r) throw new Error(`matchups week ${w} unavailable`); return r; })
            )
          );
          matchupsByWeek = {};
          futureWeeks.forEach((w, i) => { matchupsByWeek[w] = matchupResults[i] || []; });
        }

        // Build teams list using roster standings already stored from lsLoadData
        const teams = Object.entries(d.rosterStats).map(([ridStr, stats]) => ({
          rosterId: Number(ridStr),
          wins:     stats.wins,
          fpts:     stats.fpts,
          maxPf:    stats.maxPf,
        }));

        // Build mu/sigma per roster per future week from projections
        const muMap = {}, sigmaMap = {};
        for (const [ridStr, playerIds] of Object.entries(d.rosterPlayers)) {
          const rid = Number(ridStr);
          muMap[rid] = {}; sigmaMap[rid] = {};
          for (const week of futureWeeks) {
            const { mu, sigma } = optimalLineupAndSigma(
              playerIds, projectionsByWeek[week] || {}, scoringSettings, rosterPositions, S.players
            );
            muMap[rid][week] = mu;
            sigmaMap[rid][week] = sigma;
          }
        }

        // Validate: if all mus are near zero, projections are empty for this league
        const avgMu = teams.reduce((s, t) =>
          s + futureWeeks.reduce((ws, w) => ws + (muMap[t.rosterId]?.[w] ?? 0), 0), 0
        ) / Math.max(1, teams.length * futureWeeks.length);
        if (avgMu < 20) throw new Error('Projection data empty for this league');

        // Mirrors analyzer.html's '[Analyzer odds] week accounting' log — the two
        // pages run the same sim, so when their numbers disagree for a league
        // these are the inputs to compare first.
        console.log('[playoff odds] week accounting', {
          lgId, name: lg.name, regularSeasonWeeks, median: d.median,
          bankedWeeks: d.banked, futureWeeks,
          playoffTeams: d.playoffTeams, numTeams: d.numTeams, teams: teams.length,
        });

        const res = { ...runSimulation(teams, matchupsByWeek, muMap, sigmaMap, futureWeeks, d.playoffTeams, { median: d.median }), power };
        lsApplyOdds(d, res);
        delete d.playoffOddsError;

        try {
          localStorage.setItem(lsOddsCacheKey(lg, d, detail), JSON.stringify({ ts: Date.now(), ...res }));
        } catch (_) {}
      } catch (e) {
        d.playoffOddsError = e.message;
        if (power !== undefined) lsApplyPower(d, power);   // the odds failed; the power is still good
        console.error(`[playoff odds] ${lgId}:`, e);
      }
    }));

  } catch (e) {
    LS.oddsError = e.message;
  }

  LS.oddsLoading   = false;
  LS.oddsLoaded    = true;
  LS._oddsUseCache = false;
  lsRecapSnapshot();
  // ESPN leagues that finished loading mid-run missed it — run again for them
  // (everything else comes straight back out of the cache just written).
  if (LS._oddsRerun) {
    LS._oddsRerun = false;
    LS._oddsUseCache = true;
    return lsSimulateAllLeagues();
  }
  lsDrawTable();
}

function lsPlayoffChancesLabel(standing, numTeams) {
  if (standing <= 2) return { label: 'Virtual Lock',          cls: 'ls-chance-vl'    };
  if (standing <= 4) return { label: 'Looking Good',          cls: 'ls-chance-lg'    };
  if (numTeams >= 13) {
    if (standing <= 10) return { label: 'Nervy',              cls: 'ls-chance-nervy' };
    return               { label: 'Better Luck Next Year',    cls: 'ls-chance-blny'  };
  }
  if (standing <= 8)  return { label: 'Nervy',               cls: 'ls-chance-nervy' };
  return               { label: 'Better Luck Next Year',     cls: 'ls-chance-blny'  };
}

// ── Projection-scored roster helper ───────────────────────────────────────────
// Builds the ctx the shared crScoreRoster() wants. Its only caller now is the
// guillotine Power Score — the Contender Rank column this was written for has
// been removed (playoff odds answer the same question without depending on ADP,
// which moves around too much to compare leagues with).

function lsProjScoreCtx(league) {
  const pd = LS.projData;
  return {
    mode:            'projections',
    players:         S.players,
    clayMap:         pd.clayMap,
    sleeperProjMap:  pd.sleeperProjMap,
    userProjMap:     pd.userProjMap,
    scoring:         league.scoring_settings || {},
    rosterPositions: league.roster_positions || [],
  };
}

async function lsLoadProjData() {
  const pd = LS.projData;
  if (pd.loaded || pd.loading) return;
  pd.loading = true;
  pd.clayMap = {}; pd.sleeperProjMap = {}; pd.userProjMap = {};

  await loadPlayers(); // ensure S.players and S._playersByName are ready

  const season = S.nflState?.season || new Date().getFullYear();
  const { clayMap, sleeperProjMap, userProjMap } = await crLoadProjectionData({
    apiBase: '/api', season, authed: !!S.auth, byName: S._playersByName,
  });
  pd.clayMap = clayMap;
  pd.sleeperProjMap = sleeperProjMap;
  pd.userProjMap = userProjMap;

  pd.loaded  = true;
  pd.loading = false;
}

// ── Guillotine (elimination) league simulation ───────────────────────────────
// Sleeper league types: 0=redraft, 1=keeper, 2=dynasty. 3 is Sleeper's native
// elimination/guillotine format (settings.disable_elimination toggles the
// mechanic off, but type===3 is the reliable detector). Format: every week
// the lowest scorer is cut and their roster hits waivers; this repeats until
// GZ_FINAL_TEAMS remain entering week GZ_CUTOVER_WEEK, then the survivors'
// scores are summed over GZ_FINALE_WEEKS to crown a champion.
//
// There's no closed-form odds formula for sequential lowest-score elimination
// once teams have unequal/evolving strength, so this runs a Monte Carlo sim
// (same technique as bracket/survivor-pool calculators): draw a Gaussian score
// per team per remaining week, cut the lowest, repeat; tally outcomes over
// GZ_SIM_N trials.
//
// "Alive" (lsGzIsAlive) reads Sleeper's settings.eliminated: a cut team stays in
// /rosters with its roster emptied and that flag set to the week it was chopped.
function lsIsGuillotine(lgId) {
  return S.leagueDetails[lgId]?.settings?.type === 3;
}

const GZ_FINAL_TEAMS      = 4;    // teams remaining when the finale starts
const GZ_CUTOVER_WEEK     = 15;   // finale = weeks 15–17, 3-week cumulative score
const GZ_FINALE_WEEKS     = 3;
const GZ_SIM_N            = 5000;
const GZ_DEFAULT_SIGMA_CV = 0.30; // weekly score stdev as a fraction of mean, until real weeks narrow it
const GZ_FAAB_COEF        = 0.20; // how strongly relative FAAB reserve nudges projected mean — kept small & bounded

// Sleeper stamps a cut team's roster with settings.eliminated (the week it was
// chopped) and empties it — confirmed on live leagues, Nov 2026. The flag is the
// real answer; an empty roster stays as the fallback.
function lsGzIsAlive(roster) {
  if (roster?.settings?.eliminated) return false;
  return !!(roster?.players && roster.players.length > 0);
}

// Fetches rosters/users/matchup history for a guillotine league and derives,
// per team: alive/weeks-survived, power score (crScoreRoster forced
// to projections mode, so it's on the same real-point scale as actual fpts),
// and FAAB reserve. Does not run the simulation — see lsGzCalculate().
async function lsGzComputeLeague(lgId) {
  const detail = S.leagueDetails[lgId];
  if (!detail) throw new Error('League details not loaded');
  const currentWeek  = S.nflState?.week || 1;
  const weeksElapsed = Math.max(0, currentWeek - 1);

  const [rosters, users] = await Promise.all([
    api('/league/' + lgId + '/rosters'),
    api('/league/' + lgId + '/users'),
  ]);
  if (!rosters?.length) throw new Error('No rosters returned');
  const uMap = Object.fromEntries((users || []).map(u =>
    [u.user_id, shOwnerLabel(...shSleeperUserNames(u))]));

  // Walk past weeks' matchups for each roster's realized scores, used both to
  // infer weeks-survived and to blend actual performance into the projection.
  // Treat a 0-point week as "not active" (already cut) rather than a real
  // scored week — unconfirmed until a real elimination has happened, see note above.
  const scoresByRoster = {};
  for (const r of rosters) scoresByRoster[r.roster_id] = [];
  const weekResults = await Promise.allSettled(
    Array.from({ length: weeksElapsed }, (_, i) => api('/league/' + lgId + '/matchups/' + (i + 1)))
  );
  for (const res of weekResults) {
    if (res.status !== 'fulfilled' || !Array.isArray(res.value)) continue;
    for (const m of res.value) {
      if (!(m.points > 0)) continue;
      (scoresByRoster[m.roster_id] = scoresByRoster[m.roster_id] || []).push(m.points);
    }
  }

  // Sleeper projections only for guillotine Power Score (per-request) — zeroing
  // out clayMap/userProjMap makes crPlayerPpg() fall through to sleeperProjMap
  // alone without touching the shared crScoreRoster formula.
  const ctx = { ...lsProjScoreCtx(detail), clayMap: {}, userProjMap: {} };
  const totalBudget = detail.settings?.waiver_budget || 0;

  const aliveRosters = rosters.filter(lsGzIsAlive);
  const remainingFaab = r => Math.max(0, totalBudget - (r.settings?.waiver_budget_used || 0));
  const avgRemainingFaab = aliveRosters.length
    ? aliveRosters.reduce((s, r) => s + remainingFaab(r), 0) / aliveRosters.length
    : 0;

  return rosters.map(r => {
    const alive         = lsGzIsAlive(r);
    const weeksSurvived = (scoresByRoster[r.roster_id] || []).length;
    const powerScore     = crScoreRoster(r.players || [], ctx); // per-game, real scoring points
    const actualFpts      = (r.settings?.fpts || 0) + (r.settings?.fpts_decimal || 0) / 100;
    const actualPpg        = weeksSurvived > 0 ? actualFpts / weeksSurvived : 0;
    const blendW           = Math.min(weeksSurvived / 6, 1); // shift toward realized average as the season goes
    const mu                = alive ? (powerScore * (1 - blendW) + actualPpg * blendW) : 0;
    const sigma              = Math.max(6, mu * GZ_DEFAULT_SIGMA_CV);

    const faabRemaining = remainingFaab(r);
    const faabPct        = totalBudget > 0 ? faabRemaining / totalBudget : null;
    const faabEdge         = totalBudget > 0 && alive
      ? Math.max(-0.15, Math.min(0.15, (faabRemaining - avgRemainingFaab) / totalBudget))
      : 0;

    return {
      rosterId: r.roster_id,
      teamName: uMap[r.owner_id] || ('Team ' + r.roster_id),
      alive, weeksSurvived,
      powerScore, faabRemaining, faabPct,
      mu: mu * (1 + GZ_FAAB_COEF * faabEdge),
      sigma,
    };
  });
}

// Draws a Gaussian score per alive team each remaining elimination week, cuts
// the lowest, repeats until GZ_FINAL_TEAMS remain (or scheduled elimination
// weeks run out); then sums GZ_FINALE_WEEKS more drawn scores among whoever's
// left and ranks by total. Returns {rosterId: {surviveWeekPct, advanceFinalPct, championPct}}.
function lsRunGuillotineSimulation(rows, weeksRemaining, N = GZ_SIM_N) {
  const alive = rows.filter(r => r.alive);
  const surviveWeek = {}, advanceFinal = {}, champion = {};
  for (const r of alive) { surviveWeek[r.rosterId] = 0; advanceFinal[r.rosterId] = 0; champion[r.rosterId] = 0; }
  if (!alive.length) return {};

  for (let sim = 0; sim < N; sim++) {
    let pool = alive.map(r => ({ rosterId: r.rosterId, mu: r.mu, sigma: r.sigma }));
    let firstWeekDone = false;

    for (let w = 0; w < weeksRemaining && pool.length > GZ_FINAL_TEAMS; w++) {
      const scored = pool.map(t => ({ t, s: gaussianRandom(t.mu, t.sigma) }))
        .sort((a, b) => a.s - b.s); // ascending: lowest score first
      const cutId = scored[0].t.rosterId;
      if (!firstWeekDone) {
        for (const { t } of scored) if (t.rosterId !== cutId) surviveWeek[t.rosterId]++;
        firstWeekDone = true;
      }
      pool = pool.filter(t => t.rosterId !== cutId);
    }
    if (!firstWeekDone) for (const t of pool) surviveWeek[t.rosterId]++; // already at/under final-4, no cuts left to make

    for (const t of pool) advanceFinal[t.rosterId]++;

    const totals = {};
    for (const t of pool) {
      let sum = 0;
      for (let f = 0; f < GZ_FINALE_WEEKS; f++) sum += gaussianRandom(t.mu, t.sigma);
      totals[t.rosterId] = sum;
    }
    let bestId = null, bestVal = -Infinity;
    for (const [rid, v] of Object.entries(totals)) if (v > bestVal) { bestVal = v; bestId = Number(rid); }
    if (bestId != null) champion[bestId]++;
  }

  const out = {};
  for (const r of alive) {
    out[r.rosterId] = {
      surviveWeekPct:  surviveWeek[r.rosterId]  / N,
      advanceFinalPct: advanceFinal[r.rosterId] / N,
      championPct:     champion[r.rosterId]     / N,
    };
  }
  return out;
}

async function lsGzCalculate(lgId) {
  const gz = LS.gz[lgId] || (LS.gz[lgId] = {});
  if (gz.loading) return;
  gz.loading = true;
  gz.error = null;
  lsDrawTable();
  try {
    await lsLoadProjData(); // ensures clay/sleeper/user projection maps are cached
    const currentWeek     = S.nflState?.week || 1;
    const weeksRemaining   = Math.max(0, GZ_CUTOVER_WEEK - currentWeek);
    const rows             = await lsGzComputeLeague(lgId);
    const odds             = lsRunGuillotineSimulation(rows, weeksRemaining);
    for (const r of rows) Object.assign(r, odds[r.rosterId] || {});
    gz.rows           = rows.sort((a, b) => (b.championPct ?? -1) - (a.championPct ?? -1) || (b.mu - a.mu));
    gz.computedAtWeek = currentWeek;
    gz.loaded         = true;
  } catch (e) {
    gz.error = e.message;
  }
  gz.loading = false;
  lsDrawTable();
}

function lsGzSection() {
  const gzLeagues = S.leagues.filter(lg => lsIsGuillotine(lg.league_id));
  if (!gzLeagues.length) return '';

  const pct = v => v == null ? '—' : Math.round(v * 100) + '%';
  const hue = v => v == null ? 0 : Math.round(v * 120); // 0=red, 120=green

  const cards = gzLeagues.map(lg => {
    const gz = LS.gz[lg.league_id] || {};
    let body;
    if (gz.loading) {
      body = loading('Simulating eliminations…');
    } else if (gz.error) {
      body = `<div style="color:var(--c-red);font-size:0.85rem;margin-bottom:8px;">${esc(gz.error)}</div>
        <button class="ghost-btn" onclick="lsGzCalculate('${lg.league_id}')">Retry</button>`;
    } else if (!gz.loaded) {
      body = `<button class="setup-btn" onclick="lsGzCalculate('${lg.league_id}')">Calculate Elimination Odds</button>`;
    } else {
      const trs = (gz.rows || []).map(r => {
        if (!r.alive) {
          return `<tr style="opacity:0.5;">
            <td>${esc(r.teamName)}</td>
            <td colspan="5"><span class="badge badge-red">Eliminated${r.weeksSurvived ? ' — Week ' + r.weeksSurvived : ''}</span></td>
          </tr>`;
        }
        return `<tr>
          <td>${esc(r.teamName)}</td>
          <td>${r.powerScore.toFixed(1)}</td>
          <td>${r.faabPct != null ? Math.round(r.faabPct * 100) + '%' : '—'}<span style="font-size:0.7rem;color:var(--brown-light);"> ($${r.faabRemaining})</span></td>
          <td><span style="color:hsl(${hue(r.surviveWeekPct)},70%,38%)">${pct(r.surviveWeekPct)}</span></td>
          <td><span style="color:hsl(${hue(r.advanceFinalPct)},70%,38%)">${pct(r.advanceFinalPct)}</span></td>
          <td><span style="color:hsl(${hue(r.championPct)},70%,38%)">${pct(r.championPct)}</span></td>
        </tr>`;
      }).join('');
      body = `
        <div style="overflow-x:auto;">
        <table class="ls-table">
          <thead><tr>
            <th>Team</th><th>Power Score</th><th>FAAB Left</th>
            <th>Survive This Week</th><th>Advance to Final 4</th><th>Championship</th>
          </tr></thead>
          <tbody>${trs}</tbody>
        </table>
        </div>
        <button class="ghost-btn" style="margin-top:8px;" onclick="lsGzCalculate('${lg.league_id}')">↺ Recalculate</button>`;
    }
    return `
      <div style="margin-top:20px;">
        <div class="section-head"><h2>${esc(lg.name || 'Unnamed')} <span style="font-family:var(--font-body),serif;font-size:0.7rem;font-weight:400;text-transform:none;letter-spacing:0;color:var(--brown-light);">— Guillotine</span></h2><div class="section-head-line"></div></div>
        ${body}
      </div>`;
  }).join('');

  return `
    <div class="section-head" style="margin-top:36px;"><h2>Guillotine Leagues</h2><div class="section-head-line"></div></div>
    <p style="font-size:0.82rem;color:var(--brown-light);max-width:640px;margin:0 0 4px;">
      Lowest scorer is cut each week until ${GZ_FINAL_TEAMS} teams remain entering Week ${GZ_CUTOVER_WEEK};
      the final ${GZ_FINALE_WEEKS} weeks are decided by cumulative score. Odds are Monte Carlo estimates, not guarantees.
    </p>
    ${cards}
  `;
}


// Higher key = better team. sortDir 1 (a column's first click) = best first,
// or A-Z for the name column. Rows with no value sink to the bottom either way.
const LS_SORT_KEYS = {
  standing:  r => r.hasData ? -r.standing : null,
  record:    r => r.hasData && (r.wins + r.losses) ? r.wins / (r.wins + r.losses) + r.wins * 1e-4 : null,
  allplay:   r => r.apWins != null && (r.apWins + r.apLosses) ? r.apWins / (r.apWins + r.apLosses) : null,
  // No odds yet → below every league that has them, in standing order
  chances:   r => r.playoffOdds != null ? r.playoffOdds : (r.hasData ? -1 - r.standing / 1000 : null),
  // Teams out of the hunt (no rank) sit below every live one, by score
  power:     r => r.ppScore != null ? r.ppScore - (r.ppRank ? 0 : 1000) : null,
  // Earliest pick first
  projpick:  r => r.projPick ? -r.projPick.pick : null,
  // Soonest still to come first, then passed, then no deadline, then trades off
  deadline:  r => {
    const t = r.deadline;
    if (!t) return null;
    if (t.kind === 'off')  return -4000;
    if (t.kind === 'none') return -3000;
    return -(t.week ?? 50) - (t.passed ? 1000 : 0);
  },
};

// NFL week a date falls in (weeks turn over on Tuesday), or null outside the season.
function lsNflWeekOf(date) {
  const m = String(S.nflState?.season_start_date || '').match(/^(\d{4})-(\d\d)-(\d\d)/);
  if (!m) return null;
  const start = new Date(Date.UTC(+m[1], m[2] - 1, +m[3]));
  const tuesday = start.getTime() - ((start.getUTCDay() + 5) % 7) * 864e5;
  const week = Math.floor((Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) - tuesday) / (7 * 864e5)) + 1;
  return week >= 1 && week <= 18 ? week : null;
}

// A league's trade deadline: {kind: 'on'|'none'|'off', week, date, passed, now}.
// Sleeper stores a week (99 = none); ESPN, MFL and Yahoo store a date.
// null = the platform didn't tell us, which is not the same as having none.
function lsTradeDeadline(lg, d, now = new Date()) {
  const src = lg.source || 'sleeper';
  const det = S.leagueDetails[lg.league_id] || lg;
  const st = S.nflState || {};
  let date = null;
  if (src === 'sleeper') {
    const set = det.settings || {};
    if (set.disable_trades) return { kind: 'off' };
    const week = Number(set.trade_deadline);
    if (set.trade_deadline == null || !Number.isFinite(week)) return null;
    if (week >= 99) return { kind: 'none' };
    // Next season's league, already renewed while this season plays, hasn't reached its deadline.
    const ahead = det.season && st.season && Number(det.season) > Number(st.season);
    const cur = ahead ? 0 : st.season_type === 'regular' ? Number(st.leg ?? st.week) || 0 : st.season_type === 'post' ? 99 : 0;
    return { kind: 'on', week, date: null, passed: det.status === 'complete' || cur > week, now: cur === week };
  }
  if (src === 'espn') {
    const ts = d?._espn?.settings?.tradeSettings;
    if (!ts) return null;
    if (!ts.deadlineDate) return { kind: 'none' };
    date = new Date(Number(ts.deadlineDate));
  } else if (src === 'mfl') {
    const ms = det._mfl?.trade_deadline_at;      // ms; 0 = none on the league calendar
    if (ms == null) return null;
    if (!ms) return { kind: 'none' };
    date = new Date(ms);
  } else if (src === 'yahoo') {
    const m = String(det._yahoo?.trade_end_date || '').match(/^(\d{4})-(\d\d)-(\d\d)/);
    if (!m) return null;
    date = new Date(+m[1], m[2] - 1, +m[3], 23, 59, 59);   // a day with no time: good through that day
  }
  if (!date || isNaN(date)) return null;
  const week = lsNflWeekOf(date), passed = now > date;
  return { kind: 'on', week, date, passed, now: !passed && date - now < 7 * 864e5 };
}

// No more trades this season: the deadline has passed, or the league has trades off.
// Every Find a Trade view leaves these leagues out. An unreadable deadline stays in.
function lsTradesClosed(lg, d, now) {
  const t = lsTradeDeadline(lg, d, now);
  return !!t && (t.kind === 'off' || !!t.passed);
}
// "3 leagues left out (trade deadline passed)" — '' for none.
function lsClosedNote(n) {
  return n ? `${n} league${n === 1 ? '' : 's'} left out (trade deadline passed or trades off)` : '';
}

function lsDeadlineCell(t) {
  const dim = s => `<td><span style="color:var(--brown-light);">${s}</span></td>`;
  if (!t) return '<td title="This league\'s trade deadline couldn\'t be read"><span style="color:var(--brown-light);">—</span></td>';
  if (t.kind === 'off')  return dim('Trades off');
  if (t.kind === 'none') return dim('None');
  const day = t.date ? t.date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : '';
  const main = t.week ? `Week ${t.week}` : day;
  const sub = [t.week ? day : '', t.passed ? 'passed' : t.now ? (t.date ? 'within 7 days' : 'this week') : ''].filter(Boolean).join(' · ');
  const tip = t.date ? ` title="${esc(t.date.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }))}"` : '';
  const style = t.passed ? 'opacity:0.55;' : '';
  return `<td${tip} style="white-space:nowrap;${style}"><span class="ls-odds-pct"${t.now && !t.passed ? ' style="color:var(--c-amber)"' : ''}>${main}</span>${sub ? `<span class="ls-bye-pct">${sub}</span>` : ''}</td>`;
}

// Every regular-season week is in the records. Leagues with no playoffs never are.
function lsRegularSeasonOver(lg, d) {
  if (POINTS_ONLY_LEAGUES.has(lg.league_id) || LS_BIG_POOL_LEAGUES.has(lg.league_id)) return false;
  const weeks = lsRegularSeasonWeeks(lg, d, S.leagueDetails[lg.league_id]);
  return weeks > 0 && d.banked >= weeks;
}

// Dynasty: where my team would pick in the rookie draft if it missed the playoffs —
// non-playoff teams pick in inverse Max PF order, so it's my Max PF rank counted
// from the bottom (lowest Max PF = 1.01). Ranked among every team in the league.
// null when the league isn't dynasty or nobody has Max PF yet (preseason: all 0).
// Once the regular season is over the field is known, so playoff teams drop out of
// the order (`final`) and a team that made the playoffs has no pick to show.
function lsProjPick(lg, d) {
  const lgId = lg.league_id;
  if (!d || rsLeagueCategory(lgId) !== 'dynasty') return null;
  const st = d.rosterStats || {};
  const mine = st[d.myRosterId]?.maxPf;
  const all = Object.values(st).map(s => s.maxPf || 0);
  if (mine == null || !all.some(v => v > 0)) return null;
  if (lsRegularSeasonOver(lg, d)) {
    const est = estimatePickSlots({
      rosters: Object.entries(st).map(([rid, s]) => ({ roster_id: Number(rid), settings: { wins: s.wins, fpts: s.fpts, ppts: s.maxPf } })),
      bracket: LS.brackets?.[lgId]?.data || [], playoffTeams: d.playoffTeams,
    });
    if (est) {
      const pick = est.slots[d.myRosterId];
      return pick ? { pick, of: Object.keys(est.slots).length, maxPf: mine, final: true } : null;
    }
  }
  return { pick: 1 + all.filter(v => v < mine).length, of: all.length, maxPf: mine };
}

function lsSortRows(rows) {
  if (!LS.sortCol) return rows;   // already in S.leagues (Sleeper) order
  const key = LS_SORT_KEYS[LS.sortCol];
  return [...rows].sort((a, b) => {
    if (LS.sortCol === 'name') return a.name.localeCompare(b.name) * LS.sortDir;
    const ka = key(a), kb = key(b);
    if (ka == null || kb == null) return ((ka == null) - (kb == null)) || a.name.localeCompare(b.name);
    return ((kb - ka) * LS.sortDir) || a.name.localeCompare(b.name);
  });
}

function lsSetFilter(f) {
  LS.filter = f;
  lsDrawTable();
}

function lsOnSearch() {
  const inp = document.getElementById('ls-search');
  const pos = inp ? inp.selectionStart : null;
  LS.search = inp?.value || '';
  lsDrawTable();
  const inp2 = document.getElementById('ls-search');
  if (inp2) {
    inp2.focus();
    if (pos != null) inp2.setSelectionRange(pos, pos);
  }
}

function lsSort(col) {
  LS.sortDir = LS.sortCol === col ? LS.sortDir * -1 : 1;
  LS.sortCol = col;
  lsDrawTable();
}

// ── Weekly Recap ──────────────────────────────────────────────────────────────
// Record / all-play / margin are recomputed live from d.weekly for any week.
// The forward-looking half (playoff/bye/last-in-max-PF odds, clinched) can't be —
// rosters and schedules move on — so it's snapshotted per completed week into
// localStorage whenever odds exist while that week is the latest result, and a
// past week's card reads the snapshot back.

const RC_HEADLINES = [[0.75, 'Gold Rush'], [0.6, 'Striking Gold'], [0.5, 'Holding the Fort'], [0.4, 'Dust Storm'], [0, 'Rough Ride']];

function lsRecapKey() {
  const season = S.nflState?.season || String(new Date().getFullYear());
  return `ls_recap_v1_${S.userId}_${season}`;
}
function lsRecapStore() {
  try { return JSON.parse(localStorage.getItem(lsRecapKey()) || '{}') || {}; } catch (_) { return {}; }
}

// Regular season only — once playoffs start there's no "from here on out" left.
function lsRecapInSeason(lg) {
  const d = LS.leagueData[lg.league_id];
  if (!d || !d.banked || lsIsGuillotine(lg.league_id)) return false;
  return d.banked <= lsRegularSeasonWeeks(lg, d, S.leagueDetails[lg.league_id]);
}

function lsRecapSnapshot() {
  if (!S.userId) return;
  const store = lsRecapStore();
  let dirty = false;
  for (const lg of S.leagues) {
    if (!lsRecapInSeason(lg)) continue;
    const d    = LS.leagueData[lg.league_id];
    const wk   = store[d.banked] || (store[d.banked] = {});
    const prev = wk[lg.league_id] || {};
    const snap = {
      clinched:    lsClinched(d, lsRegularSeasonWeeks(lg, d, S.leagueDetails[lg.league_id])),
      clinchedBye: lsClinchedBye(d, lsRegularSeasonWeeks(lg, d, S.leagueDetails[lg.league_id])),
      hasBye:      bracketByeSlots(d.playoffTeams) > 0,
      po:   d.playoffOdds ?? prev.po   ?? null,
      bye:  d.byeOdds     ?? prev.bye  ?? null,
      // ESPN leagues are redraft — no draft-pick stakes in finishing last, so they
      // stay out of the Max PF watch (explicit null also clears older snapshots).
      last: lg.source === 'espn' ? null : (d.lastPfOdds ?? prev.last ?? null),
    };
    if (JSON.stringify(prev) !== JSON.stringify(snap)) { wk[lg.league_id] = snap; dirty = true; }
  }
  if (dirty) { try { localStorage.setItem(lsRecapKey(), JSON.stringify(store)); } catch (_) {} }
}

// The outlook to show for week W: that week's snapshot, and for a league whose
// regular season had already ended, its last one (it doesn't change after that).
function lsRecapSnaps(leagues, W) {
  const store = lsRecapStore(), out = { ...(store[W] || {}) };
  for (const lg of leagues) {
    const id = lg.league_id, last = lsRegularSeasonWeeks(lg, LS.leagueData[id], S.leagueDetails[id]);
    if (!out[id] && last < W && store[last]?.[id]) out[id] = store[last][id];
  }
  return Object.keys(out).length ? out : null;
}

function lsRecapNeedsOdds() {
  return S.leagues.some(lg => {
    if (!lsRecapInSeason(lg)) return false;
    const d = LS.leagueData[lg.league_id];
    return d.playoffOdds == null && !d.playoffOddsError;
  });
}

// Contender / rebuilder for filtering — straight from Root For Me (Sleeper and
// ESPN alike); an untagged league is neither. Guillotine leagues are excluded by callers.
function lsLeagueRole(lgId) {
  const pref = RS.prefs[lgId];
  if (pref?.contender === true)  return 'contender';
  if (pref && pref.contender === false) return 'rebuilder';
  return null;
}

function lsRecapMatches(lg) {
  const R = LS.recap, id = lg.league_id;
  if (R.fmt !== 'all' && rsLeagueCategory(id) !== R.fmt) return false;
  if (R.role !== 'all' && lsLeagueRole(id) !== R.role) return false;
  const type = S.leagueDetails[id]?.settings?.best_ball === 1 ? 'bestball' : 'lineup';
  if (R.lineup !== 'all' && type !== R.lineup) return false;
  return true;
}

function lsRecapSet(key, val) {
  LS.recap[key] = val;
  lsDrawTable();
}

// cumulative: every scored week ≤ `week`; otherwise just `week`.
function lsRecapTally(leagues, week, cumulative, snaps) {
  const t = { n: 0, poGames: 0, w: 0, l: 0, t: 0, apW: 0, apL: 0, apT: 0, marg: [],
              po: [0, 0], bye: [0, 0], clinched: [0, 0], clinchedBye: null, last: [0, 0] };
  for (const lg of leagues) {
    const weekly = LS.leagueData[lg.league_id]?.weekly || {};
    const games  = cumulative
      ? Object.entries(weekly).filter(([w]) => Number(w) <= week).map(([, g]) => g)
      : (weekly[week] ? [weekly[week]] : []);
    if (!games.length) continue;
    t.n++;
    for (const g of games) {
      if (g.po) t.poGames++;
      t.w += g.w; t.l += g.l; t.t += g.t;
      t.apW += g.apW; t.apL += g.apL; t.apT += g.apT;
      if (g.opp != null) t.marg.push(g.pts - g.opp);
    }
    const s = snaps?.[lg.league_id];
    if (!s) continue;
    t.clinched[1]++; if (s.clinched) t.clinched[0]++;
    // Snapshots saved before bye clinches were tracked carry no field: null = unknown.
    if (s.clinchedBye != null) t.clinchedBye = (t.clinchedBye || 0) + (s.clinchedBye ? 1 : 0);
    if (s.po != null)                { t.po[1]++;   if (s.po   > 0.5) t.po[0]++;   }
    if (s.hasBye && s.bye != null)   { t.bye[1]++;  if (s.bye  > 0.3) t.bye[0]++;  }
    if (s.last != null)              { t.last[1]++; if (s.last > 0.3) t.last[0]++; }
  }
  return t;
}

// ONE card: the headline once, the week and the season side by side, then the
// outlook in a single row underneath. The outlook used to sit in both halves,
// but it's the same snapshot either way (`snaps[W]`), so it is read off `cum`.
function lsRecapCard(wk, cum, { W, scope, oddsNote, titleHtml = '' }) {
  const kicker = `Week ${W} Dispatch · Season Ledger`;
  if (!cum.n) {
    return `<div class="rc-card">
      <div class="rc-kicker">${kicker}</div>
      <div class="rc-headline">Quiet Out West</div>
      <div class="rc-scope">${scope}</div>
      <div class="rc-foot">No league in this scope has a scored game yet.</div>
    </div>`;
  }
  const fmt3 = p => p >= 1 ? '1.000' : p.toFixed(3).replace(/^0/, '');
  const rec  = (w, l, tt) => `${w}–${l}${tt ? '–' + tt : ''}`;
  const bar  = (w, l, tt) => {
    const n = (w + l + tt) || 1;
    return `<div class="rc-bar"><span class="w" style="width:${w / n * 100}%"></span><span class="t" style="width:${tt / n * 100}%"></span><span class="l" style="width:${l / n * 100}%"></span></div>`;
  };
  const avg    = arr => arr.length ? arr.reduce((s, v) => s + v, 0) / arr.length : null;
  const signed = v => (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(1);
  const winPct = t => { const g = t.w + t.l + t.t; return g ? (t.w + t.t / 2) / g : 0; };

  const half = (t, label, noAllPlay) => {
    if (!t.n) return `<div class="rc-half">
      <div class="rc-half-head">${label}</div>
      <div class="rc-sub">No league in this scope has a scored game this week.</div>
    </div>`;
    const pct   = winPct(t);
    const apN   = t.apW + t.apL + t.apT;
    const apPct = apN ? (t.apW + t.apT / 2) / apN : 0;
    const mAll  = avg(t.marg);
    const mWin  = avg(t.marg.filter(v => v > 0));
    const mLoss = avg(t.marg.filter(v => v < 0));
    return `<div class="rc-half">
      <div class="rc-half-head">${label} · <span class="${pct >= 0.5 ? 'rc-pos' : 'rc-neg'}">${fmt3(pct)}</span></div>
      <div class="rc-row">
        <div>
          <div class="rc-stat-lbl">Record</div>
          <div class="rc-big">${rec(t.w, t.l, t.t)}</div>
          ${bar(t.w, t.l, t.t)}
        </div>
        ${noAllPlay ? '' : `<div>
          <div class="rc-stat-lbl">All-Play</div>
          <div class="rc-mid">${rec(t.apW, t.apL, t.apT)}</div>
          ${bar(t.apW, t.apL, t.apT)}
          <div class="rc-sub">${fmt3(apPct)}</div>
        </div>`}
        <div>
          <div class="rc-stat-lbl">Avg Margin</div>
          <div class="rc-mid ${mAll > 0 ? 'rc-pos' : mAll < 0 ? 'rc-neg' : ''}">${mAll == null ? '—' : signed(mAll)}</div>
          <div class="rc-sub">${mWin != null ? `W by ${mWin.toFixed(1)}` : ''}${mWin != null && mLoss != null ? ' · ' : ''}${mLoss != null ? `L by ${Math.abs(mLoss).toFixed(1)}` : ''}</div>
        </div>
      </div>
    </div>`;
  };

  const meter = (label, [hit, of], sub, bad) => {
    if (!of) return `<div><div class="rc-stat-lbl">${label}</div><div class="rc-mid">—</div><div class="rc-sub">${sub}</div></div>`;
    const p = Math.round(hit / of * 100);
    return `<div>
      <div class="rc-stat-lbl">${label}</div>
      <div class="rc-mid">${p}% <span class="rc-sub">${hit} of ${of}</span></div>
      <div class="rc-bar"><span class="fill${bad ? ' bad' : ''}" style="width:${p}%"></span></div>
      <div class="rc-sub">${sub}</div>
    </div>`;
  };

  // The headline is the week's story; a week with nothing scored falls back to the season's.
  const head = RC_HEADLINES.find(([min]) => winPct(wk.n ? wk : cum) >= min)[1];
  return `<div class="rc-card">
    <div class="rc-kicker">${kicker}</div>
    <div class="rc-headline">${head}</div>
    <div class="rc-scope">${scope} — ${cum.n} league${cum.n === 1 ? '' : 's'}</div>

    <div class="rc-halves">
      ${half(wk, 'The Week', wk.poGames > 0)}
      ${half(cum, 'Season to Date')}
    </div>

    <div class="rc-rule">From Here On Out</div>
    <div class="rc-row4">
      ${meter('Playoff Odds &gt; 50%', cum.po, 'of leagues simulated')}
      ${meter('Bye Odds &gt; 30%', cum.bye, 'of leagues with byes')}
      <div>
        <div class="rc-stat-lbl">Clinched</div>
        <div class="rc-mid">${cum.clinched[1] ? cum.clinched[0] : '—'} <span class="rc-sub">playoff spot${cum.clinched[0] === 1 ? '' : 's'}</span></div>
        <div class="rc-mid">${cum.clinchedBye ?? '—'} <span class="rc-sub">bye${cum.clinchedBye === 1 ? '' : 's'}</span></div>
      </div>
      ${meter('Last in Max PF &gt; 30%', cum.last, 'the rebuilder watch', true)}
    </div>
    ${oddsNote ? `<div class="rc-foot">${oddsNote}</div>` : ''}
    ${titleHtml}
  </div>`;
}


// ── Expected championships (Weekly Recap → Title Chase) ─────────────────────
// Once a league's bracket is live, my title odds come from walking its
// winners_bracket (bracketPlaceOdds, league-engine.js). Three ways to price a game:
//   coin   — every game a coin flip
//   active — projections for the round being played, coin flips after it
//   proj   — projections for every round (a team's playoff-week lineup)
// A projection is each roster's optimal lineup for the round's week(s) (the rows
// Playoff Power already builds, `d.pp.rows`), as a normal margin. It ignores points
// already scored this week. Sleeper, MFL and Yahoo publish a bracket; ESPN's is
// built from its schedule (espnWinnersBracket). Points-only / big-pool leagues
// have none.
const LS_TITLE_MODES = [['coin', '50/50 every game'], ['active', 'Projections now, then 50/50'], ['proj', 'Projections throughout']];
const LS_BRACKET_TTL = 3 * 60 * 1000;

function lsTitleMode() {
  if (LS.titleMode) return LS.titleMode;
  let m = null; try { m = localStorage.getItem('ls_title_mode'); } catch (_) {}
  return (LS.titleMode = LS_TITLE_MODES.some(x => x[0] === m) ? m : 'active');
}
function lsSetTitleMode(m) {
  LS.titleMode = m;
  try { localStorage.setItem('ls_title_mode', m); } catch (_) {}
  lsDrawTable();
}

// Has this league's bracket started? (Sleeper's `leg` flips ahead of display_week.)
// The NFL week being played, by the later of Sleeper's two answers. Its post-season
// counts weeks from 1 again, by which time every fantasy week is over.
function lsNowWeek() {
  const st = S.nflState || {};
  return st.season_type === 'post' ? 19 : Math.max(Number(st.leg) || 0, Number(st.week) || 0);
}
function lsPlayoffsOn(lg, d, detail) {
  if (!d || !detail) return false;
  if (lg.source === 'espn') return lsNowWeek() > lsRegularSeasonWeeks(lg, d, detail);
  if (POINTS_ONLY_LEAGUES.has(lg.league_id) || LS_BIG_POOL_LEAGUES.has(lg.league_id)) return false;
  const start = detail.settings?.playoff_week_start;
  return !!start && ['regular', 'post'].includes(S.nflState?.season_type) && lsNowWeek() >= start;
}

// [[weeks of round 1], [weeks of round 2], …]. ESPN's are matchup periods, which is
// how its schedule and the regular-season weeks above are numbered.
function lsRoundWeeks(lg, d, detail) {
  const ss = lg.source === 'espn' ? (d._espn.settings?.scheduleSettings || {}) : null;
  return playoffRoundWeeks({ playoffTeams: d.playoffTeams,
    start: ss ? (ss.matchupPeriodCount ?? 14) + 1 : detail?.settings?.playoff_week_start,
    roundType: ss ? ((ss.playoffMatchupPeriodLength ?? 1) > 1 ? 2 : 0) : detail?.settings?.playoff_round_type ?? 0 });
}

// ── Playoff results for the Weekly Recap ────────────────────────────────────
// `banked` stops at the regular season, so finished playoff rounds are read here,
// once the bracket says I'm in it. Same rule as the Scoreboard (lmPlayoffGame): title
// and 3rd place games count; byes and consolation games don't. A two-week round is
// one game, posted to its second week. Scores stay in `d.poRows`; the results are
// rebuilt from them whenever the bracket changes.
async function lsReadPlayoffWeeks() {
  const now = lsNowWeek(), todo = [];
  let changed = false;
  for (const lg of S.leagues) {
    const d = LS.leagueData[lg.league_id], detail = S.leagueDetails[lg.league_id], b = LS.brackets?.[lg.league_id];
    if (!d || !b || !lsPlayoffsOn(lg, d, detail) || !bracketRosterIds(b.data).has(Number(d.myRosterId))) continue;
    const have = d.poRows ||= {};
    if (lg.source === 'espn') {
      const reg = lsRegularSeasonWeeks(lg, d, detail);
      lsRoundWeeks(lg, d, detail).forEach((ws, i) => {
        const wk = ws[ws.length - 1];
        const games = d._espn.schedule.filter(m => m.matchupPeriodId === reg + 1 + i && m.home);
        if (have[wk] || !games.length || games.some(m => m.away && (m.winner || 'UNDECIDED') === 'UNDECIDED')) return;
        have[wk] = games.flatMap(m => [m.home, m.away].filter(Boolean)
          .map(t => ({ rid: t.teamId, mid: m.away ? m.home.teamId : null, pts: t.totalPoints || 0 })));
        for (const w of ws) have[w] ||= [];   // the period's points are already the two weeks together
        changed = true;
      });
      continue;
    }
    if (d.poFail && Date.now() - d.poFail < LS_BRACKET_TTL) continue;
    d.poFail = null;
    for (const w of lsRoundWeeks(lg, d, detail).flat()) if (w < now && !have[w]) todo.push({ lg, d, w });
  }
  await mapLimit(todo, LS_FETCH_LIMIT, async ({ lg, d, w }) => {
    try {
      const rows = await apiRetry('/league/' + lg.league_id + '/matchups/' + w);
      if (!Array.isArray(rows)) throw new Error('no matchups');
      d.poRows[w] = rows.map(m => ({ rid: m.roster_id, mid: m.matchup_id ?? null, pts: m.points || 0 }));
    } catch (_) { d.poFail = Date.now(); }
    changed = true;
  });
  return changed;
}

function lsApplyPlayoffWeeks(lg, d) {
  const bracket = LS.brackets?.[lg.league_id]?.data;
  if (!d?.poRows || !bracket) return;
  const me = d.myRosterId;
  d.weekly = Object.fromEntries(Object.entries(d.weekly || {}).filter(([, g]) => !g.po));
  lsRoundWeeks(lg, d, S.leagueDetails[lg.league_id]).forEach((ws, i) => {
    if (!ws.every(w => d.poRows[w])) return;
    const pts = {}, mid = {};
    for (const w of ws) for (const r of d.poRows[w]) { pts[r.rid] = (pts[r.rid] || 0) + r.pts; mid[r.rid] = r.mid; }
    const rows = Object.keys(pts).map(rid => ({ rid: Number(rid), mid: mid[rid], pts: pts[rid] }));
    const opp = mid[me] != null && rows.find(r => r.rid !== Number(me) && r.mid === mid[me]);
    if (!opp || lmPlayoffGame(bracket, Number(me), opp.rid, { round: i + 1 }) === 'out') return;
    const g = lsWeekResult(rows, Number(me), false);
    if (!g) return;
    if (g.t) {   // the league broke the tie; its bracket says how
      const ids = [Number(me), opp.rid], dec = bracket.find(m => m.w != null && m.r === i + 1 && ids.includes(m.t1) && ids.includes(m.t2));
      if (dec) { g.t = 0; if (dec.w === ids[0]) g.w = 1; else g.l = 1; }
    }
    // All-play ends with the regular season.
    d.weekly[ws[ws.length - 1]] = { ...g, apW: 0, apL: 0, apT: 0, po: true };
  });
}

// For the table: reads what's missing, then redraws once.
async function lsLoadBrackets() {
  if (LS.bracketsLoading) return;
  if (await lsFetchBrackets()) { lsRecapSnapshot(); lsDrawTable(); }
}

// Reads every started league's bracket (kept 3 min) and puts it on the league's
// entry (`d.bracket`). A finished season's odds are re-read from it, so an edited
// bracket shows without a Recalculate. Returns whether anything changed; a
// call during a read waits for that one.
function lsFetchBrackets() {
  if (LS.bracketsLoading) return LS.bracketsLoading;
  const run = lsReadBrackets().then(async changed => {
    const scored = await lsReadPlayoffWeeks();
    for (const lg of S.leagues) {
      const d = LS.leagueData[lg.league_id], b = LS.brackets?.[lg.league_id]?.data;
      if (!d || !b) continue;
      if (scored || d.bracket !== b) lsApplyPlayoffWeeks(lg, d);
      if (d.bracket === b) continue;
      d.bracket = b; changed = true;
      if (d.allPlayoffOdds && lsRegularSeasonOver(lg, d)) lsApplyOdds(d, lsFinalStandings(d));
    }
    return changed || scored;
  }).finally(() => { LS.bracketsLoading = null; });
  return (LS.bracketsLoading = run);
}

async function lsReadBrackets() {
  const todo = S.leagues.filter(lg => !lsIsGuillotine(lg.league_id) && lsPlayoffsOn(lg, LS.leagueData[lg.league_id], S.leagueDetails[lg.league_id])
    && !(LS.brackets?.[lg.league_id] && Date.now() - LS.brackets[lg.league_id].at < LS_BRACKET_TTL));
  if (!todo.length) return false;
  LS.brackets = LS.brackets || {};
  await Promise.allSettled(todo.map(async lg => {
    let data = LS.brackets[lg.league_id]?.data || [];   // a failed re-read keeps the last good one
    if (lg.source === 'espn') {
      const d = LS.leagueData[lg.league_id], ss = d._espn.settings?.scheduleSettings || {};
      const b = espnWinnersBracket({ schedule: d._espn.schedule, regWeeks: ss.matchupPeriodCount ?? 14,
        playoffTeams: d.playoffTeams, seedOf: d._espn.seedOf, reseed: !!ss.playoffReseed });
      LS.brackets[lg.league_id] = { at: Date.now(), data: b?.bracket || [], seeds: b?.seeds };
      return;
    }
    try { const r = await api('/league/' + lg.league_id + '/winners_bracket'); if (Array.isArray(r)) data = r; } catch (_) {}
    LS.brackets[lg.league_id] = { at: Date.now(), data };
  }));
  return true;
}

// My title odds in one league → {p, second, third, alive, made (I'm in the bracket), round} or null (no bracket to read).
function lsTitleOddsFor(lg, mode) {
  const d = LS.leagueData[lg.league_id], detail = S.leagueDetails[lg.league_id];
  const bracket = LS.brackets?.[lg.league_id]?.data;
  if (!d || !bracket || bracketRosterIds(bracket).size < 2 || d.myRosterId == null) return null;
  const roundWeeks = lsRoundWeeks(lg, d, detail);
  const active = bracketActiveRound(bracket);
  const rate = (rid, round) => {
    const rows = d.pp?.rows, wk = d.pp?.weeks;
    const row = rows?.find(r => Number(r.rid) === Number(rid));
    if (!row || !wk || !roundWeeks[round - 1]) return null;
    let mu = 0, v = 0, n = 0;
    for (const w of roundWeeks[round - 1]) {
      const i = wk.indexOf(w);
      if (i >= 0 && row.weeks[i]) { mu += row.weeks[i].mu; v += row.weeks[i].sigma ** 2; n++; }
    }
    return n ? { mu, sigma: Math.sqrt(v) } : null;
  };
  const pWin = (a, b, round) => {
    if (mode === 'coin' || (mode === 'active' && round !== active)) return 0.5;
    const ra = rate(a, round), rb = rate(b, round);
    if (!ra || !rb) return 0.5;
    const sd = Math.sqrt(ra.sigma ** 2 + rb.sigma ** 2);
    return sd ? normCdf((ra.mu - rb.mu) / sd) : (ra.mu === rb.mu ? 0.5 : ra.mu > rb.mu ? 1 : 0);
  };
  // Seeds only matter when the bracket re-seeds. Sleeper's layout gives them;
  // elsewhere, record then points.
  const recordOrder = Object.entries(d.rosterStats || {})
    .sort(([, a], [, b]) => (b.wins || 0) - (a.wins || 0) || (b.fpts || 0) - (a.fpts || 0))
    .map(([rid]) => Number(rid));
  const byRecord = recordOrder.slice(0, d.playoffTeams);
  const seeds = LS.brackets[lg.league_id].seeds || ((!lg.source || lg.source === 'sleeper') && sleeperBracketSeeds(bracket)) || byRecord;
  const places = bracketPlaceOdds(bracket, pWin, seeds);
  if (!places) return null;
  const [p, second, third] = ['first', 'second', 'third'].map(k => places[k][d.myRosterId] || 0);
  const inIds = bracketRosterIds(bracket);
  const made = p > 0 || inIds.has(Number(d.myRosterId));
  return { p, second, third, alive: p > 0, made, round: active, seed: lsMySeed(lg, d, seeds, recordOrder, inIds, made) };
}

// My seed for the Title Chase seed chart. In the bracket: where the bracket puts
// me (ESPN: its own playoffSeed), else my record rank. Out of it: the bracket's
// size + my record rank among the teams that missed, so a red seed always sits
// below every green one in that league (a commissioner-moved points team
// included). null when it can't be told.
function lsMySeed(lg, d, seeds, recordOrder, inIds, made) {
  const me = Number(d.myRosterId);
  if (lg.source === 'espn') { const s = Number(d._espn?.seedOf?.[me]); if (s > 0) return s; }
  if (made) {
    const i = (seeds || []).map(Number).indexOf(me);
    if (i >= 0) return i + 1;
    const j = recordOrder.indexOf(me);
    return j >= 0 ? j + 1 : null;
  }
  const j = recordOrder.filter(rid => !inIds.has(rid)).indexOf(me);
  return j >= 0 ? inIds.size + j + 1 : null;
}

// Every league in scope lands in exactly one bucket, so the card's breakdown adds
// up: of (brackets I made — the denominator everywhere), missed, notStarted, noPlayoffs,
// unread.
// Today's seed in a league whose playoffs haven't started: ESPN's own
// playoffSeed (it knows the league's tiebreaks), else the standing (wins, then PF).
function lsCurrentSeed(lg, d) {
  if (lg.source === 'espn') { const s = Number(d._espn?.seedOf?.[d.myRosterId]); if (s > 0) return s; }
  return d.standing > 0 ? d.standing : null;
}

function lsTitleChase(leagues) {
  const mode = lsTitleMode();
  const out = { mode, total: 0, alive: 0, of: 0, seeds: [], missed: 0, notStarted: 0, noPlayoffs: 0, unread: 0, started: 0, loading: false, odds: {} };
  for (const lg of leagues) {
    const d = LS.leagueData[lg.league_id];
    const detail = S.leagueDetails[lg.league_id];
    if (!d) continue;
    if (!lsPlayoffsOn(lg, d, detail)) {
      if (lg.source !== 'espn' && (!detail?.settings?.playoff_week_start || POINTS_ONLY_LEAGUES.has(lg.league_id) || LS_BIG_POOL_LEAGUES.has(lg.league_id))) { out.noPlayoffs++; continue; }
      out.notStarted++;
      // Before the bracket: the seed I'd have today (green inside the playoff
      // spots, red outside). Nothing until a week is in the books.
      const seed = d.banked > 0 ? lsCurrentSeed(lg, d) : null;
      if (seed) out.seeds.push({ seed, kind: seed <= (d.playoffTeams || 0) ? 'alive' : 'out', name: lg.name || 'Unnamed', now: true });
      continue;
    }
    out.started++;
    if (!LS.brackets?.[lg.league_id]) { out.loading = true; continue; }
    const r = lsTitleOddsFor(lg, mode);
    if (!r) { out.unread++; continue; }
    out.odds[lg.league_id] = r;
    if (r.seed) out.seeds.push({ seed: r.seed, kind: !r.made ? 'out' : r.alive ? 'alive' : 'lost', name: lg.name || 'Unnamed' });
    if (!r.made) { out.missed++; continue; }
    out.of++; out.total += r.p;
    if (r.alive) out.alive++;
  }
  return out;
}

// ── Expected winnings (under Expected Titles) ───────────────────────────────
// This season's money: won so far + expected from the places still to be decided,
// priced with the prizes entered in the ROI Tracker. Won so far is the ledger's own
// figure (roiWon: a typed amount, else the prizes earned), with the season's facts
// (made the playoffs, weekly highs…) read fresh when the ledger hasn't synced them.
// Read-only: nothing is written to the ledger here.
const lsMoneyKey = (lgId, l) => lgId + JSON.stringify(roiPrizeOf(l));

// The ledger row for a league → {l, s} or null. By this season's platform id; MFL and
// Yahoo aren't synced to the ledger, so those go by a hand-added row's exact name.
function lsRoiRow(lg) {
  const row = Object.values(ROI.seasons).find(s => s.ext_id === lg.league_id && Number(s.season) === ROI.cur);
  const l = row ? ROI.leagues[row.league_id]
    : ['mfl', 'yahoo'].includes(lg.source) && Object.values(ROI.leagues).find(x => !x.platform && roiNorm(x.name) === roiNorm(lg.name));
  if (!l) return null;
  const s = row || ROI.seasons[roiKey(l.id, ROI.cur)] || { league_id: l.id };
  const facts = LS.roiFacts?.[lsMoneyKey(lg.league_id, l)];
  return { l, s: facts ? { ...s, auto_facts: facts } : s };
}

// Prizes other than the places need the season's facts; true when the ledger's are behind.
function lsNeedsFacts(l, s) {
  const p = roiPrizeOf(l), f = s.auto_facts;
  if (!['playoffs', 'seed1', 'seed2', 'points', 'weekly', 'survivor'].some(k => p[k] > 0) || f?.done) return false;
  return f?.po == null || (p.weekly > 0 && f.w == null) || (p.survivor > 0 && f.sv == null);
}

// The leagues whose facts still have to be read (each is tried once a page load).
function lsMoneyTodo() {
  return S.leagues.flatMap(lg => {
    const hit = lsRoiRow(lg);
    if (!hit || hit.l.hidden || hit.s.winnings != null || !lsNeedsFacts(hit.l, hit.s)) return [];
    const key = lsMoneyKey(lg.league_id, hit.l);
    return key in (LS.roiFacts ||= {}) ? [] : [{ lg, key, ...hit }];
  });
}

// Runs after every draw, so it must do nothing (and not mark itself loading) when
// there is nothing to read; otherwise it ends in a redraw.
async function lsLoadMoney() {
  if (!S.auth || LS.moneyLoading || (LS.moneyErr && Date.now() - LS.moneyErr < 60000)) return;
  if (roiReady() && !lsMoneyTodo().length) return;
  LS.moneyLoading = true;
  try {
    await roiEnsure();
    LS.moneyErr = 0;
    await mapLimit(lsMoneyTodo(), LS_FETCH_LIMIT, async ({ lg, key, l, s }) => {
      let f = null;   // null = tried and couldn't be read
      try {
        const id = S.leagueDetails[lg.league_id]?._espnId;
        f = lg.source === 'espn'
          ? roiEspnFacts(await roiEspnRead(id, ROI.cur, true), S.espnSettings?.swid, ROI.cur, ROI.cur, roiPrizeOf(l))
          : await roiSleeperFacts(S.leagueDetails[lg.league_id], s.auto_facts, roiPrizeOf(l));
      } catch (_) {}
      LS.roiFacts[key] = f;
    });
  } catch (_) { LS.moneyErr = Date.now(); }
  LS.moneyLoading = false;
  if (S.tab === 'leagues') lsDrawTable();
}

// → {won, proj, dues, missing (in the bracket, no payouts entered), unpriced (payouts entered,
// places can't be projected), unread, any, rows}
function lsMoney(leagues, odds) {
  const out = { won: 0, proj: 0, dues: 0, missing: 0, unpriced: 0, unread: 0, rows: [],
    any: Object.values(ROI.leagues).some(roiHasPrizes) || Object.values(ROI.seasons).some(s => Number(s.season) === ROI.cur && s.winnings != null) };
  for (const lg of leagues) {
    const hit = lsRoiRow(lg), r = odds[lg.league_id];
    if (hit?.l.hidden) continue;   // hidden = out of every ledger total
    out.dues += hit?.s.dues || 0;   // every league's dues, payouts entered or not; blank = not paid, as in the ledger
    const p = roiPrizeOf(hit?.l), priced = roiHasPrizes(hit?.l), typed = hit?.s.winnings;
    const places = r ? [[r.p, p.first], [r.second, p.second], [r.third, p.third]] : [];
    const settled = places.every(([q]) => q < 1e-9 || q > 1 - 1e-9);
    if (!priced && (typed == null || !settled)) {
      if (r?.made && hit?.l.buy_in !== 0) out.missing++;   // a $0 buy-in league pays nothing
    }
    if (!priced && typed == null) continue;
    let won = roiWon(hit.s), proj = 0;
    if (priced && typed == null && LS.roiFacts?.[lsMoneyKey(lg.league_id, hit.l)] === null) out.unread++;
    if (roiFinish(hit.s) == null) {   // a known finish is already in roiWon
      const pay = places.reduce((t, [q, amt]) => t + q * (amt || 0), 0);
      if (!settled) proj = pay;
      else if (typed == null) won += pay;   // decided, but the league hasn't closed yet
      if (!r && (p.first > 0 || p.second > 0 || p.third > 0)) out.unpriced++;
    }
    out.won += won; out.proj += proj;
    if (won || proj) out.rows.push({ name: lg.name || 'Unnamed', won, proj });
  }
  out.rows.sort((a, b) => b.won + b.proj - a.won - a.proj);
  return out;
}

function lsMoneyHtml(leagues, tc) {
  const link = txt => `<a class="rc-link" data-tab="roi" href="/?tab=roi">${txt}</a>`;
  const wrap = body => `<div class="rc-money"><div class="rc-stat-lbl">Expected $$$</div>${body}</div>`;
  if (!S.auth) return wrap(`<div class="rc-sub">Sign in, then ${link('enter payouts per league in the ROI Tracker')}</div>`);
  if (LS.moneyErr) return wrap(`<div class="rc-sub">Couldn't read your ${link('ROI Tracker')}</div>`);
  if (!roiReady() || LS.moneyLoading || tc.loading) return wrap('<div class="rc-sub">Adding up your payouts…</div>');
  const m = lsMoney(leagues, tc.odds);
  if (!m.any) return wrap(`<div class="rc-sub">${link('Go to the ROI Tracker to enter payouts per league')}</div>`);
  const $ = n => roiMoney(Math.round(n)), won = Math.round(m.won), proj = Math.round(m.proj);
  const n = (k, txt) => `${k} league${k === 1 ? '' : 's'} ${txt}`;
  const tip = m.rows.map(r => `${r.name}: ${[r.won ? $(r.won) + ' won' : '', r.proj ? $(r.proj) + ' projected' : ''].filter(Boolean).join(' + ')}`).join('\n');
  const gaps = [m.unpriced && n(m.unpriced, "can't be projected"),
    m.unread && n(m.unread, "couldn't be read for prizes already won")].filter(Boolean);
  const profit = won + proj - Math.round(m.dues);
  const net = `<span class="rc-net ${profit < 0 ? 'rc-neg' : 'rc-pos'}" title="Profit after ${$(m.dues)} in dues this year">(${roiMoney(profit, true)})</span>`;
  return wrap(`<div class="rc-big" title="${esc(tip)}">${$(won + proj)} ${net}</div>
    <div class="rc-sub">${$(won)} already won + ${$(proj)} projected${m.missing ? ' + ' + link(n(m.missing, 'without payouts entered')) : ` · ${link('payouts')}`}</div>
    ${gaps.length ? `<div class="rc-sub">${gaps.join(' · ')}</div>` : ''}`);
}

// Seed distribution: one bar per seed, stacked green (still alive) → yellow
// (made the bracket, since knocked out) → red (missed the playoffs), so each
// colour stays in one block. Bar height = leagues at that seed.
function lsSeedChartHtml(list) {
  if (!list.length) return '<div class="rc-sub">No seeds to show yet</div>';
  const maxSeed = Math.max(...list.map(x => x.seed));
  const bins = Array.from({ length: maxSeed }, () => ({ alive: [], lost: [], out: [] }));
  for (const x of list) bins[x.seed - 1][x.kind].push(x.name + (x.now ? ' (now)' : ''));
  const top = Math.max(...bins.map(b => b.alive.length + b.lost.length + b.out.length));
  const KINDS = [['out', 'outside the playoffs'], ['lost', 'knocked out'], ['alive', 'in a playoff spot / still alive']];   // top → bottom
  const cols = bins.map((b, i) => {
    const n = b.alive.length + b.lost.length + b.out.length;
    const tip = KINDS.filter(([k]) => b[k].length).reverse()
      .map(([k, l]) => `${b[k].length} ${l}: ${b[k].join(', ')}`).join('\n');
    const segs = KINDS.filter(([k]) => b[k].length)
      .map(([k]) => `<span class="rc-seed-seg ${k}" style="flex:${b[k].length}"></span>`).join('');
    return `<div class="rc-seed-col" title="${esc(`Seed ${i + 1}${n ? '\n' + tip : ''}`)}">
      <div class="rc-seed-track">${n ? `<div class="rc-seed-n" style="bottom:calc(${n / top * 100}% + 2px)">${n}</div>
        <div class="rc-seed-bar" style="height:${n / top * 100}%">${segs}</div>` : ''}</div>
      <div class="rc-seed-lbl">${i + 1}</div>
    </div>`;
  }).join('');
  const count = k => list.filter(x => x.kind === k).length;
  const key = [['alive', 'Playoff seed'], ['lost', 'Knocked out'], ['out', 'Outside']].filter(([k]) => count(k))
    .map(([k, l]) => `<span><i class="rc-seed-dot ${k}"></i>${l} ${count(k)}</span>`).join('');
  return `<div class="rc-seed-chart">${cols}</div><div class="rc-seed-key">${key}</div>`;
}

function lsTitleHtml(tc, leagues) {
  if (!tc.started) {
    // Regular season: just the seed chart, from today's standings.
    if (!tc.seeds.length) return '';
    return `<div class="rc-rule">Your Seeds</div>
      <div class="rc-seed-solo">${lsSeedChartHtml(tc.seeds)}</div>
      <div class="rc-foot">Where you'd be seeded if the season ended today, across ${tc.seeds.length} league${tc.seeds.length === 1 ? '' : 's'}. Green is a playoff spot.</div>`;
  }
  const pills = LS_TITLE_MODES.map(([v, l]) =>
    `<button class="ls-mode-pill${tc.mode === v ? ' active' : ''}" onclick="lsSetTitleMode('${v}')">${l}</button>`).join('');
  const body = tc.of || tc.seeds.length
    ? `<div class="rc-row4">
        <div>
          <div class="rc-stat-lbl">Expected Titles</div>
          <div class="rc-big">${tc.total.toFixed(2)}</div>
          <div class="rc-sub">${tc.of ? `across ${tc.of} bracket${tc.of === 1 ? '' : 's'} you made` : 'no bracket you made yet'}</div>
          ${lsMoneyHtml(leagues, tc)}
        </div>
        <div>
          <div class="rc-stat-lbl">Still Alive</div>
          <div class="rc-mid">${tc.alive} <span class="rc-sub">of ${tc.of}</span></div>
          <div class="rc-bar"><span class="fill" style="width:${tc.of ? tc.alive / tc.of * 100 : 0}%"></span></div>
        </div>
        <div style="grid-column: span 2;">
          <div class="rc-stat-lbl">Your Seeds</div>
          ${lsSeedChartHtml(tc.seeds)}
        </div>
      </div>`
    : `<div class="rc-sub">${tc.loading ? 'Reading the brackets…' : 'No bracket to read yet.'}</div>`;
  const split = [[tc.of, 'in the bracket'], [tc.missed, 'missed the playoffs'], [tc.notStarted, 'not started yet (seeded by today\'s standings)'],
    [tc.noPlayoffs, 'with no playoffs'], [tc.unread, 'unreadable, not counted']]
    .filter(([n]) => n).map(([n, l]) => `${n} ${l}`).join(' · ');
  const failed = leagues.filter(lg => LS.leagueData[lg.league_id]?.poFail).length;
  const notes = (tc.loading ? '' : `Your leagues: ${split}.`)
    + (failed ? ` Playoff scores couldn't be read in ${failed} league${failed === 1 ? '' : 's'}, so the recap above is short those games.` : '');
  return `<div class="rc-rule">Title Chase</div>
    ${body}
    <div class="rc-controls" style="margin-top:8px;">${pills}</div>
    <div class="rc-foot">A projection is each team's best lineup for that round, ignoring points already scored.${notes ? '<br>' + notes : ''}</div>`;
}

function lsRecapHtml() {
  const head = `<div class="section-head" style="margin-bottom:10px;"><h2>Weekly Recap</h2><div class="section-head-line"></div></div>`;
  const pool = S.leagues.filter(lg => !lsIsGuillotine(lg.league_id) && LS.leagueData[lg.league_id]);
  const maxWeek = Math.max(0, ...pool.flatMap(lg => Object.keys(LS.leagueData[lg.league_id].weekly || {}).map(Number)));
  if (!maxWeek) return `<div class="rc-wrap">${head}<div class="rc-empty">The first recap posts once Week 1 is final.</div></div>`;

  const W = Math.min(LS.recap.week ?? maxWeek, maxWeek);
  const roles = new Set(pool.map(lg => lsLeagueRole(lg.league_id)));
  const controls = LEAGUE_SCOPE_FILTERS.map(f => `<div class="ls-mode-bar">
    <span class="ls-mode-label">${f.lbl}</span>
    ${f.opts.map(([v, l]) => {
      const off = f.key === 'role' && v !== 'all' && !roles.has(v);
      return `<button class="ls-mode-pill${LS.recap[f.key] === v ? ' active' : ''}" onclick="lsRecapSet('${f.key}','${v}')"${off ? ' disabled title="Tick Contending on a league, or set them in your profile"' : ''}>${l}</button>`;
    }).join('')}
  </div>`).join('');
  // The latest week is stored as null so the view rolls forward when a new week posts.
  const weeks = Array.from({ length: maxWeek }, (_, i) => i + 1).map(w =>
    `<button class="ls-mode-pill rc-week-pill${w === W ? ' active' : ''}" onclick="lsRecapSet('week',${w === maxWeek ? 'null' : w})">Wk ${w}</button>`
  ).join('');

  const scopeParts = LEAGUE_SCOPE_FILTERS.map(f => LS.recap[f.key] === 'all' ? null : f.opts.find(o => o[0] === LS.recap[f.key])[1]).filter(Boolean);
  const scope   = scopeParts.length ? scopeParts.join(' · ') : 'Every league';
  const leagues = pool.filter(lsRecapMatches);
  const snaps   = lsRecapSnaps(leagues, W);

  let oddsNote = '';
  if (!snaps || !Object.values(snaps).some(s => s.po != null)) {
    oddsNote = W !== maxWeek
      ? `No odds were run while Week ${W} was the latest result, so its outlook wasn't saved.`
      : LS.oddsLoading
        ? 'Simulating the rest of the season…'
        : `Outlook not calculated yet — <button onclick="lsSimulateAllLeagues()">run the odds</button>.`;
  } else {
    oddsNote = `Outlook as of the end of Week ${W}: banked records + a simulated rest of season.`;
  }

  // Title odds only once a bracket is live; reading the brackets kicks itself off.
  const tc = lsTitleChase(leagues);
  const titleHtml = lsTitleHtml(tc, leagues);
  if (S.tab === 'leagues' && tc.started) lsLoadMoney();
  if (S.tab === 'leagues' && S.leagues.some(lg => lsPlayoffsOn(lg, LS.leagueData[lg.league_id], S.leagueDetails[lg.league_id]))) lsLoadBrackets();

  const weekly = lsRecapTally(leagues, W, false, snaps);
  const cum    = lsRecapTally(leagues, W, true, snaps);
  return `<div class="rc-wrap">
    ${head}
    <div class="rc-controls">${controls}</div>
    <div class="rc-weeks"><span class="ls-mode-label">Week</span>${weeks}</div>
    ${lsRecapCard(weekly, cum, { W, scope, oddsNote, titleHtml })}
  </div>`;
}

// The table's Contending checkbox. Only `contender` changes; the $ stake set in
// the profile is kept (saveLeaguePref merges over the stored pref).
async function lsSetContending(lgId, on, el) {
  if (el) el.disabled = true;
  try {
    const pref = await saveLeaguePref(S.auth, lgId, { contender: on });
    RS.prefs[lgId] = pref;
    if (RS._storedPrefs) RS._storedPrefs[lgId] = pref;
  } catch {
    if (el) el.checked = !on;
    alert('Could not save — check your connection and try again.');
  }
  lsDrawTable();
}

function lsFailedHtml() {
  const bad = S.leagues.filter(lg => LS.failed?.has(lg.league_id) && !LS.leagueData[lg.league_id]);
  if (!bad.length) return '';
  const names = bad.map(lg => esc(lg.name || 'Unnamed')).join(', ');
  return `<div class="ls-failed" style="margin:8px 0;font-size:0.8rem;color:var(--c-red);">
    Sleeper didn't answer for ${bad.length} league${bad.length === 1 ? '' : 's'} (${names}).
    <button class="ghost-btn" style="margin-left:6px;" onclick="lsRetryFailed()" ${LS.retrying ? 'disabled' : ''}>${LS.retrying ? 'Retrying…' : '↻ Retry'}</button>
  </div>`;
}

function lsDrawTable() {
  // lsSimulateAllLeagues() redraws as it progresses; when the Scout tab drives
  // the simulation there is no Summaries table on screen.
  if (S.tab !== 'leagues') return;
  const roles = new Set(S.leagues.filter(lg => !lsIsGuillotine(lg.league_id)).map(lg => lsLeagueRole(lg.league_id)));

  // Build rows (guillotine leagues get their own section below — standing/record/
  // playoff-chances/all-play don't mean anything under elimination rules)
  let rows = S.leagues.filter(lg => !lsIsGuillotine(lg.league_id)).map(lg => {
    const d    = LS.leagueData[lg.league_id];
    const pref = RS.prefs[lg.league_id];
    return {
      lgId:       lg.league_id,
      name:       lg.name || 'Unnamed',
      prefContender: pref?.contender === true,   // explicit Root For Me pick — drives the gold name
      role:       lsLeagueRole(lg.league_id),    // redraft = contender; drives the filter
      hasData:    !!d,
      standing:   d?.standing   ?? 999,
      numTeams:   d?.numTeams   ?? 0,
      playoffTeams: d?.playoffTeams ?? 0,
      wins:       d?.wins       ?? 0,
      losses:     d?.losses     ?? 0,
      apWins:          d?.apWins,
      apLosses:        d?.apLosses,
      playoffOdds:     d?.playoffOdds,
      byeOdds:         d?.byeOdds,
      playoffOddsError: d?.playoffOddsError,
      projPick:   lsProjPick(lg, d),
      deadline:   lsTradeDeadline(lg, d),
      ppScore:    d?.ppScore ?? null,
      ppPpw:      d?.ppPpw ?? null,
      ppRank:     d?.ppRank ?? null,
      ppOf:       d?.ppOf ?? null,
      ppWeeks:    d?.pp?.weeks || [],
      clinch:     lsClinchLevel(lg, d),
      // Final bracket if it's set, else the playoff line in the standings
      inPo:       !!d && (d.bracket?.length && lsRegularSeasonOver(lg, d) ? lsFinalStandings(d).odds[d.myRosterId] === 1 : d.standing <= d.playoffTeams),
    };
  });

  // Apply filter
  if (LS.filter === 'contenders') rows = rows.filter(r => r.role === 'contender');
  if (LS.filter === 'rebuilders') rows = rows.filter(r => r.role === 'rebuilder');
  if (LS.search) {
    const q = LS.search.toLowerCase();
    rows = rows.filter(r => r.name.toLowerCase().includes(q));
  }

  rows = lsSortRows(rows);

  // Arrow shows the visual order: A-Z and soonest-first read ↑, best-first reads ↓.
  const arr = (col) => {
    if (LS.sortCol !== col) return '<span class="ls-arr">⇅</span>';
    const up = col === 'name' || col === 'deadline', natural = up ? '↑' : '↓', reversed = up ? '↓' : '↑';
    return `<span class="ls-arr">${LS.sortDir === 1 ? natural : reversed}</span>`;
  };
  const thCls = (col) => LS.sortCol === col ? 'ls-sorted' : '';

  const cols = [
    { key: 'name',      lbl: 'League'         },
    { key: 'standing',  lbl: 'Standing'       },
    { key: 'record',    lbl: 'Record'         },
    { key: 'allplay',   lbl: 'All-Play'       },
    { key: 'chances',   lbl: 'Playoff Chances'},
    { key: 'power',     lbl: 'Playoff Power'  },
    ...(rows.some(r => r.projPick) ? [{ key: 'projpick', lbl: 'Pick if Missed' }] : []),
    { key: 'deadline',  lbl: 'Trade Deadline' },
  ];
  const showPick = cols.some(c => c.key === 'projpick');

  const thead = `<thead><tr><th class="ls-ct-th" title="Contending this season? Saved to your profile, read by Root For Me, the Scoreboard and Scout">Contending</th>${cols.map(c =>
    `<th class="${thCls(c.key)}" onclick="lsSort('${c.key}')">${c.lbl}${arr(c.key)}</th>`
  ).join('')}</tr></thead>`;

  const tbody = `<tbody id="ls-tbody">${rows.map(row => {
    // League name cell
    const nameCls = row.prefContender ? ' ls-contender-name' : '';
    const nameCell = `<td><a href="/analyzer?league=${encodeURIComponent(row.lgId)}" class="row-link${nameCls}">${esc(row.name)}</a></td>`;

    // Standing cell
    let standingCell;
    if (!row.hasData) {
      standingCell = '<td>—</td>';
    } else {
      const mark = LS_SEED_MARKS.find(m => m.key === (row.clinch || (row.inPo ? 'in' : '')));
      const num  = mark ? `<span class="ls-seed ls-seed-${mark.key}" title="${mark.lbl}">${row.standing}</span>` : row.standing;
      standingCell = `<td>${num} <span style="font-size:0.72rem;color:var(--brown-light);">of ${row.numTeams}</span></td>`;
    }

    // Record cell
    const recordCell = row.hasData
      ? `<td>${row.wins}-${row.losses}</td>`
      : '<td>—</td>';

    // All-play cell
    let apCell;
    if (!row.hasData || row.apWins === null) {
      apCell = '<td>—</td>';
    } else {
      apCell = `<td>${row.apWins}-${row.apLosses}</td>`;
    }

    // Playoff chances cell
    let chancesCell;
    if (!row.hasData) {
      chancesCell = '<td>—</td>';
    } else if (row.playoffOdds !== undefined && row.playoffOdds !== null) {
      const pct  = Math.round(row.playoffOdds * 100);
      const hue  = Math.round(pct * 1.2); // 0→red, 100→green
      const byeHtml = row.byeOdds != null
        ? `<span class="ls-bye-pct">${Math.round(row.byeOdds * 100)}% bye</span>` : '';
      chancesCell = `<td><span class="ls-odds-pct" style="color:hsl(${hue},70%,38%)">${pct}%</span>${byeHtml}</td>`;
    } else if (row.playoffOddsError) {
      chancesCell = `<td><span style="color:var(--brown-light);font-size:0.8rem;" title="${esc(row.playoffOddsError)}">— ⚠︎</span></td>`;
    } else {
      const { label, cls } = lsPlayoffChancesLabel(row.standing, row.numTeams);
      chancesCell = `<td><span class="${cls}">${label}</span></td>`;
    }

    // Playoff Power cell — the analyzer's column, my team only
    let powerCell;
    if (row.ppScore == null) {
      powerCell = `<td><span style="color:var(--brown-light);">—</span></td>`;
    } else {
      const wks  = row.ppWeeks;
      const span = wks.length > 1 ? `wks ${wks[0]}–${wks[wks.length - 1]}` : `wk ${wks[0]}`;
      const tip  = `${row.ppPpw.toFixed(1)} projected pts/wk · ${span}. 100 = the league's strongest projected playoff roster`;
      if (row.ppRank) {
        const hue = Math.round(row.ppScore * 1.2);
        powerCell = `<td title="${esc(tip)}"><span class="ls-odds-pct" style="color:hsl(${hue},70%,38%)">${row.ppScore}</span><span class="ls-bye-pct">#${row.ppRank} of ${row.ppOf} alive</span></td>`;
      } else {
        powerCell = `<td title="${esc(tip + ' · out of the hunt')}" style="opacity:0.55;">${row.ppScore}<span class="ls-bye-pct">out</span></td>`;
      }
    }

    // Projected rookie pick if I miss the playoffs (dynasty only) — dimmed while
    // I'm currently inside the playoff line, since it's the fallback then.
    let pickCell = '';
    if (showPick) {
      const pp = row.projPick;
      if (!pp) pickCell = '<td><span style="color:var(--brown-light);">—</span></td>';
      else {
        const lbl = `1.${String(pp.pick).padStart(2, '0')}`;
        const inPo = row.inPo;
        const tip = pp.final
          ? `Missed the playoffs: Max PF ${pp.maxPf.toLocaleString(undefined, { maximumFractionDigits: 1 })} is ${pp.pick === 1 ? 'the lowest' : `#${pp.pick} from the bottom`} of the ${pp.of} non-playoff teams (inverse Max PF order)`
          : `If you miss the playoffs: Max PF ${pp.maxPf.toLocaleString(undefined, { maximumFractionDigits: 1 })} is ${pp.pick === 1 ? 'the lowest' : `#${pp.pick} from the bottom`} of ${pp.of} teams, so non-playoff teams would pick you ${lbl} (inverse Max PF order)`;
        pickCell = `<td title="${esc(tip)}"${inPo ? ' style="opacity:0.6;"' : ''}><span class="ls-odds-pct">${lbl}</span></td>`;
      }
    }

    // Contending checkbox: one league's pref, saved to the account (or this
    // browser signed out) and shared with Root For Me / the profile.
    const ctCell = `<td class="ls-ct-td"><input type="checkbox" class="ls-ct-check"${row.prefContender ? ' checked' : ''}
      aria-label="Contending in ${esc(row.name)}" title="${row.role ? (row.prefContender ? 'Contending' : 'Not contending') : 'Not set yet'}"
      onchange="lsSetContending(${jsArg(row.lgId)}, this.checked, this)" /></td>`;
    return `<tr${row.prefContender ? ' class="ls-contender"' : ''}>${ctCell}${nameCell}${standingCell}${recordCell}${apCell}${chancesCell}${powerCell}${pickCell}${lsDeadlineCell(row.deadline)}</tr>`;
  }).join('')}</tbody>`;

  const filterBtns = `
    <div class="ls-filter-bar">
      <span class="ls-filter-label">Filter</span>
      <button class="ghost-btn${LS.filter==='all'?' active':''}" onclick="lsSetFilter('all')" style="${LS.filter==='all'?'border-color:var(--gold);color:var(--gold);':''}">All</button>
      <button class="ghost-btn${LS.filter==='contenders'?' active':''}" onclick="lsSetFilter('contenders')"
        style="${LS.filter==='contenders'?'border-color:var(--gold);color:var(--gold);':''}"
        ${roles.has('contender')?'':'disabled title="Tick Contending on a league, or set them in your profile"'}>Contenders</button>
      <button class="ghost-btn${LS.filter==='rebuilders'?' active':''}" onclick="lsSetFilter('rebuilders')"
        style="${LS.filter==='rebuilders'?'border-color:var(--gold);color:var(--gold);':''}"
        ${roles.has('rebuilder')?'':'disabled title="Untick Contending on a league, or set them in your profile"'}>Rebuilders</button>
      <input type="text" class="search-input" id="ls-search" placeholder="Search leagues…"
        oninput="lsOnSearch()" value="${esc(LS.search)}" style="max-width:180px;margin-left:4px;" />
      ${LS.sortCol ? `<button class="ls-reset-sort" onclick="lsSort(null)">Sleeper order</button>` : ''}
      <a class="ls-ct-setup" href="${PREFS_SETUP_URL}">Contending leagues &amp; $ stakes →</a>
    </div>`;

  const oddsBtn = LS.oddsLoading
    ? `<button class="ghost-btn" disabled style="opacity:0.6;">Calculating odds…</button>`
    : LS.oddsLoaded
      ? `<button class="ghost-btn" onclick="lsSimulateAllLeagues()" title="Recalculate playoff odds">↺ Recalculate Odds</button>`
      : `<button class="ghost-btn" onclick="lsSimulateAllLeagues()">Calculate Playoff Odds</button>`;

  const oddsErr = LS.oddsError
    ? `<div style="color:var(--c-red);font-size:0.82rem;margin:8px 0 4px;">${esc(LS.oddsError)}</div>`
    : '';

  setC(`
    ${lsRecapHtml()}
    <div class="section-head"><h2>League Summaries</h2><div class="section-head-line"></div></div>
    <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;">
      ${filterBtns}
      <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;">
        ${oddsBtn}
      </div>
    </div>
    ${oddsErr}
    ${lsFailedHtml()}
    <div class="ls-legend">${LS_SEED_MARKS.map(m => `<span><i class="ls-seed ls-seed-${m.key}">#</i>${m.lbl}</span>`).join('')}</div>
    <div style="overflow-x:auto;">
      <table class="ls-table">${thead}${tbody}</table>
    </div>
    ${rows.length === 0 ? '<div class="empty-state" style="margin-top:12px;"><p>No leagues match the current filter</p></div>' : ''}
    ${lsGzSection()}
  `);
}
