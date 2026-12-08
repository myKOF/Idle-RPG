/* 主動洗強化成功率（使用者 2026-11-29；強化門檻 12-08 起 +20／+30／+40 要身上 1／2／3 條）：
   - 換裝（equipByPower）保住它：拿掉會少於下限的部位不換——評估器只算輸出與存活，算不到這條
   - 補洗目標 jewelEnhance 排在所有詞條目標前面、每件試 300 次（每洗一次中的機率約 1%） */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { createPolicy } = require(path.join(__dirname, '..', 'scripts/sim/policy.js'));

const pol = () => createPolicy({ name: 't', decideEveryGameSec: 1, needPanels: [], lists: {},
  rules: [{ id: 'eq', cmd: 'item.equip', equipByPower: { source: 'panels.eval.slotUpgrades', maxPerDecision: 4,
    equipment: 'panels.inv.equipment', keepAffixes: [{ key: 'enhanceSuccess', min: 1 }] } }] });
const item = (id, keys) => ({ id, affixes: keys.map((k) => ({ key: k })) });
function st(equipment) {
  return { gameTimeSec: 10, view: {}, panels: {
    inv: { equipment },
    eval: { slotUpgrades: {
      ring: { itemId: 'new-ring', worth: true, gain: 30 },
      amulet: { itemId: 'new-amulet', worth: true, gain: 30 } } } } };
}
const equipped = (cmds) => cmds.filter((c) => c.name === 'item.equip').map((c) => c.args.slotKey).sort();

test('身上唯一一條強化成功率在戒指上：戒指不換，項鍊照換', () => {
  const cmds = pol().decide(st({ ring: item('r', ['enhanceSuccess', 'atkFlat']), amulet: item('a', ['atkFlat']) }));
  assert.deepEqual(equipped(cmds), ['amulet']);
});

test('兩件都有強化成功率：拿掉一件還剩一條，兩件都可以換', () => {
  const cmds = pol().decide(st({ ring: item('r', ['enhanceSuccess']), amulet: item('a', ['enhanceSuccess']) }));
  assert.deepEqual(equipped(cmds), ['amulet', 'ring']);
});

/* 使用者 2026-12-08：首飾詞條「寶石鑲嵌率」必備、排第一，強化成功率第二（player_strategy.md §12）。 */
test('極限、極限 ROI、重度：首飾目標依序 jewelGemEff → jewelEnhance、每件試 300 次；換裝規則保住強化成功率', () => {
  for (const f of ['extreme', 'extreme.roi', 'heavy']) {
    const p = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'scripts/sim/policy.' + f + '.json'), 'utf8'));
    const counts = p.targets.filter((t) => t.kind === 'affixCount');
    assert.deepEqual(counts.slice(0, 2).map((t) => t.id), ['jewelGemEff', 'jewelEnhance'], f);
    assert.equal(counts[1].maxTriesPerSlot, 300, f);
    const eb = p.rules.find((r) => r.equipByPower);
    if (eb) assert.deepEqual(eb.equipByPower.keepAffixes, [{ key: 'enhanceSuccess', min: 3 }, { key: 'hit', min: 1 }], f);
  }
});

/* ---- 命中（使用者 2026-12-03：平常固定一條命中詞條；打塔 BOSS 命中率低於 70% 才補貓眼石） ---- */

test('極限、極限 ROI、重度：命中目標是「防具固定一條命中詞條」，不再追野外怪物的閃避', () => {
  for (const f of ['extreme', 'extreme.roi', 'heavy']) {
    const p = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'scripts/sim/policy.' + f + '.json'), 'utf8'));
    const t = p.targets.find((x) => x.id === 'hit');
    assert.equal(t.kind, 'affixCount', f);
    assert.equal(t.affixKey, 'hit', f);
    assert.equal(t.atLeast, 1, f);
    assert.ok(!t.slots.includes('ring') && !t.slots.includes('amulet'), f + '：首飾留給強化成功率等關鍵詞條');
  }
});

test('七份策略：貓眼石分段只在塔 BOSS 命中率（不含貓眼石）低於 70% 時生效，排在後期分段之前', () => {
  const { createPolicy } = require('../scripts/sim/policy');
  for (const f of ['default', 'light', 'moderate', 'heavy', 'lategame', 'extreme', 'extreme.roi']) {
    const p = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'scripts/sim/policy.' + f + '.json'), 'utf8'));
    for (const id of ['gem-convert', 'unsocket-off-priority', 'socket-gems']) {
      const r = p.rules.find((x) => x.id === id);
      const k = Object.keys(r).find((x) => r[x] && r[x].preferByLevel);
      const bands = r[k].preferByLevel;
      const iCat = bands.findIndex((b) => JSON.stringify(b.when || '').includes('towerHitBase'));
      const iLate = bands.findIndex((b) => JSON.stringify(b.when || '') === JSON.stringify([['ctx.stageMax', '>=', 100]]));
      assert.ok(iCat >= 0, f + ' ' + id + ' 有貓眼石分段');
      if (iLate >= 0) assert.ok(iCat < iLate, f + ' ' + id + ' 貓眼石分段在後期分段之前');
      for (const b of bands.filter((x) => JSON.stringify(x.when || '').includes('towerHitBase'))) {
        assert.deepEqual(b.when[0], ['ctx.towerHitBase', 'truthy'],
          f + ' ' + id + '：沒有塔面板時 towerHitBase 是 null，而 null < 70 在 JS 是 true，必須先擋');
      }
    }
  }
  void createPolicy;
});

