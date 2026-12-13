const table = require('./helpers/skill-table.cjs');
/* 風系三群組倍率讀 Skills2 表（使用者會調整）；皆取 Lv.1，WB／VS 回傳倍數、SB 回傳表值。 */
const WB = (tier, key = 'pct', lv = 1) => table.fx('windblade', tier, key, lv) / 100;
const VS = (tier, key = 'pct', lv = 1) => table.fx('vacuumslash', tier, key, lv) / 100;
const SB = (tier, key, lv = 1) => table.fx('stormbarrier', tier, key, lv);
/* 新版主動技能第八批：風系三群組（2026-08-18，js/skills2.js）
   守住設計文檔「技能」頁籤〈魔法〉區塊新增的三個群組與其註記：
     風刃     windblade    ─ 貫穿全場的飛行風刃；小風刃可轉為追擊；四方向二連射
     真空斬   vacuumslash  ─ 前方斬擊 →【迴旋斬】改為全周 →【虛空斬】螺旋圓盤
     暴風屏障 stormbarrier ─ 節拍護盾＋減免；撕裂／亂風切／暴風之刃／風切擴散／神體
   以及三項實作決策：
     - 【風切狀態】的緩速不隨層數提高（層數只加持續傷害），命中率折減走 monsterAtkCfg
     - 暴風屏障與暴風神體的減免「先在風系內相加、再整體乘算」（文檔註記）
     - 【暴風之刃】射出的風刃固定取風刃第 1 階的 Lv.1 表定值，不隨玩家的風刃投資變動
   另外釘住一件「不得回歸」的既有行為：
     - 場域消散結算改為白名單後，非火龍捲的場域（追蹤冰箭／風刃）不再誤播火焰衝擊波 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');

function loadContext() {
  const logs = [];
  const context = {
    console,
    Math: Object.create(Math),
    setTimeout() {}, clearTimeout() {},
    document: { addEventListener() {}, getElementById() { return null; }, querySelectorAll() { return []; } },
    UI: { dirty: {} },
    blog(message) { logs.push(message); },
    floatText() {}, trackDps() {}, recordRunDamage() {},
    logs
  };
  context.window = context;
  vm.createContext(context);
  ['js/util.js', 'js/strings_data.js', 'js/strings.js', 'js/data.js', 'js/status.js', 'js/formula.js', 'js/battlefield.js', 'js/combat.js',
    'js/skills.js', 'js/skills2.js']
    .forEach((file) => vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), context, { filename: file }));
  context.G = { player: { gold: 0, skills2: { levels: {} }, loadout: [] }, stage: { current: 1 } };
  context.getStats = () => ({
    atk: 1000, matk: 500, hp: 1000, mp: 200, level: 10, aspd: 2, cdr: 0,
    critRate: 0, critDmg: 150, hit: 100, tenacity: 0, shieldEff: 0,
    passives: {}, elemAtk: null, elemDmgPct: 0, elemDmgUp: {},
    eliteDmg: 0, bossDmg: 0, normalDmg: 0, totalDmgPct: 0, dmgVsElem: null,
    aoeDmg: 0, globalDmgRed: 0
  });
  context.GT = 0;
  return context;
}

function enemy(hp, x, y, name) {
  return {
    name: name || '測試怪', maxHp: hp, hp, def: 0, mdef: 0, level: 1,
    effects: {}, buffs: {}, dots: [], resist: {}, ctrlRes: 0,
    pos: (x === undefined) ? undefined : { x, y }
  };
}
function playerEnt() {
  /* 法力給足：高階施法消耗依表格（例如寒冰箭第 7 階 1500），這裡驗的是機制不是法力。 */
  return { hp: 1000, mp: 1e9, shield: 0, shieldMax: 0, skillCds: {}, buffs: {}, dots: [], effects: {}, _lockTarget: null };
}
function stubHits(c, opts) {
  const calls = [];
  c.resolveHit = function (attacker, defender, aCfg) {
    calls.push({ ent: defender, aCfg: aCfg, atk: aCfg.atk });
    const dmg = (opts && opts.dmg) || 100;
    defender.hp = Math.max(0, defender.hp - dmg);
    return { dmg, crit: false, miss: false, blocked: false, killed: defender.hp <= 0 };
  };
  c.applySkillFinalDamageMultiplier = function () {};
  return calls;
}
function stubVfx(c) {
  const specs = [];
  c.playCombatVfx = (spec) => specs.push(spec);
  c.enemyEventFloatTarget = (ent) => ent.name;
  c.playerEventFloatTarget = (sel) => sel;
  return specs;
}
function tickCtx(c, p, enemies) {
  return { pEnt: p, getEnemies: () => enemies, floatSel: 'mv-float', onDeaths() {}, onDamage() {} };
}
function run(c, p, enemies, sec, step) {
  const dt = step || 0.05;
  for (let t = 0; t < sec - 1e-9; t += dt) {
    c.GT += dt;
    c.tickSkill2(dt, tickCtx(c, p, enemies));
  }
}
function setLevels(c, gid, levels) { c.G.player.skills2.levels[gid] = levels.slice(); }
function equip(c, gid) { c.G.player.loadout = [c.SG_PREFIX + gid]; }
function forceRolls(c, value) { c.Math.random = () => value; }

const M = 10; // 1 米 = 10 個系統距離單位（bfMeterPx）
const WIND = ['windblade', 'vacuumslash', 'stormbarrier'];

/* ---- 資料表 ---- */

