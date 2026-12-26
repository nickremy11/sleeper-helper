// ROI Tracker tab

// ── 4d. ROI Tracker ──────────────────────────────────────────────────────────
// Dues / winnings / finish per league per year, with profit and ROI per season
// and all time. Money is entered by hand (or imported once from a spreadsheet);
// finishes are read from Sleeper and ESPN. Stored per account (/api/roi), so
// this tab is signed-in only.
//
// A tracker league is NOT a platform league id: Sleeper mints a new league_id
// every season. `ROI.leagues` ids are our own, and each season row carries that
// season's platform id in `ext_id` — that is how next year's renewal (linked by
// previous_league_id) lands on the same row instead of a new one.
const ROI = {
  owner:         null,   // S.auth.email the ledger was loaded for — reset on account switch
  loaded:        false,
  leagues:       {},     // id → {id, name, platform, buy_in, hidden, left_league, prizes}
  seasons:       {},     // roiKey(id, year) → {league_id, season, ext_id, dues, winnings, finish, auto_finish, auto_of, auto_facts}
  cur:           null,   // the NFL season being played (nflState.season)
  syncing:       false,
  synced:        false,
  syncedSleeper: false,  // a sync that ran before loadUser() set S.userId must run again
  status:        '',
  statusErr:     false,
  // key: 'name' | 'buyin' | 't:{dues|won|net|roi}' (all time) | 'y:{year}:{dues|winnings|finish}'
  sort:          { key: 'buyin', rev: false },
  sumSort:       null,   // By Season table; null = oldest year first
  showHidden:    false,
  needsOnly:     false,
  suggest:       {},   // {leagueId: prizes} another leaguemate entered
  sugId:         null, // whose suggestion is being reviewed
  hideLeft:      localStorage.getItem('roi_hide_left') === '1',
  editId:        null,   // league open in the edit panel
  imp:           null,   // null | {stage:'input', err?} | {stage:'preview', rows, years, match:[]}
  _saveQ:        Promise.resolve(),
};
const ROI_FIRST_SEASON = 2017;   // Sleeper's first season
const ROI_FIELDS = ['dues', 'winnings', 'finish'];
const roiKey   = (lid, yr) => lid + '|' + yr;
const roiNewId = () => 'r' + crypto.randomUUID().replace(/-/g, '').slice(0, 16);
const roiNorm  = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
const roiFinish = s => s.finish ?? s.auto_finish ?? null;   // hand-entered beats the platform's

// ── prizes → automatic winnings ──
// A league can store what each prize pays (`l.prizes`). The platform sync records the FACTS of a season
// (`s.auto_facts`: made the playoffs, #1 seed, points leader, weekly highs) and the winnings are worked out
// here from facts × prizes — so editing a prize re-prices every year at once. Placings use the effective
// finish (typed one wins). Anything typed into the Won cell beats all of it.
const ROI_PRIZES = [
  ['first', '1st place'], ['second', '2nd place'], ['third', '3rd place'],
  ['playoffs', 'Makes the playoffs'], ['seed1', 'Regular-season #1 seed'], ['seed2', 'Regular-season #2 seed'],
  ['points', 'Regular-season points leader'], ['weekly', 'Weekly high score (each week)'], ['survivor', 'Low score survivor winner'],
];
const roiPrizeOf   = l => l?.prizes || {};
const roiHasPrizes = l => ROI_PRIZES.some(([k]) => roiPrizeOf(l)[k] > 0);
// Low score survivor: each week the lowest score among the teams still alive is out; with two left, the higher
// score wins. `weeks` = consecutive regular-season weeks, each {teamId: points}. Returns {winner} once decided,
// {out: true} once `me` is eliminated, else null (still going).
function roiSurvivor(weeks, me) {
  let alive = Object.keys(weeks[0] || {});
  me = String(me);
  for (const w of weeks) {
    if (alive.length <= 1) break;
    const ranked = [...alive].sort((a, b) => (w[a] ?? 0) - (w[b] ?? 0));
    alive = alive.length === 2 ? [ranked[1]] : ranked.slice(1);
    if (!alive.includes(me)) return { out: true };
  }
  return alive.length === 1 ? { winner: alive[0] === me } : null;
}
const roiJson      = v => { try { return v ? (typeof v === 'string' ? JSON.parse(v) : v) : null; } catch { return null; } };
function roiAuto(s) {
  const l = ROI.leagues[s.league_id], p = roiPrizeOf(l), f = s.auto_facts, fin = roiFinish(s);
  if (!roiHasPrizes(l) || (!f && fin == null)) return null;
  const parts = [];
  const add = (label, amt) => { if (amt > 0) parts.push({ label, amt }); };
  if (fin >= 1 && fin <= 3) add(['1st', '2nd', '3rd'][fin - 1] + ' place', p[['first', 'second', 'third'][fin - 1]]);
  if (f?.po) add('Made the playoffs', p.playoffs);
  if (f?.s1) add('#1 seed', p.seed1);
  if (f?.s2) add('#2 seed', p.seed2);
  if (f?.sv) add('Low score survivor', p.survivor);
  if (f?.pl) add('Points leader', p.points);
  if (f?.w > 0 && p.weekly > 0) add(`Weekly high × ${f.w}`, p.weekly * f.w);
  return { amt: parts.reduce((t, x) => t + x.amt, 0), parts, done: !!f?.done };
}
// Typed winnings win; else what the prizes add up to; else nothing
const roiWon = s => s.winnings ?? roiAuto(s)?.amt ?? 0;

