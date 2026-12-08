/* 策略選擇器的回歸測試。

   這裡守的兩個 bug 都是**靜默失敗**：不會拋錯、不會有警告，13 個部位裡只有 2 個壞掉，
   看報表完全正常。沒有測試就只能靠人盯著存檔一格一格對。

   1. 換裝選擇器曾把「部位鍵去掉結尾數字」當成基礎部位（/\d+$/）。
      那段程式碼原本寫在樣板字串裡，反斜線被吃掉變成 /d+$/，
      於是 ring2 / weapon2 對不到背包物品，那兩個部位永遠不換裝。
      → 直譯器改放獨立 .js 檔（policy_interpreter.js），並改以遊戲提供的 item.slots 判斷。

   2. 修好 (1) 之後又踩到反面：雙手武器被塞進 weapon2，
      而遊戲為了騰出副手會把主手卸下（js/player.js:291），結果主手變空。
      → 部位歸屬一律以 equipSlotsForItem() 匯出的 item.slots 為準。 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { createPolicy } = require('../scripts/sim/policy.js');

function makePolicy(rules) {
  return createPolicy({ name: 'test', decideEveryGameSec: 1, needPanels: ['inv'], lists: {}, rules });
}

const EQUIP_RULE = {
  id: 'eq', cmd: 'item.equip',
  bestPerSlot: { items: 'panels.inv.items', equippedScores: 'panels.inv.equipmentScores' }
};

function invPanel({ items, scores, rarities, equipment }) {
  return { items, equipmentScores: scores, equipmentRarities: rarities, equipment: equipment || {} };
}

test('換裝：ring2 這種帶數字的部位鍵也要能對到背包物品', () => {
  const p = makePolicy([EQUIP_RULE]);
  const cmds = p.decide({
    gameTimeSec: 100,
    panels: {
      inv: invPanel({
        items: [{ id: 'r1', slot: 'ring', slots: ['ring', 'ring2'], rarity: 3, score: 50 }],
        scores: { ring: 90, ring2: 0 },
        rarities: { ring: 3, ring2: -1 }
      })
    }
  });
  const slots = cmds.filter((c) => c.name === 'item.equip').map((c) => c.args.slotKey);
  assert.deepEqual(slots, ['ring2'],
    'ring 已有更好的裝備不該換；ring2 是空的，必須換上——先前這裡因為正規表示式的反斜線被吃掉而永遠不會觸發');
});

test('換裝：雙手武器不得被裝進副手（會害主手被卸下）', () => {
  const p = makePolicy([EQUIP_RULE]);
  const cmds = p.decide({
    gameTimeSec: 100,
    panels: {
      inv: invPanel({
        /* equipSlotsForItem() 對雙手武器只回 ['weapon'] */
        items: [{ id: 'w1', slot: 'weapon', slots: ['weapon'], rarity: 3, score: 50 }],
        scores: { weapon: 90, weapon2: 0 },
        rarities: { weapon: 3, weapon2: -1 }
      })
    }
  });
  const slots = cmds.filter((c) => c.name === 'item.equip').map((c) => c.args.slotKey);
  assert.deepEqual(slots, [],
    '雙手武器的合法部位只有 weapon，主手已有更好的就不該再塞進 weapon2');
});

test('換裝：優先序是 品質 >> 等級 >> 太古數 >> 評分', () => {
  const p = makePolicy([EQUIP_RULE]);
  const decide = (bagItem, equipped) => p.decide({
    gameTimeSec: 100,
    panels: { inv: {
      items: [Object.assign({ id: 'x', slot: 'helmet', slots: ['helmet'] }, bagItem)],
      equipmentScores: { helmet: equipped.score || 0 },
      equipmentRarities: { helmet: equipped.rarity },
      equipment: { helmet: Object.assign({ id: 'cur' }, equipped) }
    } }
  }).length > 0;

  assert.equal(decide({ rarity: 3, level: 1, ancientCount: 0, score: 10 },
    { rarity: 2, level: 50, ancientCount: 5, score: 999 }), true,
    '品質高一階就換，即使等級、太古、評分全部落後——品質決定插槽數與附魔欄數，換不回來');

  assert.equal(decide({ rarity: 3, level: 50, ancientCount: 0, score: 10 },
    { rarity: 3, level: 1, ancientCount: 5, score: 999 }), true,
    '同品質比等級，等級贏就換');

  assert.equal(decide({ rarity: 3, level: 50, ancientCount: 2, score: 10 },
    { rarity: 3, level: 50, ancientCount: 1, score: 999 }), true,
    '品質等級都同就比太古數');

  assert.equal(decide({ rarity: 3, level: 50, ancientCount: 1, score: 10 },
    { rarity: 3, level: 50, ancientCount: 1, score: 999 }), false,
    '前三層全同才看評分——評分只是平手裁判');
});

test('換裝：只知道身上那件的品質與評分時，不得憑空在等級那層勝出', () => {
  /* 面板沒給完整物件時，等級與太古數是 null＝無從比較，要當平手往下看。
     當成 -1 的話任何有等級的候選都會直接勝出，把「評分較低就不換」整條架空。 */
  const p = makePolicy([EQUIP_RULE]);
  const cmds = p.decide({
    gameTimeSec: 100,
    panels: { inv: invPanel({
      items: [{ id: 'r1', slot: 'ring', slots: ['ring'], rarity: 3, level: 1, score: 50 }],
      scores: { ring: 90 }, rarities: { ring: 3 }
    }) }
  });
  assert.deepEqual(cmds, [], '同品質、等級無從比較、評分較低——不該換');
});

test('換裝：遊戲說被占用的部位不裝（主手是雙手武器時的副手）', () => {
  /* 不跳過的話會無限來回：副手空著→裝匕首→雙手主手被擠下→再裝雙手主手→副手被擠下。
     實測 6 小時 65 次，每次都回成功，報表看不出來；是領任務時發現進度一格一格掉才抓到。 */
  const p = makePolicy([Object.assign({}, EQUIP_RULE, { bestPerSlot: Object.assign({}, EQUIP_RULE.bestPerSlot, { blocked: 'panels.equipRules.blocked' }) })]);
  const state = (blocked) => ({
    gameTimeSec: 100,
    panels: {
      equipRules: { blocked },
      inv: invPanel({
        items: [{ id: 'd1', slot: 'weapon', slots: ['weapon', 'weapon2'], rarity: 3, score: 50 }],
        scores: { weapon: 90, weapon2: 0 }, rarities: { weapon: 3, weapon2: -1 }
      })
    }
  });
  assert.deepEqual(p.decide(state({ weapon2: true })), [], '副手被雙手主手占用：不該裝');
  assert.equal(p.decide(state({})).length, 1, '沒被占用時照常把更好的裝上');
});

test('強化：低品質依上限表停手，身上最高品質不設上限', () => {
  const rule = {
    id: 'up', cmd: 'item.upgrade',
    upgradePriority: {
      equippedRarities: 'panels.inv.equipmentRarities',
      equipment: 'panels.inv.equipment',
      capByRarity: [0, 0, 6, 11]
    }
  };
  const p = makePolicy([rule]);
  const cmds = p.decide({
    gameTimeSec: 100,
    panels: {
      inv: invPanel({
        items: [],
        scores: {},
        rarities: { helmet: 3, chest: 2, boots: 2, belt: 1 },
        equipment: {
          helmet: { id: 'h', upgrade: 13 },   // 最高品質：無上限，仍要繼續（第 15 級起遊戲要求強化成功率詞條，所以用 13）
          chest: { id: 'c', upgrade: 5 },     // R2 未達 6：要強化
          boots: { id: 'b', upgrade: 6 },     // R2 已達 6：停手
          belt: { id: 'be', upgrade: 0 }      // R1 上限 0：不強化
        }
      })
    }
  });
  const ids = cmds.filter((c) => c.name === 'item.upgrade').map((c) => c.args.itemId).sort();
  assert.deepEqual(ids, ['c', 'h'],
    '只有「最高品質」與「未達該品質上限」的部位該被強化');
});

test('強化：上限表沒列到的品質視為不強化，不能變成無限強化', () => {
  const rule = {
    id: 'up', cmd: 'item.upgrade',
    upgradePriority: {
      equippedRarities: 'panels.inv.equipmentRarities',
      equipment: 'panels.inv.equipment',
      capByRarity: [0, 0]            // 只列到 R1
    }
  };
  const p = makePolicy([rule]);
  const cmds = p.decide({
    gameTimeSec: 100,
    panels: {
      inv: invPanel({
        items: [], scores: {},
        rarities: { helmet: 5, chest: 3 },
        equipment: { helmet: { id: 'h', upgrade: 0 }, chest: { id: 'c', upgrade: 0 } }
      })
    }
  });
  const ids = cmds.filter((c) => c.name === 'item.upgrade').map((c) => c.args.itemId);
  assert.deepEqual(ids, ['h'],
    'R3 沒列在表上應視為不強化；只有最高品質 R5 該被強化——忘了填表不該變成資源黑洞');
});

const EVEN = {
  stepLow: 1, highFrom: 20, stepHigh: 1, stepHighWithSuccess: 5, successAffix: 'enhanceSuccess',
  priority: [['weapon', 'amulet'], ['gloves', 'belt'], ['helmet', 'chest']]
};
function evenUpgrade(equipment) {
  const rarities = {};
  for (const k of Object.keys(equipment)) rarities[k] = 5;          // 全是最高品質：不受上限表影響，單看平均機制
  const p = makePolicy([{
    id: 'up', cmd: 'item.upgrade',
    upgradePriority: { equippedRarities: 'panels.inv.equipmentRarities', equipment: 'panels.inv.equipment', capByRarity: [], even: EVEN }
  }]);
  const cmds = p.decide({ gameTimeSec: 100, panels: { inv: invPanel({ items: [], scores: {}, rarities, equipment }) } });
  return cmds.filter((c) => c.name === 'item.upgrade').map((c) => c.args.itemId);
}
const eq = (o) => { const r = {}; for (const [k, lv] of Object.entries(o)) r[k] = { id: k, upgrade: lv, affixes: [] }; return r; };

test('平均強化：只強化等級低於本輪目標的部位，沒有誰能跑到別人前面', () => {
  /* 胸甲已經 +17，武器 +0：本輪目標是 +1，只有等級最低的那幾件該動。 */
  const ids = evenUpgrade(eq({ weapon: 0, amulet: 0, gloves: 0, belt: 0, helmet: 0, chest: 17 }));
  assert.ok(!ids.includes('chest'), '胸甲 +17 遠高於本輪目標，不該再強化');
  assert.equal(ids.length, 5);
});

test('平均強化：資源不夠時依序是 武器與首飾 → 手套腰帶 → 防具', () => {
  const ids = evenUpgrade(eq({ chest: 0, helmet: 0, belt: 0, gloves: 0, amulet: 0, weapon: 0 }));
  assert.equal(ids.length, 6);
  const rank = (s) => (['weapon', 'amulet'].includes(s) ? 0 : ['gloves', 'belt'].includes(s) ? 1 : 2);
  const ranks = ids.map(rank);
  assert.deepEqual(ranks, ranks.slice().sort((a, b) => a - b), '送出順序必須依優先組');
});

test('平均強化：整體到齊才進下一級（全 +1 之後才輪到 +2）', () => {
  assert.deepEqual(evenUpgrade(eq({ weapon: 1, amulet: 1, gloves: 1, belt: 1, helmet: 1, chest: 1 })).length, 6, '全員 +1 → 全員都要去 +2');
  assert.deepEqual(evenUpgrade(eq({ weapon: 2, amulet: 1, gloves: 2, belt: 2, helmet: 2, chest: 2 })), ['amulet'], '只剩一件落後，只動它');
});

test('平均強化：+15 起遊戲要求身上有強化成功率詞條，沒有就一件都不送（送了必被拒）', () => {
  const ids = evenUpgrade(eq({ weapon: 20, amulet: 20, gloves: 21, belt: 22, helmet: 22, chest: 22 }));
  assert.deepEqual(ids, [], '沒有任何強化成功率詞條：+15 以上的部位都被遊戲門檻擋住');
});

test('平均強化：有強化成功率詞條時，+20 以內照 1 為單位平均', () => {
  const e = eq({ weapon: 16, amulet: 16, gloves: 17, belt: 18, helmet: 18, chest: 18 });
  e.amulet.affixes = [{ key: 'enhanceSuccess' }];
  const ids = evenUpgrade(e);
  assert.deepEqual(ids.sort(), ['amulet', 'weapon'], '目標是 +17，只有 +16 的兩件該動');
});

test('平均強化：+20 以上有強化成功率詞條，放寬到 5 為單位', () => {
  const e = eq({ weapon: 20, amulet: 20, gloves: 22, belt: 22, helmet: 22, chest: 22 });
  e.amulet.affixes = [{ key: 'enhanceSuccess' }];
  const ids = evenUpgrade(e);
  assert.equal(ids.length, 6, '目標拉到 +25：全員都低於它，都要強化');
});

