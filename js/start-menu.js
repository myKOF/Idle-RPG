'use strict';
if (typeof STR !== 'function') { var STR = function (id) { return '[#' + id + ']'; }; } // STR 安全網

/* 載入開始選單時只讀存檔。玩家選好本局後，才交給 Worker 遷移、結算與寫入。 */
var StartMenu = (function () {
  // Decorative decoding must not hold usable saves behind Loading indefinitely.
  var BACKGROUND_WAIT_MS = 1000;
  var active = true, ready = false, busy = false, modes = false;
  var startGame, bootSave = null, bootInfo = {}, folderAuto = null;
  var returnFocus = null, folderCheck = 0, backdrop = null;

  function el(id) { return document.getElementById(id); }
  function button(name) { return el('start-menu-' + name); }
  function showMenu(value) {
    el('start-menu').style.display = value ? 'flex' : 'none';
    el('start-menu').setAttribute('aria-hidden', value ? 'false' : 'true');
    if (typeof UISound !== 'undefined') UISound.setStartMenuVisible(value);
  }
  function setStatus(id) {
    var node = el('start-menu-status');
    node.hidden = !id;
    node.textContent = id ? STR(id) : '';
  }
  function setBusy(value) {
    busy = value;
    el('start-menu').inert = value;
    el('settings-modal').inert = value;
  }
  function showModes(value) {
    modes = value;
    el('start-menu-actions').hidden = value;
    el('start-menu-modes').hidden = !value;
    button('mode').setAttribute('aria-expanded', String(value));
    (value ? button('hard') : button('mode')).focus();
  }
  function trustedSave() {
    return bootInfo.source === 'legacy' || bootInfo.source === 'foreign' ? bootInfo.fallback : bootSave;
  }
  function autoRecord() {
    if (folderAuto) return folderAuto;
    var save = trustedSave();
    if (!save) return null;
    return {
      id: 'auto_current', kind: 'auto', runId: save.runId || 1,
      fname: AUTO_FOLDER_FILE_V2, savedAt: save.savedAt || 0,
      level: save.player && save.player.level || 1,
      stage: save.stage && save.stage.current || 1,
      zone: save.stage && save.stage.zone || 'desert'
    };
  }
  function updateFolderAvailability() {
    var check = ++folderCheck;
    Promise.resolve(bootInfo.manualScan).then(listSaveFolderFilesV2).then(function (files) {
      if (!active || check !== folderCheck) return;
      var names = new Set(files.map(function (file) { return file.name; }));
      folderAuto = bootInfo.folderAuto && names.has(bootInfo.folderAuto.fname) ? bootInfo.folderAuto : null;
      button('load').disabled = !folderAuto && !saveIndexV2().some(function (rec) {
        return rec.folderOnly && names.has(rec.fname);
      });
    }).catch(function () {
      if (!active || check !== folderCheck) return;
      folderAuto = null;
      button('load').disabled = true;
    });
  }
  function show() {
    if (!active || !ready || busy) return;
    button('continue').hidden = !bootSave;
    showMenu(true);
    updateFolderAvailability();
    var focus = returnFocus;
    returnFocus = null;
    if (!focus || focus.disabled || focus.hidden) focus = button(bootSave ? 'continue' : 'new');
    focus.focus();
  }
  function begin(save, maxRunId) {
    if (!startGame(save, maxRunId)) {
      setBusy(false);
      setStatus(2430);
      return false;
    }
    active = false;
    setBusy(false);
    showMenu(false);
    if (typeof UISound !== 'undefined') UISound.setStartScreenActive(false);
    if (backdrop) {
      backdrop.destroy();
      backdrop = null;
    }
    var settings = el('settings-modal');
    settings.style.display = 'none';
    settings.setAttribute('aria-hidden', 'true');
    el('btn-save').disabled = false;
    el('btn-export-save').disabled = false;
    bootSave = null;
    bootInfo = {};
    folderAuto = null;
    return true;
  }
  function continueGame() {
    if (busy || !bootSave) return;
    setBusy(true);
    SaveStorage.readBootSave(function (save, info) {
      bootSave = save;
      bootInfo = info;
      SaveOrigin.gate(save, info, function (approved) {
        if (approved && begin(approved, SaveStorage.maxRunId())) return;
        bootSave = approved;
        if (!approved) setStatus(2432);
        setBusy(false);
        show();
      });
    });
  }
  function startNewGame(runId) {
    // 玩家確認後、序章開始前恢復；繼續遊戲與讀檔不經過此處。
    GameSettings.reset();
    if (typeof setDamageNumbersEnabled === 'function') setDamageNumbersEnabled(true, true);
    if (typeof setPerfModeEnabled === 'function') setPerfModeEnabled(false, true);
    if (typeof BattleRenderer !== 'undefined' && BattleRenderer.setCameraLocked) BattleRenderer.setCameraLocked();
    var completed = false;
    function enter() {
      if (completed) return;
      completed = true;
      if (begin(null, runId)) return;
      if (typeof UISound !== 'undefined') UISound.setStartScreenActive(true);
      show();
    }
    function playIntro() {
      if (typeof IntroPlayer !== 'undefined' && typeof INTRO_REPLAY_TIMELINE !== 'undefined' &&
          IntroPlayer.play(INTRO_REPLAY_TIMELINE, { id: 'new-game', waitForScene: true, onDone: enter })) {
        if (!completed) {
          showMenu(false);
          if (typeof UISound !== 'undefined') UISound.setStartScreenActive(false);
        }
        return;
      }
      enter();
    }
    if (typeof DisplaySettingsUI !== 'undefined') DisplaySettingsUI.resetForNewGame().then(playIntro);
    else playIntro();
  }
  function newGame() {
    if (!active || busy) return;
    var start = function () {
      if (!active || busy) return;
      setBusy(true);
      var hasPriorRun = bootSave || saveIndexV2().length;
      var maxRunId = Math.max(SaveStorage.maxRunId(), Number(bootSave && bootSave.runId) || 1);
      startNewGame(maxRunId + (hasPriorRun ? 1 : 0));
    };
    if (bootSave) showConfirmDialog(STR(2429), start, { title: STR(2422), okText: STR(2422), danger: true });
    else start();
  }
  function loadRecord(rec) {
    if (!active || busy) return Promise.resolve(null);
    setBusy(true);
    return Promise.resolve().then(function () {
      if (rec === folderAuto) {
        return readFolderAutoFileV2(rec.fname).then(function (file) { return file && file.data; });
      }
      if (rec.kind === 'auto') return trustedSave();
      return readSaveRawV2(rec).then(parseSaveTextV2);
    }).then(function (save) {
      if (!save) throw new Error(STR(2432));
      if (!begin(save, SaveStorage.maxRunId())) throw new Error(STR(2430));
      return null;
    }).finally(function () { setBusy(false); });
  }
  function openPanel(name, open) {
    returnFocus = button(name);
    showMenu(false);
    open();
  }
  function init(start) {
    startGame = start;
    el('btn-save').disabled = true;
    el('btn-export-save').disabled = true;
    button('continue').addEventListener('click', continueGame);
    button('new').addEventListener('click', newGame);
    button('mode').addEventListener('click', function () { showModes(true); });
    button('hard').addEventListener('click', function () { showModes(false); });
    button('back').addEventListener('click', function () { showModes(false); });
    button('load').addEventListener('click', function () {
      openPanel('load', function () { GameMenu.openSettings('save'); });
    });
    button('achv').addEventListener('click', function () {
      var save = trustedSave();
      openPanel('achv', function () { GameMenu.openAchievements(save && save.achv && save.achv.got || {}); });
    });
    button('settings').addEventListener('click', function () { openPanel('settings', GameMenu.openSettings); });
    // 桌面版（electron/preload.cjs 的 ApexHost）真的關閉程式；網頁版關不了分頁，維持重新整理
    button('exit').addEventListener('click', function () {
      if (typeof ApexHost !== 'undefined' && ApexHost && typeof ApexHost.quit === 'function') ApexHost.quit();
      else location.reload();
    });

    var deterministic = WorkerBridge.isDeterministicTest();
    var backdropReady;
    function prepare(save, info) {
      /* 存檔比遊戲新（js/save-schema.js）：不顯示選單——「新遊戲」會覆寫那份較新的存檔。
         攔截畫面在 js/save_origin.js，只能離開遊戲。 */
      if (typeof SaveOrigin !== 'undefined' && SaveOrigin.isTooNew && SaveOrigin.isTooNew(save)) {
        SaveOrigin.showTooNew(save);
        return;
      }
      bootSave = save;
      bootInfo = info;
      folderAuto = info.folderAuto;
      if (info.resume && begin(save, SaveStorage.maxRunId())) return;
      var revealed = false, backgroundTimer = null;
      function reveal() {
        if (revealed) return;
        revealed = true;
        if (backgroundTimer !== null) clearTimeout(backgroundTimer);
        ready = true;
        if (deterministic && begin(null, 1)) return;
        show();
        if (typeof UISound !== 'undefined') UISound.setStartScreenActive(true);
        hideLoadingScreen();
      }
      if (backdropReady) {
        backgroundTimer = setTimeout(reveal, BACKGROUND_WAIT_MS);
        backdropReady.then(reveal);
      }
      else reveal();
    }
    if (deterministic) prepare(null, {});
    else {
      showLoadingScreen();
      if (typeof UISound !== 'undefined') UISound.preloadStartMenuAudio();
      if (typeof StartMenuBackground !== 'undefined') {
        backdrop = StartMenuBackground.mount(el('start-menu'));
        backdropReady = backdrop.ready.catch(function () { /* 背景載入失敗仍可操作選單 */ });
      }
      SaveStorage.readBootSave(prepare, true);
    }
  }

  return {
    init: init, show: show, autoRecord: autoRecord, loadRecord: loadRecord,
    isActive: function () { return active; },
    isBusy: function () { return busy; },
    handleEscape: function () { if (modes) showModes(false); }
  };
})();
