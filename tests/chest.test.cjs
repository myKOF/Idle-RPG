/* 熔爐寶箱（2026-11-12，js/chest.js、js/chest_data.js、config/Excel/Chest.xlsx）
   1. 配置表：CSV 與 chest_data.js 語意一致；解析器擋下壞格；工具內的品質名稱／寶石上限與遊戲一致
   2. 經驗：拆解（doSalvage）依品質累積、首次得經驗才解鎖、滿額換寶箱、上限 9999、五把鑰匙倍率
   3. 升級：a ＋ b^目前等級、扣金幣、金幣不足／滿級不扣
   4. 開啟：數量扣除、每種掉落都能正確發放、雙開戒加倍、幸運符改遺物權重、裝備進熔爐佇列
   5. 存檔淨化、離線接線、文字編號
   數值從 CHESTS 讀或用測試自己注入的寶箱，不寫死表上的數字——設計者調表時測試不該跟著紅。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const { SCHEMAS, csvParse, evalLiteral, extractLiteral } = require('../tools/config_tables.cjs');

function loadGameContext() {
  const context = { console, UI: { dirty: {} }, GT: 0 };
  context.window = context;
  vm.createContext(context);
  ['js/util.js', 'js/strings_data.js', 'js/strings.js', 'js/data.js', 'js/runeword_data.js', 'js/relic_data.js', 'js/relic.js',
   'js/chest_data.js', 'js/chest.js', 'js/status.js', 'js/formula.js', 'js/battlefield.js', 'js/item.js', 'js/runeword.js',
   'js/skills.js', 'js/talents.js', 'js/player.js', 'js/factory.js', 'js/newforge.js', 'js/save.js'].forEach((file) => {
    vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), context, { filename: file });
  });
  context.blog = () => {};
  context.flog = () => {};
  context.addLog = () => {};
  context.FIELD = { player: null, monster: null, monsters: [] };
  context.G = context.newGameState();
  return context;
}
/* 注入一種測試用寶箱（不動表上的寶箱） */
function addTestChest(c, def) {
  const full = Object.assign({ id: 900 + c.CHESTS.length, name: '測試寶箱', quality: 'common', init: true, a: 100, b: 2 }, def);
  c.CHESTS.push(full);
  c.CHEST_BY_ID[full.id] = full;
  return full;
}
const xp12 = (v) => Array(12).fill(v);

function chestItemGroup(c, item, n = 1) {
  return { icon: c.equipIconFile(item), level: item.level, ancientCount: c.getItemAncientCount(item), n };
}

test('Chest 表：CSV 與 chest_data.js 語意一致', () => {
  const rows = csvParse(fs.readFileSync(path.join(root, 'config/CSV/Chest.csv'), 'utf8')).filter((r) => r.some((x) => String(x).trim() !== ''));
  const built = SCHEMAS.Chest.rebuild(rows.slice(1), rows[0]).CHESTS;
  const fromCsv = evalLiteral(extractLiteral(built, 'CHESTS').literal);
  const fromJs = evalLiteral(extractLiteral(fs.readFileSync(path.join(root, 'js/chest_data.js'), 'utf8'), 'CHESTS').literal);
  assert.deepStrictEqual(fromJs, fromCsv, '表改了卻沒跑「套用參數.bat」，或 chest_data.js 被手改');
});

test('Chest 表：五種品質、初始只解鎖普通、各自使用最後一級作為上限', () => {
  const c = loadGameContext();
  assert.deepStrictEqual(Array.from(c.CHESTS, (d) => d.quality), ['common', 'rare', 'epic', 'legendary', 'mythic']);
  assert.deepStrictEqual(Array.from(c.CHESTS, (d) => d.init), [true, false, false, false, false]);
  c.CHESTS.forEach((d) => {
    assert.ok(d.levels.length >= 1);
    assert.equal(c.chestMaxLevel(d), d.levels.length);
    d.levels.forEach((lv) => { assert.equal(lv.xp.length, c.RARITIES.length); assert.ok(lv.drops.length >= 1); });
  });
  assert.equal(c.CHEST_MAX_COUNT, 9999);
});

test('Chest 表：工具內的品質名稱與寶石上限和遊戲一致', () => {
  const c = loadGameContext();
  const tool = fs.readFileSync(path.join(root, 'tools/config_tables.cjs'), 'utf8');
  const names = evalLiteral(/const CHEST_RARITY_NAMES = (\[[^\]]*\]);/.exec(tool)[1]);
  assert.deepStrictEqual(names, Array.from(c.RARITIES, (r) => r.name));
  assert.equal(Number(/const CHEST_GEM_MAX_LEVEL = (\d+);/.exec(tool)[1]), c.GEM_FORGE_MAX_LEVEL);
});

