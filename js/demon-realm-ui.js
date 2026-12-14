'use strict';
if (typeof STR !== 'function') { var STR = function (id) { return '[#' + id + ']'; }; } // STR 安全網：單檔載入時的備援，真正的實作在 js/strings.js

var DemonRealmUI = (function () {
    var currentPortal = null;
    var portalButtons = new Map();
    var currentResult = null;
    var busy = false;
    var entryBlock = '';
    var entryError = '';
    var firstHintRequest = null;
    var effectDockAnchors = [];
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
        var portal = portalButtons.get(currentPortal.id);
        currentPortal = null;
        if (portal) {
            portal.setAttribute('aria-expanded', 'false');
            if (restoreFocus && !portal.disabled) portal.focus();
        }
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
        if (currentPortal) {
            setTextIfChanged(el('demon-realm-preview-stage'), STR(2687, fmtFull(currentPortal.stage)));
        }
        var status = el('demon-realm-portal-error');
        var message = busy ? STR(2106) : entryBlock || entryError;
        if (status.textContent !== message) status.textContent = message;
    }

    function placePortalPreview() {
        var preview = el('demon-realm-preview');
        if (preview.hidden) return;
        var canvas = el('world-map-canvas');
        var bounds = canvas.getBoundingClientRect();
        if (!bounds.width || !bounds.height) return;
        var anchor = portalButtons.get(currentPortal.id).querySelector('i').getBoundingClientRect();
        var scaleX = canvas.clientWidth / bounds.width;
        var scaleY = canvas.clientHeight / bounds.height;
        var gap = 10;
        var left = ((anchor.left + anchor.right) / 2 - bounds.left) * scaleX - preview.offsetWidth / 2;
        var top = (anchor.bottom - bounds.top) * scaleY + gap;
        var room = (el('world-map-modal').getBoundingClientRect().bottom - bounds.top) * scaleY - top - gap;
        preview.style.left = Math.max(gap, Math.min(left, canvas.clientWidth - preview.offsetWidth - gap)) + 'px';
        preview.style.top = top + 'px';
        preview.style.maxHeight = Math.max(0, room) + 'px';
    }

    function placeBattleEffects() {
        var dock = el('demon-realm-effect-hud');
        if (dock.hidden || !document.body.classList.contains('battle-canvas-mode')) return;
        var scene = dock.parentElement;
        var area = scene.getBoundingClientRect();
        if (!area.height) return;
        var hudTop = area.bottom;
        effectDockAnchors.forEach(function (node) {
            var bounds = node.getBoundingClientRect();
            if (bounds.height) hudTop = Math.min(hudTop, bounds.top);
        });
        var bottom = (area.bottom - hudTop) * scene.clientHeight / area.height + 12;
        dock.style.setProperty('--demon-realm-dock-bottom', bottom + 'px');
        dock.style.setProperty('--demon-realm-dock-height', Math.max(0, scene.clientHeight - bottom - 32) + 'px');
    }

    function selectPortal(event) {
        WorldMapUI.refresh();
        var button = event.currentTarget;
        if (busy || button.disabled || !button.isConnected) return;
        var id = button.dataset.demonPortal;
        var toggleOff = currentPortal && currentPortal.id === id;
        closePortalPreview(false);
        if (toggleOff) return;
        var data = (peekUiPanelData('battle') || {}).demonRealm;
        var portal = data && data.portals.find(function (item) { return item.id === id; });
        if (!portal) return;
        currentPortal = portal;
        entryError = '';
        el('demon-realm-enter').textContent = STR(2673, DEMON_REALM_CONFIG.difficulties[portal.difficulty].name);
        renderEffects(el('demon-realm-preview-effects'), el('demon-realm-preview-empty'), portal.effects || []);
        updatePortalEntry();
        var preview = el('demon-realm-preview');
        preview.setAttribute('aria-labelledby', button.lastElementChild.id);
        preview.hidden = false;
        button.setAttribute('aria-expanded', 'true');
        placePortalPreview();
    }

    function initPortal(closeMap) {
        var preview = el('demon-realm-preview');
        var enter = el('demon-realm-enter');
        function hideFirstPortalHint() {
            el('demon-realm-first-portal-hint').hidden = true;
        }
        el('btn-world-map').addEventListener('click', hideFirstPortalHint);
        WorkerBridge.on(MSG_OUT.FULL, hideFirstPortalHint);
        window.addEventListener('resize', placePortalPreview);
        window.addEventListener('resize', placeBattleEffects);
        effectDockAnchors = ['battle-buff-bar', 'battle-action-dock', 'battle-health-orb', 'battle-mana-orb'].map(el);
        if (typeof ResizeObserver === 'function') {
            var observer = new ResizeObserver(placeBattleEffects);
            observer.observe(el('demon-realm-effect-hud').parentElement);
            effectDockAnchors.forEach(function (node) { observer.observe(node); });
        }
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
        var portals = (data && data.portals || []).filter(function (portal) { return portal.realm === realm; });
        var ids = new Set(portals.map(function (portal) { return portal.id; }));
        var nextBlock = data && data.entryBlock || '';
        if (entryBlock !== nextBlock) entryError = '';
        entryBlock = nextBlock;
        if (currentPortal) {
            var updated = portals.find(function (portal) { return portal.id === currentPortal.id; });
            if (blocked || !updated) closePortalPreview(false);
            else currentPortal = updated;
        }
        portalButtons.forEach(function (button, id) {
            if (ids.has(id)) return;
            button.remove();
            portalButtons.delete(id);
        });
        var preview = el('demon-realm-preview');
        portals.forEach(function (portal) {
            var button = portalButtons.get(portal.id);
            if (!button) {
                var difficulty = DEMON_REALM_CONFIG.difficulties[portal.difficulty];
                button = el('demon-realm-portal-template').content.firstElementChild.cloneNode(true);
                button.dataset.demonPortal = portal.id;
                button.lastElementChild.id = 'demon-realm-portal-name-' + portal.id;
                button.lastElementChild.textContent = difficulty.name;
                button.style.left = portal.x + '%';
                button.style.top = portal.y + '%';
                button.style.setProperty('--demon-portal-color', difficulty.color);
                button.addEventListener('click', selectPortal);
                preview.before(button);
                portalButtons.set(portal.id, button);
            }
            button.disabled = blocked;
        });
        updatePortalEntry();
    }

    function renderFirstPortalHint(mapButton, hasPortal) {
        var hint = el('demon-realm-first-portal-hint');
        if (!hasPortal || document.body.classList.contains('world-map-open')) {
            hint.hidden = true;
            return;
        }
        if (firstHintRequest || document.hidden || document.body.classList.contains('boot-loading')) return;
        var header = uiHeaderPanelSnapshot();
        var unlocks = header && header.systemUnlocks;
        var id = 'demonRealm.firstPortal';
        if (!unlocks || !unlocks.available.includes(id) || unlocks.seen.includes(id) || !mapButton.getClientRects().length) return;
        hint.hidden = false;
        firstHintRequest = sendUiCommand('ui.markUnlockSeen', { id: id }, {
            panels: ['header'], silentResultError: true
        }).catch(function () {}).finally(function () { firstHintRequest = null; });
    }

    function renderLoot(loot) {
        var list = el('demon-realm-loot-items');
        list.replaceChildren();
        (loot || []).forEach(function (drop) {
            var name, iconPath, color;
            switch (drop.kind) {
                case 'equip':
                    if (!RARITIES[drop.rarity]) return;
                    name = STR(523, rarityTag(drop), drop.level);
                    iconPath = equipIconFile(drop);
                    color = RARITIES[drop.rarity].color;
                    break;
                case 'gem':
                    if (!GEM_TYPES[drop.type]) return;
                    name = gemLabel(drop.type, drop.level);
                    break;
                case 'rune': name = runeLabel(drop.id); break;
                case 'ancientEssence': name = STR(13); iconPath = 'icon_ancient_essence.png'; break;
                case 'dust': name = STR(521); break;
                default: return;
            }
            var row = document.createElement('li');
            if (iconPath) {
                var icon = document.createElement('img');
                icon.alt = '';
                icon.src = 'images/' + iconPath;
                row.appendChild(icon);
            }
            var label = document.createElement('span');
            label.textContent = STR(2495, name, fmtFull(drop.count));
            if (color) label.style.color = color;
            row.appendChild(label);
            list.appendChild(row);
        });
        list.scrollTop = 0;
        el('demon-realm-loot').hidden = !list.childElementCount;
    }

    function render(data) {
        var hud = el('demon-realm-hud');
        if (!hud) return;
        var mapButton = el('btn-world-map');
        var hasPortal = !!(data && data.portals && data.portals.length);
        if (mapButton.classList.contains('has-invasion-portal') !== hasPortal) {
            mapButton.classList.toggle('has-invasion-portal', hasPortal);
            if (hasPortal) mapButton.setAttribute('aria-description', STR(2672));
            else mapButton.removeAttribute('aria-description');
        }
        renderFirstPortalHint(mapButton, hasPortal);
        var active = data && data.active;
        var result = data && data.result;
        document.body.classList.toggle('demon-realm-active', !!(active || result || data && data.exiting));
        var zoneName = el('demon-realm-zone-name');
        var stageLabel = el('demon-realm-stage');
        zoneName.hidden = !active;
        stageLabel.hidden = !active;
        if (active) {
            setTextIfChanged(zoneName, DEMON_REALM_CONFIG.difficulties[active.difficulty].name);
            setTextIfChanged(stageLabel, STR(2687, fmtFull(active.stage)));
        }
        var hidden = !active || active.entering || !!result;
        var effectsHud = el('demon-realm-effect-hud');
        var opening = !hidden && effectsHud.hidden;
        if (hidden && !effectsHud.hidden) hideEffectTooltip(effectsHud);
        hud.hidden = effectsHud.hidden = hidden;
        if (!hidden) {
            if (opening) placeBattleEffects();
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
        dialog.dataset.outcome = result.reason;
        el('demon-realm-outcome').textContent = STR(result.reason === 'win' ? 2677 : result.reason === 'timeout' ? 2679 : 2678);
        el('demon-realm-waves').textContent = STR(2676, result.waves, result.waveCount);
        var completion = el('demon-realm-completion');
        completion.max = result.waveCount;
        completion.value = result.waves;
        el('demon-realm-gold').textContent = STR(2683, fmtFull(result.gold));
        el('demon-realm-xp').textContent = STR(2682, fmtFull(result.xp));
        el('demon-realm-mastery-row').hidden = !(result.masteryXp > 0);
        if (result.masteryXp > 0) el('demon-realm-mastery').textContent = STR(2688, fmtFull(result.masteryXp));
        renderLoot(result.loot);
        el('demon-realm-result-error').textContent = '';
        if (!dialog.open) dialog.showModal();
    }

    return { initPortal: initPortal, renderPortal: renderPortal, closePortalPreview: closePortalPreview, render: render };
})();
