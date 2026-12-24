// Waivers tab

// ── 3. Waivers ────────────────────────────────────────────────────────────────
// Two views (WV.layout), the same for dynasty and redraft leagues (WV.mode):
//   players  a table of who is free, in the order of one list (WV.list):
//            fc (FantasyCalc value) · trending (Sleeper adds) · ranks (vs Rankings)
//   league   one league at a time: the ranking list as a grid, ownership painted on
// Every view reads the same per-league ownership (wvLoadLeagueRosters), loaded
// once per mode; switching view never refetches rosters.

const WV_LAYOUTS = [['players', 'View available players'], ['league', 'View by league']];
// The column each list is sorted by when you pick it.
const WV_LISTS = {
  fc:       { label: 'FC Value',    col: 'fcVal', dir: -1 },
  trending: { label: 'Trending',    col: 'lead',  dir: 1 },
  ranks:    { label: 'vs Rankings', col: 'lead',  dir: 1 },
};
const WV_PREFS_KEY = 'wv_prefs_v2';

// 'league', or the list the available-players table is on.
function wvView() { return WV.layout === 'league' ? 'league' : WV_LISTS[WV.list] ? WV.list : 'fc'; }
const wvUsesRanks = () => ['league', 'ranks'].includes(wvView());
// The ranking list behind vs Rankings — one per mode, since a dynasty board and
// a redraft board are different lists. Both views share it.
function wvRanks() { return WV.ranks[WV.mode]; }

function wvSavePrefs() {
  try {
    localStorage.setItem(WV_PREFS_KEY, JSON.stringify({
      mode: WV.mode, layout: WV.layout, list: WV.list, picked: WV.picked, trendHours: WV.trendHours,
      rankSrc: { dynasty: WV.ranks.dynasty.src, redraft: WV.ranks.redraft.src },
      mrSet:   { dynasty: WV.ranks.dynasty.setId, redraft: WV.ranks.redraft.setId },
    }));
  } catch {}
}

function wvHint() {
  const dyn = WV.mode === 'dynasty';
  return {
    league:   'Your rankings over one league: your players in green, free agents in yellow',
    fc:       dyn ? 'Free agents with a FantasyCalc dynasty value of 100 or more (TE ×2)' : 'Free agents by FantasyCalc redraft value. FantasyCalc doesn’t price K or D/ST',
    trending: 'Free agents by how many Sleeper leagues added them lately',
    ranks:    'Free agents in the order of your rankings',
  }[wvView()] + (dyn ? '' : ' · guillotine leagues excluded');
}

// Leagues that should be here and aren't, named, so a missing one never just looks fully rostered.
function wvProblemsHtml() {
  if (!WV.loaded) return '';
  const names = wvLeagues().filter(lg => WV.rosteredByLeague[lg.league_id] === null).map(lg => lg.name || lg.league_id);
  if (WV.mode === 'redraft' && S.espnSettings?.has_credentials) {
    for (const id of S.espnSettings.league_ids || []) if (!S.leagues.some(l => l.league_id === 'espn_' + id)) names.push('ESPN league ' + id);
  }
  return names.length ? `<p class="wv-note" style="color:var(--c-red);">Couldn’t read ${esc(names.join(', '))}. Refresh to try again${names.some(n => n.startsWith('ESPN league')) ? ', or check your ESPN sign-in in <a href="https://ffhistorian.com/profile/#connections">your profile</a>' : ''}.</p>` : '';
}

function renderWaivers() {
  // A load finishing redraws the whole tab: keep the cursor in the search box.
  const box = document.getElementById('wv-search');
  const caret = box && box === document.activeElement ? box.selectionStart : null;
  const view  = wvView();
  const pill  = (on, fn, label) => `<button class="pos-pill${on ? ' active' : ''}" aria-pressed="${on}" onclick="${fn}">${label}</button>`;
  const lbl   = t => `<span class="filter-lbl-rs">${t}</span>`;

  // Loads by itself on arrival (and after a mode switch) — the button is for
  // re-reading later. Flagged before the paint so it shows the loading state.
  const autoLoad = !WV.loaded && !WV.loading;
  if (autoLoad) WV.loading = true;

  setC(`<div>
    <div class="tab-header" style="margin-bottom:16px;">
      <div class="section-head" style="margin-bottom:0;flex:1;"><h2>Waivers</h2><div class="section-head-line"></div></div>
    </div>
    <nav class="view-bar" aria-label="Views">${WV_LAYOUTS.map(([k, label]) =>
      `<a href="/?tab=waivers"${WV.layout === k ? ' class="active" aria-current="page"' : ''} onclick="wvSetLayout('${k}');return false;">${label}</a>`).join('')}</nav>
    <div class="wv-mode-bar">
      ${lbl('Leagues')}${pill(WV.mode === 'dynasty', "wvSetMode('dynasty')", 'Dynasty')}${pill(WV.mode === 'redraft', "wvSetMode('redraft')", 'Redraft')}
      ${view === 'league' ? '' : `${WV.loaded && wvLoadedLeagues().length ? wvPickerHtml() : ''}<span style="width:14px;"></span>${lbl('Sort by')}${Object.entries(WV_LISTS).map(([k, l]) => pill(view === k, `wvSetList('${k}')`, l.label)).join('')}`}
      ${view === 'trending' ? `<span style="width:14px;"></span>${lbl('Added in')}${[24, 48].map(h => pill(WV.trendHours === h, `wvSetTrend(${h})`, h + 'h')).join('')}` : ''}
    </div>
    <p class="wv-note" style="margin:-8px 0 14px;">${esc(wvHint())}</p>
    ${wvUsesRanks() ? `<div id="wv-src-row">${wvRankSourceHtml()}</div>` : ''}
    <div style="display:flex;align-items:center;gap:10px;margin-bottom:16px;flex-wrap:wrap;">
      <button class="setup-btn" id="wv-load-btn" onclick="loadWaiverData()" style="height:32px;" ${WV.loading ? 'disabled' : ''}>${WV.loading ? 'Loading…' : WV.loaded ? '↻ Refresh' : 'Load'}</button>
      <span class="setup-status" id="wv-load-status" style="margin:0;"></span>
      ${WV.loaded && WV.skippedCount > 0 ? `<span class="setup-status" style="margin:0;font-style:italic;">— ${WV.skippedCount} league${WV.skippedCount > 1 ? 's' : ''} skipped (draft not yet complete)</span>` : ''}
      <input type="search" class="search-input" id="wv-search" style="flex:0 1 300px;margin-left:auto;" placeholder="Search any player…" aria-label="Search any player" autocomplete="off"
        value="${esc(WV.q)}" oninput="wvSearch(this)" />
    </div>
    ${wvProblemsHtml()}
    <div id="wv-table-wrap">
      ${WV.loaded ? wvRenderTable() : WV.loading ? loading(`Scanning ${WV.mode} leagues`) : `<div class="empty-state"><p>Click Load to pull rosters</p></div>`}
    </div>
  </div>`);
  if (caret != null) {
    const el = document.getElementById('wv-search');
    el.focus({ preventScroll: true });
    el.setSelectionRange(caret, caret);
  }

  if (autoLoad) loadWaiverData();
  if (view === 'trending') wvEnsureTrend();
  if (wvUsesRanks()) wvEnsureRankSource();
}

function wvRedrawBody() {
  const wrap = document.getElementById('wv-table-wrap');
  if (wrap && WV.loaded) wrap.innerHTML = wvRenderTable();
}

// ── Player search ────────────────────────────────────────────────────────────
// Anyone in Sleeper's player map, whether or not the current view lists him
// (below the FC cutoff, not trending, not ranked). While there is text in the
// box the results stand in for the view's table; clearing it brings that back.
const WV_SEARCH_MIN = 2;
const WV_SEARCH_MAX = 25;

