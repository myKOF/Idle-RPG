#!/usr/bin/env node
/**
 * 《神力之巔》前 40 秒宣傳片樣片 — 背景無頭 60fps 絲滑實機拍攝腳本 (v2 無卡頓優化版)
 *
 * 優化重點：
 * 1. 全程背景 Chrome Headless (--headless=new) + D3D11 硬體加速，絕不彈窗、不佔用桌面。
 * 2. 零磁碟 I/O 阻塞擷取：收到影格立即 ACK 並暫存記憶體，錄完該鏡再批次轉碼為 60fps MP4。
 * 3. 使用 64-bit FFmpeg 轉碼輸出 1920×1080 @ 60fps。
 * 4. 隱藏新手任務氣泡與 FPS 除錯字樣，畫面純淨度大幅提升。
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');
const CLIPS_DIR = path.join(__dirname, 'clips');
const TMP_FRAMES_ROOT = path.join(__dirname, '_tmp_frames');

const CHROME_PATH = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const FFMPEG_PATH = 'C:\\Program Files\\KMPlayer 64X\\LAVFilters64\\ffmpeg.exe';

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

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function cleanDir(dir) {
  if (fs.existsSync(dir)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  fs.mkdirSync(dir, { recursive: true });
}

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
      const addr = server.address();
      resolve({ server, port: addr.port });
    });
  });
}

class CDPClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.id = 0;
    this.pending = new Map();
    this.listeners = new Map();
  }

  connect() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(this.wsUrl);
      this.ws.addEventListener('open', () => resolve());
      this.ws.addEventListener('error', (err) => reject(err));
      this.ws.addEventListener('message', (ev) => {
        const msg = JSON.parse(ev.data);
        if (msg.id && this.pending.has(msg.id)) {
          const { resolve: res, reject: rej } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error) rej(new Error(msg.error.message || JSON.stringify(msg.error)));
          else res(msg.result);
        } else if (msg.method) {
          const fns = this.listeners.get(msg.method);
          if (fns) {
            for (const fn of fns) fn(msg.params);
          }
        }
      });
    });
  }

  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  sendNoWait(method, params = {}) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
  }

  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(fn);
  }

  off(method, fn) {
    const arr = this.listeners.get(method);
    if (!arr) return;
    const idx = arr.indexOf(fn);
    if (idx >= 0) arr.splice(idx, 1);
  }

  async eval(expr) {
    const res = await this.send('Runtime.evaluate', {
      expression: `(async () => { return (${expr}); })()`,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error('Eval error: ' + JSON.stringify(res.exceptionDetails));
    }
    return res.result ? res.result.value : undefined;
  }

  async gm(line) {
    const safe = JSON.stringify(line);
    return this.eval(`WorkerBridge.send('gm.exec', { line: ${safe} })`);
  }

  async click(selector) {
    const safe = JSON.stringify(selector);
    const pt = await this.eval(`(() => {
      const el = document.querySelector(${safe});
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
    })()`);
    if (!pt || pt.w === 0) return false;
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x, y: pt.y });
    await sleep(30);
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
    await sleep(30);
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
    return true;
  }

  async moveMouse(x, y) {
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  }

  close() {
    try { this.ws.close(); } catch (_) {}
  }
}

async function launchHeadlessChrome(debugPort, userDataDir) {
  const args = [
    '--headless=new',
    `--remote-debugging-port=${debugPort}`,
    `--user-data-dir=${userDataDir}`,
    '--window-size=1920,1080',
    '--force-device-scale-factor=1',
    '--mute-audio',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
    '--enable-webgl',
    '--ignore-gpu-blocklist',
    '--autoplay-policy=no-user-gesture-required',
    'about:blank',
  ];
  const proc = spawn(CHROME_PATH, args, {
    stdio: 'ignore',
    windowsHide: true,
  });

  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
      if (res.ok) {
        const list = await res.json();
        const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
        if (page) return { proc, wsUrl: page.webSocketDebuggerUrl };
      }
    } catch (_) {}
    await sleep(250);
  }
  proc.kill();
  throw new Error('Headless Chrome DevTools 啟動逾時');
}

/**
 * 零磁碟阻塞的高幀率錄製：
 * 收到影格立刻非阻塞 ACK 並暫存在 RAM，錄完才一次寫碟轉碼成 60fps MP4。
 */