test('三個風系群組都在表上，且為魔法傷害／風系屬性', () => {
  const c = loadContext();
  WIND.forEach((gid) => {
    const g = c.SKILLS2[gid];
    assert.ok(g, gid + ' 應存在');
    assert.equal(g.dmgType, 'magic', gid + ' 為魔法傷害');
    assert.equal(g.elem, 'wind', gid + ' 為風系屬性');
    assert.equal(g.tiers.length, c.SG_TIER_COUNT, gid + ' 應有 7 階');
    assert.ok(g.cost > 0 && g.cost === g.tiers[0].cost, gid + ' 群組施法消耗＝第 1 階消耗（各群組數值由表調整）');
  });
  assert.equal(c.SKILLS2.windblade.cd, table.number('windblade',1,'冷卻時間'));
  assert.equal(c.SKILLS2.vacuumslash.cd, table.number('vacuumslash',1,'冷卻時間'));
  assert.equal(c.SKILLS2.stormbarrier.cd, table.number('stormbarrier',1,'冷卻時間'));
});

test('wind 是 ELEMENTS 的第八系，且有元素資訊', () => {
  const c = loadContext();
  assert.ok(c.ELEMENTS.indexOf('wind') >= 0, 'wind 必須在 ELEMENTS 內，否則屬性抗性與屬性增傷會靜默失效');
  assert.equal(c.ELEMENTS[c.ELEMENTS.length - 1], 'wind', '新屬性一律往後追加（既有存檔的顯示順序不位移）');
  assert.ok(c.ELEM_INFO.wind && c.ELEM_INFO.wind.color, 'wind 需有特效主色');
});

test('每階的說明模板都能代入 fx（沒有缺欄位的佔位符）', () => {
  const c = loadContext();
  WIND.forEach((gid) => {
    c.SKILLS2[gid].tiers.forEach((t, i) => {
      const keys = (String(t.desc).match(/\{(\w+)\}/g) || []).map((s) => s.slice(1, -1));
      keys.forEach((k) => {
        assert.ok(k in t.fx, gid + ' 第 ' + (i + 1) + ' 階說明用到 {' + k + '} 但 fx 沒有這一欄');
      });
      assert.ok(!/\{\w+\}/.test(c.describeSkill2Tier(gid, i, 1)), gid + ' 第 ' + (i + 1) + ' 階說明應完全代入');
    });
  });
});

test('三個群組都拿得到施法距離（自身增益型也不得退化成近戰）', () => {
  const c = loadContext();
  assert.equal(c.skills2CastRangePx('windblade', [1, 0, 0, 0, 0, 0, 0]), c.bfMeterPx(30));
  assert.equal(c.skills2CastRangePx('vacuumslash', [1, 0, 0, 0, 0, 0, 0]), c.bfMeterPx(6));
  assert.equal(c.skills2CastRangePx('stormbarrier', [1, 0, 0, 0, 0, 0, 0]), c.bfMeterPx(30));
});

/* ---- 風刃 ---- */

test('風刃：一道貫穿路徑上所有敵人，各造成 matk × (200+20×Lv)%', () => {
  const c = loadContext(); const calls = stubHits(c); stubVfx(c);
  setLevels(c, 'windblade', [1, 0, 0, 0, 0, 0, 0]); equip(c, 'windblade');
  const p = playerEnt(); c.FIELD.player = p;
  const near = enemy(1e9, 10 * M, 0, '近');
  const far = enemy(1e9, 25 * M, 0, '遠');
  const out = c.castSkill2(p, [near, far], 'windblade', 'mv-float');
  assert.ok(out, '應可施放');
  assert.equal(calls.length, 0, '飛行物尚未飛到，施放當下不結算');
  run(c, p, [near, far], 3);
  assert.ok(calls.length >= 2, '兩個敵人都在路徑上');
  assert.ok(Math.abs(calls[0].atk - 500 * WB(1)) < 1e-6, '每擊 ＝ matk × 第一階 pct%');
  assert.equal(calls[0].aCfg.skillElem, 'wind', '本體傷害歸屬風系');
  assert.equal(calls[0].aCfg.dmgType, 'magic', '魔法傷害走魔攻與魔穿');
});

test('風刃：射程外的敵人不能起手，但貫穿路徑仍可打到射程外', () => {
  const c = loadContext(); const calls = stubHits(c); stubVfx(c);
  setLevels(c, 'windblade', [1, 0, 0, 0, 0, 0, 0]); equip(c, 'windblade');
  const p = playerEnt(); c.FIELD.player = p;
  const outOfRange = enemy(1e9, 45 * M, 0, '遠');
  assert.equal(c.castSkill2(p, [outOfRange], 'windblade', 'mv-float'), null, '射程 30 米外不得起手');
  const inRange = enemy(1e9, 10 * M, 0, '近');
  c.castSkill2(p, [inRange, outOfRange], 'windblade', 'mv-float');
  run(c, p, [inRange, outOfRange], 5);
  assert.ok(calls.some((x) => x.ent === outOfRange), '飛行距離 80 米＝貫穿全場，射程外照樣被掃到');
});

test('【巨型風刃】：體積放大同時放大判定半寬', () => {
  const c = loadContext(); stubVfx(c);
  const p = playerEnt(); c.FIELD.player = p;
  const g = c.SKILLS2.windblade;
  const base = c.sgWindbladeGeom(g, [1, 0, 0, 0, 0, 0, 0]);
  const big = c.sgWindbladeGeom(g, [1, 10, 0, 0, 0, 0, 0]);
  assert.equal(base.halfWidthPx, c.bfMeterPx(8) / 2, '底值＝群組 range 的寬 8 米');
  assert.ok(Math.abs(big.halfWidthPx / base.halfWidthPx - (1 + (30 + 3 * 10) / 100)) < 1e-9,
    'Lv.10 ＝ +60% 體積');
  assert.ok(big.bodyLenPx > base.bodyLenPx, '刀身長度同步放大（特效與判定同一個來源）');
});

