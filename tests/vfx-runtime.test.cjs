'use strict';
/* ============================================================
   vfx-runtime.test.cjs — VFX Preset 的遊戲端轉接層

   受測對象：js/vfx-runtime.js（Runtime Adapter）
   規格：docs/vfx/VFX_RUNTIME_ADAPTER.md §1（角色語意、主要角色、名目尺寸）

   為什麼用 NullBackend 而不是實機：這一層要驗的全是「決定」——
   哪個角色是主要角色、缺角色時有沒有退回舊畫法、擺在哪、縮放多少、
   場域有沒有依 area.id 合併、狀態光環有沒有隨快照收掉。
   這些在畫面上都長得差不多，只有比對後端實際收到的 transform 才驗得出來。
   ============================================================ */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const VFXCore = require('../js/vfx-core.js');
const VFXRuntime = require('../js/vfx-runtime.js');

const REPO = path.resolve(__dirname, '..');

test('TABLE-ROLES 所有配置角色都播放，缺主要欄不阻止其他欄，命中不重射子彈', () => {
  const roles = Object.fromEntries(['cast','attack','projectile','hit','ground','field'].map(k => [k, 'table-' + k]));
  const {adapter,log} = makeAdapter(Object.values(roles).map(id => unitPreset(id)));
  const spec = {fxKind:'slash', targets:['mv-float-1'], area:{x:100,y:50,r:40}, travelMs:[200], vfx:roles};
  assert.equal(adapter.tryPlay(spec),true);
  adapter.update(.01);
  adapter.update(.20);
  for(const id of Object.values(roles)) assert(log.nodes.some(n => n.spec.assetUrl.includes(id + '.png')),id);
  const before = adapter.stats().played;
  adapter.tryPlay({...spec,fxKind:'impact'});
  assert.equal(adapter.stats().played,before+1);
  adapter.clear();
  assert.equal(adapter.tryPlay({...spec,vfx:{cast:roles.cast}}),true);
  assert.equal(adapter.stats().fx.activeEffects,1);
});

test('TABLE-EMPTY 空表不補舊畫法，指定不存在的名稱不被其他特效替代', () => {
  const {adapter,log}=makeAdapter([unitPreset('available')]);
  assert.equal(adapter.tryPlay({fxKind:'slash',vfx:{}}),true);
  assert.equal(adapter.tryPlay({fxKind:'slash',vfx:{attack:'missing'}}),true);
  assert.equal(log.nodes.length,0);
  assert.equal(adapter.tryPlay({fxKind:'slash'}),false);
});

test('TABLE-GROUND 配置的寒冰箭地板名稱原樣播放，不轉成另一份飛行物', () => {
  const {adapter,log}=makeAdapter([unitPreset('ground-icearrow-frost'),unitPreset('proj-icearrow-frost')]);
  adapter.tryPlay({fxKind:'aura',targets:['mv-float-1'],area:{id:'ice',x:100,y:50,r:30},vfx:{ground:'ground-icearrow-frost'}});
  adapter.update(.01);
  assert(log.nodes.some(n=>n.spec.assetUrl.includes('ground-icearrow-frost.png')));
  assert(!log.nodes.some(n=>n.spec.assetUrl.includes('proj-icearrow-frost.png')));
});

test('WINDBLADE 四向直射月牙刃口朝飛行方向', () => {
 const p=JSON.parse(fs.readFileSync(path.join(REPO,'vfx/presets/proj-wind-crescent.json'),'utf8'));
 for(const angle of [0,Math.PI/2,Math.PI,-Math.PI/2]) {
  const {adapter,log}=makeAdapter([p]);
  adapter.tryPlay({fxKind:'projectile',angle,lineLength:500,bodyLength:40,lineWidth:80,travelMs:[2000],vfx:{projectile:p.id}});adapter.update(.1);
  const n=log.nodes.find(n=>n.spec.assetUrl?.includes('moon-original-01.png'));
  const rot=n.transforms.at(-1).rotation-p.layers[0].rotation;
  assert.ok(Math.abs(Math.atan2(Math.sin(rot-angle),Math.cos(rot-angle)))<1e-6);
 }
});

test('WINDBLADE 月牙隨權威飛行時間續播，長距離仍可見並在抵達回收', () => {
 const p=JSON.parse(fs.readFileSync(path.join(REPO,'vfx/presets/proj-wind-crescent.json'),'utf8'));
 for(const travel of [1,5]) {
  const {adapter,log}=makeAdapter([p]);
  assert.equal(adapter.tryPlay({fxKind:'projectile',variant:'wind-blade',angle:0,lineLength:900,bodyLength:40,lineWidth:80,travelMs:[travel*1000],vfx:{projectile:p.id}}),true);
  for(let i=0;i<48;i++)adapter.update(travel*.8/48);
  assert.equal(adapter.stats().projectiles,1);
  const n=log.nodes.find(n=>n.spec.assetUrl?.includes('moon-original-01.png'));
  assert.ok(n);assert.ok(n.transforms.at(-1).alpha>.5);
  adapter.update(travel*.3);assert.equal(adapter.stats().projectiles,0);
 }
});

test('BLIZZARD 正式霜地依範圍縮放、移動續命不重播並到期回收', () => {
 const p=JSON.parse(fs.readFileSync(path.join(REPO,'vfx/presets/ground-blizzard.json'),'utf8'));
 const frames=[];
 for(const width of [300,600]) {
  const {adapter,log}=makeAdapter([p]);
  const ev=x=>({fxKind:'aura',variant:'blizzard',dur:2,area:{id:'blizzard-test',x,y:200,w:width,h:150},vfx:{ground:p.id}});
  assert.equal(adapter.tryPlay(ev(100)),true);adapter.update(.1);
  const n=log.nodes.find(n=>n.spec.assetUrl?.includes('smoke_04.png'));
  assert.ok(n);assert.equal(n.tag,'zone');frames.push(n.transforms.at(-1).scaleX);
  const start=n.transforms.at(-1).x;
  adapter.tryPlay(ev(160));for(let i=0;i<60;i++)adapter.update(1/60);
  assert.ok(Math.abs(n.transforms.at(-1).x-start-60)<.5);
  assert.equal(adapter.stats().played,1);assert.equal(adapter.stats().grounds,1);
  adapter.update(5);assert.equal(adapter.stats().grounds,0);
 }
 assert.ok(Math.abs(frames[1]/frames[0]-2)<.0001);
});

test('THUNDERFALL 60 度斜落且只在權威落地事件播放衝擊', () => {
 const ps=['proj-thunderfall-sky','hit-thunderfall-impact'].map(id=>JSON.parse(fs.readFileSync(path.join(REPO,'vfx/presets',id+'.json'),'utf8')));
 const {adapter,log}=makeAdapter(ps);
 // 此案例只測飛行物與受擊時序。若同時填 attack，依多角色規則本來就會立即播放。
 const vfx={projectile:ps[0].id,hit:ps[1].id};
 assert.equal(adapter.tryPlay({fxKind:'rain',variant:'thunder-fall',angle:null,targets:['mv-float-2'],area:{x:300,y:50,r:150},travelMs:[700],vfx}),true);
 adapter.update(.01);
 const body=log.nodes.find(n=>n.spec.assetUrl?.endsWith(ps[0].layers.find(l=>l.id==='dense-core').assetId));
 assert.ok(body);const authored=ps[0].layers.find(l=>l.id==='dense-core');
 assert.ok(Math.abs(body.transforms.at(-1).rotation-(Math.PI/3+(authored.rotation||0)+authored.rotationOverLife.at(-1)[1]*.01/ps[0].duration))<.001);
 assert.equal(adapter.stats().played,1);
 adapter.update(2);assert.equal(adapter.stats().played,1,'抵達不預播額外命中');
 /* 正式落地事件只帶 hit 角色（skills2 thunder-fall-impact：vfxRoles {hit}）；飛行物已在起飛事件播過。 */
 assert.equal(adapter.tryPlay({fxKind:'impact',variant:'thunder-fall-impact',targets:['mv-float-2'],area:{x:300,y:50,r:150},vfx:{hit:vfx.hit}}),true);
 /* 帶坑痕圖層（impact-ground-*）的落地 Preset 會拆成地板＋爆炸兩份同時播放（72559e95）。 */
 const parts=ps[1].layers.some(l=>l.id.startsWith('impact-ground-'))?2:1;
 assert.equal(adapter.stats().played,1+parts,'權威落地事件只播放一次範圍衝擊');
});

test('ROCKARMOR and EARTH-REVERSAL share object textures and cross actor depth without restarting',()=>{
 const read=id=>JSON.parse(fs.readFileSync(path.join(REPO,'vfx/presets/'+id+'.json'),'utf8'));
 const normal=read('aura-rockarmor-stone'),blue=read('aura-earth-reversal');
 assert.equal(normal.layers.length,20);assert.equal(new Set(normal.layers.slice(0,18).map(l=>l.assetId)).size,3);
 normal.layers.forEach((l,i)=>{assert(!l.sheet);assert.equal(l.assetId,blue.layers[i].assetId);if(l.id.startsWith('stone-') && !l.id.endsWith('-plate'))assert.notEqual(l.tint,blue.layers[i].tint);});
 for(const p of [normal,blue])for(const scale of [1,2]){
 let point={x:300,y:150};const {adapter,log}=makeAdapter([p],{profile:{scale},ctx:{footOf:()=>point,posOf:()=>point,playerPos:()=>point}});
 const spec={fxKind:'aura',variant:'rock-armor',targets:['pv-float'],dur:1,vfx:{ground:p.id}};
 const seen=new Set();for(let frame=0;frame<45;frame++){point={x:300+frame,y:150};assert(adapter.tryPlay(spec));adapter.update(.11);
 const back=log.nodes.filter(n=>n.tag==='zone'),front=log.nodes.filter(n=>n.tag==='fx');assert.equal(back.length,20);assert.equal(front.length,18);for(let i=18;i<20;i++){const floor=back[i].transforms.at(-1);assert.equal(floor.x,point.x);assert(floor.alpha>0);assert.equal(back[i].spec.assetUrl.includes('light_03.png'),true);}
 assert.ok(back.every(n=>n.transforms.at(-1).sortY<point.y),'後方石碑低於角色的排序值: '+JSON.stringify({point,sortY:back.map(n=>n.transforms.at(-1).sortY)}));
 assert.ok(front.every(n=>n.transforms.at(-1).sortY>point.y),'前方石碑高於角色的排序值');
 for(let i=0;i<18;i++){const a=back[i].transforms.at(-1),b=front[i].transforms.at(-1);for(const key of ['x','y','scaleX','scaleY','rotation'])assert.equal(a[key],b[key]);const enter=Math.min(1,(frame+1)*.11/.3),opacity=enter*enter*(3-2*enter);assert(Math.abs(a.alpha+b.alpha-p.layers[i].alpha*opacity)<1e-6);}
 const t=front[0].transforms.at(-1);seen.add(t.alpha>.5);}
 assert.equal(seen.size,2);adapter.update(4);assert.equal(adapter.stats().grounds,0);assert.equal(adapter.stats().fx.activeEffects,0);assert.equal(adapter.stats().zone.activeEffects,0);adapter.destroy();
 }
});

test('ROCKARMOR edited geometry also drives blue evolution',()=>{
 const read=id=>JSON.parse(fs.readFileSync(path.join(REPO,'vfx/presets/'+id+'.json'),'utf8'));
 const normal=read('aura-rockarmor-stone'),blue=read('aura-earth-reversal');
 const base=JSON.stringify(blue);normal.layers.forEach(l=>{l.scale.x*=2;l.scale.y*=3;l.position.x+=17;if(l.offsetXOverLife)l.offsetXOverLife.forEach(v=>v[1]*=2);});
 const run=id=>{const {adapter,log}=makeAdapter([blue,normal]);adapter.tryPlay({fxKind:'aura',targets:['pv-float'],dur:5,vfx:{ground:id}});adapter.update(.5);return log.nodes.map(n=>({tag:n.tag,t:n.transforms.at(-1)}));};
 const a=run(normal.id),b=run(blue.id);assert.equal(a.length,b.length);
 a.forEach((n,i)=>{assert.equal(n.tag,b[i].tag);for(const k of ['x','y','scaleX','scaleY','rotation','alpha'])assert.equal(n.t[k],b[i].t[k]);});assert.equal(JSON.stringify(blue),base);
});
test('ROCKARMOR tiers 8–10 split each orbiting stone across the actor depth',()=>{
 for(const suffix of ['08','09','10']){
  const id='aura-rockarmor-stone-'+suffix;
  const preset=JSON.parse(fs.readFileSync(path.join(REPO,'vfx/presets/'+id+'.json'),'utf8'));
  const point={x:300,y:150};
  const {adapter,log}=makeAdapter([preset],{ctx:{footOf:()=>point,posOf:()=>point,playerPos:()=>point}});
  assert.equal(adapter.tryPlay({fxKind:'aura',variant:'rock-armor',targets:['pv-float'],dur:1,vfx:{ground:id}}),true,id);
  adapter.update(.11);
  const back=log.nodes.filter(n=>n.tag==='zone'),front=log.nodes.filter(n=>n.tag==='fx');
  assert.equal(back.length,preset.layers.length,id);
  assert.equal(front.length,preset.layers.filter(l=>/^stone-\d+-/.test(l.id)).length,id);
  assert.ok(back.every(n=>n.transforms.at(-1).sortY<point.y),id+' 後方');
  assert.ok(front.every(n=>n.transforms.at(-1).sortY>point.y),id+' 前方');
  adapter.destroy();
 }
});
test('天地共生的表定白光依五秒復甦事件持續，不在舊 0.9 秒結束',()=>{
 const p=JSON.parse(fs.readFileSync(path.join(REPO,'vfx/presets/pillar-light.json'),'utf8'));
 const {adapter}=makeAdapter([p],{ctx:{footOf:()=>({x:0,y:0}),posOf:()=>({x:0,y:0}),playerPos:()=>({x:0,y:0})}});
 assert.equal(adapter.tryPlay({fxKind:'rain',variant:'pillar',dur:5,targets:['pv-float'],hit:false,vfx:{attack:p.id}}),true);
 adapter.update(4.5);assert.equal(adapter.stats().fx.activeEffects,1);
 adapter.update(.6);assert.equal(adapter.stats().fx.activeEffects,0);
 adapter.destroy();
});

test('玩家與敵人復活光柱落在腳點，其他單體特效仍落在身體中心',()=>{
 const presets=[unitPreset('pillar-light'),unitPreset('pillar-earth'),unitPreset('ordinary-hit')];
 const log={nodes:[],updates:[]};
 const ctx={posOf:()=>({x:120,y:80}),footOf:()=>({x:120,y:126}),playerPos:()=>({x:0,y:0})};
 const rt=VFXRuntime.create({core:VFXCore,resolver:RESOLVER,fxBackend:recordingBackend(log,'fx'),
   airBackend:recordingBackend(log,'air'),billboardBackend:recordingBackend(log,'billboard'),ctx});
 rt.registerPresets(presets);
 for(const [id,target] of [['pillar-light','pv-float'],['pillar-earth','mv-float-1']]){
   assert.equal(rt.tryPlay({fxKind:'rain',variant:'pillar',targets:[target],hit:false,vfx:{attack:id}}),true);
   rt.update(.01);
   const n=log.nodes.find(n=>n.spec.assetUrl.endsWith(id+'.png'));
   assert.equal(n.transforms.at(-1).y,126,id+' 必須落在腳下');
 }
 assert.equal(rt.tryPlay({fxKind:'slash',targets:['mv-float-1'],hit:false,vfx:{attack:'ordinary-hit'}}),true);
 rt.update(.01);
 assert.equal(log.nodes.find(n=>n.spec.assetUrl.endsWith('ordinary-hit.png')).transforms.at(-1).y,80);
 rt.destroy();
});

test('TORNADO 持續場域本體定位縮放並跨節拍保持同一實例', () => {
 const p=JSON.parse(fs.readFileSync(path.join(REPO,'vfx/presets/fire-tornado-inferno.json'),'utf8'));
 const {adapter,log}=makeAdapter([p]);
 const spec={fxKind:'impact',variant:'pillar',dur:.5,area:{id:'fire-1',x:100,y:50,r:60},vfx:{field:p.id}};
 assert.equal(adapter.tryPlay(spec),true);adapter.update(.3);
 const body=log.nodes.find(n=>n.spec.assetUrl?.endsWith(p.layers.find(l=>l.id==='baked-fire-column').assetId));
 assert.equal(body.tag,'fx');
 const authored=p.layers.find(l=>l.id==='baked-fire-column');
 const t=body.transforms.at(-1);assert.equal(t.x,100+(authored.position?.x||0)*60/p.sizing.authored.radius);assert.equal(t.y,50+(authored.position?.y||0)*60/p.sizing.authored.radius);assert.equal(t.scaleX/authored.scale.x,t.scaleY/authored.scale.y);
 adapter.tryPlay(spec);adapter.update(.3);assert.equal(adapter.stats().played,1);
 adapter.update(3);assert.equal(adapter.stats().grounds,0);
});

test('FIREWALL 三柱沿火牆軸排列，直立等比、續命與回收', () => {
 const p=JSON.parse(fs.readFileSync(path.join(REPO,'vfx/presets/ground-firewall.json'),'utf8'));
 for(const angle of [0,Math.PI/4,Math.PI/2,Math.PI]) {
  const {adapter,log}=makeAdapter([p]);
  const spec={fxKind:'aura',variant:'firewall',dur:.5,area:{id:'wall',x:300,y:200,w:360,h:120,a:angle},vfx:{ground:p.id}};
  assert.equal(adapter.tryPlay(spec),true);adapter.update(.3);
  const bodies=log.nodes.filter(n=>n.spec.assetUrl?.includes('fire-flow.png'));
  assert.equal(bodies.length,3);
  bodies.forEach((b,i)=>{
   const t=b.transforms.at(-1);
   const authored=p.layers.find(l=>l.id==='column-'+i+'-baked-fire-column');
   assert.equal(b.tag,'fx');assert.equal(t.scaleX/authored.scale.x,t.scaleY/authored.scale.y);assert.equal(t.rotation,0);
   assert.ok(Math.abs(t.x-(300+Math.cos(angle)*(i-1)*96+(authored.position.x-(i-1)*p.sizing.authored.width*.8/3)*120/(p.sizing.authored.width/3)))<1e-6);
   assert.ok(Math.abs(t.y-(200+Math.sin(angle)*(i-1)*96))<1e-6);
  });
  adapter.tryPlay(spec);adapter.update(.3);assert.equal(adapter.stats().played,3);
  adapter.update(3);assert.equal(adapter.stats().grounds,0);
 }
});

test('TORNADO 0.3 秒升起與淡出，續命不重播進場', () => {
 const p=JSON.parse(fs.readFileSync(path.join(REPO,'vfx/presets/fire-tornado-inferno.json'),'utf8'));
 const {adapter,log}=makeAdapter([p]);
 const spec={fxKind:'impact',variant:'pillar',dur:.5,area:{id:'rise',x:0,y:0,r:60},vfx:{field:p.id}};
 adapter.tryPlay(spec);adapter.update(.15);
 const body=log.nodes.find(n=>n.spec.assetUrl?.endsWith(p.layers.find(l=>l.id==='baked-fire-column').assetId));
 const authored=p.layers.find(l=>l.id==='baked-fire-column');
 const alpha=authored.alpha===undefined?1:authored.alpha;
 assert.ok(Math.abs(body.transforms.at(-1).alpha/alpha-.5)<1e-6);
 assert.ok(Math.abs(body.transforms.at(-1).scaleX/authored.scale.x-.5*60/p.sizing.authored.radius)<1e-6);
 assert.ok(Math.abs(body.transforms.at(-1).scaleY/authored.scale.y-.5*60/p.sizing.authored.radius)<1e-6);
 adapter.update(.15);assert.equal(body.transforms.at(-1).alpha,alpha);
 adapter.tryPlay(spec);adapter.update(.15);assert.equal(body.transforms.at(-1).alpha,alpha);
 adapter.update(.95);assert.ok(Math.abs(body.transforms.at(-1).alpha/alpha-.5)<1e-6);
 assert.ok(Math.abs(body.transforms.at(-1).scaleX/authored.scale.x-.5*60/p.sizing.authored.radius)<1e-6);
 assert.ok(Math.abs(body.transforms.at(-1).scaleY/authored.scale.y-.5*60/p.sizing.authored.radius)<1e-6);
 adapter.update(.151);assert.equal(adapter.stats().grounds,0);
});

test('COUNTER 反擊從角色飛向敵人，追加子彈延遲 0.2 秒', () => {
 const p=JSON.parse(fs.readFileSync(path.join(REPO,'vfx/presets/proj-counter-ripple.json'),'utf8'));
 const {adapter,log}=makeAdapter([p]);
 const spec={fxKind:'strike',variant:'counter-riposte',targets:['mv-float-2'],travelMs:[200],vfx:{projectile:p.id}};
 assert.equal(adapter.tryPlay(spec),true);
 adapter.tryPlay({...spec,delayMs:200});
 adapter.update(.1);assert.equal(adapter.stats().played,1);
 const body=log.nodes.find(n=>n.spec.assetUrl===RESOLVER.resolve(p.layers[0].assetId));
 assert.ok(body.transforms.at(-1).x>0 && body.transforms.at(-1).x<300);
 adapter.update(.11);assert.equal(adapter.stats().played,2);
 adapter.update(1);assert.equal(adapter.stats().fx.activeEffects,0);
});

test('BLOODBLADE 核准爆破在命中目標播放並完整消退', () => {
  const preset = JSON.parse(fs.readFileSync(path.join(REPO,'vfx/presets/hit-bloodblade-burst.json'),'utf8'));
  const {adapter,log} = makeAdapter([preset]);
  assert.equal(adapter.tryPlay({fxKind:'slash',variant:'bloodblade',targets:['mv-float-2'],vfx:{attack:preset.id}}),true);
  adapter.update(.035);
  const spriteAssets = preset.layers.filter(l=>l.type==='sprite').map(l=>RESOLVER.resolve(l.assetId));
  const sprites = log.nodes.filter(n=>spriteAssets.includes(n.spec.assetUrl));
  assert.ok(sprites.length >= 4);
  for(const n of sprites){const t=n.transforms.at(-1);assert.equal(t.x,300);assert.equal(t.y,50);}
  assert.equal(adapter.stats().skipped,0);
  adapter.update(.265);
  const burst = log.nodes.find(n=>n.spec.assetUrl===RESOLVER.resolve(preset.layers.find(l=>l.id==='blood-burst').assetId));
  assert.ok(burst.transforms.at(-1).alpha > .7, '0.3 秒仍有清楚紅色主體');
  adapter.update(1);
  assert.equal(adapter.stats().fx.activeEffects,0);
});

