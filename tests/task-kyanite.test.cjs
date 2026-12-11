'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const {createEngine}=require('../scripts/sim/engine');
const plain=value=>JSON.parse(JSON.stringify(value));
function boot(){return createEngine({seed:821}).boot(null);}
function goal(c){const d=c.TASKS.find(t=>t.type==='socketCount'&&t.param==='kyanite');assert.ok(d,'Task表應有藍晶石任務');return d;}

test('第17項緊接5顆任意鑲嵌，固定兩顆3級藍晶石，Excel／CSV同源檢查由task-skills覆蓋',()=>{
  const c=boot().ctx,d=goal(c);
  assert.equal(c.TASKS.length,54);assert.equal(c.TASKS[16].type,'socketCount');assert.equal(c.TASKS[16].count,5);
  assert.deepEqual(plain(d),{order:18,name:'鑲嵌2顆藍晶石',type:'socketCount',param:'kyanite',count:2,
    rewardType:'gem',rewardParam:'3|kyanite',rewardQty:2,rewardLabel:'3級藍晶石×2'});
});

test('藍晶石1～10級皆算，可混級；其他種類、背包、其他方案與融合寶石不算',()=>{
  const c=boot().ctx,eq=c.activeEquipment(),d={type:'socketCount',param:'kyanite'};
  const helmet=c.makeEquipment(1,{slot:'helmet',rarity:4,level:1});eq.helmet=helmet;
  const bag=c.makeEquipment(1,{slot:'helmet',rarity:4,level:1});
  bag.sockets=[{type:'kyanite',level:1},{type:'kyanite',level:10}];c.G.inventory.push(bag);
  for(let level=1;level<=10;level++){
    helmet.sockets=[{type:'kyanite',level},{type:'kyanite',level:11-level},{type:'ruby',level:3},{fused:{id:'fused-mp',stats:{mpRegen:5}}},null];
    assert.equal(c.taskProgressFor(d),2,'藍晶石等級'+level);
    assert.equal(c.taskProgressFor({type:'socketCount'}),4,'舊任意寶石仍含融合寶石');
    assert.equal(c.taskProgressFor({type:'socketCount',param:'ruby'}),1);
  }
  c.G.equipActive=1;assert.equal(c.taskProgressFor(d),0);c.G.equipActive=0;
  helmet.sockets[1]=null;assert.equal(c.taskProgressFor(d),1);
});

test('固定種類獎勵不抽隨機且恰給2顆3級藍晶石；舊等級單參數仍逐顆隨機',()=>{
  const c=boot().ctx,before=plain(c.G.player.gems);let calls=0;
  c.randomGemTypeForLevel=level=>{assert.equal(level,c.G.player.level);calls++;return 'ruby';};
  c.taskGrantReward({rewardType:'gem',rewardParam:'3|kyanite',rewardQty:2});
  assert.equal(calls,0);assert.equal(c.gemCount('kyanite',3),(before.kyanite?.[3]||0)+2);
  for(const type of Object.keys(c.GEM_TYPES))for(let lv=1;lv<=10;lv++)if(type!=='kyanite'||lv!==3){
    assert.equal(c.gemCount(type,lv),before[type]?.[lv]||0,type+'等級'+lv);
  }
  const ruby=c.gemCount('ruby',3);
  c.taskGrantReward({rewardType:'gem',rewardParam:'3',rewardQty:3});
  assert.equal(calls,3);assert.equal(c.gemCount('ruby',3),ruby+3);
});

