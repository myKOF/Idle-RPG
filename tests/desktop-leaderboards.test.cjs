'use strict';
/* Steam 排行榜（docs/steam/STEAM_RELEASE_PLAN.md 4.9）：
   js/leaderboards.js 的算分、electron/steam-leaderboards.cjs 的邏輯（假的 native）、
   koffi 綁 steam_api64.dll 的結構大小（真的 dll，不需要 Steam 在跑）、js/desktop-leaderboards.js 的節流，以及接線。
   真正的上傳／下載要 Steam 用戶端＋AppID 480（Spacewar）實機驗證，見文件。 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Lb = require('../electron/steam-leaderboards.cjs');
const Steam = require('../electron/steam.cjs');

const root = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

function loadScores(zones) {
  const ctx = { ZONES: zones, module: { exports: {} } };
  vm.createContext(ctx);
  vm.runInContext(read('js/leaderboards.js'), ctx);
  return ctx.module.exports;
}

const ZONES = { desert: { maxStage: 100 }, Icefield: { maxStage: 150 }, mist_forest: { maxStage: 200 } };

/* ---------- js/leaderboards.js ---------- */

test('排行榜定義：API 名稱唯一且符合主行程的 LB_ 規則', () => {
  const { LEADERBOARDS } = loadScores(ZONES);
  const names = LEADERBOARDS.map((d) => d.apiName);
  assert.ok(names.length >= 1);
  assert.equal(new Set(names).size, names.length);
  names.forEach((n) => assert.match(n, Lb.LB_NAME_RE));
  LEADERBOARDS.forEach((d) => assert.ok(d.sort === 'desc' || d.sort === 'asc', d.apiName));
});

test('算分：野外通關數與 zoneClearedStage 同規則（cleared 與 best-1 取大、目前地圖讀 stage.best、夾上限）', () => {
  const { leaderboardScores } = loadScores(ZONES);
  const s = leaderboardScores({
    stage: { zone: 'Icefield', best: 41 },                // 目前地圖：讀 stage.best → 40
    zoneProgress: {
      desert: { best: 100, cleared: 100 },                // 最後一關打完：cleared 才分得出來
      Icefield: { best: 12, cleared: 5 },                 // zoneProgress 的舊值不算，目前地圖以 stage 為準
      mist_forest: { best: 3 },                           // 舊存檔沒有 cleared → best-1
      removed_zone: { best: 999, cleared: 999 }           // 表裡沒有的地圖不算
    },
    tower: { highest: 37 },
    player: { reincarnations: 4 }
  });
  assert.equal(s.LB_STAGES_CLEARED, 100 + 40 + 2);
  assert.equal(s.LB_TOWER_FLOOR, 37);
  assert.equal(s.LB_REINCARNATIONS, 4);
});

test('算分：缺欄位、垃圾值都是 0；超過 int32 夾住；不是物件回傳空物件', () => {
  const { leaderboardScores } = loadScores(ZONES);
  assert.deepEqual(JSON.parse(JSON.stringify(leaderboardScores(null))), {});
  const s = leaderboardScores({ tower: { highest: 'x' }, player: { reincarnations: -3 } });
  assert.equal(s.LB_STAGES_CLEARED, 0);
  assert.equal(s.LB_TOWER_FLOOR, 0);
  assert.equal(s.LB_REINCARNATIONS, 0);
  assert.equal(leaderboardScores({ tower: { highest: 1e12 } }).LB_TOWER_FLOOR, 2147483647);
});

/* ---------- electron/steam-leaderboards.cjs（假的 native） ---------- */

function fakeNative(opts = {}) {
  const calls = { find: [], upload: [], download: [] };
  const boards = opts.boards || { LB_TOWER_FLOOR: 11, LB_REINCARNATIONS: 12 };
  const results = new Map();
  let seq = 100;
  function issue(kind, data, failed) { const id = ++seq; results.set(id, { kind, data, failed }); return id; }
  return {
    calls,
    native: {
      find(name) { calls.find.push(name); return issue('find', { lb: boards[name] || 0, found: boards[name] ? 1 : 0 }, opts.findFails); },
      upload(lb, score) {
        calls.upload.push([lb, score]);
        if (opts.uploadInvalid) return 0;
        return issue('uploaded', { ok: opts.uploadRejected ? 0 : 1, lb, score, changed: 1, rankNew: 3, rankPrev: 9 });
      },
      download(lb, req, start, end) {
        calls.download.push([lb, req, start, end]);
        return issue('downloaded', { lb, entries: 555, count: 3 });
      },
      entryCount() { return 1234; },
      entry(h, i) { return { steamId: String(76561198000000000n + BigInt(i)), rank: i + 1, score: 100 - i }; },
      personaName(id) { return 'P' + id.slice(-1); },
      mySteamId() { return String(76561198000000001n); },
      poll(id, kind) {
        if (opts.neverDone) return null;
        const r = results.get(id);
        assert.equal(r.kind, kind);
        return r.failed ? { failed: true } : { failed: false, data: r.data };
      }
    }
  };
}

