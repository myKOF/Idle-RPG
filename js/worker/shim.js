'use strict';
if (typeof STR !== 'function') { var STR = function (id) { return '[#' + id + ']'; }; } // STR 安全網：單檔載入時的備援，真正的實作在 js/strings.js
/* ============ Worker 環境墊片 ============
   在 importScripts 模擬層之前載入。

   模擬層那 17 支檔案原本假設自己活在瀏覽器主執行緒，會用到 window、document、
   UI.dirty、blog / flog、window.recordLoot*。本檔提供最小替身，讓它們**不必修改**
   就能在 Worker 內執行——這是整個遷移能低風險進行的關鍵：模擬層不動，
   116 支既有測試就不會失效。

   墊片同時記錄每個替身被呼叫的次數（SHIM_DIAG）。這不是除錯輸出，而是 P3 的工作清單：
   模擬層對 UI／DOM 的相依有多少、在哪裡，看這組數字就知道。數字歸零代表清乾淨了。 */

/* 模擬層有 73 處 window.xxx 存在性檢查與 3 處 window.xxx = 賦值，先讓 window 指向自己 */
self.window = self;

/* ---- 診斷計數 ---- */
var SHIM_DIAG = { dom: {}, ui: {}, storage: {} };

function _diag(bucket, key) {
  bucket[key] = (bucket[key] || 0) + 1;
}

function shimDiagSnapshot() {
  return { dom: SHIM_DIAG.dom, ui: SHIM_DIAG.ui, storage: SHIM_DIAG.storage };
}

function shimDiagReset() {
  SHIM_DIAG = { dom: {}, ui: {}, storage: {} };
}

/* ---- 事件佇列 ----
   協議規定日誌一律合批進 tick.events，禁止一則一次 postMessage。
   非視覺事件超過上限時丟棄最舊的並計數，避免掛機一整天把記憶體吃光。
   前景傷害浮字例外：它們必須送到主執行緒自然淡出，不能因佇列壅塞而消失；
   背景則由 shimSetBackground() 降為只保留最新一筆。 */
var SHIM_EVENT_CAP = 400;
var _shimEvents = [];
var _shimNonFloatCount = 0;
/* 每個模擬步清一次（sim.worker.js emitUrgentVisualEvents）的上限。
   2026-10-01：80 擋不住一次滿支數的無限冰裂（36 支貫穿箭發射事件＋72 個追擊場域的逐拍刷新＝100 多件），
   放寬到 160；2026-10-05 再放寬到 512——引擎實測 300 隻敵人時一步最多 239 件、600 隻 465 件，
   160 會讓雷球與風刃追擊的「場域第一則事件」偶爾被擠掉（600 隻時風刃追擊誕生 2/4）。
   一件是幾十個欄位的小物件，512 件的訊息仍是微秒到毫秒等級；真正的保護是下面的「滿了先丟刷新」。 */
var SHIM_URGENT_VISUAL_CAP = 512;
var _shimUrgentVisualEvents = [];
var _shimEvictFrom = 0;        // shimEvictForUrgent 的掃描游標（見該函式）
/* 持續場域「最近一次送出」的步序，用來認出「場域的第一則事件」（誕生）：
   誕生事件掉了，顯示層就整個場域不建，要等下一拍的刷新才補得回來（剛裝上的技能看起來像沒特效）。 */
var _shimSustainSeenAt = {};
var _shimVisualStep = 0;
var SHIM_SUSTAIN_REBIRTH_STEPS = 20;     // 這麼多步沒送過同一個場域，再出現就當作新的一個
var _shimBirthSet = new Set();           // 這一批裡屬於「誕生」的事件（以身分比對，不寫進事件，免得被送去主執行緒）
var _shimEventsDropped = 0;
var _shimBackground = false;
var _shimLatestBackgroundFloat = null;
// 同一模擬步內合併重疊演出，戰鬥結算與傷害統計仍逐次處理。
var _shimStepImpacts = new Set();
var _shimDamageFloats = [];
var _shimFloatClasses = Object.create(null);
var _shimDamageFloatCount = 0;
var SHIM_DAMAGE_FLOAT_GROUP_AFTER = 256;

