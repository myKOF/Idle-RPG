const table = require('./helpers/skill-table.cjs');
/* 新版主動技能系統（2026-08-13 技能改造第一批，js/skills2.js）
   守住六件事：
     1. SKILLS2 定義表形狀正確，且與 config/CSV/Skills2.csv 完整往返
     2. 等級正規化：缺項零級、階層循序解鎖、上限夾限
     3. 升級／降級指令的驗證與金幣扣款
     4. 戰場幾何：米換算、直線貫穿、扇形、最近 N 敵
     5. 施放機制：次數合成、彈射鏈、冷卻寫入、爆擊縮冷卻、DoT 塗抹與零日感染、屍爆
     6. 暴風之舞化身：自動施放、普攻暫停旗標、到期清除 */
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
  ['js/util.js', 'js/strings_data.js', 'js/strings.js', 'js/data.js', 'js/status.js', 'js/formula.js', 'js/battlefield.js', 'js/combat.js', 'js/skills.js', 'js/skills2.js']
    .forEach((file) => vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), context, { filename: file }));
  context.G = { player: { skillMastery: { level: 480, xp: 0 }, gold: 0, skills2: { levels: {} }, loadout: [] }, stage: { current: 1 } };
  // 戰鬥案例明確建立已學習的第一階，不再依賴產品隱含贈送等級。
  for (const gid of Object.keys(context.SKILLS2)) context.G.player.skills2.levels[gid] = [1, 0, 0, 0, 0, 0, 0];
  // 測試用固定屬性（getStats 為全域函式，直接覆蓋）
  context.getStats = () => ({
    atk: 1000, matk: 0, hp: 1000, mp: 100, level: 10, aspd: 2, cdr: 0,
    critRate: 0, critDmg: 150, hit: 100, tenacity: 0,
    passives: {}, elemAtk: null, elemDmgPct: 0, elemDmgUp: 0,
    eliteDmg: 0, bossDmg: 0, normalDmg: 0, totalDmgPct: 0, dmgVsElem: null,
    aoeDmg: 0, globalDmgRed: 0
  });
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
  /* 法力給足：高階施法消耗依表格已到 1500，這裡驗機制不驗法力。 */
  return { hp: 1000, mp: 1e9, shield: 0, shieldMax: 0, skillCds: {}, buffs: {}, dots: [], effects: {}, _lockTarget: null };
}
/* vm 內建立的陣列與宿主的 Array 原型不同，strict deepEqual 會因原型不相等而失敗；
   數值陣列一律先轉純資料再比。 */
function plain(v) { return JSON.parse(JSON.stringify(v)); }

test('疾風斬逐段傷害與新版特效同拍，月牙以目標為中心且只播放一次', () => {
  for (const [moon, adjusted] of [[false,false], [true,false], [true,true]]) {
    const c = loadContext();
    c.resetSkill2RT();
    c.GT = 0;
    if (adjusted) {
      c.SKILLS2.gale.tiers[0].fx.castM = 9;
      c.SKILLS2.gale.tiers[0].fx.gap = .35;
      c.SKILLS2.gale.tiers[6].fx.castM = 11;
      c.SKILLS2.gale.tiers[6].fx.m = 8;
      assert.equal(c.skills2CastRangePx('gale', [1,0,0,0,0,0,0]), 90);
      assert.equal(c.skills2CastRangePx('gale', [1,0,0,0,0,0,1]), 110);
    }
    c.skills2Levels=()=>[1,0,0,0,0,0,moon?1:0]; // 本測試直接呼叫施法，等級替身與傳入值一致
    const gap = c.SKILLS2.gale.tiers[0].fx.gap || c.SG_MULTI_ATTACK_GAP_SEC;
    c.sgLegend = () => ({});
    c.sgUlt = () => null;
    const events = [], stamps = [];
    c.playCombatVfx = s => events.push(plain(s));
    c.enemyEventFloatTarget = e => e.name;
    c.sgGaleOnHit = () => {};
    c.sgHitOne = (p, st, target, dmg, gid, sel, out, delay) => {
      stamps.push({at: c.GT, dmg, target: target.name, delay}); out.dmg += dmg;
      return {dmg, miss: false};
    };
    const targets = [enemy(100000, 30, 0, 'a'), enemy(100000, 40, 0, 'b')];
    c.bfTargetsAround = () => targets;
    const out = {dmg: 0, killed: false};
    c.sgCastGale(playerEnt(), {atk: 1000}, c.SKILLS2.gale, [1,0,0,0,0,0,moon?1:0], targets, targets[0], 'mv-float', out);
    assert.equal(events.length, 1);
    assert.equal(events[0].vfx.attack, table.vfx('gale',moon?7:1,'攻擊特效'));
    assert.deepEqual(events[0].targets, []);
    if (moon) assert.equal(events[0].area.r, c.bfMeterPx(c.sgVal(c.SKILLS2.gale.tiers[6].fx, 'm', 1)));
    c.GT = gap - .01; c.sgTickGaleStrikes({}); assert.equal(events.length, 1);
    c.GT = gap; c.sgTickGaleStrikes({}); assert.equal(events.length, 2);
    c.GT = gap * 2; c.sgTickGaleStrikes({}); assert.equal(events.length, 3);
    assert.deepEqual([...new Set(stamps.map(s => s.at))], [0,gap,gap*2]);
    assert.ok(stamps.every(s => s.delay === 0));
    assert.equal(stamps.length, 6);
    assert.equal(out.dmg, 8100 * (moon ? 1 + c.sgVal(c.SKILLS2.gale.tiers[6].fx, 'pct', 1) / 100 : 2));
    c.resetSkill2RT(); assert.equal(c.SKILL2_RT.galeStrikes.length, 0);
  }
});
test('疾風破死亡後固定落點完成範圍連擊，空範圍仍播放', () => {
  for (const killEach of [false, true]) {
    const c = loadContext();
    c.resetSkill2RT(); c.GT = 0;
    c.sgLegend = () => ({}); c.sgUlt = () => null; c.sgGaleOnHit = () => {};
    const events = [], hits = [];
    c.playCombatVfx = s => events.push({ at: c.GT, area: plain(s.area), targets: plain(s.targets) });
    c.enemyEventFloatTarget = e => e.name;
    c.sgHitOne = (p, st, target, dmg, gid, sel, out) => {
      hits.push({ at: c.GT, target: target.name }); out.dmg += dmg;
      if (killEach) target.hp = 0;
      return { dmg, miss: false };
    };
    const a = enemy(10000, 10, 0, 'a'), b = enemy(10000, 20, 0, 'b');
    const far = enemy(10000, 10000, 0, 'far'), dead = enemy(0, 0, 0, 'dead');
    const p = playerEnt(), out = { dmg: 0, killed: false };
    const gap = c.SKILLS2.gale.tiers[0].fx.gap || c.SG_MULTI_ATTACK_GAP_SEC;
    c.sgCastGale(p, { atk: 1000 }, c.SKILLS2.gale, [10,0,0,0,0,0,0],
      [a, dead, far, b], a, 'mv-float', out);
    if (killEach) a.pos.x = 5000;
    c.GT = gap; c.sgTickGaleStrikes({});
    if (killEach) far.pos.x = 30; // 新進入固定落點範圍的存活敵人仍會被下一段打中。
    c.GT = gap * 2; c.sgTickGaleStrikes({});
    assert.deepEqual(events.map(e => e.at), [0,gap,gap*2]);
    assert.ok(events.every(e => e.area.x === 10 && e.area.y === 0 && e.area.r === 100 && e.targets.length === 0));
    assert.deepEqual(hits.map(h => h.target), killEach ? ['a','b','far'] : ['a','b','a','b','a','b']);
    assert.deepEqual(hits.map(h => h.at), killEach ? [0,0,gap*2] : [0,0,gap,gap,gap*2,gap*2]);
    assert.equal(c.SKILL2_RT.galeStrikes.length, 0);
  }
});
/* 傷害管線替身：固定 100 傷、可指定爆擊——測「機制」不測「公式」（公式由既有測試守）。 */
function stubHits(c, opts) {
  const calls = [];
  c.resolveHit = function (attacker, defender) {
    calls.push(defender);
    const dmg = (opts && opts.dmg) || 100;
    defender.hp = Math.max(0, defender.hp - dmg);
    return { dmg, crit: !!(opts && opts.crit), miss: false, blocked: false, killed: defender.hp <= 0 };
  };
  c.applySkillFinalDamageMultiplier = function () {};
  return calls;
}

