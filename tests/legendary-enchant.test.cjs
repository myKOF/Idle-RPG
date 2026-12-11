'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createEngine } = require('../scripts/sim/engine.js');
const plain = value => JSON.parse(JSON.stringify(value));
function setup(rarity = 6, double = false) {
  const e = createEngine({ seed: 104 }).boot(null), c = e.ctx;
  c.setCombatPaused(true);
  c.G.player.reincarnations = 5;
  c.G.player.ancientEssence = 100000;
  assert.equal(c.forgeSetOperation('enchant'), null);
  const it = c.makeEquipment(100, { rarity, slot:'helmet', level:100 });
  const pool = Array.from(c.passiveKeysForItem(it));
  it.passive = { key:pool[0] };
  if (double) it.imprint = { kind:'legendary', passive:{key:pool[3]} };
  c.G.inventory.push(it);
  assert.equal(c.forgePlaceItem(it.id), null);
  return {e, c, it, pool};
}
function cmd(c, key, args = {}) {
  const result = c.runCommand('forge.' + key, args);
  assert.equal(result.ok, true, result.err);
  return result.result;
}
function target(c, index, key) { assert.equal(cmd(c, 'setEnchantTarget', {slotIndex:index, passiveKey:key}), null); }
test('五轉入口與指令門檻，非法品質及缺少傳奇欄位不搬動裝備', () => {
  const e = createEngine({seed:3}).boot(null), c=e.ctx;
  c.G.player.reincarnations=4;
  assert.ok(cmd(c,'setOperation',{mode:'enchant'}));
  assert.ok(!e.panel('forge').modes.includes('enchant'));
  c.G.player.reincarnations=5;
  assert.equal(cmd(c,'setOperation',{mode:'enchant'}),null);
  assert.ok(e.panel('forge').modes.includes('enchant'));
  for(let rarity=0;rarity<6;rarity++) {
    const it=c.makeEquipment(100,{rarity});c.G.inventory.push(it);
    assert.ok(cmd(c,'placeItem',{itemId:it.id}));assert.ok(c.G.inventory.includes(it));
  }
  const it=c.makeEquipment(100,{rarity:6});delete it.passive;c.G.inventory.push(it);
  assert.ok(cmd(c,'placeItem',{itemId:it.id}));
  assert.ok(!c.divineForgeItemEligible({kind:'gem',rarity:6},'enchant'));
});
for(const [rarity,cost] of [[6,100],[7,200],[8,300],[9,400],[10,600],[11,1000]]) {
  test('R'+rarity+'每兩秒只扣'+cost+'太古精華，命中保留裝備與其他資料',()=>{
    const {e,c,it,pool}=setup(rarity);target(c,0,pool[1]);c.pick=arr=>arr.includes(pool[1])?pool[1]:arr[0];
    const original=plain(it), gold=c.G.player.gold,dust=c.G.player.dust,essence=c.G.player.ancientEssence;
    assert.equal(cmd(c,'start'),null);assert.equal(e.panel('forge').craftProgress.durationMs,2000);
    e.stepSeconds(1.9);assert.equal(c.G.player.ancientEssence,essence);assert.equal(it.passive.key,pool[0]);
    e.stepSeconds(.1);assert.equal(it.passive.key,pool[1]);assert.equal(c.G.player.ancientEssence,essence-cost);
    assert.equal(c.G.forge.crafting,undefined);assert.equal(c.G.player.gold,gold);assert.equal(c.G.player.dust,dust);
    original.passive.key=pool[1];assert.deepEqual(plain(it),original);
    assert.equal(c.G.forge.slots[0],it);e.stepSeconds(6);assert.equal(c.G.player.ancientEssence,essence-cost);
  });
}
test('雙格同輪付雙倍，一格先命中即鎖定深橘狀態，下一輪只付單倍',()=>{
  const {e,c,it,pool}=setup(6,true);target(c,0,pool[1]);target(c,1,pool[2]);
  const draws=[pool[1],pool[4],pool[2]];let n=0;c.pick=arr=>{const key=draws[n++];assert.ok(arr.includes(key));return key;};
  const before=c.G.player.ancientEssence;
  cmd(c,'start');e.stepSeconds(2);
  assert.equal(it.passive.key,pool[1]);assert.equal(it.imprint.passive.key,pool[4]);
  assert.deepEqual(plain(c.divineForgeEnchantInfo(c.G.forge).matched),[true,false]);
  assert.equal(e.panel('forge').rate.materialCost,100);assert.equal(c.G.player.ancientEssence,before-200);
  e.stepSeconds(2);assert.equal(it.passive.key,pool[1]);assert.equal(it.imprint.passive.key,pool[2]);
  assert.equal(c.G.player.ancientEssence,before-300);assert.equal(n,3);assert.equal(c.G.forge.crafting,undefined);
});
test('兩格同輪命中只扣一次雙倍材料，刻印資料與裝備保留且不再開下一輪',()=>{
  const {e,c,it,pool}=setup(9,true);target(c,0,pool[1]);target(c,1,pool[2]);
  const draws=[pool[1],pool[2]];let n=0;c.pick=arr=>{const value=draws[n++];assert.ok(arr.includes(value));return value;};
  const before=c.G.player.ancientEssence,original=plain(it);cmd(c,'start');e.stepSeconds(2);
  original.passive.key=pool[1];original.imprint.passive.key=pool[2];assert.deepEqual(plain(it),original);
  assert.equal(c.G.player.ancientEssence,before-800);assert.equal(c.G.forge.crafting,undefined);
  e.stepSeconds(4);assert.equal(n,2);assert.equal(c.G.player.ancientEssence,before-800);
});
test('目標不可重覆／越界／停用／真言專屬，不完整目標拒絕開始且不扣料',()=>{
  const {c,pool}=setup(6,true), before=c.G.player.ancientEssence;
  target(c,1,pool[2]);assert.ok(cmd(c,'start'));
  assert.ok(cmd(c,'setEnchantTarget',{slotIndex:0,passiveKey:pool[2]}));
  for(const key of ['unknown',...Object.keys(c.LEGACY_LEGENDARY_DISABLED),...Object.keys(c.RUNEWORD_ONLY_LEGENDARY)]) {
    assert.ok(cmd(c,'setEnchantTarget',{slotIndex:0,passiveKey:key}));
  }
  assert.equal(c.runCommand('forge.setEnchantTarget',{slotIndex:2,passiveKey:pool[1]}).ok,false);
  assert.equal(c.G.player.ancientEssence,before);
});
test('單格已是目標不重洗，雙格已命中一格從單倍起算；兩格結果不重覆',()=>{
  const {e,c,it,pool}=setup(6,true);target(c,0,pool[0]);target(c,1,pool[2]);
  c.pick=arr=>{assert.ok(!arr.includes(pool[0]));return pool[2];};
  const before=c.G.player.ancientEssence;cmd(c,'start');e.stepSeconds(2);
  assert.equal(c.G.player.ancientEssence,before-100);assert.equal(it.passive.key,pool[0]);
  assert.ok(cmd(c,'start'));
  target(c,0,pool[1]);target(c,1,pool[4]);c.pick=arr=>arr[0];cmd(c,'start');e.stepSeconds(2);
  assert.notEqual(it.passive.key,it.imprint.passive.key);
});
test('材料不足或結算前被花掉即停下，沒有負數、免費隨機或裝備損失',()=>{
  for(const midJob of [false,true]) {
    const {e,c,it,pool}=setup(11,true);target(c,0,pool[1]);target(c,1,pool[2]);
    let draws=0;c.pick=arr=>{draws++;return arr[0];};
    if(midJob)assert.equal(cmd(c,'start'),null);
    c.G.player.ancientEssence=1999;
    if(midJob)e.stepSeconds(2);else assert.ok(cmd(c,'start'));
    assert.equal(draws,0);assert.equal(c.G.player.ancientEssence,1999);assert.equal(c.G.forge.slots[0],it);assert.equal(c.G.forge.crafting,undefined);
  }
  const {e,c,pool}=setup();target(c,0,pool[1]);c.pick=arr=>arr[0];c.G.player.ancientEssence=100;
  cmd(c,'start');e.stepSeconds(4);assert.equal(c.G.player.ancientEssence,0);assert.equal(c.G.forge.crafting,undefined);
});
test('開始後拒絕重入／換模式／換目標／取回，手動停止立即取消未結算輪並安全退回',()=>{
  const {e,c,it,pool}=setup();target(c,0,pool[1]);const essence=c.G.player.ancientEssence;
  cmd(c,'start');
  for(const [name,args] of [['start',{}],['setOperation',{mode:'imprint'}],['setEnchantTarget',{slotIndex:0,passiveKey:pool[2]}],['unloadAll',{}],['removeItem',{slotIndex:0}],['setStones',{count:1}]])assert.ok(cmd(c,name,args));
  e.stepSeconds(1);assert.equal(cmd(c,'stopEnchant'),null);e.stepSeconds(3);
  assert.equal(c.G.player.ancientEssence,essence);assert.equal(it.passive.key,pool[0]);
  assert.equal(cmd(c,'setOperation',{mode:'imprint'}),null);assert.equal(c.G.inventory.filter(x=>x.id===it.id).length,1);assert.equal(c.G.forge.enchantTargets,undefined);
});
test('讀檔保留雙目標與已命中欄位，過期最多一輪，選單暫停保留剩餘時間',()=>{
  const {e,c,pool}=setup(6,true);target(c,0,pool[0]);target(c,1,pool[2]);cmd(c,'start');e.stepSeconds(1);
  const loaded=createEngine({seed:104}).boot(JSON.parse(e.saveJson())),d=loaded.ctx;
  assert.deepEqual(plain(d.G.forge.enchantTargets),[pool[0],pool[2]]);
  d.pick=arr=>arr.find(x=>x!==pool[2]);
  let now=d.G.forge.crafting.startedAt+3600000;d.Date.now=()=>now;
  const before=d.G.player.ancientEssence;d.forgeTick(now);assert.equal(d.G.player.ancientEssence,before-100);assert.equal(d.G.forge.crafting.startedAt,now);
  now+=500;d.setMenuPaused(true);now+=120000;assert.equal(loaded.panel('forge').craftProgress.elapsedMs,500);
  d.setMenuPaused(false);d.forgeTick(now+1499);assert.equal(d.G.player.ancientEssence,before-100);
  d.forgeTick(now+1500);assert.equal(d.G.player.ancientEssence,before-200);
});
test('純投影不消耗材料；來源表參數、UI目標格及兩秒動畫共用同一計時',()=>{
  const {e,c,it,pool}=setup();target(c,0,pool[1]);const before=e.saveJson();e.panel('forge');e.panel('forge');assert.equal(e.saveJson(),before);
  const ui=fs.readFileSync(path.join(__dirname,'../js/ui.js'),'utf8');
  assert.match(ui,/stage.style.setProperty\('--forge-duration'/);
  assert.match(ui,/forgeEnchantTargetHTML/);assert.match(ui,/matched \? ' is-matched'/);
  assert.ok(c.passiveKeysForItem(it).every(key=>!c.LEGACY_LEGENDARY_DISABLED[key]&&!c.RUNEWORD_ONLY_LEGENDARY[key]));
});
test('調整表內對應的費用與時間後，權威結算與進度同步採用新參數',()=>{
  const {e,c,it,pool}=setup(8);target(c,0,pool[1]);
  c.DIVINE_FORGE.enchantR8Cost=123;c.DIVINE_FORGE.enchantDurationMs=400;
  c.pick=arr=>pool[1];const before=c.G.player.ancientEssence;
  assert.equal(e.panel('forge').rate.materialCost,123);cmd(c,'start');
  assert.equal(e.panel('forge').craftProgress.durationMs,400);
  e.stepSeconds(.3);assert.equal(c.G.player.ancientEssence,before);
  e.stepSeconds(.1);assert.equal(c.G.player.ancientEssence,before-123);assert.equal(it.passive.key,pool[1]);
});
