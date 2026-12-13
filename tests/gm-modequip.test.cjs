'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');

const replacePrompt = '將我身上的混沌戒指的物理攻擊的太古詞條洗成冷卻縮減';

test('護手洗出命中率原句從本機解析到執行，已有則保留、缺少則替換且不增條', () => {
  for (const existing of [true, false]) {
    const c = loadContext();
    vm.runInContext(fs.readFileSync(path.join(root, 'js/ai-key-setting.js'), 'utf8'), c);
    const gloves = c.makeEquipment(200, { rarity: 5, level: 200, slot: 'gloves' });
    gloves.affixes = ['str', 'agi', existing ? 'hit' : 'int', 'vit', 'critRate', 'atkFlat']
      .map(key => ({ key, roll: 721, ancient: false }));
    c.G.equipmentSets[0].gloves = gloves;
    const other = c.makeEquipment(200, { rarity: 5, level: 200, slot: 'helmet' });
    c.G.equipmentSets[0].helmet = other;
    const otherBefore = JSON.stringify(other);
    const before = JSON.parse(JSON.stringify(gloves.affixes));
    const command = c.AiKeySetting.parseFastPath('把護手部位洗出命中率屬性')[0];
    assert.equal(command, 'modequip gloves hit');
    const result = c.executeGMCommand(command + ' @sel:equip:helmet');
    assert.equal(result.ok, true, result.message);
    assert.equal(gloves.affixes.length, before.length);
    assert.equal(gloves.affixes.filter(a => a.key === 'hit').length, 1);
    if (existing) assert.deepEqual(JSON.parse(JSON.stringify(gloves.affixes)), before);
    else {
      assert.deepEqual(JSON.parse(JSON.stringify(gloves.affixes.slice(1))), before.slice(1));
      assert.equal(gloves.affixes[0].key, 'hit');
      assert.equal(gloves.affixes[0].roll, 500);
      assert.equal(gloves.affixes[0].ancient, false);
    }
    assert.equal(JSON.stringify(other), otherBefore);
    assert.ok(c.affixValue(gloves, gloves.affixes.find(a => a.key === 'hit')) > 0);
  }
});

function replacementFixture(chaosSlot = 'ring2') {
  const c = loadContext();
  vm.runInContext(fs.readFileSync(path.join(root, 'js/ai-key-setting.js'), 'utf8'), c);
  const chaos = c.makeEquipment(500, { rarity: 10, level: 500, slot: 'ring' });
  chaos.affixes = [
    { key: 'matkFlat', roll: 440, ancient: false },
    { key: 'fireDmg', roll: 620, ancient: false },
    { key: 'atkPct', roll: 1000, ancient: true },
    { key: 'critRate', roll: 1000, ancient: true },
    { key: 'atkFlat', roll: 530, ancient: false }
  ];
  chaos.ancientCount = 2;
  const other = c.makeEquipment(200, { rarity: 5, level: 200, slot: 'ring' });
  c.G.equipmentSets[0][chaosSlot] = chaos;
  c.G.equipmentSets[0][chaosSlot === 'ring' ? 'ring2' : 'ring'] = other;
  c.G.equipView = 1;
  c.G.equipmentSets[1].ring = c.makeEquipment(500, { rarity: 10, level: 500, slot: 'ring' });
  const commands = c.AiKeySetting.parseFastPath(replacePrompt);
  assert.deepEqual(Array.from(commands), ['modequip worn:ring:chaos replace 物理攻擊 cdr ancient']);
  return { c, chaos, other, command: commands[0] };
}

for (const slot of ['ring', 'ring2']) {
  test(`自然語言依品質定位${slot}並只替換物攻百分比太古，忽略錯誤選取與檢視套裝`, () => {
    const { c, chaos, other, command } = replacementFixture(slot);
    const otherBefore = JSON.stringify(other);
    const viewedBefore = JSON.stringify(c.G.equipmentSets[1]);
    const expected = JSON.parse(JSON.stringify(chaos.affixes));
    expected[2].key = 'cdr';
    const result = c.executeGMCommand(command + ' @sel:equip:' + (slot === 'ring' ? 'ring2' : 'ring'));
    assert.equal(result.ok, true, result.message);
    assert.deepEqual(JSON.parse(JSON.stringify(chaos.affixes)), expected);
    assert.equal(chaos.ancientCount, 2);
    assert.equal(JSON.stringify(other), otherBefore);
    assert.equal(JSON.stringify(c.G.equipmentSets[1]), viewedBefore);
    // 數值隨詞條參數調整（43.3 → 45.3），改以同一算式推導：混沌 500 級太古冷卻縮減
    assert.equal(c.affixValue(chaos, chaos.affixes[2]), c.affixValueFromStrength('cdr', 500, 10, chaos.affixes[2].roll, true, 1));
    assert.ok(c.affixValue(chaos, chaos.affixes[2]) > 0);
  });
}