test('Chest 表：解析器擋下壞格、範圍與名稱寫法正確', () => {
  const header = SCHEMAS.Chest.header;
  const base = (drops, over) => {
    const row = Array(header.length).fill('');
    const set = (col, v) => { row[header.findIndex((h) => h.split('\n')[0] === col)] = v; };
    set('編號', '1'); set('寶箱名稱', 'A'); set('寶箱品質', '普通'); set('初始解鎖', '是'); set('等級', '1');
    set('升級金幣a', '10'); set('升級金幣b', '2'); set('寶箱鍛造經驗', '5'); set('開啟掉落數', '1');
    for (let i = 0; i < 12; i++) set('拆解經驗R' + i, '1');
    drops.forEach((d, i) => set('掉落' + (i + 1), d));
    Object.entries(over || {}).forEach(([k, v]) => set(k, v));
    return row;
  };
  const parse = (rows) => evalLiteral(extractLiteral(SCHEMAS.Chest.rebuild(rows, header).CHESTS, 'CHESTS').literal);
  const ok = parse([base(['金幣×100~200=3', '寶石:2~3×2=1', '裝備:傳說:1~2=1', '裝備:3~神話=1', '遺物=0.5', '遺物:1=1', '符文:5=1'])]);
  assert.deepStrictEqual(ok[0].levels[0].drops, [
    { k: 'gold', q: [100, 200], w: 3 }, { k: 'gem', p: [2, 3], q: [2, 2], w: 1 },
    { k: 'equip', p: [5, 5], p2: [1, 2], q: [1, 1], w: 1 }, { k: 'equip', p: [3, 6], q: [1, 1], w: 1 },
    { k: 'relic', q: [1, 1], w: 0.5 }, { k: 'relic', p: [1, 1], q: [1, 1], w: 1 }, { k: 'rune', p: [5, 5], q: [1, 1], w: 1 }
  ]);
  // 第 2 級留白＝沿用第 1 級（含整組掉落）
  const two = parse([base(['金幣=1']), base([], { '寶箱名稱': '', '寶箱品質': '', '初始解鎖': '', '升級金幣a': '', '升級金幣b': '', '寶箱鍛造經驗': '', '開啟掉落數': '', '等級': '2' })]);
  assert.deepStrictEqual(two[0].levels[1], two[0].levels[0]);
  [['金幣'], ['鑽石=1'], ['寶石=1'], ['寶石:11=1'], ['金幣:3=1'], ['金幣=0'], ['金幣=-1'], ['金幣=Infinity'], ['金幣=NaN'], ['裝備:12=1'], ['遺物:9999=1'], ['符文:999=1']].forEach((cells) => {
    assert.throws(() => parse([base(cells)]), undefined, '應拒絕：' + cells[0]);
  });
  for (const rate of [100, 100.5, 150, 200, 250]) {
    const parsed = parse([base(['金幣=' + rate, '遺物=' + rate])]);
    assert.deepEqual(parsed[0].levels[0].drops.map(d => d.w), [rate, rate]);
    const rebuilt = parse(SCHEMAS.Chest.extract('var CHESTS = ' + JSON.stringify(parsed) + ';'));
    assert.deepEqual(rebuilt, parsed, '超過100%的機率匯出再重建不截斷');
  }
  // 開啟掉落數：整數＝固定輪數；a~b＝隨機輪數；0／超過 100／下限大於上限都拒絕；留白沿用上一級
  assert.equal(parse([base(['金幣=1'], { '開啟掉落數': '2' })])[0].levels[0].rolls, 2);
  assert.deepStrictEqual(parse([base(['金幣=1'], { '開啟掉落數': '1~3' })])[0].levels[0].rolls, [1, 3]);
  assert.equal(parse([base(['金幣=1'], { '開啟掉落數': '2~2' })])[0].levels[0].rolls, 2);
  ['0', '101', '3~1', '1.5', 'x'].forEach((v) => {
    assert.throws(() => parse([base(['金幣=1'], { '開啟掉落數': v })]), undefined, '應拒絕開啟掉落數：' + v);
  });
  const inherit = parse([base(['金幣=1'], { '開啟掉落數': '1~3' }), base([], { '寶箱名稱': '', '寶箱品質': '', '初始解鎖': '', '升級金幣a': '', '升級金幣b': '', '寶箱鍛造經驗': '', '開啟掉落數': '', '等級': '2' })]);
  assert.deepStrictEqual(inherit[0].levels[1].rolls, [1, 3]);
  // 匯出（extract）再重建，a~b 不變形
  const schema2 = SCHEMAS.Chest;
  const again = evalLiteral(extractLiteral(schema2.rebuild(schema2.extract('var CHESTS = ' + JSON.stringify(inherit) + ';'), header).CHESTS, 'CHESTS').literal);
  assert.deepStrictEqual(again[0].levels[0].rolls, [1, 3]);
  assert.throws(() => parse([base(['金幣=1']), base(['金幣=1'], { '等級': '2', '寶箱名稱': 'B' })]), /一致/);
  assert.throws(() => parse([base(['金幣=1'], { '等級': '2' })]), /連續/);
});

test('經驗：拆解依品質累積，首次得到經驗才解鎖，滿額換寶箱', () => {
  const c = loadGameContext();
  const [bronze, blue] = c.CHESTS;
  assert.equal(c.chestState(bronze.id).on, true, '青銅開局解鎖');
  assert.equal(c.chestState(blue.id).on, false, '藍色開局未解鎖');
  const r0 = bronze.levels[0].xp.findIndex((v) => v > 0);
  const blueFirst = c.chestUnlockRarity(blue);
  assert.ok(blueFirst > 0);
  // 拆一件藍色寶箱不給經驗的品質：藍色仍鎖著
  for (let r = 0; r < blueFirst; r++) c.doSalvage(c.makeEquipment(1, { rarity: r }), true);
  assert.equal(c.chestState(blue.id).on, false);
  assert.ok(c.chestState(bronze.id).xp > 0 || c.chestState(bronze.id).n > 0, '青銅有拿到經驗');
  c.doSalvage(c.makeEquipment(1, { rarity: blueFirst }), true);
  assert.equal(c.chestState(blue.id).on, true, '第一次得到經驗就解鎖');
  // 換算：恰好補滿所需經驗＝ +1 個
  const st = c.chestState(bronze.id);
  st.xp = 0; st.n = 0;
  const per = bronze.levels[0].xp[r0];
  const need = bronze.levels[0].need;
  c.chestGainSalvageXp(r0, need / per);
  assert.equal(st.n, 1);
  assert.ok(st.xp < 1e-9);
});