test('evaluator：塔面板給出下一層 BOSS 閃避與「不含貓眼石」的命中，拔掉貓眼石不改存檔', () => {
  const { createEngine } = require('../scripts/sim/engine');
  const e = createEngine({ seed: 3 }); e.boot(null); e.step(5);
  const G = e.state();
  G.tower.highest = 16;
  G.equipment.helmet = { id: 'h-cat', kind: 'equip', slot: 'helmet', rarity: 4, level: 100, affixes: [],
    sockets: [{ type: 'catseye', level: 8 }, null] };
  const before = JSON.stringify(G.equipment);
  const tp = e.panel('towerFarm');
  const withCat = require('vm').runInContext('computeStats().hit', e.ctx);   // header 面板的屬性有快取，直接問遊戲
  assert.equal(tp.nextFloor, 17);
  assert.ok(tp.nextBossDodge > 200, '第 17 層 BOSS 閃避約 300（遊戲 bossStatsFor）');
  assert.ok(tp.hitNoCatseye < withCat, '拔掉 8 級貓眼石之後命中要比面板低');
  assert.equal(JSON.stringify(G.equipment), before, '評估只讀不寫');
});

/* ---- 首飾品質優先（使用者 2026-11-29：傳說首飾有更優秀的詞條，即便等級較低也先換） ---- */

const jpol = () => createPolicy({ name: 't', decideEveryGameSec: 1, needPanels: [], lists: {},
  rules: [{ id: 'eq', cmd: 'item.equip', equipByPower: { source: 'panels.eval.slotUpgrades', maxPerDecision: 4,
    equipment: 'panels.inv.equipment', keepAffixes: [{ key: 'enhanceSuccess', min: 1 }],
    jewelRarity: { minRarity: 5, candidates: 'panels.eval.jewelCands' } } }] });
const gear = (id, rarity, level, slot) => ({ id, rarity, level, slot: slot || 'ring', affixes: [] });
function jst(equipment, bag, slotUpgrades) {
  const jc = { ring: bag.filter((b) => b.slot === 'ring' && b.rarity >= 5).sort((a, b) => b.level - a.level), amulet: bag.filter((b) => b.slot === 'amulet' && b.rarity >= 5).sort((a, b) => b.level - a.level) };
  return { gameTimeSec: 10, view: {}, panels: { inv: { equipment }, eval: { slotUpgrades: slotUpgrades || {}, jewelCands: jc } } };
}
const eqs = (cmds) => cmds.filter((c) => c.name === 'item.equip').map((c) => c.args.slotKey + '=' + c.args.itemId).sort();

test('首飾不到傳說、背包有傳說：先換上（即使等級較低），兩只戒指不搶同一件', () => {
  const cmds = jpol().decide(jst(
    { ring: gear('r', 4, 100), ring2: gear('r2', 4, 100), amulet: gear('a', 4, 100, 'amulet') },
    [gear('L50a', 5, 50), gear('L50b', 5, 50), gear('L1', 5, 1), gear('E100', 4, 100), gear('A50', 5, 50, 'amulet')]));
  assert.deepEqual(eqs(cmds), ['amulet=A50', 'ring2=L50b', 'ring=L50a']);
});

test('身上首飾已是傳說：評估器提議換回史詩就不採納；換另一件傳說照常', () => {
  const equipment = { ring: gear('r', 5, 50), amulet: gear('a', 5, 50, 'amulet') };
  const cmds = jpol().decide(jst(equipment, [], {
    ring: { itemId: 'E100', worth: true, gain: 40, candRarity: 4 },
    amulet: { itemId: 'L100', worth: true, gain: 40, candRarity: 5 } }));
  assert.deepEqual(eqs(cmds), ['amulet=L100']);
});

test('評估器面板的 jewelCands：背包裡傳說以上的首飾，依裝等排序、鎖定的不列', () => {
  const vm = require('vm');
  const { createEngine } = require(path.join(__dirname, '..', 'scripts/sim/engine.js'));
  const e = createEngine({ seed: 3 });
  e.boot(null);
  e.stepSeconds(5);
  vm.runInContext(`G.inventory.push(
    { id: 'j-r50', kind: 'equip', slot: 'ring', rarity: 5, level: 50, affixes: [], sockets: [] },
    { id: 'j-r100', kind: 'equip', slot: 'ring', rarity: 5, level: 100, affixes: [], sockets: [] },
    { id: 'j-r4', kind: 'equip', slot: 'ring', rarity: 4, level: 150, affixes: [], sockets: [] },
    { id: 'j-lock', kind: 'equip', slot: 'amulet', rarity: 6, level: 150, affixes: [], sockets: [], locked: true },
    { id: 'j-a', kind: 'equip', slot: 'amulet', rarity: 5, level: 1, affixes: [], sockets: [] })`, e.ctx);
  const jc = JSON.parse(JSON.stringify(e.panel('eval').jewelCands));
  assert.deepEqual(jc.ring.map((x) => x.id), ['j-r100', 'j-r50']);
  assert.deepEqual(jc.amulet.map((x) => x.id), ['j-a']);
});

test('七份策略：推塔要命中率（含貓眼石）≥ 50% 且付得起，不拿野外命中率擋', () => {
  for (const f of ['default', 'light', 'moderate', 'heavy', 'lategame', 'extreme', 'extreme.roi']) {
    const p = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'scripts/sim/policy.' + f + '.json'), 'utf8'));
    const r = p.rules.find((x) => x.id === 'tower-auto');
    const conds = JSON.stringify(r.if);
    assert.ok(!conds.includes('ctx.towerHitOk'), f + '：不再用野外命中率擋推塔');
    assert.ok(r.if.some((c) => c[0] === 'ctx.towerHitNow' && c[1] === '>=' && c[2] === 50), f + '：命中率 ≥ 50%');
    assert.ok(r.if.some((c) => c[0] === 'ctx.towerNextCost' && c[1] === '<='), f + '：付得起才推');
  }
});
