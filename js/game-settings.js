'use strict';
/* ============ 玩家本機偏好（設置 → 遊戲設定／顯示／音訊） ============
   只存在這台瀏覽器的 localStorage，不進存檔、不進 Worker——顯示與聲音偏好不屬於遊戲狀態。
   已經有自己儲存位置的三項不在這裡，設置頁直接轉接它們原本的開關，避免出現第二套狀態：
     戰鬥數字   ui.js setDamageNumbersEnabled（localStorage setting_damage_numbers）
     降低特效   ui.js setPerfModeEnabled（localStorage setting_perf_mode）
     自動穿裝／裝備比對   裝備頁的 #toggle-autoequip／#toggle-compare（存檔內 factory.autoEquip／settings.compareEq）
   玩家操作與新遊戲重設共用此處：Sfx、UISound、BattleRenderer 只讀 GameSettings，不各自存一份。 */
var GameSettings = (function () {
  var KEY = 'idle-rpg.gameSettings.v1';
  var RESOLUTIONS = ['1280x720', '1366x768', '1600x900', '1920x1080', '1920x1200',
    '2560x1440', '2560x1600', '3440x1440', '3840x2160'];
  var DEFAULTS = {
    outline: true,          // 人物輪廓邊框
    cameraLock: true,       // 鏡頭鎖定（取消後滾輪可調鏡頭距離）
    displayResolution: '1920x1080',
    renderScale: 100,
    fpsLimit: 60,
    mute: false,            // 全體靜音
    musicVolume: 50,        // 0～100；背景音樂
    sfxVolume: 50,          // 0～100；戰鬥音效，50＝原音量，100＝兩倍
    uiSfxVolume: 50,        // 0～100；界面音效，與戰鬥音效獨立
    allyAttackSfx: true,    // 我方攻擊音效
    enemyAttackSfx: true    // 敵方攻擊音效
  };
  var values = {}, listeners = [];
  var key;
  for (key in DEFAULTS) values[key] = DEFAULTS[key];

  function sanitize(name, value) {
    if (name === 'displayResolution') return RESOLUTIONS.indexOf(value) >= 0 ? value : DEFAULTS[name];
    if (typeof DEFAULTS[name] === 'boolean') return !!value;
    var n = Number(value);
    if (!isFinite(n)) return DEFAULTS[name];
    if (name === 'fpsLimit') return [0, 30, 60, 120].indexOf(n) >= 0 ? n : DEFAULTS[name];
    if (name === 'renderScale') return Math.max(50, Math.min(100, Math.round(n / 5) * 5));
    return Math.max(0, Math.min(100, Math.round(n)));
  }
  function load() {
    try {
      var raw = localStorage.getItem(KEY);
      var saved = raw ? JSON.parse(raw) : null;
      if (!saved || typeof saved !== 'object') return;
      for (var name in DEFAULTS) {
        if (Object.prototype.hasOwnProperty.call(saved, name)) values[name] = sanitize(name, saved[name]);
      }
      // 舊版只有共用音效音量；首次拆分沿用原值（含0），之後各自保存。
      if (!Object.prototype.hasOwnProperty.call(saved, 'uiSfxVolume')) values.uiSfxVolume = values.sfxVolume;
    } catch (e) { /* 讀不到就用預設值 */ }
  }
  function save() {
    try { localStorage.setItem(KEY, JSON.stringify(values)); } catch (e) { /* 無痕模式等情況：本次有效即可 */ }
  }
  load();

  function get(name) { return values[name]; }
  function notify(name, value) {
    listeners.slice().forEach(function (fn) { try { fn(name, value); } catch (e) { /* 監聽者出錯不影響其他人 */ } });
  }
  function set(name, value) {
    if (!Object.prototype.hasOwnProperty.call(DEFAULTS, name)) return;
    var next = sanitize(name, value);
    if (values[name] === next) return;
    values[name] = next;
    save();
    notify(name, next);
  }
  function reset() {
    var changed = [];
    for (var name in DEFAULTS) {
      if (values[name] !== DEFAULTS[name]) changed.push(name);
      values[name] = DEFAULTS[name];
    }
    save();
    // 全部值先復原，音訊與渲染監聽者不會讀到新舊混合的設定。
    changed.forEach(function (name) { notify(name, values[name]); });
  }
  function subscribe(fn) { if (typeof fn === 'function') listeners.push(fn); }

  /* 各音效通道：0＝靜音，50%＝原音量，上限兩倍；全體靜音同時關閉兩類。 */
  function sfxGain() { return values.mute ? 0 : values.sfxVolume / 50; }
  function uiSfxGain() { return values.mute ? 0 : values.uiSfxVolume / 50; }

  return { get: get, set: set, reset: reset, subscribe: subscribe, sfxGain: sfxGain, uiSfxGain: uiSfxGain,
    defaults: function () { var copy = {}; for (var name in DEFAULTS) copy[name] = DEFAULTS[name]; return copy; } };
})();
