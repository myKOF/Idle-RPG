'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const core = require('../js/vfx-core.js');
const { create, presetIds } = require('../js/demon-realm-vfx.js');
const { build } = require('../tools/vfx/authoring/author/demon-realm.cjs');
const root = path.join(__dirname, '..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const config = vm.runInNewContext(read('js/demon-realm-data.js') + '\nDEMON_REALM_CONFIG');
const preset = id => JSON.parse(read('vfx/presets/' + id + '.json'));
const map = zones => new Map(zones.map(zone => [zone.id, zone]));

function zone(id, effect, props) {
  return { id, effect, x: 20, y: 40, r: 30, angle: 0, activate: 0.7, expires: 8,
    element: 'fire', persistent: true, ...props };
}

function harness() {
  const controller = create(0.5);
  let polygons = [], circles = [], lines = [], records = [];
  const graphics = {
    clear() { polygons = []; circles = []; lines = []; }, poly(points) { polygons.push(points); },
    moveTo(x, y) { lines.push([x, y]); return this; }, lineTo(x, y) { lines.at(-1).push(x, y); return this; },
    circle(x, y, r) { circles.push([x, y, r]); }, fill() {}, stroke() {}
  };
  const runtime = {
    has: id => presetIds.includes(id),
    playFree(id, params, layer) {
      const entry = { id, params, first: params, layer, stopped: false };
      records.push(entry);
      return {
        move(transform) { entry.params = transform; return !entry.stopped; },
        stop() { entry.stopped = true; }
      };
    }
  };
  return {
    records,
    footprints: () => ({ polygons, circles, lines }),
    draw(from, to, fraction, time, low = false, rt = runtime) {
      controller.draw(graphics, rt, map(from), map(to), fraction, time, low);
    },
    clear: controller.clear
  };
}

test('every invasion disaster and enemy hazard has a shipped, editor-compatible effect', () => {
  const shipped = new Set(JSON.parse(read('vfx/shipped-assets.json')).assets.map(item => item.assetId));
  for (const id of presetIds) {
    const data = preset(id);
    assert.equal(core.validatePreset(data).ok, true, id);
    for (const layer of data.layers) assert.ok(shipped.has(layer.assetId), id + ' / ' + layer.assetId);
  }
  for (const data of build()) {
    const layout = JSON.parse(read('vfx/layouts/' + data.id + '.json'));
    assert.equal(layout.groups.length, 1, data.id);
  }
  const hazardIds = config.categories.hazard.filter(id => !config.effects[id].params.choices);
  for (const id of [...hazardIds, ...config.categories.enemy.slice(0, 5), 'enemy-20']) {
    const h = harness();
    const p = config.effects[id].params;
    const z = zone(1, id, { persistent: p.durationSec > 0, line: !!p.lineWidthM, width: 15, length: 160 });
    h.draw([z], [z], 0, 1);
    assert.ok(h.records.length, id);
  }
});

test('fire wall uses one particle-free preset along the interpolated line', () => {
  const h = harness();
  const first = zone(1, 'hazard-13', { line: true, length: 220, width: 15, angle: Math.PI / 2 });
  const next = { ...first, x: 60, y: 80 };
  h.draw([first], [first], 0, 0.6);
  assert.equal(h.records.length, 0);
  assert.ok(h.footprints().polygons.length);
  h.draw([first], [next], 0.5, 0.7);
  assert.equal(h.records.length, 1);
  const [record] = h.records;
  assert.equal(record.id, 'invasion-fire-wall');
  assert.equal(record.params.rotation, Math.PI / 2);
  assert.ok(Math.abs(record.params.position.x - 40) < 1e-9);
  assert.equal(record.params.position.y, 85);
  assert.equal(record.params.scaleX, 110 / 240);
  const layers = preset(record.id).layers;
  assert.equal(layers.length, 3);
  assert.ok(layers.every(layer => layer.type === 'sprite' && !layer.sheet));
  h.draw([next], [next], 0, 0.8, true);
  assert.equal(h.records.length, 1);
  assert.ok(Math.abs(record.params.position.x - 60) < 1e-9);
  h.draw([], [], 0, 8);
  assert.ok(h.records.every(v => v.stopped));
});

test('tornado and holy sweep retain player artwork with fewer layers and follow their hit shapes', () => {
  const playerTornado = preset('field-water-tornado'), playerBeam = preset('beam-light');
  const tornado = preset('invasion-tornado'), beam = preset('invasion-holy-beam');
  assert.equal(tornado.layers.length, 1);
  assert.equal(beam.layers.length, 2);
  assert.ok([...tornado.layers, ...beam.layers].every(layer => layer.type === 'sprite'));
  assert.equal(new Set(beam.layers.map(layer => layer.assetId)).size, 1);

  for (const [enemy, player] of [[tornado, playerTornado], [beam, playerBeam]]) {
    for (const layer of enemy.layers) {
      const original = player.layers.find(source => source.id === layer.id);
      assert.equal(layer.assetId, original.assetId);
      assert.notEqual(layer.tint, original.tint);
    }
  }

  const h = harness();
  const wind = zone(1, 'hazard-06', { follows: true, element: 'wind' });
  const sweep = zone(2, 'hazard-17', { line: true, width: 15, length: 220, element: 'light' });
  h.draw([wind, sweep], [{ ...wind, x: 100, y: 60 }, { ...sweep, angle: Math.PI }], 0.5, 1);
  const [column, flash] = h.records;
  assert.equal(column.id, tornado.id);
  assert.deepEqual(column.params.position, { x: 60, y: 25 });
  assert.equal(flash.id, beam.id);
  assert.equal(flash.params.rotation, Math.PI / 2);
  assert.equal(flash.params.scaleX, 110 / 200);
  assert.ok(h.records.every(record => record.params.tintMix === 0));
  h.draw([], [], 0, 8);
  assert.ok(h.records.every(record => record.stopped));
});

test('holy sweep reuses its narrow warning as the bright attack and never draws a box', () => {
  const h = harness();
  const sweep = zone(1, 'hazard-17', { line: true, width: 15, length: 220, element: 'light' });
  h.draw([sweep], [sweep], 0, 0.4);
  assert.deepEqual(h.footprints(), { polygons: [], circles: [], lines: [] });
  assert.equal(h.records.length, 1);
  const [record] = h.records;
  assert.equal(record.first.opacity, 0.34);
  h.draw([sweep], [sweep], 0, 0.75);
  assert.equal(h.records.length, 1);
  assert.equal(record.params.opacity, 1);
  assert.ok(record.params.scaleY > record.first.scaleY);
  assert.deepEqual(h.footprints(), { polygons: [], circles: [], lines: [] });
  h.draw([sweep], [sweep], 0, 0.8, false, null);
  assert.deepEqual(h.footprints(), { polygons: [], circles: [], lines: [[20, 40, 240, 40]] });
});

test('ice and lightning fire once when zero-duration hazards disappear from the next sample', () => {
  const h = harness();
  const strike = zone(1, 'hazard-01', { persistent: false, expires: 0.7, element: 'lightning' });
  const ice = zone(2, 'hazard-03', { persistent: false, expires: 0.7, element: 'ice' });
  h.draw([strike, ice], [strike, ice], 0, 0.5);
  assert.equal(h.records.filter(v => v.id === 'invasion-warning').length, 2);
  assert.equal(h.records.filter(v => v.id === 'proj-ice-shard').length, 1);
  h.draw([], [], 0, 0.73);
  h.draw([], [], 0, 0.91);
  const impacts = h.records.filter(v => !v.params.loop);
  assert.deepEqual(impacts.map(v => v.id), ['bolt-sky-lightning', 'hit-icearrow-shatter']);
  assert.ok(impacts.every(v => v.params.position.x === 20 && v.params.position.y === 20));
  assert.ok(h.records.filter(v => v.params.loop).every(v => v.stopped));
});

test('wind blades share the player preset with a per-play tint, and depleted budgets keep footprints', () => {
  const h = harness();
  const wind = zone(1, 'hazard-14', { projectile: true, element: 'wind' });
  h.draw([wind], [{ ...wind, x: 60 }], 0.5, 1);
  assert.equal(h.records[0].id, 'ground-homing-wind-crescent');
  assert.equal(h.records[0].params.position.x, 40);
  assert.equal(h.records[0].params.tint, 0x6fdce8);
  assert.ok(h.records[0].params.tintMix > 0);
  h.clear();
  const crowd = Array.from({ length: 50 }, (_, id) => ({ ...wind, id, x: id * 45 }));
  h.draw(crowd, crowd, 0, 1, true);
  assert.equal(h.records.filter(v => !v.stopped).length, 14);
  assert.equal(h.footprints().circles.length, 36);
  assert.ok(h.records.filter(v => !v.stopped).every(v => v.params.density < 0.3));
  h.clear();
  h.draw([wind], [wind], 0, 2, false, null);
  assert.equal(h.footprints().circles.length, 1);
  assert.ok(h.records.every(v => v.stopped));
});

test('recoloring applies to sprite and particle output of a single instance', () => {
  const renders = new Map();
  const backend = core.createNullBackend();
  const draw = backend.updateNode;
  backend.updateNode = (node, t) => { draw(node, t); renders.set(node, { ...t }); };
  const runtime = core.createRuntime({ backend, resolver: core.createIndexResolver(JSON.parse(read('vfx/shipped-assets.json'))) });
  runtime.registerPreset(preset('ground-homing-wind-crescent'));
  runtime.play('ground-homing-wind-crescent', { seed: 3 });
  runtime.play('ground-homing-wind-crescent', { seed: 3, position: { x: 300 }, tint: 0x6fdce8, tintMix: 0.6 });
  runtime.play('ground-homing-wind-crescent', { seed: 3, position: { x: 600 } });
  for (let i = 0; i < 15; i++) runtime.update(1 / 60);
  const group = lane => [...renders].filter(([, t]) => Math.round(t.x / 300) === lane);
  const colors = lane => group(lane).map(([, t]) => t.tint);
  assert.ok(colors(0).length > 4);
  assert.deepEqual(colors(0), colors(2));
  assert.notDeepEqual(colors(0), colors(1));
  runtime.destroy();
});
