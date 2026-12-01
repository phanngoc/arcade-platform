// Kinh tế castle — bản D1 của packages/services/src/castle/index.ts.
// Postgres dùng advisory lock theo người chơi; ở đây dùng compare-and-swap trên cột `rev`
// của castle_profiles: mọi thay đổi của một lượt ghi đi chung một db.batch() (atomic),
// câu đầu tiên huỷ cả batch nếu có request khác đã ghi chen (rev đổi) -> chạy lại.
import {
  UNITS, isUnit, MAX_UNIT_LEVEL, upgradeCost, addXp, unlocks, xpToNext, matchReward, progressQuests,
  LEVEL_UP_GOLD, FREE_COSMETIC_LEVELS, MAX_REWARDED_PER_DAY, MIN_DURATION_MS, FIRST_WINS_PER_DAY,
  PASS_FREE_DAILY, PASS_PLUS_DAILY_GOLD, loadout, type Unit, type Reward, type QuestState,
} from '../../../services/src/castle/economy.ts'
import {
  type Ctx, type Env, badRequest, forbidden, conflict, nowIso, vnDay, parseJson, casFail, withRetry,
} from '../util.ts'

export const CASTLE_GAME_ID = 'castle'

export type Profile = {
  player_id: string; gold: number; cards: Record<string, number>; units: Record<string, number>
  level: number; xp: number; best_stage: number; pass_until: string | null; pass_claimed_day: string | null
  quest_day: string | null; quests: Partial<QuestState>; rev: number
}

type Raw = Omit<Profile, 'cards' | 'units' | 'quests'> & { cards: string; units: string; quests: string }

export async function loadProfile(db: D1Database, playerId: string): Promise<Profile> {
  await db.prepare('insert into castle_profiles (player_id) values (?) on conflict do nothing').bind(playerId).run()
  const r = (await db.prepare('select * from castle_profiles where player_id = ?').bind(playerId).first<Raw>())!
  return { ...r, cards: parseJson(r.cards, {}), units: parseJson(r.units, {}), quests: parseJson(r.quests, {}) }
}

/** Gom các câu lệnh của một lượt ghi; commit() chạy tất cả atomic, kèm CAS trên rev. */
export class Tx {
  db: D1Database
  p: Profile
  stmts: D1PreparedStatement[] = []
  constructor(db: D1Database, p: Profile) { this.db = db; this.p = p }
  push(s: D1PreparedStatement) { this.stmts.push(s) }
  async commit(extraFirst: D1PreparedStatement[] = []) {
    const p = this.p
    await this.db.batch([
      casFail(this.db, '(select rev from castle_profiles where player_id = ?) <> ?', p.player_id, p.rev),
      ...extraFirst,
      this.db.prepare(`update castle_profiles set gold = ?, cards = ?, units = ?, level = ?, xp = ?, best_stage = ?,
          pass_until = ?, pass_claimed_day = ?, quest_day = ?, quests = ?, rev = rev + 1, updated_at = ? where player_id = ?`)
        .bind(p.gold, JSON.stringify(p.cards), JSON.stringify(p.units), p.level, p.xp, p.best_stage,
          p.pass_until, p.pass_claimed_day, p.quest_day, JSON.stringify(p.quests), nowIso(), p.player_id),
      ...this.stmts,
    ])
  }
}

export function entitle(tx: Tx, playerId: string, sku: string, source: string, expires: string | null = null) {
  tx.push(tx.db.prepare('insert into entitlements (player_id, sku, source, expires_at) values (?, ?, ?, ?) on conflict do nothing')
    .bind(playerId, sku, source, expires))
}

/** Cộng vàng/thẻ/XP, xử lý lên cấp (300 vàng + cosmetic free ở 5/10/…). */
export function grant(tx: Tx, r: Reward, cardUnit?: Unit | null): number[] {
  const p = tx.p
  const cards = { ...p.cards }
  if (r.cards && cardUnit) cards[cardUnit] = (cards[cardUnit] ?? 0) + r.cards
  const x = addXp(p.level, p.xp, r.xp)
  p.gold = p.gold + r.gold + x.gained.length * LEVEL_UP_GOLD
  for (const lv of x.gained) {
    if (FREE_COSMETIC_LEVELS.includes(lv)) entitle(tx, p.player_id, 'castle.free.lvl' + lv, 'level:' + lv)
  }
  Object.assign(p, { cards, level: x.level, xp: x.xp })
  return x.gained
}