test('FIELD 持續本體與地面提示分層、同 id 不互相替換，舊 ground 仍可用', () => {
  const {adapter,log}=makeAdapter([unitPreset('body',5),unitPreset('floor',5)]);
  /* 雷球（thunder-orb）自 a6f3848c 起整組改走球心投影的立牌層；這裡驗泛用場域分層，用中性名稱。 */
  const spec={fxKind:'aura',variant:'test-field',dur:.35,area:{id:'orb-1',x:10,y:20,r:30},vfx:{field:'body',ground:'floor'}};
  assert.equal(adapter.tryPlay(spec),true);
  adapter.update(.01);
  assert.equal(adapter.stats().grounds,2);
  assert.ok(lastOf(log,'fx'));
  assert.ok(lastOf(log,'zone'));
  for(let i=0;i<4;i++){adapter.tryPlay(spec);adapter.update(.1);}
  assert.equal(adapter.stats().played,2,'重複節拍只續命，不重建本體或地面');
  adapter.update(2);
  assert.equal(adapter.stats().grounds,0,'本體與地面均到期回收');
  assert.equal(adapter.tryPlay({...spec,vfx:{ground:'floor'}}),true);
  assert.equal(adapter.stats().grounds,1);
  adapter.clear();
  assert.equal(adapter.stats().grounds,0);
});

test('GALE 月牙只在主目標播放，依半徑等比縮放、不壓扁或複製', () => {
  const moon = unitPreset('moon');
  moon.sizing = {shape:'custom',widthM:10,heightM:10,authored:{width:100,height:100,radius:50}};
  const {adapter, log} = makeAdapter([moon]);
  adapter.tryPlay({fxKind:'slash',variant:'gale-moon',targets:['mv-float-1','mv-float-2'],
    area:{x:100,y:50,r:75},vfx:{attack:'moon'}});
  adapter.update(.05);
  assert.equal(log.nodes.length,1);
  const t=log.nodes[0].transforms.at(-1);
  assert.equal(t.x,100); assert.equal(t.y,50);
  assert.equal(t.scaleX,1.5); assert.equal(t.scaleY,1.5);
  assert.equal(t.rotation,0);
  for (let repeat=0;repeat<2;repeat++) {
    adapter.tryPlay({fxKind:'slash',variant:'gale-moon',targets:['mv-float-1'],
      area:{x:100,y:50,r:75},vfx:{attack:'moon'}});
    adapter.update(.01);
    assert.equal(log.nodes.at(-1).transforms.at(-1).rotation,0);
  }
  adapter.clear();
  adapter.tryPlay({fxKind:'slash',variant:'gale-moon',targets:['mv-float-1'],
    area:{x:100,y:50,r:75},vfx:{attack:'moon'}});
  adapter.update(.01);
  assert.equal(log.updates.at(-1).rotation,0);
});

test('GALE 八方向與連續施放皆保留作者局部角度，不套用面敵旋轉', () => {
  const preset=unitPreset('moon');preset.layers[0].rotation=.4;
  const {adapter,log}=makeAdapter([preset]);
  for (let i=0;i<8;i++) {
    adapter.clear();
    const a=i*Math.PI/4;
    const x=Math.cos(a)*100,y=Math.sin(a)*100;
    adapter.tryPlay({fxKind:'slash',variant:'gale-moon',targets:[],area:{x,y,r:50},vfx:{attack:'moon'}});
    adapter.update(.01);
    const expected=.4;
    assert.ok(Math.abs(log.updates.at(-1).rotation-expected)<1e-9);
  }
  adapter.clear();
  adapter.tryPlay({fxKind:'slash',variant:'gale-moon',sourceId:'mv-float-2',targets:['mv-float-1'],vfx:{attack:'moon'}});
  adapter.update(.01);
  assert.equal(log.updates.at(-1).rotation,.4);
  adapter.clear();
  adapter.tryPlay({fxKind:'slash',variant:'gale-moon',targets:[],area:{x:0,y:0,r:50},vfx:{attack:'moon'}});
  adapter.update(.01);
  assert.equal(log.updates.at(-1).rotation,.4);
});

test('THRUST 八方向各三條平行道，尺寸／位置來自事件，飛行物不預播命中', () => {
  const lance = unitPreset('lance');
  lance.sizing = { shape: 'rectangle', widthM: 12, heightM: 3, authored: { width: 120, height: 30 } };
  const { adapter, log } = makeAdapter([lance, unitPreset('hit')]);
  assert.equal(adapter.tryPlay({ fxKind: 'slash', variant: 'thrust-octagonal', projectile: true,
    targets: ['mv-float-1'], angle: Math.PI / 2, lineLength: 240, lineWidth: 60, travelMs: [1000],
    laneOffsets: [-30, 0, 30], directionCount: 8, vfx: { attack: 'lance', hit: 'hit' } }), true);
  adapter.update(0.01);
  assert.equal(log.nodes.length, 24);
  const transforms = log.nodes.map(n => n.transforms.at(-1));
  assert.ok(transforms.every(t => Math.abs(t.scaleX - 0.02) < 1e-8 && t.scaleY === 4 / 3));
  adapter.update(0.49);
  const moved = log.nodes.map(n => n.transforms.at(-1));
  assert.ok(moved.every(t => Math.abs(t.scaleX - 2 / 3) < 1e-8 && t.scaleY === 4 / 3));
  assert.ok(moved.some(t => Math.abs(t.x - 30) < 1e-8 && Math.abs(t.y - 40) < 1e-8));
  adapter.update(0.2);
  assert.ok(log.nodes.every(n => Math.abs(n.transforms.at(-1).scaleX - 2 / 3) < 1e-8));
  assert.ok(transforms.some(t => Math.abs(t.x - 30) < 1e-8 && Math.abs(t.y) < 1e-8));
  assert.equal(new Set(transforms.map(t => t.rotation.toFixed(4))).size, 8);
  adapter.clear(); assert.equal(adapter.stats().fx.activeEffects, 0);
});

test('THRUST 四方事件不依斜向目標旋轉，保留平行道與飛行方向', () => {
  const { adapter, log } = makeAdapter([unitPreset('lance')]);
  adapter.tryPlay({ fxKind: 'slash', variant: 'thrust-octagonal', projectile: true,
    targets: ['mv-float-1'], angle: 0, lineLength: 240, lineWidth: 60, travelMs: [1000],
    laneOffsets: [-30, 0, 30], directionCount: 4, vfx: { attack: 'lance' } });
  adapter.update(.5);
  assert.equal(log.nodes.length, 12);
  const transforms = log.nodes.map(n => n.transforms.at(-1));
  assert.deepEqual([...new Set(transforms.map(t => t.rotation.toFixed(6)))].sort(),
    [0, Math.PI / 2, Math.PI, Math.PI * 1.5].map(a => a.toFixed(6)).sort());
  assert.ok(transforms.some(t => Math.abs(t.x - 40) < 1e-8 && Math.abs(t.y) < 1e-8));
  assert.ok(transforms.some(t => Math.abs(t.y - 40) < 1e-8 && Math.abs(t.x) < 1e-8));
});

test('THRUST 高塔直送 Adapter 的波次遵守 delayMs，clear 取消未播波次', () => {
  const { adapter, log } = makeAdapter([unitPreset('lance')]);
  const spec = { fxKind: 'slash', variant: 'thrust', lineLength: 120, lineWidth: 30,
    targets: ['mv-float-1'], angle: null, delayMs: 90, vfx: { attack: 'lance' } };
  assert.equal(adapter.tryPlay(spec), true);
  adapter.update(0.08); assert.equal(log.nodes.length, 0);
  adapter.update(0.02); assert.equal(log.nodes.length, 1);
  assert.equal(log.nodes[0].transforms.at(-1).rotation, Math.atan2(50, 100));
  adapter.tryPlay(spec); adapter.clear(); adapter.update(0.2);
  assert.equal(adapter.stats().fx.activeEffects, 0);
});

/* ---- 測試替身 ---------------------------------------------------------- */

/* 記錄每一次 createNode／updateNode，用來檢查「畫在哪、多大」。 */
function recordingBackend(log, tag) {
  return {
    createNode(spec) { const n = { tag, spec, transforms: [] }; log.nodes.push(n); return n; },
    updateNode(node, t) {
      if (!t || t.visible === false) return;
      node.transforms.push({ x: t.x, y: t.y, rotation: t.rotation, scaleX: t.scaleX, scaleY: t.scaleY, alpha: t.alpha, frame: t.frame, sortY: t.sortY, deformation: t.deformation ? {...t.deformation} : null });
      for (const key of ['tint','perspective','cameraDepth','motionAngle','anchorX','anchorY']) node.transforms.at(-1)[key] = t[key];
      if (t.skewX) node.transforms[node.transforms.length - 1].skewX = t.skewX;
      log.updates.push({ tag, x: t.x, y: t.y, rotation: t.rotation, scaleX: t.scaleX, scaleY: t.scaleY });
    },
    destroyNode() {},
    destroy() {}
  };
}

const RESOLVER = { has: () => true, resolve: (id) => '/' + id };

/* 一份最小 preset：單一 sprite、不隨生命週期變形，
   這樣後端收到的 scale 就等於 Adapter 決定的 scale（乘上圖層自身的 1）。 */
function unitPreset(id, duration, loop) {
  return {
    schemaVersion: 1, id, duration: duration || 1, loop: !!loop,
    /* 每份 preset 用不同的 assetId：Core 會把同一種 nodeSpec 的節點放回池子重用，
       素材相同的話「新建了幾個節點」就分不出是哪一份特效。 */
    layers: [{ id: 'a', type: 'sprite', assetId: id + '.png', zIndex: 0, scale: { x: 1, y: 1 } }]
  };
}

const ENT = {
  'mv-float-1': { x: 100, y: 50 },
  'mv-float-2': { x: 300, y: 50 },
  'pv-float': { x: 0, y: 0 }
};

test('WIND-CHASER 追加斬擊與受擊特效逐敵人播放，保留配置尺寸及事件方向', () => {
  for (const attackId of ['slash-wind-crescent', 'configured-chaser-slash', 'burst-vacuum-shockwave']) {
    const attack = unitPreset(attackId), hit = unitPreset('configured-chaser-hit');
    attack.sizing = { shape: 'custom', widthM: 6, heightM: 6, authored: { width: 120, height: 120 } };
    const { adapter, log } = makeAdapter([attack, hit], { profile: { scale: .3, areaScale: .3 } });
    assert.equal(adapter.tryPlay({ fxKind: 'slash', variant: 'wind-chaser-slash',
      targets: ['mv-float-1', 'mv-float-2'], angle: .8,
      vfx: { attack: attackId, hit: hit.id } }), true);
    adapter.update(.01);
    for (const preset of [attack, hit]) {
      const nodes = log.nodes.filter(n => n.spec.assetUrl.endsWith(preset.id + '.png'));
      assert.equal(nodes.length, 2, preset.id);
      assert.deepEqual(nodes.map(n => ({ x: n.transforms.at(-1).x, y: n.transforms.at(-1).y })),
        [ENT['mv-float-1'], ENT['mv-float-2']]);
      for (const node of nodes) {
        const transform = node.transforms.at(-1);
        if (preset === attack) {
          assert.equal(transform.scaleX, 1);
          assert.equal(transform.scaleY, 1);
          assert.equal(transform.rotation, .8);
        }
      }
    }
  }
});

test('WIND-CHASER-SPIN 四段旋轉本體逐敵人跟隨，維持表定6米半徑與事件時長', () => {
  const sizing=JSON.parse(fs.readFileSync(path.join(REPO,'vfx/presets/slash-wind-spin.json'),'utf8')).sizing;
  assert.equal(sizing.radiusM,6);assert.equal(sizing.authored.radius,272);
  for(const authoredSizing of [null,sizing]) {
  const preset=unitPreset('configured-chaser-spin',.2), pos={a:{x:90,y:40},b:{x:220,y:70}};
  if(authoredSizing)preset.sizing=authoredSizing;
  const {adapter,log}=makeAdapter([preset],{profile:{scale:.3},ctx:{
    posOf:id=>({...pos[id]}),playerPos:()=>({x:0,y:0}),chainPoint:id=>pos[id]}});
  adapter.tryPlay({fxKind:'slash',variant:'wind-chaser-spin',dur:.8,
    targets:['a','b'],vfx:{attack:preset.id},hit:false});
  adapter.update(.1);assert.equal(log.nodes.length,2);
  pos.a={x:120,y:45};adapter.update(.2);
  assert.equal(adapter.stats().fx.activeEffects,2);
  assert.deepEqual(log.nodes.map(n=>({x:n.transforms.at(-1).x,y:n.transforms.at(-1).y})),[pos.a,pos.b]);
  for(const node of log.nodes)for(const axis of ['scaleX','scaleY'])
    assert.ok(Math.abs(node.transforms.at(-1)[axis]-(authoredSizing ? .22058823529411764 : 1))<1e-9,
      '跟隨更新保留60世界單位半徑，不受場景倍率或原繪製尺寸影響');
  adapter.update(.51);assert.equal(adapter.stats().fx.activeEffects,0);
  }
});

test('THUNDER-FLASH 光束原點、100×10米矩形與方向取自事件，伸展時間同步且不受場景倍率改變',()=>{
 const p=unitPreset('configured-flash',.28);
 p.sizing={shape:'custom',widthM:30,heightM:10,authored:{width:300,height:100}};
 p.layers[0].anchor={x:0,y:.5};p.layers[0].scaleXOverLife=[[0,0],[2/7,1],[1,1]];
 for(const a of [0,Math.PI/2,Math.PI]){
  const {adapter,log}=makeAdapter([p],{profile:{scale:.3,areaScale:.5}});
  adapter.tryPlay({fxKind:'slash',variant:'gale-thunder-flash',area:{x:-500,y:10,w:1000,h:100,a},travelMs:[80],vfx:{attack:p.id}});
  adapter.update(.04);let t=log.nodes[0].transforms.at(-1);
  assert.ok(Math.abs(t.scaleX-5/3)<1e-5);assert.equal(t.scaleY,1);assert.equal(t.x,-500);assert.equal(t.y,10);assert.equal(t.rotation,a);
  adapter.update(.04);t=log.nodes[0].transforms.at(-1);assert.ok(Math.abs(t.scaleX-10/3)<1e-5);
 }
});

test('SINGLE-SIZE 單體攻擊保留製作尺寸，立即與延遲一致，範圍仍依半徑縮放',()=>{
 for(const delay of [0,200])for(const profileScale of [1,.35]){
  const p=unitPreset('configured-attack');
  p.sizing={shape:'custom',widthM:6,heightM:6,authored:{width:120,height:120}};
  const {adapter,log}=makeAdapter([p],{profile:{scale:profileScale,areaScale:1}});
  adapter.tryPlay({fxKind:'slash',targets:['mv-float-1'],travelMs:[delay],vfx:{attack:p.id}});
  adapter.update(.25);
  const t=log.nodes[0].transforms.at(-1);
  assert.equal(t.scaleX,1);assert.equal(t.scaleY,1);assert.equal(t.x,100);assert.equal(t.y,50);
 }
 const p=unitPreset('configured-area');
 p.sizing={shape:'custom',widthM:6,heightM:6,authored:{width:120,height:120}};
 const {adapter,log}=makeAdapter([p]);
 adapter.tryPlay({fxKind:'slash',area:{x:100,y:50,r:120},vfx:{attack:p.id}});adapter.update(.01);
 const t=log.nodes[0].transforms.at(-1);assert.equal(t.scaleX,2);assert.equal(t.scaleY,2);
});

test('ATTACK-FACING 八方向以正右方為基準，立即與延遲保留出手角及作者局部旋轉',()=>{
 for(const plane of [false,true])for(const delay of [0,200])for(let d=0;d<8;d++){
  const angle=d*Math.PI/4, preset=unitPreset('aim-test');preset.layers[0].rotation=.3;
  if(plane)preset.layers[0].projection={x:1,y:.5};
  const foot={a:{x:100*Math.cos(angle),y:50*Math.sin(angle)},b:{x:-100*Math.cos(angle),y:-50*Math.sin(angle)}};
  const {adapter,log}=makeAdapter([preset],{groundScale:.5,ctx:{
   playerPos:()=>({x:0,y:-25}),footOf:id=>foot[id]||{x:0,y:0},
   posOf:id=>({x:foot[id].x,y:foot[id].y-30})}});
  const original=[foot.a,foot.b].map(p=>Math.atan2(p.y/(plane?.5:1),p.x));
  adapter.tryPlay({fxKind:'slash',targets:['a','b'],travelMs:[delay],hit:false,vfx:{attack:preset.id}});
  if(delay){adapter.update(.1);assert.equal(log.nodes.length,0);foot.a={x:180,y:80};}
  adapter.update(.11);assert.equal(log.nodes.length,2);
  log.nodes.forEach(node=>{
   const t=node.transforms.at(-1);
   const i=['a','b'].findIndex(id=>Math.abs(t.x-foot[id].x)<1e-8&&Math.abs(t.y-foot[id].y+30)<1e-8);
   assert.ok(i>=0,'各自仍定位在原目標身上');
   const local=original[i]+.3, expected=plane?Math.atan2(.5*Math.sin(local),Math.cos(local)):local;
   const actual=t.rotation;
   assert.ok(Math.abs(Math.atan2(Math.sin(actual-expected),Math.cos(actual-expected)))<1e-8,
    JSON.stringify({plane,delay,d,actual,expected}));
   if(!plane){assert.equal(node.transforms.at(-1).scaleX,1);assert.equal(node.transforms.at(-1).scaleY,1);}
  });
 }
});

test('ATTACK-FACING 明確零角優先，範圍幾何方向與受擊圖層維持各自契約',()=>{
 const preset=unitPreset('aim-explicit'), hit=unitPreset('aim-hit');
 const {adapter,log}=makeAdapter([preset,hit]);
 adapter.tryPlay({fxKind:'slash',angle:0,targets:['mv-float-1'],vfx:{attack:preset.id,hit:hit.id}});
 adapter.update(.01);assert.equal(log.nodes[0].transforms.at(-1).rotation,0);
 assert.equal(log.nodes[1].transforms.at(-1).rotation,0);
 adapter.clear();adapter.tryPlay({fxKind:'slash',angle:0,area:{x:100,y:50,w:200,h:100,a:.7},vfx:{attack:preset.id}});
 adapter.update(.01);assert.equal(log.updates.at(-1).rotation,.7);
});

test('CLEAVE-FACING 原地及飛行圓形刀波沿事件面敵角旋轉，尺寸及時長不變',()=>{
 for(const role of ['attack','projectile'])for(const angle of [0,Math.PI/2,Math.PI,-Math.PI/2,Math.PI/4]){
  const preset=unitPreset('aim-cleave',1);preset.layers[0].position={x:20,y:0};
  preset.sizing={shape:'circle',radiusM:6,authored:{radius:100}};
  const {adapter,log}=makeAdapter([preset]);
  adapter.tryPlay({fxKind:role==='attack'?'slash':'projectile',variant:'cleave-ring',angle,
   area:{x:30,y:40,r:120},travelMs:[800],hit:false,vfx:{[role]:preset.id}});
  adapter.update(.1);const t=log.nodes[0].transforms.at(-1);
  assert.ok(Math.abs(t.x-(30+24*Math.cos(angle)))<1e-8);
  assert.ok(Math.abs(t.y-(40+24*Math.sin(angle)))<1e-8);
  assert.equal(t.rotation,angle);assert.equal(t.scaleX,1.2);assert.equal(t.scaleY,1.2);
  adapter.update(.71);assert.equal(adapter.stats().fx.activeEffects,0);
 }
});

test('FACING-TILT 正式迴旋斬與飛行刀波八向只改內部朝向，不旋轉橢圓外框',()=>{
 const matrix=t=>[Math.cos(t.rotation)*t.scaleX,Math.sin(t.rotation)*t.scaleX,
  -Math.sin(t.rotation-(t.skewX||0))*t.scaleY,Math.cos(t.rotation-(t.skewX||0))*t.scaleY];
 const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-7,`${a} != ${b}`);
 for(const name of ['slash-cleave-ring-warm','proj-cleave-ring-tricolor-09']){
  const preset=JSON.parse(fs.readFileSync(path.join(REPO,'vfx/presets/'+name+'.json'),'utf8'));
  const unchanged=JSON.stringify(preset), role=name.startsWith('proj-')?'projectile':'attack';
  const play=angle=>{
   const {adapter,log}=makeAdapter([preset]);
   adapter.tryPlay({fxKind:role==='attack'?'slash':'projectile',variant:'cleave-ring',angle,
    area:{x:30,y:40,r:120},travelMs:[420],hit:false,vfx:{[role]:name}});
   adapter.update(.14); const transforms=log.nodes.map(n=>({...n.transforms.at(-1)}));
   adapter.update(.3); assert.equal(adapter.stats().fx.activeEffects,0);
   return transforms;
  };
  const zero=play(0);assert.equal(zero.length,preset.layers.length);
  for(let d=0;d<8;d++){
   const angle=d*Math.PI/4, current=play(angle);
   current.forEach((t,i)=>{
    const o=preset.layers[i].outerScale, inner=Math.atan2(Math.sin(angle)/o.y,Math.cos(angle)/o.x);
    const c=Math.cos(inner),s=Math.sin(inner),base=zero[i],b=matrix(base),m=matrix(t);
    near(m[0],c*b[0]-s*o.x/o.y*b[1]);near(m[1],s*o.y/o.x*b[0]+c*b[1]);
    near(m[2],c*b[2]-s*o.x/o.y*b[3]);near(m[3],s*o.y/o.x*b[2]+c*b[3]);
    near(t.x-30,c*(base.x-30)-s*o.x/o.y*(base.y-40));
    near(t.y-40,s*o.y/o.x*(base.x-30)+c*(base.y-40));
    for(const key of ['alpha','tint','perspective','cameraDepth','motionAngle','frame','anchorX','anchorY','sortY'])assert.equal(t[key],base[key],key);
   });
  }
  assert.equal(JSON.stringify(preset),unchanged,'正式素材不修改');
 }
});