async function recordClip(cdp, clipName, durationMs, duringFn = null) {
  const memFrames = [];
  let recording = true;
  let startWall = 0;

  const onFrame = (params) => {
    // 立刻無等待 ACK，讓 Chrome 盡可能滿幀推送下一幀！
    cdp.sendNoWait('Page.screencastFrameAck', { sessionId: params.sessionId });
    if (!recording) return;
    const now = performance.now();
    if (!startWall) startWall = now;
    memFrames.push({ b64: params.data, tMs: now - startWall });
  };

  cdp.on('Page.screencastFrame', onFrame);
  await cdp.send('Page.startScreencast', {
    format: 'jpeg',
    quality: 85,
    maxWidth: 1920,
    maxHeight: 1080,
    everyNthFrame: 1,
  });

  const t0 = performance.now();
  if (duringFn) {
    await duringFn();
  }
  const elapsed = performance.now() - t0;
  if (elapsed < durationMs) {
    await sleep(durationMs - elapsed);
  }

  recording = false;
  await cdp.send('Page.stopScreencast');
  cdp.off('Page.screencastFrame', onFrame);
  await sleep(100);

  const frameDir = path.join(TMP_FRAMES_ROOT, clipName);
  cleanDir(frameDir);

  if (memFrames.length < 2) {
    const shot = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 88 });
    memFrames.push({ b64: shot.data, tMs: 0 });
    memFrames.push({ b64: shot.data, tMs: durationMs });
  }

  const concatLines = [];
  for (let i = 0; i < memFrames.length; i++) {
    const cur = memFrames[i];
    const file = path.join(frameDir, `f_${String(i).padStart(5, '0')}.jpg`);
    fs.writeFileSync(file, Buffer.from(cur.b64, 'base64'));
    const nextT = i + 1 < memFrames.length ? memFrames[i + 1].tMs : Math.max(durationMs, cur.tMs + 16.67);
    const durSec = Math.max(0.012, (nextT - cur.tMs) / 1000);
    concatLines.push(`file '${file.replace(/\\/g, '/')}'`);
    concatLines.push(`duration ${durSec.toFixed(4)}`);
  }
  const lastFile = path.join(frameDir, `f_${String(memFrames.length - 1).padStart(5, '0')}.jpg`);
  concatLines.push(`file '${lastFile.replace(/\\/g, '/')}'`);

  const listPath = path.join(frameDir, 'frames.txt');
  fs.writeFileSync(listPath, concatLines.join('\n'), 'utf8');

  const outMp4 = path.join(CLIPS_DIR, `${clipName}.mp4`);
  const ff = spawnSync(
    FFMPEG_PATH,
    [
      '-y',
      '-f', 'concat',
      '-safe', '0',
      '-i', listPath,
      '-vf', 'scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2,fps=60,format=yuv420p',
      '-t', (durationMs / 1000).toFixed(3),
      '-c:v', 'libx264',
      '-preset', 'fast',
      '-crf', '17',
      '-pix_fmt', 'yuv420p',
      '-movflags', '+faststart',
      outMp4,
    ],
    { encoding: 'utf8' }
  );

  if (ff.status !== 0) {
    throw new Error(`FFmpeg 轉碼 ${clipName} 失敗: ${ff.stderr}`);
  }

  const avgFps = (memFrames.length / (durationMs / 1000)).toFixed(1);
  console.log(`[錄製完成] ${clipName}.mp4 | ${(durationMs / 1000).toFixed(1)}s | 捕獲 ${memFrames.length} 幀 (~${avgFps} fps)`);

  fs.rmSync(frameDir, { recursive: true, force: true });
  return outMp4;
}