async function firstWinsToday(db: D1Database, playerId: string, day: string) {
  const r = await db.prepare('select count(*) as n from castle_matches where player_id = ? and day = ? and won = 1 and rewarded = 1')
    .bind(playerId, day).first<{ n: number }>()
  return Math.min(r?.n ?? 0, FIRST_WINS_PER_DAY)
}

export async function view(db: D1Database, p: Profile) {
  const day = vnDay()
  const now = nowIso()
  const ents = await db.prepare(`select distinct sku from entitlements where player_id = ? and sku like 'castle.%'
      and (expires_at is null or expires_at > ?) order by sku`).bind(p.player_id, now).all<{ sku: string }>()
  const passActive = !!p.pass_until && p.pass_until > now
  const q = p.quest_day === day ? p.quests : {}
  return {
    gold: p.gold,
    cards: Object.fromEntries(UNITS.map((u) => [u, p.cards[u] ?? 0])),
    units: Object.fromEntries(UNITS.map((u) => [u, p.units[u] ?? 1])),
    xp: p.xp, level: p.level,
    nextLevelXp: p.level >= 30 ? null : xpToNext(p.level),
    unlocks: unlocks(p.level),
    firstWinsToday: await firstWinsToday(db, p.player_id, day),
    quests: { played: q.played ?? 0, won: q.won ?? 0, done: q.done ?? [] },
    passClaimedToday: p.pass_claimed_day === day,
    entitlements: ents.results.map((e) => e.sku),
    pass: { active: passActive, until: passActive ? p.pass_until : null },
  }
}

function requireCastle(c: Ctx) {
  if (c.actor.gameId !== CASTLE_GAME_ID) throw forbidden('WRONG_GAME', 'token không phải của castle')
}

export async function profile(c: Ctx) {
  requireCastle(c)
  return view(c.env.DB, await loadProfile(c.env.DB, c.actor.playerId))
}

export async function getLoadout(c: Ctx) {
  requireCastle(c)
  const mode = c.url.searchParams.get('mode') === 'standard' ? 'standard' : 'campaign'
  return loadout(mode, (await loadProfile(c.env.DB, c.actor.playerId)).units as Partial<Record<Unit, number>>)
}

