// ── Commish's Corner — the by-laws generator (pure, no DOM, no fetches) ─────
// Loaded by commishcorner.ffhistorian.com from helper, and by tests/commish-bylaws.test.js.
//
//   facts   = blFactsSleeper(league, draft) | blFactsEspn(espnRead, scoring)
//             What the platform already says: format, roster, scoring, playoffs,
//             waivers, trades, draft. null = the platform didn't say.
//   answers = the commissioner's answers, SPARSE: only what they set. Anything
//             missing falls back to blDefaults(facts, ctx), so a default can follow
//             the league (payouts follow dues, vote counts follow team count).
//   doc     = blBuild(facts, answers, ctx) → {title, updated, sections: [{title, blocks}]}
//             block: {p: 'text'} | {ul: ['text' | {text, ul: [...]}]}. Text may carry **bold**.
//   blHtml(doc) / blText(doc) / blDocx(doc) render it (blDocx → Uint8Array, a real .docx).
//
// Ten sections, by design (the user cut 26 down to these): Overview, Rosters &
// Lineups, Scoring, Season & Playoffs, Drafts, Trades & Waivers, Money, Owner
// Conduct, Commissioner & Disputes, Changing the Rules (+ Other Rules if any).

// ── Facts ────────────────────────────────────────────────────────────────────
const BL_SLOT_LABEL = {
  QB: 'QB', RB: 'RB', WR: 'WR', TE: 'TE', K: 'K', DEF: 'D/ST',
  FLEX: 'FLEX (RB/WR/TE)', WRRB_FLEX: 'FLEX (RB/WR)', REC_FLEX: 'FLEX (WR/TE)',
  SUPER_FLEX: 'SUPERFLEX (QB/RB/WR/TE)', DL: 'DL', LB: 'LB', DB: 'DB', IDP_FLEX: 'IDP FLEX (DL/LB/DB)',
};
const BL_SLOT_ORDER = ['QB', 'RB', 'WR', 'TE', 'FLEX', 'WRRB_FLEX', 'REC_FLEX', 'SUPER_FLEX', 'K', 'DEF', 'DL', 'LB', 'DB', 'IDP_FLEX'];
const BL_DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];   // Sleeper waiver_day_of_week
const BL_IDP = new Set(['DL', 'LB', 'DB', 'IDP_FLEX']);

function blNorm(slot) {
  const s = String(slot || '').toUpperCase();
  return { DE: 'DL', DT: 'DL', CB: 'DB', S: 'DB', SS: 'DB', FS: 'DB', DST: 'DEF', 'D/ST': 'DEF', OP: 'SUPER_FLEX' }[s] || s;
}

// Sleeper league (also MFL / Yahoo, which the worker serves in Sleeper's shapes)
// + its most recent draft (optional).
function blFactsSleeper(lg, draft, platform = 'Sleeper') {
  const st = lg?.settings || {};
  const pos = (lg?.roster_positions || []).map(blNorm);
  const type = Number(st.type || 0);
  const playoffStart = Number(st.playoff_week_start || 0);
  const ds = draft?.settings || {};
  const irAllow = ['IR'];
  if (st.reserve_allow_out) irAllow.push('Out');
  if (st.reserve_allow_doubtful) irAllow.push('Doubtful');
  if (st.reserve_allow_sus) irAllow.push('Suspended');
  if (st.reserve_allow_na) irAllow.push('NA (not with team)');
  if (st.reserve_allow_dnr) irAllow.push('DNR');
  if (st.reserve_allow_cov) irAllow.push('COVID');
  const wt = st.waiver_type;
  return {
    platform, name: lg?.name || 'Our League', season: String(lg?.season || ''),
    teams: Number(lg?.total_rosters || st.num_teams || 0) || null,
    format: type === 2 ? 'dynasty' : type === 1 ? 'keeper' : 'redraft',
    guillotine: type === 3, bestBall: st.best_ball === 1,
    maxKeepers: type === 1 ? Number(st.max_keepers || 0) || null : null,
    divisions: Number(st.divisions || 0),
    startWeek: Number(st.start_week || 1),
    playoffStart: playoffStart || null,
    noPlayoffs: playoffStart === 0 || Number(st.playoff_teams || 0) === 0,
    playoffTeams: Number(st.playoff_teams || 0) || null,
    roundType: Number(st.playoff_round_type || 0),          // 0 one week a round, 1 two-week final, 2 two weeks a round
    median: st.league_average_match === 1,
    slots: pos.filter(p => !['BN', 'IR', 'TAXI'].includes(p)),
    bench: pos.filter(p => p === 'BN').length,
    ir: Number(st.reserve_slots || 0),
    irAllow,
    taxi: type === 2 ? Number(st.taxi_slots || 0) : 0,
    taxiYears: Number(st.taxi_years || 0) || null,
    taxiVets: !!st.taxi_allow_vets,
    scoring: lg?.scoring_settings || {},
    scoringPartial: false,
    waivers: {
      kind: wt === 2 ? 'faab' : wt === 1 ? 'reverse' : wt === 0 ? 'rolling' : null,
      budget: wt === 2 ? Number(st.waiver_budget ?? 100) : null,
      minBid: wt === 2 ? Number(st.waiver_bid_min ?? 0) : null,
      disabled: !!st.disable_adds,
      day: st.waiver_day_of_week != null ? BL_DAYS[Number(st.waiver_day_of_week)] || null : null,
      daily: !!st.daily_waivers,
      clearDays: st.waiver_clear_days != null ? Number(st.waiver_clear_days) : null,
    },
    trades: {
      disabled: !!st.disable_trades,
      deadlineWeek: st.trade_deadline != null && Number(st.trade_deadline) < 99 ? Number(st.trade_deadline) : null,
      deadlineDate: null,
      reviewHours: st.trade_review_days != null ? Number(st.trade_review_days) * 24 : null,
      vetoVotes: st.veto_auto_poll ? Number(st.veto_votes_needed || 0) || null : null,
      pickTrading: type === 2 || (type === 1 && !!st.pick_trading),
    },
    draft: {
      type: draft?.type || null,                              // snake | linear | auction
      rounds: Number(ds.rounds || st.draft_rounds || 0) || null,
      timerSec: Number(ds.pick_timer || 0) || null,
      reversal: Number(ds.reversal_round || 0) || null,
    },
  };
}

// ESPN: the mSettings read (+ mTeam for the team count). `scoring` is
// crParseEspnScoring(settings).scoring — offence only, so the doc says so.
const BL_ESPN_SLOT = { 0: 'QB', 2: 'RB', 4: 'WR', 6: 'TE', 3: 'WRRB_FLEX', 5: 'REC_FLEX', 23: 'FLEX', 7: 'SUPER_FLEX',
  16: 'DEF', 17: 'K', 8: 'DL', 9: 'DL', 11: 'DL', 10: 'LB', 12: 'DB', 13: 'DB', 14: 'DB', 15: 'IDP_FLEX' };
