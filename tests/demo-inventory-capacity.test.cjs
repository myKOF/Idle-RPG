'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');
const { createEngine } = require('../scripts/sim/engine');
const { csvParse } = require('../tools/config_tables.cjs');
const root = path.resolve(__dirname, '..');

test('Demo 初始300格、正式版100格，兩者擴充購買次數均為0且首購價格相同', () => {
  for (const [edition, cap] of [['full', 100], ['demo', 300]]) {
    const e = createEngine({ seed: 42, edition }).boot(null), c = e.ctx;
    assert.equal(c.G.player.invUpgrades, 0);
    assert.equal(c.inventoryCapacityWithTalents(), cap);
    assert.equal(e.panel('inv').cap, cap);
    assert.equal(c.inventoryExpandCost(0), 20200);
    c.G.player.gold = 20200;
    assert.equal(e.cmd('player.buyInvUpgrade').result.cap, cap + 1);
    assert.equal(c.G.player.gold, 0);
    assert.equal(c.G.player.invUpgrades, 1);
    assert.equal(e.panel('inv').cap, cap + 1);
    const restored = createEngine({ seed: 42, edition }).boot(JSON.parse(e.saveJson()));
    assert.equal(restored.ctx.G.player.invUpgrades, 1);
    assert.equal(restored.panel('inv').cap, cap + 1);
  }
});

test('Demo 背包收至300格即滿，擴充後新增1格可收納', () => {
  const e = createEngine({ seed: 42, edition: 'demo' }).boot(null), c = e.ctx;
  c.G.inventory = Array.from({ length: 299 }, (_, i) => ({ id: 'locked-' + i, locked: true, rarity: 6 }));
  const item = { id: 'last', locked: true, rarity: 6, level: 1, slot: 'weapon', affixes: [] };
  assert.equal(c.addToInventory(item), true);
  assert.equal(c.G.inventory.length, 300);
  const spare = { ...item, id: 'overflow' };
  assert.equal(c.addToInventory(spare), false);
  assert.equal(c.G.inventory.length, 300);
  assert.equal(c.G.inventory.includes(item), true);
  c.G.player.gold = 1e12;
  assert.equal(e.cmd('player.buyInvUpgrade').result.cap, 301);
  assert.equal(c.addToInventory({ ...item, id: 'extra' }), true);
  assert.equal(c.G.inventory.length, 301);
});

test('Demo 保留既有擴充次數且總容量仍受原上限限制，不多收費或重複送格', () => {
  const e = createEngine({ seed: 42, edition: 'demo' }).boot(null), c = e.ctx;
  c.G.player.invUpgrades = 12;
  const restored = createEngine({ seed: 42, edition: 'demo' }).boot(JSON.parse(e.saveJson()));
  assert.equal(restored.panel('inv').cap, 312);
  assert.equal(restored.ctx.G.player.invUpgrades, 12);
  const again = createEngine({ seed: 42, edition: 'demo' }).boot(JSON.parse(restored.saveJson()));
  assert.equal(again.panel('inv').cap, 312);
  c.G.player.invUpgrades = 699;
  c.G.player.gold = 1e20;
  assert.equal(e.cmd('player.buyInvUpgrade').result.cap, 1000);
  const gold = c.G.player.gold;
  assert.ok(e.cmd('player.buyInvUpgrade').result.err);
  assert.equal(c.G.player.gold, gold);
  assert.equal(c.G.player.invUpgrades, 700);
  assert.equal(e.panel('inv').cap, 1000);
});

test('Demo 技能全解鎖開關由參數表控制，關閉即恢復門檻並使快取失效', () => {
  for (const edition of ['demo', 'full']) {
    const e = createEngine({ seed: 42, edition }).boot(null), c = e.ctx;
    const ui = fs.readFileSync(path.join(root, 'js/ui.js'), 'utf8');
    const progressStart = ui.indexOf('function sgUiUnlockProgress(');
    vm.runInContext(ui.slice(progressStart, ui.indexOf('function sgUiTotalLevel(', progressStart)), c);
    const start = ui.indexOf('function skillTowerUnlockHintHTML(');
    vm.runInContext(ui.slice(start, ui.indexOf('/* 終極進化【修羅亂舞】', start)), c);
    const snap = { skills2: { progress: { level: 1, reinc: 0, towerHighest: 0 } } };
    const option = c.SKILLS2.thrust.ult[0];
    c.G.player.skills2.levels.bloodrage = [2, 0, 0, 0, 0, 0, 0];
    assert.equal(c.skills2Levels('bloodrage')[0], edition === 'demo' ? 2 : 0);
    if (edition === 'demo') assert.equal(c.skillTowerUnlockHintHTML(option, snap), '');
    c.DEMO_SKILL_UNLOCK = 0;
    assert.equal(c.demoSkillsUnlocked(), false);
    assert.equal(c.skills2Levels('bloodrage')[0], 0);
    assert.match(c.skillTowerUnlockHintHTML(option, snap), /需通關/);
    c.DEMO_SKILL_UNLOCK = 1;
    assert.equal(c.skills2Levels('bloodrage')[0], edition === 'demo' ? 2 : 0);
    assert.equal(c.G.player.skills2.levels.bloodrage[0], 2);
  }
});

test('Excel／CSV含Demo容量300與解鎖1，具名錨點可擾動且正式版基礎容量保持100', () => {
  const source = fs.readFileSync(path.join(root, 'config/CSV/game_parameters.csv'), 'utf8');
  const rows = csvParse(source), find = name => rows.find(r => r[2] === '11-Demo版' && r[3] === name);
  assert.equal(Number(find('Demo 初始背包容量')[6]), 300);
  assert.equal(Number(find('Demo 技能全解鎖')[6]), 1);
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-inventory-'));
  const csv = path.join(temp, 'params.csv');
  try {
    const modified = source.replace(find('Demo 初始背包容量').join(','),
      find('Demo 初始背包容量').map((v, i) => i === 6 ? '456' : v).join(','))
      .replace(find('Demo 技能全解鎖').join(','),
        find('Demo 技能全解鎖').map((v, i) => i === 6 ? '0' : v).join(','));
    assert.notEqual(source, modified);
    fs.writeFileSync(csv, modified);
    const result = execFileSync(process.execPath, ['tools/apply_params.cjs'], {
      cwd: root, encoding: 'utf8', env: { ...process.env, PARAMS_CSV: csv }
    });
    assert.match(result, /將變更 2、錨點問題 0/);
    assert.match(result, /DEMO_INVENTORY_CAP：300 → 456/);
    assert.match(result, /DEMO_SKILL_UNLOCK：1 → 0/);
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
  const data = fs.readFileSync(path.join(root, 'js/data.js'), 'utf8')
    .replace('var DEMO_INVENTORY_CAP = 300;', 'var DEMO_INVENTORY_CAP = 456;');
  for (const [edition, cap] of [['full', 100], ['demo', 456], [undefined, 100]]) {
    const c = vm.createContext({ GAME_EDITION: edition });
    vm.runInContext(data, c);
    assert.equal(c.INVENTORY_CAP, cap);
  }
});
