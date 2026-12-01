// GameNode — Durable Object, MỘT bản cho mỗi game (idFromName(gameId)).
// Thay cho RoomManager + gateway WebSocket của bản Mac: giữ mọi phòng của game trong RAM,
// nên ghép trận `quick`, mã phòng và session reconnect vẫn chạy y như khi chỉ có một node.
// Logic phòng (RoomHost) dùng lại nguyên file packages/roomd/src/room.ts.
import { decode, encode, normalizeCode, generateCode, PROTOCOL_VERSION, type S2C, type ErrCode } from '@arcade/protocol'
import { RoomHost, type PlayerConn, type RoomLimits } from '../../roomd/src/room.ts'
import { Sandbox } from './sandbox-shim.ts'
import { ROOM_FACTORIES } from './rooms.gen.js'
import { type Env, verify, parseJson } from './util.ts'
import { submitScore } from './api/core.ts'

// RoomHost đo thời gian bằng process.hrtime và đo state bằng Buffer.byteLength.
const g = globalThis as Record<string, any>
g.process ??= {}
g.process.hrtime ??= {}
if (typeof g.process.hrtime.bigint !== 'function') {
  g.process.hrtime.bigint = () => BigInt(Math.round(performance.now() * 1e6))
}
if (!g.Buffer) g.Buffer = { byteLength: (s: string) => new TextEncoder().encode(s).length }

const SCHEDULER_MS = 10
const PING_EVERY_MS = 5000
const PONG_TIMEOUT_MS = 15000
const HELLO_TIMEOUT_MS = 5000

type Conn = {
  ws: WebSocket
  playerId: string | null
  gameId: string | null
  code: string | null
  session: string | null
  lastPong: number
  pingId: number
  helloAt: number
  origin: string
  homeGame: string
  chain: Promise<void>
}
type Session = { code: string; playerId: string; expires: number }
type Manifest = {
  runtime?: { tick_rate?: number; max_players?: number; idle_timeout_sec?: number; reconnect_window_sec?: number }
  limits?: { state_bytes?: number; msg_per_sec?: number; cpu_ms_per_tick?: number }
}

export class GameNode {
  state: DurableObjectState
  env: Env
  rooms = new Map<string, RoomHost>()
  conns = new Set<Conn>()
  sessions = new Map<string, Session>()
  quickChain: Promise<void> = Promise.resolve()
  timer: ReturnType<typeof setInterval> | null = null
  beat: ReturnType<typeof setInterval> | null = null
  limitsCache = new Map<string, Partial<RoomLimits>>()

