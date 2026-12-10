'use strict';
if (typeof STR !== 'function') { var STR = function (id) { return '[#' + id + ']'; }; } // STR 安全網：單檔載入時的備援，真正的實作在 js/strings.js
/* 只讀 header.player；Worker 原子扣件。選取與昇華演出為本機暫態。 */
var _relicUiSig = '', _relicUiBound = false, _relicUiSelected = 0;
var _relicUiBusy = {}, _relicCelebrationTimer = 0, _relicCelebrationReturn = 0;
var _relicUiBatchBusy = false;
var _relicUpgradeBadgeBound = false;
var RELIC_BATCH_REVEAL_STEP_MS = 100;
function relicUiPlayer() {
  var h = typeof peekUiPanelData === 'function' ? peekUiPanelData('header') : null;
  return (h && h.player) || null;
}
function relicBatchUiPending() {
  return _relicUiBatchBusy || (typeof isUiCommandPending === 'function' && isUiCommandPending(nodePendingKey('relic:all')));
}
function relicUiPending(id) {
  return relicBatchUiPending() || !!_relicUiBusy[id] ||
    (typeof isUiCommandPending === 'function' && isUiCommandPending(nodePendingKey('relic:' + id)));
}
function updateRelicUpgradeBadge(player) {
  var badge = $id('relic-upgrade-badge'), button = $id('relic-upgrade-all');
  if (!badge && !button) return;
  var store = (player && player.relics) || {};
  var ready = RELICS.some(function (relic) {
    var cur = relicEntry(relic.id, store);
    return cur.lv > 0 && cur.lv < relicMaxLevel(relic) &&
      cur.n >= relicNextCost(relic.id, store) && !relicUiPending(relic.id);
  });
  if (badge) badge.hidden = !ready;
  if (button) button.disabled = !ready || Object.keys(_relicUiBusy).length > 0;
}
function bindRelicUpgradeBadge() {
  if (_relicUpgradeBadgeBound || typeof WorkerBridge === 'undefined' ||
      typeof WorkerBridge.on !== 'function' || typeof MSG_OUT === 'undefined') return;
  _relicUpgradeBadgeBound = true;
  WorkerBridge.on(MSG_OUT.PANEL, function (msg) {
    if (msg && msg.name === 'header') updateRelicUpgradeBadge(msg.data && msg.data.player);
  });
  updateRelicUpgradeBadge(relicUiPlayer());
}
function relicUiEsc(s) { return esc(String(s)); }
function relicIconPath(id) { return 'images/relics/relic-' + String(id).padStart(2, '0') + '.webp?v=20261129-v3'; }
function relicIconHTML(relic) {
  return '<span class="rl-icon"><img src="' + relicIconPath(relic.id) + '" alt="" width="256" height="256" draggable="false"></span>';
}
function relicTooltipDesc(relic, store) {
  var cur = relicEntry(relic.id, store), max = relicMaxLevel(relic);
  var html = relicUiEsc(cur.lv ? relicDescAt(relic, cur.lv) : STR(2473, relicDescAt(relic, 1)));
  if (cur.lv && cur.lv < max) html += '<hr><span class="rl-tip-next">' + relicUiEsc(STR(2461, relicDescAt(relic, cur.lv + 1))) + '</span>';
  if (!cur.lv) html += '<hr>' + relicUiEsc(STR(2481));
  return html;
}
function relicTooltipHTML(relic, store) {
  return '<div class="skt-name">' + relicUiEsc(relic.name) + '</div><div class="skt-desc">' + relicTooltipDesc(relic, store) + '</div>';
}
function relicShowTooltip(anchor) {
  var relic = RELIC_BY_ID[Number(anchor.getAttribute('data-relic-select'))];
  if (!relic) return;
  var p = relicUiPlayer();
  showSkillTooltipHTML($id('sk-tooltip'), relicTooltipHTML(relic, (p && p.relics) || {}), anchor);
}
function relicCardHTML(relic, store) {
  var cur = relicEntry(relic.id, store), max = relicMaxLevel(relic), selected = _relicUiSelected === relic.id;
  var owned = cur.lv > 0, maxed = cur.lv >= max, cost = relicNextCost(relic.id, store);
  var pending = relicUiPending(relic.id), ready = owned && !maxed && cur.n >= cost;
  var cls = 'rl-card' + (owned ? ' is-owned' : ' is-locked') + (maxed ? ' is-max' : '') + (ready ? ' is-ready' : '') + (selected ? ' is-selected' : '');
  var h = '<article class="' + cls + '" data-relic-id="' + relic.id + '">';
  h += '<span class="rl-niche" aria-hidden="true"></span>';
  h += '<button type="button" class="rl-select" data-relic-select="' + relic.id + '" aria-expanded="' + selected + '" aria-controls="rl-actions-' + relic.id + '" data-tt-title="' + relicUiEsc(relicUiEsc(relic.name)) + '" data-tt-desc="' + relicUiEsc(relicTooltipDesc(relic, store)) + '">';
  h += '<span class="rl-card-art">' + relicIconHTML(relic) +
    (ready && !pending ? '<span class="rl-ready-dot" aria-hidden="true"></span>' : '') + '</span>' +
    '<span class="rl-name">' + relicUiEsc(relic.name) + '</span>';
  h += '<span class="rl-lv">' + relicUiEsc(owned ? STR(2463, cur.lv, max) : STR(2476, max)) + '</span></button>';
  h += '<div class="rl-actions" id="rl-actions-' + relic.id + '"' + (selected ? '' : ' hidden') + '>';
  if (owned && !maxed) {
    h += '<button type="button" class="btn rl-up" data-relic-up="' + relic.id + '"' + (ready && !pending ? '' : ' disabled') + '>' + STR(2459) + '</button>';
    h += '<span class="rl-requirement' + (ready ? ' is-enough' : '') + '">' + relicUiEsc(STR(2475, cur.n, cost)) + '</span>';
  } else {
    h += '<button type="button" class="btn rl-up" disabled>' + STR(maxed ? 2460 : 2459) + '</button>';
    h += '<span class="rl-requirement">' + relicUiEsc(maxed ? STR(2474, cur.n) : STR(2481)) + '</span>';
  }
  return h + '</div></article>';
}
function renderRelics(force) {
  if (!force && UI.panelScrolling) return;
  var p = relicUiPlayer();
  updateRelicUpgradeBadge(p);
  var list = $id('relic-list');
  if (!list || typeof RELICS === 'undefined') return;
  bindRelicUi();
  var store = (p && p.relics) || {}, until = Number(p && p.relicReturnUntil) || 0;
  var buffMin = until > Date.now() ? Math.ceil((until - Date.now()) / 60000) : 0;
  var sig = JSON.stringify(store) + '|' + buffMin + '|' + _relicUiSelected + '|' + RELICS.filter(function (r) { return relicUiPending(r.id); }).map(function (r) { return r.id; }).join(',');
  if (!force && sig === _relicUiSig) return;
  _relicUiSig = sig;
  var owned = 0, sum = 0, max = 0;
  RELICS.forEach(function (r) { var lv = relicLevel(r.id, store); if (lv) owned++; sum += lv; max += relicMaxLevel(r); });
  $id('relic-owned').textContent = owned + '/' + RELICS.length;
  $id('relic-levels').textContent = sum + '/' + max;
  var buff = $id('relic-buff');
  if (buff) { buff.hidden = !buffMin; buff.textContent = buffMin ? STR(2472, buffMin) : ''; }
  var focus = document.activeElement, focusId = focus && (focus.getAttribute('data-relic-select') || focus.getAttribute('data-relic-up'));
  var focusKind = focus && focus.hasAttribute('data-relic-up') ? 'up' : 'select';
  var tipAnchor = UI.tooltipAnchor, tipId = tipAnchor && tipAnchor.getAttribute('data-relic-select');
  if (tipId) hideTooltip();
  list.innerHTML = '<div class="rl-grid">' + RELICS.map(function (r) { return relicCardHTML(r, store); }).join('') + '</div>';
  if (focusId) {
    var restore = list.querySelector('[data-relic-' + focusKind + '="' + focusId + '"]');
    if (!restore || restore.disabled) restore = list.querySelector('[data-relic-select="' + focusId + '"]');
    if (restore) restore.focus({ preventScroll: true });
  }
  if (tipId) {
    var anchor = list.querySelector('[data-relic-select="' + tipId + '"]');
    if (anchor && anchor.matches(':hover')) relicShowTooltip(anchor);
  }
}
function relicCloseCelebration() {
  clearTimeout(_relicCelebrationTimer);
  var el = $id('relic-celebration');
  if (!el || el.hidden) return;
  el.hidden = true;
  var anchor = $id('relic-list').querySelector('[data-relic-select="' + _relicCelebrationReturn + '"]');
  if (anchor && UI.tab === 'relics') anchor.focus({ preventScroll: true });
}
function relicOpenCelebration(html, returnId) {
  if (UI.tab !== 'relics' || document.hidden) return null;
  hideTooltip();
  var overlay = $id('relic-celebration');
  if (!overlay) {
    overlay = document.createElement('div'); overlay.id = 'relic-celebration'; overlay.className = 'rl-celebration'; overlay.hidden = true;
    overlay.setAttribute('role', 'dialog'); overlay.setAttribute('aria-modal', 'true'); overlay.setAttribute('aria-labelledby', 'rl-celebration-title');
    (document.getElementById('ui-shell') || document.body).appendChild(overlay);
    overlay.addEventListener('click', function (e) {
      e.stopPropagation();
      relicCloseCelebration();
    });
    overlay.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { e.preventDefault(); relicCloseCelebration(); }
      if (e.key === 'Tab') {
        e.preventDefault();
        var list = overlay.querySelector('.rl-batch-list');
        (list && document.activeElement !== list ? list : overlay.querySelector('button')).focus();
      }
    });
  }
  clearTimeout(_relicCelebrationTimer);
  _relicCelebrationReturn = returnId;
  overlay.innerHTML = html;
  overlay.hidden = false;
  overlay.querySelector('button').focus({ preventScroll: true });
  return overlay;
}
function relicCelebrate(relic, before) {
  var html = '<div class="rl-ascension"><span class="rl-ascension-title" id="rl-celebration-title">' + STR(2477) + '</span>' +
    '<div class="rl-ascension-art"><span class="rl-halo"></span><span class="rl-orbit"></span><span class="rl-rays"></span>' + relicIconHTML(relic) + '</div>' +
    '<h3>' + relicUiEsc(relic.name) + '</h3><div class="rl-level-rise">' + relicUiEsc(STR(2478, before, before + 1)) + '</div>' +
    '<div class="rl-effect-before">' + relicUiEsc(STR(2479, relicDescAt(relic, before))) + '</div>' +
    '<div class="rl-effect-after">' + relicUiEsc(STR(2480, relicDescAt(relic, before + 1))) + '</div>' +
    '<button type="button" class="btn" data-relic-dismiss>' + STR(155) + '</button></div>';
  if (relicOpenCelebration(html, relic.id)) _relicCelebrationTimer = setTimeout(relicCloseCelebration, 4500);
}
function relicBatchRowHTML(upgrade) {
  var relic = RELIC_BY_ID[upgrade.relicId];
  var frameColor = chestRewardFrameColor({ k: 'relic' });
  return '<li class="rl-batch-row"><span class="nfc-res-slot is-relic rl-batch-icon" role="img" aria-label="' +
    relicUiEsc(relic.name) + '" style="--nfc-rarity:' + frameColor + '">' + chestRewardGlowHTML() +
    '<span class="nfc-res-ico" aria-hidden="true">' + relicIconHTML(relic) + '</span></span>' +
    '<span class="rl-batch-level">' + relicUiEsc(STR(2478, upgrade.before, upgrade.after)) + '</span>' +
    '<span class="rl-batch-effect">' + relicUiEsc(relicDescAt(relic, upgrade.after)) + '</span></li>';
}
function relicCelebrateBatch(upgrades) {
  var html = '<div class="rl-ascension rl-batch-ascension"><span class="rl-ascension-title" id="rl-celebration-title">' +
    STR(2477) + '</span><ul class="rl-batch-list" tabindex="0" aria-labelledby="rl-celebration-title"></ul>' +
    '<button type="button" class="btn" data-relic-dismiss>' + STR(155) + '</button></div>';
  var overlay = relicOpenCelebration(html, upgrades[0].relicId);
  if (!overlay) return;
  var list = overlay.querySelector('.rl-batch-list'), revealed = 0;
  var started = performance.now();
  function revealNext() {
    var elapsed = performance.now() - started;
    var due = Math.min(upgrades.length, 1 + Math.floor(elapsed / RELIC_BATCH_REVEAL_STEP_MS));
    if (revealed < due) {
      var follow = list.scrollHeight - list.scrollTop - list.clientHeight <= 2;
      var rows = '';
      while (revealed < due) rows += relicBatchRowHTML(upgrades[revealed++]);
      list.insertAdjacentHTML('beforeend', rows);
      if (follow) list.scrollTop = list.scrollHeight;
    }
    if (revealed < upgrades.length) {
      var delay = revealed * RELIC_BATCH_REVEAL_STEP_MS - (performance.now() - started);
      _relicCelebrationTimer = setTimeout(revealNext, Math.max(1, Math.ceil(delay)));
    }
  }
  revealNext();
}
function relicUpgradeAllFromUi() {
  if (this.disabled || relicBatchUiPending()) return;
  var panels = ['header', 'inv', 'tower'];
  _relicUiBatchBusy = true;
  var action = sendUiCommand('relic.upgradeAll', {}, { keys: nodePendingKey('relic:all'), panels: panels });
  renderRelics(true);
  action.then(function (upgrades) {
    if (!Array.isArray(upgrades) || !upgrades.length) return;
    if (typeof UISound !== 'undefined') UISound.relicUpgraded();
    relicCelebrateBatch(upgrades);
  }, function (error) {
    reportUiCommandFailure(STR(2598), error, panels);
  }).finally(function () {
    _relicUiBatchBusy = false;
    renderRelics(true);
  });
}
function bindRelicDragScroll(list) {
  var drag = null, suppressClick = false, scrollFrame = 0;
  function applyDragScroll() {
    scrollFrame = 0;
    list.scrollTo(drag.nextLeft, drag.nextTop);
  }
  function endDrag(e) {
    if (!drag || (e && e.pointerId !== undefined && e.pointerId !== drag.id)) return;
    if (scrollFrame) {
      window.cancelAnimationFrame(scrollFrame);
      applyDragScroll();
    }
    var id = drag.id; drag = null;
    list.classList.remove('is-dragging');
    if (list.hasPointerCapture(id)) list.releasePointerCapture(id);
  }
  list.addEventListener('pointerdown', function (e) {
    if (e.pointerType !== 'mouse' || e.button !== 0) return;
    suppressClick = false;
    var width = list.clientWidth, height = list.clientHeight;
    var maxX = list.scrollWidth - width, maxY = list.scrollHeight - height;
    if (maxX <= 0 && maxY <= 0) return;
    var scale = window.UiCanvas ? window.UiCanvas.scale : 1, rect = list.getBoundingClientRect();
    // 原生捲軸維持自己的拖曳操作。
    if (e.clientX >= rect.left + (list.clientLeft + width) * scale ||
        e.clientY >= rect.top + (list.clientTop + height) * scale) return;
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY,
      left: list.scrollLeft, top: list.scrollTop, maxX: maxX, maxY: maxY, scale: scale, moved: false };
  });
  list.addEventListener('pointermove', function (e) {
    if (!drag || e.pointerId !== drag.id) return;
    if (!(e.buttons & 1)) { endDrag(e); return; }
    var dx = drag.x - e.clientX, dy = drag.y - e.clientY;
    if (!drag.moved) {
      if (Math.max(drag.maxX > 0 ? Math.abs(dx) : 0, drag.maxY > 0 ? Math.abs(dy) : 0) < 4) return;
      drag.moved = true; suppressClick = true;
      list.setPointerCapture(e.pointerId);
      list.classList.add('is-dragging');
      hideTooltip();
    }
    e.preventDefault();
    drag.nextLeft = Math.max(0, Math.min(drag.maxX, drag.left + dx / drag.scale));
    drag.nextTop = Math.max(0, Math.min(drag.maxY, drag.top + dy / drag.scale));
    if (!scrollFrame) scrollFrame = window.requestAnimationFrame(applyDragScroll);
  });
  list.addEventListener('pointerup', endDrag);
  list.addEventListener('pointercancel', endDrag);
  list.addEventListener('lostpointercapture', endDrag);
  list.addEventListener('click', function (e) {
    if (!suppressClick || e.detail === 0) return; // 鍵盤啟動保留。
    suppressClick = false;
    e.preventDefault(); e.stopImmediatePropagation();
  }, true);
  if (typeof window.addEventListener === 'function') window.addEventListener('blur', function () { endDrag(); });
}
function bindRelicUi() {
  bindRelicUpgradeBadge();
  if (_relicUiBound) return;
  var list = $id('relic-list'); if (!list) return;
  _relicUiBound = true;
  var batch = $id('relic-upgrade-all');
  if (batch) batch.addEventListener('click', relicUpgradeAllFromUi);
  bindRelicDragScroll(list);
  list.addEventListener('click', function (e) {
    var up = e.target.closest('[data-relic-up]');
    if (up) {
      var id = Number(up.getAttribute('data-relic-up')), relic = RELIC_BY_ID[id];
      if (!relic || up.disabled || relicUiPending(id)) return;
      var p = relicUiPlayer(), before = relicLevel(id, (p && p.relics) || {});
      var upgradeFeedback = makeUpgradeSuccessFeedback(up, 'relic.upgrade');
      _relicUiBusy[id] = true;
      var action = sendGemUiCommand('relic.upgrade', { relicId: id }, 'relic:' + id, ['header', 'inv', 'tower'], function (result) {
        upgradeFeedback(result);
        if (typeof UISound !== 'undefined') UISound.relicUpgraded();
        relicCelebrate(relic, before);
      });
      renderRelics(true);
      Promise.resolve(action).finally(function () { delete _relicUiBusy[id]; renderRelics(true); });
      return;
    }
    var select = e.target.closest('[data-relic-select]');
    if (select) { var selected = Number(select.getAttribute('data-relic-select')); _relicUiSelected = selected === _relicUiSelected ? 0 : selected; renderRelics(true); }
  });
  // 滑鼠沿用 ui.js 的 data-tt-* 委派；避免通用按鈕分支將自訂 pointerover 提示收起。
  list.addEventListener('focusin', function (e) { if (e.target.matches('[data-relic-select]')) relicShowTooltip(e.target); });
  list.addEventListener('focusout', function (e) { if (e.target.matches('[data-relic-select]')) hideTooltip(); });
}
if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bindRelicUi, { once: true });
  else bindRelicUi();
}
