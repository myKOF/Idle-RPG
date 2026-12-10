const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadContext() {
  const root = path.resolve(__dirname, '..');
  const context = { console, Math: Object.create(Math) };
  vm.createContext(context);
  for (const file of ['js/util.js', 'js/strings_data.js', 'js/strings.js', 'js/data.js', 'js/status.js', 'js/formula.js']) {
    vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), context, { filename: file });
  }
  return context;
}

test('混沌裝備是地圖掉落表中的 R10，不再使用特殊掉落常數', () => {
  const context = loadContext();

  assert.equal(context.fieldDropRatesFor(412, 1, 'god_battlefield')[10], 0);
  assert.equal(context.fieldDropRatesFor(413, 1, 'god_battlefield')[10], 1);
  assert.equal(context.fieldDropRatesFor(393, 1, 'god_chaos')[10], 1);
  assert.equal(context.fieldDropRatesFor(451, 1, 'god_sanctuary')[10], 1);
  assert.equal(typeof context.CHAOS_FIELD_DROP_PCT, 'undefined');
});

test('新版混沌神鑄基礎15%、每顆神性之石加1個百分點，至100%不多收',()=>{
 const c=loadContext();
 for(const [n,total,used] of [[0,15,0],[1,16,1],[85,100,85],[99,100,85]]){
  const info=c.divineForgeRateInfo({operation:'equip',slots:[{rarity:10}],stones:n},100);
  assert.equal(info.total,total);assert.equal(info.stones,used);assert.equal(info.cost,5e8);
 }
 assert.equal(c.isForgeableEquipmentRarity(10),true);assert.equal(c.isGodforgedRarity(11),true);
});

test('chaos forge parameters are present in the CSV source of truth', () => {
  const csv = fs.readFileSync(path.resolve(__dirname, '..', 'config/CSV/game_parameters.csv'), 'utf8');

  assert.doesNotMatch(csv, /5-野外裝備掉落,混沌裝備/);
  assert.match(csv, /6-新版神鑄,裝備神鑄每顆神性之石增加的成功率/);
  assert.match(csv, /6-新版神鑄,裝備神鑄基礎成功率,.*?,35,25,15,/);
  assert.match(csv, /6-新版神鑄,裝備神鑄金幣消耗,.*?,20000000,100000000,500000000,/);
  assert.doesNotMatch(csv, /6-神鑄,/);
  assert.match(csv, /表-稀有度,混沌/);
  assert.match(csv, /表-稀有度,神鑄混沌/);
});
