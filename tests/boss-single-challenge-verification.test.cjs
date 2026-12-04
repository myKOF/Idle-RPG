const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createEngine } = require('../scripts/sim/engine.js');

const root = path.resolve(__dirname, '..');

function loadGameContext(initialZoneProgress) {
  const context = {
    console,
    Math: Object.create(Math),
    UI: { dirty: {} },
    blog() {},
    document: { getElementById() { return null; } }
  };
  context.window = context;
  vm.createContext(context);
  const files = ['js/util.js', 'js/strings_data.js', 'js/strings.js', 'js/data.js', 'js/status.js', 'js/formula.js', 'js/player.js', 'js/battlefield.js', 'js/combat.js', 'js/tasks.js', 'js/save.js'];
  for (const file of files) {
    vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), context, { filename: file });
  }

  context.G = {
    player: { reincarnations: 0, gold: 0 },
    stage: { current: 1, best: 1, kills: 0, autoAdvance: true, zone: 'desert' },
    zoneProgress: initialZoneProgress || { desert: { current: 1, best: 1, cleared: 0 } },
    tower: { active: false }
  };
  context.FIELD.player = { hp: 100, _lockTarget: null };
  return context;
}

test('驗證 1: 第一次到 50 關出 BOSS、打贏推進至 51；手動退回 50 關出菁英怪（骷髏頭圖示、體型較小）', () => {
  const c = loadGameContext({ desert: { current: 50, best: 50, cleared: 49 } });
  c.G.stage.current = 50;
  c.G.stage.best = 50;
  
  // 第一次到 50 關
  c.spawnFieldMonster();
  const m1 = c.FIELD.monsters[0];
  assert.equal(m1.isBoss, true, '第一次進入 50 關應出 BOSS');
  assert.equal(m1.elite, false);
  // 座標制：BOSS 的差別在體型半徑，不再是佔幾格
  assert.equal(c.bfEntityRadius(m1), c.BF_BOSS_RADIUS, 'BOSS 應為 BOSS 體型');

  // 打贏 50 關 BOSS
  c.FIELD._waveClearPending = true;
  c.completeFieldWave({ hp: 100, moveSpeed: 0 });

  assert.equal(c.G.stage.current, 51, '打贏後自動推進到 51');
  assert.equal(c.zoneClearedStage('desert'), 50, 'cleared 紀錄為 50');

  // 手動退回 50 關
  c.G.stage.current = 50;
  c.spawnFieldMonster();
  const m2 = c.FIELD.monsters[0];
  assert.equal(m2.isBoss, false, '手動退回 50 關不應再出 BOSS');
  assert.equal(m2.elite, true, '應出菁英怪');
  // 座標制：BOSS 與菁英的差別在體型半徑，不再是佔幾格
  assert.equal(c.bfEntityRadius(m2), c.BF_BODY_RADIUS, '菁英怪體型不該是 BOSS 尺寸');
});

function bootUnclearedBossStage() {
  const engine = createEngine({ seed: 120404 }).boot(null);
  const c = engine.ctx;
  Object.assign(c.G.stage, { current: 50, best: 50, autoAdvance: true });
  c.G.zoneProgress.desert = { current: 50, best: 50, cleared: 49 };
  return engine;
}

test('第 50 關死亡退回 40 關，復活後直達最高關須等 BOSS 登場並擊敗才通關', () => {
  const engine = bootUnclearedBossStage();
  const c = engine.ctx;
  const task = { type: 'stageClear', param: 'desert', count: 50 };
  engine.step(1);
  assert.equal(engine.panel('battle').field.monsters[0].isBoss, true);

  c.FIELD.player.hp = 0;
  c.onPlayerFieldDeath();
  assert.equal(engine.panel('battle').stage.current, 40);
  assert.equal(c.zoneClearedStage('desert'), 49);
  const reviveTime = c.REVIVE_DIE_SEC + c.REVIVE_DELAY + c.REVIVE_RISE_SEC;
  engine.step(Math.ceil(reviveTime / engine.dt));
  assert.ok(c.FIELD.player.hp > 0);
  assert.equal(engine.cmd('stage.goMax').ok, true);
  engine.step(2);

  const waiting = engine.panel('battle');
  assert.equal(waiting.stage.current, 50);
  assert.equal(waiting.field.monsters.length, 0, 'BOSS 登場前的空檔不生成遠方菁英群');
  assert.equal(c.taskProgressFor(task), 49);

  engine.stepSeconds(c.FIELD_STAGE_SWITCH_DELAY + c.FIELD_ENEMY_ENTER_DELAY);
  const retry = engine.panel('battle');
  assert.equal(retry.stage.current, 50);
  assert.equal(retry.field.monsters.length, 1);
  const boss = retry.field.monsters[0];
  assert.equal(boss.isBoss, true);
  assert.equal(boss._stage, 50);
  assert.equal(boss._enterCd, 0);
  assert.equal(c.taskProgressFor(task), 49);

  boss.hp = 0;
  c.onFieldDeaths();
  engine.step(1);
  assert.equal(engine.panel('battle').stage.current, 51);
  assert.equal(c.taskProgressFor(task), 50);
  assert.equal(engine.cmd('stage.go', { delta: -1 }).ok, true);
  engine.stepSeconds(c.FIELD_STAGE_SWITCH_DELAY + c.FIELD_ENEMY_ENTER_DELAY);
  const farm = engine.panel('battle');
  assert.equal(farm.stage.current, 50);
  assert.equal(farm.field.monsters.some(m => m.hp > 0 && m.isBoss), false);
  assert.equal(farm.field.monsters.some(m => m.hp > 0 && m.elite), true);
});

