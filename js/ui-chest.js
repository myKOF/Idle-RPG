'use strict';
if (typeof STR !== 'function') { var STR = function (id) { return '[#' + id + ']'; }; } // STR 安全網：單檔載入時的備援，真正的實作在 js/strings.js
/* ============ 熔爐寶箱區（主執行緒） ============
   熔爐頁上方的置頂寶箱列（index.html #nf-chests）。只讀 newforge 面板的 chests（{ 編號: { lv, xp, n, on } }）
   與 header 面板的金幣；定義、升級費用、掉落機率用兩端共載的 js/chest.js 純函式算，與 Worker 扣款同一支。
   開啟／升級送 chest.open／chest.upgrade，獎勵以全畫面彈窗顯示。
   版面：寶箱結構（解鎖、等級、存滿）改變才整段重建；經驗條、數量、按鈕狀態每次快照定點更新，
   避免拆解每 2 秒改一次經驗就把滑鼠底下的提示整個換掉。
   寶箱圖依品質載入透明 WebP；未解鎖時本體置灰並疊上鎖鏈與掛鎖。 */

var CHEST_UI = { bound: false, sig: '', results: [] };
var CHEST_SHAKE_MS = 1500;
var CHEST_LID_OPEN_MS = 150;
var CHEST_OPENING_MS = CHEST_SHAKE_MS + CHEST_LID_OPEN_MS;
var CHEST_REVEAL_ROW_MS = 100;
var CHEST_DRAG_INERTIA_MS = 260;
var CHEST_DRAG_INERTIA_MIN_SPEED = .02;
var CHEST_DRAG_INERTIA_MAX_SPEED = 12;

var CHEST_ART_FILES = {
  common: 'bronze',
  rare: 'fine',
  epic: 'epic',
  legendary: 'legendary',
  mythic: 'mythic'
};

function chestUiEsc(s) { return esc(String(s)); }
function chestUiPendingKey(id) { return nodePendingKey('chest:' + id); }
function chestUiPending(id) { return typeof isUiCommandPending === 'function' && isUiCommandPending(chestUiPendingKey(id)); }

/* ---- 未解鎖的鎖鏈與掛鎖 ---- */
function chestLockSVG(id) {
  var gradientId = 'nfc-chain-' + id;
  var paint = 'url(#' + gradientId + ')';
  // 沿對角線排列交錯的鏈環。
  var chainLinks = function (x1, y1, x2, y2) {
    var out = '', steps = 9, ang = Math.atan2(y2 - y1, x2 - x1) * 180 / Math.PI;
    for (var i = 0; i <= steps; i++) {
      var x = x1 + (x2 - x1) * i / steps, y = y1 + (y2 - y1) * i / steps;
      out += i % 2
        ? '<rect x="' + (x - 6).toFixed(1) + '" y="' + (y - 1.6).toFixed(1) + '" width="12" height="3.2" rx="1.6" fill="' + paint + '" stroke="#202328" stroke-width=".8" transform="rotate(' + ang.toFixed(1) + ' ' + x.toFixed(1) + ' ' + y.toFixed(1) + ')"/>'
        : '<ellipse cx="' + x.toFixed(1) + '" cy="' + y.toFixed(1) + '" rx="6.5" ry="3.8" fill="none" stroke="' + paint + '" stroke-width="2.6" transform="rotate(' + ang.toFixed(1) + ' ' + x.toFixed(1) + ' ' + y.toFixed(1) + ')"/>';
    }
    return out;
  };
  return '<svg class="nfc-art-lock" viewBox="0 0 120 84" aria-hidden="true" focusable="false">' +
    '<defs><linearGradient id="' + gradientId + '" x1="0" y1="0" x2="0" y2="1">' +
    '<stop offset="0" stop-color="#d7dbe2"/><stop offset=".5" stop-color="#8b9099"/><stop offset="1" stop-color="#3c4048"/>' +
    '</linearGradient></defs>' +
    chainLinks(14, 18, 106, 69) + chainLinks(106, 18, 14, 69) +
    '<path d="M51 44V37A9 9 0 0 1 69 37V44" fill="none" stroke="#2b2e34" stroke-width="6"/>' +
    '<path d="M51 44V37A9 9 0 0 1 69 37V44" fill="none" stroke="' + paint + '" stroke-width="3.6"/>' +
    '<rect x="45" y="43" width="30" height="24" rx="4" fill="' + paint + '" stroke="#1d2025" stroke-width="1.4"/>' +
    '<circle cx="60" cy="52" r="3" fill="#15171b"/><path d="M58.6 53.5H61.4L62.2 60H57.8Z" fill="#15171b"/>' +
    '</svg>';
}

