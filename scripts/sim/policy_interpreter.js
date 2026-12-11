'use strict';
/* ============ 策略直譯器（在隔離 context 內執行） ============

   ⚠️ 這份程式碼**必須**放在真正的 .js 檔，不可以寫成樣板字串塞回 policy.js。
   曾經那樣做過，結果 /d+$/ 在樣板字串裡被當成未知跳脫序列，反斜線被吃掉變成 /d+$/，
   於是 ring2 / weapon2 去不掉結尾數字、對不到背包物品的 slot，那兩個部位永遠不換裝——
   而且不會有任何錯誤訊息，其餘 11 個部位看起來完全正常。
   放在檔案裡還有兩個好處：build_check 會做語法檢查，編輯器也看得懂它是程式碼。

   本檔由 policy.js 讀進隔離 context 執行，那裡沒有 G、沒有 FIELD、沒有 require。 */

/* 解析失敗的路徑要記下來。策略用 $path 或條件指到某個面板欄位，
   欄位一旦改名，路徑就會解析成 undefined——條件永遠不成立、規則靜靜失效，
   不會有任何錯誤訊息，試跑報告只會顯示「這條規則沒送出過」。
   遊戲改版時這是最容易發生、也最難察覺的一種失真，所以要主動記錄。 */
var BAD_PATHS = {};

/* ============ 面板按需建立（決策點） ============

   決策點原本每 5 遊戲秒把策略宣告的 18 個面板全建一遍（後期約 18ms，
   同一段時間遊戲本體只跑 84ms），但大多數規則 15~7200 秒才到期一次，
   那些面板在大部分決策點根本沒人讀。

   做法：驅動端先只建「預期會讀」的面板，其餘標成 LAZY。
   本檔任何一個讀路徑的函式一碰到 LAZY 面板就丟 NeedPanel，decideLazy 把
   memo 與 BAD_PATHS 還原成這一輪開始前的樣子，回報要哪個面板；驅動端建好再重跑。
   重跑看到的資料與「一開始就全建」完全相同，所以決策逐位相同——
   tests/sim-lazy-panels.test.cjs 以最終存檔雜湊反證這一點。

   LAZY.skip[name]：這個面板還沒有完整版——null＝完全沒建；陣列＝只建了便宜的 lite 版，
   陣列是 lite 版裡正確的欄位。LAZY.part[name]：已建完整版，但這些欄位 lite 版也有。
   讀「整個面板物件」或讀不在陣列裡的欄位都算要用完整版。
   LAZY_USED 記下這一輪真的用到完整版的面板，驅動端據此預測下一輪先建哪些。
   只在 root 是這一輪的 state 時檢查——讀面板內子物件（pathVal(P, ...)）不受影響。 */
var LAZY = null, LAZY_ROOT = null, LAZY_USED = null;
function NeedPanel(name) { this.needPanel = name; }
function lazyCheck(root, parts) {
  if (root !== LAZY_ROOT || parts[0] !== 'panels' || parts.length < 2) return;
  var name = parts[1];
  var skip = LAZY.skip ? LAZY.skip[name] : undefined;
  var cheap = (skip !== undefined) ? skip : (LAZY.part ? LAZY.part[name] : undefined);
  if (cheap && parts.length >= 3 && cheap.indexOf(parts[2]) >= 0) return;   // lite 版就夠
  if (skip !== undefined) throw new NeedPanel(name);
  LAZY_USED[name] = 1;
}

function pathVal(root, path) {
  var cur = root;
  var parts = String(path).split('.');
  if (LAZY) lazyCheck(root, parts);
  for (var i = 0; i < parts.length; i++) {
    if (cur === null || cur === undefined) { BAD_PATHS[path] = (BAD_PATHS[path] || 0) + 1; return undefined; }
    cur = cur[parts[i]];
  }
  if (cur === undefined) BAD_PATHS[path] = (BAD_PATHS[path] || 0) + 1;
  return cur;
}

/* 依序試幾條路徑，回傳第一條解得出值的。**不記 BAD_PATHS**——
   這裡的「解不出來」是預期內的：同一份資料在觀測節奏與決策節奏下住在不同面板
   （觀測建的是便宜的 evalCombat，決策建的是完整的 eval），
   兩條都宣告、哪條在就用哪條。

   ⚠️ 不能直接用 pathVal 串起來：它會把每一次「這一拍沒建這個面板」都記成失效路徑，
   而失效路徑是「策略指到已改名欄位」的診斷管道，被雜訊灌滿就沒用了——
   實測一場 1 小時的模擬就多出 116 筆假警報。 */
function firstPathVal(root, paths) {
  var list = Array.isArray(paths) ? paths : [paths];
  for (var i = 0; i < list.length; i++) {
    var cur = root, parts = String(list[i]).split('.'), ok = true;
    if (LAZY) lazyCheck(root, parts);
    for (var j = 0; j < parts.length; j++) {
      if (cur === null || cur === undefined) { ok = false; break; }
      cur = cur[parts[j]];
    }
    if (ok && cur !== undefined) return cur;
  }
  return undefined;
}

/* 與 pathVal 相同，但讀不到時不記入 BAD_PATHS。只給「可能尚未建立」的欄位用。 */
function peekPath(root, path) {
  var cur = root;
  var parts = String(path).split('.');
  if (LAZY) lazyCheck(root, parts);
  for (var i = 0; i < parts.length; i++) {
    if (cur === null || cur === undefined) return undefined;
    cur = cur[parts[i]];
  }
  return cur;
}

function testCond(root, cond) {
  /* 條件也可以是「條件陣列」：全部成立才算（[[路徑,運算子,值], [路徑,運算子,值]]）。
     用在寶石／詞條的分段條件，例如「關卡 ≥ 50 且爆率 ≥ 50% 且回魔足夠」。 */
  if (Array.isArray(cond[0])) {
    for (var ci = 0; ci < cond.length; ci++) if (!testCond(root, cond[ci])) return false;
    return true;
  }
  var v = pathVal(root, cond[0]);
  var op = cond[1];
  /* 右邊也可以是 {$path:...}，才寫得出「金幣夠不夠付這次擴充」這種兩個狀態值的比較。
     只寫得出「跟常數比」的話，成本會隨次數成長的東西就只能先送出去撞牆。 */
  var rhs = resolveArg(root, cond[2]);
  switch (op) {
    case '>':  return v > rhs;
    case '>=': return v >= rhs;
    case '<':  return v < rhs;
    case '<=': return v <= rhs;
    case '==': return v === rhs;
    case '!=': return v !== rhs;
    case 'truthy': return !!v;
    case 'falsy':  return !v;
    default: throw new Error('未知條件運算子: ' + op);
  }
}

/* 參數值可以是常數，也可以是取自狀態的參照：
     { "$path": "panels.tower.tower.highest" }
     { "$add": [ {"$path":"..."}, 1 ] }
   只有取值與加法，沒有一般化的運算式——策略是要「指哪個按鈕」，不是要算遊戲數值。 */
function resolveArg(state, v) {
  if (v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map(function (x) { return resolveArg(state, x); });
  if (v.$path !== undefined) return pathVal(state, v.$path);
  if (v.$add !== undefined) {
    var sum = 0;
    for (var i = 0; i < v.$add.length; i++) sum += Number(resolveArg(state, v.$add[i])) || 0;
    return sum;
  }
  /* 乘法只為了寫得出「上限的三成」這種相對門檻（例如法力低於上限 30% 才補法力寶石）。
     一樣不是在算遊戲數值——遊戲數值都由遊戲算好放在狀態裡，這裡只是取閾值。 */
  if (v.$mul !== undefined) {
    var prod = 1;
    for (var mi = 0; mi < v.$mul.length; mi++) prod *= Number(resolveArg(state, v.$mul[mi])) || 0;
    return prod;
  }
  var out = {};
  for (var k in v) out[k] = resolveArg(state, v[k]);
  return out;
}

/* 依角色等級選出適用的「段」。段由上往下比對，第一個 maxLevel >= 目前等級的就是它；
   沒有 maxLevel 的段視為「以上皆非」的最後一段。

   player_strategy.md 的寶石鑲嵌與技能升級都是分階段的（前 50 級／51~100／101 以後），
   所以前中後期在這裡是同一套邊界，不各自定義一套。 */
function pickBand(state, bands, levelPath) {
  if (!bands || !bands.length) return null;
  var lv = Number(pathVal(state, levelPath || 'view.level')) || 0;
  for (var i = 0; i < bands.length; i++) {
    var b = bands[i];
    if (b.maxLevel !== undefined && lv > b.maxLevel) continue;
    /* when：這一段還可以再掛條件（例如「爆率 100% 以上才改鑲屬性傷害」）。
       條件不成立就往下一段找，所以條件段後面一定要留一個無條件的收尾段。 */
    if (b.when && !testCond(state, b.when)) continue;
    return b;
  }
  return null;
}

/* 這個節點底下所有數字的總和。寶石庫存是 { 種類: { 階級: 數量 } } 這種巢狀表，
   要判斷「這種寶石到底有沒有貨」就得把各階級加起來。 */
function sumLeaves(v) {
  if (typeof v === 'number') return v;
  if (!v || typeof v !== 'object') return 0;
  var s = 0;
  for (var k in v) s += sumLeaves(v[k]);
  return s;
}

/* expand：把一條規則展開成多條指令（跨乘）。每一項的候選值來自
     { values: [...] }        寫死的清單
     { list: "名稱" }          policy.lists 裡的清單
     { listByLevel: [...] }   依角色等級分段挑清單（見 pickBand）
     { path: "panels.x.y" }   狀態裡某個物件的鍵（或陣列的元素）
   例如「每種寶石 × 等級 1~4 各試一次合成」就是兩項跨乘。 */
function expandCandidates(state, policy, spec) {
  if (spec.values) return spec.values.slice();
  if (spec.list) return (policy.lists[spec.list] || []).slice();
  if (spec.listByLevel) {
    var band = pickBand(state, spec.listByLevel, spec.levelPath);
    if (!band) return [];
    return (band.list ? (policy.lists[band.list] || []) : (band.values || [])).slice();
  }
  if (spec.path) {
    var v = pathVal(state, spec.path);
    if (!v) return [];
    if (Array.isArray(v)) return v.slice();
    var keys = Object.keys(v);
    /* nonEmpty：只留下數量真的大於 0 的鍵。
       遊戲一開局就把全部寶石種類建好、數量為 0（js/player.js:62），不篩的話
       每個合成決策點都會送出 40 種 × 4 階＝160 條必定失敗的指令，把指令統計整個淹掉。
       這不是在替遊戲判斷成敗，只是不去按明顯沒東西可按的按鈕——
       跟 socketEmpty 要卡庫存是同一個理由。 */
    if (spec.nonEmpty) {
      keys = keys.filter(function (k) { return sumLeaves(v[k]) > 0; });
    }
    return keys;
  }
  return [];
}

/* 從偏好群組裡挑一種「手上真的有貨」的寶石。
   依序試：這一輪輪到的群組 → 其餘群組 → 任何有貨的種類。
   送出手上沒有的種類，遊戲只會回「沒有這種寶石」——實測寫死一種時 1,421 次呼叫全部落空。 */
function pickGemType(groups, turn, cursor, spread, stockOf, available, allowFallback) {
  for (var g = 0; g < groups.length; g++) {
    var idx = (turn + g) % groups.length;
    var list = groups[idx] || [];
    for (var k = 0; k < list.length; k++) {
      /* spread 群組（mix）從游標往下輪，讓六種屬性寶石平均分散到各插槽；
         一般的偏好序群組游標恆為 0，永遠先挑清單最前面有貨的那種。 */
      var t = list[(cursor[idx] + k) % list.length];
      if (stockOf[t] > 0) {
        if (spread) cursor[idx] = (cursor[idx] + k + 1) % list.length;
        return t;
      }
    }
  }
  /* 空槽可以退而求其次鑲雜牌（有總比沒有好）；
     但「換掉雜牌」時不行——拿雜牌換雜牌只是白做工，還會每個決策點來回一次。 */
  if (!allowFallback) return null;
  for (var a = 0; a < available.length; a++) if (stockOf[available[a]] > 0) return available[a];
  return null;
}

/* 手上每種寶石的總數與最高階。庫存是 { 種類: { 階級: 數量 } } 的巢狀表。

   minLevelByType：某些種類要求「至少 N 階才鑲」（player_strategy.md：生命／物理／
   魔法只鑲三級以上）。socketGem 鑲的是庫存最高階那顆，所以只要最高階沒到門檻，
   這個種類這一輪就當成沒貨——把它從庫存裡剔掉，後面所有挑選邏輯自動一致。 */
function gemStock(heldGems, minLevelByType) {
  var stockOf = {}, available = [], maxLvOf = {};
  for (var gt in heldGems) {
    var n = sumLeaves(heldGems[gt]);
    if (n <= 0) continue;
    var top = 0;
    for (var lv in heldGems[gt]) {
      if ((Number(heldGems[gt][lv]) || 0) > 0 && Number(lv) > top) top = Number(lv);
    }
    maxLvOf[gt] = top;
    var need = minLevelByType && minLevelByType[gt];
    if (typeof need === 'number' && top < need) continue;    // 階級不夠，這輪不鑲
    stockOf[gt] = n;
    available.push(gt);
  }
  return { stockOf: stockOf, available: available, maxLvOf: maxLvOf };
}

/* 配額：某些種類身上至少要有 N 顆（player_strategy.md：物理／魔法抗性寶石各至少一個；
   法力不夠時補法力恢復寶石）。回傳還缺幾顆，缺的優先補。 */
function gemQuotaNeeds(state, quota, equipment, stockOf) {
  var out = [];
  for (var i = 0; i < (quota || []).length; i++) {
    var q = quota[i];
    if (!q || !q.type) continue;
    if (q.when && !testCond(state, q.when)) continue;
    if (!(stockOf[q.type] > 0)) continue;                    // 手上沒有就不用談
    var have = 0;
    for (var sk in equipment) {
      var it = equipment[sk];
      if (!it || !it.sockets) continue;
      for (var si = 0; si < it.sockets.length; si++) {
        var g = it.sockets[si];
        if (g && g.type === q.type) have++;
      }
    }
    var need = (q.count || 1) - have;
    if (need > 0) out.push({ type: q.type, remaining: need });
  }
  return out;
}

/* 裝備優劣的比較階層（player_strategy.md 裝備詞條洗煉策略：品質 >> 等級 >> 太古詞條數）。

   分數只當最後的平手裁判。itemScore 是遊戲算的沒錯，但它把品質、等級、太古全部
   壓成一個數字——照它排就會出現「品質低一階、但詞條剛好滾得好所以分數高」而換錯，
   而品質決定插槽數與附魔欄數，是換不回來的。

   身上那件給的是完整物件（有 affixes），背包那件是投影過的（只有 ancientCount），
   兩種都要吃得下。 */
function itemRank(it, scoreOverride) {
  if (!it) return [-1, -1, -1, -1];
  var anc = (typeof it.ancientCount === 'number') ? it.ancientCount : 0;
  if (it.affixes) {
    anc = 0;
    for (var i = 0; i < it.affixes.length; i++) if (it.affixes[i] && it.affixes[i].ancient) anc++;
  }
  return [
    (typeof it.rarity === 'number') ? it.rarity : 0,
    (typeof it.level === 'number') ? it.level : 0,
    anc,
    (typeof scoreOverride === 'number') ? scoreOverride : (it.score || 0)
  ];
}
/* null＝這一層無從比較（例如只拿得到身上那件的品質與評分，不知道等級與太古數），
   要當成「平手」往下一層看。當成 -1 的話，任何有等級的候選都會在等級那層直接勝出，
   把「評分較低就不換」整條規則架空。 */
function rankBetter(a, b) {
  for (var i = 0; i < a.length; i++) {
    if (a[i] === null || b[i] === null) continue;
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return false;
}

/* 把偏好段攤平成「輪用群組」＋「是否屬於偏好」的查表。 */
function bandGroups(band, fallbackTypes) {
  var groups = null, spread = false;
  if (band) {
    groups = band.mix ? band.mix : [band.types || []];
    spread = !!band.mix;
  }
  if (!groups) groups = [fallbackTypes || []];
  var set = {}, flat = [];
  for (var i = 0; i < groups.length; i++) {
    for (var j = 0; j < groups[i].length; j++) { set[groups[i][j]] = true; flat.push(groups[i][j]); }
  }
  return { groups: groups, spread: spread, set: set, flat: flat };
}

/* ============ 戰鬥情境追蹤（player_strategy.md 推關策略／卡關定義） ============

   這是直譯器裡唯一有「記憶」的部分。其餘規則都只看當下狀態，但卡關判定天生需要
   跨決策的資訊：上一次打菁英／BOSS 打到剩幾血、隔了多久、這段期間有沒有變強。

   狀態全部放在 memo（policy 實例私有），策略本身仍然拿不到 G、也改不了遊戲。 */

/* 進步基準線：卡關後要「至少替換一件更強裝備／平均強化+2／太古+2／洗出更優詞條／
   更強寶石 2 個以上」才值得再試一次。這裡把五項各自的可比較值一次取下來。 */
function progressSnapshot(state, t) {
  var eq = pathVal(state, t.equipment) || {};
  var scores = pathVal(state, t.equippedScores) || {};
  var snap = { ids: {}, gemLv: {}, upgradeSum: 0, slots: 0, ancient: 0, score: 0 };
  for (var k in eq) {
    var it = eq[k];
    if (!it || !it.id) continue;
    snap.ids[k] = it.id;
    snap.slots++;
    snap.upgradeSum += Number(it.upgrade) || 0;
    snap.score += Number(scores[k]) || 0;
    var af = it.affixes || [];
    for (var i = 0; i < af.length; i++) if (af[i] && af[i].ancient) snap.ancient++;
    var sk = it.sockets || [];
    var lv = [];
    for (var j = 0; j < sk.length; j++) lv.push((sk[j] && Number(sk[j].level)) || 0);
    snap.gemLv[k] = lv;
  }
  return snap;
}

/* 五項只要達成任一項就算「變強了，可以再試」。門檻取自 player_strategy.md。 */
function hasProgressed(base, now) {
  if (!base || !now) return true;

  var swapped = 0;
  for (var k in now.ids) if (base.ids[k] && base.ids[k] !== now.ids[k]) swapped++;
  if (swapped >= 1) return true;                     // 至少替換一件更強裝備

  var avgNow = now.slots ? now.upgradeSum / now.slots : 0;
  var avgBase = base.slots ? base.upgradeSum / base.slots : 0;
  if (avgNow - avgBase >= 2) return true;            // 平均強化增加 2 級

  if (now.ancient - base.ancient >= 2) return true;  // 太古詞條數 +2 以上

  var better = 0;
  for (var sk in now.gemLv) {
    var a = now.gemLv[sk] || [], b = base.gemLv[sk] || [];
    for (var i = 0; i < a.length; i++) if (a[i] > (b[i] || 0)) better++;
  }
  if (better >= 2) return true;                      // 鑲了更強的寶石 2 個以上

  /* 「洗煉出更優詞條」沒有客觀基準——詞條是隨機滾的，好壞取決於當下的目標清單。
     這裡用裝備評分總和上升 2% 當代理指標，是近似而不是精確判定。
     另外四項都能精確計算，而五項只要一項成立就放行，所以這個近似不會卡住流程。 */
  if (base.score > 0 && now.score >= base.score * 1.02) return true;

  return false;
}

/* ============ 觀測與行動是兩件事 ============

   下面兩支的分工，是為了解掉一條非預期的耦合。

   原本這一整段每個「決策點」跑一次，而決策間隔就是 decideEveryGameSec——同一個旋鈕
   同時決定了「玩家多久做一次後勤」與「玩家多仔細看戰鬥」。後果是：

     輕度玩家 60 秒才看一次戰鬥，最後一次取樣可能在死前 60 秒，那時 BOSS 還有 80% 血
     極限玩家 5 秒看一次，最後一次取樣接近死亡瞬間，看到的是 30%

   而重試間隔正是「觀察到的殘血百分比當分鐘數」。於是玩得少的人不只操作少，還會
   **系統性地高估 BOSS 殘血**，把回頭再試的間隔拉長好幾倍。這不是設計，是取樣假象：
   真人盯著螢幕看到的戰鬥細節不會因為他今天只上線兩小時就變粗。

   所以拆成兩支：
     observeCombat  高頻、與玩家強度無關。只讀 view.stage 與 track.monster，很便宜。
     updateContext  低頻、跟著行動走。要背包面板算「有沒有變強」，那個貴。

   ⚠️ observeCombat 必須可重入：同一個時刻被 observe 與 decide 各呼叫一次是正常的，
   兩次都不能重複計數。交戰結束的分支靠 T.engaged 置 null 自我防護。 */

/* 這件裝備身上有沒有某條詞條。換裝與缺口洗煉都要問這件事。 */
function hasAffixKey(item, key) {
  if (!item || !item.affixes) return false;
  for (var i = 0; i < item.affixes.length; i++) {
    if (item.affixes[i] && item.affixes[i].key === key) return true;
  }
  return false;
}

/* 高頻觀測。只做戰鬥取樣與交戰結束的記帳，不碰背包。 */
/* ============ 生存瓶頸：卡在同一關死太多次（player_strategy.md §2 敗因表最後一列） ============

   「同關卡死亡超過 10 次以上時，以生存相關屬性為優先（生命／護盾／防禦／吸血／抗性／減傷／格擋），
    亦可切換防禦性技能（技能點與金幣足夠時），若仍無效則回退至高 Efficiency 關卡掛機」

   使用者補充（2026-11-20）：這不是硬指標。10 次是**觸發線**，觸發之後**逐步**加強生存屬性，
   不是一次把全身換成生存；逐步替換的過程中只要有一次過得去，這個策略就成功了。

   ---- 「同一關」是什麼 ----

   這張地圖的最高關卡（單向棘輪）停在同一關、沒有往前推＝卡在同一關。數的是「最高關卡上一次前進之後」
   累計的野外死亡。不用「死在哪一關」逐關數：實測卡在荒漠 41~49 的那幾場是在一整段牆裡來回
   （過 41、死 45、退回 35、再過 41、死 44），逐關數的話單一關卡最多只到 7 次，觸發線永遠到不了。
   最高關卡一往前推就是「過了一次」，與使用者說的成功條件同一件事。

   ---- 逐步加強（survivalTier 1 → maxTier） ----

   觸發後每再死 stepDeaths 次升一階。每一階換掉多少由策略資料決定（寶石分段、洗煉清單的 when 條件看
   ctx.survivalTier），直譯器只負責數與升階。實測一次全換：物攻掉 70%，連第 30 關都打不動，牆反而往下移。

   ---- 成功、回到正常、退回掛機 ----

   成功     最高關卡往前推：死亡數與階段都歸零，配置回到輸出。又卡住就從第 1 階重新開始。
   升階節奏 每多死 stepDeaths 次、且距上次升階至少 stepMinSec 秒，才升一階（一次最多升一階）。
   退回掛機 已在最高階、又死了 farmExtraDeaths 次：退 farmBack 關、關掉自動推關掛 farmSec 秒；
            時間到回去再試，要再死 farmExtraDeaths 次才會再退。
   全部以計時器或次數為界，沒有「條件不滿足就一直改變行為」的路徑（docs/SIM_HARNESS.md 的死鎖教訓）。 */
function survivalCfgNum(cfg, key, dflt) { return (typeof cfg[key] === 'number') ? cfg[key] : dflt; }

function observeStageDeaths(state, policy, memo) {
  var cfg = policy.survivalStall;
  if (!cfg) return;
  /* peekPath：開局第一場野外戰鬥之前 lootStats.sources.field 還不存在，那是正常的，不記成失效路徑。
     路徑寫錯的話會變成永遠不觸發——tests/sim-survival-stall.test.cjs 用真引擎反證打過之後一定解得出數字。 */
  var deaths = Number(peekPath(state, cfg.counter));
  var best = Number(peekPath(state, cfg.best));
  var zone = cfg.zone ? peekPath(state, cfg.zone) : undefined;
  if (!memo.sst || memo.sst.zone !== zone) {
    /* 換地圖：關卡編號從 1 重數，牆與階段全部作廢。 */
    memo.sst = { zone: zone, last: memo.sst ? memo.sst.last : null, best: isFinite(best) ? best : 0,
      since: 0, tier: 0, wall: 0, farm: null, farmBase: null };
  }
  var S = memo.sst;
  if (isFinite(deaths)) {
    /* 計數器只增不減；變小代表遊戲重建了統計，重新起算，不算成負的死亡數。 */
    if (S.last !== null && deaths > S.last) S.since += deaths - S.last;
    S.last = deaths;
  }
  if (isFinite(best) && best > S.best) {
    /* 過了一次＝這個策略成功了：回到輸出配置。之後又卡住，就從第 1 階重新開始。
       ⚠️ 曾經做成「階段保留，高過牆 clearMargin 關才歸零」。實測 24h × 15 seed 過 50 關的 seed
       從 11 個掉到 2 個：前期本來就常死，第 2 小時就升到最高階、紅寶石全換黃玉（物攻 784 → 296），
       之後推進慢到永遠走不到「高過牆 10 關」，整場卡在生存配置。 */
    S.best = best;
    S.since = 0; S.tier = 0; S.wall = 0; S.tierAt = null;
    S.farm = null; S.farmBase = null;
  }
}

/* 決策點：升階、退回掛機的計時，並把狀態寫進 ctx。要在 state.ctx 建好之後呼叫。 */
/* ============ 野外情勢（policy.fieldWatch）============
   使用者 2026-12-08 講冰原怎麼過：
     1. 生存能力遠大於傷害（BOSS 不限時）；2. 生存有保障時把 1～2 條詞條洗成對 BOSS 傷害；
     4. 過了 BOSS 之後換成菁英相關數值，穩掛最後一關把史詩 150 級裝備打滿、每件至少 1 太古，再往下走。
   算出三個 ctx 給寶石分段、詞條目標、換圖規則用：
     ctx.fieldDanger    最近 windowMin 分鐘（遊戲時間）野外死亡 ≥ maxDeaths
     ctx.bossWall       目前地圖下一隻 BOSS（每 bossInterval 關一隻）已經打到、還沒打贏
     ctx.zoneGearReady  目前地圖還沒打完，或身上每件（skipSlots 除外）都 ≥ minRarity、裝等 ≥ 這張圖最高關的裝等、
                        太古 ≥ ancientPerItem；打完後等超過 maxWaitMin 分鐘也放行（掉落運氣差時不卡死）
   要在 evalTargets 之前算：目標的 when 會引用它們。 */
function updateFieldWatch(state, policy, memo) {
  var cfg = policy.fieldWatch;
  if (!cfg) return;
  var c = state.ctx || (state.ctx = {});
  var fw = memo.fieldWatch || (memo.fieldWatch = {});
  c.fieldDanger = skillDanger(state, { deaths: cfg.deaths, windowMin: cfg.windowMin, maxDeaths: cfg.maxDeaths, best: cfg.best, zone: cfg.zone }, fw, null);
  var gt = peekPath(state, cfg.zones || 'panels.gearTier');
  var z = null;
  if (gt && gt.zones) for (var i = 0; i < gt.zones.length; i++) if (gt.zones[i].key === gt.zone) z = gt.zones[i];
  c.bossWall = false;
  if (z) {
    var iv = Number(gt.bossInterval) || 0, clr = Number(z.clearedStage) || 0;
    var nextBoss = iv > 0 ? (Math.floor(clr / iv) + 1) * iv : 0;
    c.bossWall = nextBoss > 0 && nextBoss <= z.maxStage && Number(z.best) >= nextBoss;
  }
  var gr = cfg.gearReady;
  c.zoneGearReady = true;
  if (gr && z && z.cleared) {
    var now = Number(state.gameTimeSec) || 0;
    if (fw.readyZone !== z.key) { fw.readyZone = z.key; fw.clearedAt = now; }
    var eq = peekPath(state, gr.equipment || 'panels.inv.equipment') || {};
    var skip = gr.skipSlots || [], ok = true, minAnc = gr.ancientPerItem || 0;
    for (var sk in eq) {
      if (skip.indexOf(sk) >= 0) continue;
      var it = eq[sk], anc = 0;
      if (!it || !it.id) { ok = false; break; }
      for (var a = 0; it.affixes && a < it.affixes.length; a++) if (it.affixes[a] && it.affixes[a].ancient) anc++;
      if ((Number(it.rarity) || 0) < (gr.minRarity || 0) || (Number(it.level) || 0) < (Number(z.tierAtMax) || 0) || anc < minAnc) { ok = false; break; }
    }
    var waited = (now - fw.clearedAt) >= (typeof gr.maxWaitMin === 'number' ? gr.maxWaitMin : 360) * 60;
    c.zoneGearReady = ok || waited;
  }
}

function updateSurvivalContext(state, policy, memo) {
  var cfg = policy.survivalStall;
  if (!cfg) return;
  observeStageDeaths(state, policy, memo);
  var S = memo.sst, now = Number(state.gameTimeSec) || 0;
  var need = survivalCfgNum(cfg, 'deathsAtStage', 10);
  var step = Math.max(1, survivalCfgNum(cfg, 'stepDeaths', 5));
  var maxTier = Math.max(1, survivalCfgNum(cfg, 'maxTier', 4));
  var farmExtra = survivalCfgNum(cfg, 'farmExtraDeaths', 10);

  /* 升階要同時滿足：多死了 step 次、而且距離上一次升階至少 stepMinSec。
     換寶石、洗詞條都要好幾個決策點才落地，死亡又來得很快（前期約 30 次／小時）——
     只看次數的話不到一小時就從第 1 階升到最高階，等於一次全換。 */
  var stepMin = survivalCfgNum(cfg, 'stepMinSec', 600);
  if (S.since >= need) {
    var want = Math.min(maxTier, 1 + Math.floor((S.since - need) / step));
    if (S.tier === 0 && want >= 1) { S.tier = 1; S.wall = S.best; S.tierAt = now; }
    else if (want > S.tier && (S.tierAt === null || S.tierAt === undefined || now - S.tierAt >= stepMin)) {
      S.tier++; S.tierAt = now;
    }
  }
  /* 退回掛機只在最高階之後：逐步加強都試過了仍然過不去，才承認「現在打不動」。 */
  if (S.farm && now >= S.farm.until) { S.farmBase = S.since; S.farm = null; }
  var farmFrom = (S.farmBase !== null) ? S.farmBase : (need + (maxTier - 1) * step);
  if (!S.farm && S.tier >= maxTier && S.since >= farmFrom + farmExtra) {
    S.farm = { stage: Math.max(1, S.best - survivalCfgNum(cfg, 'farmBack', 10)),
      until: now + survivalCfgNum(cfg, 'farmSec', 1800) };
  }
  if (!state.ctx) state.ctx = {};
  state.ctx.survival = S.tier > 0;
  state.ctx.survivalTier = S.tier;
  state.ctx.survivalDeaths = S.since;
  state.ctx.survivalStage = S.wall;
  state.ctx.survivalFarm = !!S.farm;
  state.ctx.survivalFarmStage = S.farm ? S.farm.stage : 0;
}

function observeCombat(state, policy, memo) {
  if (!policy.track) return null;
  var t = policy.track;
  if (!memo.trk) memo.trk = { attempts: {}, engaged: null, baseline: null };
  var T = memo.trk;
  var now = state.gameTimeSec;
  var stage = Number(pathVal(state, t.stage)) || 0;
  var m = pathVal(state, t.monster);

  var mode = 'normal';
  if (m && m.isBoss) mode = 'boss';
  else if (m && m.elite) mode = 'elite';

  /* 當前對手的閃避。記在這裡而不是決策點現讀，理由有兩個：
       1. 決策點不一定正在交戰（怪物剛死、正在換關），現讀會拿到 null
       2. 這是高頻觀測，取到的是「最近真的在打的那隻」，不是十秒前的殘影
     有效命中率（自身命中 − 對手閃避）要拿它算，見 evalTargets。 */
  if (m && typeof m.dodge === 'number') {
    T.enemyDodge = m.dodge;
    T.enemyLevel = m.level || 0;
  }

  /* 交戰中：記下這一關打到的最低血量。取樣頻率由 observeEverySec 決定，
     與玩家強度無關——這正是上面說的那條耦合被解開的地方。 */
  if (mode !== 'normal' && m && m.maxHp > 0) {
    if (!T.engaged || T.engaged.stage !== stage) T.engaged = { stage: stage, minHpPct: 100, mode: mode };
    var pct = 100 * m.hp / m.maxHp;
    if (pct < T.engaged.minHpPct) T.engaged.minHpPct = pct;

    /* ---- 敗因取樣（Bottleneck Profiler） ----

       這裡取的是評估器算好的診斷（panels.evalCombat.combat），不是自己判斷。
       兩個時間都要遊戲的公式才算得出來：
         timeToKill  以實測 DPS 校正過的「還要幾秒殺得死」
         timeToDie   對手輸出扣掉我方減免之後的「還有幾秒會倒」
       timeToDie < timeToKill ⇒ EHP_TOO_LOW，反之 ⇒ DPS_TIMEOUT。

       ⚠️ 一定要在觀測節奏上取，不能等到決策點。整場交戰可能只有幾秒，
       而決策間隔是 15~60 秒——決策點取到的多半是「已經沒有對手了」。

       取**最後一次**看到的診斷（持續覆寫），因為愈接近死亡瞬間的樣本愈準：
       開場第一秒血量滿、護盾在，那時的 timeToDie 一律很樂觀。 */
    var pf = policy.profile;
    if (pf && pf.combat) {
      /* 觀測節奏建的是 panels.evalCombat（便宜），決策節奏建的是 panels.eval（完整），
         兩者都有 combat 欄位。宣告成陣列、哪個在就用哪個——
         這一支同時被 observe 與 decide 呼叫，寫死一條路徑必定有一半解不出來。 */
      var cp = firstPathVal(state, pf.combat);
      if (cp && cp.known) {
        T.engaged.cause = cp.cause;
        T.engaged.margin = cp.margin;
        T.engaged.timeToKill = cp.timeToKill;
        T.engaged.timeToDie = cp.timeToDie;
      }
    }
  } else if (T.engaged) {
    /* 交戰結束。關卡往前＝過了，往後＝死了退關（js/combat.js 的 retreatStage）。 */
    var e = T.engaged;
    T.engaged = null;
    if (stage > e.stage) {
      delete T.attempts[e.stage];                    // 過關就清掉紀錄
    } else if (stage < e.stage) {
      var rec = T.attempts[e.stage] || (T.attempts[e.stage] = { fails: 0, micro: 0 });
      if (!rec.firstFailAt) rec.firstFailAt = now;     // 這個卡點第一次失敗的時間，算「卡了多久」用
      rec.fails++;
      rec.lastFailAt = now;
      rec.minHpPct = e.minHpPct;
      rec.mode = e.mode;
      /* 敗因留在紀錄上，供決策點驅動資源分配（打不完就全堆攻、撐不住才補防）。 */
      rec.cause = e.cause || null;
      rec.margin = (typeof e.margin === 'number') ? e.margin : null;

      /* ---- 微調重試（player_strategy.md v2.0：允許連續嘗試 3 次） ----

         舊行為：只要失敗一次，重試間隔就是「殘血百分比當分鐘數」（最少 10 分鐘），
         而且必須先驗到「有變強」才准再試。實測後果是每次卡關至少賠掉十分鐘，
         而真人在這種時候做的事是**換個打法馬上再試一次**——換抗性寶石、
         換技能組、把爆傷換成命中——那些調整只要幾秒，不需要等十分鐘。

         所以前 microLimit 次失敗走短冷卻、而且**不要求「有變強」**：
         敗因已經寫進 ctx.cause，ROI 規則會在這幾秒內針對性地改配置，
         那本身就是「調整」。三次都失敗才承認是真的打不動，退回長冷卻。

         ⚠️ 冷卻不能是 0。指令是循序派送的，換寶石／換裝要幾個決策點才落地；
         冷卻短於一個決策間隔的話，第二次重試會用**完全相同的配置**上場，
         三次微調就白白燒掉，症狀是「重試三次都一模一樣地死」。 */
      var mp = (policy.profile && policy.profile.microRetry) || null;
      var microLimit = mp && typeof mp.limit === 'number' ? mp.limit : 0;
      if (rec.micro === undefined) rec.micro = 0;
      if (rec.micro < microLimit) {
        rec.micro++;
        rec.retryAt = now + (typeof mp.cooldownSec === 'number' ? mp.cooldownSec : 120);
        rec.microPhase = true;
      } else {
        /* 重試間隔＝敵人剩餘血量百分比當分鐘數，最少 10 分鐘。 */
        rec.retryAt = now + Math.max(10, e.minHpPct) * 60;
        rec.microPhase = false;
      }
      /* 基準線要拍背包，那是貴的面板，高頻觀測拿不到也不該拿。改成掛旗標，
         由下一次 updateContext 補拍。延遲最多一個行動間隔，而基準線本來就是
         「卡關當下的強度」這種粗粒度的東西，差幾秒不影響判定。 */
      T.baselinePending = true;
    }
  }
  return mode;
}

/* 每個決策點更新一次，結果掛在 state.ctx 供規則以 ctx.* 路徑取用。 */
/* 到過的最高關卡（跨地圖，只升不降）。player_strategy.md 的「50／100／200／300 級關卡」是進度門檻：
   換到新地圖關卡會從 1 重數，用當前關卡會讓已經過了 50 級的角色又回到「50 級前」的打法。
   取各地圖最高紀錄與當前關卡的最大值；面板沒有（舊存檔、測試）時退回當前關卡。
   ⚠️ 要在 updateContext 之後算：updateContext 會整包重建 state.ctx。 */
function updateStageMax(state) {
  if (!state.ctx) state.ctx = {};
  var zones = peekPath(state, 'panels.battle.zones');
  var mx = Number(peekPath(state, 'view.stage')) || 0;
  if (Array.isArray(zones)) for (var i = 0; i < zones.length; i++) mx = Math.max(mx, Number(zones[i] && zones[i].best) || 0);
  state.ctx.stageMax = mx;
}

/* ============ 場景推進與刷裝（player_strategy.md §9）============

   野外掉落裝等是分段的（equipmentTierLevel）：關卡 1~49 掉 1 級、50~99 掉 50 級、100~149 掉 100 級……
   而每張地圖的關卡各自從 1 重數，所以「冰原第 70 關」掉 50 級裝，比「荒漠第 100 關」的 100 級裝還弱。
   這支函式每個決策點算出幾個情境旗標，規則（stage.switchZone／stage.goMax／tower.start）只看旗標：

     ctx.farmZone        正在「退回已通關場景刷裝」時＝該場景鍵，否則 false
     ctx.farmZoneAway    要刷的場景不是目前這張（要切過去）
     ctx.farmZoneNeedMax 已在那張場景，但還沒回到最高關卡（要 stage.goMax）
     ctx.gearReady／gearMinLevel／gearMinRarity／gearAncientFull   身上裝備的刷裝進度
     ctx.towerFarmFloor  封魔塔「停在這一層連續刷」的樓層（掉落裝等不低於身上最低裝等、下一階品質機率夠高的最低樓層），沒有則 false
     ctx.towerHitOk      命中率目標達標（沒宣告命中率目標視為達標）

   分段門檻、關卡掉落裝等、樓層掉落裝等與稀有度上限全部由遊戲函式算好放在 panels.gearTier／panels.towerFarm
   （evaluator.js），這裡只做比較。狀態（卡了多久、是否正在刷裝）放在 memo.gf。 */
function updateUpgradeContext(state, policy) {
  var c = state.ctx || (state.ctx = {});
  var eq = peekPath(state, 'panels.inv.equipment') || {};
  /* ---- 強化是否全部達標（§11.8：全身都強化到目標等級時，強化成功率詞條就不那麼必要）與傳說比例（§11.6：前期／中期）----
     目標表取自策略裡第一條帶 targets 的強化規則；沒有就當作「還沒達標」。 */
  var upTargets = null;
  for (var ri = 0; ri < (policy.rules || []).length && !upTargets; ri++) {
    var rr = policy.rules[ri];
    if (rr.upgradePriority && rr.upgradePriority.targets && !rr.upgradePriority.hardCap) upTargets = rr.upgradePriority.targets;
    else if (rr.upgradeByRoi && rr.upgradeByRoi.targets) upTargets = rr.upgradeByRoi.targets;
  }
  var allMet = !!upTargets, legend = 0, nItems = 0;
  for (var uk in eq) {
    var ui = eq[uk];
    if (!ui || !ui.id) continue;
    nItems++;
    if ((Number(ui.rarity) || 0) >= 5) legend++;
    var ut = upTargets ? enhanceTargetFor(ui, upTargets) : null;
    if (ut !== null && (ui.upgrade || 0) < ut) allMet = false;
  }
  c.upgradeTargetsMet = allMet && nItems > 0;
  c.gearLegendFrac = nItems ? legend / nItems : 0;
}

/* 寶箱開啟時機（使用者 2026-12-07）：長時間才開一次（intervalSec，預設 6 小時），或需求材料不足時提前開
   （金幣或裝備碎片不夠：needPath 的「還能強化幾次」低於 needBelow，且距上次開箱至少 minGapSec）。
   到期時先跑 chest-upgrade 規則（錢夠就多升幾級），再由 chest-open-all 全開並記下開箱時間。
   needPath 沒有值（策略沒掛評估面板）就只看時間。 */
function updateChestContext(state, policy, memo) {
  var cfg = policy.chestOpen;
  var c = state.ctx || (state.ctx = {});
  if (!cfg) { c.chestOpenDue = false; return; }
  var now = Number(state.gameTimeSec) || 0;
  var last = memo.chestOpenAt;
  var due = (last === undefined) || (now - last >= (cfg.intervalSec || 21600));
  if (!due && cfg.needPath && now - last >= (cfg.minGapSec || 1800)) {
    var nv = peekPath(state, cfg.needPath);
    if (typeof nv === 'number' && nv < (cfg.needBelow === undefined ? 3 : cfg.needBelow)) due = true;
  }
  c.chestOpenDue = due;
}

/* 推塔煞車（使用者 2026-12-08：「塔卡關失敗 2 次就停手」）。
   實測 seed 618593698／699 卡在第 18～19 層：19 層各失敗 65、86 次，每次挑戰費 1～2M 金幣照付，
   72 小時的收入約三分之一燒在塔費上，技能、寶箱、強化全部斷糧。
   判定：推塔規則（policy.towerPush.rule，預設 tower-auto）每送一次就記一次「這一層的嘗試」；
   下一次決策時最高樓層還沒到那一層，代表上一次輸了。同一層累計 maxFails 次就停手。
   停手後**變強**才再給一次機會：等級 +resumeLevels、或生命上限 +resumeHpPct%，或過了 resumeHours 小時（兜底，避免永遠不試）。
   再給的只有一次：又輸就再停一輪，並以當下的等級、血量重新記錄。 */
function updateTowerPush(state, policy, memo) {
  var c = state.ctx || (state.ctx = {});
  var cfg = policy.towerPush;
  if (!cfg) { c.towerPushOk = true; return; }
  var highest = Number(peekPath(state, 'panels.tower.tower.highest')) || 0;
  var next = highest + 1;
  var tp = memo.towerPush;
  if (!tp || tp.floor !== next) tp = memo.towerPush = { floor: next, tries: 0, blocked: null };
  var maxFails = (typeof cfg.maxFails === 'number') ? cfg.maxFails : 2;
  var now = Number(state.gameTimeSec) || 0;
  var lv = Number(peekPath(state, 'view.level')) || 0;
  var hp = Number(peekPath(state, 'view.hpMax')) || 0;
  if (tp.tries >= maxFails && !tp.blocked) tp.blocked = { at: now, lv: lv, hp: hp };
  if (tp.blocked) {
    var b0 = tp.blocked;
    var stronger = (lv >= b0.lv + ((typeof cfg.resumeLevels === 'number') ? cfg.resumeLevels : 10)) ||
      (b0.hp > 0 && hp >= b0.hp * (1 + ((typeof cfg.resumeHpPct === 'number') ? cfg.resumeHpPct : 15) / 100)) ||
      (now - b0.at >= ((typeof cfg.resumeHours === 'number') ? cfg.resumeHours : 6) * 3600);
    if (stronger) { tp.blocked = null; tp.tries = maxFails - 1; }
  }
  c.towerPushOk = !tp.blocked;
  c.towerPushTries = tp.tries;
}

/* ============ 首飾詞條規劃（使用者 2026-12-08）============
   戒指、項鍊的詞條相當關鍵，不用生存類詞條（防具補就夠）。重要性依序：
     1 寶石鑲嵌率（珍稀、每件必備；沒洗到之前，洗詞條的材料全部留給它：ctx.jewelReserve）
     2 強化成功率：全身傳說 1 條、全身神話 2 條、再往上 3 條（關係到整體強化等級）
     3 冷卻縮減：能出的部位不多，全身冷卻 < 60% 之前盡量用首飾補
     4 幸運值、經驗加成、掉寶率、詞條上限率（稀有詞條）
     5 傷害：爆傷、攻擊%、敵種增傷（菁英／BOSS）、範圍、穿透、所修元素的屬性增傷
     6 主屬性
   其餘一律當垃圾：生存類（生命、防禦、各種抗性與減傷、吸血吸魔、護盾、閃避、格擋、韌性…）、
   對普通敵人傷害、對特定屬性敵人傷害（前中期根本沒有暗／聖屬性敵人）。
   太古位置洗煉「只換詞條種類、維持太古滿值」（js/item.js rerollSingleAffix），所以太古位置上的垃圾詞條照樣要洗——
   先前 keepAncient 把它們全保護起來，圖上兩枚傳說戒指的「菁英傷害抗性」「對暗屬性敵人傷害」都是太古、永遠不洗。

   每一拍：先排出整組首飾「該有什麼」，再對每件挑最不重要的那條洗掉——
     有垃圾就先洗垃圾；沒有垃圾但缺 1～3 級的東西（例：這件沒有鑲嵌率），就洗掉這件上比缺口不重要的那條。
     需求都滿足、也沒有垃圾就停手（主屬性不再往傷害賭，避免無止盡燒材料）。 */
var JEWEL_SLOTS_DEFAULT = ['ring', 'ring2', 'amulet'];
function jewelSlotsOf(policy) {
  for (var i = 0; i < (policy.rules || []).length; i++) {
    var jr = policy.rules[i];
    if (jr && jr.jewelPlan) return jr.jewelPlan.slots || JEWEL_SLOTS_DEFAULT;
  }
  return null;
}
function jewelEnhanceNeed(equip) {
  var minR = null;
  for (var k in equip) {
    var it = equip[k];
    if (!it || !it.id) continue;
    var rr = Number(it.rarity) || 0;
    if (minR === null || rr < minR) minR = rr;
  }
  if (minR === null) return 1;
  return minR >= 7 ? 3 : (minR >= 6 ? 2 : 1);
}
/* ============ 強化備用首飾（policy.enhanceStash，使用者 2026-12-08）============

   「換下來的舊裝備已有強化成功率的戒指項鏈不要拆掉，而是留著下次用，強化裝備時換上，平常就卸下」，
   「最好是留一個太古的強化成功率且高級的裝備，例如神話級的裝備」。
   兩個部分：
   ① 保留：背包裡帶強化成功率的戒指／項鍊，依實際加成 v（太古、品質、裝等、強化全算進去）取前 keep 件上鎖
      （遊戲的鎖：上鎖裝備永不被動分解、分解指令也會拒絕）；跌出前 keep 名的、我們鎖的，解鎖還給背包。
   ② 換穿：這一輪有 item.upgrade 時，在第一條強化之前把備用首飾換到加成較低的首飾欄、最後一條強化之後換回原本那件，
      換回後備用首飾重新上鎖（遊戲把換下來的裝備一律解鎖）。同一個決策點的指令是依序同步執行的，
      所以戰鬥中只有這一瞬間穿著備用首飾，平常身上維持原本的配置。
      強化門檻（enhanceGateOk）的條數也以換穿後計算——這正是換穿的目的。
   面板 panels.enhStash 由 evaluator.js 的 buildEnhanceStashPanel 提供（只讀）。 */
var ENH_STASH_CFG = null;                 // 這一輪的 policy.enhanceStash（decide 開頭設定）
var ENH_STASH_JEWEL = { ring: 'ring', ring2: 'ring', amulet: 'amulet' };
var ENH_SWAP_FOR = null, ENH_SWAP_VAL = null;   // 每個決策點算一次（以 state 物件為鍵，不寫進 ctx）
function enhanceSwapPlan(state) {
  var cfg = ENH_STASH_CFG;
  if (!cfg) return null;
  if (ENH_SWAP_FOR === state) return ENH_SWAP_VAL;
  var P = peekPath(state, cfg.panel || 'panels.enhStash');   // 面板還沒建時這裡會丟 NeedPanel，所以快取要在讀完之後才設
  ENH_SWAP_FOR = state; ENH_SWAP_VAL = null;
  if (!P || !P.worn) return null;
  var bag = P.bag || [];
  var worn = P.worn;
  var swaps = [], wornN = 0, used = {};
  for (var ws in ENH_STASH_JEWEL) wornN += (worn[ws] && worn[ws].n) || 0;
  /* 每種首飾：背包候選由強到弱，對上身上由弱到強的欄位，候選比較強才換 */
  var kinds = { ring: ['ring', 'ring2'], amulet: ['amulet'] };
  for (var kind in kinds) {
    var slots = kinds[kind].slice().sort(function (a, z) {
      return ((worn[a] && worn[a].v) || 0) - ((worn[z] && worn[z].v) || 0) || (a < z ? -1 : 1);
    });
    var cands = bag.filter(function (x) { return x && x.slot === kind && x.n > 0; });   // 面板已依 v 由高到低
    for (var k = 0; k < slots.length && k < cands.length; k++) {
      var w = worn[slots[k]];
      if (!(cands[k].v > ((w && w.v) || 0))) break;
      used[cands[k].id] = 1;
      swaps.push({ slot: slots[k], stashId: cands[k].id, stashLocked: !!cands[k].locked,
        origId: (w && w.id) || null, gainN: cands[k].n - ((w && w.n) || 0) });
    }
  }
  if (!swaps.length) return null;
  var n = wornN;
  for (var si = 0; si < swaps.length; si++) n += swaps[si].gainN;
  ENH_SWAP_VAL = { swaps: swaps, wornN: wornN, n: n };
  return ENH_SWAP_VAL;
}

/* 保留規則（r.enhanceStashLock）：前 keep 名上鎖、我們鎖過但跌出名次的解鎖。 */
function planEnhanceStashLock(state, cfg, memo, ruleId) {
  var out = [];
  var P = pathVal(state, (cfg && cfg.panel) || 'panels.enhStash');
  if (!P) return out;
  var keep = (cfg && cfg.keep) || { ring: 2, amulet: 1 };
  var mine = memo.enhStashLocked || (memo.enhStashLocked = {});
  var want = {}, seen = {};
  for (var kind in keep) {
    var cnt = 0;
    for (var i = 0; i < (P.bag || []).length && cnt < keep[kind]; i++) {
      var x = P.bag[i];
      if (!x || x.slot !== kind || !(x.v > 0)) continue;
      want[x.id] = 1; cnt++;
    }
  }
  for (var j = 0; j < (P.bag || []).length; j++) {
    var it = P.bag[j];
    if (!it) continue;
    seen[it.id] = 1;
    if (want[it.id] && !it.locked) {
      out.push({ name: 'item.setLock', args: { itemId: it.id, locked: true }, ruleId: ruleId });
      mine[it.id] = 1;
    } else if (want[it.id]) {
      mine[it.id] = 1;
    } else if (it.locked && mine[it.id]) {
      out.push({ name: 'item.setLock', args: { itemId: it.id, locked: false }, ruleId: ruleId });
      delete mine[it.id];
    }
  }
  /* 已經不在背包（被穿上、或被別的方式移走）的就不再追蹤 */
  for (var id in mine) if (!seen[id]) delete mine[id];
  return out;
}

/* 把換穿包在這一輪的強化指令外面（decide 結尾呼叫）。換不了（同一輪有換裝／切套，或戰鬥配置鎖住）時，
   只留下「不靠換穿也過得了門檻」的強化。 */
function wrapEnhanceSwap(state, out, equipLocked) {
  if (!ENH_STASH_CFG) return out;
  var first = -1, last = -1;
  for (var i = 0; i < out.length; i++) if (out[i].name === 'item.upgrade') { if (first < 0) first = i; last = i; }
  if (first < 0) return out;
  var plan = enhanceSwapPlan(state);
  if (!plan) return out;
  var ids = {};
  for (var s = 0; s < plan.swaps.length; s++) { ids[plan.swaps[s].stashId] = 1; if (plan.swaps[s].origId) ids[plan.swaps[s].origId] = 1; }
  var conflict = !!equipLocked;
  var activeSet = peekPath(state, 'panels.equipSets.active');
  for (var j = 0; j < out.length && !conflict; j++) {
    var nm = out[j].name, a = out[j].args || {};
    if (nm === 'item.equip' && typeof a.setIndex === 'number' && typeof activeSet === 'number' && a.setIndex !== activeSet) continue;   // 裝到別套，不影響使用中那套
    if (nm === 'player.switchEquipSet' || nm === 'item.unequip') conflict = true;
    else if (nm === 'item.equip' && (ENH_STASH_JEWEL[a.slotKey] || !a.slotKey || ids[a.itemId] || (j > first && j < last))) conflict = true;
    else if (nm === 'item.setLock' && a.locked === true) continue;      // 保留規則剛把它鎖上：換回後本來就會再鎖一次
    else if (nm !== 'item.upgrade' && ids[a.itemId]) conflict = true;   // 同一輪別的指令也要動到這幾件（分解、解鎖、洗煉…）
  }
  if (conflict) {
    /* 只留不靠換穿也過得了門檻的（同一件可能連送好幾次，逐次累加等級） */
    var eq = peekPath(state, 'panels.inv.equipment') || {};
    var lvOf = {};
    for (var ek in eq) if (eq[ek] && eq[ek].id) lvOf[eq[ek].id] = Number(eq[ek].upgrade) || 0;
    var info = { affixes: plan.wornN };
    return out.filter(function (cmd) {
      if (cmd.name !== 'item.upgrade') return true;
      var id = cmd.args && cmd.args.itemId;
      if (lvOf[id] === undefined) return true;
      var ok = enhanceGateOk(info, lvOf[id]);
      if (ok) lvOf[id]++;
      return ok;
    });
  }
  var rid = 'enhance-stash-swap';
  var pre = [], post = [];
  for (var k = 0; k < plan.swaps.length; k++) {
    var sw = plan.swaps[k];
    pre.push({ name: 'item.equip', args: { itemId: sw.stashId, slotKey: sw.slot }, ruleId: rid });
    if (sw.origId) post.push({ name: 'item.equip', args: { itemId: sw.origId, slotKey: sw.slot }, ruleId: rid });
    else post.push({ name: 'item.unequip', args: { itemId: sw.stashId }, ruleId: rid });
    post.push({ name: 'item.setLock', args: { itemId: sw.stashId, locked: true }, ruleId: rid });
  }
  return out.slice(0, first).concat(pre, out.slice(first, last + 1), post, out.slice(last + 1));
}

function planJewelry(state, policy, r) {
  var cfg = r.jewelPlan || {};
  var out = [];
  var equip = pathVal(state, cfg.equipment || 'panels.inv.equipment') || {};
  var slots = cfg.slots || JEWEL_SLOTS_DEFAULT;
  var minRarity = (typeof cfg.minRarity === 'number') ? cfg.minRarity : 5;
  var lists = policy.lists || {};
  var ctx = state.ctx || {};
  var mode = ctx.skillMode === 'phys' ? 'Phys' : 'Magic';
  var tierOf = {};
  function put(list, t) { for (var i = 0; i < (list || []).length; i++) if (tierOf[list[i]] === undefined) tierOf[list[i]] = t; }
  put(['gemEff'], 1);
  put(['enhanceSuccess'], 2);
  put(['cdr'], 3);
  put(lists.jewelRare || ['luck', 'xpBonus', 'loot', 'affixCap'], 4);
  put(lists['jewelDmg' + mode] || [], 5);
  put(lists.jewelDmgElem ? lists.jewelDmgElem.filter(function (k) {
    var el = k.replace('elemDmg', '').toLowerCase();
    return !!ctx['elem_' + el];
  }) : [], 5);
  put(lists['jewelMain' + mode] || [], 6);
  var JUNK = 9;
  function tier(key) { return tierOf[key] !== undefined ? tierOf[key] : JUNK; }

  var items = [];
  for (var si = 0; si < slots.length; si++) {
    var it = equip[slots[si]];
    if (it && it.id && it.affixes && it.affixes.length && (Number(it.rarity) || 0) >= minRarity) items.push(it);
  }
  if (!items.length) return out;

  /* 全身需要的數量 */
  var needEnh = jewelEnhanceNeed(equip);
  var cdrNow = Number(peekPath(state, cfg.cdr || 'panels.header.stats.cdr'));
  var cdrCap = (typeof cfg.cdrCap === 'number') ? cfg.cdrCap : 60;
  var cdrShort = isFinite(cdrNow) && cdrNow < cdrCap;
  var haveEnh = 0;
  for (var ii = 0; ii < items.length; ii++) for (var ai = 0; ai < items[ii].affixes.length; ai++) if (items[ii].affixes[ai].key === 'enhanceSuccess') haveEnh++;
  var bossCap = policy.affixMaxCount || {};
  var capInfo = affixCapInfo(policy, equip);

  /* 每條詞條的「實際價值」：超過需求的強化成功率、上限外的詞條降為垃圾 */
  var enhSeen = 0;
  function valueOf(it, idx) {
    var af = it.affixes[idx];
    var t = tier(af.key);
    if (af.key === 'enhanceSuccess') { enhSeen++; if (enhSeen > needEnh) t = 7; }
    if (capInfo.extra[it.id] && capInfo.extra[it.id][idx]) t = JUNK;
    return t;
  }
  var maxPer = (typeof cfg.maxPerDecision === 'number') ? cfg.maxPerDecision : 3;
  for (var ji = 0; ji < items.length && out.length < maxPer; ji++) {
    var item = items[ji];
    var vals = [];
    for (var k2 = 0; k2 < item.affixes.length; k2++) vals.push(valueOf(item, k2));
    var hasGem = item.affixes.some(function (x) { return x.key === 'gemEff'; });
    /* 這件缺的最重要的東西（數字越小越重要） */
    var missing = 99;
    if (!hasGem) missing = 1;
    else if (haveEnh < needEnh && !item.affixes.some(function (x) { return x.key === 'enhanceSuccess'; })) missing = 2;
    else if (cdrShort && !item.affixes.some(function (x) { return x.key === 'cdr'; })) missing = 3;
    var worst = -1, worstV = -1;
    for (var k3 = 0; k3 < vals.length; k3++) if (vals[k3] > worstV) { worstV = vals[k3]; worst = k3; }
    if (worst < 0) continue;
    if (worstV >= 7 || worstV > missing) {
      out.push({ name: r.cmd, args: { itemId: item.id, affixKey: item.affixes[worst].key }, ruleId: r.id });
    }
  }
  return out;
}
/* 洗詞條預留（ctx.jewelReserve）：還有首飾沒洗出寶石鑲嵌率時為 true，其他洗詞條規則以它擋住，材料留給首飾 */
function updateJewelContext(state, policy) {
  var c = state.ctx || (state.ctx = {});
  c.jewelReserve = false;
  var slots = jewelSlotsOf(policy);
  if (!slots) return;
  var cfg = null;
  for (var i = 0; i < policy.rules.length; i++) if (policy.rules[i].jewelPlan) cfg = policy.rules[i].jewelPlan;
  var minRarity = (cfg && typeof cfg.minRarity === 'number') ? cfg.minRarity : 5;
  var equip = peekPath(state, (cfg && cfg.equipment) || 'panels.inv.equipment') || {};
  for (var s = 0; s < slots.length; s++) {
    var it = equip[slots[s]];
    if (!it || !it.id || !it.affixes || (Number(it.rarity) || 0) < minRarity) continue;
    if (!it.affixes.some(function (x) { return x && x.key === 'gemEff'; })) { c.jewelReserve = true; return; }
  }
}

function updateGearContext(state, policy, memo) {
  var cfg = policy.gearFarm;
  if (!cfg) return;
  var c = state.ctx || (state.ctx = {});
  var now = Number(state.gameTimeSec) || 0;
  var gf = memo.gf || (memo.gf = { active: false, zone: null, readySince: null, best: {} });

  /* ---- 身上裝備 ---- */
  var eq = peekPath(state, cfg.equipment || 'panels.inv.equipment') || {};
  var filled = 0, minLv = Infinity, maxLv = 0, minRar = Infinity, ancientAll = true;
  var perItem = (typeof cfg.ancientPerItem === 'number') ? cfg.ancientPerItem : 1;
  for (var k in eq) {
    var it = eq[k];
    if (!it || !it.id) continue;
    filled++;
    minLv = Math.min(minLv, Number(it.level) || 0);
    maxLv = Math.max(maxLv, Number(it.level) || 0);
    minRar = Math.min(minRar, Number(it.rarity) || 0);
    var anc = 0;
    for (var ai = 0; it.affixes && ai < it.affixes.length; ai++) if (it.affixes[ai] && it.affixes[ai].ancient) anc++;
    if (anc < perItem) ancientAll = false;
  }
  if (!filled) { minLv = 0; minRar = 0; ancientAll = false; }
  var minFilled = (typeof cfg.minFilled === 'number') ? cfg.minFilled : 10;
  var needRar = (typeof cfg.minRarity === 'number') ? cfg.minRarity : 4;
  c.gearMinLevel = minLv;
  c.gearMinRarity = minRar;
  c.gearAncientFull = ancientAll;


  /* ---- 場景 ---- */
  c.farmZone = false; c.farmZoneAway = false; c.farmZoneNeedMax = false; c.gearReady = false;
  var gt = peekPath(state, cfg.zones || 'panels.gearTier');
  if (gt && Array.isArray(gt.zones)) {
    var cur = null, fz = null;
    for (var zi = 0; zi < gt.zones.length; zi++) {
      var z = gt.zones[zi];
      if (z.key === gt.zone) cur = z;
      if (z.cleared && (!fz || z.tierAtMax > fz.tierAtMax || (z.tierAtMax === fz.tierAtMax && z.index > fz.index))) fz = z;
    }
    /* 每張地圖「最高關卡紀錄」進步的時間：用來判斷推不動。 */
    for (var zj = 0; zj < gt.zones.length; zj++) {
      var zz = gt.zones[zj], rec = gf.best[zz.key];
      if (!rec || zz.best > rec.best) gf.best[zz.key] = { best: zz.best, at: now };
    }
    /* 抵達一張地圖時，它的「推不動」計時從抵達那一刻重算。
       ⚠️ 不重算的話，計時是從這張地圖第一次出現在清單上（開局）就開始的：實測 96 小時 × 5 seed，
       有 2 個 seed 一到冰原就被判定「卡了 30 分鐘」，5 秒後退回荒漠，冰原最高關卡停在 1。 */
    if (cur && gf.curZone !== cur.key) {
      gf.curZone = cur.key;
      if (gf.best[cur.key]) gf.best[cur.key].at = now;
    }
    if (fz) {
      var tStar = fz.tierAtMax;
      var ready = filled >= minFilled && minLv >= tStar && minRar >= needRar;
      c.gearReady = ready;
      if (ready) { if (gf.readySince === null) gf.readySince = now; } else gf.readySince = null;
      var waitSec = ((typeof cfg.ancientWaitMin === 'number') ? cfg.ancientWaitMin : 60) * 60;
      var done = ready && (ancientAll || (now - gf.readySince) >= waitSec);

      /* 刷裝時限（cfg.maxFarmMin）：刷滿標準要全身都到該分段裝等，但換裝依實際強度決定，
         「50 級傳說比 100 級史詩強」的部位會一直留著 50 級，標準可能永遠達不到。
         實測 96 小時 × 5 seed，4 個 seed 退回荒漠後再也沒離開（85 小時）。
         時間到就回去推，推不動會再被判定卡住、再回來刷一輪。 */
      var maxFarmSec = (typeof cfg.maxFarmMin === 'number') ? cfg.maxFarmMin * 60 : Infinity;
      var timedOut = gf.active && gf.since !== undefined && (now - gf.since) >= maxFarmSec;
      if (gf.active && (done || timedOut)) {
        gf.active = false; gf.zone = null;
        /* 刷完回去推：卡住計時重算，不然剛出發又被判定「推不動」。 */
        for (var kk in gf.best) gf.best[kk].at = now;
      }
      if (!gf.active && cur && !cur.cleared && !ready && cur.tierAtBest < tStar) {
        var stallSec = ((typeof cfg.stallMin === 'number') ? cfg.stallMin : 30) * 60;
        var r0 = gf.best[cur.key];
        if (r0 && (now - r0.at) >= stallSec) { gf.active = true; gf.zone = fz.key; gf.since = now; }
      }
      if (gf.active) {
        c.farmZone = gf.zone;
        c.farmZoneAway = !!(cur && cur.key !== gf.zone);
        var tz = null;
        for (var zk = 0; zk < gt.zones.length; zk++) if (gt.zones[zk].key === gf.zone) tz = gt.zones[zk];
        c.farmZoneNeedMax = !!(cur && cur.key === gf.zone && tz && cur.current < tz.maxStage);
      }
    } else { gf.active = false; gf.zone = null; gf.readySince = null; }
  }

  /* ---- 封魔塔：停在能掉出「下一階、且不低於身上裝等」的最低樓層連續刷 ---- */
  c.towerFarmFloor = false;
  /* 打不贏就不要一直送：連續失敗 maxFails 次就暫停刷裝 pauseMin 分鐘，再失敗就加倍（上限 8 倍），贏一場就歸零。
     沒有這道煞車，打不贏的樓層會每 2~3 分鐘送一次挑戰費、浪費野外刷裝的時間（實測 3 小時 23 次只贏 2 場）。
     勝負用遊戲的塔戰統計：kills＝擊敗 BOSS（贏）、deaths＝失敗；只算「上一次取樣時正在刷裝」之後新增的場次。 */
  var tCfg = cfg.tower || null;
  var tg = gf.tower || (gf.tower = { kills: null, deaths: null, fails: 0, pauseUntil: 0, backoff: 1, farming: false });
  var ts = tCfg ? peekPath(state, tCfg.stats || 'panels.battle.lootStats.sources.tower') : null;
  if (ts) {
    var tk = Number(ts.kills) || 0, td = Number(ts.deaths) || 0;
    if (tg.kills !== null && tg.farming) {
      if (tk > tg.kills) { tg.fails = 0; tg.backoff = 1; }
      else if (td > tg.deaths) tg.fails += (td - tg.deaths);
      var maxFails = (tCfg && typeof tCfg.maxFails === 'number') ? tCfg.maxFails : 3;
      if (tg.fails >= maxFails) {
        tg.pauseUntil = now + ((tCfg && typeof tCfg.pauseMin === 'number') ? tCfg.pauseMin : 60) * 60 * tg.backoff;
        tg.backoff = Math.min(8, tg.backoff * 2); tg.fails = 0;
      }
    }
    tg.kills = tk; tg.deaths = td;
  }
  var tp = cfg.tower ? peekPath(state, cfg.tower.plan || 'panels.towerFarm') : null;
  if (tp && Array.isArray(tp.itemTier) && filled >= minFilled && minRar >= needRar && now >= tg.pauseUntil) {
    /* 「能掉出下一階」要有實際的機率：minRate（每場 %，預設 10）以下的不算（掉落表由企劃調整，數字不寫死）。
       掉落裝等要**不低於身上裝等最高的那件**，不是最低那件（使用者 2026-11-29）：身上混著 50 級傳說與
       100 級史詩時，以最低裝等 50 為準會停在第 11 層刷 50 級傳說——實測 seed 468 在那裡打了 2,365 次，
       掉的全是比身上 100 級史詩還弱的東西，塔也因為一直在刷而沒有再往上推（最高 12 層）。
       改看最高裝等後要第 20 層（100 級）以上；還沒通關到那裡就不刷，交給推塔規則往上打。 */
    var minRate = (typeof cfg.tower.minRate === 'number') ? cfg.tower.minRate : 10;
    for (var f = 1; f <= tp.highest; f++) {
      var fr = tp.rates[f - 1] || [];
      if (tp.itemTier[f - 1] >= maxLv && (Number(fr[minRar + 1]) || 0) >= minRate) { c.towerFarmFloor = f; break; }
    }
    /* 刷到 targetCount 件就停（使用者 2026-12-06）：「鎖定 1 隻會掉傳說 100 或 150 級裝備的高塔 BOSS，
       先刷個 2~3 件出來，這樣強度就會明顯增強，然後再去練功地圖把剩下的裝備湊滿」。
       身上已有 targetCount 件「品質高一階、裝等不低於那一層掉落裝等」的裝備，就不再刷這一段；
       身上裝等升到下一段後，找得到的樓層變了，計數也跟著重算。 */
    var tCount = (typeof cfg.tower.targetCount === 'number') ? cfg.tower.targetCount : 0;
    if (c.towerFarmFloor && tCount > 0) {
      var tierLv = tp.itemTier[c.towerFarmFloor - 1], got = 0;
      for (var gk in eq) {
        var gi = eq[gk];
        if (gi && gi.id && (Number(gi.rarity) || 0) > minRar && (Number(gi.level) || 0) >= tierLv) got++;
      }
      c.towerFarmGot = got;
      if (got >= tCount) c.towerFarmFloor = false;
    }
  }
  tg.farming = !!c.towerFarmFloor;
  var hitT = cfg.tower && cfg.tower.hitTarget;
  var hd = hitT && c.deficit ? c.deficit[hitT] : null;
  c.towerHitOk = !hd || hd.unknown || !!hd.met;

  /* 下一層塔 BOSS 的命中率，**不含貓眼石**（使用者 2026-12-03：平常固定一條命中詞條即可，
     打塔 BOSS 命中率低於 70% 才補貓眼石）。寶石分段以 ctx.towerHitBase 判斷要不要補。
     用不含貓眼石的命中，補上之後條件才不會跟著翻掉（見 evaluator.js evalHitWithoutGem）。
     面板沒有（舊存檔、策略沒要塔面板）時是 null，分段條件 '<' 對 null 不成立＝不補。 */
  var tpH = tp || (cfg.tower ? null : peekPath(state, 'panels.towerFarm'));
  if (tpH && typeof tpH.hitNoCatseye === 'number' && typeof tpH.nextBossDodge === 'number') {
    c.towerHitBase = Math.max(5, Math.min(100, tpH.hitNoCatseye - tpH.nextBossDodge));
  } else {
    c.towerHitBase = null;
  }
  /* 推塔用：目前（含貓眼石）對下一層 BOSS 的命中率，與下一層的挑戰費用。
     推塔每次要付 100 萬以上金幣，命中率只剩 5% 時打不贏也照付——實測 96 小時每 20 分鐘燒一次。 */
  c.towerHitNow = (tpH && typeof tpH.hitNow === 'number' && typeof tpH.nextBossDodge === 'number')
    ? Math.max(5, Math.min(100, tpH.hitNow - tpH.nextBossDodge)) : null;
  c.towerNextCost = (tpH && typeof tpH.nextCost === 'number') ? tpH.nextCost : null;
}

/* ============ 三套裝備的啟用閘門（使用者 2026-11-27）============

   真人 30 小時遊玩只用第 1 套，模擬卻讓角色大半時間穿著第 3 套（只吃第 1 套不要的裝備，比第 1 套弱）。
   所以第 2、3 套推遲到「用得到」的時候才開：
     ① 目前場景是第 minZoneIndex+1 張之後（預設從第 4 張地圖起）
     ② 而且某個 BOSS 已經卡了很久（野外 BOSS 卡關 stuckBossMin 分鐘，或封魔塔最高層 towerStallMin 分鐘沒進步）
   兩個條件都成立過一次就**鎖定開啟**（建套與強化第 2、3 套已經花了資源，之後不再關回去）。
   沒開之前：不建第 2、3 套、不依遭遇切換、若人還在別套就切回第 1 套。
   設定在 policy.equipSets.gate；沒有 gate 的策略不受影響（ctx.setsEnabled 恆為 true）。 */
function updateSetsGate(state, policy, memo) {
  var c = state.ctx || (state.ctx = {});
  var gate = policy.equipSets && policy.equipSets.gate;
  if (!gate) { c.setsEnabled = true; return; }
  var g = memo.setGate || (memo.setGate = { open: false, towerHigh: -1, towerSince: 0 });
  var now = Number(state.gameTimeSec) || 0;
  var hi = Number(peekPath(state, gate.towerHighest || 'panels.tower.tower.highest')) || 0;
  if (hi > g.towerHigh) { g.towerHigh = hi; g.towerSince = now; }
  if (!g.open) {
    var gt = peekPath(state, gate.zones || 'panels.gearTier');
    var zi = -1;
    if (gt && Array.isArray(gt.zones)) for (var i = 0; i < gt.zones.length; i++) if (gt.zones[i].key === gt.zone) zi = gt.zones[i].index;
    var stuckBoss = Number(c.stuckBossMin) || 0;
    var towerStall = Math.max(0, (now - g.towerSince) / 60);
    if (zi >= (Number(gate.minZoneIndex) || 0)
        && (stuckBoss >= (Number(gate.stuckBossMin) || 0) || towerStall >= (Number(gate.towerStallMin) || 1e9))) {
      g.open = true;
    }
  }
  c.setsEnabled = g.open;
}

function updateContext(state, policy, memo) {
  /* 速率型目標的取樣。放在最前面而且與 track 無關：決策點本身也是一個觀測時刻，
     而沒宣告 track 的策略一樣可以宣告速率目標。 */
  sampleRates(state, policy, memo);
  if (!policy.track) {
    /* 沒有戰鬥追蹤的策略仍然可以宣告目標——deficit 要算，否則相關規則會靜靜地
       永遠不觸發。

       ⚠️ 只補 deficit，不覆寫整個 ctx：呼叫端（測試、或日後別的驅動）可能自己
       塞了 ctx 進來，整包換掉會把它們默默清空。 */
    if (!state.ctx) state.ctx = {};
    updateStageMax(state);                     // 目標的 when 條件可能用到 ctx.stageMax
    updateUpgradeContext(state, policy);       // 目標的 when 可能用到 ctx.upgradeTargetsMet
    updateSurvivalContext(state, policy, memo);
    updateFieldWatch(state, policy, memo);
    state.ctx.deficit = evalTargets(state, policy, memo);
    /* ⚠️ 邊際效益與止損跟 track 無關，兩條路徑都要算。
       漏了這一行的話，沒宣告 track 的策略會拿到 ctx.roi === undefined，
       而所有 ROI 規則的條件都會靜靜地不成立——規則看起來設好了，實際整段空轉。 */
    state.ctx.roi = rankRoi(state, policy);
    state.ctx.stopLoss = evalStopLoss(state, policy);
    return;
  }
  var t = policy.track;
  /* 先補一次觀測：行動點本身也是一個觀測時刻，而且 observeEverySec 若沒有設定，
     這裡就是唯一的觀測來源（行為與拆分前相同）。 */
  var mode = observeCombat(state, policy, memo);
  var T = memo.trk;
  var now = state.gameTimeSec;
  var stage = Number(pathVal(state, t.stage)) || 0;

  /* 補拍卡關當下的基準線（見 observeCombat 的說明）。 */
  if (T.baselinePending) {
    T.baseline = progressSnapshot(state, t);
    T.baselinePending = false;
  }

  /* 擋在前面的那個卡點：關卡數大於目前所在、且編號最小的那一個。 */
  var blockStage = 0, blockRec = null;
  for (var sk2 in T.attempts) {
    var s2 = Number(sk2);
    if (s2 <= stage) continue;
    if (!blockRec || s2 < blockStage) { blockStage = s2; blockRec = T.attempts[sk2]; }
  }

  var waiting = false;
  if (blockRec) {
    var timeUp = now >= (blockRec.retryAt || 0);
    /* 微調階段不要求「有變強」——那正是微調的意思：改配置而不是變強。
       要求變強會讓三次微調全部被擋在門外，機制等於沒有。
       ⚠️ 這是一個**有界**的放寬（最多 microLimit 次），不是永久放寬。
       docs/SIM_HARNESS.md 記過：任何無界的「條件不滿足就改變行為」都會變成死鎖。 */
    var grew = blockRec.microPhase ? true : hasProgressed(T.baseline, progressSnapshot(state, t));
    waiting = !(timeUp && grew);                     // 時間到＋有變強，兩者都要
  }

  state.ctx = {
    mode: mode,
    stage: stage,
    /* 最近一次觀測到的對手閃避／等級。決策點不一定正在交戰，所以取觀測記下的值，
       見 observeCombat。目標度量（例如有效命中率）要拿它算。 */
    enemyDodge: (typeof T.enemyDodge === 'number') ? T.enemyDodge : null,
    enemyLevel: T.enemyLevel || 0,
    blockStage: blockStage,
    fails: blockRec ? blockRec.fails : 0,
    blockMode: blockRec ? (blockRec.mode || 'normal') : 'normal',
    /* 卡在野外 BOSS 多久（分鐘）。第 2 套的強化權重隨它漸增（player_strategy.md §7）。 */
    stuckBossMin: (blockRec && blockRec.mode === 'boss') ? Math.max(0, (now - (blockRec.firstFailAt || now)) / 60) : 0,
    /* 同一個卡點試了 5 次還過不去＝生存率不足，轉為針對性強化
       （菁英／BOSS 抗性與傷害加成）。 */
    desperate: !!(blockRec && blockRec.fails >= 5),
    retryWaiting: waiting,
    minHpPct: blockRec ? Math.round(blockRec.minHpPct || 100) : 100,

    /* ---- 敗因（Bottleneck Profiler 的輸出） ----
       'DPS_TIMEOUT'：打不完 → 資源全押輸出
       'EHP_TOO_LOW'：撐不住 → 補生命／抗性／減傷
       null：沒有卡點，或還沒取樣到 → 規則一律不改變行為

       ⚠️ 取的是**擋在前面那個卡點**的敗因，不是最近一次交戰的。
       AI 可能正在安全關卡刷怪（那裡不會失敗），但要解的是前面那道牆。 */
    cause: blockRec ? (blockRec.cause || null) : null,
    /* 餘裕比（timeToDie ÷ timeToKill）。>1 殺得死，<1 會先倒。
       比布林值好用的地方是它分得出「差一點」與「差很遠」——
       0.9 值得再微調一次，0.05 就該回去換裝備了。 */
    margin: blockRec ? (blockRec.margin === undefined ? null : blockRec.margin) : null,
    microTries: blockRec ? (blockRec.micro || 0) : 0,
    microPhase: !!(blockRec && blockRec.microPhase)
  };

  /* 目標缺口。要在 state.ctx 建好之後才算——度量路徑可以指向 ctx.*
     （例如有效命中率要用 ctx.enemyDodge）。 */
  updateStageMax(state);                       // ctx 剛整包重建，目標的 when 條件可能用到 ctx.stageMax
  updateUpgradeContext(state, policy);         // 目標的 when 可能用到 ctx.upgradeTargetsMet
  updateSurvivalContext(state, policy, memo);
  updateFieldWatch(state, policy, memo);
  /* 生存瓶頸蓋過評估器的敗因：同一關死了 deathsAtStage 次以上，不管單場交戰看起來是
     「打不完」還是「撐不住」，結論都是撐不住（player_strategy.md：以生存相關屬性為優先）。
     ROI 規則據此把權重轉向 EHP。 */
  if (state.ctx.survival) state.ctx.cause = 'EHP_TOO_LOW';
  state.ctx.deficit = evalTargets(state, policy, memo);

  /* 邊際效益排序與止損水位。放在最後：它們要讀 panels.eval，而那個面板
     只在決策點才建（貴），觀測節奏上沒有。 */
  state.ctx.roi = rankRoi(state, policy);
  state.ctx.stopLoss = evalStopLoss(state, policy);
}

/* ============ 邊際效益排序（ROI Driven Affix Selection） ============

   ---- 為什麼要廢掉靜態優先級清單 ----

   舊策略的詞條選擇是一份寫死的保留清單（policy.lists.affixWeapon 之類）。
   問題不是清單排錯，是**清單這種形式本身表達不出正確答案**——正確答案隨面板改變：

     暴擊率 5% 時，一條爆傷詞條的邊際 DPS 幾乎是 0（實測 +0.52%）
     暴擊率 60% 時，同一條爆傷是全場最高

   實測本專案 20 小時的面板：atkFlat +11.11% / hit +6.35% / atkPct +2.96% /
   critRate +1.90% / critDmg +0.52%。任何固定名次在某個階段一定是錯的，
   而錯的時候不會有人發現，只會看到「AI 卡住了」。

   ---- 這裡只做排序，不做評估 ----

   ΔDPS / ΔEHP 由評估器算（scripts/sim/evaluator.js，跑在引擎 context，
   呼叫遊戲的 computeStats）。這裡拿到的已經是純數字，做的事只有兩件：
   依敗因決定攻防權重，然後排序。策略仍然只是「在一堆數字裡挑最大的」。 */
function rankRoi(state, policy) {
  var cfg = policy.roi;
  if (!cfg || !cfg.source) return null;
  var table = pathVal(state, cfg.source);
  if (!table) return null;

  /* ---- 攻防權重由敗因決定 ----
     player_strategy.md v2.0：「超時就全堆攻，被秒殺才補對應屬性抗性或生命」。
     沒有敗因時用中性權重（各半），不是預設堆攻——沒有診斷就不該有偏見。 */
  var cause = state.ctx && state.ctx.cause;
  var w = cfg.weights || {};
  var pair = w[cause] || w.neutral || { offense: 1, ehp: 1 };
  var wo = Number(pair.offense) || 0;
  var we = Number(pair.ehp) || 0;

  var ranked = [];
  for (var key in table) {
    var r = table[key];
    if (!r) continue;                                  // 這條詞條在身上找不到合法部位
    var score = (Number(r.dOffPct) || 0) * wo + (Number(r.dEhpPct) || 0) * we;
    /* 同一條詞條落在**太古位置**上的分數。太古位置洗煉只換種類、永遠維持太古，
       而太古的數值走另一條乘算路徑（見 evaluator.js evalProbeAffix 的註解），
       所以同樣一次洗煉落在太古位置上明顯比較划算。
       面板沒給這個欄位時（舊的評估器）退回一般分數，不會因此高估。 */
    var scoreAnc = (r.dOffPctAncient === undefined)
      ? score
      : (Number(r.dOffPctAncient) || 0) * wo + (Number(r.dEhpPctAncient) || 0) * we;
    ranked.push({
      key: key, slotKey: r.slotKey, score: score, scoreAncient: scoreAnc,
      dOffPct: r.dOffPct, dEhpPct: r.dEhpPct
    });
  }
  /* 決定論：分數相同時以鍵名排序，不能讓物件的鍵順序決定結果。 */
  ranked.sort(function (a, b) {
    if (b.score !== a.score) return b.score - a.score;
    return a.key < b.key ? -1 : (a.key > b.key ? 1 : 0);
  });

  return {
    cause: cause || null,
    weights: { offense: wo, ehp: we },
    ranked: ranked,
    best: ranked.length ? ranked[0] : null,
    /* 門檻：低於這個增幅就不值得花精華去追。沒有門檻的話，
       全身詞條都達標之後 AI 仍會為了 +0.01% 無限洗煉，把精華燒光。 */
    minGainPct: (typeof cfg.minGainPct === 'number') ? cfg.minGainPct : 0.5
  };
}

/* ============ 止損與過渡（Resource Stop-loss） ============

   player_strategy.md v2.0：「若資源／金幣低於一定比例，AI 自動降級詞條要求
   （選擇次佳詞條），避免因死摳完美太古裝而卡死資源累積。」

   ---- 為什麼需要分母 ----

   「金幣低於一定比例」的比例要有分母。用固定門檻（例如「金幣 < 10 萬」）
   在前期太嚴、後期形同虛設——強化成本隨等級成長，10 萬在關卡 20 是巨款、
   在關卡 150 連一次強化都不夠。

   所以分母取**遊戲當下報的成本**（panels.eval.resources.upgradesAffordable
   ＝身上最貴那件還能再強化幾次）。這個比值在任何階段都是同一個意思。

   ---- 實測動機 ----

   一場 20 小時的模擬送了 52,465 次 item.upgrade，遊戲回「資源不足」51,353 次（98%）。
   策略完全不看有沒有錢就一路送，於是資源永遠在見底邊緣，每一項投資都做不完整。 */
function evalStopLoss(state, policy) {
  var cfg = policy.stopLoss;
  if (!cfg) return null;

  var afford = pathVal(state, cfg.affordPath);
  var essence = Number(pathVal(state, cfg.essencePath));
  var lean = false, reasons = [];

  /* null＝身上沒有裝備可強化（開局那幾秒）。當成「不缺」而不是「缺」：
     缺的那一側會降級要求，開局就降級沒有意義。 */
  if (typeof afford === 'number' && isFinite(afford)) {
    var need = (typeof cfg.minUpgradesAffordable === 'number') ? cfg.minUpgradesAffordable : 3;
    if (afford < need) { lean = true; reasons.push('upgrade'); }
  }
  if (isFinite(essence)) {
    var needE = (typeof cfg.minEssence === 'number') ? cfg.minEssence : 0;
    if (essence < needE) { lean = true; reasons.push('essence'); }
  }

  return {
    lean: lean,
    reasons: reasons,
    /* 過渡模式下把 ROI 門檻放寬幾倍：只要出現「還可以」的詞條就停手去推關，
       不再追最佳解。倍率 >1 代表要求**更高**的增幅才動手（＝更少動手、更省資源）。 */
    gainMultiplier: lean ? ((typeof cfg.leanGainMultiplier === 'number') ? cfg.leanGainMultiplier : 4) : 1
  };
}

/* ============ 目標與缺口 ============

   策略原本寫的是「該做什麼」——一份靜態的詞條保留清單。問題是正確答案會隨關卡改變：
   關卡 100 不需要命中率，關卡 146 命中率是唯一解。任何固定清單必然在某個階段是錯的，
   而錯的時候不會有人發現，只會看到「AI 卡住了」。

   實測過的例子：怪物閃避在關卡 130 是 86.8%、關卡 150 是 103%，而命中公式是
   clamp(自身命中 − 對手閃避, 5%, 100%)。角色面板命中 100%、身上 65 條詞條一條命中率
   都沒有，於是有效命中率觸底 5%——13,718 次出手只中 551 次。策略完全不知道這件事，
   它以為自己物攻 91K 很強。

   改成宣告「要達成什麼」：每個 target 是一個可量測的目標值，直譯器每個決策點算出
   當前值與缺口，掛在 ctx.deficit 供規則使用。補到目標缺口自然歸零，優先序自己讓位，
   不需要有人去改清單。

   目標的度量方式刻意只做少數幾種 kind，不做運算式語言——策略是資料不是程式，
   能算的東西愈少愈好稽核。要新的度量就加一種 kind，並在這裡寫清楚它算什麼。 */

/* ---- 速率型目標的取樣 ----

   ratePerMin 量的是「一個累積計數器每分鐘增加多少」，例如野外擊殺數。
   它跟其他 kind 不一樣：單看一個瞬間的值沒有意義，必須有兩個時刻才算得出來，
   所以要在觀測時累積，不能等到決策點才現讀。

   為什麼需要這種度量：命中率、抗性、生存餘裕這些都是**原因**，而
   player_strategy.md 定義安全關卡用的是**結果**——「能在平均 3 秒內殺死一個敵人」。
   量結果的好處是它一次涵蓋所有原因：命中不足、傷害不足、抗性不足、被打斷，
   任何一項出問題都會反映在殺敵速度上，不必替每一個原因各寫一條規則。

   ⚠️ 計數器要挑對來源。這裡用的是遊戲的 LOOT_STATS：
     - 離線結算**不會**寫進 LOOT_STATS（js/save.js 的 applyOfflineProgress 不呼叫
       recordLootKill），所以離線那一段不會汙染速率
     - 但塔戰的 BOSS 會計入總數（js/tower.js），所以要指到 sources.field 那一桶，
       不要指到總數——否則爬塔會被誤算成「野外打得動」 */
function sampleRates(state, policy, memo) {
  var list = policy.targets || [];
  if (!list.length) return;
  var now = Number(state.gameTimeSec) || 0;
  if (!memo.rates) memo.rates = {};

  for (var i = 0; i < list.length; i++) {
    var t = list[i];
    if (!t || (t.kind !== 'ratePerMin' && t.kind !== 'windowAvg' && t.kind !== 'slopePerMin' && t.kind !== 'windowMin') || !t.id) continue;
    var isWindowed = (t.kind === 'windowAvg' || t.kind === 'slopePerMin' || t.kind === 'windowMin');
    /* 計數器的「桶」是遊戲第一次發生該事件才建的（例如 lootStats.sources.field 要等第一次
       野外擊殺），所以開局第一拍讀不到是正常的，不能算失效路徑。
       但欄位被改名時會永遠讀不到——所以寬限 counterGraceSec（預設 120 遊戲秒）之後
       仍然讀不到，才交給 pathVal 記成失效。 */
    var srcPath = isWindowed ? t.path : t.counter;
    var raw = peekPath(state, srcPath);
    if (raw === undefined && now >= (typeof t.counterGraceSec === 'number' ? t.counterGraceSec : 120)) {
      raw = pathVal(state, srcPath);
    }
    if (raw === null || raw === undefined) continue;   // 這一拍沒送這個面板，跳過不記
    var v = Number(raw);
    if (!isFinite(v)) continue;
    /* per：取樣值除以另一個即時值（例如 hp / hpMax）。分母是 0 或讀不到就整拍跳過——
       記成 0 會被當成「血量見底」，一個假訊號就把閘門關上。 */
    if (t.per) {
      var den = Number(peekPath(state, t.per));
      if (!isFinite(den) || den <= 0) continue;
      v = v / den;
    }
    /* skipAtOrBelow：不記錄 ≤ 這個值的樣本。生存壓力用它排除「已經死了」的那幾拍（hp＝0）：
       死亡本身已經有自己的處理（遊戲退 10 關、survivalFarm 的同關死亡計數），
       再讓那個 0 留在視窗裡 2 分鐘，等於同一次死亡被罰兩次。要量的是活著時被壓到多低。 */
    if (typeof t.skipAtOrBelow === 'number' && v <= t.skipAtOrBelow) continue;

    var r = memo.rates[t.id] || (memo.rates[t.id] = { pts: [] });
    var pts = r.pts;
    var last = pts.length ? pts[pts.length - 1] : null;

    /* 觀測與決策可能落在同一個遊戲時刻（決策點本身也是觀測時刻）。
       時間沒前進就只更新最後一點，不新增——否則視窗會被同時刻的重複點灌滿。 */
    if (last && now - last.t <= 0) { last.v = v; continue; }

    /* 計數器倒退＝被歸零（遊戲的統計「清理」會重建 LOOT_STATS）。
       不處理的話差分變負數，速率會憑空變成 0 以下，閘門就被一個假訊號關上。 */
    if (t.kind === 'ratePerMin' && last && v < last.v) { r.pts = pts = []; last = null; }

    /* 取樣中斷過就重新起算。

       ⚠️ 這一條是離線期間的必要防護。state.gameTimeSec 是含離線的遊戲時間
       （scripts/sim/engine.js 的 gameTimeSec 讀 vNowMs，而 offlineFor 會把它往前推），
       但離線收益不寫 LOOT_STATS。所以離線 16 小時之後那一拍是「時間過了 57,600 秒、
       擊殺 0 隻」——速率被算成 0 隻/分，閘門會在每天上線的頭五分鐘誤判成打不動並退關。
       中斷不是「打不動」，是「沒在看」，兩者要分開。 */
    var gap = (typeof t.maxGapSec === 'number') ? t.maxGapSec : windowSecOf(t);
    if (last && (now - last.t) >= gap) { r.pts = pts = []; }

    pts.push({ t: now, v: v });

    /* 只留視窗內的點，外加一個剛好在視窗起點之前的點當基準。
       pts[0] 是基準，pts[1] 一旦也出了視窗才丟得掉 pts[0]。 */
    var win = windowSecOf(t);
    /* 平均值不需要「視窗起點之前的基準點」，點一出視窗就丟。 */
    if (isWindowed) { while (pts.length > 1 && (now - pts[0].t) > win) pts.shift(); }
    else while (pts.length > 2 && (now - pts[1].t) >= win) pts.shift();
  }
}

function policyTargetById(policy, id) {
  var list = policy.targets || [];
  for (var i = 0; i < list.length; i++) if (list[i] && list[i].id === id) return list[i];
  return null;
}

function windowSecOf(t) {
  return (typeof t.windowSec === 'number' && t.windowSec > 0) ? t.windowSec : 300;
}

function evalTargets(state, policy, memo) {
  var out = {};
  /* 邊算邊掛上 ctx.deficit：目標的 when 可以引用**排在它前面**的目標結果
     （例如「缺魔（manaIncome 不達標）時才要求吸魔詞條」）。呼叫端算完後會再指派同一個物件。
     ctx 每個決策點整包重建，不先掛上的話 ctx.deficit 在這裡永遠是 undefined。 */
  if (state.ctx) state.ctx.deficit = out;
  var list = policy.targets || [];
  for (var i = 0; i < list.length; i++) {
    var t = list[i];
    if (!t || !t.id) continue;

    /* 目標可以有前提。用途是**排順序**，不是開關：真人的打法是
       「先在穩定關卡快速刷怪累積材料，穿上 Lv100 史詩／傳說之後才去洗寶石鑲嵌率；
       在那之前能洗到經驗加成就很好，升級速度差很多」。
       寶石鑲嵌率期望要 168 次洗煉才中一條，材料不夠時去追它等於把精華燒在
       最貴的那一項上，其他兩項也拿不到。

       前提不成立時回報 met＝已達標，讓缺口規則自動讓位給還沒達標的目標。 */
    if (t.when && !testCond(state, t.when)) {
      out[t.id] = { value: null, target: t.atLeast, cap: t.atMost, short: 0, over: 0, met: true, waiting: true };
      continue;
    }

    var value = null;

    if (t.kind === 'selfMinusEnemy') {
      /* 自身屬性減去對手的對應屬性，並套用遊戲的夾值（例如命中率下限 5%、上限 100%）。
         夾值必須套：不套的話「命中 100 − 閃避 103 = −3」會被當成缺口 98，
         但實際上再怎麼補到 100 之前都是 5%，缺口的大小會誤導優先序。 */
      /* ⚠️ 一定要先擋 null/undefined 再轉數字：Number(null) 是 0 不是 NaN。
         漏了這一步，還沒觀測到怪物時會被算成「閃避 0 ⇒ 命中 100% ⇒ 已達標」——
         一個假的達標，缺口規則整場都不會啟動，而且完全沒有徵兆。 */
      var selfRaw = pathVal(state, t.self);
      var enemyRaw = pathVal(state, t.enemy);
      var self = (selfRaw === null || selfRaw === undefined) ? NaN : Number(selfRaw);
      var enemy = (enemyRaw === null || enemyRaw === undefined) ? NaN : Number(enemyRaw);
      if (isFinite(self) && isFinite(enemy)) {
        value = self - enemy;
        if (typeof t.clampMin === 'number') value = Math.max(t.clampMin, value);
        if (typeof t.clampMax === 'number') value = Math.min(t.clampMax, value);
      }
    } else if (t.kind === 'value') {
      var v = Number(pathVal(state, t.path));
      if (isFinite(v)) value = v;
    } else if (t.kind === 'affixCount') {
      /* 身上（限定部位）已經有幾條這條詞條。

         為什麼需要這一種：player_strategy.md 對首飾的要求是「至少保證共 N 條
         寶石鑲嵌率／經驗加成／掉寶率」——那是**數量下限**，而保留清單
         （rerollOffTarget）只表達得出「這些可以留」，表達不出「這個要湊到 N 條」。
         實測後果：極限玩家 5 個 seed、15 件首飾，規格各 3 條，實際只出現
         寶石鑲嵌 1 條、經驗 4 條、掉寶 2 條——因為那三條合計只佔項鏈詞條池權重的
         3%（336 分之 10），保留清單裡有 18 項可接受，隨便中一項就停手。 */
      var acEquip = pathVal(state, t.equipment || 'panels.inv.equipment') || {};
      var acN = 0;
      for (var acK in acEquip) {
        var acIt = acEquip[acK];
        if (!acIt || !acIt.affixes) continue;
        /* slots 同時接受裝備欄位鍵（ring2）與遊戲的部位鍵（ring）——
           兩套鍵在戒指與副手上不一致，只認一套就會漏掉一格。 */
        if (t.slots && t.slots.indexOf(acK) < 0 && t.slots.indexOf(acIt.slot) < 0) continue;
        for (var acA = 0; acA < acIt.affixes.length; acA++) {
          if (acIt.affixes[acA] && acIt.affixes[acA].key === t.affixKey) acN++;
        }
      }
      value = acN;
    } else if (t.kind === 'windowAvg') {
      /* 某個即時值在最近一段視窗內的平均。用途是「戰場存活敵人數／容量」這種會上下跳的量：
         單一瞬間的值有雜訊（剛清完一波與剛出一波差很多），要看的是持續堆在高位。
         視窗沒攢到 minSpanSec（預設一半）就回 null＝unknown，不下判斷。 */
      var wr = memo.rates && memo.rates[t.id];
      var wp = wr && wr.pts;
      if (wp && wp.length >= 2) {
        var wspan = wp[wp.length - 1].t - wp[0].t;
        var wmin = (typeof t.minSpanSec === 'number') ? t.minSpanSec : windowSecOf(t) / 2;
        if (wspan >= wmin) {
          var wsum = 0;
          for (var wi = 0; wi < wp.length; wi++) wsum += wp[wi].v;
          value = wsum / wp.length;
        }
      }
    } else if (t.kind === 'windowMin') {
      /* 某個即時值在最近一段視窗內的最低點。用途是「生存壓力」：hp / hpMax（per）的最低點。

         為什麼量血量而不是場上存活數：場上怪多本身不危險，危險的是它讓你掉血。
         冰原的小怪每波平均約 5.5 隻、不分關卡，打怪速度在健康狀態下也追不上出怪，
         場上必然堆滿；第 1 關的怪每下只打 1 點，場上 100 隻也不會死。
         用存活數（舊的 fieldCap／fieldTrend）當閘門，會在那裡把角色永遠鎖在第 1 關
         （docs/SIM_HARNESS.md「這個機制自己踩過的三個坑」）。
         為什麼是最低點而不是平均：危險是那一下掉到多低，平均會被回滿的時間稀釋。
         視窗沒攢到 minSpanSec（預設一半）就回 null＝unknown。 */
      var nr = memo.rates && memo.rates[t.id];
      var np = nr && nr.pts;
      if (np && np.length >= 2) {
        var nspan = np[np.length - 1].t - np[0].t;
        var nmin = (typeof t.minSpanSec === 'number') ? t.minSpanSec : windowSecOf(t) / 2;
        if (nspan >= nmin) {
          var nlo = Infinity;
          for (var ni = 0; ni < np.length; ni++) if (np[ni].v < nlo) nlo = np[ni].v;
          value = nlo;
        }
      }
    } else if (t.kind === 'slopePerMin') {
      /* 某個即時值在視窗內的趨勢（最小平方法斜率，單位：每分鐘變化多少）。

         為什麼不是「視窗尾減視窗頭」：兩端各只有一個點，一波怪剛好在視窗頭或尾出現就會
         把斜率拉歪；最小平方法用視窗內全部的點，單一尖峰影響有限。
         為什麼要看趨勢而不只看高低：場上敵人從 5 隻 1 分鐘內長到 10 隻，照這個勢頭必然掛不住，
         不必等它堆到上限才反應；但 5 分鐘才從 5 長到 10 是緩慢爬升，還撐得住。
         視窗沒攢到 minSpanSec（預設一半）就回 null＝unknown。 */
      var sr = memo.rates && memo.rates[t.id];
      var sp = sr && sr.pts;
      if (sp && sp.length >= 3) {
        var sspan = sp[sp.length - 1].t - sp[0].t;
        var smin = (typeof t.minSpanSec === 'number') ? t.minSpanSec : windowSecOf(t) / 2;
        if (sspan >= smin) {
          var mt = 0, mv = 0, si;
          for (si = 0; si < sp.length; si++) { mt += sp[si].t; mv += sp[si].v; }
          mt /= sp.length; mv /= sp.length;
          var sxy = 0, sxx = 0;
          for (si = 0; si < sp.length; si++) { sxy += (sp[si].t - mt) * (sp[si].v - mv); sxx += (sp[si].t - mt) * (sp[si].t - mt); }
          value = sxx > 0 ? (sxy / sxx) * 60 : 0;
        }
      }
    } else if (t.kind === 'ratePerMin') {
      /* 取樣點由 sampleRates 累積，這裡只做差分。
         視窗還沒攢夠就回 null（＝unknown）：資料不足時不要下判斷，
         「還不知道」跟「已達標」與「沒達標」是三件不同的事。 */
      var rr = memo.rates && memo.rates[t.id];
      var pts = rr && rr.pts;
      if (pts && pts.length >= 2) {
        var a = pts[0], b = pts[pts.length - 1];
        var span = b.t - a.t;
        /* 預設要求視窗攢到一半才給值。太短的視窗在殺敵這種離散事件上雜訊很大：
           3 秒殺一隻的關卡，隨便一個 10 秒的空窗都會被算成 0 隻/分。 */
        var minSpan = (typeof t.minSpanSec === 'number') ? t.minSpanSec : windowSecOf(t) / 2;
        if (span > 0 && span >= minSpan) value = (b.v - a.v) / span * 60;
      }
    }

    if (value === null) {
      out[t.id] = { value: null, target: t.atLeast, cap: t.atMost, short: 0, over: 0, met: true, unknown: true };
      continue;
    }
    /* ---- 目標可以是下限、上限，或兩者 ----

       atLeast 是「至少要到這個值」（命中率、詞條條數）。
       atMost 是「不可以超過這個值」，加進來是為了表達**死亡率**這種目標——
       它天生是上限，用 atLeast 表達不出來。

       實測動機：Codex 的獨立驗證抓到 seed 20260903 退步，逐 2 小時的曲線顯示
       ROI 策略 20 小時死了 **1,137 次**，而對照組只有 49 次（23 倍）。
       角色一直站在打不動的關卡重複送死，於是撿不到裝備、也跨不過裝等斷點——
       諷刺的是那正是這個機制原本要修的東西。
       當時沒有任何一道閘門在量「我是不是一直在死」。 */
    var hasMin = (typeof t.atLeast === 'number');
    var hasMax = (typeof t.atMost === 'number');
    var short = hasMin ? Math.max(0, t.atLeast - value) : 0;
    var over = hasMax ? Math.max(0, value - t.atMost) : 0;
    out[t.id] = {
      value: value,
      target: hasMin ? t.atLeast : null,
      cap: hasMax ? t.atMost : null,
      short: short,
      over: over,
      met: short <= 0 && over <= 0,
      unknown: false
    };
  }
  return out;
}

/* 高頻觀測的進入點。不回傳指令——觀測不是操作，玩家看戰鬥不算按按鈕。
   驅動端每 observeEverySec 呼叫一次，與 decide 的頻率無關。 */
function observe(state, policy, memo) {
  sampleRates(state, policy, memo);
  observeCombat(state, policy, memo);
  observeStageDeaths(state, policy, memo);
}

/* ============ 符文計畫（player_strategy.md §5 最佳符文策略） ============

   鑲嵌與合成放在同一個函式、共用同一份庫存快照。分成兩條規則的話，
   第二條看到的是還沒扣掉剛鑲出去那幾顆的庫存，合成就會送出必定被拒的指令。

   所有「遊戲規則」都由面板提供（panels.rune）：孔數、哪些真言適用哪件裝備、
   合成需要幾顆、合成上限階——策略不自己抄一份。 */

/* 這件裝備是否已經有成形的真言。遊戲一件裝備只會啟動符文數最多的那一組，
   所以已成形就不必再在別的孔位湊第二組（湊出來也不會生效）。 */
function runeActiveWord(slots, words, fitsSet) {
  for (var wi = 0; wi < words.length; wi++) {
    var w = words[wi];
    if (!fitsSet[w.id]) continue;
    var n = w.runes.length;
    for (var st = 0; st + n <= slots.length; st++) {
      var ok = true;
      for (var k = 0; k < n; k++) if (slots[st + k] !== w.runes[k]) { ok = false; break; }
      if (ok) return w;
    }
  }
  return null;
}

function planRunes(state, cfg, ruleId) {
  var out = [];
  var view = pathVal(state, cfg.view);
  var stock0 = pathVal(state, cfg.runes) || {};
  var equipment = pathVal(state, cfg.equipment) || {};
  if (!view || !view.words) return out;

  var stock = {};
  for (var rk in stock0) stock[rk] = Number(stock0[rk]) || 0;
  var tiers = view.tiers || {};

  /* 真言排序：階數高的先試；同階符文多的先（長真言需要孔，先佔）。 */
  var words = view.words.slice().sort(function (a, b) {
    return (b.tier - a.tier) || (b.runes.length - a.runes.length) || (a.id < b.id ? -1 : 1);
  });

  /* 裝備排序：孔數多的先（長真言只有孔多的裝備放得下），同孔數依部位鍵穩定排序。 */
  var keys = Object.keys(view.equip || {}).sort(function (a, b) {
    return (view.equip[b].cap - view.equip[a].cap) || (a < b ? -1 : 1);
  });

  /* 庫存裡階數最高、且還有貨的符文。 */
  function topRune(allow) {
    var best = null;
    for (var id in stock) {
      if (stock[id] > 0 && (!allow || allow(id)) && (best === null || (tiers[id] || 0) > (tiers[best] || 0))) best = id;
    }
    return best;
  }

  var sockets = 0, maxSockets = (typeof cfg.maxSocketsPerDecision === 'number') ? cfg.maxSocketsPerDecision : 24;

  /* ---- 指定優先的真言（cfg.preferWords，使用者 2026-12-06）----
     「以可以拼出符文真言為優先，尤其是項鏈戒指，都有增加掉落率或金幣掉落的符文真言」。
     清單依序是優先度；只對 fits 裡有它、孔數放得下的裝備生效（實際上就是首飾）。
     ① 湊得齊就拼，擋在位置上的符文用 rune.erase 抹掉（符文退回庫存，花碎片與附魔精華）；
        已成形的若是清單裡較後面的，湊得齊前面的也會換。
     ② 湊不齊時把那幾格留給清單裡最短的那組：手上有的先鑲在對應位置，其餘留空，
        不塞雜符文也不放清單外的真言——實測 seed 371734464 三件傳說首飾第 1 孔被當時
        最高階的符文佔掉，庫存 7 顆微光、7 顆風語卻整場拼不出拾荒者（策略原本從不抹除）。
     抹除受 cfg.erase 的保留量限制：附魔精華洗詞條也要用，見底時不拆。 */
  var prefer = cfg.preferWords || [];
  var prefRank = {};
  for (var pi = 0; pi < prefer.length; pi++) prefRank[prefer[pi]] = pi;
  var wordById = {};
  for (var wbi = 0; wbi < view.words.length; wbi++) wordById[view.words[wbi].id] = view.words[wbi];
  var eraseCfg = cfg.erase || null;
  var res = eraseCfg ? (pathVal(state, eraseCfg.resources || 'view') || {}) : null;
  var budget = res ? {
    gold: (Number(res.gold) || 0) - (Number(eraseCfg.keepGold) || 0),
    scrap: (Number(res.scrap) || 0) - (Number(eraseCfg.keepScrap) || 0),
    essence: (Number(res.essence) || 0) - (Number(eraseCfg.keepEssence) || 0)
  } : null;
  var erases = 0, maxErases = eraseCfg && typeof eraseCfg.maxPerDecision === 'number' ? eraseCfg.maxPerDecision : 6;
  /* 清單裡的真言用到的符文：補空孔時庫存剩這麼多以下就不拿去當雜符文。 */
  var prefRuneKeep = (typeof cfg.preferRuneKeep === 'number') ? cfg.preferRuneKeep : 3;
  var prefRunes = {};
  for (var pri = 0; pri < prefer.length; pri++) {
    var pw = wordById[prefer[pri]];
    for (var prr = 0; pw && prr < pw.runes.length; prr++) prefRunes[pw.runes[prr]] = true;
  }

  /* 兩輪：第一輪所有裝備只處理真言，第二輪才補滿。
     補滿若跟真言在同一件裝備的迴圈裡做，排在前面的裝備會把後面那件湊真言要用的符文吃光
     （規格是「真言優先」，優先的對象是整身裝備，不是單件）。 */
  var work = [];
  for (var wk = 0; wk < keys.length; wk++) {
    var wInfo = view.equip[keys[wk]], wItem = equipment[keys[wk]];
    if (!wItem || !wItem.id || !(wInfo.cap > 0)) continue;
    work.push({ item: wItem, info: wInfo, slots: wInfo.slots.slice(), hold: {} });
  }

  /* 在 st 起拼 w：要抹掉哪幾孔、要鑲哪幾孔；庫存（含抹除退回的）與抹除費用都過得去才回傳。 */
  function planWordAt(slots, info, w, st) {
    var n = w.runes.length, conflicts = [], fills = [], need = {}, back = {}, cost = { gold: 0, scrap: 0, essence: 0 };
    for (var k = 0; k < n; k++) {
      var cur = slots[st + k], want = w.runes[k];
      if (cur === want) continue;
      if (cur !== null) {
        var ec = info.erase && info.erase[st + k];
        if (!ec || !budget) return null;
        conflicts.push(st + k);
        back[cur] = (back[cur] || 0) + 1;
        cost.gold += ec.gold || 0; cost.scrap += ec.scrap || 0; cost.essence += ec.essence || 0;
      }
      fills.push(st + k);
      need[want] = (need[want] || 0) + 1;
    }
    if (!fills.length) return null;
    for (var nr in need) if ((stock[nr] || 0) + (back[nr] || 0) < need[nr]) return null;
    if (conflicts.length) {
      if (erases + conflicts.length > maxErases) return null;
      if (cost.gold > budget.gold || cost.scrap > budget.scrap || cost.essence > budget.essence) return null;
    }
    return { word: w, start: st, conflicts: conflicts, fills: fills, cost: cost };
  }

  function applyPlan(wo, p) {
    for (var ci = 0; ci < p.conflicts.length; ci++) {
      var idx = p.conflicts[ci];
      stock[wo.slots[idx]] = (stock[wo.slots[idx]] || 0) + 1;   // 抹除的符文退回庫存
      wo.slots[idx] = null;
      erases++;
      out.push({ name: 'rune.erase', args: { itemId: wo.item.id, index: idx }, ruleId: ruleId });
    }
    if (p.conflicts.length) {
      budget.gold -= p.cost.gold; budget.scrap -= p.cost.scrap; budget.essence -= p.cost.essence;
    }
    for (var fi2 = 0; fi2 < p.fills.length; fi2++) {
      var at = p.fills[fi2], rid = p.word.runes[at - p.start];
      stock[rid]--;
      wo.slots[at] = rid;
      sockets++;
      out.push({ name: 'rune.socket', args: { itemId: wo.item.id, runeId: rid, index: at }, ruleId: ruleId });
    }
  }

  for (var ki = 0; ki < work.length && sockets < maxSockets; ki++) {
    var wo = work[ki], info = wo.info, slots = wo.slots;
    var fitsSet = {};
    for (var fi = 0; fi < info.fits.length; fi++) fitsSet[info.fits[fi]] = true;
    var active = runeActiveWord(slots, words, fitsSet);

    /* 規則 0：清單裡的真言。 */
    var activeRank = (active && prefRank[active.id] !== undefined) ? prefRank[active.id] : Infinity;
    var prefFit = [];
    for (var pfi = 0; pfi < prefer.length && pfi < activeRank; pfi++) {
      var pwd = wordById[prefer[pfi]];
      if (pwd && fitsSet[pwd.id] && pwd.runes.length <= info.cap) prefFit.push(pwd);
    }
    if (prefFit.length) {
      var best = null;
      for (var pfj = 0; pfj < prefFit.length && !best; pfj++) {
        for (var pst = 0; pst + prefFit[pfj].runes.length <= slots.length; pst++) {
          var cand = planWordAt(slots, info, prefFit[pfj], pst);
          if (cand && (!best || cand.conflicts.length < best.conflicts.length)) best = cand;
        }
      }
      if (best && sockets + best.fills.length <= maxSockets) { applyPlan(wo, best); continue; }
      if (activeRank !== Infinity) continue;          // 已有清單裡的真言，湊不齊更好的就維持
      if (!active) {
        /* 湊不齊：留位給最短的那組（清單同長取前面的），手上有的先鑲在對應位置。 */
        var shortest = prefFit[0];
        for (var sfi = 1; sfi < prefFit.length; sfi++) if (prefFit[sfi].runes.length < shortest.runes.length) shortest = prefFit[sfi];
        for (var hk = 0; hk < shortest.runes.length; hk++) {
          wo.hold[hk] = true;
          var hr = shortest.runes[hk];
          if (slots[hk] === null && (stock[hr] || 0) > 0 && sockets < maxSockets) {
            stock[hr]--;
            slots[hk] = hr;
            sockets++;
            out.push({ name: 'rune.socket', args: { itemId: wo.item.id, runeId: hr, index: hk }, ruleId: ruleId });
          }
        }
        continue;
      }
    }

    /* 規則 1：真言優先（已有成形真言就跳過）。 */
    if (!active) {
      var picked = null;
      for (var wi = 0; wi < words.length && !picked; wi++) {
        var w = words[wi];
        if (!fitsSet[w.id]) continue;
        var n = w.runes.length;
        for (var st = 0; st + n <= slots.length && !picked; st++) {
          var need = {}, ok = true, empties = 0;
          for (var k = 0; k < n; k++) {
            var cur = slots[st + k];
            if (cur === null) { need[w.runes[k]] = (need[w.runes[k]] || 0) + 1; empties++; }
            else if (cur !== w.runes[k]) { ok = false; break; }
          }
          if (!ok || empties === 0) continue;
          for (var nr in need) if ((stock[nr] || 0) < need[nr]) { ok = false; break; }
          if (ok) picked = { word: w, start: st };
        }
      }
      if (picked) {
        for (var pk = 0; pk < picked.word.runes.length; pk++) {
          if (slots[picked.start + pk] !== null) continue;
          var rid = picked.word.runes[pk];
          stock[rid]--;
          slots[picked.start + pk] = rid;
          sockets++;
          out.push({ name: 'rune.socket', args: { itemId: wo.item.id, runeId: rid, index: picked.start + pk }, ruleId: ruleId });
        }
      }
    }

  }

  /* 規則 2：其餘空孔補滿庫存最高階的符文（真言都放完之後）。留給清單真言的孔不補；
     清單真言要用的符文庫存剩 preferRuneKeep 顆以下時也不拿來補。 */
  for (var fk = 0; fk < work.length && sockets < maxSockets; fk++) {
    for (var si = 0; si < work[fk].slots.length && sockets < maxSockets; si++) {
      if (work[fk].slots[si] !== null || work[fk].hold[si]) continue;
      var top = topRune(function (id) { return !prefRunes[id] || stock[id] > prefRuneKeep; });
      if (top === null) break;
      stock[top]--;
      work[fk].slots[si] = top;
      sockets++;
      out.push({ name: 'rune.socket', args: { itemId: work[fk].item.id, runeId: top, index: si }, ruleId: ruleId });
    }
  }

  /* 合成：階數 < 上限、且合成後仍留有保留量。先扣掉上面鑲出去的才算。 */
  var comp = view.compose || {};
  var per = comp.count || 3;
  var keep = (typeof cfg.keepAfterCompose === 'number') ? cfg.keepAfterCompose : 5;
  var maxCompose = (typeof cfg.maxComposePerDecision === 'number') ? cfg.maxComposePerDecision : 20;
  var ids = Object.keys(stock).sort(function (a, b) { return (tiers[a] || 0) - (tiers[b] || 0); });
  var composed = 0;
  for (var ci = 0; ci < ids.length && composed < maxCompose; ci++) {
    var cid = ids[ci];
    var t = tiers[cid] || 0;
    if (!(t > 0) || t >= (comp.maxTier || 0)) continue;
    var times = Math.floor((stock[cid] - keep) / per);
    for (var tm = 0; tm < times && composed < maxCompose; tm++) {
      out.push({ name: cfg.composeCmd || 'rune.compose', args: { runeId: cid }, ruleId: ruleId });
      composed++;
    }
  }
  return out;
}

/* ============ 技能計畫（player_strategy.md §4 最佳技能進化策略） ============

   技能是金幣升級制（沒有技能點）：每個群組 7 階、每階最多 Lv.10，費用逐級 ×1.5；
   7 階全滿才開放第 8 階「超神進化」三選一。所有費用、解鎖、開放條件都由遊戲算好放在
   panels.skill，策略不抄公式。 */

/* 種子化亂數（mulberry32）。策略層禁用 Math.random，組合要能由 seed 重現。 */
function mulberry32(a) {
  return function () {
    a = (a + 0x6D2B79F5) | 0;
    var t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function seededShuffle(list, rng) {
  var a = list.slice();
  for (var i = a.length - 1; i > 0; i--) {
    var j = Math.floor(rng() * (i + 1));
    var tmp = a[i]; a[i] = a[j]; a[j] = tmp;
  }
  return a;
}

/* 技能組合：整組同一類別（全物理或全魔法）；魔法再集中在少數元素系。
   「每次模擬隨機挑選」——由 seed 決定，同 seed 必得同組合。
   魔法時各元素輪流排進優先序，這樣裝配欄只有 4 格時也是兩個元素各 2 個。 */
function buildSkillComposition(P, cfg, seed) {
  var rng = mulberry32((seed ^ 0x51ab7) >>> 0);
  rng(); rng();                                      // 前幾個值相關性高，丟掉
  var phys = [], byElem = {};
  var ids = Object.keys(P.groups).sort();
  for (var i = 0; i < ids.length; i++) {
    var g = P.groups[ids[i]];
    if (g.passive) continue;                         // 被動群組是生存補位用，不當主力
    if (g.kind === 'phys') phys.push(ids[i]);
    else { (byElem[g.elem] = byElem[g.elem] || []).push(ids[i]); }
  }
  var magicChance = (typeof cfg.magicChance === 'number') ? cfg.magicChance : 0.5;
  var mode = (cfg.mode === 'phys' || cfg.mode === 'magic') ? cfg.mode : (rng() < magicChance ? 'magic' : 'phys');
  /* 備用成員：同類別、不在主力組合內的群組，依「第 1 階開放等級」由低到高。
     群組的開放等級從 1 到 700 級不等（雷系 300、冰系 450、風系 600），
     主力組合在前期多半還沒開放；沒有備用成員的話裝配欄會是空的，角色只剩普攻。 */
  function byOpenLevel(list) {
    return list.slice().sort(function (a, b) {
      var la = P.groups[a].tiers[0].unlockLv || 0, lb = P.groups[b].tiers[0].unlockLv || 0;
      return (la - lb) || (a < b ? -1 : 1);
    });
  }
  /* 必選群組（cfg.required）：不管組合是哪一類，都要排在最前面——欄位有限時它先拿到位置。
     例：飛刀是物理系，初期上手最順，所以一律先裝；其餘依組合隨機。
     面板上不存在或是被動群組的名字直接略過（不會因為改名而讓整份組合壞掉）。 */
  var required = [];
  var reqList = cfg.required || [];
  for (var rqi = 0; rqi < reqList.length; rqi++) {
    var rg = P.groups[reqList[rqi]];
    if (rg && !rg.passive && required.indexOf(reqList[rqi]) < 0) required.push(reqList[rqi]);
  }
  function withRequired(list) {
    var rest = list.filter(function (id) { return required.indexOf(id) < 0; });
    return required.concat(rest);
  }
  if (mode === 'phys') {
    return { mode: 'phys', elems: [], comp: withRequired(seededShuffle(phys, rng)), fallback: [] };
  }
  var pool = [];
  var wanted = cfg.elemPool || Object.keys(byElem).sort();
  for (var w = 0; w < wanted.length; w++) if (byElem[wanted[w]] && byElem[wanted[w]].length) pool.push(wanted[w]);
  var elems = seededShuffle(pool, rng).slice(0, cfg.elemCount || 2);
  var lists = [];
  for (var e = 0; e < elems.length; e++) lists.push(seededShuffle(byElem[elems[e]], rng));
  var comp = [];
  for (var round = 0; ; round++) {
    var added = false;
    for (var l = 0; l < lists.length; l++) if (round < lists[l].length) { comp.push(lists[l][round]); added = true; }
    if (!added) break;
  }
  var rest = [];
  for (var ek in byElem) for (var ri2 = 0; ri2 < byElem[ek].length; ri2++) {
    if (comp.indexOf(byElem[ek][ri2]) < 0) rest.push(byElem[ek][ri2]);
  }
  /* 魔法組合裡的必選群組是物理系：排最前面，其餘照元素輪流。 */
  return { mode: 'magic', elems: elems, comp: withRequired(comp), fallback: byOpenLevel(withRequired(rest).filter(function (id) { return required.indexOf(id) < 0; })) };
}

/* 每個決策點更新技能情境：組合只在第一次看得到技能面板時決定一次，之後不變。 */
function updateSkillContext(state, policy, memo) {
  var cfg = policy.skills;
  if (!cfg) return;
  if (!state.ctx) state.ctx = {};
  /* 面板只在組合還沒決定時才讀：決定之後這裡用不到它，而技能面板每建一次約 1.7ms。
     先前每個決策點都讀，面板按需建立就被迫每 5 秒建一次。 */
  if (!memo.skill) {
    var P = pathVal(state, cfg.panel || 'panels.skill');
    if (P && P.groups) {
      memo.skill = buildSkillComposition(P, cfg, Number(state.seed) || 0);
      memo.skill.lastUltSwitchAt = -1e12;
    }
  }
  var S = memo.skill;
  /* 主力技能存錢中（planSkills 算的，見 skillSavePlan）：強化規則看到就先停手。 */
  state.ctx.skillSave = (memo.skillSave && memo.skillSave.cost) || 0;
  if (!S) return;
  state.ctx.skillMode = S.mode;
  /* 沒選到的元素要明確是 false：條件寫成 ['ctx.elem_fire','truthy']，
     欄位不存在會被記成「失效路徑」，而它其實是正常的「沒選這個元素」。 */
  var allElems = ['fire', 'lightning', 'ice', 'wind', 'earth'];
  for (var ei = 0; ei < allElems.length; ei++) state.ctx['elem_' + allElems[ei]] = false;
  for (var i = 0; i < S.elems.length; i++) state.ctx['elem_' + S.elems[i]] = true;
}

/* 目前使用中的是不是第 1 套之外的裝備組。
   離開第 1 套時，針對「使用中裝備」的規則（換裝、強化、洗煉、鑲寶石、符文）要暫停：
   不然資源會灌進第 2、3 套，違反「資源先全給第 1 套」（player_strategy.md §7）。 */
function updateSetContext(state, policy, memo) {
  var sets = policy.equipSets || {};
  if (!state.ctx) state.ctx = {};
  /* 只讀 active 一個欄位，不讀整個面板物件：完整的 equipSets 要評估三套裝備（後期約 8.7ms），
     而這裡每個決策點都會走到。面板按需建立時，active 由便宜的 lite 版提供。
     沒有這個面板的策略也會走到這裡，缺值是正常的（P 為 null 時 active 為 undefined，行為同前）。 */
  var activeNow = peekPath(state, (sets.panel || 'panels.equipSets') + '.active');
  var P = (activeNow === undefined) ? null : { active: activeNow };
  state.ctx.setAway = !!(policy.equipSets && P && P.active !== undefined && P.active !== (sets.home || 0));
  /* awayNow：面板上使用中的真的是第 2／3 套。與 setAway 不同：setAway 在「這一輪剛下了切換指令」時
     也會被設成 true（為了擋住針對舊面板的規則），而 awayNow 只反映面板當下的事實。
     awayOnly 規則要的是前者的反面——必須真的穿在身上，才解析得到那套的物件。 */
  state.ctx.awayNow = state.ctx.setAway;
  state.ctx.switchedThisTick = false;
  /* 上一個決策點為了強化而切到另一套，這一輪那套是使用中的：強化規則可以跑。
     （item.upgrade 只解析得到「背包＋使用中那套」的物件，所以要強化第 2 套，它必須先是使用中的。） */
  var sw = memo && memo.setSwitch;
  state.ctx.investing = !!(sw && sw.pending !== null && sw.pending !== undefined && P && P.active === sw.pending);
}

/* 強化另一套的那一輪，允許跑的規則（只放強化，不放換裝／洗煉／寶石／符文）。 */
function investAllows(r, policy, state) {
  if (!policy.equipSets || !state.ctx || !state.ctx.investing) return false;
  return (policy.equipSets.investAllow || []).indexOf(r.id) >= 0;
}

/* awayOnly 規則：只在「真的穿著第 2／3 套」時才跑，而且不受 awayBlock 擋。
   用途是第 2、3 套的便宜維護（低階寶石、強化到 +10）：item.upgrade／gem.socket 只解析得到
   「背包＋使用中那套」，所以要維護它們就得趁它們被穿著的時候做——野外幾乎隨時有菁英，第 3 套常常穿很久。 */
function awayOnlyBlocked(r, state) {
  if (!r.awayOnly) return false;
  var c = state.ctx || {};
  return !(c.awayNow && !c.switchedThisTick);
}

function setAwayBlocks(r, policy, state) {
  if (r.awayOnly) return false;
  if (!policy.equipSets || !state.ctx || !state.ctx.setAway) return false;
  if (investAllows(r, policy, state)) return false;
  if (r.equipSetBuild || r.equipSetSwitch) return false;          // 這兩條自己指定套別，不受影響
  var pre = policy.equipSets.awayBlock || [];
  for (var i = 0; i < pre.length; i++) if (String(r.cmd || '').indexOf(pre[i]) === 0) return true;
  return false;
}

/* 目前的情境：封魔塔進行中＝tower；野外 BOSS 卡關（失敗 ≥2 次）＝boss；其餘＝farm。
   菁英關歸 farm：超神進化切換要付上千萬金幣，只值得為持續性的情境切換。 */
function skillSituation(state, cfg) {
  var tower = pathVal(state, cfg.towerActive || 'panels.tower.tower.active');
  if (tower) return 'tower';
  var c = state.ctx || {};
  if (c.blockMode === 'boss' && (c.fails || 0) >= 2) return 'boss';
  return 'farm';
}

function gearCoverageOk(state, g) {
  if (!g) return true;
  var rar = pathVal(state, g.equippedRarities) || {};
  var total = 0, meet = 0;
  for (var k in rar) {
    var v = Number(rar[k]);
    if (!(v >= 0)) continue;
    total++;
    if (v >= (g.minRarity || 0)) meet++;
  }
  return total > 0 && (meet / total) >= (typeof g.coverage === 'number' ? g.coverage : 1);
}

/* ============ 強化門檻（使用者 2026-12-08 定案，寫死，所有策略都適用）============

   高強化等級成功率很低、失敗還要賠一半材料，沒有成功率加成時只是在燒錢與碎片。
   依目標等級看「使用中那一套身上有幾條強化成功率詞條」（enhanceSuccess）：
     +1～+19 不需要；+20～+29 要 1 條；+30～+39 要 2 條；+40 以上要 3 條。
   取代 11-29 的舊門檻（+15 起 1 條、+31 起總加成 > 200%）。
   「身上」指使用中那一套（item.upgrade 也只解析得到使用中那套）。
   寫死而不是放進策略 JSON：這是遊戲經濟的硬事實，不是哪一種玩家的偏好，不該被某份策略漏掉。 */
var ENHANCE_GATE_TIERS = [[40, 3], [30, 2], [20, 1]];   // [目標等級 ≥, 需要條數]，由高往低比
var ENHANCE_SUCCESS_KEY = 'enhanceSuccess';
function enhanceGateInfo(state, equipment) {
  var n = 0;
  for (var k in equipment) {
    var it = equipment[k];
    if (!it || !it.affixes) continue;
    for (var i = 0; i < it.affixes.length; i++) if (it.affixes[i] && it.affixes[i].key === ENHANCE_SUCCESS_KEY) n++;
  }
  var total = Number(pathVal(state, 'panels.header.stats.' + ENHANCE_SUCCESS_KEY)) || 0;
  /* 強化備用首飾：強化當下會換上（見 enhanceSwapPlan），條數以換穿後計 */
  var sw = enhanceSwapPlan(state);
  if (sw && sw.n > n) n = sw.n;
  return { affixes: n, total: total };
}
/* ============ 強化目標：跟「品質＋太古條數」正相關（player_strategy.md §11.1）============

   使用者校正：1 太古的史詩只強化到 +12、2 太古 +18、3 太古以上 +20 以上（這筆投資值得）；傳說至少 +20；
   全身每一件都要強化，不得有 +0。targets 是策略資料：{ 品質: [太古 0, 1, 2, 3…條對應的目標等級] }，
   太古數超過清單長度時取最後一格；品質比清單裡最高的還高就用最高那一列；比最低那一列還低回傳 null（交給舊的品質上限表）。 */
function enhanceTargetFor(item, targets) {
  if (!targets || !item) return null;
  var rar = Number(item.rarity) || 0;
  var keys = Object.keys(targets).map(Number).sort(function (a, c) { return a - c; });
  if (!keys.length || rar < keys[0]) return null;
  var row = null;
  for (var i = 0; i < keys.length; i++) if (rar >= keys[i]) row = targets[String(keys[i])];
  if (!row || !row.length) return null;
  var anc = 0;
  for (var j = 0; item.affixes && j < item.affixes.length; j++) if (item.affixes[j] && item.affixes[j].ancient) anc++;
  return row[Math.min(anc, row.length - 1)];
}

function enhanceGateOk(info, currentUpgrade) {
  var target = (Number(currentUpgrade) || 0) + 1;
  for (var i = 0; i < ENHANCE_GATE_TIERS.length; i++) {
    if (target >= ENHANCE_GATE_TIERS[i][0]) return info.affixes >= ENHANCE_GATE_TIERS[i][1];
  }
  return true;
}

/* 這個群組離「7 階全滿＝可進超神進化」還差幾級。 */
function skillRemaining(grp) {
  var n = 0;
  for (var i = 0; i < grp.tiers.length; i++) n += (10 - grp.tiers[i].lv);
  return n;
}

/* ============ 技能存錢（使用者 2026-11-29；2026-12-06 起看裝配群組裡最便宜的下一級）============

   主力技能的下一級動輒幾百萬金幣（飛刀第 4 階滿級約 770 萬、神速飛刀起價 300 萬），而強化規則每 15 秒
   就把手上的金幣花掉，技能規則每 60 秒才分到零頭——實測 96 小時賺了 18.7 億，結束時只剩 39 萬，
   飛刀永遠升不上去。所以：主力技能的下一級**在合理時間內存得到**時，先存錢，強化暫停（ctx.skillSave）。

   「合理時間」＝依最近 cfg.save.windowMin 分鐘的金幣收入，windowMin 分鐘內存得到。存不到（收入太低、
   或下一級太貴）就不存，強化照常——錢花在哪要看划不划算，不是一律讓給技能。
   同一筆存超過 2 倍窗口還沒存到（錢被別的規則花掉，例如背包、熔爐、商人），就放棄一個窗口再試，
   不會無限期卡住強化。cost＝null 表示主力這一輪沒有要存的（已滿、卡等級門檻、沒有技能點）。 */
function skillSavePlan(state, cfg, memo, cost, gold) {
  var sv = cfg.save;
  if (!sv) { memo.skillSave = null; return; }
  var now = Number(state.gameTimeSec) || 0;
  var win = ((typeof sv.windowMin === 'number') ? sv.windowMin : 30) * 60;
  var cum = Number(pathVal(state, sv.goldEarned || 'panels.battle.lootStats.gold')) || 0;
  var h = memo.goldHist || (memo.goldHist = []);
  h.push([now, cum]);
  while (h.length > 2 && h[1][0] <= now - win) h.shift();
  var span = now - h[0][0];
  var rate = span > 0 ? Math.max(0, (cum - h[0][1]) / span) : 0;        // 每遊戲秒的金幣收入
  var cur = memo.skillSave;
  if (cost === null || !(cost > gold) || now < (memo.skillSaveCooldown || 0)) { memo.skillSave = null; return; }
  if (span < win / 2 || (cost - gold) > rate * win) { memo.skillSave = null; return; }   // 收入還量不準，或窗口內存不到
  if (cur && cur.cost === cost && (now - cur.since) > 2 * win) {
    memo.skillSave = null; memo.skillSaveCooldown = now + win;          // 存太久沒存到：讓強化跑一個窗口
    return;
  }
  memo.skillSave = (cur && cur.cost === cost) ? cur : { cost: cost, since: now };
}

/* 掛不掛得住（使用者 2026-12-06「防禦最核心是能不能掛得住目標場景不會死」）：
   最近 windowMin 分鐘內野外死亡 ≥ maxDeaths 次，或卡點已判定生存不足（ctx.desperate／ctx.survivalTier ≥ 1）就算掛不住。
   原本的兩個訊號只看推關卡點；掛機時一直死不會觸發，所以另外看死亡速率。 */
/* 全身同一種詞條的條數上限（policy.affixMaxCount，例：{ bossDmg: 1 }）。
   使用者 2026-12-06：「BOSS 大概就是有一條對 BOSS 傷害加成就差不多了，剩下的就靠等級跟裝備碾壓」。
   回傳 { counts: {key: 身上條數}, extra: {itemId: {affixIndex: true}} }：超過上限的那幾條
   （太古優先保留、再保留數值高的）。只看有 id 的裝備。 */
function affixCapInfo(policy, equip, state) {
  var cap = (policy && policy.affixMaxCount) || null;
  /* 條件式覆寫（policy.affixMaxCountWhen：[{ when, counts }]）：使用者 2026-12-08，
     BOSS 擋關時「把 1 至 2 個詞條洗成對 BOSS 傷害」，打過之後再換回菁英數值。 */
  var ow = (policy && policy.affixMaxCountWhen) || [];
  for (var oi = 0; state && oi < ow.length; oi++) {
    if (ow[oi] && ow[oi].counts && (!ow[oi].when || testCond(state, ow[oi].when))) {
      var merged = {};
      for (var ck in (cap || {})) merged[ck] = cap[ck];
      for (var ck2 in ow[oi].counts) merged[ck2] = ow[oi].counts[ck2];
      cap = merged;
    }
  }
  var counts = {}, extra = {}, inst = {};
  for (var sk in (equip || {})) {
    var it = equip[sk];
    if (!it || !it.id || !it.affixes) continue;
    for (var i = 0; i < it.affixes.length; i++) {
      var a = it.affixes[i];
      if (!a || !a.key) continue;
      counts[a.key] = (counts[a.key] || 0) + 1;
      if (cap && typeof cap[a.key] === 'number') (inst[a.key] = inst[a.key] || []).push({ id: it.id, idx: i, anc: !!a.ancient, roll: Number(a.roll) || 0 });
    }
  }
  for (var k in inst) {
    var arr = inst[k].sort(function (x, y) { return (x.anc !== y.anc) ? (x.anc ? -1 : 1) : (y.roll - x.roll); });
    for (var j = cap[k]; j < arr.length; j++) { (extra[arr[j].id] = extra[arr[j].id] || {})[arr[j].idx] = true; }
  }
  return { cap: cap, counts: counts, extra: extra };
}

function skillDanger(state, sf, memo, ctx) {
  if (ctx && (ctx.desperate || (ctx.survivalTier || 0) >= 1)) return true;
  var d = Number(peekPath(state, sf.deaths || 'panels.battle.lootStats.sources.field.deaths'));
  if (!isFinite(d)) return false;
  var now = Number(state.gameTimeSec) || 0, win = ((typeof sf.windowMin === 'number') ? sf.windowMin : 60) * 60;
  var log = memo.deathLog || (memo.deathLog = []);
  if (!log.length || log[log.length - 1][1] !== d || now - log[log.length - 1][0] >= 60) log.push([now, d]);
  while (log.length > 1 && now - log[1][0] >= win) log.shift();
  var base = log[0][1];
  if (d < base) { memo.deathLog = [[now, d]]; return false; }   // 統計重建
  if ((d - base) < ((typeof sf.maxDeaths === 'number') ? sf.maxDeaths : 3)) return false;
  /* 有設 best（目前地圖最高關）時，還要「這段時間最高關沒有前進」才算掛不住。
     遊戲的自動推關是推到死、退 10 關、再爬回去：推得越快死得越勤（實測兩種版本前 30 小時都是每小時約 30 次），
     只看死亡次數的話整場都是「危險」——寶石換吸血、詞條洗減傷、技能先點防禦，
     傷害掉下來反而卡在荒漠第 50 關 12 小時（舊版第 3 小時就過了）。
     死是推關的常態；死了又推不上去，才是使用者說的「掛不住」。 */
  if (!sf.best) return true;
  var b = Number(peekPath(state, sf.best));
  if (!isFinite(b)) return true;
  var zone = sf.zone ? peekPath(state, sf.zone) : null;
  var bl = memo.bestLog;
  if (!bl || memo.bestZone !== zone) { bl = memo.bestLog = []; memo.bestZone = zone; }   // 換地圖：關卡從 1 重數
  if (!bl.length || bl[bl.length - 1][1] !== b || now - bl[bl.length - 1][0] >= 60) bl.push([now, b]);
  while (bl.length > 1 && now - bl[1][0] >= win) bl.shift();
  if (now - bl[0][0] < win * 0.5) return false;          // 剛換地圖、觀察不滿半個窗口：先當推得動
  return b <= bl[0][1];
}

/* ============ 屬性投點（r.attributePlan，使用者 2026-12-11）============

   「生存不夠補生存，夠的話就補傷害；特殊屬性例如經驗值或是寶石鑲嵌率這種，在初期屬性點數較少的情況下效果很低
     不建議投放，但是中後期開始也納入選擇，至少應該在 2 轉或 3 轉後再納入」。
   面板 panels.attrPlan（evaluator.js buildAttributePlanPanel）回報每一項每投 1 點的輸出增幅 dOff、生存增幅 dEhp（%）。
   ① 特殊屬性：轉生數 ≥ special.fromReinc 且掛得住時，先把總點數的 special.share 投到 special.keys（依清單順序，
      該項到上限才換下一項）。評估器量不到這類屬性的價值，所以用固定比例。
   ② 其餘點數：掛不住（skillDanger，與技能「生存群組」同一把尺：最近 60 分鐘死 ≥ 3 次且最高關沒前進，或推關卡點判定生存不足）
      投生存增幅最高的那項；掛得住投輸出增幅最高的那項。該模式全部是 0（例如都到上限）就改看另一項。
   每輪投 可用點數 × batchFrac（策略設 1＝全投），最好的那項到上限就接著投下一名；下一輪重新評估。 */
function planAttributes(state, cfg, memo, ruleId) {
  var out = [];
  var P = pathVal(state, cfg.panel || 'panels.attrPlan');
  if (!P || !(P.available > 0) || !P.keys) return out;
  var c = state.ctx || {};
  var danger = !!(c.fieldDanger) || skillDanger(state, cfg.danger || {}, memo.attrDanger || (memo.attrDanger = {}), c);
  if (state.ctx) state.ctx.attrDanger = danger;
  var roomOf = function (k) { var r = P.keys[k] && P.keys[k].room; return r === -1 ? Infinity : (Number(r) || 0); };
  var sp = cfg.special;
  var avail = Number(P.available) || 0;
  if (sp && sp.keys && !danger && (Number(P.reinc) || 0) >= (Number(sp.fromReinc) || 0)) {
    var target = Math.floor((Number(P.budget) || 0) * (Number(sp.share) || 0));
    var cur = 0;
    for (var si = 0; si < sp.keys.length; si++) cur += Number((P.allocated || {})[sp.keys[si]]) || 0;
    for (var sj = 0; sj < sp.keys.length && cur < target; sj++) {
      var sk = sp.keys[sj], sr = roomOf(sk);
      if (!(sr > 0)) continue;
      var sn = Math.min(avail, target - cur, sr);
      if (sn > 0) {
        out.push({ name: 'player.adjustAttribute', args: { key: sk, delta: sn }, ruleId: ruleId });
        avail -= sn; cur += sn;
      }
    }
  }
  var special = {};
  if (sp && sp.keys) for (var sx = 0; sx < sp.keys.length; sx++) special[sp.keys[sx]] = 1;
  var taken = {};
  var pick = function (metric, other) {
    var best = null, bv = 0, bo = 0;
    for (var k in P.keys) {
      if (special[k] || taken[k] || !(roomOf(k) > 0)) continue;
      var v = Number(P.keys[k][metric]) || 0, o = Number(P.keys[k][other]) || 0;
      if (v > bv + 1e-12 || (best !== null && Math.abs(v - bv) <= 1e-12 && o > bo)) { best = k; bv = v; bo = o; }
    }
    return best;
  };
  /* 這一輪要投的量：batchFrac 1＝全投（使用者 2026-12-11「直接全投吧…反正隨時能改，而且沒成本的」）。
     最好的那項到上限還有剩，就接著投下一名，同一輪投完。 */
  var left = Math.min(avail, Math.max(Number(cfg.minBatch) || 1,
    Math.ceil(avail * ((typeof cfg.batchFrac === 'number') ? cfg.batchFrac : 1))));
  while (left > 0) {
    var key = danger ? (pick('dEhp', 'dOff') || pick('dOff', 'dEhp')) : (pick('dOff', 'dEhp') || pick('dEhp', 'dOff'));
    if (!key) break;
    taken[key] = 1;
    var n = Math.min(left, roomOf(key));
    if (n > 0) { out.push({ name: 'player.adjustAttribute', args: { key: key, delta: n }, ruleId: ruleId }); left -= n; }
  }
  return out;
}

function planSkills(state, policy, memo, ruleId) {
  var cfg = policy.skills || {};
  var out = [];
  var P = pathVal(state, cfg.panel || 'panels.skill');
  var S = memo.skill;
  if (!P || !P.groups || !S) return out;
  var ctx = state.ctx || {};
  var gold = Number(pathVal(state, cfg.gold || 'view.gold')) || 0;
  var size = Number(P.loadoutSize) || 0;
  var prefix = P.prefix || 'sg:';
  /* 技能點：每學一級（含選終極進化）要 1 點。點數是熟練度等級給的，比金幣更稀缺；
     沒有這個預算的話，點數用完之後每個決策點都送一整批必定被拒的指令。 */
  var points = P.points ? Number(P.points.available) || 0 : Infinity;

  /* 目前裝配中的群組（先算，後面「保留已裝配」要用）。 */
  var cur = [];
  for (var ci = 0; ci < P.loadout.length; ci++) {
    if (String(P.loadout[ci]).indexOf(prefix) === 0) cur.push(String(P.loadout[ci]).slice(prefix.length));
  }

  /* ---- 1. 想要裝配哪些群組 ----
     只挑「已學會，或現在學得起」的成員：每個群組連第 1 階都有各自的等級門檻
     （例如飛刀 50 級、雙刀亂舞 250 級），硬挑還沒開放的只會被遊戲回「需達到 N 級」。
     已學會且已裝配的優先保留——不然等級一到，優先序較前的新成員就會把投資了很多的群組擠掉。
     生存率不足（ctx.desperate）時把最後幾格換成生存類群組，其餘維持主力組合。 */
  function usable(g) {
    var x = P.groups[g];
    return x && (x.castable || (x.tiers[0].unlocked && x.tiers[0].prevOk));
  }
  function isOn(g) { return P.groups[g].castable && cur.indexOf(g) >= 0; }
  /* ---- 幾轉之後換掉必選、幾轉之前照優先清單（使用者 2026-12-06）----
     「整體而言目前走魔系是比物理系更強的…在過度期後（1 轉後），飛刀可以逐漸替換下來」：
     required 只在轉生次數 < requiredUntilReinc 時必選，之後從組合拿掉（欄位讓給魔法技能）。
     「在 4 轉之前火狩都是很好用的，可以直升到終極進化，然後是岩甲術與大地守護…能佔得住 200 或 300 級菁英」：
     priority 清單在轉生次數 < priorityUntilReinc 時一律排在裝配最前面（被動群組也算），升級也照它的順序，見下面的 nextStep。 */
  var reinc = Number(P.reinc) || 0;
  var dropReq = typeof cfg.requiredUntilReinc === 'number' && reinc >= cfg.requiredUntilReinc;
  var reqIds = cfg.required || [];
  function keepComp(g) { return !(dropReq && reqIds.indexOf(g) >= 0); }
  var prio = (cfg.priority && !(typeof cfg.priorityUntilReinc === 'number' && reinc >= cfg.priorityUntilReinc)) ? cfg.priority : [];
  var prioOk = prio.filter(function (g) { return P.groups[g] && usable(g) && keepComp(g); });
  function notPrio(g) { return prioOk.indexOf(g) < 0; }
  var mainOk = S.comp.filter(usable).filter(keepComp).filter(notPrio);
  var backOk = (S.fallback || []).filter(usable).filter(keepComp).filter(notPrio);
  /* 順序：優先清單 → 主力已裝配 → 主力新開放 → 備用已裝配 → 備用新開放。
     備用成員排在主力之後，所以主力一開放就會把備用擠掉。 */
  var ordered = prioOk.concat(mainOk.filter(isOn), mainOk.filter(function (g) { return !isOn(g); }),
                              backOk.filter(isOn), backOk.filter(function (g) { return !isOn(g); }));
  var desired = ordered.slice(0, size);
  /* 生存瓶頸（卡在同一關死太多次）升到 survivalStall.skillTier 階時也走同一條：player_strategy.md
     「亦可切換防禦性技能，如果技能點足夠且金幣足夠切換的話」——點數與金幣在下面的學習段本來就會檢查，
     付不起就不學。不在第 1 階就換：逐步加強，先動寶石與詞條，技能是後面幾階的手段。 */
  var stallCfg = policy.survivalStall || {};
  var stallSkill = (ctx.survivalTier || 0) >= ((typeof stallCfg.skillTier === 'number') ? stallCfg.skillTier : 2);
  if ((ctx.desperate || stallSkill) && cfg.survival) {
    var k = Math.min(cfg.survivalSlots || 2, size);
    var surv = [];
    for (var si = 0; si < cfg.survival.length && surv.length < k; si++) {
      var sg = cfg.survival[si];
      /* 只換進「已學會，或現在就學得起（等級開放＋點數＋金幣）」的生存群組。
         ☠️ 先前只檢查群組存在：生存群組第 1 階要 10 萬金幣、而且多半還沒開放，
         換進 desired 之後學習段永遠學不起它們，**主力群組也因為被擠出 desired 而不再升級**。
         實測 24h × 15 seed：飛刀停在第 1 階（對照組練到第 4 階），過 50 關的 seed 從 11 個掉到 1 個。
         player_strategy.md 的原文是「如果技能點足夠且金幣足夠切換的話」——付不起就不換。 */
      var sgx = P.groups[sg];
      if (!sgx || desired.indexOf(sg) >= 0) continue;
      var t0s = sgx.tiers && sgx.tiers[0];
      var affordable = sgx.castable || (t0s && t0s.unlocked && t0s.prevOk && t0s.cost !== null &&
        t0s.cost <= gold && points >= 1);
      if (affordable) surv.push(sg);
    }
    desired = ordered.slice(0, Math.max(0, size - surv.length)).concat(surv);
  }

  /* ---- 2. 學習：第一階段先把裝配欄各群組都學起來（平均），再依離超神進化的遠近升級 ---- */
  var maxLearns = (typeof cfg.maxLearnsPerDecision === 'number') ? cfg.maxLearnsPerDecision : 6;
  var learns = 0;
  var di;
  for (di = 0; di < desired.length && learns < maxLearns; di++) {
    var dg = P.groups[desired[di]];
    if (!dg || dg.castable) continue;
    var t0 = dg.tiers[0];
    if (points >= 1 && t0.unlocked && t0.prevOk && t0.cost !== null && t0.cost <= gold) {
      gold -= t0.cost; points--; learns++;
      out.push({ name: 'skill2.learn', args: { group: desired[di], tier: 0 }, ruleId: ruleId });
    }
  }

  /* 全部都學起來之後才進入升級階段（先平均，再集中）。 */
  var allCastable = true;
  for (di = 0; di < desired.length; di++) if (!(P.groups[desired[di]] && P.groups[desired[di]].castable)) allCastable = false;

  if (allCastable) {
    var ranked = desired.slice().sort(function (a, b) {
      return (skillRemaining(P.groups[a]) - skillRemaining(P.groups[b])) || (a < b ? -1 : 1);
    });
    /* ---- 裝配中的群組一起升（使用者 2026-12-06）----
       角色同時只能帶 6 個技能，一個群組 7 階＋第 8 階全滿是 80 點，6 個合計 480 點；熟練度上限 2000（轉生後一路累積），
       點數長期是夠的，要花的是金幣——換技能時另一個群組得重新花錢學。所以不再「飛刀 7 階沒滿就不升別的」：
       實測 96 小時（2026-12-03）飛刀每一級要 1,400～2,300 萬、一直存不到，岩甲術、大地守護等 5 個群組全停在 Lv.1，
       手上卻有 500～1,300 萬金幣、8～33 個沒用的技能點。
       取代 2026-11-29 的主力優先（「在解鎖允許的情況下，某個技能應先進化至第 7 階為優先」）。
       挑法（每一步重新挑，同一輪最多 maxLearnsPerDecision 步）：
         ① 付得起的「新開放的一階（Lv.0→1）」優先——開新階最便宜也最有感；有多個時主力群組（cfg.focus／required 第一個）先。
         ② 否則升付得起的下一級裡最便宜的那一個（不分群組）。
       每一階一輪只升一級：面板只給下一級的價格，再下一級要等下一輪才知道。 */
    for (var ri = 0; ri < ranked.length && learns < maxLearns; ri++) {
      var gid = ranked[ri], grp = P.groups[gid];
      /* 超神進化階：已選就繼續升；7 階全滿但還沒選就依情境挑一個。
         第 8 階耗魔極高（使用者 2026-11-29）：法力撐不住時不點、也不繼續升（cfg.ultRequires，條件全成立才放行）。 */
      /* 7 階全滿才輪到第 8 階。⚠️ 面板的 ult.unlocked 只看等級與封魔塔層數，不看前 7 階滿了沒；
         少了 skillRemaining 這道，第 8 階一解鎖（例：等級 250＋塔 19 層）規劃器就跳進這裡、再被法力條件擋掉，
         前 7 階從此不升——96 小時批次飛刀停在 [9,3,1,1,1,1,1]，手上 950 萬金幣、93 技能點。 */
      if (!(grp.ult && grp.ult.unlocked && skillRemaining(grp) === 0)) continue;
      var ultOk = true;
      for (var uq = 0; cfg.ultRequires && uq < cfg.ultRequires.length; uq++) {
        if (!testCond(state, cfg.ultRequires[uq])) { ultOk = false; break; }
      }
      if (!ultOk) continue;
      if (grp.ult.pick < 0) {
        var want = skillUltChoice(state, cfg, gid, ctx, grp.ult.optUnlocked);
        if (want < 0) continue;                       // 三個選項都還沒解鎖（封魔塔層數不夠）
        var oc = grp.ult.optCosts[want];
        if (points >= 1 && oc <= gold) {
          gold -= oc; points--; learns++;
          out.push({ name: 'skill2.ultPick', args: { group: gid, opt: want }, ruleId: ruleId });
        }
      } else if (points >= 1 && grp.ult.nextCost !== null && grp.ult.nextCost <= gold) {
        gold -= grp.ult.nextCost; points--; learns++;
        out.push({ name: 'skill2.learn', args: { group: gid, tier: grp.tiers.length }, ruleId: ruleId });
      }
    }
    var focus = cfg.focus || (prioOk.length ? prioOk[0] : null) || (!dropReq && cfg.required && cfg.required[0]) || null;
    var stepDone = {};
    /* ---- 這一輪「先升誰」（favor）：使用者 2026-12-06 ----
       「火狩只需要先優先點到終極進化，然後防禦最核心是能不能滿足掛得住目標場景不會死，
         如果掛不住就補岩甲跟大地守護，掛得住就是先傷害技能，沒有一定的誰先誰後」
       ① 直升清單（cfg.upgradeFirst，預設＝priority）裡第一個還沒到終極進化的群組：前 7 階還有級數可升，
          或 7 階全滿、終極進化已解鎖但還沒選。選到終極進化就算完成。
       ② 否則看掛不掛得住（skillDanger）：掛不住 → 生存群組（cfg.survivalFocus.groups）；掛得住 → 其餘裝配群組（傷害）。
       使用者 2026-12-06 補充：「技能 1 級時其實已經擁有全滿效果的 50%……重點是要先求有效果，再提升強度」
       → 所有裝配群組付得起的新階（Lv.0→1）一律最先學，不受 favor 限制；新階也算存錢目標。
       之後 favor 裡付得起的級數先升（比價格）；favor 以外只升「不超過 favor 最便宜下一步 × priorityShare」的便宜級數，
       存錢看 favor 與新階。 */
    function nextCostOf(gid) {
      var g0 = P.groups[gid], m = null;
      for (var t0i = 0; g0 && t0i < g0.tiers.length; t0i++) {
        var t0r = g0.tiers[t0i];
        if (!t0r.maxed && t0r.unlocked && t0r.prevOk && t0r.cost !== null && (m === null || t0r.cost < m)) m = t0r.cost;
      }
      return m;
    }
    /* upgradeFirst 的每一項可以是單一群組，或一組群組（陣列＝同一梯隊，一起升、不分先後）。
       使用者 2026-12-07：「以打高層站得住為原則，先點岩甲術的護盾與大地守護的減傷，然後才是火狩的強度」
       → [["rockarmor","earthguard"],"firehunt"]：第一梯隊兩個都升完（含終極進化）才輪到火狩。 */
    var upFirst = (cfg.upgradeFirst || prio).map(function (e) { return Array.isArray(e) ? e : [e]; })
      .map(function (tier) { return tier.filter(function (g) { return prioOk.indexOf(g) >= 0 || (P.groups[g] && usable(g) && keepComp(g)); }); });
    if (prio.length === 0) upFirst = [];                       // 過了 priorityUntilReinc 一起失效
    var favor = null, favorCost = null;
    /* 掛不住先補生存（使用者 2026-12-08：「你可以再看一下我對於岩甲術的投資，岩甲術可以使用之後的生存能力大幅提升」）。
       原本要等火狩直升到終極進化才看掛不掛得住——實測 100 小時（policy.manual，3 seed）每小時死約 40 次，
       技能點約 90 點裡火狩拿走約 50 點，岩甲術、大地守護 7 階全停在 Lv.1。所以危險時生存群組排在直升清單之前；
       生存群組都升滿或還沒開放時才回到直升清單。 */
    var sfCfg = cfg.survivalFocus || null;
    var danger = sfCfg ? skillDanger(state, sfCfg, memo, ctx) : false;
    var survSet = (sfCfg && sfCfg.groups) ? sfCfg.groups.filter(function (g) { return desired.indexOf(g) >= 0; }) : [];
    function favorOf(list) {
      var c = null;
      for (var fvi = 0; fvi < list.length; fvi++) {
        var fc = nextCostOf(list[fvi]);
        if (fc !== null && (c === null || fc < c)) c = fc;
      }
      return c;
    }
    if (danger && survSet.length) {
      favorCost = favorOf(survSet);
      if (favorCost !== null) favor = survSet;
    }
    for (var tpi = 0; tpi < upFirst.length && favor === null; tpi++) {
      var tierSet = [], tierCost = null;
      for (var tmi = 0; tmi < upFirst[tpi].length; tmi++) {
        var tgid = upFirst[tpi][tmi], tg = P.groups[tgid];
        if (!tg || desired.indexOf(tgid) < 0) continue;
        var cc = null;
        if (skillRemaining(tg) > 0) cc = nextCostOf(tgid);
        else if (tg.ult && tg.ult.unlocked && tg.ult.pick < 0) {
          var uw = skillUltChoice(state, cfg, tgid, ctx, tg.ult.optUnlocked);
          if (uw >= 0) cc = tg.ult.optCosts[uw];
        }
        if (cc !== null) { tierSet.push(tgid); if (tierCost === null || cc < tierCost) tierCost = cc; }
      }
      if (tierSet.length) { favor = tierSet; favorCost = tierCost; }
    }
    if (favor === null && !danger && sfCfg && sfCfg.groups) {
      favor = desired.filter(function (g) { return survSet.indexOf(g) < 0; });   // 掛得住：先升傷害技能
      favorCost = favorOf(favor);
      if (favorCost === null) favor = null;                    // 該升的都升滿了／還沒開放：不限制
    }
    memo.skillFavor = { favor: favor, danger: danger };
    var topGid = favor ? favor[0] : null, topCost = favorCost;
    var share = (typeof cfg.priorityShare === 'number') ? cfg.priorityShare : 0.1;
    var holdLv = cfg.holdLevels || [];
    var nextStep = function (affordableOnly) {
      var best = null;
      for (var si = 0; si < desired.length; si++) {
        var sgid = desired[si], sg = P.groups[sgid];
        if (!sg) continue;
        for (var sti = 0; sti < sg.tiers.length; sti++) {
          var st = sg.tiers[sti];
          if (st.maxed || !st.unlocked || !st.prevOk || st.cost === null || stepDone[sgid + ':' + sti]) continue;
          if (affordableOnly && st.cost > gold) continue;
          /* 只留 1 級不升（cfg.holdLevels）：例如火球術要等第 8 階隕石終極進化可選才值得投資（使用者 2026-12-07） */
          if (holdLv.indexOf(sgid) >= 0 && st.lv > 0 && !(sg.ult && sg.ult.unlocked)) continue;
          var inFavor = !favor || favor.indexOf(sgid) >= 0;
          var fresh = !(st.lv > 0);
          /* favor 以外只收便宜的級數；新階（Lv.0→1）不受限 */
          if (!inFavor && !fresh && st.cost > topCost * share) continue;
          var c = { gid: sgid, index: sti, cost: st.cost, fresh: fresh, focus: sgid === focus, fav: inFavor };
          /* 新階最優先（使用者 2026-12-06：技能 Lv.1 就有全滿效果的 50%，先求有效果再提升強度）；
             再來 favor；新階之間主力先、再比價格；一般升級只比價格（同價主力先） */
          var better = !best ? true
            : c.fresh !== best.fresh ? c.fresh
            : c.fav !== best.fav ? c.fav
            : (c.fresh && c.focus !== best.focus) ? c.focus
            : c.cost !== best.cost ? c.cost < best.cost
            : (c.focus && !best.focus);
          if (better) best = c;
        }
      }
      return best;
    };
    /* 存錢看的是裝配群組裡最便宜的下一級：付不起但窗口內存得到就先存（強化暫停），見 skillSavePlan。 */
    var saveCost = points >= 1 ? topCost : null;
    /* 還沒學的新階也是存錢目標（先求有效果） */
    for (var fi2 = 0; favor !== null && points >= 1 && fi2 < desired.length; fi2++) {
      var fg2 = P.groups[desired[fi2]];
      for (var ft2 = 0; fg2 && ft2 < fg2.tiers.length; ft2++) {
        var ftr = fg2.tiers[ft2];
        if (!(ftr.lv > 0) && !ftr.maxed && ftr.unlocked && ftr.prevOk && ftr.cost !== null && (saveCost === null || ftr.cost < saveCost)) saveCost = ftr.cost;
      }
    }
    for (var ci2 = 0; favor === null && points >= 1 && ci2 < desired.length; ci2++) {
      var cg = P.groups[desired[ci2]];
      for (var ct = 0; cg && ct < cg.tiers.length; ct++) {
        var ctr = cg.tiers[ct];
        if (!ctr.maxed && ctr.unlocked && ctr.prevOk && ctr.cost !== null && (saveCost === null || ctr.cost < saveCost)) saveCost = ctr.cost;
      }
    }
    skillSavePlan(state, cfg, memo, saveCost, gold);
    while (learns < maxLearns && points >= 1) {
      var step = nextStep(true);
      if (!step) break;
      gold -= step.cost; points--; learns++;
      stepDone[step.gid + ':' + step.index] = true;
      out.push({ name: 'skill2.learn', args: { group: step.gid, tier: step.index }, ruleId: ruleId });
    }

    /* ---- 3. 超神進化的情境切換 ----
       切換要付上千萬金幣，所以三道閘：裝備強度先到位、金幣有餘裕、距離上次切換夠久。 */
    var sit = skillSituation(state, cfg);
    var gateOk = gearCoverageOk(state, cfg.gear);
    var now = Number(state.gameTimeSec) || 0;
    if (gateOk && (now - S.lastUltSwitchAt) >= (cfg.switchMinSec || 21600)) {
      for (var ui = 0; ui < desired.length; ui++) {
        var ug = P.groups[desired[ui]];
        if (!ug || !ug.ult || ug.ult.pick < 0) continue;
        var target = skillUltChoice(state, cfg, desired[ui], ctx, ug.ult.optUnlocked);
        if (target < 0 || target === ug.ult.pick) continue;
        var cost = ug.ult.optCosts[target];
        if (gold < cost * (cfg.switchGoldMult || 2)) continue;
        gold -= cost;
        S.lastUltSwitchAt = now;
        out.push({
          name: 'skill2.ultSwitch',
          args: { group: desired[ui], opt: target, fromOpt: ug.ult.pick, fromLv: ug.ult.lv, cost: cost },
          ruleId: ruleId
        });
        break;                                       // 一次只切一個，貴
      }
    }
  }

  /* ---- 4. 裝配：缺的補上；欄位滿了就卸掉不在目標內的 ---- */
  var free = size - P.loadout.length;
  var removable = cur.filter(function (g) { return desired.indexOf(g) < 0; });
  for (var mi = 0; mi < desired.length; mi++) {
    var mg = desired[mi];
    if (cur.indexOf(mg) >= 0) continue;
    if (!(P.groups[mg] && P.groups[mg].castable)) continue;
    if (free <= 0) {
      if (!removable.length) break;
      var victim = removable.shift();
      out.push({ name: 'skill.unequipLoadout', args: { id: prefix + victim }, ruleId: ruleId });
      free++;
    }
    out.push({ name: 'skill.equipLoadout', args: { id: prefix + mg }, ruleId: ruleId });
    free--;
  }
  return out;
}

/* 超神進化三選項：依情境挑。對應表是策略資料（cfg.ult.byGroup），沒列到就用 cfg.ult.default。 */
function skillUltChoice(state, cfg, gid, ctx, optUnlocked) {
  var u = cfg.ult || {};
  var sit = skillSituation(state, cfg);
  var row = u.byGroup && u.byGroup[gid];
  var want = (row && typeof row[sit] === 'number') ? row[sit] : ((typeof u.default === 'number') ? u.default : 0);
  /* 終極進化的各選項各有封魔塔層數門檻：偏好的選項還沒解鎖時退到其他已解鎖的
     （先試同群組表上別的情境的選項，再依索引），三個都沒解鎖就回 -1。 */
  if (!optUnlocked) return want;
  if (optUnlocked[want]) return want;
  var order = [];
  if (row) for (var k in row) if (typeof row[k] === 'number' && order.indexOf(row[k]) < 0) order.push(row[k]);
  for (var i = 0; i < optUnlocked.length; i++) if (order.indexOf(i) < 0) order.push(i);
  for (var j = 0; j < order.length; j++) if (optUnlocked[order[j]]) return order[j];
  return -1;
}

/* ============ 三套裝備（player_strategy.md §7） ============

   第 1 套練功、第 2 套野外 BOSS 與封魔塔、第 3 套菁英關。
   遊戲的限制：第 2 套 500 級解鎖，第 3 套要 500 級＋1 轉——一般模擬跑不到，
   所以這組規則在前期整個不動（面板 unlocked 為 false），只有後期或 GM 墊到轉生才會啟動。 */

/* 一套裝備的品質覆蓋：只算有裝備的部位，且至少要填滿 minFilled 格，
   否則「空套」會因為分母是 0 或太小而被判成達標。 */
function setCoverageOk(setView, g) {
  var total = 0, meet = 0;
  for (var k in setView.slots) {
    total++;
    if ((setView.slots[k].rarity || 0) >= (g.minRarity || 0)) meet++;
  }
  if (total < (g.minFilled || 1)) return false;
  return (meet / total) >= (typeof g.coverage === 'number' ? g.coverage : 1);
}

/* 第 1 套的換裝規則會不會拿走這件：任何一個可放欄位是空的，或這件比該欄現有的好。 */
function equipSetWantedByHome(cd, homeSet) {
  var ks = cd.slots || [];
  for (var i = 0; i < ks.length; i++) {
    var cur = homeSet.slots[ks[i]];
    if (!cur) return true;
    if (rankBetter([cd.rarity, cd.level, cd.anc, cd.score], [cur.rarity, cur.level, cur.anc, cur.score])) return true;
  }
  return false;
}

/* 有餘力輪到第 si 套：之前**每一套**的品質覆蓋都達標。
   文件：第 1 套做好之前不投資第 2 套，第 2 套之後才考慮第 3 套。
   只看前一套的話，第 1 套掉下去而第 2 套還撐著時，第 3 套會照樣拿到資源。 */
function equipSetsEarlierOk(P, si, gear) {
  for (var i = 0; i < si; i++) if (!P.sets[i] || !setCoverageOk(P.sets[i], gear || {})) return false;
  return true;
}

function equipSetRank(b) {
  return b ? [b.rarity, b.level, b.anc, b.p] : [-1, -1, -1, -1];
}

/* 建構第 2、3 套：只用「第 1 套不要的」。
   候選若比第 1 套該部位現有的還好，第 1 套的換裝規則自己就會拿走，這裡不去搶——
   那是文件的優先序（先把第 1 套做好，第 2、3 套才有餘力），也避免同一輪兩條規則
   對同一件裝備各送一次、後一條被遊戲回「找不到物品」。不為第 2、3 套另外強化。 */
function planEquipSetBuild(state, cfg, ruleId) {
  if (state.ctx && state.ctx.setsEnabled === false) return [];          // 閘門沒開：不建第 2、3 套（updateSetsGate）
  var out = [];
  var P = pathVal(state, cfg.panel || 'panels.equipSets');
  if (!P || !P.sets) return out;
  var limit = (typeof cfg.maxPerDecision === 'number') ? cfg.maxPerDecision : 4;
  var used = {};
  /* 只建到 maxSets 套（使用者 2026-12-08：正常兩套就夠——菁英掛機一套、野外與高塔 BOSS 一套）。 */
  var setLimit = (typeof cfg.maxSets === 'number') ? Math.min(P.count, cfg.maxSets) : P.count;
  for (var si = 1; si < setLimit && out.length < limit; si++) {
    if (!P.unlocked[si]) continue;
    /* 有餘力才建這一套：前一套的品質覆蓋已達標。 */
    if (!equipSetsEarlierOk(P, si, cfg.gear)) continue;
    var cands = (P.candidates && P.candidates[si]) || {};
    var keys = Object.keys(cands).sort();
    for (var ki = 0; ki < keys.length && out.length < limit; ki++) {
      var key = keys[ki];
      if (P.sets[si].blocked[key]) continue;            // 遊戲說目前不能裝（雙手主手占用副手）
      var home = P.sets[0].slots[key] || null;
      var cur = P.sets[si].slots[key] || null;
      var pick = null;
      for (var ci = 0; ci < cands[key].length && !pick; ci++) {
        var cd = cands[key][ci];
        if (used[cd.id]) continue;
        /* ⚠️ 絕對不能跟第 1 套的換裝規則（equip-best-per-slot）搶同一件。
           同一個決策點裡它會先把這件裝進第 1 套（從背包移走），接著這裡又對同一個 id
           送 item.equip 到第 2 套——遊戲找得到它（已在裝備欄），而「同一件不得佔兩個欄位」
           的防護只在單一套內有效，於是同一個物件跨兩套共存，之後變成裝備欄與背包重複。
           所以判斷要跟它完全同一把尺：品質 >> 等級 >> 太古數 >> 遊戲評分，
           而且要看這件能放的**每一個**欄位（戒指可放 ring／ring2，匕首可放主副手）。 */
        if (equipSetWantedByHome(cd, P.sets[0])) continue;
        if (!home) continue;                                                     // 第 1 套該部位還空著，先補它
        pick = cd;
      }
      if (!pick) continue;
      if (cur && !rankBetter(equipSetRank(pick), equipSetRank(cur))) continue;   // 沒有更好就不換
      used[pick.id] = true;
      out.push({ name: 'item.equip', args: { itemId: pick.id, slotKey: key, setIndex: si }, ruleId: ruleId });
    }
  }
  return out;
}

/* 切換使用中的那套（player_strategy.md §7）。

   ① 遭遇：實際碰到 BOSS／菁英／封魔塔才換，不提前。裝備可以在戰鬥中任意切換、不花資源，
      提前換沒有意義。用實際遭遇的怪物（ctx.mode）判斷，不用關卡數算術。
   ② 強化額度：第 2、3 套有餘力才強化，而且練功效率最重要。每個決策點給它們累積一份額度，
      額度滿 1 才切過去強化一次。權重 ＝ 基礎值 ＋ 野外 BOSS 卡關時間的漸增量
      ＋ 封魔塔層數停滯時間的漸增量（第 2 套同時關係封魔塔進度與技能解鎖）。
   ⚠️ 切過去的那一輪不能馬上切回：強化規則吃的是切換前建好的面板快照，
      而 item.upgrade 只解析得到使用中那套，先切回去會對不存在的物件送指令。
      所以流程是 切過去 → 下一輪強化 → 再下一輪切回。 */
/* 指定的規則這一輪會不會送出：到期（everySec）且條件（if）成立。
   用來「在它動手之前」先換好裝備——例如封魔塔一進去就鎖配置。 */
function towerStartDue(state, policy, memo, ruleId) {
  var rules = policy.rules || [];
  for (var i = 0; i < rules.length; i++) {
    var r = rules[i];
    if (r.id !== ruleId) continue;
    var last = memo.lastAt[r.id];
    if (r.everySec && last !== undefined && (Number(state.gameTimeSec) || 0) - last < r.everySec) return false;
    for (var c = 0; r.if && c < r.if.length; c++) if (!testCond(state, r.if[c])) return false;
    return true;
  }
  return false;
}

function planEquipSetSwitch(state, cfg, ruleId, memo, policy) {
  var P = pathVal(state, cfg.panel || 'panels.equipSets');
  if (!P || !P.sets) return [];
  var home = cfg.home || 0;
  var ctx = state.ctx || (state.ctx = {});
  var now = Number(state.gameTimeSec) || 0;
  var inv = cfg.invest || null;
  var SW = memo.setSwitch || (memo.setSwitch = { credit: {}, pending: null, towerHigh: -1, towerSince: 0 });

  /* 封魔塔層數停滯：最高層數沒再往上多久了。 */
  var hi = Number(pathVal(state, (inv && inv.towerHighest) || 'panels.tower.tower.highest')) || 0;
  if (hi > SW.towerHigh) { SW.towerHigh = hi; SW.towerSince = now; }

  function ready(i) {
    return !!P.unlocked[i] && Object.keys(P.sets[i].slots).length >= (cfg.minFilled || 1);
  }
  function switchTo(i) {
    /* 切換之後，這一輪排在後面的規則拿的還是切換前建好的面板：
       對已經不在使用中的那套的物件送強化／洗煉，只會被遊戲回「找不到物品」。
       所以任何切換都讓同一輪後面針對使用中裝備的規則停手。 */
    ctx.setAway = true;
    ctx.switchedThisTick = true;                           // 這一輪已下切換指令：後面的 awayOnly 規則對的是舊面板，不跑
    return [{ name: 'player.switchEquipSet', args: { index: i }, ruleId: ruleId }];
  }

  /* ⓪ 封魔塔進行中：遊戲拒絕換裝與切套（bossFightBlocksCommand，只有塔戰有這個鎖，野外 BOSS 沒有）。
     所以第 2 套必須在**進塔之前**穿好；進了塔就只能維持現狀，送了也只會被拒。 */
  var tower = !!pathVal(state, cfg.towerActive || 'panels.tower.tower.active');
  if (tower) { SW.pending = null; ctx.investing = false; return []; }
  /* 閘門沒開：只做一件事——人還在第 2、3 套就切回第 1 套，其餘（遭遇切換、強化第 2、3 套）一律不做。 */
  if (ctx.setsEnabled === false) { SW.pending = null; ctx.investing = false; return P.active !== home ? switchTo(home) : []; }

  /* ① 遭遇 */
  var enc = cfg.encounter || {};
  var target = home;
  /* 這一輪就要進塔（塔的啟動規則到期且條件成立）：先換成塔用的那套，
     同一輪裡這條規則排在啟動規則前面，所以換好之後才開塔。 */
  var tsr = cfg.towerStartRule, tsrDue = false;
  if (tsr && enc.tower !== undefined) {
    var tsrList = Array.isArray(tsr) ? tsr : [tsr];
    for (var tsi = 0; tsi < tsrList.length && !tsrDue; tsi++) tsrDue = towerStartDue(state, policy, memo, tsrList[tsi]);
  }
  if (tsrDue) target = enc.tower;
  else if (ctx.mode === 'boss' && enc.boss !== undefined) target = enc.boss;
  else if (ctx.mode === 'elite' && enc.elite !== undefined) target = enc.elite;
  if (target !== home && !ready(target)) target = home;     // 沒建好的套穿上去等於裸裝上場
  if (target !== home) {
    SW.pending = null; ctx.investing = false;                // 遭遇優先於強化
    return target === P.active ? [] : switchTo(target);
  }

  /* ② 這一輪正在強化另一套：讓強化規則跑完，下一輪再切回。 */
  if (ctx.investing) { SW.pending = null; return []; }

  /* 回家：不在遭遇、也不在強化 */
  if (P.active !== home) return switchTo(home);

  /* ③ 累積強化額度 */
  if (inv && inv.sets) {
    var bossMin = Number(ctx.stuckBossMin) || 0;
    var towerMin = Math.max(0, (now - SW.towerSince) / 60);
    var best = -1, bestCredit = 0;
    var keys = Object.keys(inv.sets).sort();
    for (var ki = 0; ki < keys.length; ki++) {
      var si = Number(keys[ki]);
      var c = inv.sets[keys[ki]];
      /* 有餘力才強化：這一套已經建好，且前一套的品質覆蓋達標。 */
      if (!ready(si) || !equipSetsEarlierOk(P, si, inv.gear || cfg.gear)) continue;
      var w = (c.base || 0)
        + Math.min(c.bossCap || 0, (c.bossRampPerMin || 0) * bossMin)
        + Math.min(c.towerCap || 0, (c.towerRampPerMin || 0) * towerMin);
      w = Math.min(typeof c.max === 'number' ? c.max : 1, w);
      SW.credit[si] = (SW.credit[si] || 0) + w;
      if (SW.credit[si] >= 1 && SW.credit[si] > bestCredit) { best = si; bestCredit = SW.credit[si]; }
    }
    if (best >= 0) {
      SW.credit[best] -= 1;
      SW.pending = best;
      return switchTo(best);
    }
  }
  return [];
}

/* 回傳這個決策點要送出的指令陣列。純函式：同樣的輸入必定得到同樣的輸出。 */
/* memo 的深拷貝。不用 JSON round-trip：memo 裡有 -1e12、Infinity 這類值（Infinity 會被 JSON 變成 null），
   還原時必須逐位相同，否則「重跑一次」就不再等於「一開始就全建」。 */
function cloneMemoValue(v) {
  if (v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) { var a = new Array(v.length); for (var i = 0; i < v.length; i++) a[i] = cloneMemoValue(v[i]); return a; }
  var o = {};
  for (var k in v) if (Object.prototype.hasOwnProperty.call(v, k)) o[k] = cloneMemoValue(v[k]);
  return o;
}
function restoreInPlace(target, saved) {
  /* memo 物件本身的識別要保留（context 全域 __memo 指著它），只換內容。 */
  for (var k in target) if (Object.prototype.hasOwnProperty.call(target, k)) delete target[k];
  for (var s in saved) if (Object.prototype.hasOwnProperty.call(saved, s)) target[s] = saved[s];
}

/* 面板按需建立的決策入口（見檔頭 LAZY 的說明）。
   回傳 { cmds, used } 或 { needPanel: 名稱 }；後者時 memo 與 BAD_PATHS 已還原成呼叫前的樣子。 */
function decideLazy(state, policy, memo, lazy) {
  var memoBak = cloneMemoValue(memo), badBak = cloneMemoValue(BAD_PATHS);
  LAZY = lazy || {}; LAZY_ROOT = state; LAZY_USED = {};
  try {
    var cmds = decide(state, policy, memo);
    return { cmds: cmds, used: Object.keys(LAZY_USED) };
  } catch (e) {
    if (!(e instanceof NeedPanel)) throw e;
    restoreInPlace(memo, memoBak);
    restoreInPlace(BAD_PATHS, badBak);
    return { needPanel: e.needPanel };
  } finally {
    LAZY = null; LAZY_ROOT = null; LAZY_USED = null;
  }
}

/* ---- 每日手動時段（policy.manualHoursPerDay）----
   使用者 2026-12-07：「這套也是屬於隨便玩的，一天手動約 2 小時，其餘都在掛機」。
   掛機＝遊戲照跑（自動推關、死亡退關、工坊自動穿裝都照常），只是玩家不操作；
   這和 dailyActiveHours（其餘時間離線、只領離線收益）是兩回事。
   每個 24 小時遊戲日的前 N 小時照常決策，其餘時間不送任何指令。
   回傳時段內還剩幾秒（給規則用 ctx.manualLeftSec，例如收尾前不開塔）；沒宣告時回 null。 */
function manualWindowLeft(state, policy) {
  var h = policy.manualHoursPerDay;
  if (typeof h !== 'number' || !(h < 24)) return null;
  var dayT = (Number(state.gameTimeSec) || 0) % 86400;
  return Math.max(0, h * 3600 - dayT);
}

function decide(state, policy, memo) {
  var manualLeft = manualWindowLeft(state, policy);
  if (manualLeft === 0) return [];
  ENH_STASH_CFG = policy.enhanceStash || null;
  updateContext(state, policy, memo);
  updateStageMax(state);
  updateChestContext(state, policy, memo);
  updateGearContext(state, policy, memo);
  updateTowerPush(state, policy, memo);
  updateJewelContext(state, policy);
  updateSetsGate(state, policy, memo);
  updateSkillContext(state, policy, memo);
  updateSetContext(state, policy, memo);
  if (manualLeft !== null) state.ctx.manualLeftSec = manualLeft;
  var out = [];
  var now = state.gameTimeSec;
  for (var i = 0; i < policy.rules.length; i++) {
    var r = policy.rules[i];
    if (setAwayBlocks(r, policy, state)) continue;
    if (awayOnlyBlocked(r, state)) continue;
    if (r.once && memo.fired[r.id]) continue;
    if (r.everySec && !investAllows(r, policy, state)) {
      var last = memo.lastAt[r.id];
      if (last !== undefined && now - last < r.everySec) continue;
    }
    var ok = true;
    if (r.if) {
      for (var c = 0; c < r.if.length; c++) {
        if (!testCond(state, r.if[c])) { ok = false; break; }
      }
    }
    if (!ok) continue;

    var baseArgs = resolveArg(state, r.args || {});

    if (r.bestPerSlot) {
      /* 換裝：每個部位挑背包裡分數最高、且比身上那件更高的一件。

         ⚠️ 比較用的 score 是**遊戲算的**（js/formula.js:1325 的 itemScore，
         背包滿載「捨弱留強」用的就是同一把尺），這裡只做「取最大值」與「大於就換」。
         策略不知道也不需要知道什麼叫強——那是遊戲的判斷，跟玩家看著面板上的數字
         挑最好的一件穿上，是同一件事。

         為什麼非要有這條：遊戲的自動裝備只填空格，不做替換
         （js/player.js:313 的 if (G.equipment[key]) continue），
         所以開場一分鐘把 13 個部位塞滿垃圾之後，它就再也不會動。
         真人玩家是全程手動換裝的，AI 不做這件事就會穿著開場的普通裝打到底。 */
      var cfg = r.bestPerSlot;
      var items = pathVal(state, cfg.items) || [];
      var eqScores = pathVal(state, cfg.equippedScores) || {};
      var eqRarities = pathVal(state, 'panels.inv.equipmentRarities') || {};
      var eqItems = pathVal(state, cfg.equipment || 'panels.inv.equipment') || {};

      /* 依據 player_strategy.md「品質高優先穿」鐵律：
         1. 只要背包物品的品質 (rarity) > 身上現有裝備的品質，100% 強制換上！
         2. 若品質相同，評分 (score) 較高者優先換上！ */
      var used = {};
      /* 遊戲說目前不能裝的部位（主手是雙手武器時的副手）一律跳過。
         不跳的話會無限來回換裝：裝副手擠下雙手主手、再裝雙手主手擠下副手。 */
      var blockedSlots = pathVal(state, cfg.blocked || 'panels.equipRules.blocked') || {};
      for (var slotKey in eqScores) {
        if (blockedSlots[slotKey]) continue;
        /* 部位歸屬以遊戲提供的 item.slots 為準（面板欄位，來自 equipSlotsForItem）。
           舊版是把部位鍵結尾的數字去掉當基礎部位——那對戒指沒問題，
           但雙手武器的合法部位只有 weapon，硬塞進 weapon2 會害主手被卸下。
           沒有 slots 欄位的舊資料才退回去數字的作法。 */
        var baseSlot = String(slotKey).replace(/\d+$/, '');
        /* 身上那件的排名。equipmentRarities 只有品質，等級與太古數要從
           equipment 的完整物件取；沒有那件時 itemRank 會回全 -1，任何一件都贏它。 */
        var currItem = eqItems[slotKey];
        var currRank = currItem
          ? itemRank(currItem, eqScores[slotKey] || 0)
          : [(typeof eqRarities[slotKey] === 'number') ? eqRarities[slotKey] : -1, null, null, eqScores[slotKey] || 0];

        var best = null, bestRank = null;
        for (var it = 0; it < items.length; it++) {
          var item = items[it];
          if (!item || item.locked) continue;
          var fits = (item.slots && item.slots.length)
            ? (item.slots.indexOf(slotKey) >= 0)     // 遊戲說了算
            : (item.slot === baseSlot);              // 舊資料退路
          if (!fits) continue;
          if (used[item.id]) continue;

          var rk = itemRank(item);
          if (!best || rankBetter(rk, bestRank)) { best = item; bestRank = rk; }
        }
        if (!best) continue;

        /* ---- 保住已經投資在太古位置上的關鍵詞條 ----

           ⚠️ 先講一個試過而且失敗的版本：「身上這件帶著補缺口的詞條就不換」。
           實測 100 小時從關卡 190 掉到 117——因為那個條件綁的是**缺口未補滿**，
           而目標訂了達不到的值時它永遠成立，保護就變成永久凍結，裝備停止升級。
           通則：任何「缺口未補滿時就改變行為」的規則都要能在目標達不到時自己收手。

           keepInvested 綁的是完全不同的東西：**這件裝備的太古位置上實際帶著什麼**。
           那是有界的（太古位置數量固定、看得見、與目標達成與否無關），不會凍結。

           為什麼只保太古位置：太古位置洗煉必為滿值且永遠維持太古（js/item.js 的
           rerollSingleAffix），所以洗在太古上的關鍵詞條是**可累積的永久投資**；
           洗在普通位置上的，換裝之後重洗一次就回來了。

           真人存檔就是這樣打的：ring2 是史詩 Lv50，三條太古分別帶著寶石鑲嵌、
           掉寶率、經驗加成，於是他留著它並把強化從 +5 堆到 +20；而 boots 的太古
           帶的是力量／智力／法力恢復（雜項），他就換成傳說 Lv100 了。
           規則不是「有太古就留」，是「太古位置帶的是不是關鍵詞條」。

           ⚠️ 背包投影沒有 affixes（js/worker/sim.worker.js 的 INV_CELL_FIELDS 刻意
           裁掉，加回去裁切效益從 56% 掉到 17%），所以候選裝備帶什麼看不到，
           只看得到 ancientCount。這個不對稱是可接受的：新掉落的太古位置是隨機的，
           期望帶到關鍵詞條的機率極低。真要放行就靠 overrideRarityGap。 */
        var ki = cfg.keepInvested;
        if (ki && currItem && currItem.affixes) {
          var keyset = {};
          var kiT = policy.targets || [];
          for (var kti = 0; kti < kiT.length; kti++) {
            /* keepOnSwap: false＝這個目標的詞條不算「投資過」。給智力、吸魔這種到處都洗得到的詞條用：
               算進去的話，帶智力的精良頭盔要等到高 2 階（獨特）才換得掉——實測 24h × 5 seed 有 3 個
               卡在第一道裝備關卡（85% 稀有）停在第 12 關一整天。 */
            if (kiT[kti] && kiT[kti].affixKey && kiT[kti].keepOnSwap !== false) keyset[kiT[kti].affixKey] = true;
          }
          var invested = 0;
          for (var kai = 0; kai < currItem.affixes.length; kai++) {
            var kaf = currItem.affixes[kai];
            if (!kaf || !kaf.key) continue;
            if (ki.ancientOnly !== false && !kaf.ancient) continue;
            if (keyset[kaf.key]) invested++;
          }
          if (invested > 0) {
            /* ⚠️ 裝等必須先看，而且比品質重要。
               詞條數值 =（基礎值 + 每級成長×(裝等−1)）× 品質倍率（js/item.js affixValue），
               裝等 1 的詞條只剩基礎值，等於沒有。只比品質的話，一件裝等 1 的 R4
               會把整個部位鎖到 R6 才放行——實測 100 小時後 ring／ring2／amulet
               三個部位全都停在 R4 裝等 1，其餘九個部位早就是 R5 裝等 100。

               同一條詞條換到更高裝等的底子上一定更強，而且洗煉可以再洗回來，
               所以「候選裝等更高」時保護一律不成立，不看品質。 */
            var lvGap = (typeof ki.overrideLevelGap === 'number') ? ki.overrideLevelGap : 0;
            var curLv = (typeof currItem.level === 'number') ? currItem.level : 0;
            var bestLv = (typeof best.level === 'number') ? best.level : 0;
            if (bestLv > curLv + lvGap) {
              /* 裝等更高：放行，不套用保護 */
            } else {
              /* 品質高出這麼多階就仍然換——避免一件早期的低階裝把那個部位永久鎖死。 */
              var gap = (typeof ki.overrideRarityGap === 'number') ? ki.overrideRarityGap : 2;
              var curR = (typeof currItem.rarity === 'number') ? currItem.rarity : -1;
              if ((best.rarity || 0) < curR + gap) continue;
            }
          }
        }

        if (rankBetter(bestRank, currRank)) {
          used[best.id] = true;
          out.push({ name: r.cmd, args: { itemId: best.id, slotKey: slotKey }, ruleId: r.id });
        }
      }
    } else if (r.chestOpenAll) {
      /* 熔爐寶箱：每隔一陣子對所有寶箱全開一次（player_strategy.md §8：約每 10~30 分鐘）。
         持有數與編號由面板給；只送持有 > 0 的，count＝持有數（上限由協議夾在 9999）。
         開箱的獎勵（金幣、碎片、寶石、符文、裝備、遺物）由遊戲處理，策略不看也不算機率。 */
      var coChests = pathVal(state, r.chestOpenAll.chests || 'panels.newforge.chests') || {};
      var coIds = Object.keys(coChests).sort(function (a, c) { return Number(a) - Number(c); });
      var coBefore = out.length;
      for (var coi = 0; coi < coIds.length; coi++) {
        var coc = coChests[coIds[coi]];
        if (!coc || !(coc.n > 0)) continue;
        out.push({ name: r.cmd, args: { chestId: Number(coIds[coi]), count: Math.min(9999, Math.floor(coc.n)) }, ruleId: r.id });
      }
      if (out.length > coBefore) memo.chestOpenAt = now;     // 記下開箱時間，下一次依 policy.chestOpen 的間隔判斷
    } else if (r.chestUpgrade && (typeof r.chestUpgrade.goldRatio === 'number' || r.chestUpgrade.maxLevel)) {
      /* 寶箱升級：只花金幣（chest.js chestUpgrade），等級越高開出來的東西越好。
         使用者 100 小時存檔 5 種寶箱是 Lv54／48／41／25／20，而模擬器整場停在 Lv1——
         任務 12「將青銅寶箱提升至 20 級」因此永遠完成不了，後面的傳說裝備任務獎勵全拿不到。
         便宜的先升（成本＝a＋b^等級，由遊戲放在面板 cost）；每級都要付完仍在 goldRatio × 金幣以內。 */
      var cuCfg = r.chestUpgrade;
      var cuChests = pathVal(state, cuCfg.chests || 'panels.newforge.chests') || {};
      var cuGold = Number(pathVal(state, cuCfg.gold || 'view.gold')) || 0;
      var cuRatio = (typeof cuCfg.goldRatio === 'number') ? cuCfg.goldRatio : 0.25;
      var cuBudget = cuGold * cuRatio, cuLeft = (typeof cuCfg.maxPerDecision === 'number') ? cuCfg.maxPerDecision : 10;
      var cuList = [];
      for (var cuk in cuChests) {
        var cuc = cuChests[cuk];
        var cuMax = cuCfg.maxLevel && cuCfg.maxLevel[cuk];          // 照存檔：升到使用者實際的等級就停
        if (typeof cuMax === 'number' && (Number(cuc && cuc.lv) || 0) >= cuMax) continue;
        if (cuc && cuc.on && typeof cuc.cost === 'number' && cuc.cost > 0) cuList.push({ id: Number(cuk), cost: cuc.cost });
      }
      cuList.sort(function (a, c) { return (a.cost - c.cost) || (a.id - c.id); });
      for (var cui = 0; cui < cuList.length && cuLeft > 0; cui++) {
        if (cuList[cui].cost > cuBudget) break;
        cuBudget -= cuList[cui].cost; cuLeft--;
        out.push({ name: r.cmd, args: { chestId: cuList[cui].id }, ruleId: r.id });   // 一輪每種只升一級：下一級價格要等面板更新
      }
    } else if (r.chestUpgrade) {
      /* 寶箱升級（使用者 2026-12-07）：每種寶箱至少升到 floorLevel（20~30），青銅／精良另外可達 extraLevel（40~50 以上）；
         每一次升級的金幣不得超過「當下身上金幣」的 maxGoldFrac（預設一半）。金幣＝ a ＋ b^目前等級，a／b／max 由面板給。
         先全部補到底線、再往延伸目標走；同一輪內花掉的金幣會從預算扣掉。 */
      var cuCfg = r.chestUpgrade;
      var cuChests = pathVal(state, cuCfg.chests || 'panels.newforge.chests') || {};
      var cuGold = Number(pathVal(state, cuCfg.gold || 'view.gold')) || 0;
      var cuFrac = (typeof cuCfg.maxGoldFrac === 'number') ? cuCfg.maxGoldFrac : 0.5;
      var cuFloor = (typeof cuCfg.floorLevel === 'number') ? cuCfg.floorLevel : 25;
      var cuExtra = cuCfg.extraLevel || {};
      var cuLeft = (typeof cuCfg.maxPerDecision === 'number') ? cuCfg.maxPerDecision : 12;
      var cuIds = Object.keys(cuChests).sort(function (a, c) { return Number(a) - Number(c); });
      var cuLv = {};
      for (var cpass = 0; cpass < 2; cpass++) {
        for (var cui = 0; cui < cuIds.length; cui++) {
          var cid = cuIds[cui], cch = cuChests[cid];
          if (!cch || !cch.on) continue;
          var cTarget = cpass === 0 ? cuFloor : Math.max(cuFloor, Number(cuExtra[cid]) || 0);
          var cMax = Number(cch.max) || 0;
          if (cMax) cTarget = Math.min(cTarget, cMax);
          if (cuLv[cid] === undefined) cuLv[cid] = Number(cch.lv) || 1;
          while (cuLeft > 0 && cuLv[cid] < cTarget) {
            var cCost = Math.ceil(Number(cch.a) + Math.pow(Number(cch.b), cuLv[cid]));
            if (!(cCost > 0) || cCost > cuGold * cuFrac) break;
            cuGold -= cCost; cuLv[cid]++; cuLeft--;
            out.push({ name: r.cmd, args: { chestId: Number(cid) }, ruleId: r.id });
          }
        }
      }
    } else if (r.relicUpgrade) {
      /* 遺物升級：消耗的是重複件，沒有別的成本，件數夠就升（player_strategy.md §8 說取得純運氣沒有策略；
         升級沒有取捨可言——重複件放著不會有別的用途）。能不能升、要幾件由遊戲算好放在 panels.relicPlan。 */
      var ruPlan = pathVal(state, r.relicUpgrade.relics || 'panels.relicPlan.relics') || {};
      var ruIds = Object.keys(ruPlan).sort(function (a, c) { return Number(a) - Number(c); });
      var ruBudget = (typeof r.relicUpgrade.maxPerDecision === 'number') ? r.relicUpgrade.maxPerDecision : 20;
      for (var rui = 0; rui < ruIds.length && ruBudget > 0; rui++) {
        if (ruPlan[ruIds[rui]] && ruPlan[ruIds[rui]].upgradable) {
          out.push({ name: r.cmd, args: { relicId: Number(ruIds[rui]) }, ruleId: r.id });
          ruBudget--;
        }
      }
    } else if (r.merchantOpen) {
      /* 神祕商人：有邀請券才召喚（券由封魔塔 BOSS 掉落）。召喚會消耗 1 張券；封魔塔進行中遊戲會拒絕。
         已經開著就不再送（開著的那一次由 merchantShop 處理完會關掉）。 */
      var moM = pathVal(state, r.merchantOpen.merchant || 'panels.merchantPlan');
      var moTower = !!pathVal(state, r.merchantOpen.towerActive || 'panels.tower.tower.active');
      if (moM && !moM.active && moM.tickets > 0 && !moTower) out.push({ name: r.cmd, args: baseArgs, ruleId: r.id });
    } else if (r.merchantShop) {
      /* 逛商人：開著的時候依規則買，買完關閉（player_strategy.md §8）。
         遺物必買；高階符文與寶石值得買；裝備不在規則內。前提是錢夠：
         每件的實際售價（含遺物折扣）與能不能買由遊戲算好放在 panels.merchantPlan，
         同一輪要扣掉已經花掉的，不然後面的會被回「金幣不足」。
         優先序：遺物 → 符文 → 寶石，同類先買高階的。 */
      var msCfg = r.merchantShop;
      var msM = pathVal(state, msCfg.merchant || 'panels.merchantPlan');
      var msGold = Number(pathVal(state, msCfg.gold || 'view.gold')) || 0;
      if (msM && msM.active) {
        var msRatio = (typeof msCfg.goldRatio === 'number') ? msCfg.goldRatio : 0.5;
        var msRelicRatio = (typeof msCfg.relicGoldRatio === 'number') ? msCfg.relicGoldRatio : 1;
        var msWant = [];
        for (var mi = 0; mi < (msM.items || []).length; mi++) {
          var mit = msM.items[mi];
          if (!mit || mit.sold || !mit.canBuy || !(mit.price >= 0)) continue;
          if (mit.kind === 'relic') msWant.push({ it: mit, rank: 0, tier: 0, ratio: msRelicRatio });
          else if (mit.kind === 'rune' && mit.runeTier >= (msCfg.minRuneTier || 1)) msWant.push({ it: mit, rank: 1, tier: mit.runeTier, ratio: msRatio });
          else if (mit.kind === 'gem' && mit.gemLevel >= (msCfg.minGemLevel || 1)) msWant.push({ it: mit, rank: 2, tier: mit.gemLevel, ratio: msRatio });
        }
        msWant.sort(function (a, c) { return (a.rank - c.rank) || (c.tier - a.tier) || (a.it.index - c.it.index); });
        for (var wi = 0; wi < msWant.length; wi++) {
          var wp = msWant[wi].it.price;
          if (wp > msGold * msWant[wi].ratio) continue;
          msGold -= wp;
          out.push({ name: r.cmd, args: { index: msWant[wi].it.index }, ruleId: r.id });
        }
        if (msCfg.closeCmd) out.push({ name: msCfg.closeCmd, args: {}, ruleId: r.id });
      }
    } else if (r.socketEmpty) {
      /* 把寶石鑲進身上裝備的空插槽。

         為什麼需要：先前策略完全沒有 gem.socket 規則，於是寶石只進不出——
         實測 2 小時後身上握著 31 顆寶石、13 個部位卻是 0 鑲嵌、24 個空插槽全開著。
         寶石不鑲等於沒有，這是純粹的漏做。

         哪一種寶石由策略資料指定，對應 player_strategy.md 的「寶石鑲嵌策略」：
         偏好序隨等級改變（前 50 級／51~100／101 以後各一段），101 以後那段是
         「一半爆傷、一半六大屬性傷害加成」——用 mix 表示，兩組輪流取用。
         夠不夠鑲、等級對不對一律由遊戲判斷，這裡只負責找出空槽並送指令。
         鑲上去的階級也是遊戲挑的（socketGem 取庫存中最高階），所以策略只要在
         鑲嵌前先把寶石合成上去，就會自動鑲到當前可得的最高品質。 */
      var sCfg = r.socketEmpty;
      var sEquip = pathVal(state, sCfg.equipment) || {};
      var heldGems = pathVal(state, sCfg.gems) || {};
      /* maxGemLevel：只動這個階級以下的寶石，而且鑲嵌時明確指定階級（遊戲預設會挑庫存最高階）。
         給第 2、3 套用——高階寶石留給第 1 套，低階的餘貨本來就沒人要（合成每 3 顆併一階，
         每種每階最多剩 2 顆）。 */
      var sMaxLv = (typeof sCfg.maxGemLevel === 'number') ? sCfg.maxGemLevel : null;
      if (sMaxLv !== null) {
        var lowGems = {};
        for (var lgt in heldGems) {
          var lgrow = heldGems[lgt];
          for (var lgl in lgrow) {
            if (Number(lgl) <= sMaxLv && (Number(lgrow[lgl]) || 0) > 0) {
              (lowGems[lgt] = lowGems[lgt] || {})[lgl] = Number(lgrow[lgl]);
            }
          }
        }
        heldGems = lowGems;
      }

      /* ⚠️ 不能寫死寶石種類。socketGem() 找不到那種寶石就直接回「沒有這種寶石」
         （js/item.js:368），實測寫死 garnet 的話 1,421 次呼叫全部落空——
         身上明明有 31 顆，只是沒有那一種。
         所以先把「哪些種類真的有貨、各有幾顆」算出來，之後每送一顆就扣一顆；
         送超過庫存的話多出來的每一條都會換回「沒有這種寶石」，實測一次決策點
         就浪費 183 次呼叫，把報表淹掉。 */
      var sStock = gemStock(heldGems, sCfg.minLevelByType);

      /* 偏好群組：preferByLevel 分段（types＝偏好序；mix＝多組輪流取用），
         沒設定就退回單一段的 preferTypes。 */
      var sBand = bandGroups(pickBand(state, sCfg.preferByLevel, sCfg.levelPath), sCfg.preferTypes);
      var groupTurn = 0;
      var cursor = [];
      for (var ci = 0; ci < sBand.groups.length; ci++) cursor.push(0);

      /* 配額先補：抗性各一顆、法力不夠時補法力恢復，這些是「至少要有」而不是
         「優先鑲滿」，所以排在偏好序之前、但只補到數量為止。 */
      var needs = gemQuotaNeeds(state, sCfg.quota, sEquip, sStock.stockOf);

      if (sStock.available.length) {
        for (var ssk in sEquip) {
          var sItem = sEquip[ssk];
          if (!sItem || !sItem.id || !sItem.sockets) continue;
          var hasEmpty = false;
          for (var si = 0; si < sItem.sockets.length; si++) if (!sItem.sockets[si]) { hasEmpty = true; break; }
          if (!hasEmpty) continue;

          var pick = null;
          while (needs.length && !pick) {
            if (sStock.stockOf[needs[0].type] > 0) pick = needs[0].type;
            if (--needs[0].remaining <= 0 || !pick) needs.shift();
          }
          if (!pick) {
            pick = pickGemType(sBand.groups, groupTurn, cursor, sBand.spread, sStock.stockOf, sStock.available, true);
            if (pick) groupTurn = (groupTurn + 1) % sBand.groups.length;
          }
          if (!pick) break;                       // 庫存見底
          sStock.stockOf[pick]--;
          /* 每個部位一次只送一顆：鑲上之後空槽與庫存都會變，下個決策點再算一次即可。 */
          var sArgs = { itemId: sItem.id, type: pick };
          if (sMaxLv !== null) {
            var pickLv = 0;
            for (var plv in heldGems[pick]) {
              if ((Number(heldGems[pick][plv]) || 0) > 0 && Number(plv) > pickLv) pickLv = Number(plv);
            }
            if (!pickLv) continue;
            sArgs.level = pickLv;
            heldGems[pick][pickLv] = (Number(heldGems[pick][pickLv]) || 0) - 1;    // 同一輪不重複用同一顆
          }
          out.push({ name: r.cmd, args: sArgs, ruleId: r.id });
        }
      }
    } else if (r.salvageBelowEquipped) {
      /* 熔爐的分解品質門檻要跟著身上的裝備一起往上升。

         player_strategy.md 的「最佳分解策略」是：全身穿滿某品質時，把低於身上的
         全部分解。先前這條規則是 once:true——開局設定一次「只拆 R0/R1」就再也不動，
         於是稀有裝一路累積：101 小時實測背包 298 格裡有 247 件稀有（83%），
         背包一滿，掉落連熔爐佇列都進不去而被直接丟棄（pushConveyor），
         主手那把獨特武器 90 小時都等不到。

         門檻取身上**最低**的品質：低於它的裝備不可能升級任何一個部位。
         只在狀態與現況不同時才送指令，免得每次決策都送一輪必然無效的設定。 */
      var svCfg = r.salvageBelowEquipped;
      var svRar = pathVal(state, svCfg.equippedRarities) || {};
      var furnaces = pathVal(state, svCfg.furnaces) || [];
      var minRar = null;
      for (var svk in svRar) {
        var rv3 = Number(svRar[svk]);
        if (!(rv3 >= 0)) continue;                       // -1＝空部位
        if (minRar === null || rv3 < minRar) minRar = rv3;
      }
      /* ---- 上限：不准把神鑄素材當垃圾燒掉 ----

         門檻跟著身上最低品質走，全身穿到創世之後就會變成「傳說、神話一起分解」——
         而神話正是鑄創世的唯一素材，等於自己切斷產線。
         使用者的分段講法：全身創世之後傳說可以直接拆（背包才不會爆），
         但神話以上要留著繼續往上鑄。maxThreshold 就是那條界線。 */
      if (minRar !== null && typeof svCfg.maxThreshold === 'number') {
        minRar = Math.min(minRar, svCfg.maxThreshold);
      }
      /* 門檻只升不降（2026-12-08）：身上的品質會因為**切換裝備套組**暫時變低——菁英套（第 3 套）吃剩餘資源、
         常混著低一兩階的裝備，實測 seed 1094259 有 30% 的時間穿著它。門檻跟著掉下去時，遊戲把各熔爐專屬佇列裡
         「已不再勾選」的裝備整批退回總佇列、再改送背包：第 37 小時 8 分鐘內 1 萬件精良～獨特湧進背包，
         背包瞬間塞滿、之後的掉落一律「背包已滿，自動分解」（連傳說也被拆），切回來又把門檻拉上去，來回振盪
         （72 小時送了 110 次 setQuality；單調上升只需要十幾次）。真人不會因為換套去把熔爐設定調低。 */
      if (minRar !== null) {
        if (typeof memo.svFloor === 'number' && memo.svFloor > minRar) minRar = memo.svFloor;
        memo.svFloor = minRar;
      }
      if (minRar !== null) {
        for (var fi = 0; fi < furnaces.length; fi++) {
          var fu = furnaces[fi];
          if (!fu || fu.id === undefined || !fu.qualities) continue;
          for (var qi = 0; qi < fu.qualities.length; qi++) {
            var want = qi < minRar;
            if (!!fu.qualities[qi] === want) continue;
            out.push({ name: r.cmd, args: { furnaceId: fu.id, rarity: qi, on: want }, ruleId: r.id });
          }
        }
      }
    } else if (r.salvageWhenFull) {
      /* 背包壓力閥：快滿時把「配不上身上最好那件」的庫存一次清掉。

         為什麼需要：背包滿了不只是換裝挑不到東西，而是**整條掉落管線停擺**——
         熔爐佇列推不進背包就回堵，新裝備直接丟棄。角色會停在原地打幾十小時，
         畫面上完全正常，只是再也不會有任何東西掉下來。

         門檻取身上**最高**品質往下 belowMaxBy 階。平常不動；只有在空間真的稀缺時，
         才用「留得下最好的」這個標準取代「留得下可能有用的」。 */
      var bfCfg = r.salvageWhenFull;
      var bfCnt = Number(pathVal(state, bfCfg.count)) || 0;
      var bfCap = Number(pathVal(state, bfCfg.cap)) || 0;
      var bfRatio = (typeof bfCfg.fullRatio === 'number') ? bfCfg.fullRatio : 0.9;
      if (bfCap > 0 && (bfCnt / bfCap) >= bfRatio) {
        var bfRar = pathVal(state, bfCfg.equippedRarities) || {};
        var maxRar2 = -1;
        for (var bk in bfRar) { var bv = Number(bfRar[bk]); if (bv > maxRar2) maxRar2 = bv; }
        var cut = maxRar2 - ((typeof bfCfg.belowMaxBy === 'number') ? bfCfg.belowMaxBy : 1);
        if (cut >= 0) out.push({ name: r.cmd, args: { maxRarity: cut }, ruleId: r.id });

        /* ---- 同品質、等級落後的舊裝（bfCfg.equipment）----

           只看品質的清法有個死角：全身都是史詩時，史詩永遠不算「低於身上」。
           實測 96 小時（3 個 seed）背包 450 格全是史詩，其中 Lv.1／Lv.50 佔八成，
           背包從第二天起就一直是滿的——之後封魔塔與冰原掉的傳說，
           一進背包就被遊戲「背包已滿，自動分解」吃掉（上一輪 5 個 seed 各丟 84～790 件傳說）。
           真人的做法是身上換到 Lv.100 史詩，就把 Lv.50 以下的史詩全拆。

           範圍刻意收窄：只拆**身上最低品質**那一階（及以下），等級上限取「穿著那個品質的部位裡
           最高的裝等」減一。比身上最低品質高的（例如還沒穿上的傳說首飾）一律不碰；
           身上有一件 Lv.150 傳說戒指，也不會連帶把 Lv.100 史詩當成落後品拆掉。 */
        var bfEq = bfCfg.equipment ? (pathVal(state, bfCfg.equipment) || {}) : null;
        if (bfEq) {
          var bfMinRar = null;
          for (var bs in bfEq) {
            var bi = bfEq[bs];
            if (!bi || typeof bi.rarity !== 'number') continue;
            if (bfMinRar === null || bi.rarity < bfMinRar) bfMinRar = bi.rarity;
          }
          var bfTopLv = 0;
          for (var bs2 in bfEq) {
            var bi2 = bfEq[bs2];
            if (!bi2 || bi2.rarity !== bfMinRar) continue;
            bfTopLv = Math.max(bfTopLv, Number(bi2.level) || 0);
          }
          if (bfMinRar !== null && bfTopLv > 1) {
            out.push({ name: r.cmd, args: { maxRarity: bfMinRar, maxLevel: bfTopLv - 1 }, ruleId: r.id });
          }
        }
      }
    } else if (r.forgeSlots) {
      /* 熔爐零件格解鎖（金幣）。

         為什麼需要：實測 20 小時的存檔，兩座熔爐都是 **0/3 格、一個零件都沒裝**，
         而零件庫存裡每一種都已經是 T7×10（庫存上限）。整個熔爐零件系統整場沒被用過。

         成本由遊戲給（panels.newforge.partSlotCost，逐爐、已達上限為 null），
         策略不重算——那條公式與熔爐座數和轉生數連動（formula.js newForgePartSlotCost）。
         先比對成本再送出，理由同 buyInvUpgrade：不比的話全是金幣不足的空轉。

         goldRatio 是保留閥：金幣同時要餵強化與背包擴充，不能為了解鎖格子把它抽乾。 */
      var fsCfg = r.forgeSlots;
      var fsFur = pathVal(state, fsCfg.furnaces) || [];
      var fsCost = pathVal(state, fsCfg.slotCosts) || [];
      var fsGold = Number(pathVal(state, fsCfg.gold)) || 0;
      var fsRatio = (typeof fsCfg.goldRatio === 'number') ? fsCfg.goldRatio : 0.25;
      for (var fsi = 0; fsi < fsFur.length; fsi++) {
        var fsFu = fsFur[fsi];
        var fsC = fsCost[fsi];
        if (!fsFu || fsFu.id === undefined) continue;
        if (typeof fsC !== 'number') continue;           // null＝已達上限
        if (fsC > fsGold * fsRatio) continue;
        out.push({ name: r.cmd, args: { furnaceId: fsFu.id }, ruleId: r.id });
        /* 一次只解一格：解完成本會變（指數隨已解鎖格數上升），下個決策點重算即可。
           同一拍連送兩次會用到過期的成本，第二次多半是空轉。 */
      }
    } else if (r.forgeParts) {
      /* 熔爐零件配置。

         player_strategy.md 的熔爐策略（使用者口述）：
           一座爐 8 格全押「附魔精華產出」、另一座 8 格全押「裝備碎片產出」，
           之後依換裝實際消耗掉的材料剩餘，再微調兩爐的零件比例；
           若產能跟不上打怪速度（產品開始堆積），適度放上加速零件。

         這裡把那三句話拆成三個可觀測的訊號，全部由遊戲的面板提供：
           基本盤   plan[爐序]      —— 每座爐的主力零件
           微調     rebalance       —— 只有一種材料見底時，另一座爐讓出 shiftSlots 格
           加速     backlog         —— 該爐專屬佇列積到門檻才換上加速齒輪

         ⚠️ 熔爐只保存零件種類，不保存階級；效果數值一律由遊戲的全域
         partLevels 即時計算。零件不佔用也不消耗庫存，同類型可以重複裝滿、
         兩座爐可以共用同一批零件（newforge.js newForgeInstallPart）。
         因此這裡不必做庫存配額，也不必因零件升級而拆下重裝。 */
      var fpCfg = r.forgeParts;
      var fpFur = pathVal(state, fpCfg.furnaces) || [];
      var fpPlan = fpCfg.plan || [];
      /* plan（一爐一種）與 mix（每爐同一比例）兩種寫法擇一，有任一個就開工。
         ⚠️ 這裡原本只看 fpPlan.length——改用 mix 而把 plan 拿掉之後，
         整條規則會靜靜地一個指令都不送，而報表上只會看到「熔爐 0 格零件」。 */
      if (fpPlan.length || (fpCfg.mix && fpCfg.mix.length)) {
        /* ---- 微調：哪一種材料比較緊 ----
           ⚠️ 不能用「庫存低於某個絕對值」判斷。這份策略把精華與碎片都花到見底
           （實測 20 小時結局：精華 8、碎片 661），任何絕對門檻都會同時成立，
           規則等於整場不動——那是我第一版寫錯的地方。

           改比**滿足率** fill = 庫存 / ref：ref 是策略宣告的「這種材料存到多少算寬裕」，
           作用是把兩種單位換算到同一把尺（洗一次 5~6 精華、強化一次數百碎片，
           直接比大小沒有意義）。兩邊都見底時仍分得出誰更緊，這正是需要的。

           ⚠️ 一定要用 庫存/ref 而不是 ref/庫存。後者在庫存 0 的時候會退化成
           「ref 比較大的那一種永遠贏」——開局兩種都是 0，卻會判成碎片緊 100 倍。
           滿足率沒有這個問題：0/50 與 0/5000 都是 0，分不出來就不動。

           差距要大到 minRatio 倍才搬，免得在兩者相當時來回搬格子。 */
        var fpShiftTo = null;
        var fpShiftFrom = null;
        var fpShift = 0;
        var rbCfg = fpCfg.rebalance;
        if (rbCfg && rbCfg.materials && rbCfg.materials.length === 2) {
          var fill = [];
          for (var rbi = 0; rbi < rbCfg.materials.length; rbi++) {
            var mat = rbCfg.materials[rbi];
            if (!mat || !mat.part) { fill = null; break; }
            var stock = Number(pathVal(state, mat.stock));
            var ref = Number(mat.ref) || 0;
            if (!(stock >= 0) || !(ref > 0)) { fill = null; break; }   // 面板讀不到／沒宣告 ref 就不動
            fill.push({ part: mat.part, f: stock / ref });
          }
          if (fill && fill.length === 2) {
            var minRatio = (typeof rbCfg.minRatio === 'number') ? rbCfg.minRatio : 2;
            var rich = fill[0].f >= fill[1].f ? fill[0] : fill[1];
            var poor = rich === fill[0] ? fill[1] : fill[0];
            /* rich.f > 0 這個條件擋掉「兩邊都是 0」——那時誰更緊是分不出來的。 */
            var verdict = (rich.f > 0 && rich.f > poor.f * minRatio) ? poor.part : null;

            /* ---- 遲滯：同一個判斷要連續成立 holdRounds 次才動手 ----
               兩種材料都是「攢一批、一次花光」的用法，庫存本身在跳，
               單看一拍的比值會每 5 分鐘翻一次面。實測 seed20260903 的日誌：
               16:50 把碎片熔煉爐裝進 1 號爐、16:55 又換回精粹透鏡，
               整場 308 次安裝／146 次拆卸，其中大半是這樣來回搬。

               churn 本身不花資源，但時間平均下來等於沒有微調過——
               而且熔爐派工取負載最少者，兩座爐互相讓格子會直接互相抵銷。 */
            if (!memo.forge) memo.forge = {};
            var fm = memo.forge[r.id] || (memo.forge[r.id] = { last: null, run: 0, applied: null });
            if (verdict === fm.last) fm.run++;
            else { fm.last = verdict; fm.run = 1; }
            var hold = (typeof rbCfg.holdRounds === 'number') ? Math.max(1, rbCfg.holdRounds) : 3;
            if (fm.run >= hold) fm.applied = verdict;

            if (fm.applied) {
              fpShiftTo = fm.applied;
              /* 讓格子的來源＝**最寬裕的那一種材料**，不是尾端隨便挑。
                 從尾端讓的話會系統性地吃掉 mix 裡排最後的那一種：實測
                 精華滿足率 0.08、碎片 0.91，微調每一拍都觸發，把排在尾端的
                 兩個寶石採集器換成精粹透鏡，20 小時下來 gemCollector 一個都不剩。 */
              fpShiftFrom = rich.part;
              fpShift = Math.max(0, Math.floor(Number(rbCfg.shiftSlots) || 0));
            }
          }
        }

        for (var fpi = 0; fpi < fpFur.length; fpi++) {
          var fu2 = fpFur[fpi];
          if (!fu2 || fu2.id === undefined) continue;
          var slots = Math.max(0, Math.floor(Number(fu2.partSlots) || 0));
          if (!slots) continue;
          var mine = fpPlan.length ? fpPlan[fpi % fpPlan.length] : null;

          /* ---- 想要的配置 ----

             兩種寫法：
               plan  一座爐一種主力零件（舊寫法，plan[爐序]）
               mix   每一座爐都照同一個比例混裝（[{part, count}, ...]）

             混裝才是對的：熔爐派工是負載平衡的（newForgeDispatchTarget 挑最閒的），
             所以一件裝備會落到哪座爐是隨機的。一爐全精華、一爐全碎片的話，
             同一件裝備只會吃到其中一種加成；每爐都照同一個比例，才是每一件都吃到。

             格數不足 8 時按比例分配（最大餘數法，同餘照宣告順序），
             這樣早期只有 3 格也會先給比重最高的那一種。 */
          var want = [];
          var fpMix = fpCfg.mix;
          if (fpMix && fpMix.length) {
            var totalW = 0;
            for (var mi = 0; mi < fpMix.length; mi++) totalW += Math.max(0, Number(fpMix[mi].count) || 0);
            if (totalW > 0) {
              var alloc = [], used = 0;
              for (var mj = 0; mj < fpMix.length; mj++) {
                var exact = slots * (Math.max(0, Number(fpMix[mj].count) || 0) / totalW);
                var base = Math.floor(exact);
                alloc.push({ part: fpMix[mj].part, n: base, rem: exact - base, ord: mj });
                used += base;
              }
              /* 餘數大的先拿；完全相同時照宣告順序，維持決定論。 */
              var rest = alloc.slice().sort(function (a, b) { return (b.rem - a.rem) || (a.ord - b.ord); });
              for (var ri = 0; used < slots && ri < rest.length; ri++, used++) rest[ri].n++;
              for (var ak = 0; ak < alloc.length; ak++) {
                for (var an = 0; an < alloc[ak].n; an++) want.push(alloc[ak].part);
              }
            }
          }
          if (!want.length) {
            if (!mine) continue;
            for (var wi = 0; wi < slots; wi++) want.push(mine);
          }

          /* 加速：只在**這一座爐**真的塞車時才換。沒有回堵的爐子加速等於零收益
             （帶上沒東西可燒），拿產量格去換是純虧。 */
          var bkCfg = fpCfg.backlog;
          if (bkCfg && bkCfg.part) {
            var queued = (fu2.queue ? fu2.queue.length : 0) + (fu2.belt ? fu2.belt.length : 0);
            if (queued >= (Number(bkCfg.queueAtLeast) || Infinity)) {
              var bkN = Math.min(slots, Math.max(0, Math.floor(Number(bkCfg.slots) || 0)));
              for (var bi = 0; bi < bkN; bi++) want[bi] = bkCfg.part;
            }
          }

          /* 微調：讓出格子給見底的那一種材料。

             舊寫法是「只有不是自己主力的那座爐要讓」，那個判斷建立在
             「一座爐一種零件」上；改成混裝之後每座爐都同時有兩種材料零件，
             條件永遠不成立，微調等於整條失效。
             改成從尾端把**其他種類**的格子讓出來，混裝與單一主力兩種寫法都適用。 */
          if (fpShiftTo && fpShiftFrom && fpShift) {
            var given = 0;
            for (var si2 = want.length - 1; si2 >= 0 && given < fpShift; si2--) {
              /* 只動「最寬裕那一種材料」的格子。不能改成「除了目標以外都可以讓」——
                 那會把 mix 裡排在尾端的種類系統性地吃光（實測 gemCollector 20 小時
                 一個不剩），而那一種根本不在微調的材料清單裡，本來就不該被牽連。
                 加速格也自然被排除，因為它不是材料零件。 */
              if (want[si2] !== fpShiftFrom) continue;
              want[si2] = fpShiftTo;
              given++;
            }
          }

          /* ---- 收斂：先拆該拆的，再裝該裝的 ---- */
          var have = (fu2.parts || []).slice();
          var need = {};
          for (var ni = 0; ni < want.length; ni++) need[want[ni]] = (need[want[ni]] || 0) + 1;

          /* uninstallCmd 缺席時退化成「只補空格、不動已裝的」——
             送 name:undefined 出去會變成一條遊戲不認得的指令，
             報表上只看得到錯誤計數，看不出是策略少宣告了一個欄位。
             （policy-keys 的哨兵會擋下這個缺漏，這裡只是不讓它變成髒指令。） */
          var canDrop = typeof r.uninstallCmd === 'string' && r.uninstallCmd;
          var drop = [];
          for (var hi = 0; hi < have.length; hi++) {
            var hp = have[hi];
            var keep = false;
            if (hp && hp.key && need[hp.key] > 0) {
              /* 熔爐零件只保存 key；效果等級由遊戲的全域 partLevels 即時計算，
                 升級後不需要拆下重裝，保留同種類格位即可。 */
              keep = true;
            }
            if (!keep && !canDrop) { need[hp.key] = (need[hp.key] || 0); continue; } // 拆不了：這一格就這樣佔著
            if (keep) need[hp.key]--;
            else drop.push(hi);
          }
          /* ⚠️ 一定要由大到小送。newForgeUninstallPart 是 splice，
             先拆小索引會讓後面每一個索引往前位移一格，於是拆錯零件。 */
          for (var di = drop.length - 1; di >= 0; di--) {
            out.push({ name: r.uninstallCmd, args: { furnaceId: fu2.id, slotIndex: drop[di] }, ruleId: r.id });
          }
          /* 沒有拆的能力時，可裝的上限就是實際空格數，超出的會被遊戲擋下。 */
          var room = canDrop ? (slots - (have.length - drop.length)) : (slots - have.length);

          /* 裝：剩下的缺口逐個補。裝不裝得成由遊戲判斷（沒有該類型零件會回錯），
             策略不預判庫存——零件掉落是野外/高塔的事。
             ⚠️ 拆一定要排在裝前面：格子滿的時候 installPart 直接回「零件格已滿」。 */
          for (var nk in need) {
            for (var ai2 = 0; ai2 < need[nk] && room > 0; ai2++, room--) {
              out.push({ name: r.cmd, args: { furnaceId: fu2.id, partKey: nk }, ruleId: r.id });
            }
          }
        }
      }
    } else if (r.claimTask) {
      /* 任務是依序的，只有「目前任務」可領。達成就領，無條件、不花資源。 */
      var ctTask = pathVal(state, r.claimTask.panel || 'panels.taskGoal');
      if (ctTask && ctTask.ready) out.push({ name: r.cmd, args: {}, ruleId: r.id });
    } else if (r.taskAssist) {
      /* 順手完成任務（player_strategy.md §6）：只在「不影響練功」的前提下做。
         初版只涵蓋主要策略不會主動做的那一種——升級熔爐零件至 N 級。
         其餘任務（穿裝、強化次數、洗煉次數、鑲寶石、過關…）本來就是練功會做的事，
         達成後由 claimTask 自動領。

         餘裕條件：付完之後餘額仍 ≥ 支出 × spareMult（預設 2）。
         零件等級是全域的（升一次所有熔爐的同種零件一起變強），而任務看的是
         「最高的那一個零件的等級」，所以集中升等級最高的那一種最快達標。 */
      var taCfg = r.taskAssist;
      var taTask = pathVal(state, taCfg.panel || 'panels.taskGoal');
      if (taTask && !taTask.done && !taTask.ready && taTask.type === 'forgePartLevel') {
        var taLv = pathVal(state, taCfg.levels) || {};
        var taCost = pathVal(state, taCfg.costs) || {};
        var taGold = Number(pathVal(state, taCfg.gold || 'view.gold')) || 0;
        var taSpare = (typeof taCfg.spareMult === 'number') ? taCfg.spareMult : 2;
        var taBest = null, taBestLv = -1;
        var taKeys = Object.keys(taLv).sort();
        for (var tki = 0; tki < taKeys.length; tki++) {
          var tk = taKeys[tki], tl = Number(taLv[tk]), tc = Number(taCost[tk]);
          if (!(tl >= 0) || !(tc > 0)) continue;           // 已達上限時遊戲給 null
          if (taGold - tc < taSpare * tc) continue;        // 付完要還有餘裕
          if (tl > taBestLv) { taBest = tk; taBestLv = tl; }
        }
        if (taBest) out.push({ name: 'newforge.upgradePart', args: { partKey: taBest }, ruleId: r.id });
      } else if (taTask && !taTask.done && !taTask.ready && taTask.type === 'forgeFineAuto' && taCfg.furnaces) {
        /* 「在熔爐中將精良裝備設為自動分解」：真人照任務指引點一下熔爐的精良標籤就完成。
           策略原本只會在身上全穿稀有以上時才勾精良（salvageBelowEquipped），
           於是整條任務鏈卡在第 6 個任務 100 小時，後面的傳說裝備獎勵一件都拿不到。
           勾上精良＝照任務字面做；精良裝備在這時早已被換掉（任務 2 是全身精良）。 */
        var taFu = pathVal(state, taCfg.furnaces) || [];
        for (var tfi = 0; tfi < taFu.length; tfi++) {
          if (!taFu[tfi] || taFu[tfi].id === undefined) continue;
          out.push({ name: 'newforge.setQuality', args: { furnaceId: taFu[tfi].id, rarity: 1, on: true }, ruleId: r.id });
          break;                                           // 點一座就算達成
        }
      } else if (taTask && !taTask.done && !taTask.ready && taTask.type === 'socketCount' && taTask.param && taCfg.equipment && taCfg.gems) {
        /* 「鑲嵌 2 顆藍晶石／綠寶石」：指定種類的寶石不在任何偏好段裡，策略平常不會鑲，
           轉換規則還會把它轉掉——任務鏈就卡在第 17 個任務。真人的做法：
           手上有就拿身上最低階的一顆換下來鑲上去；沒有就用同階任意兩顆換一顆（gem.convert）。
           任務達成後由 claimTask 領，之後偏好規則照常把它換回去。
           ⚠️ task-claim 要排在寶石規則前面：同一個決策點先領、再讓 unsocket-off-priority 拆掉。 */
        var tgType = String(taTask.param);
        var tgEq = pathVal(state, taCfg.equipment) || {};
        var tgHeld = pathVal(state, taCfg.gems) || {};
        var tgRow = tgHeld[tgType] || {};
        var tgStockLv = 0;
        for (var tgl in tgRow) if ((Number(tgRow[tgl]) || 0) > 0 && Number(tgl) > tgStockLv) tgStockLv = Number(tgl);
        if (tgStockLv > 0) {
          var tgPick = null;
          var tgSlots = Object.keys(tgEq).sort();
          for (var tgs = 0; tgs < tgSlots.length; tgs++) {
            var tgIt = tgEq[tgSlots[tgs]];
            if (!tgIt || !tgIt.id || !tgIt.sockets) continue;
            for (var tgi = 0; tgi < tgIt.sockets.length; tgi++) {
              var tgG = tgIt.sockets[tgi];
              if (tgG && (tgG.type === tgType || tgG.fused)) continue;   // 融合寶石不拆
              var tgLv = tgG ? (Number(tgG.level) || 1) : 0;   // 空槽 0：最先用
              if (!tgPick || tgLv < tgPick.lv) tgPick = { id: tgIt.id, idx: tgi, lv: tgLv, full: !!tgG };
            }
          }
          if (tgPick) {
            if (tgPick.full) out.push({ name: 'gem.unsocket', args: { itemId: tgPick.id, index: tgPick.idx }, ruleId: r.id });
            out.push({ name: 'gem.socket', args: { itemId: tgPick.id, type: tgType, index: tgPick.idx, level: tgStockLv }, ruleId: r.id });
          }
        } else {
          /* 用最低階、數量最多的別種寶石換：兩顆換一顆，挑最不值錢的。 */
          var tgSrc = null;
          for (var tgt in tgHeld) {
            if (tgt === tgType) continue;
            var tgr = tgHeld[tgt] || {};
            for (var tglv in tgr) {
              var tgn = Number(tgr[tglv]) || 0;
              if (tgn < 2) continue;
              var tglvN = Number(tglv);
              if (!tgSrc || tglvN < tgSrc.lv || (tglvN === tgSrc.lv && tgn > tgSrc.n)) tgSrc = { type: tgt, lv: tglvN, n: tgn };
            }
          }
          if (tgSrc) out.push({ name: 'gem.convert', args: { slots: [{ type: tgSrc.type, lv: tgSrc.lv, n: 2 }], targetType: tgType }, ruleId: r.id });
        }
      }
    } else if (r.equipSetBuild) {
      var esb = planEquipSetBuild(state, r.equipSetBuild, r.id);
      for (var esi = 0; esi < esb.length; esi++) out.push(esb[esi]);
    } else if (r.equipSetSwitch) {
      var ess = planEquipSetSwitch(state, r.equipSetSwitch, r.id, memo, policy);
      for (var esj = 0; esj < ess.length; esj++) out.push(ess[esj]);
    } else if (r.skillPlan) {
      var spOut = planSkills(state, policy, memo, r.id);
      for (var spi = 0; spi < spOut.length; spi++) out.push(spOut[spi]);
    } else if (r.runePlan) {
      var rpOut = planRunes(state, r.runePlan, r.id);
      for (var rpi = 0; rpi < rpOut.length; rpi++) out.push(rpOut[rpi]);
    } else if (r.enchantPriority) {
      /* 依部位可用的附魔類別挑書附上去。

         遊戲規定每個部位只吃一種類別（enchantCatForType：武器/戒指/手套/護腕＝攻擊，
         項鍊/鞋子＝功能，其餘＝防禦），所以 player_strategy.md 的附魔優先序
         其實是**按類別分工**而不是單一排序：
           功能部位 → 生命值(vigor)
           攻擊部位 → 冰凍(ice)
           防禦部位 → 六大屬性抗性，平均分散

         ⚠️ 部位與類別的對應由遊戲的面板欄位提供（equipmentEnchantInfo），
         策略不自己抄一份。抄一份的話遲早跟遊戲脫鉤，而 manualEnchant 只會回
         「XX 只能使用 OO 類附魔」——看報表完全不會發現整條規則從沒生效過。 */
      var eCfg = r.enchantPriority;
      var eEquip = pathVal(state, eCfg.equipment) || {};
      var eInfo = pathVal(state, eCfg.enchantInfo) || {};
      var eBooks = pathVal(state, eCfg.books) || {};
      /* 情境覆寫：項鏈與鞋子平時放經驗與掉寶率，遇菁英／BOSS 生存不足時
         換成生命值與冷卻縮短（player_strategy.md 附魔策略）。
         第一個條件成立的覆寫說了算，其餘類別沿用基本設定。 */
      var byCat = eCfg.byCategory || {};
      for (var ov = 0; ov < (eCfg.overrides || []).length; ov++) {
        var o = eCfg.overrides[ov];
        if (!o || !o.byCategory) continue;
        if (o.when && !testCond(state, o.when)) continue;
        var merged = {};
        for (var mk in byCat) merged[mk] = byCat[mk];
        for (var ok in o.byCategory) merged[ok] = o.byCategory[ok];
        byCat = merged;
        break;
      }
      var spreadCats = {};
      for (var sc = 0; sc < (eCfg.spread || []).length; sc++) spreadCats[eCfg.spread[sc]] = true;

      /* 每個類別各自的游標，讓「平均分散」那種類別（六大抗性）輪流取用，
         而不是把書全押在清單第一個上。 */
      if (!memo.enchantCursor) memo.enchantCursor = {};
      var eQuota = (typeof eCfg.maxPerDecision === 'number') ? eCfg.maxPerDecision : 4;

      for (var esk in eEquip) {
        if (eQuota <= 0) break;
        var eItem = eEquip[esk];
        var info = eInfo[esk];
        if (!eItem || !eItem.id || !info || !info.cat) continue;
        /* cap 0＝普通裝備不能附魔。 */
        var cur = eItem.enchants || [];
        if (!(info.cap > 0)) continue;

        var cands = byCat[info.cat] || [];
        if (!cands.length) continue;
        var has = {};
        for (var hi = 0; hi < cur.length; hi++) if (cur[hi] && cur[hi].key) has[cur[hi].key] = true;

        /* ---- 格子滿了：低順位的換掉，不要就這樣佔一輩子 ----

           ⚠️ 這裡原本是「已放滿就跳過」，於是**第一本掉到的書把格子佔死**。
           實測 2 小時的存檔：鞋子與項鍊各附了 fortune（那是 util 清單的第五順位，
           只因為它是當下唯一有的書），而真人的同部位是 focus + vigor，
           冷卻縮減 48% 對 AI 的 0%。附魔書是隨機掉的，所以「先到先得」等於隨機配置。

           拆是免費的：removeEnchantAt 會把那本書退回庫存（js/item.js，只有精華不退，
           而那筆精華早就花掉了）。所以只要庫存裡有更高順位的書就該換。
           送出拆的指令即可，下一個決策點自然會用更好的那本補上。 */
        if (cur.length >= info.cap) {
          var rmCmd = r.removeCmd;
          if (!rmCmd) continue;                       // 沒宣告拆的能力：維持舊行為
          var bestRank = -1;
          for (var bi2 = 0; bi2 < cands.length; bi2++) {
            if (has[cands[bi2]]) continue;
            if ((Number(eBooks[cands[bi2]]) || 0) < 1) continue;
            bestRank = bi2; break;                    // cands 已是優先序
          }
          if (bestRank < 0) continue;                 // 沒有更好的書可用
          /* 身上最差的那一格：不在清單裡的視為最差（排在清單長度之後）。 */
          var worstIdx = -1, worstRank = -1;
          for (var wi2 = 0; wi2 < cur.length; wi2++) {
            var wk = cur[wi2] && cur[wi2].key;
            var rk = wk ? cands.indexOf(wk) : -1;
            if (rk < 0) rk = cands.length;
            if (rk > worstRank) { worstRank = rk; worstIdx = wi2; }
          }
          if (worstIdx < 0 || bestRank >= worstRank) continue;   // 沒有比較好就別動
          eQuota--;
          out.push({ name: rmCmd, args: { itemId: eItem.id, index: worstIdx }, ruleId: r.id });
          continue;
        }

        var start = spreadCats[info.cat] ? (memo.enchantCursor[info.cat] || 0) : 0;
        var bookKey = null;
        for (var ci2 = 0; ci2 < cands.length; ci2++) {
          var cand = cands[(start + ci2) % cands.length];
          if (has[cand]) continue;
          if ((Number(eBooks[cand]) || 0) < 1) continue;      // 沒書就別送，遊戲只會回「沒有這本書」
          bookKey = cand;
          if (spreadCats[info.cat]) memo.enchantCursor[info.cat] = (start + ci2 + 1) % cands.length;
          break;
        }
        if (!bookKey) continue;

        eBooks[bookKey] = (Number(eBooks[bookKey]) || 0) - 1;  // 同一決策點內不重複用同一本
        eQuota--;
        out.push({ name: r.cmd, args: { itemId: eItem.id, bookKey: bookKey }, ruleId: r.id });
      }
    } else if (r.stageGate) {
      /* 關卡閘門：裝備品質沒到門檻就關掉自動推關，留在原地掛機把裝備換上來。

         對應 player_strategy.md「前期優先生存任務指南」：那份指南的核心是
         **不要讓關卡跑在裝備前面**——推得太深只會一直死，死了就掉不到裝備，
         掉不到裝備就更推不動。先前策略是無條件每 15 秒送一次「開啟自動推關」，
         等於全程一路往前衝，正是指南要防的那件事。

         ⚠️ 覆蓋率只算「身上真的有裝備」的部位。空部位在面板裡是 -1，
         而雙手武器會讓 weapon2 永遠空著——把空部位算進分母的話覆蓋率
         永遠到不了 100%，閘門就變成永久關閉，模擬整場卡在同一關而且看不出原因。 */
      var gCfg = r.stageGate;
      var gStage = Number(pathVal(state, gCfg.stage)) || 0;
      var gRar = pathVal(state, gCfg.equippedRarities) || {};

      var cp = null;
      var cps = gCfg.checkpoints || [];
      for (var gi = 0; gi < cps.length; gi++) {
        if (cps[gi].maxStage === undefined || gStage <= cps[gi].maxStage) { cp = cps[gi]; break; }
      }
      if (cp) {
        var totalSlots = 0, meetSlots = 0;
        for (var gk in gRar) {
          var gv = Number(gRar[gk]);
          if (!(gv >= 0)) continue;                 // -1＝該部位是空的，不列入分母
          totalSlots++;
          if (gv >= (cp.minRarity || 0)) meetSlots++;
        }
        var need = (cp.coverage === undefined) ? 1 : cp.coverage;
        /* need 為 0 代表這一段沒有要求（指南只涵蓋前期，之後交回各強度的推關策略）。 */
        var passGate = (need <= 0) || (totalSlots > 0 && (meetSlots / totalSlots) >= need);

        /* ---- 門檻要是根本達不成，那就不是門檻，是死鎖 ----

           ⚠️ 這一條救的是一個已經發生過兩次、而且兩次都完全沒有徵兆的事故。

           第一次：閘門要求 41~50 關達到 30% 史詩，但掉落表按怪物等級查，
           Lv20~49 的史詩掉落率是 0。101 小時、85,524 次擲骰，史詩一件都沒掉。
           當時補了一支建置期哨兵擋住它。

           第二次（關卡改造之後）：遊戲把掉落的權威從「怪物等級」換成
           「地圖＋關卡」（js/combat.js 的 fieldDropRatesFor），荒漠 1~50 關的
           獨特與史詩掉落率都是 0——而哨兵還在讀舊的 FIELD_DROP_TABLE，
           **沒有失敗，是瞎了**。實測 20 小時 × 5 個 seed 全部退回 34 關，
           10,185 件掉落裡獨特 2 件、史詩 0 件，五個 seed 的關卡一模一樣是 50。

           教訓不是「再補一支更嚴的哨兵」——建置期檢查會跟著權威改變而失效。
           要在**執行期**問遊戲：我停下來刷的這一關，這個品質掉不掉得出來？
           掉不出來就放行，不要站在原地等一個不會來的東西。

           這條規則天生會自己收手（掉落率是有界的、看得見的，與目標達成與否無關），
           不會變成「缺口未補滿就永久凍結」那種反過來的死鎖。
           也刻意只在 passGate 為 false 時才問：達標的情況本來就要放行。 */
        if (!passGate && cp.minRarity > 0 && gCfg.dropRates) {
          var gRates = pathVal(state, gCfg.dropRates);
          /* 面板拿不到（舊存檔、面板改名）時什麼都不做——沉默放行比沉默卡死更難查。 */
          if (gRates && gRates.length > cp.minRarity && !(Number(gRates[cp.minRarity]) > 0)) {
            passGate = true;
          }
        }

        /* park：這一段的安全關卡區間（player_strategy.md 的「安全關卡」建議值）。
           品質沒到門檻時就待在區間裡刷——低於下緣要往前推到區間內，
           高於上緣要退回來。只把自動推關關掉是不夠的：關掉時人在哪就停在哪，
           可能停在一個一直死的關卡，而指南要的是停在「穩定不死、殺得快」的那一段。 */
        /* 卡關重試閘門：上一次菁英／BOSS 沒打過，且「時間沒到」或「還沒變強」，
           就不准再往前送死——回安全關卡刷到條件滿足為止（player_strategy.md 卡關定義）。
           這一條蓋過品質門檻：品質達標也不代表打得過那一關。 */
        if (state.ctx && state.ctx.retryWaiting) passGate = false;

        /* 產出閘門：宣告的目標沒達成，這一關就不算安全關卡。

           前面兩道閘門（裝備品質覆蓋率、卡關重試）量的都是**投入**——身上穿了什麼、
           上次死在哪。但 player_strategy.md 對安全關卡的定義量的是**產出**：
           「能在平均 3 秒內殺死一個敵人」。兩者會脫節：實測有一場全身史詩、沒死過、
           重試閘門也沒攔，卻在關卡 150 之後每分鐘殺 0~1 隻，整整 24 個在線小時
           零掉落零經驗——三道閘門一道都沒響，因為沒有一道在量「有沒有打死東西」。

           量產出的另一個好處是它一次涵蓋所有原因。命中不足、傷害不足、抗性不足，
           任何一項出問題都反映在殺敵速度上，不必替每一個原因各補一條規則。 */
        var reqs = gCfg.requireTargets || [];
        var targetBlocked = false;
        /* 退到底仍擋著的目標，在這張圖內不再擋（見下方 targetRetreat 的 releaseAtFloor）。
           換圖就作廢：出怪密度是地圖的屬性，新地圖要重新量。 */
        var gZone = gCfg.zone ? pathVal(state, gCfg.zone) : undefined;
        var gMemo0 = memo.gate && memo.gate[r.id];
        var floorReleased = null;
        if (gMemo0 && gMemo0.floorRelease) {
          if (gMemo0.floorRelease.zone !== gZone) gMemo0.floorRelease = null;
          else floorReleased = gMemo0.floorRelease.ids;
        }
        for (var rq = 0; rq < reqs.length; rq++) {
          if (floorReleased && floorReleased.indexOf(reqs[rq]) >= 0) continue;
          var dq = state.ctx && state.ctx.deficit && state.ctx.deficit[reqs[rq]];
          /* unknown 不算沒達標。視窗還沒攢滿就退關的話，每次退關都會再觸發一次退關。 */
          if (dq && !dq.unknown && !dq.met) { targetBlocked = true; break; }
        }
        if (targetBlocked) passGate = false;

        /* 生存瓶頸的退回掛機期（updateSurvivalContext）：同一關死了 farmAtDeaths 次，
           player_strategy.md「若仍無效則回退至高 Efficiency 關卡掛機」。
           期間蓋過其餘所有往前推的路徑（品質放行、安全區間下緣、ROI 的刷推輪替、產出閘門退關），
           只做一件事：退到掛機關卡、關掉自動推關。計時器到期就自己解除（有界）。 */
        var survHold = !!(state.ctx && state.ctx.survivalFarm);
        if (survHold) passGate = false;

        /* ============ 裝等斷點優先（Dynamic Farming Stage Selector） ============

           ---- 舊行為做錯了什麼 ----

           checkpoints 的 park 是寫死的關卡區間（前期是 [11,15] / [21,25] /
           [41,45] / [51,59]）。實測 20 小時 × 10 個 seed，5 個 seed 在
           park [41,45] 裡來回震盪整整 20 小時，最後全身 13 件都是「R4 史詩、裝等 1」，
           物攻 334。另外 5 個跨過關卡 50 之後物攻衝到 34,983。

           原因是掉落的裝備等級由 equipmentTierLevel 分段（js/formula.js:1251，
           EQUIP_TIER_SIZE = 50）：關卡 1~49 掉裝等 1、50~99 掉裝等 50。
           **park [41,45] 是一個每一件掉落都是裝等 1 的區間**，而裝等 1 的詞條
           只剩 base（實測 atkFlat 12.0 對 335.4，差 27.95 倍）。

           於是形成閉環死鎖：
             裝備永遠裝等 1 → 戰力上不去 → 過不了關卡 50 的守關 BOSS
             → 品質覆蓋率閘門把它退回 [41,45] → 裝備永遠裝等 1

           三道舊閘門一道都沒響，因為沒有一道在量「我停的地方掉得出有用的裝備嗎」。

           ---- 為什麼不用需求規格裡的效率公式 ----

           規格要的是 (每秒擊退怪物數 × 單隻經驗金幣) / (1 + 死亡率 penalty)。
           那個機制本專案**已經實作過、量過、而且回退了**：
           docs/SIM_HARNESS.md「產出閘門」一節記錄 4 個 seed 的 A/B，
           四種門檻全部輸給不設閘門（中位關卡 160.5 → 136~145.5）。
           原因是離線收益吃的是 stage.best 這個單向棘輪，且隨關卡指數成長，
           退關省下的在線時間換不回那筆損失。

           所以這裡改成量**同一件事的另一面**：不是「這關殺得快嗎」，
           而是「我停的這一段掉得出比身上更好的裝備嗎」。它天生不會叫 AI 退關——
           下限永遠是當前裝等分段的底，退到分段以下只會讓掉落更差。

           ---- 三條規則 ----

           1. 身上裝備的裝等已經落後於當前關卡能掉的 → 這裡值得刷，不要往前衝
           2. 身上裝等已經追平當前分段 → 這一段再刷也拿不到更好的，往斷點推
           3. 退關的地板是**當前分段的底**，不是固定區間；分段之內盡量待在深處
              （關卡愈深品質擲骰愈好，而裝等不變——純賺） */
        var park = cp.park;
        var tierCfg = gCfg.tierPush;
        var tier = tierCfg ? pathVal(state, tierCfg.source) : null;
        var tierFloor = null;
        var tierBand = false;      // park 上緣是否已被拉到裝等分段的頂端（見下方 behind）

        /* ---- 往前推之前先確認撐得住 ----

           ⚠️ 這一條是 Codex 獨立驗證抓出來的，而且抓在最要害的地方。

           實測 seed 20260903：ROI 場 20 小時死 **1,137 次**，對照組只有 49 次（23 倍）。
           角色一路被推到分段深處反覆送死，於是撿不到裝備、也跨不過裝等斷點——
           這個機制反而擋掉了它自己要促成的那件事。

           原因是下面那句 `if (!behind && gain >= minGain) passGate = true`：
           在**第一個裝等分段**（關卡 1~49）裡，掉落的裝等恆為 1，身上的裝等自然也是 1，
           所以 `behind` 永遠是 false——tierPush 於是無條件放行整個第一段，
           把角色一路推到分段深處，完全沒有任何一道閘門在問「你打得動嗎」。

           所以 advanceOk 必須同時管住**兩條**前進路徑（放行推關、以及分段內往前走），
           不能只管其中一條。第一版只管了分段內那條，測出來完全沒有效果。

           只擋前進，不強迫後退——後退交給遊戲自己的死亡退關與 park 下緣。
           多加一個退關來源只會讓歸因變難，而這一層的退關機制已經有兩個了。

           unknown（視窗還沒攢滿）當成不准前進：前進是有風險的動作，
           資料不足時按兵不動即可，下一拍就會有值，不會卡死。 */
        var advanceOk = true;
        var areq = tierCfg && tierCfg.advanceRequiresTargets;
        if (areq && areq.length) {
          for (var ai2 = 0; ai2 < areq.length; ai2++) {
            var dq2 = state.ctx && state.ctx.deficit && state.ctx.deficit[areq[ai2]];
            if (!dq2 || dq2.unknown || !dq2.met) { advanceOk = false; break; }
          }
        }

        if (tier && typeof tier.nextBreakpointStage === 'number') {
          /* 當前分段的底：跌破它，掉落的裝等會退一階，那是換不回來的損失。
             itemLevelHere 就是分段起點（裝等 1 的那一段起點視為關卡 1）。 */
          tierFloor = (tier.itemLevelHere > 1) ? tier.itemLevelHere : 1;

          var behind = (tier.equippedItemLevelMin !== null
            && tier.equippedItemLevelMin < tier.itemLevelHere);
          var gain = Number(tier.breakpointGain) || 0;
          var minGain = (typeof tierCfg.minBreakpointGain === 'number') ? tierCfg.minBreakpointGain : 2;

          /* 追平了、而且跨過斷點有明顯收益 → 放行往前推，不受品質覆蓋率門檻約束。

             ⚠️ 這裡蓋掉的是**品質覆蓋率**，不是卡關重試。retryWaiting 在下面
             仍然會把它關回去——真的打不過的時候往前送死沒有意義，
             那時該做的是微調重試（見 Bottleneck Profiler）。 */
          if (!behind && gain >= minGain && advanceOk) passGate = true;

          /* 落後於當前分段：這一段還有東西可以撿，把 park 上緣拉到分段底部之上。
             舊的固定區間 [41,45] 在這裡會被分段底 [tierFloor, 斷點−1] 取代。 */
          if (behind && park && park.length === 2 && park[1] < tier.nextBreakpointStage - 1) {
            park = [Math.max(park[0], tierFloor), tier.nextBreakpointStage - 1];
            tierBand = true;
          }
        }

        var inPark = !!(park && park.length === 2);
        var parkRetreat = (!survHold && !passGate && inPark && gStage > park[1] && gCfg.retreatCmd);
        if (parkRetreat) {
          out.push({ name: gCfg.retreatCmd, args: { delta: park[1] - gStage }, ruleId: r.id });
        }

        /* ---- 掛機安全關卡：分段之內待在**底部**，不是深處 ----

           ⚠️ 這一段推翻了下方 advanceOn 註解裡的「分段之內往前推是純賺：
           關卡愈深品質擲骰愈好」。那句話在舊制成立（rollRarity 有 stage×0.006
           的連續項），關卡改造之後不成立了：野外掉落改走
           rollFieldDrops → fieldDropRatesFor → ZONE_STAGE_DROP_TABLE 查表
           （js/combat.js:931），粒度是**關卡區間**，區間之內完全相同。

           用遊戲自己的函式量荒漠 100~149 這一段（evaluator 的 tier.farmFloorStage
           就是這樣搜出來的，兩個階梯函式的等值區間取交集）：

             掉落率   R3 10% / R4 1.5%    100 關與 149 關**完全一樣**
             裝等     100                 一樣
             怪物血量 ×25.79              149 關要多花 25.8 倍時間殺一隻
             經驗     ×21.25              成長比血量慢

           ⚠️⚠️ 這裡曾經據此推論「時薪差 20 倍」。**實測不成立**：
           24 小時 × 5 seed 的後 12 小時，對照組 925 隻/時、待在底部 1,042 隻/時，
           只差 13%。瓶頸是每隻怪固定的 RESPAWN_DELAY 0.8 ＋
           FIELD_ENEMY_DEATH_CLEAR_DELAY 2.1 ＝ 2.9 秒（1,241 隻/時的硬上限），
           不是打死一隻要多久——對照組在關卡 189 就吃掉上限的 75%。

           所以底部買到的是「同樣的掉落數、少很多的死亡」，
           代價是每隻怪 21 倍的經驗。詳細的 A/B 見 docs/SIM_HARNESS.md。

           真人的玩法正是這樣：「掛 101、151、201 這種會掉下一級裝備
           且最容易快速殺敵的關卡；材料跟裝備掉落數的權重比等級高，
           等級只是在前者都不缺的情況下盡量能衝就衝高」。

           ---- 掛機點是階梯，不是「能推多深推多深」----

           evaluator 的 farmFloorStage / nextFarmStage 把整張圖切成一串掛機點：
             荒漠 1 → 21 → 40 → 50 → 100 → 150 → 200
             荒漠 1 → 50 → 200 → 250 → 300
           每一格的掉落與裝等都比前一格好，格子**之內**完全相同。
           所以正確的走法是逐格搬家，而不是在格子裡一路走到打不動。

           舊行為是後者：閘門只問「還推得動嗎」，於是角色停在
           **它能存活的最深處**——那正是同一格裡時薪最低的一關。

           ---- 為什麼往上跳而不是用自動推關走 ----

           stageGo 在 [1, min(best, 地圖上限)] 之內是**直接跳**（js/combat.js:993），
           不必逐關重打。所以搬家到已經到過的關卡是零成本的；
           只有超出 best 的那一段才需要自動推關一關一關清。

           ---- 為什麼需要 pushHoldSec ----

           沒有遲滯會震盪：退到底 → 目標達標 → 往上跳 → 打不動 → 退到底 → ……
           而那趟「打不動」正是要消除的浪費。退回來之後先刷一段時間
           （撿裝備、洗詞條、強化）再試。

           遲滯**必須有界**（計時器會到期），不能寫成「變強了才准再試」——
           docs/SIM_HARNESS.md 記過：任何無界的「條件不滿足就改變行為」
           最後都變成死鎖。

           ---- 範圍 ----

           只在**沒有指南安全區間**的關卡段接管（!inPark）。前期那幾個
           寫死的 park 區間是量過的行為，不動它。實際策略裡那是關卡 60 之後，
           而所有觀察到的浪費也都在那之後。 */
        var fpk = gCfg.farmPark;
        var farmParked = false;
        var farmAuto = null;                 // 非 null 時覆寫自動推關的開關
        /* ⚠️ 自己宣告 source，不共用 tierPush 的。兩個機制的生命週期不同——
           tierPush 的 minBreakpointGain=2 在裝等 50 之後就不再成立
           （100→150 只有 1.496 倍），策略遲早會把 tierPush 拿掉，
           那時 farmPark 不該跟著一起失效。 */
        var fpTier = (fpk && fpk.source) ? pathVal(state, fpk.source) : tier;
        if (survHold && gCfg.retreatCmd && gStage > state.ctx.survivalFarmStage) {
          out.push({ name: gCfg.retreatCmd, args: { delta: state.ctx.survivalFarmStage - gStage }, ruleId: r.id });
        }
        if (fpk && !survHold && !inPark && !parkRetreat && gCfg.retreatCmd
          && fpTier && typeof fpTier.farmFloorStage === 'number') {
          if (!memo.gate) memo.gate = {};
          var fgm = memo.gate[r.id] || (memo.gate[r.id] = {});
          var floorS = fpTier.farmFloorStage;
          var nextS = (typeof fpTier.nextFarmStage === 'number') ? fpTier.nextFarmStage : 0;
          var fpBest = Number(fpTier.best) || 0;

          /* ---- 刷與推是兩個交替的階段，不是同一個條件式 ----

             ☠️ 第一版實測大幅退步，錯得很具體，值得寫下來。

             第一版把「往上搬」寫成一個條件式：目標達標且裝等追平才放行，
             而且自動推關的開關完全交給它。結果 24 小時 × 5 seed 全部卡在關卡 64：
               等級中位 335 → 87、最高關卡 198 → 64、物攻 263,079 → 83,071
             （擊殺 +46%、死亡 −27%，所以刷的那一半是對的。）

             原因是 **best 只能靠走出來**。下一格在 50 關之外，而往前走的過程中
             殺敵速度必然會掉下去，一掉就不達標、一不達標就被拉回底部——
             一趟 36 關的走法永遠走不完，best 凍在 64 整整 14 小時。
             「這一分鐘殺得慢」不能當成「放棄這次推關」的理由，真人也不是這樣玩的。

             改成兩個有界的階段輪流，兩邊都只看計時器，沒有任何可能卡住的條件：

               刷（farmSec）  退到這一格的底部，關掉自動推關。掉落與裝備時薪最高的地方
               推（pushSec）  先跳回 best（免費），然後一路開自動推關把前線往前推

             best 是單向棘輪，推進期拿到的每一關都是永久的；刷的時候掉回底部
             不會損失這個進度，下一次推進期一句 stage.go 就回到前線。 */
          if (fgm.fpPhase === undefined) { fgm.fpPhase = 'farm'; fgm.fpAt = now; }
          var farmSec = (typeof fpk.farmSec === 'number') ? fpk.farmSec : 1800;
          var pushSec = (typeof fpk.pushSec === 'number') ? fpk.pushSec : 600;
          var fpSpan = (fgm.fpPhase === 'farm') ? farmSec : pushSec;
          if (now - fgm.fpAt >= fpSpan) {
            fgm.fpPhase = (fgm.fpPhase === 'farm') ? 'push' : 'farm';
            fgm.fpAt = now;
            /* 進推進期時把目標釘死。⚠️ 不能每一拍重讀 nextFarmStage——
               一旦真的推進了下一格，nextFarmStage 就變成再下一格，
               「到站了沒」永遠不成立，推進期只會被計時器收掉。 */
            if (fgm.fpPhase === 'push') fgm.fpGoal = nextS || 0;
          }
          /* 推到目標就提前收工——目的已經達成，再往前是同一格裡最貴的一關。 */
          if (fgm.fpPhase === 'push' && fgm.fpGoal && gStage >= fgm.fpGoal) {
            fgm.fpPhase = 'farm'; fgm.fpAt = now;
          }

          /* ---- 特例：整條推圖流程到頂了 ----

             這張圖沒有更好的掉落區間，而且沒有任何已解鎖、上限更高的圖可以換
             （第五張要 11 轉，打通第四張之後就會落在這裡）。

             這時「待在底部刷掉落」是錯的：唯一還能前進的軸線是**等級**——
             練到 1000 才轉得了生，而轉生才解得開下一張圖。
             而擊殺速率被每隻怪固定的 2.9 秒開銷夾住（見上方 farmPark 的量測），
             每隻經驗卻隨關卡指數成長，所以經驗時薪由**深度**決定。

             所以整條規則讓開，把去留交回原本的閘門（passGate／advanceOn）——
             它們會把角色推到打得動的最深處，那正是這個處境要的。
             ⚠️ 不是「跳到 best 然後不動」：打不動的時候該退的還是要退，
             而那套判斷閘門本來就有。 */
          if (fpTier.zoneCapped) {
            farmAuto = null;                 // 交回 passGate / advanceOn
          } else if (fgm.fpPhase === 'farm') {
            if (gStage > floorS) {
              /* 退回去是免費的（stageGo 在 [1, min(best, 地圖上限)] 之內直接跳）。 */
              out.push({ name: gCfg.retreatCmd, args: { delta: floorS - gStage }, ruleId: r.id });
              farmParked = true;
            }
            farmAuto = false;
          } else {
            var fpJump = Math.min(fpBest, fgm.fpGoal || fpBest);
            if (fpJump > gStage) {
              out.push({ name: gCfg.retreatCmd, args: { delta: fpJump - gStage }, ruleId: r.id });
            }
            /* 推進期不看瞬時的殺敵速度（那正是第一版的死因），
               但卡關重試仍然是硬煞車：真的打不過的時候往前送死沒有意義。 */
            farmAuto = !(state.ctx && state.ctx.retryWaiting);
          }
        }

        /* 動態退關：產出不足而且這一段沒有指南給的安全區間時，自己往回退。

           光把自動推關關掉是不夠的——關掉時人在哪就停在哪，而停下來的地方
           正是那個打不動的關卡。要退回打得動的地方，撿裝備、把命中與傷害拉上來，
           再讓閘門自己重新打開往前推。這是個閉環，不是一次性的判斷。

           ⚠️ everySec 必須 >= 速率目標的 windowSec。退太快的話下一次判斷用的
           還是退關前那個關卡的取樣，會連退好幾階直到視窗換血完畢——
           tests/policy-keys.test.cjs 有哨兵盯著這個關係。

           ⚠️ 沒有「已知安全關卡」這種下限。看起來很自然（不要退到證明過打得動的
           關卡以下），但推關途中視窗會橫跨好幾關，「當時達標」記到的關卡編號
           不見得真的打得動；一旦記錯就成了永遠退不下去的地板，閘門關著、退關被擋，
           整場卡死。改成無條件相信當下的量測：退錯了下一個視窗會把它推回去。 */
        var rtc = gCfg.targetRetreat;
        if (targetBlocked && rtc && gCfg.retreatCmd && !parkRetreat && !farmParked && !survHold) {
          if (!memo.gate) memo.gate = {};
          var gm = memo.gate[r.id] || (memo.gate[r.id] = {});
          var cool = (typeof rtc.everySec === 'number') ? rtc.everySec : 300;
          /* 目標可以自己指定退關間隔（retreatEverySec）：趨勢型目標的視窗只有一分鐘，
             不必像擊殺速率那樣等 5 分鐘換血才能再退。多個目標同時擋住時取最長的，保守。 */
          var blockCool = null;
          for (var bq = 0; bq < reqs.length; bq++) {
            if (floorReleased && floorReleased.indexOf(reqs[bq]) >= 0) continue;
            var bd = state.ctx && state.ctx.deficit && state.ctx.deficit[reqs[bq]];
            if (!bd || bd.unknown || bd.met) continue;
            var bt = policyTargetById(policy, reqs[bq]);
            var bc = (bt && typeof bt.retreatEverySec === 'number') ? bt.retreatEverySec : cool;
            if (blockCool === null || bc > blockCool) blockCool = bc;
          }
          if (blockCool !== null) cool = blockCool;
          var floorStage = Math.max(1, Number(rtc.minStage) || 1);
          /* 動態地板：不得退出當前的裝等分段。

             ⚠️ 這**看起來**就是那個實測失敗的 tierFloors（見下方註解裡的警告：
             24 小時 × 5 seed，關卡中位數 78 → 50，三個 seed 死鎖在關卡 50）。
             差別在於資料來源：舊版的地板是「策略記下來的已知安全關卡」——
             一旦記錯就永遠退不下去。這裡的地板是 equipmentTierLevel 算出來的
             **靜態分段邊界**，與「打不打得動」無關，也不會因為記錯而漂移。
             跌破它一定更差（掉落裝等退一階），所以它只會把退關限制在同一段裡。

             ⚠️⚠️ 但上面那句「不會造成死鎖」是錯的，而且錯得很貴。
             人**正好站在分段底**的時候（gStage === tierFloor），地板等於當前關卡，
             `gStage > floorStage` 恆為 false——退關永遠送不出去。
             分段邊界剛好是 EQUIP_TIER_SIZE 的倍數（50/100/150），而角色推關時
             一定會踩上去，於是那幾關成了吸收態：進得去、出不來。

             實測 sim_ab_forge 8 個 seed：7 個在第 5~18 小時停在關卡 **150 或 100**
             （兩個都是分段邊界），之後 10 小時只殺 56 隻怪。
             關卡 150 的怪物防禦 454,009、血量 14,268,860，而角色物攻 33,797——
             一隻要打 9.5 分鐘。牠們不是打不過，是**打不完**。
             而 stage.go 整場只送了 22 次，因為地板把它擋掉了。

             站在分段底時，這道地板已經沒有東西可以保護：底下那一段本來就更差，
             但「更差的掉落」遠好過「每小時 5.6 隻」。所以只在**分段之內**套用它。 */
          if (tierFloor !== null && tierFloor > floorStage && gStage > tierFloor) floorStage = tierFloor;
          /* ⚠️ 試過在這裡加「不退出當前裝等分段」的地板（tierFloors），實測更差：
             24 小時 × 5 seed，關卡中位數 78 → 50、物攻 4,336 → 716、死亡 11 → 24，
             五個 seed 有三個死鎖在關卡 50。理由就是上面那段註解講的——
             它就是一種「已知安全關卡」下限。動機（掉出分段撿到的裝備弱一個量級）
             是對的，但用地板去擋會直接踩進死鎖。 */
          var coolDone = (gm.lastRetreatAt === undefined || now - gm.lastRetreatAt >= cool);
          if (gStage > floorStage && coolDone) {
            var to = Math.max(floorStage, gStage - Math.max(1, Number(rtc.step) || 5));
            out.push({ name: gCfg.retreatCmd, args: { delta: to - gStage }, ruleId: r.id });
            gm.lastRetreatAt = now;
          }

          /* ---- 退到底還擋著：退關證明了它修不好這個目標 ----

             ☠️ 實測 24 小時 × 5 seed（extreme）：3 個 seed 進冰原後被鎖在**冰原第 1 關**
             10~14 小時，等級、死亡、物攻全部凍結，最後等級 114~146；
             另外 2 個照常推到冰原 79／100，等級 159／237。

             擋住它們的是 fieldCap（場上平均 ≤ 50）。冰原的小怪每波 1~9 隻、平均約 5.5，
             **而且不分關卡**（ZONE_ENCOUNTER.Icefield.mobCount 只有一列 1~9999），
             每 2.6 秒一波——第 1 關和第 80 關一樣擠。再加上遊戲**只有死亡會清場**
             （js/combat.js 的死亡處理：「切關、換圖都不清」），於是：
               場上滿 → 退關 → 怪變弱但沒變少 → 場上還是滿 → 退到第 1 關
               → 第 1 關強到不會死 → 永遠不清場 → 閘門永遠關著
             卡住的三場每分鐘還殺 19~78 隻（killRate 門檻是 5），角色沒有打不動，
             是場上的數字量到了一個退關改變不了的東西。
             沒卡住的兩場每小時死約 30 次，每次死亡清一次場，fieldCap 才量得到低值。

             所以：人已經在退關地板、冷卻也過了（視窗已經換成地板這一關的取樣；
             冷卻 ≥ 視窗由 tests/policy-keys.test.cjs 守著），而**所有**還沒達標的目標
             都列在 releaseAtFloor 裡——那這些目標在這張圖內就不再擋推關。
             只要有一個不在清單裡的目標也沒達標（例如 killRate：在第 1 關都殺不動，
             那是真的太弱），就不放行，維持原本「待在地板刷」的行為。

             放行之後的安全網仍在：killRate 照常擋、死亡會退 10 關並清場、
             卡關重試照常攔。這正是那兩個沒卡住的 seed 走的路。 */
          var relIds = rtc.releaseAtFloor;
          if (gStage <= floorStage && coolDone && relIds && relIds.length) {
            var relAny = false, relOnly = true;
            for (var rr = 0; rr < reqs.length; rr++) {
              var rd = state.ctx && state.ctx.deficit && state.ctx.deficit[reqs[rr]];
              if (!rd || rd.unknown || rd.met) continue;
              relAny = true;
              if (relIds.indexOf(reqs[rr]) < 0) { relOnly = false; break; }
            }
            if (relAny && relOnly) {
              gm.floorRelease = { zone: gZone, ids: relIds.slice(), at: now, stage: gStage };
            }
          }
        }

        var gArgs = {};
        for (var gak in baseArgs) gArgs[gak] = baseArgs[gak];
        /* 一定要是布林值：協議的 on 是 bool，回 undefined 會被 validateCommand 擋下。

           「低於安全區間下緣就往前推」這一條要讓給產出閘門：品質不足時往前推是為了
           進到指南建議的區間，但打不動的時候往前推只會更打不動。 */
        /* ---- 在 park 區間裡要往哪走 ----

           舊語意是「低於下緣才往前推」，也就是進到區間之後就原地不動。
           對寫死的小區間（[11,15]）那沒問題，但 tierBand 把上緣拉到分段頂端
           （例如 [41,99]）之後，原地不動就變成災難：

             實測 seed …076，第 14 小時踏進關卡 51，之後**整整 6 小時停在 51**，
             碎片累積到 157,034 沒有用掉，而對照組同時間已經推到關卡 89。

           分段之內往前推是純賺：裝等不變（同一段），但關卡愈深品質擲骰愈好、
           經驗與金幣也愈多。所以在 tierBand 模式下，目標是推到**上緣**而不是下緣。

           ⚠️ 只在 tierBand 成立時改變語意。寫死的小區間仍照舊——
           那些是「指南建議停在這裡」，不是「這一段隨便你跑」。

           ⚠️⚠️ 上面那句「關卡愈深品質擲骰愈好」在關卡改造之後**已經不成立**
           （掉落改成依關卡區間查表，區間之內完全相同；見上方 farmPark 那段）。
           farmPark 只在 !inPark 的關卡段接管，所以這裡的 tierBand 語意不變——
           兩者的作用範圍是互斥的。 */
        /* ⚠️ park 可以不存在（收尾那一段的 checkpoint 通常沒有），所以取值一定要
           在 inPark 之內。少了這道防護會在「沒有安全區間」的關卡段直接拋錯，
           而那是最常見的一段——tests/sim-policy-targets.test.cjs 抓到過。 */
        /* advanceOk 見上方——它同時管住「放行推關」與「分段內往前走」兩條路徑。
           ⚠️ tierPush 沒設定時 advanceOk 恆為 true，既有策略的行為不變。 */
        /* ⚠️ park 可能是 null（見上方警告），所有取值都要在 inPark 之內做。 */
        var advanceOn = inPark && gStage < (tierBand ? park[1] : park[0]) && !targetBlocked && advanceOk && !survHold;
        /* farmAuto 非 null＝farmPark 接管了這一段（!inPark 時才會發生）。
           它已經把「該待在哪一格」算完了，自動推關只是「還沒走到就繼續走」。 */
        gArgs[gCfg.argKey || 'on'] = (farmAuto !== null) ? !!farmAuto : !!(passGate || advanceOn);
        /* 記下現在是否在推關（自動推關開著）。裝備組切換只在推關時才換。 */
        if (!state.ctx) state.ctx = {};
        state.ctx.pushing = !!gArgs[gCfg.argKey || 'on'];
        out.push({ name: r.cmd, args: gArgs, ruleId: r.id });
      }
    } else if (r.stageSeek) {
      /* ============ 推關手法：找「剛好打得動的最高關」，手動 ±1，固定在那裡 ============

         來源：真人 30 小時遊玩記錄（docs/REAL_PLAY_REFERENCE_2026-11-27.md）。使用者不靠自動推進一路衝，而是
         手動 stage.go ±1（148 次裡 139 次是 ±1）找到「打得動、不會死」的最高關，把自動推進關掉固定在那一關，
         變強了再 +1（很輕鬆時一次 +5、+8、+13），死了或打不動就 −1，並用 goMax 回到剛才的位置。

         取代先前的 stageGate（品質覆蓋率門檻、park 區間、farmPark 的刷／推交替、殺敵速率不足每 5 分鐘退 5 關……）：
         那一整套是模擬器自己長出來的啟發式，真人完全沒有這樣玩。

         狀態：S＝目前認定的「穩定關」（memo.sk.S）。
           死亡    遊戲自己會退關（約 10 關）。這裡把 S 設成「死掉前那一關 − 1」，calmSec 之後回去。
           不穩    requireTargets 有未達標的（殺敵速率、場上數量趨勢、面板 DPS……）→ S 往下 1，每 downEverySec 一次。
           穩定    沒死、目標全達標、沒在卡關重試等待，持續 stableSec → S 往上，每 upEverySec 一次；
                   很輕鬆（殺敵速率遠超門檻、很久沒死）時一次跳 5～10 關。
         自動推進：平常關著。只有「站在最前線（目前＝最高關）、穩定、而且最高關很久沒進步」才開一下——
         遊戲只在整波清完才解鎖下一關，BOSS／菁英關可能需要自動推進踢一腳。 */
      var skCfg = r.stageSeek;
      var skZ = pathVal(state, skCfg.zones || 'panels.gearTier');
      var skNow = Number(state.gameTimeSec) || 0;
      if (skZ && Array.isArray(skZ.zones)) {
        var skCur = null;
        for (var skzi = 0; skzi < skZ.zones.length; skzi++) if (skZ.zones[skzi].key === skZ.zone) skCur = skZ.zones[skzi];
        if (skCur) {
          var sk = memo.sk || (memo.sk = { zone: null, S: skCur.current, lastUp: -1e9, lastDown: -1e9, lastDeathAt: -1e9, deaths: null, lastCur: skCur.current,
            stableSince: skNow, lastBest: skCur.best, lastBestAt: skNow, onAuto: null });
          if (sk.zone !== skCur.key) {                       // 換圖：從這張圖目前的關卡重新找
            sk.zone = skCur.key; sk.S = skCur.current; sk.stableSince = skNow; sk.lastBest = skCur.best; sk.lastBestAt = skNow; sk.lastCur = skCur.current;
          }
          if (skCur.best > sk.lastBest) { sk.lastBest = skCur.best; sk.lastBestAt = skNow; }
          var skMin = Math.max(1, Number(skCfg.minStage) || 1);
          var skTop = Math.min(skCur.best, skCur.maxStage);

          /* 死亡：計數器增加。S 設成死掉前那一關 −1（lastCur 是上一次取樣的關卡，遊戲退關之前的值）。 */
          var skDeaths = Number(peekPath(state, skCfg.deaths || 'panels.battle.lootStats.sources.field.deaths')) || 0;
          if (sk.deaths !== null && skDeaths > sk.deaths) {
            sk.lastDeathAt = skNow;
            sk.S = Math.max(skMin, Math.min(sk.S, sk.lastCur) - 1);
            sk.stableSince = skNow;
          }
          sk.deaths = skDeaths;
          sk.lastCur = skCur.current;

          /* 穩不穩：宣告的目標全部達標（未知＝資料不足，視為還不能判斷，不當作不穩）。 */
          var skBlocked = false, skKill = null;
          var skReq = skCfg.requireTargets || [];
          var skLoadSet = skCfg.loadTargets || [];
          var skByLoad = false, skByOther = false;
          for (var skri = 0; skri < skReq.length; skri++) {
            var skd = state.ctx && state.ctx.deficit && state.ctx.deficit[skReq[skri]];
            if (!skd || skd.unknown) continue;
            if (!skd.met) {
              if (skLoadSet.indexOf(skReq[skri]) >= 0) skByLoad = true; else skByOther = true;
            }
          }

          /* ---- 場上怪物太多而退關：退了沒用就停（skCfg.loadTargets）----

             場上數量的目標（數量上限、增長趨勢）原本跟其他目標一樣：不達標就每 2 分鐘退一關，退到第 1 關為止。
             但怪堆起來有兩種原因：怪太硬（退關會變好）、或單純殺得不夠快（出怪速度與關卡無關，退到哪都一樣滿）。
             實測 96 小時 seed 203661430：第 14 關一次都沒死，卻因為場上 52 隻一路退回第 1 關，
             在第 1 關場上照樣 99/100，於是 48 小時停在荒漠第 1 關、等級 37→59——掉落與經驗都是全圖最差的地方，
             也就永遠變不強，死結。
             改成：因為場上數量連退 loadMaxSteps 關，場上數量卻沒降到起點的 80% 以下＝退關沒用，
             回到開始退的那一關，並在 loadIgnoreSec 內不再因場上數量退關。死亡的退關照舊。 */
          if (skLoadSet.length) {
            if (sk.loadIgnoreUntil && skNow < sk.loadIgnoreUntil) skByLoad = false;
            var skLive = Number(peekPath(state, skCfg.loadLive || 'panels.fieldLoad.live')) || 0;
            if (skByLoad && !skByOther) {
              if (!sk.lr) sk.lr = { startS: Math.max(sk.S, skCur.current), startLive: skLive, steps: 0 };
              var skMaxSteps = (typeof skCfg.loadMaxSteps === 'number') ? skCfg.loadMaxSteps : 5;
              if (sk.lr.steps >= skMaxSteps && skLive >= sk.lr.startLive * 0.8) {
                sk.loadIgnoreUntil = skNow + ((typeof skCfg.loadIgnoreSec === 'number') ? skCfg.loadIgnoreSec : 1800);
                sk.S = Math.max(sk.S, Math.min(sk.lr.startS, skTop));
                sk.lr = null;
                skByLoad = false;
              }
            } else {
              sk.lr = null;
            }
          }
          skBlocked = skByLoad || skByOther;
          var skKd = state.ctx && state.ctx.deficit && state.ctx.deficit[skCfg.killRateTarget || 'killRate'];
          if (skKd && !skKd.unknown && skKd.target > 0) skKill = skKd.value / skKd.target;
          var skCalmSec = (typeof skCfg.calmSec === 'number') ? skCfg.calmSec : 60;
          var skCalm = (skNow - sk.lastDeathAt) >= skCalmSec;
          var skWait = !!(state.ctx && state.ctx.retryWaiting);

          if (skBlocked) {
            sk.stableSince = skNow;
            if (skNow - sk.lastDown >= ((typeof skCfg.downEverySec === 'number') ? skCfg.downEverySec : 120)) {
              sk.S = Math.max(skMin, Math.min(sk.S, skCur.current) - 1);
              sk.lastDown = skNow;
              if (sk.lr) sk.lr.steps++;
            }
          } else if (skCalm && !skWait) {
            var skStableSec = (typeof skCfg.stableSec === 'number') ? skCfg.stableSec : 120;
            if (skNow - sk.stableSince >= skStableSec
                && skNow - sk.lastUp >= ((typeof skCfg.upEverySec === 'number') ? skCfg.upEverySec : 120)
                && skCur.current >= sk.S - 0 && sk.S < skTop) {
              var skStep = 1, skTiers = skCfg.comfort || [];
              var calmFor = skNow - sk.lastDeathAt;
              for (var skti = 0; skti < skTiers.length; skti++) {
                var skT = skTiers[skti];
                var okKill = (skKill === null) ? true : (skKill >= skT.killRateMult);
                if (okKill && calmFor >= skT.calmSec && skT.step > skStep) skStep = skT.step;
              }
              sk.S = Math.min(skTop, sk.S + skStep);
              sk.lastUp = skNow; sk.stableSince = skNow;
            }
          } else {
            sk.stableSince = skNow;
          }
          sk.S = Math.max(skMin, Math.min(sk.S, skCur.maxStage));

          /* 走到 S：只在「穩得住」時往上走；往下退是免費而且該立刻做。 */
          var skDelta = sk.S - skCur.current;
          if (skDelta < 0 || (skDelta > 0 && skCalm && !skBlocked)) {
            if (skDelta !== 0) out.push({ name: r.cmd, args: { delta: skDelta }, ruleId: r.id });
          }

          /* 自動推進：只有站在最前線、穩定、而且最高關很久沒進步才開（踢一腳）。 */
          if (skCfg.autoAdvanceCmd) {
            var skKick = (typeof skCfg.kickAfterSec === 'number') ? skCfg.kickAfterSec : 300;
            var wantAuto = !!(skCur.current >= skCur.best && skCur.best < skCur.maxStage && !skBlocked && skCalm && !skWait && (skNow - sk.lastBestAt) >= skKick);
            if (sk.onAuto !== wantAuto) {
              out.push({ name: skCfg.autoAdvanceCmd, args: { on: wantAuto }, ruleId: r.id });
              sk.onAuto = wantAuto;
            }
          }
          if (!state.ctx) state.ctx = {};
          state.ctx.seekStage = sk.S;
        }
      }
    } else if (r.talentFocus) {
      /* 威能：依清單順序，專注把「第一個還能升的」升滿，再換下一個（player_strategy.md：
         優先將單個天賦升滿）。付不起就等，不要跳去升別的——那會把錢分散成一堆半吊子。

         「還能升」＝遊戲說已開放（轉數夠）且沒滿級。先前每輪把整份清單全送，
         還沒開放的與付不起的全都被回絕（實測 2 小時 1,770 次、96% 失敗）。 */
      var tfCfg = r.talentFocus;
      var tfPanel = pathVal(state, tfCfg.panel || 'panels.talentPlan');
      var tfGold = Number(pathVal(state, tfCfg.gold || 'view.gold')) || 0;
      var tfSoul = tfPanel && Number(tfPanel.soulOrigin) || 0; // 升級另需魔魂本源（數量＝目標等級）
      if (tfPanel && tfPanel.talents) {
        var tfBudget = (typeof tfCfg.maxPerDecision === 'number') ? tfCfg.maxPerDecision : 10;
        var tfIds = [];
        for (var tli = 0; tli < (tfCfg.lists || []).length; tli++) {
          var tfl = (policy.lists && policy.lists[tfCfg.lists[tli]]) || [];
          for (var tlj = 0; tlj < tfl.length; tlj++) tfIds.push(tfl[tlj]);
        }
        var tfLv = {};
        for (var tfi = 0; tfi < tfIds.length && tfBudget > 0; tfi++) {
          var tn = tfPanel.talents[tfIds[tfi]];
          if (!tn || !tn.unlocked || tn.maxed || tn.cost === null) continue;
          var curLv = tn.lv + (tfLv[tfIds[tfi]] || 0);
          if (curLv >= (tfPanel.maxLevel || 10)) continue;
          /* 一輪可以連升好幾級（金幣夠的話），但只升眼前這一個。費用逐級增加，
             同一輪只知道下一級的價錢，所以一級一級來、下一個決策點再算。 */
          if (tn.cost > tfGold || (Number(tn.soulCost) || 0) > tfSoul) break;
          tfGold -= tn.cost;
          tfSoul -= Number(tn.soulCost) || 0;
          tfLv[tfIds[tfi]] = (tfLv[tfIds[tfi]] || 0) + 1;
          tfBudget--;
          out.push({ name: r.cmd, args: { id: tfIds[tfi] }, ruleId: r.id });
          break;
        }
      }
    } else if (r.gemComposeReady) {
      /* 只送「這一階庫存夠合成」的 (種類, 階級)。

         先前用 expand 把「每種有貨的寶石 × 每一階」全展開：合成上限放寬到 10 級之後是 9 階，
         實測 4 小時送了 1.1 萬～2.8 萬次、100% 失敗（「不足 3 顆」「不足 4 顆」），
         指令統計整個被淹掉。需要幾顆由遊戲回答（panels.gemRules.compose），
         同一輪內低階合成出來的會流進高階，所以由低往高逐階預測庫存。 */
      var gcCfg = r.gemComposeReady;
      var gcGems = pathVal(state, gcCfg.gems) || {};
      var gcRules = pathVal(state, gcCfg.rules || 'panels.gemRules') || {};
      var gcNeed = gcRules.compose || {};
      var gcEnabled = gcRules.enabled || {};
      var gcTypes = Object.keys(gcGems).sort();
      for (var gti = 0; gti < gcTypes.length; gti++) {
        var gct = gcTypes[gti];
        if (gcEnabled[gct] === false) continue;
        var cnt = {};
        for (var gl in gcGems[gct]) cnt[gl] = Number(gcGems[gct][gl]) || 0;
        for (var glv = 1; glv < (gcRules.maxLevel || 10); glv++) {
          var gk = Number(gcNeed[glv]);
          if (!(gk > 0)) continue;
          var have = cnt[glv] || 0;
          if (have < gk) continue;
          var made = Math.floor(have / gk);
          cnt[glv] = have - made * gk;
          cnt[glv + 1] = (cnt[glv + 1] || 0) + made;
          out.push({ name: r.cmd, args: { type: gct, level: glv }, ruleId: r.id });
        }
      }
    } else if (r.convertToPreferred) {
      /* 把不在當前偏好段的寶石轉成偏好種類（九宮格轉換）。

         為什麼需要：偏好種類只佔 40 種寶石裡的 5~7 種，掉落又是隨機的，
         所以光靠「挑有貨的鑲」永遠補不滿——實測 3 小時後身上偏好種類只有 5/20 顆，
         其餘全是掉到什麼算什麼。轉換在遊戲裡是同階 1:1、數量不變、不花金幣
         （convertGems，js/item.js），所以這是把既有庫存重新分配，不是憑空生資源。

         排在合成之前：轉換讓同一種類的數量集中，合成才有 3 顆可併，
         鑲上去的階級也才會跟著上去。

         ⚠️ maxSlots / maxPerSlot 是遊戲的九宮格上限（GEM_CONVERT_SLOTS /
         GEM_CONVERT_STACK），寫在策略資料裡；超過的話 convertGems 會在動手前
         整批回絕——一格超標就整批白做，而且不會有徵兆。
         tests/policy-keys.test.cjs 有哨兵盯著這兩個值不得超過遊戲的上限。 */
      var cCfg = r.convertToPreferred;
      var cGems = pathVal(state, cCfg.gems) || {};
      /* 轉換比例由遊戲回答：同階任意 k 顆換 1 顆（先前是 1:1）。
         沒有這份面板時退回 1，行為與舊版相同。 */
      var cK = Number(pathVal(state, cCfg.rules || 'panels.gemRules.convertInput')) || 1;
      var cBand = bandGroups(pickBand(state, cCfg.preferByLevel, cCfg.levelPath), cCfg.preferTypes);
      /* boost：條件成立時，把指定種類插到轉換目標的最前面（各佔 shares 份）。
         用途是缺魔時把雜牌優先轉成吸魔寶石——偏好段描述的是「平常想要什麼」，
         缺魔是另一個軸，寫進每一段 preferByLevel 會讓每段都多一份要同步的副本。 */
      /* 轉換目標是 flat 輪流發（同一種出現幾次就佔幾份），所以 boost 直接排到 flat 最前面。 */
      var cBoost = [];
      for (var cbi = 0; cbi < (cCfg.boost || []).length; cbi++) {
        var cb = cCfg.boost[cbi];
        if (!cb || !cb.type || (cb.when && !testCond(state, cb.when))) continue;
        for (var cbs = 0; cbs < (cb.shares || 1); cbs++) cBoost.push(cb.type);
        cBand.set[cb.type] = true;
      }
      if (cBoost.length) cBand.flat = cBoost.concat(cBand.flat);

      if (cBand.flat.length) {
        var maxSlots = cCfg.maxSlots || 9;
        var maxPerSlot = cCfg.maxPerSlot || 1000;
        var maxCommands = cCfg.maxCommands || 4;

        /* 配額種類（抗性、法力恢復）不是雜牌。
           不排除的話會變成：這條規則把抗性寶石轉成爆傷，socketEmpty 又永遠補不到配額——
           實測 20 小時後身上一顆抗性寶石都沒有，而策略明明要求各鑲一個。 */
        var keepTypes = {};
        for (var kq = 0; kq < (cCfg.quota || []).length; kq++) {
          var kt = cCfg.quota[kq] && cCfg.quota[kq].type;
          if (kt) keepTypes[kt] = true;
        }

        /* 雜牌＝有貨、不在當前偏好段、也不是配額種類。轉換是同階進行的，
           所以每個 (種類, 階級) 各佔一格。

           ⚠️ 遊戲改成「同階任意 k 顆換 1 顆」（先前 1:1）：整個命令裡同一階的總數要 ≥ k，
           只有 1 顆的階級會被回「同階寶石至少需要 2 顆」。實測 4 小時送了 800 多次、82～87% 是這個。
           所以：①同階總數不足 k 的階級整階不送 ②同一階的所有格要去同一個目標，
           不然輪流分配會把同階拆散到不同命令，每個命令裡都只剩 1 顆。 */
        var junk = [], perLv = {};
        for (var jt in cGems) {
          if (cBand.set[jt] || keepTypes[jt]) continue;
          for (var jl in cGems[jt]) {
            var jn = Number(cGems[jt][jl]) || 0;
            var jlv = Number(jl);
            if (jn > 0 && jlv >= 1) {
              var cap = Math.min(jn, maxPerSlot);
              junk.push({ type: jt, lv: jlv, n: cap });
              perLv[jlv] = (perLv[jlv] || 0) + cap;
            }
          }
        }
        junk = junk.filter(function (sl) { return perLv[sl.lv] >= cK; });

        /* 目標在偏好種類之間輪流分配。全部轉成同一種的話，101 段那個
           「一半爆傷、一半六大屬性傷害加成」會被轉成清一色爆傷。

           二換一之後每個目標在每一階拿到的顆數都要是 k 的整數倍，否則那個命令裡同階只剩零頭，
           被遊戲回「同階寶石至少需要 2 顆」。所以以「每 k 顆為一單位」逐單位輪流發給各目標，
           再依序從該階的各格裡扣出來（一格可以被拆給不同目標）。 */
        var buckets = {}, order = [], rot = 0;
        Object.keys(perLv).map(Number).sort(function (x, y) { return x - y; }).forEach(function (lvk) {
          if (perLv[lvk] < cK) return;
          var units = Math.floor(perLv[lvk] / cK), want = {};
          for (var ui2 = 0; ui2 < units; ui2++) {
            var tg = cBand.flat[(rot++) % cBand.flat.length];
            want[tg] = (want[tg] || 0) + cK;
          }
          var slotsAtLv = junk.filter(function (sl) { return sl.lv === lvk; });
          var tgs = Object.keys(want);
          for (var ti2 = 0; ti2 < tgs.length; ti2++) {
            var need2 = want[tgs[ti2]];
            for (var si3 = 0; si3 < slotsAtLv.length && need2 > 0; si3++) {
              var left = slotsAtLv[si3].n;
              if (left <= 0) continue;
              var take2 = Math.min(left, need2);
              slotsAtLv[si3].n = left - take2;
              need2 -= take2;
              if (!buckets[tgs[ti2]]) { buckets[tgs[ti2]] = []; order.push(tgs[ti2]); }
              buckets[tgs[ti2]].push({ type: slotsAtLv[si3].type, lv: lvk, n: take2 });
            }
          }
        });


        /* rebalance：把「已經是偏好種類」的其中一種轉成另一群，直到後者佔到指定比例。

           為什麼需要：201 級起的策略是「把一半的爆傷寶石換成元素屬性傷害加成寶石」。
           但元素寶石在 201 之前一直是雜牌、早就被轉光了，到 201 時庫存是零；
           而爆傷與元素寶石那時都算偏好種類，一般的轉換邏輯不會在兩者之間轉，
           於是 mix 分段永遠挑不到元素寶石——規則看起來設好了，實際整段是空轉。

           只轉 minLevel 以上的：低階元素寶石的加成比爆傷還低，換上去會讓傷害不升反降。 */
        for (var rbi = 0; rbi < (cCfg.rebalance || []).length; rbi++) {
          var rb = cCfg.rebalance[rbi];
          if (!rb || !rb.from || !rb.to || !rb.to.length) continue;
          if (rb.when && !testCond(state, rb.when)) continue;
          var minLv = (typeof rb.minLevel === 'number') ? rb.minLevel : 1;

          var fromByLv = [], fromTotal = 0;
          var fl = cGems[rb.from] || {};
          for (var flk in fl) {
            var flv = Number(flk), fn = Number(fl[flk]) || 0;
            if (flv >= minLv && fn > 0) { fromByLv.push({ lv: flv, n: fn }); fromTotal += fn; }
          }
          var toTotal = 0;
          for (var tti = 0; tti < rb.to.length; tti++) {
            var tl = cGems[rb.to[tti]] || {};
            for (var tlk in tl) if (Number(tlk) >= minLv) toTotal += Number(tl[tlk]) || 0;
          }
          var share = (typeof rb.toShare === 'number') ? rb.toShare : 0.5;
          /* 搬 x 顆只產出 x/k 顆，所以要解 (T + x/k) = share × (F + T − x + x/k)：
             x = (share×(F+T) − T) ÷ (1/k + share×(1 − 1/k))。k=1 時退化成舊公式。 */
          var budget = Math.floor((share * (fromTotal + toTotal) - toTotal) / (1 / cK + share * (1 - 1 / cK)));
          budget -= budget % cK;                           // 只能成對換
          if (budget <= 0) continue;

          fromByLv.sort(function (a, b) { return b.lv - a.lv; });   // 高階先換
          var tIdx = 0;
          for (var fbi = 0; fbi < fromByLv.length && budget > 0; fbi++) {
            var take = Math.min(fromByLv[fbi].n, budget, maxPerSlot);
            take -= take % cK;
            if (take <= 0) continue;
            budget -= take;
            out.push({
              name: r.cmd,
              args: { slots: [{ type: rb.from, lv: fromByLv[fbi].lv, n: take }], targetType: rb.to[tIdx % rb.to.length] },
              ruleId: r.id
            });
            tIdx++;
          }
        }

        var emitted = 0;
        for (var oi = 0; oi < order.length && emitted < maxCommands; oi++) {
          var bSlots = buckets[order[oi]];
          for (var off = 0; off < bSlots.length && emitted < maxCommands; off += maxSlots) {
            out.push({
              name: r.cmd,
              args: { slots: bSlots.slice(off, off + maxSlots), targetType: order[oi] },
              ruleId: r.id
            });
            emitted++;
          }
        }
      }
    } else if (r.unsocketOffPriority) {
      /* 把不符合當前偏好段、或階級低於庫存最高階的寶石拆下來，讓 socket-gems 重鑲。

         為什麼非要有這條：socketEmpty 只填**空槽**，而前期偏好種類根本還沒掉到，
         退而求其次鑲上的雜牌寶石就會把插槽佔死——實測 3 小時後 12 個插槽全是
         貓眼石／堇青石／藍晶石這類，偏好種類 0 顆。等級跨到 51 偏好序整組換掉時，
         身上也不會有任何變化。沒有這條規則，分段偏好序等於裝飾。

         拆寶石在遊戲裡是**免費且無損**的（unsocketGem 直接 addGem 退回庫存，
         js/item.js），所以這是純粹的重新配置，不消耗任何資源。

         ⚠️ 拆與補**必須在同一個決策點成對送出**（replaceWith 指定補的指令）。
         只拆不補的話，空出來的槽會在下一個決策點被 socket-gems 的「沒有偏好種類
         就鑲任何有貨的」退路重新塞回雜牌——實測那樣做 3 小時後偏好種類只有 3/17 顆，
         而且每分鐘都在拆了又鑲。指令是循序派送的，unsocket 先執行，
         接著的 socket 就找得到那個剛空出來的槽。

         兩個安全閥：
         - 補不到**偏好**種類就完全不動（這一條不吃「任何有貨的」退路）。
           拿雜牌換雜牌只是白做工，插槽空著更糟。
         - maxPerDecision 限制單次換的數量，避免一口氣把全身拆光。 */
      var uoCfg = r.unsocketOffPriority;
      var uoEquip = pathVal(state, uoCfg.equipment) || {};
      var uoStock = gemStock(pathVal(state, uoCfg.gems) || {}, uoCfg.minLevelByType);

      /* 偏好種類與 socketEmpty 取自同一份設定，維持單一來源——
         兩邊各寫一份的話，改了其中一份就會變成「拆掉的正是剛鑲上的」無限來回。 */
      var uBand = bandGroups(pickBand(state, uoCfg.preferByLevel, uoCfg.levelPath), uoCfg.preferTypes);
      /* 配額種類（抗性、法力恢復）也算「符合偏好」，否則這裡會把 socketEmpty
         剛依配額鑲上的抗性寶石當成雜牌拆掉，兩條規則每分鐘互相拆台。 */
      for (var uq = 0; uq < (uoCfg.quota || []).length; uq++) {
        var qt = uoCfg.quota[uq] && uoCfg.quota[uq].type;
        if (qt && !uBand.set[qt]) { uBand.set[qt] = true; uBand.flat.push(qt); }
      }
      var uTurn = 0, uCursor = [];
      for (var uc = 0; uc < uBand.groups.length; uc++) uCursor.push(0);

      var swapCmd = uoCfg.replaceWith;
      var quota = (typeof uoCfg.maxPerDecision === 'number') ? uoCfg.maxPerDecision : 2;

      /* ---- mix 的比例平衡（使用者 2026-11-29 的後期分段：吸血／吸魔／爆傷三種平均）----
         mix 只決定「空孔先鑲哪一種」，而上面的條件只換掉不在分段裡的寶石——哪一種先有庫存就先鑲滿，
         之後存到的其他種類永遠換不進去。實測 96 小時：黑曜石 19 顆、石榴石 0 顆，庫存卻有兩顆 9 級石榴石。
         所以分段是 mix 時，各組的鑲嵌數要接近平均：某組比平均多超過 1 顆、另一組比平均少而且有庫存，
         就把多的那組換一顆成少的那組。拆寶石免費無損，這只是重新配置；換完差距縮小，條件自然收斂。 */
      /* 同樣的組在 mix 裡出現兩次（早期分段 [紅寶石],[紅寶石],…）＝那一種佔兩份：先合併、依份數加權，
         否則會算出「紅寶石的第二組永遠是 0 顆」而把紅寶石換成紅寶石，每輪來回。 */
      var mixKeys = [], mixTypes = [], mixWeight = [], mixCount = null, mixTotal = 0;
      var mixGroupOf = function (t) {
        for (var gi = 0; gi < mixTypes.length; gi++) if (mixTypes[gi].indexOf(t) >= 0) return gi;
        return -1;
      };
      var mixShareOf = function (gi) { return mixTotal * mixWeight[gi] / uBand.groups.length; };
      if (uBand.spread && uBand.groups.length > 1 && swapCmd) {
        for (var mgi = 0; mgi < uBand.groups.length; mgi++) {
          var mkey = (uBand.groups[mgi] || []).slice().sort().join('|');
          var mpos = mixKeys.indexOf(mkey);
          if (mpos < 0) { mixKeys.push(mkey); mixTypes.push(uBand.groups[mgi] || []); mixWeight.push(1); }
          else mixWeight[mpos]++;
        }
        if (mixKeys.length > 1) {
          mixCount = mixKeys.map(function () { return 0; });
          for (var mk in uoEquip) {
            var mItem = uoEquip[mk];
            if (!mItem || !mItem.sockets) continue;
            for (var ms = 0; ms < mItem.sockets.length; ms++) {
              var msg = mItem.sockets[ms];
              var mg = msg && !msg.fused && msg.type ? mixGroupOf(msg.type) : -1;
              if (mg >= 0) { mixCount[mg]++; mixTotal++; }
            }
          }
        }
      }

      for (var uk in uoEquip) {
        if (quota <= 0) break;
        var uItem = uoEquip[uk];
        if (!uItem || !uItem.id || !uItem.sockets) continue;
        for (var ui = 0; ui < uItem.sockets.length && quota > 0; ui++) {
          var sg = uItem.sockets[ui];
          if (!sg || sg.fused || !sg.type) continue;          // 空槽與融合寶石不動

          var offPriority = uBand.flat.length > 0 && !uBand.set[sg.type];
          /* socketGem 鑲的是庫存最高階那顆，所以「身上這顆比庫存最高階低」
             就代表重鑲會拿到更好的。這個條件會自然收斂：換上最高階之後就不再成立。 */
          var lowerThanStock = (uoStock.maxLvOf[sg.type] || 0) > (sg.level || 0);
          /* 比例平衡：這顆所屬的組太多，換成最缺而且有庫存的那一組 */
          var balanceTo = null, fromGroup = -1;
          if (mixCount && !offPriority) {
            fromGroup = mixGroupOf(sg.type);
            if (fromGroup >= 0 && mixCount[fromGroup] > mixShareOf(fromGroup) + 1) {
              var bestG = -1;
              for (var bg = 0; bg < mixTypes.length; bg++) {
                if (bg === fromGroup || !(mixCount[bg] < mixShareOf(bg))) continue;
                var hasStock = mixTypes[bg].some(function (t) { return uoStock.stockOf[t] > 0; });
                if (hasStock && (bestG < 0 || mixCount[bg] - mixShareOf(bg) < mixCount[bestG] - mixShareOf(bestG))) bestG = bg;
              }
              if (bestG >= 0) {
                var bl = mixTypes[bestG];
                for (var bt = 0; bt < bl.length; bt++) if (uoStock.stockOf[bl[bt]] > 0) { balanceTo = bl[bt]; break; }
              }
            }
          }
          if (!offPriority && !lowerThanStock && !balanceTo) continue;      // 符合偏好、比例沒失衡、又已是最高階：不動

          /* 補什麼：階級升級的情況補回同一種（才拿得到高階那顆）；
             換掉雜牌的情況照偏好序挑，且不吃「任何有貨的」退路。 */
          var repl = null;
          if (balanceTo) {
            repl = balanceTo;
            mixCount[fromGroup]--;
            mixCount[mixGroupOf(balanceTo)]++;
          } else if (!offPriority) {
            repl = sg.type;
          } else {
            repl = pickGemType(uBand.groups, uTurn, uCursor, uBand.spread, uoStock.stockOf, uoStock.available, false);
            if (repl) uTurn = (uTurn + 1) % uBand.groups.length;
          }
          if (!repl) continue;                                // 補不到偏好種類就不拆

          quota--;
          out.push({ name: r.cmd, args: { itemId: uItem.id, index: ui }, ruleId: r.id });
          if (swapCmd) {
            uoStock.stockOf[repl] = (uoStock.stockOf[repl] || 0) - 1;
            out.push({ name: swapCmd, args: { itemId: uItem.id, type: repl }, ruleId: r.id });
          }
        }
      }
    } else if (r.rerollOffTarget) {
      /* 把身上裝備「不在目標清單裡」的詞條洗掉。

         player_strategy.md 的詞條策略是「以攻擊為主、防禦為輔」，但先前只有戒指與項鍊
         各一條洗煉規則，其餘 11 個部位從來沒洗過——實測身上滿是 defPct／evasion／
         mdefFlat／resFire 這類詞條，攻擊詞條沒幾個。

         目標清單是策略資料（targetAffixes）。⚠️ 清單裡的鍵必須真的存在於遊戲的
         AFFIX_POOL：先前寫了 patk／crit／xpGain／dropRate 四個不存在的鍵，
         送出去只會被遊戲回錯，而且不會有人發現。正確鍵名見 js/data.js 的 AFFIX_POOL。

         洗到什麼由遊戲擲骰決定，策略只負責指出「這條不是我要的」。 */
      var rCfg = r.rerollOffTarget;
      var rEquip = pathVal(state, rCfg.equipment) || {};
      var minRarity = (typeof rCfg.minRarity === 'number') ? rCfg.minRarity : 0;

      /* 目標清單依部位分組（player_strategy.md 裝備詞條洗煉策略）：
         主副手全洗傷害、防具以防禦為主、項鏈戒指以寶石鑲嵌效率／掉寶／經驗為關鍵。
         用同一份清單套 13 個部位是不可能對的——武器根本洗不出防禦詞條，
         而項鏈戒指專屬的 gemEff／loot／xpBonus 放進武器清單也永遠不會出現。

         每組可掛多份清單，各自帶 when 條件（例如爆傷要爆率破 50% 才留）。
         沒有 slots 的組是收尾組，套用在其餘所有部位。 */
      var groupCache = {};
      function wantedFor(slotKey) {
        if (groupCache[slotKey]) return groupCache[slotKey];
        var groups = rCfg.targetGroups;
        var set = {};
        /* 所有宣告過的目標詞條一律視為保留，不管它在不在哪份清單裡。

           ⚠️ 不這樣做，兩條規則會互相打架：rerollForDeficit 好不容易在武器上洗出
           命中率，rerollOffTarget 下一輪就把它洗掉——因為 affixWeapon 這份清單裡
           沒有 hit。實測就是這樣：身上 65 條詞條，命中率 0 條。
           保留集從目標宣告自動長出來，就不會有人忘記同步。 */
        var tg = policy.targets || [];
        for (var tgi = 0; tgi < tg.length; tgi++) {
          if (tg[tgi] && tg[tgi].affixKey) set[tg[tgi].affixKey] = true;
        }
        if (!groups) {
          var single = (policy.lists && policy.lists[rCfg.targetList]) || [];
          for (var si2 = 0; si2 < single.length; si2++) set[single[si2]] = true;
        } else {
          for (var gi2 = 0; gi2 < groups.length; gi2++) {
            var g = groups[gi2];
            if (g.slots && g.slots.indexOf(slotKey) < 0) continue;
            for (var li2 = 0; li2 < (g.lists || []).length; li2++) {
              var entry = g.lists[li2];
              if (entry.when && !testCond(state, entry.when)) continue;
              var lst = (policy.lists && policy.lists[entry.list]) || [];
              for (var ki2 = 0; ki2 < lst.length; ki2++) set[lst[ki2]] = true;
            }
            break;                                   // 第一個對上的組說了算
          }
        }
        groupCache[slotKey] = set;
        return set;
      }

      var capInfo = affixCapInfo(policy, rEquip, state);
      var jewelOwnedSlots = jewelSlotsOf(policy);
      for (var rsk in rEquip) {
        var rItem = rEquip[rsk];
        if (!rItem || !rItem.id || !rItem.affixes) continue;
        if ((rItem.rarity || 0) < minRarity) continue;      // 低品質不值得花精華
        if (jewelOwnedSlots && jewelOwnedSlots.indexOf(rsk) >= 0) continue;   // 首飾交給 jewelPlan
        var wanted = wantedFor(rsk);
        var overCap = capInfo.extra[rItem.id] || {};
        for (var ai = 0; ai < rItem.affixes.length; ai++) {
          var af = rItem.affixes[ai];
          if (!af || !af.key || (wanted[af.key] && !overCap[ai])) continue;   // 在清單裡、也沒超過全身上限就留
          if (af.ancient && rCfg.keepAncient !== false) continue;   // 太古詞條預設不動
          out.push({ name: r.cmd, args: { itemId: rItem.id, affixKey: af.key }, ruleId: r.id });
        }
      }
    } else if (r.attributePlan) {
      var apOut = planAttributes(state, r.attributePlan, memo, r.id);
      for (var api = 0; api < apOut.length; api++) out.push(apOut[api]);
    } else if (r.enhanceStashLock) {
      var esOut = planEnhanceStashLock(state, r.enhanceStashLock, memo, r.id);
      for (var esi = 0; esi < esOut.length; esi++) out.push(esOut[esi]);
    } else if (r.jewelPlan) {
      var jpOut = planJewelry(state, policy, r);
      for (var jpi = 0; jpi < jpOut.length; jpi++) out.push(jpOut[jpi]);
    } else if (r.rerollForDeficit) {
      /* ============ 缺口驅動的洗煉 ============

         rerollOffTarget 是「把不要的洗掉」，它只能被動等遊戲擲出保留清單裡的任一項。
         保留清單有 19 項時，隨便中一項就停手——所以它**永遠不會刻意去取得某一條詞條**。
         這就是命中率一條都沒有的原因：hit 在清單裡（會被保留），但機率只有 1/19，
         而且武器清單裡根本沒有它，洗到還會被洗掉。

         這條規則反過來：目標沒達成時，指定一個部位持續洗，直到那條詞條出現為止。
         等於真人說的「我拿一兩個詞條格去換命中率」——player_strategy.md 寫的
         「超過40級裝備開始可至少搭配1~2條命中率詞條」就是這件事。

         缺口補滿之後規則自動停手，不需要有人回來改清單。 */
      var dCfg = r.rerollForDeficit;
      var dEquip = pathVal(state, dCfg.equipment) || {};
      if (!memo.deficitTries) memo.deficitTries = {};
      var targets = policy.targets || [];

      /* ⚠️ 同一個決策點裡，一件裝備只能被洗一次。

         沒有這道協調時，多個目標會**擠在同一件裝備上**，而且各自挑到同一條犧牲品
         （犧牲品的定義是「第一條不是目標、也不是太古的詞條」，對同一件裝備必然相同）。
         第一條指令洗掉它之後，後面每一條都會被遊戲回「找不到指定的屬性」。

         實測（6 遊戲小時、seed 20260908）：
           reroll-for-deficit 送出 61 次、成功 30 次，**31 次（51%）是這個原因**。
           memo.deficitTries 更直接：jewelXpBonus 28 次有效洗煉全部落在 ring，
           jewelLoot 27 次也全部落在 ring，jewelGemEff 一次都沒被服務到——
           三個目標搶同一件戒指，而 ring2 與項鍊整場沒被碰過。

         而 xpBonus／loot／gemEff 這三條詞條**同一件裝備各只能有一條**
         （AFFIX_POOL 的 slots 是 ring/amulet，minR 4），所以「三個目標擠一件」
         在結構上永遠湊不滿——實測 8 個 seed 的 xpBonus 全部是 0 條。

         改成一件裝備一拍只服務一個目標，三個目標自然散到 ring／ring2／項鍊上。 */
      var deficitUsed = {};

      for (var ti = 0; ti < targets.length; ti++) {
        var tg2 = targets[ti];
        if (!tg2 || !tg2.affixKey) continue;
        var d = state.ctx && state.ctx.deficit && state.ctx.deficit[tg2.id];
        if (!d || d.unknown || d.met) continue;               // 沒缺口就不動

        /* ---- 可洗的部位由遊戲決定，不由策略宣告 ----

           每種詞條只會出現在特定部位（AFFIX_POOL 的 slots），這是遊戲規則。
           策略手寫一份就是抄第二份，抄錯不會有徵兆——實測寫了 weapon（命中率根本
           不能出現在武器上）與 bracers（遊戲的鍵是 wrist），375 次洗煉一條都沒出來。

           改成從 panels.equip.affixRules 讀。策略只宣告「我要哪一條詞條」，
           「它能長在哪裡」是遊戲的事。日後加新目標也不必再查一次部位表。 */
        var rules = pathVal(state, dCfg.affixRules || 'panels.equip.affixRules') || {};
        var allowRule = rules[tg2.affixKey];
        var allowSlots = allowRule && allowRule.slots ? allowRule.slots : null;

        /* 候選部位＝身上所有部位，交集遊戲允許的那些。
           策略仍可用 slots 進一步縮小範圍，但不能擴大——擴大只會洗到洗不出來的地方。

           ---- 犧牲哪一格是策略決定，不是隨便挑 ----

           同一條詞條通常有好幾個部位可以洗出來（命中率有 7 個），而那些部位的詞條格
           價值差很多。player_strategy.md：「項鏈戒指是裝備中的關鍵，其中最關鍵的為
           寶石鑲嵌率，其次為掉寶率與經驗加成」——把首飾的一格拿去換命中率，
           等於用最貴的格子付帳。

           avoidSlots 是硬排除，preferSlots 是排序偏好（沒列到的排在後面）。
           兩者都用遊戲的部位鍵（AFFIX_POOL 的 slots 用的那一套），不是裝備欄位鍵，
           免得又出現 bracers/wrist 這種對不上的抄寫錯誤。 */
        var avoid = tg2.avoidSlots || [];
        var prefer = tg2.preferSlots || [];
        var slots = [];
        for (var sk3 in dEquip) {
          var itC = dEquip[sk3];
          if (!itC || !itC.slot) continue;
          if (allowSlots && allowSlots.indexOf(itC.slot) < 0) continue;
          if (avoid.indexOf(itC.slot) >= 0) continue;
          if (tg2.slots && tg2.slots.indexOf(sk3) < 0 && tg2.slots.indexOf(itC.slot) < 0) continue;
          if (allowRule && allowRule.minR !== null && (itC.rarity || 0) < allowRule.minR) continue;
          /* 裝備等級 ≤ gateLevel 的裝備洗不出這條詞條（AFFIX_LEVEL_GATES，例如屬性抗性 200 級前不出現）。 */
          if (allowRule && allowRule.gateLevel > 0 && (Number(itC.level) || 0) <= allowRule.gateLevel) continue;
          slots.push(sk3);
        }
        /* 依偏好排序。沒列到的一律排在列到的後面；同組之間用部位鍵排序，
           確保決定論——object 的鍵順序不該影響結果。 */
        slots.sort(function (x, y) {
          var px = prefer.indexOf(dEquip[x].slot); if (px < 0) px = prefer.length;
          var py = prefer.indexOf(dEquip[y].slot); if (py < 0) py = prefer.length;
          if (px !== py) return px - py;
          return x < y ? -1 : (x > y ? 1 : 0);
        });
        /* 要湊到幾條。affixCount 目標的 atLeast 本身就是數量下限，不必再寫一次
           maxAffixes——寫兩次遲早對不上，而對不上的症狀是「洗到一半就停」。 */
        var want = (typeof tg2.maxAffixes === 'number') ? tg2.maxAffixes
          : (tg2.kind === 'affixCount' ? (Number(tg2.atLeast) || 1) : 1);
        /* 先數身上已經有幾條。夠了就不再洗——這是「拿一兩個詞條格去換」的上限，
           不是「全身都洗成這個」。 */
        var have = 0;
        for (var s1 = 0; s1 < slots.length; s1++) {
          var itA = dEquip[slots[s1]];
          if (!itA || !itA.affixes) continue;
          for (var a1 = 0; a1 < itA.affixes.length; a1++) {
            if (itA.affixes[a1] && itA.affixes[a1].key === tg2.affixKey) have++;
          }
        }
        if (have >= want) continue;

        /* 挑一個還沒有這條詞條的部位來洗。同一個部位試太多次仍洗不出來，就跳過它——
           有些詞條在某些部位的詞條池裡根本不存在，硬洗只會無限燒精華，而且沒有徵兆。
           放棄次數記在 memo 並由 report 回報，不靜靜放棄。 */
        var maxTries = (typeof tg2.maxTriesPerSlot === 'number') ? tg2.maxTriesPerSlot : 40;
        for (var s2 = 0; s2 < slots.length; s2++) {
          var slotKey2 = slots[s2];
          var itB = dEquip[slotKey2];
          if (!itB || !itB.id || !itB.affixes || !itB.affixes.length) continue;
          if ((itB.rarity || 0) < (dCfg.minRarity || 0)) continue;
          if (deficitUsed[itB.id]) continue;                  // 這一拍已經有別的目標在洗它了
          if (jewelSlotsOf(policy) && jewelSlotsOf(policy).indexOf(slotKey2) >= 0) continue;   // 首飾交給 jewelPlan

          var hasIt = false;
          for (var a2 = 0; a2 < itB.affixes.length; a2++) {
            if (itB.affixes[a2] && itB.affixes[a2].key === tg2.affixKey) { hasIt = true; break; }
          }
          if (hasIt) continue;

          /* 試次以「目標 + 部位 + 這件裝備」為鍵。換了裝備就重新算——
             新裝備的詞條池可能不一樣，拿舊裝備的失敗次數判它死刑是錯的。

             ⚠️ 只有「真的洗到了」才算一次。策略層看不到指令結果，但看得到詞條有沒有變：
             送出去的洗煉若因為精華不足被遊戲擋下，這件裝備的詞條組合不會變。
             不這樣分辨的話，資源不足的空轉會把試次燒光，然後永久放棄這個部位——
             實測 832 次嘗試有 579 次（70%）是資源不足，於是所有部位都在沒洗到半次的
             情況下被判死刑，整條規則等於沒作用。 */
          var sig = [];
          for (var a4 = 0; a4 < itB.affixes.length; a4++) {
            sig.push((itB.affixes[a4] && itB.affixes[a4].key) || '?');
          }
          sig = sig.join(',');

          var tryKey = tg2.id + '|' + slotKey2 + '|' + itB.id;
          var rec2 = memo.deficitTries[tryKey];
          if (!rec2) rec2 = memo.deficitTries[tryKey] = { n: 0, sig: sig };
          else if (rec2.sig !== sig) { rec2.n++; rec2.sig = sig; }   // 詞條變了＝上一次真的洗了
          if (rec2.n >= maxTries) continue;

          /* 洗掉這件上面第一條「不是目標、也不是太古」的詞條。
             選第一條而不是挑最沒用的：策略層沒有評價詞條好壞的能力，
             那是遊戲的事；硬要挑就會變成在 harness 裡寫遊戲數值判斷。 */
          var victim = null;
          for (var a3 = 0; a3 < itB.affixes.length; a3++) {
            var af3 = itB.affixes[a3];
            if (!af3 || !af3.key) continue;
            if (af3.key === tg2.affixKey) continue;
            if (af3.ancient && dCfg.keepAncient !== false) continue;
            victim = af3.key; break;
          }
          if (!victim) continue;

          deficitUsed[itB.id] = true;
          out.push({ name: r.cmd, args: { itemId: itB.id, affixKey: victim }, ruleId: r.id });
          break;                                              // 一次只專注一個部位
        }
      }
    } else if (r.upgradePriority) {
      /* 強化資源分配：每個品質有各自的強化上限，身上最高品質的部位不設上限。

         為什麼不是「只強化最高品質」：低階裝也得打得動，關卡推不過去就掉不到更好的裝備，
         那是死結。所以低階裝要強到「夠用」為止。

         為什麼不是「全部一視同仁」：低階裝遲早被換掉，換掉時強化等級一起消失。
         先前每個部位各一條規則、不分品質一律強化，前期把碎片與金幣全砸在藍裝上，
         實測 2 小時內 2,268 次強化呼叫回「資源不足」，就是這樣被吸乾的。

         上限表 capByRarity 以品質索引取值（R0 起算），是**策略資料**，可直接在
         policy JSON 調整。身上最高品質不套上限——那是最終會留下的裝備，
         材料本來就該集中在它身上（player_strategy.md 各強度的 +20/+35/+50/+60 目標）。 */
      var uCfg = r.upgradePriority;
      /* 主力技能存錢中（見 skillSavePlan）：這一輪不強化，把金幣留給技能。 */
      if (state.ctx && state.ctx.skillSave > 0) continue;
      var uRarities = pathVal(state, uCfg.equippedRarities) || {};
      var uEquip = pathVal(state, uCfg.equipment) || {};
      var capTable = uCfg.capByRarity || [];

      var maxRarity = -1;
      for (var rk in uRarities) {
        var rv = Number(uRarities[rk]);
        if (rv > maxRarity) maxRarity = rv;
      }
      /* hardCap：所有部位一律不超過這個等級（不分品質、不給最高品質豁免）。
         給第 2、3 套的便宜維護用——強化到 +10 的材料與金幣都很少，再往上就該留給第 1 套。
         minRarity：低於它的不強化（普通／精良強化了也是丟掉）。 */
      var hardCap = (typeof uCfg.hardCap === 'number') ? uCfg.hardCap : null;
      var minRar = (typeof uCfg.minRarity === 'number') ? uCfg.minRarity : 0;
      /* 先挑出「這一輪有資格被強化」的部位：有裝備，而且（是身上最高品質，或還沒到該品質的上限）。 */
      var uEligible = [], uSurplus = [];
      var uGate = enhanceGateInfo(state, uEquip);
      for (var sk in uRarities) {
        var eqItem = uEquip[sk];
        if (!eqItem || !eqItem.id) continue;
        var slotRarity = Number(uRarities[sk]);
        if (hardCap !== null) {
          if (slotRarity < minRar || (eqItem.upgrade || 0) >= hardCap) continue;
          uEligible.push({ slot: sk, item: eqItem, lv: eqItem.upgrade || 0 });
          continue;
        }
        /* 目標等級（§11.1）：每件有自己的目標，沒達標就是合格；所有件都達標了才進「餘裕」階段（見迴圈後）。 */
        var tgtCap = enhanceTargetFor(eqItem, uCfg.targets);
        if (tgtCap !== null) {
          /* 被強化門檻擋住的（+20／+30／+40 起要 1／2／3 條強化成功率，見 enhanceGateOk）當成「這一輪不用管」，不然會一直送必定被拒的指令。 */
          if (!enhanceGateOk(uGate, eqItem.upgrade || 0)) continue;
          if ((eqItem.upgrade || 0) >= tgtCap) { uSurplus.push({ slot: sk, item: eqItem, lv: eqItem.upgrade || 0 }); continue; }
          uEligible.push({ slot: sk, item: eqItem, lv: eqItem.upgrade || 0 });
          continue;
        }
        if (slotRarity !== maxRarity) {
          /* 非最高品質：查上限表。表上沒列到的品質視為不強化，
             避免「忘了填就變成無限強化」這種靜默的資源黑洞。 */
          var cap = (typeof capTable[slotRarity] === 'number') ? capTable[slotRarity] : 0;
          if ((eqItem.upgrade || 0) >= cap) continue;
        }
        uEligible.push({ slot: sk, item: eqItem, lv: eqItem.upgrade || 0 });
      }
      /* 強化門檻（見 enhanceGateOk）：過不了的部位這一輪不列入，資源留給其他部位或技能。
         要在「平均強化」之前濾掉——否則卡在門檻的部位會一直是最低水位，整條階梯跟著停。 */
      var uGate = enhanceGateInfo(state, uEquip);
      uEligible = uEligible.filter(function (e) { return enhanceGateOk(uGate, e.lv); });

      /* ---- 平均強化（uCfg.even）----

         先前是每個部位各自一路強化到上限：身上最高品質的部位不設上限，於是碎片與金幣全灌在
         表單排在前面的那幾件（實測胸甲 +17、腿甲 +12，武器與戒指還是 +0），而武器與首飾才是
         輸出的來源。強化等級換裝時歸零，集中在少數幾件也等於押寶它們不會被換掉。

         改成「階梯」：所有有資格的部位先一起到 +1，再一起到 +2……；每一輪只有「等級低於本輪目標」
         的部位可以被強化，所以沒有哪一件能跑到別人前面。資源不夠時，由優先序決定誰先拿到：
         武器與首飾（主要輸出）→ 手套、腰帶 → 各部位防具。

         階梯的單位（step）：一般是 1（最平均）；超過 highFrom（預設 20）之後強化會失敗、失敗損失半數材料，
         身上沒有「強化成功率」詞條時仍以 1 為單位（逐件逐級確認，不一次拉高目標把材料押在失敗上），
         有的話可以放寬到 stepHighWithSuccess。 */
      /* 全身都達標了：資源還有就繼續往上平均推（舊行為），不要閒置。 */
      if (uCfg.targets && !uEligible.length && uSurplus.length) uEligible = uSurplus;
      var ev = uCfg.even;
      if (ev && uEligible.length) {
        var evFloor = Infinity;
        for (var ei = 0; ei < uEligible.length; ei++) if (uEligible[ei].lv < evFloor) evFloor = uEligible[ei].lv;
        var hasSucc = false;
        if (ev.successAffix) {
          for (var sek in uEquip) {
            var sit = uEquip[sek];
            if (!sit || !sit.affixes) continue;
            for (var sai = 0; sai < sit.affixes.length; sai++) {
              if (sit.affixes[sai] && sit.affixes[sai].key === ev.successAffix) { hasSucc = true; break; }
            }
            if (hasSucc) break;
          }
        }
        var evHigh = (typeof ev.highFrom === 'number') ? ev.highFrom : 20;
        var evStep = (evFloor >= evHigh)
          ? (hasSucc ? (Number(ev.stepHighWithSuccess) || 1) : (Number(ev.stepHigh) || 1))
          : (Number(ev.stepLow) || 1);
        var evTarget = (Math.floor(evFloor / evStep) + 1) * evStep;
        var evGroups = ev.priority || [];
        var evRank = function (slot) {
          for (var gi2 = 0; gi2 < evGroups.length; gi2++) if (evGroups[gi2].indexOf(slot) >= 0) return gi2;
          return evGroups.length;
        };
        uEligible = uEligible.filter(function (e) { return e.lv < evTarget; });
        /* 同一組內先強化等級低的，再照部位名排序——決定論，不依賴物件鍵順序。 */
        uEligible.sort(function (a, c) {
          var d = evRank(a.slot) - evRank(c.slot);
          if (d) return d;
          if (a.lv !== c.lv) return a.lv - c.lv;
          return a.slot < c.slot ? -1 : (a.slot > c.slot ? 1 : 0);
        });
      }
      for (var ui2 = 0; ui2 < uEligible.length; ui2++) {
        var uArgs = {};
        for (var ak in baseArgs) uArgs[ak] = baseArgs[ak];
        uArgs[uCfg.argKey || 'itemId'] = uEligible[ui2].item.id;
        out.push({ name: r.cmd, args: uArgs, ruleId: r.id });
      }
    } else if (r.equipByPower) {
      /* ============ 換裝：問遊戲哪一件真的比較強 ============

         這條取代 bestPerSlot 的字典序比較 [品質, 裝等, 太古數, 評分]。

         ---- 為什麼一定要換掉 ----

         實測 20 小時 × 10 個 seed：5 個 seed 最後全身 13 件都是「R4 史詩、裝等 1」，
         物攻 334、等級 54、卡在關卡 42 整整 20 小時動不了。
         另外 5 個跨過關卡 50 之後物攻直接衝到 34,983。

         原因是字典序把**品質**排在**裝等**前面。而遊戲的掉落分段
         （equipmentTierLevel，js/formula.js:1251，EQUIP_TIER_SIZE=50）是
         關卡 1~49 掉裝等 1、50~99 掉裝等 50，同時詞條數值 =
         (基礎值 + 每級成長×(裝等−1)) × 品質倍率。實測同一條 atkFlat：

             裝等 1 → 裝等 50   ×27.95
             R2 → R5（裝等 1）   ×2.29

         **品質排在裝等前面，等於用一個 ×2.3 的因子否決一個 ×28 的因子。**
         一件 R4 裝等 1 會把整個部位鎖死，直到同品質的新裝等掉落為止。

         ---- 那品質的價值跑到哪去了 ----

         沒有不見。品質決定插槽數與詞條數（R4 三槽四詞條、R5 四槽五詞條），
         而那些在 computeStats 裡本來就算得到，會如實反映在戰力差上。
         差別只在於它現在是**一個可以被別的因子超越的加分**，而不是否決權。

         插槽變少與強化歸零這兩件無法由 computeStats 反映的成本，
         由評估器折算成 need 門檻（見 evaluator.js 的 evalSlotUpgrades）。

         ---- 策略在這裡做什麼 ----

         只做一件事：把評估器標記為 worth 的部位送出換裝指令。
         誰比較強是遊戲算的，不是這裡判斷的。 */
      var epCfg = r.equipByPower;
      var epTable = pathVal(state, epCfg.source);
      if (epTable) {
        /* 決定論：物件的鍵順序不該影響送出的指令順序。 */
        var epSlots = [];
        for (var epk in epTable) epSlots.push(epk);
        epSlots.sort();

        var epQuota = (typeof epCfg.maxPerDecision === 'number') ? epCfg.maxPerDecision : 13;
        /* ⚠️ 同一件背包裝備不得同時被送去兩個部位。

           評估器是**逐部位獨立**精算的，所以一只好戒指必然同時成為 ring 與 ring2
           的最佳候選（武器主副手同理）。兩條指令都送出去的話，遊戲會先把它裝到
           ring、再把同一件裝到 ring2——舊的 equipItem 不檢查，兩個欄位就指向同一個
           物件，存檔寫成兩份、讀回來變成兩個共用 id 的獨立物件，那件裝備從此
           不能強化／洗煉／卸下（resolveItem 回「ambiguous item id」）。

           實測 84 個模擬存檔有 74 個含重複 id。遊戲端已改成「移動」語意
           （js/player.js equipItem），但策略也不該送這種指令——第二條必然是
           把第一條的成果搬走，等於白花一個決策額度。
           舊的 bestPerSlot 規則本來就有這道 used 去重，換成評估器時漏掉了。 */
        var epUsed = {};
        /* ---- 保住關鍵詞條（epCfg.keepAffixes）----
           評估器的增幅只算輸出與存活，算不到「強化成功率」這種不影響戰力、卻決定能不能強化的詞條。
           身上的這類詞條若會因為換裝而少於下限，就不換那個部位。
           實測 96 小時批次：有 seed 一度強化到 +30（代表洗出過強化成功率），後來換了「更強」的戒指，詞條跟著沒了，
           強化門檻（當時 +15 起要有這條；12-08 起 +20 起 1 條）從此擋住全身。 */
        var epKeep = epCfg.keepAffixes || [];
        var epEquip = epKeep.length ? (pathVal(state, epCfg.equipment || 'panels.inv.equipment') || {}) : {};
        var epHave = {};
        var epCountOn = function (it, key) {
          var n = 0;
          for (var ai = 0; it && it.affixes && ai < it.affixes.length; ai++) if (it.affixes[ai] && it.affixes[ai].key === key) n++;
          return n;
        };
        for (var eki = 0; eki < epKeep.length; eki++) {
          var ekk = epKeep[eki].key; epHave[ekk] = 0;
          for (var eqs in epEquip) epHave[ekk] += epCountOn(epEquip[eqs], ekk);
        }
        var epKeepBlocks = function (slotKey) {
          var cur = epEquip[slotKey];
          for (var kb = 0; kb < epKeep.length; kb++) {
            var kk = epKeep[kb].key, n = epCountOn(cur, kk);
            if (n > 0 && epHave[kk] - n < (Number(epKeep[kb].min) || 1)) return true;
          }
          return false;
        };
        /* ---- 首飾品質優先（epCfg.jewelRarity，使用者 2026-11-29）----
           「項鍊及戒指因為傳說品質有更優秀的詞條，即便等級較低也可以考慮先換」：強化成功率、寶石鑲嵌率等
           關鍵詞條只出在傳說以上的首飾，首飾不是傳說就連洗都洗不出來。評估器只算當下的輸出與存活，
           100 級史詩首飾會一直擋住 50 級傳說——實測 seed 467 三件首飾都是史詩，強化成功率洗不出來，
           全身卡在強化門檻 +14。
           ① 身上首飾低於 minRarity、背包有 ≥ minRarity 的：先換上（裝等最高、同裝等取品質高者）。
           ② 身上已經 ≥ minRarity：評估器提議換成低於 minRarity 的首飾就不採納（否則兩條規則來回翻）。 */
        var jr = epCfg.jewelRarity || null;
        var jrSlotOf = { ring: 'ring', ring2: 'ring', amulet: 'amulet' };
        var jrEquip = jr ? (pathVal(state, epCfg.equipment || 'panels.inv.equipment') || {}) : {};
        if (jr) {
          /* 候選來自評估器面板的 jewelCands（{ ring:[…], amulet:[…] }，已依裝等排好），不讀整份背包清單。 */
          var jrC = pathVal(state, jr.candidates || 'panels.eval.jewelCands') || {};
          var jrBag = [].concat(jrC.ring || [], jrC.amulet || []);
          var jrMin = Number(jr.minRarity) || 5;
          var jrSlots = ['ring', 'ring2', 'amulet'];
          for (var jsi = 0; jsi < jrSlots.length && epQuota > 0; jsi++) {
            var jsk = jrSlots[jsi], jcur = jrEquip[jsk];
            if (jcur && (Number(jcur.rarity) || 0) >= jrMin) continue;
            if (epKeep.length && epKeepBlocks(jsk)) continue;
            var jbest = null;
            for (var jbi = 0; jbi < jrBag.length; jbi++) {
              var jc = jrBag[jbi];
              if (!jc || !jc.id || epUsed[jc.id] || jc.slot !== jrSlotOf[jsk]) continue;
              if ((Number(jc.rarity) || 0) < jrMin) continue;
              if (!jbest || jc.level > jbest.level || (jc.level === jbest.level && jc.rarity > jbest.rarity)
                || (jc.level === jbest.level && jc.rarity === jbest.rarity && jc.id < jbest.id)) jbest = jc;
            }
            if (!jbest) continue;
            epQuota--;
            epUsed[jbest.id] = true;
            out.push({ name: r.cmd, args: { itemId: jbest.id, slotKey: jsk }, ruleId: r.id });
          }
        }
        /* ---- 主手換雙手武器的那一批，不再換副手 ----
           評估器逐部位獨立精算，副手的候選是以「主手維持現狀」算出來的。同一批若先把雙手武器裝進主手
           （遊戲會卸下副手），再把新副手裝上，遊戲會把剛裝上的雙手武器卸下（js/player.js），主手空了由
           自動穿裝塞進背包裡的雜魚武器；下一輪又提議同樣兩條，無限循環。
           實測 2026-12-11 全天手動 12 小時 6 個 seed：來回 3～116 次，最長持續 9 小時，循環期間魔攻掉到 1/6；
           來回越多的 seed 前期進度越慢。修羅雙持只允許「雙手＋雙手」，所以副手候選也是雙手武器時照送。
           排序保證 weapon 在 weapon2 之前處理。 */
        var epMainTwoHand = false;
        for (var epi = 0; epi < epSlots.length && epQuota > 0; epi++) {
          var ep = epTable[epSlots[epi]];
          if (!ep || !ep.itemId || !ep.worth) continue;
          if (epUsed[ep.itemId]) continue;
          if (epSlots[epi] === 'weapon2' && epMainTwoHand && !ep.candTwoHand) continue;
          if (epKeep.length && epKeepBlocks(epSlots[epi])) continue;
          if (jr && jrSlotOf[epSlots[epi]]) {
            var jcur2 = jrEquip[epSlots[epi]];
            if (out.some(function (c) { return c.ruleId === r.id && c.args && c.args.slotKey === epSlots[epi]; })) continue;
            if (jcur2 && (Number(jcur2.rarity) || 0) >= (Number(jr.minRarity) || 5)
              && (Number(ep.candRarity) || 0) < (Number(jr.minRarity) || 5)) continue;
          }
          /* 額外的最低增幅門檻。評估器的 worth 已經扣掉插槽與強化成本，
             這裡是策略自己再加一道——換裝會讓寶石與附魔重來一輪，
             增幅太小的話換來換去的間接成本大於帳面收益。

             ⚠️ 階級判準（forcedByTier）豁免這道門檻。那條規則的前提就是
             「當下的帳面增幅不算數」——候選是裸的、詞條是隨機骰的，而那些都能
             事後補回來；它比的是洗不掉的品質與裝等。用當下增幅再擋一次，
             等於把那條規則整個廢掉（實測那些換裝的 gain 多半是負的）。 */
          if (!ep.forcedByTier
            && typeof epCfg.minGainPct === 'number' && ep.gain < epCfg.minGainPct) continue;
          epQuota--;
          epUsed[ep.itemId] = true;
          if (epSlots[epi] === 'weapon' && ep.candTwoHand) epMainTwoHand = true;
          out.push({ name: r.cmd, args: { itemId: ep.itemId, slotKey: epSlots[epi] }, ruleId: r.id });
        }
      }
    } else if (r.rerollByRoi) {
      /* ============ 邊際效益驅動的洗煉 ============

         舊的兩條洗煉規則各有一半的答案，合起來仍然不完整：
           rerollOffTarget    「洗掉不在保留清單裡的」——被動，永遠不會主動去追某條詞條
           rerollForDeficit   「補到目標為止」——主動，但只認宣告過的目標

         兩者都要有人先寫下「什麼是好詞條」。這條規則不需要：
         好壞由 ctx.roi 排序（來自評估器的 ΔDPS/ΔEHP），犧牲哪一條由
         panels.eval.equippedAffixes 的邊際貢獻決定——兩邊都是遊戲算的。

         ---- 動作 ----

         1. 取 ROI 第一名的詞條與它建議的部位
         2. 在那個部位上找出邊際貢獻最低的一條詞條當犧牲品
         3. 只有「第一名的增幅 > 犧牲品的損失 + 門檻」時才送出洗煉

         第 3 點是這條規則不會空轉的原因：洗煉是隨機的，期望值不划算就不要洗。
         門檻會隨止損水位放寬（資源見底時要求更高的增幅才動手）。

         ⚠️ 洗煉的結果由遊戲擲骰，這裡只決定「犧牲哪一格」。
         策略仍然沒有能力指定要洗出什麼——那本來就不是玩家能決定的事。 */
      var rrCfg = r.rerollByRoi;
      var roi = state.ctx && state.ctx.roi;
      var eqAff = pathVal(state, rrCfg.equippedAffixes);
      var rrEquip = pathVal(state, rrCfg.equipment) || {};
      var rrCap = affixCapInfo(policy, rrEquip, state);

      if (roi && roi.best && eqAff) {
        /* 止損：資源見底時把門檻乘上去（＝更少動手），而不是直接停手。
           完全停手會讓「資源不足」變成一個永久狀態——不洗就不會變強，
           不變強就推不過去，推不過去就掉不到資源。 */
        var sl = state.ctx.stopLoss;
        var gate = roi.minGainPct * (sl ? sl.gainMultiplier : 1);

        /* ---- 排序名次要落在「有被探測過的部位」上 ----

           評估器為了省 computeStats，只對前幾名的宿主部位探「身上這條詞條值多少」
           （probeTopSlots）。而它挑前幾名用的是**未加權**的增幅，這裡的排序卻是
           **依敗因加權**過的——兩份名次不一定同一個。

           不處理的話，第一名的部位剛好沒被探到時，eqAff[tgtSlot] 是 undefined，
           規則直接靜靜地什麼都不做。那種失效不會有任何徵兆，只會在報表上看到
           「reroll-by-roi 送出 0 次」，而看報表的人會以為是門檻設太高。

           所以往下找第一個「有被探到」的名次。找不到就是這一拍真的沒東西可洗。 */
        var pick = null;
        for (var rri = 0; rri < roi.ranked.length; rri++) {
          var cand2 = roi.ranked[rri];
          if (cand2.score < gate) break;              // 已排序，後面只會更低
          if (rrCap.cap && typeof rrCap.cap[cand2.key] === 'number' && (rrCap.counts[cand2.key] || 0) >= rrCap.cap[cand2.key]) continue;   // 全身已達上限（policy.affixMaxCount）
          if (jewelSlotsOf(policy) && jewelSlotsOf(policy).indexOf(cand2.slotKey) >= 0) continue;   // 首飾交給 jewelPlan
          if (eqAff[cand2.slotKey]) { pick = cand2; break; }
        }
        if (!pick) pick = null;

        var tgtSlot = pick ? pick.slotKey : null;
        var affList = tgtSlot ? eqAff[tgtSlot] : null;
        var tgtItem = tgtSlot ? rrEquip[tgtSlot] : null;

        if (pick && affList && affList.length && tgtItem && tgtItem.id) {
          /* 身上已經有這條詞條就不必洗了——洗出第二條同名詞條遊戲會擋，
             而且 ROI 表算的是「多一條」的價值，不是「多兩條」。 */
          var already = false;
          for (var rai = 0; rai < affList.length; rai++) {
            if (affList[rai].key === pick.key) { already = true; break; }
          }

          if (!already) {
            /* ---- 犧牲品：淨收益最大的那一條 ----

               淨收益 = 洗出新詞條的收益 − 犧牲掉這一條的損失。

               ⚠️ 收益不是常數，它**取決於犧牲的是哪一種位置**。
               遊戲規則（js/item.js rerollSingleAffix）：「太古與否只看位置」——
               洗太古位置只換詞條種類，永遠維持太古，而太古的數值走另一條乘算路徑
               （baseV × AFFIX_MAX_VALUE_MULT × ANCIENT_AFFIX_VALUE_MULT，與 roll 無關）。
               所以同一次洗煉落在太古位置上的期望收益明顯較高，
               而評估器現在把兩種都算給我們（score / scoreAncient）。

               先前這裡只比損失、而且直接跳過太古位置，於是一批「保證滿值」的格子
               被永久閒置：實測 8 個存檔的 47 個太古位置有 49% 放著遊戲權重 <= 1 的詞條
               （生命值 0.05、法力值 0.075、生命恢復 0.6 這一類）。

               keepAncient 仍然預設為真——放行是策略要明確宣告的事。 */
            /* ---- 宣告過的詞條目標不得被當成犧牲品 ----

               ⚠️ 這是一個結構性的洞，不是小瑕疵。犧牲品純粹以 ΔDPS/ΔEHP 的損失挑，
               而**價值不出現在戰鬥面板上的詞條損失恆為 0**——luck、gemEff、loot、
               xpBonus、enhanceSuccess、cdr 全部如此。於是它們永遠是損失最小的那一條，
               也就永遠第一個被洗掉：reroll-by-roi 系統性地拆掉 reroll-for-deficit
               剛湊起來的東西，兩條規則整場互相拆台。

               實測 24 小時 × 5 seed：gemEff / loot / xpBonus 三個目標都宣告了
               atLeast 3，結果全身合計只有 2 / 5 / 3 條。

               所以只要某個宣告過的詞條目標「再少一條就不達標」，那條就不准動。
               waiting（前提不成立，例如幸運值只在神話裝以上才算數）不保護——
               那時它本來就不該佔位置。 */
            var rrProtect = {};
            var rrTgts = (policy.targets || []);
            for (var rti = 0; rti < rrTgts.length; rti++) {
              var rt = rrTgts[rti];
              if (!rt || !rt.affixKey || typeof rt.atLeast !== 'number') continue;
              var rtd = state.ctx && state.ctx.deficit && state.ctx.deficit[rt.id];
              if (!rtd || rtd.waiting) continue;
              if (rtd.value === null || rtd.value <= rt.atLeast) rrProtect[rt.affixKey] = true;
            }

            var victimAf = null, victimNet = -Infinity;
            for (var raj = 0; raj < affList.length; raj++) {
              var af2 = affList[raj];
              var isAnc = !!af2.ancient;
              if (isAnc && rrCfg.keepAncient !== false) continue;
              if (rrProtect[af2.key]) continue;
              var loss = (af2.lossOffPct || 0) * roi.weights.offense
                + (af2.lossEhpPct || 0) * roi.weights.ehp;
              var gain = isAnc
                ? ((typeof pick.scoreAncient === 'number') ? pick.scoreAncient : pick.score)
                : pick.score;
              var net = gain - loss;
              /* 決定論：淨收益相同時以鍵名決勝，不讓陣列順序以外的東西影響結果。 */
              if (net > victimNet || (net === victimNet && victimAf && af2.key < victimAf.key)) {
                victimNet = net; victimAf = af2;
              }
            }

            /* 淨期望增益。這是整條規則的守門員：
               新詞條的價值必須明顯高於被犧牲那條，而且高出門檻。 */
            if (victimAf && victimNet >= gate) {
              out.push({ name: r.cmd, args: { itemId: tgtItem.id, affixKey: victimAf.key }, ruleId: r.id });
            }
          }
        }
      }
    } else if (r.upgradeByRoi) {
      /* ============ 強化：先確認付得起，再決定強化誰 ============

         ---- 實測動機 ----

         一場 20 小時的模擬送了 52,465 次 item.upgrade，其中 51,353 次（98%）
         遊戲回「資源不足」。舊規則（upgradePriority）只看品質上限表，
         完全不看戶頭裡有沒有錢，於是：
           - 每個決策點對 13 個部位各送一次，絕大多數必定落空
           - 少數成功的那幾次把資源打散在「即將被換掉」的部位上
             （強化等級在換裝時一起蒸發）

         ---- 兩道閘門 ----

         1. **付得起**：panels.eval.resources.upgradesAffordable < 門檻就整條停手。
            這不是保守，是把資源攢到能真的做完一次投資為止。
         2. **值得投**：正要被換掉的部位不強化（評估器說那個部位有 worth 的候選）。
            強化等級換裝時歸零，往那裡投等於直接丟掉。

         品質上限表（capByRarity）沿用舊規則的語意，仍然是策略資料。 */
      var urCfg = r.upgradeByRoi;
      /* 主力技能存錢中（見 skillSavePlan）：這一輪不強化，把金幣留給技能。 */
      if (state.ctx && state.ctx.skillSave > 0) continue;
      var urAfford = pathVal(state, urCfg.affordPath);
      var urNeed = (typeof urCfg.minAffordable === 'number') ? urCfg.minAffordable : 1;
      /* 逐部位的付款能力。有這張表時整體門檻只當粗閘，實際由每個部位自己決定——
         一個部位付不起不該讓全身停工（見 evaluator.js evalResources 的實測說明）。 */
      var urSlotAfford = urCfg.affordableSlots ? pathVal(state, urCfg.affordableSlots) : null;

      /* null／NaN＝還算不出成本（開局沒有裝備）。當成「先別強化」——
         這一條每個決策點都會重來，晚幾秒沒有代價。 */
      if (typeof urAfford === 'number' && isFinite(urAfford) && urAfford >= urNeed) {
        var urRarities = pathVal(state, urCfg.equippedRarities) || {};
        var urEquip = pathVal(state, urCfg.equipment) || {};
        var urPlan = pathVal(state, urCfg.slotUpgrades) || {};
        var urCap = urCfg.capByRarity || [];

        var urMaxRarity = -1;
        for (var urk in urRarities) {
          var urv = Number(urRarities[urk]);
          if (urv > urMaxRarity) urMaxRarity = urv;
        }

        /* 決定論：鍵順序不該決定資源花在誰身上。 */
        var urSlots = [];
        for (var urk2 in urRarities) urSlots.push(urk2);
        urSlots.sort();
        /* 目標等級（§11.1）：只要還有任何一件沒達自己的目標，這一輪就只強化「沒達標」的，而且等級最低的先——
           不得有 +0。全部達標之後回到下面舊的規則（品質上限、全域詞條放寬）。 */
        var urTgt = urCfg.targets || null, urBelow = false;
        if (urTgt) {
          /* 被強化門檻擋住的（+20／+30／+40 起要 1／2／3 條強化成功率，見 enhanceGateOk）不算「沒達標」，否則那一件永遠達不了標、整條規則就永遠只剩它。 */
          var ubGate = enhanceGateInfo(state, urEquip);
          for (var ub = 0; ub < urSlots.length; ub++) {
            var ubi = urEquip[urSlots[ub]];
            if (!ubi || !ubi.id) continue;
            var ubt = enhanceTargetFor(ubi, urTgt);
            if (ubt !== null && (ubi.upgrade || 0) < ubt && enhanceGateOk(ubGate, ubi.upgrade || 0)) { urBelow = true; break; }
          }
          if (urBelow) urSlots.sort(function (a, c) {
            var la = (urEquip[a] && urEquip[a].upgrade) || 0, lc = (urEquip[c] && urEquip[c].upgrade) || 0;
            return (la - lc) || (a < c ? -1 : 1);
          });
        }

        var urQuota = (typeof urCfg.maxPerDecision === 'number') ? urCfg.maxPerDecision : 4;
        var urGate = enhanceGateInfo(state, urEquip);
        for (var uri = 0; uri < urSlots.length && urQuota > 0; uri++) {
          var urSlot = urSlots[uri];
          var urItem = urEquip[urSlot];
          if (!urItem || !urItem.id) continue;
          /* 強化門檻（見 enhanceGateOk）：+20／+30／+40 起要身上 1／2／3 條強化成功率。 */
          if (!enhanceGateOk(urGate, urItem.upgrade || 0)) continue;

          /* 這一格現在付得起嗎。付不起就跳過**這一格**，不是停掉整條規則。 */
          if (urSlotAfford && urSlotAfford[urSlot] === false) continue;

          /* 這個部位馬上要換掉：強化等級會一起蒸發，別投。 */
          var urPlanned = urPlan[urSlot];
          if (urPlanned && urPlanned.worth) continue;

          var urRar = Number(urRarities[urSlot]);
          var urItemTgt = urBelow ? enhanceTargetFor(urItem, urTgt) : null;
          if (urBelow && urItemTgt !== null) {
            if ((urItem.upgrade || 0) >= urItemTgt) continue;          // 這件已達自己的目標：這一輪留給還沒達標的
          } else if (urBelow) {
            continue;                                                   // 目標表管不到的低品質：先讓位
          } else if (urRar !== urMaxRarity) {
            var urLimit = (typeof urCap[urRar] === 'number') ? urCap[urRar] : 0;
            if ((urItem.upgrade || 0) >= urLimit) continue;
          }

          /* ---- 極端強化是虧的：先把全身推到同一個水位 ----

             強化成本是指數的（碎片 8×1.35^等級），而成功率在 +17 之後觸底 30%，
             失敗還要付半額。裝等 100、無成功率加成的期望碎片：
               +25 累計 440,754   +30 累計 2,004,659   +35 累計 9,017,264
             **把一件從 +32 推到 +35 要 5,357,090 碎片，那足夠把 12 個部位從 +0
             推到 +25**。而戰力上 +35 對 +25 是 ×1.22（一件），同樣的材料換到的是
             ×1.22（十二件）。

             例外：帶著**全域型詞條**的裝備值得推更高——
               gemEff（寶石鑲嵌效率）放大**全身**已鑲嵌寶石（formula.js 的
                 gemMult = 1 + gemEff/100，不是只加強自己）；
               enhanceSuccess（強化成功率）直接降低自己後續每一級的期望成本
                 （+40% 時推到 +35 的總成本降到 56%）。
             兩條都只出現在戒指與項鍊、史詩以上——那個部位群天生就是特別投資的目標。 */
          var urMax = (typeof urCfg.maxUpgrade === 'number') ? urCfg.maxUpgrade : Infinity;
          var urGlobalKeys = urCfg.globalAffixKeys || [];
          if (urGlobalKeys.length && urItem.affixes) {
            for (var ugi = 0; ugi < urItem.affixes.length; ugi++) {
              var uga = urItem.affixes[ugi];
              if (uga && uga.key && urGlobalKeys.indexOf(uga.key) >= 0) {
                urMax = (typeof urCfg.maxUpgradeGlobalAffix === 'number')
                  ? urCfg.maxUpgradeGlobalAffix : urMax;
                break;
              }
            }
          }
          if ((urItem.upgrade || 0) >= urMax) continue;

          urQuota--;
          var urArgs = {};
          for (var urak in baseArgs) urArgs[urak] = baseArgs[urak];
          urArgs[urCfg.argKey || 'itemId'] = urItem.id;
          out.push({ name: r.cmd, args: urArgs, ruleId: r.id });
        }
      }
    } else if (r.forgeCraft) {
      // 新版策略僅執行裝備配方；不再用低階寶石失敗製造資源。
      var cfg = r.forgeCraft, pan = pathVal(state, cfg.source);
      var gold = Number(pathVal(state, cfg.gold)) || 0;
      var ratio = typeof cfg.goldRatio === 'number' ? cfg.goldRatio : 0.5;
      if (pan && pan.unlocked && pan.forge && !pan.forge.crafting && pan.forge.operation === 'equip') {
        if (pan.placed > 0 && pan.placed < pan.slotsNeeded) {
          out.push({name:'forge.unloadAll',args:{},ruleId:r.id});
        } else if (pan.placed >= pan.slotsNeeded) {
          if (pan.rate && pan.rate.cost <= gold * ratio) out.push({name:'forge.start',args:{},ruleId:r.id});
        } else {
          var rarities = (cfg.rarities || [10,7,6]).slice().sort(function (a,b) {return b-a;});
          for (var fi=0; fi<rarities.length; fi++) {
            var candidate = pan.equip && pan.equip[rarities[fi]];
            if (!candidate || candidate.count < pan.slotsNeeded || candidate.cost > gold*ratio) continue;
            var picks=[candidate.top[0].id];
            candidate.low.forEach(function (it) {if (picks.length<pan.slotsNeeded && picks.indexOf(it.id)<0) picks.push(it.id);});
            if (picks.length!==pan.slotsNeeded) continue;
            picks.forEach(function (id) {out.push({name:'forge.placeItem',args:{itemId:id},ruleId:r.id});});
            out.push({name:'forge.setStones',args:{count:Math.min(candidate.maxStones,pan.dustOwned)},ruleId:r.id});
            out.push({name:'forge.start',args:{},ruleId:r.id});
            break;
          }
        }
      }
    } else if (r.upgradeParts) {
      /* ---- 零件升級：全域乘數，優先於任何其他熔爐操作 ----

         零件等級存在 factory.partLevels，是**全域**的——升一次所有熔爐的同種零件
         一起變強（js/newforge.js newForgeUpgradePart 只改 partLevels，不動熔爐存檔）。
         而它直接決定精華／碎片／寶石的產出率。

         實測 24 小時 × 5 seed：AI 的零件全部停在 1 級（newforge.upgradePart 這條
         指令一次都沒送過），真人是 extractLens 5 / gemCollector 6 / scrapForge 4。
         結果分解件數 24,586 對 46,921、結局精華存量 12 對 11,932——
         而精華不夠正是「40% 的詞條是垃圾卻洗不掉」的病因：
         洗煉送出 12,328 次只成功 24.8%，失敗的 8,507 次全是「資源不足（需要精華 5）」。

         只升**這座策略真的在用的**零件（mix 宣告的那幾種），照宣告順序輪流升，
         每個決策點最多送一條——成本會隨等級變，同一拍連送兩次第二次多半空轉。
         成本由遊戲給（panels.newforge.partUpgradeCosts），策略不重算；
         goldRatio 是保留閥，金幣同時要餵強化與背包擴充。 */
      var upCfg = r.upgradeParts;
      var upLevels = pathVal(state, upCfg.levels) || {};
      var upCosts = pathVal(state, upCfg.costs) || {};
      var upGold = Number(pathVal(state, upCfg.gold)) || 0;
      var upRatio = (typeof upCfg.goldRatio === 'number') ? upCfg.goldRatio : 0.5;
      var upKeys = upCfg.parts || [];
      /* 等級最低的先升：全域乘數之間先補短板，比把單一種類推到頂划算。
         同級時照宣告順序，維持決定論。 */
      var upBest = null, upBestLv = Infinity, upBestOrd = Infinity;
      for (var ui = 0; ui < upKeys.length; ui++) {
        var uk = upKeys[ui];
        var ulv = Number(upLevels[uk]);
        var ucost = Number(upCosts[uk]);
        if (!(ulv >= 0) || !(ucost > 0)) continue;      // 已達上限時遊戲給 null
        if (ucost > upGold * upRatio) continue;
        if (ulv < upBestLv || (ulv === upBestLv && ui < upBestOrd)) {
          upBest = uk; upBestLv = ulv; upBestOrd = ui;
        }
      }
      if (upBest) out.push({ name: r.cmd, args: { partKey: upBest }, ruleId: r.id });
    } else if (r.resumeBest) {
      /* ---- 被打回去就直接切回來，不要重打一遍 ----

         野外死亡會退 FIELD_DEATH_STAGE_RETREAT（目前 10）關。這件事**本身不是損失**，
         因為關卡可以自由切（stage.goMax 一步跳回 min(best, 地圖上限)）——
         真人就是這樣玩的：BOSS 打不過立刻退 20 關掛機，覺得能打了馬上切回去。

         損失的是「沒切回去」。實測 20 小時死 456 次、每次退 10 關，而 stage.go 只送了
         36 次、stage.goMax **一次都沒送過**——角色老老實實把那 10 關重打一遍，
         一次約 3 分鐘。把兩邊的速率放在一起看就知道為什麼推不動：
           清怪推關 +3.4 關/分（每波 +1 關 × 自動推關開著 70% 的時間）
           死亡退關 −3.8 關/分（0.382 次/分 × 10 關）
         淨值是負的，20 小時大半在做白工。

         ⚠️ 不能無條件切回去，否則就是站在打不過的關卡反覆送死。判準沿用既有的
         **卡關重試閘門**（ctx.retryWaiting）：上一次沒打過、而且「時間沒到或還沒變強」
         時不准回去——那正是「覺得能挑戰了」這句話已經實作好的版本。
         另外還要求宣告的目標達標，語意與 stageGate.requireTargets 一致。 */
      var rbCfg = r.resumeBest;
      var rbStage = Number(pathVal(state, rbCfg.stage)) || 0;
      var rbBest = Number(pathVal(state, rbCfg.best)) || 0;
      var rbGap = (typeof rbCfg.minGap === 'number') ? rbCfg.minGap : 3;
      var rbOk = rbBest - rbStage >= rbGap;
      if (rbOk && state.ctx && state.ctx.retryWaiting) rbOk = false;
      var rbReq = rbCfg.requireTargets || [];
      for (var rbi = 0; rbi < rbReq.length && rbOk; rbi++) {
        var rbD = state.ctx && state.ctx.deficit && state.ctx.deficit[rbReq[rbi]];
        /* unknown 不算達標：資料不足時不要往前跳，下一拍就有值。 */
        if (!rbD || rbD.unknown || !rbD.met) rbOk = false;
      }
      if (rbOk) out.push({ name: r.cmd, args: baseArgs, ruleId: r.id });
    } else if (r.switchZone) {
      /* ---- 打通一張圖就換下一張 ----

         關卡改造之後每張地圖都是有限關卡（荒漠 200、冰原 300、沼澤 400、
         亡靈山脈 500）。打到頂之後 js/combat.js 會把 current 夾在 maxStage、
         設 mapComplete 並停止出怪——**推關指令照送、遊戲照回 ok，但關卡再也不動**。
         沒有這條規則的話 AI 會在荒漠 200 關永久停住而且完全沒有徵兆。

         觸發條件刻意保守：**只有當前這張圖真的打通了才換**。
         換過去是從那張圖的第 1 關重新開始（怪物倍率更高、掉落裝等歸 1），
         短期一定是退步；在還推得動的時候換等於自己找罪受。
         打通之後則沒有別的選擇——留在原地是零產出。

         目標取「已解鎖、且上限比當前這張高」之中 order 最小的那一張：
         照設計順序走一階，不跳關。解鎖與否一律由遊戲的 isZoneUnlocked 回答。 */
      var szCfg = r.switchZone;
      var szZones = pathVal(state, szCfg.zones) || [];
      var szCur = null;
      for (var szi = 0; szi < szZones.length; szi++) {
        if (szZones[szi] && szZones[szi].key === pathVal(state, szCfg.currentZone)) szCur = szZones[szi];
      }
      if (szCur && szCur.maxStage > 0 && (szCur.best || 0) >= szCur.maxStage) {
        var szNext = null;
        for (var szj = 0; szj < szZones.length; szj++) {
          var sz = szZones[szj];
          if (!sz || !sz.unlocked) continue;
          if (!(sz.maxStage > szCur.maxStage)) continue;
          if (!szNext || sz.order < szNext.order) szNext = sz;
        }
        if (szNext) out.push({ name: r.cmd, args: { zoneKey: szNext.key }, ruleId: r.id });
      }
    } else if (r.argsList) {
      /* 同一條規則要送多組固定參數（例如三個品質各設一次）。 */
      for (var m = 0; m < r.argsList.length; m++) {
        out.push({ name: r.cmd, args: resolveArg(state, r.argsList[m]), ruleId: r.id });
      }
    } else if (r.expand) {
      /* 逐項跨乘。展開後每一條都是獨立指令，能不能成立由遊戲判斷——
         點數不足、素材不夠、前置未達一律由 runCommand 回錯，策略不預判。 */
      var combos = [{}];
      for (var e = 0; e < r.expand.length; e++) {
        var spec = r.expand[e];
        var cands = expandCandidates(state, policy, spec);
        var next = [];
        for (var a = 0; a < combos.length; a++) {
          for (var b = 0; b < cands.length; b++) {
            var merged = {};
            for (var kk in combos[a]) merged[kk] = combos[a][kk];
            merged[spec.key] = cands[b];
            next.push(merged);
          }
        }
        combos = next;
      }
      for (var q = 0; q < combos.length; q++) {
        var args = {};
        for (var bk in baseArgs) args[bk] = baseArgs[bk];
        for (var ck in combos[q]) args[ck] = combos[q][ck];
        out.push({ name: r.cmd, args: args, ruleId: r.id });
      }
    } else {
      out.push({ name: r.cmd, args: baseArgs, ruleId: r.id });
    }
    memo.lastAt[r.id] = now;
    if (r.once) memo.fired[r.id] = true;
    /* 推塔煞車的嘗試計數（見 updateTowerPush） */
    if (policy.towerPush && memo.towerPush && r.id === (policy.towerPush.rule || 'tower-auto')) memo.towerPush.tries++;
  }
  /* 封魔塔進行中，遊戲會整批拒絕「變更戰鬥配置」類指令（panels.equipRules.locked 由遊戲回答）。
     送了只會多一堆「BOSS 戰中不可變更戰鬥配置」的拒絕，把報表淹掉。 */
  /* 面板是選用的（沒宣告 equipRules 的策略就沒有），缺值不算失效路徑。 */
  var lockedNow = peekPath(state, 'panels.equipRules.locked');
  var lockedAfterStart = peekPath(state, 'panels.equipRules.lockedWhenTower');
  if (lockedNow || lockedAfterStart) {
    var kept = [], towerStarted = false;
    for (var oi = 0; oi < out.length; oi++) {
      var nm = out[oi].name;
      if (lockedNow && lockedNow[nm]) continue;
      /* 這一批裡 tower.startAuto／tower.start 之後送出的指令，遊戲到時已經鎖住了。 */
      if (towerStarted && lockedAfterStart && lockedAfterStart[nm]) continue;
      if (/^tower\.start/.test(nm)) towerStarted = true;   // 比對用，不是在送這條指令
      kept.push(out[oi]);
    }
    out = kept;
  }
  /* 強化備用首飾換穿（見 wrapEnhanceSwap）：戰鬥配置鎖住或這一批會開塔時不換 */
  var equipLocked = !!((lockedNow && lockedNow['item.equip']) ||
    (lockedAfterStart && lockedAfterStart['item.equip'] && out.some(function (x) { return /^tower\.start/.test(x.name); })));
  out = wrapEnhanceSwap(state, out, equipLocked);
  return out;
}
