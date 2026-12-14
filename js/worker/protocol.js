'use strict';
/* ============ Worker 協議（單一資料來源） ============
   主執行緒與模擬 Worker 之間的唯一契約。三方協作期間，任何人不得在此檔以外
   自行定義訊息型別或指令名稱；需要新增一律由 Claude 改本檔並同步 docs/WORKER_PROTOCOL.md。

   本檔必須能在三種環境載入且行為一致：
     1. 主執行緒 <script src="js/worker/protocol.js">
     2. Worker    importScripts('protocol.js')
     3. Node 測試 vm.runInContext / require

   因此：只用 ES5 語法、只掛全域、不碰 DOM、不碰 localStorage。
   說明文件：docs/WORKER_PROTOCOL.md（與本檔同步，衝突時以本檔為準）。 */

/* v30（2026-09-12 水彈拋物線）：vfx 新增可選 arcM（正有限數，單位米）；缺省維持既有直線/退化行為。
   v28（2026-09-09 持續場域）：vfx 新增可選 field，與 ground 地面提示分離；舊 ground 相容。
   v27（2026-09-03 狀態每跳的 Preset 特效）：VFX 事件新增可選旗標 presetOnly。
   帶著它的事件只有 VFX Preset 端畫得出來（狀態表的「作用特效」），顯示層沒有接上
   Preset Runtime 時必須整則忽略，而不是退回泛用畫法——DoT 每秒跳兩次，
   退回泛用受擊爆點會變成滿畫面的火花。26 → 27。
   v26（2026-09-03 VFX Preset 化）：VFX 事件新增可選欄位 vfx＝{ cast, attack, projectile, hit, ground }
   （角色 → vfx/presets/<id>.json 的 preset id），值來自技能表／狀態表新增的特效欄
   （config/CSV/Skills2.csv 五欄；Status.csv 三欄），由發送端（sgEmitVfx／sgEmitPlayerVfx）依「這一發屬於表上哪一列」帶出。顯示層（Runtime Adapter）
   有 vfx 就播 Preset、沒有就退回既有的程式畫法；舊事件缺此欄位＝完全沿用舊畫法。
   fxKind／variant 仍然決定行為與時序（飛行、落下、跟隨、持續），vfx 只決定「長什麼樣」。
   v25（2026-08-26 火狩圈距與火神降臨）：VFX 環形 area 再新增 rGrowTo／rGrowSec
   （這一道環的半徑在幾秒內長到幾倍）——【烈陽星環】把火狩體積放大時，
   內外圈的間距要照同一個比例拉開，否則兩圈的火狩會疊在一起。
   同一批新增 aura 變體 firegod-aura（玩家錨定、逐幀跟隨的領域光環）與
   projectile 變體 firehunt-ring（翻轉中的火焰圓環）；變體本身依 v17 的規則不必動協議，
   但那兩個「成長」欄位是模擬層實際判定用的幾何，故照 v22／v24 的前例列進來。
   v24（2026-08-25 火狩超神進化）：VFX 環形 area 新增五個可選欄位——
   growMax／spiral／spiralLag（螺旋外擴的上限半徑、是否每團各自外擴、相鄰兩團的出生間隔）
   與 orbGrowTo／orbGrowSec（環繞體體積在幾秒內長到幾倍）。這五個與既有的 grow 同一類：
   都是**模擬層實際判定用的數字**，顯示層照抄即可；舊事件缺少時退化成 0／1＝改造前的畫法。
   v22（2026-08-17 火狩 VFX 速度同步）：VFX 環形 area 新增可選 spinRate（弧度／秒），
   讓主執行緒畫面沿用模擬層實際旋轉速度；舊事件仍可用 spin 方向退化。
   v21（2026-08-16 新版技能一鍵滿級與重置）：新增指令 skill2.max／skill2.delete，90 → 92。
   v20（2026-08-15 技能視覺事件低延遲傳遞）：新增 Worker → 主執行緒的 visual 訊息，
   只承載技能施放飄字與重要 VFX；一般日誌、資源與面板仍隨 tick 合批。
   v19（2026-08-13 新版主動技能系統）：新增指令 skill2.learn／skill2.downgrade
   （6 群組 × 7 階的新版技能——升級花金幣、階層循序解鎖；定義表 SKILLS2 在共載檔
   js/skills2.js，兩端讀同一張表，故名稱／說明／費用公式**不進協議**；skills 面板
   快照新增 skills2 欄位＝{ tierMax, levels }，僅投影會變動的各階等級），88 → 90。
   v18（2026-08-05 主線任務系統）：PANEL_KEYS 新增 task（任務總覽投影）；
   TICK_VIEW_KEYS 新增 taskIdx / taskProg / taskReady（戰鬥區任務快捷列用的三個純量，
   任務名稱與獎勵文字由主執行緒讀共載的 TASKS 表——js/data.js，不隨 tick 傳送）；
   新增指令 task.claim（領取當前任務獎勵並前進到下一個），87 → 88。
   v17（2026-08-04 戰鬥特效酷炫化）：VFX 事件新增 elem / cat / variant / delayMs 四個
   可選欄位（見 EVENT_KINDS.VFX 註解）；fxKind 新增 curse（敵身詛咒）、chain（連鎖雷鏈）、
   impact（純受擊）三種原型。普攻與天罰開始經由 VFX 事件送出特效。
   v16：新增 newforge.upgradePart（熔爐零件升級），86 → 87
   v15（2026-08-02 詞條規則外送）：equip 面板新增 affixRules（每種詞條的可用部位與
   品質門檻，取自 AFFIX_POOL）。任何「想洗出某條詞條」的一方不必再自己抄一份部位清單。 */
// v31：cleave-ring 以 area 圓心／半徑及 travelMs 表示原地向外擴張的一道刀波。
// v32：飛刀 area.knifeFlight 攜帶 sourceX/Y、x/y 及可空 controlX/Y；knifeImpact 為權威命中位置。
// v33：追魂刃 area.soulId/soulMode/soulLife 串接飛行、返回、環繞與消失；orbitR/Angle/Spin 描述待機。
// v34：header／equip 的 passivePanel 提供裝配被動結算值；装卸技能同步刷新面板。
/* v35：battle.field.player._sgRevival 可選 {startAt,endAt}，GT 秒；非死亡、站姿升空復甦。 */
/* v36（2026-09-22 主角換成 8 方向騎士）：新增事件種類 act（EVENT_KINDS.ACT）＝角色動作，
   目前只有 act:'cast'（技能開始施放）。舊主執行緒不認得的事件種類一律略過，所以向下相容。 */
/* v37：vfx.area.flightOrbit = {origin:{x,y}|null, heading, speed, length, radius, phase, spin}。
   全為未投影世界幾何；速度為世界單位／秒，角度為弧度、spin 為弧度／秒。
   中心直線飛行加成員公轉；缺省沿舊路徑，origin=null 僅無座標高塔取畫面起點。 */
/* v38：battle 面板新增 rebirthCharges（整數或 null），只投影逆轉乾坤的實際可用復活次數。 */
/* v39：可選 vfx.area.chainId（連鎖閃電同一條鏈的識別）。
   v40（2026-09-29 舊版技能系統移除）：刪除 skill.learn／maxUpgrade／downgrade／delete／fuse／deleteFusion
   與參數型別 'ids'（僅融合技使用）；TICK_VIEW_KEYS 移除 magicScroll；skills 面板投影只剩
   loadout／loadoutSize／skills2／mastery。指令表 93 → 87。 */
/* v41（吸血／吸魔改定值）：passivePanel 移除 hpDrainBase／mpDrainBase／hpDrain／mpDrain；
   lifesteal／manaSteal 改為套用汲取倍率後「每次回復的定值」（不再是百分比，也不再依每秒回復換算）。
   主執行緒讀欄位一律帶 fallback，舊快照缺欄時退回基礎值。 */
