const table = require('./helpers/skill-table.cjs');
/* 新版主動技能第六批：雷系三群組（2026-08-17，js/skills2.js）
   守住設計文檔「技能」頁籤〈魔法〉區塊新增的三個群組與其註記：
     連鎖閃電 chainlightning ─ 逐跳彈射的閃電鏈；第 6 階【雷幻身】以自身當中繼點
     落雷術   thunderstrike  ─ 天降打擊；落地才結算，暈眩塗在傷害之後
     雷球     thunderorb     ─ 移動場域＋環繞場域＋天降打擊三形態共用既有基建
   以及使用者於實作前的三項決策：
     - 電殛擴散（連鎖閃電 T5）升級量為每級 +2.5%（文檔的 +25% 判定為少一位小數）
     - 雷幻身（連鎖閃電 T6）的 +50% 為整道鏈恆時生效
     - 雷殞天落（雷球 T7）為「追加」而非「改為」：飛行雷球照常召喚 */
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
  // 魔法技能要看得到魔攻：物攻與魔攻刻意給不同值，才能驗出「吃的是哪一個」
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
function forceRolls(c, value) { c.Math.random = () => value; }   // 0＝機率必中、0.999＝必不中


// 數值／次數測試等待既有抵達佇列；精確時序與取消另有逐 Tick 測試。
function settleChain(c) {
 let guard=0;while(c.SKILL2_RT.meteors.some(m=>m.variant==='lightning-chain-hit')&&guard++<2000){
  const job=c.SKILL2_RT.meteors.filter(m=>m.variant==='lightning-chain-hit').sort((a,b)=>a.at-b.at)[0];
  c.GT=Math.max(c.GT,job.at);c.sgTickMeteors({pEnt:job.pEnt,getEnemies:()=>job.pool,onDeaths(){},onDamage(){}});
 }
 assert.ok(guard<2000,'雷鏈佇列應完成');
}
const M = 10; // 1 米 = 10 個系統距離單位（bfMeterPx）

/* ===========================================================================
   0) 定義表
   =========================================================================== */

test('三個新群組都在表上：雷屬性、魔法傷害、七階、皆為主動技', () => {
  const c = loadContext();
  const cds = Object.fromEntries(['chainlightning','thunderstrike','thunderorb'].map(gid=>[gid,table.number(gid,1,'冷卻時間')]));
  Object.keys(cds).forEach((gid) => {
    const g = c.SKILLS2[gid];
    assert.ok(g, gid + ' 不在 SKILLS2');
    assert.equal(g.dmgType, 'magic', gid + ' 應為魔法傷害');
    assert.equal(g.elem, 'lightning', gid + ' 應為雷屬性');
    assert.equal(g.tiers.length, c.SG_TIER_COUNT);
    assert.equal(g.cd, cds[gid], gid + ' 冷卻時間應與設計文檔一致');
    assert.equal(c.skills2IsPassive(gid), false, gid + ' 是主動技');
  });
});

test('說明模板採用文檔上方的屬性用語「雷電傷害」', () => {
  const c = loadContext();
  const descs = ['chainlightning', 'thunderstrike', 'thunderorb']
    .map((gid) => c.SKILLS2[gid].tiers.map((t) => t.desc).join('\n')).join('\n');
  assert.match(descs, /雷電傷害/);
  assert.ok(!/雷屬性傷害|閃電屬性傷害/.test(descs), '不得混用舊用語');
});

test('電殛擴散的升級量為每級 +2.5%（使用者決策：文檔的 +25% 判定為少一位小數）', () => {
  const c = loadContext();
  const fx = c.SKILLS2.chainlightning.tiers[4].fx;
  assert.equal(fx.pct, 25);
  assert.equal(fx.pctPer, 2.5);
});

test('環體電球的剩餘時間有自己的狀態，不與火狩共用一格', () => {
  const c = loadContext();
  assert.ok(c.STATUS.sgThunderOrb, 'sgThunderOrb 不在狀態表');
  assert.equal(c.STATUS.sgThunderOrb.stack, 'refresh');
  assert.equal(c.STATUS.sgThunderOrb.elem, 'lightning');
  assert.notEqual(c.STATUS.sgThunderOrb.key, c.STATUS.sgFirehunt.key);
});

/* ===========================================================================
   1) 連鎖閃電
   =========================================================================== */

/* 雷系三群組倍率／次數讀 Skills2 表（使用者會調整）；CL／TS 取 Lv.1 表值。 */
const CL = (tier, key, lv = 1) => table.fx('chainlightning', tier, key, lv);
const TS = (tier, key, lv = 1) => table.fx('thunderstrike', tier, key, lv);
const CL_N = CL(1, 'count');                                   // 起手鏈的目標數
const CL_EXTRA = Math.floor(CL(3, 'add'));                      // 雷鳴術追加次數（小數不補）
const CL_N4 = CL_N + Math.floor(CL(4, 'add'));                  // 強化連鎖後的目標數
const CL_DMG2 = 500 * (CL(1, 'pct') + CL(2, 'pct')) / 100;      // 第一＋二階
/* 閃電鏈飛行速度讀「飛行子彈速度」欄（曾為每 244ms 18 米）；M 為每米像素。 */
const CL_SPEED_M = table.number('chainlightning', 1, '飛行子彈速度（米／秒）');

test('連鎖閃電 T1：吃魔攻，在表定數量的目標間彈射，每擊第一階 pct%', () => {
  const c = loadContext();
  const calls = stubHits(c);
  const p = playerEnt();
  const es = [enemy(1e9, 5 * M, 0), enemy(1e9, 8 * M, 0), enemy(1e9, 11 * M, 0),
    enemy(1e9, 14 * M, 0), enemy(1e9, 17 * M, 0)];
  setLevels(c, 'chainlightning', [1, 0, 0, 0, 0, 0, 0]);
  c.castSkill2(p, es, 'chainlightning', 'mv-float');
  settleChain(c);
  assert.equal(calls.length, CL_N, 'count 個目標＝count 擊');
  calls.forEach((call) => assert.ok(Math.abs(call.atk - 500 * CL(1, 'pct') / 100) < 1e-9, '第一階 pct% 魔攻（不是物攻）'));
  const hitSet = new Set(calls.map((call) => call.ent));
  assert.equal(hitSet.size, CL_N, '同一輪不重複跳同一個敵人');
});

