'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');
const { loadEliteEnv } = require('./helpers/elite-env.cjs');
const { csvParse, csvStringify, readXlsxRows } = require('../tools/config_tables.cjs');
const root = path.resolve(__dirname, '..');
const csvPath = path.join(root, 'config/CSV/Zone_Stage_Drops.csv');
const rows = csvParse(fs.readFileSync(csvPath, 'utf8')).filter(r => r.length > 1);
const head = rows[0];
const COL = name => { const i = head.indexOf(name); assert.ok(i >= 0, '表頭缺少 ' + name); return i; };
const towerRows = rows.slice(1).filter(r => r[0] === 'tower');

/* 封魔塔 BOSS 的裝備掉落只認 Zone_Stage_Drops 的「tower」列（每層一列），不再有區間公式。 */
function expected(floor) {
  const r = towerRows.find(x => Number(x[COL('最低關卡')]) === floor && Number(x[COL('最高關卡')]) === floor);
  assert.ok(r, '表缺少第 ' + floor + ' 層');
  return r[COL('裝備掉落率（品質R0至R11）')].split('|').map(Number);
}

test('封魔塔 150 層每層一列，遊戲讀到的 12 種品質掉落率與 CSV／Excel 一致', () => {
  assert.equal(towerRows.length, 150);
  const xlsx = readXlsxRows(path.join(root, 'config/Excel/Zone_Stage_Drops.xlsx'));
  /* Excel 存的浮點數會帶二進位誤差（10.199999999999999），數值欄以 12 位有效數字比對；含 | 的掉落率字串逐段比對 */
  const norm = (v) => String(v).split('|').map((x) => (x !== '' && isFinite(+x) ? String(+(+x).toPrecision(12)) : x)).join('|');
  assert.deepEqual(xlsx.filter(r => r[0] === 'tower').map(r => r.map(norm)), towerRows.map(r => r.map(norm)), 'Excel 與 CSV 的封魔塔列要一致');
  const c = loadEliteEnv();
  assert.equal(c.RARITIES[10].key, 'chaos');
  for (let floor = 1; floor <= 150; floor++) {
    assert.deepEqual(Array.from(c.towerBossDropFor(floor).equipmentRates), expected(floor), 'floor ' + floor);
  }
  assert.equal(c.towerBossDropFor(151), c.towerBossDropFor(0), '表外樓層一律不掉落');
  assert.ok(c.towerBossDropFor(151).equipmentRates.every(x => x === 0));
});

test('第6與10層傳說0%，11層起10%；混沌與創世各自依實際樓層分界', () => {
  const c = loadEliteEnv();
  for (const [floor, legendary, genesis, chaos] of [
    [1, 0, 0, 0], [6, 0, 0, 0], [10, 0, 0, 0], [11, 10, 0, 0],
    [75, 200, 10, 0], [76, 250, 25, 1], [100, 250, 25, 1],
    [101, 250, 100, 5], [120, 250, 100, 5], [121, 250, 100, 25], [150, 250, 100, 25]
  ]) {
    const rates = c.towerBossDropFor(floor).equipmentRates;
    assert.deepEqual([rates[5], rates[7], rates[10]], [legendary, genesis, chaos], 'floor ' + floor);
  }
});

test('第6層真正勝利結算不發傳說；第76層勝利能生成正式混沌裝備並記錄掉落', () => {
  for (const floor of [6, 76]) {
    const c = loadEliteEnv(), items = [], recorded = [];
    c.G.player.gold = 1e30; c.G.tower.highest = floor - 1;
    c.setTowerAutoAdvance(false);
    c.chance = rate => rate > 0;
    c.pushConveyor = item => items.push(item);
    c.recordLootEquip = (...args) => recorded.push(args);
    c.rwRollTowerRuneDrop = () => [];
    c.startTowerFight(floor);
    c.TOWER.boss = { hp: 0, maxHp: 100, xp: 0 };
    c.endTowerFight(true);
    assert.equal(c.TOWER.result.win, true);
    if (floor === 6) {
      assert.ok(items.length > 0);
      assert.ok(items.every(it => it.rarity < 5));
      assert.ok(!recorded.some(r => r[0] === 5));
    } else {
      const chaos = items.filter(it => it.rarity === 10);
      assert.equal(chaos.length, 1);
      assert.equal(chaos[0].level, c.equipmentTierLevel(c.towerRewardFor(floor, true).itemLevel));
      assert.ok(recorded.some(r => r[0] === 10 && r[1] === 1 && r[2] === 'tower'));
      assert.ok(c.TOWER.result.rewards.some(r => r.includes(c.RARITIES[10].name)));
    }
  }
});

