'use strict';
/* ============ AI 玩家模擬（原生內核） ============

   驅動迴圈只做三件事：推進時間、在決策點問策略、把策略回的指令送進遊戲。
   所有數值——傷害、掉落、經驗、成本、機率、日誌文字——都由遊戲本體算。
   本檔沒有任何遊戲公式或常數，也不寫 G（唯一例外是匯出前對齊 savedAt，見 engine.stampSavedAt）。

   用法：
     node --max-semi-space-size=64 scripts/run_sim.js --hours=100 --seed=20260730
   選項：
     --hours=N        模擬遊戲小時數（預設 1；--trace 時預設為軌跡長度）
                      ⚠️ 策略有宣告 dailyActiveHours 時，這是**遊戲時間（含離線）**
     --ignore-schedule 忽略策略的 dailyActiveHours，全程在線（重現班表實作前的行為）
     --seed=N         PRNG 種子（預設 20260730；--trace 時預設為錄製當下的種子）
     --policy=path    策略檔（預設 scripts/sim/policy.default.json）
     --trace=path     改用真人錄製軌跡當決策來源（js/recorder.js 匯出的檔），與 --policy 互斥
     --edition=full|demo 遊戲版本（預設 full＝內測版／正式版數值；demo＝Steam 封測的倍率與開放範圍）
     --save=path      從既有存檔開局（預設 null＝全新角色；--trace 時預設為錄製檔內的起始存檔）
     --out=dir        輸出目錄（預設 sim_out）
     --snap-min=N     每 N 遊戲分鐘取一次快照（預設 10）
     --keep-visual    連飄字/特效事件也寫進日誌（預設丟棄，只留 log/flog/loot/notice）

   --trace 走的是同一條驅動迴圈、同一組快照欄位、同一份 run_summary 格式，
   所以「真人那一場」與「AI 那一場」的輸出可以直接相減（見 scripts/compare_runs.js）。
*/

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { createEngine, normalizeEdition } = require('./sim/engine');
const { createPolicy } = require('./sim/policy');
const { createPanelSupplier } = require('./sim/lazy_panels');
const { createTraceSource } = require('./sim/trace');
const { stateHash } = require('./sim/hash');
const { equipSetRoles } = require('./sim/equip_set_roles');

const ROOT = path.resolve(__dirname, '..');

function arg(name, dflt) {
  const hit = process.argv.find((a) => a.startsWith('--' + name + '='));
  if (hit) return hit.slice(name.length + 3);
  return process.argv.includes('--' + name) ? true : dflt;
}

const TRACE_PATH = arg('trace', null);
const OUT_DIR = path.resolve(ROOT, String(arg('out', 'sim_out')));
/* 這一次模擬的開機時間（本機的現實時間）。在載入遊戲之前先取，才不會被虛擬時鐘影響——
   引擎會把 Date 換成虛擬的（js/item.js 的寶石商店與 js/forge.js 都讀現實時間的 Date）。 */
const START_WALL_CLOCK = new Date().toISOString();
const SNAP_MIN = Number(arg('snap-min', 10));
const KEEP_VISUAL = !!arg('keep-visual', false);
/* 忽略策略宣告的 dailyActiveHours，全程在線。用來重現「班表實作之前」的行為，
   或單獨觀察線上那一段。 */
const IGNORE_SCHEDULE = !!arg('ignore-schedule', false);
/* 覆蓋策略宣告的觀測間隔。設成與 decideEveryGameSec 相同即可還原「觀測與行動未分離」
   的舊行為，用來比對這項改動造成的差異。 */
const OBSERVE_EVERY = process.argv.some((a) => a.startsWith('--observe-every='))
  ? Number(arg('observe-every')) : null;
/* 決策點一次把宣告的面板全部建好（面板按需建立之前的做法，見 scripts/sim/lazy_panels.js）。
   兩種跑法的決策逐位相同；這個旗標只用來量測差異與反證等價。 */
const EAGER_PANELS = !!arg('eager-panels', false);

if (TRACE_PATH && process.argv.some((a) => a.startsWith('--policy='))) {
  console.error('--trace 與 --policy 互斥：一場模擬只能有一個決策來源。');
  process.exit(1);
}

/* ---- 決策來源載入（含雜湊，執行期不得改動）----
   策略與真人軌跡走同一個介面（name / decideEveryGameSec / needPanels / bootstrap /
   decide / badPaths），下面整條驅動迴圈因此不需要知道自己在跑哪一種。 */
const POLICY_PATH = path.resolve(ROOT, String(arg('policy',
  TRACE_PATH ? String(TRACE_PATH) : 'scripts/sim/policy.default.json')));
const policySrc = fs.readFileSync(POLICY_PATH, 'utf8');
const policyHash = crypto.createHash('sha256').update(policySrc).digest('hex');
const policy = TRACE_PATH
  ? createTraceSource(JSON.parse(policySrc))
  : createPolicy(JSON.parse(policySrc));

/* seed 與起始存檔：軌跡自帶錄製當下的值，命令列給了就以命令列為準。
   ⚠️ 用不同的 seed 重播真人軌跡是合法的（看「同樣的操作換一組運氣會怎樣」），
   但那就不再是「重現那一場」，逐點比對必然失敗。摘要會記下實際用的值。 */
const SEED = process.argv.some((a) => a.startsWith('--seed='))
  ? Number(arg('seed'))
  : (TRACE_PATH && policy.seed !== null ? policy.seed : 20260730);
const SAVE_PATH = arg('save', null);
/* 遊戲版本：full＝內測版／正式版的數值，demo＝Steam 封測（倍率與開放範圍不同，見 js/data.js「Demo 版」）。
   不認得的值由 normalizeEdition 直接報錯，不靜靜退回 full。 */
const EDITION = normalizeEdition(arg('edition', 'full'));

if (TRACE_PATH && policy.seed === null) {
  console.warn('⚠️ 錄製檔沒有記錄 seed，改用預設值 ' + SEED + '。這場重播不會重現原本那一場。');
}

/* 軌跡預設跑滿整段錄製。GT 只在戰鬥沒暫停時前進，所以遊戲時間（含戰鬥暫停）必定 ≥ GT，
   多給 5% 與 60 秒的餘裕；真的還是沒跑完，摘要的 trace.remaining 會非 0。 */
const HOURS = process.argv.some((a) => a.startsWith('--hours='))
  ? Number(arg('hours'))
  : (TRACE_PATH ? traceHours(policy) : 1);

function traceHours(src) {
  const rows = src.rows || [];
  const lastRowGt = rows.length ? (rows[rows.length - 1].gt || 0) : 0;
  const endGt = Math.max(src.report().traceEndGt, lastRowGt);
  return +((endGt * 1.05 + 60) / 3600).toFixed(4);
}

fs.mkdirSync(OUT_DIR, { recursive: true });

/* ---- 原生日誌收集 ----
   日誌一律來自 shim 的事件佇列（js/worker/shim.js 的 blog/flog/addLog → shimPushEvent），
   harness 不自己組任何一句訊息、不自己排時間戳格式。
   丟棄的事件會計數並回報，不做無聲截斷。 */
const KEEP_KINDS = KEEP_VISUAL ? null : { log: 1, flog: 1, loot: 1, notice: 1 };

/* ---- 有界的同步落地 ----

   ⚠️ 這兩個檔案在深局會來到 588 MB（native_events.jsonl）與 294 MB
   （ai_player_action_log.txt）。策略修好、角色打得深之後，5 個 seed 有 2 個
   被 V8 直接打死（Windows 退出碼 0xC0000409，不留 stderr）。兩個原因：

     1. 動作日誌原本整場 push 進 readableLogs 陣列，最後 join 成一整個字串——
        兩百多萬個字串的陣列**加上** join 出來的整份字串同時在堆上。
     2. createWriteStream 是非同步的，寫得比磁碟快時就在記憶體裡積，
        而這裡從來沒有等過 drain。

   改成 writeSync + 固定大小的字串緩衝：記憶體上限就是 FLUSH_BYTES，
   而且同步寫完才回來，不會有沒沖掉的尾巴。 */
const FLUSH_BYTES = 1 << 20;   // 1 MB

function makeSink(filePath) {
  const fd = fs.openSync(filePath, 'w');
  let buf = '';
  return {
    write(s) {
      buf += s;
      if (buf.length >= FLUSH_BYTES) { fs.writeSync(fd, buf); buf = ''; }
    },
    close() {
      if (buf) { fs.writeSync(fd, buf); buf = ''; }
      fs.closeSync(fd);
    }
  };
}

const logSink = makeSink(path.join(OUT_DIR, 'native_events.jsonl'));
const eventCounts = Object.create(null);
let eventsKept = 0;
let eventsDropped = 0;

let engine = null;   // onEvents 會用到，先宣告

let lastCombatDamageLogHour = -1;

/* 動作日誌的標頭要帶最終等級與總筆數，只有跑完才知道，
   所以本文先寫到 .part，收尾時開正式檔寫標頭再把 .part 搬進去。
   陣列只留最後 200 筆給 run_summary 的 recentLogs。 */
const ACTION_LOG = path.join(OUT_DIR, 'ai_player_action_log.txt');
const ACTION_LOG_PART = ACTION_LOG + '.part';
const actionSink = makeSink(ACTION_LOG_PART);
const RECENT_LOG_KEEP = 200;
const recentLogTail = [];
let readableLogCount = 0;

