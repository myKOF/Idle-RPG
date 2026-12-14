'use strict';
if (typeof STR !== 'function') { var STR = function (id) { return '[#' + id + ']'; }; } // STR 安全網

var QuestGuide = (function () {
  var introStorageKey = null, introObserver = null;
  var highlightObserver = null, highlighted = null;
  var trackedTask = null, refreshHighlight = null, clearNote = null;
  var destinations = {
    attributePoints: { tab: 'char', target: '#attribute-points' },
    equipSlots: { tab: 'equip' },
    upgradeCount: { tab: 'equip', target: '[data-act="upgrade"]' },
    rerollCount: { tab: 'equip', target: '[data-act="toggle-reroll"], [data-act="reroll-affix"]' },
    socketCount: { tab: 'equip', target: '[data-act="toggle-socket"]' },
    runeSocketCount: { tab: 'equip', target: '[data-act="toggle-rune"]' },
    skillEquipCount: { tab: 'skills' },
    skillUpgradeCount: { tab: 'skills', target: '[data-skill2-learn]' },
    skillTier: { tab: 'skills', target: '[data-skill2-learn]' },
    skillUlt: { tab: 'skills', target: '[data-skill2-ultpick], [data-skill2-ultswitch]' },
    forgeParts: { tab: 'newforge', target: '[data-nf-partsopen]' },
    forgeFineAuto: { tab: 'newforge', target: 'label:has([data-nf-qual="1"]:enabled)' },
    chestOpenCount: { tab: 'newforge', target: '[data-chest-open][data-chest-count="1"]' },
    chestLevel: { tab: 'newforge', target: '[data-chest-upgrade]' },
    towerFloor: { tab: 'tower', target: '[data-tower-floor]' },
    composeCount: { tab: 'gems', target: '#fuse-btn' },
    relicCount: { tab: 'relics' },
    maxHp: { tab: 'char' },
    defenseBoth: { tab: 'char' }
  };

  function start(save, runId) {
    clearHighlight();
    var key = 'ir_quest_guide_pending_run:' + ((save ? save.runId : runId) || 1);
    var show = !save;
    try {
      if (show) localStorage.setItem(key, '1');
      else show = localStorage.getItem(key) === '1';
    } catch (error) { /* 儲存空間停用時，仍顯示本次新局的導引。 */ }
    if (!show) return;

    introStorageKey = key;
    var bar = $id('quest-bar'), guide = $id('quest-guide');
    function placeIntro() {
      var rect = window.UiCanvas.rect(bar);
      guide.hidden = !rect.width || !rect.height;
      if (guide.hidden) return;
      var below = rect.left < 360;
      guide.classList.toggle('quest-guide-below', below);
      guide.style.left = (below ? rect.left + rect.width / 2 : rect.left) + 'px';
      guide.style.top = (below ? rect.bottom : rect.top + rect.height / 2) + 'px';
    }

    introObserver = new ResizeObserver(placeIntro);
    introObserver.observe(bar);
    introObserver.observe(bar.parentElement);
    bar.classList.add('quest-guide-intro-target');
    bar.setAttribute('aria-describedby', 'quest-guide-message');
    placeIntro();
  }

  function dismissIntro() {
    if (!introObserver) return;
    introObserver.disconnect();
    introObserver = null;
    $id('quest-guide').hidden = true;
    var bar = $id('quest-bar');
    bar.classList.remove('quest-guide-intro-target');
    bar.removeAttribute('aria-describedby');
    try { localStorage.removeItem(introStorageKey); } catch (error) { /* 本頁的導引已結束。 */ }
    introStorageKey = null;
  }

  function isOperable(node) {
    return node && node.getClientRects().length && getComputedStyle(node).visibility === 'visible' &&
      !node.matches(':disabled') && !node.closest('[inert], [aria-disabled="true"], .is-locked');
  }

  function clearHighlight() {
    if (!highlightObserver) return;
    highlightObserver.disconnect();
    if (clearNote) clearNote();
    clearNote = null;
    if (highlighted) highlighted.classList.remove('quest-guide-highlight');
    window.removeEventListener('click', dismissOnTargetClick, true);
    highlightObserver = highlighted = trackedTask = refreshHighlight = null;
  }

  function dismissOnTargetClick(event) {
    if (event.isTrusted && highlighted && event.composedPath().includes(highlighted)) clearHighlight();
  }

  function refresh() {
    if (refreshHighlight) refreshHighlight();
  }

  function updateProgress(view) {
    if (!trackedTask || !view || typeof view.taskIdx !== 'number') return;
    var complete = view.taskIdx === -1 || view.taskIdx > trackedTask.index ||
      (view.taskIdx === trackedTask.index && view.taskProg >= trackedTask.count);
    // 手動重開已完成的任務時，首次進度只記錄開啟當下的狀態。
    if (complete && trackedTask.complete === false) clearHighlight();
    else trackedTask.complete = complete;
  }

  function placeNote(tip, target) {
    var canvas = window.UiCanvas;
    var rect = target && canvas.rect(target);
    tip.hidden = !rect || !rect.width || !rect.height || rect.right <= 0 || rect.bottom <= 0 ||
      rect.left >= canvas.width || rect.top >= canvas.height;
    if (tip.hidden) return;

    var margin = 16, gap = 24;
    var width = tip.offsetWidth, height = tip.offsetHeight;
    var centerX = rect.left + rect.width / 2, centerY = rect.top + rect.height / 2;
    var sideSpace = { right: canvas.width - rect.right, left: rect.left };
    var sides = sideSpace.right >= sideSpace.left ? ['right', 'left'] : ['left', 'right'];
    var placements = {
      above:  { x: centerX - width / 2, y: rect.top - gap - height, room: rect.top - height },
      below:  { x: centerX - width / 2, y: rect.bottom + gap, room: canvas.height - rect.bottom - height },
      right:  { x: rect.right + gap, y: centerY - height / 2, room: sideSpace.right - width },
      left:   { x: rect.left - gap - width, y: centerY - height / 2, room: sideSpace.left - width }
    };
    var order = ['above', 'below'].concat(sides);
    var side = order.find(function (key) { return placements[key].room >= gap + margin; });
    if (!side) side = order.reduce(function (best, key) {
      return placements[key].room > placements[best].room ? key : best;
    });
    var place = placements[side];
    var x = clamp(place.x, margin, Math.max(margin, canvas.width - width - margin));
    var y = clamp(place.y, margin, Math.max(margin, canvas.height - height - margin));
    var vertical = side === 'above' || side === 'below';
    var edge = vertical ? width : height;
    var arrow = clamp(vertical ? centerX - x : centerY - y, 14, Math.max(14, edge - 14));
    tip.dataset.side = side;
    tip.style.left = x + 'px';
    tip.style.top = y + 'px';
    tip.style.setProperty('--quest-arrow-offset', arrow + 'px');
  }

  function skillEquipTarget(scope) {
    var selector;
    return function () {
      if (selector !== undefined) return selector;
      var snapshot = uiSkillsPanelSnapshot();
      if (!snapshot) return null;
      var loadout = skillViewLoadout(snapshot);
      function canEquip(gid) {
        var levels = sgUiLevels(snapshot, gid);
        return levels && levels[0] > 0 && loadout.indexOf('sg:' + gid) < 0;
      }
      var gid = canEquip('firehunt') ? 'firehunt' : Object.keys(SKILLS2).find(canEquip);
      selector = gid ? '[data-skill-equip="sg:' + gid + '"]' : null;
      if (gid) {
        UI.sgBrowse.filter = 'all';
        sgbSelectGroup(gid, snapshot);
        renderSkills();
        var card = scope.querySelector('[data-sgb-group="' + gid + '"]');
        if (card) card.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
      return selector;
    };
  }

  function highlight(scope, selector, def, taskIndex) {
    if (!scope || !selector) return;
    clearHighlight();
    trackedTask = { index: taskIndex, count: def.count, complete: null };
    var scrolled = false;
    var targetInView = true;
    var tip = def.guideNote && $id('quest-action-guide');
    if (tip && !tip.firstElementChild) tip = null;
    var visibilityObserver = tip && new IntersectionObserver(function (entries) {
      var entry = entries[entries.length - 1];
      if (refreshHighlight !== update || entry.target !== highlighted) return;
      targetInView = entry.isIntersecting;
      reposition();
    });
    function reposition() { if (tip) placeNote(tip, targetInView ? highlighted : null); }
    if (tip) {
      // Task 表的換行與文字原樣呈現。
      tip.firstElementChild.textContent = def.guideNote;
      window.addEventListener('resize', reposition, { capture: true, passive: true });
      window.addEventListener('scroll', reposition, { capture: true, passive: true });
      clearNote = function () {
        visibilityObserver.disconnect();
        window.removeEventListener('resize', reposition, true);
        window.removeEventListener('scroll', reposition, true);
        tip.hidden = true;
        tip.firstElementChild.textContent = '';
      };
    }
    function update() {
      var covered = scope.hidden || (typeof UI !== 'undefined' && UI.questPanelOpen);
      var query = !covered && (typeof selector === 'function' ? selector() : selector);
      var target = query ? Array.from(scope.querySelectorAll(query)).find(isOperable) : null;
      if (target === highlighted) { reposition(); return; }
      if (highlighted) highlighted.classList.remove('quest-guide-highlight');
      if (visibilityObserver) visibilityObserver.disconnect();
      highlighted = target;
      targetInView = true;
      if (target) {
        target.classList.add('quest-guide-highlight');
        if (!scrolled) {
          scrolled = true;
          target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        }
        if (visibilityObserver) visibilityObserver.observe(target);
      }
      reposition();
    }
    refreshHighlight = update;
    highlightObserver = new MutationObserver(update);
    highlightObserver.observe(scope, {
      subtree: true, childList: true, attributes: true,
      attributeFilter: ['disabled', 'aria-disabled', 'hidden', 'aria-pressed']
    });
    // 任務列的 click 已通過捕獲階段，接下來才開始接收玩家輸入。
    window.addEventListener('click', dismissOnTargetClick, { capture: true, passive: true });
    update();
  }

  function showLocked(trigger, event) {
    var point = event.detail ? window.UiCanvas.point(event.clientX, event.clientY) : null;
    showFloatingText(trigger, STR(2566), '#ffcc68', point);
  }

  function follow(def, trigger, event, taskIndex) {
    if (def.type === 'stageClear') {
      if (!isOperable($id('btn-world-map'))) { showLocked(trigger, event); return; }
      closeQuestModal();
      if (WorldMapUI.openForQuest(def.param)) {
        var map = $id('world-map-modal');
        highlight(map, function () {
          var selected = map.querySelector('[data-world-zone][aria-pressed="true"]');
          return selected && selected.getAttribute('data-world-zone') === def.param ? '#world-map-go' : null;
        }, def, taskIndex);
      }
      return;
    }
    var destination = destinations[def.type];
    if (!destination) return;
    if ($id('ui-shell').classList.contains('battle-fullscreen')) setBattleFullscreen(false);
    var tabButton = document.querySelector('.tab-btn[data-tab="' + destination.tab + '"]');
    if (!isOperable(tabButton)) { showLocked(trigger, event); return; }
    closeQuestModal();
    if (def.type === 'skillTier' || def.type === 'skillUlt') {
      var skillRef = String(def.param || '').split(':');
      if (SKILLS2[skillRef[0]]) {
        UI.sgBrowse.filter = 'all';
        UI.sgBrowse.gid = skillRef[0];
        UI.sgBrowse.focus = def.type === 'skillUlt' ? 'ult' : 'tier';
        if (def.type === 'skillTier') UI.sgBrowse.tier = def.count - 1;
        else UI.sgBrowse.ultFocus = sgUltIndexOfId(skillRef[0], skillRef[1]);
      }
    }
    switchTab(destination.tab);
    if (def.type === 'towerFloor' && typeof towerSelectFloor === 'function') towerSelectFloor(def.count);
    if (def.type === 'composeCount') setGemTool('compose');
    tabButton.focus({ preventScroll: true });
    var scope = $id('tab-' + destination.tab);
    highlight(scope, def.type === 'skillEquipCount' && scope ? skillEquipTarget(scope) : destination.target, def, taskIndex);
  }

  return { start: start, dismissIntro: dismissIntro, follow: follow, refresh: refresh, updateProgress: updateProgress };
})();