/* ---- 提示 ---- */
function chestDropTipHTML(def, st) {
  var row = chestLevelDef(def, st.lv);
  if (!row) return '';
  var html = '<div class="nfc-tip-head">' + chestUiEsc(STR(2511, st.lv, chestRollsText(row))) + '</div>';
  html += chestDropOdds(row).map(function (o) {
    var pct = o.pct >= 10 ? o.pct.toFixed(1) : o.pct >= 1 ? o.pct.toFixed(2) : o.pct.toFixed(3);
    return '<div class="nfc-tip-row"><span>' + chestUiEsc(chestDropText(o.drop)) + '</span><b>' + pct + '%</b></div>';
  }).join('');
  var next = chestLevelDef(def, st.lv + 1);
  if (next && st.lv < chestMaxLevel(def)) html += '<hr><div class="nfc-tip-note">' + chestUiEsc(STR(2512, st.lv + 1, chestRollsText(next))) + '</div>';
  return html;
}

/* ---- 卡片 ---- */
function chestCardHTML(def, st) {
  var locked = !st.on, maxed = st.lv >= chestMaxLevel(def);
  var quality = Object.hasOwn(CHEST_ART_FILES, def.quality) ? def.quality : 'common';
  var cls = 'nfc-card q-' + quality + (locked ? ' is-locked' : '') + (maxed ? ' is-max' : '');
  var h = '<article class="' + cls + '" data-chest-id="' + def.id + '">';
  h += '<div class="nfc-art"' + (locked ? '' : ' data-tt-title="' + chestUiEsc(def.name) + '" data-tt-desc="' + chestUiEsc(chestDropTipHTML(def, st)) + '"') + '>' +
    '<img class="nfc-art-chest" src="images/chests/' + CHEST_ART_FILES[quality] + '.webp" alt="">' +
    (locked ? chestLockSVG(def.id) : '') +
    (locked ? '' : '<span class="nfc-count" data-nfc-count></span>') + '</div>';
  h += '<div class="nfc-title"><span class="nfc-name">' + chestUiEsc(def.name) + '</span>' +
    (locked ? '' : '<span class="nfc-lv">Lv.' + st.lv + '</span>') + '</div>';
  if (locked) {
    var r = chestUnlockRarity(def);
    h += '<div class="nfc-locked-hint">' + chestUiEsc(r >= 0 && RARITIES[r] ? STR(2506, RARITIES[r].name) : STR(2505)) + '</div>';
    return h + '</article>';
  }
  h += '<div class="nfc-bar" data-nfc-bar><i data-nfc-fill></i><span data-nfc-xp></span></div>';
  h += '<div class="nfc-btns">' +
    '<button type="button" class="btn sm nfc-open" data-chest-open="' + def.id + '" data-chest-count="1">' + chestUiEsc(STR(2502)) + '</button>' +
    '<button type="button" class="btn sm nfc-open" data-chest-open="' + def.id + '" data-chest-count="all">' + chestUiEsc(STR(2503)) + '</button>' +
    (maxed
      ? '<span class="nfc-max">' + chestUiEsc(STR(2504)) + '</span>'
      : '<button type="button" class="btn sm nfc-up" data-chest-upgrade="' + def.id + '"><span class="nfc-up-arrow">⬆</span><img src="images/icon_gold.png" class="res-icon" alt=""><span data-nfc-cost></span></button>') +
    '</div>';
  return h + '</article>';
}

