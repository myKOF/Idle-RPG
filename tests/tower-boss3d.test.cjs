'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const cfg=require('../tools/config_tables.cjs');
const data=fs.readFileSync(require.resolve('../js/data.js'),'utf8');
const bosses=cfg.evalLiteral(cfg.extractLiteral(data,'BOSS_LIST').literal);

test('each Skeleton King model uses its material-specific portrait', () => {
  for (const [floor, suffix] of [[1, ''], [18, '_lv2'], [35, '_lv3']]) {
    const boss = bosses[floor - 1];
    const portrait = `sprites/boss/boss_skeleton_king${suffix}.png`;
    assert.equal(boss.model3d.file, `images/models/npc3d/boss1${suffix}.glb`);
    assert.equal(boss.img, portrait, `tower floor ${floor}`);
    assert.ok(fs.existsSync(`${__dirname}/../images/${portrait}`), portrait);
  }
});

test('first tower boss becomes Skeleton King without changing stats; floor 11 is the axe demon (17 bosses × 3 materials)',()=>{
  const stats={level:5,hp:1234,atk:45,def:23,mdef:15,aspd:.8,dodge:4,hit:95,xp:12};
  const context={BOSS_LIST:bosses,STR:(_id,floor,name)=>floor+' '+name,bossStatsFor:()=>stats,
    towerBossDefFor:f=>bosses[(f-1)%bosses.length],
    npcCombatProfile:(bd)=>({aspd:bd.atkSpeed,runSpeed:0,atkRange:0,sightRange:50}),ELEMENTS:['fire']};
  vm.runInNewContext(fs.readFileSync(require.resolve('../js/tower.js'),'utf8'),context);
  const boss=context.makeBoss(1);
  assert.match(boss.name,/骷髏王/);
  assert.equal(boss.npcId,'tower_boss_1');
  assert.equal(boss.model3d.file,'images/models/npc3d/boss1.glb');
  assert.equal(boss.maxHp,stats.hp);assert.equal(boss.atk,stats.atk);assert.equal(boss.aspd,bosses[0].atkSpeed);
  assert.equal(context.makeBoss(2).model3d.file,'images/models/npc3d/boss2.glb');
  assert.equal(context.makeBoss(2).maxHp,stats.hp);
  assert.equal(context.makeBoss(2).aspd,bosses[1].atkSpeed);
  const third=context.makeBoss(3);
  assert.equal(third.model3d.file,'images/models/npc3d/boss3.glb');
  assert.equal(third.model3d.clips.walk,'Walk');
  assert.equal(third.model3d.clips.attack1,'Attack1');
  assert.equal(third.model3d.clips.die,'Die');
  assert.equal(third.name,'3 '+bosses[2].name,'名稱讀表（使用者會在 NPC 表改名）');
  assert.equal(third.maxHp,stats.hp);assert.equal(third.aspd,bosses[2].atkSpeed);
  /* 17 隻 BOSS × 3 套材質（2026-12-16）：第 s 套的第 k 隻在第 (s−1)×17＋k 列（第 3 套排到第 16 隻，共 50 列），
     51／101 層起沿用 1～50 列的外觀；第 1～15 隻有 3D 模型（boss{k}.glb／_lv2／_lv3）；第 16 隻有第 1、2 套（boss16.glb／_lv2，2026-12-18），第 3 套與第 17 隻仍是 2D 暫用 */
  const clips={idle:'Walk',walk:'Walk',attack1:'Attack1',attack2:'Attack2',attack3:'Attack3',die:'Die'};
  for(let s=1;s<=3;s++)for(let k=1;k<=17;k++){
    const row=(s-1)*17+k;
    if(row>50)continue;
    for(const f of [row,row+50,row+100]){
      const b=context.makeBoss(f);
      assert.equal(b.npcId,'tower_boss_'+row,'floor '+f);
      assert.equal(b.aspd,bosses[row-1].atkSpeed,'stats follow the table row');
      if(k>16||(k===16&&s>2)){assert.equal(b.model3d,null,'boss '+k+' set '+s+' is still a 2D placeholder (floor '+f+')');continue;}
      assert.equal(b.model3d.file,'images/models/npc3d/boss'+k+(s===1?'':'_lv'+s)+'.glb','floor '+f);
      assert.deepEqual(b.model3d.clips,clips,'floor '+f);
    }
  }
  for(const [floor,name] of [[12,'冥府死神'],[29,'腐朽死神'],[46,'血袍死神'],[13,'骸骨巫妖'],[30,'霜骨巫妖'],[47,'血咒巫妖'],[15,'骸骨騎士'],[32,'聖骸騎士'],[49,'冥骸騎士'],[16,'冥火女妖'],[33,'蒼焰女妖']]){
    for(const f of [floor,floor+50,floor+100]) assert.equal(context.makeBoss(f).name,f+' '+name);
  }
  assert.equal(context.makeBoss(51).npcId,'tower_boss_1','51 層起從第 1 關那列重新輪');
});
