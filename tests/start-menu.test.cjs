const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync(require.resolve('../js/start-menu.js'), 'utf8');
const stringData = fs.readFileSync(require.resolve('../js/strings_data.js'), 'utf8');
const strings = fs.readFileSync(require.resolve('../js/strings.js'), 'utf8');
const settings = fs.readFileSync(require.resolve('../js/game-settings.js'), 'utf8');
const flush = () => new Promise(setImmediate);

function setup({ save = null, info = {}, records = [], files = [], background, deferBoot = false, host, introPlayback, stored, displayReset } = {}) {
  const nodes = new Map();
  const launches = [], idleCallbacks = [];
  const audio = [];
  let confirm, finishBoot;
  let nextSave = save;
  const state = { reloads: 0, damageNumbers: false, perfMode: true, cameraResets: 0, prepared: 0 };
  const store = new Map(stored ? [['idle-rpg.gameSettings.v1', JSON.stringify(stored)]] : []);
  function node(id) {
    if (!nodes.has(id)) nodes.set(id, {
      disabled: id === 'start-menu-load',
      style: { display: 'none' },
      setAttribute() {},
      addEventListener(event, fn) { this[event] = fn; },
      focus() { state.focus = id; }
    });
    return nodes.get(id);
  }
  const ctx = {
    localStorage: { getItem: key => store.get(key) || null, setItem: (key, value) => store.set(key, String(value)) },
    setDamageNumbersEnabled(on, quiet) { state.damageNumbers = on; assert.equal(quiet, true); },
    setPerfModeEnabled(on, quiet) { state.perfMode = on; assert.equal(quiet, true); },
    BattleRenderer: { setCameraLocked() { state.cameraResets++; } },
    requestIdleCallback(fn) { idleCallbacks.push(fn); },
    document: { getElementById: node },
    IntroPlayer: { play: introPlayback },
    INTRO_REPLAY_TIMELINE: introPlayback && { video: 'opening_animation/shots-01-05-replay.mp4' },
    UISound: {
      preloadStartMenuAudio() { audio.push('preload'); },
      setStartScreenActive(value) { audio.push(value); },
      setStartMenuVisible() {}
    },
    StartMenuBackground: background && { mount: () => ({ ready: background, destroy() {} }) },
    WorkerBridge: { isDeterministicTest: () => false },
    SaveStorage: {
      readBootSave(cb, boot) {
        if (boot && deferBoot) finishBoot = () => cb(nextSave, info);
        else cb(nextSave, info);
      },
      maxRunId: () => 3
    },
    SaveOrigin: { gate(snapshot, details, cb) { state.gated = snapshot; cb(snapshot); } },
    GameMenu: {
      openSettings(tab) { state.settings = tab || 'game'; },
      openAchievements(got) { state.got = got; }
    },
    showConfirmDialog(message, accept, options) {
      state.confirmDialog = { message, ...options };
      confirm = accept;
    },
    showLoadingScreen() { state.loadingHidden = false; },
    hideLoadingScreen() { state.loadingHidden = true; },
    location: { reload() { state.reloads++; } },
    listSaveFolderFilesV2: () => Promise.resolve(files),
    saveIndexV2: () => records,
    AUTO_FOLDER_FILE_V2: 'IC_autosave_test.json',
    readFolderAutoFileV2: name => Promise.resolve(files.find(file => file.name === name)),
    readSaveRawV2: rec => Promise.resolve(rec.raw),
    parseSaveTextV2: raw => JSON.parse(raw)
  };
  if (host) ctx.ApexHost = host;
  if (displayReset) ctx.DisplaySettingsUI = { resetForNewGame: displayReset };
  vm.createContext(ctx);
  vm.runInContext(settings, ctx);
  vm.runInContext(stringData, ctx);
  vm.runInContext(strings, ctx);
  vm.runInContext(source, ctx);
  ctx.StartMenu.init((snapshot, runId) => { launches.push({ snapshot, runId }); return true; }, () => { state.prepared++; });
  return {
    state, launches, audio, menu: ctx.StartMenu, gs: ctx.GameSettings, store, node,
    finishBoot,
    click: name => node('start-menu-' + name).click(),
    confirm: () => confirm(),
    updateAuto(snapshot) { nextSave = snapshot; },
    idleCallbacks
  };
}

