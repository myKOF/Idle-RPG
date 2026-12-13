'use strict';
if (typeof STR !== 'function') { var STR = function (id) { return '[#' + id + ']'; }; } // STR 安全網：單檔載入時的備援，真正的實作在 js/strings.js
/* ============ PixiJS 即時戰鬥渲染器（僅主執行緒） ============
   「DOM/CSS 做 UI、Canvas/WebGL 做戰鬥表現」混合方案的 Canvas 側。
   把野外戰鬥的敵人卡片 DOM + js/vfx.js 的 DOM 特效換成類倖存者風格的即時畫面：
   敵人從右側進場走向站位、受擊閃光抖動、死亡消散；玩家與 BOSS 用序列幀動畫。

   資料來源三條，全部唯讀（模擬層一行都不動，存檔與平衡零影響）：
     1. PANEL battle（約 5Hz）：敵人集合（cell 格位、floatSel 穩定身分、hp/atkCd）→ 實體 reconcile
     2. TICK view：paused / towerActive 等純量
     3. FLOAT / VFX 事件（由 ui.js 分流進來）：傷害飄字與技能特效，沿用協議 v17 欄位
        （fxKind / elem / cat / variant / travelMs / delayMs），定址一律 mv-float-N / pv-float。

   封魔塔（2026-10-03 起）也畫在這裡：PANEL battle 的 tower 套成野外的形狀（towerFieldView），
   tp-float 進來時換成 pv-float、tb-float 當 BOSS 的實體 id（canvasActorId／isEnemyEntityId）。
   ?canvas=0 時塔戰仍回到封魔塔分頁裡的 DOM 卡片＋ js/vfx-tower.js 疊層。
   後備：?canvas=0、PIXI 載入失敗或 WebGL 不可用時 init() 回傳 false，
   ui.js 會維持原 DOM 戰鬥畫面，所有舊路徑原封不動。

   序列幀資源（正式圖直接替換同名檔案即可，幀數不同就改同名 .json）：
     images/sprites/knight/*.png + knight.json         玩家（8 方向：idle/walk/attack1~2/cast/die/rise；
                                                       由 tools/build_character_sprites.cjs 產生，見 loadDirectionalSheet）
     images/sprites/boss_generic.png + boss_generic.json  野外 BOSS（idle/attack/hurt） */

var BattleRenderer = (function () {
  var setTimeout = typeof GameClock !== 'undefined' ? GameClock.setTimeout : globalThis.setTimeout.bind(globalThis);
  var clearTimeout = typeof GameClock !== 'undefined' ? GameClock.clearTimeout : globalThis.clearTimeout.bind(globalThis);
  var setInterval = typeof GameClock !== 'undefined' ? GameClock.setInterval : globalThis.setInterval.bind(globalThis);
  var clearInterval = typeof GameClock !== 'undefined' ? GameClock.clearInterval : globalThis.clearInterval.bind(globalThis);
  function wallNow() { return typeof GameClock !== 'undefined' ? GameClock.dateNow() : Date.now(); }

  /* ---- 開關 ---- */
  function disabledByQuery() {
    return typeof location !== 'undefined' && /[?&]canvas=0(&|$)/.test(location.search || '');
  }
  /* 戰鬥畫面的更新上限。不設的話 Pixi 的 ticker 會跟著螢幕更新率跑——
     2026-09-13 的卡頓探針在使用者機器上量到每秒 106 幀，而 rAF 回呼（幾乎就是這裡）
     在 60 秒內吃掉 14938ms，等於**四分之一的主執行緒**。

     這件事本身不是 bug，問題是它沒有留下餘裕：使用者回報「任何 UI 操作或觸發事件
     都會讓戰鬥區的演出卡頓」——滑過技能列讓底框亮起、裝備提示彈出、捲動，
     每一件都只是幾毫秒的工作，但 106Hz 的預算只有 9.4ms，任何一件都會把那一幀擠爆，
     畫面就頓一下。降到 60 幀有兩個效果：每秒少畫掉四成多的畫面、而每幀的預算
     從 9.4ms 變成 16.7ms，UI 的工作才塞得進去。

     這個遊戲的戰鬥演出在 60 幀與 106 幀之間肉眼分不出差別，但穩定度差很多。
     ?fps=N 可以現場改（0 ＝ 不設上限），用來 A／B 比較，不必重建。 */
  var BATTLE_MAX_FPS = 60;
  function battleMaxFps() {
    var m = (typeof location !== 'undefined') && /[?&]fps=(\d+)(&|$)/.exec(location.search || '');
    if (!m) return typeof GameSettings !== 'undefined' ? GameSettings.get('fpsLimit') : BATTLE_MAX_FPS;
    var n = Number(m[1]) || 0;
    if (n <= 0) return 0;                 // ?fps=0：不設上限（跟著螢幕跑）
    return Math.max(15, Math.min(240, n));
  }

  /* ?vfx=legacy：強制走舊的程式畫法，用來 A／B 比對 Preset 化前後的畫面。 */
  function legacyVfxByQuery() {
    return typeof location !== 'undefined' && /[?&]vfx=legacy(&|$)/.test(location.search || '');
  }
  /* ?persp=0：關掉輕微透視（見 PERSPECTIVE_TOP_SCALE），場景直接畫在畫布上，用來 A／B 比對畫面與效能。 */
  function perspectiveDisabledByQuery() {
    return typeof location !== 'undefined' && /[?&]persp=0(&|$)/.test(location.search || '');
  }
  /* ?outline=0：關掉穿透式角色輪廓（見 PLAYER_OUTLINE），用來直接比對有無輪廓的畫面。 */
  function outlineDisabledByQuery() {
    return typeof location !== 'undefined' && /[?&]outline=0(&|$)/.test(location.search || '');
  }
  var REDUCED_MOTION = (typeof matchMedia === 'function') &&
    matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* ---- 常數 ---- */
  var MAX_FX = 140;              // 特效物件上限（與 DOM 版 VFX_MAX_NODES 同精神）
  var MAX_FX_PERF = 40;         // 效能模式的特效物件上限
  var VFX_BOOT_RETRY_MS = [2000, 6000, 15000];  // Preset Runtime 載入失敗後的重試間隔；用完就等分頁切回前景再試
  var FX_HARD_LIFETIME_MS = 3000;  // 特效節點的硬性壽命（牆鐘）；領域類另外指定
  var FX_AURA_MAX_SEC = 6;         // 領域／旋風類的顯示上限（秒）——原本吃技能的實際持續時間，
                                   // 長效領域會讓那塊半透明方框在畫面上留很久，看起來像沒清乾淨
  var FX_PERSISTENT_AURA_PRIORITY = 3; // 長駐自身場域在混合技能洪峰中優先保留
  var FX_WATCHDOG_MS = 1000;       // 看門狗掃描間隔
  var METEOR_SIZE_SCALE = 1.30;    // 新版殞石術特效寬度／尺寸增加 30%
  /* 角色的跑速與追擊邏輯已經**不在這裡**：位移由模擬層產生（js/battlefield.js
     bfTickPlayer），顯示層只把座標畫出來。這裡只留一個「面前一個身位」的長度，
     給找不到目標時的特效落點用。 */
  var PLAYER_REACH = 52;
  var ENEMY_CONTACT_GAP = 34;      // 敵人出手時衝到離角色這麼近（＝接觸）
  var ENEMY_MAX_CHARGE = 460;      // 單次衝刺的最大距離，避免從畫面另一頭瞬間貼臉
  var ENEMY_FADE_IN_SEC = 0.3;     // 進場淡入時間（見 tickWorld 的 entering）；進場比這短就跟著縮短
  var MAX_FLOATS = 120;          // 一般飄字同時存在上限；技能名稱＋傷害不計入
                                 // （2026-09-29 由 60 提高：32 隻怪＋飛雷神爆量時存活數會頂到 60 約 4 秒，
                                 //  最舊的字在還沒淡出時就被淘汰，看起來是數字憑空少一塊）
  var FLOAT_MERGE_MS = 160;      // 同目標同類傷害的合併窗（DOM 版邏輯的簡化版）
  var LASTPOS_KEEP_MS = 3000;    // 實體移除後保留座標，讓遲到的飄字仍有落點
  var HIT_JOLT_COOLDOWN_MS = 3000; // 同一單位的受擊抖動冷卻，避免多段傷害連續晃動
  var HIT_JOLT_X = 2.5;          // 受擊抖動水平幅度（px）
  var HIT_JOLT_Y = 1.5;          // 受擊抖動垂直幅度（px）
  var PLAYER_SKILL_FLOAT_SIDE_OFFSET = 120; // 技能名稱／傷害離人物中心的起始左右偏移（px；外移一個戰鬥大格）
  var PLAYER_SKILL_FLOAT_DRIFT = 16;        // 起始後只再向外滑一小段，避免回到人物中心
  var PLAYER_SKILL_FLOAT_LIFE_SEC = 1.05;   // 一般技能名稱／傷害字的顯示時間
  var PLAYER_SKILL_TOTAL_FLOAT_LIFE_SEC = PLAYER_SKILL_FLOAT_LIFE_SEC * 2;
  /* 傷害數字（敵人身上的所有數字、我方扣血）的播放倍速：顯示時間除以它，上浮距離不變，
     整段「彈出→上浮→淡出」等比加速。DOM 路徑（高塔、?canvas=0）在 css/style.css 的
     --enemy-hit-lifetime-base 等處以同一個倍率寫死。MISS、回復、技能名稱不算傷害數字。 */
  var DAMAGE_FLOAT_SPEEDUP = 2;
  /* 爆擊數字（敵人身上的暴擊、高倍率暴擊、我方被暴擊）比原本的字級小幾 px（2026-09-21 使用者：縮小 2 個字號）。
     DOM 路徑在 css/style.css 的暴擊分類以同一個差值寫死。 */
  var CRIT_FLOAT_SHRINK_PX = 2;

  /* ---- 穿透式角色輪廓 ----
     特效一多，角色整個被蓋住，玩家找不到自己在哪。這裡的作法不是把角色搬到
     特效前面（那會失去「人在火焰中」的空間感），而是：本體維持原樣被特效遮擋，
     另外把一圈**只有邊緣**的輪廓畫在所有特效之上。輪廓是空心的，中間仍然看得到
     特效，所以只多出「人在哪裡」這個資訊，不改變其他任何表現。
       color     亮綠。戰場上的火光、冰藍、雷黃都不在這個色相附近，最好認
       alpha     輪廓本身的不透明度
       radiusPx  輪廓寬度，單位是**素材像素**，畫到螢幕上還要乘 manifest 的 scale
                 （舊的 player.json 是 3.154，所以 2 ≒ 螢幕上 6px）。只給執行期現算輪廓的舊素材用；
                 多方向素材（騎士）的輪廓是 tools/build_character_sprites.cjs 先算好的（影子不框），
                 粗細看它的 outlinePx（2 × 1.4 倍 ≒ 螢幕上 3px）。
     ?outline=0 可以整個關掉，用來比對有無輪廓的畫面。 */
  var PLAYER_OUTLINE = { color: 0x3dff6e, alpha: 0.92, radiusPx: 1 };

  /* 元素主題色：優先沿用 js/vfx.js 的 VFX_ELEM_THEME，載入順序異常時退回內建表。 */
  var FALLBACK_THEME = {
    light:     { c1: '#ffe47a', c2: '#fffef4', glow: '#fff3a3' },
    dark:      { c1: '#6f2da8', c2: '#1a0c2e', glow: '#913dcc' },
    fire:      { c1: '#e63924', c2: '#ffd447', glow: '#ff6a2a' },
    ice:       { c1: '#4da6ff', c2: '#f2fbff', glow: '#79d8ff' },
    lightning: { c1: '#f2b705', c2: '#fff8b0', glow: '#ffd23f' },
    earth:     { c1: '#ad7444', c2: '#5b3a27', glow: '#c48a55' },
    poison:    { c1: '#4caf2b', c2: '#d8ff8a', glow: '#76d83b' },
    wind:      { c1: '#86efac', c2: '#ffffff', glow: '#b9f6cf' }
  };
  function themeOf(spec) {
    var table = (typeof VFX_ELEM_THEME !== 'undefined' && VFX_ELEM_THEME) || FALLBACK_THEME;
    if (spec && spec.variant === 'knife-soulhunter') {
      return { c1: '#f2b705', c2: '#fff8b0', glow: '#ffd23f' };
    }
    if (spec && spec.variant === 'thunder-strike') {
      return { c1: '#c084fc', c2: '#fdf4ff', glow: '#9333ea' };
    }
    if (spec && (spec.variant === 'bleed' || spec.variant === 'bleed-tick')) {
      return { c1: '#d92846', c2: '#ffd0d8', glow: '#ff4962' };
    }
    var t = spec && spec.elem && table[spec.elem];
    if (t) return t;
    var c = (spec && spec.color) || '#9ecbff';
    return { c1: c, c2: c, glow: c };
  }

  /* ---- 內部狀態 ---- */
  var S = {
    app: null, host: null,
    ready: false, failed: false, initStarted: false,
    vfxLoading: false, pendingVfx: [], // Preset 尚在載入時，不先畫舊版效果
    layers: null,             // ground / zone / entity / fx / float / overlay
    W: 0, H: 0,
    canvasW: 0, canvasH: 0, cameraScale: 1, cameraStage: null,
    cameraDistancePercent: 100, cameraWheelBound: false,
    /* 正在畫的場景可由野外地圖、塔戰生成時刻或入侵門號識別（見 sceneKeyOf）。
       模擬層換場景是瞬間的，畫面要先跑完黑圈收合才真的換（phase：closing → black → opening）。 */
    scene: { key: 'field', phase: '', t: 0 },
    lastPanel: null,
    arena: null, arenaEnraged: false, iris: null,
    paused: false,
    towerActive: false,
    zoneKey: '',
    player: null,             // 玩家實體
    bossBar: null,            // 場上 BOSS 的頂部大血條
    entities: {},             // floatSel -> enemy entity
    lastPos: {},              // floatSel -> { x, y, at }（實體移除後短暫保留）
    fx: [],                   // 特效物件 { update(dt)->bool 活著, node, prio }
    floats: [],               // 飄字物件
    pendingFloats: [],        // Canvas 初始化完成前暫存的玩家／野外浮字
    floatMerge: {},           // mergeKey -> float 物件
    floatEvicted: 0,          // 因超過 MAX_FLOATS 被提早淘汰的飄字（累計，診斷用）
    shake: 0,                 // 畫面震動剩餘強度（px）
    sheets: {},               // name -> { tex, manifest, anims: {name: [Texture]} }
    imgTex: {},               // 敵人圖檔快取：src -> Texture | 'loading' | 'failed'
    npcSheetState: {},        // 'npc:<NPC識別碼>' -> 'loading' | 'ready' | 'failed'（NPC 序列幀，見 requestNpcSheet）
    npcManifest: null,        // images/sprites/npc/npc.json
    npcManifestP: null,
    thrustLanceTex: null,     // 突刺光槍圖片；載入失敗時由 spawnThrustLine 保留程序化退化畫法
    groundTile: null,
    sceneRoot: null,          // 地板＋world；開透視時畫進離屏貼圖（見 syncPerspective）
    persp: null,              // 輕微透視：{ rt, mesh, res, layout, vigTex, vigKey }；沒開是 null
    vignette: null,
    deathFog: null,
    deathFogCanvas: null,
    deathFogTex: null,
    fireFlareTex: null,          // Phaser 範例 flares.png 的 white frame（火球／殞石共用）
    watchdogTimer: 0,
    emptyText: null,
    pauseVeil: null,
    resizeObs: null,
    /* 延遲播放佇列（見 laterFrame）：特效事件與飄字的 POS_BUFFER_MS 等待都排在這裡，
       由 tickWorld 每幀在預算內批次處理；不再每則事件排一個 setTimeout。 */
    later: { q: [], ran: 0, dropped: 0, droppedFloat: 0, maxLateMs: 0, lastMaxLateMs: 0 }
  };

  /* ---- 小工具 ---- */
  function documentHidden() {
    return typeof document !== 'undefined' && (typeof GameVisibility !== 'undefined' ? GameVisibility.isHidden() : document.hidden);
  }
  /* ---- 塔戰定址 ----
     封魔塔也畫在這個戰場上（2026-10-03）。模擬層的塔戰定址照舊：我方 tp-float、BOSS tb-float。
     我方就是畫面上同一個騎士，進來時一律換成 pv-float，後面的程式只認得一種玩家 id；
     BOSS 的 tb-float 直接當實體 id（syncBattle 以 floatSel 建實體），與 mv-float-N 同等對待。 */
  function canvasActorId(id) { return id === 'tp-float' ? 'pv-float' : id; }
  function isEnemyEntityId(id) { return /^(?:tb-float(?:-\d+)?|mv-float-\d+)$/.test(id || ''); }
  function normalizeTowerVfxIds(spec) {
    if (!spec || spec._actorIdsNormalized) return spec;
    spec._actorIdsNormalized = true;
    if (Array.isArray(spec.targets) && spec.targets.indexOf('tp-float') >= 0) spec.targets = spec.targets.map(canvasActorId);
    if (spec.sourceId === 'tp-float') spec.sourceId = 'pv-float';
    return spec;
  }
  function isCanvasFloatTarget(elId) {
    return elId === 'pv-float' || elId === 'tp-float' || isEnemyEntityId(elId);
  }
  function enemyFloatTargetAvailable(elId) {
    if (!isEnemyEntityId(elId)) return true;
    var ent = S.entities[elId];
    if (ent) return ent.state !== 'gone';
    return !S.lastPos[elId];
  }
  function queueFloatUntilReady(ev) {
    if (!isCanvasFloatTarget(ev && ev.elId)) return;
    if (S.pendingFloats.length >= 40) S.pendingFloats.shift();
    S.pendingFloats.push({
      elId: ev.elId, text: ev.text, cls: ev.cls,
      damageValue: ev.damageValue, delayMs: ev.delayMs
    });
  }
  function flushPendingFloats() {
    var pending = S.pendingFloats.splice(0, S.pendingFloats.length);
    for (var i = 0; i < pending.length; i++) onFloat(pending[i]);
  }
  /* 延遲排程（setTimeout）的統一守門：渲染器沒起來、分頁已隱藏，或
     普攻／飛刀彈射的目標已經**離場**時，放棄該段特效。技能命中視覺仍保留，
     但不讓戰鬥結束前排入的普攻／子彈計時器在結束後重新觸發畫面。

     ⚠️ 判定只能收到「離場（gone／實體已移除）」，不得把「垂死（dying／hp<=0）」
     也算成失效——普攻事件會延後 POS_BUFFER_MS 才播，而面板同步早就把被殺的
     敵人標成 dying 了，於是**擊殺的那一刀必定被自己丟掉**：一刀一隻時角色
     幾乎永遠不播普攻動作，畫面上只剩傷害數字在跳。
     垂死的敵人還在畫面上演死亡動畫（死亡定格 2 秒以上），劍氣打在牠身上正是
     擊殺該有的畫面。與飄字的 enemyFloatTargetAvailable 同一條線，兩者一致，
     不會再出現「數字跳出來、卻沒有出手動作」的落差。 */
  function isTargetBoundThunderVfx(spec) {
    return !!spec && (spec.variant === 'thunder-strike' || spec.variant === 'thunder-fall');
  }
  /* 落雷／雷殞是延遲到落點才結算的天降特效。這兩種特效若在等待期間
     目標已死亡，必須整段取消；一般普攻仍沿用「dying 也要播出致死那一刀」
     的舊規則，避免把兩種時序混在一起。 */
  function vfxTargetLiveForSpec(spec, id) {
    if (!isTargetBoundThunderVfx(spec) || typeof id !== 'string') return true;
    if (id === 'pv-float') return !!(S.player && !S.player.dead);
    var ent = S.entities[id];
    if (!ent) {
      /* 落雷不能用 posOf() 的預設座標代替缺失目標；沒有實體就沒有可劈的點。 */
      return false;
    }
    return ent.state !== 'dying' && ent.state !== 'gone';
  }
  function vfxTargetsLive(spec) {
    var ids = spec && Array.isArray(spec.targets) ? spec.targets : [];
    /* 落雷／雷殞是嚴格綁定目標的特效；空清單不可退化成地面落點。 */
    if (!ids.length) return !isTargetBoundThunderVfx(spec);
    for (var i = 0; i < ids.length; i++) {
      var id = ids[i];
      var allowDeadOrigin = !!(spec && spec.preserveDeadTargets && i === 0 &&
        (spec.fxKind === 'chain' || spec.variant === 'knife-soulhunter'));
      if (spec && (spec.variant === 'thunder-strike' || spec.variant === 'thunder-fall')) {
        if (id === 'pv-float' && (!S.player || S.player.dead)) return false;
        var thunderEnt = S.entities[id];
        if (!thunderEnt) return false;
        if (thunderEnt && (thunderEnt.state === 'dying' || thunderEnt.state === 'gone')) return false;
      }
      if (id === 'pv-float') {
        if (!S.player || !S.player.dead) continue;
        return false;
      }
      var ent = S.entities[id];
      if (!ent) {
        /* 尚未建立的目標允許事件繼續；有 lastPos 代表它曾存在且已離場。 */
        if (allowDeadOrigin && S.lastPos[id]) continue;
        if (S.lastPos[id]) return false;
        continue;
      }
      if (ent.state === 'gone' && !allowDeadOrigin) return false;
    }
    return true;
  }
  function fxGate(spec) {
    if (!S.ready || documentHidden()) return true;
    if (spec && spec.variant === 'lightning-chain') return !(spec.targets && spec.targets.length);
    if (spec && spec.variant === 'lightning-chain-hit') {
      var ids = (spec.targets || []).slice(spec.fxKind === 'chain' ? -1 : 0);
      return !ids.length || ids.some(function (id) { return !chainTargetAlive(id); });
    }
    if (spec && (spec.variant === 'thunder-strike' || spec.variant === 'thunder-fall')) {
      return !vfxTargetsLive(spec);
    }
    if (spec && (spec.cat === 'basic' || spec.variant === 'knife-bounce')) {
      return !vfxTargetsLive(spec);
    }
    if (spec && spec.variant === 'knife-soulhunter') {
      return !vfxTargetsLive(spec);
    }
    return false;
  }
  function shouldAnimatePlayer(spec) {
    return !!spec && spec.cat !== 'enemy' &&
      spec.fxKind !== 'chain' && spec.variant !== 'knife-bounce' &&
      spec.variant !== 'swordwave-extra' && spec.variant !== 'melee-extra';
  }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function cssColorToInt(c, fallback) {
    var v = parseInt(String(c || '').replace('#', '0x'));
    return isFinite(v) ? v : fallback;
  }
  function nowMs() { return typeof GameClock !== 'undefined' ? GameClock.now() : (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now(); }
  function fmtNum(n) { return (typeof fmt === 'function') ? fmt(n) : String(Math.floor(n)); }

  /* ---- 斜俯視投影（2.5D）----
     模擬層的世界是一個平面（x, y，單位≈像素，距離是真正的歐幾里得距離）。
     畫面不再是正上方俯視，而是從斜上方看這個平面，所以地面縱向被壓扁：
       畫面 x = 世界 x
       畫面 y = 世界 y × GROUND_Y_SCALE − 離地高度
     世界裡的正圓在畫面上是 1 : GROUND_Y_SCALE 的橢圓；地磚在世界平面裡轉 45° 鋪設，
     畫面上是 1 : GROUND_Y_SCALE 的菱形（見 GROUND_TILE_ROTATION）。
     投影只有縱向縮放、不加斜切或近大遠小——這樣貼地的圓一律是「正的」橢圓，
     所有地面特效才能共用同一個比例（加了斜切，圓會變成歪的橢圓）。

     ⚠️ 這是純表現：模擬層的座標、距離、碰撞、技能半徑一個字都沒動，
        縱向跑同樣的世界距離，在畫面上只是看起來短一點。

     world 層（鏡頭）底下因此有兩種座標：
       直立空間  world 的直屬子層（entity／presetZone／presetFx／outline），座標＝投影後的畫面位置。
                 站著的東西（角色、敵人血條與名字）放這裡，形狀不壓縮。
                 腳底在 (世界 x, 世界 y × GROUND_Y_SCALE)，往上 h 像素就是再減 h。
                 傷害浮字與玩家 HUD 的位置也用這個座標，但本身畫在場景外的螢幕層（不跟著透視變形），
                 每幀用 worldToScreenPoint 換成螢幕位置。
       地面平面  groundUnder／groundOver 兩個容器，scale.y = GROUND_Y_SCALE，
                 子層（舊畫法的 zone／fx）直接用**世界座標**——位置與形狀
                 由容器一次投影：落點永遠對得上模擬層，畫在上面的圓自動變成橢圓。
     Preset 特效（presetZone／presetFx）在直立空間、不壓縮：Preset 本來就是照斜視畫面畫的
     （地面光圈在編輯器裡就壓扁成約 0.4、往上是高度），VFX Runtime 只負責把位置換成畫面座標
     （bootVfxRuntime 傳 groundScale 與 screenPosOf／screenFootOf／screenMuzzle）。
     posOf／footOf／playerMuzzle 回傳地面平面座標（給舊畫法）；飄字與 Preset 用 screen* 版本。
     離地高度換到地面平面座標要除以 GROUND_Y_SCALE（見 screenToGroundY），
     畫面上才會是原本那個像素高度——例如胸口在腳底上方 46px，地面平面座標是 46 / GROUND_Y_SCALE。
     舊畫法（Preset 沒接手、或 ?vfx=legacy）仍整個在地面平面：貼地的正確，直立的會被壓扁。 */
  /* 0.5 ≒ 相機仰角 30°。2026-09-22 先做了 0.7（≒ 44°，仍接近正上方俯視，跟 3/4 視角畫的騎士對不起來），
     使用者看過 0.7／0.5／0.4 同一格畫面的並排比較後選 0.5；示意圖量出來的地磚菱形也是 0.46～0.52。 */
  var GROUND_Y_SCALE = 0.5;
  /* game_parameters：100＝原距離，90＝拉近10%。只改顯示，不改世界座標與戰鬥判定。 */
  var BATTLE_CAMERA_DISTANCE_PERCENT = 90;
  /* 全螢幕倍率 = 一般預設距離 ÷ 全螢幕預設距離；不隨參數表距離改變。 */
  var BATTLE_CAMERA_FULLSCREEN_ZOOM = 90 / 75;
  /* 設置→遊戲設定「鏡頭鎖定」：勾選（預設）＝固定距離；取消後滾輪可調距離（所有玩家，不再限內測）。 */
  function cameraLocked() {
    if (S.testMap) return false;   // GM 測試場景隨時可用滾輪觀察；離場後沿用原設定
    return typeof GameSettings === 'undefined' || GameSettings.get('cameraLock') !== false;
  }
  function internalCameraDistancePercent() {
    return cameraLocked() ? 100 : (S.cameraDistancePercent || 100);
  }
  function setCameraLocked() {
    if (cameraLocked()) S.cameraDistancePercent = 100;   // 重新鎖定＝回到預設距離
    updateCameraDistanceLabel();
    if (S.app && typeof resize === 'function') resize();
  }
  function cameraZoom() {
    var distance = Number(BATTLE_CAMERA_DISTANCE_PERCENT);
    var zoom = 100 / (isFinite(distance) && distance > 0 ? distance : 90);
    return zoom * cameraFullscreenMultiplier() * 100 / internalCameraDistancePercent();
  }
  function cameraFullscreenMultiplier() {
    var shell = typeof document !== 'undefined' && document.getElementById('ui-shell');
    // 全螢幕只拉近場景；HUD仍位於原本的螢幕層，退出後恢復參數表距離。
    return shell && shell.classList.contains('battle-fullscreen') ? BATTLE_CAMERA_FULLSCREEN_ZOOM : 1;
  }
  function updateCameraDistanceLabel() {
    var label = document.getElementById('battle-camera-distance');
    if (!label || typeof isInternalVersion !== 'function' || !isInternalVersion()) return;
    // 顯示實際鏡頭距離：參數表距離 × 滾輪比例 ÷ 全螢幕倍率。
    var distance = Number(BATTLE_CAMERA_DISTANCE_PERCENT);
    label.textContent = Math.round((isFinite(distance) && distance > 0 ? distance : 90) *
      internalCameraDistancePercent() / 100 / cameraFullscreenMultiplier()) + '%';
  }
  function initCameraWheel() {
    if (S.cameraWheelBound || !S.host) return;
    var label = document.getElementById('battle-camera-distance');
    updateCameraDistanceLabel();
    if (label && typeof isInternalVersion === 'function' && isInternalVersion()) label.hidden = false;   // 距離數字只給內測看
    S.host.addEventListener('wheel', function (e) {
      if (!S.ready || S.failed || cameraLocked() || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey ||
        !isFinite(e.deltaY) || !e.deltaY || Math.abs(e.deltaX || 0) > Math.abs(e.deltaY)) return;
      // HUD與互動控制保留自己的操作；只縮放戰場，並阻止事件觸發外層背包展開。
      if (e.target && e.target.closest && e.target.closest('button, a, input, select, textarea, [contenteditable], #battle-hud, #quest-bar, #tower-canvas-hud')) return;
      e.preventDefault();
      e.stopPropagation();
      var next = Math.max(50, Math.min(200, internalCameraDistancePercent() + (e.deltaY > 0 ? 5 : -5)));
      if (next === S.cameraDistancePercent) return;
      S.cameraDistancePercent = next;
      resize();
    }, { passive: false });
    S.cameraWheelBound = true;
  }
  /* ---- GM 測試場景的點擊操作（test_map）----
     點地面＝走到那一點；點怪＝走過去攻擊。位移與攻擊都由模擬層決定，這裡只把點擊換成世界座標或敵人 id，
     以內部 GM 指令 test_map_move／test_map_atk 送到 Worker（只在 hostname 為本機時有效，與 GM 面板同一道防護）。
     座標換算是 worldToScreenPoint 的反向：畫布像素 ÷ 鏡頭縮放 → 反透視 → 扣掉鏡頭平移 → 縱向除回 GROUND_Y_SCALE。 */
  function screenToGroundPoint(cssX, cssY) {
    var zoom = S.cameraScale || 1;
    var ux = cssX / zoom, uy = cssY / zoom;
    var L = S.persp && S.persp.layout;
    if (L) {
      var T = uy - L.cy, t = T / (1 + L.beta * T), w = 1 - L.beta * t;
      ux = L.cx + (ux - L.cx) * w;
      uy = L.cy + t;
    }
    var world = S.layers && S.layers.world;
    return { x: ux - (world ? world.x : 0), y: screenToGroundY(uy - (world ? world.y : 0)) };
  }
  /* 點到哪隻怪：在畫面上比對每隻的身體矩形（腳底往上一個身高），多隻重疊取最靠前（腳底最低）的。 */
  function testMapPick(cssX, cssY) {
    var zoom = S.cameraScale || 1, best = null, bestY = -Infinity;
    for (var id in S.entities) {
      if (!Object.prototype.hasOwnProperty.call(S.entities, id)) continue;
      var e = S.entities[id];
      if (!e || e.state === 'dying' || !e.data || !(e.data.hp > 0) || !e.root) continue;
      var foot = worldToScreenPoint(e.root.x, e.root.y);
      var b = sceneBillboardBasis(e.root.x, e.root.y);
      var sc = zoom / (b ? Math.max(0.3, b.w) : 1);
      var h = Math.max(24, e.hitHeight || 64);
      var halfW = Math.max(14, h * 0.28) * sc;
      if (Math.abs(cssX - foot.x) > halfW || cssY > foot.y + 12 * sc || cssY < foot.y - h * sc) continue;
      if (foot.y > bestY) { bestY = foot.y; best = e; }
    }
    return best;
  }
  function initTestMapClick() {
    if (S.testMapClickBound || !S.host || !S.app) return;
    var canvas = S.app.canvas, held = false, lastSent = 0;
    function send(line) {
      if (typeof WorkerBridge === 'undefined' || !WorkerBridge.send) return;
      var p = WorkerBridge.send('gm.exec', { line: line });
      if (p && p.catch) p.catch(function () {});
    }
    function cssPoint(ev) {
      var r = canvas.getBoundingClientRect();
      var kx = r.width > 0 ? (S.canvasW || r.width) / r.width : 1;
      var ky = r.height > 0 ? (S.canvasH || r.height) / r.height : 1;
      return { x: (ev.clientX - r.left) * kx, y: (ev.clientY - r.top) * ky };
    }
    function moveTo(pt) {
      var g = screenToGroundPoint(pt.x, pt.y);
      send('test_map_move ' + Math.round(g.x) + ' ' + Math.round(g.y));
    }
    S.host.addEventListener('pointerdown', function (ev) {
      if (!S.ready || S.failed || !S.testMap || ev.button !== 0) return;
      if (ev.target !== canvas && ev.target !== S.host) return;   // HUD、技能列、按鈕自己處理
      var pt = cssPoint(ev), hit = testMapPick(pt.x, pt.y);
      if (hit) { send('test_map_atk ' + hit.id); return; }
      held = true;
      lastSent = nowMs();
      moveTo(pt);
    });
    // 按住拖曳：持續更新移動目的地（每 100ms 一次）；點怪不進入拖曳
    S.host.addEventListener('pointermove', function (ev) {
      if (!held || !S.testMap) return;
      var t = nowMs();
      if (t - lastSent < 100) return;
      lastSent = t;
      moveTo(cssPoint(ev));
    });
    function release() { held = false; }
    window.addEventListener('pointerup', release);
    window.addEventListener('pointercancel', release);
    S.testMapClickBound = true;
  }
  function setCameraViewport(w, h) {
    S.canvasW = w; S.canvasH = h;
    S.cameraScale = cameraZoom();
    S.W = w / S.cameraScale; S.H = h / S.cameraScale;
    if (S.cameraStage) S.cameraStage.scale.set(S.cameraScale);
  }
  /* 地磚在世界平面裡的鋪法：正方形轉 45°（菱形鋪法），再由同一個 GROUND_Y_SCALE 投影成 1 : GROUND_Y_SCALE 的菱形。
     只壓縮不轉的話，正方形只會變成扁長方形，看起來像平鋪的長方形地磚，沒有斜視感。
     轉的是地板圖樣、不是投影，所以貼地特效的圓照樣是正的 1 : GROUND_Y_SCALE 橢圓。
     GROUND_TILE_PERIOD 是「轉過之後，圖樣沿畫面橫／縱軸多長重複一次」相對於貼圖邊長的倍率：
     45° 是 √2（0° 是 1）。兩者綁在一起，只改其一地板捲動會在取餘數時跳格（見 syncGroundScroll）。 */
  var GROUND_TILE_ROTATION = Math.PI / 4;
  var GROUND_TILE_PERIOD = Math.SQRT2;
  var DEMON_REALM_GROUND_TINT = 0x885778;
  function groundToScreenY(y) { return y * GROUND_Y_SCALE; }
  function screenToGroundY(y) { return y / GROUND_Y_SCALE; }

  /* ---- 世界座標 ----
     棋盤（BF_COLS×BF_ROWS，預設 4×4）鋪在畫面右側 62%，col 1 靠玩家。
     玩家站左側約 17% 寬、垂直置中。實體座標一律以「腳底」為原點。 */
  /* 玩家站畫面正中央；敵人從四面八方逼近。
     棋盤格 (col,row) 對應到「以玩家為圓心」的極座標：
       col → 距離環（col 1 最靠近玩家，與 bfCellDistance 的語意一致）
       row → 方位角（順時鐘均分一圈）
     ⚠️ 只用「row 決定角度、每環固定錯開半格」會排出四條旋臂（風車），一眼就看得出是公式。
     所以每一格再套一份**由格位算出來的固定抖動**：角度與半徑各偏移一點，
     看起來像隨機散開，但同一格永遠落在同一個位置（不會逐幀跳動、AoE 落點也才算得準）。
     模擬層只認 (col,row)、不知道畫面怎麼擺，所以版型可以在這裡自由決定。 */
  function boardMetrics() {
    var cols = (typeof BF_COLS === 'number' && BF_COLS > 0) ? BF_COLS : 4;
    var rows = (typeof BF_ROWS === 'number' && BF_ROWS > 0) ? BF_ROWS : 4;
    var c = playerPos();
    var rx = Math.max(90, (S.canvasW || S.W) * 0.5 - 52);
    var ry = Math.max(72, Math.min((S.canvasH || S.H) * 0.5 - 62, rx * 0.74));
    return { cols: cols, rows: rows, cx: c.x, cy: c.y, rx: rx, ry: ry };
  }
  /* 名目格尺寸：只拿來決定精靈與血條大小，不參與定位 */
  function cellSize() {
    var m = boardMetrics();
    return { w: Math.max(52, m.rx / m.cols * 1.15), h: Math.max(46, m.ry / m.rows * 1.35) };
  }
  /* 介面密度縮放：只調整血條與名稱；人物本體與玩家共用世界尺度，不隨戰場容器變大小。 */
  function densityScale() {
    var m = boardMetrics();
    var w = m.rx * 2 / m.cols, h = m.ry * 2 / m.rows;
    return Math.max(0.5, Math.min(1, Math.min(w / 82, h / 78)));
  }

  /* 範圍技的落點：模擬層給圓（世界絕對座標），換成畫面矩形供既有特效沿用。 */
  function areaRect(area) {
    if (!area) return null;
    var r = isFinite(area.r) ? area.r : Math.max(S.W, S.H);
    return { x: area.x - r, y: area.y - r, w: r * 2, h: r * 2, r: r };
  }

  /* 範圍矩形由模擬層的圓形半徑換來；特效必須沿用同一個半徑，不能再套
     另一組固定縮放值，否則 4*4 的傷害範圍與畫面震波會對不起來。 */
  function rectRadius(rect) {
    if (!rect) return 0;
    var r = Number(rect.r);
    if (isFinite(r) && r > 0) return r;
    var w = Math.abs(Number(rect.w));
    var h = Math.abs(Number(rect.h));
    return isFinite(w) && isFinite(h) ? Math.min(w, h) * 0.5 : 0;
  }

  /* 玩家的世界座標。鏡頭永遠對準他，所以他在畫面上永遠置中——
     置中是鏡頭跟隨的結果，不是把角色釘死在畫面中間。 */
  function playerPos() {
    var p = S.player;
    if (p && typeof p.wx === 'number') return { x: p.wx, y: p.wy };
    return { x: 0, y: 0 };
  }
  /* 畫面（直立空間）座標 → 地面平面座標。見上方「斜俯視投影」。 */
  function screenToGround(pt) { return { x: pt.x, y: screenToGroundY(pt.y) }; }

  /* elId → 腳底座標（地面平面，給特效）。受擊爆點打在身體中心（posOf），但施放光環與狀態光環的
     原點在腳底——Preset 的名目身高 60px 就是從這裡往上量的。 */
  function footOf(elId) { return screenToGround(screenFootOf(elId)); }
  function screenFootOf(elId) {
    if (elId === 'pv-float' && S.player) return { x: S.player.root.x, y: S.player.root.y };
    var ent = S.entities[elId];
    if (ent) return { x: ent.root.x, y: ent.root.y };
    var last = S.lastPos[elId];
    if (last && nowMs() - last.at < LASTPOS_KEEP_MS && isFinite(last.footY))
      return { x: last.x, y: last.footY };
    return screenPosOf(elId);
  }

  /* 投射物起點：跟著玩家目前位置（近戰突進時玩家會離開原位）。
     胸口在腳底上方 52 畫面像素；地面平面座標要除以壓縮比，畫面上才是同一個高度。 */
  function playerMuzzle() {
    var p = playerPos();
    return { x: p.x, y: p.y - screenToGroundY(52) };
  }
  /* 同一個胸口位置的畫面座標（給畫在直立空間的 Preset 特效） */
  function screenMuzzle() {
    var p = playerPos();
    return { x: p.x, y: groundToScreenY(p.y) - 52 };
  }
  /* elId → 身體中心（地面平面，給特效）。飄字與其他直立的東西用 screenPosOf。 */
  function posOf(elId) { return screenToGround(screenPosOf(elId)); }
  /* elId → 身體中心的畫面座標（實體活著追實體，死了用殘留座標，再不行用角色面前一個身位） */
  function screenPosOf(elId) {
    if (elId === 'pv-float' && S.player) return { x: S.player.root.x, y: S.player.root.y - 46 };
    var ent = S.entities[elId];
    if (ent) return { x: ent.root.x, y: ent.root.y - entityCenterHeight(ent) };
    var last = S.lastPos[elId];
    if (last && nowMs() - last.at < LASTPOS_KEEP_MS) return { x: last.x, y: last.y };
    /* 目標已經不在（延遲期間被打死、或生成當下就被秒殺沒來得及建實體）：
       退到「角色面前一個身位」。不能退到陣型中心——中心就是玩家自己，
       斬擊與爆點會直接炸在自己身上。 */
    var pp = playerPos();
    var face = (S.player && S.player.facing < 0) ? -1 : 1;
    return { x: pp.x + face * (PLAYER_REACH + 14), y: groundToScreenY(pp.y) - 24 };
  }

  /* 投射物只追蹤單一目標，不重新搜尋敵人：用已有的座標取樣估出速度，
     預判飛行結束時的目標點。這能避免目標往前走時，彈體在舊路徑末端
     看起來像「停在旁邊」；命中半徑則是移動模型誤差的低成本保底。 */
  var PROJECTILE_NEAR_HIT_RADIUS = 24;
  var PROJECTILE_MAX_PREDICTION_SEC = 1.25;
  function projectileTargetVelocity(targetId) {
    var ent = targetId === 'pv-float' ? S.player : S.entities[targetId];
    var samples = ent && ent.samples;
    if (!samples || samples.length < 2) return { x: 0, y: 0 };
    var b = samples[samples.length - 1];
    var a = samples[samples.length - 2];
    var dt = b.t - a.t;
    if (!(dt > 0)) return { x: 0, y: 0 };
    return { x: (b.x - a.x) / dt * 1000, y: (b.y - a.y) / dt * 1000 };
  }
  function projectileTargetStopGap(targetId) {
    if (targetId === 'pv-float') return 0;
    var ent = S.entities[targetId];
    if (!ent) return 0;
    /* 停步點以模擬層的規則為準（NPC 表攻擊距離：遠程站在射程內側），不自己再算一套。 */
    if (typeof bfStopDistance === 'function' && ent.data) {
      var simStop = bfStopDistance(ent.data);
      if (simStop > 0) return simStop;
    }
    var contact = (typeof BF_CONTACT_DIST === 'number' && BF_CONTACT_DIST > 0) ? BF_CONTACT_DIST : 46;
    var radius = ent.isBoss
      ? ((typeof BF_BOSS_RADIUS === 'number' && BF_BOSS_RADIUS > 0) ? BF_BOSS_RADIUS : 52)
      : ((typeof BF_BODY_RADIUS === 'number' && BF_BODY_RADIUS > 0) ? BF_BODY_RADIUS : 20);
    return contact + radius;
  }
  function projectileTargetPoint(targetId, horizonSec) {
    var current = posOf(targetId);
    var horizon = Math.max(0, Math.min(PROJECTILE_MAX_PREDICTION_SEC, Number(horizonSec) || 0));
    if (!(horizon > 0)) return current;
    var velocity = projectileTargetVelocity(targetId);
    var future = {
      x: current.x + velocity.x * horizon,
      y: current.y + velocity.y * horizon
    };

    /* 敵人逼近玩家時，預判不可穿過模擬層的停步距離；沒有速度或已經在停步點
       時自然維持原座標。玩家本身不套用這個限制。 */
    var stopGap = projectileTargetStopGap(targetId);
    if (stopGap > 0) {
      var player = playerPos();
      var cx = current.x - player.x, cy = current.y - player.y;
      var currentDist = Math.sqrt(cx * cx + cy * cy);
      var speed = Math.sqrt(velocity.x * velocity.x + velocity.y * velocity.y);
      var toward = (player.x - current.x) * velocity.x + (player.y - current.y) * velocity.y;
      if (speed > 0 && currentDist > stopGap && toward > 0) {
        var move = Math.min(speed * horizon, Math.max(0, currentDist - stopGap));
        future.x = current.x + velocity.x * move / speed;
        future.y = current.y + velocity.y * move / speed;
      }
    }
    return future;
  }
  function projectileNearTarget(x, y, targetId) {
    var target = posOf(targetId);
    var ent = targetId === 'pv-float' ? S.player : S.entities[targetId];
    var radius = Math.max(PROJECTILE_NEAR_HIT_RADIUS,
      ent && ent.hitHeight ? ent.hitHeight * 0.35 : PROJECTILE_NEAR_HIT_RADIUS);
    var dx = x - target.x, dy = y - target.y;
    return dx * dx + dy * dy <= radius * radius;
  }

  /* ---- 位置內插緩衝 ----
     模擬層的座標是 5Hz 的離散取樣，畫面要 60fps 連續播放，中間必須自己補。

     一開始用的是「外推」：估出速度，兩包之間自己往前走，再柔性修正回權威座標。
     實測發現行不通——面板的到達間隔並不穩定（量到 200／300ms 交替），
     而渲染幀時間也會抖，於是「補了多少」與「該補多少」永遠對不齊，
     修正項每包都在追趕或回拉，畫面上就是移動忽快忽慢。

     改用內插緩衝（遊戲連線同步的標準做法）：畫面固定播放 POS_BUFFER_MS 之前
     的狀態，在兩個真實取樣之間線性內插。位置因此是「當下時刻的純函數」——
     掉幀、封包早到晚到都不影響播放速度，速度完全等於模擬層的速度。
     代價是畫面比模擬層晚 POS_BUFFER_MS，但敵人、我方、鏡頭一起延遲，
     而且這是自動戰鬥、玩家不用瞄準，看不出來。

     緩衝長度要蓋得住最大的到達間隔（實測 300ms），否則會播到沒有資料的地方。 */
  var POS_BUFFER_MS = 240;
  var POS_MAX_EXTRAP_MS = 240;   // 資料斷了才短暫外推，避免整個畫面凍住
  var POS_KEEP = 16;             // 每個實體保留幾個取樣（5Hz × 16 ≈ 3 秒）

  function posTrack(ent, x, y, lift) {
    if (!ent.samples) ent.samples = [];
    var t = nowMs();
    var last = ent.samples[ent.samples.length - 1];
    lift = lift > 0 ? lift : 0;   // 離地高度（被漩渦拋物線拉扯時），跟座標一起內插
    if (last && t - last.t < 1) { last.x = x; last.y = y; last.lift = lift; return; }   // 同一毫秒內連續兩包
    ent.samples.push({ t: t, x: x, y: y, lift: lift });
    while (ent.samples.length > POS_KEEP) ent.samples.shift();
  }

  /* 取 renderT 這一刻該畫在哪。夾在兩個取樣之間就內插；
     比最舊的還舊（剛生出來）就用最舊的；比最新的還新（資料斷了）就短暫外推。 */
  function posSolve(ent, renderT) {
    var sm = ent.samples;
    if (!sm || !sm.length) return { x: ent.wx, y: ent.wy };
    if (sm.length === 1 || renderT <= sm[0].t) return { x: sm[0].x, y: sm[0].y, lift: sm[0].lift || 0 };
    var newest = sm[sm.length - 1];
    if (renderT >= newest.t) {
      var prev = sm[sm.length - 2];
      var span = newest.t - prev.t;
      var over = Math.min(renderT - newest.t, POS_MAX_EXTRAP_MS);
      if (span <= 0) return { x: newest.x, y: newest.y, lift: newest.lift || 0 };
      var k = over / span;
      return { x: newest.x + (newest.x - prev.x) * k, y: newest.y + (newest.y - prev.y) * k, lift: newest.lift || 0 };
    }
    for (var i = sm.length - 1; i > 0; i--) {
      var b = sm[i], a = sm[i - 1];
      if (renderT >= a.t && renderT <= b.t) {
        var f = (b.t - a.t) > 0 ? (renderT - a.t) / (b.t - a.t) : 1;
        var la = a.lift || 0, lb = b.lift || 0;
        return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, lift: la + (lb - la) * f };
      }
    }
    return { x: newest.x, y: newest.y, lift: newest.lift || 0 };
  }

  /* 目前這一幀要播放的時刻。 */
  function renderClock() { return nowMs() - POS_BUFFER_MS; }

  /* ---- 延遲播放佇列：取代「每則事件一個 setTimeout」（2026-10-06）----

     原本特效事件與飄字進顯示層後，各排一個 setTimeout(POS_BUFFER_MS+) 才真正播放。
     重負載（60 隻敵人、特效滿屏）實測：每秒排 1,050 個計時器、只被執行 514 個，
     懸著的計時器堆到 8,600 個，每個晚 4.6～7.6 秒才執行——
       · 特效與飄字晚幾秒才播（技能「不動」）、到了又過期（數字消失）；
       · 同一條計時器佇列上的 uiTick（setInterval 200ms）一起被卡住，技能頁整頁空白。
     計時器回呼本身很便宜（約 0.04ms，全部加起來不到主執行緒的 3%），
     問題不在成本：畫格迴圈（rAF）把主執行緒塞滿時，瀏覽器每幀只放行約 20 個計時器任務，
     上限約 600 個／秒，需求一超過佇列就無限堆積。

     改成在畫格內批次處理：到期的項目由 tickWorld 在每幀開頭一次取出，一幀可處理上百個，
     不受「每幀約 20 個計時器」的限制，也不再把其他計時器擠在後面。
     處理量用時間預算約束（LATER_BUDGET_MS），來不及的留到下一幀；
     飄字過期太久（LATER_FLOAT_MAX_LATE_MS）就不值得再畫了，直接丟；
     佇列另設上限（LATER_CAP）當最後防線，滿了先丟最舊的飄字。
     沒有過載時行為與 setTimeout 相同：到期那一幀就執行，只多等不到一幀。 */
  var LATER_BUDGET_MS = 6;               // 每幀最多花在到期項目上的時間
  var LATER_FLOAT_MAX_LATE_MS = 500;     // 飄字比預定時間晚超過這麼久就丟
  var LATER_CAP = 1500;                  // 佇列長度上限
  /* rank：0＝飄字（量最大、價值最低）、1＝特效事件。fn 在到期後執行，丟例外不影響其他項目。 */
  function laterFrame(fn, delayMs, rank) {
    var L = S.later;
    var item = { due: nowMs() + Math.max(0, delayMs || 0), fn: fn, rank: rank | 0 };
    var q = L.q, i = q.length;
    while (i > 0 && q[i - 1].due > item.due) i--;      // 多半是尾端插入；回頭找位置維持依到期時間排序
    q.splice(i, 0, item);
    if (q.length > LATER_CAP) laterShed(nowMs());
  }
  /* 佇列超過上限：先丟最舊的飄字，還是超過就丟最舊的任何項目。 */
  function laterShed(now) {
    var L = S.later, q = L.q;
    var over = q.length - LATER_CAP;
    if (over <= 0) return;
    for (var i = 0; i < q.length && over > 0; i++) {
      if (q[i].rank === 0) { q.splice(i, 1); i--; over--; L.dropped++; L.droppedFloat++; }
    }
    if (over > 0) { q.splice(0, over); L.dropped += over; }
  }
  /* 取出並執行所有到期的項目，總時間不超過 budgetMs。回傳這次執行的件數。 */
  function laterDrain(budgetMs) {
    var L = S.later, q = L.q;
    if (!q.length) return 0;
    var t0 = nowMs(), ran = 0;
    L.lastMaxLateMs = 0;
    while (q.length && q[0].due <= t0) {
      var item = q.shift();
      var late = t0 - item.due;
      if (late > L.lastMaxLateMs) L.lastMaxLateMs = late;
      if (late > L.maxLateMs) L.maxLateMs = late;
      if (item.rank === 0 && late > LATER_FLOAT_MAX_LATE_MS) { L.dropped++; L.droppedFloat++; continue; }
      try { item.fn(); } catch (err) {
        if (typeof console !== 'undefined' && console.error && (L.errLogged = (L.errLogged || 0) + 1) <= 3) console.error('[later]', err);
      }
      ran++;
      if (nowMs() - t0 >= budgetMs) break;
    }
    L.ran += ran;
    return ran;
  }

  /* ---- 序列幀載入 ----
     幀定義 JSON：
       { image, frameWidth, frameHeight,
         scale?, anchorY?,                       // 見 makeAnimSprite
         anims: { name: { row, frames, fps, loop, durations? } } }
     正式圖替換時只要維持這個結構即可，程式不用改。

     durations（每格毫秒，選填）：美術給的節奏往往不是等速——
     普攻在出手的那兩格是 75ms、其餘 100ms，那個落差就是打擊感。
     只有一個 fps 的話會被抹平。PIXI 的 AnimatedSprite 本來就吃
     {texture, time} 陣列並逐格計時，這裡只是把它接起來；
     有 durations 時 animationSpeed 要設 1（那時它是時間倍率，不是幀率）。
     沒給就照舊用 fps，舊資源一個字都不用改。

     多個動作可以指到同一個 row：普攻會在 attack1~3 之間隨機挑，
     但素材可能只有一段，指同一列即可，不必把同一段畫三份。 */
  function loadSheet(name, base, opts) {
    return fetch(base + '.json?v=' + Date.now()).then(function (r) {
      if (!r.ok) throw new Error('manifest http ' + r.status);
      return r.json();
    }).then(function (manifest) {
      if (Array.isArray(manifest.directions)) return loadDirectionalSheet(name, base, manifest, opts);
      return PIXI.Assets.load(base + '.png' + (opts && opts.assetVersion ? '?v=' + opts.assetVersion : '')).then(function (tex) {
        tex.source.scaleMode = 'nearest';   // 像素風：放大不要糊
        var anims = {};
        var speeds = {};
        var fw = manifest.frameWidth, fh = manifest.frameHeight;
        for (var key in manifest.anims) {
          if (!Object.prototype.hasOwnProperty.call(manifest.anims, key)) continue;
          var a = manifest.anims[key];
          var hasDur = Array.isArray(a.durations) && a.durations.length === a.frames;
          var frames = [];
          for (var i = 0; i < a.frames; i++) {
            var t = new PIXI.Texture({
              source: tex.source,
              frame: new PIXI.Rectangle(i * fw, a.row * fh, fw, fh)
            });
            frames.push(hasDur ? { texture: t, time: a.durations[i] } : t);
          }
          anims[key] = frames;
          /* 有逐格時間時 animationSpeed 是「時間倍率」，1 ＝ 照美術給的節奏；
             沒有的話它是幀率（PIXI 以 60fps 為基準）。 */
          speeds[key] = hasDur ? 1 : (a.fps || 8) / 60;
        }
        S.sheets[name] = { manifest: manifest, anims: anims, speeds: speeds, outline: null };
        // 階級輪廓沿用顯示時的逐幀快取，開機不掃描尚未出場的首領全圖集。
        /* 輪廓貼圖是從這份序列幀推出來的，所以在同一個地方一起備好。 */
        if (opts && opts.outline) S.sheets[name].outline = buildOutlineFrames(S.sheets[name], tex);
      });
    });
  }

  /* ---- 多方向序列幀（2026-09-22 主角換成 8 方向的騎士）----
     幀定義由 tools/build_character_sprites.cjs 從素材庫產生，不手改：
       { frameWidth, frameHeight,             邏輯格：所有動作共用同一個站立點
         directions: ['E','SE',…],            列＝方向，從正右方開始順時針每 45°（螢幕座標，y 向下）
         defaultDirection, scale, anchorX, anchorY,
         smooth,                              true＝線性取樣（3D 算圖，不是像素畫，放大用 nearest 會鋸齒）
         bakedShadow,                         影子畫在圖裡：不再另外畫腳下的橢圓
         anims: { 名稱: { image, outline, trim: {x,y,w,h}, frames, fps, loop, first?, hold?, strideSpeed? }
                  或 { from, reverse, fps, loop } } }       from＝拿另一個動作的幀（reverse＝倒著播）
     每個動作一張圖，每格只存 trim 那一塊（格子大多是空的）；貼圖用 Pixi 的 orig／trim
     還原成邏輯格，所以 anchor 對每個動作都一樣，切換動作時角色不會跳。
     first＝從第幾幀開始播（普攻與施法把架式砍短，出劍幀才跟得上傷害數字，見那支工具的說明）。
     輪廓也是工具先算好的：影子也不透明，執行期照 alpha 推會把地上的影子一起框起來。

     sheet.dirAnims[名稱][方向] 是那個方向的幀；sheet.anims[名稱] 留預設方向那一組，
     給不分方向的呼叫端（makeAnimSprite 的第一格、「這個動作存不存在」的判斷）照舊使用。 */
  function loadDirectionalSheet(name, base, manifest, opts) {
    var folder = base.slice(0, base.lastIndexOf('/') + 1);
    var dirCount = manifest.directions.length;
    var defaultDir = Math.max(0, Math.min(dirCount - 1, manifest.defaultDirection | 0));
    var fw = manifest.frameWidth, fh = manifest.frameHeight;
    var keys = Object.keys(manifest.anims);
    var wantOutline = !!(opts && opts.outline);
    var urls = [];
    keys.forEach(function (k) {
      var a = manifest.anims[k];
      if (a.image && urls.indexOf(folder + a.image) < 0) urls.push(folder + a.image);
      if (wantOutline && a.outline && urls.indexOf(folder + a.outline) < 0) urls.push(folder + a.outline);
    });
    return Promise.all(urls.map(function (u) { return PIXI.Assets.load(u); })).then(function (texs) {
      var byUrl = {};
      urls.forEach(function (u, i) {
        texs[i].source.scaleMode = manifest.smooth ? 'linear' : 'nearest';
        byUrl[u] = texs[i];
      });
      function cut(tex, a, d, i) {
        var t = a.trim;
        return new PIXI.Texture({
          source: tex.source,
          frame: new PIXI.Rectangle(i * t.w, d * t.h, t.w, t.h),
          orig: new PIXI.Rectangle(0, 0, fw, fh),
          trim: new PIXI.Rectangle(t.x, t.y, t.w, t.h)
        });
      }
      var dirAnims = {}, anims = {}, speeds = {};
      var outlineMap = wantOutline ? new Map() : null;
      keys.forEach(function (k) {
        var a = manifest.anims[k];
        if (!a.image) return;
        var body = byUrl[folder + a.image];
        var ring = outlineMap && a.outline ? byUrl[folder + a.outline] : null;
        var perDir = [];
        for (var d = 0; d < dirCount; d++) {
          var frames = [];
          for (var i = Math.max(0, a.first | 0); i < a.frames; i++) {
            var t = cut(body, a, d, i);
            /* 對照表的鍵是本體那一幀的 Texture：同 buildOutlineFrames，執行時拿 body.texture 查 */
            if (ring) outlineMap.set(t, cut(ring, a, d, i));
            frames.push(t);
          }
          perDir.push(frames);
        }
        dirAnims[k] = perDir;
      });
      keys.forEach(function (k) {
        var a = manifest.anims[k];
        if (!a.from || !dirAnims[a.from]) return;
        /* 同一批 Texture 物件換個順序或起點：輪廓對照表不必另外登記。
           first 是素材的原幀號，來源動作自己已經從它的 first 開始，差多少就再往後切多少。 */
        var skip = Math.max(0, (a.first | 0) - (manifest.anims[a.from].first | 0));
        dirAnims[k] = dirAnims[a.from].map(function (fr) {
          fr = fr.slice(skip);
          return a.reverse ? fr.reverse() : fr;
        });
      });
      Object.keys(dirAnims).forEach(function (k) {
        anims[k] = dirAnims[k][defaultDir];
        speeds[k] = (manifest.anims[k].fps || 8) / 60;
      });
      S.sheets[name] = {
        manifest: manifest, anims: anims, speeds: speeds, dirAnims: dirAnims, dirCount: dirCount,
        outline: outlineMap ? { map: outlineMap, source: null } : null
      };
    });
  }

  /* ---- 穿透式角色輪廓的貼圖 ----
     從序列幀自己的 alpha 推出一圈「只有邊緣」的貼圖，不必另外要一份美術素材
     （正式圖替換時也就不會漏掉輪廓那一份）：
       1. 把整格往半徑內的每個位移各畫一次，疊出一個放大的剪影（dilate）
       2. 用原圖 destination-out 挖掉本體，剩下的就是貼著角色外緣的一圈
       3. source-in 填白——顏色交給 sprite.tint，換色或給別的角色用都不必重算
     全程用 canvas 合成而不是逐像素讀 ImageData：getImageData 在 file:// 會因為
     畫布被污染而整支拋例外，合成則不會。
     逐格處理而不是整張一次做：位移會跨過格線，整張做會把隔壁格的角色糊進來。
     代價是角色若頂到格線，輪廓會在那裡被切掉——96×64 的格子裡角色只佔中間
     一小塊，實際不會發生。
     任何一步失敗就回 null，畫面單純沒有輪廓，其餘流程不受影響。 */
  function buildOutlineFrames(sheet, tex) {
    var res = tex && tex.source ? tex.source.resource : null;
    var iw = res ? (res.naturalWidth || res.width || 0) : 0;
    var ih = res ? (res.naturalHeight || res.height || 0) : 0;
    var manifest = sheet.manifest;
    var fw = manifest.frameWidth, fh = manifest.frameHeight;
    if (!iw || !ih || !fw || !fh) return null;
    var R = Math.max(1, Math.round(PLAYER_OUTLINE.radiusPx));
    /* 位移量表：半徑內的所有整數格點（不含原點）。用整個圓盤而不是八個方向，
       武器、髮尾這種細長的部位才不會出現斷點。 */
    var offs = [];
    for (var oy = -R; oy <= R; oy++) {
      for (var ox = -R; ox <= R; ox++) {
        if ((ox || oy) && (ox * ox + oy * oy) <= R * R + 0.01) offs.push(ox, oy);
      }
    }
    try {
      var out = document.createElement('canvas');
      out.width = iw; out.height = ih;
      var octx = out.getContext('2d');
      var cell = document.createElement('canvas');
      cell.width = fw + R * 2; cell.height = fh + R * 2;
      var cctx = cell.getContext('2d');
      if (!octx || !cctx) return null;
      var cols = Math.floor(iw / fw), rows = Math.floor(ih / fh);
      for (var ry = 0; ry < rows; ry++) {
        for (var cx = 0; cx < cols; cx++) {
          var sx = cx * fw, sy = ry * fh;
          cctx.globalCompositeOperation = 'source-over';
          cctx.clearRect(0, 0, cell.width, cell.height);
          for (var i = 0; i < offs.length; i += 2) {
            cctx.drawImage(res, sx, sy, fw, fh, R + offs[i], R + offs[i + 1], fw, fh);
          }
          cctx.globalCompositeOperation = 'destination-out';
          cctx.drawImage(res, sx, sy, fw, fh, R, R, fw, fh);
          cctx.globalCompositeOperation = 'source-in';
          cctx.fillStyle = '#ffffff';
          cctx.fillRect(0, 0, cell.width, cell.height);
          octx.drawImage(cell, R, R, fw, fh, sx, sy, fw, fh);
        }
      }
      var base = PIXI.Texture.from(out);
      base.source.scaleMode = 'nearest';    // 與本體同樣是像素風，放大不要糊
      /* 對照表的鍵是本體那一幀的 Texture 物件：執行時直接拿 body.texture 去查，
         不必自己追動畫狀態（curAnim／currentFrame 在動作切換的那一幀會對不上，
         而對不上就是輪廓和本體擺出不同姿勢）。 */
      var map = new Map();
      for (var key in sheet.anims) {
        if (!Object.prototype.hasOwnProperty.call(sheet.anims, key)) continue;
        var row = manifest.anims[key].row;
        var frames = sheet.anims[key];
        for (var fi = 0; fi < frames.length; fi++) {
          map.set(frames[fi].texture || frames[fi], new PIXI.Texture({
            source: base.source,
            frame: new PIXI.Rectangle(fi * fw, row * fh, fw, fh)
          }));
        }
      }
      return { map: map, source: base.source };
    } catch (err) {
      console.warn('[battle-renderer] 角色輪廓貼圖產生失敗，這場沒有輪廓：',
        err && err.message ? err.message : err);
      return null;
    }
  }

  /* 建立輪廓精靈。掛在獨立的輪廓層而**不是**角色的 root 底下：掛進 root 就會
     跟著本體一起被特效蓋住，那正是這個功能要解決的事。
     沒有輪廓貼圖（產生失敗或 ?outline=0）就回 null，其餘流程照舊。 */
  function makeOutlineSprite(sheetName, body) {
    var sheet = S.sheets[sheetName];
    if (!body) return null;
    /* 3D 身體沒有逐幀的輪廓圖，輪廓貼圖由 Hero3D 每幀即時算（見 hero3d.js makeBody）；2D 則查素材的輪廓圖集 */
    if (!body.hero3d && (!sheet || !sheet.outline)) return null;
    if (!S.layers || !S.layers.outline || outlineDisabledByQuery()) return null;
    var sp = new PIXI.Sprite();
    sp.anchor.copyFrom(body.anchor);
    sp.tint = PLAYER_OUTLINE.color;
    sp.alpha = PLAYER_OUTLINE.alpha;
    sp.visible = false;                  // 等第一次同步取到貼圖再顯示
    S.layers.outline.addChild(sp);
    return sp;
  }

  /* 輪廓與本體的逐幀對齊。
     輪廓不在 root 底下，沒有人會替它跟著動，所以這裡把 root → bodyWrap → body
     那條鏈自己算一次。只算到 root 為止：輪廓層與 root 同樣是 world 的直屬子層，
     鏡頭平移對兩邊一視同仁，不必重算。 */
  var _outlinePt = { x: 0, y: 0 };
  function rotateOutlinePt(pt, rad) {
    if (!rad) return;
    var c = Math.cos(rad), s = Math.sin(rad), x = pt.x;
    pt.x = x * c - pt.y * s;
    pt.y = x * s + pt.y * c;
  }
  /* 設置→遊戲設定「人物輪廓邊框」：關閉時所有輪廓精靈隱藏、也不再逐幀對齊；重新勾選後下一次同步就會顯示。 */
  function outlineEnabled() {
    return typeof GameSettings === 'undefined' || GameSettings.get('outline') !== false;
  }
  function syncOutline(ent) {
    var sp = ent ? ent.outline : null;
    if (!sp || sp.destroyed) return;
    if (!outlineEnabled()) { sp.visible = false; return; }
    var body = ent.body, wrap = ent.bodyWrap, root = ent.root;
    if (!body || body.destroyed || !wrap || !root || root.destroyed) { sp.visible = false; return; }
    var sheet = S.sheets[ent.sheetName];
    var tex = body.hero3d ? body.hero3dOutlineTex
      : ((sheet && sheet.outline) ? sheet.outline.map.get(body.texture) : null);
    if (!tex) { sp.visible = false; return; }   // 查不到對應幀就寧可不畫，也不要畫錯姿勢
    var pt = _outlinePt;
    pt.x = body.x * wrap.scale.x;
    pt.y = body.y * wrap.scale.y;
    rotateOutlinePt(pt, wrap.rotation);
    pt.x = (pt.x + wrap.x) * root.scale.x;
    pt.y = (pt.y + wrap.y) * root.scale.y;
    rotateOutlinePt(pt, root.rotation);
    sp.texture = tex;
    sp.x = root.x + pt.x;
    sp.y = root.y + pt.y;
    sp.rotation = root.rotation + wrap.rotation;
    sp.scale.set(root.scale.x * wrap.scale.x * body.scale.x,
      root.scale.y * wrap.scale.y * body.scale.y);
    sp.visible = root.visible && wrap.visible && body.visible;
  }

  /* 建立一個序列幀動畫精靈。

     scale 與 anchorY 由 manifest 給，因為它們是**那份素材的性質**，不是
     程式的設定：不同來源的角色圖，格子多大、角色在格子裡佔多少、腳底在
     第幾條掃描線，全都不一樣。寫死在這裡的話，換一組圖就得改程式。
       scale   把素材畫成想要的螢幕大小（像素風角色常常只佔格子的一小塊）
       anchorX 角色站立點在格子裡的**水平**比例。預設 0.5。
       anchorY 腳底在格子裡的比例。預設 0.92 是舊佔位圖的值，
               略高於實際腳底，讓陰影疊得進去。
     三者都沒給就維持原本的行為，舊資源不受影響。

     ⚠️ anchorX 不能想當然耳是 0.5。攻擊動作的斬弧會往兩側掃出去，
        所以匯出的格子往往比角色寬很多，而角色**不會**站在格子正中央——
        Clarice 的腳底在 96 寬的格子裡是 x=32.8，寫死 0.5（x=48）的結果是
        角色被畫在站立點左邊 15 貼圖px，乘上 3.15 倍就是螢幕上偏左 48px。 */
  function makeAnimSprite(sheetName, animName) {
    var sheet = S.sheets[sheetName];
    if (!sheet || !sheet.anims[animName]) return null;
    var meta = sheet.manifest.anims[animName];
    var sp = new PIXI.AnimatedSprite(sheet.anims[animName]);
    // 人物序列幀跟隨戰鬥ticker；獨立的shared ticker不受戰鬥暫停dt=0控制。
    sp.autoUpdate = false;
    sp.animationSpeed = sheet.speeds[animName];
    sp.loop = !!meta.loop;
    var ax = sheet.manifest.anchorX;
    var ay = sheet.manifest.anchorY;
    sp.anchor.set((typeof ax === 'number' && isFinite(ax)) ? ax : 0.5,
      (typeof ay === 'number' && isFinite(ay)) ? ay : 0.92);
    var k = sheet.manifest.scale;
    if (typeof k === 'number' && k > 0) sp.scale.set(k);
    sp.play();
    return sp;
  }
  function tickEntityAnimation(entity, ticker, dt) {
    var body = entity && entity.body;
    if (dt > 0 && body && !body.destroyed && body.playing && typeof body.update === 'function') {
      if (entity.npc3d) body.update(ticker, dt);
      else body.update(ticker);
    }
  }
  /* 這個動作在實體目前方向的那一組幀；不分方向的序列幀就是唯一那一組 */
  function animFrames(sheet, entity, animName) {
    var set = sheet.dirAnims && sheet.dirAnims[animName];
    if (!set) return sheet.anims[animName];
    return set[entity.dir | 0] || set[0];
  }
  /* 3D 身體（Hero3D.makeBody）：動作名沿用 2D 的，由 Hero3D.CLIP_FOR 對到 GLB 動畫。
     播完、保持最後一格、播完接回 baseAnim 的規則與下面 2D 那一套一致。 */
  function playHero3dAnim(entity, animName, backTo) {
    var sheet = S.sheets[entity.sheetName];
    var cfg = entity.npc3d ? Npc3D.play(entity.body, animName, entity.data && entity.data.aspd, entity.towerActionSeconds) : Hero3D.CLIP_FOR[animName];
    if (!cfg || !entity.body) return;
    if (entity.curAnim === animName && cfg.loop) return;
    entity.curAnim = animName;
    entity.texAnim = animName;
    if (!entity.npc3d) entity.body.hero3dPlay(cfg, sheet && sheet.speeds && sheet.speeds[animName]);
    entity.body.loop = !!cfg.loop;
    if (cfg.hold) {
      entity.body.onComplete = null;
    } else if (!cfg.loop) {
      entity.body.onComplete = function () {
        entity.curAnim = '';
        playAnim(entity, entity.baseAnim || backTo || 'idle');
      };
    } else {
      entity.body.onComplete = null;
    }
  }
  function playAnim(entity, animName, backTo) {
    if (entity.body && entity.body.hero3d) { playHero3dAnim(entity, animName, backTo); return; }
    var sheet = S.sheets[entity.sheetName];
    if (!sheet || !sheet.anims[animName] || !entity.body) return;
    if (entity.curAnim === animName && sheet.manifest.anims[animName].loop) return;
    var meta = sheet.manifest.anims[animName];
    entity.curAnim = animName;
    entity.texAnim = animName;     // 換方向時要知道身上是哪個動作的幀（curAnim 在播完那一刻會清空）
    entity.body.textures = animFrames(sheet, entity, animName);
    entity.body.animationSpeed = sheet.speeds[animName];
    entity.body.loop = !!meta.loop;
    entity.body.gotoAndPlay(0);
    if (meta.hold) {
      /* 播完停在最後一幀、curAnim 留著（死亡）：走路／站立的切換都會看到它而不去覆蓋 */
      entity.body.onComplete = null;
    } else if (!meta.loop) {
      entity.body.onComplete = function () {
        entity.curAnim = '';
        /* 讀「當下」的 baseAnim 而非呼叫時捕捉的 backTo：出招期間狀態可能已翻
           （例如這一擊清了場、walking 變 true），用過期值會站樁滑行。 */
        playAnim(entity, entity.baseAnim || backTo || 'idle');
      };
    } else {
      entity.body.onComplete = null;
    }
  }

  /* ---- 多方向：轉向 ----
     換方向時接著播同一個動作的同一幀——跑步中斜切過去，腳步不會從頭再來一次。
     Pixi 的 textures setter 會跳回第 0 幀並停住，所以幀號、播放狀態、速度都要自己接回去。 */
  function setEntityDir(entity, d) {
    var sheet = entity && S.sheets[entity.sheetName];
    if (!sheet || !sheet.dirAnims) return;
    var n = sheet.dirCount;
    d = ((d % n) + n) % n;
    if (entity.dir === d) return;
    entity.dir = d;
    var body = entity.body;
    if (body && body.hero3d) return;   // 3D 身體用連續轉角（turnToward 已經餵過），不分八格
    var set = entity.texAnim && sheet.dirAnims[entity.texAnim];
    if (!body || body.destroyed || !set) return;
    var frame = body.currentFrame, playing = body.playing, speed = body.animationSpeed;
    body.textures = set[d];
    body.animationSpeed = speed;
    if (playing) body.gotoAndPlay(frame); else body.gotoAndStop(frame);
  }
  /* 向量 → 方向格：0＝正右，順時針每 360/n 度（與素材的列順序一致，見 tools/build_character_sprites.cjs） */
  function dirFromVector(n, dx, dy) {
    var step = Math.PI * 2 / n;
    return ((Math.round(Math.atan2(dy, dx) / step) % n) + n) % n;
  }
  /* 移動時轉向的遲滯（度）：斜著走在兩格交界附近時，位移的角度會在交界兩側抖動，
     沒有遲滯就是逐幀在兩個方向之間來回跳。要超出目前那一格的半寬再多這麼多才轉。 */
  var DIR_TURN_HYSTERESIS_DEG = 10;
  /* sticky：移動用（帶遲滯）；出手面向目標用 false（精準面向，不遲疑） */
  function turnToward(entity, dx, dy, sticky) {
    var sheet = entity && S.sheets[entity.sheetName];
    if (!sheet || !sheet.dirAnims || (!dx && !dy)) return;
    if (entity.body && entity.body.hero3d) entity.body.hero3dFace(dx, dy);   // 3D：連續轉角，不用遲滯
    var n = sheet.dirCount;
    var d = dirFromVector(n, dx, dy);
    if (sticky && typeof entity.dir === 'number' && d !== entity.dir) {
      var step = 360 / n;
      var ang = Math.atan2(dy, dx) * 180 / Math.PI;
      var diff = Math.abs(((ang - entity.dir * step) % 360 + 540) % 360 - 180);
      if (diff < step / 2 + DIR_TURN_HYSTERESIS_DEG) return;
    }
    setEntityDir(entity, d);
  }
  /* 正在播出手動作（普攻、施法）：這段期間方向由目標決定，不因為邊打邊移動而轉走 */
  function actionLocked(entity) {
    var sheet = entity && S.sheets[entity.sheetName];
    var meta = sheet && entity.curAnim && sheet.manifest.anims[entity.curAnim];
    return !!(meta && !meta.loop && !meta.hold);
  }

  /* ---- 柔光貼圖（發亮用，一次生成重複使用） ---- */
  var _glowTex = null;
  function glowTexture() {
    if (_glowTex) return _glowTex;
    var c = document.createElement('canvas');
    c.width = c.height = 64;
    var g = c.getContext('2d');
    var grad = g.createRadialGradient(32, 32, 2, 32, 32, 32);
    grad.addColorStop(0, 'rgba(255,255,255,0.9)');
    grad.addColorStop(0.5, 'rgba(255,255,255,0.28)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, 64, 64);
    _glowTex = PIXI.Texture.from(c);
    return _glowTex;
  }

  /* ---- 圓點貼圖（粒子與拖尾共用，一次生成重複使用） ----
     這兩種東西原本每一顆都是 new PIXI.Graphics().circle().fill()。
     實測（scratch/_perf_bench2.html）貴的不是「建立」——每顆只要 0.013ms——
     而是每個 Graphics 都帶自己的一份幾何，彼此無法合批：一次施放幾百顆，
     就是幾百次獨立的繪製提交。改成同一張貼圖的 Sprite 之後全部併成一批，
     顏色差異用 tint 表現，畫面完全一樣。 */
  var _dotTex = null;
  function dotTexture() {
    if (_dotTex) return _dotTex;
    var c = document.createElement('canvas');
    c.width = c.height = 32;
    var g = c.getContext('2d');
    var grad = g.createRadialGradient(16, 16, 0, 16, 16, 16);
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(0.8, 'rgba(255,255,255,1)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, 32, 32);
    _dotTex = PIXI.Texture.from(c);
    return _dotTex;
  }
  /* 貼圖裡「實心」部分的半徑（16 × 0.8），換算縮放用。
     ⚠️ 柔邊留太寬，粒子看起來就會比原本的硬邊圓大一圈：可見光暈半徑是
     16/DOT_TEX_RADIUS 倍的指定半徑，這裡是 1.25 倍。第一版寫 0.55
     （＝1.8 倍）時，滿場粒子疊加後整片泛白。 */
  var DOT_TEX_RADIUS = 12.8;

  /* ---- 環形貼圖（命中爆點共用） ----
     ⚠️ 這是整個特效層最大的單項成本來源，改動前請先看實測數字。
     原本的命中環是每一幀 clear() 再 circle().stroke() 重畫一次。描邊要重新
     產生一整圈三角形帶，而且逐幀變動的 Graphics 完全無法合批；場上同時有
     數十個環時，中位幀時間就從 1.1ms 漲到 2.6ms（scratch/_perf_bench2.html
     情境 A 對 F）。改成固定貼圖 Sprite，擴張用 scale、消失用 alpha，
     每幀零幾何重建。
     視覺差異：原版的圈會邊擴散邊變細，貼圖版是等比放大。所以貼圖畫的是
     一圈「柔邊光環」而不是硬描邊——柔邊在放大時看不出線寬變化。

     ⚠️ 亮帶寬度一定要做窄，這條踩過一次。原版的描邊只有 1～5px，相對於
     半徑約 13%；第一版把漸層內半徑設成 0.58，亮帶佔了半徑 53%（四倍寬），
     圈的大小其實沒變，但變成一團厚環，一秒幾十發疊起來就在角色身上糊成
     一顆大光球。判斷是否過寬不要靠眼睛，用 scratch/_perf_verify.html
     的亮帶寬度斷言。 */
  var _ringTex = null;
  function ringTexture() {
    if (_ringTex) return _ringTex;
    var c = document.createElement('canvas');
    c.width = c.height = 128;
    var g = c.getContext('2d');
    /* 亮帶只佔最外圈 54.4～64（峰值在 59.2），相對峰值半徑約 16% */
    var grad = g.createRadialGradient(64, 64, 64 * 0.85, 64, 64, 64);
    grad.addColorStop(0, 'rgba(255,255,255,0)');
    grad.addColorStop(0.5, 'rgba(255,255,255,1)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grad;
    g.beginPath();
    g.arc(64, 64, 64, 0, Math.PI * 2);
    g.fill();
    _ringTex = PIXI.Texture.from(c);
    return _ringTex;
  }
  /* 亮帶峰值所在的半徑。縮放要對齊「看得到的那圈」，不是貼圖邊界——
     用 64（貼圖半徑）會讓實際亮圈比指定半徑小一截。 */
  var RING_TEX_RADIUS = 59.2;

  /* ---- 負載自適應降級 ----
     模擬層產生的事件量沒有上限，顯示層不能假設它很小：飛刀滿階時單次施放
     約 40 次彈射（7 把刀 × 5.4 跳），而第 7 階「神速飛刀」每次爆擊都扣冷卻，
     幾十次爆擊足以把 4 秒冷卻直接清光——所以那不是一次性尖峰，是持續滿載。
     這裡的原則：**裝飾性的東西在高載時先讓位，主體永遠保留**。
     拖尾與粒子屬於裝飾；投射物本體、命中爆點、傷害飄字屬於主體，任何負載
     都照畫，因為那是玩家真正在讀的資訊。 */
  var perfMode = false;   // 效能模式（ui.js 的畫面右上角按鈕）：特效上限降低、Preset 命中密度固定在下限
  function fxCap() { return perfMode ? MAX_FX_PERF : MAX_FX; }
  /* perfMode 是「實際生效」的狀態＝玩家開了效能模式，或自動降載（js/auto-perf.js）判定畫面吃緊。
     玩家的設定另存在 userPerfMode：自動降載只在玩家沒開時介入，玩家一按按鈕就以玩家為準並重新觀察。
     網址加 ?autoperf=0 關掉自動降載（效能量測做開／關對照時用）。 */
  var userPerfMode = false;
  var autoPerf = (typeof AutoPerf !== 'undefined' &&
    !(typeof location !== 'undefined' && /[?&]autoperf=0(&|$)/.test(location.search || ''))) ? AutoPerf.create() : null;
  function setPerfMode(on) {
    userPerfMode = !!on;
    if (autoPerf) autoPerf.reset();
    applyPerfMode(userPerfMode);
  }
  /* 每幀一次（tickWorld）：玩家沒開效能模式時，讓自動降載依 FPS 決定要不要暫時套用。
     背景分頁不算（rAF 被壓住的 FPS 不代表負載）；暫停中 tickWorld 不會跑到這裡，
     恢復後第一幀的間隔超過 maxGapMs，那一格自動作廢。 */
  function tickAutoPerf() {
    if (!autoPerf || userPerfMode || documentHidden()) return;
    var want = autoPerf.frame(typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());
    if (want !== perfMode) applyPerfMode(want);
  }
  function applyPerfMode(on) {
    perfMode = !!on;
    if (S.vfxrt && S.vfxrt.setPerfMode) S.vfxrt.setPerfMode(perfMode);
    applyDecorMotion();
    if (S.app && typeof resize === 'function') {
      resize();
      if (typeof layoutScene === 'function' && S.persp) layoutScene();   // 解析度變了：離屏貼圖重建
    }
  }
  /* 地形裝飾的火焰／煙霧動畫在效能模式下停住（擺件本身照畫：它們是會擋路的障礙，不能隱藏）。 */
  function applyDecorMotion() {
    if (S.decor && S.decor.setMotionEnabled) S.decor.setMotionEnabled(!perfMode);
  }
  function fxLoad() {
    return S.fx.length / fxCap();
  }
  function particleBudget(n) {
    var load = fxLoad();
    if (perfMode) return load >= 0.5 ? 0 : Math.max(1, Math.round(n * 0.3));
    if (load >= 0.85) return 0;
    if (load >= 0.6) return Math.max(1, Math.round(n * 0.35));
    return n;
  }
  function trailIntervalSec() {
    var load = fxLoad();
    if (load >= 0.85) return Infinity;   // 高載：完全停畫拖尾
    if (load >= 0.6) return 0.075;
    return 0.03;
  }

  /* 讀取 Phaser 範例使用的 flares.png，裁出 atlas 中名為 white 的 128×128 frame。
     範例的「火焰」不是單一素材，而是這張柔光粒子被連續發射、縮小、染色後的
     疊影；Canvas 版也沿用同一張圖，避免 DOM 與 Pixi 的火球輪廓再次分家。 */
  function loadFireFlare() {
    return PIXI.Assets.load('images/flares.png').then(function (tex) {
      tex.source.scaleMode = 'linear';
      S.fireFlareTex = new PIXI.Texture({
        source: tex.source,
        frame: new PIXI.Rectangle(392, 2, 128, 128)
      });
    });
  }

  function flareSprite(theme, x, y, scaleX, scaleY, tint, alpha, node) {
    var sp = new PIXI.Sprite(S.fireFlareTex || glowTexture());
    sp.anchor.set(0.5);
    sp.x = x;
    sp.y = y;
    sp.scale.set(scaleX, scaleY);
    sp.tint = cssColorToInt(tint, 0xffffff);
    sp.alpha = alpha;
    sp.blendMode = 'add';
    node.addChild(sp);
    return sp;
  }

  /* Phaser emitter 的 Canvas 移植：lifespan 2400、scale 0.70→0、speed 100、
     advance 2000，粒子顏色沿四色色票以 quad.out 方式插值；局部方向是飛行反方向
     ±10°，等價於範例向上 -100°～-80° 發射後再旋轉到投射物軸線。 */
  var PIXI_FLARE_COLORS = [0xfacc22, 0xf89800, 0xf83600, 0x9f0404];
  /* 超神【地爆天星】的殞石走更暗的紅（設計指定）：同一條插值曲線，只換色票。 */
  var PIXI_FLARE_COLORS_STARFALL = [0xe0451a, 0xa11208, 0x5c0a06, 0x260302];
  function flameColorIntAt(progress, colors) {
    var table = (colors && colors.length >= 2) ? colors : PIXI_FLARE_COLORS;
    var q = Math.max(0, Math.min(1, progress));
    q = 1 - (1 - q) * (1 - q);
    var pos = q * (table.length - 1);
    var idx = Math.min(table.length - 2, Math.floor(pos));
    var local = pos - idx;
    var a = table[idx], b = table[idx + 1];
    var ar = (a >> 16) & 255, ag = (a >> 8) & 255, ab = a & 255;
    var br = (b >> 16) & 255, bg = (b >> 8) & 255, bb = b & 255;
    return (Math.round(ar + (br - ar) * local) << 16) |
      (Math.round(ag + (bg - ag) * local) << 8) |
      Math.round(ab + (bb - ab) * local);
  }

  function flameProjectile(theme, small, sizeScale, colors) {
    var node = new PIXI.Container();
    var size = (typeof sizeScale === 'number' ? sizeScale : 1) * (small ? 0.58 : 1);
    var count = REDUCED_MOTION ? (small ? 8 : 14) : (small ? 14 : 26);
    var interval = 2 / count;
    var particles = [];
    var accumulator = 0;

    function spawn(age) {
      var sp = flareSprite(theme, 0, 0, 0.70 * size, 0.70 * size, 0xfacc22, 1, node);
      sp._age = age;
      sp._angle = Math.PI + (Math.random() * 20 - 10) * Math.PI / 180;
      sp._startScale = 0.70 * size;
      particles.push(sp);
    }

    /* Phaser advance:2000：先把過去兩秒已發射的粒子補進畫面。 */
    for (var i = 0; i < count; i++) spawn((i + 0.5) * interval);
    node._flameStop = false;
    node._flameUpdate = function (dt) {
      var safeDt = Math.max(0, Math.min(0.08, dt));
      if (!node._flameStop) {
        accumulator += safeDt;
        while (accumulator >= interval) {
          accumulator -= interval;
          spawn(0);
        }
      }
      for (var pi = particles.length - 1; pi >= 0; pi--) {
        var p = particles[pi];
        p._age += safeDt * (node._flameStop ? 2.5 : 1);
        if (p._age >= 2.4) {
          if (p.parent) node.removeChild(p);
          p.destroy();
          particles.splice(pi, 1);
          continue;
        }
        var life = p._age / 2.4;
        var distance = 100 * p._age;
        var scale = p._startScale * Math.cos(life * Math.PI * 0.5);
        p.x = Math.cos(p._angle) * distance;
        p.y = Math.sin(p._angle) * distance;
        p.scale.set(scale, scale);
        p.tint = flameColorIntAt(life, colors);
        p.alpha = Math.max(0, (1 - life) * (node._flameStop ? 0.7 : 1));
      }
    };
    return node;
  }

  /* ---- 地面 ----
     可四方連續的地板貼圖，以 TilingSprite 平鋪，tilePosition 跟著鏡頭反向捲動＝貼在世界座標上。
     圖檔在 images/ground/（tools/gen_ground_tiles.py 產生，正式圖直接換同名檔案即可）：
       ground_<地圖識別碼>.png 優先，沒有就用 ground_default.png，
       兩者都載不到才退回下面這張程序化的暫代圖。 */
  function groundFallbackTexture() {
    var c = document.createElement('canvas');
    c.width = c.height = 96;
    var g = c.getContext('2d');
    g.fillStyle = '#3a3a42';
    g.fillRect(0, 0, 96, 96);
    // 備援保持純底色，不畫邊框或規律點陣，載入前也不露出方格。
    return PIXI.Texture.from(c);
  }
  var _groundTexCache = {};
  var GROUND_ASSET_VERSION = '20261031-sanctuary-ornate';
  function loadGroundTexture(zoneKey) {
    var name = zoneKey ? ('ground_' + zoneKey) : 'ground_default';
    if (_groundTexCache[name] === 'failed') return;
    if (_groundTexCache[name]) { applyGroundTexture(_groundTexCache[name]); return; }
    var generated = typeof BattleDecor !== 'undefined' && BattleDecor.buildGround && BattleDecor.buildGround(zoneKey);
    if (generated) {
      var groundTex = new PIXI.Texture({source:new PIXI.CanvasSource({resource:generated,scaleMode:'linear',addressMode:'repeat'})});
      _groundTexCache[name]=groundTex;applyGroundTexture(groundTex);return;
    }
    _groundTexCache[name] = 'loading';
    PIXI.Assets.load('images/ground/' + name + '.png?v=' + GROUND_ASSET_VERSION).then(function (tex) {
      _groundTexCache[name] = tex;
      // 通用貼圖晚到不可蓋掉已選地貌，只在該地貌載入失敗時作後備。
      if (S.zoneKey === zoneKey || name === 'ground_default' && _groundTexCache['ground_' + S.zoneKey] === 'failed') applyGroundTexture(tex);
    }).catch(function () {
      _groundTexCache[name] = 'failed';
      if (name !== 'ground_default') loadGroundTexture(null);   // 退回通用底圖
    });
  }
  /* ---- GM 測試場景（js/combat.js gmTestMapEnter）----
     全空的方格地板：不鋪地形裝飾、不套地圖貼圖。方格軸向對齊世界座標（不轉 45°），
     一格＝一次 12 米的擺放間距（120 單位），格內再切四等分當刻度。
     點擊戰場（點地面走、點怪攻擊）也只在這個場景生效，座標換算見 testMapClick。 */
  var TEST_MAP_CELL = 120;
  var _testMapTex = null;
  function testMapGridTexture() {
    if (_testMapTex) return _testMapTex;
    var size = TEST_MAP_CELL * 2, c = document.createElement('canvas');
    c.width = c.height = size;
    var g = c.getContext('2d');
    g.fillStyle = '#34373f';
    g.fillRect(0, 0, size, size);
    g.fillStyle = '#2d3037';                       // 棋盤格交錯，遠處也分得出格子
    g.fillRect(0, 0, TEST_MAP_CELL, TEST_MAP_CELL);
    g.fillRect(TEST_MAP_CELL, TEST_MAP_CELL, TEST_MAP_CELL, TEST_MAP_CELL);
    g.strokeStyle = 'rgba(255,255,255,0.07)';      // 刻度線
    g.lineWidth = 1;
    for (var i = 1; i < 8; i++) {
      var q = i * TEST_MAP_CELL / 4;
      g.beginPath(); g.moveTo(q + 0.5, 0); g.lineTo(q + 0.5, size); g.moveTo(0, q + 0.5); g.lineTo(size, q + 0.5); g.stroke();
    }
    g.strokeStyle = 'rgba(255,255,255,0.22)';      // 12 米格線
    g.lineWidth = 2;
    for (var j = 0; j < 2; j++) {
      var m = j * TEST_MAP_CELL;
      g.beginPath(); g.moveTo(m + 1, 0); g.lineTo(m + 1, size); g.moveTo(0, m + 1); g.lineTo(size, m + 1); g.stroke();
    }
    _testMapTex = new PIXI.Texture({ source: new PIXI.CanvasSource({ resource: c, scaleMode: 'linear', addressMode: 'repeat' }) });
    return _testMapTex;
  }
  function setTestMapScene(on) {
    on = !!on;
    if (on === !!S.testMap) return;
    S.testMap = on;
    resize();   // 場景切換會改變有效鏡頭鎖定，立即刷新距離與百分比
    if (S.decor) S.decor.setVisible(!on);
    var g = S.groundTile;
    if (!g || g.destroyed) return;
    if (on) {
      g.tileRotation = 0;
      g.texture = testMapGridTexture();
      g.tint = 0xffffff;
    } else {
      g.tileRotation = GROUND_TILE_ROTATION;
      var name = S.zoneKey ? ('ground_' + S.zoneKey) : 'ground_default';
      var cached = _groundTexCache[name];
      if (cached && typeof cached !== 'string') applyGroundTexture(cached);
      else loadGroundTexture(S.zoneKey || null);
    }
  }
  function applyGroundTexture(tex) {
    if (!S.groundTile || S.groundTile.destroyed || !tex || typeof tex === 'string') return;
    if (S.testMap) return;                      // 測試場景用自己的方格地板
    if (S.arena && S.arena.active()) return;   // 魔王祭壇有自己的地板；野外的貼圖晚到也不能蓋掉它
    S.groundTile.texture = tex;
    // 用圖本身的顏色；地形裝飾的「地下」階段帶會壓暗（S.groundTint，見 js/battle-decor.js）
    S.groundTile.tint = S.demonRealmVisible ? DEMON_REALM_GROUND_TINT : (S.groundTint || 0xffffff);
  }
  /* 地板捲動：地板鋪在螢幕座標的 bg 層，靠 tilePosition 反向捲動假裝自己釘在世界上。
     地板的 TilingSprite 掛在 scale.y = GROUND_Y_SCALE 的地面平面容器裡（見 buildScene），
     所以 tilePosition 用的是世界單位；震動是畫面像素，縱向要換回世界單位。
     貼圖是可四方連續的，所以取一個週期的餘數就好。角色的世界座標會隨著推進一路長大
     （一場下來幾十萬），直接丟給 tilePosition 會踩到 float32 的精度上限，地板開始抖；
     取餘數之後畫面完全一樣，數值永遠是小數。圖樣轉過 GROUND_TILE_ROTATION，
     週期是邊長 × GROUND_TILE_PERIOD（貼圖必須是正方形，images/ground/*.png 都是 256×256）。 */
  function syncGroundScroll(cam, shx, shy) {
    var g = S.groundTile;
    if (!g) return;
    var tex = g.texture;
    var period = S.testMap ? 1 : GROUND_TILE_PERIOD;   // 測試場景的方格不轉角度，週期就是貼圖邊長
    var perX = ((tex && tex.width) || 128) * period;
    var perY = ((tex && tex.height) || 128) * period;
    g.tilePosition.x = -(cam.x % perX) + shx;
    g.tilePosition.y = -(cam.y % perY) + screenToGroundY(shy);
  }
  function syncZone(zoneKey, stageNum) {
    // 地形裝飾依「地圖＋階段帶」換組合（同一組時 setScene 直接返回，5Hz 呼叫沒有成本）
    if (S.decor && !S.testMap) S.decor.setScene(zoneKey, stageNum);
    if (zoneKey === S.zoneKey) return;
    S.zoneKey = zoneKey;
    loadGroundTexture(zoneKey);
    preloadZoneNpcSprites(zoneKey);
  }

  /* ============ 實體 ============ */

  /* 階級效果只取本體 alpha，不包含陰影、血條或身後的圓形光暈：
     外框光暈（outer，只在輪廓外）與內部混色（inner，純色遮罩）濃度各自設定。
     每個本體 Texture 只製作一次無色遮罩，三階共用；逐幀僅換貼圖與姿勢，
     不使用每隻NPC各一份的離屏Filter，也不在Ticker重畫Canvas。 */
  var NPC_RANK_MASKS = new WeakMap();
  var NPC_EMOJI_TEXTURES = new Map();
  var NPC_ELITE_GLOW_ALPHA = 0.7;
  var NPC_ELITE_ADV_GLOW_ALPHA = 0.7;
  var NPC_ELITE_BLEND_ALPHA = 0.4;
  var NPC_ELITE_ADV_BLEND_ALPHA = 0.4;
  var NPC_RANK_STYLES = {
    elite: { rim: 0x329dff, inner: 0x70cfff, glow: NPC_ELITE_GLOW_ALPHA, blend: NPC_ELITE_BLEND_ALPHA },
    elite_adv: { rim: 0xffcf32, inner: 0xffe878, glow: NPC_ELITE_ADV_GLOW_ALPHA, blend: NPC_ELITE_ADV_BLEND_ALPHA },
    /* BOSS只保留外層光暈，不以階級顏色覆蓋模型本色。 */
    boss: { rim: 0xff3020, inner: 0xffb43c, glow: 1, blend: 0 },
    /* 封魔塔 BOSS 依塔區換光色（使用者 2026-11-09）：1~50 層藍、51~100 層紫、101~150 層紅。
       分段沿用塔區旗標（formula.js isHellTowerFloor／isPurgatoryTowerFloor，界線在 data.js TOWER_*_MAX_FLOOR）。 */
    towerTrial: { rim: 0x329dff, inner: 0x70cfff, glow: 1, blend: 0 },
    towerHell: { rim: 0xb45cff, inner: 0xdcaaff, glow: 1, blend: 0 },
    towerPurgatory: { rim: 0xff3020, inner: 0xffb43c, glow: 1, blend: 0 }
  };
  function npcRankStyle(data) {
    if (data.towerBoss) {
      return data.purgatory ? NPC_RANK_STYLES.towerPurgatory
        : (data.hell ? NPC_RANK_STYLES.towerHell : NPC_RANK_STYLES.towerTrial);
    }
    if (data.isBoss || data._tier === 'boss' || data._tier === 'tower') return NPC_RANK_STYLES.boss;
    if (data._tier === 'elite_adv') return NPC_RANK_STYLES.elite_adv;
    if (data.elite || data._tier === 'elite') return NPC_RANK_STYLES.elite;
    return null;
  }
  /* emoji備援也先做成精靈，讓覆光與本體使用完全相同的透明輪廓。 */
  function makeNpcEmojiBody(data, scale) {
    var size = Math.round(40 * scale), text = data.emoji || '👾';
    var key = size + '|' + text, tex = NPC_EMOJI_TEXTURES.get(key);
    if (!tex) {
      var canvas = document.createElement('canvas'), ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.font = size + 'px sans-serif';
      var m = ctx.measureText(text);
      var ascent = Math.ceil(m.actualBoundingBoxAscent || size);
      var descent = Math.ceil(m.actualBoundingBoxDescent || size * 0.2);
      var left = Math.ceil(Math.max(0, m.actualBoundingBoxLeft || 0));
      canvas.width = Math.ceil(Math.max(m.width, m.actualBoundingBoxRight || 0)) + left + 2;
      canvas.height = ascent + descent + 2;
      ctx.font = size + 'px sans-serif';
      ctx.fillStyle = '#ffffff';
      ctx.fillText(text, left + 1, ascent + 1);
      tex = PIXI.Texture.from(canvas);
      NPC_EMOJI_TEXTURES.set(key, tex);
    }
    var sp = new PIXI.Sprite(tex);
    sp.anchor.set(0.5, 0.94);
    return sp;
  }
  function buildNpcRankMasks(tex) {
    if (!tex || !tex.source || !tex.source.resource) return null;
    if (NPC_RANK_MASKS.has(tex)) return NPC_RANK_MASKS.get(tex);
    var res = tex.source.resource, f = tex.frame, orig = tex.orig || f;
    if (!f || !orig.width || !orig.height) return null;
    /* 統一遮罩解析度，外框不隨原始圖片像素密度而忽粗忽細；留白防止貼邊裁切。 */
    var k = 128 / Math.max(orig.width, orig.height), pad = 14;
    var w = Math.ceil(orig.width * k), h = Math.ceil(orig.height * k);
    function canvas() {
      var c = document.createElement('canvas'); c.width = w + pad * 2; c.height = h + pad * 2; return c;
    }
    // 兩張遮罩都會讀回像素。留在 CPU 可避免在 Pixi 的幀回呼內等待 GPU 指令佇列。
    var mask = canvas(), mc = mask.getContext('2d', { willReadFrequently: true });
    if (!mc) return null;
    mc.imageSmoothingEnabled = false;
    var trim = tex.trim, r = tex.source.resolution || 1;
    mc.drawImage(res, f.x * r, f.y * r, f.width * r, f.height * r,
      pad + (trim ? trim.x : 0) * k, pad + (trim ? trim.y : 0) * k, f.width * k, f.height * k);
    /* 黑色描邊維持黑色：內部混色遮罩略過黑色像素。只在貼圖首次快取時讀取，
       不在Ticker逐幀掃描，也不改外側階級光暈的完整輪廓。 */
    var inner = canvas(), ic = inner.getContext('2d', { willReadFrequently: true });
    if (ic && typeof ic.getImageData === 'function') {
      try {
        ic.drawImage(mask, 0, 0);
        var blendPixels = ic.getImageData(0, 0, inner.width, inner.height);
        whitenNpcBlendPixels(blendPixels.data);
        ic.putImageData(blendPixels, 0, 0);
      } catch (ignore) { inner = mask; }
    } else { inner = mask; }
    mc.globalCompositeOperation = 'source-in'; mc.fillStyle = '#ffffff'; mc.fillRect(0, 0, mask.width, mask.height);
    /* 外框光暈：多個距離的膨脹差只出現在輪廓外側，內部不疊光。
       外側光暈維持Canvas合成，也不會把序列圖相鄰格的像素帶進來。 */
    function band(radius) {
      var c = canvas(), ctx = c.getContext('2d');
      ctx.drawImage(mask, 0, 0);
      for (var i = 0; i < 8; i++) {
        var a = i * Math.PI / 4;
        ctx.drawImage(mask, Math.cos(a) * radius, Math.sin(a) * radius);
      }
      ctx.globalCompositeOperation = 'destination-out'; ctx.drawImage(mask, 0, 0); return c;
    }
    var outer = canvas(), oc = outer.getContext('2d');
    oc.globalAlpha = 0.65; oc.filter = 'blur(2.4px)'; oc.drawImage(band(3), 0, 0);
    oc.globalAlpha = 0.35; oc.filter = 'blur(1.1px)'; oc.drawImage(band(1.2), 0, 0);
    /* Blur會重新滲入本體，最後再扣除完整輪廓，讓黑邊不被外側光暈蓋色。 */
    oc.filter = 'none'; oc.globalAlpha = 1; oc.globalCompositeOperation = 'destination-out';
    /* 半透明細邊也完整遮住光暈；原本體貼圖與柔邊透明度保持。僅首次快取時處理。 */
    if (typeof mc.getImageData === 'function') {
      try {
        var coverage = mc.getImageData(0, 0, mask.width, mask.height);
        solidifyNpcOcclusionPixels(coverage.data);
        mc.putImageData(coverage, 0, 0);
      } catch (ignore) { /* 保留原Canvas輪廓退路。 */ }
    }
    oc.drawImage(mask, 0, 0);
    /* 內部混色直接用本體輪廓的純色遮罩，依「混色濃度」把顏色揉進模型。 */
    var result = { inner: PIXI.Texture.from(inner), outer: PIXI.Texture.from(outer),
      width: orig.width, height: orig.height, k: k, pad: pad };
    NPC_RANK_MASKS.set(tex, result);
    return result;
  }
  /* 3D 身體（Npc3D）的階級光暈：3D 畫布是同一張貼圖、內容逐幀換姿勢，不能沿用上面以貼圖為鍵的一次性快取
     （那樣光暈會永遠停在第一幀的 2D 剪影）。改為 3D 畫布每重畫一次（body.hero3dFrame 變了）就從當幀剪影
     重算外框光暈與內部混色，光暈貼著 3D 模型當下的輪廓走。
     遮罩取 3D 畫布的一半解析度；半徑與模糊沿用 2D 的數值，模型約佔畫布一半高，光暈寬度與 2D 精靈的比例相當。
     逐幀只做 Canvas 合成，不讀回像素（getImageData），也不用 Pixi Filter。 */
  var NPC3D_RANK_MASK_PX = 256;
  function buildNpc3dRankMasks(body) {
    var ctrl = body.hero3d, st = body.npc3dRank;
    if (!ctrl || !ctrl.canvas) return null;
    if (!st) {
      var n = NPC3D_RANK_MASK_PX;
      var make = function () { var c = document.createElement('canvas'); c.width = c.height = n; return c; };
      st = body.npc3dRank = { mask: make(), band: make(), outer: make(), frame: NaN };
      st.innerTex = PIXI.Texture.from(st.mask); st.innerTex.source.scaleMode = 'linear';
      st.outerTex = PIXI.Texture.from(st.outer); st.outerTex.source.scaleMode = 'linear';
      st.result = { inner: st.innerTex, outer: st.outerTex, width: ctrl.size, height: ctrl.size, k: n / ctrl.size, pad: 0 };
    }
    if (st.frame === body.hero3dFrame) return st.result;
    st.frame = body.hero3dFrame;
    var mask = st.mask, w = mask.width, h = mask.height;
    var mc = mask.getContext('2d'), bc = st.band.getContext('2d'), oc = st.outer.getContext('2d');
    if (!mc || !bc || !oc) return null;
    /* 當幀剪影（純白），同時就是內部混色遮罩：3D 模型沒有 2D 精靈的黑色描邊，不必另外略過黑色像素。 */
    mc.globalCompositeOperation = 'source-over';
    mc.clearRect(0, 0, w, h);
    mc.drawImage(ctrl.canvas, 0, 0, w, h);
    mc.globalCompositeOperation = 'source-in';
    mc.fillStyle = '#ffffff'; mc.fillRect(0, 0, w, h);
    mc.globalCompositeOperation = 'source-over';
    /* 外框光暈：與 2D 相同的兩圈膨脹差＋模糊，只出現在輪廓外側。 */
    function band(radius) {
      bc.globalCompositeOperation = 'source-over';
      bc.clearRect(0, 0, w, h);
      bc.drawImage(mask, 0, 0);
      for (var i = 0; i < 8; i++) {
        var a = i * Math.PI / 4;
        bc.drawImage(mask, Math.cos(a) * radius, Math.sin(a) * radius);
      }
      bc.globalCompositeOperation = 'destination-out'; bc.drawImage(mask, 0, 0);
      bc.globalCompositeOperation = 'source-over';
      return st.band;
    }
    oc.globalCompositeOperation = 'source-over'; oc.filter = 'none'; oc.globalAlpha = 1;
    oc.clearRect(0, 0, w, h);
    oc.globalAlpha = 0.65; oc.filter = 'blur(2.4px)'; oc.drawImage(band(3), 0, 0);
    oc.globalAlpha = 0.35; oc.filter = 'blur(1.1px)'; oc.drawImage(band(1.2), 0, 0);
    /* 模糊會滲回本體：扣兩次剪影，連 3D 抗鋸齒的半透明邊也幾乎不留光（取代 2D 的讀像素實心化）。 */
    oc.filter = 'none'; oc.globalAlpha = 1; oc.globalCompositeOperation = 'destination-out';
    oc.drawImage(mask, 0, 0); oc.drawImage(mask, 0, 0);
    oc.globalCompositeOperation = 'source-over';
    st.innerTex.source.update(); st.outerTex.source.update();
    return st.result;
  }
  function releaseNpc3dRankMasks(body) {
    var st = body && body.npc3dRank;
    if (!st) return;
    body.npc3dRank = null;
    st.innerTex.destroy(true); st.outerTex.destroy(true);
  }
  function solidifyNpcOcclusionPixels(pixels) {
    for (var p = 3; p < pixels.length; p += 4) {
      if (pixels[p] >= 128) pixels[p] = 255;
    }
  }
  function whitenNpcBlendPixels(pixels) {
    for (var p = 0; p < pixels.length; p += 4) {
      if (pixels[p] <= 8 && pixels[p + 1] <= 8 && pixels[p + 2] <= 8) pixels[p + 3] = 0;
      pixels[p] = pixels[p + 1] = pixels[p + 2] = 255;
    }
  }
  function syncNpcRankGlow(ent) {
    var style = npcRankStyle(ent.data), body = ent.body, glow = ent.rankGlow;
    /* 零血量就隱藏（同血條與腳下光圈）：擊殺後死亡動畫會延後 DEATH_ANIM_DELAY_MS，這段期間外框不能還亮著。 */
    if (ent.state === 'dying' || ent.state === 'gone' || (ent.data && ent.data.hp <= 0)) {
      if (glow) { glow.outer.visible = false; glow.inner.visible = false; }
      return;
    }
    if (!style || !body || body.destroyed) {
      if (glow) { glow.outer.destroy(); glow.inner.destroy(); ent.rankGlow = null; }
      return;
    }
    var masks = body.hero3d ? buildNpc3dRankMasks(body) : buildNpcRankMasks(body.texture);
    if (!masks) {
      if (glow) { glow.outer.visible = false; glow.inner.visible = false; }
      return;
    }
    if (!glow) {
      glow = ent.rankGlow = { outer: new PIXI.Sprite(masks.outer), inner: new PIXI.Sprite(masks.inner) };
      ent.bodyWrap.addChild(glow.outer); ent.bodyWrap.addChild(glow.inner);
    }
    glow.outer.texture = masks.outer; glow.inner.texture = masks.inner;
    glow.outer.tint = style.rim; glow.inner.tint = style.inner;
    /* BOSS外暈置於本體後方，避免低解析度遮罩的柔邊滲入模型蓋色；階級切換時同步恢復順序。 */
    var bodyIndex = ent.bodyWrap.getChildIndex(body), outerIndex = ent.bodyWrap.getChildIndex(glow.outer);
    if ((!style.blend && outerIndex > bodyIndex) || (style.blend > 0 && outerIndex < bodyIndex)) {
      ent.bodyWrap.setChildIndex(glow.outer, bodyIndex);
    }
    /* 與本體同父層，抖動、死亡壓扁、淡出與billboard矩陣自然共用；
       本體自己還有成長縮放／anchor／翻面，兩層也必須逐幀同步。 */
    var ax = body.anchor.x, ay = body.anchor.y;
    for (var i = 0; i < 2; i++) {
      var sp = i ? glow.inner : glow.outer;
      sp.anchor.set((ax * masks.width * masks.k + masks.pad) / sp.texture.width,
        (ay * masks.height * masks.k + masks.pad) / sp.texture.height);
      sp.position.copyFrom(body.position); sp.scale.set(body.scale.x / masks.k, body.scale.y / masks.k);
      sp.rotation = body.rotation; sp.skew.copyFrom(body.skew);
      sp.pivot.set(body.pivot.x * masks.k, body.pivot.y * masks.k);
      sp.alpha = body.alpha * (i ? style.blend : style.glow);
      sp.visible = body.visible && (!i || style.blend > 0);
    }
  }

  /* 敵人本體的視覺（emoji 文字或圖檔精靈）。回傳 display object，腳底置中。 */
  function makeMobBody(data, scale) {
    if (data.img && S.imgTex[data.img] && S.imgTex[data.img] !== 'loading' && S.imgTex[data.img] !== 'failed') {
      var sp = new PIXI.Sprite(S.imgTex[data.img]);
      sp.anchor.set(0.5, 1);
      var target = 64 * scale;
      var k = target / Math.max(sp.texture.width, sp.texture.height);
      sp.scale.set(k);
      return sp;
    }
    if (npcRankStyle(data)) {
      var emojiBody = makeNpcEmojiBody(data, scale);
      if (emojiBody) return emojiBody;
    }
    var t = new PIXI.Text({
      text: data.emoji || '👾',
      style: { fontFamily: 'sans-serif', fontSize: Math.round(40 * scale), align: 'center' }
    });
    t.anchor.set(0.5, 0.94);
    return t;
  }
  /* 圖檔敵人：背景載圖，載到後把場上同圖敵人的本體換成圖片精靈 */
  function requestMobImage(src) {
    if (!src || S.imgTex[src]) return;
    S.imgTex[src] = 'loading';
    PIXI.Assets.load('images/' + src).then(function (tex) {
      S.imgTex[src] = tex;
      for (var id in S.entities) {
        if (!Object.prototype.hasOwnProperty.call(S.entities, id)) continue;
        var e = S.entities[id];
        if (e.data && e.data.img === src && !e.sheetName && e.state !== 'dying') refreshMobBody(e);
      }
    }).catch(function () {
      S.imgTex[src] = 'failed';
      Object.keys(S.entities).forEach(function (id) {
        var ent = S.entities[id];
        if (ent.data && ent.data.img === src && !ent.npc3d && !ent.npcSprite) captureEntityBodyBox(ent);
      });
    });
  }
  function refreshMobBody(e) {
    if (e.npc3d) return;
    var next = makeMobBody(e.data, e.visScale);
    if (!next) return;
    var idx = e.bodyWrap.getChildIndex(e.body);
    e.body.destroy();
    e.body = next;
    e.bodyWrap.addChildAt(next, idx);
    captureEntityBodyBox(e);
    if (e.eliteDeco) e.eliteDeco.baseScale = Math.abs(next.scale.x);
    syncNpcRankGlow(e);
  }

  /* ---- NPC 序列幀（2026-10-31）----
     NPC 配置表的「站立／移動／攻擊／死亡圖像」→ NPC_CONFIG_TABLE[id].sprite（檔名，不含 .png），
     檔案與逐檔節奏在 images/sprites/npc/（由 tools/npc-sprites/build_npc_sprites.py 產生）。
     動作缺了就退回：移動→站立、攻擊→不播（沿用撲擊）、死亡→舊的壓扁淡出；站立都沒有就繼續用 emoji。
     圖還沒載到之前先用 emoji 頂著，載到後 adoptNpcSprite 把場上同款敵人的本體換成序列幀。 */
  var NPC_SPRITE_DIR = 'images/sprites/npc/';
  var NPC_SPRITE_VER = '20261130-skeleton-facing-v1';
  function npcSpriteDef(data) {
    var t = (typeof NPC_CONFIG_TABLE !== 'undefined' && data && data.npcId) ? NPC_CONFIG_TABLE[data.npcId] : null;
    return (t && t.sprite && t.sprite.idle) ? t : null;
  }
  function loadNpcManifest() {
    if (S.npcManifestP) return S.npcManifestP;
    S.npcManifestP = fetch(NPC_SPRITE_DIR + 'npc.json?v=' + NPC_SPRITE_VER).then(function (r) {
      if (!r.ok) throw new Error('npc manifest http ' + r.status);
      return r.json();
    }).then(function (m) { S.npcManifest = m; return m; });
    return S.npcManifestP;
  }
  function requestNpcSheet(def) {
    var name = 'npc:' + def.id;
    if (S.npcSheetState[name]) return;
    S.npcSheetState[name] = 'loading';
    loadNpcManifest().then(function (man) {
      var sp = def.sprite, idleMeta = man.stems[sp.idle];
      if (!idleMeta) throw new Error('站立圖像不在 npc.json：' + sp.idle);
      var ch = man.chars[idleMeta.char];
      var anims = {}, speeds = {}, metaAnims = {};
      var jobs = ['idle', 'walk', 'attack', 'die'].map(function (a) {
        var stem = sp[a];
        /* 移動圖與站立圖同名（懸浮怪、只有一組動畫）就不另註冊 walk，免得兩個動作切換時一直從頭播 */
        var meta = (stem && (a === 'idle' || stem !== sp.idle)) ? man.stems[stem] : null;
        if (!meta) return null;
        return PIXI.Assets.load(NPC_SPRITE_DIR + stem + '.png?v=' + NPC_SPRITE_VER).then(function (tex) {
          tex.source.scaleMode = 'nearest';
          var c = man.chars[meta.char], frames = [];
          for (var i = 0; i < meta.frames; i++) {
            frames.push(new PIXI.Texture({ source: tex.source, frame: new PIXI.Rectangle(i * c.cellW, 0, c.cellW, c.cellH) }));
          }
          anims[a] = frames;
          speeds[a] = meta.fps / 60;
          metaAnims[a] = { loop: !!meta.loop, hold: !!meta.hold, frames: meta.frames };
        });
      }).filter(Boolean);
      return Promise.all(jobs).then(function () {
        S.sheets[name] = {
          manifest: { anims: metaAnims, anchorX: ch.anchorX, anchorY: ch.anchorY, scale: ch.scale, facing: ch.facing },
          anims: anims, speeds: speeds, outline: null, isNpc: true
        };
        S.npcSheetState[name] = 'ready';
        for (var id in S.entities) {
          if (!Object.prototype.hasOwnProperty.call(S.entities, id)) continue;
          adoptNpcSprite(S.entities[id]);
        }
      });
    }).catch(function (err) {
      S.npcSheetState[name] = 'failed';
      Object.keys(S.entities).forEach(function (id) {
        var ent = S.entities[id], pending = npcSpriteDef(ent.data);
        if (pending && pending.id === def.id && !ent.npcSprite && !ent.npc3d) captureEntityBodyBox(ent);
      });
      if (typeof console !== 'undefined' && console.warn) console.warn('[battle-renderer] NPC 序列幀載入失敗，沿用 emoji：', def.id, err && err.message ? err.message : err);
    });
  }
  /* 貼圖「有畫到東西」的上下列（透明度 > 40）。序列幀常在人物上下留一大塊透明邊，
     整張圖的高度不等於人的高度；受擊點要對準人，所以掃一次像素，結果依貼圖快取。
     讀不到像素（跨來源、尚未載入）回 null，呼叫端退回公式。 */
  var contentRowsCache = {};
  function readContentRows(ctx, w, h) {
    var d = ctx.getImageData(0, 0, w, h).data;
    var top = -1, bot = -1, left = w, right = -1;
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        if (d[(y * w + x) * 4 + 3] <= 40) continue;
        if (top < 0) top = y;
        bot = y;
        if (x < left) left = x;
        if (x > right) right = x;
      }
    }
    return top < 0 ? null : { top: top, bot: bot + 1, left: left, right: right + 1 };
  }
  function textureContentRows(tex) {
    if (!tex || !tex.source || !tex.frame) return null;
    var fr = tex.frame;
    var key = tex.source.uid + ':' + fr.x + ',' + fr.y + ',' + fr.width + ',' + fr.height;
    if (key in contentRowsCache) return contentRowsCache[key];
    var rows = null;
    try {
      var res = tex.source.resource;
      if (res && fr.width > 0 && fr.height > 0) {
        var c = document.createElement('canvas');
        c.width = fr.width; c.height = fr.height;
        var cx = c.getContext('2d', { willReadFrequently: true });
        var r = tex.source.resolution || 1;
        cx.drawImage(res, fr.x * r, fr.y * r, fr.width * r, fr.height * r, 0, 0, c.width, c.height);
        rows = readContentRows(cx, c.width, c.height);
      }
    } catch (e) { rows = null; }
    contentRowsCache[key] = rows;
    return rows;
  }
  /* 序列幀本體的受擊點：height＝可見人物頂端到腳底的高度、center＝可見人物中心到腳底的高度（畫面像素）。
     受擊／投射物的錨點要跟著「人」走，否則貼圖留白多的敵人（BOSS）特效會飄在頭頂。
     只給有序列幀的本體呼叫；回 null＝沿用公式。 */
  function spriteHitBox(body) {
    if (!body || !body.texture || !body.anchor) return null;
    var rows = textureContentRows(body.texture);
    if (!rows) return null;
    var k = Math.abs(body.scale.y);
    var anchorPx = body.anchor.y * body.texture.frame.height;
    var h = (anchorPx - rows.top) * k;
    var c = (anchorPx - (rows.top + rows.bot) / 2) * k;
    return (isFinite(h) && h > 0 && isFinite(c) && c > 0) ? { height: h, center: c } : null;
  }
  /* 3D 持續重繪同一張貼圖。只在護罩需要時量測，每個模型的同一畫格共用一次結果。 */
  var npc3dContentContext = null;
  var npc3dContentCache = new WeakMap();
  function npc3dContentRows(body) {
    var cached = npc3dContentCache.get(body);
    if (cached && cached.frame === body.hero3dFrame) return cached.rows;
    var size = 128, rows = null;
    try {
      if (!npc3dContentContext) {
        var canvas = document.createElement('canvas');
        canvas.width = canvas.height = size;
        npc3dContentContext = canvas.getContext('2d', { willReadFrequently: true });
      }
      npc3dContentContext.clearRect(0, 0, size, size);
      npc3dContentContext.drawImage(body.hero3d.canvas, 0, 0, size, size);
      rows = readContentRows(npc3dContentContext, size, size);
      if (rows) {
        var fr = body.texture.frame;
        rows = { left: rows.left * fr.width / size, right: rows.right * fr.width / size,
          top: rows.top * fr.height / size, bot: rows.bot * fr.height / size };
      }
    } catch (e) { rows = null; }
    npc3dContentCache.set(body, { frame: body.hero3dFrame, rows: rows });
    return rows;
  }
  /* 正式本體出生時的靜止首幀。只存本體座標，不把出招、受擊或容器抖動烘進護罩基準。 */
  function captureEntityBodyBox(ent) {
    var body = ent && ent.body;
    if (!body || body.destroyed) return;
    ent.spawnBodyBox = null;
    if (!ent.npc3d && typeof Npc3D !== 'undefined' && Npc3D.definition(ent.data) && ent.npc3dLoading !== 'failed') return;
    var def = npcSpriteDef(ent.data);
    if (!ent.npc3d && !ent.npcSprite && def && S.npcSheetState['npc:' + def.id] !== 'failed') return;
    if (body instanceof PIXI.Text && ent.data && ent.data.img && S.imgTex[ent.data.img] !== 'failed') return;
    if (ent.npcSprite && ent.npcFacing) {
      var dx = playerPos().x - ent.wx;
      if (Math.abs(dx) > 6) body.scale.x = (dx >= 0 ? 1 : -1) * ent.npcFacing * Math.abs(body.scale.x);
    }
    var left, top, right, bottom;
    if (body instanceof PIXI.Text) {
      var bounds = body.getLocalBounds();
      left = bounds.minX; right = bounds.maxX; top = bounds.minY; bottom = bounds.maxY;
    } else {
      var tex = body.texture;
      var rows = ent.npc3d ? npc3dContentRows(body) : textureContentRows(tex);
      if (!rows) {
        var fallback = body.getLocalBounds();
        left = fallback.minX; right = fallback.maxX; top = fallback.minY; bottom = fallback.maxY;
      } else {
        var orig = tex.orig || tex.frame, trim = tex.trim;
        var anchorX = body.anchor.x * orig.width - (trim ? trim.x : 0);
        var anchorY = body.anchor.y * orig.height - (trim ? trim.y : 0);
        left = rows.left - anchorX; right = rows.right - anchorX;
        top = rows.top - anchorY; bottom = rows.bot - anchorY;
      }
    }
    if (!(right > left && bottom > top)) return;
    body.updateLocalTransform();
    var m = body.localTransform, box = new PIXI.Bounds();
    for (var x of [left, right]) {
      for (var y of [top, bottom]) {
        var px = m.a * x + m.c * y + m.tx, py = m.b * x + m.d * y + m.ty;
        box.addFrame(px, py, px, py);
      }
    }
    ent.spawnBodyBox = { body: body, scale: ent.visScale || 1,
      left: box.minX, right: box.maxX, top: box.minY, bottom: box.maxY };
  }
  /* 出生基準投影到目前腳點；寬高與中心不再取施放當下的動畫剪影。 */
  function entityBodyBox(id) {
    var ent = S.entities[id], ref = ent && ent.spawnBodyBox;
    if (!ref || ref.body !== ent.body || ent.body.destroyed) return null;
    ent.view.updateLocalTransform();
    var matrix = ent.view.localTransform, ratio = (ent.visScale || 1) / ref.scale;
    var root = ent.root, foot = airScreenPose(root.x, root.y);
    var box = new PIXI.Bounds();
    for (var x of [ref.left * ratio, ref.right * ratio]) {
      for (var y of [ref.top * ratio, ref.bottom * ratio]) {
        var p = airScreenPose(root.x + matrix.a * x + matrix.c * y + matrix.tx,
          root.y + matrix.b * x + matrix.d * y + matrix.ty);
        box.addFrame(p.x, p.y, p.x, p.y);
      }
    }
    var w = (box.maxX - box.minX) / foot.scale, h = (box.maxY - box.minY) / foot.scale;
    var cx = ((box.minX + box.maxX) / 2 - foot.x) / foot.scale;
    var cy = (foot.y - (box.minY + box.maxY) / 2) / foot.scale;
    return isFinite(w + h + cx + cy) && w > 0 && h > 0 ? { w: w, h: h, cx: cx, cy: cy } : null;
  }
  /* 身體中心離腳底的高度；沒掃到可見範圍就用高度的 0.55 倍（舊公式） */
  function entityCenterHeight(ent) {
    return ent.hitCenter > 0 ? ent.hitCenter : ent.hitHeight * 0.55;
  }
  /* 特效尺寸的體型倍率：相對「一般敵人（64px）」，與本體共用表格／階級倍率。 */
  function bodyScaleOfEntity(id) {
    var ent = S.entities[id];
    if (!ent || !ent.visScale) return 1;
    var k = ent.visScale;
    return k > 0 && isFinite(k) ? k : 1;
  }
  function makeNpcSpriteBody(sheetName, visScale) {
    var body = makeAnimSprite(sheetName, 'idle');
    if (body) body.scale.set(body.scale.x * visScale);
    return body;
  }
  function requestNpc3d(e) {
    var def = typeof Npc3D !== 'undefined' ? Npc3D.definition(e.data) : null;
    if (!def || e.npc3dLoading || e.npc3d) return;
    e.npc3dLoading = true;
    Npc3D.create(def).then(function (body) {
      if (S.failed || S.entities[e.id] !== e || e.state === 'dying' || e.state === 'gone') {
        Npc3D.dispose(body); body.destroy(); return;
      }
      var index = e.bodyWrap.getChildIndex(e.body);
      e.body.destroy();
      e.body = body;
      e.bodyWrap.addChildAt(body, index);
      body.scale.set(Npc3D.scale(body, e.visScale));
      e.bodyWrap.rotation = 0; e.bodyWrap.scale.set(1);
      e.npc3d = true; e.npcSprite = false; e.sheetName = '';
      e.curAnim = ''; e.baseAnim = 'idle';
      e.hitHeight = 64 * e.visScale; e.hitCenter = e.hitHeight * .55;
      playAnim(e, 'idle');
      var target = playerPos();
      body.hero3dFace(target.x - e.wx, target.y - 26 - e.wy);
      body.hero3d.yaw = body.hero3d.yawTarget;
      body.update(null, 0);
      captureEntityBodyBox(e);
      if (e.eliteDeco) e.eliteDeco.baseScale = Math.abs(body.scale.x);
      syncNpcRankGlow(e);
    }).catch(function (error) {
      e.npc3dLoading = 'failed';
      if (S.entities[e.id] === e && e.state !== 'dying' && e.state !== 'gone') captureEntityBodyBox(e);
      console.warn('[battle-renderer] NPC 3D load failed; retaining existing body:', error);
    });
  }
  function adoptNpcSprite(e) {
    if (!e || !e.data || e.state === 'dying' || e.npcSprite || e.npc3d) return;
    var def = npcSpriteDef(e.data);
    if (!def) return;
    var name = 'npc:' + def.id;
    if (!S.sheets[name]) return;
    var next = makeNpcSpriteBody(name, e.visScale);
    if (!next) return;
    var idx = e.bodyWrap.getChildIndex(e.body);
    e.body.destroy();
    e.body = next;
    e.bodyWrap.addChildAt(next, idx);
    e.bodyWrap.rotation = 0; e.bodyWrap.scale.set(1);
    e.sheetName = name; e.curAnim = 'idle'; e.baseAnim = 'idle'; e.npcSprite = true;
    var hitBox = spriteHitBox(next);
    if (hitBox) { e.hitHeight = hitBox.height; e.hitCenter = hitBox.center; }
    e.npcFacing = S.sheets[name].manifest.facing | 0;
    captureEntityBodyBox(e);
    if (e.eliteDeco) e.eliteDeco.baseScale = Math.abs(next.scale.x);
    syncNpcRankGlow(e);
  }
  /* 進到地圖時先把那張圖的 NPC 序列幀載好，第一批敵人出現時多半已經就緒 */
  function preloadZoneNpcSprites(zoneKey) {
    var z = typeof ZONES !== 'undefined' ? ZONES[zoneKey] : null;
    if (!z || !z.pool) return;
    z.pool.forEach(function (entry) {
      var def = typeof NPC_CONFIG_TABLE !== 'undefined' ? NPC_CONFIG_TABLE[entry.id] : null;
      if (def && def.sprite && def.sprite.idle) requestNpcSheet(def);
    });
  }

  /* 敵人狀態列（buff/debuff 圖示）：借用 ui.js 的 entStatus() 產字串再剝掉標籤 */
  var _statusStrip = null;
  /* 這支是「每個敵人 × 每次面板同步」跑一遍，而同一份狀態字串在連續幾拍之間
     幾乎都一樣。暫存 div 沒有掛進文件，所以寫 innerHTML 不會造成重繪，
     但每次仍要解析一次 HTML——記住上一次的輸入與輸出就能整段跳過。
    （2026-09-13 的多餘寫入探針：10 秒內這裡有 164 次寫入相同的值。） */
  var _statusStripIn = null;
  var _statusStripOut = '';
  function statusTextOf(data) {
    if (typeof entStatus !== 'function') return '';
    if (!_statusStrip) _statusStrip = document.createElement('div');
    try {
      var html = entStatus(data);
      if (html !== _statusStripIn) {
        _statusStripIn = html;
        _statusStrip.innerHTML = html;
        _statusStripOut = (_statusStrip.textContent || '').slice(0, 14);
      }
      return _statusStripOut;
    } catch (e) { return ''; }
  }

  function enemyLayout(data) {
    var isBoss = !!data.isBoss;
    var isElite = !isBoss && !!data.elite;
    /* 血條與名字保留介面密度縮放，本體只讀素材、NPC表與階級倍率。 */
    var dScale = densityScale();
    /* 高級敵人（菁英／高級菁英／野外 BOSS／封魔塔 BOSS）的體型由模擬層給：data._size＝相對普通敵人的倍率
       （參數表「敵人體型倍率」）；data._elColor留給腳下群組環，模型覆光依階級固定配色。
       沒有 _size 的（舊事件、測試替身）沿用原本尺寸。 */
    var tierSize = Number(data._size) > 0 ? Number(data._size) : 0;
    var tierName = data._tier || '';
    var npcCfg = (typeof NPC_CONFIG_TABLE !== 'undefined' && data.npcId) ? NPC_CONFIG_TABLE[data.npcId] : null;
    /* 封魔塔 BOSS 的配置倍率在 BOSS_LIST：用 npcId 找，不看 towerBoss——GM 測試地圖擺的塔王是一般野外敵人
       （不能掛 towerBoss，否則會吃塔戰規則），也要跟塔戰同尺寸。 */
    if (!npcCfg && data.npcId && typeof BOSS_LIST !== 'undefined') {
      npcCfg = BOSS_LIST.find(function (boss) { return boss.id === data.npcId; }) || null;
    }
    var visScale = (tierSize || (isBoss ? 1 : (isElite ? 1.28 : 1))) * (npcCfg && npcCfg.scale > 0 ? npcCfg.scale : 1);
    var sz = cellSize();
    var nameSize = Math.max(8, Math.round((isBoss ? 14 : 11) * dScale)) + 4;
    var nameY = 8 + 6 * dScale;
    return {
      isBoss: isBoss, isElite: isElite, tierSize: tierSize, tierName: tierName, visScale: visScale, cell: sz,
      shadowW: tierSize ? sz.w * 0.25 * Math.max(1, tierSize * 0.8) : (isBoss ? sz.w * 1.4 : sz.w * 0.5) * 0.5,
      barW: tierSize ? Math.max(isBoss ? sz.w * 1.5 : 60 * dScale, 48 * dScale * Math.min(tierSize, 3.2)) : (isBoss ? sz.w * 1.5 : (isElite ? 60 : 48) * dScale),
      nameSize: nameSize, nameY: nameY,
      statusSize: Math.max(8, Math.round(11 * dScale)),
      statusY: Math.max((isBoss ? 32 : 28) * Math.max(0.7, dScale) + 4, nameY + Math.ceil(nameSize * 1.35) + 5)
    };
  }
  /* 與初次生成共用尺寸；視窗／全螢幕重排不重建本體，不重設動畫、朝向或死亡進度。 */
  function syncEnemyLayout(ent) {
    if (!ent || !ent.data || !ent.body || ent.body.destroyed) return;
    var m = enemyLayout(ent.data), sz = m.cell;
    if (ent.visScale === m.visScale && ent.layoutCellW === sz.w && ent.layoutCellH === sz.h) return;
    var ratio = m.visScale / ent.visScale;
    if (ent.npcSprite && S.sheets[ent.sheetName]) {
      var base = S.sheets[ent.sheetName].manifest.scale || 1;
      var npcScale = base * m.visScale;
      ent.body.scale.set((ent.body.scale.x < 0 ? -1 : 1) * npcScale, npcScale);
    } else if (ent.isBoss && ent.sheetName) {
      var k = 64 * m.visScale / ent.body.texture.height;
      ent.body.scale.set((ent.body.scale.x < 0 ? -1 : 1) * k, k);
    } else {
      ent.body.scale.set(ent.body.scale.x * ratio, ent.body.scale.y * ratio);
    }
    ent.visScale = m.visScale; ent.layoutCellW = sz.w; ent.layoutCellH = sz.h;
    var hitBox = ent.sheetName ? spriteHitBox(ent.body) : null;
    ent.hitHeight = hitBox ? hitBox.height : 64 * m.visScale;
    ent.hitCenter = hitBox ? hitBox.center : 0;
    ent.shadow.clear();
    ent.shadow.ellipse(0, 0, m.shadowW, m.shadowW * 0.32).fill({ color: 0x000000, alpha: 0.35 });
    ent.barW = m.barW; ent.hpShown = -1; ent.shieldShown = -1;
    ent.nameText.style.fontSize = m.nameSize; ent.nameText.y = m.nameY;
    ent.statusText.style.fontSize = m.statusSize; ent.statusText.y = m.statusY;
    if (ent.eliteMark) ent.eliteMark.y = -58 * m.visScale;
    if (ent.eliteDeco) ent.eliteDeco.baseScale = Math.abs(ent.body.scale.x);
    drawHpBar(ent); syncNpcRankGlow(ent);
  }
  function makeEnemy(data) {
    var m = enemyLayout(data);
    var isBoss = m.isBoss, isElite = m.isElite, tierSize = m.tierSize, tierName = m.tierName, visScale = m.visScale;

    var root = new PIXI.Container();
    var sz = m.cell;
    /* NPC 是直立的貼圖：只吃遠近縮放，不跟著整片場景的透視被拉歪（見 applyEntityBillboard）。
       抵銷矩陣掛在這一層，root 仍然只有位置、排序與受擊彈跳，其他程式看到的 root 語意不變。 */
    var view = new PIXI.Container();
    root.addChild(view);

    /* 陰影 */
    var shadow = new PIXI.Graphics();
    var shw = m.shadowW;
    shadow.ellipse(0, 0, shw, shw * 0.32).fill({ color: 0x000000, alpha: 0.35 });
    view.addChild(shadow);

    /* 本體（受擊抖動/縮放/旋轉都作用在 bodyWrap 上，陰影與血條不跟著晃） */
    var bodyWrap = new PIXI.Container();
    var body;
    var sheetName = '';
    var npcDef = npcSpriteDef(data);
    if (npcDef && S.sheets['npc:' + npcDef.id]) {
      sheetName = 'npc:' + npcDef.id;
      body = makeNpcSpriteBody(sheetName, visScale);
    } else if (isBoss && S.sheets.boss && !(typeof Npc3D !== 'undefined' && Npc3D.definition(data))) {
      sheetName = 'boss';
      body = makeAnimSprite('boss', 'idle');
      var targetH = 64 * visScale;     // 與玩家共用世界尺度，體型由NPC表與階級決定
      body.scale.set(targetH / body.texture.height);
    } else {
      body = makeMobBody(data, visScale);
      if (data.img) requestMobImage(data.img);
      if (npcDef) requestNpcSheet(npcDef);
    }
    bodyWrap.addChild(body);
    view.addChild(bodyWrap);

    /* 菁英標記 */
    if (isElite) {
      var mark = new PIXI.Text({
        text: '💀', style: { fontSize: 14 }
      });
      mark.anchor.set(0.5, 1);
      mark.y = -58 * visScale;
      view.addChild(mark);
    }

    /* 血條 + 名字（在腳下，不干擾本體動作） */
    var barW = m.barW;
    var hpBar = new PIXI.Graphics();
    hpBar.y = 7;
    view.addChild(hpBar);

    /* 名條與狀態列依介面密度縮放，並保留最小可讀字級。 */
    var name = new PIXI.Text({
      text: enemyNameText(data),
      style: {
        fontFamily: 'sans-serif', fontSize: m.nameSize, fontWeight: 'bold',
        fill: isBoss ? '#ffb3b3' : (tierName === 'elite_adv' ? '#ffe27a' : (isElite ? '#d9b3ff' : '#cfd6e4')),
        stroke: { color: '#000000', width: 3 }
      }
    });
    name.anchor.set(0.5, 0);
    name.y = m.nameY;
    name.alpha = 0.92;
    view.addChild(name);

    var status = new PIXI.Text({
      text: '',
      style: { fontFamily: 'sans-serif', fontSize: m.statusSize, fill: '#ffffff', stroke: { color: '#000', width: 2 } }
    });
    status.anchor.set(0.5, 0);
    status.y = m.statusY;
    view.addChild(status);

    var hitBox = sheetName ? spriteHitBox(body) : null;
    var ent = {
      id: data.floatSel, data: data,
      root: root, view: view, bodyWrap: bodyWrap, body: body, shadow: shadow,
      hpBar: hpBar, nameText: name, statusText: status,
      sheetName: sheetName, curAnim: sheetName ? 'idle' : '', baseAnim: 'idle',
      isBoss: isBoss, isElite: isElite, visScale: visScale,
      layoutCellW: sz.w, layoutCellH: sz.h, eliteMark: isElite ? mark : null,
      npcSprite: sheetName.indexOf('npc:') === 0,
      npcFacing: sheetName.indexOf('npc:') === 0 ? (S.sheets[sheetName].manifest.facing | 0) : 0,
      barW: barW, hitCenter: hitBox ? hitBox.center : 0,
      hitHeight: (hitBox && hitBox.height) || 64 * visScale,
      wx: 0, wy: 0,                   // 畫面上的世界座標（內插後的結果）
      samples: null,                  // 模擬層座標的取樣緩衝（見 posTrack/posSolve）
      state: 'entering',              // entering → idle → dying → gone
      bobPhase: Math.random() * Math.PI * 2,
      wobble: 0.7 + Math.random() * 0.5,
      bornAt: nowMs(),
      hpShown: -1, shieldShown: -1,
      /* 進場長度直接吃模擬層的 _enterCd：走到定位的那一刻，牠在模擬層也剛好
         變成可攻擊／可被攻擊，畫面與規則必定同步（見 js/combat.js 進場倒數）。 */
      enterDur: Math.max(0.1, Number(data._enterCd) || 0.45),
      enterT: 0,
      lastAtkCd: (typeof data.atkCd === 'number') ? data.atkCd : 0,
      lunge: 0,                        // 攻擊突進：0~1 進度（朝玩家撲擊）
      lungeDur: 0,
      flash: 0,                        // 受擊染色剩餘秒數
      jolt: 0,                          // 受擊抖動剩餘秒數
      dieAt: 0
    };

    /* 站位完全由模擬層決定（座標制）：pos 是世界絕對座標，直接就位。 */
    var home = playerPos();
    var sp = (data && data.pos && isFinite(data.pos.x)) ? data.pos : { x: home.x + 220, y: home.y };
    ent.wx = sp.x; ent.wy = sp.y;
    posTrack(ent, sp.x, sp.y);
    root.x = ent.wx; root.y = groundToScreenY(ent.wy);
    root.zIndex = root.y;

    S.layers.entity.addChild(root);
    syncNpcRankGlow(ent);
    applyEntityBillboard(ent);   // 出生的那一幀就別歪（tickWorld 之後每幀會再算）
    captureEntityBodyBox(ent);
    drawHpBar(ent);
    requestNpc3d(ent);
    return ent;
  }

  function drawHpBar(ent) {
    ent.hpBar.visible = ent.state !== 'dying' && ent.state !== 'gone' && ent.data.hp > 0;
    if (!ent.hpBar.visible) return;
    var d = ent.data;
    var hp = Math.max(0, d.hp), max = Math.max(1, d.maxHp);
    var sh = Math.max(0, d.shield || 0);
    if (ent.hpShown === hp && ent.shieldShown === sh) return;
    ent.hpShown = hp; ent.shieldShown = sh;
    var w = ent.barW, h = ent.isBoss ? 8 : 5;
    var g = ent.hpBar;
    g.clear();
    g.roundRect(-w / 2 - 1, -1, w + 2, h + 2, 2).fill({ color: 0x000000, alpha: 0.72 });
    var pct = Math.max(0, Math.min(1, hp / max));
    if (pct > 0) {
      var color = ent.isBoss ? 0xd9484f : (ent.isElite ? 0xc75dff : 0xe74c3c);
      g.roundRect(-w / 2, 0, w * pct, h, 1.5).fill(color);
    }
    if (sh > 0.5) {
      var spct = Math.max(0.04, Math.min(1, sh / max));
      g.roundRect(-w / 2, -3, w * spct, 2, 1).fill({ color: 0x8ecbff, alpha: 0.9 });
    }
    /* BOSS 頂部大血條同步 */
    if (ent.isBoss && S.bossBar) drawBossBar(ent);
  }

  var BOSS_BAR_Y = 74; // 避開頂部任務快捷列，為放大的 BOSS 標籤騰出空間

  function ensureBossBar(ent) {
    if (S.bossBar) return;
    var c = new PIXI.Container();
    var g = new PIXI.Graphics();
    var label = new PIXI.Text({
      text: '',
      style: {
        fontFamily: 'sans-serif', fontSize: 19, fontWeight: 'bold',
        fill: '#ffd7d7', stroke: { color: '#000', width: 4 }
      }
    });
    label.anchor.set(0.5, 1);
    label.y = -3;
    /* 技能標籤列：BOSS 的專屬／隨機技能名（依屬性上色），擺在血條正下方（BOSS 頭頂不再放圖示列） */
    var tags = new PIXI.Container();
    tags.y = 21;
    tags.sig = '';
    c.addChild(g); c.addChild(label); c.addChild(tags);
    c.x = (S.canvasW || S.W) / 2; c.y = BOSS_BAR_Y;
    S.layers.overlay.addChild(c);
    S.bossBar = { root: c, g: g, label: label, tags: tags, forId: ent.id };
    /* 建立當下就畫：實體的腳下血條早在 makeEnemy 畫過了，drawHpBar 之後要等血量變動才會再進來，
       不畫的話大血條會空著直到 BOSS 第一次掉血——塔戰「登場」那 2.4 秒就是一條空框。 */
    drawBossBar(ent);
  }
  function drawBossBar(ent) {
    var bar = S.bossBar;
    if (!bar || bar.forId !== ent.id) return;
    var d = ent.data;
    var w = (S.canvasW || S.W) * 0.56, h = 13;
    var pct = Math.max(0, Math.min(1, d.hp / Math.max(1, d.maxHp)));
    bar.g.clear();
    bar.g.roundRect(-w / 2 - 2, -2, w + 4, h + 4, 4).fill({ color: 0x000000, alpha: 0.7 })
      .stroke({ color: 0x8b0000, width: 2, alpha: 0.9 });
    if (pct > 0) bar.g.roundRect(-w / 2, 0, w * pct, h, 3).fill(0xd9484f);
    bar.label.text = '👑 ' + (d.name || 'BOSS') +
      '　' + fmtNum(Math.max(0, d.hp)) + ' / ' + fmtNum(d.maxHp);
    var list = (typeof BattleElite !== 'undefined' && BattleElite.skillTags) ? BattleElite.skillTags(d) : [];
    var sig = list.map(function (t) { return t.text + t.color; }).join('|');
    if (sig !== bar.tags.sig) {
      bar.tags.sig = sig;
      bar.tags.removeChildren().forEach(function (c) { c.destroy(); });
      var GAP = 14, x = 0;
      list.forEach(function (t) {
        var tx = new PIXI.Text({
          text: t.text,
          style: { fontFamily: 'sans-serif', fontSize: 13, fontWeight: 'bold', fill: t.color, stroke: { color: '#000', width: 4 } }
        });
        tx.anchor.set(0, 0);
        tx.x = x;
        bar.tags.addChild(tx);
        x += tx.width + GAP;
      });
      bar.tags.pivot.x = Math.max(0, x - GAP) / 2;   // 整列置中
    }
  }
  function removeBossBar(forId) {
    if (S.bossBar && S.bossBar.forId === forId) {
      S.bossBar.root.destroy({ children: true });
      S.bossBar = null;
    }
  }

  /* ---- 3D 主角（js/hero3d.js）----
     只換主角「身體怎麼畫」：站位、鏡頭、陰影、特效、血條全沿用 2D 那一套。
     外部版預設載入，內測版由 3D 開關決定。
     載入失敗時本次戰鬥退回 2D，內測版也會關閉開關。 */
  var hero3dWantedSkin = 0, hero3dSkinRequest = 0, hero3dLoadingSkin = null, hero3dFailedSkin = null;
  function syncHero3dAppearance(count) {
    if (typeof Hero3D === 'undefined' || !Hero3D.enabled()) return null;
    var wanted = Hero3D.skinForReincarnations(count);
    if (wanted !== hero3dWantedSkin) {
      hero3dWantedSkin = wanted; hero3dSkinRequest++;
      hero3dFailedSkin = null; hero3dLoadingSkin = null;
    }
    if (!S.hero3d || S.hero3d.skinIndex === wanted || hero3dLoadingSkin === wanted || hero3dFailedSkin === wanted) return null;
    var request = ++hero3dSkinRequest;
    hero3dLoadingSkin = wanted;
    return Hero3D.create({ reincarnations: wanted }).then(function (ctrl) {
      if (request !== hero3dSkinRequest || S.failed || !S.hero3d) {
        ctrl.dispose(); Hero3D.instance = S.hero3d; return;
      }
      var previous = S.hero3d, state = previous.captureState(), p = S.player;
      S.hero3d = ctrl;
      if (p && p.body && p.body.hero3d) {
        var oldBody = p.body, name = p.curAnim || p.baseAnim || 'idle';
        var body = makeHero3dBody();
        body.position.copyFrom(oldBody.position);
        body.tint = oldBody.tint; body.alpha = oldBody.alpha; body.visible = oldBody.visible;
        p.bodyWrap.addChildAt(body, p.bodyWrap.getChildIndex(oldBody));
        p.body = body;
        if (p.outline) p.outline.destroy();
        p.outline = makeOutlineSprite('player', body);
        p.curAnim = ''; playHero3dAnim(p, name, p.baseAnim);
        body.animationSpeed = oldBody.animationSpeed;
        var oldTexture = oldBody.texture, oldOutlineTexture = oldBody.hero3dOutlineTex;
        oldBody.onComplete = null;
        oldBody.destroy();
        oldOutlineTexture.destroy(true); oldTexture.destroy(true);
      }
      ctrl.restoreState(state);
      previous.dispose();
    }).catch(function (err) {
      if (request === hero3dSkinRequest) {
        hero3dFailedSkin = wanted;
        console.warn('[battle-renderer] 轉生外觀載入失敗，保留目前人物：', err);
      }
    }).finally(function () {
      if (request === hero3dSkinRequest) hero3dLoadingSkin = null;
    });
  }
  function loadHero3d() {
    if (typeof Hero3D === 'undefined' || !Hero3D.enabled()) return null;
    var header = typeof peekUiPanelData === 'function' ? peekUiPanelData('header') : null;
    hero3dWantedSkin = Hero3D.skinForReincarnations(header && header.player ? header.player.reincarnations : 0);
    return Hero3D.create({ reincarnations: hero3dWantedSkin }).then(function (ctrl) {
      S.hero3d = ctrl;
    }).catch(function (err) {
      console.warn('[battle-renderer] 3D 主角載入失敗，退回 2D 序列幀：', err);
      S.hero3d = null;
      Hero3D.setEnabled(false);
      var btn = document.getElementById('btn-hero3d');
      if (btn && typeof STR === 'function') {
        btn.textContent = STR(2151);
        btn.setAttribute('aria-pressed', 'false');
      }
    });
  }
  function makeHero3dBody() {
    var sheet = S.sheets.player;
    var body = Hero3D.makeBody(S.hero3d);
    body.scale.set(Hero3D.displayScale(S.hero3d));
    body.hero3dPlay(Hero3D.CLIP_FOR.idle, sheet && sheet.speeds ? sheet.speeds.idle : 0.5);
    return body;
  }

  /* ---- 玩家 ---- */
  function makePlayer() {
    var root = new PIXI.Container();
    var sheet = S.sheets.player;
    var manifest = sheet ? sheet.manifest : {};
    /* 影子畫在序列幀裡的（騎士）就不再疊一個橢圓：兩層影子會一深一淺、方向也對不上 */
    if (!manifest.bakedShadow || S.hero3d) {   // 3D 角色沒有畫好的影子，一律補橢圓
      var shadow = new PIXI.Graphics();
      shadow.ellipse(0, 0, 24, 8).fill({ color: 0x000000, alpha: 0.4 });
      root.addChild(shadow);
    }
    var bodyWrap = new PIXI.Container();
    /* 縮放交給 player.json 的 scale：那個倍率取決於素材裡的角色佔格子多大，
       是素材的性質而不是程式的設定（原本寫死 1.09，換一組圖就得改這一行）。 */
    var body = S.hero3d ? makeHero3dBody() : makeAnimSprite('player', 'idle');
    bodyWrap.addChild(body);
    root.addChild(bodyWrap);
    /* 穿透式角色輪廓（見 PLAYER_OUTLINE）：獨立掛在特效層之上，逐幀鏡像本體。 */
    var outline = makeOutlineSprite('player', body);

    /* 復活倒數：技能與狀態列都收進彈出面板後，倒地資訊只剩畫面上這一條 */
    var reviveText = new PIXI.Text({
      text: '',
      style: {
        fontFamily: 'sans-serif', fontSize: 24, fontWeight: 'bold',
        fill: REVIVE_TEXT_RED, stroke: { color: '#000000', width: 4 }
      }
    });
    reviveText.anchor.set(0.5, 1);
    reviveText.y = -104;   // 顯示在角色頭頂上方
    reviveText.visible = false;
    /* 倒數是 HUD，不放進會旋轉的角色 root，也讓死亡迷霧不會蓋掉文字。 */
    S.layers.overlay.addChild(reviveText);
    /* 倒地說明（角色下方）：正常死亡＝紅字「你已經死了，關卡倒退N關」；技能復活＝黃字「聖光降臨中…」 */
    var reviveSubText = new PIXI.Text({
      text: '',
      style: {
        fontFamily: 'sans-serif', fontSize: 18, fontWeight: 'bold',
        fill: REVIVE_TEXT_RED, stroke: { color: '#000000', width: 4 }
      }
    });
    reviveSubText.anchor.set(0.5, 0);
    reviveSubText.visible = false;
    S.layers.overlay.addChild(reviveSubText);

    root.x = 0; root.y = 0;
    root.zIndex = 0;
    S.layers.entity.addChild(root);
    S.player = {
      id: 'pv-float', root: root, body: body, bodyWrap: bodyWrap, outline: outline,
      reviveText: reviveText, reviveSubText: reviveSubText,
      sheetName: 'player', curAnim: 'idle', baseAnim: 'idle', texAnim: 'idle',
      hitHeight: 70, walking: false, dead: false, stillFor: 99, fallK: 0,
      flash: 0, jolt: 0, lunge: 0, facing: 1,
      /* 多方向序列幀（騎士）：dir＝面向哪一格（0＝正右，順時針）。不翻面、倒地播死亡動作而不是轉 90 度。
         只有左右兩版的舊素材維持 facing 翻面與旋轉倒地。 */
      directional: !!(sheet && sheet.dirAnims),
      dir: sheet && sheet.dirAnims ? Math.max(0, Math.min(sheet.dirCount - 1, manifest.defaultDirection | 0)) : 0,
      dieAnim: !!(sheet && sheet.anims.die),
      lastAttack: '', runSpeed: 0,
      /* 世界座標。samples 是模擬層座標的取樣緩衝，wx/wy 是內插後畫出來的位置；
         鏡頭對準 wx/wy，所以角色永遠在畫面正中央。 */
      wx: 0, wy: 0, samples: null,
      deathFogK: 0, deathFogDuration: 1, deathFogDrawnK: -1
    };
  }

  /* 出手動作。近戰不再「瞬間衝過去再彈回原位」——角色平常就會跑向目標
     （見 tickWorld 的追擊移動），出手時只播揮擊動作與一點前傾。 */
  /* 普攻用的動作：attack1、attack2…有幾段用幾段（騎士的 attack3 借用特殊攻擊 1；舊素材三段都指同一列也照樣成立） */
  function playerAttackAnimNames(sheet) {
    var names = [];
    for (var i = 1; sheet && sheet.anims && sheet.anims['attack' + i]; i++) names.push('attack' + i);
    return names.length ? names : ['attack1'];
  }
  /* 施法動作把「釋放」那一幀對到硬直結束時，播放速度的上下限（fps）：硬直很短或很長時不要快成一閃、慢成停格 */
  var CAST_FPS_MIN = 12, CAST_FPS_MAX = 60;
  /* 3D 主角的四個普攻動作（第三招取 Attack2 後半，第四招獨立 Attack4）、施法把劍揮到的時刻對到技能釋放時刻時最多加速幾倍 */
  var REVIVE_TEXT_RED = '#ff5a5a', REVIVE_TEXT_YELLOW = '#ffd43b';   // 倒地／復活文字顏色
  var HERO3D_ATTACKS = ['attack1', 'attack2', 'attack3', 'attack4'];
  var HERO3D_CASTS = ['attack1', 'attack2', 'attack3'];   // 第四招只加入普攻，技能沿用原有三招
  var HERO3D_CAST_SPEED_MAX = 4;
  var HERO3D_CAST_MAX_MS = 300;   // 3D 施法動作最長播多久（使用者 2026-10-31：約 0.3 秒）：施法是插進移動裡的，角色在這段時間站定，播完立刻繼續跑。要與模擬層站定時間（SKILL_CAST_LOCK＋SKILL_CAST_HOLD）一致
  var HERO3D_ACTIONS = { attack1: 1, attack2: 1, attack3: 1, attack4: 1, cast: 1 };   // 出手動作（普攻、技能）：一律播完，不被移動打斷
  /* 3D 起身：天地共生用復活倒數的進度（riseStart＝0），正常死亡用起身時間的進度；
     progress（0..1）走到哪，就把死亡動作倒著播到哪 */
  var HERO3D_RISE_START = 0;
  function hero3dDriveRise(p, progress, riseStart) {
    if (riseStart === undefined) riseStart = HERO3D_RISE_START;
    if (progress < riseStart) return;
    if (p.curAnim !== 'rise') playAnim(p, 'rise');
    var total = p.body.totalFrames;
    p.body.gotoAndStop(Math.min(total - 1, Math.floor((progress - riseStart) / (1 - riseStart) * total)));
  }
  function playerAttackAnim(kind, targetId, duration, leadMs) {
    var p = S.player;
    if (!p || p.dead || p.revival) return;
    var melee = kind !== 'cast';
    var sheet = S.sheets[p.sheetName];
    /* 施法動作播完之前普攻不插隊：高攻速時每秒好幾下普攻，照舊「後到的蓋掉先到的」，施法動作永遠看不到 */
    if (melee && (p.curAnim === 'cast' || (p.body && p.body.hero3d && p.actionKind === 'cast' && HERO3D_ACTIONS[p.curAnim]))) return;
    /* 3D：已經在播出手動作（普攻或上一個施法）就不再插施法動作，只讓技能特效照常播；沒有專屬施法動作，
       其餘時候（移動中、站著）借一個攻擊動作快速播完。 */
    if (!melee && p.body && p.body.hero3d && HERO3D_ACTIONS[p.curAnim]) return;
    var name;
    if (melee) {
      /* 隨機混著出，但不連續兩下同一招：純隨機會連抽同一段，看起來像卡住重播；
         只輪流又太規律（使用者 2026-09-22 要兩段普攻與特殊攻擊隨機混合）。 */
      var attacks = (p.body && p.body.hero3d) ? HERO3D_ATTACKS : playerAttackAnimNames(sheet);   // 3D 四個普攻動作，不連續兩下同一招
      var pool = attacks.length > 1
        ? attacks.filter(function (n) { return n !== p.lastAttack; }) : attacks;
      name = pool[Math.floor(Math.random() * pool.length)] || attacks[0];
      p.lastAttack = name;
    } else if (p.body && p.body.hero3d) {
      /* 3D 技能動作：與普攻一樣在三個攻擊動作之間隨機挑（使用者 2026-10-29），不連續兩下同一招 */
      var castPool = HERO3D_CASTS.filter(function (n) { return n !== p.lastAttack; });
      name = castPool[Math.floor(Math.random() * castPool.length)] || HERO3D_CASTS[0];
      p.lastAttack = name;
    } else {
      name = (sheet && sheet.anims && sheet.anims.cast) ? 'cast' : 'attack2';
    }
    p.baseAnim = p.walking ? 'walk' : 'idle';
    playAnim(p, name, p.baseAnim);
    p.actionKind = melee ? 'melee' : 'cast';
    var meta = sheet && sheet.manifest.anims[name];
    if (p.body && p.body.hero3d) {
      /* 3D：有用的那一段（蓄力到收招）要塞進攻擊間隔；施法則讓劍揮到的時刻對上技能釋放（硬直結束）的時刻。
         不加速到比原速慢——低攻速不把揮刀拖成慢動作。 */
      var k3d = 0;
      if (melee) { if (duration > 0) k3d = p.body.naturalMs / (duration * 1000); }
      else k3d = Math.max(leadMs > 0 ? p.body.hitMs / leadMs : 0, p.body.naturalMs / HERO3D_CAST_MAX_MS);
      if (k3d > 0) p.body.animationSpeed *= Math.max(1, Math.min(melee ? 8 : HERO3D_CAST_SPEED_MAX, k3d));
      p.actionAt = nowMs();
      return p.body.hitDelayMs;   // 回傳「劍砍到」那一幀還要多久，普攻命中音用；3D 不做出手前送（lunge）：角色站定播完動作，再多的位移都是滑步
    }
    if (meta && p.body && duration > 0) {
      /* 以實際會播的幀數算（多方向素材從 first 開始播，不是整條 frames） */
      var played = (sheet.anims && sheet.anims[name] && sheet.anims[name].length) || meta.frames;
      var naturalMs = Array.isArray(meta.durations)
        ? meta.durations.reduce(function (sum, ms) { return sum + ms; }, 0)
        : played / meta.fps * 1000;
      if (p.body.hero3d) naturalMs = p.body.naturalMs;   // 3D 動作原速播完的長度
      /* 短於原素材時加速整段，保留各影格比例；低攻速不把揮刀拖成慢動作。 */
      p.body.animationSpeed *= Math.max(1, naturalMs / (duration * 1000));
    }
    /* 施法：硬直 leadMs 之後技能才真的放出去、特效才出現。把幀定義的 release（釋放那一幀）對到那一刻：
       first→release 這段要在 leadMs 內播完。預設硬直 0.2 秒、first 2、release 8 剛好是 30 fps。 */
    if (!melee && meta && p.body && !p.body.hero3d && leadMs > 0 && meta.release > (meta.first | 0)) {
      var castFps = (meta.release - (meta.first | 0)) / (leadMs / 1000);
      p.body.animationSpeed = Math.max(CAST_FPS_MIN, Math.min(CAST_FPS_MAX, castFps)) / 60;
    }
    p.lunge = melee ? 0.18 : 0.12;
  }

  /* ---- 角色動作事件（協議 v36 EVENT_KINDS.ACT）----
     { act: 'cast', elId, target, lockMs }：技能開始施放（施放硬直的起點，js/skills.js beginSkillCast）。
     特效仍由各自的 vfx 事件負責，這裡只換角色的面向與姿勢。 */
  function onAct(ev) {
    if (!ev || !S.ready || documentHidden()) return;
    var actorId = canvasActorId(ev.elId);
    if (actorId !== 'pv-float' && !(S.entities[actorId] && S.entities[actorId].data && S.entities[actorId].data.towerBoss)) return;
    /* 與特效同一套顯示延遲：畫面上的世界落後模擬 POS_BUFFER_MS，姿勢也延後才對得上特效與站位 */
    if (!ev._buffered) {
      ev._buffered = true;
      laterFrame(function () { onAct(ev); }, POS_BUFFER_MS, 1);
      return;
    }
    if (actorId !== 'pv-float') {
      var actor = S.entities[actorId];
      if (actor && actor.state !== 'dying' && (ev.act === 'attack' || ev.act === 'cast')) {
        actor.pendingTowerAction = { anim: ev.act, seconds: Math.max(1 / 60, (Number(ev.lockMs) || 0) / 1000) };
      }
      return;
    }
    var p = S.player;
    if (!p || p.dead || p.revival || ev.act !== 'cast') return;
    /* Skills2「施放音效」：技能在硬直結束那一刻放出去，聲音對到那一刻（docs/BATTLE_SOUND.md） */
    if (ev.sfx && typeof Sfx !== 'undefined' && Sfx.playCast) Sfx.playCast(ev.sfx, (Number(ev.lockMs) || 0) / 1000);
    var ent = ev.target ? S.entities[canvasActorId(ev.target)] : null;
    if (ent && ent.root) {
      p.facing = ent.root.x < p.root.x ? -1 : 1;
      /* 方向格吃世界向量（與移動時的轉向同一套）；root 是投影後的畫面座標，縱向要換回去 */
      turnToward(p, ent.root.x - p.root.x, screenToGroundY(ent.root.y - p.root.y), false);
    }
    playerAttackAnim('cast', ev.target || null, 0, Number(ev.lockMs) || 0);
  }

  /* 升級演出：唯一定義是可在 VFX Editor 編輯的 level-up Preset。
     獨立螢幕表面沿用 float 層與 addFx 的暫停／清場生命週期，Core 與 Editor 共用。 */
  var levelUpPresetPromise = null;
  var LEVEL_UP_QUEUE_MAX = 10;
  var LEVEL_UP_GAP_MS = 200;
  function loadLevelUpPreset() {
    if (levelUpPresetPromise) return levelUpPresetPromise;
    levelUpPresetPromise = fetch('vfx/presets/level-up.json?v=20261125-playlog-demo-music-v1', { cache: 'no-store' }).then(function (response) {
      if (!response.ok) throw new Error('level-up preset HTTP ' + response.status);
      return response.json();
    }).then(function (preset) {
      var validation = VFXCore.validatePreset(preset);
      if (!validation.ok || preset.id !== 'level-up') throw new Error('Invalid level-up preset: ' + validation.errors.join('; '));
      return fetch('vfx/shipped-assets.json?v=20261105-levelup', { cache: 'no-store' }).then(function (response) {
        if (!response.ok) throw new Error('level-up asset manifest HTTP ' + response.status);
        return response.json();
      }).then(function (index) {
        S.levelUpResolver = VFXCore.createIndexResolver(index, index.baseUrl || 'images/vfx/assets');
        return preset;
      });
    }).catch(function (err) { levelUpPresetPromise = null; throw err; });
    return levelUpPresetPromise;
  }
  function onLevelUp(ev) {
    if (!ev || !S.ready || documentHidden() || !S.layers || !S.player || S.player.dead) return;
    if (!(S.levelUpPending > 0) && !S.levelUpLoading) {
      S.levelUpNextAt = Math.max(S.levelUpNextAt || 0, nowMs() + POS_BUFFER_MS);
    }
    var count = Math.max(1, Math.floor(Number(ev.count)) || 1);
    S.levelUpPending = Math.min(LEVEL_UP_QUEUE_MAX, (S.levelUpPending || 0) + count);
  }
  function tickLevelUpQueue() {
    if (!(S.levelUpPending > 0)) return;
    if (!S.ready || !S.layers || !S.player || S.player.dead || documentHidden()) {
      S.levelUpGeneration = (S.levelUpGeneration || 0) + 1;
      S.levelUpPending = 0;
      S.levelUpLoading = false;
      S.levelUpNextAt = 0;
      return;
    }
    if (S.levelUpLoading || S.paused || nowMs() < S.levelUpNextAt) return;
    S.levelUpLoading = true;
    var generation = S.levelUpGeneration || 0;
    loadLevelUpPreset().then(function (preset) {
      if (generation !== (S.levelUpGeneration || 0)) return;
      S.levelUpLoading = false;
      if (!S.ready || !S.player || S.player.dead || documentHidden()) { S.levelUpPending = 0; return; }
      if (S.paused) return;
      spawnLevelUpPreset(preset);
      S.levelUpPending--;
      S.levelUpNextAt = nowMs() + LEVEL_UP_GAP_MS;
    }).catch(function (err) {
      if (generation !== (S.levelUpGeneration || 0)) return;
      S.levelUpLoading = false;
      S.levelUpPending = 0;
      console.warn('[battle-renderer] level-up preset unavailable:', err);
    });
  }
  function levelUpAnchor() {
    var p = S.player;
    return p && p.root ? worldToScreenPoint(p.root.x, p.root.y) : null;
  }
  function spawnLevelUpPreset(preset) {
    var at = levelUpAnchor();
    if (!at) return;
    var C = new PIXI.Container();
    C.x = at.x; C.y = at.y; C.sortableChildren = true;
    S.layers.float.addChild(C);
    var backend = VFXPixiBackend.createBackend({ PIXI: PIXI, container: C,
      resolveText: function (key) { return STR(Number(key)); },
      projectTransform: function (t) {
        // 原光圈／粒子隨鏡頭縮放，原文字保持螢幕字號；由圖層 cameraDepth 決定。
        if (t.cameraDepth !== false) {
          var scale = S.cameraScale || 1;
          t.x *= scale; t.y *= scale; t.scaleX *= scale; t.scaleY *= scale;
        }
        return t;
      }
    });
    var runtime = VFXCore.createRuntime({ backend: backend, reducedMotion: REDUCED_MOTION,
      resolver: S.levelUpResolver });
    try { runtime.registerPreset(preset); runtime.play(preset.id, { seed: (Math.random() * 0x100000000) >>> 0 }); }
    catch (err) { runtime.destroy(); C.destroy({ children: true }); throw err; }
    addFx({ node: C, dispose: function () { runtime.destroy(); }, update: function (dt) {
      var anchor = levelUpAnchor();
      if (!anchor) return false;
      C.x = anchor.x; C.y = anchor.y;
      runtime.update(dt);
      return runtime.stats().activeEffects > 0;
    } }, 6, Math.max(6000, VFXCore.derivePresetDuration(preset) * 1000 + 1000));
  }

  /* ============ reconcile（PANEL battle，約 5Hz） ============ */
  /* 塔戰期間把 TOWER 套成野外的形狀：每隻首領使用獨立的 floatSel、
     玩家是塔內的玩家實體、站位是同一個 bfPlayerPos 參照（js/tower.js placeTowerCombatants）。
     之後的 reconcile 完全走野外那一套——BOSS 外觀、頂部大血條、內插、死亡動畫都不另寫。
     野外在塔戰期間是凍結的，牠的怪不在這份清單裡，會走「從快照消失」的淡出。
     已倒下的首領留在快照供死亡動畫使用。確認結算後回到野外。 */
  function towerFieldView(panel) {
    var t = panel && panel.tower;
    if (!t || !t.boss || !t.player) return null;
    var field = panel.field || {};
    return {
      monsters: t.bosses && t.bosses.length ? t.bosses : [t.boss],
      player: t.player,
      playerPos: t.playerPos || field.playerPos,
      reviveCd: 0,
      towerView: true
    };
  }

  /* ============ 野外 ⇄ 封魔塔／魔軍入侵的轉場（黑圈收合） ============
     黑圈從四周收到全黑 → 黑幕中換場景 → 再往外擴開。模擬層換場景是瞬間的：
     收合期間畫面凍結在舊場景（面板照收、只是不 reconcile），全黑那一刻才拿最新的面板換過去。
     封魔塔和魔軍入侵沿用 TOWER_INTRO_SEC，等黑圈展開完才開始戰鬥。
     連挑的下一場也走一次轉場（BOSS 換人、祭壇以新的站位重新擺）。 */
  var IRIS_CLOSE_SEC = 1.0, IRIS_HOLD_SEC = 0.35, IRIS_OPEN_SEC = 1.05;
  function sceneKeyOf(panel) {
    var invasion = panel && panel.demonRealm && panel.demonRealm.active;
    if (invasion) return 'invasion:' + invasion.id;
    var tv = towerFieldView(panel);
    if (!tv) {
      /* 野外以地圖為場景：玩家切換地圖（G.stage.zone）也走黑圈轉場並清場 */
      var zone = panel && panel.stage && panel.stage.zone;
      return zone ? 'field:' + zone : 'field';
    }
    var b = tv.monsters[0] || {};
    return 'tower:' + (b._spawnAt !== undefined ? b._spawnAt : (b.name || ''));
  }
  function irisSet(open) {
    var I = S.iris;
    if (!I) return;
    if (open >= 1) { I.root.style.display = 'none'; return; }
    I.root.style.display = '';
    var maxR = Math.sqrt(S.W * S.W + S.H * S.H) / 2 + 40;
    var d = Math.max(0, open) * maxR * 2;
    I.hole.style.width = d + 'px';
    I.hole.style.height = d + 'px';
  }
  function beginSceneTransition() {
    var T = S.scene;
    /* 看不到畫面（背景分頁）或沒有遮罩可用：直接換，不播 */
    if (!S.iris || documentHidden()) { applySceneSwitch(); return; }
    T.phase = 'closing';
    T.t = 0;
    irisSet(1 - 1e-6);
  }
  function tickScene(realDt) {
    var T = S.scene;
    if (!T.phase) return;
    T.t += realDt;
    if (T.phase === 'closing') {
      var k = Math.min(1, T.t / IRIS_CLOSE_SEC);
      irisSet(1 - k * k * k);                    // 先慢後快地收死
      if (k >= 1) { T.phase = 'black'; T.t = 0; irisSet(0); applySceneSwitch(); }
    } else if (T.phase === 'black') {
      if (T.t >= IRIS_HOLD_SEC) { T.phase = 'opening'; T.t = 0; }
    } else if (T.phase === 'opening') {
      var k2 = Math.min(1, T.t / IRIS_OPEN_SEC);
      irisSet(1 - Math.pow(1 - k2, 3));          // 先快後慢地張開
      if (k2 >= 1) {
        T.phase = '';
        irisSet(1);
        // 轉場期間場景又換了（例如登場中就撤退）：接著再轉一次
        if (S.lastPanel && sceneKeyOf(S.lastPanel) !== T.key) beginSceneTransition();
      }
    }
  }
  /* 全黑的那一刻：舊場景的實體、特效、飄字全部清掉（看不到，不必淡出），換地板與擺件，
     再用最新的面板重建。 */
  function applySceneSwitch() {
    var panel = S.lastPanel;
    var key = panel ? sceneKeyOf(panel) : 'field';
    if (key === S.scene.key) return;
    S.scene.key = key;
    clearAllFx();
    for (var j = 0; j < S.floats.length; j++) killFx(S.floats[j]);
    S.floats.length = 0;
    S.floatMerge = {};
    S.lastPos = {};
    for (var id in S.entities) {
      if (Object.prototype.hasOwnProperty.call(S.entities, id)) destroyEntity(id);
    }
    if (S.bossBar) { S.bossBar.root.destroy({ children: true }); S.bossBar = null; }
    var tv = (key.indexOf('tower:') === 0 && panel) ? towerFieldView(panel) : null;
    if (tv) enterArena(tv, panel); else exitArena();
    sampleDemonRealm(panel && panel.demonRealm);
    if (S.decor) S.decor.setVisible(!tv && !S.demonRealmVisible);
    if (panel) reconcileBattle(panel, tv || panel.field || {});
  }
  function enterArena(tv, panel) {
    if (!S.arena) return;
    var b = tv.monsters[0] || {};
    var pp = tv.playerPos || { x: 0, y: 0 };
    var bp = (b.pos && isFinite(b.pos.x)) ? b.pos : { x: pp.x + 260, y: pp.y };
    var tier = BossArena.tierOf(b);
    var floor = (panel.tower && panel.tower.floor) || 0;
    var arena = panel.tower && panel.tower.arena;
    S.arena.enter({
      cx: arena ? arena.cx : (pp.x + bp.x) / 2, cy: arena ? arena.cy : (pp.y + bp.y) / 2,
      arena: arena, tier: tier, element:BossArena.elementOf(b),
      W: S.canvasW || S.W, H: S.canvasH || S.H,
      title: String(b.name || '').replace(/^第\d+層・/, ''),
      subtitle: STR(445, floor, BossArena.paletteFor(tier,BossArena.elementOf(b)).name)
    });
    var ft = S.arena.floorTexture();
    if (ft && S.groundTile && !S.groundTile.destroyed) { S.groundTile.texture = ft; S.groundTile.tint = 0xffffff; }
  }
  function exitArena() {
    if (!S.arena || !S.arena.active()) return;
    S.arena.exit();
    if (S.testMap && S.groundTile && !S.groundTile.destroyed) {   // 塔戰結束回到測試場景：換回方格地板
      S.groundTile.texture = testMapGridTexture();
      S.groundTile.tint = 0xffffff;
      return;
    }
    var name = S.zoneKey ? ('ground_' + S.zoneKey) : 'ground_default';
    var cached = _groundTexCache[name];
    if (cached && typeof cached !== 'string') applyGroundTexture(cached);
    else loadGroundTexture(S.zoneKey || null);
  }

  function syncBattle(panel) {
    if (!S.ready || !panel) return;
    S.lastPanel = panel;
    setTestMapScene(!!(panel.field && panel.field._testMap));
    S.arenaEnraged = !!(panel.tower && panel.tower.enraged);
    var key = sceneKeyOf(panel);
    /* 第一張面板：初始鍵 'field' 還不知道地圖，直接採用（不是玩家切換，不轉場） */
    if (S.scene.key === 'field' && !S.scene.phase && key.indexOf('field:') === 0) {
      S.scene.key = key;
    }
    if (!S.scene.phase && key !== S.scene.key) beginSceneTransition();
    // 收合中與全黑時畫面凍結在舊場景（全黑那一刻 applySceneSwitch 會用最新面板重建）
    if (S.scene.phase === 'closing' || S.scene.phase === 'black') return;
    if (key !== S.scene.key) return;
    sampleDemonRealm(panel.demonRealm);
    var field = S.scene.key.indexOf('tower:') !== 0 ? (panel.field || {}) : towerFieldView(panel);
    if (!field) return;
    reconcileBattle(panel, field);
  }

  function reconcileBattle(panel, field) {
    var stage = panel.stage || {};
    syncZone(stage.zone || '', stage.current);
    /* 殘留座標表清理：鍵是單調遞增的 mv-float-N，過期即刪，不清會無限增長 */
    for (var lp in S.lastPos) {
      if (Object.prototype.hasOwnProperty.call(S.lastPos, lp) &&
          nowMs() - S.lastPos[lp].at > LASTPOS_KEEP_MS) delete S.lastPos[lp];
    }

    var list = Array.isArray(field.monsters) ? field.monsters : (field.monster ? [field.monster] : []);
    var seen = {};
    var anyLive = false;

    for (var i = 0; i < list.length; i++) {
      var d = list[i];
      if (!d || !d.floatSel) continue;
      var alive = d.hp > 0;
      var dyingHold = !alive && d._rewarded && Number(d._deathClearCd) > 0;
      // Tower keeps its defeated boss in the result snapshot without the
      // field-only reward/clear timer. Consume that hp=0 update as a death,
      // rather than treating the still-positive previous snapshot as a switch.
      var towerDeath = !alive && field.towerView && d.towerBoss;
      if (!alive && !dyingHold && !towerDeath) continue;
      seen[d.floatSel] = true;
      if (alive) anyLive = true;

      var ent = S.entities[d.floatSel];
      /* 身分指紋：mv-float-N 在 Worker 重啟後會從 0 重新發號（workerRestarting 已整批清，
         這裡是最後一道保險）。同 id 但名字/等級/階級對不上＝其實是另一隻怪；
         垂死中的實體被活體資料頂替也一樣——砍掉重建，不要讓舊外觀頂著新數值演下去。
         延後死亡中（deathPending）也算垂死：否則延後到期會把頂替上來的活體當成死者播死亡。 */
      if (ent && (ent.data.name !== d.name || ent.data.level !== d.level ||
                  ent.isBoss !== !!d.isBoss || ent.isElite !== (!d.isBoss && !!d.elite) ||
                  (alive && (ent.state === 'dying' || ent.deathPending)))) {
        destroyEntity(d.floatSel);
        ent = null;
      }
      if (!ent) {
        if (!alive) continue;               // 只為活著的敵人建實體
        ent = makeEnemy(d);
        S.entities[d.floatSel] = ent;
        if (ent.isBoss) ensureBossBar(ent);
      } else {
        ent.data = d;
        /* 攻擊視覺由 doMonsterAttack 的 enemy-attack VFX 事件即時送出。
           不能再從 atkCd 的快照跳升反推：反傷秒殺會讓同一張快照直接變
           成 hp<=0，這裡若只接受 alive 就會把整次攻擊／子彈吃掉。 */
        if (typeof d.atkCd === 'number') {
          ent.lastAtkCd = d.atkCd;
        }
        /* 模擬層每個 tick 都在移動敵人，但面板 5Hz 才送一次：
           把座標存進內插緩衝，由 tickWorld 依播放時刻取出中間值（見 posSolve）。 */
        if (d.pos && isFinite(d.pos.x)) posTrack(ent, d.pos.x, d.pos.y);
      }
      drawHpBar(ent);
      var name = enemyNameText(d);
      if (ent.nameText.text !== name) ent.nameText.text = name;
      var stTxt = statusTextOf(d);
      if (ent.statusText.text !== stTxt) ent.statusText.text = stTxt;
      if (!alive && ent.state !== 'dying' && ent.state !== 'gone') startDeath(ent, true);
    }
    if (field.towerView && !S.bossBar && anyLive) {
      var nextBoss = list.find(function (boss) { return boss.hp > 0; });
      if (nextBoss && S.entities[nextBoss.floatSel]) ensureBossBar(S.entities[nextBoss.floatSel]);
    }

    /* 從快照消失的實體：死了走死亡動畫，沒死（換關/切地圖）走快速淡出 */
    for (var id in S.entities) {
      if (!Object.prototype.hasOwnProperty.call(S.entities, id)) continue;
      var e = S.entities[id];
      /* 保險絲：垂死動畫由 rAF 推進，分頁被節流時可能停在半路——
         reconcile 這條路不受節流，超時就直接清，杜絕實體堆積。
         例外：玩家主動暫停且分頁可見時屍體是刻意凍結的，不算堆積。 */
      if (e.state === 'dying' && nowMs() - e.dieAt > deathCleanupTimeoutMs(e) &&
          (!S.paused || documentHidden())) {
        destroyEntity(id);
        continue;
      }
      if (seen[id]) continue;
      if (e.state !== 'dying' && e.state !== 'gone') {
        startDeath(e, e.data && e.data.hp <= 0);
      }
    }

    /* 玩家：復活倒數 → 倒地；沒有活敵 → 走路推進 */
    var p = S.player;
    if (p) {
      /* 復活倒數住在 FIELD 上（js/combat.js：FIELD.reviveCd = REVIVE_DELAY），
         不在玩家實體上。舊版讀 field.player.reviveCd，那個欄位根本不存在，
         於是 dead 永遠是 false——倒地動作與倒數都不會出現。 */
      var reviveLeft = Number(field.reviveCd) || 0;
      var wasEarthguardRevival = p.revival && p.revival.mode === 'earthguard';
      p.revival = field.player && field.player._sgRevival || null;
      p.revivalGt = panel.gt;
      var earthguardRevival = p.revival && p.revival.mode === 'earthguard';
      if (earthguardRevival && !wasEarthguardRevival) {
        /* 天地共生：倒地動作原速播完（不加速），播完才開始倒數與起身（見 js/skills2.js SG_REBIRTH_DIE_SEC） */
        playAnim(p, p.dieAnim ? 'die' : 'idle');
      }
      else if (wasEarthguardRevival && !earthguardRevival) playAnim(p, 'idle');
      else if (p.revival && !earthguardRevival && p.curAnim !== 'idle') playAnim(p, 'idle');
      /* 正常死亡：倒數期間（reviveLeft）維持倒地姿態；倒數結束才起身（riseCd，js/combat.js），
         起身播完戰鬥才恢復。起身期間仍算 dead（不移動、不出手），只是不再顯示倒數。 */
      var riseLeft = Number(field.riseCd) || 0;
      if (riseLeft > 0 && typeof uiCountdownRemain === 'function') riseLeft = uiCountdownRemain(riseLeft, panel.gt);
      /* 死亡動作（dieCd）先播完，reviveCd 倒數才開始：動作期間算倒地但不顯示倒數 */
      var dieLeft = Number(field.dieCd) || 0;
      if (dieLeft > 0 && typeof uiCountdownRemain === 'function') dieLeft = uiCountdownRemain(dieLeft, panel.gt);
      var dying = dieLeft > 0 && reviveLeft > 0;
      var counting = reviveLeft > 0 && !dying;
      var rising = !counting && !dying && riseLeft > 0;
      // 入侵戰敗後等確認結算，沒有野外復活倒數，仍須播完倒地並維持姿態。
      var invasion = panel.demonRealm;
      var defeated = !!(invasion && invasion.active && invasion.result && invasion.result.reason === 'death');
      var dead = dying || counting || rising || defeated;
      p.riseLeft = rising ? riseLeft : 0;
      if (rising !== !!p.rising) {
        p.rising = rising;
        if (rising && !(p.body && p.body.hero3d) && p.dieAnim && S.sheets[p.sheetName].anims.rise) playAnim(p, 'rise');
      }
      if (dead !== p.dead) {
        /* 倒地與起身都要有過程：瞬間翻 90 度看起來像穿模，不像被打倒。
           實際的角度由 tickWorld 逐幀補間（見 p.fallK）。 */
        p.dead = dead;
        p.deathFogK = 0;
        p.deathFogDuration = Math.max(1, reviveLeft + dieLeft);
        updateDeathFog(p.deathFogK);
        if (S.deathFog) S.deathFog.visible = dead;
        if (S.vignette) S.vignette.visible = !dead;
        /* 有死亡動作的素材（騎士）：倒下播 die、停在最後一幀；起身把 die 倒著播（rise），播完回站立。
           沒有的（舊素材）照舊站姿＋ tickWorld 把本體轉 90 度。 */
        if (dead) {
          p.lunge = 0;
          playAnim(p, p.dieAnim ? 'die' : 'idle');   // 原速播完倒地，之後停在最後一格直到倒數結束
        } else {
          p.baseAnim = 'idle';
          /* 起身已經在 riseCd 期間播完（3D 見 hero3dDriveRise，2D 見上面的 rise），這裡直接回站立 */
          playAnim(p, 'idle');
        }
      }
      /* 倒地期間：模擬層已經把技能執行期狀態整批清掉，畫面上還在的持續場域
         全是孤兒，每張面板收一次（見 clearPlayerFields）。 */
      if (dead) clearPlayerFields();
      /* 倒地倒數：狀態列收進彈出面板後，畫面上只剩這一條告訴玩家發生什麼事。
         面板 5Hz 才來一次，這裡照快照時間扣掉已經過的秒數（同 ui.js 的做法）。 */
      if (p.reviveText) {
        p.reviveText.visible = counting || earthguardRevival;
        var sub = p.reviveSubText, subText = '', subFill = REVIVE_TEXT_RED;
        if (earthguardRevival && p.revival.startAt > panel.gt) {
          p.reviveText.visible = false;   // 倒地動作還在播：復活倒數與光束一起開始
        } else if (earthguardRevival) {
          var earthguardLeft = (typeof uiCountdownRemain === 'function')
            ? uiCountdownRemain(p.revival.endAt - panel.gt, panel.gt) : p.revival.endAt - panel.gt;
          p.reviveText.text = STR(446, Math.max(1, Math.ceil(Math.max(0, earthguardLeft))));
          p.reviveText.style.fill = REVIVE_TEXT_YELLOW;
          /* 點點像 loading：1、2、3 個輪播，一秒換兩格 */
          subText = STR(2224, '.'.repeat(Math.floor(Date.now() / 500) % 3 + 1));
          subFill = REVIVE_TEXT_YELLOW;
        } else if (counting) {
          var left =(typeof uiCountdownRemain === 'function')
            ? uiCountdownRemain(reviveLeft, panel.gt) : reviveLeft;
          p.reviveText.text = STR(447, Math.max(1, Math.ceil(Math.max(0, left))));
          p.reviveText.style.fill = REVIVE_TEXT_RED;
          subText = STR(2223, typeof FIELD_DEATH_STAGE_RETREAT === 'number' ? FIELD_DEATH_STAGE_RETREAT : 10);
        }
        if (sub) {
          sub.visible = !!subText;
          if (subText) { sub.text = subText; sub.style.fill = subFill; }
        }
      }
      /* 我方座標由模擬層給（FIELD.playerPos ←→ js/battlefield.js bfPlayerPos）。
         與敵人一樣估速度做外推，把 5Hz 的取樣補成逐幀連續；
         走路／站立動畫改看「實際有沒有位移」，不再猜「場上有沒有敵人」。 */
      var pp = field.playerPos;
      if (pp && isFinite(pp.x) && isFinite(pp.y)) {
        if (!p.samples || !p.samples.length) { p.wx = pp.x; p.wy = pp.y; }   // 第一次直接就位
        posTrack(p, pp.x, pp.y, pp.lift);
      }
    }

    /* 空場提示只剩高塔那一句。野外的「搜索敵人中…」已移除：
       角色本來就在往前走，空場是過場而不是狀態，不需要文字說明。 */
    if (S.emptyText) {
      S.emptyText.visible = !!S.towerActive && !anyLive && !field.towerView;
      if (S.emptyText.visible && S.emptyText.text !== '（封魔塔戰鬥中…）') S.emptyText.text = STR(448);
    }

    /* 狀態光環：只有面板快照答得出「現在還掛著哪些狀態」，因此在這裡 reconcile。 */
    syncVfxStatuses(field, list);
  }

  /* 敵人出手：由模擬層即時送入，而不是等下一張面板快照反推。
     來源實體可能已進入 dying，因此魔法投射物用 sourceId／lastPos 建立起點；
     近戰則即使屍體已開始淡出，仍在玩家身上畫出致死前的攻擊弧光。 */
  function animateEnemyAttack(spec) {
    if (spec._enemyAttackAnimated) return;
    spec._enemyAttackAnimated = true;
    var sourceEnt = spec.sourceId ? S.entities[spec.sourceId] : null;
    if (!sourceEnt || sourceEnt.state === 'dying' || sourceEnt.state === 'gone') return;
    if (sourceEnt.data && sourceEnt.data.towerBoss) return; // 塔BOSS姿勢只由一次ACT驅動，不讓多枚特效重播動作。
    if (sourceEnt.npc3d || sourceEnt.npcSprite || (sourceEnt.isBoss && sourceEnt.sheetName)) playAnim(sourceEnt, 'attack', 'idle');
    if (!sourceEnt.npc3d && spec.variant !== 'enemy-projectile' && sourceEnt.state === 'idle') {
      var pc = playerPos();
      var dx = pc.x - sourceEnt.wx, dy = (pc.y - 26) - sourceEnt.wy;
      var dist = Math.sqrt(dx * dx + dy * dy);
      sourceEnt.lungeDur = Math.max(0.28, Math.min(0.8, 0.24 + dist / 900));
      sourceEnt.lunge = sourceEnt.lungeDur;
    }
  }
  function renderEnemyAttackVfx(spec) {
    animateEnemyAttack(spec);
    var targetId = Array.isArray(spec.targets) && spec.targets.length
      ? spec.targets[0] : 'pv-float';
    var sourceId = spec.sourceId || null;
    var from = sourceId ? posOf(sourceId) : null;
    var hit = spec.hit !== false;
    var themeSpec = {
      elem: spec.elem || null, cat: 'enemy', color: spec.color || '#ff6b6b',
      variant: spec.variant || null, glyph: spec.glyph || '💢'
    };

    if (spec.variant === 'enemy-projectile') {
      var travel = spec.travelMs && Number(spec.travelMs[0]) > 0
        ? Number(spec.travelMs[0]) : 260;
      var projectileFrom = from || posOf(sourceId || targetId);
      spawnProjectile(targetId, travel, themeSpec, function (pt) {
        if (!hit) return;
        spawnImpact(pt.x, pt.y, themeSpec, false);
        hitReact(targetId, themeSpec.elem, false);
      }, projectileFrom);
      return;
    }

    /* 來源已 dying 時仍用玩家位置上的弧光表現「先出手」，不重播屍體動作。 */
    var target = posOf(targetId);
    var angle = from ? Math.atan2(target.y - from.y, target.x - from.x) : 0;
    spawnSlash(target.x, target.y, themeSpec, false, angle);
    if (hit) {
      spawnImpact(target.x, target.y, themeSpec, false);
      hitReact(targetId, themeSpec.elem, false);
    }
  }

  /* 擊殺時死亡動畫延後播放：模擬層是瞬間結算，角色才剛舉刀、敵人就倒下會像「還沒砍到就死了」。
     只延後真正的死亡（realDeath）；換關／切地圖的淡出不延後。延後期間敵人維持原樣，
     deathPending 擋掉 reconcile 每次重複呼叫。 */
  var DEATH_ANIM_DELAY_MS = 500;
  function deathCleanupTimeoutMs(ent) {
    var seconds = ent && ent.realDeath && ent.sprDie ? Number(ent.dieDur) : 0;
    // The normal path fades for .3 s after the clip. Leave another .5 s for
    // scheduling before the stalled-animation fuse may reclaim its renderer.
    return Math.max(3000, isFinite(seconds) && seconds > 0 ? (seconds + .3 + .5) * 1000 : 0);
  }
  function startDeath(ent, realDeath, noDelay) {
    if (ent.deathPending) return;
    if (realDeath && !noDelay && !documentHidden() && DEATH_ANIM_DELAY_MS > 0) {
      ent.deathPending = true;
      setTimeout(function () {
        ent.deathPending = false;
        if (S.entities[ent.id] !== ent || ent.state === 'dying' || ent.state === 'gone') return;
        startDeath(ent, true, true);
      }, DEATH_ANIM_DELAY_MS);
      return;
    }
    /* 背景分頁：rAF 停擺、死亡動畫不會播也不會被清，直接移除。
       不這樣做的話，掛機幾小時的垂死實體會無上限累積在記憶體裡。 */
    if (documentHidden()) {
      if (ent.isBoss) removeBossBar(ent.id);
      destroyEntity(ent.id);
      return;
    }
    ent.state = 'dying';
    /* 裝飾立即退場，本體繼續原有死亡動畫；不能等整個 root 淡出。 */
    ent.hpBar.visible = false;
    if (ent.eliteDeco) ent.eliteDeco.ring.visible = false;
    syncNpcRankGlow(ent);
    ent.dieAt = nowMs();
    ent.realDeath = !!realDeath;
    if (S.bossFx) bossFxEach('onDeath', ent);
    S.lastPos[ent.id] = { x: ent.root.x, y: ent.root.y - entityCenterHeight(ent), footY: ent.root.y, at: nowMs() };
    if (ent.isBoss) removeBossBar(ent.id);
    var dieSheet = ent.npcSprite ? S.sheets[ent.sheetName] : null;
    if (ent.npc3d) {
      ent.sprDie = true;
      ent.dieDur = ent.body.hero3d.duration(ent.body.npc3d.clips.die.clip);
      ent.baseAnim = 'die';
      playAnim(ent, 'die', 'die');
    } else if (dieSheet && dieSheet.anims.die) {
      /* NPC 序列幀有死亡動作：播完停在最後一格，再淡出（見 tickWorld 的 dying 段） */
      ent.sprDie = true;
      ent.dieDur = dieSheet.manifest.anims.die.frames / Math.max(1, dieSheet.speeds.die * 60);
      ent.baseAnim = 'die';
      playAnim(ent, 'die', 'die');
    } else if (ent.isBoss && ent.sheetName && !ent.npcSprite) {
      ent.baseAnim = 'hurt';   // onComplete 讀 baseAnim；垂死期間 hurt 循環播放
      playAnim(ent, 'hurt', 'hurt');
    }
  }

  function destroyEntity(id) {
    var ent = S.entities[id];
    if (!ent) return;
    S.lastPos[id] = { x: ent.root.x, y: ent.root.y - entityCenterHeight(ent), footY: ent.root.y, at: nowMs() };
    if (ent.npc3d) { releaseNpc3dRankMasks(ent.body); Npc3D.dispose(ent.body); }
    ent.root.destroy({ children: true });
    delete S.entities[id];
  }

  /* ============ 受擊反應（FLOAT / VFX impact 觸發） ============ */
  function isBloodbladeNoHitJoltSpec(spec) {
    var v = spec && spec.variant;
    return v === 'poison-spread' || v === 'bleed' || v === 'poison' ||
      v === 'bleed-tick' || v === 'poison-tick';
  }
  function hitReact(elId, elem, strong, suppressJolt) {
    var ent = (elId === 'pv-float') ? S.player : S.entities[elId];
    if (!ent) return;
    var theme = themeOf({ elem: elem });
    /* 受擊回饋 = 元素色染色 + 抖動 + 縮放彈跳。
       ⚠️ 不用「tint 白閃」：Pixi 的 tint 是乘法染色，0xffffff 是恆等值，畫不出提亮。 */
    ent.flash = strong ? 0.24 : 0.15;
    ent.flashTint = cssColorToInt(theme.c1, 0xff8888);
    var hitAt = nowMs();
    var canJolt = typeof ent.lastJoltAt !== 'number' ||
      hitAt - ent.lastJoltAt >= HIT_JOLT_COOLDOWN_MS;
    if (!suppressJolt && canJolt) {
      ent.lastJoltAt = hitAt;
      ent.jolt = strong ? 0.18 : 0.12;
      ent.joltX = HIT_JOLT_X;
      ent.joltY = HIT_JOLT_Y;
    }
    if (ent === S.player) return;
    ent.pop = strong ? 0.24 : 0.15;
    ent.popDur = ent.pop;
    if (ent.isBoss && ent.sheetName && ent.state === 'idle' && ent.curAnim !== 'attack') {
      playAnim(ent, 'hurt', 'idle');
    }
  }
  function addShake(px, spec) {
    if (REDUCED_MOTION) return;
    if (!isSpecialScreenShakeSpec(spec)) return;
    S.shake = Math.min(10, Math.max(S.shake, px));
  }

  /* 殞石是明確要求的落地鏡頭效果：不走一般受擊的 reduced-motion 閘門，
     直接推動世界鏡頭，確保每顆殞石到達時都能看到一次畫面位移。 */
  function addMeteorCameraShake() {
    S.shake = Math.min(18, Math.max(S.shake, 14));
  }

  /* 血刃斬（含毒霧感染、死亡屍爆、零日感染）一律不推鏡頭：
     它的爆點是「每個中毒／流血目標各炸一次」，死一片就會連續觸發數十次，
     鏡頭會被震到看不清畫面。blood-explosion／zero-infection 為血刃斬專屬 variant，
     從允許清單移除即可，不影響斷罪引爆等共用 detonate 的技能。 */
  function isSpecialScreenShakeSpec(spec) {
    var v = spec && spec.variant;
    if (v === 'poison-spread') return false;
    if (isBloodbladeNoHitJoltSpec(spec) ||
        v === 'blood-explosion' || v === 'zero-infection') return false;
    return v === 'meteor' || v === 'pillar' || v === 'purple-thunder' ||
      v === 'storm-sigil' || v === 'detonate' ||
      v === 'nova' || v === 'venomburst' || v === 'vortex';
  }

  /* ============ 特效系統 ============ */
  function addFx(fx, prio, maxLifeMs) {
    fx.prio = prio || 0;
    /* 硬性壽命（牆鐘）。每個特效的 update() 自己會算完就收，但那是靠 rAF 推的：
       分頁切到背景、瀏覽器節流、或某個 update 因為外部狀態卡住不回 false，
       節點就會永遠留在畫面上。這條時限與 update 無關，時間到一律清掉。 */
    fx.bornAt = nowMs();
    fx.maxLife = maxLifeMs || FX_HARD_LIFETIME_MS;
    if (S.fx.length >= fxCap()) {
      /* 滿了可讓高優先級事件淘汰較低優先級事件；否則長駐場域會在
         技能洪峰中因為所有低優先級粒子已被清掉而反遭拒收。相同優先級
         不互相淘汰，避免新事件把仍在播放的長駐場域換掉。 */
      var evictIndex = -1;
      var evictPrio = Infinity;
      for (var i = 0; i < S.fx.length; i++) {
        var candidatePrio = S.fx[i].prio || 0;
        if (candidatePrio < fx.prio && candidatePrio < evictPrio) {
          evictIndex = i;
          evictPrio = candidatePrio;
        }
      }
      if (evictIndex >= 0) {
        killFx(S.fx[evictIndex]);
        S.fx.splice(evictIndex, 1);
      } else {
        /* 拒收就要就地銷毀：呼叫端都是先 addChild 再 addFx，
           不銷毀的話節點會永遠凍在舞台上（沒有任何清除路徑會再碰到它）。 */
        killFx(fx);
        return null;
      }
    }
    S.fx.push(fx);
    if (fx.node) fx.node.zIndex = Number.isFinite(fx.node.__sortY) ? fx.node.__sortY : fx.node.y;
    return fx;
  }
  function killFx(fx) {
    if (fx.dispose) { var dispose = fx.dispose; fx.dispose = null; dispose(); }
    var impactGroup = fx.node && fx.node.parent && fx.node.parent.__impactGroup
      ? fx.node.parent : null;
    if (fx.node && fx.node.__airWrapper) {
      var wrapper = fx.node.__airWrapper; legacyAirNodes.delete(fx.node);
      if (wrapper.parent) wrapper.parent.removeChild(wrapper); wrapper.destroy({children:true});
    }
    if (fx.node && !fx.node.destroyed) fx.node.destroy({ children: true });
    if (impactGroup && !impactGroup.children.length && !impactGroup.destroyed) impactGroup.destroy();
    fx.dead = true;
  }

  /* 全部清空：分頁切背景、Worker 重啟、暫停解除後的補救都用這支。 */
  function clearAllFx() {
    S.basicHitGeneration = (S.basicHitGeneration || 0) + 1;
    S.levelUpGeneration = (S.levelUpGeneration || 0) + 1;
    S.levelUpPending = 0;
    S.levelUpLoading = false;
    S.levelUpNextAt = 0;
    if (S.pendingVfx) S.pendingVfx.length = 0;
    for (var i = 0; i < S.fx.length; i++) killFx(S.fx[i]);
    S.fx.length = 0;
    sweepOrphanFxNodes();
    /* Preset 端是另一套生命週期（Core 自己管節點），要分別清。 */
    if (S.bossFx) bossFxEach('clear');
    if (S.vfxrt) S.vfxrt.clear();
  }

  /* 孤兒節點清掃：特效層裡任何「沒有被 S.fx 追蹤」的顯示物件一律移除。
     這是最後一道保險——不管是哪條路徑漏掉了回收（例外、提早 return、
     未來新增的特效忘了走 addFx），畫面都不會殘留一堆小圖示與圈點。 */
  function sweepOrphanFxNodes() {
    if (!S.layers) return;
    var tracked = [];
    for (var i = 0; i < S.fx.length; i++) if (S.fx[i].node) tracked.push(S.fx[i].node);
    var layers = [S.layers.fx, S.layers.zone];
    for (var li = 0; li < layers.length; li++) {
      var layer = layers[li];
      if (!layer || !layer.children) continue;
      for (var ci = layer.children.length - 1; ci >= 0; ci--) {
        var child = layer.children[ci];
        if (tracked.indexOf(child) >= 0) continue;
        if (!child.destroyed) child.destroy({ children: true });
        else layer.removeChildAt(ci);
      }
    }
  }

  /* 看門狗：用 setInterval（牆鐘）而不是 rAF。rAF 在背景分頁會停擺，
     正是特效卡住不消失的那個情境，所以清理不能掛在同一條時間軸上。 */
  function fxWatchdog() {
    if (!S.ready) return;
    var now = nowMs();
    for (var i = S.fx.length - 1; i >= 0; i--) {
      var fx = S.fx[i];
      if (fx.dead || (now - fx.bornAt) > fx.maxLife) {
        killFx(fx);
        S.fx.splice(i, 1);
      }
    }
    sweepOrphanFxNodes();
  }

  function spawnParticles(x, y, count, theme, speed, radiusScale, targetGuard, impactGroup) {
    if (REDUCED_MOTION) return;
    count = particleBudget(Math.min(count, 14));
    if (count <= 0) return;
    var particleScale = (typeof radiusScale === 'number' && radiusScale > 0) ? radiusScale : 1;
    var c1 = cssColorToInt(theme.c1, 0xffffff);
    var c2 = cssColorToInt(theme.c2, 0xffffff);
    for (var i = 0; i < count; i++) {
      (function () {
        var g = new PIXI.Sprite(dotTexture());
        var r = 1.6 + Math.random() * 2.4;
        g.anchor.set(0.5);
        g.scale.set(r * particleScale / DOT_TEX_RADIUS);
        g.tint = Math.random() < 0.5 ? c1 : c2;
        g.x = impactGroup ? 0 : x; g.y = impactGroup ? 0 : y;
        g.blendMode = 'add';
        (impactGroup || S.layers.fx).addChild(g);
        var ang = Math.random() * Math.PI * 2;
        var v = (60 + Math.random() * 120) * (speed || 1) * particleScale * 0.55;
        var vx = Math.cos(ang) * v, vy = Math.sin(ang) * v - 40;
        var life = 0.45 + Math.random() * 0.3;
        var t = 0;
        addFx({
          node: g,
          update: function (dt) {
            if (targetGuard && !targetGuard()) return false;
            t += dt;
            vy += 260 * dt;
            g.x += vx * dt; g.y += vy * dt;
            g.alpha = Math.max(0, 1 - t / life);
            return t < life;
          }
        }, 0);
      })();
    }
  }

  /* 投射物：追蹤目標實體（等速、travelMs 由協議帶來） */
  /* 冰晶：四角菱形，而不是一般圓形彈體。飛行中的冰箭與轉入追擊後的冰箭是
     同一個飛行物，外形因此只能有一份（追蹤段不得退化成圓球）。
     scale＝1 為投射物本體尺寸（半高 11px）。 */
  function drawIceShard(g, scale, c1, c2, alpha) {
    var s = Math.max(0.2, Number(scale) || 1);
    var a = (alpha === undefined || alpha === null) ? 1 : Math.max(0, Number(alpha));
    g.poly([-9 * s, 0, 0, -11 * s, 9 * s, 0, 0, 11 * s]).fill({ color: c1, alpha: a })
      .stroke({ color: c2, width: 2, alpha: 0.95 * a });
    return g;
  }

  function projectileCore(spec, theme) {
    var core = new PIXI.Graphics();
    var elem = spec && spec.elem;
    if (spec && (spec.variant === 'knife' || spec.variant === 'knife-bounce' ||
        spec.variant === 'knife-soulhunter')) {
      core.moveTo(-14, 0).lineTo(-4, -5).lineTo(14, 0).lineTo(-4, 5).closePath()
        .fill(theme.c1)
        .stroke({ color: theme.c2, width: 2, alpha: 0.95 });
      return core;
    }
    if (elem === 'lightning') {
      /* 雷電不是圓球：用金黃色折線＋白色芯線，與 DOM 版的雷紋形狀一致。 */
      core.moveTo(-13, -5).lineTo(-5, 4).lineTo(1, -4).lineTo(8, 5).lineTo(13, -2)
        .stroke({ color: theme.c1, width: 5, alpha: 0.95, cap: 'round', join: 'round' });
      core.moveTo(-13, -5).lineTo(-5, 4).lineTo(1, -4).lineTo(8, 5).lineTo(13, -2)
        .stroke({ color: theme.c2, width: 1.8, alpha: 1, cap: 'round', join: 'round' });
      return core;
    }
    if (elem === 'ice') {
      drawIceShard(core, 1, theme.c1, theme.c2, 1);
      return core;
    }
    if (elem === 'earth') {
      /* 大地：土色方塊，內縮一層亮面增加立體感。 */
      core.rect(-8, -8, 16, 16).fill(theme.c1)
        .stroke({ color: theme.c2, width: 2, alpha: 0.9 });
      core.rect(-4, -5, 7, 6).fill({ color: theme.c2, alpha: 0.55 });
      return core;
    }
    if (elem === 'poison') {
      /* 毒液：下垂液滴輪廓，核心仍保留亮綠高光。 */
      core.poly([-2, -9, 7, -1, 4, 7, -3, 8, -8, 1]).fill(theme.c1)
        .stroke({ color: theme.c2, width: 1.5, alpha: 0.9 });
      core.circle(-2, -2, 2.5).fill(theme.c2);
      return core;
    }
    /* 火球術核心放大到原本約兩倍；一般元素投射物維持原尺寸。 */
    var r = spec.variant === 'meteor' ? 10 :
      (spec.variant === 'fireball' ? 13 : (spec.cat === 'basic' ? 5 : 6.5));
    core.circle(0, 0, r).fill(theme.c1);
    core.circle(0, 0, r * 0.55).fill(theme.c2);
    return core;
  }

  function projectileSpeedMultiplier() {
    return (typeof VFX_PROJECTILE_SPEED_MULTIPLIER === 'number' && VFX_PROJECTILE_SPEED_MULTIPLIER > 0)
      ? VFX_PROJECTILE_SPEED_MULTIPLIER : 0.6;
  }

  function projectileTravelMs(travelMs, fallbackMs) {
    if (travelMs > 0) return travelMs;
    return (fallbackMs > 0 ? fallbackMs : 300) / projectileSpeedMultiplier();
  }

  /* 一般火球專用的小型平射彈體：不用殞石的 Phaser flare emitter，
     讓 Canvas 與 DOM 都能清楚區分「直線火球」和「天降殞石」。 */
  var FIREBALL_SIZE_SCALE = 3;
  function smallFireballProjectile(theme) {
    var node = new PIXI.Container();
    var c1 = cssColorToInt(theme && theme.c1, 0xf04a19);
    var c2 = cssColorToInt(theme && theme.c2, 0xffd166);
    var s = FIREBALL_SIZE_SCALE;
    var tail = new PIXI.Graphics();
    tail.moveTo(-14 * s, 0).lineTo(-6 * s, -4 * s).lineTo(-3 * s, 0).lineTo(-6 * s, 4 * s).closePath()
      .fill({ color: c1, alpha: 0.9 });
    tail.moveTo(-10 * s, 0).lineTo(-5 * s, -2 * s).lineTo(-4 * s, 0).lineTo(-5 * s, 2 * s).closePath()
      .fill({ color: c2, alpha: 0.95 });
    var core = new PIXI.Graphics();
    core.circle(0, 0, 6.5 * s).fill(c1);
    core.circle(-1.2 * s, -1.2 * s, 3.1 * s).fill(c2);
    node.addChild(tail);
    node.addChild(core);
    var pulse = 0;
    node._fireballUpdate = function (dt) {
      pulse += Math.max(0, Math.min(0.08, dt));
      var flicker = 1 + Math.sin(pulse * 34) * 0.08 + Math.sin(pulse * 61) * 0.04;
      tail.scale.set(flicker, 0.92 + Math.sin(pulse * 47) * 0.10);
      tail.alpha = 0.82 + Math.sin(pulse * 53) * 0.12;
      core.scale.set(0.97 + Math.sin(pulse * 31) * 0.06);
    };
    return node;
  }

   /* 投射物的拋物線離地最高點（像素）。飛刀固定回傳 0，其他投射物才使用
      模擬層的 arcM（米）或原本共用的 18px 微弧。 */
  var PROJECTILE_DEFAULT_ARC_PX = 18;
  function isKnifeProjectileSpec(spec) {
    var v = spec && spec.variant;
    return v === 'knife' || v === 'knife-bounce' || v === 'knife-soulhunter';
  }
  function projectileArcPx(spec) {
    if (isKnifeProjectileSpec(spec)) return 0;
    var m = Number(spec && spec.arcM);
    if (!(m > 0)) return PROJECTILE_DEFAULT_ARC_PX;
    var perM = (typeof BF_SYSTEM_UNITS_PER_METER === 'number' && BF_SYSTEM_UNITS_PER_METER > 0)
      ? BF_SYSTEM_UNITS_PER_METER : 10;
    return m * perM;
  }

  /* 超神【火神降臨】的普攻星環：一個**翻轉中的火焰圓環**（設計要求「像丟出一個旋轉的圓環」）。
     對稱的圓環在平面內轉是看不出來的，所以旋轉感來自「繞著自身直徑翻轉」——
     以 scale.y 隨相位收放模擬立體翻轉，再讓一段高亮弧在環上跑，兩者合起來才讀得出在轉。 */
  var FIREGOD_RING_SPIN_RPS = 2.6;   // 每秒翻轉圈數（純視覺節奏）
  function fireHuntRingProjectile(theme) {
    var wrap = new PIXI.Container();
    var ring = new PIXI.Graphics();
    var arc = new PIXI.Graphics();
    var R = 11;
    ring.ellipse(0, 0, R, R).stroke({ color: theme.c2, width: 3.2, alpha: 0.95 });
    ring.ellipse(0, 0, R, R).stroke({ color: theme.glow || theme.c1, width: 6, alpha: 0.28 });
    ring.ellipse(0, 0, R * 0.62, R * 0.62).stroke({ color: theme.c1, width: 1.4, alpha: 0.55 });
    /* 高亮弧：畫成一小段亮弧，隨相位在環上跑，讓翻轉方向看得出來。 */
    arc.arc(0, 0, R, -0.5, 0.5).stroke({ color: 0xffffff, width: 3.2, alpha: 0.9 });
    wrap.addChild(ring);
    wrap.addChild(arc);
    var phase = 0;
    wrap._ringUpdate = function (dt) {
      phase += dt * Math.PI * 2 * FIREGOD_RING_SPIN_RPS;
      // |cos| ＝ 一個圓環繞自身直徑翻轉時的投影寬度；留 0.22 的下限才不會整個消失
      wrap.scale.y = 0.22 + 0.78 * Math.abs(Math.cos(phase));
      arc.rotation = phase;
      arc.alpha = 0.35 + 0.65 * Math.abs(Math.cos(phase));
    };
    return wrap;
  }

  /* ---- 轉彎不折角：以「進場航向」為起始切線的二次貝茲（AI_RULES 8.3.1）----
     連鎖彈射（飛刀彈射、水球彈跳、毒霧／寒霜傳染）與迴旋飛刀都是「飛到 A 再飛到 B」。
     每一段各自畫直線的話，轉折處的方向會在一幀之內整個換掉——那就是硬折角；
     迴旋飛刀更是直接 180 度原路折返。
     改成二次貝茲：起點切線＝上一段的航向、終點仍是模擬層的目標點、飛行時間仍是
     事件帶來的 travelMs，因此路徑彎了但抵達時刻一點都沒變，傷害數字與畫面到達
     仍然同一刻（AI_RULES 8.3）。
     進場角度必須夾住：正對後方時三個控制點共線，貝茲會退化成「沿原路倒退再前進」，
     比硬折角更糟；夾到上限之後仍然是一道連續的弧。
     常數與 Preset 端 js/vfx-runtime.js 的 CURVE_* 取同一組值。 */
  var CURVE_ENTRY_MAX_RAD = Math.PI * 2 / 3;   // 進場航向與弦的最大夾角
  var LOOP_RETURN_SIDE = 1;                    // 迴旋飛刀固定往同一側繞（手勢一致）
  var CURVE_HANDLE_RATIO = 0.55;               // 控制點離起點多遠（弦長的比例）
  function curveControl(fromX, fromY, toX, toY, enterAngle) {
    if (!isFinite(enterAngle)) return null;
    var dx = toX - fromX, dy = toY - fromY;
    var chord = Math.sqrt(dx * dx + dy * dy);
    if (!(chord > 1e-6)) return null;
    var chordAng = Math.atan2(dy, dx);
    var diff = Math.atan2(Math.sin(enterAngle - chordAng), Math.cos(enterAngle - chordAng));
    if (Math.abs(diff) < 1e-3) return null;    // 本來就對著目標＝直線，不必彎
    var a = chordAng + Math.max(-CURVE_ENTRY_MAX_RAD, Math.min(CURVE_ENTRY_MAX_RAD, diff));
    return {
      x: fromX + Math.cos(a) * chord * CURVE_HANDLE_RATIO,
      y: fromY + Math.sin(a) * chord * CURVE_HANDLE_RATIO
    };
  }
  /* 二次貝茲的座標與切線；ctrl 為 null 時退化成直線（與加入轉彎之前完全相同）。 */
  function curveAt(fromV, ctrlV, toV, k) {
    if (ctrlV === null) return fromV + (toV - fromV) * k;
    var u = 1 - k;
    return u * u * fromV + 2 * u * k * ctrlV + k * k * toV;
  }
  function curveHeading(fromX, fromY, ctrl, toX, toY, k) {
    if (!ctrl) return Math.atan2(toY - fromY, toX - fromX);
    var u = 1 - k;
    return Math.atan2(2 * u * (ctrl.y - fromY) + 2 * k * (toY - ctrl.y),
      2 * u * (ctrl.x - fromX) + 2 * k * (toX - ctrl.x));
  }
  /* 三次貝茲：迴旋弧需要「起始切線與上一段同向、又要繞回起點附近」。
     二次貝茲只有一個控制點，這種折返會讓三點共線而退化成原路倒退。 */
  function cubicAt(p0, p1, p2, p3, k) {
    var u = 1 - k;
    return u * u * u * p0 + 3 * u * u * k * p1 + 3 * u * k * k * p2 + k * k * k * p3;
  }
  /* 機身朝向追上實際航向的時間常數：轉彎時刀鋒要跟著彎，但不能一幀轉到底。 */
  var PROJECTILE_FACING_TAU_SEC = 0.05;
  /* 預判落點的低通時間常數。projectileTargetPoint 的速度是用兩個 5Hz 取樣估的，
     因此它是**階梯函數**：目標一停下來，速度整段掉到 0，預判點會在一幀之內
     往回跳一整段（速度 × 預判時間）。彈體位置是預判點的函數，那一跳就直接
     變成畫面上的瞬移。這裡讓每顆彈體自己低通一份預判點，跳變因此被攤平成
     一段連續的修正；命中仍以實際座標判定（projectileNearTarget）。 */
  var PROJECTILE_AIM_TAU_SEC = 0.1;
  /* 逐幀把預判點拉向最新的權威預判；第一次呼叫直接就位。 */
  function projectileAimStep(aim, want, dt) {
    if (!aim || !isFinite(aim.x)) return { x: want.x, y: want.y };
    aim.x = fieldApproach(aim.x, want.x, dt, PROJECTILE_AIM_TAU_SEC);
    aim.y = fieldApproach(aim.y, want.y, dt, PROJECTILE_AIM_TAU_SEC);
    return aim;
  }

  function spawnProjectile(targetId, travelMs, spec, onArrive, fromOverride, pathOverride) {
    var theme = themeOf(spec);
    var from = fromOverride || playerMuzzle();
    var path = pathOverride && pathOverride.loopReturn
      ? { loopReturn: true }
      : (pathOverride && Number(pathOverride.length) > 0
        ? { angle: Number(pathOverride.angle) || 0, length: Number(pathOverride.length) }
        : null);
    var node = new PIXI.Container();
    node.__enemyProjectile = spec.cat === 'enemy' && spec.variant === 'enemy-projectile';
    var core;
    var glyphOnly = spec.glyph && (spec.variant === 'glyph' ||
      spec.variant === 'knife' || spec.variant === 'knife-bounce' ||
      (!spec.elem && (spec.cat === 'special' || spec.cat === 'fusion')));
    if (glyphOnly) {
      core = new PIXI.Text({ text: spec.glyph, style: { fontSize: 20 } });
      core.anchor.set(0.5);
    } else if (spec.variant === 'firehunt-ring') {
      core = fireHuntRingProjectile(theme);
    } else if (spec.variant === 'fireball-small' || spec.variant === 'fireball') {
      core = smallFireballProjectile(theme);
    } else {
      core = projectileCore(spec, theme);
    }
    var isSmallFireball = spec.variant === 'fireball-small' || spec.variant === 'fireball' ||
      spec.variant === 'firehunt-ring';
    if (!isSmallFireball) {
      var isSoulhunterKnife = spec.variant === 'knife-soulhunter';
      var isKnifeProjectile = spec.variant === 'knife' || spec.variant === 'knife-bounce' || isSoulhunterKnife;
      var glow = new PIXI.Sprite(glowTexture());
      glow.anchor.set(0.5);
      glow.tint = isKnifeProjectile ? 0xff3850
        : (parseInt(String(theme.glow).replace('#', '0x')) || 0xffffff);
      glow.alpha = isKnifeProjectile ? 0.16 : 0.8;
      if (isSoulhunterKnife) {
        glow.tint = 0xffd23f;
        glow.alpha = 0.9;
      }
      glow.scale.set(0.9);
      glow.blendMode = 'add';
      node.addChild(glow);
    }
    node.addChild(core);
    node.x = from.x; node.y = from.y;
    attachAirFx(node);

    var dur = Math.max(60, projectileTravelMs(travelMs, spec.dur ? spec.dur * 1000 : 300)) / 1000;
    /* 進場航向：連鎖彈射的第二段起由呼叫端給上一段的航向，路徑因此是一條
       連續彎過去的線，而不是每個彈射點折一次角。第一段沒有上一段＝直線。 */
    var enterAngle = pathOverride && isFinite(Number(pathOverride.enterAngle))
      ? Number(pathOverride.enterAngle) : NaN;
    var facing = NaN, aim = null;
    var t = 0, trailAcc = 0, arrived = false;
    addFx({
      node: node,
      update: function (dt) {
        t += dt;
        var k = Math.min(1, t / dur);
        var targetNow = path && !path.loopReturn ? {
          x: from.x + Math.cos(path.angle) * path.length,
          y: from.y + Math.sin(path.angle) * path.length
        } : posOf(targetId);
        var to = path && !path.loopReturn ? targetNow
          : projectileAimStep(aim, projectileTargetPoint(targetId, Math.max(0, dur - t)), dt);
        if (!path || path.loopReturn) aim = to;
        var ctrl = curveControl(from.x, from.y, to.x, to.y, enterAngle);
        node.x = curveAt(from.x, ctrl ? ctrl.x : null, to.x, k);
        /* 火球術依使用者要求走真正直線；其他投射物保留原本的微弧線。
           水流彈的拋物線高度由模擬層的表定值決定（spec.arcM，米）——弧高是設計數值，
           顯示層不得自己挑一個固定 px（AI_RULES 8.3）。沒帶 arcM 就沿用原本的 18px 微弧。 */
        node.y = curveAt(from.y, ctrl ? ctrl.y : null, to.y, k) -
          (isSmallFireball ? 0 : Math.sin(k * Math.PI) * projectileArcPx(spec));
        var wantFacing = curveHeading(from.x, from.y, ctrl, to.x, to.y, k);
        facing = isFinite(facing)
          ? fieldApproachAngle(facing, wantFacing, dt, PROJECTILE_FACING_TAU_SEC)
          : wantFacing;
        node.rotation = facing;
        if (path && path.loopReturn) {
          if (isKnifeProjectile) {
            var returnOrigin = playerMuzzle();
            var returnDx = targetNow.x - returnOrigin.x;
            var returnDy = targetNow.y - returnOrigin.y;
            var returnLength = Math.sqrt(returnDx * returnDx + returnDy * returnDy);
            if (!(returnLength > 1)) {
              returnDx = 1;
              returnDy = 0;
              returnLength = 1;
            }
            var penetration = Math.max(42, Math.min(96, returnLength * 0.25));
            var outAng = Math.atan2(returnDy, returnDx);
            var throughX = targetNow.x + Math.cos(outAng) * penetration;
            var throughY = targetNow.y + Math.sin(outAng) * penetration;
            var outbound = k < 0.5;
            if (outbound) {
              /* 前半段是貫穿：直線飛過目標。 */
              var q = k * 2;
              node.x = lerp(from.x, throughX, q);
              node.y = lerp(from.y, throughY, q);
            } else {
              /* 後半段是迴旋：起始切線與貫穿同向（在銜接處不折角），
                 再從側邊繞回目標。原本是把方向 180 度反轉直接飛回來——
                 那在畫面上就是一幀之內整把刀翻面（AI_RULES 8.3.1）。 */
              var q2 = (k - 0.5) * 2;
              var hookR = Math.max(28, penetration * 0.9);
              var sideAng = outAng + LOOP_RETURN_SIDE * Math.PI / 2;
              var c1x = throughX + Math.cos(outAng) * hookR;
              var c1y = throughY + Math.sin(outAng) * hookR;
              var c2x = targetNow.x + Math.cos(sideAng) * hookR;
              var c2y = targetNow.y + Math.sin(sideAng) * hookR;
              node.x = cubicAt(throughX, c1x, c2x, targetNow.x, q2);
              node.y = cubicAt(throughY, c1y, c2y, targetNow.y, q2);
              var aheadQ = Math.min(1, q2 + 0.01);
              var nextX = cubicAt(throughX, c1x, c2x, targetNow.x, aheadQ);
              var nextY = cubicAt(throughY, c1y, c2y, targetNow.y, aheadQ);
            }
            if (outbound) { nextX = throughX; nextY = throughY; }
          } else {
            var loopRadius = Math.max(24, projectileArcPx(spec));
            var loopAngle = Math.PI * 2 * k;
            var loopNextAngle = Math.PI * 2 * Math.min(1, k + 0.01);
            node.x = targetNow.x + Math.sin(loopAngle) * loopRadius;
            node.y = targetNow.y - (1 - Math.cos(loopAngle)) * loopRadius;
            var nextX = targetNow.x + Math.sin(loopNextAngle) * loopRadius;
            var nextY = targetNow.y - (1 - Math.cos(loopNextAngle)) * loopRadius;
          }
          /* 朝向同樣連續逼近，轉折處不會瞬間翻面。 */
          var loopFacing = Math.atan2(nextY - node.y, nextX - node.x);
          if (Math.abs(nextX - node.x) + Math.abs(nextY - node.y) > 1e-6) {
            facing = isFinite(facing)
              ? fieldApproachAngle(facing, loopFacing, dt, PROJECTILE_FACING_TAU_SEC)
              : loopFacing;
          }
          node.rotation = facing;
        }
        if (core && core._flameUpdate) core._flameUpdate(dt);
        if (core && core._fireballUpdate) core._fireballUpdate(dt);
        if (core && core._ringUpdate) core._ringUpdate(dt);
        trailAcc += dt;
        if (!isSmallFireball && trailAcc > trailIntervalSec() && !REDUCED_MOTION) {
          trailAcc = 0;
          spawnTrailDot(node.x, node.y, theme);
        }
        if (k >= 1 || (!path && projectileNearTarget(node.x, node.y, targetId))) {
          if (!arrived) {
            arrived = true;
            if (onArrive) onArrive(targetNow, facing);
          }
          return false;
        }
        return true;
      }
    }, 1, dur * 1000 + 600);
  }

  /* 貫穿冰箭是「一支箭沿直線穿過多個目標」，不能把路徑上的每個格子
     當成獨立目標再各自從玩家手上發射，否則畫面會看起來像逐格跳動。 */
  function spawnIcearrowPierce(spec, targets, travelMs, baseDelay, stagger, count) {
    /* 齊射的箭是均等分散開的，某一支的箭道上一個敵人都沒有很正常——
       那支箭仍然要飛出去，因此不能因為 targets 是空的就整個不畫；
       方位與行程由模擬層的 angle／lineLength 帶過來，不從目標反推。 */
    if (!targets.length && !(isFinite(spec.angle) && Number(spec.lineLength) > 0)) return;
    var flight = projectileTravelMs(travelMs, spec.dur ? spec.dur * 1000 : 300);
    for (var c = 0; c < count; c++) {
      (function (cc) {
        setTimeout(function () {
          if (fxGate(spec)) return;
          var from = playerMuzzle();
          var first = targets.length ? posOf(targets[0]) : null;
          var dx = first ? first.x - from.x : 0, dy = first ? first.y - from.y : 0;
          var angle = isFinite(spec.angle) ? Number(spec.angle) : Math.atan2(dy, dx);
          var length = Number(spec.lineLength) > 0 ? Number(spec.lineLength) : Math.sqrt(dx * dx + dy * dy);
          if (!(length > 0)) return;
          spawnProjectile(null, flight, spec, null, from, { angle: angle, length: length });

          var cos = Math.cos(angle), sin = Math.sin(angle);
          for (var ti = 0; ti < targets.length; ti++) {
            var targetId = targets[ti];
            var point = posOf(targetId);
            var along = (point.x - from.x) * cos + (point.y - from.y) * sin;
            var hitAt = Math.round(flight * Math.max(0, Math.min(1, along / length)));
            (function (id, pt, hitDelay) {
              setTimeout(function () {
                if (fxGate(spec)) return;
                spawnImpact(pt.x, pt.y, spec, false);
                hitReact(id, spec.elem, false);
              }, hitDelay);
            })(targetId, point, hitAt);
          }
        }, Math.max(0, baseDelay) + cc * stagger);
      })(c);
    }
  }
  /* 奧術彈幕：六顆光球先向玩家左右後方散開，過彎後以加速度追向目標。
     散開點就是貝茲的控制點，因此整段是一條連續的弧，沒有「先停再彈出去」的折點。 */
  var BARRAGE_EASE_LINEAR = 0.35;   // 進度曲線裡線性項的比重（其餘為二次項）
  function spawnBarrageMissile(targetId, spec, side, lane, delaySec, travelMs) {
    var theme = themeOf(spec);
    var origin = playerMuzzle();
    var rear = (S.player && S.player.facing < 0) ? 1 : -1;
    var start = {
      x: origin.x + rear * 14 + side * (10 + lane * 8),
      y: origin.y + 8 + lane * 7
    };
    var turn = {
      x: start.x + rear * (34 + lane * 10) + side * (48 + lane * 18),
      y: start.y - 16 - lane * 8
    };
    var node = new PIXI.Container();
    var core = projectileCore(spec, theme);
    var isKnifeBounce = spec.variant === 'knife-bounce';
    var glow = new PIXI.Sprite(glowTexture());
    glow.anchor.set(0.5);
    glow.tint = isKnifeBounce ? 0xff3850
      : (parseInt(String(theme.glow).replace('#', '0x')) || 0xffffff);
    glow.alpha = isKnifeBounce ? 0.15 : 0.75;
    glow.scale.set(0.72);
    glow.blendMode = 'add';
    node.addChild(glow); node.addChild(core);
    node.x = start.x; node.y = start.y;
    attachAirFx(node);

    var dur = Math.max(0.42 / projectileSpeedMultiplier(),
      projectileTravelMs(travelMs, spec.dur ? spec.dur * 1000 : 360) / 1000);
    var t = -(delaySec || 0), trailAcc = 0, facing = NaN, aim = null;
    addFx({
      node: node,
      update: function (dt) {
        t += dt;
        if (t < 0) { node.visible = false; return true; }
        node.visible = true;
        var k = Math.min(1, t / dur);
        var targetNow = posOf(targetId);
        var targetAim = projectileAimStep(aim,
          projectileTargetPoint(targetId, Math.max(0, dur - t)), dt);
        aim = targetAim;
        /* 一條二次貝茲走完「向後散開 → 過彎 → 追向目標」。
           原本是兩段各自補間、在 turn 點接起來：兩段的緩動都在接點收斂到零速度，
           光球會在過彎處停一下再彈出去——那個停頓就是不平滑的轉彎（AI_RULES 8.3.1）。
           進度曲線用線性與二次的混合：起步不是零速度（不會在出手處呆住），
           後段仍然加速衝向目標。 */
        var q = k * (BARRAGE_EASE_LINEAR + (1 - BARRAGE_EASE_LINEAR) * k);
        var x = curveAt(start.x, turn.x, targetAim.x, q);
        var y = curveAt(start.y, turn.y, targetAim.y, q);
        node.x = x; node.y = y;
        var wantFacing = curveHeading(start.x, start.y, turn, targetAim.x, targetAim.y, q);
        facing = isFinite(facing)
          ? fieldApproachAngle(facing, wantFacing, dt, PROJECTILE_FACING_TAU_SEC)
          : wantFacing;
        node.rotation = facing;
        trailAcc += dt;
        if (trailAcc > Math.max(0.035, trailIntervalSec()) && !REDUCED_MOTION) {
          trailAcc = 0;
          spawnTrailDot(x, y, theme);
        }
        if (k >= 1 || projectileNearTarget(x, y, targetId)) {
          var hit = targetNow;
          spawnImpact(hit.x, hit.y, spec, false);
          hitReact(targetId, spec.elem, false);
          return false;
        }
        return true;
      }
    }, 1);
  }

  function spawnTrailDot(x, y, theme) {
    var g = new PIXI.Sprite(dotTexture());
    var base = 2.2 / DOT_TEX_RADIUS;    // 原本是半徑 2.2 的實心圓，換算成貼圖縮放
    g.anchor.set(0.5);
    g.scale.set(base);
    g.tint = cssColorToInt(theme.c2, 0xffffff);
    g.x = x; g.y = y;
    g.alpha = 0.7;
    g.blendMode = 'add';
    attachAirFx(g);
    var t = 0;
    addFx({
      node: g,
      update: function (dt) {
        t += dt;
        g.alpha = 0.7 * (1 - t / 0.28);
        g.scale.set(base * (1 - t / 0.4));
        return t < 0.28;
      }
    }, 0);
  }

  /* 命中爆點：環 + 粒子 */
  function spawnImpact(x, y, spec, strong, targetGuard) {
    if (targetGuard && !targetGuard()) return;
    var fireExplosion = spec.variant === 'fire-explosion';
    var theme = fireExplosion
      ? { c1: '#c51e0d', c2: '#ffd447', glow: '#ff3b0a' } : themeOf(spec);
    var visualStrong = strong || fireExplosion;
    var t = 0, dur = fireExplosion ? 0.62 : (visualStrong ? 0.4 : 0.26);
    var maxR = spec.variant === 'heaven-tribulation-impact' && spec.area && spec.area.r > 0
      ? spec.area.r : (fireExplosion ? 30 : (visualStrong ? 15 : 8.5));
    var impactGroup = new PIXI.Container();
    impactGroup.__impactGroup = true;
    impactGroup.position.set(x, groundToScreenY(y));
    impactGroup.scale.y = GROUND_Y_SCALE;
    impactGroup.zIndex = groundToScreenY(y) + 46;
    S.layers.entity.addChild(impactGroup);
    /* 逐幀 clear()＋stroke() 換成貼圖縮放，理由見 ringTexture()。 */
    var ring = new PIXI.Sprite(ringTexture());
    ring.anchor.set(0.5);
    /* ⚠️ 起始尺寸一定要在這裡就設好，不能只寫在 update() 裡。
       特效主迴圈是反向走訪 S.fx（見 tick 的特效段），而投射物命中的爆點是在
       **另一個特效的 update 裡**生出來的（spawnProjectile 的 onArrive）：新的 fx
       push 到陣列尾端時，反向迴圈早就走過那個索引，這一幀保證不會被 update；
       PIXI 的 render 又排在 ticker 的低優先級（跑在 update 之後）。
       少了這一行，命中的第一幀就會把整張 128px 環形貼圖原尺寸畫出去——
       飛刀彈射一次幾十跳，畫面上等於常駐一堆大圈，而且怎麼調 maxR 都沒用。 */
    ring.scale.set(1.3 / RING_TEX_RADIUS);
    ring.tint = cssColorToInt(theme.c1, 0xffffff);
    ring.x = 0; ring.y = 0;
    impactGroup.addChild(ring);
    if (!addFx({
      node: ring,
      update: function (dt) {
        if (targetGuard && !targetGuard()) return false;
        t += dt;
        var k = Math.min(1, t / dur);
        ring.scale.set((1.3 + maxR * k) / RING_TEX_RADIUS);
        ring.alpha = 1 - k;
        return t < dur;
      }
    }, 1)) return;
    spawnParticles(x, y, fireExplosion ? 22 : (strong ? 12 : 6), theme,
      fireExplosion ? 1.35 : (strong ? 0.9 : 0.55), fireExplosion ? 1.45 : 1, targetGuard, impactGroup);
    if (strong) addShake(5, spec);
  }

  /* 斬擊弧線 ——「這支不用改成 Sprite」，已量過（scratch/_perf_bench3.html）
     它和命中環一樣是逐幀 clear() 重繪，而且更貴（兩段 arc stroke），普攻頻率也高，
     直覺會把它當成下一個熱點。實測不是：

       每秒 10／40／80 發   中位 0.20／0.30／0.50 ms，360 幀中超標 0／0／1
       多目標技能一次 40 道 中位 0.80 ms，超標 2／360
       （對照：飛刀彈射的特效層 中位 2.20 ms，超標 14／360）

     原因是逐幀重繪的成本取決於**同時存在幾個**，不是產生頻率。弧線只活
     0.24 秒，速率再高同時數也只到 3～20；彈射鏈當初是幾十個環外加幾百顆
     粒子擠在同一批幀裡，那才是問題。改成旋轉貼圖確實能壓到 0.00 ms，
     但真實速率下省的量在雜訊裡，而且要重畫視覺——不值得冒第二次
     「特效走樣」的風險。spawnPillar 同理（中位 0.20 ms，超標 0～1／360）。

     什麼時候要回來看：如果之後有技能讓弧線同時存在數十個且持續（不是瞬間
     爆發），再跑一次 bench3 重新判斷。 */
  function spawnSlash(x, y, spec, big, rotation) {
    var theme = themeOf(spec);
    var g = new PIXI.Graphics();
    g.x = x; g.y = y;
    g.rotation = typeof rotation === 'number' ? rotation : (-0.5 + Math.random());
    S.layers.fx.addChild(g);
    var t = 0, dur = 0.24, R = big ? 54 : 36;
    addFx({
      node: g,
      update: function (dt) {
        t += dt;
        var k = Math.min(1, t / dur);
        var sweep = -Math.PI * 0.7 + k * Math.PI * 1.1;
        g.clear();
        g.arc(0, 0, R, sweep - 0.9, sweep, false)
          .stroke({ color: theme.c1, width: 7 * (1 - k * 0.6), alpha: 1 - k, cap: 'round' });
        g.arc(0, 0, R * 0.8, sweep - 0.7, sweep, false)
          .stroke({ color: '#ffffff', width: 3 * (1 - k), alpha: 0.8 * (1 - k), cap: 'round' });
        return t < dur;
      }
    }, 1);
  }

  /* 新版技能直線刀光：固定 70 個系統距離單位（7 米），從玩家向目標方向貫穿。
     angleOffset 用於終極突刺的左右 30 度刀線，以及迴身斬的 180 度後斬。 */
  /* 迴旋斬的既有大型弧斬；可選擇沿指定方向飛出，敵人位置只畫普通命中反應。 */
  function spawnCleaveArc(x, y, spec, rotation, delaySec, travel) {
    var theme = themeOf(spec);
    var g = new PIXI.Graphics();
    g.x = x; g.y = y;
    g.rotation = typeof rotation === 'number' ? rotation : 0;
    if (travel && travel.length > 0) attachAirFx(g); else S.layers.fx.addChild(g);
    // 與 DOM 版同步：大型斬擊弧光半徑縮為原值 1/3；一般 spawnImpact 不受影響。
    var rangeScale = Number(spec && spec.rangeScale) > 0 ? Number(spec.rangeScale) : 1;
    var t = -(delaySec || 0), dur = Math.max(0.38, spec.dur || 0.5), R = 86 / 3 * rangeScale;
    var travelAngle = travel && typeof travel.angle === 'number' ? travel.angle : 0;
    var travelDistance = travel && Number(travel.length) > 0 ? Math.max(48, Number(travel.length)) : 0;
    addFx({
      node: g,
      update: function (dt) {
        t += dt;
        g.visible = t >= 0;
        if (t < 0) return true;
        var k = Math.min(1, t / dur);
        if (travelDistance > 0) {
          var eased = k * k * (3 - 2 * k);
          g.x = x + Math.cos(travelAngle) * travelDistance * eased;
          g.y = y + Math.sin(travelAngle) * travelDistance * eased;
        }
        var head = -0.92 + k * 1.95;
        var fade = k > 0.68 ? 1 - (k - 0.68) / 0.32 : 1;
        g.clear();
        g.arc(0, 0, R, head - 1.15, head, false)
          .stroke({ color: theme.c1, width: 14.3 / 3 * rangeScale * fade, alpha: 0.95 * fade, cap: 'round' });
        g.arc(0, 0, R * 0.82, head - 0.95, head, false)
          .stroke({ color: theme.c2, width: 5.2 / 3 * rangeScale * fade, alpha: fade, cap: 'round' });
        return t < dur;
      }
    }, 1);
  }

  /* 迴身四方斬的單一道路：以 60 度扇形由中心向外飛出，半徑同步成長並以 45 度／秒旋轉。
     directionRanges 由模擬層傳入，確保畫面終點與實際傷害範圍相同。 */
  function spawnCleaveSector(x, y, spec, rotation, delaySec, travel, sectorAngleDeg) {
    var theme = themeOf(spec);
    var g = new PIXI.Graphics();
    g.x = x; g.y = y;
    var baseRotation = typeof rotation === 'number' ? rotation : 0;
    g.rotation = baseRotation;
    S.layers.fx.addChild(g);
    var maxRadius = Math.max(48, Number(travel && travel.length) || Number(spec && spec.lineLength) || 120);
    var travelAngle = travel && typeof travel.angle === 'number' ? travel.angle : g.rotation;
    var halfSector = Number(sectorAngleDeg) > 0
      ? Math.min(180, Number(sectorAngleDeg)) * Math.PI / 360 : Math.PI / 6;
    var rotationSpeed = Math.PI / 4;
    var t = -(delaySec || 0), dur = Math.max(0.38, spec.dur || 0.5);
    addFx({
      node: g,
      update: function (dt) {
        t += dt;
        g.visible = t >= 0;
        if (t < 0) return true;
        var k = Math.min(1, t / dur);
        var eased = k * k * (3 - 2 * k);
        var radius = maxRadius * (0.08 + eased * 0.87);
        var shift = maxRadius * 0.05 * eased;
        g.x = x + Math.cos(travelAngle) * shift;
        g.y = y + Math.sin(travelAngle) * shift;
        g.rotation = baseRotation + rotationSpeed * t;
        var fade = k > 0.76 ? 1 - (k - 0.76) / 0.24 : Math.min(1, k / 0.08);
        g.clear();
        g.moveTo(0, 0)
          .lineTo(Math.cos(-halfSector) * radius, Math.sin(-halfSector) * radius)
          .arc(0, 0, radius, -halfSector, halfSector, false)
          .lineTo(0, 0).closePath()
          .fill({ color: theme.c1, alpha: 0.2 * fade });
        g.arc(0, 0, radius, -halfSector, halfSector, false)
          .stroke({ color: theme.c1, width: Math.max(2, maxRadius * 0.025) * fade,
            alpha: 0.95 * fade, cap: 'round' });
        g.moveTo(0, 0).lineTo(Math.cos(-halfSector) * radius, Math.sin(-halfSector) * radius)
          .moveTo(0, 0).lineTo(Math.cos(halfSector) * radius, Math.sin(halfSector) * radius)
          .stroke({ color: theme.c2, width: Math.max(1, maxRadius * 0.012) * fade,
            alpha: 0.9 * fade, cap: 'round' });
        return t < dur;
      }
    }, 1);
  }

  /* 疾風斬：單一道以玩家為中心的前方 180 度掃擊；目標只產生受擊反饋。 */
  function spawnGaleSweep(spec, targets, baseDelay) {
    var from = playerMuzzle();
    var angle = (targets && targets.length)
      ? (function () { var p = posOf(targets[0]); return Math.atan2(p.y - from.y, p.x - from.x); })()
      : ((S.player && S.player.facing < 0) ? Math.PI : 0);
    var radius = Math.max(48, Number(spec.lineLength) || 120);
    spawnCleaveSector(from.x, from.y, spec, angle, (baseDelay || 0) / 1000,
      { angle: angle, length: radius }, 180);
    (targets || []).forEach(function (id, ti) {
      setTimeout(function () {
        if (fxGate(spec)) return;
        hitReact(id, spec.elem, false);
      }, Math.max(0, baseDelay || 0) + 120);
    });
  }

  function spawnThrustLine(targetId, spec, angleOffset, delaySec, length, laneOffset, angleOverride, isFinal) {
    var theme = themeOf(spec);
    var from = playerMuzzle();
    var to = posOf(targetId);
    var dx = to.x - from.x, dy = to.y - from.y;
    var angle = typeof angleOverride === 'number' ? angleOverride : Math.atan2(dy, dx) + (angleOffset || 0);
    var lineLength = Math.max(48, Number(spec.lineLength) || Number(length) || 70);
    var side = angle + Math.PI / 2;
    var offset = Number(laneOffset) || 0;
    var startX = from.x + Math.cos(side) * offset;
    var startY = from.y + Math.sin(side) * offset;

    /* 正式突刺素材：以圖片的長軸作為飛行軸，並沿路徑從短到長展開。
       圖片載入失敗時才走下方 Graphics 退化畫法，避免整個戰鬥 VFX 消失。 */
    if (S.thrustLanceTex) {
      var bodyLength = isFinal ? lineLength : Math.min(96, Math.max(42, lineLength * 0.34));
      var flightDistance = Math.max(0, lineLength - bodyLength);
      var group = new PIXI.Container();
      group.x = startX; group.y = startY;
      group.rotation = angle - Math.PI / 2;
      var sprite = new PIXI.Sprite(S.thrustLanceTex);
      sprite.anchor.set(0.5, 0);
      sprite.blendMode = 'add';
      var revealMask = new PIXI.Graphics();
      group.addChild(sprite);
      group.addChild(revealMask);
      sprite.mask = revealMask;
      attachAirFx(group);
      var st = -(delaySec || 0), sd = isFinal
        ? Math.max(0.24, spec.dur || 0.3)
        : Math.max(0.16, Math.min(0.22, (spec.dur || 0.3) * 0.75));
      var texW = Math.max(1, S.thrustLanceTex.width || 1024);
      var texH = Math.max(1, S.thrustLanceTex.height || 1536);
      var imageWidth = Math.max(28, Number(spec.lineWidth) || 36);
      addFx({
        node: group,
        update: function (dt) {
          st += dt;
          group.visible = st >= 0;
          if (st < 0) return true;
          var k = Math.min(1, st / sd);
          var reveal = isFinal ? (k < 0.4 ? k / 0.4 : 1) : 1;
          var fade = isFinal
            ? (k > 0.8 ? 1 - (k - 0.8) / 0.2 : 1)
            : (k > 0.76 ? 1 - (k - 0.76) / 0.24 : 1);
          var travel = isFinal ? 0 : flightDistance * Math.min(1, k / 0.76);
          group.x = startX + Math.cos(angle) * travel;
          group.y = startY + Math.sin(angle) * travel;
          sprite.scale.set(imageWidth / texW, bodyLength / texH);
          sprite.alpha = fade;
          revealMask.clear();
          revealMask.rect(-imageWidth / 2, 0, imageWidth, bodyLength * reveal).fill(0xffffff);
          return st < sd;
        }
      }, 1);
      return;
    }
    var fallbackBodyLength = isFinal ? lineLength : Math.min(96, Math.max(42, lineLength * 0.34));
    var fallbackFlightDistance = Math.max(0, lineLength - fallbackBodyLength);
    var g = new PIXI.Graphics();
    g.x = startX; g.y = startY; g.rotation = angle;
    attachAirFx(g);
    var t = -(delaySec || 0), dur = isFinal
      ? Math.max(0.24, spec.dur || 0.3)
      : Math.max(0.16, Math.min(0.22, (spec.dur || 0.3) * 0.75));
    addFx({
      node: g,
      update: function (dt) {
        t += dt;
        if (t < 0) return true;
        var k = Math.min(1, t / dur);
        var fade = isFinal
          ? (k > 0.8 ? 1 - (k - 0.8) / 0.2 : 1)
          : (k > 0.76 ? 1 - (k - 0.76) / 0.24 : 1);
        var travel = isFinal ? 0 : fallbackFlightDistance * Math.min(1, k / 0.76);
        g.x = startX + Math.cos(angle) * travel;
        g.y = startY + Math.sin(angle) * travel;
        var tip = fallbackBodyLength;
        var centerX = tip * 0.5;
        var shoulderX = tip * 0.32;
        var half = Math.min(15, Math.max(5, tip * 0.22));
        g.clear();
        g.moveTo(0, 0).lineTo(tip, 0)
          .stroke({ color: 0xd8943b, width: 26 * fade, alpha: 0.2 * fade, cap: 'round' });
        g.poly([
          0, 0, shoulderX, -half * 0.45, centerX, -half,
          centerX + tip * 0.12, -half * 0.42, tip, 0,
          centerX + tip * 0.12, half * 0.42, centerX, half,
          shoulderX, half * 0.45
        ]).fill({ color: 0xa86d2d, alpha: 0.88 * fade });
        g.poly([
          0, 0, shoulderX, -half * 0.2, centerX, -half * 0.42,
          centerX + tip * 0.08, -half * 0.16, tip, 0,
          centerX + tip * 0.08, half * 0.16, centerX, half * 0.42,
          shoulderX, half * 0.2
        ]).fill({ color: 0xe1aa54, alpha: 0.9 * fade });
        g.moveTo(0, 0).lineTo(tip, 0)
          .stroke({ color: 0xfff8df, width: 4.5 * fade, alpha: 0.95 * fade, cap: 'round' });
        g.moveTo(0, 0).lineTo(tip, 0)
          .stroke({ color: theme.c2, width: 1.5 * fade, alpha: fade, cap: 'round' });
        g.moveTo(shoulderX, -half * 0.45).lineTo(centerX, -half)
          .lineTo(centerX + tip * 0.12, -half * 0.42)
          .stroke({ color: 0xf3c875, width: 1.2 * fade, alpha: 0.9 * fade, cap: 'round' });
        g.moveTo(shoulderX, half * 0.45).lineTo(centerX, half)
          .lineTo(centerX + tip * 0.12, half * 0.42)
          .stroke({ color: 0x6b421e, width: 1.2 * fade, alpha: 0.85 * fade, cap: 'round' });
        return t < dur;
      }
    }, 1);
  }

  /* 光束 */
  function spawnBeam(targetId, spec) {
    var theme = themeOf(spec);
    var from = playerMuzzle();
    var g = new PIXI.Graphics();
    S.layers.fx.addChild(g);
    var t = 0, dur = Math.max(0.3, (spec.dur || 0.45));
    addFx({
      node: g,
      update: function (dt) {
        t += dt;
        var k = Math.min(1, t / dur);
        var to = posOf(targetId);
        var alpha = k < 0.2 ? k / 0.2 : (1 - (k - 0.2) / 0.8);
        g.__sortY = to.y;
        var w = 10 * (1 - k * 0.5);
        g.clear();
        g.moveTo(from.x, from.y).lineTo(to.x, to.y)
          .stroke({ color: theme.c1, width: w, alpha: alpha * 0.9, cap: 'round' });
        g.moveTo(from.x, from.y).lineTo(to.x, to.y)
          .stroke({ color: '#ffffff', width: Math.max(1, w * 0.4), alpha: alpha, cap: 'round' });
        return t < dur;
      }
    }, 1);
  }

  /* 閃電折線（連鎖/天雷/巨型紫雷） */
  function boltPath(g, x0, y0, x1, y1, theme, alpha, isMega, isPurple) {
    var seg = isMega || isPurple ? 8 : 6;
    var pts = [[x0, y0]];
    var dx = x1 - x0, dy = y1 - y0;
    var dist = Math.sqrt(dx * dx + dy * dy) || 1;
    var nx = -dy / dist, ny = dx / dist;
    var maxJitter = Math.min(36, dist * 0.28);

    for (var i = 1; i < seg; i++) {
      var k = i / seg;
      var jitter = (Math.random() * 2 - 1) * maxJitter;
      pts.push([
        lerp(x0, x1, k) + nx * jitter,
        lerp(y0, y1, k) + ny * jitter
      ]);
    }
    pts.push([x1, y1]);

    var c1 = isPurple ? 0xc084fc : (parseInt(String(theme.c1).replace('#', '0x')) || 0xffd93d);
    var cGlow = isPurple ? 0x9333ea : (parseInt(String(theme.glow).replace('#', '0x')) || 0xffb703);
    var cCore = isPurple ? 0xfdf4ff : 0xffffff;

    var last = pts.length - 1;
    // 1. 外層光暈
    for (i = 0; i < last; i++) {
      var q = i / last;
      var outerWidth = isPurple ? (22 - 13 * q) : (isMega ? (18 - 12 * q) : (13 - 10.5 * q));
      g.moveTo(pts[i][0], pts[i][1]).lineTo(pts[i + 1][0], pts[i + 1][1])
        .stroke({ color: cGlow, width: Math.max(3, outerWidth * 1.3), alpha: alpha * 0.6, cap: 'round', join: 'round' });
    }
    // 2. 中層主色電漿
    for (i = 0; i < last; i++) {
      var q2 = i / last;
      var midWidth = isPurple ? (14 - 9 * q2) : (isMega ? (11 - 7 * q2) : (7 - 4.5 * q2));
      g.moveTo(pts[i][0], pts[i][1]).lineTo(pts[i + 1][0], pts[i + 1][1])
        .stroke({ color: c1, width: Math.max(1.8, midWidth), alpha: alpha * 0.95, cap: 'round', join: 'round' });
    }
    // 3. 內層極致白芯
    for (i = 0; i < last; i++) {
      var coreQ = i / last;
      var coreWidth = isPurple ? (5.5 - 3.2 * coreQ) : (isMega ? (4.8 - 3 * coreQ) : (3 - 2 * coreQ));
      g.moveTo(pts[i][0], pts[i][1]).lineTo(pts[i + 1][0], pts[i + 1][1])
        .stroke({ color: cCore, width: Math.max(0.8, coreWidth), alpha: alpha, cap: 'round', join: 'round' });
    }

    // 4. 分叉電弧（針對 mega 或 purple）
    if ((isMega || isPurple) && pts.length > 4) {
      var bIdx = 2;
      var sp = pts[bIdx];
      var bp1 = [sp[0] + nx * 24 + (Math.random() * 8 - 4), sp[1] + ny * 24 + 14];
      var bp2 = [bp1[0] + nx * 16, bp1[1] + 18];
      g.moveTo(sp[0], sp[1]).lineTo(bp1[0], bp1[1]).lineTo(bp2[0], bp2[1])
        .stroke({ color: c1, width: 2.2, alpha: alpha * 0.85, cap: 'round' });
    }
  }

  function resolvePos(p) {
    if (p && typeof p.x === 'number' && typeof p.y === 'number') return p;
    return posOf(p);
  }

  function spawnBolt(fromPtOrId, targetPtOrId, spec, delaySec, isMega, isPurple) {
    if (typeof targetPtOrId === 'string' && isTargetBoundThunderVfx(spec) &&
        !vfxTargetLiveForSpec(spec, targetPtOrId)) return;
    isPurple = !!isPurple || !!(spec && spec.variant === 'thunder-strike');
    var theme = themeOf(spec);
    var g = new PIXI.Graphics();
    S.layers.fx.addChild(g);
    var t = -(delaySec || 0), dur = isPurple ? 0.4 : (isMega ? 0.36 : 0.32), redraws = 0;
    addFx({
      node: g,
      update: function (dt) {
        if (typeof targetPtOrId === 'string' && !vfxTargetLiveForSpec(spec, targetPtOrId)) return false;
        t += dt;
        if (t < 0) return true;
        var to = resolvePos(targetPtOrId);
        g.__sortY = to.y;
        var from = fromPtOrId ? resolvePos(fromPtOrId) : { x: to.x + (Math.random() * 40 - 20), y: to.y - S.H * 0.65 };
        redraws += dt;
        if (redraws > 0.03 || g._empty !== false) {
          g._empty = false;
          redraws = 0;
          g.clear();
          boltPath(g, from.x, from.y, to.x, to.y, theme, Math.max(0, 1 - t / dur), !!isMega, !!isPurple);
        }
        if (t >= dur * 0.25 && !g._hit) {
          g._hit = true;
          if (spec.hit !== false) {
            spawnImpact(to.x, to.y, spec, !!(isMega || isPurple), function () {
              return typeof targetPtOrId !== 'string' || vfxTargetLiveForSpec(spec, targetPtOrId);
            });
            if (typeof targetPtOrId === 'string') {
              hitReact(targetPtOrId, spec.elem || 'lightning', !!(isMega || isPurple));
            }
            if (isMega || isPurple) {
              addShake(isPurple ? 5 : 3, spec);
            }
          }
        }
        return t < dur;
      }
    }, 1);
  }

  /* 巨型紫色電雷 ＆ 紫色雷印法陣（電紋刻印） */
  function spawnPurpleThunder(targetId, spec, delaySec) {
    var purpleSpec = Object.assign({}, spec, { elem: 'lightning', variant: 'purple-thunder', color: '#c084fc' });
    var theme = { c1: '#c084fc', c2: '#fdf4ff', glow: '#9333ea' };
    var to = posOf(targetId);
    var from = { x: to.x + (Math.random() * 30 - 15), y: to.y - S.H * 0.7 };

    // 1. 巨型紫雷劈下
    spawnBolt(from, targetId, purpleSpec, delaySec, true, true);

    // 2. 紫色雷印法陣（旋轉與收縮烙印）
    var g = new PIXI.Graphics();
    g.x = to.x; g.y = to.y;
    S.layers.fx.addChild(g);
    var t = -(delaySec || 0), dur = 0.65;
    addFx({
      node: g,
      update: function (dt) {
        t += dt;
        if (t < 0) return true;
        var curTo = posOf(targetId);
        g.x = curTo.x; g.y = curTo.y;
        var k = Math.min(1, t / dur);
        var scale = k < 0.2 ? (0.8 + k / 0.2 * 0.4) : (1.2 * (1 - (k - 0.2) / 0.8 * 0.7));
        var alpha = k < 0.15 ? k / 0.15 : (1 - (k - 0.15) / 0.85);
        g.clear();
        g.rotation = t * 6;
        // 外圈雷印
        g.circle(0, 0, 28 * scale)
          .stroke({ color: 0xc084fc, width: 2, alpha: alpha * 0.9 });
        // 內圈符文四芒星
        var r = 16 * scale;
        g.moveTo(-r, 0).lineTo(r, 0).moveTo(0, -r).lineTo(0, r)
          .stroke({ color: 0xfdf4ff, width: 2.5, alpha: alpha });
        g.circle(0, 0, 6 * scale)
          .fill({ color: 0x9333ea, alpha: alpha * 0.7 });
        return t < dur;
      }
    }, 1);
  }

  /* 領域（aura）：覆蓋棋盤格範圍，持續 dur 秒 */
  function spawnAura(rect, spec) {
    /* 泛用 aura 的綠色矩形不是任何風系技能的合法外觀。
       追蹤風刃由 spawnIceField 畫半月刃；其他風系技能由各自的專用畫法處理。
       即使遇到未知／延遲 variant，也不能退回這條方框 fallback。 */
    if (!rect || (spec && spec.elem === 'wind')) return;
    var theme = themeOf(spec);
    var node = new PIXI.Container();
    var g = new PIXI.Graphics();
    node.addChild(g);
    S.layers.zone.addChild(node);
    /* 顯示時間刻意不吃技能的實際持續時間：長效領域會讓這塊半透明方框在畫面上
       留很久，看起來就像沒清乾淨的殘留物。收尾再淡出，不要直接消失。 */
    var t = 0, dur = Math.min(FX_AURA_MAX_SEC, Math.max(1, spec.dur || 4));
    var partAcc = 0;
    addFx({
      node: node,
      update: function (dt) {
        t += dt;
        var fade = t > dur - 0.5 ? Math.max(0, (dur - t) / 0.5) : 1;
        var pulse = (0.16 + Math.sin(t * 3.2) * 0.05) * fade;
        g.clear();
        g.roundRect(rect.x + 3, rect.y + 3, rect.w - 6, rect.h - 6, 10)
          .fill({ color: theme.c2, alpha: pulse })
          .stroke({ color: theme.c1, width: 2, alpha: (0.5 + Math.sin(t * 3.2) * 0.2) * fade });
        partAcc += dt;
        if (partAcc > 0.3 && !REDUCED_MOTION && fade > 0.5) {
          partAcc = 0;
          spawnRiser(rect.x + Math.random() * rect.w, rect.y + rect.h * (0.4 + Math.random() * 0.6), theme, spec.glyph);
        }
        return t < dur;
      }
    }, 2, dur * 1000 + 500);
  }
  /* 火狩（新版技能【火狩】）：釘在玩家身上、持續旋轉的環繞體。
     模擬層送來的 area 帶 r（環繞半徑）／orbR（單團體積半徑）／orbs（團數）／spin（方向）／
     spinRate（弧度／秒），畫面旋轉速度必須沿用模擬層的實際角速度；舊事件沒有 spinRate
     時退回每秒 1 圈，避免快取中的舊事件完全失效。
     顯示層必須沿用同一組數字——這就是模擬層實際判定接觸的圓，畫小了玩家會覺得
     「明明沒碰到卻扣血」。圓心不取 area 的 x／y 而是逐幀讀玩家目前座標：
     火狩本來就跟著玩家跑，用施放當下的座標會整團留在原地。
     同一道（半徑＋方向相同）只保留一個節點：【再生】延長持續時間時模擬層會補送
     同一道的事件，沒有這層合併就會愈疊愈多團。 */
  var FX_ORBIT_MAX_SEC = 12;       // 環繞體的顯示上限（秒）；【再生】可延長，但不無限延長
  var _fireHuntRings = Object.create(null);
  function spawnFireHunt(spec) {
    var a = spec && spec.area;
    if (!a || !isFinite(a.r)) return;
    var detailed = Array.isArray(a.members) && typeof VFXRuntime !== 'undefined';
    var ringR = Math.max(6, Number(a.r) || 0);
    var orbR = Math.max(3, Number(a.orbR) || 0);
    var orbs = Math.max(1, Math.min(12, Math.floor(Number(a.orbs) || 1)));
    var ccw = Number(a.spin) < 0;
    /* 超神【無限星環】／【烈陽星環】的兩組語意參數（模擬層 sgOrbitEmitVfx 送來）。
       沒有這幾條時全部退化成 0／1，畫法與改造前完全相同。 */
    var growPx = Math.max(0, Number(a.grow) || 0);          // 環半徑每秒外擴多少 px
    var growMax = Math.max(0, Number(a.growMax) || 0);      // 外擴上限（0＝不設限）
    var isSpiral = Number(a.spiral) > 0;                    // 每一團各自從圓心往外長
    var spiralLag = Math.max(0, Number(a.spiralLag) || 0);  // 相鄰兩團的出生間隔（秒）
    var orbGrowTo = Math.max(1, Number(a.orbGrowTo) || 1);  // 火狩體積最多長到幾倍
    var orbGrowSec = Math.max(0.1, Number(a.orbGrowSec) || 1);
    /* 圈距隨體積一起拉開（模擬層 sgOrbitStep 的同一條曲線）：這一道環的半徑
       在 rGrowSec 秒內線性長到 rGrowTo 倍。最內圈恆為 1＝不動。 */
    var rGrowTo = Math.max(1, Number(a.rGrowTo) || 1);
    var rGrowSec = Math.max(0.1, Number(a.rGrowSec) || orbGrowSec);
    var dur = Math.min(FX_ORBIT_MAX_SEC, Math.max(0.5, spec.dur || 4));
    /* 合併鍵要含變體與屬性：火狩與環體電球可能同時存在且半徑相同，
       只用「半徑＋方向」當鍵會讓後來的那一道被誤認成同一道而整組不畫。 */
    var key = (spec.variant || 'firehunt') + ':' + (spec.elem || '') + ':' +
      Math.round(ringR) + ':' + (ccw ? 'ccw' : 'cw');
    if (detailed && a.id) key = String(a.id);
    var ring = _fireHuntRings[key];
    if (detailed && !a.members.length) {
      if (ring) { ring.orbs = 0; ring.dur = ring.t; }
      return;
    }
    if (ring && !ring.done && ring.fx && !ring.fx.dead) {
      ring.dur = detailed ? ring.t + dur : Math.min(FX_ORBIT_MAX_SEC, Math.max(ring.dur, ring.t + dur));
      ring.orbs = detailed ? a.members.length : orbs;
      ring.area = a;
      return;
    }

    var theme = themeOf(spec);
    var spinRate = Number(a.spinRate);
    var spin = isFinite(spinRate) && Math.abs(spinRate) > 1e-6
      ? spinRate : (ccw ? -1 : 1) * Math.PI * 2;
    var node = new PIXI.Container();
    S.layers.fx.addChild(node);
    var g = new PIXI.Graphics();
    node.addChild(g);
    var initialAge = detailed ? Math.max(0, Number(a.orbitAge) || 0) : 0;
    ring = { t: initialAge, dur: initialAge + dur, orbs: detailed ? a.members.length : orbs, area: a, done: false, fx: null };
    _fireHuntRings[key] = ring;
    var partAcc = 0;
    var ringFx = addFx({
      node: node,
      update: function (dt) {
        ring.t += dt;
        var p = playerPos();
        node.x = p.x; node.y = p.y - 12;      // 略高於腳底，對齊角色貼圖的視覺中心
        var fade = ring.t > ring.dur - 0.4 ? Math.max(0, (ring.dur - ring.t) / 0.4) : 1;
        var base = spin * ring.t;
        /* 體積成長（烈陽星環）：與模擬層同一條曲線——出生後 orbGrowSec 秒內線性長到 orbGrowTo 倍。 */
        var curOrbR = orbGrowTo > 1
          ? orbR * (1 + (orbGrowTo - 1) * Math.max(0, Math.min(1, ring.t / orbGrowSec)))
          : orbR;
        /* 環半徑成長：整環一起長（虛空斬）時提前算好；螺旋則每一團各自算。 */
        var capR = growMax > 0 ? growMax : Infinity;
        /* 圈距成長：與模擬層同一條曲線（線性、只認出生後經過多久、到 rGrowSec 就停）。 */
        var ringRNow = rGrowTo > 1
          ? ringR * (1 + (rGrowTo - 1) * Math.max(0, Math.min(1, ring.t / rGrowSec)))
          : ringR;
        var wholeR = growPx > 0 && !isSpiral ? Math.min(capR, ringRNow + growPx * ring.t) : ringRNow;
        g.clear();
        g.circle(0, 0, wholeR).stroke({ color: theme.c1, width: 1.5, alpha: 0.18 * fade });
        for (var i = 0; i < ring.orbs; i++) {
          /* 螺旋：第 i 團晚 i×spiralLag 秒才出生，因此它的半徑短了那一段時間的成長量——
             一整組畫出來就是一條從圓心往外長的螺旋，而不是同心圓。 */
          var orbT = isSpiral ? Math.max(0, ring.t - i * spiralLag) : ring.t;
          var rNow = isSpiral ? Math.min(capR, ringRNow + growPx * orbT) : wholeR;
          var ang = base + Math.PI * 2 * i / ring.orbs;
          var memberPose = detailed ? VFXRuntime.sampleOrbitMember(ring.area, ring.t, i) : null;
          if (memberPose) { ang = memberPose.angle; rNow = memberPose.radius; curOrbR = memberPose.bodyR; }
          var isCompanion = memberPose && memberPose.companion;
          var ox = Math.cos(ang) * rNow;
          var oy = Math.sin(ang) * rNow * 0.62;  // 俯視壓扁，與棋盤的透視一致
          g.circle(ox, oy, curOrbR).fill({ color: isCompanion ? 0xed2817 : theme.c2, alpha: 0.85 * fade });
          g.circle(ox, oy, curOrbR * 0.55).fill({ color: isCompanion ? 0x63a6ff : theme.c1, alpha: 0.95 * fade });
          // 尾焰拖在行進方向的後方
          g.circle(ox - Math.cos(ang + spin * 0.08) * curOrbR * 0.8, oy - Math.sin(ang + spin * 0.08) * curOrbR * 0.5,
            curOrbR * 0.42).fill({ color: theme.glow || theme.c1, alpha: 0.4 * fade });
        }
        partAcc += dt;
        if (partAcc > 0.12 && !REDUCED_MOTION && fade > 0.5) {
          partAcc = 0;
          var sa = base + Math.PI * 2 * Math.floor(Math.random() * ring.orbs) / ring.orbs;
          var riserR = growPx > 0 ? Math.min(capR, ringRNow + growPx * ring.t) : ringRNow;
          spawnRiser(p.x + Math.cos(sa) * riserR, p.y - 12 + Math.sin(sa) * riserR * 0.62, theme, spec.glyph);
        }
        if (ring.t >= ring.dur) {
          ring.done = true;
          if (_fireHuntRings[key] === ring) delete _fireHuntRings[key];
        }
        return ring.t < ring.dur;
      }
    }, FX_PERSISTENT_AURA_PRIORITY, (FX_ORBIT_MAX_SEC + 1) * 1000);
    if (!ringFx) {
      /* 容量真的無法容納時不能留下未追蹤的 ring；否則下一次刷新會誤以為
         畫面上仍有同一道火狩，永遠不再建立節點。 */
      ring.done = true;
      if (_fireHuntRings[key] === ring) delete _fireHuntRings[key];
      return;
    }
    ring.fx = ringFx;
  }

  /* 玩家錨定的常駐領域光環（超神【火神降臨】的火焰領域、岩甲術【超重岩之術】
     【超重力場】的重力場共用）：**釘在玩家身上**、逐幀取玩家錨點，
     因此玩家移動時圈是平滑跟著走的（比照 spawnFireHunt 的環繞場域）。
     顏色走 spec.elem 的主題色，所以同一支就服務得了火與土兩種領域。
     刻意不沿用泥沼池的地面光環——那個釘在世界座標上，而事件是每秒重送一次，
     玩家一移動就會看到圈每秒「跳」一格到新位置，那正是使用者回報的現象。
     以 area.id 合併：重送只延長壽命，不再建第二個節點。 */
  var _followAuras = Object.create(null);
  var FOLLOW_AURA_MAX_SEC = 12;
  function spawnFollowAura(spec) {
    var a = spec && spec.area;
    if (!a || !isFinite(a.r) || !(Number(a.r) > 0)) return;
    var key = a.id || 'follow-aura';
    var radius = Math.max(8, Number(a.r));
    var dur = Math.min(FOLLOW_AURA_MAX_SEC, Math.max(0.5, spec.dur || 2));
    var live = _followAuras[key];
    if (live && !live.done && live.fx && !live.fx.dead) {
      live.dur = Math.min(FOLLOW_AURA_MAX_SEC, Math.max(live.dur, live.t + dur));
      live.radius = radius;                 // 半徑會隨升級改變，續期時一併更新
      return;
    }
    var theme = themeOf(spec);
    var node = new PIXI.Container();
    S.layers.fx.addChild(node);
    var g = new PIXI.Graphics();
    node.addChild(g);
    var state = { t: 0, dur: dur, radius: radius, done: false, fx: null };
    _followAuras[key] = state;
    var emberAcc = 0;
    var auraFx = addFx({
      node: node,
      update: function (dt) {
        state.t += dt;
        var p = playerPos();
        node.x = p.x; node.y = p.y - 12;    // 與環繞場域同一個視覺中心
        var fade = state.t > state.dur - 0.4 ? Math.max(0, (state.dur - state.t) / 0.4) : 1;
        var pulse = 1 + Math.sin(state.t * 3.4) * 0.04;
        var rr = state.radius * pulse;
        g.clear();
        /* 俯視壓扁 0.62：與棋盤透視、環繞場域的畫法一致。 */
        g.ellipse(0, 0, rr, rr * 0.62).fill({ color: theme.c2, alpha: 0.10 * fade });
        g.ellipse(0, 0, rr, rr * 0.62).stroke({ color: theme.c1, width: 2, alpha: 0.5 * fade });
        g.ellipse(0, 0, rr * 0.72, rr * 0.72 * 0.62)
          .stroke({ color: theme.glow || theme.c1, width: 1, alpha: 0.22 * fade });
        emberAcc += dt;
        if (emberAcc > 0.1 && !REDUCED_MOTION && fade > 0.5) {
          emberAcc = 0;
          var ea = Math.random() * Math.PI * 2;
          spawnRiser(p.x + Math.cos(ea) * rr, p.y - 12 + Math.sin(ea) * rr * 0.62, theme, spec.glyph);
        }
        if (state.t >= state.dur) {
          state.done = true;
          if (_followAuras[key] === state) delete _followAuras[key];
        }
        return state.t < state.dur;
      }
    }, FX_PERSISTENT_AURA_PRIORITY, (FOLLOW_AURA_MAX_SEC + 1) * 1000);
    if (!auraFx) {
      state.done = true;
      if (_followAuras[key] === state) delete _followAuras[key];
      return;
    }
    state.fx = auraFx;
  }

  /* 由技能狀態結束時立即撤掉玩家錨定的領域，避免死亡或 Buff 提前移除後
     仍等到原本的顯示壽命才淡出。 */
  function clearFollowAura(key) {
    var state = _followAuras[key];
    if (!state) return;
    state.done = true;
    if (state.fx) killFx(state.fx);
    if (_followAuras[key] === state) delete _followAuras[key];
  }

  /* 倒地時收掉所有玩家錨定的持續場域（領域光環、環繞場域、Preset 端的場域）。

     為什麼要由顯示層自己收：持續場域沒有「結束事件」，它們靠模擬層每個節拍
     重送同一個 id 來續命，壽命是「事件 dur × 容錯倍數」，與技能的實際剩餘時間無關。
     而玩家判死的那一刻，模擬層就把所有技能執行期狀態整批清掉了
     （js/combat.js onPlayerFieldDeath → resetSkillRT），復活倒數期間 tickField
     更是直接 return——沒有人會再續命，也不會再有任何事件。於是畫面上還在的
     那些場域全是孤兒，只能等自己的顯示壽命走完：玩家看到的就是「人已經倒了，
     岩甲的環繞石板還在繞」（使用者回報 2026-09-11）。
     模擬層那一側叫不到這裡：模擬層跑在 Worker 內，BattleRenderer 不存在於該環境。

     ⚠️ 不能只在「剛倒下」那一幀收一次：死亡前一刻送出的事件還押在 POS_BUFFER_MS
     的顯示緩衝裡，會在倒下之後才落地並重新建出節點。倒數期間每張面板都收一次，
     殘留因此最多只有一張面板的長度。 */
  function clearPlayerFields() {
    if (S.pendingVfx) S.pendingVfx = S.pendingVfx.filter(function (entry) { return entry.spec.fxKind !== 'aura'; });
    for (var auraKey in _followAuras) clearFollowAura(auraKey);
    for (var ringKey in _fireHuntRings) {
      var ring = _fireHuntRings[ringKey];
      ring.done = true;
      if (ring.fx) killFx(ring.fx);
      delete _fireHuntRings[ringKey];
    }
    if (S.vfxrt) S.vfxrt.clearFields();
  }

  /* 火牆（新版技能【無限火牆】）：沿傷害矩形長軸排列的直立火焰柱。
     模擬層送來的 area 帶 w／h／a（長、寬、朝向弧度），顯示層必須沿用同一組數字——
     傷害範圍與畫面範圍對不起來，是這類地板技能最難查的一種回報。
     同一道牆的多次傷害事件共用 vfxId，避免每一跳都疊一個矩形框。 */
  var _fireWallFx = Object.create(null);
  var FIRE_WALL_MAX_LIFE_SEC = 4.5;
  function spawnFireWall(spec) {
    var a = spec && spec.area;
    if (!a || !isFinite(a.x) || !isFinite(a.y)) return null;
    var key = a.id || [Math.round(a.x), Math.round(a.y), Math.round(a.w || 0), Math.round(a.h || 0), Math.round(a.a || 0)].join(':');
    var holdMs = Math.max(900, Number(spec.dur || 0.5) * 2400);
    var current = _fireWallFx[key];
    if (current && !current.dead && current.node && !current.node.destroyed) {
      /* 直接指派座標＝每則事件瞬移一次。火牆會跟著火龍捲樹的移動特效一起游走／
         追擊，節拍又慢（每半秒一則），瞬移在畫面上就是整道牆每半秒跳一格。
         改走與其他移動場域同一套的推算自走＋連續修正，長寬與角度一併逐幀逼近。 */
      fieldMotionAim(current, a,
        Math.max(10, Number(a.w) || current.toW), Math.max(8, Number(a.h) || current.toH));
      current.toAngle = Number(a.a) || 0;
      current.expiresAt = nowMs() + holdMs;
      return current;
    }

    var theme = themeOf(spec);
    var node = new PIXI.Container();
    var g = new PIXI.Graphics();
    node.addChild(g);
    S.layers.zone.addChild(node);
    var fx = fieldMotionInit({
      node: node, angle: Number(a.a) || 0, toAngle: Number(a.a) || 0,
      t: 0, expiresAt: nowMs() + holdMs, key: key, dead: false
    }, a, Math.max(10, Number(a.w) || 10), Math.max(8, Number(a.h) || 8));
    _fireWallFx[key] = fx;
    var particleAt = 0;

    addFx({
      node: node,
      update: function (dt) {
        fx.t += dt;
        fieldMotionStep(fx, dt);
        fx.angle = fieldApproachAngle(fx.angle, fx.toAngle, dt, FIELD_VFX_FOLLOW_TAU_SEC);
        node.x = fx.x;
        node.y = fx.y;
        // 柱體永遠由地面向上；方向只用來排列三個柱體，不能旋轉柱體的高度軸。
        node.rotation = 0;
        var fade = fx.expiresAt - nowMs() < 360 ? Math.max(0, (fx.expiresAt - nowMs()) / 360) : 1;
        var w = fx.w;
        var h = fx.h;
        var groundY = h * 0.32;
        var baseDepth = Math.max(10, Math.min(30, h * 0.48));
        // 火牆的長度沿地面橫向延伸，但火焰本體要向上立起，不能只是一條火帶。
        var flameH = Math.max(72, Math.min(180, h * 2.8));
        var phase = fx.t * 5.2;
        var axisAngle = fx.angle;
        var axisX = Math.cos(axisAngle);
        var axisY = Math.sin(axisAngle);
        var perpX = -axisY;
        var perpY = axisX;
        var i;

        g.clear();
        // 貼地黑灰焦痕與橘色熱浪底座，讓直立牆有明確的地面接點。
        var shadowLong = w * 0.5;
        var shadowWide = baseDepth * 0.34;
        var shadowY = groundY + baseDepth * 0.16;
        g.poly([
          -axisX * shadowLong + perpX * shadowWide, shadowY - axisY * shadowLong + perpY * shadowWide,
          axisX * shadowLong + perpX * shadowWide, shadowY + axisY * shadowLong + perpY * shadowWide,
          axisX * shadowLong - perpX * shadowWide, shadowY + axisY * shadowLong - perpY * shadowWide,
          -axisX * shadowLong - perpX * shadowWide, shadowY - axisY * shadowLong - perpY * shadowWide
        ]).fill({ color: 0x30231d, alpha: 0.5 * fade });
        // 三個獨立的火龍捲沿傷害矩形長軸並排；每個柱體仍保持世界座標的垂直噴發。
        var vortexW = Math.max(24, w * 0.34);
        for (var vi = 0; vi < 3; vi++) {
          var vortexOffset = (vi - 1) * w * 0.31;
          var vortexX = axisX * vortexOffset;
          var vortexGroundY = groundY + axisY * vortexOffset;
          var vortexH = flameH * (0.88 + vi * 0.035);
          var vortexPhase = phase + vi * 1.9;
          var silhouette = [];
          for (var vs = 0; vs <= 6; vs++) {
            var vu = vs / 6;
            var vy = vortexGroundY + baseDepth * 0.08 - vortexH * vu;
            var vsway = Math.sin(vortexPhase + vu * 7.2) * vortexW * 0.13 * (1 - vu * 0.45);
            var vhalf = vortexW * (0.52 - vu * 0.12);
            silhouette.push(vortexX + vsway - vhalf, vy);
          }
          for (vs = 6; vs >= 0; vs--) {
            vu = vs / 6;
            vy = vortexGroundY + baseDepth * 0.08 - vortexH * vu;
            vsway = Math.sin(vortexPhase + vu * 7.2) * vortexW * 0.13 * (1 - vu * 0.45);
            vhalf = vortexW * (0.52 - vu * 0.12);
            silhouette.push(vortexX + vsway + vhalf, vy);
          }
          g.poly(silhouette).fill({ color: vi === 1 ? 0xe43b12 : 0xc82b12, alpha: 0.46 * fade });
          for (var ri = 0; ri < 4; ri++) {
            var ribbon = [];
            for (var rs = 0; rs <= 6; rs++) {
              var ru = rs / 6;
              var ry = vortexGroundY + baseDepth * 0.05 - vortexH * ru;
              var rx = vortexX + Math.sin(vortexPhase + ri * 1.55 + ru * 8.6) * vortexW * 0.29 * (1 - ru * 0.38);
              var rw = Math.max(3, vortexW * (0.13 - ru * 0.035));
              ribbon.push(rx - rw, ry);
            }
            for (rs = 6; rs >= 0; rs--) {
              ru = rs / 6;
              ry = vortexGroundY + baseDepth * 0.05 - vortexH * ru;
              rx = vortexX + Math.sin(vortexPhase + ri * 1.55 + ru * 8.6) * vortexW * 0.29 * (1 - ru * 0.38);
              rw = Math.max(3, vortexW * (0.13 - ru * 0.035));
              ribbon.push(rx + rw, ry);
            }
            g.poly(ribbon).fill({ color: ri === 1 ? 0xffd84a : (ri % 2 ? 0xff7618 : 0xffa51d),
              alpha: (ri === 1 ? 0.78 : 0.68) * fade });
          }
          g.ellipse(vortexX, vortexGroundY - vortexH * 0.38, vortexW * 0.18, vortexH * 0.31)
            .fill({ color: 0xffffbd, alpha: 0.3 * fade });
          g.poly([vortexX - vortexW * 0.18, vortexGroundY - vortexH * 0.82,
            vortexX + vortexW * 0.02, vortexGroundY - vortexH * 1.08,
            vortexX + vortexW * 0.2, vortexGroundY - vortexH * 0.88,
            vortexX + vortexW * 0.08, vortexGroundY - vortexH * 0.7])
            .fill({ color: 0xffff7a, alpha: 0.62 * fade });
        }

        // 火牆上方的低煙，不遮住火焰，只用半透明灰褐色顆粒帶出參考圖的煙塵感。
        for (i = 0; i < 9; i++) {
          var smokeU = (i + 0.5) / 9;
          var smokeOffset = -w * 0.43 + w * 0.86 * smokeU;
          var smokeX = axisX * smokeOffset + Math.sin(phase * 0.35 + i) * 5;
          var smokeY = groundY + axisY * smokeOffset - flameH * (0.72 + (i % 3) * 0.08) - Math.sin(phase * 0.48 + i * 1.3) * 4;
          var smokeR = 4 + (i % 3) * 2.2;
          g.circle(smokeX, smokeY, smokeR).fill({ color: i % 2 ? 0x5a5148 : 0x76624d, alpha: 0.13 * fade });
        }

        particleAt += dt;
        if (!REDUCED_MOTION && particleAt > 0.1 && fade > 0.45) {
          particleAt = 0;
          var particleOffset = (Math.random() - 0.5) * w * 0.72;
          spawnParticles(fx.x + axisX * particleOffset,
            fx.y + axisY * particleOffset - flameH * (0.45 + Math.random() * 0.3), 3, theme, 1.2, 0.7);
        }
        if (nowMs() >= fx.expiresAt) {
          fx.dead = true;
          if (_fireWallFx[key] === fx) delete _fireWallFx[key];
          return false;
        }
        return true;
      }
    }, 2, FIRE_WALL_MAX_LIFE_SEC * 1000);
    return fx;
  }

  /* ---- 雷電矩陣的雷幕（2026-08-26）----
     一排從天而降的落雷沿著判定矩形的長軸排開，整排隨著矩形橫掃過去。
     刻意**不**沿用火牆的畫法：那一支把火焰色寫死在多邊形裡（theme 只影響少數幾層），
     即使把 elem 換成 lightning 畫出來仍然是一道火牆。
     配色用專屬的藍白電漿，而不是 VFX_ELEM_THEME.lightning（那是金黃色，
     是既有雷系特效的配色，改動它會連帶改掉每一個既有的雷電畫面）。

     位置採「等速直線自走 ＋ 收到權威座標時往回修正」：Worker 的事件是成批送達的
     （一批帶好幾拍），純粹跟著事件走會變成「停三幀、跳一次」。雷幕的運動本身就是
     等速直線，因此顯示層拿同一組語意參數（destX／destY／speed）就能完全重現，
     不是另外捏一條與傷害位置脫節的路徑（AI_RULES 8.3.1）。 */
  var THUNDER_CURTAIN_THEME = { c1: '#7dd3fc', c2: '#ffffff', glow: '#2563eb' };
  var THUNDER_CURTAIN_BOLT_GAP = 100;    // 相鄰兩道落雷的最大間距（像素）
  var THUNDER_CURTAIN_MAX_BOLTS = 16;    // 每道雷幕最多畫幾道落雷（效能上限，與傷害無關）
  var THUNDER_CURTAIN_REDRAW_SEC = 0.07; // 重新抽電弧折線的間隔（越短越像持續放電）
  var THUNDER_CURTAIN_MAX_LIFE_SEC = 8;
  var _thunderCurtainFx = Object.create(null);

  /* 權威座標到達時：把落點與尺寸更新上去，畫面位置只做部分修正（保留自走的連續性）。 */
  function thunderCurtainSync(fx, a) {
    fx.w = Math.max(10, Number(a.w) || fx.w);
    fx.h = Math.max(6, Number(a.h) || fx.h);
    fx.angle = Number(a.a) || 0;
    if (isFinite(a.destX) && isFinite(a.destY)) { fx.destX = Number(a.destX); fx.destY = Number(a.destY); }
    if (Number(a.speed) > 0) fx.speed = Number(a.speed);
    /* 自走與權威座標的落差記進殘差，由 update 逐幀衰減掉。
       原本是每則事件就地補上 30%——那是每 0.2 秒一次的位置跳動，
       幅度雖小仍然看得出抽動（AI_RULES 8.3.1）。 */
    var tx = Number(a.x), ty = Number(a.y);
    fx.offX = (fx.x + fx.offX) - tx;
    fx.offY = (fx.y + fx.offY) - ty;
    /* 偏差大到不像是推算誤差（剛出生、或分頁被凍結過）就不吸收，直接歸位。 */
    if (Math.sqrt(fx.offX * fx.offX + fx.offY * fx.offY) > FIELD_VFX_MAX_RESIDUAL_PX) {
      fx.offX = 0; fx.offY = 0;
    }
    fx.x = tx; fx.y = ty;
  }

  function spawnThunderCurtain(spec) {
    var a = spec && spec.area;
    if (!a || !isFinite(a.x) || !isFinite(a.y)) return null;
    var key = a.id || [Math.round(a.x), Math.round(a.y), Math.round(a.w || 0), Math.round(a.a || 0)].join(':');
    var holdMs = Math.max(400, Number(spec.dur || 0.5) * 2400);
    var current = _thunderCurtainFx[key];
    if (current && !current.dead && current.node && !current.node.destroyed) {
      thunderCurtainSync(current, a);
      current.expiresAt = nowMs() + holdMs;
      return current;
    }

    var node = new PIXI.Container();
    var g = new PIXI.Graphics();
    node.addChild(g);
    S.layers.fx.addChild(node);
    var fx = {
      node: node, x: Number(a.x), y: Number(a.y),
      w: Math.max(10, Number(a.w) || 10), h: Math.max(6, Number(a.h) || 8),
      angle: Number(a.a) || 0,
      destX: isFinite(a.destX) ? Number(a.destX) : null,
      destY: isFinite(a.destY) ? Number(a.destY) : null,
      speed: Number(a.speed) > 0 ? Number(a.speed) : 0,
      offX: 0, offY: 0,
      redrawAt: 0, seed: Math.random() * 10,
      expiresAt: nowMs() + holdMs, key: key, dead: false
    };
    _thunderCurtainFx[key] = fx;

    addFx({
      node: node,
      update: function (dt) {
        // 等速直線自走：方向由模擬層給的落點決定，走到落點就停（與場域自己的行為一致）
        if (fx.speed > 0 && fx.destX !== null) {
          var dx = fx.destX - fx.x, dy = fx.destY - fx.y;
          var dist = Math.sqrt(dx * dx + dy * dy);
          var step = fx.speed * dt;
          if (dist > 0.5) {
            if (step >= dist) { fx.x = fx.destX; fx.y = fx.destY; }
            else { fx.x += dx / dist * step; fx.y += dy / dist * step; }
          }
        }
        /* 事件留下的殘差連續衰減掉，不在事件當下就地補一段。 */
        var offMag = Math.sqrt(fx.offX * fx.offX + fx.offY * fx.offY);
        if (offMag > 1e-4 && dt > 0) {
          var want = offMag / FIELD_VFX_FOLLOW_TAU_SEC;
          if (fx.speed > 0) want = Math.min(want, fx.speed * FIELD_VFX_CORRECT_MAX_RATIO);
          var fix = Math.min(offMag, want * dt);
          fx.offX -= fx.offX / offMag * fix;
          fx.offY -= fx.offY / offMag * fix;
        } else if (offMag <= 1e-4) { fx.offX = 0; fx.offY = 0; }
        /* ⚠️ 位置只能靠 node 每幀平移，電弧折線一律畫在**自身座標系**。
           把絕對座標烘進 Graphics 的話，雷幕就只有重抽折線的那一刻才會移動——
           橫掃過去會變成每個重抽間隔跳一格（AI_RULES 8.3.1）。
           重抽本身只負責電弧的閃爍，不負責位置。 */
        node.x = fx.x + fx.offX;
        node.y = fx.y + fx.offY;
        node.rotation = 0;
        var fade = fx.expiresAt - nowMs() < 240 ? Math.max(0, (fx.expiresAt - nowMs()) / 240) : 1;
        fx.redrawAt -= dt;
        if (fx.redrawAt <= 0) {
          fx.redrawAt = THUNDER_CURTAIN_REDRAW_SEC;
          var axisX = Math.cos(fx.angle), axisY = Math.sin(fx.angle);
          var bolts = Math.max(2, Math.min(THUNDER_CURTAIN_MAX_BOLTS,
            Math.ceil(fx.w / THUNDER_CURTAIN_BOLT_GAP) + 1));
          var skyY = S.H * 0.7;
          g.clear();
          /* 貼地的亮帶：兩道落雷之間也要看得出這是一整道牆，而不是幾根分開的電柱。
             長寬直接用判定矩形，玩家看到的亮帶就是實際會被打到的範圍。 */
          var halfLong = fx.w / 2, halfWide = Math.max(3, fx.h / 2);
          var perpX = -axisY, perpY = axisX;
          g.poly([
            -axisX * halfLong + perpX * halfWide, -axisY * halfLong + perpY * halfWide,
            axisX * halfLong + perpX * halfWide, axisY * halfLong + perpY * halfWide,
            axisX * halfLong - perpX * halfWide, axisY * halfLong - perpY * halfWide,
            -axisX * halfLong - perpX * halfWide, -axisY * halfLong - perpY * halfWide
          ]).fill({ color: 0x7dd3fc, alpha: 0.22 * fade });
          for (var bi = 0; bi < bolts; bi++) {
            var u = bolts === 1 ? 0 : (bi / (bolts - 1) - 0.5);
            var bx = axisX * fx.w * u;
            var by = axisY * fx.w * u;
            boltPath(g, bx + (Math.random() * 26 - 13), by - skyY, bx, by,
              THUNDER_CURTAIN_THEME, 0.92 * fade, false, false);
            // 落點的白熱光斑：讓「打在地上」這件事有明確的接點
            g.circle(bx, by, Math.max(5, fx.h * 0.6)).fill({ color: 0xffffff, alpha: 0.5 * fade });
            g.circle(bx, by, Math.max(9, fx.h * 1.05)).fill({ color: 0x2563eb, alpha: 0.24 * fade });
          }
        }
        if (nowMs() >= fx.expiresAt) {
          fx.dead = true;
          if (_thunderCurtainFx[key] === fx) delete _thunderCurtainFx[key];
          return false;
        }
        return true;
      }
    }, 2, THUNDER_CURTAIN_MAX_LIFE_SEC * 1000);
    return fx;
  }

  /* ---- 移動場域的畫面幾何：推算自走 ＋ 連續修正（AI_RULES 8.3.1）----
     模擬層仍以自己的節拍判定傷害，這裡只把兩次權威快照之間的畫面補齊。

     為什麼不是「收到事件就搬過去」：事件的到達節奏本身不平均（Worker 是批次
     送出的，場域另有自己的節拍，兩者不整除），搬一次就是跳一格。
     為什麼也不是「固定時間內走完這一段」：事件早到要衝刺、晚到會走完停住——
     實測序列回放有 13.9% 的畫格完全靜止，那正是使用者說的「一格一格移動」。
     為什麼連「朝最新快照指數逼近」都不夠：節拍慢的場域（雷球每 0.35 秒、
     火龍捲每 0.5 秒一則）兩則之間隔得比逼近所需的時間還久，逼到了就沒有東西
     可以追，畫面停在那裡等下一則。

     因此分成兩段（與 Preset 端 js/vfx-runtime.js 同一套模型、同一組常數——
     兩邊畫的是同一件事，數字分家就會出現「切 ?vfx=legacy 前後手感不一樣」）：
       ① 推算自走：沿模擬層當下的航向（area.moveA）、用模擬層的速度（area.speed）
          前進，知道落點（area.destX/destY）時不越過落點。這一段與模擬層是同一條
          運動法則，因此兩則事件之間畫面照樣在動，而且動得跟判定範圍一樣快。
       ② 連續修正：自走與最新快照之間的殘差逐幀衰減掉，不是瞬間歸位；移動中的
          場域另外把修正速度壓在行進速度的一部分之下，免得畫面忽快忽慢。
     沒有運動語意的事件（靜止場域、舊事件）自動退化成單純的一階低通跟隨。
     判定位置永遠是模擬層的 area.x/y，這裡只補畫面，不改命中。 */
  var FIELD_VFX_FOLLOW_TAU_SEC = 0.14;
  var FIELD_VFX_MAX_RESIDUAL_PX = 100;    // 殘差超過這個量就不吸收，直接就位
  var FIELD_VFX_CORRECT_MAX_RATIO = 0.3;  // 修正速度上限＝行進速度的這個比例

  /* 逐幀朝目標值收斂的一階低通：係數只跟 dt 有關，掉幀時不會走過頭。 */
  function fieldApproach(cur, target, dt, tau) {
    if (!(dt > 0)) return cur;
    return cur + (target - cur) * (1 - Math.exp(-dt / tau));
  }
  /* 角度走最短路徑，否則 ±π 交界會整圈轉回去。 */
  function fieldApproachAngle(cur, target, dt, tau) {
    if (!(dt > 0)) return cur;
    var d = Math.atan2(Math.sin(target - cur), Math.cos(target - cur));
    return cur + d * (1 - Math.exp(-dt / tau));
  }

  /* 出生：畫面幾何＝權威幾何，沒有推算歷史也沒有殘差。 */
  function fieldMotionInit(fx, area, w, h) {
    fx.baseX = Number(area.x) || 0;
    fx.baseY = Number(area.y) || 0;
    fx.offX = 0; fx.offY = 0;
    fx.x = fx.baseX; fx.y = fx.baseY;
    fx.w = Math.max(1, Number(w) || 1);
    fx.h = Math.max(1, Number(h) || 1);
    fx.toW = fx.w; fx.toH = fx.h;
    fx.moveSpeed = 0; fx.moveA = NaN; fx.destX = null; fx.destY = null;
    fieldMotionAim(fx, area, fx.w, fx.h);
    return fx;
  }

  /* 每則事件：更新推算基準與運動語意，落差記進殘差由 fieldMotionStep 衰減掉。 */
  function fieldMotionAim(fx, area, w, h) {
    var prevX = fx.baseX + fx.offX, prevY = fx.baseY + fx.offY;
    fx.baseX = Number(area.x) || 0;
    fx.baseY = Number(area.y) || 0;
    fx.offX = prevX - fx.baseX;
    fx.offY = prevY - fx.baseY;
    if (Math.sqrt(fx.offX * fx.offX + fx.offY * fx.offY) > FIELD_VFX_MAX_RESIDUAL_PX) {
      fx.offX = 0; fx.offY = 0;
    }
    /* 運動語意只在這一拍真的在動時才會送來（skills2.sgGroundMotionFields）：
       沒送＝靜止，自走那一段自然就不會走。 */
    fx.moveSpeed = Number(area.speed) > 0 ? Number(area.speed) : 0;
    fx.moveA = isFinite(Number(area.moveA)) ? Number(area.moveA) : NaN;
    var hasDest = isFinite(Number(area.destX)) && isFinite(Number(area.destY));
    fx.destX = hasDest ? Number(area.destX) : null;
    fx.destY = hasDest ? Number(area.destY) : null;
    if (w > 0) fx.toW = Math.max(1, Number(w));
    if (h > 0) fx.toH = Math.max(1, Number(h));
  }

  /* 每幀：自走 → 修正殘差 → 尺寸逼近，最後寫回 fx.x／fx.y／fx.w／fx.h。 */
  function fieldMotionStep(fx, dt) {
    var step = Math.max(0, Number(dt) || 0);
    if (fx.moveSpeed > 0 && isFinite(fx.moveA) && step > 0) {
      var run = fx.moveSpeed * step;
      if (fx.destX !== null) {
        var dx = fx.destX - fx.baseX, dy = fx.destY - fx.baseY;
        run = Math.min(run, Math.sqrt(dx * dx + dy * dy));
      }
      if (run > 0) {
        fx.baseX += Math.cos(fx.moveA) * run;
        fx.baseY += Math.sin(fx.moveA) * run;
      }
    }
    var mag = Math.sqrt(fx.offX * fx.offX + fx.offY * fx.offY);
    if (mag > 1e-4 && step > 0) {
      var want = mag / FIELD_VFX_FOLLOW_TAU_SEC;
      if (fx.moveSpeed > 0) want = Math.min(want, fx.moveSpeed * FIELD_VFX_CORRECT_MAX_RATIO);
      var fix = Math.min(mag, want * step);
      fx.offX -= fx.offX / mag * fix;
      fx.offY -= fx.offY / mag * fix;
    } else if (mag <= 1e-4) {
      fx.offX = 0; fx.offY = 0;
    }
    fx.x = fx.baseX + fx.offX;
    fx.y = fx.baseY + fx.offY;
    fx.w = fieldApproach(fx.w, fx.toW, step, FIELD_VFX_FOLLOW_TAU_SEC);
    fx.h = fieldApproach(fx.h, fx.toH, step, FIELD_VFX_FOLLOW_TAU_SEC);
  }

  /* 釘在我方身上的場域（暴風雪、常駐領域）：模擬層的圓心恆等於玩家座標，
     因此畫面每幀直接貼玩家錨點，連一點落後都不留。 */
  function fieldMotionAnchor(fx, point) {
    if (!point || !isFinite(point.x) || !isFinite(point.y)) return;
    fx.baseX = point.x; fx.baseY = point.y;
    fx.offX = 0; fx.offY = 0;
  }

  /* 移動場域必須有模擬層發出的穩定 id。座標只能當靜態舊事件的退化鍵；
     若拿座標當追蹤風刃的鍵，每跨過一個整數座標就會重建一顆節點，
     這正是「半月風刃一格一格跳」與多個殘影同時存在的來源。 */
  function fieldVfxKey(area, variant) {
    var id = area && (area.id || area.fieldKey || area.vfxId);
    if (id !== undefined && id !== null && id !== '') return String(id) + ':' + variant;
    if (variant === 'ice-arrow-homing' || variant === 'wind-blade-homing') return null;
    return [Math.round(area && area.x), Math.round(area && area.y)].join(':') + ':' + variant;
  }

  /* 飛行中的場域（追蹤冰箭／追跡風刃）機身該朝哪：優先用模擬層送來的航向
     （那就是刀鋒實際在飛的方向，含它自己的轉彎半徑），沒有才退回
     「目前位置 → 權威座標」這個向量。 */
  function fieldVfxWindAngle(fx) {
    if (isFinite(fx.moveA)) return fx.moveA;
    var dx = fx.baseX - fx.x, dy = fx.baseY - fx.y;
    if (Math.abs(dx) + Math.abs(dy) <= 0.5 && fx.destX !== null) {
      dx = fx.destX - fx.x; dy = fx.destY - fx.y;
    }
    return Math.abs(dx) + Math.abs(dy) > 0.5 ? Math.atan2(dy, dx) : fx.windAngle;
  }

  /* 朝向沿著同一個航向緩慢轉過去，不讓半月刃在追擊轉彎時瞬間折角。
     這只影響畫面，不改傷害判定。 */
  var FIELD_VFX_TURN_TAU_SEC = 1 / 14;
  function fieldVfxWindAngleStep(fx, dt) {
    var target = fieldVfxWindAngle(fx);
    if (!isFinite(target)) return 0;
    if (!isFinite(fx.windAngle)) fx.windAngle = target;
    fx.windAngle = fieldApproachAngle(fx.windAngle, target,
      Math.max(0, Number(dt) || 0), FIELD_VFX_TURN_TAU_SEC);
    return fx.windAngle;
  }

  /* 泥沼／熔岩沼（新版技能 mire）：貼地的橫向長方形場域。
     與火牆同為「按 area.id 合併、每次 tick 續命」的長駐特效，但尺寸直接沿用
     area.w／area.h；只把顯示高度壓成 52%，不改實際方形範圍。毒沼 variant 額外畫深紫色氣流與泡泡。 */
  var _mirePoolFx = Object.create(null);
  var MIRE_POOL_MAX_LIFE_SEC = 14;
  var MIRE_VISUAL_HEIGHT_RATIO = 0.52;
  function spawnMirePool(spec) {
    var a = spec && spec.area;
    if (!a || !isFinite(a.x) || !isFinite(a.y)) return null;
    var lava = spec.variant === 'mire-lava' || spec.variant === 'mire-lava-poison';
    var poison = spec.variant === 'mire-poison' || spec.variant === 'mire-lava-poison';
    var key = (a.id || [Math.round(a.x), Math.round(a.y)].join(':'))
      + (lava ? ':lava' : '') + (poison ? ':poison' : '');
    var holdMs = Math.max(700, Number(spec.dur || 0.5) * 2200);
    var current = _mirePoolFx[key];
    if (current && !current.dead && current.node && !current.node.destroyed) {
      fieldMotionAim(current, a,
        Math.max(20, Number(a.w) || current.toW), Math.max(16, Number(a.h) || current.toH));
      current.lava = lava;
      current.poison = poison;
      current.expiresAt = nowMs() + holdMs;
      return current;
    }
    var node = new PIXI.Container();
    var g = new PIXI.Graphics();
    node.addChild(g);
    S.layers.zone.addChild(node);
    var fx = fieldMotionInit({
      node: node, lava: lava, poison: poison, t: 0,
      expiresAt: nowMs() + holdMs, key: key, dead: false
    }, a, Math.max(20, Number(a.w) || 100), Math.max(16, Number(a.h) || 100));
    _mirePoolFx[key] = fx;
    var bubbleAt = 0;

    addFx({
      node: node,
      update: function (dt) {
        fx.t += dt;
        fieldMotionStep(fx, dt);
        node.x = fx.x; node.y = fx.y; node.rotation = 0;
        var left = fx.expiresAt - nowMs();
        var fade = left < 420 ? Math.max(0, left / 420) : 1;
        /* 地面判定仍是方形；顯示層只壓低高度，畫成橫向長方形。 */
        var visualH = Math.max(16, fx.h * MIRE_VISUAL_HEIGHT_RATIO);
        var rx = fx.w * 0.5;
        var ry = visualH * 0.5;
        var phase = fx.t * 2.1;
        var body = fx.poison ? 0x4a3020 : (fx.lava ? 0x8a2b0b : 0x4a3a20);
        var rim = fx.poison ? 0x5b2b72 : (fx.lava ? 0xff7a2a : 0x7d6533);
        var glow = fx.poison ? 0x7e3f9a : (fx.lava ? 0xffb347 : 0xa37a48);
        var bubble = fx.poison ? 0x6b2d7c : (fx.lava ? 0xffd282 : 0xc49b68);
        g.clear();
        g.rect(-rx, -ry, fx.w, visualH).fill({ color: body, alpha: 0.5 * fade });
        g.rect(-rx, -ry, fx.w, visualH).stroke({ width: 3, color: rim, alpha: 0.62 * fade });
        // 長方形內的慢速漣漪：只作為泥面流動，不改變場域邊界。
        for (var ri = 0; ri < 3; ri++) {
          var u = ((phase * 0.32 + ri / 3) % 1);
          var rw = rx * (0.28 + u * 0.62), rh = ry * (0.28 + u * 0.62);
          g.rect(-rw, -rh, rw * 2, rh * 2)
            .stroke({ width: 2, color: glow, alpha: (0.34 * (1 - u)) * fade });
        }
        if (fx.poison) {
          // 深紫色氣流在泥面上緩慢橫向流動；使用固定波形避免每幀閃爍。
          for (var ci = 0; ci < 3; ci++) {
            var cy = -ry * 0.48 + ci * ry * 0.46;
            var path = g.moveTo(-rx * 0.78, cy);
            for (var si = 1; si <= 6; si++) {
              var su = si / 6;
              path = path.lineTo(-rx * 0.78 + fx.w * 0.13 * si,
                cy + Math.sin(phase * 0.9 + ci * 1.7 + su * 7) * ry * 0.1);
            }
            path.stroke({ color: 0x6b2d7c, width: 3, alpha: 0.56 * fade });
          }
        }
        // 泡泡：固定相位加上上升量，讓泡泡看起來真的從泥面冒出。
        for (var bi = 0; bi < 6; bi++) {
          var ba = phase * 0.7 + bi * 1.9;
          var brr = 0.28 + ((bi * 0.17 + phase * 0.11) % 0.62);
          var bx = Math.cos(ba) * rx * brr;
          var rise = (fx.t * (14 + bi * 2) + bi * 17) % Math.max(1, ry * 0.55);
          var by = Math.sin(ba) * ry * brr - rise;
          var br = 2.4 + (bi % 3) * 1.4 + Math.sin(phase * 1.7 + bi) * 0.9;
          g.circle(bx, by, Math.max(1, br)).fill({ color: bubble, alpha: 0.34 * fade });
          g.circle(bx, by, Math.max(1, br)).stroke({ color: glow, width: 1.3, alpha: 0.52 * fade });
        }
        bubbleAt += dt;
        if (!REDUCED_MOTION && bubbleAt > 0.28 && fade > 0.4) {
          bubbleAt = 0;
          var bubbleTheme = fx.poison
            ? { c1: '#6b2d7c', c2: '#a855c7', glow: '#7e3f9a' }
            : themeOf(spec);
          spawnParticles(fx.x + (Math.random() - 0.5) * fx.w * 0.6,
            fx.y + (Math.random() - 0.5) * ry * 1.2, 2, bubbleTheme, 0.9, 0.5);
        }
        if (nowMs() >= fx.expiresAt) {
          fx.dead = true;
          if (_mirePoolFx[key] === fx) delete _mirePoolFx[key];
          return false;
        }
        return true;
      }
    }, 2, MIRE_POOL_MAX_LIFE_SEC * 1000);
    return fx;
  }

  /* ---- 冰系／追跡風刃場域（2026-08-17～18）----
     場域全部以模擬層送來的 area 為唯一錨點（不用棋盤格 rect），因此畫面範圍與
     實際判定範圍恆等（AI_RULES 8.3：不得由表現層自行挑一個固定尺寸）：
       暴風雪          blizzard          矩形雲霧＋落雪，跟隨我方
       水龍捲          water-tornado     圓形漏斗，釘在地板
       追蹤冰箭        ice-arrow-homing  菱形冰晶（＝冰箭本體），持續移動
       追跡風刃        wind-blade-homing 小型風刃，持續追蹤
     同一個 area.id 只保留一個節點、每次事件續命；追蹤冰箭／追跡風刃只沿用場域的
     移動邏輯，外形一律沿用飛行物本體（冰箭＝菱形冰晶、風刃＝半月刃），
     不得退化成藍色圓球——那會看起來像另外多射出一種東西。 */
  var _iceFieldFx = Object.create(null);
  var ICE_FIELD_MAX_LIFE_SEC = 14;
  var ICE_FIELD_THEME = { c1: '#7dd3fc', c2: '#e0f2fe', glow: '#22d3ee' };

  /* ===========================================================================
     風系特效（2026-08-18 技能改造第八批）
     ---------------------------------------------------------------------------
     設計文檔指定的外形，逐項對應：
       風刃      wind-blade / wind-blade-small  半月箭頭弧形、淡綠＋白光，沿方位飛出
       追跡風刃  wind-blade-homing              小風刃在場上追擊（走地板場域那條路）
       沿途脈衝  wind-burst                     狂風碎裂的環狀衝擊
       真空斬    wind-slash                     前方半月弧
       迴旋斬    wind-spin                      圍繞周身的一整圈
       虛空斬    void-disc                      綠色白光帶鋸齒的圓盤，順／逆時針各一
       暴風屏障  storm-barrier / storm-god / storm-rip  纏在自身的風殼
     尺寸全部取自模擬層（lineLength 飛行距離、lineWidth 刀寬、bodyLength 刀身厚、
     area.r 半徑、area.grow 每秒擴大量）——這些就是實際判定用的數字，
     顯示層不得自己挑一組（AI_RULES 8.3）。 */

  /* 半月箭頭弧形的輪廓（局部座標以 +x 為行進方向）：
     前緣是一條凸向前的弧、後緣是一條較淺的弧，兩端自然收尖。 */
  function windCrescentPoly(width, body) {
    var half = Math.max(3, width * 0.5);
    var depth = Math.max(3, body);
    var pts = [];
    var steps = 10;
    var i, t;
    for (i = 0; i <= steps; i++) {
      t = -1 + 2 * i / steps;
      pts.push(depth * (1 - t * t), half * t);
    }
    for (i = steps; i >= 0; i--) {
      t = -1 + 2 * i / steps;
      pts.push(depth * 0.26 * (1 - t * t), half * t * 0.9);
    }
    return pts;
  }
  /* 刀身只畫一次（靜態 Graphics）：飛行途中只搬動節點。
     逐幀 clear() 重畫是這個渲染器最貴的動作，能不做就不做。 */
  function drawWindCrescent(g, width, body, theme, alpha) {
    var a = (alpha === undefined) ? 1 : alpha;
    g.poly(windCrescentPoly(width, body))
      .fill({ color: cssColorToInt(theme.c1, 0x86efac), alpha: 0.85 * a });
    g.poly(windCrescentPoly(width * 0.7, body * 0.72))
      .fill({ color: cssColorToInt(theme.c2, 0xffffff), alpha: 0.9 * a });
    g.poly(windCrescentPoly(width, body))
      .stroke({ color: cssColorToInt(theme.c2, 0xffffff), width: 2, alpha: 0.85 * a });
  }

  /* 風刃：沿模擬層的方位直線飛出。路徑上可能一個敵人都沒有（四方向齊射），
     因此方位取事件帶來的 angle，不從 targets 反推。 */
  function spawnWindBlade(spec, targets, baseDelay) {
    var length = Math.max(40, Number(spec.lineLength) || 240);
    var width = Math.max(8, Number(spec.lineWidth) || 40);
    var body = Math.max(5, Number(spec.bodyLength) || width * 0.4);
    var flight = Math.max(120, Number(spec.travelMs && spec.travelMs[0]) || 700);
    setTimeout(function () {
      if (fxGate(spec)) return;
      var theme = themeOf(spec);
      var from = playerMuzzle();
      var angle = isFinite(spec.angle) ? Number(spec.angle)
        : (targets && targets.length
          ? (function () { var p = posOf(targets[0]); return Math.atan2(p.y - from.y, p.x - from.x); })()
          : ((S.player && S.player.facing < 0) ? Math.PI : 0));
      var node = new PIXI.Container();
      var g = new PIXI.Graphics();
      node.addChild(g);
      drawWindCrescent(g, width, body, theme, 1);
      node.x = from.x; node.y = from.y; node.rotation = angle;
      attachAirFx(node);
      var t = 0, dur = flight / 1000, trail = 0;
      addFx({
        node: node,
        update: function (dt) {
          t += dt;
          var k = Math.min(1, t / dur);
          node.x = from.x + Math.cos(angle) * length * k;
          node.y = from.y + Math.sin(angle) * length * k;
          node.alpha = k > 0.88 ? Math.max(0, (1 - k) / 0.12) : 1;
          trail += dt;
          if (trail > 0.06 && !REDUCED_MOTION) { trail = 0; spawnTrailDot(node.x, node.y, theme); }
          return k < 1;
        }
      }, 1, flight + 400);
      /* 命中反饋依「目標在路徑上的投影距離」排時間，才會是刀鋒掃過去才亮，
         而不是整條路徑同時亮（比照貫穿冰箭）。 */
      var cos = Math.cos(angle), sin = Math.sin(angle);
      (targets || []).forEach(function (id) {
        var pt = posOf(id);
        var along = (pt.x - from.x) * cos + (pt.y - from.y) * sin;
        var at = Math.round(flight * Math.max(0, Math.min(1, along / length)));
        setTimeout(function () {
          if (fxGate(spec)) return;
          spawnImpact(pt.x, pt.y, spec, false);
          hitReact(id, spec.elem, false);
        }, at);
      });
    }, Math.max(0, baseDelay || 0));
  }

  /* 狂風碎裂的沿途脈衝：以模擬層的圓心與半徑畫一圈擴散的氣浪。 */
  function spawnWindBurst(spec) {
    var a = spec && spec.area;
    if (!a || !isFinite(a.x) || !isFinite(a.y)) return;
    var r = Math.max(12, Number(a.r) || 40);
    var theme = themeOf(spec);
    var node = new PIXI.Graphics();
    node.x = a.x; node.y = a.y - 10;
    S.layers.fx.addChild(node);
    var t = 0, dur = 0.34;
    addFx({
      node: node,
      update: function (dt) {
        t += dt;
        var k = Math.min(1, t / dur);
        node.clear();
        node.ellipse(0, 0, r * (0.45 + k * 0.6), r * (0.45 + k * 0.6) * 0.6)
          .stroke({ color: cssColorToInt(theme.c1, 0x86efac), width: 3, alpha: (1 - k) * 0.9 });
        node.ellipse(0, 0, r * (0.2 + k * 0.5), r * (0.2 + k * 0.5) * 0.6)
          .stroke({ color: cssColorToInt(theme.c2, 0xffffff), width: 1.5, alpha: (1 - k) * 0.7 });
        return k < 1;
      }
    }, 1, dur * 1000 + 200);
  }

  /* 風切擴散：來源敵人 → 每個被傳染的敵人各掠過一道小風刃。
     終點逐幀取目標當下座標（敵人會移動），落點只補一般命中爆點，
     不另外畫範圍圈——擴散本身不造成傷害，沒有可畫的判定範圍。 */
  function spawnWindRendSpread(targets, spec, baseDelay) {
    if (!targets || targets.length < 2) return;
    var fromId = targets[0];
    var travel = projectileTravelMs(spec.travelMs && spec.travelMs[0], 120);
    targets.slice(1).forEach(function (toId, i) {
      setTimeout(function () {
        if (fxGate(spec)) return;
        var theme = themeOf(spec);
        var from = posOf(fromId);
        var node = new PIXI.Container();
        var g = new PIXI.Graphics();
        node.addChild(g);
        /* 小風刃的體積沒有模擬層來源（擴散不是傷害事件），
           因此沿用小型風刃在畫面上的既有比例，不去假造一組判定尺寸。 */
        drawWindCrescent(g, 20, 8, theme, 1);
        node.x = from.x; node.y = from.y;
        S.layers.fx.addChild(node);
        var t = 0, dur = Math.max(0.08, travel / 1000), arrived = false;
        addFx({
          node: node,
          update: function (dt) {
            t += dt;
            var k = Math.min(1, t / dur);
            var to = posOf(toId);
            node.x = from.x + (to.x - from.x) * k;
            node.y = from.y + (to.y - from.y) * k;
            node.rotation = Math.atan2(to.y - from.y, to.x - from.x);
            node.alpha = k > 0.85 ? Math.max(0, (1 - k) / 0.15) : 1;
            if (k >= 1 && !arrived) {
              arrived = true;
              spawnImpact(to.x, to.y, spec, false);
              hitReact(toId, spec.elem || 'wind', false);
            }
            return k < 1;
          }
        }, 1, travel + 400);
      }, Math.max(0, baseDelay || 0) + i * 40);
    });
  }

  /* 真空斬：自身前方揮出的半月弧（不飛行，原地張開後淡出）。 */
  function spawnWindSlash(spec, targets, baseDelay) {
    var radius = Math.max(24, Number(spec.lineLength) || 60);
    setTimeout(function () {
      if (fxGate(spec)) return;
      var theme = themeOf(spec);
      var from = playerMuzzle();
      var angle = (targets && targets.length)
        ? (function () { var p = posOf(targets[0]); return Math.atan2(p.y - from.y, p.x - from.x); })()
        : ((S.player && S.player.facing < 0) ? Math.PI : 0);
      var node = new PIXI.Graphics();
      node.x = from.x; node.y = from.y; node.rotation = angle;
      S.layers.fx.addChild(node);
      var t = 0, dur = 0.32;
      addFx({
        node: node,
        update: function (dt) {
          t += dt;
          var k = Math.min(1, t / dur);
          var reach = radius * (0.55 + k * 0.45);
          node.clear();
          drawWindCrescent(node, reach * 1.25, reach * 0.55, theme, 1 - k * 0.85);
          return k < 1;
        }
      }, 1, dur * 1000 + 200);
      (targets || []).forEach(function (id, ti) {
        setTimeout(function () {
          if (fxGate(spec)) return;
          var pt = posOf(id);
          spawnImpact(pt.x, pt.y, spec, false);
          hitReact(id, spec.elem, false);
        }, 60 + ti * 30);
      });
    }, Math.max(0, baseDelay || 0));
  }

  /* 迴旋斬：圍繞周身的一整圈（設計文檔：風刃變為一圍繞周身的一整圈的特效）。
     半徑就是模擬層這一圈的實際判定半徑。 */
  function spawnWindSpin(spec, baseDelay) {
    var a = spec && spec.area;
    var radius = Math.max(24, (a && Number(a.r)) || Number(spec.lineLength) || 60);
    setTimeout(function () {
      if (fxGate(spec)) return;
      var theme = themeOf(spec);
      var node = new PIXI.Graphics();
      S.layers.fx.addChild(node);
      var c1 = cssColorToInt(theme.c1, 0x86efac);
      var c2 = cssColorToInt(theme.c2, 0xffffff);
      var t = 0, dur = 0.42;
      addFx({
        node: node,
        update: function (dt) {
          t += dt;
          var k = Math.min(1, t / dur);
          var p = playerPos();
          node.x = p.x; node.y = p.y - 12;
          var r = radius * (0.5 + k * 0.5);
          var fade = 1 - k;
          node.clear();
          node.ellipse(0, 0, r, r * 0.62).stroke({ color: c1, width: 4, alpha: 0.75 * fade });
          node.ellipse(0, 0, r * 0.88, r * 0.55).stroke({ color: c2, width: 2, alpha: 0.6 * fade });
          // 圈上的四道刃影，隨著圈一起轉
          for (var i = 0; i < 4; i++) {
            var ang = k * Math.PI * 2 + i * Math.PI / 2;
            var bx = Math.cos(ang) * r, by = Math.sin(ang) * r * 0.62;
            node.ellipse(bx, by, r * 0.16, r * 0.07).fill({ color: c2, alpha: 0.7 * fade });
          }
          return k < 1;
        }
      }, 1, dur * 1000 + 200);
    }, Math.max(0, baseDelay || 0));
  }

  /* 虛空斬：以自身為圓心繞行的鋸齒圓盤，半徑逐秒擴大（area.grow＝每秒擴大的像素）。
     每一道用 area.id 保留自己的節點與初始相位；同一道補播延長事件時才合併。 */
  var _voidDiscs = Object.create(null);
  function spawnVoidDisc(spec) {
    var a = spec && spec.area;
    if (!a || !isFinite(a.r)) return;
    var ccw = Number(a.spin) < 0;
    var key = 'void:' + (a.id || (ccw ? 'ccw' : 'cw'));
    /* 虛空斬的畫面壽命直接跟事件的技能壽命走；不能套用一般領域上限，
       否則未來技能表調長時，特效會比實際場域早消失。 */
    var dur = Math.max(0.5, Number(spec && spec.dur) || 6);
    var disc = _voidDiscs[key];
    if (disc && !disc.done) {
      disc.dur = Math.max(disc.dur, disc.t + dur);
      if (disc.fx) disc.fx.maxLife = Math.max(disc.fx.maxLife || 0, disc.dur * 1000 + 500);
      return;
    }
    var theme = themeOf(spec);
    var spinRate = Number(a.spinRate);
    var spin = isFinite(spinRate) && Math.abs(spinRate) > 1e-6
      ? spinRate : (ccw ? -1 : 1) * Math.PI * 2;
    var startAngle = Number(a.startAng);
    if (!isFinite(startAngle)) startAngle = 0;
    var grow = Math.max(0, Number(a.grow) || 0);
    var bodyR = Math.max(6, Number(a.orbR) || 24);
    var node = new PIXI.Graphics();
    S.layers.fx.addChild(node);
    disc = { t: 0, dur: dur, r: Math.max(8, Number(a.r) || 60), done: false };
    _voidDiscs[key] = disc;
    var c1 = cssColorToInt(theme.c1, 0x86efac);
    var c2 = cssColorToInt(theme.c2, 0xffffff);
    function drawBlade(angle, radius, alpha) {
      var cx = Math.cos(angle) * radius;
      var cy = Math.sin(angle) * radius * 0.62;
      var teeth = 12;
      var poly = [];
      for (var i = 0; i < teeth * 2; i++) {
        var ta = angle * 3 + Math.PI * i / teeth;
        var rr = bodyR * (i % 2 === 0 ? 1 : 0.68);
        poly.push(cx + Math.cos(ta) * rr, cy + Math.sin(ta) * rr * 0.85);
      }
      node.poly(poly).fill({ color: c1, alpha: 0.8 * alpha })
        .stroke({ color: c2, width: 2, alpha: 0.9 * alpha });
      node.circle(cx, cy, bodyR * 0.42).fill({ color: c2, alpha: 0.85 * alpha });
    }
    var fx = addFx({
      node: node,
      update: function (dt) {
        disc.t += dt;
        disc.r += grow * dt;                 // 與模擬層同一個成長速度（平滑，不是每秒跳一次）
        var p = playerPos();
        node.x = p.x; node.y = p.y - 12;
        var fade = disc.t > disc.dur - 0.4 ? Math.max(0, (disc.dur - disc.t) / 0.4) : 1;
        node.clear();
        node.ellipse(0, 0, disc.r, disc.r * 0.62)
          .stroke({ color: c1, width: 1.5, alpha: 0.16 * fade });
        /* 保留最近幾幀的刃影，形成連續螺旋；半徑與角度都回推到各自的時間點，
           因此從開始到 dur 結束都能看見向外擴展，而不是只剩一顆短促的圓盤。 */
        var trailSteps = 5;
        for (var ti = trailSteps; ti >= 0; ti--) {
          var trailDt = Math.min(disc.t, ti * 0.11);
          var trailT = disc.t - trailDt;
          var trailR = Math.max(8, disc.r - grow * trailDt);
          var trailAlpha = ti === 0 ? 1 : 0.18 * (1 - ti / (trailSteps + 1));
          drawBlade(startAngle + spin * trailT, trailR, trailAlpha * fade);
        }
        if (disc.t >= disc.dur) {
          disc.done = true;
          if (_voidDiscs[key] === disc) delete _voidDiscs[key];
        }
        return disc.t < disc.dur;
      }
    }, 2, dur * 1000 + 500);
    disc.fx = fx;
  }

  /* 暴風屏障／暴風神體／暴風撕裂：纏在自身的風殼。
     屏障是常駐的旋風殼、神體再加一層金色風暴、撕裂是每一拍向外掃出的氣刃。 */
  var _stormShells = Object.create(null);
  function spawnStormShell(spec) {
    var variant = spec.variant || 'storm-barrier';
    var dur = Math.min(FX_ORBIT_MAX_SEC, Math.max(0.3, spec.dur || 4));
    var shell = _stormShells[variant];
    if (shell && !shell.done) {
      shell.dur = Math.min(FX_ORBIT_MAX_SEC, Math.max(shell.dur, shell.t + dur));
      return;
    }
    var theme = themeOf(spec);
    var god = (variant === 'storm-god');
    var rip = (variant === 'storm-rip');
    var node = new PIXI.Graphics();
    S.layers.fx.addChild(node);
    shell = { t: 0, dur: dur, done: false };
    _stormShells[variant] = shell;
    var c1 = cssColorToInt(theme.c1, 0x86efac);
    var c2 = cssColorToInt(god ? '#ffe9a3' : theme.c2, 0xffffff);
    addFx({
      node: node,
      update: function (dt) {
        shell.t += dt;
        var p = playerPos();
        node.x = p.x; node.y = p.y - 24;
        var fade = shell.t > shell.dur - 0.4 ? Math.max(0, (shell.dur - shell.t) / 0.4) : 1;
        var ph = shell.t * (god ? 7 : 4.2);
        node.clear();
        if (rip) {
          // 撕裂：一圈向外擴張的氣刃（每一拍一次，短促）
          var k = Math.min(1, shell.t / Math.max(0.1, shell.dur));
          for (var ri = 0; ri < 6; ri++) {
            var ra = ph + ri * Math.PI / 3;
            var rr = 26 + k * 34;
            node.ellipse(Math.cos(ra) * rr, Math.sin(ra) * rr * 0.62, 9, 3.4)
              .fill({ color: c2, alpha: 0.7 * (1 - k) });
          }
          return shell.t < shell.dur;
        }
        // 屏障：三層高度不同的旋風環，繞著角色轉
        for (var i = 0; i < 3; i++) {
          var yy = -6 + i * 16;
          var rx = 30 + Math.sin(ph + i) * 5;
          node.ellipse(0, yy, rx, 9).stroke({ color: i === 1 ? c2 : c1, width: 2.5, alpha: (god ? 0.9 : 0.6) * fade });
          var sa = ph * 1.6 + i * 2.1;
          node.circle(Math.cos(sa) * rx, yy + Math.sin(sa) * 9 * 0.5, god ? 3.6 : 2.6)
            .fill({ color: c2, alpha: 0.9 * fade });
        }
        if (god) {
          node.ellipse(0, 6, 40, 46).stroke({ color: c2, width: 2, alpha: 0.35 * fade });
        }
        if (shell.t >= shell.dur) {
          shell.done = true;
          if (_stormShells[variant] === shell) delete _stormShells[variant];
        }
        return shell.t < shell.dur;
      }
    }, 2, (FX_ORBIT_MAX_SEC + 1) * 1000);
  }

  function spawnIceField(spec) {
    var a = spec && spec.area;
    if (!a || !isFinite(a.x) || !isFinite(a.y)) return null;
    var variant = spec.variant;
    if (variant === 'water-tornado' || variant === 'wind-tornado') {
      return spawnFirePillar(a, spec);
    }
    var isRect = (variant === 'blizzard');
    var isHoming = (variant === 'ice-arrow-homing' || variant === 'wind-blade-homing');
    var w = isRect ? Math.max(24, Number(a.w) || 120) : Math.max(10, (Number(a.r) || 30) * 2);
    var h = isRect ? Math.max(24, Number(a.h) || 120) : w;
    var key = fieldVfxKey(a, variant);
    if (!key) return null;
    var holdMs = Math.max(520, Number(spec.dur || 0.4) * 2400);
    var current = _iceFieldFx[key];
    if (current && !current.dead && current.node && !current.node.destroyed) {
      /* 追跡風刃／追蹤冰箭的傷害位置由模擬層 area.x/y 定義；畫面沿事件帶來的
         航向與速度自走，再把殘差修正回這個座標，不另走一條獨立的追擊路徑。
         暴風雪的圓心恆等於玩家，由 update 每幀直接貼錨點。 */
      if (variant !== 'blizzard') fieldMotionAim(current, a, w, h);
      current.expiresAt = nowMs() + holdMs;
      return current;
    }
    var node = new PIXI.Container();
    var g = new PIXI.Graphics();
    node.addChild(g);
    // 暴風雪是壟罩地面的雲霧 → zone 層；水龍捲與冰箭是立體物件 → fx 層
    if (isHoming) attachAirFx(node); else (isRect ? S.layers.zone : S.layers.fx).addChild(node);
    var fx = fieldMotionInit({
      node: node, variant: variant, t: 0,
      expiresAt: nowMs() + holdMs, key: key, dead: false, windAngle: null
    }, a, w, h);
    _iceFieldFx[key] = fx;
    var flakeAt = 0;
    /* 追蹤中的冰箭／風刃是「飛行物本體」，配色必須與飛出去的那一支相同；
       只有真正的場域（暴風雪／水龍捲）才用場域自己的冰霧色。 */
    var fieldTheme = variant === 'wind-blade-homing' ? themeOf({ elem: 'wind' })
      : (variant === 'ice-arrow-homing' ? themeOf({ elem: 'ice' }) : ICE_FIELD_THEME);
    var c1 = cssColorToInt(fieldTheme.c1, 0x7dd3fc);
    var c2 = cssColorToInt(fieldTheme.c2, 0xe0f2fe);
    var glow = cssColorToInt(fieldTheme.glow, 0x22d3ee);
    /* 冰箭的加色光暈：與飛行中的冰箭同一組（spawnProjectile 的 glow），
       否則同一支箭在轉入追擊的瞬間會突然變暗。 */
    var homingGlow = null;
    if (variant === 'ice-arrow-homing') {
      homingGlow = new PIXI.Sprite(glowTexture());
      homingGlow.anchor.set(0.5);
      homingGlow.tint = glow;
      homingGlow.alpha = 0.8;
      homingGlow.scale.set(0.9);
      homingGlow.blendMode = 'add';
      node.addChildAt(homingGlow, 0);
    }

    addFx({
      node: node,
      update: function (dt) {
        fx.t += dt;
        if (fx.variant === 'blizzard') {
          /* 暴風雪的權威錨點是畫面中的玩家，而不是上一個事件的座標。
             playerPos() 已經使用角色的渲染內插座標，因此這裡每幀同步即可。 */
          fieldMotionAnchor(fx, playerPos());
          fieldMotionStep(fx, dt);
        } else {
          /* 傷害場域和追蹤特效共用模擬層的運動語意：畫面沿同一條航向自走、
             再把殘差修正回權威座標，不自行挑目標，避免顯示位置與判定範圍脫節。 */
          fieldMotionStep(fx, dt);
        }
        node.x = fx.x; node.y = fx.y;
        // 追擊中的飛行物一律朝著自己正在飛的方向（冰箭與風刃同一套）
        node.rotation = isHoming ? fieldVfxWindAngleStep(fx, dt) : 0;
        var left = fx.expiresAt - nowMs();
        var fade = left < 420 ? Math.max(0, left / 420) : 1;
        var phase = fx.t * 2.2;
        if (homingGlow) homingGlow.alpha = 0.8 * fade;
        g.clear();

        if (fx.variant === 'blizzard') {
          /* 藍色雲霧壟罩：地面判定是正方形，顯示比照沼澤壓低高度畫成橫向長方形，
             才不會看起來像一塊立起來的板子。 */
          var visualH = Math.max(20, fx.h * MIRE_VISUAL_HEIGHT_RATIO);
          var rx = fx.w * 0.5, ry = visualH * 0.5;
          g.rect(-rx, -ry, fx.w, visualH).fill({ color: c1, alpha: 0.2 * fade });
          g.rect(-rx, -ry, fx.w, visualH).stroke({ width: 3, color: glow, alpha: 0.5 * fade });
          // 橫向飄動的雲層：固定波形，避免逐幀閃爍
          for (var ci = 0; ci < 3; ci++) {
            var cy = -ry * 0.5 + ci * ry * 0.5;
            var path = g.moveTo(-rx * 0.86, cy);
            for (var si = 1; si <= 7; si++) {
              path = path.lineTo(-rx * 0.86 + fx.w * 0.123 * si,
                cy + Math.sin(phase * 0.7 + ci * 1.6 + si * 0.9) * ry * 0.12);
            }
            path.stroke({ color: c2, width: 2, alpha: 0.34 * fade });
          }
          // 持續降下的冰雪粒子（以固定相位＋落下量表示，不隨幀率改變密度）
          for (var fi = 0; fi < 10; fi++) {
            var fxx = (Math.sin(fi * 2.7) * 0.5) * fx.w * 0.92;
            var fall = (fx.t * (26 + fi * 3) + fi * 23) % Math.max(1, visualH);
            var fyy = -ry + fall;
            g.circle(fxx, fyy, 1.6 + (fi % 3) * 0.7).fill({ color: c2, alpha: 0.6 * fade });
          }
        } else if (fx.variant === 'water-tornado' || fx.variant === 'wind-tornado') {
          /* 水龍捲：由下往上收窄的漏斗，以同心橢圓堆疊表示旋轉。 */
          var tr = fx.w * 0.5;
          g.circle(0, 0, tr).fill({ color: c1, alpha: 0.14 * fade });
          g.circle(0, 0, tr).stroke({ width: 2, color: glow, alpha: 0.5 * fade });
          for (var li = 0; li < 5; li++) {
            var u = li / 5;
            var lr = tr * (1 - u * 0.72);
            var ly = -tr * 1.5 * u;
            var spin = phase * 1.6 + li * 0.8;
            g.ellipse(Math.cos(spin) * lr * 0.16, ly, lr, lr * 0.34)
              .stroke({ width: 2.4, color: li % 2 ? c2 : glow, alpha: (0.62 - u * 0.3) * fade });
          }
        } else if (fx.variant === 'wind-blade-homing') {
          /* 追跡風刃只改變移動方式，不改變外形：小型半月風刃沿目前追蹤方向旋轉。 */
          drawWindCrescent(g, Math.max(8, fx.w), Math.max(5, fx.w * 0.38),
            themeOf({ elem: 'wind' }), fade);
        } else {
          /* 追蹤冰箭＝剛才那支冰箭換了飛法，外形必須仍是冰箭本體的菱形冰晶，
             不能改畫成圓球（那會看起來像另外多射出一種東西）。
             尺寸取模擬層的接觸半徑：菱形半高＝判定半徑。 */
          drawIceShard(g, Math.max(5, fx.w * 0.5) / 11, c1, c2, fade);
        }

        flakeAt += dt;
        if (fx.variant !== 'wind-blade-homing' && !REDUCED_MOTION && flakeAt > 0.3 && fade > 0.4) {
          flakeAt = 0;
          spawnParticles(fx.x + (Math.random() - 0.5) * fx.w * 0.6,
            fx.y + (Math.random() - 0.5) * fx.h * 0.4, 2, fieldTheme, 0.8, 0.5);
        }
        if (nowMs() >= fx.expiresAt) {
          fx.dead = true;
          if (_iceFieldFx[key] === fx) delete _iceFieldFx[key];
          return false;
        }
        return true;
      }
    }, 2, ICE_FIELD_MAX_LIFE_SEC * 1000);
    return fx;
  }

  /* 雷球（新版技能 thunderorb）：會飛的球體場域。
     模擬層每 0.35 秒送一次事件，帶上 area（x／y／r）與同一顆球的 id；
     顯示層按 id 合併節點、每次事件設定最新座標目標，再以事件間隔內插到目標；
     球會不會飛、飛多快仍完全由模擬層決定，顯示層只補畫面，不改傷害範圍。 */
  var _thunderOrbFx = Object.create(null);
  var THUNDER_ORB_MAX_LIFE_SEC = 14;
  var THUNDER_SHOCK_THEME = { c1: '#2563eb', c2: '#dbeafe', glow: '#60a5fa' };
  function spawnThunderOrbField(spec) {
    var a = spec && spec.area;
    if (!a || !isFinite(a.x) || !isFinite(a.y)) return null;
    var key = a.id || [Math.round(a.x), Math.round(a.y)].join(':');
    var holdMs = Math.max(520, Number(spec.dur || 0.35) * 2400);
    var current = _thunderOrbFx[key];
    if (current && !current.dead && current.node && !current.node.destroyed) {
      /* 半徑走與長寬同一條逼近曲線（fx.w 就是雷球的半徑），擴增才不會一拍跳一級。 */
      var rNow = Math.max(8, Number(a.r) || current.toW);
      fieldMotionAim(current, a, rNow, rNow);
      current.expiresAt = nowMs() + holdMs;
      return current;
    }
    var node = new PIXI.Container();
    var g = new PIXI.Graphics();
    node.addChild(g);
    attachAirFx(node);
    var orbR = Math.max(8, Number(a.r) || 30);
    var fx = fieldMotionInit({
      node: node, t: 0, expiresAt: nowMs() + holdMs, key: key, dead: false
    }, a, orbR, orbR);
    _thunderOrbFx[key] = fx;
    addFx({
      node: node,
      update: function (dt) {
        fx.t += dt;
        fieldMotionStep(fx, dt);
        node.x = fx.x;
        node.y = fx.y - 10;                 // 略高於腳底，看起來是懸在空中的球
        var left = fx.expiresAt - nowMs();
        var fade = left < 260 ? Math.max(0, left / 260) : 1;
        var r = fx.w;
        var pulse = 1 + Math.sin(fx.t * 9) * 0.06;
        g.clear();
        g.circle(0, 0, r * pulse).fill({ color: 0x1d4ed8, alpha: 0.24 * fade });
        g.circle(0, 0, r * 0.62 * pulse).fill({ color: 0x60a5fa, alpha: 0.5 * fade });
        g.circle(0, 0, r * 0.3 * pulse).fill({ color: 0xffffff, alpha: 0.8 * fade });
        /* 表面電弧：折點以 t 推進（不用亂數，否則每幀重抽會變成閃爍雜訊）。 */
        for (var ai = 0; ai < 4; ai++) {
          var base = fx.t * (2.2 + ai * 0.6) + ai * 1.7;
          var px = Math.cos(base) * r, py = Math.sin(base) * r * 0.72;
          for (var seg = 1; seg <= 3; seg++) {
            var ang = base + seg * (0.9 + Math.sin(fx.t * 3 + ai) * 0.25);
            var rad = r * (1 - seg * 0.18);
            var nx = Math.cos(ang) * rad, ny = Math.sin(ang) * rad * 0.72;
            g.moveTo(px, py).lineTo(nx, ny)
              .stroke({ color: seg === 1 ? 0xffffff : 0x93c5fd, width: Math.max(1, 2 - seg * 0.4), alpha: 0.7 * fade });
            px = nx; py = ny;
          }
        }
        if (nowMs() >= fx.expiresAt) {
          fx.dead = true;
          if (_thunderOrbFx[key] === fx) delete _thunderOrbFx[key];
          return false;
        }
        return true;
      }
    }, 2, THUNDER_ORB_MAX_LIFE_SEC * 1000);
    return fx;
  }

  /* 雷殞天落（thunderorb T7）：巨大雷球從天而降，落地炸出藍色衝擊波。
     與殞石共用「落下時間＝模擬層的 travelMs」的約定，畫面到地與傷害結算同一刻。 */
  function spawnThunderFall(spec, targetId, delaySec) {
    if (typeof targetId === 'string' && !vfxTargetLiveForSpec(spec, targetId)) return;
    var to = (spec.area && isFinite(spec.area.x) && isFinite(spec.area.y))
      ? { x: spec.area.x, y: spec.area.y } : posOf(targetId);
    if (!to || !isFinite(to.x)) return;
    var radius = (spec.area && Number(spec.area.r) > 0) ? Number(spec.area.r) : 90;
    var from = { x: to.x + (Math.random() * 36 - 18), y: to.y - S.H * 0.7 };
    var dur = Math.max(0.35, ((spec.travelMs && spec.travelMs[0]) || 700) / 1000);
    spawnTargetTelegraph(spec, to.x, to.y, radius, delaySec, dur, targetId);
    var node = new PIXI.Container();
    var g = new PIXI.Graphics();
    node.addChild(g);
    attachAirFx(node);
    var t = -(Math.max(0, delaySec || 0)), landed = false;
    var targetGuard = typeof targetId === 'string' ? function () {
      return vfxTargetLiveForSpec(spec, targetId);
    } : null;
    var orbR = Math.max(16, radius * 0.32);
    addFx({
      node: node,
      update: function (dt) {
        if (typeof targetId === 'string' && !vfxTargetLiveForSpec(spec, targetId)) return false;
        t += dt;
        if (t < 0) { node.visible = false; return true; }
        node.visible = true;
        var k = Math.min(1, t / dur);
        node.x = lerp(from.x, to.x, k);
        node.y = lerp(from.y, to.y, k);
        g.clear();
        g.circle(0, 0, orbR).fill({ color: 0x1d4ed8, alpha: 0.34 });
        g.circle(0, 0, orbR * 0.62).fill({ color: 0x60a5fa, alpha: 0.62 });
        g.circle(0, 0, orbR * 0.3).fill({ color: 0xffffff, alpha: 0.9 });
        for (var ai = 0; ai < 3; ai++) {
          var ang = t * 7 + ai * 2.1;
          g.moveTo(Math.cos(ang) * orbR, Math.sin(ang) * orbR)
            .lineTo(Math.cos(ang + 2.4) * orbR * 0.7, Math.sin(ang + 2.4) * orbR * 0.7)
            .stroke({ color: 0xffffff, width: 2, alpha: 0.7 });
        }
        if (k >= 1 && !landed) {
          landed = true;
          spawnImpact(to.x, to.y, spec, true, targetGuard);
          spawnFireShockwave(to.x, to.y, radius, THUNDER_SHOCK_THEME, targetGuard);
          addShake(6, spec);
          if (typeof targetId === 'string') hitReact(targetId, spec.elem || 'lightning', true);
        }
        return t < dur + 0.2;
      }
    }, 2, (dur + (delaySec || 0)) * 1000 + 900);
  }

  function spawnRiser(x, y, theme, glyph) {
    var node;
    if (glyph && Math.random() < 0.4) {
      node = new PIXI.Text({ text: glyph, style: { fontSize: 13 } });
      node.anchor.set(0.5);
    } else {
      node = new PIXI.Graphics();
      node.circle(0, 0, 2).fill(theme.c1);
      node.blendMode = 'add';
    }
    node.x = x; node.y = y;
    attachAirFx(node);
    var t = 0;
    addFx({
      node: node,
      update: function (dt) {
        t += dt;
        node.y -= 34 * dt;
        node.alpha = 1 - t / 0.9;
        return t < 0.9;
      }
    }, 0);
  }

  /* 天降（rain）＋流星（meteor 變體） */
  function spawnRain(rect, spec) {
    if (!rect) {
      var targetId = spec.targets && spec.targets.length ? spec.targets[0] : null;
      var target = targetId ? posOf(targetId) : null;
      rect = target && isFinite(target.x) && isFinite(target.y)
        ? { x: target.x - 96, y: target.y - 120, w: 192, h: 240 }
        : { x: S.W * 0.4, y: S.H * 0.2, w: S.W * 0.4, h: S.H * 0.5 };
    }
    var theme = themeOf(spec);
    if (spec.variant === 'meteor') {
      spawnMeteor(rect, spec);
      return;
    }
    var n = REDUCED_MOTION ? 2 : 5;
    for (var i = 0; i < n; i++) {
      (function (idx) {
        var node;
        if (spec.elem) {
          node = projectileCore(spec, theme);
          node.scale.set(0.82);
        } else {
          node = new PIXI.Text({ text: spec.glyph || '❄', style: { fontSize: 16 } });
          node.anchor.set(0.5);
        }
        var tx = rect.x + Math.random() * rect.w;
        var ty = rect.y + Math.random() * rect.h;
        /* 雷殞石反算螢幕上方起點；其餘雨落仍使用目標上方的世界座標。 */
        var from = spec.variant === 'thunder-fall' ? skyEntryPoint() : null;
        from = from ? { x: from.x, y: screenToGroundY(from.y) } : { x: tx + 40, y: ty - S.H * 0.6 };
        node.x = from.x; node.y = from.y;
        attachAirFx(node);
        var t = -(idx * 0.08), dur = 0.5;
        addFx({
          node: node,
          update: function (dt) {
            t += dt;
            if (t < 0) return true;
            var k = Math.min(1, t / dur);
            node.x = lerp(from.x, tx, k);
            node.y = lerp(from.y, ty, k);
            if (k >= 1) { spawnImpact(tx, ty, spec, false); return false; }
            return true;
          }
        }, 1);
      })(i);
    }
  }
  function spawnMeteorProjectile(spec, theme, from, to, scale, dur, delaySec, onArrive) {
    var node = new PIXI.Container();
    /* 隕石只保留 Phaser white flare emitter，不再額外疊一層非範例光暈。 */
    var flame = flameProjectile(theme, scale && scale < 1, METEOR_SIZE_SCALE);
    node.addChild(flame);
    node.scale.set(scale || 1);
    node.x = from.x; node.y = from.y;
    node.rotation = Math.atan2(to.y - from.y, to.x - from.x);
    attachAirFx(node);
    var t = -(Math.max(0, delaySec || 0)), arrived = false;
    addFx({
      node: node,
      update: function (dt) {
        t += dt;
        if (t < 0) { node.visible = false; return true; }
        node.visible = true;
        var k = Math.min(1, t / dur);
        node.x = lerp(from.x, to.x, k);
        node.y = lerp(from.y, to.y, k);
        if (flame && flame._flameUpdate) flame._flameUpdate(dt);
        if (k >= 1) {
          if (!arrived) {
            arrived = true;
            if (onArrive) onArrive(to.x, to.y);
          }
          if (flame) flame._flameStop = true;
          return t < dur + 0.45;
        }
        return true;
      }
    }, scale && scale < 1 ? 0 : 2, dur * 1000 + (delaySec || 0) * 1000 + 800);
  }

  function spawnTargetTelegraph(spec, cx, cy, radius, delaySec, durationSec, targetId) {
    radius = Number(radius);
    if (!isFinite(radius) || radius <= 0) radius = 90;
    radius = Math.max(36, radius);
    var isLightning = spec && spec.variant === 'thunder-fall';
    var colors = isLightning
      ? { fill: 0x2563eb, border: 0x60a5fa }
      : { fill: 0xdc2626, border: 0xf87171 };
    var g = new PIXI.Graphics();
    g.x = cx; g.y = cy;
    S.layers.zone.addChild(g);
    var t = -(Math.max(0, delaySec || 0));
    var dur = Math.max(0.28, durationSec || 0.7);
    addFx({
      node: g,
      update: function (dt) {
        if (typeof targetId === 'string' && !vfxTargetLiveForSpec(spec, targetId)) return false;
        t += dt;
        if (t < 0) { g.visible = false; return true; }
        g.visible = true;
        var k = Math.min(1, t / dur);
        var fade = k > 0.84 ? Math.max(0, (1 - k) / 0.16) : 1;
        var pulse = 1 + Math.sin(t * 5.5) * 0.025;
        g.clear();
        g.ellipse(0, 0, radius * pulse, radius * 0.52 * pulse)
          .fill({ color: colors.fill, alpha: 0.16 * fade })
          .stroke({ color: colors.border, width: 2.5, alpha: 0.82 * fade });
        return t < dur;
      }
    }, 1, (dur + (delaySec || 0)) * 1000 + 500);
  }

  function spawnMeteor(rect, spec) {
    var theme = themeOf(spec);
    var cx = rect.x + rect.w / 2, cy = rect.y + rect.h / 2;
    var run = (typeof VFX_METEOR_DROP_RUN === 'number' && VFX_METEOR_DROP_RUN > 0)
      ? VFX_METEOR_DROP_RUN : 180;
    var rise = run * Math.tan(
      (typeof VFX_METEOR_DROP_ANGLE_RAD === 'number') ? VFX_METEOR_DROP_ANGLE_RAD : Math.PI / 3);
    var skyFrom = skyEntryPoint();
    var mainFrom = skyFrom ? { x: skyFrom.x, y: screenToGroundY(skyFrom.y) } : { x: cx + run, y: cy - rise };
    var meteorTravel = (spec.travelMs && spec.travelMs[0]) || 500;
    /* 與 DOM vfxMeteor、技能傷害浮字相同：殞石固定慢 30%。 */
    var dur = Math.min(1.15, Math.max(0.7, meteorTravel / 1000 / VFX_METEOR_SPEED_MULTIPLIER));
    var shockTheme = { c1: '#9f1d12', c2: '#f05a13', glow: '#d62f12' };
    spawnTargetTelegraph(spec, cx, cy, rectRadius(rect), 0, dur);
    spawnMeteorProjectile(spec, theme, mainFrom, { x: cx, y: cy }, 1, dur, 0, function () {
      /* 強化爆點本身就是這顆殞石唯一一次 Canvas 鏡頭晃動。 */
      spawnImpact(cx, cy, spec, true);
      /* 把殞石落地震動提高到可見強度；同一個到達回呼只執行一次。 */
      addShake(8, spec);
      addMeteorCameraShake();
      spawnFireShockwave(cx, cy, rectRadius(rect), shockTheme);
    });
    var smallOffsets = [-0.22, -0.04, 0.16, 0.32];
    var smallTheme = { c1: '#ef4b16', c2: '#ffd166', glow: '#ff7a1a' };
    for (var si = 0; si < smallOffsets.length; si++) {
      var ratio = 0.78 + si * 0.12;
      var smallSky = skyEntryPoint();
      var smallFrom = smallSky ? { x: smallSky.x, y: screenToGroundY(smallSky.y) } : {
        x: cx + run * ratio,
        y: cy - rise * ratio + smallOffsets[si] * run
      };
      var delaySec = (36 + si * 42) / 1000;
      var smallDur = Math.max(0.18, dur - delaySec - 0.02);
      spawnMeteorProjectile(spec, smallTheme, smallFrom, { x: cx, y: cy }, 0.52, smallDur, delaySec, null);
    }
  }
  /* ---- 超神進化【地爆天星】----
     落下前的黑影、垂直落下的超巨型殞石、落地的全場爆發。
     三者都以**玩家世界座標**為錨點：鏡頭永遠對準玩家，因此那就是畫面正中央，
     放在 world 底下的 zone／fx 層才會被實體與飄字正確地蓋在上面（overlay 會蓋住敵人）。 */
  function starfallAnchor() {
    var p = playerPos();
    return (p && isFinite(p.x) && isFinite(p.y)) ? p : { x: 0, y: 0 };
  }

  /* 黑影：由一小點擴大到蓋滿全場。橢圓只畫一次，之後只動 scale／alpha——
     逐幀 clear() 的 Graphics 是本專案量測過的主要渲染成本，等比放大沒有理由每幀重畫。 */
  function spawnStarfallShadow(spec) {
    var dur = Math.max(0.3, Number(spec.dur) || 5);
    var g = new PIXI.Graphics();
    g.ellipse(0, 0, S.W * 0.62, S.H * 0.62).fill({ color: 0x000000, alpha: 1 });
    var anchor = starfallAnchor();
    g.x = anchor.x; g.y = anchor.y;
    g.scale.set(0.04);
    g.alpha = 0;
    S.layers.zone.addChild(g);
    var t = 0;
    addFx({
      node: g,
      update: function (dt) {
        t += dt;
        var k = Math.min(1, t / dur);
        var a = starfallAnchor();
        g.x = a.x; g.y = a.y;
        /* 先慢後快：前段只是一小塊影子，最後一秒才整片壓下來 */
        var e = k * k;
        g.scale.set(0.04 + e * 0.96);
        g.alpha = 0.10 + 0.45 * k;
        return t < dur;
      }
    }, 1, dur * 1000 + 400);
  }

  /* 殞石正前方的火焰衝擊波（設計指定）：只畫一次，靠 scale／alpha 脈動。 */
  function starfallBowShock(radius) {
    var g = new PIXI.Graphics();
    g.ellipse(0, 0, radius * 0.95, radius * 0.34).fill({ color: 0xd9531e, alpha: 0.20 });
    for (var i = 0; i < 3; i++) {
      g.ellipse(0, i * radius * 0.16, radius * (1 - i * 0.18), radius * (0.34 - i * 0.07))
        .stroke({ color: i === 0 ? 0xffb257 : 0xe0451a, width: 4 - i, alpha: 0.85 - i * 0.2 });
    }
    return g;
  }

  /* 超巨型殞石：由正上方垂直落下（不是一般殞石的 60° 斜線），
     體積 sizeMult 倍、下墜時間由模擬層帶來（已經是一般殞石的兩倍＝速度一半）。 */
  function spawnStarfallMeteor(spec) {
    var travel = (spec.travelMs && spec.travelMs[0]) || 1400;
    var dur = Math.max(0.3, travel / 1000);
    var sizeMult = Math.max(1, Number(spec.sizeMult) || 3);
    var anchor = starfallAnchor();
    var drop = Math.max(S.H, 480) * 1.15;
    var theme = { c1: '#a11208', c2: '#e0451a', glow: '#5c0a06' };
    var node = new PIXI.Container();
    var flame = flameProjectile(theme, false, METEOR_SIZE_SCALE * sizeMult, PIXI_FLARE_COLORS_STARFALL);
    node.addChild(flame);
    /* 火焰衝擊波在飛行方向的正前方（垂直落下＝正下方）。 */
    var shockR = 46 * sizeMult;
    var shock = starfallBowShock(shockR);
    shock.y = shockR * 0.62;
    node.addChild(shock);
    node.x = anchor.x; node.y = anchor.y - drop;
    attachAirFx(node);
    var t = 0, arrived = false;
    addFx({
      node: node,
      update: function (dt) {
        t += dt;
        var k = Math.min(1, t / dur);
        var a = starfallAnchor();
        node.x = a.x;
        node.y = lerp(a.y - drop, a.y, k);
        if (flame && flame._flameUpdate) flame._flameUpdate(dt);
        if (shock) {
          var pulse = 1 + Math.sin(t * 15) * 0.08;
          shock.scale.set(pulse * (0.7 + 0.3 * k), pulse * (0.7 + 0.3 * k));
          shock.alpha = k >= 1 ? 0 : 0.55 + 0.45 * k;
        }
        if (k >= 1) {
          if (!arrived) {
            arrived = true;
            spawnImpact(a.x, a.y, spec, true);
            addShake(14, spec);
            addMeteorCameraShake();
            spawnFireShockwave(a.x, a.y, shockR * 2.4,
              { c1: '#5c0a06', c2: '#e0451a', glow: '#a11208' });
          }
          if (flame) flame._flameStop = true;
          return t < dur + 0.45;
        }
        return true;
      }
    }, 2, dur * 1000 + 900);
  }

  function spawnFireShockwave(cx, cy, radius, theme, targetGuard) {
    var g = new PIXI.Graphics();
    g.x = cx; g.y = cy;
    S.layers.fx.addChild(g);
    var t = 0, dur = 0.86;
    radius = Number(radius);
    if (!isFinite(radius) || radius <= 0) radius = 80;
    var burst = [];
    var burstCount = REDUCED_MOTION ? 9 : 18;
    for (var bi = 0; bi < burstCount; bi++) {
      burst.push({
        angle: Math.PI * 2 * (bi / burstCount) + (bi % 3) * 0.12,
        distance: radius * (0.42 + (bi % 5) * 0.075),
        size: 2 + (bi % 3) * 1.2,
        delay: (bi % 5) * 0.018
      });
    }
    addFx({
      node: g,
      update: function (dt) {
        if (targetGuard && !targetGuard()) return false;
        t += dt;
        var k = t / dur;
        g.clear();
        var flashK = Math.min(1, t / 0.18);
        g.ellipse(0, 0, 11 + radius * 0.22 * flashK, 5 + radius * 0.07 * flashK)
          .fill({ color: theme.c2, alpha: 0.3 * (1 - flashK) });
        for (var ri = 0; ri < 3; ri++) {
          var rk = Math.max(0, Math.min(1, (k - ri * 0.075) / 0.925));
          if (rk <= 0) continue;
          var ringAlpha = 0.92 * (1 - rk);
          g.ellipse(0, 0, 10 + radius * rk * (0.78 + ri * 0.16),
            4 + radius * rk * (0.22 + ri * 0.05))
            .stroke({ color: ri === 0 ? theme.c2 : theme.c1,
              width: Math.max(1, 5 - rk * 4), alpha: ringAlpha });
        }
        for (var pi = 0; pi < burst.length; pi++) {
          var bp = burst[pi];
          var pk = Math.max(0, Math.min(1, (t - bp.delay) / 0.62));
          if (pk <= 0) continue;
          var px = Math.cos(bp.angle) * bp.distance * pk;
          var py = Math.sin(bp.angle) * bp.distance * pk * 0.48 + 28 * pk * pk - 10;
          /* 橢圓火舌向外噴散，避免震波只像圓點粒子。 */
          g.ellipse(px, py, Math.max(0.5, bp.size * 0.65 * (1 - pk)),
            Math.max(1, bp.size * 1.8 * (1 - pk)))
            .fill({ color: pi % 2 ? theme.c1 : theme.c2, alpha: 0.95 * (1 - pk) });
        }
        return t < dur;
      }
    }, 1);
  }

  /* 火龍捲／火牆消失時的烈焰衝擊，沿用殞石震波的徑向粒子骨架，
     但以獨立色票呈現場域消失的爆炸衝擊波。 */
  function spawnFirePillarShockwave(cx, cy, radius) {
    spawnFireShockwave(cx, cy, radius, {
      c1: '#7d1708', c2: '#ffb21c', glow: '#ff3b0a'
    });
  }

  /* 冰霜新星的範圍本體：傷害判定仍由模擬層的 area.r 負責，
     這裡只用同一個半徑畫成逐幀擴散的圓，避免沿用矩形包絡。 */
  function spawnFrostNovaArea(spec) {
    var a = spec && spec.area;
    var center = a && isFinite(a.x) && isFinite(a.y)
      ? { x: Number(a.x), y: Number(a.y) } : playerPos();
    if (!center || !isFinite(center.x) || !isFinite(center.y)) return;
    var radius = a && Number(a.r) > 0 ? Number(a.r) : 90;
    var theme = themeOf(spec);
    var g = new PIXI.Graphics();
    g.x = center.x;
    g.y = center.y;
    S.layers.zone.addChild(g);
    var t = 0;
    var dur = Math.max(0.32, Math.min(0.8, Number(spec.dur) || 0.5));
    addFx({
      node: g,
      update: function (dt) {
        t += dt;
        var k = Math.min(1, t / dur);
        var ease = k * k * (3 - 2 * k);
        var r = radius * (0.22 + ease * 0.82);
        var alpha = (1 - k) * 0.72;
        g.clear();
        g.circle(0, 0, r).fill({ color: cssColorToInt(theme.c1, 0x7dd3fc), alpha: alpha * 0.24 });
        g.circle(0, 0, r).stroke({ color: cssColorToInt(theme.c2, 0xe0f2fe), width: 3, alpha: alpha });
        g.circle(0, 0, r * 0.72).stroke({ color: cssColorToInt(theme.glow, 0x22d3ee), width: 2, alpha: alpha * 0.62 });
        return t < dur;
      }
    }, 1);
  }

  /* 我方增益／敵身詛咒 */
  function spawnAreaFlash(rect, theme) {
    if (!rect) return;
    var g = new PIXI.Graphics();
    S.layers.zone.addChild(g);
    var t = 0, dur = 0.5;
    addFx({
      node: g,
      update: function (dt) {
        t += dt;
        var k = t / dur;
        g.clear();
        g.roundRect(rect.x, rect.y, rect.w, rect.h, 10)
          .fill({ color: theme.c1, alpha: 0.32 * (1 - k) });
        return t < dur;
      }
    }, 1);
  }

  function spawnSelfBuff(spec) {
    var p = playerPos();
    var theme = themeOf(spec);
    var g = new PIXI.Graphics();
    g.x = p.x; g.y = p.y;
    S.layers.fx.addChild(g);
    var t = 0, dur = 0.7;
    addFx({
      node: g,
      update: function (dt) {
        t += dt;
        var k = Math.min(1, t / dur);
        g.clear();
        g.ellipse(0, -8 - k * 40, 40 * (1 - k * 0.3), 12 * (1 - k * 0.3))
          .stroke({ color: theme.c1, width: 3, alpha: 1 - k });
        return t < dur;
      }
    }, 1);
    spawnRiser(p.x - 14, p.y - 30, theme, spec.glyph);
    spawnRiser(p.x + 14, p.y - 44, theme, spec.glyph);
  }
  function spawnCurse(targetId, spec, delaySec) {
    var theme = themeOf(spec);
    var node = new PIXI.Text({
      text: spec.glyph || '🌀',
      style: { fontSize: 22 }
    });
    node.anchor.set(0.5);
    S.layers.fx.addChild(node);
    var t = -(delaySec || 0), dur = 0.9;
    addFx({
      node: node,
      update: function (dt) {
        t += dt;
        node.visible = t >= 0;
        if (t < 0) return true;
        var to = posOf(targetId);
        node.x = to.x; node.y = to.y - 14 - t * 16;
        node.alpha = 1 - t / dur;
        node.rotation = Math.sin(t * 8) * 0.3;
        if (t > 0.1 && !node._hit) {
          node._hit = true;
          hitReact(targetId, spec.elem, false, isBloodbladeNoHitJoltSpec(spec));
        }
        return t < dur;
      }
    }, 1);
  }

  /* 旋風／劍刃風暴（cyclone / bladestorm 變體） */
  function spawnCyclone(rect, spec) {
    if (!rect) return;
    var theme = themeOf(spec);
    var node = new PIXI.Container();
    node.x = rect.x + rect.w / 2; node.y = rect.y + rect.h / 2;
    S.layers.fx.addChild(node);
    var blades = [];
    for (var i = 0; i < 3; i++) {
      var b = new PIXI.Graphics();
      b.arc(0, 0, Math.min(rect.w, rect.h) * 0.32, -0.8, 0.4)
        .stroke({ color: theme.c1, width: 5, alpha: 0.9, cap: 'round' });
      b.rotation = i * (Math.PI * 2 / 3);
      node.addChild(b);
      blades.push(b);
    }
    var t = 0, dur = Math.min(FX_AURA_MAX_SEC, Math.max(0.8, spec.dur || 1.6));
    addFx({
      node: node,
      update: function (dt) {
        t += dt;
        node.rotation += dt * 9;
        node.alpha = t > dur - 0.3 ? (dur - t) / 0.3 : 1;
        return t < dur;
      }
    }, 2, dur * 1000 + 500);
  }
  function spawnBladestorm(rect, spec) {
    if (!rect) return;
    var n = REDUCED_MOTION ? 2 : 5;
    for (var i = 0; i < n; i++) {
      (function (idx) {
        setTimeout(function () {
          if (fxGate(spec)) return;
          spawnSlash(rect.x + Math.random() * rect.w, rect.y + Math.random() * rect.h, spec, true);
        }, idx * 90);
      })(i);
    }
  }

  /* 火龍捲（pillar 變體）：真正的地板場域。每次傷害事件只更新同一道火龍捲的
     座標與保留時間，不再以受擊敵人為中心重播一根短矩形光柱。 */
  var _firePillarFx = Object.create(null);
  var FIRE_PILLAR_MAX_LIFE_SEC = 4.5;
  function spawnFirePillar(area, spec) {
    if (!area || !isFinite(area.x) || !isFinite(area.y)) return null;
    var isWater = spec && (spec.variant === 'water-tornado' || spec.elem === 'ice');
    var isWind = spec && spec.variant === 'wind-tornado';
    var key = (area.id || [Math.round(area.x), Math.round(area.y), Math.round(area.r || 0)].join(':')) +
      (isWater ? ':water' : (isWind ? ':wind' : ''));
    var holdMs = Math.max(900, Number(spec.dur || 0.5) * 2400);
    var current = _firePillarFx[key];
    if (current && !current.dead && current.node && !current.node.destroyed) {
      /* 直接指派座標＝每則事件瞬移一次。傳奇【追蹤烈焰】的火龍捲會追著敵人跑、
         超神【永劫火獄】的會游走，節拍又比追蹤場域慢得多，瞬移在畫面上就是
         每半秒跳一格。改走與其他移動場域同一套的推算自走＋連續修正。
         半徑（fx.w）同樣逐幀逼近，場域擴增不會一拍跳一級。 */
      var pillarR = Math.max(16, Number(area.r) || current.toW);
      fieldMotionAim(current, area, pillarR, pillarR);
      current.expiresAt = nowMs() + holdMs;
      return current;
    }

    var theme = isWater ? ICE_FIELD_THEME : themeOf(spec);
    var node = new PIXI.Container();
    var g = new PIXI.Graphics();
    node.addChild(g);
    S.layers.zone.addChild(node);
    var pillarR0 = Math.max(16, Number(area.r) || 28);
    var fx = fieldMotionInit({
      node: node, t: 0, expiresAt: nowMs() + holdMs, key: key, dead: false
    }, area, pillarR0, pillarR0);
    _firePillarFx[key] = fx;
    var particleAt = 0;

    var baseColor = isWater ? 0x0369a1 : (isWind ? 0x166534 : 0x7d1708);
    var strokeColor = isWater ? 0x38bdf8 : (isWind ? 0x86efac : 0xff6b19);
    var innerEllipseColor = isWater ? 0x7dd3fc : (isWind ? 0xbbf7d0 : 0xffb21c);
    var polyColor = isWater ? 0x0284c7 : (isWind ? 0x22c55e : 0xd93413);
    var ribbonInner = isWater ? 0xf0f9ff : (isWind ? 0xffffff : 0xffdf4d);
    var ribbonOdd = isWater ? 0x38bdf8 : (isWind ? 0x86efac : 0xff761c);
    var ribbonEven = isWater ? 0x7dd3fc : (isWind ? 0xbbf7d0 : 0xffa51d);
    var coreColor = isWater ? 0xf0f9ff : (isWind ? 0xffffff : 0xffffbd);
    var topFlameColor = isWater ? 0x38bdf8 : (isWind ? 0x4ade80 : 0xff6a17);

    addFx({
      node: node,
      update: function (dt) {
        fx.t += dt;
        fieldMotionStep(fx, dt);
        node.x = fx.x;
        node.y = fx.y;
        var radius = fx.w;                  // 判定半徑（逐幀逼近權威值）
        var fade = fx.expiresAt - nowMs() < 360 ? Math.max(0, (fx.expiresAt - nowMs()) / 360) : 1;
        var appear = Math.min(1, fx.t / 0.28);
        var h = Math.max(118, radius * 3.45) * appear;
        var baseW = Math.max(44, radius * 2.2) * appear;
        var topW = Math.max(18, radius * 0.62) * appear;
        var phase = fx.t * 4.2;
        g.clear();

        // 地面圈：把「傷害半徑」直接畫出來，讓玩家看得出場域邊界。
        g.ellipse(0, 4, baseW * 0.58, Math.max(8, radius * 0.34))
          .fill({ color: baseColor, alpha: 0.42 * fade })
          .stroke({ color: strokeColor, width: 2, alpha: 0.78 * fade });
        g.ellipse(0, 0, baseW * 0.46, Math.max(5, radius * 0.2))
          .fill({ color: innerEllipseColor, alpha: 0.32 * fade });

        // 外層火焰/水流軀幹：寬底、收尖頂，並以旋臂抖動取代硬直矩形。
        var silhouette = [
          -baseW * 0.55, 0, -baseW * 0.47, -h * 0.18, -baseW * 0.36, -h * 0.44,
          -topW * 0.52, -h * 0.78, -topW * 0.34, -h, topW * 0.34, -h,
          topW * 0.52, -h * 0.78, baseW * 0.36, -h * 0.44, baseW * 0.47, -h * 0.18,
          baseW * 0.55, 0
        ];
        g.poly(silhouette).fill({ color: polyColor, alpha: 0.52 * fade });

        // 多條向上旋繞的舌流，使用固定段數控制每幀成本。
        for (var ri = 0; ri < 4; ri++) {
          var pts = [];
          var inner = ri === 1 || ri === 2;
          for (var si = 0; si <= 6; si++) {
            var u = si / 6;
            var y = -h * u;
            var sway = Math.sin(phase + ri * 1.55 + u * 8.2) * baseW * (0.22 - u * 0.1);
            var x = sway + Math.cos(phase * 0.7 + ri) * baseW * 0.08;
            var width = Math.max(3, (baseW * (inner ? 0.12 : 0.18)) * (1 - u * 0.7));
            pts.push(x - width, y);
          }
          for (si = 6; si >= 0; si--) {
            u = si / 6;
            y = -h * u;
            sway = Math.sin(phase + ri * 1.55 + u * 8.2) * baseW * (0.22 - u * 0.1);
            x = sway + Math.cos(phase * 0.7 + ri) * baseW * 0.08;
            width = Math.max(3, (baseW * (inner ? 0.12 : 0.18)) * (1 - u * 0.7));
            pts.push(x + width, y);
          }
          g.poly(pts).fill({ color: inner ? ribbonInner : (ri % 2 ? ribbonOdd : ribbonEven),
            alpha: (inner ? 0.82 : 0.7) * fade });
        }

        // 高亮核心與頂端舌尖
        g.ellipse(0, -h * 0.4, Math.max(5, baseW * 0.12), Math.max(18, h * 0.34))
          .fill({ color: coreColor, alpha: 0.62 * fade });
        g.poly([-topW * 0.28, -h * 0.86, -topW * 0.08, -h * 1.12,
          topW * 0.04, -h * 0.92, topW * 0.3, -h * 1.02, topW * 0.18, -h * 0.72])
          .fill({ color: topFlameColor, alpha: 0.82 * fade });

        particleAt += dt;
        if (!REDUCED_MOTION && particleAt > 0.11 && fade > 0.45) {
          particleAt = 0;
          var sparkAngle = Math.random() * Math.PI * 2;
          var sparkX = Math.cos(sparkAngle) * baseW * (0.25 + Math.random() * 0.35);
          spawnParticles(fx.x + sparkX, fx.y - h * (0.35 + Math.random() * 0.5), 3, theme, 1.1, 0.7);
        }
        if (nowMs() >= fx.expiresAt) {
          fx.dead = true;
          if (_firePillarFx[key] === fx) delete _firePillarFx[key];
          return false;
        }
        return true;
      }
    }, 2, FIRE_PILLAR_MAX_LIFE_SEC * 1000);
    return fx;
  }

  /* 連續橫向穿梭折射閃電鏈（復刻截圖效果：在敵人間連續折射穿梭） */
  function spawnContinuousChainLightning(nodeList, spec) {
    if (!nodeList || nodeList.length < 2) return;
    var theme = themeOf(spec);
    var g = new PIXI.Graphics();
    S.layers.fx.addChild(g);
    var t = 0, dur = 0.42, redraws = 0;

    // 為所有彈射節點生成光圈與爆點
    nodeList.forEach(function (pos, idx) {
      setTimeout(function () {
        if (fxGate(spec)) return;
        spawnNodeRing(pos.x, pos.y, theme);
        spawnImpact(pos.x, pos.y, spec, idx === 0);
      }, idx * 55);
    });

    addFx({
      node: g,
      update: function (dt) {
        t += dt;
        if (t < 0) return true;
        redraws += dt;
        if (redraws > 0.035 || g._empty !== false) {
          g._empty = false;
          redraws = 0;
          g.clear();
          var alpha = Math.max(0, 1 - (t / dur) * 0.85);

          // 繪製連續橫向穿梭折線
          for (var segIdx = 0; segIdx < nodeList.length - 1; segIdx++) {
            var pA = resolvePos(nodeList[segIdx]);
            var pB = resolvePos(nodeList[segIdx + 1]);
            var dx = pB.x - pA.x, dy = pB.y - pA.y;
            var dist = Math.sqrt(dx * dx + dy * dy) || 1;
            var nx = -dy / dist, ny = dx / dist;
            var maxJitter = Math.min(26, dist * 0.28);
            var segs = Math.max(4, Math.min(7, Math.round(dist / 32)));

            var pts = [[pA.x, pA.y]];
            for (var si = 1; si < segs; si++) {
              var k = si / segs;
              var jitter = (Math.random() * 2 - 1) * maxJitter;
              pts.push([
                pA.x + dx * k + nx * jitter,
                pA.y + dy * k + ny * jitter
              ]);
            }
            pts.push([pB.x, pB.y]);

            // 1. 外層厚光暈
            for (var i = 0; i < pts.length - 1; i++) {
              g.moveTo(pts[i][0], pts[i][1]).lineTo(pts[i + 1][0], pts[i + 1][1])
                .stroke({ color: 0xfffbe0, width: 14, alpha: alpha * 0.45, cap: 'round', join: 'round' });
            }
            // 2. 中層主電漿色
            for (var j = 0; j < pts.length - 1; j++) {
              g.moveTo(pts[j][0], pts[j][1]).lineTo(pts[j + 1][0], pts[j + 1][1])
                .stroke({ color: 0xffd23f, width: 6.5, alpha: alpha * 0.92, cap: 'round', join: 'round' });
            }
            // 3. 內層極致白芯
            for (var m = 0; m < pts.length - 1; m++) {
              g.moveTo(pts[m][0], pts[m][1]).lineTo(pts[m + 1][0], pts[m + 1][1])
                .stroke({ color: 0xffffff, width: 2.6, alpha: alpha, cap: 'round', join: 'round' });
            }
          }
        }
        return t < dur;
      }
    }, 1);
  }

  function spawnNodeRing(x, y, theme) {
    var g = new PIXI.Graphics();
    g.x = x; g.y = y;
    S.layers.fx.addChild(g);
    var t = 0, dur = 0.38;
    addFx({
      node: g,
      update: function (dt) {
        t += dt;
        var k = Math.min(1, t / dur);
        var r = 4 + k * 6.5;
        var a = (1 - k) * 0.95;
        g.clear();
        g.circle(0, 0, r).stroke({ color: 0xffffff, width: 1.2, alpha: a });
        g.circle(0, 0, r * 0.65).stroke({ color: 0xffd23f, width: 0.8, alpha: a * 0.75 });
        return t < dur;
      }
    }, 1);
  }

  /* 連鎖彈射的進場航向：這一跳的起點就是上一跳的終點，因此上一跳的方向
     ＝從「上上個節點」指向「上一個節點」。第一跳的上一段是玩家射出去的那一段。
     交給 spawnProjectile 之後，整條鏈是一條連續彎過去的線，
     而不是每個彈射點在一幀之內折一次角（AI_RULES 8.3.1）。 */
  function chainEnterAngle(targets, hopIndex) {
    var to = posOf(targets[hopIndex - 1]);
    var from = hopIndex >= 2 ? posOf(targets[hopIndex - 2]) : playerMuzzle();
    var dx = to.x - from.x, dy = to.y - from.y;
    return (Math.abs(dx) + Math.abs(dy) > 1e-3) ? Math.atan2(dy, dx) : NaN;
  }

  /* 傳染型（毒霧／寒霜擴散）的進場航向：那幾發是從被打中的敵人身上再散出去的，
     上一段就是「玩家 → 來源」的那一段。 */
  function spreadEnterAngle(origin) {
    var muzzle = playerMuzzle();
    var dx = origin.x - muzzle.x, dy = origin.y - muzzle.y;
    return (Math.abs(dx) + Math.abs(dy) > 1e-3) ? Math.atan2(dy, dx) : NaN;
  }

  function handleChainVfx(targets, spec, baseDelay, stagger) {
    if (!targets.length && !S.player) return;
    /* 連鎖閃電：一則事件＝一段電弧，時間點由模擬層的 delayMs 決定（傷害同一刻）。
       單一目標＝起手那一下（從玩家身上劈出去）；兩個目標＝彈射段（前一個 → 下一個）。 */
    if (spec.variant === 'lightning-chain') {
      if (targets.length >= 2) {
        spawnBolt(targets[0], targets[1], spec, baseDelay / 1000, false, false);
      } else if (targets.length) {
        spawnBolt(playerPos(), targets[0], spec, baseDelay / 1000, false, false);
      }
      return;
    }
    if (spec.variant === 'knife-bounce' || spec.variant === 'knife-soulhunter') {
      if (spec.loopReturn && targets.length === 1) {
        var returnTravel = projectileTravelMs(spec.travelMs && spec.travelMs[0], 120);
        (function (targetId, startDelay, hopTravel) {
          setTimeout(function () {
            if (fxGate(spec)) return;
            spawnProjectile(targetId, hopTravel, spec, function (pt) {
              spawnImpact(pt.x, pt.y, spec, false);
              hitReact(targetId, spec.elem, false);
            }, posOf(targetId), { loopReturn: true });
          }, startDelay);
        })(targets[0], baseDelay, returnTravel);
        return;
      }
      var chainStart = baseDelay;
      for (var kb = 1; kb < targets.length; kb++) {
        var hopTravel = projectileTravelMs(spec.travelMs && spec.travelMs[kb], 120);
        (function (hopIndex, startDelay, hopTravel) {
          var fromId = targets[hopIndex - 1];
          var toId = targets[hopIndex];
          setTimeout(function () {
            if (fxGate(spec)) return;
            spawnProjectile(toId, hopTravel, spec, function (pt) {
              spawnImpact(pt.x, pt.y, spec, false);
              hitReact(toId, spec.elem, false);
            }, posOf(fromId), { enterAngle: chainEnterAngle(targets, hopIndex) });
          }, startDelay);
        })(kb, chainStart, hopTravel);
        chainStart += hopTravel;
      }
      return;
    }
    if (spec.variant === 'poison-spread') {
      var pOriginPos = targets.length > 1 ? posOf(targets[0]) : playerPos();
      var pSpreadTargets = targets.length > 1 ? targets.slice(1) : targets;
      var pEnter = spreadEnterAngle(pOriginPos);
      for (var psi = 0; psi < pSpreadTargets.length; psi++) {
        (function (tgtId) {
          setTimeout(function () {
            if (fxGate(spec)) return;
            var pSpec = Object.assign({}, spec, { variant: 'venom', elem: 'poison', arcM: 0 });
            spawnProjectile(tgtId, 80, pSpec, function (pt) {
              spawnImpact(pt.x, pt.y, pSpec, false);
              hitReact(tgtId, 'poison', false, true);
            }, pOriginPos, { enterAngle: pEnter });
          }, baseDelay);
        })(pSpreadTargets[psi]);
      }
      return;
    }
    if (spec.variant === 'water-bounce') {
      var wChainStart = baseDelay;
      for (var wb = 1; wb < targets.length; wb++) {
        var wHopTravel = projectileTravelMs(spec.travelMs && spec.travelMs[wb], 140);
        (function (hopIndex, startDelay, hopTravel) {
          var fromId = targets[hopIndex - 1];
          var toId = targets[hopIndex];
          setTimeout(function () {
            if (fxGate(spec)) return;
            var wSpec = Object.assign({}, spec, { variant: 'waterball', elem: 'ice', arcM: Number(spec.arcM) || 8 });
            spawnProjectile(toId, hopTravel, wSpec, function (pt) {
              spawnImpact(pt.x, pt.y, wSpec, false);
              hitReact(toId, 'ice', false);
            }, posOf(fromId), { enterAngle: chainEnterAngle(targets, hopIndex) });
          }, startDelay);
        })(wb, wChainStart, wHopTravel);
        wChainStart += wHopTravel;
      }
      return;
    }
    if (spec.variant === 'frost-spread') {
      var fOriginPos = targets.length > 1 ? posOf(targets[0]) : playerPos();
      var fSpreadTargets = targets.length > 1 ? targets.slice(1) : targets;
      var fEnter = spreadEnterAngle(fOriginPos);
      for (var fsi = 0; fsi < fSpreadTargets.length; fsi++) {
        (function (tgtId) {
          setTimeout(function () {
            if (fxGate(spec)) return;
            var fSpec = Object.assign({}, spec, { variant: 'frost-bullet', elem: 'ice', arcM: 0 });
            spawnProjectile(tgtId, 80, fSpec, function (pt) {
              spawnImpact(pt.x, pt.y, fSpec, false);
              hitReact(tgtId, 'ice', false);
            }, fOriginPos, { enterAngle: fEnter });
          }, baseDelay);
        })(fSpreadTargets[fsi]);
      }
      return;
    }
    if (spec.variant === 'earth-reflect') {
      for (var eri = 0; eri < targets.length; eri++) {
        (function (tgtId) {
          setTimeout(function () {
            if (fxGate(spec)) return;
            var eSpec = Object.assign({}, spec, { elem: 'light', color: '#ffffff' });
            spawnBeam(tgtId, eSpec);
            var tgtPos = posOf(tgtId);
            spawnImpact(tgtPos.x, tgtPos.y, eSpec, false);
            hitReact(tgtId, 'light', false);
          }, baseDelay);
        })(targets[eri]);
      }
      return;
    }
    if (spec.variant === 'counter-sweep') {
      return;
    }
    /* 風切擴散（暴風屏障 T5）：風切狀態從來源敵人傳染給附近的敵人。
       這是狀態的傳染，不是雷擊——畫成一道小風刃掠過去、落點補一個命中爆點。 */
    if (spec.variant === 'wind-rend-spread') {
      spawnWindRendSpread(targets, spec, baseDelay);
      return;
    }
    /* ---- 以下是【潛能：連鎖閃電】(variant='chain') 的專屬畫法 ----
       天頂大雷＋折射電鏈會用事件本身的屬性色著色，因此任何「沒有自己分支」
       的 chain 事件掉進來，就會以自己的屬性劈出一道天雷：風系＝綠色落雷。
       這裡改成白名單，未知變體退回單純的命中爆點，不再借用雷系畫法。 */
    if (spec.variant && spec.variant !== 'chain' && spec.elem !== 'lightning') {
      targets.forEach(function (id, ti) {
        setTimeout(function () {
          if (fxGate(spec)) return;
          var pt = posOf(id);
          spawnImpact(pt.x, pt.y, spec, false);
          hitReact(id, spec.elem, false, isBloodbladeNoHitJoltSpec(spec));
        }, baseDelay + ti * stagger);
      });
      return;
    }

    var firstId = targets.length ? targets[0] : 'pv-float';
    var firstPos = posOf(firstId);

    // 1. 首目標劈下天頂大型天雷
    spawnBolt(null, firstId, spec, 0, true, false);

    // 2. 尋找並組成連續折射穿梭鏈（首目標 -> 另外 2 個敵人）
    var chainList = [firstId];
    for (var ti = 1; ti < targets.length && chainList.length < 3; ti++) {
      if (chainList.indexOf(targets[ti]) < 0) chainList.push(targets[ti]);
    }
    if (chainList.length < 3) {
      var entKeys = Object.keys(S.entities);
      entKeys.sort(function (a, b) {
        var pa = posOf(a), pb = posOf(b);
        var da = (pa.x - firstPos.x) * (pa.x - firstPos.x) + (pa.y - firstPos.y) * (pa.y - firstPos.y);
        var db = (pb.x - firstPos.x) * (pb.x - firstPos.x) + (pb.y - firstPos.y) * (pb.y - firstPos.y);
        return da - db;
      });
      for (var ek = 0; ek < entKeys.length && chainList.length < 3; ek++) {
        if (chainList.indexOf(entKeys[ek]) < 0) chainList.push(entKeys[ek]);
      }
    }

    // 3. 收集目標座標清單
    var chainPosList = chainList.map(function (id) { return posOf(id); });

    // 若場上只有 1 個或 2 個敵人，在周圍生成延伸折射點
    if (chainPosList.length < 3) {
      var lastP = chainPosList[chainPosList.length - 1];
      var needed = 3 - chainPosList.length;
      for (var amb = 0; amb < needed; amb++) {
        var angle = (amb === 0 ? -0.85 : 0.85) + (Math.random() * 0.4 - 0.2);
        var dist = 75 + Math.random() * 35;
        var ambP = {
          x: lastP.x + Math.cos(angle) * dist,
          y: lastP.y + Math.sin(angle) * dist + 15
        };
        chainPosList.push(ambP);
        lastP = ambP;
      }
    }

    // 4. 觸發連續折射電鏈（在目標之間高速橫向穿梭折射）
    spawnContinuousChainLightning(chainPosList, spec);
  }

  /* ============ VFX 事件分派（協議 v17 spec → Canvas 畫法） ============ */
  var BASIC_HIT_DELAY_MS = 350;
  function queueBasicHit(spec) {
    var generation = S.basicHitGeneration || 0;
    laterFrame(function () {
      if (generation !== (S.basicHitGeneration || 0) || fxGate(spec)) return;
      if (S.vfxrt && S.vfxrt.tryPlay(spec)) return;
      var targets = Array.isArray(spec.targets) ? spec.targets.slice(0, 8) : [];
      targets.forEach(function (id) {
        var pt = posOf(id);
        spawnImpact(pt.x, pt.y, spec, false);
        hitReact(id, spec.elem, false);
      });
    }, BASIC_HIT_DELAY_MS, 1);
  }
  var endedWaterTornadoes = Object.create(null);
  function chainTargetAlive(id) {
    if (id === 'pv-float') return !!(S.player && !S.player.dead);
    var ent = S.entities[id];
    return !!(ent && ent.state !== 'dying' && ent.state !== 'gone' && ent.data && ent.data.hp > 0);
  }
  function onVfx(spec) {
    if (!S.ready || !spec) return;
    normalizeTowerVfxIds(spec);
    if (spec.variant === 'water-tornado-end') {
      var endNow = wallNow(), endId = spec.area && spec.area.id;
      Object.keys(endedWaterTornadoes).forEach(function(id) {
        if (endedWaterTornadoes[id] <= endNow) delete endedWaterTornadoes[id];
      });
      if (endId) endedWaterTornadoes[endId] = endNow + 1000;
      if (!(S.vfxLoading && deferVfxUntilReady(spec)) && S.vfxrt) S.vfxrt.tryPlay(spec);
      return;
    }
    if ((spec.variant === 'water-tornado' || spec.variant === 'water-tide-merge') && spec.area && endedWaterTornadoes[spec.area.id] > wallNow()) return;
    // 終止訊號不等位置緩衝，也不能被死亡目標／空目標守門擋掉。
    if (spec.variant === 'lightning-chain-end' || spec.variant === 'flying-thunder-end') {
      if (!(S.vfxLoading && deferVfxUntilReady(spec)) && S.vfxrt) S.vfxrt.tryPlay(spec);
      return;
    }
    var isThunderStrike = spec.variant === 'thunder-strike';
    if ((spec.variant === 'lightning-chain' || spec.variant === 'lightning-chain-hit' || isThunderStrike) && fxGate(spec)) return;
    /* 背景分頁不畫特效（與 DOM 版 vfxSetEnabled(false) 同精神）；
       setTimeout 排進來的延遲段也會走到這裡被擋掉。 */
    if (documentHidden()) return;
    /* 一般技能事件要和內插位置走同一個時鐘，延後 POS_BUFFER_MS 播放；
       敵人出手事件則是「先攻擊、後反傷死亡」的時序本身，不能再等一個
       位置緩衝，否則魔法子彈會在死亡動畫開始後才出現。來源位置會由
       sourceId／lastPos 固定，故不會因省略這段緩衝而隔空飄移。 */
    var isEnemyAttack = spec.cat === 'enemy' && spec.fxKind === 'enemy-attack';
    if (!spec._buffered) {
      spec._buffered = true;
      // 雷鏈與落雷起落依 Worker 時序播放；額外緩衝會讓弱怪先死亡、起手本體被取消。
      if (!isEnemyAttack && !isThunderStrike && spec.variant !== 'thunder-impact' &&
          spec.variant !== 'lightning-chain' && spec.variant !== 'lightning-chain-hit' && spec.variant !== 'flying-thunder') {
        spec.delayMs = (spec.delayMs || 0) + POS_BUFFER_MS;
      }
    }
    var baseDelay = Math.max(0, spec.delayMs || 0);
    if (baseDelay > 0) {
      laterFrame(function () {
        if (fxGate(spec)) return;
        spec.delayMs = 0;
        onVfx(spec);
      }, baseDelay, 1);
      return;
    }
    /* Preset 化（docs/vfx/VFX_RUNTIME_ADAPTER.md）：表格填了特效檔名、
       而且這一則的主要角色在手上時，整則交給 VFX Runtime。
       回 false＝沒有對應的 preset，照舊走下面的程式畫法。 */
    // 角色出手與特效後端分開；Preset接手或載入中都要播，重試同一事件不能重播動作。
    if (isEnemyAttack) animateEnemyAttack(spec);
    /* 有專屬戰鬥特效的BOSS（鬼面、巫妖）：特效依實際播放的攻擊動作接到關鍵格，不再播一般的敵方出手特效（命中與傷害仍由模擬層決定） */
    if (isEnemyAttack && S.bossFx && bossFxClaims(spec)) return;
    if (S.vfxLoading && deferVfxUntilReady(spec)) return;
    // 普攻先播角色起手；受擊的兩種後端共用同一段等待，不延後整個出手事件。
    var isBasicMelee = spec.cat === 'basic' && (spec.variant === 'melee' || spec.variant === 'melee-extra');
    var presetHandled = !isBasicMelee && S.vfxrt && S.vfxrt.tryPlay(spec);
    if (presetHandled && spec.cat !== 'basic') return;
    /* presetOnly（協議 v27）：只有 Preset 端畫得出來的事件，接不上就整則忽略。 */
    if (spec.presetOnly) return;
    if (isEnemyAttack) {
      renderEnemyAttackVfx(spec);
      return;
    }
    /* 舊 Worker 事件可能沒有 variant。風系 aura 沒有可辨識的形狀時直接略過，
       不能把傷害場域畫成綠色棋盤方塊；目前所有合法風系場域都有明確 variant。 */
    if (spec.fxKind === 'aura' && spec.elem === 'wind' && !spec.variant) return;
    var targets = Array.isArray(spec.targets) ? spec.targets.slice(0, 8) : [];
    var rect = areaRect(spec.area);
    var isThrust = spec.variant === 'thrust' || spec.variant === 'thrust-pierce' ||
      spec.variant === 'thrust-parallel' || spec.variant === 'thrust-octagonal';
    var count = Math.min(isThrust ? 8 : 5, Math.max(1, spec.count || 1));
    var stagger = ((typeof VFX_HIT_STAGGER_SEC === 'number') ? VFX_HIT_STAGGER_SEC : 0.09) * 1000;

    /* 普攻即使已由 Preset 接手仍要播角色動作。技能的施法動作改由模擬層的 act 事件驅動（見 onAct，協議 v36）：
       一次施放會送出好幾則特效事件（子段、飛行物命中、場域週期），從特效事件猜「哪一則是施放」會一直重播施法姿勢；
       而且 Preset 接手的技能根本走不到這裡——這正是技能原本沒有施法動作的原因（2026-09-22）。
       普攻這一類也只認主普攻的斬擊（variant melee）：神鑄【天罰】的落雷同屬 basic、跟主普攻同一刻到，
       照樣帶動的話同一刀會換成另一招、而且不加速，整段揮擊被下一刀攔腰切掉。 */
    if (shouldAnimatePlayer(spec) && spec.cat === 'basic' && spec.variant === 'melee' && vfxTargetsLive(spec)) {
      var contactFx = spec.fxKind === 'slash' || spec.fxKind === 'impact' || spec.fxKind === 'burst';
      var firstTarget = spec.targets && spec.targets.length ? spec.targets[0] : null;
      if (firstTarget) {
        /* 出手當下先面向目標；跑不跑過去由模擬層決定，這裡只管朝向。 */
        var tp = screenPosOf(firstTarget);
        S.player.facing = (tp.x < S.player.root.x) ? -1 : 1;
        /* 多方向素材：精準面向目標那一格（不帶遲滯），出手動作用這個方向播。
           角度用腳底對腳底：screenPosOf 給的是受擊點（胸口），近身時會把方向往上拉偏一格。
           方向格吃世界向量（與移動時的轉向同一套），畫面上的縱向差要換回世界縱向。 */
        var tEnt = S.entities[firstTarget];
        turnToward(S.player, (tEnt ? tEnt.root.x : tp.x) - S.player.root.x,
          screenToGroundY((tEnt ? tEnt.root.y : tp.y) - S.player.root.y), false);
      }
      /* dur＝這一次普攻的實際攻速週期：整段揮擊要在下一次普攻前播完 */
      var hitDelay = playerAttackAnim('melee', firstTarget, (contactFx && firstTarget) ? spec.dur : 0);
      /* 普攻命中音：在砍到敵人那一幀播（沒有動作可對時間，例如施法動作佔著，就立刻播）；
         一次主普攻只播一聲，高攻速的限流在 Sfx 內處理。 */
      if (contactFx && firstTarget && typeof Sfx !== 'undefined') Sfx.playGroup('basicHit', hitDelay > 0 ? hitDelay : 0, 'ally');
    }

    if (isBasicMelee) { queueBasicHit(spec); return; }
    if (presetHandled) return;

    if (spec.cat === 'basic') {
      targets.forEach(function (id) {
        var pt = posOf(id);
        spawnImpact(pt.x, pt.y, spec, false);
        hitReact(id, spec.elem, false);
      });
      return;
    }

    if (spec.variant === 'arcane-barrage' || (spec.glyph === '💫' && spec.cat === 'magic')) {
      targets.forEach(function (id, ti) {
        var travel = projectileTravelMs(spec.travelMs && spec.travelMs[ti], spec.dur ? spec.dur * 1000 : 420);
        for (var lane = 0; lane < 3; lane++) {
          spawnBarrageMissile(id, spec, -1, lane, (baseDelay + ti * 40 + lane * 35) / 1000, travel);
          spawnBarrageMissile(id, spec, 1, lane, (baseDelay + ti * 40 + lane * 35) / 1000, travel);
        }
      });
      return;
    }

    if (spec.fxKind === 'chain' || spec.variant === 'chain') {
      handleChainVfx(targets, spec, baseDelay, stagger);
      return;
    }

    switch (spec.fxKind) {
      case 'projectile':
        if (spec.variant === 'wind-blade' || spec.variant === 'wind-blade-small') {
          spawnWindBlade(spec, targets, baseDelay);
          break;
        }
        if (spec.variant === 'ice-arrow-pierce') {
          spawnIcearrowPierce(spec, targets,
            spec.travelMs && spec.travelMs[0], baseDelay, stagger, count);
          break;
        }
        /* 超神【火神降臨】的星環是貫穿型：沿固定方向飛完整段距離，不咬著目標飛，
           也沒有「抵達目標」這件事（沿途命中的傷害數字由模擬層各自跳）。 */
        if (spec.variant === 'firehunt-ring' && isFinite(spec.angle) && Number(spec.lineLength) > 0) {
          var ringTravel = projectileTravelMs(spec.travelMs && spec.travelMs[0],
            spec.dur ? spec.dur * 1000 : 300);
          var ringAngle = Number(spec.angle);
          var ringLength = Number(spec.lineLength);
          setTimeout(function () {
            if (fxGate(spec)) return;
            spawnProjectile(null, ringTravel, spec, null, playerMuzzle(),
              { angle: ringAngle, length: ringLength });
          }, baseDelay);
          break;
        }
        if (spec.variant === 'ice-arrow' && isFinite(spec.angle) && Number(spec.lineLength) > 0) {
          targets.forEach(function (id, ti) {
            var travel = projectileTravelMs(spec.travelMs && spec.travelMs[ti], spec.dur ? spec.dur * 1000 : 300);
            var laneAngle = Number(spec.angle);
            var laneLength = Number(spec.lineLength);
            setTimeout(function () {
              if (fxGate(spec)) return;
              var from = playerMuzzle();
              spawnProjectile(null, travel, spec, function () {
                var pt = posOf(id);
                spawnImpact(pt.x, pt.y, spec, false);
                hitReact(id, spec.elem, false);
              }, from, { angle: laneAngle, length: laneLength });
            }, baseDelay + ti * 40);
          });
          break;
        }
        targets.forEach(function (id, ti) {
          var travel = projectileTravelMs(spec.travelMs && spec.travelMs[ti], spec.dur ? spec.dur * 1000 : 300);
          for (var c = 0; c < count; c++) {
            (function (cc) {
              /* 普攻不發射飛行子彈：它在畫面上已經是近戰（角色會跑到目標身前再揮），
                 再飛一道劍氣過去會變成「明明貼著臉還射子彈」。
                 模擬層送來的仍是 projectile（高塔那邊是靜態場景，飛行劍氣在那裡才合理），
                 所以只在這裡改畫法，不動協議也不動 DOM 後備路徑。
                 延遲仍沿用 travelMs——傷害數字用同一個延遲，刀到＝數字跳。 */
              if (spec.cat === 'basic') {
                setTimeout(function () {
                  if (fxGate(spec)) return;
                  var pt = posOf(id);
                  spawnSlash(pt.x, pt.y, spec, true);
                  spawnImpact(pt.x, pt.y, spec, false);
                  hitReact(id, spec.elem, false);
                }, travel + cc * stagger + ti * 40);
                return;
              }
              setTimeout(function () {
                if (fxGate(spec)) return;
                spawnProjectile(id, travel, spec, function (pt) {
                  spawnImpact(pt.x, pt.y, spec, spec.variant === 'detonate');
                  hitReact(id, spec.elem, spec.variant === 'detonate');
                });
              }, cc * stagger + ti * 40);
            })(c);
          }
        });
        break;
      case 'slash':
        if (spec.variant === 'wind-slash') { spawnWindSlash(spec, targets, baseDelay); break; }
        if (spec.variant === 'wind-spin') {
          spawnWindSpin(spec, baseDelay);
          targets.forEach(function (id, ti) {
            setTimeout(function () {
              if (fxGate(spec)) return;
              hitReact(id, spec.elem, false);
            }, baseDelay + 90 + ti * 24);
          });
          break;
        }
        if (spec.variant === 'thrust-pierce' || spec.variant === 'thrust-parallel' ||
            spec.variant === 'thrust-octagonal' || spec.variant === 'thrust') {
          if (!targets.length) break;
          var thrustLanes = Array.isArray(spec.laneOffsets) && spec.laneOffsets.length
            ? spec.laneOffsets : [0];
          var thrustDirections = spec.variant === 'thrust-octagonal'
            ? Math.max(1, Number(spec.directionCount) || 8) : 1;
          var thrustLength = Math.max(48, Number(spec.lineLength) || 70);
          /* 與 DOM VFX 同步：7 次突刺約 1.62 秒播完，保留每道光槍的辨識度。 */
          var thrustStagger = 220;
          var thrustFrontAngle = typeof spec.angle === 'number' && isFinite(spec.angle) ? spec.angle
            : Math.atan2(posOf(targets[0]).y - playerMuzzle().y,
              posOf(targets[0]).x - playerMuzzle().x);
          for (var trc = 0; trc < count; trc++) {
            var isFinalThrust = trc === count - 1;
            for (var tro = 0; tro < thrustDirections; tro++) {
              var thrustAngle = spec.variant === 'thrust-octagonal'
                ? thrustFrontAngle + tro * Math.PI * 2 / thrustDirections : thrustFrontAngle;
              for (var tl = 0; tl < thrustLanes.length; tl++) {
                spawnThrustLine(targets[0], spec, 0,
                  (baseDelay + trc * thrustStagger) / 1000, thrustLength,
                  thrustLanes[tl], thrustAngle, isFinalThrust);
              }
            }
          }
          if (!spec.projectile) {
            targets.forEach(function (id, ti) {
              setTimeout(function () {
                if (fxGate(spec)) return;
                var pt = posOf(id);
                spawnImpact(pt.x, pt.y, spec, false);
                hitReact(id, spec.elem, false);
              }, baseDelay + 100 + ti * 24);
            });
          }
          break;
        }
        if (spec.variant === 'cleave' || spec.variant === 'cleave-shockwave' || spec.variant === 'cleave-back' || spec.variant === 'cleave-dual' || spec.variant === 'cleave-cross' || spec.variant === 'cleave-cross-shockwave') {
          var drawForward = spec.variant === 'cleave-shockwave' || spec.variant === 'cleave-back' || spec.variant === 'cleave-dual';
          var drawBack = spec.variant === 'cleave-back' || spec.variant === 'cleave-dual';
          var drawCross = spec.variant === 'cleave-cross' || spec.variant === 'cleave-cross-shockwave';
          var drawStaticForward = spec.variant === 'cleave';
          var frontAngle = targets.length
            ? Math.atan2(posOf(targets[0]).y - playerMuzzle().y,
              posOf(targets[0]).x - playerMuzzle().x)
            : ((S.player && S.player.facing < 0) ? Math.PI : 0);
          var arcFlightMs = Math.round(Math.max(0.38, spec.dur || 0.5) * 1000);
          /* 弧光飛行距離：與 DOM 端同一個語意參數（模擬層的 lineLength），沒帶就退回 120px。 */
          var arcLen = Number(spec.lineLength) > 0 ? Number(spec.lineLength) : 120;
          for (var clc = 0; clc < count; clc++) {
            var clDelay = (baseDelay + clc * stagger) / 1000;
            var cleaveFrom = playerMuzzle();
            if (drawStaticForward) spawnCleaveArc(cleaveFrom.x, cleaveFrom.y, spec, frontAngle, clDelay);
            if (drawCross) {
              for (var cdi = 0; cdi < 4; cdi++) {
                var crossLength = Array.isArray(spec.directionRanges) && Number(spec.directionRanges[cdi]) > 0
                  ? Number(spec.directionRanges[cdi]) : arcLen;
                spawnCleaveSector(cleaveFrom.x, cleaveFrom.y, spec,
                  frontAngle + cdi * Math.PI / 2, clDelay,
                  { angle: frontAngle + cdi * Math.PI / 2, length: crossLength });
              }
            }
            if (drawForward) spawnCleaveArc(cleaveFrom.x, cleaveFrom.y, spec, frontAngle, clDelay,
              { angle: frontAngle, length: arcLen });
            if (drawBack) spawnCleaveArc(cleaveFrom.x, cleaveFrom.y, spec, frontAngle + Math.PI, clDelay,
              { angle: frontAngle + Math.PI, length: arcLen });
          }
          if (!spec.projectile) {
            targets.forEach(function (id, ti) {
              var cleaveFromForHits = playerMuzzle();
              var targetPt = posOf(id);
              var targetDx = targetPt.x - cleaveFromForHits.x;
              var targetDy = targetPt.y - cleaveFromForHits.y;
              var targetAlong = targetDx * Math.cos(frontAngle) + targetDy * Math.sin(frontAngle);
              var arcHitDelay = 90;
              if (drawCross) {
                var targetDistance = Math.sqrt(targetDx * targetDx + targetDy * targetDy);
                var targetAngle = Math.atan2(targetDy, targetDx);
                var relativeAngle = targetAngle - frontAngle + Math.PI / 4;
                while (relativeAngle < 0) relativeAngle += Math.PI * 2;
                while (relativeAngle >= Math.PI * 2) relativeAngle -= Math.PI * 2;
                var targetDirection = Math.floor(relativeAngle / (Math.PI / 2)) % 4;
                var targetRange = Array.isArray(spec.directionRanges) && Number(spec.directionRanges[targetDirection]) > 0
                  ? Number(spec.directionRanges[targetDirection]) : arcLen;
                arcHitDelay = Math.round(arcFlightMs * Math.max(0, Math.min(1, targetDistance / targetRange)));
              } else if (drawForward && targetAlong >= 0) {
                arcHitDelay = Math.round(arcFlightMs * Math.max(0, Math.min(1, targetAlong / arcLen)));
              } else if (drawBack && targetAlong < 0) {
                arcHitDelay = Math.round(arcFlightMs * Math.max(0, Math.min(1, -targetAlong / arcLen)));
              }
              for (var clHit = 0; clHit < count; clHit++) {
                (function (hitIndex, hitDelay) {
                  setTimeout(function () {
                    if (fxGate(spec)) return;
                    var pt = posOf(id);
                    spawnImpact(pt.x, pt.y, spec, false);
                    hitReact(id, spec.elem, false);
                  }, baseDelay + hitIndex * stagger + hitDelay + ti * 35);
                })(clHit, arcHitDelay);
              }
            });
          }
          break;
        }
        if (spec.variant === 'gale-slashes') {
          spawnGaleSweep(spec, targets, baseDelay);
          break;
        }
        targets.forEach(function (id, ti) {
          for (var c = 0; c < count; c++) {
            (function (cc) {
              setTimeout(function () {
                if (fxGate(spec)) return;
                var pt = posOf(id);
                if (spec.variant === 'claw') {
                  spawnSlash(pt.x - 6, pt.y - 6, spec, false);
                  spawnSlash(pt.x + 6, pt.y + 2, spec, false);
                } else {
                  spawnSlash(pt.x, pt.y, spec, spec.variant === 'swordwave');
                }
                hitReact(id, spec.elem, false);
              }, cc * stagger + ti * 40);
            })(c);
          }
        });
        break;
      case 'burst':
        if (spec.variant === 'frost-nova') {
          spawnFrostNovaArea(spec);
          targets.forEach(function (id, ti) {
            setTimeout(function () {
              if (fxGate(spec)) return;
              var pt = posOf(id);
              spawnImpact(pt.x, pt.y, spec, false);
              hitReact(id, spec.elem, false);
            }, baseDelay + ti * 40);
          });
          break;
        }
        /* 傳奇【炎爆】沿用火柱的爆點畫法（爆炸＋衝擊波）：它就是一次火焰爆炸。 */
        if (spec.variant === 'firepillar-impact' || spec.variant === 'firehunt-detonate') {
          var fireImpactPt = spec.area && isFinite(spec.area.x) && isFinite(spec.area.y)
            ? { x: Number(spec.area.x), y: Number(spec.area.y) }
            : (targets.length ? posOf(targets[0]) : null);
          if (!fireImpactPt) break;
          var fireImpactSpec = Object.assign({}, spec, { variant: 'fire-explosion' });
          spawnImpact(fireImpactPt.x, fireImpactPt.y, fireImpactSpec, true);
          spawnFirePillarShockwave(fireImpactPt.x, fireImpactPt.y,
            spec.area && Number(spec.area.r) > 0 ? Number(spec.area.r) : 60);
          targets.forEach(function (id) { hitReact(id, spec.elem || 'fire', true); });
          break;
        }
        if (spec.variant === 'blood-explosion' || spec.variant === 'zero-infection') {
          targets.forEach(function (id, ti) {
            setTimeout(function () {
              if (fxGate(spec)) return;
              var pt = posOf(id);
              spawnImpact(pt.x, pt.y, spec, true);
              hitReact(id, spec.elem, true);
            }, baseDelay + ti * 40);
          });
          break;
        }
        if (spec.variant === 'wind-burst') {
          /* 狂風碎裂的沿途脈衝也走 burst：圓心與半徑由模擬層帶來，
             範圍內沒有敵人時照樣要看得到氣浪。沒有這條分支時事件會掉到
             下面的泛用結尾，被 spawnAreaFlash 畫成一塊綠色方框——
             那正是玩家看到「風刃在地板留下綠色方塊」的來源。 */
          spawnWindBurst(spec);
          targets.forEach(function (id) { hitReact(id, spec.elem || 'wind', false); });
          break;
        }
        targets.forEach(function (id, ti) {
          setTimeout(function () {
            if (fxGate(spec)) return;
            var pt = posOf(id);
            var fireExplosion = spec.variant === 'fire-explosion';
            var strongBurst = !fireExplosion && (spec.variant === 'nova' || spec.variant === 'detonate');
            /* 火球爆炸要有完整爆點，但鏡頭晃動保留給殞石每顆落地。 */
            spawnImpact(pt.x, pt.y, spec, strongBurst);
            hitReact(id, spec.elem, strongBurst);
          }, ti * 40);
        });
        /* 泛用範圍閃光是矩形：與 spawnAura 同一條規則，風系一律不得用綠色方框
           代表傷害範圍（風系技能各有自己的專用畫法）。 */
        if (!targets.length && rect && spec.elem !== 'wind') spawnAreaFlash(rect, themeOf(spec));
        break;
      case 'beam':
        targets.forEach(function (id) {
          spawnBeam(id, spec);
          hitReact(id, spec.elem, false);
        });
        break;
      case 'rain':
        if (spec.variant === 'purple-thunder' || spec.variant === 'storm-sigil') {
          targets.forEach(function (id, ti) {
            spawnPurpleThunder(id, spec, ti * 0.08);
          });
          break;
        }
        // 落雷術：一則事件＝一道天雷，落下時間與模擬層的落地結算對齊
        if (spec.variant === 'thunder-strike' || spec.variant === 'heaven-tribulation-strike') {
          targets.forEach(function (id, ti) {
            var boltTarget = spec.variant === 'heaven-tribulation-strike' && spec.area
              ? { x: spec.area.x, y: groundToScreenY(spec.area.y) } : id;
            spawnBolt(null, boltTarget, spec, (baseDelay + ti * stagger) / 1000, false, true);
          });
          break;
        }
        // 雷殞天落：巨大雷球從天而降＋藍色衝擊波
        if (spec.variant === 'thunder-fall') {
          targets.forEach(function (id, ti) {
            spawnThunderFall(spec, id, (baseDelay + ti * stagger) / 1000);
          });
          break;
        }
        /* 地爆天星：打的是全場、不掛在任何敵人身上，因此不能走 rect／targets 那條路。 */
        if (spec.variant === 'meteor-starfall') { spawnStarfallMeteor(spec); break; }
        spawnRain(rect, spec);
        targets.forEach(function (id, ti) {
          setTimeout(function () {
            if (fxGate(spec)) return;
            hitReact(id, spec.elem, spec.variant === 'meteor');
          }, (spec.variant === 'meteor' ? 320 : 240) + ti * stagger);
        });
        break;
      case 'aura':
        if (spec.variant === 'starfall-shadow') { spawnStarfallShadow(spec); break; }
        if (spec.variant === 'follow-aura') { spawnFollowAura(spec); break; }
        if (spec.variant === 'firehunt' || spec.variant === 'thunder-orbit') spawnFireHunt(spec);
        else if (spec.variant === 'thunder-orb') spawnThunderOrbField(spec);
        else if (spec.variant === 'firewall') spawnFireWall(spec);
        else if (spec.variant === 'thunder-curtain') spawnThunderCurtain(spec);
        else if (spec.variant === 'mire' || spec.variant === 'mire-lava' || spec.variant === 'mire-poison' || spec.variant === 'mire-lava-poison') spawnMirePool(spec);
        else if (spec.variant === 'blizzard' || spec.variant === 'water-tornado' || spec.variant === 'wind-tornado' ||
                 spec.variant === 'ice-arrow-homing' || spec.variant === 'wind-blade-homing') spawnIceField(spec);
        else if (spec.variant === 'void-disc') spawnVoidDisc(spec);
        else if (spec.variant === 'storm-barrier' || spec.variant === 'storm-god' ||
                 spec.variant === 'storm-rip') spawnStormShell(spec);
        else if (spec.variant === 'cyclone') spawnCyclone(rect, spec);
        else if (spec.variant === 'bladestorm') spawnBladestorm(rect, spec);
        else spawnAura(rect, spec);
        break;
      case 'selfBuff':
        spawnSelfBuff(spec);
        break;
      case 'curse':
        targets.forEach(function (id, ti) { spawnCurse(id, spec, ti * 0.05); });
        break;
      case 'chain':
        handleChainVfx(targets, spec, baseDelay, stagger);
        break;
      case 'impact':
        if (spec.variant === 'heaven-tribulation-impact' && spec.area) {
          spawnImpact(spec.area.x, spec.area.y, spec, true);
          targets.forEach(function (id) { hitReact(id, spec.elem || 'lightning', true); });
          break;
        }
      default:
        /* 地爆天星落地：殞石本體的到達回呼已經放過爆點與鏡頭晃動，
           這裡只補每個敵人的受擊反饋（傷害是全場的，敵人可能離爆心很遠）。 */
        if (spec.variant === 'starfall-impact') {
          targets.forEach(function (id, ti) {
            setTimeout(function () {
              if (fxGate(spec)) return;
              hitReact(id, spec.elem || 'fire', true);
            }, ti * 30);
          });
          break;
        }
        if (spec.variant === 'wind-burst') {
          /* 狂風碎裂的沿途脈衝：圓心由模擬層帶來，範圍內沒有敵人時照樣要看得到氣浪。 */
          spawnWindBurst(spec);
          targets.forEach(function (id) { hitReact(id, spec.elem || 'wind', false); });
          break;
        }
        if (spec.variant === 'pillar') {
          /* 地板場域（火龍捲）以 area 為唯一錨點；targets 只負責受擊反饋，
             不可再把火焰畫到每個敵人身上。高塔無座標時才用目標點退化。 */
          var pillarArea = spec.area && isFinite(spec.area.x) && isFinite(spec.area.y)
            ? spec.area
            : (targets.length ? (function () {
                var fallback = posOf(targets[0]);
                return { x: fallback.x, y: fallback.y, r: 28 };
              })() : null);
          if (pillarArea) spawnFirePillar(pillarArea, spec);
          targets.forEach(function (id) { hitReact(id, spec.elem || 'fire', false); });
          break;
        }
        if (spec.variant === 'smite') {
          targets.forEach(function (id, ti) { spawnBolt(null, id, spec, ti * 0.06); });
          break;
        }
        targets.forEach(function (id, ti) {
          setTimeout(function () {
            if (fxGate(spec)) return;
            var pt = posOf(id);
            var strong = spec.variant === 'detonate' || spec.variant === 'nova';
            spawnImpact(pt.x, pt.y, spec, strong);
            hitReact(id, spec.elem, strong, isBloodbladeNoHitJoltSpec(spec));
          }, ti * 40);
        });
        break;
    }
  }

  /* ============ 傷害飄字 ============ */
  function floatStyle(elId, cls, text) {
    cls = cls || '';
    var s = { size: 15, fill: '#ffffff', stroke: '#000000', weight: 'bold', rise: 44, life: 0.9 };
    var isCrit = cls.indexOf('crit') >= 0;
    var isHigh = cls.indexOf('crit-high-roll') >= 0;
    if (elId === 'pv-float' || elId === 'tp-float') {
      /* 我方身上的字：**紅色是「我方被扣血」的專屬顏色**，其他一律不得用紅。
         舊版是看「有沒有 player-event 這個類別」來決定紅不紅，但吸血／吸魔／
         岩甲護盾走的是 floatText（沒有那個類別），於是回血也被塗成紅色，
         玩家看到滿畫面紅字會以為自己在狂掉血。改成看語意分類。 */
      if (cls.indexOf('skill-cast') >= 0) {
        s.fill = '#ffd43b'; s.size = 20; s.rise = 0;
        s.life = cls.indexOf('skill-cast-total') >= 0
          ? PLAYER_SKILL_TOTAL_FLOAT_LIFE_SEC : PLAYER_SKILL_FLOAT_LIFE_SEC;
        return s;
      }
      var isDamageToUs = cls.indexOf('mdmg') >= 0 || /^\s*(爆擊\s*)?-/.test(text);
      if (isDamageToUs) {
        s.fill = '#ff6b6b'; s.size = 16;
        if (isCrit) { s.size += 4 - CRIT_FLOAT_SHRINK_PX; s.fill = '#ff3b3b'; }
        s.life /= DAMAGE_FLOAT_SPEEDUP;
        return s;
      }
      if (cls.indexOf('heal') >= 0) { s.fill = '#6dfb8f'; return s; }              // 回血：綠
      if (cls.indexOf('mp') >= 0) { s.fill = '#5fb2ff'; return s; }                // 回魔：藍
      if (cls.indexOf('shield') >= 0) { s.fill = '#8fd8ff'; s.size = 14; return s; } // 護盾：淺藍
      if (cls.indexOf('dodge') >= 0 || cls.indexOf('defend') >= 0) { s.fill = '#9aa5b1'; s.size = 13; return s; }
      if (cls.indexOf('debuff') >= 0) { s.fill = '#c58cff'; return s; }            // 中了負面：紫
      if (cls.indexOf('buff') >= 0 || cls.indexOf('attack') >= 0) { s.fill = '#ffd75e'; return s; }
      if (/^\+/.test(text)) { s.fill = '#6dfb8f'; return s; }                      // 沒標類別但是 +：當回復
      s.fill = '#9ecbff';
      return s;
    }
    /* 敵方側：普攻白、技能金、暴擊放大。時間與 rise 對齊 CSS DOM 路徑，
       讓 ?canvas=0 前後的傷害數字有相同的「彈出→上浮→淡出」節奏。 */
    if (text === 'MISS' || cls.indexOf('miss') >= 0) {
      s.fill = '#9aa5b1'; s.size = 13; s.life = 0.62;
      return s;
    }
    // 菁英詞條（js/elite.js）：施放時頭上浮出「圖示＋技能名」；治療／回血字樣
    if (cls.indexOf('elite-cast') >= 0) { s.fill = '#f0c8ff'; s.size = 17; s.rise = 54; s.life = 1.25; return s; }
    if (cls.indexOf('elite-heal') >= 0) { s.fill = '#6dfb8f'; s.size = 14; s.rise = 40; return s; }
    var isSkillDamage = cls.indexOf('enemy-skill') >= 0;
    var isAttackDamage = cls.indexOf('enemy-attack') >= 0;
    if (isSkillDamage) { s.fill = '#ffd75e'; s.size = 17; }
    if (isCrit) {
      s.fill = '#ffb347'; s.size = (isHigh ? 26 : 21) - CRIT_FLOAT_SHRINK_PX; s.rise = 44; s.life = 0.76;
      if (isHigh) s.fill = '#ff7b3c';
    }
    if (isSkillDamage || isAttackDamage) {
      s.rise = isSkillDamage ? 42 : 38;
      s.life = isSkillDamage ? (isCrit ? 0.8 : 0.74) : (isCrit ? 0.72 : 0.68);
      if (isHigh && isCrit) s.life *= 2;
    }
    s.life /= DAMAGE_FLOAT_SPEEDUP;
    return s;
  }
  function floatDamageGroupId(cls) {
    var match = /(?:^|\s)damage-group-([A-Za-z0-9_-]+)/.exec(cls || '');
    return match ? match[1] : '';
  }
  function floatMergeKey(elId, cls) {
    var groupId = floatDamageGroupId(cls);
    /* 指定群組代表同一次主普攻的連擊段數：不受短合併窗限制，
       但 elId 仍保留在 key 中，確保不同敵人的數字不會互相累加。 */
    if (groupId) return elId + '|damage-group:' + groupId;
    /* 舊事件維持同目標、同類別在短窗內合併成一個滾動數字 */
    var base = (cls || '').replace(/crit-high-roll/, '').trim();
    return elId + '|' + base;
  }
  function isSkillCastFloatEvent(ev) {
    return !!ev && String(ev.cls || '').indexOf('skill-cast') >= 0;
  }
  /* 找一個不會壓到別人的位置。
     同一瞬間常有三四個字落在同一點（傷害、護盾吸收、吸血、吸魔），
     舊版只給 ±18px 的隨機抖動，數字一多必然疊成一團看不清楚。
     這裡改成實際做碰撞檢查：疊到了就往上讓一行，讓滿了就往旁邊挪一欄。
     這裡的座標都是直立空間（world 的直屬座標）；node.x/y 在呼叫期間也暫時是直立空間，
     放好之後由 onFloat 記進 f.lx/f.ly、再換成螢幕位置（飄字畫在螢幕層，見 worldToScreenPoint）。
     所以跟別的飄字比對要用它們的 lx/ly，不是 node.x/y（那已經是螢幕座標）。 */
  function placeFloatNode(node, baseX, baseY) {
    node.x = baseX + (Math.random() * 16 - 8);
    node.y = baseY;
    var w = node.width || 20, h = node.height || 16;
    var lane = 0;
    for (var pass = 0; pass < 12; pass++) {
      var hit = null;
      for (var i = S.floats.length - 1, seen = 0; i >= 0 && seen < 16; i--, seen++) {
        var o = S.floats[i];
        if (!o || o.dead || !o.node || o.node.destroyed) continue;
        var ow = o.node.width || 20, oh = o.node.height || 16;
        /* anchor 是 (0.5, 1)：x 是中心、y 是底邊 */
        if (Math.abs(o.lx - node.x) >= (w + ow) / 2 - 2) continue;
        if (node.y - h >= o.ly || o.ly - oh >= node.y) continue;
        hit = o; break;
      }
      if (!hit) break;
      node.y = hit.ly - (hit.node.height || 16) - 3;
      if (baseY - node.y > 96) {           // 這一欄疊太高了，換一欄重來
        lane++;
        node.x = baseX + (lane % 2 ? 1 : -1) * (34 + Math.floor(lane / 2) * 30);
        node.y = baseY;
      }
    }
  }

  function onFloat(ev) {
    if (!ev) return;
    if (typeof isDamageNumbersEnabled === 'function' && !isDamageNumbersEnabled()) return;
    if (!S.ready) {
      if (!S.failed && S.initStarted) queueFloatUntilReady(ev);
      return;
    }
    if (documentHidden()) return;   // 背景分頁：ui.js 已改走「只記最新」路徑，這裡擋 setTimeout 殘留
    if (ev.elId === 'tp-float') ev = Object.assign({}, ev, { elId: 'pv-float' });
    /* 與特效同理：飄字要落在「畫面上那一刻」的實體身上（見 onVfx 的說明）。 */
    if (!ev._buffered) { ev._buffered = true; ev.delayMs = (ev.delayMs || 0) + POS_BUFFER_MS; }
    var delay = Math.max(0, ev.delayMs || 0);
    if (delay > 0) {
      laterFrame(function () {
        if (!enemyFloatTargetAvailable(ev.elId)) return;
        onFloat({ elId: ev.elId, text: ev.text, cls: ev.cls, damageValue: ev.damageValue, _buffered: true });
      }, delay, 0);
      return;
    }
    if (!enemyFloatTargetAvailable(ev.elId)) return;

    var val = Number(ev.damageValue);
    var damageGroupId = floatDamageGroupId(ev.cls);
    var mergeable = isFinite(val) && val > 0 && /^[-+]?/.test(ev.text || '') && (ev.cls || '').indexOf('player-event') < 0;
    if (mergeable) {
      var key = floatMergeKey(ev.elId, ev.cls);
      var exist = S.floatMerge[key];
      var groupMerge = !!damageGroupId;
      if (exist && !exist.dead &&
          (groupMerge || nowMs() - exist.bornAt < FLOAT_MERGE_MS) &&
          (groupMerge || exist.hits < 8)) {
        exist.total += val;
        exist.hits++;
        exist.node.text = exist.prefix + fmtNum(exist.total);
        exist.t = Math.min(exist.t, exist.life * 0.3);   // 延壽，讓連段看得完
        return;
      }
    }
    var skillCastEvent = isSkillCastFloatEvent(ev);
    if (!skillCastEvent) {
      /* 技能名稱＋總傷害是完整的一組提示，不能被一般傷害洪峰淘汰。
         容量只計算非技能飄字；若滿了，找最舊的非技能字移除。 */
      var ordinaryFloatCount = 0;
      for (var oi = 0; oi < S.floats.length; oi++) {
        if (!S.floats[oi].skillCast) ordinaryFloatCount++;
      }
      if (ordinaryFloatCount >= MAX_FLOATS) {
        var oldestIndex = -1;
        for (var fi = 0; fi < S.floats.length; fi++) {
          if (!S.floats[fi].skillCast) { oldestIndex = fi; break; }
        }
        var oldest = oldestIndex >= 0 ? S.floats.splice(oldestIndex, 1)[0] : null;
        if (oldest) {
          killFx(oldest);
          S.floatEvicted++;
          oldest.dead = true;
          /* 與自然到期路徑對稱：合併表的鍵含單調遞增的 mv-float-N，不清會累積 */
          if (oldest.mergeKey && S.floatMerge[oldest.mergeKey] === oldest) delete S.floatMerge[oldest.mergeKey];
        }
      }
    }
    var st = floatStyle(ev.elId, ev.cls, ev.text || '');
    var pt = screenPosOf(ev.elId);   // 飄字在直立空間（float 層），不走地面平面
    var playerTarget = ev.elId === 'pv-float' || ev.elId === 'tp-float';
    var playerDamage = playerTarget &&
      (String(ev.cls || '').indexOf('mdmg') >= 0 || /^\s*(爆擊\s*)?-/.test(String(ev.text || '')));
    var skillCast = playerTarget && skillCastEvent;
    var castLeft = String(ev.cls || '').indexOf('skill-cast-left') >= 0;
    var castRight = String(ev.cls || '').indexOf('skill-cast-right') >= 0;
    /* 玩家事件分區：有益效果在角色頭頂藍區，承傷在身體紅區；技能名稱／傷害從人物中心左右約 120px 出現。 */
    if (playerTarget && S.player) {
      if (skillCast) {
        var castOffset = castLeft ? -PLAYER_SKILL_FLOAT_SIDE_OFFSET
          : (castRight ? PLAYER_SKILL_FLOAT_SIDE_OFFSET : 0);
        pt = { x: S.player.root.x + castOffset, y: S.player.root.y - 34 };
      } else if (playerDamage) {
        pt = { x: S.player.root.x + (Math.random() * 60 - 30),
          y: S.player.root.y - 12 + Math.random() * 30 };
      } else {
        pt = { x: S.player.root.x + (Math.random() * 72 - 36),
          y: S.player.root.y - 96 + Math.random() * 26 };
      }
    }
    var node = new PIXI.Text({
      text: ev.text || '',
      style: {
        fontFamily: 'sans-serif', fontSize: st.size, fontWeight: st.weight,
        fill: st.fill, stroke: { color: st.stroke, width: Math.max(2, st.size / 6) }
      }
    });
    node.anchor.set(0.5, 1);
    placeFloatNode(node, pt.x, pt.y - 8);
    S.layers.float.addChild(node);
    var prefixMatch = /^([^0-9]*)/.exec(ev.text || '');
    var isEnemyDamageFloat = isEnemyEntityId(String(ev.elId || '')) &&
      (String(ev.cls || '').indexOf('enemy-attack') >= 0 ||
       String(ev.cls || '').indexOf('enemy-skill') >= 0);
    var isCritFloat = String(ev.cls || '').indexOf('crit') >= 0;
    var f = {
      node: node, t: 0, life: st.life, rise: st.rise, skillCast: skillCast,
      bornAt: nowMs(), hits: 1, total: isFinite(val) ? val : 0,
      prefix: prefixMatch ? prefixMatch[1] : '',
      /* 傷害數字沿用 DOM 的快速回彈：一般字從 0.72 倍起，
         0.12 秒內放大到約 1.1 倍，再回到 1 倍；暴擊只稍微放大峰值。
         會回彈的都是傷害數字，回彈時間跟壽命一起除以 DAMAGE_FLOAT_SPEEDUP。 */
      pop: (isEnemyDamageFloat ? 0.12 : (isCritFloat ? 0.18 : 0)) / DAMAGE_FLOAT_SPEEDUP,
      popStart: isEnemyDamageFloat ? 0.72 : 0.6,
      popPeak: isEnemyDamageFloat ? (isCritFloat ? 1.16 : 1.14) : 1.1,
      fadeTail: isEnemyDamageFloat,
      drift: castLeft ? -PLAYER_SKILL_FLOAT_DRIFT : (castRight ? PLAYER_SKILL_FLOAT_DRIFT : 0),
      /* 直立空間的位置（上浮、側滑都算在這裡）；node 本身畫在螢幕層，每幀由 tickWorld 換成螢幕位置 */
      lx: node.x, ly: node.y
    };
    var floatPt = worldToScreenPoint(f.lx, f.ly);   // 立刻放到螢幕位置，不要在直立空間座標閃一幀
    node.x = floatPt.x; node.y = floatPt.y;
    S.floats.push(f);
    if (mergeable) {
      f.mergeKey = floatMergeKey(ev.elId, ev.cls);
      S.floatMerge[f.mergeKey] = f;
    }
  }

  /* ============ 每幀更新 ============ */
  function tickWorld(ticker) {
    if (typeof GameClock !== 'undefined' && GameClock.isPaused()) return;
    tickAutoPerf();
    var dt = Math.min(0.05, (ticker.deltaMS || 16.7) / 1000);
    /* 轉場用真實時間走：暫停中也要把黑圈收完／張開，不能卡在全黑；
       掉幀時（一幀上百毫秒）也照實際經過的時間推進，否則黑幕會拖得比模擬層的登場還久、
       戰鬥已經開打畫面還是黑的。Pixi 的 deltaMS 會被 maxElapsedMS（100ms）夾住，所以自己量牆上時間；
       上限 0.5 秒只防「分頁回前景時一次跳過整段」。 */
    var sceneNow = nowMs();
    tickScene(S.sceneClock ? Math.min(0.5, Math.max(0, sceneNow - S.sceneClock) / 1000) : 0);
    S.sceneClock = sceneNow;
    if (S.paused) dt = 0;
    var t = nowMs();
    var rClock = renderClock();      // 這一幀要播放的模擬時刻（見內插緩衝）
    tickLevelUpQueue();
    /* 到期的延遲事件（特效、飄字、施法姿勢）在這裡一次處理，見 laterFrame。
       背景分頁不畫（與原本計時器回呼裡的 documentHidden 守門同義），直接清掉，避免回前景時一次補播。 */
    if (S.later.q.length) {
      if (documentHidden()) { S.later.dropped += S.later.q.length; S.later.q.length = 0; }
      else laterDrain(LATER_BUDGET_MS);
    }

  /* ---- 玩家：把模擬層算好的座標畫出來 ----
     跑向誰、跑多快、停在哪，全部是模擬層的事（js/battlefield.js bfTickPlayer）。
     顯示層在這裡只做兩件事：把 5Hz 的取樣補成逐幀連續（外推，作法同敵人），
     以及決定面向與走路動畫。
     ⚠️ 不要讓角色在這裡自己移動。顯示層自作主張的位移不會回饋給模擬層，
     敵人卻是照模擬層座標畫的，於是「看到的距離」與「打得到的距離」會分家。 */
    var p = S.player;
    tickEntityAnimation(p, ticker, dt);
    if (p && dt > 0) {
      /* 倒地／起身：fallK 0＝站著、1＝完全倒下。倒下快一點（被打倒），
         起身慢一點（撐起來），中間帶一點回彈，看起來才像個動作。 */
      var fallTarget = p.dead ? 1 : 0;
      var fallSpeed = p.dead ? 3.2 : 2.4;
      if (p.fallK !== fallTarget) {
        var stepK = fallSpeed * dt;
        p.fallK = (p.fallK < fallTarget) ? Math.min(fallTarget, p.fallK + stepK)
                                         : Math.max(fallTarget, p.fallK - stepK);
      }
      if (p.fallK > 0) {
        /* 有死亡動作的素材自己會倒下（die），不再把本體轉 90 度——疊上旋轉就是躺著再轉一次 */
        if (!p.dieAnim) {
          var ease = p.fallK * p.fallK * (3 - 2 * p.fallK);            // smoothstep
          var bounce = Math.sin(Math.min(1, p.fallK) * Math.PI) * 0.12;  // 倒下與起身途中的一點回彈
          /* 只翻轉角色本體；血條、法力條與文字都留在 root 上保持水平。 */
          p.bodyWrap.rotation = -(Math.PI / 2) * ease * p.facing - bounce * p.facing;
        }
        p.body.tint = 0x777777;
        p.fallTinted = true;
      } else if (p.bodyWrap.rotation !== 0 || p.fallTinted) {
        p.bodyWrap.rotation = 0;
        p.body.tint = 0xffffff;
        p.fallTinted = false;
      }
      if (p.dead) {
        var riseSec = typeof REVIVE_RISE_SEC === 'number' ? REVIVE_RISE_SEC : 1.5;
        if (p.rising) {
          /* 起身：迷霧隨起身退去；3D 把死亡動作倒著播，進度＝起身走了多少 */
          var riseProgress = Math.max(0, Math.min(1, 1 - p.riseLeft / riseSec));
          p.deathFogK = 1 - riseProgress;
          updateDeathFog(p.deathFogK);
          if (p.body && p.body.hero3d) hero3dDriveRise(p, riseProgress, 0);
        } else {
          p.deathFogK = Math.min(1, (p.deathFogK || 0) + dt / Math.max(1, p.deathFogDuration || 1));
          updateDeathFog(p.deathFogK);
        }
      }

      var moving = false;
      if (!p.dead) {
        var pAt = posSolve(p, rClock);
        var pdx = pAt.x - p.wx, pdy = pAt.y - p.wy;
        p.wx = pAt.x; p.wy = pAt.y; p.liftY = pAt.lift || 0;
        var pStep = Math.sqrt(pdx * pdx + pdy * pdy);
        /* 動畫遲滯：一有位移就立刻切走路，但要連續靜止一小段才切回站立。
           少了這段，位移在門檻上下抖動時走路／站立會逐幀互閃，
           看起來就像一下走路一下跑步。 */
        if (pStep > 0.5 * dt * 60) p.stillFor = 0;
        else p.stillFor = (p.stillFor || 0) + dt;
        moving = p.stillFor < 0.22;
        if (pStep > 0.6) {
          p.facing = pdx < 0 ? -1 : 1;
          /* 多方向：跑向哪就面向哪（帶遲滯）；出手動作播完之前方向由目標決定，不跟著移動轉走 */
          if (p.directional && !actionLocked(p)) turnToward(p, pdx, pdy, true);
        }
        /* 跑步的播放速度跟著實際移速走：幀定義的 strideSpeed 是「這個 fps 下腳步剛好對上」的速度，
           移速加成或減速時照比例調，腳不會在地上打滑。位移逐幀有小抖動，所以先平滑再用。 */
        var runMeta = p.curAnim === 'walk' && S.sheets[p.sheetName].manifest.anims.walk;
        if (runMeta && runMeta.strideSpeed > 0 && pStep > 0) {
          var spd = pStep / dt;
          p.runSpeed = p.runSpeed > 0 ? p.runSpeed + (spd - p.runSpeed) * Math.min(1, dt * 6) : spd;
          p.body.animationSpeed = S.sheets[p.sheetName].speeds.walk *
            Math.max(0.5, Math.min(1.8, p.runSpeed / runMeta.strideSpeed));
        }
      }
      if (moving !== p.walking) {
        p.walking = moving;
        p.baseAnim = moving ? 'walk' : 'idle';
        if (!moving) p.runSpeed = 0;
        if (!p.curAnim || p.curAnim === 'idle' || p.curAnim === 'walk') playAnim(p, p.baseAnim);
      }
      /* 3D：出手動作（普攻、技能）一律播完（使用者 2026-10-29：目標剛死、手才舉起來就切去跑步很怪）。
         動作中若角色已開始移動，剩下的揮擊會邊跑邊播完，播完才回到跑步／站立（見 playAnim 的 baseAnim）。
         以前這裡一有位移就把出手動作切成跑步，現在不再打斷。 */
      /* 出手時往前送一小段。多方向素材沿面向的那一格送（這是地面上的位移，縱向照投影壓縮） */
      var lungeX = 0, lungeY = 0;
      if (p.lunge > 0) {
        p.lunge = Math.max(0, p.lunge - dt);
        var lungeK = Math.sin((0.18 - p.lunge) / 0.18 * Math.PI) * 14;
        if (p.directional) {
          var lungeA = p.dir * Math.PI * 2 / S.sheets[p.sheetName].dirCount;
          lungeX = Math.cos(lungeA) * lungeK;
          lungeY = groundToScreenY(Math.sin(lungeA) * lungeK);
        } else {
          lungeX = lungeK * p.facing;
        }
      }
      p.bodyWrap.x = lungeX + (p.jolt > 0 ? (Math.random() * 2 - 1) * (p.joltX || HIT_JOLT_X) : 0);
      p.bodyWrap.y = lungeY - (p.dead ? 0 : (p.liftY || 0)) + (p.jolt > 0 ? (Math.random() * 2 - 1) * (p.joltY || HIT_JOLT_Y) : 0);
      if (p.revival) {
        var revivalLeft = typeof uiCountdownRemain === 'function'
          ? uiCountdownRemain(p.revival.endAt - p.revivalGt, p.revivalGt)
          : p.revival.endAt - p.revivalGt;
        var revivalProgress = Math.max(0, Math.min(1, 1 - revivalLeft / (p.revival.endAt - p.revival.startAt)));
        if (p.revival.mode === 'earthguard') {
          // 倒地動作播完（倒數尚未開始）→ 光束與倒數同時開始，逐漸站起；浮空到中段最高，五秒結束時落回原位。
          var earthguardDying = revivalLeft > p.revival.endAt - p.revival.startAt;
          if (earthguardDying) revivalProgress = 0;
          p.bodyWrap.y = -60 * Math.sin(Math.PI * revivalProgress);
          if (earthguardDying && p.dieAnim) {
            p.bodyWrap.rotation = 0;
          } else if (p.body && p.body.hero3d) {
            hero3dDriveRise(p, revivalProgress, 0);
            p.bodyWrap.rotation = 0;
          } else if (p.dieAnim && S.sheets[p.sheetName].anims.rise && revivalProgress >= 0.2) {
            if (p.curAnim !== 'rise') playAnim(p, 'rise');
            p.body.gotoAndStop(Math.min(p.body.totalFrames - 1,
              Math.floor((revivalProgress - 0.2) / 0.8 * p.body.totalFrames)));
            p.bodyWrap.rotation = 0;
          } else if (!p.dieAnim) {
            p.bodyWrap.rotation = -(Math.PI / 2) * (1 - revivalProgress) * p.facing;
          }
        } else {
          p.bodyWrap.y = -60 * revivalProgress;
          p.bodyWrap.rotation = 0;
        }
        p.bodyWrap.x = 0;
      }
      p.root.x = p.wx;
      p.root.y = groundToScreenY(p.wy);
      p.root.zIndex = p.root.y;
      /* 面向目標：只有朝右一版的舊素材，往左打就水平翻面；多方向素材每個方向都有自己的圖，不翻 */
      if (!p.dead) p.bodyWrap.scale.x = (!p.directional && p.facing < 0) ? -1 : 1;
      updateFlashJolt(p, dt);
    }
    /* 輪廓層在 dt === 0（暫停）也要對齊：它不是 root 的子節點，
       暫停時若跳過這一步，輪廓會停在上一次的位置。 */
    if (p) syncOutline(p);

    /* ---- 鏡頭：即時對準玩家 ----
       world 整層平移，玩家因此永遠在畫面正中央；地板是螢幕座標，
       靠 tilePosition 反向捲動假裝自己釘在世界上。
       world 的直屬座標是投影後的畫面座標，所以縱向對的是 玩家世界 y × GROUND_Y_SCALE。 */
    var world = S.layers.world;
    var cam = playerPos();
    if (S.shake > 0.2 && dt > 0) S.shake *= Math.pow(0.0025, dt);
    else if (dt > 0) S.shake = 0;
    var shx = S.shake > 0.2 ? (Math.random() * 2 - 1) * S.shake : 0;
    var shy = S.shake > 0.2 ? (Math.random() * 2 - 1) * S.shake * 0.6 : 0;
    world.x = S.W / 2 - cam.x + shx;
    world.y = S.H / 2 - groundToScreenY(cam.y) + shy;
    syncGroundScroll(cam, shx, shy);
    if (S.decor && !S.testMap) {
      // 地面裝飾的平面跟著 world 走（含震動）；擺件在 entity 層，本來就跟著 world
      S.layers.decorPlane.x = world.x;
      S.layers.decorPlane.y = world.y;
      S.decor.update({
        camX: cam.x, camY: cam.y, drawRect: sceneDrawRect(), W: S.W, H: S.H, dt: dt,
        playerX: p ? p.root.x : undefined, playerScreenY: p ? p.root.y : undefined
      });
    }
    if (S.arena && S.arena.active()) {
      S.layers.arenaPlane.x = world.x;
      S.layers.arenaPlane.y = world.y;
      S.arena.update({
        W: S.W, H: S.H, dt: dt, enraged: S.arenaEnraged,
        playerX: p ? p.root.x : undefined, playerScreenY: p ? p.root.y : undefined
      });
    }
    if (p && p.reviveText && p.reviveText.visible) {
      /* reviveText 在 overlay 上，跟著鏡頭中的玩家位置更新但永遠保持水平；開了透視要換到變形後的螢幕位置。 */
      var revivePt = worldToScreenPoint(p.root.x, p.root.y - 104);
      p.reviveText.x = revivePt.x;
      p.reviveText.y = revivePt.y;
    }
    if (p && p.reviveSubText && p.reviveSubText.visible) {
      var reviveSubPt = worldToScreenPoint(p.root.x, p.root.y + 26);
      p.reviveSubText.x = reviveSubPt.x;
      p.reviveSubText.y = reviveSubPt.y;
    }

    // 菁英標記：群組環、詞條圖示、狀態光環、生命鏈結連線（js/battle-elite.js）
    if (S.elite && dt > 0) S.elite.update(S.entities, dt, t);

    /* 敵人 */
    for (var id in S.entities) {
      if (!Object.prototype.hasOwnProperty.call(S.entities, id)) continue;
      var e = S.entities[id];
      if (dt <= 0) continue;
      // 3D NPC先依本幀位移設定步速，再推進動畫；攻擊與死亡仍走原時間。

      /* 站位與逼近由模擬層決定（js/battlefield.js 座標制），面板只有 5Hz。
         這裡照內插緩衝播放（見 posSolve）：畫面比模擬層晚一點點，
         換來完全等速的移動——這是「一格一格跳」與「忽快忽慢」的共同解。 */
      var eAt = posSolve(e, rClock);
      var edx = eAt.x - e.wx, edy = eAt.y - e.wy;
      e.wx = eAt.x; e.wy = eAt.y;
      var movedLen = Math.sqrt(edx * edx + edy * edy);

      if (e.data && e.data.towerBoss && e.state !== 'dying') {
        if (movedLen > .01 * dt && (e.curAnim === 'attack' || e.curAnim === 'cast')) {
          e.curAnim = ''; playAnim(e, 'walk');
        }
        if (e.pendingTowerAction) {
          if (movedLen > .01 * dt) e.pendingTowerAction.seconds -= dt;
          else if (e.pendingTowerAction.seconds > 0) {
            e.towerActionSeconds = e.pendingTowerAction.seconds;
            if (S.bossFx && e.npc3d) bossFxEach('beforeAct', e);
            playAnim(e, e.npc3d ? e.pendingTowerAction.anim : 'attack', 'idle');
            if (S.bossFx && e.npc3d) bossFxEach('onActPlayed', e, e.towerActionSeconds);
            e.towerActionSeconds = 0; e.pendingTowerAction = null;
          }
          if (e.pendingTowerAction && e.pendingTowerAction.seconds <= 0) e.pendingTowerAction = null;
        }
      }

      if (e.npcSprite || e.npc3d) {
        /* 序列幀自己會動：不套擺動／呼吸。走路與站立依實際位移切換；出招中與死亡中不打斷。 */
        if (e.state !== 'dying') {
          var hasWalk = e.npc3d || S.sheets[e.sheetName].anims.walk;
          var movingNpc = movedLen > (e.npc3d ? .01 * dt : 0.6 * dt * 60);
          var wantAnim = (hasWalk && (e.state === 'entering' || movingNpc)) ? 'walk' : 'idle';
          e.baseAnim = wantAnim;
          if ((e.curAnim === 'idle' || e.curAnim === 'walk') && e.curAnim !== wantAnim) playAnim(e, wantAnim);
        }
        if (e.npc3d && e.state !== 'dying') {
          Npc3D.move(e.body, movedLen, dt);
          var target = playerPos();
          e.body.hero3dFace(movedLen > .1 ? edx : target.x - e.wx,
                          movedLen > .1 ? edy : target.y - 26 - e.wy);
        }
      } else if (e.state === 'entering' || movedLen > 0.6 * dt * 60) {
        /* 走路擺動：小怪左右搖 + 輕微縮放跳動（類倖存者小怪步態） */
        e.bodyWrap.rotation = Math.sin(t / 90 * e.wobble) * 0.08;
        e.bodyWrap.scale.y = 1 + Math.sin(t / 80 * e.wobble) * 0.045;
      } else if (e.state === 'idle') {
        /* 待機呼吸：縮放 + 微搖，讓場面一直是活的 */
        e.bobPhase += dt * (2 + e.wobble);
        e.bodyWrap.scale.y = 1 + Math.sin(e.bobPhase) * 0.035;
        e.bodyWrap.rotation = Math.sin(e.bobPhase * 0.7) * 0.03;
      }
      tickEntityAnimation(e, ticker, dt);

      if (e.state === 'entering') {
        e.enterT += dt;
        /* 進場淡入。模擬層在離我方 BF_SPAWN_DIST 的圓周上生成（原意是「畫面外一點」），
           但斜俯視把縱向壓成 GROUND_Y_SCALE 之後，從正上下方生成的敵人會落在畫面裡面，
           直接出現就是憑空冒出來。生成距離是遊戲節奏（走多久才接觸），不能為了畫面去改，
           所以在這裡淡入；左右兩側本來就在畫面外，淡不淡看不出差別。 */
        e.root.alpha = Math.min(1, e.enterT / Math.min(ENEMY_FADE_IN_SEC, e.enterDur));
        if (e.enterT >= e.enterDur) { e.state = 'idle'; e.root.alpha = 1; }
      }

      if (e.state === 'idle') {
        /* 出手時往玩家撲一下（純表演；模擬層已經確認打得到才會出手）。 */
        if (e.lunge > 0) {
          e.lunge = Math.max(0, e.lunge - dt);
          var dur = e.lungeDur || 0.3;
          var lk = Math.sin((1 - e.lunge / dur) * Math.PI);
          var pc = playerPos();
          var ldx = pc.x - e.wx, ldy = (pc.y - 26) - e.wy;
          var ldist = Math.sqrt(ldx * ldx + ldy * ldy) || 1;
          var reach = Math.min(Math.max(0, ldist - ENEMY_CONTACT_GAP), ENEMY_MAX_CHARGE) * lk;
          e.dashX = ldx / ldist * reach;
          e.dashY = ldy / ldist * reach;
        } else {
          e.dashX = 0; e.dashY = 0;
        }
      }

      if (e.state === 'dying') {
        /* 死亡進度用 dt 累積：暫停時屍體凍結，不會在解除暫停時瞬間消失 */
        e.dieT = (e.dieT || 0) + dt;
        var dieT = e.dieT;
        if (e.realDeath && e.sprDie) {
          /* 死亡動畫播完再淡出 */
          var sdk = Math.max(0, Math.min(1, (dieT - (e.dieDur || 0.6)) / 0.3));
          e.root.alpha = 1 - sdk;
          if (sdk >= 1) { destroyEntity(id); continue; }
        } else if (e.realDeath) {
          /* 死亡：壓扁 + 淡出 + 微沉 */
          var dk = Math.min(1, dieT / 0.6);
          e.bodyWrap.scale.y = 1 - dk * 0.5;
          e.bodyWrap.scale.x = 1 + dk * 0.18;
          e.root.alpha = 1 - dk;
          e.root.y = groundToScreenY(e.wy) + dk * 6;
          if (dk >= 1) { destroyEntity(id); continue; }
        } else {
          /* 非死亡消失（換關）：快速淡出 */
          e.root.alpha -= dt * 4;
          if (e.root.alpha <= 0) { destroyEntity(id); continue; }
        }
      }

      if (e.npcSprite && e.npcFacing && e.state !== 'dying') {
        /* 原圖朝右的角色面向玩家（水平差 6 以內不翻，免得貼身時左右抖動） */
        var faceDx = playerPos().x - e.wx;
        if (Math.abs(faceDx) > 6) {
          var faceSign = (faceDx >= 0 ? 1 : -1) * e.npcFacing, faceAbs = Math.abs(e.body.scale.x);
          if (e.body.scale.x !== faceSign * faceAbs) e.body.scale.x = faceSign * faceAbs;
        }
      }
      updateFlashJolt(e, dt);
      syncNpcRankGlow(e);
      /* 撲擊位移是世界座標（地面上的一段路），跟站位一起投影 */
      e.root.x = e.wx + (e.dashX || 0);
      if (e.state !== 'dying') {
        e.root.y = groundToScreenY(e.wy + (e.dashY || 0));
      }
      e.bodyWrap.x = e.jolt > 0 ? (Math.random() * 2 - 1) * (e.joltX || HIT_JOLT_X) : 0;
      e.bodyWrap.y = e.jolt > 0 ? (Math.random() * 2 - 1) * (e.joltY || HIT_JOLT_Y) : 0;
      e.root.zIndex = e.root.y + (e.isBoss ? 1000 : 0);
      /* 位置定了才抵銷透視（鏡頭在上面幾行剛算完，用舊的會差一幀） */
      applyEntityBillboard(e);
    }

    /* ---- 互斥推擠 ----
       全部朝角色擠過去，不推開就會整群疊成一坨。推完形成一圈人牆，
       擠不進內圈的自然被排到外圈——這是「站位」唯一的來源，沒有預先算好的格子。 */
    /* 特效 */
    if (dt > 0) {
      for (var i = S.fx.length - 1; i >= 0; i--) {
        var fx = S.fx[i];
        var alive = false;
        if (!fx.dead) {
          try { alive = fx.update(dt); } catch (err) { alive = false; }
          if (alive && fx.node) fx.node.zIndex = Number.isFinite(fx.node.__sortY) ? fx.node.__sortY : fx.node.y;
        }
        if (!alive) {
          killFx(fx);
          S.fx.splice(i, 1);
        }
      }
      /* 飄字 */
      for (i = S.floats.length - 1; i >= 0; i--) {
        var f = S.floats[i];
        f.t += dt;
        var fk = Math.min(1, f.t / f.life);
        f.ly -= (f.rise / f.life) * dt;
        if (f.drift) f.lx += (f.drift / f.life) * dt;
        /* 飄字畫在螢幕層、不跟著透視變形：只把位置換到透視後目標所在的地方，字的大小照舊 */
        var floatAt = worldToScreenPoint(f.lx, f.ly);
        f.node.x = floatAt.x; f.node.y = floatAt.y;
        /* 傷害字要像影片一樣一出現就可讀，只在最後四分之一淡出；
           其他 Canvas 浮字保留原本的淡入／淡出曲線。 */
        f.node.alpha = f.fadeTail
          ? (fk > 0.75 ? 1 - (fk - 0.75) / 0.25 : 1)
          : (fk < 0.15 ? fk / 0.15 : (1 - (fk - 0.15) / 0.85));
        if (f.pop > 0) {
          var pk = Math.min(1, f.t / f.pop);
          var popK = pk < 0.55 ? pk / 0.55 : 1 - (pk - 0.55) / 0.45;
          var popScale = pk < 0.55
            ? f.popStart + (f.popPeak - f.popStart) * popK
            : 1 + (f.popPeak - 1) * popK;
          f.node.scale.set(popScale);
        }
        if (fk >= 1) {
          f.dead = true;
          f.node.destroy();
          S.floats.splice(i, 1);
          /* 合併表逐項清理：鍵是單調遞增的 mv-float-N，不清會無限增長 */
          if (f.mergeKey && S.floatMerge[f.mergeKey] === f) delete S.floatMerge[f.mergeKey];
        }
      }
    }

    /* Preset 化 VFX：飛行物前進、場域到期、光環跟隨都在這裡推進。
       暫停時 dt 已經是 0，因此不必另外判斷 S.paused。 */
    if (S.bossFx) bossFxEach('update', dt);
    if (S.vfxrt) S.vfxrt.update(dt);
  }

  /* 專屬戰鬥特效的BOSS（S.bossFx：鬼面、巫妖…）共用同一組掛勾：attack／beforeAct／onActPlayed／onDeath／update／clear。 */
  function bossFxEach(method, a, b) {
    var list = S.bossFx;
    if (!list) return;
    for (var i = 0; i < list.length; i++) list[i][method](a, b);
  }
  function bossFxClaims(spec) {
    var list = S.bossFx;
    if (!list) return false;
    for (var i = 0; i < list.length; i++) if (list[i].attack(spec)) return true;
    return false;
  }

  function updateFlashJolt(ent, dt) {
    if (ent.flash > 0) {
      ent.flash = Math.max(0, ent.flash - dt);
      /* 整個窗口都用元素色染（等同 DOM 版 vfx-hit-<elem>），結束復原 */
      if (ent.flash > 0) setBodyTint(ent, ent.flashTint || 0xff8888, true);
      else setBodyTint(ent, 0xffffff, false);
    }
    if (ent.jolt > 0) ent.jolt = Math.max(0, ent.jolt - dt);
    /* 受擊縮放彈跳：作用在 root（含血條一起彈），快去快回 */
    if (ent.pop > 0 && ent.root && !ent.root.destroyed) {
      ent.pop = Math.max(0, ent.pop - dt);
      var pk = 1 - ent.pop / (ent.popDur || 0.15);
      ent.root.scale.set(1 + Math.sin(pk * Math.PI) * 0.13);
      if (ent.pop <= 0) ent.root.scale.set(1);
    }
  }
  function setBodyTint(ent, color, boost) {
    var b = ent.body;
    if (!b || b.destroyed) return;
    if (ent.dead) return;                     // 玩家倒地保持灰色
    b.tint = color;
    b.alpha = boost ? 0.95 : 1;
  }

  /* ============ 佈景 ============ */
  function buildScene() {
    var app = S.app;
    /* 三層結構（鏡頭跟隨角色）：
         bg     螢幕座標。地板用 TilingSprite 鋪滿畫布，tilePosition 反向跟著鏡頭捲動，
                看起來就是釘在世界上的地板；暗角也在這層。
         world  實體、特效、飄字都放這裡，整層依鏡頭平移
                （所以角色永遠在畫面中央，是鏡頭跟著他，不是他被釘在中間）。
                直屬座標是斜俯視投影後的畫面座標；特效層包在兩個地面平面容器裡用世界座標
                （見檔頭「斜俯視投影」）。
         overlay 螢幕座標。BOSS 血條、空場提示、暫停遮罩。 */
    var bg = new PIXI.Container();
    /* 地板：地面平面容器（scale.y = GROUND_Y_SCALE）裡鋪一張轉 GROUND_TILE_ROTATION 的 TilingSprite。
       順序很重要：先在世界平面裡轉、再由容器縱向壓縮，菱形才是正的；把壓縮寫在 tileScale 上
       會變成先壓再轉，得到歪斜的平行四邊形。貼圖本身維持正方形（正式圖直接換檔即可）。 */
    var groundPlane = new PIXI.Container();
    groundPlane.scale.set(1, GROUND_Y_SCALE);
    var ground = new PIXI.TilingSprite({ texture: groundFallbackTexture(), width: S.W, height: S.H });
    ground.tileRotation = GROUND_TILE_ROTATION;
    groundPlane.addChild(ground);
    bg.addChild(groundPlane);
    S.groundTile = ground;
    loadGroundTexture(null);

    /* 地形裝飾的地面平面（見 js/battle-decor.js）：地板之上、暗角之下。
       和 groundUnder 一樣縱向壓成 GROUND_Y_SCALE、子節點用世界座標；位置每幀對齊 world（含鏡頭震動）。
       decorDecal 是一般混色的色塊／裂痕／碎石，decorLight 是火盆地面光等加色光暈（分開放才能各自合批）。 */
    var decorPlane = new PIXI.Container();
    decorPlane.scale.set(1, GROUND_Y_SCALE);
    var decorDecal = new PIXI.Container();
    var decorLight = new PIXI.Container();
    decorPlane.addChild(decorDecal);
    decorPlane.addChild(decorLight);
    bg.addChild(decorPlane);

    /* 封魔塔魔王祭壇的地面平面（js/battle-arena.js）：法陣、裂隙、深淵、火盆地面光。
       和地形裝飾同一種做法（世界座標、scale.y = GROUND_Y_SCALE、每幀對齊 world）；
       arenaBase 一般混色（刻痕、深淵），arenaGlow 加色（法陣光、裂隙光）。 */
    var arenaPlane = new PIXI.Container();
    arenaPlane.scale.set(1, GROUND_Y_SCALE);
    var arenaBase = new PIXI.Container();
    var arenaGlow = new PIXI.Container();
    arenaPlane.addChild(arenaBase);
    arenaPlane.addChild(arenaGlow);
    bg.addChild(arenaPlane);

    /* 暗角 */
    var vig = new PIXI.Sprite(vignetteTexture());
    vig.width = S.W; vig.height = S.H;
    bg.addChild(vig);
    S.vignette = vig;

    var world = new PIXI.Container();
    var zone = new PIXI.Container();
    zone.sortableChildren = true;
    var entity = new PIXI.Container();
    entity.sortableChildren = true;
    var fx = new PIXI.Container();
    fx.sortableChildren = true;
    var floatLayer = new PIXI.Container();
    /* Preset 化 VFX 的兩個掛載點（見 docs/vfx/VFX_RUNTIME_ADAPTER.md）。
       ⚠️ 一定要獨立成層，不能掛進 zone／fx：sweepOrphanFxNodes 會把那兩層裡
       「沒有被 S.fx 追蹤」的孩子全部 destroy，Core 的節點會被當成孤兒清掉。 */
    var presetZone = new PIXI.Container();
    var presetFx = new PIXI.Container();
    var actorFront = new PIXI.Container();
    actorFront.sortableChildren = true;
    var airBack = new PIXI.Container();
    airBack.sortableChildren = true;
    var airFx = new PIXI.Container();
    airFx.sortableChildren = true;
    // 敵方子彈是即將到來的威脅：置於玩家技能光暈之上、浮字與HUD之下。
    var enemyAir = new PIXI.Container();
    enemyAir.sortableChildren = true;
    var presetAir = new PIXI.Container();
    airFx.addChild(presetAir);
    var presetBillboard = new PIXI.Container();
    airFx.addChild(presetBillboard);
    /* 空中物保持螢幕 billboard；後方空中物和前方空中物之間補畫角色本體。
       只補本體，不複製影子或 HUD；前景仍由前方空中層正常遮住角色。 */
    var airPlayer = new PIXI.Sprite(PIXI.Texture.EMPTY);
    airPlayer.visible = false;
    /* 玩家三條狀態條必須在所有敵人、敵方血條／名稱與傷害浮字之上，避免被任何戰鬥表現層蓋住。
       與傷害浮字一樣畫在螢幕層、不跟著透視變形，位置每幀跟著角色換（見 worldToScreenPoint）。 */
    var playerHud = new PIXI.Container();
    /* 穿透式角色輪廓：必須在所有特效之上（那正是它存在的理由），但仍在飄字與
       玩家 HUD 之下。整層只有一個精靈，成本等同多畫一張貼圖。 */
    var outlineLayer = new PIXI.Container();
    var overlay = new PIXI.Container();
    /* 地面平面：子層用世界座標，由容器的 scale.y 一次投影（位置與形狀都壓縮）。
       只放舊畫法（zone／fx）：那些是程式照世界尺寸畫的，貼地的圓投影後剛好是橢圓。
       特效有的在實體下面、有的在上面，所以分成上下兩個，縮放完全相同。
       Preset 的兩層（presetZone／presetFx）在直立空間、不壓縮：Preset 本來就是照斜視畫面畫的
       （地面光圈已經壓扁、往上是高度），壓了會把地面光圈壓兩次、直立的特效變矮。
       位置由 VFX Runtime 換成畫面座標（見 bootVfxRuntime 的 groundScale 與畫面座標版 ctx）。 */
    var groundUnder = new PIXI.Container();
    var groundOver = new PIXI.Container();
    groundUnder.scale.set(1, GROUND_Y_SCALE);
    groundOver.scale.set(1, GROUND_Y_SCALE);
    groundUnder.addChild(zone);
    groundOver.addChild(fx);
    world.addChild(groundUnder); world.addChild(presetZone);
    world.addChild(entity);
    world.addChild(groundOver); world.addChild(presetFx);
    world.addChild(outlineLayer);
    /* 場景根＝地板＋world。開了輕微透視（見 PERSPECTIVE_TOP_SCALE）時它不掛在 stage 上，
       每幀先畫進離屏貼圖再由透視網格貼到畫面；沒開就直接掛在 stage 上。由 syncPerspective 決定。 */
    var sceneRoot = new PIXI.Container();
    sceneRoot.addChild(bg);
    sceneRoot.addChild(world);
    /* 場景、空中角色與特效共用鏡頭；HUD留在實際畫布座標。 */
    var cameraStage = new PIXI.Container();
    cameraStage.scale.set(S.cameraScale || 1);
    app.stage.addChild(cameraStage);
    cameraStage.addChild(sceneRoot);
    S.cameraStage = cameraStage;
    /* 天氣粒子（飄沙、落雪、螢火蟲…）：螢幕座標、不跟著透視變形，在場景之上、所有戰鬥表現之下。 */
    var decorAmbient = new PIXI.Container();
    cameraStage.addChild(decorAmbient);
    /* 魔王祭壇的灰燼、火星與心跳光暈：螢幕座標，與天氣粒子同一層級 */
    var arenaAmbient = new PIXI.Container();
    cameraStage.addChild(arenaAmbient);
    /* 傷害浮字與玩家 HUD 在場景外的螢幕層：不跟著透視變形（字不會被拉歪、上面縮小下面放大），
       每幀只把位置換到透視後的落點（worldToScreenPoint）。順序仍是 場景 < 浮字 < 玩家 HUD < overlay。 */
    cameraStage.addChild(airBack);
    cameraStage.addChild(airPlayer);
    /* 近側石碑是實體遮擋，必須在角色之上——包含 airPlayer 補畫的那份本體。
       原本掛在 world 裡（輪廓層之後），但只要場上有任何「角色後方的空中物」（airBack 非空），
       airPlayer 就會在鏡頭層把本體重畫一次、蓋過 world 裡所有東西，石碑便整個跑到人物後面。
       所以改掛在 airPlayer 之後的鏡頭層，座標走 projectBillboardTransform（以腳點定遠近）。 */
    cameraStage.addChild(actorFront);
    cameraStage.addChild(airFx);
    cameraStage.addChild(enemyAir);
    app.stage.addChild(floatLayer);
    app.stage.addChild(playerHud);
    app.stage.addChild(overlay);
    S.bgLayer = bg;
    S.sceneRoot = sceneRoot;

    /* 死亡時獨立覆蓋黑色暗角：中心透明區由大逐步縮小，外圍因此像淡紅色視野迷霧
       從四周壓向倒地的玩家。用螢幕座標層，避免鏡頭移動時迷霧跟著世界漂移。 */
    var deathFogCanvas = document.createElement('canvas');
    deathFogCanvas.width = deathFogCanvas.height = 512;
    var deathFog = new PIXI.Sprite(PIXI.Texture.from(deathFogCanvas));
    deathFog.visible = false;
    overlay.addChild(deathFog);
    S.deathFogCanvas = deathFogCanvas;
    S.deathFogTex = deathFog.texture;
    S.deathFog = deathFog;

    /* 空場提示（只在高塔戰期間顯示；野外的「搜索敵人中…」已移除） */
    var emptyText = new PIXI.Text({
      text: STR(448),
      style: { fontFamily: 'sans-serif', fontSize: 15, fill: '#8b93a3', stroke: { color: '#000', width: 3 } }
    });
    emptyText.anchor.set(0.5);
    emptyText.visible = false;
    overlay.addChild(emptyText);
    S.emptyText = emptyText;

    /* 暫停遮罩 */
    var veil = new PIXI.Container();
    var veilBg = new PIXI.Graphics();
    veil.addChild(veilBg);
    var veilText = new PIXI.Text({
      text: STR(449),
      style: { fontFamily: 'sans-serif', fontSize: 22, fontWeight: 'bold', fill: '#e8ecf4', stroke: { color: '#000', width: 4 } }
    });
    veilText.anchor.set(0.5);
    veil.addChild(veilText);
    veil.visible = false;
    overlay.addChild(veil);
    S.pauseVeil = { root: veil, bg: veilBg, text: veilText };

    /* 魔王戰的登場標題卡（BOSS 名字），在所有戰鬥表現之上 */
    var arenaTitle = new PIXI.Container();
    overlay.addChild(arenaTitle);

    S.layers = {
      world: world, zone: zone, entity: entity, fx: fx, float: floatLayer,
      presetZone: presetZone, presetFx: presetFx, actorFront: actorFront, airBack: airBack, airPlayer: airPlayer,
      airFx: airFx, enemyAir: enemyAir, presetAir: presetAir, presetBillboard: presetBillboard,
      groundUnder: groundUnder, groundOver: groundOver,
      outline: outlineLayer,
      playerHud: playerHud, overlay: overlay,
      decorPlane: decorPlane, decorDecal: decorDecal, decorLight: decorLight, decorAmbient: decorAmbient,
      arenaPlane: arenaPlane, arenaBase: arenaBase, arenaGlow: arenaGlow, arenaAmbient: arenaAmbient, arenaTitle: arenaTitle
    };
    drawDeathFog(0);
    layoutScene();
  }
  /* 暗角：用一張放射漸層貼圖拉伸覆蓋畫布。
     原本是層層描邊，換成有紋理的地板後那些邊會變成一塊生硬的暗色方框。 */
  var _vignetteTex = null;
  function vignetteTexture() {
    if (_vignetteTex) return _vignetteTex;
    var c = document.createElement('canvas');
    c.width = c.height = 256;
    var g = c.getContext('2d');
    var grad = g.createRadialGradient(128, 128, 40, 128, 128, 150);
    grad.addColorStop(0, 'rgba(0,0,0,0)');
    grad.addColorStop(0.62, 'rgba(0,0,0,0.10)');
    grad.addColorStop(1, 'rgba(0,0,0,0.55)');
    g.fillStyle = grad;
    g.fillRect(0, 0, 256, 256);
    _vignetteTex = PIXI.Texture.from(c);
    return _vignetteTex;
  }
  function drawDeathFog(k) {
    if (!S.deathFogCanvas || !S.deathFogTex) return;
    k = Math.max(0, Math.min(1, Number(k) || 0));
    /* 以正方形貼圖等比覆蓋畫布，讓中心視野保持圓形；內圈半徑隨 k 收縮。 */
    var c = S.deathFogCanvas;
    var g = c.getContext('2d');
    var center = c.width / 2;
    var inner = (0.42 - 0.40 * k) * center;
    var outer = inner + (0.20 - 0.04 * k) * center;
    g.clearRect(0, 0, c.width, c.height);
    var grad = g.createRadialGradient(center, center, inner, center, center, outer);
    grad.addColorStop(0, 'rgba(180, 0, 20, 0)');
    /* 最高不透明度 10%，保留紅色警示感但不遮住戰鬥畫面。 */
    grad.addColorStop(0.45, 'rgba(180, 0, 20, 0.03)');
    grad.addColorStop(0.78, 'rgba(180, 0, 20, 0.07)');
    grad.addColorStop(1, 'rgba(180, 0, 20, 0.10)');
    g.fillStyle = grad;
    g.fillRect(0, 0, c.width, c.height);
    if (S.deathFogTex.source && typeof S.deathFogTex.source.update === 'function') {
      S.deathFogTex.source.update();
    } else if (typeof S.deathFogTex.update === 'function') {
      S.deathFogTex.update();
    }
  }
  function updateDeathFog(k) {
    var p = S.player;
    if (!p || !S.deathFog) return;
    k = Math.max(0, Math.min(1, Number(k) || 0));
    /* 不必每個 rAF 都重繪 Canvas；約 60 段已足夠讓 5 秒動畫平順。 */
    var bucket = Math.round(k * 60) / 60;
    if (p.deathFogDrawnK === bucket) return;
    p.deathFogDrawnK = bucket;
    drawDeathFog(bucket);
  }
  function layoutScene() {
    if (!S.layers) return;
    var W = S.canvasW || S.W, H = S.canvasH || S.H;
    /* 祭壇以虛擬視野鋪天氣；標題留在HUD，抵銷其虛擬視野置中位置。 */
    if (S.layers.arenaTitle) S.layers.arenaTitle.position.set((W - S.W) / 2, (H - S.H) * 0.3);
    syncPerspective();
    /* 要畫出來的範圍（平行投影的畫面座標）：沒開透視就是畫布，開了是離屏貼圖涵蓋的那一塊（見 perspectiveLayout）。 */
    var R = sceneDrawRect();
    /* 地板鋪滿這個範圍再多一格，鏡頭移動時邊緣不會露出底色。
       地板在地面平面容器裡（縱向被壓成 GROUND_Y_SCALE），本地的高度與位置要換回世界單位。
       ⚠️ 本地尺寸必須是正方形：Pixi v8 的 TilingSprite 在寬高不同時，tileRotation 會被長寬比拉歪
       （2026-09-22 實測 926×3023：轉 45° 的方格變成一組細密、一組稀疏的陡斜線，而不是正的菱形）。
       取兩邊較大者當邊長；多出來的部分在畫面外，GPU 只畫得到畫面內的像素，不多花成本。 */
    if (S.groundTile) {
      var groundSide = Math.max(R.width + 256, screenToGroundY(R.height + 256));
      S.groundTile.width = groundSide; S.groundTile.height = groundSide;
      S.groundTile.x = R.x - 128; S.groundTile.y = screenToGroundY(R.y - 128);
    }
    syncVignette(R);
    if (S.deathFog) {
      var fogSize = Math.max(W, H);
      S.deathFog.width = fogSize;
      S.deathFog.height = fogSize;
      S.deathFog.x = (W - fogSize) / 2;
      S.deathFog.y = (H - fogSize) / 2;
    }
    if (S.emptyText) { S.emptyText.x = W * 0.62; S.emptyText.y = H * 0.5; }
    if (S.pauseVeil) {
      S.pauseVeil.bg.clear();
      S.pauseVeil.bg.rect(0, 0, W, H).fill({ color: 0x000000, alpha: 0.45 });
      S.pauseVeil.text.x = W / 2; S.pauseVeil.text.y = H / 2;
    }
    if (S.bossBar) { S.bossBar.root.x = W / 2; S.bossBar.root.y = BOSS_BAR_Y; }
    Object.keys(S.entities || {}).forEach(function (id) { syncEnemyLayout(S.entities[id]); });
    /* 槽位每幀由 tickWorld 依玩家位置重算，這裡不需要再覆寫實體座標 */
  }

  /* ============ 輕微透視（2026-09-22） ============
     斜俯視（GROUND_Y_SCALE）是平行投影：遠近的地磚一樣大，少了「近大遠小」這個最強的深度線索。
     使用者比對示意圖時量出上下兩塊地磚寬差 5%、高差 18%，看過三種強度的並排比較後選上緣 ×0.82。

     作法是後製：場景（地板＋world）照原本的平行投影畫進一張離屏貼圖，再用 PerspectiveMesh
     把整張貼到畫面上——上方縮小、下方放大，畫面中心（角色所在）不動。
       t = y − cy，w = 1 − β·t，x' = cx + (x − cx) / w，y' = cy + t / w，β = (1 / 上緣縮放 − 1) / cy
     這是一個單應變換：水平線保持水平、中心處縮放為 1，橫向縮放 1/w、縱向 1/w²。
     地面在平行投影裡是世界平面的仿射像，再套一次單應變換，結果就是真正的針孔相機透視——
     地板與所有貼地特效自動遵守同一套透視，特效、站位、模擬層的程式都不用知道這件事。
     代價：每幀多畫一次離屏貼圖；畫面上下緣的直立角色會跟著一點縮放（上緣約寬 82%、高 67%）。

     不參與變形的只有螢幕層 overlay（BOSS 血條、暫停遮罩、死亡迷霧、復活倒數）。
     暗角原本畫在地板與世界之間，所以留在場景裡，改用預先反向變形過的貼圖（見 perspectiveVignetteTexture），
     變形後剛好是原本那個以畫布為準的暗角。
     ?persp=0 或 PERSPECTIVE_TOP_SCALE = 1 就整個不走這條路，場景直接掛在 stage 上（與加入透視前完全相同）。 */
  var PERSPECTIVE_TOP_SCALE = 0.82;
  var PERSPECTIVE_MESH_VERTS = 24;        // 網格細分：貼圖在每個三角形裡是線性內插，格數夠多才貼近真正的透視
  var PERSPECTIVE_RENDER_PRIORITY = -10;  // 排在 tickWorld（NORMAL＝0）之後、Application 的 render（LOW＝−25）之前
  function perspectiveTopScale() {
    if (perspectiveDisabledByQuery()) return 1;
    var s = Number(PERSPECTIVE_TOP_SCALE);
    /* β·cy 必須小於 1（上緣縮放 > 0.5），否則上緣的消失線會跑進畫面裡 */
    return (isFinite(s) && s > 0.55 && s < 1) ? s : 1;
  }
  /* 透視版面：給畫布寬高與上緣縮放，算出變形公式與離屏貼圖要涵蓋的範圍（平行投影的畫面座標）。
     螢幕上緣 y' = 0 對應平行投影的 t0 = −cy / (1 − β·cy)，那一列要的寬度最大（1/w 最小），
     所以上方與左右要多畫；下緣 y' = H 對應 t1 = cy / (1 + β·cy) < cy，平行投影畫面最下面那段反而用不到。 */
  function perspectiveLayout(W, H, topScale) {
    var cx = W / 2, cy = H / 2;
    var beta = (1 / topScale - 1) / cy;
    var t0 = -cy / (1 - beta * cy), t1 = cy / (1 + beta * cy);
    var pad = 8;
    var x0 = -Math.ceil((W / 2) * (-beta * t0)) - pad;   // 左右多畫 (W/2)·(w0 − 1)
    var y0 = -Math.ceil(-(cy + t0)) - pad;
    var x1 = W - x0;
    var y1 = Math.ceil(cy + t1) + pad;
    function project(x, y) {
      var t = y - cy, w = 1 - beta * t;
      return { x: cx + (x - cx) / w, y: cy + t / w };
    }
    return {
      topScale: topScale, beta: beta, cx: cx, cy: cy,
      x0: x0, y0: y0, width: x1 - x0, height: y1 - y0,
      corners: [project(x0, y0), project(x1, y0), project(x1, y1), project(x0, y1)],
      project: project
    };
  }
  /* 平行投影畫面座標 → 螢幕座標（沒開透視就原樣回傳）。給螢幕層上跟著角色走的東西用。 */
  function perspScreenPoint(x, y) {
    var L = S.persp && S.persp.layout;
    return L ? L.project(x, y) : { x: x, y: y };
  }
  /* 直立空間座標（world 的直屬座標）→ 螢幕座標：先加上鏡頭平移，再套透視（沒開透視就只有平移）。
     傷害數字與玩家 HUD 畫在螢幕層、不跟著透視變形（2026-09-22 使用者：傷害數字照正常播放），
     位置用這個換；字與狀態條的大小照舊。 */
  function worldToScreenPoint(x, y) {
    var w = S.layers && S.layers.world;
    var p = perspScreenPoint((w ? w.x : 0) + x, (w ? w.y : 0) + y);
    var zoom = S.cameraScale || 1;
    return { x: p.x * zoom, y: p.y * zoom };
  }
  /* NPC 與牠的血條／名字是直立的貼圖：只吃遠近縮放，不跟著整片場景的透視被拉歪
     （2026-09-29 使用者：「不要扭曲或仰斜」）。它們必須留在場景層才能與特效維持前後遮擋，
     所以改成就地把變形抵銷掉：場景會被 PerspectiveMesh 變形，在某一點的局部線性部分是
       J = [[1/w, β(X−cx)/w²], [0, 1/w²]]，w = 1 − β(Y−cy)（見 perspectiveLayout）
     想要的結果是「等比縮放 s = 1/w、不傾斜」，所以在實體底下先左乘
       J⁻¹·s = [[1, −β(X−cx)], [0, w]]
     ——橫向不動、縱向乘 w，再加一點斜切把傾斜抵銷掉；Pixi 用 skewX 表示。
     抵銷在錨點（腳底）上是精確的，離錨點越遠殘留越多（整張圖高約 100px 時殘留約 5%，
     遠小於原本整片變形造成的傾斜）。
     ⚠️ 玩家不需要這一層：鏡頭永遠對準他，他就在畫面中心，而中心點的 J 是單位矩陣
     （只有鏡頭震動的幾 px 偏移，殘留 0.1° 以下）。所以輪廓與空中分身那兩條鏈維持原樣。
     地形擺件（樹、石、火盆、地標）與魔王祭壇的門／火盆／尖刺是同一種直立貼圖、也掛在 entity 層，
     用同一個抵銷基底（sceneBillboardBasis，腳點在 world 直屬座標）；它們由 battle-decor／battle-arena
     每幀自己套（opts.billboard），因為縮放與錨點的細節只有它們知道。 */
  function sceneBillboardBasis(x, y) {
    var L = S.persp && S.persp.layout;
    if (!L) return null;
    var world = S.layers && S.layers.world;
    var px = x + (world ? world.x : 0);
    var py = y + (world ? world.y : 0);
    var w = Math.max(0.1, 1 - L.beta * (py - L.cy));
    var shear = -L.beta * (px - L.cx);
    /* Pixi（rotation 0）：a = scaleX、c = sin(skewX)·scaleY、d = cos(skewX)·scaleY */
    return { w: w, shear: shear, skew: Math.atan2(shear, w), k: Math.sqrt(shear * shear + w * w) };
  }
  function applyEntityBillboard(ent) {
    var view = ent && ent.view;
    if (!view || view.destroyed) return;
    var b = sceneBillboardBasis(ent.root.x, ent.root.y);
    if (!b) { view.skew.x = 0; view.scale.set(1, 1); return; }
    view.skew.x = b.skew;
    view.scale.set(1, b.k);
  }
  // 空中彈體只投影錨點並等比縮放，絕不經過整片場景的 PerspectiveMesh。
  function airScreenPose(x, y) {
    var world = S.layers && S.layers.world;
    var px = x + (world ? world.x : 0), py = y + (world ? world.y : 0);
    var L = S.persp && S.persp.layout;
    var p = L ? L.project(px, py) : {x:px,y:py};
    p.scale = L ? 1 / Math.max(0.1, 1 - L.beta * (py - L.cy)) : 1;
    return p;
  }
  // 螢幕上方抽點後反解透視與鏡頭；返回Runtime使用的平行投影座標。
  function skyEntryPoint() {
    if (typeof VFXRuntime === 'undefined') return null;
    var p = VFXRuntime.sampleSkyEntry(S.W, S.H);
    if (!p) return null;
    var L = S.persp && S.persp.layout;
    if (L) {
      var w = 1 / (1 + L.beta * (p.y - L.cy));
      p = { x: L.cx + (p.x - L.cx) * w, y: L.cy + (p.y - L.cy) * w };
    }
    var world = S.layers && S.layers.world;
    return { x: p.x - (world ? world.x : 0), y: p.y - (world ? world.y : 0) };
  }
  /* 變形圖層（閃電那種沿路徑彎折的）的節點位置、旋轉與縮放**不是**從 transform 來的：
     後端的 updateWarp 會用變形矩陣裡的 originX／originY／rotation／scaleX／scaleY 蓋掉節點的
     transform（網格頂點是在特效座標裡算的，節點只負責把整份擺到特效原點上）。
     所以投影也要套進那一份矩陣，否則整道閃電會畫在「沒有投影」的位置——2026-09-24 實測：
     掛勾算出 125,250／1.25，節點仍在 100,200／1。
     矩陣是 Core 每幀重用的同一個物件，只能複製、不能就地改。 */
  function projectedWarp(w, origin, scale) {
    var out = Object.assign({}, w);
    out.originX = origin.x; out.originY = origin.y;
    out.scaleX = w.scaleX * scale; out.scaleY = w.scaleY * scale;
    return out;
  }
  /* 這一層要不要跟著鏡頭遠近等比縮放（圖層旗標 cameraDepth，沒填＝要）。
     關掉的用途：畫面上要維持固定大小的東西（例如標記、指示圈），位置照樣跟著投影走。 */
  function depthScaleOf(t, scale) { return t && t.cameraDepth === false ? 1 : scale; }
  function projectAirTransform(t) {
    // 飛行刃的整份外觀共用根航向；FOV會改變移動方向，作者圖層的局部角度仍保留。
    if (typeof t.motionAngle === 'number' && isFinite(t.motionAngle)) {
      var centre = airScreenPose(t.motionX, t.motionY), angle = t.motionAngle;
      var layout = S.persp && S.persp.layout;
      var world = S.layers && S.layers.world;
      var w = layout ? 1-layout.beta*(t.motionY+(world?world.y:0)-layout.cy) : 1;
      var shear = layout ? layout.beta*(t.motionX+(world?world.x:0)-layout.cx) : 0;
      var facing = Math.atan2(Math.sin(angle),w*Math.cos(angle)+shear*Math.sin(angle));
      var delta = facing-angle, co=Math.cos(delta), si=Math.sin(delta);
      var dx=t.x-t.motionX, dy=t.y-t.motionY, scale=depthScaleOf(t,centre.scale);
      var directed = Object.assign({},t,{
        x:centre.x+(dx*co-dy*si)*scale,y:centre.y+(dx*si+dy*co)*scale,
        rotation:t.rotation+(t.followDirection===false?0:delta),scaleX:t.scaleX*scale,scaleY:t.scaleY*scale
      });
      if(t.width!==undefined)directed.width=t.width*scale;
      if(t.height!==undefined)directed.height=t.height*scale;
      if(t.deformation){directed.deformation=projectedWarp(t.deformation,centre,scale);directed.deformation.rotation+=delta;}
      return directed;
    }
    var p = airScreenPose(t.x || 0, t.y || 0);
    var k = depthScaleOf(t, p.scale);
    var out = Object.assign({}, t, {x:p.x,y:p.y,scaleX:t.scaleX*k,scaleY:t.scaleY*k});
    if (t.width !== undefined) out.width = t.width*k;
    if (t.height !== undefined) out.height = t.height*k;
    if (t.deformation) {
      /* 每一份變形矩陣用它自己的原點取遠近倍率，與非變形圖層各自投影自己的位置一致 */
      var q = airScreenPose(t.deformation.originX || 0, t.deformation.originY || 0);
      out.deformation = projectedWarp(t.deformation, q, depthScaleOf(t, q.scale));
    }
    return out;
  }
  // 直立光柱是整張 billboard：以敵人腳點決定遠近倍率，柱頂不再各自套一次透視。
  function projectBillboardTransform(t) {
    // 懸空平面每節鏈環依自己正下方投影，不能共用整條鏈中點的遠近倍率。
    var elevation = t.elevation > 0 ? t.elevation : 0;
    var anchorY = elevation ? (t.y || 0) + elevation : isFinite(t.sortY) ? Number(t.sortY) : (t.y || 0);
    var p = airScreenPose(t.x || 0, anchorY);
    /* 關掉「受鏡頭遠近影響」的圖層維持原尺寸；離錨點的位移也一起不縮放，否則圖不變、位置卻縮，會和同伴分家 */
    var k = depthScaleOf(t, p.scale);
    var out = Object.assign({}, t, {
      x: p.x, y: p.y + ((t.y || 0) - anchorY) * k,
      scaleX: t.scaleX * k, scaleY: t.scaleY * k
    });
    if (t.width !== undefined) out.width = t.width * k;
    if (t.height !== undefined) out.height = t.height * k;
    if (t.deformation) {
      /* 與上面同一個道理，但 billboard 是「整張以錨點決定遠近」：原點照錨點投影，
         高於錨點的部分等比拉開，柱身／雷柱才是直的。 */
      var q = elevation ? airScreenPose(t.deformation.originX || 0, (t.deformation.originY || 0) + elevation) : null;
      out.deformation = projectedWarp(t.deformation,
        q ? { x: q.x, y: q.y - elevation * depthScaleOf(t, q.scale) }
          : { x: airScreenPose(t.deformation.originX || 0, anchorY).x,
            y: p.y + ((t.deformation.originY || 0) - anchorY) * k }, q ? depthScaleOf(t, q.scale) : k);
    }
    return out;
  }
  /* 場景層（presetFx／presetZone）的兩個圖層旗標，在這裡就地抵銷掉整片 PerspectiveMesh 的效果。
     網格在某一點的局部線性部分是
       J = [[1/w, β(X−cx)/w²], [0, 1/w²]]，w = 1 − β(Y−cy)（見 perspectiveLayout）
     它同時包含兩件事：等比的遠近倍率 s = 1/w，以及傾斜與長寬差（形變）。兩個旗標各關一件：

       perspective  cameraDepth   想要的結果            左乘的抵銷矩陣 M
       ───────────  ───────────   ───────────────────   ─────────────────────────
       預設（true） 預設（true）  網格原樣               I（不碰，直接回傳）
       false        true          等比遠近、零形變       J⁻¹·s ＝ [[1, −β(X−cx)], [0, w]]
       false        false         原尺寸、零形變         J⁻¹   ＝ 上式再乘 w
       true         false         形變照舊、大小不隨遠近  w·I

     位置不動——那一層仍然要待在它該在的地方，跟著場景一起被搬過去。
     為什麼要拆矩陣而不是直接乘在 scaleX／scaleY 上：抵銷發生在螢幕座標，而 scaleX／scaleY 是圖層
     自己的軸。圖層一旦有旋轉或斜切，兩者就不是同一回事，直接乘會把圖轉歪。

     殘留：單應變換在圖層範圍內不是完全均勻（抵銷在圖層原點精確，離原點越遠殘留越多）。
     整份 preset 都標 perspective: false 時 Runtime 會改走 billboard 層（完全不變形），
     這裡處理的是「同一份特效裡只有幾層要維持原樣」的情況，好處是前後遮擋不變。 */
  function projectSceneTransform(t) {
    if (!t || (t.perspective !== false && t.cameraDepth !== false)) return t;
    var L = S.persp && S.persp.layout;
    if (!L || typeof VFXCore === 'undefined') return t;   // 沒開透視＝本來就沒被變形
    var world = S.layers && S.layers.world;
    var py = (t.y || 0) + (world ? world.y : 0);
    var px = (t.x || 0) + (world ? world.x : 0);
    var w = Math.max(0.1, 1 - L.beta * (py - L.cy));
    /* M = [[ma, mc], [0, md]]（沒有 mb：網格不會把橫向位移變成縱向） */
    var ma = 1, mc = 0, md = 1;
    if (t.perspective === false) { mc = -L.beta * (px - L.cx); md = w; }
    if (t.cameraDepth === false) { ma *= w; mc *= w; md *= w; }
    var out = Object.assign({}, t);
    if (t.scaleX !== undefined) {
      var rot = t.rotation || 0, sk = t.skewX || 0;
      /* 圖層自己的線性部分（Pixi 的排法）再左乘 M */
      var la = Math.cos(rot) * t.scaleX, lb = Math.sin(rot) * t.scaleX;
      var lc = -Math.sin(rot - sk) * t.scaleY, ld = Math.cos(rot - sk) * t.scaleY;
      var p = VFXCore.decomposeMatrix({
        a: ma * la + mc * lb, b: md * lb,
        c: ma * lc + mc * ld, d: md * ld,
        tx: 0, ty: 0
      }, {});
      out.rotation = p.rotation; out.scaleX = p.scaleX; out.scaleY = p.scaleY; out.skewX = p.skewX;
    }
    /* procedural 的 width／height 會蓋掉 scale（Pixi 的 width setter 就是改 scale），一起補 */
    if (t.width !== undefined) out.width = t.width * ma;
    if (t.height !== undefined) out.height = t.height * md;
    return out;
  }

  var legacyAirNodes = new Map();
  function attachAirFx(node) {
    var wrapper = new PIXI.Container();
    wrapper.addChild(node); (node.__enemyProjectile && S.layers.enemyAir || S.layers.airFx).addChild(wrapper);
    node.__airWrapper = wrapper; legacyAirNodes.set(node, wrapper);
  }
  function syncLegacyAir() {
    legacyAirNodes.forEach(function(wrapper,node) {
      if (node.destroyed || wrapper.destroyed) {legacyAirNodes.delete(node);return;}
      var p = airScreenPose(node.x, groundToScreenY(node.y));
      wrapper.scale.set(p.scale);
      wrapper.position.set(p.x-node.x*p.scale,p.y-node.y*p.scale);
      wrapper.zIndex = p.y;
      var playerY = S.player && S.player.root ? S.player.root.y : -Infinity;
      var parent = node.__enemyProjectile && S.layers.enemyAir ||
        (groundToScreenY(node.y) < playerY ? S.layers.airBack : S.layers.airFx);
      if (parent && wrapper.parent !== parent) parent.addChild(wrapper);
    });
  }
  function syncAirPlayer() {
    var copy = S.layers && S.layers.airPlayer;
    var p = S.player;
    if (!copy || !p || !p.body || !p.bodyWrap || !p.root || p.body.destroyed ||
        !p.body.visible || !p.bodyWrap.visible || !p.root.visible ||
        !S.layers.airBack.children.length) { if (copy) copy.visible = false; return; }
    var body = p.body, wrap = p.bodyWrap, root = p.root;
    var pt = { x: body.x * wrap.scale.x, y: body.y * wrap.scale.y };
    rotateOutlinePt(pt, wrap.rotation);
    pt.x = (pt.x + wrap.x) * root.scale.x;
    pt.y = (pt.y + wrap.y) * root.scale.y;
    rotateOutlinePt(pt, root.rotation);
    var pose = airScreenPose(root.x + pt.x, root.y + pt.y);
    copy.texture = body.texture;
    copy.anchor.copyFrom(body.anchor);
    copy.position.set(pose.x, pose.y);
    copy.scale.set(root.scale.x * wrap.scale.x * body.scale.x * pose.scale,
      root.scale.y * wrap.scale.y * body.scale.y * pose.scale);
    copy.rotation = root.rotation + wrap.rotation + body.rotation;
    copy.alpha = root.alpha * wrap.alpha * body.alpha;
    copy.tint = body.tint;
    copy.visible = true;
  }
  /* 場景要畫出來的範圍（平行投影的畫面座標） */
  function sceneDrawRect() {
    var L = S.persp && S.persp.layout;
    if (L) return { x: L.x0, y: L.y0, width: L.width, height: L.height };
    return { x: 0, y: 0, width: S.W, height: S.H };
  }
  /* 建立／更新離屏貼圖與透視網格；尺寸或解析度變了就重建。由 layoutScene 呼叫（resize 也會走到）。 */
  function syncPerspective() {
    var app = S.app, root = S.sceneRoot;
    if (!app || !root) return;
    var camera = S.cameraStage || app.stage;
    var top = perspectiveTopScale();
    var P = S.persp;
    if (top >= 1) {
      if (P) {
        if (P.mesh) P.mesh.destroy();
        if (P.rt) P.rt.destroy(true);
        if (P.vigTex) { if (S.vignette) S.vignette.texture = vignetteTexture(); P.vigTex.destroy(true); }
        S.persp = null;
      }
      if (root.parent !== camera) camera.addChildAt(root, 0);
      root.position.set(0, 0);
      return;
    }
    var lay = perspectiveLayout(S.W, S.H, top);
    /* 虛擬視野變大時，貼圖解析度反向調整，保持與實際畫布相同的像素密度。 */
    var res = app.renderer.resolution * (S.cameraScale || 1);
    if (!P) P = S.persp = { rt: null, mesh: null, res: 0, layout: null, vigTex: null, vigKey: '' };
    if (!P.rt || P.rt.width !== lay.width || P.rt.height !== lay.height || P.res !== res || P.aa !== !perfMode) {
      P.aa = !perfMode;
      if (P.mesh) { P.mesh.destroy(); P.mesh = null; }
      if (P.rt) P.rt.destroy(true);
      /* antialias：場景原本直接畫在開了 MSAA 的畫布上；改畫進貼圖若不開，Graphics 的邊緣會變成鋸齒 */
      P.rt = PIXI.RenderTexture.create({ width: lay.width, height: lay.height, resolution: res, antialias: !perfMode });
      P.res = res;
    }
    if (!P.mesh) {
      P.mesh = new PIXI.PerspectiveMesh({ texture: P.rt, verticesX: PERSPECTIVE_MESH_VERTS, verticesY: PERSPECTIVE_MESH_VERTS });
      camera.addChildAt(P.mesh, 0);
    }
    var c = lay.corners;
    P.mesh.setCorners(c[0].x, c[0].y, c[1].x, c[1].y, c[2].x, c[2].y, c[3].x, c[3].y);
    if (root.parent) root.parent.removeChild(root);
    /* 離屏貼圖的 (0, 0) 是平行投影畫面座標的 (x0, y0) */
    root.position.set(-lay.x0, -lay.y0);
    P.layout = lay;
  }
  /* 每幀把場景畫進離屏貼圖（掛在 app.ticker，優先序見 PERSPECTIVE_RENDER_PRIORITY）。 */
  function renderPerspectiveScene() {
    syncLegacyAir();
    syncAirPlayer();
    drawDemonRealm();
    var P = S.persp;
    if (!P || !P.rt || !S.sceneRoot || !S.app) return;
    S.app.renderer.render({ container: S.sceneRoot, target: P.rt, clear: true });
  }
  function sampleDemonRealm(view) {
    var active = view && view.active;
    var visible = !!active;
    if (visible !== !!S.demonRealmVisible) {
      S.demonRealmVisible = visible;
      if (S.groundTile) S.groundTile.tint = visible ? DEMON_REALM_GROUND_TINT : (S.groundTint || 0xffffff);
      S.demonRealmFrames = [];
    }
    if (!active || active.entering || view.result) return;
    var frames = S.demonRealmFrames;
    if (frames.length && frames[frames.length - 1].state.elapsed === active.elapsed) return;
    frames.push({ at: nowMs(), state: active });
  }
  function drawDemonRealm() {
    var graphics = S.demonRealmGeometry;
    if (!S.demonRealmVisible) {
      if (graphics) graphics.clear();
      return;
    }
    if (!S.layers || !S.layers.groundUnder) return;
    if (!graphics || graphics.destroyed) {
      graphics = S.demonRealmGeometry = new PIXI.Graphics();
      S.layers.groundUnder.addChild(graphics);
    }
    graphics.clear();
    var frames = S.demonRealmFrames;
    var time = renderClock();
    while (frames.length > 2 && frames[1].at <= time) frames.shift();
    var previous = frames[0], next = frames[1] || previous;
    if (!previous || time < previous.at) return;
    var fraction = next === previous ? 0 : Math.min(1, (time - previous.at) / (next.at - previous.at));
    var elapsed = previous.state.elapsed + (next.state.elapsed - previous.state.elapsed) * fraction;
    var colors = { earth: 0xdfb275, fire: 0xff654c, wind: 0x91efb4, ice: 0x8edaff,
      lightning: 0xc5a7ff, poison: 0xaadc61, dark: 0xb783e6, light: 0xffebbc };
    previous.state.hazards.forEach(function (from) {
      var to = next.state.hazards.find(function (zone) { return zone.id === from.id; }) || from;
      var x = from.x + (to.x - from.x) * fraction;
      var y = from.y + (to.y - from.y) * fraction;
      var color = colors[from.element] || 0xff9bbd;
      var armed = elapsed >= from.activate;
      if (from.line) {
        var angle = from.angle + (to.angle - from.angle) * fraction;
        var dx = Math.cos(angle), dy = Math.sin(angle);
        var width = from.width / 2;
        var endX = x + dx * from.length, endY = y + dy * from.length;
        graphics.poly([x - dy * width, y + dx * width, endX - dy * width, endY + dx * width,
          endX + dy * width, endY - dx * width, x + dy * width, y - dx * width]);
      } else {
        graphics.circle(x, y, from.triggerR || from.r);
      }
      graphics.fill({ color: color, alpha: armed ? 0.31 : 0.13 });
      graphics.stroke({ color: color, alpha: armed ? 0.9 : 0.65, width: 2 });
    });
  }
  /* 暗角（見 vignetteTexture）在畫布座標上的不透明度：u、v 是畫布上的比例位置（0～1）。
     與原本那張放射漸層同一條曲線：內半徑 40、外半徑 150（256 格的貼圖），62% 處 0.10、外緣 0.55。 */
  function vignetteAlphaAt(u, v) {
    var d = Math.sqrt((u - 0.5) * (u - 0.5) + (v - 0.5) * (v - 0.5)) * 256;
    var f = Math.max(0, Math.min(1, (d - 40) / 110));
    return f <= 0.62 ? 0.10 * f / 0.62 : 0.10 + 0.45 * (f - 0.62) / 0.38;
  }
  /* 預先反向變形的暗角：貼圖涵蓋離屏範圍，每個像素先算出它變形後落在畫布的哪裡，再取原本暗角在那裡的濃度。 */
  function perspectiveVignetteTexture(lay, W, H) {
    var N = 192;
    var c = document.createElement('canvas');
    c.width = c.height = N;
    var g = c.getContext('2d');
    var img = g.createImageData(N, N);
    for (var j = 0; j < N; j++) {
      for (var i = 0; i < N; i++) {
        var p = lay.project(lay.x0 + (i + 0.5) / N * lay.width, lay.y0 + (j + 0.5) / N * lay.height);
        img.data[(j * N + i) * 4 + 3] = Math.round(vignetteAlphaAt(p.x / W, p.y / H) * 255);
      }
    }
    g.putImageData(img, 0, 0);
    return PIXI.Texture.from(c);
  }
  function syncVignette(R) {
    var v = S.vignette;
    if (!v) return;
    var P = S.persp, L = P && P.layout;
    if (L) {
      var key = S.W + 'x' + S.H + '@' + L.topScale;
      if (P.vigKey !== key) {
        if (P.vigTex) P.vigTex.destroy(true);
        P.vigTex = perspectiveVignetteTexture(L, S.W, S.H);
        P.vigKey = key;
      }
      v.texture = P.vigTex;
    } else {
      v.texture = vignetteTexture();
    }
    v.x = R.x; v.y = R.y; v.width = R.width; v.height = R.height;
  }

  /* ============ 尺寸與解析度 ============ */
  function uiShellScale() {
    var stage = document.getElementById('ui-stage');
    if (!stage) return 1;
    var v = parseFloat(getComputedStyle(stage).getPropertyValue('--ui-scale'));
    return (isFinite(v) && v > 0) ? v : 1;
  }
  function resize() {
    if (!S.app || !S.host) return;
    updateCameraDistanceLabel();
    var w = S.host.clientWidth, h = S.host.clientHeight;
    if (w < 40 || h < 40) return;
    if (w === S.canvasW && h === S.canvasH && S.cameraScale === cameraZoom() && S._lastRes === currentResolution()) return;
    setCameraViewport(w, h);
    S._lastRes = currentResolution();
    try {
      S.app.renderer.resolution = S._lastRes;
    } catch (e) { /* 某些環境不允許動 resolution，維持初始值即可 */ }
    S.app.renderer.resize(w, h);
    layoutScene();
  }
  /* 只有 context 還原才強制重建尺寸、場景並補畫。一般回前景沿用尺寸快取及 ticker。 */
  function reviveCanvas(reason) {
    if (!S.app || !S.ready || S.failed) return;
    try {
      var gl = S.app.renderer && S.app.renderer.gl;
      if (gl && typeof gl.isContextLost === 'function' && gl.isContextLost()) {
        var ext = gl.getExtension && gl.getExtension('WEBGL_lose_context');
        console.warn('[battle-renderer] 回到前景時 WebGL context 仍遺失（' + reason + '），要求還原');
        if (ext && ext.restoreContext) ext.restoreContext();
        return;   // 還原完成會再觸發 webglcontextrestored
      }
      var restored = reason === 'restored';
      if (restored) { S.canvasW = 0; S.canvasH = 0; }
      resize();
      if (restored) S.app.render();
    } catch (e) { console.warn('[battle-renderer] 畫布重建失敗', e); }
  }
  function currentResolution() {
    var forced = resolutionByQuery();
    if (forced) return forced;
    if (typeof GameSettings !== 'undefined') {
      var size = GameSettings.get('displayResolution').split('x');
      var viewport = document.documentElement;
      var scale = Math.min(+size[0] / (viewport.clientWidth || +size[0]), +size[1] / (viewport.clientHeight || +size[1]));
      return Math.max(0.25, Math.min(perfMode ? 1 : 2.5, scale * uiShellScale() * GameSettings.get('renderScale') / 100));
    }
    if (perfMode) return 1;
    var dpr = (typeof devicePixelRatio === 'number' && devicePixelRatio > 0) ? devicePixelRatio : 1;
    return Math.max(1,Math.min(2.5, dpr * uiShellScale()));
  }
  /* ?res=0.5：用於效能比對，優先於玩家的解析度與渲染比例。 */
  function resolutionByQuery() {
    var m = (typeof location !== 'undefined') && /[?&]res=([0-9.]+)(&|$)/.exec(location.search || '');
    var v = m ? Number(m[1]) : 0;
    return (v > 0 && isFinite(v)) ? Math.max(0.25, Math.min(2.5, v)) : 0;
  }

  /* ============ Bridge 訂閱 ============ */
  function subscribe() {
    if (typeof WorkerBridge === 'undefined') return;
    WorkerBridge.on(MSG_OUT.TICK, function (msg) {
      var view = msg && msg.view;
      if (!view) return;
      S.workerGT = view.gt;
      S.towerActive = !!view.towerActive;
      /* 地形裝飾的顯示改由場景轉場決定（applySceneSwitch：魔王戰期間藏起來），
         不在這裡跟著 towerActive 立刻切——那會在黑圈還沒收起來前就讓野外的擺件消失。 */
      var paused = !!view.paused;
      if (paused !== S.paused) {
        S.paused = paused;
        if (S.pauseVeil) S.pauseVeil.root.visible = paused;
      }
    });
    WorkerBridge.on(MSG_OUT.PANEL, function (msg) {
      if (msg && msg.name === 'battle') syncBattle(msg.data);
      if (msg && msg.name === 'header' && msg.data && msg.data.player) syncHero3dAppearance(msg.data.player.reincarnations);
    });
    /* 分頁切到背景：rAF 停擺，這時候還活著的特效會整批凍在畫面上，
       回到前景時就是一堆殘留的小圖示與圈點。乾脆直接清掉（與 DOM 版
       handleVisibilityChange 呼叫 vfxSetEnabled(false) 的處置一致）。 */
    var rendererHidden = documentHidden(), visibleCheck = 0, canvasRestored = false;
    function checkVisibleCanvas() {
      visibleCheck = 0;
      if (documentHidden()) return;
      retryVfxRuntimeIfMissing();
      reviveCanvas(canvasRestored ? 'restored' : 'visible');
      canvasRestored = false;
    }
    function onRenderVisibilityChange() {
      var hidden = documentHidden();
      if (hidden === rendererHidden) return;
      rendererHidden = hidden;
      if (hidden) {
        clearTimeout(visibleCheck);
        visibleCheck = 0;
        clearAllFx(); clearAllFloats(); S.later.dropped += S.later.q.length; S.later.q.length = 0;
      } else {
        visibleCheck = setTimeout(checkVisibleCanvas, 150);
      }
    }
    document.addEventListener('visibilitychange', onRenderVisibilityChange);
    document.addEventListener('gamevisibilitychange', onRenderVisibilityChange);
    /* WebGL 內容遺失（縮小視窗、切走久了、GPU 重置）→ 回來時戰鬥區整片空白（透出後面的白底）。
       Pixi 自己會在 context 還原時重建資源，但這裡再保險一層：
       還原後強制走一次完整的尺寸／場景重建並補畫一幀，並把狀態寫進 console 方便回報。 */
    if (S.app && S.app.canvas) {
      S.app.canvas.addEventListener('webglcontextlost', function () {
        console.warn('[battle-renderer] WebGL context 遺失，等待還原');
      });
      S.app.canvas.addEventListener('webglcontextrestored', function () {
        console.warn('[battle-renderer] WebGL context 已還原，重建場景');
        canvasRestored = true;
        if (!documentHidden() && !visibleCheck) checkVisibleCanvas();
      });
    }

    WorkerBridge.on('workerRestarting', function () {
      S.workerGT = undefined;
      /* Worker 重啟＝所有舊身分作廢：FIELD_ENEMY_FLOAT_SEQ 是 Worker 內全域，
         重啟後從 mv-float-0 重新發號，舊實體若留著會被新怪的同名 id 誤認成
         「同一隻」而只更新血量、不換外觀（BOSS 大血條也會掛錯對象）。
         全部清掉，等新 Worker 的第一張 battle 面板重建。 */
      clearAllFx();
      for (var j = 0; j < S.floats.length; j++) killFx(S.floats[j]);
      S.floats.length = 0;
      S.floatMerge = {};
      S.lastPos = {};
      for (var id in S.entities) {
        if (Object.prototype.hasOwnProperty.call(S.entities, id)) destroyEntity(id);
      }
      if (S.bossBar) { S.bossBar.root.destroy({ children: true }); S.bossBar = null; }
    });
  }

  /* ============ 對外介面 ============ */
  function active() { return S.ready && !S.failed; }
  function wantsFloat(elId) {
    return isCanvasFloatTarget(elId) &&
      (active() || (S.initStarted && !S.ready && !S.failed));
  }
  function wantsVfx(spec) {
    if (!active() || !spec) return false;
    return true;
  }

  /* 載入期間保留事件；同一場域的更新只需最新一則，避免慢網路堆積。
     上限只控制待播顯示事件，不影響 Worker 的技能、傷害或場域數量。 */
  var MAX_PENDING_VFX = 256;
  function deferVfxUntilReady(spec) {
    if (!S.vfxLoading) return false;
    var copy = Object.assign({}, spec);
    if (spec.area) copy.area = Object.assign({}, spec.area);
    if (copy.fxKind === 'aura' && copy.area && copy.area.id) {
      S.pendingVfx = S.pendingVfx.filter(function (entry) {
        var old = entry.spec;
        return !(old.fxKind === 'aura' && old.variant === copy.variant && old.area && old.area.id === copy.area.id);
      });
    }
    S.pendingVfx.push({ spec: copy, at: wallNow() });
    if (S.pendingVfx.length > MAX_PENDING_VFX) S.pendingVfx.shift();
    return true;
  }

  function flushPendingVfx() {
    var pending = S.pendingVfx;
    S.pendingVfx = [];
    pending.forEach(function (entry) {
      var spec = entry.spec, area = spec.area;
      var age = Math.max(0, (wallNow() - entry.at) / 1000);
      var isEnd = /-end$/.test(spec.variant || '');
      var life = area && isFinite(area.lifeSec) ? Number(area.lifeSec) : Number(spec.dur) || 0.5;
      if (!isEnd && age >= life) return;
      if (!isEnd) {
        if (spec.dur > 0) spec.dur = Math.max(0, spec.dur - age);
        if (area && isFinite(area.lifeSec)) area.lifeSec = Math.max(0, area.lifeSec - age);
        if (area && area.staticVacuum) {
          area.growAge = (Number(area.growAge) || 0) + age;
          var fraction = Math.min(1, area.growAge / Math.max(0.001, Number(area.growSec) || 3));
          area.r = area.baseR * (1 + (area.growTo - 1) * fraction);
        } else if (area && area.members) {
          area.orbitAge = (Number(area.orbitAge) || 0) + age;
        } else if (area && spec.variant === 'void-disc') {
          area.startAng = (Number(area.startAng) || 0) + (Number(area.spinRate) || (area.spin < 0 ? -1 : 1) * Math.PI * 2) * age;
          area.r += (Number(area.grow) || 0) * age;
        }
      }
      onVfx(spec);
    });
  }

  /* Preset 化 VFX 的組裝：非同步。成功前暫存事件，失敗才維持舊畫法。 */
  function bootVfxRuntime() {
    if (legacyVfxByQuery() || typeof VFXRuntime === 'undefined' || !S.layers) return;
    S.vfxLoading = true;
    /* Preset 畫在直立空間（見 buildScene），所以 Runtime 拿到的座標一律是畫面座標：
       ctx 給畫面座標版，事件裡的世界座標由 Runtime 依 groundScale 自己換（VFXRuntime.screenSpaceSpec）。 */
    return VFXRuntime.boot({
      airContainer: S.layers.presetAir,
      enemyAirContainer: S.layers.enemyAir,
      billboardContainer: S.layers.presetBillboard,
      airBackContainer: S.layers.airBack,
      airDepthSplitY: function () { return S.player && S.player.root ? S.player.root.y : -Infinity; },
      projectAirTransform: projectAirTransform,
      projectBillboardTransform: projectBillboardTransform,
      /* 場景層的鏡頭補償：只對 perspective: false 的圖層動手，其餘原樣回傳 */
      projectSceneTransform: projectSceneTransform,
      fxContainer: S.layers.presetFx,
      fxDepthContainer: S.layers.entity,
      actorFrontContainer: S.layers.actorFront,
      projectActorFrontTransform: projectBillboardTransform,
      zoneContainer: S.layers.presetZone,
      groundScale: GROUND_Y_SCALE,
      ctx: {
        simulationTime: function () { return S.workerGT; },
        posOf: screenPosOf,
        skyEntryPoint: skyEntryPoint,
        targetAlive: chainTargetAlive,
        chainPoint: function (id) {
          var ent = id === 'pv-float' ? S.player : S.entities[id];
          if (!ent || !ent.root || ent.root.destroyed || ent.root.visible === false || ent.root.alpha === 0) return null;
          return id === 'pv-float' ? screenMuzzle() : screenPosOf(id);
        },
        footOf: screenFootOf,
        bodyScaleOf: bodyScaleOfEntity,
        bodyBoxOf: entityBodyBox,
        playerPos: screenMuzzle,
        projectileTargetPoint: function (id, sec) {
          /* 預判用的是世界座標的移動取樣，算完再投影 */
          var p = projectileTargetPoint(id, sec);
          return { x: p.x, y: groundToScreenY(p.y) };
        }
      }
    }).then(function (rt) {
      S.vfxrt = rt || null;
      S.vfxLoading = false;
      /* 封魔塔BOSS 的專屬戰鬥特效：第5隻鬼面（js/boss-oni-fx.js）、第13隻巫妖（js/boss-lich-fx.js）；Preset 載入後才接上 */
      var bossFxOpts = function (presets) {
        return { vfx: rt, presets: presets, entities: function () { return S.entities; }, screenPosOf: screenPosOf, footOf: screenFootOf,
          hitReact: function (id) { hitReact(id, null, false); } };
      };
      var bossFxReady = rt && typeof VFX_COMBAT_DEFAULTS !== 'undefined' && rt.playFree;
      S.oni = bossFxReady && typeof BossOniFx !== 'undefined' ? BossOniFx.create(bossFxOpts(VFX_COMBAT_DEFAULTS.bossOni)) : null;
      S.lich = bossFxReady && typeof BossLichFx !== 'undefined' ? BossLichFx.create(bossFxOpts(VFX_COMBAT_DEFAULTS.bossLich)) : null;
      S.bossFx = [S.oni, S.lich].filter(Boolean);
      flushPendingVfx();
      if (!rt) { scheduleVfxBootRetry(STR(450)); return; }   // VFXRuntime.boot 把所有失敗都吞成 null
      S.vfxBootTry = 0;
      if (rt.setPerfMode) rt.setPerfMode(perfMode);
      console.info('[battle-renderer] VFX Preset Runtime 已接上（' +
        rt.stats().presets + ' 份 preset）。網址加 ?vfx=legacy 可強制舊畫法。');
    }).catch(function (err) {
      S.vfxrt = null;
      S.vfxLoading = false;
      flushPendingVfx();
      scheduleVfxBootRetry(err && err.message ? err.message : err);
    });
  }

  /* 分頁在背景被丟棄再重載時，貼圖／preset 檔偶爾載不到；舊畫法只涵蓋早期技能，
     新特效沒有對應畫法，停在那裡等於整場缺特效直到 F5。所以間隔幾秒自動重試，
     用完次數就等分頁切回前景再試（見 retryVfxRuntimeIfMissing）。 */
  function scheduleVfxBootRetry(reason) {
    var tries = S.vfxBootTry || 0;
    console.warn('[battle-renderer] VFX Preset Runtime 組裝失敗（第 ' + (tries + 1) + ' 次）：', reason);
    if (tries < VFX_BOOT_RETRY_MS.length) {
      S.vfxBootTry = tries + 1;
      S.vfxRetryTimer = setTimeout(function () { S.vfxRetryTimer = 0; bootVfxRuntime(); }, VFX_BOOT_RETRY_MS[tries]);
    }
  }

  /* 重試次數用完仍沒接上時，玩家切回分頁就再給一輪機會。 */
  function retryVfxRuntimeIfMissing() {
    if (!S.ready || S.vfxrt || S.vfxLoading || S.vfxRetryTimer) return;   // 已接上、載入中、或排了重試
    S.vfxBootTry = 0;
    bootVfxRuntime();
  }

  /* 狀態光環要靠 5Hz 面板快照 reconcile：事件驅動答不出「現在還在不在」。 */
  function syncVfxStatuses(field, monsters) {
    if (!S.vfxrt) return;
    var out = [];
    function push(key, ent) {
      if (!key || !ent) return;
      var sids = [], radii = null;
      if (typeof statusEntries === 'function') {
        var list = statusEntries(ent);
        for (var i = 0; i < list.length; i++) {
          if (!list[i] || !list[i].sid) continue;
          sids.push(list[i].sid);
          // 代表範圍的狀態（以玩家為中心的領域）帶半徑，持續特效依它縮放
          if (list[i].vfxR > 0) (radii || (radii = {}))[list[i].sid] = list[i].vfxR;
        }
      }
      out.push({ key: key, sids: sids, radii: radii });
    }
    push('pv-float', field.player);
    for (var m = 0; m < monsters.length; m++) {
      var d = monsters[m];
      if (d && d.floatSel && d.hp > 0) push(d.floatSel, d);
    }
    S.vfxrt.syncStatuses(out);
  }

  /* 封魔塔魔王祭壇（js/battle-arena.js）：建立失敗只少了場景，塔戰照常畫在野外地板上；?arena=0 關閉 */
  function initArena() {
    if (typeof BossArena === 'undefined') return;
    try {
      S.arena = BossArena.create({
        PIXI: PIXI, groundScale: GROUND_Y_SCALE,
        planeBase: S.layers.arenaBase, planeGlow: S.layers.arenaGlow,
        propLayer: S.layers.entity, ambientLayer: S.layers.arenaAmbient, titleLayer: S.layers.arenaTitle,
        billboard: sceneBillboardBasis
      });
      if (!S.arena.enabled) S.arena = null;
    } catch (e) {
      S.arena = null;
      console.warn('[battle-renderer] 魔王祭壇初始化失敗，塔戰照常顯示', e);
    }
  }
  /* 轉場的黑圈是 DOM（不是畫布上的東西）：要連戰場上的血瓶、技能列、資訊列一起蓋住，
     而那些都是疊在畫布上的 DOM。中間的洞用 box-shadow 撐出整片黑，改洞的直徑就是收合／張開。 */
  function initIris(host) {
    if (typeof document === 'undefined' || !host) return;
    var root = document.createElement('div');
    root.className = 'battle-iris';
    root.setAttribute('aria-hidden', 'true');
    root.style.display = 'none';
    var hole = document.createElement('div');
    hole.className = 'battle-iris-hole';
    root.appendChild(hole);
    host.appendChild(root);
    S.iris = { root: root, hole: hole };
  }

  /* 地形裝飾（js/battle-decor.js）：建立失敗只少了裝飾，戰鬥畫面照常；?decor=0 關閉 */
  /* 菁英敵人的畫面標記（js/battle-elite.js）：建立失敗只少了標記，戰鬥畫面照常 */
  function initElite() {
    try {
      S.elite = (typeof BattleElite !== 'undefined')
        ? BattleElite.create({ PIXI: PIXI, layer: S.layers.entity }) : null;
    } catch (e) {
      S.elite = null;
      console.warn('[battle-renderer] 菁英標記初始化失敗，戰場照常顯示', e);
    }
  }

  function initDecor() {
    try {
      S.decor = BattleDecor.create({
        PIXI: PIXI, groundScale: GROUND_Y_SCALE,
        decalLayer: S.layers.decorDecal, lightLayer: S.layers.decorLight,
        propLayer: S.layers.entity, ambientLayer: S.layers.decorAmbient,
        billboard: sceneBillboardBasis,
        onTint: function (tint) {
          S.groundTint = tint;
          if (S.groundTile && !S.demonRealmVisible && !(S.arena && S.arena.active())) S.groundTile.tint = tint;
        }
      });
      if (!S.decor.enabled) S.decor = null;
    } catch (e) {
      S.decor = null;
      console.warn('[battle-renderer] 地形裝飾初始化失敗，戰場照常顯示', e);
    }
  }

  function init(host) {
    if (S.initStarted) return Promise.resolve(active());
    S.initStarted = true;
    if (disabledByQuery() || typeof PIXI === 'undefined' || !host) {
      S.failed = true;
      return Promise.resolve(false);
    }
    S.host = host;
    var app = new PIXI.Application();
    return app.init({
      backgroundAlpha: 0,
      antialias: true,
      resolution: currentResolution(),
      autoDensity: true,
      width: Math.max(64, host.clientWidth || 640),
      height: Math.max(64, host.clientHeight || 480),
      preference: 'webgl',
      /* 關掉 Pixi 的指標事件系統。戰場上沒有任何 display object 是互動的
         （全專案沒有一處設 eventMode／hitArea／pointer 監聽），所以這一整套
         只有成本、沒有用途——而成本不是理論值：

         EventSystem 把 pointermove 掛在 **document** 上（捕獲階段），每一則都會走
         mapPositionToPoint → canvas.getBoundingClientRect()，那是一次**整份文件**的
         強制版面重算。滑鼠只要在頁面上移動就一直觸發，跟有沒有移到戰場上無關；
         而這份文件很大（技能頁 180+ 個階段節點、屬性列、背包），一次重算並不便宜。

         2026-09-12 使用者回報「點技能圖標約 1 秒才彈出升級面板」。卡頓探針
         （js/lagprobe.js，?lag=1）量到的形狀正好對得上：互動延遲 600ms 之中
         「等待」10ms、「處理」1ms、「呈現」590ms——我們的 handler 跑完了，
         畫面卻生不出來；而強制版面重算排行榜第一名就是這支 mapPositionToPoint，
         1263 次，第二名只有 21 次。

         ⚠️ 之後若要做「點擊／滑過戰場上的敵人」，把對應旗標打開再做，
         並且記得那一次要付的代價就是上面這段。 */
      eventFeatures: { move: false, globalMove: false, click: false, wheel: false }
    }).then(function () {
      // 命中特效有程序化後備；貼圖可與戰場首畫並行。
      loadFireFlare().catch(function (err) { console.warn('[battle-renderer] flare preload:', err); });
      PIXI.Assets.load('images/vfx/assets/codex-authored/thrust/thrust_lance.png?v=20260815-narrow-rect').then(function (tex) {
        S.thrustLanceTex = tex;
        tex.source.scaleMode = 'linear';
      }).catch(function () { S.thrustLanceTex = null; });
      return Promise.all([
        DecorNature.loadImages(),
        /* 2026-09-22 主角換成 8 方向的騎士（Clarice 的 player.png／player.json 留在原處沒刪）。
           圖集與幀定義由 tools/build_character_sprites.cjs 從素材庫 characters/knight-hd 產生。 */
        loadSheet('player', 'images/sprites/knight/knight', { outline: true }),
        loadSheet('boss', 'images/sprites/boss_generic', { assetVersion: NPC_SPRITE_VER }),
        loadHero3d()
      ]);
    }).then(function () {
      S.app = app;
      app.canvas.className = 'battle-canvas';
      host.insertBefore(app.canvas, host.firstChild || null);
      setCameraViewport(Math.max(64, host.clientWidth || 640), Math.max(64, host.clientHeight || 480));
      buildScene();
      initDecor();
      applyDecorMotion();
      initArena();
      initElite();
      initIris(host);
      makePlayer();
      subscribe();
      /* 先設上限再掛 tickWorld：maxFPS 是 Pixi 內部把 rAF 節流的依據，
         不是 tickWorld 自己判斷要不要跑。maxFPS = 0 代表不節流。 */
      app.ticker.maxFPS = battleMaxFps();
      app.ticker.add(tickWorld);
      // 活動狀態先包、選單時鐘後包，兩種暫停各自保留 start 意圖。
      if (typeof GameVisibility !== 'undefined') {
        GameVisibility.trackTicker(app.ticker);
        GameVisibility.trackTicker(PIXI.Ticker.shared);
      }
      if (typeof GameClock !== 'undefined') {
        GameClock.trackTicker(app.ticker);
        GameClock.trackTicker(PIXI.Ticker.shared);
        GameClock.trackCanvas(app.canvas, function () { app.render(); });
      }
      app.ticker.add(renderPerspectiveScene, null, PERSPECTIVE_RENDER_PRIORITY);
      if (typeof ResizeObserver === 'function') {
        S.resizeObs = new ResizeObserver(function () { resize(); });
        S.resizeObs.observe(host);
      }
      window.addEventListener('resize', resize, { passive: true });
      S.watchdogTimer = setInterval(fxWatchdog, FX_WATCHDOG_MS);
      S.ready = true;
      initCameraWheel();
      initTestMapClick();
      bootVfxRuntime();
      if (typeof VFXCore !== 'undefined' && typeof VFXCelebration !== 'undefined') {
        loadLevelUpPreset().catch(function (err) { console.warn('[battle-renderer] level-up preload:', err); });
      }
      flushPendingFloats();
      /* 開機時 battle 面板可能已經在手上（bridge 比渲染器先跑），先同步一次 */
      if (typeof peekUiPanelData === 'function') {
        var header = peekUiPanelData('header');
        if (header && header.player) syncHero3dAppearance(header.player.reincarnations);
        var panel = peekUiPanelData('battle');
        if (panel) syncBattle(panel);
      }
      console.info('[battle-renderer] PixiJS 戰鬥渲染器已啟動（' +
        app.renderer.name + '，' + S.W + '×' + S.H + '，上限 ' +
        (app.ticker.maxFPS || STR(451)) + ' 幀）。網址加 ?canvas=0 可退回 DOM 戰鬥畫面，' +
        '?fps=N 可改更新上限。');
      return true;
    }).catch(function (err) {
      console.warn('[battle-renderer] 初始化失敗，退回 DOM 戰鬥畫面：', err && err.message ? err.message : err);
      S.failed = true;
      try { if (S.hero3d) { S.hero3d.dispose(); S.hero3d = null; } } catch (e) {}
      try { if (app && app.destroy) app.destroy(true, { children: true }); } catch (e) {}
      return false;
    });
  }

  /* 除了現況快照，還要回報「會不會只增不減」的集合大小。
     2026-08-16 的回報：一旦開始卡頓，死亡重生也不會恢復，只有 F5 有效——
     那是累積型問題，不是負載問題，而負載量測（scratch/_perf_bench2~5）
     全部顯示穩態成本很低。要抓這種東西只能看同一個數字隨時間的走勢，
     所以這裡把每個有嫌疑的集合都列出來，交給 js/lagprobe.js 做成長追蹤。 */
  // Canvas 初始化完成只代表可繪圖；啟動揭幕還需等目前底圖、圖集及可見區塊。
  function sceneAssetsReady() {
    if (!S.ready || S.failed || !S.lastPanel || S.scene.phase) return false;
    var key = sceneKeyOf(S.lastPanel);
    if (key !== S.scene.key) return false;
    if (key.indexOf('tower:') === 0 && S.arena) return S.arena.active();
    var stage = S.lastPanel.stage || {};
    if (S.zoneKey !== (stage.zone || '')) return false;
    var name = S.zoneKey ? 'ground_' + S.zoneKey : 'ground_default';
    var ground = _groundTexCache[name];
    if (ground === 'failed' && name !== 'ground_default') ground = _groundTexCache.ground_default;
    // 專用／通用圖都失敗時，沿用已畫好的純底色備援，不永久卡住 Loading。
    if (!ground || ground === 'loading') return false;
    if (S.decor) {
      var decor = S.decor.stats();
      if (!decor.ready || decor.building || !decor.chunks) return false;
    }
    return true;
  }

  function status() {
    var L = S.layers || {};
    function kids(layer) { return (layer && layer.children) ? layer.children.length : 0; }
    return {
      ready: S.ready, failed: S.failed, sceneReady: sceneAssetsReady(),
      size: S.W + 'x' + S.H,
      entities: Object.keys(S.entities).length,
      fx: S.fx.length, floats: S.floats.length, floatEvicted: S.floatEvicted,
      /* 延遲播放佇列：長度、累計執行／丟棄、最近一幀最晚的項目晚了多久（正常應該 <50ms） */
      later: { q: S.later.q.length, ran: S.later.ran, dropped: S.later.dropped, droppedFloat: S.later.droppedFloat,
        lateMs: Math.round(S.later.lastMaxLateMs), maxLateMs: Math.round(S.later.maxLateMs) },
      /* Preset 端是另一套集合，同樣要看得到「只增不減」。 */
      preset: S.vfxrt ? S.vfxrt.stats() : null,
      oni: S.oni ? S.oni._state() : null,
      oniAnchors: S.oni ? S.oni.anchors() : null,
      lich: S.lich ? S.lich._state() : null,
      lichAnchors: S.lich ? S.lich.anchors() : null,
      paused: S.paused, zone: S.zoneKey,
      persp: S.persp ? S.persp.layout.topScale : 1,     // 輕微透視的上緣縮放（1 ＝ 沒開）
      /* 地形裝飾：區塊數、地面裝飾／擺件／粒子數（擺件掛在 entity 層，nodes.entity 會含這些） */
      decor: S.decor ? S.decor.stats() : null,
      arena: S.arena ? S.arena.stats() : null,
      scene: { key: S.scene.key, phase: S.scene.phase, t: S.scene.t },
      /* ---- 洩漏診斷 ---- */
      lastPos: Object.keys(S.lastPos).length,          // 離場實體的殘留座標，應隨 LASTPOS_KEEP_MS 回落
      floatMerge: Object.keys(S.floatMerge).length,    // 合併表，鍵是遞增的 mv-float-N
      pendingFloats: S.pendingFloats.length,           // 初始化前暫存的飄字
      imgTex: Object.keys(S.imgTex).length,            // 敵人圖檔貼圖快取
      /* 顯示串列的實際子節點數。與上面的邏輯集合分開看：
         若 nodes.fx 遠大於 fx，代表有節點沒被回收（孤兒）；
         nodes.entity 只增不減則是屍體沒清掉。 */
      nodes: {
        fx: kids(L.fx), zone: kids(L.zone), entity: kids(L.entity),
        float: kids(L.float), overlay: kids(L.overlay), outline: kids(L.outline)
      }
    };
  }

  function clearAllFloats() {
    for (var i = S.floats.length - 1; i >= 0; i--) {
      var f = S.floats[i];
      if (!f) continue;
      killFx(f);
      f.dead = true;
      if (f.mergeKey && S.floatMerge[f.mergeKey] === f) delete S.floatMerge[f.mergeKey];
    }
    S.floats.length = 0;
    S.floatMerge = {};
    if (S.layers && S.layers.float) {
      try { S.layers.float.removeChildren(); } catch (e) {}
    }
  }
  var clearDamageFloats = clearAllFloats;

  if (typeof GameSettings !== 'undefined') {
    GameSettings.subscribe(function (name) {
      if (!S.app || !S.ready) return;
      if (name === 'fpsLimit') S.app.ticker.maxFPS = battleMaxFps();
      if (name === 'displayResolution' || name === 'renderScale') {
        resize();
        S.app.render();
      }
    });
  }

  return {
    init: init,
    active: active,
    wantsFloat: wantsFloat,
    wantsVfx: wantsVfx,
    onFloat: onFloat,
    onAct: onAct,
    onLevelUp: onLevelUp,
    onVfx: onVfx,
    syncBattle: syncBattle,
    status: status,
    /* 同屏飄字被提早淘汰的累計數。ui.js 的傷害合併分級每幀讀一次，
       所以不用 status()——那個每次都要組一整包物件。 */
    floatEvictedCount: function () { return S.floatEvicted; },
    clearDamageFloats: clearDamageFloats,
    clearAllFloats: clearAllFloats,
    setPerfMode: setPerfMode,
    /* 自動降載是否正在生效（玩家沒開效能模式、畫面吃緊而暫時套用）。ui.js 每秒讀一次來改按鈕外觀。 */
    autoPerfActive: function () { return !userPerfMode && perfMode; },
    _autoPerf: function () { return autoPerf; },
    setCameraLocked: setCameraLocked,
    /* 測試／除錯用：取 Pixi Application（headless 驗證時手動推 ticker、抽畫面）
       與內部狀態快照。正式流程不得依賴。 */
    _app: function () { return S.app; },
    _oni: function () { return S.oni; },
    _lich: function () { return S.lich; },
    _vfxrt: function () { return S.vfxrt; },
    /* 地形裝飾（量測／除錯用）：setVisible(false) 可在同一場戰鬥裡做開關對照 */
    _decor: function () { return S.decor; },
    _arena: function () { return { arena: S.arena, scene: S.scene, layers: S.layers ? { plane: S.layers.arenaPlane, base: S.layers.arenaBase, glow: S.layers.arenaGlow, ambient: S.layers.arenaAmbient } : null }; },
    _debug: function () {
      var p = S.player;
      return {
        player: p ? {
          x: Math.round(p.wx), y: Math.round(p.wy), walking: !!p.walking, facing: p.facing, anim: p.curAnim,
          dir: p.dir, texAnim: p.texAnim, frame: p.body ? p.body.currentFrame : -1,
          animSpeed: p.body ? +p.body.animationSpeed.toFixed(3) : 0,
          /* 倒地驗證用：dead 是否觸發、倒下進度、實際旋轉角度、倒數文字 */
          dead: !!p.dead, fallK: +(p.fallK || 0).toFixed(2),
          rotDeg: Math.round((p.bodyWrap.rotation || 0) * 180 / Math.PI),
          reviveText: (p.reviveText && p.reviveText.visible) ? String(p.reviveText.text) : null
        } : null,
        home: playerPos(),
        entities: Object.keys(S.entities).map(function (id) {
          var e = S.entities[id];
          return { id: id, x: Math.round(e.wx), y: Math.round(e.wy), state: e.state, lunge: +(e.lunge || 0).toFixed(2), magic: !!(e.data && e.data.magic), npc: e.data && e.data.npcId, sheet: e.sheetName, anim: e.curAnim,
            npc3d: !!e.npc3d, clip: e.npc3d ? e.body.hero3d.clip : null };
        })
      };
    }
  };
})();
