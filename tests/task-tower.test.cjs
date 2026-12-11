'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {createEngine} = require('../scripts/sim/engine');
const plain = value => JSON.parse(JSON.stringify(value));
function setup(floor = 1) {
  const e = createEngine({seed: 151}).boot(null), c = e.ctx, p = c.G.player;
  p.level = 1000; p.gold = 1e12;
  const def = c.TASKS.find(t => t.type === 'towerFloor' && t.count === floor);
  assert.ok(def, 'Task表應包含封魔塔第' + floor + '層任務');
  c.G.taskState.idx = c.TASKS.indexOf(def);
  return {e,c,p,def};
}

test('新增兩個封魔塔任務的參數與獎勵符合Task來源，原荒漠獎勵調整保持', () => {
  const {c} = setup();
  assert.equal(c.TASKS.length,54);
  assert.deepEqual(plain(c.TASKS.filter(t=>t.type==='towerFloor').map(t=>
    [t.order,t.param||'',t.count,t.rewardType,t.rewardParam,t.rewardQty])),[
    [26,'',1,'equip','4|1|1',2],
    [41,'',20,'equip','5|150|2',1]
  ]);
  const desert=c.TASKS.find(t=>t.type==='stageClear'&&t.param==='desert'&&t.count===50);
  assert.ok(desert);assert.equal(desert.order,29);
  assert.equal(desert.rewardParam,'4|50|2');assert.equal(desert.rewardQty,2);
});

test('進入挑戰、逃跑、戰敗及逾時均不會完成BOSS通關任務', () => {
  for(const reason of ['flee','death','timeout']){
    const {e,c,def}=setup();
    assert.equal(c.taskProgressFor(def),0);
    c.startTowerFight(1);
    assert.equal(c.G.tower.active,true);
    assert.equal(c.taskProgressFor(def),0);
    if(reason==='death')c.TOWER.player.hp=0;
    c.endTowerFight(false,reason);
    assert.equal(c.G.tower.highest,0,reason);
    assert.equal(c.taskQuickView().ready,false);
    assert.ok(e.cmd('task.claim').result.err);
  }
});

test('實際勝利結算才更新通關進度，首層任務發2件不同部位的1太古史詩1級裝備且不能重領', () => {
  const {e,c,def}=setup();
  const idx=c.TASKS.indexOf(def);
  c.startTowerFight(1);c.TOWER.boss.hp=0;c.endTowerFight(true);
  assert.equal(c.G.tower.highest,1);assert.equal(c.taskProgressFor(def),1);
  assert.equal(e.panel('task').tasks[idx].ready,true);
  const n=c.G.inventory.length;
  assert.equal(e.cmd('task.claim').result.claimed,def.order);
  const rewards=c.G.inventory.slice(n);
  assert.equal(rewards.length,2);
  assert.equal(new Set(rewards.map(it=>it.slot)).size,2);
  for(const it of rewards){
    assert.equal(it.rarity,4);assert.equal(it.level,1);assert.equal(c.getItemAncientCount(it),1);
  }
  const next=c.TASKS[idx+1],nextReady=c.taskQuickView().ready;
  assert.equal(next.type,'defenseBoth');assert.equal(next.count,200);
  const again=e.cmd('task.claim').result;
  if(nextReady)assert.equal(again.claimed,next.order);else assert.ok(again.err);
  assert.notEqual(again.claimed,def.order,'不能重領首層塔裝備獎勵');
  assert.equal(c.G.inventory.length,n+2);
  const loaded=createEngine({seed:151}).boot(JSON.parse(e.saveJson())).ctx;
  assert.equal(loaded.G.taskState.idx,idx+(nextReady?2:1));assert.equal(loaded.G.tower.highest,1);
});

test('二十層門檻前不達成，通關後發2太古傳奇150級裝備，更高通關亦符合', () => {
  const {e,c,def}=setup(20);
  c.G.tower.highest=19;
  assert.equal(c.taskProgressFor(def),19);assert.ok(e.cmd('task.claim').result.err);
  c.startTowerFight(20);c.TOWER.boss.hp=0;c.endTowerFight(true);
  assert.equal(c.taskProgressFor(def),20);assert.equal(c.taskQuickView().ready,true);
  const n=c.G.inventory.length;
  assert.equal(e.cmd('task.claim').result.claimed,42);
  const rewards=c.G.inventory.slice(n);
  assert.equal(rewards.length,1);
  assert.equal(rewards[0].rarity,5);assert.equal(rewards[0].level,150);assert.equal(c.getItemAncientCount(rewards[0]),2);
  assert.ok(e.cmd('task.claim').result.err);
  assert.equal(c.G.inventory.length,n+1);
  c.G.tower.highest=21;
  assert.equal(c.taskProgressFor(def),21);
});