test('FACING-TILT 逐目標立即及延後播放同樣保留outerScale，受擊仍用原方向',()=>{
 for(const delay of [0,200]){
  const p=unitPreset('aim-flat');p.layers[0].outerScale={x:1,y:.6};
  const hit=JSON.parse(JSON.stringify(p));hit.id='hit-flat';hit.layers[0].assetId='test/hit-flat.png';
  const {adapter,log}=makeAdapter([p,hit],{ctx:{playerPos:()=>({x:0,y:0}),footOf:id=>id==='pv-float'?{x:0,y:0}:{x:100,y:100},posOf:()=>({x:100,y:100})}});
  adapter.tryPlay({fxKind:'slash',targets:['a'],travelMs:[delay],vfx:{attack:p.id,hit:hit.id}});
  adapter.update(delay/1000+.01);
  const attack=log.nodes.find(n=>n.spec.assetUrl.includes('aim-flat')).transforms.at(-1);
  assert.ok(Math.abs(attack.rotation-Math.PI/4)<1e-8,JSON.stringify({delay,attack}));
  assert.ok(Math.abs(attack.scaleX-Math.sqrt(2/(1+1/.36)))<1e-8);
  const impact=log.nodes.find(n=>n.spec.assetUrl.includes('hit-flat'));
  assert.ok(impact);assert.equal(impact.transforms.at(-1).rotation,0);
 }
});

test('DUALDANCE 延遲後播放第二刀並使用交替角差',()=>{
 const {adapter,log}=makeAdapter([unitPreset('slash-dual')]);
 const spec={fxKind:'slash',variant:'dual-slash',targets:['mv-float-2'],vfx:{attack:'slash-dual'},angle:0};
 assert.equal(adapter.tryPlay(spec),true);adapter.update(.01);
 const first=log.nodes[0].transforms.at(-1).rotation;
 adapter.tryPlay({...spec,delayMs:200,angle:1.5});adapter.update(.19);
 assert.equal(adapter.stats().played,1);adapter.update(.02);
 assert.equal(adapter.stats().played,2);
 assert.ok(Math.abs(log.nodes.at(-1).transforms.at(-1).rotation-first-1.5)<1e-6);
});

function makeAdapter(presets, over) {
  const log = { nodes: [], updates: [] };
  const adapter = VFXRuntime.create(Object.assign({
    core: VFXCore,
    resolver: RESOLVER,
    fxBackend: recordingBackend(log, 'fx'),
    zoneBackend: recordingBackend(log, 'zone'),
    ctx: {
      posOf: (id) => Object.assign({}, ENT[id] || { x: -999, y: -999 }),
      playerPos: () => ({ x: 0, y: 0 }),
      projectileTargetPoint: (id) => Object.assign({}, ENT[id] || { x: -999, y: -999 })
    }
  }, over || {}));
  adapter.registerPresets(presets);
  return { adapter, log };
}

test('DEVOUR 隨機地面火球沿權威弧高飛行，不需要敵人目標；漩渦八秒回收',()=>{
  const ball=unitPreset('configured-devour-ball',2);
  const field=unitPreset('configured-devour-field',8,true);
  field.sizing={shape:'circle',radiusM:15,authored:{radius:150}};
  const {adapter,log}=makeAdapter([ball,field]);
  adapter.tryPlay({fxKind:'projectile',variant:'dragon-devour-ball',targets:[],arcM:12,travelMs:[900],
    area:{x:180,y:0,sourceX:0,sourceY:0,fixedLanding:true},vfx:{projectile:ball.id}});
  adapter.update(.45);
  const t=log.nodes[0].transforms.at(-1);assert.equal(t.x,90);assert.equal(t.y,-120);
  adapter.update(.46);assert.equal(adapter.stats().projectiles,0);
  adapter.clear();adapter.tryPlay({fxKind:'aura',variant:'dragon-devour',dur:8,area:{id:'devour',x:0,y:0,r:150},vfx:{field:field.id}});
  adapter.update(.01);assert.equal(log.nodes.at(-1).transforms.at(-1).scaleX,1);
  adapter.update(7.8);assert.ok(adapter.stats().zone.activeEffects>0);
  assert.equal(log.nodes.at(-1).tag,'zone','貼地漩渦在角色下方');
  adapter.update(.3);assert.equal(adapter.stats().zone.activeEffects,0);
});

test('BLOOD-FLIGHT 毒彈使用事件來源與飛行時間，不從玩家發射或瞬間消失',()=>{
 const p=unitPreset('configured-poison-flight',.2);
 const {adapter,log}=makeAdapter([p]);
 adapter.tryPlay({fxKind:'projectile',variant:'blood-flight',targets:['mv-float-2'],hit:false,
   vfx:{projectile:p.id},travelMs:[1000],area:{bloodFlight:true,sourceX:100,sourceY:50,x:300,y:50}});
 adapter.update(.5);
 assert.equal(adapter.stats().projectiles,1);
 const t=log.nodes[0].transforms.at(-1);assert.equal(t.x,200);assert.equal(t.y,50);
 adapter.update(.51);assert.equal(adapter.stats().projectiles,0);
});

test('ROCK-DOMAINS 兩種狀態從正式 Status 表載入各自的持續特效', () => {
  const src = fs.readFileSync(path.join(REPO, 'js/status.js'), 'utf8');
  const match = /^var STATUS = /m.exec(src);
  assert.ok(match);
  const status = eval('(' + extractLiteral(src, match.index + match[0].length) + ')'); // eslint-disable-line no-eval
  const stone = status.sgPetrifyDomain.vfx.aura;
  const gravity = status.sgGravityDomain.vfx.aura;
  assert.equal(stone, 'ground-domain-earth');
  assert.equal(gravity, 'ground-domain-earth-10');
  assert.notEqual(stone, gravity);
  global.statusVfxPreset = (sid, role) => role === 'aura' ? (status[sid]?.vfx?.aura || '') : '';
  try {
    const { adapter, log } = makeAdapter([unitPreset(stone, 1, true), unitPreset(gravity, 1, true)]);
    adapter.syncStatuses([{ key: 'pv-float', sids: ['sgPetrifyDomain'], radii: { sgPetrifyDomain: 120 } }]);
    adapter.update(.01);
    adapter.syncStatuses([{ key: 'pv-float', sids: ['sgGravityDomain'], radii: { sgGravityDomain: 120 } }]);
    adapter.update(.01);
    assert.ok(log.nodes.some((n) => n.spec.assetUrl.includes(gravity + '.png')), '重力場要播放新預設');
    assert.ok(log.nodes.some((n) => n.spec.assetUrl.includes(stone + '.png')), '超重岩保留自己的預設');
    adapter.clear();
  } finally { delete global.statusVfxPreset; }
});

test('BLOOD-DOMAIN 領域狀態的光環依半徑縮放、每幀跟著玩家，半徑改變時平滑補間', () => {
  /* 2026-09-18 領域類光環：領域是玩家身上的狀態，快照帶 radii（狀態實例的 vfxR）。 */
  global.statusVfxPreset = (sid, role) => (role === 'aura' && sid === 'sgSlayerDomain' ? 'configured-blood-domain' : '');
  const p = unitPreset('configured-blood-domain', 1, true);
  p.sizing = { shape: 'circle', radiusM: 6, authored: { radius: 60 } };
  let pos = { x: 30, y: 40 };
  const { adapter, log } = makeAdapter([p], { ctx: { posOf: () => Object.assign({}, pos), playerPos: () => pos } });
  adapter.syncStatuses([{ key: 'pv-float', sids: ['sgSlayerDomain'], radii: { sgSlayerDomain: 120 } }]);
  adapter.update(.01);
  let t = log.nodes[0].transforms.at(-1);
  assert.equal(log.nodes[0].tag, 'zone');
  assert.ok(Math.abs(t.scaleX - 2) < 1e-9, '半徑 120 ÷ 製作半徑 60');
  pos = { x: 180, y: 90 }; adapter.update(.016);
  t = log.nodes[0].transforms.at(-1);
  assert.equal(t.x, pos.x); assert.equal(t.y, pos.y);
  adapter.syncStatuses([{ key: 'pv-float', sids: ['sgSlayerDomain'], radii: { sgSlayerDomain: 180 } }]);
  adapter.update(.016);
  t = log.nodes[0].transforms.at(-1);
  assert.ok(t.scaleX > 2 && t.scaleX < 3, '半徑變大時不跳格，逐幀補間（' + t.scaleX + '）');
  for (let i = 0; i < 60; i++) {
    // 正式遊戲每 0.2 秒一張面板快照替光環續命（AURA_KEEP_SEC 內沒續就收掉）
    if (i % 10 === 0) adapter.syncStatuses([{ key: 'pv-float', sids: ['sgSlayerDomain'], radii: { sgSlayerDomain: 180 } }]);
    adapter.update(.016);
  }
  t = log.nodes[0].transforms.at(-1);
  assert.ok(Math.abs(t.scaleX - 3) < 0.01, '最後收斂到新半徑（' + t.scaleX + '）');
  assert.equal(adapter.stats().played, 1, '同一個狀態不重建');
  adapter.clear();
  delete global.statusVfxPreset;
});

test('BLOOD-DOMAIN-RECT 長方形素材的領域光環撐滿判定圓的外框（寬高都等於直徑），比照地板事件', () => {
  /* 判定是世界座標的正圓（bfEntityDistance）。ground-mire 這類 200×100 的長方形素材
     只給半徑會等比放大、只畫出一半高度；要跟地板事件的 area 一樣帶外框 w／h。 */
  global.statusVfxPreset = (sid, role) => (role === 'aura' && sid === 'sgSlayerDomain' ? 'configured-rect-domain' : '');
  const p = unitPreset('configured-rect-domain', 1, true);
  p.sizing = { shape: 'rectangle', authored: { width: 200, height: 100 } };
  const { adapter, log } = makeAdapter([p], { ctx: { posOf: () => ({ x: 0, y: 0 }), playerPos: () => ({ x: 0, y: 0 }) } });
  adapter.syncStatuses([{ key: 'pv-float', sids: ['sgSlayerDomain'], radii: { sgSlayerDomain: 240 } }]);
  adapter.update(.01);
  const t = log.nodes[0].transforms.at(-1);
  assert.ok(Math.abs(t.scaleX - 2.4) < 1e-9, '寬 480 ÷ 製作寬 200（' + t.scaleX + '）');
  assert.ok(Math.abs(t.scaleY - 4.8) < 1e-9, '高 480 ÷ 製作高 100（' + t.scaleY + '）');
  adapter.clear();
  delete global.statusVfxPreset;
});

test('POISON-SPREAD 傳染毒咒保持原尺寸並面敵，子彈仍沿兩敵連線飛行', () => {
  for (const target of [{x:300,y:50},{x:100,y:350},{x:-100,y:-150}]) {
    const attack = unitPreset('configured-poison-curse');
    attack.layers[0].rotation = .3;
    const projectile = unitPreset('configured-poison-flight');
    const {adapter,log} = makeAdapter([attack,projectile], {
      profile:{scale:.35},
      ctx:{posOf:id=>id==='to'?target:{x:100,y:50},playerPos:()=>({x:0,y:0})}
    });
    adapter.tryPlay({fxKind:'chain',variant:'poison-spread',targets:['from','to'],
      travelMs:[1000],vfx:{attack:attack.id,projectile:projectile.id}});
    adapter.update(.1);
    const curses = log.nodes.filter(n=>n.spec.assetUrl.includes(attack.id+'.png'));
    assert.equal(curses.length,2);
    for(const [i,node] of curses.entries()) {
      const t=node.transforms.at(-1), pos=i?target:{x:100,y:50};
      assert.equal(t.x,pos.x);assert.equal(t.y,pos.y);
      assert.equal(t.scaleX,1);assert.equal(t.scaleY,1);assert.equal(t.rotation,Math.atan2(pos.y,pos.x)+.3);
    }
    assert.equal(adapter.stats().projectiles,1);
    const flight=log.nodes.find(n=>n.spec.assetUrl.includes(projectile.id+'.png'));
    const t=flight.transforms.at(-1);
    assert.ok(Math.hypot(t.x-100,t.y-50)>0);
    assert.ok(Math.hypot(t.x-target.x,t.y-target.y)>0);
    adapter.clear();
  }
});

test('METEOR 新版落地爆破只由命中事件播放一次',()=>{
 const {adapter}=makeAdapter([unitPreset('proj-meteor-inferno',2),unitPreset('burst-meteor-inferno')]);
 const vfx={projectile:'proj-meteor-inferno',hit:'burst-meteor-inferno'};
 adapter.tryPlay({fxKind:'rain',variant:'meteor',targets:['mv-float-2'],travelMs:[500],vfx});
 adapter.update(.6);assert.equal(adapter.stats().played,1);
 adapter.tryPlay({fxKind:'impact',targets:['mv-float-2','mv-float-3'],area:{x:100,y:100,r:150},vfx});
 assert.equal(adapter.stats().played,2);
});

/* 取某一層 tag 的最後一筆 transform */
function lastOf(log, tag) {
  for (let i = log.updates.length - 1; i >= 0; i--) if (log.updates[i].tag === tag) return log.updates[i];
  return null;
}

test('水龍捲在事件之間按權威速度及曲率連續逆時針移動並回收', () => {
  const {adapter,log}=makeAdapter([unitPreset('water-moving')]);
  adapter.tryPlay({fxKind:'aura',variant:'water-tornado',dur:.35,
    area:{id:'water-spiral',x:100,y:100,r:50,speed:30,moveA:0,turnRate:-.4},
    vfx:{field:'water-moving'}});
  adapter.update(.1);
  const t=log.nodes[0].transforms.at(-1);
  assert.ok(Math.abs(t.x-(100+30/-.4*Math.sin(-.04)))<.001);
  assert.ok(t.y<100);
  adapter.update(5);
  assert.equal(adapter.stats().grounds,0);
});

/* ============================================================
   ROLE — 主要角色的選擇（§1.1）
   ============================================================ */

test('BASIC-HIT 普攻及追加普攻忽略舊攻擊欄，只播放一次受擊', () => {
 const {adapter}=makeAdapter([unitPreset('hit-only'),unitPreset('old-slash')]);
 for(const variant of ['melee','melee-extra']) {
  const before=adapter.stats().played;
  assert.equal(adapter.tryPlay({cat:'basic',fxKind:'slash',variant,targets:['mv-float-2'],vfx:{attack:'old-slash',hit:'hit-only'}}),true);
  assert.equal(adapter.stats().played,before+1);
 }
 assert.equal(VFXRuntime.primaryRoleOf({cat:'basic',fxKind:'projectile'},{hit:'hit-only',projectile:'old-slash'}),'hit');
});

test('ROLE-1 各 fxKind 的主要角色與設計文件一致', function () {
  const R = VFXRuntime.primaryRoleOf;
  const all = { cast: 'c', attack: 'a', projectile: 'p', hit: 'h', ground: 'g' };
  assert.equal(R({ fxKind: 'projectile' }, all), 'projectile');
  assert.equal(R({ fxKind: 'slash' }, all), 'attack');
  assert.equal(R({ fxKind: 'strike' }, all), 'attack');
  assert.equal(R({ fxKind: 'burst' }, all), 'attack');
  assert.equal(R({ fxKind: 'beam' }, all), 'attack');
  assert.equal(R({ fxKind: 'curse' }, all), 'attack');
  assert.equal(R({ fxKind: 'aura' }, all), 'ground');
  assert.equal(R({ fxKind: 'selfBuff' }, all), 'cast');
  assert.equal(R({ fxKind: 'impact' }, all), 'hit');
});

test('ROLE-2 rain 與 chain 有飛行物就走飛行物，沒有才退回攻擊本體', function () {
  const R = VFXRuntime.primaryRoleOf;
  assert.equal(R({ fxKind: 'rain' }, { projectile: 'p', attack: 'a' }), 'projectile');
  assert.equal(R({ fxKind: 'rain' }, { attack: 'a' }), 'attack');
  assert.equal(R({ fxKind: 'chain' }, { projectile: 'p' }), 'projectile');
  assert.equal(R({ fxKind: 'chain' }, { attack: 'a' }), 'attack');
});

test('ROLE-3 變體特例：柱狀當場域、wind-burst 當攻擊、starfall-impact 只做受擊', function () {
  const R = VFXRuntime.primaryRoleOf;
  const all = { cast: 'c', attack: 'a', projectile: 'p', hit: 'h', ground: 'g' };
  assert.equal(R({ fxKind: 'impact', variant: 'pillar' }, all), 'ground');
  assert.equal(R({ fxKind: 'impact', variant: 'wind-burst' }, all), 'attack');
  assert.equal(R({ fxKind: 'burst', variant: 'wind-burst' }, all), 'attack');
  assert.equal(R({ fxKind: 'impact', variant: 'smite' }, all), 'attack');
  assert.equal(R({ fxKind: 'rain', variant: 'starfall-impact' }, all), 'hit');
});

test('ROLE-4 敵方攻擊：遠程走飛行物、近戰走攻擊本體', function () {
  const R = VFXRuntime.primaryRoleOf;
  const all = { attack: 'a', projectile: 'p', hit: 'h' };
  assert.equal(R({ fxKind: 'enemy-attack', variant: 'enemy-projectile' }, all), 'projectile');
  assert.equal(R({ fxKind: 'enemy-attack' }, all), 'attack');
});

/* ============================================================
   FALLBACK — 缺主要角色一律退回舊畫法
   ============================================================ */

test('FALLBACK-1 只有舊事件缺 vfx 才退回，配置缺欄／無法載入不得替換', function () {
  const { adapter } = makeAdapter([unitPreset('hit-x')]);
  assert.equal(adapter.tryPlay({ fxKind: 'impact', targets: ['mv-float-1'] }), false, '沒有 vfx 欄位');
  assert.equal(adapter.tryPlay({ fxKind: 'impact', targets: ['mv-float-1'], vfx: { ground: 'hit-x' } }), true,
    'impact 的主要角色是 hit，只填 ground 不算');
  assert.equal(adapter.tryPlay({ fxKind: 'impact', targets: ['mv-float-1'], vfx: { hit: 'not-loaded' } }), true,
    'preset 沒載入也不得換舊畫法');
  assert.equal(adapter.tryPlay({ fxKind: 'impact', targets: ['mv-float-1'], vfx: { hit: 'hit-x' } }), true);
});

test('FALLBACK-2 受擊沒有目標時不產生畫面也不退回', function () {
  const { adapter } = makeAdapter([unitPreset('hit-x')]);
  assert.equal(adapter.tryPlay({ fxKind: 'impact', targets: [], vfx: { hit: 'hit-x' } }), true);
  assert.equal(adapter.stats().played, 0);
});

/* 這一組共用：把 budget 縮到極小，才驗得到「超預算時怎麼辦」。
   正式設定已經不節流了（見 BUDGET-1），所以不能靠預設值打爆它。 */
function tinyBudgetAdapter() {
  return makeAdapter([unitPreset('proj-x', 5)], { fxBudget: { maxActiveEffects: 3 } });
}
const SHOT = {
  fxKind: 'projectile', targets: [], angle: 0, lineLength: 300, travelMs: [4000],
  vfx: { projectile: 'proj-x' }
};

test('FALLBACK-3 超出 budget 時整則丟掉，不落回舊畫法', function () {
  /* 2026-09-06 實機回報：一次風刃齊射裡有幾道是 Preset、有幾道是舊的綠鐮刀。
     成因不是缺 preset，是 Core 的 maxActiveEffects 被打爆——play() 回 null，
     tryPlay 就回 false，於是那幾道改由 battle-renderer 的 drawWindCrescent 畫。
     兩種畫風並存比少一道明顯得多，所以超預算時要「吃掉」這一則。 */
  const { adapter } = tinyBudgetAdapter();
  let played = 0;
  for (let i = 0; i < 20; i++) if (adapter.tryPlay(Object.assign({}, SHOT))) played++;
  const s = adapter.stats();
  assert.ok(s.fx.droppedEffects > 0, '這一輪要真的打爆預算，否則這條沒驗到東西');
  assert.equal(played, 20, '每一則都要被接手——回 false 就會有舊畫法混進來');
  assert.equal(s.skipped, 0, '超預算不算「沒有 preset」，不能記成 skipped');
  assert.equal(s.dropped, s.fx.droppedEffects, '丟掉幾則要對得上 Core 丟掉幾個特效');
});

test('FALLBACK-4 超預算或缺 preset 都不替換成舊畫法', function () {
  // 缺 preset 記為 skipped，可診斷但不能自行換特效。
  const { adapter } = tinyBudgetAdapter();
  for (let i = 0; i < 20; i++) adapter.tryPlay(Object.assign({}, SHOT));
  assert.ok(adapter.stats().fx.droppedEffects > 0, '預算已經滿了');
  assert.equal(adapter.tryPlay({
    fxKind: 'projectile', targets: [], angle: 0, lineLength: 300, travelMs: [400],
    vfx: { projectile: 'not-loaded' }
  }), true, '沒有這份 preset 也不可退回舊畫法');
  assert.equal(adapter.stats().skipped, 1);
});

test('BUDGET-1 正式設定不節流：畫面上同時幾百個特效也不丟', function () {
  /* 使用者決策 2026-09-06：效能節流先整個拿掉，等實機體感再決定數字。
     這一條釘住「預設不綁」——之後要重新開啟節流時它會紅，那正是提醒：
     改了數字就要一起想清楚「被丟掉的那幾則會不會被看出來」。 */
  const { adapter } = makeAdapter([unitPreset('proj-x', 5)]);
  for (let i = 0; i < 500; i++) adapter.tryPlay(Object.assign({}, SHOT));
  const s = adapter.stats();
  assert.equal(s.fx.droppedEffects, 0, '500 個同時存在也不該被丟掉');
  assert.equal(s.dropped, 0);
  assert.equal(s.played, 500);
  /* 上限仍然是個有限值（Core 的硬上限），只是高到不會綁住任何合理用途。 */
  assert.ok(isFinite(s.fx.budget.maxActiveEffects));
  assert.ok(s.fx.budget.maxActiveEffects >= 65536, '同時特效數不該再是節流點');
  assert.ok(s.zone.budget.maxActiveEffects >= 65536, '場域那一面也一樣');
});

