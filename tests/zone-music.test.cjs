'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const { SCHEMAS, csvParse, readXlsxRows, extractLiteral } = require('../tools/config_tables.cjs');
const track = 'audio/zones/desert-ascendant.mp3';
const track2 = 'audio/zones/desert-ascendant_2.mp3';
const towerTrack = 'audio/zones/blades-of-the-rising-sun.mp3';

function mount(blocked = false, ready = true, nativeFade = false) {
  const events = {}, music = [], settings = { mute: false, musicVolume: 50, sfxVolume: 50 };
  let changed, allowed = !blocked, clock = 1000, timerId = 0;
  const timers = new Map();
  const gains = [], mediaSources = [];
  class AudioContext {
    constructor() { this.state = 'running'; this.destination = {}; }
    get currentTime() { return clock / 1000; }
    createGain() {
      const node = { gain: { setValueAtTime: (value, at) => node.start = { value, at }, linearRampToValueAtTime: (value, at) => node.end = { value, at } },
        connect(destination) { this.destination = destination; }, disconnect() { this.disconnected = true; } };
      gains.push(node); return node;
    }
    createMediaElementSource(audio) {
      const source = { audio, connect(gain) { this.gain = gain; }, disconnect() { this.disconnected = true; } };
      mediaSources.push(source); return source;
    }
  }
  class Audio {
    constructor() { this.paused = true; this.currentTime = 0; this.starts = 0; this.pauses = 0; this.ended = false; music.push(this); }
    get src() { return this._src; }
    set src(value) { this._src = value; this.paused = true; this.ended = false; this.currentTime = 0; }
    play() {
      this.starts++;
      if (!allowed) return Promise.reject(new Error('Autoplay denied'));
      this.paused = false;
      return Promise.resolve();
    }
    pause() { this.pauses++; this.paused = true; }
  }
  const c = {
    Date: { now: () => clock },
    setTimeout(fn, ms) { const id = ++timerId; timers.set(id, { fn, at: clock + ms }); return id; },
    clearTimeout(id) { timers.delete(id); },
    ZONES: { desert: { bgm: track, bgm2: track2 }, Icefield: {}, test: { bgm: 'audio/test.mp3' }, secondOnly: { bgm2: track2 } },
    document: { hidden: false, addEventListener: (name, fn) => { events[name] = fn; } },
    window: { Audio, AudioContext: nativeFade ? AudioContext : undefined, addEventListener: (name, fn) => { events[name] = fn; } },
    GameSettings: { get: key => settings[key], sfxGain: () => 1, uiSfxGain: () => 1, subscribe: fn => { changed = fn; } }   // uiSfxGain：介面音效另有音量（game-settings.js）
  };
  vm.createContext(c); vm.runInContext(read('js/ui-sound.js'), c);
  if (ready) c.UISound.setSceneReady(true);
  return { c, music, events, gains, mediaSources,
    scene: (zone, towerActive = false) => c.UISound.setScene({ zone, towerActive }),
    setting: (key, value) => { settings[key] = value; changed(key); },
    finish: audio => { audio.ended = true; audio.paused = true; audio.onended(); },
    pending: () => [...timers.values()],
    advance(ms) {
      const target = clock + ms;
      for (;;) {
        const next = [...timers.entries()].sort((a, b) => a[1].at - b[1].at)[0];
        if (!next || next[1].at > target) break;
        clock = next[1].at; timers.delete(next[0]); next[1].fn();
      }
      clock = target;
    },
    allow: () => { allowed = true; }
  };
}

test('序章暫停場景配樂並在離場時保留曲目和進度', () => {
  const m = mount();
  m.scene('desert');
  const audio = m.music[0];
  m.finish(audio);
  m.advance(10000);
  assert.equal(audio.src, track2);
  audio.currentTime = 15;
  m.c.UISound.setIntroActive(true);
  m.scene('desert');
  m.setting('musicVolume', 90);
  m.events.visibilitychange();
  assert.equal(audio.paused, true);
  m.c.UISound.setIntroActive(false);
  assert.equal(audio.paused, false);
  assert.equal(audio.src, track2);
  assert.equal(audio.currentTime, 15);
});

