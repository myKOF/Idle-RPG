'use strict';
/* ============================================================
   vfx-runtime.js — VFX Preset 的遊戲端轉接層（Runtime Adapter）

   它是「模擬層送出的 VFX 事件」與「VFX Core」之間唯一的橋：
     spec（含 spec.vfx = 角色 → preset id） → 逐欄派送 → 決定放在哪、多大、怎麼動
   規格與角色語意見 docs/vfx/VFX_RUNTIME_ADAPTER.md §1。

   三條不可動搖的界線：
     1. **只做表現，不做判定。** 位置、半徑、飛行時間全部來自事件本身
        （AI_RULES 8.3：計算層與表現層共用同一個語意參數），這裡不自己編路徑。
     2. **配置有值就用該值，空表不補舊畫法。** 只有缺少 vfx 欄位的舊事件
        才以 tryPlay 回 false 交給相容畫法；載入失敗記入統計。
     3. **Core 不認得遊戲概念。** 目標、玩家、場域合併都在這一層；Core 只提供
        play／setTransform／stop 三個旋鈕。

   名目尺寸（Preset 以此繪製，這裡負責換算成實際幾何）：
     圓形場域／範圍爆發 半徑 100px、矩形場域 200×100、光束與連鎖段 沿 +X 長 200px、
     環繞體 半徑 20px、受擊／施放／狀態 以目標身高 60px 為基準。
   ============================================================ */

