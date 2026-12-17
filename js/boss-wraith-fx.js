/* 第16隻封魔塔BOSS「冥火女妖」的鬼火法術特效（tower_boss_16 紫色；第 2 套蒼焰女妖 tower_boss_33 青色；第 3 套赤焰女妖 tower_boss_50 橘紅色）。
   模型與動作見 docs/assets/BOSS16_SOURCE.md；Preset 由 tools/vfx/authoring/author/boss16.cjs 製作，
   id 在 js/data.js 的 VFX_COMBAT_DEFAULTS.bossWraith，並登記於 docs/vfx/VFX_PRESET_USAGE_OUTSIDE_TABLES.md。

   只做畫面：命中、傷害、時序全部由模擬層決定（AI_RULES 8.3）。女妖是遠程法師，普攻在模擬層是一般的敵方遠程出手；
   這裡攔下那一則出手事件，不畫通用的敵方投射物，改成依這一次實際播放的施法動作，在出手格從手上發射鬼火子彈飛向目標：
     Attack1 右手推掌       → 右手蓄力＋出手閃光＋鬼火彈（最快），飛向目標胸口
     Attack2 雙手推出       → 雙手蓄力＋出手閃光＋大鬼火球（較慢），從兩手中間射向目標胸口
     Attack3 雙手高舉砸下   → 雙手蓄力＋出手閃光＋大鬼火球，斜砸到目標腳下，炸開並噴出火柱
   常駐：兩手掌上的鬼火（Fx_FireL／Fx_FireR，粒子為世界座標，飄移時自然拖尾）；死亡時收掉。
   飛行中的子彈不帶旋轉：火焰一律往上竄，火尾由留在原地的世界座標粒子自然形成（與素材包 fx_composite_pixi.cjs 的預覽相同）。
   座標一律是畫面座標（與 VFX Runtime 的 ctx.posOf／footOf 相同）。 */