test('鑲寶石：只鑲手上真的有的種類，且不超過庫存', () => {
  const rule = {
    id: 'sock', cmd: 'gem.socket',
    socketEmpty: {
      equipment: 'panels.inv.equipment', gems: 'panels.gems.gems',
      preferTypes: ['garnet', 'ruby']          // garnet 沒貨，應退到 ruby
    }
  };
  const p = makePolicy([rule]);
  const cmds = p.decide({
    gameTimeSec: 100,
    panels: {
      inv: { equipment: {
        helmet: { id: 'h', sockets: [null, null] },
        chest: { id: 'c', sockets: [null] },
        boots: { id: 'b', sockets: [{ type: 'ruby', level: 1 }] }   // 已鑲滿
      } },
      gems: { gems: { ruby: { 1: 2 }, garnet: { 1: 0 } } }          // ruby 只有 2 顆
    }
  });
  assert.deepEqual(cmds.map((c) => c.args.type), ['ruby', 'ruby'],
    'garnet 庫存為 0 應退回 ruby——寫死種類時遊戲只會回「沒有這種寶石」');
  assert.deepEqual(cmds.map((c) => c.args.itemId), ['h', 'c'],
    '只鑲有空槽的部位，且送出數量不得超過庫存 2 顆');
});

/* ---- 分段策略（player_strategy.md 的寶石鑲嵌順序與技能升級優先順序）----
   分段的邊界是角色等級，錯段不會報錯，只會整場鑲錯寶石／點錯技能。 */

const BAND_RULE = {
  id: 'sock', cmd: 'gem.socket',
  socketEmpty: {
    equipment: 'panels.inv.equipment', gems: 'panels.gems.gems', levelPath: 'view.level',
    preferByLevel: [
      { maxLevel: 50, types: ['topaz', 'amethyst'] },
      { maxLevel: 100, types: ['onyx', 'amethyst'] },
      { mix: [['garnet'], ['coreFire', 'coreIce']] }
    ]
  }
};

function socketState(level, slots, gems) {
  const equipment = {};
  slots.forEach((id) => { equipment[id] = { id, sockets: [null] }; });
  return { gameTimeSec: 100, view: { level }, panels: { inv: { equipment }, gems: { gems } } };
}

test('鑲寶石：偏好序隨等級換段', () => {
  const p = makePolicy([BAND_RULE]);
  const stock = { topaz: { 1: 5 }, onyx: { 1: 5 }, amethyst: { 1: 5 } };

  const early = p.decide(socketState(50, ['a'], stock));
  assert.deepEqual(early.map((c) => c.args.type), ['topaz'], '前 50 級以生命(topaz)為首');

  const mid = p.decide(socketState(51, ['a'], stock));
  assert.deepEqual(mid.map((c) => c.args.type), ['onyx'],
    '51 級起改以吸血(onyx)為首——邊界值必須落在下一段，差一級就整場鑲錯');
});

test('鑲寶石：101 以後一半爆傷、一半屬性寶石，且屬性組平均分散', () => {
  const p = makePolicy([BAND_RULE]);
  const cmds = p.decide(socketState(101, ['a', 'b', 'c', 'd'], {
    garnet: { 1: 10 }, coreFire: { 1: 10 }, coreIce: { 1: 10 }
  }));
  const types = cmds.map((c) => c.args.type);
  assert.equal(types.filter((t) => t === 'garnet').length, 2, '一半鑲爆傷');
  assert.deepEqual(types, ['garnet', 'coreFire', 'garnet', 'coreIce'],
    '屬性組要輪流取用，否則六種屬性寶石會全押在清單第一個上');
});

test('鑲寶石：偏好的種類沒貨就退到有貨的，且不超過庫存', () => {
  const p = makePolicy([BAND_RULE]);
  const cmds = p.decide(socketState(10, ['a', 'b', 'c'], { topaz: { 1: 0 }, amethyst: { 2: 2 } }));
  assert.deepEqual(cmds.map((c) => c.args.type), ['amethyst', 'amethyst'],
    'topaz 庫存 0 應退到 amethyst；只有 2 顆就只能送 2 條——送超過庫存的每一條都會換回「沒有這種寶石」');
});

/* ---- 換下寶石 ----
   沒有這條規則的話分段偏好序是裝飾用的：socketEmpty 只填空槽，
   前期鑲上的雜牌會把插槽佔死，等級跨段時身上也不會有任何變化。 */

const UNSOCKET_RULE = {
  id: 'unsock', cmd: 'gem.unsocket',
  unsocketOffPriority: {
    equipment: 'panels.inv.equipment', gems: 'panels.gems.gems', levelPath: 'view.level',
    maxPerDecision: 9,
    preferByLevel: [{ maxLevel: 50, types: ['topaz'] }, { types: ['garnet'] }]
  }
};

function unsockState(level, sockets, gems) {
  return {
    gameTimeSec: 100, view: { level },
    panels: { inv: { equipment: { helmet: { id: 'h', sockets } } }, gems: { gems } }
  };
}

test('換下寶石：拆掉不符當前偏好段的種類', () => {
  const p = makePolicy([UNSOCKET_RULE]);
  const cmds = p.decide(unsockState(10,
    [{ type: 'catseye', level: 1 }, { type: 'topaz', level: 2 }, { type: 'opal', level: 1 }],
    { topaz: { 2: 3 } }));
  assert.deepEqual(cmds.map((c) => c.args.index), [0, 2],
    '只拆非偏好的 catseye 與 opal，偏好且已是最高階的 topaz 不動');
});

test('換下寶石：偏好種類一顆都沒有時完全不動', () => {
  const p = makePolicy([UNSOCKET_RULE]);
  const cmds = p.decide(unsockState(10, [{ type: 'catseye', level: 1 }], { topaz: { 1: 0 } }));
  assert.deepEqual(cmds, [],
    '拆下來補不回去的話插槽會空著，比留著雜牌更糟');
});

test('換下寶石：同種類但階級低於庫存最高階也要換，且會收斂', () => {
  const p = makePolicy([UNSOCKET_RULE]);
  const low = p.decide(unsockState(10, [{ type: 'topaz', level: 1 }], { topaz: { 1: 1, 5: 2 } }));
  assert.deepEqual(low.map((c) => c.args.index), [0], '身上一級、庫存有五級就該換');

  const top = p.decide(unsockState(10, [{ type: 'topaz', level: 5 }], { topaz: { 1: 1, 5: 2 } }));
  assert.deepEqual(top, [],
    '已經是庫存最高階就不再換——不收斂的話每個決策點都會拆了又鑲，永遠來回');
});

test('換下寶石：融合寶石與空槽不動，且受單次上限限制', () => {
  const p = makePolicy([Object.assign({}, UNSOCKET_RULE, {
    unsocketOffPriority: Object.assign({}, UNSOCKET_RULE.unsocketOffPriority, { maxPerDecision: 1 })
  })]);
  const cmds = p.decide(unsockState(10,
    [null, { fused: { id: 'f1' } }, { type: 'opal', level: 1 }, { type: 'catseye', level: 1 }],
    { topaz: { 1: 5 } }));
  assert.deepEqual(cmds.map((c) => c.args.index), [2],
    '空槽與融合寶石都不該被拆；上限 1 顆時只送一條——一次拆光會害角色在補回來之前裸裝作戰');
});

test('換下寶石：replaceWith 讓拆與補在同一決策點成對送出', () => {
  const p = makePolicy([Object.assign({}, UNSOCKET_RULE, {
    unsocketOffPriority: Object.assign({}, UNSOCKET_RULE.unsocketOffPriority, { replaceWith: 'gem.socket' })
  })]);
  const cmds = p.decide(unsockState(10,
    [{ type: 'catseye', level: 1 }, { type: 'opal', level: 1 }], { topaz: { 3: 1 } }));
  assert.deepEqual(cmds.map((c) => c.name),
    ['gem.unsocket', 'gem.socket'],
    '拆一顆就要立刻補一顆——只拆不補的話空槽會被 socket-gems 的退路塞回雜牌');
  assert.equal(cmds[1].args.type, 'topaz');
  assert.equal(cmds.length, 2,
    'topaz 只有 1 顆，第二個雜牌就補不到偏好種類，必須放著不動而不是拆掉');
});

/* ---- 分解門檻與背包壓力閥 ----
   這兩條守的是同一個災難：背包滿了不只是換裝挑不到東西，而是整條掉落管線停擺
   （熔爐佇列推不進背包就回堵，新裝備直接丟棄）。角色會停在原地打幾十小時，
   畫面上完全正常，只是再也不會有任何東西掉下來。 */

test('分解門檻：跟著身上最低品質走，且只在需要改變時送指令', () => {
  const p = makePolicy([{
    id: 'sv', cmd: 'newforge.setQuality',
    salvageBelowEquipped: {
      equippedRarities: 'panels.inv.equipmentRarities',
      furnaces: 'panels.newforge.newForge.furnaces'
    }
  }]);
  const cmds = p.decide({
    gameTimeSec: 100,
    panels: {
      inv: { equipmentRarities: { helmet: 3, chest: 2, weapon2: -1 } },   // 最低是 2（空部位不算）
      newforge: { newForge: { furnaces: [{ id: 1, qualities: [true, false, false, false] }] } }
    }
  });
  assert.deepEqual(cmds.map((c) => [c.args.rarity, c.args.on]), [[1, true]],
    'R0 已經是 true 不用再送；R1 要打開；R2/R3 已經是 false 也不用送——' +
    '每次都送一整輪只會把指令統計淹掉');
});

test('分解門檻：空部位不能把門檻拉到地板', () => {
  const p = makePolicy([{
    id: 'sv', cmd: 'newforge.setQuality',
    salvageBelowEquipped: {
      equippedRarities: 'panels.inv.equipmentRarities',
      furnaces: 'panels.newforge.newForge.furnaces'
    }
  }]);
  const cmds = p.decide({
    gameTimeSec: 100,
    panels: {
      inv: { equipmentRarities: { helmet: 3, weapon2: -1 } },
      newforge: { newForge: { furnaces: [{ id: 1, qualities: [false, false, false, false] }] } }
    }
  });
  assert.deepEqual(cmds.map((c) => c.args.rarity), [0, 1, 2],
    '雙手武器讓 weapon2 永遠是 -1，若當成品質 0 就永遠只拆 R0，門檻升不上去');
});

test('背包壓力閥：未達使用率不動，達到才清到「身上最高品質往下一階」', () => {
  const rule = {
    id: 'bf', cmd: 'item.salvageBulk',
    salvageWhenFull: {
      count: 'panels.inv.count', cap: 'panels.inv.cap',
      equippedRarities: 'panels.inv.equipmentRarities',
      fullRatio: 0.9, belowMaxBy: 1
    }
  };
  const p = makePolicy([rule]);
  const st = (count, cap) => ({
    gameTimeSec: 100,
    panels: { inv: { count, cap, equipmentRarities: { helmet: 3, chest: 2 } } }
  });
  assert.deepEqual(p.decide(st(200, 300)), [], '三分之二滿：還有空間就別動庫存');
  const cmds = p.decide(st(298, 300));
  assert.deepEqual(cmds.map((c) => c.args.maxRarity), [2],
    '身上最高是 R3，清掉 R2 以下——留「配得上最好那件」的標準只在空間稀缺時才啟用');
});

test('背包壓力閥：全身同品質時，也拆等級落後的同品質舊裝，但不碰更高品質', () => {
  const rule = {
    id: 'bf', cmd: 'item.salvageBulk',
    salvageWhenFull: {
      count: 'panels.inv.count', cap: 'panels.inv.cap',
      equippedRarities: 'panels.inv.equipmentRarities',
      fullRatio: 0.9, belowMaxBy: 1,
      equipment: 'panels.inv.equipment'
    }
  };
  const p = makePolicy([rule]);
  const st = (count, equipment) => {
    const rar = {};
    for (const k of Object.keys(equipment)) rar[k] = equipment[k] ? equipment[k].rarity : -1;
    return { gameTimeSec: 100, panels: { inv: { count, cap: 300, equipment, equipmentRarities: rar } } };
  };
  const allEpic = { helmet: { rarity: 4, level: 50 }, chest: { rarity: 4, level: 100 }, weapon2: null };
  assert.deepEqual(p.decide(st(100, allEpic)), [], '沒滿就不動');
  assert.deepEqual(p.decide(st(299, allEpic)).map((c) => c.args),
    [{ maxRarity: 3 }, { maxRarity: 4, maxLevel: 99 }],
    '全身史詩、最高 Lv.100：除了 R3 以下，也拆 Lv.99 以下的史詩（傳說不在範圍內）');
  const ringLeg = { ring: { rarity: 5, level: 150 }, chest: { rarity: 4, level: 100 } };
  assert.deepEqual(p.decide(st(299, ringLeg)).map((c) => c.args),
    [{ maxRarity: 4 }, { maxRarity: 4, maxLevel: 99 }],
    '一件 Lv.150 傳說戒指不能把 Lv.100 史詩當落後品——等級上限只看最低品質那一階的部位');
});

/* ---- 卡關追蹤與重試閘門（player_strategy.md 卡關定義）----
   這是直譯器裡唯一有記憶的部分，也是唯一「同樣的面板、不同的歷史會做不同決定」的地方。
   算錯的話症狀是角色一直往同一個菁英關送死，或反過來永遠不敢再試。 */

const TRACK = {
  monster: 'panels.battle.field.monster', stage: 'view.stage',
  equipment: 'panels.inv.equipment', equippedScores: 'panels.inv.equipmentScores'
};
const GATE_WITH_RETRY = {
  id: 'gate', cmd: 'stage.setAutoAdvance',
  stageGate: {
    stage: 'view.stage', equippedRarities: 'panels.inv.equipmentRarities', argKey: 'on',
    checkpoints: [{ minRarity: 0, coverage: 0 }]      // 品質門檻全開，只測重試閘門
  }
};