// 前段仍逐筆呈現。高密度時按目標和字型加總，保留各組首次命中的延遲。
function shimGroupDamageFloat(target, floatSel, cls, damage, crit, blocked, delayMs, counter) {
  if (_shimCatchupSilent) { _shimSilentDropped++; return true; }
  if (_shimBackground || !(damage > 0) ||
      ++_shimDamageFloatCount <= SHIM_DAMAGE_FLOAT_GROUP_AFTER) return false;
  var id = enemyEventFloatTarget(target, floatSel);
  // 每種字型共用目標索引，密集擴散時每次只查現有的字串，不拼接分組鍵。
  var classes = _shimFloatClasses[cls] || (_shimFloatClasses[cls] = []);
  var flags = (crit ? 1 : 0) | (blocked ? 2 : 0) | (counter ? 4 : 0);
  var targets = classes[flags] || (classes[flags] = Object.create(null));
  var event = targets[id];
  if (event) {
    event.damageValue += damage;
  } else {
    event = targets[id] = { elId: id, cls: cls, damageValue: damage, delayMs: delayMs > 0 ? delayMs : 0 };
    _shimDamageFloats.push({ event: event, crit: crit, blocked: blocked, counter: counter });
    shimPushEvent('float', event);
  }
  return true;
}

function shimFinishStepVisuals() {
  _shimDamageFloats.forEach(function (group) {
    var text = fmt(group.event.damageValue);
    if (group.crit) text = STR(9, text);
    if (group.blocked) text = STR(10, text);
    if (group.counter) text = STR(720, text);
    group.event.text = text;
  });
  _shimStepImpacts.clear();
  if (_shimDamageFloats.length) {
    _shimDamageFloats.length = 0;
    _shimFloatClasses = Object.create(null);
  }
  _shimDamageFloatCount = 0;
}

function shimIsTransientVisualKind(kind) {
  return kind === 'vfx' || kind === 'act' || kind === 'levelup';
}

/* 背景分頁仍要持續模擬，但主執行緒可能被瀏覽器大幅降頻。
   傷害數字是純視覺事件，背景期間只保留最新一筆，避免 Worker 事件佇列
   與瀏覽器的跨執行緒訊息佇列跟著戰鬥速度無限成長。 */
function shimSetBackground(hidden) {
  hidden = !!hidden;
  if (hidden === _shimBackground) return;
  if (hidden) {
    shimFinishStepVisuals();
    var latest = _shimLatestBackgroundFloat;
    var kept = [];
    for (var i = 0; i < _shimEvents.length; i++) {
      var event = _shimEvents[i];
      if (event && event.kind === 'float') latest = event;
      else if (!event || !shimIsTransientVisualKind(event.kind)) kept.push(event);
    }
    _shimEvents = kept;
    _shimNonFloatCount = kept.length;
    _shimUrgentVisualEvents.length = 0;
    _shimEvictFrom = 0;
    _shimBirthSet.clear();
    _shimSustainSeenAt = {};
    _shimLatestBackgroundFloat = latest;
    _shimBackground = true;
    return;
  }
  _shimBackground = false;
  if (_shimLatestBackgroundFloat) {
    _shimEvents.push(_shimLatestBackgroundFloat);
    _shimLatestBackgroundFloat = null;
  }
}

function shimIsUrgentVisualEvent(kind, data) {
  if (_shimBackground) return false;
  /* act（v36 角色動作）與 vfx 同一條：施法姿勢比特效晚一個 tick 就對不上了 */
  if (kind === 'vfx' || kind === 'act' || kind === 'levelup') return true;
  return kind === 'float' && /(?:^|\s)skill-cast(?:\s|$)/.test(String(data && data.cls || ''));
}

/* 持續場域的逐拍刷新（飛行中的追擊冰箭、雷球、龍捲…每拍一則，顯示層以 area.id 合併、
   只用來續命與修正位置）。這類事件掉一則下一拍還會再送，掉的代價很小；
   發射、命中、爆點那種一次性事件掉了就是整個特效不見。 */
function shimIsSustainVisualEvent(data) {
  return !!data && data.kind === 'vfx' && data.fxKind === 'aura' && !!(data.area && data.area.id);
}

