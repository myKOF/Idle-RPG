const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function makeElement() {
  return {
    innerHTML: '',
    textContent: '',
    value: '',
    style: {},
    options: [],
    parentNode: null,
    addEventListener() {},
    querySelector() { return null; },
    querySelectorAll() { return []; },
    classList: { add() {}, remove() {}, toggle() {} },
    setAttribute() {},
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
    location: { reload() {} },
    confirm() { return true; }
  };
  context.window = context;
  vm.createContext(context);

  ['js/util.js', 'js/strings_data.js', 'js/strings.js', 'js/data.js', 'js/status.js', 'js/formula.js', 'js/item.js', 'js/ui.js'].forEach((file) => {
    vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), context, { filename: file });
  });

  return { context, elements };
}

function makeGemInventory(gemTypes) {
  const gems = {};
  Object.keys(gemTypes).forEach((type) => {
    gems[type] = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0, 7: 0, 8: 0, 9: 0, 10: 0 };
  });
  return gems;
}

test('轉換的上方來源、九宮格原料與成品都提供名稱及能力Tooltip', () => {
  const { context, elements } = loadGameContext();
  const gems = makeGemInventory(context.GEM_TYPES);
  gems.ruby[3] = 2;
  gems.opal[4] = 1;
  context.UI.gemBrowse.tool = 'convert';
  const snapshot = { gems, fusedGems: [] };
  const source = context.gemFocusHTML(snapshot, 'ruby', 2) + context.gemFocusHTML(snapshot, 'opal', 1);
  assert.match(source, /data-gconv-gem="ruby:3"/);
  assert.match(source, /三級紅寶石｜物理攻擊 \+20/);
  assert.match(source, /四級蛋白石｜攻擊速度 \+5%/);
  context.UI.convertSlots = [{ type: 'ruby', lv: 3, n: 2 }, { type: 'opal', lv: 4, n: 1 }];
  context.document.getElementById('gconv-target').value = 'ruby';

  context.renderGemConvert({ gems, fusedGems: [] });

  const html = elements.get('gconv-grid').innerHTML;
  assert.match(html, /data-tip="/);
  assert.match(html, /三級紅寶石/);
  assert.match(html, /物理攻擊 \+20/);
  assert.match(html, /四級蛋白石/);
  assert.match(html, /攻擊速度 \+5%/);
  assert.match(elements.get('gconv-output').innerHTML, /三級紅寶石｜物理攻擊 \+20｜×1/);
  assert.doesNotMatch(elements.get('gconv-output').innerHTML, /四級/);
});

test('轉換九宮格可顯示六階圖示，材料未成組時可點擊並顯示浮字', async () => {
  const { context, elements } = loadGameContext();
  const gems = makeGemInventory(context.GEM_TYPES);
  gems.garnet[6] = 1;
  context.UI.convertSlots = [{ type: 'garnet', lv: 6, n: 1 }];
  context.document.getElementById('gconv-target').value = 'ruby';

  context.renderGemConvert({ gems, fusedGems: [] });

  const html = elements.get('gconv-grid').innerHTML;
  assert.match(html, /六級石榴石/);
  assert.match(html, /gem-garnet-06.png/);
  assert.match(html, /class="gconv-n">×1/);
  assert.match(html, /class="gconv-level">6/);
  assert.equal(elements.get('gconv-output').innerHTML, '');
  const button = elements.get('gconv-btn');
  assert.equal(button.disabled, false);
  const messages = [];
  context.showFloatingText = (anchor, text) => {
    assert.equal(anchor, button);
    messages.push(text);
  };
  context.sendGemUiCommand = () => assert.fail('材料不足不可送出轉換指令');
  await context.runGemConvert();
  assert.equal(context.UI.convertSlots.length, 1);
  context.UI.convertSlots = [];
  context.renderGemConvert({ gems, fusedGems: [] });
  assert.equal(button.disabled, false);
  await context.runGemConvert();
  assert.deepEqual(messages, ['寶石數量不足', '寶石數量不足']);
  assert.ok(!context.UI.gemConvertFx);
});