/* v42：skill2.ultSwitch 原子重選；fromOpt／fromLv／cost 釘住使用者確認內容。 */
/* v45（2026-10-06 符文真言）：新增指令 rune.socket／rune.compose／rune.composeAll／rune.dismantle（87 → 92 之外的 4 條，88 → 92）。
   符文是獨立素材 G.player.runes = { 符文id: 數量 }，鑲在既有鑲孔（item.sockets 的 { rune: id }）；
   取下沿用 gem.unsocket。gems 面板新增 runes 欄位（符文庫存）。符文真言是衍生狀態，不進存檔、不進協議。 */
/* v46（2026-10-07 符文取代附魔）：符文改鑲在裝備專屬的符文孔 it.runes（最多 4 孔，取代附魔欄位），不再與寶石共用 item.sockets；
   新增 rune.unsocket(itemId, index)（取下符文，原本借用 gem.unsocket 的分流作廢），指令數 92 → 93。
   附魔指令（item.enchant／item.removeEnchant）保留但附魔功能已關閉（data.js ENCHANT_ENABLED），呼叫會回「附魔功能已關閉」。 */
/* v47：battle.skillTimers 投影技能列的權威時鐘；不改 skillCds 或存檔。 */
/* v49（2026-10-08 符文刻印／抹除）：rune.unsocket 改為 rune.erase(itemId, index)——抹除已刻印的符文：扣裝備碎片與附魔精華，符文消失不退還，孔恢復為空。指令數不變（93）。
   「刻印」沒有新指令：UI 先在本機暫存要放的符文，按刻印才逐顆送 rune.socket(itemId, runeId, index)。 */
/* v48（2026-10-07 符文真言隱藏）：gems 面板新增 runewordSeen = { 真言id: 1 }（G.player.runewordSeen，成形過的符文真言）。
   主執行緒據此決定圖鑑顯示配方與效果或問號；舊快照缺欄時一律視為都沒激活。指令數不變。 */
/* v50（2026-10-08 BOSS 配置鎖）：UI／Worker 共用 bossFightBlocksCommand；
   戰中拒絕配置變更，沿用既有錯誤封包，指令數／參數／快照與存檔格式不變。 */
/* v53（2026-10-17 寶石共鳴）：新增指令 gem.resonanceSocket／resonanceUnsocket／resonanceUpgrade（94 → 97）；
   gems 面板新增 resonance＝{ holes }（G.player.resonance，存檔欄位同名；舊快照缺欄視為空）。 */
/* v55（2026-10-18 寶石工坊）：保留v54潛力移除，新增gem.dismantleSlots九宮格原子拆解（93→94）；
   無損回前一階，預覽及產出沿共用合成逆配方，快照與存檔格式不變。 */
/* v56（2026-10-18 熔爐圖示）：newforge.furnaces[].belt[]新增可選weaponType，
   顯示層沿用正式裝備圖示；舊快照缺欄時退回部位圖示，指令／存檔不變。 */
/* v57（2026-10-18 輸送帶移動）：belt[]新增id，furnaces[]新增cycleDurationSec／cycleRemainingSec；
   只供顯示插補，拆解時機／速度／存檔與指令不變，舊快照按外觀退化。 */
/* v58（2026-10-18 符文資訊）：gems.runewordSeen 涵蓋成功成形或封魔塔通關永久解鎖；結構與指令不變。 */
/* v59（飛彈剎停齊射）：area新增可選brake、holdSec、holdAngle、startAngle。
   brake使用三次ease-out停駐；holdSec是到達後停留秒數；角度皆為判定平面弧度。
   缺省保持原飛行；elite-missile-flight固定落點、粒子按真實時間播放。 */
// v60：skills.skills2.points 投影熟練度總點數、已投資與可用點數。
// v61：完整裝備快照可帶 legendaryEquipOrder；stats 可帶 blockDmgRedCap。
// v62：skills2.points.total 包含超支舊檔成功重選後保留的投資額度，欄位與指令不變。
// v64：神鑄3秒作業／品質篩選／原子補料／連續自動，forge 7→10，總數91→94。
// v65（2026-10-31 成就系統）：PANEL_KEYS 新增 achv（成就頁投影，js/achievements.js achPanelData）；指令數不變。
// v65：內測目前轉數威能直接全滿／歸零，外服於Worker拒絕；指令93→94。
// v66：背包格投影新增 ancientForgeCount／ancientForgeOrders，精鑄上限與星星來源分色。
// v67：封魔塔自動推進設定與勝利接續下一層，tower 指令6→7。
// v68：forge.placeItem 可於精鑄／刻印原子移入目前穿戴裝備，同步equip／header。
// v69：header.systemUnlocks 與 ui.markUnlockSeen；已讀提示隨存檔保存。
// v71：太古精鑄新增可選 equipmentOrigin，成功／取消還原原套原欄，指令數不變。
// v72：神鑄rate新增materialCost／affordableStones；太古精鑄依次數與成功率級距消耗太古精華。
// v73（2026-11-06 技能音效）：vfx 事件新增可選 sfx＝{ cast, attack, projectile, hit, ground, field } 角色 → 音效 id；act 新增可選 sfx（施放音效）。
// v74：battle.tower.arena 為權威固定世界中心／範圍及法陣基準畫面；不改指令或存檔。
// v75：塔BOSS ACT 支援 attack/cast；lockMs 為整段停步動作時間，tb-float 定址敵方。
// v76：神祕商人開關指令、tower.merchant、混合商品及邀請券庫存。
// v77（2026-11-09 遺物）：新增 relic.upgrade({relicId:int})（98→99）；遺物存檔 player.relics／relicReturnUntil 隨 header.player 投影，不新增面板。
// v78：手動刷新扣邀請券，商店投影不再依賴刷新計數或時鐘。
// v79（2026-11-12 熔爐寶箱）：新增 chest.open({chestId,count})／chest.upgrade({chestId})（99→101）；newforge 面板新增 chests＝{ 編號: { lv, xp, n, on } }。
// v80：chest.open 的 equip 獎勵增加 icons＝{ images/ 下的相對圖檔路徑: 件數 }，供開箱逐件顯示。
// v81：chest.open 的 equip 獎勵改帶 items＝[{ icon, level, ancientCount, n }]，區分等級與太古星數。
// v83：tower.merchant.expiresAt 為實際時鐘截止毫秒，成功耗券重置會話時間。
// v84：飛刀 area.knifeId 串接重鎖，knifeStop 結束刀身；保留 preserveDeadTargets／loopReturn。
// v85：gem.composeAll可選toMax，一個命令將同種類自1階一路合成至最高階。
// v86：rune.composeAll可選maxCount，限制單批合成次數（1至2500）；省略仍為全部合成。
// v87：levelup新增count，傳遞本次連升級數；顯示端最多保留10次待播、每200ms一次。
// v88：chest.open的rewards逐次保留，opening為零起算箱序；依箱／輪／掉落序排列，不合併。
// v89：inv 可用 itemEvaluation:false 略過逐件 score／slots，預設仍包含兩欄。
// v90：battle.tower 與 tower.runtime 投影 bosses；額外首領以 tb-float-N 定址。
// v91：relic.upgradeAll 一次結算全部遺物，回傳各有變動的等級差（101 → 102）。
/* v92：battle.combatRating 投影目前攻防數值及生效中的效果。 */
// v93：player.adjustAttribute 批次加減或重置單項屬性，header.player 帶各詞條的已投點數。
// v94：大量 chest.open ACK 使用 rewardPack（樣板、索引、箱序、數量），Bridge 仍提供 v88 的 rewards 陣列。
// v96：inv精簡裝備新增forgeEnchantEligible，資格用Worker完整裝備計算，明細仍按需索取。
// v97：魔軍入侵以 battle.demonRealm 投影傳送門、挑戰與待領取結算。
// v98：魔軍入侵投影首波與當前關卡、離場狀態及包含熟練度和物品的結算。
var WORKER_PROTOCOL_VERSION = 98;