test('連鎖閃電 T2：強化閃電與本體傷害累加', () => {
  const c = loadContext();
  const calls = stubHits(c);
  const p = playerEnt();
  const es = [enemy(1e9, 5 * M, 0), enemy(1e9, 8 * M, 0)];
  setLevels(c, 'chainlightning', [1, 1, 0, 0, 0, 0, 0]);
  c.castSkill2(p, es, 'chainlightning', 'mv-float');
  settleChain(c);
  assert.ok(Math.abs(calls[0].atk - CL_DMG2) < 1e-9, '第一階＋第二階 pct% 魔攻');
});

/* 以下的等級陣列一律是累積的：前一階未達 Lv.1 時後續階視為 Lv.0（sgEffectiveLevels），
   因此驗第 N 階時，第 1~N-1 階的效果必然同時生效，期望值要一起算進去。
   另外：Lv.1 已含 1 級升級效果，追加次數／目標數類（add）在 Lv.1 就帶小數
   （雷鳴術 1+0.1＝1.1），小數部分以機率觸發，因此凡是驗「段數」的測試都要先
   forceRolls(0.999) 關掉那一擲，否則段數會忽多忽少。 */

test('連鎖閃電 T3：雷鳴術讓每個被擊中的敵人多吃一次', () => {
  const c = loadContext();
  const calls = stubHits(c);
  const p = playerEnt();
  const es = [enemy(1e9, 5 * M, 0), enemy(1e9, 8 * M, 0), enemy(1e9, 11 * M, 0), enemy(1e9, 14 * M, 0)];
  setLevels(c, 'chainlightning', [1, 1, 1, 0, 0, 0, 0]);
  forceRolls(c, 0.999);       // 關掉 add 小數部分的擲骰，只留整數 1 次
  c.castSkill2(p, es, 'chainlightning', 'mv-float');
  settleChain(c);
  assert.equal(calls.length, CL_N * (1 + CL_EXTRA), 'count 個目標 × (1 + 雷鳴術追加)');
  calls.forEach((call) => assert.ok(Math.abs(call.atk - CL_DMG2) < 1e-9, '含 T2 的傷害'));
});

test('連鎖閃電 T4：強化連鎖讓彈射數 +1（＝多一個目標）', () => {
  const c = loadContext();
  const calls = stubHits(c);
  const p = playerEnt();
  const es = [];
  for (let i = 0; i < 6; i++) es.push(enemy(1e9, (5 + i * 3) * M, 0));
  setLevels(c, 'chainlightning', [1, 1, 1, 1, 0, 0, 0]);
  forceRolls(c, 0.999);
  c.castSkill2(p, es, 'chainlightning', 'mv-float');
  settleChain(c);
  assert.equal(new Set(calls.map((call) => call.ent)).size, CL_N4, '目標數 + 強化連鎖');
  assert.equal(calls.length, CL_N4 * (1 + CL_EXTRA), '目標數 × (1 + T3 追加)');
});

test('連鎖閃電 T5：電殛擴散只在「彈射」時追加，且起手那一擊不算', () => {
  const c = loadContext();
  const calls = stubHits(c);
  const p = playerEnt();
  // 一條直線上六個敵人，彼此相距 3 米（鄰居都在擴散的 6 米內）
  const es = [];
  for (let i = 0; i < 6; i++) es.push(enemy(1e9, (5 + i * 3) * M, 0));
  setLevels(c, 'chainlightning', [1, 1, 1, 1, 1, 0, 0]);
  forceRolls(c, 0.999);
  c.castSkill2(p, es, 'chainlightning', 'mv-float');
  settleChain(c);
  // 目標 ×（本體 + 雷鳴術）＋ 每次彈射各 count 個擴散目標（起手不算彈射）
  const bounces = CL_N4 - 1, spread = bounces * CL(5, 'count');
  assert.equal(calls.length, CL_N4 * (1 + CL_EXTRA) + spread);
  const splash = calls.filter((call) => Math.abs(call.atk - CL_DMG2 * CL(5, 'pct') / 100) < 1e-9);
  assert.equal(splash.length, spread, '擴散傷害＝閃電鏈傷害的第五階 pct%，且起手不算彈射');
});

test('連鎖閃電 T6：無下一個敵人即停止，雷幻身仍保留增傷', () => {
  const c = loadContext();
  const calls = stubHits(c);
  const p = playerEnt();
  const only = enemy(1e9, 5 * M, 0);
  setLevels(c, 'chainlightning', [1, 1, 1, 1, 1, 1, 0]);
  forceRolls(c, 0.999);
  c.castSkill2(p, [only], 'chainlightning', 'mv-float');
  settleChain(c);
  assert.equal(calls.length, 2, '依使用者新規則，只有起手與雷鳴術追加，不透過自身延續');
  calls.forEach((call) => assert.ok(Math.abs(call.atk - (CL_DMG2 + 500 * CL(6, 'pct') / 100)) < 1e-9, '第一＋二＋六階 pct% 魔攻'));

  const c2 = loadContext();
  const calls2 = stubHits(c2);
  setLevels(c2, 'chainlightning', [1, 1, 1, 1, 1, 0, 0]);
  forceRolls(c2, 0.999);
  c2.castSkill2(playerEnt(), [enemy(1e9, 5 * M, 0)], 'chainlightning', 'mv-float');
  settleChain(c2);
  assert.equal(calls2.length, 2, '沒有雷幻身時，單一敵人只吃起手那一段（含雷鳴術追加）');
});

test('連鎖閃電 T7：雷電暴風＝多道鏈、彈射追加、傷害追加（皆讀表）', () => {
  const c = loadContext();
  const calls = stubHits(c);
  const p = playerEnt();
  const es = [];
  for (let i = 0; i < 7; i++) es.push(enemy(1e9, (5 + i * 3) * M, 0));
  setLevels(c, 'chainlightning', [1, 1, 1, 1, 1, 1, 1]);
  forceRolls(c, 0.999);
  c.castSkill2(p, es, 'chainlightning', 'mv-float');
  settleChain(c);
  // 每道鏈：目標 ×（本體 + 雷鳴術）＋ 彈射的擴散；共 count 道
  const n7 = CL_N4 + Math.floor(CL(7, 'add'));
  const perChain = n7 * (1 + CL_EXTRA) + (n7 - 1) * CL(5, 'count');
  assert.equal(calls.length, CL(7, 'count') * perChain, 'count 道 × 每道段數');
  assert.ok(Math.abs(calls[0].atk - (CL_DMG2 + 500 * (CL(6, 'pct') + CL(7, 'pct')) / 100)) < 1e-9, '第一＋二＋六＋七階 pct% 魔攻');
});

