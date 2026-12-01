// TỰ SINH bởi packages/cloud/build.mjs — đừng sửa tay.
/* eslint-disable */
export const ROOM_FACTORIES = {
  "castle": function () {
    var module = { exports: {} }; var exports = module.exports;
/* TỰ SINH bởi server/build-room.js — đừng sửa tay. */
var CastleRules = (function () { var module = { exports: {} }; var self = undefined;
/* rules.js — luật thuần của Castle Busters (không DOM), dùng chung cho game.js
   (script tag → window.CastleRules) và test (require). BRAINSTORM #1, 04/11/2026. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.CastleRules = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var R = {
    ROUND: 60, ENERGY_MAX: 10, ENERGY_REGEN: 1.05, START_ENERGY: 4,
    FINAL_SECS: 15, FINAL_MULT: 2,          // 15s cuối: năng lượng x2
    OT_SECS: 20, OT_MULT: 3,                // hiệp phụ 20s, năng lượng x3
    NEAR_TIE_BRICKS: 1,                     // chênh <= 1 viên lúc hết giờ ⇒ hiệp phụ
    WIN_BONUS: 300, KO_PER_SEC: 10, LOSS_DAILY_FACTOR: 0.5
  };

  // Năng lượng/giây — AI và người chơi dùng CÙNG hàm (không còn +25% cho AI).
  R.energyRate = function (timeLeft, overtime) {
    if (overtime) return R.ENERGY_REGEN * R.OT_MULT;
    return timeLeft <= R.FINAL_SECS ? R.ENERGY_REGEN * R.FINAL_MULT : R.ENERGY_REGEN;
  };

  // Hết 60s: 'win' | 'lose' | 'overtime'. bricksL/R = số gạch còn lại.
  R.resolveTimeUp = function (bricksL, bricksR) {
    if (Math.abs(bricksL - bricksR) <= R.NEAR_TIE_BRICKS) return 'overtime';
    return bricksL > bricksR ? 'win' : 'lose';
  };

  // Trong hiệp phụ, mỗi frame. o = { lostL, lostR (gạch mất từ đầu hiệp phụ),
  // bricksL, bricksR, hpSumL, hpSumR (tổng máu gạch còn lại), timeLeft }.
  // Mất gạch trước là thua; hết giờ: ít gạch hơn thua, rồi ít máu gạch hơn thua,
  // bằng hết thì người chơi (bên thủ nhà) thắng — không còn hòa.
  R.resolveOvertime = function (o) {
    if (o.lostL > 0 || o.lostR > 0) {
      if (o.lostL !== o.lostR) return o.lostL > o.lostR ? 'lose' : 'win';
      // cùng frame mất bằng nhau: rơi xuống so tiếp như hết giờ
      if (o.timeLeft > 0) return null;
    }
    if (o.timeLeft > 0) return null;
    if (o.bricksL !== o.bricksR) return o.bricksL > o.bricksR ? 'win' : 'lose';
    if (o.hpSumL !== o.hpSumR) return o.hpSumL > o.hpSumR ? 'win' : 'lose';
    return 'win';
  };

  // Điểm cuối trận. ko = lâu đài địch về 0 trước khi hết giờ.
  R.finalScore = function (base, result, timeLeft, ko) {
    var s = base;
    if (result === 'win') {
      s += R.WIN_BONUS;
      if (ko) s += R.KO_PER_SEC * Math.ceil(Math.max(0, timeLeft));
    }
    return s;
  };
  // Bảng daily: thua chỉ tính một nửa. Bảng alltime giữ nguyên điểm.
  R.dailyScore = function (score, result) {
    return result === 'lose' ? Math.floor(score * R.LOSS_DAILY_FACTOR) : score;
  };

  // Độ khó trơn 1→20 (trước đây kẹp ở màn 10 ⇒ 10–20 như nhau).
  R.skill = function (level) { return Math.min(1, Math.max(0, (level - 1) / 19)); };

  // Khắc chế: lính của người chơi → lính AI nên ra.
  R.COUNTER = { rusher: 'knight', knight: 'archer', archer: 'rusher', bomber: 'rusher', giant: 'archer' };

  // AI chọn lính. threat = loại lính người chơi gần lâu đài AI nhất (hoặc null).
  // Xác suất khắc chế tăng theo skill; còn lại chọn ngẫu nhiên trong số đủ tiền.
  // Trả về { pick } hoặc { wait: true } (để dành năng lượng cho lính khắc chế).
  R.aiPick = function (opts, energy, threat, skill, costs, rnd) {
    rnd = rnd || Math.random;
    var counter = threat ? R.COUNTER[threat] : null;
    if (counter && rnd() < 0.25 + 0.7 * skill) {
      if (costs[counter] <= energy) return { pick: counter };
      if (rnd() < skill) return { wait: true };
    }
    var aff = opts.filter(function (k) { return costs[k] <= energy; });
    if (!aff.length) return { wait: true };
    return { pick: aff[Math.floor(rnd() * aff.length)] };
  };

  // ---- Tiến trình (design §2.2–§2.3; CONTRACT.md) ----
  R.UNIT_LVL_MIN = 1; R.UNIT_LVL_MAX = 9; R.STANDARD_LVL = 5;
  R.UNITS = ['rusher', 'knight', 'archer', 'bomber', 'giant'];
  function lvlClamp(l) { l = Math.floor(Number(l) || 1); return l < 1 ? 1 : l > 9 ? 9 : l; }
  R.unitLevel = lvlClamp;
  // Hệ số máu & sát thương. Chi phí/tốc độ KHÔNG đổi.
  R.statMult = function (lvl) { return Math.round((1 + 0.04 * (lvlClamp(lvl) - 1)) * 10000) / 10000; };
  // Chỉ số hiệu dụng của 1 quân ở cấp lvl: chỉ hp & dmg nhân hệ số.
  R.scaleUnit = function (base, lvl) {
    var m = R.statMult(lvl), o = {};
    for (var k in base) o[k] = base[k];
    o.hp = base.hp * m; o.dmg = base.dmg * m; o.lvl = lvlClamp(lvl);
    return o;
  };
  // AI màn chiến dịch m dùng quân cấp min(9, 1 + floor((m-1)/2.5)).
  R.aiUnitLevel = function (stage) { return Math.min(9, 1 + Math.floor((Math.max(1, stage | 0) - 1) / 2.5)); };
  // Bảng cấp quân cho 1 trận. mode 'standard' ⇒ MỌI quân cả 2 bên = 5, bỏ qua cấp sở hữu.
  R.matchLevels = function (mode, owned, stage) {
    var L = {}, E = {};
    R.UNITS.forEach(function (u) {
      if (mode === 'standard') { L[u] = R.STANDARD_LVL; E[u] = R.STANDARD_LVL; }
      else { L[u] = lvlClamp(owned && owned[u]); E[u] = R.aiUnitLevel(stage); }
    });
    return { L: L, R: E };
  };
  // Bảng xếp hạng theo mode: standard chỉ nộp vào 'standard'; chiến dịch giữ daily/alltime.
  R.boardsFor = function (mode) { return mode === 'standard' ? ['standard'] : ['alltime', 'daily']; };
  // Chi phí nâng cấp lên cấp `to` (2..9) — §2.3, chỉ để HIỂN THỊ; server quyết.
  R.UPGRADE = { 2: [2, 50, 4], 3: [4, 150, 10], 4: [10, 400, 25], 5: [20, 1000, 50], 6: [50, 2000, 100], 7: [100, 4000, 200], 8: [200, 8000, 400], 9: [400, 15000, 600] };
  R.upgradeCost = function (to) { var c = R.UPGRADE[to]; return c ? { cards: c[0], gold: c[1], xp: c[2] } : null; };
  R.xpToNext = function (n) { return 100 + 40 * n; };

  // ---- Hình lâu đài + skin (chỉ đổi MÀU, không đổi số gạch/hitbox) ----
  R.CASTLE_HEIGHTS = [4, 6, 8, 6, 4];
  R.SKINS = {
    default:  { name: 'Đá Xám', sku: null, L: [120, 150, 200], R: [200, 130, 120], mortar: 'rgba(255,255,255,.10)', pattern: 'plain' },
    ice:      { name: 'Gạch Băng', sku: 'castle.skin.ice', L: [150, 215, 245], R: [150, 215, 245], mortar: 'rgba(255,255,255,.35)', pattern: 'ice' },
    redstone: { name: 'Đá Đỏ', sku: 'castle.skin.redstone', L: [178, 58, 48], R: [178, 58, 48], mortar: 'rgba(255,200,150,.18)', pattern: 'redstone' },
    bamboo:   { name: 'Tre Làng', sku: 'castle.skin.bamboo', L: [150, 180, 70], R: [150, 180, 70], mortar: 'rgba(60,80,20,.35)', pattern: 'bamboo' }
  };
  R.skinFor = function (id) { return R.SKINS[id] || R.SKINS.default; };
  // Skin dùng được: default + skin có entitlement (sku).
  R.ownedSkins = function (entitlements) {
    var e = entitlements || [];
    return Object.keys(R.SKINS).filter(function (id) { var s = R.SKINS[id]; return !s.sku || e.indexOf(s.sku) >= 0; });
  };
  // Lâu đài thuần (không DOM) — skin chỉ gắn nhãn, KHÔNG tham gia số gạch.
  R.castleSpec = function (skinId, brickHp) {
    var cols = R.CASTLE_HEIGHTS.map(function (h) { return { bricks: h, hp: brickHp || 2 }; });
    return { skin: R.SKINS[skinId] ? skinId : 'default', cols: cols, total: R.CASTLE_HEIGHTS.reduce(function (a, b) { return a + b; }, 0) };
  };
  R.SHOP_LABEL = { cosmetic: '🎨 Trang trí', boost: '⏩ Tăng tốc', 'cosmetic+boost': '🎨 + ⏩' };
  R.shopLabel = function (kind) { return R.SHOP_LABEL[kind] || kind; };
  return R;
});

return module.exports; })();
var CastleSim = (function () { var module = { exports: {} }; var self = undefined;
/* sim.js — mô phỏng trận PvP của Castle Busters, KHÔNG DOM, chạy trên server
   (room module, 30Hz) và trong test. Thế giới có kích thước CỐ ĐỊNH để hai người
   chơi trên hai màn hình khác nhau thấy cùng một trận; client tự co giãn + lật.

   Hai bên đối xứng hoàn toàn: 'L' và 'R'. Không có điểm/combo (đó là chuyện
   của chế độ đấu máy), chỉ có thắng/thua.

   Luật lấy từ game.js (chế độ đấu máy) — cùng hằng số, cùng công thức đạn
   vòng cung, cùng hành vi lính. Khác biệt có chủ ý:
   - gạch rơi tức thời (client tự vẽ cảnh rơi), không mô phỏng vy của gạch;
   - mọi quân hai bên ép cấp chuẩn (5) như Đấu Chuẩn — không pay-to-win;
   - hoà tuyệt đối ở hiệp phụ là HOÀ, không ưu tiên bên nào.

   Mọi thứ người xem cần biết mà không suy ra được từ state (gạch vỡ, đạn bắn,
   lính chết) được đẩy vào `events` để room module broadcast. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory;
  else root.CastleSim = factory;
})(typeof self !== 'undefined' ? self : this, function (RULES) {
  'use strict';

  var WORLD = { W: 400, H: 720 };
  WORLD.gy = WORLD.H - 144;                // = H - clamp(round(H*.2),140,210)
  WORLD.bw = 22;                           // = clamp(round(W*.055),16,30)
  WORLD.bh = 16;                           // = round(bw*.72)
  WORLD.margin = 12;                       // = max(10, W*.03)

  var GRAV = 1500, CANNON_CD = 0.9, CANNON_DMG = 3, BRICK_HP = 2;
  var UNIT_TYPES = {
    rusher: { cost: 2, hp: 6, dmg: 1, atkCd: 0.4, speed: 132, range: 20, kind: 'melee', r: 12 },
    knight: { cost: 2, hp: 12, dmg: 2, atkCd: 0.5, speed: 76, range: 20, kind: 'melee', r: 13 },
    archer: { cost: 3, hp: 8, dmg: 1, atkCd: 0.75, speed: 64, range: 150, kind: 'ranged', r: 12 },
    bomber: { cost: 4, hp: 8, dmg: 3, atkCd: 1.5, speed: 52, range: 250, kind: 'artillery', r: 14 },
    giant:  { cost: 5, hp: 42, dmg: 3, atkCd: 0.95, speed: 44, range: 24, kind: 'melee', r: 20 }
  };
  var MAX_UNITS_PER_SIDE = 24;             // chặn spam làm phồng state/CPU

  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function other(s) { return s === 'L' ? 'R' : 'L'; }

  function buildCastle(side) {
    var W = WORLD.W, bw = WORLD.bw, m = WORLD.margin;
    var cols = RULES.CASTLE_HEIGHTS.map(function (h, i) {
      var hp = []; for (var k = 0; k < h; k++) hp.push(BRICK_HP);
      return { x: side === 'L' ? m + i * bw : W - m - bw - i * bw, hp: hp };
    });
    var total = RULES.CASTLE_HEIGHTS.reduce(function (a, b) { return a + b; }, 0);
    var n = cols.length;
    return {
      side: side, cols: cols, total: total,
      innerEdge: side === 'L' ? cols[n - 1].x + bw : cols[n - 1].x,
      cannon: { x: side === 'L' ? cols[0].x + bw : cols[0].x, y: WORLD.gy - 8 * WORLD.bh - 6 }
    };
  }

  function create(opts) {
    opts = opts || {};
    var lv = RULES.matchLevels('standard', null, 1);
    var s = {
      time: RULES.ROUND, overtime: false, finalRush: false, otStart: null, over: false, result: null,
      side: {
        L: { energy: RULES.START_ENERGY, cd: 0, castle: buildCastle('L'), lv: lv.L },
        R: { energy: RULES.START_ENERGY, cd: 0, castle: buildCastle('R'), lv: lv.R }
      },
      units: [], balls: [], arrows: [], nextId: 1,
      rnd: opts.rnd || Math.random,
      events: []
    };
    return s;
  }

  function ev(s, n, d) { s.events.push([n, d]); }
  function r1(v) { return Math.round(v * 10) / 10; }

  // ---- gạch ----
  function brickY(j) { return WORLD.gy - (j + 1) * WORLD.bh; }
  function bricks(c) { var n = 0; for (var i = 0; i < c.cols.length; i++) n += c.cols[i].hp.length; return n; }
  function hpSum(c) { var n = 0; for (var i = 0; i < c.cols.length; i++) for (var j = 0; j < c.cols[i].hp.length; j++) n += c.cols[i].hp[j]; return n; }
  function castleHP(c) { return bricks(c) / c.total; }

  function damageArea(s, c, hx, hy, dmg, radius) {
    var destroyed = 0, touched = 0, bw = WORLD.bw, bh = WORLD.bh;
    for (var i = 0; i < c.cols.length; i++) {
      var col = c.cols[i];
      for (var j = col.hp.length - 1; j >= 0; j--) {
        var dx = col.x + bw / 2 - hx, dy = brickY(j) + bh / 2 - hy;
        if (dx * dx + dy * dy <= radius * radius) {
          col.hp[j] -= dmg; touched++;
          if (col.hp[j] <= 0) { col.hp.splice(j, 1); destroyed++; ev(s, 'brk', { s: c.side, c: i, j: j }); }
        }
      }
    }
    return { destroyed: destroyed, touched: touched };
  }
  function damageColumnBase(s, c, ci, dmg) {
    var col = c.cols[ci];
    if (!col || !col.hp.length) return;
    col.hp[0] -= dmg;
    if (col.hp[0] <= 0) { col.hp.splice(0, 1); ev(s, 'brk', { s: c.side, c: ci, j: 0 }); }
  }
  // Cột còn gạch gần địch nhất. Cả hai lâu đài xếp cột từ NGOÀI vào TRONG
  // (chỉ số n-1 luôn sát giữa sân), nên hai bên dùng chung một vòng lặp.
  function frontColumn(c) {
    for (var j = c.cols.length - 1; j >= 0; j--) if (c.cols[j].hp.length) return j;
    return -1;
  }
  function frontX(c, fi) {
    if (fi < 0) return c.side === 'R' ? WORLD.W : 0;
    return c.side === 'R' ? c.cols[fi].x : c.cols[fi].x + WORLD.bw;
  }

  // ---- hành động của người chơi ----
  function deploy(s, side, type) {
    if (s.over) return false;
    if (!Object.prototype.hasOwnProperty.call(UNIT_TYPES, type)) return false;   // chặn '__proto__', 'toString'…
    var base = UNIT_TYPES[type], me = s.side[side === 'L' || side === 'R' ? side : ''];
    if (!base || !me) return false;
    if (me.energy < base.cost) return false;
    var n = 0; for (var i = 0; i < s.units.length; i++) if (s.units[i].side === side) n++;
    if (n >= MAX_UNITS_PER_SIDE) return false;
    me.energy -= base.cost;
    var t = RULES.scaleUnit(base, me.lv[type]);
    var x = side === 'L' ? me.castle.innerEdge + 8 : me.castle.innerEdge - 8;
    var u = { id: s.nextId++, side: side, type: type, t: t, x: x, y: WORLD.gy - t.r, hp: t.hp, hpMax: t.hp,
      dir: side === 'L' ? 1 : -1, cd: 0, atk: 0 };
    s.units.push(u);
    ev(s, 'dep', { id: u.id, s: side, k: type });
    return true;
  }

  // Ngắm vào nửa sân địch. (tx,ty) là toạ độ thế giới chưa lật.
  function fire(s, side, tx, ty) {
    if (s.over) return false;
    var me = s.side[side === 'L' || side === 'R' ? side : ''];
    if (!me || me.cd > 0) return false;
    if (typeof tx !== 'number' || typeof ty !== 'number' || !isFinite(tx) || !isFinite(ty)) return false;
    var W = WORLD.W;
    if (side === 'L' ? tx < W * 0.4 : tx > W * 0.6) return false;
    var src = me.castle.cannon;
    tx = clamp(tx, WORLD.bw, W - WORLD.bw); ty = clamp(ty, 10, WORLD.gy);
    var T = clamp(Math.abs(tx - src.x) / 360, 0.55, 1.5);
    var vx = (tx - src.x) / T, vy = (ty - src.y - 0.5 * GRAV * T * T) / T;
    var b = { id: s.nextId++, side: side, kind: 'cannon', x: src.x, y: src.y, vx: vx, vy: vy,
      r: Math.max(8, WORLD.bh * 0.5), dmg: CANNON_DMG, life: 4 };
    s.balls.push(b);
    me.cd = CANNON_CD;
    ev(s, 'shot', { id: b.id, s: side, k: 'cannon', x: r1(b.x), y: r1(b.y), vx: r1(vx), vy: r1(vy), r: b.r });
    return true;
  }

  function lobBomb(s, un, tx, ty) {
    var T = clamp(Math.abs(tx - un.x) / 300, 0.5, 1.3);
    var y0 = un.y - un.t.r;
    var vx = (tx - un.x) / T, vy = (ty - y0 - 0.5 * GRAV * T * T) / T;
    var b = { id: s.nextId++, side: un.side, kind: 'bomb', x: un.x, y: y0, vx: vx, vy: vy,
      r: Math.max(6, WORLD.bh * 0.38), dmg: un.t.dmg, life: 3 };
    s.balls.push(b);
    ev(s, 'shot', { id: b.id, s: un.side, k: 'bomb', x: r1(b.x), y: r1(b.y), vx: r1(vx), vy: r1(vy), r: b.r });
  }
  function shootArrow(s, un, tx, ty, atCastle) {
    var T = atCastle ? clamp(Math.abs(tx - un.x) / 300, 0.35, 1.1) : 0.5;
    var y0 = un.y - un.t.r, g = GRAV * 0.35;
    var vx = (tx - un.x) / T, vy = (ty - un.y - 0.5 * g * T * T) / T;
    var a = { id: s.nextId++, side: un.side, x: un.x, y: y0, vx: vx, vy: vy, dmg: un.t.dmg, life: atCastle ? 2 : 1.5, targetUnit: !atCastle };
    s.arrows.push(a);
    ev(s, 'arw', { id: a.id, s: un.side, x: r1(a.x), y: r1(a.y), vx: r1(vx), vy: r1(vy) });
  }

  // ---- một bước ----
  function step(s, dt) {
    if (s.over) return;
    var gy = WORLD.gy, W = WORLD.W, bw = WORLD.bw;
    s.time = Math.max(0, s.time - dt);
    var rate = RULES.energyRate(s.time, s.overtime);
    ['L', 'R'].forEach(function (k) {
      var p = s.side[k];
      p.energy = Math.min(RULES.ENERGY_MAX, p.energy + rate * dt);
      p.cd = Math.max(0, p.cd - dt);
    });
    if (!s.overtime && !s.finalRush && s.time <= RULES.FINAL_SECS) { s.finalRush = true; ev(s, 'rush', {}); }

    // đạn đại bác + bom
    for (var i = s.balls.length - 1; i >= 0; i--) {
      var ball = s.balls[i], steps = 3, sdt = dt / steps, gone = false;
      for (var k = 0; k < steps && !gone; k++) {
        ball.vy += GRAV * sdt; ball.x += ball.vx * sdt; ball.y += ball.vy * sdt; ball.life -= sdt;
        var target = s.side[other(ball.side)].castle;
        var res = damageArea(s, target, ball.x, ball.y, ball.dmg, ball.r + bw * (ball.kind === 'bomb' ? 0.5 : 0.6));
        if (res.touched > 0) { ev(s, 'boom', { id: ball.id, x: r1(ball.x), y: r1(ball.y), hit: 1, big: ball.kind !== 'bomb' ? 1 : 0 }); gone = true; }
        else if (ball.y >= gy - 2) { ev(s, 'boom', { id: ball.id, x: r1(ball.x), y: gy, hit: 0, big: 0 }); gone = true; }
        else if (ball.x < -30 || ball.x > W + 30 || ball.life <= 0) { ev(s, 'boom', { id: ball.id, gone: 1 }); gone = true; }
      }
      if (gone) s.balls.splice(i, 1);
    }

    // lính
    for (var u = s.units.length - 1; u >= 0; u--) {
      var un = s.units[u];
      if (un.hp <= 0) { ev(s, 'die', { id: un.id }); s.units.splice(u, 1); continue; }
      un.cd = Math.max(0, un.cd - dt); un.mv = 0;
      var enemy = s.side[other(un.side)].castle;

      if (un.t.kind === 'artillery') {
        var afi = frontColumn(enemy), acx = frontX(enemy, afi);
        if (afi >= 0 && Math.abs(acx - un.x) <= un.t.range) {
          if (un.cd <= 0) {
            un.cd = un.t.atkCd; un.atk++;
            var acol = enemy.cols[afi];
            var ty2 = acol.hp.length ? brickY(acol.hp.length - 1) : gy - WORLD.bh;
            lobBomb(s, un, acol.x + bw / 2, ty2 + WORLD.bh / 2);
          }
        } else un.mv = un.dir * un.t.speed * dt;
        continue;
      }

      var foe = null, foeDist = 1e9;
      for (var v = 0; v < s.units.length; v++) {
        var o = s.units[v]; if (o.side === un.side || o.hp <= 0) continue;
        var d = (o.x - un.x) * un.dir;
        if (d >= -un.t.r && d < foeDist) { foeDist = d; foe = o; }
      }
      var reach = un.t.kind === 'ranged' ? un.t.range : (un.t.r + 14);
      if (foe && foeDist <= reach) {
        if (un.cd <= 0) {
          un.cd = un.t.atkCd; un.atk++;
          if (un.t.kind === 'ranged') shootArrow(s, un, foe.x, foe.y, false);
          else foe.pend = (foe.pend || 0) + un.t.dmg;
        }
      } else {
        var fi = frontColumn(enemy), cfx = frontX(enemy, fi);
        if (fi >= 0 && (cfx - un.x) * un.dir <= reach) {
          if (un.cd <= 0) {
            un.cd = un.t.atkCd; un.atk++;
            if (un.t.kind === 'ranged') {
              var col = enemy.cols[fi];
              shootArrow(s, un, col.x + bw / 2, col.hp.length ? brickY(col.hp.length - 1) + WORLD.bh / 2 : gy, true);
            } else damageColumnBase(s, enemy, fi, un.t.dmg);
          }
        } else un.mv = un.dir * un.t.speed * dt;
      }
    }

    // tên
    for (var a = s.arrows.length - 1; a >= 0; a--) {
      var ar = s.arrows[a], hit = false;
      ar.vy += GRAV * 0.35 * dt; ar.x += ar.vx * dt; ar.y += ar.vy * dt; ar.life -= dt;
      if (ar.targetUnit) {
        for (var w = 0; w < s.units.length; w++) {
          var tu = s.units[w]; if (tu.side === ar.side || tu.hp <= 0) continue;
          if (Math.abs(tu.x - ar.x) < tu.t.r && Math.abs(tu.y - ar.y) < tu.t.r) { tu.pend = (tu.pend || 0) + ar.dmg; hit = true; break; }
        }
      } else {
        var tc = s.side[other(ar.side)].castle;
        if (damageArea(s, tc, ar.x, ar.y, ar.dmg, bw * 0.5).touched > 0) hit = true;
      }
      if (hit || ar.y >= gy || ar.x < -20 || ar.x > W + 20 || ar.life <= 0) {
        ev(s, 'arx', { id: ar.id, hit: hit ? 1 : 0, x: r1(ar.x), y: r1(ar.y) });
        s.arrows.splice(a, 1);
      }
    }

    // Sát thương lên lính áp dụng SAU khi mọi lính đã hành động: xử lý tuần tự
    // mà trừ máu ngay thì bên được duyệt trước trong mảng luôn đánh trước — đấu
    // máy không sao, PvP thì đó là lợi thế vô hình cho một bên.
    // Cùng lý do, di chuyển cũng áp dụng sau: mọi lính "nhìn" cùng một ảnh vị trí đầu tick.
    for (var q = 0; q < s.units.length; q++) {
      var pu = s.units[q];
      if (pu.pend) { pu.hp -= pu.pend; pu.pend = 0; }
      if (pu.mv) { pu.x += pu.mv; pu.mv = 0; }
    }

    checkEnd(s);
  }

  // result: { win: 'L'|'R'|'draw', ko: bool }
  function finish(s, win, ko) {
    s.over = true; s.result = { win: win, ko: !!ko };
    ev(s, 'end', s.result);
  }
  function checkEnd(s) {
    var cL = s.side.L.castle, cR = s.side.R.castle;
    var bL = bricks(cL), bR = bricks(cR);
    if (bL === 0 && bR === 0) return finish(s, 'draw', true);
    if (bR === 0) return finish(s, 'L', true);
    if (bL === 0) return finish(s, 'R', true);
    if (s.overtime) {
      var hL = hpSum(cL), hR = hpSum(cR);
      // Hoà tuyệt đối khi hết giờ hiệp phụ: PvP thì không có "đội nhà".
      if (s.time <= 0 && bL === bR && hL === hR && (s.otStart.L - bL) === (s.otStart.R - bR)) return finish(s, 'draw', false);
      var r = RULES.resolveOvertime({ lostL: s.otStart.L - bL, lostR: s.otStart.R - bR, bricksL: bL, bricksR: bR,
        hpSumL: hL, hpSumR: hR, timeLeft: s.time });
      if (r) finish(s, r === 'win' ? 'L' : 'R', false);
    } else if (s.time <= 0) {
      var tr = RULES.resolveTimeUp(bL, bR);
      if (tr === 'overtime') {
        s.overtime = true; s.time = RULES.OT_SECS; s.otStart = { L: bL, R: bR };
        ev(s, 'ot', {});
      } else finish(s, tr === 'win' ? 'L' : 'R', false);
    }
  }

  // Bên thua bỏ trận (rớt mạng quá lâu / thoát): bên kia thắng.
  function forfeit(s, loser) { if (!s.over) finish(s, other(loser), false); s.result.forfeit = loser; }

  return {
    WORLD: WORLD, UNIT_TYPES: UNIT_TYPES, GRAV: GRAV, CANNON_CD: CANNON_CD, BRICK_HP: BRICK_HP,
    MAX_UNITS_PER_SIDE: MAX_UNITS_PER_SIDE,
    create: create, step: step, deploy: deploy, fire: fire, forfeit: forfeit,
    bricks: bricks, castleHP: castleHP, frontColumn: frontColumn, other: other
  };
});

return module.exports; })();
// ═══════════════════════════════════════════════════════════════════════════
// Arcade room module — Castle Busters Đấu Online 1v1 (server-authoritative).
//
// Ghép trận do platform lo (lệnh `quick`): người thứ nhất tạo phòng và chờ,
// người thứ hai được đưa vào đúng phòng đó. File này chỉ lo vòng đời trận:
//   wait (1 người) → count (3s) → play → over → (cả hai bấm đấu lại) → count …
//
// Thiết kế state cho diff rẻ (platform diff theo chỉ số mảng, 30Hz):
// - gạch: mỗi cột là MỘT chuỗi chữ số máu ("2212"), vỡ một viên = đổi một chuỗi;
// - lính: object theo id, chết = một op delete;
// - đạn/tên KHÔNG nằm trong state: quỹ đạo là parabol xác định, nên chỉ gửi sự
//   kiện bắn (vị trí + vận tốc) và sự kiện nổ — client tự bay mượt ở 60fps.
// ═══════════════════════════════════════════════════════════════════════════

var SIM = CastleSim(CastleRules);
var COUNTDOWN = 3;
var FORFEIT_SECS = 15;           // rớt mạng quá lâu giữa trận = xử thua
var game = null;                 // state mô phỏng — mỗi phòng một sandbox riêng
var seat = { L: null, R: null }; // playerId theo bên
var names = { L: null, R: null };
var offline = { L: 0, R: 0 };    // số giây mất kết nối liên tục
var rematch = { L: false, R: false };
var cnt = 0;
var acc = 0;                     // gom dt để gửi số thực ít chữ số

function sideOf(pid) { return seat.L === pid ? 'L' : seat.R === pid ? 'R' : null; }
function cleanName(n, side) {
  n = typeof n === 'string' ? n.replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 16) : '';
  return n || (side === 'L' ? 'Xanh' : 'Đỏ');
}
function r1(v) { return Math.round(v * 10) / 10; }

function castleWire(c) {
  return c.cols.map(function (col) { return col.hp.map(function (h) { return Math.max(1, Math.ceil(h)); }).join(''); });
}

function writeState(room) {
  var st = room.state;
  st.ph = room.state.ph;
  st.n = { L: names.L, R: names.R };
  st.id = { L: seat.L, R: seat.R };
  st.on = { L: !!seat.L && offline.L === 0, R: !!seat.R && offline.R === 0 };
  st.rm = { L: rematch.L, R: rematch.R };
  st.cnt = Math.ceil(cnt);
  if (!game) return;
  st.t = Math.ceil(game.time * 10) / 10;
  st.ot = game.overtime ? 1 : 0;
  st.fr = game.finalRush ? 1 : 0;
  st.e = { L: r1(game.side.L.energy), R: r1(game.side.R.energy) };
  st.cd = { L: r1(game.side.L.cd), R: r1(game.side.R.cd) };
  st.c = { L: castleWire(game.side.L.castle), R: castleWire(game.side.R.castle) };
  var u = {};
  for (var i = 0; i < game.units.length; i++) {
    var un = game.units[i];
    u[un.id] = { s: un.side, k: un.type, x: Math.round(un.x), hp: r1(Math.max(0, un.hp)), m: r1(un.hpMax), a: un.atk };
  }
  st.u = u;
  st.res = game.result ? { w: game.result.win, ko: game.result.ko ? 1 : 0, ff: game.result.forfeit || null } : null;
}

function flushEvents(room) {
  if (!game || !game.events.length) return;
  // Gộp cả tick thành MỘT broadcast: ít frame hơn, và client xử lý theo đúng thứ tự.
  room.broadcast('fx', game.events);
  game.events = [];
}

function startCountdown(room) {
  game = SIM.create();
  rematch = { L: false, R: false };
  cnt = COUNTDOWN;
  room.state.ph = 'count';
  room.lock();                               // đủ hai người: không ghép thêm ai
}

module.exports = {
  config: { tickRate: 30, maxPlayers: 2 },

  initialState: function () {
    return { v: 1, ph: 'wait', cnt: 0, n: { L: null, R: null }, id: { L: null, R: null },
      on: { L: false, R: false }, rm: { L: false, R: false }, res: null };
  },

  onJoin: function (room, p) {
    var side = sideOf(p.id);
    if (!side) side = !seat.L ? 'L' : !seat.R ? 'R' : null;
    if (!side) return;                          // platform đã chặn người thứ ba (maxPlayers 2)
    seat[side] = p.id; names[side] = cleanName(p.name, side); offline[side] = 0;
    if (seat.L && seat.R && room.state.ph === 'wait') startCountdown(room);
    writeState(room);
  },

  onLeave: function (room, p, reason) {
    var side = sideOf(p.id);
    if (!side) return;
    var ph = room.state.ph;
    if (ph === 'count' || ph === 'play') {
      SIM.forfeit(game, side);
      room.state.ph = 'over';
      flushEvents(room);
    }
    seat[side] = null; rematch[side] = false;
    if (room.state.ph === 'wait') room.unlock();
    writeState(room);
  },

  onMessage: function (room, p, type, d) {
    var side = sideOf(p.id);
    if (!side) return;
    d = d && typeof d === 'object' ? d : {};
    if (type === 'deploy') {
      if (room.state.ph === 'play' && typeof d.k === 'string') SIM.deploy(game, side, d.k);
    } else if (type === 'fire') {
      if (room.state.ph === 'play') SIM.fire(game, side, Number(d.x), Number(d.y));
    } else if (type === 'rematch') {
      if (room.state.ph !== 'over' || !seat.L || !seat.R) return;
      rematch[side] = true;
      if (rematch.L && rematch.R) startCountdown(room);
    } else if (type === 'emote') {
      var e = typeof d.e === 'string' ? d.e.slice(0, 4) : '';
      if (/^(gg|wow|lol|hi|angry)$/.test(e)) room.broadcast('emote', { s: side, e: e });
    }
    writeState(room);
  },

  onTick: function (room, dt) {
    var ph = room.state.ph;
    // mất kết nối: đếm giờ; giữa trận quá FORFEIT_SECS là xử thua
    var live = {};
    for (var i = 0; i < room.players.length; i++) live[room.players[i].id] = room.players[i].live;
    ['L', 'R'].forEach(function (s) {
      if (!seat[s]) { offline[s] = 0; return; }
      offline[s] = live[seat[s]] ? 0 : offline[s] + dt;
    });
    if (ph === 'count' || ph === 'play') {
      var gone = offline.L >= FORFEIT_SECS ? 'L' : offline.R >= FORFEIT_SECS ? 'R' : null;
      if (gone) { SIM.forfeit(game, gone); room.state.ph = 'over'; flushEvents(room); writeState(room); return; }
    }

    if (ph === 'count') {
      cnt -= dt;
      if (cnt <= 0) { cnt = 0; room.state.ph = 'play'; room.broadcast('go', {}); }
    } else if (ph === 'play') {
      SIM.step(game, dt);
      if (game.over) room.state.ph = 'over';
      flushEvents(room);
    }
    writeState(room);
  }
};

    ;return module.exports
  },
  "tank-battle": function () {
    var module = { exports: {} }; var exports = module.exports;
/* TỰ SINH bởi server/build-room.js — đừng sửa tay. */
'use strict';
/*
 * TANK BATTLE 90 - authoritative game engine (server side)
 * Original implementation. Grid-based tank combat, co-op vs AI, defend the base.
 *
 * Coordinate system:
 *   TILE = 16px terrain block. Field = 26x26 tiles = 416x416 logical px.
 *   Tanks are 32x32 (2x2 tiles). Movement is pixel-stepped with 8px turn-snap.
 */

const TILE = 16;
const COLS = 26;
const ROWS = 26;
const FIELD_W = COLS * TILE; // 416
const FIELD_H = ROWS * TILE;
const TANK = 32;
const TICK_HZ = 30;

// Tile types
const EMPTY = 0, BRICK = 1, STEEL = 2, WATER = 3, FOREST = 4, ICE = 5, BASE = 6, WALL = 9;

// Directions: 0=up 1=right 2=down 3=left
const DIR = [[0, -1], [1, 0], [0, 1], [-1, 0]];
const UP = 0, RIGHT = 1, DOWN = 2, LEFT = 3;

const PLAYER_COLORS = ['#f2d024', '#57c451', '#3fb7d6', '#e07b34']; // p1 yellow, p2 green, p3 cyan, p4 orange
const START_LIVES = 3;
// Enemy pressure scales with the squad (n = players in the room at stage start):
//   per stage: 20 + 6(n-1)  -> 20 / 26 / 32 / 38
//   on field:  min(8, 2+2n) -> 4 / 6 / 8 / 8
const ENEMIES_BASE = 20, ENEMIES_PER_EXTRA_PLAYER = 6;
const MAX_ACTIVE_CAP = 8;
function stageEnemyCount(n) { n = Math.max(1, n | 0); return ENEMIES_BASE + ENEMIES_PER_EXTRA_PLAYER * (n - 1); }
function maxActiveEnemies(n) { n = Math.max(1, n | 0); return Math.min(MAX_ACTIVE_CAP, 2 + 2 * n); }
// Spawn order (0-based) that carries a power-up: 3, 10, 17, 24, 31 … (solo: 3/10/17 as before)
function isBonusIndex(i) { return i % 7 === 3; }

// Friendly fire: a teammate's bullet stuns instead of killing.
const STUN_TICKS = 2 * TICK_HZ;

const ENEMY_TEMPLATE = {
  basic: { speed: 1, hp: 1, bulletSpeed: 4, score: 100, fireProb: 0.020, tclass: 0 },
  fast:  { speed: 2, hp: 1, bulletSpeed: 4, score: 200, fireProb: 0.020, tclass: 1 },
  power: { speed: 1, hp: 1, bulletSpeed: 6, score: 300, fireProb: 0.050, tclass: 2 },
  armor: { speed: 1, hp: 4, bulletSpeed: 4, score: 400, fireProb: 0.030, tclass: 3 },
};

const POWERUP_TYPES = ['star', 'grenade', 'clock', 'shovel', 'tank', 'helmet'];

// --- Stage maps authored at 13x13 "big tile" resolution, each cell -> 2x2 small tiles.
// . empty  B brick  S steel  W water  T forest  I ice  E base(eagle)
const MAPS = [
  [
    '.............',
    '.BB.BBBBB.BB.',
    '.BB.B...B.BB.',
    '.BB.B...B.BB.',
    '....B.W.B....',
    'BB.BB.W.BB.BB',
    'BS.S..W..S.SB',
    'BB.BB...BB.BB',
    '....B...B....',
    '.BB.BBBBB.BB.',
    '.BB.......BB.',
    '....B.B.B....',
    '.....BEB.....',
  ],
  [
    '.............',
    '.SSSS.SSSS...',
    '.S..B.B..S...',
    '.S..B.B..S.WW',
    '....B.B....WW',
    'BBB.....BBB..',
    '..B.SSS.B....',
    'BBB.....BBB..',
    '....B.B....II',
    '.S..B.B..S.II',
    '.S..B.B..S...',
    '.SSSS.SSSS...',
    '.....BEB.....',
  ],
  [
    '.............',
    '.B.B.B.B.B.B.',
    '.B.B.B.B.B.B.',
    '.............',
    'BB.BB.BB.BB.B',
    '..........B..',
    '.TT.SS.SS.TT.',
    '..B..........',
    'B.BB.BB.BB.BB',
    '.............',
    '.B.B.B.B.B.B.',
    '.B.B.B.B.B.B.',
    '.....BEB.....',
  ],
];

const CH2TILE = { '.': EMPTY, 'B': BRICK, 'S': STEEL, 'W': WATER, 'T': FOREST, 'I': ICE, 'E': BASE };

// Player spawn positions (logical px), flanking the base at the bottom.
const PLAYER_SPAWN = [
  { x: 128, y: 384 }, // slot 0
  { x: 256, y: 384 }, // slot 1
  { x: 64,  y: 384 }, // slot 2
  { x: 320, y: 384 }, // slot 3
];
// Enemy spawn points (top row): left, center, right.
const ENEMY_SPAWN = [{ x: 0, y: 0 }, { x: 192, y: 0 }, { x: 384, y: 0 }];

// Base occupies small tiles cols 12-13, rows 24-25. Center px for AI targeting.
const BASE_CX = 13 * TILE;
const BASE_CY = 25 * TILE;

function clone2d(a) { return a.map(r => r.slice()); }

function buildGrid(mapIdx) {
  const big = MAPS[mapIdx % MAPS.length];
  const grid = Array.from({ length: ROWS }, () => new Array(COLS).fill(EMPTY));
  for (let br = 0; br < 13; br++) {
    for (let bc = 0; bc < 13; bc++) {
      const t = CH2TILE[big[br][bc]] ?? EMPTY;
      // expand to 2x2
      for (let dy = 0; dy < 2; dy++)
        for (let dx = 0; dx < 2; dx++)
          grid[br * 2 + dy][bc * 2 + dx] = t;
    }
  }
  return grid;
}

function buildQueue(stage, count) {
  const q = [];
  for (let i = 0; i < count; i++) {
    const r = (i * 7 + stage * 3) % 10;
    let t;
    if (stage >= 3 && r < 2) t = 'armor';
    else if (r < 2) t = 'fast';
    else if (r < 4) t = 'power';
    else if (r >= 8) t = 'armor';
    else t = 'basic';
    q.push(t);
  }
  return q;
}

class Game {
  constructor() {
    this.idCounter = 1;
    this.tick = 0;
    this.players = new Map(); // slot -> player object
    this.status = 'lobby';    // lobby | playing | stageclear | gameover
    this.stage = 1;
    this.grid = buildGrid(0);
    this.tanks = [];
    this.bullets = [];
    this.powerups = [];
    this.effects = [];
    this.events = [];
    this.mapDelta = [];
    this.enemyQueue = [];
    this.spawnedCount = 0;
    this.spawnCooldown = 0;
    this.spawnPointIdx = 0;
    this.freezeUntil = 0;
    this.baseAlive = true;
    this.baseWalls = [];       // {c,r} tiles that are part of base defense
    this.baseSteelUntil = 0;
    this.stageClearAt = 0;
    this.maxActive = maxActiveEnemies(1);
    this.friendlyFire = true;  // room option, toggled from the waiting room
  }

  nextId() { return this.idCounter++; }
  emit(name) { this.events.push(name); }
  setTile(c, r, t) {
    if (c < 0 || r < 0 || c >= COLS || r >= ROWS) return;
    if (this.grid[r][c] === t) return;
    this.grid[r][c] = t;
    this.mapDelta.push({ x: c, y: r, t });
  }

  // ---- lobby / players ----
  addPlayer(name) {
    let slot = -1;
    for (let s = 0; s < 4; s++) if (![...this.players.values()].some(p => p.slot === s)) { slot = s; break; }
    if (slot === -1) return null; // full
    const p = {
      slot, name: name || `P${slot + 1}`, color: PLAYER_COLORS[slot],
      lives: START_LIVES, level: 0, score: 0,
      ctrl: { dir: DOWN, moving: false, fire: false },
      tankId: null, respawnAt: 0, connected: true,
    };
    this.players.set(slot, p);
    if (this.status === 'lobby') {
      this.status = 'waiting';                        // first player waits in the room lobby
    } else if (this.status === 'waiting') {
      if (this.players.size >= 2) this.startGame();   // 2nd player arriving auto-starts the match
    } else if (this.status === 'playing') {
      this.spawnPlayer(p, true);                      // late joiner drops into the running match
    }
    // (stageclear: the player is spawned on the next loadStage)
    return p;
  }

  removePlayer(slot) {
    const p = this.players.get(slot);
    if (!p) return;
    if (p.tankId != null) {
      const t = this.tanks.find(k => k.id === p.tankId);
      if (t) t.dead = true;
    }
    this.players.delete(slot);
    // if nobody left, drop back to lobby
    if (this.players.size === 0) { this.status = 'lobby'; }
  }

  startGame() {
    this.stage = 1;
    for (const p of this.players.values()) { p.lives = START_LIVES; p.level = 0; p.score = 0; }
    this.loadStage(this.stage);
  }

  restart() {
    this.startGame();
  }

  loadStage(stage) {
    this.grid = buildGrid((stage - 1) % MAPS.length);
    this.mapDelta = [];
    this.tanks = [];
    this.bullets = [];
    this.powerups = [];
    this.effects = [];
    // squad size is locked in at stage start; late joiners raise it next stage
    const n = this.players.size;
    this.enemyQueue = buildQueue(stage, stageEnemyCount(n));
    this.maxActive = maxActiveEnemies(n);
    this.spawnedCount = 0;
    this.spawnCooldown = TICK_HZ; // 1s before first enemy
    this.spawnPointIdx = 0;
    this.freezeUntil = 0;
    this.baseAlive = true;
    this.baseSteelUntil = 0;
    this.status = 'playing';
    // detect base defensive walls (bricks near the eagle) for the shovel power-up
    this.baseWalls = [];
    for (let r = 22; r <= 25; r++)
      for (let c = 10; c <= 15; c++)
        if (this.grid[r][c] === BRICK) this.baseWalls.push({ c, r });
    // spawn player tanks
    for (const p of this.players.values()) { p.tankId = null; if (p.lives > 0) this.spawnPlayer(p, true); }
  }

  spawnPlayer(p, shield) {
    const pos = PLAYER_SPAWN[p.slot];
    const t = this.makePlayerTank(p, pos.x, pos.y);
    if (shield) { t.spawnUntil = this.tick + Math.round(TICK_HZ * 1.0); t.shieldUntil = this.tick + Math.round(TICK_HZ * 3.0); }
    this.tanks.push(t);
    p.tankId = t.id;
  }

  makePlayerTank(p, x, y) {
    const lvl = p.level;
    return {
      id: this.nextId(), kind: 'player', slot: p.slot, color: p.color,
      x, y, w: TANK, h: TANK, dir: UP, moving: false, speed: 2,
      bulletSpeed: lvl >= 1 ? 8 : 6, maxBullets: lvl >= 2 ? 2 : 1,
      canDestroySteel: lvl >= 3, fireCooldown: 8, cooldown: 0,
      hp: 1, spawnUntil: 0, shieldUntil: 0, stunUntil: 0, dead: false, blocked: false,
    };
  }

  refreshPlayerTankStats(p) {
    const t = p.tankId != null ? this.tanks.find(k => k.id === p.tankId) : null;
    if (!t) return;
    t.bulletSpeed = p.level >= 1 ? 8 : 6;
    t.maxBullets = p.level >= 2 ? 2 : 1;
    t.canDestroySteel = p.level >= 3;
  }

  // ---- geometry ----
  tileAt(c, r) { if (c < 0 || r < 0 || c >= COLS || r >= ROWS) return WALL; return this.grid[r][c]; }
  solidForTank(t) { return t === BRICK || t === STEEL || t === WATER || t === BASE || t === WALL; }

  rectHitsSolidTiles(x, y, w, h) {
    const c0 = Math.floor(x / TILE), c1 = Math.floor((x + w - 1) / TILE);
    const r0 = Math.floor(y / TILE), r1 = Math.floor((y + h - 1) / TILE);
    for (let r = r0; r <= r1; r++)
      for (let c = c0; c <= c1; c++)
        if (this.solidForTank(this.tileAt(c, r))) return true;
    return false;
  }

  hitsOtherTank(self, x, y) {
    for (const t of this.tanks) {
      if (t === self || t.dead) continue;
      if (t.spawnUntil > this.tick) continue; // spawning tanks don't block
      if (x < t.x + t.w && x + self.w > t.x && y < t.y + t.h && y + self.h > t.y) return true;
    }
    return false;
  }

  setDir(tank, dir) {
    if (tank.dir === dir) return;
    const px = tank.x, py = tank.y;
    tank.dir = dir;
    if (dir === UP || dir === DOWN) tank.x = Math.round(tank.x / 8) * 8;
    else tank.y = Math.round(tank.y / 8) * 8;
    // guard: if snap pushes into a wall, revert
    if (this.rectHitsSolidTiles(tank.x, tank.y, tank.w, tank.h) || this.hitsOtherTank(tank, tank.x, tank.y)) {
      tank.x = px; tank.y = py;
    }
  }

  moveTank(tank) {
    if (!tank.moving) return 0;
    const [dx, dy] = DIR[tank.dir];
    let moved = 0;
    for (let s = 0; s < tank.speed; s++) {
      const nx = tank.x + dx, ny = tank.y + dy;
      if (this.rectHitsSolidTiles(nx, ny, tank.w, tank.h)) break;
      if (this.hitsOtherTank(tank, nx, ny)) break;
      tank.x = nx; tank.y = ny; moved++;
    }
    return moved;
  }

  // ---- firing ----
  fire(tank) {
    if (tank.cooldown > 0) return;
    const active = this.bullets.filter(b => b.ownerId === tank.id && !b.dead).length;
    if (active >= (tank.maxBullets || 1)) return;
    tank.cooldown = tank.fireCooldown || 12;
    const bw = 8, bh = 8;
    let bx = tank.x + tank.w / 2 - bw / 2;
    let by = tank.y + tank.h / 2 - bh / 2;
    const [dx, dy] = DIR[tank.dir];
    bx += dx * (tank.w / 2); by += dy * (tank.h / 2);
    this.bullets.push({
      id: this.nextId(), x: Math.round(bx), y: Math.round(by), w: bw, h: bh,
      dir: tank.dir, speed: tank.bulletSpeed, ownerId: tank.id, ownerKind: tank.kind,
      power: !!tank.canDestroySteel, dead: false,
    });
    this.emit('shoot');
  }

  // ---- spawning enemies ----
  activeEnemies() { return this.tanks.filter(t => t.kind === 'enemy' && !t.dead).length; }
  enemiesRemaining() { return this.enemyQueue.length + this.activeEnemies(); }

  trySpawnEnemy() {
    if (this.enemyQueue.length === 0) return;
    if (this.activeEnemies() >= this.maxActive) return;
    if (this.spawnCooldown > 0) { this.spawnCooldown--; return; }
    const sp = ENEMY_SPAWN[this.spawnPointIdx % ENEMY_SPAWN.length];
    // don't spawn on top of an existing tank
    const occupied = this.tanks.some(t => !t.dead && Math.abs(t.x - sp.x) < TANK && Math.abs(t.y - sp.y) < TANK);
    if (occupied) { this.spawnCooldown = 8; return; }
    const type = this.enemyQueue.shift();
    const tpl = ENEMY_TEMPLATE[type];
    const isBonus = isBonusIndex(this.spawnedCount);
    const speed = tpl.speed + (this.stage >= 4 ? 1 : 0);
    this.tanks.push({
      id: this.nextId(), kind: 'enemy', enemyType: type, tclass: tpl.tclass,
      x: sp.x, y: sp.y, w: TANK, h: TANK, dir: DOWN, moving: true, speed,
      bulletSpeed: tpl.bulletSpeed, fireProb: tpl.fireProb, fireCooldown: 20, cooldown: 0,
      hp: tpl.hp, maxHp: tpl.hp, score: tpl.score, bonus: isBonus,
      spawnUntil: this.tick + Math.round(TICK_HZ * 1.0), shieldUntil: 0,
      dead: false, blocked: false, aiTimer: 0,
    });
    this.spawnedCount++;
    this.spawnPointIdx++;
    this.spawnCooldown = Math.max(20, 70 - this.stage * 4);
    this.emit('spawn');
  }

  chooseEnemyDir(e) {
    if (Math.random() < 0.5) {
      const dx = BASE_CX - e.x, dy = BASE_CY - e.y;
      if (Math.abs(dx) > Math.abs(dy)) return dx > 0 ? RIGHT : LEFT;
      return dy > 0 ? DOWN : UP;
    }
    return (Math.random() * 4) | 0;
  }

  updateEnemyAI(e, frozen) {
    if (e.spawnUntil > this.tick) return;
    if (frozen) { e.moving = false; return; }
    e.moving = true;
    if (e.blocked || e.aiTimer <= 0 || Math.random() < 0.02) {
      this.setDir(e, this.chooseEnemyDir(e));
      e.aiTimer = 15 + ((Math.random() * 45) | 0);
    }
    e.aiTimer--;
    const moved = this.moveTank(e);
    e.blocked = moved === 0;
    if (Math.random() < e.fireProb) this.fire(e);
  }

  // ---- bullets ----
  bulletOverlapTiles(b) {
    const c0 = Math.floor(b.x / TILE), c1 = Math.floor((b.x + b.w - 1) / TILE);
    const r0 = Math.floor(b.y / TILE), r1 = Math.floor((b.y + b.h - 1) / TILE);
    const out = [];
    for (let r = r0; r <= r1; r++)
      for (let c = c0; c <= c1; c++)
        out.push({ c, r });
    return out;
  }

  updateBullet(b) {
    for (let s = 0; s < b.speed && !b.dead; s++) {
      b.x += DIR[b.dir][0]; b.y += DIR[b.dir][1];
      // out of bounds
      if (b.x < 0 || b.y < 0 || b.x + b.w > FIELD_W || b.y + b.h > FIELD_H) { b.dead = true; this.emit('hitSteel'); break; }
      let stop = false;
      for (const { c, r } of this.bulletOverlapTiles(b)) {
        const t = this.tileAt(c, r);
        if (t === BRICK) { this.setTile(c, r, EMPTY); stop = true; this.emit('hitBrick'); }
        else if (t === STEEL) { if (b.power) { this.setTile(c, r, EMPTY); this.emit('hitBrick'); } else { this.emit('hitSteel'); } stop = true; }
        else if (t === BASE) { this.destroyBase(); stop = true; }
      }
      if (stop) { b.dead = true; break; }
      // tank collisions
      if (this.bulletHitsTank(b)) { b.dead = true; break; }
    }
  }

  bulletHitsTank(b) {
    for (const t of this.tanks) {
      if (t.dead || t.id === b.ownerId) continue;
      const friendly = t.kind === b.ownerKind;
      // enemies never hurt each other; players only stun each other, and only with the option on
      if (friendly && (t.kind !== 'player' || !this.friendlyFire)) continue;
      if (t.spawnUntil > this.tick) continue; // invulnerable while spawning
      if (b.x < t.x + t.w && b.x + b.w > t.x && b.y < t.y + t.h && b.y + b.h > t.y) {
        if (friendly) this.stunPlayer(t);
        else if (t.kind === 'player') this.damagePlayer(t);
        else this.damageEnemy(t, b);
        return true;
      }
    }
    return false;
  }

  damageEnemy(t, b) {
    t.hp--;
    if (t.hp > 0) { this.emit('hitSteel'); return; }
    // destroyed
    t.dead = true;
    this.effects.push({ id: this.nextId(), kind: 'boom', x: t.x + t.w / 2, y: t.y + t.h / 2, life: 12, born: this.tick });
    this.emit('explodeTank');
    // credit score
    const owner = this.players.get(this.tanks.find(k => k.id === b.ownerId)?.slot);
    if (owner) owner.score += t.score || 100;
    if (t.bonus) this.spawnPowerup(t.x, t.y);
  }

  stunPlayer(t) {
    if (t.shieldUntil > this.tick) return; // helmet / respawn shield also blocks stun
    t.stunUntil = this.tick + STUN_TICKS;
    t.moving = false;
    this.emit('stun');
  }

  damagePlayer(t) {
    if (t.shieldUntil > this.tick) return;
    t.dead = true;
    this.effects.push({ id: this.nextId(), kind: 'boom', x: t.x + t.w / 2, y: t.y + t.h / 2, life: 14, born: this.tick });
    this.emit('explodeTank');
    const p = this.players.get(t.slot);
    if (!p) return;
    p.tankId = null;
    p.lives--;
    if (p.lives > 0) p.respawnAt = this.tick + Math.round(TICK_HZ * 1.2);
  }

  destroyBase() {
    if (!this.baseAlive) return;
    this.baseAlive = false;
    this.effects.push({ id: this.nextId(), kind: 'bigboom', x: BASE_CX, y: BASE_CY, life: 24, born: this.tick });
    this.emit('explodeBase');
    this.status = 'gameover';
  }

  // ---- powerups ----
  spawnPowerup(x, y) {
    const type = POWERUP_TYPES[(Math.random() * POWERUP_TYPES.length) | 0];
    // keep it inside the field
    const px = Math.max(0, Math.min(FIELD_W - TANK, x));
    const py = Math.max(0, Math.min(FIELD_H - TANK, y));
    this.powerups.push({ id: this.nextId(), type, x: px, y: py, w: TANK, h: TANK, until: this.tick + Math.round(TICK_HZ * 18) });
    this.emit('powerup');
  }

  applyPowerup(pu, playerTank) {
    const p = this.players.get(playerTank.slot);
    this.emit('powerupPick');
    switch (pu.type) {
      case 'star':
        if (p && p.level < 3) { p.level++; this.refreshPlayerTankStats(p); this.emit('levelup'); }
        break;
      case 'grenade':
        for (const t of this.tanks) if (t.kind === 'enemy' && !t.dead) {
          t.dead = true;
          this.effects.push({ id: this.nextId(), kind: 'boom', x: t.x + t.w / 2, y: t.y + t.h / 2, life: 12, born: this.tick });
        }
        this.emit('explodeTank');
        break;
      case 'clock':
        this.freezeUntil = this.tick + Math.round(TICK_HZ * 8);
        this.emit('freeze');
        break;
      case 'shovel':
        for (const w of this.baseWalls) this.setTile(w.c, w.r, STEEL);
        this.baseSteelUntil = this.tick + Math.round(TICK_HZ * 15);
        break;
      case 'tank': {
        // revive an eliminated teammate first; only if nobody is out is it a plain extra life
        const out = [...this.players.values()]
          .filter(q => q !== p && q.lives <= 0 && q.tankId == null)
          .sort((a, b) => a.slot - b.slot)[0];
        if (out) { out.lives = 1; out.respawnAt = 0; this.spawnPlayer(out, true); this.emit('revive'); }
        else if (p) p.lives++;
        break;
      }
      case 'helmet':
        playerTank.shieldUntil = this.tick + Math.round(TICK_HZ * 10);
        break;
    }
  }

  checkPowerupPickup() {
    for (const pu of this.powerups) {
      if (pu.taken) continue;
      for (const t of this.tanks) {
        if (t.kind !== 'player' || t.dead) continue;
        if (pu.x < t.x + t.w && pu.x + pu.w > t.x && pu.y < t.y + t.h && pu.y + pu.h > t.y) {
          pu.taken = true;
          this.applyPowerup(pu, t);
          break;
        }
      }
    }
    this.powerups = this.powerups.filter(pu => !pu.taken && pu.until > this.tick);
  }

  // ---- main update ----
  update() {
    this.tick++;
    this.events = [];
    this.mapDelta = [];

    if (this.status === 'lobby' || this.status === 'waiting' || this.status === 'gameover') {
      return; // frozen; still broadcast for overlay/animation
    }

    if (this.status === 'stageclear') {
      if (this.tick >= this.stageClearAt) {
        this.stage++;
        this.loadStage(this.stage);
      }
      return;
    }

    const frozen = this.tick < this.freezeUntil;

    // shovel expiry -> revert base walls to brick
    if (this.baseSteelUntil && this.tick >= this.baseSteelUntil) {
      for (const w of this.baseWalls) this.setTile(w.c, w.r, BRICK);
      this.baseSteelUntil = 0;
    }

    // respawn players whose timer elapsed
    for (const p of this.players.values()) {
      if (p.tankId == null && p.lives > 0 && p.respawnAt && this.tick >= p.respawnAt) {
        this.spawnPlayer(p, true);
        p.respawnAt = 0;
      }
    }

    // player control -> tank
    for (const p of this.players.values()) {
      const t = p.tankId != null ? this.tanks.find(k => k.id === p.tankId) : null;
      if (!t || t.dead) continue;
      if (t.spawnUntil > this.tick || t.stunUntil > this.tick) { t.moving = false; continue; }
      if (p.ctrl.moving) { this.setDir(t, p.ctrl.dir); t.moving = true; }
      else t.moving = false;
      this.moveTank(t);
      if (p.ctrl.fire) this.fire(t);
    }

    // enemies
    this.trySpawnEnemy();
    for (const e of this.tanks) if (e.kind === 'enemy' && !e.dead) this.updateEnemyAI(e, frozen);

    // cooldowns
    for (const t of this.tanks) if (t.cooldown > 0) t.cooldown--;

    // bullets
    for (const b of this.bullets) if (!b.dead) this.updateBullet(b);
    // bullet vs bullet
    for (let i = 0; i < this.bullets.length; i++) {
      const a = this.bullets[i]; if (a.dead) continue;
      for (let j = i + 1; j < this.bullets.length; j++) {
        const c = this.bullets[j]; if (c.dead) continue;
        if (a.x < c.x + c.w && a.x + a.w > c.x && a.y < c.y + c.h && a.y + a.h > c.y) { a.dead = true; c.dead = true; }
      }
    }
    this.bullets = this.bullets.filter(b => !b.dead);

    // powerups
    this.checkPowerupPickup();

    // effects age
    for (const e of this.effects) e.age = this.tick - e.born;
    this.effects = this.effects.filter(e => this.tick - e.born < e.life);

    // remove dead tanks
    this.tanks = this.tanks.filter(t => !t.dead);

    // win / lose
    if (this.baseAlive && this.enemyQueue.length === 0 && this.activeEnemies() === 0) {
      this.status = 'stageclear';
      this.stageClearAt = this.tick + Math.round(TICK_HZ * 3);
      return;
    }
    // all players out of lives and no active player tanks -> game over
    const anyAlive = this.tanks.some(t => t.kind === 'player');
    const anyLives = [...this.players.values()].some(p => p.lives > 0);
    if (!this.baseAlive) { /* already gameover */ }
    else if (!anyAlive && !anyLives && this.players.size > 0) {
      this.status = 'gameover';
      this.emit('explodeBase');
    }
  }

  // ---- serialization ----
  fullMap() { return this.grid.map(row => row.join('')); }

  snapshot() {
    const tanks = this.tanks.map(t => ({
      id: t.id, k: t.kind === 'player' ? 'p' : 'e', slot: t.slot ?? -1, c: t.color,
      x: t.x, y: t.y, d: t.dir,
      sp: t.spawnUntil > this.tick ? 1 : 0,
      sh: t.shieldUntil > this.tick ? 1 : 0,
      st: t.stunUntil > this.tick ? 1 : 0,
      et: t.enemyType || '', tc: t.tclass ?? -1, bo: t.bonus ? 1 : 0,
      hp: t.hp, mh: t.maxHp || 1,
    }));
    // s = slot người bắn (chỉ để client vẽ kiểu đạn cosmetic; engine không đọc lại)
    const slotOfTank = {};
    for (const t of this.tanks) if (t.kind === 'player') slotOfTank[t.id] = t.slot;
    const bullets = this.bullets.map(b => (b.ownerKind === 'player' && slotOfTank[b.ownerId] !== undefined
      ? { id: b.id, x: b.x, y: b.y, d: b.dir, s: slotOfTank[b.ownerId] } : { id: b.id, x: b.x, y: b.y, d: b.dir }));
    const powerups = this.powerups.map(p => ({ t: p.type, x: p.x, y: p.y }));
    const effects = this.effects.map(e => ({ k: e.kind, x: e.x, y: e.y, a: this.tick - e.born, l: e.life }));
    const players = [...this.players.values()].map(p => ({
      slot: p.slot, name: p.name, color: p.color, lives: p.lives, level: p.level, score: p.score,
    })).sort((a, b) => a.slot - b.slot);
    return {
      t: 'state', tick: this.tick, stage: this.stage, status: this.status, friendlyFire: this.friendlyFire,
      frozen: this.tick < this.freezeUntil ? 1 : 0,
      tanks, bullets, powerups, effects, players,
      enemiesLeft: this.enemiesRemaining(),
      base: { x: BASE_CX, y: BASE_CY, alive: this.baseAlive },
      events: this.events, mapDelta: this.mapDelta,
    };
  }
}


// ═══════════════════════════════════════════════════════════════════════════
// Arcade room module — nối engine game.js ở trên vào platform.
//
// Tất cả những gì server.js từng tự làm (HTTP tĩnh, WebSocket, sổ phòng, sinh
// mã phòng, thu hồi phòng trống, vòng lặp setInterval, broadcast) đều do
// platform lo. File này chỉ còn ánh xạ engine <-> hợp đồng room module.
//
// Ba quyết định khi port, đáng ghi lại:
//
// 1. TANKS/BULLETS THÀNH OBJECT THEO ID, KHÔNG PHẢI ARRAY.
//    Platform diff mảng theo CHỈ SỐ (không LCS, vì LCS mỗi tick ở 30Hz quá đắt).
//    Đạn bị xoá ở GIỮA mảng làm mọi phần tử sau nó dịch chỗ -> patch to bằng cả
//    mảng. Đổi sang object keyed-by-id thì xoá một viên đạn = một op `delete`.
//    Đây chính là điều tài liệu dặn: "giữ thứ tự mảng ổn định, hoặc dùng object".
//
// 2. events/mapDelta/effects KHÔNG nằm trong state.
//    Chúng chỉ tồn tại một tick. Nhét vào state thì mỗi tick sinh 2 op (thêm rồi
//    xoá) cho thứ không phải state. Gửi bằng room.broadcast() đúng bản chất hơn.
//
// 3. Bản đồ đầy đủ gửi khi đổi màn, không nằm trong state mỗi tick.
// ═══════════════════════════════════════════════════════════════════════════

var game = new Game();            // mỗi phòng một sandbox -> biến này là của riêng phòng
var slotOf = {};                  // playerId -> slot
var lastStageKey = '';
// Mỹ phẩm chỉ là TRÌNH BÀY. Không bao giờ chạm vào `game` (engine), nên chỉ số
// xe (tốc độ, đạn, máu, hitbox) giống hệt dù có hay không có cosmetic.
// Host (DO trên CF) đọc entitlement + Tủ đồ rồi đưa vào player.cos khi join.
//   tank/bullet: của từng người (đồng đội thấy)   eagle/map: của phòng, theo chủ phòng
var COS_RE = {
  tank: /^tank\.(skin\.[a-z]+|pass\.coop|room\.festival)$/,
  bullet: /^tank\.bullet\.[a-z]+$/,
  eagle: /^tank\.eagle\.[a-z]+$/,
  map: /^tank\.map\.[a-z]+$/,
};
var cosOf = {};                   // slot -> { tank, bullet, eagle, map }

function cleanCos(c) {
  var out = {};
  if (!c || typeof c !== 'object') return out;
  for (var k in COS_RE) if (typeof c[k] === 'string' && COS_RE[k].test(c[k])) out[k] = c[k];
  return out;
}
function hostSlot() {
  var m = 99;
  game.players.forEach(function (q) { if (q.slot < m) m = q.slot; });
  return m;
}

function writeState(room) {
  var s = game.snapshot();
  var st = room.state;

  st.tick = s.tick;
  st.stage = s.stage;
  st.status = s.status;
  st.frozen = s.frozen;
  st.enemiesLeft = s.enemiesLeft;
  st.base = s.base;
  st.friendlyFire = s.friendlyFire;

  // keyed-by-id: xoá một thực thể = một op delete, không dịch cả mảng
  var tanks = {}, i;
  for (i = 0; i < s.tanks.length; i++) tanks[s.tanks[i].id] = s.tanks[i];
  st.tanks = tanks;

  var bullets = {};
  for (i = 0; i < s.bullets.length; i++) bullets[s.bullets[i].id] = s.bullets[i];
  st.bullets = bullets;

  var players = {};
  for (i = 0; i < s.players.length; i++) players[s.players[i].slot] = s.players[i];
  st.players = players;

  // skins: chỉ skin xe (client cũ đọc cái này). cos: xe + đạn theo slot. roomCos: map + đại bàng của chủ phòng.
  var skins = {}, cos = {};
  for (var k in cosOf) {
    var c = cosOf[k], e = {};
    if (c.tank) { skins[k] = c.tank; e.tank = c.tank; }
    if (c.bullet) e.bullet = c.bullet;
    if (e.tank || e.bullet) cos[k] = e;
  }
  st.skins = skins;
  st.cos = cos;
  var h = cosOf[hostSlot()] || {};
  st.roomCos = { eagle: h.eagle || null, map: h.map || null };

  st.powerups = s.powerups;       // ít và thay đổi thưa -> để mảng là ổn

  // Thứ chỉ sống một tick thì gửi làm event, không đưa vào state
  if (s.events && s.events.length) room.broadcast('fx', s.events);
  if (s.mapDelta && s.mapDelta.length) room.broadcast('mapDelta', s.mapDelta);
  if (s.effects && s.effects.length) room.broadcast('effects', s.effects);
}

module.exports = {
  config: { tickRate: TICK_HZ, maxPlayers: 4 },

  initialState: function () {
    return {
      // dims thay cho message 'hello' của server cũ: client cần TILE/COLS/ROWS
      // để dựng canvas. Nằm trong state nên chỉ tốn băng thông đúng một lần.
      dims: { tile: TILE, cols: COLS, rows: ROWS },
      tick: 0, stage: 1, status: 'lobby', frozen: 0, enemiesLeft: 0, friendlyFire: true,
      tanks: {}, bullets: {}, players: {}, powerups: [], skins: {}, cos: {}, roomCos: { eagle: null, map: null },
      base: { x: 0, y: 0, alive: true },
      map: game.fullMap(),
    };
  },

  // opts của rooms.create(mode, opts): cho phép tạo phòng với { friendlyFire: false }
  onCreate: function (room, opts) {
    if (opts && typeof opts.friendlyFire === 'boolean') game.friendlyFire = opts.friendlyFire;
    room.state.friendlyFire = game.friendlyFire;
  },

  onJoin: function (room, player) {
    var p = game.addPlayer(player.name);
    if (!p) { room.log('phòng đầy, engine từ chối ' + player.id); return; }
    slotOf[player.id] = p.slot;
    // player.cos (mới) hoặc player.skin (host cũ): chỉ nhận SKU đúng dạng của từng slot
    var c = cleanCos(player.cos || (player.skin ? { tank: player.skin } : null));
    if (Object.keys(c).length) cosOf[p.slot] = c; else delete cosOf[p.slot];
    room.send(player.id, 'you', { slot: p.slot, color: p.color });
    writeState(room);
  },

  onLeave: function (room, player) {
    var slot = slotOf[player.id];
    if (slot === undefined) return;
    game.removePlayer(slot);
    delete slotOf[player.id];
    delete cosOf[slot];
  },

  onMessage: function (room, player, type, d) {
    var slot = slotOf[player.id];
    if (slot === undefined) return;
    var p = game.players.get(slot);
    if (!p) return;

    if (type === 'input') {
      // Input của client là DỮ LIỆU KHÔNG TIN ĐƯỢC. Chỉ nhận đúng 0..3;
      // engine dùng dir làm chỉ số vào DIR[] nên một giá trị lạ (âm, thập phân,
      // ngoài khoảng) làm engine ném lỗi và platform thu hồi cả phòng —
      // tức là một client hỏng đá văng cả trận của người khác.
      if (d) {
        if (d.dir === 0 || d.dir === 1 || d.dir === 2 || d.dir === 3) p.ctrl.dir = d.dir;
        if (typeof d.moving === 'boolean') p.ctrl.moving = d.moving;
        if (typeof d.fire === 'boolean') p.ctrl.fire = d.fire;
      }
    } else if (type === 'option') {
      // Tuỳ chọn phòng: chỉ đổi ngoài trận (phòng chờ / game over) và chỉ
      // người giữ slot nhỏ nhất (chủ phòng; tự chuyển khi chủ rời đi).
      if (game.status === 'playing' || game.status === 'stageclear') return;
      var minSlot = 99;
      game.players.forEach(function (q) { if (q.slot < minSlot) minSlot = q.slot; });
      if (slot !== minSlot) return;
      if (d && typeof d.friendlyFire === 'boolean') {
        game.friendlyFire = d.friendlyFire;
        writeState(room);
      }
    } else if (type === 'skin' || type === 'cos') {
      // Host đổi cosmetic giữa trận (sau khi mua/trang bị). Chỉ host (DO) gửi được
      // loại này — client gửi 'msg' với n='skin'/'cos' sẽ bị DO chặn trước khi tới đây.
      if (player.trusted && d) {
        var nc = cleanCos(type === 'cos' ? d.cos : (d.skin ? { tank: d.skin } : null));
        if (Object.keys(nc).length) cosOf[slot] = nc; else delete cosOf[slot];
        writeState(room);
      }
    } else if (type === 'start') {
      if (game.status === 'waiting') game.startGame();
      else if (game.status === 'gameover') game.restart();
    }
  },

  onTick: function (room) {
    game.update();

    // Đổi màn -> đẩy bản đồ đầy đủ một lần, không gửi mỗi tick
    var key = game.stage + ':' + game.status;
    if (key !== lastStageKey) {
      lastStageKey = key;
      room.state.map = game.fullMap();
    }
    writeState(room);
  },

  onDispose: function (room) {
    // Nộp điểm cuối trận. Đi qua room server nên platform đánh dấu verified.
    var vals = [];
    for (var id in slotOf) {
      var p = game.players.get(slotOf[id]);
      if (p && p.score > 0) vals.push([id, p.score]);
    }
    for (var i = 0; i < vals.length; i++) {
      room.leaderboard('alltime').submit(vals[i][0], vals[i][1]);
      room.leaderboard('daily').submit(vals[i][0], vals[i][1]);
    }
  },
};

    ;return module.exports
  },
}