/* ---- 訊息型別：主執行緒 → Worker ---- */
var MSG_IN = {
  /* { save: <存檔物件|null>, now, maxRunId, safeMode?, menuPaused? }
     maxRunId 供重新開局編號用。
     safeMode（v6 新增）：跳過離線結算直接開機。離線結算是開機流程裡最容易因為
     異常存檔資料而拋錯的一段，安全模式讓玩家至少能進到遊戲裡把存檔匯出。 */
  BOOT: 'boot',
  LOAD: 'load',              // { save }  執行中讀檔：替換整份狀態（v2 新增）
  CMD: 'cmd',                // { id, name, args }
  /* { name, params? }  索取面板資料。
     params 由各面板自行定義，例如：
       inv: { detailIds?: [id, ...], full?: boolean, items?: boolean, itemEvaluation?: boolean }
     背包預設只回傳格子需要的欄位投影，不含 affixes——實測後期存檔 800 件，
     完整資料 305 KB，其中詞條就佔了六成。明細改為按 id 索取，
     由 UI 決定要哪幾件（例如可見範圍或選取項）。 */
  PANEL: 'panel',
  /* { hidden, at }
     v9 起隱藏不再改變模擬行為——分頁在背景就是在線掛機，只有整個遊戲被關掉才算離線。
     這則訊息剩下的唯一作用是讓 Worker 在切走時落地一次存檔。
     `pip`（v7 加入）已移除：它存在的唯一理由是「觀戰中要豁免背景休眠」，
     休眠機制沒了就沒有接收端；PiP 功能本身不受影響。 */
  VISIBILITY: 'visibility',
  MENU_PAUSE: 'menuPause',    // { paused: bool } 暫停整體模擬及背景工作，不改戰鬥暫停設定
  SAVE_RESULT: 'saveResult', // { token, ok, error }
  PING: 'ping'               // { t }  存活探測
};

/* ---- 訊息型別：Worker → 主執行緒 ---- */
var MSG_OUT = {
  BOOTED: 'booted',   // { snapshot, offlineSummary, notices, protocolVersion }
  TICK: 'tick',       // { view, dirty, events }
  VISUAL: 'visual',   // { events }：技能飄字／重要 VFX，低延遲獨立傳送
  PANEL: 'panel',     // { name, data }
  FULL: 'full',       // { snapshot }
  /* { token, kind, payload: { json, meta } }  請主執行緒落地存檔。
     meta 由 Worker 端以既有的 saveRecMeta() 產生（它只讀 G、不碰儲存），
     主執行緒因此不需要、也不應該再去讀自己那份可能過期的 G。 */
  PERSIST: 'persist',
  ACK: 'ack',         // { id, ok, result, error }
  ERROR: 'error',     // { where, message, stack }
  PONG: 'pong'        // { t }
};

/* ---- 面板鍵 ----
   沿用既有 UI.dirty 的命名，不得新增別名。模擬層現有 158 處 UI.dirty.* 標記
   即為髒區來源，Worker 端據此決定 tick 要附帶哪些面板資料。 */
var PANEL_KEYS = ['header', 'battle', 'equip', 'inv', 'forge', 'newforge',
                  'factory', 'tower', 'gems', 'skills', 'talents', 'task', 'achv'];