/* sec：遊戲時間；stage：目前關卡；mon：怪物（null＝一般戰鬥）。 */
function trackState(sec, stage, mon, equipment) {
  return {
    gameTimeSec: sec, view: { stage: stage },
    panels: {
      battle: { field: { monster: mon } },
      inv: {
        equipmentRarities: { helmet: 3 },
        equipment: equipment || { helmet: { id: 'h', upgrade: 0, affixes: [], sockets: [] } },
        equipmentScores: { helmet: 100 }
      }
    }
  };
}
const ELITE = (hpPct) => ({ elite: true, isBoss: false, hp: hpPct, maxHp: 100 });

function retryPolicy() {
  return createPolicy({
    name: 'test', decideEveryGameSec: 1, needPanels: [], lists: {},
    track: TRACK, rules: [GATE_WITH_RETRY]
  });
}
const on = (cmds) => cmds[cmds.length - 1].args.on;

test('卡關：菁英打到剩 60% 就死，重試間隔應為 60 分鐘', () => {
  const p = retryPolicy();
  assert.equal(on(p.decide(trackState(0, 40, null))), true, '一開始沒有卡點，放行');

  p.decide(trackState(10, 40, ELITE(80)));           // 交戰
  p.decide(trackState(20, 40, ELITE(60)));           // 打到剩 60%
  const dead = p.decide(trackState(30, 35, null));   // 死亡退關
  assert.equal(on(dead), false, '剛失敗就不該再往前');

  assert.equal(on(p.decide(trackState(30 + 59 * 60, 35, null))), false,
    '59 分鐘還沒到 60 分鐘門檻');
  assert.equal(on(p.decide(trackState(30 + 61 * 60, 35, null))), false,
    '時間到了但沒變強，仍然不放行——兩個條件都要滿足');
});

test('卡關：時間到且換了一件裝備就放行', () => {
  const p = retryPolicy();
  p.decide(trackState(10, 40, ELITE(60)));
  p.decide(trackState(20, 35, null));                // 失敗，基準線在此拍下

  const better = { helmet: { id: 'h2', upgrade: 0, affixes: [], sockets: [] } };
  assert.equal(on(p.decide(trackState(20 + 61 * 60, 35, null, better))), true,
    '換了一件裝備＋時間到＝可以再試');
});

test('卡關：太古要 +2、更強寶石要 2 個才算變強', () => {
  const mk = (anc, gemLv) => ({ helmet: {
    id: 'h', upgrade: 0,
    affixes: Array.from({ length: anc }, () => ({ key: 'x', ancient: true })),
    sockets: gemLv.map((l) => ({ type: 'g', level: l }))
  } });

  const p1 = retryPolicy();
  p1.decide(trackState(10, 40, ELITE(60)));
  p1.decide(trackState(20, 35, null, mk(0, [1, 1])));
  assert.equal(on(p1.decide(trackState(20 + 61 * 60, 35, null, mk(1, [1, 1])))), false,
    '太古只 +1 不算');
  assert.equal(on(p1.decide(trackState(20 + 62 * 60, 35, null, mk(2, [1, 1])))), true,
    '太古 +2 才算');

  const p2 = retryPolicy();
  p2.decide(trackState(10, 40, ELITE(60)));
  p2.decide(trackState(20, 35, null, mk(0, [1, 1])));
  assert.equal(on(p2.decide(trackState(20 + 61 * 60, 35, null, mk(0, [3, 1])))), false,
    '只有一個寶石變強不算');
  assert.equal(on(p2.decide(trackState(20 + 62 * 60, 35, null, mk(0, [3, 3])))), true,
    '兩個寶石變強才算');
});

test('卡關：過關就清掉紀錄，不再擋路', () => {
  const p = retryPolicy();
  p.decide(trackState(10, 40, ELITE(60)));
  p.decide(trackState(20, 35, null));
  assert.equal(on(p.decide(trackState(30, 35, null))), false);

  p.decide(trackState(40, 40, ELITE(10)));
  assert.equal(on(p.decide(trackState(50, 41, null))), true,
    '關卡往前＝過了，紀錄要清掉，否則會永遠擋著自己');
});

test('卡關：同一關失敗 5 次進入針對性強化模式', () => {
  const p = createPolicy({
    name: 'test', decideEveryGameSec: 1, needPanels: [], lists: { a: ['x'] },
    track: TRACK,
    rules: [{ id: 'probe', cmd: 'noop', if: [['ctx.desperate', 'truthy']] }]
  });
  const fail = (n) => {
    p.decide(trackState(n * 1000, 40, ELITE(60)));
    p.decide(trackState(n * 1000 + 10, 35, null));
  };
  for (let i = 1; i <= 4; i++) fail(i);
  assert.deepEqual(p.decide(trackState(9000, 35, null)), [], '4 次還不算');
  fail(5);
  assert.equal(p.decide(trackState(9000, 35, null)).length, 1, '第 5 次起轉為針對性強化');
});

/* ---- 附魔 ----
   遊戲規定每個部位只吃一種類別，送錯類別只會換回一句「XX 只能使用 OO 類附魔」，
   規則整場落空卻看不出來。 */

const ENCHANT_RULE = {
  id: 'ench', cmd: 'item.enchant',
  enchantPriority: {
    equipment: 'panels.inv.equipment',
    enchantInfo: 'panels.inv.equipmentEnchantInfo',
    books: 'panels.inv.books',
    byCategory: { util: ['vigor'], atk: ['ice'], def: ['fireRes', 'iceRes', 'lightningRes'] },
    spread: ['def'], maxPerDecision: 9
  }
};

function enchState(equipment, info, books) {
  return { gameTimeSec: 100, panels: { inv: { equipment, equipmentEnchantInfo: info, books } } };
}

test('附魔：依部位的類別挑書，不跨類別', () => {
  const p = makePolicy([ENCHANT_RULE]);
  const cmds = p.decide(enchState(
    { amulet: { id: 'a', enchants: [] }, weapon: { id: 'w', enchants: [] }, helmet: { id: 'h', enchants: [] } },
    { amulet: { cat: 'util', cap: 1 }, weapon: { cat: 'atk', cap: 1 }, helmet: { cat: 'def', cap: 1 } },
    { vigor: 1, ice: 1, fireRes: 1 }
  ));
  assert.deepEqual(cmds.map((c) => c.args.bookKey), ['vigor', 'ice', 'fireRes'],
    '功能部位放生命值、攻擊部位放冰凍、防禦部位放抗性');
});

test('附魔：六大抗性要輪流分散，不是全押第一個', () => {
  const p = makePolicy([ENCHANT_RULE]);
  const cmds = p.decide(enchState(
    { helmet: { id: 'h', enchants: [] }, chest: { id: 'c', enchants: [] }, legs: { id: 'l', enchants: [] } },
    { helmet: { cat: 'def', cap: 1 }, chest: { cat: 'def', cap: 1 }, legs: { cat: 'def', cap: 1 } },
    { fireRes: 5, iceRes: 5, lightningRes: 5 }
  ));
  assert.deepEqual(cmds.map((c) => c.args.bookKey), ['fireRes', 'iceRes', 'lightningRes'],
    '「六大屬性抗性平均」要真的分散到不同部位');
});

test('附魔：沒書、附魔欄已滿、普通品質都不送', () => {
  const p = makePolicy([ENCHANT_RULE]);
  const cmds = p.decide(enchState(
    {
      amulet: { id: 'a', enchants: [] },                       // 沒 vigor 書
      boots: { id: 'b', enchants: [{ key: 'vigor' }] },        // 欄位已滿
      helmet: { id: 'h', enchants: [] }                        // cap 0＝普通裝備
    },
    { amulet: { cat: 'util', cap: 1 }, boots: { cat: 'util', cap: 1 }, helmet: { cat: 'def', cap: 0 } },
    { vigor: 0, fireRes: 3 }
  ));
  assert.deepEqual(cmds, [],
    '這三種都會被遊戲回絕，先攔下來才不會把指令統計淹掉');
});

test('附魔：情境覆寫——生存不足時功能部位換成生命值與冷卻縮短', () => {
  const rule = {
    id: 'ench', cmd: 'item.enchant',
    enchantPriority: {
      equipment: 'panels.inv.equipment',
      enchantInfo: 'panels.inv.equipmentEnchantInfo',
      books: 'panels.inv.books',
      byCategory: { util: ['wisdom', 'loot'], def: ['fireRes'] },
      overrides: [{ when: ['ctx.desperate', 'truthy'], byCategory: { util: ['vigor', 'focus'] } }],
      maxPerDecision: 9
    }
  };
  const p = createPolicy({
    name: 'test', decideEveryGameSec: 1, needPanels: [], lists: {},
    track: null, rules: [rule]
  });
  const run = (desperate) => {
    const st = enchState(
      { amulet: { id: 'a', enchants: [] }, helmet: { id: 'h', enchants: [] } },
      { amulet: { cat: 'util', cap: 1 }, helmet: { cat: 'def', cap: 1 } },
      { wisdom: 1, loot: 1, vigor: 1, focus: 1, fireRes: 1 }
    );
    st.ctx = { desperate: desperate };
    return p.decide(st).map((c) => c.args.bookKey);
  };
  assert.deepEqual(run(false), ['wisdom', 'fireRes'], '平時放經驗加成');
  assert.deepEqual(run(true), ['vigor', 'fireRes'],
    '生存不足時換成生命值；沒被覆寫的防禦類要沿用基本設定');
});

test('附魔：同一決策點不重複用光同一本書', () => {
  const p = makePolicy([ENCHANT_RULE]);
  const cmds = p.decide(enchState(
    { amulet: { id: 'a', enchants: [] }, boots: { id: 'b', enchants: [] } },
    { amulet: { cat: 'util', cap: 1 }, boots: { cat: 'util', cap: 1 } },
    { vigor: 1 }
  ));
  assert.equal(cmds.length, 1, '只有 1 本 vigor，第二個部位就不該再送');
});

/* ---- 關卡閘門（前期優先生存任務指南）----
   核心是不要讓關卡跑在裝備前面。閘門若因為算錯分母而永久關閉，
   模擬會整場卡在同一關——不會報錯，只會看起來「這個 seed 運氣很差」。 */

const GATE_RULE = {
  id: 'gate', cmd: 'stage.setAutoAdvance',
  stageGate: {
    stage: 'view.stage', equippedRarities: 'panels.inv.equipmentRarities', argKey: 'on',
    checkpoints: [
      { maxStage: 20, minRarity: 2, coverage: 1.0 },
      { maxStage: 50, minRarity: 4, coverage: 0.3 },
      { minRarity: 0, coverage: 0 }
    ]
  }
};

function gateState(stage, rarities) {
  return { gameTimeSec: 100, view: { stage }, panels: { inv: { equipmentRarities: rarities } } };
}

test('關卡閘門：品質沒到門檻就關掉自動推關', () => {
  const p = makePolicy([GATE_RULE]);
  assert.equal(p.decide(gateState(10, { helmet: 2, chest: 1 }))[0].args.on, false,
    '胸甲還是精良，未達「全身稀有」');
  assert.equal(p.decide(gateState(10, { helmet: 2, chest: 3 }))[0].args.on, true,
    '全部達到稀有以上就放行——更高品質也算達標');
});

test('關卡閘門：空部位不列入分母（否則閘門會永久關閉）', () => {
  const p = makePolicy([GATE_RULE]);
  assert.equal(p.decide(gateState(10, { helmet: 2, chest: 2, weapon2: -1 }))[0].args.on, true,
    '雙手武器會讓 weapon2 永遠是 -1，算進分母的話覆蓋率永遠到不了 100%，' +
    '模擬會整場卡在同一關而且看不出原因');
});

test('關卡閘門：部分覆蓋率門檻', () => {
  const p = makePolicy([GATE_RULE]);
  const four = (a, b, c, d) => ({ weapon: a, helmet: b, chest: c, legs: d });
  assert.equal(p.decide(gateState(45, four(4, 4, 1, 1)))[0].args.on, true, '2/4＝50%，已達 30%');
  assert.equal(p.decide(gateState(45, four(4, 1, 1, 1)))[0].args.on, false, '1/4＝25%，未達 30%');
  assert.equal(p.decide(gateState(45, four(1, 1, 1, 1)))[0].args.on, false, '0/4 未達 30%');
});

test('關卡閘門：coverage 為 0 的收尾段一律放行', () => {
  const p = makePolicy([GATE_RULE]);
  assert.equal(p.decide(gateState(100, { helmet: 0 }))[0].args.on, true,
    '指南只涵蓋前期，之後要交回各強度自己的推關策略，不能繼續卡著');
});

/* ---- 寶石轉換 ----
   偏好種類只佔 40 種寶石裡的少數，掉落又隨機，所以「挑有貨的鑲」永遠補不滿。
   轉換在遊戲裡是同階 1:1、數量不變、不花金幣，是既有庫存的重新分配。 */

const CONVERT_RULE = {
  id: 'conv', cmd: 'gem.convert',
  convertToPreferred: {
    gems: 'panels.gems.gems', levelPath: 'view.level',
    maxSlots: 9, maxPerSlot: 1000, maxCommands: 4,
    preferByLevel: [{ maxLevel: 50, types: ['topaz'] }, { mix: [['garnet'], ['coreFire']] }]
  }
};

function convState(level, gems) {
  return { gameTimeSec: 100, view: { level }, panels: { gems: { gems } } };
}