const wvSearching = () => normName(WV.q).length >= WV_SEARCH_MIN;

function wvSearch(input) {
  // The claim panel on screen is the only record of what is being sent.
  if (WC.step === 'sending') { input.value = WV.q; return; }
  const was = wvSearching();
  WV.q = input.value;
  if (!was && !wvSearching()) return;
  WV.expandedKey = null;
  wcStop();
  wvRedrawBody();
}

// Matches on the normalised name ("jamarr", "amon ra"): names or surnames that
// start with the text first, then Sleeper's own search rank.
function wvSearchPids(q) {
  if (!WV.names) WV.names = Object.entries(S.players).map(([pid, p]) => [pid, normName(sleeperName(p))]);
  const k = normName(q);
  const hits = [];
  for (const [pid, name] of WV.names) {
    if (!name.includes(k)) continue;
    hits.push({ pid, start: (' ' + name).includes(' ' + k) ? 0 : 1, rank: S.players[pid].search_rank ?? 1e9 });
  }
  return hits.sort((a, b) => a.start - b.start || a.rank - b.rank).map(h => h.pid);
}

function wvSearchHtml() {
  const pids = wvSearchPids(WV.q);
  if (!pids.length) return `<div class="empty-state"><p>No player matches “${esc(WV.q.trim())}”</p></div>`;
  const total = wvPickedLeagues().filter(lg => WV.rosteredByLeague[lg.league_id]).length, fc = wvFcFor(wvPickedLeagues())?.map || WV.fcMap;
  const heads = ['Player', 'Pos', 'FC Value', '# Available', 'Mine', 'PPG', WV.projWeek ? `Wk ${WV.projWeek} Proj` : 'Proj'];
  const body = pids.slice(0, WV_SEARCH_MAX).map(pid => {
    const row = wvPlayerRow(pid, { fc });
    return `<tr><td>${wvNameCell(row)}</td><td>${wvPosCell(row)}</td>${wvValueCell(row)}`
      + `<td class="wv-num">${row.availCount}</td><td class="wv-num">${row.mine || ''}</td>`
      + wvNum(row.seasonPpg) + wvNum(row.weekProj) + '</tr>'
      + wvExpandRow(row, heads.length);
  }).join('');
  const more = pids.length > WV_SEARCH_MAX ? ` Showing the first ${WV_SEARCH_MAX} of ${pids.length} matches.` : '';
  return `<p class="wv-note">Every player, checked against ${total} ${WV.mode} league${total === 1 ? '' : 's'}. Clear the search to go back to the list. PPG and projection use Sleeper default PPR.${more}</p>
    <div style="overflow-x:auto;"><table class="rs-table">
    <thead><tr>${heads.map(h => `<th style="cursor:default;">${esc(h)}</th>`).join('')}</tr></thead><tbody>${body}</tbody></table></div>`;
}

function wvSetLayout(k) {
  if (WV.layout === k) return;
  WV.layout = k;
  wvViewChanged();
}
function wvSetList(k) {
  if (WV.list === k) return;
  WV.list = k;
  WV.sortCol = WV_LISTS[k].col; WV.sortDir = WV_LISTS[k].dir;
  WV.listShown = WV_LIST_PAGE;
  wvViewChanged();
}
function wvViewChanged() {
  WV.q = '';   // picking a view means wanting its list
  WV.expandedKey = null;
  wvSavePrefs();
  wvApplyWide('waivers');
  renderWaivers();
}

// ── Trending view ────────────────────────────────────────────────────────────
// Sleeper's most-added players across every Sleeper league
// (/players/nfl/trending/add), over the last 24 or 48 hours. Each player then
// carries how many of MY leagues (this mode) he's free in.

const WV_TREND_LIMIT = 100;   // how many signals are pulled

function wvTrendKey() { return 'adds_' + WV.trendHours; }

function wvSetTrend(hours) {
  if (WV.trendHours === hours) return;
  WV.trendHours = hours;
  WV.expandedKey = null;
  wvSavePrefs();
  renderWaivers();
}

// Fetches the current signal once per key per page load; a failure is stored
// so the table can say so (the button redraw retries).
async function wvEnsureTrend(force) {
  const key = wvTrendKey();
  const have = WV.trend[key];
  if (have && !force && !have.error) return;
  if (have?.loading) return;
  WV.trend[key] = { loading: true };
  try {
    const res = await api(`/players/nfl/trending/add?lookback_hours=${WV.trendHours}&limit=${WV_TREND_LIMIT}`);
    if (!Array.isArray(res)) throw new Error('Sleeper trending unavailable');
    WV.trend[key] = { list: res.map(x => ({ pid: String(x.player_id), signal: x.count })) };
  } catch (e) {
    WV.trend[key] = { error: e.message || String(e) };
  }
  if (S.tab === 'waivers' && wvView() === 'trending' && wvTrendKey() === key) wvRedrawBody();
}

// {lgId, lgName} for every picked league where nobody rosters him, plus
// how many I own him in. Leagues whose rosters failed to load count as neither.
function wvAvailability(pid) {
  const leagues = [];
  let mine = 0;
  for (const lg of wvPickedLeagues()) {
    const owned = WV.rosteredByLeague[lg.league_id];
    if (!owned) continue;
    if (WV.myByLeague[lg.league_id]?.has(pid)) mine++;
    else if (!owned.has(pid)) leagues.push({ lgId: lg.league_id, lgName: lg.name || lg.league_id });
  }
  return { leagues, mine };
}

// ── The available-players table ──────────────────────────────────────────────
// One table for all three lists: the list decides who is in it, the order and a
// column or two of its own; everything else reads the same.
const WV_LIST_PAGE = 50;
const WV_LIST_POS  = ['ALL', 'QB', 'RB', 'WR', 'TE', 'K', 'DEF'];

function wvSetListPos(p)    { WV.listPos = p; WV.listShown = WV_LIST_PAGE; wvRedrawBody(); }
function wvListMore()       { WV.listShown += WV_LIST_PAGE; wvRedrawBody(); }

const wvLeagueName = lg => (lg.name || lg.league_id) + (lg.source && lg.source !== 'sleeper' ? ` (${PLATFORM_NAMES[lg.source] || lg.source})` : '');
// Leagues whose rosters were asked for; null among them = the read failed.
const wvLoadedLeagues = () => wvLeagues().filter(lg => WV.rosteredByLeague[lg.league_id] !== undefined);

