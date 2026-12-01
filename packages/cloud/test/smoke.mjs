#!/usr/bin/env node
// Kiểm thử đầu-cuối bản Cloudflare qua mạng thật (không mock):
//   node packages/cloud/test/smoke.mjs http://127.0.0.1:8799          (wrangler dev)
//   node packages/cloud/test/smoke.mjs https://arcade-play.<acc>.workers.dev
// Đi qua: static, hub, auth, save (+409), leaderboard, events, castle economy, shop + sandbox pay,
// Forge, và một trận Đấu Online 1v1 qua WebSocket (quick match 2 người + rejoin).
const BASE = (process.argv[2] ?? 'http://127.0.0.1:8799').replace(/\/$/, '')
const WS_HOST = process.argv[3]   // tuỳ chọn: base của Worker khác để thử cùng DO
let pass = 0, fail = 0
const ok = (cond, msg, extra) => {
  if (cond) { pass++; console.log('  ✓', msg) } else { fail++; console.log('  ✗', msg, extra ?? '') }
}

async function call(method, path, { token, body, headers = {} } = {}) {
  const r = await fetch(BASE + path, {
    method,
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: 'Bearer ' + token } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await r.text()
  let json = null
  try { json = JSON.parse(text) } catch { /* html */ }
  return { status: r.status, json, text, headers: r.headers }
}

const guest = async (gameId) => (await call('POST', '/v1/auth/guest', { body: { gameId } })).json

console.log('static + hub')
{
  const home = await call('GET', '/')
  ok(home.status === 200 && /<html/i.test(home.text), 'GET / trả HTML')
  const g = await call('GET', '/g/castle/')
  ok(g.status === 200 && /castle/i.test(g.text), 'GET /g/castle/ trả bundle castle')
  const list = await call('GET', '/v1/games')
  ok(list.status === 200 && list.json.games.length >= 14, `/v1/games có ${list.json?.games?.length} game`)
  ok(list.json.games.some((x) => x.id === 'castle' && x.homeUrl === 'https://castle.bomclaw.org/'), 'castle có homeUrl')
  const nf = await call('GET', '/v1/khong-co')
  ok(nf.status === 404, 'route lạ -> 404')
  const noTok = await call('GET', '/v1/save')
  ok(noTok.status === 401, 'thiếu token -> 401')
}

console.log('auth + save')
const a = await guest('rumba')
ok(a?.accessToken && a?.refreshToken, 'guest rumba')
{
  const r = await call('POST', '/v1/auth/refresh', { body: { refreshToken: a.refreshToken } })
  ok(r.status === 200 && r.json.accessToken, 'refresh')
  const bad = await call('POST', '/v1/auth/guest', { body: { gameId: 'khong-ton-tai' } })
  ok(bad.status === 404, 'guest game lạ -> 404')
  const s0 = await call('GET', '/v1/save', { token: a.accessToken })
  ok(s0.status === 200 && s0.json.version === 0 && s0.headers.get('etag') === '0', 'save rỗng v0')
  const s1 = await call('PUT', '/v1/save', { token: a.accessToken, body: { data: { lv: 3 } }, headers: { 'if-match': '0' } })
  ok(s1.status === 200 && s1.json.version === 1, 'save v1')
  const s2 = await call('PUT', '/v1/save', { token: a.accessToken, body: { data: { lv: 4 } }, headers: { 'if-match': '0' } })
  ok(s2.status === 409 && s2.json.error === 'VERSION_MISMATCH', 'If-Match cũ -> 409')
  const s3 = await call('GET', '/v1/save', { token: a.accessToken })
  ok(s3.json.data?.lv === 3 && s3.json.version === 1, 'đọc lại save')
}

console.log('leaderboard + events')
{
  const b = await guest('rumba')
  const lbName = (await call('GET', '/v1/games')).json && 'easy6'
  void lbName
  const m = await call('POST', '/v1/leaderboard/khong-khai-bao', { token: a.accessToken, body: { score: 5 } })
  ok(m.status === 400 && m.json.error === 'BOARD_NOT_DECLARED', 'bảng chưa khai báo -> 400')
  // tìm một bảng hợp lệ của castle
  const c1 = await guest('castle')
  const p1 = await call('POST', '/v1/leaderboard/alltime', { token: c1.accessToken, body: { score: 1234, name: 'smoke-A' } })
  ok(p1.status === 200 && p1.json.score === 1234 && p1.json.verified === false, 'nộp điểm castle/alltime', p1.text)
  const p2 = await call('POST', '/v1/leaderboard/alltime', { token: c1.accessToken, body: { score: 10, name: 'smoke-A' } })
  ok(p2.json?.score === 1234, 'giữ điểm cao nhất')
  const top = await call('GET', '/v1/leaderboard/alltime?n=5', { token: c1.accessToken })
  ok(top.status === 200 && top.json.entries.length >= 1 && top.json.entries[0].rank === 1, 'top bảng')
  const me = await call('GET', '/v1/leaderboard/alltime?around=me&n=2', { token: c1.accessToken })
  ok(me.json.entries.some((e) => e.playerId === c1.playerId && e.score === 1234), 'around=me có chính mình')
  const ev = await call('POST', '/v1/events', { token: b.accessToken, body: { events: [{ name: 'smoke', props: { x: 1 } }] } })
  ok(ev.status === 200 && ev.json.accepted, 'events')
}

console.log('castle economy + shop')
const c = await guest('castle')
{
  const pr = await call('GET', '/v1/castle/profile', { token: c.accessToken })
  ok(pr.status === 200 && pr.json.level === 1 && pr.json.gold === 0, 'profile mới')
  const wrong = await call('GET', '/v1/castle/profile', { token: a.accessToken })
  ok(wrong.status === 403, 'token game khác -> 403')
  const mid = 'smoke-' + Date.now()
  const m1 = await call('POST', '/v1/castle/match', { token: c.accessToken, body: { matchId: mid, mode: 'campaign', stage: 1, won: true, durationMs: 30000, cardUnit: 'knight' } })
  ok(m1.status === 200 && m1.json.rewarded && m1.json.reward.gold > 0, 'thưởng trận', m1.text)
  const dup = await call('POST', '/v1/castle/match', { token: c.accessToken, body: { matchId: mid, mode: 'campaign', stage: 1, won: true, durationMs: 30000, cardUnit: 'knight' } })
  ok(dup.status === 409, 'trận trùng -> 409')
  // 2 trận song song: CAS phải giữ đúng tổng vàng
  const before = (await call('GET', '/v1/castle/profile', { token: c.accessToken })).json.gold
  const rs = await Promise.all([1, 2].map((i) => call('POST', '/v1/castle/match', { token: c.accessToken,
    body: { matchId: `smoke-par-${i}-${Date.now()}`, mode: 'campaign', stage: 1, won: false, durationMs: 30000, cardUnit: 'archer' } })))
  const after = (await call('GET', '/v1/castle/profile', { token: c.accessToken })).json
  const sum = rs.reduce((s, r) => s + (r.json?.reward?.gold ?? 0) + 300 * (r.json?.levelUps?.length ?? 0), 0)
  ok(rs.every((r) => r.status === 200) && after.gold === before + sum, `2 trận song song: vàng ${before} -> ${after.gold} (= +${sum})`, rs.map((r) => r.status))
  const up = await call('POST', '/v1/castle/upgrade', { token: c.accessToken, body: { unit: 'knight' } })
  ok(up.status === 200 && up.json.profile.units.knight === 2, 'nâng cấp knight', up.text)
  const lo = await call('GET', '/v1/castle/loadout?mode=standard', { token: c.accessToken })
  ok(lo.json?.units?.knight === 5, 'loadout standard ép cấp 5')
  const cl = await call('POST', '/v1/castle/pass/claim', { token: c.accessToken, body: { unit: 'giant' } })
  ok(cl.status === 200 && cl.json.reward.gold === 215, 'nhận pass ngày')
  const cl2 = await call('POST', '/v1/castle/pass/claim', { token: c.accessToken, body: { unit: 'giant' } })
  ok(cl2.status === 409, 'nhận lần 2 -> 409')
  const sh = await call('GET', '/v1/shop?game=castle', { token: c.accessToken })
  ok(sh.status === 200 && sh.json.length >= 5, 'shop castle')
  const o = await call('POST', '/v1/orders', { token: c.accessToken, body: { sku: 'castle.gold.daily' } })
  ok(o.status === 200 && /^ARC/.test(o.json.code) && o.json.sandbox, 'tạo đơn')
  const g0 = (await call('GET', '/v1/castle/profile', { token: c.accessToken })).json.gold
  const pay = await call('POST', '/v1/pay/sandbox/confirm', { token: c.accessToken, body: { orderId: o.json.orderId } })
  ok(pay.status === 200 && pay.json.outcome === 'granted', 'thanh toán sandbox', pay.text)
  const pay2 = await call('POST', '/v1/pay/sandbox/confirm', { token: c.accessToken, body: { orderId: o.json.orderId } })
  ok(pay2.json?.outcome === 'duplicate' || pay2.json?.outcome === 'already_paid', 'webhook lặp không cấp lại')
  const g1 = (await call('GET', '/v1/castle/profile', { token: c.accessToken })).json.gold
  ok(g1 === g0 + 1500, `vàng +1500 đúng một lần (${g0} -> ${g1})`)
  const st = await call('GET', `/v1/orders/${o.json.orderId}`, { token: c.accessToken })
  ok(st.json?.status === 'paid', 'đơn đã trả')
  const o2 = await call('POST', '/v1/orders', { token: c.accessToken, body: { sku: 'castle.gold.daily' } })
  ok(o2.status === 409 && o2.json.error === 'LIMIT_REACHED', 'giới hạn ngày')
  const st1 = await call('POST', '/v1/orders', { token: c.accessToken, body: { sku: 'castle.starter', unit: 'bomber' } })
  await call('POST', '/v1/pay/sandbox/confirm', { token: c.accessToken, body: { orderId: st1.json.orderId } })
  const ent = await call('GET', '/v1/entitlements?game=castle', { token: c.accessToken })
  ok(Array.isArray(ent.json) && ent.json.includes('castle.skin.ice') && ent.json.includes('castle.starter'), 'starter trao skin + entitlement', ent.text)
  const bad = await call('POST', '/v1/pay/webhook', { body: { id: 'x1', transferType: 'in' }, headers: { authorization: 'Apikey sai' } })
  ok(bad.status === 401, 'webhook sai key -> 401')
}

console.log('forge')
{
  const h = await guest('hub')
  const t = await call('GET', '/v1/forge/templates')
  ok(t.status === 200 && t.json.templates.length >= 2, 'templates')
  const cr = await call('POST', '/v1/forge/games', { token: h.accessToken, body: { title: 'Smoke Test', template: 'dodge', hue: 200, speed: 3, density: 2 } })
  ok(cr.status === 202 && cr.json.gameId?.startsWith('u-smoke-test'), 'tạo game forge', cr.text)
  const j = await call('GET', `/v1/forge/jobs/${cr.json.jobId}`, { token: h.accessToken })
  ok(j.json?.status === 'ready', 'job ready')
  const page = await call('GET', `/g/${cr.json.gameId}/`)
  ok(page.status === 200 && /<html/i.test(page.text), 'phục vụ HTML game forge')
  const mine = await call('GET', '/v1/forge/mine', { token: h.accessToken })
  ok(mine.json?.games?.length === 1, 'forge/mine')
  const again = await call('POST', '/v1/forge/games', { token: h.accessToken, body: { title: 'Smoke 2', template: 'collect', hue: 1, speed: 1, density: 1 } })
  ok(again.status === 409, 'cooldown -> 409')
  const old = await call('GET', '/g/u-sao-bang-cua-ngoc-bs6qu/')
  ok(old.status === 200 && /<html/i.test(old.text), 'game forge cũ (từ Mac) vẫn chơi được')
}

console.log('realtime: Đấu Online 1v1 castle')
{
  const p1 = await guest('castle'), p2 = await guest('castle')
  const pick = await call('POST', '/v1/rooms/pick', { token: p1.accessToken })
  ok(pick.status === 200 && /\/ws\?g=castle$/.test(pick.json.wsUrl), 'rooms/pick -> wsUrl', pick.text)
  const wsUrl = WS_HOST ? WS_HOST.replace(/^http/, 'ws') + '/ws?g=castle' : pick.json.wsUrl
  const open = (tok, name) => new Promise((res, rej) => {
    const ws = new WebSocket(wsUrl)
    const msgs = []
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data); msgs.push(m)
      if (m.t === 'ping') ws.send(JSON.stringify({ t: 'pong', id: m.id }))
    }
    ws.onopen = () => {
      ws.send(JSON.stringify({ t: 'hello', token: tok, v: 1 }))
      ws.send(JSON.stringify({ t: 'quick', mode: 'pvp', name }))
      res({ ws, msgs })
    }
    ws.onerror = (e) => rej(e)
  })
  const wait = (fn, ms = 6000) => new Promise((res) => {
    const t0 = Date.now()
    const iv = setInterval(() => { const v = fn(); if (v || Date.now() - t0 > ms) { clearInterval(iv); res(v) } }, 50)
  })
  const A = await open(p1.accessToken, 'A')
  const wa = await wait(() => A.msgs.find((m) => m.t === 'welcome'))
  ok(wa && wa.isHost && /^https?:\/\/[^/]+(\/g\/castle)?\/\?room=[A-Z0-9]{4}$/.test(wa.url), 'A tạo phòng chờ', JSON.stringify(wa))
  const B = await open(p2.accessToken, 'B')
  const wb = await wait(() => B.msgs.find((m) => m.t === 'welcome'))
  ok(wb && wb.code === wa.code && !wb.isHost, 'B được ghép vào CÙNG phòng', JSON.stringify(wb))
  const snap = await wait(() => B.msgs.find((m) => m.t === 'snap'))
  ok(!!snap, 'B nhận snapshot')
  const patches = await wait(() => A.msgs.filter((m) => m.t === 'patch').length >= 10 && A.msgs.filter((m) => m.t === 'patch').length, 8000)
  ok(patches >= 10, `server tick đều: A nhận ${patches} patch`)
  const join = await call('POST', '/v1/rooms/join', { token: p1.accessToken, body: { code: wa.code } })
  ok(join.status === 200 && join.json.code === wa.code, 'rooms/join thấy phòng')
  // B rớt mạng rồi vào lại bằng session
  B.ws.close()
  await new Promise((r) => setTimeout(r, 500))
  const B2 = await new Promise((res) => {
    const ws = new WebSocket(wsUrl); const msgs = []
    ws.onmessage = (e) => { const m = JSON.parse(e.data); msgs.push(m); if (m.t === 'ping') ws.send(JSON.stringify({ t: 'pong', id: m.id })) }
    ws.onopen = () => { ws.send(JSON.stringify({ t: 'hello', token: p2.accessToken, v: 1 })); ws.send(JSON.stringify({ t: 'rejoin', session: wb.session })); res({ ws, msgs }) }
  })
  const rw = await wait(() => B2.msgs.find((m) => m.t === 'welcome'))
  ok(rw && rw.code === wa.code, 'rejoin vào lại đúng phòng')
  const n0 = B2.msgs.filter((m) => m.t === 'patch').length
  await new Promise((r) => setTimeout(r, 1500))
  ok(B2.msgs.filter((m) => m.t === 'patch').length > n0, 'sau rejoin vẫn nhận patch')
  const errs = [...A.msgs, ...B.msgs, ...B2.msgs].filter((m) => m.t === 'err')
  ok(errs.length === 0, 'không có lỗi từ server', JSON.stringify(errs))
  for (const x of [A, B2]) x.ws.send(JSON.stringify({ t: 'leave' }))
  await new Promise((r) => setTimeout(r, 300))
}

console.log(`\n${pass} đạt, ${fail} lỗi`)
process.exit(fail ? 1 : 0)