function roiMoney(n, signed) {
  if (n == null) return '';
  const abs = Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 });
  return (n < 0 ? '−' : signed && n > 0 ? '+' : '') + '$' + abs;
}
function roiPct(net, dues) {
  if (!(dues > 0)) return '—';
  const p = Math.round(net / dues * 100);
  return (p > 0 ? '+' : p < 0 ? '−' : '') + Math.abs(p) + '%';
}
function roiSignCls(n) { return n > 0 ? 'roi-pos' : n < 0 ? 'roi-neg' : ''; }
function roiOrd(n) { const s = ['th', 'st', 'nd', 'rd'], v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); }
// Blank, "-" and "x" mean "not paid / nothing" → null. 0 is a real amount.
// Anything else unreadable is NaN, so the caller can refuse it.
function roiParseMoney(raw) {
  const t = String(raw ?? '').trim();
  if (!t || /^[-–—x]$/i.test(t)) return null;
  const digits = t.replace(/[^0-9.]/g, '');
  if (!digits) return NaN;
  const neg = /^[-−(]/.test(t);
  return neg ? -Number(digits) : Number(digits);
}
function roiParseFinish(raw) {
  const t = String(raw ?? '').trim();
  if (!t || /^[-–—x]$/i.test(t)) return null;
  const m = t.match(/\d+/);
  return m ? parseInt(m[0], 10) : NaN;
}
function roiEnsureSeason(lid, yr) {
  return ROI.seasons[roiKey(lid, yr)] ||= { league_id: lid, season: yr, ext_id: null, dues: null, winnings: null, finish: null, auto_finish: null, auto_of: null, auto_facts: null };
}
function roiIndex() {   // {leagueId: {year: season}}
  const by = {};
  for (const s of Object.values(ROI.seasons)) (by[s.league_id] ||= {})[s.season] = s;
  return by;
}
function roiTally(list) {
  let dues = 0, won = 0, unpaid = 0, titles = 0;
  for (const s of list) {
    dues += s.dues || 0; won += roiWon(s);
    if (s.dues == null) unpaid++;
    if (roiFinish(s) === 1) titles++;
  }
  return { n: list.length, dues, won, net: won - dues, unpaid, titles };
}

// ── load / save ──
async function roiLoad() {
  const r = await fetch('/api/roi', { credentials: 'include' });
  if (!r.ok) throw new Error(r.status === 401 ? 'Your session expired — sign in again' : 'Could not load your ledger (HTTP ' + r.status + ')');
  const d = await r.json();
  ROI.leagues = {}; ROI.seasons = {};
  for (const l of d.leagues || []) ROI.leagues[l.id] = { ...l, hidden: !!l.hidden, left_league: !!l.left_league, prizes: roiJson(l.prizes) || {} };
  for (const s of d.seasons || []) ROI.seasons[roiKey(s.league_id, s.season)] = { ...s, auto_facts: roiJson(s.auto_facts) };
  ROI.loaded = true;
}
const roiReady = () => ROI.loaded && ROI.owner === S.auth?.email;
// The signed-in account's ledger, read once. League Summaries needs it too, so
// callers share one read: a second one landing late would undo an edit.
function roiEnsure() {
  if (roiReady()) return Promise.resolve();
  const owner = S.auth.email;
  if (ROI.owner !== owner) {
    Object.assign(ROI, { owner, loaded: false, loading: null, synced: false, syncedSleeper: false, editId: null, imp: null, status: '', statusErr: false, suggest: {}, sugId: null });
  }
  return (ROI.loading ||= (async () => {
    const st = await getNflState();
    ROI.cur = Number(st.season) || new Date().getFullYear();
    await roiLoad();
  })().finally(() => { ROI.loading = null; }));
}
// Payouts another leaguemate entered, for leagues with none (worker/src/roi-share.js
// checks both are members). Offered once: accepted it's a copy, dismissed it stays gone.
async function roiLoadSuggestions() {
  const owner = ROI.owner;
  try {
    const r = await fetch('/api/roi/suggestions', { credentials: 'include' });
    const j = await r.json();
    if (!r.ok || ROI.owner !== owner) return;
    ROI.suggest = j.suggestions || {};
    if (S.tab === 'roi' && Object.keys(ROI.suggest).length) roiRedrawWhenIdle();
  } catch {}   // only a convenience: the ledger works without it
}
function roiReviewSuggestion(id) {
  ROI.sugId = id; ROI.editId = null; ROI.imp = null;
  roiDraw();
  document.getElementById('roi-sug')?.scrollIntoView({ block: 'center', behavior: 'smooth' });
}
function roiSuggestHtml() {
  const l = ROI.leagues[ROI.sugId], p = l && ROI.suggest[l.id];
  if (!p || roiHasPrizes(l)) return '';
  return `<div class="roi-panel" id="roi-sug">
    <h3>Payouts for ${esc(l.name)}</h3>
    <div class="roi-row">${ROI_PRIZES.filter(([k]) => p[k] > 0).map(([k, label]) => `<span>${label}: <b>${esc(roiMoney(p[k]))}</b></span>`).join('')}</div>
    <p class="roi-note">Entered by another leaguemate. Using them copies them once — you can edit them afterwards, and later changes on either side don't carry over.</p>
    <div class="roi-row">
      <button class="ghost-btn" onclick="roiAcceptSuggestion()">Use these payouts</button>
      <button class="ghost-btn" onclick="roiDismissSuggestion()">Dismiss — don't suggest again</button>
      <button class="ghost-btn" onclick="roiReviewSuggestion(null)">Close</button>
    </div>
  </div>`;
}
function roiAcceptSuggestion() {
  const l = ROI.leagues[ROI.sugId], p = l && ROI.suggest[l.id];
  if (!p || roiHasPrizes(l)) return;
  l.prizes = { ...p };
  delete ROI.suggest[l.id];
  ROI.sugId = null;
  roiSave({ leagues: [l] });
  if (ROI.syncing) ROI.again = true; else roiSync();
  roiDraw();
}
async function roiDismissSuggestion() {
  const id = ROI.sugId;
  if (!id) return;
  ROI.sugId = null;
  delete ROI.suggest[id];
  roiDraw();
  try {
    const r = await fetch('/api/roi/dismiss', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ league: id }) });
    if (!r.ok) throw new Error('HTTP ' + r.status);
  } catch (e) { roiSetStatus("Couldn't save that dismissal: " + e.message, true); }
}
// Saves run one at a time, in order, so a quick run of edits can't land out of
// order. Resolves true/false — never rejects; a failure is shown in the status line.
function roiSave({ leagues = [], seasons = [], deleteLeagues = [], deleteSeasons = [] }) {
  const body = JSON.stringify({ leagues: leagues.map(l => ({ ...l, hidden: l.hidden ? 1 : 0, left_league: l.left_league ? 1 : 0 })), seasons, deleteLeagues, deleteSeasons });
  ROI._saveQ = ROI._saveQ.then(async () => {
    try {
      const r = await fetch('/api/roi', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || j.error) throw new Error(j.error || 'HTTP ' + r.status);
      return true;
    } catch (e) {
      roiSetStatus("Couldn't save: " + e.message + ' — reload the page before editing more.', true);
      return false;
    }
  });
  return ROI._saveQ;
}
function roiSetStatus(msg, err) {
  ROI.status = msg; ROI.statusErr = !!err;
  const el = document.getElementById('roi-status');
  if (el) { el.textContent = msg; el.className = 'roi-status' + (err ? ' err' : ''); }
}

// ── sync: find every league-season, read finishes ──
async function roiPool(items, n, fn) {
  let i = 0;
  const worker = async () => { while (i < items.length) { const it = items[i++]; try { await fn(it); } catch {} } };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
}

async function roiSync() {
  if (ROI.syncing) return;
  ROI.syncing = true;
  ROI.syncedSleeper = !!S.userId;
  roiSetStatus('Reading your league history…');
  const ctx = { extIndex: {}, L: new Set(), S: new Set(), created: 0, finishes: 0, facts: 0, espnFail: 0, errs: [] };
  ctx.touch = s => ctx.S.add(roiKey(s.league_id, s.season));
  ctx.setFacts = (s, f) => { if (f && JSON.stringify(f) !== JSON.stringify(s.auto_facts)) { s.auto_facts = f; ctx.touch(s); ctx.facts++; } };
  for (const s of Object.values(ROI.seasons)) if (s.ext_id) ctx.extIndex[s.ext_id] = s.league_id;
  try {
    await Promise.all([
      roiSyncSleeper(ctx).catch(e => ctx.errs.push('Sleeper: ' + e.message)),
      roiSyncEspn(ctx).catch(e => ctx.errs.push('ESPN: ' + e.message)),
    ]);
    if (ctx.espnFail) ctx.errs.push(`${ctx.espnFail} ESPN league${ctx.espnFail === 1 ? '' : 's'} couldn't be read — check your cookies in your profile`);
    if (!S.userId) ctx.errs.push('no Sleeper username on your profile, so Sleeper leagues were skipped');
    const leagues = [...ctx.L].map(id => ROI.leagues[id]).filter(Boolean);
    const seasons = [...ctx.S].map(k => ROI.seasons[k]).filter(Boolean);
    const ok = (leagues.length || seasons.length) ? await roiSave({ leagues, seasons }) : true;
    if (ok) {
      const bits = [];
      if (ctx.created)  bits.push(ctx.created + ' new league' + (ctx.created === 1 ? '' : 's'));
      if (ctx.finishes) bits.push(ctx.finishes + ' finish' + (ctx.finishes === 1 ? '' : 'es') + ' pulled');
      if (ctx.facts)    bits.push(ctx.facts + ' season' + (ctx.facts === 1 ? '' : 's') + ' of prize data');
      roiSetStatus('Synced' + (bits.length ? ' — ' + bits.join(', ') : ', nothing new') + (ctx.errs.length ? ' · ' + ctx.errs.join(' · ') : ''), ctx.errs.length > 0);
    }
  } finally {
    ROI.syncing = false;
    ROI.synced  = true;
  }
  if (ROI.again) { ROI.again = false; roiSync(); }   // a prize was edited while this ran
  else roiLoadSuggestions();
  if (S.tab === 'roi') roiRedrawWhenIdle();
}

// Every league I was in, every season since 2017. /user/{id}/leagues lists only
// leagues I was actually in that year, so membership is free — and a renewal's
// previous_league_id only links to a season that's also in the list, so a chain
// starts the year I joined rather than the year the league was founded.
async function roiSyncSleeper(ctx) {
  if (!S.userId) return;
  const st   = await getNflState();
  const last = Number(st.league_create_season || st.season);
  const yrs  = [];
  for (let y = ROI_FIRST_SEASON; y <= last; y++) yrs.push(y);
  const lists = await Promise.all(yrs.map(y => api(`/user/${S.userId}/leagues/nfl/${y}`).catch(() => null)));
  if (lists.every(x => x == null)) throw new Error("couldn't read your leagues");
  const byId = {};
  for (const lg of lists.flat()) if (lg?.league_id) byId[lg.league_id] = lg;
  const rootOf = id => {
    const seen = new Set();
    while (byId[byId[id]?.previous_league_id] && !seen.has(id)) { seen.add(id); id = byId[id].previous_league_id; }
    return id;
  };
  const chains = {};
  for (const id of Object.keys(byId)) (chains[rootOf(id)] ||= []).push(byId[id]);

  const jobs = [], factJobs = [];
  for (const chain of Object.values(chains)) {
    chain.sort((a, b) => a.season - b.season);
    let lid = chain.map(lg => ctx.extIndex[lg.league_id]).find(id => id && ROI.leagues[id]);
    if (!lid) {
      lid = roiNewId();
      ROI.leagues[lid] = { id: lid, name: chain[chain.length - 1].name || 'Sleeper league', platform: 'sleeper', buy_in: null, hidden: false };
      ctx.L.add(lid); ctx.created++;
    }
    for (const lg of chain) {
      const s = roiEnsureSeason(lid, Number(lg.season));
      if (!s.ext_id) { s.ext_id = lg.league_id; ctx.touch(s); }   // never re-point a season someone merged
      ctx.extIndex[lg.league_id] = lid;
      if (s.ext_id === lg.league_id && s.auto_finish == null && (lg.status === 'complete' || roiMaybeOut(lg, st))) jobs.push({ s, lg });
      // Prize facts: only for leagues that store prizes, re-read each sync until the season is complete
      if (s.ext_id === lg.league_id && roiHasPrizes(ROI.leagues[lid]) && !s.auto_facts?.done
          && ['in_season', 'post_season', 'complete'].includes(lg.status) && Number(lg.season) <= Number(st.season)) factJobs.push({ s, lg, l: ROI.leagues[lid] });
    }
  }
  let done = 0;
  await roiPool(jobs, 6, async ({ s, lg }) => {
    const f = await roiSleeperFinish(lg);
    if (f) { s.auto_finish = f.finish; s.auto_of = f.of; ctx.touch(s); ctx.finishes++; }
    roiSetStatus(`Reading finishes from Sleeper… ${++done} of ${jobs.length}`);
  });
  done = 0;
  await roiPool(factJobs, 6, async ({ s, lg, l }) => {
    ctx.setFacts(s, await roiSleeperFacts(lg, s.auto_facts, roiPrizeOf(l)));
    roiSetStatus(`Reading prize data from Sleeper… ${++done} of ${factJobs.length}`);
  });
}

