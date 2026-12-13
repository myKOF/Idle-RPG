/* 野外裝備掉落表：唯一來源為 Zone_Stage_Drops.csv 的地圖／關卡區間。 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');

function loadContext() {
  const context = { console, Math };
  vm.createContext(context);
  for (const file of ['js/strings_data.js', 'js/strings.js', 'js/data.js', 'js/status.js', 'js/formula.js']) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, file), 'utf8'), context, { filename: file });
  }
  return context;
}
function plain(v) { return JSON.parse(JSON.stringify(v)); }
function parseCsvLine(line) {
  const out = [];
  let cur = '', quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (quoted && line[i + 1] === '"') { cur += '"'; i++; }
      else quoted = !quoted;
    } else if (ch === ',' && !quoted) { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out;
}
function readZoneDrops() {
  const lines = fs.readFileSync(path.join(ROOT, 'config/CSV/Zone_Stage_Drops.csv'), 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/).filter(Boolean);
  const header = parseCsvLine(lines[0]);
  const idx = Object.fromEntries(header.map((name, i) => [name, i]));
  return lines.slice(1).map(parseCsvLine).filter((row) => row[idx['地圖識別碼']] !== 'tower').map((row) => ({   // tower＝封魔塔 BOSS 逐層掉落，另有測試
    zone: row[idx['地圖識別碼']],
    min: Number(row[idx['最低關卡']]),
    max: Number(row[idx['最高關卡']]),
    rates: row[idx['裝備掉落率（品質R0至R11）']].split('|').map(Number)
  }));
}

test('地圖掉落表集中管理 R0～R11 裝備掉落率', () => {
  const context = loadContext();
  const config = readZoneDrops();
  const table = plain(context.ZONE_STAGE_DROP_TABLE);

  // 關卡區間數隨使用者調整 Excel 變動（11-04 為 77 筆，現 79 筆），逐列比對才是重點
  assert.ok(config.length >= 77, '關卡區間 ' + config.length + ' 筆');
  assert.deepEqual(Object.keys(table), ['desert', 'Icefield', 'mist_forest', 'lava_mountain', 'swamp', 'thunder_peak', 'undead_mountains', 'god_battlefield', 'god_chaos', 'god_sanctuary']);
  for (const row of config) {
    assert.equal(row.rates.length, 12, row.zone + ' ' + row.min + ' 應有 R0～R11 共 12 欄');
    assert.deepEqual(
      table[row.zone].find((item) => item.min === row.min && item.max === row.max).equipmentRates,
      row.rates,
      row.zone + ' ' + row.min + '~' + row.max + ' 裝備掉落率不一致'
    );
  }
});

test('地圖／關卡邊界查表與 CSV 一致，混沌 R10 由 Zone_Stage_Drops 控制', () => {
  const context = loadContext();
  const config = readZoneDrops();
  for (const row of config) {
    const expected = config
      .filter((candidate) => candidate.zone === row.zone && row.min >= candidate.min && row.min <= candidate.max)
      .reduce((sum, candidate) => sum.map((value, index) => value + candidate.rates[index]), Array(12).fill(0));
    assert.deepEqual(
      plain(context.fieldDropRatesFor(row.min, 1, row.zone)),
      expected,
      row.zone + ' 關卡 ' + row.min + ' 查表錯誤'
    );
  }
  /* 區間中段與邊界抽查（混沌 R10 數值由使用者調整，改由 CSV 推導）：查表結果等於所有涵蓋該關的列逐欄相加 */
  const chaosAt = (stage, zone) => config.filter((r) => r.zone === zone && stage >= r.min && stage <= r.max).reduce((n, r) => n + r.rates[10], 0);
  for (const [stage, zone] of [[412, 'god_battlefield'], [413, 'god_battlefield'], [425, 'god_chaos'], [426, 'god_chaos'], [451, 'god_sanctuary']]) {
    assert.equal(context.fieldDropRatesFor(stage, 1, zone)[10], chaosAt(stage, zone), zone + ' ' + stage + ' 混沌掉率');
  }
  assert.equal(context.fieldDropRatesFor(412, 1, 'god_battlefield')[10], 0, '太古戰場不掉混沌');
});

test('重疊的地圖／關卡列按裝備、寶石與材料欄位逐欄相加', () => {
  const context = loadContext();
  context.ZONE_STAGE_DROP_TABLE.overlap_fixture = [
    {
      min: 20, max: 99,
      equipmentRates: [35, 20, 15, 5, 1, 0, 0, 0, 0, 0, 0],
      materials: { gemRates: [1, 0, 0, 0, 0], bookRate: 2, ancientEssenceRate: 3, dustRate: 4, partRate: 5 }
    },
    {
      min: 40, max: 49,
      equipmentRates: [0, 0, 0, 0, 2, 0, 0, 0, 0, 0, 0],
      materials: { gemRates: [0, 1, 0, 0, 0], bookRate: 3, ancientEssenceRate: 4, dustRate: 5, partRate: 6 }
    }
  ];

  assert.deepEqual(
    plain(context.fieldDropRatesFor(30, 1, 'overlap_fixture')),
    [35, 20, 15, 5, 1, 0, 0, 0, 0, 0, 0]
  );
  assert.deepEqual(
    plain(context.fieldDropRatesFor(40, 1, 'overlap_fixture')),
    [35, 20, 15, 5, 3, 0, 0, 0, 0, 0, 0]
  );
  assert.deepEqual(
    plain(context.fieldMaterialConfigFor('overlap_fixture', 40)),
      // 野外零件掉落已移除，材料表不再提供 partRate。
      { gemRates: [1, 1, 0, 0, 0], bookRate: 5, ancientEssenceRate: 7, dustRate: 9, runeRates: [] }
  );
});

test('game_parameters 不再保留地圖掉落重複列', () => {
  const csv = fs.readFileSync(path.join(ROOT, 'config/CSV/game_parameters.csv'), 'utf8');
  assert.doesNotMatch(csv, /5-野外裝備掉落/);
  assert.doesNotMatch(csv, /5-野外寶石掉落/);
  assert.doesNotMatch(csv, /5-野外材料/);
});
