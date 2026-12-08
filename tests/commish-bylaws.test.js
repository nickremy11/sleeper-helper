// Run with: node --test tests/*.test.js
const test = require('node:test');
const assert = require('node:assert');
const B = require('../pages/commish-bylaws.js');

const sleeperLeague = (over = {}) => ({
  name: 'Test League', season: '2026', total_rosters: 12,
  roster_positions: ['QB', 'RB', 'RB', 'WR', 'WR', 'WR', 'TE', 'FLEX', 'FLEX', 'SUPER_FLEX', 'BN', 'BN', 'BN', 'IR'],
  scoring_settings: { pass_yd: 0.04, pass_td: 6, pass_int: -2, rush_yd: 0.1, rush_td: 6, rec: 0.5, rec_yd: 0.1, rec_td: 6,
    fum_lost: -2, xpm: 1, fgm_0_19: 3, sack: 1, pts_allow_0: 10, bonus_rec_te: 0.5, pass_cmp: 0 },
  settings: { type: 2, playoff_week_start: 15, playoff_teams: 6, playoff_round_type: 0, divisions: 0, reserve_slots: 2,
    reserve_allow_out: 1, taxi_slots: 4, taxi_years: 2, waiver_type: 2, waiver_budget: 1000, waiver_bid_min: 0,
    waiver_day_of_week: 2, waiver_clear_days: 1, trade_deadline: 11, trade_review_days: 0, draft_rounds: 4, ...over },
});
const draft = { type: 'linear', settings: { rounds: 4, pick_timer: 43200 } };
const text = (f, a) => B.blText(B.blBuild(f, a, { today: '2026-12-07', commish: 'Remy' }));

test('Sleeper facts: format, slots, waivers, trades, playoff weeks', () => {
  const f = B.blFactsSleeper(sleeperLeague(), draft);
  assert.strictEqual(f.format, 'dynasty');
  assert.strictEqual(f.slots.length, 10);
  assert.strictEqual(f.bench, 3);
  assert.deepStrictEqual(f.irAllow, ['IR', 'Out']);
  assert.strictEqual(f.waivers.kind, 'faab');
  assert.strictEqual(f.waivers.day, 'Wednesday');
  assert.strictEqual(f.trades.deadlineWeek, 11);
  assert.strictEqual(f.trades.pickTrading, true);
  assert.deepStrictEqual(B.blPlayoffWeeks(f), [15, 16, 17]);
  assert.strictEqual(B.blLineup(f), '1 QB, 2 RB, 3 WR, 1 TE, 2 FLEX (RB/WR/TE), 1 SUPERFLEX (QB/RB/WR/TE)');
});

test('a trade deadline of 99 means none', () => {
  const f = B.blFactsSleeper(sleeperLeague({ trade_deadline: 99 }), draft);
  assert.strictEqual(f.trades.deadlineWeek, null);
  assert.match(text(f, {}), /There is no trade deadline/);
});

test('scoring: yards per point, zero values dropped, K/DEF only with those slots', () => {
  const f = B.blFactsSleeper(sleeperLeague(), draft);
  const groups = B.blScoringGroups(f);
  const flat = groups.flatMap(g => g.items);
  assert.ok(flat.includes('Passing yards: 1 point per 25 yards'));
  assert.ok(flat.includes('Interception thrown: −2 points'));
  assert.ok(!flat.some(x => /Completion/.test(x)));
  assert.ok(!groups.some(g => g.group === 'Kicking' || g.group === 'Team Defense'));
  assert.match(B.blScoringHeadline(f), /^Half PPR · 6-point passing TDs · superflex · \+0\.5 TE premium$/);

  const withK = B.blFactsSleeper({ ...sleeperLeague(), roster_positions: [...sleeperLeague().roster_positions, 'K', 'DEF'] }, draft);
  const g2 = B.blScoringGroups(withK);
  assert.ok(g2.find(g => g.group === 'Kicking').items.includes('Field goal made, 0–19 yards: 3 points'));
  assert.ok(g2.find(g => g.group === 'Team Defense').items.includes('Points allowed: 0: 10 points'));
});

test('playoff qualification wording follows the answer', () => {
  const f = B.blFactsSleeper(sleeperLeague(), draft);
  assert.match(text(f, {}), /The 6 teams with the best records make the playoffs/);
  assert.match(text(f, { playoffQual: 'record_pf1' }), /The 5 teams with the best records make the playoffs, plus the highest-scoring team/);
  assert.match(text(f, { playoffQual: 'record_pf2' }), /The 4 teams with the best records .* plus the two highest-scoring teams/);
  assert.match(text(f, { playoffQual: 'custom', playoffQualText: 'Everyone gets in.' }), /Everyone gets in\./);
  assert.match(text(f, {}), /top two seeds get a first-round bye/);
});

test('divisions default the playoff question to division winners', () => {
  const f = B.blFactsSleeper(sleeperLeague({ divisions: 3 }), draft);
  assert.strictEqual(B.blDefaults(f).playoffQual, 'div');
  assert.match(text(f, {}), /Each division winner makes the playoffs, and the remaining 3 spots/);
});

