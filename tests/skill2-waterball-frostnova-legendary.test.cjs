/* 傳奇進化第十批（2026-08-28）：水流彈（法器）／冰霜新星（雙手杖）
   設計來源：使用者提供的 Google 試算表〈傳奇進化〉頁籤的水流彈、冰霜新星兩段。
   守住的事：
     1. 水流彈五個傳奇：水流連彈（顆數）、冰霜擴散（爆散改為冰霜新星）、
        寒霜湧動（寒霜可疊過凍結門檻＋額外層增傷）、激流（彈射次數與速度）、
        水龍勢（命中機率捲起水龍捲）
     2. 水流彈三個超神：水牢天瀑（圈內減益＋遠程減傷）、怒海狂濤（門檻觸發巨大水龍捲）、
        海淵葬界（永久領域逐拍塗寒霜＋領域內額外疊層）
     3. 冰霜新星五個傳奇：碎冰（範圍）、雙冰爆＋寒潮（機率相加的再爆發）、
        寒冰衝擊（擊殺凍結敵人昇起冰錐）、凜冬寒霜（暴風雪塗寒霜＋寒霜傷害共用層）
     4. 冰霜新星三個超神：無限新星（免費自動施放＋傷害乘區）、極致之冰（冰晶共鳴）、
        冰皇領域（暴風雪放大＋逐秒昇起冰錐）

   ⚠️ 本檔只驗「機制有沒有接上」，不驗「數字調校得對不對」（那是參數表的事）。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
/* 數值期望讀 Skills2.csv：倍率由使用者在 Excel 調整，寫死只會隨平衡失效。 */
const table = require('./helpers/skill-table.cjs');
const M = 10; // 1 米 ＝ 10 個戰場單位（bfMeterPx）

function loadContext() {
  const context = {
    console,
    Math: Object.create(Math),
    setTimeout() {}, clearTimeout() {},
    document: { addEventListener() {}, getElementById() { return null; }, querySelectorAll() { return []; } },
    UI: { dirty: {} },
    blog() {}, floatText() {}, trackDps() {}, recordRunDamage() {}
  };
  context.window = context;
  vm.createContext(context);
  ['js/util.js', 'js/strings_data.js', 'js/strings.js', 'js/data.js', 'js/status.js', 'js/formula.js', 'js/battlefield.js', 'js/combat.js',
    'js/skills.js', 'js/skills2.js', 'js/legendary.js']
    .forEach((file) => vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), context, { filename: file }));
  context.G = { player: { gold: 0, skills2: { levels: {}, ult: {} }, loadout: [] }, stage: { current: 1 } };
  context.BASE_STATS = {
    atk: 1000, matk: 500, hp: 1000, mp: 500, level: 10, aspd: 2, cdr: 0,
    critRate: 0, critDmg: 150, hit: 100, tenacity: 0, shieldEff: 0,
    hpRegen: 0, mpRegen: 0, lifesteal: 0, manaSteal: 0,
    passives: {}, elemAtk: null, elemDmgPct: 0, elemDmgUp: {},
    eliteDmg: 0, bossDmg: 0, normalDmg: 0, totalDmgPct: 0, dmgVsElem: null,
    aoeDmg: 0, globalDmgRed: 0, legendaryEffects: {}, legendaryEffectMults: {}
  };
  context.getStats = () => context.BASE_STATS;
  context.GT = 0;
  context.markSkillReady = () => {};
  return context;
}