const BL_ESPN_DAYS = { MONDAY: 'Monday', TUESDAY: 'Tuesday', WEDNESDAY: 'Wednesday', THURSDAY: 'Thursday', FRIDAY: 'Friday', SATURDAY: 'Saturday', SUNDAY: 'Sunday' };
function blFactsEspn(d, scoring) {
  const s = d?.settings || {};
  const sch = s.scheduleSettings || {}, ros = s.rosterSettings || {}, acq = s.acquisitionSettings || {};
  const tr = s.tradeSettings || {}, dr = s.draftSettings || {};
  const counts = ros.lineupSlotCounts || {};
  const slots = [];
  for (const [id, n] of Object.entries(counts)) {
    const name = BL_ESPN_SLOT[Number(id)];
    for (let i = 0; name && i < Number(n || 0); i++) slots.push(name);
  }
  slots.sort((a, b) => BL_SLOT_ORDER.indexOf(a) - BL_SLOT_ORDER.indexOf(b));
  const reg = Number(sch.matchupPeriodCount || 0) || null;
  const pTeams = Number(sch.playoffTeamCount || 0) || null;
  const keepers = Number(dr.keeperCount || 0);
  const days = (acq.waiverProcessDays || []).map(x => BL_ESPN_DAYS[x]).filter(Boolean);
  const dtype = String(dr.type || '').toUpperCase();
  return {
    platform: 'ESPN', name: s.name || 'Our League', season: String(d?.seasonId || ''),
    teams: (d?.teams || []).length || Number(s.size || 0) || null,
    format: keepers > 0 ? 'keeper' : 'redraft', guillotine: false, bestBall: false,
    maxKeepers: keepers || null,
    divisions: (sch.divisions || []).length > 1 ? sch.divisions.length : 0,
    startWeek: 1,
    playoffStart: reg ? reg + 1 : null, noPlayoffs: pTeams === 0,
    playoffTeams: pTeams,
    roundType: Number(sch.playoffMatchupPeriodLength || 1) >= 2 ? 2 : 0,
    median: false,
    slots,
    bench: Number(counts[20] || 0),
    ir: Number(counts[21] || 0),
    irAllow: ['IR', 'Out'],
    taxi: 0, taxiYears: null, taxiVets: false,
    scoring: scoring || {}, scoringPartial: true,
    waivers: {
      kind: acq.isUsingAcquisitionBudget ? 'faab' : 'rolling',
      budget: acq.isUsingAcquisitionBudget ? Number(acq.acquisitionBudget || 0) : null,
      minBid: acq.isUsingAcquisitionBudget ? Number(acq.minimumBid || 0) : null,
      day: days.length === 1 ? days[0] : null,
      daily: days.length >= 7,
      clearDays: acq.waiverHours != null ? Math.round(Number(acq.waiverHours) / 24) : null,
    },
    trades: {
      disabled: false,
      deadlineWeek: null,
      deadlineDate: tr.deadlineDate ? new Date(Number(tr.deadlineDate)).toISOString().slice(0, 10) : null,
      reviewHours: tr.revisionHours != null ? Number(tr.revisionHours) : null,
      vetoVotes: Number(tr.vetoVotesRequired) > 0 ? Number(tr.vetoVotesRequired) : null,
      pickTrading: false,
    },
    draft: {
      type: dtype === 'AUCTION' ? 'auction' : dtype === 'SNAKE' ? 'snake' : null,
      rounds: null, timerSec: Number(dr.timePerSelection || 0) || null, reversal: null,
    },
  };
}

// ── Scoring words ────────────────────────────────────────────────────────────
// [key, group, label]; groups render in this order. Unknown keys still render,
// grouped by prefix and named from their parts.
const BL_SCORE = [
  ['pass_yd', 'Passing', 'Passing yards'], ['pass_td', 'Passing', 'Passing TD'], ['pass_int', 'Passing', 'Interception thrown'],
  ['pass_int_td', 'Passing', 'Pick six thrown'], ['pass_2pt', 'Passing', '2-point conversion (pass)'], ['pass_fd', 'Passing', 'Passing first down'],
  ['pass_cmp', 'Passing', 'Completion'], ['pass_att', 'Passing', 'Pass attempt'], ['pass_inc', 'Passing', 'Incompletion'], ['pass_sack', 'Passing', 'Sacked'],
  ['rush_yd', 'Rushing', 'Rushing yards'], ['rush_td', 'Rushing', 'Rushing TD'], ['rush_2pt', 'Rushing', '2-point conversion (run)'],
  ['rush_fd', 'Rushing', 'Rushing first down'], ['rush_att', 'Rushing', 'Carry'],
  ['rec', 'Receiving', 'Reception'], ['bonus_rec_te', 'Receiving', 'TE reception bonus (TE premium)'], ['bonus_rec_rb', 'Receiving', 'RB reception bonus'],
  ['bonus_rec_wr', 'Receiving', 'WR reception bonus'], ['rec_yd', 'Receiving', 'Receiving yards'], ['rec_td', 'Receiving', 'Receiving TD'],
  ['rec_2pt', 'Receiving', '2-point conversion (catch)'], ['rec_fd', 'Receiving', 'Receiving first down'], ['rec_tgt', 'Receiving', 'Target'],
  ['bonus_fd_qb', 'Other', 'QB first down bonus'], ['bonus_fd_rb', 'Other', 'RB first down bonus'], ['bonus_fd_wr', 'Other', 'WR first down bonus'], ['bonus_fd_te', 'Other', 'TE first down bonus'],
  ['fum_lost', 'Other', 'Fumble lost'], ['fum', 'Other', 'Fumble'], ['fum_rec_td', 'Other', 'Fumble recovered for a TD'],
  ['kr_yd', 'Other', 'Kick return yards'], ['pr_yd', 'Other', 'Punt return yards'], ['kr_td', 'Other', 'Kick return TD'], ['pr_td', 'Other', 'Punt return TD'],
  ['st_td', 'Other', 'Special teams TD (player)'], ['st_ff', 'Other', 'Special teams forced fumble (player)'], ['st_fum_rec', 'Other', 'Special teams fumble recovery (player)'],
  ['xpm', 'Kicking', 'Extra point made'], ['xpmiss', 'Kicking', 'Extra point missed'], ['fgm', 'Kicking', 'Field goal made'], ['fgmiss', 'Kicking', 'Field goal missed'],
  ['fgm_yds', 'Kicking', 'Field goal yards'], ['fga', 'Kicking', 'Field goal attempt'],
  ['def_td', 'Team Defense', 'Defensive TD'], ['sack', 'Team Defense', 'Sack'], ['int', 'Team Defense', 'Interception'], ['ff', 'Team Defense', 'Forced fumble'],
  ['fum_rec', 'Team Defense', 'Fumble recovery'], ['safe', 'Team Defense', 'Safety'], ['blk_kick', 'Team Defense', 'Blocked kick'],
  ['def_st_td', 'Team Defense', 'Special teams TD'], ['def_st_ff', 'Team Defense', 'Special teams forced fumble'], ['def_st_fum_rec', 'Team Defense', 'Special teams fumble recovery'],
  ['def_kr_td', 'Team Defense', 'Kick return TD'], ['def_pr_td', 'Team Defense', 'Punt return TD'], ['def_4_and_stop', 'Team Defense', 'Fourth-down stop'],
  ['def_2pt', 'Team Defense', '2-point conversion return'], ['yds_allow', 'Team Defense', 'Yards allowed'], ['pts_allow', 'Team Defense', 'Points allowed'],
];
const BL_SCORE_MAP = Object.fromEntries(BL_SCORE.map(([k, g, l]) => [k, { g, l }]));
const BL_GROUPS = ['Passing', 'Rushing', 'Receiving', 'Kicking', 'Team Defense', 'IDP', 'Other'];
const BL_WORD = { pass: 'passing', rush: 'rushing', rec: 'receiving', yd: 'yards', td: 'TD', fd: 'first down', idp: '', tkl: 'tackle',
  solo: 'solo', ast: 'assisted', loss: 'for loss', sack: 'sack', qb: 'QB', hit: 'hit', int: 'interception', ff: 'forced fumble',
  fum: 'fumble', def: 'defensive', blk: 'blocked', kick: 'kick', safe: 'safety', pass_def: 'pass defended', st: 'special teams',
  bonus: 'bonus', att: 'attempt', cmp: 'completion', '2pt': '2-point conversion', rb: 'RB', wr: 'WR', te: 'TE' };

