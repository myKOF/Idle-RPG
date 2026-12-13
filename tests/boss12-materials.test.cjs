'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const config = require('../tools/config_tables.cjs');

const root = path.resolve(__dirname, '..');
const read = (file, encoding) => fs.readFileSync(path.join(root, file), encoding);

/* GLB：JSON 區塊＋二進位區塊；回傳 JSON 與「貼圖以外」的資料區塊 */
function glb(file) {
  const bytes = read(file);
  assert.equal(bytes.toString('latin1', 0, 4), 'glTF');
  const jsonLength = bytes.readUInt32LE(12);
  const json = JSON.parse(bytes.toString('utf8', 20, 20 + jsonLength));
  const bin = bytes.subarray(20 + jsonLength + 8);
  const imageViews = new Set((json.images || []).map(image => image.bufferView));
  const views = json.bufferViews.map((view, index) => imageViews.has(index) ? null
    : bin.subarray(view.byteOffset || 0, (view.byteOffset || 0) + view.byteLength));
  return { json, views: views.filter(Boolean) };
}

test('BOSS12 materials 1-3 map to all nine floors and keep their floor multipliers', () => {
  const csv = config.csvParse(read('config/CSV/NPC.csv', 'utf8'));
  const xlsx = config.readXlsxRows(path.join(root, 'config/Excel/NPC.xlsx'), 'NPC');
  const context = vm.createContext({ console });
  for (const name of ['util', 'strings_data', 'strings', 'data', 'status', 'formula']) {
    vm.runInContext(read(`js/${name}.js`, 'utf8'), context, { filename: name });
  }
  for (const [tier, firstFloor, name, multipliers] of [
    [1, 12, '冥府死神', [1.22, 1.22, 1.22, 1.11, 1.11]],
    [2, 30, '腐朽死神', [1.58, 1.58, 1.58, 1.29, 1.29]],
    [3, 48, '血袍死神', [1.94, 1.94, 1.94, 1.47, 1.47]]
  ]) {
    const id = `tower_boss_${firstFloor}`;
    const suffix = tier === 1 ? '' : `_lv${tier}`;
    const row = csv.find(cells => cells[0] === id);
    assert.deepEqual(xlsx.find(cells => cells[0] === id).map(String), row);
    assert.match(row[csv[0].indexOf('備註')], new RegExp(`^外觀：鐮刀死神${tier}｜`));
    const image = `sprites/boss/boss12_reaper${suffix}.png`;
    const model = `images/models/npc3d/boss12${suffix}.glb`;
    assert.ok(fs.existsSync(path.join(root, 'images', image)));
    for (const floor of [firstFloor, firstFloor + 50, firstFloor + 100]) {
      const boss = context.towerBossDefFor(floor);
      assert.equal(boss.id, id);
      assert.equal(boss.name, name);
      assert.equal(boss.img, image);
      assert.equal(boss.model3d.file, model);
      /* vm 內的物件跨 realm，用 JSON 比對 */
      assert.equal(JSON.stringify(boss.model3d.clips), JSON.stringify({ idle: 'Walk', walk: 'Walk', attack1: 'Attack1', attack2: 'Attack2', attack3: 'Attack3', die: 'Die' }));
      assert.equal(JSON.stringify(boss.skills), JSON.stringify({ ex: ['e_darkzone', 'e_vampiric'], rnd: [4, 6] }));
      assert.deepEqual([boss.attr, boss.elem, boss.atkRange, boss.atkSpeed, boss.runSpeed], ['dark', null, 5, 1, 21]);
      assert.deepEqual([boss.hpMult, boss.atkMult, boss.defMult, boss.hitMult, boss.dodgeMult], multipliers);
    }
  }
});

test('BOSS12 materials 2 and 3 share the first material\'s mesh, skin and five clips byte for byte', () => {
  const first = glb('images/models/npc3d/boss12.glb');
  assert.deepEqual(first.json.animations.map(a => a.name).sort(), ['Attack1', 'Attack2', 'Attack3', 'Die', 'Walk']);
  for (const suffix of ['_lv2', '_lv3']) {
    const other = glb(`images/models/npc3d/boss12${suffix}.glb`);
    assert.deepEqual(other.json.nodes, first.json.nodes);
    assert.deepEqual(other.json.animations, first.json.animations);
    assert.equal(other.views.length, first.views.length);
    first.views.forEach((view, index) => assert.ok(view.equals(other.views[index]), suffix + ' data block ' + index));
  }
});
