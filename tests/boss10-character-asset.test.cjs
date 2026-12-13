'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const cfg = require('../tools/config_tables.cjs');

for (const [baseFloor, material, suffix] of [[10,1,''],[28,2,'_lv2'],[46,3,'_lv3']]) test('BOSS10 material '+material+' carries the five supplied motions and its tower appearance', () => {
  const modelPath = 'images/models/npc3d/boss10'+suffix+'.glb';
  const model = fs.readFileSync(require.resolve('../'+modelPath));
  assert.equal(model.readUInt32LE(0), 0x46546c67);
  assert.equal(model.readUInt32LE(8), model.length);
  const doc = JSON.parse(model.subarray(20, 20 + model.readUInt32LE(12)));
  assert.equal(doc.meshes.length, 1);
  assert.equal(doc.skins[0].joints.length, material === 3 ? 54 : 52);
  assert.equal(doc.images.length, 3);
  const expected = { Walk: 4.1, Attack1: 55/30, Attack2: 2.8, Attack3: 95/30, Die: 89/30 };
  assert.deepEqual(doc.animations.map(clip => clip.name), Object.keys(expected));
  for (const clip of doc.animations) {
    assert.equal(clip.channels.length, 144);
    const animated = new Set(clip.channels.map(channel => doc.nodes[channel.target.node].name));
    for (const name of ['mixamorig:Hips', 'mixamorig:LeftFoot', 'mixamorig:RightFoot']) assert.ok(animated.has(name), clip.name+' '+name);
    const duration = Math.max(...clip.samplers.map(sampler => doc.accessors[sampler.input].max[0]));
    assert.ok(Math.abs(duration - expected[clip.name]) < .0001, clip.name);
  }
  if (material === 3) {
    const index = name => doc.nodes.findIndex(node => node.name === name);
    assert.ok(doc.nodes[index('mixamorig:LeftLeg')].children.includes(index('Bone_004')));
    assert.ok(doc.nodes[index('Bone_004')].children.includes(index('Bone_003')));
    assert.ok(doc.nodes[index('Bone_003')].children.includes(index('mixamorig:LeftFoot')));
  }

  const rows = cfg.readXlsxRows(require.resolve('../config/Excel/NPC.xlsx'));
  const csv = cfg.csvParse(fs.readFileSync(require.resolve('../config/CSV/NPC.csv'), 'utf8')).filter(row => row.length > 1);
  assert.deepEqual(rows, csv);
  const id = 'tower_boss_'+baseFloor;
  const row = rows.find(entry => entry[0] === id);
  /* 名稱與戰鬥數值由使用者在 NPC 表調整（如第 28 層改名「冰雪巨人」、第 10 層攻速 3→1.2），只驗與表一致 */
  const h = rows[0], name = row[h.indexOf('NPC名稱')];
  assert.ok(name);
  assert.ok(row[rows[0].indexOf('備註')].startsWith('外觀：熔岩巨人'+material+'｜'));
  const source = fs.readFileSync(require.resolve('../js/data.js'), 'utf8');
  const bosses = cfg.evalLiteral(cfg.extractLiteral(source, 'BOSS_LIST').literal);
  const boss = bosses[baseFloor-1];
  assert.deepEqual([boss.id, boss.name, boss.attr, boss.runSpeed, boss.atkSpeed, boss.atkRange],
    [id, name, 'dark', Number(row[h.indexOf('移動速度(米/秒)')]), Number(row[h.indexOf('攻擊速度(次/秒)')]), Number(row[h.indexOf('攻擊距離(米)')])]);
  assert.deepEqual(boss.skills, { ex: ['e_curse', 'e_manadrain'], rnd: [4,6] });
  assert.equal(boss.model3d.file, modelPath);
  assert.equal(boss.img, 'sprites/boss/boss10_lava'+suffix+'.png');
  assert.deepEqual(Object.values(boss.model3d.clips), ['Walk', 'Walk', 'Attack1', 'Attack2', 'Attack3', 'Die']);
  /* 其他樓層陸續接入自己的模型；只驗 boss10 模型不會出現在別的樓層 */
  bosses.forEach((b, i) => { if (![10, 28, 46].includes(i + 1)) assert.ok(!String(b.model3d?.file || '').includes('/boss10'), b.id); });

  const formula = fs.readFileSync(require.resolve('../js/formula.js'), 'utf8');
  const lookupSource = formula.match(/^function towerBossDefFor\(floor\) \{[\s\S]*?^\}/m)?.[0];
  assert.ok(lookupSource, 'tower floor lookup');
  const lookup = vm.runInNewContext(lookupSource + '\ntowerBossDefFor', { BOSS_LIST: bosses });
  for (const add of [0, 50, 100]) assert.equal(lookup(baseFloor+add), boss);
});