test('從序章返回荒漠時沿用原播放器和當下進度，首曲播完後輪到第二首', () => {
  const m = mount();
  m.scene('desert');
  const old = m.music[0];
  m.finish(old);
  m.advance(10000);
  assert.equal(old.src, track2);
  m.c.UISound.setIntroActive(true);
  const intro = new m.c.window.Audio();
  intro.src = track;
  intro.currentTime = 29.9;
  intro.play();
  m.c.UISound.setIntroActive(false, { track, audio: intro });
  assert.equal(old.paused, true);
  assert.equal(intro.currentTime, 29.9);
  assert.equal(intro.starts, 1);
  assert.equal(intro.pauses, 0);
  assert.equal(m.music.length, 2);
  m.finish(old);
  assert.equal(intro.src, track);
  m.finish(intro);
  assert.equal(intro.src, track2);
  assert.equal(intro.currentTime, 0);
  m.advance(9999);
  assert.equal(intro.paused, true);
  m.advance(1);
  assert.equal(intro.paused, false);
  assert.equal(intro.starts, 2);
});

test('新遊戲序章的荒漠配樂在場景就緒後接續，每次只保留同一個播放器', () => {
  const m = mount(false, false);
  m.c.UISound.setIntroActive(true);
  const intro = new m.c.window.Audio();
  intro.src = track;
  intro.currentTime = 27;
  intro.play();
  m.c.UISound.setIntroActive(false, { track, audio: intro }, true);
  m.scene('desert');
  assert.equal(intro.paused, false);
  m.c.UISound.setSceneReady(true);
  assert.equal(m.music.length, 1);
  assert.equal(intro.currentTime, 27);
  assert.equal(intro.starts, 1);
  m.finish(intro);
  assert.equal(intro.src, track2);
});

test('從序章返回其他場景或荒漠中的塔戰時，停止序章並從場景首曲起播', () => {
  for (const [zone, tower, expected] of [['test', false, 'audio/test.mp3'], ['desert', true, towerTrack]]) {
    const m = mount();
    m.scene(zone, tower);
    const old = m.music[0];
    old.currentTime = 19;
    m.c.UISound.setIntroActive(true);
    const intro = new m.c.window.Audio();
    intro.src = track;
    intro.currentTime = 30;
    intro.play();
    m.c.UISound.setIntroActive(false, { track, audio: intro });
    assert.equal(intro.paused, true);
    assert.equal(old.paused, true);
    const scene = m.music[2];
    assert.equal(scene.src, expected);
    assert.equal(scene.currentTime, 0);
    assert.equal(scene.paused, false);
  }
});

test('Zones Excel, CSV, runtime BGM and reverse extraction stay in sync with the configured map playlists', () => {
  const rows = csvParse(read('config/CSV/Zones.csv'));
  const xlsx = readXlsxRows(path.join(root, 'config/Excel/Zones.xlsx'), '地圖');
  /* Excel 存的浮點字面可能是 1.1000000000000001，與 CSV 的 1.1 是同一個 double：數字一律以數值比對 */
  const num = (v) => (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) ? String(Number(v)) : v;
  assert.deepEqual(xlsx.map(r => r.map(num)), rows.map(r => r.map(num)));
  assert.equal(rows[0][3], 'BGM');
  assert.equal(rows[0][4], 'BGM2');
  const id = rows[0].indexOf('地圖識別碼'), bgm = rows[0].indexOf('BGM'), bgm2 = rows[0].indexOf('BGM2');
  const src = read('js/data.js');
  const rebuilt = SCHEMAS.Zones.rebuild(rows.slice(1), rows[0], src);
  const actual = SCHEMAS.Zones.evaluate(extractLiteral(src, 'ZONES').literal);
  const expected = SCHEMAS.Zones.evaluate(extractLiteral(rebuilt.ZONES, 'ZONES').literal);
  assert.equal(JSON.stringify(actual), JSON.stringify(expected));
  const extracted = SCHEMAS.Zones.extract(src);
  assert.deepEqual(extracted.map(row => row.slice(0, 15)), rows.slice(1).map(row => row.slice(0, 15)));
  // Excel is authoritative; map authors can edit playlists without rewriting this test.
  for (const row of xlsx.slice(1)) {
    const zone = row[id], configured = [row[bgm], row[bgm2]];
    assert.ok(actual[zone], zone);
    assert.deepEqual([actual[zone].bgm || '', actual[zone].bgm2 || ''], configured, zone);
    for (const file of configured.filter(Boolean)) {
      const stat = fs.statSync(path.join(root, file));
      assert.ok(stat.isFile() && stat.size > 0, `${zone}: ${file}`);
    }
  }
  const manifest = JSON.parse(read('audio/zones/manifest.json'));
  const bytes = fs.readFileSync(path.join(root, track));
  assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'), manifest.sha256);
  const manifest2 = JSON.parse(read('audio/zones/manifest-2.json'));
  assert.equal(crypto.createHash('sha256').update(fs.readFileSync(path.join(root, track2))).digest('hex'), manifest2.sha256);
});