/* ============================================================
   PLACE — 擺在哪、多大（§1.1 的 Runtime 怎麼放 / §1.2 名目尺寸）
   ============================================================ */

test('PLACE-1 受擊爆點落在目標身上，範圍型放大 1.6 倍', function () {
  const { adapter, log } = makeAdapter([unitPreset('hit-x'), unitPreset('burst-x')]);
  adapter.tryPlay({ fxKind: 'impact', targets: ['mv-float-2'], vfx: { hit: 'hit-x' } });
  adapter.update(1 / 60);
  const t = lastOf(log, 'fx');
  assert.equal(t.x, 300); assert.equal(t.y, 50);
  assert.equal(t.scaleX, 1, '單體命中不放大');

  /* 範圍爆發：主要角色是 attack，同一則事件的 hit 是「每個目標身上的爆點」，
     那一份要放大——一顆隕石的落點不該和一刀砍中同樣大小。 */
  const before = log.nodes.length;
  adapter.tryPlay({
    fxKind: 'burst', targets: ['mv-float-2'], area: { x: 0, y: 0, r: 100 },
    vfx: { attack: 'burst-x', hit: 'hit-x' }
  });
  adapter.update(1 / 60);
  const fresh = log.nodes.slice(before).filter(n => n.transforms.length);
  assert.equal(fresh.length, 2, '攻擊本體與受擊爆點各一份');
  assert.equal(fresh[1].transforms[0].scaleX, 1.6, '範圍型命中放大 1.6 倍');
});

test('PLACE-2 範圍爆發放在範圍中心，圓形 scale = r/100、矩形 scaleX = w/200', function () {
  const { adapter, log } = makeAdapter([unitPreset('burst-x')]);
  adapter.tryPlay({
    fxKind: 'burst', targets: ['mv-float-1'], area: { x: 40, y: 60, r: 250 }, vfx: { attack: 'burst-x' }
  });
  adapter.update(1 / 60);
  let t = lastOf(log, 'fx');
  assert.equal(t.x, 40); assert.equal(t.y, 60);
  assert.equal(t.scaleX, 2.5, 'r 250 → scale 2.5');

  adapter.tryPlay({
    fxKind: 'aura', area: { id: 'g1', x: 0, y: 0, w: 400, h: 50, a: 0.5 }, dur: 0.5,
    vfx: { ground: 'burst-x' }
  });
  adapter.update(1 / 60);
  t = lastOf(log, 'zone');
  assert.equal(t.scaleX, 2, 'w 400 → scaleX 2');
  assert.equal(t.scaleY, 0.5, 'h 50 → scaleY 0.5');
  assert.equal(+t.rotation.toFixed(3), 0.5, 'area.a 就是旋轉角');
});

test('PLACE-3 光束沿 +X 拉到目標：scaleX = 距離/200，rotation 對準', function () {
  const { adapter, log } = makeAdapter([unitPreset('beam-x')]);
  /* 玩家在 (0,0)、目標在 (300,50) → 距離 √(300²+50²) ≈ 304.14 */
  adapter.tryPlay({ fxKind: 'beam', targets: ['mv-float-2'], vfx: { attack: 'beam-x' } });
  adapter.update(1 / 60);
  const t = lastOf(log, 'fx');
  const dist = Math.sqrt(300 * 300 + 50 * 50);
  assert.equal(+t.scaleX.toFixed(4), +(dist / 200).toFixed(4));
  assert.equal(+t.rotation.toFixed(4), +Math.atan2(50, 300).toFixed(4));
  assert.equal(t.x, 0, '光束的根部在起點');
});

test('PLACE-4 施放特效跟著玩家走', function () {
  let px = 0;
  const { adapter, log } = makeAdapter([unitPreset('cast-x', 2)], {
    ctx: {
      posOf: (id) => (id === 'pv-float' ? { x: px, y: 0 } : { x: 0, y: 0 }),
      playerPos: () => ({ x: px, y: 0 }),
      projectileTargetPoint: () => ({ x: 0, y: 0 })
    }
  });
  adapter.tryPlay({ fxKind: 'selfBuff', dur: 1, vfx: { cast: 'cast-x' } });
  adapter.update(1 / 60);
  assert.equal(lastOf(log, 'fx').x, 0);
  px = 77;
  adapter.update(1 / 60);
  assert.equal(lastOf(log, 'fx').x, 77, '玩家移動後施放光環要跟上');
});

/* ============================================================
   MOVE — 飛行物逐幀前進
   ============================================================ */

test('MOVE-1 飛行物從玩家飛到目標，抵達後收掉', function () {
  const { adapter, log } = makeAdapter([unitPreset('proj-x', 2)]);
  adapter.tryPlay({
    fxKind: 'projectile', targets: ['mv-float-2'], travelMs: [500], vfx: { projectile: 'proj-x' }
  });
  assert.equal(adapter.stats().projectiles, 1);
  adapter.update(0.25);
  const mid = lastOf(log, 'fx');
  assert.equal(mid.x, 150, '半程在起點與目標的中間');
  assert.equal(mid.y, 25);
  adapter.update(0.25);
  assert.equal(adapter.stats().projectiles, 0, '抵達後不再持有');
});

test('MOVE-2 連鎖段從前一個目標出發，不是從玩家', function () {
  const { adapter, log } = makeAdapter([unitPreset('proj-x', 2)]);
  adapter.tryPlay({
    fxKind: 'chain', targets: ['mv-float-1', 'mv-float-2'], travelMs: [0, 400],
    vfx: { projectile: 'proj-x' }
  });
  adapter.update(1 / 60);
  const t = lastOf(log, 'fx');
  assert.ok(t.x >= 100 && t.x < 300, '起點是 mv-float-1（x=100），不是玩家（x=0），收到：' + t.x);
});

/* AI_RULES 8.3.1：轉彎不得折角。連鎖的第二段起要接上一段的航向，
   整條鏈因此是一條連續彎過去的線，而不是每個彈射點在一幀之內折一次角。 */
test('MOVE-2c 連鎖的下一段以上一段的航向為起始切線（不折角）', function () {
  const { adapter, log } = makeAdapter([unitPreset('proj-x', 4)]);
  const chain = (a, b) => ({
    fxKind: 'chain', targets: [a, b], travelMs: [0, 400], vfx: { projectile: 'proj-x' }
  });
  /* 第一段：玩家(0,0) → mv-float-1(100,50)，航向約 +27 度。 */
  adapter.tryPlay({ fxKind: 'projectile', targets: ['mv-float-1'], travelMs: [200],
    vfx: { projectile: 'proj-x' } });
  for (let i = 0; i < 14; i++) adapter.update(1 / 60);   // 飛完並記下抵達航向
  assert.equal(adapter.stats().projectiles, 0, '第一段要先抵達');

  /* 第二段：mv-float-1(100,50) → mv-float-2(300,50)，弦是正右方。
     若照直線畫，方向會在銜接處從 +27 度跳到 0 度；接上航向之後，
     出發的頭幾幀必須仍朝著上一段的方向（也就是 y 要先繼續往下走）。 */
  adapter.tryPlay(chain('mv-float-1', 'mv-float-2'));
  adapter.update(1 / 60);
  const first = lastOf(log, 'fx');
  assert.ok(first.y > 50 + 0.05,
    '轉彎要從上一段的航向切出去（y 應先繼續往下），收到 y=' + first.y);

  /* 終點仍是模擬層的目標點、抵達時刻仍是事件的 travelMs：路徑彎了，時序不變。 */
  for (let i = 0; i < 21; i++) adapter.update(1 / 60);
  assert.equal(adapter.stats().projectiles, 1, 'travelMs 之前還在飛');
  for (let i = 0; i < 3; i++) adapter.update(1 / 60);
  assert.equal(adapter.stats().projectiles, 0, '仍在 travelMs 那一刻抵達');
  const last = lastOf(log, 'fx');
  assert.ok(Math.abs(last.x - 300) < 1 && Math.abs(last.y - 50) < 1,
    '終點仍是目標座標，收到 ' + last.x + ',' + last.y);
});

/* 沿路不得有折角，也不得有「停一下再彈出去」的近乎靜止點。 */
test('MOVE-2d 連鎖的轉彎路徑處處連續（沒有折角、沒有停頓）', function () {
  const { adapter, log } = makeAdapter([unitPreset('proj-x', 4)]);
  adapter.tryPlay({ fxKind: 'projectile', targets: ['mv-float-1'], travelMs: [200],
    vfx: { projectile: 'proj-x' } });
  for (let i = 0; i < 14; i++) adapter.update(1 / 60);
  adapter.tryPlay({ fxKind: 'chain', targets: ['mv-float-1', 'mv-float-2'],
    travelMs: [0, 400], vfx: { projectile: 'proj-x' } });

  const pts = [];
  for (let i = 0; i < 24; i++) {
    adapter.update(1 / 60);
    const t = lastOf(log, 'fx');
    pts.push({ x: t.x, y: t.y });
  }
  let maxTurn = 0, minStep = Infinity;
  for (let i = 1; i < pts.length - 1; i++) {
    const a1 = Math.atan2(pts[i].y - pts[i - 1].y, pts[i].x - pts[i - 1].x);
    const a2 = Math.atan2(pts[i + 1].y - pts[i].y, pts[i + 1].x - pts[i].x);
    maxTurn = Math.max(maxTurn, Math.abs(Math.atan2(Math.sin(a2 - a1), Math.cos(a2 - a1))));
    minStep = Math.min(minStep, Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y));
  }
  assert.ok(maxTurn < 0.25, '沿路不得有折角，實測最大單幀轉角 ' + maxTurn.toFixed(3));
  assert.ok(minStep > 0.5, '路徑上不得出現近乎停止的點，實測最小步長 ' + minStep.toFixed(3));
});

test('MOVE-2b 敵方出手的投射物從攻擊者身上出發，不是從玩家', function () {
  const { adapter, log } = makeAdapter([unitPreset('proj-x', 2)]);
  adapter.tryPlay({
    fxKind: 'enemy-attack', variant: 'enemy-projectile', sourceId: 'mv-float-2',
    targets: ['pv-float'], travelMs: [400], vfx: { projectile: 'proj-x' }
  });
  adapter.update(1 / 60);
  const t = lastOf(log, 'fx');
  assert.ok(t.x > 200, '起點應該在攻擊者（x=300）附近而不是玩家（x=0），收到：' + t.x);
});

test('ENEMY-SIZE 暗影飛彈保持編輯器尺寸與權威飛行時序，不套場景倍率', () => {
  const p = JSON.parse(fs.readFileSync(path.join(REPO, 'vfx/presets/proj-dark-orb.json'), 'utf8'));
  for (const scale of [1, .35]) {
    const { adapter, log } = makeAdapter([p], { profile: { scale } });
    adapter.tryPlay({ fxKind: 'enemy-attack', variant: 'enemy-projectile', sourceId: 'mv-float-2',
      targets: ['pv-float'], travelMs: [260], vfx: { projectile: p.id } });
    adapter.update(.13);
    const core = log.nodes.find(n => n.spec.assetUrl.includes('circle_05.png'));
    const t = core.transforms.at(-1);
    assert.equal(t.scaleX, p.layers.find(l => l.id === 'core').scale.x);
    assert.equal(t.scaleY, p.layers.find(l => l.id === 'core').scale.y);
    assert.ok(Math.abs(t.x - 150) < .001);
    assert.equal(adapter.stats().projectiles, 1);
    adapter.update(.14);
    assert.equal(adapter.stats().projectiles, 0);
  }
});

test('ENEMY-SIZE 權威彈體幾何仍決定尺寸，玩家飛彈不受敵方修正影響', () => {
  const p = unitPreset('geometry-projectile', 2);
  p.sizing = { shape: 'projectile-circle', authored: { radius: 9 } };
  for (const enemy of [true, false]) {
    const { adapter, log } = makeAdapter([p]);
    adapter.tryPlay({ fxKind: enemy ? 'enemy-attack' : 'projectile', variant: enemy ? 'enemy-projectile' : '',
      sourceId: 'mv-float-2', targets: ['pv-float'], travelMs: [260],
      ...(enemy ? { bodyLength: 36, lineWidth: 54 } : {}), vfx: { projectile: p.id } });
    adapter.update(.1);
    const t = lastOf(log, 'fx');
    assert.equal(t.scaleX, enemy ? 2 : 120 / 18);
    assert.equal(t.scaleY, enemy ? 3 : 120 / 18);
  }
});

test('HOLY-FLIGHT 小光彈沿鎖定落點飛行，抵達前不爆光，範圍爆炸只播放一次', () => {
  const ps = ['proj-light-orb', 'burst-holy'].map(id => JSON.parse(fs.readFileSync(path.join(REPO, 'vfx/presets', id + '.json'), 'utf8')));
  const { adapter, log } = makeAdapter(ps, { profile: { scale: .35, areaScale: 1 } });
  adapter.tryPlay({ fxKind: 'projectile', variant: 'counter-holy-flight', targets: [], hit: false,
    area: { fixedLanding: true, sourceX: 10, sourceY: 20, x: 210, y: 20 }, travelMs: [1000],
    vfx: { projectile: ps[0].id } });
  adapter.update(.5);
  assert.equal(adapter.stats().played, 1); assert.equal(adapter.stats().projectiles, 1);
  const first = ps[0].layers.find(l => l.type === 'sprite');
  const node = log.nodes.find(n => n.spec.assetUrl.includes(first.assetId));
  assert.ok(Math.abs(node.transforms.at(-1).x - 110) < .001);
  // 素材曲線可以改變各層大小；整組不可額外套米制正規化或場景倍率。
  assert.equal(adapter.stats().pending, 0);
  const body = ps[0].layers.find(l => l.id === 'body');
  const bodyNode = log.nodes.find(n => n.spec.assetUrl.includes(body.assetId));
  assert.equal(bodyNode.transforms.at(-1).scaleX, body.scale.x);
  adapter.update(.51); assert.equal(adapter.stats().projectiles, 0);
  adapter.tryPlay({ fxKind: 'burst', variant: 'counter-holy-impact', targets: [], area: { x: 210, y: 20, r: 80 }, vfx: { attack: ps[1].id } });
  assert.equal(adapter.stats().played, 2);
});

test('MOVE-3b 被閃避／無敵擋下的攻擊不畫受擊爆點', function () {
  const { adapter } = makeAdapter([unitPreset('proj-x', 2), unitPreset('hit-x')]);
  adapter.tryPlay({
    fxKind: 'enemy-attack', variant: 'enemy-projectile', sourceId: 'mv-float-2',
    targets: ['pv-float'], travelMs: [200], hit: false,
    vfx: { projectile: 'proj-x', hit: 'hit-x' }
  });
  assert.equal(adapter.stats().pending, 0, 'hit:false 時不排受擊');
});

test('MOVE-4 方向型飛行物：沒有任何目標也要接手，並沿 angle 飛滿 lineLength', function () {
  const { adapter, log } = makeAdapter([unitPreset('blade-x', 2)]);
  /* 風刃是「朝某個方位射出」——四方向齊射時路徑上可能一個敵人都沒有。
     這裡若退回 false，同一個技能就會同時出現新舊兩種畫面（2026-09-03 實機回報）。 */
  const ok = adapter.tryPlay({
    fxKind: 'projectile', variant: 'wind-blade', targets: [],
    angle: 0, lineLength: 300, lineWidth: 40, travelMs: [500],
    vfx: { projectile: 'blade-x' }
  });
  assert.equal(ok, true, '沒有目標也必須接手');
  adapter.update(0.25);
  const mid = lastOf(log, 'fx');
  /* 起點是 playerPos（替身 (0,0)），角度 0 → 半程應在 x=150 */
  assert.ok(Math.abs(mid.x - 150) < 2, '半程要在方位上飛一半，實際 x=' + Math.round(mid.x));
  assert.ok(Math.abs(mid.y) < 2, '角度 0 不該有 y 位移，實際 y=' + Math.round(mid.y));
  adapter.update(0.3);
  assert.equal(adapter.stats().projectiles, 0, '飛滿 lineLength 就結束');
});

test('MOVE-5 方向型飛行物不追目標：有敵人也照著方位飛', function () {
  const { adapter, log } = makeAdapter([unitPreset('blade-x', 2)]);
  /* 目標在 (300,50)，但模擬層的方位是 0（正右）——判定走的是那條直線，
     畫面轉去追人就會與判定分家（AI_RULES 8.3）。 */
  adapter.tryPlay({
    fxKind: 'projectile', variant: 'wind-blade', targets: ['mv-float-2'],
    angle: 0, lineLength: 300, travelMs: [500], vfx: { projectile: 'blade-x' }
  });
  /* 不要剛好推到 k=1：抵達的那一幀特效已經被收掉，後端不會再收到 transform。 */
  adapter.update(0.4);
  const end = lastOf(log, 'fx');
  assert.ok(Math.abs(end.y) < 2, '不該被目標的 y=50 拉過去，實際 y=' + Math.round(end.y));
  assert.ok(end.x > 200, '要沿方位飛出去，實際 x=' + Math.round(end.x));
});

test('MOVE-3 帶飛行物的事件，受擊爆點等它抵達才播', function () {
  const { adapter, log } = makeAdapter([unitPreset('proj-x', 2), unitPreset('hit-x')]);
  adapter.tryPlay({
    fxKind: 'projectile', targets: ['mv-float-2'], travelMs: [400],
    vfx: { projectile: 'proj-x', hit: 'hit-x' }
  });
  assert.equal(adapter.stats().pending, 1, '受擊先排隊');
  const playedBefore = adapter.stats().played;
  adapter.update(0.3);
  assert.equal(adapter.stats().played, playedBefore, '0.3s < 0.4s：還沒抵達就不該播受擊');
  adapter.update(0.15);
  assert.equal(adapter.stats().pending, 0);
  assert.equal(adapter.stats().played, playedBefore + 1, '抵達後才播受擊');
});

/* ============================================================
   GROUND — 場域依 area.id 合併與續命
   ============================================================ */

test('GROUND-1 同一個 area.id 的連續事件只維持一份，並追上最新位置', function () {
  const { adapter, log } = makeAdapter([unitPreset('ground-x', 1, true)]);
  const ev = (x) => ({ fxKind: 'aura', area: { id: 'sg-ground-7', x, y: 0, r: 100 }, dur: 0.5, vfx: { ground: 'ground-x' } });
  adapter.tryPlay(ev(10));
  adapter.update(0.1);
  const nodesAfterFirst = log.nodes.length;
  adapter.tryPlay(ev(60));
  adapter.update(0.1);
  assert.equal(adapter.stats().grounds, 1, '合併成同一份');
  assert.equal(log.nodes.length, nodesAfterFirst, '沒有重建節點');
  /* 事件不得把畫面直接搬到新座標：那就是一格一格的來源。 */
  const oneFrame = lastOf(log, 'zone').x;
  assert.ok(oneFrame > 10 && oneFrame < 60, '一幀內只能逐步逼近，不得瞬移：' + oneFrame);
  for (let i = 0; i < 60; i++) adapter.update(1 / 60);
  assert.ok(Math.abs(lastOf(log, 'zone').x - 60) < 0.5, '足夠的時間後要完全追上權威座標');
});

/* AI_RULES 8.3.1：移動場域不得把離散事件畫成一格一格的跳動。
   事件的到達節奏本身就不均匀（Worker 是批次送出的，場域另有自己的節拍），
   而雷球那種節拍（每 0.35 秒一則）比「逼近所需的時間」還長——只做逼近的話
   會追上、停住、再衝一段。這裡用時間對不齊的事件序列回放，釘住兩件事：
   畫面每一幀都在走，而且走的速度就是模擬層的速度。 */
test('GROUND-1b 事件到達節奏不均時，畫面仍以模擬層的速度連續前進', function () {
  const { adapter, log } = makeAdapter([unitPreset('ground-x', 1, true)]);
  /* 雷球的量級：速度 60px/s、節拍 0.35s、沿 +X 直線飛向 300px 外的落點。
     事件被 0.2s 的批次量化後，到達時刻與它描述的模擬時刻對不齊。 */
  const SPEED = 60, FRAME = 1 / 60, DEST = 300;
  const packets = [
    { at: 0.4, simT: 0.4 }, { at: 0.8, simT: 0.7 },
    { at: 1.2, simT: 1.1 }, { at: 1.4, simT: 1.4 }, { at: 1.8, simT: 1.75 }
  ];
  let next = 0;
  const xs = [];
  for (let frame = 1; frame <= 120; frame++) {
    while (next < packets.length && packets[next].at <= frame * FRAME) {
      adapter.tryPlay({
        fxKind: 'aura', dur: 0.35,
        area: { id: 'orb-1', x: packets[next].simT * SPEED, y: 0, r: 30,
          speed: SPEED, moveA: 0, destX: DEST, destY: 0 },
        vfx: { ground: 'ground-x' }
      });
      next++;
    }
    adapter.update(FRAME);
    const at = lastOf(log, 'zone');
    if (at) xs.push(at.x);          // 第一則事件之前場域還不存在
  }
  /* 出生的那一幀畫面值＝權威值（沒有推算歷史），不計入步長統計。 */
  const steps = xs.slice(2).map((v, i) => v - xs[i + 1]);
  assert.ok(steps.every((d) => d > 1e-6), '每一幀都要在前進，不得出現靜止畫格');
  /* 修正殘差時仍必須把速度壓在行進速度附近（GROUND_CORRECT_MAX_RATIO），
     否則就算沒有靜止畫格，畫面一樣是忽快忽慢。 */
  const perFrame = SPEED * FRAME;
  assert.ok(Math.max.apply(null, steps) <= perFrame * 1.31,
    '單幀位移不得遠超過模擬層的速度（那就是在瞬移補距離）');
  assert.ok(Math.min.apply(null, steps) >= perFrame * 0.69,
    '也不得慢到近乎停頓：兩則事件之間要靠推算自走撐住');
});