test('沒有 native：上傳與讀取都是 enabled:false 的空結果', async () => {
  const lb = Lb.create({ reason: '未連線 Steam' });
  assert.deepEqual(await lb.upload({ LB_TOWER_FLOOR: 5 }), { enabled: false, uploaded: [], skipped: [], missing: [], failed: [] });
  const e = await lb.entries('LB_TOWER_FLOOR');
  assert.equal(e.enabled, false);
  assert.equal(e.ok, false);
  assert.equal(lb.status().reason, '未連線 Steam');
});

test('上傳：KeepBest；handle 快取；本次已送過不高於的分數略過；名稱與分數不合法直接丟掉', async () => {
  const f = fakeNative();
  const lb = Lb.create({ native: f.native, pollMs: 1 });
  const r1 = await lb.upload({ LB_TOWER_FLOOR: 30, LB_REINCARNATIONS: 2, bad_name: 9, LB_ZERO: 0, LB_FLOAT: 1.5, LB_BIG: 2 ** 31 });
  assert.deepEqual(r1.uploaded.map((u) => [u.name, u.score, u.changed, u.rank, u.prevRank]),
    [['LB_TOWER_FLOOR', 30, true, 3, 9], ['LB_REINCARNATIONS', 2, true, 3, 9]]);
  assert.deepEqual(f.calls.upload, [[11, 30], [12, 2]]);

  const r2 = await lb.upload({ LB_TOWER_FLOOR: 30, LB_REINCARNATIONS: 3 });
  assert.deepEqual(r2.skipped, ['LB_TOWER_FLOOR']);
  assert.deepEqual(r2.uploaded.map((u) => u.name), ['LB_REINCARNATIONS']);
  assert.deepEqual(f.calls.find, ['LB_TOWER_FLOOR', 'LB_REINCARNATIONS']);   // handle 只查一次
  assert.equal(lb.status().uploads, 3);
  assert.deepEqual(lb.status().best, { LB_TOWER_FLOOR: 30, LB_REINCARNATIONS: 3 });
});

test('後台沒建立的排行榜：只記一次日誌、快取「不存在」，不影響其他榜', async () => {
  const f = fakeNative();
  const logs = [];
  const lb = Lb.create({ native: f.native, pollMs: 1, log: (...a) => logs.push(a.join(' ')) });
  const r = await lb.upload({ LB_NOT_THERE: 5, LB_TOWER_FLOOR: 1 });
  assert.deepEqual(r.missing, ['LB_NOT_THERE']);
  assert.deepEqual(r.uploaded.map((u) => u.name), ['LB_TOWER_FLOOR']);
  await lb.upload({ LB_NOT_THERE: 6 });
  assert.equal(f.calls.find.filter((n) => n === 'LB_NOT_THERE').length, 1);
  assert.equal(logs.filter((l) => l.includes('LB_NOT_THERE') && l.includes('找不到')).length, 1);
  assert.deepEqual(lb.status().missing, ['LB_NOT_THERE']);
});

test('上傳失敗不記為最佳分數（下次會重送）；Find 連線失敗不快取', async () => {
  const f = fakeNative({ uploadRejected: true });
  const lb = Lb.create({ native: f.native, pollMs: 1 });
  const r = await lb.upload({ LB_TOWER_FLOOR: 8 });
  assert.deepEqual(r.failed, ['LB_TOWER_FLOOR']);
  assert.deepEqual(lb.status().best, {});
  await lb.upload({ LB_TOWER_FLOOR: 8 });
  assert.equal(f.calls.upload.length, 2);

  const g = fakeNative({ findFails: true });
  const lb2 = Lb.create({ native: g.native, pollMs: 1 });
  assert.deepEqual((await lb2.upload({ LB_TOWER_FLOOR: 1 })).missing, ['LB_TOWER_FLOOR']);
  await lb2.upload({ LB_TOWER_FLOOR: 1 });
  assert.equal(g.calls.find.length, 2);
  assert.deepEqual(lb2.status().missing, []);
});