/* ---- 事件種類（一般事件隨 tick 合批；視覺事件可走 MSG_OUT.VISUAL）---- */
var EVENT_KINDS = {
  LOG: 'log',       // { msg, cls, cat }        對應 blog()
  FLOG: 'flog',     // { msg, cls }             對應 flog()
  /* nflog() 不另設種類：它在模擬層是直接呼叫 addLog('newforge-log', ...)，
     shim 已統一歸到 FLOG，UI 端只需處理一種熔爐日誌事件。 */
  LOOT: 'loot',     // { kind, ...}             對應 window.recordLoot*
  NOTICE: 'notice', // { key, text, modal }     一次性公告／改版提示
  /* { elId, text, cls, damageValue, delayMs }  戰鬥飄字。
     elId 是目標圖層的元素 id（player 事件為 tp-float／tb-float，敵人為 mv-float-N），
     由 util.js 的 playerEventFloatTarget／enemyEventFloatTarget 在 Worker 內解析完成。
     ⚠️ 不帶 ent：主執行緒原本用物件識別比對，複本永遠不相等，請改以 elId 判斷目標。
     delayMs（v11 新增，可選）：顯示端延後多久才把這則浮字畫出來。
     模擬層是一瞬間把整段傷害結算完的，但畫面上投射物要飛、多段技一段一段打——
     不延後的話數字會在子彈還沒飛到時就跳出來，多段技也會擠成一團看起來像只打一下。
     這是純顯示時序，戰鬥結算（傷害、擊殺、觸發）完全不受影響。 */
  FLOAT: 'float',
  /* { fxKind, glyph, color, targets, cells, dur, count }  技能／增益特效（v10 新增）。
     模擬層只描述「發生了什麼」，不碰任何 DOM——實際畫法完全由主執行緒的 js/vfx.js 決定。

     fxKind  特效原型：projectile 投射物／slash 斬擊／burst 爆發／beam 貫穿／
             rain 天降／aura 領域／selfBuff 我方增益／curse 敵身詛咒（v17）／
             chain 連鎖雷鏈（v17，targets 順序即彈跳路徑）／impact 純受擊（v17）。
             由技能發送端依技能資料決定；普攻與天罰由 combat.js 直接組事件。
             （欄位不能叫 kind——shim 會把事件種類寫進 event.kind，會被蓋掉。）
     targets 目標圖層 id 陣列（mv-float-N／tb-float），定址方式與 FLOAT 一致——
             同樣不得帶實體參照，理由見上。
     cells   區域類特效覆蓋的棋盤格 [{col,row}]，供 aura／rain 定位；非區域類為 null。
     dur     持續秒數（aura 用實際領域持續時間，其餘為動畫長度）。
     count   投射物／斬擊段數（僅視覺，與實際命中次數無關，上限由 UI 端夾）。
     travelMs（v12 新增）：與 targets 同順序的飛行時間陣列（毫秒）。
             投射物是**等速**飛行，時間＝我方到該目標中心的距離÷速度，所以打第 4 行
             比打第 1 行慢。固定飛行時間會讓近的子彈慢吞吞、遠的又太快。
             同一組數字也拿去當 FLOAT 的 delayMs，子彈與傷害數字因此必定同時到。
     elem（v17，可選）：元素鍵 fire/ice/lightning/poison/light/dark/earth 或 null。
             顯示層據此挑選元素化畫法（火球拖焰／冰晶碎裂／電花／毒泡／聖光／暗渦）
             與命中時的受擊特效；null 時退回 color 單色畫法。
     cat（v17，可選）：技能分類（phys/magic/def/special/fusion）或
             'basic'（普攻）／'enemy'（敵方動作），供顯示層微調風格。
     variant（v17，可選）：特效變體字串（meteor/pillar/chain/cyclone/…，清單見
             js/vfx.js 各原型的變體畫法）。顯示層不認得的 variant 一律
             退回該原型預設畫法，因此新增變體不需要動協議。
     delayMs（v17，可選）：整則特效的基礎延遲（毫秒）——追加劍氣、天罰神雷等
             「接在前一段動作之後」的特效用它錯開時刻。
     projectile（可選）：飛行物命中事件不預先補命中爆點。
     lineLength／lineWidth／laneOffsets／directionCount／angle（可選）：突刺光槍／冰箭的長寬、平行道、方向數與世界方位。
     bodyLength（v43，可選）：飛行物本體長度，正有限數、世界單位；與lineWidth一起傳遞實際體積。
       缺省維持接收端既有退化尺寸；不合法值不透傳，不改傷害判定或存檔。
     rangeScale／directionRanges（可選）：舊版迴旋斬事件的範圍倍率及四道扇形半徑，保留歷史事件相容。
     variant=cleave-ring（v31）：area.x/y 為固定發射圓心、area.r 為最終半徑，travelMs[0] 為完整擴張時長；
       delayMs 為逐道起飛延遲。第六階起使用 projectile 欄取代 attack 本體；命中由獨立 impact 事件播放。
       擴張曲線由 Skills2 第一階 radiusCurve 同步生成 Preset，模擬沿同一曲線掃過環帶且每道僅命中一次。
     area（可選）：打在地上的那塊區域，世界座標。圓形＝{ x, y, r }；
             v39：雷鏈事件可帶 area.chainId（字串）；variant=lightning-chain-end 帶相同 id，
             表示立即取消該鏈的所有飛行／尾流，targets 可為空。不影響其他鏈或命中閃光。
             雷鏈 area.homingSpeed 為世界單位／秒，逐幀追蹤移動目標；travelMs 僅作估時，抵達才命中。
             矩形（火牆等地板場域）＝{ x, y, w, h, a }（長、寬、朝向弧度）並附帶 r＝
             外接圓半徑，讓只認得圓的既有畫法仍能退化出合理尺寸。
             環形（火狩等環繞場域）＝{ x, y, r, orbR, orbs, spin, spinRate }（環繞半徑、單一環繞體
             的體積半徑、環繞體數量、旋轉方向 1／-1、角速度弧度／秒）；spinRate 可選，缺少時
             顯示層以 spin 退回預設速度；x／y 為施放當下的圓心，環繞場域
             釘在玩家身上，顯示層應以自己的玩家錨點逐幀跟隨。
             另有五個可選的成長欄位（v24）：grow（環半徑每秒外擴 px）、growMax（外擴上限）、
             spiral（1＝每一團各自從圓心往外長，形成螺旋；0＝整環一起長）、
             spiralLag（相鄰兩團的出生間隔秒數，決定螺旋張多開）、
             orbGrowTo／orbGrowSec（環繞體體積在幾秒內長到幾倍）、
             rGrowTo／rGrowSec（v25：**這一道環**的半徑在幾秒內長到幾倍；最內圈恆為 1）。
             v29 火狩可選 members＝[{ id, phase, radiusBase, companion, parentId }]：
             id 為本次施放內穩定身份；phase＝當前角度－角速度×orbitAge，radiusBase 為螺旋
             當前半徑－grow×orbitAge。orbitAge 為施放後秒數；companionGap 是兩團外緣間隙 px。
             companionPreset 來自火狩第三階 projectile。伴生角度依母體相位落後
             （當前體積直徑＋companionGap）／當前環半徑，正反轉共用同一幾何。
             members=[] 表示立即清除該圈；null／缺省維持舊均分行為。orbR 在新事件固定送出生體積，
             生成／消耗／再生補送不重播母體相位或尺寸成長。area.id 區分施放與圈索引。
             ⚠️ 環形事件的 r 送的是**出生半徑**而不是當下半徑——顯示層的節點合併鍵含半徑，
             送當下值會讓每次補送都被當成另一道環而多畫一圈。
             ⚠️ 這組數字就是模擬層實際判定的傷害範圍，顯示層不得再套第二組縮放。
     vfx（v28，可選）：{ cast, attack, projectile, hit, ground, field } 角色 → Preset id
             （vfx/presets/<id>.json），每個鍵都可省略。值來自技能表／狀態表的特效欄，
             發送端依「這一發屬於表上哪一列」帶出（
             js/skills2.js sgVfxRoles）。顯示層有這個欄位就以 VFX Core 播 Preset，
             fxKind／variant／travelMs／area 仍決定行為與時序；沒有欄位＝退回程式畫法。
             只放 id 字串，不放路徑、不放 Preset 內容。
     sfx（v73，可選）：同 vfx 的角色鍵 → 技能音效 id（js/sfx-synth.js），值來自 Skills2 的音效欄
             （js/skills2.js sgSfxRoles，解析規則同 vfx）。顯示層在該角色真正播放的那一刻發聲；沒有填值就不帶。
     presetOnly（v27，可選）：true＝這一則只有 Preset 端畫得出來，沒有接上 Preset
             Runtime 的顯示層必須整則忽略。狀態每跳（status-tick）用它：那是為了
             Preset 才新增的事件，退回泛用受擊爆點會讓每一次 DoT 跳動都閃一下。 */
  VFX: 'vfx',
  /* { act, elId, target, lockMs, sfx? }  角色動作（v36）；sfx（v73）＝Skills2「施放音效」的 id，硬直結束那一刻播。模擬層只說「發生了什麼動作」，
     姿勢與播放時序完全由顯示層決定（js/battle-renderer.js onAct）。
     act     'cast'＝開始施放技能（js/skills.js beginSkillCast：施放硬直的起點，技能共用）。
             塔BOSS另送 attack／cast，elId=tb-float 或 tb-float-N、target=tp-float；lockMs是完整動作鎖。
             超神重複施放、暴風之舞化身這類自動連發不送：每一下都播施法姿勢會一直從頭抽搐。
     elId    施放者的浮字圖層（pv-float＝野外、tp-float＝高塔），定址同 FLOAT。
     target  主要目標的圖層 id（mv-float-N／tb-float），沒有就 null；顯示層據此面向目標。
     lockMs  施放硬直毫秒數（這段期間角色站定，結束時技能才真的放出去、特效才出現）。
             顯示層用它把施法動作的「釋放」那一幀對到特效出現的那一刻；0＝特效同時出現。
     走低延遲的 visual 訊息（與 VFX 同一條），否則施法姿勢會比特效晚一個 tick。 */
  ACT: 'act',
  /* { level, count? } 玩家升級（目前等級，連升多級只送一則、帶最終等級與本次升級數）。
     count省略時視為1；特效待播最多10次，每200ms播放一次，播放中可追加至上限。
     顯示層（js/ui.js → BattleRenderer.onLevelUp、Sfx）據此播放升級音效、聚光／氣旋特效與「等級提升」大字。
     與傷害數字開關無關：關閉戰鬥數字也照常顯示。補進度（快轉）期間與 act／vfx／float 同樣靜默。
     走低延遲的 visual 訊息，音效與特效才不會比升級晚一個 tick。 */
  LEVELUP: 'levelup'
};

/* ---- 存檔落地種類（PERSIST.kind）---- */
var PERSIST_KINDS = {
  AUTO: 'auto',        // 自動存檔（每 15 秒）
  AUTO_NOW: 'autoNow', // 玩家立即存檔：直接更新auto_current並確認實際寫入
  MANUAL: 'manual',    // 手動存檔：優先寫瀏覽器存檔記錄，未連接資料夾時仍會落地
  MANUAL_FOLDER: 'manualFolder', // 明確「另存到資料夾」：未連接資料夾即視為失敗
  FOLDER: 'folder',    // 存檔資料夾同步（每 10 分鐘）
  SHUTDOWN: 'shutdown',// beforeunload / 分頁隱藏
  RESTART: 'restart'   // 重新開局：主執行緒寫入新局狀態後 reload（v2 新增）
};

/* ---- tick 高頻視圖欄位 ----
   只允許小量純量。背包、技能樹、熔爐等大型結構一律走 PANEL，不得塞進 tick。

   ⚠️ 這裡有兩個時鐘，用途不同，不可互換：

     gt    遊戲時鐘（js/util.js 的 GT）。**戰鬥暫停時停住**，那是它的語意——
           它衡量的是「打了多久」，給玩家看的。
     simT  模擬時鐘（js/worker/sim.worker.js 的 SIM_T，v14 新增）。每一步都前進，
           暫停照走。它衡量的是「模擬跑了多久」。

   為什麼需要第二個：暫停期間 simStep 仍在跑 factoryTick / newForgeTick / forgeTick，
   狀態有在動，但 gt 完全不動。任何想用時間軸把兩次執行對齊的東西——真人軌跡重播
   （scripts/sim/trace.js）、瀏覽器↔headless 交叉驗證（scripts/cross_check.js）——
   拿 gt 當軸就會在暫停那一段整批錯開，而且分岔點會出現在暫停之後好幾秒，看起來像別的原因。 */
