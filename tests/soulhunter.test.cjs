const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {createRequire}=require('node:module');
const helperFile=path.join(__dirname,'skill2-knife-range.test.cjs');
const helper=fs.readFileSync(helperFile,'utf8');
const scope={require:createRequire(helperFile),__dirname,console};vm.createContext(scope);
vm.runInContext(helper.slice(0,helper.indexOf("test("))+'\nthis.h={loadContext,enemy,playerEnt};',scope);
function setup(){
 const c=scope.h.loadContext(),p=scope.h.playerEnt(),events=[],hits=[];
 c.GT=0;c.resetSkill2RT();c.bfPlayerPos=()=>({x:0,y:0});
 c.G.player.skills2.levels.knife=[1,0,1,0,0,0,0];
 c.SKILLS2.knife.tiers[0].fx.speed=10;c.enemyEventFloatTarget=e=>e.name;
 c.playCombatVfx=e=>events.push(e);c.applySkillFinalDamageMultiplier=()=>{};c.chance=()=>false;
 c.resolveHit=(a,e)=>{e.hp=Math.max(0,e.hp-100);hits.push({target:e,time:c.GT});return {dmg:100,crit:false,miss:false,killed:e.hp===0};};
 const cfg={pEnt:p,st:c.getStats(),pool:[],floatSel:'mv-float',out:{dmg:0},dmgVal:100,onCrit(){},pathPct:0,execPct:0,bounceRangePx:200};
 function tick(t){c.GT=t;c.sgTickFlyingProjectiles(.01,{getEnemies:()=>cfg.pool});}
 return {c,p,cfg,events,hits,tick,enemy:(x,hp=1000,name='E')=>scope.h.enemy(hp,x,0,name)};
}
// 單把控制器的狀態測試使用固定期限；真實表定數量／期限由完整施放與雙刀測試驗收。
function soul(h,lv=1){const source=h.c.SKILLS2.knife.ult.find(u=>u.id==='soulhunterBlade');const def={...source,fx:{...source.fx,count:1,sec:10}};h.c.sgKnifeSoulhunter(h.cfg,{def,lv});return h.c.SKILL2_RT.projectiles.findLast(p=>p.soulController);}
function advance(h,to){while(h.c.GT<to)h.tick(Math.min(to,h.c.GT+.025));}
test('單把金刀控制器獨立累加增傷、普通刀維持原色，初次命中不加傷',()=>{
 const h=setup(),a=h.enemy(100,1e9,'A');h.cfg.pool=[a];const s=soul(h);
 const damage=[];h.c.sgKnifeHit=(cfg,e,d)=>{damage.push(d);return null;};
 advance(h,2);assert.ok(damage.length>=3);assert.equal(damage[0],100);
 assert.ok(Math.abs(damage[1]-100*(1+s.gain/100))<1e-8);
 assert.ok(Math.abs(damage[2]-100*(1+2*s.gain/100))<1e-8);
 assert.equal(h.c.SKILL2_RT.projectiles.filter(p=>p.soulController).length,1);
 assert.equal(s.until,10);assert.equal(s.range,h.c.bfMeterPx(40));
 assert.ok(h.events.filter(e=>e.area?.soulId).every(e=>e.vfx.projectile==='proj-knife-gold'));
 h.c.sgQueueKnifeFlight(h.cfg,null,a,100,0,false,'knife');assert.equal(h.events.at(-1).vfx.projectile,'proj-knife');
});
test('單敵反覆飛離折返，到期途中不再造成傷害',()=>{
 const h=setup(),a=h.enemy(100,1e9);h.cfg.pool=[a];soul(h);advance(h,9.99);
 assert.ok(h.hits.length>3);assert.ok(h.events.some(e=>e.loopReturn&&e.travelMs[0]>0));
 const hits=h.hits.length;h.tick(10);h.tick(11);assert.equal(h.hits.length,hits);assert.equal(h.c.SKILL2_RT.projectiles.length,0);
 assert.equal(h.events.at(-1).area.soulMode,'stop');assert.equal(h.cfg.out._pendingProjectiles,0);
});
test('殺敵後返回並環繞，新敵進入 40 米才重新追擊，期限不重置',()=>{
 const h=setup(),a=h.enemy(50,100),far=h.enemy(1000,1000,'far');h.cfg.pool=[a,far];const s=soul(h);
 advance(h,2);assert.equal(a.hp,0);assert.equal(s.mode,'orbit');assert.equal(far.hp,1000);
 const b=h.enemy(100,1000,'new');h.cfg.pool=[b,far];h.tick(3);assert.equal(s.mode,'flight');assert.equal(s.until,10);
 const flight=h.c.SKILL2_RT.projectiles.find(p=>p.knifeFlight&&p.target===b);
 advance(h,flight.endAt-.001);assert.equal(b.hp,1000);
 h.tick(flight.endAt);assert.ok(b.hp<1000);assert.equal(far.hp,1000);
});
test('沒有範圍內敵人立即待機，隨玩家位置發出；各次施放獨立到期',()=>{
 const h=setup();const a=soul(h);assert.equal(a.mode,'orbit');h.tick(2);const b=soul(h);assert.notEqual(a.id,b.id);assert.equal(b.until,12);
 h.c.bfPlayerPos=()=>({x:500,y:100});h.cfg.pool=[h.enemy(550,1000,'new')];h.tick(3);
 const event=h.events.findLast(e=>e.area?.soulMode==='flight');assert.ok(Math.abs(Math.hypot(event.area.sourceX-500,event.area.sourceY-100)-120)<1e-6);
 h.tick(10);assert.ok(!h.c.SKILL2_RT.projectiles.includes(a));assert.ok(h.c.SKILL2_RT.projectiles.includes(b));
 h.p.hp=0;h.tick(10.1);assert.equal(h.c.SKILL2_RT.projectiles.length,0);
});
test('Runtime 同身份僅保留一支，環繞隨玩家移動，到期及死亡清除',()=>{
 const h=setup();soul(h);const event=h.events[0];
 const Core=require('../js/vfx-core.js'),Runtime=require('../js/vfx-runtime.js');const frames=[];let centre={x:0,y:0};
 const backend={createNode:()=>({}),updateNode:(n,t)=>frames.push({...t}),destroyNode(){}};
 const rt=Runtime.create({core:Core,resolver:{has:()=>true,resolve:x=>x},fxBackend:backend,zoneBackend:backend,ctx:{playerPos:()=>centre,posOf:()=>centre,footOf:()=>centre}});
 rt.registerPresets([JSON.parse(fs.readFileSync(path.join(__dirname,'../vfx/presets/proj-knife-gold.json')))]);
 assert.equal(rt.tryPlay(event),true);assert.equal(rt.stats().soulOrbits,1);rt.tryPlay(event);assert.equal(rt.stats().soulOrbits,1);
 centre={x:500,y:100};rt.update(.1);assert.equal(event.area.orbitR,120);assert.ok(frames.some(f=>Math.abs(Math.hypot(f.x-500,f.y-100)-120)<1e-6));
 rt.update(10);assert.equal(rt.stats().soulOrbits,0);rt.tryPlay(event);rt.clearFields();assert.equal(rt.stats().soulOrbits,0);
});
test('完整施放多把普通刀時額外兩把金刀，普通彈射與受擊不繼承金色',()=>{
 const h=setup();h.p.mp=10000;h.c.FIELD.player=h.p;h.c.G.player.skills2.levels.knife=[10,10,10,10,10,10,10];
 h.c.G.player.skills2.ult={knife:{pick:h.c.sgUltIndexOfId('knife','soulhunterBlade'),lv:10}};
 h.cfg.pool=Array.from({length:7},(_,i)=>h.enemy(50+i*10,1e9,'E'+i));
 h.c.castSkill2(h.p,h.cfg.pool,'knife','mv-float');
 const golden=h.events.filter(e=>e.vfx.projectile==='proj-knife-gold');
 assert.equal(golden.length,2);assert.equal(new Set(golden.map(e=>e.area.soulId)).size,2);
 assert.ok(golden.every(e=>e.area.soulLife===15));
 const expected=h.c.sgVal(h.c.SKILLS2.knife.tiers[4].fx,'count',10);
 assert.equal(h.events.filter(e=>e.vfx.projectile==='proj-knife').length,Math.floor(expected));
 advance(h,2);
 assert.ok(h.events.some(e=>e.variant==='knife-bounce'&&e.vfx.projectile==='proj-knife'));
 assert.ok(h.events.some(e=>e.fxKind==='impact'&&e.vfx.hit==='hit-phys'));
 assert.equal(h.c.SKILL2_RT.projectiles.filter(p=>p.soulController).length,2);
});
test('Runtime 返回空目標環繞、再出發都替換同一金刀，死亡清除飛行中金刀',()=>{
 const h=setup(),a=h.enemy(50,100);h.cfg.pool=[a];soul(h);advance(h,2);
 const Core=require('../js/vfx-core.js'),Runtime=require('../js/vfx-runtime.js');
 const backend={createNode:()=>({}),updateNode(){},destroyNode(){}};
 const rt=Runtime.create({core:Core,resolver:{has:()=>true,resolve:x=>x},fxBackend:backend,zoneBackend:backend,ctx:{playerPos:()=>({x:0,y:0}),posOf:()=>({x:0,y:0}),chainPoint:()=>null}});
 rt.registerPresets([JSON.parse(fs.readFileSync(path.join(__dirname,'../vfx/presets/proj-knife-gold.json')))]);
 const returning=h.events.find(e=>e.area?.soulReturn);assert.ok(returning);assert.equal(returning.targets.length,0);
 rt.tryPlay(returning);assert.equal(rt.stats().projectiles,1);rt.update(.05);
 rt.tryPlay(h.events.find(e=>e.area?.soulMode==='orbit'));assert.equal(rt.stats().projectiles,0);assert.equal(rt.stats().soulOrbits,1);
 rt.tryPlay(h.events[0]);assert.equal(rt.stats().projectiles,1);assert.equal(rt.stats().soulOrbits,0);
 rt.clearFields();assert.equal(rt.stats().projectiles,0);
});
test('金刀途中目標死亡重鎖新敵，不加彈射層數、不重置期限，無候選返回待機',()=>{
 const h=setup(),a=h.enemy(100,1000,'A'),b=h.enemy(160,1000,'B'),far=h.enemy(1000,1000,'far');
 h.cfg.pool=[a];const s=soul(h),p=h.c.SKILL2_RT.projectiles.find(p=>p.knifeFlight);
 const damage=p.dmg,until=s.until,bounces=s.bounces,attacks=s.attacks;
 a.hp=0;h.cfg.pool=[b,far];h.tick(.25);
 assert.equal(p.target,b);assert.equal(p.dmg,damage);assert.equal(s.bounces,bounces);assert.equal(s.attacks,attacks);assert.equal(s.until,until);
 assert.equal(h.events.at(-1).area.soulId,s.id);assert.equal(h.hits.length,0);
 h.tick(p.endAt);assert.equal(h.hits[0].target,b);
 b.hp=0;h.cfg.pool=[far];advance(h,8);
 assert.equal(s.mode,'orbit');assert.equal(far.hp,1000);assert.equal(s.until,until);
 h.tick(until);assert.equal(h.c.SKILL2_RT.projectiles.length,0);assert.equal(h.cfg.out._pendingProjectiles,0);
});

