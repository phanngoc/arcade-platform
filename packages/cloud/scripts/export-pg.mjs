#!/usr/bin/env node
// Xuất dữ liệu Postgres của nền tảng (Mac) sang D1.
//   node packages/cloud/scripts/export-pg.mjs            -> games.json (cho build) + .data/data.sql
// Rồi: npx wrangler d1 execute arcade --remote --file packages/cloud/.data/data.sql
// Chạy lại được nhiều lần: mọi câu đều `insert or replace`.
import { execFileSync } from 'node:child_process'
import { writeFileSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..', '..', '..')
const env = Object.fromEntries(readFileSync(join(root, '.env'), 'utf8').split('\n')
  .filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]))
const DB = process.env.DATABASE_URL ?? env.DATABASE_URL

/** Trả về các dòng của một truy vấn dưới dạng mảng object (Postgres tự dựng JSON). */
function rows(sql) {
  const out = execFileSync('psql', [DB, '-At', '-c', `select coalesce(json_agg(t), '[]') from (${sql}) t`], { maxBuffer: 1 << 28 })
  return JSON.parse(out.toString())
}

const iso = (v) => (v == null ? null : new Date(v).toISOString())
const lit = (v) => {
  if (v === null || v === undefined) return 'NULL'
  if (typeof v === 'boolean') return v ? '1' : '0'
  if (typeof v === 'number') return String(v)
  if (typeof v === 'object') return lit(JSON.stringify(v))
  return `'${String(v).replace(/'/g, "''")}'`
}
const stmts = []
function put(table, cols, list) {
  for (const r of list) stmts.push(`insert or replace into ${table} (${cols.join(', ')}) values (${cols.map((c) => lit(r[c])).join(', ')});`)
}

const games = rows('select id, owner_id, name, manifest, created_from, domains, created_at from games order by created_at')
games.forEach((g) => { g.created_at = iso(g.created_at); g.domains = g.domains ?? [] })
put('games', ['id', 'owner_id', 'name', 'manifest', 'created_from', 'domains', 'created_at'], games)
writeFileSync(join(here, '..', 'games.json'), JSON.stringify(games.map(({ id, name, manifest, domains, created_from }) =>
  ({ id, name, manifest, domains, created_from })), null, 2) + '\n')

const players = rows('select id, is_guest, linked_email, created_at from players')
players.forEach((p) => { p.created_at = iso(p.created_at) })
put('players', ['id', 'is_guest', 'linked_email', 'created_at'], players)

const saves = rows('select game_id, player_id, data, version, updated_at from saves')
saves.forEach((s) => { s.updated_at = iso(s.updated_at) })
put('saves', ['game_id', 'player_id', 'data', 'version', 'updated_at'], saves)

const lb = rows('select game_id, board, player_id, score, verified, meta, created_at from leaderboard_entries')
lb.forEach((e) => { e.created_at = iso(e.created_at); e.score = Number(e.score) })
put('leaderboard_entries', ['game_id', 'board', 'player_id', 'score', 'verified', 'meta', 'created_at'], lb)

const prof = rows(`select player_id, gold, cards, units, level, xp, best_stage, pass_until,
  to_char(pass_claimed_day,'YYYY-MM-DD') as pass_claimed_day, to_char(quest_day,'YYYY-MM-DD') as quest_day, quests, updated_at
  from castle_profiles`)
prof.forEach((p) => { p.pass_until = iso(p.pass_until); p.updated_at = iso(p.updated_at); p.gold = Number(p.gold); p.rev = 0 })
put('castle_profiles', ['player_id', 'gold', 'cards', 'units', 'level', 'xp', 'best_stage', 'pass_until', 'pass_claimed_day',
  'quest_day', 'quests', 'rev', 'updated_at'], prof)

const matches = rows(`select match_id, player_id, mode, stage, won, duration_ms, rewarded, reward, to_char(day,'YYYY-MM-DD') as day, created_at
  from castle_matches`)
matches.forEach((m) => { m.created_at = iso(m.created_at) })
put('castle_matches', ['match_id', 'player_id', 'mode', 'stage', 'won', 'duration_ms', 'rewarded', 'reward', 'day', 'created_at'], matches)

const orders = rows('select id, player_id, game_id, sku, amount, code, params, status, sandbox, created_at, expires_at, paid_at from orders')
orders.forEach((o) => { for (const k of ['created_at', 'expires_at', 'paid_at']) o[k] = iso(o[k]) })
put('orders', ['id', 'player_id', 'game_id', 'sku', 'amount', 'code', 'params', 'status', 'sandbox', 'created_at', 'expires_at', 'paid_at'], orders)

const pev = rows('select provider_txn, order_id, amount, outcome, payload, created_at from payment_events')
pev.forEach((p) => { p.created_at = iso(p.created_at); p.amount = Number(p.amount) })
put('payment_events', ['provider_txn', 'order_id', 'amount', 'outcome', 'payload', 'created_at'], pev)

const ents = rows('select id, player_id, sku, source, created_at, expires_at from entitlements')
ents.forEach((e) => { e.created_at = iso(e.created_at); e.expires_at = iso(e.expires_at); e.id = Number(e.id) })
put('entitlements', ['id', 'player_id', 'sku', 'source', 'created_at', 'expires_at'], ents)

// Game Forge: HTML nằm trên đĩa của Mac -> chép vào D1.
for (const g of games.filter((x) => x.created_from === 'forge')) {
  try {
    const html = readFileSync(join(root, g.id, 'index.html'), 'utf8')
    stmts.push(`insert or replace into forge_bundles (game_id, html, created_at) values (${lit(g.id)}, ${lit(html)}, ${lit(g.created_at)});`)
  } catch { /* bundle không còn trên đĩa: bỏ qua */ }
}

// events (telemetry) không chuyển: chỉ là log phân tích, giữ lại trên Mac.
mkdirSync(join(here, '..', '.data'), { recursive: true })
writeFileSync(join(here, '..', '.data', 'data.sql'), stmts.join('\n') + '\n')
console.log(`games ${games.length}, players ${players.length}, saves ${saves.length}, leaderboard ${lb.length}, ` +
  `castle_profiles ${prof.length}, castle_matches ${matches.length}, orders ${orders.length}, payment_events ${pev.length}, ` +
  `entitlements ${ents.length} -> .data/data.sql (${stmts.length} câu)`)