test('連鎖閃電 T7：每次彈射有表定機率生成同規格閃電鏈', () => {
  const c = loadContext();
  stubHits(c);
  const specs = stubVfx(c);
  const p = playerEnt();
  const es = [];
  for (let i = 0; i < 4; i++) es.push(enemy(1e9, (5 + i * 3) * M, 0));
  setLevels(c, 'chainlightning', [1, 1, 1, 1, 1, 1, 1]);
  assert.equal(c.SKILLS2.chainlightning.tiers[6].fx.chance, CL(7, 'chance'));
  assert.match(c.SKILLS2.chainlightning.tiers[6].desc, /每次彈射有 \{chance\}% 機率(?:再)?生成 1 條閃電鏈/);
  // 目標排序本身也會擲骰；全數必中可穩定驗證生成鏈的佇列路徑。
  forceRolls(c, 0);
  c.castSkill2(p, es, 'chainlightning', 'mv-float');
  settleChain(c);
  const chainStarts = specs.filter((spec) => spec.variant === 'lightning-chain' && spec.targets.length === 1);
  assert.ok(chainStarts.length > CL(7, 'count'), '初始鏈之外，彈射成功時應再生成閃電鏈');
});

test('連鎖閃電：彈射範圍外的敵人不會被跳到', () => {
  const c = loadContext();
  const calls = stubHits(c);
  const p = playerEnt();
  // 以表定搜敵半徑放置界外目標，不把舊版30米寫死。
  c.bfEntityRadius=()=>0; // 純粹驗證表定半徑，排除雙方體積的邊緣距離。
  const radius=table.number('chainlightning',1,'搜敵範圍（米）',1);
  const es = [enemy(1e9, 5 * M, 0), enemy(1e9, (5+radius+1) * M, 0)];
  setLevels(c, 'chainlightning', [1, 0, 0, 0, 0, 0, 0]);
  c.castSkill2(p, es, 'chainlightning', 'mv-float');
  settleChain(c);
  assert.equal(calls.length, 1, '跳不到就結束，不會硬跳');
});

test('連鎖閃電：上一個目標死亡仍保留為下一段 VFX 的起點', () => {
  const c = loadContext();
  stubHits(c);
  const specs = stubVfx(c);
  const p = playerEnt();
  const dead = enemy(50, 5 * M, 0, 'A');
  const next = enemy(1e9, 8 * M, 0, 'B');
  const third = enemy(1e9, 11 * M, 0, 'C');
  setLevels(c, 'chainlightning', [1, 0, 0, 0, 0, 0, 0]);

  c.castSkill2(p, [dead, next, third], 'chainlightning', 'mv-float');

  settleChain(c);
  assert.equal(dead.hp, 0, '第一個目標應死亡');
  // 彈射目標是範圍內隨機挑的，因此只能斷言「有人被續打」，不能指定是 B 還是 C
  assert.ok(next.hp < next.maxHp || third.hp < third.maxHp, '死亡後仍應繼續命中下一個目標');
  assert.ok(specs.some((spec) => spec.variant === 'lightning-chain' &&
    spec.targets[0] === 'A' && (spec.targets[1] === 'B' || spec.targets[1] === 'C')),
  '上一個死亡目標仍應保留為下一段閃電鏈的起點');
});

/* ===========================================================================
   2) 落雷術
   =========================================================================== */

test('落雷術 T1：施放當下不結算，落地才扣血；表定 2 個目標', () => {
  const c = loadContext();
  const calls = stubHits(c);
  const p = playerEnt();
  const es = [enemy(1e9, 5 * M, 0), enemy(1e9, 9 * M, 0), enemy(1e9, 13 * M, 0)];
  setLevels(c, 'thunderstrike', [1, 0, 0, 0, 0, 0, 0]);
  const out = c.castSkill2(p, es, 'thunderstrike', 'mv-float');
  assert.ok(out, '應可施放');
  assert.equal(calls.length, 0, '天降打擊在落地前不得結算');
  run(c, p, es, 3);
  assert.equal(calls.length, TS(1, 'count'), 'count 道落雷、各 1 次');
  calls.forEach((call) => assert.ok(Math.abs(call.atk - 500 * TS(1, 'pct') / 100) < 1e-9, '第一階 pct% 魔攻'));
});

test('落雷術 T2／T3：目標數與每目標次數各自追加', () => {
  const c = loadContext();
  const calls = stubHits(c);
  const p = playerEnt();
  const es = [enemy(1e9, 5 * M, 0), enemy(1e9, 9 * M, 0), enemy(1e9, 13 * M, 0), enemy(1e9, 17 * M, 0)];
  setLevels(c, 'thunderstrike', [1, 1, 1, 0, 0, 0, 0]);
  forceRolls(c, 0.999);
  c.castSkill2(p, es, 'thunderstrike', 'mv-float');
  run(c, p, es, 3);
  assert.equal(calls.length, 6, '(2+1) 個目標 × (1+1) 次');
});

test('落雷術 T4：閃電增幅與本體累加', () => {
  const c = loadContext();
  const calls = stubHits(c);
  const p = playerEnt();
  const es = [enemy(1e9, 5 * M, 0), enemy(1e9, 9 * M, 0), enemy(1e9, 13 * M, 0), enemy(1e9, 17 * M, 0)];
  setLevels(c, 'thunderstrike', [1, 1, 1, 1, 0, 0, 0]);
  forceRolls(c, 0.999);
  c.castSkill2(p, es, 'thunderstrike', 'mv-float');
  run(c, p, es, 3);
  assert.equal(calls.length, 6, '(2+1) 個目標 × (1+1) 次');
  assert.ok(Math.abs(calls[0].atk - 500 * (TS(1, 'pct') + TS(4, 'pct')) / 100) < 1e-9, '第一階＋第四階 pct% 魔攻');
});

test('落雷術 T5：雷電脈衝在落地後暈眩目標本身與 6 米內的 1 個敵人', () => {
  const c = loadContext();
  stubHits(c);
  const p = playerEnt();
  const near = enemy(1e9, 8 * M, 0);
  const far = enemy(1e9, 40 * M, 0);      // 射程外：不會被選為落點，也不在衝擊波範圍內
  const es = [enemy(1e9, 5 * M, 0), near, far];
  setLevels(c, 'thunderstrike', [1, 1, 1, 1, 1, 0, 0]);
  c.castSkill2(p, es, 'thunderstrike', 'mv-float');
  run(c, p, es, .4);
  assert.ok(c.effectActive(es[0], 'stun'), '落點目標必暈');
  assert.ok(c.effectActive(near, 'stun'), '6 米內的鄰居也被震暈');
  assert.ok(!c.effectActive(far, 'stun'), '範圍外不受影響');
});