test('Skills2數量與說明共用count，雙刀初段各自造成傷害、彈射增傷及同時到期',()=>{
 const h=setup(),a=h.enemy(50,1e9,'near'),b=h.enemy(200,1e9,'far');h.cfg.pool=[a,b];
 const def=h.c.SKILLS2.knife.ult.find(u=>u.id==='soulhunterBlade');
 assert.equal(def.fx.count,2);assert.equal(def.fx.sec,15);assert.match(def.desc,/\{count\} 把金色/);
 const index=h.c.sgUltIndexOfId('knife','soulhunterBlade');
 assert.match(h.c.describeSkill2Ult('knife',index,1),/額外射出 2 把金色無限飛刀/);
 const rolls=[0,.99];h.c.Math.random=()=>rolls.length?rolls.shift():.99;
 h.c.sgKnifeSoulhunter(h.cfg,{def,lv:1});
 const controllers=h.c.SKILL2_RT.projectiles.filter(p=>p.soulController);
 const flights=h.c.SKILL2_RT.projectiles.filter(p=>p.knifeFlight);
 assert.equal(controllers.length,2);assert.equal(flights.length,2);assert.equal(h.cfg.out._pendingProjectiles,4);
 assert.notEqual(controllers[0].id,controllers[1].id);
 assert.ok(flights.every(p=>p.dmg===100&&p.soul.until===15));
 assert.ok(h.events.every(e=>e.vfx.projectile==='proj-knife-gold'&&e.hit===false&&e.count===1));
 h.tick(flights[0].endAt);
 assert.equal(h.hits.length,1);assert.equal(controllers[0].bounces,1);assert.equal(controllers[1].bounces,0);
 const bounced=h.c.SKILL2_RT.projectiles.find(p=>p.knifeFlight&&p.soul===controllers[0]);
 assert.equal(bounced.dmg,105.5);assert.equal(flights[1].dmg,100);
 h.tick(15);assert.equal(h.c.SKILL2_RT.projectiles.length,0);assert.equal(h.cfg.out._pendingProjectiles,0);
 assert.equal(h.events.filter(e=>e.area?.soulMode==='stop').length,2);
 // 改表後低等與高等皆依count，不把數量寫死在施放程式。
 for(const lv of [1,10]){
  h.c.resetSkill2RT();h.cfg.out={dmg:0};def.fx.count=3;h.c.sgKnifeSoulhunter(h.cfg,{def,lv});
  assert.equal(h.c.SKILL2_RT.projectiles.filter(p=>p.soulController).length,3);
  assert.match(h.c.describeSkill2Ult('knife',index,lv),/額外射出 3 把金色無限飛刀/);
 }
});

