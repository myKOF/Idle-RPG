const test=require('node:test'),assert=require('node:assert/strict'),fs=require('fs'),vm=require('vm');
const { readExpanded } = require('./helpers/str-expand.cjs');
function load(){
 const c=vm.createContext({Math,console});vm.runInContext(readExpanded('js/skills2.js'),c);
 c.G={player:{skills2:{levels:{thrust:[10,0,0,0,0,0,0]},ult:{}}}};
 c.skills2Castable=()=>true;c.getStats=()=>({});c.skills2CanReach=()=>true;
 c.sgCastThrust=()=>{};c.skills2Cooldown=()=>15;c.sgArmUltRepeat=()=>{};
 return c;
}
test('七階逐階取表定值，超神生效／失效及 UI 快照一致',()=>{
 const c=load();
 for(let tier=1;tier<=7;tier++){
  const levels=Array.from({length:7},(_,i)=>i<tier?10:0);
  c.G.player.skills2.levels.thrust=levels;
  const expected=c.SKILLS2.thrust.tiers[tier-1].cost; // 耗魔讀表（使用者調整：25…240 → 15…1250）
  assert.equal(c.skills2ManaCost('thrust'),expected);
  assert.equal(c.skills2ManaCost('thrust',levels,{}),expected);
  assert.equal(c.skills2TierManaCost('thrust',tier-1),expected);
  const p={hp:100,mp:1e6};c.castSkill2(p,[{hp:100}],'thrust','');assert.equal(1e6-p.mp,expected);
 }
 c.G.player.skills2.ult.thrust={pick:0,lv:1};
 assert.equal(c.skills2ManaCost('thrust'),c.SKILLS2.thrust.ult[0].cost);
 c.G.player.skills2.levels.thrust[0]=9;
 assert.equal(c.skills2ManaCost('thrust'),c.SKILLS2.thrust.ult[0].cost,'普通階未滿級仍用已學終極耗魔');
 c.G.player.skills2.levels.thrust[6]=0;
 assert.equal(c.skills2ManaCost('thrust'),c.SKILLS2.thrust.tiers[5].cost,'普通階未學才退回最高有效普通階耗魔');
 assert.equal(c.skills2ManaCost('thrust',[10,0,0,0,0,0,0],{}),c.SKILLS2.thrust.tiers[0].cost);
});
test('不足魔力不能起手或建立冷卻，免費追加與 GM 鎖魔不扣魔',()=>{
 const c=load();c.G.player.skills2.levels.thrust=Array(7).fill(10);
 const LACK=c.SKILLS2.thrust.tiers[6].cost-1;
 const p={hp:100,mp:LACK};assert.equal(c.castSkill2(p,[{hp:100}],'thrust',''),null);
 assert.equal(p.mp,LACK);assert.equal(p.skillCds,undefined);
 for(const opts of [{repeat:true},{storm:true}]){
  const free={hp:100,mp:0};assert.ok(c.castSkill2(free,[{hp:100}],'thrust','',opts));assert.equal(free.mp,0);assert.equal(free.skillCds,undefined);
 }
 c.gmMpLockActive=()=>true;assert.ok(c.castSkill2(p,[{hp:100}],'thrust',''));assert.equal(p.mp,LACK);
});
test('所有主動群組以階級與超神列取值；被動維持獨立觸發費用',()=>{
 const c=load();
 for(const [gid,g]of Object.entries(c.SKILLS2)){
  if(c.skills2IsPassive(gid)){assert.equal(c.skills2ManaCost(gid,Array(7).fill(10),{}),0);continue;}
  for(let i=0;i<g.tiers.length;i++)assert.equal(c.skills2ManaCost(gid,Array.from({length:7},(_,j)=>j<=i?1:0),{}),g.tiers[i].cost||0);
  for(let i=0;i<g.ult.length;i++)assert.equal(c.skills2ManaCost(gid,Array(7).fill(10),{[gid]:{pick:i,lv:1}}),g.ult[i].cost||0);
 }
 assert.equal(c.skills2TierTriggerMp('counter',0),c.SKILLS2.counter.tiers[0].cost);
 c.SKILLS2.thrust.tiers[6].cost=0;assert.equal(c.skills2ManaCost('thrust',Array(7).fill(10),{}),0);
});
test('自動施放佇列以進化耗魔擋住吟唱，足額才送出施放工作',()=>{
 const c=load(),src=readExpanded('js/skills.js');
 vm.runInContext(src.slice(src.indexOf('function pickAndCastSkill('),src.indexOf('function tickSkillCds(')),c);
 c.G.player.loadout=['sg:thrust'];c.G.player.skills2.levels.thrust=Array(7).fill(10);
 c.skillCastInProgress=()=>false;c.ensureSkillReadyOrder=()=>{};
 let jobs=0;c.beginSkillCast=()=>{jobs++;return {casting:true};};
 const T7=c.SKILLS2.thrust.tiers[6].cost,ULT=c.SKILLS2.thrust.ult[0].cost;
 const p={hp:100,mp:T7-1,_skillReadyQueue:['sg:thrust'],_skillReadyQueued:{'sg:thrust':true}};
 assert.equal(c.pickAndCastSkill(p,[{hp:100}],''),null);assert.equal(jobs,0);
 p.mp=T7;assert.ok(c.pickAndCastSkill(p,[{hp:100}],''));assert.equal(jobs,1);
 c.G.player.skills2.ult.thrust={pick:0,lv:1};
 p.mp=ULT-1;assert.equal(c.pickAndCastSkill(p,[{hp:100}],''),null);
 p.mp=ULT;assert.ok(c.pickAndCastSkill(p,[{hp:100}],''));assert.equal(jobs,2);
});