function pushReadableLog(line) {
  actionSink.write(line + '\n');
  readableLogCount++;
  recentLogTail.push(line);
  if (recentLogTail.length > RECENT_LOG_KEEP) recentLogTail.shift();
}

function onEvents(events) {
  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    eventCounts[ev.kind] = (eventCounts[ev.kind] || 0) + 1;
    if (KEEP_KINDS && !KEEP_KINDS[ev.kind]) { eventsDropped++; continue; }
    ev.gt = engine ? engine.gameTimeSec() : 0;
    logSink.write(JSON.stringify(ev) + '\n');
    eventsKept++;

    // 移植：人類可讀日誌與戰鬥日誌節流 (每分鐘保留一筆)
    if (ev.kind === 'log' || ev.kind === 'flog' || ev.kind === 'notice') {
      const cls = ev.cls || (ev.payload && ev.payload.cls) || 'info';
      const cat = ev.cat || (ev.payload && ev.payload.cat) || 'system';
      const hours = ev.gt / 3600;

      if (cls === 'log-enemy-damage' && (hours - lastCombatDamageLogHour < 1.0 / 60)) {
        continue;
      }
      if (cls === 'log-enemy-damage') {
        lastCombatDamageLogHour = hours;
      }

      const rawMsg = ev.msg || ev.text || (ev.payload ? (ev.payload.msg || ev.payload) : '');
      const stripHtml = engine && engine.ctx && engine.ctx.stripHtml;
      const cleanText = stripHtml ? stripHtml(rawMsg) : String(rawMsg);
      if (cleanText) {
        const totalSec = Math.floor(hours * 3600);
        const days = Math.floor(totalSec / 86400) + 1;
        const remSec = totalSec % 86400;
        const h = String(Math.floor(remSec / 3600)).padStart(2, '0');
        const m = String(Math.floor((remSec % 3600) / 60)).padStart(2, '0');
        const s = String(remSec % 60).padStart(2, '0');
        const timeStr = `[第${days}天 ${h}:${m}:${s}]`;
        pushReadableLog(`${timeStr} [${cat.toUpperCase()}/${cls}] ${cleanText}`);
      }
    }
  }
}

/* ---- 開機 ---- */
console.log(`${TRACE_PATH ? '真人軌跡' : '策略'} ${path.relative(ROOT, POLICY_PATH)}  sha256 ${policyHash.slice(0, 16)}`);
if (TRACE_PATH) {
  const r = policy.report();
  console.log(`  錄於 ${r.recordedAt}　指令 ${r.commands} 道　錄製端 seed ${r.seed}`);
  if (r.recorderTruncated) console.warn('  ⚠️ 錄製檔自報已截斷，這份軌跡不完整。');
  if (r.recorderUnacked) console.warn(`  ⚠️ 錄製時有 ${r.recorderUnacked} 道指令沒等到 ACK，軌跡有缺口。`);
  console.log(`  對齊軸 ${r.axis}` + (r.axis === 'gt' ? '（協議 v14 之前的舊錄製檔）' : ''));
  /* 暫停只有在退回 gt 對齊時才是問題；以 simT 對齊時它照走，不必警告。 */
  if (r.recorderPauseWindows && r.axis === 'gt') {
    console.warn(`  ⚠️ 錄製期間暫停過戰鬥 ${r.recorderPauseWindows} 次（${r.recorderPausedTicks} 則 tick），而這份是以 gt 對齊的舊錄製檔。`);
    console.warn('     暫停期間 gt 不前進，重播無從得知燒掉幾步——這一場重現不出原本那一場，不可拿去比對。');
  }
  /* 同一個 tick 內連送也會共用 gt，但那會被完整重現，不是風險——只警告暫停期間那一種。
     細節見 scripts/sim/trace.js 檔頭的「已知限制」。 */
  if (r.sharedGtWhilePaused) {
    console.warn(`  ⚠️ ${r.sharedGtWhilePaused} 道指令是在戰鬥暫停期間送出且與前一道共用 gt，重播會壓成同一步，亂數序列可能偏移。`);
  } else if (r.sharedGtCommands) {
    console.log(`  註：${r.sharedGtCommands} 道指令與前一道共用 gt（同一個 tick 內連送），重播會在同一步依序送出，可完整重現。`);
  }
}
console.log(`版本 ${EDITION === 'demo' ? 'Demo 版' : '內測版（正式數值）'}  seed ${SEED}  時數 ${HOURS}h  快照每 ${SNAP_MIN} 遊戲分鐘\n`);

/* 起始存檔：--save 優先，其次是軌跡自帶的錄製起點。
   兩者都沒有就是全新角色——對軌跡而言那幾乎一定是錯的（真人不會從零開始錄），
   所以明白警告，不要讓人拿一場從頭開始的重播去比對。 */
/* 存檔可以是純 JSON，也可以是 gzip（桌面版 saves/ 與遊玩記錄 play_logs/saves/ 的副本都是 gzip，
   副檔名仍是 .json），一律看開頭的 gzip 魔術位元組判斷。 */
function readSaveFile(p) {
  const buf = fs.readFileSync(p);
  const raw = (buf[0] === 0x1f && buf[1] === 0x8b) ? require('zlib').gunzipSync(buf) : buf;
  return JSON.parse(raw.toString('utf8'));
}
const startSave = SAVE_PATH
  ? readSaveFile(path.resolve(ROOT, String(SAVE_PATH)))
  : (TRACE_PATH ? policy.startSave : null);
if (startSave) {
  console.log(`起始存檔 ${SAVE_PATH || '（來自錄製檔）'}`);
} else if (TRACE_PATH) {
  /* startSave 是 null 有兩種意思，只有第二種是問題——見 js/recorder.js 的 startSaveCaptured。
     全新角色開局其實是最常見的錄製情境，把它一律報成警告只會讓人學會忽略警告。 */
  const captured = policy.report().startSaveCaptured;
  if (captured === true) console.log('起始存檔 無（錄製時就是全新角色，重播從全新角色開始是正確的）');
  else if (captured === false) console.warn('⚠️ 錄製器沒有接到開機事件，起點不明——這一場重現不出原本那一場。');
  else console.warn('⚠️ 錄製檔沒有起始存檔，也沒記錄原因（舊版錄製器）。若當時不是全新角色，這一場不可比。');
}

engine = createEngine({ seed: SEED, onEvents, edition: EDITION });
engine.boot(startSave);

/* 軌跡是逐步對齊的：決策間隔必須剛好是一步，否則真人落在步與步之間的指令會被
   擠到格點上，亂數序列跟著錯開。這裡把假設寫成斷言，而不是靠 trace.js 猜對步長。 */
if (TRACE_PATH && Math.abs(policy.decideEveryGameSec - engine.dt) > 1e-9) {
  console.error(`軌跡重播的決策間隔必須等於引擎步長：${policy.decideEveryGameSec} ≠ ${engine.dt}`);
  process.exit(1);
}

/* ---- GM 前置 ----
   只能用來「建立測試前提」（例如把角色墊到已轉生，才測得到天賦與神鑄），
   不得用來推進遊戲進度。每一條都原文寫進 run_summary.json，公開揭露。 */
const bootstrapLog = [];
for (const line of policy.bootstrap) {
  const r = engine.cmd('gm.exec', { line });
  bootstrapLog.push({ line, ok: !!(r && r.ok), result: r && r.result });
  console.log(`  GM 前置：${line} → ${r && r.ok ? 'ok' : 'FAIL ' + (r && r.error)}`);
}

/* ---- 指令統計 ----
   ⚠️ runCommand 的 ok 只代表「執行時沒有拋錯」，不代表「這個操作真的發生了」。
   而「做到了沒有」這件事，模擬層**沒有統一的表達方式**：

     js/skills2.js       skills2Learn         成功回 null，失敗回 '金幣不足' 之類的原因字串
     js/factory.js:457   manualUpgrade        成功回 'ok'，資源不足回 'poor'，失敗回 'fail'
     js/tower.js:95      startTowerAuto       成敗都無回傳值
     gem.composeAll                           回 { made, err }

   注意 skills2Learn 與 manualUpgrade **完全相反**：一個字串代表失敗，
   另一個字串代表成功。所以**不能用型別猜語意**——這個坑踩過兩次了：
   第一次把「字串＝失敗」寫死，於是舊版技能 learnOrUpgradeSkill（已移除）的成功被算成失敗；
   第二次沿用同一條規則，於是 manualUpgrade 回的 'ok' 又被算成失敗，
   報表顯示「強化 231 次全部無效」，實際上武器已經 +6。

   所以只在語意明確時分類，字串一律歸到 gameReply 並保留原文直方圖，交給人判讀——
   遊戲回的字串本來就是講給人看的（'poor' / 'ok' / '金幣不足'），呈現原文比猜測有用。 */
const cmdStats = Object.create(null);
function bump(bucket, key) { bucket[key] = (bucket[key] || 0) + 1; }

