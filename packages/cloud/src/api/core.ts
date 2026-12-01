// auth, save, leaderboard, telemetry, rooms — bản D1 của packages/services/src/{auth,save,leaderboard,telemetry,rooms}.
import {
  type Ctx, type Env, badRequest, notFound, unauthorized, forbidden, conflict,
  mintAccess, mintRefresh, verify, accessTtl, nowIso, parseJson, casFail, withRetry,
} from '../util.ts'
import { normalizeCode } from '@arcade/protocol'
import { assertStandardMatch, CASTLE_GAME_ID } from './castle.ts'

// ── auth ────────────────────────────────────────────────────────────────────
export async function authGuest(c: Ctx) {
  const { gameId } = (await c.body()) as { gameId?: string }
  if (!gameId) throw badRequest('GAME_ID_REQUIRED')
  const g = await c.env.DB.prepare('select 1 from games where id = ?').bind(gameId).first()
  if (!g) throw notFound('GAME_NOT_FOUND')
  const playerId = crypto.randomUUID()
  await c.env.DB.prepare('insert into players (id, is_guest) values (?, 1)').bind(playerId).run()
  return {
    playerId,
    isGuest: true,
    accessToken: await mintAccess(c.env, playerId, gameId, true),
    refreshToken: await mintRefresh(c.env, playerId, gameId, true),
    expiresIn: accessTtl(c.env),
  }
}

export async function authRefresh(c: Ctx) {
  const { refreshToken } = (await c.body()) as { refreshToken?: string }
  if (!refreshToken) throw badRequest('REFRESH_TOKEN_REQUIRED')
  let cl
  try { cl = await verify(c.env, refreshToken, 'refresh') } catch { throw unauthorized('REFRESH_INVALID') }
  const row = await c.env.DB.prepare('select is_guest from players where id = ?').bind(cl.sub).first<{ is_guest: number }>()
  if (!row) throw unauthorized('PLAYER_GONE')
  return { playerId: cl.sub, accessToken: await mintAccess(c.env, cl.sub, cl.gid, !!row.is_guest), expiresIn: accessTtl(c.env) }
}

export async function authLink(c: Ctx) {
  const { email } = (await c.body()) as { email?: string }
  if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw badRequest('EMAIL_INVALID')
  let r
  try {
    r = await c.env.DB.prepare('update players set is_guest = 0, linked_email = ? where id = ?').bind(email, c.actor.playerId).run()
  } catch (e) {
    if (/UNIQUE/i.test(String(e))) throw conflict('EMAIL_TAKEN')
    throw e
  }
  if (!r.meta.changes) throw notFound('PLAYER_NOT_FOUND')
  return { playerId: c.actor.playerId, isGuest: false, accessToken: await mintAccess(c.env, c.actor.playerId, c.actor.gameId, false) }
}

// ── save (optimistic locking theo version, giống bản Postgres) ──────────────
const SAVE_MAX = 64 * 1024

export async function saveGet(c: Ctx) {
  const { playerId, gameId } = c.actor
  const row = await c.env.DB.prepare('select data, version from saves where game_id = ? and player_id = ?')
    .bind(gameId, playerId).first<{ data: string; version: number }>()
  const out = row ? { data: parseJson(row.data, null), version: row.version } : { data: null, version: 0 }
  c.headers.set('etag', String(out.version))
  return out
}

