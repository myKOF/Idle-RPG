const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const protocol = require(path.join(root, 'js/worker/protocol.js'));
const simWorker = fs.readFileSync(path.join(root, 'js/worker/sim.worker.js'), 'utf8');

const VALID_ARG_TYPES = new Set([
  'int', 'num', 'bool', 'str', 'id', 'slots', 'obj', 'any'
]);
const EXPECTED_PANEL_KEYS = [
  'header', 'battle', 'equip', 'inv', 'factory', 'forge',
  'newforge', 'tower', 'gems', 'skills', 'talents', 'task', 'achv'
];
const EXPECTED_COMMAND_COUNTS = {
  stage: 4,
  invasion: 2,
  combat: 2,
  item: 9,
  gem: 17,
  rune: 5,
  player: 7,
  skill: 3,
  skill2: 6,
  talent: 5,
  tower: 7,
  forge: 12,
  newforge: 10,
  factory: 2,
  stats: 1,
  settings: 1,
  ui: 1,
  save: 4,
  app: 1,
  gm: 1,
  task: 1,
  merchant: 2,
  relic: 2,
  chest: 2
};
const SIMULATION_FILES = [
  'util.js', 'strings_data.js', 'strings.js', 'data.js', 'runeword_data.js', 'gem_resonance_data.js', 'relic_data.js', 'relic.js', 'chest_data.js', 'chest.js', 'formula.js', 'stats.js', 'item.js', 'gem_resonance.js', 'runeword.js', 'skills.js',
  'skills2.js', 'talents.js', 'player.js', 'special_rules.js', 'combat.js', 'legendary.js',
  'tower.js', 'demon-realm.js', 'factory.js', 'newforge.js', 'forge.js', 'save.js',
  'tasks.js', 'achievements.js'
];

function baseType(typeSpec) {
  return typeSpec.endsWith('?') ? typeSpec.slice(0, -1) : typeSpec;
}

function validValue(type, limit) {
  if (limit && limit.enum) return limit.enum[0];

  const value = {
    int: 1,
    num: 1.5,
    bool: true,
    str: 'value',
    id: 'id-1',
    ref: { kind: 'plain', type: 'red', lv: 1 },
    slots: [{ type: 'red', lv: 1, n: 1 }],
    obj: { key: 'value' },
    any: { structured: true }
  }[type];

  if (!limit || (type !== 'int' && type !== 'num')) return value;
  if (limit.min !== undefined && value < limit.min) return limit.min;
  if (limit.max !== undefined && value > limit.max) return limit.max;
  return value;
}

function invalidValue(type) {
  return {
    int: 1.5,
    num: Infinity,
    bool: 1,
    str: 1,
    id: '',
    ref: { kind: 'plain', type: 'red', lv: 1.5 },
    slots: [],
    obj: [],
    any: undefined
  }[type];
}

function validArgs(spec) {
  const args = {};
  for (const [name, typeSpec] of Object.entries(spec.args)) {
    if (!typeSpec.endsWith('?')) {
      args[name] = validValue(baseType(typeSpec), spec.limit && spec.limit[name]);
    }
  }
  return args;
}

