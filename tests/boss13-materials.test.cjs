'use strict';
/* 骸骨巫妖 BOSS13：三套材質（第 13、30、47 列，2026-12-16 依 17 隻 × 3 套重排）。第 2、3 套是把 BOSS13_2／_3.glb 的三張貼圖套回首套已綁好的成品：
   第 2 套 UV 與首套相同，除貼圖外逐位元相同；第 3 套 UV 排法不同，換成它的 UV（新接縫處複製頂點），
   骨架、權重、掛點與五段動作仍逐位元相同（見 docs/assets/BOSS13_SOURCE.md）。 */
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
  const view = index => bin.subarray(json.bufferViews[index].byteOffset || 0, (json.bufferViews[index].byteOffset || 0) + json.bufferViews[index].byteLength);
  return { json, view, data: json.bufferViews.map((_, index) => imageViews.has(index) ? null : view(index)).filter(Boolean) };
}

test('BOSS13 materials 1-3 map to all nine floors with the same caster settings and keep their floor multipliers', () => {
  const csv = config.csvParse(read('config/CSV/NPC.csv', 'utf8'));
  const xlsx = config.readXlsxRows(path.join(root, 'config/Excel/NPC.xlsx'), 'NPC');
  const context = vm.createContext({ console });
  for (const name of ['util', 'strings_data', 'strings', 'data', 'status', 'formula']) {
    vm.runInContext(read(`js/${name}.js`, 'utf8'), context, { filename: name });
  }
  for (const [tier, firstFloor, name, multipliers] of [
    [1, 13, '骸骨巫妖', [1.24, 1.24, 1.24, 1.12, 1.12]],
    [2, 30, '霜骨巫妖', [1.58, 1.58, 1.58, 1.29, 1.29]],
    [3, 47, '血咒巫妖', [1.92, 1.92, 1.92, 1.46, 1.46]]
  ]) {
    const id = `tower_boss_${firstFloor}`;
    const suffix = tier === 1 ? '' : `_lv${tier}`;
    const row = csv.find(cells => cells[0] === id);
    assert.deepEqual(xlsx.find(cells => cells[0] === id).map(String), row);
    assert.match(row[csv[0].indexOf('備註')], new RegExp(`^外觀：骸骨巫妖${tier}｜`));
    const image = `sprites/boss/boss13_lich${suffix}.png`;
    const model = `images/models/npc3d/boss13${suffix}.glb`;
    assert.ok(fs.existsSync(path.join(root, 'images', image)));
    for (const floor of [firstFloor, firstFloor + 50, firstFloor + 100]) {
      const boss = context.towerBossDefFor(floor);
      assert.equal(boss.id, id);
      assert.equal(boss.name, name);
      assert.equal(boss.img, image);
      assert.equal(boss.model3d.file, model);
      /* vm 內的物件跨 realm，用 JSON 比對 */
      assert.equal(JSON.stringify(boss.model3d.clips), JSON.stringify({ idle: 'Walk', walk: 'Walk', attack1: 'Attack1', attack2: 'Attack2', attack3: 'Attack3', die: 'Die' }));
      assert.equal(JSON.stringify(boss.skills), JSON.stringify({ ex: ['e_darkorbs', 'e_curse'], rnd: [4, 6] }));
      assert.deepEqual([boss.attr, boss.elem, boss.atkRange, boss.atkSpeed, boss.runSpeed], ['dark', 'dark', 30, 1, 21]);
      assert.deepEqual([boss.hpMult, boss.atkMult, boss.defMult, boss.hitMult, boss.dodgeMult], multipliers);
    }
  }
});

test('BOSS13 material 2 shares the first material\'s mesh, skin, anchors and five clips byte for byte; only the three textures differ', () => {
  const first = glb('images/models/npc3d/boss13.glb'), second = glb('images/models/npc3d/boss13_lv2.glb');
  assert.deepEqual(first.json.animations.map(a => a.name).sort(), ['Attack1', 'Attack2', 'Attack3', 'Die', 'Walk']);
  assert.ok(first.json.nodes.some(n => n.name === 'Fx_Orb') && first.json.nodes.some(n => n.name === 'Fx_Staff'));
  for (const key of ['nodes', 'skins', 'meshes', 'accessors', 'animations', 'materials', 'textures']) {
    assert.deepEqual(second.json[key], first.json[key], key);
  }
  assert.equal(second.data.length, first.data.length);
  first.data.forEach((view, index) => assert.ok(view.equals(second.data[index]), 'data block ' + index));
  assert.equal(second.json.images.length, 3);
  second.json.images.forEach((image, index) => {
    assert.ok(!second.view(image.bufferView).equals(first.view(first.json.images[index].bufferView)), 'texture ' + index + ' is replaced');
  });
});

/* 讀 GLB 的 accessor（成品都是緊密排列） */
function values(g, index) {
  const a = g.json.accessors[index], n = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[a.type], data = g.view(a.bufferView);
  const size = { 5121: 1, 5123: 2, 5126: 4 }[a.componentType], out = [];
  for (let k = 0; k < a.count * n; k++) {
    const p = (a.byteOffset || 0) + k * size;
    out.push(size === 4 ? data.readFloatLE(p) : size === 2 ? data.readUInt16LE(p) : data.readUInt8(p));
  }
  return out;
}

test('BOSS13 material 3 keeps the skeleton, anchors, clips and every triangle corner\'s position, normal and weights; only UVs and textures change', () => {
  const first = glb('images/models/npc3d/boss13.glb'), third = glb('images/models/npc3d/boss13_lv3.glb');
  for (const key of ['nodes', 'skins', 'animations', 'materials', 'textures']) assert.deepEqual(third.json[key], first.json[key], key);
  /* 動畫與蒙皮矩陣的資料區塊（網格以外）逐位元相同 */
  const meshViews = g => new Set(Object.values(g.json.meshes[0].primitives[0].attributes).concat(g.json.meshes[0].primitives[0].indices).map(i => g.json.accessors[i].bufferView));
  const rest = g => g.json.bufferViews.map((_, i) => i).filter(i => !meshViews(g).has(i) && !g.json.images.some(im => im.bufferView === i)).map(g.view);
  const a = rest(first), b = rest(third);
  assert.equal(b.length, a.length);
  a.forEach((view, index) => assert.ok(view.equals(b[index]), 'data block ' + index));
  const geo = g => { const p = g.json.meshes[0].primitives[0], at = p.attributes;
    return { I: values(g, p.indices), P: values(g, at.POSITION), N: values(g, at.NORMAL), J: values(g, at.JOINTS_0), W: values(g, at.WEIGHTS_0), UV: values(g, at.TEXCOORD_0) }; };
  const A = geo(first), C = geo(third);
  assert.equal(C.I.length, A.I.length, 'same triangles in the same order');
  let uvChanged = 0;
  for (let k = 0; k < A.I.length; k++) {
    const x = A.I[k], y = C.I[k];
    for (const [key, n] of [['P', 3], ['N', 3], ['J', 4], ['W', 4]]) {
      for (let c = 0; c < n; c++) if (A[key][x * n + c] !== C[key][y * n + c]) assert.fail(`corner ${k} ${key} differs`);
    }
    if (A.UV[2 * x] !== C.UV[2 * y] || A.UV[2 * x + 1] !== C.UV[2 * y + 1]) uvChanged++;
  }
  assert.ok(uvChanged > A.I.length * 0.9, 'the third texture set uses its own UV layout');
  assert.ok(C.P.length / 3 < 65536, 'still fits 16-bit indices');
});
