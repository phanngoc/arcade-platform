// Tiện ích chung cho worker: lỗi HTTP, JSON, thời gian, CAS trên D1.
import { SignJWT, jwtVerify } from 'jose'

export interface Env {
  DB: D1Database
  ASSETS: Fetcher
  ROOMS?: DurableObjectNamespace
  JWT_SECRET: string
  ACCESS_TTL_SEC?: string
  REFRESH_TTL_SEC?: string
  PAYMENTS_LIVE?: string
  SEPAY_API_KEY?: string
  PAYMENT_BANK?: string
  PAYMENT_ACCOUNT?: string
  PAYMENT_ACCOUNT_NAME?: string
  /** game sở hữu domain của worker này ('' với play.bomclaw.org = hub) */
  HOME_GAME?: string
}

export class HttpError extends Error {
  status: number
  code: string
  constructor(status: number, code: string, message?: string) {
    super(message ?? code)
    this.status = status
    this.code = code
  }
}
export const badRequest = (code: string, m?: string) => new HttpError(400, code, m)
export const unauthorized = (code = 'UNAUTHORIZED', m?: string) => new HttpError(401, code, m)
export const forbidden = (code = 'FORBIDDEN', m?: string) => new HttpError(403, code, m)
export const notFound = (code = 'NOT_FOUND', m?: string) => new HttpError(404, code, m)
export const conflict = (code = 'CONFLICT', m?: string) => new HttpError(409, code, m)

export type Actor = { playerId: string; gameId: string; isGuest: boolean }

export type Ctx = {
  env: Env
  req: Request
  url: URL
  actor: Actor
  body: () => Promise<Record<string, unknown>>
  /** header phản hồi bổ sung (etag…) */
  headers: Headers
  status: number
  waitUntil: (p: Promise<unknown>) => void
}

export const nowIso = () => new Date().toISOString()

/** Ngày hiện tại theo giờ Việt Nam (UTC+7, không có giờ mùa hè). */
export function vnDay(t = Date.now()): string {
  return new Date(t + 7 * 3600_000).toISOString().slice(0, 10)
}

export function parseJson<T>(s: unknown, fallback: T): T {
  if (typeof s !== 'string') return fallback
  try { return JSON.parse(s) as T } catch { return fallback }
}

// ── JWT HS256 — cùng định dạng với @arcade/core để token cũ trên máy người chơi vẫn dùng được ──
export type Claims = { sub: string; gid: string; gst: boolean; typ: 'access' | 'refresh' }
const key = (env: Env) => new TextEncoder().encode(env.JWT_SECRET)
export const accessTtl = (env: Env) => Number(env.ACCESS_TTL_SEC ?? 900)
const refreshTtl = (env: Env) => Number(env.REFRESH_TTL_SEC ?? 7776000)

async function mint(env: Env, c: Claims, ttl: number): Promise<string> {
  return new SignJWT({ gid: c.gid, gst: c.gst, typ: c.typ })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(c.sub)
    .setIssuedAt()
    .setExpirationTime(Math.floor(Date.now() / 1000) + ttl)
    .sign(key(env))
}
export const mintAccess = (env: Env, sub: string, gid: string, gst: boolean) =>
  mint(env, { sub, gid, gst, typ: 'access' }, accessTtl(env))
export const mintRefresh = (env: Env, sub: string, gid: string, gst: boolean) =>
  mint(env, { sub, gid, gst, typ: 'refresh' }, refreshTtl(env))

export async function verify(env: Env, token: string, typ: 'access' | 'refresh' = 'access'): Promise<Claims> {
  const { payload } = await jwtVerify(token, key(env), { algorithms: ['HS256'] })
  if (payload.typ !== typ) throw new Error(`sai loại token: cần ${typ}`)
  return { sub: payload.sub!, gid: payload.gid as string, gst: payload.gst as boolean, typ }
}

// ── Compare-and-swap ──
/** Câu lệnh làm batch thất bại (rollback) nếu `cond` đúng. */
export const casFail = (db: D1Database, cond: string, ...binds: unknown[]) =>
  db.prepare(`insert into _cas (ok) select 0 where ${cond}`).bind(...binds)

export const isCasError = (e: unknown) => /CAS_CONFLICT/.test(String((e as Error)?.message ?? e))

/** Chạy lại `fn` khi CAS thua (có request khác ghi chen). */
export async function withRetry<T>(fn: () => Promise<T>, tries = 4): Promise<T> {
  for (let i = 1; ; i++) {
    try { return await fn() } catch (e) {
      if (!isCasError(e) || i >= tries) {
        if (isCasError(e)) throw conflict('BUSY', 'đang có thao tác khác, thử lại')
        throw e
      }
      await new Promise((r) => setTimeout(r, 15 * i))
    }
  }
}