test('同一目標的雙刀經Worker事件後，Runtime同時顯示兩條權威曲線且身份各自清理',()=>{
 const h=setup(),a=h.enemy(100,1e9,'A');h.cfg.pool=[a];
 const def=h.c.SKILLS2.knife.ult.find(u=>u.id==='soulhunterBlade');h.c.sgKnifeSoulhunter(h.cfg,{def,lv:1});
 const source=fs.readFileSync(path.join(__dirname,'../js/worker/shim.js'),'utf8');
 const start=source.indexOf('function playCombatVfx(spec)'),end=source.indexOf('\n/* ---- 其餘',start);
 const received=[],ctx={_diag(){},SHIM_DIAG:{ui:0},shimPushEvent:(kind,spec)=>received.push(spec)};
 vm.createContext(ctx);vm.runInContext(source.slice(start,end),ctx);h.events.forEach(e=>ctx.playCombatVfx(e));
 assert.equal(received.length,2);assert.notEqual(received[0].area.soulId,received[1].area.soulId);
 assert.notEqual(received[0].area.controlY,received[1].area.controlY);
 const Core=require('../js/vfx-core.js'),Runtime=require('../js/vfx-runtime.js'),frames=[];
 const backend={createNode:()=>({}),updateNode:(node,t)=>frames.push({...t}),destroyNode(){}};
 const rt=Runtime.create({core:Core,resolver:{has:()=>true,resolve:x=>x},fxBackend:backend,zoneBackend:backend,
  ctx:{playerPos:()=>({x:0,y:0}),posOf:()=>a.pos,chainPoint:()=>a.pos}});
 rt.registerPresets([require('../vfx/presets/proj-knife-gold.json')]);
 received.forEach(e=>assert.equal(rt.tryPlay(e),true));assert.equal(rt.stats().projectiles,2);
 const duration=received[0].travelMs[0]/1000;rt.update(duration/2);
 for(const flight of h.c.SKILL2_RT.projectiles.filter(p=>p.knifeFlight)){
  const expected=h.c.sgKnifeFlightPoint(flight,a.pos,.5);
  assert.ok(frames.some(f=>Math.abs(f.x-expected.x)<1e-6&&Math.abs(f.y-expected.y)<1e-6));
 }
 rt.tryPlay({...received[0],targets:[],area:{soulId:received[0].area.soulId,soulMode:'stop'}});
 assert.equal(rt.stats().projectiles,1);rt.clearFields();assert.equal(rt.stats().projectiles,0);
});

test('無敵雙刀在相反方向環繞待機，新敵進入後兩把各自再出發',()=>{
 const h=setup(),def=h.c.SKILLS2.knife.ult.find(u=>u.id==='soulhunterBlade');
 h.c.sgKnifeSoulhunter(h.cfg,{def,lv:1});
 const controllers=h.c.SKILL2_RT.projectiles.filter(p=>p.soulController);
 assert.equal(controllers.length,2);assert.ok(controllers.every(p=>p.mode==='orbit'));
 assert.ok(Math.abs(controllers[1].orbitAngle-controllers[0].orbitAngle-Math.PI)<1e-9);
 h.cfg.pool=[h.enemy(100,1e9)];h.tick(2);
 assert.ok(controllers.every(p=>p.mode==='flight'&&p.until===15));
 assert.equal(h.c.SKILL2_RT.projectiles.filter(p=>p.knifeFlight).length,2);
 h.p.hp=0;h.tick(2.1);assert.equal(h.c.SKILL2_RT.projectiles.length,0);assert.equal(h.cfg.out._pendingProjectiles,0);
});