test('轉換寶石：雜牌逐 (種類,階級) 成格，偏好種類不動', () => {
  const p = makePolicy([CONVERT_RULE]);
  const cmds = p.decide(convState(10, {
    catseye: { 1: 4, 3: 2 }, opal: { 1: 1 },
    topaz: { 1: 9 },          // 已是偏好種類，不該被轉走
    onyx: { 1: 0 }            // 沒貨
  }));
  assert.equal(cmds.length, 1);
  assert.equal(cmds[0].args.targetType, 'topaz');
  /* 格子在命令內的順序對遊戲沒有影響（依階級再依格子），比內容不比順序。 */
  const key = (x) => x.type + ':' + x.lv + ':' + x.n;
  assert.deepEqual(cmds[0].args.slots.map(key).sort(), ['catseye:1:4', 'catseye:3:2', 'opal:1:1'],
    '轉換是同階進行的，所以每個 (種類, 階級) 各佔一格；偏好種類與零庫存都不入格');
});

test('轉換寶石：rebalance 把偏好種類的一半轉給另一群，且只轉夠階的', () => {
  /* 201 級起要把一半爆傷換成元素屬性傷害加成寶石。但元素寶石在那之前一直是雜牌、
     早被轉光，而爆傷與元素寶石那時都算偏好種類，一般轉換邏輯不會在兩者之間轉——
     沒有這條，mix 分段永遠挑不到元素寶石，整段是空轉。 */
  const rule = {
    id: 'conv', cmd: 'gem.convert',
    convertToPreferred: {
      gems: 'panels.gems.gems', levelPath: 'view.level',
      maxSlots: 9, maxPerSlot: 1000, maxCommands: 4,
      preferByLevel: [{ types: ['garnet', 'coreFire', 'coreIce'] }],
      rebalance: [{
        from: 'garnet', to: ['coreFire', 'coreIce'],
        when: ['view.level', '>=', 201], toShare: 0.5, minLevel: 6
      }]
    }
  };
  const p = makePolicy([rule]);
  const run = (level, gems) => p.decide({
    gameTimeSec: 100, view: { level }, panels: { gems: { gems } }
  }).map((c) => ({ from: c.args.slots[0].type, lv: c.args.slots[0].lv, n: c.args.slots[0].n, to: c.args.targetType }));

  assert.deepEqual(run(200, { garnet: { 6: 10 } }), [], '未達 201 不動');

  assert.deepEqual(run(201, { garnet: { 5: 8, 6: 10 } }),
    [{ from: 'garnet', lv: 6, n: 5, to: 'coreFire' }],
    '只算六級以上（五級的 8 顆不列入），10 顆轉一半＝5 顆；低階元素寶石加成比爆傷還低，換上去傷害會不升反降');

  assert.deepEqual(run(201, { garnet: { 6: 5 }, coreFire: { 6: 5 } }), [],
    '已經一半一半就別再轉——不收斂的話每個決策點都會來回轉');
});

test('轉換寶石：遊戲改成「同階任意兩顆換一顆」後，重新平衡的預算要照比例算', () => {
  /* 搬 x 顆只產出 x/2 顆。照 1:1 的舊公式算會多搬一倍，搬完爆傷反而比元素寶石還少。 */
  const rule = {
    id: 'conv', cmd: 'gem.convert',
    convertToPreferred: {
      gems: 'panels.gems.gems', levelPath: 'view.level', rules: 'panels.gemRules.convertInput',
      maxSlots: 9, maxPerSlot: 1000, maxCommands: 4,
      preferByLevel: [{ types: ['garnet', 'coreFire'] }],
      rebalance: [{ from: 'garnet', to: ['coreFire'], when: ['view.level', '>=', 201], toShare: 0.5, minLevel: 6 }]
    }
  };
  const p = makePolicy([rule]);
  const run = (k) => p.decide({
    gameTimeSec: 100, view: { level: 201 },
    panels: { gemRules: { convertInput: k }, gems: { gems: { garnet: { 6: 10 } } } }
  }).map((c) => c.args.slots[0].n);

  assert.deepEqual(run(1), [5], '1:1：10 顆搬 5 顆，5 對 5');
  assert.deepEqual(run(2), [6], '2:1：搬 6 顆得 3 顆，剩 4 : 3，已接近一半（搬 7 顆也只能成對，取 6）');
});

test('轉換寶石：配額種類不能被當成雜牌轉走', () => {
  const p = makePolicy([Object.assign({}, CONVERT_RULE, {
    convertToPreferred: Object.assign({}, CONVERT_RULE.convertToPreferred, {
      quota: [{ type: 'malachite' }, { type: 'fluorite' }]
    })
  })]);
  const cmds = p.decide(convState(10, {
    catseye: { 1: 3 }, malachite: { 1: 2 }, fluorite: { 1: 2 }
  }));
  const converted = cmds.flatMap((c) => c.args.slots.map((s) => s.type));
  assert.deepEqual(converted, ['catseye'],
    '抗性寶石被轉走的話，鑲嵌的配額就永遠補不到——實測 20 小時後身上一顆抗性都沒有');
});

test('轉換寶石：二換一時，同階總數不足 2 顆的階級整階不送；每個目標的同階顆數是 2 的倍數', () => {
  /* 實測 4 小時送了 800 多次、82～87% 被回「同階寶石至少需要 2 顆」：
     單顆的槽位換不了，而輪流分配把同階拆到不同命令，每個命令裡同階只剩 1 顆。 */
  const rule = Object.assign({}, CONVERT_RULE, {
    convertToPreferred: Object.assign({}, CONVERT_RULE.convertToPreferred, {
      rules: 'panels.gemRules.convertInput', preferByLevel: [{ types: ['topaz', 'ruby'] }]
    })
  });
  const p = makePolicy([rule]);
  const cmds = p.decide({
    gameTimeSec: 100, view: { level: 10 },
    panels: { gemRules: { convertInput: 2 }, gems: { gems: {
      catseye: { 1: 3, 4: 1 },      // 4 階只有 1 顆：整階不送
      opal: { 1: 3 }
    } } }
  });
  const perTargetLv = {};
  for (const c of cmds) for (const sl of c.args.slots) {
    const k = c.args.targetType + '@' + sl.lv;
    perTargetLv[k] = (perTargetLv[k] || 0) + sl.n;
  }
  assert.ok(!Object.keys(perTargetLv).some((k) => k.endsWith('@4')), '只有 1 顆的 4 階不該出現');
  for (const [k, n] of Object.entries(perTargetLv)) assert.equal(n % 2, 0, k + ' 拿到 ' + n + ' 顆，不是 2 的倍數');
  assert.equal(Object.values(perTargetLv).reduce((a, b) => a + b, 0), 6, '1 階共 6 顆全部換掉（3 對）');
  assert.deepEqual(Object.keys(perTargetLv).sort(), ['ruby@1', 'topaz@1'], '3 對輪流給兩個偏好種類，不是清一色');
});

test('合成寶石：只送庫存夠合成的 (種類, 階級)，並預測同一輪的連鎖', () => {
  const p = makePolicy([{ id: 'gc', cmd: 'gem.composeAll', gemComposeReady: { gems: 'panels.gems.gems', rules: 'panels.gemRules' } }]);
  const run = (gems) => p.decide({
    gameTimeSec: 100,
    panels: { gems: { gems }, gemRules: { maxLevel: 10, compose: { 1: 3, 2: 3, 3: 3, 4: 3, 5: 4 }, enabled: { ruby: true, agate: false } } }
  }).map((c) => c.args.type + '@' + c.args.level);

  assert.deepEqual(run({ ruby: { 1: 2 } }), [], '不夠 3 顆就不送（先前每種每階全送，100% 失敗）');
  assert.deepEqual(run({ ruby: { 1: 3 } }), ['ruby@1']);
  assert.deepEqual(run({ ruby: { 1: 9 } }), ['ruby@1', 'ruby@2'],
    '9 顆 1 階合成出 3 顆 2 階，同一輪就能再合成 2 階——依序送出，連鎖成立');
  assert.deepEqual(run({ agate: { 1: 30 } }), [], '停用的種類不送');
});

test('轉換寶石：目標在偏好種類之間輪流，不會轉成清一色', () => {
  const p = makePolicy([CONVERT_RULE]);
  const cmds = p.decide(convState(101, { catseye: { 1: 3 }, opal: { 1: 3 }, jade: { 1: 3 } }));
  assert.deepEqual(cmds.map((c) => c.args.targetType).sort(), ['coreFire', 'garnet'],
    '101 段是「一半爆傷、一半屬性」，全轉成同一種會把那個一半一半毀掉');
});

test('轉換寶石：單格數量與單次格數都不得超過遊戲上限', () => {
  const p = makePolicy([Object.assign({}, CONVERT_RULE, {
    convertToPreferred: Object.assign({}, CONVERT_RULE.convertToPreferred, { maxSlots: 2, maxPerSlot: 5 })
  })]);
  const cmds = p.decide(convState(10, {
    catseye: { 1: 900 }, opal: { 1: 3 }, jade: { 1: 3 }, agate: { 1: 3 }
  }));
  assert.equal(cmds[0].args.slots[0].n, 5, '單格數量要夾在上限內');
  for (const c of cmds) {
    assert.ok(c.args.slots.length <= 2, '單次格數不得超過上限——一格超標整批就被回絕');
  }
  assert.equal(cmds.reduce((a, c) => a + c.args.slots.length, 0), 4, '四種雜牌全部要被排進去');
});

test('鑲寶石：生命／物理／魔法未達最低階級就不鑲', () => {
  const p = makePolicy([{
    id: 'sock', cmd: 'gem.socket',
    socketEmpty: {
      equipment: 'panels.inv.equipment', gems: 'panels.gems.gems', levelPath: 'view.level',
      minLevelByType: { topaz: 3 },
      preferByLevel: [{ types: ['topaz', 'amethyst'] }]
    }
  }]);
  const at = (topazLv) => p.decide(socketState(10, ['a'], {
    topaz: { [topazLv]: 5 }, amethyst: { 1: 5 }
  })).map((c) => c.args.type);

  assert.deepEqual(at(2), ['amethyst'],
    '只有二級黃玉時要跳過——socketGem 鑲的是庫存最高階，最高階沒到門檻就等於鑲不出合格的');
  assert.deepEqual(at(3), ['topaz'], '有三級就照偏好序鑲');
});

test('鑲寶石：抗性配額先補，且補滿就停', () => {
  const rule = {
    id: 'sock', cmd: 'gem.socket',
    socketEmpty: {
      equipment: 'panels.inv.equipment', gems: 'panels.gems.gems', levelPath: 'view.level',
      quota: [{ type: 'malachite', count: 1 }, { type: 'fluorite', count: 1 }],
      preferByLevel: [{ types: ['amethyst'] }]
    }
  };
  const p = makePolicy([rule]);
  const stock = { malachite: { 1: 9 }, fluorite: { 1: 9 }, amethyst: { 1: 9 } };

  assert.deepEqual(
    p.decide(socketState(10, ['a', 'b', 'c', 'd'], stock)).map((c) => c.args.type),
    ['malachite', 'fluorite', 'amethyst', 'amethyst'],
    '配額是「至少要有」不是「優先鑲滿」：各補一顆就交還給偏好序');

  /* 身上已經有的要算進配額，否則每次決策都會再補一顆，鑲滿整身抗性。 */
  const already = {
    gameTimeSec: 100, view: { level: 10 },
    panels: {
      inv: { equipment: {
        a: { id: 'a', sockets: [{ type: 'malachite', level: 1 }, null] },
        b: { id: 'b', sockets: [{ type: 'fluorite', level: 1 }, null] }
      } },
      gems: { gems: stock }
    }
  };
  assert.deepEqual(p.decide(already).map((c) => c.args.type), ['amethyst', 'amethyst'],
    '兩個配額都滿了就不再補');
});

test('鑲寶石：分段可以再掛條件（爆率未達標就不改鑲屬性寶石）', () => {
  const p = makePolicy([{
    id: 'sock', cmd: 'gem.socket',
    socketEmpty: {
      equipment: 'panels.inv.equipment', gems: 'panels.gems.gems', levelPath: 'view.level',
      preferByLevel: [
        { when: ['panels.header.stats.critRate', '>=', 100], mix: [['garnet'], ['coreFire']] },
        { types: ['amethyst'] }
      ]
    }
  }]);
  const at = (crit) => p.decide({
    gameTimeSec: 100, view: { level: 150 },
    panels: {
      inv: { equipment: { a: { id: 'a', sockets: [null] }, b: { id: 'b', sockets: [null] } } },
      gems: { gems: { garnet: { 1: 5 }, coreFire: { 1: 5 }, amethyst: { 1: 5 } } },
      header: { stats: { critRate: crit } }
    }
  }).map((c) => c.args.type);

  assert.deepEqual(at(120), ['garnet', 'coreFire'], '爆率破百才改鑲一半爆傷一半屬性');
  assert.deepEqual(at(80), ['amethyst', 'amethyst'],
    '爆率沒到就繼續補爆擊率——條件段後面一定要留一個無條件的收尾段，否則整條規則會靜靜停擺');
});

