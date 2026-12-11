'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const { extractFunction } = require('./helpers/battle-scene.cjs');
const root = path.resolve(__dirname, '..');
const src = fs.readFileSync(path.join(root, 'js/battle-renderer.js'), 'utf8');

function setup(rendererSource = src) {
  const c = { console, performance, setTimeout, clearTimeout, navigator: { userAgent: 'node' } };
  vm.createContext(c);
  vm.runInContext(fs.readFileSync(path.join(root, 'js/vendor/pixi.min.js'), 'utf8'), c);
  vm.runInContext(rendererSource.slice(rendererSource.indexOf('  var NPC_RANK_MASKS'), rendererSource.indexOf('  function npcRankStyle')) +
    ['npcRankStyle', 'syncNpcRankGlow', 'refreshMobBody', 'destroyEntity', 'entityCenterHeight'].map(n => extractFunction(rendererSource, n)).join('\n'), c);
  const P = c.PIXI;
  const tex = (w, h) => new P.Texture({ source: new P.TextureSource({ width: w, height: h }) });
  const frameA = tex(64, 40), frameB = tex(64, 40);
  const maps = new Map([frameA, frameB].map(frame => [frame, {
    inner: tex(140, 92), outer: tex(140, 92), width: 64, height: 40, k: 2, pad: 6
  }]));
  c.buildNpcRankMasks = frame => maps.get(frame) || null;
  c.captureEntityBodyBox = () => {}; // 本測試只驗本體替換後的階級覆光，命中框另由專項驗證。
  const rootNode = new P.Container(), wrap = new P.Container(), body = new P.Sprite(frameA);
  rootNode.addChild(wrap); wrap.addChild(body); body.anchor.set(.5, 1);
  const ent = { id: 'npc', root: rootNode, bodyWrap: wrap, body, data: { elite: true },
    visScale: 2, wx: 0, wy: 0, hitHeight: 64 };
  c.S = { entities: { npc: ent }, lastPos: {} }; c.nowMs = () => 100;
  return { c, P, ent, maps, frameA, frameB };
}

test('NPC階級以boss／tower優先，其次高級菁英與菁英；普通／小兵／召喚物無覆光', () => {
  const { c } = setup();
  for (const data of [{}, { _gRole: 'minion' }, { _gRole: 'summon', _size: 2 }]) assert.equal(c.npcRankStyle(data), null);
  for (const data of [{ elite: true }, { _tier: 'elite' }]) assert.equal(c.npcRankStyle(data).rim, 0x329dff);
  assert.equal(c.npcRankStyle({ elite: true, _tier: 'elite_adv' }).inner, 0xffe878);
  for (const data of [{ isBoss: true, elite: true }, { _tier: 'boss' }, { _tier: 'tower' }]) {
    assert.equal(c.npcRankStyle(data).rim, 0xff3020);
    assert.equal(c.npcRankStyle(data).inner, 0xffb43c);
  }
});

test('封魔塔BOSS依塔區換光色：1~50層藍、51~100層紫、101~150層紅；野外BOSS維持紅', () => {
  const { c } = setup();
  const tower = (extra) => Object.assign({ isBoss: true, towerBoss: true, hell: false, purgatory: false }, extra);
  assert.equal(c.npcRankStyle(tower({})).rim, 0x329dff);
  assert.equal(c.npcRankStyle(tower({ hell: true })).rim, 0xb45cff);
  assert.equal(c.npcRankStyle(tower({ purgatory: true })).rim, 0xff3020);
  assert.equal(c.npcRankStyle({ isBoss: true }).rim, 0xff3020);
  for (const s of [tower({}), tower({ hell: true }), tower({ purgatory: true })]) assert.equal(c.npcRankStyle(s).glow, 1);
});

test('覆光與本體共用bodyWrap；成長、翻面、anchor與非零pivot各點世界位置一致', () => {
  const { c, ent } = setup(), b = ent.body;
  ent.root.position.set(230, 170); ent.root.scale.set(1.3);
  ent.bodyWrap.position.set(-3, 2); ent.bodyWrap.rotation = .34; ent.bodyWrap.scale.set(1.2, .55);
  b.position.set(5, -8); b.rotation = -.2; b.skew.set(.04, -.1); b.pivot.set(3, 5);
  for (const scale of [1, 1.8, -2]) {
    b.scale.set(scale, Math.abs(scale)); b.anchor.set(.3, .85); c.syncNpcRankGlow(ent);
    for (const sp of [ent.rankGlow.outer, ent.rankGlow.inner]) {
      assert.equal(sp.parent, ent.bodyWrap);
      for (const [x, y] of [[0, 0], [32, 20], [64, 40]]) {
        // Sprite局部座標以anchor為原點；mask額外有padding且解析度為本體兩倍。
        const a = b.toGlobal({ x: x - b.anchor.x * 64, y: y - b.anchor.y * 40 });
        const z = sp.toGlobal({ x: x * 2 + 6 - sp.anchor.x * 140, y: y * 2 + 6 - sp.anchor.y * 92 });
        assert.ok(Math.hypot(a.x - z.x, a.y - z.y) < 1e-5);
      }
    }
  }
});

