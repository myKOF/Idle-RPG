/* 強化備用首飾（使用者 2026-12-08，policy.enhanceStash）：
     「換下來的舊裝備已有強化成功率的戒指項鏈不要拆掉，而是留著下次用，強化裝備時換上，平常就卸下」
     「最好是留一個太古的強化成功率且高級的裝備，例如神話級的裝備」
   ① 保留：背包裡帶強化成功率的戒指 2、項鍊 1 依實際加成上鎖；跌出名次的（我們鎖的）解鎖
   ② 換穿：同一輪有強化時，第一條強化前換上、最後一條強化後換回並重新上鎖；門檻條數以換穿後計
   ③ 換不了（同一輪有換首飾、切套）時只留不靠換穿也過得了門檻的強化 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const vm = require('vm');
const { createPolicy } = require(path.join(__dirname, '..', 'scripts/sim/policy.js'));

const STASH = { panel: 'panels.enhStash', keep: { ring: 2, amulet: 1 } };
const LOCK_RULE = { id: 'lock', cmd: 'item.setLock', enhanceStashLock: STASH };
const UP_RULE = { id: 'up', cmd: 'item.upgrade', upgradePriority: {
  equippedRarities: 'panels.inv.equipmentRarities', equipment: 'panels.inv.equipment', capByRarity: [99, 99, 99, 99, 99, 99, 99] } };
const pol = (rules, extra) => createPolicy(Object.assign({ name: 't', decideEveryGameSec: 1, needPanels: [], lists: {},
  enhanceStash: STASH, rules }, extra || {}));

const S = (id, slot, v, n, locked) => ({ id, slot, rarity: 6, level: 100, upgrade: 0, locked: !!locked, n: n || 1, anc: 0, v });
function state(o) {
  const equipment = o.equipment || {};
  return { gameTimeSec: 100, view: {}, panels: {
    enhStash: { worn: o.worn || { ring: null, ring2: null, amulet: null }, bag: o.bag || [], bagTotal: (o.bag || []).length },
    inv: { equipment, equipmentRarities: Object.fromEntries(Object.keys(equipment).map((k) => [k, equipment[k].rarity])) },
    header: { stats: { enhanceSuccess: 0 } }
  } };
}
const brief = (cmds) => cmds.map((c) => c.name + ':' + (c.args.itemId || '') + (c.args.slotKey ? '@' + c.args.slotKey : '') +
  (c.args.locked !== undefined ? '=' + c.args.locked : ''));

test('保留：戒指 2、項鍊 1 依加成上鎖；跌出名次的（自己鎖的）解鎖', () => {
  const p = pol([LOCK_RULE]);
  const bag1 = [S('r-anc', 'ring', 60), S('a1', 'amulet', 40), S('r2', 'ring', 30), S('r3', 'ring', 10)];
  assert.deepEqual(brief(p.decide(state({ bag: bag1 }))).sort(),
    ['item.setLock:a1=true', 'item.setLock:r-anc=true', 'item.setLock:r2=true']);
  /* 下一輪：撿到更好的戒指 r-new，r2 跌出前 2 名 → 解鎖還給背包 */
  const bag2 = [S('r-anc', 'ring', 60, 1, true), S('r-new', 'ring', 50), S('a1', 'amulet', 40, 1, true), S('r2', 'ring', 30, 1, true)];
  const s2 = state({ bag: bag2 }); s2.gameTimeSec = 200;
  assert.deepEqual(brief(p.decide(s2)).sort(), ['item.setLock:r-new=true', 'item.setLock:r2=false']);
});

test('保留：別人（玩家）鎖的不會被解鎖', () => {
  const p = pol([LOCK_RULE]);
  const bag = [S('r1', 'ring', 60, 1, true), S('r2', 'ring', 50, 1, true), S('mine', 'ring', 5, 1, true)];
  assert.deepEqual(brief(p.decide(state({ bag }))), [], '三件都不是這條規則鎖的：不動');
});