function dispatch(cmds) {
  for (const c of cmds) {
    const r = engine.cmd(c.name, c.args);
    /* 除錯用：SIM_CMD_LOG=<檔案> 把每一條實際送出的指令與回覆逐行記下來
       （JSON Lines）。預設關閉，不影響結果也不影響決定論。
       看報表只知道「某規則成功 N 次」，要查規則之間互相干擾（同一輪裡前一條
       把後一條要的條件弄掉）只能看指令流水。 */
    if (process.env.SIM_CMD_LOG) {
      fs.appendFileSync(process.env.SIM_CMD_LOG, JSON.stringify({
        t: Math.round(engine.gameTimeSec()), rule: c.ruleId, cmd: c.name, args: c.args, res: r && r.result
      }) + String.fromCharCode(10));
    }
    const key = c.ruleId + ' → ' + c.name;
    const s = cmdStats[key] || (cmdStats[key] = {
      sent: 0, ok: 0, failed: 0, gameReply: 0, noReturn: 0, rejected: 0, replies: Object.create(null)
    });
    s.sent++;
    const res = r && r.result;
    if (!r || !r.ok) {
      /* 協議層就擋下了：指令名或參數不合法。這一類與遊戲無關，是策略寫錯。 */
      s.rejected++;
      bump(s.replies, '[協議拒絕] ' + ((r && r.error) || 'unknown'));
    } else if (typeof res === 'string') {
      /* 語意不明確：字串在不同指令代表相反的事。保留原文供判讀，不猜。 */
      s.gameReply++;
      bump(s.replies, res);
    } else if (res && typeof res === 'object' && res.err) {
      s.failed++;
      bump(s.replies, String(res.err));
    } else if (res === false) {
      s.failed++;
      bump(s.replies, '[回傳 false]');
    } else if (res === undefined) {
      /* 沒有回傳值就是沒有證據（js/tower.js:95）。要判斷成敗只能看原生日誌。 */
      s.noReturn++;
    } else {
      /* null（skills2Learn 的成功慣例）、true、或有內容的物件 */
      s.ok++;
    }
  }
}

/* ---- 不變量斷言：任一失敗立即停止，不產出「看起來完成」的檔案 ---- */
const problems = [];
/* 檢查點讀到面板 DPS 為 0 的次數與時刻（見下方「DPS 為 0：記錄，不中止」）。寫進 run_summary.json。 */
const dpsZero = { count: 0, firstAtHour: null, lastAtHour: null, last: null };
let lastLevel = 0;
let lastReinc = 0;
function assertInvariants(view, stats) {
  const bad = [];
  /* ---- 等級倒退 ----

     轉生會把等級歸 1（js/player.js reincarnate），所以倒退本身不是壞資料——
     這條不變量成立到現在只是因為策略以前從來沒轉生過，實測 5 個 seed 有 4 個
     停在 Lv.1000／0 轉。加上轉生規則之後它立刻誤報。

     ⚠️ 不能因此把整條拿掉：轉生以外的等級倒退仍然是存檔壞掉的訊號。
     判準改成「倒退時轉生次數必須跟著上升」。 */
  const reincNow = Number(((engine.ctx.G || {}).player || {}).reincarnations) || 0;
  if (view.level < lastLevel && reincNow <= lastReinc) {
    bad.push(`等級倒退 ${lastLevel} → ${view.level}（轉生次數沒動，仍是 ${reincNow}）`);
  }
  lastLevel = view.level;
  lastReinc = reincNow;
  for (const k of ['gold', 'scrap', 'dust', 'essence', 'ancientEssence', 'level', 'stage']) {
    const v = view[k];
    if (typeof v === 'number' && !Number.isFinite(v)) bad.push(`${k} 不是有限數：${v}`);
    if (typeof v === 'number' && v < 0) bad.push(`${k} 為負：${v}`);
  }
  if (stats && !(stats.atk > 0 || stats.matk > 0)) bad.push('面板攻擊力為 0');

  /* ---- 同一個 item id 不得出現在兩個地方 ----

     為什麼要有這一條：這個問題存在很久（最舊的批次存檔就有），而且**全程回 ok**。
     實測 84 個模擬存檔有 74 個含重複 id，單一存檔中位數 2~19 組。

     成因是 equipItem 讓同一個物件同時佔兩個欄位（戒指與武器各有主副兩欄），
     接著 item.unequip 只清掉找到的第一個欄位就 break、把它 addToInventory，
     於是背包與裝備欄同時持有；下一次換裝再 addToInventory 一次，背包裡就兩份。

     後果不是只有屬性算兩次：存檔序列化把同一個物件寫成兩份、讀回來是兩個共用 id
     的獨立物件，之後 resolveItem 一律回「ambiguous item id」——那件裝備從此
     不能強化、不能洗煉、也不能卸下，而且畫面上完全正常。

     成本：背包上限 1000 件，這裡是每個快照點跑一次（不是每個 tick），
     建一個 Set 的代價可以忽略。 */
  const seenIds = new Map();
  const dupes = [];
  const noteId = (it, where) => {
    if (!it || !it.id) return;
    const prev = seenIds.get(it.id);
    if (prev !== undefined) {
      if (dupes.length < 5) dupes.push(`${it.id}（${prev} 與 ${where}）`);
    } else seenIds.set(it.id, where);
  };
  const G = engine.ctx.G;
  for (const k in (G.equipment || {})) noteId(G.equipment[k], '裝備:' + k);
  const inv = G.inventory || [];
  for (let i = 0; i < inv.length; i++) noteId(inv[i], '背包[' + i + ']');
  if (dupes.length) {
    bad.push(`同一個 item id 出現在多處（${dupes.length}${dupes.length >= 5 ? '+' : ''} 組）：` + dupes.join('、'));
  }
  
  /* DPS 為 0：記錄，不中止。

     以前這是一條不變量（第 30 秒起 DPS 必須大於 0），但它擋下的不是壞資料，而是正常會發生的戰況：
     實測 seed 474906691 在第 38.83 小時讀到 0——剛復活、場上 34 隻、最近 10 秒 17 筆傷害全是 0。
     命中沒有閃避，是怪的防禦把傷害壓到 0（荒漠 51 關，裝備跟不上）。怪太強、閃避太高、
     某個技能讓怪無敵，都會這樣；退關或離開 BOSS 戰就解決，那一場模擬照樣有效。
     應對交給策略（survival-gate 的 dpsAlive 目標：持續 0 傷害就退關），這裡只留紀錄。

     「戰鬥根本沒在跑」這種 harness 故障由「每在線小時擊殺數為 0」那條擋，不靠這一條。 */
  const dps = engine.ctx.currentDps ? engine.ctx.currentDps() : 0;
  if (engine.gameTimeSec() > 30 && dps <= 0) {
    /* 附上當下狀態：DPS 是 10 秒視窗（js/combat.js trackDps），視窗只在有新傷害進來時才修剪，
       所以 0 代表最近 10 秒只記到 0 傷害（閃避不記，命中但被防禦壓到 0 才會記 0）或從沒記過。
       沒有這些欄位就只能重跑一整場去猜是哪一種。 */
    const c = engine.ctx;
    const F = c.FIELD || {};
    const win = F.dpsWindow || [];
    const T = c.TOWER || {};
    const ctxInfo = {
      gt: c.GT,
      tower: !!(G.tower && G.tower.active), towerFloor: T.floor, towerIntroCd: T.introCd,
      paused: typeof c.isCombatPaused === 'function' ? c.isCombatPaused() : null,
      dieCd: F.dieCd, reviveCd: F.reviveCd, riseCd: F.riseCd,
      playerHp: F.player ? F.player.hp : null,
      liveEnemies: typeof c.liveFieldEnemies === 'function' ? c.liveFieldEnemies().length : null,
      dpsWindow: { n: win.length, nonZero: win.filter((x) => x[1] > 0).length,
        oldest: win.length ? win[0][0] : null, newest: win.length ? win[win.length - 1][0] : null }
    };
    dpsZero.count++;
    if (dpsZero.firstAtHour === null) {
      dpsZero.firstAtHour = +(engine.gameTimeSec() / 3600).toFixed(3);
      console.log(`\n⚠️ 面板 DPS 為 0 @ 遊戲 ${dpsZero.firstAtHour}h（不中止，交給策略退關）　當下狀態 ${JSON.stringify(ctxInfo)}`);
    }
    dpsZero.lastAtHour = +(engine.gameTimeSec() / 3600).toFixed(3);
    dpsZero.last = ctxInfo;
  }

  if (bad.length) {
    problems.push({ atGameSec: engine.gameTimeSec(), bad });
    console.error(`\n❌ 不變量失敗 @ 遊戲 ${(engine.gameTimeSec() / 3600).toFixed(2)}h`);
    bad.forEach((b) => console.error('   ' + b));
    fs.writeFileSync(path.join(OUT_DIR, 'failure_state.json'), engine.saveJson());
    console.error(`   當時存檔已寫出：${path.relative(ROOT, path.join(OUT_DIR, 'failure_state.json'))}`);
    process.exit(2);
  }
}

/* ---- 快照（圖表資料來源）----
   每一欄都是遊戲原生的值，harness 不做任何再計算、外插或平滑。
   來源欄位記在 snapshots.meta.json，供圖表標註。 */
/* gems / soulOrigin 也是 buildView() 既有欄位（見 protocol.js 的
   TICK_VIEW_KEYS）。先前沒放進來，導致儀表板拿不到寶石數量只能顯示 0。 */
const SNAP_VIEW_KEYS = ['level', 'stage', 'gold', 'scrap', 'dust', 'essence',
  'ancientEssence', 'demonSeed', 'gems', 'soulOrigin',
  'hp', 'hpMax', 'mp', 'mpMax', 'xp', 'xpMax'];