function enemy(hp, x, y, name) {
  return {
    name: name || '測試怪', maxHp: hp, hp, def: 0, mdef: 0, level: 1,
    effects: {}, buffs: {}, dots: [], resist: {}, ctrlRes: 0,
    elite: false, isBoss: false,
    pos: (x === undefined) ? undefined : { x, y }
  };
}
function playerEnt() {
  /* 法力給足：高階施法消耗依表格已到 1500，這裡驗機制不驗法力。 */
  return { hp: 1000, mp: 1e9, shield: 0, shieldMax: 0, skillCds: {}, buffs: {}, dots: [], effects: {}, _lockTarget: null };
}
/* 命中紀錄：resolveHit 是所有「一次攻擊」的唯一出口，因此數這裡就等於數命中。 */
function stubHits(c) {
  const calls = [];
  c.resolveHit = function (attacker, defender, aCfg) {
    calls.push({ ent: defender, atk: aCfg.atk, total: aCfg.totalDmgPct || 0, elem: aCfg.skillElem });
    return { dmg: 100, crit: false, miss: false, blocked: false, killed: false };
  };
  c.applySkillFinalDamageMultiplier = function () {};
  return calls;
}
/* 一擊必殺版：驗「擊殺當下」的效果（寒冰衝擊的冰錐）用。 */
function stubLethalHits(c) {
  const calls = [];
  c.resolveHit = function (attacker, defender, aCfg) {
    calls.push({ ent: defender, atk: aCfg.atk });
    defender.hp = 0;
    return { dmg: 1, crit: false, miss: false, blocked: false, killed: true };
  };
  c.applySkillFinalDamageMultiplier = function () {};
  return calls;
}
function stubVfx(c) {
  const specs = [];
  c.playCombatVfx = (spec) => specs.push(spec);
  c.enemyEventFloatTarget = (ent) => ent.name;
  c.playerEventFloatTarget = (sel) => sel;
  c.floatEnemyEvent = () => {};
  c.floatPlayerEvent = () => {};
  return specs;
}
function tickCtx(c, p, enemies) {
  return { pEnt: p, getEnemies: () => enemies, floatSel: 'mv-float', onDeaths() {}, onDamage() {} };
}
function advance(c, p, enemies, seconds, step) {
  const dt = step || 0.05;
  for (let t = 0; t < seconds - 1e-9; t += dt) {
    c.GT = +(c.GT + dt).toFixed(4);
    c.tickSkill2(dt, tickCtx(c, p, enemies));
  }
}
function setLevels(c, gid, levels) { c.G.player.skills2.levels[gid] = levels.slice(); }
function maxLevels(c, gid) { setLevels(c, gid, [10, 10, 10, 10, 10, 10, 10]); }
function equip(c, gid) { c.G.player.loadout = [c.SG_PREFIX + gid]; }
function setUlt(c, gid, id, lv) {
  c.G.player.skills2.ult[gid] = { pick: c.sgUltIndexOfId(gid, id), lv: lv === undefined ? 1 : lv };
}
function setLegendary(c, keys) {
  const on = {};
  (keys || []).forEach((k) => { on[k] = true; });
  c.BASE_STATS = Object.assign({}, c.BASE_STATS, { legendaryEffects: on, legendaryEffectMults: {} });
}
function frostStacks(ent) {
  const b = ent.buffs && ent.buffs.sgFrost;
  return b ? (b.stacks || 0) : 0;
}
/* 每個來源（技能）各掛一顆凍傷 dot、共用寒霜層數；gid 指定取哪個來源的。 */
function frostDot(c, ent, gid) {
  return (ent.dots || []).filter((d) => d.sid === 'sgFrostBite' && d.until > c.GT &&
    (!gid || d.sourceKey === 'skill2:' + gid))[0] || null;
}
function grounds(c, gid, kind) {
  return c.SKILL2_RT.grounds.filter((f) => f.gid === gid && f.kind === kind);
}

/* ===========================================================================
   1) 水流彈的五個傳奇特效
   =========================================================================== */

test('【水流連彈】：水流彈的發射顆數 +2', () => {
  function shots(keys) {
    const c = loadContext();
    const specs = stubVfx(c);
    stubHits(c);
    setLegendary(c, keys);
    c.chance = () => false;               // 不足 1 顆的擲骰一律失敗，顆數才數得準
    maxLevels(c, 'waterball');
    equip(c, 'waterball');
    const p=playerEnt(), es=[enemy(1e9,40,0,'a')];c.FIELD.player=p;
    c.castSkill2(p, es, 'waterball', 'mv-float');
    advance(c,p,es,1.5); // 同一個敵人無其他彈射目標；等所有錯開的水彈真正起飛
    return specs.filter((s) => s.fxKind === 'projectile' && s.variant === 'waterball').length;
  }
  const base = shots([]);
  assert.ok(base > 0);
  assert.equal(shots(['waterballVolley']), base + 2, '顆數 +2（與【三重流水】相加）');
});

test('【冰霜擴散】：爆散改為冰霜新星（範圍 +30%、層數改用新星第 1 階、畫法換成新星）', () => {
  function burst(keys) {
    const c = loadContext();
    const specs = stubVfx(c);
    stubHits(c);
    setLegendary(c, keys);
    c.chance = () => false;
    setLevels(c, 'waterball', [10, 10, 10, 10, 0, 0, 0]); // 只到【寒流爆散】：一顆、一次爆散
    equip(c, 'waterball');
    const e = enemy(1e9, 40, 0, 'a');
    const p=playerEnt();p.pos={x:0,y:0};c.FIELD.player=p;
    c.castSkill2(p, [e], 'waterball', 'mv-float');
    advance(c,p,[e],.1);
    const b = specs.filter((s) => s.fxKind === 'burst')[0];
    return { variant: b.variant, r: b.area.r, stacks: frostStacks(e) };
  }
  const base = burst([]);
  const nova = burst(['waterballNovaBurst']);
  assert.equal(base.variant, 'water-burst');
  assert.equal(base.r, 6 * M, 'Excel表定爆散半徑六米');
  assert.equal(base.stacks, 1, '表定塗 1 層寒霜');
  assert.equal(nova.variant, 'frost-nova', '畫法換成冰霜新星的既有變體');
  assert.equal(Math.round(nova.r), Math.round(6 * M * 1.3), '爆散半徑 +30%');
  assert.equal(nova.stacks, 2, '層數改用冰霜新星第 1 階的層數');
});

