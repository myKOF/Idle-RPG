'use strict';
if (typeof STR !== 'function') { var STR = function (id) { return '[#' + id + ']'; }; } // STR 安全網：單檔載入時的備援，真正的實作在 js/strings.js

var DisplaySettingsUI = (function () {
  var host, state, busy = false, failed = false;
  var pending = Promise.resolve();
  function el(id) { return document.getElementById(id); }
  function currentMode() { return state ? state.mode : (document.fullscreenElement ? 'fullscreen' : 'windowed'); }

  function paint() {
    var pane = el('settings-pane-display');
    if (!pane) return;
    var mode = currentMode();
    pane.querySelectorAll('[name="display-mode"]').forEach(function (radio) {
      radio.checked = radio.value === mode;
      radio.disabled = busy || (host ? !state : radio.value === 'borderless' ||
        (radio.value === 'fullscreen' && !document.fullscreenEnabled));
    });
    paintRendering();
    el('set-display-resolution').disabled = busy;
    var vsync = el('set-vsync');
    vsync.checked = !state || state.vsync;
    vsync.disabled = busy || !host || !state;
    el('reset-display-settings').disabled = busy;
    var status = el('display-settings-status');
    var message = failed ? 2560 : (!host ? 2558 : (state && state.vsync !== state.activeVsync ? 2559 : 0));
    status.hidden = !message;
    status.textContent = message ? STR(message) : '';
  }

  function paintRendering() {
    el('set-display-resolution').value = GameSettings.get('displayResolution');
    el('set-render-scale').value = GameSettings.get('renderScale');
    el('set-render-scale-value').textContent = GameSettings.get('renderScale') + '%';
    el('settings-pane-display').querySelectorAll('[name="display-fps"]').forEach(function (radio) {
      radio.checked = Number(radio.value) === GameSettings.get('fpsLimit');
    });
  }

  function readNativeState(next) { state = next; paint(); }

  function run(action) {
    if (busy) return pending;
    busy = true;
    failed = false;
    paint();
    pending = (async function () {
      try { await action(); }
      catch (err) { failed = true; console.warn('[display-settings]', err); }
      finally { busy = false; paint(); }
    })();
    return pending;
  }

  function applyResolution() {
    if (!host) return Promise.resolve();
    var size = GameSettings.get('displayResolution').split('x');
    return host.setResolution(Number(size[0]), Number(size[1]));
  }

  async function setMode(mode) {
    if (host) readNativeState(await host.setMode(mode));
    else if (mode === 'fullscreen' && !document.fullscreenElement) await document.documentElement.requestFullscreen();
    else if (mode === 'windowed' && document.fullscreenElement) await document.exitFullscreen();
  }

  async function resetNativeDisplay() {
    await applyResolution();
    if (host) readNativeState(await host.setVsync(true));
    await setMode(host ? 'borderless' : 'windowed');
  }

  function resetForNewGame() {
    // 等待啟動時讀取桌面設定／既有變更，避免晚回覆的舊狀態蓋過新遊戲預設。
    return pending.then(function () { return run(resetNativeDisplay); });
  }

  function init() {
    var pane = el('settings-pane-display');
    if (!pane) return;
    host = window.ApexHost && window.ApexHost.display;
    if (host) {
      host.onChange(readNativeState);
      run(async function () {
        readNativeState(await host.get());
        if (!state.hasWindowBounds) await applyResolution();
      });
    } else {
      document.addEventListener('fullscreenchange', paint);
      paint();
    }
    var topbar = el('topbar'), resources = el('res-bar');
    var brand = topbar && topbar.querySelector('.brand');
    var stats = topbar && topbar.querySelector('.topbar-combat-stats');
    if (topbar) {
      topbar.addEventListener('dblclick', function (event) {
        var target = event.target;
        // 容器裡的空白也可操作；可見內容由瀏覽器命中子節點，隱藏項目不佔用點擊區。
        if (event.button !== 0 || (target !== topbar && target !== brand && target !== stats && target !== resources)) return;
        run(async function () {
          if (host) readNativeState(await host.toggle());
          else await setMode(currentMode() === 'windowed' ? 'fullscreen' : 'windowed');
        });
      });
    }
    pane.addEventListener('change', function (event) {
      var input = event.target;
      if (input.name === 'display-mode') run(function () { return setMode(input.value); });
      if (input.name === 'display-fps') GameSettings.set('fpsLimit', input.value);
      if (input.id === 'set-display-resolution') {
        GameSettings.set('displayResolution', input.value);
        run(applyResolution);
      }
      if (host && input.id === 'set-vsync') {
        var value = input.checked;
        run(async function () { readNativeState(await host.setVsync(value)); });
      }
    });
    el('set-render-scale').addEventListener('input', function (event) {
      GameSettings.set('renderScale', event.target.value);
      paintRendering();
    });
    el('reset-display-settings').addEventListener('click', function () {
      run(async function () {
        var defaults = GameSettings.defaults();
        ['displayResolution', 'renderScale', 'fpsLimit'].forEach(function (name) { GameSettings.set(name, defaults[name]); });
        if (typeof setPerfModeEnabled === 'function') setPerfModeEnabled(false, true);
        el('set-reduce-fx').checked = false;
        await resetNativeDisplay();
      });
    });
  }

  return { init: init, refresh: paint, resetForNewGame: resetForNewGame };
})();