// What a Sleeper season says I earned. Regular-season facts wait until every team's record holds the
// whole regular season; weekly highs are counted week by week as they bank (only new weeks are fetched).
async function roiSleeperFacts(lg, prev, prizes) {
  const weekly = prizes.weekly > 0, survivor = prizes.survivor > 0;
  const done  = lg.status === 'complete';
  const start = Number(lg.settings?.playoff_week_start) || 0;
  const [rosters, bracket] = await Promise.all([
    api(`/league/${lg.league_id}/rosters`),
    api(`/league/${lg.league_id}/winners_bracket`).catch(() => []),
  ]);
  const me = (rosters || []).find(r => r.owner_id === S.userId || (r.co_owners || []).includes(S.userId));
  if (!me) return null;
  const f = { done };
  if (!(start > 0) || lg.settings?.type === 3) return f;   // points-only / guillotine: nothing to read
  const st  = r => r.settings || {};
  const per = lg.settings?.league_average_match === 1 ? 2 : 1;
  const banked = Math.min(...rosters.map(r => ((st(r).wins || 0) + (st(r).losses || 0) + (st(r).ties || 0)) / per));
  const win = r => (st(r).wins || 0) + (st(r).ties || 0) / 2;
  const pts = r => (st(r).fpts || 0) + (st(r).fpts_decimal || 0) / 100;
  if (done || banked >= start - 1) {
    const order = [...rosters].sort((a, b) => win(b) - win(a) || pts(b) - pts(a));
    f.s1 = order[0] === me; f.s2 = order[1] === me;
    f.pl = pts(me) >= Math.max(...rosters.map(pts));
    if ((bracket || []).length) f.po = bracketRosterIds(bracket).has(me.roster_id);
  }
  if (weekly || survivor) {
    // Weekly highs only need new weeks; the survivor game needs every week's scores, so it rereads them all
    const all = survivor;
    let w = !all && prev?.wk != null ? prev.w || 0 : 0, wk = all ? 0 : prev?.wk || 0;
    const weeks = [];
    for (let k = wk + 1; k <= Math.min(banked, start - 1); k++) {
      const ms   = await api(`/league/${lg.league_id}/matchups/${k}`);
      const mine = (ms || []).find(m => m.roster_id === me.roster_id);
      const top  = Math.max(0, ...(ms || []).map(m => m.points || 0));
      if (mine && top > 0 && (mine.points || 0) >= top) w++;
      weeks.push(Object.fromEntries((ms || []).map(m => [m.roster_id, m.points || 0])));
      wk = k;
    }
    if (weekly) { f.w = w; f.wk = wk; }
    if (survivor) { const r = roiSurvivor(weeks, me.roster_id); if (r) f.sv = !!r.winner; }
  }
  return f;
}

// A league still being played whose regular season has ended: worth looking at, because a team
// that missed the playoffs already has its finish. Guillotine and no-playoff leagues have no such moment.
// Sleeper calls a league 'post_season' once its playoffs start, and in December `league_create_season`
// already reads next year — so "this season" is `st.season`, not the sync's `last`.
function roiMaybeOut(lg, st) {
  const start = Number(lg.settings?.playoff_week_start) || 0;
  return (lg.status === 'in_season' || lg.status === 'post_season') && Number(lg.season) === Number(st.season)
    && start > 0 && lg.settings?.type !== 3 && Number(st.leg ?? st.week) >= start;
}
// Playoff teams take their bracket placing; everyone else their regular-season
// rank (wins, then points for — Sleeper's own standings order) — consolation games never count.
// A league that isn't finished answers only for a team that missed the playoffs (null otherwise,
// so it's asked again next sync): the bracket exists, I'm not in it, and every team's record
// already holds the whole regular season (Sleeper flips the week before it banks the last results).
async function roiSleeperFinish(lg) {
  const done = lg.status === 'complete';
  const [rosters, bracket] = await Promise.all([
    api(`/league/${lg.league_id}/rosters`),
    api(`/league/${lg.league_id}/winners_bracket`).catch(() => []),
  ]);
  const me = (rosters || []).find(r => r.owner_id === S.userId || (r.co_owners || []).includes(S.userId));
  if (!me) return null;
  const st  = r => r.settings || {};
  if (!done) {
    const per = lg.settings?.league_average_match === 1 ? 2 : 1;   // a median league banks two games a week
    const banked = Math.min(...rosters.map(r => ((st(r).wins || 0) + (st(r).losses || 0) + (st(r).ties || 0)) / per));
    if (!(bracket || []).length || bracketRosterIds(bracket).has(me.roster_id)
        || banked < Number(lg.settings.playoff_week_start) - 1) return null;
  }
  const win = r => (st(r).wins || 0) + (st(r).ties || 0) / 2;
  const pts = r => (st(r).fpts || 0) + (st(r).fpts_decimal || 0) / 100;
  let finish = [...rosters].sort((a, b) => win(b) - win(a) || pts(b) - pts(a)).indexOf(me) + 1;
  // Placement games carry p (1 = title game, 3 = 3rd-place game, …): winner takes p, loser p+1
  for (const m of bracket || []) {
    if (!m.p) continue;
    if (m.w === me.roster_id) finish = m.p;
    else if (m.l === me.roster_id) finish = m.p + 1;
  }
  return { finish, of: rosters.length };
}

async function roiEspnRead(id, yr, sched) {   // sched adds the schedule (every week's scores) — only prize leagues need it
  const r = await fetch(`/api/espn/fantasy/${id}?view=mTeam&view=mSettings&view=mStatus${sched ? '&view=mMatchupScore' : ''}&seasonId=${yr}`, { credentials: 'include' });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}