test('落雷術 T5：BOSS 控場免疫擋得住落雷的暈眩', () => {
  const c = loadContext();
  stubHits(c);
  const p = playerEnt();
  const boss = enemy(1e9, 5 * M, 0, '王');
  boss.isBoss = true;
  const es = [boss];
  setLevels(c, 'thunderstrike', [1, 1, 1, 1, 1, 0, 0]);
  c.castSkill2(p, es, 'thunderstrike', 'mv-float');
  run(c, p, es, 3);
  assert.equal(c.effectActive(boss, 'stun'), false);
});

test('落雷術 T6：迅雷重生會再生落雷，且夾在表定上限', () => {
  const c = loadContext();
  const calls = stubHits(c);
  const p = playerEnt();
  const es = [enemy(1e9, 5 * M, 0)];
  setLevels(c, 'thunderstrike', [1, 1, 1, 1, 1, 1, 0]);
  forceRolls(c, 0);           // 機率必中（連 add 的小數部分也必中：1.1 → 2）
  c.castSkill2(p, es, 'thunderstrike', 'mv-float');
  run(c, p, es, 20);
  // (2+2) 個目標 × (1+2) 次 ＝ 12 道；每道最多再接力 5 道
  assert.equal(calls.length, 12 + 12 * 5, '每道落雷最多接力 5 次');
});

test('落雷術 T7：次數與目標數 ×2，6 米範圍全命中，且暈眩增傷為乘算', () => {
  const c = loadContext();
  const calls = stubHits(c);
  const p = playerEnt();
  const es = [enemy(1e9, 5 * M, 0), enemy(1e9, 20 * M, 0)];
  setLevels(c, 'thunderstrike', [1, 1, 1, 1, 1, 1, 1]);
  forceRolls(c, 0.999);       // 關掉迅雷重生的機率，只驗倍率與增傷
  c.castSkill2(p, es, 'thunderstrike', 'mv-float');
  run(c, p, es, 6);
  assert.equal(calls.length, 24, '((2+1) 目標 × (1+1) 次) × 2 × 2');
  const boosted = calls.filter((call) => call.aCfg.totalDmgPct === 55);
  assert.ok(boosted.length > 0, '先落的雷把人暈住後，後落的雷吃到 Lv.1 +55%');
  assert.equal(calls[0].aCfg.totalDmgPct, 0, '第一道落雷時還沒人被暈');

  const formula = loadContext();
  forceRolls(formula, 0.999);
  const formulaPlayer = playerEnt();
  const baseTarget = enemy(1e9, 5 * M, 0);
  const baseCfg = formula.sgAtkCfg(formulaPlayer, formula.getStats(), 100, baseTarget, 0, 'thunderstrike');
  const boostedCfg = formula.sgAtkCfg(formulaPlayer, formula.getStats(), 100, baseTarget, 55, 'thunderstrike');
  const baseHit = formula.resolveHit(formulaPlayer, baseTarget, baseCfg, formula.monsterDefCfg(baseTarget));
  const boostedHit = formula.resolveHit(formulaPlayer, baseTarget, boostedCfg, formula.monsterDefCfg(baseTarget));
  assert.ok(Math.abs(boostedHit.dmg / baseHit.dmg - 1.55) < 1e-9,
    '暈眩增傷應為原傷害 × 1.55，而不是把百分比加進攻擊倍率');
});

test('落雷術 T7：命中時對落點 6 米內所有敵人造成同一發傷害', () => {
  const c = loadContext();
  const calls = stubHits(c);
  const p = playerEnt();
  const primary = enemy(1e9, 5 * M, 0);
  const nearA = enemy(1e9, 7 * M, 0);
  const nearB = enemy(1e9, 9 * M, 0);
  const far = enemy(1e9, 40 * M, 0);
  setLevels(c, 'thunderstrike', [1, 1, 1, 1, 1, 1, 1]);
  forceRolls(c, 0.999);
  c.castSkill2(p, [primary, nearA, nearB, far], 'thunderstrike', 'mv-float');
  run(c, p, [primary, nearA, nearB, far], 6);

  // T1/T2/T3 的 3 道落雷經 T7 ×2 變成 6 道、每道 4 次；每次都命中 6 米內的 3 個敵人。
  assert.equal(calls.length, 72, '6 道落雷 × 每道 4 次 × 3 個範圍內敵人');
  assert.equal(calls.filter((call) => call.ent === primary).length, 24);
  assert.equal(calls.filter((call) => call.ent === nearA).length, 24);
  assert.equal(calls.filter((call) => call.ent === nearB).length, 24);
  assert.equal(calls.filter((call) => call.ent === far).length, 0, '6 米外敵人不受範圍傷害');
});

/* ===========================================================================
   3) 雷球
   =========================================================================== */

test('雷球 T1：召喚 2 顆移動場域，飛行途中按節拍打範圍，抵達後停留', () => {
  const c = loadContext();
  const calls = stubHits(c);
  const p = playerEnt();
  const es = [enemy(1e9, 20 * M, 0)];
  setLevels(c, 'thunderorb', [1, 0, 0, 0, 0, 0, 0]);
  c.castSkill2(p, es, 'thunderorb', 'mv-float');
  assert.equal(c.SKILL2_RT.grounds.length, 2, '表定 2 顆雷球');
  const orb = c.SKILL2_RT.grounds[0];
  assert.equal(orb.kind, 'orb');
  assert.ok(orb.dest && Math.abs(orb.dest.x - 20 * M) < 1e-9, '目的地＝目標當下的位置');
  const startX = orb.pos.x;
  run(c, p, es, 0.5);
  assert.ok(orb.pos.x > startX, '雷球會朝目標移動');
  assert.equal(calls.length, 0, '還沒飛到敵人身邊時打不到人（範圍只有半徑 3 米）');
  run(c, p, es, 4.5);
  assert.ok(calls.length > 0, '飛進範圍後每 0.35 秒作用一次');
  assert.ok(Math.abs(calls[0].atk - 500 * 0.55) < 1e-9, '每拍 55% 魔攻');
  run(c, p, es, 10);
  assert.equal(c.SKILL2_RT.grounds.length, 0, '停留時間結束後消散');
});

test('雷球 T2／T3：體積擴大與數量追加', () => {
  const c = loadContext();
  stubHits(c);
  const p = playerEnt();
  const es = [enemy(1e9, 20 * M, 0)];
  setLevels(c, 'thunderorb', [1, 1, 1, 0, 0, 0, 0]);
  forceRolls(c, 0.999);
  c.castSkill2(p, es, 'thunderorb', 'mv-float');
  assert.equal(c.SKILL2_RT.grounds.length, 3, '2 + 1 顆');
  assert.ok(Math.abs(c.SKILL2_RT.grounds[0].radius - table.number('thunderorb',1,'傷害範圍（米）',1) * M * 1.165) < 1e-6, '半徑擴大 16.5%');
});