test('經驗：每種上限 9999，存滿後經驗停在滿格；鑰匙遺物只放大同品質寶箱的經驗', () => {
  const c = loadGameContext();
  const def = addTestChest(c, { levels: [{ need: 10, xp: xp12(1), rolls: 1, drops: [{ k: 'gold', q: [1, 1], w: 100 }] }] });
  const st = c.chestState(def.id);
  st.n = c.CHEST_MAX_COUNT - 1;
  c.chestGainSalvageXp(0, 35);
  assert.equal(st.n, c.CHEST_MAX_COUNT);
  assert.equal(st.xp, 10, '存滿後經驗停在滿格');
  c.chestOpen(def.id, 1);
  c.chestGainSalvageXp(0, 1);
  assert.equal(st.n, c.CHEST_MAX_COUNT, '開掉一個後下一次拆解立刻補上');

  const key = c.RELIC_BY_EFFECT.chestXpBronze, other = c.RELIC_BY_EFFECT.chestXpFine;
  c.G.player.relics[key.id] = { lv: 1, n: 0 };
  st.n = 0; st.xp = 0;
  def.quality = 'common';
  c.chestGainSalvageXp(0, 1);
  assert.ok(Math.abs(st.xp - (1 + key.levels[0].value / 100)) < 1e-9, '青銅之鑰乘上青銅寶箱的經驗');
  st.n = 0; st.xp = 0;
  def.quality = 'rare';
  c.chestGainSalvageXp(0, 1);
  assert.ok(Math.abs(st.xp - 1) < 1e-9, '青銅之鑰不加成其他品質的寶箱');
  c.G.player.relics[other.id] = { lv: 1, n: 0 };
  st.n = 0; st.xp = 0;
  c.chestGainSalvageXp(0, 1);
  assert.ok(Math.abs(st.xp - (1 + other.levels[0].value / 100)) < 1e-9, '精良之鑰加成精良寶箱');
});

test('升級：a ＋ b^目前等級、扣金幣；金幣不足與滿級不扣', () => {
  const c = loadGameContext();
  const def = c.CHESTS[0];
  const cost = c.chestUpgradeCost(def, 1);
  assert.equal(cost, Math.ceil(def.a + Math.pow(def.b, 1)));
  assert.equal(c.chestUpgradeCost(def, 7), Math.ceil(def.a + Math.pow(def.b, 7)));
  c.G.player.gold = cost - 1;
  assert.equal(c.chestUpgrade(def.id), c.STR(42, c.fmt(cost)));
  assert.equal(c.chestState(def.id).lv, 1);
  c.G.player.gold = cost + 5;
  assert.equal(c.chestUpgrade(def.id), null);
  assert.equal(c.chestState(def.id).lv, 2);
  assert.equal(c.G.player.gold, 5);
  c.chestState(def.id).lv = c.chestMaxLevel(def);
  c.G.player.gold = 1e300;
  assert.equal(c.chestUpgrade(def.id), c.STR(2489, def.name, c.chestMaxLevel(def)));
  assert.equal(c.chestUpgradeCost(def, c.chestMaxLevel(def)), null);
  // 未解鎖不能升級
  assert.equal(c.chestUpgrade(c.CHESTS[1].id), c.STR(2486, c.CHESTS[1].name));
});

test('各寶箱依配置決定上限：Lv.100 可升級、儲存、顯示及由 GM 設定', () => {
  const c = loadGameContext();
  const level = { need: 10, xp: xp12(1), rolls: 1, drops: [{ k: 'gold', q: [5, 5], w: 100 }] };
  const defs = [
    { id: 1, name: 'A', quality: 'common', init: true, a: 2, b: 1, levels: Array(100).fill(level) },
    { id: 2, name: 'B', quality: 'rare', init: true, a: 2, b: 1, levels: Array(20).fill(level) },
  ];
  const schema = SCHEMAS.Chest;
  const rows = schema.extract('var CHESTS = ' + JSON.stringify(defs) + ';');
  vm.runInContext(schema.rebuild(rows, schema.header).CHESTS, c);
  for (const file of ['js/chest.js', 'js/ui-chest.js', 'js/gm_exec.js']) {
    vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), c, { filename: file });
  }
  const [long, short] = c.CHESTS;
  c.G.player.chests = { 1: { lv: 99, on: true }, 2: { lv: 20, on: true } };
  assert.match(c.chestCardHTML(long, c.chestState(1)), /data-chest-upgrade="1"/);
  assert.doesNotMatch(c.chestCardHTML(short, c.chestState(2)), /data-chest-upgrade=/);

  c.G.player.gold = 10;
  assert.equal(c.chestUpgrade(1), null);
  assert.equal(c.G.player.gold, 7);
  assert.equal(c.chestPanelView()[1].lv, 100);
  assert.equal(c.chestUpgrade(1), c.STR(2489, long.name, 100));
  assert.equal(c.G.player.gold, 7);
  assert.match(c.chestCardHTML(long, c.chestState(1)), /Lv\.100/);
  assert.doesNotMatch(c.chestCardHTML(long, c.chestState(1)), /data-chest-upgrade=/);
  const panel = { innerHTML: '', addEventListener() {}, querySelector: () => ({ querySelector: () => null }) };
  c.$id = () => panel;
  c.renderNewForgeChests({ chests: c.chestPanelView() });
  assert.match(panel.innerHTML, /最高 Lv\.100/);

  const saved = JSON.parse(JSON.stringify({ player: { chests: c.G.player.chests } }));
  c.sanitizeChests(saved);
  assert.equal(saved.player.chests[1].lv, 100);
  assert.equal(saved.player.chests[2].lv, 20);

  c.location = { hostname: 'localhost' };
  const result = c.executeGMCommand('chest lv all 99');
  assert.equal(result.ok, true);
  assert.match(result.message, /A.*Lv\.99.*B.*Lv\.20/);
  assert.equal(c.chestState(1).lv, 99);
  assert.equal(c.chestState(2).lv, 20);
});

test('開啟：扣數量、依抽取次數發放；沒有寶箱或未解鎖回錯誤', () => {
  const c = loadGameContext();
  const def = addTestChest(c, { levels: [{ need: 10, xp: xp12(0), rolls: 3, drops: [{ k: 'gold', q: [5, 5], w: 100 }] }] });
  assert.equal(c.chestOpen(def.id, 1), c.STR(2487, def.name));
  c.chestState(def.id).n = 4;
  const gold = c.G.player.gold;
  const res = c.chestOpen(def.id, 99);
  assert.equal(res.opened, 4, '超過持有數時開到持有數');
  assert.equal(c.chestState(def.id).n, 0);
  assert.equal(c.G.player.gold - gold, 4 * 3 * 5);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(res.rewards)), Array.from({ length: 12 }, (_, i) => ({ k: 'gold', n: 5, opening: Math.floor(i / 3) })));
  assert.equal(c.chestOpen(c.CHESTS[1].id, 1), c.STR(2486, c.CHESTS[1].name));
  assert.equal(c.chestOpen(12345, 1), c.STR(2485));
});

