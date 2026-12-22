'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const config = require('../tools/config_tables.cjs');
const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file));
const clips = ['Walk', 'Attack1', 'Attack2', 'Attack3', 'Die'];

function model(suffix) {
  const glb = read('images/models/npc3d/boss17' + suffix + '.glb');
  assert.equal(glb.toString('ascii', 0, 4), 'glTF');
  assert.equal(glb.readUInt32LE(8), glb.length);
  const end = 20 + glb.readUInt32LE(12);
  const doc = JSON.parse(glb.toString('utf8', 20, end));
  function view(i) {
    const v = doc.bufferViews[i];
    const start = end + 8 + (v.byteOffset || 0);
    return glb.subarray(start, start + v.byteLength);
  }
  function floats(i) {
    const a = doc.accessors[i], bytes = view(a.bufferView);
    assert.equal(a.componentType, 5126);
    return new Float32Array(bytes.buffer, bytes.byteOffset + (a.byteOffset || 0), bytes.length / 4);
  }
  return { doc, view, floats };
}

test('BOSS17 Excel, CSV and live tower definitions select two looks in all three towers', () => {
  const rows = config.readXlsxRows(path.join(root, 'config/Excel/NPC.xlsx'));
  assert.deepEqual(rows, config.csvParse(read('config/CSV/NPC.csv').toString()).filter(r => r.length > 1));
  const context = vm.createContext({ console });
  for (const file of ['util', 'strings_data', 'strings', 'data', 'status', 'formula']) {
    vm.runInContext(read('js/' + file + '.js').toString(), context, { filename: file });
  }
  for (const [slot, suffix] of [[17, ''], [34, '_lv2']]) {
    const id = 'tower_boss_' + slot;
    const row = rows.find(r => r[0] === id);
    const portrait = 'sprites/boss/boss17' + suffix + '.png';
    const file = 'images/models/npc3d/boss17' + suffix + '.glb';
    assert.deepEqual(row.slice(6, 10), Array(4).fill(portrait));
    assert.deepEqual(row.slice(27), [file, 'Walk', ...clips]);
    const png = read('images/' + portrait);
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20), png[25]], [1080, 1080, 6]);
    for (const floor of [slot, slot + 50, slot + 100]) {
      const b = context.towerBossDefFor(floor);
      assert.deepEqual([b.id, b.name, b.img, b.model3d.file], [id, row[1], portrait, file]);
      assert.deepEqual(Object.values(b.model3d.clips), ['Walk', ...clips]);
      assert.deepEqual([b.attr, b.elem, b.atkRange, b.atkSpeed], ['lightning', null, 5, 1]);
      assert.deepEqual(Array.from(b.skills.ex), ['e_tornado', 'e_lightningspear']);
    }
  }
  assert.equal(context.towerBossDefFor(34).name, '魔軍破壞者');
});

test('both looks use the same mesh, normal map, skin and animation data', () => {
  const a = model(''), b = model('_lv2');
  for (const key of ['meshes','nodes','skins','accessors','animations']) {
    assert.deepEqual(a.doc[key], b.doc[key]);
  }
  const pbr = a.doc.materials[0].pbrMetallicRoughness;
  const changed = [pbr.baseColorTexture, pbr.metallicRoughnessTexture]
    .map(t => a.doc.images[a.doc.textures[t.index].source].bufferView);
  for (const i of a.doc.bufferViews.keys()) {
    assert.equal(a.view(i).equals(b.view(i)), !changed.includes(i), 'bufferView ' + i);
  }
});

test('only the two-handed slam extends the handle and every clip resets its weight', () => {
  const { doc, floats } = model('');
  const mesh = doc.meshes[0], primitive = mesh.primitives[0];
  assert.equal(doc.accessors[primitive.indices].count, 10920 * 3);
  assert.equal(doc.skins[0].joints.length, 62);
  assert.deepEqual(mesh.extras.targetNames, ['TwoHandGrip']);
  assert.deepEqual(mesh.weights, [0]);
  const delta = floats(primitive.targets[0].POSITION);
  let count = 0;
  for (let i = 0; i < delta.length; i += 3) {
    const length = Math.hypot(delta[i], delta[i+1], delta[i+2]);
    if (length < 1e-6) continue;
    assert.ok(Math.abs(length - .335) < 1e-5);
    count++;
  }
  assert.equal(count, 80); // includes duplicates along seams
  assert.deepEqual(doc.animations.map(a => a.name), clips);
  for (const a of doc.animations) {
    const channels = a.channels.map(c => ({ ...c.target, ...a.samplers[c.sampler] }));
    const grip = channels.find(c => c.path === 'weights' && doc.nodes[c.node].mesh === 0);
    assert.deepEqual(Array.from(floats(grip.output)), a.name === 'Attack2' ? [1,1] : [0,0]);
    const end = Math.max(...channels.map(c => floats(c.input).at(-1)));
    assert.deepEqual(Array.from(floats(grip.input)), [0,end]);
    const links = channels.filter(c => c.path === 'rotation' && /^Chain\.R\./.test(doc.nodes[c.node].name));
    assert.equal(links.length, 10);
    if (a.name === 'Attack2') {
      assert.ok(Math.abs(end - 2.8) < .001);
      assert.ok(links.every(c => doc.accessors[c.output].count === 1345));
    }
    if (a.name === 'Attack1') {
      const hips = channels.find(c => c.path === 'translation' && doc.nodes[c.node].name.endsWith('Hips'));
      const travel = floats(hips.output);
      assert.ok(Math.abs(travel.at(-1) - travel[2]) < 1e-5);
    }
  }
});
