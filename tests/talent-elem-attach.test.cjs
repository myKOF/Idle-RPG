const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');

/* 5/9 轉元素天賦附傷：攻擊時附加「當次傷害 × 天賦%」的元素傷害（resolveHit 元素附加段）。
   固定化隨機：chance 只在機率 ≥100% 時成立（命中必中、暴擊/元素特效依測試自行給 100），rnd 固定 1。 */

function loadFormulaContext() {
  const context = { console, UI: { dirty: {} } };
  context.window = context;
  vm.createContext(context);
  ['js/util.js', 'js/strings_data.js', 'js/strings.js', 'js/data.js', 'js/status.js', 'js/formula.js', 'js/battlefield.js'].forEach((file) => {
    vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), context, { filename: file });
  });
  context.chance = (p) => p >= 100;
  context.rnd = () => 1;
  return context;
}

function hit(context, aCfg, dCfg, attacker = { hp: 400 }) {
  const defender = { hp: 1e9, shield: 0, effects: {}, dots: [] };
  return context.resolveHit(attacker, defender, Object.assign({
    atk: 10000, dmgType: 'magic', level: 1, hit: 100
  }, aCfg), Object.assign({ dodge: 0, mdef: 0, mRes: 0, resist: {} }, dCfg));
}

test('天賦附傷 = 當次傷害 × 附傷%（1% 火、當次 10000 → 額外 100）', () => {
  const c = loadFormulaContext();
  assert.equal(hit(c, { elemDmgPct: { fire: 1 } }, {}).dmg, 10100);
});

test('附傷基底跟著當次傷害縮放：防禦減半 → 附傷同步減半', () => {
  const c = loadFormulaContext();
  /* 「剛好減半」需要多少防禦，由遊戲自己的曲線反推，不寫死。

     ⚠️ 原本寫死 mdef: 68（舊曲線下 68/(68+60+8) 剛好 50%）。防禦減傷係數
     一被調整，這個 68 就不再是 50%，測試紅掉——但紅的不是 bug，是數值換了。
     實際發生過：2026-08-02 的參數套用把常數從 60 改成 10000。

     defReduction(def) = def / (def + K)，要 50% 就令 def = K；
     K 由遊戲自己給：取 defReduction(1) 反推。 */
  const r1 = c.defReduction(1, 1);
  const halfDef = (1 - r1) / r1;
  assert.ok(Math.abs(c.defReduction(halfDef, 1) - 0.5) < 1e-9, '前提沒建立：這個防禦值應剛好減傷 50%');

  /* 當次傷害從 10000 減半成 5000，1% 火附傷也要跟著從 100 減半成 50。 */
  assert.equal(hit(c, { elemDmgPct: { fire: 1 } }, { mdef: halfDef }).dmg, 5050);
});

test('暴擊放大附傷基底：暴擊 ×200% → 附傷同步 ×2', () => {
  const c = loadFormulaContext();
  const r = hit(c, { critRate: 100, critDmg: 200, elemDmgPct: { fire: 1 } }, {});
  assert.equal(r.crit, true);
  assert.equal(r.dmg, 20200);
});

test('六系並存各自結算：對應元素抗性獨立減免、暗影汲取回復', () => {
  const c = loadFormulaContext();
  const all = { fire: 1, ice: 1, lightning: 1, poison: 1, light: 1, dark: 1 };
  assert.equal(c.ELEM_PROC_ENABLED, false, '元素特效預設關閉');
  assert.equal(hit(c, { elemDmgPct: all }, { resist: { fire: 50 } }).heal, 0, '關閉時暗影不汲取');
  c.ELEM_PROC_ENABLED = true;
  const r = hit(c, { elemDmgPct: all }, { resist: { fire: 50 } });
  const expectedFire = 100 * (1 - c.elementalResistanceReduction(50, 1));
  assert.equal(r.dmg, Math.round(10000 + expectedFire + 100 * 5));
  assert.equal(r.heal, 400 * c.ELEM_PROC.darkDrainMult); // 暗影汲取＝攻擊者當前生命 25%
});

test('固定值元素攻擊（裝備附魔）與天賦附傷%疊加', () => {
  const c = loadFormulaContext();
  assert.equal(hit(c, { elemAtk: { fire: 200 }, elemDmgPct: { fire: 1 } }, {}).dmg, 10300);
});

/* ---- computeStats 派生 ---- */

function loadStatsContext() {
  const context = { console, UI: { dirty: {} } };
  context.window = context;
  vm.createContext(context);
  ['js/util.js', 'js/strings_data.js', 'js/strings.js', 'js/data.js', 'js/status.js', 'js/formula.js', 'js/battlefield.js', 'js/talents.js'].forEach((file) => {
    vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), context, { filename: file });
  });
  context.G = {
    player: { level: 1, reincarnations: 2, skills: {}, talents: { levels: {} } },
    equipment: context.SLOT_LIST.reduce((eq, slot) => { eq[slot] = null; return eq; }, {})
  };
  return context;
}

test('computeStats 派生 elemDmgPct，天賦不再灌進固定值元素攻擊', () => {
  const c = loadStatsContext();
  c.G.player.talents.levels.t5_fire = 10; // 5 轉：10 級 × 每級值
  c.G.player.talents.levels.t9_fire = 10; // 9 轉：10 級 × 每級值（同元素相加）
  const st = c.computeStats();
  // 每級數值讀表（使用者調整：0.5／2 → 4／8）；兩轉都沒點滿，不乘全滿倍率
  assert.equal(st.elemDmgPct.fire, 10 * (c.talentDef('t5_fire').per + c.talentDef('t9_fire').per));
  assert.equal(st.elemDmgPct.ice, 0);
  assert.equal(st.elemAtk.fire, 0); // 無裝備附魔 → 固定值附傷應為 0
});

/* 原測試還斷言潛力「元素核心」(p5_elementCore) 對附傷% 乘算 ×1.1。
   3fdf419（2026-07-22）潛力技能實裝時整組重新設計，元素核心已不存在
   （現行 10 個潛力見 POTENTIAL_TALENTS，無任何一個涉及 elemDmgPct），
   該段斷言已移除。保留的是不依賴特定潛力的部分：未點的元素不憑空附傷。 */
test('未點的元素不再憑空附傷', () => {
  const c = loadStatsContext();
  c.G.player.talents.levels.t5_fire = 10;
  const st = c.computeStats();
  assert.equal(st.elemDmgPct.fire, 10 * c.talentDef('t5_fire').per);
  assert.equal(st.elemDmgPct.ice, 0);
  assert.equal(st.elemAtk.ice, 0);
});

test('普攻與技能直接傷害段皆傳遞天賦附傷%（原始碼接線）', () => {
  const combat = fs.readFileSync(path.join(root, 'js/combat.js'), 'utf8');
  const skills2 = fs.readFileSync(path.join(root, 'js/skills2.js'), 'utf8');
  assert.match(combat, /elemDmgPct:\s*st\.elemDmgPct/);
  // 新版技能的統一攻擊組態 sgAtkCfg。
  assert.match(skills2, /elemDmgPct:\s*st\.elemDmgPct/);
});
