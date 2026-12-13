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
  assert.ok(c.TASKS.length>=54,'任務表之後持續追加（現 '+c.TASKS.length+' 筆）');
  /* 12-08 起尾段又加了 35～150 層的封魔塔任務；這裡只驗最早加入的 1、20 層，序號隨前面插入而位移不釘 */
  assert.deepEqual(plain(c.TASKS.filter(t=>t.type==='towerFloor'&&t.count<=20).map(t=>
    [t.order===c.TASKS.indexOf(t)+1,t.param||'',t.count,t.rewardType,t.rewardParam,t.rewardQty])),[
    [true,'',1,'equip','4|1|1',2],
    [true,'',20,'equip','5|150|2',1]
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

/* 格式 12 當時的任務表：由現表撤回 taskReorderEarlyForgeV1（格式 14）、移除屬性投點（格式 13）
   與 2026-12-08「平衡調整」在尾段插入的 35～150 層封魔塔任務（那次沒有升存檔格式）。 */
function schema12Tasks(c){
  const list=Array.from(c.TASKS),cur=list.slice(3,8);
  [6,7,3,4,5].forEach((old,k)=>{list[old]=cur[k];});
  return list.filter(t=>t.type!=='attributePoints'&&!(t.type==='towerFloor'&&t.count>=35));
}
test('格式3全部47個合法索引保留既有任務身份與已領狀態，插入邊界接新任務且冪等', () => {
  const {c}=setup();
  const list12=schema12Tasks(c),key=t=>t.name;
  assert.equal(list12.length,54,'格式 12 的任務表應為 54 筆');
  assert.equal(new Set(list12.map(key)).size,54,'任務名稱可當身份');
  /* 格式 3 當時的任務表：格式 9 的表把「強化至+10」放回第 15 項（格式 10 搬到第 24 項），
     再移除格式 4～12 插入的任務（封魔塔 1／20 層、熔爐 3 零件、任意 5 顆、藍晶石、綠寶石、兩個雙防）。 */
  const enhance=list12.find(t=>t.type==='equipSlots'&&t.param==='0|0|10');
  const list9=list12.filter(t=>t.type!=='defenseBoth'&&t!==enhance);list9.splice(14,0,enhance);
  const inserted=new Set(list12.filter(t=>t.type==='defenseBoth'||t.type==='towerFloor'
    ||(t.type==='forgeParts'&&t.count===3)||(t.type==='socketCount'&&(t.count===5&&!t.param||t.param==='kyanite'||t.param==='emerald'))).map(key));
  const list3=list9.filter(t=>!inserted.has(key(t)));
  assert.equal(list3.length,46,'格式 3 的任務表應為 46 筆（索引 0～46，46＝全部領完）');
  const upTo12={version:12,migrations:c.SAVE_SCHEMA_MIGRATIONS.filter(m=>m.to<=12)};
  for(let idx=0;idx<=46;idx++){
    const data=c.newGameState();data.saveSchema=3;data.taskState={idx};
    const gold=data.player.gold,scrap=data.player.scrap,highest=data.tower.highest;
    const mid=JSON.parse(JSON.stringify(data));c.applySaveSchemaMigrations(mid,3,upTo12);
    const w=mid.taskState.idx,claimed=new Set(list12.slice(0,w).map(key));
    if(mid.taskState.enhance10AlreadyClaimed)claimed.add(key(enhance));
    for(const t of list3.slice(0,idx))assert.ok(claimed.has(key(t)),'舊索引'+idx+'：已領的'+t.name+'不能再領');
    if(idx<46)assert.ok(!claimed.has(key(list3[idx])),'舊索引'+idx+'：下一個未領的'+list3[idx].name+'不能被略過');
    for(const name of claimed)assert.ok(list3.slice(0,idx).some(t=>key(t)===name)||inserted.has(name),'舊索引'+idx+'：只有新插入的任務可以略過（'+name+'）');
    const out=c.migrateSave(data);
    const from12=c.newGameState();from12.saveSchema=12;from12.taskState=plain(mid.taskState);
    assert.deepEqual(plain(out.taskState),plain(c.migrateSave(from12).taskState),'舊索引'+idx+'與格式12最終一致');
    assert.equal(out.player.gold,gold);assert.equal(out.player.scrap,scrap);assert.equal(out.tower.highest,highest);
    assert.equal(out.saveSchema,c.SAVE_SCHEMA_VERSION);assert.deepEqual(plain(c.migrateSave(out).taskState),plain(out.taskState));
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