test('【寒霜湧動】：額外上限層數也納入寒霜總層數增傷', () => {
  function stack(keys) {
    const c = loadContext();
    stubVfx(c); stubHits(c);
    setLegendary(c, keys);
    c.chance = () => false;
    setLevels(c, 'waterball', [10, 10, 10, 0, 0, 0, 0]); // 單體：一次施放剛好塗 1 層
    equip(c, 'waterball');
    const p = playerEnt();
    const e = enemy(1e9, 40, 0, 'a');
    for (let i = 0; i < 12; i++) c.castSkill2(p, [e], 'waterball', 'mv-float');
    advance(c,p,[e],.1);
    const dot = frostDot(c, e);
    return { stacks: frostStacks(e), dps: dot ? dot.dps : 0 };
  }
  const base = stack([]);
  const over = stack(['waterballFrostSurge']);
  assert.equal(base.stacks, 5, '表定疊到 5 層（＝凍結門檻）為止');
  assert.equal(over.stacks, 10, '額外再疊 5 層');
  // 水流彈 Lv.10：5 層＝450%，10 層＝700%，比例 700／450＝1.56。
  assert.equal(Math.round(over.dps / base.dps * 100) / 100, 1.56, '額外層數依寒霜總層數納入公式');
});

test('【海淵葬界】：表定額外層數上限會進入寒霜凍傷公式', () => {
  const c = loadContext();
  maxLevels(c, 'waterball');
  equip(c, 'waterball');
  setUlt(c, 'waterball', 'abyssBurial', 10);
  const e = enemy(1e9);
  const spec = c.sgFrostSpec(c.SKILLS2.waterball, c.G.player.skills2.levels.waterball, 2, 2000);
  const cap = c.sgFrostMaxStacks(spec.slot) + Math.floor(c.sgUltVal(c.sgUlt('waterball', 'abyssBurial'), 'stacks'));
  c.sgApplyFrost(e, spec, cap + 10);
  const dot = frostDot(c, e, 'waterball');
  assert.equal(frostStacks(e), cap, '基礎上限＋海淵額外層數');
  assert.ok(dot, '寒霜凍傷存在');
  const f = spec.frostFormula;   // 表定 frostPct／frostPctPer
  assert.ok(Math.abs(dot.dps * dot.interval - 2000 * (f.basePct * cap + f.perLevelPct * 10) / 100) < 1e-9,
    '每跳＝B ×（單層%×層數＋每級%×10）');
});

test('寒霜總層數跨技能來源共用', () => {
  const c = loadContext();
  setLevels(c, 'frostnova', [1, 0, 0, 0, 0, 0, 0]);
  maxLevels(c, 'waterball');
  equip(c, 'waterball');
  const e = enemy(1e9);
  const novaSpec = c.sgFrostSpec(c.SKILLS2.frostnova, c.G.player.skills2.levels.frostnova, 0, 775);
  const waterSpec = c.sgFrostSpec(c.SKILLS2.waterball, c.G.player.skills2.levels.waterball, 2, 2000);
  c.sgApplyFrost(e, novaSpec, 2);
  c.sgApplyFrost(e, waterSpec, 1);
  const dot = frostDot(c, e, 'waterball');
  assert.equal(frostStacks(e), 3, '冰霜新星 2 層＋水流彈 1 層');
  const f = waterSpec.frostFormula;
  assert.ok(Math.abs(dot.dps * dot.interval - 2000 * (f.basePct * 3 + f.perLevelPct * 10) / 100) < 1e-9,
    '水流彈凍傷使用跨技能共用的 3 層');
});

test('【激流】：彈射次數 +2，且每一段彈射的飛行時間 ÷1.3', () => {
  function run(keys) {
    const c = loadContext();
    const specs = stubVfx(c);
    stubHits(c);
    setLegendary(c, keys);
    c.chance = () => false;
    c.Math.random = () => 0;               // 彈射目標固定，兩組才比得出速度差
    setLevels(c, 'waterball', [10, 10, 10, 10, 0, 0, 0]);
    equip(c, 'waterball');
    const es = [];
    for (let i = 0; i < 10; i++) es.push(enemy(1e9, 200 + i * 30, 0, 'e' + i));
    const p=playerEnt();c.FIELD.player=p;
    c.castSkill2(p, es, 'waterball', 'mv-float');
    advance(c,p,es,3);
    const hops = specs.filter((s) => s.variant === 'waterball').slice(1);
    return { hops: hops.length, travel: hops[0].travelMs[0] };
  }
  const base = run([]);
  const fast = run(['waterballTorrent']);
  assert.equal(fast.hops, base.hops + 2, '彈射次數 +2');
  assert.ok(Math.abs(fast.travel - base.travel / 1.3) <= 1, '彈射速度 +30%，允許毫秒四捨五入');
});