export async function match(c: Ctx) {
  requireCastle(c)
  const b = (await c.body()) as { matchId?: unknown; mode?: unknown; stage?: unknown; won?: unknown; durationMs?: unknown; cardUnit?: unknown }
  if (typeof b.matchId !== 'string' || !/^[\w-]{8,64}$/.test(b.matchId)) throw badRequest('MATCH_ID_INVALID')
  if (b.mode !== 'campaign' && b.mode !== 'standard') throw badRequest('MODE_INVALID')
  if (typeof b.won !== 'boolean') throw badRequest('WON_REQUIRED')
  const durationMs = Number(b.durationMs)
  if (!Number.isFinite(durationMs) || durationMs < MIN_DURATION_MS) throw badRequest('MATCH_TOO_SHORT', `< ${MIN_DURATION_MS}ms`)
  const stage = b.mode === 'campaign' ? Number(b.stage) : 0
  if (b.mode === 'campaign' && (!Number.isInteger(stage) || stage < 1 || stage > 20)) throw badRequest('STAGE_INVALID')
  const cardUnit = isUnit(b.cardUnit) ? b.cardUnit : null
  if (!cardUnit) throw badRequest('CARD_UNIT_INVALID', `một trong ${UNITS.join(',')}`)
  const { playerId } = c.actor
  const mode = b.mode, won = b.won, matchId = b.matchId
  const db = c.env.DB

  return withRetry(async () => {
    const p = await loadProfile(db, playerId)
    if (mode === 'standard' && p.level < 3) throw forbidden('LOCKED', 'Đấu Chuẩn mở ở cấp 3')
    if (await db.prepare('select 1 from castle_matches where match_id = ?').bind(matchId).first()) throw conflict('MATCH_DUPLICATE')
    const day = vnDay()
    const cnt = await db.prepare('select count(*) as n from castle_matches where player_id = ? and day = ? and rewarded = 1')
      .bind(playerId, day).first<{ n: number }>()
    const rewarded = (cnt?.n ?? 0) < MAX_REWARDED_PER_DAY
    const tx = new Tx(db, p)
    let reward: Reward = { gold: 0, cards: 0, xp: 0 }
    let questsDone: string[] = []
    if (rewarded) {
      reward = matchReward({ won, mode, stage, firstWinsToday: await firstWinsToday(db, playerId, day), bestStage: p.best_stage })
      if (p.level >= 2) {
        const cur: QuestState = p.quest_day === day
          ? { played: p.quests.played ?? 0, won: p.quests.won ?? 0, done: p.quests.done ?? [] }
          : { played: 0, won: 0, done: [] }
        const q = progressQuests(cur, won)
        questsDone = q.completed
        reward = { gold: reward.gold + q.reward.gold, cards: reward.cards + q.reward.cards, xp: reward.xp + q.reward.xp }
        Object.assign(p, { quest_day: day, quests: q.state })
      }
      if (won && mode === 'campaign' && stage > p.best_stage) p.best_stage = stage
    }
    const levelUps = grant(tx, reward, cardUnit)
    // Ghi trận trước update profile: match_id trùng (2 request cùng lúc) -> lỗi PK -> rollback cả lượt.
    try {
      await tx.commit([db.prepare(`insert into castle_matches (match_id, player_id, mode, stage, won, duration_ms, rewarded, reward, day)
        values (?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(matchId, playerId, mode, stage, won ? 1 : 0, Math.trunc(durationMs),
        rewarded ? 1 : 0, JSON.stringify(reward), day)])
    } catch (e) {
      if (/UNIQUE|PRIMARY KEY/i.test(String(e))) throw conflict('MATCH_DUPLICATE')
      throw e
    }
    p.rev++
    return { reward, rewarded, questsDone, levelUps, profile: await view(db, p) }
  })
}

export async function upgrade(c: Ctx) {
  requireCastle(c)
  const unit = ((await c.body()) as { unit?: unknown }).unit
  if (!isUnit(unit)) throw badRequest('UNIT_INVALID')
  const db = c.env.DB
  return withRetry(async () => {
    const p = await loadProfile(db, c.actor.playerId)
    const lvl = p.units[unit] ?? 1
    if (lvl >= MAX_UNIT_LEVEL) throw conflict('MAX_LEVEL')
    const cost = upgradeCost(lvl + 1)
    const haveCards = p.cards[unit] ?? 0
    if (p.gold < cost.gold || haveCards < cost.cards) throw conflict('NOT_ENOUGH', `cần ${cost.gold} vàng + ${cost.cards} thẻ`)
    p.cards = { ...p.cards, [unit]: haveCards - cost.cards }
    p.units = { ...p.units, [unit]: lvl + 1 }
    p.gold -= cost.gold
    const tx = new Tx(db, p)
    grant(tx, { gold: 0, cards: 0, xp: cost.xp })
    await tx.commit()
    p.rev++
    return { profile: await view(db, p) }
  })
}

export async function passClaim(c: Ctx) {
  requireCastle(c)
  const unit = ((await c.body()) as { unit?: unknown }).unit
  if (!isUnit(unit)) throw badRequest('UNIT_INVALID')
  const db = c.env.DB
  return withRetry(async () => {
    const p = await loadProfile(db, c.actor.playerId)
    const day = vnDay()
    if (p.pass_claimed_day === day) throw conflict('ALREADY_CLAIMED')
    const plus = !!p.pass_until && p.pass_until > nowIso()
    const reward = { gold: PASS_FREE_DAILY.gold + (plus ? PASS_PLUS_DAILY_GOLD : 0), cards: PASS_FREE_DAILY.cards, xp: 0 }
    p.pass_claimed_day = day
    const tx = new Tx(db, p)
    grant(tx, reward, unit)
    await tx.commit()
    p.rev++
    return { reward, plus, profile: await view(db, p) }
  })
}

/** Bảng 'standard': điểm phải gắn với một trận Đấu Chuẩn của chính người chơi. */
export async function assertStandardMatch(env: Env, playerId: string, matchId: unknown): Promise<void> {
  if (typeof matchId !== 'string') throw badRequest('MATCH_ID_REQUIRED', 'bảng standard cần matchId của trận Đấu Chuẩn')
  const m = await env.DB.prepare('select mode from castle_matches where match_id = ? and player_id = ?')
    .bind(matchId, playerId).first<{ mode: string }>()
  if (!m) throw badRequest('MATCH_NOT_FOUND')
  if (m.mode !== 'standard') throw badRequest('MODE_NOT_STANDARD', 'bảng standard chỉ nhận điểm từ Đấu Chuẩn')
}