// ── Which leagues the players table covers ──
// WV.picked[mode]: null = all of them, else the ticked league ids. The search
// results and the claim panel follow it too. Ids that are all gone (last
// season's) count as no choice.
function wvPickedLeagues() {
  const all = wvLoadedLeagues(), ids = WV.picked[WV.mode];
  if (!ids || wvView() === 'league') return all;
  const hit = all.filter(lg => ids.includes(lg.league_id));
  return hit.length || !ids.length ? hit : all;
}
function wvPickLabel() {
  const n = wvPickedLeagues(), all = wvLoadedLeagues().length;
  return n.length === all ? `All ${WV.mode} leagues (${all})` : n.length === 1 ? wvLeagueName(n[0]) : `${n.length} of ${all} leagues`;
}
// Drawn with the tab, not with the table, so ticking a league doesn't close it.
function wvPickerHtml() {
  const on = new Set(wvPickedLeagues().map(lg => lg.league_id));
  return `<details class="wv-pick" id="wv-pick" ontoggle="if(this.open)this.querySelector('input').focus()">
    <summary aria-label="Leagues to check"><span id="wv-pick-label">${esc(wvPickLabel())}</span> ▾</summary>
    <div class="wv-pick-panel">
      <input type="search" class="search-input" placeholder="Filter leagues…" aria-label="Filter leagues" autocomplete="off" oninput="wvPickFilter(this.value)">
      <div class="wv-pick-btns"><button class="ghost-btn" onclick="wvPickAll(true)">Select all</button><button class="ghost-btn" onclick="wvPickAll(false)">Clear</button></div>
      <div class="wv-pick-list">${wvLoadedLeagues().map(lg =>
        `<label data-n="${esc(normName(wvLeagueName(lg)))}"><input type="checkbox" value="${esc(lg.league_id)}"${on.has(lg.league_id) ? ' checked' : ''} onchange="wvPickChanged()"> ${esc(wvLeagueName(lg))}</label>`).join('')}
        <p class="wv-note" id="wv-pick-none" hidden>No league matches</p></div>
    </div></details>`;
}
const wvPickRows = () => [...document.querySelectorAll('#wv-pick label')];
function wvPickFilter(q) {
  const k = normName(q);
  for (const l of wvPickRows()) l.hidden = !l.dataset.n.includes(k);
  document.getElementById('wv-pick-none').hidden = wvPickRows().some(l => !l.hidden);
}
// With a filter typed, only the leagues it shows.
function wvPickAll(on) {
  for (const l of wvPickRows()) if (!l.hidden) l.firstElementChild.checked = on;
  wvPickChanged();
}
function wvPickChanged() {
  const boxes = wvPickRows().map(l => l.firstElementChild);
  // The claim panel on screen is the only record of what is being sent.
  if (WC.step === 'sending') { const on = wvPickedLeagues().map(lg => lg.league_id); for (const b of boxes) b.checked = on.includes(b.value); return; }
  const ids = boxes.filter(b => b.checked).map(b => b.value);
  WV.picked[WV.mode] = ids.length === boxes.length ? null : ids;
  WV.listShown = WV_LIST_PAGE;
  WV.expandedKey = null;
  wcStop();
  wvSavePrefs();
  document.getElementById('wv-pick-label').textContent = wvPickLabel();
  wvRedrawBody();
}
// Closes like a menu: a click elsewhere, or Escape.
document.addEventListener('click', e => { const p = document.getElementById('wv-pick'); if (p?.open && !p.contains(e.target)) p.open = false; });
document.addEventListener('keydown', e => { const p = document.getElementById('wv-pick'); if (e.key === 'Escape' && p?.open) { p.open = false; p.querySelector('summary').focus(); } });

// Next week's projection. 0 under a scoring map that doesn't cover him (ESPN's
// has no K or D/ST) isn't a projection of 0: say nothing instead.
function wvProj(pid, ss) {
  const line = WV.weekProj[pid];
  if (!line) return null;
  const v = computeProjPts(line, ss);
  return !v && ss !== PPG_PPR_SCORING && computeProjPts(line, PPG_PPR_SCORING) ? null : v;
}

// What every table shows about a player, over the picked leagues.
function wvPlayerRow(pid, { ss = PPG_PPR_SCORING, fc = WV.fcMap, pos, name, team } = {}) {
  const p = S.players[pid] || {};
  pos = pos || crNormPos(p.position) || luNormPos(p.position) || p.position || '';
  const raw = fc[pid] ?? null, twice = WV.mode === 'dynasty' && pos === 'TE' && raw != null;
  const av = wvAvailability(pid);
  return {
    pid, pos, name: p.full_name || sleeperName(p) || name || pid, team: p.team || team || 'FA',
    fcRaw: raw, fcVal: twice ? raw * 2 : raw,
    availCount: av.leagues.length, mine: av.mine,
    seasonPpg: playerSeasonPpg(pid, ss), weekProj: wvProj(pid, ss),
  };
}

// {rows, note} for the list on screen, or {html} when it has nothing to show yet.
function wvListRows(opts) {
  const view = wvView();
  if (view === 'ranks') {
    const ranks = wvRanks().rows;
    if (!ranks.length) return { html: wvEmptyRanksHtml() };
    const rows = [], posN = {};   // positional rank from list order, when the list carries none
    for (const r of ranks) {
      const pid = r.pid ? String(r.pid) : null, p = pid ? S.players[pid] : null;
      const pos = luNormPos(String(r.pos || '').replace(/[^A-Za-z]/g, '')) || luNormPos(p?.position) || crNormPos(p?.position) || r.pos || '';
      const posRank = r.posRank ?? (posN[pos] = (posN[pos] || 0) + 1);
      if (pid) rows.push({ ...wvPlayerRow(pid, { ...opts, pos, name: r.name, team: r.team }), lead: r.rank, posRank, tier: r.tier ?? null });
    }
    return { rows };
  }
  if (view === 'trending') {
    const t = WV.trend[wvTrendKey()];
    if (!t || t.loading) return { html: loading('Loading Sleeper trending adds') };
    if (t.error) return { html: `<div class="err-state">${esc(t.error)} — <a href="#" onclick="wvEnsureTrend(true);return false;">retry</a></div>` };
    const rows = t.list.map((x, i) => S.players[x.pid] && { ...wvPlayerRow(x.pid, opts), lead: i + 1, adds: x.signal })
      // Dynasty leagues rarely start a K or D/ST, and their adds are week-to-week streaming.
      .filter(r => r && !(WV.mode === 'dynasty' && (r.pos === 'K' || r.pos === 'DEF')));
    return { rows, note: 'Adds count every Sleeper league, not just yours.' };
  }
  const floor = WV.mode === 'dynasty' ? 100 : 1;
  const rows = Object.keys(opts.fc).filter(pid => S.players[pid] && crNormPos(S.players[pid].position)).map(pid => wvPlayerRow(pid, opts)).filter(r => r.fcVal >= floor);
  return Object.keys(opts.fc).length ? { rows } : { html: `<div class="err-state">FantasyCalc values didn’t load. Refresh to try again.</div>` };
}

