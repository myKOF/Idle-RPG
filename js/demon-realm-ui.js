'use strict';
if (typeof STR !== 'function') { var STR = function (id) { return '[#' + id + ']'; }; } // STR 安全網：單檔載入時的備援，真正的實作在 js/strings.js

var DemonRealmUI = (function () {
    var currentPortal = null;
    var currentResult = null;
    var busy = false;
    var entryBlock = '';
    var entryError = '';
    var effectIcons = {
        field: 'mire', hazard: 'firepillar', enemy: 'bloodrage',
        stats: 'defense', player: 'bloodblade', special: 'other',
        earth: 'rockarmor', water: 'icearrow', fire: 'fireball', wind: 'gale', lightning: 'thunderstrike', poison: 'mire'
    };

    function el(id) { return document.getElementById(id); }

    function hideEffectTooltip(container) {
        if (UI.tooltipAnchor && container.contains(UI.tooltipAnchor)) hideTooltip();
    }

    function renderEffects(list, empty, ids) {
        var signature = ids.join('|');
        if (list.dataset.effects === signature) return;
        hideEffectTooltip(list);
        list.dataset.effects = signature;
        list.replaceChildren();
        ids.forEach(function (id) {
            var effect = DEMON_REALM_CONFIG.effects[id];
            if (!effect) return;
            var icon = document.createElement('button');
            icon.type = 'button';
            icon.className = 'demon-realm-effect';
            icon.dataset.demonEffect = id;
            icon.setAttribute('aria-label', effect.name);
            icon.setAttribute('aria-description', effect.description);
            icon.setAttribute('data-tt-title', esc(effect.name));
            icon.setAttribute('data-tt-desc', esc(effect.description));
            var art = document.createElement('img');
            var element = effect.params.element || effect.params.elements?.[0];
            var artwork = effectIcons[element] || effectIcons[id.split('-')[0]];
            art.src = 'images/skills/' + artwork + '.png';
            art.alt = '';
            icon.appendChild(art);
            function show() {
                showStatTooltip(icon.getAttribute('data-tt-title'), icon.getAttribute('data-tt-desc'), icon);
            }
            var pinned = false;
            icon.addEventListener('focus', show);
            icon.addEventListener('click', function () { pinned = true; show(); });
            // 觸控點按後會補一個 mouseout，保留已點開的提示直到焦點離開或點別處。
            icon.addEventListener('mouseout', function (event) {
                if (pinned && UI.tooltipAnchor === icon) event.stopPropagation();
            });
            icon.addEventListener('blur', function () { pinned = false; hideEffectTooltip(icon); });
            list.appendChild(icon);
        });
        list.hidden = !list.childElementCount;
        empty.hidden = !list.hidden;
    }

    function closePortalPreview(restoreFocus) {
        var preview = el('demon-realm-preview');
        if (preview.hidden) return false;
        hideEffectTooltip(preview);
        preview.hidden = true;
        var portal = el('demon-realm-portal');
        portal.setAttribute('aria-expanded', 'false');
        if (restoreFocus && !portal.hidden && !portal.disabled) portal.focus();
        return true;
    }

    function command(action, id) {
        return sendUiCommand(action, { id: id }, { panels: ['battle', 'header'], silentResultError: true }).then(function (response) {
            var error = uiCommandResultError(response, action);
            if (error) throw Error(error);
        });
    }

    function updatePortalEntry() {
        el('demon-realm-enter').disabled = busy || !!entryBlock;
        el('demon-realm-preview-cancel').disabled = busy;
        var status = el('demon-realm-portal-error');
        var message = busy ? STR(2106) : entryBlock || entryError;
        if (status.textContent !== message) status.textContent = message;
    }

    function initPortal(closeMap) {
        var preview = el('demon-realm-preview');
        var enter = el('demon-realm-enter');
        el('demon-realm-portal').addEventListener('click', function () {
            WorldMapUI.refresh();
            if (!currentPortal || busy) return;
            if (closePortalPreview(false)) return;
            var difficulty = DEMON_REALM_CONFIG.difficulties[currentPortal.difficulty];
            el('demon-realm-preview-title').textContent = difficulty.name;
            entryError = '';
            enter.textContent = STR(2673, difficulty.name);
            renderEffects(el('demon-realm-preview-effects'), el('demon-realm-preview-empty'), currentPortal.effects || []);
            updatePortalEntry();
            preview.hidden = false;
            this.setAttribute('aria-expanded', 'true');
        });
        el('demon-realm-preview-cancel').addEventListener('click', function () { closePortalPreview(true); });
        enter.addEventListener('click', function () {
            WorldMapUI.refresh();
            if (!currentPortal || busy || entryBlock || preview.hidden) return;
            busy = true;
            entryError = '';
            updatePortalEntry();
            command('invasion.start', currentPortal.id).then(closeMap).catch(function () {
                entryError = STR(2680);
            }).finally(function () {
                busy = false;
                updatePortalEntry();
            });
        });
        document.addEventListener('pointerdown', function (event) {
            var anchor = UI.tooltipAnchor;
            if (anchor && anchor.hasAttribute('data-demon-effect') && !anchor.contains(event.target)) hideTooltip();
        });
        var result = el('demon-realm-result');
        result.addEventListener('cancel', function (event) { event.preventDefault(); });
        el('demon-realm-confirm').addEventListener('click', function () {
            if (!currentResult || this.disabled) return;
            var button = this;
            button.disabled = true;
            command('invasion.confirm', currentResult.id).catch(function () {
                el('demon-realm-result-error').textContent = STR(2680);
            }).finally(function () { button.disabled = false; });
        });
    }

    function renderPortal(realm, blocked) {
        var data = (peekUiPanelData('battle') || {}).demonRealm;
        var button = el('demon-realm-portal');
        if (!button) return;
        var portal = data && data.portal && data.portal.realm === realm ? data.portal : null;
        var changed = JSON.stringify(portal) !== JSON.stringify(currentPortal);
        var nextBlock = portal && data.entryBlock || '';
        if (changed || entryBlock !== nextBlock) entryError = '';
        entryBlock = nextBlock;
        currentPortal = portal;
        var difficulty = currentPortal && DEMON_REALM_CONFIG.difficulties[currentPortal.difficulty];
        button.hidden = !difficulty;
        if (changed || blocked || !difficulty) closePortalPreview(false);
        if (!difficulty) return;
        updatePortalEntry();
        button.disabled = blocked;
        button.style.left = currentPortal.x + '%';
        button.style.top = currentPortal.y + '%';
        button.style.setProperty('--demon-portal-color', difficulty.color);
        button.lastElementChild.textContent = difficulty.name;
    }

    function render(data) {
        var hud = el('demon-realm-hud');
        if (!hud) return;
        var active = data && data.active;
        var result = data && data.result;
        var hidden = !active || !!result;
        if (hidden && !hud.hidden) hideEffectTooltip(hud);
        hud.hidden = hidden;
        if (!hidden) {
            var seconds = Math.ceil(active.timeLeft);
            var time = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
            el('demon-realm-progress').textContent = STR(2674, active.wave, active.waveCount, time);
            renderEffects(el('demon-realm-effects'), el('demon-realm-no-effects'), active.effects);
        }
        var dialog = el('demon-realm-result');
        if (!result) {
            currentResult = null;
            if (dialog.open) dialog.close();
            return;
        }
        if (currentResult && currentResult.id === result.id && dialog.open) return;
        currentResult = result;
        el('demon-realm-outcome').textContent = STR(result.reason === 'win' ? 2677 : result.reason === 'timeout' ? 2679 : 2678);
        el('demon-realm-waves').textContent = STR(2676, result.waves, result.waveCount);
        el('demon-realm-gold').textContent = STR(2683, fmt(result.gold));
        el('demon-realm-xp').textContent = STR(2682, fmt(result.xp));
        el('demon-realm-result-error').textContent = '';
        if (!dialog.open) dialog.showModal();
    }

    return { initPortal: initPortal, renderPortal: renderPortal, closePortalPreview: closePortalPreview, render: render };
})();
