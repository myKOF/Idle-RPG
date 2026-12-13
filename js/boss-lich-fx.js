/* 第13隻封魔塔BOSS「骸骨巫妖」的法術特效（tower_boss_13 紫色、tower_boss_31 冰青色、tower_boss_49 血紅色）。
   模型與動作見 docs/assets/BOSS13_SOURCE.md；Preset 由 tools/vfx/authoring/author/boss-lich.cjs 製作，
   id 在 js/data.js 的 VFX_COMBAT_DEFAULTS.bossLich，並登記於 docs/vfx/VFX_PRESET_USAGE_OUTSIDE_TABLES.md。

   只做畫面：命中、傷害、時序全部由模擬層決定（AI_RULES 8.3）。巫妖是遠程法師，普攻在模擬層是一般的敵方遠程出手；
   這裡攔下那一則出手事件，不畫通用的敵方投射物，改成依 BOSS 這一次實際播放的施法動作，在動作的出手格從模型上的
   掛點發射專屬法術子彈：
     Attack1 左手推出法球   → 蓄力（法球）＋出手閃光＋法術子彈，從 Fx_Orb 射向目標
     Attack2 舉杖砸地       → 蓄力（杖頭骷髏）＋出手閃光＋法術子彈，從 Fx_Staff 射向目標
     Attack3 浮空雙手施法   → 蓄力（法球）＋出手閃光＋大法球，從 Fx_Orb 射向目標
   常駐：左手法球的紫光（粒子為世界座標，移動時自然拖尾）；死亡時收掉。
   座標一律是畫面座標（與 VFX Runtime 的 ctx.posOf／footOf 相同）。 */
