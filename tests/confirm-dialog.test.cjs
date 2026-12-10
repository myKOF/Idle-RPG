const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { readExpanded } = require('./helpers/str-expand.cjs');

const previewCoefficients = {
  atkFlatMult: 1.2, atkReincBase: 2,
  matkFlatMult: 1.2, matkReincBase: 2,
  defFlatMult: 0.5, defReincBase: 1.5,
  mdefFlatMult: 0.5, mdefReincBase: 1.5
};

function makeElement() {
  return {
    innerHTML: '',
    _textContent: '',
    get textContent() { return this._textContent + this.children.map(child => child.textContent).join(''); },
    set textContent(value) { this._textContent = value; this.children = []; },
    value: '',
    style: {},
    options: [],
    parentNode: null,
    children: [],
    onclick: null,
    appendChild(child) { this.children.push(child); },
    listeners: {},
    addEventListener(type, handler) { this.listeners[type] = handler; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    classList: { add() {}, remove() {}, toggle() {} },
    setAttribute() {},
    removeAttribute() {},
    getAttribute() { return null; }
  };
}

function loadGameContext() {
  const root = path.resolve(__dirname, '..');
  const elements = new Map();
  const getElementById = (id) => {
    if (!elements.has(id)) elements.set(id, makeElement());
    return elements.get(id);
  };

  const context = {
    console,
    setTimeout() {},
    clearTimeout() {},
    document: {
      getElementById,
      querySelectorAll() { return []; },
      addEventListener() {},
      createElement() { return makeElement(); },
      body: makeElement()
    },
    location: { reload() {} }
  };
  context.PANEL_KEYS = ['header', 'forge'];
  context.window = context;
  vm.createContext(context);

  ['js/util.js', 'js/strings_data.js', 'js/strings.js', 'js/data.js', 'js/status.js', 'js/formula.js', 'js/item.js', 'js/ui.js'].forEach((file) => {
    vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), context, { filename: file });
  });

  return { context, elements };
}