/* 抵達落點就停駐（雷球飛到定點後停留）：事件不再帶 dest，畫面也必須停。 */
test('GROUND-1c 落點抵達後畫面跟著停駐，不會自己飄過頭', function () {
  const { adapter, log } = makeAdapter([unitPreset('ground-x', 1, true)]);
  const moving = { fxKind: 'aura', dur: 0.35, vfx: { ground: 'ground-x' },
    area: { id: 'orb-2', x: 0, y: 0, r: 30, speed: 60, moveA: 0, destX: 30, destY: 0 } };
  adapter.tryPlay(moving);
  for (let i = 0; i < 60; i++) adapter.update(1 / 60);
  assert.ok(Math.abs(lastOf(log, 'zone').x - 30) < 1, '自走到落點就停，不越過');
  /* 停駐後的事件不帶運動語意。 */
  adapter.tryPlay({ fxKind: 'aura', dur: 0.35, vfx: { ground: 'ground-x' },
    area: { id: 'orb-2', x: 30, y: 0, r: 30 } });
  for (let i = 0; i < 60; i++) adapter.update(1 / 60);
  assert.ok(Math.abs(lastOf(log, 'zone').x - 30) < 0.5, '停駐後不得再前進');
});

/* 場域半徑的擴增（沼澤漫延、烈陽星環）同樣不得一拍跳一級。 */
test('GROUND-1d 半徑擴增是逐幀逼近，不是每則事件跳一級', function () {
  const { adapter, log } = makeAdapter([unitPreset('ground-x', 1, true)]);
  const ev = (r) => ({ fxKind: 'aura', dur: 0.5, vfx: { ground: 'ground-x' },
    area: { id: 'mire-1', x: 0, y: 0, r } });
  adapter.tryPlay(ev(100));
  adapter.update(0.1);
  adapter.tryPlay(ev(200));
  adapter.update(1 / 60);
  const oneFrame = lastOf(log, 'zone').scaleX;
  assert.ok(oneFrame > 1 && oneFrame < 2, '一幀之內只能逼近一部分：' + oneFrame);
  for (let i = 0; i < 60; i++) adapter.update(1 / 60);
  assert.ok(Math.abs(lastOf(log, 'zone').scaleX - 2) < 0.01, '足夠的時間後要完全追上');
});

test('GROUND-2 事件停了之後場域會自己收掉（容忍一次遺失）', function () {
  const { adapter } = makeAdapter([unitPreset('ground-x', 1, true)]);
  adapter.tryPlay({ fxKind: 'aura', area: { id: 'g', x: 0, y: 0, r: 100 }, dur: 0.5, vfx: { ground: 'ground-x' } });
  adapter.update(0.5);
  assert.equal(adapter.stats().grounds, 1, '一拍之後還在（不能因為一次沒續命就消失）');
  adapter.update(1.0);
  assert.equal(adapter.stats().grounds, 0, '久沒續命就收掉');
});

/* ============================================================
   ORBIT — 環繞場域（軌道環 ＋ 沿環公轉的環繞體）
   ============================================================ */

/* 環繞事件：模擬層 sgOrbitEmitVfx 的形狀 */
/* 環繞圓心＝玩家腳底往上 12px。替身的 ctx 沒有給 footOf，Adapter 會退回 posOf，
   而 posOf('pv-float') 是 (0,0)——順帶驗到「沒有 footOf 就退回 posOf」這條相容規則。 */
const ORBIT_CENTRE = { x: 0, y: -12 };
test('ORBIT 伴生沿母體後方公轉，新增／消耗保留母體身份與相位', () => {
  const { adapter, log } = makeAdapter([unitPreset('orb-x', 1, true), unitPreset('child-x', 1, true)]);
  const mother = { id: 1, phase: 0, radiusBase: 100, companion: false, parentId: null };
  const child = { id: 2, phase: -.5, radiusBase: 100, companion: true, parentId: 1 };
  const area = { id: 'pair-1', r: 100, orbR: 20, spinRate: Math.PI, orbitAge: 0,
    members: [mother], companionGap: 10, companionPreset: 'child-x' };
  const event = a => orbitEvent({ area: a, vfx: { projectile: 'orb-x' } });
  assert.equal(adapter.tryPlay(event(area)), true);
  adapter.update(.5);
  const node = log.nodes.find(n => n.spec.assetUrl === '/orb-x.png');
  const before = node.transforms.at(-1);
  assert.equal(adapter.tryPlay(event({ ...area, orbitAge: .5, members: [mother, child] })), true);
  adapter.update(0);
  assert.equal(node.transforms.at(-1).x, before.x, '補送伴生不重排母體角度');
  const childNode = log.nodes.find(n => n.spec.assetUrl === '/child-x.png');
  const ct = childNode.transforms.at(-1);
  assert.ok(Math.abs(ct.x - Math.cos(Math.PI * .5 - .5) * 100) < 1e-8);
  assert.ok(Math.abs(ct.y - (Math.sin(Math.PI * .5 - .5) * 100 * .62 - 12)) < 1e-8);
  assert.equal(adapter.stats().played, 2);
  adapter.tryPlay(event({ ...area, orbitAge: .5, members: [mother] }));
  adapter.update(.1);
  assert.equal(adapter.stats().fx.activeEffects, 1);
  assert.equal(adapter.stats().played, 2, '消耗不重播母體');
  adapter.tryPlay(event({ ...area, members: [] }));
  assert.equal(adapter.stats().orbits, 0);
  assert.equal(adapter.stats().fx.activeEffects, 0);
});

test('ORBIT 逐團事件支援超過舊均分上限、晚加入及反向母子', () => {
  const { adapter, log } = makeAdapter([unitPreset('orb-x', 1, true), unitPreset('child-x', 1, true)]);
  const members = Array.from({ length: 16 }, (_, i) => ({ id: i + 1, phase: i * .3,
    radiusBase: 60, companion: i % 2 === 1, parentId: i % 2 ? i : null }));
  const area = { id: 'crowd', r: 100, orbR: 20, spinRate: -2, orbitAge: 3,
    grow: 20, spiral: 1, growMax: 200, companionGap: 10, companionPreset: 'child-x', members };
  adapter.tryPlay(orbitEvent({ area, vfx: { projectile: 'orb-x' } }));
  adapter.update(0);
  assert.equal(adapter.stats().fx.activeEffects, 16);
  const actual = log.nodes.filter(n => n.spec.assetUrl === '/child-x.png')[0].transforms.at(-1);
  const pose = VFXRuntime.sampleOrbitMember(area, 3, 1);
  assert.equal(pose.radius, 120);
  assert.ok(Math.abs(pose.angle - (-6 + 50 / 120)) < 1e-8);
  assert.ok(Math.abs(actual.x - Math.cos(pose.angle) * pose.radius) < 1e-8);
  adapter.update(4.1);
  assert.equal(adapter.stats().orbits, 0);
});

function orbitRadius(t) {
  const rx = t.x - ORBIT_CENTRE.x;
  const ry = (t.y - ORBIT_CENTRE.y) / 0.62;
  return Math.sqrt(rx * rx + ry * ry);
}

function orbitEvent(over) {
  return Object.assign({
    fxKind: 'aura', variant: 'firehunt', elem: 'fire', dur: 4,
    area: { id: 'orbit-1', x: 0, y: 0, r: 100, orbR: 20, orbs: 3, spin: 1, spinRate: Math.PI },
    vfx: { ground: 'ring-x', projectile: 'orb-x' }
  }, over || {});
}

test('THUNDER-ORB-FOV 正式雷球全部圖層與電弧共用球心，續命平滑移動與半徑成長不重播，到期回收', () => {
  const preset = JSON.parse(fs.readFileSync(path.join(REPO, 'vfx/presets/lightning-orb-field.json'), 'utf8'));
  const log = { nodes: [], updates: [] };
  const { adapter } = makeAdapter([preset], { airBackend: recordingBackend(log, 'air'), billboardBackend: recordingBackend(log, 'billboard') });
  const event = (x, r) => ({ fxKind: 'aura', variant: 'thunder-orb', dur: .5,
    area: { id: 'sphere', x, y: 200, r, speed: 100, moveA: 0 }, vfx: { field: preset.id } });
  adapter.tryPlay(event(500, 30)); adapter.update(.1);
  const body = log.nodes.find(n => n.spec.assetUrl?.endsWith('circle_b.png'));
  assert.ok(body); assert.equal(body.tag, 'billboard');
  const arc = log.nodes.find(n => n.spec.assetUrl?.endsWith('spark_05.png') && n.transforms.length);
  assert.ok(arc, '正式電弧粒子必須也走同一後端');
  assert.ok(log.nodes.every(n => n.tag === 'billboard'));
  const first = body.transforms.at(-1);
  assert.equal(first.x, 510); assert.equal(first.sortY, first.y);
  assert.equal(arc.transforms.at(-1).sortY, first.y, '粒子與本體的球心深度相同');
  adapter.tryPlay(event(520, 60)); adapter.update(1 / 60);
  const middle = body.transforms.at(-1);
  assert.ok(middle.x > first.x && middle.x < 520 + 100 / 60, '快照間維持平滑');
  assert.ok(middle.scaleX > first.scaleX && middle.scaleX < first.scaleX * 2, '成長維持平滑');
  assert.equal(middle.scaleX, middle.scaleY); assert.equal(adapter.stats().played, 1);
  adapter.update(2);
  assert.equal(adapter.stats().grounds, 0); assert.equal(adapter.stats().billboard.activeEffects, 0);
});

test('THUNDER-ORB-FOV 環繞電球只改球體投影，軌道地板及公轉判定半徑不變，增加團數與清場回收', () => {
  for (const variant of ['thunder-orbit', 'firehunt']) {
    const log = { nodes: [], updates: [] };
    const { adapter, log: sceneLog } = makeAdapter([unitPreset('orb-x', 1, true), unitPreset('ring-x', 1, true)],
      { airBackend: recordingBackend(log, 'air'), billboardBackend: recordingBackend(log, 'billboard') });
    const event = orbitEvent({ variant });
    adapter.tryPlay(event); adapter.update(.1);
    const ring = sceneLog.nodes.find(n => n.spec.assetUrl === '/ring-x.png');
    assert.ok(ring); assert.equal(ring.tag, 'zone');
    assert.equal(ring.transforms.at(-1).scaleX, 1);
    const tag = variant === 'thunder-orbit' ? 'billboard' : 'air';
    assert.equal(log.nodes.length, 3); assert.ok(log.nodes.every(n => n.tag === tag));
    for (const n of log.nodes) {
      const t = n.transforms.at(-1);
      assert.ok(Math.abs(orbitRadius(t) - 100) < 1e-8);
      assert.equal(t.scaleX, t.scaleY); assert.equal(t.sortY, t.y);
    }
    const played = adapter.stats().played;
    adapter.tryPlay(event); adapter.update(.1); assert.equal(adapter.stats().played, played);
    adapter.tryPlay({ ...event, area: { ...event.area, orbs: 4 } }); adapter.update(.1);
    assert.equal(log.nodes.length, 4); assert.ok(log.nodes.every(n => n.tag === tag));
    adapter.clearFields(); assert.equal(adapter.stats().orbits, 0);
    assert.equal(adapter.stats()[tag].activeEffects, 0); assert.equal(adapter.stats().zone.activeEffects, 0);
  }
});

test('THUNDER-ORB-FOV 逐團母子電球共享各自球心且保留伴生相位；缺 billboard 後端仍相容', () => {
  const log = { nodes: [], updates: [] };
  const { adapter } = makeAdapter([unitPreset('orb-x', 1, true), unitPreset('child-x', 1, true)],
    { airBackend: recordingBackend(log, 'air'), billboardBackend: recordingBackend(log, 'billboard') });
  const area = { id: 'pair', r: 100, orbR: 20, spinRate: Math.PI, orbitAge: 0, companionGap: 10, companionPreset: 'child-x',
    members: [{ id: 1, phase: 0, radiusBase: 100, companion: false, parentId: null },
      { id: 2, phase: -.5, radiusBase: 100, companion: true, parentId: 1 }] };
  adapter.tryPlay(orbitEvent({ variant: 'thunder-orbit', area, vfx: { projectile: 'orb-x' } })); adapter.update(.5);
  assert.equal(log.nodes.length, 2); assert.ok(log.nodes.every(n => n.tag === 'billboard'));
  for (let i = 0; i < 2; i++) {
    const t = log.nodes[i].transforms.at(-1), pose = VFXRuntime.sampleOrbitMember(area, .5, i);
    assert.ok(Math.abs(t.x - Math.cos(pose.angle) * pose.radius) < 1e-8);
    assert.ok(Math.abs(t.y - (Math.sin(pose.angle) * pose.radius * .62 - 12)) < 1e-8);
    assert.equal(t.sortY, t.y);
  }
  adapter.update(5); assert.equal(adapter.stats().billboard.activeEffects, 0);
  const fallback = makeAdapter([unitPreset('orb-x', 1, true)]);
  fallback.adapter.tryPlay(orbitEvent({ variant: 'thunder-orbit', vfx: { projectile: 'orb-x' } }));
  fallback.adapter.update(.1); assert.equal(fallback.adapter.stats().fx.activeEffects, 3);
  fallback.adapter.clearFields(); assert.equal(fallback.adapter.stats().fx.activeEffects, 0);
});

test('THUNDER-ORB-PATHS 天落繼承的雷球本體保持球形，地板仍走原投影；非環繞電球飛行共用球心', () => {
  for (const variant of ['thunder-orb', 'thunder-orbit', 'thunder-fall', 'preview']) {
    const log = { nodes: [], updates: [] };
    const presets = [unitPreset('body', 1, true), unitPreset('orb', 1, true), unitPreset('floor')];
    const { adapter, log: scene } = makeAdapter(presets,
      { airBackend: recordingBackend(log, 'air'), billboardBackend: recordingBackend(log, 'billboard') });
    const event = { fxKind: variant === 'thunder-fall' ? 'rain' : 'aura', variant, targets: ['mv-float-1'], dur: .2,
      travelMs: [500], area: { id: 'inherit-' + variant, x: 100, y: 50, r: 30 },
      vfx: { field: 'body', projectile: 'orb', ground: 'floor' } };
    adapter.tryPlay(event); adapter.update(.03);
    if (variant === 'preview') {
      assert.equal(scene.nodes.find(n => n.spec.assetUrl === '/body.png').tag, 'fx');
    } else {
      assert.equal(log.nodes.find(n => n.spec.assetUrl === '/body.png')?.tag, 'billboard', variant + ' field');
      assert.equal(log.nodes.find(n => n.spec.assetUrl === '/orb.png')?.tag, 'billboard', variant + ' projectile');
    }
    if (variant === 'thunder-fall') assert.equal(scene.nodes.find(n => n.spec.assetUrl === '/floor.png').tag, 'zone');
    adapter.update(3); assert.equal(adapter.stats().billboard.activeEffects, 0);
    assert.equal(adapter.stats().grounds, 0); assert.equal(adapter.stats().projectiles, 0);
  }
});

test('ORBIT-1 沒有環繞體仍播放已配置地板，不補舊畫法', function () {
  const { adapter } = makeAdapter([unitPreset('ring-x', 1, true)]);
  const ok = adapter.tryPlay(orbitEvent({ vfx: { ground: 'ring-x' } }));
  assert.equal(ok, true);
  assert.equal(adapter.stats().orbits, 0);
  assert.equal(adapter.stats().grounds, 1, '有填地板就必須播放');
});

test('ORBIT-2 軌道環進 zone 層、N 個環繞體進 fx 層，並沿橢圓公轉', function () {
  const { adapter, log } = makeAdapter([unitPreset('ring-x', 1, true), unitPreset('orb-x', 1, true)]);
  assert.equal(adapter.tryPlay(orbitEvent()), true);
  assert.equal(adapter.stats().orbits, 1);
  adapter.update(1 / 60);

  const ring = lastOf(log, 'zone');
  assert.equal(+ring.scaleX.toFixed(3), 1, '軌道環 scale = r/100');

  /* 三團等分在半徑 100、縱向壓 0.62 的橢圓上 */
  const orbs = log.updates.filter(u => u.tag === 'fx').slice(-3);
  assert.equal(orbs.length, 3);
  orbs.forEach(function (o) {
    assert.ok(Math.abs(orbitRadius(o) - 100) < 1.5,
      '環繞體要落在半徑 100 的橢圓上，實際 ' + Math.round(orbitRadius(o)));
    assert.equal(+o.scaleX.toFixed(3), 1, '環繞體 scale = orbR/20');
  });

  /* 公轉：轉半圈（spinRate = π）之後位置必須變 */
  const before = lastOf(log, 'fx');
  adapter.update(1);
  const after = lastOf(log, 'fx');
  assert.ok(Math.abs(after.x - before.x) > 1 || Math.abs(after.y - before.y) > 1, '環繞體要動');
});

test('ORBIT-3 同一道的補送事件只續命，不會愈疊愈多團', function () {
  const { adapter } = makeAdapter([unitPreset('ring-x', 1, true), unitPreset('orb-x', 1, true)]);
  adapter.tryPlay(orbitEvent());
  adapter.update(0.5);
  const first = adapter.stats();
  adapter.tryPlay(orbitEvent());               // 【再生】延長時模擬層會補送同一道
  adapter.update(0.5);
  const again = adapter.stats();
  assert.equal(again.orbits, 1, '同一道只保留一組');
  assert.equal(again.played, first.played, '沒有再建立新的環繞體');
});

test('ORBIT-4 團數變了就多退少補；到期整組收掉', function () {
  const { adapter } = makeAdapter([unitPreset('ring-x', 1, true), unitPreset('orb-x', 1, true)]);
  adapter.tryPlay(orbitEvent());
  adapter.update(0.1);
  adapter.tryPlay(orbitEvent({ area: { id: 'orbit-1', x: 0, y: 0, r: 100, orbR: 20, orbs: 5, spin: 1, spinRate: Math.PI } }));
  adapter.update(0.1);
  assert.equal(adapter.stats().orbits, 1);
  adapter.update(12);                          // 超過 ORBIT_MAX_SEC
  assert.equal(adapter.stats().orbits, 0, '到期整組收掉');
});

test('ORBIT-4b startAng 決定起始角：虛空鋸刃的每一片才不會疊在一起', function () {
  const { adapter, log } = makeAdapter([unitPreset('ring-x', 20, true), unitPreset('orb-x', 20, true)]);
  /* 模擬層 sgOrbitStep 算接觸用的就是 startAng + 2π·k/count，顯示層必須同角度。 */
  adapter.tryPlay(orbitEvent({
    dur: 12, area: { id: 'disc-0', x: 0, y: 0, r: 100, orbR: 20, orbs: 1, spin: 1, spinRate: 0, startAng: 0 }
  }));
  adapter.tryPlay(orbitEvent({
    dur: 12, area: { id: 'disc-1', x: 0, y: 0, r: 100, orbR: 20, orbs: 1, spin: 1, spinRate: 0, startAng: Math.PI }
  }));
  adapter.update(1 / 60);
  assert.equal(adapter.stats().orbits, 2, '兩片各自成組');
  const last2 = log.updates.filter(u => u.tag === 'fx').slice(-2);
  assert.ok(Math.abs(last2[0].x - last2[1].x) > 150,
    '相差 180° 的兩片必須落在圓的兩側，實際 x 差 ' + Math.abs(last2[0].x - last2[1].x).toFixed(1));
});

/* 玩家倒地：模擬層在判死那一刻就把執行期狀態整批清掉，之後不會再有人續命，
   顯示層必須自己把持續場域收乾淨（js/battle-renderer.js clearPlayerFields）。
   飛行物不在此列——它們本來就是一次性的，會自己飛完。 */
test('CLEAR-FIELDS 只收持續場域與環繞場域，飛行物照常飛完', function () {
  const { adapter } = makeAdapter([
    unitPreset('ring-x', 20, true), unitPreset('orb-x', 20, true),
    unitPreset('aura-x', 20, true), unitPreset('proj-x', 20)
  ]);
  adapter.tryPlay(orbitEvent({ dur: 12 }));
  adapter.tryPlay({ fxKind: 'aura', variant: 'rock-armor', targets: ['pv-float'], dur: 1, vfx: { ground: 'aura-x' } });
  adapter.tryPlay({ fxKind: 'projectile', targets: ['mv-float-2'], travelMs: [4000], vfx: { projectile: 'proj-x' } });
  adapter.update(0.1);
  assert.equal(adapter.stats().orbits, 1);
  assert.equal(adapter.stats().grounds, 1);
  assert.equal(adapter.stats().projectiles, 1);

  adapter.clearFields();
  assert.equal(adapter.stats().orbits, 0, '環繞場域要一起收');
  assert.equal(adapter.stats().grounds, 0, '持續場域要收乾淨');
  assert.equal(adapter.stats().projectiles, 1, '飛行物不受影響');
  adapter.update(0.1);
  assert.equal(adapter.stats().zone.activeEffects, 0, '節點也要還給 Core，不能只是忘記追蹤');

  /* 收完之後模擬層若又送同一則（死亡前押在顯示緩衝裡的事件），會重新建出節點，
     所以倒地期間每張面板都要再收一次——這裡驗的是「收得掉」，不是「擋得住」。 */
  adapter.tryPlay({ fxKind: 'aura', variant: 'rock-armor', targets: ['pv-float'], dur: 1, vfx: { ground: 'aura-x' } });
  assert.equal(adapter.stats().grounds, 1);
  adapter.clearFields();
  assert.equal(adapter.stats().grounds, 0);
});

test('ORBIT-5 半徑成長與體積成長沿用模擬層的曲線', function () {
  /* preset 壽命要蓋過取樣時間，否則取樣那一幀圖層已經結束（visible:false，後端收不到 transform）。 */
  const { adapter, log } = makeAdapter([unitPreset('ring-x', 20, true), unitPreset('orb-x', 20, true)]);
  /* grow 40px/s、上限 200；體積 2 秒內長到 2 倍 */
  adapter.tryPlay(orbitEvent({
    dur: 12,
    area: { id: 'g', x: 0, y: 0, r: 100, orbR: 20, orbs: 1, spin: 1, spinRate: 0, grow: 40, growMax: 200, orbGrowTo: 2, orbGrowSec: 2 }
  }));
  adapter.update(1);
  const at1 = lastOf(log, 'fx');
  assert.equal(+at1.scaleX.toFixed(2), 1.5, '1 秒時體積長到 1.5 倍');
  assert.ok(Math.abs(orbitRadius(at1) - 140) < 2, '1 秒時環半徑 100 + 40 = 140，實際 ' + Math.round(orbitRadius(at1)));
  adapter.update(5);
  const at6 = lastOf(log, 'fx');
  assert.ok(Math.abs(orbitRadius(at6) - 200) < 2, '外擴上限 200，實際 ' + Math.round(orbitRadius(at6)));
});