function blScoreLabel(key) {
  if (BL_SCORE_MAP[key]) return BL_SCORE_MAP[key];
  let m;
  if ((m = key.match(/^fgm_(\d+)_(\d+)$/))) return { g: 'Kicking', l: `Field goal made, ${m[1]}–${m[2]} yards` };
  if ((m = key.match(/^fgm_(\d+)p$/))) return { g: 'Kicking', l: `Field goal made, ${m[1]}+ yards` };
  if ((m = key.match(/^fgmiss_(\d+)_(\d+)$/))) return { g: 'Kicking', l: `Field goal missed, ${m[1]}–${m[2]} yards` };
  if ((m = key.match(/^fgmiss_(\d+)p$/))) return { g: 'Kicking', l: `Field goal missed, ${m[1]}+ yards` };
  if ((m = key.match(/^pts_allow_(\d+)$/))) return { g: 'Team Defense', l: `Points allowed: ${m[1]}` };
  if ((m = key.match(/^pts_allow_(\d+)_(\d+)$/))) return { g: 'Team Defense', l: `Points allowed: ${m[1]}–${m[2]}` };
  if ((m = key.match(/^pts_allow_(\d+)p$/))) return { g: 'Team Defense', l: `Points allowed: ${m[1]}+` };
  if ((m = key.match(/^yds_allow_(\d+)_(\d+)$/))) return { g: 'Team Defense', l: `Yards allowed: ${m[1]}–${m[2]}` };
  if ((m = key.match(/^yds_allow_(\d+)p$/))) return { g: 'Team Defense', l: `Yards allowed: ${m[1]}+` };
  if ((m = key.match(/^(pass|rush|rec)_td_(\d+)p$/))) return { g: m[1] === 'pass' ? 'Passing' : m[1] === 'rush' ? 'Rushing' : 'Receiving', l: `${BL_WORD[m[1]][0].toUpperCase()}${BL_WORD[m[1]].slice(1)} TD of ${m[2]}+ yards (bonus)` };
  if ((m = key.match(/^bonus_(pass|rush|rec)_yd_(\d+)$/))) return { g: m[1] === 'pass' ? 'Passing' : m[1] === 'rush' ? 'Rushing' : 'Receiving', l: `${m[2]}+ ${BL_WORD[m[1]]} yards in a game (bonus)` };
  if ((m = key.match(/^bonus_rush_rec_yd_(\d+)$/))) return { g: 'Other', l: `${m[1]}+ rushing + receiving yards in a game (bonus)` };
  if ((m = key.match(/^bonus_pass_cmp_(\d+)$/))) return { g: 'Passing', l: `${m[1]}+ completions in a game (bonus)` };
  if ((m = key.match(/^bonus_rush_att_(\d+)$/))) return { g: 'Rushing', l: `${m[1]}+ carries in a game (bonus)` };
  if ((m = key.match(/^bonus_rec_(\d+)$/))) return { g: 'Receiving', l: `${m[1]}+ receptions in a game (bonus)` };
  const g = /^idp_/.test(key) ? 'IDP' : /^pass/.test(key) ? 'Passing' : /^rush/.test(key) ? 'Rushing' : /^rec/.test(key) ? 'Receiving'
    : /^(fg|xp)/.test(key) ? 'Kicking' : /^(def_|pts_allow|yds_allow)/.test(key) ? 'Team Defense' : 'Other';
  const words = key.replace(/^idp_/, '').replace('pass_def', 'pass·def').split('_')
    .map(t => t === 'pass·def' ? BL_WORD.pass_def : (BL_WORD[t] ?? t)).filter(Boolean).join(' ');
  return { g, l: words[0].toUpperCase() + words.slice(1) };
}
const blNum = v => { const r = Math.round(v * 1000) / 1000; return String(r).replace('-', '−'); };
const blPts = v => `${blNum(v)} point${Math.abs(v) === 1 ? '' : 's'}`;
function blScoreValue(key, v) {
  if (/(_yd|_yds|yds_allow)$/.test(key) || key === 'fgm_yds') {
    const per = 1 / Math.abs(v);
    if (Math.abs(per - Math.round(per)) < 1e-6 && Math.round(per) > 1)
      return `${v < 0 ? '−1 point' : '1 point'} per ${Math.round(per)} yards`;
    return `${blNum(v)} per yard`;
  }
  return blPts(v);
}
// → [{group, items: ['Passing yards: 1 point per 25 yards', …]}]
function blScoringGroups(facts) {
  const sc = facts.scoring || {};
  const has = s => facts.slots.includes(s);
  const keep = { Kicking: has('K'), 'Team Defense': has('DEF'), IDP: facts.slots.some(s => BL_IDP.has(s)) };
  const byGroup = {};
  const order = k => { const i = BL_SCORE.findIndex(r => r[0] === k); return i < 0 ? 999 : i; };
  const ptsAllowLo = k => { const m = k.match(/^(?:pts|yds)_allow_(\d+)/); return m ? Number(m[1]) : 0; };
  for (const key of Object.keys(sc).sort((a, b) => order(a) - order(b) || ptsAllowLo(a) - ptsAllowLo(b) || a.localeCompare(b))) {
    const v = Number(sc[key]);
    if (!v) continue;
    const { g, l } = blScoreLabel(key);
    if (keep[g] === false) continue;
    (byGroup[g] = byGroup[g] || []).push(`${l}: ${blScoreValue(key, v)}`);
  }
  return BL_GROUPS.filter(g => byGroup[g]).map(g => ({ group: g, items: byGroup[g] }));
}
// "Half PPR · 6-point passing TDs · superflex · +0.5 TE premium"
function blScoringHeadline(facts) {
  const sc = facts.scoring || {};
  const rec = Number(sc.rec || 0);
  const bits = [rec === 1 ? 'Full PPR' : rec === 0.5 ? 'Half PPR' : rec === 0 ? 'Standard (no PPR)' : `${blNum(rec)} PPR`];
  if (sc.pass_td != null) bits.push(`${blNum(Number(sc.pass_td))}-point passing TDs`);
  if (facts.slots.includes('SUPER_FLEX') || facts.slots.filter(s => s === 'QB').length >= 2) bits.push('superflex');
  if (Number(sc.bonus_rec_te) > 0) bits.push(`+${blNum(Number(sc.bonus_rec_te))} TE premium`);
  return bits.join(' · ');
}