test('【雙重風刃】：前後各一道，且傷害與第 1 階累加', () => {
  const c = loadContext(); const calls = stubHits(c); stubVfx(c);
  setLevels(c, 'windblade', [1, 1, 1, 0, 0, 0, 0]); equip(c, 'windblade');
  const p = playerEnt(); c.FIELD.player = p;
  const front = enemy(1e9, 10 * M, 0, '前');
  const back = enemy(1e9, -10 * M, 0, '後');
  c.castSkill2(p, [front, back], 'windblade', 'mv-float');
  run(c, p, [front, back], 3);
  assert.ok(calls.some((x) => x.ent === front) && calls.some((x) => x.ent === back), '前後都被掃到');
  assert.ok(Math.abs(calls[0].atk - 500 * (WB(1) + WB(3))) < 1e-6, '第一階＋第三階 pct%');
});

test('【亂披風】：單側一道小型風刃，傷害為原風刃的 (30+3×Lv)%', () => {
  const c = loadContext(); const calls = stubHits(c); const specs = stubVfx(c);
  setLevels(c, 'windblade', [1, 1, 1, 1, 0, 0, 0]); equip(c, 'windblade');
  const p = playerEnt(); c.FIELD.player = p;
  const near = enemy(1e9, 3 * M, 0, '主目標');           // 最近＝主風刃的方位（0 度）
  const side = enemy(1e9, 12 * M * Math.cos(Math.PI / 6), 12 * M * Math.sin(Math.PI / 6), '側');
  c.castSkill2(p, [near, side], 'windblade', 'mv-float');
  run(c, p, [near, side], 3);
  const main = 500 * (WB(1) + WB(3));
  const smalls = calls.filter((x) => Math.abs(x.atk - main * WB(4)) < 1e-6);
  const smallSpecs = specs.filter((s) => s.variant === 'wind-blade-small');
  assert.equal(smallSpecs.length, 2, '前後兩支主風刃各只發射 1 道小型風刃');
  assert.ok(smalls.some((x) => x.ent === side), '+30 度的小風刃打得到側面的敵人');
});

test('【追跡風刃】：小型風刃改為追擊場域，不再向前射出', () => {
  const c = loadContext(); stubHits(c); stubVfx(c);
  setLevels(c, 'windblade', [1, 1, 1, 1, 1, 0, 0]); equip(c, 'windblade');
  const p = playerEnt(); c.FIELD.player = p;
  const e = enemy(1e9, 10 * M, 0);
  c.castSkill2(p, [e], 'windblade', 'mv-float');
  const fields = c.SKILL2_RT.grounds.filter((f) => f.kind === 'windblade');
  assert.equal(fields.length, 2, '前後兩道風刃各帶一道小風刃，全部變成追擊場域');
  assert.ok(fields[0].contact, '採接觸判定（碰到才算一次命中）');
  assert.ok(fields[0].chaseM > 0, '在範圍內隨機追擊');
  assert.equal(c.SKILL2_RT.projectiles.length, 2, '只剩前後兩道主風刃還是飛行物');
});

/* 追擊場域一旦停下來就等於不再命中（接觸判定），因此「原地待命」是缺陷不是設計：
   2026-08-19 回報「小風刃一格一格移動、沒有敵人時停在原地」的根因就在這裡。 */
test('【追跡風刃】：每個 tick 都走滿速度，落點在腳下或沒有目標時沿最後方向直線飛', () => {
  const c = loadContext(); stubHits(c); stubVfx(c);
  setLevels(c, 'windblade', [1, 1, 1, 1, 1, 0, 0]); equip(c, 'windblade');
  const p = playerEnt(); c.FIELD.player = p;
  const near = enemy(1e9, 8 * M, 0);
  c.castSkill2(p, [near], 'windblade', 'mv-float');
  const f = c.SKILL2_RT.grounds.filter((g) => g.kind === 'windblade')[0];
  const ctx = { pEnt: p, getEnemies: () => [near], floatSel: 'mv-float', onDeaths() {}, onDamage() {} };
  const steps = [];
  for (let i = 0; i < 30; i++) {
    const from = { x: f.pos.x, y: f.pos.y };
    const angleBefore = f.moveAngle;
    c.GT += 0.1;
    c.tickSkill2(0.1, ctx);
    const turn = Math.abs(Math.atan2(Math.sin(f.moveAngle-angleBefore), Math.cos(f.moveAngle-angleBefore)));
    steps.push({ d: Math.hypot(f.pos.x - from.x, f.pos.y - from.y), turn });
  }
  const expect = f.speed * 0.1;
  steps.forEach((s2, i) => {
    assert.ok(s2.d > 0, '第 ' + (i + 1) + ' 個 tick 不得原地不動（追擊場域停下來就不再命中）');
    // 圓弧路徑長為 speed×dt；兩端直線距離是弦長，不能將弦長當成弧長。
    const chord = s2.turn > 1e-9 ? expect * 2*Math.sin(s2.turn/2)/s2.turn : expect;
    assert.ok(Math.abs(s2.d - chord) < 1e-6, '第 ' + (i + 1) + ' 個 tick 的弦長符合完整圓弧積分');
  });

  // 場上完全沒有敵人時也不得停住：沿最後的方向繼續直線飛
  const empty = { pEnt: p, getEnemies: () => [], floatSel: 'mv-float', onDeaths() {}, onDamage() {} };
  const before = { x: f.pos.x, y: f.pos.y };
  c.GT += 0.1; c.tickSkill2(0.1, empty);
  assert.ok(Math.abs(Math.hypot(f.pos.x - before.x, f.pos.y - before.y) - expect) < 1e-6,
    '沒有可追的目標時沿最後方向直線飛，不原地待命');
});

