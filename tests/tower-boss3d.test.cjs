'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const cfg=require('../tools/config_tables.cjs');
const data=fs.readFileSync(require.resolve('../js/data.js'),'utf8');
const bosses=cfg.evalLiteral(cfg.extractLiteral(data,'BOSS_LIST').literal);

test('each Skeleton King model uses its material-specific portrait', () => {
  for (const [floor, suffix] of [[1, ''], [19, '_lv2'], [37, '_lv3']]) {
    const boss = bosses[floor - 1];
    const portrait = `sprites/boss/boss_skeleton_king${suffix}.png`;
    assert.equal(boss.model3d.file, `images/models/npc3d/boss1${suffix}.glb`);
    assert.equal(boss.img, portrait, `tower floor ${floor}`);
    assert.ok(fs.existsSync(`${__dirname}/../images/${portrait}`), portrait);
  }
});

test('first tower boss becomes Skeleton King without changing stats; floor 11 is the axe demon (18 bosses × 3 materials)',()=>{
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
  assert.equal(third.name,'3 骷髏王Ⅲ');
  assert.equal(third.maxHp,stats.hp);assert.equal(third.aspd,bosses[2].atkSpeed);
  assert.equal(context.makeBoss(21).model3d.file,'images/models/npc3d/boss3_lv2.glb');
  assert.equal(context.makeBoss(21).name,'21 雷霆巨獸','the existing configured name remains');
  assert.deepEqual(context.makeBoss(21).model3d.clips,third.model3d.clips);
  assert.equal(context.makeBoss(71).model3d.file,'images/models/npc3d/boss3_lv2.glb');
  assert.equal(context.makeBoss(121).model3d.file,'images/models/npc3d/boss3_lv2.glb');
  assert.equal(context.makeBoss(39).model3d.file,'images/models/npc3d/boss3_lv3.glb');
  assert.equal(context.makeBoss(39).name,'39 雷霆巨獸','the existing configured name remains');
  assert.deepEqual(context.makeBoss(39).model3d.clips,third.model3d.clips);
  assert.equal(context.makeBoss(89).model3d.file,'images/models/npc3d/boss3_lv3.glb');
  assert.equal(context.makeBoss(139).model3d.file,'images/models/npc3d/boss3_lv3.glb');
  assert.equal(context.makeBoss(32).model3d,null,'other independent rows retain their appearance');
  for(const [f,id,file] of [[5,'tower_boss_5','boss5'],[55,'tower_boss_5','boss5'],[105,'tower_boss_5','boss5'],[23,'tower_boss_23','boss5_lv2'],[73,'tower_boss_23','boss5_lv2'],[123,'tower_boss_23','boss5_lv2'],[41,'tower_boss_41','boss5_lv3'],[91,'tower_boss_41','boss5_lv3'],[141,'tower_boss_41','boss5_lv3']]){
    const b=context.makeBoss(f);
    assert.equal(b.npcId,id);
    assert.equal(b.model3d.file,'images/models/npc3d/'+file+'.glb');
    assert.deepEqual(b.model3d.clips,{idle:'Walk',walk:'Walk',attack1:'Attack1',attack2:'Attack2',attack3:'Attack3',die:'Die'});
    assert.equal(b.aspd,bosses[(f-1)%50].atkSpeed,'stats and skills are untouched by the new look');
  }
  assert.equal(context.makeBoss(50).model3d,null,'rows still on a placeholder 2D boss keep their previous appearance (all three poison rows are now the lich)');
  // fourth tower boss: the spear centaur (three textures) on 4/54/104, 22/72/122, 40/90/140; melee row keeps its name and skills
  for(const [f,id,file] of [[4,'tower_boss_4','boss4'],[54,'tower_boss_4','boss4'],[104,'tower_boss_4','boss4'],[22,'tower_boss_22','boss4_lv2'],[72,'tower_boss_22','boss4_lv2'],[122,'tower_boss_22','boss4_lv2'],[40,'tower_boss_40','boss4_lv3'],[90,'tower_boss_40','boss4_lv3'],[140,'tower_boss_40','boss4_lv3']]){
    const b=context.makeBoss(f);
    assert.equal(b.npcId,id);
    assert.equal(b.model3d.file,'images/models/npc3d/'+file+'.glb');
    assert.deepEqual(b.model3d.clips,{idle:'Walk',walk:'Walk',attack1:'Attack1',attack2:'Attack2',attack3:'Attack3',die:'Die'});
    assert.equal(b.aspd,0.4,'1.5-2.25 s spear attacks are not squeezed into a 0.33 s interval');
  }
  assert.equal(context.makeBoss(14).model3d,null,'rows still on a placeholder 2D boss keep their previous appearance');
  const knightClips = context.makeBoss(6).model3d.clips;
  for (const [baseFloor, suffix] of [[6, ''], [24, '_lv2'], [42, '_lv3']]) {
    for (const offset of [0, 50, 100]) {
      const knight = context.makeBoss(baseFloor + offset);
      assert.equal(knight.npcId, 'tower_boss_' + baseFloor);
      assert.equal(knight.model3d.file, 'images/models/npc3d/boss6' + suffix + '.glb');
      assert.deepEqual(knight.model3d.clips, knightClips);
    }
  }
  assert.equal(context.makeBoss(53).model3d.file,third.model3d.file);
  assert.equal(context.makeBoss(103).model3d.file,third.model3d.file);
  assert.equal(context.makeBoss(20).npcId,'tower_boss_20');
  assert.equal(context.makeBoss(20).model3d.file,'images/models/npc3d/boss2_lv2.glb');
  assert.equal(context.makeBoss(20).name,'20 樹人Ⅱ');
  assert.equal(context.makeBoss(70).model3d.file,'images/models/npc3d/boss2_lv2.glb');
  assert.equal(context.makeBoss(120).model3d.file,'images/models/npc3d/boss2_lv2.glb');
  assert.equal(context.makeBoss(38).model3d.file,'images/models/npc3d/boss2_lv3.glb');
  assert.equal(context.makeBoss(38).name,'38 樹人Ⅲ');
  assert.equal(context.makeBoss(88).model3d.file,'images/models/npc3d/boss2_lv3.glb');
  assert.equal(context.makeBoss(138).model3d.file,'images/models/npc3d/boss2_lv3.glb');
  assert.equal(context.makeBoss(19).model3d.file,'images/models/npc3d/boss1_lv2.glb','second material of the first boss');
  assert.equal(context.makeBoss(37).model3d.file,'images/models/npc3d/boss1_lv3.glb','third material of the first boss');
  assert.equal(context.makeBoss(2).name,'2 樹人');
  const f11=context.makeBoss(11);
  assert.equal(f11.npcId,'tower_boss_11');
  assert.equal(f11.name,'11 炎斧魔王');
  assert.equal(f11.model3d.file,'images/models/npc3d/boss11.glb');
  assert.deepEqual(f11.model3d.clips,{idle:'Walk',walk:'Walk',attack1:'Attack1',attack2:'Attack2',attack3:'Attack3',die:'Die'});
  for(const f of [61,111]) assert.equal(context.makeBoss(f).npcId,'tower_boss_11');
  for(const [floor,name,suffix] of [[12,'冥府死神',''],[30,'腐朽死神','_lv2'],[48,'血袍死神','_lv3']]){
    for(const f of [floor,floor+50,floor+100]){
      const reaper=context.makeBoss(f);
      assert.equal(reaper.npcId,'tower_boss_'+floor);
      assert.equal(reaper.name,f+' '+name);
      assert.equal(reaper.model3d.file,'images/models/npc3d/boss12'+suffix+'.glb');
      assert.deepEqual(reaper.model3d.clips,f11.model3d.clips);
    }
  }
  for(const [floor,name,suffix] of [[15,'骸骨騎士',''],[33,'聖骸騎士','_lv2']]){
    for(const f of [floor,floor+50,floor+100]){
      const knight=context.makeBoss(f);
      assert.equal(knight.npcId,'tower_boss_'+floor);
      assert.equal(knight.name,f+' '+name);
      assert.equal(knight.model3d.file,'images/models/npc3d/boss15'+suffix+'.glb');
      assert.deepEqual(knight.model3d.clips,f11.model3d.clips);
    }
  }
  for(const [floor,name,suffix] of [[13,'骸骨巫妖',''],[31,'霜骨巫妖','_lv2'],[49,'血咒巫妖','_lv3']]){
    for(const f of [floor,floor+50,floor+100]){
      const lich=context.makeBoss(f);
      assert.equal(lich.npcId,'tower_boss_'+floor);
      assert.equal(lich.name,f+' '+name);
      assert.equal(lich.model3d.file,'images/models/npc3d/boss13'+suffix+'.glb');
      assert.deepEqual(lich.model3d.clips,f11.model3d.clips);
    }
  }
  assert.equal(context.makeBoss(51).npcId,'tower_boss_1','51 層起從第 1 關那列重新輪');
});
