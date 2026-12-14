'use strict';
/* ============ Steam 排行榜：定義與算分（主執行緒與 Worker 共載）============
   計畫與決策見 docs/steam/STEAM_RELEASE_PLAN.md 4.9。

   這支只做兩件事，而且都是純函式、不碰 Steam：
   1. LEADERBOARDS：有哪些排行榜、Steam 後台的 API 名稱、排序方式。
   2. leaderboardScores(state)：從一份存檔狀態（G 或讀進來的存檔物件）算出每個排行榜的分數。

   誰在用：
   - Worker（js/worker/sim.worker.js requestPersist）：自動存檔時算一次，夾帶在 persist 訊息的 payload.lb。
   - 主執行緒（js/desktop-leaderboards.js）：開機補發時對讀進來的存檔算一次；收到 payload.lb 後轉給桌面外殼上傳。
   上傳、節流、Steam API 都在 js/desktop-leaderboards.js 與 electron/steam-leaderboards.cjs。

   ---- 規則 ----
   - API 名稱一律 LB_ 開頭、大寫英數與底線（electron/steam-leaderboards.cjs 的 LB_NAME_RE 會擋掉其他名稱）。
     Steamworks 後台建立排行榜時照這個名稱填，排序方式與 sort 一致、顯示類型「數值」、寫入權限保留預設（用戶端可寫）。
   - 分數必須是「只增不減」的進度值：上傳用 KeepBest，Steam 只保留最好的一筆。
     轉生會歸零的數值（例如目前等級）不適合直接上榜。
   - 分數是 int32 非負整數；算不出來（欄位不存在、舊存檔）就是 0，0 分不上傳。
   - 新增排行榜：在 LEADERBOARDS 加一筆＋後台建立同名排行榜，其他程式不必改。 */

var LEADERBOARD_INT32_MAX = 2147483647;

function _lbInt(v) {
  var n = Math.floor(Number(v) || 0);
  if (!(n > 0)) return 0;
  return n > LEADERBOARD_INT32_MAX ? LEADERBOARD_INT32_MAX : n;
}

/* 野外：所有地圖「實際已通關的最高關」加總。
   與 js/data.js zoneClearedStage 同一套判定（cleared 與 best-1 取大；目前所在地圖讀 G.stage.best），
   但這裡吃的是傳進來的 state，不讀全域 G——開機補發時存檔還沒交給 Worker。
   只算目前 ZONES 表裡有的地圖：日後移除的地圖不會讓舊存檔多出分數。 */
function _lbStagesCleared(state) {
  if (typeof ZONES === 'undefined' || !ZONES || !state) return 0;
  var stage = state.stage || {};
  var zp = state.zoneProgress || {};
  var total = 0;
  Object.keys(ZONES).forEach(function (key) {
    var rec = zp[key] && typeof zp[key] === 'object' ? zp[key] : null;
    var best = stage.zone === key ? Number(stage.best) : Number(rec && rec.best);
    var cleared = Math.max(_lbInt(rec && rec.cleared), _lbInt(best) - 1);
    var cap = Math.max(1, Math.floor(Number(ZONES[key] && ZONES[key].maxStage) || 1));
    total += Math.min(cleared, cap);
  });
  return total;
}

/* sort：desc＝分數越高越前面（Steam 的 Descending）；asc 留給「越少越好」的榜（例如最短時間）。 */
var LEADERBOARDS = [
  { key: 'stagesCleared', apiName: 'LB_STAGES_CLEARED', sort: 'desc',
    score: _lbStagesCleared },
  { key: 'towerFloor', apiName: 'LB_TOWER_FLOOR', sort: 'desc',
    score: function (s) { return _lbInt(s && s.tower && s.tower.highest); } },
  { key: 'reincarnations', apiName: 'LB_REINCARNATIONS', sort: 'desc',
    score: function (s) { return _lbInt(s && s.player && s.player.reincarnations); } }
];

/* 回傳 { LB_xxx: 分數 }；單一排行榜算分出錯只讓那一榜變 0，不影響其他榜與存檔流程。 */
function leaderboardScores(state) {
  var out = {};
  if (!state || typeof state !== 'object') return out;
  for (var i = 0; i < LEADERBOARDS.length; i++) {
    var def = LEADERBOARDS[i];
    var v = 0;
    try { v = _lbInt(def.score(state)); } catch (e) { v = 0; }
    out[def.apiName] = v;
  }
  return out;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { LEADERBOARDS: LEADERBOARDS, leaderboardScores: leaderboardScores };
}