test('【水龍勢】：命中時機率在目標處捲起一道水龍捲（段數與傷害由特效自己給）', () => {
  const c = loadContext();
  stubVfx(c); stubHits(c);
  setLegendary(c, ['waterballTornado']);
  c.chance = (pct) => pct === 10;          // 只讓水龍勢的擲骰過關
  setLevels(c, 'waterball', [10, 10, 10, 0, 0, 0, 0]); // 第 7 階關掉：場上只會有特效捲出來的那些
  equip(c, 'waterball');
  const p=playerEnt(),es=[enemy(1e9,40,0,'a')];c.FIELD.player=p;
  c.castSkill2(p, es, 'waterball', 'mv-float');
  advance(c,p,es,.1);
  const list = grounds(c, 'waterball', 'tornado');
  assert.equal(list.length, 1, '一次命中捲起一道');
  assert.equal(list[0].hits, 4, '4 段');
  assert.equal(list[0].radius, 5 * M, '半徑沿用【水龍捲】的表定值');
  assert.equal(list[0].dmgVal, c.BASE_STATS.matk, '每段 100% 寒冰傷害（群組基礎值）');
});

test('沒裝【水龍勢】就不會捲出水龍捲', () => {
  const c = loadContext();
  stubVfx(c); stubHits(c);
  c.chance = () => true;
  setLevels(c, 'waterball', [10, 10, 10, 0, 0, 0, 0]);
  equip(c, 'waterball');
  c.castSkill2(playerEnt(), [enemy(1e9, 40, 0, 'a')], 'waterball', 'mv-float');
  assert.equal(grounds(c, 'waterball', 'tornado').length, 0);
});

/* ===========================================================================
   2) 水流彈的三個超神進化
   =========================================================================== */

test('【水牢天瀑】：圈內攻擊下降與易傷，圈內外遠程皆減傷、近戰不減傷', () => {
  const c = loadContext();
  stubVfx(c); stubHits(c);
  c.chance = () => false;
  maxLevels(c, 'waterball');
  equip(c, 'waterball');
  setUlt(c, 'waterball', 'waterPrisonFall', 1);
  const p = playerEnt();
  const inside = enemy(1e9, 100, 0, 'in');
  const outside = enemy(1e9, 300, 0, 'out');
  c.castSkill2(p, [inside, outside], 'waterball', 'mv-float');
  assert.equal(c.SKILL2_RT.waterPrison.radius, 20 * M, '水牢半徑 20 米');
  advance(c, p, [inside, outside], 0.6);
  assert.equal(inside.buffs.atkDown.val, 30, '圈內攻擊力 -30%');
  const vuln = lv => table.fx('waterball', 'waterPrisonFall', 'vuln', lv);   // 易傷讀表
  const red = lv => table.fx('waterball', 'waterPrisonFall', 'rangedRed', lv);
  assert.equal(inside.buffs.sgWaterPrison.val, vuln(1), 'Lv.1 易傷＝表定 vuln＋vulnPer');
  assert.equal(outside.buffs.sgWaterPrison, undefined, '圈外不算被關進去');
  for (const e of [inside, outside]) {
    for (const magic of [false, true]) {
      e.magic = magic;
      e.atkRange = 400;
      assert.ok(Math.abs(c.skill2WaterPrisonDamageMultiplier(p, e) - (1 - red(1) / 100)) < 1e-9, '物理／魔法遠程 Lv.1 減傷');
      e.atkRange = 20;
      assert.equal(c.skill2WaterPrisonDamageMultiplier(p, e), 1, '物理／魔法近戰傷害不降低');
    }
  }
});

test('【水牢天瀑】到期後遠程減傷與減益一起解除', () => {
  const c = loadContext();
  stubVfx(c); stubHits(c);
  c.chance = () => false;
  maxLevels(c, 'waterball');
  equip(c, 'waterball');
  setUlt(c, 'waterball', 'waterPrisonFall', 1);
  const p = playerEnt();
  const out = enemy(1e9, 300, 0, 'out');
  c.castSkill2(p, [out], 'waterball', 'mv-float');
  advance(c, p, [out], 7);
  assert.equal(c.SKILL2_RT.waterPrison, null, '到期回收');
  out.atkRange = 400;
  assert.equal(c.skill2WaterPrisonDamageMultiplier(p, out), 1);
});

test('【水牢天瀑】Lv.1／5／10 實際傷害、高塔、卸下與圈內減益數值', () => {
  for (const lv of [1, 5, 10]) {
    const c = loadContext(); stubVfx(c); c.chance = () => false;
    maxLevels(c, 'waterball'); equip(c, 'waterball'); setUlt(c, 'waterball', 'waterPrisonFall', lv);
    const p = playerEnt(); p.hp = 100000;
    const e = enemy(1e9, 100, 0); e.atkRange = 400;
    c.FIELD.player = p; p.pos = { x: 0, y: 0 };
    c.sgCastWaterPrison(p); c.sgTickWaterPrison(tickCtx(c, p, [e]), .05);
    assert.equal(e.buffs.atkDown.val, 30);
    assert.equal(e.buffs.sgWaterPrison.val, table.fx('waterball', 'waterPrisonFall', 'vuln', lv));
    const aCfg = { atk: 1000, dmgType: 'phys', level: 1, hit: 100, critRate: 0 };
    const dCfg = { isPlayer: true, def: 0, mdef: 0, level: 1 };
    const defended = c.resolveHit(e, p, aCfg, dCfg).dmg;
    delete e.pos; // 無座標高塔仍以實際射程分類。
    assert.equal(c.resolveHit(e, p, aCfg, dCfg).dmg, defended);
    c.G.player.loadout = [];
    const full = c.resolveHit(e, p, aCfg, dCfg).dmg;
    assert.equal(defended, Math.round(full * (1 - table.fx('waterball', 'waterPrisonFall', 'rangedRed', lv) / 100)));
    c.sgTickWaterPrison(tickCtx(c, p, [e]), .05);
    assert.equal(c.SKILL2_RT.waterPrison, null);
    assert.equal(p.buffs.sgWaterPrisonDomain, undefined);
  }
});