test('換穿：第一條強化前換上、最後一條強化後換回並重新上鎖；+20 門檻以換穿後的條數放行', () => {
  const equipment = {
    weapon: { id: 'w', rarity: 6, level: 100, upgrade: 19, affixes: [] },
    ring: { id: 'r-cur', rarity: 6, level: 100, upgrade: 5, affixes: [{ key: 'atkPct' }] }
  };
  const worn = { ring: { id: 'r-cur', slot: 'ring', n: 0, v: 0 }, ring2: null, amulet: null };
  const bag = [S('r-st', 'ring', 55, 1, true)];
  const cmds = pol([UP_RULE]).decide(state({ equipment, worn, bag }));
  assert.deepEqual(brief(cmds), [
    'item.equip:r-st@ring',
    ...brief(cmds.filter((c) => c.name === 'item.upgrade')),
    'item.equip:r-cur@ring', 'item.setLock:r-st=true']);
  assert.ok(cmds.some((c) => c.name === 'item.upgrade' && c.args.itemId === 'w'), '武器 +19 → +20 靠備用戒指那 1 條放行');
});

test('換穿：空的戒指欄換上後改用卸下歸還；身上那件比較強就不換', () => {
  const equipment = { weapon: { id: 'w', rarity: 6, level: 100, upgrade: 3, affixes: [] } };
  const cmds = pol([UP_RULE]).decide(state({ equipment, worn: { ring: null, ring2: null, amulet: null },
    bag: [S('a-st', 'amulet', 30, 1, true)] }));
  assert.deepEqual(brief(cmds).filter((x) => !x.startsWith('item.upgrade')),
    ['item.equip:a-st@amulet', 'item.unequip:a-st', 'item.setLock:a-st=true']);

  const strong = { ring: { id: 'r-cur', slot: 'ring', n: 1, v: 80 }, ring2: { id: 'r-cur2', slot: 'ring', n: 1, v: 70 }, amulet: null };
  const cmds2 = pol([UP_RULE]).decide(state({ equipment, worn: strong, bag: [S('r-st', 'ring', 55, 1, true)] }));
  assert.ok(!cmds2.some((c) => c.name === 'item.equip'), '備用戒指比身上兩枚都弱：不換');
});

test('換穿：沒有強化指令就不換', () => {
  const cmds = pol([LOCK_RULE]).decide(state({ worn: { ring: null, ring2: null, amulet: null }, bag: [S('r-st', 'ring', 55, 1, true)] }));
  assert.ok(!cmds.some((c) => c.name === 'item.equip'));
});

test('換不了（同一輪要換首飾）：只留不靠換穿也過得了門檻的強化', () => {
  const equipment = {
    weapon: { id: 'w', rarity: 6, level: 100, upgrade: 19, affixes: [] },
    helmet: { id: 'h', rarity: 6, level: 100, upgrade: 10, affixes: [] }
  };
  const EQ_RULE = { id: 'eq', cmd: 'item.equip', args: { itemId: 'new-ring', slotKey: 'ring' } };
  const cmds = pol([EQ_RULE, UP_RULE]).decide(state({ equipment, worn: { ring: null, ring2: null, amulet: null },
    bag: [S('r-st', 'ring', 55, 1, true)] }));
  const ups = cmds.filter((c) => c.name === 'item.upgrade').map((c) => c.args.itemId);
  assert.ok(ups.includes('h'), '頭盔 +10 → +11 不需要成功率詞條');
  assert.ok(!ups.includes('w'), '武器 +19 → +20 要靠換穿，這一輪換不了就不送');
  assert.ok(!cmds.some((c) => c.ruleId === 'enhance-stash-swap'));
});