function wvListHtml() {
  const view = wvView(), leagues = wvLoadedLeagues();
  if (!leagues.length) return `<div class="empty-state"><p>No ${WV.mode} leagues loaded</p></div>`;
  const picked = wvPickedLeagues();
  if (!picked.length) return `<div class="empty-state"><p>No leagues picked: tick at least one in the list above</p></div>`;
  const all = picked.length > 1, lg = all ? null : picked[0], lgId = lg && lg.league_id;
  // One league: its own scoring. Every league: Sleeper's stock PPR, labelled.
  const lgSs = lgId ? wvLeagueScoring(lgId) : null, ss = lgSs || PPG_PPR_SCORING;
  const ssLabel = lgSs ? 'this league’s scoring' : 'Sleeper default PPR';

  const controls = `<div class="wv-mode-bar" style="margin-bottom:12px;">
      ${WV_LIST_POS.map(k => `<button class="pos-pill${WV.listPos === k ? ' active' : ''}" aria-pressed="${WV.listPos === k}" onclick="wvSetListPos('${k}')">${k === 'ALL' ? 'All' : k === 'DEF' ? 'D/ST' : k}</button>`).join('')}
      ${lg ? wvElsewhereHtml(lg) : ''}
    </div>`;
  const fc = wvFcFor(picked);
  if (!fc) return controls + loading('Loading these leagues’ FantasyCalc values');
  const got = wvListRows({ ss, fc: fc.map });
  if (got.html) return controls + got.html;
  const rows = got.rows.filter(r => r.availCount > 0 && (WV.listPos === 'ALL' || r.pos === WV.listPos));
  const failed = lgId && !WV.rosteredByLeague[lgId];
  const note = failed ? '<p class="wv-note">Rosters didn’t load for this league.</p>'
    : `<p class="wv-note">${rows.length} player${rows.length === 1 ? '' : 's'} free${all ? ` in at least one of ${picked.length} leagues` : ' in this league'}. ${got.note ? got.note + ' ' : ''}PPG and projection use ${ssLabel}. FC values are for ${wvFcLabel(fc.key)}${fc.failed ? ` (${all ? 'these leagues’' : 'this league’s'} own didn’t load)` : fc.own ? `, as in ${all ? 'these leagues' : 'this league'}` : '; these leagues have a mix of settings'}.</p>`;
  if (!rows.length) return controls + note;

  const weekly = view === 'ranks' && wvRanks().src === 'weekly';
  const cols = [
    ...(view === 'fc' ? [] : [{ key: 'lead', label: view === 'trending' ? '#' : weekly ? 'FLEX Rk' : 'Rank', cell: r => wvNum(r.lead, 0),
      title: weekly ? 'The weekly sheet’s FLEX rank. QB, K and D/ST have none, so filter by position for those' : '' }]),
    { key: 'name', label: 'Player', cell: r => `<td>${wvNameCell(r)}</td>` },
    { key: 'pos', label: 'Pos', cell: r => `<td>${wvPosCell(r)}</td>` },
    ...(view === 'ranks' ? [{ key: 'posRank', label: 'Pos Rk', cell: r => wvNum(r.posRank, 0) }, { key: 'tier', label: 'Tier', cell: r => wvNum(r.tier, 0) }] : []),
    ...(view === 'trending' ? [{ key: 'adds', label: `Adds ${WV.trendHours}h`, cell: r => `<td class="wv-num" style="color:var(--c-green);">${r.adds.toLocaleString()}</td>` }] : []),
    { key: 'fcVal', label: 'FC Value', cell: wvValueCell },
    ...(all ? [
      { key: 'availCount', label: '# Available', title: `How many of the picked leagues have him free`, cell: r => `<td class="wv-num">${r.availCount}</td>` },
      { key: 'mine', label: 'Mine', title: `How many of the picked leagues you already have him in`, cell: r => `<td class="wv-num">${r.mine || ''}</td>` }] : []),
    { key: 'seasonPpg', label: 'PPG', title: 'Season-to-date points per game played — ' + ssLabel, cell: r => wvNum(r.seasonPpg) },
    { key: 'weekProj', label: WV.projWeek ? `Wk ${WV.projWeek} Proj` : 'Proj', title: 'Sleeper projection for the upcoming week — ' + ssLabel, cell: r => wvNum(r.weekProj) },
  ];
  if (!cols.some(c => c.key === WV.sortCol)) { WV.sortCol = WV_LISTS[view].col; WV.sortDir = WV_LISTS[view].dir; }
  const shown = wvSortRows(rows).slice(0, WV.listShown), left = rows.length - shown.length;
  return controls + note + `<div style="overflow-x:auto;"><table class="rs-table">
      <thead><tr>${cols.map(wvTh).join('')}</tr></thead>
      <tbody>${shown.map(r => `<tr>${cols.map(c => c.cell(r)).join('')}</tr>` + wvExpandRow(r, cols.length)).join('')}</tbody></table></div>`
    + (left > 0 ? `<div style="text-align:center;margin-top:10px;"><button class="setup-btn" onclick="wvListMore()">Show ${Math.min(WV_LIST_PAGE, left)} more</button></div>` : '');
}

// ESPN, MFL and Yahoo are read-only here.
function wvSiteUrl(lg) {
  return lg.source === 'espn' ? `https://fantasy.espn.com/football/players/add?leagueId=${encodeURIComponent(lg.league_id.replace('espn_', ''))}` : '';
}
function wvElsewhereHtml(lg) {
  if (!lg.source || lg.source === 'sleeper') return '';
  const site = PLATFORM_NAMES[lg.source] || lg.source, url = wvSiteUrl(lg);
  return `<span class="wv-note" style="margin:0;">View only: ${url ? `<a href="${url}" target="_blank" rel="noopener">add players on ${site} ↗</a>` : `add players on ${site}`}</span>`;
}

function wvNum(v, dp = 1) {
  return `<td class="wv-num">${v != null && v !== '' ? (dp ? Number(v).toFixed(dp) : esc(String(v))) : '<span style="color:var(--brown-light);">—</span>'}</td>`;
}
const wvPosCell = r => `<span class="rs-pos rs-pos-${esc(r.pos)}">${esc(r.pos)}</span>`;
function wvValueCell(r) {
  if (r.fcVal == null) return wvNum(null);
  return `<td class="wv-num">${r.fcVal.toLocaleString()}${r.fcVal !== r.fcRaw ? `<span style="font-size:0.75rem;color:var(--brown-light);margin-left:3px;">(${r.fcRaw.toLocaleString()}×2)</span>` : ''}</td>`;
}
function wvTh(c) {
  const sorted = WV.sortCol === c.key;
  const arr = sorted ? (WV.sortDir > 0 ? '▲' : '▼') : '⇅';
  return `<th onclick="wvSort('${c.key}')" class="${sorted ? 'rs-sorted' : ''}"${c.title ? ` title="${esc(c.title)}"` : ''}>${esc(c.label)}<span class="rs-arr">${arr}</span></th>`;
}
function wvSortRows(rows) {
  return [...rows].sort((a, b) => {
    const av = a[WV.sortCol], bv = b[WV.sortCol];
    if (typeof av === 'string') return WV.sortDir * av.localeCompare(bv ?? '');
    // Missing numbers sink in both directions.
    if (av == null || bv == null) return (av == null) - (bv == null);
    return WV.sortDir * (av - bv);
  });
}
function wvNameCell(row) {
  const isExp = WV.expandedKey === row.pid;
  const team = `<span style="font-family:var(--font-display),serif;font-size:0.61rem;letter-spacing:0.1em;color:var(--brown-light);margin-left:5px;">${esc(row.team)}</span>`;
  return `<button class="rs-name-btn${isExp ? ' rs-expanded' : ''}" onclick="wvToggle(${jsArg(row.pid)})">${esc(row.name)}${team} <span class="rs-chevron">▾</span></button>`;
}
function wvExpandRow(row, colSpan) {
  if (WV.expandedKey !== row.pid) return '';
  return `<tr class="rs-expand-row"><td colspan="${colSpan}">
      <div class="rs-expand-inner">${wcPanelHtml()}</div>
    </td></tr>`;
}

// ── vs Rankings: where the list comes from ───────────────────────────────────
// A CSV upload, one of your My Ranks sets, or this week's ranking sheet (the
// one the Lineups tab uses, LU.ranks) — all become the same flat
// [{name, pos, rank, posRank, tier, team, pid}] list the grid lays out.