/* 每次快照的定點更新：數量、經驗條、按鈕可用狀態與費用 */
function chestUpdateCard(card, def, st, gold) {
  if (!st.on) return;
  var row = chestLevelDef(def, st.lv), need = Number(row.need) || 1, full = st.n >= CHEST_MAX_COUNT;
  var pending = chestUiPending(def.id);
  var count = card.querySelector('[data-nfc-count]');
  if (count) {
    setTextIfChanged(count, '×' + fmtFull(st.n));
    setAttrIfChanged(count, 'data-tip', STR(2507, fmtFull(st.n), fmtFull(CHEST_MAX_COUNT)));
  }
  var bar = card.querySelector('[data-nfc-bar]');
  if (bar) {
    var shown = Math.min(need, Math.floor(st.xp));
    var fill = bar.querySelector('[data-nfc-fill]');
    var pct = full ? 100 : Math.max(0, Math.min(100, st.xp / need * 100));
    var width = pct.toFixed(1) + '%';
    if (fill && fill.style.width !== width) fill.style.width = width;
    bar.classList.toggle('is-full', full);
    setTextIfChanged(bar.querySelector('[data-nfc-xp]'), full ? STR(2508) : fmt(shown) + ' / ' + fmt(need));
    setAttrIfChanged(bar, 'data-tip', full ? STR(2509, fmtFull(CHEST_MAX_COUNT)) : STR(2510, fmtFull(shown), fmtFull(need), fmtFull(Math.max(0, Math.ceil(need - st.xp)))));
  }
  card.querySelectorAll('[data-chest-open]').forEach(function (btn) {
    var dis = pending || st.n <= 0;
    if (btn.disabled !== dis) btn.disabled = dis;
    var all = btn.getAttribute('data-chest-count') === 'all';
    setAttrIfChanged(btn, 'data-tip', all ? STR(2513, fmtFull(st.n)) : STR(2514));
  });
  var up = card.querySelector('[data-chest-upgrade]');
  if (up) {
    var cost = chestUpgradeCost(def, st.lv);
    if (up.disabled !== pending) up.disabled = pending;
    up.classList.toggle('nf-part-poor', cost !== null && gold < cost);
    setTextIfChanged(up.querySelector('[data-nfc-cost]'), cost === null ? '' : fmt(cost));
    setAttrIfChanged(up, 'data-tip', cost === null ? '' : STR(2515, st.lv + 1, fmtFull(cost)));
  }
}

function chestUiState(store, def) { return chestEntry(def, store && store[def.id]); }

function renderNewForgeChests(nfSnapshot, headerSnapshot) {
  var box = $id('nf-chests');
  if (!box || typeof CHESTS === 'undefined') return;
  chestUiBind(box);
  var store = (nfSnapshot && nfSnapshot.chests) || {};
  var gold = Number(headerSnapshot && headerSnapshot.player && headerSnapshot.player.gold) || 0;
  var row = box.querySelector('.nfc-row');
  // 結構簽章：解鎖、等級、滿級、遺物機率倍率（影響提示內的掉落機率）改變才重建
  var sig = String(chestRelicMult()) + '|' + CHESTS.map(function (def) {
    var st = chestUiState(store, def);
    return def.id + ':' + (st.on ? 1 : 0) + ':' + st.lv;
  }).join(',');
  if (!row || CHEST_UI.sig !== sig) {
    CHEST_UI.sig = sig;
    var maxLevel = CHESTS.reduce(function (highest, def) { return Math.max(highest, chestMaxLevel(def)); }, 0);
    var help = '<button type="button" class="pg-help nfc-help" data-tt-title="' + chestUiEsc(STR(2483)) + '" data-tt-desc="' + chestUiEsc(STR(2484, fmtFull(CHEST_MAX_COUNT), maxLevel)) + '">?</button>';
    box.innerHTML = '<div class="nfc-head"><span class="nfc-head-title">' + chestUiEsc(STR(2483)) + '</span>' + help + '</div>' +
      '<div class="nfc-row">' + CHESTS.map(function (def) { return chestCardHTML(def, chestUiState(store, def)); }).join('') + '</div>';
    row = box.querySelector('.nfc-row');
  }
  CHESTS.forEach(function (def) {
    var card = row.querySelector('[data-chest-id="' + def.id + '"]');
    if (card) chestUpdateCard(card, def, chestUiState(store, def), gold);
  });
}

/* ---- 開箱獎勵 ---- */
function chestResultImage(src) {
  return '<img src="' + chestUiEsc(src) + '" alt="" draggable="false" decoding="async">';
}

function chestRewardIconHTML(rw) {
  switch (rw.k) {
    case 'gold': return chestResultImage('images/icon_gold.png');
    case 'scrap': return chestResultImage('images/icon_scrap.png');
    case 'essence': return chestResultImage('images/icon_essence.png');
    case 'ancientEssence': return chestResultImage('images/icon_ancient_essence.png');
    case 'dust': return chestResultImage('images/icon_divine_stone.png');
    case 'soulOrigin': return chestResultImage('images/icon_soul_origin.png');
    case 'invitation': return '🎟';
    case 'skillXp': return '📘';
    case 'xp': return '⭐';
    case 'gem': return gemIconHTML(rw.type, rw.lv);
    case 'rune': return chestResultImage(runeStoneSrc(rw.id));
    case 'relic': return relicIconHTML(rw);
  }
  return '';
}

