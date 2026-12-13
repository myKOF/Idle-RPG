const test=require('node:test'),assert=require('node:assert/strict');const {createEngine}=require('../scripts/sim/engine');
test('火鳳遼原主殞石保留殞石外觀與落地爆點，伴生火球獨立讀超神外觀',()=>{
  const c=createEngine({seed:42}).boot(null).ctx;
  c.G.player.level=1000;c.G.tower.highest=999;/* 超神有塔層解鎖門檻 */c.G.player.loadout=['sg:fireball'];
  c.G.player.skills2.levels.fireball=Array(7).fill(10);
  c.G.player.skills2.ult={fireball:{pick:c.sgUltIndexOfId('fireball','phoenixPrairie'),lv:10}};
  c.initFieldPlayer();c.gmArenaSpawn(1,'elite',1000000);
  const p=c.FIELD.player,m=c.FIELD.monsters[0];m.pos={x:10,y:0};m._enterCd=0;p.mp=1e9;
  const events=[];c.playCombatVfx=s=>events.push(s);const hp=m.hp;
  c.castSkill2(p,[m],'fireball','mv-float');
  const launches=events.filter(s=>s.variant==='meteor');
  const g=c.SKILLS2.fireball,ph=g.ult.find(u=>u.id==='phoenixPrairie'),ult=c.sgUlt('fireball','phoenixPrairie');
  assert.equal(launches.length,g.tiers[6].fx.count+Math.floor(c.sgUltVal(ult,'count')),'第七階顆數＋天火流星追加（讀表）');
  assert.ok(launches.every(s=>s.vfx.projectile==='proj-meteor-inferno'&&s.hit===false));
  assert.equal(m.hp,hp);
  c.GT=c.SKILL2_RT.meteors[0].at;c.sgTickMeteors({});
  assert.equal(events.find(s=>s.variant==='meteor-impact-burst').vfx.hit,'burst-meteor-inferno');
  const balls=events.filter(s=>s.variant==='fireball-small');
  // 伴生火球讀超神外觀（飛彈＋受擊），與火球爆裂分裂的小火球分開；數量讀表
  const phoenixBalls=balls.filter(s=>s.vfx.projectile===ph.vfx.projectile&&s.vfx.hit===ph.vfx.hit);
  assert.equal(phoenixBalls.length,c.sgUltVal(ult,'balls'));assert.ok(balls.every(s=>s.vfx.projectile));
  assert.ok(m.hp<hp);
  const queued=c.SKILL2_RT.meteors.filter(s=>s.vfxUlt==='phoenixPrairie');
  assert.equal(queued.length,c.sgUltVal(ult,'balls'));
  c.GT=queued[0].at;c.sgTickMeteors({});
  assert.equal(events.find(s=>s.variant==='fire-explosion').vfx.hit,ph.vfx.hit);
});
test('殞石起飛不播攻擊爆炸或受擊，落地才傷害與爆點；擊殺保留特效目標',()=>{const c=createEngine({seed:42}).boot(null).ctx;c.G.player.level=1000;c.G.player.loadout=['sg:fireball'];c.G.player.skills2.levels.fireball=Array(7).fill(10);c.initFieldPlayer();c.gmArenaSpawn(1,'elite',1000000);const p=c.FIELD.player,m=c.FIELD.monsters[0];m.pos={x:10,y:0};m._enterCd=0;p.mp=1e9;const events=[];c.playCombatVfx=s=>events.push(s);const hp=m.hp;c.castSkill2(p,[m],'fireball','mv-float');const launches=events.filter(s=>s.variant==='meteor');assert.ok(launches.length);assert.ok(launches.every(s=>s.hit===false&&!s.vfx.attack&&!s.vfx.hit&&s.vfx.projectile));assert.equal(m.hp,hp);const at=c.SKILL2_RT.meteors[0].at;c.GT=at-0.001;c.sgTickMeteors({});assert.equal(m.hp,hp);assert.equal(events.filter(s=>s.variant==='meteor-impact-burst').length,0);m.hp=1;c.chance=x=>x>0;c.GT=at;c.sgTickMeteors({});assert.equal(m.hp,0);const impact=events.find(s=>s.variant==='meteor-impact-burst');assert.ok(impact);assert.equal(impact.vfx.hit,'burst-meteor-inferno');assert.ok(impact.targets.length&&impact.preserveDeadTargets);});
test('殞石落地時目標已死，仍依落點範圍送落地特效（地裂不缺）',()=>{
  const c=createEngine({seed:42}).boot(null).ctx;
  c.G.player.level=1000;c.G.player.loadout=['sg:fireball'];
  c.G.player.skills2.levels.fireball=Array(7).fill(10);
  c.initFieldPlayer();c.gmArenaSpawn(1,'elite',1000000);
  const p=c.FIELD.player,m=c.FIELD.monsters[0];m.pos={x:10,y:0};m._enterCd=0;p.mp=1e9;
  const events=[];c.playCombatVfx=s=>events.push(s);
  c.castSkill2(p,[m],'fireball','mv-float');
  const queued=c.SKILL2_RT.meteors.filter(s=>s.variant==='meteor-impact');
  assert.ok(queued.length>=2);
  m.hp=0;
  c.GT=Math.max(...queued.map(s=>s.at));c.sgTickMeteors({});
  const impacts=events.filter(s=>s.variant==='meteor-impact-burst');
  assert.equal(impacts.length,queued.length);
  assert.ok(impacts.every(s=>s.vfx.hit==='burst-meteor-inferno'&&s.area&&s.area.r>0&&s.targets.length===0));
});
test('隕石坑：落地後 4 秒內每 0.5 秒對坑上敵人打一次，坑外不受傷；火／雷各用自己的屬性',()=>{
  const c=createEngine({seed:42}).boot(null).ctx;
  c.G.player.level=1000;c.G.player.loadout=['sg:fireball'];
  c.G.player.skills2.levels.fireball=Array(7).fill(10);
  c.initFieldPlayer();c.gmArenaSpawn(2,'elite',1000000);
  const p=c.FIELD.player,[a,b]=c.FIELD.monsters;a.pos={x:10,y:0};a._enterCd=0;b.pos={x:900,y:900};b._enterCd=0;p.mp=1e9;
  a.hp=a.maxHp=1e15;b.hp=b.maxHp=1e15;
  const events=[];c.playCombatVfx=s=>events.push(s);
  c.castSkill2(p,[a],'fireball','mv-float');
  const queued=c.SKILL2_RT.meteors.filter(s=>s.variant==='meteor-impact');
  c.GT=queued[0].at;c.sgTickMeteors({});
  const craters=c.SKILL2_RT.grounds.filter(f=>f.kind==='meteorcrater');
  assert.ok(craters.length>=1);
  assert.ok(craters.every(f=>f.hitElem==='fire'&&f.hits===8&&f.gap===0.5&&f.radius>0));
  const ctx={getEnemies:()=>[a,b]};
  const hpA=a.hp,hpB=b.hp,start=c.GT;
  events.length=0;
  c.GT=start+0.49;c.sgTickGrounds(.49,ctx);assert.equal(a.hp,hpA);
  c.GT=start+0.5;c.sgTickGrounds(.01,ctx);assert.ok(a.hp<hpA);assert.equal(b.hp,hpB);
  assert.equal(events.filter(s=>s.fxKind==='aura').length,0);   // 坑痕由落地 Preset 自己播，不再補特效
  let t=start+0.5;for(let i=2;i<=8;i++){t=start+i*0.5;c.GT=t;c.sgTickGrounds(.5,ctx);}
  const afterLife=c.SKILL2_RT.grounds.filter(f=>f.kind==='meteorcrater').length;
  assert.equal(afterLife,0);
});
test('受擊特效單獨填入火雷隕石外觀時不會生成傷害坑',()=>{
  const c=createEngine({seed:42}).boot(null).ctx;
  c.initFieldPlayer();c.gmArenaSpawn(1,'elite',1000000);
  const p=c.FIELD.player,m=c.FIELD.monsters[0];m.pos={x:10,y:0};m._enterCd=0;m.hp=m.maxHp=1e15;
  c.playCombatVfx=()=>{};c.GT=1;
  for(const hit of ['hit-thunderfall-impact','burst-meteor-inferno','hit-fire']){
    const out={killed:false,dmg:0,crit:false};
    c.sgQueueMeteor(p,c.getStats(),1000,m,[m],150,null,'mv-float',out,1,{gid:'stormbarrier',vfxRoles:{hit}});
    c.sgTickMeteors({});
    assert.equal(c.SKILL2_RT.grounds.filter(f=>f.kind==='meteorcrater').length,0);
  }
});

