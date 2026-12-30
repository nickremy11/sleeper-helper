// Trade History tab — my completed trades in every league and season, or only the ones
// with one manager. The maths is /trade-history.js.
//
// One read per league season, newest first, drawn as they arrive. Sleeper seasons come from
// the Record Book worker, which keeps a finished season for good, so only the first ever
// look at a league is slow.

const TH_RB = 'https://recordbook.ffhistorian.com/api/league';
const TH_FIRST = 2017, TH_ESPN_FIRST = 2018;   // Sleeper's first season; ESPN keeps transactions from 2018
const TH_PAGE = 40;
// A season nobody has read before costs Sleeper about 22 requests, so those are spaced out:
// 200+ seasons at full speed could get the Record Book's worker blocked for everyone.
const TH_LANES = 2, TH_COLD_WAIT = 1000;
const TH = {
  input: '', withMgr: null,    // the manager box, and who the results are for (null = everyone)
  managers: null,              // [{id, name, src, n}], n = leagues shared this year
  refs: null,                  // every league season I was in (thLoadRefs)
  hist: {},                    // {lid: {trades, owners, me?}} read this session
  rows: [], failed: [], notes: [],
  ran: false, running: false, seq: 0, done: 0, total: 0,
  season: '', q: '', shown: TH_PAGE,
  drafts: {}, values: {}, fc: null,   // filled for the trades on screen (thEnrich)
  userId: null,                // whose results these are
};

function renderTradeHistory() {
  if (TH.userId !== S.userId) {   // another account was loaded
    Object.assign(TH, { userId: S.userId, seq: TH.seq + 1, input: '', withMgr: null, managers: null, refs: null, hist: {}, rows: [], failed: [], notes: [], ran: false, running: false, error: null });
  }
  const me = S.auth?.sleeper_username || document.getElementById('u-input')?.value.trim() || 'You';
  setC(`<div>
    <div class="section-head"><h2>Trade History</h2><div class="section-head-line"></div></div>
    <div class="th-intro">Every trade you have made, in every league and season. Pick a manager to see only your trades with them, or leave it blank for all of them.</div>
    <div class="th-form">
      <span class="search-input th-me">${esc(me)}</span>
      <span class="th-vs">vs</span>
      <input id="th-with" class="search-input" list="th-managers" placeholder="Any manager" aria-label="Other manager (blank for all)"
        value="${esc(TH.input)}" autocomplete="off" onkeydown="if(event.key==='Enter')thRun()" />
      <datalist id="th-managers"></datalist>
      <button class="setup-btn" onclick="thRun()">View trades</button>
      <span class="setup-status" id="th-mgr-status" style="margin:0;"></span>
    </div>
    <div id="th-results"></div>
  </div>`);
  thFillManagers();
  if (TH.ran) thDraw();
}

// ── Managers ──────────────────────────────────────────────────────────────────
// The same idea as Find a Trade's list, but every league counts (closed to trades or
// not) and so do the other platforms' leaguemates, tagged with the platform.
const thMgrLabel = m => m.src === 'sleeper' ? m.name : `${m.name} (${PLATFORM_NAMES[m.src]})`;
async function thLoadManagers() {
  if (TH.managers) return TH.managers;
  await S.espnReady;
  const by = {};
  const add = (src, id, name) => {
    if (!id || !name || thIsMe(src, id)) return;
    (by[src + '|' + String(id).toLowerCase()] ||= { id, name, src, n: 0 }).n++;
  };
  await mapLimit(S.leagues, 12, async lg => {
    const src = lg.source || 'sleeper';
    if (src === 'espn') {
      const id = S.leagueDetails[lg.league_id]?._espnId;
      const d = await thEspnGet(id, sleeperSeason(), 'view=mTeam');
      (d.teams || []).forEach(t => add('espn', t.primaryOwner, shEspnLabel(d, t)));
      return;
    }
    (await leagueUsers(lg.league_id)).forEach(u => {
      const id = src === 'yahoo' && u.metadata?.yahoo_guid ? 'yh:' + u.metadata.yahoo_guid : u.user_id;
      add(src, id, u.display_name || u.username);
    });
  });
  return TH.managers = Object.values(by).sort((a, b) => b.n - a.n || a.name.localeCompare(b.name));
}
async function thFillManagers() {
  const st = t => { const el = document.getElementById('th-mgr-status'); if (el) el.textContent = t; };
  if (!TH.managers) st('loading managers…');
  try {
    const list = await thLoadManagers();
    const dl = document.getElementById('th-managers');
    if (!dl) return;
    dl.innerHTML = list.map(m => `<option value="${esc(thMgrLabel(m))}" label="${m.n} league${m.n === 1 ? '' : 's'} together"></option>`).join('');
    st('');
  } catch { st(''); }
}
// What was typed → a manager. Someone not in a league with me now is looked up on Sleeper.
async function thFindManager(typed) {
  const t = typed.toLowerCase();
  const list = await thLoadManagers().catch(() => []);
  const hit = list.find(m => thMgrLabel(m).toLowerCase() === t) || list.find(m => m.name.toLowerCase() === t);
  if (hit) return hit;
  const u = await api('/user/' + encodeURIComponent(typed)).catch(() => null);
  if (!u?.user_id) throw new Error(`No manager called "${typed}" in your leagues or on Sleeper`);
  return { id: u.user_id, name: u.display_name || typed, src: 'sleeper', n: 0 };
}