test('換幀使用該幀遮罩；階級／受擊alpha／visible即時同步，缺幀不殘留舊輪廓', () => {
  const { c, ent, maps, frameB, P } = setup();
  c.syncNpcRankGlow(ent); const glow = ent.rankGlow;
  ent.body.texture = frameB; ent.body.alpha = .95; ent.body.visible = false;
  ent.data._tier = 'elite_adv'; c.syncNpcRankGlow(ent);
  assert.equal(ent.rankGlow, glow); assert.equal(glow.inner.texture, maps.get(frameB).inner);
  assert.equal(glow.inner.tint, 0xffe878); assert.equal(glow.inner.alpha, .95 * c.NPC_ELITE_ADV_BLEND_ALPHA); assert.equal(glow.outer.alpha, .95 * c.NPC_ELITE_ADV_GLOW_ALPHA); assert.equal(glow.inner.visible, false);
  ent.data._tier = 'elite'; c.syncNpcRankGlow(ent);
  assert.equal(glow.inner.alpha, .95 * c.NPC_ELITE_BLEND_ALPHA); assert.equal(glow.outer.alpha, .95 * c.NPC_ELITE_GLOW_ALPHA);
  ent.data.isBoss = true; c.syncNpcRankGlow(ent);
  assert.equal(glow.inner.alpha, 0); assert.equal(glow.inner.visible, false); assert.equal(glow.outer.alpha, .95);
  assert.equal(ent.body.alpha, .95);
  ent.body.texture = P.Texture.EMPTY; c.syncNpcRankGlow(ent);
  assert.equal(glow.inner.visible, false); assert.equal(glow.outer.visible, false);
  ent.body.texture = frameB; ent.body.visible = true; c.syncNpcRankGlow(ent);
  assert.equal(glow.inner.visible, false); assert.equal(glow.outer.visible, true);
});

test('野外與三區封魔塔BOSS只顯示外暈，2D／3D換幀與階級切換均保留本體色彩及透明度', () => {
  const bosses = [{ isBoss: true }, { _tier: 'boss' }, { _tier: 'tower' },
    { towerBoss: true }, { towerBoss: true, hell: true }, { towerBoss: true, purgatory: true }];
  for (const is3d of [false, true]) {
    const { c, ent, maps, frameA, frameB } = setup();
    if (is3d) {
      ent.body.hero3d = {};
      c.buildNpc3dRankMasks = body => maps.get(body.texture);
    }
    c.syncNpcRankGlow(ent); // 已有菁英覆色時升成BOSS，也必須移除舊覆色。
    assert.equal(ent.rankGlow.inner.visible, true);
    for (const data of bosses) {
      ent.data = data;
      for (const frame of [frameA, frameB]) {
        ent.body.texture = frame;
        ent.body.tint = 0xb59672;
        for (const alpha of [1, .43]) {
          ent.body.alpha = alpha;
          c.syncNpcRankGlow(ent);
          assert.equal(ent.rankGlow.inner.visible, false);
          assert.equal(ent.rankGlow.inner.alpha, 0);
          assert.equal(ent.rankGlow.outer.visible, true);
          assert.equal(ent.rankGlow.outer.alpha, alpha);
          assert.equal(ent.rankGlow.outer.texture, maps.get(frame).outer);
          assert.ok(ent.bodyWrap.getChildIndex(ent.rankGlow.outer) < ent.bodyWrap.getChildIndex(ent.body));
          assert.equal(ent.body.texture, frame);
          assert.equal(ent.body.tint, 0xb59672);
          assert.equal(ent.body.alpha, alpha);
        }
      }
    }
    ent.data = { elite: true }; c.syncNpcRankGlow(ent);
    assert.equal(ent.rankGlow.inner.visible, true);
    assert.equal(ent.rankGlow.inner.alpha, .43 * c.NPC_ELITE_BLEND_ALPHA);
    assert.ok(ent.bodyWrap.getChildIndex(ent.rankGlow.outer) > ent.bodyWrap.getChildIndex(ent.body));
  }
});