var TICK_VIEW_KEYS = ['gold', 'scrap', 'essence', 'dust', 'ancientEssence', 'soulOrigin',
                      'demonSeed', 'gems', 'books', 'level', 'xp', 'xpMax', 'hp', 'hpMax',
                      'mp', 'mpMax', 'shield', 'stage', 'zone', 'gt', 'simT', 'paused',
                      'towerActive', 'forgeBusy',
                      /* 任務快捷列（v18）：taskIdx = 目前任務索引（-1 = 全部完成）、
                         taskProg = 目前進度值、taskReady = 已達成可領取。
                         目標數量與文字由主執行緒讀共載 TASKS 表，不進高頻視圖。 */
                      'taskIdx', 'taskProg', 'taskReady'];

/* ---- 指令表 ----
   fn      ：Worker 內實際呼叫的既有函式（沿用現有實作，禁止另寫平行版本）
             null 表示沒有可直接呼叫的既有函式，由 Worker 的 COMMAND_IMPL 實作
   args    ：參數型別。'?' 結尾表示可省略。
             int/num/bool/str/id/ref（寶石素材參考）/slots（寶石轉換槽陣列）/obj/any
   resolve ：需要由 id 解析成**物件**再傳給 fn 的參數名清單。
             v3 起改為逐指令白名單——v1「參數名叫 itemId 就自動解析」的慣例是錯的：
             forgePlaceItem(id) 收的是字串 id，自動解析會傳錯型別進去。
   limit   ：參數約束（enum / min / max）。型別檢查擋不住 settings key 這種列舉值，
             也擋不住負數樓層。
   dirty   ：執行後預期會髒的面板（僅供 P4 驗證與除錯，實際仍以 UI.dirty 為準）

   ---- 物件識別（v3 修正）----
   跨執行緒不能傳物件參考，對象一律用識別字串表達。但**識別方式因物件而異**，
   v1 把「一律傳 item.id」套到所有東西上是錯的：
     - 裝備、零件、融合寶石：有實例 id（`uid()` 產生）
     - 一般寶石：是 { type, level } 的計數，**根本沒有 id** → 必須傳 type + level
     - 技能、天賦、附魔書：用定義鍵（definition key），不是實例 id
     - 熔爐：id 由 nf.nextId++ 產生，是**數字**不是字串
   */