/* 追蹤子彈不做原地掉頭：貫穿之後要畫一個轉彎弧再繞回來，弧的半徑由子彈體積決定
   （設計指定 4～8 米）。每個 tick 的圓弧路徑長仍然是完整的 speed × dt。 */
test('追擊場域有轉彎半徑：體積越大轉得越開，且不做原地掉頭', () => {
  const c = loadContext(); stubHits(c); stubVfx(c);
  const p = playerEnt(); c.FIELD.player = p;
  const st = c.getStats();

  // 半徑 4.8 米的小風刃吃滿上限、半徑 1.5 米的追蹤冰箭落在下段
  const big = { radius: 4.8 * M }, small = { radius: 1.5 * M }, tiny = { radius: 0 };
  assert.ok(Math.abs(c.sgGroundTurnRadiusPx(big) - 7.84 * M) < 1e-6, '4.8 米體積 → 7.84 米轉彎半徑');
  assert.ok(Math.abs(c.sgGroundTurnRadiusPx(small) - 5.2 * M) < 1e-6, '1.5 米體積 → 5.2 米轉彎半徑');
  assert.ok(Math.abs(c.sgGroundTurnRadiusPx(tiny) - 4 * M) < 1e-6, '再小也不低於 4 米');
  assert.ok(c.sgGroundTurnRadiusPx({ radius: 99 * M }) === 8 * M, '再大也不超過 8 米');

  // 向右飛出、敵人在身後：必須以弧線折返，每個 tick 的轉向不得超過 step / 轉彎半徑
  const behind = enemy(1e9, -20 * M, 0);
  c.sgSpawnGround(p, st, 'windblade', {
    kind: 'windblade', tgt: null, floatSel: 'mv-float', from: { x: 0, y: 0 },
    dest: { x: 10 * M, y: 0 }, radius: 4.8 * M, dmgVal: 1, hits: 60, gap: 0.1,
    speed: 18 * M, chaseM: 30, contact: true
  });
  const f = c.SKILL2_RT.grounds[0];
  const ctx = { pEnt: p, getEnemies: () => [behind], floatSel: 'mv-float', onDeaths() {}, onDamage() {} };
  const maxTurn = (f.speed * 0.1) / c.sgGroundTurnRadiusPx(f);
  let prev = null, sawTurn = false;
  for (let i = 0; i < 40; i++) {
    const from = { x: f.pos.x, y: f.pos.y };
    const angleBefore = f.moveAngle;
    c.GT += 0.1; c.tickSkill2(0.1, ctx);
    const dx = f.pos.x - from.x, dy = f.pos.y - from.y;
    const turnAngle = Math.abs(Math.atan2(Math.sin(f.moveAngle-angleBefore),Math.cos(f.moveAngle-angleBefore)));
    const arc = f.speed*0.1, chord = turnAngle>1e-9 ? arc*2*Math.sin(turnAngle/2)/turnAngle : arc;
    assert.ok(Math.abs(Math.hypot(dx, dy) - chord) < 1e-6, '每個 tick 的弦長對應完整 speed×dt 圓弧');
    const ang = Math.atan2(dy, dx);
    if (prev !== null) {
      const turn = Math.abs(Math.atan2(Math.sin(ang - prev), Math.cos(ang - prev)));
      assert.ok(turn <= maxTurn + 1e-6, '單一 tick 的轉向不得超過轉彎半徑允許的角度（不得原地掉頭）');
      if (turn > 1e-6) sawTurn = true;
    }
    prev = ang;
  }
  assert.ok(sawTurn, '敵人在身後時必須真的轉向（不是一路直線飛走）');
});

test('【狂風碎裂】：命中附加隨等級成長的雙緩速，不再產生沿途脈衝', () => {
  const c = loadContext(); const calls = stubHits(c); const specs = stubVfx(c);
  // 正式參數稍後由使用者BAT合併，這裡先隔離本次提案。
  c.SKILLS2.windblade.tiers[5].fx = { move: 20, movePer: 2 };
  setLevels(c, 'windblade', [1, 1, 1, 1, 1, 1, 0]); equip(c, 'windblade');
  const p = playerEnt(); p.mp = 100000; c.FIELD.player = p;
  const e = enemy(1e9, 10 * M, 0);
  c.castSkill2(p, [e], 'windblade', 'mv-float');
  run(c, p, [e], 2);
  assert.equal(c.buffVal(e, 'sgWindSlow'), 22, '基值20%，Lv1再加2%');
  assert.ok(Math.abs(c.skill2WindMoveFactor(e) - 0.78) < 1e-9);
  assert.ok(Math.abs(c.skill2SlowMoveFactor(e) - 0.78) < 1e-9);
  assert.ok(Math.abs(c.slowFactor(e) - 0.78) < 1e-9, '實際攻擊冷卻收斂點讀到雙緩速');
  const pulses = specs.filter((s) => s.variant === 'wind-burst');
  assert.equal(pulses.length, 0);
  assert.ok(calls.length > 0, '本體仍正常命中');
});

