// Reading a Going Once, Going Twice auction into the Auction Tracker. Pure.
// The auction is the record: teams and sales are rebuilt from it on every read,
// so an undone win or a changed budget is followed, never patched.
// feed = /api/a/{id}/tracker: { status, rev, teams: [{id, name, budget, spots, have, done}],
//   lots: [{pid, price, leader, status: 'open'|'sold'}] }; pool = [{id, n, pos, tm}], who can be auctioned.

const goPos = p => p === 'DEF' ? 'DST' : p;

// The spreadsheet's rows for players in this auction. Others (already rostered,
// or veterans in a rookie auction) would dilute inflation, so they are left out.
// `old` carries tags and PPG over from the rows being replaced.
function goRows(csv, pool, norm, old = []) {
  const byId = new Map(pool.map(p => [p.id, p])), byName = new Map(), prev = new Map(old.map(p => [p._sleeperId, p])), used = new Set(), rows = [];
  for (const p of pool) { const k = norm(p.n); byName.set(k, [...(byName.get(k) || []), p]); }
  for (const r of csv) {
    const same = byName.get(norm(r.name)) || [];
    const m = byId.get(r._sleeperId) || (same.length > 1 ? same.find(p => goPos(p.pos) === r.pos) : same[0]);
    if (!m || used.has(m.id)) continue;
    used.add(m.id);
    const was = prev.get(m.id) || {};
    rows.push({ ...r, pos: goPos(m.pos), nflTeam: r.nflTeam || m.tm || '', _sleeperId: m.id, note: was.note || null, myPpg: was.myPpg, keeper: false, drafted: false, price: 0, teamId: null });
  }
  return { rows, left: csv.length - rows.length };
}

// Puts the auction's teams, sales and open bids onto those rows. Someone sold or
// up now who isn't in the spreadsheet gets a row with no value: his price still counts.
function goApply(rows, feed, pool) {
  const byId = new Map(pool.map(p => [p.id, p])), lots = new Map(feed.lots.map(l => [l.pid, l]));
  const teams = feed.teams.map(t => ({ id: String(t.id), name: t.name, budget: t.budget, spots: t.spots, have: t.have || {}, done: !!t.done, spent: 0, draftedCount: 0, players: [] }));
  const team = new Map(teams.map(t => [t.id, t])), known = new Set(rows.map(r => r._sleeperId));
  const extra = feed.lots.filter(l => !known.has(l.pid)).map(l => { const p = byId.get(l.pid) || { n: 'Player ' + l.pid, pos: '?' };
    return { name: p.n, pos: goPos(p.pos), nflTeam: p.tm || '', myVal: 0, espnVal: 0, tier: 0, posRank: null, _sleeperId: l.pid, _extra: true }; });
  const players = [...rows.filter(r => !r._extra || lots.has(r._sleeperId)), ...extra].map(r => {
    const l = lots.get(r._sleeperId), sold = l?.status === 'sold';
    return { ...r, drafted: sold, price: sold ? l.price : 0, teamId: sold ? String(l.leader) : null, _up: l && !sold ? { price: l.price, team: String(l.leader) } : null };
  });
  for (const p of players) {
    const t = p.drafted && team.get(p.teamId); if (!t) continue;
    t.spent += p.price; t.draftedCount++; t.players.push({ name: p.name, pos: p.pos, price: p.price, keeper: false });
  }
  return { players, teams };
}

// What a team can still spend. A full or finished team's leftover money buys nobody.
const goSpendable = t => t.done || t.draftedCount >= t.spots ? 0 : Math.max(0, t.budget - t.spent);

if (typeof module !== 'undefined') module.exports = { goRows, goApply, goSpendable };