export async function savePut(c: Ctx) {
  const { playerId, gameId } = c.actor
  const body = (await c.body()) as { data?: unknown }
  if (!body || body.data === undefined) throw badRequest('DATA_REQUIRED')
  const encoded = JSON.stringify(body.data)
  if (new TextEncoder().encode(encoded).length > SAVE_MAX) throw badRequest('SAVE_TOO_LARGE', `> ${SAVE_MAX} bytes`)
  const ifMatch = c.req.headers.get('if-match')
  const expected = ifMatch === null ? null : Number(ifMatch.replace(/"/g, ''))
  if (expected !== null && !Number.isInteger(expected)) throw badRequest('IF_MATCH_INVALID')

  const db = c.env.DB
  const version = await withRetry(async () => {
    const cur = await db.prepare('select version from saves where game_id = ? and player_id = ?')
      .bind(gameId, playerId).first<{ version: number }>()
    const currentVersion = cur?.version ?? 0
    if (expected !== null && expected !== currentVersion) {
      throw conflict('VERSION_MISMATCH', `bản trên máy chủ là ${currentVersion}, client gửi ${expected}`)
    }
    const next = currentVersion + 1
    await db.batch([
      casFail(db, `coalesce((select version from saves where game_id = ? and player_id = ?), 0) <> ?`, gameId, playerId, currentVersion),
      db.prepare(`insert into saves (game_id, player_id, data, version, updated_at) values (?, ?, ?, ?, ?)
                  on conflict (game_id, player_id) do update set data = excluded.data, version = excluded.version, updated_at = excluded.updated_at`)
        .bind(gameId, playerId, encoded, next, nowIso()),
    ])
    return next
  })
  c.headers.set('etag', String(version))
  return { version }
}

// ── leaderboard: D1 trực tiếp (giữ điểm cao nhất, hạng = số người điểm cao hơn + 1) ──
type Manifest = { runtime?: { mode?: string }; capabilities?: { leaderboard?: string[] } }

export async function manifestOf(env: Env, gameId: string): Promise<Manifest> {
  const r = await env.DB.prepare('select manifest from games where id = ?').bind(gameId).first<{ manifest: string }>()
  return parseJson<Manifest>(r?.manifest, {})
}

export async function submitScore(env: Env, gameId: string, board: string, playerId: string, score: number,
  o: { name?: string; verified: boolean }) {
  await env.DB.prepare(`insert into leaderboard_entries (game_id, board, player_id, score, verified, meta) values (?, ?, ?, ?, ?, ?)
      on conflict (game_id, board, player_id) do update set
        meta = excluded.meta, verified = excluded.verified,
        score = max(leaderboard_entries.score, excluded.score)`)
    .bind(gameId, board, playerId, score, o.verified ? 1 : 0, JSON.stringify({ name: o.name ?? null })).run()
  const best = await env.DB.prepare('select score from leaderboard_entries where game_id = ? and board = ? and player_id = ?')
    .bind(gameId, board, playerId).first<{ score: number }>()
  const rank = await env.DB.prepare('select count(*) as n from leaderboard_entries where game_id = ? and board = ? and score > ?')
    .bind(gameId, board, best!.score).first<{ n: number }>()
  return { score: best!.score, rank: (rank?.n ?? 0) + 1 }
}

type LbRow = { player_id: string; score: number; verified: number; meta: string | null }
const entry = (r: LbRow, rank: number) => ({
  playerId: r.player_id, score: r.score, name: parseJson<{ name?: string | null }>(r.meta, {}).name ?? null,
  verified: !!r.verified, rank,
})
// Hoà điểm: người lên bảng trước đứng trên (ổn định giữa các lần đọc).
const ORDER = 'order by score desc, created_at asc, player_id asc'

export async function lbGet(c: Ctx, board: string) {
  const { gameId, playerId } = c.actor
  const q = c.url.searchParams
  const n = Math.min(Number(q.get('n') ?? 20) || 20, 100)
  const db = c.env.DB
  const around = q.get('around')
  if (around) {
    const target = around === 'me' ? playerId : around
    const k = Math.min(n, 25)
    const me = await db.prepare('select score, created_at from leaderboard_entries where game_id = ? and board = ? and player_id = ?')
      .bind(gameId, board, target).first<{ score: number; created_at: string }>()
    if (!me) return { entries: [] }
    const above = await db.prepare(`select count(*) as n from leaderboard_entries where game_id = ? and board = ?
        and (score > ? or (score = ? and (created_at < ? or (created_at = ? and player_id < ?))))`)
      .bind(gameId, board, me.score, me.score, me.created_at, me.created_at, target).first<{ n: number }>()
    const rank0 = above?.n ?? 0
    const start = Math.max(0, rank0 - k)
    const rows = await db.prepare(`select player_id, score, verified, meta from leaderboard_entries
        where game_id = ? and board = ? ${ORDER} limit ? offset ?`).bind(gameId, board, rank0 - start + k + 1, start).all<LbRow>()
    return { entries: rows.results.map((r, i) => entry(r, start + i + 1)) }
  }
  const rows = await db.prepare(`select player_id, score, verified, meta from leaderboard_entries
      where game_id = ? and board = ? ${ORDER} limit ?`).bind(gameId, board, n).all<LbRow>()
  return { entries: rows.results.map((r, i) => entry(r, i + 1)) }
}

export async function lbPost(c: Ctx, board: string) {
  const { gameId, playerId } = c.actor
  const body = (await c.body()) as { score?: number; name?: string; matchId?: unknown }
  if (typeof body.score !== 'number' || !Number.isFinite(body.score)) throw badRequest('SCORE_REQUIRED')
  const m = await manifestOf(c.env, gameId)
  if (!(m.capabilities?.leaderboard ?? []).includes(board)) throw badRequest('BOARD_NOT_DECLARED', `arcade.toml chưa khai báo bảng "${board}"`)
  if (gameId === CASTLE_GAME_ID && board === 'standard') await assertStandardMatch(c.env, playerId, body.matchId)
  if (m.runtime?.mode === 'authoritative') throw forbidden('CLIENT_SUBMIT_FORBIDDEN', 'mode authoritative: chỉ room server được nộp điểm')
  const r = await submitScore(c.env, gameId, board, playerId, Math.trunc(body.score), {
    name: typeof body.name === 'string' ? body.name.slice(0, 24) : undefined, verified: false,
  })
  return { ...r, verified: false }
}

// ── telemetry: ghi sau khi đã trả lời (waitUntil), lỗi thì bỏ lô ─────────────
export async function events(c: Ctx) {
  const { gameId, playerId } = c.actor
  const body = (await c.body()) as { events?: { name?: unknown; props?: unknown }[] }
  const list = (Array.isArray(body.events) ? body.events : []).slice(0, 50).filter((e) => typeof e?.name === 'string')
  if (list.length) {
    const db = c.env.DB
    const stmt = db.prepare('insert into events (game_id, player_id, name, props) values (?, ?, ?, ?)')
    c.waitUntil(db.batch(list.map((e) => stmt.bind(gameId, playerId, (e.name as string).slice(0, 64),
      e.props === undefined ? null : JSON.stringify(e.props)))).catch(() => {}))
  }
  return { accepted: true }
}

// ── rooms: một Durable Object cho mỗi game giữ mọi phòng của game đó ─────────
const wsBase = (url: URL) => `${url.protocol === 'https:' ? 'wss' : 'ws'}://${url.host}/ws`

export async function roomsPick(c: Ctx) {
  if (!c.env.ROOMS) throw notFound('ROOMS_DISABLED')
  return { wsUrl: `${wsBase(c.url)}?g=${encodeURIComponent(c.actor.gameId)}` }
}

export async function roomsJoin(c: Ctx) {
  if (!c.env.ROOMS) throw notFound('ROOMS_DISABLED')
  const { code: raw } = (await c.body()) as { code?: string }
  if (!raw) throw badRequest('CODE_REQUIRED')
  const code = normalizeCode(String(raw))
  if (!code) throw badRequest('CODE_INVALID', 'mã phòng gồm 4 ký tự, không có O/0/I/1/L')
  const stub = c.env.ROOMS.get(c.env.ROOMS.idFromName(c.actor.gameId))
  const r = await stub.fetch(`https://node/room?code=${code}`)
  if (r.status !== 200) throw notFound('ROOM_NOT_FOUND')
  const { mode } = (await r.json()) as { mode: string }
  return { code, mode, wsUrl: `${wsBase(c.url)}?g=${encodeURIComponent(c.actor.gameId)}` }
}
