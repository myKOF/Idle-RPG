'use strict';
/* ============ Steam 排行榜實機探針（docs/steam/STEAM_RELEASE_PLAN.md 4.9）============
   用法（Steam 用戶端要先登入）：
     node tools/steam/leaderboard_probe.cjs                      # 480（Spacewar）讀 "Feet Traveled" 前 5 名＋自己附近
     node tools/steam/leaderboard_probe.cjs --board="Quickest Win"
     node tools/steam/leaderboard_probe.cjs --appid=<正式 AppID> --board=LB_TOWER_FLOOR
     加 --upload=<分數> 才會上傳（KeepBest；會寫到你的 Steam 帳號在該榜上的紀錄）

   直接用 electron/steam-leaderboards.cjs 的原生層＋邏輯層，只繞過 LB_ 名稱檢查（Spacewar 的榜名不是 LB_ 開頭），
   驗證的是遊戲實際走的同一條路：steamworks.js init → koffi 載入同一份 steam_api64.dll → Find／Download／Upload 往返。
   執行期間 Steam 會顯示你正在玩該 AppID 的遊戲。 */

var path = require('path');
var Lb = require('../../electron/steam-leaderboards.cjs');

function arg(name, def) {
  var hit = process.argv.find(function (a) { return a === '--' + name || a.indexOf('--' + name + '=') === 0; });
  if (!hit) return def;
  var i = hit.indexOf('=');
  return i < 0 ? true : hit.slice(i + 1);
}

var appId = Number(arg('appid', 480)) || 480;
var board = String(arg('board', 'Feet Traveled'));
var upload = arg('upload', null);

var steamworks = require('steamworks.js');
try {
  steamworks.init(appId);
} catch (e) {
  console.error('Steam 連線失敗（用戶端有開、有登入嗎？）：' + (e && e.message));
  process.exit(2);
}
console.log('已連線 AppID ' + appId);

var native = Lb.bindNative(require('koffi'), 'steam_api64.dll');
console.log('結構大小', JSON.stringify(native.sizes), '自己的 SteamID', native.mySteamId());

/* 探針放寬名稱規則：Lb.create 只接受 LB_ 名稱，這裡把 Spacewar 的榜名對應成一個合法的假名 */
var ALIAS = 'LB_PROBE';
var aliased = Object.assign({}, native, { find: function () { return native.find(board); } });
var lb = Lb.create({ native: aliased, pollMs: 50, log: function () { console.log.apply(console, arguments); } });

function show(title, r) {
  console.log('\n== ' + title + '：ok=' + r.ok + ' total=' + r.total);
  r.entries.forEach(function (e) { console.log('  #' + e.rank + '  ' + e.score + '  ' + (e.name || e.steamId) + (e.me ? '  ← 自己' : '')); });
}

(async function () {
  if (upload != null) {
    var res = await lb.upload({ [ALIAS]: Number(upload) });
    console.log('\n上傳結果', JSON.stringify(res));
  }
  show(board + ' 前 5 名', await lb.entries(ALIAS, { request: 'global', start: 1, end: 5 }));
  show(board + ' 自己附近', await lb.entries(ALIAS, { request: 'aroundUser', start: -2, end: 2 }));
  console.log('\n狀態', JSON.stringify(lb.status()));
  process.exit(0);
})().catch(function (e) { console.error(e); process.exit(1); });