test('cleave 迴旋斬改為近戰範圍內不限人數，強化斬同步放大範圍', () => {
  const c = loadContext();
  const calls = stubHits(c);
  c.chance = () => false;
  c.G.player.skills2.levels.cleave = [1, 0, 0, 0, 0, 0, 0];
  const p = playerEnt();
  const front = enemy(1e9, 20, 0, '前');
  const side = enemy(1e9, 0, 30, '側');
  const back = enemy(1e9, -40, 0, '後');
  const outside = enemy(1e9, 150, 0, '外');

  c.castSkill2(p, [front, side, back, outside], 'cleave', 'mv-float');
  c.GT = 0.5; c.tickSkill2(0.5, {pEnt:p,getEnemies:()=>[front,side,back,outside],floatSel:'mv-float'});
  assert.equal(calls.length, 3, '刀波擴張後命中範圍內三名敵人');
  assert.ok(calls.includes(front) && calls.includes(side) && calls.includes(back));
  assert.ok(!calls.includes(outside), '範圍外敵人不應被命中');
  assert.equal(c.SKILLS2.cleave.tiers[0].fx.count, undefined, '迴旋斬不再有目標人數上限');
  assert.equal(c.SKILLS2.cleave.tiers[1].fx.range, 15);
  assert.equal(c.SKILLS2.cleave.tiers[1].fx.rangePer, 1.5);
  assert.equal(c.skills2CastRangePx('cleave', [1, 0, 0, 0, 0, 0, 0]), c.bfMeterPx(8));
  assert.equal(c.skills2CastRangePx('cleave', [1, 1, 0, 0, 0, 0, 0]), c.bfMeterPx(8 * 1.165));
  assert.equal(c.skills2CastRangePx('cleave', [1, 10, 0, 0, 0, 0, 0]), c.bfMeterPx(8 * 1.3));
});

test('迴身四方斬各道完整刀環逐波擴張，每道只命中一次', () => {
  const c = loadContext();
  const calls = stubHits(c);
  c.chance = () => false;
  c.G.player.skills2.levels.cleave = [1, 1, 1, 1, 1, 1, 1];
  const p = playerEnt();
  const anchor = enemy(1e9, 16, 0, '基準');
  p._lockTarget = anchor;
  const targets = [anchor];
  [20, 110, 200, 290].forEach((deg, i) => {
    const rad = deg * Math.PI / 180;
    targets.push(enemy(1e9, Math.cos(rad) * 100, Math.sin(rad) * 100, '扇形' + i));
  });
  // 30 度邊界只可歸屬前方斬擊，不能因 bfConeTargets 的雙包含而重複命中。
  const boundary = enemy(1e9, Math.cos(Math.PI / 6) * 100, Math.sin(Math.PI / 6) * 100, '邊界');
  targets.push(boundary);

  c.castSkill2(p, targets, 'cleave', 'mv-float');
  assert.equal(calls.length, 0, '四方斬應先建立向外飛行的傷害判定');
  /* 波數＝基礎 1＋第四階 floor(times)（小數不補）＋第七階 times，皆讀表（曾為 5 波）。 */
  const WAVES = 1 + Math.floor(table.fx('cleave', 4, 'times', 1)) + table.fx('cleave', 7, 'times', 1);
  const starts = c.SKILL2_RT.projectiles.filter(x=>x.gid==='cleave').map(x=>x.beginAt);
  assert.deepEqual(Array.from(starts, x=>Math.round(x*1000)), Array.from({ length: WAVES }, (_, i) => i * 300));
  c.GT = 0.05;
  c.tickSkill2(0.05, { pEnt: p, getEnemies: () => targets, floatSel: 'mv-float', onDeaths() {} });
  assert.equal(calls.length, 1, '第二波尚未起飛，僅第一波命中中心附近的基準目標');
  for (let step=2;step<=40;step++) {
    c.GT=step*0.05;
    c.tickSkill2(0.05, { pEnt: p, getEnemies: () => targets, floatSel: 'mv-float', onDeaths() {} });
  }

  assert.equal(calls.length, targets.length * WAVES, '基礎一波、連斬與七階波數相加');
  for (const target of targets) {
    assert.equal(calls.filter((hit) => hit === target).length, WAVES,
      target.name + ' 每一道只命中一次');
  }
});

/* ---- 1) 定義表 ---- */

test('SKILLS2：23 個群組、每組 7 階、欄位齊全且說明模板的參數鍵都存在', () => {
  const c = loadContext();
  const gids = Object.keys(c.SKILLS2);
  assert.deepEqual([...gids].sort(), ['thrust', 'cleave', 'knife', 'gale', 'bloodblade', 'dualdance', 'counter', 'bloodrage',
    'fireball', 'firepillar', 'firehunt', 'rockarmor', 'mire', 'earthguard',
    'chainlightning', 'thunderstrike', 'thunderorb',
    'icearrow', 'waterball', 'frostnova',
    'windblade', 'vacuumslash', 'stormbarrier'].sort());
  gids.forEach((gid) => {
    const g = c.SKILLS2[gid];
    const isPassive = c.skills2IsPassive(gid);
    assert.ok(g.name && g.emoji, gid + ' 缺名稱/圖標');
    assert.ok(g.range === undefined || typeof g.range === 'string', gid + ' range 欄位型別不合法');
    assert.ok(g.dmgType === undefined || g.dmgType === 'phys' || g.dmgType === 'magic', gid + ' 傷害類型不合法');
    assert.ok(g.elem === undefined || typeof g.elem === 'string', gid + ' 傷害屬性欄位型別不合法');
    /* 被動群組不主動施放＝無群組冷卻；主動群組必須有正冷卻。
       群組層 cost 對被動群組不再必須是 0——反擊自 2026-08-19 起每階觸發各自扣魔，
       群組層那一格＝第 1 階的觸發消耗（實際扣魔看 tiers[i].cost，由
       tests/skill2-counter-bloodrage.test.cjs 守）。 */
    assert.ok(isPassive ? (g.cd === 0 && g.cost >= 0) : (g.cd > 0 && g.cost >= 0), gid + ' 冷卻/消耗不合法');
    assert.equal(g.tiers.length, c.SG_TIER_COUNT, gid + ' 階數不是 ' + c.SG_TIER_COUNT);
    g.tiers.forEach((t, i) => {
      assert.ok(t.name, gid + ' 第 ' + (i + 1) + ' 階缺名稱');
      assert.ok(t.goldBase > 0 && t.goldGrow >= 1, gid + ' 第 ' + (i + 1) + ' 階升級費用不合法');
      // 說明模板引用的 {鍵} 必須都在 fx 裡（顯示時代入計算值）
      String(t.desc || '').replace(/\{(\w+)\}/g, (m, key) => {
        /* {rangeLength}／{rangeWidth} 由 describeSkill2Tier 讀群組 range 代入，不在 fx 內。 */
        if (key === 'rangeLength' || key === 'rangeWidth') { assert.ok(g.range, gid + ' 引用範圍尺寸但群組沒有 range'); return m; }
        assert.ok(t.fx[key] !== undefined, gid + ' 第 ' + (i + 1) + ' 階說明模板引用了不存在的參數 {' + key + '}');
        return m;
      });
    });
  });
});