test('Steam 一直沒回應：逾時當失敗，不會卡住後面的操作', async () => {
  const f = fakeNative({ neverDone: true });
  const lb = Lb.create({ native: f.native, pollMs: 1, timeoutMs: 20 });
  const r = await lb.upload({ LB_TOWER_FLOOR: 1 });
  assert.deepEqual(r.missing, ['LB_TOWER_FLOOR']);   // Find 逾時 → 拿不到 handle
  const e = await lb.entries('LB_TOWER_FLOOR');
  assert.equal(e.ok, false);
});

test('讀取：預設範圍、aroundUser 相對範圍、上限 100 筆；標出自己；名稱不合法不呼叫 Steam', async () => {
  const f = fakeNative();
  const lb = Lb.create({ native: f.native, pollMs: 1 });
  const g = await lb.entries('LB_TOWER_FLOOR');
  assert.equal(g.ok, true);
  assert.equal(g.total, 1234);
  assert.deepEqual(g.entries.map((e) => [e.rank, e.score, e.me]), [[1, 100, false], [2, 99, true], [3, 98, false]]);
  assert.equal(g.entries[1].name, 'P1');
  await lb.entries('LB_TOWER_FLOOR', { request: 'aroundUser' });
  await lb.entries('LB_TOWER_FLOOR', { request: 'global', start: 50, end: 900 });
  await lb.entries('LB_TOWER_FLOOR', { request: 'friends' });
  assert.deepEqual(f.calls.download, [[11, 0, 1, 10], [11, 1, -5, 5], [11, 0, 50, 149], [11, 2, 1, 10]]);
  const bad = await lb.entries('../etc');
  assert.equal(bad.ok, false);
  assert.equal(f.calls.download.length, 4);
});

test('holdsCallbacks：有 call 在等才暫停 steamworks.js 回呼，最多 holdMaxMs；等待期間每次輪詢自己 RunFrame', async () => {
  let t = 1000;
  let frames = 0;
  let release = false;
  const f = fakeNative();
  const poll = f.native.poll;
  const native = Object.assign({}, f.native, {
    runFrame() { frames++; },
    poll(id, kind) { return release ? poll(id, kind) : null; }
  });
  const lb = Lb.create({ native, pollMs: 1, timeoutMs: 60000, holdMaxMs: 500, now: () => t });
  assert.equal(lb.holdsCallbacks(), false);   // 沒事時不擋
  const p = lb.entries('LB_TOWER_FLOOR');
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(lb.holdsCallbacks(), true);
  assert.ok(frames > 0, '等待中要自己 RunFrame');
  t += 600;                                   // 等太久：放行 steamworks.js（Overlay 等回呼不能一直卡著）
  assert.equal(lb.holdsCallbacks(), false);
  release = true;
  assert.equal((await p).ok, true);
  assert.equal(lb.holdsCallbacks(), false);
});

/* ---------- koffi 綁真的 steam_api64.dll（不需要 Steam 在跑） ---------- */

test('bindNative：koffi 載得起 steamworks.js 帶的 dll，回呼結構大小與 SDK（pack 8）一致', () => {
  const dll = path.join(root, 'node_modules', 'steamworks.js', 'dist', 'win64', 'steam_api64.dll');
  if (process.platform !== 'win32' || !fs.existsSync(dll)) return;
  const native = Lb.bindNative(require('koffi'), dll);
  assert.deepEqual(native.sizes, { find: 16, downloaded: 24, uploaded: 32, entry: 32 });
  // 沒有 SteamAPI_Init：介面指標是 null，呼叫要丟錯（create 會接住），不能當掉行程
  assert.throws(() => native.find('LB_TOWER_FLOOR'), /不可用/);
  assert.equal(native.mySteamId(), '');
});

/* ---------- electron/steam.cjs 接線 ---------- */

function fakeSteamLib(opts = {}) {
  return {
    restartAppIfNecessary() { return false; },
    init() {
      if (opts.initThrows) throw new Error('Steam is not running');
      return { achievement: { isActivated: () => false, activate: () => true }, stats: { store: () => true } };
    },
    electronEnableSteamOverlay() {}
  };
}

