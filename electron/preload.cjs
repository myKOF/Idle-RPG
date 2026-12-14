'use strict';
/* ============ 桌面外殼暴露給遊戲頁面的 API：window.ApexHost ============
   名稱沿用 js/ui.js 既有的約定（存檔頁「開啟存檔資料夾」按鈕在
   window.ApexHost.openSaveFolder 存在時才顯示），不另立第二套。

   遊戲程式以「有沒有這個函式」判斷桌面功能，網頁版不受影響。 */

var electron = require('electron');
var ipc = electron.ipcRenderer;

// 頁面與 preload 是不同的 world：型別用 isView／標籤判斷，不用 instanceof
function toBytes(data) {
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (Object.prototype.toString.call(data) === '[object ArrayBuffer]') return new Uint8Array(data);
  if (typeof data === 'string') return new TextEncoder().encode(data);
  throw new Error('存檔內容格式不支援');
}

electron.contextBridge.exposeInMainWorld('ApexHost', {
  isDesktop: true,
  platform: process.platform,
  versions: { electron: process.versions.electron, chrome: process.versions.chrome },
  // 關閉遊戲：走主行程的關窗流程，一樣會先存檔
  quit: function () { ipc.send('apexhost:quit'); },
  // 用檔案總管打開存檔資料夾（userData/saves，固定位置、不可自選）
  openSaveFolder: function () { return ipc.invoke('saves:open-folder'); },
  mini: {
    open: function (initial) { return ipc.invoke('mini:open', initial); },
    update: function (snapshot) { ipc.send('mini:update', snapshot); },
    onClosed: function (fn) { ipc.on('mini:closed', function () { fn(); }); }
  },
  activity: {
    get: function () { return ipc.invoke('activity:get'); },
    onChange: function (fn) {
      var listener = function (_event, state) { fn(state); };
      ipc.on('activity:change', listener);
      return function () { ipc.removeListener('activity:change', listener); };
    }
  },
  display: {
    get: function () { return ipc.invoke('display:get'); },
    setMode: function (mode) { return ipc.invoke('display:setMode', mode); },
    toggle: function () { return ipc.invoke('display:toggle'); },
    setResolution: function (width, height) { return ipc.invoke('display:setResolution', width, height); },
    setVsync: function (value) { return ipc.invoke('display:setVsync', value); },
    onChange: function (fn) { ipc.on('display:change', function (_event, state) { fn(state); }); }
  },
  /* 存檔檔案：js/desktop-save-dir.js 把它包成 File System Access 的目錄把手。
     檔名限單層 *.json（主行程再驗一次）；寫入是原子的（暫存檔＋rename）。 */
  /* Steam（任務 D）：沒接 Steam 時一樣存在，status().enabled 為 false、解鎖成就回傳空結果 */
  steam: {
    status: function () { return ipc.invoke('steam:status'); },
    activateAchievements: function (names) {
      return ipc.invoke('steam:activate-achievements', Array.isArray(names) ? names.map(String) : []);
    },
    /* 排行榜（docs/steam 4.9）：scores 是 { LB_xxx: 分數 }；query 是 { request:'global'|'aroundUser'|'friends', start, end } */
    uploadLeaderboardScores: function (scores) {
      var clean = {};
      if (scores && typeof scores === 'object') {
        Object.keys(scores).forEach(function (k) { clean[String(k)] = Number(scores[k]) || 0; });
      }
      return ipc.invoke('steam:leaderboard-upload', clean);
    },
    leaderboardEntries: function (name, query) {
      var q = query && typeof query === 'object' ? query : {};
      return ipc.invoke('steam:leaderboard-entries', String(name), {
        request: String(q.request || 'global'),
        start: Number.isInteger(q.start) ? q.start : undefined,
        end: Number.isInteger(q.end) ? q.end : undefined
      });
    }
  },
  /* 真人遊玩記錄（js/play-log.js）：只有內測模式的主行程會回 enabled:true，
     其他情況 append 被主行程忽略、save 被拒絕。 */
  playLog: {
    status: function () { return ipc.invoke('playlog:status'); },
    append: function (lines) { ipc.send('playlog:append', Array.isArray(lines) ? lines.map(String) : []); },
    save: function (json, meta) {
      return ipc.invoke('playlog:save', String(json), { level: meta && Number(meta.level) || 0 });
    }
  },
  saves: {
    list: function () { return ipc.invoke('saves:list'); },
    read: function (name) { return ipc.invoke('saves:read', String(name)); },
    write: function (name, data) { return ipc.invoke('saves:write', String(name), toBytes(data)); },
    remove: function (name) { return ipc.invoke('saves:remove', String(name)); }
  }
});
