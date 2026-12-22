'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createEngine } = require('../scripts/sim/engine.js');

function setup(seed, onEvents) {
  const engine = createEngine({ seed, onEvents }).boot(null);
  const { ctx } = engine;
  ctx.G.player.gold = 1e18;
  return { engine, ctx };
}

test('每層保留 NPC 表首領，同塔抽樣排除同名、模型變種及備援圖', () => {
  const { ctx } = setup(421);
  for (let floor = 1; floor <= 150; floor++) {
    const count = floor <= 50 ? 1 : floor <= 100 ? 2 : 3;
    const first = (count - 1) * 50 + 1;
    const local = new Map(Array.from({ length: 50 }, (_, i) => ctx.towerBossDefFor(first + i))
      .map(def => [def.id, def]));
    const drawn = new Set();
    for (let attempt = 0; attempt < 12; attempt++) {
      const bosses = ctx.makeTowerBosses(floor);
      assert.equal(bosses.length, count, '第 ' + floor + ' 層');
      const main = bosses[0];
      const original = ctx.towerBossDefFor((floor - 1) % 50 + 1);
      assert.equal(main.npcId, original.id);
      assert.equal(main.img, original.img);
      assert.equal(main.model3d, original.model3d);
      assert.equal(new Set(bosses.map(boss => boss.floatSel)).size, count);
      const names = new Set();
      const images = new Set();
      const models = new Set();
      for (const boss of bosses) {
        const def = local.get(boss.npcId);
        assert.ok(def, '候選必須來自同一座塔');
        const name = def.name.replace(/[ⅠⅡⅢ]+$/, '');
        const image = def.img.replace(/_lv\d+\.png$/, '.png');
        const model = def.model3d?.file.replace(/_lv\d+\.glb$/, '.glb');
        assert.ok(!names.has(name) && !images.has(image) && (!model || !models.has(model)), def.id);
        names.add(name);
        images.add(image);
        if (model) models.add(model);
        assert.equal(boss.img, def.img);
        assert.equal(boss.model3d, def.model3d ?? null);
        for (const key of ['level', 'maxHp', 'atk', 'def', 'mdef', 'hit', 'dodge', 'ctrlRes', 'aspd', 'runSpeed', 'atkRange', 'attr', 'magic', 'elem']) {
          assert.equal(boss[key], main[key], floor + ': ' + key);
        }
        assert.deepEqual(boss.affixes, main.affixes);
        assert.deepEqual(boss.elemAtk, main.elemAtk);
      }
      if (count > 1) drawn.add(bosses[1].npcId);
    }
    if (count > 1) assert.ok(drawn.size > 1, '同一層每次挑戰可以抽到不同外觀');
  }
});

test('Worker 登場快照有獨立站位，三隻都能出手且事件正確定址', () => {
  const events = [];
  const { engine, ctx } = setup(85, batch => events.push(...batch));
  ctx.G.tower.highest = 100;
  assert.equal(engine.cmd('gm.exec', { line: 'god 1' }).result.ok, true);
  assert.equal(engine.cmd('gm.exec', { line: 'damage 0' }).result.ok, true);
  assert.equal(engine.cmd('tower.start', { floor: 101 }).result.active, true);
  const runtime = engine.panel('tower').runtime;
  assert.equal(runtime.bosses.length, 3);
  assert.equal(engine.panel('battle').tower.bosses, runtime.bosses);
  assert.equal(runtime.bosses[0], runtime.boss);
  assert.equal(new Set(runtime.bosses.map(boss => boss.pos.y)).size, 3);
  assert.equal(new Set(runtime.bosses.map(boss => boss._spawnAt)).size, 1);
  const pos = JSON.stringify(runtime.bosses.map(boss => boss.pos));
  engine.stepSeconds(1);
  assert.equal(JSON.stringify(runtime.bosses.map(boss => boss.pos)), pos);
  assert.equal(runtime.elapsed, 0);

  ctx.G.player.loadout = [];
  for (const boss of runtime.bosses) {
    boss.affixes = [];
    boss._el.repoAt = Infinity;
  }
  engine.stepSeconds(12);
  for (const boss of runtime.bosses) {
    assert.ok(events.some(ev => ev.kind === 'act' && ev.act === 'attack' &&
      ev.elId === boss.floatSel && ev.target === 'tp-float'));
    assert.ok(events.some(ev => ev.kind === 'vfx' && ev.sourceId === boss.floatSel));
  }
});

test('擊倒首領後仍保留其退場快照，最後一隻倒下才結算一次', () => {
  const { engine, ctx } = setup(76);
  ctx.G.tower.highest = 100;
  ctx.G.tower.autoAdvance = false;
  const initialGold = ctx.G.player.gold;
  assert.equal(engine.cmd('tower.start', { floor: 101 }).result.active, true);
  const runtime = engine.panel('battle').tower;
  for (const boss of runtime.bosses) boss.affixes = [];
  const [first, second, third] = runtime.bosses;
  const rewards = [];
  ctx.grantTowerBossRewards = (...args) => rewards.push(args);
  first.hp = 0;
  assert.equal(ctx.towerCheckBossDeaths(), false);
  assert.equal(ctx.G.tower.highest, 100);
  assert.equal(runtime.result, null);
  assert.deepEqual(Array.from(ctx.eliteEnemies(), boss => boss.floatSel), [second.floatSel, third.floatSel]);
  assert.deepEqual(Array.from(ctx.legendaryActiveEnemies(), boss => boss.floatSel), [second.floatSel, third.floatSel]);
  assert.equal(engine.panel('battle').tower.bosses[0].hp, 0);
  assert.equal(rewards.length, 0);

  second.hp = 0;
  assert.equal(ctx.towerCheckBossDeaths(), false);
  third.hp = 0;
  assert.equal(ctx.towerCheckBossDeaths(), true);
  assert.equal(ctx.towerCheckBossDeaths(), true);
  assert.equal(ctx.G.tower.highest, 101);
  assert.equal(runtime.result.win, true);
  assert.equal(runtime.result.bossHpPct, 0);
  assert.equal(runtime.result.needDps, (first.maxHp + second.maxHp + third.maxHp) / ctx.towerTimeLimitWithTalents(101));
  assert.equal(ctx.G.player.gold, initialGold - ctx.towerChallengeCost(101));
  assert.equal(rewards.length, 1);
  assert.deepEqual(rewards[0].slice(0, 3), [101, true, first.xp]);
  assert.equal(engine.cmd('tower.confirmResult').ok, true);
  assert.equal(runtime.bosses.length, 0);
  assert.equal(runtime.boss, null);
});
