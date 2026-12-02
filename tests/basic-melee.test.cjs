const test = require('node:test');
const { readExpanded } = require('./helpers/str-expand.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const combat = readExpanded('js/combat.js');
const renderer = readExpanded('js/battle-renderer.js');
function fn(src, name) {
  const start = src.indexOf('function ' + name + '(');
  const open = src.indexOf('{', start);
  let depth = 1, end = open + 1;
  for (; depth; end++) { if (src[end] === '{') depth++; if (src[end] === '}') depth--; }
  return src.slice(start, end);
}
/* 斜俯視投影：面向用世界向量，畫面縱向差要除以壓縮比（見 battle-renderer 的 GROUND_Y_SCALE） */
function groundScale() { return 'var GROUND_Y_SCALE = ' + /var GROUND_Y_SCALE = ([0-9.]+);/.exec(renderer)[1] + ';'; }
function loadAttack() {
  const events = [], floats = [];
  const st = { aspd: 4, passives: {}, comboHits: 2, lifesteal: 0, manaSteal: 0 };
  const c = { Math, BASIC_DAMAGE_FLOAT_GROUP_SEQ: 0, getStats: () => st,
    playerAtkCfg: () => ({}), monsterDefCfg: () => ({}), slowFactor: () => 0.5,
    buffVal: () => 100, potentialVelocityFactor: () => 1,
    legendaryAttackSpeedMultiplier: () => 1, skill2AspdFactor: () => 2,
    playCombatVfx: e => events.push(e), vfxCombatRoles: () => ({attack:'slash-phys',hit:'hit-phys'}),
    enemyEventFloatTarget: m => m.floatSel, playerEventFloatTarget: () => 'pv-float',
    floatEnemyEvent: (...args) => floats.push(args), fmt: String,
    combatDamageFloatClass: () => 'dmg', trackDps() {}, recordRunDamage() {}, blog() {},
    lifestealHealAmount: () => 0, rollComboHits: () => 2,
    resolveHit(p,m) { m.hp -= 100; return {dmg:100, procs:[], killed:m.hp<=0}; }
  };
  vm.createContext(c);
  for (const n of ['basicDamageFloatGroupClass','playerBasicAttackRate','doPlayerAttack']) vm.runInContext(fn(combat,n),c);
  return {c,events,floats};
}
function loadVisual({handled=true,runtime}={}) {
  let clock=0,wall=0,hidden=false,paused=false;
  const animations=[],turns=[],presets=[],impacts=[],reactions=[],sounds=[];
  const c={BASIC_HIT_DELAY_MS:Number(/var BASIC_HIT_DELAY_MS = (\d+)/.exec(renderer)[1]),
    POS_BUFFER_MS:240,LATER_CAP:1500,LATER_FLOAT_MAX_LATE_MS:500,MAX_PENDING_VFX:256,
    Math,console,isFinite,nowMs:()=>clock,wallNow:()=>wall,
    S:{ready:true,player:{root:{x:0,y:0}},entities:{enemy:{root:{x:-50,y:0},state:'alive'}},lastPos:{},
      later:{q:[],ran:0,dropped:0,droppedFloat:0,maxLateMs:0},fx:[],pendingVfx:[],
      vfxrt:runtime||{tryPlay(spec){presets.push([clock,spec.variant]);return handled;},clear(){}}},
    areaRect:()=>null,documentHidden:()=>hidden,screenPosOf:()=>({x:-50,y:0}),
    posOf:id=>c.S.entities[id].root,
    turnToward:(ent,dx,dy,sticky)=>turns.push([dx,dy,sticky]),
    playerAttackAnim:(...args)=>{animations.push([clock,...args]);return 120;},
    spawnImpact:(x,y,spec)=>impacts.push([clock,x,y,spec.variant]),
    hitReact:id=>reactions.push([clock,id]),sweepOrphanFxNodes(){},
    Sfx:{playGroup:(...args)=>sounds.push(args)}};
  vm.createContext(c);
  const names=['screenToGroundY','canvasActorId','normalizeTowerVfxIds','shouldAnimatePlayer',
    'vfxTargetsLive','fxGate','laterFrame','laterShed','laterDrain','queueBasicHit',
    'deferVfxUntilReady','flushPendingVfx','clearAllFx','onVfx'];
  vm.runInContext(groundScale()+names.map(n=>fn(renderer,n)).join(';'),c);
  return {c,animations,turns,presets,impacts,reactions,sounds,
    advance(ms){wall+=ms;if(!paused)clock+=ms;c.laterDrain(1000);},
    hide(value){hidden=value;},pause(value){paused=value;}};
}
function melee(variant='melee',extra={}) {
  return {_buffered:true,fxKind:'slash',cat:'basic',variant,targets:['enemy'],dur:0.125,...extra};
}
test('近戰普攻立即傷害、零飛行，連擊延遲與浮字同步且攻速週期共用', () => {
  const {c,events,floats}=loadAttack();
  const m={hp:10000,floatSel:'mv-float-1'};
  c.doPlayerAttack({hp:1000},m,m.floatSel);
  assert.equal(m.hp,9700);
  assert.equal(events.length,3);
  assert.deepEqual(events.map(e=>e.variant),['melee','melee-extra','melee-extra']);
  assert.ok(events.every(e=>e.fxKind==='slash' && e.travelMs[0]===0 && e.dur===0.125));
  const runtime=require('../js/vfx-runtime.js');
  assert.ok(events.every(e=>runtime.primaryRoleOf(e,e.vfx)==='hit'));
  assert.deepEqual(events.map(e=>e.delayMs),[0,130,260]);
  assert.deepEqual(floats.map(e=>e[5]),[0,130,260]);
  assert.ok(floats.every(e=>e[3].includes('damage-group-basic-1')));
  c.doPlayerAttack({hp:1000},m,m.floatSel);
  assert.ok(floats[3][3].includes('damage-group-basic-2'));
});
test('Preset 接手仍播放主普攻，追加連擊不重播，面向目標', () => {
  const h=loadVisual(),{c,animations,turns,presets}=h;
  for(const variant of ['melee','melee-extra']) c.onVfx(melee(variant));
  /* 神鑄【天罰】的落雷也是 basic、跟主普攻同一刻到：帶動的話同一刀會換成另一招而且不加速 */
  c.onVfx({_buffered:true,fxKind:'rain',cat:'basic',variant:'smite',targets:['enemy'],dur:0.4});
  assert.deepEqual(presets,[[0,'smite']],'普攻紅色受擊尚未播放，天罰沿原時序');
  assert.deepEqual(animations,[[0,'melee','enemy',0.125]]);
  assert.deepEqual(h.sounds,[['basicHit',120,'ally']],'原命中音依動作關鍵格排程');
  h.advance(349);
  assert.equal(presets.length,1);
  h.advance(1);
  assert.deepEqual(presets,[[0,'smite'],[350,'melee'],[350,'melee-extra']]);
  h.advance(1000);
  assert.equal(presets.length,3);
  assert.equal(animations.length,1,'待播受擊不重新觸發角色動作');
  assert.equal(c.S.player.facing,-1);
  /* 8 方向素材：精準面向目標（不帶遲滯），在出手動作之前轉好 */
  assert.deepEqual(turns,[[-50,0,false]]);
});

test('真普攻事件：傷害仍立即結算，受擊延後350ms且保留連擊130ms與位置緩衝',()=>{
  const {c:sim,events,floats}=loadAttack(),m={hp:10000,floatSel:'enemy'};
  sim.doPlayerAttack({hp:1000},m,m.floatSel);
  assert.equal(m.hp,9700);
  assert.deepEqual(floats.map(e=>e[5]),[0,130,260]);
  const h=loadVisual();events.forEach(e=>h.c.onVfx(e));
  for(const delta of [239,1,129,1,129,1,89])h.advance(delta);
  assert.deepEqual(h.animations,[[240,'melee','enemy',0.125]]);
  assert.equal(h.presets.length,0);
  h.advance(1);h.advance(130);h.advance(130);
  assert.deepEqual(h.presets,[[590,'melee'],[720,'melee-extra'],[850,'melee-extra']]);
  assert.equal(h.c.S.later.q.length,0);
});

test('舊畫法與Preset共用350ms；到期才取目標新位置，技能特效不額外等待',()=>{
  const h=loadVisual({handled:false});h.c.onVfx(melee());
  h.advance(349);assert.equal(h.impacts.length,0);assert.equal(h.presets.length,0);
  h.c.S.entities.enemy.root={x:75,y:12};h.advance(1);
  assert.deepEqual(h.impacts,[[350,75,12,'melee']]);
  assert.deepEqual(h.reactions,[[350,'enemy']]);
  const skill=loadVisual();skill.c.onVfx({...melee(),cat:'phys',variant:'cleave'});
  assert.deepEqual(skill.presets,[[0,'cleave']]);assert.equal(skill.c.S.later.q.length,0);
});

test('等待期間隱藏／停止／目標離場或清場不補播，垂死敵人保留致死受擊',()=>{
  for(const mode of ['hidden','stopped','gone','removed','clear']) {
    const h=loadVisual();h.c.onVfx(melee());h.advance(100);
    if(mode==='hidden')h.hide(true);
    if(mode==='stopped')h.c.S.ready=false;
    if(mode==='gone')h.c.S.entities.enemy.state='gone';
    if(mode==='removed'){delete h.c.S.entities.enemy;h.c.S.lastPos.enemy={x:1,y:2};}
    if(mode==='clear')h.c.clearAllFx();
    h.advance(250);assert.equal(h.presets.length,0,mode);
    h.hide(false);h.c.S.ready=true;h.c.S.entities.enemy={root:{x:0,y:0},state:'alive'};
    h.advance(1000);assert.equal(h.presets.length,0,mode+'不得回補舊事件');
  }
  const h=loadVisual();h.c.onVfx(melee());h.c.S.entities.enemy.state='dying';
  h.advance(350);assert.deepEqual(h.presets,[[350,'melee']]);
  const scene=loadVisual();scene.c.onVfx(melee());scene.advance(100);scene.c.clearAllFx();
  scene.c.onVfx(melee());scene.advance(250);assert.equal(scene.presets.length,0);
  scene.advance(100);assert.deepEqual(scene.presets,[[450,'melee']],'同ID新場次不繼承舊受擊');
});

test('受擊等待沿遊戲時鐘暫停，冷載入重送不重播角色或再多延後一次',()=>{
  const h=loadVisual();h.c.onVfx(melee());h.advance(200);h.pause(true);h.advance(10000);
  assert.equal(h.presets.length,0);h.pause(false);h.advance(150);
  assert.deepEqual(h.presets,[[350,'melee']]);
  const cold=loadVisual();cold.c.S.vfxLoading=true;cold.c.onVfx(melee());cold.advance(50);
  assert.equal(cold.animations.length,0);cold.c.S.vfxLoading=false;cold.c.flushPendingVfx();
  assert.deepEqual(cold.animations,[[50,'melee','enemy',0.075]]);
  cold.c.flushPendingVfx();cold.advance(349);assert.equal(cold.presets.length,0);
  cold.advance(1);assert.deepEqual(cold.presets,[[400,'melee']]);assert.equal(cold.animations.length,1);
});

test('正式紅色Preset於350ms後進入Runtime並正常回收',()=>{
  const Core=require('../js/vfx-core.js'),Runtime=require('../js/vfx-runtime.js');
  const preset=require('../vfx/presets/hit-basic-irregular.json');
  const rt=Runtime.create({core:Core,resolver:{resolve:id=>id,has:()=>true},
    fxBackend:{createNode:()=>({}),updateNode(){},destroyNode(){},destroy(){}},
    ctx:{playerPos:()=>({x:0,y:0}),posOf:()=>({x:30,y:20})}});
  try {
    rt.registerPresets([preset]);
    const h=loadVisual({runtime:rt});h.c.onVfx(melee('melee',{vfx:{hit:preset.id},travelMs:[0]}));
    h.advance(349);assert.equal(rt.stats().fx.activeEffects,0);
    h.advance(1);assert.equal(rt.stats().fx.activeEffects,1);
    rt.update(3);assert.equal(rt.stats().fx.activeEffects,0);
    assert.equal(h.animations.length,1);
  } finally {rt.destroy();}
});
test('普攻三招隨機、不連續兩下同一招、隨高攻速加快；施法不被普攻插隊；死亡不播放動作', () => {
  /* 2026-09-22 主角換成騎士：普攻 Melee／Melee2＋借用特殊攻擊 1 的 attack3，隨機混著出（使用者要求）；
     施法用 Special1。多方向素材從 first 開始播，加速倍率要用「實際會播的幀數」算，不能用整條 frames。 */
  const manifest=JSON.parse(fs.readFileSync('images/sprites/knight/knight.json','utf8'));
  const anims={};
  for (const [k,a] of Object.entries(manifest.anims)) {
    if (a.frames) anims[k]=new Array(a.frames-(a.first||0)).fill(0);
  }
  for (const [k,a] of Object.entries(manifest.anims)) {
    const src=a.from&&manifest.anims[a.from];
    if (src) anims[k]=new Array(src.frames-Math.max(a.first||0,src.first||0)).fill(0);
  }
  assert.deepEqual(['attack1','attack2','attack3'].map(n=>!!anims[n]),[true,true,true]);
  const p={sheetName:'player',body:{animationSpeed:1},dead:false,curAnim:'idle'};
  const played=[];
  let seed=7;
  const rnd=()=>{ seed=(seed*1103515245+12345)%2147483648; return seed/2147483648; };
  const c={Math:Object.assign(Object.create(Math),{random:rnd}),S:{player:p,sheets:{player:{manifest,anims}}},
    playAnim(ent,name){played.push(name);ent.curAnim=name;p.body.animationSpeed=1;}};
  vm.createContext(c);
  vm.runInContext(fn(renderer,'playerAttackAnimNames')+';'+fn(renderer,'playerAttackAnim'),c);
  const natural=name=>anims[name].length/manifest.anims[name].fps*1000;
  for (let i=0;i<300;i++) {
    p.curAnim='idle';
    c.playerAttackAnim('melee','enemy',0.125);
    const name=played[played.length-1];
    assert.ok(Math.abs(p.body.animationSpeed-natural(name)/125)<1e-9,'攻速週期比動作短：整段加速塞進一次普攻（'+name+'）');
  }
  const count={};
  played.forEach(n=>{ count[n]=(count[n]||0)+1; });
  assert.deepEqual(Object.keys(count).sort(),['attack1','attack2','attack3'],'三招都會出');
  Object.values(count).forEach(n=>assert.ok(n>60,'三招出現次數差不多：'+JSON.stringify(count)));
  for (let i=1;i<played.length;i++) assert.notEqual(played[i],played[i-1],'不連續兩下同一招（第 '+i+' 下）');
  /* 固定輪流（1→2→3→1…）永遠不會出現「A、B、A」；隨機會 */
  assert.ok(played.some((n,i)=>i>=2&&n===played[i-2]),'不是固定輪流');
  p.curAnim='idle';
  c.playerAttackAnim('melee','enemy',2);
  assert.equal(p.body.animationSpeed,1,'週期比動作長：照原速');
  const before=played.length;
  c.playerAttackAnim('cast');
  assert.equal(played[before],'cast');
  c.playerAttackAnim('melee','enemy',0.125);
  assert.equal(played.length,before+1,'施法動作播完之前普攻不插隊');
  p.curAnim='idle'; p.dead=true;
  c.playerAttackAnim('melee','enemy',0.125);
  assert.equal(played.length,before+1,'死亡不播放動作');
});