var COMMANDS = {
  /* -- 關卡與戰鬥 -- */
  'stage.go':              { fn: 'stageGo',          args: { delta: 'int' },                      dirty: ['battle', 'header'] },
  /* 一鍵衝到最高關：必須由 Worker 端判定。主執行緒用可能落後的鏡像算 best-current
     再送 delta 會有競態，玩家連點時尤其容易算錯。 */
  'stage.goMax':           { fn: 'stageGoMax',       args: {},                                    dirty: ['battle', 'header'] },
  'stage.switchZone':      { fn: 'switchZone',       args: { zoneKey: 'str' },                    dirty: ['battle', 'header'] },
  'invasion.start':        { fn: 'demonRealmStart',   args: { id: 'str' },                         dirty: ['battle', 'header'] },
  'invasion.confirm':      { fn: 'demonRealmConfirm', args: { id: 'str' },                         dirty: ['battle', 'header'] },
  'stage.setAutoAdvance':  { fn: null,               args: { on: 'bool' },                        dirty: ['battle'] },
  'combat.setPaused':      { fn: 'setCombatPaused',  args: { paused: 'bool' },                    dirty: ['battle'] },
  'combat.togglePaused':   { fn: 'toggleCombatPaused', args: {},                                  dirty: ['battle'] },

  /* -- 背包與裝備 --
     equip / unequip / salvage 都是 fn:null：UI 現行流程除了呼叫模擬層函式，還包含
     「從背包移除、替換下來的裝備退回背包」等狀態轉移。只呼叫 equipItem / doSalvage
     會複製出第二件物品。P3 必須在 Worker 端實作成單一原子操作。 */
  'item.equip':            { fn: null,               args: { itemId: 'id', slotKey: 'str?', setIndex: 'int?' }, dirty: ['equip', 'inv', 'header'] },
  'item.unequip':          { fn: null,               args: { itemId: 'id', slotKey: 'str?' },     dirty: ['equip', 'inv', 'header'] },
  'item.setLock':          { fn: null,               args: { itemId: 'id', locked: 'bool' },      dirty: ['inv', 'equip'] },
  'item.salvage':          { fn: null,               args: { itemId: 'id' },                      dirty: ['inv', 'factory', 'header', 'gems'] },
  'item.salvageBulk':      { fn: null,               args: { maxRarity: 'int?', maxLevel: 'int?', maxAncient: 'int?' }, dirty: ['inv', 'factory', 'header', 'gems'] },
  'item.upgrade':          { fn: 'manualUpgrade',    args: { itemId: 'id' }, resolve: ['itemId'],  dirty: ['inv', 'equip', 'header'] },
  'item.enchant':          { fn: 'manualEnchant',    args: { itemId: 'id', bookKey: 'str' }, resolve: ['itemId'], dirty: ['inv', 'equip', 'header'] },
  'item.removeEnchant':    { fn: 'removeEnchantAt',  args: { itemId: 'id', index: 'int' }, resolve: ['itemId'], dirty: ['inv', 'equip'] },
  /* rerollSingleAffix(it, affixKey) 是用詞條鍵定位，不是索引。
     用索引會在詞條順序變動時洗到別條。 */
  'item.rerollAffix':      { fn: 'rerollSingleAffix', args: { itemId: 'id', affixKey: 'str' }, resolve: ['itemId'], dirty: ['inv', 'equip', 'header'] },

  /* -- 寶石 --
     一般寶石沒有實例 id（是 { type, level } 計數），只有融合寶石有 id。
     v1 對所有寶石指令都要求 gemId 是錯的，這裡依實際函式簽章修正。 */
  'gem.socket':            { fn: 'socketGem',        args: { itemId: 'id', type: 'str', index: 'int?', level: 'int?' }, limit: { index: { min: 0 }, level: { min: 1 } }, resolve: ['itemId'], dirty: ['inv', 'equip', 'gems', 'header'] },
  'gem.socketFused':       { fn: 'socketFusedGem',   args: { itemId: 'id', fusedId: 'id', index: 'int?' }, limit: { index: { min: 0 } }, resolve: ['itemId'], dirty: ['inv', 'equip', 'gems', 'header'] },
  'gem.unsocket':          { fn: 'unsocketGem',      args: { itemId: 'id', index: 'int' }, resolve: ['itemId'], dirty: ['inv', 'equip', 'gems', 'header'] },
  'gem.dismantle':         { fn: 'dismantleGem',     args: { type: 'str', level: 'int' },         dirty: ['gems', 'header'] },
  'gem.dismantleSlots':    { fn: 'dismantleGems',    args: { slots: 'slots' },                    dirty: ['gems', 'header'] },
  'gem.dismantleFused':    { fn: 'dismantleFusedGem', args: { fusedId: 'id' },                    dirty: ['gems', 'header'] },
  'gem.convert':           { fn: 'convertGems',      args: { slots: 'slots', targetType: 'str' }, dirty: ['gems'] },
  'gem.compose':           { fn: 'composeGems',      args: { type: 'str', level: 'int' },         dirty: ['gems'] },
  /* 同階全部合成／全部拆解最多2500與999次；toMax逐階處理完整可合成庫存。
     逐次跨執行緒往返不可行，必須在Worker內一次跑完再回報結果。 */
  'gem.composeAll':        { fn: null,               args: { type: 'str', level: 'int', toMax: 'bool?' }, dirty: ['gems', 'header'] },
  'gem.dismantleAll':      { fn: null,               args: { type: 'str', level: 'int' },         dirty: ['gems', 'header'] },
  /* -- 符文（符文真言；js/runeword.js）--
     符文是 { 符文id: 數量 } 的計數，沒有實例 id，所以用 runeId（符文 id 字串）定位。
     符文鑲在裝備專屬的符文孔 it.runes（v46 起，與寶石鑲孔分開）：鑲嵌 rune.socket、抹除 rune.erase（v49）。 */
  'rune.socket':           { fn: 'socketRune',       args: { itemId: 'id', runeId: 'str', index: 'int?' }, limit: { index: { min: 0 } }, resolve: ['itemId'], dirty: ['inv', 'equip', 'gems', 'header'] },
  'rune.erase':            { fn: 'eraseRune',        args: { itemId: 'id', index: 'int' }, limit: { index: { min: 0 } }, resolve: ['itemId'], dirty: ['inv', 'equip', 'gems', 'header'] },
  'rune.compose':          { fn: 'composeRune',      args: { runeId: 'str' },                      dirty: ['gems'] },
  'rune.composeAll':       { fn: null,               args: { runeId: 'str', maxCount: 'int?' },    dirty: ['gems', 'header'] },
  'rune.dismantle':        { fn: 'dismantleRune',    args: { runeId: 'str' },                      dirty: ['gems', 'header'] },
  /* -- 寶石共鳴（js/gem_resonance.js）--
     孔位以版面編號定址：region 0~6（6＝中央區）、hole 0~6（0＝中心）。鑲嵌 level 省略＝取庫存中達最低階的最低一階。
     取下 index＝孔內第幾顆（中心孔可放多顆）。升級花金幣＋該孔目前鑲的寶石種類的指定階寶石。 */
  'gem.resonanceSocket':   { fn: 'socketResonanceGem',   args: { region: 'int', hole: 'int', type: 'str', level: 'int?' }, limit: { region: { min: 0 }, hole: { min: 0 }, level: { min: 1 } }, dirty: ['gems', 'header'] },
  'gem.resonanceUnsocket': { fn: 'unsocketResonanceGem', args: { region: 'int', hole: 'int', index: 'int' }, limit: { region: { min: 0 }, hole: { min: 0 }, index: { min: 0 } }, dirty: ['gems', 'header'] },
  'gem.resonanceUpgrade':  { fn: 'upgradeResonanceHole',  args: { region: 'int', hole: 'int' }, limit: { region: { min: 0 }, hole: { min: 0 } }, dirty: ['gems', 'header'] },
  'merchant.open': { fn: 'openMysteryMerchant', args: {}, dirty: ['tower', 'header', 'gems'] },
  'merchant.close': { fn: 'closeMysteryMerchant', args: {}, dirty: ['tower', 'header'] },
  /* -- 遺物（js/relic.js）：升一級，消耗下一級的升級數量件同名遺物。成功回 null，失敗回錯誤字串。
     等級會改背包上限、高塔限時等兩端共算的數值，所以 inv／tower 一起標髒。 -- */
  'relic.upgrade':         { fn: 'relicUpgrade',     args: { relicId: 'int' }, limit: { relicId: { min: 1 } }, dirty: ['header', 'inv', 'tower'] },
  'relic.upgradeAll':      { fn: 'relicUpgradeAll',  args: {},                                    dirty: ['header', 'inv', 'tower'] },
  /* -- 熔爐寶箱（js/chest.js）--
     開啟：開 count 個（超過持有數時開到持有數為止），成功回 { chestId, opened, doubled, rewards, equip }，失敗回錯誤字串。
     寶箱可開出遺物、裝備、寶石、符文與邀請券，所以 inv／gems／tower 一起標髒。升級：成功回 null，失敗回錯誤字串。 */
  'chest.open':            { fn: 'chestOpen',        args: { chestId: 'int', count: 'int' }, limit: { chestId: { min: 1 }, count: { min: 1, max: 9999 } }, dirty: ['newforge', 'header', 'inv', 'gems', 'skills', 'tower'] },
  'chest.upgrade':         { fn: 'chestUpgrade',     args: { chestId: 'int' }, limit: { chestId: { min: 1 } }, dirty: ['newforge', 'header'] },
  'gem.shopBuy':           { fn: 'buyShopGem',      args: { index: 'int' },                      dirty: ['gems', 'header', 'tower', 'inv'] },
  'gem.shopBuyAll':        { fn: 'buyAllShopGems',   args: {},                                    dirty: ['gems', 'header', 'tower', 'inv'] },
  'gem.shopRefresh':       { fn: 'refreshGemShop',   args: {},                                    dirty: ['gems', 'header', 'tower', 'inv'] },
  'gem.shopUpgrade':       { fn: 'upgradeGemShop',   args: {},                                    dirty: ['gems', 'header', 'tower', 'inv'] },

  /* -- 角色 -- */
  'player.adjustAttribute': { fn: 'adjustAttributePoints', args: { key: 'str', delta: 'int' }, dirty: ['header'] },
  'player.reincarnate':      { fn: 'reincarnate',       args: {},                                 dirty: ['header', 'equip', 'inv', 'skills', 'talents'] },
  'player.switchEquipSet':   { fn: 'switchToEquipSet',  args: { index: 'int' },                   dirty: ['equip', 'inv', 'header'] },
  /* 只換「檢視中」的套組，不換穿。與 switchEquipSet 是兩件事，v1 漏了這條，
     導致預覽屬性只能靠實際換穿才做得到。 */
  'player.setEquipView':     { fn: 'setEquipView',      args: { index: 'int' },                   dirty: ['equip', 'inv'] },
  'player.renameEquipSet':   { fn: null,                args: { index: 'int', name: 'str' },      dirty: ['equip'] },
  'player.buyInvUpgrade':    { fn: null,                args: {},                                 dirty: ['inv', 'header'] },
  'player.setInvSort':       { fn: null,                args: { index: 'int' },                   dirty: ['inv'] },

  /* -- 技能 -- */
  'skill.equipLoadout':    { fn: 'equipSkillToLoadout', args: { id: 'str' },                      dirty: ['skills', 'battle', 'header', 'equip'] },
  'skill.unequipLoadout':  { fn: 'unequipSkillFromLoadout', args: { id: 'str' },                  dirty: ['skills', 'battle', 'header', 'equip'] },
  'skill.reorderLoadout':  { fn: null,                  args: { from: 'int', to: 'int' },         dirty: ['skills', 'battle'] },

  /* -- 新版技能群組（v19，js/skills2.js）--
     group 是群組定義鍵（SKILLS2 的鍵）、tier 是格位索引 0~7；裝載沿用
     skill.equipLoadout／skill.unequipLoadout（id 帶 'sg:' 前綴）。
     ⚠️ tier 上限 7 是「超神進化」那一格（SG_ULT_SLOT，2026-08-19）：它不是 tiers 的
     第 8 個元素，而是群組層的三選一效果；Worker 端各指令自己以 sgIsUltSlot 分流，
     沒有開放超神進化的群組傳 7 會被該指令回「未知階數」。 */
  'skill2.learn':          { fn: 'skills2Learn',        args: { group: 'str', tier: 'int' }, limit: { tier: { min: 0, max: 7 } }, dirty: ['skills', 'header'] },
  'skill2.max':            { fn: null,                  args: { group: 'str', tier: 'int' }, limit: { tier: { min: 0, max: 7 } }, dirty: ['skills', 'header'] },
  'skill2.downgrade':      { fn: 'skills2Downgrade',    args: { group: 'str', tier: 'int' }, limit: { tier: { min: 0, max: 7 } }, dirty: ['skills', 'header'] },
  'skill2.delete':         { fn: null,                  args: { group: 'str', tier: 'int' }, limit: { tier: { min: 0, max: 7 } }, dirty: ['skills', 'header'] },
  /* 超神進化三選一：opt 是選項索引 0~2（SG_ULT_OPTION_COUNT）。 */
  'skill2.ultPick':        { fn: 'skills2UltPick',      args: { group: 'str', opt: 'int' },  limit: { opt: { min: 0, max: 2 } },  dirty: ['skills', 'header'] },
  'skill2.ultSwitch':      { fn: 'skills2UltSwitch',    args: { group: 'str', opt: 'int', fromOpt: 'int', fromLv: 'int', cost: 'num' },
                            limit: { opt: { min: 0, max: 2 }, fromOpt: { min: 0, max: 2 }, fromLv: { min: 1, max: 10 }, cost: { min: 0 } }, dirty: ['skills', 'header'] },

  /* -- 天賦與潛能 --
     id 是天賦定義鍵（def.id），不是實例 id，不需要解析成物件。 */
  'talent.upgrade':        { fn: 'talentUpgrade',    args: { id: 'str' },                         dirty: ['talents', 'header'] },
  'talent.max':            { fn: 'talentMax',        args: { id: 'str' },                         dirty: ['talents', 'header'] },
  'talent.downgrade':      { fn: 'talentDowngrade',  args: { id: 'str' },                         dirty: ['talents', 'header'] },
  'talent.delete':         { fn: 'talentDelete',     args: { id: 'str' },                         dirty: ['talents', 'header'] },
  'talent.devSetPage':     { fn: 'talentDevSetPage', args: { turn: 'int', full: 'bool' }, limit: { turn: { min: 1, max: 10 } }, dirty: ['talents', 'header', 'equip', 'skills', 'battle', 'tower'] },

  /* -- 煉獄之塔 -- */
  /* fn:null：手動挑戰同時代表「取消等待中的連挑」（ui.js 現行是先清 TOWER.auto 再開打）。
     這個狀態轉移必須與開打同一個原子操作，否則清除與開打之間的 tick 會看到中間狀態。 */
  'tower.start':           { fn: null,               args: { floor: 'int' }, limit: { floor: { min: 1 } }, dirty: ['tower', 'battle'] },
  'tower.startAuto':       { fn: 'startTowerAuto',   args: { floor: 'int', count: 'int' }, limit: { floor: { min: 1 }, count: { min: 1 } }, dirty: ['tower', 'battle'] },
  'tower.setAutoAdvance':  { fn: 'setTowerAutoAdvance', args: { on: 'bool' },                     dirty: ['tower'] },
  'tower.finish':          { fn: 'finishTowerFight', args: {},                                    dirty: ['tower', 'battle'] },
  /* 結算確認：含連挑續場判定，語意比 finish 大，不能用 finish 取代 */
  'tower.confirmResult':   { fn: 'confirmTowerResult', args: {},                                  dirty: ['tower', 'battle', 'header'] },
  'tower.flee':            { fn: 'fleeTower',        args: {},                                    dirty: ['tower', 'battle'] },
  'tower.stopAuto':        { fn: 'stopTowerAutoFromResult', args: {},                             dirty: ['tower'] },

  /* -- 四功能神鑄（v63）：即時原子結算，不保留舊自動與計時指令。 -- */
  'forge.placeItem':    { fn:'forgePlaceItem', args:{ itemId:'id' }, dirty:['forge','inv','equip','header'] },
  'forge.removeItem':   { fn:'forgeRemoveItem', args:{ slotIndex:'int' }, limit:{ slotIndex:{ min:0, max:5 } }, dirty:['forge','inv','gems'] },
  'forge.placeGem':     { fn:'forgePlaceGem', args:{ type:'str', level:'int' }, dirty:['forge','gems'] },
  'forge.unloadAll':    { fn:'forgeUnloadAll', args:{}, dirty:['forge','inv','gems'] },
  'forge.setOperation': { fn:'forgeSetOperation', args:{ mode:'str' }, limit:{ mode:{ enum:['equip','ancient','gem','enchant','imprint'] } }, dirty:['forge','inv','gems'] },
  'forge.setEnchantTarget': { fn:'forgeSetEnchantTarget', args:{ slotIndex:'int', passiveKey:'str' }, limit:{ slotIndex:{ min:0, max:1 } }, dirty:['forge'] },
  'forge.stopEnchant': { fn:'forgeStopEnchant', args:{}, dirty:['forge','header'] },
  'forge.setStones':    { fn:'forgeSetStones', args:{ count:'int' }, limit:{ count:{ min:0 } }, dirty:['forge'] },
  'forge.start':        { fn:'startForge', args:{}, dirty:['forge','inv','gems','header'] },
  'forge.setQuality':   { fn:'forgeSetQuality', args:{ rarity:'int' }, limit:{ rarity:{ enum:[6,7,10] } }, dirty:['forge','inv'] },
  'forge.autoFill':     { fn:'forgeAutoFill', args:{}, dirty:['forge','inv'] },
  'forge.setAuto':      { fn:'forgeSetAuto', args:{ on:'bool' }, dirty:['forge','inv','header'] },

  /* -- 熔爐（newforge）--
     furnaceId 由 nf.nextId++ 產生，是數字。
     newForgeInstallPart(furnaceId, partKey) 收零件「種類鍵」，
     不是零件實例 id；裝配直接使用 factory.partLevels 的目前等級。 */
  'newforge.addFurnace':      { fn: 'addNewForgeFurnace',      args: {},                          dirty: ['newforge'] },
  'newforge.removeFurnace':   { fn: 'removeNewForgeFurnace',   args: { furnaceId: 'int' },        dirty: ['newforge', 'inv'] },
  'newforge.installPart':     { fn: 'newForgeInstallPart',     args: { furnaceId: 'int', partKey: 'str' }, dirty: ['newforge', 'factory'] },
  'newforge.upgradePart':     { fn: 'newForgeUpgradePart',     args: { partKey: 'str' }, dirty: ['newforge', 'header'] },
  'newforge.uninstallPart':   { fn: 'newForgeUninstallPart',   args: { furnaceId: 'int', slotIndex: 'int' }, limit: { slotIndex: { min: 0 } }, dirty: ['newforge', 'factory'] },
  'newforge.unlockPartSlot':  { fn: 'unlockNewForgePartSlot',  args: { furnaceId: 'int' },        dirty: ['newforge', 'header'] },
  /* 品質勾選與啟用開關：UI 現行做法是直接改 fu.qualities[] / fu.enabled 再呼叫
     內部函式 newForgeReturnUnroutable。改成指令後由 Worker 內部完成退回佇列，
     INTERNAL_ONLY 不對外開放。 */
  'newforge.setQuality':      { fn: null,  args: { furnaceId: 'int', rarity: 'int', on: 'bool' }, limit: { rarity: { min: 0 } }, dirty: ['newforge'] },
  'newforge.setEnabled':      { fn: null,  args: { furnaceId: 'int', on: 'bool' },                dirty: ['newforge'] },
  'newforge.markTabSeen':     { fn: null,                      args: {},                          dirty: ['header'] },
  'newforge.markNoticeShown': { fn: null,                      args: {},                          dirty: [] },

  /* -- 熔爐設定 / 拆解設定 -- */
  'factory.setSalvageSettings': { fn: null, args: { maxRarity: 'int?', maxLevel: 'int?', maxAncient: 'int?' }, dirty: ['factory'] },
  'factory.setAutoEquip':       { fn: null, args: { on: 'bool' },                                 dirty: ['factory'] },

  /* -- 主線任務（v18）--
     嚴格循序：只有 taskState.idx 那一筆可領。進度與達成判定都在 Worker 端
     （js/tasks.js taskClaim），未達成回 { err }。獎勵可能發金幣/碎片/精華（header）、
     裝備（inv）、寶石（gems）、技能經驗（skills），故髒面板涵蓋四者。 */
  'task.claim':            { fn: 'taskClaim',        args: {},                                    dirty: ['task', 'header', 'inv', 'gems', 'skills'] },

  /* -- 統計 --
     RUN_STATS 與 LOOT_STATS 都建立在 Worker 內（combat.js / stats.js），
     主執行緒拿到的只是投影，清除必須由 Worker 執行。 */
  'stats.reset':           { fn: null,               args: {},                                    dirty: ['battle'] },

  /* -- 設定 --
     任意 key/value 等於開一個可以寫進任何狀態的後門，改為白名單。 */
  'settings.set':          { fn: null,               args: { key: 'str', value: 'bool' },
                             limit: { key: { enum: ['compareEq'] } },                             dirty: ['header', 'inv', 'equip'] },
  'ui.markUnlockSeen':     { fn: null,               args: { id: 'str' },                          dirty: ['header'] },

  /* -- 存檔 --
     v2 修正：這三條原本宣告直接呼叫 manualSave / createManualSaveToFolderV2 / restartGame，
     但那些函式會碰 localStorage、IndexedDB、File System Access 與 location.reload，
     Worker 一律不能碰，與「I/O 留主執行緒」的決策衝突。
     改為 fn:null，由 Worker 端產生 payload 後發 persist，主執行緒完成落地與 reload。 */
  'save.auto':             { fn: null,               args: {},                                    dirty: [] },
  'save.manual':           { fn: null,               args: { label: 'str?' },                     dirty: [] },
  'save.toFolder':         { fn: null,               args: { label: 'str?' },                     dirty: [] },
  'save.restart':          { fn: null,               args: {},                                    dirty: PANEL_KEYS },

  /* -- 分頁交接（v8 新增）--
     多分頁互斥（js/tablock.js）用：另一個分頁按下「在此接管」時，正在遊玩的分頁必須
     先把進度落地再交出控制權，否則玩家會掉最多一次自動存檔間隔（15 秒）的進度。

     同時停止模擬迴圈：交接後這顆 Worker 通常會隨著 reload 一起消失，但「通常」不夠——
     只要落地與 reload 之間任何一步出錯，一顆不再持有鎖卻還在跑、還在存檔的 Worker
     就是這套鎖要防的多寫入問題本身。停迴圈是那條路徑的保險，不是效能考量。 */
  'app.handoff':           { fn: null,               args: {},                                    dirty: [] },

  /* -- GM（僅本機測試服可用，Worker 端仍需自行檢查 host）-- */
  'gm.exec':               { fn: null,               args: { line: 'str' },                       dirty: PANEL_KEYS }
};

