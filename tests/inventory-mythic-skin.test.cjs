'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'js/ui-inventory-skin.js'), 'utf8');

function mount() {
  const frames = [], images = [], canvases = [], classes = new Set(), properties = new Map(), selectors = [];
  const sample = { width: 62.5 };
  const box = {
    isConnected: true,
    querySelector: selector => {
      selectors.push(selector);
      if (sample.dimmed && selector.includes(':not(.dimmed)')) return null;
      return sample;
    },
    classList: { add: n => classes.add(n), remove: n => classes.delete(n) },
    style: { setProperty: (k, v) => properties.set(k, v), removeProperty: k => properties.delete(k) }
  };
  let reads = 0, failRaster = false;
  const c = {
    devicePixelRatio: 2,
    requestAnimationFrame(fn) { frames.push(fn); return frames.length; },
    getComputedStyle(cell, pseudo) {
      reads++;
      if (!pseudo) return { width: cell.width + 'px', height: '58px', borderRadius: '5px' };
      const values = { background: 'linear-gradient(#112233, #aabbcc)',
        'border-image-source': 'url("data:image/svg+xml,%3Csvg%3E%3C/svg%3E")' };
      return { getPropertyValue: n => values[n] || '' };
    },
    Image: function () { images.push(this); },
    document: { createElement(name) {
      assert.equal(name, 'canvas');
      const canvas = { getContext: () => ({ drawImage() {} }), toDataURL() {
        if (failRaster) throw new Error('SecurityError');
        return 'data:image/png;base64,skin' + canvases.length;
      } };
      canvases.push(canvas); return canvas;
    } }
  };
  c.window = c; vm.createContext(c); vm.runInContext(source, c);
  return { c, box, sample, frames, images, canvases, classes, properties, selectors,
    flush: () => frames.shift()(), reads: () => reads, fail: on => { failRaster = on; } };
}

