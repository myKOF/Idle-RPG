'use strict';
/* boss-lich.cjs — 第13隻封魔塔BOSS「骸骨巫妖」的法術特效（boss-lich-*）。
   模型與動作見 docs/assets/BOSS13_SOURCE.md；播放邏輯在 js/boss-lich-fx.js。
   座標：+X 向右、+Y 向下；原點＝錨點。巫妖本體約 110px 高（NPC 縮放 1.0 時）。
     boss-lich-orb-glow     左手法球的常駐紫光（循環，原點＝法球中心；粒子為世界座標，移動時自然拖尾）
     boss-lich-charge       施法蓄力：紫色漩渦往中心聚攏（循環，原點＝法球或杖頭骷髏）
     boss-lich-muzzle       出手瞬間的閃光（朝 +X）
     boss-lich-bolt         攻擊1／攻擊2 的法術子彈（循環，朝 +X，主體約 40px）
     boss-lich-bolt-hit     法術子彈命中爆點（原點＝目標身體中心）
     boss-lich-orb-big      攻擊3 的大法球（循環，朝 +X，主體約 80px）
     boss-lich-orb-big-hit  大法球命中爆點
   第 2 套貼圖（白袍青綠，第 31 列）用同名加 -frost 的冰青版本，第 3 套（血紅長袍，第 49 列）用加 -blood 的血紅版本。
   用法：node tools/vfx/authoring/author/boss-lich.cjs */
const kit = require('../preset-kit.cjs');
const { A, sprite, particle } = kit;

/* 三個貼圖版本各一套顏色：第 1 套紫袍（紫色法術）、第 2 套白袍青綠（冰青法術）、第 3 套血紅長袍（血紅法術）；形狀、時序完全相同 */
const PALETTES = {
  '': {
    core: '#f6e8ff',     // 白紫核心
    bright: '#c97bff',   // 亮紫
    mid: '#9b3cff',      // 主色
    deep: '#4b0f8f',     // 深紫
    haze: '#2a0846',     // 暗紫煙
    spark: '#e2b8ff',
    ghost: '#7dffd8'     // 少量冥火青綠點綴
  },
  '-frost': {
    core: '#effffd',     // 白青核心
    bright: '#7ff3ea',   // 亮青
    mid: '#22c3bf',      // 主色（對應貼圖的青綠）
    deep: '#0c5d6a',     // 深青
    haze: '#08303c',     // 暗青煙
    spark: '#d2fff8',
    ghost: '#b8d6ff'     // 少量冰藍點綴
  },
  '-blood': {
    core: '#fff0f4',     // 白粉核心
    bright: '#ff6f9a',   // 亮緋紅
    mid: '#e0244f',      // 主色（對應貼圖的血紅長袍）
    deep: '#6e0a24',     // 深血紅
    haze: '#33040f',     // 暗紅煙
    spark: '#ffc2d2',
    ghost: '#d7a0ff'     // 少量紫點綴（對應粉紫法球）
  }
};

