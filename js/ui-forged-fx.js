/* 背包神鑄流光：所有格子的旋轉外框畫在「同一張 canvas」上。
   'use strict' 以外不依賴任何遊戲全域，可獨立載入與測試。

   為什麼不用 CSS 動畫：每個旋轉中的 DOM 元素都會被瀏覽器提升成獨立的合成層，每幀要合成一次；
   背包同時有上百個流光格時，成本隨層數線性上升。實測（Chrome 158、Intel UHD 內顯、真實遊戲、
   300 件神鑄、可視約 90 格）：全部格子 CSS 旋轉 ≈ 20–32 FPS，改成單一 canvas ≈ 無流光的八成。
   寫法（mask／clip-path／四邊裁切／純旋轉層）都救不了，只有「層數」才是變數。這也是一般遊戲
   不會有這問題的原因：它們把整個背包畫在同一張畫布上，上百個發光框只是同一次繪製。

   做法：
   - 每種顏色與尺寸共用一張旋轉圖集，首次分幀建立，完成後只做 drawImage。
   - canvas 固定為背包視窗大小，隨捲動更新位置，只畫與視窗相交的格子。
   - 每格依 data-id 帶一個固定相位，不會整排同時閃。
   - 減少動態效果：只補需要的靜態相位，補完即停止。分頁隱藏／背包不可見／沒有流光格時也停止更新。 */
'use strict';