test('關卡閘門：品質沒到門檻時要退回安全關卡區間', () => {
  const rule = {
    id: 'gate', cmd: 'stage.setAutoAdvance',
    stageGate: {
      stage: 'view.stage', equippedRarities: 'panels.inv.equipmentRarities',
      argKey: 'on', retreatCmd: 'stage.go',
      checkpoints: [{ maxStage: 40, minRarity: 3, coverage: 1.0, park: [21, 25] }, { minRarity: 0, coverage: 0 }]
    }
  };
  const p = makePolicy([rule]);
  const at = (stage, rar) => p.decide(gateState(stage, rar));

  const high = at(38, { helmet: 2 });
  assert.deepEqual(high.map((c) => c.name), ['stage.go', 'stage.setAutoAdvance']);
  assert.equal(high[0].args.delta, -13, '38 關要退回區間上緣 25');
  assert.equal(high[1].args.on, false);

  const low = at(21, { helmet: 2 });
  assert.deepEqual(low.map((c) => c.name), ['stage.setAutoAdvance'], '已在區間內就不用退');
  assert.equal(low[0].args.on, false, '區間內、品質未達標：停在原地刷');

  assert.equal(at(30, { helmet: 3 })[0].args.on, true, '品質達標就放行，不受安全關卡區間限制');
});

test('expand listByLevel：清單隨等級換段', () => {
  const p = createPolicy({
    name: 'test', decideEveryGameSec: 1, needPanels: [],
    lists: { early: ['toughness'], mid: ['keenEye'], late: ['sharpBlade'] },
    rules: [{
      id: 'pick', cmd: 'gem.composeAll',
      expand: [{ key: 'id', listByLevel: [
        { maxLevel: 50, list: 'early' }, { maxLevel: 100, list: 'mid' }, { list: 'late' }
      ] }]
    }]
  });
  const at = (lv) => p.decide({ gameTimeSec: 100, view: { level: lv }, panels: {} }).map((c) => c.args.id);
  assert.deepEqual(at(1), ['toughness']);
  assert.deepEqual(at(50), ['toughness'], '50 級仍屬前期');
  assert.deepEqual(at(51), ['keenEye']);
  assert.deepEqual(at(101), ['sharpBlade'], '沒有 maxLevel 的段是最後一段');
});

test('合成寶石：nonEmpty 只送手上真的有貨的種類', () => {
  const p = createPolicy({
    name: 'test', decideEveryGameSec: 1, needPanels: [], lists: {},
    rules: [{
      id: 'compose', cmd: 'gem.composeAll',
      expand: [
        { key: 'type', path: 'panels.gems.gems', nonEmpty: true },
        { key: 'level', values: [1, 2] }
      ]
    }]
  });
  const cmds = p.decide({
    gameTimeSec: 100,
    panels: { gems: { gems: { ruby: { 1: 3 }, topaz: { 1: 0, 2: 0 }, onyx: { 2: 1 } } } }
  });
  assert.deepEqual([...new Set(cmds.map((c) => c.args.type))].sort(), ['onyx', 'ruby'],
    'topaz 全階都是 0 就不該送——遊戲開局會把 40 種寶石全部建好且數量為 0，不篩會送出上百條必敗指令');
  assert.equal(cmds.length, 4, '兩種有貨 × 兩個階級');
});

test('洗詞條：目標清單依部位分組', () => {
  /* 用同一份清單套 13 個部位不可能對：武器洗不出防禦詞條，
     而 gemEff／loot／xpBonus 只有戒指項鏈出得來（AFFIX_POOL 的 slots 就是這樣定的）。 */
  const p = createPolicy({
    name: 'test', decideEveryGameSec: 1, needPanels: ['inv'],
    lists: { w: ['atkPct'], j: ['gemEff'], a: ['hpPct'], cd: ['critDmg'] },
    rules: [{
      id: 'rr', cmd: 'item.rerollAffix',
      rerollOffTarget: {
        equipment: 'panels.inv.equipment', minRarity: 0,
        targetGroups: [
          { slots: ['weapon'], lists: [{ list: 'w' }, { list: 'cd', when: ['panels.header.stats.critRate', '>', 50] }] },
          { slots: ['amulet'], lists: [{ list: 'j' }] },
          { lists: [{ list: 'a' }] }
        ]
      }
    }]
  });
  const run = (crit) => p.decide({
    gameTimeSec: 100,
    panels: {
      header: { stats: { critRate: crit } },
      inv: { equipment: {
        weapon: { id: 'w', rarity: 3, affixes: [{ key: 'atkPct' }, { key: 'critDmg' }, { key: 'hpPct' }] },
        amulet: { id: 'a', rarity: 3, affixes: [{ key: 'gemEff' }, { key: 'atkPct' }] },
        chest:  { id: 'c', rarity: 3, affixes: [{ key: 'hpPct' }, { key: 'gemEff' }] }
      } }
    }
  }).map((c) => c.args.itemId + ':' + c.args.affixKey);

  assert.deepEqual(run(80), ['w:hpPct', 'a:atkPct', 'c:gemEff'],
    '武器留傷害與爆傷、項鏈留 gemEff、防具留 hpPct——各組互不相干');
  assert.deepEqual(run(20), ['w:critDmg', 'w:hpPct', 'a:atkPct', 'c:gemEff'],
    '爆率沒到 50% 時爆傷也要洗掉');
});

test('敏捷：1 轉前照常洗掉，1 轉後（view.reinc ≥ 1）所有部位都保留（使用者 2026-12-06）', () => {
  /* 用實際的 extreme.roi 策略：保留清單與條件都來自 JSON，改了 JSON 這裡就會反映 */
  const pol = JSON.parse(require('node:fs').readFileSync(require('node:path').resolve(__dirname, '../scripts/sim/policy.extreme.roi.json'), 'utf8'));
  const rule = pol.rules.find((r) => r.rerollOffTarget);
  const p = createPolicy({ name: 'test', decideEveryGameSec: 1, needPanels: ['inv'], lists: pol.lists, rules: [rule] });
  const run = (reinc) => p.decide({
    gameTimeSec: 100 + reinc * 1000, view: { reinc, essence: 1e6 }, ctx: { skillMode: 'magic', stageMax: 1 },
    panels: { inv: { equipment: {
      weapon: { id: 'w', rarity: 5, affixes: [{ key: 'agi' }, { key: 'matkPct' }] },
      ring: { id: 'r', rarity: 5, affixes: [{ key: 'agi' }, { key: 'gemEff' }] },
      boots: { id: 'b', rarity: 5, affixes: [{ key: 'agi' }, { key: 'int' }] }
    } } }
  }).filter((c) => c.args.affixKey === 'agi').map((c) => c.args.itemId);
  assert.deepEqual(run(0).sort(), ['b', 'r', 'w']);
  assert.deepEqual(run(1), []);
});

/* 使用者 2026-12-07：「一天手動約 2 小時，其餘都在掛機」——遊戲照跑、只是不操作 */
test('每日手動時段（manualHoursPerDay）：時段內照常決策，其餘時間不送指令；ctx.manualLeftSec 是時段剩餘秒數', () => {
  const p = createPolicy({ name: 'test', decideEveryGameSec: 1, manualHoursPerDay: 2, needPanels: [],
    rules: [{ id: 'r', cmd: 'x.y', if: [['ctx.manualLeftSec', '>=', 1800]] }] });
  const at = (t) => p.decide({ gameTimeSec: t, panels: {} }).length;
  assert.equal(at(100), 1, '第 1 天手動時段內');
  assert.equal(at(2 * 3600 - 1000), 0, '時段剩不到 30 分鐘：條件不成立');
  assert.equal(at(2 * 3600 + 5), 0, '掛機時段');
  assert.equal(at(23 * 3600), 0, '掛機時段');
  assert.equal(at(86400 + 60), 1, '第 2 天手動時段');
});

/* 使用者 2026-12-06：「詞條分配我的存檔裡都有較優的詞條配比了，照著抄就是了」。
   存檔（Lv539、4 轉、魔系）身上 12 件的詞條原樣搬進來：extreme.roi 的保留清單一條都不該洗。 */
function roiRerollPolicy() {
  const pol = JSON.parse(require('node:fs').readFileSync(require('node:path').resolve(__dirname, '../scripts/sim/policy.extreme.roi.json'), 'utf8'));
  const rule = pol.rules.find((r) => r.rerollOffTarget);
  return createPolicy({ name: 'test', decideEveryGameSec: 1, needPanels: ['inv'], lists: pol.lists, targets: pol.targets,
    affixMaxCount: pol.affixMaxCount, rules: [rule] });
}
const ROI_CTX = { skillMode: 'magic', stageMax: 300, survivalTier: 0, desperate: false, elem_fire: true, gearLegendFrac: 1 };
const gear = (rows) => {
  const eq = {};
  for (const [slot, rar, keys] of rows) eq[slot] = { id: slot, rarity: rar, affixes: keys.map((k) => ({ key: k.replace('*', ''), ancient: k.endsWith('*'), roll: 500 })) };
  return eq;
};
const MANUAL_GEAR = [
  ['weapon', 6, ['int', 'aspd', 'eliteDmg*', 'bossDmg*', 'critDmg*', 'matkPct', 'aoeDmg*']],
  ['helmet', 6, ['hit', 'hpFlat', 'agi', 'int', 'globalDmgRed', 'vit']],
  ['shoulder', 5, ['globalDmgRed', 'hpPct', 'vit', 'shieldEff', 'hpFlat']],
  ['chest', 8, ['int', 'shieldEff', 'agi', 'globalDmgRed', 'mRes', 'hpPct', 'hpFlat']],
  ['belt', 6, ['int', 'agi', 'vit', 'mRes', 'pRes', 'critDmg']],
  ['gloves', 8, ['elemDmgFire', 'pRes', 'hpFlat', 'mRes', 'matkPct', 'mPen', 'hpPct']],
  ['wrist', 5, ['resAll', 'vit', 'globalDmgRed', 'hpPct', 'hit']],
  ['legs', 7, ['globalDmgRed', 'mRes', 'int', 'pRes', 'hpFlat', 'hpPct', 'agi']],
  ['boots', 5, ['int', 'pRes', 'shieldEff', 'mRes', 'agi']],
  ['ring', 7, ['luck', 'enhanceSuccess', 'cdr', 'int', 'matkPct', 'xpBonus', 'agi']],
  ['ring2', 8, ['gemEff', 'luck', 'xpBonus', 'affixCap', 'cdr', 'goldBonus', 'loot']],
  ['amulet', 5, ['gemEff', 'globalDmgRed', 'luck', 'loot', 'critDmg']]
];

test('使用者存檔的詞條配比：extreme.roi 一條都不洗（照著抄）', () => {
  const cmds = roiRerollPolicy().decide({ gameTimeSec: 100, view: { reinc: 4, essence: 1e6, stage: 300 }, ctx: ROI_CTX,
    panels: { inv: { equipment: gear(MANUAL_GEAR) } } });
  assert.deepEqual(cmds.map((c) => c.args.itemId + ':' + c.args.affixKey), []);
});

test('存檔裡沒有的詞條（暴擊率、吸血、防禦%、韌性、BOSS 抗性、普通敵人加成、固定魔攻）在魔系一律洗掉', () => {
  const cmds = roiRerollPolicy().decide({ gameTimeSec: 100, view: { reinc: 4, essence: 1e6, stage: 300 }, ctx: ROI_CTX,
    panels: { inv: { equipment: gear([
      ['weapon', 5, ['critRate', 'int', 'matkFlat']],
      ['chest', 5, ['lifesteal', 'defPct', 'eliteDmgRed']],
      ['legs', 5, ['tenacity', 'bossDmgRed', 'normalDmgRed']],
      ['amulet', 5, ['critRate', 'normalDmg', 'globalDmgRed']]
    ]) } } });
  assert.deepEqual(cmds.map((c) => c.args.itemId + ':' + c.args.affixKey).sort(),
    ['amulet:critRate', 'amulet:normalDmg', 'chest:defPct', 'chest:eliteDmgRed', 'chest:lifesteal', 'legs:bossDmgRed', 'legs:normalDmgRed', 'legs:tenacity', 'weapon:critRate', 'weapon:matkFlat'],
    '首飾的全局減傷要留；菁英／BOSS 抗性中期以後不留（使用者 2026-12-07 §11.6）');
});

test('對 BOSS 傷害全身最多 1 條：先留太古、再留數值高的，多的洗掉（使用者 2026-12-06）', () => {
  const eq = gear([['weapon', 5, ['bossDmg', 'int']], ['helmet', 5, ['bossDmg', 'eliteDmg']], ['ring', 5, ['bossDmg*', 'eliteDmg']]]);
  eq.weapon.affixes[0].roll = 900; eq.helmet.affixes[0].roll = 300;
  const cmds = roiRerollPolicy().decide({ gameTimeSec: 100, view: { reinc: 4, essence: 1e6, stage: 300 }, ctx: ROI_CTX, panels: { inv: { equipment: eq } } });
  assert.deepEqual(cmds.map((c) => c.args.itemId + ':' + c.args.affixKey).sort(), ['helmet:bossDmg', 'weapon:bossDmg'],
    '戒指那條是太古先留；對菁英傷害不設上限');
});