function wvRankSourceHtml() {
  const R = wvRanks();
  const pill = (k, label) => `<button class="pos-pill${R.src === k ? ' active' : ''}" onclick="wvSetRankSrc('${k}')">${label}</button>`;
  const status = R.rows.length
    ? `<span class="setup-status ok" style="margin:0;">${R.rows.length} players · ${esc(R.label || '')}${R.unmatched ? ` · ${R.unmatched} unmatched` : ''}</span>`
    : '';
  let pick;
  if (R.src === 'weekly') {
    const has = luHaveRankings() && LU.ranks.week === LU.week;
    pick = `<button class="ghost-btn" style="font-size:0.64rem;" onclick="openRankingsUpload()">⬆ ${has ? 'Replace' : 'Upload'} Week ${LU.week} rankings</button>
      <span style="font-family:var(--font-body),serif;font-size:0.78rem;font-style:italic;color:var(--brown-light);display:block;margin-top:4px;">The same weekly sheet the Lineups tab and its ranks grid use — upload it here or there. By league, columns are the sheet's positional lists; in the player table, Rank is its FLEX rank.</span>`;
  } else if (R.src === 'csv') {
    pick = `<input type="file" id="wv-file" accept=".csv,.txt" class="wv-file-input" onchange="wvUploadRankings(this)" />
      ${R.csvError ? `<span style="color:var(--c-red);font-size:0.85rem;">${esc(R.csvError)}</span>` : ''}
      <span style="font-family:var(--font-body),serif;font-size:0.78rem;font-style:italic;color:var(--brown-light);display:block;margin-top:4px;">${R.rows.length && R.label && R.cols ? esc(R.cols) : rankSheetHelpHtml(['pos', 'team', 'tier', 'posRank', 'ppg', 'bye'])}</span>`;
  } else if (!S.auth) {
    pick = `<span style="font-style:italic;color:var(--brown-light);font-size:0.85rem;">Sign in to use your My Ranks sets</span>`;
  } else if (WV.mrError) {
    pick = `<span style="color:var(--c-red);font-size:0.85rem;">${esc(WV.mrError)}</span>`;
  } else if (!WV.mrSources) {
    pick = `<span style="font-style:italic;color:var(--brown-light);font-size:0.85rem;">Loading your sets…</span>`;
  } else if (!WV.mrSources.length) {
    pick = `<span style="font-size:0.85rem;">No ranking sets yet — build one at <a href="https://myranks.ffhistorian.com" target="_blank" rel="noopener">My Ranks</a></span>`;
  } else {
    pick = `<select onchange="wvPickMyRanks(this.value)" style="max-width:300px;">
        <option value="">Choose a set…</option>
        ${WV.mrSources.map(s => `<option value="${esc(s.id)}"${s.id === R.setId ? ' selected' : ''}>${esc(s.label)}</option>`).join('')}
      </select>${R.loading ? ' <span style="font-style:italic;color:var(--brown-light);font-size:0.85rem;">loading…</span>' : ''}`;
  }
  return `<div class="wv-upload-row">
      <span class="filter-lbl-rs">Rankings</span>${pill('myranks', 'My Ranks')}${pill('weekly', 'Weekly ranks')}${pill('csv', 'CSV upload')}
      <span style="width:6px;"></span>${pick} ${status}
    </div>`;
}

function wvRedrawSource() {
  const el = document.getElementById('wv-src-row');
  if (el) el.innerHTML = wvRankSourceHtml();
}

function wvSetRankSrc(src) {
  const R = wvRanks();
  if (R.src === src) return;
  // The list on screen belongs to the source that made it.
  Object.assign(R, { src, rows: [], unmatched: 0, label: null });
  wvSavePrefs();
  renderWaivers();
}

// Loads the set list (once), then the remembered set for this mode if any.
async function wvEnsureRankSource() {
  const R = wvRanks();
  if (R.src === 'weekly') return wvLoadWeekly();
  if (R.src !== 'myranks' || !S.auth) return;
  if (!WV.mrSources && !WV.mrLoading) {
    WV.mrLoading = true;
    try { WV.mrSources = await mrbFetchSources(); WV.mrError = null; }
    catch (e) { WV.mrError = e.message || String(e); }
    WV.mrLoading = false;
    if (S.tab === 'waivers') wvRedrawSource();
  }
  if (WV.mrSources && R.setId && !R.rows.length && !R.loading
      && WV.mrSources.some(s => s.id === R.setId)) wvPickMyRanks(R.setId);
}

async function wvPickMyRanks(id) {
  const mode = WV.mode, R = WV.ranks[mode];
  R.setId = id || null;
  wvSavePrefs();
  if (!id) { Object.assign(R, { rows: [], unmatched: 0, label: null }); wvRedrawSource(); wvRedrawBody(); return; }
  R.loading = true; wvRedrawSource();
  try {
    await loadPlayers();
    // Redraft tiers are ordered by redraft value, dynasty tiers by dynasty value.
    const [raw, fcMap] = await Promise.all([mrbFetchRanksFor(id, WV.mrSources), wvLoadFcKey(WV_FC_DEFAULT[mode])]);
    if (R.setId !== id) return;   // picked another set meanwhile
    // The one ordering rule for a My Ranks set (tier → FantasyCalc → name),
    // shared with the badges, so a set reads the same everywhere.
    const ranked = mrbRankRows(raw, { players: S.players, byName: S._playersByName, fcMap });
    R.rows = ranked.map(r => ({
      name: r.name, pos: r.pos || '', rank: r.overall, posRank: r.posRank,
      tier: r.tier || null, team: r.team || '', pid: r.pid ? String(r.pid) : null, ppg: null, bye: '',
    }));
    R.unmatched = ranked.filter(r => !r.pid).length;
    R.label = WV.mrSources.find(s => s.id === id)?.label || 'My Ranks';
  } catch (e) {
    Object.assign(R, { rows: [], unmatched: 0, label: null });
    WV.mrError = e.message || String(e);
  }
  R.loading = false;
  if (S.tab === 'waivers' && WV.mode === mode) { wvRedrawSource(); wvRedrawBody(); }
}

// ── The weekly sheet as a source ─────────────────────────────────────────────
// LU.ranks is keyed to a week. Waivers looks at the week about to be played —
// the same answer the Lineups tab uses (luWeekFor) — so a sheet uploaded on
// either tab shows on both. LU.week is only set here when the Lineups data
// hasn't loaded; once it has, its week (manual override included) wins.
async function wvLoadWeekly() {
  const st = await getNflState();
  if (!LU._cache) LU.week = luWeekFor(st) || 1;
  if (!LU.ranks || LU.ranks.week !== LU.week) luLoadRankings(LU.week);
  wvWeeklyRows();
  if (S.tab === 'waivers') { wvRedrawSource(); wvRedrawBody(); }
}

// Positional blocks only (each in the sheet's own order), so nobody appears
// twice; the FLEX rank rides along as `rank` for the available-players table.
const WV_WEEKLY_BLOCKS = ['QB', 'RB', 'WR', 'TE', 'DEF', 'K'];
function wvWeeklyRows() {
  const have = luHaveRankings() && LU.ranks.week === LU.week;
  const rows = [];
  let unmatched = 0;
  if (have) for (const b of WV_WEEKLY_BLOCKS) for (const r of (LU.ranks.cols?.[b] || [])) {
    if (!r.pid) unmatched++;
    const e = r.pid ? LU.ranks.byPid[r.pid] : null;
    rows.push({ name: r.name, pos: b, rank: e?.flexRank ?? null, posRank: r.rank,
                tier: r.tier ?? null, team: r.team || '', opp: r.opp || '', pid: r.pid ? String(r.pid) : null, ppg: null, bye: '' });
  }
  for (const R of Object.values(WV.ranks)) {
    if (R.src !== 'weekly') continue;
    Object.assign(R, { rows, unmatched, label: have ? `Week ${LU.week} · ${LU.ranks.srcName || 'sheet'}` : null });
  }
}

// Called after the sheet is uploaded or cleared (luRefreshRanksViews).
function wvWeeklyChanged() {
  wvWeeklyRows();
  wvRedrawSource();
  wvRedrawBody();
}

function wvEmptyRanksHtml() {
  const src = wvRanks().src;
  const msg = src === 'csv' ? 'Upload a rankings CSV above'
    : src === 'weekly' ? `No ranking sheet for Week ${LU.week} yet — upload this week’s sheet above`
    : 'Pick one of your My Ranks sets above';
  return `<div class="empty-state"><p>${msg}</p></div>`;
}

// Leagues this tab scans. Guillotine leagues are Sleeper type 3, which
// rsLeagueCategory buckets as 'redraft' — but there is no waiver wire to work
// in a format where losing the week removes your whole roster, so they're out
// of both modes rather than quietly padding every "# Available" count.
function wvLeagues() {
  return S.leagues.filter(lg =>
    rsLeagueCategory(lg.league_id) === WV.mode && !lsIsGuillotine(lg.league_id));
}

