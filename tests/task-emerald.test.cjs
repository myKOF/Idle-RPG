'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createEngine}=require('../scripts/sim/engine');
const plain=v=>JSON.parse(JSON.stringify(v));
function boot(){return createEngine({seed:941}).boot(null);}
function goal(c){const d=c.TASKS.find(t=>t.type==='socketCount'&&t.param==='emerald');assert.ok(d,'Task表應有綠寶石任務');return d;}

test('第18項緊接藍晶石，任意等級綠寶石2顆獎勵固定3級黑曜石2顆',()=>{
  const c=boot().ctx,d=goal(c);assert.equal(c.TASKS.length,54);assert.equal(c.TASKS[17].param,'kyanite');
  assert.deepEqual(plain(d),{order:19,name:'鑲嵌2顆綠寶石',type:'socketCount',param:'emerald',count:2,
    rewardType:'gem',rewardParam:'3|onyx',rewardQty:2,rewardLabel:'3級黑曜石×2'});
  assert.equal(c.GEM_TYPES.onyx.name,'黑曜石');
});

test('綠寶石1～10級和混級皆計數，藍晶石與黑曜石不可代替',()=>{
  const c=boot().ctx,it=c.makeEquipment(1,{slot:'helmet',rarity:4,level:1});c.activeEquipment().helmet=it;
  for(let level=1;level<=10;level++){
    it.sockets=[{type:'emerald',level},{type:'emerald',level:11-level},{type:'kyanite',level:3},{type:'onyx',level:3}];
    assert.equal(c.taskProgressFor({type:'socketCount',param:'emerald'}),2);
  }
});

test('Worker真鑲拔後才達成，固定領黑曜石而非綠寶石；保存與重讀不重領',()=>{
  const e=boot(),c=e.ctx,d=goal(c);c.G.taskState.idx=18;c.G.player.gold=1e9;
  const items=['helmet','chest'].map(slot=>{const it=c.makeEquipment(1,{slot,rarity:4,level:1});c.activeEquipment()[slot]=it;return it;});
  c.addGem('emerald',1,1);c.addGem('emerald',10,1);
  assert.equal(e.cmd('gem.socket',{itemId:items[0].id,type:'emerald',level:1,index:0}).result,null);
  assert.equal(c.taskProgressFor(d),1);assert.ok(e.cmd('task.claim').result.err);
  assert.equal(e.cmd('gem.socket',{itemId:items[1].id,type:'emerald',level:10,index:0}).result,null);
  assert.equal(e.panel('task').tasks[18].ready,true);
  assert.equal(e.cmd('gem.unsocket',{itemId:items[0].id,index:0}).result,true);
  assert.equal(c.taskProgressFor(d),1);assert.ok(e.cmd('task.claim').result.err);
  assert.equal(e.cmd('gem.socket',{itemId:items[0].id,type:'emerald',level:1,index:0}).result,null);
  const waiting=createEngine({seed:941}).boot(JSON.parse(e.saveJson()));assert.equal(waiting.panel('task').tasks[18].ready,true);
  const before=plain(c.G.player.gems),n=c.gemCount('onyx',3);
  assert.equal(e.cmd('task.claim').result.claimed,19);assert.equal(c.gemCount('onyx',3),n+2);
  assert.deepEqual(plain(c.G.player.gems.emerald),before.emerald);
  for(const type of Object.keys(c.GEM_TYPES))for(let lv=1;lv<=10;lv++)if(type!=='onyx'||lv!==3)assert.equal(c.gemCount(type,lv),before[type]?.[lv]||0);
  assert.ok(e.cmd('task.claim').result.err);assert.equal(c.gemCount('onyx',3),n+2);
  const loaded=createEngine({seed:941}).boot(JSON.parse(e.saveJson())).ctx;
  assert.equal(loaded.G.taskState.idx,19);assert.equal(loaded.gemCount('onyx',3),n+2);assert.equal(loaded.taskProgressFor(d),2);
});

test('歷史格式8→9全部52個合法索引維持原任務身份，插入點接綠寶石且冪等',()=>{
  const c=boot().ctx,layout=Array.from(c.TASKS).filter(t=>t.type!=='attributePoints').map(t=>({...t,order:t.order-1})).filter(t=>t.type!=='defenseBoth');layout.splice(14,0,layout.splice(23,1)[0]);const previous=layout.filter(t=>t.param!=='emerald');
  for(let idx=0;idx<=51;idx++){
    const data=c.migrateSave(c.newGameState());data.saveSchema=8;data.taskState.idx=idx;
    const before=plain(data),out=data;c.applySaveSchemaMigrations(out,8,{version:9,migrations:c.SAVE_SCHEMA_MIGRATIONS.filter(m=>m.to<=9)});const want=idx>18?idx+1:idx;
    assert.equal(out.taskState.idx,want,'格式8索引'+idx);assert.equal(out.saveSchema,9);
    if(idx<51&&idx!==18)assert.equal(layout[want].name,previous[idx].name);
    for(const claimed of previous.slice(0,idx))assert.ok(layout.findIndex(t=>t.name===claimed.name)<want);
    const rest=plain(out);delete rest.saveSchema;delete rest.taskState;delete before.saveSchema;delete before.taskState;assert.deepEqual(rest,before);
    c.applySaveSchemaMigrations(out,9,{version:9,migrations:c.SAVE_SCHEMA_MIGRATIONS.filter(m=>m.to<=9)});assert.equal(out.taskState.idx,want);
  }
});