test('七份策略都接上：enhanceStash、needPanels 有 enhStash、保留規則排第一', () => {
  const fs = require('fs');
  for (const f of ['default', 'light', 'moderate', 'heavy', 'lategame', 'extreme', 'extreme.roi']) {
    const p = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'scripts/sim/policy.' + f + '.json'), 'utf8'));
    assert.ok(p.enhanceStash && p.enhanceStash.keep.ring === 2 && p.enhanceStash.keep.amulet === 1, f);
    assert.ok(p.needPanels.includes('enhStash'), f);
    assert.equal(p.rules[0].id, 'enhance-stash-lock', f);
  }
});

test('遊戲實跑：面板依實際加成排序（太古神話 > 一般傳說），換上→強化→換回後原戒指歸位、備用戒指仍上鎖', () => {
  const { createEngine } = require(path.join(__dirname, '..', 'scripts/sim/engine.js'));
  const e = createEngine({ seed: 5 });
  e.boot(null);
  e.stepSeconds(5);
  vm.runInContext(`
    G.player.gold = 1e12; G.player.scrap = 1e12;
    G.equipment.ring = { id: 'cur-ring', kind: 'equip', slot: 'ring', rarity: 5, level: 50, upgrade: 0, affixes: [{ key: 'atkPct', roll: 50 }], sockets: [] };
    G.inventory.push(
      { id: 'st-leg', kind: 'equip', slot: 'ring', rarity: 5, level: 50, upgrade: 0, affixes: [{ key: 'enhanceSuccess', roll: 50 }], sockets: [] },
      { id: 'st-myth', kind: 'equip', slot: 'ring', rarity: 6, level: 50, upgrade: 0, affixes: [{ key: 'enhanceSuccess', roll: 50, ancient: true }], sockets: [] },
      { id: 'plain', kind: 'equip', slot: 'ring', rarity: 6, level: 50, upgrade: 0, affixes: [{ key: 'atkPct', roll: 50 }], sockets: [] });
    markStatsDirty();`, e.ctx);
  const P = JSON.parse(JSON.stringify(e.panel('enhStash')));
  assert.deepEqual(P.bag.map((x) => x.id), ['st-myth', 'st-leg'], '只列帶強化成功率的，太古神話在前');
  assert.ok(P.bag[0].v > P.bag[1].v && P.bag[0].anc === 1);
  assert.equal(P.worn.ring.id, 'cur-ring');

  const run = (cmds) => cmds.map((c) => { const r = e.cmd(c.name, c.args); assert.ok(r && r.ok, c.name + ' 協議拒絕'); return r; });
  const p = pol([LOCK_RULE, { id: 'up', cmd: 'item.upgrade', args: { itemId: 'cur-ring' } }]);
  const st = () => ({ gameTimeSec: e.gameTimeSec(), view: {}, panels: { enhStash: JSON.parse(JSON.stringify(e.panel('enhStash'))), inv: JSON.parse(JSON.stringify(e.panel('inv'))) } });
  const cmds = p.decide(st());
  run(cmds);
  const G = () => JSON.parse(JSON.stringify(vm.runInContext('({ ring: G.equipment.ring && G.equipment.ring.id, ring2: G.equipment.ring2 && G.equipment.ring2.id, ' +
    'bag: G.inventory.filter(function (x) { return /^st-|^cur-/.test(x.id); }).map(function (x) { return x.id + (x.locked ? "#L" : ""); }).sort(), ' +
    'curUp: (G.equipment.ring || {}).upgrade })', e.ctx)));   // vm 物件跨 realm，先轉成本地物件
  const after = G();
  assert.equal(after.ring, 'cur-ring', '原本的戒指換回來了');
  assert.deepEqual(after.bag, ['st-leg#L', 'st-myth#L'], '兩枚備用戒指都回到背包且上鎖');
  assert.ok(cmds.some((c) => c.ruleId === 'enhance-stash-swap'), '有換穿');

  /* 上鎖的備用戒指不會被批次分解 */
  run([{ name: 'item.salvageBulk', args: { maxRarity: 9 } }]);
  assert.deepEqual(G().bag, ['st-leg#L', 'st-myth#L']);
});
