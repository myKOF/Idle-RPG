const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadGameContext() {
  const root = path.resolve(__dirname, '..');
  const context = { console, Math: Object.create(Math) };
  vm.createContext(context);
  ['js/util.js', 'js/strings_data.js', 'js/strings.js', 'js/data.js', 'js/status.js', 'js/formula.js', 'js/battlefield.js', 'js/item.js'].forEach((file) => {
    vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), context, { filename: file });
  });
  // 附魔功能已關閉（data.js ENCHANT_ENABLED = false）但程式保留：本檔驗證的是保留下來的附魔邏輯（雙手 +1 附魔欄等），所以在這個環境把開關打開。
  vm.runInContext('ENCHANT_ENABLED = true;', context);
  return context;
}

/* 詞條／附魔／鑲孔數由使用者在品質表調整（2026-12 起為 12 階，含三個神鑄品質），
   測試不釘數值，只守「每階詞條數固定」與「生成的裝備照表」。 */
test('rarity table uses fixed affix counts and non-negative enchant/socket counts', () => {
  const context = loadGameContext();
  assert.ok(context.RARITIES.length >= 11);
  context.RARITIES.forEach((rarity) => {
    assert.equal(rarity.affix[0], rarity.affix[1], rarity.name + ' 詞條數固定');
    assert.ok(Number.isInteger(rarity.affix[0]) && rarity.affix[0] >= 1, rarity.name);
    assert.ok(Number.isInteger(rarity.enchants) && rarity.enchants >= 0, rarity.name);
    assert.ok(Number.isInteger(rarity.sockets) && rarity.sockets >= 0, rarity.name);
  });
  assert.ok(context.RARITIES[context.RARITIES.length - 1].affix[0] > context.RARITIES[0].affix[0], '最高品質詞條多於普通');
});

test('generated equipment has a fixed number of affixes and the configured sockets', () => {
  const context = loadGameContext();

  context.RARITIES.forEach((rarity, index) => {
    const item = context.makeEquipment(100, { rarity: index, level: 100, slot: 'chest' });
    assert.equal(item.affixes.length, rarity.affix[0], rarity.name);
    assert.equal(item.sockets.length, rarity.sockets, rarity.name);
    assert.equal(context.enchantCapFor(item), rarity.enchants, rarity.name);
  });
});
