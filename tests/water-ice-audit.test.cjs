'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('fs'),path=require('path'),vm=require('vm');
const {createRequire}=require('module');
const Core=require('../js/vfx-core.js'),Runtime=require('../js/vfx-runtime.js');
function simulation(){
 const file=path.join(__dirname,'skill2-waterball-frostnova-legendary.test.cjs'),src=fs.readFileSync(file,'utf8');
 const h={require:createRequire(file),__dirname,console};vm.createContext(h);
 vm.runInContext(src.slice(0,src.indexOf('test('))+'\nthis.c=loadContext();',h);return h;
}
function setup(gid,stage,ult){
 const h=simulation(),c=h.c,p=h.playerEnt();p.pos={x:0,y:0};p.mp=10000;c.FIELD.player=p;
 for(const other of ['icearrow','waterball','frostnova']){
  h.maxLevels(c,other);h.setUlt(c,other,c.SKILLS2[other].ult[0].id,1);
 }
 h.setLevels(c,gid,Array.from({length:7},(_,i)=>i<stage?(ult?10:1):0));
 if(ult)h.setUlt(c,gid,ult,1);else delete c.G.player.skills2.ult[gid];
 h.equip(c,gid);c.chance=()=>false;c.Math.random=()=>.999;
 const es=[h.enemy(1e9,50,0,'A'),h.enemy(1e9,80,0,'B'),h.enemy(1e9,-50,0,'C')];
 const hits=h.stubHits(c),specs=h.stubVfx(c),emit=c.sgEmitVfx;
 c.sgEmitVfx=function(gid,...args){const start=specs.length;emit(gid,...args);specs.slice(start).forEach(s=>s.testGid=gid);};
 return {h,c,p,es,hits,specs};
}
function roles(s){return Object.keys(s.vfx||{}).sort();}
for(const gid of ['icearrow','waterball','frostnova']){
 const ids={icearrow:['absoluteZeroBurst','infiniteIceRift','tearsOfIce'],waterball:['waterPrisonFall','ragingTide','abyssBurial'],frostnova:['infiniteNova','crystalResonance','iceKingDomain']}[gid];
 for(const [stage,ult] of [...Array.from({length:7},(_,i)=>[i+1,null]),...ids.map(id=>[7,id])]){
  test('WATER-ICE-AUDIT: '+gid+'/'+(ult||stage)+' keeps its own body and additional roles',()=>{
   const {h,c,p,es,hits,specs}=setup(gid,stage,ult);
   assert.ok(c.castSkill2(p,es,gid,'mv-float'));h.advance(c,p,es,1.6);
   assert.ok(hits.length,'actual damage');assert.ok(specs.length,'actual events');
   assert.ok(specs.every(s=>s.testGid===gid),'other learned trees cannot dispatch from this cast');
   if(gid==='icearrow'){
    assert.ok(specs.some(s=>/^ice-arrow/.test(s.variant)));
    for(const s of specs.filter(s=>/^ice-arrow/.test(s.variant))){
     assert.equal(s.vfx.projectile,'proj-icearrow-frost');assert.ok(!s.vfx.attack&&!s.vfx.ground&&!s.vfx.field);
    }
    assert.ok(!specs.some(s=>s.variant==='blizzard'||s.variant==='water-tornado'));
    if(ult==='tearsOfIce'){
     const rain=specs.filter(s=>s.variant==='ice-rain');assert.ok(rain.length);
     rain.forEach(s=>{assert.deepEqual(roles(s),['projectile']);assert.equal(s.vfx.projectile,'proj-icearrow-frost');assert.equal(s.travelMs[0],350);assert.equal(s.hit,false);});
    }
   }else if(gid==='waterball'){
    const launches=specs.filter(s=>s.variant==='waterball'),impacts=specs.filter(s=>s.variant==='water-impact');
    assert.ok(launches.length&&impacts.length);
    launches.forEach(s=>{assert.deepEqual(roles(s),['projectile']);assert.equal(s.vfx.projectile,'proj-waterball-flow');assert.equal(s.hit,false);});
    impacts.forEach(s=>{assert.deepEqual(roles(s),['hit']);assert.equal(s.vfx.hit,'hit-waterball-splash');});
    const bursts=specs.filter(s=>s.variant==='water-burst');assert.equal(bursts.length>0,stage>=4);
    bursts.forEach(s=>assert.deepEqual({...s.vfx},{}));
    assert.ok(!specs.some(s=>s.variant==='frost-nova'||Object.values(s.vfx||{}).includes('burst-frost-nova')),
     '未裝配冰霜擴散的水流彈不得繼承第4階錯配的新星');
    for(const s of specs.filter(s=>s.variant==='water-tornado')){
     assert.deepEqual({...s.vfx},s.vfxUlt==='ragingTide'?{ground:'ground-tornado-water'}:{field:'field-water-tornado'});
    }
    assert.ok(!specs.some(s=>s.variant==='blizzard'||/^ice-arrow/.test(s.variant)));
   }else{
    const novas=specs.filter(s=>s.variant==='frost-nova');assert.ok(novas.length);
    novas.forEach(s=>{assert.ok(s.vfx.attack);assert.ok(!s.vfx.projectile&&!s.vfx.ground&&!s.vfx.field);});
    const snow=specs.filter(s=>s.variant==='blizzard');assert.equal(snow.length>0,stage===7);
    snow.forEach(s=>assert.deepEqual({...s.vfx},{ground:'ground-blizzard'}));
    assert.ok(!specs.some(s=>/^ice-arrow/.test(s.variant)||s.variant==='waterball'));
   }
  });
 }
}