test('雷球 T4：環體電球是環繞場域，並掛上自己的剩餘時間狀態', () => {
  const c = loadContext();
  stubHits(c);
  const p = playerEnt();
  const es = [enemy(1e9, 20 * M, 0)];
  setLevels(c, 'thunderorb', [1, 1, 1, 1, 0, 0, 0]);
  c.castSkill2(p, es, 'thunderorb', 'mv-float');
  assert.equal(c.SKILL2_RT.orbits.length, 1);
  const field = c.SKILL2_RT.orbits[0];
  assert.equal(field.orbs.length, 2, '2 個環體電球');
  assert.equal(field.statusId, 'sgThunderOrb');
  assert.ok(c.effectActive(p, 'sgThunderOrb') || p.buffs.sgThunderOrb, '玩家身上看得到剩餘時間');
  assert.ok(!p.buffs.sgFirehunt, '不得佔用火狩那一格');
});

test('雷球 T5：強化雷球同時作用在飛行雷球、環體電球與雷殞天落', () => {
  const c = loadContext();
  const calls = stubHits(c);
  const p = playerEnt();
  const es = [enemy(1e9, 6 * M, 0)];
  setLevels(c, 'thunderorb', [1, 1, 1, 1, 1, 1, 1]);
  forceRolls(c, 0.999);        // 關掉伴生機率，只驗傷害倍率
  c.castSkill2(p, es, 'thunderorb', 'mv-float');
  const flying = c.SKILL2_RT.grounds[0];
  assert.ok(Math.abs(flying.dmgVal - 500 * (55 + 33) / 100) < 1e-9, '飛行雷球 55% + 33%');
  assert.ok(Math.abs(c.SKILL2_RT.orbits[0].dmgVal - 500 * (110 + 33) / 100) < 1e-9, '環體電球 110% + 33%');
  run(c, p, es, 2.5);
  const METEOR = 500 * (table.fx('thunderorb', 7, 'pct', 1) + table.fx('thunderorb', 5, 'pct', 1)) / 100;   /* 讀表（曾為 330%＋33%） */
  const fall = calls.filter((call) => Math.abs(call.atk - METEOR) < 1e-9);
  assert.ok(fall.length > 0, '雷殞天落 第七階 pct% ＋ 第五階 pct%');
});

test('雷球 T6：伴生雷球在環體電球命中處留下靜止雷球', () => {
  const c = loadContext();
  stubHits(c);
  const p = playerEnt();
  const es = [enemy(1e9, 8 * M, 0)];
  setLevels(c, 'thunderorb', [1, 1, 1, 1, 1, 1, 0]);
  forceRolls(c, 0);            // 伴生機率必中
  c.castSkill2(p, es, 'thunderorb', 'mv-float');
  run(c, p, es, 1.5);
  // 飛行雷球飛到定點後 dest 會清空，因此以「速度 0」辨識靜止雷球
  const stationary = c.SKILL2_RT.grounds.filter((f) => f.speed === 0);
  assert.ok(stationary.length > 0, '環體電球命中後在該處生出靜止雷球');
  assert.ok(Math.abs(stationary[0].dmgVal - c.SKILL2_RT.grounds[0].dmgVal) < 1e-9,
    '靜止雷球的每拍傷害比照飛行雷球');
});

test('雷球 T7：雷殞天落是追加（飛行雷球照常召喚），落地暈眩', () => {
  const c = loadContext();
  const calls = stubHits(c);
  const p = playerEnt();
  const es = [enemy(1e9, 6 * M, 0)];
  setLevels(c, 'thunderorb', [1, 1, 1, 1, 1, 1, 1]);
  forceRolls(c, 0.999);        // 關掉伴生機率，讓場域數量可預期
  c.castSkill2(p, es, 'thunderorb', 'mv-float');
  assert.equal(c.SKILL2_RT.grounds.length, 3, '第 7 階不取代飛行雷球（2 + T3 的 1 顆）');
  assert.equal(c.SKILL2_RT.meteors.length, 2, '再追加 2 顆從天而降的巨大雷球');
  run(c, p, es, 2);
  assert.ok(calls.some((call) => Math.abs(call.atk - 500 * (table.fx('thunderorb', 7, 'pct', 1) + table.fx('thunderorb', 5, 'pct', 1)) / 100) < 1e-9), '巨雷球 第七階 pct% ＋ 第五階 pct%');
  assert.ok(c.effectActive(es[0], 'stun'), '命中地面的衝擊波擊暈敵人');
});

/* ===========================================================================
   4) 共用基建泛用化後，火系行為不得改變
   =========================================================================== */

test('泛用化後火狩仍用自己的狀態與火焰特效', () => {
  const c = loadContext();
  stubHits(c);
  const specs = stubVfx(c);
  const p = playerEnt();
  const es = [enemy(1e9, 8 * M, 0)];    // 站在火狩的環繞半徑上，轉一圈必定碰到
  setLevels(c, 'firehunt', [1, 0, 0, 0, 0, 0, 0]);
  c.castSkill2(p, es, 'firehunt', 'mv-float');
  assert.equal(c.SKILL2_RT.orbits[0].statusId, 'sgFirehunt');
  const aura = specs.filter((s) => s.variant === 'firehunt');
  assert.equal(aura.length, 1, '環繞特效仍是 firehunt');
  assert.equal(aura[0].elem, 'fire', '屬性仍由群組帶入');
  run(c, p, es, 2.5);
  assert.ok(specs.some((s) => s.variant === 'fire-explosion'), '命中特效仍是火焰爆點');
});

test('泛用化後殞石術仍走 fireball 的落地結算與燃燒', () => {
  const c = loadContext();
  const calls = stubHits(c);
  const p = playerEnt();
  const es = [enemy(1e9, 5 * M, 0)];
  setLevels(c, 'fireball', [1, 1, 1, 1, 1, 1, 1]);
  c.castSkill2(p, es, 'fireball', 'mv-float');
  assert.equal(c.SKILL2_RT.meteors.length, 3, '三顆殞石');
  assert.equal(c.SKILL2_RT.meteors[0].gid, 'fireball');
  run(c, p, es, 2);
  assert.ok(calls.length >= 3);
  assert.ok(c.sgHasDot(es[0], 'sgBurn'), '殞石仍會點燃');
});

