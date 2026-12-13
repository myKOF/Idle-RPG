/* 技能熟練度與技能點（2026-07-30 熟練度制；2026-09-29 舊版技能移除後只剩潛力技能花點）。
   原本與融合技測試同檔（skill-fusion-rework），融合系統移除時抽出。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');

function loadGameContext() {
  const context = {
    console,
    Math: Object.create(Math),
    setTimeout() {}, clearTimeout() {},
    document: { addEventListener() {}, getElementById() { return null; }, querySelectorAll() { return []; } },
    UI: { dirty: {} },
    RUN_STATS: { skills: {} },
    blog() {}, floatText() {}, trackDps() {}, recordRunDamage() {},
    markStatsDirty() {}
  };
  context.window = context;
  vm.createContext(context);
  ['js/util.js', 'js/strings_data.js', 'js/strings.js', 'js/data.js', 'js/status.js', 'js/formula.js', 'js/battlefield.js', 'js/combat.js', 'js/skills.js', 'js/talents.js'].forEach((file) => {
    vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), context, { filename: file });
  });
  context.G = {
    player: {
      level: 999, xp: 0, reincarnations: 3,
      gold: 10000000,
      skillMastery: { level: 0, xp: 0 },
      talents: { levels: {} },
      loadout: []
    },
    stage: { current: 1 }
  };
  return context;
}

test('技能熟練度：經驗升級與上限封頂，不再產生技能點', () => {
  const c = loadGameContext();
  const p = c.G.player;
  assert.equal(c.totalSkillPoints, undefined);
  c.gainSkillMasteryXp(c.skillMasteryXpForLevel(0)); // 升 1 級
  assert.equal(p.skillMastery.level, 1);
  assert.equal(p.skillPoints, undefined);
  // 上限封頂
  p.skillMastery.level = c.SKILL_MASTERY_MAX_LEVEL;
  c.gainSkillMasteryXp(999999999);
  assert.equal(p.skillMastery.level, c.SKILL_MASTERY_MAX_LEVEL);
  assert.equal(p.skillMastery.xp, 0);
});


test('技能熟練度未升級時也刷新技能面板進度', () => {
  const c = loadGameContext();
  c.UI.dirty.skills = false;
  c.gainSkillMasteryXp(1);
  assert.equal(c.G.player.skillMastery.xp, 1);
  assert.equal(c.UI.dirty.skills, true);
});

test('熟練度經驗需求依參數表：⌊A×L^B+C⌋', () => {
  const c = loadGameContext();
  /* A／B／C 由使用者調整（1240／3／20 → 600／3／10），讀參數 */
  const f = (l) => Math.floor(c.SKILL_MASTERY_XP_A * Math.pow(l, c.SKILL_MASTERY_XP_B) + c.SKILL_MASTERY_XP_C);
  assert.ok(c.SKILL_MASTERY_XP_A > 0 && c.SKILL_MASTERY_XP_B > 0);
  for (const l of [0, 1, 10, 300]) assert.equal(c.skillMasteryXpForLevel(l), f(l));
  assert.ok(c.skillMasteryXpForLevel(10) > c.skillMasteryXpForLevel(1), '需求隨等級遞增');
});

test('新角色0轉1→1000級的打怪經驗依比例換成熟練度，等級與點數一致，存讀保留', () => {
  const { createEngine } = require('../scripts/sim/engine.js');
  const e = createEngine({ seed: 1031 }).boot(null), c = e.ctx;
  let xp = 0;
  for (let level = 1; level < 1000; level++) xp += c.xpForLevel(level);
  /* 角色升級需求與熟練度參數都由使用者調整過（原本對應熟練度 300 級），改以公式推導期望值 */
  const mxp = Math.round(xp * c.SKILL_MASTERY_XP_RATE / 100);
  const start = JSON.parse(JSON.stringify(c.G.player.skillMastery));   // 新角色起始熟練度（現為 2 級）
  let lv = start.level, rest = start.xp + mxp;
  while (lv < c.SKILL_MASTERY_MAX_LEVEL && rest >= c.skillMasteryXpForLevel(lv)) { rest -= c.skillMasteryXpForLevel(lv); lv++; }
  if (lv >= c.SKILL_MASTERY_MAX_LEVEL) rest = 0;
  assert.ok(lv > start.level);
  c.gainXp(xp);
  c.gainSkillMasteryXp(mxp);
  assert.equal(c.G.player.level, 1000);
  assert.equal(c.G.player.reincarnations, 0);
  assert.equal(c.G.player.skillMastery.level, lv);
  assert.equal(c.G.player.skillMastery.xp, rest);
  assert.equal(e.panel('skills').skills2.points.total, lv);
  const reloaded = createEngine({ seed: 1032 }).boot(JSON.parse(e.saveJson()));
  assert.deepEqual(JSON.parse(JSON.stringify(reloaded.ctx.G.player.skillMastery)), { level: lv, xp: rest });
});

test('提高需求不倒扣既有熟練度等級與經驗，後續按新需求累積', () => {
  const { createEngine } = require('../scripts/sim/engine.js');
  const e = createEngine({ seed: 1031 }).boot(null);
  e.ctx.G.player.skillMastery = { level: 400, xp: 1000 };
  const reloaded = createEngine({ seed: 1032 }).boot(JSON.parse(e.saveJson()));
  assert.deepEqual(JSON.parse(JSON.stringify(reloaded.ctx.G.player.skillMastery)), { level: 400, xp: 1000 });
  reloaded.ctx.gainSkillMasteryXp(1000);
  assert.equal(reloaded.ctx.G.player.skillMastery.level, 400);
  assert.equal(reloaded.ctx.G.player.skillMastery.xp, 2000);
  assert.equal(reloaded.panel('skills').skills2.points.total, 400);
});