function chestEquipmentBadgesHTML(item) {
  var stars = item.ancientCount > 7
    ? '<span class="nfc-res-ancient-count"><span class="ancient-star">✡</span>×' + item.ancientCount + '</span>'
    : ancientStarBadgeHTML(item);
  return '<span class="nfc-res-badges" aria-hidden="true">' + stars + '<span class="ic-lv">' + item.level + '</span></span>';
}

// 沒有裝備品質的資源沿用各自識別色；寶石／符文／裝備由既有品質資料決定。
var CHEST_RESOURCE_FRAME_COLORS = {
  gold: '#ffd700', scrap: '#9aa5b1', essence: '#c084fc', ancientEssence: '#f5c542',
  dust: '#78bfff', soulOrigin: '#ff6bcb', invitation: '#c7a65c',
  skillXp: '#38bdf8', xp: '#4ade80', relic: '#c7a65c'
};
function chestRewardFrameColor(rw) {
  if (rw.k === 'equip') return itemFrameColor(rw.r);
  if (rw.k === 'gem') return GEM_TIER_COLORS[rw.lv];
  if (rw.k === 'rune') return RUNE_BY_ID[rw.id] && RUNE_BY_ID[rw.id].color;
  return CHEST_RESOURCE_FRAME_COLORS[rw.k];
}
function chestRewardGlowHTML() {
  return '<span class="nfc-res-quality-fx" aria-hidden="true"><i></i></span>';
}

function chestSlotHTML(rw, item) {
  var frameColor = chestRewardFrameColor(rw);
  var color = frameColor ? ' style="--nfc-rarity:' + frameColor + '"' : '';
  var cls = 'nfc-res-slot' + (rw.k === 'relic' ? ' is-relic' : '');
  var glow = frameColor && (rw.k !== 'equip' || rw.r >= 6) ? chestRewardGlowHTML() : '';
  if (rw.k === 'equip') cls += itemRarityEffectClass(rw.r);
  var label = chestRewardName(rw), icon, badge = '';
  if (item) {
    label += ' ' + STR(1146, item.level) + ' ' + STR(1184, item.ancientCount);
    icon = item.icon ? chestResultImage('images/' + item.icon) : '⚔';
    badge = chestEquipmentBadgesHTML(item);
  } else {
    label = STR(2495, label, fmtFull(rw.n));
    icon = chestRewardIconHTML(rw);
    if (rw.n > 1) badge = '<b aria-hidden="true">×' + fmt(rw.n) + '</b>';
  }
  return '<li class="' + cls + '"' + color + ' aria-label="' + chestUiEsc(label) + '">' +
    glow + '<span class="nfc-res-ico" aria-hidden="true">' + icon + '</span>' + badge + '</li>';
}

function chestResultSlots(rewards) {
  var slots = [], end = 0;
  function add(rw, item) {
    var html = chestSlotHTML(rw, item);
    end += item ? item.n : 1;
    // 只共用相鄰相同格子的模板，虛擬清單仍按end逐格展開，不加總顯示數量。
    var last = slots[slots.length - 1];
    if (last && last.html === html) last.end = end;
    else slots.push({ end: end, html: html });
  }
  rewards.forEach(function (rw) {
    if (rw.k === 'equip') rw.items.forEach(function (item) { add(rw, item); });
    else add(rw);
  });
  return { slots: slots, total: end };
}