test('steam.cjs：init 成功後才建立排行榜；建立失敗只關排行榜，成就照常', async () => {
  let made = 0;
  const s1 = Steam.create({ cliAppId: 480, loadLib: () => fakeSteamLib({ initThrows: true }), createLeaderboards: () => { made++; } });
  assert.equal(made, 0);
  assert.equal(s1.status().leaderboards.enabled, false);
  assert.equal((await s1.uploadLeaderboardScores({ LB_TOWER_FLOOR: 1 })).enabled, false);

  const logs = [];
  const s2 = Steam.create({ cliAppId: 480, loadLib: () => fakeSteamLib(), createLeaderboards: () => { throw new Error('koffi 壞了'); }, log: (...a) => logs.push(a.join(' ')) });
  assert.equal(s2.status().enabled, true);
  assert.equal(s2.status().leaderboards.enabled, false);
  assert.match(s2.status().leaderboards.reason, /koffi 壞了/);
  assert.deepEqual(s2.activateAchievements(['ACH_001']).activated, ['ACH_001']);
  assert.ok(logs.some((l) => l.includes('排行榜關閉')));

  const f = fakeNative();
  const s3 = Steam.create({ cliAppId: 480, loadLib: () => fakeSteamLib(), createLeaderboards: (log) => Lb.create({ native: f.native, pollMs: 1, log }) });
  assert.equal(s3.status().leaderboards.enabled, true);
  assert.deepEqual((await s3.uploadLeaderboardScores({ LB_TOWER_FLOOR: 4 })).uploaded.map((u) => u.score), [4]);
  assert.equal((await s3.leaderboardEntries('LB_TOWER_FLOOR')).ok, true);
});

test('steam.cjs：init 之前接管 runCallbacks，排行榜有 call 在等時跳過；接管失敗 Steam 照常', () => {
  /* 模擬 steamworks.js index.js：init 當下才從原生模組取出 runCallbacks */
  function libOver(binding) {
    const lib = fakeSteamLib();
    const init = lib.init;
    lib.init = function () { lib.loop = binding.runCallbacks; return init.apply(this, arguments); };
    return lib;
  }
  let real = 0;
  const binding = { runCallbacks() { real++; } };
  let holding = true;
  const lib = libOver(binding);
  const s = Steam.create({
    cliAppId: 480, loadLib: () => lib, loadBinding: () => binding,
    createLeaderboards: () => Object.assign(Lb.create({ native: fakeNative().native }), { holdsCallbacks: () => holding })
  });
  assert.equal(s.status().callbackGate, true);
  lib.loop();
  assert.equal(real, 0, '排行榜在等結果：不能讓 steamworks.js 把結果取走');
  holding = false;
  lib.loop();
  assert.equal(real, 1);
  const gated = binding.runCallbacks;
  assert.equal(Steam.gateCallbacks(binding, () => true), true);   // 同一行程重複 create 不會包兩層
  assert.equal(binding.runCallbacks, gated);

  const logs = [];
  const s2 = Steam.create({ cliAppId: 480, loadLib: () => fakeSteamLib(), loadBinding: () => { throw new Error('找不到 .node'); }, log: (...a) => logs.push(a.join(' ')) });
  assert.equal(s2.status().enabled, true);
  assert.equal(s2.status().callbackGate, false);
  assert.ok(logs.some((l) => l.includes('runCallbacks')));
});

/* ---------- js/desktop-leaderboards.js（主執行緒節流） ---------- */

function loadDesktop(hostImpl) {
  const timers = [];
  let clock = 1000000;
  const ctx = {
    console: { warn() {} },
    Promise,
    Date: { now: () => clock },
    setTimeout: (fn, ms) => { timers.push({ fn, at: clock + ms }); return timers.length; },
    window: hostImpl ? { ApexHost: { steam: hostImpl } } : {},
    leaderboardScores: (save) => save.lb
  };
  vm.createContext(ctx);
  vm.runInContext(read('js/desktop-leaderboards.js'), ctx);
  return {
    D: vm.runInContext('DesktopLeaderboards', ctx),
    advance(ms) { clock += ms; },
    async runDue() {
      const due = timers.filter((t) => t.at <= clock && !t.done);
      due.forEach((t) => { t.done = true; t.fn(); });
      await new Promise((r) => setImmediate(r));
      await new Promise((r) => setImmediate(r));
    }
  };
}

test('網頁版（沒有 ApexHost.steam）：全部空操作', async () => {
  const { D } = loadDesktop(null);
  assert.equal(D.enabled, false);
  D.onPersist({ LB_TOWER_FLOOR: 3 });
  D.syncFromSave({ lb: { LB_TOWER_FLOOR: 3 } });
  assert.equal(await D.entries('LB_TOWER_FLOOR'), null);
});