// ── League seasons ────────────────────────────────────────────────────────────
const thMyId = src => src === 'espn' ? S.espnSettings?.swid : S.userId;
const thIsMe = (src, id) => { const me = thMyId(src); return !!me && String(id).toLowerCase() === String(me).toLowerCase(); };
const thCreds = { credentials: 'include' };
async function thEspnGet(id, season, qs) {
  const r = await fetch(`/api/espn/fantasy/${id}?${qs}&seasonId=${season}`, thCreds);
  if (!r.ok) throw new Error('ESPN ' + r.status);
  return r.json();
}

async function thSleeperRefs(userId) {
  const st = await getNflState();
  const last = Math.max(Number(st.season), Number(st.league_create_season) || 0);
  const years = Array.from({ length: last - TH_FIRST + 1 }, (_, i) => last - i);
  const got = await mapLimit(years, 6, y => apiRetry(`/user/${userId}/leagues/nfl/${y}`));
  if (got.some(g => g.status !== 'fulfilled')) throw new Error('Sleeper didn’t return every season, try again in a moment');
  const all = got.flatMap(g => g.value || []), byId = Object.fromEntries(all.map(l => [l.league_id, l]));
  const rootOf = l => { const seen = new Set(); while (byId[l.previous_league_id] && !seen.has(l.league_id)) { seen.add(l.league_id); l = byId[l.previous_league_id]; } return l.league_id; };
  return all.map(l => ({ src: 'sleeper', lid: l.league_id, season: String(l.season), name: l.name, root: rootOf(l),
                         dynasty: Number(l.settings?.type) === 2, draftId: l.draft_id || null }));
}
async function thEspnRefs() {
  await loadEspnSettings();
  const cfg = S.espnSettings;
  if (!cfg?.has_credentials || !cfg.league_ids?.length) return [];
  const cur = Number((await getNflState()).season);
  const got = await mapLimit(cfg.league_ids, 4, async id => {
    const d = await thEspnGet(id, cur, 'view=mSettings&view=mStatus');
    const years = [...new Set([cur, ...(d.status?.previousSeasons || []).map(Number)])].filter(y => y >= TH_ESPN_FIRST && y <= cur);
    return years.map(y => ({ src: 'espn', lid: `espn_${id}_${y}`, espnId: String(id), season: String(y), name: d.settings?.name || `ESPN ${id}`, live: y === cur }));
  });
  const bad = got.filter(g => g.status !== 'fulfilled').length;
  if (bad) TH.notes.push(`${bad} ESPN league${bad === 1 ? '' : 's'} couldn’t be read. Check your ESPN connection in your profile.`);
  return got.flatMap(g => g.value || []);
}
async function thPlatformRefs(src) {
  const r = await fetch(`/api/${src}/history`, thCreds);
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || 'HTTP ' + r.status);
  if (src === 'yahoo' && d.seasons?.length) shYahooAttribution();
  return (d.seasons || []).map(l => ({ src, lid: l.league_id, season: String(l.season), name: l.name }));
}
async function thLoadRefs() {
  if (TH.refs && !TH.notes.length) return TH.refs;   // an incomplete list is asked for again
  TH.notes = [];
  const other = !S.auth ? [] : await Promise.all([['espn', thEspnRefs], ['mfl', () => thPlatformRefs('mfl')], ['yahoo', () => thPlatformRefs('yahoo')]]
    .map(([src, fn]) => fn().catch(e => { TH.notes.push(`${PLATFORM_NAMES[src]} leagues are missing: ${e.message}`); return []; })));
  return TH.refs = [...await thSleeperRefs(S.userId), ...other.flat()].sort((a, b) => b.season - a.season);
}