test('混沌沿用掉寶率／部分獎勵乘區與大於100%的必掉加餘數規則', () => {
  const c = loadEliteEnv();
  c.rwRollTowerRuneDrop = () => [];
  const stats = c.getStats(); c.getStats = () => ({ ...stats, loot: 100 });
  const rates = [];
  c.rollDropCount = rate => { rates.push(rate); return 0; };
  c.grantTowerBossRewards(121, false, 0, [], .25);
  const eq = expected(121).filter(r => r > 0).map(r => r * 2 * .25);
  assert.deepEqual(rates.slice(0, eq.length), eq, '裝備先擲骰：掉寶 ×2、部分獎勵 ×0.25');
  const normal = loadEliteEnv(), items = [];
  normal.TOWER_BOSS_DROP_TABLE[121] = Object.assign({}, normal.TOWER_BOSS_DROP_TABLE[121], {
    equipmentRates: Array.from({ length: 12 }, (_, r) => r === 10 ? 250 : 0)
  });
  normal.chance = rate => rate > 0;
  normal.pushConveyor = item => items.push(item);
  normal.rwRollTowerRuneDrop = () => [];
  normal.getStats = () => ({ ...stats, loot: 0 });
  normal.grantTowerBossRewards(121, false, 0);
  assert.equal(items.length, 3);
  assert.ok(items.every(it => it.rarity === 10));
});

test('高塔樓層詳情與BOSS tips共用的裝備顯示包含正確混沌機率，低層不列傳說', () => {
  const c = loadEliteEnv();
  const ui = fs.readFileSync(path.join(root, 'js/ui.js'), 'utf8');
  const start = ui.indexOf('function towerEquipDropRows(');
  vm.runInContext(ui.slice(start, ui.indexOf('\n}', start) + 2), c);
  const label = c.STR(45, c.RARITIES[10].name);
  assert.ok(!c.towerEquipDropRows(6).some(r => r.name.includes(c.RARITIES[5].name)));
  for (const [floor, rate] of [[75, null], [76, '1%'], [100, '1%'], [101, '5%'], [120, '5%'], [121, '25%']]) {
    const row = c.towerEquipDropRows(floor).find(r => r.name === label);
    assert.equal(row && row.rate, rate === null ? undefined : rate, 'floor ' + floor);
  }
});

test('套用器依 Zone_Stage_Drops 逐層產表，並拒絕缺層／重複／負率／欄位數不對', () => {
  const source = fs.readFileSync(path.join(root, 'tools/apply_params.cjs'), 'utf8');
  function apply(mutate) {
    const data = rows.map(r => r.slice());
    mutate(data);
    const csvInput = csvStringify(data);
    const output = [];
    const customFs = Object.create(fs);
    customFs.readFileSync = (file, ...args) => path.resolve(file) === csvPath ? csvInput : fs.readFileSync(file, ...args);
    customFs.writeFileSync = () => { throw Error('試跑測試禁止寫檔'); };
    const exited = {};
    const context = { require: name => name === 'fs' ? customFs : require(name), __dirname: path.join(root, 'tools'),
      process: { argv: [], env: {}, exit() { throw exited; } }, console: { log: (...args) => output.push(args.join(' ')) }, Buffer };
    try { vm.runInNewContext(source, context); } catch (error) { if (error !== exited) throw error; }
    return output.join('\n');
  }
  const towerRow = (data, floor) => data.find(r => r[0] === 'tower' && Number(r[COL('最低關卡')]) === floor);
  // 改第 7 層混沌欄成 12.5，產表要照填
  const out = apply(data => { const r = towerRow(data, 7); const a = r[COL('裝備掉落率（品質R0至R11）')].split('|'); a[10] = '12.5'; r[COL('裝備掉落率（品質R0至R11）')] = a.join('|'); });
  assert.match(out, /\[7,\[[^\]]*,12\.5,0\],/);
  assert.throws(() => apply(data => { data.splice(data.indexOf(towerRow(data, 9)), 1); }), /缺少第 9 層/);
  assert.throws(() => apply(data => { towerRow(data, 9)[COL('最低關卡')] = '8'; }), /最低關卡必須等於最高關卡|樓層重複/);
  assert.throws(() => apply(data => { towerRow(data, 9)[COL('裝備掉落率（品質R0至R11）')] = '0|0|-1|0|0|0|0|0|0|0|0|0'; }), /不得為負/);
  assert.throws(() => apply(data => { towerRow(data, 9)[COL('符文掉落率（階R1至R33）')] = '1|2'; }), /欄位數量錯誤/);
  assert.throws(() => apply(data => { towerRow(data, 9)[COL('邀請券掉落率')] = '101'; }), /0~100/);
  const dryRun = execFileSync(process.execPath, ['tools/apply_params.cjs'], { cwd: root, encoding: 'utf8' });
  // 參數總數隨參數表新增而成長，不釘數量；只要全部一致、沒有變更與錨點問題
  const total = dryRun.match(/對應參數總數：(\d+)（一致 (\d+)/);
  assert.ok(total && Number(total[1]) > 0 && total[1] === total[2], dryRun);
  assert.match(dryRun, /將變更 0、錨點問題 0/);
});
