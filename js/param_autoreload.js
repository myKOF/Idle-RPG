'use strict';
/* ============ 配置表更新提示（本機網頁與桌面內測） ============
   套用配置表後，工具會更新 params_version.txt。偵測到變動時顯示頂欄的更新按鈕，
   由玩家決定何時存檔並重載。 */
(function () {
  var h = location.hostname;
  if (h !== 'localhost' && h !== '127.0.0.1' && h !== '[::1]' && h !== '::1') return;

  /* params_version.txt 由「套用參數.bat」產生，而且被 .gitignore 排除（.gitignore:48），
     所以**沒跑過那支批次檔的工作副本根本沒有這個檔**。以固定 2 秒輪詢一個不存在的檔案，
     結果是 console 每 2 秒被瀏覽器記一筆 404，而且永遠不會自己好——真正的錯誤訊息
     會被淹沒在裡面。fetch 的 catch 攔不掉那筆記錄：404 是成功的 HTTP 往返，
     瀏覽器仍會記；唯一能少噴的辦法就是少發請求。

     所以讀不到時退避成慢速探測，檔案一出現立刻回到 2 秒。 */
  var FAST_MS = 2000;
  var SLOW_MS = 30000;

  var last;
  var timer = 0;
  var period = 0;
  var warned = false;

  function schedule(ms) {
    if (period === ms) return;
    period = ms;
    if (timer) clearInterval(timer);
    timer = setInterval(poll, ms);
  }

  function poll() {
    if (document.hidden) return; // 背景分頁不輪詢
    fetch('params_version.txt?_=' + Date.now(), { cache: 'no-store' })
      .then(function (r) {
        if (r.status === 404 && last === undefined) last = null; // 首次套用會建立版本檔
        return r.ok ? r.text() : null;
      })
      .then(function (v) {
        if (v == null) {
          if (!warned) {
            warned = true;
            console.info('[params] 讀不到 params_version.txt，配置更新改為 ' +
              (SLOW_MS / 1000) + ' 秒探測一次。執行「套用參數.bat」產生該檔後會自動恢復即時偵測。');
          }
          schedule(SLOW_MS);
          return;
        }
        warned = false;
        schedule(FAST_MS);
        v = v.trim();
        if (!v || v === last) return;
        if (last !== undefined) {
          var banner = document.getElementById('update-banner');
          if (banner) banner.hidden = false;
        }
        last = v;
      })
      .catch(function () { schedule(SLOW_MS); }); // 伺服器沒起來也不必猛敲
  }
  schedule(FAST_MS);
  poll();
})();