test('凍結的 Worker 指令表有 107 條且分類數量固定', () => {
  // v8：新增 app.handoff（多分頁交接前先落地並停止模擬），85 → 86
  // v9：移除 visibility 的 pip 欄位（背景休眠機制取消），指令表未變動
  // v10：新增 vfx 事件（技能／增益特效），指令表未變動
  // v11：float 事件新增可選的 delayMs（讓傷害數字對齊命中時機），指令表未變動
  // v12：vfx 事件新增 travelMs（投射物改為等速飛行，時間依距離算），指令表未變動
  // v13：技能融合改造——TICK_VIEW_KEYS 新增 magicScroll、skills 面板新增 mastery/scrolls/fusionCosts，指令表未變動
  // v14：真人軌跡重播——TICK_VIEW_KEYS 新增 simT（模擬時鐘，戰鬥暫停時仍前進），指令表未變動
  // v15：equip 面板新增 affixRules（每種詞條的可用部位與品質門檻，取自 AFFIX_POOL），指令表未變動
  // v16：新增 newforge.upgradePart（熔爐零件升級），86 → 87
  // v17：vfx 事件新增 elem/cat/variant/delayMs 可選欄位與 curse/chain/impact 原型（戰鬥特效酷炫化），指令表未變動
  // v18：主線任務系統——PANEL_KEYS 新增 task、TICK_VIEW_KEYS 新增 taskIdx/taskProg/taskReady、
  //      新增 task.claim（js/tasks.js taskClaim），87 → 88
  // v19：新版主動技能系統——新增 skill2.learn / skill2.downgrade（js/skills2.js），
  //      skills 面板新增 skills2 欄位（tierMax + 各群組各階等級），88 → 90
  // v20：技能施放飄字與重要 VFX 改走低延遲 visual 訊息，不等待一般 tick
  // v22：VFX 環形 area 新增可選 spinRate，讓火狩畫面同步模擬層角速度
  // v23：超神進化（技能第 8 格）——新增 skill2.ultPick、skill2.* 的 tier 上限由 6 放寬到 7、
  //      skills 面板的 skills2 新增 ult 欄位（各群組已選的選項索引與等級），92 → 93
  // v26：VFX 事件新增可選欄位 vfx（角色 → Preset id），值來自技能表／狀態表的特效欄
  // v27：VFX 事件新增可選旗標 presetOnly（只有 Preset 端畫得出來的事件）
  // v36：新增事件種類 act（角色動作；目前只有技能開始施放）
  // v37：星環旋轉編隊的世界幾何。
  // v38：戰鬥面板投影逆轉乾坤的實際可用次數。
  // 2026-09-29 移除舊版技能系統：刪除 skill.learn／maxUpgrade／downgrade／delete／fuse／deleteFusion
  //      六條指令與 'ids' 參數型別（僅融合技使用），93 → 87；skill 分類 9 → 3（只剩裝載欄三條）。
  // v41：吸血／吸魔改定值，passivePanel 移除四個以每秒回復換算的欄位。
  // v42：原子超神進化切換，87 → 88。
  // v43：VFX透傳飛行物本體長度bodyLength，指令數不變。
  // v44：鑲嵌可指定孔位／階級，保留舊呼叫且指令數不變。
  // v45：符文真言——新增 rune.socket／compose／composeAll／dismantle，88 → 92。
  // v46：符文改鑲在專屬符文孔（取代附魔），新增 rune.unsocket，92 → 93。
  // v47：battle 新增技能列權威計時投影，指令數不變。
  // v48：gems 面板新增 runewordSeen（成形過的符文真言），指令數不變。
  // v49：rune.unsocket 改為 rune.erase（抹除符文，扣碎片與精華、不退還），指令數不變。
  // v77：遺物——新增 relic.upgrade，98 → 99。
  // v79：熔爐寶箱——新增 chest.open／chest.upgrade，99 → 101。
  // v80：chest.open 回傳裝備圖示數量，指令數不變。
  // v81：寶箱裝備顯示資料加入實際等級和太古星數。
  // v86：符文批次合成新增可選maxCount，指令數不變。
  // v88：寶箱逐次獎勵與零起算opening箱序，指令數不變。
  // v90：塔戰面板投影完整首領陣容與各自的事件定址，指令數不變。
  // v91：新增 relic.upgradeAll，101 → 102。
  // v92：新增 battle.combatRating，指令數不變。
  // v93：新增 player.adjustAttribute。
  // v94：大量開箱回傳可轉移的獎勵資料。
  // v97：魔軍入侵新增進場與確認結算。
  // v98：魔軍入侵關卡強度與完整獎勵投影。
  assert.equal(protocol.WORKER_PROTOCOL_VERSION, 98);
  assert.equal(protocol.MSG_OUT.VISUAL, 'visual');
  assert.equal(protocol.EVENT_KINDS.VFX, 'vfx');
  assert.equal(protocol.EVENT_KINDS.ACT, 'act');
  const names = Object.keys(protocol.COMMANDS);
  assert.equal(names.length, 107);
  assert.ok(!names.includes('gem.fuse'), 'gem.fuse 屬於已移除的寶石融合功能，不得復活');
  ['skill.learn', 'skill.maxUpgrade', 'skill.downgrade', 'skill.delete', 'skill.fuse', 'skill.deleteFusion']
    .forEach((name) => assert.ok(!names.includes(name), name + ' 屬於已移除的舊技能系統，不得復活'));

  const counts = {};
  for (const name of names) {
    const group = name.split('.')[0];
    counts[group] = (counts[group] || 0) + 1;
  }
  assert.deepEqual(counts, EXPECTED_COMMAND_COUNTS);
});