function shimSustainKey(data) {
  return String(data.variant || '') + '|' + data.area.id;
}

/* 這個持續刷新是不是場域的第一則（或沉默很久之後的重新出現）。只讀、不登記——
   登記要等事件真的進了佇列（見 shimPushEvent），否則誕生事件被丟之後，
   下一拍的刷新會被當成「已經送過了」而一路被當刷新丟掉。 */
function shimIsSustainBirth(data) {
  var last = _shimSustainSeenAt[shimSustainKey(data)];
  return last === undefined || _shimVisualStep - last > SHIM_SUSTAIN_REBIRTH_STEPS;
}

/* 一批清出去之後：換下一個步序、清掉這一批的誕生標記，並定期清掉很久沒出現的場域。 */
function shimEndVisualBatch() {
  shimFinishStepVisuals();
  _shimVisualStep++;
  _shimBirthSet.clear();
  if (_shimVisualStep % 50 === 0) {
    for (var key in _shimSustainSeenAt) {
      if (_shimVisualStep - _shimSustainSeenAt[key] > SHIM_SUSTAIN_REBIRTH_STEPS * 5) delete _shimSustainSeenAt[key];
    }
  }
}

/* 佇列滿了的取捨：舊版一律丟最舊的，而一次施放的發射事件永遠排在同一步的最前面（最舊），
   後面接著每個存活場域的逐拍刷新——場域一多，剛施放的箭整批被擠出去，
   傷害照算、敵人照死，畫面上卻一支箭都沒有（2026-10-01 無限冰裂實測：36 支發射事件全丟）。
   價值由低到高：持續刷新 ＜ 一次性事件與場域誕生。
   進來的是刷新就直接丟它（下一拍還會再送）；進來的是別的事件就先擠掉最舊的刷新（不動誕生事件），
   佇列裡沒有刷新可讓時才維持原本的丟最舊。回傳 false＝丟掉進來的這一件。 */
function shimEvictForUrgent(incoming, incomingIsBirth) {
  var q = _shimUrgentVisualEvents;
  if (shimIsSustainVisualEvent(incoming) && !incomingIsBirth) return false;
  /* 游標：q[0.._shimEvictFrom) 已確認沒有可擠掉的刷新。佇列只會尾端新增、從中間或頭部移除，
     所以這段前綴之後仍然不可擠，不必每進一件事件就重掃一遍（連鎖技能滿場時每步上千件，
     重掃佔了 Worker 單步成本約五分之一）。結果與逐次從頭掃描完全相同。 */
  for (var i = _shimEvictFrom; i < q.length; i++) {
    if (shimIsSustainVisualEvent(q[i]) && !_shimBirthSet.has(q[i])) { q.splice(i, 1); _shimEvictFrom = i; return true; }
  }
  var dropped = q.shift();
  if (dropped) _shimBirthSet.delete(dropped);
  _shimEvictFrom = q.length;   // 剛掃完整條都沒有可擠的，丟掉最舊的之後剩下的也都不可擠
  return true;
}

/* 補進度（快轉）期間的視覺靜默：分頁在背景一陣子再回來，Worker 會一口氣補上累積的欠帳，
   那段時間產生的特效、動作與傷害數字都已經過期，擠在同一瞬間播出只會讓畫面卡死。
   靜默期間照常模擬、照常算傷害，只是不產生這三類純視覺事件（日誌、擊殺、掉落等不受影響）；
   欠帳補到只剩最後約 2 秒才恢復（見 sim.worker.js catchupSilentDecide）。 */
var _shimCatchupSilent = false;
var _shimSilentDropped = 0;
function shimSetCatchupSilent(on) { _shimCatchupSilent = !!on; }
function shimSilentDropped() { return _shimSilentDropped; }

