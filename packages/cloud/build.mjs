#!/usr/bin/env node
// Build bản Cloudflare:
//   1. sinh src/rooms.gen.js (room module -> factory) và src/playable.gen.ts
//   2. bundle worker bằng esbuild -> dist/worker.js
//   3. dựng static assets cho từng Worker -> dist/<worker>/public
//   4. sinh dist/<worker>/wrangler.json
// Dùng: node packages/cloud/build.mjs [--routes]   (--routes: gắn domain thật, chỉ khi chuyển hẳn)
import { build } from 'esbuild'
import { readFileSync, writeFileSync, mkdirSync, rmSync, cpSync, existsSync, statSync, readdirSync, realpathSync } from 'node:fs'
import { dirname, join, basename } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const gamesDir = join(here, '..', '..')
const dist = join(here, 'dist')
const ROUTES = process.argv.includes('--routes')

const D1_ID = process.env.ARCADE_D1_ID ?? readFileSync(join(here, 'd1.id'), 'utf8').trim()
const games = JSON.parse(readFileSync(join(here, 'games.json'), 'utf8'))

// Mỗi domain một Worker. `play` giữ class GameNode; các Worker khác trỏ tới nó.
const WORKERS = [
  { name: 'arcade-play', home: 'hub', domain: 'play.bomclaw.org', allGames: true, hostsDO: true },
  { name: 'arcade-castle', home: 'castle', domain: 'castle.bomclaw.org' },
  { name: 'arcade-rumba', home: 'rumba', domain: 'rumba.bomclaw.org' },
  { name: 'arcade-queens', home: 'queens', domain: 'queens.bomclaw.org' },
  { name: 'arcade-drop', home: 'blockdrop', domain: 'drop.bomclaw.org' },
]

// File phía server/dev của game có client_dir '.' — không đưa lên assets.
const SKIP = new Set(['node_modules', '.git', 'server', 'server.js', 'test', 'tests', 'cf', 'docs', 'migrations', 'ops',
  'scripts', 'package.json', 'package-lock.json', 'README.md', 'LICENSE', 'wrangler.jsonc', '.wrangler', '.DS_Store', '.gitignore'])

function clientDir(g) {
  const sub = g.manifest?.game?.client_dir || '.'
  const p = join(gamesDir, g.id, sub)
  return existsSync(join(p, 'index.html')) ? realpathSync(p) : null
}

function copyClient(src, dest) {
  mkdirSync(dest, { recursive: true })
  for (const f of readdirSync(src)) {
    if (SKIP.has(f) || f.endsWith('.log') || f.startsWith('.')) continue
    cpSync(join(src, f), join(dest, f), { recursive: true, dereference: true,
      filter: (s) => !basename(s).startsWith('.') && !s.endsWith('.log') && basename(s) !== 'node_modules' })
  }
}

// 1a. room module -> factory. Mỗi phòng gọi factory một lần => biến module riêng từng phòng.
const roomGames = games.filter((g) => {
  const rt = g.manifest?.runtime ?? {}
  const wants = (rt.mode && rt.mode !== 'offline') || rt.rooms === true
  return wants && existsSync(join(gamesDir, g.id, 'server', 'room.js'))
})
let gen = '// TỰ SINH bởi packages/cloud/build.mjs — đừng sửa tay.\n/* eslint-disable */\nexport const ROOM_FACTORIES = {\n'
for (const g of roomGames) {
  const src = readFileSync(join(gamesDir, g.id, 'server', 'room.js'), 'utf8')
  gen += `  ${JSON.stringify(g.id)}: function () {\n    var module = { exports: {} }; var exports = module.exports;\n${src}\n    ;return module.exports\n  },\n`
}
writeFileSync(join(here, 'src', 'rooms.gen.js'), gen + '}\n')

// 1b. game nào có bundle tĩnh thật sự (cho /v1/games)
const playable = games.filter((g) => g.created_from !== 'forge' && clientDir(g)).map((g) => g.id)
writeFileSync(join(here, 'src', 'playable.gen.ts'),
  `// TỰ SINH bởi packages/cloud/build.mjs — đừng sửa tay.\nexport const PLAYABLE: string[] = ${JSON.stringify(playable)}\n`)

// 2. bundle
rmSync(dist, { recursive: true, force: true })
mkdirSync(dist, { recursive: true })
await build({
  entryPoints: [join(here, 'src', 'worker.ts')],
  bundle: true, format: 'esm', platform: 'browser', target: 'es2022',
  conditions: ['workerd', 'worker', 'browser'],
  outfile: join(dist, 'worker.js'),
  logLevel: 'warning',
  plugins: [{
    name: 'sandbox-shim',
    setup(b) {
      b.onResolve({ filter: /^\.\/sandbox\.ts$/ }, (a) =>
        a.importer.includes(join('roomd', 'src')) ? { path: join(here, 'src', 'sandbox-shim.ts') } : undefined)
    },
  }],
})

// 3 + 4. assets + wrangler.json cho từng Worker
const byId = Object.fromEntries(games.map((g) => [g.id, g]))
for (const w of WORKERS) {
  const out = join(dist, w.name)
  const pub = join(out, 'public')
  const home = clientDir(byId[w.home])
  if (!home) throw new Error(`thiếu bundle của ${w.home}`)
  copyClient(home, pub)
  if (w.allGames) {
    for (const g of games) {
      const d = g.created_from === 'forge' ? null : clientDir(g)
      if (d && g.id !== w.home) copyClient(d, join(pub, 'g', g.id))
    }
  }
  const cfg = {
    name: w.name,
    main: '../worker.js',
    compatibility_date: '2026-11-02',
    observability: { enabled: true },
    workers_dev: true,
    assets: { directory: './public', binding: 'ASSETS', run_worker_first: ['/v1/*', '/ws', '/health', '/g/u-*'] },
    d1_databases: [{ binding: 'DB', database_name: 'arcade', database_id: D1_ID }],
    durable_objects: { bindings: [w.hostsDO
      ? { name: 'ROOMS', class_name: 'GameNode' }
      : { name: 'ROOMS', class_name: 'GameNode', script_name: 'arcade-play' }] },
    ...(w.hostsDO ? { migrations: [{ tag: 'v1', new_sqlite_classes: ['GameNode'] }] } : {}),
    vars: {
      HOME_GAME: w.home === 'hub' ? '' : w.home,
      PAYMENTS_LIVE: 'false', PAYMENT_BANK: 'MBBank', PAYMENT_ACCOUNT: 'SANDBOX', PAYMENT_ACCOUNT_NAME: 'ARCADE',
    },
    // Worker route (không phải custom domain): chặn domain trước bản ghi DNS tunnel của Mac,
    // không cần sửa DNS. Rollback = build lại không có --routes rồi deploy.
    ...(ROUTES ? { routes: [{ pattern: `${w.domain}/*`, zone_name: 'bomclaw.org' }] } : {}),
  }
  writeFileSync(join(out, 'wrangler.json'), JSON.stringify(cfg, null, 2) + '\n')
  const count = (d) => readdirSync(d, { recursive: true }).filter((f) => statSync(join(d, f)).isFile()).length
  console.log(`${w.name}: ${count(pub)} file tĩnh${ROUTES ? ` · route ${w.domain}/*` : ''}`)
}
console.log(`room module: ${roomGames.map((g) => g.id).join(', ') || '(không có)'} · playable: ${playable.length} game`)
