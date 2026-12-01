// Worker của nền tảng arcade trên Cloudflare. MỘT mã nguồn, triển khai thành nhiều Worker —
// mỗi domain một Worker có static assets riêng (castle/rumba/queens/drop/play). File tĩnh do
// Cloudflare phục vụ thẳng (không tính request Worker); Worker chỉ chạy cho /v1/*, /ws, /health
// và /g/u-* (game Forge nằm trong D1). Dữ liệu chung một D1 `arcade`; phòng realtime ở GameNode.
import {
  type Env, type Ctx, type Actor, HttpError, unauthorized, notFound, verify,
} from './util.ts'
import * as core from './api/core.ts'
import * as castle from './api/castle.ts'
import * as shop from './api/shop.ts'
import * as hub from './api/hub.ts'

export { GameNode } from './node.ts'

type Handler = (c: Ctx, ...params: string[]) => Promise<unknown>
type Route = { method: string; re: RegExp; h: Handler; pub?: boolean }

const R = (method: string, path: string, h: Handler, pub = false): Route =>
  ({ method, re: new RegExp('^' + path.replace(/:\w+/g, '([^/]+)') + '$'), h, pub })

const ROUTES: Route[] = [
  R('POST', '/v1/auth/guest', core.authGuest, true),
  R('POST', '/v1/auth/refresh', core.authRefresh, true),
  R('POST', '/v1/auth/link', core.authLink),
  R('GET', '/v1/save', core.saveGet),
  R('PUT', '/v1/save', core.savePut),
  R('GET', '/v1/leaderboard/:board', core.lbGet),
  R('POST', '/v1/leaderboard/:board', core.lbPost),
  R('POST', '/v1/events', core.events),
  R('POST', '/v1/rooms/pick', core.roomsPick),
  R('POST', '/v1/rooms/join', core.roomsJoin),
  R('GET', '/v1/castle/profile', castle.profile),
  R('GET', '/v1/castle/loadout', castle.getLoadout),
  R('POST', '/v1/castle/match', castle.match),
  R('POST', '/v1/castle/upgrade', castle.upgrade),
  R('POST', '/v1/castle/pass/claim', castle.passClaim),
  R('GET', '/v1/shop', shop.shop),
  R('POST', '/v1/orders', shop.createOrder),
  R('GET', '/v1/orders/:id', shop.getOrder),
  R('GET', '/v1/entitlements', shop.entitlements),
  R('POST', '/v1/pay/webhook', shop.webhook, true),
  R('POST', '/v1/pay/sandbox/confirm', shop.sandboxConfirm),
  R('GET', '/v1/games', hub.listGames, true),
  R('GET', '/v1/forge/templates', hub.templates, true),
  R('POST', '/v1/forge/games', hub.createGame),
  R('GET', '/v1/forge/jobs/:jobId', hub.job),
  R('GET', '/v1/forge/mine', hub.mine),
]

function cors(req: Request, h: Headers) {
  h.set('access-control-allow-origin', req.headers.get('origin') ?? '*')
  h.set('access-control-allow-headers', 'content-type,authorization,if-match')
  h.set('access-control-expose-headers', 'etag')
  h.set('access-control-allow-methods', 'GET,POST,PUT,OPTIONS')
}

function json(req: Request, status: number, body: unknown, extra?: Headers): Response {
  const h = new Headers(extra)
  h.set('content-type', 'application/json; charset=utf-8')
  cors(req, h)
  return new Response(status === 204 ? null : JSON.stringify(body), { status, headers: h })
}

async function api(req: Request, env: Env, ctx: ExecutionContext, url: URL): Promise<Response> {
  if (req.method === 'OPTIONS') return json(req, 204, null)
  let route: Route | undefined, params: string[] = []
  let pathMatched = false
  for (const r of ROUTES) {
    const m = r.re.exec(url.pathname)
    if (!m) continue
    pathMatched = true
    if (r.method !== req.method) continue
    route = r; params = m.slice(1).map(decodeURIComponent); break
  }
  if (!route) return json(req, 404, { error: 'NOT_FOUND' }, undefined)
  void pathMatched

  let bodyCache: Record<string, unknown> | null = null
  const c: Ctx = {
    env, req, url, headers: new Headers(), status: 200,
    actor: undefined as unknown as Actor,
    waitUntil: (p) => ctx.waitUntil(p),
    body: async () => {
      if (bodyCache) return bodyCache
      const text = await req.text()
      if (text.length > 256 * 1024) throw new HttpError(413, 'BODY_TOO_LARGE')
      try { bodyCache = text ? (JSON.parse(text) as Record<string, unknown>) : {} } catch { throw new HttpError(400, 'BAD_REQUEST', 'JSON không hợp lệ') }
      if (!bodyCache || typeof bodyCache !== 'object') bodyCache = {}
      return bodyCache
    },
  }
  try {
    if (!route.pub) {
      const h = req.headers.get('authorization')
      if (!h?.startsWith('Bearer ')) throw unauthorized('TOKEN_MISSING')
      try {
        const cl = await verify(env, h.slice(7), 'access')
        c.actor = { playerId: cl.sub, gameId: cl.gid, isGuest: cl.gst }
      } catch { throw unauthorized('TOKEN_INVALID') }
    }
    const out = await route.h(c, ...params)
    return json(req, c.status, out, c.headers)
  } catch (e) {
    if (e instanceof HttpError) return json(req, e.status, { error: e.code, message: e.message })
    console.log('lỗi chưa xử lý', url.pathname, (e as Error)?.stack ?? String(e))
    return json(req, 500, { error: 'INTERNAL' })
  }
}

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url)
    const p = url.pathname
    if (p.startsWith('/v1/')) return api(req, env, ctx, url)
    if (p === '/health') return Response.json({ ok: true, runtime: 'cloudflare' })
    if (p === '/ws') {
      if (!env.ROOMS) return new Response('rooms disabled', { status: 404 })
      // Định tuyến theo game: ?g= (SDK nhận từ /v1/rooms/pick), mặc định game sở hữu domain.
      const gameId = url.searchParams.get('g') || env.HOME_GAME || ''
      if (!/^[a-z0-9-]{1,64}$/.test(gameId)) return new Response('bad game', { status: 400 })
      const stub = env.ROOMS.get(env.ROOMS.idFromName(gameId))
      const h = new Headers(req.headers)
      h.set('x-arcade-origin', url.origin)
      h.set('x-arcade-home', env.HOME_GAME ?? '')
      return stub.fetch(new Request(req.url, { headers: h, method: req.method }))
    }
    const forge = /^\/g\/(u-[a-z0-9-]+)\/?(index\.html)?$/.exec(p)
    if (forge) {
      if (!p.endsWith('/') && !forge[2]) return Response.redirect(`${url.origin}/g/${forge[1]}/`, 302)
      const r = await hub.serveForge(env, forge[1]!)
      if (r) return r
    }
    // Mọi thứ khác: static assets (Cloudflare cũng tự phục vụ trước khi tới đây).
    const res = await env.ASSETS.fetch(req)
    if (res.status === 404) return json(req, 404, { error: 'NOT_FOUND' })
    return res
  },
}