/* 只建立捲動位置附近的格子，全開也能逐件查看。 */
function chestBindResultGrid(viewport, rewards, deferReveal) {
  var grid = viewport.querySelector('.nfc-res-list');
  var track = grid.parentNode;
  var slots = rewards.slots, total = rewards.total, pack = rewards.pack;
  var columns = 1, stride = 1, first = -1, last = -1;
  var revealed = 0, revealTimer = null, stopped = false;
  var started = 0, revealing = false, revealTicks = 0;
  var revealRowMs = Math.max(1, CHEST_REVEAL_ROW_MS);
  var renderFrame = null, skinWidth = 0;
  var scrollTimer = null, scrolling = false;
  var inertiaFrame = null, maxScroll = 0;
  viewport.style.setProperty('--nfc-count', Math.max(1, total));

  function updateRevealed(from, animate) {
    for (var i = Math.max(from, first); i < Math.min(revealed, last); i++) {
      var node = grid.children[i - first];
      node.classList.remove('is-pending');
      node.setAttribute('aria-hidden', 'false');
      if (animate) node.classList.add('is-entering');
    }
  }

  function rangeHTML(start, end) {
    // 大批結果已逐件展開，可直接索引。舊式分組清單則用累計結束位置二分定位。
    var low = 0, high = pack ? 0 : slots.length;
    while (low < high) {
      var mid = (low + high) >>> 1;
      if (slots[mid].end <= start) low = mid + 1;
      else high = mid;
    }
    var html = '';
    while (start < end) {
      var template, limit;
      if (pack) {
        var rw = chestReadReward(pack, start);
        template = chestSlotHTML(rw, rw.items && rw.items[0]);
        limit = start + 1;
      } else {
        var slot = slots[low++];
        template = slot.html;
        limit = Math.min(end, slot.end);
      }
      for (; start < limit; start++) {
        var pending = start >= revealed;
        var cell = template.replace('<li ', '<li data-nfc-index="' + start + '" aria-hidden="' + pending + '" ');
        html += pending ? cell.replace('class="', 'class="is-pending ') : cell;
      }
    }
    return html;
  }

  function render() {
    if (stopped) return;
    var top = viewport.scrollTop, height = viewport.clientHeight;
    var startRow = Math.max(0, Math.floor(top / stride) - 1);
    var start = startRow * columns;
    var end = Math.min(total, Math.ceil((top + height) / stride + 1) * columns);
    if (start === first && end === last) return;
    if (first < 0 || start >= last || end <= first) {
      grid.innerHTML = rangeHTML(start, end);
    } else {
      // 保留重疊格，避免每捲一列就重建整窗及重啟所有旋轉光暈。
      while (first < start) { grid.firstElementChild.remove(); first++; }
      while (last > end) { grid.lastElementChild.remove(); last--; }
      if (start < first) grid.insertAdjacentHTML('afterbegin', rangeHTML(start, first));
      if (end > last) grid.insertAdjacentHTML('beforeend', rangeHTML(last, end));
    }
    first = start;
    last = end;
    grid.style.top = (startRow * stride) + 'px';
    if (typeof InventorySkin !== 'undefined') InventorySkin.prepare(viewport, skinWidth, '.nfc-res-slot.eff-mythic');
  }

  function resize() {
    if (stopped) return;
    var style = getComputedStyle(grid);
    var gap = parseFloat(style.rowGap);
    var nextStride = parseFloat(style.gridAutoRows) + gap;
    var nextColumns = style.gridTemplateColumns.split(' ').length;
    if (stride !== nextStride || columns !== nextColumns) first = -1;
    stride = nextStride;
    columns = nextColumns;
    skinWidth = viewport.clientWidth;
    track.style.height = Math.max(0, Math.ceil(total / columns) * stride - gap) + 'px';
    maxScroll = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
    viewport.classList.toggle('is-scrollable', maxScroll > 0);
    render();
  }

  function showAll() {
    if (stopped || !revealing || revealed >= total) return;
    var from = revealed;
    revealed = total;
    clearTimeout(revealTimer);
    revealTimer = null;
    updateRevealed(from, false);
  }

  function stopInertia() {
    if (inertiaFrame !== null) cancelAnimationFrame(inertiaFrame);
    inertiaFrame = null;
  }
  function coast(speed) {
    stopInertia();
    if (stopped || Math.abs(speed) < CHEST_DRAG_INERTIA_MIN_SPEED) return;
    var velocity = Math.max(-CHEST_DRAG_INERTIA_MAX_SPEED, Math.min(CHEST_DRAG_INERTIA_MAX_SPEED, speed));
    var position = viewport.scrollTop, lastTime = performance.now();
    function step() {
      inertiaFrame = null;
      if (stopped || drag) return;
      var now = performance.now(), elapsed = now - lastTime;
      if (elapsed > 250) return; // 長時間切離分頁後，不恢復過期的慣性。
      var dt = Math.min(64, Math.max(0, elapsed));
      var decay = Math.exp(-dt / CHEST_DRAG_INERTIA_MS);
      position = Math.max(0, Math.min(maxScroll, position + velocity * CHEST_DRAG_INERTIA_MS * (1 - decay)));
      viewport.scrollTop = position;
      velocity *= decay;
      lastTime = now;
      if (position <= 0 || position >= maxScroll || Math.abs(velocity) < CHEST_DRAG_INERTIA_MIN_SPEED) return;
      inertiaFrame = requestAnimationFrame(step);
    }
    inertiaFrame = requestAnimationFrame(step);
  }

  var drag = null;
  viewport.addEventListener('pointerdown', function (e) {
    if (e.pointerType !== 'mouse' || (e.button !== 0 && e.button !== 1)) return;
    stopInertia();
    if (stopped || maxScroll <= 0) return;
    e.preventDefault();
    drag = { id: e.pointerId, y: e.clientY, top: viewport.scrollTop,
      lastY: e.clientY, lastAt: performance.now(), velocity: 0, moved: false };
    viewport.setPointerCapture(e.pointerId);
    viewport.classList.add('is-dragging');
  });
  viewport.addEventListener('pointermove', function (e) {
    if (drag && e.pointerId === drag.id) {
      if (drag.y !== e.clientY) showAll();
      var scale = window.UiCanvas ? window.UiCanvas.scale : 1;
      var now = performance.now(), dt = now - drag.lastAt;
      if (dt > 0) {
        var speed = (drag.lastY - e.clientY) / scale / dt;
        drag.velocity = !drag.moved || speed * drag.velocity < 0 ? speed : .3 * drag.velocity + .7 * speed;
        drag.moved = true;
      }
      drag.lastY = e.clientY;
      drag.lastAt = now;
      viewport.scrollTop = Math.max(0, Math.min(maxScroll, drag.top + (drag.y - e.clientY) / scale));
    }
  });
  viewport.addEventListener('pointerup', function (e) {
    if (!drag || e.pointerId !== drag.id) return;
    var released = drag;
    drag = null;
    viewport.classList.remove('is-dragging');
    if (viewport.hasPointerCapture(released.id)) viewport.releasePointerCapture(released.id);
    // 停住後才放開不滑動；只取最近的手勢速度，並換算為設計像素。
    if (performance.now() - released.lastAt < 80) coast(released.velocity);
  });
  viewport.addEventListener('pointercancel', function () {
    stopInertia();
    var cancelled = drag;
    drag = null;
    viewport.classList.remove('is-dragging');
    if (cancelled && viewport.hasPointerCapture(cancelled.id)) viewport.releasePointerCapture(cancelled.id);
  });
  viewport.addEventListener('lostpointercapture', function () {
    drag = null;
    viewport.classList.remove('is-dragging');
  });
  viewport.addEventListener('scroll', function () {
    if (stopped) return;
    if (!scrolling) { scrolling = true; viewport.classList.add('is-scrolling'); }
    clearTimeout(scrollTimer);
    scrollTimer = setTimeout(function () {
      scrollTimer = null;
      scrolling = false;
      viewport.classList.remove('is-scrolling');
    }, 120);
    if (renderFrame !== null) return;
    renderFrame = requestAnimationFrame(function () { renderFrame = null; render(); });
  }, { passive: true });
  viewport.addEventListener('wheel', function (e) { if (e.deltaY) { stopInertia(); showAll(); } }, { passive: true });
  viewport.addEventListener('touchstart', stopInertia, { passive: true });
  viewport.addEventListener('touchmove', showAll, { passive: true });
  viewport.addEventListener('keydown', function (e) {
    if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(e.key)) { stopInertia(); showAll(); }
  });
  resize();
  function reveal() {
    if (stopped || revealed >= total) return;
    var elapsed = performance.now() - started;
    var ticks = 1 + Math.floor(elapsed / revealRowMs);
    var from = revealed;
    if (ticks > revealTicks) {
      // 欄數變更後，下一拍從目前進度揭示到新格網的列尾。
      var nextRow = Math.floor(revealed / columns) + ticks - revealTicks;
      revealed = Math.min(total, nextRow * columns);
      revealTicks = ticks;
      updateRevealed(from, true);
    }
    if (revealed < total) revealTimer = setTimeout(reveal, revealTicks * revealRowMs - elapsed);
    else revealTimer = null;
  }
  function start() {
    if (stopped || revealing) return;
    revealing = true;
    started = performance.now();
    reveal();
  }
  if (!deferReveal) start();
  var observer = new ResizeObserver(resize);
  observer.observe(viewport);
  return { start: start, disconnect: function () {
    stopped = true;
    stopInertia();
    clearTimeout(revealTimer);
    clearTimeout(scrollTimer);
    if (renderFrame !== null) cancelAnimationFrame(renderFrame);
    observer.disconnect();
    if (drag && viewport.hasPointerCapture(drag.id)) viewport.releasePointerCapture(drag.id);
  } };
}

