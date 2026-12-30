// Trade History engine — pure, no DOM and no fetching (tests/trade-history.test.js).
// The tab itself is app/trade-history.js.
//
// A league season arrives as {trades, owners}: trades in Sleeper's transaction shape
// (every platform's), owners = {roster_id: {id, co, name, team}} for that season. The
// Record Book worker builds it (GET /api/league/{id}/trade-history), helper's worker
// for MFL and Yahoo, thEspnHistory below for an ESPN league the Record Book hasn't opened.

const thSameId = (a, b) => a != null && b != null && String(a).toLowerCase() === String(b).toLowerCase();
const thOwns = (o, id) => !!o && (thSameId(o.id, id) || (o.co || []).some(c => thSameId(c, id)));
// The roster a manager held that season, or null.
function thRosterOf(owners, id) {
  const hit = Object.entries(owners || {}).find(([, o]) => thSameId(o.id, id)) || Object.entries(owners || {}).find(([, o]) => thOwns(o, id));
  return hit ? Number(hit[0]) : null;
}

// Every roster in a trade: Sleeper lists them, but a commissioner-made one can be short.
function thRosterIds(tx) {
  const ids = new Set((tx.roster_ids || []).map(Number));
  Object.values(tx.adds || {}).forEach(r => ids.add(Number(r)));
  (tx.draft_picks || []).forEach(p => { ids.add(Number(p.owner_id)); ids.add(Number(p.previous_owner_id)); });
  ids.delete(NaN);
  return [...ids];
}

// My trades in one season, or only those that also involve `withId`.
// ref = {lid, season, name, src, …}; hist = {trades, owners, me?}; myId = my id on that platform.
function thTradesOf(ref, hist, { myId, withId = null }) {
  const me = hist.me ?? thRosterOf(hist.owners, myId);
  if (me == null) return [];
  const them = withId ? thRosterOf(hist.owners, withId) : null;
  if (withId && (them == null || them === me)) return [];
  return (hist.trades || []).map(tx => ({ ref, tx, me, rids: thRosterIds(tx), owners: hist.owners }))
    .filter(r => r.rids.includes(me) && (them == null || r.rids.includes(them)))
    .map(r => ({ ...r, them, rids: [me, ...r.rids.filter(x => x !== me)] }));
}
// Newest first; an ESPN trade rebuilt from rosters has only its season and week.
const thWhen = r => Number(r.tx.status_updated) || Date.UTC(Number(r.ref.season), 8, 1) + (Number(r.tx.leg) || 0) * 7 * 864e5;
const thSort = rows => rows.sort((a, b) => thWhen(b) - thWhen(a));

// ── What each side received ───────────────────────────────────────────────────
// draftFor(season) → {order: {roster_id: slot}, picks: {'round.slot': player_id}} or null.
const thSlot = (p, d) => p._slot ?? d?.order?.[p.roster_id] ?? null;
function thPickInfo(p, draftFor) {
  const d = draftFor?.(String(p.season)) || null, slot = thSlot(p, d);
  return { slot, pid: slot != null ? d?.picks?.[`${p.round}.${slot}`] || null : null };
}
function thReceived(row, rid, { nameOf, ownerName, draftFor }) {
  const tx = row.tx, out = [];
  for (const [pid, to] of Object.entries(tx.adds || {})) {
    if (Number(to) === rid) out.push({ kind: 'player', pid, text: nameOf(pid, tx._players) });
  }
  for (const p of (tx.draft_picks || [])) {
    if (Number(p.owner_id) !== rid) continue;
    const { slot, pid } = thPickInfo(p, draftFor);
    const what = slot != null ? `${p.season} ${p.round}.${String(slot).padStart(2, '0')}` : `${p.season} Round ${p.round}`;
    const via = Number(p.roster_id) !== Number(p.previous_owner_id) ? ownerName(p.roster_id) : '';
    out.push({ kind: 'pick', pid, text: pid ? `${what}: ${nameOf(pid)}` : what + (via ? ` (via ${via})` : '') });
  }
  for (const w of (tx.waiver_budget || [])) {
    if (Number(w.receiver) === rid) out.push({ kind: 'faab', text: `$${w.amount} FAAB` });
  }
  return out;
}

// A Record Book /draft answer → the shape above. A dynasty's startup draft isn't what a
// traded pick of that year means (the Record Book leaves it out too).
const TH_STARTUP_ROUNDS = 11;
function thDraft(d, dynasty) {
  const list = d?.picks || [];
  if (dynasty && list.some(p => p.round >= TH_STARTUP_ROUNDS)) return null;
  const picks = {};
  list.forEach(p => { if (p.player_id && p.draft_slot != null) picks[`${p.round}.${p.draft_slot}`] = String(p.player_id); });
  return { order: d?.draft_order || {}, picks };
}

