-- NOTE: `users.email_verified`, `users.is_admin`, and `eliteffl_keeper_options.espn_value`
-- are added via one-time migrations, run once by hand (ALTER TABLE ADD COLUMN isn't
-- safely re-runnable like CREATE TABLE IF NOT EXISTS):
--   ALTER TABLE users ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 1;
--   ALTER TABLE users ADD COLUMN is_admin       INTEGER NOT NULL DEFAULT 0;
--   ALTER TABLE eliteffl_keeper_options ADD COLUMN espn_value INTEGER;
--   ALTER TABLE roi_leagues ADD COLUMN left_league INTEGER NOT NULL DEFAULT 0;
--   ALTER TABLE roi_leagues ADD COLUMN prizes TEXT;
--   ALTER TABLE roi_seasons ADD COLUMN auto_facts TEXT;
-- New registrations explicitly insert email_verified = 0 until the OTP is confirmed.
CREATE TABLE IF NOT EXISTS users (
  id            TEXT PRIMARY KEY,
  email         TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  name             TEXT,
  sleeper_username TEXT,
  token_enc     TEXT,
  token_iv      TEXT,
  created_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sessions_user  ON sessions(user_id);

-- Last sign-in / last seen per account (Site Lead page). last_seen_at is written
-- at most every 5 minutes per user (touchActivity in auth.js).
CREATE TABLE IF NOT EXISTS user_activity (
  user_id       TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  last_login_at INTEGER,
  last_seen_at  INTEGER
);
CREATE INDEX IF NOT EXISTS idx_users_email    ON users(email);

-- ── Email verification (registration) + password reset — both one-time-passcode ──

CREATE TABLE IF NOT EXISTS email_verifications (
  user_id    TEXT    PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  code_hash  TEXT    NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts   INTEGER NOT NULL DEFAULT 0,
  sent_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS password_resets (
  user_id    TEXT    PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  code_hash  TEXT    NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts   INTEGER NOT NULL DEFAULT 0,
  sent_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS league_preferences (
  user_id    TEXT    NOT NULL,
  league_id  TEXT    NOT NULL,
  value      INTEGER DEFAULT 0,
  contender  INTEGER DEFAULT 1,
  updated_at INTEGER DEFAULT 0,
  PRIMARY KEY (user_id, league_id)
);

-- Scoreboard favourites: leagues pinned to the top of /scoreboard. A row = a
-- star. league_id is Sleeper's id or espn_{id}. Saved as a whole set (POST
-- replaces it), via /api/scoreboard/favorites.
CREATE TABLE IF NOT EXISTS scoreboard_favorites (
  user_id    TEXT    NOT NULL,
  league_id  TEXT    NOT NULL,
  PRIMARY KEY (user_id, league_id)
);

-- Commish's Corner: per-league overrides of "show the leagues I'm commissioner of".
-- on_flag 1 = added (not commish), 0 = hidden (commish). Whole set via /api/commish/leagues.
CREATE TABLE IF NOT EXISTS commish_leagues (
  user_id    TEXT    NOT NULL,
  league_id  TEXT    NOT NULL,
  on_flag    INTEGER NOT NULL,
  PRIMARY KEY (user_id, league_id)
);

-- Commish's Corner by-laws generator: the commissioner's answers for one league
-- (sparse JSON — the page fills the rest from the league's settings).
CREATE TABLE IF NOT EXISTS commish_bylaws (
  user_id     TEXT    NOT NULL,
  league_id   TEXT    NOT NULL,
  answers     TEXT    NOT NULL,
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (user_id, league_id)
);

-- Commish's Corner dues ledger: one JSON blob per league (which season tracking
-- started, the two rule settings, who is marked paid, every traded-away pick
-- seen). Engine: pages/commish-dues.js.
CREATE TABLE IF NOT EXISTS commish_dues (
  user_id     TEXT    NOT NULL,
  league_id   TEXT    NOT NULL,
  data        TEXT    NOT NULL,
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (user_id, league_id)
);

-- ── ROI Tracker ──────────────────────────────────────────────────────────────
-- A league is one row however many seasons it runs; its seasons are joined to
-- it by roi_seasons.league_id. `id` is client-generated. `platform` is
-- 'sleeper' | 'espn' | NULL (entered by hand / CSV only).
CREATE TABLE IF NOT EXISTS roi_leagues (
  user_id    TEXT    NOT NULL,
  id         TEXT    NOT NULL,
  name       TEXT    NOT NULL,
  platform   TEXT,
  buy_in     REAL,               -- the league's usual price, shown beside the name
  hidden     INTEGER NOT NULL DEFAULT 0,   -- 1 = left out of every total
  updated_at INTEGER NOT NULL DEFAULT 0,
  left_league INTEGER NOT NULL DEFAULT 0,  -- 1 = I'm no longer in it; still counted, listed last
  prizes     TEXT,               -- JSON {first, second, third, playoffs, points, seed1, weekly} in dollars; drives auto winnings
  suggest_off INTEGER NOT NULL DEFAULT 0,  -- 1 = dismissed "use a leaguemate's payouts". One-time: ALTER TABLE roi_leagues ADD COLUMN suggest_off INTEGER NOT NULL DEFAULT 0;
  PRIMARY KEY (user_id, id)
);

-- One row = "I was in this league that year". A missing row is a year I wasn't.
-- dues NULL = not paid yet (0 is a real, paid-nothing value). finish is the
-- hand-entered placing; auto_finish is what Sleeper/ESPN reported, stored once
-- the season is complete so it's never re-fetched. Shown: finish ?? auto_finish.
CREATE TABLE IF NOT EXISTS roi_seasons (
  user_id     TEXT    NOT NULL,
  league_id   TEXT    NOT NULL,
  season      INTEGER NOT NULL,
  ext_id      TEXT,              -- that season's Sleeper league_id, or espn_{id}
  dues        REAL,
  winnings    REAL,
  finish      INTEGER,
  auto_finish INTEGER,
  auto_of     INTEGER,           -- teams in the league when auto_finish was read
  auto_facts  TEXT,              -- JSON what the platform says I earned: {po, s1, pl, w, wk, done} — winnings are derived from it + the league's prizes
  updated_at  INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, league_id, season)
);

-- ── My Ranks tables ───────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS user_rankings (
  user_id     TEXT    NOT NULL,
  player_name TEXT    NOT NULL,
  team        TEXT,
  position    TEXT    NOT NULL,  -- QB | RB | WR | TE
  tier        INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (user_id, player_name)
);

CREATE INDEX IF NOT EXISTS idx_rankings_user ON user_rankings(user_id);

CREATE TABLE IF NOT EXISTS user_tier_picks (
  user_id    TEXT    NOT NULL,
  pick_name  TEXT    NOT NULL,
  tier       INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, pick_name)
);