var VFXRuntime = (function () {

  /* 截圖紅框：畫布上方橫帶。每顆抽一次，抽樣只影響演出，不使用模擬亂數。 */
  function sampleSkyEntry(width, height, random) {
    if (!(width > 0 && height > 0 && isFinite(width) && isFinite(height))) return null;
    var rng = random || Math.random;
    return { x: width * (0.12 + 0.74 * rng()), y: height * 0.12 * rng() };
  }
  var homingStep = typeof projectileHomingStep === 'function' ? projectileHomingStep
    : (typeof require === 'function' ? require('./util.js').projectileHomingStep : null);

  /* 米制本體尺寸。authored 是素材座標中的本體，不包含外暈／拖尾。
     保留作者的座標精度，以轉換矩陣統一尺寸；Editor 往返不必重採樣素材。 */
  var orbitPoint = typeof projectileOrbitPoint === 'function' ? projectileOrbitPoint
    : (typeof require === 'function' ? require('./util.js').projectileOrbitPoint : null);
  var SIZE_DEFAULTS = { circle: { radiusM: 6 }, square: { widthM: 6, heightM: 6 },
    rectangle: { widthM: 6, heightM: 3 }, 'projectile-circle': { radiusM: 6 },
    'projectile-square': { widthM: 6, heightM: 6 } };
  function resolveSizing(sizing, actual, unitsPerMeter) {
    if (!sizing) return null; // 舊版／外部 Preset 保留既有名目尺寸
    var defaults = SIZE_DEFAULTS[sizing.shape];
    if (!defaults && sizing.shape !== 'custom') throw new Error('未知 VFX sizing.shape');
    var a = sizing.authored || {}, target = actual || {};
    var unit = Number(unitsPerMeter) || 10;
    function positive(v) { return typeof v === 'number' && isFinite(v) && v > 0; }
    var radius = sizing.radiusM === undefined ? defaults && defaults.radiusM : sizing.radiusM;
    var width = sizing.widthM === undefined ? defaults && defaults.widthM : sizing.widthM;
    var height = sizing.heightM === undefined ? defaults && defaults.heightM : sizing.heightM;
    if (positive(radius)) { width = radius * 2; height = radius * 2; }
    if (!positive(width) || !positive(height)) throw new Error('VFX sizing 必須定義正的本體尺寸');
    var aw = positive(a.width) ? a.width : a.radius * 2;
    var ah = positive(a.height) ? a.height : a.radius * 2;
    if (!positive(aw) || !positive(ah)) throw new Error('VFX sizing.authored 必須定義正的本體尺寸');
    var w = width * unit, h = height * unit;
    if (positive(target.w) && positive(target.h)) { w = target.w; h = target.h; }
    else if (positive(target.r)) {
      var ar = positive(a.radius) ? a.radius : aw / 2;
      return { scaleX: target.r / ar, scaleY: target.r / ar };
    }
    return { scaleX: w / aw, scaleY: h / ah };
  }

  var NOMINAL_RADIUS = 100;     // 圓形場域／範圍爆發
  var NOMINAL_RECT_W = 200;     // 矩形場域
  var NOMINAL_RECT_H = 100;
  var NOMINAL_BEAM = 200;       // 光束／連鎖段沿 +X 的長度
  var NOMINAL_LANCE = 100;      // 帶 angle 的方向型攻擊（突刺光槍）沿 +X 的長度
  var NOMINAL_LANCE_W = 36;     // 同上的名目寬度
  var NOMINAL_ORB = 20;         // 環繞體名目半徑（scale＝area.orbR/20）
  /* 環繞場域的三個常數與舊畫法（battle-renderer spawnFireHunt）取同一組值：
     兩邊畫的是同一個東西，數字分家就會出現「切 ?vfx=legacy 前後大小不一樣」。 */
  var ORBIT_MAX_SEC = 12;       // 顯示上限（秒）；【再生】可延長，但不無限延長
  var ORBIT_FLAT = 0.62;        // 俯視壓扁，與棋盤的透視一致（有給 groundScale 時改用它，見 create）
  var STRONG_HIT_SCALE = 1.6;   // 範圍型命中的受擊爆點放大倍率

  /* 場域事件是每一拍送一次的：這一拍之後多久沒有續命就收掉。
     取 2.5 拍是為了容忍一次掉幀或一次事件遺失，又不會在場域真的結束後還留著。 */
  var GROUND_KEEP_TICKS = 2.5;
  var GROUND_MIN_KEEP_SEC = 0.35;
  var FIRE_CHAIN_HEIGHT_M = 2;
  /* 狀態光環的快照頻率是 5Hz，同樣要容忍一次遺失。 */
  var AURA_KEEP_SEC = 0.6;

  /* ---- 移動場域的畫面位置／尺寸：推算自走 ＋ 連續修正（AI_RULES 8.3.1）----
     一則場域事件＝模擬層的一個節拍快照，但事件的到達節奏本身不平均：Worker 是
     批次送出的，場域另有自己的節拍，兩者不整除。收到就 setTransform 到權威座標
     ＝每則事件瞬移一次，那正是玩家看到的「一格一格移動」。

     只做「朝最新快照逼近」也不夠：節拍慢的場域（雷球、火龍捲）兩則事件之間隔得
     比逼近所需的時間還久，逼到了就沒有東西可以追，畫面會停在那裡等下一則——
     追上、停住、再衝一段，玩家看到的仍然是一格一格。

     因此分成兩段：
       ① 推算自走：沿模擬層當下的航向、用模擬層的速度前進（事件帶著 speed／moveA／
          dest，見 skills2.sgGroundArea）。這一段與模擬層是同一條運動法則，所以
          兩則事件之間畫面照樣在動，而且動得跟判定範圍一樣快。
       ② 連續修正：自走與最新快照之間的殘差以一階低通衰減掉，不是瞬間歸位。
          掉幀、分頁凍結、落點中途改變都靠這一段吸收。
     殘差大到不像是推算誤差時直接就位——硬拖一段長距離比直接就位更難看。
     時間常數與舊畫法（battle-renderer 的 FIELD_VFX_FOLLOW_TAU_SEC）取同一個值：
     兩邊畫的是同一件事，數字分家就會出現「切 ?vfx=legacy 前後手感不一樣」。
     判定位置永遠是模擬層的 area.x/y，這裡只補畫面，不改命中。 */
  // 平滑時間、修正速度等視覺值來自 Core.PLAYBACK_FIELDS 與 preset.playback。
  /* 殘差上限：超過一個名目場域半徑就不吸收，直接就位。 */
  var GROUND_MAX_RESIDUAL_PX = NOMINAL_RADIUS;
  /* 修正速度的上限＝行進速度的一部分。事件描述的模擬時刻與它到達的時刻對不齊，
     每則事件因此都會留下一點殘差；修正得比行進本身還快，畫面就會忽快忽慢——
     一樣是不平滑。壓在行進速度之下，殘差會收斂成一個固定的落後量（看不出來），
     修正過程則完全藏在行進裡。 */

  /* 逐幀朝目標值收斂的一階低通：係數只跟 dt 有關，因此掉幀時不會走過頭。 */
  function approach(cur, target, dt, tau) {
    if (!(dt > 0)) return cur;
    return cur + (target - cur) * (1 - Math.exp(-dt / tau));
  }
  /* 角度走最短路徑，否則 ±π 交界會整圈轉回去。 */
  function approachAngle(cur, target, dt, tau) {
    if (!(dt > 0)) return cur;
    var d = Math.atan2(Math.sin(target - cur), Math.cos(target - cur));
    return cur + d * (1 - Math.exp(-dt / tau));
  }

  /* ---- 轉彎不折角：以「進場航向」為起始切線的二次貝茲（AI_RULES 8.3.1）----
     連鎖彈射（飛刀彈射、水球彈跳、毒霧／寒霜傳染）是「飛到 A 再飛到 B」：
     每一段各自畫直線的話，轉折處的方向會在一幀之內整個換掉——那就是硬折角。
     改成二次貝茲：起點切線＝上一段的航向、終點仍是模擬層的目標點、飛行時間
     仍是事件帶來的 travelMs，因此路徑彎了但抵達時刻一點都沒變，傷害數字與
     畫面到達仍然同一刻（AI_RULES 8.3）。
     進場角度必須夾住：正對後方時三個控制點共線，貝茲會退化成「沿原路倒退再
     前進」，比硬折角更糟；夾到上限之後仍然是一道連續的弧。 */
  var CURVE_ENTRY_MAX_RAD = Math.PI * 2 / 3;   // 進場航向與弦的最大夾角
  var CURVE_HANDLE_RATIO = 0.55;               // 控制點離起點多遠（弦長的比例）
  function curveControl(from, to, enterAngle, tuning) {
    var maxAngle = tuning ? tuning.curveAngle * Math.PI / 180 : CURVE_ENTRY_MAX_RAD;
    var handle = tuning ? tuning.curveHandle : CURVE_HANDLE_RATIO;
    if (!isFinite(enterAngle)) return null;
    var dx = to.x - from.x, dy = to.y - from.y;
    var chord = Math.sqrt(dx * dx + dy * dy);
    if (!(chord > 1e-6)) return null;
    var chordAng = Math.atan2(dy, dx);
    var diff = Math.atan2(Math.sin(enterAngle - chordAng), Math.cos(enterAngle - chordAng));
    if (Math.abs(diff) < 1e-3) return null;    // 本來就對著目標＝直線，不必彎
    var a = chordAng + Math.max(-maxAngle, Math.min(maxAngle, diff));
    return {
      x: from.x + Math.cos(a) * chord * handle,
      y: from.y + Math.sin(a) * chord * handle
    };
  }
  /* 二次貝茲取點與切線；ctrl 為 null 時退化成直線（與加入轉彎之前完全相同）。 */
  function curvePoint(from, ctrl, to, k) {
    if (!ctrl) return { x: from.x + (to.x - from.x) * k, y: from.y + (to.y - from.y) * k };
    var u = 1 - k;
    return {
      x: u * u * from.x + 2 * u * k * ctrl.x + k * k * to.x,
      y: u * u * from.y + 2 * u * k * ctrl.y + k * k * to.y
    };
  }
  function curveHeading(from, ctrl, to, k) {
    if (!ctrl) return Math.atan2(to.y - from.y, to.x - from.x);
    var u = 1 - k;
    return Math.atan2(2 * u * (ctrl.y - from.y) + 2 * k * (to.y - ctrl.y),
      2 * u * (ctrl.x - from.x) + 2 * k * (to.x - ctrl.x));
  }
  /* 機身朝向追上實際航向的時間常數：轉彎時刀鋒要跟著彎，但不能一幀轉到底。 */
  /* 上一段飛行抵達時的航向保留多久（連鎖的下一段要接得上）。 */
  var ARRIVAL_KEEP_SEC = 1.2;

  /* 表面尺寸規則：Preset 是照野外戰場的名目尺寸畫的（身高 60px、半徑 100px、天降 500px），
     換到別的版面（高塔的 202px 卡片）就得整組縮放。三個係數分開的理由是它們對應
     三種不同的名目基準，用同一個數字縮會顧此失彼。
     野外一律用這份預設（全部 1），畫出來就是 Preset 原本被畫成的尺寸。 */
  var DEFAULT_PROFILE = {
    scale: 1,        // 角色身上（受擊／施放／狀態光環／目標身上的攻擊本體）
    areaScale: 1,    // 帶 area 的（範圍爆發、場域、環繞場域）
    skyScale: 1,     // 天降（fxKind rain）
    /* 沒有 area 時場域改用的名目半徑。野外取名目值＝照 Preset 原尺寸畫：
       自身增益光殼（暴風屏障、岩甲、狂血、暴風之舞、雷幻身）本來就沒有判定半徑
       可言，模擬層也不會給 area，這一類只能照作者畫的大小貼在腳底。
       0＝不畫（維持退回舊畫法），只留給還沒決定尺寸規則的新版面。 */
    groundR: 100
  };

  /* 特效預算＝效能節流。使用者決策 2026-09-06：**先整個拿掉**，
     不管畫面上同時有幾個特效，之後再依實機體感決定該調到多少。

     為什麼是決策而不是預設值：節流一旦作用，超出的那幾則會被丟掉，
     而在 2026-09-06 之前它們是退回舊畫法——同一次風刃齊射裡因此混著
     新舊兩種畫風（實機回報）。退回舊畫法已經修掉了（見 play 的說明），
     但「峰值時少掉幾道特效」仍然是看得出來的，所以先讓它完全不綁。

     要重新開啟節流：把下面三個數字改小即可（單一控制點，兩個表面各一份）。
     取值是 Core 的硬上限——Core 仍然保留有限上限，只是高到不會綁住任何合理用途。
     ⚠️ perEffectParticleLimit 不能再往上調，Core 的發射迴圈靠它保證終止。 */
  var FX_BUDGET = { maxActiveEffects: 65536, maxParticles: 64000, perEffectParticleLimit: 2000 };
  var ZONE_BUDGET = { maxActiveEffects: 65536, maxParticles: 64000, perEffectParticleLimit: 2000 };
  /* 效能模式：特效本體照播（每個 Runtime 最多同時 30 個），簡化的是粒子：全場 120、單一特效 4 顆。
     （實測重負載畫面有 2000～3000 個混合 sprite，FPS 15 上下） */
  var PERF_FX_BUDGET = { maxActiveEffects: 30, maxParticles: 120, perEffectParticleLimit: 4 };
  var PERF_ZONE_BUDGET = { maxActiveEffects: 18, maxParticles: 60, perEffectParticleLimit: 4 };

  /* ---------------------------------------------------------------
     命中類特效的密度控制（2026-09-30 實機數據到手後補上）

     上面那段「先整個拿掉」在等實機體感。體感來了：寒冰箭「無限冰裂」每次命中回扣冷卻，
     敵人越多連鎖越快，實機每秒 172 個 burst-icearrow-crystal（單一爆點 19 層、約 74 個
     節點、活 1.05 秒），同屏 17,692 個節點／11,035 顆粒子，Core 一幀 51ms，FPS 7。
     成本幾乎完全正比於節點數（每節點約 3.9µs），而爆點是同一個位置疊了十幾份。

     所以不是把總預算調小（那會整則丟掉、同一次齊射混出兩種畫風），而是兩件事：
       1. 同目標併發上限：同一個目標、同一份「命中類」preset 同時最多 K 個（預設 4，
          preset 的 playback.hitCap 可調）。超過的不畫，傷害數字照常。
          疊 4 份與疊 40 份的輪廓一樣是一顆冰刺球（preset-render --stack 比對過）。
       2. 自適應密度：畫面吃緊（連續幾幀 <45 FPS）才啟動，K 依比例縮小、新播出的命中特效
          少發粒子；恢復到 >54 FPS 後慢慢放回。正常負載下完全不介入。
     只作用於命中類（表格 hit 欄）；投射物、場域、光環不動。

     ---- 第二輪（2026-10-06）：同一個密度，多管三件事 ----
     第一輪之後實機仍只有 FPS 12：命中類早已壓在下限（密度 0.25、併發 1），剩下的成本在別處。
     重負載穩態實測（32 隻敵人、6 個滿階技能，平均約 4,700 個特效節點）：
       飛行子彈 36%——冰箭同時 15 支、每支約 88 個節點，幾乎都是拖尾粒子
                     （煙霧每秒 172 顆、星點每秒 72 顆，加亮混合）；
       命中爆點 33%——Core.play 每秒約 640 次，其中命中類約 340 次（場域一秒好幾拍，
                     每拍都想播一次）；併發上限是「同時幾個」，擋不住「一秒播幾次」；
       持續場域 27%——不動（它們是技能本體，疏了就是換了一個技能）。
     所以密度小於 1 時（吃緊才會）另外做三件事，密度回到 1 就全部不介入、逐位元與沒有這些的版本相同：
       1. 飛行物拖尾變疏：新播出的飛行子彈（含冰箭追蹤本體）少發粒子。箭身、軌跡、命中位置不動；
          下限比命中類高（SHED.trailMin），因為拖尾是箭的辨識度。
       2. 命中爆點限頻：同一目標、同一種命中特效，兩次之間至少隔一段時間（密度越低隔越久）。
          傷害數字照常，所以「少播幾次閃光」不會變成「少打了幾下」。
       3. 全場命中特效同時上限：密度越低越少，滿了就不再疊新的（舊的播完才補）。
     --------------------------------------------------------------- */
  var SHED = {
    trailMin: 0.4,       // 密度在下限時，飛行物拖尾的發射密度（命中類是 DENSITY.min）
    hitGapMax: 0.5,      // 密度在下限時，同目標同種命中特效的最短間隔（秒）
    hitGapStart: 0.3,    // 吃緊程度（0～1）到這裡才開始限頻，之後線性加到 hitGapMax。
                         // 不能一吃緊就限：單幀 50ms 就會讓密度從 1 掉到 0.92，那不該改變畫面
                         // （限頻會把「同一瞬間疊的 4 個爆點」砍成 1 個）。
    hitLiveBase: 160,    // 全場同時存活的命中特效上限＝此數 × 密度；密度 1＝不限
    beamLiveBase: 120    // 全場同時存活的連鎖電弧上限＝此數 × 密度；密度 1＝不限（每道電弧是 3 張逐幀變形的網格）
  };
  var PERF_HIT_PER_WINDOW = 16;  // 效能模式：每 0.25 秒最多播幾則純命中特效
  var DENSITY = {
    slowDt: 1 / 45,      // 平滑後的幀時間超過這個＝畫面吃緊（<45 FPS）
    fastDt: 1 / 54,      // 低於這個才放回（>54 FPS）；兩者之間是死區，不動
    smooth: 0.1,         // 幀時間的指數平滑係數（每幀）
    downPerFrame: 0.08,  // 吃緊時每幀降多少：13 FPS 下約 0.7 秒降到底
    upPerSec: 0.25,      // 放回的速度：從底回到 1 約 3 秒（慢放回，免得來回震盪）
    min: 0.25,           // 密度下限
    maxDt: 0.05          // 與 battle-renderer 的 dt 夾制一致；單一巨大 dt 不足以觸發
  };
  function createDensityGovernor(over) {
    var cfg = {};
    for (var k in DENSITY) cfg[k] = DENSITY[k];
    if (over) for (var k2 in over) cfg[k2] = over[k2];
    var ema = 1 / 60, q = 1, locked = false;   // locked＝效能模式：密度固定在下限，不看幀時間
    return {
      step: function (dt) {
        if (!(dt > 0)) return q;                    // 暫停（dt = 0）不算
        dt = Math.min(dt, cfg.maxDt);
        ema += (dt - ema) * cfg.smooth;
        if (ema > cfg.slowDt) q -= cfg.downPerFrame;
        else if (ema < cfg.fastDt) q += cfg.upPerSec * dt;
        q = Math.max(cfg.min, Math.min(1, q));
        return q;
      },
      quality: function () { return locked ? cfg.min : q; },
      lock: function (on) { locked = !!on; },
      floor: function () { return cfg.min; },       // 密度下限；其他降級依 (q - floor)/(1 - floor) 換算「降到多深」
      frameMs: function () { return ema * 1000; }
    };
  }

  /* ---------------------------------------------------------------
     角色選擇：這一則事件的「主要角色」是誰
     --------------------------------------------------------------- */
  function primaryRoleOf(spec, roles) {
    var kind = spec.fxKind;
    var variant = spec.variant || '';
    if (spec.cat === 'basic') return 'hit'; // 普攻只播受擊，角色動作由畫面層保留。
    /* 變體特例（見設計文件 §1.1 的最後一段）——先判，因為它們跨 fxKind。 */
    if (variant === 'counter-riposte' && roles.projectile) return 'projectile';
    if (variant === 'starfall-impact') return 'hit';            // 只做受擊回饋
    if (kind === 'impact' && variant === 'pillar') return roles.field ? 'field' : 'ground';
    if ((kind === 'impact' || kind === 'burst') && variant === 'wind-burst') return 'attack';
    if (kind === 'impact' && variant === 'smite') return 'attack';

    switch (kind) {
      case 'projectile': return 'projectile';
      case 'slash': case 'strike': case 'burst': case 'beam': case 'curse': return 'attack';
      case 'rain': return roles.projectile ? 'projectile' : 'attack';
      case 'chain': return roles.projectile ? 'projectile' : 'attack';
      case 'aura': return roles.field ? 'field' : 'ground';
      case 'selfBuff': return 'cast';
      case 'impact': return 'hit';
      case 'enemy-attack': return variant === 'enemy-projectile' ? 'projectile' : 'attack';
      default: return null;
    }
  }

  // 同族事件可繼承雷球本體／子彈欄；不能只校正持續場域與公轉的主要角色。
  function thunderOrbBodyEvent(spec) {
    return spec.variant === 'thunder-orb' || spec.variant === 'thunder-orbit' || spec.variant === 'thunder-fall';
  }

  /* 範圍型命中的爆點放大：一顆隕石的落點不該與一刀砍中同樣大小。 */
  function hitScaleOf(spec, scale) {
    if (Number(spec.sizeMult) > 0) return Number(spec.sizeMult);
    return (spec.fxKind === 'rain' || spec.fxKind === 'burst') ? (scale === undefined ? STRONG_HIT_SCALE : scale) : 1;
  }

  function num(v, fallback) {
    var n = Number(v);
    return isFinite(n) ? n : fallback;
  }

  /* ---- 斜俯視：事件的世界座標 → 畫面座標（2026-09-22）----
     Preset 是照「斜視畫面」畫的：地面光圈本身就壓扁（約 0.4），往上（−y）是高度。
     以前戰場是完全俯視、世界座標＝畫面座標，所以這個 Adapter 一直是在畫面空間工作。
     戰場改成斜俯視（畫面 y ＝ 世界 y × groundScale）之後，只要把輸入換到畫面空間，
     preset 照原樣畫就是對的——不能把整份 preset 再壓扁一次（地面光圈會被壓兩次、直立的變矮）。
     ctx 的座標函式由呼叫端直接給畫面座標；事件（spec）裡的欄位在這裡換：
       點          area.y／sourceY／destY／controlY × groundScale（x 不變）
       方向        spec.angle、area.a、area.moveA → 畫面上的方向 atan2(k·sinθ, cosθ)
       沿方向的長度 spec.lineLength（沿 angle）、area.speed（沿 moveA，沒有就沿 a）、area.w（沿 a）
                   × 該方向的投影長度比 √(cos²θ + k²·sin²θ)
       半徑與厚度  area.r、orbR、orbitR、area.h 不變（preset 的地面圖本身已經畫扁，再乘會壓兩次）
     groundScale 沒給（編輯器、測試）＝ 1，事件原封不動。換過的事件帶 _screenSpace，不會被換第二次。 */
  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function projectedLength(theta, k) {
    var c = Math.cos(theta), s = Math.sin(theta);
    return Math.sqrt(c * c + k * k * s * s);
  }
  function projectedAngle(theta, k) { return Math.atan2(k * Math.sin(theta), Math.cos(theta)); }
  function screenSpaceSpec(spec, k) {
    if (!spec || !(k > 0) || k === 1 || spec._screenSpace) return spec;
    var out = Object.assign({}, spec, { _screenSpace: true });
    if (isNum(spec.angle)) {
      out._planeAngle = spec.angle;
      out._planeLineLength = spec.lineLength;
      if (isNum(spec.lineLength)) out.lineLength = spec.lineLength * projectedLength(spec.angle, k);
      out.angle = projectedAngle(spec.angle, k);
    }
    var a = spec.area;
    if (a && typeof a === 'object') {
      var b = Object.assign({}, a);
      // 貼地圖層自己做最終投影，保留判定平面的長度與角度，避免尺寸被換兩次。
      b._planeW = a.w; b._planeA = a.a;
      if (spec.variant === 'wind-blade-homing' || spec.variant === 'ice-arrow-homing') b._worldMotion = Object.assign({},a);
      ['y', 'sourceY', 'destY', 'controlY'].forEach(function (f) { if (isNum(a[f])) b[f] = a[f] * k; });
      var heading = isNum(a.moveA) ? a.moveA : (isNum(a.a) ? a.a : NaN);
      if (isNum(a.speed) && isNum(heading)) b.speed = a.speed * projectedLength(heading, k);
      if (isNum(a.w)) b.w = a.w * projectedLength(isNum(a.a) ? a.a : 0, k);
      if (isNum(a.a)) b.a = projectedAngle(a.a, k);
      if (isNum(a.moveA)) b.moveA = projectedAngle(a.moveA, k);
      ['holdAngle', 'startAngle'].forEach(function (f) { if (isNum(a[f])) b[f] = projectedAngle(a[f], k); });
      out.area = b;
    }
    return out;
  }
  // Preset 與 legacy 共用權威逐團幾何；age 是整次施放的經過秒數。
  function sampleOrbitMember(area, age, index) {
    var members = area && area.members;
    var member = Array.isArray(members) && members[index];
    if (!member) return null;
    var spin = num(area.spinRate, 0), dir = spin < 0 ? -1 : 1;
    function growth(to, sec) { return 1 + Math.max(0, num(to, 1) - 1) * Math.min(1, age / Math.max(0.1, num(sec, 1))); }
    var bodyR = num(area.orbR, 0) * growth(area.orbGrowTo, area.orbGrowSec);
    var ringR = num(area.r, 0) * growth(area.rGrowTo, area.rGrowSec);
    var cap = num(area.growMax, 0) > 0 ? area.growMax : Infinity;
    function radius(m) { return Math.min(cap, (area.spiral ? num(m.radiusBase, ringR) : ringR) + Math.max(0, num(area.grow, 0)) * age); }
    var r = radius(member), angle = num(member.phase, 0) + spin * age;
    if (member.companion && member.parentId != null) {
      var parent = members.find(function (m) { return m.id === member.parentId && !m.companion; });
      if (parent) {
        r = radius(parent);
        angle = num(parent.phase, 0) + spin * age - dir * (bodyR * 2 + Math.max(0, num(area.companionGap, 0))) / Math.max(1, r);
      }
    }
    return { angle: angle, radius: r, bodyR: bodyR, companion: !!member.companion };
  }
  function travelSecAt(spec, i) {
    var arr = spec.travelMs;
    if (!Array.isArray(arr) || !arr.length) return 0;
    var ms = num(arr[Math.min(i, arr.length - 1)], 0);
    return Math.max(0, ms) / 1000;
  }

  /* 技能音效（2026-11-06）：事件帶 spec.sfx（Skills2 音效欄）時，在角色播放的同一刻交給 Sfx。
     聲音只是跟著畫面走，不影響任何特效的播放與回傳值；VFX Editor 沒有載入 Sfx，自然不發聲。 */
  function sfxRole(spec, role, delaySec) {
    if (!spec || !spec.sfx || !spec.sfx[role] || typeof Sfx === 'undefined' || !Sfx.skillRole) return;
    try { Sfx.skillRole(spec, role, delaySec, travelSecAt(spec, 0), sfxKeepSec(spec)); } catch (e) {}
  }
  /* 場域音效的壽命：與 playGround 的續命規則一致（逐拍事件＝dur × GROUND_KEEP_TICKS；出生只派送一次的用完整壽命） */
  function sfxKeepSec(spec) {
    var v = spec.variant || '';
    if (spec.area && isFinite(spec.area.lifeSec)) return Math.max(0, Number(spec.area.lifeSec));
    if (v === 'dragon-devour' || v === 'flying-thunder' || v === 'indomitable-guard' || v === 'indomitable-light' ||
        v === 'mire-inferno-pool' || (v === 'water-tide-merge' && !spec.area)) return Math.max(0, num(spec.dur, 0));
    return Math.max(GROUND_MIN_KEEP_SEC, num(spec.dur, 0.5) * GROUND_KEEP_TICKS);
  }
  function sfxStop(key) {
    if (typeof Sfx !== 'undefined' && Sfx.loopStop) { try { Sfx.loopStop(key); } catch (e) {} }
  }

  /* ---------------------------------------------------------------
     建立一份 Adapter。backend／resolver／ctx 全部由呼叫端注入，
     因此測試可以用 NullBackend 在 Node 裡跑完整條路徑。
     ctx 需要：posOf(id)、playerPos()、projectileTargetPoint(id, sec)
     groundScale（選填，0～1）：戰場是斜俯視時給它的縱向比例；此時 ctx 必須回傳畫面座標，
     事件裡的世界座標由 screenSpaceSpec 換成畫面座標。沒給＝世界座標就是畫面座標（編輯器、測試）。
     --------------------------------------------------------------- */
  function create(opts) {
    var o = opts || {};
    var ctx = o.ctx || {};
    if (!ctx.posOf || !ctx.playerPos) throw new Error('VFXRuntime 需要 ctx.posOf 與 ctx.playerPos');
    /* 一般受擊爆點打在身體中心；落雷命中、施放光環與狀態光環的原點在腳底（名目身高 60px 的 0 點）。
       沒有 footOf 就退回 posOf——光環會浮高半個身位，但不會壞掉。 */
    var footOf = ctx.footOf || ctx.posOf;
    /* 目標體型相對一般敵人的倍率（高級敵人／BOSS 比 64px 的普通敵人大）。受擊與狀態光環的 Preset 名目尺寸是
       一般大小的身體，不乘這個倍率就會在大隻的 BOSS 上顯得過小，而且中心對不上身體。
       ctx 沒給（編輯器、測試、高塔卡片）＝1，行為不變。 */
    function bodyScaleOf(id) {
      var k = ctx.bodyScaleOf ? num(ctx.bodyScaleOf(id), 1) : 1;
      return k > 0 ? k : 1;
    }
    /* 斜俯視的縱向比例（見 screenSpaceSpec）。給了就代表 ctx 回傳的是畫面座標；
       繞行軌道也改用同一個比例壓扁，才會和地板、地面光圈一致。 */
    var groundScale = (num(o.groundScale, 1) > 0 && num(o.groundScale, 1) < 1) ? num(o.groundScale, 1) : 1;
    var orbitFlat = groundScale < 1 ? groundScale : ORBIT_FLAT;
    var profile = {
      scale: num(o.profile && o.profile.scale, DEFAULT_PROFILE.scale),
      areaScale: num(o.profile && o.profile.areaScale, DEFAULT_PROFILE.areaScale),
      skyScale: num(o.profile && o.profile.skyScale, DEFAULT_PROFILE.skyScale),
      groundR: num(o.profile && o.profile.groundR, DEFAULT_PROFILE.groundR)
    };
    var Core = o.core || (typeof VFXCore !== 'undefined' ? VFXCore : null);
    if (!Core) throw new Error('VFXRuntime 需要 VFXCore');

    var rtFx = Core.createRuntime({
      backend: o.fxBackend, resolver: o.resolver,
      budget: o.fxBudget || FX_BUDGET
    });
    var rtZone = Core.createRuntime({
      backend: o.zoneBackend || o.fxBackend, resolver: o.resolver,
      budget: o.zoneBudget || ZONE_BUDGET
    });

    // 飛行物使用螢幕空中層；編輯器／無專用後端時共用原 fx Runtime。
    var rtAir = o.airBackend ? Core.createRuntime({backend:o.airBackend,resolver:o.resolver,budget:o.fxBudget || FX_BUDGET}) : rtFx;
    var rtBillboard = o.billboardBackend
      ? Core.createRuntime({backend:o.billboardBackend,resolver:o.resolver,budget:o.fxBudget || FX_BUDGET}) : rtAir;
    var rtEnemyAir = o.enemyAirBackend
      ? Core.createRuntime({backend:o.enemyAirBackend,resolver:o.resolver,budget:o.fxBudget || FX_BUDGET}) : rtAir;
    // 近側實體須蓋過角色的穿透輪廓；其餘特效維持原有圖層。
    var rtActorFront = o.actorFrontBackend
      ? Core.createRuntime({backend:o.actorFrontBackend,resolver:o.resolver,budget:o.fxBudget || FX_BUDGET}) : rtFx;
    var known = Object.create(null);        // presetId → true（兩個 runtime 都註冊過）
    var billboardPresets = Object.create(null);   // presetId → 整份都標了 perspective: false
    /* 空物件不畫東西（它只是父物件），所以不列入判斷；一層可畫的都沒有時不算。 */
    function allBillboard(p) {
      var drawable = (p.layers || []).filter(function (l) { return l && l.type !== 'empty'; });
      return drawable.length > 0 && drawable.every(function (l) { return l.perspective === false; });
    }
    /* 整份都標了「不受畫面透視影響」的 preset 一律走 billboard 層（只投影落點並等比縮放，完全不變形）；
       沒標的留在場景層（由顯示層逐層補償，前後遮擋不變）。判斷來自 preset 資料，不是寫死的名字。
       ⚠️ 2026-09-30 使用者回報「旗標都關了，遊戲裡還是變形」：當時只有 attack 那一組播放路徑查這個表，
       受擊（hit）與施放（cast）寫死走場景層，而場景層的逐層補償抵銷得掉縮放、抵銷不掉斜切殘留。
       新增播放路徑時要一起用這支，不要再寫死 rtFx。 */
    function fxRtFor(presetId) { return billboardPresets[presetId] ? rtBillboard : rtFx; }
    var presetSizes = Object.create(null);
    var poisonGrowthEnds = Object.create(null);
    var poisonTilePresets = Object.create(null);
    var rainMarkSeq = 0;
    var planePresets = Object.create(null);
    var planeAngles = Object.create(null);
    var presetDurations = Object.create(null);
    var trackedBeamWidths = Object.create(null);
    var trackedBeamArrivalTimes = Object.create(null);
    var projectiles = [];                   // 逐幀前進的飛行物
    var follows = [];                       // 跟著玩家／實體走的效果（cast）
    var trackingBeams = [];                  // 彈射電弧逐幀追蹤兩端的顯示位置
    var chainEffects = [], chainTargets = null;
    function chainTargetsAlive(ids) {
      return !ids || ids.every(function (id) {
        return ctx.targetAlive ? ctx.targetAlive(id) : !ctx.chainPoint || !!ctx.chainPoint(id);
      });
    }
    var grounds = Object.create(null);      // area.id → 場域
    var arrivals = Object.create(null);     // targetId → 上一段飛行抵達時的航向
    var soulOrbits = Object.create(null);
    var orbits = Object.create(null);       // 合併鍵 → 環繞場域（軌道環＋N 個環繞體）
    var auras = Object.create(null);        // entKey + '|' + sid → 狀態光環
    var pending = [];                       // 延後播放（受擊要等飛行物抵達）
    var clock = 0;                          // 累計秒數（隨 update(dt) 前進，暫停時不走）
    // capped＝命中特效被略過的總數（併發上限＋限頻＋全場上限）；throttled 是其中被限頻／全場上限擋下的；
    // thinned＝少發粒子的命中特效；trailThinned＝拖尾變疏的飛行子彈。
    var counters = { played: 0, skipped: 0, missing: 0, dropped: 0, capped: 0, thinned: 0, throttled: 0, trailThinned: 0 };

    var presetDefinitions = Object.create(null);
    var impactGroundParts = Object.create(null);
    function tuning(id, key) { return Core.playbackValue(presetDefinitions[id], key); }

    /* ---- 命中類特效的密度控制（見檔頭 DENSITY 那段）---- */
    // o.governor：測試用，直接塞一個調節器（quality／floor／step／frameMs），好把密度固定在某個值。
    var governor = o.governor || createDensityGovernor(o.densityGovernor);
    var hitLive = Object.create(null);      // 'presetId|targetId' → 各存活實例的到期時刻（clock）
    var hitLast = Object.create(null);      // 'presetId|targetId' → 最近一次播出的時刻（clock）；限頻用
    var hitAll = [];                        // 全場所有存活命中特效的到期時刻；全場同時上限用
    var nextHitSweep = 0;
    // 目前允許的同目標併發數：preset 的 hitCap 依密度縮小，至少 1。
    function hitCapNow(presetId) {
      var base = presetId ? tuning(presetId, 'hitCap') : 4;
      return Math.max(1, Math.round(base * governor.quality()));
    }
    /* 吃緊到什麼程度：0＝不吃緊（密度 1，其餘降級全部不介入）、1＝已到密度下限。
       限頻、全場上限、拖尾密度都依它換算，所以密度一回到 1 就一起放開。 */
    function shedDepth() {
      var q = governor.quality();
      if (q >= 1) return 0;
      var span = 1 - governor.floor();
      return span > 0 ? Math.min(1, (1 - q) / span) : 1;
    }
    function pruneHits(list) {
      var n = 0;
      for (var i = 0; i < list.length; i++) if (list[i] > clock) list[n++] = list[i];
      list.length = n;
      return n;
    }
    // 循環播放的 preset 沒有「播完」的時刻，不納入併發計算。
    function hitCountable(presetId) {
      var def = presetDefinitions[presetId];
      return !!def && !def.loop;
    }
    /* 這個命中特效現在能不能播。三道關，後兩道只在吃緊時才有：
         ① 同目標同種的併發上限（第一輪就有）
         ② 同目標同種的最短間隔——併發上限擋不住「一秒好幾拍都想播」，間隔才擋得住
         ③ 全場命中特效同時上限
       被擋下的呼叫端一律算「已處理」（回 false 會讓顯示層退回舊畫法，同一次齊射混出兩種畫風）。 */
    function hitAllowed(presetId, targetId) {
      if (!targetId || !hitCountable(presetId)) return true;
      var key = presetId + '|' + targetId;
      var list = hitLive[key];
      if (list && pruneHits(list) >= hitCapNow(presetId)) return false;
      var depth = shedDepth();
      if (depth > 0) {
        var gap = hitGapNow(depth), last = hitLast[key];
        if (gap > 0 && last !== undefined && clock - last < gap) { counters.throttled++; return false; }
        if (hitAll.length >= Math.max(1, Math.round(SHED.hitLiveBase * governor.quality()))) { counters.throttled++; return false; }
      }
      return true;
    }
    // 同目標同種命中特效的最短間隔：吃緊程度到 hitGapStart 才開始、之後線性加到 hitGapMax。
    function hitGapNow(depth) {
      if (!(depth > SHED.hitGapStart)) return 0;
      return SHED.hitGapMax * (depth - SHED.hitGapStart) / (1 - SHED.hitGapStart);
    }
    function noteHit(presetId, targetId) {
      if (!targetId || !hitCountable(presetId)) return;
      var key = presetId + '|' + targetId;
      var duration = impactGroundParts[presetId]
        ? presetDurations[impactGroundParts[presetId].burst] || 0 : presetDurations[presetId] || 1;
      if (!(duration > 0)) return;
      var until = clock + duration;
      (hitLive[key] || (hitLive[key] = [])).push(until);
      hitLast[key] = clock;
      hitAll.push(until);
    }
    // 全場計數要逐幀剪掉已播完的（每幀一次 O(n)，n 是同屏命中特效數，通常不到兩百）。
    function pruneAllHits() {
      var n = 0;
      for (var i = 0; i < hitAll.length; i++) if (hitAll[i] > clock) hitAll[n++] = hitAll[i];
      hitAll.length = n;
    }
    // 目標離場後鍵不會再被查到；定期掃掉，免得只增不減。
    function sweepHits() {
      if (clock < nextHitSweep) return;
      nextHitSweep = clock + 2;
      for (var key in hitLive) if (!pruneHits(hitLive[key])) delete hitLive[key];
      for (var lk in hitLast) if (clock - hitLast[lk] > SHED.hitGapMax) delete hitLast[lk];   // 比最大間隔還舊的，限頻永遠用不到
    }
    // 吃緊時新播出的命中特效少發粒子；回傳要併進 play 參數的 density（不需要縮就回 undefined）。
    function hitDensity() {
      var q = governor.quality();
      return q < 1 ? q : undefined;
    }
    /* 吃緊時飛行子彈的拖尾密度（箭身、軌跡不動，只是煙霧與星點發得少）；不吃緊回 undefined＝
       不帶 density 參數，與沒有這個功能時逐位元相同。 */
    function trailDensity() {
      var depth = shedDepth();
      return depth > 0 ? 1 - (1 - SHED.trailMin) * depth : undefined;
    }
    function curveTuning(id) { return {curveAngle:tuning(id,'curveAngle'),curveHandle:tuning(id,'curveHandle')}; }
    function fraction(age, duration) { return duration > 0 ? Math.max(0,Math.min(1,age/duration)) : 1; }
    function isRockOrbitPreset(id) {
      return id === 'aura-earth-reversal' || /^aura-rockarmor-stone(?:-08|-09|-10)?$/.test(id);
    }
    function registerPresets(list) {
      (list || []).forEach(function(p) { if(p && p.id) presetDefinitions[p.id]=p; });
      list = (list || []).map(function(p) {
        // 預設繼承岩甲；作者可關閉繼承或指定符文／光暈配色。
        var rock = presetDefinitions['aura-rockarmor-stone'];
        if(p && p.id==='aura-earth-reversal' && rock && tuning(p.id,'inheritGeometry')){
          var blue=JSON.parse(JSON.stringify(rock));blue.id=p.id;blue.playback=p.playback;
          blue.layers.forEach(function(l){
            if(/^stone-\d+-rune$/.test(l.id))l.tint=tuning(p.id,'runeTint');
            if(/^stone-\d+-glow$/.test(l.id))l.tint=tuning(p.id,'glowTint');
          });
          return blue;
        }
        var source = presetDefinitions['slash-wind-crescent'];
        if(!p || p.id!=='burst-vacuum-shockwave' || !source || !tuning(p.id,'inheritGeometry')) return p;
        var derived=JSON.parse(JSON.stringify(p));
        derived.sizing=JSON.parse(JSON.stringify(source.sizing));
        derived.layers.forEach(function(l) {
          var src=source.layers.find(function(a){return 'shock-'+a.id===l.id;});
          if(!src)return;
          ['position','scale','anchor','rotation'].forEach(function(key){
            if(src[key]!==undefined)l[key]=JSON.parse(JSON.stringify(src[key]));else delete l[key];
          });
          l.startScale=1;
        });
        return derived;
      });
      (list || []).forEach(function (p) {
        if (!p || !p.id || known[p.id]) return;
        // Adapter 的續播／timeScale 也必須使用 Core 播放的同一份派生時長。
        // 非法原始資料留給 registerPreset 報錯，不先修成看似合法的資料。
        if (Core.validatePreset(p).ok) {
          p = JSON.parse(JSON.stringify(p));
          Core.syncPresetDuration(p);
        }
        planePresets[p.id] = p.layers.some(function (l) { return !!l.projection; });
        var planeLayer = p.layers.find(function (l) { return !!l.projection; });
        planeAngles[p.id] = planeLayer ? num(planeLayer.projection.rotation, 0) : 0;
        if (planePresets[p.id] && tuning(p.id,'sceneProjection') && isNum(o.groundScale) && o.groundScale > 0 && o.groundScale <= 1) {
          p = JSON.parse(JSON.stringify(p));
          p.layers.forEach(function (l) { if (l.projection) l.projection.y = groundScale; });
        }
        if (p.sizing) resolveSizing(p.sizing); // 載入即驗證，錯誤不可靜默變成 NaN
        if (p.id === 'en-poison-cross' && p.layers.some(function(l) { return l.id === 'flow-0' || l.id === 'flow-0-0'; })) {
          // 同一份表定 Preset 的四臂，事件各自驅動長度與寬度；不產生額外素材來源。
          for (var arm = 0; arm < 4; arm++) {
            var part = JSON.parse(JSON.stringify(p));
            part.id += '-arm-' + arm;
            part.layers = part.layers.filter(function(l) { return l.id === 'flow-' + arm || l.id.indexOf('flow-' + arm + '-') === 0; });
            var tiled = part.layers.some(function(l) { return l.revealXOverLife !== undefined; });
            part.layers.forEach(function(l) {
              var angle=arm*Math.PI/2;
              l.position = tiled ? {x:l.position.x*Math.cos(angle)+l.position.y*Math.sin(angle),y:0} : {x:0,y:0}; l.rotation = 0;
              delete l.offsetXOverLife; delete l.offsetYOverLife; delete l.scaleXOverLife;
            });
            // 圖集單格尺寸乘上作者縮放，保持編輯器與遊戲共用素材尺度。
            var layer = part.layers[0];
            if (!layer) continue;
            var sourceHeight = 128 * layer.scale.y;
            var sourceWidth = tiled ? p.sizing.authored.radius + sourceHeight : 512 * layer.scale.x;
            if(tiled) {
              poisonGrowthEnds[part.id] = Math.max.apply(null,part.layers.map(function(l) {return l.revealXOverLife[1][0];}));
              poisonTilePresets[part.id] = {preset:part,length:p.sizing.authored.radius,radius:sourceHeight/2};
            }
            part.sizing = {shape:'rectangle',authored:{width:sourceWidth,height:sourceHeight}};
            registerPresets([part]);
          }
        }
        rtFx.registerPreset(p);
        rtZone.registerPreset(p);
        if (rtAir !== rtFx) rtAir.registerPreset(p);
        if (rtEnemyAir !== rtAir) rtEnemyAir.registerPreset(p);
        /* 整份都標了「不受畫面透視影響」的 preset 改走 billboard 層：只投影落點並等比縮放，
           完全不經過場景的透視網格（比場景層的就地補償更徹底，代價是繪製順序改用空中層那一套）。
           以前這裡寫死 pillar-earth，改成看圖層資料（2026-09-24 使用者要求的每層勾選）。 */
        billboardPresets[p.id] = allBillboard(p);
        // 雷幕事件也可將表定 attack 作為直立電柱；註冊不改變其他事件的路由。
        if (rtBillboard !== rtAir) rtBillboard.registerPreset(p);
        if (rtActorFront !== rtFx) rtActorFront.registerPreset(p);
        known[p.id] = true;
        presetSizes[p.id] = p.sizing || null;
        presetDurations[p.id] = p.duration;
        // 同一份落地Preset的坑痕走地板層，爆炸保留自己的時間軸與命中併發壽命。
        var craterLayers = p.layers.filter(function(l) { return l.id.indexOf('impact-ground-') === 0; });
        if (craterLayers.length && !/-impact-(?:ground|burst)$/.test(p.id)) {
          var floor = JSON.parse(JSON.stringify(p)), burst = JSON.parse(JSON.stringify(p));
          floor.id += '-impact-ground'; floor.layers = craterLayers;
          burst.id += '-impact-burst'; burst.layers = burst.layers.filter(function(l) { return l.id.indexOf('impact-ground-') !== 0; });
          /* 變形（deformation）點名的是原本那份的圖層；拆成兩份後各自只剩一部分，
             點到不在自己這份的圖層會被 Core 判成不合法，整個 boot 失敗＝全場退回舊畫法
             （2026-10-22：使用者在 hit-thunderfall-impact 加了 ground-fork 變形後發生）。
             所以每份只留自己有的圖層，一個都沒有就整段拿掉。 */
          [floor, burst].forEach(function (part) {
            if (!part.deformation || !Array.isArray(part.deformation.layers)) return;
            var ids = part.layers.map(function (l) { return l && l.id; });
            part.deformation.layers = part.deformation.layers.filter(function (id) { return ids.indexOf(id) >= 0; });
            if (!part.deformation.layers.length) delete part.deformation;
          });
          floor.duration = Core.derivePresetDuration(floor);
          if (burst.layers.length) burst.duration = Core.derivePresetDuration(burst);
          impactGroundParts[p.id] = { ground: floor.id, burst: burst.layers.length ? burst.id : null };
          registerPresets(burst.layers.length ? [floor, burst] : [floor]);
        }
        // 每份 Preset 都保存自己的製作幾何；是否追蹤由播放事件決定。
        var front = p.layers.find(function(l) { return l.id === 'travelling-electric-front'; });
        trackedBeamWidths[p.id] = front ? 256 * num(front.scale && front.scale.x, 1) * num(front.scaleOverLife, 1) : num(p.sizing && p.sizing.authored && p.sizing.authored.width, NOMINAL_BEAM);
        // 既有圖集第 11 格前端抵達右緣；播放速度需對齊事件的抵達秒數。
        trackedBeamArrivalTimes[p.id] = front && front.sheet ? 11 / num(front.sheet.fps, 60) : p.duration;
        // Two synchronized passes share textures; each stone switches sides at the orbit midline.
        if (isRockOrbitPreset(p.id) && p.layers.some(function(l) { return /^stone-\d+-plate$/.test(l.id); })) {
          ['back','front'].forEach(function(half) {
            var part=JSON.parse(JSON.stringify(p));part.id+='-'+half;
            if(half==='front')part.layers=part.layers.filter(function(l){return /^stone-\d+-/.test(l.id);});
            part.layers.forEach(function(l) {
              var curve=l.offsetYOverLife;
              if(!/^stone-\d+-/.test(l.id))return;
              if(!curve || curve.length<2){l.alpha=half==='front'?l.alpha:0;return;}
              var points=[0,1];
              for(var i=1;i<curve.length;i++){
                var a=curve[i-1],b=curve[i];
                if(a[1]*b[1]<0){var t=a[0]+(b[0]-a[0])*(-a[1])/(b[1]-a[1]);points.push(Math.max(0,t-0.000001),Math.min(1,t+0.000001));}
              }
              // Include endpoint-adjacent samples when a stone starts on the midline.
              points.push(.000001,.999999);points.sort(function(a,b){return a-b;});
              l.alphaOverLife=points.map(function(t){var y=curve[curve.length-1][1];for(var j=1;j<curve.length;j++)if(t<=curve[j][0]){var a=curve[j-1],b=curve[j];y=a[1]+(b[1]-a[1])*(t-a[0])/(b[0]-a[0]);break;}return [t,((y>=0)===(half==='front'))?1:0];});
            });registerPresets([part]);
          });
        }
        if (isRockOrbitPreset(p.id) && p.layers.some(function(l) { return l.id === 'orbiting-stone-plates-front'; })) {
          ['back', 'front'].forEach(function(half) {
            var part = JSON.parse(JSON.stringify(p)); part.id += '-' + half;
            part.layers = part.layers.filter(function(l) { return (l.id === 'orbiting-stone-plates-front') === (half === 'front'); });
            registerPresets([part]);
          });
        }
        // 水牢地板與透明罩子分層，兩份共用範圍與位置。
        if (p.id === 'field-water-prison-dome') {
          ['back', 'front'].forEach(function(half) {
            var part = JSON.parse(JSON.stringify(p)); part.id += '-' + half;
            part.layers = part.layers.filter(function(l) { return (l.id === 'dome-shell') === (half === 'front'); });
            registerPresets([part]);
          });
        }
        // 火牆在編輯器是三柱合成；遊戲中各柱保持直立，只沿判定軸排列底部。
        if (p.id === 'ground-firewall' && p.layers.some(function (l) { return l.id.indexOf('column-0-') === 0; })) {
          for (var column = 0; column < 3; column++) {
            var prefix = 'column-' + column + '-';
            var part = JSON.parse(JSON.stringify(p));
            part.id = p.id + '-column-' + column;
            part.layers = part.layers.filter(function (l) { return l.id.indexOf(prefix) === 0; });
            var columnWidth = p.sizing.authored.width / 3;
            part.layers.forEach(function (l) { l.position.x -= (column - 1) * columnWidth * tuning(p.id,'wallSourceSpacing'); });
            part.sizing = { shape: 'custom', widthM: 6, heightM: 12, authored: { width: columnWidth, height: p.sizing.authored.height, radius: columnWidth / 2 } };
            registerPresets([part]);
          }
        }
      });
    }

    function has(id) { return !!(id && known[id]); }
    function sizeOf(id, actual) {
      var unit = typeof bfMeterPx === 'function' ? bfMeterPx(1) : 10;
      return resolveSizing(presetSizes[id], actual, unit);
    }
    function defaultSize(id, scale) {
      var p = sizeOf(id) || { scaleX: 1, scaleY: 1 };
      p.scaleX *= num(scale, 1); p.scaleY *= num(scale, 1);
      return p;
    }

    // 彈體與落點提示共用同一份事件尺寸；Preset本體座標不包含外暈／拖尾。
    function projectileDimensions(presetId, spec) {
      var dimensions = num(spec.bodyLength, 0) > 0 && num(spec.lineWidth, 0) > 0
        ? sizeOf(presetId, { w: spec.bodyLength, h: spec.lineWidth }) : null;
      if (!dimensions && num(spec.lineWidth, 0) > 0 && presetSizes[presetId] && presetSizes[presetId].shape === 'projectile-circle') {
        dimensions = sizeOf(presetId, { r: spec.lineWidth / 2 });
      }
      return dimensions;
    }
    function rainBodyRadius(spec) {
      var id = spec.vfx && spec.vfx.projectile, sizing = presetSizes[id];
      if (!sizing) return 0;
      var authored = sizing.authored || {};
      var dimensions = projectileDimensions(id, spec) || defaultSize(id, num(spec.sizeMult, 1) > 0 ? num(spec.sizeMult, 1) : 1);
      return Math.max((authored.width || authored.radius * 2) * dimensions.scaleX,
        (authored.height || authored.radius * 2) * dimensions.scaleY) * profile.skyScale / 2;
    }

    /* 把表面的尺寸係數乘進 transform 參數。沒給任何縮放時視為 1，
       這樣「角色身上」那類不帶 scale 的呼叫在高塔也會整組縮。 */
    function sized(params, k) {
      var mult = num(k, profile.scale);
      if (mult === 1) return params;
      var out = {};
      for (var key in params) out[key] = params[key];
      var hasAxis = out.scaleX !== undefined || out.scaleY !== undefined;
      if (out.scale !== undefined) out.scale *= mult;
      if (out.scaleX !== undefined) out.scaleX *= mult;
      if (out.scaleY !== undefined) out.scaleY *= mult;
      if (out.scale === undefined && !hasAxis) out.scale = mult;
      return out;
    }

    /* ---- 播放：把 Core 的 handle 連同它屬於哪個 runtime 一起記住 ----
       Core 超出 budget 時 play() 回 null（寧可少一個特效也不掉幀）。
       ⚠️ 這一種 null 與「沒有這份 preset」是兩回事，必須分得出來：
       沒有 preset ＝ 本來就該退回舊畫法；超出 budget ＝ 這一幀畫不下，
       退回舊畫法只會讓同一次齊射裡有幾道是 Preset、有幾道是舊鐮刀
       （2026-09-06 實機回報）。少一道遠比多一種畫風不顯眼，所以超預算時整則丟掉。
       budgetDrops 就是給 tryPlay 分辨這兩者用的。 */
    var budgetDrops = 0;
    function planeParams(presetId, params) {
      if (!planePresets[presetId] || params.rotation === undefined) return params;
      return Object.assign({}, params, { projectionRotation: params.rotation, rotation: 0 });
    }
    function play(rt, presetId, params, mult) {
      if (impactGroundParts[presetId]) {
        var impact = impactGroundParts[presetId];
        var bed = play(rtZone, impact.ground, params, mult);
        var blast = impact.burst ? play(rt, impact.burst, params, mult) : null;
        return bed || blast ? { parts: [bed, blast].filter(Boolean) } : null;
      }
      if (presetId === 'field-water-prison-dome' && has(presetId + '-front')) {
        var floor = play(rtZone, presetId + '-back', rockDepthParams(params, -1), mult);
        var shell = play(rtBillboard, presetId + '-front', rockDepthParams(params, 1), mult);
        if (!floor || !shell) { stopRef(floor); stopRef(shell); return null; }
        return { parts: [floor, shell] };
      }
      if (isRockOrbitPreset(presetId) && tuning(presetId,'splitRockDepth') && has(presetId + '-front')) {
        // 前後石碑各自有透明度曲線；兩份必須跨在角色的畫面 Y 兩側，
        // 否則共用同一個 sortY 時會依加入順序一起蓋到角色上。
        var back = play(rtZone, presetId + '-back', rockDepthParams(params, -1), mult);
        var front = play(rtActorFront, presetId + '-front', rockDepthParams(params, 1), mult);
        if (!back || !front) { stopRef(back); stopRef(front); return null; }
        return { parts: [back, front] };
      }
      if (!has(presetId)) { counters.missing++; return null; }
      var handle = rt.play(presetId, planeParams(presetId, sized(params || {}, mult)));
      if (handle === null || handle === undefined) { budgetDrops++; return null; }
      counters.played++;
      var ref = { rt: rt, handle: handle, presetId: presetId };
      if (chainTargets) chainEffects.push({ref:ref, targets:chainTargets});
      return ref;
    }
    function rockDepthParams(params, side) {
      var actorY = params.depthY === undefined ? params.position.y : params.depthY;
      return Object.assign({}, params, { depthY: actorY + side * 0.01 });
    }
    function stopRef(ref) {
      if (!ref) return;
      if (ref.parts) { ref.parts.forEach(stopRef); return; }
      ref.rt.stop(ref.handle);
    }
    function finishRef(ref, options) {
      if (!ref) return;
      if (ref.parts) { ref.parts.forEach(function(part) { finishRef(part, options); }); return; }
      if (ref.rt.finish) ref.rt.finish(ref.handle, options); else ref.rt.stop(ref.handle);
    }
    /* setTransform 也要走同一條縮放，否則逐幀更新會把 play 時乘上的係數洗掉。 */
    function moveRef(ref, params, mult) {
      if (ref.parts) { var alive = ref.parts.map(function(part, i) { return moveRef(part, rockDepthParams(params, i === 0 ? -1 : 1), mult); }); return alive.every(Boolean); }
      return ref.rt.setTransform(ref.handle, planeParams(ref.presetId, sized(params, mult)));
    }

    /* ---- 幾何 ---- */
    function planeArea(area, presetId) {
      if (!planePresets[presetId] || !area || area._planeW === undefined && area._planeA === undefined) return area;
      var out = Object.assign({}, area);
      if (isNum(area._planeW)) out.w = area._planeW;
      if (isNum(area._planeA)) out.a = area._planeA;
      return out;
    }
    function areaCentre(area) {
      return { x: num(area.x, 0), y: num(area.y, 0) };
    }
    /* 場域／範圍的縮放：圓形吃半徑，矩形吃長寬，兩者的名目尺寸不同。 */
    function areaScaleParams(area, presetId) {
      area = planeArea(area, presetId);
      var resolved = sizeOf(presetId, area);
      if (resolved) { resolved.rotation = num(area.a, planeAngles[presetId] || 0); return resolved; }
      var w = num(area.w, 0), h = num(area.h, 0);
      if (w > 0 && h > 0) {
        return { scaleX: w / NOMINAL_RECT_W, scaleY: h / NOMINAL_RECT_H, rotation: num(area.a, 0) };
      }
      var r = num(area.r, 0);
      if (r > 0) return { scale: r / NOMINAL_RADIUS, rotation: num(area.a, 0) };
      return { scale: 1, rotation: 0 };
    }

    /* ---- 主要角色的四種擺法 ---- */

    /* 作者的正右方（+X）為朝前；事件角優先，沒有才取攻擊者到目標的方向。
       地面層用判定平面角，由 Core 最後投影一次；直立層用畫面角。 */
    function attackFacing(spec, presetId, targetId) {
      // 敵身爆發與垂直落雷保留作者方向；不套用近戰的正右方面敵基準。
      if (spec.variant === 'gale-burst' || spec.variant === 'gale-moon' || spec.variant === 'gale-chidori' ||
          spec.variant === 'thunder-strike' || spec.variant === 'rock-pillar' ||
          spec.variant === 'starfall-burst' || spec.variant === 'starfall-impact') return 0;
      if (planePresets[presetId] && isNum(spec._planeAngle)) return spec._planeAngle;
      if (isNum(spec.angle)) return spec.angle;
      var from = spec.sourceId ? footOf(spec.sourceId)
        : ctx.footOf ? footOf('pv-float') : ctx.playerPos();
      var area = spec.area;
      if (!spec.sourceId && area && isNum(area.sourceX) && isNum(area.sourceY))
        from = {x:area.sourceX, y:area.sourceY};
      var id = targetId || (spec.targets && spec.targets[0]);
      var to = id ? footOf(id) : area ? areaCentre(area) : from;
      return Math.atan2((to.y-from.y)/(planePresets[presetId] ? groundScale : 1), to.x-from.x);
    }

    /* 目標身上（受擊、詛咒、單體攻擊本體）。
       帶 sourceId 時（敵方近戰）把畫面轉向「攻擊者 → 目標」，爪痕才會朝著被打的人。 */
    function playOnTargets(rt, presetId, spec, scale, delaySec, authoredSize, hitClass, aimAttack) {
      if (aimAttack && Number(spec.sizeMult) > 0) scale = Number(spec.sizeMult);
      var ids = Array.isArray(spec.targets) ? spec.targets.slice(0, 8) : [];
      if (!ids.length) return false;
      var any = false;
      var baseScale = scale;
      for (var i = 0; i < ids.length; i++) {
        scale = hitClass ? baseScale * bodyScaleOf(ids[i]) : baseScale;
        // 復活光柱與落雷的 Preset 原點在地板；身體中心會讓命中光圈懸在怪物腰部。
        var groundFoot = (spec.variant === 'pillar' &&
          (presetId === 'pillar-light' || presetId === 'pillar-earth')) ||
          spec.variant === 'thunder-strike' || spec.variant === 'thunder-impact' ||
          spec.variant === 'heaven-tribulation-strike' || spec.variant === 'heaven-tribulation-impact' ||
          spec.variant === 'invasion-affliction';
        if (delaySec > 0) {
          pending.push({ at: clock + delaySec, rt: rt, presetId: presetId, targetId: ids[i], scale: scale,
            authoredSize: authoredSize, groundFoot: groundFoot, chainTargets: chainTargets, hitClass: !!hitClass,
            rotation: aimAttack ? attackFacing(spec,presetId,ids[i]) : undefined, facingBeforeOuterScale: !!aimAttack });
          any = true;
          continue;
        }
        /* 命中類：同一目標的相同爆點已經夠多就不再疊。要回報「已處理」——回 false 會讓
           顯示層退回舊畫法，同一次齊射裡就會混出兩種畫風（同 budgetDrops 的道理）。 */
        if (hitClass && !hitAllowed(presetId, ids[i])) { counters.capped++; any = true; continue; }
        var p = groundFoot ? footOf(ids[i]) : ctx.posOf(ids[i]);
        // 單體攻擊沒有判定尺寸，保留作者尺寸，不套米制正規化或場景特效倍率。
        var params = authoredSize ? { scaleX: scale, scaleY: scale } : defaultSize(presetId, scale);
        params.position = p;
        params.depthY = footOf(ids[i]).y;
        if (spec.variant === 'pillar' && presetId === 'pillar-light' && num(spec.dur, 0) > 0) {
          params.timeScale = presetDurations[presetId] / spec.dur;
        }
        if (aimAttack) { params.rotation = attackFacing(spec,presetId,ids[i]); params.facingBeforeOuterScale = true; }
        else if (spec.sourceId) {
          var src = ctx.posOf(spec.sourceId);
          params.rotation = Math.atan2(p.y - src.y, p.x - src.x);
        }
        if (hitClass) { var hd = hitDensity(); if (hd) { params.density = hd; counters.thinned++; } }
        if (play(rt, presetId, params, authoredSize ? 1 : undefined)) {
          any = true;
          if (hitClass) noteHit(presetId, ids[i]);
        }
      }
      return any;
    }

    /* 攻擊本體要不要等：帶 travelMs 的近戰／斬擊事件，畫面應該和傷害數字同時到。 */
    function hitDelayFor(spec) {
      return travelSecAt(spec, 0);
    }

    function playThunderstrike(rt, presetId, spec) {
      if (spec.variant === 'heaven-tribulation-strike' && spec.area) {
        return !!play(rt, presetId, Object.assign(defaultSize(presetId, 1), { position: areaCentre(spec.area) }));
      }
      var ids = Array.isArray(spec.targets) ? spec.targets : [];
      // Worker 以零表示未指定倍率；普通落雷與免費重施都應維持原尺寸。
      var sizeMult = Number(spec.sizeMult) > 0 ? Number(spec.sizeMult) : 1;
      ids.forEach(function (id) {
        if (ctx.chainPoint && !ctx.chainPoint(id)) return;
        var ref = play(rt, presetId, Object.assign(defaultSize(presetId, sizeMult), { position: footOf(id) }));
        if (ref) follows.push({ ref: ref, key: id, until: clock + presetDurations[presetId], requireVisible: true });
      });
      return true;
    }

    /* 範圍中心（爆發、場域一次性） */
    function playOnArea(rt, presetId, spec, aimAttack) {
      if (!spec.area) return false;
      var params = areaScaleParams(spec.area, presetId);
      params.position = areaCentre(spec.area);
      if (aimAttack && !isNum(spec.area.a)) { params.rotation = attackFacing(spec,presetId); params.facingBeforeOuterScale = true; }
      // Worker 以 0 表示未指定倍率；不能把原尺寸的範圍攻擊縮到消失。
      var sizeMult = aimAttack && Number(spec.sizeMult) > 0 ? Number(spec.sizeMult) : 1;
      if (spec.variant === 'meteor-crater' && spec.dur > 0) {
        params.timeScale = presetDurations[presetId] / spec.dur;
      }
      return !!play(rt, presetId, params, profile.areaScale * sizeMult);
    }

    /* 帶 angle 的方向型攻擊（突刺光槍、齊射的風刃）：從施法者身上沿該方位拉出去。
       方位是模擬層算好的（路徑上可能一個敵人都沒有，不能從 targets 反推），
       長寬同樣沿用事件帶來的 lineLength／lineWidth，不自己另外挑一組。 */
    function playDirectional(rt, presetId, spec) {
      var len = num(spec.lineLength, 0);
      if (!(len > 0)) return false;
      var width = num(spec.lineWidth, 0);
      var from = spec.sourceId ? ctx.posOf(spec.sourceId) : ctx.playerPos();
      var thrust = /^thrust(?:-|$)/.test(spec.variant || '');
      var lanes = thrust && Array.isArray(spec.laneOffsets) && spec.laneOffsets.length
        ? spec.laneOffsets.slice(0, 3) : [0];
      var dirs = thrust ? Math.max(1, Math.min(8, Math.floor(num(spec.directionCount, 1)))) : 1;
      var laneWidth = width / lanes.length;
      var body = thrust ? num(spec.bodyLength, laneWidth > 0 ? laneWidth * 4 : 120) : len;
      var shape = sizeOf(presetId, { w: body, h: thrust ? laneWidth * 2 : laneWidth }) || {
        scaleX: len / NOMINAL_LANCE, scaleY: width > 0 ? width / NOMINAL_LANCE_W : 1 };
      var any = false;
      for (var d = 0; d < dirs; d++) {
        var angle = num(spec.angle, 0) + d * Math.PI * 2 / dirs;
        for (var l = 0; l < lanes.length; l++) {
          var offset = num(lanes[l], 0);
          shape.position = { x: from.x - Math.sin(angle) * offset, y: from.y + Math.cos(angle) * offset };
          shape.rotation = angle;
          if (thrust) {
            var travel = Math.max(0.05, travelSecAt(spec, 0) || len / 480);
            var origin = { x: shape.position.x, y: shape.position.y };
            var dimensions = { scaleX: shape.scaleX, scaleY: shape.scaleY };
            var ref = play(rtAir, presetId, Object.assign({}, shape, {
              scaleX: 0, timeScale: presetDurations[presetId] / (travel + tuning(presetId,'projectileTail'))
            }));
            if (ref) {
              projectiles.push({ref:ref,from:origin,to:{x:origin.x+Math.cos(angle)*len,y:origin.y+Math.sin(angle)*len},
                t:0,dur:travel,facing:angle,enterAngle:NaN,mult:profile.scale,dimensions:dimensions,
                thrustBody:body,thrustLength:len});
              any = true;
            }
          } else if (play(rt, presetId, shape)) any = true;
        }
      }
      return any;
    }

    // 迴旋斬：同一半月本體，近戰原地掃過；飛行版本只改位置。
    function playCleave(rt, presetId, spec) {
      if (spec.variant === 'cleave-ring' && spec.area) {
        var ringSize = sizeOf(presetId, {r:spec.area.r}) || defaultSize(presetId,1);
        var duration = Math.max(0.05,travelSecAt(spec,0) || num(spec.dur,0.42));
        return !!play(rt,presetId,Object.assign({position:areaCentre(spec.area),
          rotation:attackFacing(spec,presetId),
          facingBeforeOuterScale:true,
          timeScale:presetDurations[presetId]/duration},ringSize));
      }
      var origin = ctx.playerPos();
      var target = spec.targets && spec.targets.length ? ctx.posOf(spec.targets[0]) : origin;
      var angle = typeof spec.angle === 'number' && isFinite(spec.angle) ? spec.angle : Math.atan2(target.y-origin.y,target.x-origin.x);
      var dirs = /cleave-cross/.test(spec.variant || '') ? 4 : 1;
      var dimensions = defaultSize(presetId, num(spec.rangeScale, 1));
      var any = false;
      for (var d = 0; d < dirs; d++) {
        var facing = angle + d * Math.PI / 2;
        var len = spec.directionRanges && spec.directionRanges[d] > 0 ? spec.directionRanges[d] : num(spec.lineLength, 0);
        var flight = !!spec.projectile && len > 0;
        var travel = Math.max(0.05, len / 240);
        var ref = play(flight ? rtAir : rt, presetId, Object.assign({position:origin,rotation:facing,
          timeScale:flight ? presetDurations[presetId] / (travel + tuning(presetId,'projectileTail')) : 1}, dimensions));
        if (!ref) continue;
        any = true;
        if (flight) projectiles.push({ref:ref,from:{x:origin.x,y:origin.y},
          to:{x:origin.x+Math.cos(facing)*len,y:origin.y+Math.sin(facing)*len},
          t:0,dur:travel,facing:facing,enterAngle:NaN,mult:profile.scale,dimensions:dimensions});
      }
      return any;
    }

    /* 從玩家（或起點）沿方向拉長到目標：光束與連鎖段 */
    function playBeam(rt, presetId, spec) {
      // 飛行／回收屬於事件語意，複製或換色後的新 Preset 名稱也必須走同一路徑。
      var tracked = spec.fxKind === 'chain';
      var ids = Array.isArray(spec.targets) ? spec.targets : [];
      var reflection = spec.variant === 'earth-reflect';
      if (reflection && ids.length > 1) {
        var any = false;
        ids.forEach(function(id) { any = playBeam(rt,presetId,Object.assign({},spec,{targets:[id]})) || any; });
        return any;
      }
      var reflectionSource = spec.sourceId || 'pv-float';
      var reflectionKey = reflection ? reflectionSource + '|' + ids[0] + '|' + presetId : null;
      if (reflection) {
        if (!chainTargetsAlive([reflectionSource,ids[0]])) return true;
        for (var rb = 0; rb < trackingBeams.length; rb++) {
          var previous = trackingBeams[rb];
          if (previous.reflectionKey === reflectionKey && previous.expiresAt > clock &&
              previous.ref.rt.timeOf(previous.ref.handle) !== null) return true;
        }
      }
      var from = ids.length >= 2 ? ctx.posOf(ids[0])
        : (spec.sourceId ? ctx.posOf(spec.sourceId) : ctx.playerPos());
      var toId = ids.length >= 2 ? ids[1] : ids[0];
      if (!toId) return false;
      /* 吃緊時連鎖電弧同時存活數上限：天地雷鎖陣滿場連鎖時每秒約 800 道、同屏 300 道，
         每道 3 張網格每幀重算（實測佔幀成本約一半）。密度 1 不介入；被擋下的算「已處理」，
         命中閃光與傷害數字照常，只是少畫幾道中間的電弧。 */
      if (tracked && shedDepth() > 0 && trackingBeams.length >= Math.max(1, Math.round(SHED.beamLiveBase * governor.quality()))) {
        counters.throttled++;
        return true;
      }
      var to = ctx.posOf(toId);
      if (tracked && ctx.chainPoint) {
        from = ctx.chainPoint(ids.length >= 2 ? ids[0] : (spec.sourceId || 'pv-float'));
        to = ctx.chainPoint(toId);
        if (!from && spec.area && isNum(spec.area.sourceX)) from = {x:spec.area.sourceX,y:spec.area.sourceY};
        if (!to && spec.area && isNum(spec.area.x)) to = {x:spec.area.x,y:spec.area.y};
        // 端點已離場時消費事件，不能退回 legacy 的備用位置。
        if (!from || !to) return true;
      }
      // 追蹤事件的權威發射點也涵蓋敵人回程及途中改追，不能退回玩家槍口。
      if(tracked && spec.area && spec.area.homingSpeed>0 && isNum(spec.area.sourceX) && isNum(spec.area.sourceY))
        from={x:spec.area.sourceX,y:spec.area.sourceY};
      var dx = to.x - from.x, dy = to.y - from.y;
      var dist = Math.sqrt(dx * dx + dy * dy);
      if (!(dist > 0)) dist = 1;
      var travel = tracked ? travelSecAt(spec, ids.length >= 2 ? 1 : 0) : 0;
      // 有權威飛行時間時，保留長電弧與 Preset 原厚度，本體由 A 平移到 B。
      // 舊事件沒有 travelMs 才維持全長連線，避免推測另一個命中時刻。
      var authoredLength = tuning(presetId,'chainLengthM') > 0
        ? tuning(presetId,'chainLengthM') * (typeof bfMeterPx==='function'?bfMeterPx(1):10) : num(spec.lineLength, 0);
      var body = travel > 0 ? (authoredLength > 0 ? authoredLength : 180) * dist / Math.max(1,Math.hypot(dx,dy/groundScale)) : dist;
      var width = tracked ? trackedBeamWidths[presetId] || NOMINAL_BEAM : NOMINAL_BEAM;
      var chaseSpeed=tracked && spec.area && num(spec.area.homingSpeed,0);
      var ref = play(rt, presetId, {
        position: travel > 0 ? {x:from.x-dx*body/dist,y:from.y-dy*body/dist} : from,
        rotation: Math.atan2(dy, dx),
        loop: chaseSpeed > 0,
        timeScale: chaseSpeed > 0 ? 1 : travel > 0 ? (trackedBeamArrivalTimes[presetId] || travel) / (travel*(1+body/dist)+.02) : 1,
        clipX: travel > 0 ? {min:width,max:width} : null,
        scaleX: body / width,
        // 飛行本體等比縮放，包含貼圖內建折線；只壓X會把彎曲角度放大。
        scaleY: tracked && travel > 0 ? body / width : tracked ? profile.scale : 1
      }, tracked ? 1 : undefined);
      if (ref && tracked) {
        trackingBeams.push({ ref: ref, fromId: ids.length >= 2 ? ids[0] : spec.sourceId, toId: toId, width: width, body:body, worldBody:authoredLength>0?authoredLength:180,
          reflectionKey:reflectionKey, reflectionSource:reflectionSource, expiresAt:reflection ? clock + presetDurations[presetId] : Infinity,
          chaseSpeed:chaseSpeed, position:{x:from.x,y:from.y/groundScale}, previousTarget:{x:to.x,y:to.y/groundScale}, travelled:0, drain:0, heading:Math.atan2(dy,dx),
          speed:dist/Math.max(.001,travel), chainId:spec.area && spec.area.chainId, travel: travel, startedAt: clock, from: {x:from.x,y:from.y}, to: {x:to.x,y:to.y} });
      }
      return !!ref;
    }

    /* 飛行物：逐幀 setTransform 從起點移到目標，朝飛行方向旋轉 */
    function playProjectile(rt, presetId, spec) {
      rt = billboardPresets[presetId] || thunderOrbBodyEvent(spec) ? rtBillboard
        : spec.cat === 'enemy' && spec.fxKind === 'enemy-attack' ? rtEnemyAir : rtAir;
      var ids = Array.isArray(spec.targets) ? spec.targets : [];
      /* 天降永遠不是連鎖段。少了後半這個條件，一顆同時打到兩個以上敵人的
         隕石會被當成雷鏈：起點取 ids[0] 的位置、終點取 ids[1]，於是
         「從天而降」變成「在兩個敵人之間橫著飛過去」，而且尺寸還是天降的
         放大倍率——畫面上是一團巨大的火球從旁邊滑過，看起來像特效不見了。
         地爆天星（打全場，targets 是所有敵人）必然踩到這一條。 */
      var directionFlight = isNum(spec.angle) && num(spec.lineLength,0)>0 && !spec.sourceId && spec.fxKind!=='chain' && spec.fxKind!=='rain';
      var chained = ids.length >= 2 && spec.fxKind !== 'rain' && !directionFlight;
      var toId = chained ? ids[1] : ids[0];
      /* 方向型飛行物（風刃、貫穿冰箭、火神星環）：模擬層說的是「朝這個方位飛這麼遠」，
         路徑上可能一個敵人都沒有（四方向齊射就是這樣），所以
           ① 不能從 targets 反推航向——那會讓刀鋒轉去追人，與判定的直線路徑分家
           ② 更不能因為沒有目標就整則退回舊畫法
         ②正是「同一個技能同時出現新舊兩種畫面」的成因：有敵人在路徑上的那幾把走
         Preset、沒有的那幾把走舊畫法。方位與刀身長度是模擬層的表定值（AI_RULES 8.3），
         直接照用。連鎖段與敵方出手另有各自的起點規則，不套這條。 */
      var directed = directionFlight && !chained;
      // 共用明確起點／終點的飛行定位，來源死亡也不回退成由玩家發射。
      var knifeFlight = spec.area && (spec.area.knifeFlight === true || spec.area.bloodFlight === true || spec.area.homingFlight === true);
      var fixedLanding = spec.area && spec.area.fixedLanding === true;
      if (!toId && !directed && !fixedLanding && !knifeFlight) return false;
      var travel = travelSecAt(spec, chained ? 1 : 0);
      var from, skyEntry = null;
      /* 起點：連鎖段從前一個目標、敵方出手從攻擊者（sourceId）、天降從落點正上方，
         其餘才是從玩家。敵方投射物若用玩家當起點，會變成「從自己身上飛向自己」。 */
      if (chained) from = ctx.posOf(ids[0]);
      else if (spec.sourceId) from = ctx.posOf(spec.sourceId);
      else if (spec.fxKind === 'rain') {
        /* 天降：從落點正上方 500px 落下（名目高度，與 bolt 家族同一組座標慣例）。
           換到別的版面時高度要跟著整體縮——柱子縮小了、出生點卻還在 500px 之外，
           會變成「先看到一段空白才落下來」。 */
        var landing = spec.area ? areaCentre(spec.area) : ctx.posOf(toId);
        from = { x: landing.x, y: landing.y - tuning(presetId,'fallHeight') * profile.skyScale };
        if (presetId === 'proj-meteor-inferno' || presetId === 'proj-thunderfall-sky') {
          // 正規化後「未指定角度」是 null，Number(null) 會變成 0，不能用 num。
          var fallAngle = typeof spec.angle === 'number' && isFinite(spec.angle) ? spec.angle : tuning(presetId,'fallAngle') * Math.PI / 180;
          from = { x: landing.x - Math.cos(fallAngle) * tuning(presetId,'fallHeight') * profile.skyScale,
            y: landing.y - Math.sin(fallAngle) * tuning(presetId,'fallHeight') * profile.skyScale };
        }
        // 依事件而非素材檔名：換色／複製Preset也保持相同的天空起點規則。
        if ((spec.variant === 'meteor' || spec.variant === 'thunder-fall') && ctx.skyEntryPoint &&
            !(spec.area && isNum(spec.area.sourceX) && isNum(spec.area.sourceY))) {
          skyEntry = ctx.skyEntryPoint();
          if (skyEntry && isNum(skyEntry.x) && isNum(skyEntry.y)) from = skyEntry;
          else skyEntry = null;
        }
      } else from = ctx.playerPos();
      var to = fixedLanding ? {x:spec.area.x,y:spec.area.y} : directed
        ? { x: from.x + Math.cos(spec.angle) * num(spec.lineLength, 0),
            y: from.y + Math.sin(spec.angle) * num(spec.lineLength, 0) }
        : ((travel > 0 && ctx.projectileTargetPoint)
          ? ctx.projectileTargetPoint(toId, travel) : ctx.posOf(toId));
      /* 連鎖段接上一段的航向：整條鏈因此是一條連續彎過去的線，
         而不是每個彈射點折一次角。第一段沒有上一段，enterAngle 留 NaN＝直線。 */
      if (fixedLanding) {
        // 天降只指定落點時沿 Preset 的出生高度落下；有明確來源座標的事件才覆寫起點。
        if(isNum(spec.area.sourceX)&&isNum(spec.area.sourceY))from={x:spec.area.sourceX,y:spec.area.sourceY};
        to={x:spec.area.x,y:spec.area.y};
      }
      if (knifeFlight) {
        from={x:spec.area.sourceX,y:spec.area.sourceY};
        to={x:spec.area.x,y:spec.area.y};
      }
      var knifeControl=knifeFlight && typeof spec.area.controlX==='number' && typeof spec.area.controlY==='number'
        ? {x:spec.area.controlX,y:spec.area.controlY} : null;
      var enterAngle = !knifeFlight && chained ? arrivalAngle(ids[0]) : NaN;
      var ctrl = knifeFlight ? knifeControl : curveControl(from, to, enterAngle, curveTuning(presetId));
      var arcHeight = Math.max(0,num(spec.arcM,0)) * (typeof bfMeterPx === 'function' ? bfMeterPx(1) : 10);
      if (arcHeight > 0) ctrl = {x:(from.x+to.x)/2,y:(from.y+to.y)/2-2*arcHeight};
      var mult = spec.fxKind === 'rain' ? profile.skyScale : profile.scale;
      var facing = isNum(spec.area && spec.area.startAngle) ? spec.area.startAngle : curveHeading(from, ctrl, to, 0);
      var dimensions = projectileDimensions(presetId, spec);
      // 敵方普攻與神聖光彈只表現飛行，不表達碰撞範圍；與編輯器共用製作尺寸。
      // 有權威彈體尺寸的事件仍沿用上面的幾何換算。
      var holyFlight = spec.variant === 'counter-holy-flight';
      var authoredProjectile = !dimensions && ((spec.fxKind === 'enemy-attack' && spec.variant === 'enemy-projectile') || holyFlight);
      if (authoredProjectile) mult = 1;
      dimensions = dimensions || (authoredProjectile ? { scaleX: 1, scaleY: 1 }
        : defaultSize(presetId, Number(spec.sizeMult) > 0 ? Number(spec.sizeMult) : 1));
      var flightOrbit = spec.area && spec.area.flightOrbit;
      if (flightOrbit) flightOrbit = Object.assign({}, flightOrbit, { origin: flightOrbit.origin || { x: from.x, y: from.y / groundScale } });
      var startPoint = flightOrbit ? orbitPoint(flightOrbit, 0) : null;
      var params = Object.assign({ position: startPoint ? {x:startPoint.x,y:startPoint.y*groundScale} : from, rotation: facing }, dimensions);
      params.motionFacing = !!skyEntry || /^wind-blade(?:-|$)/.test(spec.variant||'');
      if (flightOrbit) params.particleOrigin = {x:flightOrbit.origin.x,y:flightOrbit.origin.y*groundScale};
      // 飛行動畫壽命隨權威飛行時間伸縮，避免抵達之前先消失。
      if ((flightOrbit || presetId === 'proj-wind-crescent' || knifeFlight || holyFlight || (fixedLanding && spec.variant === 'fireball-small') || /^knife(?:-|$)/.test(spec.variant || '')) && travel > 0 && spec.variant !== 'elite-missile-flight') params.timeScale = presetDurations[presetId] / travel;
      // 敵方出手的彈體不降：那是玩家要看清楚的威脅。
      if (spec.fxKind !== 'enemy-attack') {
        var td = trailDensity();
        if (td !== undefined) { params.density = td; counters.trailThinned++; }
      }
      var ref = play(rt, presetId, params, mult);
      if (!ref) return false;
      projectiles.push({
        /* to 固定＝方向型（目標會動也不追）；targetId＝追著目標當下的座標走。 */
        flightOrbit: flightOrbit,
        ref: ref, from: from, targetId: toId, to: directed || fixedLanding ? to : null, t: 0,
        rainStartedAt: spec.variant === 'ice-rain' ? clock : null,
        homingSpeed:spec.area&&num(spec.area.homingSpeed,0),
        homingPosition:spec.area&&spec.area.homingSpeed>0?{x:from.x,y:from.y/groundScale}:null,
        previousTarget:spec.area&&spec.area.homingSpeed>0?{x:to.x,y:to.y/groundScale}:null,
        dur: travel > 0 ? travel : 0.001,
        mult: mult, enterAngle: enterAngle, facing: facing, arcHeight: arcHeight,
        holdSec: Math.max(0, num(spec.area && spec.area.holdSec, 0)),
        brake: !!(spec.area && spec.area.brake), holdAngle: spec.area && spec.area.holdAngle,
        dimensions: dimensions, knifeFlight: knifeFlight, knifeTail: spec.variant === 'elite-missile-flight' || /^knife(?:-|$)/.test(spec.variant || '') || presetId === 'proj-dragon-devour' || !!flightOrbit, control: knifeControl, lastTo: to,
        settleTail: spec.fxKind === 'rain' && (spec.variant === 'meteor' || spec.variant === 'thunder-fall'),
        knifeId: spec.area && spec.area.knifeId,
        soulId: spec.area && spec.area.soulId, soulLife: spec.area && spec.area.soulLife,
        soulReturn: spec.area && spec.area.soulReturn, orbitAngle: spec.area && spec.area.orbitAngle, orbitR: spec.area && spec.area.orbitR
      });
      return true;
    }

    /* 上一段飛行抵達某個目標時的航向（過期就當作沒有）。 */
    function arrivalAngle(id) {
      var a = arrivals[id];
      if (!a) return NaN;
      if (clock - a.at > ARRIVAL_KEEP_SEC) { delete arrivals[id]; return NaN; }
      return a.angle;
    }

    /* 玩家腳底並跟著玩家走：施放特效 */
    function playOnPlayer(rt, presetId, spec) {
      var ref = play(rt, presetId, Object.assign(defaultSize(presetId), { position: footOf('pv-float') }));
      if (!ref) return false;
      follows.push({ ref: ref, key: 'pv-float', until: clock + Math.max(0.2, num(spec.dur, 0.9)) });
      return true;
    }

    /* 這一則事件的權威幾何 → 場域的推算基準與目標尺寸。畫面值由 updateGrounds
       逐幀推進，事件本身不動畫面（見 playback.groundTau 的說明）。 */
    function groundAim(g, spec) {
      if (!spec.area) {
        /* 沒有座標的版面（高塔）：釘在目標腳底，逐幀跟著它走。 */
        g.anchored = true;
        g.speed = 0; g.moveA = NaN; g.hasDest = false;
        if (spec.variant === 'indomitable-guard' || spec.variant === 'indomitable-light') {
          // 純演出護罩／白光保持預覽的作者尺寸，不套地板半徑或場景倍率。
          g.uniform = false; g.tsx = 1; g.tsy = 1; g.trot = 0;
          return;
        }
        var fallbackSize = sizeOf(g.presetId, (isRockOrbitPreset(g.presetId) || g.iceArrowBody || g.presetId === 'proj-icearrow-frost') ? null : (o.profile && o.profile.groundR > 0 ? { r: profile.groundR } : null));
        g.uniform = !fallbackSize;
        g.tsx = fallbackSize ? fallbackSize.scaleX : profile.groundR / NOMINAL_RADIUS;
        g.tsy = fallbackSize ? fallbackSize.scaleY : g.tsx;
        g.trot = planeAngles[g.presetId] || 0;
        return;
      }
      var area = g.worldMotion && spec.area._worldMotion ? spec.area._worldMotion : spec.area;
      if (g.fireChain) {
        g.chainTargets = Array.isArray(spec.targets) && spec.targets.length === 2 && ctx.footOf ? spec.targets.slice() : null;
        g.chainThickness = num(area.h, 0);
      }
      if (g.poisonTrail) {
        g.trailArea = Object.assign({}, area);
        g.growthAt = clock - Math.max(0, num(area.growAge, 0));
        g.growSec = Math.max(0, travelSecAt(spec, 0));
        g.bx = num(area.x, 0); g.by = num(area.y, 0);
        return;
      }
      if (g.staticVacuum) {
        g.growthAt = clock - Math.max(0, num(area.growAge, 0));
        g.baseR = num(area.baseR, area.r);
        g.growTo = Math.max(1, num(area.growTo, 1));
        g.growSec = Math.max(0, num(area.growSec, 0));
      }
      /* area.follow＝模擬層的圓心恆等於我方座標（暴風雪、常駐領域）。
         這種場域不必推算：畫面每幀直接貼玩家錨點，連一點落後都沒有。 */
      g.anchored = !!area.follow;
      /* 運動語意（模擬層 sgGroundArea 只在這一拍真的在動時才帶）：
         沒帶＝這一拍是靜止的，推算自走那一段自然就不會走。 */
      g.speed = Math.max(0, num(area.speed, 0));
      var incomingAngle = num(area.moveA, NaN);
      if (g.smoothChase && isFinite(g.moveA) && isFinite(incomingAngle)) {
        g.headingResidual = Math.atan2(Math.sin(g.moveA + (g.headingResidual || 0) - incomingAngle), Math.cos(g.moveA - incomingAngle));
      }
      g.moveA = incomingAngle;
      g.turnRate = num(area.turnRate, 0);
      // 追擊落點是獵物位置，不是停駐終點；航向與轉速仍由模擬決定。
      g.hasDest = !g.smoothChase && isFinite(num(area.destX, NaN)) && isFinite(num(area.destY, NaN));
      if (g.hasDest) { g.destX = num(area.destX, 0); g.destY = num(area.destY, 0); }
      var w = num(area.w, 0), h = num(area.h, 0);
      // 追蹤冰箭沿用發射本體尺寸；area.r 僅控制碰撞，不能縮小箭體。
      var actualSize = planeArea(area, g.presetId);
      if (g.windBody && area.r > 0 && presetSizes[g.presetId]) {
        var body = presetSizes[g.presetId];
        // 碰撞半徑代表刃寬的一半，不能當作月牙半長。
        actualSize = { w: area.r * 2 * body.widthM / body.heightM, h: area.r * 2 };
      }
      var resolved = sizeOf(g.presetId, g.iceArrowBody || g.presetId === 'proj-icearrow-frost' ? null : actualSize);
      if (resolved) {
        g.uniform = false; g.tsx = resolved.scaleX; g.tsy = resolved.scaleY;
      } else if (w > 0 && h > 0) {
        g.uniform = false;
        g.tsx = w / NOMINAL_RECT_W;
        g.tsy = h / NOMINAL_RECT_H;
      } else {
        var r = num(area.r, 0);
        g.uniform = true;
        g.tsx = g.tsy = r > 0 ? r / NOMINAL_RADIUS : 1;
      }
      g.trot = (g.iceArrowBody || g.windBody || g.presetId === 'proj-icearrow-frost') &&
        typeof area.moveA === 'number' && isFinite(area.moveA) ? area.moveA : num(planeArea(area, g.presetId).a, planeAngles[g.presetId] || 0);
      if (g.anchored) return;                 // 位置的權威是玩家，不讀事件座標
      /* 推算基準換成這一則的權威座標，畫面與基準的落差記進殘差，由 update 衰減掉。 */
      var prevX = g.bx + g.ox, prevY = g.by + g.oy;
      g.bx = num(area.x, 0);
      g.by = num(area.y, 0);
      g.ox = prevX - g.bx;
      g.oy = prevY - g.by;
      if (Math.sqrt(g.ox * g.ox + g.oy * g.oy) > GROUND_MAX_RESIDUAL_PX) { g.ox = 0; g.oy = 0; }
    }
    /* 釘在某個實體腳底的場域（高塔版面、follow 場域）每幀的權威座標。 */
    function groundAnchorPoint(g) {
      return footOf(g.anchor || 'pv-float');
    }
    // 與NPC共用已補間的腳點，兩端不再各走一套場域外推與平滑。
    function aimFireChain(g) {
      if (!chainTargetsAlive(g.chainTargets)) return false;
      var a = ctx.footOf(g.chainTargets[0]), b = ctx.footOf(g.chainTargets[1]);
      if (!a || !b || !isFinite(a.x) || !isFinite(a.y) || !isFinite(b.x) || !isFinite(b.y)) return false;
      var dx = b.x - a.x, dy = (b.y - a.y) / groundScale;
      g.x = (a.x + b.x) / 2; g.y = (a.y + b.y) / 2;
      g.rot = Math.atan2(dy, dx);
      var length = Math.max(0.001, Math.sqrt(dx * dx + dy * dy));
      var size = sizeOf(g.presetId, { w: length, h: g.chainThickness });
      g.uniform = false;
      g.sx = size ? size.scaleX : length / NOMINAL_RECT_W;
      g.sy = size ? size.scaleY : g.chainThickness / NOMINAL_RECT_H;
      return true;
    }
    /* 推算基準的自走：沿模擬層當下的航向、用模擬層的速度前進；知道落點時不越過
       落點（等速直線飛向落點的場域抵達後就停駐，畫面必須跟著停）。 */
    function groundDeadReckon(g, dt) {
      if (!(g.speed > 0) || !isFinite(g.moveA) || !(dt > 0)) return;
      var run = g.speed * dt;
      if (g.smoothChase && Math.abs(g.headingResidual || 0) > 1e-6) {
        var oldResidual = g.headingResidual;
        g.headingResidual *= Math.exp(-dt / tuning(g.presetId,'windTau'));
        var fromAngle = g.moveA + oldResidual;
        var toAngle = g.moveA + (g.turnRate || 0) * dt + g.headingResidual;
        var delta = Math.atan2(Math.sin(toAngle-fromAngle), Math.cos(toAngle-fromAngle));
        if (Math.abs(delta)>1e-8) {
          g.bx += run/delta*(Math.sin(toAngle)-Math.sin(fromAngle));
          g.by += run/delta*(Math.cos(fromAngle)-Math.cos(toAngle));
        } else { g.bx += run*Math.cos(fromAngle); g.by += run*Math.sin(fromAngle); }
        g.moveA += (g.turnRate || 0) * dt;
        return;
      }
      if (Math.abs(g.turnRate || 0) > 1e-8) {
        var angle = g.moveA + g.turnRate * dt;
        var radius = g.speed / g.turnRate;
        g.bx += radius * (Math.sin(angle) - Math.sin(g.moveA));
        g.by += radius * (Math.cos(g.moveA) - Math.cos(angle));
        g.moveA = angle;
        return;
      }
      if (g.hasDest) {
        var dx = g.destX - g.bx, dy = g.destY - g.by;
        var left = Math.sqrt(dx * dx + dy * dy);
        if (!(left > 1e-6)) return;
        run = Math.min(run, left);
      }
      g.bx += Math.cos(g.moveA) * run;
      g.by += Math.sin(g.moveA) * run;
    }
    /* 殘差歸零：以一階低通的速度收斂，但移動中的場域另外壓上行進速度的比例上限。
       靜止的場域沒有行進可以藏，維持單純的一階低通。 */
    function groundCorrect(g, dt) {
      if (!(dt > 0)) return;
      var mag = Math.sqrt(g.ox * g.ox + g.oy * g.oy);
      if (!(mag > 1e-4)) { g.ox = 0; g.oy = 0; g.correctVX = 0; g.correctVY = 0; return; }
      var want = mag / tuning(g.presetId,'groundTau');
      if (g.speed > 0) want = Math.min(want, g.speed * tuning(g.presetId,'groundCorrection'));
      if (g.smoothChase && g.speed > 0) {
        var blend = 1 - Math.exp(-dt / tuning(g.presetId,'windTau'));
        g.correctVX = num(g.correctVX, 0) + (g.ox/mag*want-num(g.correctVX,0))*blend;
        g.correctVY = num(g.correctVY, 0) + (g.oy/mag*want-num(g.correctVY,0))*blend;
        var cx=g.correctVX*dt, cy=g.correctVY*dt;
        if (Math.hypot(cx,cy)>mag) { g.ox=0; g.oy=0; g.correctVX=0; g.correctVY=0; }
        else { g.ox-=cx; g.oy-=cy; }
        return;
      }
      var fix = Math.min(mag, want * dt);
      g.ox -= g.ox / mag * fix;
      g.oy -= g.oy / mag * fix;
    }
    /* 毒水帶／毒圈是貼地的整片水面。場域預設以「原點 Y」與角色交錯排序，但長條毒帶的原點在中段，
       站在毒帶上方半段（Y 較小）的敵人會被整條蓋住（2026-10-24 使用者回報 NPC 跑到毒素加持下方）。
       貼地水面一律沉到所有角色與影子之下。 */
    var FLOOR_DECAL_DEPTH_Y = -1e6;
    /* 泥沼術（ground-mire-*）同理：整片沼澤是一個大面積貼地圖，以原點 Y 排序時，
       站在沼澤上半部（Y 較小）的敵人會被整片蓋住（2026-10-25 使用者回報）。 */
    function isFloorMire(presetId) { return /^(en-)?ground-mire/.test(presetId || ''); }
    function groundParams(g) {
      var params = groundParamsBase(g);
      if (g.poisonTrail || g.presetId === 'en-poison-dot' || isFloorMire(g.presetId)) params.depthY = FLOOR_DECAL_DEPTH_Y;
      return params;
    }
    function groundParamsBase(g) {
      if (g.poisonTrail) {
        var a = g.trailArea, angle = num(a._planeA, num(a.a, 0));
        var length = Math.max(0, num(a._planeW, num(a.w, num(a.r, 0))));
        var radius = Math.max(0, num(a.h, 0)) / 2;
        var reach = length * (g.growSec > 0 ? Math.min(1, Math.max(0, clock - g.growthAt) / g.growSec) : 1);
        if (poisonGrowthEnds[g.presetId]) {
          // 紋理尺寸與已鋪出的座標固定，前緣只揭開下一塊；不縮放整張毒條。
          var fixedSize=sizeOf(g.presetId,{w:length+radius*2,h:radius*2});
          return Object.assign({position:{x:num(a.x,0),y:num(a.y,0)},rotation:angle,loop:true,
            revealProgress:(length>0?reach/length:1)*poisonGrowthEnds[g.presetId]},fixedSize);
        }
        var dimensions = sizeOf(g.presetId, {w:reach + radius * 2,h:radius * 2});
        return Object.assign({position:{x:num(a.x,0)+Math.cos(angle)*reach/2,
          y:num(a.y,0)+Math.sin(angle)*reach/2*groundScale}, rotation:angle, loop:true}, dimensions);
      }
      var p = { position: { x: g.x, y: g.y }, rotation: g.rot };
      // 火鏈沿原地面連線懸空；腳點保留作深度錨點，高度不乘地面壓縮。
      if (g.fireChain) {
        var unit = typeof BF_SYSTEM_UNITS_PER_METER === 'number' && BF_SYSTEM_UNITS_PER_METER > 0 ? BF_SYSTEM_UNITS_PER_METER : 10;
        p.depthY = g.y;
        p.elevation = FIRE_CHAIN_HEIGHT_M * unit;
        p.position.y -= p.elevation;
      }
      if(g.worldMotion){p.position.y*=groundScale;p.rotation=projectedAngle(g.rot,groundScale);}
      if(g.windBody){p.motionFacing=true;p.loop=true;}
      if(g.staticVacuum)p.loop=true;
      // 雷幕電柱僅以柱腳定位；地板範圍不代表柱身的長寬或旋轉。
      if (g.curtainColumn) return { position: p.position, depthY: g.y, scaleX: 1, scaleY: 1, rotation: 0 };
      if (g.fixedLifetime) p.timeScale = presetDurations[g.presetId] / g.fixedLifetime;
      if (g.uniform) p.scale = g.sx;
      else { p.scaleX = g.sx; p.scaleY = g.sy; }
      if (g.devour) {
        // 首尾淡入淡出只取施放壽命；不放進會每圈重播的 Preset。
        var fade = Math.max(0, Math.min(1, fraction(clock - g.bornAt,tuning(g.presetId,'devourEnter')), fraction(g.expireAt - clock,tuning(g.presetId,'devourExit'))));
        p.opacity = fade * fade * (3 - 2 * fade);
      }
      if (g.rise) {
        var enter = fraction(clock - g.bornAt,tuning(g.presetId,'fieldEnter'));
        var leave = fraction(g.expireAt - clock,tuning(g.presetId,'fieldExit'));
        var amount = Math.min(enter, leave);
        amount = amount * amount * (3 - 2 * amount);
        delete p.scale;
        p.scaleX = g.sx * amount; p.scaleY = g.sy * amount;
        p.opacity = amount;
      }
      return p;
    }

    /* 持續場域：以 area.id 合併，重複事件只續命與更新「權威目標」 */
    function playGround(presetId, spec, role) {
      if (spec.variant === 'elite-poison-trail' && has(presetId + '-arm-0') && spec.area) {
        var result = true;
        for (var arm = 0; arm < 4; arm++) {
          var area = Object.assign({}, spec.area);
          area.id = (area.id || presetId + '@' + area.x + ',' + area.y) + '-arm-' + arm;
          area._planeA = num(area._planeA, num(area.a, 0)) + arm * Math.PI / 2;
          var child = Object.assign({}, spec, {area:area});
          if (!playGround(presetId + '-arm-' + arm, child, role)) result = false;
        }
        return result;
      }
      var tileSource=poisonTilePresets[presetId];
      if(spec.variant==='elite-poison-trail' && tileSource && spec.area) {
        var tileRadius=Math.max(0,num(spec.area.h,0))/2;
        var tileLength=Math.max(0,num(spec.area._planeW,num(spec.area.w,num(spec.area.r,0))));
        if(tileRadius>0 && Math.abs(tileLength/tileRadius-tileSource.length/tileSource.radius)>1e-8) {
          // 表定長寬比不同時只增減整段，不能為了填滿場域拉伸段內紋理。
          var geometryId=presetId+'-geometry-'+tileLength+'x'+tileRadius;
          if(!has(geometryId)) {
            var tiledPreset=JSON.parse(JSON.stringify(tileSource.preset));tiledPreset.id=geometryId;
            var r=tileSource.radius,len=tileLength/tileRadius*r,span=4*r;
            var template=tiledPreset.layers[0],end=poisonGrowthEnds[presetId];
            tiledPreset.layers=[];
            for(var tile=0;tile<Math.ceil((len+2*r)/span-1e-9);tile++) {
              var l=JSON.parse(JSON.stringify(template)),start=-r+tile*span;
              l.id='tile-'+tile;l.position={x:start+span/2,y:0};
              l.revealStartRadius=tile===0?r/span:0;
              l.revealXOverLife=[[0,(r-start)/span],[end,(len+r-start)/span],[1,(len+r-start)/span]];
              tiledPreset.layers.push(l);
            }
            tiledPreset.sizing={shape:'rectangle',authored:{width:len+2*r,height:2*r}};
            poisonGrowthEnds[geometryId]=end;registerPresets([tiledPreset]);
          }
          return playGround(geometryId,spec,role);
        }
      }
      var skyfallMark = role === 'ground' && spec.fxKind === 'rain' && spec.area && spec.area.skyfallMark === true;
      if (skyfallMark) {
        // 僅改提示圈演出尺寸，傷害AOE仍保留在原事件／模擬排程。
        var radius = rainBodyRadius(spec);
        if (radius > 0) spec = Object.assign({}, spec, { area: Object.assign({}, spec.area, { r: radius }) });
      }
      var staticVacuum = !!(spec.area && spec.area.staticVacuum);
      if (presetId === 'ground-firewall' && has(presetId + '-column-0') && spec.area) {
        var wall = spec.area, axis = num(wall.a, 0), result = false;
        for (var column = 0; column < 3; column++) {
          var offset = (column - 1) * num(wall.w, 180) * tuning(presetId,'wallSpacing') / 3;
          var area = Object.assign({}, wall, {
            id: (wall.id || 'firewall@' + wall.x + ',' + wall.y) + '-column-' + column,
            x: num(wall.x, 0) + Math.cos(axis) * offset,
            y: num(wall.y, 0) + Math.sin(axis) * offset,
            r: num(wall.h, 60) / 2, a: 0
          });
          delete area.w; delete area.h;
          if (isFinite(area.destX) && isFinite(area.destY)) {
            area.destX += Math.cos(axis) * offset; area.destY += Math.sin(axis) * offset;
          }
          result = playGround(presetId + '-column-' + column, Object.assign({}, spec, { area: area }), 'field') || result;
        }
        return result;
      }
      /* 沒有 area 的事件有兩種：高塔（實體沒有座標，area 一律 null）與
         自身增益光殼（沒有判定半徑可言）。兩種都畫在目標腳底並跟著它走，
         大小由 profile.groundR 這個名目半徑決定；0 才維持退回舊畫法。 */
      var noArea = !spec.area;
      var indomitableVisual = spec.variant === 'indomitable-guard' || spec.variant === 'indomitable-light';
      if (noArea && !(profile.groundR > 0) && !indomitableVisual) return false;
      var anchor = noArea
        ? (Array.isArray(spec.targets) && spec.targets.length ? spec.targets[0] : 'pv-float')
        : 'pv-float';
      var key = noArea ? (presetId + '@' + anchor)
        : (spec.area.id ||
           (presetId + '@' + Math.round(num(spec.area.x, 0)) + ',' + Math.round(num(spec.area.y, 0))));
      if (skyfallMark) key = 'skyfall@' + (++rainMarkSeq);
      // 場域本體與地面提示可共用 area.id，但必須分別續命、移動及回收。
      key = (role === 'attack' ? 'attack:' : role === 'field' ? 'field:' : role === 'projectile' ? 'projectile:' : 'ground:') + key;
      // 吞噬全場只保留一個：新施放立即移除舊畫面，並從新位置重新出生。
      if (spec.variant === 'dragon-devour') key = 'field:dragon-devour';
      // 吞噬與飛雷神只在出生派送一次完整壽命，不使用逐拍場域的續命緩衝。
      var keep = (spec.variant === 'dragon-devour' || spec.variant === 'flying-thunder' || indomitableVisual) ? Math.max(0, num(spec.dur, 0))
        : Math.max(GROUND_MIN_KEEP_SEC, num(spec.dur, 0.5) * GROUND_KEEP_TICKS);
      if (skyfallMark) keep = travelSecAt(spec, 0);
      if ((spec.variant === 'water-tornado' || spec.variant === 'water-tide-merge') && spec.area && isFinite(spec.area.lifeSec)) {
        keep = Math.max(0, Number(spec.area.lifeSec));
      }
      if (spec.variant === 'water-tide-merge' && !spec.area) keep = Math.max(0, num(spec.dur, 0));
      if (staticVacuum && isFinite(spec.area.lifeSec)) keep = Math.max(0, Number(spec.area.lifeSec));
      if (spec.variant === 'elite-poison-trail' && isFinite(spec.area.lifeSec)) keep = Math.max(0, Number(spec.area.lifeSec));
      if (spec.variant === 'mire-inferno-pool') {
        keep = Math.max(0, num(spec.dur, 0));
      }
      var curtainColumn = role === 'attack' && spec.variant === 'thunder-curtain';
      // 舊事件缺 variant 時沿用既有月牙辨識；新素材依追蹤事件語意判斷。
      var windBody = !staticVacuum && (spec.variant === 'wind-blade-homing' || presetId === 'ground-homing-wind-crescent');
      var mult = curtainColumn || spec.variant === 'elite-poison-trail' || spec.variant === 'flying-thunder' || indomitableVisual || skyfallMark ? 1 : noArea || spec.variant === 'ice-arrow-homing' || windBody || presetId === 'proj-icearrow-frost' ? profile.scale : profile.areaScale;
      var live = grounds[key];
      // 追蹤箭靠逐拍位置續命。只有 Worker 確認的戰鬥時間可判斷是否已漏過更新。
      var iceUntil = spec.variant === 'ice-arrow-homing' && ctx.simulationTime
        ? ctx.simulationTime() + keep : NaN;
      if (live && live.presetId === presetId && spec.variant !== 'dragon-devour') {
        live.expireAt = clock + keep;
        live.iceUntil = iceUntil;
        groundAim(live, spec);
        return true;
      }
      if (live) { stopRef(live.ref); delete grounds[key]; }
      var g = {
        fireChain: spec.variant === 'elite-ground' && !!(spec.area && /^elite-chain-/.test(spec.area.id || '')),
        curtainColumn: curtainColumn,
        bornAt: clock, rise: isRockOrbitPreset(presetId) || presetId === 'ground-mire-earth' || presetId === 'ground-mire-venom' || presetId === 'ground-mire-magma' || presetId === 'fire-tornado-inferno' || presetId === 'fire-tornado-infinite' || presetId.indexOf('ground-firewall-column-') === 0,
        ref: null, presetId: presetId, expireAt: clock + keep, mult: mult, anchor: anchor,
        iceArrowBody: spec.variant === 'ice-arrow-homing',
        iceUntil: iceUntil,
        staticVacuum: staticVacuum,
        poisonTrail: spec.variant === 'elite-poison-trail',
        worldMotion: !staticVacuum && (spec.variant === 'wind-blade-homing' || spec.variant === 'ice-arrow-homing') && !!(spec.area && spec.area._worldMotion),
        smoothChase: spec.variant === 'ice-arrow-homing' || windBody,
        windBody: windBody,
        devour: spec.variant === 'dragon-devour',
        fixedLifetime: spec.variant === 'flying-thunder' || spec.variant === 'indomitable-light' ? keep : 0,
        anchored: false, speed: 0, moveA: NaN, hasDest: false, destX: 0, destY: 0,
        bx: 0, by: 0, ox: 0, oy: 0,
        x: 0, y: 0, rot: 0, trot: 0, sx: 1, sy: 1, tsx: 1, tsy: 1, uniform: true
      };
      groundAim(g, spec);
      if (g.anchored) { var p = groundAnchorPoint(g); g.bx = p.x; g.by = p.y; }
      /* 出生的第一幀沒有推算歷史：畫面值＝權威值，殘差為 0。 */
      g.ox = 0; g.oy = 0;
      g.x = g.bx; g.y = g.by; g.rot = g.trot; g.sx = g.tsx; g.sy = g.tsy;
      if (g.chainTargets && !aimFireChain(g)) return true;
      // 吞噬漩渦是貼地環帶，整體置於人物下方；其他直立場域維持原圖層。
      var flyingField = !staticVacuum && (spec.variant === 'thunder-orb' || spec.variant === 'ice-arrow-homing' || spec.variant === 'wind-blade-homing');
      // 雷球的電弧粒子也屬於球體；共用球心倍率，避免各自按高度投影而拉歪輪廓。
      var orbBody = role === 'field' && thunderOrbBodyEvent(spec);
      // 直立地板特效也遵守作者的 perspective:false，柱腳投影、柱身不壓扁。
      var bodyParams = groundParams(g);
      // 冰箭追蹤本體與風刃本體是「會飛的子彈」，拖尾同飛行物一併降；雷球、火龍捲這類場域不動。
      if (g.iceArrowBody || g.windBody) {
        var bd = trailDensity();
        if (bd !== undefined) { bodyParams.density = bd; counters.trailThinned++; }
      }
      var ref = play(g.fireChain || billboardPresets[presetId] || curtainColumn || spec.variant === 'thunder-orb' || spec.variant === 'water-tide-merge' || orbBody ? rtBillboard : flyingField ? rtAir : role === 'field' && !g.devour ? rtFx : rtZone, presetId, bodyParams, mult);
      if (!ref) return false;
      g.ref = ref;
      grounds[key] = g;
      return true;
    }

    /* ---------------------------------------------------------------
       環繞場域：軌道環（zone 層）＋ 沿環公轉的 N 個環繞體（fx 層）

       幾何與成長曲線全部沿用模擬層送來的語意參數（AI_RULES 8.3），
       公式與舊畫法 battle-renderer.spawnFireHunt 逐項對齊——那是模擬層實際判定
       接觸的那個圓，畫小了玩家會覺得「明明沒碰到卻扣血」。
       圓心不取 area 的 x／y 而是逐幀讀玩家座標：環繞場域本來就跟著玩家跑。
       --------------------------------------------------------------- */
    function orbitGeom(area) {
      var rate = num(area.spinRate, NaN);
      return {
        area: area, members: Array.isArray(area.members) ? area.members : null,
        ringR: Math.max(6, num(area.r, 0)),
        orbR: Math.max(3, num(area.orbR, 0)),
        /* 起始角：模擬層算接觸時用的就是 startAng + 2π·k/count（sgOrbitStep），
           顯示層必須用同一個角度，否則畫面上的球與實際會打到人的球對不起來
           （AI_RULES 8.3）。虛空鋸刃更是靠它把四片盤錯開——忽略它會四片疊在一起。 */
        startAng: num(area.startAng, 0),
        orbs: Math.max(1, Math.min(12, Math.floor(num(area.orbs, 1)))),
        /* 角速度沿用模擬層的實際值；舊事件沒有 spinRate 就退回每秒 1 圈。 */
        spin: (isFinite(rate) && Math.abs(rate) > 1e-6) ? rate
          : (num(area.spin, 1) < 0 ? -1 : 1) * Math.PI * 2,
        growPx: Math.max(0, num(area.grow, 0)),          // 環半徑每秒外擴 px
        growMax: Math.max(0, num(area.growMax, 0)),      // 外擴上限（0＝不設限）
        spiral: num(area.spiral, 0) > 0,                 // 每一團各自從圓心往外長
        spiralLag: Math.max(0, num(area.spiralLag, 0)),  // 相鄰兩團的出生間隔（秒）
        orbGrowTo: Math.max(1, num(area.orbGrowTo, 1)),
        orbGrowSec: Math.max(0.1, num(area.orbGrowSec, 1)),
        rGrowTo: Math.max(1, num(area.rGrowTo, 1)),
        rGrowSec: Math.max(0.1, num(area.rGrowSec, num(area.orbGrowSec, 1)))
      };
    }
    function orbitCentre(presetId, centreId, atFoot) {
      var p = footOf(centreId || 'pv-float');   // centreId＝環繞的中心（BOSS 的環繞體由模擬層帶 area.centreId；玩家的不帶＝玩家）
      return atFoot ? p : { x: p.x, y: p.y - tuning(presetId,'orbitLift') };
    }
    /* 合併鍵：同一道（半徑＋方向相同）只保留一組。【再生】延長持續時間時
       模擬層會補送同一道的事件，沒有這層合併就會愈疊愈多團。
       鍵含變體與屬性——火狩與環體電球可能同時存在且半徑相同。 */
    function orbitKeyOf(spec, geo) {
      if (spec.area && spec.area.id) return String(spec.area.id);
      return (spec.variant || 'orbit') + ':' + (spec.elem || '') + ':' +
        Math.round(geo.ringR) + ':' + (geo.spin < 0 ? 'ccw' : 'cw');
    }
    /* 團數會變（火狩每投資一階多一團）：多退少補，不整組重建。 */
    function syncOrbCount(entry) {
      if (entry.geo.members) {
        var old = entry.orbs, next = [];
        entry.geo.members.forEach(function (member, index) {
          var presetId = member.companion ? entry.companionId : entry.orbId;
          var ref = old.find(function (r) { return r.memberId === member.id && r.presetId === presetId; });
          if (!ref) {
            var pose = sampleOrbitMember(entry.geo.area, entry.t, index);
            var centre = orbitCentre(entry.orbId, entry.centreId, !!entry.projectileSize);
            var params = {
              position: { x: centre.x + Math.cos(pose.angle) * pose.radius, y: centre.y + Math.sin(pose.angle) * pose.radius * entry.flat }
            };
            if (entry.projectileSize) params.timeScale = presetDurations[presetId] / (entry.dur - entry.t);
            ref = play(entry.orbRuntime, presetId, Object.assign(params,
              entry.projectileSize || sizeOf(presetId, { r: pose.bodyR }) || { scale: pose.bodyR / NOMINAL_ORB }), entry.orbScale);
          }
          if (ref) { ref.memberId = member.id; ref.presetId = presetId; next.push(ref); }
        });
        old.forEach(function (ref) { if (next.indexOf(ref) < 0) stopRef(ref); });
        entry.orbs = next;
        return;
      }
      while (entry.orbs.length > entry.geo.orbs) stopRef(entry.orbs.pop());
      while (entry.orbs.length < entry.geo.orbs) {
        var ref = play(entry.orbRuntime, entry.orbId, Object.assign({ position: orbitCentre(entry.orbId, entry.centreId) },
          sizeOf(entry.orbId, { r: entry.geo.orbR }) || { scale: entry.geo.orbR / NOMINAL_ORB }), profile.areaScale);
        if (!ref) break;                    // 預算滿了就先少幾團，下一次事件再補
        entry.orbs.push(ref);
      }
    }
    function stopOrbit(key) {
      var o = orbits[key];
      if (!o) return;
      if (o.ring) stopRef(o.ring);
      o.orbs.forEach(stopRef);
      delete orbits[key];
    }
    function playOrbit(spec, roles) {
      /* 沒有環繞體的 preset 就整則交還舊畫法：只畫軌道環等於把環繞體弄不見。 */
      var orbId = roles.projectile;
      if (!orbId || !has(orbId)) return false;
      var geo = orbitGeom(spec.area);
      var key = orbitKeyOf(spec, geo);
      if (geo.members && !geo.members.length) { stopOrbit(key); return true; }
      var companionId = spec.area.companionPreset || orbId;
      if (geo.members && geo.members.some(function (m) { return m.companion; }) && !has(companionId)) return false;
      var orbitingKnife = spec.variant === 'knife-waltz';
      var dur = Math.min(ORBIT_MAX_SEC, Math.max(orbitingKnife ? 0.001 : 0.5, num(spec.dur, 4)));
      var live = orbits[key];
      if (live && live.orbId === orbId) {
        live.dur = geo.members ? live.t + dur : Math.min(ORBIT_MAX_SEC, Math.max(live.dur, live.t + dur));
        live.geo = geo;
        live.companionId = companionId;
        syncOrbCount(live);
        return true;
      }
      if (live) stopOrbit(key);
      var ringId = (roles.ground && has(roles.ground)) ? roles.ground : '';
      var centre = orbitCentre(orbId, spec.area.centreId, orbitingKnife);
      var entry = {
        centreId: spec.area.centreId || '', orbId: orbId, companionId: companionId, ringId: ringId, geo: geo,
        // 只讓環繞電球以各自球心整體投影；地板環與公轉路徑沿用原本幾何。
        orbRuntime: spec.variant === 'thunder-orbit' ? rtBillboard : rtAir,
        // 輪舞刃的刀身與一般飛刀共用尺寸，環繞位置仍取事件的判定幾何。
        projectileSize: orbitingKnife ? defaultSize(orbId, 1) : null,
        orbScale: orbitingKnife ? profile.scale : profile.areaScale,
        flat: orbitingKnife ? groundScale : orbitFlat,
        t: geo.members ? Math.max(0, num(spec.area.orbitAge, 0)) : 0,
        dur: dur + (geo.members ? Math.max(0, num(spec.area.orbitAge, 0)) : 0), orbs: [],
        ring: ringId ? play(rtZone, ringId, Object.assign({ position: centre },
          sizeOf(ringId, { r: geo.ringR }) || { scale: geo.ringR / NOMINAL_RADIUS }), profile.areaScale) : null
      };
      orbits[key] = entry;
      syncOrbCount(entry);
      /* 一團都放不下（預算滿）＝這一則沒有畫面，交還舊畫法。 */
      if (!entry.orbs.length) { stopOrbit(key); return false; }
      return true;
    }
    /* 場域每幀推進：位置指數跟隨權威座標、尺寸與角度逐幀逼近，到期才收掉。
       跟隨我方的場域直接貼玩家錨點（模擬層就是這樣定義它的圓心）。 */
    function updateGrounds(step) {
      Object.keys(grounds).forEach(function (k) {
        var g = grounds[k];
        if (g.expireAt <= clock) {
          // 等待慢步時保持最後位置，不再向前推演。斷線或失去後續訊息也有回收上限。
          if (isFinite(g.iceUntil) && clock - g.expireAt < 1.5 && ctx.simulationTime() < g.iceUntil) return;
          stopRef(g.ref); delete grounds[k]; return;
        }
        if (g.chainTargets) {
          if (!aimFireChain(g) || !moveRef(g.ref, groundParams(g), g.mult)) { stopRef(g.ref); delete grounds[k]; }
          return;
        }
        var previousX = g.x, previousY = g.y;
        if (g.anchored) {
          var p = groundAnchorPoint(g);
          g.bx = p.x; g.by = p.y; g.ox = 0; g.oy = 0;
        } else {
          groundDeadReckon(g, step);
          groundCorrect(g, step);
        }
        g.x = g.bx + g.ox;
        g.y = g.by + g.oy;
        if (g.iceArrowBody || g.windBody || g.presetId === 'proj-icearrow-frost') {
          // Face the rendered displacement, including snapshot correction; a separate
          // rotation easing would make the arrow slide sideways while turning.
          var dx = g.x - previousX, dy = g.y - previousY;
          if (step > 0 && dx * dx + dy * dy > 1e-10) g.rot = Math.atan2(dy, dx);
        } else {
          g.rot = approachAngle(g.rot, g.trot, step, tuning(g.presetId,'groundTau'));
        }
        if (g.staticVacuum && g.growSec > 0) {
          var radius = g.baseR * (1 + (g.growTo - 1) * Math.min(1, Math.max(0, clock - g.growthAt) / g.growSec));
          var size = sizeOf(g.presetId, { r: radius });
          g.sx = size ? size.scaleX : radius / NOMINAL_RADIUS;
          g.sy = size ? size.scaleY : g.sx;
        } else {
          g.sx = approach(g.sx, g.tsx, step, tuning(g.presetId,'groundTau'));
          g.sy = approach(g.sy, g.tsy, step, tuning(g.presetId,'groundTau'));
        }
        if (!moveRef(g.ref, groundParams(g), g.mult)) delete grounds[k];
      });
    }
    function updateOrbits(step) {
      Object.keys(orbits).forEach(function (key) {
        var o = orbits[key];
        o.t += step;
        if (o.t >= o.dur) { stopOrbit(key); return; }
        var g = o.geo;
        var centre = orbitCentre(o.orbId, o.centreId, !!o.projectileSize);
        function ease(sec) { return Math.max(0, Math.min(1, o.t / sec)); }
        /* 體積成長（超神【烈陽星環】）：出生後 orbGrowSec 秒內線性長到 orbGrowTo 倍。 */
        var orbR = g.orbGrowTo > 1 ? g.orbR * (1 + (g.orbGrowTo - 1) * ease(g.orbGrowSec)) : g.orbR;
        /* 圈距成長：這一道環的半徑在 rGrowSec 秒內線性長到 rGrowTo 倍（最內圈恆為 1）。 */
        var ringRNow = g.rGrowTo > 1 ? g.ringR * (1 + (g.rGrowTo - 1) * ease(g.rGrowSec)) : g.ringR;
        var capR = g.growMax > 0 ? g.growMax : Infinity;
        /* 整環一起長（虛空斬）先算好；螺旋（超神【無限星環】）則每一團各自算。 */
        var wholeR = (g.growPx > 0 && !g.spiral) ? Math.min(capR, ringRNow + g.growPx * o.t) : ringRNow;
        if (o.ring && !moveRef(o.ring, Object.assign({ position: centre },
          sizeOf(o.ringId, { r: wholeR }) || { scale: wholeR / NOMINAL_RADIUS }),
          profile.areaScale)) o.ring = null;
        var base = g.startAng + g.spin * o.t;
        var dir = g.spin < 0 ? -1 : 1;
        for (var i = o.orbs.length - 1; i >= 0; i--) {
          /* 螺旋：第 i 團晚 i×spiralLag 秒才出生，半徑因此短了那一段時間的成長量——
             整組畫出來是一條從圓心往外長的螺旋，而不是同心圓。 */
          var orbT = g.spiral ? Math.max(0, o.t - i * g.spiralLag) : o.t;
          var rNow = g.spiral ? Math.min(capR, ringRNow + g.growPx * orbT) : wholeR;
          var ang = base + Math.PI * 2 * i / o.orbs.length;
          var memberPose = g.members ? sampleOrbitMember(g.area, o.t, g.members.findIndex(function (m) { return m.id === o.orbs[i].memberId; })) : null;
          if (memberPose) { ang = memberPose.angle; rNow = memberPose.radius; orbR = memberPose.bodyR; }
          var presetId = o.orbs[i].presetId || o.orbId;
          /* 朝向取「螢幕上的切線方向」而不是 ang＋90°：橢圓被壓扁之後，
             那兩者差得出來（Preset 一律朝 +X 繪製，拖尾會指錯邊）。 */
          var heading = Math.atan2(Math.cos(ang) * o.flat * dir, -Math.sin(ang) * dir);
          var alive = moveRef(o.orbs[i], Object.assign({
            position: { x: centre.x + Math.cos(ang) * rNow, y: centre.y + Math.sin(ang) * rNow * o.flat },
            rotation: heading
          }, o.projectileSize || sizeOf(presetId, { r: orbR }) || { scale: orbR / NOMINAL_ORB }), o.orbScale);
          if (!alive) o.orbs.splice(i, 1);
        }
        if (!o.orbs.length && !o.ring) stopOrbit(key);
      });
    }

    /* ---------------------------------------------------------------
       tryPlay：整則事件的入口。回 false＝這一則交還給舊畫法。
       --------------------------------------------------------------- */
    function stopSoul(id, preserveTail) {
      for(var i=projectiles.length-1;i>=0;i--)if(projectiles[i].soulId===id) {
        (preserveTail ? finishRef : stopRef)(projectiles[i].ref);projectiles.splice(i,1);
      }
      if(soulOrbits[id]){(preserveTail ? finishRef : stopRef)(soulOrbits[id].ref);delete soulOrbits[id];}
    }
    function playSoulOrbit(spec,roles) {
      var a=spec.area,id=roles.projectile,dur=Math.max(.001,num(spec.dur,0));
      if(!id||!has(id))return true;
      var centre=footOf('pv-float'),angle=num(a.orbitAngle,0),r=num(a.orbitR,30);
      var dimensions=defaultSize(id,1);
      var ref=play(rtAir,id,Object.assign({position:{x:centre.x+Math.cos(angle)*r,y:centre.y+Math.sin(angle)*r},
        rotation:angle+Math.PI/2,timeScale:presetDurations[id]/dur},dimensions),profile.scale);
      if(ref)soulOrbits[a.soulId]={ref:ref,t:0,dur:dur,angle:angle,r:r,spin:num(a.orbitSpin,Math.PI*2),dimensions:dimensions};
      return true;
    }
    function tryPlay(spec) {
      var previous = chainTargets;
      chainTargets = spec && spec.variant === 'lightning-chain-hit'
        ? (spec.targets || []).slice(spec.fxKind === 'chain' ? -1 : 0) : null;
      try {
        if (!chainTargetsAlive(chainTargets)) return true;
        return playSpec(spec);
      } finally { chainTargets = previous; }
    }
    /* 效能模式的命中特效配額：每 0.25 秒最多播 PERF_HIT_PER_WINDOW 則，超過的略過。 */
    var perfOn = false, perfWinAt = 0, perfWinCount = 0;
    function perfHitAllowed() {
      if (clock - perfWinAt >= 0.25 || clock < perfWinAt) { perfWinAt = clock; perfWinCount = 0; }
      return ++perfWinCount <= PERF_HIT_PER_WINDOW;
    }
    function playSpec(spec) {
      if (!spec) return false;
      if (spec.variant === 'water-tornado-end') {
        var tornadoId = spec.area && spec.area.id;
        if (tornadoId) {
          ['field:', 'ground:', 'attack:', 'projectile:'].forEach(function(prefix) {
            var key = prefix + tornadoId;
            if (grounds[key]) { stopRef(grounds[key].ref); delete grounds[key]; }
            sfxStop(key);
          });
          pending = pending.filter(function(job) {
            return !(job.spec && job.spec.area && job.spec.area.id === tornadoId);
          });
        }
        return true;
      }
      if (spec.variant === 'lightning-chain-end') {
        var endId=spec.area && spec.area.chainId;
        if (endId) {
          for(var ci=trackingBeams.length-1;ci>=0;ci--)if(trackingBeams[ci].chainId===endId) {
            stopRef(trackingBeams[ci].ref);trackingBeams.splice(ci,1);
          }
          /* pending 有兩種元素：{at, spec}（延後的整份事件）與 {at, rt, presetId…}（延後的目標受擊，
             見 playOnTargets），後者沒有 spec；update() 也是先看 job.spec 再分流。 */
          pending=pending.filter(function(p){return !(p.spec && p.spec.area && p.spec.area.chainId===endId);});
        }
        return true;
      }
      if (spec.variant === 'flying-thunder-end') {
        var key = 'field:' + (spec.area && spec.area.id);
        if (grounds[key]) { stopRef(grounds[key].ref); delete grounds[key]; }
        sfxStop(key);
        return true;
      }
      var roles = spec.vfx;
      if (!roles || typeof roles !== 'object') return false;
      // 表格事件即使全空或名稱無法載入，也不能換成另一份特效／舊畫法。
      if (num(spec.delayMs, 0) > 0) {
        pending.push({ at: clock + spec.delayMs / 1000, spec: Object.assign({}, spec, { delayMs: 0 }) });
        return true;
      }
      /* 延後的事件到期會再進來一次，所以換座標放在延後之後；換過的帶 _screenSpace，不會換第二次 */
      spec = screenSpaceSpec(spec, groundScale);
      if(spec.area && spec.area.knifeId) {
        for(var ki=projectiles.length-1;ki>=0;ki--)if(projectiles[ki].knifeId===spec.area.knifeId) {
          finishRef(projectiles[ki].ref);projectiles.splice(ki,1);
        }
        if(spec.area.knifeStop)return true;
      }
      if(spec.area && spec.area.soulId) {
        stopSoul(spec.area.soulId, true);
        if(spec.area.soulMode==='stop')return true;
        if(spec.area.soulMode==='orbit')return playSoulOrbit(spec,roles);
      }
      var primary = primaryRoleOf(spec, roles);
      // 純命中事件不可再次施法或發射；這些角色已由起飛事件播放。
      if (primary === 'hit') {
        if (spec.hit !== false) sfxRole(spec, 'hit', 0);   // 聲音不受效能模式的閃光配額影響
        if (perfOn && !perfHitAllowed()) return true;   // 效能模式：命中閃光限量，傷害數字不受影響
        if (spec.hit !== false) playRole(spec, 'hit');
        return true;
      }
      /* 技能音效（Skills2 音效欄）：主要角色＋地板／持續場域；受擊另在命中時刻播（見下方預排受擊） */
      if (primary) sfxRole(spec, primary, 0);
      if (primary !== 'field') sfxRole(spec, 'field', 0);
      if (primary !== 'ground') sfxRole(spec, 'ground', 0);
      var orbit = spec.area && (num(spec.area.orbs, 0) > 0 || Array.isArray(spec.area.members));
      var orbitPlayed = orbit && playOrbit(spec, roles);
      var order = ['cast', 'attack', 'projectile', 'field', 'ground'];
      for (var ri = 0; ri < order.length; ri++) {
        var role = order[ri];
        // 雷鏈以飛行本體及短促受擊呈現，不再疊播雷幻身的舊地面電團。
        if (spec.variant === 'lightning-chain' && (role === 'ground' || role === 'field')) continue;
        if (!roles[role] || (orbit && (role === 'projectile' || (orbitPlayed && role === 'ground')))) continue;
        playRole(spec, role);
      }
      /* 已有獨立命中事件的飛行技能，不在起飛時提前補爆點。 */
      var presetId = roles[primary];
      if (!orbit && spec.hit !== false && roles.hit && has(roles.hit) &&
          presetId !== 'proj-waterball-flow' && presetId !== 'proj-meteor-inferno' &&
          presetId !== 'proj-thunderfall-sky' && presetId !== 'hit-thunderfall-impact' &&
          presetId !== 'bolt-thunderstrike-bluewhite' &&
          !(spec.projectile && /^(?:thrust|cleave)(?:-|$)/.test(spec.variant || ''))) {
        // 雷鏈的 targets 是「起點、終點」，只在抵達終點時播命中，不能起飛就讓兩端一起爆。
        var chainHit = (spec.variant === 'lightning-chain' || spec.variant === 'frost-spread' || spec.variant === 'wind-rend-spread') && spec.fxKind === 'chain';
        var hitSpec = chainHit ? Object.assign({}, spec, { targets: (spec.targets || []).slice(-1) }) : spec;
        var preHitDelay = roles.projectile || chainHit ? travelSecAt(spec, Array.isArray(spec.targets) && spec.targets.length >= 2 ? 1 : 0) : 0;
        playOnTargets(fxRtFor(roles.hit), roles.hit, hitSpec, hitScaleOf(spec,tuning(roles.hit,'hitScale')),
          preHitDelay, undefined, true);
        sfxRole(spec, 'hit', preHitDelay);
      }
      return true;
    }

    // 各欄獨立派送，主要欄缺值不能阻止其他有填值的角色。
    function playRole(spec, role) {
      if (spec.variant === 'flying-thunder-end') {
        var key = 'field:' + (spec.area && spec.area.id);
        if (grounds[key]) { stopRef(grounds[key].ref); delete grounds[key]; }
        return true;
      }
      var roles = spec.vfx;
      var presetId = role ? roles[role] : '';
      if (!presetId || !has(presetId)) { counters.skipped++; return false; }
      var ok = false;
      var drops0 = budgetDrops;
      switch (role) {
        case 'hit':
          /* 整份標了不受畫面透視影響的走 billboard 層（見 fxRtFor），其餘維持場景層 */
          var hitRt = fxRtFor(presetId);
          if (spec.variant === 'meteor-impact-burst' && spec.area) {
            var burst = impactGroundParts[presetId] ? impactGroundParts[presetId].burst : presetId;
            ok = !burst || playOnArea(hitRt, burst, spec);
            break;
          }
          if(spec.area && spec.area.knifeImpact) {
            ok=!!play(hitRt,presetId,Object.assign(defaultSize(presetId,hitScaleOf(spec,tuning(presetId,'hitScale'))),{position:areaCentre(spec.area)}));
            break;
          }
          ok = presetId === 'hit-thunderstrike-bluewhite' ? playThunderstrike(hitRt, presetId, spec) : (presetId === 'burst-meteor-inferno' || presetId === 'hit-thunderfall-impact' || presetId === 'hit-waterball-splash' || spec.variant === 'heaven-tribulation-impact') && spec.area
            ? playOnArea(hitRt, presetId, spec)
            : playOnTargets(hitRt, presetId, spec, hitScaleOf(spec,tuning(presetId,'hitScale')), 0, undefined, true);
          break;
        case 'projectile':
          // 冰之淚每支箭都是獨立時間／落點的事件，空箭也沿 fixedLanding 落下。
          ok = spec.variant === 'ice-arrow-homing' || spec.variant === 'wind-blade-homing' ? playGround(presetId,spec,role)
            : spec.fxKind === 'chain' && spec.variant === 'lightning-chain' ? playBeam(rtFx,presetId,spec)
            : spec.variant === 'cleave-ring' ? playCleave(rtFx,presetId,spec) : playProjectile(rtFx, presetId, spec);
          break;
        case 'cast':
          ok = playOnPlayer(fxRtFor(presetId), presetId, spec);
          break;
        case 'field': case 'ground':
          if (role === 'ground' && spec.variant === 'meteor-crater' && spec.area) {
            var floor = impactGroundParts[presetId] ? impactGroundParts[presetId].ground : presetId;
            ok = playOnArea(rtZone, floor, spec);
          } else {
            ok = playGround(presetId, spec, role);
          }
          break;
        case 'attack':
          if (spec.variant === 'wind-chaser-slash' || spec.variant === 'wind-chaser-spin') {
            // 追加斬擊以命中敵人為原點；真空迴旋依配置的米制尺寸換算。
            var chaserIds = spec.targets || [];
            for (var ci = 0; ci < chaserIds.length; ci++) {
              var chaserParams = {
                position: ctx.posOf(chaserIds[ci]),
                depthY: footOf(chaserIds[ci]).y,
                rotation: planePresets[presetId] && isNum(spec._planeAngle) ? spec._planeAngle : num(spec.angle, 0)
              };
              Object.assign(chaserParams, spec.variant === 'wind-chaser-spin'
                ? defaultSize(presetId) : {scaleX:1, scaleY:1});
              if (spec.variant === 'wind-chaser-spin' && spec.dur > 0) chaserParams.timeScale = presetDurations[presetId] / spec.dur;
              var chaserRef = play(fxRtFor(presetId), presetId, chaserParams, 1);
              if (chaserRef) {
                ok = true;
                if (spec.variant === 'wind-chaser-spin') follows.push({ref:chaserRef,
                  key:chaserIds[ci], until:clock+spec.dur, requireVisible:true, body:true, mult:1});
              }
            }
          } else if (spec.variant === 'thunder-curtain' && spec.area) {
            // 沿用舊雷幕的柱距與數量上限；每柱具有穩定 ID，不隨逐拍事件重建。
            var wall = spec.area, axis = num(wall.a, 0);
            var worldWidth = num(wall._planeW, num(wall.w, 0));
            var columns = Math.max(2, Math.min(16, Math.ceil(worldWidth / 100) + 1));
            for (var column = 0; column < columns; column++) {
              var offset = (column / (columns - 1) - 0.5) * num(wall.w, 0);
              var dx = Math.cos(axis) * offset, dy = Math.sin(axis) * offset;
              var area = Object.assign({}, wall, {
                id: (wall.id || 'thunder-curtain') + '-column-' + column,
                x: num(wall.x, 0) + dx, y: num(wall.y, 0) + dy
              });
              if (isNum(wall.destX) && isNum(wall.destY)) { area.destX += dx; area.destY += dy; }
              ok = playGround(presetId, Object.assign({}, spec, { area: area }), 'attack') || ok;
            }
          } else if (presetId === 'burst-vacuum-shockwave') {
            var shockLength = planePresets[presetId] && isNum(spec._planeLineLength) ? spec._planeLineLength : num(spec.lineLength,0);
            var shockParams = sizeOf(tuning(presetId,'inheritGeometry')?'slash-wind-crescent':presetId, {r:shockLength}) || defaultSize(presetId, 1);
            shockParams.position = spec.sourceId ? ctx.posOf(spec.sourceId) : ctx.playerPos();
            shockParams.rotation = planePresets[presetId] && isNum(spec._planeAngle) ? spec._planeAngle : num(spec.angle, 0);
            ok = !!play(rtFx, presetId, shockParams);
          } else if (presetId === 'slash-wind-crescent' && spec.variant === 'wind-slash') {
            var vacuumSource = spec.sourceId ? ctx.posOf(spec.sourceId) : ctx.playerPos();
            var vacuumTarget = spec.targets && spec.targets.length ? ctx.posOf(spec.targets[0]) : vacuumSource;
            var vacuumLength = planePresets[presetId] && isNum(spec._planeLineLength) ? spec._planeLineLength : num(spec.lineLength,0);
            var vacuumParams = sizeOf(presetId, {r:vacuumLength}) || defaultSize(presetId, 1);
            vacuumParams.position = vacuumSource;
            vacuumParams.rotation = planePresets[presetId] && isNum(spec._planeAngle) ? spec._planeAngle : isNum(spec.angle) ? spec.angle : Math.atan2(vacuumTarget.y-vacuumSource.y,vacuumTarget.x-vacuumSource.x);
            ok = !!play(rtFx, presetId, vacuumParams);
          } else if (spec.variant === 'heaven-tribulation-strike' && spec.area) {
            ok = playThunderstrike(fxRtFor(presetId), presetId, spec);
          } else if (presetId === 'bolt-thunderstrike-bluewhite') {
            /* 落雷同樣吃「整份標了 perspective: false」的 billboard 路：又高又細的東西
               留在場景層就會被透視網格推成斜的（2026-09-24 使用者回報）。 */
            ok = playThunderstrike(fxRtFor(presetId), presetId, spec);
          } else if (spec.variant === 'dual-slash' || spec.variant === 'dual-storm') {
            var danceIds = spec.targets || [];
            var danceSource = spec.sourceId ? ctx.posOf(spec.sourceId) : ctx.playerPos();
            for (var di = 0; di < danceIds.length; di++) {
              var danceParams = defaultSize(presetId, 1);
              danceParams.position = ctx.posOf(danceIds[di]);
              danceParams.rotation = Math.atan2(danceParams.position.y - danceSource.y,
                danceParams.position.x - danceSource.x) + num(spec.angle, 0);
              if (play(rtFx, presetId, danceParams)) ok = true;
            }
          } else if (spec.variant === 'gale-thunder-flash') {
            var flashParams = areaScaleParams(spec.area, presetId);
            flashParams.position = areaCentre(spec.area); // 事件原點就是玩家後方的光束起點。
            // 核准 Preset 在生命週期 2/7 處伸滿；伸展時間由模擬事件決定。
            flashParams.timeScale = presetDurations[presetId] * tuning(presetId,'flashArrival') / Math.max(.001, travelSecAt(spec, 0));
            ok = !!play(rtFx, presetId, flashParams, 1);
          } else if (spec.variant === 'gale-moon') {
            var moonParams = sizeOf(presetId, { r: spec.area && spec.area.r }) || defaultSize(presetId, 1);
            moonParams.position = spec.targets && spec.targets.length ? ctx.posOf(spec.targets[0]) : areaCentre(spec.area);
            // 月牙閃與千鳥保留製作方向及圖層自身旋轉動畫。
            moonParams.rotation = attackFacing(spec,presetId);
            moonParams.facingBeforeOuterScale = true;
            ok = !!play(rtFx, presetId, moonParams);
          } else if (/^cleave(?:-|$)/.test(spec.variant || '')) {
            ok = playCleave(rtFx, presetId, spec);
          } else if (/^thrust(?:-|$)/.test(spec.variant || '') && num(spec.lineLength, 0) > 0) {
            var aimed = Object.assign({}, spec);
            if (typeof spec.angle !== 'number' || !isFinite(spec.angle)) {
              var origin = ctx.playerPos();
              var target = spec.targets && spec.targets.length ? ctx.posOf(spec.targets[0]) : origin;
              aimed.angle = Math.atan2(target.y - origin.y, target.x - origin.x);
            }
            ok = playDirectional(rtFx, presetId, aimed);
          } else if (spec.variant === 'poison-spread') {
            // 傳染的 chain 描述子彈路徑；毒咒在各敵人身上面敵播放，不能拉成光束。
            var poisonSpec = Object.assign({}, spec);
            delete poisonSpec.sourceId;
            ok = playOnTargets(rtFx, presetId, poisonSpec, 1, 0, true, false, true);
          } else if (spec.variant === 'lightning-chain' && spec.fxKind === 'chain') ok = playBeam(rtFx, presetId, spec);
          else if (spec.area) ok = playOnArea(fxRtFor(presetId), presetId, spec, true);
          else if (isFinite(spec.angle) && num(spec.lineLength, 0) > 0) ok = playDirectional(rtFx, presetId, spec);
          else if (spec.fxKind === 'beam' || spec.fxKind === 'chain') ok = playBeam(rtFx, presetId, spec);
          /* 整份都標了 perspective: false 的（例如天地再造的直立光柱）只投影落點並等比縮放，
             避免整張場景的 FOV 網格把柱身拉歪。判斷來自 preset 資料，不是寫死的名字。 */
          else ok = playOnTargets(fxRtFor(presetId),
            presetId, spec, 1, hitDelayFor(spec), true, false, true);
          break;
        default:
          ok = false;
      }
      /* 播不出來有兩種：超出 budget（丟掉，見 play 的說明）與其他（交還舊畫法）。 */
      if (!ok) {
        if (budgetDrops > drops0) { counters.dropped++; return true; }
        counters.skipped++; return false;
      }

      return true;
    }

    /* ---------------------------------------------------------------
       狀態光環：由 5Hz 面板快照 reconcile（事件驅動做不到「還在不在」）
       entries：[{ key, sids: [statusId...], radii?: { statusId: 半徑 } }]，key 即 posOf 認得的 elId
       尺寸：狀態實例帶半徑（以玩家為中心的領域，js/status.js statusSetVfxR）＝代表一個範圍，
       依權威半徑縮放（AI_RULES 8.3），半徑改變時逐幀補間（8.3.1）；
       沒帶＝照 Preset 世界尺寸畫。fitBody 採出生靜止輪廓，保持作者比例；正式本體未就緒則下次快照重試。
       腳底光環在地板層；直立光罩走 billboard 層。
       --------------------------------------------------------------- */
    function syncStatuses(entries) {
      var wanted = Object.create(null);
      (entries || []).forEach(function (e) {
        if (!e || !e.key || !Array.isArray(e.sids)) return;
        e.sids.forEach(function (sid) {
          var presetId = statusAuraPreset(sid);
          if (!presetId || !has(presetId)) return;
          var k = e.key + '|' + sid;
          var r = e.radii ? Math.max(0, num(e.radii[sid], 0)) : 0;
          wanted[k] = true;
          var live = auras[k];
          if (live) {
            live.expireAt = clock + AURA_KEEP_SEC;
            if (!live.fitOffset && r !== live.r) auraTarget(live, r);
            return;
          }
          var a = { key: e.key, presetId: presetId, expireAt: clock + AURA_KEEP_SEC,
            mult: r > 0 ? profile.areaScale : profile.scale * bodyScaleOf(e.key) };
          auraTarget(a, r);
          a.sx = a.tsx; a.sy = a.tsy;
          if (ctx.bodyBoxOf && tuning(presetId, 'fitBody') === true) {
            a.fitOffset = fitAura(a);
            if (!a.fitOffset) return;
          }
          /* 整份標 perspective:false 的光罩（護盾球…）走 billboard 層：不受視角方向與 FOV 影響；其餘（地面光環）留在場景層 */
          a.ref = play(billboardPresets[presetId] ? rtBillboard : rtZone, presetId, auraTransform(a), a.mult);
          if (a.ref) auras[k] = a;
        });
      });
      /* 沒出現在這次快照裡的立刻收掉：狀態消失時光環必須跟著消失，
         留到 expireAt 才收會讓「解除控場」看起來慢半拍。 */
      Object.keys(auras).forEach(function (k) {
        if (wanted[k]) return;
        stopRef(auras[k].ref);
        delete auras[k];
      });
    }
    /* 以出生靜止輪廓定型，等比包住基準，避免揮劍時的長寬把楕圓撐成圓形。 */
    function fitAura(a) {
      var box = ctx.bodyBoxOf(a.key), sz = presetSizes[a.presetId], au = sz && sz.authored;
      var aw = au && (au.width || au.radius * 2), ah = au && (au.height || au.radius * 2);
      if (!box || !(box.w > 0) || !(box.h > 0) || !(aw > 0) || !(ah > 0) || !(a.mult > 0)) return null;
      var pad = tuning(a.presetId, 'fitPadding');
      var fit = Math.max(box.w / aw, box.h / ah) * pad;
      var height = ah * fit;
      a.sx = a.sy = fit / a.mult;
      /* 名目罩心在原點上方 ah/2；縮放後補齊到實際中心的差。 */
      return { x: box.cx, y: height / 2 - box.cy };
    }
    function auraTransform(a) {
      var foot = footOf(a.key), offset = a.fitOffset;
      var params = { position: foot, scaleX: a.sx, scaleY: a.sy };
      if (offset) {
        params.position = { x: foot.x + offset.x, y: foot.y + offset.y };
        params.depthY = foot.y;
      }
      return params;
    }
    function statusAuraPreset(sid) {
      if (typeof statusVfxPreset !== 'function') return '';
      return statusVfxPreset(sid, 'aura') || '';
    }
    /* 範圍＝世界座標的正圓（bfEntityDistance），比照地板事件的 area 帶外框 w／h：
       長方形素材（例 ground-mire 200×100）撐滿判定圓的外框，不然只會畫出一半高度。 */
    function auraTarget(a, r) {
      var p = r > 0 ? (sizeOf(a.presetId, { r: r, w: r * 2, h: r * 2 }) || { scaleX: r / NOMINAL_RADIUS, scaleY: r / NOMINAL_RADIUS })
        : (sizeOf(a.presetId) || { scaleX: 1, scaleY: 1 });
      a.r = r; a.tsx = p.scaleX; a.tsy = p.scaleY;
    }

    /* ---------------------------------------------------------------
       每幀推進
       --------------------------------------------------------------- */
    function update(dt) {
      var step = Math.max(0, num(dt, 0));
      clock += step;
      governor.step(step);
      sweepHits();
      pruneAllHits();

      for (var ce = chainEffects.length - 1; ce >= 0; ce--) {
        var effect = chainEffects[ce];
        if (!chainTargetsAlive(effect.targets)) {
          stopRef(effect.ref); chainEffects.splice(ce, 1);
        } else if (effect.ref.rt.timeOf(effect.ref.handle) === null) chainEffects.splice(ce, 1);
      }

      /* 延後的受擊爆點 */
      for (var q = pending.length - 1; q >= 0; q--) {
        if (pending[q].at > clock) continue;
        var job = pending[q];
        pending.splice(q, 1);
        if (!chainTargetsAlive(job.chainTargets)) continue;
        if (job.spec) {
          var firstProjectile = projectiles.length;
          tryPlay(job.spec);
          // 本幀中途起飛的雨箭，只前進起飛後經過的時間，不能吃完整一幀。
          if (job.spec.variant === 'ice-rain') {
            for (var rainIndex = firstProjectile; rainIndex < projectiles.length; rainIndex++) {
              projectiles[rainIndex].rainStartedAt = job.at;
            }
          }
          continue;
        }
        /* 命中類：等到真的要播的這一刻才判斷併發（排隊時目標身上的爆點還沒播出來，數不準）。 */
        if (job.hitClass && !hitAllowed(job.presetId, job.targetId)) { counters.capped++; continue; }
        var previousTargets = chainTargets;
        chainTargets = job.chainTargets || null;
        var jobParams = Object.assign(job.authoredSize ? { scaleX: job.scale, scaleY: job.scale } : defaultSize(job.presetId, job.scale),
          { position: job.groundFoot ? footOf(job.targetId) : ctx.posOf(job.targetId),
            depthY: footOf(job.targetId).y });
        if (isNum(job.rotation)) jobParams.rotation = job.rotation;
        if (job.facingBeforeOuterScale) jobParams.facingBeforeOuterScale = true;
        if (job.hitClass) { var jd = hitDensity(); if (jd) { jobParams.density = jd; counters.thinned++; } }
        var jobRef = play(job.rt, job.presetId, jobParams, job.authoredSize ? 1 : undefined);
        if (jobRef && job.hitClass) noteHit(job.presetId, job.targetId);
        chainTargets = previousTargets;
      }

      /* 飛行物：沿「起點 → 目標當下座標」的曲線前進，目標會動就跟著動。
         有進場航向時（連鎖的第二段起）走二次貝茲，因此轉彎是一道弧而不是折角；
         機身朝向取路徑當下的切線並逐幀追上，不會在轉折處瞬間翻面。 */
      for (var i = projectiles.length - 1; i >= 0; i--) {
        var pr = projectiles[i];
        pr.t = isNum(pr.rainStartedAt) ? Math.max(0,clock-pr.rainStartedAt) : pr.t+step;
        var k = Math.min(1, pr.t / pr.dur);
        var to = pr.to || ctx.posOf(pr.targetId);
        if(pr.knifeFlight) {
          var livePoint=pr.targetId ? (ctx.chainPoint?ctx.chainPoint(pr.targetId):ctx.posOf(pr.targetId)) : null;
          to=livePoint?(ctx.footOf?ctx.footOf(pr.targetId):livePoint):pr.lastTo;
          if(pr.soulReturn) {
            var centre=footOf('pv-float');
            to={x:centre.x+Math.cos(pr.orbitAngle)*pr.orbitR,y:centre.y+Math.sin(pr.orbitAngle)*pr.orbitR};
          }
          pr.lastTo=to;
        }
        var ctrl = pr.homingSpeed>0 ? null : pr.knifeFlight ? pr.control : curveControl(pr.from, to, pr.enterAngle, curveTuning(pr.ref.presetId));
        if (pr.arcHeight > 0) ctrl = {x:(pr.from.x+to.x)/2,y:(pr.from.y+to.y)/2-2*pr.arcHeight};
        var pathK = pr.brake ? 1 - Math.pow(1 - k, 3) : k;
        var at = pr.homingSpeed>0 ? null : curvePoint(pr.from, ctrl, to, pathK);
        if(pr.homingSpeed>0&&homingStep){
          var worldTarget={x:to.x,y:to.y/groundScale};
          var next=homingStep(pr.homingPosition,pr.previousTarget,worldTarget,pr.homingSpeed,step);
          var moveX=next.x-pr.homingPosition.x,moveY=(next.y-pr.homingPosition.y)*groundScale;
          if(Math.hypot(moveX,moveY)>1e-9)pr.facing=Math.atan2(moveY,moveX);
          pr.homingPosition={x:next.x,y:next.y};pr.previousTarget=worldTarget;
          at={x:next.x,y:next.y*groundScale};k=next.hit?1:0;
        }
        if (pr.flightOrbit) {
          var orbitAt = orbitPoint(pr.flightOrbit, pr.t);
          at = {x:orbitAt.x,y:orbitAt.y*groundScale};
          pr.facing = Math.atan2(orbitAt.vy*groundScale, orbitAt.vx);
        }
        var movingDimensions = pr.dimensions;
        if (pr.flightOrbit) {
          var fo = pr.flightOrbit, distance = Math.min(fo.length, fo.speed * pr.t);
          movingDimensions = Object.assign({}, pr.dimensions, {particleOrigin:{
            x:fo.origin.x + Math.cos(fo.heading)*distance,
            y:(fo.origin.y + Math.sin(fo.heading)*distance)*groundScale
          }});
          var angle = fo.phase + fo.spin * Math.min(pr.t, fo.length/fo.speed);
          pr.facing = Math.atan2(Math.cos(angle)*fo.spin*groundScale, -Math.sin(angle)*fo.spin);
        }
        if (pr.thrustBody) {
          var distance = pr.thrustLength * k;
          var tailDistance = Math.max(0, distance - pr.thrustBody);
          at = {x:pr.from.x+Math.cos(pr.facing)*tailDistance,y:pr.from.y+Math.sin(pr.facing)*tailDistance};
          movingDimensions = {scaleX:pr.dimensions.scaleX*Math.min(1,distance/pr.thrustBody),scaleY:pr.dimensions.scaleY};
        }
        var wantFacing = k >= 1 && pr.holdSec > 0 && isNum(pr.holdAngle) ? pr.holdAngle : curveHeading(pr.from, ctrl, to, pathK);
        if(!pr.flightOrbit && !(pr.homingSpeed>0))pr.facing = pr.arcHeight > 0 ? curveHeading(pr.from, ctrl, to, pathK) : approachAngle(pr.facing, wantFacing,
          step, tuning(pr.ref.presetId,'facingTau'));
        var alive = moveRef(pr.ref, Object.assign({
          position: { x: at.x, y: at.y },
          rotation: pr.facing
        }, movingDimensions), pr.mult);
        if (!alive || (pr.holdSec > 0 ? pr.t >= pr.dur + pr.holdSec : k >= 1) || (pr.soulId && pr.t>=pr.soulLife)) {
          /* 抵達時的航向留給連鎖的下一段接手（見 playProjectile 的 enterAngle）。 */
          if (k >= 1 && pr.targetId) arrivals[pr.targetId] = { angle: pr.facing, at: clock };
          if (alive) {
            if (k >= 1 && pr.settleTail) finishRef(pr.ref, { settleToOrigin: true });
            else (pr.knifeTail ? finishRef : stopRef)(pr.ref);
          }
          projectiles.splice(i, 1);
        }
      }

      Object.keys(soulOrbits).forEach(function(id) {
        var o=soulOrbits[id];o.t+=step;
        if(o.t>=o.dur){stopSoul(id,true);return;}
        var centre=footOf('pv-float'),angle=o.angle+o.spin*o.t;
        moveRef(o.ref,Object.assign({position:{x:centre.x+Math.cos(angle)*o.r,y:centre.y+Math.sin(angle)*o.r},
          rotation:angle+Math.PI/2},o.dimensions),profile.scale);
      });

      /* 使用每幀已插值的實體座標，電弧前端抵達時仍落在移動目標上。 */
      for (var bi = trackingBeams.length - 1; bi >= 0; bi--) {
        var beam = trackingBeams[bi];
        if (beam.reflectionKey && (beam.expiresAt <= clock ||
            !chainTargetsAlive([beam.reflectionSource,beam.toId]))) {
          stopRef(beam.ref); trackingBeams.splice(bi,1); continue;
        }
        var beamFrom = beam.travel > 0 ? beam.from : (beam.fromId ? ctx.posOf(beam.fromId) : ctx.playerPos());
        var beamTo = ctx.posOf(beam.toId);
        if (ctx.chainPoint) {
          beamFrom = beam.travel > 0 ? beam.from : (ctx.chainPoint(beam.fromId || 'pv-float') || beam.from);
          beamTo = ctx.chainPoint(beam.toId) || beam.to;
          if (!beamFrom || !beamTo) {
            stopRef(beam.ref); trackingBeams.splice(bi, 1); continue;
          }
        }
        if(beam.chaseSpeed>0 && homingStep) {
          var targetWorld={x:beamTo.x,y:beamTo.y/groundScale};
          if(!beam.arrived) {
            var nextHead=homingStep(beam.position,beam.previousTarget,targetWorld,beam.chaseSpeed,step);
            var hx=nextHead.x-beam.position.x,hy=nextHead.y-beam.position.y;
            var advanced=Math.hypot(hx,hy);
            if(advanced>1e-9)beam.heading=Math.atan2(hy,hx);
            beam.travelled+=advanced;beam.position={x:nextHead.x,y:nextHead.y};beam.previousTarget=targetWorld;
            beam.arrived=nextHead.hit;
          } else beam.drain+=beam.chaseSpeed*step;
          if(beam.drain>=beam.worldBody) {stopRef(beam.ref);trackingBeams.splice(bi,1);continue;}
          var ux=Math.cos(beam.heading),uy=Math.sin(beam.heading),projection=Math.hypot(ux,uy*groundScale);
          var tailOffset=beam.drain-beam.worldBody;
          moveRef(beam.ref,{
            position:{x:beam.position.x+ux*tailOffset,y:(beam.position.y+uy*tailOffset)*groundScale},
            rotation:Math.atan2(uy*groundScale,ux),scaleX:beam.worldBody*projection/beam.width,scaleY:beam.worldBody*projection/beam.width,
            clipX:{min:Math.max(0,beam.worldBody-beam.travelled-beam.drain)/beam.worldBody*beam.width,
              max:(beam.worldBody-beam.drain)/beam.worldBody*beam.width,taper:beam.width*tuning(beam.ref.presetId,'tipTaper')}
          },1);
          continue;
        }
        if (beam.arrived) beamTo=beam.to;
        beam.from = {x:beamFrom.x,y:beamFrom.y}; beam.to = {x:beamTo.x,y:beamTo.y};
        var bdx = beamTo.x - beamFrom.x, bdy = beamTo.y - beamFrom.y;
        var distance = Math.max(1, Math.sqrt(bdx * bdx + bdy * bdy));
        var progress = beam.travel > 0 ? (clock - beam.startedAt) / beam.travel : 0;
        var head = progress > 1 ? distance + (clock-beam.startedAt-beam.travel)*beam.speed : distance * progress;
        if(beam.travel > 0 && progress >= 1)beam.arrived=true;
        if (beam.travel > 0 && head >= distance + beam.body) {
          stopRef(beam.ref); trackingBeams.splice(bi, 1); continue;
        }
        var bodyLength = beam.travel > 0 ? beam.body : distance;
        var offset = beam.travel > 0 ? (head-bodyLength)/distance : 0;
        if (!moveRef(beam.ref, {
          position: {x:beamFrom.x + bdx * offset, y:beamFrom.y + bdy * offset}, rotation: Math.atan2(bdy, bdx),
          scaleX: bodyLength / beam.width,
          clipX: beam.travel > 0 ? {
            min:Math.max(0,bodyLength-head)/bodyLength*beam.width,
            max:Math.min(bodyLength,distance-head+bodyLength)/bodyLength*beam.width,
            taper:beam.width*tuning(beam.ref.presetId,'tipTaper')
          } : null,
          scaleY: beam.travel > 0 ? bodyLength / beam.width : profile.scale
        }, 1)) trackingBeams.splice(bi, 1);
      }

      /* 跟隨玩家的施放特效 */
      for (var f = follows.length - 1; f >= 0; f--) {
        var fo = follows[f];
        if (fo.requireVisible && ctx.chainPoint && !ctx.chainPoint(fo.key)) { stopRef(fo.ref); follows.splice(f, 1); continue; }
        var live = moveRef(fo.ref, { position: fo.body ? ctx.posOf(fo.key) : footOf(fo.key) }, fo.mult);
        if (!live || fo.until <= clock) {
          if (live && fo.until <= clock) stopRef(fo.ref);
          follows.splice(f, 1);
        }
      }

      /* 狀態光環跟著實體走；代表範圍的光環在半徑改變時平滑補間。 */

      Object.keys(auras).forEach(function (k) {
        var a = auras[k];
        if (a.expireAt <= clock) { stopRef(a.ref); delete auras[k]; return; }
        if (!a.fitOffset) {
          var tau = tuning(a.presetId, 'auraTau');
          var auraK = step > 0 ? (tau > 0 ? 1 - Math.exp(-step / tau) : 1) : 0;
          a.sx += (a.tsx - a.sx) * auraK;
          a.sy += (a.tsy - a.sy) * auraK;
        }
        if (!moveRef(a.ref, auraTransform(a), a.mult)) delete auras[k];
      });

      updateOrbits(step);

      updateGrounds(step);

      rtFx.update(step);
      if (rtAir !== rtFx) rtAir.update(step);
      if (rtEnemyAir !== rtAir) rtEnemyAir.update(step);
      if (rtBillboard !== rtAir) rtBillboard.update(step);
      if (rtActorFront !== rtFx) rtActorFront.update(step);
      rtZone.update(step);
    }

    /* 只收「持續場域」：場域與環繞場域的權威都在模擬層的執行期狀態
       （SKILL2_RT），顯示層本身沒有「現在還在不在」的資訊，只能靠
       模擬層不斷重送來續命。玩家倒地時那一批執行期狀態是被整批清掉的
       （js/combat.js onPlayerFieldDeath → resetSkillRT），之後不會再有人續命——
       留著只是等各自的顯示壽命自己走完，畫面上就是「人已經倒了，岩甲的石板還在繞」。
       飛行物、受擊爆點與狀態光環不在此列：前兩者本來就是一次性的，
       狀態光環另有 syncStatuses 逐張快照對帳。 */
    function clearFields() {
      for (var rb = trackingBeams.length - 1; rb >= 0; rb--) {
        if (trackingBeams[rb].reflectionKey) {
          stopRef(trackingBeams[rb].ref); trackingBeams.splice(rb,1);
        }
      }
      Object.keys(soulOrbits).forEach(function(id){stopSoul(id,false);});
      if (rtFx.clearTails) rtFx.clearTails();
      if (rtAir !== rtFx && rtAir.clearTails) rtAir.clearTails();
      if (rtBillboard !== rtAir && rtBillboard.clearTails) rtBillboard.clearTails();
      if (rtActorFront !== rtFx && rtActorFront.clearTails) rtActorFront.clearTails();
      projectiles.filter(function(p){return p.soulId;}).forEach(function(p){stopSoul(p.soulId);});
      Object.keys(orbits).forEach(stopOrbit);
      Object.keys(grounds).forEach(function (k) {
        stopRef(grounds[k].ref);
        delete grounds[k];
      });
    }

    function clear() {
      soulOrbits=Object.create(null);
      projectiles.length = 0;
      follows.length = 0;
      trackingBeams.length = 0;
      chainEffects.length = 0;
      pending.length = 0;
      hitLive = Object.create(null);
      hitLast = Object.create(null);
      hitAll.length = 0;
      arrivals = Object.create(null);
      Object.keys(orbits).forEach(stopOrbit);
      grounds = Object.create(null);
      auras = Object.create(null);
      rtFx.stopAll();
      if (rtAir !== rtFx) rtAir.stopAll();
      if (rtEnemyAir !== rtAir) rtEnemyAir.stopAll();
      if (rtBillboard !== rtAir) rtBillboard.stopAll();
      if (rtActorFront !== rtFx) rtActorFront.stopAll();
      rtZone.stopAll();
    }

    /* 單獨播放一份 Preset，由呼叫端自己逐幀移動、結束時收掉（BOSS 常駐特效、噴火、飛行物：js/boss-oni-fx.js）。
       座標是畫面座標，同 ctx.posOf；一般特效層與實體同在一個深度排序容器，
       params.depthY（畫面座標的腳底 Y）決定它在角色前（大於）或後（小於）——不給就依特效原點的 Y，原點在身體上方時會被角色蓋住。
       回 null＝播不出來（沒有 Preset 或超出 budget）；move 回 false＝已被 Core 收掉。 */
    function playFree(presetId, params, layer) {
      var ref = play(layer === 'zone' ? rtZone : rtFx, presetId, params || {}, 1);
      if (!ref) return null;
      return {
        move: function (p) { return moveRef(ref, p, 1); },
        finish: function (opts) { finishRef(ref, opts); },
        stop: function () { stopRef(ref); }
      };
    }

    function destroy() {
      clear();
      rtFx.destroy();
      if (rtAir !== rtFx) rtAir.destroy();
      if (rtEnemyAir !== rtAir) rtEnemyAir.destroy();
      if (rtBillboard !== rtAir) rtBillboard.destroy();
      if (rtActorFront !== rtFx) rtActorFront.destroy();
      rtZone.destroy();
    }

    return {
      registerPresets: registerPresets,
      has: has,
      playFree: playFree,
      tryPlay: tryPlay,
      syncStatuses: syncStatuses,
      update: update,
      clearFields: clearFields,
      clear: clear,
      destroy: destroy,
      /* 效能模式：把命中類密度固定在下限（併發上限、限頻、全場上限、拖尾密度都依它換算）。
         與自適應不同，不等畫面吃緊才介入；關掉後回到自適應。測試塞的調節器沒有 lock 就略過。 */
      setPerfMode: function (on) {
        perfOn = !!on;
        if (governor.lock) governor.lock(on);
        /* 同屏混合 sprite（加亮／濾色）疊起來是填色量的主要來源：效能模式把四個 Runtime 的預算壓低。 */
        var fxB = on ? PERF_FX_BUDGET : FX_BUDGET, zoneB = on ? PERF_ZONE_BUDGET : ZONE_BUDGET;
        [rtFx, rtAir, rtEnemyAir, rtBillboard, rtActorFront].forEach(function (rt) { if (rt.setBudget) rt.setBudget(o.fxBudget || fxB); });
        if (rtZone.setBudget) rtZone.setBudget(o.zoneBudget || zoneB);
      },
      stats: function () {
        return {
          presets: Object.keys(known).length,
          projectiles: projectiles.length,
          grounds: Object.keys(grounds).length,
          orbits: Object.keys(orbits).length,
          soulOrbits: Object.keys(soulOrbits).length,
          auras: Object.keys(auras).length,
          pending: pending.length,
          played: counters.played, skipped: counters.skipped, missing: counters.missing,
          dropped: counters.dropped,
          /* 命中類密度控制：quality＝目前密度（1＝不介入）、hitCap＝目前預設 K、
             capped／thinned＝累計被略過的命中特效／少發粒子的命中特效（診斷疊層取差值算每秒） */
          quality: governor.quality(), hitCap: hitCapNow(null), capped: counters.capped, thinned: counters.thinned,
          /* 第二輪：throttled＝被限頻／全場上限擋下的命中特效（已含在 capped 裡）、
             trailThinned＝拖尾變疏的飛行子彈、hitLive＝全場目前存活的命中特效數 */
          throttled: counters.throttled, trailThinned: counters.trailThinned, hitLive: hitAll.length,
          fx: rtFx.stats(), zone: rtZone.stats(), air: rtAir.stats(), billboard: rtBillboard.stats(), enemyAir: rtEnemyAir.stats(), actorFront: rtActorFront.stats()
        };
      }
    };
  }

  /* ---------------------------------------------------------------
     瀏覽器端組裝：收集表格引用到的 preset id → fetch → 建 Pixi backend
     --------------------------------------------------------------- */

  /* 表格是唯一來源，因此要載哪些 preset 由表格決定，不另外維護一張清單。 */
  function collectPresetIds() {
    var ids = Object.create(null);
    function take(vfx) {
      if (!vfx || typeof vfx !== 'object') return;
      for (var k in vfx) if (vfx[k]) ids[vfx[k]] = true;
    }
    function takeDeep(v) {
      if (!v) return;
      if (typeof v === 'string') { ids[v] = true; return; }
      if (typeof v !== 'object') return;
      for (var k in v) takeDeep(v[k]);
    }
    if (typeof SKILLS2 !== 'undefined' && SKILLS2) {
      for (var g in SKILLS2) {
        var grp = SKILLS2[g];
        if (!grp) continue;
        (grp.tiers || []).forEach(function (t) { take(t && t.vfx); take(t && t.triggerVfx); });
        (grp.ult || []).forEach(function (u) { take(u && u.vfx); take(u && u.triggerVfx); });
      }
    }
    if (typeof STATUS !== 'undefined' && STATUS) {
      for (var st in STATUS) take(STATUS[st] && STATUS[st].vfx);
    }
    if (typeof VFX_COMBAT_DEFAULTS !== 'undefined') takeDeep(VFX_COMBAT_DEFAULTS);
    if (typeof SG_SKYFALL_MARKS !== 'undefined') take(SG_SKYFALL_MARKS);
    // 敵人專用技能（Skills2 表類別＝enemy → ENEMY_SKILLS2）：本體與觸發兩組特效，以及 fx.presets 額外列的 Preset
    if (typeof ENEMY_SKILLS2 !== 'undefined' && ENEMY_SKILLS2) {
      for (var eid in ENEMY_SKILLS2) {
        var es = ENEMY_SKILLS2[eid];
        if (!es) continue;
        take(es.vfx); take(es.triggerVfx);
        if (es.fx && Array.isArray(es.fx.presets)) es.fx.presets.forEach(function (p) { if (p) ids[p] = true; });
      }
    }
    return Object.keys(ids);
  }

  /* vfx/presets/*.json 與 vfx/shipped-assets.json 是**資料**，不是被 index.html
     的 ?v= 管到的程式。改了資料卻沒換這個版號，測試者的瀏覽器會繼續吃快取裡的
     舊 preset——回報的現象會與 repo 裡的內容完全對不起來，而且查不出原因。
     ⚠️ 動到 vfx/presets 或 shipped-assets.json 時，這一行要一起改。 */
  var DATA_VERSION = '20261214-invasion-vfx-v3';

  function loadPresets(ids, base) {
    var prefix = (base || 'vfx/presets') + '/';
    /* 網路暫時不通（分頁剛被喚醒時常見）或伺服器 5xx 才重試；404 是表格引用了不存在的檔，
       重試沒有用。少載一份 preset 不會報錯、只會讓那個特效靜默不出現，所以值得多試幾次。 */
    function fetchOne(id, left) {
      return fetch(prefix + id + '.json?v=' + DATA_VERSION, { cache: 'no-store' })
        .then(function (r) {
          if (r.ok) return r.json();
          if (r.status >= 500 && left > 0) return retryLater(id, left);
          return null;
        })
        .catch(function () { return left > 0 ? retryLater(id, left) : null; });
    }
    function retryLater(id, left) {
      return new Promise(function (res) { setTimeout(res, 800); }).then(function () { return fetchOne(id, left - 1); });
    }
    return Promise.all(ids.map(function (id) { return fetchOne(id, 2); })).then(function (list) {
      return list.filter(function (p) { return p && p.id; });
    });
  }

  function registerStartupPresets(adapter, presets) {
    var next = 0;
    var now = typeof performance !== 'undefined' ? function () { return performance.now(); } : Date.now;
    function batch() {
      var deadline = now() + 4;
      var end = Math.min(presets.length, next + 8);
      while (next < end) {
        var preset = presets[next++];
        // 保留逐份錯誤隔離與註冊順序。單份完成後才讓出畫格。
        try { adapter.registerPresets([preset]); }
        catch (e) { console.error('[vfx-runtime] preset「' + preset.id + '」註冊失敗，已略過：', e && e.message ? e.message : e); }
        if (now() >= deadline) break;
      }
      if (next === presets.length) return adapter;
      return new Promise(function (resume) { setTimeout(resume, 0); }).then(batch);
    }
    return batch();
  }

  /* battle-renderer 在 init 成功之後呼叫；回傳 Promise<adapter | null>。
     任何一步失敗都回 null——顯示層會整批退回舊畫法，不會半殘。 */
  function boot(o) {
    var opts = o || {};
    if (typeof VFXCore === 'undefined' || typeof VFXPixiBackend === 'undefined') return Promise.resolve(null);
    return fetch((opts.shippedUrl || 'vfx/shipped-assets.json') + '?v=' + DATA_VERSION, { cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (index) {
        if (!index) return null;
        var resolver = VFXCore.createIndexResolver(index, index.baseUrl || 'images/vfx/assets');
        var adapter = create({
          resolver: resolver,
          /* projectSceneTransform：場景層裡標了 perspective: false 的圖層要就地抵銷畫面透視
             （見 battle-renderer）。沒給就是不補償——編輯器與測試本來就沒有畫面透視。 */
          fxBackend: VFXPixiBackend.createBackend({ container: opts.fxContainer, depthSort: true,
            depthParent: opts.fxDepthContainer, projectTransform: opts.projectSceneTransform }),
          actorFrontBackend: opts.actorFrontContainer ? VFXPixiBackend.createBackend({container:opts.actorFrontContainer,
            depthSort:true,projectTransform:opts.projectActorFrontTransform || opts.projectSceneTransform}) : null,
          // 場域與狀態特效按畫面 Y 與角色交錯；固定留在 presetZone 會全部蓋到角色後面。
          zoneBackend: VFXPixiBackend.createBackend({ container: opts.zoneContainer, depthSort: true,
            depthParent: opts.fxDepthContainer, projectTransform: opts.projectSceneTransform }),
          airBackend: opts.airContainer ? VFXPixiBackend.createBackend({container:opts.airContainer, depthSort:true,
            depthBackContainer:opts.airBackContainer, depthSplitY:opts.airDepthSplitY,
            projectTransform:opts.projectAirTransform}) : null,
          enemyAirBackend: opts.enemyAirContainer ? VFXPixiBackend.createBackend({container:opts.enemyAirContainer,
            depthSort:true,projectTransform:opts.projectAirTransform}) : null,
          billboardBackend: opts.billboardContainer ? VFXPixiBackend.createBackend({container:opts.billboardContainer, depthSort:true,
            depthBackContainer:opts.airBackContainer, depthSplitY:opts.airDepthSplitY,
            projectTransform:opts.projectBillboardTransform}) : null,
          ctx: opts.ctx,
          groundScale: opts.groundScale
        });
        var ids = Array.from(new Set(collectPresetIds().concat(opts.presetIds || [])));
        return loadPresets(ids, opts.presetBase).then(function (presets) {
          // 資料一次抵達時分批註冊，讓背包和戰場在批次之間繼續產生畫格。
          return registerStartupPresets(adapter, presets);
        });
      })
      .catch(function (err) {
        console.warn('[vfx-runtime] boot 失敗：', err && err.message ? err.message : err);
        return null;
      });
  }

  return {
    sampleSkyEntry: sampleSkyEntry,
    create: create,
    createDensityGovernor: createDensityGovernor,
    DENSITY: DENSITY,
    boot: boot,
    collectPresetIds: collectPresetIds,
    loadPresets: loadPresets,
    primaryRoleOf: primaryRoleOf,
    resolveSizing: resolveSizing,
    screenSpaceSpec: screenSpaceSpec,
    sampleOrbitMember: sampleOrbitMember,
    SIZE_DEFAULTS: SIZE_DEFAULTS,
    NOMINAL: {
      radius: NOMINAL_RADIUS, rectW: NOMINAL_RECT_W, rectH: NOMINAL_RECT_H,
      beam: NOMINAL_BEAM, lance: NOMINAL_LANCE, lanceWidth: NOMINAL_LANCE_W, orb: NOMINAL_ORB
    }
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = VFXRuntime;
}