test('Worker 在每個模擬步驟後低延遲送出視覺事件', () => {
  assert.match(simWorker, /function emitUrgentVisualEvents\(\)[\s\S]*?post\(MSG_OUT\.VISUAL, \{ events: events \}\)/);
  assert.match(simWorker, /simStep\(TICK_MS \/ 1000\);\s*emitUrgentVisualEvents\(\);/);
  assert.match(simWorker, /simStep\(dt\);\s*emitUrgentVisualEvents\(\);/);
});

test('所有指令名稱、fn、args、resolve、limit 與 dirty metadata 格式合法', () => {
  const panelKeys = new Set(protocol.PANEL_KEYS);

  for (const [name, spec] of Object.entries(protocol.COMMANDS)) {
    assert.match(name, /^[a-z][a-z0-9]*\.[a-z][A-Za-z0-9]*$/, `非法指令名稱：${name}`);
    assert.ok(spec && typeof spec === 'object' && !Array.isArray(spec), `${name} spec 必須是物件`);
    assert.ok(spec.fn === null || (typeof spec.fn === 'string' && spec.fn.length > 0), `${name}.fn 非法`);
    assert.ok(spec.args && typeof spec.args === 'object' && !Array.isArray(spec.args), `${name}.args 非法`);
    assert.ok(Array.isArray(spec.dirty), `${name}.dirty 必須是陣列`);

    for (const [argName, typeSpec] of Object.entries(spec.args)) {
      assert.match(argName, /^[A-Za-z_$][A-Za-z0-9_$]*$/, `${name} 有非法參數名`);
      assert.equal(typeof typeSpec, 'string', `${name}.${argName} 型別必須是字串`);
      assert.ok(VALID_ARG_TYPES.has(baseType(typeSpec)), `${name}.${argName} 使用未知型別 ${typeSpec}`);
      assert.ok(!typeSpec.includes('?') || typeSpec.endsWith('?'), `${name}.${argName} 的 ? 只能放在結尾`);
    }

    if (spec.resolve !== undefined) {
      assert.ok(Array.isArray(spec.resolve), `${name}.resolve 必須是陣列`);
      assert.equal(new Set(spec.resolve).size, spec.resolve.length, `${name}.resolve 不得重複`);
      for (const argName of spec.resolve) {
        assert.equal(typeof argName, 'string', `${name}.resolve 的鍵必須是字串`);
        assert.ok(Object.hasOwn(spec.args, argName), `${name}.resolve.${argName} 必須存在於 args`);
      }
    }

    if (spec.limit !== undefined) {
      assert.ok(
        spec.limit && typeof spec.limit === 'object' && !Array.isArray(spec.limit),
        `${name}.limit 必須是物件`
      );
      for (const [argName, limits] of Object.entries(spec.limit)) {
        assert.ok(Object.hasOwn(spec.args, argName), `${name}.limit.${argName} 必須存在於 args`);
        assert.ok(
          limits && typeof limits === 'object' && !Array.isArray(limits),
          `${name}.limit.${argName} 必須是物件`
        );
        assert.ok(Object.keys(limits).length > 0, `${name}.limit.${argName} 不得為空`);
        for (const key of Object.keys(limits)) {
          assert.ok(['enum', 'min', 'max'].includes(key), `${name}.limit.${argName}.${key} 不合法`);
        }
        if (limits.enum !== undefined) {
          assert.ok(
            Array.isArray(limits.enum) && limits.enum.length > 0,
            `${name}.limit.${argName}.enum 必須是非空陣列`
          );
          assert.equal(
            new Set(limits.enum).size,
            limits.enum.length,
            `${name}.limit.${argName}.enum 不得重複`
          );
        }
        if (limits.min !== undefined) {
          assert.equal(typeof limits.min, 'number', `${name}.limit.${argName}.min 必須是數字`);
          assert.ok(Number.isFinite(limits.min), `${name}.limit.${argName}.min 必須有限`);
        }
        if (limits.max !== undefined) {
          assert.equal(typeof limits.max, 'number', `${name}.limit.${argName}.max 必須是數字`);
          assert.ok(Number.isFinite(limits.max), `${name}.limit.${argName}.max 必須有限`);
        }
        if (limits.min !== undefined && limits.max !== undefined) {
          assert.ok(limits.min <= limits.max, `${name}.limit.${argName} 的 min 不得大於 max`);
        }
      }
    }

    assert.equal(new Set(spec.dirty).size, spec.dirty.length, `${name}.dirty 不得重複`);
    for (const panel of spec.dirty) {
      assert.ok(panelKeys.has(panel), `${name}.dirty 含 PANEL_KEYS 以外的鍵 ${panel}`);
    }
  }
});