(function (global) {
  'use strict';
  /* 貼圖版本：第 1／2／3 套在第 16／33／50 列（每 50 層重複；17 隻 BOSS × 3 套，第 n 套在第 (n−1)×17＋16 列）。
     第 1 套用紫色鬼火，第 2 套用青色、第 3 套用橘紅色（presets.variants[npcId] 整組覆蓋，形狀與時序相同）。 */
  var NPC_IDS = { tower_boss_16: 1, tower_boss_33: 1, tower_boss_50: 1 };
  var PX_PER_MODEL_M = 80;          // Preset 的製作基準：每個模型公尺約 80 畫面像素
  var ACT_WAIT_MS = 1800;           // 敵人出手事件（立即）與動作播放（延後＋站定）之間最多等多久
  /* 動作剪輯內的關鍵時間（秒，原速），來自 BOSS16 素材包 exports/params.json（30 fps 的格數 ÷ 30）：
     charge＝開始蓄力、release＝子彈離手；hands＝從哪隻手（兩隻手時從兩手中間）發射；
     speed＝飛行速度（模型公尺／秒，乘上本體在畫面上的每公尺像素）；ground＝砸向目標腳下並噴火柱 */
  var KEY = {
    attack1: { charge: 3 / 30, release: 15 / 30, hands: ['R'], shot: 'bolt', hit: 'boltHit', speed: 9, ground: false },
    attack2: { charge: 4 / 30, release: 22 / 30, hands: ['L', 'R'], shot: 'orbBig', hit: 'orbBigHit', speed: 6.5, ground: false },
    attack3: { charge: 4 / 30, release: 34 / 30, hands: ['L', 'R'], shot: 'orbBig', hit: 'orbBigHit', speed: 8, ground: true }
  };
  var HAND = { L: 'Fx_FireL', R: 'Fx_FireR' };

  function isWraith(ent) { return !!(ent && ent.npc3d && ent.data && NPC_IDS[ent.data.npcId] === 1 && ent.body && ent.body.npc3d); }
  function alive(ent) { return !!(ent && ent.state !== 'dying' && ent.state !== 'gone' && ent.root && !ent.root.destroyed); }

  function create(o) {
    var vfx = o.vfx, baseIds = o.presets || {};
    /* 這隻女妖用哪一套顏色的 Preset（variants[npcId] 整組覆蓋；沒有就用第 1 套） */
    function idsOf(ent) {
      var v = baseIds.variants && ent && ent.data && baseIds.variants[ent.data.npcId];
      return v ? Object.assign({}, baseIds, v) : baseIds;
    }
    var ents = typeof o.entities === 'function' ? o.entities : function () { return o.entities; }, screenPosOf = o.screenPosOf, hitReact = o.hitReact || function () {}, footOf = o.footOf || screenPosOf;
    var glows = Object.create(null), charges = [], shots = [], timers = [], pending = null, clock = 0;
    var FRONT = 2;

    function ctrlOf(ent) { return ent.body.npc3d.controller; }
    function bodyScale(ent) { return Math.abs(ent.body.scale && ent.body.scale.x) || 0; }
    function relScale(ent) { return bodyScale(ent) * ctrlOf(ent).pxPerMeter / PX_PER_MODEL_M; }
    function anchor(ent, name) {
      var c = ctrlOf(ent);
      var a = typeof c.anchorPoint === 'function' ? c.anchorPoint(name) : null;
      if (!a) return null;
      var k = bodyScale(ent);
      return { x: ent.root.x + a.x * k, y: ent.root.y + a.y * k };
    }
    /* 發射點：一隻手就是那隻手，兩隻手取中點 */
    function handsPoint(ent, hands) {
      var sx = 0, sy = 0, n = 0;
      hands.forEach(function (h) { var p = anchor(ent, HAND[h]); if (p) { sx += p.x; sy += p.y; n++; } });
      return n ? { x: sx / n, y: sy / n } : null;
    }
    function play(id, params) { return id && vfx && vfx.playFree ? vfx.playFree(id, params) : null; }
    function depthOf(ent) { return ent && ent.root && !ent.root.destroyed ? ent.root.y : 0; }
    function footY(id) { var p = footOf(id); return p ? p.y : 0; }
    function later(ms, fn) { timers.push({ at: clock + Math.max(0, ms), fn: fn }); }

    /* ---------- 常駐：兩手鬼火 ---------- */
    function stopGlows(entId) {
      var g = glows[entId];
      if (!g) return;
      Object.keys(g).forEach(function (h) { if (g[h]) g[h].finish(); });
      delete glows[entId];
    }
    function syncGlows() {
      Object.keys(glows).forEach(function (id) { if (!isWraith(ents()[id]) || !alive(ents()[id])) stopGlows(id); });
      Object.keys(ents()).forEach(function (id) {
        var ent = ents()[id];
        if (!isWraith(ent) || !alive(ent)) return;
        var rel = relScale(ent);
        if (!(rel > 0)) return;
        var g = glows[id] || (glows[id] = {});
        Object.keys(HAND).forEach(function (h) {
          var p = anchor(ent, HAND[h]);
          if (!p) return;
          var q = { position: p, scale: rel, depthY: depthOf(ent) + FRONT };
          if (!g[h]) g[h] = play(idsOf(ent).ghostfire, q);
          else if (!g[h].move(q)) delete g[h];
        });
      });
    }

    /* ---------- 敵人出手：先記下來，等施法動作播放時再接到關鍵格 ---------- */
    function attack(spec) {
      var src = spec && spec.sourceId ? ents()[spec.sourceId] : null;
      if (!isWraith(src)) return false;
      pending = { sourceId: spec.sourceId, targetId: spec.targets && spec.targets[0] || 'pv-float', hit: spec.hit !== false, at: clock };
      return true;
    }
    function startCharge(ent, hands, untilMs) {
      hands.forEach(function (h) {
        var p = anchor(ent, HAND[h]);
        if (!p) return;
        var c = { entId: ent.id, from: HAND[h], until: untilMs, ref: play(idsOf(ent).charge, { position: p, scale: relScale(ent), depthY: depthOf(ent) + FRONT }) };
        if (c.ref) charges.push(c);
      });
    }
    function launch(ent, k, targetId, hit) {
      var m = handsPoint(ent, k.hands) || handsPoint(ent, ['R']);
      var tp = k.ground ? footOf(targetId) : screenPosOf(targetId);
      if (!m || !tp) { if (hit) hitReact(targetId); return; }
      var ids = idsOf(ent), rel = relScale(ent), fy = depthOf(ent) + FRONT;
      play(ids.muzzle, { position: m, scale: rel, depthY: fy });
      var ref = play(ids[k.shot], { position: { x: m.x, y: m.y }, scale: rel, depthY: fy });
      if (!ref) { if (hit) hitReact(targetId); return; }
      shots.push({ ref: ref, x: m.x, y: m.y, rel: rel, depthY: fy, targetId: targetId, hit: hit, ground: k.ground,
        speed: k.speed * rel * PX_PER_MODEL_M, hitIds: k.ground ? [ids[k.hit], ids.pillar] : [ids[k.hit]] });
    }
    /* 動作要在播放前決定：普攻（模擬層有送出手事件的那一次）在三種施法之間隨機挑，但不連續兩下同一招——
       與鬼面、巫妖、玩家主角普攻同一個規則；技能施放（沒有出手事件，技能本身有表格特效）一律用 Attack3。
       Npc3D.play 照 state.forceKey 播（用完即清），見 js/npc3d.js。 */
    var lastBasic = {}, lastKeys = [];
    var random = typeof o.random === 'function' ? o.random : Math.random;
    var KEYS = ['attack1', 'attack2', 'attack3'];
    function beforeAct(ent) {
      if (!isWraith(ent)) return;
      var key = 'attack3';
      if (pending && pending.sourceId === ent.id) {
        var pool = KEYS.filter(function (k) { return k !== lastBasic[ent.id]; });
        key = pool[Math.min(pool.length - 1, Math.floor(random() * pool.length))];
        lastBasic[ent.id] = key;
      }
      ent.body.npc3d.forceKey = key;
      lastKeys.push(key); if (lastKeys.length > 12) lastKeys.shift();
    }
    function onActPlayed(ent, seconds) {
      if (!isWraith(ent) || !pending || pending.sourceId !== ent.id) return;
      var st = ent.body.npc3d, key = st.attackKey, cfg = key && st.clips[key];
      if (!cfg) return;
      var clipSec = ctrlOf(ent).duration(cfg.clip) || 1;
      var f = (Number(seconds) > 0 ? Number(seconds) : clipSec) / clipSec;
      var p = pending; pending = null;
      var k = KEY[key] || KEY.attack1;
      var chargeMs = k.charge * f * 1000, releaseMs = k.release * f * 1000;
      later(chargeMs, function () { if (alive(ent)) startCharge(ent, k.hands, clock + releaseMs - chargeMs); });
      later(releaseMs, function () { if (alive(ent)) launch(ent, k, p.targetId, p.hit); else if (p.hit) hitReact(p.targetId); });
    }

    function onDeath(ent) {
      if (!isWraith(ent)) return;
      stopGlows(ent.id);
      charges = charges.filter(function (c) { if (c.entId === ent.id) { c.ref.finish(); return false; } return true; });
    }

    /* ---------- 每幀 ---------- */
    function update(dt) {
      clock += Math.max(0, dt) * 1000;
      for (var i = timers.length - 1; i >= 0; i--) {
        if (timers[i].at <= clock) { var t = timers.splice(i, 1)[0]; try { t.fn(); } catch (e) { /* 特效失敗不影響戰鬥 */ } }
      }
      if (pending && clock - pending.at > ACT_WAIT_MS) {
        var p = pending, src = ents()[p.sourceId]; pending = null;
        if (alive(src) && isWraith(src)) launch(src, KEY.attack1, p.targetId, p.hit); else if (p.hit) hitReact(p.targetId);
      }
      syncGlows();
      for (var c = charges.length - 1; c >= 0; c--) {
        var ch = charges[c], ent = ents()[ch.entId];
        var at = ent && isWraith(ent) && alive(ent) ? anchor(ent, ch.from) : null;
        if (clock >= ch.until || !at) { ch.ref.finish(); charges.splice(c, 1); continue; }
        if (!ch.ref.move({ position: at, scale: relScale(ent), depthY: depthOf(ent) + FRONT })) charges.splice(c, 1);
      }
      for (var b = shots.length - 1; b >= 0; b--) {
        var s = shots[b], step = s.speed * dt;
        var tp = s.ground ? footOf(s.targetId) : screenPosOf(s.targetId);
        if (tp) s.left = Math.hypot(tp.x - s.x, tp.y - s.y);
        else if (s.left === undefined) s.left = 0;
        if (step >= s.left) {
          var end = tp || { x: s.x, y: s.y };
          s.hitIds.forEach(function (id) { play(id, { position: end, scale: s.rel, depthY: footY(s.targetId) + FRONT }); });
          if (s.hit) hitReact(s.targetId);
          s.ref.finish(); shots.splice(b, 1); continue;
        }
        s.x += (tp.x - s.x) / s.left * step; s.y += (tp.y - s.y) / s.left * step; s.left -= step;
        if (!s.ref.move({ position: { x: s.x, y: s.y }, scale: s.rel, depthY: s.depthY })) shots.splice(b, 1);
      }
    }
    function clear() {
      Object.keys(glows).forEach(stopGlows);
      charges.forEach(function (c) { c.ref.stop(); }); charges = [];
      shots.forEach(function (s) { s.ref.stop(); }); shots = [];
      timers = []; pending = null;
    }
    function anchors() {
      var out = [];
      Object.keys(ents()).forEach(function (id) {
        var e = ents()[id];
        if (!isWraith(e)) return;
        out.push({ id: id, root: { x: Math.round(e.root.x), y: Math.round(e.root.y) }, scale: +bodyScale(e).toFixed(3), rel: +relScale(e).toFixed(3),
          handL: anchor(e, HAND.L), handR: anchor(e, HAND.R) });
      });
      return out;
    }
    return { attack: attack, anchors: anchors, beforeAct: beforeAct, onActPlayed: onActPlayed, onDeath: onDeath, update: update, clear: clear, isWraith: isWraith,
      _state: function () { return { glows: Object.keys(glows).reduce(function (n, id) { return n + Object.keys(glows[id]).length; }, 0), charges: charges.length, shots: shots.length,
        timers: timers.map(function (t) { return Math.round(t.at - clock); }), pending: !!pending, clock: Math.round(clock), keys: lastKeys.join(',') }; } };
  }
  global.BossWraithFx = { create: create, NPC_IDS: NPC_IDS, KEY: KEY, isWraith: isWraith };
})(typeof window !== 'undefined' ? window : globalThis);
