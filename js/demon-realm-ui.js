'use strict';
if (typeof STR !== 'function') { var STR = function (id) { return '[#' + id + ']'; }; } // STR 安全網：單檔載入時的備援，真正的實作在 js/strings.js

var DemonRealmUI = (function () {
    var currentPortal = null;
    var currentResult = null;
    var signature = '';
    var busy = false;

    function el(id) { return document.getElementById(id); }

    function command(action, id) {
        return sendUiCommand(action, { id: id }, { panels: ['battle', 'header'] }).then(function (response) {
            var error = uiCommandResultError(response, action);
            if (error) throw Error(error);
        });
    }

    function initPortal(closeMap) {
        el('demon-realm-portal').addEventListener('click', function () {
            if (!currentPortal || busy) return;
            var button = this;
            busy = button.disabled = true;
            button.removeAttribute('aria-invalid');
            command('invasion.start', currentPortal.id).then(closeMap).catch(function () {
                button.setAttribute('aria-invalid', 'true');
                el('demon-realm-portal-error').textContent = STR(2680);
            }).finally(function () { busy = button.disabled = false; });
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
        currentPortal = data && data.portal && data.portal.realm === realm ? data.portal : null;
        var button = el('demon-realm-portal');
        if (!button) return;
        var difficulty = currentPortal && DEMON_REALM_CONFIG.difficulties[currentPortal.difficulty];
        button.hidden = !difficulty;
        if (!difficulty) return;
        button.disabled = blocked || busy;
        button.style.left = currentPortal.x + '%';
        button.style.top = currentPortal.y + '%';
        button.style.setProperty('--demon-portal-color', difficulty.color);
        button.setAttribute('aria-label', STR(2673, difficulty.name));
        button.title = STR(2673, difficulty.name);
        button.lastElementChild.textContent = difficulty.name;
    }

    function render(data) {
        var hud = el('demon-realm-hud');
        if (!hud) return;
        var active = data && data.active;
        var result = data && data.result;
        hud.hidden = !active || !!result;
        if (active && !result) {
            var seconds = Math.ceil(active.timeLeft);
            var time = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
            el('demon-realm-progress').textContent = STR(2674, active.wave, active.waveCount, time);
            var ids = active.effects.join('|');
            if (ids !== signature) {
                signature = ids;
                var list = el('demon-realm-effects');
                list.replaceChildren();
                active.effects.forEach(function (id) {
                    var effect = DEMON_REALM_CONFIG.effects[id];
                    if (!effect) return;
                    var row = document.createElement('li');
                    var name = document.createElement('strong');
                    name.textContent = effect.name;
                    row.append(name, '　' + effect.description);
                    list.appendChild(row);
                });
                el('demon-realm-no-effects').hidden = !!active.effects.length;
            }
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

    return { initPortal: initPortal, renderPortal: renderPortal, render: render };
})();