/* ===========================================================================
   5) 特效協議
   =========================================================================== */

test('三個技能都送出雷屬性的特效事件（鏈、天降、球體場域）', () => {
  const c = loadContext();
  stubHits(c);
  const p = playerEnt();
  const es = [enemy(1e9, 5 * M, 0), enemy(1e9, 9 * M, 0)];

  const chainSpecs = stubVfx(c);
  setLevels(c, 'chainlightning', [1, 0, 0, 0, 0, 0, 0]);
  c.castSkill2(p, es, 'chainlightning', 'mv-float');
  settleChain(c);
  assert.ok(chainSpecs.some((s) => s.fxKind === 'chain' && s.variant === 'lightning-chain'));
  assert.ok(chainSpecs.every((s) => s.elem === 'lightning'), '雷系事件一律帶雷屬性');

  const c2 = loadContext();
  stubHits(c2);
  const boltSpecs = stubVfx(c2);
  const p2 = playerEnt();
  const es2 = [enemy(1e9, 5 * M, 0)];
  setLevels(c2, 'thunderstrike', [1, 0, 0, 0, 0, 0, 0]);
  c2.castSkill2(p2, es2, 'thunderstrike', 'mv-float');
  assert.ok(boltSpecs.some((s) => s.fxKind === 'rain' && s.variant === 'thunder-strike'));
  run(c2, p2, es2, 2);
  assert.ok(boltSpecs.some((s) => s.variant === 'thunder-impact'), '落地要有爆點');

  const c3 = loadContext();
  stubHits(c3);
  const orbSpecs = stubVfx(c3);
  const p3 = playerEnt();
  const es3 = [enemy(1e9, 8 * M, 0)];
  setLevels(c3, 'thunderorb', [1, 1, 1, 1, 1, 1, 1]);
  c3.castSkill2(p3, es3, 'thunderorb', 'mv-float');
  run(c3, p3, es3, 1);
  assert.ok(orbSpecs.some((s) => s.fxKind === 'aura' && s.variant === 'thunder-orb' && s.area),
    '飛行雷球以 area 為錨點');
  assert.ok(orbSpecs.some((s) => s.variant === 'thunder-orbit'), '環體電球是環繞特效');
  const fallSpec = orbSpecs.find((s) => s.variant === 'thunder-fall');
  assert.ok(fallSpec, '雷殞天落是天降特效');
  assert.ok(fallSpec.area && fallSpec.area.r > 0, '雷殞天落提示圈沿用落點範圍');
});

/* ===========================================================================
   6) 高塔（無座標）退化
   =========================================================================== */

test('無座標時三個技能都能施放並造成傷害（高塔退化）', () => {
  const c = loadContext();
  const calls = stubHits(c);
  const p = playerEnt();
  const boss = enemy(1e9);     // 無 pos
  setLevels(c, 'chainlightning', [1, 0, 0, 0, 0, 0, 0]);
  setLevels(c, 'thunderstrike', [1, 0, 0, 0, 0, 0, 0]);
  setLevels(c, 'thunderorb', [1, 0, 0, 0, 0, 0, 0]);

  assert.ok(c.castSkill2(p, [boss], 'chainlightning', 'tb-float'), '連鎖閃電可施放');
  assert.ok(c.castSkill2(p, [boss], 'thunderstrike', 'tb-float'), '落雷術可施放');
  assert.ok(c.castSkill2(p, [boss], 'thunderorb', 'tb-float'), '雷球可施放');
  const beforeTick = calls.length;
  run(c, p, [boss], 3);
  assert.equal(beforeTick, 0, '三個技能都等待抵達才結算');
  assert.ok(calls.length > beforeTick, '落雷與雷球在 tick 中結算');
});

test('CHAIN 表定飛行速度 抵達才傷害並立即發射下一段',()=>{
 const c=loadContext(),calls=stubHits(c),p=playerEnt(),es=Array.from({length:5},(_,i)=>enemy(1e9,50+i*30,0,'e'+i));
 const events=stubVfx(c);setLevels(c,'chainlightning',[1,0,0,0,0,0,0]);
 c.castSkill2(p,es,'chainlightning','mv-float');
 assert.equal(events.filter(e=>e.variant==='lightning-chain').length,1,'只發射首段，不預排死目標');
 for(let i=1;i<=CL_N;i++){
  const at=c.SKILL2_RT.meteors.find(m=>m.variant==='lightning-chain-hit').at;
  c.GT=at-.001;c.sgTickMeteors(tickCtx(c,p,es));assert.equal(calls.length,i-1);
  c.GT=at;c.sgTickMeteors(tickCtx(c,p,es));assert.equal(calls.length,i);
  const flight=events.filter(e=>e.variant==='lightning-chain')[i-1];
  const a=flight.area,distance=Math.hypot(a.x-a.sourceX,a.y-a.sourceY);
  assert.ok(Math.abs(distance/flight.travelMs.at(-1)-c.bfMeterPx(CL_SPEED_M)/1000)<1e-8);
  if(i===1)assert.ok(Math.abs(at-50/c.bfMeterPx(CL_SPEED_M))<1e-8);
 }
 const chains=events.filter(e=>e.variant==='lightning-chain');assert.equal(chains.length,CL_N);
 assert.ok(chains.every(e=>e.hit===false&&!e.delayMs&&e.lineLength===180));
 assert.ok(chains.every(e=>!e.vfx.attack&&e.vfx.projectile===table.vfx('chainlightning',1,'飛行子彈')));
});

test('THUNDER 加速三成後落地才命中，每道仍間隔 200ms',()=>{
 const c=loadContext(),hits=stubHits(c),p=playerEnt(),es=[enemy(1e9,50,0),enemy(1e9,90,0)];const events=stubVfx(c);
 setLevels(c,'thunderstrike',[1,0,0,0,0,0,0]);c.castSkill2(p,es,'thunderstrike','mv-float');
 const bolts=events.filter(s=>s.variant==='thunder-strike');assert.equal(bolts.length,1);assert.ok(bolts.every(s=>s.travelMs[0]===129&&s.vfx.attack==='bolt-thunderstrike-bluewhite'));
 run(c,p,es,.12,.01);assert.equal(hits.length,0);run(c,p,es,.02,.01);assert.equal(hits.length,1);run(c,p,es,.18,.01);assert.equal(hits.length,1);run(c,p,es,.02,.01);assert.equal(hits.length,2);
 assert.equal(events.filter(s=>s.variant==='thunder-strike').length,2);
});

