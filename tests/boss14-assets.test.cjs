'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const config = require('../tools/config_tables.cjs');

const root = path.resolve(__dirname, '..');
const read = (file, encoding) => fs.readFileSync(path.join(root, file), encoding);

test('BOSS14 first material resolves from Excel into all three tower tiers', () => {
  const id = 'tower_boss_14';
  const portrait = 'sprites/boss/boss14_abyss_lord.png';
  const model = 'images/models/npc3d/boss14.glb';
  const columns = ['站立圖像', '移動圖像', '攻擊圖像', '死亡圖像', '3D模型', '3D站立動作',
    '3D移動動作', '3D攻擊1動作', '3D攻擊2動作', '3D攻擊3動作', '3D死亡動作'];
  const clips = ['Walk', 'Walk', 'Attack1', 'Attack2', 'Attack3', 'Die'];
  const csv = config.csvParse(read('config/CSV/NPC.csv', 'utf8'));
  const xlsx = config.readXlsxRows(path.join(root, 'config/Excel/NPC.xlsx'), 'NPC');
  for (const rows of [xlsx, csv]) {
    const row = rows.find(cells => cells[0] === id);
    assert.deepEqual(columns.map(name => row[rows[0].indexOf(name)]), [
      portrait, portrait, portrait, portrait, model, ...clips
    ]);
  }

  const source = read(model);
  const doc = JSON.parse(source.toString('utf8', 20, 20 + source.readUInt32LE(12)));
  assert.deepEqual(doc.animations.map(clip => clip.name).sort(), [...new Set(clips)].sort());
  const png = read('images/' + portrait);
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20), png[25]], [1024, 1024, 6]);

  const context = vm.createContext({ console });
  for (const name of ['util', 'strings_data', 'strings', 'data', 'status', 'formula']) {
    vm.runInContext(read('js/' + name + '.js', 'utf8'), context, { filename: name });
  }
  for (const floor of [14, 64, 114]) {
    const boss = context.towerBossDefFor(floor);
    assert.deepEqual([boss.id, boss.img, boss.model3d.file], [id, portrait, model]);
    assert.deepEqual(Object.values(boss.model3d.clips), clips);
    assert.deepEqual([boss.name, boss.attr, boss.elem, boss.atkSpeed, boss.atkRange, boss.runSpeed],
      ['深淵領主', 'dark', 'dark', 3, 32, 21]);
    assert.deepEqual(Array.from(boss.skills.ex), ['e_darkzone', 'e_darkorbs']);
  }
  for (const floor of [32, 50]) assert.equal(context.towerBossDefFor(floor).model3d, undefined);
});