// ── Roster words ─────────────────────────────────────────────────────────────
function blLineup(facts) {
  const n = {};
  for (const s of facts.slots) n[s] = (n[s] || 0) + 1;
  return Object.keys(n).sort((a, b) => BL_SLOT_ORDER.indexOf(a) - BL_SLOT_ORDER.indexOf(b))
    .map(s => `${n[s]} ${BL_SLOT_LABEL[s] || s}`).join(', ');
}
const blWeeks = (a, b) => (a === b ? `Week ${a}` : `Weeks ${a}–${b}`);
const blPlural = (n, w, ws = w + 's') => `${n} ${n === 1 ? w : ws}`;
const BL_NUM_WORD = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
const blWord = n => BL_NUM_WORD[n] || String(n);
const blMoney = n => `$${Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
const blOrd = n => { const s = ['th', 'st', 'nd', 'rd'], v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); };

function blByes(p) { if (!(p > 1)) return 0; let x = 1; while (x < p) x *= 2; return x - p; }
function blPlayoffWeeks(facts) {
  if (!facts.playoffStart || !facts.playoffTeams) return [];
  const rounds = Math.max(1, Math.ceil(Math.log2(Math.max(2, facts.playoffTeams))));
  const n = facts.roundType === 2 ? rounds * 2 : facts.roundType === 1 ? rounds + 1 : rounds;
  return Array.from({ length: n }, (_, i) => facts.playoffStart + i);
}
const blHasPlayoffs = f => !f.noPlayoffs && !f.guillotine && !!f.playoffTeams;
const blFormatWord = f => [f.bestBall ? 'best ball' : '', f.guillotine ? 'guillotine' : f.format].filter(Boolean).join(' ');

// ── Questions + defaults ─────────────────────────────────────────────────────
// Each question: {key, label, type, options?, help?, when(facts)}. The page draws
// the form from this list; blDefaults() gives every key a value.
const BL_PLAYOFF_QUAL = [
  ['record', 'Best records'],
  ['record_pf1', 'Best records, plus 1 spot for the most points among the rest'],
  ['record_pf2', 'Best records, plus 2 spots for the most points among the rest'],
  ['div', 'Division winners, then the best records'],
  ['div_pf1', 'Division winners, the best records, plus 1 spot for most points'],
  ['custom', 'Something else (write it)'],
];
const BL_TIEBREAK = [
  ['pf_h2h', 'Points for → head-to-head → coin flip'],
  ['h2h_pf', 'Head-to-head → points for → coin flip'],
  ['pf_pa', 'Points for → points against → head-to-head → coin flip'],
  ['maxpf', 'Points for → max points for → head-to-head → coin flip'],
];
const BL_TIEBREAK_STEPS = {
  pf_h2h: ['Total points scored', 'Head-to-head record', 'Coin flip'],
  h2h_pf: ['Head-to-head record', 'Total points scored', 'Coin flip'],
  pf_pa: ['Total points scored', 'Total points scored against (more ranks higher)', 'Head-to-head record', 'Coin flip'],
  maxpf: ['Total points scored', 'Max points for (best possible lineups)', 'Head-to-head record', 'Coin flip'],
};
const BL_CONSOLATION = [['none', 'No consolation bracket'], ['toilet', 'Toilet bowl, for bragging rights'], ['toilet_punish', 'Toilet bowl, and the loser gets a punishment'], ['last_punish', 'No bracket, but last place gets a punishment']];
const BL_TRADE_REVIEW = [['collusion', 'No veto: only collusion gets a trade reversed'], ['commish', 'The commissioner reviews each trade'], ['vote', 'League vote can veto a trade']];
const BL_ROOKIE_ORDER = [
  ['maxpf', 'Non-playoff teams by max points for (lowest first), then playoff teams by finish'],
  ['record', 'Reverse order of final standings'],
  ['lottery', 'Lottery among non-playoff teams, then playoff teams by finish'],
  ['custom', 'Something else (write it)'],
];
const BL_DRAFT_ORDER = [['random', 'Drawn at random before each draft'], ['reverse', 'Reverse order of last season\'s standings'], ['custom', 'Something else (write it)']];
const BL_MISSED = [['autopick', 'The platform autopicks'], ['skip', 'The pick is skipped; the owner can make it up later']];
const BL_VOTE = [['majority', 'Majority'], ['twothirds', 'Two-thirds'], ['threequarters', 'Three-quarters'], ['unanimous', 'Unanimous']];
const BL_VOTE_FRAC = { majority: 0.5000001, twothirds: 2 / 3, threequarters: 0.75, unanimous: 1 };
const BL_PICK_DUES = [['none', 'No'], ['half', 'Yes, half that season\'s dues'], ['full', 'Yes, that season\'s full dues']];
const BL_EFFECT = [['next', 'The next season'], ['two', 'After one full season of notice']];

const BL_QUESTIONS = [
  { key: 'commish', group: 'League', label: 'Commissioner(s)', type: 'text' },
  { key: 'chat', group: 'League', label: 'Where the league talks', type: 'text', help: 'e.g. the league chat on Sleeper, a GroupMe, a Discord' },
  { key: 'dues', group: 'Money', label: 'Dues per team ($)', type: 'number' },
  { key: 'dueDate', group: 'Money', label: 'Dues are due', type: 'text' },
  { key: 'payMethod', group: 'Money', label: 'Paid through', type: 'text', help: 'Venmo, LeagueSafe, cash…' },
  { key: 'prepay', group: 'Money', label: 'Dues paid a season in advance', type: 'check', when: f => f.format !== 'redraft' },
  { key: 'payouts', group: 'Money', label: 'Payouts', type: 'payouts' },
  { key: 'remainder', group: 'Money', label: 'Money left over after payouts goes to', type: 'text', help: 'Only used if the payouts add up to less than the pot' },
  { key: 'playoffQual', group: 'Season', label: 'Who makes the playoffs', type: 'select', options: BL_PLAYOFF_QUAL, when: blHasPlayoffs },
  { key: 'playoffQualText', group: 'Season', label: 'Describe how teams make the playoffs', type: 'textarea', when: f => blHasPlayoffs(f), showIf: a => a.playoffQual === 'custom' },
  { key: 'reseed', group: 'Season', label: 'Re-seed after each playoff round', type: 'check', when: f => blHasPlayoffs(f) && f.playoffTeams > 2 },
  { key: 'tiebreak', group: 'Season', label: 'Standings tiebreakers', type: 'select', options: BL_TIEBREAK, when: f => !f.noPlayoffs },
  { key: 'consolation', group: 'Season', label: 'Consolation / last place', type: 'select', options: BL_CONSOLATION, when: f => !f.guillotine,
    optionsFor: f => (blHasPlayoffs(f) ? BL_CONSOLATION : BL_CONSOLATION.filter(o => !/^toilet/.test(o[0]))) },
  { key: 'punishment', group: 'Season', label: 'The punishment', type: 'text', when: f => !f.guillotine, showIf: a => /punish/.test(a.consolation) },
  { key: 'draftOrder', group: 'Drafts', label: 'Draft order', type: 'select', options: BL_DRAFT_ORDER, when: f => f.format !== 'dynasty' },
  { key: 'rookieOrder', group: 'Drafts', label: 'Rookie draft order', type: 'select', options: BL_ROOKIE_ORDER, when: f => f.format === 'dynasty' },
  { key: 'orderText', group: 'Drafts', label: 'Describe the draft order', type: 'textarea', showIf: a => a.rookieOrder === 'custom' || a.draftOrder === 'custom' },
  { key: 'keeperRule', group: 'Drafts', label: 'Keeper cost', type: 'text', when: f => f.format === 'keeper', help: 'e.g. a kept player costs the pick one round earlier than where he was drafted' },
  { key: 'missedPick', group: 'Drafts', label: 'If an owner misses a pick', type: 'select', options: BL_MISSED },
  { key: 'tradeReview', group: 'Trades', label: 'Trade review', type: 'select', options: BL_TRADE_REVIEW, when: f => !f.trades.disabled },
  { key: 'pickDues', group: 'Trades', label: 'Trading a future pick requires that season\'s dues', type: 'select', options: BL_PICK_DUES, when: f => f.trades.pickTrading && !f.trades.disabled },
  { key: 'vote', group: 'Rules', label: 'Votes needed to change a rule', type: 'select', options: BL_VOTE },
  { key: 'effect', group: 'Rules', label: 'Rule changes that affect competition take effect', type: 'select', options: BL_EFFECT },
  { key: 'penalties', group: 'Rules', label: 'Penalties, least to most serious', type: 'text' },
  { key: 'conduct', group: 'Wording', label: 'Owner Conduct', type: 'textarea', long: true },
  { key: 'commishText', group: 'Wording', label: 'Commissioner & Disputes', type: 'textarea', long: true },
  { key: 'other', group: 'Wording', label: 'Other rules (optional, one per line)', type: 'textarea' },
  { key: 'changelog', group: 'Wording', label: 'Changelog (optional, one change per line, newest first)', type: 'textarea' },
];

function blConductDefault(f) {
  const keeps = f.format === 'redraft' ? 'keeps the team as it stands' : 'keeps the team as it stands (traded players and picks stay traded)';
  return `Every owner is expected to be active all season: ${f.bestBall ? 'keep a full, healthy roster' : 'set a full, honest lineup every week'}, answer trade offers and league votes, and pay on time. `
    + `Play to win every week, even after you're out of contention. Benching starters, starting players who won't play, or dropping valuable players to weaken your own team hurts the whole league. `
    + `Collusion is forbidden. That includes trades meant to help another team rather than your own, "loaning" players, delayed or two-part trades, and agreements to split winnings. `
    + `Trash talk is encouraged; personal attacks are not. One team per owner. `
    + `An owner who stops playing, misses the dues deadline without a word, or skips the draft without notice has abandoned their team. `
    + `The commissioner will find a replacement, who ${keeps} but doesn't inherit any penalties. A departing owner forfeits any dues paid and any winnings.`;
}
function blCommishDefault(f) {
  return `The commissioner acts in good faith and in the league's best interest. They interpret these rules, settle disputes, and rule on anything the by-laws don't cover; those rulings are final. `
    + `If a loophole is exploited, the commissioner may close it right away, and the fix goes to a league vote in the offseason. `
    + `The commissioner may not change scoring, rosters or payouts without a vote. `
    + `Mistakes (an accidental drop, or a lineup that couldn't be set because the app failed) must be reported to the commissioner before the affected game kicks off, or by the end of the day for a drop. The commissioner may undo a move that was clearly an error. `
    + `If the platform's settings ever disagree with these by-laws, the settings stand until the commissioner fixes them. These written rules beat anything said in the group chat.`;
}

