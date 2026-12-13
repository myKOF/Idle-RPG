/* 傳奇進化第八批（2026-08-26）：連鎖閃電（單手劍）／落雷術（單手魔杖）
   設計來源：神力之巔_記事錄試算表〈傳奇進化〉頁籤的連鎖閃電、落雷術兩段。
   守住的事：
     1. 連鎖閃電五個傳奇：電荷連鎖（彈射數）、電擊（發射道數）、雷散落（擴散）、
        超導（每彈射一次增傷）、過載（打滿次數即爆炸）
     2. 連鎖閃電三個超神：天地雷鎖陣（重複施放）、永恒超導體（往返鏈＋雷電傷害疊層）、
        飛雷神（逐道生成的全場持續雷電）
     3. 落雷術五個傳奇：三重雷（每目標次數）、雷鎖（目標數）、震雷（暈眩時間＋暈眩易傷）、
        雷之再生（迅雷重生機率改寫）、引雷針（優先低血並加傷）
     4. 落雷術三個超神：雷電矩陣（十字雷幕）、雷霆天劫（永久追擊雷）、永恒雷獄（重複施放）

   ⚠️ 本檔只驗「機制有沒有接上」，不驗「數字調校得對不對」（那是參數表的事）。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const table = require('./helpers/skill-table.cjs');   // 段數／倍率讀 Skills2.csv（使用者會在 Excel 調整）

// 數值／次數測試等待既有抵達佇列；精確時序與取消另有逐 Tick 測試。
function settleChain(c) {
 let guard=0;while(c.SKILL2_RT.meteors.some(m=>m.variant==='lightning-chain-hit')&&guard++<2000){
  const job=c.SKILL2_RT.meteors.filter(m=>m.variant==='lightning-chain-hit').sort((a,b)=>a.at-b.at)[0];
  c.GT=Math.max(c.GT,job.at);c.sgTickMeteors({pEnt:job.pEnt,getEnemies:()=>job.pool,onDeaths(){},onDamage(){}});
 }
 assert.ok(guard<2000,'雷鏈佇列應完成');
}
const M = 10; // 1 米 ＝ 10 個戰場單位（bfMeterPx）

function loadContext(extra) {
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
    'js/skills.js', 'js/skills2.js', 'js/legendary.js'].concat(extra || [])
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
  context.trackDps = () => {};
  context.recordRunDamage = () => {};
  return context;
}

function enemy(hp, x, y, name, kind) {
  return {
    name: name || '測試怪', maxHp: hp, hp, def: 0, mdef: 0, level: 1,
    effects: {}, buffs: {}, dots: [], resist: {}, ctrlRes: 0,
    elite: kind === 'elite', isBoss: kind === 'boss',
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
/* 衍生傷害（過載爆炸）不經 resolveHit，改由 applyEnemyHpDamage 直接扣血。 */
function stubDerived(c) {
  const hits = [];
  c.applyEnemyHpDamage = function (ent, amount) {
    hits.push({ ent: ent, amount: amount });
    return amount;
  };
  return hits;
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
function countFor(calls, ent) {
  return calls.filter((h) => h.ent === ent).length;
}

/* ===========================================================================
   1) 連鎖閃電的五個傳奇特效
   =========================================================================== */

test('【電荷連鎖】：35% 機率閃電鏈的彈射數 +2（總命中次數跟著多 2 次）', () => {
  function hits(keys, roll) {
    const c = loadContext();
    stubVfx(c);
    const calls = stubHits(c);
    const realChance = c.chance;
    c.chance = (pct) => (pct === 35 ? roll : realChance(pct));   // 只控制【電荷連鎖】的 35%
    setLegendary(c, keys);
    setLevels(c, 'chainlightning', [1, 0, 0, 0, 0, 0, 0]);
    // 敵人夠多才彈得完：表定彈射 4 次，加傳奇後 6 次
    const es = [];
    for (let i = 0; i < 10; i++) es.push(enemy(1e9, 20 + i * 5, 0, 'e' + i));
    c.castSkill2(playerEnt(), es, 'chainlightning', 'mv-float');

    settleChain(c);
    return calls.length;
  }
  const base = hits([], true);
  assert.ok(base >= 3, '表定彈射數（依表格）');
  assert.equal(hits(['chainlightningSurge'], true), base + 2, '機率命中：+2 次');
  assert.equal(hits(['chainlightningSurge'], false), base, '機率沒中：維持表定');
});

test('【電擊】：50% 機率同時射出的閃電鏈道數 +2（第 7 階沒學也照加）', () => {
  function bolts(keys, roll) {
    const c = loadContext();
    const specs = stubVfx(c);
    stubHits(c);
    const realChance = c.chance;
    c.chance = (pct) => (pct === 50 ? roll : realChance(pct));   // 只控制【電擊】的 50%
    setLegendary(c, keys);
    setLevels(c, 'chainlightning', [1, 0, 0, 0, 0, 0, 0]);
    const es = [];
    for (let i = 0; i < 10; i++) es.push(enemy(1e9, 20 + i * 5, 0, 'e' + i));
    c.castSkill2(playerEnt(), es, 'chainlightning', 'mv-float');

    settleChain(c);
    /* 每一道鏈的起手都會送一個「只帶 1 個目標、沒有 delayMs」的雷鏈特效，
       正好等於道數（後續每一跳都是兩點式，且帶 delayMs）。 */
    return specs.filter((s) => s.variant === 'lightning-chain' && s.targets.length === 1 && !s.delayMs).length;
  }
  assert.equal(bolts([], true), 1, '第 1 階只有 1 道');
  assert.equal(bolts(['chainlightningVolley'], true), 3, '機率命中：+2 道');
  assert.equal(bolts(['chainlightningVolley'], false), 1, '機率沒中：維持 1 道');
});

test('【雷散落】：電殛擴散多打 1 個敵人，且擴散傷害 +50%', () => {
  /* 階數會級聯（前一階至少 Lv.1 才算數），因此要看第 5 階就得把前五階都投資。
     不足 1 次的擲骰一律讓它失敗，命中次數才數得準。 */
  function splash(keys) {
    const c = loadContext();
    stubVfx(c);
    const calls = stubHits(c);
    c.chance = () => false;
    setLegendary(c, keys);
    setLevels(c, 'chainlightning', [1, 1, 1, 1, 1, 0, 0]);
    const es = [];
    for (let i = 0; i < 12; i++) es.push(enemy(1e9, 20 + i * 4, 0, 'e' + i));
    c.castSkill2(playerEnt(), es, 'chainlightning', 'mv-float');

    settleChain(c);
    return calls;
  }
  const base = splash([]);
  const wide = splash(['chainlightningScatter']);
  /* 主鏈的次數兩邊相同；差額全部來自擴散——擴散只在「彈射時」發生（起手那一擊不算），
     每次機會多打 1 個敵人。 */
  assert.ok(base.length > 0 && wide.length > base.length, '雷散落會多打幾下');
  // 鏈段數＝第一階 count＋鎖定（第四階 Lv.1 add 取整）；彈射次數＝段數－1
  const segs = table.fx('chainlightning', 1, 'count') + Math.floor(table.fx('chainlightning', 4, 'add', 1));
  assert.equal(wide.length - base.length, segs - 1, '每次彈射各多打 1 個（起手那一擊不算）');
  const baseSplashAtk = Math.min.apply(null, base.map((h) => h.atk));
  const wideSplashAtk = Math.min.apply(null, wide.map((h) => h.atk));
  assert.equal(Math.round(wideSplashAtk / baseSplashAtk * 100), 150, '擴散傷害 +50%');
});

test('【超導】：同一道鏈每彈射 1 次，之後每一擊的傷害再加一份（加算）', () => {
  const c = loadContext();
  stubVfx(c);
  const calls = stubHits(c);
  setLegendary(c, ['chainlightningSuper']);
  setLevels(c, 'chainlightning', [1, 0, 0, 0, 0, 0, 0]);
  const es = [];
  for (let i = 0; i < 10; i++) es.push(enemy(1e9, 20 + i * 5, 0, 'e' + i));
  c.castSkill2(playerEnt(), es, 'chainlightning', 'mv-float');

  settleChain(c);
  const segs = table.fx('chainlightning', 1, 'count');   // 只學第一階：段數＝表定 count
  assert.equal(calls.length, segs);
  const first = calls[0].atk;
  Array.from({ length: segs }, (_, i) => i).forEach((i) => {
    assert.equal(Math.round(calls[i].atk / first * 100), 100 + 10 * i, '第 ' + (i + 1) + ' 擊 ＝ 1 + 10% × 彈射次數');
  });
});

test('【過載】：同一個敵人被閃電鏈打滿 10 次就在牠身上炸開（爆炸是衍生傷害）', () => {
  const c = loadContext();
  stubVfx(c);
  stubHits(c);
  const derived = stubDerived(c);
  setLegendary(c, ['chainlightningOverload']);
  setLevels(c, 'chainlightning', [1, 0, 0, 0, 0, 0, 0]);
  const p = playerEnt();
  const hub = enemy(1e9, 20, 0, 'hub');
  const near = enemy(1e9, 24, 0, 'near');   // 距離 hub 4 單位＝ 0.4 米，在 10 米爆炸範圍內
  const far = enemy(1e9, 300, 0, 'far');    // 30 米外，不吃爆炸
  // 場上只有這三個，主鏈每次施放都從最近的 hub 起手；累積打滿 10 次即爆
  for (let i = 0; i < 12; i++) { c.castSkill2(p, [hub, near, far], 'chainlightning', 'mv-float'); settleChain(c); }
  assert.ok(derived.length > 0, '應該炸過至少一次');
  assert.ok(derived.every((h) => h.ent !== undefined), '爆炸有受害者');
  assert.ok(!derived.some((h) => h.ent === far), '30 米外的敵人不吃爆炸');
  // 計數跨施放累積：打滿一次就歸零重算，因此計數恆小於門檻
  assert.ok((hub._sgChainHits || 0) < 10 && (near._sgChainHits || 0) < 10, '計數打滿即歸零');
});

/* ===========================================================================
   2) 連鎖閃電的三個超神進化
   =========================================================================== */

test('【無限閃電】舊秒數配置過渡：短期重施不扣魔、不進冷卻', () => {
  const c = loadContext();
  c.SKILLS2.chainlightning.ult.find(u => u.id === 'skyThunderArray').fx = { sec: 2, secPer: 0.2, gap: 1 };
  stubVfx(c);
  const calls = stubHits(c);
  maxLevels(c, 'chainlightning');
  equip(c, 'chainlightning');
  setUlt(c, 'chainlightning', 'skyThunderArray', 1);
  const p = playerEnt();
  p.mp = 100000;
  const es = [];
  for (let i = 0; i < 8; i++) es.push(enemy(1e9, 20 + i * 5, 0, 'e' + i));
  c.castSkill2(p, es, 'chainlightning', 'mv-float');

  const mpAfterCast = p.mp;
  const cdAfterCast = p.skillCds['sg:chainlightning'];
  const firstBatch = calls.length;
  assert.ok(cdAfterCast > 0, '手動施放要進冷卻');
  const rp = c.SKILL2_RT.ultRepeat.chainlightning;
  assert.ok(rp && rp.until > c.GT, '施放後應起算重複節拍');

  advance(c, p, es, 1.2);
  assert.ok(calls.length > firstBatch, '節拍到就自動再施放一次');
  assert.equal(p.mp, mpAfterCast, '重複施放不扣魔');
  assert.equal(p.skillCds['sg:chainlightning'], cdAfterCast, '重複施放不重設冷卻');

  // 持續時間走完就停（Lv.1 ＝ 3 + 0.3 秒）
  advance(c, p, es, 9);
  assert.equal(c.SKILL2_RT.ultRepeat.chainlightning,undefined,'持續結束不再起新施放');
  settleChain(c); // 半速分支鏈可晚於施放狀態抵達；先讓已發射的鏈結束。
  const settled = calls.length;
  advance(c, p, es, 3);
  assert.equal(calls.length, settled, '持續時間結束後不再自動施放');
  assert.equal(c.SKILL2_RT.ultRepeat.chainlightning, undefined, '節拍回收');
});

test('【永恒超導體】：獨立金鏈追蹤往返，抵達才傷害／疊層，可重複命中同一敵人', () => {
  const c=loadContext(),playerTarget=c.playerEventFloatTarget,specs=stubVfx(c),calls=stubHits(c);
  c.playerEventFloatTarget=playerTarget;
  maxLevels(c,'chainlightning');equip(c,'chainlightning');setUlt(c,'chainlightning','eternalSuperconductor',1);
  const p=playerEnt(),e=enemy(1e9,100,0,'target'),out={dmg:0};
  c.BF_PLAYER.x=0;c.BF_PLAYER.y=0;
  const cfg={pEnt:p,st:c.getStats(),dmgVal:100,speedPx:100,out};
  c.sgChainSuperconductor(p,cfg.st,cfg,[e],'mv-float',out);
  const f=c.SKILL2_RT.superconductFlight;
  assert.equal(calls.length,0);assert.equal(c.buffVal(p,'sgSuperconduct'),0);
  assert.equal(specs.at(-1).vfx.projectile,'bolt-chain-lightning');
  assert.equal(c.sgVfxRoles('chainlightning').projectile,'bolt-chain-travel-bluewhite');
  const ctx={pEnt:p,getEnemies:()=>[e]};
  c.GT=.5;c.sgTickSuperconduct(ctx);assert.equal(calls.length,0);
  e.pos.x=200;c.GT=1;c.sgTickSuperconduct(ctx);assert.equal(calls.length,0,'移動目標不能按舊估時命中');
  c.GT=2;c.sgTickSuperconduct(ctx);assert.equal(calls.length,1);
  assert.equal(c.buffVal(p,'sgSuperconduct'),0,'命中敵人時還沒回到玩家');
  assert.equal(specs.at(-1).targets[0],'pv-float');
  c.BF_PLAYER.x=-100;c.GT=3;c.sgTickSuperconduct(ctx);assert.equal(c.buffVal(p,'sgSuperconduct'),0);
  const per=table.fx('chainlightning','eternalSuperconductor','pct',1);   // 每層雷傷 % 讀表
  c.GT=5;c.sgTickSuperconduct(ctx);assert.ok(Math.abs(c.buffVal(p,'sgSuperconduct')-per)<1e-9);
  c.sgChainSuperconductor(p,cfg.st,cfg,[e],'mv-float',out);assert.equal(c.SKILL2_RT.superconductFlight,f,'重複施放不堆永久鏈');
  c.GT=8;c.sgTickSuperconduct(ctx);assert.equal(calls.length,2,'同一敵人可以再被命中');
  c.GT=11;c.sgTickSuperconduct(ctx);assert.ok(Math.abs(c.buffVal(p,'sgSuperconduct')-2*per)<1e-9);
  e.hp=0;c.GT=11.1;c.sgTickSuperconduct(ctx);
  assert.equal(c.SKILL2_RT.superconductFlight,null);assert.equal(specs.at(-1).variant,'lightning-chain-end');
  assert.ok(Math.abs(c.skill2LightningDamageUpPct(p)-2*per)<1e-9);
  c.resetSkill2RT();assert.equal(p.buffs.sgSuperconduct,undefined);
});

function flyingSetup(random=0) {
  const c=loadContext(), specs=stubVfx(c), calls=stubHits(c);
  maxLevels(c,'chainlightning'); equip(c,'chainlightning');setUlt(c,'chainlightning','flyingThunderGod',1);
  c.Math.random=()=>random;
  const p=playerEnt(), es=[enemy(1e9,100,200,'aim'),enemy(1e9,300,200,'second')];
  const ctx={pEnt:p,floatSel:'mv-float',getEnemies:()=>es};
  const tick=t=>{const dt=t-c.GT;c.GT=t;c.sgTickFlyingThunder(ctx,dt);};
  tick(0);return {c,specs,calls,p,es,ctx,tick};
}
test('【飛雷神】：每三秒一波，表定 count～countMax 道逐道間隔0.25秒，重新選敵且不覆寫普通雷鏈',()=>{
  const fly=JSON.parse(table.row('chainlightning','flyingThunderGod')['效果參數(JSON)']);
  for(const [random,count] of [[0,fly.count],[.999,fly.countMax]]) {
    const {c,specs,es,tick}=flyingSetup(random);
    tick(2.99);assert.equal(specs.length,0);
    tick(3);assert.equal(specs.length,1);
    assert.equal(specs[0].dur,3);assert.equal(specs[0].area.h,300);
    assert.equal(specs[0].vfx.field,'beam-flying-thunder-god');
    assert.equal(c.sgVfxRoles('chainlightning').projectile,'bolt-chain-travel-bluewhite');
    es[0].pos={x:300,y:100};tick(3.24);assert.equal(specs.length,1);
    for(let i=1;i<count;i++)tick(3+i*.25);
    assert.equal(specs.length,count);assert.ok(Math.abs(Math.sin(specs[0].area.a))<1e-9);
    assert.equal(specs[0].area.x,200);assert.equal(specs[0].area.y,200,'連線不穿過玩家原點');
    assert.ok(Math.abs(Math.cos(specs[1].area.a))<1e-9,'每道出生才讀兩敵位置');
    tick(5.99);assert.equal(specs.length,count);
    tick(6);assert.equal(specs.length,count+1,'前一波尾道還在時可開始下一波');
  }
});
test('【飛雷神】：三十米路徑固定，每半秒查當下敵人，六次傷害後獨立消失',()=>{
 const {c,specs,calls,es,tick}=flyingSetup();tick(3);
 c.SKILL2_RT.flyThunder.pending=[];c.SKILL2_RT.flyThunder.nextWave=100;
 const inside=enemy(1e9,-300,320,'inside'),off=enemy(1e9,100,500,'off');es.push(inside,off);
 tick(3.49);assert.equal(calls.length,0);tick(3.5);
 assert.deepEqual(calls.map(x=>x.ent.name),['inside','aim','second']);
 const u=c.sgUlt('chainlightning','flyingThunderGod');
 assert.equal(calls[0].atk,c.getStats().matk*(u.def.fx.pct+u.def.fx.pctPer*u.lv)/100);assert.equal(calls[0].elem,'lightning');
 es[0].pos.y=500;off.pos.y=200;c.BF_PLAYER.y=1000;
 tick(4);assert.deepEqual(calls.slice(3).map(x=>x.ent.name),['inside','off','second']);
 assert.equal(specs.length,1,'位置固定，無需重新播放');
 for(const t of [4.5,5,5.5,6])tick(t);
 assert.equal(calls.length,18);assert.equal(c.SKILL2_RT.flyThunder.beams.length,0);
 tick(6.5);assert.equal(calls.length,18);
});
test('【飛雷神】：每道重選雙敵、單敵回退玩家，零敵才略過',()=>{
 const {c,specs,es,tick}=flyingSetup();tick(3);
 es[0].hp=0;c.BF_PLAYER.x=100;c.BF_PLAYER.y=0;tick(3.25);
 assert.equal(specs.length,2);assert.equal(specs[1].area.x,200);assert.equal(specs[1].area.y,100);
 assert.ok(Math.abs(Math.tan(specs[1].area.a)-1)<1e-9);
 es[1].hp=0;tick(3.5);assert.equal(specs.length,2);
});
test('【飛雷神】：單敵正常結算傷害，無座標敵人亦可使用',()=>{
 for(const spatial of [true,false]) {
  const {c,specs,calls,es,tick}=flyingSetup();es.splice(1);if(!spatial)delete es[0].pos;
  tick(3);assert.equal(specs.length,1);assert.ok(Number.isFinite(specs[0].area.a));
  c.SKILL2_RT.flyThunder.pending=[];tick(3.5);
  assert.equal(calls.length,1);assert.equal(calls[0].ent,es[0]);
 }
});
test('【飛雷神】：重疊仍生成，死亡及reset立即終止',()=>{
 const {c,specs,p,es,tick}=flyingSetup();es[0].pos={...es[1].pos};tick(3);
 assert.equal(specs.length,1);assert.equal(specs[0].area.a,0);
 p.hp=0;tick(3.6);assert.equal(c.SKILL2_RT.flyThunder,null);assert.equal(specs.at(-1).variant,'flying-thunder-end');
 p.hp=1000;tick(4);tick(7);assert.equal(c.SKILL2_RT.flyThunder.beams.length,1);
 c.resetSkill2RT();assert.equal(specs.at(-1).variant,'flying-thunder-end');assert.equal(c.SKILL2_RT.flyThunder,null);
});

/* ===========================================================================
   3) 落雷術的五個傳奇特效
   =========================================================================== */

/* 落雷是天降打擊：施放當下只排程，要跑完落地時間才結算傷害。 */
function castThunder(c, p, es, sec) {
  c.castSkill2(p, es, 'thunderstrike', 'mv-float');
  advance(c, p, es, sec === undefined ? 3 : sec);
}

test('【三重雷】：每個目標的攻擊次數 +1（不以【雙重落雷】已學為前提）', () => {
  function hits(keys) {
    const c = loadContext();
    stubVfx(c);
    const calls = stubHits(c);
    setLegendary(c, keys);
    setLevels(c, 'thunderstrike', [1, 0, 0, 0, 0, 0, 0]);   // 目標 2 個、每個 1 次
    const es = [enemy(1e9, 20, 0, 'a'), enemy(1e9, 40, 0, 'b')];
    castThunder(c, playerEnt(), es);
    return calls.length;
  }
  assert.equal(hits([]), 2, '表定 2 個目標各 1 次');
  assert.equal(hits(['thunderstrikeTriple']), 4, '每個目標各 +1 次');
});

test('【雷鎖】（2026-10-20 改版）：落雷擊中時機率在地上留下雷池，不再增加目標數', () => {
  function run(keys, roll) {
    const c = loadContext();
    stubVfx(c);
    const calls = stubHits(c);
    c.chance = () => roll;
    setLegendary(c, keys);
    setLevels(c, 'thunderstrike', [1, 0, 0, 0, 0, 0, 0]);
    const es = [enemy(1e9, 20, 0, 'a'), enemy(1e9, 40, 0, 'b'), enemy(1e9, 60, 0, 'c')];
    castThunder(c, playerEnt(), es, 0.6);          // 落雷剛落地，雷池剛生成（0.5 秒一拍，還來不及打）
    return { c, calls, pools: c.SKILL2_RT.grounds.filter((g) => g.kind === 'thunderpool') };
  }
  const none = run([], true);
  assert.equal(none.calls.length, 2, '表定仍是 2 個目標（雷鎖不再 +1 目標）');
  assert.equal(none.pools.length, 0, '沒裝雷鎖沒有雷池');
  const miss = run(['thunderstrikeLock'], false);
  assert.equal(miss.pools.length, 0, '機率沒中就沒有雷池');
  const hit = run(['thunderstrikeLock'], true);
  assert.equal(hit.calls.length, 2 + 0, '雷池第一拍之前只有落雷本身的 2 次命中');
  assert.equal(hit.pools.length, 2, '每道擊中的落雷各擲一次，兩道都中 → 兩個雷池');
  const pool = hit.pools[0];
  assert.equal(pool.hitElem, 'lightning');
  assert.equal(pool.gap, 0.5);
  assert.equal(pool.hits, 8, '0.5 秒一拍、持續 4 秒 → 8 拍');
  assert.equal(pool.radius, hit.c.bfMeterPx(6));
  // 每拍傷害 ＝ 落雷傷害的 20%（落雷術 1 階的 pct% 魔攻）
  const bolt = hit.c.sgGroupBaseStat(hit.c.SKILLS2.thunderstrike, hit.c.getStats()) *
    hit.c.sgVal(hit.c.SKILLS2.thunderstrike.tiers[0].fx, 'pct', 1) / 100;
  assert.ok(Math.abs(pool.dmgVal - bolt * 0.2) < 1e-6, '每拍 20% 落雷傷害');
  assert.equal(hit.c.sgGroundLabel ? hit.c.sgGroundLabel(pool) : '雷池', '雷池');
});

test('【震雷】：暈眩時間 +1 秒，且該敵人在暈眩中受到的傷害提高', () => {
  const c = loadContext();
  stubVfx(c);
  stubHits(c);
  setLegendary(c, ['thunderstrikeQuake']);
  setLevels(c, 'thunderstrike', [1, 0, 0, 0, 0, 0, 0]);   // 第 5 階沒學：暈眩完全來自傳奇
  const p = playerEnt();
  const e = enemy(1e9, 20, 0, 'a');
  // 落雷是天降打擊：落地約 1 秒；傳奇給的暈眩只有 1 秒，因此要在它過期前檢查
  castThunder(c, p, [e], 1.3);
  assert.ok(c.effectActive(e, 'stun'), '沒學【雷電脈衝】也會被震暈');
  assert.equal(c.buffVal(e, 'sgThunderQuake'), 25, '塗上雷痕');
  // 暈眩中才吃增傷；暈眩結束就沒有
  assert.equal(c.skill2ThunderQuakeVulnPct(e), 25);
  const aCfg = c.skill2VulnACfg({}, e);
  assert.equal(aCfg.totalDmgPct, 25, '增傷加進 totalDmgPct 的同一個收斂點');
  delete e.effects.stun;
  assert.equal(c.skill2ThunderQuakeVulnPct(e), 0, '沒暈眩＝沒有增傷');
});

test('【雷之再生】：把【迅雷重生】的機率改寫成 100%；該階沒學則不生效', () => {
  function regenBolts(keys, levels) {
    const c = loadContext();
    stubVfx(c);
    const calls = stubHits(c);
    setLegendary(c, keys);
    setLevels(c, 'thunderstrike', levels);
    c.chance = (pct) => pct >= 100;   // 只有 100% 才過：分得出「有沒有被改寫成 100」
    const es = [enemy(1e9, 20, 0, 'a')];
    castThunder(c, playerEnt(), es, 6);
    return calls.length;
  }
  // 階數會級聯：要看第 6 階就得把前六階都投資
  const noTier = regenBolts(['thunderstrikeRebirth'], [1, 1, 1, 1, 1, 0, 0]);
  const withTier = regenBolts(['thunderstrikeRebirth'], [1, 1, 1, 1, 1, 1, 0]);
  const tierOnly = regenBolts([], [1, 1, 1, 1, 1, 1, 0]);
  assert.ok(noTier > 0, '基準本身要打得到人');
  assert.equal(tierOnly, noTier, '沒有特效時表定機率不到 100，替身不讓它過＝沒有再生');
  assert.ok(withTier > noTier, '學了第 6 階＝機率改寫成 100%，每道都再生');
});

test('【引雷針】：優先劈範圍內生命值最低的敵人，且對範圍內目標加傷', () => {
  const c = loadContext();
  stubVfx(c);
  const calls = stubHits(c);
  setLegendary(c, ['thunderstrikeRod']);
  setLevels(c, 'thunderstrike', [1, 0, 0, 0, 0, 0, 0]);
  const fat = enemy(1e9, 20, 0, 'fat');
  const weak = enemy(100, 200, 0, 'weak');       // 20 米：在 24 米引雷範圍內
  const outside = enemy(50, 400, 0, 'outside');  // 40 米：範圍外，不該被優先挑
  const es = [fat, weak, outside];
  castThunder(c, playerEnt(), es);
  assert.ok(countFor(calls, weak) > 0, '範圍內最低血的敵人被劈到');
  assert.equal(countFor(calls, outside), 0, '範圍外的不進候選');
  assert.ok(calls.every((h) => h.total >= 20), '範圍內目標吃到 +20% 加傷');
});

/* ===========================================================================
   4) 落雷術的三個超神進化
   =========================================================================== */

test('【雷電矩陣】：橫向與直向各 N 道雷幕從場外掃到場外，相鄰兩道方向相反', () => {
  const c = loadContext();
  stubVfx(c);
  stubHits(c);
  maxLevels(c, 'thunderstrike');
  equip(c, 'thunderstrike');
  setUlt(c, 'thunderstrike', 'thunderMatrix', 1);
  const u = c.skills2Ult('thunderstrike');
  const lines = Math.round(u.def.fx.count + u.def.fx.countPer * u.lv);
  const p = playerEnt();
  c.castSkill2(p, [enemy(1e9, 0, 0, 'center')], 'thunderstrike', 'mv-float');

  const walls = c.SKILL2_RT.grounds.filter((f) => f.kind === 'thunderwall');
  assert.equal(walls.length, lines * 2, '橫向與直向各 ' + lines + ' 道');
  const norm = (a) => ((a % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
  const angles = walls.map((f) => Math.round(norm(f.angle) * 1000) / 1000);
  // 橫向：0（左→右）與 π（右→左）；直向：π/2 與 3π/2。相鄰兩道恰好差 180 度
  [0, Math.PI, Math.PI / 2, Math.PI * 1.5].forEach((want) => {
    assert.ok(angles.includes(Math.round(want * 1000) / 1000), '缺少朝向 ' + want.toFixed(3) + ' 的雷幕');
  });

  const span = c.bfSpawnDist();
  walls.forEach((f) => {
    assert.ok(f.length > span * 2, '牆身要蓋滿全場（' + f.length + ' > ' + span * 2 + '）');
    assert.ok(f.contact, '接觸判定：掃過去只算一次');
    assert.ok(f.speed > 0 && f.dest, '雷幕會移動，不是釘在原地');
    // 出生在行進方向的後方、落點在正前方＝真的橫貫全場
    const ux = Math.cos(f.angle), uy = Math.sin(f.angle);
    assert.ok(f.pos.x * ux + f.pos.y * uy < 0, '從行進方向的後方進場');
    assert.ok(f.dest.x * ux + f.dest.y * uy > 0, '掃到行進方向的前方出場');
    // 一個模擬步長最多前進一個牆厚，否則會跳過站在中間的敵人
    assert.ok(f.speed * c.SG_SIM_MAX_STEP_SEC <= f.width + 1e-6, '掃描速度不得超過牆厚 ÷ 模擬步長');
  });
});

test('【雷電矩陣】：掃過的敵人每道各吃 1 次傷害（不是每個節拍都吃）', () => {
  const c = loadContext();
  stubVfx(c);
  const calls = stubHits(c);
  maxLevels(c, 'thunderstrike');
  equip(c, 'thunderstrike');
  setUlt(c, 'thunderstrike', 'thunderMatrix', 1);
  const u = c.skills2Ult('thunderstrike');
  const lines = Math.round(u.def.fx.count + u.def.fx.countPer * u.lv);
  // 矩陣那一段的傷害值是固定的（魔攻 × pct%），用它把落雷本體的命中篩掉
  const matrixAtk = c.getStats().matk * (u.def.fx.pct + u.def.fx.pctPer * u.lv) / 100;
  const p = playerEnt();
  /* 四個象限各放一隻：牆身若沿著行進方向躺平（sgGroundRectAxis 漏掉這種牆型），
     只有站在中軸線上的敵人會被掃到——所以刻意沒有人站在 x=0 或 y=0 上。 */
  const es = [enemy(1e9, 120, 90, 'q1'), enemy(1e9, -150, 60, 'q2'),
    enemy(1e9, -80, -130, 'q3'), enemy(1e9, 200, -70, 'q4')];
  c.castSkill2(p, es, 'thunderstrike', 'mv-float');
  assert.equal(calls.length, 0, '施放當下不結算：落雷要落地、雷幕要掃過來');
  advance(c, p, es, 8);
  es.forEach((e) => {
    const matrixHits = calls.filter((h) => Math.abs(h.atk - matrixAtk) < 1e-6 && h.ent === e);
    assert.equal(matrixHits.length, lines * 2,
      e.name + ' 應被每一道各命中 1 次，共 ' + lines * 2 + ' 次');
  });
  assert.equal(c.SKILL2_RT.grounds.filter((f) => f.kind === 'thunderwall').length, 0, '掃完就收掉');
});

test('【雷電矩陣】：顯示矩形與傷害矩形是同一個（牆身垂直於行進方向、每拍推進不超過一個牆厚）', () => {
  const c = loadContext();
  const specs = stubVfx(c);
  stubHits(c);
  maxLevels(c, 'thunderstrike');
  equip(c, 'thunderstrike');
  setUlt(c, 'thunderstrike', 'thunderMatrix', 1);
  const p = playerEnt();
  const es = [enemy(1e9, 120, 90, 'q1')];
  c.castSkill2(p, es, 'thunderstrike', 'mv-float');
  const wall = c.SKILL2_RT.grounds.filter((f) => f.kind === 'thunderwall')[0];
  // 落點在抵達時會被清成 null（場域就地停駐），因此先把出生時的落點與速度留下來
  const born = { destX: wall.dest.x, destY: wall.dest.y, speed: wall.speed };
  // 牆身軸向必須垂直於行進方向；這一支同時餵傷害矩形與顯示矩形
  assert.equal(Math.round((c.sgGroundRectAxis(wall) - wall.angle) * 1000) / 1000,
    Math.round(Math.PI / 2 * 1000) / 1000, '牆身垂直於行進方向');
  advance(c, p, es, 4);
  const track = specs.filter((s) => s.variant === 'thunder-curtain' && s.elem === 'lightning' &&
    s.area && s.area.id === wall.vfxId)
    .map((s) => ({ x: s.area.x, y: s.area.y, w: s.area.w, h: s.area.h, a: s.area.a,
      destX: s.area.destX, destY: s.area.destY, speed: s.area.speed }));
  assert.ok(track.length > 10, '每一拍都要送出這道雷幕的當下位置（顯示層才跟得上）');
  assert.equal(Math.round(track[0].h), Math.round(wall.width), '顯示厚度＝判定厚度');
  assert.equal(Math.round(track[0].w), Math.round(wall.length), '顯示長度＝判定長度');
  assert.equal(track[0].a, c.sgGroundRectAxis(wall), '顯示軸向＝判定軸向');
  let maxStep = 0;
  for (let i = 1; i < track.length; i++) {
    maxStep = Math.max(maxStep, Math.hypot(track[i].x - track[i - 1].x, track[i].y - track[i - 1].y));
  }
  assert.ok(maxStep > 0, '雷幕確實在移動');
  assert.ok(maxStep <= wall.width + 1e-6, '一拍推進不超過一個牆厚，否則會跳過敵人');
  /* 顯示層要能在兩則事件之間自己把這段等速直線補完，因此事件必須帶足落點與速度
     （AI_RULES 8.3.1：不能只傳一個類型旗標讓顯示層自己猜）。 */
  assert.equal(track[0].destX, born.destX, '事件要帶落點 X');
  assert.equal(track[0].destY, born.destY, '事件要帶落點 Y');
  assert.equal(track[0].speed, born.speed, '事件要帶速度');
});

test('雷幕不得沿用火牆的畫法：兩個渲染器都要有自己的雷電分支', () => {
  const renderer = fs.readFileSync(path.join(root, 'js/battle-renderer.js'), 'utf8');
  const vfx = fs.readFileSync(path.join(root, 'js/vfx.js'), 'utf8');
  /* 火牆那一支把火焰色寫死在多邊形裡（theme 只影響少數幾層），借用它的話
     即使 elem 是 lightning，畫出來仍然是一道火牆——2026-08-26 使用者實機回報的就是這個。 */
  assert.match(renderer, /spec\.variant === 'thunder-curtain'\) spawnThunderCurtain\(spec\)/);
  assert.match(renderer, /function spawnThunderCurtain\(spec\)/);
  // 藍白電漿：刻意不動 VFX_ELEM_THEME.lightning（那是金黃色，改它會波及所有既有雷系特效）
  assert.match(renderer, /THUNDER_CURTAIN_THEME = \{ c1: '#7dd3fc'/);
  assert.match(vfx, /VFX_ELEM_THEME = \{[\s\S]*?lightning: \{ c1: '#f2b705'/, '既有雷系配色不得被本次改動');
  assert.match(vfx, /s\.variant === 'thunder-curtain'/);
});

test('【雷霆天劫】：裝配時永久運轉，每拍優先追擊兩個不同的低血敵人', () => {
  const c = loadContext();
  const specs = stubVfx(c);
  const calls = stubHits(c);
  maxLevels(c, 'thunderstrike');
  equip(c, 'thunderstrike');
  setUlt(c, 'thunderstrike', 'heavenTribulation', 1);
  const p = playerEnt();
  const fat = enemy(1e9, 20, 0, 'fat');
  const weak = enemy(1e8, 40, 0, 'weak');
  const es = [fat, weak];
  // 沒有施放技能，也應該自己跑起來
  advance(c, p, es, 2);
  assert.ok(calls.length > 0, '永久雷電不必施放就會運轉');
  assert.ok(calls.some((h) => h.ent === weak), '每拍選到最低血敵人');
  assert.ok(calls.some((h) => h.ent === fat), '同拍第二道雷另選敵人');
  const tribulation = specs.filter((s) => s.variant === 'heaven-tribulation-strike');
  assert.ok(tribulation.length > 0, '天劫每次追擊都要派送特效');
  for (const s of tribulation) {
    assert.deepEqual(Object.assign({}, s.vfx), { attack: 'bolt-sky-purple', hit: 'hit-thunder-purple' }, '天劫只讀本列觸發角色');
    assert.equal(s.hit, false, '雷柱不提前播放命中');
  }

  // 卸下技能就停
  c.G.player.loadout = [];
  const settled = calls.length;
  advance(c, p, es, 2);
  assert.equal(calls.length, settled, '沒裝配在技能列就不生效');
});

test('【雷霆天劫】兩個八米落點各自結算，重疊雙傷且單敵仍有兩道', () => {
  const c = loadContext();
  const specs = stubVfx(c);
  const calls = stubHits(c);
  maxLevels(c, 'thunderstrike');
  equip(c, 'thunderstrike');
  setUlt(c, 'thunderstrike', 'heavenTribulation', 1);
  const p = playerEnt();
  const weak = enemy(1e8, 20, 0, 'weak');
  const second = enemy(2e8, 180, 0, 'second');
  const overlap = enemy(3e8, 100, 0, 'overlap');
  const outside = enemy(4e8, 295, 0, 'outside');
  const es = [outside, overlap, second, weak];
  c.GT = .25;
  c.SKILL2_RT.tribulationAt = .25;
  c.sgTickHeavenTribulation(tickCtx(c, p, es), .05);
  const bolts = specs.filter((s) => s.variant === 'heaven-tribulation-strike');
  const impacts = specs.filter((s) => s.variant === 'heaven-tribulation-impact');
  assert.deepEqual(bolts.map((s) => s.targets[0]), ['weak', 'second']);
  assert.deepEqual(bolts.map((s) => [s.area.x, s.area.y]), [[20, 0], [180, 0]], '雷柱在結算前固定落點');
  assert.deepEqual(impacts.map((s) => s.targets[0]), ['weak', 'second']);
  assert.deepEqual(impacts.map((s) => [s.area.x, s.area.y, s.area.r]), [[20, 0, 8 * M], [180, 0, 8 * M]]);
  assert.equal(countFor(calls, weak), 1);
  assert.equal(countFor(calls, second), 1);
  assert.equal(countFor(calls, overlap), 2);
  assert.equal(countFor(calls, outside), 0);
  const base = calls[0].atk;
  assert.ok(calls.every((h) => h.atk === base), '每道維持表定單道傷害');
  assert.equal(c.SKILL2_RT.tribulationAt, .5, '兩道共用原本節拍');

  specs.length = 0;
  calls.length = 0;
  c.GT = .5;
  c.sgTickHeavenTribulation(tickCtx(c, p, [weak]), .05);
  assert.deepEqual(specs.filter((s) => s.variant === 'heaven-tribulation-strike').map((s) => s.targets[0]), ['weak', 'weak']);
  assert.equal(countFor(calls, weak), 2, '單敵可受兩道傷害');
});

test('【雷霆天劫】普通落雷保留本體特效，不被天劫觸發欄覆蓋', () => {
  const c = loadContext();
  const specs = stubVfx(c);
  stubHits(c);
  maxLevels(c, 'thunderstrike');
  equip(c, 'thunderstrike');
  setUlt(c, 'thunderstrike', 'heavenTribulation', 1);
  const p = playerEnt();
  const es = [enemy(1e9, 20, 0, 'target')];
  c.castSkill2(p, es, 'thunderstrike', 'mv-float');
  const ordinary = specs.filter((s) => s.variant === 'thunder-strike');
  assert.ok(ordinary.length > 0, '手動施放會產生普通落雷');
  for (const s of ordinary) {
    assert.equal(s.vfx.attack, 'bolt-thunderstrike-bluewhite', '普通落雷仍讀第一階本體外觀');
    assert.equal(s.vfx.hit, 'hit-thunder-blue', '普通落雷仍讀第七階本體命中');
  }
});

test('【永恒雷獄】舊秒數配置過渡：每 gap 秒免費重施，持續時間走完就停', () => {
  const c = loadContext();
  c.SKILLS2.thunderstrike.ult[2].fx = { sec: 3, secPer: 0.3, gap: 1, gapPer: -0.05 };
  stubVfx(c);
  stubHits(c);
  maxLevels(c, 'thunderstrike');
  equip(c, 'thunderstrike');
  setUlt(c, 'thunderstrike', 'eternalThunderPrison', 1);
  const p = playerEnt();
  p.mp = 100000;
  const es = [enemy(1e9, 20, 0, 'a')];
  const mpBefore = p.mp;
  c.castSkill2(p, es, 'thunderstrike', 'mv-float');
  const mpAfter = p.mp;
  assert.ok(mpBefore > mpAfter, '手動施放要扣魔');
  assert.ok(c.SKILL2_RT.ultRepeat.thunderstrike, '施放後起算重複節拍');
  advance(c, p, es, 1.2);
  assert.equal(p.mp, mpAfter, '重複施放不扣魔');
  advance(c, p, es, 8);
  assert.equal(c.SKILL2_RT.ultRepeat.thunderstrike, undefined, '持續時間走完就回收');
});

/* ===========================================================================
   5) 接線與參數表
   =========================================================================== */

test('第八批十個傳奇特效：全部位可出現，且關聯到新版技能群組', () => {
  const c = loadContext();
  const NEW_ONES = {
    chainlightningSurge: ['電荷連鎖', 'sword1h', 'chainlightning'],
    chainlightningVolley: ['電擊', 'sword1h', 'chainlightning'],
    chainlightningScatter: ['雷散落', 'sword1h', 'chainlightning'],
    chainlightningSuper: ['超導', 'sword1h', 'chainlightning'],
    chainlightningOverload: ['過載', 'sword1h', 'chainlightning'],
    thunderstrikeTriple: ['三重雷', 'wand1h', 'thunderstrike'],
    thunderstrikeLock: ['雷鎖', 'wand1h', 'thunderstrike'],
    thunderstrikeQuake: ['震雷', 'wand1h', 'thunderstrike'],
    thunderstrikeRebirth: ['雷之再生', 'wand1h', 'thunderstrike'],
    thunderstrikeRod: ['引雷針', 'wand1h', 'thunderstrike']
  };
  Object.keys(NEW_ONES).forEach((id) => {
    const def = c.PASSIVE_POOL[id];
    const [name, weaponType, gid] = NEW_ONES[id];
    assert.ok(def, id + ' 必須在傳奇特效池裡');
    assert.equal(def.name, name);
    assert.equal(def.legendary, true);
    assert.equal(def.type, 'lightning', id + ' 應為雷屬性');
    assert.deepEqual(Array.from(def.weaponTypes || []), []);
    assert.equal(def.relatedSkill, gid);
    assert.ok(def.desc && def.desc.length > 0);
  });
});

test('legendarySkill2Mods：兩個雷系群組的傳奇 fx 不互相汙染', () => {
  const c = loadContext();
  setLegendary(c, ['chainlightningSurge', 'thunderstrikeLock']);
  assert.equal(c.legendarySkill2Mods('chainlightning').chainLinkProc.count, 2);
  assert.equal(c.legendarySkill2Mods('chainlightning').chainLinkProc.chance, 35);
  assert.equal(c.legendarySkill2Mods('chainlightning').thunderPool, undefined, '不跨群組');
  assert.equal(c.legendarySkill2Mods('thunderstrike').thunderPool.chance, 25);
  assert.equal(c.legendarySkill2Mods('thunderorb'), null, '沒有關聯特效的群組回 null');
});

test('參數表往返：Skills2 的六個超神進化列與 Equipment_Affix 的十個新特效都落表', () => {
  const skills2 = fs.readFileSync(path.join(root, 'config/CSV/Skills2.csv'), 'utf8');
  ['skyThunderArray', 'eternalSuperconductor', 'flyingThunderGod',
    'thunderMatrix', 'heavenTribulation', 'eternalThunderPrison'].forEach((id) => {
    assert.ok(skills2.includes(id), 'Skills2.csv 缺少超神進化 ' + id);
  });
  const affix = fs.readFileSync(path.join(root, 'config/CSV/Equipment_Affix.csv'), 'utf8');
  ['chainlightningSurge', 'chainlightningVolley', 'chainlightningScatter', 'chainlightningSuper',
    'chainlightningOverload', 'thunderstrikeTriple', 'thunderstrikeLock', 'thunderstrikeQuake',
    'thunderstrikeRebirth', 'thunderstrikeRod'].forEach((id) => {
    assert.ok(affix.includes(id), 'Equipment_Affix.csv 缺少傳奇特效 ' + id);
  });
  const status = fs.readFileSync(path.join(root, 'config/CSV/Status.csv'), 'utf8');
  assert.ok(status.includes('sgSuperconduct'), 'Status.csv 缺少超導電荷');
  assert.ok(status.includes('sgThunderQuake'), 'Status.csv 缺少震雷雷痕');
});

test('【永恒超導體】：目標死亡從當下位置改追，無目標／玩家死亡即收回且不提前疊層',()=>{
 const c=loadContext(),playerTarget=c.playerEventFloatTarget,specs=stubVfx(c),calls=stubHits(c);c.playerEventFloatTarget=playerTarget;
 maxLevels(c,'chainlightning');equip(c,'chainlightning');setUlt(c,'chainlightning','eternalSuperconductor',1);
 const p=playerEnt(),a=enemy(1000,100,0,'a'),b=enemy(1000,200,0,'b'),out={dmg:0};
 c.BF_PLAYER.x=0;c.BF_PLAYER.y=0;c.Math.random=()=>0;
 const cfg={pEnt:p,st:c.getStats(),dmgVal:100,speedPx:100,out},ctx={pEnt:p,getEnemies:()=>[a,b]};
 c.sgChainSuperconductor(p,cfg.st,cfg,[a,b],'mv-float',out);
 c.GT=.5;c.sgTickSuperconduct(ctx);a.hp=0;c.GT=.6;c.sgTickSuperconduct(ctx);
 assert.equal(c.SKILL2_RT.superconductFlight.target,b);
 assert.equal(specs.at(-1).area.sourceX,50,'不能重回玩家起點');
 assert.equal(specs.at(-2).variant,'lightning-chain-end','舊追蹤特效立即回收');
 assert.equal(calls.length,0);assert.equal(c.buffVal(p,'sgSuperconduct'),0);
 p.hp=0;c.GT=.7;c.sgTickSuperconduct(ctx);assert.equal(c.SKILL2_RT.superconductFlight,null);
 p.hp=1000;c.sgChainSuperconductor(p,cfg.st,cfg,[b],'mv-float',out);
 b.pos.x=10000;c.GT=.8;c.sgTickSuperconduct(ctx);assert.equal(c.SKILL2_RT.superconductFlight,null,'離開搜敵範圍立即消失');
});

test('【雷電矩陣】真實普通落雷與再生事件不借用循環雷柱，完整施放結束無殘留', () => {
 const c=loadContext();const events=stubVfx(c);stubHits(c);
 maxLevels(c,'thunderstrike');equip(c,'thunderstrike');setUlt(c,'thunderstrike','thunderMatrix',1);
 c.Math.random=()=>0;
 const Core=require('../js/vfx-core.js'),Runtime=require('../js/vfx-runtime.js');
 const adapter=Runtime.create({core:Core,resolver:{has:()=>true,resolve:id=>id},fxBackend:Core.createNullBackend(),zoneBackend:Core.createNullBackend(),billboardBackend:Core.createNullBackend(),ctx:{posOf:()=>({x:0,y:0}),playerPos:()=>({x:0,y:0})}});
 const presets=new Set();let consumed=0;
 const p=playerEnt(),enemies=[enemy(1e12,0,0,'center'),enemy(1e12,50,0,'other')];
 c.castSkill2(p,enemies,'thunderstrike','mv-float');
 for(let tick=0;tick<400;tick++){
  advance(c,p,enemies,.05);
  while(consumed<events.length){const e=events[consumed++];
   for(const id of Object.values(e.vfx||{}))if(!presets.has(id)){adapter.registerPresets([JSON.parse(fs.readFileSync(path.join(root,'vfx/presets',id+'.json'),'utf8'))]);presets.add(id);}
   adapter.tryPlay(e);
  }
  adapter.update(.05);
 }
 const ordinary=events.filter(e=>e.variant==='thunder-strike');
 assert(ordinary.length>2,'包含追加落雷與再生');
 for(const e of ordinary)assert.equal(e.vfx.attack,'bolt-thunderstrike-bluewhite');
 assert(events.some(e=>e.variant==='thunder-curtain'&&e.vfx.attack==='bolt-curtain-lightning'));
 assert(events.some(e=>e.variant==='thunder-impact'));
 const result=adapter.stats();
 for(const key of ['fx','zone','air','billboard'])assert.equal(result[key].activeEffects,0,key+' 不應殘留循環電柱');
 assert.equal(result.grounds,0);assert.equal(result.pending,0);
 adapter.destroy();
});
