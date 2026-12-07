/* 裝備快照頁籤上「三套裝備各自的用途」：來源是策略的切套規則（equipSetSwitch），
   由 scripts/sim/equip_set_roles.js 算好寫進 run_summary.equipSetRoles，儀表板照著標。 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const { equipSetRoles } = require(path.join(ROOT, 'scripts/sim/equip_set_roles.js'));

test('依 home 與 encounter 推出每套的用途，同一套的多個用途依固定順序', () => {
  const pol = { rules: [{ id: 'x' }, { equipSetSwitch: { home: 0, encounter: { elite: 2, tower: 1, boss: 1 } } }] };
  assert.deepEqual(equipSetRoles(pol), { 0: ['field'], 1: ['boss', 'tower'], 2: ['elite'] });
  assert.deepEqual(equipSetRoles({ rules: [{ equipSetSwitch: { encounter: { boss: 0 } } }] }), { 0: ['field', 'boss'] });
  assert.equal(equipSetRoles({ rules: [] }), null, '沒有切套規則就不標');
  assert.equal(equipSetRoles(null), null);
});

test('現有每一份策略都推得出三套用途，且每套至少一個用途', () => {
  const dir = path.join(ROOT, 'scripts/sim');
  const files = fs.readdirSync(dir).filter((f) => /^policy\..+\.json$/.test(f));
  assert.ok(files.length >= 7);
  for (const f of files) {
    const pol = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    if (pol.fromSave) continue;                      // 照存檔擬的策略只用第 1 套（見 policy.manual.json fromSave_依據）
    const roles = equipSetRoles(pol);
    assert.ok(roles, f + ' 沒有切套規則');
    assert.ok(roles[0] && roles[0].includes('field'), f + ' 第 1 套應該是練功');
    for (const k of Object.keys(roles)) assert.ok(roles[k].length > 0, f);
  }
});

test('run_sim 寫進摘要、儀表板頁籤讀出來並在舊資料時退回讀策略檔', () => {
  const runSim = fs.readFileSync(path.join(ROOT, 'scripts/run_sim.js'), 'utf8');
  assert.match(runSim, /equipSetRoles: TRACE_PATH \? null : equipSetRoles\(/);
  const page = fs.readFileSync(path.join(ROOT, 'monte_carlo_app.html'), 'utf8');
  assert.match(page, /loadEquipSetRoles\(summary\)/);
  assert.match(page, /equipSetRoleText\(i\)/);
});

test('遊戲快照視窗有 seed 下拉選單：與主畫面的檢視對象同一份選項、互相同步，切換後重畫快照', () => {
  const page = fs.readFileSync(path.join(ROOT, 'monte_carlo_app.html'), 'utf8');
  assert.match(page, /<select id="snapSeedSelect" onchange="onSnapSeedChange\(\)">/);
  assert.match(page, /snapSel\.innerHTML = sel\.innerHTML;/, '選項沿用主畫面那一份');
  assert.match(page, /async function onSnapSeedChange\(\)[\s\S]*?await onBatchSeedChange\(\);[\s\S]*?openEquipmentSnapshotModal\(\);/);
  assert.match(page, /if \(snapSel\) snapSel\.value = sel\.value;/, '主畫面切換時同步快照選單');
});

test('分頁／工作列標題顯示模擬進度：進度放最前面，獨立輪詢（重新整理後也會動）', () => {
  const page = fs.readFileSync(path.join(ROOT, 'monte_carlo_app.html'), 'utf8');
  assert.match(page, /\(function simTitleProgress\(\) \{/);
  assert.match(page, /document\.title = `\$\{pct\}% 模擬中｜\$\{BASE_TITLE\}`/, '標題開頭就是總進度百分比');
  assert.match(page, /setInterval\(poll, 2000\)/);
});

test('最高場景的最高關卡：以已解鎖場景中最後一張的最高關為準，快照記下場景、最高關、上限', () => {
  const { createEngine } = require(path.join(ROOT, 'scripts/sim/engine.js'));
  const e = createEngine({ seed: 1 });
  e.boot(null);
  const c = e.ctx;
  /* 荒漠打通 → 冰原解鎖：最高場景換成冰原，最高關是冰原自己的關卡，不是荒漠的 100 */
  c.G.zoneProgress = c.G.zoneProgress || {};
  c.G.zoneProgress.desert = { current: 100, best: 100, cleared: 100 };
  c.G.zoneProgress.Icefield = { current: 12, best: 12, cleared: 11 };
  c.G.stage.zone = 'Icefield'; c.G.stage.best = 12; c.G.stage.current = 12;
  const list = c.ZONE_LIST;
  let idx = -1;
  for (let i = 0; i < list.length; i++) if (c.isZoneUnlocked(list[i])) idx = i;
  assert.equal(list[idx], 'Icefield');
  assert.equal(c.zoneBestProgress(list[idx]), 12);
  assert.equal(c.zoneMaxStage(list[idx]), 150);

  const runSim = fs.readFileSync(path.join(ROOT, 'scripts/run_sim.js'), 'utf8');
  assert.match(runSim, /function topZoneProgress\(\)/);
  assert.match(runSim, /\.\.\.topZoneProgress\(\)/, '每筆快照都要帶這三欄');
  const page = fs.readFileSync(path.join(ROOT, 'monte_carlo_app.html'), 'utf8');
  assert.match(page, /return `\$\{name\} \$\{tz\.best\}\/\$\{tz\.max\}`;/, '標示成「冰原 120/150」');
});