// ── One league season ─────────────────────────────────────────────────────────
async function thGet(url, opts) {
  for (let i = 0; ; i++) {
    const r = await fetch(url, opts).catch(() => null);
    if (r?.ok) return r.json();
    const again = !r || r.status === 429 || r.status >= 500;
    if (!again || i >= 3) { const e = new Error('HTTP ' + (r?.status || 'failed')); e.status = r?.status; throw e; }
    await new Promise(res => setTimeout(res, 1500 * 2 ** i + Math.random() * 1000));
  }
}
async function thLoadHist(ref) {
  if (TH.hist[ref.lid]) return TH.hist[ref.lid];
  let h;
  if (ref.src === 'mfl' || ref.src === 'yahoo') h = await thGet(`/api/${ref.src}/history/${ref.lid}`, thCreds);
  else {
    try {
      h = await thGet(`${TH_RB}/${ref.lid}/trade-history`);
      if (ref.src === 'sleeper' && !h.cached) await new Promise(r => setTimeout(r, TH_COLD_WAIT));
    }
    catch (e) {
      // An ESPN league nobody has opened in the Record Book: read it with my own cookies.
      // Opening it there for them would make the league's history page public.
      if (ref.src !== 'espn' || e.status !== 404) throw e;
      h = await thEspnHistory(ref);
    }
  }
  return TH.hist[ref.lid] = h;
}
async function thEspnHistory(ref) {
  const key = `th_espn_v1_${ref.lid}`;
  if (!ref.live) { try { const c = JSON.parse(localStorage.getItem(key)); if (c) return c; } catch {} }
  const base = await thEspnGet(ref.espnId, ref.season, 'view=mTeam');
  const owners = Object.fromEntries((base.teams || []).map(t => [t.id, { id: t.primaryOwner || null, co: t.owners || [], name: shEspnOwner(base, t), team: shEspnTeamName(t) }]));
  // ESPN answers one scoring period at a time; 0 is the preseason.
  const parts = await mapLimit(Array.from({ length: 19 }, (_, p) => p), 6, p => thEspnGet(ref.espnId, ref.season, `view=mTransactions2&scoringPeriodId=${p}`));
  if (parts.some(p => p.status !== 'fulfilled')) throw new Error('ESPN didn’t return every week');
  const trades = thEspnTrades(parts.flatMap(p => p.value.transactions || []));
  const ids = [...new Set(trades.flatMap(t => Object.keys(t.adds)))].map(p => Number(p.slice(1)));
  if (ids.length) {
    const r = await fetch(`/api/espn/fantasy/${ref.espnId}?view=kona_player_info&seasonId=${ref.season}`,
      { ...thCreds, headers: { 'X-Fantasy-Filter': JSON.stringify({ players: { filterIds: { value: ids } } }) } });
    if (!r.ok) throw new Error('ESPN ' + r.status);
    const names = {};
    ((await r.json()).players || []).forEach(p => { names['e' + p.id] = { full_name: p.player?.fullName, position: ESPN_POS_MAP[p.player?.defaultPositionId] || '' }; });
    trades.forEach(t => { t._players = Object.fromEntries(Object.keys(t.adds).filter(p => names[p]?.full_name).map(p => [p, names[p]])); });
  }
  const h = { trades, owners };
  if (!ref.live) { try { localStorage.setItem(key, JSON.stringify(h)); } catch {} }
  return h;
}

// ── Run ───────────────────────────────────────────────────────────────────────
async function thRun(retry = false) {
  const box = document.getElementById('th-with');
  if (!retry && box) TH.input = box.value.trim();
  const seq = ++TH.seq, live = () => seq === TH.seq;
  Object.assign(TH, { ran: true, running: true, rows: [], failed: [], done: 0, total: 0, shown: TH_PAGE, error: null });
  if (!retry) TH.season = TH.q = '';
  thDraw();
  try {
    if (S.auth) await S.espnReady;
    const [mgr] = await Promise.all([TH.input ? thFindManager(TH.input) : null, loadPlayers()]);
    if (mgr && thIsMe(mgr.src, mgr.id)) throw new Error('Pick someone other than yourself');
    let refs = await thLoadRefs();
    if (mgr) {
      refs = refs.filter(r => r.src === mgr.src);
      // Only the seasons we shared, so one manager is a handful of reads.
      if (mgr.src === 'sleeper') {
        const theirs = new Set((await thSleeperRefs(mgr.id)).map(r => r.lid));
        refs = refs.filter(r => theirs.has(r.lid));
      }
    }
    if (!live()) return;
    TH.withMgr = mgr; TH.total = refs.length;
    let drawn = 0;
    await mapLimit(refs, TH_LANES, async ref => {
      if (!live()) return;
      try {
        const h = await thLoadHist(ref);
        if (live()) TH.rows.push(...thTradesOf(ref, h, { myId: thMyId(ref.src), withId: mgr?.id }));
      } catch { if (live()) TH.failed.push(ref); }
      if (!live()) return;
      TH.done++;
      if (Date.now() - drawn > 1000) { drawn = Date.now(); thDraw(); }
    });
  } catch (e) { if (live()) TH.error = e; }
  if (!live()) return;
  TH.running = false;
  thDraw();
}