test('桌面版：第一次立刻送；之後至少隔 5 分鐘、期間合併取最高；沒變高不送；連線失敗下次重送', async () => {
  const sent = [];
  let fail = null;
  const host = {
    uploadLeaderboardScores(s) { sent.push(JSON.parse(JSON.stringify(s))); return Promise.resolve({ enabled: true, failed: fail ? [fail] : [] }); },
    leaderboardEntries: (name, q) => Promise.resolve({ name, q })
  };
  const t = loadDesktop(host);
  assert.equal(t.D.enabled, true);
  t.D.syncFromSave({ lb: { LB_TOWER_FLOOR: 10, LB_REINCARNATIONS: 0 } });
  await t.runDue();
  assert.deepEqual(sent, [{ LB_TOWER_FLOOR: 10 }]);

  t.D.onPersist({ LB_TOWER_FLOOR: 10 });              // 沒變高：不排程
  t.D.onPersist({ LB_TOWER_FLOOR: 12, LB_REINCARNATIONS: 1 });
  t.D.onPersist({ LB_TOWER_FLOOR: 11, LB_REINCARNATIONS: 2 });
  t.advance(60 * 1000);
  await t.runDue();
  assert.equal(sent.length, 1);                       // 還沒滿 5 分鐘
  fail = 'LB_REINCARNATIONS';
  t.advance(4 * 60 * 1000);
  await t.runDue();
  assert.deepEqual(sent[1], { LB_TOWER_FLOOR: 12, LB_REINCARNATIONS: 2 });

  fail = null;
  t.D.onPersist({ LB_TOWER_FLOOR: 12, LB_REINCARNATIONS: 2 });   // 失敗的那榜會重送，成功的不會
  t.advance(5 * 60 * 1000);
  await t.runDue();
  assert.deepEqual(sent[2], { LB_REINCARNATIONS: 2 });

  assert.deepEqual(JSON.parse(JSON.stringify(await t.D.entries('LB_TOWER_FLOOR', { request: 'friends' }))), { name: 'LB_TOWER_FLOOR', q: { request: 'friends' } });
});

test('桌面版：外殼回報 Steam 沒接（enabled:false）不記為已送', async () => {
  const sent = [];
  const t = loadDesktop({ uploadLeaderboardScores(s) { sent.push(s); return Promise.resolve({ enabled: false }); } });
  t.D.onPersist({ LB_TOWER_FLOOR: 5 });
  await t.runDue();
  t.D.onPersist({ LB_TOWER_FLOOR: 5 });
  t.advance(5 * 60 * 1000);
  await t.runDue();
  assert.equal(sent.length, 2);
});

/* ---------- 接線 ---------- */

test('接線：Worker 載入算分並夾帶在 persist；bridge 寫入成功才轉送；開機補發；頁面載入順序', () => {
  const worker = read('js/worker/sim.worker.js');
  assert.match(worker, /'\.\.\/leaderboards\.js\?v=[^']+'/);
  assert.match(worker, /if \(state === G && typeof leaderboardScores === 'function'\) payload\.lb = leaderboardScores\(G\);/);
  assert.match(worker, /post\(MSG_OUT\.PERSIST, \{ token: token, kind: kind, payload: payload \}\)/);

  const bridge = read('js/bridge.js');
  assert.match(bridge, /if \(!err && msg\.payload\.lb && typeof DesktopLeaderboards !== 'undefined'\) DesktopLeaderboards\.onPersist\(msg\.payload\.lb\);/);
  assert.match(read('js/main.js'), /DesktopLeaderboards\.syncFromSave\(save\)/);

  const html = read('index.html');
  const at = (src) => html.indexOf('<script src="' + src);
  assert.ok(at('js/data.js') >= 0 && at('js/data.js') < at('js/leaderboards.js'));
  assert.ok(at('js/leaderboards.js') < at('js/desktop-leaderboards.js'));
  assert.ok(at('js/desktop-leaderboards.js') < at('js/main.js'));
});

test('接線：preload／IPC／打包帶 koffi，安裝包版拿掉 koffi', () => {
  const preload = read('electron/preload.cjs');
  assert.match(preload, /ipc\.invoke\('steam:leaderboard-upload', clean\)/);
  assert.match(preload, /ipc\.invoke\('steam:leaderboard-entries', String\(name\)/);
  const main = read('electron/main.cjs');
  assert.match(main, /ipcMain\.handle\('steam:leaderboard-upload', guard\(/);
  assert.match(main, /ipcMain\.handle\('steam:leaderboard-entries', guard\(/);
  const build = read('tools/desktop/build_desktop.cjs');
  assert.match(build, /\['@koromix\/koffi-win32-x64', 'win32_x64\/koffi\.node', 'build\/koffi\/win32_x64\/koffi\.node'\]/);
  assert.match(build, /rmrf\(path\.join\(STAGE, 'electron', 'vendor', 'koffi'\)\)/);
  const pkg = JSON.parse(read('package.json'));
  assert.match(pkg.dependencies.koffi, /^\d+\.\d+\.\d+$/);   // 精確版本：原生檔路徑依版本而定
});