test('【暴風真空刃】：四方向各連續兩道，第 2 道之後延遲發射', () => {
  const c = loadContext(); const calls = stubHits(c); stubVfx(c);
  setLevels(c, 'windblade', [1, 1, 1, 1, 1, 1, 1]); equip(c, 'windblade');
  const p = playerEnt(); c.FIELD.player = p;
  const east = enemy(1e9, 10 * M, 0, '東');
  const west = enemy(1e9, -10 * M, 0, '西');
  const north = enemy(1e9, 0, -10 * M, '北');
  const south = enemy(1e9, 0, 10 * M, '南');
  const all = [east, west, north, south];
  c.castSkill2(p, all, 'windblade', 'mv-float');
  assert.equal(c.SKILL2_RT.projectiles.length, 8, '4 方向 × 2 道');
  const launchAt = c.SKILL2_RT.projectiles.map((x) => x.beginAt);
  [0, 0.2].forEach((at, i) => {
    assert.equal(launchAt.filter((v) => Math.abs(v - at) < 1e-9).length, 4,
      '第 ' + (i + 1) + ' 波：四個方向同時發射，與前一波相隔 0.2 秒（時間軸掛在飛行物上）');
  });
  const main = 500 * (WB(1) + WB(3) + WB(7));            // 第一階 ＋ 雙重 ＋ 真空刃（皆讀表）
  const mains = () => calls.filter((x) => Math.abs(x.atk - main) < 1e-6).length;
  run(c, p, all, 0.3);
  assert.equal(mains(), 4, '第 1 波先命中四個方向各一個敵人');
  run(c, p, all, 0.2);
  assert.equal(mains(), 8, '第 2 波在 0.2 秒後才發射');
  run(c, p, all, 0.2);
  assert.ok(mains() >= 8, '第 2 波再隔 0.2 秒，8 道主風刃全部到位（之後還會有二次命中）');
});

/* ---- 真空斬 ---- */

test('真空斬：對前方最多 3 名敵人各一道斬擊', () => {
  const c = loadContext(); const calls = stubHits(c); stubVfx(c);
  setLevels(c, 'vacuumslash', [1, 0, 0, 0, 0, 0, 0]); equip(c, 'vacuumslash');
  const p = playerEnt(); c.FIELD.player = p;
  const front = [enemy(1e9, 2 * M, 0, 'a'), enemy(1e9, 3 * M, 1 * M, 'b'),
    enemy(1e9, 4 * M, -1 * M, 'c'), enemy(1e9, 5 * M, 0, 'd')];
  const back = enemy(1e9, -3 * M, 0, '後');
  c.castSkill2(p, front.concat([back]), 'vacuumslash', 'mv-float');
  assert.equal(calls.length, 3, '文檔：朝前方 3 名敵人');
  assert.ok(!calls.some((x) => x.ent === back), '後方的敵人不在範圍內');
  assert.ok(Math.abs(calls[0].atk - 500 * VS(1)) < 1e-6, 'matk × 第一階 pct%');
});

test('【真空爆震】：對每個目標額外造成 N 次傷害', () => {
  const c = loadContext(); const calls = stubHits(c); stubVfx(c);
  setLevels(c, 'vacuumslash', [1, 10, 0, 0, 0, 0, 0]); equip(c, 'vacuumslash');
  const p = playerEnt(); c.FIELD.player = p;
  const e = enemy(1e9, 2 * M, 0);
  c.castSkill2(p, [e], 'vacuumslash', 'mv-float');
  assert.equal(calls.length, 3, 'Lv.10 ＝ 1 + (1+0.1×10) ＝ 3 次');
});

test('【風切】：移速、命中與持續傷害三件事都掛上', () => {
  const c = loadContext(); stubHits(c); stubVfx(c);
  setLevels(c, 'vacuumslash', [1, 1, 1, 0, 0, 0, 0]); equip(c, 'vacuumslash');
  const p = playerEnt(); c.FIELD.player = p;
  const e = enemy(1e9, 2 * M, 0);
  c.castSkill2(p, [e], 'vacuumslash', 'mv-float');
  assert.equal(c.sgWindRendStacks(e), 1, '未開放疊層時固定 1 層');
  assert.ok(Math.abs(c.skill2WindMoveFactor(e) - 0.2) < 1e-9, '移動速度 -80%');
  assert.ok(Math.abs(c.skill2WindRendHitFactor(e) - 0.5) < 1e-9, '命中率 -50%');
  const dot = c.sgFindDot(e, 'sgWindCut');
  assert.ok(dot, '掛上風切的持續傷害');
  const body = 500 * VS(1);
  assert.ok(Math.abs(dot.dps * 0.5 - body * VS(3, 'cutPct')) < 1e-6, '每 0.5 秒 ＝ 真空斬傷害的 cutPct%');
  assert.equal(c.STATUS.sgWindCut.elem, 'wind', '風切的持續傷害為風系');
});

test('【風切】的命中折減掛在 monsterAtkCfg（敵人的普攻與技能一體變不準）', () => {
  const c = loadContext(); stubHits(c); stubVfx(c);
  setLevels(c, 'vacuumslash', [1, 1, 1, 0, 0, 0, 0]); equip(c, 'vacuumslash');
  const p = playerEnt(); c.FIELD.player = p;
  const e = enemy(1e9, 2 * M, 0);
  e.hit = 100;
  assert.equal(c.monsterAtkCfg(e).hit, 100, '未中風切時命中率不變');
  c.castSkill2(p, [e], 'vacuumslash', 'mv-float');
  assert.equal(c.monsterAtkCfg(e).hit, 50, '風切期間命中率折半');
});

