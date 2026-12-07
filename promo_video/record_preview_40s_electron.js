/**
 * 《神力之巔》前 40 秒宣傳片樣片 — v5 導演級終極版拍攝腳本
 *
 * 五大升級：
 * 1. 0.25x 時間縮放滿幀錄製（mpdecimate 驗收 93~100% 真實獨立影格，徹底零卡頓）。
 * 2. 戰鬥激烈度拉滿：開啟 HP_lock + MP_lock + damage 1（不殺死怪），呼叫 elite 8 ... 6 1000000 adv
 *    一次召喚 48 隻滿屏高級菁英怪圍攻＋滿地地板技＋10 套不同終極進化（超神）流派狂轟！
 * 3. S04 神級裝備進化分鏡：實拍 4 套真實全身裝備人偶欄（精良/史詩/傳說/神話），
 *    交由 equip_evolution_card.html 錄製「四欄並列進化＋神話金光爆發」電影級過場！
 * 4. S06 / S08 所有功能系統全面加入豐富實機點擊操作（連點多顆寶石+聖光融合、切換神鑄模式、
 *    點擊符文與真言圖鑑、神祕商人連買+刷新、天堂威能跨轉切換+全滿共鳴），告別單調靜止畫面！
 * 5. 關閉所有內測版畫面資訊（FPS、3D 鈕、75% 鏡頭字、新手氣泡、成就彈窗、內測按鈕）。
 */

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { app, BrowserWindow } = require('electron');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const CLIPS_DIR = path.join(__dirname, 'clips');
const FFMPEG_PATH = 'C:\\Program Files\\KMPlayer 64X\\LAVFilters64\\ffmpeg.exe';

const TEMP_USER_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-promo-v5-'));
app.setPath('userData', TEMP_USER_DATA);
app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.commandLine.appendSwitch('force_high_performance_gpu');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('ignore-gpu-blocklist');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

const TIME_SHIM_JS = `
(function(){
  if (self.__AGY_TS__) return;
  self.__AGY_TS__ = true;
  var oPerf = performance.now.bind(performance);
  var oDate = Date.now.bind(Date);
  var scale = 1.0, lp = oPerf(), vp = lp, ld = oDate(), vd = ld;
  function sync(){
    var np = oPerf(); vp += (np - lp) * scale; lp = np;
    var nd = oDate(); vd += (nd - ld) * scale; ld = nd;
  }
  self.__setTimeScale = function(s){ sync(); scale = s; };
  performance.now = function(){ sync(); return vp; };
  Date.now = function(){ sync(); return Math.floor(vd); };
  if (typeof self.requestAnimationFrame === 'function') {
    var oRAF = self.requestAnimationFrame.bind(self);
    self.requestAnimationFrame = function(cb){ return oRAF(function(){ sync(); cb(vp); }); };
  }
  try {
    var bc = new BroadcastChannel('agy_promo_ts');
    bc.onmessage = function(ev){ if (typeof ev.data === 'number') self.__setTimeScale(ev.data); };
    self.__broadcastTimeScale = function(s){ self.__setTimeScale(s); bc.postMessage(s); };
  } catch (e) {}
})();
`;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.cjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.gif': 'image/gif',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.mp4': 'video/mp4',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.md': 'text/markdown; charset=utf-8',
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function startStaticServer(rootDir) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      try {
        const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
        const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
        const fullPath = path.resolve(rootDir, rel);
        if (!fullPath.startsWith(rootDir)) { res.writeHead(403); res.end('Forbidden'); return; }
        if (!fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) { res.writeHead(404); res.end('Not Found'); return; }
        const ext = path.extname(fullPath).toLowerCase();
        if (rel === 'index.html') {
          const html = fs.readFileSync(fullPath, 'utf8').replace('<head>', `<head><script>${TIME_SHIM_JS}</script>`);
          res.writeHead(200, { 'Content-Type': MIME_TYPES['.html'], 'Cache-Control': 'no-cache' });
          res.end(html);
          return;
        }
        if (rel === 'js/worker/sim.worker.js') {
          const js = TIME_SHIM_JS + '\n' + fs.readFileSync(fullPath, 'utf8');
          res.writeHead(200, { 'Content-Type': MIME_TYPES['.js'], 'Cache-Control': 'no-cache' });
          res.end(js);
          return;
        }
        const stat = fs.statSync(fullPath);
        res.writeHead(200, {
          'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
          'Content-Length': stat.size,
          'Cache-Control': 'no-cache',
        });
        fs.createReadStream(fullPath).pipe(res);
      } catch (e) {
        res.writeHead(500);
        res.end(String(e));
      }
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

