// ── League matchups: one week's head-to-head read, Sleeper + ESPN ────────────
// Shared by Root For Me (rootforme.html) and the Scoreboard (scoreboard.html).
// Not pure: reads the host page's global `S` (userId, season, week, playerMap,
// espnSettings, rid, espnSkips, leagues) and `API`, which both pages define the
// same way. A row is {league, myMatchup, oppMatchup, scoring, allMatchups?, oppName?};
// an ESPN side carries `line` (every starter, resolved or not) besides `starters`.
// `bye: true` = a playoff week I have no game in (first-round bye, or out with no
// consolation game): nothing rides on that lineup, so root scores skip it.
// `out: true` = a playoff game that isn't for the title or 3rd place (consolation,
// 5th place, loser's bracket). Every page here leaves those out.
// `medal` = 'gold' (the championship itself) | 'bronze' (3rd place game) | null.
// `poUnread: true` = the bracket couldn't be read, so the game was counted as usual.
// `po` = {kind, in, round, last} for a playoff game, else null: lmPlayoffGame's answer,
// whether my team made the bracket, this week's round and the final's (0 = unknown).

// Sleeper's shapes (MFL and Yahoo included): no matchup_id once the playoffs start.
// Points-only and guillotine leagues have playoff_week_start 0, so they never count.
function lmPlayoffBye(league, matchup, week) {
  const start = +league?.settings?.playoff_week_start || 0;
  return start > 0 && +week >= start && matchup?.matchup_id == null;
}

// Which playoff game is me v opp? → 'title' | 'third' | 'out' | null (can't tell).
// `bracket` is Sleeper's winners_bracket shape. The links into the final decide it
// (`t1_from: {w: 5}` = the winner of game 5): with 7 or 8 playoff teams the consolation
// semis sit in there untagged, and a commissioner can rewrite a round by hand, putting a
// Round 1 loser back on the title path. Where there are no links (a re-seeded round,
// ESPN, Yahoo) it goes by who has already lost; 3rd place = the two teams whose first
// loss was a semi-final. `rounds` = the final's round, if the bracket may not list it yet;
// `round` = this week's, which picks the game when the same two teams met twice.
function lmPlayoffGame(bracket, me, opp, { rounds, round = Infinity } = {}) {
  const rows = (bracket || []).filter(Boolean);
  const has = (m, id) => m.t1 === id || m.t2 === id;
  if (new Set(rows.flatMap(m => [m.t1, m.t2]).filter(x => x != null)).size < 2) return null;
  const met = rows.filter(m => has(m, me) && has(m, opp)).sort((a, b) => a.r - b.r);
  const game = met.filter(m => m.r <= round).pop() || met[0];
  const last = rows.find(m => m.p === 1);
  if (game) {
    if (game === last || (game.r === 1 && !(game.p > 1))) return 'title';
    if (game.p > 3) return 'out';
    if (game.p === 3 && (game.t1_from || game.t2_from)) return 'third';
    const path = new Set(last ? [last] : []);
    for (const m of path) for (const from of [m.t1_from, m.t2_from]) {
      const feeder = from?.w != null && rows.find(x => x.m === from.w);
      if (feeder) path.add(feeder);
    }
    if (path.has(game)) return 'title';
    if ([...path].some(m => m !== last && m.r === game.r)) return 'out';   // its round is linked, and this isn't in it
  }
  if (!rows.some(m => has(m, me))) return 'out';
  const firstLoss = id => Math.min(...rows.filter(m => m.l === id).map(m => m.r));   // Infinity = never lost
  const mine = firstLoss(me);
  // A game the bracket doesn't list comes after every one it does.
  if (mine >= (game?.r ?? Infinity)) return 'title';
  const final = rounds || last?.r || Math.max(...rows.map(m => m.r));
  return mine === final - 1 && firstLoss(opp) === mine ? 'third' : 'out';
}

// The championship and the 3rd place game, off lmPlayoffGame's answer. A title-chase
// game is only the championship in the last round. Sleeper's bracket lists its final
// from the start (`p: 1`); `teams` (how many make the playoffs) covers one that doesn't.
function lmMedal(kind, round, { bracket, teams } = {}) {
  if (kind === 'third') return 'bronze';
  const last = lmLastRound(bracket, teams);
  return kind === 'title' && last > 0 && round >= last ? 'gold' : null;
}
function lmLastRound(bracket, teams) {
  return (bracket || []).find(m => m?.p === 1)?.r || (teams > 1 ? Math.ceil(Math.log2(teams)) : 0);
}

