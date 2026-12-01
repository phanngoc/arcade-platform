// Thay cho packages/roomd/src/sandbox.ts trên Cloudflare (esbuild alias trong build.mjs).
// Workers cấm eval/new Function và không có node:vm, nên room module được đóng gói sẵn lúc build
// thành một factory (rooms.gen.ts). Mỗi phòng gọi factory một lần -> có biến module riêng,
// đúng như mỗi phòng một vm context ở bản Mac.
// Mất: timeout cứng cho từng hook (vm có, Workers không). Chấp nhận vì chỉ chạy room module của chính mình.

export type ModuleFactory = () => Record<string, unknown>

export class SandboxError extends Error {
  hook: string
  moduleStack: string | null
  constructor(hook: string, cause: unknown) {
    const e = cause as { message?: string; stack?: string } | null
    const stack = e && typeof e === 'object' && typeof e.stack === 'string' ? e.stack : null
    const first = stack ? stack.split('\n').slice(0, 4).map((s) => s.trim()).join(' | ') : null
    const msg = e && typeof e === 'object' && typeof e.message === 'string' ? e.message : String(cause)
    super(`room module lỗi ở ${hook}: ${msg}` + (first ? ` [${first}]` : ''))
    this.hook = hook
    this.moduleStack = first
  }
}

type Room = Record<string, unknown> & { _out: unknown[]; __wrapped?: boolean }

function wrap(room: Room): Room {
  if (room.__wrapped) return room
  room.__wrapped = true
  room.broadcast = (n: string, d: unknown) => { room._out.push(['bc', n, d]) }
  room.send = (id: string, n: string, d: unknown) => { room._out.push(['snd', id, n, d]) }
  room.lock = () => { room._out.push(['lock', true]) }
  room.unlock = () => { room._out.push(['lock', false]) }
  room.dispose = () => { room._out.push(['dispose']) }
  room.log = (...a: unknown[]) => { room._out.push(['log', a.join(' ')]) }
  room.save = (k: string, v: unknown) => { room._out.push(['save', k, v]) }
  room.leaderboard = (board: string) => ({ submit: (pid: string, score: number) => { room._out.push(['score', board, pid, score]) } })
  return room
}

export class Sandbox {
  private mod: Record<string, unknown>
  private hooks: Set<string>
  logs: string[] = []

  constructor(factory: ModuleFactory) {
    let m: Record<string, unknown>
    try { m = factory() } catch (e) { throw new SandboxError('load', e) }
    const resolved = (m && typeof m === 'object' && 'default' in m ? m['default'] : m) as Record<string, unknown>
    if (!resolved || typeof resolved !== 'object') throw new SandboxError('load', 'module.exports phải là object chứa các hook')
    this.mod = resolved
    this.hooks = new Set(Object.keys(resolved).filter((k) => typeof resolved[k] === 'function'))
  }

  has(hook: string): boolean { return this.hooks.has(hook) }

  get config(): { tickRate?: number; maxPlayers?: number } {
    const c = this.mod['config']
    return (c && typeof c === 'object' ? c : {}) as { tickRate?: number; maxPlayers?: number }
  }

  call<T = unknown>(hook: string, _timeoutMs: number, a?: unknown, b?: unknown, c?: unknown, d?: unknown): T {
    const f = this.mod[hook] as ((...x: unknown[]) => T) | undefined
    if (typeof f !== 'function') return undefined as T
    try {
      const room = a && typeof a === 'object' && Array.isArray((a as Room)._out) ? wrap(a as Room) : a
      return f(room, b, c, d)
    } catch (e) {
      throw new SandboxError(hook, e)
    }
  }
}