// ── Pick names and FantasyCalc values, only for the trades on screen ──────────
const thDraftKey = (ref, season) => `${ref.root}|${season}`;
const thDraftFor = ref => season => TH.drafts[thDraftKey(ref, season)] || null;
async function thEnrich(rows) {
  if (TH.running) return;
  const jobs = [], byKey = Object.fromEntries((TH.refs || []).filter(r => r.src === 'sleeper').map(r => [thDraftKey(r, r.season), r]));
  for (const { ref, tx } of rows) {
    if (ref.src !== 'sleeper') continue;
    for (const p of (tx.draft_picks || [])) {
      const k = thDraftKey(ref, p.season), lg = byKey[k];
      if (k in TH.drafts || !lg?.draftId) continue;
      TH.drafts[k] = null;
      jobs.push(() => thGet(`${TH_RB}/${lg.lid}/draft?draftId=${lg.draftId}`).then(d => { TH.drafts[k] = thDraft(d, lg.dynasty); }));
    }
    if (ref.dynasty && !(ref.lid in TH.values)) {
      TH.values[ref.lid] = null;
      jobs.push(() => thGet(`${TH_RB}/${ref.lid}/trade-values`).then(v => { TH.values[ref.lid] = v; }));
    }
  }
  if (!TH.fc && rows.some(r => r.ref.dynasty)) {
    TH.fc = {};
    jobs.push(() => thGet('/api/fantasycalc').then(d => { TH.fc = { players: buildFcMap(d), picks: buildPickValueMap(d) }; }));
  }
  if (!jobs.length) return;
  await mapLimit(jobs, 6, j => j());
  if (!TH.running) thDrawList();
}

// ── Draw ──────────────────────────────────────────────────────────────────────
function thName(pid, own) {
  const p = own?.[pid] || S.players[pid];
  const nm = p ? p.full_name || sleeperName(p) : '';
  return nm ? nm + (p.position ? ` (${p.position})` : '') : `Player #${pid}`;
}
// Site rule: username first, except ESPN, where the team name leads.
function thOwner(row, rid) {
  const o = row.owners[rid] || {};
  return row.ref.src === 'espn' ? shOwnerName(o.team, o.name, 'Team ' + rid) : shOwnerName(o.name, o.team, 'Team ' + rid);
}
const thItems = (row, rid) => thReceived(row, rid, { nameOf: thName, ownerName: r => thOwner(row, r), draftFor: thDraftFor(row.ref) });

function thDraw() {
  const el = S.tab === 'tradehistory' && document.getElementById('th-results');
  if (!el) return;
  if (TH.error) { el.innerHTML = errHtml(TH.error); return; }
  const typing = document.activeElement?.id === 'th-q';
  const caret = typing ? document.activeElement.selectionStart : 0;
  thSort(TH.rows);
  const seasons = [...new Set(TH.rows.map(r => String(r.ref.season)))].sort((a, b) => b - a);
  const leagues = new Set(TH.rows.map(r => r.ref.root || r.ref.espnId || r.ref.name)).size;
  const who = TH.withMgr ? ` with ${esc(TH.withMgr.name)}` : '';
  const n = TH.rows.length;
  const notes = [...TH.notes.map(esc)];
  if (TH.failed.length && !TH.running) notes.push(`${TH.failed.length} league season${TH.failed.length === 1 ? '' : 's'} couldn’t be read, so trades may be missing. <button class="ghost-btn" onclick="thRun(true)">Try again</button>`);
  if (TH.running && !n) {
    el.innerHTML = loading(TH.total ? `Reading league seasons, ${TH.done} of ${TH.total}` : 'Finding your leagues');
    return;
  }
  el.innerHTML = `
    ${n ? `<div class="th-bar">
      <span class="th-count">${n} trade${n === 1 ? '' : 's'}${who} in ${leagues} league${leagues === 1 ? '' : 's'}</span>
      <select id="th-season" class="tracker-select" aria-label="Season" onchange="TH.season=this.value;TH.shown=TH_PAGE;thDrawList()">
        <option value="">All seasons</option>${seasons.map(y => `<option${y === String(TH.season) ? ' selected' : ''}>${y}</option>`).join('')}</select>
      <input id="th-q" class="search-input" placeholder="Player, manager or league" aria-label="Filter trades" value="${esc(TH.q)}" oninput="TH.q=this.value;TH.shown=TH_PAGE;thDrawList()" />
      ${TH.running ? `<span class="setup-status" style="margin:0;">reading ${TH.done} of ${TH.total} league seasons…</span>` : ''}
    </div>` : ''}
    ${notes.map(t => `<div class="th-note">${t}</div>`).join('')}
    <div id="th-list"></div>`;
  if (typing) { const q = document.getElementById('th-q'); q?.focus(); q?.setSelectionRange(caret, caret); }
  thDrawList();
}