function chestShowResult(res) {
  var def = res && CHEST_BY_ID[res.chestId];
  if (!def) return;
  if ($id('nfc-result')) { CHEST_UI.results.push(res); return; }
  var summary = [STR(2518, def.name, fmtFull(res.opened))];
  if (res.doubled) summary.push(STR(2516, fmtFull(res.doubled)));
  var eq = res.equip || {};
  if (eq.forge || eq.inv || eq.salvaged) summary.push(STR(2517, fmtFull(eq.forge || 0), fmtFull(eq.inv || 0), fmtFull(eq.salvaged || 0)));
  var pack = chestResultPacks.get(res);
  var rewards = pack ? { pack: pack, total: pack.codes.length } : chestResultSlots(res.rewards);
  var el = document.createElement('dialog');
  el.id = 'nfc-result';
  var quality = Object.hasOwn(CHEST_ART_FILES, def.quality) ? def.quality : 'common';
  el.className = 'nfc-result q-' + quality;
  el.style.setProperty('--nfc-shake-time', CHEST_SHAKE_MS + 'ms');
  el.style.setProperty('--nfc-lid-open-time', CHEST_LID_OPEN_MS + 'ms');
  el.setAttribute('aria-label', summary.join(' '));
  var art = chestResultImage('images/chests/' + CHEST_ART_FILES[quality] + '.webp');
  el.innerHTML = '<div class="nfc-res-content"><div class="nfc-res-art" aria-hidden="true">' +
    '<div class="nfc-res-fx"><i class="nfc-res-halo"></i><i class="nfc-res-rays"></i></div>' +
    '<div class="nfc-res-chest"><div class="nfc-res-sprite"><img class="nfc-res-sheet" src="images/chests/opening/' +
    CHEST_ART_FILES[quality] + '.webp?v=20261129-no-seam-v6" alt="" draggable="false" decoding="async"></div>' +
    '<div class="nfc-res-fallback">' + art + '</div><i class="nfc-res-inner"></i></div></div>' +
    '<div class="nfc-res-rewards" aria-hidden="true" inert><div class="nfc-res-scroll" tabindex="0" hidden><div class="nfc-res-track">' +
    '<ul class="nfc-res-list" role="list"></ul></div></div>' +
    '<button type="button" class="btn primary nfc-res-confirm" hidden disabled>' + chestUiEsc(STR(149)) + '</button></div></div>';
  hideTooltip();
  ($id('ui-stage') || document.body).appendChild(el);
  el.showModal();
  var viewport = el.querySelector('.nfc-res-scroll');
  viewport.hidden = !rewards.total;
  // 先量好獎勵區；箱體獨立置中，開蓋光效開始時才縮小上移到預留區。
  var observer = rewards.total ? chestBindResultGrid(viewport, rewards, true) : null;
  var openingTimer = null, effectTimer = null, ready = false, dismissed = false;
  var openingSoundPlayed = false;
  var confirm = el.querySelector('.nfc-res-confirm');
  if (typeof UISound !== 'undefined') UISound.prepareChestOpening(def.id);
  function openingSound() {
    if (dismissed || openingSoundPlayed) return;
    var charge = el.getAnimations({ subtree: true }).find(function (animation) {
      return animation.animationName === 'nfc-chest-charge';
    });
    // 計時器可能早於實際動畫完成；暫停或掉幀時等搖晃確實結束再播。
    if (charge && (charge.playState === 'running' || charge.playState === 'paused') &&
        (charge.currentTime === null || charge.currentTime < CHEST_SHAKE_MS)) {
      Promise.resolve(charge.finished).then(openingSound, function () {});
      return;
    }
    openingSoundPlayed = true;
    if (typeof UISound !== 'undefined') UISound.chestOpened(def.id, function () { return !dismissed; });
  }
  function lightEffects() {
    clearTimeout(effectTimer);
    effectTimer = null;
    if (!dismissed) {
      el.classList.add('has-opening-fx');
      openingSound();
    }
  }
  el.addEventListener('animationstart', function (e) {
    if (e.animationName === 'nfc-open-sheet') lightEffects();
  });
  el.addEventListener('animationend', function (e) {
    if (e.animationName === 'nfc-chest-charge') openingSound();
  });
  function opened() {
    if (dismissed) return;
    openingTimer = null;
    // 上移的CSS Transition可能比計時器晚一個繪圖影格起播，實際抵達後才揭示物品。
    var arriving = el.getAnimations({ subtree: true }).filter(function (animation) {
      return animation.playState === 'running' && (animation.animationName === 'nfc-open-sheet' ||
        animation.transitionProperty === 'top' || animation.transitionProperty === 'scale');
    });
    if (arriving.length) {
      Promise.all(arriving.map(function (animation) {
        return Promise.resolve(animation.finished).catch(function () {});
      })).then(opened);
      return;
    }
    ready = true;
    el.classList.remove('is-opening');
    el.classList.add('is-opened');
    var panel = el.querySelector('.nfc-res-rewards');
    panel.inert = false;
    panel.setAttribute('aria-hidden', 'false');
    if (observer) observer.start();
    confirm.hidden = false;
    confirm.disabled = false;
    confirm.focus({ preventScroll: true });
  }
  // 冷快取時等箱圖解碼完成才開始計時，避免空白畫面吃掉開箱演出。
  Promise.all(Array.from(el.querySelectorAll('.nfc-res-chest img')).map(function (img) {
    return img.decode().catch(function () { el.classList.add('is-art-fallback'); });
  })).then(function () {
    if (dismissed) return;
    el.classList.add('is-opening');
    // CSS的startTime要等首個渲染影格才確定；避免主執行緒忙碌時倒數先跑。
    return Promise.all(el.getAnimations({ subtree: true }).map(function (animation) {
      return Promise.resolve(animation.ready).catch(function () {});
    }));
  }).then(function () {
    if (dismissed) return;
    var charge = el.getAnimations({ subtree: true }).find(function (animation) {
      return animation.animationName === 'nfc-chest-charge';
    });
    var elapsed = charge ? Math.max(0, Number(charge.currentTime) || 0) : 0;
    // ready可能在起播後才回呼；扣掉CSS已播放時間，保留同一演出時間軸。
    effectTimer = setTimeout(lightEffects, Math.max(0, CHEST_SHAKE_MS - elapsed));
    openingTimer = setTimeout(opened, Math.max(0, CHEST_OPENING_MS - elapsed));
  });
  function dismiss() {
    if (dismissed) return;
    dismissed = true;
    clearTimeout(openingTimer);
    clearTimeout(effectTimer);
    if (typeof UISound !== 'undefined') UISound.stopChestOpening(def.id);
    if (observer) observer.disconnect();
    el.getAnimations({ subtree: true }).forEach(function (animation) { animation.cancel(); });
    CHEST_UI.results.length = 0;
    if (el.open) el.close();
    el.remove();
  }
  el.addEventListener('cancel', function (e) {
    e.preventDefault();
    if (ready) dismiss();
  });
  el.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    if (ready && !e.repeat && !e.isComposing) dismiss();
  });
  confirm.addEventListener('click', function () { if (ready) dismiss(); });
  el.addEventListener('close', dismiss);
}