test('洗詞條：只洗不在目標清單的詞條，太古詞條不動', () => {
  const rule = {
    id: 'rr', cmd: 'item.rerollAffix',
    rerollOffTarget: {
      equipment: 'panels.inv.equipment', targetList: 'targetAffixes',
      minRarity: 3, keepAncient: true
    }
  };
  const p = createPolicy({
    name: 'test', decideEveryGameSec: 1, needPanels: ['inv'],
    lists: { targetAffixes: ['atkPct', 'critDmg'] }, rules: [rule]
  });
  const cmds = p.decide({
    gameTimeSec: 100,
    panels: { inv: { equipment: {
      helmet: { id: 'h', rarity: 3, affixes: [
        { key: 'atkPct' },                 // 目標，保留
        { key: 'defPct' },                 // 非目標，要洗
        { key: 'evasion', ancient: true }  // 太古，不動
      ] },
      boots: { id: 'b', rarity: 2, affixes: [{ key: 'defPct' }] }   // 低於 minRarity
    } } }
  });
  assert.deepEqual(cmds.map((c) => c.args.affixKey), ['defPct']);
  assert.deepEqual(cmds.map((c) => c.args.itemId), ['h'], '獨特以下不洗，避免前期吸乾精華');
});

/* ---- 打不開的品質門檻：執行期逃生口 ----

   閘門的語意是「品質沒到就退回去刷」。但如果那個品質在停下來的那一段
   **根本掉不出來**，那就不是門檻，是死鎖——等一個永遠不會來的東西。

   實際事故：關卡改造把掉落權威從「怪物等級」換成「地圖＋關卡」之後，
   荒漠 1~50 關的獨特與史詩掉落率都是 0，而閘門要求 21~40 關 85% 獨特、
   41~50 關 30% 史詩。20 小時 × 5 個 seed 全部退回 34 關，
   10,185 件掉落裡史詩 0 件，五個 seed 的最高關卡一模一樣是 50。

   dropRates 由遊戲投影（panels.battle.dropRates ← fieldDropRatesFor），
   策略不自己抄掉落表——這裡測的是直譯器怎麼用它。 */

function dropGatePolicy() {
  return createPolicy({
    name: 'test', decideEveryGameSec: 1, needPanels: ['inv', 'battle'],
    rules: [{
      id: 'gate', cmd: 'stage.setAutoAdvance',
      stageGate: {
        stage: 'view.stage',
        equippedRarities: 'panels.inv.equipmentRarities',
        dropRates: 'panels.battle.dropRates',
        argKey: 'on',
        checkpoints: [{ maxStage: 50, minRarity: 4, coverage: 0.3 }, { minRarity: 0, coverage: 0 }]
      }
    }]
  });
}

/* 身上全是 R1，離「30% 史詩」差得很遠——閘門本來一定會關。 */
function dropGateState(rates) {
  return {
    gameTimeSec: 10, view: { stage: 34 },
    panels: {
      inv: { equipmentRarities: { helmet: 1, chest: 1, boots: 1, weapon: 1 } },
      battle: { dropRates: rates }
    }
  };
}

test('停下來刷的那一關掉不出門檻要求的品質時，閘門要放行', () => {
  const cmds = dropGatePolicy().decide(dropGateState([25, 15, 10, 0, 0, 0, 0, 0]));
  const gate = cmds.find((c) => c.name === 'stage.setAutoAdvance');
  assert.ok(gate, '閘門規則要送出指令');
  assert.equal(gate.args.on, true,
    '史詩掉落率是 0，「30% 史詩」是打不開的門——不放行的話角色會永遠卡在這一關');
});

test('掉得出來的時候門檻照舊生效，不能變成永遠放行', () => {
  const cmds = dropGatePolicy().decide(dropGateState([35, 20, 15, 5, 1, 0, 0, 0]));
  const gate = cmds.find((c) => c.name === 'stage.setAutoAdvance');
  assert.equal(gate.args.on, false,
    '史詩掉落率 1 代表門檻達得成，這時就該按原本語意退回去刷');
});

test('面板拿不到掉落率時維持原本行為，不做沉默放行', () => {
  /* 沉默放行比沉默卡死更難查：角色會一路往前衝送死，而報表上看不出閘門失效了。 */
  for (const missing of [null, undefined, []]) {
    const cmds = dropGatePolicy().decide(dropGateState(missing));
    const gate = cmds.find((c) => c.name === 'stage.setAutoAdvance');
    assert.equal(gate.args.on, false, `dropRates=${JSON.stringify(missing)} 時不得改變原本判斷`);
  }
});

test('逃生口只鬆綁品質門檻，不碰產出門檻', () => {
  /* minRarity 為 0 的檢查點沒有品質要求，逃生口不該對它做任何事。 */
  const p = createPolicy({
    name: 'test', decideEveryGameSec: 1, needPanels: ['inv', 'battle'],
    rules: [{
      id: 'gate', cmd: 'stage.setAutoAdvance',
      stageGate: {
        stage: 'view.stage', equippedRarities: 'panels.inv.equipmentRarities',
        dropRates: 'panels.battle.dropRates', argKey: 'on',
        checkpoints: [{ maxStage: 50, minRarity: 0, coverage: 1 }, { minRarity: 0, coverage: 0 }]
      }
    }]
  });
  const cmds = p.decide(dropGateState([25, 15, 10, 0, 0, 0, 0, 0]));
  const gate = cmds.find((c) => c.name === 'stage.setAutoAdvance');
  assert.equal(gate.args.on, true, 'coverage 檢查的是「有裝備的部位」，全身 R1 對 minRarity 0 本來就達標');
});

/* ============ player_strategy.md §8：寶箱、遺物、神祕商人 ============ */

test('寶箱：對所有「持有 > 0」的寶箱各送一次全開，數量＝持有數', () => {
  const p = makePolicy([{ id: 'co', cmd: 'chest.open', chestOpenAll: { chests: 'panels.newforge.chests' } }]);
  const cmds = p.decide({ gameTimeSec: 100, panels: { newforge: { chests: {
    1: { lv: 3, n: 12, on: true }, 2: { lv: 1, n: 0, on: true }, 3: { lv: 1, n: 5, on: false }, 4: { lv: 1, n: 20000, on: true }
  } } } });
  assert.deepEqual(cmds.map((c) => [c.name, c.args.chestId, c.args.count]),
    [['chest.open', 1, 12], ['chest.open', 3, 5], ['chest.open', 4, 9999]],
    '沒有的不送；持有數超過協議上限 9999 時夾住');
});

test('遺物：只升「件數夠」的，且每輪有上限', () => {
  const mk = (n) => ({ lv: 1, n, max: 10, cost: 3, upgradable: n >= 3 });
  const p = makePolicy([{ id: 'ru', cmd: 'relic.upgrade', relicUpgrade: { relics: 'panels.relicPlan.relics', maxPerDecision: 2 } }]);
  const cmds = p.decide({ gameTimeSec: 100, panels: { relicPlan: { relics: { 1: mk(5), 2: mk(1), 3: mk(3), 4: mk(9) } } } });
  assert.deepEqual(cmds.map((c) => c.args.relicId), [1, 3], '件數不夠的 2 不升；每輪最多 2 件');
});

const merchantState = (over) => Object.assign({
  gameTimeSec: 100, view: { gold: 1000 },
  panels: { merchantPlan: { active: false, tickets: 1, items: [] }, tower: { tower: { active: false } } }
}, over || {});

test('神祕商人：有券、沒開、封魔塔沒在打才召喚', () => {
  const p = makePolicy([{ id: 'mo', cmd: 'merchant.open', merchantOpen: { merchant: 'panels.merchantPlan', towerActive: 'panels.tower.tower.active' } }]);
  assert.equal(p.decide(merchantState()).length, 1);
  const noTicket = merchantState(); noTicket.panels.merchantPlan.tickets = 0;
  assert.equal(p.decide(noTicket).length, 0, '沒有券不召喚');
  const open = merchantState(); open.panels.merchantPlan.active = true;
  assert.equal(p.decide(open).length, 0, '已經開著不重複召喚');
  const tower = merchantState(); tower.panels.tower.tower.active = true;
  assert.equal(p.decide(tower).length, 0, '封魔塔進行中遊戲會拒絕');
});

test('神祕商人：遺物必買 → 高階符文 → 高階寶石，錢不夠的跳過，買完關閉', () => {
  const p = makePolicy([{ id: 'ms', cmd: 'gem.shopBuy', merchantShop: {
    merchant: 'panels.merchantPlan', gold: 'view.gold', closeCmd: 'merchant.close', minRuneTier: 12, minGemLevel: 5, goldRatio: 0.5, relicGoldRatio: 1
  } }]);
  const it = (index, kind, o) => Object.assign({ index, kind, sold: false, price: 100, canBuy: true }, o);
  const st = merchantState({ view: { gold: 1000 } });
  st.panels.merchantPlan = { active: true, tickets: 0, items: [
    it(0, 'gem', { gemLevel: 3 }),                       // 低階：不買
    it(1, 'gem', { gemLevel: 6, price: 300 }),           // 高階寶石，300 ≤ 500
    it(2, 'rune', { runeTier: 15, price: 400 }),         // 高階符文
    it(3, 'rune', { runeTier: 5 }),                      // 低階符文：不買
    it(4, 'equipment', { rarity: 8, price: 100 }),       // 裝備不在規則內
    it(5, 'relic', { price: 900 }),                      // 遺物：只要付得起（900 ≤ 1000）
    it(6, 'gem', { gemLevel: 9, price: 5000 }),          // 買不起
    it(7, 'gem', { gemLevel: 8, sold: true })            // 已賣掉
  ] };
  const cmds = p.decide(st);
  assert.deepEqual(cmds.map((c) => c.name === 'gem.shopBuy' ? c.args.index : c.name), [5, 'merchant.close'],
    '遺物 900 先買，剩 100 金幣，後面的符文／寶石都買不起（單件超過剩餘的一半）');
  st.view.gold = 100000;
  const rich = p.decide(st).map((c) => c.name === 'gem.shopBuy' ? c.args.index : c.name);
  assert.deepEqual(rich, [5, 2, 6, 1, 'merchant.close'], '遺物 → 符文 → 寶石；同類先買高階（9 級排在 6 級前面）');
  assert.deepEqual(rich.slice(0, 2), [5, 2], '遺物第一、高階符文第二');
  assert.ok(rich.indexOf(6) < rich.indexOf(1), '同類先買高階');
  assert.ok(!rich.includes(0) && !rich.includes(3) && !rich.includes(4) && !rich.includes(7));
});

test('神祕商人：沒開著就什麼都不送（不會憑空關閉）', () => {
  const p = makePolicy([{ id: 'ms', cmd: 'gem.shopBuy', merchantShop: { merchant: 'panels.merchantPlan', gold: 'view.gold', closeCmd: 'merchant.close' } }]);
  assert.deepEqual(p.decide(merchantState()), []);
});

/* ============ 進度門檻用「到過的最高關卡」（ctx.stageMax）：player_strategy.md §1.1／§1.2 ============ */

const MP_HALF = { $mul: [{ $path: 'view.mpMax' }, 0.5] };
const GEM_BANDS = [
  { when: [['ctx.skillMode', '==', 'phys'], ['ctx.stageMax', '>=', 100], ['panels.header.stats.critRate', '>=', 50], ['view.mp', '>=', MP_HALF], ['ctx.desperate', 'falsy']],
    mix: [['ruby'], ['garnet']] },
  { when: [['ctx.skillMode', '==', 'phys'], ['ctx.stageMax', '>=', 50], ['panels.header.stats.critRate', '>=', 50], ['view.mp', '>=', MP_HALF], ['ctx.desperate', 'falsy']],
    mix: [['ruby'], ['garnet'], ['amethyst']] },
  { mix: [['ruby'], ['ruby'], ['onyx'], ['amethyst']] }
];
function gemPickState(stage, zones, crit, mp) {
  const sockets = () => [null];
  return {
    gameTimeSec: 100, view: { stage, mp, mpMax: 100 },
    ctx: { skillMode: 'phys', desperate: false },
    panels: {
      battle: { zones },
      header: { stats: { critRate: crit } },
      inv: { equipment: { helmet: { id: 'h', sockets: sockets() }, chest: { id: 'c', sockets: sockets() }, boots: { id: 'b', sockets: sockets() }, belt: { id: 'be', sockets: sockets() } } },
      gems: { gems: { ruby: { 1: 9 }, garnet: { 1: 9 }, amethyst: { 1: 9 }, onyx: { 1: 9 } } }
    }
  };
}
const gemPolicy = () => makePolicy([{ id: 'sg', cmd: 'gem.socket', socketEmpty: {
  equipment: 'panels.inv.equipment', gems: 'panels.gems.gems', levelPath: 'ctx.stageMax', preferByLevel: GEM_BANDS } }]);
const picked = (cmds) => cmds.map((c) => c.args.type);

test('寶石分段：50 級關卡前鑲物攻／吸血／暴率，不鑲暴傷', () => {
  const t = picked(gemPolicy().decide(gemPickState(10, [{ best: 10 }], 80, 100)));
  assert.ok(t.length > 0 && !t.includes('garnet'), '50 級前不該鑲暴傷：' + t.join(','));
  assert.ok(t.includes('ruby'));
});

test('寶石分段：到過 100 關、爆率過 50% 且回魔足夠，改鑲暴傷', () => {
  const t = picked(gemPolicy().decide(gemPickState(10, [{ best: 120 }], 80, 100)));
  assert.ok(t.includes('garnet'), '用「到過的最高關卡」120（換到新地圖當前關卡只有 10）：' + t.join(','));
  assert.ok(!t.includes('amethyst') && !t.includes('onyx'), '暴率／吸血不再是這一段的偏好：' + t.join(','));
});

test('寶石分段：爆率不到 50% 或缺魔時不進暴傷段（先保障基本）', () => {
  assert.ok(!picked(gemPolicy().decide(gemPickState(10, [{ best: 120 }], 30, 100))).includes('garnet'), '爆率不足');
  assert.ok(!picked(gemPolicy().decide(gemPickState(10, [{ best: 120 }], 80, 10))).includes('garnet'), '缺魔');
});