test('SKILLS2 與 config/CSV/Skills2.csv 完整往返（每階一列 ＋ 超神進化每選項一列）', () => {
  const c = loadContext();
  const csv = fs.readFileSync(path.join(root, 'config/CSV/Skills2.csv'), 'utf8').replace(/^﻿/, '');
  const rows = csv.trim().split(/\r?\n/);
  let tierTotal = 0;
  Object.keys(c.SKILLS2).forEach((gid) => {
    tierTotal += c.SKILLS2[gid].tiers.length;
    // 超神進化（階數 8/9/10）＝三選一，每個選項一列
    tierTotal += (c.SKILLS2[gid].ult || []).length;
  });
  /* 敵人專用技能（類別＝enemy，ENEMY_SKILLS2）也在這張表，但不是玩家技能：不算進 SKILLS2 的階數 */
  const enemyCount = Object.keys(c.ENEMY_SKILLS2 || {}).length;
  assert.ok(enemyCount > 0, '應有敵人專用技能列');
  assert.equal(rows.length - 1 - enemyCount, tierTotal, 'CSV 列數應為每階一列（含超神進化選項）加上敵人技能列');
  assert.match(rows[0], /群組ID/);
  for(const column of ['施放距離（米）','搜敵範圍（米）','傷害範圍（米）','飛行距離（米）']) assert.ok(table.headers.includes(column),column);
  assert.ok(!table.headers.includes('range'));
  assert.ok(!table.headers.includes('作用距離（米；用途見說明）'));
  const tools=require('../tools/config_tables.cjs');
  const [header,...cells]=tools.csvParse(csv);
  const rebuilt=tools.evalLiteral(tools.extractLiteral(tools.SCHEMAS.Skills2.rebuild(cells,header).SKILLS2,'SKILLS2').literal);
  assert.deepEqual(plain(rebuilt),plain(c.SKILLS2),'CSV與執行資料逐列完整一致');
  const rebuiltEnemy=tools.evalLiteral(tools.extractLiteral(tools.SCHEMAS.Skills2.rebuild(cells,header).ENEMY_SKILLS2,'ENEMY_SKILLS2').literal);
  assert.deepEqual(plain(rebuiltEnemy),plain(c.ENEMY_SKILLS2),'敵人專用技能列與執行資料逐列完整一致');
  assert.match(rows[0], /效果參數\(JSON\)/);
  assert.match(rows[0], /超神ID/);
});

test('突刺 1～7 階規格：數值、次數、距離與方向符合公開技能表', () => {
  const c = loadContext();
  const t = c.SKILLS2.thrust.tiers;
  assert.equal(c.SKILLS2.thrust.range, '12*3', '突刺初始範圍應由 range 欄位指定');
  assert.deepEqual(plain(c.sgRange(c.SKILLS2.thrust.range)), { length: 12, width: 3 });
  /* 數值讀 Skills2 效果參數（使用者會調整）；幾何欄（速度、距離、半徑）併入同一個 fx。 */
  const fxOf = (tier) => JSON.parse(table.row('thrust', tier)['效果參數(JSON)']);
  assert.deepEqual(plain(t.map((tier) => tier.fx)), [
    { ...fxOf(1), speed: table.number('thrust',1,'飛行子彈速度（米／秒）') },
    fxOf(2),
    fxOf(3),
    { ...fxOf(4), range: 20, rangePer: 2 },
    fxOf(5),
    { ...fxOf(6), m: 5, mPer: 0.5 },
    fxOf(7)
  ]);
  assert.equal(t[3].fx.count, 3, '第四階三道平行突刺'); assert.equal(t[6].fx.directions, 4, '第七階四方向');
  assert.doesNotMatch(t[0].desc, /米×寬|\{m\}|\{width\}/, '初始範圍不應寫入遊戲說明');
  assert.match(t[3].desc, /\{count\} 道平行貫穿突刺/);
  assert.match(t[5].desc, /貫穿路徑上所有敵人/);
  assert.match(t[6].desc, /上下左右四個方向/);
});

/* ---- 2) 等級正規化 ---- */

test('sgEffectiveLevels：缺項零級、上限夾限、前一階未達 Lv.1 時後續階視為 0', () => {
  const c = loadContext();
  // 沒有任何存檔資料：尚未學習。
  assert.deepEqual(plain(c.sgEffectiveLevels(null, 'thrust')), [0, 0, 0, 0, 0, 0, 0]);
  // 超上限夾到 10；小數取整
  assert.deepEqual(plain(c.sgEffectiveLevels({ thrust: [99, 3.7, 0, 0, 0, 0, 0] }, 'thrust')),
    [10, 3, 0, 0, 0, 0, 0]);
  // 斷層：第 2 階 0 級 → 第 3 階以後全部視為 0
  assert.deepEqual(plain(c.sgEffectiveLevels({ thrust: [5, 0, 4, 2, 0, 0, 0] }, 'thrust')),
    [5, 0, 0, 0, 0, 0, 0]);
  // 未知群組回傳 null
  assert.equal(c.sgEffectiveLevels({}, 'nope'), null);
});

/* ---- 2b) 解鎖門檻（參數表「解鎖轉生/等級」欄，格式 轉生次數|等級）----
   使用者決策 2026-08-16：
     - 進度比較是「轉生數優先，同轉生數才比等級」（轉生會把等級打回 1，
       用 AND 比較會讓每次轉生都把整份技能表重新鎖上）
     - 未解鎖的階一律視為 Lv.0，含第 1 階的預設開啟＝技能本身也不能施放 */
test('解鎖門檻：轉生數優先比較，未解鎖的階視為 Lv.0（含第 1 階的預設開啟）', () => {
  const c = loadContext();

  // 純判定：0 轉 100 級的門檻
  const need = { reinc: 0, lv: 100 };
  assert.equal(c.sgTierUnlockedBy(need, 99, 0), false);
  assert.equal(c.sgTierUnlockedBy(need, 100, 0), true);
  assert.equal(c.sgTierUnlockedBy(need, 1, 1), true, '轉生數更高＝前面幾轉的門檻全部通過');
  assert.equal(c.sgTierUnlockedBy({ reinc: 1, lv: 200 }, 999, 0), false, '轉生數不足時等級再高也不算');
  assert.equal(c.sgTierUnlockedBy({ reinc: 1, lv: 200 }, 200, 1), true);
  assert.equal(c.sgTierUnlockedBy(null, 0, 0), true, '留白＝無門檻');

  /* 門檻讀各階 unlock（使用者會調整）：挑第 1 階就有 0 轉等級門檻的群組驗「整組視為 Lv.0」，
     再挑中段才有門檻的群組驗「只解到門檻前一階」。 */
  const gate = (gid, i) => c.SKILLS2[gid].tiers[i].unlock;
  const lockedGid = Object.keys(c.SKILLS2).find(gid => !c.skills2IsPassive(gid) && gate(gid, 0).reinc === 0 && gate(gid, 0).lv > 1);
  const g0 = gate(lockedGid, 0);
  c.G.player.level = g0.lv - 1;
  c.G.player.reincarnations = 0;
  c.G.player.skills2.levels[lockedGid] = [5, 3, 0, 0, 0, 0, 0];
  assert.deepEqual(plain(c.skills2Levels(lockedGid)), [0, 0, 0, 0, 0, 0, 0]);
  assert.equal(c.skills2Castable(lockedGid), false, '未解鎖的技能不能施放');

  // 達標後原樣回來：未解鎖只是「視為 Lv.0」，不會動到存檔
  c.G.player.level = Math.max(g0.lv, gate(lockedGid, 1).lv);
  assert.deepEqual(plain(c.skills2Levels(lockedGid)), [5, 3, 0, 0, 0, 0, 0]);
  assert.equal(c.skills2Castable(lockedGid), true);

  // 火狩：第 k 階起才有更高的 0 轉等級門檻，未達時只解到第 k 階前
  const k = c.SKILLS2.firehunt.tiers.findIndex(t => t.unlock.reinc === 0 && t.unlock.lv > gate('firehunt', 0).lv);
  assert.ok(k > 0, '火狩中段階有等級門檻');
  const full = [5, 3, 2, 2, 2, 2, 2], upTo = n => full.map((v, i) => i < n ? v : 0);
  c.G.player.skills2.levels.firehunt = full.slice();
  c.G.player.level = gate('firehunt', k).lv - 1;
  assert.deepEqual(plain(c.skills2Levels('firehunt')), upTo(k));

  // 轉生後等級歸 1，但 0 轉的門檻全部算通過
  c.G.player.level = 1;
  c.G.player.reincarnations = 1;
  assert.deepEqual(plain(c.skills2Levels('firehunt')), full);
});