const snapRows = [];

/* 「最高場景的最高關卡」：已解鎖場景中排最後的那一張（ZONE_LIST 順序），以及它的最高關與關卡上限。
   一旦解鎖冰原就以冰原的最高關為準，不再拿荒漠的關卡當成最高——荒漠 100 關跟冰原 1 關不能比大小。
   全部用遊戲自己的函式回答（isZoneUnlocked 含 demo 開放範圍，zoneBestProgress、zoneMaxStage）。
   CSV 只放數字，場景存成 ZONE_LIST 的索引，儀表板再查 ZONES 取名稱。 */
function topZoneProgress() {
  const c = engine.ctx;
  const list = c.ZONE_LIST || [];
  let idx = -1;
  for (let i = 0; i < list.length; i++) if (c.isZoneUnlocked && c.isZoneUnlocked(list[i])) idx = i;
  if (idx < 0) return { stageTopZone: -1, stageTopBest: 0, stageTopMax: 0 };
  const key = list[idx];
  return { stageTopZone: idx, stageTopBest: c.zoneBestProgress(key), stageTopMax: c.zoneMaxStage(key) };
}

/* 場上存活敵人數的診斷：數量分佈，以及「最近 60 秒最小平方斜率」（隻／分鐘）的分佈。
   用途是替策略的戰場負載目標（slopePerMin／windowAvg）挑門檻——門檻要看健康狀態下的分佈，
   不能憑感覺。純診斷，策略看不到，不影響模擬。 */
/* 三套裝備各自的使用時間（遊戲秒，只算在線）。看存檔時要知道主力第 1 套實際穿了多久：
   野外幾乎隨時有菁英，第 3 套可能佔了大半，而它只吃剩餘資源。 */
const equipSetSec = {};
function addEquipSetTime(sec) {
  const G0 = engine.state();
  const k = (G0 && G0.equipActive) || 0;
  equipSetSec[k] = (equipSetSec[k] || 0) + sec;
}
const liveSeries = [];
const FIELD_LOAD_WINDOWS = [60, 180, 300];
const fieldLoadStats = {
  n: 0, lives: [], slopes: { 60: [], 180: [], 300: [] },
  add(live, series) {
    this.n++;
    this.lives.push(live);
    const tNow = series[series.length - 1][0];
    for (const win of FIELD_LOAD_WINDOWS) {
      const w = series.filter((x) => x[0] >= tNow - win);
      if (w.length >= 10 && w[w.length - 1][0] - w[0][0] >= win / 2) {
        const mt = w.reduce((s, x) => s + x[0], 0) / w.length, mv = w.reduce((s, x) => s + x[1], 0) / w.length;
        let sxy = 0, sxx = 0;
        for (const x of w) { sxy += (x[0] - mt) * (x[1] - mv); sxx += (x[0] - mt) * (x[0] - mt); }
        if (sxx > 0) this.slopes[win].push(sxy / sxx * 60);
      }
    }
  },
  summary() {
    const q = (a, p) => { if (!a.length) return null; const s = a.slice().sort((x, y) => x - y); return +s[Math.min(s.length - 1, Math.floor(s.length * p))].toFixed(2); };
    const frac = (a, th) => a.length ? +(a.filter((x) => x > th).length / a.length).toFixed(3) : null;
    const slope = {};
    for (const win of FIELD_LOAD_WINDOWS) {
      const a = this.slopes[win];
      slope['w' + win] = { p50: q(a, 0.5), p90: q(a, 0.9), p99: q(a, 0.99), over1: frac(a, 1), over2: frac(a, 2), over3: frac(a, 3), over6: frac(a, 6) };
    }
    return {
      samples: this.n,
      live: { p50: q(this.lives, 0.5), p90: q(this.lives, 0.9), p99: q(this.lives, 0.99), max: this.lives.length ? this.lives.reduce((m, x) => (x > m ? x : m), -Infinity) : null },
      /* 不用 Math.max.apply：樣本數隨模擬時數成長，48h 會超過參數上限、整場跑完才堆疊溢位（退出碼 1）。 */
      slopePerMin: slope
    };
  }
};

/* ---- 生存壓力：視窗內的血量最低點（survival-gate hpFloor 目標的校準資料）----

   「場上怪很多」本身不危險，危險的是它讓你掉血。冰原第 1 關的怪每下只打 1 點，
   場上 100 隻也不會死，用存活數當閘門會在那裡把角色永遠鎖住（docs/SIM_HARNESS.md）。
   這裡量的是結果：每秒取樣 hp/hpMax，記下 HP_WINDOW_SEC 視窗內的最低點。

   兩組分布要一起看才訂得出門檻：
     clean     —— 視窗內**沒有死亡**的時刻，視窗最低點的分布（＝活著的時候平常掉到多低）
     preDeath  —— 每次死亡前，從上一次死亡之後到死前 PRE_DEATH_SKIP_SEC 秒，
                  活著的樣本裡的最低點（＝死之前有沒有先掉血的預兆）
   兩組都只看活著的樣本（hp > 0）。死亡那幾拍的 0 不排除的話，死得頻繁的場次
   （每 4 分鐘一次）幾乎每個 2 分鐘視窗都含一個 0，分布量到的只是「死過」。
   preDeath 偏高代表死亡多半是一瞬間被打穿，任何血量門檻都預測不到。
   單調佇列求滑動最小值，每個樣本 O(1) 攤銷。 */
const HP_WINDOW_SEC = 120;
const PRE_DEATH_SKIP_SEC = 3;
const hpLoadStats = {
  dq: [], sinceDeath: [], clean: [], preDeath: [], lastDeaths: null, lastDeathT: null, firstT: null,
  add(t, ratio, deaths) {
    if (!(ratio >= 0) || !isFinite(ratio)) return;
    if (this.firstT === null) this.firstT = t;
    if (this.lastDeaths !== null && deaths > this.lastDeaths) {
      let m = Infinity;
      for (const x of this.sinceDeath) if (x[0] <= t - PRE_DEATH_SKIP_SEC && x[1] < m) m = x[1];
      if (m !== Infinity) this.preDeath.push(m);
      this.sinceDeath = [];
      this.lastDeathT = t;
    }
    this.lastDeaths = deaths;
    if (ratio <= 0) return;
    this.sinceDeath.push([t, ratio]);
    const dq = this.dq;
    while (dq.length && dq[dq.length - 1][1] >= ratio) dq.pop();
    dq.push([t, ratio]);
    while (dq.length && dq[0][0] < t - HP_WINDOW_SEC) dq.shift();
    const start = this.lastDeathT === null ? this.firstT : this.lastDeathT;
    if (t - start >= HP_WINDOW_SEC) this.clean.push(dq[0][1]);
  },
  summary() {
    const q = (a, p) => { if (!a.length) return null; const s = a.slice().sort((x, y) => x - y); return +s[Math.min(s.length - 1, Math.floor(s.length * p))].toFixed(3); };
    const below = (a, th) => a.length ? +(a.filter((x) => x < th).length / a.length).toFixed(4) : null;
    const dist = (a) => ({ n: a.length, p01: q(a, 0.01), p05: q(a, 0.05), p10: q(a, 0.1), p25: q(a, 0.25), p50: q(a, 0.5),
      below20: below(a, 0.2), below30: below(a, 0.3), below40: below(a, 0.4), below50: below(a, 0.5), below70: below(a, 0.7) });
    return { windowSec: HP_WINDOW_SEC, preDeathSkipSec: PRE_DEATH_SKIP_SEC, clean: dist(this.clean), preDeath: dist(this.preDeath) };
  }
};

/* ---- 法力壓力：法力夠不夠放技能 ----

   施法消耗取該群組**已學的最高階**（js/skills2.js skills2ManaCost），所以技能進階之後消耗會跳升
   （飛刀第 1 階 10、第 7 階 800）。每秒取樣：目前法力比例，以及法力是否低於裝配中主動技能的
   最低／最高施法消耗——低於最低＝一個技能都放不出來，低於最高＝最貴的那個放不出來。
   消耗由遊戲函式算，不在這裡重推。 */
const mpLoadStats = {
  n: 0, ratios: [], belowMin: 0, belowMax: 0, costMin: [], costMax: [],
  add(view, ctx) {
    if (!(view.mpMax > 0) || typeof ctx.skills2ManaCost !== 'function') return;
    const G0 = ctx.G, pre = ctx.SG_PREFIX || 'sg:';
    const lo = (G0.player && G0.player.loadout) || [];
    let mn = Infinity, mx = 0;
    for (const id of lo) {
      if (typeof id !== 'string' || id.indexOf(pre) !== 0) continue;
      const c = Number(ctx.skills2ManaCost(id.slice(pre.length))) || 0;
      if (c <= 0) continue;                           // 被動技能沒有施法消耗
      if (c < mn) mn = c;
      if (c > mx) mx = c;
    }
    if (!(mx > 0)) return;                            // 還沒有任何主動技能
    this.n++;
    this.ratios.push(view.mp / view.mpMax);
    if (view.mp < mn) this.belowMin++;
    if (view.mp < mx) this.belowMax++;
    if (this.n % 60 === 0) { this.costMin.push(mn); this.costMax.push(mx); }
  },
  summary() {
    const q = (a, p) => { if (!a.length) return null; const s = a.slice().sort((x, y) => x - y); return +s[Math.min(s.length - 1, Math.floor(s.length * p))].toFixed(3); };
    const last = (a) => (a.length ? a[a.length - 1] : null);
    return {
      samples: this.n,
      ratio: { p10: q(this.ratios, 0.1), p25: q(this.ratios, 0.25), p50: q(this.ratios, 0.5) },
      belowMinCostFrac: this.n ? +(this.belowMin / this.n).toFixed(4) : null,
      belowMaxCostFrac: this.n ? +(this.belowMax / this.n).toFixed(4) : null,
      costAtEnd: { min: last(this.costMin), max: last(this.costMax) }
    };
  }
};