test('熔岩坑由技能參數和觸發地板決定，替換本體受擊不改傷害',()=>{
  const c=createEngine({seed:42}).boot(null).ctx;
  c.G.player.level=1000;c.G.player.loadout=['sg:fireball'];
  c.G.player.skills2.levels.fireball=Array(7).fill(10);
  c.initFieldPlayer();c.gmArenaSpawn(1,'elite',1000000);
  const p=c.FIELD.player,m=c.FIELD.monsters[0];m.pos={x:10,y:0};m._enterCd=0;p.mp=1e9;
  const tier=c.SKILLS2.fireball.tiers[6];
  // 說明帶出表定坑參數（措辭由使用者調整，只驗數值有進說明）
  const fx0=tier.fx;assert.match(c.describeSkill2Tier('fireball',6,10),new RegExp(`持續 ${fx0.craterSec} 秒.*每 ${fx0.craterGap} 秒.*${fx0.craterPct}%`));
  Object.assign(tier.fx,{craterPct:40,craterGap:0.25,craterSec:1.1});
  tier.vfx.hit='hit-fire';
  const events=[];c.playCombatVfx=s=>events.push(s);
  c.castSkill2(p,[m],'fireball','mv-float');
  const meteor=c.SKILL2_RT.meteors[0];
  c.GT=meteor.at;c.sgTickMeteors({});
  const crater=c.SKILL2_RT.grounds.find(f=>f.kind==='meteorcrater');
  const floor=events.find(e=>e.variant==='meteor-crater');
  const burst=events.find(e=>e.variant==='meteor-impact-burst');
  assert.equal(crater.dmgVal,meteor.dmgVal*40/100);
  assert.equal(crater.hits,4);
  assert.equal(crater.gap,0.25);
  assert.equal(floor.dur,1.1);
  assert.equal(floor.area.r,crater.radius);
  assert.equal(floor.vfx.ground,'burst-meteor-inferno');
  assert.equal(floor.vfx.hit,undefined);
  assert.equal(burst.vfx.hit,'hit-fire');
  assert.match(c.describeSkill2Tier('fireball',6,10),/持續 1\.1 秒.*每 0\.25 秒.*40%/);

  c.SKILL2_RT.grounds.length=0;
  c.SKILL2_RT.meteors.length=0;
  tier.triggerVfx.ground='';
  events.length=0;
  c.sgQueueMeteor(p,meteor.st,meteor.dmgVal,m,[m],meteor.radius,null,'mv-float',
    {dmg:0},c.GT,{crater:meteor.crater,fixedPos:meteor.fixedPos,vfxTier:7,vfxBase:true});
  c.sgTickMeteors({});
  assert.ok(c.SKILL2_RT.grounds.some(f=>f.kind==='meteorcrater'));
  assert.deepEqual(Object.keys(events.find(e=>e.variant==='meteor-crater').vfx),[]);
});

