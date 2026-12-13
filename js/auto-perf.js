'use strict';
/* ============ 自動降載（效能模式關閉時）============
   為什麼有這支檔案
   ────────────────
   2026-12-12 實測（永恆神殿 690 關、100 隻敵人、6 個範圍技能、1920×1080、Intel 內顯）：
     效能模式關閉   5～8 FPS（VFX Core 每幀 27.6ms）
     只降特效預算   7～11 FPS（VFX Core 17.6ms）
     整套效能模式  15～19 FPS（VFX Core 11.4ms；另有解析度鎖 1、離屏不反鋸齒、地形動畫停）
   只降一半效果有限，所以吃緊時直接套用「整套」效能模式。
   後期負載會隨角色成長一起長大（攻速、冷卻縮減、命中次數），沒開效能模式的玩家只會覺得越來越卡；
   畫面持續吃緊時由這裡決定「暫時套用效能模式」，玩家自己的設定不動。

   只做判斷、不碰畫面：battle-renderer.js 每幀呼叫 frame()，依回傳值切換。
   純邏輯、不依賴 DOM，tests/auto-perf.test.cjs 直接驅動。

   判準（以 1 秒為一格，現實時間）
     進入：最近 enterSecs 秒平均 FPS < enterFps。
     退出：降載已維持 hold 秒，而且最近 exitSecs 秒平均 FPS ≥ exitFps——試著放回一般畫質。
     退避：放回後 relapseSecs 秒內又吃緊（場面其實沒變輕，是降載撐住的），
           下一次的 hold 加倍（15→30→60→…，上限 maxHoldSecs）；
           放回後撐過 relapseSecs 秒，hold 回到起始值。
   為什麼不在降載中「預估」不降載會不會卡：降載後量到的 FPS 已經不是原本的負載，
   特效預算擋掉多少也不等於省下多少時間。直接試、卡了就退避，最簡單也不會猜錯；
   代價是偶爾一次 3 秒的卡頓，而且越試越少。

   不算數的幀：兩幀間隔超過 maxGapMs（分頁切走、暫停、讀檔卡住）時那一格作廢，
   免得一次長停頓被算成「FPS 很低」而誤觸發。 */
var AutoPerf = (function () {
  var DEFAULTS = {
    enterFps: 30,       // 低於這個就是吃緊（與效能模式按鈕的閃爍提示同一條線）
    enterSecs: 3,       // 連續看幾秒才進入：單一波尖峰不該觸發
    exitFps: 50,        // 降載中高於這個才試著放回（60Hz 螢幕上限 60，留餘裕）
    exitSecs: 5,        // 退出要看的秒數
    holdSecs: 15,       // 進入後至少維持多久（起始值）：切換本身要重建離屏貼圖，不要頻繁來回
    maxHoldSecs: 300,   // 退避上限：最多 5 分鐘試一次
    relapseSecs: 30,    // 放回後這麼快又吃緊＝這次放回是錯的
    maxGapMs: 250       // 兩幀間隔超過這個＝停頓，不是掉幀
  };

  function create(over) {
    var cfg = {};
    for (var k in DEFAULTS) cfg[k] = DEFAULTS[k];
    if (over) for (var k2 in over) if (over[k2] !== undefined) cfg[k2] = over[k2];

    var active = false, since = 0, exitedAt = 0;
    var hold = cfg.holdSecs;
    var last = 0, bucketStart = 0, bucketFrames = 0;
    var history = [];                   // 每格的 FPS，新的在後面
    var keep = Math.max(cfg.enterSecs, cfg.exitSecs);
    var switches = 0;

    function avg(n) {
      var sum = 0;
      for (var i = history.length - n; i < history.length; i++) sum += history[i];
      return sum / n;
    }

    /* now：這一幀的現實時間（ms）。回傳：目前是否在自動降載。 */
    function frame(now) {
      if (!(now > 0)) return active;
      if (last && now - last > cfg.maxGapMs) bucketStart = 0;   // 停頓：這一格作廢
      last = now;
      if (!bucketStart) { bucketStart = now; bucketFrames = 0; return active; }
      bucketFrames++;
      var span = now - bucketStart;
      if (span < 1000) return active;
      history.push(bucketFrames * 1000 / span);
      if (history.length > keep) history.shift();
      bucketStart = now; bucketFrames = 0;

      if (!active) {
        /* 放回後撐過觀察期：這次判斷是對的，退避歸零。 */
        if (exitedAt && now - exitedAt >= cfg.relapseSecs * 1000) { hold = cfg.holdSecs; exitedAt = 0; }
        if (history.length >= cfg.enterSecs && avg(cfg.enterSecs) < cfg.enterFps) {
          if (exitedAt && now - exitedAt < cfg.relapseSecs * 1000) hold = Math.min(cfg.maxHoldSecs, hold * 2);
          active = true; since = now; exitedAt = 0; history.length = 0; switches++;
        }
      } else if (now - since >= hold * 1000 && history.length >= cfg.exitSecs && avg(cfg.exitSecs) >= cfg.exitFps) {
        active = false; exitedAt = now; history.length = 0; switches++;
      }
      return active;
    }

    return {
      frame: frame,
      isActive: function () { return active; },
      /* 玩家手動切換效能模式時呼叫：回到未降載、退避歸零、重新觀察。 */
      reset: function () {
        active = false; since = 0; exitedAt = 0; hold = cfg.holdSecs;
        last = 0; bucketStart = 0; bucketFrames = 0; history.length = 0;
      },
      /* 量測／除錯用 */
      state: function () { return { active: active, holdSecs: hold, switches: switches, fps: history.slice() }; }
    };
  }

  return { create: create, DEFAULTS: DEFAULTS };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = AutoPerf;