function shimPushEvent(kind, data) {
  data = data || {};
  data.kind = kind;
  var visual = shimIsTransientVisualKind(kind);
  if (_shimCatchupSilent && (visual || kind === 'float')) { _shimSilentDropped++; return; }
  if (_shimBackground && visual) return;
  if (shimIsUrgentVisualEvent(kind, data)) {
    // 僅合併完全相同的瞬間受擊演出。白名單內的來源、方向、音效與素材都參與比對。
    if (kind === 'vfx' && (data.fxKind === 'impact' || data.fxKind === 'burst') &&
        !data.delayMs && !data.projectile && !(data.area && data.area.id) &&
        data.targets && data.targets.length === 1 &&
        (!data.travelMs || (data.travelMs.length === 1 && data.travelMs[0] === 0))) {
      var impactKey = JSON.stringify(data);
      if (_shimStepImpacts.has(impactKey)) return;
      _shimStepImpacts.add(impactKey);
    }
    var sustain = shimIsSustainVisualEvent(data);
    var birth = sustain && shimIsSustainBirth(data);
    if (_shimUrgentVisualEvents.length >= SHIM_URGENT_VISUAL_CAP && !shimEvictForUrgent(data, birth)) return;
    if (sustain) _shimSustainSeenAt[shimSustainKey(data)] = _shimVisualStep;
    if (birth) _shimBirthSet.add(data);
    _shimUrgentVisualEvents.push(data);
    return;
  }
  if (kind === 'float' && _shimBackground) {
    _shimLatestBackgroundFloat = data;
    return;
  }
  if (kind !== 'float') {
    if (_shimNonFloatCount >= SHIM_EVENT_CAP) {
      for (var di = 0; di < _shimEvents.length; di++) {
        if (_shimEvents[di] && _shimEvents[di].kind !== 'float') {
          _shimEvents.splice(di, 1);
          _shimEventsDropped++;
          break;
        }
      }
    } else _shimNonFloatCount++;
  }
  _shimEvents.push(data);
}

/* 同一個模擬步驟內的技能飄字／VFX 在 Worker 端先合併，交由 sim.worker.js
   一次送出；這不是每個事件各自 postMessage。 */
function shimDrainUrgentVisualEvents() {
  var out = _shimUrgentVisualEvents;
  _shimUrgentVisualEvents = [];
  _shimEvictFrom = 0;
  shimEndVisualBatch();
  return out;
}

function shimDrainEvents() {
  if (_shimDamageFloatCount && !_shimUrgentVisualEvents.length) shimFinishStepVisuals();
  var out = _shimEvents;
  _shimEvents = [];
  _shimNonFloatCount = 0;
  if (_shimUrgentVisualEvents.length) {
    out = _shimUrgentVisualEvents.concat(out);
    _shimUrgentVisualEvents = [];
    _shimEvictFrom = 0;
    shimEndVisualBatch();
  }
  if (!_shimBackground && _shimLatestBackgroundFloat) {
    out.push(_shimLatestBackgroundFloat);
    _shimLatestBackgroundFloat = null;
  }
  if (_shimEventsDropped > 0) {
    out.push({ kind: 'notice', key: 'events_dropped', text: '事件佇列溢出，丟棄 ' + _shimEventsDropped + ' 則' });
    _shimEventsDropped = 0;
  }
  return out;
}

/* ---- UI.dirty 替身 ----
   模擬層現有 158 處 UI.dirty.xxx = true 標記，直接當作髒區訊號沿用，不另建一套。 */
var UI = { dirty: {}, tab: null, sel: null };
self.UI = UI;

function shimDrainDirty() {
  var keys = [];
  for (var k in UI.dirty) {
    if (UI.dirty[k]) { keys.push(k); UI.dirty[k] = false; }
  }
  return keys;
}

/* ---- 日誌替身（原本定義在 ui.js）---- */
function blog(msg, cls, cat) {
  _diag(SHIM_DIAG.ui, 'blog');
  shimPushEvent('log', { msg: msg, cls: cls, cat: cat });
}

function flog(msg, cls) {
  _diag(SHIM_DIAG.ui, 'flog');
  shimPushEvent('flog', { msg: msg, cls: cls });
}

/* 模擬層的 nflog（newforge.js:12）是直接呼叫 addLog('newforge-log', ...) 而不是 flog，
   若照原樣轉成 log 事件，熔爐日誌會依呼叫者不同落在兩種事件種類，UI 端得判斷兩次。
   統一歸到 flog。 */