function build(sfx, P) {
  /* ---------- 法球常駐光 ---------- */
  kit.write({
    id: 'boss-lich-orb-glow' + sfx, duration: 1.2, loop: true,
    sizing: { authored: { radius: 22 }, shape: 'circle' },
    layers: [
      sprite({ id: 'halo', asset: A.glowSoft, z: 0, size: 64, alpha: 0.55, tint: P.mid, blend: 'add', duration: 1.2,
        alphaOverLife: [[0, 0.7], [0.5, 1], [1, 0.7]], scaleOverLife: [[0, 0.92], [0.5, 1.08], [1, 0.92]] }),
      sprite({ id: 'core', asset: A.dot, z: 1, size: 14, alpha: 0.8, tint: P.core, blend: 'add', duration: 1.2,
        alphaOverLife: [[0, 0.7], [0.3, 1], [0.6, 0.75], [1, 0.7]] }),
      particle({ id: 'motes', asset: A.dot, z: 2, rate: 9, lifetime: [0.6, 1.1], spawnRadius: 12, speed: [6, 22], direction: -90, spread: 70,
        startPx: [3, 6], tint: P.spark, blend: 'add', alpha: 0.9, alphaOverLife: [[0, 0], [0.25, 1], [1, 0]] }),
      particle({ id: 'wisp', asset: A.smokeSoft, z: 0, rate: 5, lifetime: [0.8, 1.3], spawnRadius: 10, speed: [4, 12], direction: -90, spread: 120,
        startPx: [22, 34], tint: P.deep, blend: 'normal', alpha: 0.35, alphaOverLife: [[0, 0], [0.3, 0.8], [1, 0]], scaleOverLife: [[0, 0.7], [1, 1.4]] })
    ]
  });

  /* ---------- 蓄力漩渦 ---------- */
  kit.write({
    id: 'boss-lich-charge' + sfx, duration: 0.6, loop: true,
    sizing: { authored: { radius: 40 }, shape: 'circle' },
    layers: [
      sprite({ id: 'glow', asset: A.glowSoft, z: 0, size: 86, alpha: 0.6, tint: P.mid, blend: 'add', duration: 0.6,
        alphaOverLife: [[0, 0.75], [0.5, 1], [1, 0.75]], scaleOverLife: [[0, 0.9], [0.5, 1.1], [1, 0.9]] }),
      sprite({ id: 'swirl', asset: A.twirl01, z: 1, size: 70, alpha: 0.75, tint: P.bright, blend: 'add', duration: 0.6,
        rotationOverLife: [[0, 0], [1, -3.1416]], scaleOverLife: [[0, 1.05], [0.5, 0.95], [1, 1.05]] }),
      sprite({ id: 'core', asset: A.dot, z: 3, size: 20, alpha: 1, tint: P.core, blend: 'add', duration: 0.6,
        alphaOverLife: [[0, 0.8], [0.5, 1], [1, 0.8]], scaleOverLife: [[0, 0.9], [0.5, 1.2], [1, 0.9]] }),
      particle({ id: 'gather', asset: A.dot, z: 2, rate: 46, lifetime: [0.35, 0.5], spawnRadius: 44, speed: [0, 0], radialSpeed: -100,
        orbitRps: 0.6, startPx: [4, 8], tint: P.spark, blend: 'add', alpha: 1, alphaOverLife: [[0, 0], [0.3, 1], [1, 0.2]],
        scaleOverLife: [[0, 1], [1, 0.4]] }),
      particle({ id: 'ghostfire', asset: A.star08, z: 2, rate: 8, lifetime: [0.3, 0.5], spawnRadius: 36, speed: [0, 0], radialSpeed: -75,
        startPx: [6, 10], tint: P.ghost, blend: 'add', alpha: 0.8, alphaOverLife: [[0, 0], [0.3, 1], [1, 0]] })
    ]
  });

  /* ---------- 出手閃光（朝 +X） ---------- */
  kit.write({
    id: 'boss-lich-muzzle' + sfx, duration: 0.4,
    sizing: { authored: { radius: 34 }, shape: 'circle' },
    layers: [
      sprite({ id: 'flash', asset: A.flash, z: 3, size: 64, alpha: 1, tint: P.core, blend: 'add', duration: 0.18,
        alphaOverLife: [[0, 0], [0.2, 1], [1, 0]], scaleOverLife: [[0, 0.6], [1, 1.2]] }),
      sprite({ id: 'ring', asset: A.impactRingOut, z: 2, size: 34, alpha: 0.9, tint: P.bright, blend: 'add', duration: 0.3,
        alphaOverLife: [[0, 0], [0.1, 1], [1, 0]], scaleOverLife: [[0, 0.5], [1, 2.2]] }),
      sprite({ id: 'cone', asset: A.muzzle02, z: 1, x: 18, size: 56, alpha: 0.85, tint: P.mid, blend: 'add', duration: 0.22,
        alphaOverLife: [[0, 0], [0.15, 1], [1, 0]], scaleOverLife: [[0, 0.6], [1, 1.2]] }),
      particle({ id: 'sparks', asset: A.dot, z: 2, burst: 14, lifetime: [0.2, 0.4], spawnRadius: 3, speed: [120, 280], direction: 0, spread: 55,
        startPx: [4, 7], tint: P.spark, blend: 'add', alpha: 1, drag: 2, alphaOverLife: [[0, 1], [1, 0]] })
    ]
  });

  /* ---------- 法術子彈（攻擊1／攻擊2） ---------- */
  kit.write({
    id: 'boss-lich-bolt' + sfx, duration: 0.5, loop: true,
    sizing: { authored: { radius: 20 }, shape: 'circle' },
    layers: [
      sprite({ id: 'glow', asset: A.glowSoft, z: 0, size: 70, alpha: 0.7, tint: P.mid, blend: 'add', duration: 0.5,
        alphaOverLife: [[0, 0.8], [0.5, 1], [1, 0.8]], scaleOverLife: [[0, 0.95], [0.5, 1.1], [1, 0.95]] }),
      sprite({ id: 'swirl', asset: A.twirl01, z: 1, size: 40, alpha: 0.8, tint: P.bright, blend: 'add', duration: 0.5,
        rotationOverLife: [[0, 0], [1, 6.2832]] }),
      sprite({ id: 'core', asset: A.dot, z: 3, size: 22, alpha: 1, tint: P.core, blend: 'add', duration: 0.5 }),
      particle({ id: 'trail', asset: A.glowSoft, z: 1, rate: 60, lifetime: [0.25, 0.4], spawnRadius: 5, speed: [0, 12], direction: 180, spread: 90,
        startPx: [18, 28], tint: P.mid, blend: 'add', alpha: 0.6, alphaOverLife: [[0, 0.9], [1, 0]], scaleOverLife: [[0, 1], [1, 0.25]] }),
      particle({ id: 'haze', asset: A.smokeSoft, z: 0, rate: 24, lifetime: [0.4, 0.7], spawnRadius: 7, speed: [0, 10], direction: 180, spread: 120,
        startPx: [22, 34], tint: P.haze, blend: 'normal', alpha: 0.4, alphaOverLife: [[0, 0.8], [1, 0]], scaleOverLife: [[0, 0.7], [1, 1.5]] }),
      particle({ id: 'motes', asset: A.dot, z: 2, rate: 18, lifetime: [0.3, 0.5], spawnRadius: 10, speed: [10, 40], direction: 180, spread: 160,
        startPx: [3, 6], tint: P.ghost, blend: 'add', alpha: 0.85, alphaOverLife: [[0, 1], [1, 0]] })
    ]
  });

  kit.write({
    id: 'boss-lich-bolt-hit' + sfx, duration: 0.55,
    sizing: { authored: { radius: 48 }, shape: 'circle' },
    layers: [
      sprite({ id: 'halo', asset: A.glowSoft, z: 0, size: 96, alpha: 0.7, tint: P.mid, blend: 'screen', duration: 0.4,
        alphaOverLife: [[0, 0], [0.12, 1], [1, 0]], scaleOverLife: [[0, 0.6], [1, 1.2]] }),
      sprite({ id: 'ring', asset: A.impactRingOut, z: 1, size: 36, alpha: 0.9, tint: P.bright, blend: 'add', duration: 0.4,
        alphaOverLife: [[0, 0], [0.1, 1], [1, 0]], scaleOverLife: [[0, 0.5], [1, 2.4]] }),
      sprite({ id: 'flash', asset: A.flash, z: 3, size: 54, alpha: 1, tint: P.core, blend: 'add', duration: 0.18,
        alphaOverLife: [[0, 0], [0.2, 1], [1, 0]] }),
      particle({ id: 'sparks', asset: A.star08, z: 2, burst: 12, lifetime: [0.3, 0.55], spawnRadius: 4, speed: [70, 200], direction: -90, spread: 360,
        startPx: [6, 11], tint: P.spark, blend: 'add', alpha: 1, gravity: { x: 0, y: 160 }, alphaOverLife: [[0, 1], [0.6, 1], [1, 0]] }),
      particle({ id: 'smoke', asset: A.smokeSoft, z: 1, burst: 7, lifetime: [0.4, 0.6], spawnRadius: 6, speed: [20, 60], direction: -90, spread: 360,
        startPx: [24, 38], tint: P.deep, blend: 'normal', alpha: 0.5, drag: 1.5, alphaOverLife: [[0, 0.8], [1, 0]], scaleOverLife: [[0, 0.6], [1, 1.5]] })
    ]
  });

  /* ---------- 大法球（攻擊3） ---------- */
  kit.write({
    id: 'boss-lich-orb-big' + sfx, duration: 0.7, loop: true,
    sizing: { authored: { radius: 40 }, shape: 'circle' },
    layers: [
      sprite({ id: 'glow', asset: A.glowSoft, z: 0, size: 140, alpha: 0.7, tint: P.mid, blend: 'add', duration: 0.7,
        alphaOverLife: [[0, 0.8], [0.5, 1], [1, 0.8]], scaleOverLife: [[0, 0.95], [0.5, 1.08], [1, 0.95]] }),
      sprite({ id: 'shell', asset: A.discNoise, z: 1, size: 70, alpha: 0.75, tint: P.deep, blend: 'add', duration: 0.7,
        rotationOverLife: [[0, 0], [1, 3.1416]] }),
      sprite({ id: 'swirl', asset: A.twirl01, z: 2, size: 80, alpha: 0.85, tint: P.bright, blend: 'add', duration: 0.7,
        rotationOverLife: [[0, 0], [1, -6.2832]] }),
      sprite({ id: 'core', asset: A.dot, z: 4, size: 40, alpha: 1, tint: P.core, blend: 'add', duration: 0.7,
        scaleOverLife: [[0, 0.95], [0.5, 1.1], [1, 0.95]] }),
      particle({ id: 'orbit', asset: A.dot, z: 3, rate: 24, lifetime: [0.4, 0.6], spawnRadius: 34, speed: [0, 0], orbitRps: 1.2, radialSpeed: -10,
        startPx: [5, 9], tint: P.spark, blend: 'add', alpha: 1, alphaOverLife: [[0, 0], [0.3, 1], [1, 0]] }),
      particle({ id: 'trail', asset: A.glowSoft, z: 1, rate: 70, lifetime: [0.3, 0.5], spawnRadius: 12, speed: [0, 16], direction: 180, spread: 80,
        startPx: [34, 52], tint: P.mid, blend: 'add', alpha: 0.6, alphaOverLife: [[0, 0.9], [1, 0]], scaleOverLife: [[0, 1], [1, 0.25]] }),
      particle({ id: 'haze', asset: A.smokeSoft, z: 0, rate: 30, lifetime: [0.5, 0.9], spawnRadius: 14, speed: [0, 12], direction: 180, spread: 120,
        startPx: [40, 60], tint: P.haze, blend: 'normal', alpha: 0.45, alphaOverLife: [[0, 0.8], [1, 0]], scaleOverLife: [[0, 0.7], [1, 1.6]] }),
      particle({ id: 'ghostfire', asset: A.star08, z: 3, rate: 14, lifetime: [0.35, 0.6], spawnRadius: 18, speed: [20, 60], direction: 180, spread: 140,
        startPx: [6, 10], tint: P.ghost, blend: 'add', alpha: 0.9, alphaOverLife: [[0, 1], [1, 0]] })
    ]
  });

  kit.write({
    id: 'boss-lich-orb-big-hit' + sfx, duration: 0.9,
    sizing: { authored: { radius: 80 }, shape: 'circle' },
    layers: [
      sprite({ id: 'halo', asset: A.glowSoft, z: 0, size: 170, alpha: 0.75, tint: P.mid, blend: 'screen', duration: 0.6,
        alphaOverLife: [[0, 0], [0.1, 1], [1, 0]], scaleOverLife: [[0, 0.6], [1, 1.25]] }),
      sprite({ id: 'ring', asset: A.impactRingOut, z: 1, size: 60, alpha: 0.95, tint: P.bright, blend: 'add', duration: 0.5,
        alphaOverLife: [[0, 0], [0.08, 1], [1, 0]], scaleOverLife: [[0, 0.5], [1, 2.8]] }),
      sprite({ id: 'ring2', asset: A.ringDouble, z: 1, size: 70, alpha: 0.7, tint: P.ghost, blend: 'add', duration: 0.6, delay: 0.06,
        alphaOverLife: [[0, 0], [0.1, 1], [1, 0]], scaleOverLife: [[0, 0.4], [1, 2.2]] }),
      sprite({ id: 'flash', asset: A.flash, z: 4, size: 96, alpha: 1, tint: P.core, blend: 'add', duration: 0.22,
        alphaOverLife: [[0, 0], [0.15, 1], [1, 0]], scaleOverLife: [[0, 0.6], [1, 1.3]] }),
      particle({ id: 'smoke', asset: A.smokeSoft, z: 1, burst: 16, lifetime: [0.6, 0.9], spawnRadius: 10, speed: [40, 120], direction: -90, spread: 360,
        startPx: [40, 64], tint: P.deep, blend: 'normal', alpha: 0.55, drag: 1.6, alphaOverLife: [[0, 0.8], [1, 0]], scaleOverLife: [[0, 0.6], [1, 1.7]] }),
      particle({ id: 'sparks', asset: A.star08, z: 3, burst: 24, lifetime: [0.4, 0.8], spawnRadius: 6, speed: [100, 280], direction: -90, spread: 360,
        startPx: [7, 13], tint: P.spark, blend: 'add', alpha: 1, gravity: { x: 0, y: 220 }, alphaOverLife: [[0, 1], [0.6, 1], [1, 0]] }),
      particle({ id: 'ghostfire', asset: A.dot, z: 3, burst: 14, lifetime: [0.5, 0.9], spawnRadius: 10, speed: [40, 140], direction: -90, spread: 360,
        startPx: [4, 8], tint: P.ghost, blend: 'add', alpha: 0.9, drag: 1.2, alphaOverLife: [[0, 1], [1, 0]] })
    ]
  });
}

Object.keys(PALETTES).forEach(sfx => build(sfx, PALETTES[sfx]));

Object.keys(PALETTES).reduce((l, x) => l.concat(['boss-lich-orb-glow', 'boss-lich-charge', 'boss-lich-muzzle', 'boss-lich-bolt', 'boss-lich-bolt-hit', 'boss-lich-orb-big', 'boss-lich-orb-big-hit'].map(id => id + x)), [])
  .forEach(id => console.log(JSON.stringify(kit.probe(id))));
