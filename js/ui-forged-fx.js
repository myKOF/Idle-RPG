/* 背包神鑄流光：所有格子的旋轉外框畫在「同一張 canvas」上。
   'use strict' 以外不依賴任何遊戲全域，可獨立載入與測試。

   為什麼不用 CSS 動畫：每個旋轉中的 DOM 元素都會被瀏覽器提升成獨立的合成層，每幀要合成一次；
   背包同時有上百個流光格時，成本隨層數線性上升。實測（Chrome 158、Intel UHD 內顯、真實遊戲、
   300 件神鑄、可視約 90 格）：全部格子 CSS 旋轉 ≈ 20–32 FPS，改成單一 canvas ≈ 無流光的八成。
   寫法（mask／clip-path／四邊裁切／純旋轉層）都救不了，只有「層數」才是變數。這也是一般遊戲
   不會有這問題的原因：它們把整個背包畫在同一張畫布上，上百個發光框只是同一次繪製。

   做法：
   - 每種顏色預先算好 FRAMES 張旋轉影格（一條橫向 sprite），執行期只做 drawImage，不再算漸層。
   - canvas 掛在 #inventory-grid 裡（絕對定位、跟著內容捲動，不會與捲動錯位），
     範圍只涵蓋目前掛載的格子；虛擬捲動換視窗時重新量測。
   - 每格依 data-id 帶一個固定相位，不會整排同時閃。
   - 減少動態效果：只畫靜態一幀，不跑迴圈。分頁隱藏／背包不可見／沒有流光格時迴圈自動停止。 */
'use strict';