CREATE INDEX IF NOT EXISTS idx_picks_user ON user_tier_picks(user_id);

-- ── Named Ranking Sets (imported/saved named sets) ────────────────────────────

CREATE TABLE IF NOT EXISTS named_ranking_sets (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_user_id TEXT    NOT NULL,
  name          TEXT    NOT NULL,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_named_sets_user ON named_ranking_sets(owner_user_id);

CREATE TABLE IF NOT EXISTS named_ranking_players (
  set_id      INTEGER NOT NULL,
  player_name TEXT    NOT NULL,
  team        TEXT    DEFAULT '',
  position    TEXT    NOT NULL,
  tier        INTEGER NOT NULL,
  PRIMARY KEY (set_id, player_name)
);

CREATE INDEX IF NOT EXISTS idx_named_players_set ON named_ranking_players(set_id);

CREATE TABLE IF NOT EXISTS named_ranking_set_shares (
  set_id              INTEGER NOT NULL,
  shared_with_user_id TEXT    NOT NULL,
  created_at          INTEGER NOT NULL,
  PRIMARY KEY (set_id, shared_with_user_id)
);

CREATE INDEX IF NOT EXISTS idx_shares_user ON named_ranking_set_shares(shared_with_user_id);

-- Sharing the primary (My Rankings) tier board
CREATE TABLE IF NOT EXISTS user_rankings_shares (
  owner_user_id       TEXT NOT NULL,
  shared_with_user_id TEXT NOT NULL,
  created_at          INTEGER NOT NULL,
  PRIMARY KEY (owner_user_id, shared_with_user_id)
);

CREATE INDEX IF NOT EXISTS idx_ur_shares_viewer ON user_rankings_shares(shared_with_user_id);

-- The primary tier board's own name (My Ranks → ✎ Rename). No row = "My Rankings".
CREATE TABLE IF NOT EXISTS user_rankings_meta (
  user_id    TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

-- A My Ranks board's value settings: dynasty/redraft (which auto-value curve,
-- rankValue() in shared-core.js), custom values per tier and per player
-- (JSON {tier: value} / {player_name: value}). set_id 0 = the owner's main
-- board, else a named_ranking_sets id. No row = dynasty, all auto.
CREATE TABLE IF NOT EXISTS ranking_values (
  owner_user_id TEXT    NOT NULL,
  set_id        INTEGER NOT NULL DEFAULT 0,
  format        TEXT    NOT NULL DEFAULT 'dynasty',   -- dynasty | redraft | rookie
  tier_values   TEXT    NOT NULL DEFAULT '{}',
  player_values TEXT    NOT NULL DEFAULT '{}',
  updated_at    INTEGER NOT NULL,
  PRIMARY KEY (owner_user_id, set_id)
);

-- ── ESPN Settings ─────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS espn_settings (
  user_id    TEXT    PRIMARY KEY,
  league_ids TEXT    NOT NULL DEFAULT '[]',
  espn_s2    TEXT,
  swid       TEXT,
  updated_at INTEGER
);

-- ── Projections (projections.ffhistorian.com) ─────────────────────────────────

-- Per-player projection inputs + pre-computed outputs.
-- `inputs` is a JSON blob of the rate fields entered on the Edit tab.
CREATE TABLE IF NOT EXISTS player_projections (
  user_id     TEXT    NOT NULL,
  player_name TEXT    NOT NULL,
  nfl_team    TEXT    NOT NULL,
  position    TEXT    NOT NULL,  -- QB | RB | WR | TE
  season      INTEGER NOT NULL,
  inputs      TEXT    NOT NULL,  -- JSON: all rate/input fields for this position
  calc_ppg    REAL,             -- pre-computed PPG in the configured scoring
  calc_pts    REAL,             -- season total (PPG × games_played)
  rank_2025   INTEGER,          -- 2025 positional rank, imported for comparison
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (user_id, player_name, season)
);

CREATE INDEX IF NOT EXISTS idx_player_proj_user ON player_projections(user_id, season);

-- Per-team allocation inputs (plays/game, pass %, rush %, target %).
CREATE TABLE IF NOT EXISTS team_projections (
  user_id    TEXT    NOT NULL,
  nfl_team   TEXT    NOT NULL,
  season     INTEGER NOT NULL,
  inputs     TEXT    NOT NULL,  -- JSON: plays_per_game, pass_pct, rush_pct, target_pct
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, nfl_team, season)
);