test('【迴旋斬】：改為打自身周圍一整圈，且傷害額外累加', () => {
  const c = loadContext(); const calls = stubHits(c); const specs = stubVfx(c);
  forceRolls(c, 0.999);                      // 真空爆震的機率段不觸發，命中數才可預期
  setLevels(c, 'vacuumslash', [1, 1, 1, 1, 0, 0, 0]); equip(c, 'vacuumslash');
  const p = playerEnt(); c.FIELD.player = p;
  const all = [enemy(1e9, 2 * M, 0, 'a'), enemy(1e9, -2 * M, 0, 'b'),
    enemy(1e9, 0, 3 * M, 'c'), enemy(1e9, 0, -3 * M, 'd')];
  c.castSkill2(p, all, 'vacuumslash', 'mv-float');
  assert.equal(calls.length, 4 * 2, '前後左右全部命中（真空爆震 Lv.1 ＝ 每個目標 2 次）');
  assert.ok(Math.abs(calls[0].atk - 500 * (VS(1) + VS(4))) < 1e-6, '第一階＋第四階 pct%');
  assert.ok(specs.some((s) => s.variant === 'wind-spin'), '特效改為環繞周身的一整圈');
});

test('【迴旋三重奏】：連續三圈，半徑由第四階 m 起每圈再擴大第五階 m', () => {
  const c = loadContext(); const calls = stubHits(c); const specs = stubVfx(c);
  forceRolls(c, 0.999);            // 不足 1 次的機率段一律不觸發 → 2 次追加＝共 3 圈
  setLevels(c, 'vacuumslash', [1, 1, 1, 1, 1, 0, 0]); equip(c, 'vacuumslash');
  const p = playerEnt(); c.FIELD.player = p;
  /* 圈半徑讀幾何欄（曾為 6／12／18 米）：第四階 m 為第一圈，第五階 m 為每圈增量。 */
  const R1 = c.SKILLS2.vacuumslash.tiers[3].fx.m, STEP = c.SKILLS2.vacuumslash.tiers[4].fx.m;
  const inner = enemy(1e9, 5 * M, 0, '內');   /* 施法距離 castM 內，且在第一圈內 */
  const mid = enemy(1e9, (R1 + STEP - 1) * M, 0, '中');
  const outer = enemy(1e9, (R1 + 2 * STEP - 1) * M, 0, '外');
  c.castSkill2(p, [inner, mid, outer], 'vacuumslash', 'mv-float');
  assert.equal(specs.filter((s) => s.variant === 'wind-spin').length, 1, '施放當下只結算第一圈');
  assert.equal(calls.filter((x) => x.ent === outer).length, 0, '尚未到第三圈不得提前造成傷害');
  run(c, p, [inner, mid, outer], 2 * c.SG_VACUUM_WAVE_MS / 1000 + 0.1);   /* 每圈間隔讀常數（曾為 0.25 秒） */
  const rings = specs.filter((s) => s.variant === 'wind-spin').map((s) => s.area && s.area.r);
  assert.deepEqual(rings, [c.bfMeterPx(R1), c.bfMeterPx(R1 + STEP), c.bfMeterPx(R1 + 2 * STEP)], '每圈再擴大第五階 m');
  // 真空爆震 Lv.1 ＝ 每圈對每個目標 2 次
  assert.equal(calls.filter((x) => x.ent === inner).length, 3 * 2, '最內圈的敵人三圈都被打到');
  assert.equal(calls.filter((x) => x.ent === outer).length, 1 * 2, '最外圈只有第 3 圈打得到');
});

test('【無限風切】：層數上限開放到 3，且每層加傷', () => {
  const c = loadContext(); stubHits(c); stubVfx(c);
  setLevels(c, 'vacuumslash', [1, 1, 1, 0, 0, 0, 0]); equip(c, 'vacuumslash');
  const p = playerEnt(); c.FIELD.player = p;
  const e = enemy(1e9, 2 * M, 0);
  c.castSkill2(p, [e], 'vacuumslash', 'mv-float');
  c.castSkill2(p, [e], 'vacuumslash', 'mv-float');
  assert.equal(c.sgWindRendStacks(e), 1, '未點第 6 階時不得疊層');
  const dps1 = c.sgFindDot(e, 'sgWindCut').dps;

  const c2 = loadContext(); stubHits(c2); stubVfx(c2);
  setLevels(c2, 'vacuumslash', [1, 1, 1, 1, 1, 1, 0]); equip(c2, 'vacuumslash');
  const p2 = playerEnt(); c2.FIELD.player = p2;
  const e2 = enemy(1e9, 2 * M, 0);
  for (let i = 0; i < 5; i++) c2.castSkill2(p2, [e2], 'vacuumslash', 'mv-float');
  assert.equal(c2.sgWindRendStacks(e2), 3, '上限 3 層');
  assert.ok(Math.abs(c2.skill2WindMoveFactor(e2) - 0.2) < 1e-9, '緩速不隨層數提高，仍是 -80%');
  const dot2 = c2.sgFindDot(e2, 'sgWindCut');
  const body2 = 500 * (VS(1) + VS(4));
  const per = body2 * VS(3, 'cutPct') / 0.5;
  const extra = body2 * VS(6) / 0.5;   // 無限風切 Lv.1 每層追加 pct%
  assert.ok(Math.abs(dot2.dps - (per + 2 * extra)) < 1e-6, '3 層 ＝ 單層 + 2 × 每層追加');
  assert.ok(dot2.dps > dps1, '疊層後的每跳傷害更高');
});

