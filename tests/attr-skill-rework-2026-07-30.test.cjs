/* 屬性及技能效果改造（2026-07-30）回歸測試
   涵蓋五項改造：
   1. 生命回復／吸血等非技能回復，溢出不再轉護盾（技能治療仍轉）
   2. 吸血／吸魔不設上限（當時改由每秒生命回復／法力恢復決定；2026-10-01 再改為與回復無關的定值）
   3. 韌性上限 80%，同時作用於被控場機率／控場時間／被爆擊機率
   4. 敵人依敵種爆擊（普通 8%／菁英 6%／BOSS 4%、爆傷 300%），可由參數表調整
   5. 技能不再降低敵人防禦，改為穿透增益；穿透無上限並走遞減曲線，超過 100% 轉增傷
   （2026-09-29：舊技能系統整個移除，第 5 項中「舊技能改給 penUp」的原始碼比對與
    「傷害技附帶增益不受重複疊放閘門限制」兩項隨舊技能一併刪除；穿透公式與 penUp 增益的加成仍守住。） */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

function loadContext() {
  const context = { console, Math };
  vm.createContext(context);
  ['js/util.js', 'js/strings_data.js', 'js/strings.js', 'js/data.js', 'js/status.js', 'js/formula.js'].forEach((file) => {
    vm.runInContext(read(file), context, { filename: file });
  });
  return context;
}

/* ---- 1. 溢出治療只有技能效果才轉護盾 ---- */
test('healPlayer：技能來源的溢出治療仍轉護盾', () => {
  const c = loadContext();
  const st = { hp: 1000, shieldEff: 0 };
  const p = { hp: 900, shield: 0 };
  c.healPlayer(p, 100000, st);
  assert.equal(p.hp, 1000);
  assert.ok(p.shield > 0, '技能治療溢出應轉為護盾');
});

test('healPlayer：noShield（生命回復／吸血等非技能來源）溢出直接捨棄', () => {
  const c = loadContext();
  const st = { hp: 1000, shieldEff: 0 };
  const p = { hp: 900, shield: 0 };
  c.healPlayer(p, 100000, st, { noShield: true });
  assert.equal(p.hp, 1000);
  assert.equal(p.shield, 0, '非技能來源不得轉護盾');
});