// ── FantasyCalc values ───────────────────────────────────────────────────────
// Keyed 'dynasty|QBs|PPR' (scoutFcKey). One league uses its own settings. Every
// league at once can only show one number a player: superflex for dynasty, 1QB
// for redraft, full PPR.
const WV_FC_DEFAULT = { dynasty: 'true|2|1', redraft: 'false|1|1' };

function wvFcKey(lgId) {
  const d = lgId && S.leagueDetails[lgId];
  if (!d) return WV_FC_DEFAULT[WV.mode];
  // ESPN's settings arrive parsed (loadOneEspnLeague) rather than as roster slots.
  const key = scoutFcKey(d.source === 'espn' ? { roster_positions: d._espnSuperflex ? ['SUPER_FLEX'] : [], scoring_settings: d._espnScoring } : d);
  return key.replace(/^\w+/, WV.mode === 'dynasty');
}
function wvFcLabel(key) {
  const [, qbs, ppr] = key.split('|');
  return `${qbs === '2' ? 'superflex' : '1QB'}, ${{ 1: 'full PPR', 0.5: 'half PPR', 0: 'no PPR' }[ppr]}`;
}
// {pid: value}, or {} when it didn't load. The dynasty default is the map every tab shares.
const _wvFcLoads = {};
function wvLoadFcKey(key) {
  return _wvFcLoads[key] ||= (async () => {
    try {
      if (key !== WV_FC_DEFAULT.dynasty) {
        const map = await scoutLoadFc(key);
        if (!Object.keys(map).length) delete SC.fcCache[key];   // an empty answer isn't one: ask again next time
        return map;
      }
      if (!Object.keys(RS.fcMap).length) {
        const fc = await fetch('/api/fantasycalc').then(r => r.ok ? r.json() : []);
        const map = {};
        for (const item of (Array.isArray(fc) ? fc : [])) {
          const sid = item.player?.sleeperId || item.player?.maybeSleeperID;
          if (sid) map[String(sid)] = item.value ?? 0;
        }
        RS.fcMap = map;
      }
      return RS.fcMap;
    } catch { return {}; }
    finally { delete _wvFcLoads[key]; }
  })();
}
// The values for the leagues on screen: {map, key, own}, or null while they load.
// Leagues that share the same settings get those (own); a mix gets the mode's default,
// which also stands in when a league's own can't be had (failed).
function wvFcFor(leagues) {
  const std = { map: WV.fcMap, key: WV_FC_DEFAULT[WV.mode] };
  const keys = [...new Set(leagues.map(lg => wvFcKey(lg.league_id)))], key = keys[0];
  if (keys.length !== 1) return std;
  if (key === std.key) return { ...std, own: true };
  if (WV.fcFailed[key]) return { ...std, failed: true };
  if (SC.fcCache[key]) return { map: SC.fcCache[key], key, own: true };
  wvLoadFcKey(key).then(map => {
    if (!Object.keys(map).length) WV.fcFailed[key] = true;
    if (S.tab === 'waivers' && WC.step !== 'sending') wvRedrawBody();
  });
  return null;
}

async function loadWaiverData() {
  const btn    = document.getElementById('wv-load-btn');
  const statEl = document.getElementById('wv-load-status');
  // A mode switch mid-load bumps loadSeq; this run then drops its results.
  const seq = WV.loadSeq = (WV.loadSeq || 0) + 1;
  WV.loading = true;
  if (btn) { btn.disabled = true; btn.textContent = 'Loading…'; }
  if (statEl) statEl.textContent = '';

  try {
    if (statEl) statEl.textContent = 'Loading players…';
    await loadPlayers();

    // Upcoming-week projections — overlaps the fetches below.
    const projP = wvLoadWeekProj();

    // ESPN, MFL and Yahoo leagues join S.leagues after Sleeper's. Scanning before
    // they're in would leave them out until the next Refresh.
    if (statEl) statEl.textContent = 'Loading leagues and values…';
    const [fcMap] = await Promise.all([wvLoadFcKey(WV_FC_DEFAULT[WV.mode]), Promise.resolve(S.espnReady).catch(() => {})]);
    if (seq !== WV.loadSeq) return;
    WV.fcMap = fcMap;
    WV.fcFailed = {};   // Refresh asks again

    // loadUser() fires the per-league detail fetches without awaiting them, and
    // both rsLeagueCategory and lsIsGuillotine read S.leagueDetails — so settle
    // the stragglers first or a slow league gets miscategorised on a cold tab.
    await Promise.all(S.leagues
      .filter(lg => lg.source !== 'espn' && !S.leagueDetails[lg.league_id])
      .map(lg => api('/league/' + lg.league_id)
        .then(d => { if (d) S.leagueDetails[lg.league_id] = d; }).catch(() => {})));

    // Only scan leagues matching the current mode
    const allTarget = wvLeagues();

    // Filter out leagues whose startup or rookie draft isn't complete yet
    if (statEl) statEl.textContent = 'Checking draft status…';
    const nflSeason = S.nflState?.season || new Date().getFullYear().toString();
    const eligible = [];
    let skipped = 0;
    await Promise.all(allTarget.map(async lg => {
      if (lg.source === 'espn') { eligible.push(lg); return; }
      let status = RS.leagueDraftInfo[lg.league_id]?.draftStatus;
      if (status === undefined) {
        try {
          const r = await fetch(`/api/sleeper/league/${lg.league_id}/drafts`);
          const drafts = r.ok ? (await r.json() || []) : [];
          const cur = drafts.find(d => d.season === nflSeason);
          status = cur?.status;
          if (!RS.leagueDraftInfo[lg.league_id]) {
            RS.leagueDraftInfo[lg.league_id] = { ridToSlot: null, tradedPicks: [], draftStatus: status };
          }
        } catch {}
      }
      if (status === 'pre_draft' || status === 'drafting') { skipped++; }
      else { eligible.push(lg); }
    }));

    if (seq !== WV.loadSeq) return;
    WV.rosteredByLeague = {}; WV.myByLeague = {}; // clear stale data before new load
    if (statEl) statEl.textContent = `Fetching ${eligible.length} leagues…`;
    // Season stats for the grid's per-league PPG — overlaps the roster fan-out.
    const statsP = ppgLoadStats();
    await Promise.all(eligible.map(lg => wvLoadLeagueRosters(lg)));
    await statsP;
    await projP;

    if (seq !== WV.loadSeq) return;
    // ESPN has no draft list to ask up front: near-empty rosters mean it hasn't drafted.
    for (const lg of eligible) {
      const owned = lg.source === 'espn' && WV.rosteredByLeague[lg.league_id];
      if (owned && owned.size < (lg.total_rosters || 10) * 8) { delete WV.rosteredByLeague[lg.league_id]; skipped++; }
    }
    // The grid keeps its league if it's still loaded.
    if (!eligible.some(lg => lg.league_id === WV.gridLeagueId)) WV.gridLeagueId = wvLoadedLeagues()[0]?.league_id || null;
    // Refresh re-reads the trending signal too.
    if (wvView() === 'trending' && WV.loaded) wvEnsureTrend(true);
    WV.loaded = true;
    WV.loading = false;
    WV.skippedCount = skipped;
    if (S.tab === 'waivers') renderWaivers();
  } catch(e) {
    const st = document.getElementById('wv-load-status');
    if (st && seq === WV.loadSeq) st.textContent = 'Error: ' + e.message;
  } finally {
    if (seq === WV.loadSeq) {
      WV.loading = false;
      const b = document.getElementById('wv-load-btn');
      if (b) { b.disabled = false; b.textContent = WV.loaded ? '↻ Refresh' : 'Load'; }
    }
  }
}