test('格式3全部47個合法索引保留既有任務身份與已領狀態，插入邊界接新任務且冪等', () => {
  const {c}=setup();
  const previous=Array.from(c.TASKS).filter(t=>t.type!=='attributePoints').map(t=>({...t,order:t.order-1})).filter(t=>t.type!=='defenseBoth'&&t.type!=='towerFloor'&&t.order!==7&&t.order!==17&&t.order!==18&&t.order!==19);
  for(let idx=0;idx<=46;idx++){
    const data=c.newGameState();data.saveSchema=3;data.taskState.idx=idx;
    const gold=data.player.gold,scrap=data.player.scrap,highest=data.tower.highest;
    const out=c.migrateSave(data);
    const want=idx===46?54:idx===6?6:idx===15?16:idx===19?23:idx===33?40:c.TASKS.findIndex(t=>t.name===previous[idx].name);
    assert.equal(out.taskState.idx,want,'舊索引'+idx);
    for(const claimed of previous.slice(0,idx))assert.ok(c.TASKS.findIndex(t=>t.name===claimed.name)<want,'不能重領'+claimed.name);
    assert.equal(out.player.gold,gold);assert.equal(out.player.scrap,scrap);assert.equal(out.tower.highest,highest);
    assert.equal(out.saveSchema,c.SAVE_SCHEMA_VERSION);assert.equal(c.migrateSave(out).taskState.idx,want);
  }
  for(const idx of [0,19,20,33,34,35,48]){
    const data=c.newGameState();data.taskState.idx=idx;
    assert.equal(c.migrateSave(data).taskState.idx,idx);
  }
});

test('格式2全部舊索引先轉3再轉4，與完整讀檔一致，最舊已完成進度轉54', () => {
  const {c}=setup();
  for(let idx=0;idx<=43;idx++){
    const data=c.newGameState();data.saveSchema=2;data.taskState.idx=idx;
    const expected=plain(data);
    c.applySaveSchemaMigrations(expected,2,{version:3,migrations:c.SAVE_SCHEMA_MIGRATIONS.slice(0,2)});
    c.applySaveSchemaMigrations(expected,3);
    const out=c.migrateSave(data);
    assert.equal(out.taskState.idx,expected.taskState.idx);assert.equal(out.saveSchema,c.SAVE_SCHEMA_VERSION);
  }
  const legacy=c.newGameState();delete legacy.saveSchema;delete legacy.taskInsertChestRelicV1;legacy.taskState.idx=38;
  assert.equal(c.migrateSave(legacy).taskState.idx,55);
});

test('任務導引選擇正確樓層並保留鎖定入口限制', () => {
  const {c}=setup();let tab,selected,locked=false,blocked=0;
  const node={getClientRects:()=>[{}],matches:()=>locked,closest:()=>null,focus(){}};
  const ctx={UI:{},STR:()=>'',showFloatingText:()=>{blocked++},$id:id=>id==='ui-shell'?{classList:{contains:()=>false}}:{hidden:false,querySelectorAll:()=>[]},
    document:{querySelector:()=>node},getComputedStyle:()=>({visibility:'visible'}),closeQuestModal(){},
    switchTab:value=>{tab=value},towerSelectFloor:value=>{selected=value},window:{addEventListener(){},removeEventListener(){}},
    MutationObserver:class{observe(){}disconnect(){}}};
  vm.runInNewContext(fs.readFileSync(require.resolve('../js/quest-guide.js'),'utf8'),ctx);
  for(const floor of [1,20]){
    ctx.QuestGuide.follow(c.TASKS.find(t=>t.type==='towerFloor'&&t.count===floor));assert.equal(tab,'tower');assert.equal(selected,floor);
  }
  tab=null;selected=null;locked=true;
  ctx.QuestGuide.follow(c.TASKS.find(t=>t.type==='towerFloor'&&t.count===1),null,{detail:0});assert.equal(tab,null);assert.equal(selected,null);assert.equal(blocked,1);
});
