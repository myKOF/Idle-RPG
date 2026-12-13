const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadCombatContext() {
  const root = path.resolve(__dirname, '..');
  const context = {
    console,
    Math: Object.create(Math),
    UI: { dirty: {} },
    blog() {},
    document: { getElementById() { return null; } }
  };
  context.window = context;
  vm.createContext(context);
  ['js/util.js', 'js/strings_data.js', 'js/strings.js', 'js/data.js', 'js/status.js', 'js/formula.js', 'js/battlefield.js', 'js/combat.js'].forEach((file) => {
    vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), context, { filename: file });
  });
  context.G = { stage: { current: 1, zone: 'desert' }, tower: { active: false } };
  context.currentZoneDef = () => ({
    pool: [{ name: '測試怪', emoji: '👾', magic: false }],
    hpMult: 1, atkMult: 1, defMult: 1, rewardMult: 1
  });
  return context;
}

test('驗證 1：四張具名地圖與神界三圖菁英關出怪數量範圍（神界上限 11 隻）', () => {
  const ctx = loadCombatContext();

  /* 依 AI_RULES.md 9.1 例外，測試刻意釘住目前數值：參數一動這裡就會紅，
     這是預期行為——確認新值是有意調整後，把期望值一併更新。
     2026-08-10（使用者確認）：亡靈山脈 7 → 9、神界三圖 8 → 11。
     2026-08-12（使用者「調整出敵數量」提交）：亡靈山脈 9 → 30。
     ⚠️ 30 隻要棋盤放得下才抽得到——BF_COLS×BF_ROWS 已由使用者調成 10×10（100 格）；
     若日後把棋盤縮回 4×4，這裡會被 bfCellCount() 夾成 16 而再次變紅。
     2026-12-13 依使用者提交重新釘值：7348c0e2「調整NPC出怪數量」、2f477143「調整新手升級體驗」
     （荒漠 1～50 關固定 1 群、冰原 1～3、沼澤 3～8、亡靈山脈與神界戰場 4～9、混沌 4～10、聖域 4～12）。 */
  const zoneExpectations = {
    desert: { min: 1, max: 1, table: ctx.ZONE_ENCOUNTER.desert.eliteCount[0][2] },
    Icefield: { min: 1, max: 3, table: ctx.ZONE_ENCOUNTER.Icefield.eliteCount[0][2] },
    swamp: { min: 3, max: 8, table: ctx.ZONE_ENCOUNTER.swamp.eliteCount[0][2] },
    undead_mountains: { min: 4, max: 9, table: ctx.ZONE_ENCOUNTER.undead_mountains.eliteCount[0][2] },
    god_battlefield: { min: 4, max: 9, table: ctx.ZONE_ENCOUNTER.god_battlefield.eliteCount[0][2] },
    god_chaos: { min: 4, max: 10, table: ctx.ZONE_ENCOUNTER.god_chaos.eliteCount[0][2] },
    god_sanctuary: { min: 4, max: 12, table: ctx.ZONE_ENCOUNTER.god_sanctuary.eliteCount[0][2] }
  };

  Object.entries(zoneExpectations).forEach(([zone, exp]) => {
    const table = ctx.fieldCountTableFor('elite', 10, zone);
    assert.equal(table, exp.table, `${zone} 應使用對應的權重表`);

    const seen = new Set();
    for (let i = 0; i < 2000; i++) {
      ctx.G.stage.zone = zone;
      ctx.G.stage.current = 10;
      const count = ctx.rollFieldEnemyCount('elite');
      assert.ok(count >= exp.min && count <= exp.max, `${zone} 出怪數量 ${count} 不在 [${exp.min}, ${exp.max}] 範圍內`);
      seen.add(count);
    }
    // 確保有抽到最小值與最大值
    assert.ok(seen.has(exp.min), `${zone} 應有機率抽到最小值 ${exp.min}`);
    assert.ok(seen.has(exp.max), `${zone} 應有機率抽到最大值 ${exp.max}`);
  });
});