test('品質無匹配／兩枚混沌／來源缺少或非太古／重名太古／已有冷卻均拒絕且零修改', () => {
  for (const scenario of ['missing-item', 'two-items', 'missing-affix', 'normal-affix', 'duplicate-source', 'existing-destination']) {
    const { c, chaos, other, command } = replacementFixture();
    if (scenario === 'missing-item') chaos.rarity = 5;
    if (scenario === 'two-items') other.rarity = 10;
    if (scenario === 'missing-affix') chaos.affixes[2].key = 'hpFlat';
    if (scenario === 'normal-affix') chaos.affixes[2].ancient = false;
    if (scenario === 'duplicate-source') chaos.affixes[4].ancient = true;
    if (scenario === 'existing-destination') chaos.affixes[0].key = 'cdr';
    const before = JSON.stringify(c.G);
    const result = c.executeGMCommand(command);
    assert.equal(result.ok, false, scenario);
    assert.equal(JSON.stringify(c.G), before, scenario);
  }
});

test('身上品質定位跟隨使用中套裝，不使用第一套或檢視套裝', () => {
  const { c, chaos, command } = replacementFixture();
  c.G.equipmentSets[2].ring = chaos;
  c.G.equipmentSets[0].ring2 = null;
  c.G.equipActive = 2;
  const result = c.executeGMCommand(command);
  assert.equal(result.ok, true, result.message);
  assert.equal(chaos.affixes[2].key, 'cdr');
});

function loadContext() {
  const context = {
    console,
    Math,
    location: { hostname: 'localhost' },
    UI: { dirty: {} }
  };
  context.window = context;
  context.self = context;
  context.globalThis = context;
  vm.createContext(context);

  ['js/util.js', 'js/strings_data.js', 'js/strings.js', 'js/data.js', 'js/status.js', 'js/formula.js', 'js/item.js', 'js/player.js', 'js/gm_exec.js'].forEach((file) => {
    vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), context, { filename: file });
  });

  context.G = context.newGameState();
  context.markStatsDirty = () => {};
  return context;
}

test('modequip 指令：指定第 1 套主手裝備修改屬性與數值', () => {
  const c = loadContext();
  const eq = c.makeEquipment(100, { rarity: 5, level: 100, slot: 'weapon' });
  c.G.equipmentSets[0].weapon = eq;
  c.G.equipment.weapon = eq;

  // 指定 1 1 (第1套主手) 修改物攻
  const res = c.executeGMCommand('modequip 1 1 atkFlat 50000');
  assert.equal(res.ok, true);
  assert.match(res.message, /物理攻擊 = 50000/);

  // 驗證屬性計算與詞條
  const targetAffix = eq.affixes.find(a => a.key === 'atkFlat');
  assert.ok(targetAffix);
  const actualVal = c.affixValue(eq, targetAffix);
  assert.equal(actualVal, 50000);
});

test('modequip 指令：太古操作（全太古、全非太古、單條切換、太古數）', () => {
  const c = loadContext();
  const eq = c.makeEquipment(100, { rarity: 6, level: 100, slot: 'helmet' });
  c.G.equipmentSets[0].helmet = eq;

  // 設為全太古
  const rAll = c.executeGMCommand('modequip set1 helmet ancient all');
  assert.equal(rAll.ok, true);
  assert.equal(eq.ancientCount, eq.affixes.length);
  eq.affixes.forEach(a => assert.equal(a.ancient, true));

  // 設為全非太古
  const rNone = c.executeGMCommand('modequip set1 helmet ancient none');
  assert.equal(rNone.ok, true);
  assert.equal(eq.ancientCount, 0);
  eq.affixes.forEach(a => assert.equal(a.ancient, false));

  // 指定第 1 條為太古
  const rFirst = c.executeGMCommand('modequip set1 helmet ancient 1 on');
  assert.equal(rFirst.ok, true);
  assert.equal(eq.affixes[0].ancient, true);
  assert.equal(eq.ancientCount, 1);

  // 切換第 1 條為非太古
  const rFirstOff = c.executeGMCommand('modequip set1 helmet ancient 1 off');
  assert.equal(rFirstOff.ok, true);
  assert.equal(eq.affixes[0].ancient, false);
  assert.equal(eq.ancientCount, 0);
});

