'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {createEngine} = require('../scripts/sim/engine');
const plain = value => JSON.parse(JSON.stringify(value));
function setup() {
  const e = createEngine({seed: 317}).boot(null), c = e.ctx;
  const def = c.TASKS.find(t => t.type === 'forgeParts' && t.count === 3);
  assert.ok(def, 'Task表應包含裝上3個熔爐零件');
  c.G.taskState.idx = c.TASKS.indexOf(def);
  return {e,c,def};
}
function install(e,c,furnaceId) {
  const partKey = Object.keys(c.PART_TYPES).find(k => c.PART_TYPES[k].node === 'salvage');
  c.G.factory.partLevels[partKey] = 1;
  assert.equal(e.cmd('newforge.installPart',{furnaceId,partKey}).result,null);
}

test('新增第7項緊接精良自動分解，獎勵1件1級1星太古獨特裝備，原4零件任務保持', () => {
  const {c,def} = setup();
  assert.equal(c.TASKS.length,54);
  assert.deepEqual(plain(def),{order:8,name:'裝上3個熔爐零件',type:'forgeParts',count:3,
    rewardType:'equip',rewardParam:'3|1|1',rewardQty:1,rewardLabel:'1星太古獨特1級裝備×1'});
  assert.equal(c.TASKS[6].type,'forgeFineAuto');
  assert.equal(c.TASKS[8].type,'skillEquipCount');
  const original=c.TASKS.find(t=>t.type==='forgeParts'&&t.count===4);
  assert.ok(original);assert.equal(original.order,23);
  assert.equal(original.rewardType,'essence');assert.equal(original.rewardQty,50);
});

test('真正Worker裝卸跨爐合計3件才達成，領獎一次且裝備與進度存讀保持', () => {
  const {e,c,def}=setup();
  c.G.player.gold=1e10;
  assert.equal(e.cmd('newforge.addFurnace').result,null);
  const [first,second]=c.G.newForge.furnaces;
  const taskIndex=def.order-1;
  const inventoryBefore=c.G.inventory.length;
  assert.equal(c.taskProgressFor(def),0);
  assert.ok(e.cmd('task.claim').result.err);
  install(e,c,first.id);install(e,c,first.id);
  assert.equal(c.taskProgressFor(def),2);
  assert.equal(e.panel('task').tasks[taskIndex].ready,false);
  assert.ok(e.cmd('task.claim').result.err);
  assert.equal(c.G.inventory.length,inventoryBefore);
  const partKey=Object.keys(c.PART_TYPES).find(k=>c.PART_TYPES[k].node==='salvage');
  c.G.factory.partLevels[partKey]=10;
  assert.equal(c.taskProgressFor(def),2,'零件等級不能代替裝配數量');
  install(e,c,second.id);
  assert.equal(c.taskProgressFor(def),3);
  assert.equal(e.panel('task').tasks[taskIndex].ready,true);
  assert.equal(e.cmd('newforge.uninstallPart',{furnaceId:second.id,slotIndex:0}).result,true);
  assert.equal(c.taskProgressFor(def),2);
  assert.ok(e.cmd('task.claim').result.err,'卸下後未滿3個不能領');
  install(e,c,second.id);
  const waiting=createEngine({seed:317}).boot(JSON.parse(e.saveJson()));
  assert.equal(waiting.ctx.G.taskState.idx,taskIndex);
  assert.equal(waiting.panel('task').tasks[taskIndex].ready,true);
  assert.equal(e.cmd('task.claim').result.claimed,def.order);
  const items=c.G.inventory.slice(inventoryBefore);
  assert.equal(items.length,1);
  assert.equal(items[0].rarity,3);assert.equal(items[0].level,1);
  assert.equal(c.getItemAncientCount(items[0]),1);
  assert.equal(c.G.taskState.idx,taskIndex+1);
  assert.ok(e.cmd('task.claim').result.err,'下一項強化裝備未達成，不可重領');
  assert.equal(c.G.inventory.length,inventoryBefore+1);
  const loaded=createEngine({seed:317}).boot(JSON.parse(e.saveJson()));
  assert.equal(loaded.ctx.G.taskState.idx,taskIndex+1);
  assert.equal(loaded.ctx.taskProgressFor(def),3);
  assert.equal(loaded.ctx.getItemAncientCount(loaded.ctx.G.inventory.at(-1)),1);
});

test('格式5全部49個舊索引維持任務身份與已領狀態，插入邊界接新任務且冪等', () => {
  const {c}=setup();
  const previous=Array.from(c.TASKS).filter(t=>t.type!=='attributePoints').map(t=>({...t,order:t.order-1})).filter(t=>t.type!=='defenseBoth'&&t.order!==7&&t.order!==17&&t.order!==18&&t.order!==19);
  for(let idx=0;idx<=48;idx++){
    const data=c.migrateSave(c.newGameState());data.saveSchema=5;data.taskState.idx=idx;
    const before=plain(data);
    const out=c.migrateSave(data);
    let want=idx>6?idx+1:idx;if(want>16)want++;if(want>17)want++;if(want>18)want++;
    assert.equal(out.taskState.idx,want,'舊索引'+idx);
    assert.equal(out.saveSchema,9);
    if(idx<48&&idx!==6&&idx!==15)assert.equal(c.TASKS[want].name,previous[idx].name);
    for(const claimed of previous.slice(0,idx))assert.ok(c.TASKS.findIndex(t=>t.name===claimed.name)<want);
    assert.deepEqual(plain(out.inventory),before.inventory);
    assert.equal(out.player.gold,before.player.gold);
    assert.equal(out.player.scrap,before.player.scrap);
    assert.deepEqual(plain(out.newForge),before.newForge);
    assert.equal(c.migrateSave(out).taskState.idx,want);
  }
  for(const idx of [0,5,6,7,8,16,17,18,49,50]){
    const data=c.newGameState();data.taskState.idx=idx;
    assert.equal(c.migrateSave(data).taskState.idx,idx,'格式9不再平移');
  }
});

test('任務導引前往熔爐並定位零件裝配按鈕', () => {
  const {def}=setup();let tab,target;
  const node={classList:{add(){},remove(){}},getClientRects:()=>[{}],matches:()=>false,closest:()=>null,focus(){}};
  const context={UI:{},$id:id=>id==='ui-shell'?{classList:{contains:()=>false}}:{hidden:false,querySelectorAll:selector=>{target=selector;return [];}},
    document:{querySelector:()=>node},getComputedStyle:()=>({visibility:'visible'}),
    closeQuestModal(){},switchTab:value=>{tab=value;},window:{addEventListener(){},removeEventListener(){}},
    MutationObserver:class{observe(){}disconnect(){}}};
  vm.runInNewContext(fs.readFileSync(require.resolve('../js/quest-guide.js'),'utf8'),context);
  context.QuestGuide.follow(def);assert.equal(tab,'newforge');assert.equal(target,'[data-nf-partsopen]');
});