// ── The Scoreboard's playoff toggle ──
// Leagues don't all start their playoffs the same week, so the board goes by where most
// of them are: 'final' = championship week, 'mid' = a round between the first and the
// final, null = Round 1 or the regular season (no toggle). A tie goes to the later one.
function lmPoStage(results) {
  const n = { first: 0, mid: 0, final: 0 };
  for (const r of results || []) {
    const { round, last } = r.po || {};
    if (!(round > 0) || !(last > 0)) continue;
    n[round >= last ? 'final' : round === 1 ? 'first' : 'mid']++;
  }
  const top = Math.max(n.first, n.mid, n.final);
  return !top ? null : n.final === top ? 'final' : n.mid === top ? 'mid' : null;
}
const LM_PO_PICKS = {
  mid: [['all', 'All', 'Every matchup, teams that missed the playoffs included'],
    ['playoffs', 'All playoffs', 'Every game of a team that made the playoffs, 5th place games included'],
    ['winners', 'Winners bracket', 'Only games still alive for the title: no 5th place games, nothing after a loss']],
  final: [['all', 'All', 'Every matchup, teams that missed the playoffs included'],
    ['playoffs', 'All playoffs', 'Every game of a team that made the playoffs, 3rd and 5th place games included'],
    ['champ', 'Championships', 'Only the championship games'],
    ['money', '$ games', 'Championships, plus 3rd place games that pay the winner (your ROI Tracker payouts)']],
};
// Does a game show under that pick? row: {po, medal, poUnread}; `paid` = its 3rd place
// game pays. With no toggle: the title chase and 3rd place. A game whose bracket
// couldn't be read always shows.
function lmPoFits(stage, pick, { po, medal, poUnread }, paid = false) {
  if (poUnread || (stage && pick === 'all')) return true;
  if (!stage) return po?.kind !== 'out';
  if (!po) return false;
  if (pick === 'playoffs') return po.in || po.kind !== 'out';
  if (pick === 'winners') return po.kind === 'title';
  return medal === 'gold' || (pick === 'money' && medal === 'bronze' && !!paid);
}

// ESPN: the schedule names each game's tier, but 3rd place shares one with 5th.
function lmEspnPlayoffGame(schedule, game, settings) {
  const tier = game.playoffTierType;
  if (!tier || tier === 'NONE' || !game.home || !game.away) return null;
  if (tier === 'WINNERS_BRACKET') return 'title';
  const ss = settings?.scheduleSettings || {};
  if (!ss.matchupPeriodCount || !ss.playoffTeamCount) return 'out';
  const rows = (schedule || []).filter(g => g.playoffTierType === 'WINNERS_BRACKET' && g.home).map(g => ({
    r: g.matchupPeriodId - ss.matchupPeriodCount, t1: g.home.teamId, t2: g.away?.teamId ?? null,
    l: !g.away ? null : g.winner === 'HOME' ? g.away.teamId : g.winner === 'AWAY' ? g.home.teamId : null,
  }));
  const kind = lmPlayoffGame(rows, game.home.teamId, game.away.teamId, { rounds: Math.ceil(Math.log2(ss.playoffTeamCount)) });
  return kind === 'third' ? 'third' : 'out';
}

// Where each team stands → {id: {n, of, seed, rec}}, or {} before a game is in the books.
// `seed: true` = its playoff seed, for the teams in the bracket; otherwise its place in
// the standings today. teams: [{id, w, l, t, pf, seed?}] (`seed` = ESPN's playoffSeed,
// which knows the league's tiebreaks). `seeds` = the bracket's ids, best first; `inIds` =
// who is in it, for a bracket whose layout doesn't give the seeds (record order then).
// Needs nothing but its arguments.
function lmTeamRanks(teams, { seeds = null, inIds = null } = {}) {
  const played = t => t.w + t.l + t.t;
  if (!teams?.some(played)) return {};
  const pct = t => played(t) ? (t.w + t.t / 2) / played(t) : 0;
  const order = teams.every(t => t.seed > 0) ? [...teams].sort((a, b) => a.seed - b.seed)
    : [...teams].sort((a, b) => pct(b) - pct(a) || b.pf - a.pf);
  const po = seeds || (inIds?.size >= 2 ? order.map(t => t.id).filter(id => inIds.has(id)) : []);
  const out = {};
  order.forEach((t, i) => {
    const s = po.indexOf(t.id);
    out[t.id] = { n: (s >= 0 ? s : i) + 1, of: teams.length, seed: s >= 0, rec: `${t.w}–${t.l}${t.t ? `–${t.t}` : ''}` };
  });
  return out;
}