test('【水牢天瀑】敵人離開後不保留整段水牢減益，易傷與攻擊值真實生效', () => {
  const c = loadContext(); stubVfx(c); c.chance = () => false;
  maxLevels(c, 'waterball'); equip(c, 'waterball'); setUlt(c, 'waterball', 'waterPrisonFall', 1);
  const p = playerEnt(), e = enemy(1e9, 100, 0);
  c.FIELD.player = p; p.pos = { x: 0, y: 0 };
  c.sgCastWaterPrison(p); c.sgTickWaterPrison(tickCtx(c, p, [e]), .05);
  const base = { totalDmgPct: 0 };
  const vuln1 = table.fx('waterball', 'waterPrisonFall', 'vuln', 1);
  assert.equal(c.skill2VulnACfg(base, e).totalDmgPct, vuln1);
  assert.equal(c.buffVal(e, 'atkDown'), 30);
  e.atk = 1000;
  assert.equal(c.monsterAtkCfg(e).atk, 700, '敵人實際攻擊力減少30%');
  const raw = { atk: 1000, dmgType: 'phys', level: 1, hit: 100, critRate: 0, isPlayer: true };
  const full = c.resolveHit(p, e, raw, { def: 0, level: 1 }).dmg;
  const amplified = c.resolveHit(p, e, c.skill2VulnACfg({ ...raw }, e), { def: 0, level: 1 }).dmg;
  assert.equal(amplified, Math.round(full * (1 + vuln1 / 100)), '受到的傷害提高（表定易傷）進入真實結算');
  e.pos.x = 400; c.GT = .56; c.sgTickWaterPrison(tickCtx(c, p, [e]), .56);
  assert.equal(c.buffVal(e, 'sgWaterPrison'), 0);
  assert.equal(c.buffVal(e, 'atkDown'), 0);
});

test('【怒海狂濤】：十二道水龍捲顯示後延遲合併，消耗全部龍捲且不會每一拍重複生成', () => {
  const c = loadContext();
  stubVfx(c); stubHits(c);
  c.chance = () => false;
  maxLevels(c, 'waterball');
  equip(c, 'waterball');
  setUlt(c, 'waterball', 'ragingTide', 1);
  const p = playerEnt();
  const es = [enemy(1e9, 100, 0, 'a')];
  for (let i = 0; i < 12; i++) {
    c.sgSpawnGround(p, c.BASE_STATS, 'waterball', {
      kind: 'tornado', tgt: null, floatSel: 'mv-float', from: { x: 100 + i, y: 0 },
      radius: 5 * M, dmgVal: 1, hits: 200, gap: 5
    });
  }
  advance(c, p, es, 1.5);
  assert.equal(grounds(c, 'waterball', 'tidetornado').length, 0, '第十二道至少先顯示1.5秒');
  advance(c, p, es, .05);
  const giant = grounds(c, 'waterball', 'tidetornado');
  assert.equal(giant.length, 1, '達門檻生成 1 道');
  assert.equal(giant[0].radius, 30 * M, '範圍 30 米');
  const tide = c.sgUlt('waterball', 'ragingTide');
  assert.equal(giant[0].hits, Math.round(c.sgUltVal(tide, 'sec') / tide.def.fx.gap), '持續秒數÷每段間隔（皆讀表）');
  assert.equal(grounds(c, 'waterball', 'tornado').length, 0, '全部普通龍捲已消耗');
  advance(c, p, es, 2);
  assert.equal(grounds(c, 'waterball', 'tidetornado').length, 1, '消耗後未再達門檻，不會重複生成');
});

test('【海淵葬界】：永久領域逐拍塗寒霜，且領域內可額外再疊表定層數', () => {
  function run(withUlt) {
    const c = loadContext();
    stubVfx(c); stubHits(c);
    c.chance = () => false;
    maxLevels(c, 'waterball');
    equip(c, 'waterball');
    if (withUlt) setUlt(c, 'waterball', 'abyssBurial', 1);
    const p = playerEnt();
    const e = enemy(1e9, 100, 0, 'a');
    advance(c, p, [e], 8);
    return frostStacks(e);
  }
  assert.equal(run(false), 0, '沒選超神就不會有領域');
  // 基礎 5 層＋Lv.1 額外上限 floor(stacks＋stacksPer)（讀表）
  const extra = Math.floor(table.fx('waterball', 'abyssBurial', 'stacks', 1));
  assert.equal(run(true), 5 + extra, '領域每一拍塗寒霜，且可疊過凍結門檻');
});

/* ===========================================================================
   3) 冰霜新星的五個傳奇特效
   =========================================================================== */