async function main() {
  ensureDir(CLIPS_DIR);
  cleanDir(TMP_FRAMES_ROOT);

  const { server, port } = await startStaticServer(PROJECT_ROOT);
  const debugPort = 19222 + Math.floor(Math.random() * 500);
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-promo-chrome-'));
  console.log(`[啟動] 本機靜態伺服器 http://127.0.0.1:${port}/ | 背景無頭 Chrome D3D11 (CDP:${debugPort})`);

  let chromeProc = null;
  let cdp = null;

  try {
    const launched = await launchHeadlessChrome(debugPort, userDataDir);
    chromeProc = launched.proc;
    cdp = new CDPClient(launched.wsUrl);
    await cdp.connect();

    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1920,
      height: 1080,
      deviceScaleFactor: 1,
      mobile: false,
    });

    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${port}/index.html` });
    console.log('[載入] 等待開始選單就緒...');

    const waitMenu = async () => {
      for (let i = 0; i < 80; i++) {
        const state = await cdp.eval(`(() => {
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

    const is3d = await cdp.eval(`typeof Hero3D !== 'undefined' && Hero3D.enabled()`);
    if (!is3d) {
      console.log('[設定] 開啟 3D 主角渲染並重新載入頁面...');
      await cdp.eval(`(() => { if (typeof Hero3D !== 'undefined') Hero3D.setEnabled(true); })()`);
      await cdp.send('Page.reload', {});
      await sleep(800);
      await waitMenu();
    }
    console.log('[操作] 啟動新遊戲並略過序章...');

    await cdp.eval(`(() => {
      if (typeof IntroPlayer !== 'undefined') {
        IntroPlayer.play = function () { return false; };
      }
      const btn = document.getElementById('start-menu-new');
      if (btn) btn.click();
    })()`);

    console.log('[等待] 等待遊戲模擬 Worker 啟動...');
    for (let i = 0; i < 60; i++) {
      const ok = await cdp.eval(`(async () => {
        if (typeof WorkerBridge === 'undefined' || typeof WorkerBridge.send !== 'function') return false;
        try {
          const r = await WorkerBridge.send('gm.exec', { line: 'gold 1' });
          return !!(r && r.ok);
        } catch (e) {
          return false;
        }
      })()`);
      if (ok) break;
      await sleep(350);
    }
    await sleep(1200);

    // 注入純淨畫面 CSS：隱藏新手氣泡與 FPS 計數器，呈現大作預告片質感
    await cdp.eval(`(() => {
      const style = document.createElement('style');
      style.textContent = '#quest-guide, #battle-perf, .battle-perf, #fps-counter { display: none !important; }';
      document.head.appendChild(style);
    })()`);

    // 確保資源充足
    await cdp.gm('gold 999999999999');
    await cdp.gm('scrap 999999999999');
    await cdp.gm('essence 999999999999');
    await cdp.gm('dust 999999999999');
    await cdp.gm('god on');
    await cdp.gm('skill_unlock on');
    await sleep(400);

    // =========================================================================
    // S02：荒漠實機 3D 戰鬥與升級光柱（5.5 秒）
    // =========================================================================
    console.log('\n--- 拍攝 S02：荒漠實機 3D 戰鬥與升級光柱 ---');
    await cdp.gm('reincarnation 0');
    await cdp.gm('equipset legendary 50 15 2 wear');
    await cdp.gm('stage 荒漠 30');
    await cdp.click('#btn-battle-fullscreen');
    await sleep(1200);

    await recordClip(cdp, 's02_battle_desert', 5500, async () => {
      await sleep(1300);
      await cdp.gm('lv 15');
      await sleep(1800);
      await cdp.gm('lv 25');
    });

    // =========================================================================
    // S03：十大奇幻與神界地圖巡禮（6 張地圖各 1.6 秒）
    // =========================================================================
    console.log('\n--- 拍攝 S03：十大奇幻與神界地圖巡禮 ---');
    await cdp.gm('reincarnation 5');
    await cdp.gm('equipset chaosGodforged 500 100 5 wear');
    await cdp.gm('stage_clear 永恒神殿 550');

    const zones = [
      { id: 's03_z1_desert', cmd: 'stage 荒漠 80' },
      { id: 's03_z2_ice', cmd: 'stage 冰原 120' },
      { id: 's03_z3_lava', cmd: 'stage 熔岩山 220' },
      { id: 's03_z4_thunder', cmd: 'stage 落雷峰 320' },
      { id: 's03_z5_chaos', cmd: 'stage 混沌界 480' },
      { id: 's03_z6_temple', cmd: 'stage 永恒神殿 550' },
    ];
    for (const z of zones) {
      await cdp.gm(z.cmd);
      await sleep(1100);
      await recordClip(cdp, z.id, 1600);
    }

    // 退出全螢幕，切回輕量荒漠戰鬥讓左側 UI 養成演出滿幀 60fps！
    await cdp.click('#btn-battle-fullscreen');
    await cdp.gm('stage 荒漠 30');
    await sleep(700);

    // =========================================================================
    // S04：極品神裝・太古詞條與背包（5.5 秒）
    // =========================================================================
    console.log('\n--- 拍攝 S04：極品神裝與太古星標 ---');
    await cdp.gm('equipset mythic 500 80 5 inv');
    await cdp.gm('equipset genesis 500 90 6 inv');
    await cdp.gm('equipset chaos 500 100 6 inv');
    await cdp.gm('socketall 10');
    await cdp.click('[data-tab="equip"]');
    await sleep(900);

    await recordClip(cdp, 's04_mythic_equip', 5500, async () => {
      const pts = await cdp.eval(`(() => {
        const slots = [...document.querySelectorAll('#tab-equip .equip-slot, #tab-equip .inv-slot')].filter(el => el.offsetParent !== null);
        return slots.slice(0, 8).map(el => {
          const r = el.getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        });
      })()`);
      if (pts && pts.length) {
        for (let i = 0; i < Math.min(5, pts.length); i++) {
          await cdp.moveMouse(pts[i].x, pts[i].y);
          await sleep(950);
        }
      }
    });

    // =========================================================================
    // S05：12 座熔爐 & 神話寶箱炸裂開箱（7.5 秒）
    // =========================================================================
    console.log('\n--- 拍攝 S05：12 座熔爐與神話寶箱炸裂開箱 ---');
    await cdp.gm('reincarnation 10');
    await cdp.gm('chest all 100');
    await cdp.gm('chest lv 5 100');
    await cdp.click('[data-tab="newforge"]');
    await sleep(800);
    for (let i = 0; i < 6; i++) {
      await cdp.click('#nf-add-btn');
      await sleep(80);
    }
    await sleep(600);

    await recordClip(cdp, 's05_forge_chest', 7500, async () => {
      await sleep(1400);
      await cdp.eval(`(() => {
        const btns = [...document.querySelectorAll('[data-chest-open]')];
        const mythicBtn = btns[btns.length - 1];
        if (mythicBtn) mythicBtn.click();
      })()`);
      await sleep(5600);
    });

    await cdp.eval(`(() => {
      const ok = document.querySelector('.chest-open-confirm, .chest-modal-confirm, button.chest-confirm');
      if (ok) ok.click();
    })()`);
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await sleep(600);

    // =========================================================================
    // S06-1：寶石一鍵全部合成至最高（2 秒聖光全屏爆發）（3.2 秒）
    // =========================================================================
    console.log('\n--- 拍攝 S06-1：寶石一鍵全部合成至最高（聖光爆發） ---');
    await cdp.gm('gem all 1 500');
    await cdp.gm('gem all 2 200');
    await cdp.gm('gem all 3 100');
    await cdp.click('[data-tab="gems"]');
    await sleep(800);

    await recordClip(cdp, 's06_gem_fuse', 3200, async () => {
      await sleep(450);
      await cdp.click('#fuse-max-btn');
      await sleep(2500);
    });

    // =========================================================================
    // S06-2：神鑄法陣（2.5 秒）
    // =========================================================================
    console.log('\n--- 拍攝 S06-2：神鑄法陣 ---');
    await cdp.click('[data-tab="forge"]');
    await sleep(700);
    await cdp.click('#forge-auto');
    await sleep(400);
    await recordClip(cdp, 's06_divine_forge', 2500, async () => {
      await sleep(450);
      await cdp.click('#forge-go');
      await sleep(1800);
    });

    // =========================================================================
    // S06-3：符文真言圖鑑（2.5 秒）
    // =========================================================================
    console.log('\n--- 拍攝 S06-3：符文真言 ---');
    await cdp.gm('tower_purgatory_clear');
    await cdp.gm('rune all 20');
    await cdp.click('[data-tab="runes"]');
    await sleep(700);
    await recordClip(cdp, 's06_runeword', 2500);

    // =========================================================================
    // S06-4：神祕商人（2.8 秒）
    // =========================================================================
    console.log('\n--- 拍攝 S06-4：神祕商人 ---');
    await cdp.gm('invite 100');
    await cdp.click('[data-tab="tower"]');
    await sleep(700);
    await cdp.click('#mystery-merchant-open');
    await sleep(900);
    await recordClip(cdp, 's06_merchant', 2800);
    await cdp.click('#merchant-back');
    await sleep(400);

    // =========================================================================
    // S07：十重轉生 3D 外觀進化秀（0 轉 → 2 轉 → 4 轉 → 5 轉金甲）（各 1.8 秒）
    // =========================================================================
    console.log('\n--- 拍攝 S07：十重轉生 3D 外觀進化秀 ---');
    await cdp.gm('stage 永恒神殿 550');
    await cdp.click('#btn-battle-fullscreen');
    await sleep(900);

    for (const turn of [0, 2, 4, 5]) {
      await cdp.gm(`reincarnation ${turn}`);
      await sleep(1100);
      await recordClip(cdp, `s07_reinc_${turn}`, 1800);
    }

    await cdp.click('#btn-battle-fullscreen');
    await cdp.gm('stage 荒漠 30');
    await sleep(600);

    // =========================================================================
    // S08：天堂威能星盤滿級共鳴（4.5 秒）
    // =========================================================================
    console.log('\n--- 拍攝 S08：天堂威能星盤滿級共鳴 ---');
    await cdp.gm('reincarnation 10');
    await cdp.click('[data-tab="talents"]');
    await sleep(900);

    await recordClip(cdp, 's08_talents', 4500, async () => {
      await sleep(750);
      await cdp.eval(`(() => {
        const btns = [...document.querySelectorAll('[data-talent-dev-page]')];
        const maxBtn = btns.find(b => b.getAttribute('data-talent-dev-page') === 'max' || /全滿|滿級|max/i.test(b.textContent || '')) || btns[0];
        if (maxBtn) maxBtn.click();
      })()`);
      await sleep(3300);
    });

    console.log('\n✅ 所有 60fps 無卡頓實機素材錄製完成！');
  } finally {
    if (cdp) cdp.close();
    if (chromeProc) {
      try { chromeProc.kill(); } catch (_) {}
    }
    server.close();
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch (_) {}
    try { fs.rmSync(TMP_FRAMES_ROOT, { recursive: true, force: true }); } catch (_) {}
  }
}

main().catch((err) => {
  console.error('[錯誤]', err);
  process.exit(1);
});
