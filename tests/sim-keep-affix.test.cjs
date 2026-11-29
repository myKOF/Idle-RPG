/* 主動洗強化成功率（使用者 2026-11-29；強化門檻 +15 起要身上有這條詞條）：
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

test('極限、極限 ROI、重度：jewelEnhance 排在所有詞條目標最前面、每件試 300 次；換裝規則保住強化成功率', () => {
  for (const f of ['extreme', 'extreme.roi', 'heavy']) {
    const p = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'scripts/sim/policy.' + f + '.json'), 'utf8'));
    const counts = p.targets.filter((t) => t.kind === 'affixCount');
    assert.equal(counts[0].id, 'jewelEnhance', f);
    assert.equal(counts[0].maxTriesPerSlot, 300, f);
    const eb = p.rules.find((r) => r.equipByPower);
    if (eb) assert.deepEqual(eb.equipByPower.keepAffixes, [{ key: 'enhanceSuccess', min: 1 }], f);
  }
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
