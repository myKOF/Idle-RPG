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
  assert.ok(c.TASKS.length>=54,'任務表之後持續追加（現 '+c.TASKS.length+' 筆）');
  /* 2026-12-13 taskReorderEarlyForgeV1 把熔爐兩項移到前面（現第 5 項），仍緊接精良自動分解 */
  const at=c.TASKS.indexOf(def);
  assert.deepEqual(plain(def),{order:at+1,name:'裝上3個熔爐零件',type:'forgeParts',count:3,
    rewardType:'equip',rewardParam:'3|1|1',rewardQty:1,rewardLabel:'1星太古獨特1級裝備×1',guideNote:def.guideNote});
  assert.ok(!def.guideNote||typeof def.guideNote==='string','導引說明（使用者後加）為選填文字');
  assert.equal(c.TASKS[at-1].type,'forgeFineAuto');
  const original=c.TASKS.find(t=>t.type==='forgeParts'&&t.count===4);
  assert.ok(original);assert.ok(c.TASKS.indexOf(original)>at,'原 4 零件任務在後面');
  assert.equal(original.rewardType,'essence');assert.ok(original.rewardQty>0);   // 精華數量由使用者調整（50 → 300）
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
  /* 格式 6～9 插入熔爐零件、寶石鑲嵌、藍晶石、祖母綠；之後（10～14）又有搬移、插入、重排，
     由各自的測試負責。這裡先只跑到格式 9 驗插入公式，再驗完整遷移與「從格式 9 接著遷移」一致。 */
  const upTo9={version:9,migrations:c.SAVE_SCHEMA_MIGRATIONS.filter(m=>m.to<=9)};
  for(let idx=0;idx<=48;idx++){
    const data=c.migrateSave(c.newGameState());data.saveSchema=5;data.taskState={idx};
    const before=plain(data);
    let want=idx>6?idx+1:idx;if(want>16)want++;if(want>17)want++;if(want>18)want++;
    const mid=JSON.parse(JSON.stringify(data));c.applySaveSchemaMigrations(mid,5,upTo9);
    assert.equal(mid.taskState.idx,want,'舊索引'+idx+'→格式9');
    const out=c.migrateSave(data);
    assert.equal(out.saveSchema,c.SAVE_SCHEMA_VERSION);
    const from9=c.migrateSave(Object.assign(c.migrateSave(c.newGameState()),{saveSchema:9,taskState:{idx:want}}));
    assert.deepEqual(plain(out.taskState),plain(from9.taskState),'舊索引'+idx+'與格式9索引'+want+'最終一致');
    assert.deepEqual(plain(out.inventory),before.inventory);
    assert.equal(out.player.gold,before.player.gold);
    assert.equal(out.player.scrap,before.player.scrap);
    assert.deepEqual(plain(out.newForge),before.newForge);
    assert.deepEqual(plain(c.migrateSave(out).taskState),plain(out.taskState),'再讀一次不再位移');
  }
  for(const idx of [0,5,6,7,8,16,17,18,49,50]){
    const data=c.newGameState();data.taskState.idx=idx;
    assert.equal(c.migrateSave(data).taskState.idx,idx,'目前格式不再平移');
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