// One league's winners bracket, kept 10 minutes: it only moves when a week ends, and
// a Refresh re-reads every league. A failed read is null and never kept.
const LM_BRACKETS = {};
async function lmBracket(lgId) {
  const hit = LM_BRACKETS[lgId];
  if (hit && Date.now() - hit.at < 600000) return hit.data;
  try {
    const r = await fetch(`${API}/sleeper/league/${lgId}/winners_bracket`);
    const data = r.ok ? await r.json() : null;
    if (!Array.isArray(data)) return null;
    LM_BRACKETS[lgId] = { at: Date.now(), data };
    return data;
  } catch { return null; }
}

async function loadEspnLeagues() {
  if (!S.auth) return;
  await Promise.all([
    (async () => {
      try {
        const r = await fetch(`${API}/espn/settings`, { credentials: 'include' });
        if (!r.ok) return;
        const cfg = await r.json();
        S.espnSettings = cfg;
        if (!cfg.has_credentials || !cfg.league_ids?.length) return;
        await Promise.all(cfg.league_ids.map(id => loadOneEspnLeague(id)));
      } catch {}
    })(),
    loadMflLeaguesLite(),
  ]);
}

// MFL and Yahoo leagues: the worker serves them in Sleeper's shapes under the normal
// /sleeper/league/mfl_… paths, so after this they read like Sleeper leagues.
async function loadMflLeaguesLite() {
  try {
    const [mfl, yahoo] = await Promise.all([shMflLeagueList(S.season), shYahooLeagueList(S.season)]);
    await Promise.all([...mfl.map(l => [l, 'mfl']), ...yahoo.map(l => [l, 'yahoo'])].map(async ([l, src]) => {
      if (S.leagues.some(x => x.league_id === l.league_id)) return;
      const lg = await fetch(`${API}/sleeper/league/${l.league_id}`, { credentials: 'include' }).then(r => r.ok ? r.json() : null).catch(() => null);
      if (lg?.league_id) S.leagues.push({ ...lg, source: src });
    }));
    if (yahoo.length) shYahooAttribution();
  } catch {}
}

async function loadOneEspnLeague(leagueId) {
  try {
    const r = await fetch(`${API}/espn/fantasy/${leagueId}?view=mSettings&view=mTeam&seasonId=${S.season}`, { credentials: 'include' });
    if (!r.ok) return;
    const d   = await r.json();
    const lgId = `espn_${leagueId}`;
    if (S.leagues.some(l => l.league_id === lgId)) return;
    const name = d.settings?.name || `ESPN ${leagueId}`;
    const size = d.teams?.length || d.settings?.size || 10;
    S.leagues.push({ league_id: lgId, name, total_rosters: size, source: 'espn' });
  } catch {}
}

// My roster_id per Sleeper league never moves within a season, so it's read once
// (from /rosters) and kept — every later load or refresh is one /matchups call.
const ridKey = () => `rfm_rid_${S.userId}_${S.season}`;
function ridLoad() {
  try { S.rid = JSON.parse(localStorage.getItem(ridKey()) || '{}') || {}; } catch { S.rid = {}; }
}
function ridSave() {
  try { localStorage.setItem(ridKey(), JSON.stringify(S.rid)); } catch {}
}

