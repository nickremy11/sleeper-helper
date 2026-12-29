// The small set of helpers every page on every site can load, including My Ranks
// (cross-origin, the same way it loads shared-auth.js). Load it first.

// API roots. A page on the helper host calls the Worker same-origin; every other
// host (the apex site, My Ranks, local files) has to name it.
const SH_API = (location.hostname === 'helper.ffhistorian.com' || /(^|\.)sleeper-helper\.pages\.dev$/.test(location.hostname))
  ? '/api'
  : 'https://helper.ffhistorian.com/api';
const MYRANKS_API = 'https://myranks.ffhistorian.com';

// ── Naming a team: USERNAME first, team name second ────────────────────────
// Site-wide rule (Dec 2026): a team is shown as its manager's username; the team
// name, when there is one and it says something different, rides along second.
// ESPN is the exception: TEAM name first, owner second (shTeamNames / shEspnLabel).
// Only one known → that one. Every page that names a team goes through these.
// The helpers below are (first, second, fallback).
function shOwnerName(username, teamName, fallback = '') {
  return String(username || '').trim() || String(teamName || '').trim() || fallback;
}
// The secondary line: the team name, only when it isn't already the primary.
function shOwnerSub(username, teamName) {
  const n = shOwnerName(username, teamName), t = String(teamName || '').trim();
  return t && t !== n ? t : '';
}
// Both on one line, for places with room for only one: "username (Team Name)".
function shOwnerLabel(username, teamName, fallback = '') {
  const n = shOwnerName(username, teamName, fallback), t = shOwnerSub(username, teamName);
  return t ? `${n} (${t})` : n;
}
// A Sleeper /users row → [username, team name].
const shSleeperUserNames = u => [u?.display_name || u?.username || '', u?.metadata?.team_name || ''];
// ESPN has no username; the owner's ESPN display name (members[], by
// team.primaryOwner) is the closest thing. Needs the mTeam view.
function shEspnOwner(res, team) {
  const id = String(team?.primaryOwner || (team?.owners || [])[0] || '').toUpperCase();
  const m = id && (res?.members || []).find(x => String(x.id || '').toUpperCase() === id);
  return m ? (m.displayName || `${m.firstName || ''} ${m.lastName || ''}`.trim()) : '';
}
const shEspnTeamName = t => t?.name || [t?.location, t?.nickname].filter(Boolean).join(' ');
// An ESPN team on one line: "Team Name (owner)".
const shEspnLabel = (res, team, fallback = '') => shOwnerLabel(shEspnTeamName(team), shEspnOwner(res, team), fallback);
// A loaded {ownerName, teamName, espn?} team → [first, second], to spread into the helpers above.
const shTeamNames = t => t.espn ? [t.teamName, t.ownerName] : [t.ownerName, t.teamName];

// This account's MFL leagues for a season, straight from the saved list (no MFL
// reads), as [{league_id: 'mfl_{year}_{id}', name}]. For league pickers.
async function shMflLeagueList(season) {
  try {
    const r = await fetch(`${SH_API}/mfl/settings`, { credentials: 'include' });
    if (!r.ok) return [];
    const d = await r.json();
    const hidden = new Set(d.hidden || []);
    const yr = parseInt(season, 10) || Math.max(0, ...(d.leagues || []).map(l => +l.year));
    return (d.leagues || []).filter(l => +l.year === yr && !hidden.has(`${l.year}_${l.id}`))
      .map(l => ({ league_id: `mfl_${l.year}_${l.id}`, name: l.name || `MFL ${l.id}` }));
  } catch { return []; }
}

// The same for Yahoo (no Yahoo reads — the saved list from the last discovery).
async function shYahooLeagueList(season) {
  try {
    const r = await fetch(`${SH_API}/yahoo/settings`, { credentials: 'include' });
    if (!r.ok) return [];
    const d = await r.json();
    if (!d.connected) return [];
    const hidden = new Set(d.hidden || []);
    const yr = parseInt(season, 10) || Math.max(0, ...(d.leagues || []).map(l => +l.season));
    return (d.leagues || []).filter(l => +l.season === yr && !hidden.has(`${l.season}_${l.id}`))
      .map(l => ({ league_id: `yh_${l.season}_${l.id}`, name: l.name || `Yahoo ${l.id}` }));
  } catch { return []; }
}

