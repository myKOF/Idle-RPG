'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createEngine}=require('../scripts/sim/engine');
const plain=value=>JSON.parse(JSON.stringify(value));
function setup(){
  const e=createEngine({seed:419}).boot(null),c=e.ctx;
  const def=c.TASKS.find(t=>t.type==='socketCount'&&t.count===5);
  assert.ok(def,'Task表應新增5顆鑲嵌任務');
  c.G.taskState.idx=c.TASKS.indexOf(def);
  return {e,c,def};
}
function level3(c){return Object.keys(c.GEM_TYPES).reduce((n,key)=>n+c.gemCount(key,3),0);}

test('第17項緊接合成寶石2次，5顆任意鑲嵌獎勵任意3級寶石3顆，原4顆任務保持',()=>{
  const {c,def}=setup();
  assert.ok(c.TASKS.length>=54,'任務表之後持續追加（現 '+c.TASKS.length+' 筆）');
  assert.equal(c.TASKS[15].type,'composeCount');assert.equal(c.TASKS[15].count,2);
  assert.deepEqual(plain(def),{order:17,name:'裝備任意鑲嵌寶石5顆',type:'socketCount',count:5,
    rewardType:'gem',rewardParam:'3',rewardQty:3,rewardLabel:'任意3級寶石×3'});
  assert.ok(c.TASKS.find(t=>t.type==='socketCount'&&t.count===4));
});

test('Worker真鑲拔只計目前穿戴的5顆，4顆不可領，獎勵恰3顆3級且存讀不重領',()=>{
  const {e,c,def}=setup();
  c.G.player.gold=1e10;
  const type=Object.keys(c.GEM_TYPES).find(k=>c.GEM_TYPES[k].enabled!==false);
  c.addGem(type,1,20);
  const items=['helmet','chest','gloves','boots','belt'].map(slot=>{
    const it=c.makeEquipment(1,{slot,rarity:4,level:1});
    c.activeEquipment()[slot]=it;c.ensureSockets(it);assert.ok(it.sockets.length>0);
    return it;
  });
  const spare=c.makeEquipment(1,{slot:'helmet',rarity:4,level:1});
  spare.sockets=[{type,level:1},{type,level:1}];c.G.inventory.push(spare);
  assert.equal(c.taskProgressFor(def),0,'背包裝備與寶石庫存不能代替穿戴鑲嵌');
  for(const item of items.slice(0,4))assert.equal(e.cmd('gem.socket',{itemId:item.id,type,index:0,level:1}).result,null);
  assert.equal(c.taskProgressFor(def),4);assert.ok(e.cmd('task.claim').result.err);
  assert.equal(e.cmd('gem.socket',{itemId:items[4].id,type,index:0,level:1}).result,null);
  assert.equal(e.panel('task').tasks[16].ready,true);
  assert.equal(e.cmd('gem.unsocket',{itemId:items[4].id,index:0}).result,true);
  assert.equal(c.taskProgressFor(def),4);assert.ok(e.cmd('task.claim').result.err);
  assert.equal(e.cmd('gem.socket',{itemId:items[4].id,type,index:0,level:1}).result,null);
  assert.equal(c.taskProgressFor(def),5,'拔下再裝不累加');
  const waiting=createEngine({seed:419}).boot(JSON.parse(e.saveJson()));
  assert.equal(waiting.ctx.G.taskState.idx,16);assert.equal(waiting.panel('task').tasks[16].ready,true);
  const before=level3(c),inventory=c.G.inventory.length;
  assert.equal(e.cmd('task.claim').result.claimed,17);
  assert.equal(level3(c),before+3);assert.equal(c.G.inventory.length,inventory);
  assert.ok(e.cmd('task.claim').result.err,'後續藍晶石任務未達成，不能重領');
  assert.equal(level3(c),before+3);
  const loaded=createEngine({seed:419}).boot(JSON.parse(e.saveJson())).ctx;
  assert.equal(loaded.G.taskState.idx,17);assert.equal(level3(loaded),before+3);
});

test('格式6中間版本的全部50個索引保留既有任務身份與已領狀態，插入點接寶石任務',()=>{
  const {c}=setup();
  /* 格式 7～9 插入寶石鑲嵌、藍晶石、祖母綠三個任務；之後（10～14）又有搬移、插入、重排，
     由各自的測試負責。這裡先只跑到格式 9 驗插入公式，再驗完整遷移與「從格式 9 接著遷移」一致。 */
  const upTo9={version:9,migrations:c.SAVE_SCHEMA_MIGRATIONS.filter(m=>m.to<=9)};
  for(let idx=0;idx<=49;idx++){
    const base=c.migrateSave(c.newGameState());base.saveSchema=6;base.taskState={idx};
    let want=idx>16?idx+1:idx;if(want>17)want++;if(want>18)want++;
    const mid=JSON.parse(JSON.stringify(base));c.applySaveSchemaMigrations(mid,6,upTo9);
    assert.equal(mid.taskState.idx,want,'格式6索引'+idx+'→格式9');
    const before=plain(base);
    const out=c.migrateSave(JSON.parse(JSON.stringify(base)));
    assert.equal(out.saveSchema,c.SAVE_SCHEMA_VERSION);
    const from9=c.migrateSave(Object.assign(c.migrateSave(c.newGameState()),{saveSchema:9,taskState:{idx:want}}));
    assert.deepEqual(plain(out.taskState),plain(from9.taskState),'格式6索引'+idx+'與格式9索引'+want+'最終一致');
    assert.deepEqual(plain(out.player.gems),before.player.gems);
    assert.deepEqual(plain(out.inventory),before.inventory);
    assert.deepEqual(plain(c.migrateSave(out).taskState),plain(out.taskState),'再讀一次不再位移');
  }
});
