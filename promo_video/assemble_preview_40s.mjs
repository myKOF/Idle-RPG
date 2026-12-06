#!/usr/bin/env node
/**
 * 《神力之巔》玩法介紹影片 — 前 40 秒 RTX 3060 無卡頓 30fps + 滿屏菁英超神連轟剪輯腳本 (v3)
 *
 * BGM 架構（依使用者指示）：
 * - 00:00.0 – 00:09.0（天使墜落序章 → 初期荒漠戰鬥）：開頭動畫 BGM (desert-ascendant.mp3) 一氣呵成連播
 * - 00:09.0 – 00:40.0（滿屏菁英與終極進化連轟一路到底）：封魔塔 BOSS 戰 BGM (blades-of-the-rising-sun.mp3) 燃到底
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');
const CLIPS_DIR = path.join(__dirname, 'clips');
const WORK_DIR = path.join(__dirname, '_tmp_assemble');
const OUTPUT_MP4 = path.join(__dirname, '神力之巔_玩法介紹_前40秒樣片.mp4');

const FFMPEG_PATH = 'C:\\Program Files\\KMPlayer 64X\\LAVFilters64\\ffmpeg.exe';
const FONT_PATH = 'C\\:/Windows/Fonts/msjhbd.ttc';

const OPENING_MP4 = path.join(PROJECT_ROOT, 'opening_animation', 'opening_cinematic_full.mp4');
const AUDIO_OPENING_BGM = path.join(PROJECT_ROOT, 'audio', 'zones', 'desert-ascendant.mp3');
const AUDIO_BOSS_BGM = path.join(PROJECT_ROOT, 'audio', 'zones', 'blades-of-the-rising-sun.mp3');

function runFF(args, label) {
  const res = spawnSync(FFMPEG_PATH, args, { encoding: 'utf8' });
  if (res.status !== 0) {
    console.error(`[錯誤] FFmpeg (${label}) 失敗：\n`, res.stderr.slice(-1500));
    process.exit(res.status ?? 1);
  }
}

function writeTitleFile(name, text) {
  const p = path.join(WORK_DIR, `${name}.txt`);
  fs.writeFileSync(p, text, 'utf8');
  return p.replace(/\\/g, '/').replace(/^([A-Za-z]):/, '$1\\:');
}

function drawTitleOverlay(mainText, subText, tStart, tEnd) {
  const mainFile = writeTitleFile(`m_${tStart}_${tEnd}`, mainText);
  const subFile = subText ? writeTitleFile(`s_${tStart}_${tEnd}`, subText) : null;
  const enable = `between(t,${tStart.toFixed(2)},${tEnd.toFixed(2)})`;
  const alpha = `if(lt(t,${(tStart + 0.18).toFixed(2)}),(t-${tStart.toFixed(2)})/0.18,if(gt(t,${(tEnd - 0.22).toFixed(2)}),(${tEnd.toFixed(2)}-t)/0.22,1))`;

  const filters = [
    `drawbox=x=0:y=ih-185:w=iw:h=130:color=black@0.54:t=fill:enable='${enable}'`,
    `drawbox=x=iw*0.18:y=ih-185:w=iw*0.64:h=3:color=#f5c542@0.88:t=fill:enable='${enable}'`,
    `drawbox=x=iw*0.18:y=ih-55:w=iw*0.64:h=2:color=#f5c542@0.58:t=fill:enable='${enable}'`,
    `drawtext=fontfile='${FONT_PATH}':textfile='${mainFile}':fontsize=56:fontcolor=#fff4d2:borderw=4:bordercolor=#1a0d00:shadowx=3:shadowy=3:shadowcolor=black@0.85:x=(w-text_w)/2:y=${subFile ? 'h-168' : 'h-148'}:alpha='${alpha}':enable='${enable}'`,
  ];

  if (subFile) {
    filters.push(
      `drawtext=fontfile='${FONT_PATH}':textfile='${subFile}':fontsize=27:fontcolor=#ffd466:borderw=2:bordercolor=#1a0d00:shadowx=2:shadowy=2:shadowcolor=black@0.8:x=(w-text_w)/2:y=h-98:alpha='${alpha}':enable='${enable}'`
    );
  }
  return filters.join(',');
}

function main() {
  if (fs.existsSync(WORK_DIR)) fs.rmSync(WORK_DIR, { recursive: true, force: true });
  fs.mkdirSync(WORK_DIR, { recursive: true });

  // 21 段精準時間軸定義（合計精準 40.00 秒 @ 30.000fps）
  const segments = [
    // S01：序章最燃三鏡 (0.0 - 4.5s) + 白光閃切
    { name: '01a', src: OPENING_MP4, ss: 23.5, dur: 1.5, extra: ',fade=t=in:st=0:d=0.35' },
    { name: '01b', src: OPENING_MP4, ss: 68.5, dur: 1.5, extra: '' },
    { name: '01c', src: OPENING_MP4, ss: 77.5, dur: 1.5, extra: ',fade=t=out:st=1.25:d=0.25:color=white' },
    // S02：白光直切初期荒漠 3D 戰鬥與升級光柱 (4.5 - 9.0s)
    { name: '02', src: path.join(CLIPS_DIR, 's02_battle_desert.mp4'), ss: 0.3, dur: 4.5, extra: ',fade=t=in:st=0:d=0.25:color=white' },
    // S03：六大戰場 × 滿屏高級菁英地板技 × 六大不同終極進化流派 (9.0 - 15.0s, 6 × 1.0s)
    { name: '03a', src: path.join(CLIPS_DIR, 's03_z1_desert.mp4'), ss: 0.2, dur: 1.0, extra: '' },
    { name: '03b', src: path.join(CLIPS_DIR, 's03_z2_ice.mp4'), ss: 0.2, dur: 1.0, extra: '' },
    { name: '03c', src: path.join(CLIPS_DIR, 's03_z3_lava.mp4'), ss: 0.2, dur: 1.0, extra: '' },
    { name: '03d', src: path.join(CLIPS_DIR, 's03_z4_thunder.mp4'), ss: 0.2, dur: 1.0, extra: '' },
    { name: '03e', src: path.join(CLIPS_DIR, 's03_z5_chaos.mp4'), ss: 0.2, dur: 1.0, extra: '' },
    { name: '03f', src: path.join(CLIPS_DIR, 's03_z6_temple.mp4'), ss: 0.2, dur: 1.0, extra: '' },
    // S04：神級裝備四欄並列進化動畫（精良→史詩→傳說→神話金光爆發）(15.0 - 19.0s, 4.0s)
    { name: '04', src: path.join(CLIPS_DIR, 's04_mythic_equip.mp4'), ss: 0.0, dur: 4.0, extra: '' },
    // S05：12 座熔爐與神話寶箱炸裂開箱 (19.0 - 24.2s, 5.2s)
    { name: '05', src: path.join(CLIPS_DIR, 's05_forge_chest.mp4'), ss: 0.8, dur: 5.2, extra: '' },
    // S06：深度暗黑養成四連快剪 (24.2 - 30.5s, 6.3s)
    { name: '06a', src: path.join(CLIPS_DIR, 's06_gem_fuse.mp4'), ss: 0.1, dur: 2.1, extra: '' },
    { name: '06b', src: path.join(CLIPS_DIR, 's06_divine_forge.mp4'), ss: 0.1, dur: 1.4, extra: '' },
    { name: '06c', src: path.join(CLIPS_DIR, 's06_runeword.mp4'), ss: 0.1, dur: 1.3, extra: '' },
    { name: '06d', src: path.join(CLIPS_DIR, 's06_merchant.mp4'), ss: 0.1, dur: 1.5, extra: '' },
    // S07：十重轉生 3D 外觀秀 × 滿屏菁英地板技 × 四套不同超神流派 (30.5 - 36.5s, 4 × 1.5s)
    { name: '07a', src: path.join(CLIPS_DIR, 's07_reinc_0.mp4'), ss: 0.2, dur: 1.5, extra: '' },
    { name: '07b', src: path.join(CLIPS_DIR, 's07_reinc_2.mp4'), ss: 0.2, dur: 1.5, extra: '' },
    { name: '07c', src: path.join(CLIPS_DIR, 's07_reinc_4.mp4'), ss: 0.2, dur: 1.5, extra: '' },
    { name: '07d', src: path.join(CLIPS_DIR, 's07_reinc_5.mp4'), ss: 0.2, dur: 1.5, extra: '' },
    // S08：天堂威能星盤滿級共鳴 (36.5 - 40.0s, 3.5s)
    { name: '08', src: path.join(CLIPS_DIR, 's08_talents.mp4'), ss: 0.2, dur: 3.5, extra: ',fade=t=out:st=2.85:d=0.65' },
  ];

  console.log('階段 1/2：逐段標準化 21 個鏡頭（1920×1080 @ 30fps 真原速無卡頓）...');
  const norm = 'scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080,fps=30,format=yuv420p,setsar=1';
  const listLines = [];

  for (const seg of segments) {
    const outSeg = path.join(WORK_DIR, `seg_${seg.name}.mp4`);
    runFF(
      [
        '-y',
        '-ss', String(seg.ss),
        '-t', String(seg.dur),
        '-i', seg.src,
        '-an',
        '-vf', `${norm}${seg.extra}`,
        '-c:v', 'libx264',
        '-preset', 'ultrafast',
        '-crf', '14',
        '-pix_fmt', 'yuv420p',
        '-r', '30',
        outSeg,
      ],
      `seg_${seg.name}`
    );
    listLines.push(`file '${outSeg.replace(/\\/g, '/')}'`);
  }

  const concatListPath = path.join(WORK_DIR, 'concat.txt');
  fs.writeFileSync(concatListPath, listLines.join('\n'), 'utf8');

  console.log('階段 2/2：無縫拼接 30fps 成片、壓製標題與雙段 BGM 連播混音...');
  const titleChain = [
    drawTitleOverlay('從天界墜落', '神力之巔・DIVINE ASCENSION', 0.4, 4.2),
    drawTitleOverlay('重鑄神力之巔', '3D 實機戰鬥・爽快割草升級', 4.7, 8.8),
    drawTitleOverlay('滿屏菁英・終極神技連轟', '地爆天星・冰之淚・飛雷神・天穹崩裂・殺神領域', 9.1, 14.8),
    drawTitleOverlay('極品神裝・太古詞條', '神話 / 創世 / 混沌・三套方案一鍵切換', 15.1, 18.8),
    drawTitleOverlay('12 座熔爐・狂暴開箱', '神話寶箱 3D 掀蓋炸裂・滿屏掉寶瀑布', 19.1, 24.3),
    drawTitleOverlay('深度暗黑養成系統', '寶石聖光融合・神鑄刻印・符文真言・神祕商人', 24.6, 30.3),
    drawTitleOverlay('十重轉生・超神流派進化', '0 轉至黃金神甲・四套終極神技實戰演繹', 30.6, 36.3),
    drawTitleOverlay('天堂威能・百種遺物', '下段預告：封魔塔 150 層巨型 3D BOSS 死鬥', 36.6, 39.6),
  ].join(',');

  // BGM：
  // [1:a] 開頭動畫 BGM (desert-ascendant.mp3) 0.0s -> 9.4s
  // [2:a] 封魔塔 BOSS 戰 BGM (blades-of-the-rising-sun.mp3) 8.8s 切入一路播到底（40.0s）
  const filterComplex = [
    `[0:v]${titleChain},format=yuv420p[vout]`,
    `[1:a]aresample=48000,atrim=start=0.0:duration=9.4,asetpts=PTS-STARTPTS,afade=t=in:st=0:d=0.3,afade=t=out:st=8.8:d=0.6,volume=0.95[aopen]`,
    `[2:a]aresample=48000,atrim=start=0.0:duration=31.5,asetpts=PTS-STARTPTS,afade=t=in:st=0:d=0.6,afade=t=out:st=30.0:d=1.2,adelay=8800|8800,volume=0.95[aboss]`,
    `[aopen][aboss]amix=inputs=2:duration=longest:dropout_transition=0,atrim=duration=40.0,volume=1.5[aout]`,
  ].join(';');

  const filterScriptPath = path.join(WORK_DIR, 'filter_stage2.txt');
  fs.writeFileSync(filterScriptPath, filterComplex, 'utf8');

  runFF(
    [
      '-y',
      '-f', 'concat',
      '-safe', '0',
      '-i', concatListPath,
      '-i', AUDIO_OPENING_BGM,
      '-i', AUDIO_BOSS_BGM,
      '-filter_complex_script', filterScriptPath,
      '-map', '[vout]',
      '-map', '[aout]',
      '-t', '40.000',
      '-c:v', 'libx264',
      '-preset', 'medium',
      '-crf', '17',
      '-pix_fmt', 'yuv420p',
      '-r', '30',
      '-c:a', 'aac',
      '-b:a', '192k',
      '-movflags', '+faststart',
      OUTPUT_MP4,
    ],
    'stage2_final'
  );

  try { fs.rmSync(WORK_DIR, { recursive: true, force: true }); } catch (_) {}
  const stat = fs.statSync(OUTPUT_MP4);
  console.log(`✅ RTX 3060 無卡頓超燃樣片合成完成：${OUTPUT_MP4} (${(stat.size / 1024 / 1024).toFixed(2)} MB)`);
}

main();