// Yahoo's API terms: any page showing Yahoo data says "Fantasy data provided by
// Yahoo Fantasy" and links back. Call it whenever Yahoo data lands on a page; it
// adds the line once, at the bottom of the page.
function shYahooAttribution() {
  if (document.getElementById('sh-yahoo-attr')) return;
  const el = document.createElement('div');
  el.id = 'sh-yahoo-attr';
  el.style.cssText = 'text-align:center;font-size:0.7rem;padding:14px 16px 22px;color:var(--brown-light,#6b6b6b);';
  el.innerHTML = 'Fantasy data provided by <a href="https://football.fantasysports.yahoo.com/" target="_blank" rel="noopener" style="color:inherit;text-decoration:underline;">Yahoo Fantasy</a>';
  document.body.appendChild(el);
}

function esc(s) {
  return String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}
// A value as a JS argument inside an on*="…" attribute, safe for any text
// ("Nick's Team"). esc() alone isn't: the browser decodes the attribute first.
function jsArg(v) { return esc(JSON.stringify(v ?? '')); }
function errHtml(e) { return `<div class="err-state">Error: ${esc(e.message)}</div>`; }
function loading(msg = 'Loading…') { return `<div class="loading-state"><div class="spinner"></div>${esc(msg)}</div>`; }

// ── Player names ────────────────────────────────────────────────────────────

// Manual aliases for players whose commonly-used name differs from Sleeper's own
// full_name (nicknames, not punctuation — normName() handles that first). Keys and
// values are pre-normalized. Add entries here as new mismatches surface.
const NAME_ALIASES = {
  'kenneth gainwell': 'kenny gainwell',
  'nicholas singleton': 'nick singleton',
  'nicolas singleton': 'nick singleton',   // devy sheet spelling

  'bam knight': 'zonovan knight',
  'andres borregales': 'andy borregales',     // ESPN / ranking sheets use his full first name
  'jacory croskey merr': 'jacory croskey merritt',   // ranking-sheet image cuts the name off
};

// Normalize a player name for matching across sources: lowercase, accents folded,
// a hyphen becomes a space ("Amon-Ra" = "Amon Ra"), all other punctuation dropped
// ("St." = "St", "C.J." = "CJ", "Tre'" = "Tre"), a trailing Jr/Sr/II-V dropped, then
// known aliases applied. Both a name→id index and every lookup against it MUST go
// through this. Checked against Sleeper's full player list: the hyphen rule
// creates no new name collisions.
function normName(s) {
  const key = (s || '')
    .toLowerCase()
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/-/g, ' ')
    .replace(/[^a-z0-9 ]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\s+(jr|sr|ii|iii|iv|v)$/, '');
  return NAME_ALIASES[key] || key;
}

// ── CSV ─────────────────────────────────────────────────────────────────────