/* ---- 事件委派（容器本身不重建，只綁一次） ---- */
function chestUiBind(box) {
  if (CHEST_UI.bound) return;
  CHEST_UI.bound = true;
  box.addEventListener('click', function (e) {
    var t = e.target && e.target.closest ? e.target : null;
    if (!t) return;
    var open = t.closest('[data-chest-open]');
    if (open) {
      var id = parseInt(open.getAttribute('data-chest-open'), 10);
      if (chestUiPending(id)) return;
      var snap = typeof uiNewForgePanelSnapshot === 'function' ? uiNewForgePanelSnapshot() : null;
      var st = chestEntry(CHEST_BY_ID[id], snap && snap.chests && snap.chests[id]);
      var count = open.getAttribute('data-chest-count') === 'all' ? Math.min(CHEST_MAX_COUNT, Math.max(1, st.n)) : 1;
      sendUiCommand('chest.open', { chestId: id, count: count }, {
        keys: [chestUiPendingKey(id)], panels: ['newforge', 'header']
      }).then(function (res) {
        if (res && typeof res === 'object' && (chestResultPacks.has(res) || res.rewards)) chestShowResult(res);
      }).catch(function (error) { reportUiCommandFailure(STR(2519), error, ['newforge']); });
      return;
    }
    var up = t.closest('[data-chest-upgrade]');
    if (up) {
      var uid2 = parseInt(up.getAttribute('data-chest-upgrade'), 10);
      if (chestUiPending(uid2)) return;
      var chestUpgradeFeedback = makeUpgradeSuccessFeedback(up, 'chest.upgrade');
      sendUiCommand('chest.upgrade', { chestId: uid2 }, {
        keys: [chestUiPendingKey(uid2)], panels: ['newforge', 'header']
      }).then(chestUpgradeFeedback).catch(function (error) { reportUiCommandFailure(STR(2520), error, ['newforge', 'header']); });
    }
  });
}