test('【虛空斬】：四道順時針、半徑每秒擴大 4 米的環繞場域', () => {
  const c = loadContext(); const calls = stubHits(c); const specs = stubVfx(c);
  setLevels(c, 'vacuumslash', [1, 1, 1, 1, 1, 1, 1]); equip(c, 'vacuumslash');
  const p = playerEnt(); c.FIELD.player = p;
  const e = enemy(1e9, 2 * M, 0);
  c.castSkill2(p, [e], 'vacuumslash', 'mv-float');
  const discs = c.SKILL2_RT.orbits;
  assert.equal(discs.length, 4, '文檔：斬出 4 道虛空斬擊');
  assert.ok(discs.every((d) => d.rings[0].spin > 0), '4 道皆順時針旋轉');
  assert.ok(discs.every((d) => Math.abs(d.rings[0].spin - Math.PI * 2) < 1e-9), '每秒 1 圈');
  assert.equal(new Set(discs.map((d) => d.startAng.toFixed(9))).size, 4, '4 道使用獨立初始相位');
  const phase0 = discs[0].startAng;
  discs.forEach((d, i) => assert.ok(Math.abs(d.startAng - (phase0 + Math.PI * 2 * i / 4)) < 1e-9,
    `第 ${i + 1} 道位於圓周的 ${i * 90} 度位置`));
  assert.equal(discs[0].rings[0].r, c.bfMeterPx(6), '起始半徑 6 米');
  assert.equal(discs[0].growPxPerSec, c.bfMeterPx(4), '每秒向外擴大 4 米');
  const before = discs[0].rings[0].r;
  run(c, p, [e], 1);
  assert.ok(Math.abs(c.SKILL2_RT.orbits[0].rings[0].r - (before + c.bfMeterPx(4))) < 1e-6,
    '每秒加長 4 米（逐 tick 平滑累加）');
  assert.ok(calls.some((x) => Math.abs(x.atk - 500 * VS(7)) < 1e-6), '碰到的敵人吃第七階 pct% 風系傷害');
  const voidSpecs = specs.filter((s) => s.variant === 'void-disc');
  assert.equal(voidSpecs.length, 4, '送出 4 道虛空斬的環繞特效');
  assert.ok(voidSpecs.every((s) => s.dur === 6), '顯示層收到技能表的完整 6 秒壽命');
  assert.ok(voidSpecs.every((s) => s.area.spin === 1), '顯示層 4 道皆順時針');
  assert.ok(voidSpecs.every((s) => s.area.grow === c.bfMeterPx(4)), '顯示層每秒擴大 4 米');
  assert.equal(new Set(voidSpecs.map((s) => s.area.id)).size, 4, '顯示層保留 4 道獨立節點');
  run(c, p, [e], 4);
  assert.equal(c.SKILL2_RT.orbits.length, 4, '持續 5 秒時四道虛空斬仍在作用');
  run(c, p, [e], 1.1);
  assert.equal(c.SKILL2_RT.orbits.length, 0, '超過 6 秒才清除虛空斬場域');
  assert.ok(p.buffs.sgVoidBlade, '剩餘時間投影成狀態（比照火狩）');
});

/* ---- 暴風屏障 ---- */

test('暴風屏障：每一拍給護盾，且期間帶傷害減免', () => {
  const c = loadContext(); stubHits(c); stubVfx(c);
  setLevels(c, 'stormbarrier', [1, 0, 0, 0, 0, 0, 0]); equip(c, 'stormbarrier');
  const p = playerEnt(); c.FIELD.player = p; c.FIELD.enemies = [];
  const e = enemy(1e9, 5 * M, 0);
  c.castSkill2(p, [e], 'stormbarrier', 'mv-float');
  assert.ok(p.shield > 0, '施放當下就先給一拍護盾（不必等 0.5 秒）');
  const first = p.shield;
  assert.ok(Math.abs(first - 1000 * SB(1, 'shield') / 100) < 1e-6, '最大生命 shield%');
  assert.equal(c.buffVal(p, 'sgStormBarrier'), SB(1, 'red'), '傷害減免 red%');
  assert.ok(Math.abs(c.skill2DamageTakenMultiplier(p) - (1 - SB(1, 'red') / 100)) < 1e-9, '減免掛在我方受擊乘區');
  run(c, p, [e], c.SKILLS2.stormbarrier.tiers[0].fx.gap + 0.1);   /* 節拍讀幾何欄 gap（曾為 0.5 秒） */
  assert.ok(p.shield > first, '每一拍再疊一次護盾');
});

test('【暴風撕裂】＋【亂風切】：每一拍打周圍並附加風切', () => {
  const c = loadContext(); const calls = stubHits(c); stubVfx(c);
  forceRolls(c, 0);
  setLevels(c, 'stormbarrier', [1, 1, 1, 0, 0, 0, 0]); equip(c, 'stormbarrier');
  const p = playerEnt(); c.FIELD.player = p;
  const near = enemy(1e9, 5 * M, 0, '近');
  const far = enemy(1e9, 20 * M, 0, '遠');
  c.FIELD.enemies = [near, far];
  c.castSkill2(p, [near, far], 'stormbarrier', 'mv-float');
  assert.ok(calls.some((x) => x.ent === near), '半徑 8 米內的敵人被撕裂');
  assert.ok(!calls.some((x) => x.ent === far), '範圍外不受影響');
  assert.ok(Math.abs(calls[0].atk - 500 * SB(2, 'pct') / 100) < 1e-6, 'matk × 第二階 pct%');
  assert.ok(c.sgWindRendOn(near), '亂風切：周圍的敵人被附加風切');
});

