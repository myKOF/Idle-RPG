const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadEliteEnv } = require('./helpers/elite-env.cjs');

function assertNear(actual, expected) {
  assert.ok(Math.abs(actual / expected - 1) < 1e-12, `${actual} 應等於 ${expected}`);
}

test('野外 BOSS 依原關卡套用生命、攻擊倍率，上下限皆包含', () => {
  const c = loadEliteEnv();
  for (const [stage, multiplier] of [[1, 0.5], [50, 0.5], [51, 0.75], [100, 0.75], [101, 1], [9999, 1], [10000, 1]]) {
    const base = c.monsterStatsFor(stage, false, false, 2);
    const boss = c.monsterStatsFor(stage, false, true, 2);
    assertNear(boss.hp, base.hp * c.FIELD_BOSS_HP_MULT * multiplier);
    assertNear(boss.atk, base.atk * c.FIELD_BOSS_ATK_MULT * multiplier);
    assertNear(boss.def, base.def * c.FIELD_BOSS_DEF_MULT);
    assertNear(boss.xp, base.xp * c.FIELD_BOSS_REWARD_MULT);
  }
});

test('所有野外地圖實際出怪時，關卡倍率與場景和 NPC 倍率相乘一次', () => {
  const c = loadEliteEnv({ stage: 50 });
  const npc = {
    id: 'field_boss_fixture', name: 'BOSS', hpMult: 2, atkMult: 3,
    statMults: { boss: { hpMult: 4, atkMult: 5 } }
  };
  c.pickZoneMonsterType = () => npc;
  c.equipEliteEnemy = () => {};
  c.FIELD_BOSS_STAGE_MULTIPLIERS = [{ min: 1, max: 50, hp: 0.6, atk: 0.9 }];
  const base = c.monsterStatsFor(50, false, false);
  for (const [key, zone] of Object.entries(c.ZONES)) {
    c.G.stage.zone = key;
    const [boss] = c.spawnFieldMonster();
    assert.equal(boss.isBoss, true, key);
    assertNear(boss.maxHp, base.hp * c.FIELD_BOSS_HP_MULT * 0.6 * zone.hpMult * 2 * 4);
    assert.equal(boss.hp, boss.maxHp);
    assertNear(boss.atk, base.atk * c.FIELD_BOSS_ATK_MULT * 0.9 * zone.atkMult * 3 * 5);
  }
});

test('野外 BOSS 的區間倍率獨立於小怪、菁英和封魔塔', () => {
  const c = loadEliteEnv();
  const stats = () => [
    c.monsterStatsFor(50, false, false, 0),
    c.monsterStatsFor(50, true, false, 0),
    c.bossStatsFor(50, 0)
  ];
  const before = stats();
  c.FIELD_BOSS_STAGE_MULTIPLIERS = [{ min: 1, max: 1000, hp: 0.2, atk: 3 }];
  assert.deepEqual(stats(), before);
});

test('參數工具接受獨立的生命、傷害倍率，拒絕不合法或重疊區間', t => {
  const root = path.resolve(__dirname, '..');
  const source = fs.readFileSync(path.join(root, 'config/CSV/game_parameters.csv'), 'utf8');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'field-boss-params-'));
  const csv = path.join(dir, 'game_parameters.csv');
  t.after(() => {
    fs.unlinkSync(csv);
    fs.rmdirSync(dir);
  });

  function apply(cells) {
    const row = ['312', '0', '4-野外BOSS', '關卡生命及傷害額外倍率', '', '',
      ...cells.map(cell => '"' + cell + '"'), ...Array(12 - cells.length).fill('0')].join(',');
    const pattern = /^\d+,[^,]*,4-野外BOSS,關卡生命及傷害額外倍率,[^\r\n]*/m;
    assert.match(source, pattern);
    fs.writeFileSync(csv, source.replace(pattern, row));
    return spawnSync(process.execPath, [path.join(root, 'tools/apply_params.cjs')], {
      cwd: root, encoding: 'utf8', env: { ...process.env, PARAMS_CSV: csv }
    });
  }

  const valid = apply(['{25～30，0.6，0.9}', '{1~24,0.4,0.8}']);
  assert.equal(valid.status, 0, valid.stderr);
  assert.match(valid.stdout, /min: 1, max: 24, hp: 0\.4, atk: 0\.8.*\n.*min: 25, max: 30, hp: 0\.6, atk: 0\.9/);
  for (const [cells, error] of [
    [['{1~50,0.5}'], /格式錯誤/],
    [['{50~1,0.5,0.5}'], /關卡區間無效/],
    [['{1~50,0,0.5}'], /須為正數/],
    [['{1~50,0.5,0.5}', '{50~100,0.75,0.75}'], /關卡區間重疊/]
  ]) {
    const rejected = apply(cells);
    assert.notEqual(rejected.status, 0);
    assert.match(rejected.stderr, error);
  }
});