test('every configured map plays its Excel playlist in column order and loops back to the first track', () => {
  const rows = readXlsxRows(path.join(root, 'config/Excel/Zones.xlsx'), '地圖');
  const header = rows[0], id = header.indexOf('地圖識別碼');
  const columns = [header.indexOf('BGM'), header.indexOf('BGM2')];
  const zones = SCHEMAS.Zones.evaluate(extractLiteral(read('js/data.js'), 'ZONES').literal);
  for (const row of rows.slice(1)) {
    const zone = row[id], playlist = columns.map(col => row[col]).filter(Boolean);
    const m = mount(); m.c.ZONES = zones; m.scene(zone);
    if (!playlist.length) { assert.equal(m.music.length, 0, zone); continue; }
    assert.equal(m.music.length, 1, zone);
    const audio = m.music[0];
    for (const expected of [...playlist, playlist[0]]) {
      assert.equal(audio.src, expected, zone);
      assert.equal(audio.paused, false, zone);
      m.finish(audio); m.advance(10000);
    }
    assert.equal(m.music.length, 1, `${zone}: reuse the same player`);
  }
});

test('entering a configured map loops music; ticks and stage changes preserve playback', () => {
  const m = mount();
  m.scene('desert');
  const audio = m.music[0];
  assert.equal(audio.src, track);
  assert.equal(audio.loop, false);
  assert.equal(audio.paused, false);
  audio.currentTime = 25;
  for (let i = 0; i < 100; i++) m.c.UISound.setScene({ zone: 'desert', stage: i, towerActive: false });
  assert.equal(m.music.length, 1);
  assert.equal(audio.starts, 1);
  assert.equal(audio.currentTime, 25);
  m.scene('Icefield');
  assert.equal(audio.paused, true);
  m.scene('desert');
  assert.equal(m.music[1].currentTime, 0);
  assert.equal(m.music[1].paused, false);
});

test('two tracks play first then second then first; same-map snapshots retain the second track', () => {
  const m = mount(); m.scene('desert');
  const audio = m.music[0];
  m.finish(audio);
  assert.equal(audio.src, track2);
  assert.equal(audio.paused, true);
  m.advance(9999);
  assert.equal(audio.paused, true);
  m.advance(1);
  assert.equal(audio.paused, false);
  assert.equal(audio.loop, false);
  audio.currentTime = 42;
  for (let i = 0; i < 20; i++) m.c.UISound.setScene({ zone: 'desert', stage: i });
  assert.equal(audio.src, track2);
  assert.equal(audio.currentTime, 42);
  assert.equal(audio.starts, 2);
  audio.onended();
  assert.equal(audio.src, track2, 'a queued duplicate end event must not skip the new track');
  m.finish(audio);
  assert.equal(audio.src, track);
  assert.equal(audio.currentTime, 0);
  assert.equal(audio.paused, true);
  m.advance(10000);
  assert.equal(audio.starts, 3);
  assert.equal(m.music.length, 1);
});