test('payouts follow the pot by default and the remainder is named', () => {
  const f = B.blFactsSleeper(sleeperLeague(), draft);
  const a = B.blAnswers(f, { dues: 50 });
  const rows = B.blPayoutRows(f, a);
  assert.strictEqual(rows.reduce((s, r) => s + r.amount, 0), 600);
  assert.strictEqual(rows[0].label, '1st place');
  const t = text(f, { dues: 50, payouts: [{ label: '1st place', amount: 400 }, { label: '2nd place', amount: 75 }] });
  assert.match(t, /The remaining \$125 goes to a league trophy fund/);
  assert.match(t, /Dues: \$50 per team/);
});

test('vote count follows team count', () => {
  const f = B.blFactsSleeper(sleeperLeague(), draft);
  assert.match(text(f, {}), /three-quarters of the league \(9 of 12 votes\)/);
  assert.match(text(f, { vote: 'majority' }), /a majority of the league \(7 of 12 votes\)/);
  assert.match(text(f, { vote: 'twothirds' }), /\(8 of 12 votes\)/);
});

test('redraft leagues drop dynasty-only wording', () => {
  const f = B.blFactsSleeper(sleeperLeague({ type: 0, taxi_slots: 0 }), { type: 'snake', settings: { rounds: 15, reversal_round: 3 } });
  const t = text(f, {});
  assert.doesNotMatch(t, /rookie draft|Taxi|Future draft picks|traded players and picks/);
  assert.match(t, /snake draft with a round-3 reversal of 15 rounds/);
  assert.match(t, /drawn at random/);
});

test('no-playoff (points) league: champion by points, toilet bowl turns into last place', () => {
  const f = B.blFactsSleeper(sleeperLeague({ playoff_week_start: 0 }), draft);
  const t = text(f, { consolation: 'toilet_punish', punishment: 'buy the trophy' });
  assert.match(t, /There are no playoffs/);
  assert.match(t, /The last-place team must buy the trophy\./);
  assert.doesNotMatch(t, /toilet/i);
});

test('answers ignore unknown keys and coerce types', () => {
  const f = B.blFactsSleeper(sleeperLeague(), draft);
  const a = B.blAnswers(f, { dues: '40', reseed: 1, bogus: 'x', payouts: 'nope' });
  assert.strictEqual(a.dues, 40);
  assert.strictEqual(a.reseed, true);
  assert.ok(!('bogus' in a));
  assert.strictEqual(a.payouts, null);
});

test('ESPN facts', () => {
  const d = { seasonId: 2026, teams: new Array(10).fill({}), settings: {
    name: 'ESPN Lg',
    scheduleSettings: { matchupPeriodCount: 14, playoffTeamCount: 4, playoffMatchupPeriodLength: 1, divisions: [{}] },
    rosterSettings: { lineupSlotCounts: { 0: 1, 2: 2, 4: 2, 6: 1, 23: 1, 16: 1, 17: 1, 20: 7, 21: 1 } },
    acquisitionSettings: { isUsingAcquisitionBudget: true, acquisitionBudget: 100, minimumBid: 0, waiverHours: 48, waiverProcessDays: ['WEDNESDAY'] },
    tradeSettings: { deadlineDate: Date.UTC(2026, 10, 18), vetoVotesRequired: 4, revisionHours: 48 },
    draftSettings: { type: 'SNAKE', timePerSelection: 90, keeperCount: 0 },
  } };
  const f = B.blFactsEspn(d, { rec: 1, pass_td: 4 });
  assert.strictEqual(f.teams, 10);
  assert.strictEqual(f.playoffStart, 15);
  assert.strictEqual(f.divisions, 0);
  assert.strictEqual(f.waivers.day, 'Wednesday');
  assert.strictEqual(f.trades.deadlineDate, '2026-11-18');
  assert.strictEqual(B.blDefaults(f).tradeReview, 'vote');
  const t = text(f, {});
  assert.match(t, /4 veto votes block a trade/);
  assert.match(t, /90-second pick clock/);
  assert.match(t, /Kicker, defense and any other categories score exactly as set on ESPN/);
});

test('docx: a valid stored zip with the document parts', () => {
  const f = B.blFactsSleeper(sleeperLeague(), draft);
  const bytes = B.blDocx(B.blBuild(f, { commish: 'A & B <co>' }, { today: '2026-12-07' }));
  assert.deepStrictEqual([...bytes.slice(0, 4)], [0x50, 0x4b, 0x03, 0x04]);
  const xml = B.blDocxXml(B.blBuild(f, { commish: 'A & B <co>' }, { today: '2026-12-07' }))['word/document.xml'];
  assert.match(xml, /A &amp; B &lt;co&gt;/);
  assert.match(xml, /<w:b\/>/);
  assert.strictEqual(B.blCrc32(new TextEncoder().encode('123456789')), 0xCBF43926);
});

test('html escapes and bolds', () => {
  const f = B.blFactsSleeper(sleeperLeague(), draft);
  const html = B.blHtml(B.blBuild(f, { commish: '<script>' }, { today: '2026-12-07' }));
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /<strong>Commissioner:<\/strong>/);
});