// Builds two sets per league: everyone rostered by ANYONE (the complement is the
// free-agent pool) and my own roster. A failed fetch stores NULL, not an empty
// Set — an empty one reads as "nobody owns anyone", which would paint the whole
// grid yellow and inflate every "# Available" count in the dynasty table.
async function wvLoadLeagueRosters(lg) {
  // crLoadLeagueOwnership (shared-utils.js) does the fetching and parsing —
  // the My Ranks grid needs exactly the same two sets, and this ESPN player
  // path is the kind of thing that drifts when it exists twice. It returns
  // null on failure, which is what these maps must store: an empty Set reads
  // as "nobody owns anyone" and would paint the grid yellow and inflate every
  // "# Available" count.
  const res = await crLoadLeagueOwnership({
    apiBase: '/api',
    leagueId: lg.league_id,
    espn: lg.source === 'espn',
    espnId: S.leagueDetails[lg.league_id]?._espnId,
    season: S.nflState?.season,
    swid: S.espnSettings?.swid,
    byName: S._playersByName,
    espnPid: luEspnPid,   // name + team + position: three Josh Johnsons are active
    sleeperUserId: S.userId,
    // Rostership may already hold every team for this league — skip the refetch.
    rosters: RS.leagueRosters[lg.league_id],
    copies: S.leagueDetails[lg.league_id]?._mfl?.copies || 1,
  });
  WV.rosteredByLeague[lg.league_id] = res && res.owned;
  WV.myByLeague[lg.league_id]       = res && res.mine;
}

// ── View by league ──────────────────────────────────────────────────────
// One league at a time, laid out like the Weekly Ranks Grid (and reusing its
// .rg-* CSS): the uploaded sheet as side-by-side positional columns, banded by
// tier, with ownership painted on top. The cross-league table this replaced
// answered "who is free SOMEWHERE"; this answers "what should I do in THIS
// league", which is the question you actually have on a Tuesday.
//   green = on my roster · yellow = free agent · dimmed = another team owns him
const WV_GRID_COLS = [['QB','QB'], ['RB','RB', true], ['WR','WR', true], ['TE','TE'], ['DEF','D/ST'], ['K','K']];
const WV_SPLIT_MIN = 40;   // same threshold as the ranks grid — below it a split is two stubs

// The list is ONE flat overall list, so the columns are re-cut from it by
// position, keeping the list's own order within each.
function wvGridCols() {
  const cols = {};
  for (const r of wvRanks().rows) {
    const raw = (r.pos || '').replace(/[^A-Za-z]/g, '');
    const pos = luNormPos(raw) || luNormPos(S.players[r.pid]?.position);
    if (!pos) continue;
    if (!cols[pos]) cols[pos] = [];
    cols[pos].push(r);
  }
  return cols;
}

// The league's own scoring, for season-to-date PPG. Null when it isn't known
// (an ESPN league whose mSettings didn't parse) — the grid then shows no PPG
// rather than a full-PPR number it can't label in a cell this small.
function wvLeagueScoring(lgId) {
  const d = S.leagueDetails[lgId];
  // An ESPN league whose lineup is loaded: its fixture's scoring object carries
  // ESPN's own K / D/ST season averages (ESPN_SEASON_AVG), so prefer it.
  const fix = d?.source === 'espn' ? LU.lineups.find(f => f.leagueId === lgId) : null;
  if (fix?.scoringSettings && Object.keys(fix.scoringSettings).length) return fix.scoringSettings;
  const ss = d?.source === 'espn' || String(lgId).startsWith('espn_') ? d?._espnScoring : d?.scoring_settings;
  return ss && Object.keys(ss).length ? ss : null;
}

// My rostered players the sheet doesn't put anywhere on the grid — the grid is
// the whole sheet, so they are invisible rather than merely low. `inGrid` is the
// pids the columns actually lay out (unfiltered), so a ranked IDP counts as
// missing too: from this view he is.
function wvUnrankedHtml(mine, inGrid, ppg) {
  if (!mine) return '';
  const order = ['QB','RB','WR','TE','K','DEF'];
  const rows = [...mine].map(String).filter(pid => pid !== '0' && !inGrid.has(pid)).map(pid => {
    const pos = luNormPos(S.players[pid]?.position) || crNormPos(S.players[pid]?.position) || '';
    const oi  = order.indexOf(pos);
    return { pid, pos, oi: oi < 0 ? order.length : oi, ppg: ppg(pid) };
  }).sort((a, b) => a.oi - b.oi || (b.ppg ?? -Infinity) - (a.ppg ?? -Infinity));
  if (!rows.length) return '';
  const name = e => `<span class="rg-un-p" title="${esc(e.pos)}">${esc(luPlayerName(e.pid))}`
    + (e.ppg != null ? `<em>${e.ppg.toFixed(1)}</em>` : '') + `</span>`;
  return `<div class="rg-unranked">
      <span class="rg-un-grp" title="On your roster in this league but not on the uploaded sheet, or at a position this grid does not lay out (IDP). The number is his season PPG in this league."><b>Your roster, not ranked:</b>${rows.map(name).join('<span class="rg-un-sep">·</span>')}</span>
    </div>`;
}

function wvSetGridLeague(v) {
  WV.gridLeagueId = v || null;
  wvRedrawBody();
}
function wvToggleFaOnly() {
  WV.gridFaOnly = !WV.gridFaOnly;
  wvRedrawBody();
}