function addLog(boxId, msg, cls, cap) {
  _diag(SHIM_DIAG.ui, 'addLog');
  if (boxId === 'newforge-log') { shimPushEvent('flog', { msg: msg, cls: cls }); return; }
  shimPushEvent('log', { msg: msg, cls: cls, box: boxId, cap: cap });
}

/* 戰鬥飄字。實際簽章是 floatText(elId, text, cls, damageValue, ent)。

   elId 已經是元素 id 字串——util.js 的 playerEventFloatTarget / enemyEventFloatTarget
   會先從 ent.floatSel 解析出來，而那兩支就在模擬層，Worker 內可正常執行。

   ⚠️ 刻意不傳 ent：主執行緒是用 activeEnemies.indexOf(item.ent) 做**物件識別比對**
   （ui.js 的 flushPendingEnemyFloats），而 structured clone 過來的是複本，
   indexOf 永遠不會相等，傳過去只會讓飄字被靜靜丟棄。識別資訊已經在 elId 裡
   （mv-float-N 對應敵人槽位），UI 端請改用 elId 判斷目標是否仍存在。 */
function floatText(elId, text, cls, damageValue, ent, battleSnapshot, delayMs) {
  _diag(SHIM_DIAG.ui, 'floatText');
  shimPushEvent('float', {
    elId: elId, text: text, cls: cls, damageValue: damageValue,
    // 顯示延遲（協議 v11）：讓數字對齊子彈命中與多段節奏，不影響任何戰鬥結算
    delayMs: (delayMs > 0) ? delayMs : 0
  });
}

/* 技能／增益特效（協議 v10）。模擬層送的是純資料（原型/顏色/目標圖層/格子），
   實際畫法在主執行緒的 js/vfx.js——Worker 這側不知道也不需要知道怎麼畫。 */
function playCombatVfx(spec) {
  _diag(SHIM_DIAG.ui, 'playCombatVfx');
  if (!spec) return;
  var thrustVariant = spec.variant === 'thrust' || spec.variant === 'thrust-pierce' ||
    spec.variant === 'thrust-parallel' || spec.variant === 'thrust-octagonal';
  var event = {
    fxKind: spec.fxKind, glyph: spec.glyph, color: spec.color,
    targets: spec.targets || [], cells: spec.cells || null,
    area: spec.area || null,
    dur: spec.dur, count: thrustVariant
      ? Math.min(8, Math.max(1, Number(spec.count) || 1))
      : spec.count,
    // travelMs 必須一起送：傷害數字的延遲用的是這組數字，投射物動畫沒拿到就會用
    // 預設長度，變成「數字到了子彈還在飛」——與 v11 反過來的走鐘。
    travelMs: spec.travelMs || null,
    // v17 元素化特效欄位：屬性／分類／變體／基礎延遲（追加劍氣、天罰的錯開時刻）。
    // 少送任何一個，顯示層都會退回單色預設畫法——所以新增欄位務必同步列在這裡。
    elem: spec.elem || null, cat: spec.cat || null,
    variant: spec.variant || null,
    delayMs: (spec.delayMs > 0) ? spec.delayMs : 0,
    projectile: !!spec.projectile,
    lineLength: Number(spec.lineLength) > 0 ? Number(spec.lineLength) : null,
    lineWidth: Number(spec.lineWidth) > 0 ? Number(spec.lineWidth) : null,
    laneOffsets: Array.isArray(spec.laneOffsets) ? spec.laneOffsets.slice(0, 3) : null,
    directionCount: Number(spec.directionCount) > 0 ? Number(spec.directionCount) : null,
    /* 迴旋斬範圍倍率與迴身四方斬四方向各自的實際半徑；
       這些是顯示層資料，不參與 Worker 的傷害／狀態計算。 */
    rangeScale: Number(spec.rangeScale) > 0 ? Number(spec.rangeScale) : 1,
    directionRanges: Array.isArray(spec.directionRanges) ? spec.directionRanges.slice(0, 4).map(Number) : null,
    angle: isFinite(spec.angle) ? Number(spec.angle) : null,
    /* 超神【地爆天星】的殞石體積倍率（模擬與顯示共用的語意參數）。 */
    sizeMult: Number(spec.sizeMult) > 0 ? Number(spec.sizeMult) : 0
  };
  /* 敵人攻擊事件需要保留來源，才能在攻擊者同一 tick 被反傷殺死後，
     仍從它最後的位置建立近戰／魔法投射物；一般技能事件不增加欄位，
     維持既有 Worker protocol 的資料形狀。 */
  // 水彈拋物線高度必須穿過 Worker 白名單，否則顯示端會退成直線。
  if (typeof spec.arcM === 'number' && isFinite(spec.arcM) && spec.arcM > 0) event.arcM = spec.arcM;
  // 飛行物的刀身長度與刀寬必須一起送，Runtime才能套用實際體積，避免升級後仍用固定尺寸。
  if (typeof spec.bodyLength === 'number' && isFinite(spec.bodyLength) && spec.bodyLength > 0) event.bodyLength = spec.bodyLength;
  if (spec.sourceId) event.sourceId = spec.sourceId;
  if (typeof spec.hit === 'boolean') event.hit = spec.hit;
  if (spec.preserveDeadTargets) event.preserveDeadTargets = true;
  if (spec.loopReturn) event.loopReturn = true;
  /* 協議 v26／v27（VFX Preset 化）：角色 → preset id 的對照表，以及
     「只有 Preset 端畫得出來」的旗標。少送它們，顯示層就永遠讀不到表格填的檔名，
     整批特效會安靜地維持舊畫法——沒有錯誤訊息，只有「改了表格卻沒反應」。
     ⚠️ 這裡是白名單：spec 上新增的欄位不同步列進來就等於沒送。 */
  if (spec.vfx && typeof spec.vfx === 'object') event.vfx = spec.vfx;
  /* 協議 v73：Skills2 音效欄解析出來的角色 → 音效 id（js/sfx-synth.js），沒有填值就不送 */
  if (spec.sfx && typeof spec.sfx === 'object') event.sfx = spec.sfx;
  if (spec.presetOnly) event.presetOnly = true;
  shimPushEvent('vfx', event);
}