// `fresh` revalidates past the 60s browser cache on /matchups — a Refresh button
// that can hand back the score you're already looking at is no Refresh at all.
async function fetchLeagueMatchup(league, week = S.week, fresh = false) {
  if (league.source === 'espn') return fetchEspnLeagueMatchup(league, week);
  const lgId = league.league_id;
  const known = S.rid[lgId];
  const [rosters, matchups] = await Promise.all([
    known != null ? null : fetch(`${API}/sleeper/league/${lgId}/rosters`).then(r => r.json()),
    fetch(`${API}/sleeper/league/${lgId}/matchups/${week}`, fresh ? { cache: 'no-cache' } : undefined).then(r => r.json()),
  ]);

  let rid = known;
  if (rid == null) {
    rid = (rosters || []).find(r => r.owner_id === S.userId)?.roster_id;
    if (rid == null) return null;
    S.rid[lgId] = rid;
    ridSave();
  }

  const myMatchup  = (matchups || []).find(m => m.roster_id === rid);
  // A cached id that no longer finds me gets re-read from /rosters next time.
  if (!myMatchup) { if (known != null) { delete S.rid[lgId]; ridSave(); } return null; }

  // Every idle team has matchup_id null, so null must never match null: that paired
  // me with whichever other team was also on a bye.
  const oppMatchup = myMatchup.matchup_id == null ? null : (matchups || []).find(m =>
    m.matchup_id === myMatchup.matchup_id && m.roster_id !== rid
  );

  const poStart = +league.settings?.playoff_week_start || 0;
  const inPlayoffs = poStart > 0 && +week >= poStart && !!oppMatchup && league.settings?.type !== 3;
  // playoff_round_type 2 = every round is two weeks long.
  const poWeek = +week - poStart + 1;
  const round = league.settings?.playoff_round_type === 2 ? Math.ceil(poWeek / 2) : poWeek;
  const bracket = inPlayoffs ? await lmBracket(lgId) : null;
  const game = inPlayoffs ? lmPlayoffGame(bracket, rid, oppMatchup.roster_id, { round }) : null;

  const po = game ? { kind: game, in: bracket.some(m => m && (m.t1 === rid || m.t2 === rid)), round, last: lmLastRound(bracket, league.settings?.playoff_teams) } : null;

  return { league, bye: lmPlayoffBye(league, myMatchup, week), out: game === 'out', poUnread: inPlayoffs && !game, po,
    medal: lmMedal(game, round, { bracket, teams: league.settings?.playoff_teams }), myMatchup, oppMatchup: oppMatchup || null, scoring: league.scoring_settings || {}, allMatchups: matchups || [] };
}

// {lgId: the last week read, every team}
const LM_ESPN_WEEK = {};
async function fetchEspnLeagueMatchup(league, week = S.week) {
  try {
    const espnId = league.league_id.replace('espn_', '');
    // mMatchupScore is what carries playoffTierType; without it every playoff game
    // reads as a regular-season one.
    const r = await fetch(
      `${API}/espn/fantasy/${espnId}?view=mMatchup&view=mMatchupScore&view=mRoster&view=mTeam&view=mSettings&scoringPeriodId=${week}&seasonId=${S.season}`,
      { credentials: 'include' }
    );
    if (!r.ok) return espnSkip(league, `ESPN returned HTTP ${r.status}`);
    const d = await r.json();

    const mySWID = S.espnSettings?.swid || '';
    const myTeam = espnMyTeam(d.teams, mySWID);
    if (!myTeam) return espnSkip(league, 'could not find your team (SWID mismatch)');

    // Build name → sleeperId lookup from already-loaded S.playerMap
    const byName = {};
    const rankOf = p => (p.search_rank != null && p.search_rank < 9999999) ? p.search_rank : Infinity;
    for (const [pid, p] of Object.entries(S.playerMap || {})) {
      // Sleeper's DEF entries have no full_name — index them off first+last
      // ("Los Angeles" + "Chargers") so a name match is at least possible;
      // the proTeamId path below is what actually resolves them.
      const nm = p.full_name || `${p.first_name || ''} ${p.last_name || ''}`.trim();
      if (!nm) continue;
      // Normalize names + on collisions keep the more fantasy-relevant player.
      const key = normName(nm);
      if (byName[key] == null || rankOf(p) < rankOf(S.playerMap[byName[key]])) byName[key] = pid;
    }

    const parseRoster = (team) => {
      if (!team) return { starters: [], players_points: {}, total: 0, line: [], bench: [] };
      const starters = [], players_points = {}, line = [], bench = [];
      let total = 0;
      for (const entry of (team.roster?.entries || [])) {
        // 21 = IR — never in play. 20 = Bench — kept apart, only for the
        // opponent's optimal lineup (lmOptimalSide).
        if (entry.lineupSlotId === 21) continue;
        const pData = entry.playerPoolEntry?.playerPoolEntry?.player
                   || entry.playerPoolEntry?.player;
        if (!pData) continue;
        const { pts, proj } = espnWeekLine(pData, week);
        if (entry.lineupSlotId === 20) { bench.push(espnLineOf(pData, pts, proj, entry, byName)); continue; }
        // Summed before the id match below can drop the player — the team's
        // score has to include starters we can't resolve to a Sleeper id.
        total += pts;
        const ln = espnLineOf(pData, pts, proj, entry, byName);
        line.push(ln);
        if (!ln.pid) continue;
        starters.push(ln.pid);
        players_points[ln.pid] = pts;
      }
      return { starters, players_points, total, line, bench };
    };

    // Offence only — miracle.js layers Sleeper's default K/DEF rules on top.
    const scoring = (typeof crParseEspnScoring === 'function' ? crParseEspnScoring(d.settings)?.scoring : null) || {};
    const asSide = t => {
      const x = parseRoster(t);
      return { starters: x.starters, players: x.starters, players_points: x.players_points, points: x.total, line: x.line, bench: x.bench };
    };
    // The whole league's week, for playoff-money.js. Kept even when I have no game.
    const sideOf = id => { const t = (d.teams || []).find(x => x.id === id); return t ? asSide(t) : null; };
    LM_ESPN_WEEK[league.league_id] = { league, week: Number(week), scoring, sideOf, myTeamId: myTeam.id, data: d };

    const matchup = (d.schedule || []).find(m =>
      m.matchupPeriodId === week &&
      (m.home?.teamId === myTeam.id || m.away?.teamId === myTeam.id)
    );
    if (!matchup) return espnSkip(league, `no Week ${week} matchup on the schedule`);

    const iAmHome  = matchup.home?.teamId === myTeam.id;
    const oppTeamId = iAmHome ? matchup.away?.teamId : matchup.home?.teamId;
    const oppTeam  = (d.teams || []).find(t => t.id === oppTeamId);
    const game = lmEspnPlayoffGame(d.schedule, matchup, d.settings);
    const ss = d.settings?.scheduleSettings || {};
    const round = ss.matchupPeriodCount ? matchup.matchupPeriodId - ss.matchupPeriodCount : 0;
    const po = game ? { kind: game, round, last: lmLastRound(null, ss.playoffTeamCount),
      in: (d.schedule || []).some(g => g.playoffTierType === 'WINNERS_BRACKET' && (g.home?.teamId === myTeam.id || g.away?.teamId === myTeam.id)) } : null;

    return {
      league,
      sideOf,
      myTeamId: myTeam.id,
      oppTeamId: oppTeam?.id ?? null,
      // ESPN lists a playoff bye as a game with only one team in it.
      bye: !oppTeam && !!matchup.playoffTierType && matchup.playoffTierType !== 'NONE',
      out: game === 'out',
      po,
      poUnread: round > 0 && !!oppTeam && !game,
      medal: round ? lmMedal(game, round, { teams: ss.playoffTeamCount }) : null,
      myMatchup:  asSide(myTeam),
      oppMatchup: oppTeam ? asSide(oppTeam) : null,
      oppName: oppTeam ? shEspnLabel(d, oppTeam) || null : null,
      scoring,
    };
  } catch (e) { return espnSkip(league, e.message || 'request failed'); }
}