test('Worker真鑲拔混合1與10級，未滿2顆拒領，成功發獎／存讀／防重領',()=>{
  const e=boot(),c=e.ctx,d=goal(c);c.G.taskState.idx=17;c.G.player.gold=1e9;
  const items=['helmet','chest'].map(slot=>{const it=c.makeEquipment(1,{slot,rarity:4,level:1});c.activeEquipment()[slot]=it;return it;});
  c.addGem('kyanite',1,1);c.addGem('kyanite',10,1);c.addGem('ruby',1,1);
  assert.equal(e.cmd('gem.socket',{itemId:items[0].id,type:'kyanite',level:1,index:0}).result,null);
  assert.equal(e.cmd('gem.socket',{itemId:items[1].id,type:'ruby',level:1,index:0}).result,null);
  assert.equal(c.taskProgressFor(d),1);assert.ok(e.cmd('task.claim').result.err);
  assert.equal(e.cmd('gem.unsocket',{itemId:items[1].id,index:0}).result,true);
  assert.equal(e.cmd('gem.socket',{itemId:items[1].id,type:'kyanite',level:10,index:0}).result,null);
  assert.equal(e.panel('task').tasks[17].ready,true);
  assert.equal(e.cmd('gem.unsocket',{itemId:items[0].id,index:0}).result,true);
  assert.equal(c.taskProgressFor(d),1);assert.ok(e.cmd('task.claim').result.err);
  assert.equal(e.cmd('gem.socket',{itemId:items[0].id,type:'kyanite',level:1,index:0}).result,null);
  const waiting=createEngine({seed:821}).boot(JSON.parse(e.saveJson()));assert.equal(waiting.panel('task').tasks[17].ready,true);
  const gems=plain(c.G.player.gems),n=c.gemCount('kyanite',3);
  assert.equal(e.cmd('task.claim').result.claimed,18);assert.equal(c.gemCount('kyanite',3),n+2);
  assert.equal(c.gemCount('kyanite',1),gems.kyanite[1]);assert.equal(c.gemCount('kyanite',10),gems.kyanite[10]);
  assert.ok(e.cmd('task.claim').result.err);assert.equal(c.gemCount('kyanite',3),n+2);
  const loaded=createEngine({seed:821}).boot(JSON.parse(e.saveJson())).ctx;
  assert.equal(loaded.G.taskState.idx,18);assert.equal(loaded.gemCount('kyanite',3),n+2);assert.equal(loaded.taskProgressFor(d),2);
});

test('歷史格式7→9全部51個合法索引維持任務身份與已領狀態，邊界接藍晶石且冪等',()=>{
  const c=boot().ctx,layout=Array.from(c.TASKS).filter(t=>t.type!=='attributePoints').map(t=>({...t,order:t.order-1})).filter(t=>t.type!=='defenseBoth');layout.splice(14,0,layout.splice(23,1)[0]);
  const previous=layout.filter(t=>t.param!=='kyanite'&&t.param!=='emerald');
  for(let idx=0;idx<=50;idx++){
    const data=c.migrateSave(c.newGameState());data.saveSchema=7;data.taskState.idx=idx;
    const before=plain(data),out=data;c.applySaveSchemaMigrations(out,7,{version:9,migrations:c.SAVE_SCHEMA_MIGRATIONS.filter(m=>m.to<=9)});let want=idx>17?idx+1:idx;if(want>18)want++;
    assert.equal(out.taskState.idx,want,'舊索引'+idx);assert.equal(out.saveSchema,9);
    if(idx<50&&idx!==17)assert.equal(layout[want].name,previous[idx].name);
    for(const claimed of previous.slice(0,idx))assert.ok(layout.findIndex(t=>t.name===claimed.name)<want);
    delete before.saveSchema;delete before.taskState;
    const rest=plain(out);delete rest.saveSchema;delete rest.taskState;assert.deepEqual(rest,before);
    c.applySaveSchemaMigrations(out,9,{version:9,migrations:c.SAVE_SCHEMA_MIGRATIONS.filter(m=>m.to<=9)});assert.equal(out.taskState.idx,want);
  }
  for(const idx of [0,16,17,18,19,20,51,52]){const data=c.newGameState();data.taskState.idx=idx;assert.equal(c.migrateSave(data).taskState.idx,idx);}
});

test('藍晶石任務沿socketCount導引至裝備鑲嵌入口',()=>{
  const c=boot().ctx;let tab,target;
  const node={getClientRects:()=>[{}],matches:()=>false,closest:()=>null,focus(){}};
  const context={UI:{},$id:id=>id==='ui-shell'?{classList:{contains:()=>false}}:{hidden:false,querySelectorAll:selector=>{target=selector;return [];}},
    document:{querySelector:()=>node},getComputedStyle:()=>({visibility:'visible'}),closeQuestModal(){},switchTab:v=>{tab=v;},
    window:{addEventListener(){},removeEventListener(){}},MutationObserver:class{observe(){}disconnect(){}}};
  vm.runInNewContext(fs.readFileSync(require.resolve('../js/quest-guide.js'),'utf8'),context);
  context.QuestGuide.follow(goal(c));assert.equal(tab,'equip');assert.equal(target,'[data-act="toggle-socket"]');
});
