/**
 * 《神力之巔》前 40 秒宣傳片樣片 — Electron 離屏 60fps 無卡頓實機拍攝腳本
 *
 * 技術架構：
 * - BrowserWindow({ show: false, webPreferences: { offscreen: true, backgroundThrottling: false } })
 * - 100% 背景離屏渲染，不彈出任何視窗、不佔用工作列、不佔用桌面。
 * - webContents.setFrameRate(60) + 'paint' 事件直接輸出無損 1920×1080 BGRA 原始像素流，
 *   透過 stdin pipe 即時餵給 64-bit FFmpeg 壓製成真正 60fps 絲滑無卡頓 MP4！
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

// 確保完全不被背景節流，並啟用獨立暫存 profile 避免動到使用者的存檔
const TEMP_USER_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-promo-electron-'));
app.setPath('userData', TEMP_USER_DATA);
app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('ignore-gpu-blocklist');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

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
        if (!fullPath.startsWith(rootDir)) {
          res.writeHead(403);
          res.end('Forbidden');
          return;
        }
        if (!fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
          res.writeHead(404);
          res.end('Not Found');
          return;
        }
        const ext = path.extname(fullPath).toLowerCase();
        const mime = MIME_TYPES[ext] || 'application/octet-stream';
        const stat = fs.statSync(fullPath);
        res.writeHead(200, {
          'Content-Type': mime,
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
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, port: server.address().port });
    });
  });
}

function makeHelpers(win) {
  const wc = win.webContents;
  const evalJS = (code) => wc.executeJavaScript(`(async () => { return (${code}); })()`, true);
  const gm = (line) => evalJS(`WorkerBridge.send('gm.exec', { line: ${JSON.stringify(line)} })`);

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

  const moveMouse = (x, y) => {
    wc.sendInputEvent({ type: 'mouseMove', x: Math.round(x), y: Math.round(y) });
  };

  const sendEsc = () => {
    wc.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' });
    wc.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
  };

  return { evalJS, gm, click, moveMouse, sendEsc };
}

async function recordClip(win, clipName, durationMs, duringFn = null) {
  const wc = win.webContents;
  const outMp4 = path.join(CLIPS_DIR, `${clipName}.mp4`);
  const targetFrames = Math.round((durationMs / 1000) * 60);

  const ff = spawn(
    FFMPEG_PATH,
    [
      '-y',
      '-f', 'rawvideo',
      '-pix_fmt', 'bgra',
      '-s', '1920x1080',
      '-r', '60',
      '-i', 'pipe:0',
      '-c:v', 'libx264',
      '-preset', 'ultrafast',
      '-crf', '16',
      '-pix_fmt', 'yuv420p',
      '-movflags', '+faststart',
      outMp4,
    ],
    { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true }
  );

  let ffErr = '';
  ff.stderr.on('data', (d) => {
    ffErr += d.toString();
    if (ffErr.length > 4000) ffErr = ffErr.slice(-2000);
  });

  let paintFrames = 0;
  let writtenFrames = 0;
  let latestBuf = null;
  let recording = true;

  const onPaint = (event, dirty, image) => {
    if (!recording) return;
    const size = image.getSize();
    if (size.width !== 1920 || size.height !== 1080) {
      if (paintFrames === 0) {
        console.warn(`[警告] ${clipName} 實際尺寸 ${size.width}x${size.height}`);
      }
      return;
    }
    latestBuf = image.toBitmap();
    paintFrames++;
  };

  wc.on('paint', onPaint);
  wc.invalidate();

  // 先等第一幀畫面進來（最多等 1 秒）
  for (let i = 0; i < 100 && !latestBuf; i++) {
    await sleep(10);
  }
  if (!latestBuf) {
    const img = await wc.capturePage();
    latestBuf = img.toBitmap();
  }

  // 同時執行鏡頭內的互動腳本（不阻塞 60Hz 影格寫入）
  const duringPromise = duringFn ? duringFn().catch((e) => console.error(`[${clipName} 互動錯誤]`, e)) : Promise.resolve();

  // 精準 60Hz (16.667ms) 節拍寫入 FFmpeg，確保精準 60.000fps 且絕不死鎖
  const startWall = performance.now();
  for (let f = 0; f < targetFrames; f++) {
    const targetTime = startWall + f * (1000 / 60);
    const wait = targetTime - performance.now();
    if (wait > 1) await sleep(wait);
    if (latestBuf && !ff.stdin.destroyed) {
      if (!ff.stdin.write(latestBuf)) {
        await new Promise((r) => ff.stdin.once('drain', r));
      }
      writtenFrames++;
    }
  }

  recording = false;
  wc.removeListener('paint', onPaint);
  await duringPromise;

  await new Promise((resolve, reject) => {
    ff.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`FFmpeg (${clipName}) exit ${code}: ${ffErr.slice(-600)}`));
    });
    try { ff.stdin.end(); } catch (_) {}
  });

  const realSec = (performance.now() - startWall) / 1000;
  const paintFps = (paintFrames / Math.max(0.01, realSec)).toFixed(1);
  console.log(`[60fps 錄製完成] ${clipName}.mp4 | ${(durationMs / 1000).toFixed(1)}s | 寫入 ${writtenFrames} 幀 | 引擎實繪 ${paintFrames} 幀 (~${paintFps} fps)`);
  return outMp4;
}

app.whenReady().then(async () => {
  fs.mkdirSync(CLIPS_DIR, { recursive: true });
  const { server, port } = await startStaticServer(PROJECT_ROOT);
  console.log(`[啟動] 本機靜態伺服器 http://127.0.0.1:${port}/ | Electron 離屏無頭 60fps 模式`);

  const win = new BrowserWindow({
    width: 1920,
    height: 1080,
    useContentSize: true,
    frame: false,
    show: false,
    webPreferences: {
      offscreen: true,
      backgroundThrottling: false,
    },
  });
  win.setContentSize(1920, 1080);
  win.webContents.setAudioMuted(true);
  win.webContents.setFrameRate(60);

  const { evalJS, gm, click, moveMouse, sendEsc } = makeHelpers(win);

  try {
    await win.loadURL(`http://127.0.0.1:${port}/index.html`);
    console.log('[載入] 等待開始選單就緒...');

    const waitMenu = async () => {
      for (let i = 0; i < 80; i++) {
        const state = await evalJS(`(() => {
          const sm = document.getElementById('start-menu');
          const btn = document.getElementById('start-menu-new');
          if (sm && sm.style.display !== 'none' && btn && !btn.disabled) return 'menu';
          return 'loading';
        })()`);
        if (state === 'menu') return true;
        await sleep(300);
      }
      return false;
    };

    await waitMenu();

    const is3d = await evalJS(`typeof Hero3D !== 'undefined' && Hero3D.enabled()`);
    if (!is3d) {
      console.log('[設定] 開啟 3D 主角並重載頁面...');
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

    console.log('[等待] 等待遊戲模擬 Worker 啟動...');
    for (let i = 0; i < 60; i++) {
      const ok = await evalJS(`(async () => {
        if (typeof WorkerBridge === 'undefined' || typeof WorkerBridge.send !== 'function') return false;
        try {
          const r = await WorkerBridge.send('gm.exec', { line: 'gold 1' });
          return !!(r && r.ok);
        } catch (e) { return false; }
      })()`);
      if (ok) break;
      await sleep(350);
    }
    await sleep(1200);

    // 隱藏新手任務氣泡與 FPS 計數器，讓畫面純淨如官方預告片
    await evalJS(`(() => {
      const style = document.createElement('style');
      style.textContent = '#quest-guide, #battle-perf, .battle-perf, #fps-counter { display: none !important; }';
      document.head.appendChild(style);
    })()`);

    await gm('gold 999999999999');
    await gm('scrap 999999999999');
    await gm('essence 999999999999');
    await gm('dust 999999999999');
    await gm('god on');
    await gm('skill_unlock on');
    await sleep(400);

    // =========================================================================
    // S02：荒漠實機 3D 戰鬥與升級光柱（5.5 秒）
    // =========================================================================
    console.log('\n--- 拍攝 S02：荒漠實機 3D 戰鬥與升級光柱 ---');
    await gm('reincarnation 0');
    await gm('equipset legendary 50 15 2 wear');
    await gm('stage 荒漠 30');
    await click('#btn-battle-fullscreen');
    await sleep(1200);

    await recordClip(win, 's02_battle_desert', 5500, async () => {
      await sleep(1300);
      await gm('lv 15');
      await sleep(1800);
      await gm('lv 25');
    });

    // =========================================================================
    // S03：十大奇幻與神界地圖巡禮（6 張地圖各 1.6 秒）
    // =========================================================================
    console.log('\n--- 拍攝 S03：十大奇幻與神界地圖巡禮 ---');
    await gm('reincarnation 5');
    await gm('equipset chaosGodforged 500 100 5 wear');
    await gm('stage_clear 永恒神殿 550');

    const zones = [
      { id: 's03_z1_desert', cmd: 'stage 荒漠 80' },
      { id: 's03_z2_ice', cmd: 'stage 冰原 120' },
      { id: 's03_z3_lava', cmd: 'stage 熔岩山 220' },
      { id: 's03_z4_thunder', cmd: 'stage 落雷峰 320' },
      { id: 's03_z5_chaos', cmd: 'stage 混沌界 480' },
      { id: 's03_z6_temple', cmd: 'stage 永恒神殿 550' },
    ];
    for (const z of zones) {
      await gm(z.cmd);
      await sleep(1100);
      await recordClip(win, z.id, 1600);
    }

    // 退出戰鬥全螢幕
    await click('#btn-battle-fullscreen');
    await gm('stage 荒漠 30');
    await sleep(700);

    // =========================================================================
    // S04：極品神裝・太古詞條與背包（5.5 秒）
    // =========================================================================
    console.log('\n--- 拍攝 S04：極品神裝與太古星標 ---');
    await gm('equipset mythic 500 80 5 inv');
    await gm('equipset genesis 500 90 6 inv');
    await gm('equipset chaos 500 100 6 inv');
    await gm('socketall 10');
    await click('[data-tab="equip"]');
    await sleep(900);

    await recordClip(win, 's04_mythic_equip', 5500, async () => {
      const pts = await evalJS(`(() => {
        const slots = [...document.querySelectorAll('#tab-equip .equip-slot, #tab-equip .inv-slot')].filter(el => el.offsetParent !== null);
        return slots.slice(0, 8).map(el => {
          const r = el.getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        });
      })()`);
      if (pts && pts.length) {
        for (let i = 0; i < Math.min(5, pts.length); i++) {
          moveMouse(pts[i].x, pts[i].y);
          await sleep(950);
        }
      }
    });

    // =========================================================================
    // S05：12 座熔爐 & 神話寶箱炸裂開箱（7.5 秒）
    // =========================================================================
    console.log('\n--- 拍攝 S05：12 座熔爐與神話寶箱炸裂開箱 ---');
    await gm('reincarnation 10');
    await gm('chest all 100');
    await gm('chest lv 5 100');
    await click('[data-tab="newforge"]');
    await sleep(800);
    for (let i = 0; i < 6; i++) {
      await click('#nf-add-btn');
      await sleep(80);
    }
    await sleep(600);

    await recordClip(win, 's05_forge_chest', 7500, async () => {
      await sleep(1400);
      await evalJS(`(() => {
        const btns = [...document.querySelectorAll('[data-chest-open]')];
        const mythicBtn = btns[btns.length - 1];
        if (mythicBtn) mythicBtn.click();
      })()`);
      await sleep(5600);
    });

    await evalJS(`(() => {
      const ok = document.querySelector('.chest-open-confirm, .chest-modal-confirm, button.chest-confirm');
      if (ok) ok.click();
    })()`);
    sendEsc();
    await sleep(600);

    // =========================================================================
    // S06-1：寶石一鍵全部合成至最高（2 秒聖光爆發）（3.2 秒）
    // =========================================================================
    console.log('\n--- 拍攝 S06-1：寶石一鍵全部合成至最高（聖光爆發） ---');
    await gm('gem all 1 500');
    await gm('gem all 2 200');
    await gm('gem all 3 100');
    await click('[data-tab="gems"]');
    await sleep(800);

    await recordClip(win, 's06_gem_fuse', 3200, async () => {
      await sleep(450);
      await click('#fuse-max-btn');
      await sleep(2500);
    });

    // =========================================================================
    // S06-2：神鑄法陣（2.5 秒）
    // =========================================================================
    console.log('\n--- 拍攝 S06-2：神鑄法陣 ---');
    await click('[data-tab="forge"]');
    await sleep(700);
    await click('#forge-auto');
    await sleep(400);
    await recordClip(win, 's06_divine_forge', 2500, async () => {
      await sleep(450);
      await click('#forge-go');
      await sleep(1800);
    });

    // =========================================================================
    // S06-3：符文真言圖鑑（2.5 秒）
    // =========================================================================
    console.log('\n--- 拍攝 S06-3：符文真言 ---');
    await gm('tower_purgatory_clear');
    await gm('rune all 20');
    await click('[data-tab="runes"]');
    await sleep(700);
    await recordClip(win, 's06_runeword', 2500);

    // =========================================================================
    // S06-4：神祕商人（2.8 秒）
    // =========================================================================
    console.log('\n--- 拍攝 S06-4：神祕商人 ---');
    await gm('invite 100');
    await click('[data-tab="tower"]');
    await sleep(700);
    await click('#mystery-merchant-open');
    await sleep(900);
    await recordClip(win, 's06_merchant', 2800);
    await click('#merchant-back');
    await sleep(400);

    // =========================================================================
    // S07：十重轉生 3D 外觀進化秀（0 轉 → 2 轉 → 4 轉 → 5 轉金甲）（各 1.8 秒）
    // =========================================================================
    console.log('\n--- 拍攝 S07：十重轉生 3D 外觀進化秀 ---');
    await gm('stage 永恒神殿 550');
    await click('#btn-battle-fullscreen');
    await sleep(900);

    for (const turn of [0, 2, 4, 5]) {
      await gm(`reincarnation ${turn}`);
      await sleep(1100);
      await recordClip(win, `s07_reinc_${turn}`, 1800);
    }

    await click('#btn-battle-fullscreen');
    await gm('stage 荒漠 30');
    await sleep(600);

    // =========================================================================
    // S08：天堂威能星盤滿級共鳴（4.5 秒）
    // =========================================================================
    console.log('\n--- 拍攝 S08：天堂威能星盤滿級共鳴 ---');
    await gm('reincarnation 10');
    await click('[data-tab="talents"]');
    await sleep(900);

    await recordClip(win, 's08_talents', 4500, async () => {
      await sleep(750);
      await evalJS(`(() => {
        const btns = [...document.querySelectorAll('[data-talent-dev-page]')];
        const maxBtn = btns.find(b => b.getAttribute('data-talent-dev-page') === 'max' || /全滿|滿級|max/i.test(b.textContent || '')) || btns[0];
        if (maxBtn) maxBtn.click();
      })()`);
      await sleep(3300);
    });

    console.log('\n✅ Electron 離屏 60fps 全套實機素材錄製完成！');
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