test('RAIN-1 天降飛行物同時放下落點預警', function () {
  const { adapter } = makeAdapter([unitPreset('proj-x', 2), unitPreset('mark-x', 1, true)]);
  const ok = adapter.tryPlay({
    fxKind: 'rain', variant: 'meteor', targets: ['mv-float-2'], travelMs: [500], dur: 1.14,
    area: { id: 'meteor-mark-1', x: 300, y: 50, r: 150 },
    vfx: { projectile: 'proj-x', ground: 'mark-x' }
  });
  assert.equal(ok, true);
  assert.equal(adapter.stats().projectiles, 1, '殞石在飛');
  assert.equal(adapter.stats().grounds, 1, '地上要有那一圈預警');
});

test('RAIN-2 打到多個敵人的天降仍然從天上落下，不會被當成連鎖段', function () {
  /* 地爆天星打的是全場，targets 是所有敵人。chained 判定若只看
     targets.length >= 2，起點會變成 ids[0] 的位置、終點是 ids[1]，
     於是巨型隕石在兩個敵人之間橫著滑過去。 */
  const { adapter, log } = makeAdapter([unitPreset('proj-x', 2)]);
  const ok = adapter.tryPlay({
    fxKind: 'rain', variant: 'meteor-starfall',
    targets: ['mv-float-1', 'mv-float-2'], travelMs: [600, 600], dur: 1.2,
    vfx: { projectile: 'proj-x' }
  });
  assert.equal(ok, true);
  adapter.update(1 / 60);
  const first = log.updates.find((u) => u.tag === 'fx');
  /* 落點是 targets[0]（y=50），出生點在它正上方 500px。 */
  assert.ok(first.y < -300, '應該從天上開始落下，實得 y=' + Math.round(first.y));
  assert.ok(Math.abs(first.x - 100) < 2, 'x 應該對齊落點 100，實得 ' + Math.round(first.x));
});

test('RAIN-3 沒有 area 的天降照樣放下落點影子', function () {
  /* 地爆天星不掛在任何敵人身上，模擬層因此不給 area。
     原本的條件要求 spec.area，落地影子就永遠不出現。 */
  const { adapter } = makeAdapter([unitPreset('proj-x', 2), unitPreset('shadow-x', 5, true)]);
  const ok = adapter.tryPlay({
    fxKind: 'rain', variant: 'meteor-starfall',
    targets: ['mv-float-1'], travelMs: [600], dur: 1.2,
    vfx: { projectile: 'proj-x', ground: 'shadow-x' }
  });
  assert.equal(ok, true);
  assert.equal(adapter.stats().grounds, 1, '沒有 area 也要有落點影子');
});

test('RAIN-4 一般飛行物的地板欄有填就播放', function () {
  // 所有已配置欄位均生效。
  const { adapter } = makeAdapter([unitPreset('proj-x', 2), unitPreset('field-x', 5, true)]);
  adapter.tryPlay({
    fxKind: 'projectile', targets: ['mv-float-1'], travelMs: [400],
    vfx: { projectile: 'proj-x', ground: 'field-x' }
  });
  assert.equal(adapter.stats().grounds, 1, '地板欄已填，依目標定位播放');
});

/* ============================================================
   PROFILE — 表面尺寸規則（高塔的卡片版面用）
   ============================================================ */

test('PROFILE-1 預設全部是 1：野外的行為與加入 profile 之前完全相同', function () {
  const { adapter, log } = makeAdapter([unitPreset('hit-x')]);
  adapter.tryPlay({ fxKind: 'impact', targets: ['mv-float-2'], vfx: { hit: 'hit-x' } });
  adapter.update(1 / 60);
  assert.equal(lastOf(log, 'fx').scaleX, 1);
});

test('PROFILE-2 scale 縮角色身上的東西、areaScale 縮帶 area 的東西', function () {
  const { adapter, log } = makeAdapter([unitPreset('hit-x'), unitPreset('burst-x')],
    { profile: { scale: 0.5, areaScale: 0.25 } });
  adapter.tryPlay({ fxKind: 'impact', targets: ['mv-float-2'], vfx: { hit: 'hit-x' } });
  adapter.update(1 / 60);
  assert.equal(lastOf(log, 'fx').scaleX, 0.5, '受擊吃 scale');

  adapter.tryPlay({ fxKind: 'burst', targets: ['mv-float-2'], area: { x: 0, y: 0, r: 200 }, vfx: { attack: 'burst-x' } });
  adapter.update(1 / 60);
  /* r 200 → 2 倍，再乘 areaScale 0.25 */
  assert.equal(lastOf(log, 'fx').scaleX, 0.5, '範圍吃 areaScale');
});

test('PROFILE-3 skyScale 同時縮天降的體積與出生高度', function () {
  const { adapter, log } = makeAdapter([unitPreset('bolt-x', 2)], { profile: { skyScale: 0.2 } });
  adapter.tryPlay({
    fxKind: 'rain', targets: ['mv-float-2'], travelMs: [400], vfx: { projectile: 'bolt-x' }
  });
  adapter.update(1 / 60);
  const t = lastOf(log, 'fx');
  assert.equal(+t.scaleX.toFixed(3), 0.2, '天降吃 skyScale');
  /* 落點在 (300,50)；出生高度 500×0.2 = 100 → 起點 y ≈ -50，第一幀還在起點附近 */
  assert.ok(t.y < 0, '出生點要跟著縮，否則會先看到一段空白才落下來，實際 y=' + Math.round(t.y));
  assert.ok(t.y > -60, '縮完之後不該還在 500px 之外，實際 y=' + Math.round(t.y));
});

test('PROFILE-4 沒有 area 的場域：畫在目標腳底，大小由 groundR 決定', function () {
  /* 自身增益光殼（暴風屏障、岩甲、狂血…）沒有判定半徑，模擬層不會給 area。
     野外取名目半徑＝照 Preset 原尺寸畫；不接手的話這些會退回舊畫法，
     於是同一場戰鬥裡新舊兩套光殼並存（2026-09-03 實機回報的同一類問題）。 */
  const noArea = { fxKind: 'aura', variant: 'mire', dur: 0.5, targets: ['mv-float-2'], vfx: { ground: 'ground-x' } };
  const plain = makeAdapter([unitPreset('ground-x', 1, true)]);
  assert.equal(plain.adapter.tryPlay(noArea), true, '野外也要接手');
  plain.adapter.update(1 / 60);
  const f = lastOf(plain.log, 'zone');
  assert.equal(f.x, 300, '畫在目標腳底（替身的 posOf 就是 (300,50)）');
  assert.equal(+f.scaleX.toFixed(3), 1, '野外名目半徑 100 → 原尺寸');

  const tower = makeAdapter([unitPreset('ground-x', 1, true)], { profile: { groundR: 70 } });
  assert.equal(tower.adapter.tryPlay(noArea), true);
  tower.adapter.update(1 / 60);
  const t = lastOf(tower.log, 'zone');
  assert.equal(t.x, 300, '畫在目標腳底');
  assert.equal(+t.scaleX.toFixed(3), 0.7, '名目半徑 70 → scale 0.7');

  /* 0 仍然是「不畫」：留給還沒決定尺寸規則的新版面。 */
  const off = makeAdapter([unitPreset('ground-x', 1, true)], { profile: { groundR: 0 } });
  assert.equal(off.adapter.tryPlay(noArea), true, 'groundR 0 不畫且不退回舊畫法');
  assert.equal(off.adapter.stats().grounds, 0);
});

/* ============================================================
   STATUS — 狀態光環由 5Hz 快照 reconcile
   ============================================================ */

test('STATUS-1 狀態出現時建立、消失時立刻收掉，重複快照不重建', function () {
  global.statusVfxPreset = (sid, role) => (role === 'aura' && sid === 'sgBurn' ? 'st-burn' : '');
  const { adapter, log } = makeAdapter([unitPreset('st-burn', 1, true)]);
  adapter.syncStatuses([{ key: 'mv-float-1', sids: ['sgBurn'] }]);
  adapter.update(0.1);
  assert.equal(adapter.stats().auras, 1);
  const nodes = log.nodes.length;

  adapter.syncStatuses([{ key: 'mv-float-1', sids: ['sgBurn'] }]);
  adapter.update(0.1);
  assert.equal(adapter.stats().auras, 1, '同一個狀態不重建');
  assert.equal(log.nodes.length, nodes);

  adapter.syncStatuses([{ key: 'mv-float-1', sids: [] }]);
  assert.equal(adapter.stats().auras, 0, '狀態消失就立刻收掉，不等逾時');
  delete global.statusVfxPreset;
});

test('STATUS-3 狀態光環照 Preset 的世界尺寸畫在地板層，並跟著實體走', function () {
  /* 純演出所見即所得（AI_RULES 8.3.2）：6 米寬的光環在戰場上就是 6 米，不吃場域的名目半徑。 */
  global.statusVfxPreset = (sid, role) => (role === 'aura' && sid === 'sgBloodrage' ? 'st-rage' : '');
  const p = unitPreset('st-rage', 1, true);
  p.sizing = { shape: 'custom', widthM: 6, heightM: 6, authored: { width: 120, height: 120 } };
  const pos = { x: 100, y: 50 };
  const { adapter, log } = makeAdapter([p], { ctx: { posOf: () => Object.assign({}, pos), playerPos: () => ({ x: 0, y: 0 }) } });
  adapter.syncStatuses([{ key: 'mv-float-1', sids: ['sgBloodrage'] }]);
  adapter.update(0.05);
  assert.equal(log.nodes.length, 1);
  assert.equal(log.nodes[0].tag, 'zone', '腳底光環畫在地板層（角色下面）');
  let t = log.nodes[0].transforms.at(-1);
  assert.ok(Math.abs(t.scaleX - 0.5) < 1e-9 && Math.abs(t.scaleY - 0.5) < 1e-9, '6 米 ×10 單位／米 ÷ 製作寬 120');
  pos.x = 180;
  adapter.update(0.05);
  t = log.nodes[0].transforms.at(-1);
  assert.equal(t.x, 180, '跟著實體移動');
  assert.ok(Math.abs(t.scaleX - 0.5) < 1e-9, '移動時不會把尺寸洗掉');
  delete global.statusVfxPreset;
});

test('STORM-DANCE 正式光圈按製作尺寸跟隨腳下，快照移除立即回收', function () {
  const p = JSON.parse(fs.readFileSync(path.join(REPO, 'vfx/presets/ground-storm-dance.json'), 'utf8'));
  global.statusVfxPreset = (sid, role) => sid === 'sgStorm' && role === 'aura' ? p.id : '';
  try {
    const pos = { x: 100, y: 50 };
    const { adapter, log } = makeAdapter([p], { ctx: { posOf: () => ({ ...pos }), playerPos: () => ({ ...pos }) } });
    adapter.syncStatuses([{ key: 'mv-float-1', sids: ['sgStorm'] }]);
    adapter.update(0.25);
    const floor = log.nodes[0];
    assert.equal(floor.tag, 'zone');
    assert.equal(floor.transforms.at(-1).scaleX, p.layers[0].scale.x);
    const oldX = floor.transforms.at(-1).x;
    pos.x += 75;
    adapter.update(0.1);
    assert.equal(floor.transforms.at(-1).x - oldX, 75);
    assert.equal(adapter.stats().auras, 1);
    adapter.syncStatuses([{ key: 'mv-float-1', sids: [] }]);
    assert.equal(adapter.stats().auras, 0);
    assert.equal(adapter.stats().zone.activeEffects, 0);
  } finally { delete global.statusVfxPreset; }
});

test('STATUS-2 狀態表沒填持續特效時不播', function () {
  global.statusVfxPreset = () => '';
  const { adapter } = makeAdapter([unitPreset('st-burn', 1, true)]);
  adapter.syncStatuses([{ key: 'mv-float-1', sids: ['sgBurn'] }]);
  assert.equal(adapter.stats().auras, 0);
  delete global.statusVfxPreset;
});

/* ============================================================
   CATALOG — 表格引用到的 preset 必須真的存在
   ============================================================ */

test('CATALOG-1 三張表與普攻預設引用的 preset 檔案全部存在且合法', function () {
  /* 直接讀正式資料，不用替身：這條要驗的就是「表上填的檔名真的有檔案」。 */
  const sandbox = {};
  ['data.js', 'skills.js', 'skills2.js', 'status.js'].forEach(function (f) {
    const src = fs.readFileSync(path.join(REPO, 'js', f), 'utf8');
    ['SKILLS', 'SKILLS2', 'STATUS', 'VFX_COMBAT_DEFAULTS'].forEach(function (name) {
      const m = new RegExp('^var ' + name + ' = ', 'm').exec(src);
      if (!m) return;
      const body = extractLiteral(src, m.index + m[0].length);
      if (body) sandbox[name] = eval('(' + body + ')');   // eslint-disable-line no-eval
    });
  });
  Object.assign(global, sandbox);
  const ids = VFXRuntime.collectPresetIds();
  assert.ok(ids.length >= 100, '表格應該引用了大量 preset，實際：' + ids.length);
  ids.forEach(function (id) {
    const p = path.join(REPO, 'vfx', 'presets', id + '.json');
    assert.ok(fs.existsSync(p), '表格引用了不存在的 preset：' + id);
    const preset = JSON.parse(fs.readFileSync(p, 'utf8'));
    const res = VFXCore.validatePreset(preset);
    assert.ok(res.ok, id + ' 不合法：' + (res.errors || []).join('；'));
  });
  ['SKILLS', 'SKILLS2', 'STATUS', 'VFX_COMBAT_DEFAULTS'].forEach(function (k) { delete global[k]; });
});

test('CATALOG-2 shipped-assets 涵蓋所有 preset 用到的素材', function () {
  const index = JSON.parse(fs.readFileSync(path.join(REPO, 'vfx', 'shipped-assets.json'), 'utf8'));
  const shipped = new Set((index.assets || []).map(a => a.assetId));
  const dir = path.join(REPO, 'vfx', 'presets');
  fs.readdirSync(dir).filter(f => /\.json$/.test(f)).forEach(function (f) {
    const preset = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    preset.layers.forEach(function (l) {
      if (l.type === 'procedural' && (l.effect === 'waterTornado' || l.effect === 'celebration')) {
        assert.ok(require('../js/vfx-core.js').validatePreset(preset).ok, f + ' 程序圖層必須合法');
        assert.equal(l.assetId, undefined);
        return;
      }
      /* 空物件（父子層級的父物件）不畫東西、沒有素材；Core 驗證也不准它寫 assetId */
      if (l.type === 'empty') {
        assert.equal(l.assetId, undefined, f + ' 的空物件 ' + l.id + ' 不該有 assetId');
        return;
      }
      assert.ok(shipped.has(l.assetId),
        f + ' 用到未匯出的素材：' + l.assetId + '（跑 node tools/vfx/export-assets.cjs）');
    });
  });
});

test('CATALOG-3 每一份 preset 都有單一根群組的 layout（使用者規則）', function () {
  const LS = require('../tools/vfx/editor/layout-schema.js');
  const dir = path.join(REPO, 'vfx', 'presets');
  fs.readdirSync(dir).filter(f => /\.json$/.test(f)).forEach(function (f) {
    const preset = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    const lp = path.join(REPO, 'vfx', 'layouts', preset.id + '.json');
    assert.ok(fs.existsSync(lp), preset.id + ' 沒有 layout（kit.write 會自動產生）');
    const layout = JSON.parse(fs.readFileSync(lp, 'utf8'));
    assert.ok(LS.validateLayout(layout).ok, preset.id + ' 的 layout 不合法');
    const rows = LS.reconcile(preset.layers, layout).rows;
    assert.equal(rows.length, 1, preset.id + ' 的頂層應該只有一個群組，實際 ' + rows.length + ' 列');
    assert.equal(rows[0].kind, 'group', preset.id + ' 的頂層那一列必須是群組');
    assert.equal(rows[0].layerIds.length, preset.layers.length,
      preset.id + ' 的群組沒有收下全部圖層');
  });
});

/* 從 `var NAME = ` 之後抓出完整的物件字面值（字串感知的括號配對）。 */
function extractLiteral(src, from) {
  let i = from, depth = 0, q = null, started = false;
  for (; i < src.length; i++) {
    const c = src[i];
    if (q) {
      if (c === '\\') { i++; continue; }
      if (c === q) q = null;
      continue;
    }
    if (c === '"' || c === '\'' || c === '`') { q = c; continue; }
    if (c === '{' || c === '[') { depth++; started = true; continue; }
    if (c === '}' || c === ']') { depth--; if (started && depth === 0) return src.slice(from, i + 1); }
  }
  return null;
}


test('CLEAVE 四方向從中心飛行，保持本體尺寸、不預播命中，連斬延遲可取消', () => {
  const {adapter,log}=makeAdapter([unitPreset('arc'),unitPreset('hit')]);
  const spec={fxKind:'slash',variant:'cleave-cross-shockwave',projectile:true,
    angle:0,lineLength:240,directionRanges:[240,240,240,240],rangeScale:2,
    targets:['mv-float-1'],vfx:{attack:'arc',hit:'hit'}};
  adapter.tryPlay(spec);adapter.update(0.1);
  assert.equal(log.nodes.length,4);
  assert.ok(log.nodes.every(n=>n.transforms.at(-1).scaleX===2));
  assert.ok(log.nodes.some(n=>Math.abs(n.transforms.at(-1).x-24)<1e-8));
  adapter.update(0.2);
  assert.ok(log.nodes.some(n=>Math.abs(n.transforms.at(-1).x-72)<1e-8));
  assert.ok(log.nodes.every(n=>n.transforms.at(-1).scaleX===2));
  adapter.tryPlay({...spec,delayMs:90});adapter.clear();adapter.update(1);
  assert.equal(adapter.stats().fx.activeEffects,0);
});

function assertGroundRectTransform(t, width, height) {
 const a=t.rotation,b=t.rotation-(t.skewX||0);
 const xx=Math.cos(a)*t.scaleX,xy=Math.sin(a)*t.scaleX/.5;
 const yx=-Math.sin(b)*t.scaleY,yy=Math.cos(b)*t.scaleY/.5;
 assert.ok(Math.abs(Math.hypot(xx,xy)-width/256)<.0001);
 assert.ok(Math.abs(Math.hypot(yx,yy)-height/256)<.0001);
 assert.ok(Math.abs(Math.atan2(xy,xx)-Math.PI/4)<.0001);
}
test('MIRE 泥流依權威長寬縮放、保持地板層、續命不重播並回收',()=>{
 const p=JSON.parse(fs.readFileSync(path.join(REPO,'vfx/presets/ground-mire-earth.json'),'utf8'));
 const {adapter,log}=makeAdapter([p]);const s={fxKind:'aura',variant:'mire',dur:2,area:{id:'mire-test',x:100,y:200,w:120,h:180,a:Math.PI/4},vfx:{ground:p.id}};
 assert.equal(adapter.tryPlay(s),true);adapter.update(.3);
 const n=log.nodes.find(n=>n.spec.assetUrl?.includes('mud-flow.png')),t=n.transforms.at(-1);
 assert.equal(n.tag,'zone');assert.equal(t.x,100);assert.equal(t.y,200);
 assert.ok(t.sortY<-1e5,'整片沼澤沉到所有角色之下，否則站在沼澤上半部的敵人會被蓋住（2026-10-25）');
 assertGroundRectTransform(t,120,180);
 adapter.tryPlay(s);adapter.update(.3);assert.equal(adapter.stats().played,1);
 adapter.update(5);assert.equal(adapter.stats().grounds,0);
});

test('MIRE 進化保留Preset透明度、權威矩形與續命',()=>{
 for(const id of ['ground-mire-venom','ground-mire-magma']){
  const p=JSON.parse(fs.readFileSync(path.join(REPO,'vfx/presets/'+id+'.json'),'utf8'));
  assert.ok(VFXCore.validatePreset(p).ok);
  const {adapter,log}=makeAdapter([p]),s={fxKind:'aura',variant:'mire',dur:2,area:{id:'mire-evo',x:120,y:160,w:180,h:240,a:Math.PI/4},vfx:{ground:id}};
  assert.equal(adapter.tryPlay(s),true);adapter.update(.3);
  const body=log.nodes.find(n=>n.spec.assetUrl?.includes('mud-flow-')),t=body.transforms.at(-1);
  assert.equal(body.tag,'zone');assert.equal(t.alpha,p.layers[0].alpha);assert.equal(t.x,120);assert.equal(t.y,160);assert.ok(t.sortY<-1e5,id+' 沉到角色之下');assertGroundRectTransform(t,180,240);
  adapter.tryPlay(s);adapter.update(.3);assert.equal(adapter.stats().played,1);adapter.update(5);assert.equal(adapter.stats().grounds,0);
 }
});

test('EARTHGUARD 法陣固定腳底、八米半徑且續命不重播',()=>{
 const p=JSON.parse(fs.readFileSync(path.join(__dirname,'../vfx/presets/aura-earthguard-hexagram.json'),'utf8'));
 let foot={x:24,y:35};const {adapter,log}=makeAdapter([p],{ctx:{playerPos:()=>foot,posOf:()=>foot,footOf:()=>foot}});
 const spec={fxKind:'aura',targets:['pv-float'],vfx:{ground:p.id},dur:.25,area:{id:'sg-earthguard-aura',r:80,follow:true}};
 assert.equal(adapter.tryPlay(spec),true);adapter.update(.1);
 let n=log.nodes.find(n=>n.tag==='zone');assert.ok(n);assert.equal(log.nodes.filter(n=>n.tag==='fx').length,0);
 let t=n.transforms.at(-1);assert.equal(t.x,24);assert.equal(t.y,35);assert.ok(Math.abs(t.scaleX-80/140)<1e-6);
 foot={x:55,y:72};adapter.tryPlay(spec);adapter.update(.1);t=n.transforms.at(-1);assert.equal(t.x,55);assert.equal(t.y,72);assert.equal(adapter.stats().grounds,1);assert.ok(t.frame>0);
 adapter.update(2);assert.equal(adapter.stats().grounds,0);
});

