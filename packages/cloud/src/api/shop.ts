// Shop + thanh toán SePay — bản D1 của packages/services/src/shop/index.ts.
import { CATALOG, LIMIT_MAX, findSku, SEASON, type Sku } from '../../../services/src/shop/catalog.ts'
import { isUnit, PASS_DAYS, type Unit } from '../../../services/src/castle/economy.ts'
import { loadProfile, grant, entitle, Tx } from './castle.ts'
import {
  type Ctx, type Env, HttpError, badRequest, conflict, forbidden, notFound, unauthorized,
  nowIso, vnDay, parseJson, casFail, isCasError,
} from '../util.ts'

const paymentsLive = (env: Env) => env.PAYMENTS_LIVE === 'true'
const SANDBOX_KEY = 'sandbox-sepay-key'
function sepayKey(env: Env): string {
  if (env.SEPAY_API_KEY) return env.SEPAY_API_KEY
  if (paymentsLive(env)) throw new HttpError(503, 'PAYMENTS_MISCONFIGURED', 'thiếu SEPAY_API_KEY')
  return SANDBOX_KEY
}

async function sha(s: string) { return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))) }
async function verifyApiKey(env: Env, header: string | null): Promise<boolean> {
  const m = header ? /^\s*apikey\s+(\S+)\s*$/i.exec(header) : null
  if (!m) return false
  const [a, b] = await Promise.all([sha(sepayKey(env)), sha(m[1]!)])
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a[i]! ^ b[i]!
  return diff === 0
}

const CODE_RE = /ARC[A-Z0-9]{8}/i
export function orderCodeOf(body: { code?: unknown; content?: unknown; description?: unknown }): string | null {
  const c = typeof body.code === 'string' ? body.code.trim() : ''
  if (/^ARC[A-Z0-9]{8}$/i.test(c)) return c.toUpperCase()
  const m = CODE_RE.exec(`${body.content ?? ''} ${body.description ?? ''}`)
  return m ? m[0].toUpperCase() : null
}

const CODE_ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
function newCode(): string {
  const b = crypto.getRandomValues(new Uint8Array(8))
  let s = 'ARC'
  for (const x of b) s += CODE_ALPHA[x % CODE_ALPHA.length]
  return s
}

/** Mốc đầu cửa sổ giới hạn (ISO UTC), tính theo giờ VN. */
function windowStart(limit: Sku['limit']): string | null {
  const day = vnDay()
  const startOfDay = Date.parse(day + 'T00:00:00+07:00')
  if (limit === 'day') return new Date(startOfDay).toISOString()
  if (limit === 'week') {
    const dow = (new Date(day + 'T00:00:00Z').getUTCDay() + 6) % 7   // thứ Hai = 0
    return new Date(startOfDay - dow * 864e5).toISOString()
  }
  return null
}

async function used(db: D1Database, playerId: string, s: Sku): Promise<number> {
  if (s.limit === 'none') return 0
  const now = nowIso()
  if (s.limit === 'once') {
    const e = await db.prepare('select count(*) as n from entitlements where player_id = ? and sku = ? and (expires_at is null or expires_at > ?)')
      .bind(playerId, s.sku, now).first<{ n: number }>()
    if ((e?.n ?? 0) > 0) return 1
  }
  let extra = ''
  const binds: unknown[] = [playerId, s.sku, now]
  const ws = windowStart(s.limit)
  if (ws) { extra = 'and created_at >= ?'; binds.push(ws) }
  if (s.limit === 'season') { extra = "and json_extract(params, '$.season') = ?"; binds.push(SEASON) }
  const r = await db.prepare(`select count(*) as n from orders where player_id = ? and sku = ?
      and (status = 'paid' or (status = 'pending' and expires_at > ?)) ${extra}`).bind(...binds).first<{ n: number }>()
  return r?.n ?? 0
}

function qr(env: Env, amount: number, code: string) {
  const bank = env.PAYMENT_BANK ?? 'MBBank'
  const account = env.PAYMENT_ACCOUNT ?? 'SANDBOX'
  const accountName = env.PAYMENT_ACCOUNT_NAME ?? 'ARCADE'
  const imageUrl = `https://qr.sepay.vn/img?acc=${encodeURIComponent(account)}&bank=${encodeURIComponent(bank)}` +
    `&amount=${amount}&des=${encodeURIComponent(code)}`
  return { provider: 'sepay', bank, account, accountName, amount, content: code, imageUrl }
}