// One ESPN roster entry as a lineup line. Unresolved players still project: ESPN
// gives their team and position, which is all the tracker needs.
const ESPN_POS_EXTRA = { 5: 'K', 16: 'DEF' };   // ESPN_POS_MAP is skill + IDP only
const ESPN_INJ_OK = /^(ACTIVE|NORMAL|HEALTHY)$/i;
function espnLineOf(pData, pts, proj, entry, byName) {
  const fullName = pData.fullName || `${pData.firstName || ''} ${pData.lastName || ''}`.trim();
  // D/ST never name-matches (ESPN says "Chargers D/ST", Sleeper says
  // "Los Angeles Chargers") but Sleeper's DEF player_id IS the team
  // abbreviation, so resolve it off proTeamId instead.
  const pid = pData.defaultPositionId === 16
    ? ESPN_TEAM_MAP[pData.proTeamId]
    : (fullName ? byName[normName(fullName)] : null);
  const known = !!(pid && S.playerMap[pid]);
  // The roster entry's own status can say ACTIVE while the player's says OUT, so
  // take whichever one reports something.
  const inj = [pData.injuryStatus, entry.injuryStatus].find(x => x && !ESPN_INJ_OK.test(x)) || null;
  return { pid: known ? pid : null, name: fullName, pts, proj, slotId: entry.lineupSlotId,
           team: ESPN_TEAM_MAP[pData.proTeamId] || null,
           pos: ESPN_POS_MAP[pData.defaultPositionId] || ESPN_POS_EXTRA[pData.defaultPositionId] || '', inj };
}

