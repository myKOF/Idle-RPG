'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const {createEngine}=require('../scripts/sim/engine');
const {useTaskFormat13}=require('./helpers/task-v13.cjs');
const plain=v=>JSON.parse(JSON.stringify(v));
function boot(){return createEngine({seed:1103}).boot(null);}
function goal(c){const d=c.TASKS.find(t=>t.type==='defenseBoth');assert.ok(d,'Task來源應有物理與魔法防禦皆達50');return d;}

test('第25項緊接全身+10，要求物魔防皆50、固定2顆3級鑽石',()=>{
  const c=boot().ctx,d=goal(c);assert.equal(c.TASKS.length,54);assert.equal(c.TASKS[24].param,'0|0|10');
  assert.deepEqual(plain(d),{order:26,name:'將物理及魔法防禦提升至50',type:'defenseBoth',count:50,
    rewardType:'gem',rewardParam:'3|diamond',rewardQty:2,rewardLabel:'3級鑽石×2'});
  assert.equal(c.GEM_TYPES.diamond.stat,'defFlat');
});

test('判定同時讀取權威物防與魔防，任一未達50都不算；包含小數邊界與純讀',()=>{
  const c=boot().ctx,d={type:'defenseBoth'};let calls=0;
  for(const [def,mdef,want] of [[49,50,49],[50,49,49],[0,999,0],[999,0,0],[49.999,100,49],[100,49.999,49],[50,50,50],[51,123,51],[199.999,200,199],[200,199.999,199],[200,200,200],[501,200,200]]){
    const stats={def,mdef},before=plain(c.G);calls=0;c.getStats=()=>{calls++;return stats;};
    assert.equal(c.taskProgressFor(d),want);assert.equal(calls,1);assert.deepEqual(plain(c.G),before);
    assert.deepEqual(stats,{def,mdef});
  }
});

test('實際Worker鑲嵌才更新雙防與任務，單邊／卸下拒領、成功只給3級物防寶石2顆',()=>{
  const e=boot(),c=e.ctx,d=goal(c);c.G.taskState.idx=25;c.G.player.gold=1e9;
  const it=c.makeEquipment(1,{slot:'helmet',rarity:0,level:1});it.affixes=[];it.sockets=[null,null];c.activeEquipment().helmet=it;c.markStatsDirty();
  assert.ok(c.getStats().def<50&&c.getStats().mdef<50,'新角色夾具起始雙防低於門檻');
  c.addGem('diamond',5,1);c.addGem('lapis',5,1);
  assert.equal(e.cmd('gem.socket',{itemId:it.id,type:'diamond',level:5,index:0}).result,null);
  assert.ok(c.getStats().def>=50);assert.ok(c.getStats().mdef<50);assert.ok(e.cmd('task.claim').result.err);
  assert.equal(e.cmd('gem.socket',{itemId:it.id,type:'lapis',level:5,index:1}).result,null);
  assert.ok(c.getStats().def>=50&&c.getStats().mdef>=50);
  assert.equal(e.panel('task').tasks[25].ready,true);assert.equal(c.taskQuickView().ready,true);
  assert.equal(e.cmd('gem.unsocket',{itemId:it.id,index:1}).result,true);assert.ok(e.cmd('task.claim').result.err);
  assert.equal(e.cmd('gem.socket',{itemId:it.id,type:'lapis',level:5,index:1}).result,null);
  const waiting=createEngine({seed:1103}).boot(JSON.parse(e.saveJson()));assert.equal(waiting.panel('task').tasks[25].ready,true);
  const before=plain(c.G.player.gems),n=c.gemCount('diamond',3);
  assert.equal(e.cmd('task.claim').result.claimed,26);assert.equal(c.gemCount('diamond',3),n+2);
  for(const type of Object.keys(c.GEM_TYPES))for(let lv=1;lv<=10;lv++)if(type!=='diamond'||lv!==3)assert.equal(c.gemCount(type,lv),before[type]?.[lv]||0);
  assert.ok(e.cmd('task.claim').result.err,'後續首層塔尚未通關，不能重領');
  const loaded=createEngine({seed:1103}).boot(JSON.parse(e.saveJson())).ctx;assert.equal(loaded.G.taskState.idx,26);assert.equal(loaded.gemCount('diamond',3),n+2);
});

test('格式10全部53個索引及全身+10已領標記保持，插入點接雙防任務且冪等',()=>{
  const c=boot().ctx; useTaskFormat13(c);
  const previous=Array.from(c.TASKS).filter(t=>t.type!=='attributePoints').map(t=>({...t,order:t.order-1})).filter(t=>t.type!=='defenseBoth');
  for(const ahead of [false,true])for(let idx=0;idx<=52;idx++){
    const data=c.migrateSave(c.newGameState());data.saveSchema=10;data.taskState={idx};if(ahead&&idx<23)data.taskState.enhance10AlreadyClaimed=true;
    const before=plain(data),out=c.migrateSave(data);let want=idx>24?idx+1:idx;if(want>26)want++;if(want>1)want++;
    assert.equal(out.taskState.idx,want,'舊索引'+idx);assert.equal(out.saveSchema,13);
    assert.equal(!!out.taskState.enhance10AlreadyClaimed,!!before.taskState.enhance10AlreadyClaimed);
    if(idx<52&&idx!==1&&idx!==24&&idx!==25)assert.equal(c.TASKS[want].name,previous[idx].name);
    const rest=plain(out);delete before.taskState;delete before.saveSchema;delete rest.taskState;delete rest.saveSchema;assert.deepEqual(rest,before);
    assert.equal(c.migrateSave(out).taskState.idx,want);
  }
  for(const idx of [0,22,23,24,25,26,27,28,53,54]){const data=c.newGameState();data.taskState.idx=idx;assert.equal(c.migrateSave(data).taskState.idx,idx);}
});