test('WATER-ICE-AUDIT: all three freeze sources use Status without spawning a nova or blizzard',()=>{
 const {c,es,specs}=setup('frostnova',7,'iceKingDomain');
 for(const gid of ['icearrow','waterball','frostnova']){
  const e={...es[0],buffs:{},effects:{},dots:[]};
  assert.ok(c.sgFreezeTarget(e,{gid,tier:gid==='icearrow'?'2':gid==='waterball'?'3':'1'})>0);
  assert.ok(c.sgFrozenOn(e));assert.ok(c.sgIsStunned(e));
 }
 assert.equal(specs.length,0);
});

test('WATER-ICE-AUDIT: landing uses the live enemy list, fixed point and independently configured T4 radius',()=>{
 const {c,p,es,hits,specs}=setup('waterball',4);
 c.SKILLS2.waterball.tiers[3].fx.m=9;c.SKILLS2.waterball.tiers[3].fx.bounce=0;c.SKILLS2.waterball.tiers[3].fx.bouncePer=0;
 c.castSkill2(p,[es[0]],'waterball','mv-float');assert.equal(hits.length,0);
 const originalX=es[0].pos.x;es[0].pos.x=300;
 const fresh={...es[1],pos:{x:originalX+85,y:0}},outside={...es[2],pos:{x:originalX+150,y:0}};
 c.GT=.2;c.tickSkill2(.2,{pEnt:p,getEnemies:()=>[fresh,outside],enemies:es,floatSel:'mv-float'});
 assert.equal(hits.length,1);assert.equal(hits[0].ent,fresh);
 const burst=specs.find(s=>s.variant==='water-burst');assert.equal(burst.area.x,originalX);assert.equal(burst.area.r,90);
 assert.equal(specs.find(s=>s.variant==='water-impact').area.x,originalX);
});

test('WATER-ICE-AUDIT: water frost spread emits one source-to-victim event per actual infection',()=>{
 const {c,es,specs}=setup('waterball',5);const source=es[0];
 const spec=c.sgFrostSpec(c.SKILLS2.waterball,c.skills2Levels('waterball'),2,1000);c.sgApplyFrost(source,spec);
 c.sgSpreadFrost(source,es,{count:2,m:10},c.sgFindDot(source,'sgFrostBite'));
 const events=specs.filter(s=>s.variant==='frost-spread');assert.equal(events.length,2);
 events.forEach(s=>{assert.equal(s.targets[0],'A');assert.equal(s.targets.length,2);assert.deepEqual({...s.vfx},{projectile:'proj-ice-shard',hit:'hit-ice'});assert.equal(s.area,null);});
 assert.equal(new Set(events.map(s=>s.targets[1])).size,2);
});

test('WATER-ICE-AUDIT: homing T6 consumes remaining frost damage and reports it only once',()=>{
 const {c,p,es,hits}=setup('icearrow',7);const target=es[0];
 c.sgApplyFrost(target,{dps:40,dur:5,interval:.5,stacksRaw:1,slot:{gid:'icearrow',tier:'2'}});
 const reports=[];c.sgGroundTick({pEnt:p,st:c.getStats(),gid:'icearrow',kind:'icearrow',pos:{x:50,y:0},radius:15,dmgVal:100,frostSpec:null,floatSel:'mv-float'},[target],{onDamage:n=>reports.push(n)});
 assert.equal(hits.length,1);assert.equal(reports.length,1);assert.equal(reports[0],300,'100 body plus 200 remaining frost');
 assert.equal(target.hp,1e9-200);assert.ok(c.sgFrostStacks(target)>1);
});

test('WATER-ICE-AUDIT: frozen blasts emit once per source and stop when unequipped',()=>{
 const {h,c,p,es,hits,specs}=setup('frostnova',7,'crystalResonance');
 es[2].pos={x:60,y:-25}; // 三者彼此都在表定八米範圍內
 es.forEach(e=>c.applyStatus(e,'sgFrozen',{val:0,dur:5}));
 h.advance(c,p,es,.6);assert.equal(hits.length,9);
 const blasts=specs.filter(s=>s.variant==='frozen-ice-blast');assert.equal(blasts.length,3);
 blasts.forEach(s=>{assert.equal(s.targets.length,1);assert.equal(s.area.r,80);assert.deepEqual({...s.vfx},{attack:'burst-icearrow-crystal'});});
 c.G.player.loadout=[];h.advance(c,p,es,1);assert.equal(hits.length,9);
});

test('WATER-ICE-AUDIT: death nova damages and emits at the corpse rather than the player',()=>{
 const {h,c,p,hits,specs}=setup('frostnova',6,null);
 const corpse=h.enemy(100,1000,400,'corpse'),near=h.enemy(1e9,1050,400,'near-corpse');
 const atPlayer=h.enemy(1e9,50,0,'near-player'),far=h.enemy(1e9,2000,400,'far');
 c.chance=()=>true;c.sgApplyFrost(corpse,{dps:0,dur:5,interval:.5,stacksRaw:1});corpse.hp=0;
 const mp=p.mp,cds=JSON.stringify(p.skillCds);
 c.skills2OnEnemyDeath(corpse,[corpse,near,atPlayer,far]);
 assert.deepEqual(Array.from(hits,x=>x.ent.name),['near-corpse']);assert.ok(c.sgFrostOn(near));
 const nova=specs.find(s=>s.variant==='frost-nova');assert.ok(nova);
 assert.deepEqual({...nova.area},{x:1000,y:400,r:c.bfMeterPx(c.sgFrostnovaBaseM(c.SKILLS2.frostnova,c.skills2Levels('frostnova')))});
 const shim={};shim.self=shim;vm.createContext(shim);vm.runInContext(fs.readFileSync(path.join(__dirname,'../js/worker/shim.js'),'utf8'),shim);
 shim.playCombatVfx(nova);const event=JSON.parse(JSON.stringify(shim.shimDrainUrgentVisualEvents()[0]));
 assert.deepEqual(event.area,{...nova.area});
 assert.equal(p.mp,mp);assert.equal(JSON.stringify(p.skillCds),cds);assert.equal(c.SKILL2_RT.grounds.length,0);
 hits.length=0;specs.length=0;c.sgDeathNova(corpse,[corpse,atPlayer]);
 assert.equal(hits.length,0);assert.equal(specs.find(s=>s.variant==='frost-nova').area.x,1000);
});