var ForgedFx = (function () {
  var FRAMES = 96;              // 3.2 秒轉一圈、約 30 次更新／秒
  var PERIOD = 3200;
  var RING = 2;                 // 外框粗細（CSS px），與舊版 padding: 2px 一致
  var sheets = {};              // key → { canvas, fw, fh }
  var states = new WeakMap();   // box → state

  function hexToRgb(hex) {
    var m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(String(hex || '').trim());
    return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : [255, 255, 255];
  }

  function rgba(c, a) { return 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + a + ')'; }

  /* 一種顏色的完整旋轉 sprite：FRAMES 格橫向排列，每格是 fw×fh（裝置像素）的外框。
     角度與舊版 CSS conic-gradient 完全對應（0° 在正上方、順時針）。 */
  function buildSheet(color, fw, fh, ringPx) {
    var canvas = document.createElement('canvas');
    canvas.width = fw * FRAMES; canvas.height = fh;
    var ctx = canvas.getContext('2d');
    if (!ctx) return null;
    var c = hexToRgb(color), white = [255, 255, 255];
    for (var i = 0; i < FRAMES; i++) {
      var ox = i * fw;
      ctx.save();
      ctx.beginPath();
      ctx.rect(ox, 0, fw, fh);
      ctx.rect(ox + ringPx, ringPx, fw - ringPx * 2, fh - ringPx * 2);
      ctx.clip('evenodd');
      // 底色：品質色 25%（舊版 .item-forged-lite 的 background）
      ctx.fillStyle = rgba(c, 0.25);
      ctx.fillRect(ox, 0, fw, fh);
      var g = ctx.createConicGradient(-Math.PI / 2 + (i / FRAMES) * Math.PI * 2, ox + fw / 2, fh / 2);
      g.addColorStop(0, rgba(c, 0));
      g.addColorStop(55 / 360, rgba(c, 1));
      g.addColorStop(72 / 360, rgba(white, 1));
      g.addColorStop(90 / 360, rgba(white, 0));
      g.addColorStop(180 / 360, rgba(c, 0));
      g.addColorStop(235 / 360, rgba(c, 1));
      g.addColorStop(252 / 360, rgba(white, 1));
      g.addColorStop(270 / 360, rgba(white, 0));
      g.addColorStop(1, rgba(white, 0));
      ctx.fillStyle = g;
      ctx.fillRect(ox, 0, fw, fh);
      ctx.restore();
    }
    return canvas;
  }

  function sheetFor(color, fw, fh, scale) {
    var key = color + '|' + fw + 'x' + fh + '|' + scale;
    var s = sheets[key];
    if (!s) {
      var canvas = buildSheet(color, fw, fh, Math.max(1, Math.round(RING * scale)));
      s = sheets[key] = canvas ? { canvas: canvas, fw: fw, fh: fh } : null;
    }
    return s;
  }

  function hash(text) {
    var h = 0;
    for (var i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) | 0;
    return Math.abs(h);
  }

  function reducedMotion() {
    return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  function stateOf(box) {
    var s = states.get(box);
    if (!s) {
      s = { canvas: null, ctx: null, list: [], dirty: true, raf: 0, visible: true, lastIdx: -1, observer: null, resizer: null };
      states.set(box, s);
    }
    return s;
  }

  /* 重新量測：哪些格子要畫、畫在哪。只在格線內容或選取置灰變動時做（會讀版面）。 */
  function measure(box, s) {
    var cells = box.querySelectorAll('.item-cell.item-forged');
    var list = [], minX = 1e9, minY = 1e9, maxX = 0, maxY = 0;
    for (var i = 0; i < cells.length; i++) {
      var el = cells[i];
      var cls = el.classList;
      if (cls.contains('dimmed') || cls.contains('item-cell-dimmed') || cls.contains('forge-na')) continue;
      var w = el.offsetWidth, h = el.offsetHeight;
      if (!(w > 0 && h > 0)) continue;
      var x = el.offsetLeft, y = el.offsetTop;
      list.push({ x: x, y: y, w: w, h: h, color: el.style.getPropertyValue('--item-frame-color') || '#ffffff',
        phase: hash(el.getAttribute('data-id') || String(i)) % FRAMES });
      if (x < minX) minX = x; if (y < minY) minY = y;
      if (x + w > maxX) maxX = x + w; if (y + h > maxY) maxY = y + h;
    }
    s.list = list;
    if (!list.length) { if (s.canvas) s.canvas.style.display = 'none'; return; }
    // 邏輯像素與實際像素的比例：UI shell 可能被 transform 縮放，不補償會糊
    var rect = box.getBoundingClientRect();
    var layoutW = box.offsetWidth || 1;
    var uiScale = rect.width > 0 ? rect.width / layoutW : 1;
    var scale = Math.min(3, Math.max(1, (window.devicePixelRatio || 1) * uiScale));
    s.scale = scale;
    s.originX = minX; s.originY = minY;
    var cv = s.canvas;
    cv.style.display = '';
    cv.style.left = minX + 'px'; cv.style.top = minY + 'px';
    cv.style.width = (maxX - minX) + 'px'; cv.style.height = (maxY - minY) + 'px';
    cv.width = Math.ceil((maxX - minX) * scale); cv.height = Math.ceil((maxY - minY) * scale);
    s.lastIdx = -1;
  }

  function paint(s, t) {
    if (!s.list.length) return;
    var idxBase = reducedMotion() ? 0 : Math.floor((t % PERIOD) / PERIOD * FRAMES);
    if (idxBase === s.lastIdx) return;
    s.lastIdx = idxBase;
    var ctx = s.ctx, sc = s.scale;
    ctx.clearRect(0, 0, s.canvas.width, s.canvas.height);
    for (var i = 0; i < s.list.length; i++) {
      var o = s.list[i];
      var fw = Math.round(o.w * sc), fh = Math.round(o.h * sc);
      var sheet = sheetFor(o.color, fw, fh, sc);
      if (!sheet) continue;
      var frame = reducedMotion() ? o.phase : (idxBase + o.phase) % FRAMES;
      ctx.drawImage(sheet.canvas, frame * sheet.fw, 0, sheet.fw, sheet.fh,
        Math.round((o.x - s.originX) * sc), Math.round((o.y - s.originY) * sc), fw, fh);
    }
  }

  function tick(box, s) {
    s.raf = 0;
    if (!box.isConnected) return;
    if (s.dirty) { s.dirty = false; measure(box, s); }
    if (!s.list.length || !s.visible) return;     // 沒有東西可畫／背包不可見：停止迴圈，下次 invalidate 再啟動
    paint(s, window.performance.now());
    if (!reducedMotion() && !document.hidden) schedule(box, s);
  }

  function schedule(box, s) {
    if (s.raf) return;
    s.raf = window.requestAnimationFrame(function () { tick(box, s); });
  }

  function ensureCanvas(box, s) {
    if (s.canvas) return true;
    var cv = document.createElement('canvas');
    cv.className = 'forged-fx-canvas';
    cv.setAttribute('aria-hidden', 'true');
    var ctx = cv.getContext && cv.getContext('2d');
    if (!ctx) return false;
    s.canvas = cv; s.ctx = ctx;
    box.appendChild(cv);
    if (typeof IntersectionObserver === 'function') {
      s.observer = new IntersectionObserver(function (entries) {
        var visible = entries[entries.length - 1].isIntersecting;
        if (visible === s.visible) return;
        s.visible = visible;
        if (visible) { s.dirty = true; schedule(box, s); }
      });
      s.observer.observe(box);
    }
    if (typeof ResizeObserver === 'function') {
      s.resizer = new ResizeObserver(function () { s.dirty = true; schedule(box, s); });
      s.resizer.observe(box);
    }
    return true;
  }

  /* 格線內容、選取置灰或尺寸變動後呼叫；合併到下一幀才量測。 */
  function invalidate(box) {
    if (!box || typeof window === 'undefined' || !window.requestAnimationFrame) return;
    var s = stateOf(box);
    if (!s.canvas && !box.querySelector('.item-cell.item-forged')) return;   // 沒有流光格就不建立 canvas
    if (!ensureCanvas(box, s)) return;
    if (s.canvas.parentNode !== box) box.appendChild(s.canvas);
    s.dirty = true;
    schedule(box, s);
  }

  /* syncItemGridCells 會把「不是格子」的子節點清掉：重建格線前先把 canvas 摘下，之後再掛回。 */
  function detach(box) {
    var s = states.get(box);
    if (s && s.canvas && s.canvas.parentNode === box) { box.removeChild(s.canvas); return s.canvas; }
    return null;
  }

  function attach(box, canvas) {
    if (canvas && canvas.parentNode !== box) box.appendChild(canvas);
  }

  return { invalidate: invalidate, detach: detach, attach: attach, FRAMES: FRAMES };
})();
