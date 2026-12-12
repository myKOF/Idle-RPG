'use strict';
/* 測試存檔的技能等級：沒有明寫的群組，一讀到就當作「第 1 階 Lv.1」。

   為什麼需要：技能改成「Lv.0＝沒學、放不出來」（skills2Castable 要求第 1 階 ≥ 1）之後，
   許多只想驗機制的舊測試沒寫 setLevels，直接 castSkill2 → 回 null，整串斷言跟著失敗。
   這些測試的本意是「學了第 1 階」，所以在這裡補上預設，而不是逐一改每個測試。

   明寫過（setLevels 指定）的群組照原樣；只有 skills 表上存在的群組會補預設，
   其他鍵（拼錯的群組、內部欄位）維持 undefined，不會掩蓋錯誤。 */
module.exports = function learnedLevels(skills2, tierCount) {
  const n = tierCount || 7;
  return new Proxy({}, {
    get(target, key) {
      if (typeof key === 'string' && !(key in target) && skills2 && Object.prototype.hasOwnProperty.call(skills2, key)) {
        const lv = new Array(n).fill(0); lv[0] = 1;
        target[key] = lv;
      }
      return target[key];
    }
  });
};