// ── FantasyCalc, then and now (dynasty) — the Record Book's maths ─────────────
// frozen = that trade's day-of values ({source, players, picks}); fc = {players, picks} today.
function thValue(row, rid, { frozen, fc, draftFor }) {
  let then = 0, now = 0, pieces = 0;
  for (const [pid, to] of Object.entries(row.tx.adds || {})) {
    if (Number(to) !== rid) continue;
    pieces++;
    then += frozen?.players?.[pid] || 0;
    now += fc?.players?.[pid] || 0;
  }
  for (const p of (row.tx.draft_picks || [])) {
    if (Number(p.owner_id) !== rid) continue;
    pieces++;
    then += frozen?.picks?.[`${p.season}:${p.round}:${p.roster_id}`] || 0;
    const { pid } = thPickInfo(p, draftFor), k = `${p.season}_${p.round}`;
    if (fc) now += pid ? fc.players[pid] || 0 : p.round > 6 ? 0 : fc.picks[`${k}_mid`] || fc.picks[k] || fc.picks[`${k}_early`] || 0;
  }
  return { then, now, pieces };
}
// FantasyCalc prices only these positions. A trade with a kicker or a defender in it (in a
// devy league, a college player's placeholder) can't be compared, so it shows no values.
const TH_PRICED = new Set(['QB', 'RB', 'WR', 'TE']);
function thPriced(row, draftFor, posOf) {
  const pids = [...Object.keys(row.tx.adds || {}), ...(row.tx.draft_picks || []).map(p => thPickInfo(p, draftFor).pid)];
  return pids.every(pid => !pid || TH_PRICED.has(posOf(pid)));
}
// Both sides of a two-team trade: the side getting fewer pieces is boosted 10 / 15 / 20%,
// and the winner is who holds more today (within 10% = even).
function thVerdict(a, b, { frozen, fc }) {
  const diff = Math.abs(a.pieces - b.pieces);
  const pct = diff && a.pieces && b.pieces ? Math.min(20, 5 + 5 * diff) : 0;
  const side = (v, boosted) => {
    const m = boosted ? 1 + pct / 100 : 1;
    return { then: frozen ? Math.round(v.then * m) : null, now: fc ? Math.round(v.now * m) : null, boost: boosted ? pct : 0,
             delta: frozen?.source === 'FC' && fc && v.then > 0 ? Math.round((v.now - v.then) / v.then * 100) : null, cls: '' };
  };
  const A = side(a, a.pieces < b.pieces), B = side(b, b.pieces < a.pieces);
  if (fc) {
    const hi = Math.max(A.now, B.now), lo = Math.min(A.now, B.now);
    if (hi > 0) {
      if ((hi - lo) / hi <= 0.10) A.cls = B.cls = 'even';
      else { A.cls = A.now > B.now ? 'win' : 'lose'; B.cls = A.now > B.now ? 'lose' : 'win'; }
    }
  }
  return [A, B];
}

// ── ESPN, read with my own cookies ────────────────────────────────────────────
// ESPN's transactions (every scoring period's, joined) → Sleeper-shaped trades. It only
// lists trades I was part of, which is all this page needs. A trade is a chain sharing
// relatedTransactionId: PROPOSAL → ACCEPT → UPHOLD | VETO.
function thEspnTrades(transactions) {
  const txs = [...new Map((transactions || []).map(t => [t.id, t])).values()];
  const relOf = type => new Set(txs.filter(t => t.type === type).map(t => t.relatedTransactionId));
  const vetoed = relOf('TRADE_VETO'), done = new Map();
  for (const t of txs) {
    const rel = t.relatedTransactionId || t.id;
    if (t.type === 'TRADE_ACCEPT' && t.status === 'EXECUTED' && t.items?.length && !vetoed.has(rel)) done.set(rel, t);
  }
  // Upheld, but ESPN left out the executed accept: the proposal has the same players.
  for (const rel of relOf('TRADE_UPHOLD')) {
    const p = !done.has(rel) && !vetoed.has(rel) && txs.find(t => t.type === 'TRADE_PROPOSAL' && t.id === rel);
    if (p?.items?.length) done.set(rel, p);
  }
  return [...done].map(([rel, t]) => {
    const adds = {}, teams = new Set();
    for (const i of t.items) {
      if (i.type !== 'TRADE' || !(i.fromTeamId > 0) || !(i.toTeamId > 0)) continue;
      adds['e' + i.playerId] = i.toTeamId; teams.add(i.fromTeamId); teams.add(i.toTeamId);
    }
    return { transaction_id: String(rel), roster_ids: [...teams], adds, draft_picks: [], waiver_budget: [],
             status_updated: t.processDate || t.acceptedDate || t.proposedDate || null, leg: t.scoringPeriodId || 0 };
  }).filter(t => t.roster_ids.length > 1);
}

// ── Filters ───────────────────────────────────────────────────────────────────
// `text` = everything a row shows, already lower-cased by the caller.
function thMatches(row, { season = '', q = '' }, text) {
  if (season && String(row.ref.season) !== String(season)) return false;
  return q.toLowerCase().split(/\s+/).filter(Boolean).every(w => text.includes(w));
}

if (typeof module !== 'undefined') module.exports = { thRosterOf, thTradesOf, thSort, thReceived, thDraft, thValue, thPriced, thVerdict, thEspnTrades, thMatches };