// Every answer's default. ctx: {commish, today}.
function blDefaults(f, ctx = {}) {
  const dues = 0;
  const divs = f.divisions > 1;
  return {
    commish: ctx.commish || '',
    chat: `the league chat on ${f.platform}`,
    dues,
    dueDate: f.format === 'redraft' ? 'before the draft' : 'before the rookie draft',
    payMethod: '',
    prepay: false,
    payouts: null,                 // null = follow dues (blPayoutRows)
    remainder: 'a league trophy fund',
    playoffQual: divs ? 'div' : 'record',
    playoffQualText: '',
    reseed: false,
    tiebreak: 'pf_h2h',
    consolation: 'none',
    punishment: '',
    draftOrder: f.format === 'keeper' ? 'reverse' : 'random',
    rookieOrder: 'maxpf',
    orderText: '',
    keeperRule: '',
    missedPick: f.format === 'dynasty' ? 'skip' : 'autopick',
    tradeReview: f.trades.vetoVotes ? 'vote' : 'collusion',
    pickDues: f.format === 'dynasty' ? 'half' : 'none',
    vote: 'threequarters',
    effect: 'next',
    penalties: f.format === 'redraft'
      ? 'warning → loss of waiver and trade rights → FAAB fine → removal from the league'
      : 'warning → loss of waiver and trade rights → FAAB fine → loss of a draft pick → removal from the league',
    conduct: blConductDefault(f),
    commishText: blCommishDefault(f),
    other: '',
    changelog: '',
  };
}

// Default payouts follow the pot: 60 / 25 / 15, rounded to $5, 1st takes the rounding.
function blPayoutRows(f, a) {
  if (Array.isArray(a.payouts)) return a.payouts.filter(r => r && (r.label || r.amount));
  const pot = Number(a.dues || 0) * Number(f.teams || 0);
  if (!pot) return [];
  if (f.noPlayoffs) return [{ label: 'Most points', amount: pot }];
  const r5 = x => Math.round(x / 5) * 5;
  const second = r5(pot * 0.25), third = r5(pot * 0.15);
  return [{ label: '1st place', amount: pot - second - third }, { label: '2nd place', amount: second }, { label: '3rd place', amount: third }];
}

// Answers merged over defaults. Unknown keys and wrong types are dropped.
function blAnswers(f, answers, ctx) {
  const d = blDefaults(f, ctx);
  const out = { ...d };
  for (const [k, v] of Object.entries(answers || {})) {
    if (!(k in d) || v == null) continue;
    if (k === 'payouts') { if (Array.isArray(v)) out.payouts = v; continue; }
    if (typeof d[k] === 'boolean') out[k] = !!v;
    else if (typeof d[k] === 'number') out[k] = Number(v) || 0;
    else out[k] = String(v);
  }
  return out;
}