test('條件陣列：全部成立才算；ctx.stageMax 取各地圖最高紀錄、只升不降', () => {
  const p = makePolicy([{ id: 'x', cmd: 'noop', args: {}, if: [[['ctx.stageMax', '>=', 100], ['view.level', '>=', 5]]] }]);
  const st = (level, zones, stage) => ({ gameTimeSec: 100, view: { level, stage }, panels: { battle: { zones } } });
  assert.equal(p.decide(st(9, [{ best: 150 }, { best: 20 }], 3)).length, 1, '最高 150 ≥ 100 且等級 9 ≥ 5');
  assert.equal(p.decide(st(1, [{ best: 150 }], 3)).length, 0, '兩個條件要同時成立');
  assert.equal(p.decide(st(9, [{ best: 60 }], 3)).length, 0, '最高 60 < 100');
});

test('詞條洗煉分段（extreme 策略實檔）：武器 50 級關卡前不留爆擊、之後留；200 級後才留穿透', () => {
  const fs = require('node:fs'), path = require('node:path');
  const policy = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'scripts', 'sim', 'policy.extreme.json'), 'utf8'));
  delete policy.track; delete policy.skills;      // 單看詞條規則：不要讓戰鬥追蹤整包重建 ctx、也不要技能面板
  const rerolled = (stageBest) => {
    const p = createPolicy(policy);
    const cmds = p.decide({
      gameTimeSec: 1000, seed: 1, view: { stage: stageBest, essence: 1e6, level: 100, gold: 1e9, mp: 100, mpMax: 100 },
      ctx: { skillMode: 'phys', desperate: false, mode: 'normal' },
      panels: {
        battle: { zones: [{ best: stageBest }] }, header: { stats: { critRate: 80 } },
        inv: { equipment: { weapon: { id: 'w', rarity: 4, affixes: [
          { key: 'atkPct' }, { key: 'critRate' }, { key: 'pPen' }, { key: 'hpPct' }] } }, equipmentRarities: { weapon: 4 } }
      }
    });
    return cmds.filter((c) => c.ruleId === 'reroll-off-target' && c.args.itemId === 'w').map((c) => c.args.affixKey).sort();
  };
  assert.deepEqual(rerolled(10), ['critRate', 'hpPct', 'pPen'], '10 關：只留攻擊主屬性／物攻系；爆率、穿透還不要，防禦詞條不要');
  assert.deepEqual(rerolled(60), ['hpPct', 'pPen'], '到過 60 關：爆率留下；穿透要 200 關');
  assert.deepEqual(rerolled(250), ['hpPct'], '到過 250 關：穿透也留；武器上的防禦詞條一律洗掉');
});

/* ---- 強化目標等級：跟品質＋太古數正相關（player_strategy.md §11.1）---- */

const ENH_TARGETS = { 4: [12, 12, 18, 22], 5: [20, 20, 22, 24] };
function targetUpgrade(equipment, rarities) {
  const p = makePolicy([{ id: 'up', cmd: 'item.upgrade', upgradePriority: {
    equippedRarities: 'panels.inv.equipmentRarities', equipment: 'panels.inv.equipment', capByRarity: [0, 0, 6, 11], targets: ENH_TARGETS
  } }]);
  for (const k of Object.keys(equipment)) equipment[k].rarity = rarities[k];     // 真實的裝備物件自帶 rarity
  const cmds = p.decide({ gameTimeSec: 100, panels: { inv: invPanel({ items: [], scores: {}, rarities, equipment }) } });
  return cmds.filter((c) => c.name === 'item.upgrade').map((c) => c.args.itemId).sort();
}
const anc = (n) => Array.from({ length: n }, () => ({ key: 'atkPct', ancient: true }));
const it4 = (id, up, a) => ({ id, upgrade: up, affixes: anc(a) });

test('強化目標：史詩 1 太古 +12、2 太古 +18、3 太古以上 +22；傳說 +20 起', () => {
  const equipment = {
    helmet: it4('h1', 12, 1),     // 1 太古目標 12：已達標
    chest: it4('c2', 12, 2),      // 2 太古目標 18：還要
    boots: it4('b3', 12, 3),      // 3 太古目標 22：還要
    weapon: it4('w', 12, 0)       // 0 太古目標 12：已達標
  };
  /* 同時有人沒達標：已達標的這一輪不動，留給還沒達標的。 */
  assert.deepEqual(targetUpgrade(equipment, { helmet: 4, chest: 4, boots: 4, weapon: 4 }), ['b3', 'c2']);
});

test('強化目標：傳說的目標是 20（第 15 級起要強化成功率詞條，測試用的門檻內數字）', () => {
  const withSucc = (id, up) => Object.assign(it4(id, up, 0), { affixes: [{ key: 'enhanceSuccess' }] });
  assert.deepEqual(targetUpgrade({ helmet: withSucc('a', 19), chest: withSucc('b', 20) }, { helmet: 5, chest: 5 }), ['a'], '+19 要強化、+20 已達標');
});

test('強化目標：不得有 +0——等級最低的先', () => {
  const ids = targetUpgrade({ helmet: it4('zero', 0, 1), chest: it4('mid', 11, 1), boots: it4('done', 12, 1) }, { helmet: 4, chest: 4, boots: 4 });
  assert.deepEqual(ids, ['mid', 'zero'], '+0 與 +11 都沒達標；已達標的 +12 不動');
});

test('強化目標：全身都達標了，回到平均往上推（不閒置）', () => {
  const ids = targetUpgrade({ helmet: it4('a', 12, 1), chest: it4('b', 12, 1) }, { helmet: 4, chest: 4 });
  assert.deepEqual(ids, ['a', 'b'], '目標都達成、資源還有：照舊的階梯再往上');
});

/* ---- 寶箱升級（使用者 2026-12-07）---- */
function chestUpPolicy() {
  return createPolicy({ name: 'test', decideEveryGameSec: 1, needPanels: [], rules: [{
    id: 'cu', cmd: 'chest.upgrade',
    chestUpgrade: { chests: 'panels.newforge.chests', gold: 'view.gold', maxGoldFrac: 0.5, floorLevel: 25, extraLevel: { '1': 50 }, maxPerDecision: 100 } }] });
}
const chestPanel = (lv1, lv2) => ({ newforge: { chests: {
  1: { lv: lv1, n: 0, on: true, max: 60, a: 1000, b: 1.5 },
  2: { lv: lv2, n: 0, on: true, max: 60, a: 10000, b: 1.6 },
  3: { lv: 1, n: 0, on: false, max: 60, a: 100000, b: 1.7 } } } });

test('寶箱升級：錢夠就先補到底線，青銅再往延伸目標走，未解鎖的不升', () => {
  const cmds = chestUpPolicy().decide({ gameTimeSec: 100, view: { gold: 1e30 }, panels: chestPanel(24, 24) });
  const n = (id) => cmds.filter((c) => c.args.chestId === id).length;
  assert.equal(n(1), 26, '青銅 24 → 50');
  assert.equal(n(2), 1, '精良 24 → 25（沒有延伸目標）');
  assert.equal(n(3), 0, '未解鎖不升');
});

test('寶箱升級：單次金幣不得超過身上金幣的一半，且同一輪花掉的要扣預算', () => {
  /* 青銅 lv24 升級金幣 ＝ 1000 + 1.5^24 ≈ 16834；身上 30000 → 一半 15000，付不起 */
  assert.deepEqual(chestUpPolicy().decide({ gameTimeSec: 100, view: { gold: 30000 }, panels: chestPanel(24, 25) }), []);
  /* 身上 40000 → 一半 20000，升一級後剩 23166，一半 11583 < 下一級 ≈ 1000+1.5^25 → 只升一次 */
  const cmds = chestUpPolicy().decide({ gameTimeSec: 100, view: { gold: 40000 }, panels: chestPanel(24, 25) });
  assert.deepEqual(cmds.map((c) => c.args.chestId), [1]);
});

test('寶箱開啟時機：每 6 小時一次，材料不足時提前；升級排在開箱前同一輪', () => {
  const pol = createPolicy({ name: 'test', decideEveryGameSec: 1, needPanels: [],
    chestOpen: { intervalSec: 21600, minGapSec: 1800, needPath: 'panels.eval.n', needBelow: 3 },
    rules: [
      { id: 'cu', cmd: 'chest.upgrade', everySec: 1, if: [['ctx.chestOpenDue', 'truthy']],
        chestUpgrade: { chests: 'panels.newforge.chests', gold: 'view.gold', floorLevel: 25, maxPerDecision: 5 } },
      { id: 'co', cmd: 'chest.open', everySec: 1, if: [['ctx.chestOpenDue', 'truthy']], chestOpenAll: { chests: 'panels.newforge.chests' } }] });
  const panels = (n, c) => ({ eval: { n }, newforge: { chests: { 1: { lv: 24, n: c, on: true, max: 60, a: 1000, b: 1.5 } } } });
  const run = (t, n) => pol.decide({ gameTimeSec: t, view: { gold: 1e12 }, panels: panels(n, 5) }).map((c) => c.name);
  assert.deepEqual(run(10, 99), ['chest.upgrade', 'chest.open'], '第一次：先升級再開');
  assert.deepEqual(run(100, 99), [], '還沒到 6 小時、材料也夠');
  assert.deepEqual(run(1000, 0), [], '材料不足但距上次不到 30 分鐘');
  assert.deepEqual(run(2500, 0), ['chest.upgrade', 'chest.open'], '材料不足且過了最小間隔：提前開（面板是靜態的，所以升級又出現）');
  assert.deepEqual(run(2500 + 21600, 99), ['chest.upgrade', 'chest.open'], '6 小時到');
});

/* ---- 冰原怎麼過（使用者 2026-12-08）：fieldWatch 的三個情境旗標 ---- */
function fieldWatchPolicy(extra) {
  return createPolicy(Object.assign({ name: 'test', decideEveryGameSec: 1, needPanels: [],
    fieldWatch: { zones: 'panels.gearTier', deaths: 'panels.battle.deaths', windowMin: 60, maxDeaths: 3,
      gearReady: { equipment: 'panels.inv.equipment', minRarity: 4, ancientPerItem: 1, skipSlots: ['weapon2'], maxWaitMin: 360 } },
    rules: [{ id: 'wall', cmd: 'a.wall', if: [['ctx.bossWall', 'truthy']] }, { id: 'ready', cmd: 'a.ready', if: [['ctx.zoneGearReady', 'truthy']] }] }, extra || {}));
}
const iceGear = (lv, anc) => ({ weapon: { id: 'w', rarity: 4, level: lv, affixes: [{ key: 'int', ancient: anc }] },
  helmet: { id: 'h', rarity: 4, level: lv, affixes: [{ key: 'hpPct', ancient: anc }] } });
const iceState = (t, zone, eq) => ({ gameTimeSec: t, panels: { battle: { deaths: 0 }, inv: { equipment: eq || iceGear(100, false) },
  gearTier: { zone: 'Icefield', bossInterval: 50, zones: [Object.assign({ key: 'Icefield', maxStage: 150, tierAtMax: 150 }, zone)] } } });

test('BOSS 牆：最高關已到下一個 BOSS 關、還沒打過才成立；打過就解除', () => {
  const p = fieldWatchPolicy();
  const names = (z) => p.decide(iceState(100, z)).map((c) => c.name);
  assert.ok(names({ best: 150, clearedStage: 149 }).includes('a.wall'), '卡在 150 關 BOSS');
  assert.ok(!names({ best: 149, clearedStage: 148 }).includes('a.wall'), '還沒走到 BOSS 關');
  assert.ok(!names({ best: 150, clearedStage: 150, cleared: true }).includes('a.wall'), '150 關已打過（地圖最後一個 BOSS）');
});

test('地圖打完：裝備刷齊（史詩以上、該地圖最高裝等、每件至少 1 太古）才換圖，最多等 6 小時', () => {
  const p = fieldWatchPolicy();
  const z = { best: 150, clearedStage: 150, cleared: true };
  const ready = (t, eq) => p.decide(iceState(t, z, eq)).some((c) => c.name === 'a.ready');
  assert.equal(ready(100, iceGear(100, true)), false, '剛打完、裝等還是 100');
  assert.equal(ready(200, iceGear(150, false)), false, '裝等夠了但沒有太古');
  assert.equal(ready(300, iceGear(150, true)), true, '全身史詩 150 級、各 1 太古');
  assert.equal(fieldWatchPolicy().decide(iceState(100, { best: 120, clearedStage: 119 })).some((c) => c.name === 'a.ready'), true, '地圖沒打完時不擋（推關交給遊戲）');
  const q = fieldWatchPolicy();
  q.decide(iceState(1000, z));
  assert.equal(q.decide(iceState(1000 + 360 * 60, z)).some((c) => c.name === 'a.ready'), true, '等滿 6 小時就放行');
});