test('原格式9已領+10的中段玩家到達第25項仍須完成雙防任務，不再領+10金幣',()=>{
  const e=boot(),c=e.ctx,saved=plain(e.state());saved.saveSchema=9;saved.taskState={idx:23};c.G=c.migrateSave(saved);
  for(const slot of c.SLOT_LIST)c.activeEquipment()[slot]=c.makeEquipment(1,{slot:slot.startsWith('weapon')?'weapon':slot.replace(/2$/,''),weaponType:'dagger',rarity:3,level:1});
  const gold=c.G.player.gold;
  assert.equal(c.G.taskState.idx,23);assert.equal(c.taskPanelData().tasks[24].claimed,true);
  const result=e.cmd('task.claim').result;assert.equal(result.claimed,24);assert.equal(result.next,26);assert.equal(c.G.taskState.idx,25);assert.equal(c.G.player.gold,gold);
});

test('雙防任務導引前往角色屬性頁',()=>{
  const c=boot().ctx;let tab;
  const node={getClientRects:()=>[{}],matches:()=>false,closest:()=>null,focus(){}};
  const ctx={UI:{},$id:id=>id==='ui-shell'?{classList:{contains:()=>false}}:{hidden:false,querySelectorAll:()=>[]},document:{querySelector:()=>node},
    getComputedStyle:()=>({visibility:'visible'}),closeQuestModal(){},switchTab:value=>{tab=value;},window:{addEventListener(){},removeEventListener(){}},MutationObserver:class{observe(){}disconnect(){}}};
  vm.runInNewContext(fs.readFileSync(require.resolve('../js/quest-guide.js'),'utf8'),ctx);ctx.QuestGuide.follow(goal(c));assert.equal(tab,'char');
});

test('第27項緊接封魔塔第1層，雙防200獎勵固定3級青金石3顆',()=>{
  const c=boot().ctx,d=c.TASKS.find(t=>t.type==='defenseBoth'&&t.count===200);
  assert.equal(c.TASKS[26].type,'towerFloor');assert.equal(c.TASKS[26].count,1);
  assert.deepEqual(plain(d),{order:28,name:'將物理及魔法防禦提升至200',type:'defenseBoth',count:200,
    rewardType:'gem',rewardParam:'3|lapis',rewardQty:3,rewardLabel:'3級青金石×3'});
  assert.equal(c.GEM_TYPES.lapis.stat,'mdefFlat');
});

test('雙防200實際Worker進度：單邊200不算，雙邊達標只發3顆3級魔防寶石',()=>{
  const e=boot(),c=e.ctx,d=c.TASKS.find(t=>t.type==='defenseBoth'&&t.count===200);assert.ok(d);c.G.taskState.idx=27;c.G.player.gold=1e9;
  const it=c.makeEquipment(1,{slot:'helmet',rarity:0,level:1});it.affixes=[];it.sockets=[null,null];c.activeEquipment().helmet=it;c.markStatsDirty();
  assert.ok(c.getStats().def<200&&c.getStats().mdef<200);
  c.addGem('diamond',7,1);c.addGem('lapis',7,1);
  assert.equal(e.cmd('gem.socket',{itemId:it.id,type:'diamond',level:7,index:0}).result,null);
  assert.ok(c.getStats().def>=200&&c.getStats().mdef<200);assert.ok(e.cmd('task.claim').result.err);
  assert.equal(e.cmd('gem.socket',{itemId:it.id,type:'lapis',level:7,index:1}).result,null);
  assert.equal(e.panel('task').tasks[27].ready,true);
  assert.equal(e.cmd('gem.unsocket',{itemId:it.id,index:0}).result,true);assert.ok(e.cmd('task.claim').result.err);
  assert.equal(e.cmd('gem.socket',{itemId:it.id,type:'diamond',level:7,index:0}).result,null);
  const before=plain(c.G.player.gems),n=c.gemCount('lapis',3);
  assert.equal(e.cmd('task.claim').result.claimed,28);assert.equal(c.gemCount('lapis',3),n+3);
  for(const type of Object.keys(c.GEM_TYPES))for(let lv=1;lv<=10;lv++)if(type!=='lapis'||lv!==3)assert.equal(c.gemCount(type,lv),before[type]?.[lv]||0);
  assert.ok(e.cmd('task.claim').result.err);const loaded=createEngine({seed:1103}).boot(JSON.parse(e.saveJson())).ctx;
  assert.equal(loaded.G.taskState.idx,28);assert.equal(loaded.gemCount('lapis',3),n+3);assert.ok(loaded.taskProgressFor(d)>=200);
});

test('格式11中間版本全部54個合法索引保持，邊界接雙防200且不重領',()=>{
  const c=boot().ctx; useTaskFormat13(c);
  const previous=Array.from(c.TASKS).filter(t=>t.type!=='attributePoints').map(t=>({...t,order:t.order-1})).filter(t=>!(t.type==='defenseBoth'&&t.count===200));
  for(let idx=0;idx<=53;idx++){
    const data=c.migrateSave(c.newGameState());data.saveSchema=11;data.taskState={idx};
    const before=plain(data),out=c.migrateSave(data);let want=idx>26?idx+1:idx;if(want>1)want++;
    assert.equal(out.taskState.idx,want,'格式11索引'+idx);assert.equal(out.saveSchema,13);
    if(idx<53&&idx!==1&&idx!==26)assert.equal(c.TASKS[want].name,previous[idx].name);
    const rest=plain(out);delete before.taskState;delete before.saveSchema;delete rest.taskState;delete rest.saveSchema;assert.deepEqual(rest,before);
    assert.equal(c.migrateSave(out).taskState.idx,want);
  }
});
