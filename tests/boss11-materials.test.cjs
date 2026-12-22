'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const config = require('../tools/config_tables.cjs');

const root = path.resolve(__dirname, '..');
const read = (file, encoding) => fs.readFileSync(path.join(root, file), encoding);

test('BOSS11 materials 2 and 3 map to all six floors and keep their floor multipliers', () => {
  const csv = config.csvParse(read('config/CSV/NPC.csv', 'utf8'));
  const xlsx = config.readXlsxRows(path.join(root, 'config/Excel/NPC.xlsx'), 'NPC');
  const context = vm.createContext({ console });
  for (const name of ['util', 'strings_data', 'strings', 'data', 'status', 'formula']) {
    vm.runInContext(read(`js/${name}.js`, 'utf8'), context, { filename: name });
  }
  const original = context.towerBossDefFor(11);
  for (const [tier, firstFloor, name, multipliers] of [
    [2, 28, '地獄毀滅者', [1.54, 1.54, 1.54, 1.27, 1.27]],
    [3, 45, '炎斧魔王', [1.88, 1.88, 1.88, 1.44, 1.44]]
  ]) {
    const id = `tower_boss_${firstFloor}`;
    const row = csv.find(cells => cells[0] === id);
    assert.deepEqual(xlsx.find(cells => cells[0] === id).map(String), row);
    assert.match(row[csv[0].indexOf('備註')], new RegExp(`^外觀：炎斧魔王${tier}｜`));
    const image = `sprites/boss/boss11_axe_demon_lv${tier}.png`;
    const model = `images/models/npc3d/boss11_lv${tier}.glb`;
    assert.ok(fs.existsSync(path.join(root, 'images', image)));
    assert.ok(fs.existsSync(path.join(root, model)));
    for (const floor of [firstFloor, firstFloor + 50, firstFloor + 100]) {
      const boss = context.towerBossDefFor(floor);
      assert.equal(boss.id, id);
      assert.equal(boss.img, image);
      assert.equal(boss.model3d.file, model);
      assert.deepEqual(boss.model3d.clips, original.model3d.clips);
      assert.deepEqual(boss.skills, original.skills);
      assert.equal(boss.name, name);
      for (const key of ['attr', 'elem', 'atkRange', 'atkSpeed', 'runSpeed']) {
        assert.equal(boss[key], original[key]);
      }
      assert.deepEqual([boss.hpMult, boss.atkMult, boss.defMult, boss.hitMult, boss.dodgeMult], multipliers);
    }
  }
});