/* ---- 角色動作（協議 v36 EVENT_KINDS.ACT）----
   模擬層只說「開始施放技能了、對著誰、硬直多長」，姿勢與播放時序由顯示層決定。
   定址與 float／vfx 一致：不帶實體，只帶圖層 id。 */
function emitPlayerAct(act, floatSel, targetEnt, lockSec, sfx) {
  if (typeof playerEventFloatTarget !== 'function') return;
  var event = {
    act: act,
    elId: playerEventFloatTarget(floatSel),
    target: (targetEnt && typeof enemyEventFloatTarget === 'function') ? enemyEventFloatTarget(targetEnt, floatSel) : null,
    lockMs: lockSec > 0 ? Math.round(lockSec * 1000) : 0
  };
  if (sfx) event.sfx = String(sfx);   // 協議 v73：Skills2「施放音效」
  shimPushEvent('act', event);
}
function emitEnemyAct(act, source, seconds) {
  if (!source || !source.floatSel) return;
  shimPushEvent('act', { act: act, elId: source.floatSel, target: 'tp-float',
    lockMs: Math.round(seconds * 1000) });
}

/* ---- 玩家升級（協議 EVENT_KINDS.LEVELUP）---- */
function emitPlayerLevelUp(level, count) {
  shimPushEvent('levelup', { level: Math.max(1, Math.floor(Number(level)) || 1),
    count: Math.max(1, Math.floor(Number(count)) || 1) });
}

/* ---- 其餘 ui.js 函式替身 ----
   模擬層對 UI 的呼叫共 10 個函式，上面 4 個有語意可轉成事件，
   以下 6 個是純畫面操作，在 Worker 內只記錄不作用，P3 必須從模擬層移除。 */
function showTowerResultModal(result) {
  _diag(SHIM_DIAG.ui, 'showTowerResultModal');
  shimPushEvent('notice', { key: 'towerResult', data: result, modal: true });
}

function showOfflineSummary(summary) {
  _diag(SHIM_DIAG.ui, 'showOfflineSummary');
  shimPushEvent('notice', { key: 'offlineSummary', data: summary, modal: true });
}

