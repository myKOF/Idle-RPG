#!/usr/bin/env node
/**
 * 《神力之巔》電影級序章全片（Part 1 + Part 2 + Part 3）— 終極母帶合體腳本
 *
 * 輸入：
 *   - opening_animation/cinematic_30s_pack/output_30s_cinematic.mp4      (30.000s / 900 幀)
 *   - opening_animation/cinematic_part2_pack/output_part2_cinematic.mp4  (26.000s / 780 幀)
 *   - opening_animation/cinematic_part3_pack/output_part3_cinematic.mp4  (36.000s / 1080 幀)
 *   - opening_animation/shots-01-05-replay-sfx.mp3                       (原片獨立演出音效)
 *   - audio/zones/desert-ascendant.mp3                                   (原片連續 BGM，一刀不斷貫穿全片)
 *
 * 轉場與母帶時間軸（全長精準 90.500 秒 / 2715 幀 @ 30fps，1920×1080）：
 *   - Part 1 (00:00.0 – 00:30.0) -> fadeblack (0.800s @ 29.200s) -> Part 2 (累計 55.200s)
 *   - Part 2 -> fadewhite (0.700s @ 54.500s，銜接胸口希望金光爆發) -> Part 3 (累計 90.500s)
 *   - 尾段 5.0 秒（85.500s – 90.500s）畫面與雙音軌同步緩慢淡黑靜音
 *
 * 輸出：
 *   - opening_animation/opening_cinematic_full.mp4
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PART1 = path.join(__dirname, 'cinematic_30s_pack', 'output_30s_cinematic.mp4');
const PART2 = path.join(__dirname, 'cinematic_part2_pack', 'output_part2_cinematic.mp4');
const PART3 = path.join(__dirname, 'cinematic_part3_pack', 'output_part3_cinematic.mp4');
const ORIGINAL_SFX = path.join(__dirname, 'shots-01-05-replay-sfx.mp3');
const ORIGINAL_BGM = path.resolve(__dirname, '..', 'audio', 'zones', 'desert-ascendant.mp3');
const OUTPUT_FULL = path.join(__dirname, 'opening_cinematic_full.mp4');

function checkPrerequisites() {
  const ff = spawnSync('ffmpeg', ['-version'], { encoding: 'utf8' });
  if (ff.error || ff.status !== 0) {
    console.error('[錯誤] 找不到 ffmpeg，請先安裝 ffmpeg 並確認已加入 PATH。');
    process.exit(1);
  }

  for (const file of [PART1, PART2, PART3, ORIGINAL_SFX, ORIGINAL_BGM]) {
    if (!fs.existsSync(file)) {
      console.error(`[錯誤] 找不到必要檔案：${file}`);
      process.exit(1);
    }
  }
}

function main() {
  checkPrerequisites();

  const normVideo =
    'scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080,fps=30,format=yuv420p,setsar=1,settb=1/30';

  const filterComplex = [
    // 視訊：三部標準化 + 電影級無縫轉場（Part 1 完整 33.0s 含羽毛完整飛出畫面；fadeblack 0.8s @ 32.2s；fadewhite 0.7s @ 57.5s）
    `[0:v]${normVideo},trim=duration=33.000,setpts=PTS-STARTPTS[p1]`,
    `[1:v]${normVideo},trim=duration=26.000,setpts=PTS-STARTPTS[p2]`,
    `[2:v]${normVideo},trim=duration=36.000,setpts=PTS-STARTPTS[p3]`,
    `[p1][p2]xfade=transition=fadeblack:duration=0.800:offset=32.200,fps=30,settb=1/30[p12]`,
    `[p12][p3]xfade=transition=fadewhite:duration=0.700:offset=57.500,fps=30,trim=duration=93.500,setpts=PTS-STARTPTS[vout]`,

    // 音效軌：依三部對應的原片演出音效精準拼接（交疊長度與畫面轉場 1:1 完全一致）
    `[3:a]aresample=48000,atrim=start=0.000:duration=33.000,asetpts=PTS-STARTPTS[sfx1]`,
    `[3:a]aresample=48000,atrim=start=34.000:duration=26.000,asetpts=PTS-STARTPTS[sfx2]`,
    `[3:a]aresample=48000,atrim=start=70.500:duration=36.000,asetpts=PTS-STARTPTS[sfx3]`,
    `[sfx1][sfx2]acrossfade=d=0.800:c1=tri:c2=tri[sfx12]`,
    `[sfx12][sfx3]acrossfade=d=0.700:c1=tri:c2=tri,atrim=duration=93.500,asetpts=PTS-STARTPTS,volume=1.0[asfx]`,

    // 配樂軌：Desert Ascendant 從 00:00.000 一刀不斷貫穿整支 93.500s 全片
    `[4:a]aresample=48000,atrim=start=0.000:duration=93.500,asetpts=PTS-STARTPTS,volume=0.75[abgm]`,

    // 終極雙音軌混音 + 尾段 5.0 秒與畫面同步緩慢淡出靜音
    `[asfx][abgm]amix=inputs=2:duration=shortest:normalize=0,afade=t=out:st=88.500:d=5.000[aout]`,
  ].join(';');

  const args = [
    '-y',
    '-i', PART1,
    '-i', PART2,
    '-i', PART3,
    '-i', ORIGINAL_SFX,
    '-i', ORIGINAL_BGM,
    '-filter_complex', filterComplex,
    '-map', '[vout]',
    '-map', '[aout]',
    '-c:v', 'libx264',
    '-preset', 'slow',
    '-crf', '17',
    '-pix_fmt', 'yuv420p',
    '-r', '30',
    '-c:a', 'aac',
    '-b:a', '256k',
    '-ar', '48000',
    '-movflags', '+faststart',
    OUTPUT_FULL,
  ];

  console.log('開始合成《神力之巔》電影級序章終極全片（Part 1 + Part 2 + Part 3，90.5 秒）...');
  const result = spawnSync('ffmpeg', args, { stdio: 'inherit' });
  if (result.status !== 0) {
    console.error(`[錯誤] ffmpeg 合成失敗（exit code ${result.status}）。`);
    process.exit(result.status ?? 1);
  }

  console.log(`終極母帶合成完成：${OUTPUT_FULL}`);
}

main();