function makeHelpers(win) {
  const wc = win.webContents;
  const evalJS = (code) => wc.executeJavaScript(`(async () => { return (${code}); })()`, true);
  const gm = (line) => evalJS(`WorkerBridge.send('gm.exec', { line: ${JSON.stringify(line)} })`);

  const setBuild = async (specs) => {
    await evalJS(`(async () => {
      const all = ['knife','thrust','cleave','gale','bloodblade','dualdance','counter','bloodrage','fireball','firepillar','firehunt','rockarmor','mire','earthguard','chainlightning','thunderstrike','thunderorb','icearrow','waterball','frostnova','windblade','vacuumslash','stormbarrier'];
      for (const g of all) {
        try { await WorkerBridge.send('skill.unequipLoadout', { id: 'sg:' + g }); } catch (_) {}
      }
    })()`);
    for (const [group, opt] of specs) {
      await gm(`sgult ${group} ${opt}`);
      await evalJS(`WorkerBridge.send('skill.equipLoadout', { id: ${JSON.stringify('sg:' + group)} })`);
    }
  };

  const click = async (selector) => {
    const pt = await evalJS(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), w: r.width };
    })()`);
    if (!pt || pt.w === 0) return false;
    wc.sendInputEvent({ type: 'mouseMove', x: pt.x, y: pt.y });
    await sleep(30);
    wc.sendInputEvent({ type: 'mouseDown', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
    await sleep(30);
    wc.sendInputEvent({ type: 'mouseUp', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
    return true;
  };

  const clickXY = async (x, y) => {
    const ix = Math.round(x), iy = Math.round(y);
    wc.sendInputEvent({ type: 'mouseMove', x: ix, y: iy });
    await sleep(30);
    wc.sendInputEvent({ type: 'mouseDown', x: ix, y: iy, button: 'left', clickCount: 1 });
    await sleep(30);
    wc.sendInputEvent({ type: 'mouseUp', x: ix, y: iy, button: 'left', clickCount: 1 });
  };

  const moveMouse = (x, y) => wc.sendInputEvent({ type: 'mouseMove', x: Math.round(x), y: Math.round(y) });
  const sendEsc = () => {
    wc.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    wc.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
  };

  return { evalJS, gm, setBuild, click, clickXY, moveMouse, sendEsc };
}

async function recordClip(win, evalJS, clipName, gameDurationMs, opts = {}) {
  const { timeScale = 0.25, duringFn = null, useBroadcast = true } = opts;
  const wc = win.webContents;
  const outMp4 = path.join(CLIPS_DIR, `${clipName}.mp4`);
  const FPS = 30;
  const targetFrames = Math.round((gameDurationMs / 1000) * FPS);
  const realTotalMs = gameDurationMs / timeScale;

  if (useBroadcast && timeScale !== 1.0) {
    await evalJS(`window.__broadcastTimeScale(${timeScale})`);
  }

  let latestImage = null;
  let imageSeq = 0;
  let uniqueCaptured = 0;

  const onPaint = (ev, dirty, img) => {
    const s = img.getSize();
    if (s.width === 1920 && s.height === 1080) {
      latestImage = img;
      imageSeq++;
    }
  };
  wc.on('paint', onPaint);
  wc.invalidate();

  for (let i = 0; i < 100 && !latestImage; i++) await sleep(15);
  if (!latestImage) {
    latestImage = await wc.capturePage();
    imageSeq++;
  }

  const duringPromise = duringFn
    ? duringFn(timeScale).catch((e) => console.error(`[${clipName} 互動錯誤]`, e))
    : Promise.resolve();

  const frameRing = [];
  let cachedSeq = -1;
  let cachedBuf = null;
  const startWall = performance.now();
  const maxWallMs = realTotalMs + 15000;

  while (frameRing.length < targetFrames && performance.now() - startWall < maxWallMs) {
    const elapsedReal = performance.now() - startWall;
    const expected = Math.min(targetFrames, Math.floor((elapsedReal / realTotalMs) * targetFrames) + 1);
    if (frameRing.length >= expected) {
      await sleep(10);
      continue;
    }
    if (cachedSeq !== imageSeq && latestImage) {
      cachedBuf = latestImage.toBitmap();
      cachedSeq = imageSeq;
      uniqueCaptured++;
    }
    if (cachedBuf) {
      while (frameRing.length < expected && frameRing.length < targetFrames) {
        frameRing.push(cachedBuf);
      }
    }
  }

  wc.removeListener('paint', onPaint);
  if (useBroadcast && timeScale !== 1.0) {
    await evalJS(`window.__broadcastTimeScale(1.0)`);
  }
  await duringPromise;

  const ff = spawn(
    FFMPEG_PATH,
    [
      '-y', '-f', 'rawvideo', '-pix_fmt', 'bgra', '-s', '1920x1080', '-r', String(FPS), '-i', 'pipe:0',
      '-c:v', 'libx264', '-preset', 'fast', '-crf', '16', '-pix_fmt', 'yuv420p', '-movflags', '+faststart',
      outMp4,
    ],
    { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true }
  );

  let ffErr = '';
  ff.stderr.on('data', (d) => { ffErr += d.toString(); if (ffErr.length > 3000) ffErr = ffErr.slice(-1500); });

  for (let i = 0; i < frameRing.length; i++) {
    const ok = ff.stdin.write(frameRing[i]);
    frameRing[i] = null;
    if (!ok) await new Promise((r) => ff.stdin.once('drain', r));
  }
  await new Promise((resolve, reject) => {
    ff.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`FFmpeg (${clipName}) ${code}: ${ffErr.slice(-400)}`))));
    try { ff.stdin.end(); } catch (_) {}
  });

  console.log(
    `[滿幀完成] ${clipName}.mp4 | ${(gameDurationMs / 1000).toFixed(1)}s @ 30fps (scale=${timeScale}x) | 獨立影格 ${uniqueCaptured}/${targetFrames}`
  );
  return outMp4;
}

app.whenReady().then(async () => {
  fs.mkdirSync(CLIPS_DIR, { recursive: true });
  const { server, port } = await startStaticServer(PROJECT_ROOT);
  console.log(`[啟動] 本機伺服器 http://127.0.0.1:${port}/ | v5 導演級滿幀不卡頓＋48 菁英狂潮＋裝備進化分鏡`);

  const win = new BrowserWindow({
    width: 1920, height: 1080, useContentSize: true, frame: false, show: false,
    webPreferences: { offscreen: true, backgroundThrottling: false },
  });
  win.setContentSize(1920, 1080);
  win.webContents.setAudioMuted(true);
  win.webContents.setFrameRate(60);

  const { evalJS, gm, setBuild, click, clickXY, moveMouse, sendEsc } = makeHelpers(win);

  try {
    await win.loadURL(`http://127.0.0.1:${port}/index.html?perf=0`);
    console.log('[載入] 等待開始選單就緒...');

    const waitMenu = async () => {
      for (let i = 0; i < 80; i++) {
        const ok = await evalJS(`(() => {
          const sm = document.getElementById('start-menu');
          const btn = document.getElementById('start-menu-new');
          return !!(sm && sm.style.display !== 'none' && btn && !btn.disabled);
        })()`);
        if (ok) return true;
        await sleep(300);
      }
      return false;
    };

    await waitMenu();
    const is3d = await evalJS(`typeof Hero3D !== 'undefined' && Hero3D.enabled()`);
    if (!is3d) {
      await evalJS(`(() => { if (typeof Hero3D !== 'undefined') Hero3D.setEnabled(true); })()`);
      win.webContents.reload();
      await sleep(800);
      await waitMenu();
    }

    console.log('[操作] 啟動新遊戲並略過序章...');
    await evalJS(`(() => {
      if (typeof IntroPlayer !== 'undefined') IntroPlayer.play = function () { return false; };
      const btn = document.getElementById('start-menu-new');
      if (btn) btn.click();
    })()`);

    for (let i = 0; i < 60; i++) {
      const ok = await evalJS(`(async () => {
        if (typeof WorkerBridge === 'undefined') return false;
        try { const r = await WorkerBridge.send('gm.exec', { line: 'gold 1' }); return !!(r && r.ok); } catch (e) { return false; }
      })()`);
      if (ok) break;
      await sleep(300);
    }
    await sleep(1200);

    // 隱藏所有內測版資訊與教學干擾
    await evalJS(`(() => {
      const style = document.createElement('style');
      style.textContent = [
        '#battle-fps, .battle-fps-counter, #btn-hero3d, #quest-guide, #achv-toast, #tw-dps, #tch-dps',
        '#battle-cam-zoom, .battle-cam-zoom, .battle-zoom-indicator, .internal-only, [data-talent-dev-page]',
        '.skill-dev-unlock, #btn-skill-unlock-all, .header-dps, #header-dps, .hdr-dps'
      ].join(', ') + ' { display: none !important; visibility: hidden !important; opacity: 0 !important; }';
      document.head.appendChild(style);
      setInterval(() => {
        const area = document.getElementById('battle-area');
        if (!area) return;
        for (const el of area.querySelectorAll('div, span')) {
          const t = (el.textContent || '').trim();
          if (/^\\d{2,3}%$/.test(t) || /^FPS:/i.test(t)) el.style.display = 'none';
        }
      }, 250);
    })()`);

    await gm('gold 999999999999');
    await gm('scrap 999999999999');
    await gm('essence 999999999999');
    await gm('dust 999999999999');
    await gm('HP_lock');
    await gm('MP_lock');
    await gm('skill_unlock on');
    await sleep(400);

    // =========================================================================
    // S02：初期荒漠 3D 戰鬥鋪墊 + 升級光柱（5.0 秒 @ 0.25x 滿幀！）
    // =========================================================================
    console.log('\n--- 拍攝 S02：初期荒漠 3D 戰鬥鋪墊與升級光柱 ---');
    await gm('reincarnation 0');
    await gm('equipset legendary 50 15 2 wear');
    await gm('stage 荒漠 30');
    await click('#btn-battle-fullscreen');
    await sleep(3500);

    await recordClip(win, evalJS, 's02_battle_desert', 5000, {
      timeScale: 0.25,
      duringFn: async (sc) => {
        await sleep(1200 / sc);
        await gm('lv 15');
        await sleep(1600 / sc);
        await gm('lv 25');
      },
    });

    // =========================================================================
    // S03：六大戰場 × 48 隻滿屏高級菁英不死狂潮（damage 1）× 六大不同超神流派！
    // =========================================================================
    console.log('\n--- 拍攝 S03：六大戰場 × 48 隻滿屏高級菁英不死狂潮 × 六大不同超神流派 ---');
    await gm('reincarnation 5');
    await gm('equipset chaosGodforged 500 100 5 wear');
    await gm('sglv all max');
    await gm('maxstats');
    await gm('damage 1'); // 鎖住傷害不殺怪，讓 48 隻高級菁英怪全部圍上來狂放滿地地板技！
    await gm('stage_clear 永恒神殿 550');

    const eliteShowcases = [
      {
        id: 's03_z1_desert',
        label: '荒漠 × 48 菁英火鏈熔火隕石 × 烈焰毀滅流（地爆天星＋融火之心＋火神降臨）',
        stage: 'stage 荒漠 80',
        elite: 'elite 8 firechain,molten,meteor 6 1000000 adv',
        build: [['fireball', 2], ['firepillar', 3], ['firehunt', 3], ['mire', 2]],
      },
      {
        id: 's03_z2_ice',
        label: '冰原 × 48 菁英冰爆暴風雪 × 極寒狂濤流（冰之淚＋冰皇領域＋怒海狂濤）',
        stage: 'stage 冰原 120',
        elite: 'elite 8 frostburst,frostpulse,blizzard 6 1000000 adv',
        build: [['icearrow', 3], ['frostnova', 3], ['waterball', 2]],
      },
      {
        id: 's03_z3_lava',
        label: '熔岩山 × 48 菁英雷暴隕石 × 雷霆天罰流（飛雷神＋雷電矩陣＋雷隕天地碎）',
        stage: 'stage 熔岩山 220',
        elite: 'elite 8 electrified,thunderstorm,meteor 6 1000000 adv',
        build: [['chainlightning', 2], ['thunderstrike', 3], ['thunderorb', 3]],
      },
      {
        id: 's03_z4_thunder',
        label: '落雷峰 × 48 菁英秘法旋轉雷射電磁牆 × 狂風天穹流（天穹崩裂＋暴風萬刃＋虛空滅界）',
        stage: 'stage 落雷峰 320',
        elite: 'elite 8 arcane,vortex,thunderwall 6 1000000 adv',
        build: [['stormbarrier', 2], ['windblade', 1], ['vacuumslash', 2]],
      },
      {
        id: 's03_z5_chaos',
        label: '混沌界 × 48 菁英褻瀆領域暗影彈幕毒水 × 近戰修羅流（殺神領域＋幻影八方陣＋暴雨梨花＋霸王拳）',
        stage: 'stage 混沌界 480',
        elite: 'elite 8 darkzone,darkorbs,poisoncross 6 1000000 adv',
        build: [['bloodblade', 1], ['thrust', 1], ['knife', 1], ['bloodrage', 3]],
      },
      {
        id: 's03_z6_temple',
        label: '永恒神殿 × 48 菁英全地板技大亂鬥 × 六大超神交響曲',
        stage: 'stage 永恒神殿 550',
        elite: 'elite 8 firechain,arcane,thunderstorm,meteor 6 1000000 adv',
        build: [['fireball', 2], ['thunderstrike', 3], ['frostnova', 3], ['stormbarrier', 2], ['chainlightning', 2], ['cleave', 1]],
      },
    ];

    for (const sc of eliteShowcases) {
      console.log(`  > ${sc.label}`);
      await gm('spawn off');
      await gm(sc.stage);
      await setBuild(sc.build);
      await sleep(4200); // 等圓形黑幕完全揭幕＋全部新版 NPC 精靈貼圖載入完成
      await gm(sc.elite);
      // 等 2.6 秒讓 48 隻高級菁英怪全部衝向中央聚攏並同時展開滿屏地板技＋我方連發超神！
      await sleep(2600);
      await recordClip(win, evalJS, sc.id, 1500, { timeScale: 0.25 });
    }

    await gm('damage off');
    await gm('spawn off');
    await click('#btn-battle-fullscreen');
    await gm('stage 永恒神殿 550');
    await sleep(900);

    // =========================================================================
    // S04：神級裝備進化分鏡（先截 4 套真實全身 #equip-grid，再錄四欄並列進化動畫！）
    // =========================================================================
    console.log('\n--- 拍攝 S04：擷取 4 套真實裝備人偶欄（精良→史詩→傳說→神話） ---');
    await click('[data-tab="equip"]');
    await sleep(700);
    // 移開滑鼠避免蓋住人偶欄
    moveMouse(1850, 50);

    const equipTiers = [
      { file: 'eq_fine.png', cmd: 'equipset fine 60 5 0 wear' },
      { file: 'eq_epic.png', cmd: 'equipset epic 150 20 1 wear' },
      { file: 'eq_legendary.png', cmd: 'equipset legendary 300 50 3 wear' },
      { file: 'eq_mythic.png', cmd: 'equipset mythic 500 100 7 wear' },
    ];

    for (const t of equipTiers) {
      await gm(t.cmd);
      await sleep(650);
      const rect = await evalJS(`(() => {
        const el = document.getElementById('equip-grid');
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { x: Math.max(0, Math.floor(r.left) - 4), y: Math.max(0, Math.floor(r.top) - 4), width: Math.ceil(r.width) + 8, height: Math.ceil(r.height) + 8 };
      })()`);
      if (rect && rect.width > 50) {
        const shot = await win.webContents.capturePage(rect);
        fs.writeFileSync(path.join(CLIPS_DIR, t.file), shot.toPNG());
        console.log(`  [已截圖] ${t.file} (${rect.width}x${rect.height})`);
      }
    }

    // 開第二個隱藏離屏視窗錄製四欄裝備進化動畫（不影響遊戲視窗狀態！）
    console.log('--- 錄製 S04：四欄裝備進化動畫（精良→史詩→傳說→神話金光爆發） ---');
    const cardWin = new BrowserWindow({
      width: 1920, height: 1080, useContentSize: true, frame: false, show: false,
      webPreferences: { offscreen: true, backgroundThrottling: false },
    });
    cardWin.setContentSize(1920, 1080);
    cardWin.webContents.setFrameRate(60);
    await cardWin.loadURL(`http://127.0.0.1:${port}/promo_video/equip_evolution_card.html`);
    await recordClip(cardWin, null, 's04_mythic_equip', 4400, { timeScale: 1.0, useBroadcast: false });
    cardWin.destroy();

    // 恢復神鑄混沌頂裝繼續錄製 S05~S08
    await gm('equipset chaosGodforged 500 100 6 wear');
    await gm('socketall 10');

    // =========================================================================
    // S05：12 座熔爐 & 神話寶箱 3D 掀蓋炸裂開箱
    // =========================================================================
    console.log('\n--- 拍攝 S05：12 座熔爐與神話寶箱炸裂開箱 ---');
    await gm('reincarnation 10');
    await gm('chest all 100');
    await gm('chest lv 5 100');
    await click('[data-tab="newforge"]');
    await sleep(700);
    for (let i = 0; i < 6; i++) {
      await click('#nf-add-btn');
      await sleep(70);
    }
    await sleep(500);

    await recordClip(win, evalJS, 's05_forge_chest', 6500, {
      timeScale: 1.0,
      duringFn: async () => {
        await sleep(950);
        await evalJS(`(() => {
          const btns = [...document.querySelectorAll('[data-chest-open]')];
          const mythicBtn = btns[btns.length - 1];
          if (mythicBtn) mythicBtn.click();
        })()`);
        await sleep(5000);
      },
    });

    await evalJS(`(() => {
      const ok = document.querySelector('.chest-open-confirm, .chest-modal-confirm, button.chest-confirm');
      if (ok) ok.click();
    })()`);
    sendEsc();
    await sleep(500);

    // =========================================================================
    // S06-1：寶石介面 — 連點切換多顆不同寶石 + 一鍵「全部合成至最高」2 秒聖光爆發！
    // =========================================================================
    console.log('\n--- 拍攝 S06-1：寶石介面多顆互動點擊 + 聖光融合爆發 ---');
    await gm('gem all 1 500');
    await gm('gem all 2 200');
    await gm('gem all 3 100');
    await click('[data-tab="gems"]');
    await sleep(700);

    await recordClip(win, evalJS, 's06_gem_fuse', 3000, {
      timeScale: 1.0,
      duringFn: async () => {
        // 先快速點擊左側 3 種不同顏色寶石，讓畫面充滿操作動感！
        const gemPts = await evalJS(`(() => {
          const items = [...document.querySelectorAll('#gem-kinds button, #gem-kinds .gem-kind-btn, #gem-kinds [data-gem], #tab-gems .gem-item')].filter(el => el.offsetParent !== null);
          return items.slice(0, 5).map(el => { const r = el.getBoundingClientRect(); return { x: r.left + r.width/2, y: r.top + r.height/2 }; });
        })()`);
        if (gemPts && gemPts.length >= 3) {
          await clickXY(gemPts[1].x, gemPts[1].y);
          await sleep(280);
          await clickXY(gemPts[2].x, gemPts[2].y);
          await sleep(280);
          await clickXY(gemPts[0].x, gemPts[0].y);
          await sleep(220);
        } else {
          await sleep(300);
        }
        // 按下全部合成至最高 -> 2 秒聖光從小炸開！
        await click('#fuse-max-btn');
        await sleep(2100);
      },
    });

    // =========================================================================
    // S06-2：神鑄法陣 — 切換神鑄模式按鈕 + 自動放入 + 啟動神鑄光效！
    // =========================================================================
    console.log('\n--- 拍攝 S06-2：神鑄法陣多模式切換 + 啟動 ---');
    await gm('equipset mythic 500 80 5 inv');
    await click('[data-tab="forge"]');
    await sleep(600);
    await recordClip(win, evalJS, 's06_divine_forge', 2200, {
      timeScale: 1.0,
      duringFn: async () => {
        await click('#forge-mode-ancient');
        await sleep(360);
        await click('#forge-mode-imprint');
        await sleep(360);
        await click('#forge-mode-equip');
        await sleep(280);
        await click('#forge-auto');
        await sleep(280);
        await click('#forge-go');
        await sleep(750);
      },
    });

    // =========================================================================
    // S06-3：符文真言 — 點擊多個高階符文 + 切換真言圖鑑篩選！
    // =========================================================================
    console.log('\n--- 拍攝 S06-3：符文真言互動點擊 ---');
    await gm('tower_purgatory_clear');
    await gm('rune all 20');
    await click('[data-tab="runes"]');
    await sleep(600);
    await recordClip(win, evalJS, 's06_runeword', 2000, {
      timeScale: 0.5,
      duringFn: async (sc) => {
        const pts = await evalJS(`(() => {
          const els = [...document.querySelectorAll('#tab-runes .rune-cell, #tab-runes .rune-item, #tab-runes button[data-rune], #tab-runes .rw-pill, #tab-runes .rune-card')].filter(el => el.offsetParent !== null);
          return els.slice(0, 12).map(el => { const r = el.getBoundingClientRect(); return { x: r.left + r.width/2, y: r.top + r.height/2 }; });
        })()`);
        if (pts && pts.length) {
          for (const idx of [1, 3, 5, 7]) {
            if (pts[idx]) {
              await clickXY(pts[idx].x, pts[idx].y);
              await sleep(420 / sc);
            }
          }
        }
      },
    });

    // =========================================================================
    // S06-4：神祕商人 — 連續掃貨購買商品 + 點擊刷新！
    // =========================================================================
    console.log('\n--- 拍攝 S06-4：神祕商人連續掃貨互動 ---');
    await gm('invite 100');
    await click('[data-tab="tower"]');
    await sleep(600);
    await click('#mystery-merchant-open');
    await sleep(800);
    await recordClip(win, evalJS, 's06_merchant', 2200, {
      timeScale: 0.5,
      duringFn: async (sc) => {
        const buyPts = await evalJS(`(() => {
          const btns = [...document.querySelectorAll('#gem-shop-grid button')].filter(b => !b.disabled && b.offsetParent !== null);
          return btns.slice(0, 6).map(el => { const r = el.getBoundingClientRect(); return { x: r.left + r.width/2, y: r.top + r.height/2 }; });
        })()`);
        if (buyPts && buyPts.length) {
          for (let i = 0; i < Math.min(4, buyPts.length); i++) {
            await clickXY(buyPts[i].x, buyPts[i].y);
            await sleep(420 / sc);
          }
        }
      },
    });
    await click('#merchant-back');
    await sleep(400);

    // =========================================================================
    // S07：十重轉生 3D 外觀蛻變秀 × 48 隻滿屏高級菁英不死狂潮 × 4 套不同超神流派！
    // =========================================================================
    console.log('\n--- 拍攝 S07：十重轉生 3D 外觀秀 × 48 隻滿屏菁英不死狂潮 × 四套不同超神 ---');
    await gm('damage 1'); // 再次鎖傷不殺怪，讓 48 隻高級菁英怪全場狂炸！
    await gm('stage 永恒神殿 550');
    await click('#btn-battle-fullscreen');
    await sleep(4000);

    const reincShowcases = [
      { turn: 0, elite: 'elite 8 arcane,firechain,meteor 6 1000000 adv', build: [['thrust', 3], ['cleave', 1], ['gale', 1], ['knife', 3]] },
      { turn: 2, elite: 'elite 8 plague,molten,poisoncross 6 1000000 adv', build: [['rockarmor', 1], ['mire', 2], ['fireball', 3], ['firepillar', 1]] },
      { turn: 4, elite: 'elite 8 thunderstorm,frostburst,darkorbs 6 1000000 adv', build: [['thunderstrike', 2], ['icearrow', 1], ['stormbarrier', 1], ['chainlightning', 1]] },
      { turn: 5, elite: 'elite 8 firechain,arcane,thunderstorm,meteor 6 1000000 adv', build: [['fireball', 2], ['chainlightning', 2], ['frostnova', 3], ['stormbarrier', 2], ['bloodrage', 3], ['bloodblade', 1]] },
    ];

    for (const r of reincShowcases) {
      await gm('spawn off');
      await gm(`reincarnation ${r.turn}`);
      await setBuild(r.build);
      await sleep(1200);
      await gm(r.elite);
      await sleep(2500); // 等 48 隻高級菁英怪衝上來圍成滿屏狂潮！
      await recordClip(win, evalJS, `s07_reinc_${r.turn}`, 1800, { timeScale: 0.25 });
    }

    await gm('damage off');
    await gm('spawn off');
    await click('#btn-battle-fullscreen');
    await sleep(500);

    // =========================================================================
    // S08：天堂威能星盤 — 切換不同轉生星盤並點亮全滿金色共鳴！
    // =========================================================================
    console.log('\n--- 拍攝 S08：天堂威能星盤跨轉切換＋全滿金色共鳴 ---');
    await gm('reincarnation 10');
    await click('[data-tab="talents"]');
    await sleep(800);

    await recordClip(win, evalJS, 's08_talents', 3800, {
      timeScale: 0.5,
      duringFn: async (sc) => {
        await sleep(300 / sc);
        // 先點亮第 1 轉星盤全滿
        await evalJS(`(() => {
          const btns = [...document.querySelectorAll('[data-talent-dev-page]')];
          const maxBtn = btns.find(b => b.getAttribute('data-talent-dev-page') === 'max') || btns[0];
          if (maxBtn) maxBtn.click();
        })()`);
        await sleep(900 / sc);
        // 切換至第 5 轉、第 10 轉星盤並逐一點滿，讓畫面節奏動感十足！
        await evalJS(`(() => {
          const t5 = document.querySelector('[data-talent-turn="5"]');
          if (t5) t5.click();
        })()`);
        await sleep(500 / sc);
        await evalJS(`(() => {
          const btns = [...document.querySelectorAll('[data-talent-dev-page]')];
          const maxBtn = btns.find(b => b.getAttribute('data-talent-dev-page') === 'max') || btns[0];
          if (maxBtn) maxBtn.click();
        })()`);
        await sleep(900 / sc);
        await evalJS(`(() => {
          const t10 = document.querySelector('[data-talent-turn="10"]');
          if (t10) t10.click();
        })()`);
        await sleep(450 / sc);
        await evalJS(`(() => {
          const btns = [...document.querySelectorAll('[data-talent-dev-page]')];
          const maxBtn = btns.find(b => b.getAttribute('data-talent-dev-page') === 'max') || btns[0];
          if (maxBtn) maxBtn.click();
        })()`);
      },
    });

    console.log('\n✅ v5 導演級滿幀不卡頓＋48 菁英不死狂潮＋裝備進化＋動態操作全套素材錄製完成！');
  } catch (err) {
    console.error('[錄製錯誤]', err);
    process.exitCode = 1;
  } finally {
    server.close();
    win.destroy();
    app.quit();
    try { fs.rmSync(TEMP_USER_DATA, { recursive: true, force: true }); } catch (_) {}
  }
});