test('開啟：每一種掉落都能發放到正確的庫存', () => {
  const c = loadGameContext();
  c.G.factory.autoEquip = false;
  const p = c.G.player;
  const rune = c.RUNES[4];
  const relic = c.RELICS[2];
  const cases = [
    [{ k: 'gold' }, () => p.gold], [{ k: 'scrap' }, () => p.scrap], [{ k: 'essence' }, () => p.essence],
    [{ k: 'ancientEssence' }, () => p.ancientEssence], [{ k: 'dust' }, () => p.dust], [{ k: 'soulOrigin' }, () => p.soulOrigin],
    [{ k: 'invitation' }, () => c.merchantInvitationCount(p)], [{ k: 'skillXp' }, () => p.skillMastery.xp + p.skillMastery.level * 1e9],
    [{ k: 'xp' }, () => p.xp + p.level * 1e12],
    [{ k: 'gem', p: [3, 3] }, () => Object.keys(p.gems).reduce((s, t) => s + (p.gems[t][3] || 0), 0)],
    [{ k: 'rune', p: [5, 5] }, () => p.runes[rune.id] || 0],
    [{ k: 'relic', p: [relic.id, relic.id] }, () => c.relicEntry(relic.id).lv + c.relicEntry(relic.id).n],
    [{ k: 'relic' }, () => Object.keys(p.relics).reduce((s, id) => s + p.relics[id].lv + p.relics[id].n, 0)],
    [{ k: 'equip', p: [4, 4] }, () => c.newForgeTotalQueued() + c.G.inventory.length]
  ];
  cases.forEach(([drop, read]) => {
    const def = addTestChest(c, { levels: [{ need: 10, xp: xp12(0), rolls: 1, drops: [Object.assign({ q: [2, 2], w: 100 }, drop)] }] });
    c.chestState(def.id).n = 1;
    const before = read();
    const res = c.chestOpen(def.id, 1);
    assert.equal(typeof res, 'object', drop.k + ' 開啟失敗：' + res);
    assert.ok(read() > before, drop.k + ' 沒有進庫存');
    assert.ok(res.rewards.length >= 1, drop.k + ' 沒有回報獎勵');
    res.rewards.forEach((rw) => assert.doesNotMatch(c.chestRewardLabel(rw), /\[#|undefined/, drop.k + ' 顯示名稱'));
  });
});

test('開啟：勾選的裝備進熔爐，總佇列滿則由該爐靜默拆解', () => {
  const c = loadGameContext();
  c.G.factory.autoEquip = false;
  const nf = c.G.newForge, furnace = nf.furnaces[0];
  furnace.qualities[6] = true;
  const def = addTestChest(c, { levels: [{ need: 10, xp: xp12(0), rolls: 1, drops: [{ k: 'equip', p: [6, 6], p2: [2, 2], q: [1, 1], w: 100 }] }] });
  c.chestState(def.id).n = 2;
  let res = c.chestOpen(def.id, 1);
  assert.equal(res.equip.forge, 1);
  const queued = nf.queue.at(-1);
  assert.equal(queued.rarity, 6);
  assert.equal(queued.affixes.filter((a) => a.ancient).length, 2, '指定太古條數');
  assert.deepStrictEqual(Array.from(res.rewards[0].items, item => ({ ...item })), [chestItemGroup(c, queued)]);

  const inventoryCount = c.G.inventory.length;
  c.NEW_FORGE_FURNACE_QUEUE_CAP = 1;
  c.NEW_FORGE_QUEUE_CAP = 1;
  c.newForgeRouteQueue();
  assert.equal(furnace.queue[0], queued);
  const salvage = c.newForgeSalvage;
  let salvaged, usedFurnace;
  c.newForgeSalvage = (item, fu, silent) => {
    salvaged = item;
    usedFurnace = fu;
    assert.equal(silent, true);
    return salvage(item, fu, silent);
  };
  const scrap = c.G.player.scrap;
  res = c.chestOpen(def.id, 1);
  assert.equal(res.equip.salvaged, 1);
  assert.equal(res.equip.inv, 0);
  assert.equal(c.G.inventory.length, inventoryCount);
  assert.equal(c.newForgeTotalQueued(), 1);
  assert.equal(usedFurnace, furnace);
  assert.equal(nf.stats.salvaged, 1);
  assert.ok(c.G.player.scrap > scrap, '拆解損益即時入帳');
  assert.deepStrictEqual(Array.from(res.rewards[0].items, item => ({ ...item })), [chestItemGroup(c, salvaged)]);
});

test('全開：未勾選、停用爐與神鑄裝備不佔佇列，勾選品質仍可派發及存讀', () => {
  const { createEngine } = require('../scripts/sim/engine.js');
  const engine = createEngine({ seed: 42 }).boot(null), c = engine.ctx;
  c.setCombatPaused(true);
  c.G.factory.autoEquip = false;
  c.NEW_FORGE_QUEUE_CAP = 3;
  assert.equal(engine.cmd('newforge.addFurnace', {}).result, null);
  const nf = c.G.newForge, [enabled, disabled] = nf.furnaces;
  enabled.qualities.fill(false);
  disabled.qualities.fill(false);
  assert.equal(engine.cmd('newforge.setQuality', { furnaceId: enabled.id, rarity: 6, on: true }).ok, true);
  assert.equal(engine.cmd('newforge.setQuality', { furnaceId: disabled.id, rarity: 1, on: true }).ok, true);
  assert.equal(engine.cmd('newforge.setEnabled', { furnaceId: disabled.id, on: false }).ok, true);
  const drops = [0, 1, 8, 6].map(rarity => ({ k: 'equip', p: [rarity, rarity], q: [1, 1], w: 100 }));
  const def = addTestChest(c, { levels: [{ need: 10, xp: xp12(0), rolls: 1, drops }] });
  c.chestState(def.id).n = 3;

  const res = engine.cmd('chest.open', { chestId: def.id, count: 3 });
  assert.equal(res.ok, true);
  assert.deepEqual({ ...res.result.equip }, { forge: 3, inv: 9, salvaged: 0 });
  assert.deepEqual(Array.from(res.result.rewards, rw => rw.r), [0, 1, 8, 6, 0, 1, 8, 6, 0, 1, 8, 6]);
  assert.equal(c.chestState(def.id).n, 0);
  assert.equal(c.newForgeTotalQueued(), 3);
  assert.equal(nf.stats.kept, 9);
  assert.deepEqual(Array.from(c.G.inventory, it => it.rarity), [0, 0, 0, 1, 1, 1, 8, 8, 8]);
  engine.stepSeconds(c.NEW_FORGE_INTERVAL + 0.1);
  assert.equal(nf.queue.length, 0);
  assert.equal(disabled.queue.length + disabled.belt.length, 0);
  assert.ok(enabled.belt.length > 0 && enabled.belt.every(it => it.rarity === 6));
  const restored = createEngine({ seed: 42 }).boot(JSON.parse(engine.saveJson())).ctx;
  assert.deepEqual(Array.from(restored.G.inventory, it => it.id), Array.from(c.G.inventory, it => it.id));
  assert.deepEqual(Array.from(restored.G.newForge.furnaces[0].belt, it => it.id), Array.from(enabled.belt, it => it.id));
});

test('開啟：自動穿裝仍優先補空欄，留包裝備滿載時沿用保護及靜默拆解', () => {
  const c = loadGameContext();
  const furnace = c.G.newForge.furnaces[0];
  furnace.qualities.fill(false);
  const makeEquipment = c.makeEquipment;
  c.makeEquipment = (stage, opts) => makeEquipment(stage, { ...opts, slot: 'helmet' });
  c.inventoryCapacityWithTalents = () => 1;
  let logged = 0;
  c.flog = () => logged++;
  const drop = { k: 'equip', p: [0, 0], q: [1, 1], w: 100 };
  const def = addTestChest(c, { levels: [{ need: 10, xp: xp12(0), rolls: 1, drops: [drop] }] });
  c.chestState(def.id).n = 4;

  c.G.factory.autoEquip = true;
  furnace.qualities[0] = true;
  c.chestOpen(def.id, 1);
  const equipped = c.G.equipment.helmet;
  assert.equal(equipped.rarity, 0);
  assert.equal(c.newForgeTotalQueued(), 0);

  furnace.qualities[0] = false;
  const res = c.chestOpen(def.id, 1);
  assert.equal(res.equip.inv, 1);
  const ordinary = c.G.inventory[0];
  drop.p = [6, 6];
  assert.equal(c.chestOpen(def.id, 1).equip.inv, 1);
  assert.notEqual(c.G.inventory[0], ordinary);
  const kept = c.G.inventory[0];
  assert.equal(kept.rarity, 6);

  drop.p = [0, 0];
  assert.equal(c.chestOpen(def.id, 1).equip.salvaged, 1);
  assert.equal(c.G.inventory[0], kept);
  assert.equal(c.G.equipment.helmet, equipped);
  assert.equal(logged, 0);
  assert.equal(c.G.factory.stats.salvaged, 2);
});

test('開啟：同品質同圖示的裝備仍逐件保留實際等級及太古星數', () => {
  const c = loadGameContext();
  const original = c.makeEquipment;
  const levels = [200, 200, 250, 200];
  const made = [];
  c.makeEquipment = (stage, opts) => {
    const item = original(stage, { ...opts, level: levels.shift(), slot: 'weapon', weaponType: 'sword1h' });
    made.push(item);
    return item;
  };
  const list = c.chestGrantBag({
    'equip:6:0': { k: 'equip', p: 6, ancient: 0, n: 3 },
    'equip:6:1': { k: 'equip', p: 6, ancient: 1, n: 1 }
  }, { forge: 0, inv: 0, salvaged: 0 });
  const icon = c.equipIconFile(made[0]);
  assert.ok(icon && fs.existsSync(path.join(root, 'images', icon)));
  assert.equal(list.length, 4);
  assert.ok(list.every(rw => rw.r === 6 && rw.n === 1 && rw.opening === 0));
  assert.deepStrictEqual(Array.from(list, rw => ({ ...rw.items[0] })), [
    { icon, level: 200, ancientCount: 0, n: 1 },
    { icon, level: 200, ancientCount: 0, n: 1 },
    { icon, level: 250, ancientCount: 0, n: 1 },
    { icon, level: 200, ancientCount: 1, n: 1 }
  ]);
});

test('Worker開箱依箱／輪／掉落序列出，重複資源不加總且寶石符文遺物裝備逐件呈現', () => {
  const e = require('../scripts/sim/engine').createEngine({ seed: 1206 }).boot(null), c = e.ctx;
  const def = c.CHESTS[0], relic = c.RELICS[0], rune = c.RUNES[0];
  def.levels[0] = { ...def.levels[0], rolls: 2, drops: [
    { k: 'gold', q: [100, 100], w: 100 }, { k: 'scrap', q: [3, 3], w: 100 },
    { k: 'gem', p: [3, 3], q: [2, 2], w: 100 }, { k: 'rune', p: [1, 1], q: [2, 2], w: 100 },
    { k: 'equip', p: [6, 6], p2: [1, 2], q: [2, 2], w: 100 },
    { k: 'relic', p: [relic.id, relic.id], q: [2, 2], w: 100 },
    { k: 'gold', q: [7, 7], w: 100 }
  ] };
  c.chestState(def.id).n = 3;
  c.relicChestDoubleChance = () => 100;
  c.randomGemTypeForLevel = () => 'ruby';
  const before = { gold: c.G.player.gold, scrap: c.G.player.scrap, gems: c.gemCount('ruby', 3), runes: c.G.player.runes[rune.id] || 0 };
  const res = e.cmd('chest.open', { chestId: def.id, count: 3 }).result;
  const perRound = ['gold','scrap',...Array(4).fill('gem'),...Array(4).fill('rune'),...Array(4).fill('equip'),...Array(4).fill('relic'),'gold'];
  assert.deepEqual(Array.from(res.rewards, rw => rw.k), Array.from({ length: 6 }, () => perRound).flat());
  assert.deepEqual(Array.from(res.rewards, rw => rw.opening), Array.from({ length: 3 }, (_, i) => Array(perRound.length * 2).fill(i)).flat());
  assert.deepEqual(Array.from(res.rewards.filter(rw => rw.k === 'gold'), rw => rw.n), Array(6).fill([200, 14]).flat());
  assert.ok(res.rewards.filter(rw => ['gem','rune','equip','relic'].includes(rw.k)).every(rw => rw.n === 1));
  assert.equal(c.G.player.gold - before.gold, 1284);
  assert.equal(c.G.player.scrap - before.scrap, 36);
  assert.equal(c.gemCount('ruby', 3) - before.gems, 24);
  assert.equal(c.G.player.runes[rune.id] - before.runes, 24);
  assert.equal(res.equip.forge + res.equip.inv + res.equip.salvaged, 24);
  assert.equal(c.chestState(def.id).n, 0);
  assert.ok(res.rewards.filter(rw => rw.k === 'equip').every(rw => rw.items.length === 1 && rw.items[0].n === 1 && [1, 2].includes(rw.items[0].ancientCount)));
  assert.ok(c.chestRewardsText(res.rewards).length < 500, '日誌保留摘要，不複製整份逐件清單');
});

test('空箱仍扣數量，後續有獎勵的箱序不被前面的空箱改寫', () => {
  const c=loadGameContext();let roll=0;
  const def=addTestChest(c,{levels:[{need:10,xp:xp12(0),rolls:1,drops:[{k:'gold',q:[5,5],w:50}]}]});
  c.chestState(def.id).n=3;c.relicChestDoubleChance=()=>0;c.chance=()=>++roll===2;
  const res=c.chestOpen(def.id,3);
  assert.equal(res.opened,3);
  assert.equal(c.chestState(def.id).n,0);
  assert.deepEqual(JSON.parse(JSON.stringify(res.rewards)),[{k:'gold',n:5,opening:1}]);
});

test('遺物：雙開戒讓獎勵加倍、幸運符放大遺物格權重', () => {
  const c = loadGameContext();
  const def = addTestChest(c, { levels: [{ need: 10, xp: xp12(0), rolls: 2, drops: [{ k: 'scrap', q: [3, 3], w: 100 }] }] });
  const dbl = c.RELIC_BY_EFFECT.chestDouble;
  c.G.player.relics[dbl.id] = { lv: 1, n: 0 };
  c.chance = (pct) => pct > 0;   // 必定觸發
  c.chestState(def.id).n = 2;
  const scrap = c.G.player.scrap;
  const res = c.chestOpen(def.id, 2);
  assert.equal(res.doubled, 2);
  assert.equal(c.G.player.scrap - scrap, 2 * 2 * 3 * 2);

  // 每格獨立機率：格上的數字就是機率（%），不受其他格影響
  const row = { drops: [{ k: 'gold', q: [1, 1], w: 30 }, { k: 'relic', q: [1, 1], w: 1 }] };
  assert.ok(Math.abs(c.chestDropOdds(row)[0].pct - 30) < 1e-9);
  assert.ok(Math.abs(c.chestDropOdds(row)[1].pct - 1) < 1e-9);
  const luck = c.RELIC_BY_EFFECT.chestRelicChance;
  c.G.player.relics[luck.id] = { lv: 1, n: 0 };
  const w = 1 + luck.levels[0].value / 100;
  assert.ok(Math.abs(c.chestDropOdds(row)[1].pct - w) < 1e-9, '幸運符只放大遺物格');
  assert.ok(Math.abs(c.chestDropOdds(row)[0].pct - 30) < 1e-9);
  // 放大後超過100%保留完整機率，供保底次數及餘數抽選共用。
  assert.equal(c.chestDropOdds({ drops: [{ k: 'relic', q: [1, 1], w: 99 }] })[0].pct, 99 * w);
});

test('開啟：每個掉落格每輪各自獨立擲骰（格與格不互斥、機率就是格上數字）', () => {
  const c = loadGameContext();
  const def = addTestChest(c, { levels: [{ need: 10, xp: xp12(0), rolls: 1, drops: [
    { k: 'gold', q: [10, 10], w: 30 }, { k: 'scrap', q: [1, 1], w: 70 }, { k: 'essence', q: [1, 1], w: 100 }
  ] }] });
  const seen = [];
  c.chance = (pct) => { seen.push(pct); return true; };   // 全部命中：同一輪三格都掉（舊版每輪只會掉一格）
  c.chestState(def.id).n = 1;
  const gold = c.G.player.gold, scrap = c.G.player.scrap, essence = c.G.player.essence;
  const res = c.chestOpen(def.id, 1);
  assert.deepStrictEqual(seen, [30, 70, 100], '每格以自己的機率各擲一次');
  assert.equal(c.G.player.gold - gold, 10);
  assert.equal(c.G.player.scrap - scrap, 1);
  assert.equal(c.G.player.essence - essence, 1);
  assert.equal(res.rewards.length, 3);

  // 全部落空：一輪什麼都沒掉也合法（獎勵為空陣列、仍扣一個寶箱）
  c.chance = () => false;
  c.chestState(def.id).n = 1;
  const none = c.chestOpen(def.id, 1);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(none.rewards)), []);
  assert.equal(none.opened, 1);
  assert.equal(c.chestState(def.id).n, 0);

  // 統計：30% 的格 9000 輪約掉 2700 次（獨立於其他格）
  const real = loadGameContext();
  const d2 = addTestChest(real, { levels: [{ need: 10, xp: xp12(0), rolls: 1, drops: [{ k: 'gold', q: [1, 1], w: 30 }, { k: 'scrap', q: [1, 1], w: 70 }] }] });
  real.chestState(d2.id).n = 9000;
  const g0 = real.G.player.gold, s0 = real.G.player.scrap;
  real.chestOpen(d2.id, 9000);
  const goldHit = real.G.player.gold - g0, scrapHit = real.G.player.scrap - s0;
  assert.ok(Math.abs(goldHit - 2700) < 250, '金幣約 30%，實際 ' + goldHit);
  assert.ok(Math.abs(scrapHit - 6300) < 250, '碎片約 70%，實際 ' + scrapHit);
});

test('累積掉落：150%保底一次加50%，200%兩次，250%兩次加50%，支援小數餘數', () => {
  for (const [rate, hit, expected, checks] of [
    [50, false, 0, [50]], [50, true, 1, [50]], [100, true, 1, [100]],
    [100.5, false, 1, [0.5]], [100.5, true, 2, [0.5]],
    [150, false, 1, [50]], [150, true, 2, [50]],
    [200, false, 2, []], [250, false, 2, [50]], [250, true, 3, [50]]
  ]) {
    const c = loadGameContext(), seen = [];
    const def = addTestChest(c, { levels: [{ need: 10, xp: xp12(0), rolls: 1, drops: [{ k: 'gold', q: [1, 1], w: rate }] }] });
    c.chance = pct => { seen.push(pct); return hit; };
    c.chestState(def.id).n = 1;
    const before = c.G.player.gold, result = c.chestOpen(def.id, 1);
    assert.equal(c.G.player.gold - before, expected, rate + '%');
    assert.equal(result.rewards.length, expected, '每次追加的資源保留獨立格');
    assert.deepEqual(seen, checks, '只對餘數判定；不超過100%維持原擲骰');
    assert.ok(result.rewards.every(rw => rw.n === 1));
  }
});

test('累積掉落：全部物品種類都能發放兩次，實際庫存與逐件結果一致', () => {
  const drops = [
    { k: 'gold' }, { k: 'scrap' }, { k: 'essence' }, { k: 'ancientEssence' }, { k: 'dust' },
    { k: 'soulOrigin' }, { k: 'invitation' }, { k: 'skillXp' }, { k: 'xp' },
    { k: 'gem', p: [3, 3] }, { k: 'rune', p: [1, 1] }, { k: 'equip', p: [6, 6] }, { k: 'relic', p: [1, 1] }
  ];
  for (const drop of drops) {
    const c = loadGameContext();
    c.G.player.level = 201;
    const def = addTestChest(c, { levels: [{ need: 10, xp: xp12(0), rolls: 1, drops: [{ ...drop, q: [1, 1], w: 200 }] }] });
    c.chestState(def.id).n = 1;
    const resource = ['gold', 'scrap', 'essence', 'ancientEssence', 'dust', 'soulOrigin'].includes(drop.k);
    const before = resource ? c.G.player[drop.k] || 0 : 0;
    const result = c.chestOpen(def.id, 1);
    assert.equal(result.rewards.length, 2, drop.k);
    assert.ok(result.rewards.every(rw => rw.k === drop.k && rw.n === 1), drop.k);
    if (resource) assert.equal(c.G.player[drop.k] - before, 2, drop.k);
    if (drop.k === 'relic') assert.deepEqual(JSON.parse(JSON.stringify(c.G.player.relics[1])), { lv: 1, n: 1 });
  }
});

test('累積掉落：每次獨立抽數量及參數，不把首次抽到的數量直接倍乘', () => {
  const c = loadGameContext(), values = [11, 19];
  const def = addTestChest(c, { levels: [{ need: 10, xp: xp12(0), rolls: 1, drops: [{ k: 'gold', q: [10, 20], w: 200 }] }] });
  c.ri = (a, b) => { assert.deepEqual([a, b], [10, 20]); return values.shift(); };
  c.chestState(def.id).n = 1;
  const before = c.G.player.gold, result = c.chestOpen(def.id, 1);
  assert.equal(c.G.player.gold - before, 30);
  assert.deepEqual(Array.from(result.rewards, rw => rw.n), [11, 19]);
  assert.equal(values.length, 0);

  const d = loadGameContext(), tiers = [1, 2];
  const runes = addTestChest(d, { levels: [{ need: 10, xp: xp12(0), rolls: 1, drops: [{ k: 'rune', p: [1, 2], q: [1, 1], w: 200 }] }] });
  d.ri = (a, b) => { if (a === b) return a; assert.deepEqual([a, b], [1, 2]); return tiers.shift(); };
  d.chestState(runes.id).n = 1;
  const out = d.chestOpen(runes.id, 1);
  assert.deepEqual(Array.from(out.rewards, rw => rw.id), [d.RUNES[0].id, d.RUNES[1].id]);
});

test('累積掉落：幸運符加成後不截斷，雙開戒、輪數與批次相乘且順序保持', () => {
  const c = loadGameContext();
  const def = addTestChest(c, { levels: [{ need: 10, xp: xp12(0), rolls: 2, drops: [
    { k: 'gold', q: [1, 1], w: 150 }, { k: 'scrap', q: [2, 2], w: 200 }, { k: 'relic', p: [1, 1], q: [1, 1], w: 75 }
  ] }] });
  c.relicChestRelicChanceMult = () => 2;
  c.relicChestDoubleChance = () => 100;
  c.chance = pct => pct > 0;
  c.chestState(def.id).n = 2;
  const gold = c.G.player.gold, scrap = c.G.player.scrap;
  const result = c.chestOpen(def.id, 2);
  assert.equal(result.doubled, 2);
  assert.equal(c.G.player.gold - gold, 2 * 2 * 2 * 2);
  assert.equal(c.G.player.scrap - scrap, 2 * 2 * 2 * 2 * 2);
  const round = ['gold', 'gold', 'scrap', 'scrap', 'relic', 'relic', 'relic', 'relic'];
  assert.deepEqual(Array.from(result.rewards, rw => rw.k), [...round, ...round, ...round, ...round]);
  assert.ok(result.rewards.slice(0, round.length * 2).every(rw => rw.opening === 0));
  assert.ok(result.rewards.slice(round.length * 2).every(rw => rw.opening === 1));
  assert.deepEqual(JSON.parse(JSON.stringify(c.G.player.relics[1])), { lv: 1, n: 15 });
  const odds = c.chestDropOdds(def.levels[0]);
  assert.deepEqual(Array.from(odds, o => o.pct), [150, 200, 150]);
});

test('累積掉落：提示顯示完整機率，正式Worker指令發放且存讀不重領', () => {
  const { createEngine } = require('../scripts/sim/engine.js');
  const e = createEngine({ seed: 8 }).boot(null), c = e.ctx;
  c.setCombatPaused(true);
  const def = addTestChest(c, { levels: [{ need: 10, xp: xp12(0), rolls: 1, drops: [{ k: 'scrap', q: [3, 3], w: 200 }] }] });
  c.chestState(def.id).n = 1;
  const before = c.G.player.scrap;
  const result = c.runCommand('chest.open', { chestId: def.id, count: 1 });
  assert.equal(result.result.opened, 1);
  assert.equal(c.G.player.scrap - before, 6);
  assert.deepEqual(Array.from(result.result.rewards, rw => rw.n), [3, 3]);
  const loaded = createEngine({ seed: 8 }).boot(JSON.parse(e.saveJson()));
  assert.equal(loaded.ctx.G.player.scrap, c.G.player.scrap);

  vm.runInContext(fs.readFileSync(path.join(root, 'js/ui-chest.js'), 'utf8'), c);
  assert.match(c.chestDropTipHTML(def, c.chestState(def.id)), /200\.0%/);
});

test('開啟掉落數：整數＝固定輪數；[a,b]＝每個寶箱各自在 a~b 輪間隨機', () => {
  const c = loadGameContext();
  const fixed = addTestChest(c, { levels: [{ need: 10, xp: xp12(0), rolls: 2, drops: [{ k: 'gold', q: [1, 1], w: 100 }] }] });
  c.chestState(fixed.id).n = 5;
  const g0 = c.G.player.gold;
  c.chestOpen(fixed.id, 5);
  assert.equal(c.G.player.gold - g0, 5 * 2, '填 2＝每個寶箱擲 2 輪');

  const ranged = addTestChest(c, { levels: [{ need: 10, xp: xp12(0), rolls: [1, 3], drops: [{ k: 'gold', q: [1, 1], w: 100 }] }] });
  assert.deepStrictEqual(Array.from(c.chestRollsRange(ranged.levels[0])), [1, 3]);
  assert.equal(c.chestRollsText(ranged.levels[0]), '1~3');
  assert.equal(c.chestRollsText(fixed.levels[0]), '2');
  const counts = new Set();
  for (let i = 0; i < 300; i++) {
    c.chestState(ranged.id).n = 1;
    const before = c.G.player.gold;
    c.chestOpen(ranged.id, 1);
    counts.add(c.G.player.gold - before);
  }
  assert.deepStrictEqual(Array.from(counts).sort(), [1, 2, 3], '輪數只會是 1、2、3，且三種都出現過');
});

test('存檔淨化：壞值修正、未知編號保留、新局有空的 chests', () => {
  const c = loadGameContext();
  assert.deepStrictEqual(JSON.parse(JSON.stringify(c.newGameState().player.chests)), {});
  const aboveMax = c.chestMaxLevel(c.CHESTS[0]) + 1;
  const data = { player: { chests: { 1: { lv: aboveMax, xp: -5, n: 1e9, on: 'x' }, 2: 'bad', 777: { lv: 3 } } } };
  c.sanitizeChests(data);
  const ch = data.player.chests;
  assert.deepStrictEqual(JSON.parse(JSON.stringify(ch[1])), { lv: c.chestMaxLevel(c.CHESTS[0]), xp: 0, n: c.CHEST_MAX_COUNT, on: true });
  assert.equal(ch[2], undefined);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(ch[777])), { lv: 3 });
  const bad = { player: { chests: [] } };
  c.sanitizeChests(bad);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(bad.player.chests)), {});
});