test('解鎖門檻：未達標時不可投資，訊息指出需要的進度', () => {
  const c = loadContext();
  c.G.player.gold = 1e12;
  c.G.player.level = 10;
  c.G.player.reincarnations = 0;

  /* 門檻讀各階 unlock：第 1 階就有等級門檻的群組直接被擋；突刺第 k 階起才卡等級。 */
  const lockedGid = Object.keys(c.SKILLS2).find(gid => !c.skills2IsPassive(gid) && c.SKILLS2[gid].tiers[0].unlock.reinc === 0 && c.SKILLS2[gid].tiers[0].unlock.lv > 10);
  assert.match(c.skills2Learn(lockedGid, 0), new RegExp(c.SKILLS2[lockedGid].tiers[0].unlock.lv + ' 級'));
  const k = c.SKILLS2.thrust.tiers.findIndex(t => t.unlock.lv > 10);
  // 門檻前各階：前一階補到 Lv.1 之後即可投資
  for (let i = 0; i < k; i++) assert.equal(c.skills2Learn('thrust', i), null, '突刺第 ' + (i + 1) + ' 階');
  // 第 k 階：仍卡在等級門檻
  const need = c.SKILLS2.thrust.tiers[k].unlock.lv;
  assert.match(c.skills2Learn('thrust', k), new RegExp(need + ' 級'));
  c.G.player.level = need;
  assert.equal(c.skills2Learn('thrust', k), null);
});

/* ---- 3) 升級／降級指令 ---- */

test('skills2Learn：金幣不足拒絕、循序解鎖、扣款與寫入；skills2Downgrade：零級與依賴檢查', () => {
  const c = loadContext();
  c.G.player.skills2.levels.thrust = [1, 0, 0, 0, 0, 0, 0];
  c.G.player.gold = 0;
  assert.match(c.skills2Learn('thrust', 0), /金幣不足/);
  assert.match(c.skills2Learn('thrust', 2), /前一階/); // 第 3 階要先有第 2 階 Lv.1
  assert.match(c.skills2Learn('nope', 0), /未知/);
  assert.match(c.skills2Learn('thrust', 9), /未知階數/);

  const cost = c.skills2UpgradeCost('thrust', 0, 1); // 第 1 階目前 Lv.1 → 升 Lv.2 的費用
  c.G.player.gold = cost;
  assert.equal(c.skills2Learn('thrust', 0), null);
  assert.equal(c.G.player.gold, 0, '升級後金幣應扣光');
  assert.deepEqual(plain(c.G.player.skills2.levels.thrust), [2, 0, 0, 0, 0, 0, 0]);

  // 循序解鎖：投第 2 階後才能投第 3 階
  c.G.player.gold = 1e12;
  assert.equal(c.skills2Learn('thrust', 1), null);
  assert.equal(c.skills2Learn('thrust', 2), null);
  assert.deepEqual(plain(c.skills2Levels('thrust')).slice(0, 3), [2, 1, 1]);

  // 降級：後續階已投資時不可把前一階降到 0
  assert.match(c.skills2Downgrade('thrust', 1), /後續階數已投資/);
  assert.equal(c.skills2Downgrade('thrust', 2), null);
  assert.equal(c.skills2Downgrade('thrust', 1), null);
  assert.match(c.skills2Downgrade('thrust', 1), /尚未投資/);
  // 第 1 階也可退回零級。
  assert.equal(c.skills2Downgrade('thrust', 0), null); // 2 → 1
  assert.equal(c.skills2Downgrade('thrust', 0), null); // 1 → 0
  assert.match(c.skills2Downgrade('thrust', 0), /尚未投資/);
});

test('升級費用＝基數 × 倍率^目前等級（取整）', () => {
  const c = loadContext();
  const t = c.SKILLS2.thrust.tiers[0];
  assert.equal(c.skills2UpgradeCost('thrust', 0, 0), Math.floor(t.goldBase));
  assert.equal(c.skills2UpgradeCost('thrust', 0, 3), Math.floor(t.goldBase * Math.pow(t.goldGrow, 3)));
});

/* ---- 4) 戰場幾何 ---- */

test('bfMeterPx：以「近戰攻擊距離＝5 米」換算（預設 1 米＝10 單位）', () => {
  const c = loadContext();
  assert.equal(c.bfMeterPx(5), c.bfMeleeRange());
  assert.equal(c.bfMeterPx(1), c.bfMeleeRange() / 5);
});

test('bfLineTargets：只命中線段沿線的敵人，依距離排序', () => {
  const c = loadContext();
  const a = enemy(100, 30, 0);    // 正前方近
  const b = enemy(100, 60, 0);    // 正前方遠
  const off = enemy(100, 30, 90); // 側方（線外）
  const far = enemy(100, 200, 0); // 線段長度外
  const hit = c.bfLineTargets(0, 70, [b, off, a, far]);
  assert.equal(hit.length, 2);
  assert.ok(hit[0] === a && hit[1] === b, '應依線上距離排序命中 a、b');
});

test('bfConeTargets：全張角與半徑過濾；bfNearestOthers：距離排序與 maxGap', () => {
  const c = loadContext();
  const front = enemy(100, 50, 0);     // 0 度：涵蓋
  const inside = enemy(100, 50, 25);   // 約 26.6 度：±30 度內，涵蓋
  const outside = enemy(100, 30, 40);  // 約 53 度：排除
  const side90 = enemy(100, 0, 50);    // 90 度：排除
  const cone = c.bfConeTargets(0, 60, 0, [side90, inside, outside, front]);
  assert.ok(cone.indexOf(front) >= 0 && cone.indexOf(inside) >= 0,
    '60 度全張角應涵蓋 ±30 度內的敵人');
  assert.ok(cone.indexOf(outside) < 0 && cone.indexOf(side90) < 0,
    '±30 度外的敵人應排除');
  const near = enemy(100, 60, 0);
  const mid = enemy(100, 120, 0);
  const farAway = enemy(100, 500, 0);
  const from = enemy(100, 40, 0);
  const others = c.bfNearestOthers(from, [farAway, mid, near, from], 2);
  assert.equal(others.length, 2);
  assert.ok(others[0] === near && others[1] === mid, '應依邊緣距離排序');
  const gapped = c.bfNearestOthers(from, [farAway, near, from], 5, 100);
  assert.equal(gapped.length, 1, 'maxGap 應擋掉遠敵');
  assert.ok(gapped[0] === near);
});

/* ---- 5) 施放機制 ---- */

test('突刺：Lv.1 對前方 12×3 米範圍造成 2 次命中；自身冷卻寫入；法力扣除', () => {
  const c = loadContext();
  const calls = stubHits(c);
  c.chance = () => false; // 關掉所有機率觸發
  const p = playerEnt();
  const m = enemy(1000, 40, 0);
  const out = c.castSkill2(p, [m], 'thrust', 'mv-float');
  assert.equal(calls.length, 2);
  assert.equal(out.dmg, 200);
  assert.equal(p.mp, 1e9 - c.SKILLS2.thrust.cost);
  assert.ok(p.skillCds['sg:thrust'] > 0, '應寫入群組冷卻');
  assert.equal(p.skillGcd, undefined, '技能 2 不應建立共用 GCD');
  assert.ok(p.skillCds['sg:thrust'] >= c.SKILL_MIN_CAST_INTERVAL, '自身冷卻不得低於技能施放最短間隔');
});

test('突刺·連刺：機率觸發時再追加 2 次突刺', () => {
  const c = loadContext();
  const calls = stubHits(c);
  c.chance = () => true; // 所有機率觸發（含小數次數的補位）
  c.G.player.skills2.levels.thrust = [1, 1, 0, 0, 0, 0, 0];
  const p = playerEnt();
  const m = enemy(1e9, 40, 0);
  c.castSkill2(p, [m], 'thrust', 'mv-float');
  // 第 1 階 2 次 + 第 2 階追加 2 次＝4 次
  assert.equal(calls.length, 4);
});