// null = I had no team that season. rankCalculatedFinal is 0 until the season
// is decided, so an in-progress season reports a member with no finish yet — except a team
// that missed the playoffs: once the playoffs have begun its seed IS its finish.
function roiEspnFinish(d, swid) {
  const teams = d.teams || [];
  const team  = espnMyTeam(teams, swid);
  if (!team) return null;
  const final = team.rankCalculatedFinal || 0;
  const seed  = team.playoffSeed || 0;
  const cut   = d.settings?.scheduleSettings?.playoffTeamCount || 0;
  const regular = d.settings?.scheduleSettings?.matchupPeriodCount || 0;
  const out = cut && seed > cut && regular && (d.status?.currentMatchupPeriod || 0) > regular;
  return { finish: !final ? (out ? seed : null) : (cut && seed > cut ? seed : final), of: teams.length };
}
// What an ESPN season says I earned (same facts as Sleeper's). Points and weekly highs come off the schedule
// — the team record can include playoff games — counting only regular-season weeks ESPN has scored.
function roiEspnFacts(d, swid, yr, cur, prizes) {
  const teams = d.teams || [], team = espnMyTeam(teams, swid);
  if (!team) return null;
  const ss = d.settings?.scheduleSettings || {};
  const cut = ss.playoffTeamCount || 0, regular = ss.matchupPeriodCount || 0;
  const done = (team.rankCalculatedFinal || 0) > 0 || yr < cur;
  const f = { done };
  const regDone = done || (regular && (d.status?.currentMatchupPeriod || 0) > regular);
  const weeks = {};   // week → {teamId: points}
  for (const m of d.schedule || []) {
    if (!m.matchupPeriodId || m.matchupPeriodId > regular || !m.home || (m.winner || 'UNDECIDED') === 'UNDECIDED') continue;
    const w = weeks[m.matchupPeriodId] ||= {};
    w[m.home.teamId] = m.home.totalPoints || 0;
    if (m.away) w[m.away.teamId] = m.away.totalPoints || 0;
  }
  if (regDone) {
    const seed = team.playoffSeed || 0;
    if (cut && seed) { f.po = seed <= cut; f.s1 = seed === 1; f.s2 = seed === 2; }
    const tot = {};
    for (const w of Object.values(weeks)) for (const [id, v] of Object.entries(w)) tot[id] = (tot[id] || 0) + v;
    const mine = tot[team.id] || 0;
    if (mine > 0) f.pl = mine >= Math.max(...Object.values(tot));
  }
  if (prizes.survivor > 0) {
    const ws = Object.keys(weeks).map(Number).sort((a, b) => a - b).map(k => weeks[k]);
    const r = roiSurvivor(ws, team.id);
    if (r) f.sv = !!r.winner;
  }
  if (prizes.weekly > 0) {
    f.w = Object.values(weeks).filter(w => { const top = Math.max(...Object.values(w)); return top > 0 && (w[team.id] || 0) >= top; }).length;
  }
  return f;
}
// ESPN keeps one league id for life, so every season shares ext_id espn_{id}.
// Past seasons come from the current season's status.previousSeasons.
async function roiSyncEspn(ctx) {
  await loadEspnSettings();
  const cfg = S.espnSettings;
  if (!cfg?.has_credentials || !cfg.league_ids?.length) return;
  const cur = Number((await getNflState()).season);
  await roiPool(cfg.league_ids, 4, async id => {
    const ext = 'espn_' + id;
    let curD;
    let lid = ROI.leagues[ctx.extIndex[ext]] ? ctx.extIndex[ext] : null;
    const needSched = () => !!lid && (roiPrizeOf(ROI.leagues[lid]).weekly > 0 || roiPrizeOf(ROI.leagues[lid]).points > 0 || roiPrizeOf(ROI.leagues[lid]).survivor > 0);
    try { curD = await roiEspnRead(id, cur, needSched()); } catch { ctx.espnFail++; return; }
    const take = (yr, d) => {
      const f = roiEspnFinish(d, cfg.swid);
      if (!f) return;
      if (!lid) {
        lid = roiNewId();
        ROI.leagues[lid] = { id: lid, name: curD.settings?.name || d.settings?.name || 'ESPN league ' + id, platform: 'espn', buy_in: null, hidden: false };
        ctx.L.add(lid); ctx.created++; ctx.extIndex[ext] = lid;
      }
      const s = roiEnsureSeason(lid, yr);
      if (!s.ext_id) { s.ext_id = ext; ctx.touch(s); }
      if (s.ext_id === ext && f.finish != null && s.auto_finish == null) { s.auto_finish = f.finish; s.auto_of = f.of; ctx.touch(s); ctx.finishes++; }
      if (s.ext_id === ext && roiHasPrizes(ROI.leagues[lid]) && !s.auto_facts?.done) ctx.setFacts(s, roiEspnFacts(d, cfg.swid, yr, cur, roiPrizeOf(ROI.leagues[lid])));
    };
    take(cur, curD);
    const past = (curD.status?.previousSeasons || []).map(Number).filter(y => y >= 2018 && y < cur);
    for (const yr of past) {
      const old = lid && ROI.seasons[roiKey(lid, yr)];
      if (old && old.auto_finish != null && !(roiHasPrizes(ROI.leagues[lid]) && !old.auto_facts?.done)) continue;
      try { take(yr, await roiEspnRead(id, yr, needSched())); } catch {}
    }
  });
}

// ── render ──
async function renderRoi() {
  const head = '<div class="section-head"><h2>ROI Tracker</h2><div class="section-head-line"></div></div>';
  if (!S.auth) {
    setC(head + '<div class="empty-state"><p>Sign in to track dues, winnings and finishes — your ledger is saved to your account.</p></div>');
    return;
  }
  if (!roiReady()) {
    setC(head + loading('Loading your ledger…'));
    try { await roiEnsure(); } catch (e) { setC(head + errHtml(e)); return; }
    if (S.tab !== 'roi') return;
  }
  if (!ROI.syncing && (!ROI.synced || (S.userId && !ROI.syncedSleeper))) roiSync();
  roiDraw();
}

// A sync can finish while someone is typing in a cell; a full redraw then would
// throw their cursor away, so it waits until focus leaves the table.
function roiRedrawWhenIdle() {
  const wrap = document.getElementById('roi-wrap');
  if (!wrap || !wrap.contains(document.activeElement)) { roiDraw(); return; }
  wrap.addEventListener('focusout', function h(e) {
    if (e.relatedTarget && wrap.contains(e.relatedTarget)) return;
    wrap.removeEventListener('focusout', h);
    setTimeout(roiDraw, 0);
  });
}

function roiYears(by, leagues) {
  let lo = ROI.cur, hi = ROI.cur + 1;   // next season is always open — dues get paid ahead
  for (const l of leagues) for (const y of Object.keys(by[l.id] || {})) { lo = Math.min(lo, +y); hi = Math.max(hi, +y); }
  const out = [];
  for (let y = lo; y <= hi; y++) out.push(y);
  return out;
}
// Still waiting for payouts. Hidden and left leagues aren't on the to-do list.
const roiNeedsPrizes = l => !l.hidden && !l.left_league && !roiHasPrizes(l);
// Leagues I've left always list last (whatever the sort), and can be tucked away.
// Either way they still count — only `hidden` leaves the totals.
function roiShownLeagues(by) {
  const ls     = roiSorted(by, Object.values(ROI.leagues).filter(l => (ROI.showHidden || !l.hidden) && !(ROI.hideLeft && l.left_league) && !(ROI.needsOnly && !roiNeedsPrizes(l))));
  return [...ls.filter(l => !l.left_league), ...ls.filter(l => l.left_league)];
}
// A column's first click sorts its natural way (names A→Z, best finish first,
// biggest money first); a second click reverses. Blank cells always sink.
function roiSortValue(by, l, key) {
  if (key === 'name')  return l.name;
  if (key === 'buyin') return l.buy_in;
  const [kind, a, b] = key.split(':');
  if (kind === 'y') {
    const s = by[l.id]?.[a];
    return !s ? null : b === 'finish' ? roiFinish(s) : b === 'winnings' ? (s.winnings ?? roiAuto(s)?.amt ?? null) : s[b];
  }
  const t = roiTally(Object.values(by[l.id] || {}));
  return a === 'roi' ? (t.dues > 0 ? t.net / t.dues : null) : t[a];
}
function roiCompare(a, b, ascFirst, rev) {
  if (a == null || b == null) return (a == null) - (b == null);
  const d = typeof a === 'string' ? a.localeCompare(b) : a - b;
  return (ascFirst !== rev ? 1 : -1) * d;
}
function roiSorted(by, ls) {
  const { key, rev } = ROI.sort;
  const ascFirst = key === 'name' || key.endsWith(':finish');
  const v = new Map(ls.map(l => [l, roiSortValue(by, l, key)]));
  return ls.sort((a, b) => roiCompare(v.get(a), v.get(b), ascFirst, rev) || a.name.localeCompare(b.name));
}
function roiSortBtn(label, key, sort, fn) {
  const ascFirst = key === 'name' || key.endsWith(':finish');
  const on = sort?.key === key;
  return `<button class="roi-sort" onclick="${fn}('${key}')" title="Sort by this column">${label}${on ? `<span>${ascFirst !== sort.rev ? '▲' : '▼'}</span>` : ''}</button>`;
}
function roiNextSort(sort, key) { return { key, rev: sort?.key === key && !sort.rev }; }
function roiSetSort(key)    { ROI.sort = roiNextSort(ROI.sort, key); roiDraw(); }
function roiSetSumSort(key) {
  ROI.sumSort = roiNextSort(ROI.sumSort, key);
  document.getElementById('roi-sum').innerHTML = roiSummaryHtml(roiIndex());
}