test('【碎冰】：冰霜新星的攻擊範圍 +20%', () => {
  function radius(keys) {
    const c = loadContext();
    const specs = stubVfx(c);
    stubHits(c);
    setLegendary(c, keys);
    c.chance = () => false;
    setLevels(c, 'frostnova', [10, 10, 0, 0, 0, 0, 0]);
    equip(c, 'frostnova');
    c.castSkill2(playerEnt(), [enemy(1e9, 40, 0, 'a')], 'frostnova', 'mv-float');
    return specs.filter((s) => s.variant === 'frost-nova')[0].area.r;
  }
  const base = radius([]);
  assert.ok(base > 0);
  assert.equal(Math.round(radius(['frostnovaShatter'])), Math.round(base * 1.2));
});

test('【雙冰爆】【寒潮】：兩個特效的機率相加，並在目標處再爆一次新星', () => {
  function run(keys) {
    const c = loadContext();
    const specs = stubVfx(c);
    stubHits(c);
    setLegendary(c, keys);
    const rolls = [];
    c.chance = (pct) => { rolls.push(pct); return true; };
    setLevels(c, 'frostnova', [10, 10, 0, 0, 0, 0, 0]);
    equip(c, 'frostnova');
    const p = playerEnt();
    const e = enemy(1e9, 40, 0, 'a');
    c.castSkill2(p, [e], 'frostnova', 'mv-float');   // 第 1 次施放先塗上寒霜
    rolls.length = 0;
    specs.length = 0;
    c.castSkill2(p, [e], 'frostnova', 'mv-float');   // 第 2 次才會通過「命中前已帶寒霜」
    const echo = specs.filter((s) => s.variant === 'frost-nova' && s.area && s.area.x === 40);
    return { rolls, echo: echo.length };
  }
  const twin = run(['frostnovaTwinBurst']);
  assert.ok(twin.rolls.indexOf(35) >= 0, '單裝【雙冰爆】＝35%');
  assert.ok(twin.echo > 0, '再爆發的圓心是被命中的敵人，不是我方');
  const both = run(['frostnovaTwinBurst', 'frostnovaColdTide']);
  assert.ok(both.rolls.indexOf(55) >= 0, '兩個一起裝＝機率相加');
  const none = run([]);
  assert.equal(none.echo, 0, '沒裝就不會有再爆發');
});

test('【寒冰衝擊】：新星殺死凍結中的敵人時昇起冰錐（沒凍結就不昇）', () => {
  function run(frozen) {
    const c = loadContext();
    stubVfx(c); stubLethalHits(c);
    setLegendary(c, ['frostnovaIceSpike']);
    c.chance = () => false;
    setLevels(c, 'frostnova', [10, 10, 0, 0, 0, 0, 0]);
    equip(c, 'frostnova');
    const e = enemy(1e9, 40, 0, 'a');
    if (frozen) e.buffs.sgFrozen = { val: 0, until: 999, dur: 3, sid: 'sgFrozen', stacks: 1 };
    c.castSkill2(playerEnt(), [e], 'frostnova', 'mv-float');
    return grounds(c, 'frostnova', 'icespike');
  }
  const spikes = run(true);
  assert.equal(spikes.length, 1, '凍結中的敵人被殺死＝昇起 1 根冰錐');
  assert.equal(spikes[0].hits, 4, '4 段');
  assert.equal(spikes[0].radius, 8 * M, '周圍 8 米');
  assert.equal(run(false).length, 0, '沒凍結就不昇');
});

test('【凜冬寒霜】（2026-10-20 改版）：暴風雪對帶寒霜的敵人每層寒霜 +5% 傷害，不再塗寒霜也不放大寒霜傷害', () => {
  const c = loadContext();
  stubVfx(c);
  const calls = stubHits(c);
  setLegendary(c, ['frostnovaWinterFrost']);
  // 生成端：規格只帶「每層 +5%」，不再帶寒霜規格
  const lvs = [10, 10, 10, 10, 10, 10, 10];
  c.sgSpawnBlizzard(playerEnt(), c.getStats(), c.SKILLS2.frostnova, lvs, 'mv-float', c.sgLegend('frostnova'));
  const blizzard = grounds(c, 'frostnova', 'blizzard')[0];
  assert.ok(blizzard, '暴風雪場域應生成');
  assert.equal(blizzard.frostSpec, null, '改版後暴風雪不再塗寒霜');
  assert.equal(blizzard.frostLayerPct, 5, '每層寒霜 +5%');
  const plain = loadContext();
  stubVfx(plain);
  plain.sgSpawnBlizzard(playerEnt(), plain.getStats(), plain.SKILLS2.frostnova, lvs, 'mv-float', {});
  assert.equal(grounds(plain, 'frostnova', 'blizzard')[0].frostLayerPct, 0, '沒裝特效就沒有每層加成');
  assert.equal(c.skill2FrostDmgFactor(), plain.skill2FrostDmgFactor(), '共用層的寒霜傷害不再被放大');
  // 結算端：目標帶 3 層寒霜 → 這一拍吃 +15% 總傷；沒寒霜 → 0
  const victim = enemy(1e9, 40, 0, 'a');
  const bare = enemy(1e9, 40, 0, 'b');
  victim.buffs.sgFrost = { until: c.GT + 10, stacks: 3, val: 20 };
  assert.equal(c.sgFrostStacks(victim), 3);
  c.GT += blizzard.gap;
  c.sgGroundTick(blizzard, [victim, bare], { onDamage() {}, onDeaths() {} });
  const byEnt = (e) => calls.filter((k) => k.ent === e);
  assert.ok(byEnt(victim).length > 0 && byEnt(bare).length > 0, '兩個目標都在暴風雪裡');
  assert.equal(byEnt(victim)[0].total, 15, '總傷加成 ＝ 5% × 3 層');
  assert.equal(byEnt(bare)[0].total, 0, '沒有寒霜的敵人不加成');
});