test('卡 BOSS 關時對 BOSS 傷害上限放寬到 2 條（affixMaxCountWhen）', () => {
  const rule = { id: 'rr', cmd: 'item.rerollAffix', rerollOffTarget: { equipment: 'panels.inv.equipment', targetList: 'keep', minRarity: 3, keepAncient: true } };
  const p = fieldWatchPolicy({ needPanels: ['inv'], lists: { keep: ['bossDmg', 'int'] }, affixMaxCount: { bossDmg: 1 },
    affixMaxCountWhen: [{ when: [['ctx.bossWall', 'truthy']], counts: { bossDmg: 2 } }], rules: [rule] });
  const eq = gear([['weapon', 5, ['bossDmg', 'int']], ['helmet', 5, ['bossDmg', 'int']]]);
  eq.weapon.level = eq.helmet.level = 150;
  const st = (z) => { const s = iceState(100, z, eq); return s; };
  assert.deepEqual(p.decide(st({ best: 150, clearedStage: 149 })).map((c) => c.args.itemId + ':' + c.args.affixKey), [], '卡牆：2 條都留');
  assert.deepEqual(fieldWatchPolicy({ needPanels: ['inv'], lists: { keep: ['bossDmg', 'int'] }, affixMaxCount: { bossDmg: 1 },
    affixMaxCountWhen: [{ when: [['ctx.bossWall', 'truthy']], counts: { bossDmg: 2 } }], rules: [rule] })
    .decide(st({ best: 140, clearedStage: 139 })).map((c) => c.args.itemId + ':' + c.args.affixKey).length, 1, '平常：回到 1 條');
});

test('掛不住＝有在死、而且這段時間最高關沒有前進（自動推關推到死是常態，不算危險）', () => {
  const mk = () => createPolicy({ name: 'test', decideEveryGameSec: 1, needPanels: [],
    fieldWatch: { deaths: 'panels.battle.deaths', windowMin: 60, maxDeaths: 3, best: 'panels.battle.stage.best', zone: 'panels.battle.stage.zone' },
    rules: [{ id: 'd', cmd: 'a.danger', if: [['ctx.fieldDanger', 'truthy']] }] });
  const st = (t, deaths, best) => ({ gameTimeSec: t, panels: { battle: { deaths, stage: { best, zone: 'desert' } } } });
  const danger = (p, t, deaths, best) => p.decide(st(t, deaths, best)).length > 0;
  const push = mk();
  for (let m = 0; m <= 60; m += 5) danger(push, m * 60, m, 10 + m);
  assert.equal(danger(push, 3700, 62, 80), false, '一小時死 60 次但最高關一路往上：推得動');
  const wall = mk();
  for (let m = 0; m <= 60; m += 5) danger(wall, m * 60, m, 50);
  assert.equal(danger(wall, 3700, 62, 50), true, '一小時死 60 次、最高關停在 50：掛不住');
  const calm = mk();
  for (let m = 0; m <= 60; m += 5) danger(calm, m * 60, 0, 50);
  assert.equal(danger(calm, 3700, 2, 50), false, '沒推進但也幾乎沒死：掛得住');
});

test('寶箱升級：便宜的先升、預算是金幣的 goldRatio、沒解鎖或滿級的不升', () => {
  const p = createPolicy({ name: 'test', decideEveryGameSec: 1, needPanels: [],
    rules: [{ id: 'cu', cmd: 'chest.upgrade', chestUpgrade: { chests: 'panels.newforge.chests', gold: 'view.gold', goldRatio: 0.25 } }] });
  const chests = { 1: { lv: 3, on: true, cost: 1004 }, 2: { lv: 1, on: true, cost: 10002 }, 3: { lv: 1, on: false, cost: 100002 }, 4: { lv: 60, on: true, cost: null } };
  const ids = (gold) => p.decide({ gameTimeSec: 100, view: { gold }, panels: { newforge: { chests } } }).map((c) => c.args.chestId);
  assert.deepEqual(ids(4100), [1], "4100×0.25＝1025：只夠最便宜的");
  assert.deepEqual(ids(44100), [1, 2], '1004＋10002 ≤ 44100×0.25');
  assert.deepEqual(ids(1000), [], '最便宜的也超過預算');
});

test('寶箱升級：maxLevel 照存檔等級停手', () => {
  const p = createPolicy({ name: 'test', decideEveryGameSec: 1, needPanels: [],
    rules: [{ id: 'cu', cmd: 'chest.upgrade', chestUpgrade: { chests: 'panels.newforge.chests', goldRatio: 1, maxLevel: { 1: 54 } } }] });
  const ids = (lv) => p.decide({ gameTimeSec: 100, view: { gold: 1e12 }, panels: { newforge: { chests: { 1: { lv, on: true, cost: 5 }, 2: { lv: 90, on: true, cost: 9 } } } } }).map((c) => c.args.chestId);
  assert.deepEqual(ids(53), [1, 2]);
  assert.deepEqual(ids(54), [2], '青銅到 54 就停；沒列上限的照升');
});

test('分解門檻只升不降：換到菁英套（品質較低）時不能把熔爐門檻拉回去（2026-12-08）', () => {
  const p = makePolicy([{ id: 'sv', cmd: 'newforge.setQuality',
    salvageBelowEquipped: { equippedRarities: 'panels.inv.equipmentRarities', furnaces: 'panels.newforge.newForge.furnaces' } }]);
  const st = (t, rar, q) => ({ gameTimeSec: t, panels: { inv: { equipmentRarities: { helmet: rar, chest: rar } },
    newforge: { newForge: { furnaces: [{ id: 1, qualities: q }] } } } });
  const on = (cmds) => cmds.map((c) => [c.args.rarity, c.args.on]);
  assert.deepEqual(on(p.decide(st(100, 4, [true, true, false, false, false]))), [[2, true], [3, true]]);
  assert.deepEqual(on(p.decide(st(200, 2, [true, true, true, true, false]))), [], '套組暫時只有 R2：門檻維持 R4，不關掉 R2/R3');
  assert.deepEqual(on(p.decide(st(300, 5, [true, true, true, true, false]))), [[4, true]], '真的升上去照樣往上調');
});

/* ---- 推塔煞車（使用者 2026-12-08：塔卡關失敗 2 次就停手）---- */
function towerPushPolicy() {
  return createPolicy({ name: 'test', decideEveryGameSec: 1, needPanels: [],
    towerPush: { rule: 'push', maxFails: 2, resumeLevels: 10, resumeHpPct: 15, resumeHours: 6 },
    rules: [{ id: 'push', cmd: 'tower.start', everySec: 1, args: { floor: 1 }, if: [['ctx.towerPushOk', 'truthy']] }] });
}
const towerSt = (t, highest, level, hpMax) => ({ gameTimeSec: t, view: { level, hpMax }, panels: { tower: { tower: { highest } } } });

test('推塔：同一層輸 2 次就停手；過了那層就重算', () => {
  const p = towerPushPolicy();
  assert.equal(p.decide(towerSt(10, 18, 400, 1e5)).length, 1, '第 1 次');
  assert.equal(p.decide(towerSt(20, 18, 400, 1e5)).length, 1, '第 2 次（第 1 次輸了）');
  assert.equal(p.decide(towerSt(30, 18, 400, 1e5)).length, 0, '兩次都輸：停手');
  assert.equal(p.decide(towerSt(40, 18, 405, 1.1e5)).length, 0, '只變強一點點：繼續停');
  assert.equal(p.decide(towerSt(50, 19, 405, 1.1e5)).length, 1, '最高樓層前進了（例如刷塔途中贏了）：新的一層重新計');
});

test('推塔：停手後變強（等級 +10 或生命 +15%）才再給一次，又輸就再停', () => {
  const p = towerPushPolicy();
  p.decide(towerSt(10, 18, 400, 1e5)); p.decide(towerSt(20, 18, 400, 1e5));
  assert.equal(p.decide(towerSt(30, 18, 400, 1e5)).length, 0);
  assert.equal(p.decide(towerSt(40, 18, 410, 1e5)).length, 1, '等級 +10：再試一次');
  assert.equal(p.decide(towerSt(50, 18, 410, 1e5)).length, 0, '又輸：再停');
  assert.equal(p.decide(towerSt(60, 18, 410, 1.2e5)).length, 1, '生命上限 +20%：再試一次');
});

test('推塔：停手 6 小時兜底，不會永遠不試', () => {
  const p = towerPushPolicy();
  p.decide(towerSt(10, 18, 400, 1e5)); p.decide(towerSt(20, 18, 400, 1e5));
  assert.equal(p.decide(towerSt(30, 18, 400, 1e5)).length, 0);
  assert.equal(p.decide(towerSt(30 + 6 * 3600, 18, 400, 1e5)).length, 1);
});

/* ---- 首飾詞條規劃（使用者 2026-12-08）---- */
const loadJson = (rel) => JSON.parse(require('node:fs').readFileSync(require('node:path').resolve(__dirname, '..', rel), 'utf8'));
function jewelPolicy(extraRules) {
  const pol = loadJson('scripts/sim/policy.extreme.roi.json');
  const rule = pol.rules.find((r) => r.id === 'reroll-jewelry');
  return createPolicy({ name: 'test', decideEveryGameSec: 1, needPanels: [], lists: pol.lists,
    affixMaxCount: pol.affixMaxCount, rules: [rule].concat(extraRules || []) });
}
const JCTX = { skillMode: 'magic', elem_fire: true };
const legendBody = (extra) => Object.assign({ helmet: { id: 'h', rarity: 5, affixes: [{ key: 'hpFlat' }] } }, extra);
const jdecide = (pol, eq, cdr) => pol.decide({ gameTimeSec: 100, view: { essence: 1e6 }, ctx: Object.assign({}, JCTX),
  panels: { inv: { equipment: eq }, header: { stats: { cdr: cdr === undefined ? 30 : cdr } } } });
const jaf = (keys) => keys.map((k) => ({ key: k.replace('*', ''), ancient: k.endsWith('*'), roll: 500 }));

test('首飾：生存類與無用詞條先洗，太古位置也洗（太古洗煉只換種類）', () => {
  const eq = legendBody({ ring: { id: 'r1', rarity: 5, affixes: jaf(['loot', 'matkPct', 'eliteDmgRed*', 'globalDmgRed', 'dmgVsDark*']) } });
  const cmds = jdecide(jewelPolicy(), eq);
  assert.equal(cmds.length, 1, '一件一拍洗一條');
  assert.ok(['eliteDmgRed', 'globalDmgRed', 'dmgVsDark'].includes(cmds[0].args.affixKey), cmds[0].args.affixKey);
});

test('首飾：沒有垃圾但缺寶石鑲嵌率，洗掉最不重要的那條（主屬性）', () => {
  const eq = legendBody({ amulet: { id: 'a1', rarity: 5, affixes: jaf(['enhanceSuccess', 'cdr', 'luck', 'critDmg', 'int']) } });
  assert.deepEqual(jdecide(jewelPolicy(), eq).map((c) => c.args.affixKey), ['int']);
});

test('首飾：需求都滿足、沒有垃圾就停手，不拿主屬性去賭傷害', () => {
  const eq = legendBody({ amulet: { id: 'a1', rarity: 5, affixes: jaf(['gemEff', 'enhanceSuccess', 'cdr', 'critDmg', 'int']) } });
  assert.deepEqual(jdecide(jewelPolicy(), eq, 30), []);
});

test('首飾：強化成功率數量跟著全身品質（傳說 1、神話 2）', () => {
  const ring = { id: 'r1', rarity: 6, affixes: jaf(['gemEff', 'luck', 'critDmg', 'matkPct', 'int']) };
  const amulet = { id: 'a1', rarity: 6, affixes: jaf(['gemEff', 'enhanceSuccess', 'cdr', 'critDmg', 'loot']) };
  const legend = jdecide(jewelPolicy(), { helmet: { id: 'h', rarity: 5, affixes: [] }, ring, amulet }, 60);
  assert.deepEqual(legend, [], '全身傳說：1 條就夠');
  const mythic = jdecide(jewelPolicy(), { helmet: { id: 'h', rarity: 6, affixes: [] }, ring, amulet }, 60);
  assert.deepEqual(mythic.map((c) => c.args.itemId + ':' + c.args.affixKey), ['r1:int'], '全身神話：要第 2 條，洗掉戒指上最不重要的');
});

test('首飾：冷卻未滿 60% 才去補冷卻', () => {
  const eq = legendBody({ ring: { id: 'r1', rarity: 5, affixes: jaf(['gemEff', 'enhanceSuccess', 'luck', 'critDmg', 'int']) } });
  assert.deepEqual(jdecide(jewelPolicy(), eq, 40).map((c) => c.args.affixKey), ['int']);
  assert.deepEqual(jdecide(jewelPolicy(), eq, 60), []);
});

test('首飾還缺寶石鑲嵌率時，其他洗詞條規則暫停（材料留給首飾）', () => {
  const pol = loadJson('scripts/sim/policy.extreme.roi.json');
  const off = pol.rules.find((r) => r.id === 'reroll-off-target');
  const p = jewelPolicy([off]);
  const eqMissing = legendBody({ ring: { id: 'r1', rarity: 5, affixes: jaf(['luck', 'critDmg', 'int', 'loot', 'matkPct']) },
    chest: { id: 'c1', rarity: 5, affixes: jaf(['tenacity', 'hpFlat']) } });
  const cmds = jdecide(p, eqMissing);
  assert.ok(cmds.every((c) => c.ruleId === 'reroll-jewelry'), cmds.map((c) => c.ruleId).join(','));
  const eqOk = JSON.parse(JSON.stringify(eqMissing)); eqOk.ring.affixes[0].key = 'gemEff';
  assert.ok(jdecide(p, eqOk).some((c) => c.ruleId === 'reroll-off-target' && c.args.affixKey === 'tenacity'), '有了之後照常洗防具上的韌性');
});