// ── The document ─────────────────────────────────────────────────────────────
function blBuild(f, answers, ctx = {}) {
  const a = blAnswers(f, answers, ctx);
  const today = ctx.today || new Date().toISOString().slice(0, 10);
  const lines = s => String(s || '').split('\n').map(x => x.trim()).filter(Boolean);
  const S = [];
  const dynasty = f.format === 'dynasty', keeper = f.format === 'keeper';
  const playoffs = blHasPlayoffs(f);
  const pWeeks = blPlayoffWeeks(f);
  const regEnd = f.playoffStart ? f.playoffStart - 1 : null;
  const payouts = blPayoutRows(f, a);
  const pot = Number(a.dues || 0) * Number(f.teams || 0);
  const paid = payouts.reduce((s, r) => s + Number(r.amount || 0), 0);
  const votesNeeded = f.teams ? Math.min(f.teams, Math.ceil(f.teams * BL_VOTE_FRAC[a.vote] - 1e-9)) : null;

  // 1. League Overview
  {
    const glance = [];
    glance.push(`**Format:** ${f.teams ? `${f.teams}-team ` : ''}${blFormatWord(f)}${f.divisions > 1 ? `, ${f.divisions} divisions` : ''}, on ${f.platform}`);
    if (f.slots.length) glance.push(`**Starters:** ${blLineup(f)}`);
    glance.push(`**Scoring:** ${blScoringHeadline(f)}`);
    if (f.guillotine) glance.push('**Season:** the lowest-scoring team each week is eliminated until one is left');
    else if (playoffs && regEnd) glance.push(`**Season:** ${regEnd}-week regular season; ${f.playoffTeams}-team playoff in ${blWeeks(pWeeks[0], pWeeks[pWeeks.length - 1])}`);
    else if (f.noPlayoffs) glance.push('**Season:** no playoffs; most points wins');
    if (f.waivers.kind === 'faab' && !f.waivers.disabled) glance.push(`**Waivers:** FAAB, ${blMoney(f.waivers.budget)} budget`);
    if (!f.trades.disabled) glance.push(`**Trade deadline:** ${f.trades.deadlineWeek ? `Week ${f.trades.deadlineWeek}` : f.trades.deadlineDate || 'none'}`);
    if (a.dues) glance.push(`**Dues:** ${blMoney(a.dues)} a team${payouts[0] ? `; ${payouts[0].label} wins ${blMoney(payouts[0].amount)}` : ''}`);
    const who = [a.commish && `**Commissioner:** ${a.commish}`, a.chat && `**League chat:** ${a.chat}`].filter(Boolean);
    S.push({ title: 'League Overview', blocks: [
      { p: `${f.name} is a ${f.teams ? `${f.teams}-team ` : ''}${blFormatWord(f)} fantasy football league hosted on ${f.platform}. These by-laws exist to keep the league fair, fun and around for a long time. Where they are silent, the commissioner decides (see Commissioner & Disputes).` },
      ...(who.length ? [{ ul: who }] : []),
      { p: '**At a glance**' },
      { ul: glance },
    ] });
  }

  // 2. Rosters & Lineups
  {
    const ul = [];
    if (f.slots.length) ul.push(`**Starting lineup (${f.slots.length}):** ${blLineup(f)}.`);
    if (f.bench) ul.push(`**Bench:** ${f.bench} spot${f.bench === 1 ? '' : 's'}.`);
    if (f.ir) ul.push(`**Injured reserve:** ${f.ir} spot${f.ir === 1 ? '' : 's'}. A player may go on IR only while his status is ${f.irAllow.join(', ').replace(/, ([^,]*)$/, ' or $1')}. When he no longer qualifies he must come off IR before the team makes any other move.`);
    if (f.taxi) ul.push(`**Taxi squad:** ${f.taxi} spot${f.taxi === 1 ? '' : 's'} for ${f.taxiVets ? 'players' : 'rookies and young players'}${f.taxiYears ? ` in their first ${f.taxiYears === 1 ? 'season' : `${blWord(f.taxiYears)} seasons`}` : ''}. A player promoted off the taxi squad can't be sent back.`);
    if (dynasty) ul.push('Every player stays on his team, season to season, until he is traded or dropped.');
    if (keeper) ul.push(`**Keepers:** each team may keep up to ${f.maxKeepers ? blWord(f.maxKeepers) : 'the allowed number of'} player${f.maxKeepers === 1 ? '' : 's'} from one season to the next.${a.keeperRule ? ` ${a.keeperRule.replace(/\.?$/, '.')}` : ''}`);
    const blocks = [{ ul }];
    if (f.bestBall) blocks.push({ p: `This is a best ball league: each week ${f.platform} counts your highest-scoring possible lineup, so there are no lineups to set.` });
    else blocks.push({ p: 'Players lock at the kickoff of their own game. Every team must start a full lineup of players who are expected to play that week; a player on bye, ruled out or without an NFL team is not a valid starter.' });
    S.push({ title: 'Rosters & Lineups', blocks });
  }

  // 3. Scoring
  {
    const groups = blScoringGroups(f);
    const blocks = [{ p: `Headline: ${blScoringHeadline(f)}. The full list:` }];
    for (const g of groups) blocks.push({ ul: [{ text: `**${g.group}**`, ul: g.items }] });
    if (f.scoringPartial) blocks.push({ p: `Kicker, defense and any other categories score exactly as set on ${f.platform}.` });
    blocks.push({ p: `If this list and ${f.platform}'s settings ever disagree, ${f.platform}'s settings stand until the commissioner corrects them.` });
    S.push({ title: 'Scoring', blocks });
  }

  // 4. Season & Playoffs
  {
    const ul = [];
    if (f.guillotine) {
      ul.push('Each week the lowest-scoring team is eliminated, and its players go back to waivers. The last team standing wins.');
    } else if (f.noPlayoffs) {
      ul.push(`There are no playoffs. The champion is the team with the most total points${regEnd ? ` over ${blWeeks(f.startWeek, regEnd)}` : ' over the season'}.`);
    } else {
      if (regEnd) ul.push(`The regular season runs ${blWeeks(f.startWeek, regEnd)}. Every week is a head-to-head matchup.`);
      if (f.median) ul.push('Every week also counts a second game against the league median: score in the top half of the league that week for an extra win, the bottom half for an extra loss.');
      if (f.divisions > 1) ul.push(`The league has ${f.divisions} divisions.`);
    }
    if (!f.noPlayoffs) {
      const steps = BL_TIEBREAK_STEPS[a.tiebreak] || BL_TIEBREAK_STEPS.pf_h2h;
      ul.push({ text: 'Ties in the standings are broken by:', ul: steps.map((s, i) => `${i + 1}. ${s}`) });
    }
    const blocks = [{ ul }];
    if (playoffs) {
      const P = f.playoffTeams, D = f.divisions > 1 ? f.divisions : 0;
      const qual = {
        record: `The ${P} teams with the best records make the playoffs.`,
        record_pf1: `The ${P - 1} teams with the best records make the playoffs, plus the highest-scoring team (total points for) among the rest. The points team takes the lowest seed.`,
        record_pf2: `The ${P - 2} teams with the best records make the playoffs, plus the two highest-scoring teams (total points for) among the rest. The points teams take the lowest seeds.`,
        div: D ? `Each division winner makes the playoffs, and the remaining ${P - D} spot${P - D === 1 ? '' : 's'} go to the best records among the rest. Division winners are seeded first.` : `The ${P} teams with the best records make the playoffs.`,
        div_pf1: D ? `Each division winner makes the playoffs, then the best records among the rest, and the final spot goes to the highest-scoring team (total points for) among the teams left out. Division winners are seeded first; the points team takes the lowest seed.` : `The ${P - 1} teams with the best records make the playoffs, plus the highest-scoring team among the rest.`,
        custom: a.playoffQualText,
      }[a.playoffQual] || '';
      const pul = [];
      if (qual) pul.push(qual);
      const byes = blByes(P);
      if (pWeeks.length) pul.push(`The playoffs are played in ${blWeeks(pWeeks[0], pWeeks[pWeeks.length - 1])}.${byes ? ` The top ${byes === 1 ? 'seed gets' : `${blWord(byes)} seeds get`} a first-round bye.` : ''}`);
      if (f.roundType === 1) pul.push('The championship is played over two weeks, with the points from both weeks added together.');
      if (f.roundType === 2) pul.push('Every playoff round is played over two weeks, with the points from both weeks added together.');
      if (P > 2) pul.push(a.reseed ? 'The bracket re-seeds after every round, so the highest seed left always plays the lowest seed left.' : 'The bracket is fixed; it does not re-seed after each round.');
      if (payouts.some(r => /3rd|third/i.test(r.label))) pul.push('A third-place game is played in the final week.');
      pul.push('A tied playoff game goes to the higher seed.');
      blocks.push({ p: '**Playoffs**' }, { ul: pul });
    }
    const consKey = playoffs ? a.consolation : (/punish/.test(a.consolation) ? 'last_punish' : 'none');
    const cons = {
      none: '',
      toilet: 'The teams that miss the playoffs play a consolation "toilet bowl" bracket, for bragging rights only.',
      toilet_punish: `The teams that miss the playoffs play a "toilet bowl" bracket. The loser ${a.punishment ? `must ${a.punishment.replace(/^must\s+/i, '').replace(/\.?$/, '.')}` : 'takes the league punishment.'}`,
      last_punish: `The last-place team ${a.punishment ? `must ${a.punishment.replace(/^must\s+/i, '').replace(/\.?$/, '.')}` : 'takes the league punishment.'}`,
    }[consKey] || '';
    if (cons && !f.guillotine) blocks.push({ p: cons });
    S.push({ title: 'Season & Playoffs', blocks });
  }

  // 5. Drafts
  {
    const ul = [];
    const d = f.draft;
    const hours = d.timerSec ? d.timerSec / 3600 : null;
    const timer = !hours ? '' : (hours >= 1 ? `${blNum(hours)}-hour` : d.timerSec >= 120 ? `${Math.round(d.timerSec / 60)}-minute` : `${d.timerSec}-second`) + ' pick clock';
    if (dynasty) {
      const kind = d.type === 'linear' ? 'linear (the same order every round)' : d.type === 'snake' ? 'snake' : '';
      ul.push(`Each offseason the league holds a ${d.rounds ? `${d.rounds}-round ` : ''}rookie draft${kind ? `, ${kind}` : ''}${timer ? `, on a ${timer}` : ''}. Every player not drafted becomes a free agent.`);
      const order = {
        maxpf: !playoffs ? 'Draft order: every team is ordered by max points for (the most it could have scored with perfect lineups), lowest first. Benching good players does not improve your pick.' : 'Draft order: the teams that missed the playoffs pick first, ordered by max points for (the most each could have scored with perfect lineups), lowest first. Playoff teams follow in reverse order of finish, so the champion picks last. Benching good players does not improve your pick.',
        record: !playoffs ? 'Draft order: reverse order of total points, so the top scorer picks last.' : 'Draft order: reverse order of the final standings, so the champion picks last.',
        lottery: 'Draft order: the teams that missed the playoffs are drawn by lottery for the first picks; playoff teams follow in reverse order of finish, so the champion picks last.',
        custom: a.orderText,
      }[a.rookieOrder];
      if (order) ul.push(order);
      ul.push('No players may be dropped while the draft is running.');
    } else {
      const kind = d.type === 'auction' ? 'an auction draft' : d.type === 'linear' ? 'a linear draft (the same order every round)' : d.type === 'snake' ? `a snake draft${d.reversal ? ` with a round-${d.reversal} reversal` : ''}` : 'a draft';
      ul.push(`Every season starts with ${kind}${d.rounds ? ` of ${d.rounds} rounds` : ''}${timer ? `, on a ${timer}` : ''}.`);
      if (d.type !== 'auction') {
        const order = { random: 'Draft order is drawn at random before each draft.', reverse: 'Draft order is the reverse of last season\'s final standings.', custom: a.orderText }[a.draftOrder];
        if (order) ul.push(order);
      }
    }
    ul.push(a.missedPick === 'skip'
      ? 'If an owner\'s clock runs out, the pick is skipped and the draft moves on; the owner may make the pick whenever they return.'
      : `If an owner's clock runs out, ${f.platform} autopicks for them.`);
    S.push({ title: 'Drafts', blocks: [{ ul }] });
  }

  // 6. Trades & Waivers
  {
    const t = f.trades, w = f.waivers;
    const tr = [];
    if (t.disabled) tr.push('Trading is turned off in this league.');
    else {
      const review = {
        collusion: 'Trades process as soon as both sides accept. There is no veto: the commissioner reverses a trade only for collusion.',
        commish: 'The commissioner reviews every trade and will block one only for collusion or a deal that clearly damages the league.',
        vote: `Accepted trades go to a league vote${t.vetoVotes ? `; ${t.vetoVotes} veto vote${t.vetoVotes === 1 ? '' : 's'} block a trade` : ''}. Vote against a trade only for collusion or a deal that clearly damages the league, never because it helps a rival.`,
      }[a.tradeReview];
      tr.push(review);
      if (t.reviewHours) tr.push(`Accepted trades take ${t.reviewHours % 24 === 0 ? blPlural(t.reviewHours / 24, 'day') : blPlural(t.reviewHours, 'hour')} to process.`);
      if (t.deadlineWeek) tr.push(`The trade deadline is Week ${t.deadlineWeek}: no trades after that week until the season is over.`);
      else if (t.deadlineDate) tr.push(`The trade deadline is ${t.deadlineDate}.`);
      else tr.push('There is no trade deadline.');
      if (t.pickTrading) {
        tr.push('Future draft picks may be traded.');
        if (a.pickDues !== 'none') tr.push(`An owner who trades away a pick in a season they haven't paid for must first pay ${a.pickDues === 'half' ? 'half of that season\'s dues' : 'that season\'s dues in full'}.`);
      }
      tr.push('A trade sent or accepted by mistake must be reported to the commissioner and the other owner within 15 minutes to be undone. Buyer\'s remorse is not a mistake.');
    }
    const wv = [];
    if (w.disabled) wv.push('Free-agent and waiver pickups are turned off in this league.');
    else if (w.kind === 'faab') {
      wv.push(`Waivers use blind bidding (FAAB). Each team gets a ${blMoney(w.budget)} budget for the season${w.minBid != null ? `, and the minimum bid is ${blMoney(w.minBid)}` : ''}. The highest bid wins; tied bids go to the team with the better waiver priority.`);
    } else if (w.kind === 'rolling') wv.push('Waivers use a rolling priority: a team that wins a claim moves to the back of the line.');
    else if (w.kind === 'reverse') wv.push('Waiver priority follows the reverse of the standings: the worst team claims first.');
    const timing = [];
    if (w.daily) timing.push('Waivers process every day');
    else if (w.day) timing.push(`Waivers process every ${w.day}`);
    if (w.clearDays != null && w.clearDays > 0) timing.push(`a dropped player stays on waivers for ${blPlural(w.clearDays, 'day')}`);
    if (timing.length && !w.disabled) wv.push(`${timing.join('; ')}. Players nobody claims become free agents, first come, first served, until their game kicks off.`);
    const blocks = [{ p: '**Trades**' }, { ul: tr }];
    if (wv.length) blocks.push({ p: '**Waivers**' }, { ul: wv });
    S.push({ title: 'Trades & Waivers', blocks });
  }

  // 7. Money
  {
    const ul = [];
    if (a.dues) {
      ul.push(`**Dues:** ${blMoney(a.dues)} per team per season, due ${a.dueDate || 'before the season'}${a.payMethod ? `, paid through ${a.payMethod}` : ''}.`);
      if (a.prepay) ul.push('Dues are paid one season in advance, so a team that leaves is already paid for while a replacement is found.');
      ul.push(`No team ${f.format === 'redraft' ? 'drafts' : 'makes a move in the new season'} until its dues are paid.`);
    } else ul.push('This is a free league: there are no dues.');
    const blocks = [{ ul }];
    if (payouts.length) {
      blocks.push({ p: `**Payouts**${pot ? ` (pot: ${blMoney(pot)})` : ''}` });
      blocks.push({ ul: payouts.map(r => `${r.label}: ${blMoney(r.amount)}`) });
      if (pot && paid < pot) blocks.push({ p: `The remaining ${blMoney(pot - paid)} goes to ${a.remainder || 'the league'}.` });
      blocks.push({ p: 'Winnings are paid out within a week of the championship.' });
    }
    if (a.dues) blocks.push({ p: 'There are no refunds once dues are paid, except in extraordinary circumstances at the commissioner\'s discretion. If the league ever folds, any money left over is split evenly among the owners at that time.' });
    S.push({ title: 'Money', blocks });
  }

  // 8. Owner Conduct / 9. Commissioner & Disputes — one statement each
  S.push({ title: 'Owner Conduct', blocks: [{ p: a.conduct }] });
  S.push({ title: 'Commissioner & Disputes', blocks: [
    { p: a.commishText },
    ...(a.penalties ? [{ p: `Penalties, from least to most serious: ${a.penalties}.`.replace('..', '.') }] : []),
  ] });

  // 10. Changing the Rules
  {
    const word = { majority: 'a majority', twothirds: 'two-thirds', threequarters: 'three-quarters', unanimous: 'every owner' }[a.vote];
    const ul = [
      `Any owner may propose a rule change to the commissioner. Votes are held in the offseason${dynasty ? ', before the rookie draft' : ', before the draft'}.`,
      `A change passes with ${a.vote === 'unanimous' ? 'a unanimous vote' : `${word} of the league`}${votesNeeded && a.vote !== 'unanimous' ? ` (${votesNeeded} of ${f.teams} votes)` : ''}. If a vote fails, the current rule stays, and the same proposal can't come back for a year.`,
      a.effect === 'two'
        ? 'A change that affects competition (scoring, lineups, roster size, playoffs, payouts) takes effect only after one full season of notice, so every owner can plan for it. Other changes take effect right away.'
        : 'A change that affects competition (scoring, lineups, roster size, playoffs, payouts) takes effect the next season. Other changes take effect right away.',
      'Rules never change mid-season except by a unanimous vote.',
    ];
    const blocks = [{ ul }];
    const log = lines(a.changelog);
    if (log.length) blocks.push({ p: '**Changelog**' }, { ul: log });
    S.push({ title: 'Changing the Rules', blocks });
  }

  const other = lines(a.other);
  if (other.length) S.push({ title: 'Other Rules', blocks: [{ ul: other }] });

  return { title: `${f.name} By-laws`, updated: today, season: f.season, sections: S };
}