test('fn 非 null 的指令函式存在於模擬層原始碼', () => {
  const source = SIMULATION_FILES
    .map((file) => fs.readFileSync(path.join(root, 'js', file), 'utf8'))
    .join('\n');

  for (const [name, spec] of Object.entries(protocol.COMMANDS)) {
    if (spec.fn === null) continue;
    const escaped = spec.fn.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const declarations = [
      new RegExp(`function\\s+${escaped}\\s*\\(`),
      new RegExp(`(?:var|let|const)\\s+${escaped}\\s*=`),
      new RegExp(`(?:^|[^A-Za-z0-9_$])${escaped}\\s*=\\s*function\\s*\\(`)
    ];
    assert.ok(
      declarations.some((pattern) => pattern.test(source)),
      `${name}.fn 指向不存在的模擬層函式 ${spec.fn}`
    );
  }
});

test('一般寶石指令不使用不存在的 gemId 實例參數', () => {
  for (const [name, spec] of Object.entries(protocol.COMMANDS)) {
    if (!name.startsWith('gem.')) continue;
    assert.equal(Object.hasOwn(spec.args, 'gemId'), false, `${name} 不得使用 gemId`);
  }
});

test('validateCommand 接受合法參數與省略 optional 參數', () => {
  for (const [name, spec] of Object.entries(protocol.COMMANDS)) {
    assert.equal(protocol.validateCommand(name, validArgs(spec)), null, name);
  }
});

test('validateCommand 拒絕未知指令與缺少 required 參數', () => {
  assert.equal(protocol.validateCommand('missing.command', {}), 'unknown command: missing.command');
  assert.equal(
    protocol.validateCommand('combat.togglePaused', { extra: true }),
    'unexpected arg: combat.togglePaused.extra'
  );

  for (const [name, spec] of Object.entries(protocol.COMMANDS)) {
    const required = Object.entries(spec.args).find(([, typeSpec]) => !typeSpec.endsWith('?'));
    if (!required) continue;
    const [argName] = required;
    const args = validArgs(spec);
    delete args[argName];
    assert.equal(
      protocol.validateCommand(name, args),
      `missing arg: ${name}.${argName}`,
      `${name} 應拒絕缺少 ${argName}`
    );
  }
});

test('validateCommand 拒絕 required 與 optional 參數的錯誤型別', () => {
  for (const [name, spec] of Object.entries(protocol.COMMANDS)) {
    for (const [argName, typeSpec] of Object.entries(spec.args)) {
      const type = baseType(typeSpec);
      if (type === 'any') continue;
      const args = validArgs(spec);
      args[argName] = invalidValue(type);
      assert.equal(
        protocol.validateCommand(name, args),
        `bad arg type: ${name}.${argName} expected ${type}`,
        `${name} 應拒絕 ${argName}:${typeSpec} 的錯誤型別`
      );
    }
  }
});

test('PANEL_KEYS 與模擬層實際 UI.dirty 鍵完全一致', () => {
  const actual = new Set();
  const accessPattern = /UI\.dirty\.([A-Za-z_$][A-Za-z0-9_$]*)/g;

  for (const file of SIMULATION_FILES) {
    const source = fs.readFileSync(path.join(root, 'js', file), 'utf8');
    assert.doesNotMatch(source, /UI\.dirty\s*\[/, `${file} 使用動態 dirty 鍵，無法由協議完整列舉`);
    let match;
    while ((match = accessPattern.exec(source))) actual.add(match[1]);
  }

  assert.deepEqual([...actual].sort(), [...EXPECTED_PANEL_KEYS].sort());
  assert.deepEqual([...protocol.PANEL_KEYS].sort(), [...EXPECTED_PANEL_KEYS].sort());
  assert.equal(new Set(protocol.PANEL_KEYS).size, protocol.PANEL_KEYS.length, 'PANEL_KEYS 不得重複');
  for (const key of EXPECTED_PANEL_KEYS) assert.equal(protocol.isPanelKey(key), true, key);
  assert.equal(protocol.isPanelKey('unknown'), false);
});