export async function shop(c: Ctx) {
  const game = c.url.searchParams.get('game') ?? 'castle'
  const items = CATALOG.filter((s) => s.game === game)
  return Promise.all(items.map(async (s) => ({
    sku: s.sku, price: s.price, kind: s.kind, label: s.label, needsUnit: !!s.needsUnit,
    limitLeft: s.limit === 'none' ? null : Math.max(0, LIMIT_MAX[s.limit] - await used(c.env.DB, c.actor.playerId, s)),
  })))
}

export async function createOrder(c: Ctx) {
  const b = (await c.body()) as { sku?: unknown; unit?: unknown }
  const s = findSku(b.sku)
  if (!s) throw badRequest('SKU_UNKNOWN')
  if (s.needsUnit && !isUnit(b.unit)) throw badRequest('UNIT_REQUIRED')
  const { playerId, gameId } = c.actor
  const db = c.env.DB
  if (await used(db, playerId, s) >= LIMIT_MAX[s.limit]) throw conflict('LIMIT_REACHED')
  const code = newCode()
  const id = crypto.randomUUID()
  const params: Record<string, string> = { ...(s.needsUnit ? { unit: b.unit as string } : {}), ...(s.limit === 'season' ? { season: SEASON } : {}) }
  const sandbox = !paymentsLive(c.env)
  const now = Date.now()
  await db.prepare(`insert into orders (id, player_id, game_id, sku, amount, code, params, sandbox, created_at, expires_at)
      values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(id, playerId, gameId, s.sku, s.price, code, JSON.stringify(params),
    sandbox ? 1 : 0, new Date(now).toISOString(), new Date(now + 15 * 60_000).toISOString()).run()
  return { orderId: id, amount: s.price, code, qr: qr(c.env, s.price, code), sandbox }
}

export async function getOrder(c: Ctx, id: string) {
  if (!/^[0-9a-f-]{36}$/.test(id)) throw notFound('ORDER_NOT_FOUND')
  const o = await c.env.DB.prepare('select status, sku, expires_at from orders where id = ? and player_id = ?')
    .bind(id, c.actor.playerId).first<{ status: string; sku: string; expires_at: string }>()
  if (!o) throw notFound('ORDER_NOT_FOUND')
  const expired = o.status === 'pending' && o.expires_at <= nowIso()
  return { status: expired ? 'expired' : o.status, sku: o.sku }
}

export async function entitlements(c: Ctx) {
  const game = c.url.searchParams.get('game')
  const binds: unknown[] = [c.actor.playerId, nowIso()]
  if (game) binds.push(game + '.%')
  const rows = await c.env.DB.prepare(`select distinct sku from entitlements where player_id = ? and (expires_at is null or expires_at > ?)
      ${game ? 'and sku like ?' : ''} order by sku`).bind(...binds).all<{ sku: string }>()
  return rows.results.map((r) => r.sku)
}

type SepayBody = Record<string, unknown>
type Order = { id: string; player_id: string; sku: string; amount: number; status: string; params: string }

export async function handleWebhook(env: Env, body: SepayBody, authorization: string | null) {
  if (!(await verifyApiKey(env, authorization))) throw unauthorized('BAD_API_KEY')
  if (!body || typeof body !== 'object') throw badRequest('BODY_REQUIRED')
  const id = String(body.id ?? '').trim()
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw badRequest('ID_REQUIRED')
  const txn = `sepay:${id}`
  const amount = Number(body.transferAmount)
  const amt = Number.isFinite(amount) ? Math.trunc(amount) : 0
  const code = orderCodeOf(body)
  const db = env.DB
  const recordStmt = (outcome: string, orderId: string | null) =>
    db.prepare('insert into payment_events (provider_txn, order_id, amount, outcome, payload) values (?, ?, ?, ?, ?)')
      .bind(txn, orderId, amt, outcome, JSON.stringify(body))
  const done = async (outcome: string, orderId: string | null) => {
    const r = await db.prepare('insert into payment_events (provider_txn, order_id, amount, outcome, payload) values (?, ?, ?, ?, ?) on conflict (provider_txn) do nothing')
      .bind(txn, orderId, amt, outcome, JSON.stringify(body)).run()
    return r.meta.changes
      ? { success: true, outcome, ...(orderId ? { orderId } : {}) }
      : { success: true, outcome: 'duplicate', duplicate: true, ...(orderId ? { orderId } : {}) }
  }
  if (body.transferType !== 'in') return done('ignored_out', null)
  if (!code) return done('no_code', null)

  for (let attempt = 0; attempt < 4; attempt++) {
    const o = await db.prepare('select id, player_id, sku, amount, status, params from orders where code = ?').bind(code).first<Order>()
    if (!o) return done('unknown_order', null)
    if (amount !== Number(o.amount)) return done('amount_mismatch', o.id)
    if (o.status === 'paid') return done('already_paid', o.id)
    if (await db.prepare('select 1 from payment_events where provider_txn = ?').bind(txn).first()) {
      return { success: true, outcome: 'duplicate', duplicate: true, orderId: o.id }
    }
    // Cả lượt atomic: đơn còn pending (CAS) + ghi sự kiện + đánh dấu đã trả + trao quyền lợi.
    const head = [
      casFail(db, `(select status from orders where id = ?) <> 'pending'`, o.id),
      recordStmt('granted', o.id),
      db.prepare('update orders set status = ?, paid_at = ? where id = ?').bind('paid', nowIso(), o.id),
    ]
    try {
      await fulfil(env, o, head)
      return { success: true, outcome: 'granted', orderId: o.id }
    } catch (e) {
      if (/UNIQUE|PRIMARY KEY/i.test(String(e))) return { success: true, outcome: 'duplicate', duplicate: true, orderId: o.id }
      if (!isCasError(e)) throw e
      // đơn vừa được trả bởi request khác, hoặc profile đổi giữa chừng -> đọc lại
    }
  }
  throw conflict('BUSY')
}

async function fulfil(env: Env, o: Order, head: D1PreparedStatement[]) {
  const db = env.DB
  const src = `order:${o.id}`
  const params = parseJson<{ unit?: Unit }>(o.params, {})
  const s = findSku(o.sku)!
  if (s.game === 'tank') {
    const exp = s.limit === 'season' ? new Date(Date.now() + PASS_DAYS * 864e5).toISOString() : null
    await db.batch([...head, db.prepare('insert into entitlements (player_id, sku, source, expires_at) values (?, ?, ?, ?) on conflict do nothing')
      .bind(o.player_id, o.sku, src, exp)])
    return
  }
  const p = await loadProfile(db, o.player_id)
  const tx = new Tx(db, p)
  switch (o.sku) {
    case 'castle.pass.s1': {
      const base = Math.max(Date.now(), p.pass_until ? Date.parse(p.pass_until) : 0)
      p.pass_until = new Date(base + PASS_DAYS * 864e5).toISOString()
      entitle(tx, o.player_id, o.sku, src, p.pass_until)
      break
    }
    case 'castle.gold.daily': grant(tx, { gold: 1500, cards: 0, xp: 0 }); break
    case 'castle.cards.pick': grant(tx, { gold: 0, cards: 50, xp: 0 }, params.unit); break
    case 'castle.starter':
      grant(tx, { gold: 2000, cards: 100, xp: 0 }, params.unit)
      entitle(tx, o.player_id, 'castle.skin.ice', src)
      entitle(tx, o.player_id, o.sku, src)
      break
    default: entitle(tx, o.player_id, o.sku, src)
  }
  await tx.commit(head)
}

export async function webhook(c: Ctx) {
  return handleWebhook(c.env, await c.body(), c.req.headers.get('authorization'))
}

export async function sandboxConfirm(c: Ctx) {
  if (paymentsLive(c.env)) throw forbidden('SANDBOX_DISABLED', 'PAYMENTS_LIVE=true')
  const orderId = ((await c.body()) as { orderId?: unknown }).orderId
  if (typeof orderId !== 'string' || !/^[0-9a-f-]{36}$/.test(orderId)) throw badRequest('ORDER_ID_INVALID')
  const o = await c.env.DB.prepare('select code, amount from orders where id = ? and player_id = ?')
    .bind(orderId, c.actor.playerId).first<{ code: string; amount: number }>()
  if (!o) throw notFound('ORDER_NOT_FOUND')
  const body: SepayBody = {
    id: `SBX${orderId.replace(/-/g, '')}`, gateway: 'SANDBOX', transactionDate: new Date().toISOString().slice(0, 19).replace('T', ' '),
    accountNumber: c.env.PAYMENT_ACCOUNT ?? 'SANDBOX', code: o.code, content: `${o.code} sandbox`,
    transferType: 'in', transferAmount: Number(o.amount), referenceCode: `SBX-${orderId}`, description: o.code,
  }
  return handleWebhook(c.env, body, `Apikey ${sepayKey(c.env)}`)
}