test('modequip 指令：背包裝備需先在背包中選中才可修改', () => {
  const c = loadContext();
  const invItem = c.makeEquipment(100, { rarity: 4, level: 100, slot: 'boots' });
  c.G.inventory.push(invItem);

  // 未選中背包裝備時嘗試修改背包裝備 -> 應拒絕並提示
  const rFail = c.executeGMCommand('modequip inv critRate 20');
  assert.equal(rFail.ok, false);
  assert.match(rFail.message, /背包裝備請先在背包清單中點擊選中/);

  // 模擬選中背包裝備 (@sel:inv:<id>)
  const rSuccess = c.executeGMCommand(`modequip inv critRate 25 @sel:inv:${invItem.id}`);
  assert.equal(rSuccess.ok, true);
  assert.match(rSuccess.message, /暴擊率/);

  const found = invItem.affixes.find(a => a.key === 'critRate');
  assert.ok(found);
  assert.equal(c.affixValue(invItem, found), 25);
});

test('modequip 指令：強化等級、裝備等級、品質與別名支援', () => {
  const c = loadContext();
  const eq = c.makeEquipment(100, { rarity: 3, level: 100, slot: 'ring' });
  c.G.equipmentSets[0].ring = eq;

  // 強化 +100
  const rUp = c.executeGMCommand('改裝備 ring +100');
  assert.equal(rUp.ok, true);
  assert.equal(eq.upgrade, 100);

  // 裝備等級
  const rLv = c.executeGMCommand('modequip ring level 500');
  assert.equal(rLv.ok, true);
  assert.equal(eq.level, 500);

  // 品質
  const rRarity = c.executeGMCommand('editequip ring rarity mythic');
  assert.equal(rRarity.ok, true);
  assert.equal(eq.rarity, 6);
});

test('modequip 指令：無裝備部位與未知屬性容錯', () => {
  const c = loadContext();
  // 第二套副手目前為 null
  c.G.equipmentSets[1].weapon2 = null;
  const rEmpty = c.executeGMCommand('modequip set2 weapon2 atkFlat 1000');
  assert.equal(rEmpty.ok, false);
  assert.match(rEmpty.message, /目前沒有裝備/);

  // 未知屬性防呆
  c.G.equipmentSets[0].weapon = c.makeEquipment(100, { rarity: 3, slot: 'weapon' });
  const rBadAffix = c.executeGMCommand('modequip 1 1 notAnAffix 999');
  assert.equal(rBadAffix.ok, false);
  assert.match(rBadAffix.message, /未知屬性/);
});

test('modequip 指令：wear / all 全身裝備批次修改（全太古、強化）', () => {
  const c = loadContext();
  // 透過 equipset 穿戴全身 13 件裝備
  c.executeGMCommand('equipset mythic 100 0 0 wear');

  // modequip wear ancient all
  const rWearAnc = c.executeGMCommand('modequip wear ancient all');
  assert.equal(rWearAnc.ok, true);
  assert.match(rWearAnc.message, /批次成功（共 13 件）/);
  c.SLOT_LIST.forEach((s) => {
    const item = c.G.equipmentSets[0][s];
    assert.equal(item.ancientCount, item.affixes.length);
    item.affixes.forEach(a => assert.equal(a.ancient, true));
  });

  // modequip wear +50
  const rWearUp = c.executeGMCommand('modequip wear +50');
  assert.equal(rWearUp.ok, true);
  assert.match(rWearUp.message, /強化等級已設定為 \+50/);
  c.SLOT_LIST.forEach((s) => {
    assert.equal(c.G.equipmentSets[0][s].upgrade, 50);
  });
});

test('modequip 指令：寶石鑲嵌效率別名（gemSocketRate -> gemEff）', () => {
  const c = loadContext();
  const amulet = c.makeEquipment(100, { rarity: 6, level: 100, slot: 'amulet' });
  c.G.equipmentSets[0].amulet = amulet;

  const rGemEff = c.executeGMCommand('modequip amulet gemSocketRate 100 ancient');
  assert.equal(rGemEff.ok, true);
  assert.match(rGemEff.message, /寶石鑲嵌效率%/);

  const found = amulet.affixes.find(a => a.key === 'gemEff');
  assert.ok(found);
  assert.equal(found.ancient, true);
});

