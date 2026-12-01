-- Schema D1 (SQLite) cho bản Cloudflare. Dịch 1-1 từ migrations/001..015 của Postgres.
--   uuid        -> text (crypto.randomUUID())
--   jsonb       -> text (JSON)
--   timestamptz -> text ISO-8601 UTC ('2026-12-01T09:31:00.000Z')
--   date        -> text 'YYYY-MM-DD' (ngày theo giờ VN, tính trong JS)
--   boolean     -> integer 0/1
-- Không có RLS: mọi truy vấn trong worker đã lọc theo playerId/gameId lấy từ token.

create table if not exists players (
  id           text primary key,
  is_guest     integer not null default 1,
  linked_email text unique,
  created_at   text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

create table if not exists games (
  id           text primary key,
  owner_id     text,
  name         text not null,
  manifest     text not null default '{}',
  created_from text not null default 'human',
  domains      text not null default '[]',
  created_at   text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
create index if not exists games_owner on games (owner_id);

create table if not exists saves (
  game_id    text not null,
  player_id  text not null,
  data       text not null,
  version    integer not null default 1,
  updated_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  primary key (game_id, player_id)
);

create table if not exists leaderboard_entries (
  game_id    text not null,
  board      text not null,
  player_id  text not null,
  score      integer not null,
  verified   integer not null default 0,
  meta       text,
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  primary key (game_id, board, player_id)
);
create index if not exists lb_top on leaderboard_entries (game_id, board, score desc);

create table if not exists events (
  game_id   text not null,
  player_id text,
  name      text not null,
  props     text,
  ts        text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
create index if not exists events_ts on events (ts);

create table if not exists castle_profiles (
  player_id        text primary key,
  gold             integer not null default 0 check (gold >= 0),
  cards            text not null default '{}',
  units            text not null default '{}',
  level            integer not null default 1 check (level between 1 and 30),
  xp               integer not null default 0 check (xp >= 0),
  best_stage       integer not null default 0,
  pass_until       text,
  pass_claimed_day text,
  quest_day        text,
  quests           text not null default '{}',
  rev              integer not null default 0,
  updated_at       text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

create table if not exists castle_matches (
  match_id    text primary key,
  player_id   text not null,
  mode        text not null check (mode in ('campaign', 'standard')),
  stage       integer not null default 0,
  won         integer not null,
  duration_ms integer not null,
  rewarded    integer not null,
  reward      text not null default '{}',
  day         text not null,
  created_at  text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
create index if not exists castle_matches_player_day on castle_matches (player_id, day);

create table if not exists orders (
  id         text primary key,
  player_id  text not null,
  game_id    text not null,
  sku        text not null,
  amount     integer not null check (amount > 0),
  code       text not null unique,
  params     text not null default '{}',
  status     text not null default 'pending' check (status in ('pending', 'paid', 'expired')),
  sandbox    integer not null default 1,
  created_at text not null,
  expires_at text not null,
  paid_at    text
);
create index if not exists orders_player_sku on orders (player_id, sku, created_at);

create table if not exists payment_events (
  provider_txn text primary key,
  order_id     text,
  amount       integer not null,
  outcome      text not null,
  payload      text not null,
  created_at   text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

create table if not exists entitlements (
  id         integer primary key autoincrement,
  player_id  text not null,
  sku        text not null,
  source     text not null,
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  expires_at text,
  unique (player_id, sku, source)
);
create index if not exists entitlements_player on entitlements (player_id);

-- Bundle của game do Forge tạo (thay cho việc ghi file index.html lên đĩa).
create table if not exists forge_bundles (
  game_id    text primary key,
  html       text not null,
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- Compare-and-swap trong db.batch(): `insert into _cas select 0 where <điều kiện sai>` chạm trigger
-- -> RAISE(ABORT,'CAS_CONFLICT') -> D1 rollback cả batch. Bảng luôn rỗng.
create table if not exists _cas (ok integer);
create trigger if not exists _cas_guard before insert on _cas begin select raise(abort, 'CAS_CONFLICT'); end;