test('首次 BOSS 通關只計本關 BOSS，場上同關菁英及無關卡標記的敵人仍可正常擊殺', () => {
  const engine = bootUnclearedBossStage();
  const c = engine.ctx;
  c.holdFieldSpawn(c.FIELD_STAGE_SWITCH_DELAY);
  const group = c.spawnEliteWave(true, false, { key: 'desert:1,0', x: c.bfMeterPx(100), y: 0 });
  const elite = group.find(m => m.elite);
  assert.ok(elite);
  assert.equal(elite._stage, 50);
  engine.stepSeconds(c.FIELD_ENEMY_ENTER_DELAY + 2 * engine.dt);
  const gold = c.G.player.gold;
  elite.hp = 0;
  c.onFieldDeaths();
  engine.step(1);
  assert.ok(c.G.player.gold > gold, '菁英擊殺仍照常發放收益');
  assert.equal(engine.panel('battle').stage.current, 50);
  assert.equal(c.zoneClearedStage('desert'), 49);

  const untagged = group.find(m => m.hp > 0);
  assert.ok(untagged);
  delete untagged._stage;
  untagged.hp = 0;
  c.onFieldDeaths();
  engine.step(1);
  assert.equal(engine.panel('battle').stage.current, 50);
  assert.equal(c.zoneClearedStage('desert'), 49);
});

test('驗證 3: 換圖：冰原第 50 關仍出 BOSS（逐圖獨立進度）', () => {
  const c = loadGameContext({
    desert: { current: 51, best: 51, cleared: 50 },
    Icefield: { current: 1, best: 1, cleared: 0 }
  });

  // 荒漠 50 關已通關
  assert.equal(c.isFieldBossDefeated('desert', 50), true);

  // 切換至冰原 50 關
  c.G.stage.zone = 'Icefield';
  c.G.stage.current = 50;
  c.G.stage.best = 50;
  c.spawnFieldMonster();

  assert.equal(c.isFieldBossDefeated('Icefield', 50), false);
  assert.equal(c.FIELD.monsters[0].isBoss, true, '冰原第 50 關仍獨立出 BOSS');
});

test('驗證 4: 主線任務「挑戰荒漠第 50/100 關 BOSS 成功」仍能正常完成', () => {
  const c = loadGameContext({ desert: { current: 50, best: 50, cleared: 49 } });
  c.G.stage.current = 50;
  const taskDef = { type: 'stageClear', param: 'desert', count: 50 };

  assert.equal(c.taskProgressFor(taskDef), 49, '未打贏 BOSS 前進度為 49');

  // 打贏 50 關 BOSS
  c.FIELD._waveClearPending = true;
  c.completeFieldWave({ hp: 100, moveSpeed: 0 });

  assert.equal(c.taskProgressFor(taskDef), 50, '打贏 BOSS 後任務進度達 50/50 成功完成');
});

test('驗證 5: 舊存檔（已推過 100 關）載入後，50/100 關直接出菁英，不跳錯誤', () => {
  const c = loadGameContext();
  const legacySaveData = {
    player: { reincarnations: 0 },
    stage: { zone: 'desert', current: 105, best: 105 },
    zoneProgress: { desert: { current: 105, best: 105 } }
  };

  // 載入舊存檔 (舊存檔中無 cleared 欄位，由 migrateSave 補全為 best - 1，再夾至新上限)
  c.G = c.migrateSave(legacySaveData);

  assert.equal(c.zoneClearedStage('desert'), 100);

  // 檢查 50 關
  c.G.stage.current = 50;
  c.spawnFieldMonster();
  assert.equal(c.FIELD.monsters[0].isBoss, false, '50 關直接出菁英');
  assert.equal(c.FIELD.monsters[0].elite, true);

  // 檢查 100 關
  c.G.stage.current = 100;
  c.spawnFieldMonster();
  assert.equal(c.FIELD.monsters[0].isBoss, false, '100 關直接出菁英');
  assert.equal(c.FIELD.monsters[0].elite, true);
});