test('THUNDER 每道發動時重新隨機選敵，排除死亡與出界並納入新敵人',()=>{
 const c=loadContext(),p=playerEnt();stubHits(c);const events=stubVfx(c);
 const a=enemy(1e9,50,0,'A'),b=enemy(1e9,80,0,'B'),outside=enemy(1e9,9999,0,'遠處');let pool=[a,b,outside];
 setLevels(c,'thunderstrike',[1,0,1,0,0,0,0]);forceRolls(c,.999);c.castSkill2(p,pool,'thunderstrike','mv-float');
 assert.equal(events.find(s=>s.variant==='thunder-strike').targets[0],'B','第一道也隨機，不固定主目標 A');
 b.hp=0;a.pos.x=9999;const fresh=enemy(1e9,70,0,'新敵人');pool=[a,b,outside,fresh];
 run(c,p,pool,.21,.01);const bolts=events.filter(s=>s.variant==='thunder-strike');assert.equal(bolts.length,2);assert.equal(bolts[1].targets[0],'新敵人');
 fresh.hp=0;run(c,p,pool,.6,.01);assert.equal(events.filter(s=>s.variant==='thunder-strike').length,2,'沒有有效敵人時不發射');
 assert.equal(c.SKILL2_RT.thunderLaunches.length,0);
});


test('CHAIN 抵達前死亡、離場與玩家換場都取消傷害和命中事件', () => {
 for (const cancelled of ['dead','removed','player']) {
  const c=loadContext(), calls=stubHits(c), events=stubVfx(c), p=playerEnt();
  const es=[enemy(1000,50,0,'a'),enemy(1000,80,0,'b')];
  setLevels(c,'chainlightning',[1,0,0,0,0,0,0]);
  c.castSkill2(p,es,'chainlightning','mv-float');
  assert.equal(calls.length,0);assert.ok(es.every(e=>e.hp===1000));
  if(cancelled==='dead')es.forEach(e=>e.hp=0);
  c.GT=2;c.sgTickMeteors(tickCtx(c,cancelled==='player'?playerEnt():p,cancelled==='removed'?[]:es));
  assert.equal(calls.length,0);
  assert.equal(events.filter(e=>e.variant==='lightning-chain-hit').length,0);
  assert.equal(c.SKILL2_RT.meteors.length,0);
 }
});

test('CHAIN 致死首擊抵達後仍逐段彈向存活敵人，沒有整鏈瞬殺', () => {
 const c=loadContext(),calls=stubHits(c),events=stubVfx(c),p=playerEnt();
 const es=[enemy(50,50,0,'a'),enemy(50,80,0,'b'),enemy(50,110,0,'c')];
 forceRolls(c,0);
 setLevels(c,'chainlightning',[1,0,0,0,0,0,0]);
 c.castSkill2(p,es,'chainlightning','mv-float');
 for(let count=1;count<=3;count++) {
  const at=c.SKILL2_RT.meteors.find(m=>m.variant==='lightning-chain-hit').at;
  c.GT=at-.000001;c.sgTickMeteors(tickCtx(c,p,es.filter(e=>e.hp>0)));
  assert.equal(calls.length,count-1);
  c.GT=at;c.sgTickMeteors(tickCtx(c,p,es.filter(e=>e.hp>0)));
  assert.equal(calls.length,count);assert.equal(es.filter(e=>e.hp===0).length,count);
 }
 assert.equal(events.filter(e=>e.variant==='lightning-chain-hit').length,3);
});


test('CHAIN 每次致死後重新找敵，連續表定次數；新出現敵人可接棒，範圍外不選',()=>{
 const c=loadContext(),calls=stubHits(c),events=stubVfx(c),p=playerEnt();
 const a=enemy(50,50,0,'a'),b=enemy(50,80,0,'b'),far=enemy(50,9999,0,'far');let pool=[a,b,far];
 setLevels(c,'chainlightning',[1,0,0,0,0,0,0]);c.castSkill2(p,pool,'chainlightning','mv-float');
 c.GT=.366;c.sgTickMeteors(tickCtx(c,p,pool));assert.equal(a.hp,0);
 const d=enemy(50,110,0,'d');pool=[b,d,far];
 c.GT=.732;c.sgTickMeteors(tickCtx(c,p,pool));assert.equal(b.hp,0);
 const e=enemy(50,140,0,'e');pool=[d,e,far];
 c.GT=1.098;c.sgTickMeteors(tickCtx(c,p,pool));
 c.GT=1.464;c.sgTickMeteors(tickCtx(c,p,[e,far]));
 assert.deepEqual(calls.map(h=>h.ent.name),['a','b','d','e'].slice(0,CL_N));
 assert.equal(far.hp,50);assert.equal(c.SKILL2_RT.meteors.length,0);
 const chains=events.filter(s=>s.variant==='lightning-chain');
 assert.deepEqual(chains.map(s=>Array.from(s.targets)),[['a'],['a','b'],['b','d'],['d','e']].slice(0,CL_N));
});

test('CHAIN 飛行目標被另一條鏈擊殺後仍找下一隻，沒有候選才結束',()=>{
 const c=loadContext(),calls=stubHits(c),p=playerEnt(),a=enemy(50,50,0,'a'),b=enemy(50,80,0,'b');
 stubVfx(c);setLevels(c,'chainlightning',[1,0,0,0,0,0,0]);c.castSkill2(p,[a,b],'chainlightning','mv-float');
 a.hp=0;c.GT=.366;c.sgTickMeteors(tickCtx(c,p,[b]));assert.equal(calls.length,0);
 c.GT=.732;c.sgTickMeteors(tickCtx(c,p,[b]));assert.equal(calls.length,1);assert.equal(c.SKILL2_RT.meteors.length,0);
});

test('CHAIN 近距離首擊不降低後續速度，移動目標未追到不命中',()=>{
 const c=loadContext(),calls=stubHits(c),events=stubVfx(c),p=playerEnt();
 const a=enemy(10000,2,0,'a'),b=enemy(10000,300,0,'b');
 setLevels(c,'chainlightning',[1,0,0,0,0,0,0]);c.castSkill2(p,[a,b],'chainlightning','mv-float');
 const speed=c.bfMeterPx(CL_SPEED_M),first=events.find(e=>e.variant==='lightning-chain');
 assert.ok(Math.abs(first.area.homingSpeed-speed)<1e-8);
 c.GT=.01;c.sgTickMeteors(tickCtx(c,p,[a,b]));assert.equal(calls.length,1);
 const second=events.filter(e=>e.variant==='lightning-chain')[1];assert.ok(Math.abs(second.area.homingSpeed-speed)<1e-8);
 assert.ok(second.travelMs.at(-1)<500,'不繼承貼身首擊低速');
 const originalArrival=c.SKILL2_RT.meteors[0].at;
 let last=c.SKILL2_RT.meteors[0].homing.position;
 while(c.GT<originalArrival+.1){
  c.GT+=.02;b.pos.x+=8;
  c.sgTickMeteors(tickCtx(c,p,[a,b]));assert.equal(calls.length,1);
  const pos=c.SKILL2_RT.meteors[0].homing.position;
  assert.ok(Math.hypot(pos.x-last.x,pos.y-last.y)<=speed*.02+1e-6);last=pos;
 }
 b.pos.x=last.x+5;c.GT+=.02;c.sgTickMeteors(tickCtx(c,p,[a,b]));
 assert.equal(calls.length,2,'追上才命中');
 assert.equal(events.filter(e=>e.variant==='lightning-chain-end').length,1);
});