function clearTowerFloatLayers() { _diag(SHIM_DIAG.ui, 'clearTowerFloatLayers'); }
function renderSaveList() { _diag(SHIM_DIAG.ui, 'renderSaveList'); }
function refreshSaveFolderFilesV2() { _diag(SHIM_DIAG.ui, 'refreshSaveFolderFilesV2'); }

/* ---- 掉落統計替身（combat.js 有 11 處 window.recordLootX）---- */
function _lootRecorder(name) {
  return function () {
    _diag(SHIM_DIAG.ui, name);
    shimPushEvent('loot', { fn: name, args: Array.prototype.slice.call(arguments) });
  };
}
self.recordLootBattle = _lootRecorder('recordLootBattle');
self.recordLootGold = _lootRecorder('recordLootGold');
self.recordLootKill = _lootRecorder('recordLootKill');
self.recordLootDeath = _lootRecorder('recordLootDeath');
self.recordLootDrop = _lootRecorder('recordLootDrop');
self.recordLootEquip = _lootRecorder('recordLootEquip');
self.recordLootGem = _lootRecorder('recordLootGem');
self.recordLootMat = _lootRecorder('recordLootMat');

/* ---- DOM 替身 ----
   模擬層只剩 4 處碰 DOM（util.js 的 $id、combat.js 的 flushRunSummary、
   save.js 的匯出下載連結）。給最小替身讓它們不炸，同時計數供 P3 清除。 */
function _stubElement() {
  var el = {
    style: {}, innerHTML: '', textContent: '', firstChild: null, value: '',
    classList: { add: function () {}, remove: function () {}, toggle: function () {}, contains: function () { return false; } },
    setAttribute: function () {}, getAttribute: function () { return null; },
    appendChild: function () {}, insertBefore: function () {}, removeChild: function () {},
    remove: function () {}, addEventListener: function () {}, removeEventListener: function () {},
    querySelector: function () { return null; }, querySelectorAll: function () { return []; },
    click: function () {}
  };
  return el;
}

self.document = {
  hidden: false,
  readyState: 'complete',
  body: _stubElement(),
  getElementById: function () { _diag(SHIM_DIAG.dom, 'getElementById'); return null; },
  querySelector: function () { _diag(SHIM_DIAG.dom, 'querySelector'); return null; },
  querySelectorAll: function () { _diag(SHIM_DIAG.dom, 'querySelectorAll'); return []; },
  createElement: function () { _diag(SHIM_DIAG.dom, 'createElement'); return _stubElement(); },
  addEventListener: function () { _diag(SHIM_DIAG.dom, 'addEventListener'); },
  removeEventListener: function () { _diag(SHIM_DIAG.dom, 'removeEventListener'); }
};

/* ---- localStorage 攔截器（P2 起改為「會爆」的版本）----
   Worker 沒有 localStorage。P1 時這裡是記憶體替身，讓空跑不中斷；
   P2 已把儲存 I/O 全部改走 persist / saveResult 交給主執行緒
   （見 sim.worker.js 的 installStorageGuards），Worker 內不該再有任何一次呼叫。

   所以改成呼叫即拋錯：寧可在驗證期大聲失敗，也不要靜靜寫進一個不會落地的記憶體物件
   ——那種錯誤要等玩家存檔消失才會被發現。
   錯誤會被 loop / onmessage 的 try-catch 接住並回報 ERROR，不會讓 Worker 死掉。 */
function _storageTrap(op) {
  return function () {
    _diag(SHIM_DIAG.storage, op);
    throw new Error('Worker 內不得直接使用 localStorage.' + op +
      '（儲存 I/O 必須經由 persist 訊息交主執行緒；見 docs/WORKER_PROTOCOL.md 第 5 節）');
  };
}
self.localStorage = {
  getItem: _storageTrap('getItem'),
  setItem: _storageTrap('setItem'),
  removeItem: _storageTrap('removeItem'),
  key: _storageTrap('key'),
  clear: _storageTrap('clear')
};
Object.defineProperty(self.localStorage, 'length', {
  get: function () { _diag(SHIM_DIAG.storage, 'length'); return 0; }
});