CREATE INDEX IF NOT EXISTS idx_team_proj_user ON team_projections(user_id, season);

-- Named scoring presets (e.g. "PPR", "Half-PPR", "Dynasty SF"), synced from the
-- projections app's scoring modal so other origins (e.g. the Draft Tracker on
-- helper.ffhistorian.com) can list them — these previously only lived in that
-- app's own browser localStorage and were invisible cross-origin.
CREATE TABLE IF NOT EXISTS scoring_presets (
  user_id    TEXT    NOT NULL,
  preset     TEXT    NOT NULL,  -- preset name, used as its own key
  scoring    TEXT    NOT NULL,  -- JSON: the SCORING weights for this preset
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, preset)
);

-- Per-preset computed PPG/points, separate from player_projections.calc_ppg
-- (which always holds whatever scoring was active at last save — unchanged,
-- for backward compatibility). Populated by the projections app's "Recompute"
-- action, which re-runs its existing calc engine over already-saved inputs
-- under a chosen preset's weights — no re-entry of inputs required.
CREATE TABLE IF NOT EXISTS player_projection_scores (
  user_id     TEXT    NOT NULL,
  player_name TEXT    NOT NULL,
  season      INTEGER NOT NULL,
  preset      TEXT    NOT NULL,
  calc_ppg    REAL,
  calc_pts    REAL,
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (user_id, player_name, season, preset)
);

CREATE INDEX IF NOT EXISTS idx_player_proj_scores_lookup ON player_projection_scores(user_id, season, preset);

-- ── Elite FFL — Draft History + Keeper Options (ffhistorian.com/eliteffl) ──────
-- Global (not per-user) — single league, edited only by the Site Lead. All years
-- live in one table (not one table per season) so "previous year PPG" and
-- "player's original draft price" lookups are plain queries, not a growing set
-- of per-season UNIONs, and adding a new season needs no schema change.

