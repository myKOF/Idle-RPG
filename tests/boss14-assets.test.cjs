'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const config = require('../tools/config_tables.cjs');

const root = path.resolve(__dirname, '..');
const read = (file, encoding) => fs.readFileSync(path.join(root, file), encoding);

for (const [slot, suffix] of [[14, ''], [31, '_lv2'], [48, '_lv3']]) {
  test('BOSS14 slot ' + slot + ' resolves from Excel into all three tower tiers', () => {
    const id = 'tower_boss_' + slot;
    const portrait = 'sprites/boss/boss14_abyss_lord' + suffix + '.png';
    const model = 'images/models/npc3d/boss14' + suffix + '.glb';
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
    for (const floor of [slot, slot + 50, slot + 100]) {
      const boss = context.towerBossDefFor(floor);
      assert.deepEqual([boss.id, boss.img, boss.model3d.file], [id, portrait, model]);
      assert.deepEqual(Object.values(boss.model3d.clips), clips);
      assert.deepEqual([boss.name, boss.attr, boss.elem, boss.atkSpeed, boss.atkRange, boss.runSpeed],
        ['深淵領主', 'dark', 'dark', 3, 32, 21]);
      assert.deepEqual(Array.from(boss.skills.ex), ['e_darkzone', 'e_darkorbs']);
    }
  });
}


function loadGlb(name) {
  const file = read('images/models/npc3d/' + name + '.glb');
  const jsonEnd = 20 + file.readUInt32LE(12);
  const doc = JSON.parse(file.toString('utf8', 20, jsonEnd));
  function view(index) {
    const v = doc.bufferViews[index];
    const start = jsonEnd + 8 + (v.byteOffset || 0);
    return file.subarray(start, start + v.byteLength);
  }
  function accessor(index) {
    const { bufferView, ...format } = doc.accessors[index];
    return { format, bytes: view(bufferView) };
  }
  return { doc, view, accessor };
}

for (const suffix of ['_lv2', '_lv3']) {
  test('BOSS14 ' + suffix + ' shares the rigid mesh, skeleton and five authored clips', () => {
    const first = loadGlb('boss14');
    const variant = loadGlb('boss14' + suffix);
    assert.deepEqual(variant.doc.nodes, first.doc.nodes);
    const skin = model => model.doc.skins[0];
    assert.deepEqual(skin(variant).joints, skin(first).joints);
    assert.deepEqual(variant.accessor(skin(variant).inverseBindMatrices),
      first.accessor(skin(first).inverseBindMatrices));
    const mesh = model => model.doc.meshes[0].primitives[0];
    for (const name of Object.keys(mesh(first).attributes)) {
      assert.deepEqual(variant.accessor(mesh(variant).attributes[name]),
        first.accessor(mesh(first).attributes[name]), name);
    }
    assert.deepEqual(variant.accessor(mesh(variant).indices), first.accessor(mesh(first).indices));

    const tracks = model => model.doc.animations.map(clip => ({
      name: clip.name,
      channels: clip.channels.map(({ target, sampler }) => {
        const { input, output, interpolation } = clip.samplers[sampler];
        return { target, interpolation, time: model.accessor(input), keys: model.accessor(output) };
      })
    }));
    assert.deepEqual(tracks(variant), tracks(first));

    const maps = model => {
      const { normalTexture, pbrMetallicRoughness } = model.doc.materials[0];
      return [normalTexture, pbrMetallicRoughness.baseColorTexture, pbrMetallicRoughness.metallicRoughnessTexture]
        .map(({ index }) => model.view(model.doc.images[model.doc.textures[index].source].bufferView));
    };
    const firstMaps = maps(first);
    maps(variant).forEach((texture, i) => assert.ok(!texture.equals(firstMaps[i])));
  });
}