test('CHAIN 表定速度與每級增量同步控制首擊、彈射及畫面，抵達才結算',()=>{
 for(const [base,per,level,expected] of [[10,0,1,100],[20,0,1,200],[10,2,3,160]]){
  const c=loadContext(),calls=stubHits(c),events=stubVfx(c),p=playerEnt();
  const a=enemy(10000,100,0,'a'),b=enemy(10000,200,0,'b');
  Object.assign(c.SKILLS2.chainlightning.tiers[0].fx,{speed:base,speedPer:per});
  setLevels(c,'chainlightning',[level,0,0,0,0,0,0]);
  c.castSkill2(p,[a,b],'chainlightning','mv-float');
  let first=events.find(e=>e.variant==='lightning-chain');
  assert.equal(first.area.homingSpeed,expected);
  assert.equal(c.SKILL2_RT.meteors[0].homing.speed,expected);
  assert.ok(!first.vfx.attack);assert.equal(first.vfx.projectile,'bolt-chain-travel-bluewhite');
  const arrival=100/expected;
  c.GT=arrival/2;c.sgTickMeteors(tickCtx(c,p,[a,b]));assert.equal(calls.length,0);
  assert.ok(Math.abs(c.SKILL2_RT.meteors[0].homing.position.x-50)<1e-8);
  c.GT=arrival;c.sgTickMeteors(tickCtx(c,p,[a,b]));assert.equal(calls.length,1);
  const second=events.filter(e=>e.variant==='lightning-chain')[1];
  assert.equal(second.area.homingSpeed,expected);assert.equal(c.SKILL2_RT.meteors[0].homing.speed,expected);
  assert.equal(second.delayMs,undefined,'抵達後立即開始下一跳');
  b.pos.x=300;c.GT=arrival*2;c.sgTickMeteors(tickCtx(c,p,[a,b]));assert.equal(calls.length,1,'移動目標超過原估時仍不能提前命中');
  c.GT=arrival*3;c.sgTickMeteors(tickCtx(c,p,[a,b]));assert.equal(calls.length,2);
 }
});

test('CHAIN 無座標模式的等待時間仍隨表定速度改變',()=>{
 for(const speed of [10,20]){
  const c=loadContext(),p=playerEnt(),target=enemy(10000);stubHits(c);const events=stubVfx(c);
  c.SKILLS2.chainlightning.tiers[0].fx.speed=speed;setLevels(c,'chainlightning',[1,0,0,0,0,0,0]);
  c.castSkill2(p,[target],'chainlightning','mv-float');
  assert.equal(events.find(e=>e.variant==='lightning-chain').travelMs[0],18/speed*1000);
  assert.equal(c.SKILL2_RT.meteors[0].at,18/speed);
 }
});

test('CHAIN 飛行中清場立即送終止，候選以邊緣範圍判斷且各鏈id獨立',()=>{
 const c=loadContext(),calls=stubHits(c),events=stubVfx(c),p=playerEnt();
 const a=enemy(10000,300,0,'a');setLevels(c,'chainlightning',[1,0,0,0,0,0,0]);
 c.castSkill2(p,[a],'chainlightning','mv-float');
 const id=events.find(e=>e.variant==='lightning-chain').area.chainId;
 a.hp=0;c.GT=.01;c.sgTickMeteors(tickCtx(c,p,[]));
 assert.equal(calls.length,0);assert.equal(c.SKILL2_RT.meteors.length,0);
 assert.equal(events.find(e=>e.variant==='lightning-chain-end').area.chainId,id);
 a.hp=10000;c.castSkill2(p,[a],'chainlightning','mv-float');
 assert.notEqual(events.filter(e=>e.variant==='lightning-chain').at(-1).area.chainId,id);
});

test('CHAIN 無目標提前終止沿用邊緣距離，雷鳴追加傷害等實際追上',()=>{
 const c=loadContext(),calls=stubHits(c),events=stubVfx(c),p=playerEnt();
 const a=enemy(10000,300,0,'a'),b=enemy(10000,739,0,'b');
 setLevels(c,'chainlightning',[1,0,0,0,0,0,0]);c.castSkill2(p,[a,b],'chainlightning','mv-float');a.hp=0;
 c.GT=.01;c.sgTickMeteors(tickCtx(c,p,[b]));assert.equal(events.filter(e=>e.variant==='lightning-chain-end').length,0,'399單位邊緣距離仍可接續');
 b.pos.x=741;c.GT=.02;c.sgTickMeteors(tickCtx(c,p,[b]));assert.equal(events.filter(e=>e.variant==='lightning-chain-end').length,1);
 assert.equal(calls.length,0);
 const d=loadContext(),hits=stubHits(d),player=playerEnt(),target=enemy(10000,100,0,'moving');stubVfx(d);forceRolls(d,.999);
 setLevels(d,'chainlightning',[1,1,1,0,0,0,0]);d.castSkill2(player,[target],'chainlightning','mv-float');
 target.pos.x=500;d.GT=.2;d.sgTickMeteors(tickCtx(d,player,[target]));
 target.pos.x=800;d.GT=.4;d.sgTickMeteors(tickCtx(d,player,[target]));assert.equal(hits.length,0,'超過舊估時及追加間隔仍不能預先傷害');
 target.pos.x=d.SKILL2_RT.meteors[0].homing.position.x+1;d.GT=.42;d.sgTickMeteors(tickCtx(d,player,[target]));assert.equal(hits.length,1);
 assert.equal(d.SKILL2_RT.meteors.length,1);assert.ok(d.SKILL2_RT.meteors.every(m=>m.at>.42));d.GT=d.SKILL2_RT.meteors[0].at;d.sgTickMeteors(tickCtx(d,player,[target]));assert.equal(hits.length,2);
});