test('EARTHGUARD 變色替換同一場域，第七階只放大四分之一',()=>{
 const presets=['hexagram','life','mana','symbiosis'].map(v=>JSON.parse(fs.readFileSync(path.join(__dirname,'../vfx/presets/aura-earthguard-'+v+'.json'),'utf8')));
 const {adapter,log}=makeAdapter(presets);
 for(const p of presets){
  const radius=p.id.endsWith('symbiosis')?100:80;
  assert.equal(adapter.tryPlay({fxKind:'aura',targets:['pv-float'],vfx:{ground:p.id},dur:.25,area:{id:'sg-earthguard-aura',r:radius,follow:true}}),true);adapter.update(.1);
  assert.equal(adapter.stats().grounds,1);const t=log.nodes.at(-1).transforms.at(-1);assert.ok(Math.abs(t.scaleX-radius/140)<1e-6);
 }
});

test('CHAIN 藍白連線走 beam 並保持兩端距離，延遲段不當作飛行物回收',()=>{
 const p=JSON.parse(fs.readFileSync(path.join(__dirname,'../vfx/presets/bolt-chain-bluewhite.json'),'utf8'));
 const {adapter,log}=makeAdapter([p]);
 const s={fxKind:'chain',targets:['mv-float-1','mv-float-2'],vfx:{attack:p.id}};
 adapter.tryPlay(s);adapter.tryPlay({...s,delayMs:200});adapter.update(.1);
 assert.equal(adapter.stats().played,1);assert.equal(adapter.stats().projectiles,0);
 const t=log.nodes[0].transforms.at(-1);assert.equal(t.x,100);assert.equal(t.y,50);assert.equal(t.rotation,0);assert.ok(Math.abs(t.scaleX-200/512)<.001);
 adapter.update(.11);assert.equal(adapter.stats().played,2);adapter.update(1);assert.equal(adapter.stats().fx.activeEffects,0);
});