function thDrawList() {
  const el = S.tab === 'tradehistory' && document.getElementById('th-list');
  if (!el) return;
  const filtering = TH.season || TH.q.trim();
  const rows = !filtering ? TH.rows : TH.rows.filter(r => thMatches(r, TH, !TH.q.trim() ? '' :
    [r.ref.name, ...r.rids.flatMap(x => [thOwner(r, x), r.owners[x]?.name, r.owners[x]?.team, ...thItems(r, x).map(i => i.text)])].join(' ').toLowerCase()));
  if (!rows.length) {
    el.innerHTML = `<div class="empty-state"><p>${TH.rows.length ? 'No trades match that filter'
      : TH.withMgr ? `No trades with ${esc(TH.withMgr.name)}${TH.total ? '' : ', and no leagues in common'}` : 'No completed trades found'}</p></div>`;
    return;
  }
  const page = rows.slice(0, TH.shown);
  el.innerHTML = page.map(thCard).join('')
    + (rows.length > page.length ? `<div style="text-align:center;margin-top:12px;"><button class="ghost-btn" onclick="TH.shown+=TH_PAGE;thDrawList()">Show more (${rows.length - page.length} left)</button></div>` : '');
  thEnrich(page);
}

function thCard(row) {
  const { ref, tx, rids } = row;
  const when = tx.status_updated
    ? new Date(tx.status_updated).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
    : `${ref.season}${tx.leg ? ` · Week ${tx.leg}` : ''}`;
  const frozen = TH.values[ref.lid]?.[tx.transaction_id] || null, fc = TH.fc?.players ? TH.fc : null;
  const val = ref.dynasty && rids.length === 2 && (frozen || fc) && thPriced(row, thDraftFor(ref), p => S.players[p]?.position)
    ? thVerdict(...rids.map(r => thValue(row, r, { frozen, fc, draftFor: thDraftFor(ref) })), { frozen, fc }) : null;
  const worth = val?.some(v => v.then || v.now);
  const side = (rid, i) => {
    const items = thItems(row, rid), v = worth ? val[i] : null;
    return `<div class="th-side${v?.cls ? ' ' + v.cls : ''}">
      <div class="trade-side-lbl">${i ? esc(thOwner(row, rid)) + ' received' : 'You received'}</div>
      ${items.map(x => `<div class="${x.kind === 'player' ? 'trade-player' : 'trade-pick'}">${esc(x.text)}</div>`).join('') || '<div class="card-meta">Nothing</div>'}
      ${v ? thValueHtml(v) : ''}
    </div>`;
  };
  return `<div class="card th-card">
    <div class="th-head"><a class="card-link" href="/analyzer?league=${esc(ref.src === 'espn' ? 'espn_' + ref.espnId : ref.lid)}" target="_blank" rel="noopener">${esc(ref.name)}</a>
      ${ref.src === 'sleeper' ? '' : `<span class="badge badge-outline">${PLATFORM_NAMES[ref.src]}</span>`}
      <span class="th-date">${esc(when)}</span></div>
    <div class="th-sides">${rids.map(side).join('')}</div>
  </div>`;
}
function thValueHtml(v) {
  const f = x => x.toLocaleString('en-US');
  const bits = [v.then != null ? `Then ${f(v.then)}` : '', v.now != null ? `Now ${f(v.now)}` : ''].filter(Boolean).join(' → ');
  const d = v.delta == null ? '' : ` <span class="th-delta ${v.delta > 0 ? 'up' : v.delta < 0 ? 'down' : ''}">${v.delta > 0 ? '+' : ''}${v.delta}%</span>`;
  const tip = 'FantasyCalc value on the day of the trade and today' + (v.boost ? `. Includes ${v.boost}% for getting fewer pieces` : '');
  return `<div class="th-val" title="${tip}">${bits}${d}</div>`;
}