let lastKillsTotal = 0;
let lastHourChecked = 0;
/* 累計在線秒數。宣告在這裡而不是主迴圈那一段，是因為 snapshot() 要用它做每小時的
   擊殺檢查——放在下面的話，任何人在主迴圈之前多加一次 snapshot() 就會踩到 TDZ。 */
let onlineSec = 0;

function snapshot() {
  const view = engine.view();
  const stats = engine.ctx.getStats();
  const G = engine.state();
  
  /* 每一「在線小時」檢查擊殺數是否為 0，用來抓「戰鬥根本沒在跑」這種 harness 故障。

     ⚠️ 這裡量的必須是**在線時數**，不是含離線的遊戲時間。啟用班表後遊戲時間的第 24 小時裡有 22 小時
     是離線的，線上擊殺本來就會是 0——用含離線的遊戲時間算會讓每一個離線日都噴一次假警報，
     而假警報多了之後真正的故障就不會有人看。離線期間的收益走的是另一套結算，
     由 schedule.offlineSettlements 各自回報，不歸這個檢查管。 */
  const onlineHoursNow = onlineSec / 3600;
  if (onlineHoursNow - lastHourChecked >= 1.0) {
    const totalKills = (engine.ctx.LOOT_STATS && engine.ctx.LOOT_STATS.kills) || 0;
    if (onlineHoursNow > 1.0) {
      const killsThisHour = totalKills - lastKillsTotal;
      if (killsThisHour <= 0) {
        console.warn(`⚠️ [警告] 第 ${Math.floor(onlineHoursNow)} 個在線小時擊殺數為 0！`);
        /* ---- 戰鬥凍結：中止，並寫出戰場狀態 ----

           原本只印一行警告。實測 96 小時 3 個 seed（2026-12-03）全部在第 23～41 小時凍結：
           場上 20 隻怪、角色活著，之後幾十小時沒有任何擊殺、傷害、經驗，只剩自我增益技能每 10 秒放一次；
           把存檔讀回來重開，戰鬥立刻恢復——卡住的是只存在記憶體的戰場狀態，存檔裡看不到。
           整場的後半段因此全是無效資料，而報表上只像是「卡在冰原」。
           場上有活著的怪、不在塔裡卻一整個在線小時 0 擊殺，就判定凍結：把戰場狀態寫成
           combat_freeze.json（存檔裡沒有的那一份）並中止，不產出看起來完成的結果。 */
        const c = engine.ctx;
        const live = typeof c.liveFieldEnemies === 'function' ? c.liveFieldEnemies().length : 0;
        const inTower = !!(G.tower && G.tower.active);
        if (live > 0 && !inTower) {
          /* 展開三層（位置、效果、增益都在第二層以下），遇到循環參照或 DOM 節點就停 */
          const prim = (o, depth = 3, seen = new Set()) => {
            if (o === null || typeof o !== 'object') return typeof o === 'function' ? '[fn]' : o;
            if (seen.has(o)) return '[cycle]';
            if (depth <= 0) return Array.isArray(o) ? '[array ' + o.length + ']' : '{' + Object.keys(o).slice(0, 12).join(',') + '}';
            seen.add(o);
            if (Array.isArray(o)) return o.slice(0, 20).map((v) => prim(v, depth - 1, seen));
            const out = {};
            for (const k of Object.keys(o)) out[k] = prim(o[k], depth - 1, seen);
            return out;
          };
          const F = c.FIELD || {};
          const mons = typeof c.liveFieldEnemies === 'function' ? c.liveFieldEnemies() : [];
          const dump = {
            gt: c.GT, onlineHours: onlineHoursNow, stage: G.stage, tower: G.tower,
            paused: typeof c.isCombatPaused === 'function' ? c.isCombatPaused() : null,
            field: prim(F), player: prim(F.player), target: prim(F.monster),
            monsters: mons.slice(0, 12).map((m) => prim(m)),
            towerRuntime: prim(c.TOWER),
            recentLogs: recentLogTail.slice(-60)
          };
          fs.writeFileSync(path.join(OUT_DIR, 'combat_freeze.json'), JSON.stringify(dump, null, 2));
          fs.writeFileSync(path.join(OUT_DIR, 'failure_state.json'), engine.saveJson());
          console.error(`\n❌ 戰鬥凍結 @ 遊戲 ${(engine.gameTimeSec() / 3600).toFixed(2)}h：場上 ${live} 隻、一個在線小時 0 擊殺。戰場狀態已寫出 combat_freeze.json`);
          problems.push({ atGameSec: engine.gameTimeSec(), bad: ['戰鬥凍結：場上有怪、一個在線小時 0 擊殺'] });
          process.exit(2);
        }
      }
    }
    lastKillsTotal = totalKills;
    lastHourChecked = onlineHoursNow;
  }

  const lootStats = engine.ctx.LOOT_STATS || {};
  const row = {
    gameHours: +(engine.gameTimeSec() / 3600).toFixed(4),
    reincarnations: G.player.reincarnations || 0,
    invCount: (G.inventory || []).length,
    /* ⚠️ G.tower.floor 不存在——狀態裡是 highest（已通關的最高樓層，js/player.js）。
       讀錯欄位的話這一欄與儀表板的高塔卡片都恆為 0，實際已經打到 27~30 層。
       TOWER.floor 是「當前這一場打的是第幾層」的執行期值，不是進度。 */
    towerFloor: (G.tower && (G.tower.highest || G.tower.floor)) || 0,
    /* ⚠️ DPS 必須取 currentDps()（js/combat.js:575，10 秒視窗，UI 顯示的就是它）。
       getStats() **沒有** dps 這個欄位，寫 stats.dps 會恆為 0——儀表板的 DPS 曲線
       之所以是一條貼著 0 的直線就是這個原因。同一支檔案的不變量檢查用的是對的來源，
       只有這裡寫錯，兩邊不一致反而讓問題更難發現。 */
    dps: engine.ctx.currentDps ? engine.ctx.currentDps() : 0,
    atk: stats.atk || 0, matk: stats.matk || 0, def: stats.def || 0,
    critRate: stats.critRate || 0, critDmg: stats.critDmg || 0,
    /* LOOT_STATS 的欄位名是 dropRolls（js/stats.js:20），不是 drops；
       寫錯的話恆為 0，而且不會有任何錯誤訊息。 */
    totalKills: lootStats.kills || 0,
    totalDrops: lootStats.dropRolls || 0,
    totalBattles: lootStats.battles || 0,
    totalDeaths: lootStats.deaths || 0,
    cumGold: lootStats.gold || 0,
    /* 場上存活敵人數／戰場容量：堆到容量上限＝打怪速度追不上出怪速度。 */
    /* 目前穿的是第幾套（0＝第 1 套）。結尾存檔的「使用中裝備」是這一套，不一定是主力的第 1 套。 */
    equipActive: (G && G.equipActive) || 0,
    /* 目前所在場景（沙漠、冰原……）。刷裝策略會在未通關的新地圖與已通關場景之間來回，看關卡數字要知道在哪張圖。 */
    zone: (G && G.stage && G.stage.zone) || '',
    fieldLive: engine.ctx.liveFieldEnemies ? engine.ctx.liveFieldEnemies().length : 0,
    fieldCap: engine.ctx.fieldMaxLiveEnemiesFor ? engine.ctx.fieldMaxLiveEnemiesFor() : 0,
    ...topZoneProgress()
  };
  for (const k of SNAP_VIEW_KEYS) row[k] = view[k];
  snapRows.push(row);
  assertInvariants(view, stats);
  return row;
}

/* ---- 線上／離線班表 ----

   策略以 dailyActiveHours 宣告「每日遊玩幾小時」。在這之前這個欄位四份策略都寫了、
   卻沒有任何一行程式讀它——四種強度全部被當成 24 小時不間斷在線，只有決策頻率不同。
   輕度玩家（2 小時／日）因此被模擬成一個永不睡覺、每 60 秒操作一次的人。

   玩家關掉遊戲的時間會由 applyOfflineProgress 按固定間隔結算存檔關卡的野外波次。
   輕度班表的寶石商店刷新只會經歷約兩小時的線上時間。

   班表的形狀：每個 24 小時週期，先連續在線 dailyActiveHours 小時，其餘時間離線。
   真人可能拆成好幾段。這裡用單一區塊；分段會受不同離線關卡、時間取整及遺物效果影響。

   ⚠️ 啟用班表後 --hours 的語意是**遊戲時間（含離線）**，不是線上時數。
   輕度玩家跑 --hours=100 就是「100 小時的日子」，其中約 8.3 小時在線。 */
const DAILY_HOURS = 24;
const scheduleDeclared = typeof policy.dailyActiveHours === 'number' &&
                         policy.dailyActiveHours > 0 &&
                         policy.dailyActiveHours < DAILY_HOURS;