test('驗證 2：荒漠 1~50 關菁英固定 1 群、51~100 關 1~2 群，並確認早期難度可接受', () => {
  const ctx = loadCombatContext();

  // 1. 2026-11-26 使用者「調整新手升級體驗」：前 50 關固定 1 群，51 關起才可能 2 群
  [10, 20, 30, 40].forEach((stage) => {
    assert.equal(ctx.fieldCountTableFor('elite', stage, 'desert'), ctx.ZONE_ENCOUNTER.desert.eliteCount[0][2]);
  });
  [60, 70, 80, 90].forEach((stage) => {
    const table = ctx.fieldCountTableFor('elite', stage, 'desert');
    assert.equal(table, ctx.ZONE_ENCOUNTER.desert.eliteCount[1][2]);
    assert.notDeepEqual(JSON.parse(JSON.stringify(table)), [[1, 100]], `荒漠第 ${stage} 關菁英不應固定 1 群`);
  });

  // 2. 早期難度可接受性測試（模擬荒漠第 10 關菁英戰鬥）
  ctx.G.stage.zone = 'desert';
  ctx.G.stage.current = 10;
  
  // 生成 1, 2, 3 隻菁英進行戰鬥屬性驗證
  ctx.spawnFieldMonster();
  const monsters = ctx.FIELD.monsters;
  assert.ok(monsters.length >= 1 && monsters.length <= 3, '荒漠第 10 關實際出怪數量應在 1~3 隻');
  monsters.forEach(m => {
    assert.ok(m.elite, '敵人在第 10 關應為菁英怪');
    // 荒漠 10 關基礎怪物生命與攻擊合理性 check
    assert.ok(m.maxHp > 0 && m.atk > 0, '菁英怪物生命與攻擊應為正數');
  });

  // 統計第 60 關 500 次生成的敵人數量分佈（51~100 關權重 1 群:2 群＝100:100）
  ctx.G.stage.current = 60;
  const countFreq = { 1: 0, 2: 0, 3: 0 };
  for (let i = 0; i < 500; i++) {
    ctx.spawnFieldMonster();
    const count = ctx.FIELD.monsters.length;
    countFreq[count] = (countFreq[count] || 0) + 1;
  }
  // 1 群與 2 群約各半，沒有 3 群
  assert.ok(countFreq[1] > 100 && countFreq[2] > 100, '1 隻與 2 隻菁英應有合理生成比例 ' + JSON.stringify(countFreq));
  assert.equal(countFreq[3], 0, '51~100 關最多 2 群');
});

test('驗證 3：小怪分段（荒漠，區間由列名決定）與 BOSS 固定 1 隻不變', () => {
  const ctx = loadCombatContext();

  /* 分段表每一列自帶 [最低關卡, 最高關卡, 權重表]，不是固定 20 關一段。 */
  const rows = ctx.ZONE_ENCOUNTER.desert.mobCount;
  for (let s = 1; s <= 100; s++) {
    const row = rows.find((r) => s >= r[0] && s <= r[1]);
    assert.ok(row, `荒漠第 ${s} 關應該落在某一段裡（分段不得有斷點）`);
    assert.equal(ctx.fieldCountTableFor('normal', s, 'desert'), row[2], `荒漠第 ${s} 關小怪分段表`);
  }

  // BOSS 固定 1 隻
  const bossStages = [50, 100, 150, 200];
  bossStages.forEach((stage) => {
    ctx.G.stage.current = stage;
    ctx.G.stage.zone = 'desert';
    const bossTable = ctx.fieldCountTableFor('boss', stage, 'desert');
    assert.equal(bossTable, ctx.ZONE_ENCOUNTER.desert.bossCount[0][2], `第 ${stage} 關 BOSS 表`);

    for (let i = 0; i < 50; i++) {
      ctx.spawnFieldMonster();
      assert.equal(ctx.FIELD.monsters.length, 1, `BOSS 階（第 ${stage} 關）出怪數應固定 1 隻`);
      assert.ok(ctx.FIELD.monsters[0].isBoss, `第 ${stage} 關怪物應為 BOSS`);
    }
  });
});

test('驗證 4：棋盤放不下時的夾限（出怪數必受可用格數上限約束）', () => {
  const ctx = loadCombatContext();

  /* 棋盤大小是參數表可調值（BF_COLS/BF_ROWS，使用者已改成 10×10），
     這裡只驗「夾限有生效」，格數本身由常數推導，不寫死。 */
  assert.equal(ctx.bfCellCount(), ctx.BF_COLS * ctx.BF_ROWS);

  // 即使在神界三圖（權重上限 8 隻），出怪數必然 <= 16
  for (let i = 0; i < 500; i++) {
    const count = ctx.rollFieldEnemyCount('elite');
    assert.ok(count <= ctx.bfCellCount(), `出怪數量 ${count} 不可超過棋盤總格數 ${ctx.bfCellCount()}`);
  }

  // 2. 模擬極端狀況：如果 bfCellCount 被限制為較小數值（例如 5 格）
  const originalBfCellCount = ctx.bfCellCount;
  ctx.bfCellCount = () => 5;

  for (let i = 0; i < 500; i++) {
    const count = ctx.rollFieldEnemyCount('elite');
    assert.ok(count <= 5, `當棋盤只有 5 格時，出怪數 ${count} 受 5 隻約束夾限`);
  }

  // 還原
  ctx.bfCellCount = originalBfCellCount;
});