/* ===========================================================================
   4) 冰霜新星的三個超神進化
   =========================================================================== */

test('【無限新星】：每節拍自動施放 1 次，每次扣法力、不進冷卻，且新星傷害依表增加', () => {
  const c = loadContext();
  stubVfx(c);
  const calls = stubHits(c);
  c.chance = () => false;
  maxLevels(c, 'frostnova');
  equip(c, 'frostnova');
  setUlt(c, 'frostnova', 'infiniteNova', 1);
  const p = playerEnt();
  const es = [enemy(1e9, 40, 0, 'a')];
  const cost = c.skills2ManaCost('frostnova');
  assert.ok(cost > 0, '終極進化列有施法消耗');
  p.mp = cost * 100;
  const mp0 = p.mp;
  const gap = c.sgUltVal(c.sgUlt('frostnova', 'infiniteNova'), 'gap');
  advance(c, p, es, gap * 2.6);
  const casts = (mp0 - p.mp) / cost;
  assert.equal(casts, 2, '2.6 個節拍內自動施放 2 次，每次扣一次施法法力（2026-10-25 起）');
  assert.ok(calls.length >= 2);
  assert.equal(p.skillCds[c.SG_PREFIX + 'frostnova'], undefined, '自動施放不進冷卻');

  const plain = loadContext();
  stubVfx(plain);
  const plainCalls = stubHits(plain);
  plain.chance = () => false;
  maxLevels(plain, 'frostnova');
  equip(plain, 'frostnova');
  const plainPlayer = playerEnt(); plainPlayer.mp = 1e9;
  plain.castSkill2(plainPlayer, [enemy(1e9, 40, 0, 'a')], 'frostnova', 'mv-float');
  // Lv.1 增傷＝表定 pct＋pctPer
  const boost = table.fx('frostnova', 'infiniteNova', 'pct', 1);
  assert.ok(Math.abs(calls[0].atk / plainCalls[0].atk - (1 + boost / 100)) < 1e-9, '新星傷害 ×(1＋增傷%)');
});

test('【無限新星】：法力不足就跳過該次，不補發、不欠帳', () => {
  const c = loadContext();
  stubVfx(c);
  const calls = stubHits(c);
  c.chance = () => false;
  maxLevels(c, 'frostnova');
  equip(c, 'frostnova');
  setUlt(c, 'frostnova', 'infiniteNova', 1);
  const p = playerEnt();
  const es = [enemy(1e9, 40, 0, 'a')];
  const cost = c.skills2ManaCost('frostnova');
  const gap = c.sgUltVal(c.sgUlt('frostnova', 'infiniteNova'), 'gap');
  p.mp = cost - 1;
  advance(c, p, es, gap * 3.2);
  assert.equal(calls.length, 0, '法力不足不施放');
  assert.equal(p.mp, cost - 1, '沒施放就不扣');
  p.mp = cost;
  advance(c, p, es, gap * 1.1);
  assert.ok(calls.length > 0, '補足法力後會施放');
  assert.equal(p.mp, 0, '只付一次，不補發錯過的拍數');
});

test('【極致之冰】：單一凍結敵人也會冰爆並傷害未凍結敵人', () => {
  function run(frozenCount) {
    const c = loadContext();
    stubVfx(c);
    const calls = stubHits(c);
    c.chance = () => false;
    maxLevels(c, 'frostnova');
    equip(c, 'frostnova');
    setUlt(c, 'frostnova', 'crystalResonance', 1);
    const p = playerEnt();
    const es = [enemy(1e9, 100, 0, 'a'), enemy(1e9, 130, 0, 'b')];
    for (let i = 0; i < frozenCount; i++) {
      es[i].buffs.sgFrozen = { val: 0, until: 999, dur: 3, sid: 'sgFrozen', stacks: 1 };
    }
    advance(c, p, es, .6);
    return calls.length;
  }
  assert.equal(run(1), 2, '單一凍結來源也傷害自己及周圍未凍結敵人');
  assert.equal(run(2), 4, '兩個凍結來源各冰爆一次');
});