const scheduleOn = scheduleDeclared && !IGNORE_SCHEDULE;
/* 沒有班表時線上區塊是無限長——整場就是一個區塊，迴圈結構退化成原本那一個 while，
   不另外寫一條路徑。兩條路徑會長歪，而長歪的那一刻沒有人會發現。 */
const ONLINE_BLOCK_SEC = scheduleOn ? policy.dailyActiveHours * 3600 : Infinity;
const OFFLINE_BLOCK_SEC = scheduleOn ? (DAILY_HOURS - policy.dailyActiveHours) * 3600 : 0;

if (scheduleDeclared && IGNORE_SCHEDULE) {
  console.log(`班表 已宣告 ${policy.dailyActiveHours}h/日，但 --ignore-schedule 要求忽略，本場全程在線。`);
} else if (scheduleOn) {
  console.log(`班表 每日在線 ${policy.dailyActiveHours}h、離線 ${DAILY_HOURS - policy.dailyActiveHours}h（--hours 是遊戲時間，含離線）`);
} else if (typeof policy.dailyActiveHours === 'number') {
  console.log(`班表 dailyActiveHours=${policy.dailyActiveHours}，等同全程在線，不做離線結算。`);
}

/* ---- 觀測與行動的兩種節奏 ----

   decideEveryGameSec 是「玩家多久做一次後勤」，會因玩家強度而異（輕度 60 秒、極限 5 秒）。
   observeEverySec 是「玩家多仔細看戰鬥」，預設 1 秒且**不因強度而異**。

   兩者原本是同一個旋鈕，於是玩得少的人連戰鬥觀測都變粗：最後一次取樣可能落在死前
   60 秒，那時 BOSS 還有八成血，而重試間隔正是「殘血百分比當分鐘數」。玩得少的人因此
   被系統性地多罰一次。真人盯著螢幕看到的戰鬥細節不會因為他今天只上線兩小時就變粗。

   詳見 scripts/sim/policy_interpreter.js 的「觀測與行動是兩件事」。
   --observe-every 可覆蓋；設成與 decideEveryGameSec 相同即還原拆分前的行為。 */
const observeEvery = OBSERVE_EVERY !== null ? OBSERVE_EVERY : (policy.observeEverySec || 1);
const observePanels = policy.observePanels || [];

/* 建面板時要傳的參數（策略宣告，見 scripts/sim/policy.js 的 assertPanelParams）。
   沒宣告就是 undefined＝遊戲的預設行為，與這項改造之前完全相同。 */
function panelParamsFor(name) {
  return (policy.panelParams && policy.panelParams[name]) || undefined;
}

/* 軌跡重播（--trace）的決策來源沒有 decideLazy，維持全建。 */
const panelSupplier = (!EAGER_PANELS && typeof policy.decideLazy === 'function')
  ? createPanelSupplier({ names: policy.needPanels, build: (n, p) => engine.panel(n, p), paramsFor: panelParamsFor })
  : null;

/* 邊際效益評估器的參數（要評估哪些詞條、每個部位精算幾個候選）。
   由策略宣告、引擎執行——策略拿不到遊戲函式，算不了 ROI；引擎不該決定要算什麼。
   沒宣告就是空的，panels.eval 仍然會建，只是 affixRoi 是空表。 */
if (policy.evalConfig) engine.setEvalParams(policy.evalConfig);
/* 軌跡重播不做觀測：它不判斷任何事，只是照時間表送出真人當初送過的指令。
   多跑一層觀測只會白花時間，也不會改變結果。 */
const observeOn = !TRACE_PATH && observeEvery > 0 && observeEvery < policy.decideEveryGameSec;
if (observeOn) {
  console.log(`節奏 觀測每 ${observeEvery}s（與強度無關）、行動每 ${policy.decideEveryGameSec}s`);
} else if (!TRACE_PATH) {
  console.log(`節奏 觀測與行動同為每 ${policy.decideEveryGameSec}s（未分離）`);
}

/* ---- 主迴圈 ---- */
const decideEvery = policy.decideEveryGameSec;
const stepsPerDecision = Math.max(1, Math.round(decideEvery / engine.dt));
const stepsPerObserve = Math.max(1, Math.round(observeEvery / engine.dt));
const totalWallSec = HOURS * 3600;
const totalSteps = Math.round(totalWallSec / engine.dt);   // 全程在線時的步數，進度條與摘要用
const snapEverySec = SNAP_MIN * 60;
let nextSnapAt = 0;
let decisions = 0;
let observations = 0;
let stepsDone = 0;
const offlineLog = [];

const t0 = process.hrtime.bigint();
let lastReport = t0;

function progressLine(row) {
  const pct = (100 * engine.gameTimeSec() / totalWallSec).toFixed(1);
  process.stdout.write(`[PROGRESS] ${pct}% ${row.gameHours.toFixed(1)}h / ${HOURS}h Lv.${row.level}\n`);
  try {
    fs.writeFileSync(path.join(OUT_DIR, 'sim_progress.json'), JSON.stringify({
      /* 批次模式下這份檔案是「這個 seed 跑到哪」的唯一來源，
         所以要自報 seed——否則讀的人只能從目錄名反推命名規則，推錯了不會有徵兆。 */
      seed: SEED,
      percent: parseFloat(pct),
      currentHour: row.gameHours,
      totalHours: HOURS,
      level: row.level,
      stage: row.stage
    }));
  } catch (e) {}
}

try {
  while (engine.gameTimeSec() < totalWallSec - 1e-9) {
    /* ---- 在線區塊 ---- */
    const onlineUntil = Math.min(engine.gameTimeSec() + ONLINE_BLOCK_SEC, totalWallSec);
    while (engine.gameTimeSec() < onlineUntil - 1e-9) {
      const remain = Math.round((onlineUntil - engine.gameTimeSec()) / engine.dt);
      const n = Math.min(stepsPerDecision, remain);

      if (!observeOn) {
        engine.step(n);
        addEquipSetTime(n * engine.dt);
      } else {
        /* 把一個行動間隔切成若干個觀測間隔。每一段之間問一次觀測——它只讀
           view.stage 與 track.monster 指到的那個面板，不碰背包。 */
        let left = n;
        while (left > 0) {
          const chunk = Math.min(stepsPerObserve, left);
          engine.step(chunk);
          addEquipSetTime(chunk * engine.dt);
          left -= chunk;
          const oPanels = {};
          for (const p of observePanels) oPanels[p] = engine.panel(p, panelParamsFor(p));
          const oView = engine.view();
          policy.observe({ view: oView, panels: oPanels, gameTimeSec: engine.gameTimeSec() });
          observations++;
          if (oView.hpMax > 0) hpLoadStats.add(engine.gameTimeSec(), oView.hp / oView.hpMax, (engine.ctx.LOOT_STATS || {}).deaths || 0);
          mpLoadStats.add(oView, engine.ctx);
          if (engine.ctx.liveFieldEnemies) {
            const liveNow = engine.ctx.liveFieldEnemies().length;
            liveSeries.push([engine.gameTimeSec(), liveNow]);
            if (liveSeries.length > 3600) liveSeries.shift();
            fieldLoadStats.add(liveNow, liveSeries);
          }
        }
      }
      stepsDone += n;
      onlineSec += n * engine.dt;

      /* 決策點：策略只拿到 view / panels 的深拷貝（policy.decide 內再 round-trip 一次）。
         它沒有 G、沒有 FIELD、沒有任何遊戲函式，改不了狀態也讀不到內部值。
         面板只建這一輪真的會讀的那幾個（scripts/sim/lazy_panels.js）。 */
      if (panelSupplier) {
        dispatch(panelSupplier.decide(policy, (panels) =>
          ({ view: engine.view(), panels, gameTimeSec: engine.gameTimeSec(), seed: SEED })));
      } else {
        const panels = {};
        for (const p of policy.needPanels) panels[p] = engine.panel(p, panelParamsFor(p));
        dispatch(policy.decide({ view: engine.view(), panels, gameTimeSec: engine.gameTimeSec(), seed: SEED }));
      }
      decisions++;

      if (engine.gameTimeSec() >= nextSnapAt) {
        progressLine(snapshot());
        nextSnapAt += snapEverySec;
      }
    }

    if (!scheduleOn || engine.gameTimeSec() >= totalWallSec - 1e-9) break;

    /* ---- 離線區塊 ----
       收益全部由遊戲的 applyOfflineProgress 算（見 sim/engine.js 的 offlineFor）。 */
    const offlineSec = Math.min(OFFLINE_BLOCK_SEC, totalWallSec - engine.gameTimeSec());
    const atHour = engine.gameTimeSec() / 3600;
    const sum = engine.offlineFor(offlineSec);
    offlineLog.push({
      atHour: +atHour.toFixed(3),
      hours: +(offlineSec / 3600).toFixed(3),
      /* 遊戲回的原始摘要欄位，不改名也不再計算。null 代表遊戲判定這段不計
         （未滿一分鐘，或算出來的擊殺數不足 1）。 */
      settled: sum ? {
        seconds: sum.seconds, stage: sum.stage, kills: sum.kills,
        gold: sum.gold, xp: sum.xp, scrap: sum.scrap
      } : null
    });

    /* 離線是曲線上的一個跳點，結算完立刻取樣，否則圖上會看到一條直接飛上去的斜線，
       看不出那是離線收益一次入帳。同時把取樣格點重新對齊到現在。 */
    progressLine(snapshot());
    nextSnapAt = engine.gameTimeSec() + snapEverySec;
  }
} catch (err) {
  console.error('\n💥 [模擬中斷] 觸發執行期阻斷或未處理錯誤！');
  console.error(err.stack || err.message);
  
  // Dump 當時 G 及最後 200 筆原生事件
  const errorDumpPath = path.join(OUT_DIR, 'sim_error_dump.json');
  const dumpData = {
    error: err.message,
    gt: engine ? engine.gameTimeSec() : 0,
    lastView: engine ? engine.view() : null,
    recentLogs: recentLogTail.slice()
  };
  fs.writeFileSync(errorDumpPath, JSON.stringify(dumpData, null, 2), 'utf-8');
  console.error(`📁 已將 Error Dump 導出至: ${errorDumpPath}`);
  
  // 同時寫出當時的 failure 存檔
  if (engine) {
    fs.writeFileSync(path.join(OUT_DIR, 'failure_state.json'), engine.saveJson());
  }
  process.exit(1);
}