// Value, placeholder, colour and tooltip for one cell — shared by the first
// render and roiEdit(), which restyles the input in place so Tab keeps working.
function roiCellAttrs(l, s, f) {
  const v = s[f];
  const a = { value: f === 'finish' ? String(v ?? '') : roiMoney(v), ph: '', cls: 'roi-in', title: '' };
  if (f === 'dues') {
    a.ph = '–';
    if (v == null && s.season >= ROI.cur) {
      a.cls += ' roi-owed';
      a.title = 'Not paid yet' + (l.buy_in != null ? ' · buy-in ' + roiMoney(l.buy_in) : '');
    }
  } else if (f === 'winnings') {
    const auto = v == null ? roiAuto(s) : null;
    if (auto && (auto.amt > 0 || auto.done)) {
      a.ph = roiMoney(auto.amt);
      a.title = 'From your prizes' + (auto.done ? '' : ' so far') + ': ' + (auto.parts.map(x => `${x.label} ${roiMoney(x.amt)}`).join(' + ') || 'nothing earned') + ' · type to override';
    } else if (v != null && roiAuto(s)) {
      a.title = `You entered ${roiMoney(v)} · your prizes say ${roiMoney(roiAuto(s).amt)}`;
    }
    if ((v ?? auto?.amt) > 0) a.cls += ' roi-won';
  } else {
    if (s.auto_finish != null) {
      const src = String(s.ext_id || '').startsWith('espn_') ? 'ESPN' : 'Sleeper';
      a.ph = String(s.auto_finish);
      a.title = `${src}: ${roiOrd(s.auto_finish)}${s.auto_of ? ' of ' + s.auto_of : ''}`
        + (v == null ? ' · type to override' : v !== s.auto_finish ? ` · you entered ${roiOrd(v)}` : '');
    }
    if (roiFinish(s) === 1) a.cls += ' roi-champ';
  }
  return a;
}
function roiInputHtml(l, s, f) {
  const a = roiCellAttrs(l, s, f);
  return `<input class="${a.cls}" type="text" inputmode="decimal" value="${esc(a.value)}" placeholder="${esc(a.ph)}" title="${esc(a.title)}"
    data-lid="${l.id}" data-yr="${s.season}" data-f="${f}" onchange="roiEdit(this)" onkeydown="if(event.key==='Enter')this.blur()">`;
}

function roiTotVals(t) {
  const c = roiSignCls(t.net);
  return [roiMoney(t.dues), roiMoney(t.won), `<span class="${c}">${roiMoney(t.net, true)}</span>`, `<span class="${c}">${roiPct(t.net, t.dues)}</span>`];
}
function roiTotCells(t, pre) {
  return roiTotVals(t).map((h, i) => `<td class="roi-tot roi-t${i + 1}"${pre ? ` id="${pre}-${i + 1}"` : ''}>${h}</td>`).join('');
}

function roiRowHtml(l, ys, years, firstLeft) {
  const src = l.platform === 'sleeper' ? 'Sleeper' : l.platform === 'espn' ? 'ESPN' : 'Manual';
  const cells = years.map(y => {
    const s = ys[y];
    if (!s) return `<td colspan="3" class="roi-off roi-ys"><button class="roi-add" onclick="roiAddSeason('${l.id}',${y})" title="I was in this league in ${y}">+ ${y}</button></td>`;
    return ROI_FIELDS.map((f, i) => `<td class="${f === 'finish' ? 'roi-cf' : 'roi-c'}${i === 0 ? ' roi-ys' : ''}">${roiInputHtml(l, s, f)}</td>`).join('');
  }).join('');
  const pay = roiHasPrizes(l)
    ? '<span class="roi-pay" title="Payouts entered">✓ payouts</span>'
    : roiNeedsPrizes(l) ? `<button class="roi-pay roi-pay-add" onclick="roiOpenEdit('${l.id}', 'p-first')">+ add payouts</button>` : '';
  const mate = ROI.suggest[l.id] && roiNeedsPrizes(l)
    ? `<button class="roi-pay roi-pay-mate" onclick="roiReviewSuggestion('${l.id}')">Use payouts entered by another leaguemate</button>` : '';
  return `<tr class="${[l.hidden && 'roi-hid', l.left_league && 'roi-left', firstLeft && 'roi-left-1'].filter(Boolean).join(' ')}">
    <td class="roi-name"><div class="roi-nm"><span class="roi-nm-t" title="${esc(l.name)}">${esc(l.name)}</span><button class="roi-ed" onclick="roiOpenEdit('${l.id}')" title="Rename, buy-in, hide, merge">✎</button>${l.hidden
      ? `<button class="roi-ed" onclick="roiRestore('${l.id}')" title="Put back in the table and totals">↩</button>`
      : ''}${l.hidden && l.platform ? '' : `<button class="roi-ed roi-del" onclick="roiRemove('${l.id}')" title="${l.platform ? 'Remove from the table and totals' : 'Delete this league'}">✕</button>`}</div><div class="roi-src">${src}${l.hidden ? ' · hidden' : ''}${l.left_league ? ' · left' : ''}<button class="roi-leave" onclick="roiToggleLeft('${l.id}')" title="${l.left_league ? 'I\'m back in this league' : 'I left this league — list it at the bottom, still counted'}">${l.left_league ? 'undo' : 'mark left'}</button>${pay}</div>${mate}</td>
    <td class="roi-buy">${roiMoney(l.buy_in)}</td>
    ${cells}
    ${roiTotCells(roiTally(Object.values(ys)), 'roi-t-' + l.id)}
  </tr>`;
}

// Totals never include hidden leagues, even while "Show hidden" lists them.
function roiCounted() { return Object.values(ROI.leagues).filter(l => !l.hidden); }
function roiFootHtml(by, years) {
  const counted = roiCounted();
  const cells = years.map(y => {
    const t = roiTally(counted.map(l => by[l.id]?.[y]).filter(Boolean));
    return `<td class="roi-ys">${t.n ? roiMoney(t.dues) : ''}</td><td>${t.n ? roiMoney(t.won) : ''}</td>`
      + `<td title="${t.titles ? t.titles + ' title' + (t.titles > 1 ? 's' : '') : ''}">${t.titles ? '★' + t.titles : ''}</td>`;
  }).join('');
  const all = roiTally(counted.flatMap(l => Object.values(by[l.id] || {})));
  return `<tr><td class="roi-name">Total</td><td class="roi-buy"></td>${cells}${roiTotCells(all)}</tr>`;
}
function roiSummaryHtml(by) {
  const byYear = {};
  for (const l of roiCounted()) for (const s of Object.values(by[l.id] || {})) (byYear[s.season] ||= []).push(s);
  const ys = Object.keys(byYear).map(Number).sort((a, b) => a - b);
  if (!ys.length) return '<p class="roi-hint">Nothing to total yet.</p>';
  const row = (label, t, tag, run, cls = '') => `<tr class="${cls}">
    <td>${label}${tag ? `<span class="roi-tag">${tag}</span>` : ''}</td>
    <td class="r">${t.n}</td><td class="r">${t.unpaid || ''}</td>
    <td class="r">${roiMoney(t.dues)}</td><td class="r">${roiMoney(t.won)}</td>
    <td class="r ${roiSignCls(t.net)}">${roiMoney(t.net, true)}</td><td class="r ${roiSignCls(t.net)}">${roiPct(t.net, t.dues)}</td>
    ${runCells(run)}
    <td class="r">${t.titles || ''}</td></tr>`;
  const totals = Object.fromEntries(ys.map(y => [y, roiTally(byYear[y])]));
  // Where I stood after each season, oldest first whatever the table is sorted by.
  // Upcoming seasons get none, so dues paid ahead never drag a running figure down.
  const running = {};
  let runDues = 0, runNet = 0;
  for (const y of ys) {
    if (y > ROI.cur) continue;
    runDues += totals[y].dues; runNet += totals[y].net;
    running[y] = { net: runNet, dues: runDues };
  }
  const runCells = r => r
    ? `<td class="r roi-run ${roiSignCls(r.net)}">${roiMoney(r.net, true)}</td><td class="r ${roiSignCls(r.net)}">${roiPct(r.net, r.dues)}</td>`
    : '<td class="r roi-run"></td><td></td>';
  if (ROI.sumSort) {
    const { key, rev } = ROI.sumSort;
    const pct = t => t?.dues > 0 ? t.net / t.dues : null;
    const val = y => key === 'season' ? y : key === 'roi' ? pct(totals[y])
      : key === 'runNet' ? running[y]?.net : key === 'runRoi' ? pct(running[y]) : totals[y][key];
    ys.sort((a, b) => roiCompare(val(a), val(b), false, rev) || a - b);
  }
  const th = [['season', 'Season'], ['n', 'Leagues'], ['unpaid', 'Unpaid'], ['dues', 'Dues'], ['won', 'Winnings'], ['net', 'Profit'], ['roi', 'ROI'], ['runNet', 'Running Profit'], ['runRoi', 'Running ROI'], ['titles', 'Titles']]
    .map(([k, label], i) => `<th class="${i ? 'r' : ''}${k === 'runNet' ? ' roi-run' : ''}">${roiSortBtn(label, k, ROI.sumSort, 'roiSetSumSort')}</th>`).join('');
  return `<div class="roi-sum-wrap"><table class="ls-table roi-sum"><thead><tr>${th}</tr></thead><tbody>
    ${ys.map(y => row(y, totals[y], y === ROI.cur ? 'in progress' : y > ROI.cur ? 'upcoming' : '', running[y])).join('')}
    ${row('All time', roiTally(Object.values(byYear).flat()), '', null, 'roi-all')}
  </tbody></table></div>`;
}