// One player's week off his stat lines, both already in this league's scoring:
// statSourceId 0 is actual, 1 is projected, statSplitTypeId 1 is the single week.
// NOT playerPoolEntry.appliedStatTotal: that totals every actual line in the
// response, and asking for week N returns weeks N-1 and N. So a player "started"
// at last week's score before kickoff and every team total ran far too high.
function espnWeekLine(pl, week) {
  // Split 1 is preferred, not required: index.html's luEspnProjLine learned that
  // ESPN doesn't reliably label it.
  const line = src => {
    const all = (pl.stats || []).filter(st => st.statSourceId === src
      && Number(st.scoringPeriodId) === Number(week) && typeof st.appliedTotal === 'number');
    return all.find(st => st.statSplitTypeId === 1) || all[0];
  };
  return { pts: line(0)?.appliedTotal ?? 0, proj: line(1)?.appliedTotal ?? null };
}

// Every ESPN bail-out used to `return null` silently, so a league that failed
// to load was indistinguishable from one that simply had no players playing.
// Record the reason so renderGameCards() can say so.
function espnSkip(league, reason) {
  S.espnSkips.push({ leagueId: league.league_id, name: league.name || 'ESPN league', reason });
  return null;
}

// Every league's matchup for a week. One failed read never takes the rest down:
// it lands in `skips` (ESPN bail-outs land in S.espnSkips via espnSkip()).
async function fetchMatchupsFor(leagues, week, fresh = false) {
  const skips = [];
  const res = await Promise.all(leagues.map(lg =>
    fetchLeagueMatchup(lg, week, fresh).catch(e => {
      skips.push({ name: lg.name || 'League', reason: e.message || 'request failed' });
      return null;
    })));
  return { results: res.filter(Boolean), skips };
}


// ── Projecting a side (Scoreboard + Home) ─────────────────────────────────────
// Needs matchup-tracker.js + miracle.js, and the host's S.playerMap / S.nflGames /
// S.mnmProj and an mnmName(pid).
// ESPN lineupSlotId → label, and the order a lineup reads in. Local, like
// index.html's ESPN_SLOT, because shared-utils' map folds 3/5 into FLEX and drops K/D-ST.
const LM_ESPN_SLOT = { 0: 'QB', 1: 'TQB', 2: 'RB', 3: 'RB/WR', 4: 'WR', 5: 'WR/TE', 6: 'TE', 7: 'OP', 8: 'DT', 9: 'DE',
  10: 'LB', 11: 'DL', 12: 'CB', 13: 'S', 14: 'DB', 15: 'DP', 16: 'D/ST', 17: 'K', 19: 'HC', 23: 'FLEX', 24: 'ER' };
const LM_ESPN_ORDER = [0, 1, 2, 3, 4, 5, 6, 23, 7, 16, 17, 8, 9, 11, 10, 12, 13, 14, 15, 19, 24];
const LM_SLOT_LABEL = { SUPER_FLEX: 'SF', REC_FLEX: 'W/T', WRRB_FLEX: 'W/R', IDP_FLEX: 'IDP', DEF: 'D/ST' };
// index.html's LU_BAD_INJ, plus how ESPN spells two of them.
const LM_OUT = new Set(['OUT', 'IR', 'SUS', 'NA', 'PUP', 'DNR', 'COV', 'DNP', 'O', 'SUSPENSION', 'INJURY_RESERVE']);

function lmGameFrac() {
  const now = Date.now(), byTeam = {};
  for (const g of S.nflGames) { const f = mnmRemainingFrac(g, now); byTeam[g.home] = f; byTeam[g.away] = f; }
  return byTeam;
}
// {team: 'pre' | 'in' | 'post'} — 'in' is "playing now", anything but 'pre' locks a slot.
function lmGameStates() {
  const out = {};
  for (const g of S.nflGames || []) { out[g.home] = g.state || null; out[g.away] = g.state || null; }
  return out;
}
const lmIsOut = s => LM_OUT.has(String(s || '').toUpperCase());

// The per-league context every line in a side is priced with.
function lmCtx(r, fracs) {
  const lg = r.league;
  const isEspn = lg.source === 'espn';
  const scoring = isEspn ? { ...MNM_KDEF_DEFAULT, ...(r.scoring || {}) } : (lg.scoring_settings || {});
  return { lg, isEspn, scoring, fracs, states: lmGameStates(),
           sleeperPts: pid => S.mnmProj?.[pid] ? mnmScore(S.mnmProj[pid], scoring) : 0 };
}

// A line's game state → live / locked. A player whose game we can't find but who
// has points is treated as locked: he has played, whatever the schedule says.
function lmLockOf(c, team, pts) {
  const st = team ? c.states[team] : null;
  return { live: st === 'in' ? true : st ? false : undefined, locked: st === 'in' || st === 'post' || (!st && !!pts) };
}