test('突刺波次 VFX 與飛行物共用起飛時間、方向及三階／五階畫面', () => {
  const c = loadContext(); stubHits(c); c.chance = () => true;
  c.G.player.skills2.levels.thrust = [1, 1, 1, 1, 1, 1, 1];
  const events = []; c.playCombatVfx = s => events.push(s);
  c.enemyEventFloatTarget = () => 'mv-float-1';
  const p = playerEnt(); p.mp = 10000;
  c.castSkill2(p, [enemy(1e9, 0, 40)], 'thrust', 'mv-float');
  const waves = events.filter(e => e.variant === 'thrust-octagonal');
  assert.equal(waves.length, 6);
  assert.ok(waves.every(e => e.count === 1 && e.directionCount === 4 && e.laneOffsets.length === 3));
  assert.ok(waves.every(e => e.vfx.attack === 'slash-thrust-scatter'));
  assert.ok(waves.every(e => Math.abs(e.bodyLength / (e.lineWidth / 3) - 4) < 1e-8));
  assert.ok(waves.every(e => Math.abs(e.travelMs[0] / 1000 - e.lineLength / (c.SG_FLYING_PROJECTILE_SPEED * 2)) < 1e-8));
  assert.ok(waves.every(e => e.angle === 0));
  const projectiles = c.SKILL2_RT.projectiles.filter(p => p.gid === 'thrust');
  assert.equal(projectiles.length, 72);
  for (let i = 0; i < 6; i++) {
    const delay = (waves[i].delayMs || 0) / 1000;
    assert.equal(waves[i].delayMs || 0, i * 200);
    assert.ok(projectiles.slice(i * 12, (i + 1) * 12).every(p => p.speed === c.SG_FLYING_PROJECTILE_SPEED * 2));
    assert.ok(projectiles.slice(i * 12, (i + 1) * 12).every(p => Math.abs(p.beginAt - c.GT - delay) < 1e-8));
  }
});

test('突刺·超連刺與貫穿突刺：平行路徑上的目標都吃到飛行物命中', () => {
  const c = loadContext();
  const calls = stubHits(c);
  c.chance = () => false;
  c.G.player.skills2.levels.thrust = [1, 1, 1, 1, 1, 1, 0]; // 開到 6 階（原 12 米範圍再加 5 米）
  const p = playerEnt();
  const a = enemy(1e9, 30, 0);
  const b = enemy(1e9, 60, 0);
  const off = enemy(1e9, 0, 300);
  c.castSkill2(p, [a, b, off], 'thrust', 'mv-float');
  assert.equal(calls.length, 0, '飛行物尚未推進時不應立即命中');
  c.GT = 0.5;
  c.tickSkill2(0.5, { pEnt: p, getEnemies: () => [a, b, off], floatSel: 'mv-float', onDeaths() {} });
  assert.ok(calls.indexOf(a) >= 0 && calls.indexOf(b) >= 0, '直線上兩敵都要命中');
  assert.equal(calls.indexOf(off), -1, '線外敵人不得命中');
  c.GT = 1.0;
  c.tickSkill2(0.5, { pEnt: p, getEnemies: () => [a, b, off], floatSel: 'mv-float', onDeaths() {} });
  assert.equal(calls.length, 24, '每道平行路徑的目標應在 0.5 秒後各追加命中一次');
  c.GT = 1.6;
  c.tickSkill2(0.6, { pEnt: p, getEnemies: () => [a, b, off], floatSel: 'mv-float', onDeaths() {} });
  assert.equal(calls.length, 24, '飛行物追加命中後應消失');
});

test('延遲飛行物技能：等所有飛行物結算後才顯示含總傷害的技能字', () => {
  const c = loadContext();
  const calls = stubHits(c);
  const floats = [];
  c.floatText = (...args) => floats.push(args);
  c.chance = () => false;
  c.G.player.skills2.levels.thrust = [1, 1, 1, 1, 1, 1, 0];
  const p = playerEnt();
  const a = enemy(1e9, 30, 0);
  const out = c.castSkill2(p, [a], 'thrust', 'pv-float');
  assert.equal(out.dmg, 0, '飛行物尚未命中時不能提前取總傷害');
  const skillFloats = () => floats.filter((args) => String(args[2] || '').includes('skill-cast-total'));
  assert.equal(skillFloats().length, 0, '尚未命中時不得只顯示技能名稱');
  c.GT = 0.5;
  c.tickSkill2(0.5, { pEnt: p, getEnemies: () => [a], floatSel: 'pv-float', onDeaths() {} });
  c.GT = 1.0;
  c.tickSkill2(0.5, { pEnt: p, getEnemies: () => [a], floatSel: 'pv-float', onDeaths() {} });
  c.GT = 1.6;
  c.tickSkill2(0.6, { pEnt: p, getEnemies: () => [a], floatSel: 'pv-float', onDeaths() {} });
  assert.equal(skillFloats().length, 1, '所有飛行物完成後應只顯示一次技能總字');
  assert.match(skillFloats()[0][1], /\d/);
  assert.equal(skillFloats()[0][3], out.dmg);
  assert.ok(calls.length > 0);
});

test('四方突刺：四個方向連續 4 次（2＋2），斜向線外敵人不被突刺命中', () => {
  const c = loadContext();
  const calls = stubHits(c);
  c.chance = () => false;
  c.G.player.skills2.levels.thrust = [1, 1, 1, 1, 1, 1, 1];
  const p = playerEnt(); p.mp = 10000;
  const targets = [];
  for (let i = 0; i < 8; i++) {
    const a = i * Math.PI / 4;
    targets.push(enemy(1e9, Math.cos(a) * 120, Math.sin(a) * 120, '方向' + i));
  }
  const off = enemy(1e9, 0, 250);
  c.castSkill2(p, [enemy(1e9, 40, 0)].concat(targets, off), 'thrust', 'mv-float');
  c.GT = 1;
  c.tickSkill2(1, { pEnt: p, getEnemies: () => targets.concat(off), floatSel: 'mv-float', onDeaths() {} });
  targets.forEach((target, i) => assert.equal(calls.includes(target), i % 2 === 0));
  assert.ok(calls.length >= 16, '四方向各四波突刺');
  assert.equal(calls.includes(off), false, '扇形外敵人不得命中');
  c.GT = 1.5;
  const beforeRepeat = calls.length;
  c.tickSkill2(0.5, { pEnt: p, getEnemies: () => targets.concat(off), floatSel: 'mv-float', onDeaths() {} });
  assert.ok(calls.length > beforeRepeat, '每個飛行物應在 0.5 秒後追加命中一次');
});

test('迴身四方斬：額外刀波與連斬累加，傷害採乘法計算', () => {
  const c = loadContext();
  const cfgs = [];
  const hits = new Map();
  c.chance = () => false;
  c.resolveHit = function (attacker, defender, attackCfg) {
    cfgs.push(attackCfg);
    hits.set(defender, (hits.get(defender) || 0) + 1);
    defender.hp = Math.max(0, defender.hp - 1);
    return { dmg: 1, crit: false, miss: false, blocked: false, killed: false };
  };
  c.G.player.skills2.levels.cleave = [1, 1, 1, 1, 1, 1, 1];
  const p = playerEnt();
  const front = enemy(1e9, 40, 0);
  const back = enemy(1e9, -40, 0);
  const right = enemy(1e9, 0, 40);
  const left = enemy(1e9, 0, -40);
  c.castSkill2(p, [front, back, right, left], 'cleave', 'mv-float');

  /* 第七階次數／傷害讀表（使用者會調整；曾為 3 次、50%）。 */
  const T7 = JSON.parse(table.row('cleave', 7)['效果參數(JSON)']);
  assert.equal(c.SKILLS2.cleave.tiers[6].fx.times, T7.times);
  assert.equal(c.SKILLS2.cleave.tiers[6].fx.pct, T7.pct);
  assert.equal(c.SKILLS2.cleave.tiers[6].name, '迴身四方斬');
  const WAVES = 1 + Math.floor(table.fx('cleave', 4, 'times', 1)) + T7.times;
  const ATK = 1000 * (table.fx('cleave', 1, 'pct', 1) + table.fx('cleave', 3, 'pct', 1)) / 100 * (1 + table.fx('cleave', 7, 'pct', 1) / 100);
  assert.equal(cfgs.length, 0, '震碎斬飛行物應在施放時先不命中');
  /* 逐格推進：單次跨 1.5 秒時已到期的後續刀波來不及掃過目標，實機每格約 0.05 秒。 */
  for (let step = 1; step <= 40; step++) { c.GT = step * 0.05; c.tickSkill2(0.05, { pEnt: p, getEnemies: () => [front, back, right, left], floatSel: 'mv-float', onDeaths() {} }); }
  assert.equal(cfgs.length, 4 * WAVES, '每道刀波各命中四名敵人');
  for (const target of [front, back, right, left]) {
    assert.equal(hits.get(target), WAVES, '每個目標每道刀波命中一次');
  }
  assert.ok(cfgs.every((cfg) => Math.abs(cfg.atk - ATK) < 1e-6),
    '（第一階＋第三階強化）再乘（1＋第七階%），實際 ' + cfgs[0].atk + '，預期 ' + ATK);

  c.GT = 2.0;
  c.tickSkill2(0.5, { pEnt: p, getEnemies: () => [front, back, right, left], floatSel: 'mv-float', onDeaths() {} });
  assert.equal(cfgs.length, 4 * WAVES, '刀波結束後不可再次補打');

  const csv = fs.readFileSync(path.join(root, 'config/CSV/Skills2.csv'), 'utf8');
  // 階數與階段名稱之間還有「解鎖轉生/等級」欄，用 regex 跳過它
  const row = csv.split(/\r?\n/).find((line) => /^cleave,迴旋斬,迴身四方斬,/.test(line));
  assert.ok(row && row.includes('""times"":' + T7.times), 'Skills2 CSV 應同步迴身四方斬次數');
});