function roiDraw() {
  if (S.tab !== 'roi' || !ROI.loaded) return;
  const old = document.getElementById('roi-wrap');
  const prevScroll = old?.scrollLeft, prevTop = old?.scrollTop || 0;
  const by      = roiIndex();
  if (ROI.needsOnly && !Object.values(ROI.leagues).some(roiNeedsPrizes)) ROI.needsOnly = false;
  const rows    = roiShownLeagues(by);
  const years   = roiYears(by, [...rows, ...roiCounted()]);
  const leftN   = Object.values(ROI.leagues).filter(l => l.left_league && (ROI.showHidden || !l.hidden)).length;
  const hiddenN = Object.values(ROI.leagues).filter(l => l.hidden).length;
  const needsN  = Object.values(ROI.leagues).filter(roiNeedsPrizes).length;
  const sb      = (label, key) => roiSortBtn(label, key, ROI.sort, 'roiSetSort');
  const head1 = years.map(y => `<th colspan="3" class="roi-ys${y === ROI.cur ? ' roi-now' : ''}">${y}${y === ROI.cur ? ' · now' : ''}</th>`).join('');
  const head2 = years.map(y => `<th class="roi-c roi-ys">${sb('Dues', `y:${y}:dues`)}</th><th class="roi-c">${sb('Won', `y:${y}:winnings`)}</th><th class="roi-cf">${sb('Fin', `y:${y}:finish`)}</th>`).join('');
  const busy  = ROI.syncing ? ' disabled title="Waiting for the league sync to finish"' : '';

  setC(`<div class="section-head"><h2>ROI Tracker</h2><div class="section-head-line"></div></div>
    ${roiEditHtml()}${roiSuggestHtml()}${roiImportHtml()}
    <div class="roi-bar">
      <span class="roi-sp"></span>
      ${needsN ? `<button class="roi-pill${ROI.needsOnly ? ' on' : ''}" onclick="roiToggleNeeds()">Needs payouts (${needsN})</button>` : ''}
      ${leftN ? `<button class="roi-pill${ROI.hideLeft ? ' on' : ''}" onclick="roiToggleHideLeft()">Hide left (${leftN})</button>` : ''}
      ${hiddenN ? `<button class="roi-pill${ROI.showHidden ? ' on' : ''}" onclick="roiToggleHidden()">Show hidden (${hiddenN})</button>` : ''}
      <button class="ghost-btn" onclick="roiAddLeague()">+ League</button>
      <button class="ghost-btn" onclick="roiOpenImport()"${busy}>⬆ Import sheet</button>
      <button class="ghost-btn" onclick="roiSync(); roiDraw();"${busy}>↻ Sync</button>
    </div>
    <div class="roi-status${ROI.statusErr ? ' err' : ''}" id="roi-status">${esc(ROI.status)}</div>
    ${rows.length || leftN ? `<div class="roi-wrap" id="roi-wrap"><table class="roi-table">
      <thead>
        <tr class="roi-yr"><th rowspan="2" class="roi-name">${sb('League', 'name')}</th><th rowspan="2" class="roi-buy">${sb('Buy-in', 'buyin')}</th>${head1}<th colspan="4" class="roi-tot roi-tall">All time</th></tr>
        <tr>${head2}<th class="roi-tot roi-t1">${sb('Dues', 't:dues')}</th><th class="roi-tot roi-t2">${sb('Won', 't:won')}</th><th class="roi-tot roi-t3">${sb('Net', 't:net')}</th><th class="roi-tot roi-t4">${sb('ROI', 't:roi')}</th></tr>
      </thead>
      <tbody>${rows.map((l, i) => roiRowHtml(l, by[l.id] || {}, years, l.left_league && !rows[i - 1]?.left_league)).join('')}</tbody>
      <tfoot id="roi-foot">${roiFootHtml(by, years)}</tfoot>
    </table></div>` : `<div class="empty-state"><p>${ROI.syncing ? 'Finding your leagues…' : 'No leagues yet — sync, import your sheet, or add one.'}</p></div>`}
    <p class="roi-hint">Blank dues = not paid yet (red for this season and later); $0 is a real amount. Faded finishes came from Sleeper/ESPN, and faded winnings are worked out from the prizes you set in ✎ — type over either to correct it, clear it to go back. A league you missed the playoffs in fills in as soon as the regular season ends; the rest wait for the season to finish. Striped years are seasons you weren't in; hover one to add it. Leagues marked left sit at the bottom and still count. Hidden leagues stay out of every total.</p>
    <div class="roi-sub">
      <div class="section-head"><h2>By Season</h2><div class="section-head-line"></div></div>
      <div id="roi-sum">${roiSummaryHtml(by)}</div>
    </div>`);

  const wrap = document.getElementById('roi-wrap');
  if (!wrap) return;
  // The box is as tall as the screen under the sticky menu, so its header stays in view
  wrap.style.setProperty('--roi-top', (document.querySelector('.tab-bar')?.offsetHeight || 60) + 'px');
  // The name column fits its longest name; Buy-in sticks just past it
  const nameTh = wrap.querySelector('thead .roi-name');
  const setW = () => wrap.style.setProperty('--roi-name-w', (Math.floor(nameTh.getBoundingClientRect().width) - 1) + 'px'   /* 1px overlap: no sliver */);
  setW();
  new ResizeObserver(setW).observe(nameTh);   // web fonts can land after the first paint
  wrap.scrollLeft = prevScroll ?? wrap.scrollWidth;   // first view lands on the latest seasons
  wrap.scrollTop  = prevTop;
}
// Totals after a single cell edit — patched in place, never a full redraw, so
// the cursor can Tab straight on to the next cell.
function roiDrawTotals(lid) {
  const by = roiIndex();
  roiTotVals(roiTally(Object.values(by[lid] || {}))).forEach((h, i) => {
    const el = document.getElementById(`roi-t-${lid}-${i + 1}`);
    if (el) el.innerHTML = h;
  });
  const foot = document.getElementById('roi-foot');
  if (foot) foot.innerHTML = roiFootHtml(by, roiYears(by, [...roiShownLeagues(by), ...roiCounted()]));
  const sum = document.getElementById('roi-sum');
  if (sum) sum.innerHTML = roiSummaryHtml(by);
}

// ── edits ──
function roiEdit(el) {
  const { lid, f } = el.dataset, yr = +el.dataset.yr;
  const l = ROI.leagues[lid], s = ROI.seasons[roiKey(lid, yr)];
  if (!l || !s) return;
  const v = f === 'finish' ? roiParseFinish(el.value) : roiParseMoney(el.value);
  if (Number.isNaN(v)) {
    roiSetStatus(`"${el.value}" isn't ${f === 'finish' ? 'a placing' : 'a dollar amount'} — left it as it was.`, true);
  } else if (v !== s[f]) {
    s[f] = v;
    roiSave({ seasons: [s] });
    roiDrawTotals(lid);
    if (ROI.statusErr) roiSetStatus('');
  }
  const a = roiCellAttrs(l, s, f);
  el.value = a.value; el.placeholder = a.ph; el.className = a.cls; el.title = a.title;
  if (f === 'finish') {   // a placing can change what the prizes pay
    const w = document.querySelector(`input[data-lid="${lid}"][data-yr="${yr}"][data-f="winnings"]`);
    if (w) { const b = roiCellAttrs(l, s, 'winnings'); w.placeholder = b.ph; w.className = b.cls; w.title = b.title; }
  }
}
function roiToggleHidden() { ROI.showHidden = !ROI.showHidden; roiDraw(); }
function roiAddSeason(lid, yr) {
  const s = roiEnsureSeason(lid, yr);
  roiSave({ seasons: [s] });
  roiDraw();
}
function roiAddLeague() {
  const id = roiNewId();
  const l = ROI.leagues[id] = { id, name: 'New league', platform: null, buy_in: null, hidden: false, prizes: {} };
  const s = roiEnsureSeason(id, ROI.cur);
  roiSave({ leagues: [l], seasons: [s] });
  roiOpenEdit(id);
}

