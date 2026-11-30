const test = require('node:test');
const { readExpanded } = require('./helpers/str-expand.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');

function loadFormulaContext() {
  const context = { console, Math };
  vm.createContext(context);
  ['js/util.js', 'js/strings_data.js', 'js/strings.js', 'js/data.js', 'js/status.js', 'js/formula.js', 'js/battlefield.js'].forEach((file) => {
    vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), context, { filename: file });
  });
  return context;
}

test('煉獄之塔 BOSS 魔種機率依樓層每層增加 2%，並限制在 100%', () => {
  const context = loadFormulaContext();
  assert.equal(context.demonSeedDropChanceForBoss(100), 0);
  assert.equal(context.demonSeedDropChanceForBoss(101), 10);
  assert.equal(context.demonSeedDropChanceForBoss(102), 12);
  assert.equal(context.demonSeedDropChanceForBoss(150), 100);
  assert.equal(context.demonSeedDropChanceForBoss(151), 0);
});

test('魔種掉落只接在煉獄 BOSS 通關流程，且 tips 與資源欄已標示', () => {
  const tower = readExpanded(path.join(root, 'js/tower.js'));
  const ui = readExpanded(path.join(root, 'js/ui.js'));
  const html = readExpanded(path.join(root, 'index.html'));
  const csv = fs.readFileSync(path.join(root, 'config/CSV/Zone_Stage_Drops.csv'), 'utf8');
  const params = readExpanded(path.join(root, 'tools/apply_params.cjs'));

  assert.match(tower, /demonSeedDropChanceForBoss\(floor\)/);
  assert.match(tower, /G\.player\.demonSeed/);
  assert.match(ui, /r-demon-seed/);
  assert.match(ui, /魔種.*煉獄之塔限定/);
  assert.match(html, /id="r-demon-seed"/);
  // 魔種掉落率逐層填在 Zone_Stage_Drops（封魔塔列的「魔種掉落率」），不再有公式常數
  assert.match(csv, /魔種掉落率/);
  assert.match(params, /ZD_DEMON_SEED/);
});