test('接線：拆解入口、離線結算、存檔遷移、Worker 面板與載入順序', () => {
  const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
  assert.match(read('js/factory.js'), /chestGainSalvageXp\(it\.rarity\)/);
  const save = read('js/save.js');
  assert.match(save, /overflow\.forEach\(function \(count, rarity\) \{ chestGainSalvageXp\(rarity, count\); \}\)/,
    '離線滿載折算依品質與件數補發鍛造經驗');
  assert.match(save, /chestCountsSnapshot\(\)/);
  assert.match(save, /sanitizeChests\(data\)/);
  const worker = read('js/worker/sim.worker.js');
  assert.match(worker, /chests: typeof chestPanelView === 'function' \? chestPanelView\(\) : \{\}/);
  assert.ok(worker.indexOf("'../chest.js") > worker.indexOf("'../relic.js"), 'chest.js 要在 relic.js 之後載入');
  const html = read('index.html');
  ['src="js/chest_data.js', 'src="js/chest.js', 'src="js/ui-chest.js', 'href="css/chest.css', 'id="nf-chests"'].forEach((s) => assert.ok(html.includes(s), 'index.html 缺 ' + s));
  assert.ok(html.indexOf('src="js/chest.js') > html.indexOf('src="js/relic.js'));
  assert.ok(html.indexOf('src="js/ui-chest.js') > html.indexOf('src="js/ui-relic.js'), 'ui-chest 用到 ui-relic 的 relicIconPath');
  assert.ok(html.indexOf('id="nf-chests"') < html.indexOf('id="nf-furnaces"'), '寶箱區在熔爐清單上方');
});

test('文字：寶箱用到的 String 編號都存在', () => {
  const c = loadGameContext();
  const ids = new Set();
  ['js/chest.js', 'js/ui-chest.js'].forEach((f) => {
    for (const m of fs.readFileSync(path.join(root, f), 'utf8').matchAll(/STR\((\d+)/g)) ids.add(Number(m[1]));
  });
  ids.forEach((id) => assert.doesNotMatch(c.STR(id), /^\[#/, 'String 表缺 ' + id));
});