test('ui confirmations use shared custom modal instead of native confirm', () => {
  const ui = readExpanded(path.resolve(__dirname, '..', 'js/ui.js'));
  const menu = fs.readFileSync(path.resolve(__dirname, '..', 'js/start-menu.js'), 'utf8');

  assert.doesNotMatch(ui, /\bconfirm\s*\(/);
  assert.doesNotMatch(menu, /\bconfirm\s*\(/);
  assert.match(ui, /function showConfirmDialog/);
  assert.match(ui, /showConfirmDialog\(\s*(?:'' \+ )?actTitle \+ '效果：/);
  assert.doesNotMatch(ui, /gdis-fused-list/); // 拆解改為免費無損九宮格，不再有融合寶石拆解確認入口。
  assert.match(ui, /dialogClass: 'reincarnation-confirm'/);
  assert.match(ui, /initGemWorkshopUi\(\)/);
});

test('confirm modal actions are centered and evenly spaced', () => {
  const css = fs.readFileSync(path.resolve(__dirname, '..', 'css/style.css'), 'utf8');

  assert.match(css, /\.confirm-actions\s*{[\s\S]*display:\s*grid/);
  assert.match(css, /\.confirm-actions\s*{[\s\S]*grid-template-columns:\s*repeat\(2,\s*minmax\(72px,\s*96px\)\)/);
  assert.match(css, /\.confirm-actions\s*{[\s\S]*justify-content:\s*center/);
  assert.match(css, /\.confirm-actions\s*{[\s\S]*column-gap:\s*80px/);
});

test('轉生確認視窗使用專屬金框與加深底色，裝飾不攔截操作', () => {
  const css = fs.readFileSync(path.resolve(__dirname, '..', 'css/dialogs.css'), 'utf8');
  const ui = readExpanded(path.resolve(__dirname, '..', 'js/ui.js'));

  assert.match(ui, /modal\.className = 'modal-overlay confirm-modal' \+ \(options\.dialogClass \? ' ' \+ options\.dialogClass : ''\)/);
  assert.match(ui, /dialogClass: 'reincarnation-confirm'/);
  assert.match(css, /--dialog-frame: linear-gradient\(135deg, #fff0ad/);
  assert.match(css, /--dialog-surface: linear-gradient\(135deg, #727672/);
  assert.match(css, /\.confirm-modal\.reincarnation-confirm \.confirm-box::after\s*\{[^}]*pointer-events: none/);
});

test('轉生預告依正式門檻，只列轉生回1級立即新開放的系統', () => {
  const { context: c } = loadGameContext();
  Object.assign(c, {
    TALENT_UNLOCK_LEVEL: 1,
    TALENT_UNLOCK_REINCARNATION: 1,
    FORGE_UNLOCK_LEVEL: 1,
    FORGE_UNLOCK_REINCARNATION: 2,
    GEM_RESONANCE_UNLOCK_LEVEL: 1,
    GEM_RESONANCE_UNLOCK_REINCARNATION: 6,
    EQUIP_SET_UNLOCK_LEVELS: [1, 1, 1],
    EQUIP_SET_UNLOCK_REINCARNATIONS: [0, 0, 0]
  });
  Object.assign(c.DIVINE_FORGE, { ancientUnlock: 2, equipUnlock: 3, gemUnlock: 4, imprintUnlock: 5 });
  const notices = (count, level = 1000) => Array.from(c.reincarnationUnlockNotices({ player: { level, reincarnations: count } }));
  assert.deepEqual(notices(0), ['解鎖【天堂威能】系統']);
  assert.deepEqual(notices(1), ['解鎖【神鑄】系統', '解鎖【太古精鑄】系統']);
  assert.deepEqual(notices(2), ['解鎖【裝備神鑄】系統']);
  assert.deepEqual(notices(3), ['解鎖【神級寶石】系統']);
  assert.deepEqual(notices(4), ['解鎖【神聖刻印】系統']);
  assert.deepEqual(notices(5), ['解鎖【寶石共鳴】系統']);
  assert.deepEqual(notices(6), []);
  assert.deepEqual(notices(10), []);
  c.FORGE_UNLOCK_REINCARNATION = 1;
  c.GEM_RESONANCE_UNLOCK_REINCARNATION = 1;
  assert.deepEqual(notices(0), ['解鎖【天堂威能】系統', '解鎖【神鑄】系統', '解鎖【寶石共鳴】系統']);
  c.UI_WORKER_STATE.panels.forge = { forge: { unlocked: true } };
  assert.deepEqual(notices(0), ['解鎖【天堂威能】系統', '解鎖【寶石共鳴】系統']);
  c.TALENT_UNLOCK_LEVEL = 2;
  assert.deepEqual(notices(0), ['解鎖【寶石共鳴】系統']);
  c.EQUIP_SET_UNLOCK_REINCARNATIONS[2] = 1;
  assert.deepEqual(notices(0), ['解鎖【寶石共鳴】系統', '解鎖【裝備方案 第三套】系統']);
});

test('新解鎖各自使用純文字獨立行，重開一般確認不殘留', () => {
  const { context: c, elements } = loadGameContext();
  c.showConfirmDialog('效果', () => {}, { unlockNotices: ['解鎖【天堂威能】系統', '<b>名稱</b>'] });
  const msg = elements.get('confirm-message');
  assert.equal(msg.children.length, 2);
  assert.equal(msg.children[0].className, 'reincarnation-unlock');
  assert.equal(msg.children[0].textContent, '解鎖【天堂威能】系統');
  assert.equal(msg.children[1].textContent, '<b>名稱</b>');
  assert.equal(msg.children[1].innerHTML, '');
  c.showConfirmDialog('一般確認', () => {});
  assert.equal(msg.children.length, 0);
  assert.equal(msg.textContent, '一般確認');
});

test('實際轉生按鈕顯示倍率與解鎖預告，取消不送出，確認只送一次', async () => {
  const { context: c, elements } = loadGameContext();
  Object.assign(c.DERIVED_COEF, previewCoefficients);
  Object.assign(c, {
    REINCARNATION_LEVEL: 1000,
    REINCARNATION_HP_MULTIPLIERS: [1, 1.5, 2.5, 3.5],
    TALENT_UNLOCK_LEVEL: 1,
    TALENT_UNLOCK_REINCARNATION: 1,
    FORGE_UNLOCK_LEVEL: 1,
    FORGE_UNLOCK_REINCARNATION: 2
  });
  c.DIVINE_FORGE.ancientUnlock = 3;
  const header = { player: { level: 1000, reincarnations: 0 } };
  c.uiHeaderPanelSnapshot = () => header;
  c.blog = () => {};
  const commands = [];
  c.sendUiCommand = (command) => { commands.push(command); return Promise.resolve({ ok: true }); };
  const ui = fs.readFileSync(path.resolve(__dirname, '..', 'js/ui.js'), 'utf8');
  const start = ui.lastIndexOf("  var reincBtn = $id('btn-reincarnate');");
  const end = ui.indexOf('  // 技能：學習/升級/裝載/融合', start);
  assert.ok(start >= 0 && end > start);
  vm.runInContext(ui.slice(start, end), c);
  const click = () => elements.get('btn-reincarnate').listeners.click();
  click();
  const firstMessage = elements.get('confirm-message').textContent;
  for (const stat of ['生命', '法力', '力量', '敏捷', '體質', '智力']) assert.ok(firstMessage.includes(stat));
  assert.match(firstMessage, /提高\s*50%/);
  assert.match(firstMessage, /物攻定值額外加成：\+120% → \+240%/);
  assert.match(firstMessage, /魔攻定值額外加成：\+120% → \+240%/);
  assert.match(firstMessage, /物防定值額外加成：\+50% → \+75%/);
  assert.match(firstMessage, /魔防定值額外加成：\+50% → \+75%/);
  assert.match(firstMessage, /非最終攻防提升率/);
  assert.doesNotMatch(elements.get('confirm-message').textContent, /×|\*\s*3\.5/);
  assert.equal(elements.get('confirm-message').children[0].textContent, '解鎖【天堂威能】系統');
  assert.equal(commands.length, 0);
  elements.get('confirm-cancel').onclick();
  assert.equal(commands.length, 0);
  click();
  elements.get('confirm-ok').onclick();
  await Promise.resolve();
  assert.deepEqual(commands, ['player.reincarnate']);
  header.player.reincarnations = 1;
  click();
  assert.match(elements.get('confirm-message').textContent, /提高/);
  assert.equal(elements.get('confirm-message').children[0].textContent, '解鎖【神鑄】系統');
  header.player.reincarnations = 2;
  click();
  assert.match(elements.get('confirm-message').textContent, /提高\s*250%/);
  assert.equal(elements.get('confirm-message').children[0].textContent, '解鎖【太古精鑄】系統');
  header.player.level = 999;
  elements.get('confirm-cancel').onclick();
  click();
  assert.equal(elements.get('confirm-modal').style.display, 'none');
  assert.equal(commands.length, 1);
});

test('轉生攻防預告逐項讀現行公式係數，高轉數仍顯示完整數值', () => {
  const { context: c, elements } = loadGameContext();
  const header = { player: { level: 1000, reincarnations: 9 } };
  c.uiHeaderPanelSnapshot = () => header;
  c.blog = () => {};
  const ui = fs.readFileSync(path.resolve(__dirname, '..', 'js/ui.js'), 'utf8');
  const start = ui.lastIndexOf("  var reincBtn = $id('btn-reincarnate');");
  vm.runInContext(ui.slice(start, ui.indexOf('  // 技能：學習/升級/裝載/融合', start)), c);
  Object.assign(c.DERIVED_COEF, previewCoefficients);
  elements.get('btn-reincarnate').listeners.click();
  assert.match(elements.get('confirm-message').textContent, /物攻定值額外加成：\+61440% → \+122880%/);
  assert.match(elements.get('confirm-message').textContent, /物防定值額外加成：\+1922\.2% → \+2883\.3%/);

  header.player.reincarnations = 0;
  Object.assign(c.DERIVED_COEF, {
    atkFlatMult: 0.5, atkReincBase: 3,
    matkFlatMult: 0.6, matkReincBase: 4,
    defFlatMult: 0.7, defReincBase: 5,
    mdefFlatMult: 0.8, mdefReincBase: 6
  });
  elements.get('btn-reincarnate').listeners.click();
  const message = elements.get('confirm-message').textContent;
  assert.match(message, /物攻定值額外加成：\+50% → \+150%/);
  assert.match(message, /魔攻定值額外加成：\+60% → \+240%/);
  assert.match(message, /物防定值額外加成：\+70% → \+350%/);
  assert.match(message, /魔防定值額外加成：\+80% → \+480%/);
});

test('shared confirm modal shows message and runs callback only on confirm', () => {
  const { context, elements } = loadGameContext();
  let confirmed = 0;

  context.showConfirmDialog('第一行\n第二行', () => { confirmed += 1; }, { title: '寶石拆解確認' });

  assert.equal(elements.get('confirm-modal').style.display, 'flex');
  assert.equal(elements.get('confirm-modal').className, 'modal-overlay confirm-modal');
  assert.equal(elements.get('confirm-title').textContent, '寶石拆解確認');
  assert.equal(elements.get('confirm-message').textContent, '第一行\n第二行');
  assert.equal(confirmed, 0);

  elements.get('confirm-cancel').onclick();
  assert.equal(elements.get('confirm-modal').style.display, 'none');
  assert.equal(confirmed, 0);

  context.showConfirmDialog('再次確認', () => { confirmed += 1; });
  elements.get('confirm-ok').onclick();
  assert.equal(elements.get('confirm-modal').style.display, 'none');
  assert.equal(confirmed, 1);
});

test('確認說明支援String的br與原生換行，其他標籤仍以文字顯示', () => {
  const { context, elements } = loadGameContext();
  context.showConfirmDialog('第一行<br>第二行<BR />第三行<br/>第四行\n<b>純文字</b>', () => {});
  const message = elements.get('confirm-message');
  assert.equal(message.textContent, '第一行\n第二行\n第三行\n第四行\n<b>純文字</b>');
  assert.equal(message.innerHTML, '');
  assert.equal(message.children.length, 0);
  const css = fs.readFileSync(path.resolve(__dirname, '..', 'css/dialogs.css'), 'utf8');
  assert.match(css, /\.confirm-message\s*\{[^}]*white-space:\s*pre-line/);
});

test('轉生完成不再向共用彈窗追加威能解鎖提示', () => {
  const { context, elements } = loadGameContext();
  context.UI_WORKER_STATE.panels.header = {
    player: { reincarnations: 1 }
  };

  context.showConfirmDialog('轉生成功', () => {}, { title: '轉生成功' });

  const message = elements.get('confirm-message');
  assert.equal(message.children.length, 0);
  assert.equal(message.textContent, '轉生成功');
});

test('神鑄解鎖事件只更新功能狀態，不彈窗或自動切頁', () => {
  const { context, elements } = loadGameContext();
  const requests = [];
  context.requestPanelData = (key) => requests.push(key);
  context.showConfirmDialog = () => assert.fail('解鎖後不可彈窗');
  context.switchTab = () => assert.fail('解鎖後不可自動切頁');
  context.handleWorkerUiEvents([{ kind: 'notice', key: 'forgeUnlocked', modal: true }]);
  assert.deepEqual(requests, ['forge', 'header']);
});