// ── edit panel: rename, buy-in, hide, merge, delete ──
function roiToggleNeeds() { ROI.needsOnly = !ROI.needsOnly; roiDraw(); }
function roiOpenEdit(id, focus = 'name') {
  ROI.editId = id; ROI.imp = null; ROI.sugId = null;
  roiDraw();
  const el = document.getElementById(focus === 'name' ? 'roi-e-name' : 'roi-' + focus);
  if (el) { el.scrollIntoView({ block: 'center', behavior: 'smooth' }); el.focus(); el.select(); }
}
function roiCloseEdit() { ROI.editId = null; roiDraw(); }
function roiEditHtml() {
  const l = ROI.leagues[ROI.editId];
  if (!l) return '';
  const manualYrs = Object.values(ROI.seasons).filter(s => s.league_id === l.id && !s.ext_id).map(s => s.season).sort((a, b) => a - b);
  const others = Object.values(ROI.leagues).filter(o => o.id !== l.id).sort((a, b) => a.name.localeCompare(b.name));
  const srcName = l.platform === 'espn' ? 'ESPN' : 'Sleeper';
  return `<div class="roi-panel">
    <h3>Edit league</h3>
    <div class="roi-row">
      <label>Name <input type="text" id="roi-e-name" value="${esc(l.name)}" size="30"></label>
      <label>Buy-in <input type="text" id="roi-e-buy" value="${esc(roiMoney(l.buy_in))}" size="7" placeholder="$"></label>
      <label><input type="checkbox" id="roi-e-left"${l.left_league ? ' checked' : ''}> I left this league</label>
      <label><input type="checkbox" id="roi-e-hide"${l.hidden ? ' checked' : ''}> Hide — leave out of every total</label>
      <button class="ghost-btn" onclick="roiSaveEdit()">Save</button>
      <button class="ghost-btn" onclick="roiCloseEdit()">Close</button>
    </div>
    <div class="roi-row"><span><b>Prizes</b></span>${ROI_PRIZES.map(([k, label]) => `<label>${label} <input type="text" id="roi-p-${k}" value="${esc(roiMoney(roiPrizeOf(l)[k]))}" size="6" placeholder="$"></label>`).join('')}</div>
    <p class="roi-note">Fill in what this league pays and the Won column fills itself in as results come in — placings once the finish is known, the others when the regular season ends, weekly highs as each week banks. It adds the prizes up (a champion who also made the playoffs gets both). Anything you type in a Won cell overrides it. Leave a prize blank if it doesn't exist or you'd rather enter it yourself. Sleeper and ESPN only.</p>
    ${manualYrs.length ? `<div class="roi-row"><span>Seasons added by hand:</span>${manualYrs.map(y => `<span class="roi-chip">${y}<button title="Remove ${y}" onclick="roiRemoveSeason('${l.id}',${y})">✕</button></span>`).join('')}</div>` : ''}
    <div class="roi-row">
      <label>Merge into <select id="roi-e-merge"><option value="">— the league this really is —</option>${others.map(o => `<option value="${o.id}">${esc(o.name)}${o.platform ? '' : ' (manual)'}</option>`).join('')}</select></label>
      <button class="ghost-btn" onclick="roiMerge()">Merge</button>
    </div>
    <p class="roi-note">Merge moves every season of this row into the league you pick (only filling its empty cells), then removes this row. Use it when a league restarted under a new id, or a sheet row landed on its own line.</p>
    <div class="roi-row">${l.platform
      ? `<span class="roi-note">Synced from ${srcName} — deleting it would bring it straight back on the next sync, so hide it instead.</span>`
      : `<button class="ghost-btn roi-danger" onclick="roiDeleteLeague()">Delete league</button>`}</div>
  </div>`;
}
function roiSaveEdit() {
  const l = ROI.leagues[ROI.editId];
  if (!l) return;
  const name = document.getElementById('roi-e-name').value.trim();
  const buy  = roiParseMoney(document.getElementById('roi-e-buy').value);
  if (Number.isNaN(buy)) { roiSetStatus('Buy-in should be a dollar amount.', true); return; }
  if (name) l.name = name;
  l.buy_in = buy;
  l.hidden = document.getElementById('roi-e-hide').checked;
  l.left_league = document.getElementById('roi-e-left').checked;
  const prizes = {};
  for (const [k, label] of ROI_PRIZES) {
    const v = roiParseMoney(document.getElementById('roi-p-' + k).value);
    if (Number.isNaN(v)) { roiSetStatus(`${label} should be a dollar amount.`, true); return; }
    if (v > 0) prizes[k] = v;
  }
  const prizesChanged = JSON.stringify(prizes) !== JSON.stringify(l.prizes || {});
  l.prizes = prizes;
  roiSave({ leagues: [l] });
  if (prizesChanged && roiHasPrizes(l)) { if (ROI.syncing) ROI.again = true; else roiSync(); }
  ROI.editId = null;
  roiSetStatus('Saved ' + l.name + '.');
  roiDraw();
}
function roiRemoveSeason(lid, yr) {
  const s = ROI.seasons[roiKey(lid, yr)];
  if (!s) return;
  if ((s.dues != null || s.winnings != null || s.finish != null) && !confirm(`Remove ${yr} and the numbers entered for it?`)) return;
  delete ROI.seasons[roiKey(lid, yr)];
  roiSave({ deleteSeasons: [{ league_id: lid, season: yr }] });
  roiDraw();
}
function roiMerge() {
  const src = ROI.leagues[ROI.editId];
  const dst = ROI.leagues[document.getElementById('roi-e-merge').value];
  if (!src || !dst) { roiSetStatus('Pick the league to merge into first.', true); return; }
  if (!confirm(`Merge "${src.name}" into "${dst.name}"? "${src.name}" will be removed.`)) return;
  const moved = [];
  for (const s of Object.values(ROI.seasons).filter(s => s.league_id === src.id)) {
    delete ROI.seasons[roiKey(src.id, s.season)];
    const t = ROI.seasons[roiKey(dst.id, s.season)];
    if (t) {
      for (const f of ['ext_id', 'dues', 'winnings', 'finish']) if (t[f] == null) t[f] = s[f];
      if (t.auto_finish == null) { t.auto_finish = s.auto_finish; t.auto_of = s.auto_of; }
      if (!t.auto_facts) t.auto_facts = s.auto_facts;
      moved.push(t);
    } else {
      const n = ROI.seasons[roiKey(dst.id, s.season)] = { ...s, league_id: dst.id };
      moved.push(n);
    }
  }
  if (dst.buy_in == null) dst.buy_in = src.buy_in;
  if (!roiHasPrizes(dst)) dst.prizes = src.prizes || {};
  dst.platform ||= src.platform;   // a sheet row merged into a synced league becomes synced
  delete ROI.leagues[src.id];
  roiSave({ leagues: [dst], seasons: moved, deleteLeagues: [src.id] });
  ROI.editId = null;
  roiSetStatus(`Merged into ${dst.name}.`);
  roiDraw();
}
// The row's ✕. A synced league would come straight back on the next sync, so it
// is hidden (restorable under "Show hidden"); anything else is really deleted.
function roiRemove(id) {
  const l = ROI.leagues[id];
  if (!l) return;
  if (!l.platform) { roiDeleteLeague(id); return; }
  l.hidden = true;
  roiSave({ leagues: [l] });
  if (ROI.editId === id) ROI.editId = null;
  roiSetStatus(`Removed ${l.name} from the table and totals — "Show hidden" brings it back.`);
  roiDraw();
}
function roiRestore(id) {
  const l = ROI.leagues[id];
  if (!l) return;
  l.hidden = false;
  roiSave({ leagues: [l] });
  roiSetStatus('Restored ' + l.name + '.');
  roiDraw();
}
function roiToggleLeft(id) {
  const l = ROI.leagues[id];
  if (!l) return;
  l.left_league = !l.left_league;
  roiSave({ leagues: [l] });
  roiSetStatus(l.left_league
    ? `Marked ${l.name} as left — it still counts, and ${ROI.hideLeft ? 'is out of view ("Hide left" is on)' : 'is at the bottom of the list'}.`
    : `${l.name} is back with your current leagues.`);
  roiDraw();
}
function roiToggleHideLeft() {
  ROI.hideLeft = !ROI.hideLeft;
  localStorage.setItem('roi_hide_left', ROI.hideLeft ? '1' : '0');
  roiDraw();
}
function roiDeleteLeague(id = ROI.editId) {
  const l = ROI.leagues[id];
  if (!l || !confirm(`Delete "${l.name}" and every season entered for it?`)) return;
  for (const k of Object.keys(ROI.seasons)) if (ROI.seasons[k].league_id === l.id) delete ROI.seasons[k];
  delete ROI.leagues[l.id];
  roiSave({ deleteLeagues: [l.id] });
  if (ROI.editId === l.id) ROI.editId = null;
  roiSetStatus('Deleted ' + l.name + '.');
  roiDraw();
}