// One ESPN line (from espnLineOf) priced: ESPN's own projection, already in league
// scoring, falling back to Sleeper's numbers for a player ESPN published nothing on.
function lmEspnLine(c, p, slot) {
  const team = p.pid ? (S.playerMap[p.pid]?.team || p.team) : p.team;
  const f = c.fracs[team] ?? c.fracs[p.team] ?? 0;
  const lk = lmLockOf(c, team, p.pts);
  return {
    ...lmLine({ pid: p.pid, name: p.name, pts: p.pts, pos: p.pos, proj: p.proj ?? (p.pid ? c.sleeperPts(p.pid) : 0),
                f, out: lmIsOut(p.inj), live: lk.live }),
    slot, team, inj: p.inj || null, locked: lk.locked, slotId: p.slotId,
  };
}
// One Sleeper player priced under this league's scoring.
function lmSleeperLine(c, m, pid, slot, idx) {
  const pl = S.playerMap[pid];
  const pts = m.players_points?.[pid] || 0;
  const lk = lmLockOf(c, pl?.team, pts);
  return {
    ...lmLine({ pid, name: mnmName(pid), pts, pos: pl?.position, poss: pl?.fantasy_positions, proj: c.sleeperPts(pid),
                f: c.fracs[pl?.team] ?? 0, out: lmIsOut(pl?.injury_status), live: lk.live }),
    slot, idx, team: pl?.team || null, inj: pl?.injury_status || null, locked: lk.locked,
  };
}

// One side as it's set right now. ESPN's line is already priced by ESPN; Sleeper's
// starters (or whole roster, for best ball) are priced from Sleeper's projection
// under this league's scoring.
function lmSide(m, r, fracs) {
  const c = lmCtx(r, fracs);
  const { lg } = c;
  const bestBall = lg.settings?.best_ball === 1;

  // Slot, team and injury ride along on each line for the click-in lineup view.
  const slotsOf = (lg.roster_positions || []).filter(s => !['BN', 'IR', 'TAXI'].includes(s));
  const empties = [];
  const lines = m.line
    ? [...m.line]
        .sort((a, b) => lmEspnSlotRank(a.slotId) - lmEspnSlotRank(b.slotId))
        .map(p => lmEspnLine(c, p, LM_ESPN_SLOT[p.slotId] || p.pos || ''))
    : ((bestBall ? m.players : m.starters) || []).map((pid, i) => {
        const slot = bestBall ? null : (LM_SLOT_LABEL[slotsOf[i]] || slotsOf[i] || '');
        if (!pid || pid === '0') { if (!bestBall) empties.push({ idx: i, slot }); return null; }
        const ln = lmSleeperLine(c, m, pid, slot, i);
        if (slot == null) ln.slot = S.playerMap[pid]?.position || '';
        return ln;
      }).filter(Boolean);
  const side = lmProjectSide({ lines, now: m.custom_points ?? m.points ?? 0, bestBall, rosterPositions: lg.roster_positions });
  // A cached older /matchup-tracker.js doesn't return these; the lineup view needs them.
  side.lines = side.lines || lines;
  side.counted = side.counted || (bestBall ? lmBestLineup(lines, lg.roster_positions) : lines);
  side.empties = empties;
  side.bestBall = bestBall;
  return side;
}

// ESPN lineupSlotId → the positions it takes.
const LM_ESPN_ELIG = { 0: ['QB'], 2: ['RB'], 3: ['RB', 'WR'], 4: ['WR'], 5: ['WR', 'TE'], 6: ['TE'],
  7: ['QB', 'RB', 'WR', 'TE'], 23: ['RB', 'WR', 'TE'], 16: ['DEF'], 17: ['K'],
  8: ['DL'], 9: ['DL'], 11: ['DL'], 10: ['LB'], 12: ['DB'], 13: ['DB'], 14: ['DB'], 15: ['DL', 'LB', 'DB'] };

