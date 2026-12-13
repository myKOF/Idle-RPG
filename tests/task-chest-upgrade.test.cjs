'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { createEngine } = require('../scripts/sim/engine');
const plain = value => JSON.parse(JSON.stringify(value));
/* 任務表會由使用者增刪重排（2026-12 起 62 筆）；三種任務依類型與參數定位，不寫死序號與獎勵。 */
const KIND = {
  chestLevel: t => t.type === 'chestLevel' && t.param === '1',
  chestOpen: t => t.type === 'chestOpenCount',
  slots10: t => t.type === 'equipSlots' && t.param === '0|0|10'
};
function reward(p, def) { return def.rewardType === 'scrap' ? p.scrap : def.rewardType === 'gold' ? p.gold : null; }
function setup(kind) {
  const e = createEngine({seed: 113}).boot(null), c = e.ctx, p = c.G.player;
  p.gold = 1e12;
  const def = kind ? c.TASKS.find(KIND[kind]) : null;
  if (def) c.G.taskState.idx = c.TASKS.indexOf(def);
  return {e,c,p,def};
}
function fill(c, upgrade = 10) {
  const eq = c.activeEquipment();
  for (const slot of c.SLOT_LIST) {
    eq[slot] = c.makeEquipment(1,{slot:slot.replace(/2$/,''),rarity:0,level:1});
    eq[slot].upgrade = upgrade;
  }
  return eq;
}

test('Task新增三筆的類型、門檻與獎勵精確符合來源及使用者裁決', () => {
  const {c} = setup();
  const defs = Object.values(KIND).map(k => c.TASKS.find(k));
  assert.ok(defs.every(Boolean), '三種任務都要在表上');
  assert.deepEqual(defs.map(t => [t.type, t.param || '', t.count]), [
    ['chestLevel', '1', 20], ['chestOpenCount', '', 1], ['equipSlots', '0|0|10', 13]]);
  assert.ok(defs.every(t => t.rewardQty > 0 && t.rewardLabel));
  assert.ok(defs[0].order < defs[1].order, '先升寶箱再開寶箱');
});

test('指定青銅寶箱19級不達成，實際升到20級可領1500碎片；其他寶箱不算', () => {
  const {e,c,p,def} = setup('chestLevel');
  assert.equal(c.taskProgressFor(def),1);
  const other = c.chestState(2); other.on=true; other.lv=30;
  const bronze = c.chestState(1); bronze.lv=19;
  assert.equal(c.taskProgressFor(def),19);
  assert.ok(e.cmd('task.claim').result.err);
  const before = reward(p, def);
  assert.equal(e.cmd('chest.upgrade',{chestId:1}).result,null);
  assert.equal(c.taskProgressFor(def),20);
  assert.equal(e.panel('task').tasks[c.TASKS.indexOf(def)].ready,true);
  assert.equal(e.cmd('task.claim').result.claimed,def.order);
  if (before !== null) assert.equal(reward(p, def),before+def.rewardQty);
  const after = reward(p, def);
  assert.ok(e.cmd('task.claim').result.err,'下一個任務未完成，不能重領');
  assert.equal(reward(p, def),after);
  assert.equal(c.taskProgressFor({type:'chestLevel',param:'missing'}),0);
  other.on=false;
  assert.equal(c.taskProgressFor({type:'chestLevel',param:'2'}),0,'未解鎖寶箱不計');
});

test('任意寶箱一次開多個照累計，失敗不計；可領2000碎片並保存', () => {
  const {e,c,p,def} = setup('chestOpen');
  assert.equal(c.taskProgressFor(def),0);
  assert.equal(typeof e.cmd('chest.open',{chestId:2,count:1}).result,'string');
  assert.equal(c.taskProgressFor(def),0);
  const chest=c.chestState(2);chest.on=true;chest.n=3;
  assert.equal(e.cmd('chest.open',{chestId:2,count:2}).result.opened,2);
  assert.equal(c.taskProgressFor(def),2);
  const before=reward(p, def);
  assert.equal(e.cmd('task.claim').result.claimed,def.order);
  if (before !== null) assert.equal(reward(p, def),before+def.rewardQty);
  assert.ok(e.cmd('task.claim').result.err,'後續任務尚未達成');
  const loaded=createEngine({seed:113}).boot(JSON.parse(e.saveJson())).ctx;
  assert.equal(loaded.G.taskState.idx,c.TASKS.indexOf(def)+1);
  assert.equal(loaded.G.factory.stats.chestOpened,2);
});