test('飛刀·神速飛刀：爆擊使群組冷卻縮短', () => {
  const c = loadContext();
  stubHits(c, { crit: true });
  c.chance = () => false;
  c.G.player.skills2.levels.knife = [1, 1, 1, 1, 1, 1, 1];
  const p = playerEnt();
  const a = enemy(1e9, 40, 0);
  const b = enemy(1e9, 80, 0);
  c.castSkill2(p, [a, b], 'knife', 'mv-float');
  /* 飛刀改為排入飛行、抵達才結算（6c86105f 起），先推進時間讓飛刀命中。 */
  for (let i = 1; i <= 40; i++) { c.GT = i * 0.05; c.tickSkill2(0.05, { pEnt: p, getEnemies: () => [a, b], floatSel: 'mv-float', onDeaths() {} }); }
  const base = c.skills2Cooldown('knife', c.skills2Levels('knife'), p);
  assert.ok(p.skillCds['sg:knife'] < base, '每次爆擊應縮短冷卻（實際 ' + p.skillCds['sg:knife'] + ' < 基礎 ' + base + '）');
});

test('飛刀彈射：允許回跳到其他目標，但禁止自我彈射', () => {
  const c = loadContext();
  stubHits(c);
  c.chance = () => false;
  c.bfTravelSeconds = () => 0.1;
  const p = playerEnt();
  const a = enemy(1e9, 40, 0, 'A');
  const b = enemy(1e9, 45, 0, 'B');
  const vfx = [];
  c.enemyEventFloatTarget = (ent) => ent.name;
  c.playCombatVfx = (spec) => vfx.push(spec);
  c.bfRandomOthers = (from) => from === a ? [b] : [a];
  c.bfRandomOther = (from) => from === a ? b : a;
  c.G.player.skills2.levels.knife = [1, 1, 1, 1, 0, 1, 0];

  c.castSkill2(p, [a, b], 'knife', 'mv-float');
  for (let i = 1; i <= 40; i++) { c.GT = i * 0.05; c.tickSkill2(0.05, { pEnt: p, getEnemies: () => [a, b], floatSel: 'mv-float', onDeaths() {} }); }   /* 飛刀抵達才彈射 */
  const chain = vfx.filter((spec) => spec.variant === 'knife-bounce');
  assert.ok(chain.some((spec) => spec.targets[0] === 'A' && spec.targets[1] === 'B'),
    '應允許 A 彈向 B');
  assert.ok(chain.some((spec) => spec.targets[0] === 'B' && spec.targets[1] === 'A'),
    '應允許 B 彈回 A');
  assert.ok(chain.every((spec) => spec.targets[0] !== spec.targets[1]),
    '彈射路徑不得出現 A→A 或其他自我彈射');

  // 即使近鄰替身錯誤地回傳目前目標，防線也不得建立自我彈射事件。
  vfx.length = 0;
  const solo = enemy(1e9, 40, 0, 'Solo');
  c.bfRandomOthers = () => [solo];
  c.bfRandomOther = () => solo;
  c.castSkill2(p, [solo], 'knife', 'mv-float');
  assert.equal(vfx.filter((spec) => spec.variant === 'knife-bounce').length, 0,
    '單一目標不得建立 Solo→Solo');
});

test('血刃斬：塗抹血刃流血；血毒刃同時中毒；作用間隔受強化流血縮短', () => {
  const c = loadContext();
  stubHits(c);
  c.chance = () => false;
  // 階層循序解鎖：血毒刃（第 4 階）需要 1~3 階皆至少 Lv.1
  c.G.player.skills2.levels.bloodblade = [1, 1, 1, 1, 0, 0, 0];
  const p = playerEnt();
  const m = enemy(1e9, 40, 0);
  c.castSkill2(p, [m], 'bloodblade', 'mv-float');
  const bleed = m.dots.find((d) => d.sid === 'sgBleed');
  const poison = m.dots.find((d) => d.sid === 'sgPoison');
  assert.ok(bleed, '應塗抹血刃流血');
  assert.ok(poison, '血毒刃應同時中毒');
  const t = c.SKILLS2.bloodblade.tiers;
  const expectGap = t[0].fx.dotGap * (1 - c.sgVal(t[1].fx, 'gapPct', 1) / 100);
  assert.ok(Math.abs(bleed.interval - expectGap) < 1e-9, '流血間隔應被強化流血縮短');
  // 每跳量固定、間隔縮短 → dps 提高：dps = 每跳 ÷ 間隔
  const baseVal = 1000 * c.sgVal(t[0].fx, 'pct', 1) / 100;
  const expectTick = baseVal * c.sgVal(t[0].fx, 'dotPct', 1) / 100;
  assert.ok(Math.abs(bleed.dps * bleed.interval - expectTick) < 1e-6, '每跳傷害＝技能傷害 × dotPct%');
});

test('毒霧感染：傳染數量由 count 參數控制', () => {
  const c = loadContext();
  stubHits(c);
  c.chance = () => false;
  c.G.player.skills2.levels.bloodblade = [1, 1, 1, 1, 1, 0, 0];
  const p = playerEnt();
  const source = enemy(1e9, 40, 0);
  const near1 = enemy(1e9, 50, 0);
  const near2 = enemy(1e9, 60, 0);
  const near3 = enemy(1e9, 70, 0);
  c.castSkill2(p, [source], 'bloodblade', 'mv-float');
  // 釘住表定值（表是唯一權威——Skills2.xlsx 調整後此處需同步）
  assert.equal(c.SKILLS2.bloodblade.tiers[4].fx.count, table.fx('bloodblade', 5, 'count'), '毒霧感染應有 count 參數（與表同值）');

  const spreadEvents = [];
  c.sgEmitVfx = (gid, targets, floatSel, spec) => {
    if (spec && spec.variant === 'blood-flight') spreadEvents.push({ to: targets[0], spec });
  };
  c.SKILLS2.bloodblade.tiers[4].fx.count = 2;
  c.chance = (pct) => pct > 0;
  c.tickSkill2(0.5, {
    pEnt: p,
    getEnemies: () => [source, near1, near2, near3],
    floatSel: 'mv-float',
    onDeaths() {}
  });
  assert.equal(spreadEvents.length, 2);
  assert.ok(spreadEvents.every(e=>e.spec.area.sourceX===40 && e.spec.travelMs[0]>0));
  assert.equal([near1,near2,near3].filter(e=>e.dots.some(d=>d.sid==='sgPoison')).length,0,'飛行途中不可感染');
  c.GT=Math.max(...c.SKILL2_RT.projectiles.filter(p=>p.bloodFlight).map(p=>p.endAt))+.001;
  c.sgTickFlyingProjectiles(.1,{getEnemies:()=>[source,near1,near2,near3]});
  const infected = [near1, near2, near3].filter((e) => e.dots.some((d) => d.sid === 'sgPoison'));
  assert.equal(infected.length, 2, '毒霧感染應傳染給 2 個附近敵人');
});

test('零日感染：作用時機率立即結算剩餘持續傷害並清除狀態', () => {
  const c = loadContext();
  stubHits(c);
  c.chance = () => false;
  // 零日感染在第 7 階：1~6 階皆需至少 Lv.1
  c.G.player.skills2.levels.bloodblade = [1, 1, 1, 1, 1, 1, 1];
  const p = playerEnt();
  const m = enemy(1e9, 40, 0);
  c.castSkill2(p, [m], 'bloodblade', 'mv-float');
  assert.ok(m.dots.some((d) => d.sid === 'sgBleed'));
  const hpAfterCast = m.hp;
  c.chance = () => true; // 下一次作用必定觸發零日感染
  c.tickSkill2(1.0, { pEnt: p, getEnemies: () => [m], floatSel: 'mv-float', onDeaths() {} });
  assert.ok(!m.dots.some((d) => d.sid === 'sgBleed'), '零日感染應清除流血');
  assert.ok(m.hp < hpAfterCast, '剩餘持續傷害應立即生效');
});