test('雷隕天落與雷隕天地碎各讀自己坑傷，保留落點提示與本體命中',()=>{
  const c=createEngine({seed:42}).boot(null).ctx;
  c.initFieldPlayer();c.gmArenaSpawn(1,'elite',1000000);
  const p=c.FIELD.player,m=c.FIELD.monsters[0];m.pos={x:10,y:0};m._enterCd=0;m.hp=m.maxHp=1e15;
  const g=c.SKILLS2.thunderorb, tier=g.tiers[6], def=g.ult.find(u=>u.id==='thunderfallShatter');
  const st=c.getStats(), lvs=Array(7).fill(1);
  const events=[];c.playCombatVfx=e=>events.push(e);
  for(const selected of [null,{id:def.id,def,lv:1}]){
    c.SKILL2_RT.grounds.length=0;events.length=0;
    const spec=c.sgThunderfallSpec(g,st,lvs,{},selected,1,null), cfx=(selected?def:tier).fx;   // 各讀自己那一列的坑參數
    assert.equal(spec.crater.pct,cfx.craterPct);assert.equal(spec.crater.gap,cfx.craterGap);assert.equal(spec.crater.sec,cfx.craterSec);
    c.sgDropThunderfall(p,st,spec,1,[m],m,'mv-float',{dmg:0});
    assert.equal(events[0].vfx.ground,'mark-blue');
    c.GT=c.SKILL2_RT.meteors[0].at;c.sgTickMeteors({});
    const ground=c.SKILL2_RT.grounds.find(f=>f.kind==='meteorcrater');
    assert.equal(ground.hitElem,'lightning');assert.ok(Math.abs(ground.dmgVal-spec.dmgVal*cfx.craterPct/100)<1e-9,'坑傷＝雷隕石 × craterPct%');
    assert.equal(ground.radius,spec.radius);assert.equal(ground.hits,Math.floor(cfx.craterSec/cfx.craterGap+1e-9));
    assert.equal(events.find(e=>e.variant==='meteor-impact-burst').vfx.hit,tier.triggerVfx.hit);
    const crater=events.find(e=>e.variant==='meteor-crater');
    assert.equal(crater.vfx.ground,(selected?def:tier).triggerVfx.ground);assert.equal(crater.dur,cfx.craterSec);
  }
  Object.assign(def.fx,{craterPct:40,craterGap:.25,craterSec:2});
  const ultSpec=c.sgThunderfallSpec(g,st,lvs,{}, {id:def.id,def,lv:1},1,null);
  const baseSpec=c.sgThunderfallSpec(g,st,lvs,{},null,1,null);
  assert.equal(ultSpec.crater.pct,40);assert.equal(ultSpec.crater.gap,.25);assert.equal(ultSpec.crater.sec,2);
  assert.equal(baseSpec.crater.pct,tier.fx.craterPct);assert.equal(baseSpec.crater.gap,tier.fx.craterGap);assert.equal(baseSpec.crater.sec,tier.fx.craterSec);
  assert.notEqual(c.sgVfxRoles('thunderorb',{vfxTier:4,vfxBase:true}).ground,'mark-blue');
});