test('【冰皇領域】：暴風雪範圍依表放大，且每拍在範圍內昇起表定根數的冰錐', () => {
  function side(withUlt) {
    const c = loadContext();
    stubVfx(c); stubHits(c);
    c.chance = () => false;
    maxLevels(c, 'frostnova');
    equip(c, 'frostnova');
    if (withUlt) setUlt(c, 'frostnova', 'iceKingDomain', 1);
    const p = playerEnt();
    const es = [enemy(1e9, 40, 0, 'a')];
    c.castSkill2(p, es, 'frostnova', 'mv-float');
    const blizzard = grounds(c, 'frostnova', 'blizzard')[0];
    advance(c, p, es, 1.2);
    return { len: blizzard.length, spikes: grounds(c, 'frostnova', 'icespike').length };
  }
  const base = side(false);
  const ult = side(true);
  assert.equal(base.spikes, 0, '沒選超神就不會昇起冰錐');
  const fx = JSON.parse(table.row('frostnova', 'iceKingDomain')['效果參數(JSON)']);   // scale／min／max 讀表
  assert.equal(Math.round(ult.len), Math.round(base.len * (1 + fx.scale / 100)), '暴風雪邊長 +scale%');
  assert.ok(ult.spikes >= fx.min && ult.spikes <= fx.max, `每一拍昇起 ${fx.min}～${fx.max} 根：` + ult.spikes);
});

/* ===========================================================================
   5) 資料形狀（部位、關聯技能、超神選項）
   =========================================================================== */

test('十個傳奇特效落在正確的部位與關聯技能，且都帶得動執行期參數鍵', () => {
  const c = loadContext();
  const expect = {
    waterballVolley: ['focus', 'waterball', 'waterballShotAdd'],
    waterballNovaBurst: ['focus', 'waterball', 'waterballBurstNova'],
    waterballFrostSurge: ['focus', 'waterball', 'waterballFrostOver'],
    waterballTorrent: ['focus', 'waterball', 'waterballBounceAdd'],
    waterballTornado: ['focus', 'waterball', 'waterballTornadoProc'],
    frostnovaShatter: ['staff2h', 'frostnova', 'frostnovaScalePct'],
    frostnovaTwinBurst: ['staff2h', 'frostnova', 'frostnovaTwinBurst'],
    frostnovaIceSpike: ['staff2h', 'frostnova', 'frostnovaKillSpike'],
    frostnovaColdTide: ['staff2h', 'frostnova', 'frostnovaColdTide'],
    frostnovaWinterFrost: ['staff2h', 'frostnova', 'frostnovaBlizzardLayer']
  };
  Object.keys(expect).forEach((key) => {
    const def = c.PASSIVE_POOL[key];
    assert.ok(def, key + ' 應在傳奇特效池裡');
    assert.equal(def.legendary, true);
    assert.equal(def.type, 'ice');
    // vm 內建立的陣列跨 realm，deepStrictEqual 會因原型不同而失敗——比字串即可
    assert.deepEqual(Array.from(def.weaponTypes || []), []);
    assert.equal(def.relatedSkill, expect[key][1]);
    assert.ok(Object.prototype.hasOwnProperty.call(def.fx, expect[key][2]), key + ' 的 fx 缺少 ' + expect[key][2]);
  });
});

test('兩個群組各三個超神進化，id 與名稱都對得上設計文檔', () => {
  const c = loadContext();
  assert.equal(c.sgUltDefs('waterball').map((u) => u.id).join(','),
    'waterPrisonFall,ragingTide,abyssBurial');
  assert.equal(c.sgUltDefs('waterball').map((u) => u.name).join(','),
    '水牢天瀑,怒海狂濤,海淵葬界');
  assert.equal(c.sgUltDefs('frostnova').map((u) => u.id).join(','),
    'infiniteNova,crystalResonance,iceKingDomain');
  assert.equal(c.sgUltDefs('frostnova').map((u) => u.name).join(','),
    '無限新星,極致之冰,冰皇領域');
});

test('參數表往返：新增的十個傳奇特效與六個超神進化都落在 CSV 上', () => {
  const affix = fs.readFileSync(path.join(root, 'config/CSV/Equipment_Affix.csv'), 'utf8');
  ['waterballVolley', 'waterballNovaBurst', 'waterballFrostSurge', 'waterballTorrent', 'waterballTornado',
    'frostnovaShatter', 'frostnovaTwinBurst', 'frostnovaIceSpike', 'frostnovaColdTide', 'frostnovaWinterFrost']
    .forEach((key) => assert.ok(affix.indexOf(key) >= 0, 'Equipment_Affix.csv 缺少 ' + key));
  const skills2 = fs.readFileSync(path.join(root, 'config/CSV/Skills2.csv'), 'utf8');
  ['waterPrisonFall', 'ragingTide', 'abyssBurial', 'infiniteNova', 'crystalResonance', 'iceKingDomain']
    .forEach((id) => assert.ok(skills2.indexOf(id) >= 0, 'Skills2.csv 缺少 ' + id));
  const status = fs.readFileSync(path.join(root, 'config/CSV/Status.csv'), 'utf8');
  assert.ok(status.indexOf('sgWaterPrison') >= 0, 'Status.csv 缺少 sgWaterPrison');
});