CREATE TABLE IF NOT EXISTS eliteffl_draft_picks (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  season      INTEGER NOT NULL,
  owner       TEXT    NOT NULL,   -- canonical nickname (same identity as NICKNAME_MAP in eliteffl/index.html)
  player_name TEXT    NOT NULL,
  position    TEXT    NOT NULL,   -- QB | RB | WR | TE | DST | K | DL | LB | DB
  price       INTEGER NOT NULL,
  is_keeper   INTEGER NOT NULL DEFAULT 0,
  times_kept  INTEGER,            -- 1/2/3/... — only meaningful when is_keeper = 1
  ppg_prev    REAL,               -- player's PPG the year before this draft
  ppg_this    REAL,               -- player's PPG in this draft's season
  notes       TEXT,
  updated_at  INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_eliteffl_picks_season ON eliteffl_draft_picks(season);
CREATE INDEX IF NOT EXISTS idx_eliteffl_picks_owner  ON eliteffl_draft_picks(owner);
CREATE INDEX IF NOT EXISTS idx_eliteffl_picks_player ON eliteffl_draft_picks(player_name);
CREATE INDEX IF NOT EXISTS idx_eliteffl_picks_pos    ON eliteffl_draft_picks(position);

-- Working chart for the *upcoming* draft's keeper decisions — manually curated
-- (rosters/trades aren't tracked live), pre-filled client-side from the most
-- recent eliteffl_draft_picks row for a matching player_name, then editable.
CREATE TABLE IF NOT EXISTS eliteffl_keeper_options (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  owner          TEXT    NOT NULL,
  player_name    TEXT    NOT NULL,
  position       TEXT    NOT NULL,
  times_kept     INTEGER NOT NULL DEFAULT 0,
  original_price INTEGER,
  keeper_cost    INTEGER,
  ppg            REAL,
  notes          TEXT,
  sort_order     INTEGER NOT NULL DEFAULT 0,
  updated_at     INTEGER NOT NULL
  -- espn_value INTEGER  -- added via one-time ALTER TABLE, see note at top of file
);

CREATE INDEX IF NOT EXISTS idx_eliteffl_keeper_owner ON eliteffl_keeper_options(owner);

-- data.ffhistorian.com — Site Lead stats explorer (src/data.js). One row per
-- player-season per source; not user-keyed (single admin), so it is NOT in
-- deleteUserAccount(). `data` is a JSON object of metric → number|string,
-- empty cells omitted (absent = no data, never 0). Imports MERGE via json_patch.
-- player_key = normalized name + '|' + position (PlayerProfiler exports carry no id).
CREATE TABLE IF NOT EXISTS data_player_seasons (
  source      TEXT    NOT NULL,   -- 'pp' (PlayerProfiler) | 'nflverse'
  season      INTEGER NOT NULL,
  player_key  TEXT    NOT NULL,
  name        TEXT    NOT NULL,
  position    TEXT,
  data        TEXT    NOT NULL,
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (source, season, player_key)
);

CREATE INDEX IF NOT EXISTS idx_data_ps_season ON data_player_seasons(season);

-- ── Federated sign-in (src/oauth.js) ──
-- One row per linked provider account. An account created by Google sign-in has
-- users.password_hash = '!' (never verifies) until the user sets one.
CREATE TABLE IF NOT EXISTS user_identities (
  provider   TEXT    NOT NULL,           -- 'google'
  subject    TEXT    NOT NULL,           -- the provider's stable user id (OIDC sub)
  user_id    TEXT    NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email      TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (provider, subject)
);
CREATE INDEX IF NOT EXISTS idx_user_identities_user ON user_identities(user_id);

-- ── Player-id crosswalk (src/player-ids.js) ───────────────────────────────────
-- Another platform's player id → Sleeper's. Rebuilt daily from MFL's player
-- database (which also carries ESPN/CBS/Fleaflicker/Sportradar ids). Not
-- user-keyed, so not in deleteUserAccount(). Requests read the KV snapshot
-- (pidx:v1); this table is the queryable record.
CREATE TABLE IF NOT EXISTS player_ids (
  platform       TEXT    NOT NULL,          -- 'mfl'
  ext_id         TEXT    NOT NULL,          -- that platform's id, as a string ("0531")
  sleeper_id     TEXT    NOT NULL,
  espn_id        TEXT,
  fleaflicker_id TEXT,
  cbs_id         TEXT,
  sportradar_id  TEXT,
  name           TEXT,
  position       TEXT,
  team           TEXT,
  how            TEXT,                      -- override | def | espn | sportradar | rotowire | stats | name
  updated_at     INTEGER,
  PRIMARY KEY (platform, ext_id)
);
CREATE INDEX IF NOT EXISTS idx_player_ids_sleeper ON player_ids (sleeper_id);

-- Hand fixes. Always win over the automatic match and survive every rebuild.
-- sleeper_id NULL = "this player has no Sleeper match; stop reporting him".
CREATE TABLE IF NOT EXISTS player_id_overrides (
  platform   TEXT NOT NULL,
  ext_id     TEXT NOT NULL,
  sleeper_id TEXT,
  note       TEXT,
  updated_at INTEGER,
  PRIMARY KEY (platform, ext_id)
);

-- ── MyFantasyLeague connection (src/mfl.js) ───────────────────────────────────
-- cookie is MFL's MFL_USER_ID login cookie, sealed with TOKEN_ENCRYPTION_KEY
-- (enc:v1:…). The MFL password is never stored. leagues = the last discovery:
-- [{id, year, name, franchise_id, franchise_name, host}].
CREATE TABLE IF NOT EXISTS mfl_settings (
  user_id    TEXT    PRIMARY KEY,
  username   TEXT,
  cookie     TEXT,
  leagues    TEXT    NOT NULL DEFAULT '[]',
  hidden     TEXT    NOT NULL DEFAULT '[]',  -- league ids the user switched off
  updated_at INTEGER
);

-- ── Yahoo Fantasy connection (src/yahoo.js) ───────────────────────────────────
-- refresh = Yahoo's OAuth refresh token, sealed with TOKEN_ENCRYPTION_KEY
-- (enc:v1:…); access tokens live in KV only. leagues = the last discovery:
-- [{id, season, game_id, league_key, name, url, num_teams, team_id, team_name}].
CREATE TABLE IF NOT EXISTS yahoo_settings (
  user_id    TEXT    PRIMARY KEY,
  guid       TEXT,
  refresh    TEXT,
  leagues    TEXT    NOT NULL DEFAULT '[]',
  hidden     TEXT    NOT NULL DEFAULT '[]',
  updated_at INTEGER
);

-- Playoff Pools (playoff.ffhistorian.com). The pools themselves live in Durable
-- Objects; this is the index for My Pools and the Site Lead list.
-- owner_user_id NULL = created signed out.
CREATE TABLE IF NOT EXISTS playoff_pools (
  room_id       TEXT PRIMARY KEY,
  owner_user_id TEXT,
  name          TEXT,
  season        TEXT,
  num_teams     INTEGER,
  created_at    INTEGER NOT NULL,
  deleted_at    INTEGER
);
CREATE INDEX IF NOT EXISTS idx_playoff_pools_owner ON playoff_pools(owner_user_id);

-- Signed-in users who claimed a team (one team per user per pool)
CREATE TABLE IF NOT EXISTS playoff_pool_members (
  room_id    TEXT NOT NULL,
  user_id    TEXT NOT NULL,
  slot_index INTEGER,
  joined_at  INTEGER,
  PRIMARY KEY (room_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_playoff_members_user ON playoff_pool_members(user_id);

-- ── Going Once, Going Twice (going-once/) ─────────────────────────────────────
-- The auction index. The auctions themselves are Durable Objects in the going-once
-- Worker; these only answer "which auctions are mine?". Also in going-once/schema.sql.
CREATE TABLE IF NOT EXISTS auctions (
  id               TEXT PRIMARY KEY,
  name             TEXT NOT NULL,
  owner_user_id    TEXT,
  sleeper_league_id TEXT,
  season           TEXT,
  status           TEXT NOT NULL,          -- setup | live | done
  created_at       INTEGER NOT NULL,
  ended_at         INTEGER,
  deleted_at       INTEGER
);
CREATE INDEX IF NOT EXISTS idx_auctions_owner ON auctions(owner_user_id);

-- Accounts on a team. The auction's own copy decides who can bid; this is the index.
CREATE TABLE IF NOT EXISTS auction_members (
  auction_id TEXT NOT NULL,
  user_id    TEXT NOT NULL,
  team_id    INTEGER NOT NULL,
  joined_at  INTEGER NOT NULL,
  PRIMARY KEY (auction_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_auction_members_user ON auction_members(user_id);

-- Addresses the commissioner gave a team; the account with that address joins it
-- the first time it opens the auction. Nothing is ever mailed from here.
CREATE TABLE IF NOT EXISTS auction_invites (
  auction_id TEXT NOT NULL,
  email      TEXT NOT NULL,                -- lower case
  team_id    INTEGER NOT NULL,
  PRIMARY KEY (auction_id, email)
);
CREATE INDEX IF NOT EXISTS idx_auction_invites_email ON auction_invites(email);