test('天穹崩裂的火雷坑共用本超神設定，巨大風刃維持無坑',()=>{
  const c=createEngine({seed:42}).boot(null).ctx;
  c.G.player.level=2000;c.G.tower={highest:999999};c.G.player.loadout=['sg:stormbarrier'];
  c.G.player.skills2.levels.stormbarrier=Array(7).fill(10);
  c.G.player.skills2.ult={stormbarrier:{pick:c.sgUltIndexOfId('stormbarrier','skyfallStars'),lv:1}};
  c.initFieldPlayer();c.gmArenaSpawn(1,'elite',1000000);
  const p=c.FIELD.player,m=c.FIELD.monsters[0];p.mp=1e9;m.pos={x:10,y:0};m._enterCd=0;m.hp=m.maxHp=1e15;
  const u=c.sgUlt('stormbarrier','skyfallStars');assert.ok(u);
  const row=JSON.parse(require('./helpers/skill-table.cjs').row('stormbarrier','skyfallStars')['效果參數(JSON)']);   // 坑參數與表一致
  assert.equal(u.def.fx.craterPct,row.craterPct);assert.equal(u.def.fx.craterGap,row.craterGap);assert.equal(u.def.fx.craterSec,row.craterSec);
  Object.assign(u.def.fx,{craterPct:35,craterGap:.4,craterSec:2});
  const events=[];c.playCombatVfx=e=>events.push(e);
  const ctx={pEnt:p,getEnemies:()=>[m],floatSel:'mv-float'};
  for(const [kind,ground,marker] of [['thunder','hit-thunderfall-impact','mark-blue'],
      ['fire','burst-meteor-inferno','mark-red'],['blade',null,'mark-green']]){
    c.SKILL2_RT.grounds.length=0;c.SKILL2_RT.meteors.length=0;events.length=0;
    const rolls=[.999,0,0,['blade','thunder','fire'].indexOf(kind)/3+.01];
    c.Math.random=()=>rolls.shift()??0;
    c.SKILL2_RT.skyfallAt=c.GT=1;c.sgTickSkyfallStars(ctx,.05);
    const rain=events.find(e=>e.fxKind==='rain');assert.equal(rain.vfx.ground,marker);
    const meteor=c.SKILL2_RT.meteors[0];c.GT=meteor.at;c.sgTickMeteors(ctx);
    const crater=events.find(e=>e.variant==='meteor-crater');
    if(ground){
      assert.equal(crater.vfx.ground,ground);assert.equal(crater.dur,2);assert.equal(crater.area.r,meteor.radius);
      const field=c.SKILL2_RT.grounds.find(f=>f.kind==='meteorcrater');
      assert.equal(field.dmgVal,meteor.dmgVal*35/100);assert.equal(field.gap,.4);assert.equal(field.hits,5);
      assert.equal(field.hitElem,kind==='thunder'?'lightning':'fire');
    }else assert.equal(crater,undefined);
  }
});