// ── Renderers ────────────────────────────────────────────────────────────────
const blEsc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// **bold** → [{t, b}]
function blRuns(text) {
  const out = [];
  String(text || '').split(/(\*\*[^*]+\*\*)/).forEach(part => {
    if (!part) return;
    const m = part.match(/^\*\*([^*]+)\*\*$/);
    out.push(m ? { t: m[1], b: true } : { t: part, b: false });
  });
  return out;
}
const blPlain = text => blRuns(text).map(r => r.t).join('');
const blDateWords = iso => { const [y, m, d] = iso.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' }); };

function blHtml(doc) {
  const inl = t => blRuns(t).map(r => (r.b ? `<strong>${blEsc(r.t)}</strong>` : blEsc(r.t))).join('');
  const list = items => `<ul>${items.map(it => typeof it === 'string' ? `<li>${inl(it)}</li>`
    : `<li>${inl(it.text)}${it.ul ? list(it.ul) : ''}</li>`).join('')}</ul>`;
  return `<h1>${blEsc(doc.title)}</h1><p><em>Last updated ${blEsc(blDateWords(doc.updated))}</em></p>`
    + doc.sections.map((s, i) => `<h2>${i + 1}. ${blEsc(s.title)}</h2>`
      + s.blocks.map(b => (b.p != null ? `<p>${inl(b.p)}</p>` : list(b.ul))).join('')).join('');
}

function blText(doc) {
  const out = [doc.title.toUpperCase(), `Last updated ${blDateWords(doc.updated)}`, ''];
  const list = (items, depth) => items.forEach(it => {
    const pad = '  '.repeat(depth);
    if (typeof it === 'string') out.push(`${pad}• ${blPlain(it)}`);
    else { out.push(`${pad}• ${blPlain(it.text)}`); if (it.ul) list(it.ul, depth + 1); }
  });
  doc.sections.forEach((s, i) => {
    out.push(`${i + 1}. ${s.title.toUpperCase()}`, '');
    for (const b of s.blocks) {
      if (b.p != null) out.push(blPlain(b.p)); else list(b.ul, 0);
      out.push('');
    }
  });
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

// ── .docx (a zip of WordprocessingML, stored uncompressed) ───────────────────
const blXml = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function blDocxXml(doc) {
  const run = (r, extra = '') => `<w:r><w:rPr>${r.b ? '<w:b/>' : ''}${extra}</w:rPr><w:t xml:space="preserve">${blXml(r.t)}</w:t></w:r>`;
  const para = (text, style, numLvl) => `<w:p><w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ''}${numLvl != null
    ? `<w:numPr><w:ilvl w:val="${numLvl}"/><w:numId w:val="1"/></w:numPr>` : ''}</w:pPr>${blRuns(text).map(r => run(r)).join('')}</w:p>`;
  const body = [para(doc.title, 'Title'), `<w:p><w:pPr><w:pStyle w:val="Subtitle"/></w:pPr>${run({ t: `Last updated ${blDateWords(doc.updated)}` })}</w:p>`];
  const list = (items, lvl) => items.forEach(it => {
    if (typeof it === 'string') body.push(para(it, 'ListParagraph', lvl));
    else { body.push(para(it.text, 'ListParagraph', lvl)); if (it.ul) list(it.ul, Math.min(lvl + 1, 2)); }
  });
  doc.sections.forEach((s, i) => {
    body.push(para(`${i + 1}. ${s.title}`, 'Heading1'));
    for (const b of s.blocks) { if (b.p != null) body.push(para(b.p)); else list(b.ul, 0); }
  });
  const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${W}><w:body>${body.join('')}`
    + '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>';
  const font = '<w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/>';
  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles ${W}>`
    + `<w:docDefaults><w:rPrDefault><w:rPr>${font}<w:sz w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="264" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>`
    + '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>'
    + '<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="60"/></w:pPr><w:rPr><w:b/><w:sz w:val="44"/><w:color w:val="1F4E3D"/></w:rPr></w:style>'
    + '<w:style w:type="paragraph" w:styleId="Subtitle"><w:name w:val="Subtitle"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="240"/></w:pPr><w:rPr><w:i/><w:color w:val="666666"/></w:rPr></w:style>'
    + '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="320" w:after="120"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="30"/><w:color w:val="1F4E3D"/></w:rPr></w:style>'
    + '<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="60"/><w:contextualSpacing/></w:pPr></w:style>'
    + '</w:styles>';
  const lvl = (i, ch) => `<w:lvl w:ilvl="${i}"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="${ch}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${720 * (i + 1)}" w:hanging="360"/></w:pPr><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/></w:rPr></w:lvl>`;
  const numbering = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:numbering ${W}><w:abstractNum w:abstractNumId="0">${lvl(0, '•')}${lvl(1, '◦')}${lvl(2, '▪')}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`;
  const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  return {
    '[Content_Types].xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
      + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'
      + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
      + '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>'
      + '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>'
      + '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>',
    '_rels/.rels': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
      + `<Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/>`
      + '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>',
    'docProps/core.xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">'
      + `<dc:title>${blXml(doc.title)}</dc:title><dc:creator>Commish's Corner — FF Historian</dc:creator></cp:coreProperties>`,
    'word/_rels/document.xml.rels': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
      + `<Relationship Id="rId1" Type="${R}/styles" Target="styles.xml"/><Relationship Id="rId2" Type="${R}/numbering" Target="numbering.xml"/></Relationships>`,
    'word/document.xml': document,
    'word/styles.xml': styles,
    'word/numbering.xml': numbering,
  };
}

let BL_CRC_TABLE = null;
function blCrc32(bytes) {
  if (!BL_CRC_TABLE) {
    BL_CRC_TABLE = new Uint32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; BL_CRC_TABLE[n] = c >>> 0; }
  }
  let c = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) c = BL_CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}