// The side as it WOULD be with the best lineup this manager can still set, by
// projected final: locked players stay, everyone else (bench included) competes
// for the open slots. Same shape as lmSide, every line carrying `idx` so the
// lineup view lays it out by slot; a player who isn't starting now is `swapIn`.
// `unavail` (Set of pids) = IR / taxi on a Sleeper roster, never startable.
// Best ball already scores its optimal lineup, so it returns null (= use lmSide).
function lmOptimalSide(m, r, fracs, unavail) {
  const c = lmCtx(r, fracs);
  const { lg } = c;
  if (lg.settings?.best_ball === 1) return null;
  const now = m.custom_points ?? m.points ?? 0;
  let slots, bench;
  if (m.line) {
    const cur = [...m.line].sort((a, b) => lmEspnSlotRank(a.slotId) - lmEspnSlotRank(b.slotId))
      .map(p => lmEspnLine(c, p, LM_ESPN_SLOT[p.slotId] || p.pos || ''));
    slots = cur.map(l => ({ elig: LM_ESPN_ELIG[l.slotId] || [l.pos], cur: l, label: l.slot }));
    bench = (m.bench || []).map(p => lmEspnLine(c, p, 'BN'));
  } else {
    const slotsOf = (lg.roster_positions || []).filter(s => !['BN', 'IR', 'TAXI'].includes(s));
    const starters = m.starters || [];
    const inLineup = new Set(starters.filter(p => p && p !== '0'));
    slots = slotsOf.map((s, i) => {
      const pid = starters[i];
      const label = LM_SLOT_LABEL[s] || s;
      return { elig: SLOT_ELIG[s] || [lmPosNorm(s)], label,
               cur: pid && pid !== '0' ? lmSleeperLine(c, m, pid, label, i) : null };
    });
    bench = (m.players || []).filter(p => p && p !== '0' && !inLineup.has(p) && !unavail?.has(p))
      .map(pid => lmSleeperLine(c, m, pid, 'BN', null));
  }
  const filled = lmFillOptimal(slots, bench);
  const curPids = new Set(slots.map(s => s.cur && (s.cur.pid || s.cur.name)).filter(Boolean));
  const empties = [];
  const lines = [];
  filled.forEach((l, i) => {
    if (!l) { empties.push({ idx: i, slot: slots[i].label }); return; }
    lines.push({ ...l, idx: i, slot: slots[i].label, swapIn: !curPids.has(l.pid || l.name) });
  });
  // The platform's total is the current starters' points. Anyone moved out was
  // unlocked, so hadn't played — but a no-game starter with a stat correction
  // could carry points; take those off so the total matches the new lineup.
  const kept = new Set(lines.map(l => l.pid || l.name));
  const dropped = slots.reduce((t, s) => t + (s.cur && !kept.has(s.cur.pid || s.cur.name) ? s.cur.pts : 0), 0);
  const side = lmProjectSide({ lines, now: now - dropped + lines.reduce((t, l) => t + (l.swapIn ? l.pts : 0), 0), bestBall: false });
  side.lines = side.lines || lines;
  side.counted = side.counted || lines;
  side.empties = empties;
  side.bestBall = false;
  side.optimal = true;
  side.swaps = lines.filter(l => l.swapIn).length;
  return side;
}
const lmPosNorm = s => ({ DE: 'DL', DT: 'DL', CB: 'DB', S: 'DB', DST: 'DEF' })[String(s).toUpperCase()] || String(s).toUpperCase();

const lmEspnSlotRank = id => { const i = LM_ESPN_ORDER.indexOf(Number(id)); return i < 0 ? 99 : i; };

// ── Root scores, full week or adjusted ────────────────────────────────────────
// Once only Sunday night / Monday games are left, the score can count just the matchups
// a player can still change (lmAdjustedRoots). One switch, saved in this browser and
// shared by Root For Me and the Scoreboard, so the two never show different numbers.
function lmAdjAvailable() {
  return typeof lmLateWeek === 'function' && !!S.mnmProj && lmLateWeek(S.nflGames, g => mnmRemainingFrac(g, Date.now()));
}
function lmAdjWanted() { try { return localStorage.getItem('rfm_adjusted') !== '0'; } catch { return true; } }
function lmAdjSet(on) { try { localStorage.setItem('rfm_adjusted', on ? '1' : '0'); } catch {} }
const lmAdjOn = () => lmAdjWanted() && lmAdjAvailable();

function lmRootsNow(results, prefs) {
  const full = lmRootScores(results, prefs);
  if (!lmAdjOn()) return full;
  const fracs = lmGameFrac();
  // No matchup_id = no opponent this week (points-only), so there's no game to swing.
  const adj = lmAdjustedRoots(results, prefs, r => ({
    my: lmSide(r.myMatchup, r, fracs),
    opp: r.oppMatchup && r.myMatchup.matchup_id !== null ? lmSide(r.oppMatchup, r, fracs) : null,
  }));
  return { ...full, ...adj };
}
