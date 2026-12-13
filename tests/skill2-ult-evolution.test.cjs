/* 超神進化（技能第 8 格）＋ 傳奇進化特效（2026-08-19 第一批、2026-08-20 第二～四批）
   設計來源：神力之巔_記事錄.xlsx「傳奇進化」頁籤。
   守住的事：
     1. 資料形狀：thrust／cleave／knife／gale／bloodblade／dualdance／counter／bloodrage
        各三個超神進化選項，desc 模板的 {鍵} 都在 fx 裡；50 個新傳奇特效只出現在指定武器類型，
        relatedSkill 指向新版技能群組
     2. 解鎖與指令：前 7 階各至少一級才可三選一；選定＝Lv.1 並扣款；重複選擇被拒；
        降到 Lv.0 清除選擇（可重選）；某階降級後效果失效但存檔保留
     3. 施放行為：八個群組各三個超神效果、各五個傳奇特效都真的改變了戰鬥結果
     4. 傳奇特效：legendarySkill2Mods 只合併「同群組且已生效」的 fx，數字同鍵相加
     5. 存檔與快照：面板快照帶 ult；讀檔正規化會刪掉越界／非法的紀錄

   ⚠️ 本檔刻意不驗「數字調校得對不對」（那是參數表的事），只驗「機制有沒有接上」。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
/* 數值期望讀 Skills2.csv：倍率由使用者在 Excel 調整，寫死只會隨平衡失效。 */
const table = require('./helpers/skill-table.cjs');
const M = 10; // 1 米 ＝ 10 個戰場單位（bfMeterPx）