test('WATER-ICE-AUDIT: death nova does not spawn snow or inherit the selected ice spikes',()=>{
 const {c,p,es,specs}=setup('frostnova',7,'iceKingDomain');
 c.chance=()=>true;c.sgApplyFrost(es[0],{dps:0,dur:5,interval:.5,stacksRaw:1});es[0].hp=0;
 c.sgDeathNova(es[0],es);assert.ok(specs.some(s=>s.variant==='frost-nova'));
 assert.ok(!specs.some(s=>s.vfx.ground||s.vfx.projectile));assert.equal(c.SKILL2_RT.grounds.length,0);
});

test('WATER-ICE-AUDIT: frozen blasts honor every in-range source without a damage cap',()=>{
 const {h,c,p,hits,specs}=setup('frostnova',7,'crystalResonance');
 const es=Array.from({length:6},(_,i)=>h.enemy(1e9,50+i*5,0,'frozen-'+i));es.forEach(e=>c.applyStatus(e,'sgFrozen',{val:0,dur:5}));
 h.advance(c,p,es,.6);assert.equal(hits.length,36,'六個凍結來源各冰爆並命中六個敵人');
 es.forEach(e=>assert.equal(hits.filter(x=>x.ent===e).length,6));
 assert.equal(specs.filter(s=>s.variant==='frozen-ice-blast').length,6);
});

test('WATER-ICE-AUDIT: ice king retains scaled snow, dispatches the chosen crystal and expires',()=>{
 const {h,c,p,es,specs}=setup('frostnova',7,'iceKingDomain');
 c.castSkill2(p,es,'frostnova','mv-float');h.advance(c,p,es,1.3);
 const snow=specs.filter(s=>s.variant==='blizzard');assert.ok(snow.length);
 /* 邊長＝第七階 side × (1＋冰皇 scale%)、冰錐根數 min～max，皆讀配置（曾為 360、2～8）。 */
 const t7=c.SKILLS2.frostnova.tiers[6].fx,ik=c.SKILLS2.frostnova.ult.find(u=>u.id==='iceKingDomain').fx;
 const sideW=c.bfMeterPx(c.sgGeometryNumber(t7,'side')||20)*(1+ik.scale/100);
 snow.forEach(s=>{assert.deepEqual({...s.vfx},{ground:'ground-blizzard'});assert.ok(Math.abs(s.area.w-sideW)<1e-6);assert.ok(Math.abs(s.area.h-sideW)<1e-6);assert.equal(s.area.follow,true);});
 const spikes=c.SKILL2_RT.grounds.filter(f=>f.kind==='icespike');assert.ok(spikes.length>=ik.min&&spikes.length<=ik.max*2,'冰錐根數：'+spikes.length);
 const spikeVfx=c.sgVfxRoles('frostnova',{vfxUlt:'iceKingDomain'}).ground;   /* 冰錐專用 Preset 讀配置（746960d5 起為 ground-ice-spike） */
 assert.ok(spikeVfx&&specs.some(s=>s.vfx.ground===spikeVfx));assert.ok(!specs.some(s=>Object.values(s.vfx).includes('ground-tornado-water')));
 spikes.forEach(f=>{assert.equal(f.hits,ik.hits);assert.equal(f.radius,c.bfMeterPx(ik.m));assert.ok(!f.follow);});   /* 段數／半徑讀超神 hits、m */
 h.advance(c,p,es,9);assert.equal(c.SKILL2_RT.grounds.length,0,'暴風雪與最後一批冰錐自然回收，不留下永久地板');
});

test('WATER-ICE-AUDIT: empty trigger cells do not fall back to ordinary body or another evolution',()=>{
 for(const [gid,stage]of [['waterball','4'],['waterball','5'],['waterball','7'],['waterball','ragingTide'],['waterball','abyssBurial'],['icearrow','tearsOfIce'],['frostnova','7'],['frostnova','crystalResonance'],['frostnova','iceKingDomain']]){
  const {c}=setup(gid,7);const row=c.sgStatusRow(gid,stage);row.triggerVfx={};
  assert.equal(Object.keys(c.sgVfxRoles(gid,/^\d+$/.test(stage)?{vfxTier:+stage}:{vfxUlt:stage})).length,0);
 }
});

test('WATER-ICE-AUDIT: permanent resonance pauses while down and resumes without a catch-up burst',()=>{
 const {h,c,p,es,hits}=setup('frostnova',7,'crystalResonance');es[2].pos={x:60,y:-25};
 es.forEach(e=>c.applyStatus(e,'sgFrozen',{val:0,dur:20}));h.advance(c,p,es,.2);p.hp=0;h.advance(c,p,es,2);
 assert.equal(hits.length,0);p.hp=1000;h.advance(c,p,es,.15);assert.equal(hits.length,0);h.advance(c,p,es,.2);assert.equal(hits.length,9);
});