/* ---- Worker 內部函式，禁止列為指令 ----
   這些是模擬層的內部流程，目前被 ui.js 直接呼叫，屬於 UI 越界驅動模擬內部。
   P3 必須把這些呼叫點移除或改成正式指令，不得為它們新增指令通道。 */
var INTERNAL_ONLY = ['addMerchantInvitations', 'addToInventory', 'rollGemShop', 'restockMerchantWithInvitation', 'forgeLog',
                     'newForgeReturnUnroutable'];

/* ---- 查詢函式（惰性初始化，不是指令）----
   forgeState / gemShop 會在第一次呼叫時建立子狀態；它們只能在 Worker 端執行，
   主執行緒改由 snapshot 取得結果。 */
var LAZY_QUERIES = ['forgeState', 'gemShop'];

function commandSpec(name) {
  return Object.prototype.hasOwnProperty.call(COMMANDS, name) ? COMMANDS[name] : null;
}

function isValidCommand(name) {
  return !!commandSpec(name);
}

function _isInt(v) { return typeof v === 'number' && isFinite(v) && Math.floor(v) === v; }

/* 寶石轉換槽：[{ type, lv, n }, ...] */
function _isGemSlots(v) {
  return Array.isArray(v) && v.length > 0 && v.every(function (s) {
    return s && typeof s === 'object' && typeof s.type === 'string' && _isInt(s.lv) && _isInt(s.n) && s.n > 0;
  });
}