test('【暴風之刃】：屏障期間受擊機率射出風刃，且固定為風刃第 1 階的值', () => {
  const c = loadContext(); const calls = stubHits(c); stubVfx(c);
  forceRolls(c, 0);   // 機率必中
  setLevels(c, 'stormbarrier', [1, 1, 1, 1, 0, 0, 0]); equip(c, 'stormbarrier');
  const p = playerEnt(); c.FIELD.player = p;
  const e = enemy(1e9, 5 * M, 0);
  c.FIELD.enemies = [e];
  c.castSkill2(p, [e], 'stormbarrier', 'mv-float');
  c.skills2OnPlayerDamaged(e, p, 100, false, { dmg: 100 }, 'mv-float');
  assert.equal(c.SKILL2_RT.projectiles.length, 1, '射出一道貫穿風刃');
  run(c, p, [e], 2);
  const blade = calls.filter((x) => Math.abs(x.atk - 500 * WB(1)) < 1e-6);
  assert.ok(blade.length >= 1, '傷害＝暴風屏障的魔攻 × 風刃第 1 階 Lv.1 的 pct%');
  // 屏障結束後就不再射出
  c.SKILL2_RT.barrier = null;
  const n = c.SKILL2_RT.projectiles.length;
  c.skills2OnPlayerDamaged(e, p, 100, false, { dmg: 100 }, 'mv-float');
  assert.equal(c.SKILL2_RT.projectiles.length, n, '沒有屏障就不會射出');
});

test('【風切擴散】：風切結束後擴散給附近的敵人', () => {
  const c = loadContext(); stubHits(c); stubVfx(c);
  forceRolls(c, 0);
  setLevels(c, 'stormbarrier', [1, 1, 1, 1, 1, 0, 0]); equip(c, 'stormbarrier');
  const p = playerEnt(); c.FIELD.player = p;
  const a = enemy(1e9, 3 * M, 0, 'a');
  const b = enemy(1e9, 5 * M, 0, 'b');
  c.FIELD.enemies = [a, b];
  c.castSkill2(p, [a], 'stormbarrier', 'mv-float');
  assert.ok(c.sgWindRendOn(a), 'a 先中風切');
  // 讓風切自然結束（4 秒），期間把屏障關掉避免重塗
  c.SKILL2_RT.barrier = null;
  run(c, p, [a, b], 5);
  assert.ok(!c.sgWindRendOn(a), '風切已結束');
  assert.ok(c.sgWindRendOn(b), '結束後擴散給附近的 1 個敵人');
});

test('【颶風屏障】：護盾與第 1 階相加', () => {
  const c = loadContext(); stubHits(c); stubVfx(c);
  setLevels(c, 'stormbarrier', [1, 1, 1, 1, 1, 1, 0]); equip(c, 'stormbarrier');
  const p = playerEnt(); c.FIELD.player = p; c.FIELD.enemies = [];
  const e = enemy(1e9, 5 * M, 0);
  c.castSkill2(p, [e], 'stormbarrier', 'mv-float');
  assert.ok(Math.abs(p.shield - 1000 * (SB(1, 'shield') + SB(6, 'shield')) / 100) < 1e-6, '第一階＋第六階 shield% 最大生命');
});

test('【暴風神體】：減免與屏障先相加再乘算，且風系傷害額外乘算', () => {
  const c = loadContext(); const calls = stubHits(c); stubVfx(c);
  setLevels(c, 'stormbarrier', [1, 1, 1, 1, 1, 1, 1]); equip(c, 'stormbarrier');
  const p = playerEnt(); c.FIELD.player = p;
  const e = enemy(1e9, 5 * M, 0);
  c.FIELD.enemies = [e];
  c.castSkill2(p, [e], 'stormbarrier', 'mv-float');
  const godRed = SB(7, 'red'), redSum = SB(1, 'red') + godRed;
  assert.equal(c.buffVal(p, 'sgStormGod'), godRed, '神體減免 red%');
  assert.ok(Math.abs(c.skill2WindDamageRedPct(p) - redSum) < 1e-9, '風系減免先相加');
  assert.ok(Math.abs(c.skill2DamageTakenMultiplier(p) - Math.max(0.01, 1 - redSum / 100)) < 1e-9, '相加後夾在 99%，成為一個獨立乘區');
  const amped = calls[calls.length - 1].aCfg;
  assert.ok(amped.skillElemAmp && Math.abs(amped.skillElemAmp.wind - (1 + SB(7, 'pct') / 100)) < 1e-9,
    '風系傷害 ×(1＋第七階 pct%)');
  assert.ok(!amped.skillElemAmp.ice, '只放大風系，不動其他屬性');
});

/* ---- 既有行為不得回歸 ---- */

test('沒有任何風系來源時，三個共用收斂點完全等於改造前', () => {
  const c = loadContext();
  const e = enemy(1e9, 5 * M, 0);
  const p = playerEnt();
  assert.equal(c.skill2WindMoveFactor(e), 1);
  assert.equal(c.skill2SlowMoveFactor(e), 1);
  assert.equal(c.skill2WindRendHitFactor(e), 1);
  assert.equal(c.skill2DamageTakenMultiplier(p), 1);
  assert.equal(c.skill2WindDamageRedPct(p), 0);
  const aCfg = { skillElem: 'wind' };
  assert.equal(c.skill2WindAmpACfg(aCfg, p), aCfg, '沒有神體就不建立乘區');
  assert.ok(!aCfg.skillElemAmp);
});

test('場域消散的階序結算只屬於火龍捲（追擊場域不再誤播火焰衝擊波）', () => {
  const c = loadContext(); const calls = stubHits(c); const specs = stubVfx(c);
  setLevels(c, 'icearrow', [1, 1, 1, 1, 1, 1, 1]); equip(c, 'icearrow');
  const p = playerEnt(); c.FIELD.player = p;
  const e = enemy(1e9, 5 * M, 0);
  c.castSkill2(p, [e], 'icearrow', 'mv-float');
  const before = specs.length;
  run(c, p, [e], 8);   // 追蹤冰箭場域（6 秒）到期
  assert.ok(!specs.slice(before).some((s) => s.variant === 'firepillar-impact'),
    '追蹤冰箭的場域消散不得播出火龍捲的衝擊波特效');
  assert.ok(calls.length > 0, '（場域本身仍然照常命中）');
});