test('選單可操作後才預載 Worker，仍等玩家確認才開局', () => {
  const e = setup({ save: { runId: 3 }, deferBoot: true });
  assert.equal(e.idleCallbacks.length, 0);
  e.finishBoot();
  assert.equal(e.state.loadingHidden, true);
  assert.equal(e.state.prepared, 0);
  e.idleCallbacks.shift()();
  assert.equal(e.state.prepared, 1);
  assert.deepEqual(e.launches, []);
  e.click('continue');
  assert.equal(e.launches.length, 1);

  const early = setup({ save: { runId: 3 } });
  early.click('continue');
  early.idleCallbacks.shift()();
  assert.equal(early.state.prepared, 0);
});

test('新玩家完成存檔檢查就能操作選單，背景可以稍後就緒', async () => {
  let finishBackground;
  const background = new Promise(resolve => { finishBackground = resolve; });
  const e = setup({ background, deferBoot: true });
  assert.equal(e.node('start-menu').style.display, 'none');
  assert.equal(e.state.loadingHidden, false);
  assert.deepEqual(e.audio, ['preload']);
  e.finishBoot();
  await flush();
  assert.equal(e.state.introStarted, undefined);
  assert.equal(e.state.loadingHidden, true);
  assert.equal(e.node('start-menu').style.display, 'flex');
  assert.equal(e.node('start-menu-continue').hidden, true);
  assert.equal(e.node('start-menu-load').disabled, true);
  assert.equal(e.state.focus, 'start-menu-new');
  assert.deepEqual(e.audio, ['preload', true]);
  e.click('settings');
  assert.equal(e.state.settings, 'game');
  e.menu.show();
  e.click('achv');
  e.menu.show();
  assert.deepEqual(e.audio, ['preload', true]);
  e.click('new');
  assert.deepEqual(e.launches, [{ snapshot: null, runId: 3 }]);
  finishBackground(true);
  await flush();
  assert.equal(e.menu.isActive(), false);
  assert.deepEqual(e.audio, ['preload', true, false]);
});

test('背景解碼無回覆時可立即繼續遊戲，較晚就緒不會重開選單', async () => {
  let finishBackground;
  const background = new Promise(resolve => { finishBackground = resolve; });
  const save = { runId: 3 };
  const e = setup({ save, background });
  await flush();
  assert.equal(e.state.loadingHidden, true);
  assert.equal(e.node('start-menu').style.display, 'flex');
  assert.equal(e.state.focus, 'start-menu-continue');
  assert.deepEqual(e.launches, [], '背景未完成時可以操作選單，但尚未啟動模擬');
  e.click('continue');
  assert.equal(e.state.gated, save);
  assert.equal(e.launches.length, 1);
  assert.equal(e.menu.isActive(), false);
  finishBackground(true);
  await flush();
  assert.equal(e.node('start-menu').style.display, 'none');
  assert.equal(e.launches.length, 1);
  assert.deepEqual(e.audio, ['preload', true, false]);
});

test('自動存檔尚未確認時仍保留開機畫面', async () => {
  const e = setup({ save: { runId: 3 }, background: new Promise(() => {}), deferBoot: true });
  await flush();
  assert.equal(e.state.loadingHidden, false);
  assert.equal(e.node('start-menu').style.display, 'none');
  assert.deepEqual(e.launches, []);
  e.finishBoot();
  assert.equal(e.state.loadingHidden, true);
  assert.equal(e.state.focus, 'start-menu-continue');
});