(function (global) {
  'use strict';
  /* 巫妖的貼圖版本：第 13、31、49 層（及每 50 層重複；18 隻 BOSS × 3 套材質，第 n 套在第 (n−1)×18＋13 列）。
     第 1 套紫袍用紫色法術，第 2 套白袍青綠用冰青色、第 3 套血紅長袍用血紅色法術（presets.variants[npcId]）。 */
  var NPC_IDS = { tower_boss_13: 1, tower_boss_31: 1, tower_boss_49: 1 };
  var PX_PER_MODEL_M = 80;          // Preset 的製作基準：每個模型公尺約 80 畫面像素（第 13 層實戰縮放下子彈約 1.3 倍）
  var ACT_WAIT_MS = 1800;           // 敵人出手事件（立即）與動作播放（延後＋站定）之間最多等多久
  var BOLT_SPEED = 420, BIG_SPEED = 300;   // 畫面像素／秒
  /* 動作剪輯內的關鍵時間（秒，原速），來自 BOSS13 素材包 exports/params.json（30 fps 的格數 ÷ 30）：
     charge＝開始蓄力、release＝子彈離手；from＝發射掛點 */
  var KEY = {
    attack1: { charge: 6 / 30, release: 24 / 30, from: 'Fx_Orb', big: false },
    attack2: { charge: 8 / 30, release: 30 / 30, from: 'Fx_Staff', big: false },
    attack3: { charge: 10 / 30, release: 38 / 30, from: 'Fx_Orb', big: true }
  };

  function isLich(ent) { return !!(ent && ent.npc3d && ent.data && NPC_IDS[ent.data.npcId] === 1 && ent.body && ent.body.npc3d); }
  function alive(ent) { return !!(ent && ent.state !== 'dying' && ent.state !== 'gone' && ent.root && !ent.root.destroyed); }

  function create(o) {
    var vfx = o.vfx, baseIds = o.presets || {};
    /* 這隻巫妖用哪一套顏色的 Preset（variants[npcId] 整組覆蓋；沒有就用第 1 套） */
    function idsOf(ent) {
      var v = baseIds.variants && ent && ent.data && baseIds.variants[ent.data.npcId];
      return v ? Object.assign({}, baseIds, v) : baseIds;
    }
    var ents = typeof o.entities === 'function' ? o.entities : function () { return o.entities; }, screenPosOf = o.screenPosOf, hitReact = o.hitReact || function () {}, footOf = o.footOf || screenPosOf;
    var glows = Object.create(null), charges = [], bolts = [], timers = [], pending = null, clock = 0;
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
    function play(id, params) { return id && vfx && vfx.playFree ? vfx.playFree(id, params) : null; }
    function depthOf(ent) { return ent && ent.root && !ent.root.destroyed ? ent.root.y : 0; }
    function footY(id) { var p = footOf(id); return p ? p.y : 0; }
    function later(ms, fn) { timers.push({ at: clock + Math.max(0, ms), fn: fn }); }
    function targetPos(id) { return screenPosOf(id) || null; }

    /* ---------- 常駐：法球紫光 ---------- */
    function stopGlow(entId) { if (glows[entId]) { glows[entId].finish(); delete glows[entId]; } }
    function syncGlows() {
      Object.keys(glows).forEach(function (id) { if (!isLich(ents()[id]) || !alive(ents()[id])) stopGlow(id); });
      Object.keys(ents()).forEach(function (id) {
        var ent = ents()[id];
        if (!isLich(ent) || !alive(ent)) return;
        var rel = relScale(ent), p = anchor(ent, 'Fx_Orb');
        if (!(rel > 0) || !p) return;
        var q = { position: p, scale: rel, depthY: depthOf(ent) + FRONT };
        if (!glows[id]) glows[id] = play(idsOf(ent).orbGlow, q);
        else if (!glows[id].move(q)) delete glows[id];
      });
    }

    /* ---------- 敵人出手：先記下來，等施法動作播放時再接到關鍵格 ---------- */
    function attack(spec) {
      var src = spec && spec.sourceId ? ents()[spec.sourceId] : null;
      if (!isLich(src)) return false;
      pending = { sourceId: spec.sourceId, targetId: spec.targets && spec.targets[0] || 'pv-float', hit: spec.hit !== false, at: clock };
      return true;
    }
    function startCharge(ent, from, untilMs) {
      var p = anchor(ent, from);
      if (!p) return;
      var c = { entId: ent.id, from: from, until: untilMs, ref: play(idsOf(ent).charge, { position: p, scale: relScale(ent), depthY: depthOf(ent) + FRONT }) };
      if (c.ref) charges.push(c);
    }
    function launch(ent, from, targetId, hit, big) {
      var m = anchor(ent, from) || anchor(ent, 'Fx_Orb');
      var tp = targetPos(targetId);
      if (!m || !tp) { if (hit) hitReact(targetId); return; }
      var ids = idsOf(ent), rel = relScale(ent), fy = depthOf(ent) + FRONT, ang = Math.atan2(tp.y - m.y, tp.x - m.x);
      play(ids.muzzle, { position: m, rotation: ang, scale: rel, depthY: fy });
      var ref = play(big ? ids.orbBig : ids.bolt, { position: { x: m.x, y: m.y }, rotation: ang, scale: rel, depthY: fy });
      if (!ref) { if (hit) hitReact(targetId); return; }
      bolts.push({ ref: ref, x: m.x, y: m.y, ang: ang, rel: rel, depthY: fy, targetId: targetId, hit: hit,
        speed: big ? BIG_SPEED : BOLT_SPEED, hitId: big ? ids.orbBigHit : ids.boltHit });
    }
    /* 動作要在播放前決定：普攻（模擬層有送出手事件的那一次）在三種施法之間隨機挑，但不連續兩下同一招——
       與鬼面BOSS、玩家主角普攻同一個規則；技能施放（沒有出手事件，技能本身有表格特效）一律用浮空施法動作。
       Npc3D.play 照 state.forceKey 播（用完即清），見 js/npc3d.js。 */
    var lastBasic = {}, lastKeys = [];
    var random = typeof o.random === 'function' ? o.random : Math.random;
    var KEYS = ['attack1', 'attack2', 'attack3'];
    function beforeAct(ent) {
      if (!isLich(ent)) return;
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
      if (!isLich(ent) || !pending || pending.sourceId !== ent.id) return;
      var st = ent.body.npc3d, key = st.attackKey, cfg = key && st.clips[key];
      if (!cfg) return;
      var clipSec = ctrlOf(ent).duration(cfg.clip) || 1;
      var f = (Number(seconds) > 0 ? Number(seconds) : clipSec) / clipSec;
      var p = pending; pending = null;
      var k = KEY[key] || KEY.attack1;
      var releaseMs = k.release * f * 1000;
      later(k.charge * f * 1000, function () { if (alive(ent)) startCharge(ent, k.from, clock + releaseMs - k.charge * f * 1000); });
      later(releaseMs, function () { if (alive(ent)) launch(ent, k.from, p.targetId, p.hit, k.big); else if (p.hit) hitReact(p.targetId); });
    }

    function onDeath(ent) {
      if (!isLich(ent)) return;
      stopGlow(ent.id);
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
        if (alive(src) && isLich(src)) launch(src, 'Fx_Orb', p.targetId, p.hit, false); else if (p.hit) hitReact(p.targetId);
      }
      syncGlows();
      for (var c = charges.length - 1; c >= 0; c--) {
        var ch = charges[c], ent = ents()[ch.entId];
        var at = ent && isLich(ent) && alive(ent) ? anchor(ent, ch.from) : null;
        if (clock >= ch.until || !at) { ch.ref.finish(); charges.splice(c, 1); continue; }
        if (!ch.ref.move({ position: at, scale: relScale(ent), depthY: depthOf(ent) + FRONT })) charges.splice(c, 1);
      }
      for (var b = bolts.length - 1; b >= 0; b--) {
        var k = bolts[b], step = k.speed * dt;
        var tp = targetPos(k.targetId);
        if (tp) { k.ang = Math.atan2(tp.y - k.y, tp.x - k.x); k.left = Math.hypot(tp.x - k.x, tp.y - k.y); }
        else if (k.left === undefined) k.left = 0;
        if (step >= k.left) {
          var end = tp || { x: k.x, y: k.y };
          play(k.hitId, { position: end, scale: 1, depthY: footY(k.targetId) + FRONT });
          if (k.hit) hitReact(k.targetId);
          k.ref.finish(); bolts.splice(b, 1); continue;
        }
        k.x += Math.cos(k.ang) * step; k.y += Math.sin(k.ang) * step; k.left -= step;
        if (!k.ref.move({ position: { x: k.x, y: k.y }, rotation: k.ang, scale: k.rel, depthY: k.depthY })) bolts.splice(b, 1);
      }
    }
    function clear() {
      Object.keys(glows).forEach(stopGlow);
      charges.forEach(function (c) { c.ref.stop(); }); charges = [];
      bolts.forEach(function (k) { k.ref.stop(); }); bolts = [];
      timers = []; pending = null;
    }
    function anchors() {
      var out = [];
      Object.keys(ents()).forEach(function (id) {
        var e = ents()[id];
        if (!isLich(e)) return;
        out.push({ id: id, root: { x: Math.round(e.root.x), y: Math.round(e.root.y) }, scale: +bodyScale(e).toFixed(3), rel: +relScale(e).toFixed(3),
          orb: anchor(e, 'Fx_Orb'), staff: anchor(e, 'Fx_Staff') });
      });
      return out;
    }
    return { attack: attack, anchors: anchors, beforeAct: beforeAct, onActPlayed: onActPlayed, onDeath: onDeath, update: update, clear: clear, isLich: isLich,
      _state: function () { return { glows: Object.keys(glows).length, charges: charges.length, bolts: bolts.length, timers: timers.map(function (t) { return Math.round(t.at - clock); }), pending: !!pending, clock: Math.round(clock), keys: lastKeys.join(',') }; } };
  }
  global.BossLichFx = { create: create, NPC_IDS: NPC_IDS, KEY: KEY, isLich: isLich };
})(typeof window !== 'undefined' ? window : globalThis);