test('圖片晚載替換本體後輪廓更新、成長基準重設；普通怪不建立覆層', () => {
  const { c, ent, P, frameB, maps } = setup();
  c.syncNpcRankGlow(ent); const oldBody = ent.body;
  ent.eliteDeco = { baseScale: 9 };
  c.makeMobBody = () => { const b = new P.Sprite(frameB); b.scale.set(.45); return b; };
  c.refreshMobBody(ent);
  assert.equal(oldBody.destroyed, true); assert.equal(ent.eliteDeco.baseScale, .45);
  assert.equal(ent.rankGlow.inner.texture, maps.get(frameB).inner);
  assert.equal(ent.bodyWrap.children[0], ent.body);
  ent.data = {}; c.syncNpcRankGlow(ent);
  assert.equal(ent.rankGlow, null); assert.equal(ent.bodyWrap.children.length, 1);
});

test('死亡／換場銷毀覆層但不銷毀共用貼圖；重複同步不新增節點', () => {
  const { c, ent, maps, frameA } = setup(); c.syncNpcRankGlow(ent);
  const glow = ent.rankGlow;
  for (let i = 0; i < 600; i++) c.syncNpcRankGlow(ent);
  assert.equal(ent.bodyWrap.children.length, 3);
  ent.root.alpha = .2; ent.bodyWrap.scale.set(1.18, .5);
  assert.equal(glow.outer.parent.parent.alpha, .2);
  c.destroyEntity('npc');
  assert.equal(glow.outer.destroyed, true); assert.equal(glow.inner.destroyed, true);
  assert.equal(maps.get(frameA).inner.destroyed, false); assert.equal(c.S.entities.npc, undefined);
});

test('參數表藍／黃光暈與混色濃度各自獨立套用到外框光暈與內部混色，支援0／1且不影響BOSS或本體', () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'npc-glow-params-'));
  try {
    for (const file of ['tools/apply_params.cjs', 'js/data.js', 'js/formula.js', 'js/combat.js',
      'js/item.js', 'js/player.js', 'js/save.js', 'js/battle-renderer.js', 'js/ui-chest.js', 'js/ui.js',
      'config/CSV/Zones.csv', 'config/CSV/Zone_Stage_Drops.csv', 'config/CSV/Store.csv',
      'config/CSV/system_unlock.csv', 'config/CSV/Equipment_Affix.csv', 'config/CSV/Relics.csv']) {
      const target = path.join(temp, file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(path.join(root, file), target);
    }
    const csv = fs.readFileSync(path.join(root, 'config/CSV/game_parameters.csv'), 'utf8');
    const row = csv.split(/\r?\n/).find(r => r.includes(',8-戰鬥畫面,菁英光暈與混色濃度,'));
    assert.ok(row, 'Excel匯出必須提供菁英光暈與混色濃度列');
    const baseline = setup().c;
    assert.equal(Number(row.split(',')[6]), baseline.NPC_ELITE_GLOW_ALPHA);
    assert.equal(Number(row.split(',')[7]), baseline.NPC_ELITE_ADV_GLOW_ALPHA);
    assert.equal(Number(row.split(',')[8]), baseline.NPC_ELITE_BLEND_ALPHA);
    assert.equal(Number(row.split(',')[9]), baseline.NPC_ELITE_ADV_BLEND_ALPHA);
    for (const [blue, yellow, blueMix, yellowMix] of [[0, 1, 1, 0], [.25, .6, .1, .45]]) {
      const cells = row.split(','); cells[6] = String(blue); cells[7] = String(yellow); cells[8] = String(blueMix); cells[9] = String(yellowMix);
      const csvPath = path.join(temp, 'params.csv');
      fs.writeFileSync(csvPath, csv.replace(row, cells.join(',')));
      const out = execFileSync(process.execPath, ['tools/apply_params.cjs', '--write'], {
        cwd: temp, encoding: 'utf8', env: { ...process.env, PARAMS_CSV: csvPath }
      });
      assert.match(out, /將變更 4、錨點問題 0/);
      const applied = fs.readFileSync(path.join(temp, 'js/battle-renderer.js'), 'utf8');
      const { c, ent } = setup(applied);
      ent.body.alpha = .5;
      for (const [data, glowV, mixV] of [[{ elite: true }, blue, blueMix], [{ _tier: 'elite_adv' }, yellow, yellowMix],
        [{ isBoss: true }, 1, 0]]) {
        ent.data = data; c.syncNpcRankGlow(ent);
        assert.equal(ent.rankGlow.outer.alpha, glowV * .5);
        assert.equal(ent.rankGlow.inner.alpha, mixV * .5);
        assert.equal(ent.body.alpha, .5);
      }
    }
  } finally {
    assert.equal(path.dirname(temp), os.tmpdir());
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