test('零日感染：流血與中毒傷害提高，結束後傳染兩種狀態給 80 米內隨機 1 敵人', () => {
  const c = loadContext();
  stubHits(c);
  c.chance = () => false;
  c.G.player.skills2.levels.bloodblade = [1, 1, 1, 1, 1, 1, 1];
  const p = playerEnt();
  const source = enemy(1e9, 40, 0);
  const near = enemy(1e9, 120, 0);
  const far = enemy(1e9, 6000, 0);
  c.GT = 0;
  c.castSkill2(p, [source], 'bloodblade', 'mv-float');
  const bleed = source.dots.find((d) => d.sid === 'sgBleed');
  const poison = source.dots.find((d) => d.sid === 'sgPoison');
  /* 對照組：未學第七階時的每跳傷害；第七階倍率讀表（曾為 +44%）。 */
  const ctl = loadContext(); stubHits(ctl); ctl.chance = () => false;
  ctl.G.player.skills2.levels.bloodblade = [1, 1, 1, 1, 1, 1, 0];
  const ctlSrc = enemy(1e9, 40, 0); ctl.GT = 0; ctl.castSkill2(playerEnt(), [ctlSrc], 'bloodblade', 'mv-float');
  const tick = (dots, sid) => { const d = dots.find((x) => x.sid === sid); return d.dps * d.interval; };
  const mul = 1 + table.fx('bloodblade', 7, 'pct', 1) / 100;
  assert.ok(Math.abs(tick(source.dots, 'sgBleed') - tick(ctlSrc.dots, 'sgBleed') * mul) < 1e-6, '零日感染應使流血每跳傷害提高 pct%');
  assert.ok(Math.abs(tick(source.dots, 'sgPoison') - tick(ctlSrc.dots, 'sgPoison') * mul) < 1e-6, '零日感染應使中毒每跳傷害提高 pct%');
  assert.ok(bleed && poison);

  c.chance = (pct) => pct === c.sgVal(c.SKILLS2.bloodblade.tiers[6].fx, 'chance', 1);
  c.tickSkill2(1.0, { pEnt: p, getEnemies: () => [source, near, far], floatSel: 'mv-float', onDeaths() {} });
  assert.ok(near.dots.some((d) => d.sid === 'sgBleed'), '作用結束後應傳染流血');
  assert.ok(near.dots.some((d) => d.sid === 'sgPoison'), '作用結束後應傳染中毒');
  assert.equal(far.dots.length, 0, '超出 80 米的敵人不得成為傳染目標');
});

test('死亡屍爆：流血敵人死亡時對附近敵人造成傷害並傳染中毒', () => {
  const c = loadContext();
  const calls = stubHits(c);
  c.chance = () => false;
  // 死亡屍爆在第 6 階：1~5 階皆需至少 Lv.1
  c.G.player.skills2.levels.bloodblade = [1, 1, 1, 1, 1, 1, 0];
  c.FIELD.player = playerEnt();
  const dead = enemy(0, 40, 0);
  dead.dots = [{ sid: 'sgBleed', dps: 10, until: 999, name: '血刃流血', interval: 1 }];
  c.GT = 0;
  const near1 = enemy(1e9, 60, 0);
  const near2 = enemy(1e9, 80, 0);
  c.skills2OnEnemyDeath(dead, [near1, near2]);
  const N = Math.min(2, table.fx('bloodblade', 6, 'count', 1));   /* 屍爆目標數讀表（曾為 2） */
  assert.equal(calls.length, N, '屍爆應命中附近 count 個敵人');
  assert.equal([near1, near2].filter((e) => e.dots.some((d) => d.sid === 'sgPoison')).length, N, '屍爆應傳染中毒給被炸到的敵人');
});

test('死亡屍爆：「附近」範圍由第 6 階「搜敵範圍」欄控制，留白＝不限範圍', () => {
  function run(rangeM) {
    const c = loadContext();
    const calls = stubHits(c);
    c.chance = () => false;
    c.G.player.skills2.levels.bloodblade = [1, 1, 1, 1, 1, 1, 0];
    c.FIELD.player = playerEnt();
    const fx = c.SKILLS2.bloodblade.tiers[5].fx;
    fx.count = 3;
    if (rangeM === null) delete fx.m; else fx.m = rangeM;
    const dead = enemy(0, 40, 0);
    dead.dots = [{ sid: 'sgBleed', dps: 10, until: 999, name: '血刃流血', interval: 1 }];
    c.GT = 0;
    const inside = enemy(1e9, 40 + c.bfMeterPx(30), 0);
    const outside = enemy(1e9, 40 + c.bfMeterPx(60), 0);
    c.skills2OnEnemyDeath(dead, [inside, outside]);
    return { calls, inside, outside, c };
  }
  assert.equal(run(40).c.SKILLS2.bloodblade.tiers[5].fx.m, 40);
  const ranged = run(40);
  assert.equal(ranged.calls.length, 1, '40 米：30 米內的打到，60 米外的不打');
  assert.ok(ranged.inside.dots.some((d) => d.sid === 'sgPoison'));
  assert.ok(!ranged.outside.dots.some((d) => d.sid === 'sgPoison'));
  assert.equal(run(null).calls.length, 2, '留白＝整個戰場');
});

test('血刃斬傳染範圍：毒霧感染與死亡屍爆表定 40 米，零日感染不再有 80 米的寫死備用值', () => {
  const c = loadContext();
  const t = c.SKILLS2.bloodblade.tiers;
  assert.equal(c.sgBloodSpreadRangePx(t[4].fx), c.bfMeterPx(40), '毒霧感染');
  assert.equal(c.sgBloodSpreadRangePx(t[5].fx), c.bfMeterPx(40), '死亡屍爆');
  assert.equal(c.sgBloodSpreadRangePx({}), 0, '留白＝不限範圍');
  const far = enemy(1e9, 40 + c.bfMeterPx(100), 0);
  const source = enemy(1e9, 40, 0);
  const noM = Object.assign({}, t[6].fx); delete noM.m;
  assert.equal(c.sgRandomBloodbladeTarget(source, [source, far], noM, 1), far, '留白不再退成 80 米');
  assert.equal(c.sgRandomBloodbladeTarget(source, [source, far], t[6].fx, 1), null, '20 米外不傳染');
});

/* ---- 6) 雙刀亂舞三項效果 ---- */

test('雙刀亂舞設定：狂暴之舞、鐵血之舞、嗜血狂化數值與說明同步', () => {
  const c = loadContext();
  const tiers = c.SKILLS2.dualdance.tiers;
  /* 數值讀 Skills2 效果參數（使用者會調整）；表內每個鍵都要原樣進到 fx，幾何欄另外併入。 */
  for (const i of [3, 4, 5]) {
    const fx = JSON.parse(table.row('dualdance', i + 1)['效果參數(JSON)']);
    for (const [k, v] of Object.entries(fx)) assert.equal(tiers[i].fx[k], v, 'dualdance 第 ' + (i + 1) + ' 階 ' + k);
  }
  for (const k of ['cr', 'add', 'sec']) assert.ok(tiers[3].fx[k] > 0, '狂暴之舞 ' + k);
  for (const k of ['pct', 'enemyPct', 'sec', 'gap', 'm']) assert.ok(tiers[4].fx[k] > 0, '鐵血之舞 ' + k);
  for (const k of ['pct', 'sec']) assert.ok(tiers[5].fx[k] > 0, '嗜血狂化 ' + k);
  assert.match(tiers[3].desc, /暴擊率.*連擊數/);
  assert.doesNotMatch(tiers[3].desc, /暴擊傷害/);
  assert.match(tiers[4].desc, /物理傷害.*\{enemyPct\}%/);
  assert.doesNotMatch(tiers[4].desc, /最大生命值/);
  assert.match(tiers[5].desc, /技能傷害提升/);
});