test('single-track and second-column-only maps wait before repeating; stale scene ends stay silent', () => {
  const m = mount(); m.scene('test');
  assert.equal(m.music[0].loop, false);
  m.finish(m.music[0]);
  assert.equal(m.music[0].paused, true);
  m.advance(10000);
  assert.equal(m.music[0].paused, false);
  m.scene('secondOnly');
  assert.equal(m.music[1].src, track2);
  assert.equal(m.music[1].loop, false);
  m.scene('desert');
  const old = m.music[2];
  m.scene('Icefield'); m.finish(old);
  assert.equal(old.paused, true);
  assert.equal(m.music.length, 3);
  m.scene('desert'); m.finish(old);
  assert.equal(m.music[3].src, track);
  assert.equal(m.music[3].paused, false);
});

test('track ends respect mute, start-screen and page-exit pause; resume preserves the selected track', () => {
  const m = mount(); m.scene('desert');
  const audio = m.music[0];
  m.finish(audio); m.advance(10000); audio.currentTime = 12;
  m.setting('mute', true); m.setting('mute', false);
  assert.equal(audio.src, track2);
  assert.equal(audio.currentTime, 12);
  m.setting('mute', true); m.finish(audio);
  assert.equal(audio.src, track);
  assert.equal(audio.paused, true);
  m.advance(10000);
  m.setting('mute', false);
  assert.equal(audio.paused, false);
  m.c.UISound.setStartScreenActive(true); m.finish(audio);
  assert.equal(audio.src, track2);
  assert.equal(audio.paused, true);
  m.advance(10000);
  m.c.UISound.setStartScreenActive(false);
  assert.equal(audio.paused, false);
  m.events.pagehide(); m.finish(audio);
  assert.equal(audio.src, track);
  assert.equal(audio.paused, true);
  m.setting('musicVolume', 30);
  assert.equal(audio.paused, true);
  m.advance(10000);
  m.events.pageshow();
  assert.equal(audio.src, track);
  assert.equal(audio.paused, false);
});

test('tower returns to field music after two seconds of fading and four seconds of silence', () => {
  const m = mount();
  m.scene('desert'); m.scene('desert', true);
  assert.equal(m.music[0].paused, true);
  assert.equal(m.music[1].src, towerTrack);
  assert.equal(m.music[1].paused, false);
  m.scene('desert');
  const boss = m.music[1];
  assert.equal(boss.paused, false);
  assert.equal(boss.volume, .5);
  assert.equal(m.music.length, 2);
  m.advance(1000);
  assert.equal(boss.volume, .25);
  assert.equal(boss.paused, false);
  m.advance(1000);
  assert.equal(boss.volume, 0);
  assert.equal(boss.paused, true);
  assert.equal(m.music.length, 2);
  m.advance(3999);
  assert.equal(m.music.filter(a => !a.paused).length, 0);
  assert.equal(m.music.length, 2);
  m.advance(1);
  assert.equal(m.music[2].src, track);
  assert.equal(m.music[2].currentTime, 0);
  assert.equal(m.music[2].paused, false);
  m.scene('test');
  assert.equal(m.music[1].paused, true);
  assert.equal(m.music[2].paused, true);
  assert.equal(m.music[3].src, 'audio/test.mp3');
  assert.equal(m.music[3].paused, false);
  m.scene('missing');
  assert.equal(m.music[3].paused, true);
});

test('ticks, gestures and settings preserve the tower return deadline and never increase its fading volume', () => {
  const m = mount(); m.scene('desert', true);
  const boss = m.music[0];
  m.scene('desert'); m.advance(1000);
  m.setting('musicVolume', 90);
  assert.equal(boss.volume, .25);
  m.setting('musicVolume', 10);
  assert.equal(boss.volume, .1);
  m.setting('musicVolume', 75);
  assert.equal(boss.volume, .1);
  for (let i = 0; i < 100; i++) m.c.UISound.setScene({ zone: 'desert', stage: i, towerActive: false });
  m.advance(1000);
  assert.equal(boss.volume, 0);
  assert.equal(boss.paused, true);
  m.advance(2000);
  m.setting('mute', true); m.setting('mute', false);
  m.events.keydown({ isTrusted: true }); m.events.pageshow();
  m.c.UISound.setSceneReady(false); m.c.UISound.setSceneReady(true);
  assert.equal(m.music.length, 1);
  m.advance(1999);
  assert.equal(m.music.length, 1);
  m.advance(1);
  assert.equal(m.music[1].src, track);
  assert.equal(m.music[1].volume, .75);
  assert.equal(m.music[1].paused, false);
  assert.equal(boss.starts, 1);
});