test('確認新遊戲後播放正式成片，結束或略過才建立一局', () => {
  let onDone;
  let playbackCount = 0;
  const e = setup({ save: { runId: 5 }, introPlayback(timeline, options) {
    playbackCount++;
    assert.match(timeline.video, /^opening_animation\//);
    assert.equal(options.waitForScene, true);
    onDone = options.onDone;
    return true;
  } });
  e.click('new');
  assert.equal(playbackCount, 0);
  e.confirm();
  assert.equal(playbackCount, 1);
  assert.equal(e.node('start-menu').style.display, 'none');
  assert.deepEqual(e.launches, []);
  e.click('new');
  assert.equal(playbackCount, 1);
  onDone('skip');
  onDone('end');
  assert.deepEqual(e.launches, [{ snapshot: null, runId: 6 }]);
});

test('背景載入失敗時仍顯示選單與繼續遊戲', async () => {
  let failBackground;
  const background = new Promise((_, reject) => { failBackground = reject; });
  const e = setup({ save: { runId: 3 }, background });
  failBackground(new Error('image decode failed'));
  await flush();
  assert.equal(e.node('start-menu').style.display, 'flex');
  assert.equal(e.state.loadingHidden, true);
  assert.equal(e.state.introStarted, undefined);
  assert.equal(e.state.focus, 'start-menu-continue');
  assert.deepEqual(e.launches, []);
});

test('遊戲內讀檔重載會直接接續，由遊戲首畫流程揭開 Loading', () => {
  const save = { runId: 2 };
  const e = setup({ save, info: { resume: true }, background: new Promise(() => {}) });
  assert.deepEqual(e.launches, [{ snapshot: save, runId: 3 }]);
  assert.equal(e.node('start-menu').style.display, 'none');
  assert.equal(e.state.loadingHidden, false);
  assert.equal(e.state.introStarted, undefined);
});

test('繼續遊戲在點擊時再查最新自動存檔並經來源關卡', () => {
  const old = { runId: 2 }, latest = { runId: 3 };
  const e = setup({ save: old });
  assert.equal(e.node('start-menu-continue').hidden, false);
  e.updateAuto(latest);
  e.click('continue');
  assert.equal(e.state.gated, latest);
  assert.equal(e.launches[0].snapshot, latest);
});

test('已有自動存檔時，新遊戲確認後才啟動，並使用新局號', () => {
  const e = setup({ save: { runId: 5 } });
  e.click('new');
  assert.match(e.state.confirmDialog.message, /取代目前的自動存檔/);
  assert.equal(e.state.confirmDialog.title, '新遊戲');
  assert.equal(e.state.confirmDialog.okText, '新遊戲');
  assert.equal(e.state.confirmDialog.danger, true);
  assert.deepEqual(e.launches, []);
  e.confirm();
  assert.deepEqual(e.launches, [{ snapshot: null, runId: 6 }]);
});

test('只有手動存檔時可開啟存檔分頁，確認所選檔案後直接進入遊戲', async () => {
  const rec = { folderOnly: true, fname: 'IC_manual_1.json', kind: 'manual', raw: '{"runId":2}' };
  const e = setup({ records: [rec], files: [{ name: rec.fname }] });
  await flush();
  assert.equal(e.node('start-menu-load').disabled, false);
  assert.equal(e.node('start-menu-continue').hidden, true);
  e.click('load');
  assert.equal(e.state.settings, 'save');
  assert.deepEqual(e.launches, []);
  assert.deepEqual(e.audio, ['preload', true]);
  await e.menu.loadRecord(rec);
  assert.equal(e.launches[0].snapshot.runId, 2);
  assert.deepEqual(e.audio, ['preload', true, false]);
});

test('成就讀取存檔的紀錄，模式與離開不啟動模擬', () => {
  const got = { first: 123 };
  const e = setup({ save: { achv: { got } } });
  e.click('achv');
  assert.equal(e.state.got, got);
  e.menu.show();
  e.click('mode');
  assert.equal(e.node('start-menu-modes').hidden, false);
  e.click('hard');
  assert.equal(e.node('start-menu-modes').hidden, true);
  e.click('exit');
  assert.equal(e.state.reloads, 1);
  assert.deepEqual(e.launches, []);
});

test('桌面版（electron/preload.cjs 的 ApexHost）按離開遊戲會關閉程式而不是重新整理', () => {
  let quits = 0;
  const e = setup({ host: { isDesktop: true, quit() { quits++; } } });
  e.click('exit');
  assert.equal(quits, 1);
  assert.equal(e.state.reloads, 0);
  assert.deepEqual(e.launches, []);
});

test('載入設定列表中的自動檔時，使用玩家選定的資料夾檔案', async () => {
  const rec = { kind: 'auto', fname: 'IC_autosave_test.json' };
  const folderSnapshot = { runId: 2 };
  const e = setup({
    save: { runId: 3 },
    info: { folderAuto: rec },
    files: [{ name: rec.fname, data: folderSnapshot }]
  });
  await flush();
  assert.equal(e.node('start-menu-load').disabled, false);
  await e.menu.loadRecord(e.menu.autoRecord());
  assert.equal(e.launches[0].snapshot, folderSnapshot);
});

const silentSettings = { outline: false, cameraLock: false, mute: true, musicVolume: 0, sfxVolume: 0,
  uiSfxVolume: 0, allyAttackSfx: false, enemyAttackSfx: false, displayResolution: '1280x720', renderScale: 50, fpsLimit: 30 };

function assertNewGameDefaults(e) {
  assert.deepEqual(JSON.parse(e.store.get('idle-rpg.gameSettings.v1')), JSON.parse(JSON.stringify(e.gs.defaults())));
  assert.equal(e.state.damageNumbers, true);
  assert.equal(e.state.perfMode, false);
  assert.equal(e.state.cameraResets, 1);
}

test('新遊戲確認前保留偏好，序章播放前已全部恢復預設且只重設一次', () => {
  let onDone, e;
  e = setup({ save: { runId: 5 }, stored: silentSettings, introPlayback(timeline, options) {
    assertNewGameDefaults(e);
    onDone = options.onDone;
    return true;
  } });
  e.click('new');
  assert.deepEqual(JSON.parse(e.store.get('idle-rpg.gameSettings.v1')), silentSettings, '未確認／取消不改設定');
  assert.equal(e.state.cameraResets, 0);
  e.confirm();
  assertNewGameDefaults(e);
  onDone('skip'); onDone('end');
  assert.equal(e.launches.length, 1);
  assertNewGameDefaults(e);
});

test('首次或僅有手動存檔的新遊戲皆重設，正式／Demo／內測沿同一流程', () => {
  for (const edition of ['web', 'release', 'demo', 'internal']) {
    for (const records of [[], [{ kind: 'manual' }]]) {
      const e = setup({ stored: silentSettings, records, host: edition === 'web' ? undefined : { isDesktop: true, edition } });
      e.click('new');
      assert.equal(e.launches.length, 1, edition);
      assertNewGameDefaults(e);
    }
  }
});

test('等待桌面顯示重設完成才開始序章，等待中重複按新遊戲不啟動第二局', async () => {
  let finishDisplay, intros = 0;
  const e = setup({ stored: silentSettings,
    displayReset: () => new Promise(resolve => { finishDisplay = resolve; }),
    introPlayback() { intros++; return false; } });
  e.click('new'); e.click('new');
  assertNewGameDefaults(e);
  assert.equal(intros, 0);
  assert.equal(e.launches.length, 0);
  finishDisplay(); await flush();
  assert.equal(intros, 1);
  assert.equal(e.launches.length, 1);
});

test('繼續、自動接續及手動讀檔都保留原本的本機偏好', async () => {
  for (const action of ['continue', 'resume', 'load']) {
    const rec = { kind: 'manual', raw: '{"runId":2}' };
    const e = setup({ save: { runId: 3 }, stored: silentSettings, info: { resume: action === 'resume' } });
    if (action === 'continue') e.click('continue');
    if (action === 'load') await e.menu.loadRecord(rec);
    assert.equal(e.launches.length, 1);
    assert.deepEqual(JSON.parse(e.store.get('idle-rpg.gameSettings.v1')), silentSettings);
    assert.equal(e.state.damageNumbers, false);
    assert.equal(e.state.perfMode, true);
    assert.equal(e.state.cameraResets, 0);
  }
});