test('戰鬥端與技能端的吸血／汲取／過關回復皆以 noShield 呼叫', () => {
  const combat = read('js/combat.js');
  const skills = read('js/skills.js');
  const skills2 = read('js/skills2.js');
  assert.match(combat, /healPlayer\(pEnt, healAmt, st, \{ noShield: true \}\)/);       // 普攻吸血/汲取
  /* 2026-08：擊殺回復（每殺一隻 12%）改為過關回復（整波清空 30%），觸發點從
     onFieldKill 移到 completeFieldWave，回復性質不變——仍是非技能來源、溢出不轉護盾。 */
  assert.match(combat, /healPlayer\(FIELD\.player, st\.hp \* WAVE_CLEAR_HEAL_PCT \/ 100, st, \{ noShield: true \}\)/);
  assert.match(combat, /st\.passives\.soulEater \/ 100, st, \{ noShield: true \}\)/);   // 吸魂
  const context = loadContext();
  context.window = context;
  vm.runInContext(combat, context, { filename: 'js/combat.js' });
  const stats = { hp: 100, mp: 80, lifesteal: 20, manaSteal: 8, shieldEff: 0 };
  const player = { hp: 90, mp: 60, shield: 0 };
  const healing = [];
  context.getStats = () => stats;
  context.demonRealmHealing = (_player, amount, _stats, options) => {
    healing.push({ amount, ...options });
    return amount;
  };
  context.playerDrainOnDamage({ hp: 100 }, 50, player, 2);
  assert.deepEqual(player, { hp: 100, mp: 76, shield: 0 });
  assert.deepEqual(healing, [{ amount: 40, noShield: true, drain: true }]);
  assert.doesNotMatch(skills, /healPlayer\([^;]*lifestealHealAmount\(/);
  assert.doesNotMatch(skills2, /healPlayer\([^;]*lifestealHealAmount\(/);
  /* 技能自身的治療不得帶 noShield（溢出仍轉護盾）。2026-09-29 舊技能（healPctMax／healPctOfDmg）移除後，
     改以新版技能超神【殺神領域】的擊殺回復為代表；同一個檔案裡持續小額吸血的傳奇【血霧】則明確帶 noShield，
     兩者並存正好證明旗標是「依來源性質」而不是整個模組一刀切。 */
  assert.match(skills2, /healPlayer\(pEnt, heal, st\);/);
  assert.match(skills2, /healPlayer\(pEnt, st\.hp \* pct \/ 100, st, \{ noShield: true \}\);/);
});

/* ---- 2. 吸血／吸魔是定值，單獨計算，且無上限 ---- */
test('吸血／吸魔上限已取消（STAT_CAPS = 0）', () => {
  const c = loadContext();
  assert.equal(c.STAT_CAPS.lifesteal, 0);
  assert.equal(c.STAT_CAPS.manaSteal, 0);
  assert.equal(c.capValue(500, c.STAT_CAPS.lifesteal), 500);
});

test('吸血／吸魔回復 = 吸血／吸魔值（定值）', () => {
  const c = loadContext();
  assert.equal(c.lifestealHealAmount(500), 500);
  assert.equal(c.lifestealHealAmount(0), 0);
  assert.equal(c.manaStealAmount(250), 250);
  assert.equal(c.lifestealHealAmount(-5), 0, '負值不回復');
  assert.equal(c.lifestealHealAmount(undefined), 0);
});

test('吸血／吸魔與每秒生命回復、法力恢復完全無關（單獨計算）', () => {
  const c = loadContext();
  /* 每秒回復怎麼變，吸血／吸魔的單次回復都只看自己的值；
     原始碼也不得再引用回復或最大生命——這是「不再與回復相關聯」的字面守門。 */
  const lowRegen = { hp: 4000, hpRegen: 0, mpRegen: 0 };
  const highRegen = { hp: 4e9, hpRegen: 1e6, mpRegen: 1e6 };
  assert.ok(c.playerHpRegenPerSec(highRegen) > c.playerHpRegenPerSec(lowRegen));
  assert.equal(c.lifestealHealAmount(30), 30);
  assert.equal(c.manaStealAmount(30), 30);
  const src = read('js/formula.js');
  for (const fn of ['lifestealHealAmount', 'manaStealAmount']) {
    const body = src.match(new RegExp('function ' + fn + '\\([^)]*\\) \\{[\\s\\S]*?\\n\\}'));
    assert.ok(body, '找不到 ' + fn);
    assert.doesNotMatch(body[0], /Regen|BASE_HP_REGEN_PCT|\.hp\b|\.mp\b/, fn + ' 不得依賴回復或最大生命／法力');
  }
});

test('吸血回復與造成的傷害無關', () => {
  const c = loadContext();
  // 函式簽章本身不吃傷害；戰鬥端也沒有「傷害 × 吸血」的算式
  assert.equal(c.lifestealHealAmount(100), 100);
  assert.doesNotMatch(read('js/combat.js'), /res\.dmg \* \(st\.lifesteal/);
  assert.doesNotMatch(read('js/skills.js'), /totalDmg \* st\.(lifesteal|manaSteal)/);
});

/* ---- 3. 韌性 ---- */
test('韌性上限為 80%', () => {
  const c = loadContext();
  assert.equal(c.STAT_CAPS.tenacity, 80);
  assert.equal(c.capValue(95, c.STAT_CAPS.tenacity), 80);
});

test('resistCtrl：控制抵抗與韌性各自獨立擲骰（總抵抗 = 1-(1-控抗)(1-韌性)）', () => {
  const c = loadContext();
  const calls = [];
  c.chance = (p) => { calls.push(p); return false; };
  c.resistCtrl({ ctrlRes: 50, tenacity: 60 });
  assert.equal(calls.length, 1);
  assert.ok(Math.abs(calls[0] - 80) < 1e-9, '50% 與 60% 應合成 80%，實得 ' + calls[0]);
  calls.length = 0;
  c.resistCtrl({ ctrlRes: 0, tenacity: 80 });
  assert.ok(Math.abs(calls[0] - 80) < 1e-9);
  calls.length = 0;
  // 怪物 dCfg 無 tenacity：行為與改版前一致
  c.resistCtrl({ ctrlRes: 30 });
  assert.ok(Math.abs(calls[0] - 30) < 1e-9);
});

test('韌性折減被爆擊機率：敵方 8% × (1-80%) = 1.6%', () => {
  const c = loadContext();
  const rates = [];
  c.chance = (p) => { rates.push(p); return p >= 100; };   // 必中、不爆擊
  c.rnd = () => 1;
  c.defReduction = () => 0;
  c.physicalResistanceReduction = () => 0;
  c.magicResistanceReduction = () => 0;
  c.globalDamageMultiplier = () => 1;
  const attacker = { hp: 100 };
  const defender = { hp: 100000, shield: 0 };
  c.resolveHit(attacker, defender, { atk: 100, dmgType: 'phys', critRate: 8, critDmg: 300, hit: 100 },
    { def: 0, dodge: 0, tenacity: 80, isPlayer: true });
  // rates[0] = 命中率、rates[1] = 爆擊率
  assert.ok(Math.abs(rates[1] - 1.6) < 1e-9, '被爆擊機率應為 1.6%，實得 ' + rates[1]);
});

test('韌性同時縮短控場時間（playerDefCfg 的 ccFactor 仍含韌性）', () => {
  const combat = read('js/combat.js');
  assert.match(combat, /ccFactor: \(1 - st\.tenacity \/ 100\) \* \(1 - st\.ccRed \/ 100\)/);
  assert.match(combat, /tenacity: st\.tenacity,/);
});

/* ---- 4. 敵人爆擊 ---- */
test('敵人爆擊率依敵種區分、爆傷共用，且為具名常數（可由參數表調整）', () => {
  const c = loadContext();
  /* ⚠️ 不寫死 8／6／4／300——那是參數表管的可調值（下一支測試負責驗它與參數表一致）。
     這支要驗的是**選用邏輯**：具名常數存在、BOSS 優先於菁英、其餘走一般值。 */
  [ 'ENEMY_CRIT_RATE_NORMAL', 'ENEMY_CRIT_RATE_ELITE', 'ENEMY_CRIT_RATE_BOSS', 'ENEMY_CRIT_DMG_PCT' ]
    .forEach((name) => assert.equal(typeof c[name], 'number', name + ' 應為具名常數'));

  assert.equal(c.enemyCritRateFor({ isBoss: true, elite: true }), c.ENEMY_CRIT_RATE_BOSS, 'BOSS 優先於菁英');
  assert.equal(c.enemyCritRateFor({ elite: true }), c.ENEMY_CRIT_RATE_ELITE);
  assert.equal(c.enemyCritRateFor({}), c.ENEMY_CRIT_RATE_NORMAL);
  assert.equal(c.enemyCritRateFor(null), c.ENEMY_CRIT_RATE_NORMAL, '沒有敵人資料時退回一般值');
});

test('monsterAtkCfg 使用敵種爆擊率與爆傷常數，不再寫死 5%／150%', () => {
  const combat = read('js/combat.js');
  assert.match(combat, /critRate: enemyCritRateFor\(m\), critDmg: ENEMY_CRIT_DMG_PCT/);
  assert.doesNotMatch(combat, /critRate: 5, critDmg: 150/);
});

test('參數表含「敵人爆擊」列，且 apply_params 已建立映射', () => {
  const csv = read('config/CSV/game_parameters.csv');
  const applyParams = read('tools/apply_params.cjs');
  const row = csv.split(/\r?\n/).find((l) => l.includes(',3-戰鬥核心,敵人爆擊,'));
  assert.ok(row, '參數表缺少「3-戰鬥核心/敵人爆擊」列');
  const cols = row.split(',');
  /* ⚠️ 比對的是「參數表與程式常數一致」，不是寫死 8／6／4／300。
     這才是這支測試真正要守的不變量；數值本身由使用者在參數表調整。 */
  const c = loadContext();
  assert.deepEqual(
    cols.slice(-12, -8),
    [c.ENEMY_CRIT_RATE_NORMAL, c.ENEMY_CRIT_RATE_ELITE, c.ENEMY_CRIT_RATE_BOSS, c.ENEMY_CRIT_DMG_PCT]
      .map(String),
    '參數表的敵人爆擊四欄應與 js/formula.js 的常數一致（一般／菁英／BOSS／爆傷）'
  );
  ['ENEMY_CRIT_RATE_NORMAL', 'ENEMY_CRIT_RATE_ELITE', 'ENEMY_CRIT_RATE_BOSS', 'ENEMY_CRIT_DMG_PCT']
    .forEach((name) => assert.ok(applyParams.includes(name), 'apply_params 缺少 ' + name));
});

/* ---- 5. 穿透 ---- */
test('穿透上限已取消（STAT_CAPS = 0）', () => {
  const c = loadContext();
  assert.equal(c.STAT_CAPS.pPen, 0);
  assert.equal(c.STAT_CAPS.mPen, 0);
  assert.equal(c.capValue(1000, c.STAT_CAPS.pPen), 1000);
});

test('忽略防禦曲線釘住參數表現值（a、b、c），且參數可調', () => {
  /* 期望值出處：參數表「3-戰鬥核心／穿透忽略防禦」param a、b、c，經 tools/apply_params.cjs
     套進 js/formula.js 的 PEN_IGNORE_A／B／C（改參數請改 xlsx，改 config/CSV 會被沖掉）。

     依 AI_RULES.md 9.1 例外，測試**刻意釘住目前數值**：參數表一動這裡就會紅，
     這是預期行為——確認新值是有意調整後，把期望值一併更新。
     2026-08-06（穿透平衡性調整）：a = 0.75（原為 1.5）。
     2026-11-06：改為等級差 max(c, a + b×(受攻擊者等級 − 攻擊者等級))，a = 5、b = 0.01、c = 5。

     ⚠️ 我一度把這支改成「只釘公式形狀、a 向遊戲拿」，理由是「標題寫著參數可調
     卻用常數擋住調參」。**那個判斷跟專案慣例相反**：9.1 管的是註釋不該寫死數值
     （註釋不會被驗證，改了就變成謊話），而測試恰恰相反——釘住數值是刻意的哨兵，
     讓調參的人被強制看見「這個改動影響到誰」。已改回。 */
  const c = loadContext();
  assert.equal(c.PEN_IGNORE_A, 5);
  assert.equal(c.PEN_IGNORE_B, 0.01);
  assert.equal(c.PEN_IGNORE_C, 5);
  assert.equal(c.penIgnoreRatio(0, 1, 600), 0);

  // 曲線關鍵點：penIgnorePct(穿透%, 攻擊者等級, 受攻擊者等級)
  assert.ok(Math.abs(c.penIgnorePct(100, 1, 1) - 16.67) < 0.05);
  assert.ok(Math.abs(c.penIgnorePct(1000, 1000, 600) - 66.67) < 0.05);   // 攻擊者領先：分母項夾在 c
  assert.ok(Math.abs(c.penIgnorePct(1000, 100, 600) - 50.00) < 0.05);
  assert.ok(Math.abs(c.penIgnorePct(1000, 1, 600) - 47.64) < 0.05);
  assert.ok(Math.abs(c.penIgnorePct(1600, 100, 600) - 61.54) < 0.05);
  assert.ok(Math.abs(c.penIgnorePct(3200, 1, 1000) - 68.10) < 0.05);
});

test('忽略防禦% = 穿透倍率 ÷ (穿透倍率 + max(c, a + b×(受攻擊者等級 − 攻擊者等級)))', () => {
  /* 公式形狀：a、b、c 與穿透倍率（穿透%÷100）同單位。這裡把 c 暫時調低，
     讓「攻擊者領先時變強」也驗得到；表格現值由上一支測試釘住。 */
  const c = loadContext();
  c.PEN_IGNORE_C = 0.5;
  const term = (atk, def) => Math.max(c.PEN_IGNORE_C, c.PEN_IGNORE_A + c.PEN_IGNORE_B * (def - atk));
  const expect = (pen, atk, def) => (pen / 100) / (pen / 100 + term(atk, def));
  [[1000, 1, 1], [1000, 1, 600], [1000, 600, 1], [3200, 1000, 300], [100, 50, 900]].forEach(([pen, atk, def]) => {
    assert.ok(Math.abs(c.penIgnoreRatio(pen, atk, def) - expect(pen, atk, def)) < 1e-12, '穿透 ' + pen + '／' + atk + ' 打 ' + def);
    assert.ok(Math.abs(c.penIgnorePct(pen, atk, def) - expect(pen, atk, def) * 100) < 1e-9);
  });
  // 只看等級差：同樣差 300 級，結果一樣
  assert.ok(Math.abs(c.penIgnoreRatio(1000, 100, 400) - c.penIgnoreRatio(1000, 600, 900)) < 1e-12);
  // 攻擊者領先 → 穿透較有效；受攻擊者領先 → 較無效
  assert.ok(c.penIgnoreRatio(1000, 600, 300) > c.penIgnoreRatio(1000, 300, 300));
  assert.ok(c.penIgnoreRatio(1000, 300, 600) < c.penIgnoreRatio(1000, 300, 300));
  // 下限 c：領先再多也不會超過 c 決定的值
  assert.ok(Math.abs(c.penIgnoreRatio(1000, 1000, 1) - 10 / (10 + c.PEN_IGNORE_C)) < 1e-12);
  // c 填 0 也不會變成 100% 忽略
  c.PEN_IGNORE_C = 0;
  assert.ok(c.penIgnoreRatio(1000, 1000, 1) < 1);
  // 半數點：穿透倍率 = 分母項 時剛好忽略 50%
  c.PEN_IGNORE_C = 0.5;
  assert.ok(Math.abs(c.penIgnoreRatio(term(200, 700) * 100, 200, 700) - 0.5) < 1e-12);
});

test('resolveHit／DoT：穿透曲線用（受攻擊者 − 攻擊者）的等級差', () => {
  const c = loadContext();
  c.chance = (p) => p >= 100;
  c.rnd = () => 1;
  c.physicalResistanceReduction = () => 0;
  c.globalDamageMultiplier = () => 1;
  // 防禦 50000：讓穿透用錯等級時的差距大到看得出來
  const DEF = 50000;
  const hit = (atkLv, defLv) => c.resolveHit({ hp: 100 }, { hp: 1e9, shield: 0 },
    { atk: 1e6, dmgType: 'phys', critRate: 0, hit: 100, pen: 1000, level: atkLv },
    { def: DEF, dodge: 0, level: defLv }).dmg;
  const expectHit = (atkLv, defLv) =>
    Math.round(1e6 * (1 - c.defReduction(DEF * c.penDefMultiplier(c.penIgnoreRatio(1000, atkLv, defLv)), atkLv, defLv)));
  assert.equal(hit(1, 600), expectHit(1, 600));
  assert.equal(hit(600, 1), expectHit(600, 1));
  // 換掉穿透這一段的等級（只看受攻擊者／對調方向）都應對不上
  const withPen = (penRatio, atkLv, defLv) => Math.round(1e6 * (1 - c.defReduction(DEF * c.penDefMultiplier(penRatio), atkLv, defLv)));
  assert.notEqual(hit(1, 600), withPen(c.penIgnoreRatio(1000, 600, 1), 1, 600), '方向不得對調');

  // DoT 結算同一條規則
  const dot = (atkLv, defLv) => c.dotDamageAfterMitigation(1e6, { pen: 1000, level: atkLv }, { def: DEF, level: defLv });
  const expectDot = (atkLv, defLv) => 1e6 * (1 - c.defReduction(DEF * c.penDefMultiplier(c.penIgnoreRatio(1000, atkLv, defLv)), atkLv, defLv));
  assert.ok(Math.abs(dot(1, 600) - expectDot(1, 600)) < 1e-6);
  assert.ok(Math.abs(dot(600, 1) - expectDot(600, 1)) < 1e-6);
});

test('忽略防禦為飽和曲線：單調遞增、到不了 100%，且不轉為增傷', () => {
  const c = loadContext();
  assert.equal(c.penDefMultiplier(1), 0);             // 不得出現負防禦
  assert.equal(c.penDefMultiplier(0.25), 0.75);
  let prev = 0;
  [100, 500, 1000, 5000, 100000].forEach((pen) => {
    const r = c.penIgnoreRatio(pen);
    assert.ok(r > prev, '忽略防禦應隨穿透遞增：' + pen);
    assert.ok(r < 1, '忽略防禦不得達到 100%：' + pen);
    prev = r;
  });
  assert.equal(typeof c.penOverflowDmgMultiplier, 'undefined', '溢出增傷乘區已移除');
});

test('resolveHit：敵方穿透只折減防禦，維持舊版防禦減傷公式', () => {
  const c = loadContext();
  c.chance = (p) => p >= 100;         // 必中、不爆擊
  c.rnd = () => 1;
  c.physicalResistanceReduction = () => 0;
  c.globalDamageMultiplier = () => 1;
  const hit = (pen) => {
    const defender = { hp: 1e9, shield: 0 };
    return c.resolveHit({ hp: 100 }, defender,
      { atk: 1000, dmgType: 'phys', critRate: 0, hit: 100, pen: pen },
      { def: 500, dodge: 0, level: 1 }).dmg;
  };
  const base = hit(0);
  const mid = hit(350);              // 部分忽略防禦
  const high = hit(5000);            // 大部分忽略防禦，仍非全免
  // 傷害對得上敵方舊公式：攻擊力 × (1 - 防禦減傷(防禦 × (1 - 忽略防禦比率)))
  const expectAt = (pen) => {
    const def = 500 * c.penDefMultiplier(c.penIgnoreRatio(pen));
    return Math.round(1000 * (1 - c.defReduction(def, 1, 1)));
  };
  assert.equal(base, expectAt(0));
  assert.equal(mid, expectAt(350));
  assert.equal(high, expectAt(5000));
  assert.ok(mid > base, '穿透應提高傷害');
  assert.ok(high > mid);
  assert.ok(high < 1000, '敵方防禦未歸零，傷害不得達到攻擊力全額：' + high);
  assert.ok(Math.abs(mid - expectAt(350)) <= 1, '350% 穿透傷害不符：' + mid);
  assert.ok(Math.abs(high - expectAt(5000)) <= 1, '5000% 穿透傷害不符：' + high);
});

test('penUp 增益同時加成物理與魔法穿透，且各攻擊來源都吃得到', () => {
  const c = loadContext();
  /* 2026-09-29：舊技能（破甲擊／旋風斬 M8／法力灼燒 M8）整個移除後，js/skills.js 已不含任何傷害結算，
     技能端的傷害來源改為新版技能（js/skills2.js）；狀態表的 penUp 定義仍在。 */
  assert.equal(c.STATUS.penUp.kind, 'buff');
  assert.equal(c.STATUS.penUp.effect, 'stat');
  assert.equal(c.STATUS.penUp.key, 'penUp');
  c.buffVal = (ent, key) => (ent && ent.buffs && ent.buffs[key]) || 0;
  const st = { pPen: 100, mPen: 30 };
  const ent = { buffs: { penUp: 25 } };
  assert.equal(c.effectivePPen(st, ent), 125);
  assert.equal(c.effectiveMPen(st, ent), 55);
  assert.equal(c.effectivePPen(st, null), 100);      // 無實體時只用屬性值
  ['js/combat.js', 'js/skills2.js', 'js/legendary.js', ].forEach((f) => {
    const src = read(f);
    assert.ok(/effective[PM]Pen\(/.test(src), f + ' 未套用 penUp 增益');
    assert.doesNotMatch(src, /pen: st\.[pm]Pen\b/);
  });
});