test('native audio schedules a two-second fade independently of UI timers and releases the retired media graph', () => {
  for (const cancelAt of [1000, 3000, 6000]) {
    const m = mount(false, true, true); m.scene('desert', true);
    const boss = m.music[0];
    m.scene('desert');
    assert.equal(m.gains.length, 1);
    const gain = m.gains[0], source = m.mediaSources[0];
    assert.deepEqual(gain.start, { value: 1, at: 1 });
    assert.deepEqual(gain.end, { value: 0, at: 3 });
    assert.equal(source.audio, boss);
    assert.equal(source.gain, gain);
    m.advance(1000);
    assert.equal(boss.volume, .5, 'native gain owns the fade envelope, so the media volume must not fade twice');
    m.setting('musicVolume', 10);
    assert.equal(boss.volume, .1);
    m.advance(cancelAt - 1000);
    if (cancelAt < 6000) m.scene('test');
    assert.equal(boss.paused, true);
    assert.equal(boss.volume, 0);
    assert.equal(source.disconnected, true);
    assert.equal(gain.disconnected, true);
    assert.equal(m.pending().length, 0);
  }
});

test('reentering tower during fading or silence cancels the old return and ignores stale timers and ended events', () => {
  for (const elapsed of [1000, 3000]) {
    const m = mount(); m.scene('desert', true);
    const old = m.music[0];
    m.scene('desert'); m.advance(elapsed);
    const late = m.pending()[0].fn;
    m.c.UISound.beginTowerChallenge();
    const boss = m.music[1];
    assert.equal(old.paused, true);
    assert.equal(boss.src, towerTrack);
    assert.equal(boss.paused, false);
    assert.equal(m.pending().length, 0);
    late(); m.finish(old);
    m.c.UISound.finishTowerChallenge(true); m.scene('desert', true);
    m.advance(10000);
    assert.equal(m.music.length, 2);
    assert.equal(boss.starts, 1);
    assert.equal(boss.paused, false);
  }
});

test('changing map during tower return cancels its audio and cannot later replay the old destination', () => {
  for (const elapsed of [1000, 3000]) {
    const m = mount(); m.scene('desert', true);
    m.scene('desert'); m.advance(elapsed);
    const late = m.pending()[0].fn;
    m.scene('test');
    assert.equal(m.music[0].paused, true);
    assert.equal(m.music[1].src, 'audio/test.mp3');
    assert.equal(m.music[1].paused, false);
    assert.equal(m.pending().length, 0);
    late(); m.advance(10000);
    assert.equal(m.music.length, 2);
    assert.equal(m.music[1].starts, 1);
  }
});

test('mute, zero volume, loading and page exit silence the tower tail and still gate field playback after the deadline', () => {
  const gates = [
    [m => m.setting('mute', true), m => m.setting('mute', false)],
    [m => m.setting('musicVolume', 0), m => m.setting('musicVolume', 50)],
    [m => m.c.UISound.setSceneReady(false), m => m.c.UISound.setSceneReady(true)],
    [m => m.events.pagehide(), m => m.events.pageshow()]
  ];
  for (const [disable, enable] of gates) {
    const m = mount(); m.scene('desert', true);
    const boss = m.music[0];
    m.scene('desert'); m.advance(500);
    disable(m);
    assert.equal(boss.paused, true);
    m.advance(5500);
    assert.equal(m.music.length, 1);
    enable(m);
    assert.equal(m.music[1].src, track);
    assert.equal(m.music[1].paused, false);
    assert.equal(boss.paused, true);
    assert.equal(boss.volume, 0);
    assert.equal(boss.starts, 1);
  }
});