// ── spreadsheet import ──
// Read by HEADER TEXT, never by position: a row of years (a merged year cell
// exports into its first column, so each year is carried right until the next),
// and under each year a Buy in / Payout / Finish column. A year written into the
// header itself ("2025 Buy in") works too. A buy-in column before the first year
// is the league's usual price. Only the first column of each kind per year is
// used, so a trailing "Total Buy In" can't overwrite a real season.
function roiSheetRows(text) {
  const t = String(text || '').replace(/^﻿/, '');
  // A copy-paste out of Sheets is tab-separated, and its "$2,160" cells carry commas
  if ((t.split('\n')[0] || '').includes('\t')) return t.split(/\r?\n/).map(l => l.split('\t'));
  return csvRows(t);
}
function roiHeaderKind(h) {
  h = String(h || '').toLowerCase();
  if (!h || /total|sum/.test(h)) return null;
  if (/buy|due|entry|fee/.test(h)) return 'dues';
  if (/pay ?out|winning|won|prize|earn/.test(h)) return 'winnings';
  if (/finish|place|standing|rank/.test(h)) return 'finish';
  return null;
}
function roiParseSheet(text) {
  const rows = roiSheetRows(text).map(r => r.map(c => String(c ?? '').trim()));
  const hi = rows.findIndex((r, i) => i < 15 && r.filter(roiHeaderKind).length >= 2);
  if (hi < 0) throw new Error("Couldn't find the header row — expected columns like Buy in / Payout / Finish.");
  const head   = rows[hi];
  const yrRow  = rows.slice(0, hi).reverse().find(r => r.some(c => /^(19|20)\d{2}$/.test(c)));
  const nameAt = head.findIndex(h => /^(league|league name|name)$/i.test(h));
  const nameCol = nameAt >= 0 ? nameAt : 0;
  const colYear = [];
  let carry = null;
  head.forEach((h, c) => {
    const y = yrRow?.[c]?.match(/^((?:19|20)\d{2})$/)?.[1];
    if (y) carry = +y;
    const own = h.match(/\b((?:19|20)\d{2})\b/)?.[1];
    colYear[c] = own ? +own : carry;
  });
  const map = {};
  let buyCol = -1;
  head.forEach((h, c) => {
    if (c === nameCol) return;
    const k = roiHeaderKind(h);
    if (!k) return;
    if (colYear[c] == null) { if (k === 'dues' && buyCol < 0) buyCol = c; return; }
    const key = colYear[c] + '|' + k;
    if (!(key in map)) map[key] = c;
  });
  const years = [...new Set(Object.keys(map).map(k => +k.split('|')[0]))].sort((a, b) => a - b);
  if (!years.length) throw new Error('No year columns found — put the year in a row above the headers, or in the header ("2025 Buy in").');

  const out = [];
  for (const r of rows.slice(hi + 1)) {
    const name = r[nameCol] || '';
    if (!name || /^totals?$/i.test(name)) continue;
    const buy = buyCol >= 0 ? roiParseMoney(r[buyCol]) : null;
    const entry = { name, buyIn: Number.isNaN(buy) ? null : buy, years: {} };
    for (const y of years) {
      const v = {};
      for (const k of ROI_FIELDS) {
        const c = map[y + '|' + k];
        if (c == null) continue;
        const val = k === 'finish' ? roiParseFinish(r[c]) : roiParseMoney(r[c]);
        if (val != null && !Number.isNaN(val)) v[k] = val;
      }
      if (Object.keys(v).length) entry.years[y] = v;
    }
    if (Object.keys(entry.years).length || entry.buyIn != null) out.push(entry);
  }
  if (!out.length) throw new Error('Found the headers but no league rows under them.');
  return { rows: out, years };
}
// Exact name first, then a unique "one contains the other" — "$100 Jarwin
// Invitational" in a sheet vs "Jarwin Invitational" on Sleeper.
function roiGuessMatch(name) {
  const n = roiNorm(name);
  if (!n) return 'new';
  const ls = Object.values(ROI.leagues);
  const exact = ls.filter(l => roiNorm(l.name) === n);
  if (exact.length === 1) return exact[0].id;
  const part = ls.filter(l => { const m = roiNorm(l.name); return m.length > 3 && (m.includes(n) || n.includes(m)); });
  return part.length === 1 ? part[0].id : 'new';
}
function roiOpenImport() { ROI.imp = { stage: 'input' }; ROI.editId = null; roiDraw(); }
function roiCloseImport() { ROI.imp = null; roiDraw(); }
function roiImpFile(input) {
  const file = input.files?.[0];
  if (!file) return;
  const rd = new FileReader();
  rd.onload = () => { document.getElementById('roi-imp-text').value = rd.result; roiImpPreview(); };
  rd.readAsText(file);
}
function roiImpPreview() {
  const text = document.getElementById('roi-imp-text')?.value || '';
  try {
    const p = roiParseSheet(text);
    ROI.imp = { stage: 'preview', ...p, match: p.rows.map(r => roiGuessMatch(r.name)) };
  } catch (e) {
    ROI.imp = { stage: 'input', err: e.message };
    roiDraw();
    document.getElementById('roi-imp-text').value = text;
    return;
  }
  roiDraw();
}
function roiImpCountText() {
  const m = ROI.imp.match;
  const skip = m.filter(x => x === 'skip').length, fresh = m.filter(x => x === 'new').length;
  return `${m.length - skip - fresh} matched to your leagues · ${fresh} new · ${skip} skipped`;
}
function roiImpSet(i, v) {
  ROI.imp.match[i] = v;
  const el = document.getElementById('roi-imp-count');
  if (el) el.textContent = roiImpCountText();
}
function roiImportHtml() {
  const p = ROI.imp;
  if (!p) return '';
  if (p.stage === 'input') return `<div class="roi-panel">
    <h3>Import your spreadsheet</h3>
    <p>Download the sheet as CSV (File → Download → .csv) and pick it, or select the whole sheet, copy, and paste it below.
      It's read by header text: a row of years, and under each year a <b>Buy in</b>, <b>Payout</b> and <b>Finish</b> column.
      A buy-in column before the first year becomes each league's buy-in. Empty cells are skipped, so they never wipe out a value already here.</p>
    <div class="roi-row"><input type="file" accept=".csv,.tsv,.txt,text/csv" onchange="roiImpFile(this)"></div>
    <textarea id="roi-imp-text" placeholder="…or paste the sheet here"></textarea>
    <div class="roi-row" style="margin-top:8px;">
      <button class="ghost-btn" onclick="roiImpPreview()">Preview</button>
      <button class="ghost-btn" onclick="roiCloseImport()">Cancel</button>
      ${p.err ? `<span style="color:var(--c-red);">${esc(p.err)}</span>` : ''}
    </div>
  </div>`;

  const opts = Object.values(ROI.leagues).sort((a, b) => a.name.localeCompare(b.name));
  const sel = i => {
    const o = (v, label) => `<option value="${v}"${p.match[i] === v ? ' selected' : ''}>${esc(label)}</option>`;
    return `<select onchange="roiImpSet(${i}, this.value)">${o('new', '＋ New league')}${o('skip', 'Skip this row')}${
      opts.map(l => o(l.id, l.name + (l.platform === 'espn' ? ' · ESPN' : l.platform === 'sleeper' ? ' · Sleeper' : ''))).join('')}</select>`;
  };
  const yrs = r => Object.keys(r.years).join(', ') || '—';
  return `<div class="roi-panel">
    <h3>Check where each row goes</h3>
    <p>Found ${p.rows.length} leagues across ${p.years[0]}–${p.years[p.years.length - 1]}. Each row was matched to a league by name — fix any that are wrong.
      Filled cells overwrite what's here for that year; empty cells leave it alone.</p>
    <div style="overflow-x:auto;"><table class="roi-imp-table">
      <thead><tr><th>In your sheet</th><th>Buy-in</th><th>Years with data</th><th>Goes to</th></tr></thead>
      <tbody>${p.rows.map((r, i) => `<tr><td>${esc(r.name)}</td><td>${roiMoney(r.buyIn)}</td><td>${yrs(r)}</td><td>${sel(i)}</td></tr>`).join('')}</tbody>
    </table></div>
    <div class="roi-row">
      <button class="ghost-btn" onclick="roiImpApply()">Import</button>
      <button class="ghost-btn" onclick="roiOpenImport()">Back</button>
      <button class="ghost-btn" onclick="roiCloseImport()">Cancel</button>
      <span class="roi-note" id="roi-imp-count">${roiImpCountText()}</span>
    </div>
  </div>`;
}
async function roiImpApply() {
  const p = ROI.imp;
  if (!p?.rows) return;
  const L = new Map(), Ss = new Map();
  p.rows.forEach((r, i) => {
    const m = p.match[i];
    if (m === 'skip') return;
    let l = m !== 'new' && ROI.leagues[m];
    if (!l) { const id = roiNewId(); l = ROI.leagues[id] = { id, name: r.name, platform: null, buy_in: null, hidden: false }; }
    if (r.buyIn != null) l.buy_in = r.buyIn;
    L.set(l.id, l);
    for (const [y, v] of Object.entries(r.years)) {
      const s = roiEnsureSeason(l.id, +y);
      Object.assign(s, v);
      Ss.set(roiKey(l.id, +y), s);
    }
  });
  ROI.imp = null;
  roiSetStatus(`Importing ${L.size} leagues…`);
  roiDraw();
  if (await roiSave({ leagues: [...L.values()], seasons: [...Ss.values()] })) {
    roiSetStatus(`Imported ${L.size} league${L.size === 1 ? '' : 's'} (${Ss.size} seasons) from your sheet.`);
  }
}