test('WATER-ICE-AUDIT: production rain staggers fifteen arrows, remains authored size and gets reclaimed',()=>{
 const {h,c,p,es,specs}=setup('icearrow',7,'tearsOfIce');c.sgCastIceTears(p,c.getStats(),c.SKILLS2.icearrow,'mv-float',es[0]);h.advance(c,p,es,.05);
 const rain=specs.filter(s=>s.variant==='ice-rain');assert.equal(rain.length,15);
 const nodes=[],backend={createNode(spec){const n={spec};nodes.push(n);return n;},updateNode(n,t){n.t={...t};},destroyNode(n){n.t=null;}};
 const rt=Runtime.create({core:Core,resolver:{resolve:id=>id},fxBackend:backend,zoneBackend:backend,ctx:{playerPos:()=>({x:0,y:0}),posOf:id=>es.find(e=>e.name===id)?.pos||{x:0,y:0}}});
 rt.registerPresets(['proj-icearrow-frost','hit-icearrow-shatter'].map(id=>require('../vfx/presets/'+id+'.json')));
 rain.forEach(s=>assert.equal(rt.tryPlay(s),true));assert.equal(rt.stats().projectiles,1);assert.equal(rt.stats().pending,14);rt.update(.3);
 assert.equal(rt.stats().projectiles,13);rt.update(.049);assert.equal(rt.stats().projectiles,15);
 const arrows=nodes.filter(n=>n.spec.assetUrl==='codex-authored/icearrow/icicle.png'&&n.t?.visible);assert.equal(arrows.length,15);
 assert.equal(new Set(arrows.map(n=>n.t.x.toFixed(2)+','+n.t.y.toFixed(2))).size,15,'出生時間和落點均錯落');
 rt.update(3);assert.equal(rt.stats().projectiles,0);rt.destroy();
});

test('ICE-TEARS-RAIN: every enemy gets at most one wave while all fifteen arrows per wave still fall',()=>{
 for(const [n,expectedHits,targetedWaves] of [[0,0,0],[1,15,1],[23,30,2],[151,150,10]]){
  const {h,c,p,specs,hits}=setup('icearrow',7,'tearsOfIce');
  const es=Array.from({length:n},(_,i)=>h.enemy(1e9,20+i*1.5,0,'rain-'+i));
  c.sgCastIceTears(p,c.getStats(),c.SKILLS2.icearrow,'mv-float',es[0]);
  h.advance(c,p,es,.05);const first=specs.filter(s=>s.variant==='ice-rain');
  assert.equal(first.length,15);assert.equal(new Set(first.map(s=>s.delayMs||0)).size,15);
  assert.ok(first.every(s=>(s.delayMs||0)<350&&s.hit===false));assert.equal(hits.length,0,'起飛不扣血');
  h.advance(c,p,es,4);
  const arrows=specs.filter(s=>s.variant==='ice-rain');
  assert.equal(arrows.length,150,'10波各15支，不依敵人數變動');
  assert.equal(hits.length,expectedHits,'同波可多箭，後續波次不再選同一敵人');
  const selected=new Map();
  arrows.forEach((s,i)=>{
   const wave=Math.floor(i/15);
   assert.equal(s.targets.length,wave<targetedWaves?1:0);
   assert.equal(!!s.area.fixedLanding,wave>=targetedWaves);
   for(const id of s.targets){if(selected.has(id))assert.equal(selected.get(id),wave);else selected.set(id,wave);}
  });
  assert.equal(selected.size,Math.min(n,150),'未被前波選中的敵人後續仍可分配');
  const damage=c.sgGroupBaseStat(c.SKILLS2.icearrow,c.getStats())*c.sgUltVal(c.sgUlt('icearrow','tearsOfIce'),'pct')/100;
  assert.ok(hits.every(hit=>Math.abs(hit.atk-damage)<1e-9),'每次沿用配置的全額傷害');
  const impacts=specs.filter(s=>s.variant==='ice-rain-hit');
  assert.equal(impacts.length,expectedHits);assert.ok(impacts.every(s=>s.targets.length===1));
  if(n===1)assert.equal(hits.filter(hit=>hit.ent===es[0]).length,15,'單敵只接受一整波15支');
  assert.equal(c.SKILL2_RT.grounds.filter(f=>f.kind==='icerain').length,0,'最後一箭落地後回收');
 }
});

test('ICE-TEARS-RAIN: later waves select newcomers without reusing an enemy that leaves and returns',()=>{
 const {h,c,p,specs,hits}=setup('icearrow',7,'tearsOfIce');
 const original=h.enemy(1e9,20,0,'original'),late=h.enemy(1e9,1000,0,'late'),es=[original,late];
 c.sgCastIceTears(p,c.getStats(),c.SKILLS2.icearrow,'mv-float',original);
 h.advance(c,p,es,.05);assert.ok(specs.filter(s=>s.variant==='ice-rain').every(s=>s.targets[0]==='original'));
 original.pos.x=1000;late.pos.x=30;
 h.advance(c,p,es,.3);
 let arrows=specs.filter(s=>s.variant==='ice-rain');assert.equal(arrows.length,30);
 assert.ok(arrows.slice(15).every(s=>s.targets[0]==='late'));
 original.pos.x=20;es.splice(1,1);h.advance(c,p,es,.4);
 arrows=specs.filter(s=>s.variant==='ice-rain');assert.equal(arrows.length,45);
 assert.ok(arrows.slice(30).every(s=>s.targets.length===0&&s.area.fixedLanding));
 h.advance(c,p,es,.4);assert.ok(hits.every(hit=>hit.ent===original),'已離場目標的箭不轉打他人');
 es.push(late);h.advance(c,p,es,4);
 assert.equal(specs.filter(s=>s.variant==='ice-rain'&&s.targets.length).length,30,'已分配敵人重返場上仍不重選');
});