test('unmuting within the fade never restarts the tower tail or bypasses the silence', () => {
  const m = mount(); m.scene('desert', true);
  m.scene('desert'); m.advance(500);
  m.setting('mute', true); m.advance(500); m.setting('mute', false);
  assert.equal(m.music[0].paused, true);
  assert.equal(m.music[0].starts, 1);
  m.advance(4999);
  assert.equal(m.music.length, 1);
  m.advance(1);
  assert.equal(m.music[1].paused, false);
});

test('start screen and intro cancel the tower tail without allowing stale callbacks to start field music', () => {
  for (const mode of ['menu', 'intro']) {
    const m = mount(); m.scene('desert', true);
    m.scene('desert'); m.advance(500);
    const late = m.pending()[0].fn;
    if (mode === 'menu') m.c.UISound.setStartScreenActive(true);
    else m.c.UISound.setIntroActive(true);
    assert.equal(m.music[0].paused, true);
    assert.equal(m.pending().length, 0);
    late(); m.advance(10000);
    assert.equal(m.music.some(a => a.src === track && !a.paused), false);
    if (mode === 'menu') m.c.UISound.setStartScreenActive(false);
    else m.c.UISound.setIntroActive(false);
    assert.equal(m.music.at(-1).src, track);
    assert.equal(m.music.at(-1).paused, false);
  }
});

test('tower return cancels the track gap and handles a naturally ended tower song or a destination with no music', () => {
  for (const zone of ['desert', 'Icefield', 'missing']) {
    const m = mount(); m.scene('desert', true);
    const boss = m.music[0];
    m.finish(boss);
    const late = m.pending()[0].fn;
    m.scene(zone);
    late(); m.finish(boss);
    m.advance(5999);
    assert.equal(m.music.length, 1);
    assert.equal(boss.paused, true);
    m.advance(1);
    if (zone === 'desert') {
      assert.equal(m.music[1].src, track);
      assert.equal(m.music[1].paused, false);
    } else assert.equal(m.music.length, 1);
    assert.equal(m.pending().length, 0);
  }
});

test('challenge switches immediately during a field gap, ignores pre-ACK field ticks and preserves tower playback', () => {
  const m = mount(); m.scene('desert'); m.finish(m.music[0]);
  const late = m.pending()[0].fn;
  m.c.UISound.beginTowerChallenge();
  const boss = m.music[1];
  assert.equal(boss.src, towerTrack); assert.equal(boss.paused, false);
  assert.equal(m.pending().length, 0);
  m.scene('desert'); late();
  assert.equal(boss.paused, false); assert.equal(m.music.length, 2);
  m.c.UISound.finishTowerChallenge(true);
  boss.currentTime = 12;
  for (let i = 0; i < 10; i++) m.scene('desert', true);
  assert.equal(boss.currentTime, 12); assert.equal(boss.starts, 1);
  m.scene('desert');
  assert.equal(boss.paused, false); assert.equal(m.music.length, 2);
  m.advance(6000);
  assert.equal(boss.paused, true); assert.equal(m.music[2].src, track);
  assert.equal(m.music.filter(a => !a.paused).length, 1);
});

test('rejected challenges restore field music; void auto ACK is resolved by the next authority tick', () => {
  const m = mount(); m.scene('desert'); m.c.UISound.beginTowerChallenge();
  m.c.UISound.finishTowerChallenge(false);
  assert.equal(m.music[1].paused, true); assert.equal(m.music[2].src, track);
  m.c.UISound.beginTowerChallenge(); m.c.UISound.finishTowerChallenge(true);
  m.scene('desert', false);
  assert.equal(m.music[3].paused, true); assert.equal(m.music[4].src, track);
  m.c.UISound.beginTowerChallenge(); m.c.UISound.finishTowerChallenge(true);
  m.scene('desert', true);
  const boss = m.music[5];
  m.setting('musicVolume', 25); assert.equal(boss.volume, .25);
  boss.currentTime = 7;
  m.setting('mute', true); assert.equal(boss.paused, true);
  m.setting('mute', false); assert.equal(boss.currentTime, 7); assert.equal(boss.paused, false);
  m.events.pagehide(); assert.equal(boss.paused, true);
  m.events.pageshow(); assert.equal(boss.paused, false);
  m.c.UISound.setStartScreenActive(true); assert.equal(boss.paused, true);
});

