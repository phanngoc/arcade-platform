// Danh mục game + Forge — bản D1 của packages/services/src/hub/index.ts.
// Forge trên Mac ghi index.html ra đĩa; ở đây HTML nằm trong bảng forge_bundles và worker
// phục vụ /g/<id>/ từ đó (xem serveForge).
import { TEMPLATES, normalize, render } from '../../../services/src/hub/template.ts'
import { type Ctx, type Env, badRequest, forbidden, notFound, conflict, parseJson } from '../util.ts'
import { PLAYABLE } from '../playable.gen.ts'

export const HUB_GAME_ID = 'hub'
const MAX_PER_PLAYER = 5
const COOLDOWN_MS = 15_000

type GameRow = { id: string; name: string; domains: string; created_from: string; manifest: string }

export async function listGames(c: Ctx) {
  const rows = await c.env.DB.prepare(`select g.id, g.name, g.domains, g.created_from, g.manifest, f.game_id as fb
      from games g left join forge_bundles f on f.game_id = g.id
      where g.id <> ? order by g.created_at asc, g.id asc`).bind(HUB_GAME_ID).all<GameRow & { fb: string | null }>()
  // Game chỉ vào danh mục khi bundle thật sự phục vụ được: có trong assets (giống bản Mac kiểm
  // index.html trên đĩa) hoặc là game Forge có HTML trong D1.
  const playable = new Set(PLAYABLE)
  return {
    games: rows.results.filter((r) => playable.has(r.id) || !!r.fb).map((r) => {
      const m = parseJson<{ game?: { tagline?: string }; runtime?: { mode?: string } }>(r.manifest, {})
      const domain = parseJson<string[]>(r.domains, [])[0]
      return {
        id: r.id, name: r.name, tagline: m.game?.tagline ?? null, mode: m.runtime?.mode ?? 'offline',
        createdFrom: r.created_from, playUrl: `/g/${r.id}/`, homeUrl: domain ? `https://${domain}/` : null,
      }
    }),
  }
}

export const templates = async () => ({ templates: TEMPLATES, limits: { maxPerPlayer: MAX_PER_PLAYER, cooldownMs: COOLDOWN_MS } })

const rand = (n: number): string => {
  const a = 'abcdefghijkmnpqrstuvwxyz23456789'
  const b = crypto.getRandomValues(new Uint8Array(n))
  let s = ''
  for (const x of b) s += a[x % a.length]
  return s
}
function slugify(title: string): string {
  const base = title.normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/đ/g, 'd').replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '').slice(0, 24)
  return `u-${base || 'game'}-${rand(5)}`
}

export async function createGame(c: Ctx) {
  if (c.actor.gameId !== HUB_GAME_ID) throw forbidden('FORGE_WRONG_AUDIENCE')
  const db = c.env.DB
  const last = await db.prepare(`select max(created_at) as t, count(*) as n from games where owner_id = ?`)
    .bind(c.actor.playerId).first<{ t: string | null; n: number }>()
  if (last?.t && Date.now() - Date.parse(last.t) < COOLDOWN_MS) throw conflict('FORGE_COOLDOWN', 'chờ vài giây rồi tạo tiếp')
  if ((last?.n ?? 0) >= MAX_PER_PLAYER) throw forbidden('FORGE_QUOTA', `tối đa ${MAX_PER_PLAYER} game mỗi người`)
  let params
  try { params = normalize(await c.body()) } catch (e) {
    throw badRequest((e as Error).message, 'tên game 2-32 ký tự, chỉ chữ/số/dấu câu cơ bản')
  }
  const gameId = slugify(params.title)
  const manifest = {
    game: { client_dir: '.', tagline: `${params.template === 'dodge' ? 'Né' : 'Hứng'} · tốc độ ${params.speed}/5` },
    runtime: { mode: 'offline' },
    capabilities: { save: false, leaderboard: ['alltime'] },
    forge: { template: params.template, hue: params.hue, speed: params.speed, density: params.density },
  }
  await db.batch([
    db.prepare('insert into forge_bundles (game_id, html) values (?, ?)').bind(gameId, render(gameId, params)),
    db.prepare(`insert into games (id, owner_id, name, manifest, created_from) values (?, ?, ?, ?, 'forge')`)
      .bind(gameId, c.actor.playerId, params.title, JSON.stringify(manifest)),
  ])
  // Bản Mac sinh nền rồi cho client hỏi /jobs/:id; ở đây sinh xong ngay nên job = gameId và đã 'ready'.
  c.status = 202
  return { jobId: gameId, gameId, status: 'building' }
}

export async function job(c: Ctx, jobId: string) {
  const g = await c.env.DB.prepare(`select id from games where id = ? and owner_id = ? and created_from = 'forge'`)
    .bind(jobId, c.actor.playerId).first<{ id: string }>()
  if (!g) throw notFound('JOB_NOT_FOUND')
  return { jobId, status: 'ready', gameId: g.id, playUrl: `/g/${g.id}/`, error: null }
}

export async function mine(c: Ctx) {
  const rows = await c.env.DB.prepare('select id, name from games where owner_id = ? order by created_at desc')
    .bind(c.actor.playerId).all<{ id: string; name: string }>()
  return { games: rows.results.map((r) => ({ id: r.id, name: r.name, playUrl: `/g/${r.id}/` })) }
}

/** /g/<id>/ của game Forge: HTML từ D1. Trả null nếu không phải game Forge. */
export async function serveForge(env: Env, gameId: string): Promise<Response | null> {
  if (!gameId.startsWith('u-')) return null
  const r = await env.DB.prepare('select html from forge_bundles where game_id = ?').bind(gameId).first<{ html: string }>()
  if (!r) return null
  return new Response(r.html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' } })
}