// files: {path: string} → Uint8Array of a stored (uncompressed) zip.
function blZip(files) {
  const enc = new TextEncoder();
  const parts = [], central = [];
  let offset = 0;
  const u16 = n => [n & 0xFF, (n >>> 8) & 0xFF];
  const u32 = n => [n & 0xFF, (n >>> 8) & 0xFF, (n >>> 16) & 0xFF, (n >>> 24) & 0xFF];
  const DOS_TIME = 0, DOS_DATE = (2026 - 1980) << 9 | 1 << 5 | 1;
  for (const [path, text] of Object.entries(files)) {
    const name = enc.encode(path), data = enc.encode(text), crc = blCrc32(data);
    const head = [...u16(20), ...u16(0x0800), ...u16(0), ...u16(DOS_TIME), ...u16(DOS_DATE), ...u32(crc), ...u32(data.length), ...u32(data.length), ...u16(name.length), ...u16(0)];
    const local = Uint8Array.from([...u32(0x04034b50), ...head]);
    parts.push(local, name, data);
    central.push(Uint8Array.from([...u32(0x02014b50), ...u16(20), ...head, ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(offset)]), name);
    offset += local.length + name.length + data.length;
  }
  const cdSize = central.reduce((s, b) => s + b.length, 0);
  const n = Object.keys(files).length;
  const end = Uint8Array.from([...u32(0x06054b50), ...u16(0), ...u16(0), ...u16(n), ...u16(n), ...u32(cdSize), ...u32(offset), ...u16(0)]);
  const all = [...parts, ...central, end];
  const out = new Uint8Array(all.reduce((s, b) => s + b.length, 0));
  let p = 0;
  for (const b of all) { out.set(b, p); p += b.length; }
  return out;
}
const blDocx = doc => blZip(blDocxXml(doc));

const blApi = { BL_QUESTIONS, BL_SLOT_LABEL, blFactsSleeper, blFactsEspn, blScoringGroups, blScoringHeadline, blLineup,
  blPlayoffWeeks, blHasPlayoffs, blDefaults, blAnswers, blPayoutRows, blBuild, blHtml, blText, blDocx, blDocxXml, blZip, blCrc32, blRuns };
if (typeof module !== 'undefined' && module.exports) module.exports = blApi;
