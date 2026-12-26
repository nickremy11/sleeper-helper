// ── Playoff title odds and expected $ (League Summaries + the Scoreboard) ─────
// Not pure: reads the host's globals S (leagues, leagueDetails, players, nflState,
// userId, auth, and league-matchups.js's fields), LS (leagueData, brackets, live) and
// ROI (app/roi.js), plus api() / mapLimit(). A league's entry in LS.leagueData needs
// myRosterId, playoffTeams, rosterStats, and `_espn` for an ESPN league. LS.redraw is
// the host's "numbers changed" hook. Load after league-engine, matchup-tracker,
// league-matchups and miracle.

function lsIsGuillotine(lgId) {
  return S.leagueDetails[lgId]?.settings?.type === 3;
}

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

// Regular-season-length lookup shared by lsRestoreOddsCache/lsSimulateAllLeagues —
// Sleeper: detail.settings.playoff_week_start - 1. ESPN: settings.scheduleSettings.
// matchupPeriodCount is already the regular-season week count directly (no -1).
function lsRegularSeasonWeeks(lg, d, detail) {
  return lg.source === 'espn'
    ? (d?._espn?.settings?.scheduleSettings?.matchupPeriodCount ?? 14)
    : (detail?.settings?.playoff_week_start ?? 15) - 1;
}

// ── Expected championships (Weekly Recap → Title Chase) ─────────────────────
// Once a league's bracket is live, my title odds come from walking its
// winners_bracket (bracketPlaceOdds, league-engine.js). Three ways to price a game:
//   coin   — every game a coin flip
//   active — the round being played live, coin flips after it
//   proj   — the round being played live, projections for every later one
// Live is the Scoreboard's win % (see "This week, live" below); with no live read it
// falls back to projections. A later round's projection is each roster's best lineup for
// that week (`d.pp.rows`, which Playoff Power builds), as a normal margin. Sleeper, MFL
// and Yahoo publish a bracket; ESPN's is built from its schedule (espnWinnersBracket).
// Points-only / big-pool leagues have none.
const LS_TITLE_MODES = [['coin', '50/50 every game'], ['active', 'Live now, then 50/50'], ['proj', 'Live now, then projections']];
const LS_BRACKET_TTL = 3 * 60 * 1000;

function lsTitleMode() {
  if (LS.titleMode) return LS.titleMode;
  let m = null; try { m = localStorage.getItem('ls_title_mode'); } catch (_) {}
  return (LS.titleMode = LS_TITLE_MODES.some(x => x[0] === m) ? m : 'active');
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

// ── This week, live ───────────────────────────────────────────────────────────
// LS.live = {week, at, rows: {lgId: fetchLeagueMatchup() row}, fracs, sides}: the
// Scoreboard's own read of the week. Every side is priced by lmSide and every game by
// lmEvaluate, so a game's odds here ARE the Scoreboard's win % for it.
function lsSetLive(week, results, asked = []) {
  const ok = S.nflGames?.length && S.mnmProj;   // without both, every game would read as over
  LS.live = { week: Number(week), at: Date.now(), ok: !!ok, sides: {}, fracs: ok ? lmGameFrac() : {},
    rows: Object.fromEntries((ok ? results : []).map(r => [r.league.league_id, r])) };
  LS.live.missed = asked.filter(id => !LS.live.rows[id] && LM_ESPN_WEEK[id]?.week !== LS.live.week).length;
}
function lsLiveSide(lgId, rid) {
  const L = LS.live, r = L?.rows[lgId], key = lgId + '|' + rid;
  if (key in (L?.sides || {})) return L.sides[key];
  const m = r ? (r.league.source === 'espn' ? r.sideOf?.(Number(rid)) : (r.allMatchups || []).find(x => Number(x.roster_id) === Number(rid)))
    : lgId.startsWith('espn_') ? L?.ok && LM_ESPN_WEEK[lgId]?.week === L.week && LM_ESPN_WEEK[lgId].sideOf(Number(rid)) : null;
  const row = r || (m && LM_ESPN_WEEK[lgId]);
  const side = m ? lmSide(m, row, L.fracs) : null;
  if (L) L.sides[key] = side;
  return side;
}

// One team's score for a whole round → {proj, sd, done} or null. The week being played
// is live, an earlier week of a two-week round is what was scored, a later one is the
// best lineup by projections (Playoff Power's rows).
function lsRoundSide(lg, d, rid, weeks, useLive = true) {
  const now = LS.live?.week ?? lsNowWeek();
  let proj = 0, v = 0, done = true, n = 0;
  for (const w of weeks || []) {
    const s = useLive && w === LS.live?.week ? lsLiveSide(lg.league_id, rid) : null;
    if (s) { proj += s.proj; v += s.sd ** 2; done = done && s.done; n++; continue; }
    const was = w < now && d.poRows?.[w]?.find(x => Number(x.rid) === Number(rid));
    if (was) { proj += was.pts; n++; continue; }
    const i = d.pp?.weeks?.indexOf(w) ?? -1;
    const p = i >= 0 ? d.pp.rows?.find(x => Number(x.rid) === Number(rid))?.weeks[i] : null;
    done = false;
    if (p) { proj += p.mu; v += p.sigma ** 2; n++; }
  }
  return n ? { proj, sd: Math.sqrt(v), maxSd: 0, done } : null;
}

// P(a beats b) in a round → {p, final} or null when it can't be priced.
function lsRoundWin(lg, d, a, b, weeks) {
  let x = lsRoundSide(lg, d, a, weeks), y = lsRoundSide(lg, d, b, weeks);
  // Nobody has a lineup in yet (the Scoreboard skips that game too): go by projections.
  if (x && y && !x.proj && !y.proj) { x = lsRoundSide(lg, d, a, weeks, false); y = lsRoundSide(lg, d, b, weeks, false); }
  return x && y ? lmEvaluate(x, y) : null;
}

// My title odds in one league → {p, second, third, alive, made (I'm in the bracket), round} or null (no bracket to read).
function lsTitleOddsFor(lg, mode) {
  const d = LS.leagueData[lg.league_id], detail = S.leagueDetails[lg.league_id];
  const bracket = LS.brackets?.[lg.league_id]?.data;
  if (!d || !bracket || bracketRosterIds(bracket).size < 2 || d.myRosterId == null) return null;
  const roundWeeks = lsRoundWeeks(lg, d, detail);
  const active = bracketActiveRound(bracket);
  const pWin = (a, b, round) => {
    const g = lsRoundWin(lg, d, a, b, roundWeeks[round - 1]);
    if (g?.final) return g.p;   // played out; the bracket just hasn't been marked yet
    if (mode === 'coin' || (mode === 'active' && round !== active)) return 0.5;
    return g ? g.p : 0.5;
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
    await mapLimit(lsMoneyTodo(), 8, async ({ lg, key, l, s }) => {
      let f = null;   // null = tried and couldn't be read
      try {
        const id = S.leagueDetails[lg.league_id]?._espnId;
        f = lg.source === 'espn'
          ? roiEspnFacts(await roiEspnRead(id, ROI.cur, true), S.espnSettings?.swid, ROI.cur, ROI.cur, roiPrizeOf(l))
          : await roiSleeperFacts(S.leagueDetails[lg.league_id], s.auto_facts, roiPrizeOf(l));
      } catch (_) {}
      LS.roiFacts[key] = f;
    });
  } catch (e) { LS.moneyErr = Date.now(); console.warn('[expected $]', e); }
  LS.moneyLoading = false;
  LS.redraw?.();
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