test('大量同格背景只量測／點陣化一次，成功前沿用原CSS，DPR與邏輯格尺寸正確', () => {
  const m = mount();
  for (let i = 0; i < 100; i++) m.c.InventorySkin.prepare(m.box, 1080);
  assert.equal(m.frames.length, 1); assert.equal(m.reads(), 0);
  m.flush(); assert.equal(m.images.length, 1); assert.equal(m.reads(), 3);
  assert.equal(m.classes.size, 0);
  const svg = decodeURIComponent(m.images[0].src.split(',').slice(1).join(','));
  assert.match(svg, /width="62.5" height="58"/);
  assert.match(svg, /linear-gradient\(#112233, #aabbcc\)/);
  assert.match(svg, /&quot;data:image\/svg\+xml/);
  assert.doesNotMatch(svg, /item-icon|ancient-star|data-id/);
  m.images[0].onload();
  assert.equal(m.canvases[0].width, 125); assert.equal(m.canvases[0].height, 116);
  assert.ok(m.classes.has('inventory-mythic-skin-ready'));
  for (let i = 0; i < 100; i++) m.c.InventorySkin.prepare(m.box, 1080);
  assert.equal(m.frames.length, 0); assert.equal(m.reads(), 3); assert.equal(m.canvases.length, 1);
});

test('開箱可指定神話樣本共用同一快取，選擇器變更合併為最新請求且背包預設保持', () => {
  const m = mount();
  m.c.InventorySkin.prepare(m.box, 1080);
  m.c.InventorySkin.prepare(m.box, 1080, '.nfc-res-slot.eff-mythic');
  assert.equal(m.frames.length, 1);
  m.flush(); assert.equal(m.selectors.at(-1), '.nfc-res-slot.eff-mythic');
  m.images[0].onload();
  m.c.InventorySkin.prepare(m.box, 1080, '.nfc-res-slot.eff-mythic');
  assert.equal(m.frames.length, 0);
  m.c.InventorySkin.prepare(m.box, 1080);
  m.flush(); assert.equal(m.selectors.at(-1), '.item-cell.eff-mythic');
  m.images[1].onload(); assert.ok(m.classes.has('inventory-mythic-skin-ready'));
});

test('Resize及DPR變更重建；舊非同步結果與A→B→A不覆蓋目前快取', () => {
  const m = mount();
  m.c.InventorySkin.prepare(m.box, 1080); m.flush(); m.images[0].onload();
  const initial = m.properties.get('--inventory-mythic-skin');
  m.c.InventorySkin.prepare(m.box, 900); m.flush();
  m.c.InventorySkin.prepare(m.box, 1080); m.images[1].onload();
  assert.equal(m.properties.get('--inventory-mythic-skin'), initial);
  m.sample.width = 54;
  m.c.InventorySkin.prepare(m.box, 900); m.flush();
  m.c.devicePixelRatio = 3;
  m.c.InventorySkin.prepare(m.box, 900); m.flush();
  m.images[2].onload(); assert.equal(m.canvases.length, 1);
  m.images[3].onload(); assert.equal(m.canvases.length, 2);
  assert.equal(m.canvases[1].width, 162);
});

test('暫時性解碼或Canvas失敗在同尺寸後續渲染可恢復', () => {
  const m = mount();
  m.c.InventorySkin.prepare(m.box, 1080); m.flush(); m.images[0].onload();
  m.c.InventorySkin.prepare(m.box, 900); m.flush(); m.fail(true); m.images[1].onload();
  assert.equal(m.classes.size, 0); assert.equal(m.properties.size, 0);
  m.c.InventorySkin.prepare(m.box, 900); m.flush(); m.images[2].onerror();
  assert.equal(m.classes.size, 0);
  m.fail(false);
  m.c.InventorySkin.prepare(m.box, 900); m.flush(); m.images[3].onload();
  assert.ok(m.classes.has('inventory-mythic-skin-ready'));
});

test('永久不支援時每尺寸最多三次，停止反覆生成；Resize後可重新嘗試', () => {
  const m = mount();
  for (let i = 0; i < 3; i++) {
    m.c.InventorySkin.prepare(m.box, 1080); m.flush(); m.images[i].onerror();
  }
  for (let i = 0; i < 100; i++) m.c.InventorySkin.prepare(m.box, 1080);
  assert.equal(m.frames.length, 0); assert.equal(m.images.length, 3);
  assert.equal(m.classes.size, 0); assert.equal(m.properties.size, 0);
  m.c.InventorySkin.prepare(m.box, 900); m.flush(); m.images[3].onload();
  assert.ok(m.classes.has('inventory-mythic-skin-ready'));
});

test('所有神話格因選取部位置灰時仍可生成底圖，恢復選取不重複生成', () => {
  const m = mount(); m.sample.dimmed = true;
  m.c.InventorySkin.prepare(m.box, 1080); m.flush();
  assert.equal(m.images.length, 1);
  m.images[0].onload(); assert.ok(m.classes.has('inventory-mythic-skin-ready'));
  m.sample.dimmed = false;
  m.c.InventorySkin.prepare(m.box, 1080);
  assert.equal(m.frames.length, 0); assert.equal(m.canvases.length, 1);
});

test('空格、未顯示與移除的容器不建立背景，重新掛載後正常恢復', () => {
  const m = mount(); m.box.querySelector = () => null;
  m.c.InventorySkin.prepare(m.box, 1080); m.flush(); assert.equal(m.images.length, 0);
  m.box.querySelector = () => m.sample; m.sample.width = 0;
  m.c.InventorySkin.prepare(m.box, 1080); m.flush(); assert.equal(m.images.length, 0);
  m.sample.width = 62.5; m.box.isConnected = false;
  m.c.InventorySkin.prepare(m.box, 1080); m.flush(); assert.equal(m.images.length, 0);
  m.box.isConnected = true; m.c.InventorySkin.prepare(m.box, 1080); m.flush();
  m.box.isConnected = false; m.images[0].onload(); assert.equal(m.classes.size, 0);
  m.box.isConnected = true; m.c.InventorySkin.prepare(m.box, 1080); m.flush(); m.images[1].onload();
  assert.ok(m.classes.has('inventory-mythic-skin-ready'));
});

test('快取只作用背包神話格，選取置灰共用底圖，關鍵字不符合格沿用隱藏底圖', () => {
  const css = fs.readFileSync(path.join(root, 'css/style.css'), 'utf8');
  const rules = css.match(/#inventory-grid\.inventory-mythic-skin-ready[^}]+}/g);
  assert.equal(rules.length, 2);
  for (const rule of rules) {
    assert.match(rule, /\.item-cell\.eff-mythic:not\(\.item-cell-dimmed\)/);
    assert.doesNotMatch(rule, /:not\(\.dimmed\)/);
    assert.doesNotMatch(rule, /\.eq-slot|#sk-tooltip|\.selected/);
  }
  const index = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  assert.ok(index.indexOf('src="js/ui-inventory-skin.js') < index.indexOf('src="js/ui.js'));
});

test('創世與混沌各有獨立快取：變數、ready class、版本互不影響，神話預設不變', () => {
  const m = mount();
  const S = m.c.InventorySkin;
  S.prepare(m.box, 1080);
  S.prepare(m.box, 1080, '.item-cell.eff-genesis', S.GENESIS);
  S.prepare(m.box, 1080, '.item-cell.eff-chaos', S.CHAOS);
  assert.equal(m.frames.length, 3);
  while (m.frames.length) m.flush();
  assert.deepEqual(m.selectors.slice(-3), ['.item-cell.eff-mythic', '.item-cell.eff-genesis', '.item-cell.eff-chaos']);
  assert.equal(m.images.length, 3);
  m.images[1].onload();
  assert.ok(m.classes.has('inventory-genesis-skin-ready'));
  assert.ok(m.properties.has('--inventory-genesis-skin'));
  assert.ok(!m.classes.has('inventory-mythic-skin-ready') && !m.classes.has('inventory-chaos-skin-ready'));
  m.images[2].onload();
  m.images[0].onload();
  assert.deepEqual([...m.classes].sort(),
    ['inventory-chaos-skin-ready', 'inventory-genesis-skin-ready', 'inventory-mythic-skin-ready']);
  // 全部就緒後，重複 render 不再排任何一張
  for (let i = 0; i < 50; i++) {
    S.prepare(m.box, 1080);
    S.prepare(m.box, 1080, '.item-cell.eff-genesis', S.GENESIS);
    S.prepare(m.box, 1080, '.item-cell.eff-chaos', S.CHAOS);
  }
  assert.equal(m.frames.length, 0); assert.equal(m.canvases.length, 3);
});

test('其中一種品質烘焙失敗，只清掉自己的變數與 class', () => {
  const m = mount();
  const S = m.c.InventorySkin;
  S.prepare(m.box, 1080); S.prepare(m.box, 1080, '.item-cell.eff-chaos', S.CHAOS);
  while (m.frames.length) m.flush();
  m.images[0].onload();
  m.images[1].onerror();
  assert.ok(m.classes.has('inventory-mythic-skin-ready'));
  assert.ok(!m.classes.has('inventory-chaos-skin-ready'));
  assert.ok(m.properties.has('--inventory-mythic-skin') && !m.properties.has('--inventory-chaos-skin'));
});

test('創世、混沌快取規則只作用背包格，不碰選取與置灰', () => {
  const BS = String.fromCharCode(92);
  const css = fs.readFileSync(path.join(root, 'css/style.css'), 'utf8');
  for (const [name, eff] of [['genesis', 'eff-genesis'], ['chaos', 'eff-chaos']]) {
    const rules = css.match(new RegExp('#inventory-grid' + BS + '.inventory-' + name + '-skin-ready[^}]+}', 'g'));
    assert.equal(rules.length, 2);
    for (const rule of rules) {
      assert.ok(rule.includes('.item-cell.' + eff + ':not(.item-cell-dimmed)'));
      assert.doesNotMatch(rule, /:not\(\.dimmed\)|\.eq-slot|#sk-tooltip|\.selected/);
    }
  }
  const ui = fs.readFileSync(path.join(root, 'js/ui.js'), 'utf8');
  assert.match(ui, /InventorySkin\.prepare\(box, entryClientWidth, '\.item-cell\.eff-genesis', InventorySkin\.GENESIS\)/);
  assert.match(ui, /InventorySkin\.prepare\(box, entryClientWidth, '\.item-cell\.eff-chaos', InventorySkin\.CHAOS\)/);
});