var ForgedFx = (function () {
  var FRAMES = 96;              // 3.2 秒轉一圈、約 30 次更新／秒
  var PERIOD = 3200;
  var RING = 2;                 // 外框粗細（CSS px），與舊版 padding: 2px 一致
  var SHEET_COLUMNS = Math.ceil(Math.sqrt(FRAMES));
  var SHEET_CACHE_LIMIT = 9;
  var SHEET_FRAMES_PER_TICK = 8;
  var sheets = new Map();
  var states = new WeakMap();   // box → state
  var motion = null;

  function hexToRgb(hex) {
    var m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(String(hex || '').trim());
    return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : [255, 255, 255];
  }

  function rgba(c, a) { return 'rgba(' + c[0] + ',' + c[1] + ',' + c[2] + ',' + a + ')'; }

  function createSheet(color, fw, fh, ring) {
    var canvas = document.createElement('canvas');
    canvas.width = fw * SHEET_COLUMNS;
    canvas.height = fh * Math.ceil(FRAMES / SHEET_COLUMNS);
    var ctx = canvas.getContext('2d');
    if (!ctx) return null;
    return { canvas: canvas, ctx: ctx, color: hexToRgb(color), fw: fw, fh: fh, ring: ring,
      ready: new Uint8Array(FRAMES), next: 0 };
  }

  /* 一格是 fw×fh（裝置像素）的外框。角度沿用 CSS 版（0° 在正上方、順時針）。 */
  function buildSheetFrame(sheet, frame) {
    var ctx = sheet.ctx, c = sheet.color, white = [255, 255, 255];
    var fw = sheet.fw, fh = sheet.fh, ring = sheet.ring;
    var ox = (frame % SHEET_COLUMNS) * fw;
    var oy = Math.floor(frame / SHEET_COLUMNS) * fh;
    ctx.save();
    ctx.beginPath();
    ctx.rect(ox, oy, fw, fh);
    ctx.rect(ox + ring, oy + ring, fw - ring * 2, fh - ring * 2);
    ctx.clip('evenodd');
    ctx.fillStyle = rgba(c, 0.25);
    ctx.fillRect(ox, oy, fw, fh);
    var g = ctx.createConicGradient(-Math.PI / 2 + (frame / FRAMES) * Math.PI * 2, ox + fw / 2, oy + fh / 2);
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
    ctx.fillRect(ox, oy, fw, fh);
    ctx.restore();
    sheet.ready[frame] = 1;
  }

  function sheetFor(color, fw, fh, scale) {
    var ring = Math.max(1, Math.round(RING * scale));
    var key = color + '|' + fw + 'x' + fh + '|' + ring;
    var sheet = sheets.get(key);
    if (sheet) sheets.delete(key);
    else sheet = createSheet(color, fw, fh, ring);
    if (sheet) sheets.set(key, sheet);
    if (sheets.size > SHEET_CACHE_LIMIT) sheets.delete(sheets.keys().next().value);
    return sheet;
  }

  function hash(text) {
    var h = 0;
    for (var i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) | 0;
    return Math.abs(h);
  }

  function stateOf(box) {
    var s = states.get(box);
    if (!s) {
      s = { canvas: null, ctx: null, list: [], dirty: true, scrolled: true, raf: 0, visible: true, lastIdx: -1 };
      states.set(box, s);
    }
    return s;
  }

  /* 重新量測：哪些格子要畫、畫在哪。只在格線內容或選取置灰變動時做（會讀版面）。 */
  function measure(box, s) {
    var width = box.clientWidth, height = box.clientHeight;
    s.list = [];
    if (!(width > 0 && height > 0)) return;
    var uiScale = box.getBoundingClientRect().width / (box.offsetWidth || 1);
    s.scale = Math.min(3, Math.max(1, (window.devicePixelRatio || 1) * uiScale));
    s.width = width;
    s.height = height;
    var cells = box.querySelectorAll('.item-cell.item-forged');
    for (var i = 0; i < cells.length; i++) {
      var el = cells[i];
      var cls = el.classList;
      if (cls.contains('dimmed') || cls.contains('item-cell-dimmed') || cls.contains('forge-na')) continue;
      var w = el.offsetWidth, h = el.offsetHeight;
      if (!(w > 0 && h > 0)) continue;
      // 虛擬格的縱向位置來自 transform，offsetTop 仍是格線原點。
      var top = el._inventoryTop === undefined ? el.offsetTop : el._inventoryTop;
      s.list.push({ x: el.offsetLeft, y: top, h: h,
        fw: Math.round(w * s.scale), fh: Math.round(h * s.scale),
        color: el.style.getPropertyValue('--item-frame-color') || '#ffffff',
        phase: hash(el.getAttribute('data-id') || String(i)) % FRAMES });
    }
  }

  function updateViewport(box, s) {
    var top = box.scrollTop;
    var bottom = top + s.height;
    s.inView = s.list.filter(function (cell) { return cell.y < bottom && cell.y + cell.h > top; });
    var cv = s.canvas;
    cv.style.display = s.inView.length ? '' : 'none';
    if (!s.inView.length) return;
    s.top = top;
    cv.style.top = top + 'px';
    cv.style.width = s.width + 'px';
    cv.style.height = s.height + 'px';
    var pixelWidth = Math.ceil(s.width * s.scale), pixelHeight = Math.ceil(s.height * s.scale);
    // 設定相同的位圖尺寸也會清空並重置繪圖狀態。
    if (cv.width !== pixelWidth) cv.width = pixelWidth;
    if (cv.height !== pixelHeight) cv.height = pixelHeight;
  }

  function paint(s, idxBase, reduced) {
    var ctx = s.ctx, sc = s.scale;
    var budget = SHEET_FRAMES_PER_TICK;
    // 先填圖集再讀圖集，避免在同一影格交錯修改與複製畫布。
    for (var i = 0; i < s.inView.length && budget > 0; i++) {
      var o = s.inView[i];
      if (o.sheet === undefined) o.sheet = sheetFor(o.color, o.fw, o.fh, sc);
      var sheet = o.sheet;
      if (!sheet) continue;
      var frame = (idxBase + o.phase) % FRAMES;
      if (!sheet.ready[frame]) {
        buildSheetFrame(sheet, frame);
        budget--;
      }
    }
    // 動畫優先產生當前需要的位置，剩餘額度依序填滿可見品質的圖集。
    for (var j = 0; !reduced && j < s.inView.length && budget > 0; j++) {
      var activeSheet = s.inView[j].sheet;
      if (!activeSheet) continue;
      while (activeSheet.next < FRAMES && budget > 0) {
        var next = activeSheet.next++;
        if (activeSheet.ready[next]) continue;
        buildSheetFrame(activeSheet, next);
        budget--;
      }
    }
    var needsStaticFrame = false;
    ctx.clearRect(0, 0, s.canvas.width, s.canvas.height);
    for (var k = 0; k < s.inView.length; k++) {
      var cell = s.inView[k], atlas = cell.sheet;
      var frameId = (idxBase + cell.phase) % FRAMES;
      if (!atlas || !atlas.ready[frameId]) {
        if (atlas !== null) needsStaticFrame = true;
        if (reduced || cell.lastFrame === undefined) continue;
        frameId = cell.lastFrame;
      }
      cell.lastFrame = frameId;
      var fw = cell.fw, fh = cell.fh;
      ctx.drawImage(atlas.canvas, (frameId % SHEET_COLUMNS) * fw, Math.floor(frameId / SHEET_COLUMNS) * fh, fw, fh,
        Math.round(cell.x * sc), Math.round((cell.y - s.top) * sc), fw, fh);
    }
    return reduced && needsStaticFrame;
  }

  function tick(box, s, now) {
    s.raf = 0;
    if (!box.isConnected || !s.visible || s.scrolling || document.hidden) return;
    if (s.dirty) measure(box, s);
    if (s.dirty || s.scrolled) {
      updateViewport(box, s);
      s.lastIdx = -1;
      s.dirty = s.scrolled = false;
    }
    if (!s.inView.length) return;
    var reduced = motion && motion.matches;
    var idxBase = reduced ? 0 : Math.floor((now % PERIOD) / PERIOD * FRAMES);
    if (idxBase !== s.lastIdx) {
      // 靜態模式只補畫需要的相位，完成後就停止排程。
      s.lastIdx = paint(s, idxBase, reduced) ? -1 : idxBase;
    }
    if (s.canvas.style.visibility) s.canvas.style.visibility = '';
    if (!reduced || s.lastIdx < 0) schedule(box, s);
  }

  function schedule(box, s) {
    if (s.raf || !s.visible || s.scrolling || document.hidden) return;
    s.raf = window.requestAnimationFrame(function (now) { tick(box, s, now); });
  }

  function ensureCanvas(box, s) {
    if (s.canvas) return true;
    var cv = document.createElement('canvas');
    cv.className = 'forged-fx-canvas';
    cv.style.left = '0';
    cv.style.display = 'none';
    cv.setAttribute('aria-hidden', 'true');
    var ctx = cv.getContext && cv.getContext('2d');
    if (!ctx) return false;
    s.canvas = cv; s.ctx = ctx;
    box.appendChild(cv);
    box.addEventListener('scroll', function () { s.scrolled = true; schedule(box, s); }, { passive: true });
    if (window.matchMedia) {
      motion = motion || window.matchMedia('(prefers-reduced-motion: reduce)');
      if (motion.addEventListener) motion.addEventListener('change', function () { s.lastIdx = -1; schedule(box, s); });
    }
    document.addEventListener('visibilitychange', function () { s.dirty = true; schedule(box, s); });
    if (typeof IntersectionObserver === 'function') {
      var observer = new IntersectionObserver(function (entries) {
        var visible = entries[entries.length - 1].isIntersecting;
        if (visible === s.visible) return;
        s.visible = visible;
        if (visible) { s.dirty = true; schedule(box, s); }
      });
      observer.observe(box);
    }
    if (typeof ResizeObserver === 'function') {
      var resizer = new ResizeObserver(function () { s.dirty = true; schedule(box, s); });
      resizer.observe(box);
    }
    return true;
  }

  /* 格線內容、選取置灰或尺寸變動後呼叫；合併到下一幀才量測。 */
  function invalidate(box) {
    if (!box || typeof window === 'undefined' || !window.requestAnimationFrame) return;
    var s = stateOf(box);
    if (s.scrolling) return;
    if (!s.canvas && !box.querySelector('.item-cell.item-forged')) return;   // 沒有流光格就不建立 canvas
    if (!ensureCanvas(box, s)) return;
    if (s.canvas.parentNode !== box) box.appendChild(s.canvas);
    s.dirty = true;
    schedule(box, s);
  }

  function setScrolling(box, scrolling) {
    var s = stateOf(box);
    s.scrolling = scrolling;
    if (scrolling) {
      if (s.canvas) s.canvas.style.visibility = 'hidden';
    } else {
      invalidate(box);
    }
  }

  /* Canvas 保留在格線尾端，讓格子增量更新時可直接插在它前面。 */
  function canvasFor(box) {
    var s = states.get(box);
    return s && s.canvas && s.canvas.parentNode === box ? s.canvas : null;
  }

  return { invalidate: invalidate, setScrolling: setScrolling, canvasFor: canvasFor, FRAMES: FRAMES };
})();