function _typeOk(type, v) {
  switch (type) {
    case 'int': return _isInt(v);
    case 'num': return typeof v === 'number' && isFinite(v);
    case 'bool': return typeof v === 'boolean';
    case 'str': return typeof v === 'string';
    case 'id': return typeof v === 'string' && v.length > 0;
    case 'slots': return _isGemSlots(v);
    case 'obj': return !!v && typeof v === 'object' && !Array.isArray(v);
    case 'any': return true;
    default: return false;
  }
}

/* 驗證指令參數。通過回傳 null，否則回傳錯誤字串（供 ACK.error 使用）。
   v3 起：多餘欄位一律拒絕。放行未宣告的欄位會讓「主執行緒與 Worker 版本不一致」
   靜靜通過——指令看起來成功了，但多送的參數根本沒被讀取。 */
function validateCommand(name, args) {
  var spec = commandSpec(name);
  if (!spec) return 'unknown command: ' + name;
  var a = args || {};
  var key, v;

  for (key in a) {
    if (!Object.prototype.hasOwnProperty.call(a, key)) continue;
    if (!Object.prototype.hasOwnProperty.call(spec.args, key)) {
      return 'unexpected arg: ' + name + '.' + key;
    }
  }

  for (key in spec.args) {
    if (!Object.prototype.hasOwnProperty.call(spec.args, key)) continue;
    var type = spec.args[key];
    var optional = type.charAt(type.length - 1) === '?';
    if (optional) type = type.slice(0, -1);
    v = a[key];
    if (v === undefined || v === null) {
      if (optional) continue;
      return 'missing arg: ' + name + '.' + key;
    }
    if (!_typeOk(type, v)) return 'bad arg type: ' + name + '.' + key + ' expected ' + type;

    var lim = spec.limit && spec.limit[key];
    if (lim) {
      if (lim.enum && lim.enum.indexOf(v) === -1) {
        return 'bad arg value: ' + name + '.' + key + ' must be one of ' + lim.enum.join('/');
      }
      if (lim.min !== undefined && v < lim.min) return 'bad arg value: ' + name + '.' + key + ' < ' + lim.min;
      if (lim.max !== undefined && v > lim.max) return 'bad arg value: ' + name + '.' + key + ' > ' + lim.max;
    }
  }
  return null;
}

/* 這條指令有哪些參數要由 id 解析成物件再傳給 fn */
function resolveKeys(name) {
  var spec = commandSpec(name);
  return (spec && spec.resolve) ? spec.resolve : [];
}

/* BOSS 戰配置限制共用來源；純瀏覽與庫存素材合成仍可操作。 */
function bossFightBlocksCommand(name) {
  return [
    'skill.equipLoadout', 'skill.unequipLoadout', 'skill.reorderLoadout',
    'skill2.downgrade', 'skill2.delete', 'skill2.ultPick', 'skill2.ultSwitch',
    'item.equip', 'item.unequip', 'player.switchEquipSet', 'player.adjustAttribute',
    'item.upgrade', 'item.rerollAffix', 'item.enchant', 'item.removeEnchant',
    'gem.socket', 'gem.socketFused', 'gem.unsocket', 'rune.socket', 'rune.erase',
    'gem.resonanceSocket', 'gem.resonanceUnsocket',
    'talent.upgrade', 'talent.max', 'talent.downgrade', 'talent.delete',
    'talent.devSetPage',
  ].indexOf(name) !== -1;
}

function isPanelKey(name) {
  return PANEL_KEYS.indexOf(name) !== -1;
}

/* Node 測試用；瀏覽器與 Worker 端不會進入此分支。 */
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    WORKER_PROTOCOL_VERSION: WORKER_PROTOCOL_VERSION,
    MSG_IN: MSG_IN,
    MSG_OUT: MSG_OUT,
    PANEL_KEYS: PANEL_KEYS,
    EVENT_KINDS: EVENT_KINDS,
    PERSIST_KINDS: PERSIST_KINDS,
    TICK_VIEW_KEYS: TICK_VIEW_KEYS,
    COMMANDS: COMMANDS,
    INTERNAL_ONLY: INTERNAL_ONLY,
    LAZY_QUERIES: LAZY_QUERIES,
    commandSpec: commandSpec,
    isValidCommand: isValidCommand,
    validateCommand: validateCommand,
    resolveKeys: resolveKeys,
    bossFightBlocksCommand: bossFightBlocksCommand,
    isPanelKey: isPanelKey
  };
}