  constructor(state: DurableObjectState, env: Env) {
    this.state = state
    this.env = env
  }

  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url)
    if (url.pathname === '/room') {
      const code = normalizeCode(url.searchParams.get('code') ?? '')
      const r = code ? this.rooms.get(code) : undefined
      return r && !r.disposed ? Response.json({ mode: r.mode }) : new Response('not found', { status: 404 })
    }
    if (req.headers.get('upgrade') !== 'websocket') return new Response('expected websocket', { status: 426 })
    const pair = new WebSocketPair()
    const [client, server] = [pair[0], pair[1]]
    server.accept()
    const c: Conn = {
      ws: server, playerId: null, gameId: null, code: null, session: null,
      lastPong: Date.now(), pingId: 0, helloAt: Date.now(), chain: Promise.resolve(),
      origin: req.headers.get('x-arcade-origin') ?? `https://${url.host}`,
      homeGame: req.headers.get('x-arcade-home') ?? '',
    }
    this.conns.add(c)
    this.ensureTimers()
    server.addEventListener('message', (ev) => {
      if (typeof ev.data !== 'string' || ev.data.length > 16 * 1024) return this.fail(c, 'BAD_MESSAGE')
      const s = ev.data
      c.chain = c.chain.then(() => this.onMessage(c, s)).catch((e) => console.log('lỗi xử lý message', String(e)))
    })
    const closed = () => {
      if (!this.conns.delete(c)) return
      if (c.code && c.playerId) this.rooms.get(c.code)?.markDisconnected(c.playerId)
    }
    server.addEventListener('close', closed)
    server.addEventListener('error', closed)
    return new Response(null, { status: 101, webSocket: client })
  }

  private send(ws: WebSocket, m: S2C) { try { ws.send(encode(m)) } catch { /* đã đóng */ } }
  private fail(c: Conn, code: ErrCode, msg?: string) {
    this.send(c.ws, { t: 'err', code, msg })
    try { c.ws.close(1008, code) } catch { /* */ }
  }

  private inviteUrl(c: Conn, gameId: string, code: string) {
    return c.homeGame === gameId ? `${c.origin}/?room=${code}` : `${c.origin}/g/${gameId}/?room=${code}`
  }

  private async limitsFor(gameId: string): Promise<Partial<RoomLimits>> {
    const hit = this.limitsCache.get(gameId)
    if (hit) return hit
    const row = await this.env.DB.prepare('select manifest from games where id = ?').bind(gameId).first<{ manifest: string }>()
    const m = parseJson<Manifest>(row?.manifest, {})
    const l: Partial<RoomLimits> = {
      ...(m.runtime?.tick_rate ? { tickRate: m.runtime.tick_rate } : {}),
      ...(m.runtime?.max_players ? { maxPlayers: m.runtime.max_players } : {}),
      ...(m.runtime?.idle_timeout_sec ? { idleTimeoutSec: m.runtime.idle_timeout_sec } : {}),
      ...(m.runtime?.reconnect_window_sec ? { reconnectWindowSec: m.runtime.reconnect_window_sec } : {}),
      ...(m.limits?.state_bytes ? { stateBytes: m.limits.state_bytes } : {}),
      ...(m.limits?.msg_per_sec ? { msgPerSec: m.limits.msg_per_sec } : {}),
      ...(m.limits?.cpu_ms_per_tick ? { cpuMsPerTick: m.limits.cpu_ms_per_tick } : {}),
    }
    this.limitsCache.set(gameId, l)
    return l
  }

  private async create(gameId: string, mode: string, opts: unknown): Promise<RoomHost | { err: ErrCode; msg?: string }> {
    const factory = (ROOM_FACTORIES as Record<string, () => Record<string, unknown>>)[gameId]
    if (!factory) return { err: 'GAME_NOT_FOUND' }
    let code: string | null = null
    for (let i = 0; i < 8; i++) {
      const cand = generateCode()
      if (!this.rooms.has(cand)) { code = cand; break }
    }
    if (!code) return { err: 'MODULE_ERROR', msg: 'không cấp được mã phòng' }
    let sandbox: Sandbox
    try { sandbox = new Sandbox(factory) } catch (e) { return { err: 'MODULE_ERROR', msg: (e as Error).message } }
    const room = new RoomHost({
      gameId, code, mode, sandbox: sandbox as never, limits: await this.limitsFor(gameId), opts,
      fx: {
        submitScore: (gid, board, pid, score) => {
          this.state.waitUntil(submitScore(this.env, gid, board, pid, score, { verified: true })
            .then(() => undefined).catch((e) => console.log('room nộp điểm lỗi', String(e))))
        },
        persist: () => { /* room.save(): bản Mac cũng chưa ghi (M2) */ },
        log: (msg) => console.log(`[${gameId}:${code}] ${msg}`),
      },
    })
    this.rooms.set(code, room)
    this.ensureTimers()
    return room
  }

  private findQuick(gameId: string, mode: string, playerId: string): RoomHost | undefined {
    let best: RoomHost | undefined
    for (const r of this.rooms.values()) {
      if (r.gameId !== gameId || !r.matchable(mode, playerId)) continue
      if (!best || r.createdAt < best.createdAt) best = r
    }
    return best
  }

  private async onMessage(c: Conn, raw: string): Promise<void> {
    const m = decode(raw)
    if (!m) return this.fail(c, 'BAD_MESSAGE')
    if (m.t === 'hello') {
      if (m.v !== PROTOCOL_VERSION) return this.fail(c, 'PROTOCOL_VERSION', `server dùng v${PROTOCOL_VERSION}`)
      try {
        const a = await verify(this.env, m.token, 'access')
        c.playerId = a.sub; c.gameId = a.gid
      } catch { return this.fail(c, 'TOKEN_INVALID') }
      return
    }
    if (!c.playerId || !c.gameId) return this.fail(c, 'TOKEN_INVALID', 'phải gửi hello trước')
    const gameId = c.gameId, playerId = c.playerId

    switch (m.t) {
      case 'create': {
        const r = await this.create(gameId, m.mode, m.opts)
        if ('err' in r) return this.fail(c, r.err, r.msg)
        return this.enter(c, r.code, m.name ?? null, true)
      }
      case 'join': {
        const code = normalizeCode(String(m.code ?? ''))
        if (!code) return this.fail(c, 'ROOM_NOT_FOUND', 'mã phòng không hợp lệ')
        const room = this.rooms.get(code)
        if (!room || room.gameId !== gameId) return this.fail(c, 'ROOM_NOT_FOUND')
        const can = room.canJoin()
        if (!can.ok) return this.fail(c, can.code)
        return this.enter(c, code, m.name ?? null, false)
      }
      case 'quick': {
        const mode = typeof m.mode === 'string' && m.mode ? m.mode.slice(0, 32) : 'default'
        const name = typeof m.name === 'string' ? m.name.slice(0, 24) : null
        // Tuần tự toàn node: hai người bấm cùng lúc phải gặp nhau, không mỗi người một phòng.
        const run = this.quickChain.then(async () => {
          if (c.ws.readyState !== WebSocket.READY_STATE_OPEN) return
          const open = this.findQuick(gameId, mode, playerId)
          if (open) return this.enter(c, open.code, name, false)
          const r = await this.create(gameId, mode, m.opts)
          if ('err' in r) return this.fail(c, r.err, r.msg)
          r.quick = true
          return this.enter(c, r.code, name, true)
        })
        this.quickChain = run.catch(() => {})
        return run
      }
      case 'rejoin': {
        const s = this.sessions.get(m.session)
        if (!s || s.playerId !== playerId || s.expires < Date.now()) return this.fail(c, 'SESSION_INVALID')
        const room = this.rooms.get(s.code)
        if (!room) return this.fail(c, 'ROOM_NOT_FOUND')
        c.code = s.code; c.session = m.session
        if (!room.reattach(playerId, (msg) => this.send(c.ws, msg))) return this.fail(c, 'SESSION_INVALID')
        // reattach chỉ thay send; sendRaw vẫn trỏ socket cũ -> gắn lại.
        const p = room.players.get(playerId)
        if (p) p.sendRaw = (frame) => { try { c.ws.send(frame) } catch { /* */ } }
        this.send(c.ws, { t: 'welcome', playerId, session: m.session, code: s.code, url: this.inviteUrl(c, gameId, s.code), isHost: false })
        return
      }
      case 'msg': {
        if (!c.code) return this.fail(c, 'NOT_IN_ROOM')
        const room = this.rooms.get(c.code)
        if (!room) return this.fail(c, 'ROOM_NOT_FOUND')
        if (!room.enqueue(playerId, m.n, m.d)) this.send(c.ws, { t: 'err', code: 'RATE_LIMITED' })
        return
      }
      case 'pong':
        c.lastPong = Date.now()
        return
      case 'resync': {
        if (!c.code) return this.fail(c, 'NOT_IN_ROOM')
        const room = this.rooms.get(c.code)
        const p = room?.players.get(playerId)
        if (room && p) room.sendSnapshot(p)
        return
      }
      case 'leave': {
        if (c.code) this.rooms.get(c.code)?.removePlayer(playerId, 'left')
        if (c.session) this.sessions.delete(c.session)
        c.code = null
        try { c.ws.close(1000, 'left') } catch { /* */ }
        this.conns.delete(c)
        return
      }
    }
  }

  private enter(c: Conn, code: string, name: string | null, isHost: boolean): void {
    const gameId = c.gameId!, playerId = c.playerId!
    const room = this.rooms.get(code)
    if (!room) return this.fail(c, 'ROOM_NOT_FOUND')
    const session = crypto.randomUUID()
    c.code = code; c.session = session
    this.sessions.set(session, { code, playerId, expires: Date.now() + (room.limits.reconnectWindowSec + 60) * 1000 })
    const conn: PlayerConn = {
      id: playerId, name, isHost, session, live: true, disconnectedAt: 0,
      prevView: undefined, msgTokens: room.limits.msgPerSec, lastRefill: Date.now(),
      send: (m) => this.send(c.ws, m),
      sendRaw: (frame) => { try { c.ws.send(frame) } catch { /* */ } },
    }
    this.send(c.ws, { t: 'welcome', playerId, session, code, url: this.inviteUrl(c, gameId, code), isHost })
    room.addPlayer(conn)
  }

  private ensureTimers() {
    if (!this.timer) this.timer = setInterval(() => this.step(), SCHEDULER_MS)
    if (!this.beat) this.beat = setInterval(() => this.heartbeat(), PING_EVERY_MS)
  }

  private step() {
    const nowClock = Number(g.process.hrtime.bigint() / 1000n) / 1000
    const now = Date.now()
    for (const [code, room] of this.rooms) {
      if (!room.disposed && room.expired(now)) room.dispose('idle timeout')
      if (room.disposed) {
        this.rooms.delete(code)
        console.log(`phòng ${code} đóng: ${room.disposeReason ?? 'kết thúc'} (đỉnh ${room.peakPlayers} người, ${room.tickCount} tick)`)
        continue
      }
      room.reapDisconnected(now)
      if (nowClock >= room.nextTickAt) room.tick(nowClock)
    }
    // Không còn phòng lẫn kết nối: dừng hẳn timer để DO được giải phóng (không tốn thời lượng free).
    if (!this.rooms.size && !this.conns.size) {
      if (this.timer) { clearInterval(this.timer); this.timer = null }
      if (this.beat) { clearInterval(this.beat); this.beat = null }
    }
  }

  private heartbeat() {
    const now = Date.now()
    for (const [k, s] of this.sessions) if (s.expires < now) this.sessions.delete(k)
    for (const c of this.conns) {
      if (!c.playerId && now - c.helloAt > HELLO_TIMEOUT_MS) { try { c.ws.close(1008, 'hello timeout') } catch { /* */ } this.drop(c); continue }
      if (now - c.lastPong > PONG_TIMEOUT_MS) { try { c.ws.close(1011, 'pong timeout') } catch { /* */ } this.drop(c); continue }
      this.send(c.ws, { t: 'ping', id: ++c.pingId })
    }
  }

  private drop(c: Conn) {
    if (!this.conns.delete(c)) return
    if (c.code && c.playerId) this.rooms.get(c.code)?.markDisconnected(c.playerId)
  }
}