test('ICE-TEARS-RAIN: overlapping casts each reserve their own single wave even when all attacks miss',()=>{
 const {h,c,p,specs}=setup('icearrow',7,'tearsOfIce'),es=[h.enemy(1e9,20,0,'solo')];let attempts=0;
 c.resolveHit=()=>{attempts++;return {miss:true,dmg:0,crit:false,killed:false};};
 c.sgCastIceTears(p,c.getStats(),c.SKILLS2.icearrow,'mv-float',es[0]);
 c.sgCastIceTears(p,c.getStats(),c.SKILLS2.icearrow,'mv-float',es[0]);
 h.advance(c,p,es,4);
 const arrows=specs.filter(s=>s.variant==='ice-rain');
 assert.equal(arrows.length,300);assert.equal(arrows.filter(s=>s.targets.length).length,30);
 assert.equal(attempts,30,'每次施放各15次；閃避不退還後續波次的選敵資格');
 assert.equal(specs.filter(s=>s.variant==='ice-rain-hit').length,0);
 assert.equal(c.SKILL2_RT.grounds.length,0);
});

test('ICE-TEARS-RAIN: exhausted targets still produce a complete falling wave through Worker and production Runtime',()=>{
 const {h,c,p,specs}=setup('icearrow',7,'tearsOfIce'),es=[h.enemy(1e9,20,0,'solo')];
 c.sgCastIceTears(p,c.getStats(),c.SKILLS2.icearrow,'mv-float',es[0]);h.advance(c,p,es,.35);
 const empty=specs.filter(s=>s.variant==='ice-rain').slice(15);assert.equal(empty.length,15);
 const shim={};shim.self=shim;vm.createContext(shim);vm.runInContext(fs.readFileSync(path.join(__dirname,'../js/worker/shim.js'),'utf8'),shim);
 empty.forEach(s=>shim.playCombatVfx(s));
 const events=JSON.parse(JSON.stringify(shim.shimDrainUrgentVisualEvents()));
 assert.equal(events.length,15);assert.ok(events.every(s=>s.targets.length===0&&s.area.fixedLanding&&s.travelMs[0]===350));
 assert.ok(events.every(s=>Math.hypot(s.area.x,s.area.y)<=300));
 const nodes=[],backend={createNode(spec){const n={spec};nodes.push(n);return n;},updateNode(n,t){n.t={...t};},destroyNode(n){n.t=null;}};
 const rt=Runtime.create({core:Core,resolver:{resolve:id=>id},fxBackend:backend,zoneBackend:backend,groundScale:.42,
  ctx:{playerPos:()=>({x:0,y:0}),posOf:()=>{throw new Error('空箭不得追蹤敵人');}}});
 rt.registerPresets([require('../vfx/presets/proj-icearrow-frost.json')]);
 try{
  events.forEach(s=>assert.equal(rt.tryPlay(s),true));
  assert.equal(rt.stats().projectiles,1);assert.equal(rt.stats().pending,14);
  rt.update(.01);const body=nodes.find(n=>n.spec.assetUrl==='codex-authored/icearrow/icicle.png'&&n.t?.visible);
  assert.ok(body);const from={...body.t};rt.update(.2);
  assert.ok(body.t.y>from.y,'無目標冰箭確實向地面飛行');
  rt.update(.139);assert.equal(rt.stats().projectiles,15);
  assert.ok(Math.hypot(body.t.x-events[0].area.x,body.t.y-events[0].area.y*.42)<15,'落至事件指定地面位置');
  rt.update(1);assert.equal(rt.stats().projectiles,0);assert.equal(rt.stats().pending,0);
 }finally{rt.destroy();}
});

test('ICE-TEARS-RAIN: Worker carries individual targets and frame rates preserve flight timing',()=>{
 const {h,c,p,es,specs}=setup('icearrow',7,'tearsOfIce');
 c.sgCastIceTears(p,c.getStats(),c.SKILLS2.icearrow,'mv-float',es[0]);h.advance(c,p,es,.05);
 const shim={};shim.self=shim;vm.createContext(shim);vm.runInContext(fs.readFileSync(path.join(__dirname,'../js/worker/shim.js'),'utf8'),shim);
 specs.filter(s=>s.variant==='ice-rain').forEach(s=>shim.playCombatVfx(s));
 const events=JSON.parse(JSON.stringify(shim.shimDrainUrgentVisualEvents()));assert.equal(events.length,15);
 assert.equal(new Set(events.map(s=>s.delayMs||0)).size,15);
 assert.ok(events.every(s=>s.targets.length===1&&!s.area.fixedLanding&&s.travelMs[0]===350&&s.hit===false));
 function sample(delay,steps){
  const nodes=[],backend={createNode(spec){const n={spec};nodes.push(n);return n;},updateNode(n,t){n.t={...t};},destroyNode(n){n.t=null;}};
  const rt=Runtime.create({core:Core,resolver:{resolve:id=>id},fxBackend:backend,zoneBackend:backend,groundScale:.42,ctx:{playerPos:()=>({x:0,y:0}),posOf:()=>({x:999,y:999})}});
  rt.registerPresets([require('../vfx/presets/proj-icearrow-frost.json')]);
  rt.tryPlay({...events[0],area:{x:120,y:40,fixedLanding:true},delayMs:delay});steps.forEach(dt=>rt.update(dt));
  const t={...nodes.find(n=>n.spec.assetUrl==='codex-authored/icearrow/icicle.png'&&n.t?.visible).t};
  assert.equal(rt.stats().projectiles,1);rt.update(1);assert.equal(rt.stats().projectiles,0);rt.destroy();return t;
 }
 const reference=sample(0,[.02]);
 for(const steps of [[.12],[.04,.04,.04],[.01,.01,.01,.01,.01,.01,.01,.01,.01,.01,.01,.01]]){
  const t=sample(100,steps);assert.ok(Math.abs(t.x-reference.x)<1e-7);assert.ok(Math.abs(t.y-reference.y)<1e-7);
  assert.ok(Math.abs(t.rotation-reference.rotation)<1e-7,'箭尖沿相同向下航向');
 }
});