snapshot();

const elapsedSec = Number(process.hrtime.bigint() - t0) / 1e9;

/* ---- 落地 ---- */
logSink.close();

const saveJson = engine.stampSavedAt().saveJson();
fs.writeFileSync(path.join(OUT_DIR, 'save_final.json'), saveJson);

const finalView = engine.view();
const finalStats = engine.ctx.getStats();

// 移植：500h 進度下限斷言
if (HOURS >= 500 && finalView.level < 10) {
  console.error(`❌ [500h 進度下限斷言失敗] 最終等級 Lv.${finalView.level} 低於 500h 期望下限 Lv.10！`);
  process.exit(1);
}

// 移植：寫出人類可讀日誌 (.TXT Dump)
const speedupMult = ((HOURS * 3600) / elapsedSec).toFixed(0);
const logHeader = `========================================================================
 Idle-RPG 100% 官方內建原生遊戲日誌 ${HOURS} 小時真實遊玩履歷 (.TXT Dump)
 生成時間: ${new Date().toLocaleString()}
 Seed: ${SEED} | Policy SHA256: ${policyHash.slice(0, 12)}
 時間加速倍率: ${Number(speedupMult).toLocaleString()}x
 總擷取官方原生日誌數: ${readableLogCount} 筆
 最終角色等級: Lv.${finalView.level}
 最終最高關卡: Stage ${finalView.stage}
 最終面板 DPS: ${(() => { const d = engine.ctx.currentDps ? engine.ctx.currentDps() : 0; return engine.ctx.fmt ? engine.ctx.fmt(d) : d; })()}
========================================================================\n\n`;

/* 標頭寫進正式檔，再把 .part 的本文串接進來。
   用 64 KB 的固定緩衝逐段搬，檔案 300 MB 也只佔 64 KB 記憶體。 */
actionSink.close();
fs.writeFileSync(ACTION_LOG, logHeader, 'utf8');
if (fs.existsSync(ACTION_LOG_PART)) {
  const src = fs.openSync(ACTION_LOG_PART, 'r');
  const dst = fs.openSync(ACTION_LOG, 'a');
  const buf = Buffer.allocUnsafe(64 * 1024);
  for (;;) {
    const n = fs.readSync(src, buf, 0, buf.length, null);
    if (n <= 0) break;
    fs.writeSync(dst, buf, 0, n);
  }
  fs.closeSync(src);
  fs.closeSync(dst);
  fs.unlinkSync(ACTION_LOG_PART);
}
console.log(`📝 [${HOURS}h 官方原生動作日誌檔導出成功] -> ${ACTION_LOG}`);

const cols = Object.keys(snapRows[0]);
fs.writeFileSync(
  path.join(OUT_DIR, 'snapshots.csv'),
  cols.join(',') + '\n' + snapRows.map((r) => cols.map((c) => r[c]).join(',')).join('\n')
);

fs.writeFileSync(path.join(OUT_DIR, 'snapshots.meta.json'), JSON.stringify({
  說明: '每一欄的來源。圖表只能畫這些欄位，不得在繪圖層再計算任何衍生值。',
  來源: {
    gameHours: 'harness 模擬時間（步數 × 0.1s）',
    reincarnations: 'G.player.reincarnations',
    invCount: 'G.inventory.length',
    towerFloor: 'G.tower.highest（已通關的最高樓層；G.tower.floor 不存在）',
    dps: 'currentDps()（js/combat.js:575，10 秒視窗；getStats() 沒有 dps 欄位）',
    atk: 'getStats().atk', matk: 'getStats().matk', def: 'getStats().def',
    critRate: 'getStats().critRate', critDmg: 'getStats().critDmg',
    totalKills: 'LOOT_STATS.kills（累積）',
    totalDrops: 'LOOT_STATS.dropRolls（累積掉落擲骰次數）',
    totalBattles: 'LOOT_STATS.battles（累積）',
    totalDeaths: 'LOOT_STATS.deaths（累積）',
    cumGold: 'LOOT_STATS.gold（累積獲得，非持有）',
    equipActive: 'G.equipActive（目前使用中的裝備組，0＝第 1 套）',
    zone: 'G.stage.zone（目前所在場景）',
    fieldLive: 'liveFieldEnemies().length（場上存活敵人數）',
    fieldCap: 'fieldMaxLiveEnemiesFor()（戰場容量）',
    stageTopZone: '已解鎖場景中最後一張的 ZONE_LIST 索引（isZoneUnlocked，含 demo 開放範圍）',
    stageTopBest: 'zoneBestProgress(最高場景)（該場景的最高關）',
    stageTopMax: 'zoneMaxStage(最高場景)（該場景的關卡上限）',
    ...Object.fromEntries(SNAP_VIEW_KEYS.map((k) => [k, `buildView().${k}（目前持有，非累積）`]))
  },
  提醒: [
    'CSV 裡的資源欄位（gold/scrap/essence/gems…）是「目前持有」，會因為消耗而下降。',
    '要顯示「累積總獲得」請讀 run_summary.json 的 lootStats（遊戲原生 LOOT_STATS）。',
    '兩者混用會得到嚴重偏低的數字——這是先前儀表板數據對不上的主因之一。'
  ]
}, null, 2));