test('manual and auto UI commands start music before dispatch and roll back false, error and transport rejection', async () => {
  const src = read('js/ui.js');
  const fn = src.slice(src.indexOf('function sendTowerChallengeCommand('), src.indexOf('function skillLoadoutButtonAttributes'));
  for (const command of ['tower.start', 'tower.startAuto']) {
    for (const result of [{ active: true }, undefined, { active: false }, { err: 'rejected' }, 'rejected', new Error('offline')]) {
      const m = mount(); m.scene('desert');
      const c = m.c;
      c.nodePendingKey = () => 'node:tower';
      c.uiCommandResultError = r => typeof r === 'string' ? r : r && r.err;
      let release, fail;
      c.sendUiCommand = (name, args, options) => {
        assert.equal(name, command); assert.equal(args.floor, 1);
        assert.equal(options.keys[0], 'node:tower');
        assert.equal(m.music.at(-1).src, towerTrack); assert.equal(m.music.at(-1).paused, false);
        return new Promise((resolve, reject) => { release = resolve; fail = reject; });
      };
      vm.runInContext(fn, c);
      const action = c.sendTowerChallengeCommand(command, { floor: 1, count: 2 });
      m.scene('desert'); assert.equal(m.music[1].paused, false);
      if (result instanceof Error) { fail(result); await assert.rejects(action, /offline/); }
      else { release(result); await action; }
      const accepted = result === undefined || result.active === true;
      if (accepted) m.scene('desert', true);
      assert.equal(m.music.at(-1).src, accepted ? towerTrack : track);
      assert.equal(m.music.filter(a => !a.paused).length, 1);
    }
  }
  assert.match(src, /sendTowerChallengeCommand\('tower.start',/);
  assert.match(src, /sendTowerChallengeCommand\('tower.startAuto',/);
});

test('menu and scene music are mutually exclusive through start-screen transitions', () => {
  const m = mount();
  m.c.UISound.setStartScreenActive(true);
  const menu = m.music[0];
  m.scene('desert');
  assert.equal(m.music.length, 1);
  m.c.UISound.setStartScreenActive(false);
  const field = m.music[1];
  assert.equal(menu.paused, true);
  assert.equal(field.paused, false);
  field.currentTime = 30;
  m.c.UISound.setStartScreenActive(true);
  assert.equal(menu.paused, false);
  assert.equal(field.paused, true);
  m.c.UISound.setStartScreenActive(false);
  assert.equal(field.currentTime, 30);
  assert.equal(field.paused, false);
});

test('music volume and mute resume at the same position; hidden tabs loop; page exit pauses', () => {
  const m = mount(); m.scene('desert');
  const audio = m.music[0]; audio.currentTime = 17;
  m.setting('musicVolume', 25);
  assert.equal(audio.volume, .25);
  m.setting('sfxVolume', 0);
  assert.equal(audio.paused, false);
  m.setting('mute', true);
  assert.equal(audio.paused, true);
  m.setting('mute', false);
  assert.equal(audio.paused, false);
  assert.equal(audio.currentTime, 17);
  m.setting('musicVolume', 0);
  assert.equal(audio.paused, true);
  m.setting('musicVolume', 60);
  assert.equal(audio.volume, .6);
  m.c.document.hidden = true; m.events.visibilitychange();
  assert.equal(audio.paused, false);
  m.events.pagehide();
  assert.equal(audio.paused, true);
  m.events.pageshow();
  assert.equal(audio.paused, false);
});

test('blocked autoplay retries only after real interaction and always uses the latest scene', async () => {
  const m = mount(true); m.scene('desert');
  await Promise.resolve();
  assert.equal(m.music[0].paused, true);
  m.allow(); m.events.pointerdown({ isTrusted: false });
  assert.equal(m.music[0].paused, true);
  m.events.keydown({ isTrusted: true });
  assert.equal(m.music[0].paused, false);
  m.scene('Icefield'); m.events.pointerdown({ isTrusted: true });
  assert.equal(m.music[0].paused, true);
  m.c.window.Audio = function () { throw new Error('No output device'); };
  assert.doesNotThrow(() => m.scene('desert'));
});

test('loading blocks scene snapshots, gestures and settings until the game is revealed', () => {
  const m = mount(false, false); m.scene('desert');
  m.events.keydown({ isTrusted: true });
  m.setting('musicVolume', 25);
  assert.equal(m.music.length, 0);
  m.c.UISound.setSceneReady(true);
  const audio = m.music[0];
  assert.equal(audio.paused, false);
  assert.equal(audio.volume, .25);
  audio.currentTime = 12;
  m.c.UISound.setSceneReady(false);
  assert.equal(audio.paused, true);
  m.c.UISound.setSceneReady(true);
  assert.equal(audio.currentTime, 12);
  assert.equal(audio.paused, false);
});

test('settings, gestures, same-map ticks and loading toggles cannot bypass the ten-second gap', () => {
  const m = mount(); m.scene('desert'); const audio = m.music[0];
  m.finish(audio); m.advance(5000);
  m.scene('desert'); m.setting('musicVolume', 75);
  m.setting('mute', true); m.setting('mute', false);
  m.events.keydown({ isTrusted: true }); m.events.pageshow();
  m.c.UISound.setSceneReady(false); m.c.UISound.setSceneReady(true);
  assert.equal(audio.paused, true);
  assert.equal(audio.starts, 1);
  m.advance(4999); assert.equal(audio.paused, true);
  m.advance(1); assert.equal(audio.paused, false);
  assert.equal(audio.src, track2);
  assert.equal(audio.starts, 2);
});

test('leaving during the gap cancels its timer and a stale callback cannot start the new scene', () => {
  const m = mount(); m.scene('desert'); const old = m.music[0];
  m.finish(old); const late = m.pending()[0].fn; m.advance(5000);
  m.scene('Icefield'); assert.equal(m.pending().length, 0);
  m.scene('desert'); const current = m.music[1];
  late(); m.advance(5000);
  assert.equal(old.paused, true);
  assert.equal(current.src, track);
  assert.equal(current.starts, 1);
});

test('startup audio readiness is enabled only after the actual loading veil is hidden', () => {
  const src = read('js/main.js'), log = [], elements = { topbar: { inert: true }, 'game-layout': { inert: true } };
  const c = {
    UISound: { setSceneReady: ready => log.push('audio:' + ready) },
    document: { getElementById: id => elements[id] },
    showLoadingScreen: () => log.push('show'), hideLoadingScreen: () => log.push('hide'),
    WorkerBridge: { on() {}, releaseStartupHold: () => log.push('release') },
    MSG_OUT: { BOOTED: 'booted' }, requestAnimationFrame() {}
  };
  vm.createContext(c);
  vm.runInContext(src.slice(src.indexOf('function revealGame()'), src.indexOf('function enterGame(')), c);
  c.waitForStartupUi(); assert.deepEqual(log, ['audio:false', 'show']);
  c.revealGame(); assert.deepEqual(log, ['audio:false', 'show', 'hide', 'release', 'audio:true']);
  assert.equal(elements.topbar.inert, false);
});

test('authoritative full and tick views update audio even when tower state does not change', () => {
  const src = read('js/ui.js');
  const fn = src.slice(src.indexOf('function applyUiBossFightView(view)'), src.indexOf('function skillLoadoutButtonAttributes'));
  const scenes = [];
  const c = { UISound: { setScene: view => scenes.push(view.zone) }, UI_WORKER_STATE: { view: { towerActive: false } } };
  vm.createContext(c); vm.runInContext(fn, c);
  c.applyUiBossFightView({ zone: 'desert', towerActive: false });
  c.applyUiBossFightView({ zone: 'Icefield', towerActive: false });
  assert.deepEqual(scenes, ['desert', 'Icefield']);
  assert.match(src, /if \(snapshot\.view\) applyUiBossFightView\(snapshot\.view\)/);
  assert.match(src, /if \(msg\.view\) applyUiBossFightView\(msg\.view\)/);
});