test('CHAIN 雷鏈直接使用落雷主弧與分岔，不含舊裁切圖集／落地爆點',()=>{
 const p=JSON.parse(fs.readFileSync(path.join(REPO,'vfx/presets/bolt-chain-travel-bluewhite.json'),'utf8'));
 const src=JSON.parse(fs.readFileSync(path.join(REPO,'vfx/presets/bolt-thunderstrike-bluewhite.json'),'utf8'));
 assert.deepEqual(p.layers.map(l=>l.id),['blue-corona','white-core','side-fork']);
 /* 色調由使用者調整（4eb2f8bb 改為藍白），不鎖定顏色 */
 for(const l of p.layers){assert.equal(l.assetId,src.layers.find(x=>x.id===l.id).assetId);assert.equal(l.sheet,undefined);assert.match(l.tint,/^#[0-9a-f]{6}$/i);}
 assert.equal(p.duration,.366);assert.equal(p.deformation.axis,'x');
 /* 產生腳本只負責初版；之後以編輯器存檔為準（使用者已調色），改驗變形涵蓋三層主弧。 */
 assert.deepEqual(p.deformation.layers,p.layers.map(l=>l.id));
});


test('CHAIN 移動與反向目標逐幀追蹤，延遲彈射於起飛時取得新位置',()=>{
 // 兩端幾何用固定256單位標記，不將可編輯美術的拉伸／變形當成端點。
 const p=unitPreset('bolt-chain-travel-bluewhite',.3);p.layers[0].id='travelling-electric-front';p.sizing={shape:'custom',authored:{width:256,height:128},widthM:25.6,heightM:12.8};
 const pos={a:{x:10,y:20},b:{x:210,y:20}};
 const {adapter,log}=makeAdapter([p],{profile:{scale:.65},ctx:{posOf:id=>({...pos[id]}),playerPos:()=>({x:0,y:0})}});
 const spec={fxKind:'chain',targets:['a','b'],vfx:{attack:p.id}};
 adapter.tryPlay(spec);adapter.tryPlay({...spec,delayMs:200});adapter.update(.04);
 function endpoints(t){const length=t.scaleX*256;return {x:t.x+Math.cos(t.rotation)*length,y:t.y+Math.sin(t.rotation)*length};}
 for(const point of [{x:350,y:140},{x:-80,y:270},{x:40,y:-140}]){
  pos.a={x:pos.a.x+5,y:pos.a.y+3};pos.b=point;adapter.update(.04);
  const t=log.nodes[0].transforms.at(-1),end=endpoints(t);
  assert.equal(t.x,pos.a.x);assert.equal(t.y,pos.a.y);
  assert.ok(Math.abs(end.x-point.x)<.01,JSON.stringify({t,end,point}));assert.ok(Math.abs(end.y-point.y)<.01);
 }
 pos.b={x:480,y:90};adapter.update(.05);assert.equal(adapter.stats().played,2);
 const delayed=log.nodes.at(-1).transforms.at(-1),end=endpoints(delayed);assert.ok(Math.abs(end.x-480)<.01);assert.ok(Math.abs(end.y-90)<.01);
 adapter.clear();adapter.update(.5);assert.equal(adapter.stats().fx.activeEffects,0);
});

test('CHAIN 已起飛電弧保留離場來源最後位置，尾部收入後才回收',()=>{
 const p=unitPreset('bolt-chain-travel-bluewhite',.366);p.sizing={shape:'custom',authored:{width:256,height:128},widthM:25.6,heightM:12.8};
 const visible={a:{x:10,y:20},b:{x:210,y:20}};
 const {adapter}=makeAdapter([p],{ctx:{posOf:id=>visible[id]||{x:999,y:999},playerPos:()=>({x:0,y:0}),chainPoint:id=>visible[id]||null}});
 adapter.tryPlay({fxKind:'chain',variant:'lightning-chain',targets:['a','b'],travelMs:[0,366],hit:false,vfx:{attack:p.id}});
 adapter.update(.1);delete visible.a;delete visible.b;adapter.update(.1);
 assert.equal(adapter.stats().fx.activeEffects,1);adapter.update(.167);assert.equal(adapter.stats().fx.activeEffects,1);adapter.update(2);assert.equal(adapter.stats().fx.activeEffects,0);
});


test('CHAIN 斜俯視飛行前端沿已投影路徑連續前進，366ms 抵達',()=>{
 const p=unitPreset('bolt-chain-travel-bluewhite',.366);p.sizing={shape:'custom',authored:{width:256,height:128},widthM:25.6,heightM:12.8};
 for(const dest of [{x:600,y:0},{x:-300,y:400}]){
  const screen={x:dest.x,y:dest.y*.5};
  const {adapter,log}=makeAdapter([p],{groundScale:.5,ctx:{posOf:id=>id==='a'?{x:0,y:0}:screen,playerPos:()=>({x:0,y:0})}});
  adapter.tryPlay({fxKind:'chain',variant:'lightning-chain',targets:['a','b'],area:{sourceX:0,sourceY:0,x:dest.x,y:dest.y},lineLength:null,travelMs:[0,366],hit:false,vfx:{attack:p.id}});
  for(let i=1;i<=10;i++){
   adapter.update(.036);const t=log.nodes[0].transforms.at(-1);
   const head={x:t.x+Math.cos(t.rotation)*t.scaleX*256,y:t.y+Math.sin(t.rotation)*t.scaleX*256};
   assert.ok(Math.abs(head.x-screen.x*i*.036/.366)<1e-6);assert.ok(Math.abs(head.y-screen.y*i*.036/.366)<1e-6);
   assert.ok(Math.abs(t.scaleX*256-180*Math.hypot(screen.x,screen.y)/Math.hypot(dest.x,dest.y))<1e-6,'本體固定18米不拉伸');assert.equal(t.scaleY,t.scaleX,'飛行縮放保持素材彎折比例');assert.equal(adapter.stats().fx.activeEffects,1);
  }
  adapter.update(.007);assert.equal(adapter.stats().fx.activeEffects,1);adapter.update(.5);assert.equal(adapter.stats().fx.activeEffects,0);
 }
});


test('THUNDER 雷柱即時起播跟隨腳底，爆炸只由落地事件觸發',()=>{
 // 中心標記隔離美術偏移與每次隨機變形，專測落雷事件的附著與命中時序。
 const ps=['bolt','hit'].map(k=>unitPreset(k+'-thunderstrike-bluewhite',.5));
 let foot={x:100,y:200};const {adapter,log}=makeAdapter(ps,{ctx:{posOf:()=>({x:100,y:160}),footOf:()=>foot,playerPos:()=>({x:0,y:0})}});
 const vfx={attack:ps[0].id,hit:ps[1].id};adapter.tryPlay({fxKind:'rain',variant:'thunder-strike',targets:['mv-float-1'],travelMs:[129],vfx});adapter.update(.05);
 assert.equal(adapter.stats().played,1);assert.ok(log.nodes.length);foot={x:160,y:220};adapter.update(.04);assert.equal(log.nodes[0].transforms.at(-1).x,160);
 adapter.tryPlay({fxKind:'impact',variant:'thunder-impact',targets:['mv-float-1'],vfx});adapter.update(.01);assert.equal(adapter.stats().played,2);
 adapter.update(1);assert.equal(adapter.stats().fx.activeEffects,0);
});

test('THUNDER-HIT 普通與天劫落雷的命中原點貼腳底，延後播放仍追當下腳點',()=>{
 const presets=['hit-thunder-blue','hit-thunder-purple','bolt-sky-purple','ordinary-hit'].map(id=>unitPreset(id,.5));
 let foot={x:120,y:126};
 const ctx={posOf:()=>({x:120,y:80}),footOf:()=>foot,playerPos:()=>({x:0,y:0})};
 const {adapter,log}=makeAdapter(presets,{ctx});
 const target=['mv-float-1'];
 const node=id=>log.nodes.find(n=>n.spec.assetUrl.endsWith('/'+id+'.png'));
 adapter.tryPlay({fxKind:'impact',variant:'thunder-impact',targets:target,vfx:{hit:'hit-thunder-blue'}});
 adapter.tryPlay({fxKind:'rain',variant:'thunder-strike',targets:target,vfx:{attack:'bolt-sky-purple',hit:'hit-thunder-purple'}});
 adapter.tryPlay({fxKind:'impact',variant:'ordinary-impact',targets:target,vfx:{hit:'ordinary-hit'}});
 adapter.update(.01);
 for(const id of ['hit-thunder-blue','hit-thunder-purple','bolt-sky-purple']){
  assert.equal(node(id).transforms.at(-1).y,126,id+' 應與落雷柱共用腳底原點');
 }
 assert.equal(node('ordinary-hit').transforms.at(-1).y,80,'一般命中仍對準身體中心');
 adapter.destroy();

 const delayed=makeAdapter([unitPreset('bolt-sky-purple',.5)],{ctx});
 delayed.adapter.tryPlay({fxKind:'rain',variant:'thunder-strike',targets:target,travelMs:[120],hit:false,vfx:{attack:'bolt-sky-purple'}});
 delayed.adapter.update(.1);
 assert.equal(delayed.log.nodes.length,0,'落雷尚未抵達時不播放');
 foot={x:160,y:150};
 delayed.adapter.update(.03);
 assert.equal(delayed.log.nodes[0].transforms.at(-1).x,160);
 assert.equal(delayed.log.nodes[0].transforms.at(-1).y,150,'延後播放使用最新腳點');
 delayed.adapter.destroy();
});

test('THUNDER-TRIBULATION 紫雷本體維持尺寸，命中依每道八米半徑縮放',()=>{
 const bolt=unitPreset('bolt-sky-purple',.5);
 const hit=unitPreset('hit-thunder-purple',.5);
 hit.sizing={shape:'custom',widthM:6,heightM:6,authored:{width:60,height:60}};
 const {adapter,log}=makeAdapter([bolt,hit],{ctx:{posOf:()=>{throw Error('天劫落點不應依賴已死亡目標');},footOf:()=>{throw Error('天劫落點不應依賴已死亡目標');},playerPos:()=>({x:0,y:0})}});
 const vfx={attack:bolt.id,hit:hit.id};
 for(const area of [{x:100,y:80,r:80},{x:220,y:120,r:80}]){
  adapter.tryPlay({fxKind:'rain',variant:'heaven-tribulation-strike',targets:['enemy'],area,hit:false,vfx});
  adapter.tryPlay({fxKind:'impact',variant:'heaven-tribulation-impact',targets:['enemy'],area,vfx});
 }
 adapter.update(.01);
 const attacks=log.nodes.filter(n=>n.spec.assetUrl.endsWith('/bolt-sky-purple.png')).map(n=>n.transforms.at(-1));
 const impacts=log.nodes.filter(n=>n.spec.assetUrl.endsWith('/hit-thunder-purple.png')).map(n=>n.transforms.at(-1));
 assert.deepEqual(attacks.map(t=>[t.x,t.y,t.scaleX]),[[100,80,1],[220,120,1]]);
 assert.deepEqual(impacts.map(t=>[t.x,t.y]),[[100,80],[220,120]]);
 assert.ok(impacts.every(t=>Math.abs(t.scaleX-80/30)<1e-6));
 assert.equal(log.nodes.length,4,'同時兩道雷各播放一個柱身和一個範圍命中');
 adapter.update(1);
 assert.equal(adapter.stats().fx.activeEffects,0);
});


test('VACUUM actor-centred clockwise sweep follows target facing and simulation range',()=>{
 const p=JSON.parse(fs.readFileSync(path.join(REPO,'vfx/presets/slash-wind-crescent.json'),'utf8'));
 for(const angle of [0,Math.PI/2,Math.PI,-Math.PI/2]){
  const {adapter,log}=makeAdapter([p],{groundScale:1,ctx:{playerPos:()=>({x:50,y:60}),posOf:()=>({x:50+Math.cos(angle)*100,y:60+Math.sin(angle)*100})}});
  assert.equal(adapter.tryPlay({fxKind:'slash',variant:'wind-slash',targets:['enemy'],lineLength:120,vfx:{attack:p.id}}),true);
  adapter.update(.04);const n=log.nodes.find(n=>n.spec.assetUrl?.includes('slash_03'));
  const first=n.transforms.at(-1),offset=p.layers[0].position||{x:0,y:0},sc=first.scaleX/p.layers[0].scale.x;
  assert(Math.abs(first.x-(50+(offset.x*Math.cos(angle)-offset.y*Math.sin(angle))*sc))<1e-5);
  assert(Math.abs(first.y-(60+(offset.x*Math.sin(angle)+offset.y*Math.cos(angle))*sc))<1e-5);
  adapter.update(.12);const second=n.transforms.at(-1);assert(second.rotation>first.rotation);
  assert(Math.abs(first.rotation-angle-p.layers[0].rotation+.65-1.3*(.04/.36))<1e-5);
  adapter.destroy();
 }
});


test('VACUUMSHOCK begins immediately and travels forward from actor',()=>{
 const p=JSON.parse(fs.readFileSync(path.join(REPO,'vfx/presets/burst-vacuum-shockwave.json'),'utf8'));
 const {adapter,log}=makeAdapter([p]);assert(adapter.tryPlay({fxKind:'slash',variant:'vacuum-shock',angle:0,vfx:{attack:p.id}}));
 adapter.update(.02);const n=log.nodes.find(n=>n.spec.assetUrl?.includes('slash_03'));assert(n);const x=n.transforms.at(-1).x;
 adapter.update(.12);assert(n.transforms.at(-1).x>x);assert.deepEqual(p.sizing,JSON.parse(fs.readFileSync(path.join(REPO,'vfx/presets/slash-wind-crescent.json'),'utf8')).sizing);assert(p.layers.every(l=>!l.delay));adapter.destroy();
});

 test('VACUUMSHOCK inherits edited slash geometry without mutating presets',()=>{
 const read=id=>JSON.parse(fs.readFileSync(path.join(REPO,'vfx/presets/'+id+'.json'),'utf8'));
 const source=read('slash-wind-crescent'),shock=read('burst-vacuum-shockwave');
 source.layers=source.layers.filter(l=>l.type==='sprite');
 source.layers.forEach(l=>{l.scale={x:.8,y:.35};l.position={x:17,y:-23};delete l.rotationOverLife;});
 shock.layers.forEach(l=>{l.speed=0;l.scaleOverLife=[[0,1],[1,1]];});
 const before=JSON.stringify([source,shock]);
 const {adapter,log}=makeAdapter([shock,source]);
 const play=id=>{const i=log.nodes.length;adapter.tryPlay({fxKind:'slash',variant:'wind-slash',angle:0,lineLength:120,vfx:{attack:id}});adapter.update(.01);return log.nodes.slice(i).filter(n=>n.spec.assetUrl?.includes('slash_03')).map(n=>n.transforms.at(-1));};
 const a=play(source.id),b=play(shock.id);assert.equal(a.length,b.length);assert(a.length>0);
 a.forEach((t,i)=>{for(const k of ['x','y','scaleX','scaleY','rotation'])assert(Math.abs(t[k]-b[i][k])<1e-6,k+': '+t[k]+' / '+b[i][k]);});
 assert.equal(JSON.stringify([source,shock]),before);adapter.destroy();
 });

test('VACUUMSPIN uses simulation centre and scales with radius',()=>{
 const p=unitPreset('slash-wind-spin',.4);p.sizing={shape:'circle',authored:{radius:60}};let scales=[];
 for(const r of [60,120]){const {adapter,log}=makeAdapter([p]);assert(adapter.tryPlay({fxKind:'slash',variant:'wind-spin',area:{x:80,y:90,r},vfx:{attack:p.id}}));adapter.update(.08);assert.equal(log.nodes.length,1);const t=log.nodes[0].transforms.at(-1);assert.equal(t.x,80);assert.equal(t.y,90);scales.push(t.scaleX);adapter.update(1);assert.equal(adapter.stats().fx.activeEffects,0);adapter.destroy();}assert(Math.abs(scales[1]/scales[0]-2)<1e-6);
});
test('STARFALL-FEEDBACK 黑圈逐漸擴張至戰場尺度，落地攻擊爆炸可獨立播放',()=>{const p=JSON.parse(fs.readFileSync(path.join(REPO,'vfx/presets/ground-starfall-shadow.json'),'utf8'));const burst=unitPreset('test-starfall-burst');const {adapter,log}=makeAdapter([p,burst]);adapter.tryPlay({fxKind:'aura',variant:'starfall-shadow',dur:5,area:{x:0,y:0,r:440},vfx:{ground:p.id}});adapter.update(.5);const node=log.nodes.find(n=>n.spec.assetUrl?.endsWith('window_h.png'));assert.ok(node);const small=node.transforms.at(-1).scaleX;for(let i=0;i<8;i++)adapter.update(.5);assert.ok(node.transforms.at(-1).scaleX>small*5);assert.ok(node.transforms.at(-1).alpha>0);const before=adapter.stats().played;adapter.tryPlay({fxKind:'burst',variant:'starfall-burst',area:{x:0,y:0,r:440},vfx:{attack:burst.id}});assert.equal(adapter.stats().played,before+1);});
test('STARFALL-FOLLOW 黑圈移動時維持放大進度並逐幀貼齊角色',()=>{const p=JSON.parse(fs.readFileSync(path.join(REPO,'vfx/presets/ground-starfall-shadow.json'),'utf8'));let point={x:0,y:0};const {adapter,log}=makeAdapter([p],{ctx:{footOf:()=>point,playerPos:()=>point,posOf:()=>point}});adapter.tryPlay({fxKind:'aura',variant:'starfall-shadow',dur:5,area:{x:0,y:0,r:440,follow:true},vfx:{ground:p.id}});adapter.update(.5);const n=log.nodes.find(n=>n.spec.assetUrl?.endsWith('window_h.png')),size=n.transforms.at(-1).scaleX;point={x:800,y:-500};adapter.update(.5);const t=n.transforms.at(-1);assert.equal(t.x,800);assert.equal(t.y,-500);assert.ok(t.scaleX>size);assert.equal(adapter.stats().played,1);});
test('STARFALL-TAIL 下墜火星沿拖尾速度排列，出生在殞石後方且短命',()=>{const p=JSON.parse(fs.readFileSync(path.join(REPO,'vfx/presets/proj-starfall.json'),'utf8'));const t=p.layers.find(l=>l.id==='tail');assert.ok(!t.assetId.includes('flame'));/* 壽命由使用者調長（eb907deb：0.45～2 秒），不再要求短於 1 秒 */assert.ok(t.position.x<0&&t.lifetime[0]<t.lifetime[1]&&t.alignToVelocity);const isolated={...p,layers:[t]};const {adapter,log}=makeAdapter([isolated],{ctx:{posOf:()=>({x:0,y:0}),playerPos:()=>({x:0,y:0})}});adapter.tryPlay({fxKind:'rain',variant:'meteor-starfall',targets:['pv-float'],travelMs:[2000],vfx:{projectile:p.id}});adapter.update(.2);assert.ok(log.nodes.length>0);for(const n of log.nodes){const v=n.transforms.at(-1);assert.ok(v.y<0);assert.ok(Math.abs(Math.cos(v.rotation))<.25,'火星長軸應近乎垂直');}});

test('DEVOUR 新施放取代舊場域，無敵人目標仍播放落點爆炸',()=>{
 const field=unitPreset('configured-field',8,true),burst=unitPreset('configured-burst',1);
 const {adapter,log}=makeAdapter([field,burst]);
 for(const [id,x] of [['first',0],['second',90]]){
  adapter.tryPlay({fxKind:'aura',variant:'dragon-devour',dur:8,area:{id,x,y:0,r:150},vfx:{field:field.id}});adapter.update(.01);
 }
 assert.equal(adapter.stats().zone.activeEffects,1);assert.equal(adapter.stats().fx.activeEffects,0);
 assert.equal(log.nodes.at(-1).tag,'zone');
 assert.equal(log.nodes.at(-1).transforms.at(-1).x,90);
 adapter.tryPlay({fxKind:'burst',variant:'dragon-devour-impact',hit:false,targets:[],area:{x:140,y:30,r:60},vfx:{attack:burst.id}});adapter.update(.01);
 assert.equal(adapter.stats().fx.activeEffects,1);assert.equal(adapter.stats().zone.activeEffects,1);
 assert.equal(log.nodes.at(-1).tag,'fx','爆炸維持原特效圖層');
 const impact=log.nodes.at(-1).transforms.at(-1);assert.equal(impact.x,140);assert.equal(impact.y,30);
});

test('DEVOUR 正式素材跨8秒循環不跳轉，尾焰留在世界路徑，尺寸縮小30%',()=>{
 const field=JSON.parse(fs.readFileSync(path.join(REPO,'vfx/presets/field-dragon-devour.json')));
 const ball=JSON.parse(fs.readFileSync(path.join(REPO,'vfx/presets/proj-dragon-devour.json')));
 const nodes=[];const rt=VFXCore.createRuntime({backend:{createNode(spec){const n={spec,transforms:[]};nodes.push(n);return n},updateNode(n,t){n.transforms.push({...t})},destroyNode(){}},resolver:{has:()=>true,resolve:id=>id}});
 /* 漩渦由多層 sprite 疊成，使用者會在 Editor 裡繼續調整：圖層 id、素材、轉速一律從 preset 現讀，不釘內容。
    逐層獨立播放（一層一個節點），跨 preset 的 8 秒循環邊界檢查每一層：
      - 有 rotationSpeed 的層，旋轉照原速延續，不會在循環點歸零；
      - 透明度沒有明顯跳動（0.05 以內——使用者調過的曲線不一定首尾完全相接）。 */
 const sprites=field.layers.filter(l=>l.type==='sprite'&&!l.parent);
 assert.ok(sprites.some(l=>l.rotationSpeed),'漩渦至少要有一層在旋轉');
 for(const layer of sprites){
  // 每層各用一個 runtime：同素材同混色的節點會被節點池重用，共用 runtime 就分不出是哪一層的節點。
  const own=[];const lrt=VFXCore.createRuntime({backend:{createNode(spec){const n={spec,transforms:[]};own.push(n);return n},updateNode(n,t){n.transforms.push({...t})},destroyNode(){}},resolver:{has:()=>true,resolve:id=>id}});
  lrt.registerPreset({...field,layers:[layer]});lrt.play(field.id);lrt.update(7.99);
  const node=own.find(n=>n.transforms.length);assert.ok(node,layer.id+' 在循環邊界前應該是可見的');
  const a=node.transforms.at(-1);lrt.update(.02);const b=node.transforms.at(-1);
  if(layer.rotationSpeed){
   // 投影後畫面角速度不均勻；回到地面平面檢查原本每秒旋轉量，並處理 atan2 的接縫。
   const pj=layer.projection||{x:1,y:1};
   const phase=t=>Math.atan2(Math.sin(t)/pj.y,Math.cos(t)/pj.x);
   const step=phase(b.rotation)-phase(a.rotation);
   assert.ok(Math.abs(Math.atan2(Math.sin(step),Math.cos(step))-layer.rotationSpeed*.02)<1e-8,layer.id+' 跨循環的旋轉不連續');
  }
  const alphaStep=Math.abs(b.alpha-a.alpha);
  assert.ok(alphaStep<=0.05,layer.id+' 跨 8 秒循環的透明度跳動 '+alphaStep.toFixed(4)+' 超過 0.05');
  lrt.destroy();
 }
 assert.ok(Math.abs(ball.sizing.widthM-6*.7)<1e-8);assert.ok(Math.abs(ball.sizing.heightM-6*.7)<1e-8);
 rt.registerPreset(ball);const bh=rt.play(ball.id);rt.setTransform(bh,{position:{x:0,y:0}});rt.update(.1);
 const tail=nodes.find(n=>n.spec.assetUrl===ball.layers[0].assetId&&n.transforms.length);const before=tail.transforms.at(-1);
 rt.setTransform(bh,{position:{x:100,y:50},rotation:1});rt.update(.01);const after=tail.transforms.at(-1);
 assert.ok(Math.hypot(after.x-before.x,after.y-before.y)<3,'已出生尾焰不跟著彈頭跳動');rt.destroy();
});


test('CHAIN-LIFECYCLE 死亡取消命中光環，但飛行繼續到最後落點',()=>{
 const alive=new Set(['mv-float-2']);const ps=['bolt-chain-travel-bluewhite','hit-test','ground-test'].map(id=>unitPreset(id,.366));
 const {adapter}=makeAdapter(ps,{ctx:{targetAlive:id=>alive.has(id),posOf:id=>ENT[id],playerPos:()=>ENT['pv-float'],chainPoint:id=>ENT[id]}});
 const vfx={projectile:ps[0].id,hit:'hit-test',ground:'ground-test'};
 adapter.tryPlay({fxKind:'chain',variant:'lightning-chain',targets:['mv-float-1','mv-float-2'],hit:false,travelMs:[0,366],vfx});
 adapter.update(.1);alive.clear();adapter.update(.1);assert.equal(adapter.stats().fx.activeEffects,1);
 const played=adapter.stats().played;adapter.tryPlay({fxKind:'impact',variant:'lightning-chain-hit',targets:['mv-float-2'],vfx});assert.equal(adapter.stats().played,played);
 adapter.update(.167);assert.equal(adapter.stats().fx.activeEffects,1);adapter.update(2);assert.equal(adapter.stats().fx.activeEffects,0);
});


test('CHAIN-ARRIVAL 起飛不播受擊，權威命中僅播受擊、不疊舊地面電團',()=>{
 const ps=['bolt-chain-travel-bluewhite','configured-hit','configured-ground'].map(id=>unitPreset(id,.3));
 const {adapter,log}=makeAdapter(ps);
 const vfx={projectile:ps[0].id,hit:ps[1].id,ground:ps[2].id};
 const spec={variant:'lightning-chain',fxKind:'chain',targets:['mv-float-1','mv-float-2'],travelMs:[0,183],hit:false,vfx};
 adapter.tryPlay(spec);adapter.update(.1);
 assert.equal(log.nodes.filter(n=>/configured-(hit|ground)/.test(n.spec.assetUrl)).length,0);
 adapter.update(.09);
 assert.equal(log.nodes.filter(n=>/configured-(hit|ground)/.test(n.spec.assetUrl)).length,0,'即使本地飛行結束仍等待權威命中');
 adapter.tryPlay({variant:'lightning-chain-hit',fxKind:'impact',targets:['mv-float-2'],area:{x:300,y:50,r:0},vfx});adapter.update(.01);
 assert.ok(log.nodes.some(n=>n.spec.assetUrl.includes('configured-hit')));
 assert.ok(!log.nodes.some(n=>n.spec.assetUrl.includes('configured-ground')));
});

test('CHAIN-TRAIN 固定18米，轉折後10米尾部與8米前端同時存在並收入端點',()=>{
 const p=JSON.parse(fs.readFileSync(path.join(REPO,'vfx/presets/bolt-chain-travel-bluewhite.json'),'utf8'));
 const points={a:{x:0,y:0},b:{x:200,y:0},c:{x:200,y:200}};
 const {adapter,log}=makeAdapter([p],{ctx:{posOf:id=>points[id],playerPos:()=>points.a}});
 const emit=(a,b)=>adapter.tryPlay({fxKind:'chain',variant:'lightning-chain',targets:[a,b],lineLength:180,travelMs:[0,1e3],hit:false,vfx:{attack:p.id}});
 emit('a','b');adapter.update(.5);
 let w=log.nodes[0].transforms.at(-1).deformation;
 assert.ok(Math.abs(w.scaleX-180/542.464)<1e-8);assert.ok(Math.abs((w.clipMax-w.clipMin)*w.scaleX-100)<1e-6);
 adapter.update(.5);emit('b','c');adapter.update(.4);
 const first=log.nodes[0].transforms.at(-1).deformation,second=log.nodes[3].transforms.at(-1).deformation;
 assert.equal(adapter.stats().fx.activeEffects,2);
 assert.ok(Math.abs((first.clipMax-first.clipMin)*first.scaleX-100)<1e-6);
 assert.ok(Math.abs((second.clipMax-second.clipMin)*second.scaleX-80)<1e-6);
 assert.equal(first.scaleX,second.scaleX);
 adapter.update(.5);assert.equal(adapter.stats().fx.activeEffects,1);
 adapter.update(1.1);assert.equal(adapter.stats().fx.activeEffects,0);
});

test('CHAIN-ASPECT 飛行與收尾等比縮放，素材折線不因距離、方向、透視或角色倍率變陡',()=>{
 for(const groundScale of [1,.5])for(const homingSpeed of [0,300])for(const angle of [0,Math.PI/4,Math.PI/2,Math.PI]){
  const p=unitPreset('custom-purple-chain',.366);
  p.sizing={shape:'custom',authored:{width:542.464,height:106},widthM:54.2464,heightM:10.6};
  const points={a:{x:0,y:0},b:{x:300*Math.cos(angle),y:300*Math.sin(angle)*groundScale}};
  const {adapter,log}=makeAdapter([p],{groundScale,profile:{scale:.65},ctx:{posOf:id=>points[id],playerPos:()=>points.a}});
  adapter.tryPlay({fxKind:'chain',variant:'lightning-chain',targets:['a','b'],lineLength:180,travelMs:[0,1000],hit:false,vfx:{projectile:p.id},area:{chainId:'shape',homingSpeed}});
  const assertShape=()=>{
   const t=log.nodes[0].transforms.at(-1);
   assert.ok(Math.abs(t.scaleX-t.scaleY)<1e-9,'局部折線斜率與編輯器相同');
   assert.ok(t.scaleX>0&&t.scaleX<=180/542.464+1e-9,'18米本體尺寸不變');
  };
  adapter.update(.001);assertShape();
  for(let i=0;i<12;i++){
   if(homingSpeed && i===3){points.b.x+=20;points.b.y+=10*groundScale;}
   adapter.update(.1);assertShape();
  }
  adapter.update(1);assert.equal(adapter.stats().fx.activeEffects,0);
 }
});

test('CHAIN-VARIANT 正式素材只換名稱與顏色時，飛行幾何及壽命完全一致',()=>{
 const original=JSON.parse(fs.readFileSync(path.join(REPO,'vfx/presets/bolt-chain-travel-bluewhite.json'),'utf8'));
 const copy=JSON.parse(JSON.stringify(original));copy.id='bolt-chain-travel-bluewhite-08';
 copy.layers.forEach(l=>l.tint='#e83dff');
 const results=[original,copy].map(p=>{
  const points={a:{x:0,y:0},b:{x:300,y:100}};
  const {adapter,log}=makeAdapter([p],{ctx:{posOf:id=>points[id],playerPos:()=>points.a}});
  adapter.tryPlay({fxKind:'chain',variant:'lightning-chain',targets:['a','b'],lineLength:180,travelMs:[0,1000],hit:false,vfx:{projectile:p.id},area:{chainId:'test',homingSpeed:300}});
  const frames=[];
  for(let i=0;i<30;i++){
   adapter.update(.1);
   frames.push({active:adapter.stats().fx.activeEffects,nodes:log.nodes.map(n=>{const t=n.transforms.at(-1);return {x:t.x,y:t.y,scaleX:t.scaleX,scaleY:t.scaleY,rotation:t.rotation};})});
  }
  assert.equal(adapter.stats().fx.activeEffects,0);return frames;
 });
 assert.deepEqual(results[1],results[0]);
});

test('CHAIN-VARIANT 任意名稱換色副本依製作尺寸維持18米，追蹤、自然回收與終止一致',()=>{
 for(const id of ['bolt-chain-travel-bluewhite-08','custom-purple-chain']) {
  const p=unitPreset(id,.366);p.layers[0].tint='#e83dff';
  p.sizing={shape:'custom',authored:{width:542.464,height:106},widthM:54.2464,heightM:10.6};
  const points={a:{x:0,y:0},b:{x:300,y:0}};
  const {adapter,log}=makeAdapter([p],{ctx:{posOf:id=>points[id],chainPoint:id=>points[id],playerPos:()=>points.a}});
  const spec={fxKind:'chain',variant:'lightning-chain',targets:['a','b'],lineLength:180,travelMs:[0,3000],hit:false,vfx:{projectile:p.id},area:{chainId:'one',homingSpeed:100}};
  adapter.tryPlay(spec);adapter.update(.1);
  let t=log.nodes[0].transforms.at(-1);
  assert.ok(Math.abs(t.scaleX*542.464-180)<1e-6,'使用542.464製作寬度，不落回200');
  assert.ok(Math.abs(t.x+t.scaleX*542.464-10)<1e-6,'前端飛行，不直接連接整段');
  points.b.x=400;
  for(let i=0;i<30;i++)adapter.update(.1);
  assert.equal(adapter.stats().fx.activeEffects,1,'超過原估時仍追蹤移動目標');
  for(let i=0;i<30;i++)adapter.update(.1);
  assert.equal(adapter.stats().fx.activeEffects,0,'抵達後尾部收入，自然回收循環特效');
  for(let i=0;i<12;i++){
   adapter.tryPlay({...spec,area:{...spec.area,chainId:'repeat-'+i}});adapter.update(.01);
   adapter.tryPlay({variant:'lightning-chain-end',area:{chainId:'repeat-'+i},targets:[],vfx:{}});
   assert.equal(adapter.stats().fx.activeEffects,0,'重複施放後立即終止不累積');
  }
 }
});

test('CHAIN-HOMING 飛行子彈欄保留長電弧，移動來源不拖曳，超過估時仍等速，終止僅清指定鏈',()=>{
 const p=unitPreset('bolt-chain-travel-bluewhite',.366);p.sizing={shape:'custom',authored:{width:256,height:128},widthM:25.6,heightM:12.8};
 const points={a:{x:0,y:0},b:{x:300,y:0}};
 const {adapter,log}=makeAdapter([p],{ctx:{posOf:id=>points[id],playerPos:()=>points.a}});
 const spec={fxKind:'chain',variant:'lightning-chain',targets:['a','b'],lineLength:180,travelMs:[0,3000],hit:false,vfx:{projectile:p.id},area:{chainId:'one',homingSpeed:100}};
 adapter.tryPlay(spec);let previous=0;
 for(let i=0;i<40;i++){
  points.a.x+=30;points.b.x+=20;adapter.update(.1);
  const t=log.nodes[0].transforms.at(-1),head=t.x+t.scaleX*256;
  assert.ok(Math.abs(head-previous-10)<1e-6,'每幀移動等於速度×dt，不按估計抵達時間加速');
  assert.ok(Math.abs(t.scaleX*256-180)<1e-6);previous=head;
 }
 assert.equal(adapter.stats().fx.activeEffects,1,'4秒超過原先3秒估時仍未追上');
 adapter.tryPlay({...spec,area:{...spec.area,chainId:'two'}});adapter.update(.01);
 adapter.tryPlay({variant:'lightning-chain-end',area:{chainId:'one'},targets:[],vfx:{}});
 assert.equal(adapter.stats().fx.activeEffects,1);
 adapter.tryPlay({variant:'lightning-chain-end',area:{chainId:'two'},targets:[],vfx:{}});
 assert.equal(adapter.stats().fx.activeEffects,0);
});

test('SUPERCONDUCT 回程與改追使用權威起點，不從玩家重發；結束事件回收整條鏈',()=>{
 const p=unitPreset('gold-return',1);p.sizing={shape:'custom',authored:{width:200,height:30},widthM:20,heightM:3};
 const points={'pv-float':{x:0,y:0}};
 const {adapter,log}=makeAdapter([p],{ctx:{posOf:id=>points[id],chainPoint:id=>points[id],playerPos:()=>points['pv-float']}});
 adapter.tryPlay({fxKind:'chain',variant:'lightning-chain',targets:['pv-float'],sourceId:'pv-float',travelMs:[3000],lineLength:180,hit:false,vfx:{projectile:p.id},area:{sourceX:300,sourceY:0,x:0,y:0,homingSpeed:100,chainId:'return'}});
 adapter.update(.1);
 const t=log.nodes[0].transforms.at(-1);
 assert.ok(Math.abs(t.x-470)<1e-6,'尾端應在敵人端，前端向玩家移動');
 assert.ok(Math.abs(Math.abs(t.rotation)-Math.PI)<1e-6);
 adapter.tryPlay({fxKind:'chain',variant:'lightning-chain-end',targets:[],vfx:{},area:{chainId:'return'}});
 assert.equal(adapter.stats().fx.activeEffects,0);
});


test('FLYING-THUNDER 固定矩形場域共存、權威壽命無續命緩衝，結束只移除指定雷電',()=>{
 const p=JSON.parse(fs.readFileSync(path.join(REPO,'vfx/presets/beam-flying-thunder-god.json'),'utf8'));
 const {adapter,log}=makeAdapter([p]);
 const spec={fxKind:'aura',variant:'flying-thunder',dur:3,hit:false,area:{id:'a',x:40,y:20,w:2000,h:60,a:0},vfx:{field:p.id}};
 adapter.tryPlay(spec);adapter.update(.1);
 assert.equal(adapter.stats().fx.activeEffects,1);
 const t=log.nodes[0].transforms.at(-1);
 assert.ok(Math.abs(t.scaleY/p.layers[0].scale.y-2000/p.sizing.authored.width)<1e-8);
 assert.ok(Math.abs(t.scaleX/p.layers[0].scale.x-60/p.sizing.authored.height)<1e-8);
 adapter.update(.15);adapter.tryPlay({...spec,area:{...spec.area,id:'b',a:Math.PI/3}});
 adapter.update(2.7);assert.equal(adapter.stats().fx.activeEffects,2);
 adapter.update(.06);assert.equal(adapter.stats().fx.activeEffects,1,'第一道3秒到期，第二道仍存在');
 adapter.tryPlay({fxKind:'aura',variant:'flying-thunder-end',area:{id:'b'}});
 assert.equal(adapter.stats().fx.activeEffects,0);
 adapter.tryPlay({...spec,dur:6,area:{...spec.area,id:'c'}});adapter.update(3.1);
 assert.equal(adapter.stats().fx.activeEffects,1,'可調持續時間同步到動畫速度');
 adapter.update(2.91);assert.equal(adapter.stats().fx.activeEffects,0);
 adapter.destroy();
});

test('THUNDER-MATRIX 雷幕電柱逐拍續命不堆疊，停送及清場回收',()=>{
 const presets=['bolt-curtain-lightning','ground-thunder-curtain'].map(id=>JSON.parse(fs.readFileSync(path.join(REPO,'vfx/presets',id+'.json'),'utf8')));
 for(const groundScale of [1,.5]) {
  const billboard={nodes:[],updates:[]};
  const backend=recordingBackend(billboard,'billboard'), update=backend.updateNode;
  backend.updateNode=(node,t)=>{node.visible=t.visible!==false;update(node,t);};
  backend.destroyNode=node=>{node.visible=false;};
  const {adapter,log}=makeAdapter(presets,{groundScale,billboardBackend:backend});
  const event=(id,x,a)=>({fxKind:'aura',variant:'thunder-curtain',dur:.05,hit:false,
   area:{id,x,y:200,w:1056,h:30,a,moveA:0,speed:300,destX:1200,destY:200},
   vfx:{attack:presets[0].id,ground:presets[1].id}});
  for(let frame=0;frame<80;frame++) {
   adapter.tryPlay(event('horizontal',frame*15,0));
   adapter.tryPlay(event('vertical',frame*15,Math.PI/2));
   adapter.update(.05);
   assert.equal(adapter.stats().grounds,26,'兩道雷幕各十二根電柱加一片地板');
   assert.equal(adapter.stats().played,26,'逐拍更新不得重建 loop');
  }
  assert.equal(log.nodes.filter(n=>n.tag==='fx').length,0,'電柱不可留在場景透視網格');
  const authored=presets[0].layers.find(l=>l.id==='col-a');
  const columns=billboard.nodes.filter(n=>n.spec.assetUrl.endsWith(authored.assetId));
  const positions=columns.slice(0,12).map(n=>n.transforms.at(-1).x).sort((a,b)=>a-b);
  assert.equal(positions.length,12,'長雷幕需要十二根電柱');
  for(let i=1;i<positions.length;i++) assert.ok(positions[i]-positions[i-1]<=100+1e-6,'柱腳間距不可超過100像素');
  const node=columns[0];
  const transform=node.transforms.at(-1);
  assert.ok(Math.abs(transform.scaleX-authored.scale.x)<1e-6);
  assert.ok(Math.abs(transform.scaleY-authored.scale.y)<1e-6,'柱高不可被地面厚度壓縮');
  assert.equal(transform.rotation,0,'垂直地面雷幕不應讓電柱横躺');
  adapter.update(1);
  assert.equal(adapter.stats().grounds,0);
  assert.equal(adapter.stats().fx.activeEffects,0);
  assert.equal(adapter.stats().zone.activeEffects,0);
  assert(billboard.nodes.every(n=>!n.visible),'停送後循環電柱必須全數隱藏回收');
  adapter.tryPlay(event('next',0,0));adapter.update(.01);adapter.clearFields();
  assert.equal(adapter.stats().grounds,0);
  assert(billboard.nodes.every(n=>!n.visible),'死亡／清場同步移除電柱');
 }
});

/* 2026-10-22：落地特效的坑痕（impact-ground-*）會被拆成地板／爆炸兩份。原本那份的
   deformation 點名的圖層拆開後各剩一部分，點到不在自己這份的圖層會讓 Core 判不合法，
   整個 boot 失敗＝全場退回舊畫法。 */
test('落地特效拆成地板／爆炸兩份時，deformation 只留各自擁有的圖層', () => {
  const flat = (id) => ({ id, type: 'sprite', assetId: id + '.png', zIndex: 0, scale: { x: 1, y: 1 }, perspective: false });
  const preset = {
    schemaVersion: 1, id: 'split-with-deform', duration: 1, loop: false,
    layers: [flat('impact-ground-crater'), flat('ground-fork-0'), flat('ground-fork-1')],
    deformation: { axis: 'x', start: -100, end: 100, amplitude: 5, widthJitter: 0.05, mirror: true,
      layers: ['ground-fork-0', 'ground-fork-1'] }
  };
  assert.doesNotThrow(() => makeAdapter([preset]));
  const { adapter } = makeAdapter([preset]);
  // 本體＋地板＋爆炸三份都註冊成功
  assert.ok(adapter.has('split-with-deform-impact-ground'));
  assert.ok(adapter.has('split-with-deform-impact-burst'));
});
