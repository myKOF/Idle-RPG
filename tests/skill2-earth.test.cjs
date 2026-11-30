const table = require('./helpers/skill-table.cjs');
/* 新版主動技能第五批：地系三群組（2026-08-17，js/skills2.js）
   守住設計文檔「技能」頁籤〈魔法〉區塊新增的三個群組與其註記：
     岩甲術  rockarmor  ─ 護盾爆發；第 4 階＝主動型被動（裝配即生效），
                          第 3、5、6、7 階綁岩甲護盾（使用者決策 2026-08-17）
     泥沼術  mire       ─ 地板場域；本體不造成傷害，只給緩速／中毒／熔岩三種 debuff
     大地守護 earthguard ─ 主動型被動；七階全是掛在既有收斂點上的乘區與攔截
   以及文檔上方新增的兩段注釋：
     - 屬性用語（地屬性＝地系傷害、毒屬性＝毒性傷害…）
     - buff 規則（重上／疊加／取代 → 狀態表 stack 欄） */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');

function loadContext(mp = 10000) {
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
  context.G = { player: { level: 1000, reincarnations: 0, gold: 0, skills2: { levels: {} }, loadout: [] },
    stage: { current: 1 }, tower: { highest: 0 } };
  // 魔法技能要看得到魔攻：物攻與魔攻刻意給不同值，才能驗出「吃的是哪一個」
  context.getStats = () => ({
    atk: 1000, matk: 500, hp: 1000, mp, level: 10, aspd: 2, cdr: 0,
    critRate: 0, critDmg: 150, hit: 100, tenacity: 0, shieldEff: 0,
    passives: {}, elemAtk: null, elemDmgPct: 0, elemDmgUp: {},
    eliteDmg: 0, bossDmg: 0, normalDmg: 0, totalDmgPct: 0, dmgVsElem: null,
    aoeDmg: 0, globalDmgRed: 0,
    resist: { ctrl: 0 }, def: 0, mdef: 0, evasion: 0, blockRate: 0, blockDmgRed: 0, ccRed: 0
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
function playerEnt(mp = 10000) {
  return { hp: 1000, mp, shield: 0, shieldMax: 0, skillCds: {}, buffs: {}, dots: [], effects: {}, _lockTarget: null };
}
function cast(context, p, targets, gid, floatSel) {
  const result = context.castSkill2(p, targets, gid, floatSel);
  assert.ok(result, gid + ' 必須真正施放，不能把法力不足誤認成效果失效');
  return result;
}
function magicShieldExample(c) {
  // 固定百分比例子驗公式，與下方逐級讀正式CSV的配置接線測試分開。
  Object.assign(c.SKILLS2.earthguard.tiers[4].fx, { pct: 50, pctPer: 0, manaRed: 50, manaRedPer: 0 });
}
function stubHits(c, opts) {
  const calls = [];
  c.resolveHit = function (attacker, defender, aCfg) {
    calls.push({ ent: defender, aCfg: aCfg });
    const dmg = (opts && opts.dmg) || 100;
    defender.hp = Math.max(0, defender.hp - dmg);
    return { dmg, crit: false, miss: false, blocked: false, killed: defender.hp <= 0 };
  };
  c.applySkillFinalDamageMultiplier = function () {};
  return calls;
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
function equip(c, gid) { c.G.player.loadout = ['sg:' + gid]; }
/* Lv.1 已含 1 級升級效果，追加次數類（add）在 Lv.1 就帶小數並以機率觸發；
   凡是驗「幾攤／幾次」的測試都先關掉那一擲。0＝必中、0.999＝必不中。 */
function forceRolls(c, value) { c.Math.random = () => value; }

const M = 10; // 1 米 = 10 個系統距離單位（bfMeterPx）

/* ===========================================================================
   0) 定義表與文檔注釋
   =========================================================================== */

test('三個新群組都在表上：地系、魔法傷害，且大地守護是主動型被動（無冷卻無耗魔）', () => {
  const c = loadContext();
  ['rockarmor', 'mire', 'earthguard'].forEach((gid) => {
    const g = c.SKILLS2[gid];
    assert.ok(g, gid + ' 不在 SKILLS2');
    assert.equal(g.dmgType, 'magic', gid + ' 應為魔法傷害');
    assert.equal(g.elem, 'earth', gid + ' 應為地屬性');
    assert.equal(g.tiers.length, c.SG_TIER_COUNT);
  });
  assert.equal(c.skills2IsPassive('earthguard'), true, '大地守護＝主動式被動技');
  assert.equal(c.SKILLS2.earthguard.cd, 0);
  assert.equal(c.SKILLS2.earthguard.cost, table.number('earthguard', 1, '施法消耗'));
  assert.equal(c.skills2ManaCost('earthguard'), 0, '被動技能的實際施放消耗為零');
  const magicShieldFx = c.SKILLS2.earthguard.tiers[4].fx;
  const shieldSource = JSON.parse(table.row('earthguard', 5)['效果參數(JSON)']);
  assert.equal(magicShieldFx.pct, shieldSource.pct);
  assert.equal(magicShieldFx.pctPer, shieldSource.pctPer);
  assert.equal(magicShieldFx.manaRed, shieldSource.manaRed);
  assert.equal(magicShieldFx.manaRedPer, shieldSource.manaRedPer,
    '魔法盾同時升級承傷與法力減耗');
  assert.ok(c.describeSkill2Tier('earthguard', 4, 1).includes(table.fx('earthguard', 5, 'pct', 1) + '%'));
  assert.ok(c.describeSkill2Tier('earthguard', 4, 10).includes('法力消耗降低 ' + table.fx('earthguard', 5, 'manaRed', 10) + '%'));
  assert.equal(c.skills2IsPassive('rockarmor'), false, '岩甲術是主動技（只有第 4 階是被動階）');
  assert.equal(c.skills2IsPassive('mire'), false);
});

test('說明模板採用文檔上方的屬性用語（地系／毒性／火焰傷害）', () => {
  const c = loadContext();
  const descs = ['rockarmor', 'mire', 'earthguard']
    .map((gid) => c.SKILLS2[gid].tiers.map((t) => t.desc).join('\n')).join('\n');
  assert.match(descs, /地系傷害/, '土/地屬性一律稱「地系傷害」');
  assert.match(descs, /毒性傷害/, '毒屬性一律稱「毒性傷害」');
  assert.match(descs, /火焰傷害/, '火屬性一律稱「火焰傷害」');
  assert.ok(!/地屬性傷害|毒屬性傷害|土系傷害/.test(descs), '不得混用舊用語');
});

test('新增狀態的疊加規則對得上文檔的「重上／取代」（後蓋前並重新計時）', () => {
  const c = loadContext();
  ['sgRockArmor', 'sgRockAmp', 'sgMire', 'sgMirePoison', 'sgMireLava'].forEach((sid) => {
    assert.ok(c.STATUS[sid], sid + ' 不在狀態表');
    assert.equal(c.STATUS[sid].stack, 'refresh', sid + ' 應為後蓋前並重新計時');
  });
  assert.equal(c.STATUS.sgMire.kind, 'debuff');
  assert.equal(c.STATUS.sgMirePoison.elem, 'poison');
  assert.equal(c.STATUS.sgMireLava.elem, 'fire');
});

/* ===========================================================================
   1) 岩甲術
   =========================================================================== */

test('岩甲術：施放給自己護盾（第 1＋2 階累加），並開啟岩甲期間', () => {
  const c = loadContext();
  stubHits(c);
  const p = playerEnt();
  const m = enemy(1e9, 10 * M, 0);
  setLevels(c, 'rockarmor', [1, 1, 0, 0, 0, 0, 0]);

  assert.ok(cast(c, p, [m], 'rockarmor', 'mv-float'), '應可施放');
  const expected = 1000 * (table.fx('rockarmor', 1, 'pct', 1) + table.fx('rockarmor', 2, 'pct', 1)) / 100;
  assert.equal(Math.round(p.shield), expected);
  assert.ok(c.SKILL2_RT.rock && c.SKILL2_RT.rock.until > c.GT, '岩甲期間應開啟');
  assert.equal(c.SKILL2_RT.rock.base, expected, 'T6/T7 的分母＝施放當下的護盾總量');
  assert.ok(c.buffVal(p, 'sgRockArmor') > 0, '應掛上岩甲標記（UI 投影）');
});

test('岩甲尖刺（T3）：岩甲期間才反擊，且走地屬性魔法傷害管線', () => {
  const c = loadContext();
  const calls = stubHits(c);
  const p = playerEnt();
  const m = enemy(1e9, 5 * M, 0);
  // 階層是循序解鎖的：要驗第 3 階，前兩階必須都至少 Lv.1
  setLevels(c, 'rockarmor', [1, 1, 1, 0, 0, 0, 0]);

  // 沒放技能：不觸發
  c.skills2OnPlayerDamaged(m, p, 100, false, { absorbed: 0 }, 'pv-float');
  assert.equal(calls.length, 0, '沒有岩甲護盾就不該有尖刺');

  cast(c, p, [m], 'rockarmor', 'mv-float');
  c.skills2OnPlayerDamaged(m, p, 100, false, { absorbed: 0 }, 'pv-float');
  assert.equal(calls.length, 1, '岩甲期間受擊應反擊一次');
  assert.equal(calls[0].ent, m, '反擊的是攻擊者');
  assert.equal(calls[0].aCfg.dmgType, 'magic');
  assert.equal(calls[0].aCfg.skillElem, 'earth', '土系傷害＝地屬性，吃地屬性加成與敵人地抗');
  assert.equal(Math.round(calls[0].aCfg.atk), 55, '最大生命 1000 的 5.5%');
});

test('護盾增幅（T4）：主動型被動——裝配才生效，且對護盾效率乘算', () => {
  const c = loadContext();
  setLevels(c, 'rockarmor', [1, 1, 1, 1, 0, 0, 0]);
  assert.equal(c.skill2ShieldEffFactor(), 1, '沒裝配就不生效');
  equip(c, 'rockarmor');
  assert.ok(Math.abs(c.skill2ShieldEffFactor() - 1.165) < 1e-9, '裝配後 ×1.165');
  // 不必先放技能：這一階是「主動型被動」，與其餘綁護盾的階不同
  assert.equal(c.SKILL2_RT.rock, null);
  assert.ok(Math.abs(c.skill2ShieldEffFactor() - 1.165) < 1e-9);
});

test('護盾增幅只增幅生命護盾；岩甲保留裝備與天賦效率，且不修改共用屬性', () => {
  const c = loadContext();
  c.G.player.level = 650;
  c.G.player.skills = {};
  c.G.equipment = c.SLOT_LIST.reduce((eq, slot) => { eq[slot] = null; return eq; }, {});
  c.G.equipment.helmet = { affixes: [{ key: 'shieldEff', val: 100 }], sockets: [] };
  c.itemEnchants = () => [];
  c.talentStatBonuses = () => ({ shieldEff: 10 });
  setLevels(c, 'rockarmor', [1, 1, 1, 1, 0, 0, 0]);
  equip(c, 'rockarmor');
  assert.match(c.describeSkill2Tier('rockarmor', 3, 1), /生命護盾效率.*不影響岩甲護盾本身/);
  const st = Object.assign(c.computeStats(), { hp: 1000, mp: 10000 });
  assert.ok(Math.abs(st.shieldEff - 139.8) < 1e-9, '面板生命護盾效率保留T4乘區');
  c.getStats = () => st;
  const events = [];
  c.floatPlayerEvent = (target, text, kind) => events.push({ target, text, kind });
  const p = playerEnt(); p.mp = st.mp;
  assert.ok(cast(c, p, [enemy(1e9, 10, 0)], 'rockarmor', 'mv-float'));
  const rockPct = table.fx('rockarmor', 1, 'pct', 1) + table.fx('rockarmor', 2, 'pct', 1);
  assert.ok(Math.abs(p.shield - 1000 * rockPct / 100 * 2.2) < 1e-9, '表定岩甲比例 × 裝備／天賦效率，不含T4');
  assert.equal(p.shieldMax, p.shield, '血條上限採實得岩甲量');
  assert.equal(c.SKILL2_RT.rock.base, p.shield);
  assert.ok(events.some(e => e.kind === 'shield' && e.text === '🪨+' + c.fmt(p.shield)), '浮字採實得岩甲量');
  assert.ok(Math.abs(st.shieldEff - 139.8) < 1e-9, '岩甲不得回寫共用效率');
  const life = playerEnt();
  assert.ok(Math.abs(c.grantShield(life, 100, st) - 239.8) < 1e-9, '生命護盾仍吃完整增幅');
  const overflow = playerEnt();
  c.healPlayer(overflow, 1e8, st);
  assert.ok(Math.abs(overflow.shield - 239.8) < 1e-9, '治療轉盾上限仍吃完整增幅');
  setLevels(c, 'rockarmor', [1, 1, 1, 0, 0, 0, 0]);
  const unamplified = Object.assign(c.computeStats(), { hp: 1000, mp: 10000 });
  c.getStats = () => unamplified;
  assert.ok(Math.abs(c.grantShield(playerEnt(), 100, unamplified) - 220) < 1e-9, '移除T4後生命護盾回到原效率');
  const withoutT4 = playerEnt(); withoutT4.mp = unamplified.mp;
  assert.ok(cast(c, withoutT4, [enemy(1e9, 10, 0)], 'rockarmor', 'mv-float'));
  assert.ok(Math.abs(withoutT4.shield - p.shield) < 1e-9, '有無T4不影響岩甲本身');
});

test('岩之再生：實際受擊純扣盾不補盾，純扣血與打穿只依生命損失補盾', () => {
  for (const initialShield of [300, 0, 50]) {
    const c = loadContext();
    c.Math.random = () => 0.5;
    c.chance = pct => pct >= 100;
    const p = playerEnt(); p.shield = initialShield; p.shieldMax = initialShield;
    const m = enemy(1e9, 10, 0);
    setLevels(c, 'rockarmor', [1, 1, 1, 1, 1, 0, 0]);
    equip(c, 'rockarmor');
    c.SKILL2_RT.rock = { until: 10, pEnt: p, base: 550, amp: 0 };
    c.monsterAtkCfg = () => ({ atk: 100, dmgType: 'phys', level: 1, hit: 100, critRate: 0 });
    c.playerDefCfg = () => ({ isPlayer: true, maxHp: 1000, def: 0, mdef: 0, dodge: 0,
      pRes: 0, mRes: 0, resist: {} });
    c.floatPlayerEvent = () => {};
    const hpBefore = p.hp;
    const result = c.doMonsterAttack(m, p, 'pv-float');
    const hpLoss = hpBefore - p.hp;
    assert.equal(result.absorbed, Math.min(initialShield, result.dmg));
    if (initialShield === 300) assert.equal(hpLoss, 0, '護盾完全吸收時不扣血');
    else assert.ok(hpLoss > 0, '確實測到生命損失');
    const regen = p.shield - (initialShield - result.absorbed);
    assert.ok(Math.abs(regen - hpLoss * 0.55) < 1e-9, `補盾只計實際生命損失，不計護盾吸收：${JSON.stringify({ initialShield, hpLoss, regen, result })}`);
  }
});

test('岩之再生（T5）：岩甲期間按配置比例將生命損失轉為護盾', () => {
  const c = loadContext();
  stubHits(c);
  const p = playerEnt();
  const m = enemy(1e9, 5 * M, 0);
  setLevels(c, 'rockarmor', [1, 1, 1, 1, 1, 0, 0]);
  cast(c, p, [m], 'rockarmor', 'mv-float');
  const before = p.shield;
  p.shield = 0;               // 先把護盾清掉，才看得出「換回來多少」
  c.skills2OnPlayerDamaged(m, p, 100, false, { absorbed: 0 }, 'pv-float');
  assert.equal(Math.round(p.shield), Math.round(100 * table.fx('rockarmor', 5, 'pct', 1)), '只按實際生命損失及表定比例轉盾');
  assert.ok(before > 0);
});

test('岩甲增幅（T6）：損失護盾換傷害增幅，並夾在配置層數上限', () => {
  const c = loadContext();
  stubHits(c);
  const p = playerEnt();
  const m = enemy(1e9, 5 * M, 0);
  setLevels(c, 'rockarmor', [1, 1, 1, 1, 1, 1, 0]);
  cast(c, p, [m], 'rockarmor', 'mv-float');

  c.skills2OnPlayerDamaged(m, p, 0, false, { absorbed: 50 }, 'pv-float');
  const base = 1000 * (table.fx('rockarmor', 1, 'pct', 1) + table.fx('rockarmor', 2, 'pct', 1)) / 100;
  const per = table.fx('rockarmor', 6, 'pct', 1);
  assert.ok(Math.abs(c.skill2RockAmpPct(p) - 50 / base * 100 * per) < 1e-9, '以施放當下護盾量為分母');

  c.skills2OnPlayerDamaged(m, p, 0, false, { absorbed: 500 }, 'pv-float');
  assert.ok(Math.abs(c.skill2RockAmpPct(p) - table.fx('rockarmor', 6, 'max', 1) * per) < 1e-9, '達表定層數上限');
});

test('天地逆返（T7）：護盾越低減傷越高；沒放技能時完全不生效', () => {
  const c = loadContext();
  stubHits(c);
  const p = playerEnt();
  const m = enemy(1e9, 5 * M, 0);
  setLevels(c, 'rockarmor', [1, 1, 1, 1, 1, 1, 1]);

  assert.equal(c.skill2DamageTakenMultiplier(p), 1, '沒有岩甲護盾＝不該白拿減傷');

  cast(c, p, [m], 'rockarmor', 'mv-float');
  assert.equal(c.skill2DamageTakenMultiplier(p), 1, '護盾滿的時候沒有額外減傷');
  p.shield = c.SKILL2_RT.rock.base / 2;
  assert.ok(Math.abs(c.skill2DamageTakenMultiplier(p) - 0.835) < 1e-9, '剩一半護盾＝一半的 33%');
  p.shield = 0;
  assert.ok(Math.abs(c.skill2DamageTakenMultiplier(p) - 0.67) < 1e-9, '護盾歸零＝滿額 33%');
});

/* ===========================================================================
   2) 泥沼術
   =========================================================================== */

test('泥沼術：召喚一片方形沼澤，本體不造成任何傷害', () => {
  const c = loadContext();
  const calls = stubHits(c);
  const p = playerEnt();
  const m = enemy(1e9, 5 * M, 0);
  setLevels(c, 'mire', [1, 0, 0, 0, 0, 0, 0]);

  assert.ok(cast(c, p, [m], 'mire', 'mv-float'), '應可施放');
  assert.equal(c.SKILL2_RT.grounds.length, 1);
  const f = c.SKILL2_RT.grounds[0];
  assert.equal(f.kind, 'mire');
  const [length,width]=table.geometry('mire',1,'傷害範圍（米）',1);
  assert.equal(f.length, length * M, '長度依表定傷害範圍');
  assert.equal(f.width, width * M);
  assert.equal(f.hits, 9, 'Lv.1＝4.4 秒 ÷ 0.5 秒節拍 ≒ 9 跳');

  run(c, p, [m], 1);
  assert.equal(calls.length, 0, '泥沼術本體不造成傷害');
});

test('緩速：站在沼澤裡的敵人攻速與移速同時下降；重力泥沼換代成更強的一組', () => {
  const c = loadContext();
  stubHits(c);
  const p = playerEnt();
  const m = enemy(1e9, 5 * M, 0);
  setLevels(c, 'mire', [1, 0, 0, 0, 0, 0, 0]);
  cast(c, p, [m], 'mire', 'mv-float');
  run(c, p, [m], 0.6);

  assert.ok(c.buffVal(m, 'sgMire') > 0, '應掛上泥沼緩速');
  assert.ok(Math.abs(c.skill2MireAspdFactor(m) - 0.5) < 1e-9, '攻速 -50%');
  assert.ok(Math.abs(c.skill2MoveSlowFactor(m) - 0.7) < 1e-9, '移動速度 -30%');
  assert.ok(Math.abs(c.bfEnemySpeedFactor(m) - 0.7) < 1e-9, '逼近速度吃同一個倍率');
  // 舊的 slow 控場是另一套機制，兩者相乘而不是取其一
  assert.ok(Math.abs(c.slowFactor(m) - 0.5) < 1e-9);

  const c2 = loadContext();
  stubHits(c2);
  const p2 = playerEnt();
  const m2 = enemy(1e9, 5 * M, 0);
  setLevels(c2, 'mire', [1, 1, 1, 1, 1, 1, 0]);
  cast(c2, p2, [m2], 'mire', 'mv-float');
  run(c2, p2, [m2], 0.6);
  assert.ok(Math.abs(c2.skill2MireAspdFactor(m2) - 0.25) < 1e-9, '重力泥沼：攻速 -75%');
  assert.ok(Math.abs(c2.skill2MoveSlowFactor(m2) - 0.5) < 1e-9, '重力泥沼：移動速度 -50%');
});

test('泥沼術本體（T1）＋重力泥沼（T6）：受泥沼影響的敵人受到的傷害累加提高', () => {
  const c = loadContext();
  stubHits(c);
  const p = playerEnt();
  p.mp = 10000;
  const m = enemy(1e9, 5 * M, 0);
  setLevels(c, 'mire', [1, 1, 1, 1, 1, 1, 0]);

  assert.equal(c.skill2MireVulnPct(m), 0, '沒踩進沼澤就沒有增傷');
  assert.ok(cast(c, p, [m], 'mire', 'mv-float'));
  run(c, p, [m], 0.6);
  assert.equal(c.skill2MireVulnPct(m), 33, '本體11% + 重力22%；虛弱不再提供易傷');
  const aCfg = c.skill2VulnACfg({ totalDmgPct: 0 }, m);
  assert.equal(aCfg.totalDmgPct, 33, '收斂進同一個 totalDmgPct');
});

test('泥沼範圍說明讀取配置及每級各軸成長，與場域及畫面事件同源', () => {
  const c = loadContext();
  const events = [];
  c.playCombatVfx = event => events.push(event);
  c.enemyEventFloatTarget = ent => ent.name;
  const [length, width] = table.geometry('mire', 1, '傷害範圍（米）', 1);
  assert.ok(c.describeSkill2Tier('mire', 0, 1).includes(`${length}×${width} 米`));
  c.SKILLS2.mire.range = '14*8,2*0.5';
  for (const [lv, expectedLength, expectedWidth] of [[1, 16, 8.5], [5, 24, 10.5]]) {
    setLevels(c, 'mire', [lv, 0, 0, 0, 0, 0, 0]);
    const p = playerEnt();
    const target = enemy(1e9, 50, 0);
    assert.ok(cast(c, p, [target], 'mire', 'mv-float'));
    const field = c.SKILL2_RT.grounds[c.SKILL2_RT.grounds.length - 1];
    assert.equal(field.length, expectedLength * M);
    assert.equal(field.width, expectedWidth * M);
    run(c, p, [target], 0.6);
    const event = events.find(e => e.area && e.area.id === field.vfxId);
    assert.ok(event, '首個作用節拍送出範圍畫面事件');
    assert.equal(event.area.w, field.length);
    assert.equal(event.area.h, field.width);
    assert.ok(c.describeSkill2Tier('mire', 0, lv).includes(`${expectedLength}×${expectedWidth} 米`));
  }
  c.G = undefined;
  assert.match(c.describeSkill2Tier('mire', 0, 5), /24×10.5 米/, '主執行緒無G時仍讀相同範圍');
});

test('泥沼本體易傷與虛弱降攻逐級生效，場外與狀態到期恢復', () => {
  for (let lv = 1; lv <= 10; lv++) {
    const c = loadContext();
    c.Math.random = () => 0.5;
    const p = playerEnt(); p.mp = 10000;
    const target = enemy(1e9, 50, 0);
    const outside = enemy(1e9, 10000, 0);
    target.atk = outside.atk = 1000;
    setLevels(c, 'mire', [lv, lv, 0, 0, 0, 0, 0]);
    assert.ok(cast(c, p, [target, outside], 'mire', 'mv-float'));
    run(c, p, [target, outside], 0.6);
    const vuln = 10 + lv;
    const attack = 1 - (15 + 1.5 * lv) / 100;
    assert.equal(c.skill2MireVulnPct(target), vuln);
    assert.equal(c.skill2MireVulnPct(outside), 0);
    assert.ok(Math.abs(c.monsterAtkCfg(target, 2).atk - 2000 * attack) < 1e-9, '物理攻擊與重擊共用降攻');
    target.magic = true;
    assert.ok(Math.abs(c.monsterAtkCfg(target, 3).atk - 3000 * attack) < 1e-9, '魔法攻擊與技能倍率共用降攻');
    assert.equal(c.monsterAtkCfg(outside, 1).atk, 1000);
    const ownAttack = c.sgAtkCfg(p, c.getStats(), 1000, target, 0, 'fireball');
    assert.equal(ownAttack.totalDmgPct, vuln, '實際技能命中組態採本體易傷');
    const hit = c.resolveHit(p, target, ownAttack, { def: 0, mdef: 0, dodge: 0, pRes: 0, mRes: 0, resist: {} });
    assert.equal(hit.dmg, 1000 + vuln * 10, '實際傷害依易傷提高');
    assert.match(c.describeSkill2Tier('mire', 0, lv), new RegExp(`傷害提高 ${vuln}%`));
    assert.match(c.describeSkill2Tier('mire', 1, lv), new RegExp(`攻擊力降低 ${15 + 1.5 * lv}%`));
    setLevels(c, 'mire', [lv, 0, 0, 0, 0, 0, 0]);
    assert.equal(c.skill2MireVulnPct(target), vuln, '只有第一階也有易傷');
    assert.equal(c.monsterAtkCfg(target, 1).atk, 1000, '未投資虛弱不降攻');
    setLevels(c, 'mire', [lv, lv, 0, 0, 0, 0, 0]);
    target.pos.x = 10000;
    run(c, p, [target, outside], 1.2);
    assert.equal(c.skill2MireVulnPct(target), 0, '離開後原狀態到期，易傷消失');
    assert.equal(c.monsterAtkCfg(target, 1).atk, 1000, '離開後原狀態到期，攻擊力恢復');
  }
});

test('毒沼術（T3）／熔岩沼（T7）：以中毒與燃燒兩個狀態發傷害，且吃魔攻', () => {
  const c = loadContext();
  stubHits(c);
  const p = playerEnt();
  const m = enemy(1e9, 5 * M, 0);
  setLevels(c, 'mire', [1, 1, 1, 1, 1, 1, 1]);
  cast(c, p, [m], 'mire', 'mv-float');
  run(c, p, [m], 0.6);

  const poison = m.dots.filter((d) => d.sid === 'sgMirePoison')[0];
  const lava = m.dots.filter((d) => d.sid === 'sgMireLava')[0];
  assert.ok(poison, '應中毒');
  assert.ok(lava, '熔岩沼應附加燃燒');
  // 魔攻 500 × 27.5% ÷ 0.5 秒 ＝ 275/s（若誤吃物攻 1000 會是 550/s）
  assert.ok(Math.abs(poison.dps - 275) < 1e-9);
  assert.equal(poison.interval, 0.5);
  assert.ok(Math.abs(lava.dps - 500 * table.fx('mire', 7, 'dotPct', 1) / 100 / table.fx('mire', 7, 'dotGap', 1)) < 1e-9);
  assert.equal(lava.interval, table.fx('mire', 7, 'dotGap', 1));
});

test('離開沼澤後緩速與持續傷害很快自然消失（狀態只給兩跳）', () => {
  const c = loadContext();
  stubHits(c);
  const p = playerEnt();
  const m = enemy(1e9, 5 * M, 0);
  setLevels(c, 'mire', [1, 0, 1, 0, 0, 0, 0]);
  cast(c, p, [m], 'mire', 'mv-float');
  run(c, p, [m], 0.6);
  assert.ok(c.buffVal(m, 'sgMire') > 0);

  m.pos = { x: 100 * M, y: 0 };   // 走出沼澤
  run(c, p, [m], 1.5);
  assert.equal(c.buffVal(m, 'sgMire'), 0, '離開後緩速應失效');
});

test('沼澤漫延（T5）／熔岩沼（T7）：持續時間取地板值、範圍隨時間長大且兩階累加', () => {
  const c = loadContext();
  stubHits(c);
  const p = playerEnt();
  const m = enemy(1e9, 5 * M, 0);
  setLevels(c, 'mire', [1, 1, 1, 1, 1, 1, 1]);
  cast(c, p, [m], 'mire', 'mv-float');
  const f = c.SKILL2_RT.grounds[0];

  assert.equal(f.hits, 16, '熔岩沼把持續時間拉到 8 秒 ÷ 0.5 ＝ 16 跳');
  assert.ok(Math.abs(f.growTo - 1.66) < 1e-9, '44%（第 5 階）＋22%（第 7 階）累加');
  assert.equal(f.growSec, 4);
  const baseLength=table.geometry('mire',1,'傷害範圍（米）',1)[0]*M;
  assert.equal(f.length, baseLength, '剛出生時是原始大小');

  c.GT += 4;
  c.sgGroundApplyGrowth(f);
  assert.ok(Math.abs(f.length - baseLength * 1.66) < 1e-9, '4 秒後長到 1.66 倍');
});

test('第 1 階滿級的持續時間不會被第 5 階的 6 秒「降級」', () => {
  const c = loadContext();
  stubHits(c);
  const p = playerEnt();
  const m = enemy(1e9, 5 * M, 0);
  setLevels(c, 'mire', [10, 1, 1, 1, 1, 0, 0]);   // 第 1 階滿級＝4 + 0.4×10 ＝ 8 秒
  cast(c, p, [m], 'mire', 'mv-float');
  assert.equal(c.SKILL2_RT.grounds[0].hits, 16, '取 max(8, 6) ＝ 8 秒 ÷ 0.5');
});

test('毒沼增生（T4）：沼澤結束時在附近較近的敵人腳下重長，且只傳染一次', () => {
  const c = loadContext();
  stubHits(c);
  const p = playerEnt();
  const near = enemy(1e9, 5 * M, 0);
  const far = enemy(1e9, 12 * M, 0);
  setLevels(c, 'mire', [1, 1, 1, 1, 0, 0, 0]);
  forceRolls(c, 0.999);   // Lv.1 的 1.1 次只留整數 1 次
  cast(c, p, [near], 'mire', 'mv-float');
  assert.equal(c.SKILL2_RT.grounds[0].respawnLeft, 1);

  run(c, p, [near, far], 5);
  const alive = c.SKILL2_RT.grounds;
  assert.equal(alive.length, 1, '結束時應長出一攤新的');
  assert.equal(alive[0].respawnLeft, 0, '最多傳染 1 次');

  run(c, p, [near, far], 5);
  assert.equal(c.SKILL2_RT.grounds.length, 0, '第二攤結束後不再傳染');
});

/* ===========================================================================
   3) 大地守護
   =========================================================================== */

test('大地守護：沒裝配到技能列就一律不生效', () => {
  const c = loadContext();
  const p = playerEnt();
  setLevels(c, 'earthguard', [1, 1, 1, 1, 1, 1, 1]);
  assert.equal(c.skill2EarthguardLevels(), null);
  assert.equal(c.skill2DamageTakenMultiplier(p), 1);
  assert.equal(c.skill2ElemDamageUpPct(), 0);
  assert.equal(c.skill2RegenFactor('hp'), 1);
  assert.equal(c.skill2RegenFactor('mp'), 1);
  assert.equal(c.skills2ManaShieldAbsorb(p, 100), 0);
  assert.equal(c.skills2TryRebirth(p), false);
});

test('大地守護（T1）：傷害減免與生命上限都是乘算；大地祝福（T2）全屬性傷害乘算', () => {
  const c = loadContext();
  const p = playerEnt();
  setLevels(c, 'earthguard', [1, 1, 0, 0, 0, 0, 0]);
  assert.equal(c.skill2MaxHpFactor(), 1, '沒裝配就不加生命上限');
  equip(c, 'earthguard');
  assert.ok(Math.abs(c.skill2DamageTakenMultiplier(p) - 0.89) < 1e-9, '受到的傷害 ×0.89');
  assert.ok(Math.abs(c.skill2MaxHpFactor() - (1 + table.fx('earthguard', 1, 'hp', 1) / 100)) < 1e-9, '生命上限按表定乘區');
  assert.equal(c.skill2ElemDamageUpPct(), table.fx('earthguard', 2, 'pct', 1));

  setLevels(c, 'earthguard', [10, 1, 0, 0, 0, 0, 0]);
  assert.ok(Math.abs(c.skill2DamageTakenMultiplier(p) - 0.8) < 1e-9, '滿級 20% 減傷');
  assert.ok(Math.abs(c.skill2MaxHpFactor() - (1 + table.fx('earthguard', 1, 'hp', 10) / 100)) < 1e-9, '滿級生命上限按表定乘區');
});

test('生命上限乘區掛在 st.hp 派生點，且不得在計算途中回頭呼叫 getStats', () => {
  const c = loadContext();
  setLevels(c, 'earthguard', [1, 0, 0, 0, 0, 0, 0]);
  equip(c, 'earthguard');
  // computeStats 途中呼叫 getStats 會無限遞迴；這裡把它換成會爆炸的替身當守門員
  const realGetStats = c.getStats;
  c.getStats = () => { throw new Error('skill2MaxHpFactor 不得呼叫 getStats'); };
  assert.ok(Math.abs(c.skill2MaxHpFactor() - (1 + table.fx('earthguard', 1, 'hp', 1) / 100)) < 1e-9);
  c.getStats = realGetStats;
  const src = fs.readFileSync(path.join(root, 'js/formula.js'), 'utf8');
  assert.match(src, /skill2MaxHpFactor/, 'st.hp 派生點要接上這個乘區');
});

test('生命／法力再生（T3／T4）：回復與吸血吸魔按不同配置乘區各自生效', () => {
  const c = loadContext();
  setLevels(c, 'earthguard', [1, 1, 1, 1, 0, 0, 0]);
  equip(c, 'earthguard');
  const regenHp = 1 + table.fx('earthguard', 3, 'pct', 1) / 100;
  const regenMp = 1 + table.fx('earthguard', 4, 'pct', 1) / 100;
  const drainHp = 1 + table.fx('earthguard', 3, 'drain', 1) / 100;
  const drainMp = 1 + table.fx('earthguard', 4, 'drain', 1) / 100;
  assert.equal(c.skill2RegenFactor('hp'), regenHp);
  assert.equal(c.skill2RegenFactor('mp'), regenMp);
  assert.equal(c.skill2DrainFactor('hp'), drainHp);
  assert.equal(c.skill2DrainFactor('mp'), drainMp);

  const st = c.getStats();
  st.hpRegen = 40; st.mpRegen = 20;
  const hpBase = 5 + st.hpRegen;
  assert.ok(Math.abs(c.playerHpRegenPerSec(st) - hpBase * regenHp) < 1e-9, '生命回復使用回復乘區');
  assert.ok(Math.abs(c.playerMpRegenPerSec(st) - st.mpRegen * regenMp) < 1e-9, '法力回復使用回復乘區');
  assert.ok(Math.abs(c.lifestealHealAmount(100) - 100 * drainHp) < 1e-9, '吸血使用汲取乘區，與每秒回復獨立');
  assert.ok(Math.abs(c.manaStealAmount(100) - 100 * drainMp) < 1e-9, '吸魔使用汲取乘區，與每秒回復獨立');

  setLevels(c, 'earthguard', [1, 1, 10, 10, 0, 0, 0]);
  assert.ok(Math.abs(c.skill2RegenFactor('hp') - (1 + table.fx('earthguard', 3, 'pct', 10) / 100)) < 1e-9);
  assert.ok(Math.abs(c.skill2DrainFactor('mp') - (1 + table.fx('earthguard', 4, 'drain', 10) / 100)) < 1e-9);
});

test('沒裝配大地守護時，回復與吸血吸魔完全維持原本行為', () => {
  const c = loadContext();
  setLevels(c, 'earthguard', [1, 1, 1, 1, 0, 0, 0]);   // 學了但沒裝
  const st = c.getStats();
  st.hpRegen = 40; st.mpRegen = 20;
  const hpBase = 5 + st.hpRegen;
  assert.ok(Math.abs(c.playerHpRegenPerSec(st) - hpBase) < 1e-9);
  assert.ok(Math.abs(c.lifestealHealAmount(100) - 100) < 1e-9, '吸血定值不受任何倍率');
  assert.ok(Math.abs(c.manaStealAmount(100) - 100) < 1e-9, '吸魔定值不受任何倍率');
});

test('魔法盾（T5）：逐級部分承傷、百分比法力成本及不足額回扣生命', () => {
  const c = loadContext(200);
  const p = playerEnt(200);
  equip(c, 'earthguard');
  for (let lv = 1; lv <= 10; lv++) {
    setLevels(c, 'earthguard', [1, 1, 1, 1, lv, 0, 0]);
    p.mp = 200;
    const result = c.skills2ManaShieldResult(p, 100);
    assert.ok(Math.abs(result.damage - table.fx('earthguard', 5, 'pct', lv)) < 1e-9);
    assert.ok(Math.abs(result.mana - 100 / 1000 * 200 * (1 - table.fx('earthguard', 5, 'manaRed', lv) / 100)) < 1e-9,
      '成本基準是原傷害占生命上限比例，只套法力減耗');
  }
  magicShieldExample(c);
  p.hp = 500;
  p.mp = 50;
  assert.equal(c.applyEnemyHpDamage(p, 100), 50);
  assert.equal(p.hp, 450, '分母使用最大生命，不受目前生命影響');
  assert.equal(p.mp, 40, '滿級 10% HP 只扣 5% 最大法力，不是目前法力');
  p.mp = 5;
  assert.equal(c.applyEnemyHpDamage(p, 100), 75, '只能付一半承擔成本時，只吸收25傷害');
  assert.equal(p.hp, 375);
  assert.equal(p.mp, 0);
  assert.equal(c.skills2ManaShieldAbsorb(p, 100), 0);

  const stats = c.getStats();
  c.getStats = () => ({ ...stats, hp: 200, mp: 1000 });
  p.mp = 1000;
  const swapped = c.skills2ManaShieldResult(p, 20);
  assert.equal(swapped.damage, 10);
  assert.equal(swapped.mana, 50, '法力上限大於生命時也按百分比計費');
});

test('魔法盾：一般命中、護盾優先與法力飄字成本一致', () => {
  const c = loadContext(200);
  const p = playerEnt(200);
  setLevels(c, 'earthguard', [1, 1, 1, 1, 10, 0, 0]);
  equip(c, 'earthguard');
  magicShieldExample(c);
  c.Math.random = () => 0.5;
  const attack = () => c.resolveHit({}, p,
    { atk: 100, dmgType: 'phys', level: 1, hit: 100, critRate: 0, critDmg: 150 },
    { def: 0, mdef: 0, level: 1, dodge: 0, pRes: 0, mRes: 0, resist: {},
      isPlayer: true, tenacity: 0 });
  let hit = attack();
  assert.equal(hit.hpDamage, 44.5);
  assert.ok(Math.abs(hit.manaShield - 8.9) < 1e-9, '減傷後的 89 傷害承擔44.5，消耗8.9 MP');
  assert.equal(p.hp, 955.5);
  assert.ok(Math.abs(p.mp - 191.1) < 1e-9);
  p.shield = 39;
  p.mp = 200;
  hit = attack();
  assert.equal(hit.absorbed, 39);
  assert.equal(hit.hpDamage, 25);
  assert.equal(hit.manaShield, 5);
  assert.equal(p.mp, 195);
  p.mp = 4;
  hit = attack();
  assert.equal(hit.hpDamage, 69);
  assert.equal(hit.manaShield, 4);
  assert.equal(p.hp, 861.5);
  const events = [];
  c.floatPlayerEvent = (target, text, kind) => events.push({ target, text, kind });
  c.monsterAtkCfg = () => ({ atk: 100, dmgType: 'phys', level: 1, hit: 100, critRate: 0 });
  p.hp = 1000; p.mp = 200;
  const actual = c.doMonsterAttack(enemy(1e9, 10, 0), p, 'pv-float');
  assert.ok(actual.manaShield > 0, '確實經由正式敵人攻擊產生魔法盾吸收');
  assert.ok(events.some(e => e.kind === 'shield' && e.text === c.STR(507, c.fmt(actual.manaShield))), '浮字使用String表及實際耗魔量');
});

test('魔法盾：使用者百分比例子、不同上限與持續傷害', () => {
  const c=loadContext(200),p=playerEnt(200);
  magicShieldExample(c);
  equip(c,'earthguard');setLevels(c,'earthguard',[1,1,1,1,10,0,0]);
  assert.equal(c.applyEnemyHpDamage(p,500),250);
  assert.equal(p.hp,750,'50%傷害承擔一半，生命只損失25%上限');
  assert.equal(p.mp,150,'50%原傷害×減耗後50%，扣25%法力上限');
  const stats=c.getStats();c.getStats=()=>({...stats,hp:200,mp:1000});
  p.hp=200;p.mp=1000;
  assert.equal(c.applyEnemyHpDamage(p,100),50);
  assert.equal(p.hp,150);assert.equal(p.mp,750,'不同生命／法力上限仍各損失25%');
  p.hp=200;p.mp=1000;
  p.dots=[{dps:100,interval:1,acc:0,until:10,name:'燃燒'}];
  c.tickStatuses(p,1);
  const mitigated = 100 * (1 - table.fx('earthguard', 1, 'pct', 1) / 100);
  assert.equal(p.hp,200 - mitigated / 2,'持續傷害先吃大地守護減傷，再共用承擔比例');
  assert.equal(p.mp,1000 - mitigated / 200 * 1000 / 2);
});

test('魔法盾：比例邊界、零法力、超額傷害及卸下', () => {
  const c=loadContext(200),p=playerEnt(200);equip(c,'earthguard');
  setLevels(c,'earthguard',[1,1,1,1,10,0,0]);
  c.SKILLS2.earthguard.tiers[4].fx.pct=150;
  c.SKILLS2.earthguard.tiers[4].fx.manaRed=150;
  p.mp=0;
  assert.equal(c.skills2ManaShieldResult(p,100).damage,100,'承擔及減耗達100%不耗魔');
  assert.equal(p.mp,0);
  c.SKILLS2.earthguard.tiers[4].fx.pct=-1000;
  assert.equal(c.skills2ManaShieldResult(p,100).damage,0,'承擔比例下限零');
  magicShieldExample(c);
  setLevels(c,'earthguard',[1,1,1,1,10,0,0]);p.mp=200;
  const over=c.skills2ManaShieldResult(p,4000);
  assert.equal(over.damage,1000,'致死大傷害只承擔法力付得起的部分');
  assert.equal(over.mana,200);assert.equal(p.mp,0);
  assert.equal(c.skills2ManaShieldResult(p,100).damage,0);
  p.mp=200;c.G.player.loadout=[];
  assert.equal(c.applyEnemyHpDamage(p,100),100);assert.equal(p.mp,200);
});

test('魔法盾：未學習、未裝配、無有效上限及 GM 法力鎖不轉換', () => {
  const c = loadContext(200);
  const p = playerEnt(200);
  equip(c, 'earthguard');
  setLevels(c, 'earthguard', [1, 1, 1, 1, 0, 0, 0]);
  assert.equal(c.skills2ManaShieldAbsorb(p, 100), 0);
  setLevels(c, 'earthguard', [1, 1, 1, 1, 10, 0, 0]);
  c.G.player.loadout = [];
  assert.equal(c.skills2ManaShieldAbsorb(p, 100), 0);
  equip(c, 'earthguard');
  c.GM_TEST = { mpLock: true };
  assert.equal(c.skills2ManaShieldAbsorb(p, 100), 0);
  c.GM_TEST = {};
  c.getStats = () => ({ hp: 1000, mp: 0 });
  assert.equal(c.skills2ManaShieldAbsorb(p, 100), 0);
  c.getStats = () => ({ hp: 0, mp: 200 });
  assert.equal(c.skills2ManaShieldAbsorb(p, 100), 0);
  assert.equal(p.mp, 200);
});

test('生命反射之盾（T6）：目標不只一個時避開當前攻擊者', () => {
  const c = loadContext();
  setLevels(c, 'earthguard', [1, 1, 1, 1, 1, 1, 0]);
  equip(c, 'earthguard');
  const attacker = enemy(1000, 3 * M, 0, '攻擊者');
  const other = enemy(1000, 5 * M, 0, '其他');
  const fx = c.SKILLS2.earthguard.tiers[5].fx;

  const picked = c.sgEarthguardReflectTargets(attacker, [attacker, other], fx);
  assert.equal(picked.length, 1);
  assert.equal(picked[0], other, '有別的目標就不打攻擊者');

  const only = c.sgEarthguardReflectTargets(attacker, [attacker], fx);
  assert.equal(only.length, 1);
  assert.equal(only[0], attacker, '只剩一個目標時才打攻擊者');
});

test('天地共生（T7）：五秒從零血復甦，完成後獲得五秒半傷並恢復戰鬥', () => {
  const c = loadContext();
  const p = playerEnt();
  setLevels(c, 'earthguard', [1, 1, 1, 1, 1, 1, 1]);
  equip(c, 'earthguard');

  p.hp = 0;
  assert.equal(c.skills2TryRebirth(p), true, '應攔下死亡');
  assert.equal(p.hp, 0);
  assert.equal(p._sgRevival.mode, 'earthguard');
  const D = c.SG_REBIRTH_DIE_SEC;
  assert.equal(p._sgRevival.startAt-c.GT, D, '先播完倒地死亡動作');
  assert.equal(p._sgRevival.endAt-c.GT, D + 5);
  assert.equal(c.skill2DownedActive(), true);
  assert.equal(c.effectActive(p, 'invuln'), false);
  assert.equal(c.sgRoleBuffVal(p, 'rebirthGuard'), 0, '復甦中不提前開始減傷');
  assert.equal(p.skillCds['sg:earthguard'], 57, '冷卻寫進技能格（通用冷卻顯示）');
  c.GT = D - 0.5;c.sgTickEarthguardRevival(p);
  assert.equal(p.hp,0,'倒地動作播完前不回血');
  c.GT = D + 2.5;c.sgTickEarthguardRevival(p);
  assert.equal(p.hp,500);
  c.GT = D + 5;c.sgTickEarthguardRevival(p);
  assert.equal(p.hp,1000);
  assert.equal(p._sgRevival,undefined);
  assert.equal(c.skill2DownedActive(),false);
  assert.equal(c.effectActive(p, 'invuln'), false, '完成復活不再給無敵');
  assert.equal(c.sgRoleBuffVal(p, 'rebirthGuard'), 50);
  assert.equal(p.buffs.sgRebirthGuard.until, D + 10, '減傷由復活完成起算');
  p.hp = 0;
  assert.equal(c.skills2TryRebirth(p), false, '冷卻中不再復活');
});

test('岩甲與狂怒的執行期狀態一律不入存檔，且重置時把投影增益一起撤掉', () => {
  const c = loadContext();
  stubHits(c);
  const p = playerEnt();
  const m = enemy(1e9, 5 * M, 0);
  setLevels(c, 'rockarmor', [1, 1, 1, 1, 1, 1, 0]);
  cast(c, p, [m], 'rockarmor', 'mv-float');
  c.skills2OnPlayerDamaged(m, p, 0, false, { absorbed: 100 }, 'pv-float');
  assert.ok(c.buffVal(p, 'sgRockArmor') > 0);
  assert.ok(c.buffVal(p, 'sgRockAmp') > 0);

  c.resetSkill2RT();
  assert.equal(c.SKILL2_RT.rock, null);
  assert.equal(c.buffVal(p, 'sgRockArmor'), 0, '重置時投影增益要一起撤掉');
  assert.equal(c.buffVal(p, 'sgRockAmp'), 0);
  assert.equal(c.G.player.skills2.levels.rockarmor !== undefined, true, '存檔只留等級，不留執行期狀態');
});

/* 岩甲光殼（環繞石板）的壽命必須綁在 SKILL2_RT.rock 上：顯示層的場域壽命是
   「事件 dur × 容錯倍數」，只在施放當下送一次的話，護盾結束（甚至玩家死亡、
   RT 早已被 resetSkillRT 清空）之後石板還會繼續繞好幾秒。 */
test('ROCKARMOR 環繞石板只在岩甲存續期間續命，到期與死亡後不再重送',()=>{
 const c=loadContext(),p=playerEnt(),events=[];
 setLevels(c,'rockarmor',[1,1,0,0,0,0,0]);equip(c,'rockarmor');
 c.playCombatVfx=s=>events.push(s);
 cast(c, p,[enemy(10000,20,0)],'rockarmor','mv-float');
 const shell=()=>events.filter(s=>s.variant==='rock-armor');
 assert.equal(shell().length,1,'施放當下先畫一次，不必等節拍');
 assert.ok(shell().every(s=>s.dur<=c.SG_DOMAIN_VFX_SEC+1e-9),'單則事件的壽命不得超過一個顯示節拍');
 run(c,p,[],5);
 assert.ok(shell().length>=5,'岩甲存續期間每個顯示節拍都要續命');
 // 到期：RT 收掉之後就沒有人再續命，畫面自然到期
 events.length=0;run(c,p,[],6);
 assert.equal(c.SKILL2_RT.rock,null,'10 秒的岩甲此時已經到期');
 const beforeExpiry=shell().length;
 events.length=0;run(c,p,[],3);
 assert.equal(shell().length,0,'岩甲到期後不得再送光殼事件');
 assert.ok(beforeExpiry>0,'到期前那幾拍仍要續命');
 // 死亡：resetSkillRT 會把 RT 整批清掉（js/combat.js onPlayerFieldDeath）
 cast(c, p,[enemy(10000,20,0)],'rockarmor','mv-float');
 c.resetSkill2RT();events.length=0;run(c,p,[],3);
 assert.equal(shell().length,0,'RT 被清掉後不得再送光殼事件');
});

test('岩甲光殼依已學階數繼承配置，護盾數量不改變特效選擇',()=>{
 for(const tier7 of [0,1])for(const shield of [0,800]){
  const c=loadContext(),p=playerEnt(),events=[];p.shield=shield;
  c.playCombatVfx=spec=>events.push(spec);setLevels(c,'rockarmor',[1,1,1,1,1,1,tier7]);equip(c,'rockarmor');
  cast(c, p,[enemy(10000,20,0)],'rockarmor','mv-float');
  const event=events.find(e=>e.variant==='rock-armor');assert.ok(event);
  assert.equal(event.vfx.ground,table.vfx('rockarmor',tier7?7:6,'地板特效'));
 }
});

test('泥沼特效逐階使用核准的泥流、毒沼與熔岩沼',()=>{
 for(const [levels,id] of [[[1,0,0,0,0,0,0],'ground-mire-earth'],[[1,1,1,0,0,0,0],'ground-mire-venom'],[[1,1,1,1,1,1,1],'ground-mire-magma']]){
  const c=loadContext(),p=playerEnt(),events=[];c.playCombatVfx=s=>events.push(s);setLevels(c,'mire',levels);equip(c,'mire');const m=enemy(10000,20,0);cast(c, p,[m],'mire','mv-float');run(c,p,[m],.6);assert.ok(events.some(e=>e.vfx&&e.vfx.ground===id));
 }
});

test('EARTHGUARD 只在表格填有地板時續命，且需裝備並存活',()=>{
 const c=loadContext(),p=playerEnt(),events=[];
 setLevels(c,'earthguard',[1,0,0,0,0,0,0]);equip(c,'earthguard');
 c.playCombatVfx=s=>events.push(s);run(c,p,[],.6);assert.equal(events.length,0,'表格地板欄空白不能補畫');
 c.SKILLS2.earthguard.tiers[0].vfx={ground:'test-earthguard-ground'};run(c,p,[],.6);
 const a=events.filter(s=>s.variant==='earthguard');assert.ok(a.length>=2);
 assert.ok(a.every(s=>s.vfx.ground==='test-earthguard-ground' && !s.vfx.attack && !s.vfx.hit && s.area.r===80 && s.area.follow && s.area.id==='sg-earthguard-aura'));
 events.length=0;c.G.player.loadout=[];run(c,p,[],.5);assert.equal(events.filter(s=>s.variant==='earthguard').length,0);
 equip(c,'earthguard');p.hp=0;run(c,p,[],.5);assert.equal(events.filter(s=>s.variant==='earthguard').length,0);
});

test('EARTHGUARD 七階只繼承表格地板欄，光柱留給復活事件',()=>{
 const c=loadContext(),p=playerEnt(),events=[];equip(c,'earthguard');c.playCombatVfx=s=>events.push(s);
 for(let tier=1;tier<=7;tier++){
  setLevels(c,'earthguard',Array.from({length:7},(_,i)=>i<tier?1:0));events.length=0;run(c,p,[],.3);
  assert.equal(events.filter(s=>s.variant==='earthguard').length,0,'未填地板不播放：第 '+tier+' 階');
 }
 c.SKILLS2.earthguard.tiers[0].vfx={ground:'test-base-ground'};
 setLevels(c,'earthguard',[1,1,1,1,1,1,1]);events.length=0;run(c,p,[],.3);
 const s=events.find(s=>s.variant==='earthguard');assert.ok(s);assert.equal(s.vfx.ground,'test-base-ground');assert.equal(s.area.r,100);
 assert.equal(c.SKILLS2.earthguard.tiers[6].vfx.attack,'pillar-light');
});
test('天地共生常駐只續地板，死亡復活才播放一次光柱',()=>{
 const c=loadContext(),p=playerEnt(),events=[];
 equip(c,'earthguard');setLevels(c,'earthguard',[1,1,1,1,1,1,1]);
 c.playCombatVfx=s=>events.push(s);
 run(c,p,[],1);
 assert.equal(events.length,0,'地板欄空白，常駐事件不應重播白光');
 events.length=0;p.hp=0;
 assert.equal(c.skills2TryRebirth(p),true);
 assert.equal(events.filter(s=>s.variant==='pillar').length,0,'倒地動作播完前不放復活光束');
 c.GT=p._sgRevival.startAt;c.sgTickEarthguardRevival(p);
 assert.equal(events.filter(s=>s.variant==='pillar' && s.vfx.attack==='pillar-light').length,1);
 c.GT+=1;c.sgTickEarthguardRevival(p);
 assert.equal(events.filter(s=>s.variant==='pillar').length,1);
});