function wvGridHtml() {
  const ranks = wvRanks().rows;
  if (!ranks.length) return wvEmptyRanksHtml();

  const leagues = wvLoadedLeagues();
  if (!leagues.length) return `<div class="empty-state"><p>No ${WV.mode} leagues loaded</p></div>`;

  const lgId  = leagues.some(lg => lg.league_id === WV.gridLeagueId) ? WV.gridLeagueId : leagues[0].league_id;
  const owned = WV.rosteredByLeague[lgId] || null;   // null = rosters didn't load; see wvLoadLeagueRosters
  const mine  = WV.myByLeague[lgId] || null;
  const gridLg  = leagues.find(lg => lg.league_id === lgId);
  const sleeper = !gridLg?.source || gridLg.source === 'sleeper';   // claims are Sleeper only
  const scoring = wvLeagueScoring(lgId);
  const ppg   = scoring ? pid => playerSeasonPpg(pid, scoring) : () => null;

  const cols    = wvGridCols();
  const present = WV_GRID_COLS.filter(([k]) => (cols[k] || []).length);
  if (!present.length) return `<div class="empty-state"><p>None of the ${ranks.length} ranked rows carry a position this grid lays out (QB/RB/WR/TE/D-ST/K)</p></div>`;

  // A row's state. Unmatched rows (no Sleeper id) can't be placed on either side
  // of the ownership line, so they stay unpainted rather than guessing.
  const state = r => {
    const pid = r.pid ? String(r.pid) : null;
    if (!pid || !owned)   return 'unk';
    if (mine && mine.has(pid)) return 'mine';
    return owned.has(pid) ? 'taken' : 'fa';
  };

  let faCount = 0;
  for (const r of ranks) if (state(r) === 'fa') faCount++;

  const leagueSel = `<select onchange="wvSetGridLeague(this.value)" style="max-width:280px;">
      ${leagues.map(lg => `<option value="${esc(lg.league_id)}" ${lg.league_id === lgId ? 'selected' : ''}>${esc(wvLeagueName(lg))}</option>`).join('')}
    </select>`;

  const note = !owned
    ? `<span style="font-size:0.6rem;color:var(--c-red);">rosters didn't load for this league — nothing highlighted</span>` : '';

  const controls = `<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:14px;">
      <span style="font-size:0.65rem;color:var(--brown-light);">League:</span>${leagueSel}
      <button class="ghost-btn rg-pill ${WV.gridFaOnly ? 'on' : ''}" style="font-size:0.64rem;" onclick="wvToggleFaOnly()">◎ Free agents only</button>
      <span style="font-size:0.6rem;color:var(--gold-light);">${faCount} ranked free agent${faCount === 1 ? '' : 's'}</span>
      ${note}${wvElsewhereHtml(gridLg)}
      <span style="flex:1;"></span>
      <span class="rg-legend">
        <span><i class="rg-sw-on"></i>my roster</span>
        <span><i class="rg-sw-fa"></i>free agent</span>
        <span><i class="rg-sw-plain"></i>rostered elsewhere</span>
      </span>
    </div>`;

  const navH = document.querySelector('.tab-bar')?.offsetHeight || 40;

  // Resolve every column's final row list FIRST, because --rg-tracks has to be
  // counted off the same lists that render. Splitting is decided on the FILTERED
  // length (a thinned column is exactly the two stubs WV_SPLIT_MIN exists to
  // avoid), so counting tracks off the unfiltered one leaves a dead track the
  // moment the FA filter is on.
  const built = present.map(([key, label, sp]) => {
    const full = cols[key];
    // Tier bands are computed over the FULL column before any filter or split,
    // and each row keeps its true index — otherwise the stripes restart halfway
    // down a split column, or realign every time the FA filter is toggled.
    const bands = [];
    for (let i = 0, b = 0; i < full.length; i++) {
      if (i > 0 && full[i].tier !== full[i - 1].tier) b ^= 1;
      bands.push(b);
    }
    const list = full.map((r, i) => [r, i]).filter(([r]) => !WV.gridFaOnly || state(r) === 'fa');
    return { key, label, bands, list, split: !!sp && list.length >= WV_SPLIT_MIN };
  });
  const tracks = built.reduce((n, c) => n + (c.split ? 2 : 1), 0);

  // Every pid the grid lays out, off the UNFILTERED columns — the FA filter
  // hiding my own players doesn't make them unranked.
  const inGrid = new Set();
  for (const [key] of present) for (const r of cols[key]) if (r.pid) inGrid.add(String(r.pid));

  const grid = `<div class="rg-wrap wv-grid" style="--rg-tracks:${tracks};">${built.map(({ label, bands, list, split }) => {
    if (!list.length) return `<div class="rg-col"><div class="rg-head" style="top:${navH}px;">${esc(label)} <em>0</em></div>
      <div class="rg-cell" style="color:var(--brown-light);font-style:italic;">none free</div></div>`;

    const cell = ([r, i]) => {
      const st  = state(r);
      const cls = st === 'mine' ? ' rg-on' : st === 'fa' ? ' rg-fa' : st === 'taken' ? ' wv-taken' : ' wv-unk';
      // With league scoring known, the cell carries the player's ACTUAL season
      // PPG in this league (the same helper the lineup rows and ranks grid use)
      // and the sheet's own PPG moves to the tooltip — two PPGs side by side
      // would be unreadable. Without it, the cell reads as it always did.
      const lp    = r.pid ? ppg(String(r.pid)) : null;
      const right = scoring || r.ppg == null ? esc(r.team || '') : r.ppg.toFixed(1);
      const gp    = lp != null ? playerSeasonGp(String(r.pid)) : 0;
      const tip = [r.team, r.opp ? 'opp ' + r.opp : '', r.bye ? 'bye ' + r.bye : '', r.tier ? 'tier ' + r.tier : '',
                   lp != null ? `${lp.toFixed(1)} PPG in this league over ${gp} game${gp === 1 ? '' : 's'}` : '',
                   scoring && r.ppg != null ? `sheet PPG ${r.ppg.toFixed(1)}` : '',
                   st === 'unk' ? 'no Sleeper match' : ''].filter(Boolean).join(' · ');
      const claim = st === 'fa' && sleeper ? ` rg-click" role="button" tabindex="0" onclick="wcOpenModal(${jsArg(String(r.pid))},${jsArg(lgId)})" onkeydown="if(event.key==='Enter')this.click()` : '';
      return `<div class="rg-cell${bands[i] ? ' rg-tier-b' : ''}${cls}${claim}" title="${esc(tip)}${claim ? ' · click to claim' : ''}">
        <span class="rg-rank">${r.posRank != null ? r.posRank : i + 1}</span>
        <span class="rg-name">${esc(r.name)}</span>
        <span class="rg-opp">${right}</span>
        ${scoring ? `<span class="rg-ppg wv-ppg">${lp != null ? lp.toFixed(1) : ''}</span>` : ''}
      </div>`;
    };
    const half = Math.ceil(list.length / 2);
    const body  = split
      ? `<div class="rg-halves"><div class="rg-half">${list.slice(0, half).map(cell).join('')}</div>`
        + `<div class="rg-half">${list.slice(half).map(cell).join('')}</div></div>`
      : list.map(cell).join('');
    return `<div class="rg-col${split ? ' rg-split' : ''}">
      <div class="rg-head" style="top:${navH}px;">${esc(label)} <em>${list.length}</em></div>${body}</div>`;
  }).join('')}</div>`;

  return controls + wvUnrankedHtml(owned ? mine : null, inGrid, ppg) + grid;
}

function wvRenderTable() {
  if (wvSearching()) return wvSearchHtml();
  return wvView() === 'league' ? wvGridHtml() : wvListHtml();
}

function wvSort(col) {
  if (WV.sortCol === col) {
    WV.sortDir *= -1;
  } else {
    WV.sortCol = col;
    WV.sortDir = (col === 'lead' || col === 'posRank' || col === 'tier' || col === 'name' || col === 'pos' || col === 'team') ? 1 : -1;
  }
  wvRedrawBody();
}

// Opening a player starts the claim panel (app/claims.js). Not while one is
// sending: the panel on screen is the only record of what went out.
function wvToggle(pid) {
  if (WC.step === 'sending') return;
  WV.expandedKey = WV.expandedKey === pid ? null : pid;
  if (WV.expandedKey) wcStart(pid, wvPickedLeagues().map(lg => lg.league_id));
  else wcStop();
  wvRedrawBody();
}

function wvSetMode(mode) {
  if (WV.mode === mode) return;
  WV.mode    = mode;
  WV.loaded  = false;
  WV.loading = false;
  WV.loadSeq = (WV.loadSeq || 0) + 1;   // orphan any load still running for the old mode
  WV.listShown = WV_LIST_PAGE;
  WV.expandedKey = null;
  wvSavePrefs();
  wvApplyWide('waivers');
  renderWaivers();
}

// Rankings CSV → [{name, pos, rank, pid}], read by the shared rankSheetParse
// (shared-core.js): columns found by header text in any order, Player + Rank
// (or Tier) required, Position / Team / Tier / Pos rank / PPG / Bye optional.
async function wvUploadRankings(input) {
  const file = input.files[0];
  if (!file) return;
  const text = await file.text();
  await loadPlayers();
  const R = wvRanks();
  let sheet;
  try { sheet = rankSheetParse(text); }
  catch (e) { R.csvError = e.message; wvRedrawSource(); return; }

  const rankings = [];
  let unmatched = 0;
  for (const r of sheet.rows) {
    const pid = (r.id && S.players[r.id] ? r.id : null) || luMatchRankRow(r.name, r.team);
    if (!pid) unmatched++;
    rankings.push({
      name: r.name, pos: r.pos || luNormPos(S.players[pid]?.position) || '', rank: r.rank, pid: pid || null,
      posRank: r.posRank, tier: r.tier != null ? String(r.tier) : null,
      team: r.team, ppg: r.ppg, bye: r.bye,
    });
  }
  Object.assign(R, { rows: rankings, unmatched, label: file.name, csvError: null,
                     cols: rankSheetSummary(sheet) + (sheet.warnings.length ? ' · ' + sheet.warnings.join(' ') : '') });
  wvRedrawSource();
  wvRedrawBody();
}