test('ICE-TEARS-RAIN: native Worker settles only one wave against a lone enemy and emits the other nine to ground',()=>{
 const {createEngine}=require('../scripts/sim/engine'),e=createEngine({seed:35}).boot(null),c=e.ctx,h=simulation();
 const p=c.FIELD.player;p.pos={x:0,y:0};p.hp=1000;
 c.G.player.level=750;c.G.tower.highest=85;c.markStatsDirty();
 c.G.player.skills2.ult={};
 h.maxLevels(c,'icearrow');h.setUlt(c,'icearrow','tearsOfIce',1);h.equip(c,'icearrow');
 const enemy=h.enemy(1e9,20,0,'native-rain');enemy.id=enemy.floatSel='native-rain';c.FIELD.monsters=[enemy];
 const st=c.getStats();st.hit=1e6;st.critRate=0;
 const resolve=c.resolveHit,attempts=[];
 c.resolveHit=function(...args){attempts.push({target:args[1],at:c.GT});return resolve(...args);};
 c.sgCastIceTears(p,st,c.SKILLS2.icearrow,'mv-float',enemy);
 /* 正式Worker每步結束都會清空「同步驟相同受擊只送一次」的合併集合（23131762），逐步推進才不會把不同步驟的命中誤併。 */
 for(let t=0;t<4-1e-9;t+=.05){h.advance(c,p,[enemy],.05);c.shimFinishStepVisuals();}
 assert.equal(attempts.length,15);assert.ok(attempts.every(hit=>hit.target===enemy&&hit.at<=.75));
 assert.ok(enemy.hp<1e9,'沿真正傷害結算扣血');
 const events=JSON.parse(JSON.stringify(c.shimDrainUrgentVisualEvents()));
 const arrows=events.filter(s=>s.variant==='ice-rain');
 assert.equal(arrows.length,150);assert.equal(arrows.filter(s=>s.targets.length===1).length,15);
 assert.equal(arrows.filter(s=>s.targets.length===0&&s.area.fixedLanding).length,135);
 /* 同一步落地的相同受擊演出由Worker合併成一件，故每個有命中的步驟各一件。 */
 assert.equal(events.filter(s=>s.variant==='ice-rain-hit').length,new Set(attempts.map(hit=>hit.at)).size);
 assert.equal(c.SKILL2_RT.grounds.length,0);
 const index=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8');
 const worker=fs.readFileSync(path.join(__dirname,'../js/worker/sim.worker.js'),'utf8');
 assert.equal(index.match(/js\/skills2\.js\?v=([^"']+)/)[1],worker.match(/skills2\.js\?v=([^"']+)/)[1]);
 assert.equal(index.match(/js\/bridge\.js\?v=([^"']+)/)[1],fs.readFileSync(path.join(__dirname,'../js/bridge.js'),'utf8').match(/WORKER_ASSET_VERSION = '([^']+)'/)[1]);
});

test('ICE-TEARS-RAIN: misses keep falling arrows without success hit effects',()=>{
 const {h,c,p,es,specs}=setup('icearrow',7,'tearsOfIce');
 c.resolveHit=()=>({miss:true,dmg:0,crit:false,killed:false});
 c.sgCastIceTears(p,c.getStats(),c.SKILLS2.icearrow,'mv-float',es[0]);h.advance(c,p,es,4);
 assert.equal(specs.filter(s=>s.variant==='ice-rain').length,150);
 assert.equal(specs.filter(s=>s.variant==='ice-rain-hit').length,0);
 assert.equal(c.SKILL2_RT.grounds.filter(f=>f.kind==='icerain').length,0);
});

test('ICE-TEARS-RAIN: level ten rain deals 400% per arrow without increasing normal arrows',()=>{
 function cast(lv){
  const {h,c,p,es,hits}=setup('icearrow',7,lv?'tearsOfIce':null);h.maxLevels(c,'icearrow');
  if(lv)h.setUlt(c,'icearrow','tearsOfIce',lv);
  let inRain=false;const land=c.sgTickIceRainLandings,hit=c.resolveHit;
  c.sgTickIceRainLandings=function(...args){inRain=true;try{return land(...args);}finally{inRain=false;}};
  c.resolveHit=function(...args){const res=hit(...args);hits.at(-1).rain=inRain;return res;};
  const base=c.sgGroupBaseStat(c.SKILLS2.icearrow,c.getStats());
  assert.ok(c.castSkill2(p,es,'icearrow','mv-float'));
  /* 場上三隻怪共線，追擊箭常會碰到「下一個目標恰在正後方」；正後方迴轉的慣用邊（turnSide）
     依場域序號奇偶，下雨場域多佔一個序號就翻邊、普通箭的軌跡跟著變。這裡比的是傷害不是轉向，
     所以把慣用邊釘死，三種情境的普通箭才可逐筆比對。 */
  c.SKILL2_RT.grounds.forEach(f=>{if(f.kind==='icearrow')f.turnSide=1;});
  h.advance(c,p,es,4);
  return {normal:Array.from(hits.filter(hit=>!hit.rain),hit=>hit.atk),rain:hits.filter(hit=>hit.rain),base};
 }
 const off=cast(0),one=cast(1),ten=cast(10);
 assert.ok(off.normal.length);assert.deepEqual(one.normal,off.normal);assert.deepEqual(ten.normal,off.normal);
 assert.equal(off.rain.length,0);assert.equal(one.rain.length,15);assert.equal(ten.rain.length,15,'僅一波15支雨箭命中，單箭傷害保持');
 assert.ok(one.rain.every(hit=>Math.abs(hit.atk/one.base-2.2)<1e-9));
 assert.ok(ten.rain.every(hit=>Math.abs(hit.atk/ten.base-4)<1e-9),'每支都是魔攻400%，沒有除以10或乘到普通箭');
});

test('ICE-TEARS-RAIN: staggered landings settle damage and hit effects together',()=>{
 const {h,c,p,hits,specs}=setup('icearrow',7,'tearsOfIce');
 const es=[h.enemy(1e9,20,0,'landing-0')];
 c.sgCastIceTears(p,c.getStats(),c.SKILLS2.icearrow,'mv-float',es[0]);
 const f=c.SKILL2_RT.grounds.find(f=>f.kind==='icerain');f.hits=f.hitsLeft=1;
 h.advance(c,p,es,.05);assert.equal(specs.filter(s=>s.variant==='ice-rain').length,15);
 h.advance(c,p,es,.3);assert.equal(hits.length,0);assert.ok(c.SKILL2_RT.grounds.includes(f),'發射完仍保留未落地箭');
 h.advance(c,p,es,.05);assert.equal(hits.length,1);assert.equal(specs.filter(s=>s.variant==='ice-rain-hit').length,1);
 h.advance(c,p,es,.35);assert.equal(hits.length,15);
 const impact=specs.filter(s=>s.variant==='ice-rain-hit');assert.equal(impact.length,15);
 for(let i=0;i<15;i++){assert.equal(impact[i].targets.length,1);assert.equal(impact[i].targets[0],'landing-0');assert.deepEqual(roles(impact[i]),['hit']);}
 assert.equal(c.SKILL2_RT.grounds.includes(f),false);
});

test('ICE-TEARS-HIT: every arrow settles only its own target at its staggered arrival',()=>{
 const {h,c,p,hits,specs}=setup('icearrow',7,'tearsOfIce');
 const es=Array.from({length:23},(_,i)=>h.enemy(1e9,20+i*3,0,'target-'+i));
 c.sgCastIceTears(p,c.getStats(),c.SKILLS2.icearrow,'mv-float',es[0]);
 const f=c.SKILL2_RT.grounds.find(f=>f.kind==='icerain');f.hits=f.hitsLeft=1;
 h.advance(c,p,es,.05);const arrows=specs.filter(s=>s.variant==='ice-rain');
 assert.equal(new Set(arrows.map(s=>s.targets[0])).size,15,'有足夠敵人時同一波先分配不同目標');
 const hitTimes=[];const resolve=c.resolveHit;
 c.resolveHit=function(...args){hitTimes.push(c.GT);return resolve(...args);};
 h.advance(c,p,es,.7,.01);
 const impacts=specs.filter(s=>s.variant==='ice-rain-hit');assert.equal(hits.length,15);assert.equal(impacts.length,15);
 for(let i=0;i<15;i++){
  assert.equal(hits[i].ent.name,arrows[i].targets[0]);assert.equal(impacts[i].targets[0],arrows[i].targets[0]);
  const arrival=.05+((arrows[i].delayMs||0)+arrows[i].travelMs[0])/1000;
  assert.ok(hitTimes[i]+1e-9>=arrival&&hitTimes[i]-arrival<.010001,'扣血與受擊僅在自己的抵達時間發生');
 }
 assert.equal(new Set(hitTimes).size,15,'不以一支箭抵達批次攻擊所有敵人');
 assert.ok(hits.every(hit=>es.indexOf(hit.ent)<15),'其他8個未被選中的敵人不會憑空受擊');
});

test('ICE-TEARS-HIT: arrows follow their own moving target and never substitute a new enemy',()=>{
 const {h,c,p,hits,specs}=setup('icearrow',7,'tearsOfIce');const es=[h.enemy(1e9,20,0,'moving')];
 c.sgCastIceTears(p,c.getStats(),c.SKILLS2.icearrow,'mv-float',es[0]);
 const f=c.SKILL2_RT.grounds.find(f=>f.kind==='icerain');f.hits=f.hitsLeft=1;
 h.advance(c,p,es,.05);const arrow=specs.find(s=>s.variant==='ice-rain');
 assert.equal(arrow.targets[0],'moving');assert.ok(!arrow.area.fixedLanding);
 es[0].pos={x:90,y:30};h.advance(c,p,es,.35);assert.equal(hits.length,1);assert.equal(hits[0].ent,es[0]);
 const replacement=h.enemy(1e9,20,0,'replacement');es.splice(0,1,replacement);
 h.advance(c,p,es,.35);assert.equal(hits.length,1,'原目標離場後剩餘九支不轉打新敵人');
 assert.equal(specs.filter(s=>s.variant==='ice-rain-hit').length,1);
});

test('ICE-TEARS-HIT: production adapter follows the moving target and puts impact at the same endpoint',()=>{
 const {h,c,p,es,specs}=setup('icearrow',7,'tearsOfIce');
 c.sgCastIceTears(p,c.getStats(),c.SKILLS2.icearrow,'mv-float',es[0]);h.advance(c,p,es,.05);
 const arrow=specs.find(s=>s.variant==='ice-rain'),nodes=[];
 const backend={createNode(spec){const n={spec};nodes.push(n);return n;},updateNode(n,t){n.t={...t};},destroyNode(n){n.t=null;}};
 const rt=Runtime.create({core:Core,resolver:{resolve:id=>id},fxBackend:backend,zoneBackend:backend,groundScale:.42,
  ctx:{playerPos:()=>({x:0,y:0}),posOf:id=>{const e=es.find(e=>e.name===id);return {x:e.pos.x,y:e.pos.y*.42};}}});
 // 運動檢查將箭身中心標記歸零，排除作者的9px局部偏移；正式外觀由 production rain 測試保留核對。
 rt.registerPresets(['proj-icearrow-frost','hit-icearrow-shatter'].map(id=>{
  const preset=require('../vfx/presets/'+id+'.json');
  return {...preset,layers:preset.layers.map(l=>l.id==='faceted-icicle'?{...l,position:{x:0,y:0}}:l)};
 }));
 rt.tryPlay(arrow);es[0].pos={x:120,y:40};rt.update(.349);
 const body=nodes.find(n=>n.spec.assetUrl==='codex-authored/icearrow/icicle.png'&&n.t?.visible);
 assert.ok(body);assert.ok(Math.abs(body.t.x-120)<1,'箭身追到自己的移動目標');
 assert.ok(Math.abs(body.t.y-40*.42)<2);
 h.advance(c,p,es,.35);const impact=specs.find(s=>s.variant==='ice-rain-hit');
 assert.equal(impact.targets[0],arrow.targets[0]);rt.update(.001);assert.equal(rt.stats().projectiles,0);
 const before=nodes.length;rt.tryPlay(impact);rt.update(.01);
 const flashAsset=require('../vfx/presets/hit-icearrow-shatter.json').layers.find(l=>l.id==='cold-flash').assetId;
 const visible=nodes.slice(before).filter(n=>n.spec.assetUrl===flashAsset&&n.t?.visible);assert.equal(visible.length,1);
 assert.ok(Math.abs(visible[0].t.x-120)<1e-7&&Math.abs(visible[0].t.y-40*.42)<1e-7,'受擊只在該箭抵達的目標上播放');rt.destroy();
});

test('ICE-TEARS-HIT: a killed target shows the first impact but consumes remaining arrows without more damage',()=>{
 const {h,c,p,specs}=setup('icearrow',7,'tearsOfIce');const es=[h.enemy(1,20,0,'lethal')];let hits=0;
 c.resolveHit=(_p,e)=>{hits++;e.hp=0;return {dmg:100,crit:false,miss:false,killed:true};};
 c.sgCastIceTears(p,c.getStats(),c.SKILLS2.icearrow,'mv-float',es[0]);
 const f=c.SKILL2_RT.grounds.find(f=>f.kind==='icerain');f.hits=f.hitsLeft=1;
 h.advance(c,p,es,.75);assert.equal(hits,1);assert.equal(specs.filter(s=>s.variant==='ice-rain-hit').length,1);
 assert.equal(c.SKILL2_RT.grounds.length,0);
});

test('ICE-TEARS-HIT: positionless compatibility cannot damage a removed original target',()=>{
 const {h,c,p,es,hits,specs}=setup('icearrow',7,'tearsOfIce');
 c.sgCastIceTears(p,c.getStats(),c.SKILLS2.icearrow,'mv-float',es[0]);
 const f=c.SKILL2_RT.grounds.find(f=>f.kind==='icerain');f.hits=f.hitsLeft=1;
 h.advance(c,p,es,.05);f.pos=null;f.follow=false;
 h.advance(c,p,[],.7);assert.equal(hits.length,0);assert.equal(specs.filter(s=>s.variant==='ice-rain-hit').length,0);
 assert.equal(c.SKILL2_RT.grounds.length,0);
});

test('ICE-TEARS-RAIN: invalid targets, downed caster and battle reset cancel pending damage',()=>{
 const {h,c,p,es,hits,specs}=setup('icearrow',7,'tearsOfIce');
 c.sgCastIceTears(p,c.getStats(),c.SKILLS2.icearrow,'mv-float',es[0]);h.advance(c,p,es,.05);
 es[0].hp=0;es[1].pos={x:1000,y:0};es.splice(2,1);h.advance(c,p,es,.7);assert.equal(hits.length,0);
 p.hp=0;h.advance(c,p,es,.1);assert.equal(c.SKILL2_RT.grounds.filter(f=>f.kind==='icerain').length,0);
 const count=specs.length;p.hp=1000;h.advance(c,p,es,3);assert.equal(specs.length,count,'復活不補放舊波次');
 es[0].hp=1e9;c.sgCastIceTears(p,c.getStats(),c.SKILLS2.icearrow,'mv-float',es[0]);h.advance(c,p,es,.05);
 c.resetSkill2RT();h.advance(c,p,es,1);assert.equal(hits.length,0);assert.equal(c.SKILL2_RT.grounds.length,0);
});

test('WATER-ICE-AUDIT: production frost spread hits only the destination after arrival',()=>{
 const nodes=[],backend={createNode(spec){const n={spec};nodes.push(n);return n;},updateNode(n,t){n.t={...t};},destroyNode(n){n.t=null;}};
 const rt=Runtime.create({core:Core,resolver:{resolve:id=>id},fxBackend:backend,zoneBackend:backend,ctx:{playerPos:()=>({x:0,y:0}),posOf:id=>({x:id==='source'?50:150,y:0})}});
 rt.registerPresets(['proj-ice-shard','hit-ice'].map(id=>require('../vfx/presets/'+id+'.json')));
 rt.tryPlay({fxKind:'chain',variant:'frost-spread',targets:['source','target'],travelMs:[0,80],vfx:{projectile:'proj-ice-shard',hit:'hit-ice'}});
 assert.equal(rt.stats().pending,1);rt.update(.1);assert.equal(rt.stats().pending,0);
 const projectileAssets=require('../vfx/presets/proj-ice-shard.json').layers.map(l=>l.assetId);
 const hitAssets=require('../vfx/presets/hit-ice.json').layers.map(l=>l.assetId).filter(id=>!projectileAssets.includes(id));
 const hitNodes=nodes.filter(n=>hitAssets.includes(n.spec.assetUrl));
 const visible=hitNodes.filter(n=>n.t?.visible);assert.ok(visible.length);assert.ok(visible.every(n=>n.t.x>=100),'來源不能播放受擊');rt.destroy();
});
