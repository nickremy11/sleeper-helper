// Commish's Corner — the dues ledger engine (pure, no DOM). The page is
// commishcorner.ffhistorian.com; tests: tests/commish-dues.test.js.
//
// One ledger per league, saved to the account:
//   { v: 1,
//     start:    2026,              // first season tracked
//     settings: {ahead, picks},    // null until the commissioner picks (then the preset stops applying)
//     paid:     {"2026:3": ts},    // season:rosterId marked paid
//     traded:   {"2028:1:3": 7} }  // season:round:rosterId → who got that team's own pick
//
// What is OWED is never stored: it's worked out from those facts, so changing a
// setting recalculates the grid. `traded` only ever grows — a team that trades
// its pick away stays flagged even if the pick later comes back.

// ahead: 0 = dues are paid for the current season, 1 = a season in advance.
const CD_AHEAD = [[0, 'Current season'], [1, 'One season ahead']];
// Which traded-away picks make that season's dues payable.
const CD_PICKS = [['all', 'Any pick'], ['1', '1sts only'], ['12', '1sts and 2nds'], ['none', 'No picks']];
const CD_YEARS_AHEAD = 3;   // how far out future picks can be traded

// The starting settings. byLaws is the league's merged by-laws answers, or null
// when the generator has never been used for this league.
function cdPreset(byLaws) {
  if (!byLaws) return { ahead: 0, picks: 'all' };
  return { ahead: byLaws.prepay ? 1 : 0, picks: byLaws.pickDues === 'none' ? 'none' : 'all' };
}
const cdSettings = (data, byLaws) => data?.settings || cdPreset(byLaws);

const cdRoundCounts = (picks, round) =>
  picks === 'all' ? true : picks === '1' ? round === 1 : picks === '12' ? round <= 2 : false;

// A ledger for a league: the saved one, or a new one starting this season.
function cdLedger(saved, season) {
  return { v: 1, start: Number(saved?.start) || Number(season), settings: saved?.settings || null,
    paid: { ...(saved?.paid || {}) }, traded: { ...(saved?.traded || {}) } };
}

// Remember every pick that is away from its original team. tradedPicks is
// Sleeper's /traded_picks (roster_id = original team, owner_id = holder now).
// Mutates data; returns true when something changed and needs saving.
function cdRecordTrades(data, tradedPicks, season) {
  let changed = false;
  for (const tp of tradedPicks || []) {
    const yr = Number(tp.season);
    if (!(yr >= Number(season)) || String(tp.owner_id) === String(tp.roster_id)) continue;
    const key = `${yr}:${tp.round}:${tp.roster_id}`;
    if (data.traded[key] === tp.owner_id) continue;
    data.traded[key] = tp.owner_id;
    changed = true;
  }
  return changed;
}

// → {seasons: [2026, …], cells: {rid: {season: {state, rounds}}}}
//   state: 'paid' | 'owed' | 'none' (nothing due yet)
//   rounds: the traded-away rounds that count that season, [{round, to}]
function cdGrid({ data, settings, season, rosterIds, pickTrading }) {
  const cur = Number(season), start = Number(data.start) || cur;
  const baseTo = cur + (settings.ahead ? 1 : 0);
  const flags = {};
  let last = Math.max(baseTo, pickTrading && settings.picks !== 'none' ? cur + CD_YEARS_AHEAD : 0);
  for (const [key, to] of Object.entries(data.traded)) {
    const [yr, round, rid] = key.split(':').map(Number);
    if (!cdRoundCounts(settings.picks, round)) continue;
    (flags[`${yr}:${rid}`] = flags[`${yr}:${rid}`] || []).push({ round, to });
    last = Math.max(last, yr);
  }
  for (const key of Object.keys(data.paid)) last = Math.max(last, Number(key.split(':')[0]));
  const seasons = [];
  for (let y = Math.min(start, cur); y <= last; y++) seasons.push(y);
  const cells = {};
  for (const rid of rosterIds) {
    cells[rid] = {};
    for (const y of seasons) {
      const rounds = (flags[`${y}:${rid}`] || []).sort((a, b) => a.round - b.round);
      const due = (y >= start && y <= baseTo) || rounds.length > 0;
      cells[rid][y] = { state: data.paid[`${y}:${rid}`] ? 'paid' : due ? 'owed' : 'none', rounds };
    }
  }
  return { seasons, cells };
}

// Click a box: paid ↔ not paid. A season with nothing due can be paid early.
function cdTogglePaid(data, season, rid, now = Date.now()) {
  const key = `${season}:${rid}`;
  if (data.paid[key]) delete data.paid[key]; else data.paid[key] = now;
}

const cdOrd = n => { const s = ['th', 'st', 'nd', 'rd'], v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); };
const cdRoundsText = rounds => rounds.length ? `traded ${rounds.map(r => cdOrd(r.round)).join(', ')}` : '';

// The league-chat message. teams: [{rid, name}], amount: dues per season or 0.
function cdChatText(leagueName, grid, teams, amount = 0) {
  const lines = [`Dues owed — ${leagueName}`];
  for (const t of teams) {
    const owed = grid.seasons.filter(y => grid.cells[t.rid]?.[y]?.state === 'owed');
    if (!owed.length) continue;
    const bits = owed.map(y => {
      const why = cdRoundsText(grid.cells[t.rid][y].rounds);
      return why ? `${y} (${why})` : String(y);
    });
    lines.push(`• ${t.name}: ${bits.join(', ')}${amount ? ` — $${amount * owed.length}` : ''}`);
  }
  if (lines.length === 1) lines.push('Everyone is paid up. 👍');
  return lines.join('\n');
}

const cdApi = { CD_AHEAD, CD_PICKS, cdPreset, cdSettings, cdRoundCounts, cdLedger, cdRecordTrades,
  cdGrid, cdTogglePaid, cdRoundsText, cdChatText };
if (typeof module !== 'undefined' && module.exports) module.exports = cdApi;