test('全身強化依13部位的實際裝備判斷，空格／+9不算，累計強化次數不能代替', () => {
  const {e,c,p,def}=setup('slots10');
  c.G.factory.stats.upgraded=10000;
  assert.equal(c.taskProgressFor(def),0);
  const eq=fill(c);
  eq.helmet.upgrade=9;
  assert.equal(c.taskProgressFor(def),12);
  assert.ok(e.cmd('task.claim').result.err);
  eq.helmet.upgrade=10;
  assert.equal(c.taskProgressFor(def),13);
  const it=eq.helmet;eq.helmet=null;
  assert.equal(c.taskProgressFor(def),12);eq.helmet=it;
  const gold=p.gold;
  assert.equal(e.cmd('task.claim').result.claimed,def.order);
  const got=def.rewardType==='gold'?def.rewardQty:0;
  assert.equal(p.gold,gold+got);
  assert.ok(e.cmd('task.claim').result.err);
  assert.equal(p.gold,gold+got);
});

test('雙手武器強化門檻同時計主副手，品質與等級條件仍可並用，進度讀取不改裝備', () => {
  const {c,def}=setup('slots10'),eq=fill(c);
  eq.weapon=c.makeEquipment(1,{slot:'weapon',weaponType:'greatsword2h',rarity:0,level:1});
  eq.weapon.upgrade=10;eq.weapon2=null;
  assert.equal(c.isTwoHandItem(eq.weapon),true);
  const before=plain(eq);
  assert.equal(c.taskProgressFor(def),13);
  assert.deepEqual(plain(eq),before);
  eq.weapon.upgrade=9;
  assert.equal(c.taskProgressFor(def),11);
  assert.equal(c.taskProgressFor({type:'equipSlots',param:'0|0'}),13,'原兩段格式不要求強化');
  assert.equal(c.taskProgressFor({type:'equipSlots',param:'1|0|10'}),0);
  assert.equal(c.taskProgressFor({type:'equipSlots',param:'0|2|10'}),0);
  c.G.equipActive=1;
  assert.equal(c.taskProgressFor(def),0,'未啟用方案的全身裝備不能代替目前方案');
  c.G.equipActive=0;
  assert.equal(c.taskProgressFor(def),11);
});

test('修羅允許雙持時，單把雙手武器強化仍計2部位；真副手各自判定', () => {
  for(const weaponType of ['greatsword2h','axe2h','staff2h','magicSword2h']){
    const {e,c,p,def}=setup('slots10'),eq=fill(c);
    p.level=1000;c.G.tower.highest=150;
    p.skills2.levels.dualdance=Array(7).fill(10);
    p.skills2.ult={dualdance:{pick:c.sgUltIndexOfId('dualdance','asuraDance'),lv:1}};
    p.loadout=['sg:dualdance'];
    assert.equal(c.skills2AsuraDualWield(),true);
    eq.weapon=c.makeEquipment(1,{slot:'weapon',weaponType,rarity:3,level:1});
    eq.weapon.upgrade=10;eq.weapon2=null;
    const before=plain(eq);
    assert.equal(c.taskProgressFor(def),13,weaponType);
    assert.deepEqual(plain(eq),before,'計數不得新增或複製副手裝備');
    eq.weapon.upgrade=9;assert.equal(c.taskProgressFor(def),11);
    eq.weapon.upgrade=10;
    eq.weapon2=c.makeEquipment(1,{slot:'weapon',weaponType:'axe2h',rarity:3,level:1});
    eq.weapon2.upgrade=9;assert.equal(c.taskProgressFor(def),12,'實際副手未達門檻仍需強化');
    eq.weapon2.upgrade=10;assert.equal(c.taskProgressFor(def),13);
    eq.weapon2=null;
    assert.equal(e.panel('task').tasks[c.TASKS.indexOf(def)].ready,true);
    const gold=p.gold;assert.equal(e.cmd('task.claim').result.claimed,def.order);
    assert.equal(p.gold,gold+(def.rewardType==='gold'?def.rewardQty:0));
  }
});