const summary = {
  seed: SEED,
  edition: EDITION,
  gameHours: HOURS,
  /* 這份資料是什麼時候跑出來的（本機時間，秒級）。
     沒有這個欄位的話，儀表板讀到的快照究竟是剛跑完的還是幾小時前的完全分不出來——
     實際發生過拿三小時前的 sim_out 當成新結果去判斷 bug，查了半天才發現資料是舊的。 */
  startedAt: START_WALL_CLOCK,
  finishedAt: new Date().toISOString(),
  startSave: SAVE_PATH ? String(SAVE_PATH) : null,
  policy: { file: path.relative(ROOT, POLICY_PATH), name: policy.name, sha256: policyHash },

  /* ---- 線上／離線班表 ----
     gameHours 是遊戲時間（含離線）；onlineHours 才是實際跑了模擬的時數。兩者混用會把
     「輕度玩家 100 小時只在線 8.3 小時」讀成「跑了 100 小時的模擬」。
     offlineSettlements 逐筆記錄遊戲原生的離線結算結果，欄位是它自己的，不改名。 */
  schedule: {
    declaredDailyActiveHours: (typeof policy.dailyActiveHours === 'number') ? policy.dailyActiveHours : null,
    enabled: scheduleOn,
    ignoredByFlag: !!(scheduleDeclared && IGNORE_SCHEDULE),
    wallHours: HOURS,
    onlineHours: +(onlineSec / 3600).toFixed(3),
    offlineHours: +((HOURS * 3600 - onlineSec) / 3600).toFixed(3),
    offlineSettlements: offlineLog
  },
  /* 真人軌跡重播才有。remaining 非 0 代表軌跡沒跑完（--hours 太短，或重播提早分岔
     讓 GT 停住），此時這場的曲線不能拿去跟 AI 比。 */
  trace: TRACE_PATH ? policy.report() : null,
  /* GM 前置一律揭露：讀報告的人要看得出哪些狀態是模擬出來的、哪些是墊出來的。 */
  gmBootstrap: bootstrapLog,

  /* ---- 邊際效益評估器一律揭露 ----

     ⚠️ 這是本 harness 唯一帶有「模型」的地方，所以它的假設必須跟結果一起出現。

     評估器算的 DPS **只含普攻**，不含技能、連擊、範圍攻擊——實測會低估實際輸出
     約 5 倍。這對 ROI 排序無害（ROI 是比值，常數倍率會約掉），但任何人拿
     panels.eval.power 當「這隻角色的 DPS」都會錯得很離譜。

     model 裡的兩個係數（命中夾值、探針強度）在遊戲裡是內嵌在 resolveHit 的字面值，
     沒有具名函式可呼叫，只能宣告在評估器裡。tests/sim-evaluator.test.cjs 有哨兵
     比對 resolveHit 的原始碼，但那個哨兵盯的是「有沒有同步」，
     不是「這個模型準不準」——後者要靠這裡的揭露讓讀報告的人自己判斷。 */
  evaluator: policy.evalConfig ? {
    enabled: true,
    config: policy.evalConfig,
    model: (function () { try { return engine.panel('eval').model; } catch (e) { return null; } })(),
    警告: 'panels.eval.power 是模型尺度，只含普攻，不是實際 DPS；絕對時間一律經 currentDps() 校正'
  } : { enabled: false },
  determinism: { finalStateHash: stateHash(saveJson) },

  /* ---- 累積掉落統計（遊戲原生 LOOT_STATS，js/stats.js）----
     ⚠️ 這是「整場累積獲得」，與存檔裡的「目前持有」是兩回事：
     東西會被拆解、賣掉、消耗，所以持有量必定遠小於累積獲得量。
     儀表板的「累積總獲得」卡片必須讀這裡，讀存檔會得到偏低到不合理的數字。

     欄位（原生定義，不要改名）：
       battles/kills/deaths/dropRolls/gold  純量
       equip  { 稀有度index: 件數 }   稀有度對照見 js/data.js 的 RARITIES
       mats   { 素材key: 數量 }
       gems   { '種類:等級': 數量 }
       sources{ 來源: 同上結構 }      野外／高塔／工廠拆解／技能 各自分開 */
  lootStats: (() => {
    const ls = engine.ctx.LOOT_STATS;
    return ls ? JSON.parse(JSON.stringify(ls)) : null;
  })(),

  /* 稀有度索引 → 名稱對照，直接取自遊戲的 RARITIES，讓儀表板不必自己維護一份。
     先前儀表板把 R3 標成「史詩」（實際是獨特）、R4/R5 標成「傳奇」，就是自己抄名字抄錯。 */
  rarityNames: (() => {
    const R = engine.ctx.RARITIES || [];
    return R.map((r, i) => ({ index: i, key: r.key, name: r.name }));
  })(),
  equipSetSec: equipSetSec,
  /* 三套裝備各自的用途（讀策略的切套規則），鍵與 equipSetSec 相同（0 起）。真人軌跡沒有策略，為 null。 */
  equipSetRoles: TRACE_PATH ? null : equipSetRoles(JSON.parse(policySrc)),
  fieldLoad: fieldLoadStats.summary(),
  hpLoad: hpLoadStats.summary(),
  mpLoad: mpLoadStats.summary(),
  dpsZero: dpsZero,
  performance: {
    /* 實際跑掉的步數。啟用班表時它會少於 wallHours × 36000——離線那一段沒有跑 simStep，
       用 totalSteps 會把吞吐量灌水成好幾倍。 */
    steps: stepsDone,
    stepSeconds: engine.dt,
    elapsedSec: +elapsedSec.toFixed(2),
    stepsPerSec: Math.round(stepsDone / elapsedSec),
    /* 縮時倍率照遊戲時間（含離線）算：使用者關心的是「一場 100 小時的日子要跑多久」。 */
    speedupX: Math.round((HOURS * 3600) / elapsedSec),
    /* 面板按需建立的統計（--eager-panels 時為 null）。eagerEquivalentBuilds 是全建的話會建幾次，
       與 fullBuilds＋liteBuilds 對照就是省下多少；retries 是策略讀到沒建的面板而重跑的次數。 */
    panels: panelSupplier ? Object.assign({ mode: 'lazy' }, panelSupplier.stats) : { mode: 'eager' },
    projected100hSec: +(360000 / ((HOURS * 3600) / elapsedSec)).toFixed(1)
  },
  events: { counts: eventCounts, kept: eventsKept, dropped: eventsDropped, keptKinds: KEEP_KINDS ? Object.keys(KEEP_KINDS) : 'all' },
  decisions,
  /* 觀測與行動的節奏。observeEverySec < actEverySec 代表兩者已分離；相同則是未分離
     （＝2026-08-01 之前的行為，玩得少的人連戰鬥觀測都變粗）。 */
  cadence: {
    actEverySec: policy.decideEveryGameSec,
    observeEverySec: observeOn ? observeEvery : policy.decideEveryGameSec,
    separated: observeOn,
    observations: observations
  },
  /* 面板投影：策略宣告了哪些面板區塊不建。
     這會改變**策略看得到什麼**，所以必須跟結果一起揭露——不然事後看兩份報表
     會以為是同一種觀測條件下跑出來的。沒宣告就是 null＝全部照建。 */
  panelParams: policy.panelParams || null,
  commands: cmdStats,

  /* ---- 哨兵：策略靜靜失效的兩種情況 ----
     遊戲改版時不必把改了什麼同步給模擬器（數值、公式、常數都是從遊戲讀的），
     但有兩件事改了會讓策略無聲失準，所以主動報出來。 */

  /* (1) 指到解析不出值的狀態路徑＝面板欄位改名了，而策略還指著舊路徑。
         條件永遠不成立，那條規則就此不再送出任何指令，且沒有任何錯誤。 */
  badStatePaths: policy.badPaths(),

  /* (2) 協議指令表裡從未被送出過的指令＝從未被測到的玩家操作。
         這不一定是問題（有些指令本來就不該由 AI 用），但它是「策略還沒覆蓋什麼」的
         客觀清單——遊戲新增系統時，新指令會自動出現在這裡。 */
  untestedCommands: (() => {
    const sent = new Set(Object.keys(cmdStats).map((k) => k.split(' → ')[1]));
    return Object.keys(engine.ctx.COMMANDS).filter((name) => !sent.has(name));
  })(),
  invariantFailures: problems,
  final: (() => { const v = engine.view(); const s = engine.ctx.getStats(); const st = engine.state().stage || {}; return {
    /* stage／stageCurrent 是**目前所在場景**的最高關與所在關（每張地圖各自從第 1 關數起），
       不帶 zone 的話「關卡 29」分不出是荒漠還是冰原。存遊戲的場景鍵，顯示名稱由讀的人查 ZONES。 */
    level: v.level, zone: st.zone || null, stage: st.best || v.stage, stageCurrent: st.current || v.stage, gold: v.gold, reincarnations: engine.state().player.reincarnations || 0,
    atk: s.atk, matk: s.matk, inventory: (engine.state().inventory || []).length }; })()
};
fs.writeFileSync(path.join(OUT_DIR, 'run_summary.json'), JSON.stringify(summary, null, 2));

/* ---- 收尾檢查：日誌一則都沒有 = harness 壞了，不是「這局很安靜」---- */
if (eventsKept === 0) {
  console.error('\n❌ 原生事件 0 則。日誌管線壞了（shimDrainEvents 沒接上），不是遊戲很安靜。');
  process.exit(3);
}

console.log('\n──────── 完成 ────────');
console.log(`耗時        ${elapsedSec.toFixed(1)}s（${summary.performance.stepsPerSec.toLocaleString()} 步/秒，${summary.performance.speedupX.toLocaleString()}x）`);
console.log(`100h 推估   ${summary.performance.projected100hSec}s`);
console.log(`原生事件    保留 ${eventsKept.toLocaleString()} 則／丟棄 ${eventsDropped.toLocaleString()} 則（種類：${JSON.stringify(eventCounts)}）`);
console.log(`決策點      ${decisions.toLocaleString()} 次`);

if (summary.schedule.enabled) {
  const s = summary.schedule;
  const settled = s.offlineSettlements.filter((o) => o.settled);
  const kills = settled.reduce((a, o) => a + o.settled.kills, 0);
  console.log(`班表        遊戲時間 ${s.wallHours}h（含離線）＝ 在線 ${s.onlineHours}h ＋ 離線 ${s.offlineHours}h（每日在線 ${s.declaredDailyActiveHours}h）`);
  console.log(`離線結算    ${settled.length}/${s.offlineSettlements.length} 次生效，累計離線擊殺 ${kills.toLocaleString()}（遊戲原生固定費率，與線上 DPS 無關）`);
} else if (summary.schedule.ignoredByFlag) {
  console.log(`班表        已宣告 ${summary.schedule.declaredDailyActiveHours}h/日但被 --ignore-schedule 忽略，全程在線`);
}

if (summary.trace) {
  const t = summary.trace;
  console.log(`真人軌跡    送出 ${t.fired}/${t.commands} 道（錄製時就失敗的 ${t.failedWhenRecorded} 道也照送）`);
  if (t.remaining) {
    console.log(`⚠️ 還有 ${t.remaining} 道指令沒送出：重播只走到 gt=${t.lastGt}s，軌跡到 gt=${t.traceEndGt}s。`);
    console.log(`            加大 --hours，或先用 scripts/verify_trace.js 查是不是提早分岔了。`);
  }
}

const badPaths = Object.keys(summary.badStatePaths);
if (badPaths.length) {
  console.log(`⚠️ 失效路徑  ${badPaths.length} 條策略路徑解析不出值（面板欄位可能改名了）：`);
  badPaths.slice(0, 8).forEach((p) => console.log(`            ${p}（${summary.badStatePaths[p]} 次）`));
}
console.log(`未測到指令  ${summary.untestedCommands.length}/${Object.keys(engine.ctx.COMMANDS).length} 條協議指令從未被送出（清單見 run_summary.json）`);
console.log(`最終        Lv.${summary.final.level} stage ${summary.final.stage} 轉生 ${summary.final.reincarnations} 背包 ${summary.final.inventory}`);
console.log(`存檔雜湊    ${summary.determinism.finalStateHash.slice(0, 16)}`);
console.log(`輸出        ${path.relative(ROOT, OUT_DIR)}/  (save_final.json, snapshots.csv, native_events.jsonl, run_summary.json)`);