// Rows of raw cells: quoted fields (commas and newlines inside them), "" escapes,
// CRLF and a UTF-8 BOM all handled.
function csvRows(text) {
  const rows = [];
  let row = [], cell = '', q = false;
  const t = String(text || '').replace(/^﻿/, '');
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (q) {
      if (c === '"') { if (t[i + 1] === '"') { cell += '"'; i++; } else q = false; }
      else cell += c;
    }
    else if (c === '"')  q = true;
    else if (c === ',')  { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (c !== '\r') cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

// The same rows with every cell trimmed and blank rows dropped.
function csvTable(text) {
  return csvRows(text).map(r => r.map(c => c.trim())).filter(r => r.some(Boolean));
}

// ── Ranking sheets (CSV) ────────────────────────────────────────────────────
//
// ONE reader for every "upload your rankings" box on every site: the Lineups
// tab's flat list, Waivers' vs Rankings, the Draft Tracker and My Ranks. A sheet
// needs only a PLAYER NAME column and a RANK (or TIER) column; everything else
// is optional. Columns are found by header text in any order, and the header
// row may sit below a title row or two. Pages say what they need through
// `opts` and show `rankSheetHelpHtml()` so the requirement reads the same everywhere.

// Header spellings per field, compared lowercased with everything but a–z / 0–9
// removed ("Pos. Rank" → "posrank"). Order matters for the contains-pass below:
// posRank must be tried before rank, adp before rank.
const RANK_SHEET_FIELDS = {
  name:    { label: 'Player',        exact: ['player', 'name', 'playername', 'fullname', 'players'],          has: ['player', 'name'] },
  posRank: { label: 'Pos rank',      exact: ['posrank', 'positionrank', 'positionalrank', 'posrk', 'prk'],    has: ['posrank', 'positionrank', 'positionalrank', 'posrk'] },
  adp:     { label: 'ADP',           exact: ['adp', 'avgpick', 'averagedraftposition'],                       has: ['adp'] },
  rank:    { label: 'Rank',          exact: ['rank', 'rk', 'overall', 'overallrank', 'ovr', 'ovrrank', 'ecr', 'ranking', 'no', 'num', '#'], has: ['rank', 'overall'] },
  tier:    { label: 'Tier',          exact: ['tier', 'tiers', 'tiernum', 'tierlevel'],                        has: ['tier'] },
  pos:     { label: 'Position',      exact: ['pos', 'position', 'postion', 'positions'],                      has: ['position'] },
  team:    { label: 'Team',          exact: ['team', 'tm', 'nflteam', 'proteam', 'nfl'],                      has: ['team'] },
  opp:     { label: 'Opponent',      exact: ['opp', 'opponent', 'vs', 'versus'],                              has: ['opponent'] },
  value:   { label: 'Value',         exact: ['value', 'val', 'myvalue', 'tradevalue', 'dynastyvalue', 'redraftvalue', 'customvalue'], has: ['value'] },
  bye:     { label: 'Bye',           exact: ['bye', 'byeweek', 'byewk'],                                      has: ['bye'] },
  ppg:     { label: 'PPG',           exact: ['ppg', 'pointspergame', 'fppg'],                                 has: ['ppg'] },
  proj:    { label: 'Projection',    exact: ['proj', 'projection', 'projpts', 'projected', 'projectedpoints', 'fpts'], has: ['proj'] },
  id:      { label: 'Sleeper ID',    exact: ['sleeperid', 'playerid', 'id', 'sleeperplayerid'],               has: ['sleeperid'] },
  target:  { label: 'Target',        exact: ['target', 'targets', 'targeted'],                                has: [] },
};

const RANK_SHEET_TEAMS = new Set(('ARI ATL BAL BUF CAR CHI CIN CLE DAL DEN DET GB HOU IND JAX JAC KC LV LAC LAR LA ' +
  'MIA MIN NE NO NYG NYJ PHI PIT SF SEA TB TEN WAS WSH OAK SD STL FA').split(' '));
const RANK_SHEET_POS = { QB: 'QB', RB: 'RB', HB: 'RB', FB: 'RB', WR: 'WR', TE: 'TE', K: 'K', PK: 'K',
  DEF: 'DEF', DST: 'DEF', 'D/ST': 'DEF', DS: 'DEF', D: 'DEF', DL: 'DL', DE: 'DL', DT: 'DL', LB: 'LB',
  DB: 'DB', CB: 'DB', S: 'DB', FS: 'DB', SS: 'DB' };

function rankSheetPos(s) {
  const k = String(s || '').trim().toUpperCase().replace(/[^A-Z/]/g, '');
  return RANK_SHEET_POS[k] || RANK_SHEET_POS[k.replace('/', '')] || '';
}
function rankSheetNum(s) {
  const t = String(s ?? '').replace(/[$,\s]/g, '').replace(/\.$/, '');
  if (!t) return null;
  const n = parseFloat(t);
  return isFinite(n) ? n : null;
}
const rankSheetNorm = h => String(h || '').toLowerCase().replace(/[^a-z0-9#]/g, '');

// A header row → {field: columnIndex}. Exact spellings first, then "contains"
// ("Overall Rank (Half PPR)" → rank) for whatever is still unclaimed.
function rankSheetColumns(cells) {
  const norm = cells.map(rankSheetNorm);
  const col = {}, used = new Set();
  for (const [f, spec] of Object.entries(RANK_SHEET_FIELDS)) {
    const i = norm.findIndex((h, j) => !used.has(j) && spec.exact.includes(h));
    if (i >= 0) { col[f] = i; used.add(i); }
  }
  for (const [f, spec] of Object.entries(RANK_SHEET_FIELDS)) {
    if (col[f] !== undefined) continue;
    const i = norm.findIndex((h, j) => !used.has(j) && h && spec.has.some(w => h.includes(w)));
    if (i >= 0) { col[f] = i; used.add(i); }
  }
  // Typos last ("Postion", "Rnak"): one edit, or a third of the word for long ones.
  for (const [f, spec] of Object.entries(RANK_SHEET_FIELDS)) {
    if (col[f] !== undefined) continue;
    let best = -1, bestD = Infinity;
    norm.forEach((h, j) => {
      if (used.has(j) || h.length < 3) return;
      for (const w of spec.exact) {
        if (w.length < 3) continue;
        const d = rankSheetDist(h, w);
        if (d <= Math.max(1, Math.floor(w.length / 3)) && d < bestD) { bestD = d; best = j; }
      }
    });
    if (best >= 0) { col[f] = best; used.add(best); }
  }
  return col;
}

// Edit distance, a swap of two neighbouring letters counting as one edit.
function rankSheetDist(a, b) {
  const m = a.length, n = b.length;
  const d = Array.from({ length: m + 1 }, (_, i) => [i, ...Array(n).fill(0)]);
  for (let j = 1; j <= n; j++) d[0][j] = j;
  for (let i = 1; i <= m; i++) for (let j = 1; j <= n; j++) {
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
  }
  return d[m][n];
}

// "Josh Allen (BUF - QB)", "Josh Allen, BUF", "Josh Allen BUF QB" → the name, plus
// any team / position the cell carried.
function rankSheetSplitName(raw) {
  let name = String(raw || '').trim(), team = '', pos = '';
  const take = tok => {
    const t = tok.toUpperCase();
    if (!team && RANK_SHEET_TEAMS.has(t)) { team = t; return true; }
    const p = rankSheetPos(t.replace(/\d+$/, ''));
    if (!pos && p && t.length <= 4 && t !== 'D' && t !== 'S') { pos = p; return true; }
    return false;
  };
  const paren = name.match(/^(.*?)\s*[(\[]([^)\]]*)[)\]]\s*$/);
  if (paren) { name = paren[1]; paren[2].split(/[\s,\-/|]+/).filter(Boolean).forEach(take); }
  const comma = name.match(/^([^,|]+)[,|]\s*(.+)$/);
  if (comma && comma[2].split(/[\s,\-/|]+/).filter(Boolean).every(take)) name = comma[1];
  // Trailing bare codes ("Josh Allen BUF QB") — only ALL-CAPS tokens, so a real
  // surname like "Will Dissly" never loses a word.
  const words = name.split(/\s+/);
  while (words.length > 2 && /^[A-Z]{1,4}\d*$/.test(words[words.length - 1]) && take(words[words.length - 1])) words.pop();
  return { name: words.join(' ').trim(), team, pos };
}

// text → {rows, cols, headers, unused, rankFrom, warnings}.
//   rows: [{line, name, rank, pos, posRank, team, tier, opp, value, bye, ppg, proj, adp, id, target}]
//   cols: {field: header text as written} for every column that was used
//   rankFrom: 'column' | 'tier' | 'order' — where each row's rank came from
// opts.requireRank: 'rank' (needs a rank column), 'rankOrTier' (default) or
//   'none' (row order is fine). A one-column file (just names) is always read
//   as a list in rank order.
// Throws an Error whose message says what was missing and what WAS found.
function rankSheetParse(text, opts = {}) {
  const need = opts.requireRank || 'rankOrTier';
  const table = csvTable(text);
  if (!table.length) throw new Error('The file is empty.');

  // Plain list: one name per line, optionally "1. Name".
  if (table.every(r => r.length === 1)) {
    const rows = [];
    for (const [i, r] of table.entries()) {
      const m = r[0].match(/^(\d+)[.):\s]+(.+)$/);
      const sp = rankSheetSplitName(m ? m[2] : r[0]);
      if (!sp.name || (i === 0 && /^(player|name|players|rank)s?$/i.test(sp.name))) continue;
      rows.push({ line: i + 1, name: sp.name, rank: m ? +m[1] : rows.length + 1, pos: sp.pos, team: sp.team,
                  posRank: null, tier: null, opp: '', value: null, bye: '', ppg: null, proj: null, adp: null, id: '', target: false });
    }
    if (!rows.length) throw new Error('No player names found.');
    return { rows, cols: { name: '(one name per line)' }, headers: [], unused: [], rankFrom: 'order',
             warnings: ['No columns — read as a list, best player first.'] };
  }

  // The header is the first of the top 10 rows that names a player column.
  let hi = -1, col = null;
  for (let i = 0; i < Math.min(10, table.length); i++) {
    const c = rankSheetColumns(table[i]);
    if (c.name !== undefined && Object.keys(c).length >= 2) { hi = i; col = c; break; }
  }
  if (hi < 0) {
    throw new Error(`Couldn't find a player-name column. The first row reads: ${table[0].slice(0, 8).map(h => `"${h}"`).join(', ')}. ` +
      'Add a header row with a "Player" (or "Name") column and a "Rank" column.');
  }
  const headers = table[hi];
  const hasRank = col.rank !== undefined || col.posRank !== undefined;
  if (need === 'rank' && !hasRank) {
    throw new Error(`Found "${headers[col.name]}" for names but no rank column. Add a "Rank" column (or "Pos Rank"). Headers found: ${headers.map(h => `"${h}"`).join(', ')}.`);
  }
  if (need === 'rankOrTier' && !hasRank && col.tier === undefined) {
    throw new Error(`Found "${headers[col.name]}" for names but no rank or tier column. Add a "Rank" or "Tier" column. Headers found: ${headers.map(h => `"${h}"`).join(', ')}.`);
  }

  const warnings = [];
  const rows = [];
  for (let i = hi + 1; i < table.length; i++) {
    const r = table[i];
    const cell = f => col[f] === undefined ? '' : String(r[col[f]] ?? '').trim();
    const sp = rankSheetSplitName(cell('name'));
    if (!sp.name || rankSheetNorm(sp.name) === rankSheetNorm(headers[col.name])) continue;   // blank / repeated header
    let pos = rankSheetPos(cell('pos').replace(/\d+$/, '')) || sp.pos;
    let posRank = null, rank = null;
    // "RB12" may sit in the pos-rank, rank or position column.
    for (const f of ['posRank', 'rank', 'pos']) {
      const m = cell(f).match(/^([A-Za-z/]{1,4})\s*-?\s*(\d+)$/);
      if (m && rankSheetPos(m[1])) { pos = pos || rankSheetPos(m[1]); if (posRank == null) posRank = +m[2]; }
    }
    if (posRank == null && col.posRank !== undefined) posRank = rankSheetNum(cell('posRank'));
    if (col.rank !== undefined && !/[A-Za-z]/.test(cell('rank'))) rank = rankSheetNum(cell('rank'));
    rows.push({
      line: i + 1, name: sp.name, rank, pos, posRank,
      team: (cell('team') || sp.team).toUpperCase(),
      tier: rankSheetNum(cell('tier')),
      opp: cell('opp').replace(/^(@|vs\.?\s*)/i, '').toUpperCase(),
      value: rankSheetNum(cell('value')),
      bye: cell('bye'), ppg: rankSheetNum(cell('ppg')), proj: rankSheetNum(cell('proj')),
      adp: rankSheetNum(cell('adp')),
      id: /^\d+$/.test(cell('id')) ? cell('id') : '',
      target: /^(1|true|yes|y|x|✓|★)$/i.test(cell('target')),
    });
  }
  if (!rows.length) throw new Error('The header was found but no player rows under it.');

  // Fill in any rank the sheet didn't give: by tier (stable), else row order.
  let rankFrom = 'column';
  const missing = rows.filter(r => r.rank == null).length;
  if (missing) {
    if (col.rank === undefined && col.tier !== undefined) {
      rankFrom = 'tier';
      [...rows].sort((a, b) => (a.tier ?? 1e9) - (b.tier ?? 1e9) || a.line - b.line).forEach((r, i) => { r.rank = i + 1; });
    } else {
      rankFrom = col.rank === undefined ? 'order' : 'column';
      let last = 0;
      for (const r of rows) { if (r.rank == null) r.rank = last + 1; last = r.rank; }
      if (col.rank !== undefined) warnings.push(`${missing} row${missing > 1 ? 's' : ''} had no rank — placed after the row above.`);
    }
  }
  if (col.rank === undefined && col.posRank !== undefined) warnings.push('Only positional ranks given — the overall order is the row order.');

  const cols = {};
  for (const [f, i] of Object.entries(col)) cols[f] = headers[i];
  const unused = headers.filter((h, i) => h && !Object.values(col).includes(i));
  return { rows, cols, headers, unused, rankFrom, warnings };
}

// One line that says what a sheet must have and what else is read, so every
// upload box states it the same way. `optional` lists the fields this page uses.
function rankSheetHelpHtml(optional = ['pos', 'team', 'tier'], opts = {}) {
  const need = opts.requireRank === 'rank' ? '<strong>Player</strong> and <strong>Rank</strong>'
             : '<strong>Player</strong> and <strong>Rank</strong> (or <strong>Tier</strong>)';
  const opt = optional.map(f => RANK_SHEET_FIELDS[f]?.label || f).join(', ');
  return `Needs ${need} columns${opt ? `; optional: ${esc(opt)}` : ''}. Any column order, extra columns ignored, ` +
    `headers matched loosely (Name / Player, Rank / Rk / Overall / #, Pos / Position…). "RB12" in a rank cell and ` +
    `"Josh Allen (BUF)" in a name cell are both understood.`;
}

// What a parse read, for the status line under an upload box.
function rankSheetSummary(res) {
  const used = Object.entries(res.cols).map(([f, h]) => `${RANK_SHEET_FIELDS[f]?.label || f} ← "${h}"`).join(' · ');
  return used + (res.unused.length ? ` · ignored: ${res.unused.map(h => `"${h}"`).join(', ')}` : '');
}

// ── Ranking values (My Ranks → value scale) ─────────────────────────────────
//
// Turns an overall rank into a FantasyCalc-scale value. Curves fitted
// 2026-12-05 to FC's current values (average of 1QB and superflex, 12 teams,
// PPR): value = A·(e^(−b·(r−1)^c) − e^(−b·(Z−1)^c)), which is exactly 0 at rank Z
// — where FC's own list ends (dynasty ~400 players, redraft ~195). Fit error
// ≈117 across the whole list. Redraft is steeper: depth is worth less.
// Board length doesn't move it: the 100th player of a 100-player board is
// still worth ~2,000 in dynasty.
const RANK_VALUE_CURVES = {
  dynasty: { A: 12475, b: 0.19398, c: 0.45, zero: 400 },
  redraft: { A: 11148, b: 0.06995, c: 0.75, zero: 195 },
};
function rankValue(rank, format = 'dynasty') {
  const k = RANK_VALUE_CURVES[format] || RANK_VALUE_CURVES.dynasty;
  const r = Math.max(1, +rank || 1);
  if (r >= k.zero) return 0;
  return Math.round(k.A * (Math.exp(-k.b * Math.pow(r - 1, k.c)) - Math.exp(-k.b * Math.pow(k.zero - 1, k.c))));
}

// ── Rookie boards ──
// FantasyCalc's price for every slot of the next rookie draft, 1.01 first.
// items: FC's dynasty list with picks in it. An individual pick ("2027 Pick 1.03")
// is used once FC lists it; until then a slot takes its third of the round's
// price ("2027 1st (Early)"), or the round's flat one.
// → {year, teams, slots: [value], src: 'picks' | 'bands'} or null when no pick is priced.
function rookiePickSlots(items, teams = 12) {
  const years = {};
  for (const it of (items || [])) {
    const pos = String(it?.player?.position || '').toUpperCase();
    if ((pos !== 'PICK' && pos !== 'PI') || !(it.value > 0)) continue;
    const name = String(it.player.name || '');
    const y = name.match(/\b(20\d\d)\b/)?.[1];
    if (!y) continue;
    const Y = years[y] = years[y] || { exact: {}, band: {} };
    const one = name.match(/\b(\d)\.(\d\d)\b/);
    if (one) { Y.exact[`${+one[1]}.${+one[2]}`] = it.value; continue; }
    const rd = name.match(/\b(\d)(?:st|nd|rd|th)\b/i)?.[1];
    if (!rd) continue;
    const q = name.match(/\b(early|mid|late)\b/i)?.[1].toLowerCase() || 'flat';
    (Y.band[rd] = Y.band[rd] || {})[q] = it.value;
  }
  const year = Object.keys(years).sort()[0];
  if (!year) return null;
  const { exact, band } = years[year], slots = [], third = Math.ceil(teams / 3);
  let src = 'bands';
  for (let r = 1; r <= 9; r++) {
    const b = band[r] || {}, row = [];
    for (let p = 1; p <= teams; p++) {
      const q = p <= third ? 'early' : p > teams - third ? 'late' : 'mid';
      const ex = exact[`${r}.${p}`];
      if (ex != null) src = 'picks';
      row.push(ex ?? b[q] ?? b.flat ?? b.mid ?? null);
    }
    if (row.every(v => v == null)) break;
    for (const v of row) slots.push(v ?? slots[slots.length - 1] ?? 0);
  }
  return slots.length ? { year: +year, teams, slots, src } : null;
}
// Overall rookie rank → "1.03"
function rookieSlotLabel(n, teams = 12) {
  return `${Math.ceil(n / teams)}.${String((n - 1) % teams + 1).padStart(2, '0')}`;
}

// The rookie class in FC's list: the class of `year` when FC lists it, else the
// newest one it has. A player's class is his NFL draft year; FC leaves that blank
// for undrafted players, who are dated by experience instead.
// → {year, items: [FC items, most valuable first]}
function rookieClass(items, year) {
  const players = (items || []).filter(it => ['QB', 'RB', 'WR', 'TE'].includes(it?.player?.position) && it.value > 0);
  const votes = {};
  for (const { player: p } of players) {
    if (p.maybeDraftInfo?.year && p.maybeYoe != null) {
      const s = p.maybeDraftInfo.year + p.maybeYoe;
      votes[s] = (votes[s] || 0) + 1;
    }
  }
  const season = +(Object.keys(votes).sort((a, b) => votes[b] - votes[a])[0] || 0);
  const by = {};
  for (const it of players) {
    const p = it.player;
    const c = p.maybeDraftInfo?.year || (season ? (p.maybeYoe == null ? season + 1 : season - p.maybeYoe) : null);
    if (c) (by[c] = by[c] || []).push(it);
  }
  const big = Object.keys(by).map(Number).filter(c => by[c].length >= 5).sort((a, b) => b - a);
  const pick = big.includes(+year) ? +year : big[0];
  return pick ? { year: pick, items: by[pick].sort((a, b) => b.value - a.value) } : { year: null, items: [] };
}

// A tiered board's values. rows: [{player_name, tier, value?}] (picks excluded).
// settings: {format, tier_values: {tier: value}, player_values: {name: value}}.
// Value per player = his own custom value → his tier's custom value → auto
// (the curve at the tier's MIDDLE overall rank — My Ranks has no order inside
// a tier, so every player in one is worth the same).
// A rookie board's auto is the average price of the picks the tier covers: a tier
// holding the 3rd to 6th rookies is worth the average of 1.03–1.06. Pass
// opts.rookiePicks (rookiePickSlots()); without it a rookie tier's auto is null.
// Rookies past the last priced round are worth 0.
// → {byName: {name: {value, src: 'player'|'tier'|'auto'}}, tiers: {tier: {auto, value, src, mid, count}}}
function rankBoardValues(rows, settings = {}, opts = {}) {
  const fmt = ['redraft', 'rookie'].includes(settings.format) ? settings.format : 'dynasty';
  const slots = opts.rookiePicks?.slots;
  const tv = settings.tier_values || {}, pv = settings.player_values || {};
  const counts = {};
  for (const r of rows) counts[r.tier] = (counts[r.tier] || 0) + 1;
  const tiers = {};
  let before = 0;
  for (const t of Object.keys(counts).map(Number).sort((a, b) => a - b)) {
    const mid = before + (counts[t] + 1) / 2;
    let auto;
    if (fmt !== 'rookie') auto = rankValue(mid, fmt);
    else if (!slots) auto = null;
    else {
      let sum = 0;
      for (let i = before; i < before + counts[t]; i++) sum += slots[i] || 0;
      auto = Math.round(sum / counts[t]);
    }
    const custom = tv[t] != null && tv[t] !== '' ? +tv[t] : null;
    tiers[t] = { auto, value: custom ?? auto, src: custom != null ? 'tier' : 'auto', mid, count: counts[t], from: before + 1, to: before + counts[t] };
    before += counts[t];
  }
  const byName = {};
  for (const r of rows) {
    const own = pv[r.player_name] ?? (r.value != null && r.value !== '' ? r.value : null);
    byName[r.player_name] = own != null ? { value: +own, src: 'player' } : { value: tiers[r.tier] ? tiers[r.tier].value : 0, src: tiers[r.tier]?.src || 'auto' };
  }
  return { byName, tiers, format: fmt };
}