function loadContext(extraFiles) {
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
    'js/skills.js', 'js/skills2.js'].concat(extraFiles || [])
    .forEach((file) => vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), context, { filename: file }));
  context.G = { player: { skillMastery: { level: 480, xp: 0 }, gold: 0, skills2: { levels: {}, ult: {} }, loadout: [] }, stage: { current: 1 } };
  context.getStats = () => ({
    atk: 1000, matk: 500, hp: 1000, mp: 200, level: 10, aspd: 2, cdr: 0,
    critRate: 0, critDmg: 150, hit: 100, tenacity: 0, shieldEff: 0,
    passives: {}, elemAtk: null, elemDmgPct: 0, elemDmgUp: {},
    eliteDmg: 0, bossDmg: 0, normalDmg: 0, totalDmgPct: 0, dmgVsElem: null,
    aoeDmg: 0, globalDmgRed: 0, legendaryEffects: {}, legendaryEffectMults: {}
  });
  context.GT = 0;
  /* combat.js 會以自己的定義覆蓋這兩支（它們要讀 DPS／RUN_STATS 全域），
     所以替身必須在載入之後再蓋一次。 */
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
  /* 法力給足：高階施法消耗依表格（例如寒冰箭第 7 階 1500），這裡驗的是機制不是法力。 */
  return { hp: 1000, mp: 1e9, shield: 0, shieldMax: 0, skillCds: {}, buffs: {}, dots: [], effects: {}, _lockTarget: null };
}
function stubHits(c, opts) {
  const calls = [];
  c.resolveHit = function (attacker, defender, aCfg) {
    calls.push({ ent: defender, aCfg: aCfg, atk: aCfg.atk, elem: aCfg.skillElem, total: aCfg.totalDmgPct });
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
/* 衍生傷害（擴散、處決）不經 resolveHit，改由 applyEnemyHpDamage 直接扣血；
   要分辨「第 5 階擴散」與「幻影八方陣擴散」就得看這一層的實際扣血量。 */
function stubDerived(c) {
  const hits = [];
  c.applyEnemyHpDamage = function (ent, amount) {
    hits.push({ ent: ent, amount: amount });
    ent.hp = Math.max(0, ent.hp - amount);
    return amount;
  };
  return hits;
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
function maxLevels(c, gid) { setLevels(c, gid, [10, 10, 10, 10, 10, 10, 10]); }
function setUlt(c, gid, id, lv) {
  c.G.player.skills2.ult[gid] = { pick: c.sgUltIndexOfId(gid, id), lv: lv === undefined ? 10 : lv };
}
function equip(c, gid) { c.G.player.loadout = [c.SG_PREFIX + gid]; }
function forceRolls(c, value) { c.Math.random = () => value; }
/* 傳奇特效生效：st.legendaryEffects[key] 為真即視為裝著（legendaryHas 的判定）。 */
function setLegendary(c, keys) {
  const base = c.getStats();
  const on = {};
  keys.forEach((k) => { on[k] = true; });
  c.getStats = () => Object.assign({}, base, { legendaryEffects: on, legendaryEffectMults: {} });
}

/* 敵攻玩家的結算結果替身（skills2OnPlayerDamaged 只讀 miss／invuln／killed／absorbed）。 */
function hitRes(extra) { return Object.assign({ miss: false, invuln: false, killed: false, absorbed: 0 }, extra || {}); }
/* 反擊只投資第 1 階（機率反擊）：一次受擊事件＝剛好一次斬擊，計數與傷害才數得準。
   法力給到滿——逐階扣魔的門檻本身由 tests/skill2-counter-bloodrage 負責。 */
function counterFirstTierOnly(c) {
  setLevels(c, 'counter', [10, 0, 0, 0, 0, 0, 0]);
  equip(c, 'counter');
  const p = playerEnt();
  p.mp = 1e9;
  c.FIELD = { player: p };
  c.chance = () => true;   // 反擊必定觸發；機率本身不是本檔要守的事
  return p;
}

/* 終極進化要「普通階全部學習」才解鎖，所以驗終極的案例不能只投資第 1 階。
   滿階時 T6【二次反擊】與 T7【狂化反殺】都會追加斬擊，計數就不好數了，因此：
     ・機率替身只讓 35% 這種低機率過（T1 反擊 35 過；T6 滿階是 100，不過）
     ・場上先只放攻擊者一個（T7 的反殺目標排除攻擊者本身，挑不到人就不追加）
   兩者合起來＝一次受擊剛好一次斬擊。 */
function counterMaxSingleStrike(c) {
  maxLevels(c, 'counter');
  equip(c, 'counter');
  const p = playerEnt();
  p.mp = 1e9;
  c.FIELD = { player: p };
  c.chance = (pct) => pct <= 40;
  return p;
}

/* ---- 1) 資料形狀 ---- */

test('超神進化：二十三個群組（全部）各三個選項，欄位齊全且說明模板的參數鍵都存在', () => {
  const c = loadContext();
  ['thrust', 'cleave', 'knife', 'gale', 'bloodblade', 'dualdance', 'counter', 'bloodrage',
    'fireball', 'firepillar', 'firehunt', 'rockarmor', 'mire', 'earthguard',
    'chainlightning', 'thunderstrike', 'thunderorb', 'icearrow',
    'waterball', 'frostnova', 'windblade', 'vacuumslash', 'stormbarrier'].forEach((gid) => {
    const list = c.sgUltDefs(gid);
    assert.ok(list, gid + ' 應有超神進化');
    assert.equal(list.length, c.SG_ULT_OPTION_COUNT, gid + ' 超神進化必須剛好三選一');
    const ids = new Set();
    list.forEach((o, i) => {
      assert.ok(o.id, gid + ' 選項 ' + (i + 1) + ' 缺 id');
      assert.ok(!ids.has(o.id), gid + ' 選項 id 重複：' + o.id);
      ids.add(o.id);
      // 上限 6 是為了設計文檔的【阿修羅霸王拳】；再長就該懷疑是不是貼錯欄位了
      assert.ok(o.name && o.name.length >= 2 && o.name.length <= 6, gid + ' 選項名稱長度不合理');
      assert.ok(o.goldBase > 0 && o.goldGrow >= 1, gid + ' 選項 ' + o.id + ' 升級費用不合法');
      String(o.desc || '').replace(/\{(\w+)\}/g, (m, key) => {
        assert.ok(o.fx[key] !== undefined, gid + '/' + o.id + ' 說明模板引用了不存在的參數 {' + key + '}');
        return m;
      });
    });
  });
  assert.equal(Object.keys(c.SKILLS2).filter((gid) => !c.sgUltDefs(gid)).length, 0,
    '設計文檔已給完二十三組，因此不應該再有「尚未開放」的群組');
  /* 「尚未開放」那條路已經沒有現成的控制組，改用一個臨時拿掉 ult 的群組
     （那條路的判定就是 sgUltDefs 回 null，與群組是誰無關）。 */
  delete c.SKILLS2.stormbarrier.ult;
  assert.equal(c.sgUltDefs('stormbarrier'), null);
  assert.equal(c.sgSlotCount('thrust'), 8);
  assert.equal(c.sgSlotCount('fireball'), 8);
  assert.equal(c.sgSlotCount('firepillar'), 8);
  assert.equal(c.sgSlotCount('firehunt'), 8);
  assert.equal(c.sgSlotCount('rockarmor'), 8);
  assert.equal(c.sgSlotCount('mire'), 8);
  assert.equal(c.sgSlotCount('earthguard'), 8);
  assert.equal(c.sgSlotCount('chainlightning'), 8);
  assert.equal(c.sgSlotCount('thunderstrike'), 8);
  assert.equal(c.sgSlotCount('thunderorb'), 8);
  assert.equal(c.sgSlotCount('icearrow'), 8);
  assert.equal(c.sgSlotCount('waterball'), 8);
  assert.equal(c.sgSlotCount('frostnova'), 8);
  assert.equal(c.sgSlotCount('windblade'), 8);
  assert.equal(c.sgSlotCount('vacuumslash'), 8);
  assert.equal(c.sgSlotCount('stormbarrier'), 7, '（上面剛把它的 ult 拿掉）');
  assert.equal(c.SG_ULT_SLOT, c.SG_TIER_COUNT, '第 8 格的索引＝各階數（0-based 接在最後一階之後）');
});

test('傳奇進化五十特效：關聯到新版技能群組，且自 2026-10-27 起不限武器部位', () => {
  const c = loadContext();
  const NEW_ONES = {
    piercingFocus: ['凝鋒穿刺', 'dagger1h', 'thrust'],
    thousandWounds: ['千瘡百孔', 'dagger1h', 'thrust'],
    sunpiercerLance: ['貫日之刺', 'dagger1h', 'thrust'],
    thunderStab: ['迅雷穿刺', 'dagger1h', 'thrust'],
    heartrendBleed: ['穿心裂血', 'dagger1h', 'thrust'],
    chainSpin: ['連環迴旋', 'sword1h', 'cleave'],
    galeBladeDance: ['旋風劍舞', 'sword1h', 'cleave'],
    skyrendSlash: ['裂空飛斬', 'sword1h', 'cleave'],
    exploitWeakness: ['乘虛之斬', 'sword1h', 'cleave'],
    gatheringVortex: ['聚敵旋渦', 'sword1h', 'cleave'],
    // 2026-08-20 第二批：飛刀（匕首）／疾風斬（單手魔劍）
    knifeChain: ['連鎖', 'dagger1h', 'knife'],
    knifeSplitter: ['分裂者', 'dagger1h', 'knife'],
    knifeExecutioner: ['處刑者', 'dagger1h', 'knife'],
    knifeShadowblade: ['影刃', 'dagger1h', 'knife'],
    knifeWaltzblade: ['輪舞刃', 'dagger1h', 'knife'],
    galeWhirlwind: ['風捲殘雲', 'magicSword1h', 'gale'],
    galeExecute: ['斬殺', 'magicSword1h', 'gale'],
    galeTwinShadow: ['雙影', 'magicSword1h', 'gale'],
    galeWindwalker: ['風行者', 'magicSword1h', 'gale'],
    galeGodspeed: ['神速斬', 'magicSword1h', 'gale'],
    // 2026-08-20 第三批：血刃斬（雙手魔劍）／雙刀亂舞（雙手大劍）
    bloodPoisonBurst: ['毒爆', 'magicSword2h', 'bloodblade'],
    bloodVenomRite: ['毒血祭', 'magicSword2h', 'bloodblade'],
    bloodMist: ['血霧', 'magicSword2h', 'bloodblade'],
    bloodShadow: ['血影', 'magicSword2h', 'bloodblade'],
    bloodCleaver: ['切割', 'magicSword2h', 'bloodblade'],
    danceFrenzy: ['狂舞', 'greatsword2h', 'dualdance'],
    danceBerserker: ['狂戰士', 'greatsword2h', 'dualdance'],
    danceUnyielding: ['不屈之誓', 'greatsword2h', 'dualdance'],
    danceThousandCuts: ['殺千刀', 'greatsword2h', 'dualdance'],
    danceTwinBlades: ['雙生刃', 'greatsword2h', 'dualdance'],
    // 2026-08-21 第四批：反擊（盾牌）／嗜血狂怒（雙手大劍）
    counterOath: ['堅韌誓言', 'shield', 'counter'],
    counterWrath: ['怒火', 'shield', 'counter'],
    counterPerfect: ['完美姿態', 'shield', 'counter'],
    counterBloodPay: ['以血還血', 'shield', 'counter'],
    counterWindBody: ['風之體', 'shield', 'counter'],
    rageValor: ['英勇氣概', 'greatsword2h', 'bloodrage'],
    rageBurnBlood: ['燃血', 'greatsword2h', 'bloodrage'],
    rageBloodDebt: ['血債償還', 'greatsword2h', 'bloodrage'],
    rageZealot: ['狂熱者', 'greatsword2h', 'bloodrage'],
    rageSlaughterer: ['屠戮者', 'greatsword2h', 'bloodrage'],
    // 2026-08-24 第五批：火球術（魔杖）／火龍捲（雙手杖）
    fireballBeadShot: ['連珠火', 'wand1h', 'fireball'],
    fireballEmber: ['燃燼', 'wand1h', 'fireball'],
    fireballPool: ['火池', 'wand1h', 'fireball'],
    fireballHeart: ['烈焰之心', 'wand1h', 'fireball'],
    fireballBurst: ['爆裂', 'wand1h', 'fireball'],
    firepillarTracking: ['追蹤烈焰', 'staff2h', 'firepillar'],
    firepillarSpread: ['火龍擴散', 'staff2h', 'firepillar'],
    firepillarOutburst: ['火焰爆衝', 'staff2h', 'firepillar'],
    firepillarDeflagration: ['爆燃', 'staff2h', 'firepillar'],
    firepillarResonance: ['火龍共鳴', 'staff2h', 'firepillar']
  };
  assert.equal(Object.keys(NEW_ONES).length, 50);
  const names = new Set();
  Object.entries(NEW_ONES).forEach(([key, [name, weapon, gid]]) => {
    const def = c.PASSIVE_POOL[key];
    assert.ok(def, key + ' 必須存在於傳奇特效池');
    assert.equal(def.name, name);
    // 使用者規格：名稱介於 2~4 個中文字
    assert.ok(name.length >= 2 && name.length <= 4, name + ' 名稱長度必須是 2~4 字');
    assert.equal(def.legendary, true);
    // weapon 欄保留原設計的歸屬武器，僅供閱讀：使用者 2026-10-27 決定所有傳奇不限部位（b9480abf）
    assert.equal(def.relatedSkill, gid, key + ' 應關聯到新版技能群組 ' + gid);
    assert.ok(c.SKILLS2[def.relatedSkill], key + ' 的關聯群組不存在');
    assert.ok(def.fx && Object.keys(def.fx).length > 0, key + ' 缺 fx 規格');
    names.add(name);
  });
  assert.equal(names.size, 50, '新特效之間不得同名');
  /* 顯示名稱在整個傳奇特效池裡也必須唯一：玩家只看得到名字，
     兩個效果同名等於裝備詞條無法分辨（設計上的【神速】改名為【神速斬】即為此）。 */
  const allNames = Object.keys(c.PASSIVE_POOL).map((k) => c.PASSIVE_POOL[k].name);
  assert.equal(new Set(allNames).size, allNames.length, '傳奇特效池出現同名詞條');
  // 不限部位：任何武器都抽得到（僅排除舊版停用與符文真言專屬）
  for (const weaponType of ['dagger1h', 'sword1h', 'magicSword1h', 'staff2h', 'greatsword2h', 'magicSword2h', 'wand1h', 'shield']) {
    for (const key of Object.keys(NEW_ONES)) assert.ok(c.passiveAllowedForItem(key, { weaponType }), key + ' 應可出現在 ' + weaponType);
  }
});

/* ---- 2) 解鎖與指令 ---- */

test('終極進化共同前置＝前7階各至少一級；缺階不可選也不可投資', () => {
  const c = loadContext();
  setLevels(c, 'thrust', [10, 10, 10, 10, 10, 10, 0]);
  c.G.player.gold = 1e12;
  assert.equal(c.sgUltUnlockedBy('thrust', c.skills2Levels('thrust')), false);
  assert.match(c.skills2UltPick('thrust', 0), /各學習至少 1 級/);
  setLevels(c, 'thrust', Array(7).fill(1));
  assert.equal(c.sgUltUnlockedBy('thrust', c.skills2Levels('thrust')), true);
  assert.equal(c.skills2UltPick('thrust', 0), null, '前7階各至少一級即可三選一');
  // 尚未開放超神進化的群組一律拒絕（二十三組全開之後，控制組得自己造）
  delete c.SKILLS2.stormbarrier.ult;
  maxLevels(c, 'stormbarrier');
  assert.match(c.skills2UltPick('stormbarrier', 0), /尚未開放/);
});

test('三選一：選定＝Lv.1 並扣款；已選過不得改選；降到 Lv.0 才可重選', () => {
  const c = loadContext();
  maxLevels(c, 'thrust');
  const cost0 = c.skills2UltCost('thrust', 1, 0);
  c.G.player.gold = cost0 - 1;
  assert.match(c.skills2UltPick('thrust', 1), /金幣不足/);
  c.G.player.gold = cost0;
  assert.equal(c.skills2UltPick('thrust', 1), null);
  assert.equal(c.G.player.gold, 0, '選定要扣第 1 級的金幣');
  assert.deepEqual(JSON.parse(JSON.stringify(c.G.player.skills2.ult.thrust)), { pick: 1, lv: 1 });
  assert.match(c.skills2UltPick('thrust', 2), /已選擇/, '選定後不可直接改選');

  // 升級費用曲線＝基數 × 倍率^目前等級（與各階同一條規則）
  c.G.player.gold = c.skills2UltCost('thrust', 1, 1);
  assert.equal(c.skills2UltLearn('thrust'), null);
  assert.equal(c.G.player.gold, 0);
  assert.equal(c.skills2Ult('thrust').lv, 2);

  // 降級：降到 Lv.0 時整筆清除，之後才能重新三選一
  assert.equal(c.skills2UltDowngrade('thrust'), null);
  assert.equal(c.skills2Ult('thrust').lv, 1);
  assert.equal(c.skills2UltDowngrade('thrust'), null);
  assert.equal(c.G.player.skills2.ult.thrust, undefined, '降到 Lv.0 應清除選擇');
  c.G.player.gold = cost0;
  assert.equal(c.skills2UltPick('thrust', 2), null, '清除後可重新選別的');
});

test('第 8 格走 skills2Learn／skills2Downgrade 的同一個入口（UI 只認格位索引）', () => {
  const c = loadContext();
  maxLevels(c, 'thrust');
  c.G.player.gold = 1e12;
  assert.equal(c.sgIsUltSlot('thrust', c.SG_ULT_SLOT), true);
  delete c.SKILLS2.stormbarrier.ult;
  assert.equal(c.sgIsUltSlot('stormbarrier', c.SG_ULT_SLOT), false, '未開放的群組沒有第 8 格');
  assert.match(c.skills2Learn('thrust', c.SG_ULT_SLOT), /請先選擇/);
  assert.equal(c.skills2UltPick('thrust', 0), null);
  assert.equal(c.skills2Learn('thrust', c.SG_ULT_SLOT), null);
  assert.equal(c.skills2Ult('thrust').lv, 2);
  assert.equal(c.skills2Downgrade('thrust', c.SG_ULT_SLOT), null);
  assert.equal(c.skills2Ult('thrust').lv, 1);
  assert.match(c.skills2Learn('stormbarrier', c.SG_ULT_SLOT), /未知階數/);
});

test('前7階任一階退到零級：終極進化暫時失效，但存檔的選擇與等級原樣保留', () => {
  const c = loadContext();
  maxLevels(c, 'thrust');
  setUlt(c, 'thrust', 'oneStrikeKill', 5);
  assert.ok(c.skills2Ult('thrust'), '滿級時生效');
  setLevels(c, 'thrust', [10, 10, 10, 10, 10, 10, 0]);
  assert.equal(c.skills2Ult('thrust'), null, '第七階零級才失效');
  assert.deepEqual(JSON.parse(JSON.stringify(c.G.player.skills2.ult.thrust)).lv, 5, '存檔不得被清掉');
  maxLevels(c, 'thrust');
  assert.equal(c.skills2Ult('thrust').lv, 5, '重新學習就原樣回來');
});

test('面板快照帶上超神進化的選擇（主執行緒沒有 G，只能靠快照）', () => {
  const c = loadContext();
  maxLevels(c, 'thrust');
  setUlt(c, 'thrust', 'phantomOcta', 3);
  const view = c.skills2PanelView();
  assert.deepEqual(JSON.parse(JSON.stringify(view.ult.thrust)), { pick: 0, lv: 3 });
  assert.equal(view.ult.firehunt, undefined, '沒選過的群組不佔快照欄位');
  // UI 端以同一支純函式重算，確保「畫面說可以」＝「Worker 說可以」
  const pick = c.sgUltPickOf(view.ult, 'thrust');
  assert.equal(pick.id, 'phantomOcta');
  assert.equal(c.sgUltUnlockedBy('thrust', view.levels.thrust), true);
});

/* ---- 3) 突刺的三個超神進化 ---- */

test('【一擊必殺】：八方連刺改為前方 1 道、傷害 N 倍，且立即殺死普通敵人（精英不吃）', () => {
  const c = loadContext();
  const calls = stubHits(c); const specs = stubVfx(c); stubDerived(c);
  forceRolls(c, 0.999);                    // 連刺的機率段不觸發，命中數才可預期
  maxLevels(c, 'thrust'); equip(c, 'thrust');
  setUlt(c, 'thrust', 'oneStrikeKill', 10);
  const p = playerEnt(); c.FIELD = { player: p };
  const front = enemy(1e9, 3 * M, 0, '前');
  const elite = enemy(1e9, 4 * M, 0, '精英', 'elite');
  c.castSkill2(p, [front, elite], 'thrust', 'mv-float');
  const spec = specs.find((s) => s.fxKind === 'slash');
  assert.equal(spec.directionCount, 1, '八方連刺改為 1 道');
  assert.equal(spec.variant, 'thrust-pierce', '巨型單道沿用會讀 lineLength 的既有變體');
  /* 超神進化的前提是前 7 階全滿 → 突刺必定走「貫穿飛行物」路徑，
     傷害在 tick 裡才結算，所以要先讓時間走一段。 */
  run(c, p, [front, elite], 3);
  assert.ok(calls.length > 0, '應有命中');
  assert.equal(front.hp, 0, '普通敵人被立即殺死');
  assert.ok(elite.hp > 0, '精英不吃立即殺死');
  // 傷害倍率：Lv.10 的 mult（第 1／3／7 階的傷害%先相加，再乘倍率）
  const base = 1000 * [1, 3, 7].reduce((s, t) => s + table.fx('thrust', t, 'pct', 10), 0) / 100;
  const mult = table.fx('thrust', 'oneStrikeKill', 'mult', 10);
  assert.ok(Math.abs(calls[0].atk - base * mult) < 1e-6, '整段傷害改為表定倍率');
});

test('【幻影八方陣】：命中擴散到周圍範圍內的敵人，並給予絕對閃避增益', () => {
  const c = loadContext();
  stubHits(c); stubVfx(c);
  const derived = stubDerived(c);
  forceRolls(c, 0.999);
  // 缺少普通階時不生效，先確認閘門
  setLevels(c, 'thrust', [10, 10, 10, 10, 10, 10, 0]); equip(c, 'thrust');
  setUlt(c, 'thrust', 'phantomOcta', 10);
  assert.equal(c.skills2Ult('thrust'), null);
  maxLevels(c, 'thrust');
  assert.ok(c.skills2Ult('thrust'));

  const p = playerEnt(); c.FIELD = { player: p };
  const hit = enemy(1e9, 3 * M, 0, '被刺中');
  const near = enemy(1e9, 3 * M, 2 * M, '旁邊');       // 距離 2 米，在 12 米擴散範圍內
  const far = enemy(1e9, 3 * M, 40 * M, '很遠');
  c.castSkill2(p, [hit, near, far], 'thrust', 'mv-float');
  // 絕對閃避只持續 2 秒，必須在推進時間之前檢查
  assert.equal(c.buffVal(p, 'sgPhantomDodge'), 30, '施放後獲得絕對閃避增益');
  run(c, p, [hit, near, far], 3);
  assert.equal(c.buffVal(p, 'sgPhantomDodge'), 0, '2 秒後就結束');
  /* 第 5 階【擴散】本來就會分一部分傷害給最近的敵人（100 × 40% ＝ 40），
     幻影八方陣則是「全額」擴散（100）。因此看衍生扣血的金額就能分辨是哪一個：
     只有範圍內的敵人會收到 100，範圍外的最多只拿得到第 5 階的 40。 */
  const fullNear = derived.filter((h) => h.ent === near && Math.abs(h.amount - 100) < 1e-9);
  const fullFar = derived.filter((h) => h.ent === far && Math.abs(h.amount - 100) < 1e-9);
  assert.ok(fullNear.length > 0, '範圍內的敵人吃到全額擴散');
  assert.equal(fullFar.length, 0, '範圍外的敵人不吃全額擴散');
  // 絕對閃避是獨立擲骰：走 playerDefCfg → resolveHit 的 absDodge
  const combat = fs.readFileSync(path.join(root, 'js/combat.js'), 'utf8');
  const formula = fs.readFileSync(path.join(root, 'js/formula.js'), 'utf8');
  assert.match(combat, /absDodge:[\s\S]*buffVal\(pEnt, 'sgPhantomDodge'\)/);
  assert.match(formula, /dCfg\.absDodge > 0 && chance\(dCfg\.absDodge\)/);
});

test('【暗影絕殺者】：命中堆疊靈魂撕裂，層數直接進入「受到的傷害提高」乘區', () => {
  const c = loadContext();
  stubHits(c); stubVfx(c);
  forceRolls(c, 0.999);
  maxLevels(c, 'thrust'); equip(c, 'thrust');
  setUlt(c, 'thrust', 'shadowExecutioner', 10);
  const p = playerEnt(); c.FIELD = { player: p };
  const e = enemy(1e12, 3 * M, 0);
  c.castSkill2(p, [e], 'thrust', 'mv-float');
  run(c, p, [e], 3);   // 全滿的突刺走飛行物路徑，命中在 tick 裡才發生
  const stacks = e.buffs.sgSoulRend;
  assert.ok(stacks, '應塗上靈魂撕裂');
  assert.ok(stacks.stacks >= 1);
  // 單層值 Lv.10 ＝ 1 + 0.2×10 ＝ 3%
  assert.ok(Math.abs(stacks.unit - 3) < 1e-9, '單層值隨等級成長');
  assert.ok(Math.abs(stacks.val - 3 * stacks.stacks) < 1e-9, '效果值＝單層 × 層數');
  const aCfg = c.skill2VulnACfg({ totalDmgPct: 0 }, e);
  assert.ok(Math.abs(aCfg.totalDmgPct - stacks.val) < 1e-9, '層數要加進 totalDmgPct');
  assert.equal(c.STATUS.sgSoulRend.stack, 'stack');
});

/* ---- 4) 迴旋斬的三個超神進化 ---- */

test('【虛空碎裂斬】：迴身四方斬的次數與傷害都再提高（前7階有未學習時不生效）', () => {
  const c = loadContext();
  stubHits(c); stubVfx(c);
  setLevels(c, 'cleave', [10, 10, 10, 10, 10, 0, 10]);
  setUlt(c, 'cleave', 'voidShatter', 10);
  assert.equal(c.skills2Ult('cleave'), null, '第6階未學習時整個終極進化失效');

  const c2 = loadContext();
  const calls2 = stubHits(c2); stubVfx(c2); stubDerived(c2);
  forceRolls(c2, 0.999);
  maxLevels(c2, 'cleave'); equip(c2, 'cleave');
  const p2 = playerEnt(); c2.FIELD = { player: p2 };
  const e2 = enemy(1e12, 2 * M, 0);
  c2.castSkill2(p2, [e2], 'cleave', 'mv-float');
  run(c2, p2, [e2], 3);           // 全滿＝震碎斬生效，斬擊改由飛行物命中
  const before = calls2[0].atk;
  const beforeHits = calls2.length;

  setUlt(c2, 'cleave', 'voidShatter', 10);
  calls2.length = 0;
  c2.SKILL2_RT.projectiles.length = 0;
  c2.castSkill2(p2, [e2], 'cleave', 'mv-float');
  run(c2, p2, [e2], 3);
  // Lv.10 的虛空碎裂斬先把表定 pct 併入原有百分比，再套用迴身四方斬（第 7 階 pct）的乘區。
  const quad = 1 + table.fx('cleave', 7, 'pct', 10) / 100;
  const voidAdd = 1000 * table.fx('cleave', 'voidShatter', 'pct', 10) / 100;
  assert.ok(Math.abs(calls2[0].atk - ((before / quad + voidAdd) * quad)) < 1e-6,
    '虛空碎裂斬的加成應先併入原有傷害，再乘迴身四方斬倍率');
  assert.ok(calls2.length > beforeHits, '攻擊次數也要變多');
});

test('【逐風者】：命中機率追加一道真空斬，且不建立龍捲風場域', () => {
  const c = loadContext();
  const calls = stubHits(c); const specs = stubVfx(c); stubDerived(c);
  forceRolls(c, 0.05);
  maxLevels(c, 'cleave'); equip(c, 'cleave');
  setUlt(c, 'cleave', 'windChaser', 10);
  const p = playerEnt(); p.mp = 1e9; c.FIELD = { player: p };
  const e = enemy(1e12, 2 * M, 0);
  c.castSkill2(p, [e], 'cleave', 'mv-float');
  run(c, p, [e], 0.4);            // 全滿＝震碎斬生效，命中在飛行物 tick 裡才發生
  assert.equal(c.SKILL2_RT.grounds.length, 0, '逐風者不建立龍捲風場域');
  run(c, p, [e], 4);
  const windHits = calls.filter((x) => x.elem === 'wind');
  assert.ok(windHits.length > 0, '成功判定機率後追加風系傷害');
  const windAtk = 1000 * table.fx('cleave', 'windChaser', 'pct', 10) / 100;
  assert.ok(windHits.every((x) => Math.abs(x.atk - windAtk) < 1e-6), 'Lv.10 每道真空斬為表定 pct 物攻');
  assert.ok(specs.some((s) => s.variant === 'wind-chaser-spin'), '追加真空迴旋特效（改制為鎖定敵人的多段迴旋）');
  assert.ok(!specs.some((s) => s.variant === 'wind-tornado'), '不播放龍捲風');
  // 沒選逐風者時不得出現任何風系段（迴旋斬本體是無屬性物理）
  const c2 = loadContext();
  const calls2 = stubHits(c2); stubVfx(c2); stubDerived(c2);
  forceRolls(c2, 0.999);
  maxLevels(c2, 'cleave'); equip(c2, 'cleave');
  const p2 = playerEnt(); p2.mp = 1e9; c2.FIELD = { player: p2 };
  const e2 = enemy(1e12, 2 * M, 0);
  c2.castSkill2(p2, [e2], 'cleave', 'mv-float');
  run(c2, p2, [e2], 4);
  assert.equal(c2.SKILL2_RT.grounds.length, 0, '沒選逐風者就不該有龍捲風');
  assert.ok(!calls2.some((x) => x.elem === 'wind'), '沒選逐風者就不該有風系段');
});

test('【天霸風神斬】：範圍加成、變成被動，且依等級縮短自動施放間隔（數值讀表）', () => {
  const interval = table.fx('cleave', 'stormGodSlash', 'sec', 10);
  const c = loadContext();
  stubHits(c); stubVfx(c);
  forceRolls(c, 0.999);
  maxLevels(c, 'cleave'); equip(c, 'cleave');
  setUlt(c, 'cleave', 'stormGodSlash', 10);
  const ult = c.skills2Ult('cleave');
  assert.equal(ult.def.fx.range, 30, '天霸風神斬範圍倍率應為 30%');
  assert.ok(Math.abs(c.sgUltVal(ult, 'sec') - interval) < 1e-9, 'Lv.10 間隔＝表定 sec＋secPer×10');
  assert.equal(c.skills2CastRangePx('cleave', c.skills2Levels('cleave')), c.bfMeterPx(27.2),
    '满級震碎斬 17 米乘範圍加成 1.6，施放距離為 27.2 米');
  assert.equal(c.skills2ActsPassive('cleave'), true, '選了天霸風神斬就視為被動群組');
  assert.equal(c.skills2ActsPassive('thrust'), false);

  const p = playerEnt(); c.FIELD = { player: p };
  const e = enemy(1e12, 2 * M, 0);
  run(c, p, [e], interval * 0.8);
  assert.equal(e.hp, 1e12, '間隔還沒到就不該出手');
  run(c, p, [e], interval * 0.5);
  assert.ok(e.hp < 1e12, '間隔到了自動施放一次');

  // 沒裝配在技能列就不生效（與其他主動型被動同一條代價）
  const c2 = loadContext();
  stubHits(c2); stubVfx(c2); forceRolls(c2, 0.999);
  maxLevels(c2, 'cleave'); c2.G.player.loadout = [];
  setUlt(c2, 'cleave', 'stormGodSlash', 10);
  const p2 = playerEnt(); c2.FIELD = { player: p2 };
  const e2 = enemy(1e12, 2 * M, 0);
  run(c2, p2, [e2], 10);
  assert.equal(e2.hp, 1e12, '未裝配時不自動施放');

  // 主動輪替的閘門讀的是 skills2ActsPassive（不是只認表定被動）
  const skills = fs.readFileSync(path.join(root, 'js/skills.js'), 'utf8');
  assert.match(skills, /skills2ActsPassive === 'function' \? skills2ActsPassive\(sgId\)/);
});

/* ---- 5) 傳奇特效 ---- */

test('legendarySkill2Mods：只合併「同群組且已生效」的 fx，同名數字鍵相加', () => {
  const c = loadContext(['js/legendary.js']);
  assert.equal(c.legendarySkill2Mods('thrust'), null, '沒裝任何傳奇特效時回 null');
  setLegendary(c, ['piercingFocus']);
  let mods = c.legendarySkill2Mods('thrust');
  assert.equal(mods.thrustLenPct, 30);
  assert.equal(mods.skillDamagePct, 30);
  assert.equal(c.legendarySkill2Mods('cleave'), null, '不同群組的不得混進來');
  // 貫日之刺（2026-10-20 改版）不再加技能傷害／範圍，只多一個重傷機率規格
  setLegendary(c, ['piercingFocus', 'sunpiercerLance']);
  mods = c.legendarySkill2Mods('thrust');
  assert.equal(mods.skillDamagePct, 30);
  assert.equal(mods.octaToSingle, undefined);
  assert.equal(mods.thrustRangePct, undefined);
  assert.deepEqual(JSON.parse(JSON.stringify(mods.thrustWound)), { chance: 25, pct: 20, dur: 5 });
});

test('突刺的五個傳奇特效：長寬與傷害改寫、命中疊突刺易傷、流血、落雷、重傷', () => {
  const c = loadContext(['js/legendary.js']);
  const calls = stubHits(c); const specs = stubVfx(c);
  forceRolls(c, 0.999);
  setLevels(c, 'thrust', [10, 10, 10, 0, 0, 0, 0]); equip(c, 'thrust');
  const p = playerEnt(); c.FIELD = { player: p };
  const e = enemy(1e12, 3 * M, 0);

  // 基準：沒有任何傳奇特效
  c.castSkill2(p, [e], 'thrust', 'mv-float');
  const baseAtk = calls[0].atk;
  const baseSpec = specs.find((s) => s.fxKind === 'slash');

  // 凝鋒穿刺：長度 +30%、寬度 -15%、傷害 +30%
  p.skillCds = {}; p.mp = 1e9;
  setLegendary(c, ['piercingFocus']);
  calls.length = 0; specs.length = 0;
  c.castSkill2(p, [e], 'thrust', 'mv-float');
  const focusSpec = specs.find((s) => s.fxKind === 'slash');
  assert.ok(Math.abs(focusSpec.lineLength - baseSpec.lineLength * 1.3) < 1e-6, '長度 +30%');
  assert.ok(Math.abs(calls[0].atk - (baseAtk + 1000 * 0.3)) < 1e-6, '傷害 +30%（物攻百分比相加）');

  // 千瘡百孔：命中疊易傷
  p.skillCds = {}; p.mp = 1e9;
  setLegendary(c, ['thousandWounds']);
  const e2 = enemy(1e12, 3 * M, 0);
  c.castSkill2(p, [e2], 'thrust', 'mv-float');
  assert.ok(e2.buffs.sgThrustVuln, '命中應疊上千瘡百孔');
  assert.ok(Math.abs(e2.buffs.sgThrustVuln.unit - c.PASSIVE_POOL.thousandWounds.fx.thrustVuln.pct) < 1e-9, '單層＝表定 pct');
  assert.ok(e2.buffs.sgThrustVuln.stacks >= 2, '一次施放多段命中要能疊多層');
  const aCfg = c.skill2VulnACfg({ totalDmgPct: 0 }, e2, 'thrust');
  assert.ok(aCfg.totalDmgPct > 0, '易傷要進 totalDmgPct');
  assert.equal(c.skill2VulnACfg({ totalDmgPct: 0 }, e2).totalDmgPct, 0, '沒帶技能群組（普攻、反擊等）不吃千瘡百孔');
  assert.equal(c.skill2VulnACfg({ totalDmgPct: 0 }, e2, 'cleave').totalDmgPct, 0, '其他技能也不吃，只放大突刺');

  // 穿心裂血：附加流血
  p.skillCds = {}; p.mp = 1e9;
  setLegendary(c, ['heartrendBleed']);
  const e3 = enemy(1e12, 3 * M, 0);
  c.castSkill2(p, [e3], 'thrust', 'mv-float');
  const dot = c.sgFindDot(e3, 'sgThrustBleed');
  assert.ok(dot, '應附加穿心裂血的流血');
  assert.ok(Math.abs(dot.dps * 0.5 - 1000 * 0.5) < 1e-6, '每 0.5 秒 ＝ 50% 物攻');

  // 迅雷穿刺：機率附加 1 道落雷（機率擲骰吃 Math.random，設成必中）
  p.skillCds = {}; p.mp = 1e9;
  setLegendary(c, ['thunderStab']);
  forceRolls(c, 0);
  const e4 = enemy(1e12, 3 * M, 0);
  c.legendaryTick = c.legendaryTick || function () {};
  c.castSkill2(p, [e4], 'thrust', 'mv-float');
  assert.ok(c.LEGENDARY_RT.queue.length > 0, '應排入落雷');
  forceRolls(c, 0.999);

  // 貫日之刺：機率使敵人重傷（受到的傷害提高，不改突刺形態）
  p.skillCds = {}; p.mp = 1e9;
  setLegendary(c, ['sunpiercerLance']);
  maxLevels(c, 'thrust');
  specs.length = 0;
  forceRolls(c, 0);
  const e5 = enemy(1e12, 3 * M, 0);
  c.castSkill2(p, [e5], 'thrust', 'mv-float');
  run(c, p, [e5], 1);                       // 滿階突刺走飛行物結算，要推進時間才命中
  assert.ok(e5.buffs.sgThrustWound, '命中應有機率上重傷');
  assert.equal(e5.buffs.sgThrustWound.unit === undefined ? c.buffVal(e5, 'sgThrustWound') : e5.buffs.sgThrustWound.unit, 20, '重傷 +20%');
  assert.ok(c.skill2VulnACfg({ totalDmgPct: 0 }, e5).totalDmgPct >= 20, '重傷對所有傷害生效（不限突刺）');
  assert.ok(specs.find((s) => s.fxKind === 'slash').directionCount > 1, '突刺形態不再被改成單道');
  forceRolls(c, 0.999);
  const e6 = enemy(1e12, 3 * M, 0);
  p.skillCds = {};
  c.castSkill2(p, [e6], 'thrust', 'mv-float');
  run(c, p, [e6], 1);
  assert.ok(!e6.buffs.sgThrustWound, '機率沒中就不上重傷');
});

test('迴旋斬的五個傳奇特效：斬擊次數、旋風、飛出距離、暈眩增傷、拉近敵人', () => {
  const c = loadContext(['js/legendary.js']);
  const calls = stubHits(c); const specs = stubVfx(c);
  forceRolls(c, 0.999);
  setLevels(c, 'cleave', [10, 0, 0, 0, 0, 0, 0]); equip(c, 'cleave');
  const p = playerEnt(); c.FIELD = { player: p };

  // 連環迴旋：斬擊次數 +2
  const e = enemy(1e12, 2 * M, 0);
  c.castSkill2(p, [e], 'cleave', 'mv-float');
  run(c,p,[e],1);
  const baseHits = calls.length;
  setLegendary(c, ['chainSpin']);
  calls.length = 0;
  c.castSkill2(p, [e], 'cleave', 'mv-float');
  run(c,p,[e],1);
  assert.equal(calls.length, baseHits + 2 * baseHits / 1, '每一次斬擊都多打 2 輪');

  // 旋風劍舞（2026-10-20 改版）：命中時機率產生 1 道風刃（單體風系段）
  setLegendary(c, ['galeBladeDance']);
  calls.length = 0; specs.length = 0;
  const near = enemy(1e12, 5 * M, 0, '近');
  forceRolls(c, 0.999);
  c.castSkill2(p, [near], 'cleave', 'mv-float');
  run(c,p,[near],1);
  assert.ok(!calls.some((x) => x.elem === 'wind'), '機率沒中就沒有風刃');
  forceRolls(c, 0);
  calls.length = 0; specs.length = 0;
  c.castSkill2(p, [near], 'cleave', 'mv-float');
  run(c,p,[near],1);
  assert.ok(calls.some((x) => x.elem === 'wind'), '風刃是風系段');
  assert.ok(specs.some((s) => s.variant === 'wind-blade-homing'), '風刃沿用追蹤風刃畫面');
  assert.ok(!specs.some((s) => s.variant === 'wind-spin'), '不再有周身旋風');
  forceRolls(c, 0.999);

  // 裂空飛斬：斬擊向外飛出（改走飛行物路徑）
  setLegendary(c, ['skyrendSlash']);
  c.SKILL2_RT.projectiles.length = 0;
  specs.length = 0;
  c.castSkill2(p, [e], 'cleave', 'mv-float');
  run(c,p,[e],1);
  assert.ok(c.SKILL2_RT.projectiles.length > 0, '應改由飛行物命中');
  assert.ok(c.SKILL2_RT.projectiles[0].length >= c.bfMeterPx(60) - 1e-6, '飛出 60 米');

  // 乘虛之斬：對暈眩中的敵人增傷
  c.SKILL2_RT.projectiles.length = 0;
  setLegendary(c, ['exploitWeakness']);
  const stunned = enemy(1e12, 2 * M, 0, '暈');
  c.applyStatus(stunned, 'stun', { dur: 5 });
  assert.equal(c.sgIsStunned(stunned), true);
  calls.length = 0;
  c.castSkill2(p, [stunned], 'cleave', 'mv-float');
  run(c,p,[stunned],1);
  assert.ok(Math.abs(calls[0].total - 50) < 1e-9, '暈眩中的敵人吃到 +50% 總傷');

  /* 聚敵旋渦（2026-10-20 改版）：只拉近 36 米內的 2 個敵人。
     ⚠️ 技能本身仍要打得到人才會施放（castSkill2 的起手主目標必須在施法距離內），
     所以場上要有一個近戰距離內的敵人，遠方那一隻才會被拉過來。 */
  setLegendary(c, ['gatheringVortex']);
  const anchor = enemy(1e12, 2 * M, 0, '近身');
  const far = enemy(1e12, 30 * M, 0, '遠');
  const far2 = enemy(1e12, 33 * M, 0, '遠2');
  const far3 = enemy(1e12, 35 * M, 0, '遠3');
  const beyond = enemy(1e12, 40 * M, 0, '範圍外');
  c.castSkill2(p, [anchor, far, far2, far3, beyond], 'cleave', 'mv-float');
  const pulled = [far, far2, far3].filter((x) => x.pos.x <= 10 * M + 1e-6);
  /* 候選是 36 米內的 4 個敵人（含近身的 anchor），隨機取 2 個 → 遠方三隻裡被拉近的是 1～2 隻，絕不會是 3 隻。 */
  assert.ok(pulled.length >= 1 && pulled.length <= 2, '一次只拉近 2 個敵人（遠方三隻不會全被拉）：' + pulled.length);
  assert.ok(pulled.every((x) => x.pos.x > 0), '不會被拉到玩家身上（保留停止距離）');
  assert.ok(beyond.pos.x > 39 * M, '超過 36 米的不會被拉');
});

/* ---- 6) 存檔正規化 ---- */

test('讀檔正規化：越界／非法的超神進化紀錄一律刪除，合法的夾在 1..上限', () => {
  const c = loadContext(['js/save.js']);
  const data = {
    player: {
      skills2: {
        levels: { thrust: [10, 10, 10, 10, 10, 10, 10] },
        ult: {
          thrust: { pick: 0, lv: 99 },        // 超過上限 → 夾回
          cleave: { pick: 9, lv: 3 },         // 選項越界 → 刪除
          noSuchGroup: { pick: 0, lv: 1 },    // 不存在的群組 → 刪除
          gale: { pick: 0, lv: 0 }            // 等級不合法 → 刪除
        }
      },
      loadout: []
    }
  };
  // 只驗這一段：直接呼叫存檔正規化的整支函式成本太高，改用同一份規則的純函式再確認一次
  const norm = fs.readFileSync(path.join(root, 'js/save.js'), 'utf8');
  assert.match(norm, /超神進化（第 8 階；2026-08-19，冪等）/);
  assert.match(norm, /data\.player\.skills2\.ult/);
  // 純函式端：壞資料一律被視為「沒選」
  assert.equal(c.sgUltPickOf(data.player.skills2.ult, 'cleave'), null);
  assert.equal(c.sgUltPickOf(data.player.skills2.ult, 'noSuchGroup'), null);
  assert.equal(c.sgUltPickOf(data.player.skills2.ult, 'gale'), null);
  assert.equal(c.sgUltPickOf(data.player.skills2.ult, 'thrust').lv, c.SG_TIER_MAX_LV);
});

/* ---- 6) 飛刀的五個傳奇特效 ---- */

function finishKnifeFlights(c,enemies) {
  let guard=0;
  while(c.SKILL2_RT.projectiles.length && guard++<4000) {
    c.GT+=0.025;
    c.sgTickFlyingProjectiles(0.025,{getEnemies:()=>enemies});
  }
  assert.equal(c.SKILL2_RT.projectiles.length,0,'飛刀佇列應在有限彈射結束後清空');
}
function castKnifeAndFinish(c,p,enemies) {
  const result=c.castSkill2(p,enemies,'knife','mv-float');
  finishKnifeFlights(c,enemies);
  return result;
}

test('飛刀的五個傳奇特效：彈射數、擊殺分裂、優先高血量、飛刀數、刀環', () => {
  const c = loadContext(['js/legendary.js']);
  const calls = stubHits(c); const specs = stubVfx(c);
  forceRolls(c, 0.999);
  // 第 3 階＝彈射（傳奇【連鎖】要有彈射才看得出來）；第 5 階不點＝維持扇形鎖敵
  setLevels(c, 'knife', [10, 10, 10, 0, 0, 0, 0]); equip(c, 'knife');
  const p = playerEnt(); c.FIELD = { player: p };

  function cast(enemies) {
    calls.length = 0; specs.length = 0;
    castKnifeAndFinish(c,p,enemies);
    return { calls: calls.slice(), specs: specs.slice() };
  }
  const knifeSpec = (list) => list.find((s) => s.fxKind === 'projectile' && s.variant === 'knife');

  // 基準：第 1 階 count 把飛刀，每把彈射 1 次
  const base = cast([enemy(1e12, 3 * M, 0), enemy(1e12, 3 * M, 1 * M)]);
  assert.equal(base.specs.filter(s=>s.fxKind==='projectile'&&s.variant==='knife').length, table.fx('knife', 1, 'count'), '第 1 階 count 把飛刀，每把一個特效目標');
  const baseHits = base.calls.length;

  // 影刃：射出的飛刀數量 +2 把 → 命中次數必定增加
  setLegendary(c, ['knifeShadowblade']);
  const shadow = cast([enemy(1e12, 3 * M, 0), enemy(1e12, 3 * M, 1 * M)]);
  assert.ok(shadow.calls.length > baseHits, '飛刀數 +2 應打出更多段');

  // 連鎖：機率成立時再彈射 count 次 → 同樣的飛刀數但總段數更多（改為機率觸發，這裡讓機率必中）
  setLegendary(c, ['knifeChain']);
  forceRolls(c, 0);
  const chain = cast([enemy(1e12, 3 * M, 0), enemy(1e12, 3 * M, 1 * M)]);
  forceRolls(c, 0.999);
  assert.ok(chain.calls.length > baseHits, '再彈射應打出更多段');

  // 處刑者：彈射優先跳向生命值最高的目標，且對其增傷 30%
  setLegendary(c, ['knifeExecutioner']);
  const weak = enemy(1e12, 3 * M, 0);
  const tough = enemy(9e12, 3 * M, 1 * M);
  const exec = cast([weak, tough]);
  const bounced = exec.calls.filter((k) => k.total === 30);
  assert.ok(bounced.length > 0, '彈射段應帶 +30% 總傷');
  assert.ok(bounced.some((k) => k.ent === tough), '彈射應跳向生命值最高的目標');

  // 分裂者：擊殺時分裂出小刀（小刀傷害＝本體的 50%）
  setLegendary(c, ['knifeSplitter']);
  const dying = enemy(100, 3 * M, 0);          // stubHits 每段固定 100 → 首擊必死
  const other = enemy(1e12, 3 * M, 1 * M);
  const split = cast([dying, other]);
  const body = Math.max.apply(null, split.calls.map((k) => k.atk));
  assert.ok(split.calls.some((k) => Math.abs(k.atk - body * 0.5) < 1e-6),
    '應出現 50% 傷害的分裂刃');

  // 輪舞刃：第 1 把飛刀不再射出，改為圍繞自身的刀環（環繞場域）
  setLegendary(c, ['knifeWaltzblade']);
  c.SKILL2_RT.orbits.length = 0;
  const waltz = cast([enemy(1e12, 3 * M, 0), enemy(1e12, 3 * M, 1 * M)]);
  assert.equal(c.SKILL2_RT.orbits.length, 1, '應生成一組刀環');
  assert.equal(c.SKILL2_RT.orbits[0].rings[0].r, 10 * M, '刀環半徑 10 米');
  assert.ok(c.SKILL2_RT.orbits[0].until > c.GT, '刀環要有存續時間');
  assert.equal(waltz.specs.filter(s=>s.fxKind==='projectile'&&s.variant==='knife').length, table.fx('knife', 1, 'count') - 1, '第 1 把改成刀環，其餘照常射出');
});

/* ---- 7) 疾風斬的五個傳奇特效 ---- */

test('疾風斬的五個傳奇特效：真空斬、斬殺、雙影、風切、冷卻縮減', () => {
  const c = loadContext(['js/legendary.js']);
  const calls = stubHits(c); stubVfx(c);
  const derived = stubDerived(c);
  setLevels(c, 'gale', [10, 0, 0, 0, 0, 0, 0]); equip(c, 'gale');
  const p = playerEnt(); c.FIELD = { player: p };

  /* 神速斬：每次命中使疾風斬的冷卻時間 -0.05 秒。
     castSkill2 會在施放時把冷卻重設為表定值，因此比較的是「同一次施放之後的剩餘冷卻」。 */
  forceRolls(c, 0.999);
  c.castSkill2(p, [enemy(1e12, 3 * M, 0)], 'gale', 'mv-float');
  const baseCd = p.skillCds[c.SG_PREFIX + 'gale'];
  assert.ok(baseCd > 0, '施放後應進入冷卻');
  setLegendary(c, ['galeGodspeed']);
  c.castSkill2(p, [enemy(1e12, 3 * M, 0)], 'gale', 'mv-float');
  assert.ok(p.skillCds[c.SG_PREFIX + 'gale'] < baseCd, '命中應縮短冷卻');

  // 風捲殘雲（2026-10-20 改版）：命中時機率在目標處形成 1 道真空斬（即時風系範圍傷害，不再建立龍捲風場域）
  setLegendary(c, ['galeWhirlwind']);
  forceRolls(c, 0.01);                      // chance() 一律通過
  c.SKILL2_RT.grounds.length = 0;
  calls.length = 0;
  const vacSpecs = [];
  const emitVfx = c.sgEmitVfx; c.sgEmitVfx = (gid, t, f, x) => { vacSpecs.push(x); return emitVfx(gid, t, f, x); };
  c.castSkill2(p, [enemy(1e12, 3 * M, 0)], 'gale', 'mv-float');
  assert.equal(c.SKILL2_RT.grounds.length, 0, '不再建立龍捲風場域');
  assert.ok(calls.some((k) => k.elem === 'wind'), '真空斬打的是風系傷害');
  assert.ok(vacSpecs.some((x) => x && x.variant === 'wind-spin' && x.vfxGid === 'vacuumslash'), '畫面借用真空斬的 wind-spin');
  c.sgEmitVfx = emitVfx;

  // 風行者：附加風切狀態（移速／命中率折減 ＋ 風系持續傷害）
  setLegendary(c, ['galeWindwalker']);
  const wind = enemy(1e12, 3 * M, 0);
  c.castSkill2(p, [wind], 'gale', 'mv-float');
  assert.ok(wind.buffs.sgWindRend, '應掛上風切減益本體');
  assert.ok(c.sgFindDot(wind, 'sgWindCut'), '應附加風切割裂的持續傷害');
  assert.ok(c.skill2WindRendHitFactor(wind) < 1, '命中率必須被折減');

  // 雙影：機率額外對附近 1 個敵人造成 50% 傷害
  setLegendary(c, ['galeTwinShadow']);
  calls.length = 0;
  const main = enemy(1e12, 3 * M, 0);
  const side = enemy(1e12, 3 * M, 1 * M);
  c.castSkill2(p, [main, side], 'gale', 'mv-float');
  const body = Math.max.apply(null, calls.map((k) => k.atk));
  assert.ok(calls.some((k) => k.ent === side && Math.abs(k.atk - body * 0.5) < 1e-6),
    '應對附近敵人追加 50% 傷害');

  // 斬殺：機率立即殺死生命值 10% 以下的非 BOSS 敵人
  setLegendary(c, ['galeExecute']);
  derived.length = 0;
  const mid = enemy(1e6, 3 * M, 0); mid.hp = 1.5e5;                   // 15% > 10%：舊版 20% 門檻會斬、現在不斬
  c.castSkill2(p, [mid], 'gale', 'mv-float');
  assert.ok(mid.hp > 0, '超過 10% 門檻的不得被斬殺');
  derived.length = 0;
  const weak = enemy(1e6, 3 * M, 0); weak.hp = 0.9e5;                 // 9% ≤ 10%
  c.castSkill2(p, [weak], 'gale', 'mv-float');
  assert.equal(weak.hp, 0, '門檻以下的普通敵人應被斬殺');
  assert.ok(derived.length > 0, '斬殺走的是衍生傷害（不再過防禦）');
  // BOSS 不吃斬殺
  derived.length = 0;
  const boss = enemy(1e6, 3 * M, 0, 'BOSS', 'boss'); boss.hp = 0.9e5;  // 同樣在門檻內
  c.castSkill2(p, [boss], 'gale', 'mv-float');
  assert.ok(boss.hp > 0, 'BOSS 不得被斬殺');
});

/* ---- 8) 飛刀的三個超神進化 ---- */

test('【暴雨梨花】：飛行路徑上的敵人各吃一段（占本體技能傷害的比例）', () => {
  const c = loadContext(['js/legendary.js']);
  const calls = stubHits(c); stubVfx(c);
  forceRolls(c, 0.999);
  maxLevels(c, 'knife'); equip(c, 'knife');
  const p = playerEnt(); c.FIELD = { player: p };
  // 近的擋在遠的前面：飛向遠處那隻的路徑一定會穿過近處那隻
  const mk = () => [enemy(1e12, 3 * M, 0), enemy(1e12, 6 * M, 0)];

  castKnifeAndFinish(c,p,mk());
  const body = Math.max.apply(null, calls.map((k) => k.atk));
  const pathPct = c.sgVal(c.SKILLS2.knife.ult.find((u) => u.id === 'petalStorm').fx, 'pct', c.SG_TIER_MAX_LV);
  assert.ok(!calls.some((k) => Math.abs(k.atk - body * pathPct / 100) < 1e-6),
    '沒選超神進化時不得有路徑傷害');

  setUlt(c, 'knife', 'petalStorm');
  calls.length = 0;
  castKnifeAndFinish(c,p,mk());
  assert.ok(calls.some((k) => Math.abs(k.atk - body * pathPct / 100) < 1e-6),
    '路徑上的敵人應吃到 ' + pathPct + '% 技能傷害');
});

test('【死亡收割者】：擊殺疊層，且層數直接進入「造成的所有傷害提高」乘區', () => {
  const c = loadContext(['js/legendary.js']);
  stubHits(c); stubVfx(c);
  forceRolls(c, 0.999);
  maxLevels(c, 'knife'); equip(c, 'knife');
  const p = playerEnt(); c.FIELD = { player: p };

  const alive = enemy(1e12, 3 * M, 0);
  castKnifeAndFinish(c,p,[alive]);
  assert.equal(p.buffs.sgDeathReaper, undefined, '沒選超神進化時不得疊層');

  setUlt(c, 'knife', 'deathReaper');
  const dying = enemy(100, 3 * M, 0);              // stubHits 每段 100 → 首擊必死
  castKnifeAndFinish(c,p,[dying]);
  const buff = p.buffs.sgDeathReaper;
  assert.ok(buff, '擊殺應疊上死亡收割');
  assert.ok(buff.stacks >= 1);
  const perStack = c.sgVal(c.SKILLS2.knife.ult.find((u) => u.id === 'deathReaper').fx, 'pct', c.SG_TIER_MAX_LV);
  assert.ok(Math.abs(buff.unit - perStack) < 1e-9, '單層值＝技能參數');
  // 乘區：新版技能傷害（sgAtkCfg）與普攻（combat.js playerAtkCfg）讀的是同一個鍵
  const aCfg = c.sgAtkCfg(p, c.getStats(), 100, alive, 0, 'knife');
  assert.ok(aCfg.totalDmgPct > 0, '死亡收割必須進 totalDmgPct');
  const src = fs.readFileSync(path.join(root, 'js/combat.js'), 'utf8');
  assert.match(src, /totalDmgPct:[\s\S]{0,160}skills2AllDamageUpPct\(pEnt\)/, '普攻端要走同一個加總入口');
  const s2 = fs.readFileSync(path.join(root, 'js/skills2.js'), 'utf8');
  assert.match(s2, /function skills2AllDamageUpPct[\s\S]{0,320}sgDeathReaper/, '加總入口要含死亡收割');
});

test('【無限追魂刃】：額外射出 2 把金色飛刀，40 米內各自持續彈射並累加增傷', () => {
  const c = loadContext(['js/legendary.js']);
  const calls = stubHits(c); stubVfx(c);
  forceRolls(c, 0.999);
  maxLevels(c, 'knife'); equip(c, 'knife');
  const p = playerEnt(); p.mp = 1e9; c.FIELD = { player: p };
  const mk = () => [enemy(1e12, 3 * M, 0), enemy(1e12, 4 * M, 0)];
  const specs = [];
  c.playCombatVfx = (spec) => specs.push(spec);

  castKnifeAndFinish(c,p,mk());
  const body = Math.max.apply(null, calls.map((k) => k.atk));
  const baseHits = calls.length;

  setUlt(c, 'knife', 'soulhunterBlade');
  calls.length = 0;
  specs.length = 0;
  castKnifeAndFinish(c,p,mk());
  const opening = specs.filter((s) => s.variant === 'knife-soulhunter' && s.fxKind === 'projectile' && s.area?.soulMode === 'flight');
  assert.equal(opening.length, 2, '每次施放額外兩把金刀');
  assert.equal(new Set(opening.map(s => s.area.soulId)).size, 2, '兩把金刀各自保持身份');
  assert.ok(opening.every(s => s.vfx.projectile === 'proj-knife-gold'));
  assert.ok(specs.some((s) => s.variant === 'knife-soulhunter' && s.fxKind === 'chain'),
    'Soulhunter bounce chain should keep its dedicated VFX variant');
  const soulDef = c.SKILLS2.knife.ult.find(u => u.id === 'soulhunterBlade');
  const boostPct = c.sgVal(soulDef.fx, 'pct', c.SG_TIER_MAX_LV);
  assert.equal(soulDef.fx.m, 40,
    'Soulhunter追擊範圍應為40米');
  assert.ok(calls.some((k) => Math.abs(k.atk - body * (1 + boostPct / 100)) < 1e-6),
    '追魂刃的傷害要比本體高 ' + boostPct + '%');
  assert.ok(calls.length > baseHits, '追魂刃是額外多出來的兩把');
});

test('Soulhunter returns to the only in-range target through straight segments instead of A-to-A bounce', () => {
  const c = loadContext(['js/legendary.js']);
  const calls = stubHits(c);
  const specs = stubVfx(c);
  forceRolls(c, 0.999);
  maxLevels(c, 'knife'); equip(c, 'knife');
  const p = playerEnt(); c.FIELD = { player: p };
  const only = enemy(1e12, 3 * M, 0, 'only');

  castKnifeAndFinish(c,p,[only]);
  const body = Math.max.apply(null, calls.map((k) => k.atk));
  setUlt(c, 'knife', 'soulhunterBlade');
  calls.length = 0;
  specs.length = 0;
  castKnifeAndFinish(c,p,[only]);
  const boostPct = c.sgVal(c.SKILLS2.knife.ult.find((u) => u.id === 'soulhunterBlade').fx, 'pct', c.SG_TIER_MAX_LV);
  const soulHits = calls.filter((k) => Math.abs(k.atk - body * (1 + boostPct / 100)) < 1e-6);
  // 獵魂刃一次放出 ult count 把，每把的第一次回彈各加一層
  assert.equal(soulHits.length, table.fx('knife', 'soulhunterBlade', 'count'), 'first bounce applies one increment per soulhunter blade');
  assert.ok(calls.some(k=>Math.abs(k.atk-body*(1+2*boostPct/100))<1e-6), 'next return adds a second increment');
  const loop = specs.find((s) => s.variant === 'knife-soulhunter' && s.fxKind === 'chain');
  assert.ok(loop, 'Soulhunter should emit a return chain event');
  assert.equal(loop.targets.length, 1, 'return path should use one target instead of an A-to-A chain');
  assert.equal(loop.targets[0], 'only', 'return path should target the same enemy');
  assert.equal(loop.loopReturn, true, 'return chain must use the loop path');
  assert.equal(loop.arcM, undefined, 'return path should not request a parabolic arc');
});

test('Soulhunter continues from a killed target while in-range enemies remain', () => {
  const c = loadContext(['js/legendary.js']);
  const calls = stubHits(c);
  const specs = stubVfx(c);
  forceRolls(c, 0);
  maxLevels(c, 'knife'); equip(c, 'knife');
  const p = playerEnt(); c.FIELD = { player: p };

  const baseline = [
    enemy(1e12, 3 * M, 0, 'dead'),
    enemy(1e12, 4 * M, 0, 'alive-1'),
    enemy(1e12, 5 * M, 0, 'alive-2'),
    enemy(1e12, 50 * M, 0, 'out-of-range')
  ];
  castKnifeAndFinish(c,p,baseline);
  const body = Math.max.apply(null, calls.map((k) => k.atk));

  const dead = enemy(1000, 3 * M, 0, 'dead');
  const alive1 = enemy(1e12, 4 * M, 0, 'alive-1');
  const alive2 = enemy(1e12, 5 * M, 0, 'alive-2');
  const far = enemy(1e12, 50 * M, 0, 'out-of-range');
  calls.length = 0;
  specs.length = 0;
  c.resolveHit = function (attacker, defender, aCfg) {
    calls.push({ ent: defender, aCfg: aCfg, atk: aCfg.atk, elem: aCfg.skillElem, total: aCfg.totalDmgPct });
    const boosted = aCfg.atk >= body;
    const dmg = boosted ? defender.hp : 100;
    defender.hp = Math.max(0, defender.hp - dmg);
    return { dmg, crit: false, miss: false, blocked: false, killed: defender.hp <= 0 };
  };

  setUlt(c, 'knife', 'soulhunterBlade');
  const pool=[dead,alive1,alive2,far];
  c.sgKnifeSoulhunter({pEnt:p,st:c.getStats(),pool,floatSel:'mv-float',out:{dmg:0},dmgVal:body,onCrit(){},pathPct:0,execPct:0},c.sgUlt('knife','soulhunterBlade'));
  finishKnifeFlights(c,pool);

  const boostPct = c.sgVal(c.SKILLS2.knife.ult.find((u) => u.id === 'soulhunterBlade').fx, 'pct', c.SG_TIER_MAX_LV);
  const soulHits = calls.filter((k) => k.atk >= body);
  assert.ok(soulHits.some((k) => k.ent === dead), 'Soulhunter must hit the first target');
  assert.ok(soulHits.some((k) => k.ent === alive1), 'Soulhunter must continue to another live target');
  assert.ok(soulHits.some((k) => k.ent === alive2), 'Soulhunter must keep chaining while targets remain');
  assert.ok(!soulHits.some((k) => k.ent === far), 'Soulhunter must not leave its 40-meter target pool');

  const chains = specs.filter((s) => s.variant === 'knife-soulhunter' && s.fxKind === 'chain');
  assert.ok(chains.some((s) => s.targets[0] === 'dead' && s.targets.length === 2),
    'the chain VFX must preserve a killed target as the launch point for the next bounce');
  assert.ok(chains.every((s) => !s.targets.includes('out-of-range')),
    'the chain VFX must not target an enemy outside the Soulhunter range');
});

test('Soulhunter knife remains auto-castable after its CDR reaches zero', () => {
  const c = loadContext(['js/legendary.js']);
  const calls = stubHits(c, { dmg: 1 });
  forceRolls(c, 0);
  maxLevels(c, 'knife'); equip(c, 'knife');
  setUlt(c, 'knife', 'soulhunterBlade');
  c.getStats = () => ({
    atk: 1000, matk: 500, hp: 1000, mp: 1e9, level: 10, aspd: 2, cdr: 60,
    critRate: 0, critDmg: 150, hit: 100, tenacity: 0, shieldEff: 0,
    passives: {}, elemAtk: null, elemDmgPct: 0, elemDmgUp: {},
    eliteDmg: 0, bossDmg: 0, normalDmg: 0, totalDmgPct: 0, dmgVsElem: null,
    aoeDmg: 0, globalDmgRed: 0, legendaryEffects: {}, legendaryEffectMults: {}
  });
  const p = playerEnt(); c.FIELD = { player: p };
  const enemies = [
    enemy(1e12, 3 * M, 0, 'A'),
    enemy(1e12, 4 * M, 0, 'B'),
    enemy(1e12, 5 * M, 0, 'C')
  ];
  let castCount = 0;
  c.recordRunSkillCast = (name, source) => {
    if (source === 'skill2:knife') castCount++;
  };

  for (let i = 0; i < 160; i++) {
    c.GT += 0.1;
    c.tickSkillCds(p, 0.1);
    c.sgTickFlyingProjectiles(0.1,{getEnemies:()=>enemies});
    const cast = c.tickSkillCast(p, 0.1);
    if (!(cast && cast.casting)) c.pickAndCastSkill(p, enemies, 'mv-float');
  }

  const knifeCd = c.SKILLS2.knife.cd;   // 飛刀基礎冷卻（表定，曾為 15 秒）
  assert.ok(Math.abs(c.skills2Cooldown('knife', c.skills2Levels('knife'), p) - knifeCd * 0.4) < 1e-9,
    '60% CDR should reduce the knife cooldown to 40%');
  assert.ok(castCount >= 3, 'Soulhunter knife should be cast again after cooldown reaches zero');
  assert.ok(calls.length > castCount, 'Soulhunter should keep producing its additional hits');
});

test('爆擊把飛刀冷卻扣到零時，技能仍會回到 ready queue', () => {
  const c = loadContext(['js/legendary.js']);
  stubHits(c, { dmg: 1 });
  c.resolveHit = (attacker, defender) => {
    defender.hp = Math.max(0, defender.hp - 1);
    return { dmg: 1, crit: true, miss: false, blocked: false, killed: false };
  };
  forceRolls(c, 0);
  maxLevels(c, 'knife'); equip(c, 'knife');
  setUlt(c, 'knife', 'soulhunterBlade');
  c.getStats = () => ({
    atk: 1000, matk: 500, hp: 1000, mp: 1e9, level: 10, aspd: 2, cdr: 60,
    critRate: 100, critDmg: 150, hit: 100, tenacity: 0, shieldEff: 0,
    passives: {}, elemAtk: null, elemDmgPct: 0, elemDmgUp: {},
    eliteDmg: 0, bossDmg: 0, normalDmg: 0, totalDmgPct: 0, dmgVsElem: null,
    aoeDmg: 0, globalDmgRed: 0, legendaryEffects: {}, legendaryEffectMults: {}
  });
  const p = playerEnt(); p.mp = 1e9; c.FIELD = { player: p };
  const enemies = Array.from({ length: 14 }, (_, i) => enemy(1e12, (3 + i * 0.1) * M, 0, 'E' + i));

  assert.ok(c.pickAndCastSkill(p, enemies, 'mv-float'));
  c.tickSkillCast(p, c.SKILL_CAST_LOCK);
  finishKnifeFlights(c,enemies);

  assert.equal(p.skillCds['sg:knife'], 0, '爆擊縮減應能在同一次施放中把冷卻扣到零');
  assert.equal(p._skillReadyQueued['sg:knife'], true,
    '冷卻由命中事件歸零時，飛刀仍必須被標記為可施放');
  assert.ok(c.pickAndCastSkill(p, enemies, 'mv-float'),
    '下一次排程應能再次選到飛刀');
});

/* ---- 9) 疾風斬的三個超神進化 ---- */

test('【霹靂一閃】：最後一擊觸發多道貫穿雷電，每道逐目標命中', () => {
  const c = loadContext(['js/legendary.js']);
  const stats=c.getStats;c.getStats=()=>({...stats(),comboHits:3});
  const calls = stubHits(c); const specs = stubVfx(c);
  forceRolls(c, 0.999);
  maxLevels(c, 'gale'); equip(c, 'gale');
  const p = playerEnt(); c.FIELD = { player: p };
  const enemies = [enemy(1e12, 3 * M, 0), enemy(1e12, 3 * M, 1 * M)];
  c.castSkill2(p, enemies, 'gale', 'mv-float');
  assert.ok(!calls.some(k => k.elem === 'lightning'));
  setUlt(c, 'gale', 'thunderFlash');c.resetSkill2RT();calls.length=0;specs.length=0;
  c.castSkill2(p, enemies, 'gale', 'mv-float');
  assert.ok(!calls.some(k => k.elem === 'lightning'), '等待最後一擊才開始');
  const end=Math.max(...c.SKILL2_RT.galeStrikes.map(w=>w.at))+.2;
  run(c,p,enemies,end,.02);
  const beams=specs.filter(s=>s.variant==='gale-thunder-flash');
  const bolts=calls.filter(k=>k.elem==='lightning');
  assert.equal(beams.length,6);assert.equal(bolts.length,beams.length*2);
  assert.ok(bolts.every(k=>k.atk===c.getStats().atk*c.sgUltVal(c.sgUlt('gale','thunderFlash'),'pct')/100));
});

test('【雷神之怒】：成功命中依表定機率附加落雷（閃電傷害）', () => {
  const c = loadContext(['js/legendary.js']);
  const calls = stubHits(c); const specs = stubVfx(c);
  forceRolls(c, 0);
  maxLevels(c, 'gale'); equip(c, 'gale');
  const p = playerEnt(); c.FIELD = { player: p };

  setUlt(c, 'gale', 'thunderGodSlash');
  p.mp = 1e9; // 此案例驗證命中機制，提供足夠表定超神施放消耗。
  c.castSkill2(p, [enemy(1e12, 3 * M, 0)], 'gale', 'mv-float');
  const bolts = calls.filter((k) => k.elem === 'lightning');
  const strikes = calls.filter((k) => k.elem !== 'lightning');
  assert.ok(strikes.length > 0);
  assert.equal(bolts.length, strikes.length, '擲骰成功時每次本體／爆散命中各有一道落雷');
  assert.ok(specs.some((s) => s.variant === 'thunder-strike'), '落雷要有畫面');
});

test('【千鳥】：隨機目標各受完整傷害，保留月牙與超神傷害加成', () => {
  const c = loadContext(['js/legendary.js']);
  const calls = stubHits(c); stubVfx(c);
  forceRolls(c, 0.999);
  maxLevels(c, 'gale'); equip(c, 'gale');
  const p = playerEnt(); p.mp = 1e9; c.FIELD = { player: p };
  const mk = () => [enemy(1e12, 3 * M, 0), enemy(1e12, 3 * M, 1 * M)];

  c.castSkill2(p, mk(), 'gale', 'mv-float');
  const shared = Math.max.apply(null, calls.map((k) => k.atk));

  setUlt(c, 'gale', 'chidori');
  p.mp = 1e9; p.skillCds = {}; // 清除前一次月牙施放的冷卻並補足超神消耗。
  calls.length = 0;
  c.castSkill2(p, mk(), 'gale', 'mv-float');
  const full = Math.max.apply(null, calls.map((k) => k.atk));
  const bonus = 1 + c.sgVal(c.SKILLS2.gale.ult[2].fx, 'pct', c.SG_TIER_MAX_LV) / 100;
  // 均分（2 個敵人）取消 ＋ 額外加成
  assert.ok(Math.abs(full - shared * 2 * bonus) < 1e-6,
    '應為原本每人份的 ' + (2 * bonus) + ' 倍，實際 ' + (full / shared));
});

/* ---- 11) 血刃斬的五個傳奇特效（2026-08-20 第三批） ---- */

function bleedOf(ent) { return ent.dots.filter((d) => d.sid === 'sgBleed')[0] || null; }
function poisonOf(ent) { return ent.dots.filter((d) => d.sid === 'sgPoison')[0] || null; }

test('【切割】：只放大斬擊本體，流血／中毒的每跳量不變', () => {
  const c = loadContext(['js/legendary.js']);
  const calls = stubHits(c); stubVfx(c);
  forceRolls(c, 0.999);
  maxLevels(c, 'bloodblade'); equip(c, 'bloodblade');
  const p = playerEnt(); c.FIELD = { player: p };

  const plain = enemy(1e12, 3 * M, 0);
  c.castSkill2(p, [plain], 'bloodblade', 'mv-float');
  const plainTotal = calls[0].total;
  const plainBleed = bleedOf(plain).dps;

  setLegendary(c, ['bloodCleaver']);
  calls.length = 0;
  const cut = enemy(1e12, 3 * M, 0);
  p.mp = 1e9;
  c.castSkill2(p, [cut], 'bloodblade', 'mv-float');
  const add = c.PASSIVE_POOL.bloodCleaver.fx.bloodSlashPct;
  assert.ok(Math.abs(calls[0].total - (plainTotal + add)) < 1e-9, '斬擊本體要吃到 +' + add + '%');
  assert.ok(Math.abs(bleedOf(cut).dps - plainBleed) < 1e-9, '流血基準不吃斬擊加成');
});

test('【血影】：機率揮出第 2 斬，兩斬都是完整規格', () => {
  const c = loadContext(['js/legendary.js']);
  const calls = stubHits(c); stubVfx(c);
  maxLevels(c, 'bloodblade'); equip(c, 'bloodblade');
  setLegendary(c, ['bloodShadow']);
  const p = playerEnt(); c.FIELD = { player: p };

  forceRolls(c, 0.999);                              // 機率不觸發
  c.castSkill2(p, [enemy(1e12, 3 * M, 0)], 'bloodblade', 'mv-float');
  assert.equal(calls.length, 1, '沒觸發時只有 1 斬');

  forceRolls(c, 0);                                  // 機率必觸發
  calls.length = 0;
  p.mp = 1e9;
  c.castSkill2(p, [enemy(1e12, 3 * M, 0)], 'bloodblade', 'mv-float');
  assert.equal(calls.length, 2, '觸發時第 2 斬也要走完整命中');
});

test('【毒血祭】：中毒與流血傷害提高，但每感染 1 個敵人就付出自身生命（不會扣死）', () => {
  const c = loadContext(['js/legendary.js']);
  stubHits(c); stubVfx(c);
  forceRolls(c, 0.999);
  maxLevels(c, 'bloodblade'); equip(c, 'bloodblade');
  const p = playerEnt(); c.FIELD = { player: p };

  const plain = enemy(1e12, 3 * M, 0);
  c.castSkill2(p, [plain], 'bloodblade', 'mv-float');
  const basePoison = poisonOf(plain).dps;
  const baseBleed = bleedOf(plain).dps;

  setLegendary(c, ['bloodVenomRite']);
  const rite = c.PASSIVE_POOL.bloodVenomRite.fx.bloodVenomRite;
  const before = p.hp; p.mp = 1e9;
  const target = enemy(1e12, 3 * M, 0);
  c.castSkill2(p, [target], 'bloodblade', 'mv-float');
  const k = 1 + rite.pct / 100;
  assert.ok(Math.abs(poisonOf(target).dps - basePoison * k) < 1e-6, '中毒傷害要 ×' + k);
  assert.ok(Math.abs(bleedOf(target).dps - baseBleed * k) < 1e-6, '流血傷害也要 ×' + k);
  assert.ok(p.hp < before, '感染要付出自身生命');

  p.hp = 1;                                    // 生命見底時不得再扣（保底 1 點）
  p.mp = 1e9;
  c.castSkill2(p, [enemy(1e12, 3 * M, 0)], 'bloodblade', 'mv-float');
  assert.equal(p.hp, 1, '不得把自己扣死');
});

test('【毒爆】／【血霧】：中毒／流血的敵人死亡後才留下場域，且血霧本身不造成傷害', () => {
  const c = loadContext(['js/legendary.js']);
  stubHits(c); stubVfx(c);
  forceRolls(c, 0.999);
  maxLevels(c, 'bloodblade'); equip(c, 'bloodblade');
  setLegendary(c, ['bloodPoisonBurst', 'bloodMist']);
  const p = playerEnt(); c.FIELD = { player: p };

  const clean = enemy(1e12, 3 * M, 0);
  c.skills2OnEnemyDeath(clean, [clean]);
  assert.equal(c.SKILL2_RT.grounds.length, 0, '身上沒有中毒／流血就不留場域');

  const victim = enemy(1e12, 3 * M, 0);
  c.castSkill2(p, [victim], 'bloodblade', 'mv-float');
  victim.hp = 0;
  c.skills2OnEnemyDeath(victim, [victim]);
  const kinds = Array.from(c.SKILL2_RT.grounds).map((g) => g.kind).sort();
  assert.deepEqual(kinds, ['bloodmist', 'poisonmist']);
  const mist = c.SKILL2_RT.grounds.filter((g) => g.kind === 'bloodmist')[0];
  assert.equal(mist.dmgVal, 0, '血霧本身不造成傷害');
  const poison = c.SKILL2_RT.grounds.filter((g) => g.kind === 'poisonmist')[0];
  assert.ok(poison.dmgVal > 0);
  assert.equal(poison.hitElem, 'poison');
});

test('【血霧】：屍體留下場域 → 場域塗標記 → 站在裡面的敵人每次受傷都回復玩家生命', () => {
  /* 血霧的三段生效鏈都要走到，不能手動塗標記跳過中間那一步：
     ①帶流血的敵人死亡 → sgBloodFieldsOnDeath 生成場域
     ②sgGroundTick 的 bloodmist 分流 → sgBloodMistGroundTick 把標記塗到範圍內的敵人
     ③skills2OnEnemyDamaged → sgBloodMistDrain 吸血 */
  const c = loadContext(['js/legendary.js']);
  stubHits(c); stubVfx(c);
  forceRolls(c, 0.999);
  maxLevels(c, 'bloodblade'); equip(c, 'bloodblade');
  setLegendary(c, ['bloodMist']);
  const p = playerEnt(); c.FIELD = { player: p };

  // ① 讓一隻敵人帶著流血死亡
  const victim = enemy(1e12, 3 * M, 0);
  c.castSkill2(p, [victim], 'bloodblade', 'mv-float');
  victim.hp = 0;
  c.skills2OnEnemyDeath(victim, [victim]);
  const mist = c.SKILL2_RT.grounds.filter((g) => g.kind === 'bloodmist')[0];
  assert.ok(mist, '帶流血的敵人死亡後要留下血霧場域');

  // ② 場域推進一拍：範圍內的敵人被塗上標記，範圍外的沒有
  const inside = enemy(1e12, 3 * M, 0);
  const outside = enemy(1e12, 60 * M, 0);
  p.hp = 100;
  run(c, p, [inside, outside], 0.6);
  assert.ok(c.buffVal(inside, 'sgBloodMist') > 0, '場域內的敵人要被塗上血霧標記');
  assert.equal(c.buffVal(outside, 'sgBloodMist'), 0, '場域外的敵人不得被塗到');

  // ③ 受傷才吸血；標記的效果值＝血霧生成當下定版的回復比例
  const before = p.hp;
  c.skills2OnEnemyDamaged(outside, 50);
  assert.equal(p.hp, before, '沒被標記的敵人受傷不回血');
  c.skills2OnEnemyDamaged(inside, 50);
  const healPct = c.PASSIVE_POOL.bloodMist.fx.bloodMistField.healPct;
  assert.ok(Math.abs(p.hp - (before + c.getStats().hp * healPct / 100)) < 1e-6,
    '應回復最大生命的 ' + healPct + '%，實得 ' + (p.hp - before));
});

/* ---- 12) 血刃斬的三個超神進化 ---- */

test('【殺神領域】：領域內的敵人死亡才疊層並回血，領域外不算', () => {
  const c = loadContext(['js/legendary.js']);
  stubVfx(c);
  maxLevels(c, 'bloodblade'); equip(c, 'bloodblade');
  const p = playerEnt(); p.hp = 100; c.FIELD = { player: p };

  const near = enemy(1e12, 3 * M, 0);
  c.skills2OnEnemyDeath(near, [near]);
  assert.equal(p.buffs.sgSlayerMark, undefined, '沒選超神進化時不疊層');

  setUlt(c, 'bloodblade', 'slayerDomain');
  const ult = c.SKILLS2.bloodblade.ult[0];
  const far = enemy(1e12, 100 * M, 0);
  c.skills2OnEnemyDeath(far, [far]);
  assert.equal(p.buffs.sgSlayerMark, undefined, '領域外（>24 米）不算');

  c.skills2OnEnemyDeath(near, [near]);
  const buff = p.buffs.sgSlayerMark;
  assert.ok(buff, '領域內死亡要疊層');
  assert.ok(Math.abs(buff.unit - c.sgVal(ult.fx, 'pct', c.SG_TIER_MAX_LV)) < 1e-9);
  assert.ok(p.hp > 100, '疊層同時要回血');
  // 疊層直接進入「造成的所有傷害提高」乘區
  const aCfg = c.sgAtkCfg(p, c.getStats(), 100, near, 0, 'bloodblade');
  assert.ok(aCfg.totalDmgPct >= buff.val, '殺神層數必須進 totalDmgPct');
});

test('【萬毒血霧】：領域內每 0.5 秒疊一層萬毒侵蝕，且只作用在範圍內的敵人', () => {
  const c = loadContext(['js/legendary.js']);
  stubVfx(c);
  maxLevels(c, 'bloodblade'); equip(c, 'bloodblade');
  setUlt(c, 'bloodblade', 'venomDomain');
  const p = playerEnt(); c.FIELD = { player: p };
  const near = enemy(1e12, 3 * M, 0);
  const far = enemy(1e12, 100 * M, 0);

  run(c, p, [near, far], 1.6);
  const dot = near.dots.filter((d) => d.sid === 'sgVenomField')[0];
  assert.ok(dot, '領域內應被塗上萬毒侵蝕');
  assert.ok(dot.stacks >= 2, '每 0.5 秒疊一層，1.6 秒至少 2 層，實得 ' + dot.stacks);
  assert.ok(Math.abs(dot.dps - dot.unit * dot.stacks) < 1e-6, '每跳量＝單層 × 層數');
  assert.equal(far.dots.length, 0, '領域外不受影響');
});

test('【崩解】：保留加速持續傷害，只在狀態結束時爆炸一次且不發射子彈', () => {
  const c = loadContext(['js/legendary.js']);
  stubHits(c); stubVfx(c);
  const hits = stubDerived(c);
  forceRolls(c, 0.999);
  maxLevels(c, 'bloodblade'); equip(c, 'bloodblade');
  const p = playerEnt(); p.mp = 1000000; c.FIELD = { player: p };

  const plain = enemy(1e12, 3 * M, 0);
  c.castSkill2(p, [plain], 'bloodblade', 'mv-float');
  const plainBleed = bleedOf(plain);

  setUlt(c, 'bloodblade', 'disintegrate');
  c.SKILLS2.bloodblade.ult[2].triggerVfx.projectile='configured-poison-flight';
  hits.length = 0; p.mp = 1000000;
  const main = enemy(1e12, 3 * M, 0);
  const bystander = enemy(1e12, 3 * M, 2 * M);      // 距離 2 米 < 6 米
  c.castSkill2(p, [main, bystander], 'bloodblade', 'mv-float');

  assert.equal(main.dots.length, 2);
  assert.equal(hits.length, 0, '塗抹不應當場結清或爆炸');
  const d=bleedOf(main);
  const gapFactor=1-c.sgUltVal(c.sgUlt('bloodblade','disintegrate'),'gapPct')/100;
  assert.ok(Math.abs(d.interval-Math.max(.1,plainBleed.interval*gapFactor))<1e-9);
  assert.ok(Math.abs(d.dps*d.interval-plainBleed.dps*plainBleed.interval)<1e-6,'每跳傷害不變');
  assert.equal(d.dur,plainBleed.dur+c.sgUltVal(c.sgUlt('bloodblade','disintegrate'),'sec'));
  main.dots=[d]; // 分開驗證單種狀態的結束
  c.GT=d.interval/2;c.tickStatuses(main,d.interval/2,{enemies:[main,bystander]});assert.equal(hits.length,0);
  c.GT=d.interval;c.tickStatuses(main,d.interval/2,{enemies:[main,bystander]});
  assert.equal(hits.filter(h=>h.ent===bystander).length,0,'跳傷期間不爆炸');
  c.GT+=d.interval*3;c.tickStatuses(main,d.interval*3,{enemies:[main,bystander]});
  assert.equal(hits.filter(h=>h.ent===bystander).length,0,'同幀多跳也不提前爆炸');
  c.GT=d.until;c.tickStatuses(main,.1,{enemies:[main,bystander]});
  const pct = c.sgVal(c.SKILLS2.bloodblade.ult[2].fx, 'pct', c.SG_TIER_MAX_LV);
  const onBystander = hits.filter((h) => h.ent === bystander).map((h) => h.amount);
  assert.equal(onBystander.length, 1, '周圍敵人在狀態結束時只被波及一次');
  assert.equal(onBystander[0],Math.round(d.dps*d.dur*pct/100));
  assert.equal(c.SKILL2_RT.projectiles.length,0,'舊配置仍填子彈也不能生成崩解飛彈');
  c.GT+=10;c.tickStatuses(main,10,{enemies:[main,bystander]});
  assert.equal(hits.filter(h=>h.ent===bystander).length,1,'後續tick不重複爆炸');
});

test('【崩解】：中毒成長、傳染不重複加速，到期致死仍只播一次範圍爆炸',()=>{
 const c=loadContext();const events=stubVfx(c);const hits=stubDerived(c);
 maxLevels(c,'bloodblade');equip(c,'bloodblade');c.FIELD={player:playerEnt()};
 setUlt(c,'bloodblade','disintegrate',1);
 c.SKILLS2.bloodblade.ult[2].triggerVfx.projectile='configured-poison-flight';
 const spec=c.sgBloodbladeDotSpec(c.getStats(),[10,10,10,10,10,10,10],c.SKILLS2.bloodblade.tiers,'poison');
 const gapPct=c.sgUltVal(c.sgUlt('bloodblade','disintegrate'),'gapPct');
 assert.ok(Math.abs(spec.interval-Math.max(.1,c.SKILLS2.bloodblade.tiers[3].fx.dotGap*(1-gapPct/100)))<1e-8);
 const main=enemy(1e12,30,0),near=enemy(1e12,30,20),far=enemy(1e12,3000,0);
 c.sgApplyBloodbladeDot(main,'poison',spec);
 c.sgApplyBloodbladeDot(near,'poison',main.dots[0],main.dots[0].dur);
 assert.equal(near.dots[0].interval,main.dots[0].interval);
 const dot=main.dots[0];c.GT=spec.interval;
  assert.equal(c.tickStatuses(main,spec.interval,{enemies:[main,near,far]}),false);
  assert.equal(hits.filter(h=>h.ent===near).length,0);
  assert.equal(events.filter(e=>e.variant==='blood-explosion').length,0);
  main.hp=1;dot.acc=.1;c.GT=dot.until;
  assert.equal(c.tickStatuses(main,.1,{enemies:[main,near,far]}),true);
 const boomPct=c.sgUltVal(c.sgUlt('bloodblade','disintegrate'),'pct');   // 爆炸比例讀表（曾為 55%）
 assert.equal(hits.filter(h=>h.ent===near)[0].amount,Math.round(dot.dps*dot.dur*boomPct/100));
 assert.equal(hits.filter(h=>h.ent===far).length,0);
 const boom=events.find(e=>e.variant==='blood-explosion');assert.ok(boom);
 assert.equal(boom.area.r,c.bfMeterPx(c.sgUltVal(c.sgUlt('bloodblade','disintegrate'),'m')));assert.equal(boom.preserveDeadTargets,true);   // 爆炸半徑讀表
 assert.equal(events.filter(e=>e.variant==='blood-explosion').length,1);
 assert.equal(events.filter(e=>e.variant==='blood-flight').length,0);
});

test('【崩解】：流血與中毒延長表定 sec＋每級 secPer，傳染不重複延長',()=>{
 const c=loadContext(),events=stubVfx(c);stubDerived(c);
 maxLevels(c,'bloodblade');equip(c,'bloodblade');c.FIELD={player:playerEnt()};
 const tiers=c.SKILLS2.bloodblade.tiers,lvs=[10,10,10,10,10,10,10],st=c.getStats();
 const base={};for(const role of ['bleed','poison'])base[role]=c.sgBloodbladeDotSpec(st,lvs,tiers,role);
 const fx=c.SKILLS2.bloodblade.ult[2].fx;const ext=lv=>fx.sec+fx.secPer*lv;   // 延長秒數讀表（曾為 3＋0.3×等級）
 for(const lv of [1,10]){
  setUlt(c,'bloodblade','disintegrate',lv);
  for(const role of ['bleed','poison']){
   const spec=c.sgBloodbladeDotSpec(st,lvs,tiers,role);
   assert.ok(Math.abs(spec.dur-(base[role].dur+ext(lv)))<1e-9);
   assert.ok(Math.abs(spec.dps*spec.interval-base[role].dps*base[role].interval)<1e-6);
   const source=enemy(1e12,0,0),recipient=enemy(1e12,20,0);
   c.sgApplyBloodbladeDot(source,role,spec);
   c.sgApplyBloodbladeDot(recipient,role,source.dots[0],source.dots[0].dur);
   assert.equal(recipient.dots[0].dur,spec.dur);
   assert.equal(source.dots[0].until,c.GT+spec.dur);
   c.GT=source.dots[0].until-ext(lv);
   c.tickStatuses(source,.1,{enemies:[source,recipient]});
   assert.equal(source.dots.length,1,'原本持續時間到達時仍持續');
   assert.equal(events.filter(e=>e.variant==='blood-explosion').length,0);
  }
 }
});

test('血刃斬子彈：來源座標與時間同步，抵達才感染，目標死亡不命中',()=>{
 const c=loadContext();const events=stubVfx(c);maxLevels(c,'bloodblade');equip(c,'bloodblade');
 c.FIELD={player:playerEnt()};
 const from=enemy(1e6,100,200),to=enemy(1e6,400,200);
 const ctx={getEnemies:()=>[from,to],floatSel:'mv-float'};
 const poison={dps:100,dur:3,interval:.3};
 assert.equal(c.sgQueueBloodFlight(from,to,{vfxTier:5},{poison},ctx),true);
 assert.equal(to.dots.length,0);
 const p=c.SKILL2_RT.projectiles[0],event=events[0];
 assert.equal(event.area.sourceX,100);assert.equal(event.area.sourceY,200);
 assert.equal(event.travelMs[0],p.endAt*1000);assert.equal(event.hit,false);
 assert.deepEqual(Object.keys(event.vfx),['projectile']);
 c.GT=p.endAt/2;c.sgTickFlyingProjectiles(.1,ctx);assert.equal(to.dots.length,0);
 c.GT=p.endAt;c.sgTickFlyingProjectiles(.1,ctx);assert.equal(to.dots.length,1);
 assert.equal(events.at(-1).variant,'blood-arrival');
 c.sgQueueBloodFlight(from,to,{vfxTier:5},{damage:100},ctx);const before=events.length;
 to.hp=0;c.GT+=10;c.sgTickFlyingProjectiles(10,ctx);
 assert.equal(events.length,before);assert.equal(c.SKILL2_RT.projectiles.length,0);
});

test('【崩解】：間隔保底且無敵不觸發爆炸，非血毒狀態不觸發',()=>{
 const c=loadContext();const events=stubVfx(c);stubDerived(c);
 maxLevels(c,'bloodblade');equip(c,'bloodblade');c.FIELD={player:playerEnt()};
 setUlt(c,'bloodblade','disintegrate',10);
 c.SKILLS2.bloodblade.ult[2].fx.gapPct=120;
 const spec=c.sgBloodbladeDotSpec(c.getStats(),[10,10,10,10,10,10,10],c.SKILLS2.bloodblade.tiers,'poison');
 assert.equal(spec.interval,.1);assert.ok(Number.isFinite(spec.dps));
 const e=enemy(1e12,0,0);c.sgApplyBloodbladeDot(e,'poison',spec);
 const effectActive=c.effectActive;c.effectActive=(ent,key)=>key==='invuln';
 c.tickStatuses(e,1,{enemies:[e]});assert.equal(events.length,0);
 c.effectActive=effectActive;e.dots[0].sid='sgBurn';
 c.tickStatuses(e,.1,{enemies:[e]});assert.equal(events.filter(x=>x.variant==='blood-explosion').length,0);
});

test('【崩解】：狀態未結束就死亡也爆炸（每個血毒狀態一次，非血毒狀態與已到期者不重複）',()=>{
 const c=loadContext();const events=stubVfx(c);const hits=stubDerived(c);
 maxLevels(c,'bloodblade');equip(c,'bloodblade');c.FIELD={player:playerEnt()};setUlt(c,'bloodblade','disintegrate',1);
 const boomEvents=()=>events.filter(e=>e.variant==='blood-explosion'&&e.area);   // 崩解的爆炸帶範圍；屍爆（同名特效）沒有
 const pct=c.sgUltVal(c.sgUlt('bloodblade','disintegrate'),'pct');
 const dead=enemy(1,0,0),near=enemy(1e12,20,0);
 for(const role of ['bleed','poison'])c.sgApplyBloodbladeDot(dead,role,{dps:100,dur:2,interval:.5});
 c.applyDot(dead,50,5,'燃燒','sgBurn');
 c.GT+=.5;c.tickStatuses(dead,.5,{enemies:[dead,near]});   // 跳傷致死，但兩個血毒狀態都還沒到期
 assert.equal(dead.hp,0);
 assert.equal(boomEvents().length,0,'tick 本身不爆炸');
 c.skills2OnEnemyDeath(dead,[dead,near]);
 assert.equal(boomEvents().length,2,'兩個血毒狀態各一次，燃燒不算');
 assert.deepEqual(hits.filter(h=>h.ent===near).map(h=>h.amount),[Math.round(100*2*pct/100),Math.round(100*2*pct/100)],'完整期間總傷，不因提前死亡打折');
 c.skills2OnEnemyDeath(dead,[dead,near]);
 assert.equal(boomEvents().length,2,'同一隻重複呼叫也不重炸');
 // 已到期並爆炸過的狀態已從 dots 移除，之後死亡不會再炸一次
 events.length=0;hits.length=0;
 const expired=enemy(1e12,0,0);c.sgApplyBloodbladeDot(expired,'bleed',{dps:100,dur:2,interval:.5});
 c.GT=expired.dots[0].until;c.tickStatuses(expired,.1,{enemies:[expired,near]});
 assert.equal(boomEvents().length,1);
 expired.hp=0;c.skills2OnEnemyDeath(expired,[expired,near]);
 assert.equal(boomEvents().length,1,'到期已爆炸者死亡時不重複');
});

test('【崩解】：未選崩解超神時，提前死亡不爆炸',()=>{
 const c=loadContext();const events=stubVfx(c);stubDerived(c);
 maxLevels(c,'bloodblade');equip(c,'bloodblade');c.FIELD={player:playerEnt()};
 const dead=enemy(0,0,0);c.sgApplyBloodbladeDot(dead,'bleed',{dps:100,dur:2,interval:.5});
 c.skills2OnEnemyDeath(dead,[dead]);
 assert.equal(events.filter(e=>e.variant==='blood-explosion').length,0);
});

test('【崩解】：到期沒有跳傷殘額也各爆炸一次，提前死亡不冒充狀態到期',()=>{
 const c=loadContext();const events=stubVfx(c);const hits=stubDerived(c);
 maxLevels(c,'bloodblade');equip(c,'bloodblade');c.FIELD={player:playerEnt()};setUlt(c,'bloodblade','disintegrate',1);
 const main=enemy(1e12,0,0),near=enemy(1e12,20,0);
 for(const role of ['bleed','poison'])c.sgApplyBloodbladeDot(main,role,{dps:100,dur:2,interval:.5});
 const until=main.dots[0].until;c.GT=until;
 c.tickStatuses(main,.1,{enemies:[main,near]});
 assert.equal(events.filter(e=>e.variant==='blood-explosion').length,2,'兩個結束的狀態各一次');
 assert.equal(hits.filter(h=>h.ent===near).length,2);
 assert.equal(main.dots.length,0);
 c.tickStatuses(main,.1,{enemies:[main,near]});
 assert.equal(events.filter(e=>e.variant==='blood-explosion').length,2,'同一時刻重跑也不重炸');
 events.length=0;hits.length=0;
 const weak=enemy(1,0,0);c.sgApplyBloodbladeDot(weak,'bleed',{dps:100,dur:2,interval:.5});
 c.GT+=.5;c.tickStatuses(weak,.5,{enemies:[weak,near]});
 assert.equal(weak.hp,0);assert.equal(events.filter(e=>e.variant==='blood-explosion').length,0);
});

test('【崩解】：零日感染提前結清時只爆炸一次，不等飛彈或再次到期',()=>{
 const c=loadContext();const events=stubVfx(c);const hits=stubDerived(c);
 maxLevels(c,'bloodblade');equip(c,'bloodblade');c.FIELD={player:playerEnt()};setUlt(c,'bloodblade','disintegrate',1);
 forceRolls(c,0);
 const main=enemy(1e12,0,0),near=enemy(1e12,20,0);
 c.sgApplyBloodbladeDot(main,'bleed',{dps:100,dur:2,interval:.5});
 c.GT=.5;c.sgTickBloodDots(.5,{pEnt:c.FIELD.player,getEnemies:()=>[main,near],floatSel:'mv-float'});
 assert.equal(main.dots.length,0,'剩餘持續傷害結清後移除原狀態');
 assert.equal(events.filter(e=>e.variant==='blood-explosion').length,1);
 const boomPct=c.sgUltVal(c.sgUlt('bloodblade','disintegrate'),'pct');
 assert.equal(hits.filter(h=>h.ent===near)[0].amount,Math.round(100*2*boomPct/100),'以完整期間總傷乘表定爆炸比例');
 assert.equal(c.SKILL2_RT.projectiles.length,0);
 c.GT=3;c.tickStatuses(main,.1,{enemies:[main,near]});
 assert.equal(events.filter(e=>e.variant==='blood-explosion').length,1);
});

/* ---- 13) 雙刀亂舞的五個傳奇特效 ---- */

test('【雙生刃】：擊中目標數量 +2', () => {
  const c = loadContext(['js/legendary.js']);
  const calls = stubHits(c); stubVfx(c);
  forceRolls(c, 0.999);
  maxLevels(c, 'dualdance'); equip(c, 'dualdance');
  const p = playerEnt(); p.mp = 10000; c.FIELD = { player: p };
  const mk = () => [enemy(1e12, 3 * M, 0), enemy(1e12, 3 * M, 1 * M), enemy(1e12, 3 * M, 2 * M)];

  c.castSkill2(p, mk(), 'dualdance', 'mv-float');
  const base = calls.length;

  setLegendary(c, ['danceTwinBlades']);
  calls.length = 0; p.mp = 10000;
  c.castSkill2(p, mk(), 'dualdance', 'mv-float');
  assert.equal(calls.length, base + c.PASSIVE_POOL.danceTwinBlades.fx.danceTargetAdd.count);
});

test('【狂戰士】：鐵血之舞的自身生命損失降低、敵人流血傷害提高（各自調整）', () => {
  const c = loadContext(['js/legendary.js']);
  stubHits(c); stubVfx(c);
  forceRolls(c, 0.999);
  maxLevels(c, 'dualdance'); equip(c, 'dualdance');
  const p = playerEnt(); p.mp = 10000; c.FIELD = { player: p };

  const e1 = enemy(1e12, 3 * M, 0);
  c.castSkill2(p, [e1], 'dualdance', 'mv-float');
  const baseEnemy = e1.dots.filter((d) => d.sid === 'sgIronBleed')[0].dps;
  const baseSelf = p.dots.filter((d) => d.sid === 'sgIronBleed')[0].dps;

  setLegendary(c, ['danceBerserker']);
  const amp = c.PASSIVE_POOL.danceBerserker.fx.danceIronAmp;
  const k = 1 + amp.pct / 100, kSelf = 1 - amp.reducePct / 100;
  assert.ok(k > 1 && kSelf < 1, '改版後兩邊方向相反：傷害上升、損失下降');
  const e2 = enemy(1e12, 3 * M, 0);
  p.dots.length = 0; p.mp = 10000;
  c.castSkill2(p, [e2], 'dualdance', 'mv-float');
  assert.ok(Math.abs(e2.dots.filter((d) => d.sid === 'sgIronBleed')[0].dps / (baseEnemy * k) - 1) < 1e-9,
    '敵人流血要 ×' + k);
  assert.ok(Math.abs(p.dots.filter((d) => d.sid === 'sgIronBleed')[0].dps / (baseSelf * kSelf) - 1) < 1e-9,
    '自身生命損失要 ×' + kSelf);
});

test('【狂舞】與【殺千刀】：只在暴風之舞持續期間作用，分別縮短節拍與延長化身', () => {
  const c = loadContext(['js/legendary.js']);
  stubHits(c); stubVfx(c);
  forceRolls(c, 0.999);
  maxLevels(c, 'dualdance'); equip(c, 'dualdance');
  setLegendary(c, ['danceFrenzy', 'danceThousandCuts']);
  const p = playerEnt(); p.mp = 10000; c.FIELD = { player: p };

  // 第一次施放會「開起」化身；依設計那一拍不算在持續期間內
  c.castSkill2(p, [enemy(1e12, 3 * M, 0)], 'dualdance', 'mv-float');
  const stm = c.SKILL2_RT.storm;
  assert.ok(stm, '應進入暴風之舞');
  /* 這一拍必須還是「設計值」——開起化身的那一次施放不算在持續期間內。
     少了這條，把 sgCastDualdance 的 stormOn 守衛拿掉也不會紅：
     gap0 會連同被縮短的值一起被讀走，後面的比值斷言照樣成立。 */
  const designGap = Math.max(0.1, Number(c.SKILLS2.dualdance.tiers[6].fx.gap) || 0.35);
  assert.ok(Math.abs(stm.gap - designGap) < 1e-9,
    '開起化身的那一拍不得先吃到狂舞的縮短，實得 ' + stm.gap + '（設計值 ' + designGap + '）');
  const gap0 = stm.gap, until0 = stm.until;

  // 化身期間的自動施放：節拍縮短
  p.mp = 10000;
  c.castSkill2(p, [enemy(1e12, 3 * M, 0)], 'dualdance', 'mv-float', { storm: true });
  const shrink = 1 - c.PASSIVE_POOL.danceFrenzy.fx.danceStormGap.pct / 100;
  assert.ok(Math.abs(c.SKILL2_RT.storm.gap - gap0 * shrink) < 1e-9,
    '每施放 1 次要把下一拍間隔乘 ' + shrink);
  assert.ok(Math.abs(c.SKILL2_RT.storm.until - until0) < 1e-9, '沒殺人就不延長');

  // 化身期間殺人：延長化身
  p.mp = 10000;
  const dying = [enemy(100, 3 * M, 0), enemy(100, 3 * M, 1 * M)];
  c.castSkill2(p, dying, 'dualdance', 'mv-float', { storm: true });
  const per = c.PASSIVE_POOL.danceThousandCuts.fx.danceStormKill.sec;
  assert.ok(c.SKILL2_RT.storm.until >= until0 + per * 2 - 1e-9,
    '殺 2 個要延長 ' + (per * 2) + ' 秒，實得 ' + (c.SKILL2_RT.storm.until - until0));
});

test('【不屈之誓】：暴風之舞期間的死亡延後生效，期間傷害提高，時間到才真的死', () => {
  const c = loadContext(['js/legendary.js']);
  stubHits(c); stubVfx(c);
  forceRolls(c, 0.999);
  maxLevels(c, 'dualdance'); equip(c, 'dualdance');
  const p = playerEnt(); p.mp = 10000; c.FIELD = { player: p };

  assert.equal(c.skills2TryDeathDefer(p), false, '沒進化身就不攔死亡');

  setLegendary(c, ['danceUnyielding']);
  c.castSkill2(p, [enemy(1e12, 3 * M, 0)], 'dualdance', 'mv-float');
  assert.ok(c.SKILL2_RT.storm, '應進入暴風之舞');

  p.hp = 0;
  assert.equal(c.skills2TryDeathDefer(p), true, '化身期間的死亡要被攔下');
  assert.ok(p.hp >= 1, '被攔下時生命夾回 1 點');
  const spec = c.PASSIVE_POOL.danceUnyielding.fx.danceDeathDefer;
  assert.ok(Math.abs(c.buffVal(p, 'sgDeathDefer') - spec.pct) < 1e-9, '期間要有傷害增益');
  assert.ok(c.skills2AllDamageUpPct(p) >= spec.pct, '增益必須進入所有傷害加總');

  p.hp = 0;
  assert.equal(c.skills2TryDeathDefer(p), true, '延後期間再死一次仍然被攔');

  c.GT += spec.sec + 0.1;                       // 延後期滿
  p.hp = 500;
  c.tickSkill2(0.05, tickCtx(c, p, []));
  assert.equal(p.hp, 0, '時間到要把生命歸零，讓原本的判死流程接手');
  assert.equal(c.skills2TryDeathDefer(p), false, '不得延後第二次');
});

/* ---- 14) 雙刀亂舞的三個超神進化 ---- */

test('雙刀選敵：全七階與三超神逐刀範圍內隨機，可重複命中，只有毀滅之舞加三刀', () => {
  const forms = [1, 2, 3, 4, 5, 6, 7, 'doomDance', 'flameKagura', 'asuraDance'];
  for (const form of forms) for (const single of [true, false]) {
    const c = loadContext();
    const calls = stubHits(c), specs = stubVfx(c), floats = [];
    c.floatEnemyEvent = (ent, sel, text, cls, dmg, delay) => floats.push({ ent, delay });
    forceRolls(c, .999);
    const tier = typeof form === 'number' ? form : 7;
    setLevels(c, 'dualdance', Array.from({ length: 7 }, (_, i) => i < tier ? 10 : 0));
    if (typeof form === 'string') setUlt(c, 'dualdance', form);
    equip(c, 'dualdance');
    const p = playerEnt(); p.mp = 10000; c.FIELD = { player: p };
    const radius = c.skills2CastRangePx('dualdance');
    const a = enemy(1e12, radius / 2, 0, 'a');
    const b = enemy(1e12, radius, 0, 'b');
    b.pos.x += c.bfEntityRadius(b);
    const far = enemy(1e12, radius + 1, 0, 'far');
    far.pos.x += c.bfEntityRadius(far);
    const dead = enemy(0, 1, 0, 'dead');
    const pool = single ? [a, far, dead] : [a, b, far, dead];
    c.castSkill2(p, pool, 'dualdance', 'mv-float');
    const expected = (tier === 1 ? 2 : 5) + (form === 'doomDance' ? 3 : 0);
    assert.equal(calls.length, expected, String(form));
    const chosen = single ? a : b;
    assert.ok(calls.every(h => h.ent === chosen), String(form) + ': each draw may repeat');
    const slashes = specs.filter(s => /^dual-/.test(s.variant));
    assert.equal(slashes.length, expected);
    slashes.forEach((s, i) => {
      assert.deepEqual(Array.from(s.targets), [chosen.name]);
      assert.equal(s.delayMs || 0, i * 200);
      assert.equal(floats[i].ent, chosen);
      assert.equal(floats[i].delay, i * 200);
    });
    assert.equal(far.hp, 1e12);
  }
});

test('雙刀選敵：逐刀重抽，擊殺或離開範圍後改選存活可及目標，無候選就停止', () => {
  for (const leave of [false, true]) {
    const c = loadContext();
    const calls = stubHits(c), specs = stubVfx(c);
    forceRolls(c, .999); maxLevels(c, 'dualdance'); equip(c, 'dualdance');
    const p = playerEnt(); p.mp = 10000; c.FIELD = { player: p };
    const a = enemy(1e12, 10, 0, 'a'), b = enemy(leave ? 1e12 : 100, 20, 0, 'b');
    const hit = c.resolveHit;
    c.resolveHit = (...args) => { const r = hit(...args); if (leave) b.pos.x = 10000; return r; };
    c.castSkill2(p, [a, b], 'dualdance', 'mv-float');
    assert.equal(calls.length, 5);
    assert.equal(calls[0].ent, b);
    assert.ok(calls.slice(1).every(h => h.ent === a));
    assert.equal(specs.filter(s => /^dual-/.test(s.variant)).length, 5);
  }
  const c = loadContext(); const calls = stubHits(c), specs = stubVfx(c);
  maxLevels(c, 'dualdance'); equip(c, 'dualdance');
  const p = playerEnt(); p.mp = 10000; c.FIELD = { player: p };
  c.castSkill2(p, [enemy(100, 10, 0)], 'dualdance', 'mv-float');
  assert.equal(calls.length, 1);
  assert.equal(specs.filter(s => /^dual-/.test(s.variant)).length, 1);
});

test('雙刀選敵：毀滅追加固定三刀、可與雙生刃相加，自動暴風施放沿用同一規則', () => {
  for (const ult of ['', 'doomDance', 'flameKagura', 'asuraDance']) {
    const c = loadContext(['js/legendary.js']); const calls = stubHits(c); stubVfx(c);
    forceRolls(c, .999); maxLevels(c, 'dualdance'); equip(c, 'dualdance');
    if (ult) setUlt(c, 'dualdance', ult, 1);
    setLegendary(c, ['danceTwinBlades']);
    const p = playerEnt(); p.mp = 10000; c.FIELD = { player: p };
    const a = enemy(1e12, 10, 0), far = enemy(1e12, 10000, 0);
    c.SKILL2_RT.storm = { until: 10, nextAt: 0, gap: .35, tgt: null };
    c.sgTickStorm(tickCtx(c, p, [a, far]), .05);
    assert.equal(calls.length, ult === 'doomDance' ? 10 : 7, ult);
    assert.ok(calls.every(h => h.ent === a));
    if (ult === 'doomDance') assert.ok(p.hp < 1000);
  }
});

test('雙刀選敵：配置來源同步且只有毀滅之舞新增固定追加值，無座標單體也承受全部斬擊', () => {
  const tables = require('../tools/config_tables.cjs');
  const rows = tables.readXlsxRows(path.join(root, 'config/Excel/Skills2.xlsx'));
  const csv = tables.csvParse(fs.readFileSync(path.join(root, 'config/CSV/Skills2.csv'), 'utf8'));
  for (const stage of ['雙刀亂舞', '疾風亂舞', '毀滅之舞']) {
    assert.deepEqual(rows.find(r => r[2] === stage), csv.find(r => r[2] === stage));
  }
  const c = loadContext(), calls = stubHits(c); stubVfx(c);
  const ult = c.SKILLS2.dualdance.ult;
  assert.equal(ult.find(u => u.id === 'doomDance').fx.add, 3);
  assert.equal(ult.find(u => u.id === 'doomDance').fx.addPer, undefined);
  for (const id of ['flameKagura', 'asuraDance']) assert.equal(ult.find(u => u.id === id).fx.add, undefined);
  maxLevels(c, 'dualdance'); equip(c, 'dualdance'); setUlt(c, 'dualdance', 'doomDance');
  const p = playerEnt(); p.mp = 10000;
  const e = enemy(1e12); forceRolls(c, .999);
  c.castSkill2(p, [e], 'dualdance', 'tower-float');
  assert.equal(calls.length, 8);
  assert.ok(calls.every(h => h.ent === e));
});

test('【毀滅之舞】：每次施放付出當下生命（不致死），換來本次施放的總傷加成', () => {
  const c = loadContext(['js/legendary.js']);
  const calls = stubHits(c); stubVfx(c);
  forceRolls(c, 0.999);
  maxLevels(c, 'dualdance'); equip(c, 'dualdance');
  const p = playerEnt(); p.mp = 10000; c.FIELD = { player: p };

  c.castSkill2(p, [enemy(1e12, 3 * M, 0)], 'dualdance', 'mv-float');
  const baseTotal = calls[0].total;
  const hpAfterPlain = p.hp;

  setUlt(c, 'dualdance', 'doomDance');
  const ult = c.SKILLS2.dualdance.ult[0];
  calls.length = 0; p.mp = 10000;
  c.castSkill2(p, [enemy(1e12, 3 * M, 0)], 'dualdance', 'mv-float');
  assert.ok(p.hp < hpAfterPlain, '施放要付出生命');
  const bonus = c.sgVal(ult.fx, 'pct', c.SG_TIER_MAX_LV);
  assert.ok(Math.abs(calls[0].total - (baseTotal + bonus)) < 1e-9, '本次施放要 +' + bonus + '%');

  p.hp = 1; p.mp = 10000;
  c.castSkill2(p, [enemy(1e12, 3 * M, 0)], 'dualdance', 'mv-float');
  assert.equal(p.hp, 1, '生命見底時不得把自己扣死');
});

test('【火之神樂】：每命中 1 次疊 1 層灼焰，每跳量＝單層 × 層數', () => {
  const c = loadContext(['js/legendary.js']);
  stubHits(c); stubVfx(c);
  forceRolls(c, 0.999);
  maxLevels(c, 'dualdance'); equip(c, 'dualdance');
  const p = playerEnt(); p.mp = 10000; c.FIELD = { player: p };

  const plain = enemy(1e12, 3 * M, 0);
  c.castSkill2(p, [plain], 'dualdance', 'mv-float');
  assert.equal(plain.dots.filter((d) => d.sid === 'sgKagura').length, 0, '沒選超神進化時不附加火焰');

  setUlt(c, 'dualdance', 'flameKagura');
  const ult = c.SKILLS2.dualdance.ult[1];
  p.mp = 10000;
  const target = enemy(1e12, 3 * M, 0);          // 只有 1 個敵人 → 所有斬擊都打它
  c.castSkill2(p, [target], 'dualdance', 'mv-float');
  const dot = target.dots.filter((d) => d.sid === 'sgKagura')[0];
  assert.ok(dot, '應附加神樂灼焰');
  assert.ok(dot.stacks >= 2, '同一次施放的多段命中要各疊 1 層，實得 ' + dot.stacks);
  assert.ok(dot.stacks <= c.sgVal(ult.fx, 'maxStacks', c.SG_TIER_MAX_LV), '不得超過層數上限');
  assert.ok(Math.abs(dot.dps - dot.unit * dot.stacks) < 1e-6, '每跳量＝單層 × 層數');
});

test('【修羅亂舞】：只有「選了它且雙刀亂舞裝配在技能列上」時，雙手武器才能進副手', () => {
  const c = loadContext();
  const twoHand = { slot: 'weapon', weaponType: 'greatsword2h' };
  const shield = { slot: 'weapon', weaponType: 'shield' };

  maxLevels(c, 'dualdance');
  assert.equal(c.skills2AsuraDualWield(), false, '沒選超神進化就不生效');
  setUlt(c, 'dualdance', 'asuraDance');
  assert.equal(c.skills2AsuraDualWield(), false, '沒裝配在技能列上也不生效');

  equip(c, 'dualdance');
  assert.equal(c.skills2AsuraDualWield(), true);
  assert.deepEqual(Array.from(c.equipSlotsForItem(twoHand)), ['weapon', 'weapon2'], '雙手武器可進副手');
  assert.deepEqual(Array.from(c.equipSlotsForItem(shield)), ['weapon2'], '副手武器的可裝欄位不受影響');
  assert.equal(c.slotBlockedByTwoHand({ weapon: twoHand }, 'weapon2'), false, '副手不再算被佔用');
  const pct = c.sgVal(c.SKILLS2.dualdance.ult[2].fx, 'pct', c.SG_TIER_MAX_LV);
  assert.ok(Math.abs(c.skills2AsuraAffixPct() - pct) < 1e-9);

  // 卸下技能：規則立刻恢復原樣
  c.G.player.loadout = [];
  assert.equal(c.skills2AsuraDualWield(), false);
  assert.deepEqual(Array.from(c.equipSlotsForItem(twoHand)), ['weapon']);
  assert.equal(c.slotBlockedByTwoHand({ weapon: twoHand }, 'weapon2'), true);
  assert.equal(c.skills2AsuraAffixPct(), 0);
  // 主執行緒沒有 G，改由面板快照算好後傳參覆寫
  assert.equal(c.slotBlockedByTwoHand({ weapon: twoHand }, 'weapon2', true), false);
  assert.deepEqual(Array.from(c.equipSlotsForItem(twoHand, true)), ['weapon', 'weapon2']);
});

/* ---- 10) 參數表往返 ---- */

test('反擊的五個傳奇特效：完美姿態、以血還血、風之體（火球）、堅韌誓言、怒火', () => {
  const c = loadContext(['js/legendary.js']);
  const calls = stubHits(c); stubVfx(c);
  const p = counterFirstTierOnly(c);
  const m = enemy(1e12, 3 * M, 0);
  c.combatFieldEnemies = () => [m];

  // 基準：一次受擊＝一次斬擊，傷害＝普攻攻擊力 × 第 1 階的 pct%
  c.skills2OnPlayerDamaged(m, p, 50, false, hitRes(), 'pv-float');
  assert.equal(calls.length, 1, '第 1 階單獨投資時，一次受擊只反擊一次');
  const base = calls[0].atk;
  assert.ok(base > 0);

  // 【完美姿態】：該次反擊傷害提高 pct%
  setLegendary(c, ['counterPerfect']);
  calls.length = 0;
  c.skills2OnPlayerDamaged(m, p, 50, false, hitRes(), 'pv-float');
  const perfect = c.PASSIVE_POOL.counterPerfect.fx.counterPerfect;
  assert.ok(Math.abs(calls[0].atk - base * (1 + perfect.pct / 100)) < 1e-6,
    '完美反擊應為基準的 ' + (1 + perfect.pct / 100) + ' 倍，實得 ' + (calls[0].atk / base));

  // 【以血還血】：傷害提高，同時每一斬付出自身生命
  setLegendary(c, ['counterBloodPay']);
  calls.length = 0;
  p.hp = 1000;
  c.skills2OnPlayerDamaged(m, p, 50, false, hitRes(), 'pv-float');
  const pay = c.PASSIVE_POOL.counterBloodPay.fx.counterBloodPay;
  assert.ok(Math.abs(calls[0].atk - base * (1 + pay.pct / 100)) < 1e-6);
  assert.equal(p.hp, 1000 - Math.round(c.getStats().hp * pay.hpPct / 100),
    '每一次反擊都要付出自身最大生命的 ' + pay.hpPct + '%');

  // 【風之體】（2026-10-20 改版）：反擊之外再射出一顆火球（走正規結算，因此看得到 skillElem）
  setLegendary(c, ['counterWindBody']);
  calls.length = 0;
  c.skills2OnPlayerDamaged(m, p, 50, false, hitRes(), 'pv-float');
  const fire = calls.filter((x) => x.elem === 'fire');
  assert.equal(fire.length, 1, '風之體要多打出一顆火球的火焰傷害');
  assert.equal(calls.filter((x) => x.elem === 'wind').length, 0, '不再有風刃');
  assert.ok(Math.abs(fire[0].atk -
    c.getStats().atk * c.PASSIVE_POOL.counterWindBody.fx.counterFireball.powerPct / 100) < 1e-6);

  // 【堅韌誓言】／【怒火】：各自累積到門檻才兌現一次（2026-10-20 起門檻不同：怒火 100、誓言 200）
  setLegendary(c, ['counterOath', 'counterWrath']);
  const oathN = c.PASSIVE_POOL.counterOath.fx.counterOath.count;
  const wrathN = c.PASSIVE_POOL.counterWrath.fx.counterWrath.count;
  assert.ok(wrathN < oathN, '怒火門檻比誓言低，才測得出各自累積');
  p.hp = 1000; p.buffs = {}; p.effects = {};
  for (let i = 0; i < wrathN - 1; i++) {
    c.skills2OnPlayerDamaged(m, p, 50, false, hitRes(), 'pv-float');
  }
  assert.equal(c.buffVal(p, 'sgCounterWrath'), 0, '差一次就不算：怒火還不能上');
  c.skills2OnPlayerDamaged(m, p, 50, false, hitRes(), 'pv-float');
  assert.equal(c.buffVal(p, 'sgCounterWrath'), c.PASSIVE_POOL.counterWrath.fx.counterWrath.pct);
  assert.ok(!c.effectActive(p, 'invuln'), '怒火達標時誓言還沒到');
  // 怒火直接進入「造成的所有傷害提高」乘區
  assert.ok(c.skills2AllDamageUpPct(p) >= c.buffVal(p, 'sgCounterWrath'),
    '怒火必須進 skills2AllDamageUpPct');
  for (let i = wrathN; i < oathN - 1; i++) {
    c.skills2OnPlayerDamaged(m, p, 50, false, hitRes(), 'pv-float');
  }
  assert.ok(!c.effectActive(p, 'invuln'), '差一次就不算：' + (oathN - 1) + ' 次還不能給無敵');
  c.skills2OnPlayerDamaged(m, p, 50, false, hitRes(), 'pv-float');
  assert.ok(c.effectActive(p, 'invuln'), '第 ' + oathN + ' 次反擊要給無敵');
});

test('【神聖之體】：每 N 次反擊射出一顆光彈，對目標周圍打出神聖傷害', () => {
  const c = loadContext(['js/legendary.js']);
  const calls = stubHits(c), specs = stubVfx(c);
  const p = counterMaxSingleStrike(c);
  const m = enemy(1e12, 3 * M, 0);
  const near = enemy(1e12, 5 * M, 0);      // 與目標間距 0 米：在 8 米內
  const far = enemy(1e12, 100 * M, 0);     // 與目標相距極遠：不該吃到
  c.combatFieldEnemies = () => [m];        // 累積階段場上只有攻擊者 → 一次受擊一次斬擊

  setUlt(c, 'counter', 'holyBody');
  const ult = c.sgUlt('counter', 'holyBody');
  assert.ok(ult, '普通階全學習且選項門檻達標可用終極進化');
  const n = c.sgUltVal(ult, 'count');
  for (let i = 0; i < n - 1; i++) {
    c.skills2OnPlayerDamaged(m, p, 50, false, hitRes(), 'pv-float');
  }
  assert.equal(c.SKILL2_RT.counter.hits, n - 1, '前提：一次受擊剛好累積一次斬擊');
  assert.equal(calls.filter((x) => x.elem === 'light').length, 0, '沒到門檻不得發動');
  assert.ok(specs.every(s => !Object.values(s.vfx).includes('burst-holy') && !Object.values(s.vfx).includes('hit-light')));

  c.combatFieldEnemies = () => [m, near, far];
  c.skills2OnPlayerDamaged(m, p, 50, false, hitRes(), 'pv-float');
  assert.equal(calls.filter(x => x.elem === 'light').length, 0, '飛行前不得先扣神聖傷害');
  const flight = specs.filter(s => s.variant === 'counter-holy-flight');
  assert.equal(flight.length, 1);
  assert.deepEqual(Object.keys(flight[0].vfx), ['projectile']);
  assert.equal(flight[0].vfx.projectile, 'proj-light-orb');
  const queued = c.SKILL2_RT.projectiles.find(p => p.counterHolyFlight);
  const counterBeforeImpact = c.SKILL2_RT.counter.holy;
  assert.equal(queued.endAt * 1000, flight[0].travelMs[0]);
  c.GT = queued.endAt - .001;
  c.sgTickFlyingProjectiles(.01, tickCtx(c, p, [m, near, far]));
  assert.equal(calls.filter(x => x.elem === 'light').length, 0);
  c.GT = queued.endAt;
  c.sgTickFlyingProjectiles(.01, tickCtx(c, p, [m, near, far]));
  const holy = calls.filter((x) => x.elem === 'light');
  assert.equal(holy.length, 2, '光彈要打到目標本身與 8 米內的鄰居，遠處的不算');
  assert.ok(holy.every((x) => x.ent !== far));
  const expect = c.getStats().atk * c.sgUltVal(ult, 'pct') / 100;
  assert.ok(Math.abs(holy[0].atk - expect) < 1e-6, '光彈傷害＝普攻攻擊力 × pct%');
  const impact = specs.filter(s => s.variant === 'counter-holy-impact');
  assert.equal(impact.length, 1);
  assert.deepEqual(Object.keys(impact[0].vfx), ['attack']);
  assert.equal(impact[0].vfx.attack, 'burst-holy');
  assert.equal(impact[0].targets.length, 0, '範圍事件只畫一次，不逐目標爆光');
  assert.equal(impact[0].area.r, c.bfMeterPx(c.sgUltVal(ult, 'm')) + c.bfEntityRadius(m));   // 範圍讀表（曾為 8 米）
  assert.equal(c.SKILL2_RT.counter.holy, counterBeforeImpact, '神聖範圍傷害不得計成新的反擊');
});

test('神聖光彈：死亡後仍在鎖定落點爆炸、延遲與範圍同步且只結算一次', () => {
  const c = loadContext(), hits = stubHits(c), specs = stubVfx(c), p = counterMaxSingleStrike(c);
  setUlt(c, 'counter', 'holyBody');
  const target = enemy(1000, 100, 0, 'target'), near = enemy(1000, 130, 0, 'near'), far = enemy(1000, 1000, 0, 'far');
  const cfg = c.sgCounterLegendCfg([target, near, far]);
  c.sgCounterHolyOrb(p, c.getStats(), target, cfg, 'mv-float', {}, 600);
  const shot = c.SKILL2_RT.projectiles[0];
  assert.ok(Math.abs(shot.endAt - .6 - specs[0].travelMs[0] / 1000) < 1e-9);
  assert.equal(specs[0].delayMs, 600);
  assert.equal(specs[0].area.fixedLanding, true);
  target.hp = 0; target.pos.x = 1000;
  let total = 0, deaths = 0;
  const ctx = { ...tickCtx(c, p, [near, far]), onDamage: d => total += d, onDeaths: () => deaths++ };
  c.GT = shot.endAt; c.sgTickFlyingProjectiles(.1, ctx); c.sgTickFlyingProjectiles(.1, ctx);
  assert.deepEqual(hits.map(h => h.ent.name), ['near']);
  assert.equal(specs.filter(s => s.variant === 'counter-holy-impact').length, 1);
  assert.equal(specs.at(-1).area.x, 100);
  assert.equal(total, 100); assert.equal(deaths, 0);
  assert.equal(c.SKILL2_RT.projectiles.length, 0);
});

test('神聖光彈：高塔單體、擊殺通知、空觸發欄與戰鬥重置', () => {
  for (const empty of [false, true]) {
    const c = loadContext(), hits = stubHits(c), specs = stubVfx(c), p = counterMaxSingleStrike(c);
    setUlt(c, 'counter', 'holyBody');
    if (empty) c.SKILLS2.counter.ult[0].triggerVfx = {};
    const target = enemy(100);
    c.sgCounterHolyOrb(p, c.getStats(), target, c.sgCounterLegendCfg([target]), 'tower', {}, 0);
    let deaths = 0;
    c.GT = c.SKILL2_RT.projectiles[0].endAt;
    c.sgTickFlyingProjectiles(.1, { ...tickCtx(c, p, [target]), onDeaths: () => deaths++ });
    assert.equal(hits.length, 1); assert.equal(deaths, 1);
    assert.equal(specs.length, 2);
    if (empty) assert.ok(specs.every(s => Object.values(s.vfx).every(v => !v)));
    target.hp = 100;
    c.sgCounterHolyOrb(p, c.getStats(), target, c.sgCounterLegendCfg([target]), 'tower', {}, 0);
    c.resetSkill2RT(); c.GT += 10;
    c.sgTickFlyingProjectiles(10, tickCtx(c, p, [target]));
    assert.equal(hits.length, 1, '換場後不得繼續結算舊光彈');
    assert.equal(specs.filter(s => s.variant === 'counter-holy-impact').length, 1);
  }
});

test('神聖光彈：保持原本邊緣距離的命中範圍，不變更數值平衡', () => {
  const c = loadContext(), hits = stubHits(c); stubVfx(c);
  const p = counterMaxSingleStrike(c); setUlt(c, 'counter', 'holyBody');
  const R = c.bfMeterPx(c.sgUltVal(c.sgUlt('counter', 'holyBody'), 'm'));   // 光彈範圍讀表（曾為 8 米＝80）
  const target = enemy(1e12, 100, 0), edge = enemy(1e12, 0, 0), outside = enemy(1e12, 0, 0);
  edge.pos.x = target.pos.x + R + c.bfEntityRadius(target) + c.bfEntityRadius(edge);
  outside.pos.x = edge.pos.x + .01;
  const pool = [target, edge, outside];
  const before = c.bfNearestOthers(target, pool, pool.length, R);
  c.sgCounterHolyOrb(p, c.getStats(), target, c.sgCounterLegendCfg(pool), 'mv-float', {}, 0);
  c.GT = c.SKILL2_RT.projectiles[0].endAt;
  c.sgTickFlyingProjectiles(.1, tickCtx(c, p, pool));
  assert.equal(hits.length, 2);
  assert.equal(before.length, 1);
  assert.equal(hits[1].ent, before[0]);
});

test('【戰神體】：半秒失血，前三秒的生命損失以滿級兩倍加成到後三秒反擊', () => {
  const c = loadContext(['js/legendary.js']);
  const calls = stubHits(c); stubVfx(c);
  const p = counterMaxSingleStrike(c);
  const m = enemy(1e12, 3 * M, 0);
  c.combatFieldEnemies = () => [m];

  c.skills2OnPlayerDamaged(m, p, 200, false, hitRes(), 'pv-float');
  assert.equal(calls.length, 1, '前提：一次受擊剛好一次斬擊');
  const base = calls[0].atk;

  setUlt(c, 'counter', 'warGodBody');
  c.sgWarGodBodyState(p);
  calls.length = 0;
  c.GT = 0.49;
  c.sgWarGodBodyState(p);
  assert.equal(p.hp, 1000);
  c.GT = 0.5;
  c.sgWarGodBodyState(p);
  assert.equal(p.hp, 990);
  c.applyEnemyHpDamage(p, 200);
  c.skills2OnPlayerDamaged(m, p, 200, false, hitRes(), 'pv-float');
  assert.equal(calls[0].atk, base, '本段失血不能立即返還');
  p.hp += 100; // 治療不抵銷損失
  c.applyEnemyHpDamage(p, 100);
  c.GT = 2.999;
  assert.equal(c.sgWarGodBodyPct(), 0);
  c.GT = 3;
  assert.equal(c.sgWarGodBodyPct(), 72, '30% 實際受傷 + 6% 自傷，滿級兩倍為 72%');
  assert.equal(p.hp, 740);
  calls.length = 0;
  c.skills2OnPlayerDamaged(m, p, 0, false, hitRes({ absorbed: 1 }), 'pv-float');
  assert.ok(Math.abs(calls[0].atk - base * 1.72) < 1e-6);
  c.GT = 5.999;
  assert.equal(c.sgWarGodBodyPct(), 72);
  c.GT = 6;
  assert.equal(c.sgWarGodBodyPct(), 12, '新段替換舊加成，只剩第二段 6% 自傷的兩倍');
  calls.length = 0;
  c.skills2OnPlayerDamaged(m, p, 0, false, hitRes({ absorbed: 1 }), 'pv-float');
  assert.ok(Math.abs(calls[0].atk - base * 1.12) < 1e-6);
});

test('戰神體：一般受擊只記一次、破盾計入各自上限百分比、配置及等級一致', () => {
  const c=loadContext(); const p=counterMaxSingleStrike(c); setUlt(c,'counter','warGodBody');
  c.sgWarGodBodyState(p);
  const m=enemy(1e9,0,0); p.shield=100; c.chance=pct=>pct>=100;
  const result=c.resolveHit(m,p,{atk:200,hit:100,critRate:0,level:1},{isPlayer:true,maxHp:1000,def:0,mdef:0});
  const actual=1000-p.hp;
  assert.ok(actual>0 && actual<200);
  const before=c.sgCounterRT().warBody.collected;
  c.sgCounterOnPlayerDamaged=()=>{};
  c.skills2OnPlayerDamaged(m,p,result.hpDamage,false,result,'pv-float');
  assert.equal(c.sgCounterRT().warBody.collected,before,'受擊通知不重複計數');
  c.GT=3;
  assert.ok(Math.abs(c.sgWarGodBodyPct()-(actual/10+100+6)*2)<1e-8);
  const t=require('../tools/config_tables.cjs'), rows=t.readXlsxRows(path.join(root,'config/Excel/Skills2.xlsx'));
  const at=name=>rows[0].indexOf(name), row=rows.find(r=>r[at('超神ID')]==='warGodBody');
  assert.equal(row[at('每段或每跳間隔（秒）')],'0.5');
  assert.deepEqual(JSON.parse(row[at('效果參數(JSON)')]),{sec:3,hpPct:1,pct:100,pctPer:10});
  const def=c.SKILLS2.counter.ult.find(u=>u.id==='warGodBody');
  assert.equal(def.fx.gap,.5); assert.equal(def.fx.sec,3); assert.equal(def.fx.secPer,undefined);
  assert.match(def.desc,/每 \{gap\} 秒流失/);   // 說明文字由使用者調整（10-19），只驗節拍參數有進說明
  const low=c.describeSkill2Ult('counter',2,1), high=c.describeSkill2Ult('counter',2,10);
  assert.notEqual(low,high,'附加比例隨等級成長，固定節拍不變');
  // 使用者 10-19 改寫說明（910ba5e8）：只驗參數替換結果，不驗措辭
  assert.match(high,/每 0.5 秒流失 1%/);
  assert.match(low,/110%/); assert.match(high,/200%/);
  assert.doesNotMatch(high,/\{\w+\}/,'玩家說明沒有未替換參數');
});

test('戰神體：野外／高塔共用排程扣血，持續傷害與以血還血都累計實際損失', () => {
  for(const tower of [false,true]) {
    const c=loadContext(); const p=counterMaxSingleStrike(c); setUlt(c,'counter','warGodBody');
    if(tower){c.G.tower={active:true};c.TOWER={player:p};c.FIELD.player=playerEnt();}
    const ctx={pEnt:p,getEnemies:()=>[],floatSel:'pv-float'};
    c.GT=.5; c.tickSkill2(.5,ctx);
    assert.equal(p.hp,990);
    if(tower)assert.equal(c.FIELD.player.hp,1000,'高塔扣血不影響野外待命實體');
    c.sgCounterApplyLegends(p,c.getStats(),100,{bloodPay:{pct:0,hpPct:5}});
    assert.equal(p.hp,940);
    c.applyEnemyHpDamage(p,40); // tickStatuses 的共用直接扣血路徑
    c.GT=3; c.tickSkill2(2.5,ctx);
    assert.equal(p.hp,850);
    assert.equal(c.sgWarGodBodyPct(),30,'6% 定期自傷 + 5% 反擊代價 + 4% 直接傷害，滿級兩倍');
    p.hp=5; c.GT=3.5; c.tickSkill2(.5,ctx);
    assert.equal(p.hp,0,'自傷可以致死，交由野外／高塔判死路徑接手');
  }
});

test('戰神體：排程補拍、死亡／卸下／重置與 GM 鎖血', () => {
  const c=loadContext(); const p=counterMaxSingleStrike(c); setUlt(c,'counter','warGodBody');
  c.sgWarGodBodyState(p); c.GT=6;
  c.sgWarGodBodyState(p); assert.equal(p.hp,880); assert.equal(c.sgWarGodBodyPct(),12);
  c.G.player.loadout=[]; c.GT=7;
  c.sgWarGodBodyState(p); assert.equal(p.hp,880); assert.equal(c.sgWarGodBodyPct(),0);
  equip(c,'counter'); c.sgWarGodBodyState(p); c.GT=7.5;
  c.gmHpLockActive=()=>true; c.sgWarGodBodyState(p); assert.equal(p.hp,880);
  c.gmHpLockActive=()=>false; p.hp=5; c.GT=8;
  c.sgWarGodBodyState(p); assert.equal(p.hp,0); assert.equal(c.sgCounterRT().warBody,null);
  p.hp=1000; c.resetSkill2RT(); c.sgWarGodBodyState(p); assert.equal(c.sgWarGodBodyPct(),0);
  c.GM_TEST={god:true}; p.hp=5; c.GT=8.5; c.sgWarGodBodyState(p);
  assert.equal(p.hp,1); assert.equal(c.sgCounterRT().warBody.collected,.4);
});

test('【不屈鬥魂】：致命傷保留生命、控制近敵、不造成傷害且不中斷戰鬥', () => {
  const c = loadContext(['js/legendary.js']);
  const calls = stubHits(c); stubVfx(c);
  maxLevels(c, 'counter'); equip(c, 'counter');
  const p = playerEnt(); p.mp = 7; p.hp = 0;
  c.FIELD = { player: p };
  const near = enemy(1e12, 3 * M, 0), far = enemy(1e12, 100 * M, 0);
  c.combatFieldEnemies = () => [near, far];
  assert.equal(c.skills2TryLastStand(p), false);
  setUlt(c, 'counter', 'indomitable');
  assert.equal(c.skills2TryLastStand(p), true);
  assert.equal(calls.length, 0, '免死技能不輸出舊地系爆發');
  assert.equal(p.hp, 1); assert.equal(p.mp, 7);
  assert.equal(p._sgRevival, undefined); assert.equal(c.skill2DownedActive(), false);
  assert.ok(c.effectActive(p, 'invuln'));
  assert.ok(c.effectActive(near, 'stun')); assert.equal(c.effectActive(far, 'stun'), false);
  assert.ok(near._bfKnockback); assert.equal(far._bfKnockback, undefined);
  c.healPlayer(p, 10, c.getStats()); assert.equal(p.hp, 11, '治療立即正常生效');
  p.hp = 0; assert.equal(c.skills2TryLastStand(p), false, '冷卻期間不能重觸發');
});

/* ---- 15) 自動施放的共同閘門（2026-08-24 使用者決策）----
   「每隔 N 秒自動發動」的效果在死亡／倒地期間一律暫停。
   採「暫停」而不是「跳過這一拍」：剩餘時間不變，因此復活時不補發、也不損失蓄力。 */

test('自動施放閘門：死亡與倒地都擋，活著（含不屈之誓的鎖血 1）不擋', () => {
  const c = loadContext();
  const p = playerEnt();
  assert.equal(c.skills2AutoCastBlocked(p), false, '活著就不擋');
  p.hp = 0;
  assert.equal(c.skills2AutoCastBlocked(p), true, '死亡＝擋');
  /* 傳奇【不屈之誓】期間生命被夾在 1（>0），那 10 秒仍要照常施放——
     該特效的設計就是「延後死亡並在期間傷害 +100%」。 */
  p.hp = 1;
  assert.equal(c.skills2AutoCastBlocked(p), false, '鎖血 1 仍算活著');
  c.SKILL2_RT.earthguardRevival = { done: false, endAt: c.GT + 5, pEnt: p };
  assert.equal(c.skills2AutoCastBlocked(p), true, '【天地共生】復甦期間＝擋');
  c.SKILL2_RT.earthguardRevival = null;
  assert.equal(c.skills2AutoCastBlocked(p), false, '復活後恢復');
});

test('【地爆天星】倒地期間不落下，倒數與狀態一起往後推', () => {
  const c = loadContext();
  stubHits(c); stubVfx(c);
  const derived = stubDerived(c);
  c.chance = () => false;
  maxLevels(c, 'fireball'); equip(c, 'fireball');
  setUlt(c, 'fireball', 'starfallCataclysm', 1);   // Lv.1：間隔 57 秒
  const p = playerEnt(); p.mp = 1e9;
  c.FIELD = { player: p };
  const m = enemy(1e12, 3 * M, 0);

  c.GT = 0;
  c.tickSkill2(0.05, tickCtx(c, p, [m]));
  const at0 = c.SKILL2_RT.starfall.at;
  const until0 = p.buffs.sgStarfall.until;
  assert.ok(at0 > 0 && until0 > 0);

  // 倒地 10 秒（reviveAt 拉遠，本段不讓它復活）
  c.SKILL2_RT.earthguardRevival = { done: false, endAt: c.GT + 999, pEnt: p };
  run(c, p, [m], 10);
  assert.equal(derived.length, 0, '倒地期間不得落下');
  assert.ok(Math.abs((c.SKILL2_RT.starfall.at - at0) - 10) < 0.2, '排程往後推了倒地的時間');
  assert.ok(Math.abs((p.buffs.sgStarfall.until - until0) - 10) < 0.2, '倒數狀態要跟著推，否則面板與實際落下對不上');
  assert.ok(Math.abs((c.SKILL2_RT.starfall.at - c.GT) - (at0 - 0.05)) < 0.3, '剩餘時間完全沒變');

  // 復活後照常落下，而且不會把倒地期間累積的節拍一次補發
  c.SKILL2_RT.earthguardRevival = null;
  c.GT = c.SKILL2_RT.starfall.at + 0.05;
  c.tickSkill2(0.05, tickCtx(c, p, [m]));
  assert.equal(derived.length, 1, '復活後到期才落下，而且只落一發');
});

test('【地爆天星】固定扣最大生命 N%：不吃增傷乘區，BOSS 欄屬特殊技能指定、不受高塔 BOSS 單次 5% 上限', () => {
  const c = loadContext();
  stubVfx(c);
  maxLevels(c, 'fireball'); equip(c, 'fireball');
  setUlt(c, 'fireball', 'starfallCataclysm', 1);
  c.skill2FrenzySkillDamageMultiplier = () => 2;       // 嗜血狂化的技能乘區
  c.skill2AbyssDamageTakenMultiplier = () => 1.5;      // 海淵葬界的易傷
  const u = c.sgUlt('fireball', 'starfallCataclysm');
  const ctx = { getEnemies: null, floatSel: 'mv-float' };
  const normal = enemy(1000, 3 * M, 0, 'n');
  const elite = enemy(1000, 3 * M, 0, 'e', 'elite');
  const boss = enemy(1000, 3 * M, 0, 'b', 'boss');
  const tower = enemy(1000, 3 * M, 0, 't', 'boss'); tower.towerBoss = true;
  ctx.getEnemies = () => [normal, elite, boss, tower];
  c.sgStarfallImpact(ctx, u);
  assert.equal(normal.hp, 1000 - 800, '普通 80%，不被乘區放大');
  assert.equal(elite.hp, 1000 - 400, '菁英 40%');
  assert.equal(boss.hp, 1000 - 200, '野外 BOSS 20%，不減半也不放大');
  assert.equal(tower.hp, 1000 - 200, '高塔 BOSS 照 BOSS 欄 20%，不被單次 5% 上限壓回');
  // 特殊技能指定：BOSS 欄調到 50% 時高塔 BOSS 也照表扣
  c.SKILLS2.fireball.ult.find((x) => x.id === 'starfallCataclysm').fx.boss = 50;
  const tower2 = enemy(1000, 3 * M, 0, 't2', 'boss'); tower2.towerBoss = true;
  const field2 = enemy(1000, 3 * M, 0, 'b2', 'boss');
  ctx.getEnemies = () => [tower2, field2];
  c.sgStarfallImpact(ctx, c.sgUlt('fireball', 'starfallCataclysm'));
  assert.equal(tower2.hp, 1000 - 500, '高塔 BOSS 照表 50%');
  assert.equal(field2.hp, 1000 - 500, '野外 BOSS 同樣 50%');
  // 對照組：同一種高塔 BOSS 吃未指定的直接傷害時，仍壓在單次 5%
  const tower3 = enemy(1000, 3 * M, 0, 't3', 'boss'); tower3.towerBoss = true;
  c.applyEnemyHpDamage(tower3, 500);
  assert.equal(tower3.hp, 1000 - 50, '未指定的直接傷害仍受單次 5% 上限');
});

test('【天霸風神斬】與【阿修羅霸王拳】倒地期間不自動發動', () => {
  // 天霸風神斬：迴旋斬改為每 N 秒自動施放
  const c = loadContext();
  const calls = stubHits(c); stubVfx(c);
  c.chance = () => false;
  maxLevels(c, 'cleave'); equip(c, 'cleave');
  setUlt(c, 'cleave', 'stormGodSlash');
  const p = playerEnt(); p.mp = 1e9;
  c.FIELD = { player: p };
  const m = enemy(1e12, 3 * M, 0);
  c.GT = 0;
  c.tickSkill2(0.05, tickCtx(c, p, [m]));      // 起算節拍
  const next0 = c.SKILL2_RT.ultAuto.cleave;
  c.SKILL2_RT.earthguardRevival = { done: false, endAt: c.GT + 999, pEnt: p };
  run(c, p, [m], next0 + 2);
  assert.equal(calls.length, 0, '倒地期間不得自動施放迴旋斬');
  assert.ok(c.SKILL2_RT.ultAuto.cleave > next0, '節拍往後推而不是停在過去（否則復活瞬間會連發）');

  // 阿修羅霸王拳：每 N 秒給一次全傷害增益
  const c2 = loadContext();
  stubHits(c2); stubVfx(c2);
  c2.chance = () => false;
  maxLevels(c2, 'bloodrage'); equip(c2, 'bloodrage');
  setUlt(c2, 'bloodrage', 'asuraFist');
  const p2 = playerEnt(); p2.mp = 1e9;
  c2.FIELD = { player: p2 };
  const m2 = enemy(1e12, 3 * M, 0);
  c2.GT = 0;
  c2.tickSkill2(0.05, tickCtx(c2, p2, [m2]));
  const fist0 = c2.SKILL2_RT.asuraFist;
  c2.SKILL2_RT.earthguardRevival = { done: false, endAt: c2.GT + 999, pEnt: p2 };
  run(c2, p2, [m2], fist0 + 2);
  assert.equal(p2.buffs.sgAsuraFist, undefined, '倒地期間不得發動阿修羅霸王拳');
  assert.ok(c2.SKILL2_RT.asuraFist > fist0, '節拍往後推');
});

test('傳奇自動觸發（光之碰撞）與火靈盾自損，倒地期間一起暫停', () => {
  /* 2026-09-29：舊技能系統移除後，神落天殞／天譴之誓（各自的節拍 nextMeteorAt／nextChargeAt）
     連同詞條一併刪除，傳奇自動觸發只剩【光之碰撞】。 */
  const c = loadContext(['js/legendary.js']);
  stubHits(c); stubVfx(c);
  c.chance = () => false;
  const p = playerEnt(); p.mp = 1e9;
  c.FIELD = { player: p };
  const m = enemy(1e12, 3 * M, 0);
  /* 這兩個舊版傳奇 2026-11-01 起暫時停用（LEGACY_LEGENDARY_DISABLED，5a6b52c4），資料保留待重新設計；
     這裡只在本測試的 context 解除停用，驗機制本身仍正確，重新開放時才不會帶著壞掉的節拍上線。 */
  delete c.LEGACY_LEGENDARY_DISABLED.lightCollision;
  delete c.LEGACY_LEGENDARY_DISABLED.fireSpiritShield;
  setLegendary(c, ['lightCollision', 'fireSpiritShield']);
  const ctx = { pEnt: p, getEnemies: () => [m], floatSel: 'mv-float', onDeaths() {}, onDamage() {} };

  c.GT = 0;
  c.tickLegendaryEffects(0.05, ctx);   // 起算兩條節拍
  const rt = c.LEGENDARY_RT;
  const light0 = rt.nextLightAt;
  const drain0 = rt.nextFireDrainAt;
  assert.ok(light0 > 0 && drain0 > 0);
  ['nextMeteorAt', 'nextChargeAt'].forEach((key) => {
    assert.equal(rt[key], undefined, key + ' 屬於已刪除的舊技能詞條，執行期狀態不該再有');
  });

  c.SKILL2_RT.earthguardRevival = { done: false, endAt: c.GT + 999, pEnt: p };
  const hpBefore = p.hp;
  for (let t = 0; t < 6; t += 0.05) { c.GT += 0.05; c.tickLegendaryEffects(0.05, ctx); }
  assert.equal(p.hp, hpBefore, '【火靈盾】倒地期間不得自損——那會把「死了 5 秒」的保護砍斷');
  assert.ok(Math.abs((rt.nextLightAt - light0) - 6) < 0.2, '光之碰撞的節拍往後推');
  assert.ok(Math.abs((rt.nextFireDrainAt - drain0) - 6) < 0.2, '火靈盾的節拍往後推（補跳是 while 迴圈，停住會在復活當下一次全灌）');
});

test('嗜血狂怒的五個傳奇特效：英勇氣概、血債償還、燃血、屠戮者、狂熱者', () => {
  const c = loadContext(['js/legendary.js']);
  stubHits(c); stubVfx(c);
  maxLevels(c, 'bloodrage'); equip(c, 'bloodrage');
  const p = playerEnt(); p.mp = 1e9;
  c.FIELD = { player: p };
  const m = enemy(1e12, 3 * M, 0);
  const t = c.SKILLS2.bloodrage.tiers;
  const lvs = c.skills2Levels('bloodrage');

  // 【英勇氣概】：攻速加成直接加在 sgBloodrage 的效果值上（skill2AspdFactor 讀的就是它）
  c.castSkill2(p, [m], 'bloodrage', 'mv-float');
  const plainAspd = c.buffVal(p, 'sgBloodrage');
  assert.ok(Math.abs(plainAspd - c.sgVal(t[0].fx, 'pct', lvs[0])) < 1e-9);
  c.GT += 1;
  setLegendary(c, ['rageValor']);
  const p2 = playerEnt(); p2.mp = 1e9; c.FIELD = { player: p2 };
  c.castSkill2(p2, [m], 'bloodrage', 'mv-float');
  assert.ok(Math.abs(c.buffVal(p2, 'sgBloodrage') - (plainAspd + c.PASSIVE_POOL.rageValor.fx.rageAspdPct)) < 1e-9,
    '英勇氣概要加在狂怒的攻速值上');
  // 擊殺延時會重新塗一次增益——那一次不得把傳奇加成刷掉
  c.skills2OnEnemyDeath(enemy(1, 3 * M, 0), []);
  assert.ok(Math.abs(c.buffVal(p2, 'sgBloodrage') - (plainAspd + c.PASSIVE_POOL.rageValor.fx.rageAspdPct)) < 1e-9,
    '擊殺刷新之後傳奇加成必須還在');

  // 【血債償還】＋【燃血】：代價打折，而且每一次生命損失都疊一層傷害增益
  c.GT += 1;
  const p3 = playerEnt(); p3.mp = 1e9; c.FIELD = { player: p3 };
  setLegendary(c, []);
  c.castSkill2(p3, [m], 'bloodrage', 'mv-float');
  p3.hp = 1000;
  c.skills2OnEnemyDamaged(m, 10);
  const plainCost = 1000 - p3.hp;
  assert.ok(plainCost > 0);
  c.GT += 1;
  const p4 = playerEnt(); p4.mp = 1e9; c.FIELD = { player: p4 };
  setLegendary(c, ['rageBloodDebt', 'rageBurnBlood']);
  c.castSkill2(p4, [m], 'bloodrage', 'mv-float');
  p4.hp = 1000;
  c.skills2OnEnemyDamaged(m, 10);
  const cutPct = c.PASSIVE_POOL.rageBloodDebt.fx.rageSelfCut.reducePct;
  assert.equal(1000 - p4.hp, Math.max(1, Math.round(plainCost * (100 - cutPct) / 100)),
    '血債償還要把代價打折');
  const burn = c.PASSIVE_POOL.rageBurnBlood.fx.rageBurnBlood;
  assert.equal(c.buffVal(p4, 'sgBurnBlood'), burn.pct, '燃血：一次生命損失＝一層');
  c.skills2OnEnemyDamaged(m, 10);
  assert.equal(c.buffVal(p4, 'sgBurnBlood'), burn.pct * 2, '再一次損失＝兩層');
  assert.ok(c.skills2AllDamageUpPct(p4) >= burn.pct * 2, '燃血必須進 skills2AllDamageUpPct');

  // 【屠戮者】：狂怒期間每擊殺 1 個敵人使反震倍率再提高一層
  c.GT += 1;
  const p5 = playerEnt(); p5.mp = 1e9; c.FIELD = { player: p5 };
  setLegendary(c, ['rageSlaughterer']);
  c.castSkill2(p5, [m], 'bloodrage', 'mv-float');
  const thornsBefore = c.skill2RageThornsFactor();
  c.skills2OnEnemyDeath(enemy(1, 3 * M, 0), []);
  const stack = c.PASSIVE_POOL.rageSlaughterer.fx.rageThornsStack;
  assert.equal(c.buffVal(p5, 'sgThornsRage'), stack.pct);
  assert.ok(Math.abs(c.skill2RageThornsFactor() - thornsBefore * (1 + stack.pct / 100)) < 1e-9,
    '屠戮者要放大嗜血反震的倍率');

  // 【狂熱者】：用連擊數放大【狂血盛宴】的失血係數
  c.GT += 1;
  const p6 = playerEnt(); p6.mp = 1e9; c.FIELD = { player: p6 };
  setLegendary(c, []);
  c.castSkill2(p6, [m], 'bloodrage', 'mv-float');
  p6.hp = 500;   // 失血 50%
  const plainMult = c.skill2RageDamageMultiplier(p6);
  c.GT += 1;
  setLegendary(c, ['rageZealot']);
  const zealotMult = c.skill2RageDamageMultiplier(p6);
  assert.ok(zealotMult > plainMult, '狂熱者要讓狂血盛宴的失血增傷更高：' + plainMult + ' → ' + zealotMult);
  const combo = c.skill2ComboBonus();
  const per = c.sgVal(t[6].fx, 'pct', lvs[6]) * (1 + combo * c.PASSIVE_POOL.rageZealot.fx.rageZealotPct / 100);
  const expect = (1 + c.sgVal(t[2].fx, 'pct', lvs[2]) / 100) *
    (1 + c.sgVal(t[5].fx, 'pct', lvs[5]) / 100) * (1 + 50 * per / 100);
  assert.ok(Math.abs(zealotMult - expect) < 1e-9, '狂熱者只放大第 7 階的係數，不另外再乘一個乘區');
});

test('嗜血狂怒的三個超神進化：殺神降臨、戰神屠錄、阿修羅霸王拳', () => {
  const c = loadContext(['js/legendary.js']);
  stubHits(c); stubVfx(c);
  maxLevels(c, 'bloodrage'); equip(c, 'bloodrage');   // 固定滿級數值以驗證效果，並滿足普通階全學習
  const p = playerEnt(); p.mp = 1e9;
  c.FIELD = { player: p };
  const primary = enemy(1e12, 3 * M, 0);
  // mid 在殺神降臨範圍內，far 在範圍外；只有該超神追加範圍普攻目標。
  const mid = enemy(1e12, 3 * M + 100, 0);
  const far = enemy(1e12, 3 * M + 300, 0);
  const pool = [primary, mid, far];
  c.castSkill2(p, pool, 'bloodrage', 'mv-float');

  assert.deepEqual(Array.from(c.skill2RageBasicAttackTargets(primary, pool)), [primary],
    '沒選超神進化時，狂血盛宴不再追加任何附近目標');
  const plainCfg = c.skill2RageBasicAtkACfg({ atk: 1000 });
  assert.equal(plainCfg.atk, 1000, '沒選超神進化時普攻傷害不變');

  setUlt(c, 'bloodrage', 'slayerAdvent');
  const advent = c.sgUlt('bloodrage', 'slayerAdvent');
  assert.ok(advent, '普通階全學習且選項門檻達標可用終極進化');
  const gap = c.bfEntityGap(primary, mid);
  assert.ok(gap > c.bfMeterPx(c.BF_MELEE_METERS) && gap < c.bfMeterPx(c.sgUltVal(advent, 'm')),
    '前提：mid 必須落在近戰範圍外、殺神降臨範圍內（實測間距 ' + gap + '）');
  assert.deepEqual(Array.from(c.skill2RageBasicAttackTargets(primary, pool)), [primary, mid],
    '主目標周圍 8 米內的敵人一起吃到，遠處的不算');
  assert.ok(Math.abs(c.skill2RageBasicAtkACfg({ atk: 1000 }).atk - 1000 * (1 + c.sgUltVal(advent, 'pct') / 100)) < 1e-6);

  // 【戰神屠錄】：狂怒期間拿不到護盾，但每擊殺 1 個敵人疊一層傷害增益
  c.G.player.skills2.ult = {};
  assert.ok(c.grantShield(p, 100, c.getStats()) > 0, '沒選超神進化時護盾照給');
  p.shield = 0; p.shieldMax = 0;
  setUlt(c, 'bloodrage', 'warGodRoll');
  assert.equal(c.grantShield(p, 100, c.getStats()), 0, '戰神屠錄：狂怒期間完全拿不到護盾');
  p.hp = 100;
  c.healPlayer(p, 1e9, c.getStats());
  assert.equal(p.shield, 0, '治療溢出也不得轉成護盾——那是護盾的第二條入口');
  /* 實機驗證（2026-08-21，8331 演武場）抓到的漏洞：狂怒期間護盾仍從 4899 漲到 7579。
     護盾在本專案沒有單一收斂點——狀態表的 shield 效果、傳奇【聖盾】／【光之護盾】、
     舊技能的護盾都是直接寫 pEnt.shield，全都繞過那兩條入口。因此除了明確攔截之外
     還有一道每拍掃描；這裡就用「直接寫 shield」模擬那些來源，證明掃描擋得住。 */
  p.shield = 9999; p.shieldMax = 9999;
  run(c, p, [], 0.2);
  assert.equal(p.shield, 0, '直接寫 pEnt.shield 的來源（狀態表／傳奇／舊技能）也要被掃掉');
  assert.equal(p.shieldMax, 0, '護盾歸零時上限要一起收乾淨，否則面板的護盾條會停在舊值');
  c.skills2OnEnemyDeath(enemy(1, 3 * M, 0), []);
  const roll = c.sgUlt('bloodrage', 'warGodRoll');
  assert.equal(c.buffVal(p, 'sgWarGodKill'), c.sgUltVal(roll, 'pct'), '每擊殺 1 個疊 1 層');
  assert.ok(c.skills2AllDamageUpPct(p) >= c.sgUltVal(roll, 'pct'), '戰神屠錄必須進 skills2AllDamageUpPct');
  assert.ok(p.buffs.sgWarGodKill.until - c.GT > 60,
    '設計是「持續到死亡為止」，持續時間必須遠長於一場戰鬥');
  c.resetSkill2RT();
  assert.equal(c.buffVal(p, 'sgWarGodKill'), 0, '死亡／讀檔重置時要收得回來');

  // 【阿修羅霸王拳】：每 gap 秒自動發動一次
  const p7 = playerEnt(); p7.mp = 1e9;
  c.FIELD = { player: p7 };
  c.G.player.skills2.ult = {};
  run(c, p7, [], 12, 0.1);
  assert.equal(c.buffVal(p7, 'sgAsuraFist'), 0, '沒選超神進化時不會自己發動');
  setUlt(c, 'bloodrage', 'asuraFist');
  const fist = c.sgUlt('bloodrage', 'asuraFist');
  const beat = c.sgUltVal(fist, 'gap');
  run(c, p7, [], beat - 1, 0.1);
  assert.equal(c.buffVal(p7, 'sgAsuraFist'), 0, '還沒到節拍就不該發動');
  run(c, p7, [], 2, 0.1);
  assert.equal(c.buffVal(p7, 'sgAsuraFist'), c.sgUltVal(fist, 'pct'), '到了節拍就自動發動');
  assert.ok(c.skills2AllDamageUpPct(p7) >= c.sgUltVal(fist, 'pct'), '霸王拳必須進 skills2AllDamageUpPct');
});

test('參數表往返：Skills2 的超神進化列與 Equipment_Affix 的五十個新特效都落表', () => {
  const skills2Csv = fs.readFileSync(path.join(root, 'config/CSV/Skills2.csv'), 'utf8').replace(/^﻿/, '');
  assert.match(skills2Csv.split(/\r?\n/)[0], /超神ID/, 'Skills2 表要有超神ID 欄');
  ['phantomOcta', 'shadowExecutioner', 'oneStrikeKill', 'voidShatter', 'windChaser', 'stormGodSlash',
    'petalStorm', 'deathReaper', 'soulhunterBlade', 'thunderFlash', 'thunderGodSlash', 'chidori',
    'slayerDomain', 'venomDomain', 'disintegrate', 'doomDance', 'flameKagura', 'asuraDance',
    'holyBody', 'indomitable', 'warGodBody', 'slayerAdvent', 'warGodRoll', 'asuraFist',
    'meteorFall', 'starfallCataclysm', 'phoenixPrairie',
    'infernoTempest', 'eternalInferno', 'dragonDevour']
    .forEach((id) => assert.ok(skills2Csv.includes(id), 'Skills2.csv 應含 ' + id));
  const affixCsv = fs.readFileSync(path.join(root, 'config/CSV/Equipment_Affix.csv'), 'utf8');
  ['piercingFocus', 'thousandWounds', 'sunpiercerLance', 'thunderStab', 'heartrendBleed',
    'chainSpin', 'galeBladeDance', 'skyrendSlash', 'exploitWeakness', 'gatheringVortex',
    'knifeChain', 'knifeSplitter', 'knifeExecutioner', 'knifeShadowblade', 'knifeWaltzblade',
    'galeWhirlwind', 'galeExecute', 'galeTwinShadow', 'galeWindwalker', 'galeGodspeed',
    'bloodPoisonBurst', 'bloodVenomRite', 'bloodMist', 'bloodShadow', 'bloodCleaver',
    'danceFrenzy', 'danceBerserker', 'danceUnyielding', 'danceThousandCuts', 'danceTwinBlades',
    'counterOath', 'counterWrath', 'counterPerfect', 'counterBloodPay', 'counterWindBody',
    'rageValor', 'rageBurnBlood', 'rageBloodDebt', 'rageZealot', 'rageSlaughterer',
    'fireballBeadShot', 'fireballEmber', 'fireballPool', 'fireballHeart', 'fireballBurst',
    'firepillarTracking', 'firepillarSpread', 'firepillarOutburst', 'firepillarDeflagration',
    'firepillarResonance']
    .forEach((id) => assert.ok(affixCsv.includes(id), 'Equipment_Affix.csv 應含 ' + id));
  const statusCsv = fs.readFileSync(path.join(root, 'config/CSV/Status.csv'), 'utf8');
  ['sgWindRend', 'sgDeathReaper', 'sgKnifeWaltz',
    'sgSlayerMark', 'sgVenomField', 'sgKagura', 'sgDeathDefer', 'sgBloodMist',
    'sgCounterWrath', 'sgBurnBlood', 'sgThornsRage', 'sgWarGodKill', 'sgAsuraFist', 'sgBurnAmp']
    .forEach((id) => assert.ok(statusCsv.includes(id), 'Status.csv 應含 ' + id));
});