test('歷史格式3寶箱任務遷移的44個舊索引依任務身份保持正確，已領項目不重領', () => {
  const {c}=setup();
  const previous=Array.from(c.TASKS).filter(t=>t.type!=='attributePoints').map(t=>({...t,order:t.order-1})).filter(t=>t.type!=='defenseBoth'&&t.type!=='towerFloor'&&t.order!==7&&t.order!==17&&t.order!==18&&t.order!==19);
  const old=previous.filter(t=>![12,13,15].includes(t.order));
  old.splice(13,0,old.splice(5,1)[0]);
  const options={version:3,migrations:c.SAVE_SCHEMA_MIGRATIONS.filter(m=>m.to<=3)};
  for(let idx=0;idx<=43;idx++){
    const data=c.newGameState();data.saveSchema=2;data.taskState.idx=idx;
    const gold=data.player.gold,scrap=data.player.scrap;
    c.applySaveSchemaMigrations(data,2,options);
    const out=data;
    let want;
    if(idx===43)want=46;
    else if(idx===5)want=5; // 尚未到達前移任務的新位置
    else if(idx===9)want=10; // 恰在兩個寶箱插入點
    else if(idx===10)want=13; // 恰在全身強化插入點
    else if(idx===13)want=previous.findIndex(t=>t.name===old[14].name); // 舊下一個為已前移的任務
    else want=previous.findIndex(t=>t.name===old[idx].name);
    assert.equal(out.taskState.idx,want,'舊索引'+idx);
    assert.equal(out.saveSchema,3);
    for(const claimed of old.slice(0,idx))assert.ok(previous.findIndex(t=>t.name===claimed.name)<want,'不可重領：'+claimed.name);
    assert.equal(out.player.gold,gold);assert.equal(out.player.scrap,scrap);
    c.applySaveSchemaMigrations(out,3,options);assert.equal(out.taskState.idx,want);
  }
  for(const idx of [0,5,10,11,13,14,46]){
    const fresh=c.newGameState();fresh.taskState.idx=idx;
    assert.equal(c.migrateSave(fresh).taskState.idx,idx);
  }
});

test('格式0／1的全部41個索引依序串接格式2至9，最舊38項已完成者成為54', () => {
  const {c}=setup();
  for(const schema of [0,1])for(let idx=0;idx<=40;idx++){
    const data=c.newGameState();data.saveSchema=schema;data.taskState.idx=idx;
    const sequential=plain(data);
    c.applySaveSchemaMigrations(sequential,schema,{version:2,migrations:c.SAVE_SCHEMA_MIGRATIONS.slice(0,1)});
    c.applySaveSchemaMigrations(sequential,2);
    const out=c.migrateSave(data);
    assert.equal(out.taskState.idx,sequential.taskState.idx);assert.equal(out.saveSchema,c.SAVE_SCHEMA_VERSION);
  }
  const legacy=c.newGameState();delete legacy.saveSchema;delete legacy.taskInsertChestRelicV1;legacy.taskState.idx=38;
  assert.equal(c.migrateSave(legacy).taskState.idx,55);
});

test('三個新增任務的導引分別前往熔爐寶箱與裝備頁', () => {
  const {c}=setup();let tab;
  const node={getClientRects:()=>[{}],matches:()=>false,closest:()=>null,focus(){}};
  const ctx={UI:{},$id:id=>id==='ui-shell'?{classList:{contains:()=>false}}:{hidden:false,querySelectorAll:()=>[]},
    document:{querySelector:()=>node},getComputedStyle:()=>({visibility:'visible'}),closeQuestModal(){},
    switchTab:value=>{tab=value},window:{addEventListener(){},removeEventListener(){}},MutationObserver:class{observe(){}disconnect(){}}};
  vm.runInNewContext(fs.readFileSync(require.resolve('../js/quest-guide.js'),'utf8'),ctx);
  for(const [kind,target]of [['chestLevel','newforge'],['chestOpen','newforge'],['slots10','equip']]){
    tab=null;ctx.QuestGuide.follow(c.TASKS.find(KIND[kind]));assert.equal(tab,target,kind);
  }
});
