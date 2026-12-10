/* 角色面板置頂區「攻擊」與「堅韌」綜合數值及 Tooltip 測試 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');

function loadGameContext() {
  const elements = {};
  const createMock = (id) => {
    const el = {
      id,
      textContent: '',
      style: {},
      children: [],
      classList: {
        contains: () => false,
        add: () => {},
        remove: () => {},
        toggle: () => {}
      },
      attributes: {},
      setAttribute: (attr, val) => {
        el.attributes[attr] = val;
        elements[id + ':' + attr] = val;
      },
      getAttribute: (attr) => el.attributes[attr] || null,
      removeAttribute: (attr) => {
        delete el.attributes[attr];
        delete elements[id + ':' + attr];
      }
    };
    return el;
  };

  const charCore = createMock('char-core');
  const atkTile = createMock('char-core-atk');
  const atkVal = createMock('char-core-atk-val');
  const toughnessTile = createMock('char-core-toughness');
  const toughnessVal = createMock('char-core-toughness-val');
  const attrPanel = createMock('attr-panel');

  atkVal.parentNode = atkTile;
  toughnessVal.parentNode = toughnessTile;

  const domMap = {
    'char-core': charCore,
    'char-core-atk': atkTile,
    'char-core-atk-val': atkVal,
    'char-core-toughness': toughnessTile,
    'char-core-toughness-val': toughnessVal,
    'attr-panel': attrPanel,
    'r-phys-absorb': createMock('r-phys-absorb'),
    'r-magic-absorb': createMock('r-magic-absorb'),
    'r-phys-dmg': createMock('r-phys-dmg'),
    'r-magic-dmg': createMock('r-magic-dmg')
  };

  const context = {
    console,
    location: { hostname: 'localhost' },
    UI: { dirty: {}, tab: 'char' },
    elements,
    document: {
      getElementById: (id) => domMap[id] || null,
      querySelector: (sel) => {
        if (sel === '#char-core [data-core="0"]') return atkVal;
        if (sel === '#char-core [data-core="1"]') return toughnessVal;
        return null;
      },
      querySelectorAll: () => []
    }
  };

  context.window = context;
  vm.createContext(context);
  ['js/util.js', 'js/strings_data.js', 'js/strings.js', 'js/data.js', 'js/status.js', 'js/formula.js', 'js/item.js', 'js/ui.js'].forEach((file) => {
    vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), context, { filename: file });
  });

  return { ctx: context, charCore, atkTile, atkVal, toughnessTile, toughnessVal };
}

test('buildCharCoreTiles 正確生成「攻擊」與「堅韌」兩個置頂方塊', () => {
  const { ctx, charCore } = loadGameContext();

  ctx.buildCharCoreTiles();

  assert.ok(charCore.innerHTML.includes('char-core-atk'), '應包含 char-core-atk');
  assert.ok(charCore.innerHTML.includes('char-core-toughness'), '應包含 char-core-toughness');
  assert.ok(charCore.innerHTML.includes('⚔️ 攻擊'), '應包含 ⚔️ 攻擊 標題');
  assert.ok(charCore.innerHTML.includes('🛡️ 堅韌'), '應包含 🛡️ 堅韌 標題');
});

test('updateCharCoreSummary 正確計算 (物傷+魔傷)/2 與 (物承+魔承)/2 並設定專用 Tips', () => {
  const { ctx, atkTile, atkVal, toughnessTile, toughnessVal } = loadGameContext();

  const st = {
    atk: 1000,
    matk: 2000,
    critDmg: 200,
    totalDmgPct: 0,
    normalDmg: 0,
    eliteDmg: 0,
    bossDmg: 0,
    hp: 10000,
    def: 50,
    mdef: 50,
    pRes: 0,
    mRes: 0,
    level: 1,
    dmgVsElem: { fire: 0, ice: 0, lightning: 0, poison: 0, light: 0, dark: 0, earth: 0 },
    elemDmgUp: { fire: 0, ice: 0, lightning: 0, poison: 0, light: 0, dark: 0, earth: 0 }
  };

  ctx.uiHeaderPanelSnapshot = () => ({ stats: st });
  ctx.uiBattlePanelSnapshot = () => ({ field: { player: { hp: 10000, shield: 0 } } });

  ctx.buildCharCoreTiles();
  ctx.updateCharCoreSummary(st);

  // 1. 驗證攻擊：物傷=1000*2=2000，魔傷=2000*2=4000，平均=(2000+4000)/2=3000
  assert.equal(atkVal.textContent, '3.00K', '攻擊應顯示為 3.00K');
  assert.equal(atkTile.attributes['data-tt-title'], '綜合攻擊力 (攻擊)');
  const atkDesc = atkTile.attributes['data-tt-desc'];
  assert.match(atkDesc, /角色的綜合攻擊能力/);
  assert.doesNotMatch(atkDesc, /總傷害加成|對敵種傷害加成|屬性傷害加成/);
  assert.ok(!atkDesc.includes('計算公式：'), '攻擊 Tips 不應包含計算公式行');

  // 2. 驗證堅韌：減傷後承傷平均值
  assert.ok(toughnessVal.textContent.length > 0, '堅韌應有顯示值');
  assert.equal(toughnessTile.attributes['data-tt-title'], '綜合生存能力 (堅韌)');
  const toughnessDesc = toughnessTile.attributes['data-tt-desc'];
  assert.match(toughnessDesc, /角色的綜合生存能力/);
  assert.doesNotMatch(toughnessDesc, /聖佑被動減傷|物理抗性減傷|魔法抗性減傷|當前護盾/);
  assert.ok(!toughnessDesc.includes('計算公式：'), '堅韌 Tips 不應包含計算公式行');
});

test('戰鬥扣血時 updateCharCoreSummary 能動態實時更新堅韌值', () => {
  const { ctx, toughnessVal } = loadGameContext();

  const st = {
    atk: 1000,
    matk: 2000,
    hp: 10000,
    def: 0,
    mdef: 0,
    level: 1
  };

  let currentHp = 10000;
  ctx.uiHeaderPanelSnapshot = () => ({ stats: st });
  ctx.uiBattlePanelSnapshot = () => ({ field: { player: { hp: currentHp, shield: 0 } } });

  ctx.buildCharCoreTiles();
  ctx.updateCharCoreSummary(st);
  const fullHpToughness = toughnessVal.textContent;

  // 受傷扣血
  currentHp = 5000;
  ctx.updateCharCoreSummary(st);
  const halfHpToughness = toughnessVal.textContent;

  assert.notEqual(fullHpToughness, halfHpToughness, '血量變化時堅韌值應動態更新');
});

test('防禦明細只顯示已擁有的被動及目前生效的戰鬥效果', () => {
  const { ctx, toughnessTile, atkTile } = loadGameContext();
  const st = { hp: 1000, atk: 100, def: 0, level: 1, passives: { sanctuary: 20 } };
  ctx.uiHeaderPanelSnapshot = () => ({ stats: st });
  let rating = {
    atk: 130, baseAtk: 100, totalDmgPct: 10, critDmg: 200,
    guard: 0.15, sanctuaryPool: 0.35, skillMultiplier: 0.8,
    reductions: { earthguard: 0.2 }, rangedReduction: 0.25
  };
  ctx.uiBattlePanelSnapshot = () => ({ field: { player: { hp: 1000 } }, combatRating: rating });
  ctx.updateCharCoreSummary(st);
  let tip = toughnessTile.attributes['data-tt-desc'];
  assert.match(tip, /聖佑被動減傷.*20\.0000%/);
  assert.match(tip, /守護減傷.*15\.0000%/);
  assert.match(tip, /大地守護減傷.*20\.0000%/);
  assert.match(tip, /水牢遠程攻擊減傷.*25\.0000%/);
  assert.match(atkTile.attributes['data-tt-desc'], /實戰物理攻擊變化.*30%/);

  st.passives = {};
  rating = { atk: 100, baseAtk: 100, sanctuaryPool: 0, skillMultiplier: 1 };
  ctx.updateCharCoreSummary(st);
  tip = toughnessTile.attributes['data-tt-desc'];
  assert.doesNotMatch(tip, /聖佑被動減傷|守護減傷|大地守護減傷|水牢遠程攻擊減傷/);
  assert.doesNotMatch(atkTile.attributes['data-tt-desc'], /實戰物理攻擊變化|總傷害加成/);
});