test('狂暴之舞：暴擊率與連擊數持續 6 秒，不再提供暴擊傷害', () => {
  const c = loadContext();
  stubHits(c);
  c.chance = () => false;
  c.G.player.skills2.levels.dualdance = [1, 1, 1, 1, 1, 1, 0];
  const p = playerEnt();
  const m = enemy(1e9, 40, 0);
  c.GT = 0;
  c.castSkill2(p, [m], 'dualdance', 'mv-float');
  assert.equal(p.buffs.sgCritUp.val, 110);
  assert.equal(p.buffs.sgCritUp.until, 6);
  assert.equal(p.buffs.sgCritDmgUp, undefined);
  assert.ok(Math.abs(c.skill2FrenzyComboBonus() - 1.1) < 1e-9);
  c.COMBO_HITS_COEF.trigger = 100;   // 觸發率固定 100%，只驗證狂暴之舞的連擊數加成
  c.chance = (pct) => pct >= 100;     // 觸發判定走 chance()；小數部分（10%）不補
  assert.equal(c.rollComboHits({ comboHits: 0 }), 1, '連擊數 +1 應產生 1 次追加攻擊');

  c.GT = 6;
  assert.equal(c.skill2FrenzyComboBonus(), 0);
  assert.equal(c.rollComboHits({ comboHits: 0 }), 0, '狂暴到期後不應再追加連擊');
});

test('鐵血之舞：自身物理流血與 5 米內敵方承受比例，節拍維持 0.35 秒', () => {
  const c = loadContext();
  stubHits(c);
  c.chance = () => false;
  c.G.player.skills2.levels.dualdance = [1, 1, 1, 1, 1, 1, 0];
  const p = playerEnt();
  p.mp = 10000;
  const near = enemy(2000, 40, 0);
  const far = enemy(2000, 200, 0);
  c.GT = 0;
  c.castSkill2(p, [near, far], 'dualdance', 'mv-float');
  const ownBleed = p.dots.find((d) => d.sid === 'sgIronBleed');
  const nearBleed = near.dots.find((d) => d.sid === 'sgIronBleed');
  assert.ok(ownBleed && nearBleed, '自身與範圍內敵人都應流血');
  assert.equal(ownBleed.interval, 0.35);
  /* 物攻 1000：自身每跳＝pct%、敵人每跳＝自身 × enemyPct%（Lv.1，讀表；曾為 110%／55%）。 */
  const own = 1000 * table.fx('dualdance', 5, 'pct', 1) / 100;
  assert.ok(Math.abs(ownBleed.dps * ownBleed.interval - own) < 1e-9, '自身每跳應為物理攻擊的 pct%');
  assert.ok(Math.abs(nearBleed.dps * nearBleed.interval - own * table.fx('dualdance', 5, 'enemyPct', 1) / 100) < 1e-9, '敵人每跳為自身基準的 enemyPct%');
  assert.equal(far.dots.length, 0, '範圍外敵人不應流血');
});

test('嗜血狂化：6 秒內依生命／護盾損失提高技能傷害，無護盾不預設為損失 100%', () => {
  const c = loadContext();
  c.chance = (pct) => pct >= 100;
  c.rnd = () => 1;
  c.G.player.skills2.levels.dualdance = [1, 1, 1, 1, 1, 1, 0];
  const p = playerEnt();
  const m = enemy(1e9, 40, 0);
  c.GT = 0;
  c.castSkill2(p, [m], 'dualdance', 'mv-float');
  assert.equal(c.skill2FrenzySkillDamageMultiplier(p), 1, '滿血且無護盾時不應自動增加傷害');

  p.hp = 900;
  const baseCfg = { atk: 1000, dmgType: 'phys', level: 10, critRate: 0, critDmg: 150, hit: 100, isPlayer: true };
  const skillCfg = Object.assign({}, baseCfg, { isSkill: true });
  const base = c.resolveHit(p, enemy(1e9, 40, 0), baseCfg, c.monsterDefCfg(m)).dmg;
  const boosted = c.resolveHit(p, enemy(1e9, 40, 0), skillCfg, c.monsterDefCfg(m)).dmg;
  assert.equal(boosted, Math.round(base * 1.0275), '生命值減少 10% 應使技能傷害提高 2.75%');

  p.shieldMax = 400;
  p.shield = 200;
  const derivedTarget = enemy(1000, 40, 0);
  const derivedOut = { dmg: 0, killed: false };
  assert.equal(c.sgDerivedHit(derivedTarget, 100, 'dualdance', 'mv-float', derivedOut, 'test', 0), 117,
    '生命與護盾損失應套用於雙刀亂舞的衍生技能傷害');
  assert.equal(c.skill2FrenzySkillDamageMultiplier(p), 1.165, '生命損失 10% 加護盾損失 50% 應提高 16.5%');
  c.GT = 6;
  assert.equal(c.skill2FrenzySkillDamageMultiplier(p), 1, '嗜血狂化到期後不應再提高技能傷害');
});

/* ---- 7) 暴風之舞 ---- */

test('暴風之舞：施放進入化身；期間自動施放（每揮扣施法法力）、普攻旗標鎖定；到期清除', () => {
  const c = loadContext();
  const calls = stubHits(c);
  c.chance = () => false;
  // 暴風之舞在第 7 階：1~6 階皆需至少 Lv.1
  c.G.player.skills2.levels.dualdance = [1, 1, 1, 1, 1, 1, 1];
  const p = playerEnt();
  const m = enemy(1e9, 40, 0);
  c.GT = 0;
  c.castSkill2(p, [m], 'dualdance', 'mv-float');
  assert.ok(c.skill2StormActive(), '施放後應進入暴風化身');
  const beforeMp = p.mp;
  const beforeCalls = calls.length;
  c.GT = 1.0; // 前進 1 秒 → 應觸發多次自動施放（每 0.35 秒一次）
  c.tickSkill2(0.1, { pEnt: p, getEnemies: () => [m], floatSel: 'mv-float', onDeaths() {} });
  assert.ok(calls.length > beforeCalls, '化身期間應自動施放');
  /* 14ff556b 起「每 N 秒自動施放」改為每揮扣一次施法法力。 */
  const swingCost = c.sgAutoCastManaCost('dualdance'), spent = beforeMp - p.mp;
  assert.ok(swingCost > 0 && spent > 0 && Math.abs(spent / swingCost - Math.round(spent / swingCost)) < 1e-9, '自動施放每揮扣一次施法法力：' + spent + '／' + swingCost);
  c.GT = 100; // 化身到期
  c.tickSkill2(0.1, { pEnt: p, getEnemies: () => [m], floatSel: 'mv-float', onDeaths() {} });
  assert.ok(!c.skill2StormActive(), '到期應清除化身');
});

/* ---- 裝載與施放選擇 ---- */

test("pickAndCastSkill：裝載 'sg:' 鍵可施放；equipSkillToLoadout 驗證未知群組", () => {
  const c = loadContext();
  const calls = stubHits(c);
  c.chance = () => false;
  c.G.player.loadout = [];
  assert.equal(c.equipSkillToLoadout('sg:thrust'), null);
  assert.match(c.equipSkillToLoadout('sg:nope'), /未知/);
  assert.match(c.equipSkillToLoadout('sg:thrust'), /已在裝載欄/);
  const p = playerEnt();
  const m = enemy(1e9, 40, 0);
  const out = c.pickAndCastSkill(p, [m], 'mv-float');
  assert.ok(out && out.casting, '裝載後應在 CD 就緒時立即進入統一施放迴圈');
  assert.equal(out.castTime, c.SKILL_CAST_LOCK);
  c.tickSkillCast(p, c.SKILL_CAST_LOCK);
  assert.equal(calls.length, 2, '施放硬直結束後應套用兩段突刺傷害');
});

/* ---- 存檔常態化（save.js 讀檔防護與 sgEffectiveLevels 同規則） ---- */

test('save.js：skills2 常態化程式碼存在且與正規化規則一致（防手改存檔）', () => {
  const saveSrc = fs.readFileSync(path.join(root, 'js/save.js'), 'utf8');
  assert.match(saveSrc, /skills2/, 'save.js 應包含 skills2 常態化');
  assert.match(saveSrc, /SG_TIER_MAX_LV/, '夾限應以 SG_TIER_MAX_LV 為準');
});
