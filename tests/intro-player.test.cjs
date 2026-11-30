const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

/* ---------- 最小假 DOM：只實作播放器用到的部分 ---------- */
function makeEnv(opts) {
  opts = opts || {};
  const timers = [];
  const anims = [];
  const docListeners = {};
  const winListeners = {};
  function el(tag) {
    const e = {
      tag, className: '', style: {}, children: [], parentNode: null, attrs: {}, listeners: {}, textContent: '',
      appendChild(c) { c.parentNode = e; e.children.push(c); return c; },
      removeChild(c) { e.children = e.children.filter((x) => x !== c); c.parentNode = null; return c; },
      setAttribute(k, v) { e.attrs[k] = v; },
      addEventListener(t, fn) { (e.listeners[t] = e.listeners[t] || []).push(fn); },
      removeEventListener(t, fn) { e.listeners[t] = (e.listeners[t] || []).filter((listener) => listener !== fn); },
      focus() {},
      setPointerCapture(id) { e.capturedPointer = id; },
      animate(frames, timing) {
        const a = {
          el: e, frames, timing, currentTime: 0, state: 'running', onfinish: null,
          pause() { a.state = 'paused'; }, play() { a.state = 'running'; }, cancel() { a.state = 'cancelled'; }
        };
        anims.push(a);
        return a;
      }
    };
    if (tag === 'video') {
      Object.assign(e, {
        currentTime: 0, paused: true,
        play() { e.paused = false; return opts.videoPlay ? opts.videoPlay() : Promise.resolve(); },
        pause() { e.paused = true; },
        removeAttribute(name) { delete e[name]; },
        load() { e.unloaded = true; }
      });
    }
    return e;
  }
  const body = el('body');
  const replayBtn = opts.replayButton ? el('button') : null;
  if (replayBtn) replayBtn.focus = () => { replayBtn.focused = (replayBtn.focused || 0) + 1; };
  const document = {
    body, hidden: !!opts.hidden,
    createElement: el,
    createElementNS: (ns, tag) => el(tag),
    getElementById: (id) => (id === 'btn-replay-intro' ? replayBtn : null),
    addEventListener(t, fn) { (docListeners[t] = docListeners[t] || []).push(fn); },
    removeEventListener(t, fn) { docListeners[t] = (docListeners[t] || []).filter((x) => x !== fn); }
  };
  const store = {};
  const window = {
    localStorage: { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); } },
    addEventListener(t, fn) { (winListeners[t] = winListeners[t] || []).push(fn); },
    removeEventListener(t, fn) { winListeners[t] = (winListeners[t] || []).filter((x) => x !== fn); },
    matchMedia: () => ({ matches: !!opts.reduced })
  };
  function Element() {}
  Element.prototype.animate = function () {};
  const ctx = {
    console: { error() {}, warn() {}, log() {} },
    document, window, Element,
    ZONES: { desert: { bgm: 'audio/zones/desert-ascendant.mp3', bgm2: 'audio/zones/desert-ascendant_2.mp3' } },
    STR: (id) => '#' + id,
    setTimeout(fn, ms) { timers.push({ fn, ms, alive: true }); return timers.length; },
    clearTimeout(id) { if (id && timers[id - 1]) timers[id - 1].alive = false; }
  };
  if (opts.audio) ctx.IntroAudio = opts.audio;
  if (opts.fetch) Object.assign(ctx, { fetch: opts.fetch, AbortController });
  if (opts.soundGate) {
    ctx.UISound = { setIntroActive: (value, music) => opts.soundGate('ui', value, music) };
    ctx.Sfx = { setIntroActive: value => opts.soundGate('battle', value) };
  }
  if (opts.frames) {
    ctx.requestAnimationFrame = opts.frames.request;
    ctx.cancelAnimationFrame = opts.frames.cancel;
  }
  vm.createContext(ctx);
  vm.runInContext(read('js/intro-data.js') + '\nthis.INTRO_TIMELINES = INTRO_TIMELINES;', ctx);
  vm.runInContext(read('js/intro-motion.js'), ctx);
  vm.runInContext(read('js/intro-scene.js') + '\nthis.IntroScene = IntroScene;', ctx);
  if (opts.motion) ctx.IntroMotion = opts.motion;
  vm.runInContext(read('js/intro-player.js') + '\nthis.IntroPlayer = IntroPlayer;', ctx);
  const clock = () => anims.find((a) => a.el.className === 'intro-clock');
  const playerRoot = () => body.children.find((c) => c.className.indexOf('intro-player') === 0);
  return { ctx, P: ctx.IntroPlayer, body, anims, timers, docListeners, winListeners, clock, playerRoot, store, replayBtn };
}

const SAMPLE = {
  layers: [
    { kind: 'shape', cls: 'a', at: 0, dur: 1000, from: { scale: 1 }, to: { scale: 2 } },
    { kind: 'text', str: 48, at: 500, dur: 1500 }
  ]
};

test('網格共用一個rAF：背景暫停、seek停格、略過及中止均取消並回收', () => {
  let seq = 0, disposed = 0;
  const pending = new Map(), painted = [];
  const frames = { request(fn) { pending.set(++seq, fn); return seq; }, cancel(id) { pending.delete(id); } };
  const motion = { build() { return { render(t, force) { painted.push([t, force]); }, dispose() { disposed++; } }; } };
  const env = makeEnv({ frames, motion });
  const timeline = { layers: [{ kind: 'motion', motion: 'fall', at: 0, dur: 2000 }] };
  env.P.play(timeline, {});
  assert.equal(pending.size, 1);
  env.clock().currentTime = 750;
  const [id, fn] = pending.entries().next().value; pending.delete(id); fn();
  assert.deepStrictEqual(painted, [[750, false]], '使用WAAPI時鐘而非rAF時間');
  assert.equal(pending.size, 1);
  env.ctx.document.hidden = true; env.docListeners.visibilitychange[0]();
  assert.equal(pending.size, 0);
  env.ctx.document.hidden = false; env.docListeners.visibilitychange[0]();
  env.docListeners.visibilitychange[0]();
  assert.equal(pending.size, 1, '不重複建立循環');
  env.P.seek(1200);
  assert.equal(pending.size, 0);
  assert.deepStrictEqual(painted.at(-1), [1200, true], 'seek即刻重畫');
  env.docListeners.visibilitychange[0](); assert.equal(pending.size, 0, 'seek保持停格');
  env.P.abort(); assert.equal(disposed, 1);
  env.P.play(timeline, {}); assert.equal(pending.size, 1);
  env.P.skip(); assert.equal(pending.size, 0);
  env.P.abort(); assert.equal(disposed, 2);
  env.P.play(timeline, {}); assert.equal(pending.size, 1);
  env.anims.filter(a => a.el.className === 'intro-clock').at(-1).onfinish();
  assert.equal(pending.size, 0); assert.equal(disposed, 3);
});

/* ---------- 純函式 ---------- */
test('淡入淡出關鍵影格：offset 不倒退，淡入淡出超過持續時間時等比壓縮', () => {
  const { P } = makeEnv();
  const kf = P._internal.opacityKeyframes;
  const norm = (frames) => JSON.parse(JSON.stringify(frames.map((f) => [Math.round(f.offset * 1000) / 1000, f.opacity])));
  assert.deepStrictEqual(norm(kf({ dur: 1000, fadeIn: 200, fadeOut: 300 })), [[0, 0], [0.2, 1], [0.7, 1], [1, 0]]);
  assert.deepStrictEqual(norm(kf({ dur: 1000, fadeIn: 0, fadeOut: 0 })), [[0, 1], [1, 1]], '硬切：全程不透明');
  const squeezed = norm(kf({ dur: 500, fadeIn: 500, fadeOut: 500 }));
  for (let i = 1; i < squeezed.length; i++) assert.ok(squeezed[i][0] >= squeezed[i - 1][0], 'offset 必須非遞減');
  assert.deepStrictEqual(squeezed[1], [0.5, 1]);
});

test('位移關鍵影格：省略欄位取預設值，只有 from 時停在原地', () => {
  const { P } = makeEnv();
  assert.equal(P._internal.transformOf({ x: 3, scale: 1.2 }), 'translate(3vw, 0vh) scale(1.2, 1.2) rotate(0deg)');
  assert.equal(P._internal.transformOf({ sx: 0.1 }), 'translate(0vw, 0vh) scale(0.1, 1) rotate(0deg)', 'sx／sy 分軸縮放');
  assert.equal(P._internal.motionKeyframes({}), null, '沒有 from/to 就不建位移動畫');
  const m = P._internal.motionKeyframes({ from: { y: 2 } });
  assert.equal(m[0].transform, m[1].transform);
});

test('時間軸檢查：資料錯誤寧可不播', () => {
  const { P } = makeEnv();
  const v = P._internal.validateTimeline;
  assert.deepStrictEqual(Array.from(v(SAMPLE)), []);
  assert.ok(v({ layers: [] }).length > 0);
  assert.ok(v({ layers: [{ kind: 'video', at: 0, dur: 1 }] }).length > 0);
  assert.ok(v({ layers: [{ kind: 'text', at: 0, dur: 1 }] }).length > 0, 'text 沒有 String 編號');
  assert.ok(v({ layers: [{ kind: 'image', at: 0, dur: 1 }] }).length > 0, 'image 沒有 src');
  assert.ok(v({ layers: [{ kind: 'shape', at: -1, dur: 1 }] }).length > 0);
  assert.equal(P._internal.timelineDuration(SAMPLE), 2000, '總長預設取最晚結束的圖層');
});

test('所有內建時間軸都通過檢查，文字圖層的 String 編號都在表裡', () => {
  const { P, ctx } = makeEnv();
  const ids = new Set(read('config/CSV/String.csv').split(/\r?\n/).slice(1).map((l) => l.split(',')[0]));
  for (const [key, tl] of Object.entries(ctx.INTRO_TIMELINES)) {
    assert.deepStrictEqual(Array.from(P._internal.validateTimeline(tl)), [], key);
    tl.layers.filter((l) => l.kind === 'text').forEach((l) => assert.ok(ids.has(String(l.str)), key + ' 缺 String ' + l.str));
  }
  assert.ok(ids.has('2410'), '略過按鈕文字');
});

/* ---------- 播放流程 ---------- */
test('播完：總時鐘結束才收掉舞台，onDone 與 whenIdle 各呼叫一次', () => {
  const env = makeEnv();
  const done = [];
  const idle = [];
  assert.equal(env.P.play(SAMPLE, { onDone: (r) => done.push(r) }), true);
  assert.equal(env.P.isPlaying(), true);
  assert.ok(env.playerRoot(), '舞台已掛上 body');
  env.P.whenIdle((r) => idle.push(r));
  assert.deepStrictEqual(idle, [], '播放中不立即回呼');
  assert.equal(env.clock().timing.duration, 2000);
  env.clock().onfinish();
  assert.deepStrictEqual(done, ['end']);
  assert.deepStrictEqual(idle, ['end']);
  assert.equal(env.playerRoot(), undefined, '舞台已移除');
  assert.ok(env.anims.every((a) => a.state === 'cancelled'), '動畫全部取消');
  env.clock().onfinish();
  assert.deepStrictEqual(done, ['end'], '重複觸發不再回呼');
  const later = [];
  env.P.whenIdle((r) => later.push(r));
  assert.deepStrictEqual(later, ['idle'], '沒在播時立即回呼');
});

test('略過：淡出後結束；淡出期間總時鐘結束不會提早收掉；Esc 不往下傳', () => {
  const env = makeEnv();
  const done = [];
  env.P.play(SAMPLE, { onDone: (r) => done.push(r) });
  const keyFn = env.winListeners.keydown[0];
  let stopped = false, prevented = false;
  keyFn({ key: 'Escape', preventDefault() { prevented = true; }, stopPropagation() { stopped = true; } });
  assert.ok(stopped && prevented, 'Esc 不讓底下的遊戲同時開選單');
  assert.equal(env.P.state().skipping, false);
  env.P.skip();
  assert.equal(env.P.state().skipping, true);
  env.clock().onfinish();
  assert.deepStrictEqual(done, [], '淡出中不因時鐘結束而跳過淡出');
  const fade = env.anims.find((a) => a.el === env.playerRoot());
  fade.onfinish();
  assert.deepStrictEqual(done, ['skip']);
  assert.equal(env.winListeners.keydown.length, 0, '鍵盤監聽已移除');
  let other = false;
  env.P.play(SAMPLE, {});
  env.winListeners.keydown[0]({ key: 'a', preventDefault() { other = true; }, stopPropagation() { other = true; } });
  assert.equal(other, false, '其他按鍵照常傳下去');
});

test('圓形略過必須連續按住左鍵 2 秒，放開、失焦或切分頁會清除進度', () => {
  const env = makeEnv();
  const done = [];
  env.P.play(env.ctx.INTRO_REPLAY_TIMELINE, { onDone: reason => done.push(reason) });
  const root = env.playerRoot();
  const button = root.children.find(child => child.className === 'intro-skip');
  const ring = button.children[1].children[0];
  const press = (buttonCode = 0) => button.listeners.pointerdown[0]({ button: buttonCode, pointerId: 5 });
  const progress = () => env.anims.filter(anim => anim.el === ring).at(-1);
  assert.equal(root.listeners.click, undefined);
  press(2);
  assert.equal(progress(), undefined);
  button.listeners.click[0]({ preventDefault() {}, stopPropagation() {} });
  assert.deepEqual(done, []);
  press();
  assert.equal(button.capturedPointer, 5);
  assert.equal(progress().timing.duration, 2000);
  const first = progress();
  button.listeners.pointerup[0]({ pointerId: 5 });
  assert.equal(first.state, 'cancelled');
  first.onfinish();
  assert.deepEqual(done, []);
  press();
  env.winListeners.blur[0]();
  assert.equal(progress().state, 'cancelled');
  press();
  env.ctx.document.hidden = true;
  env.docListeners.visibilitychange[0]();
  assert.equal(progress().state, 'cancelled');
  env.ctx.document.hidden = false;
  env.docListeners.visibilitychange[0]();
  press();
  assert.notEqual(progress(), first);
  progress().onfinish();
  assert.deepEqual(done, ['skip']);
  assert.equal(env.P.isPlaying(), false);
  assert.equal(env.winListeners.blur.length, 0);
});

test('中止：立即收掉，不淡出', () => {
  const env = makeEnv();
  const done = [];
  env.P.play(SAMPLE, { onDone: (r) => done.push(r) });
  env.P.abort('veil');
  assert.deepStrictEqual(done, ['veil']);
  assert.equal(env.P.isPlaying(), false);
});

test('分頁隱藏：所有動畫暫停、保險計時器停掉；回來後繼續', () => {
  const env = makeEnv({ hidden: true });
  env.P.play(SAMPLE, {});
  assert.ok(env.anims.every((a) => a.state === 'paused'), '隱藏狀態下載入就先暫停');
  assert.ok(env.timers.every((t) => !t.alive), '隱藏時不計保險時間');
  env.ctx.document.hidden = false;
  env.docListeners.visibilitychange.forEach((fn) => fn());
  assert.ok(env.anims.every((a) => a.state === 'running'));
  assert.ok(env.timers.some((t) => t.alive), '回來後重新計保險時間');
});

test('減少動態偏好：只建淡入淡出，不建位移動畫', () => {
  const env = makeEnv({ reduced: true });
  env.P.play(SAMPLE, {});
  assert.ok(env.anims.every((a) => !a.frames.some((f) => 'transform' in f)));
  assert.equal(env.P.state().reduced, true);
});

test('保險：可見狀態下超過預定長度仍未結束就強制收掉', () => {
  const env = makeEnv();
  const done = [];
  env.P.play(SAMPLE, { onDone: (r) => done.push(r) });
  const fs_ = env.timers.filter((t) => t.alive);
  assert.equal(fs_.length, 1);
  assert.ok(fs_[0].ms > 2000);
  fs_[0].fn();
  assert.deepStrictEqual(done, ['failsafe']);
});

/* ---------- 停格等載入（標題開場） ---------- */
const HOLDING = {
  holdAt: 1000,
  layers: [{ kind: 'shape', at: 0, dur: 1500, fadeOut: 500 }]
};
const holdClock = (env) => env.anims.find((a) => a.el.className === 'intro-clock' && a.timing.duration === 1000);

test('停格：載入沒好就停在停格點，所有動畫暫停、顯示圓點、不計保險時間；放行後播完', () => {
  const env = makeEnv();
  const done = [];
  env.P.play(HOLDING, { hold: true, onDone: (r) => done.push(r) });
  assert.ok(env.playerRoot().children.some((c) => c.className === 'intro-hold-dots'), '有載入圓點');
  holdClock(env).onfinish();
  assert.equal(env.P.state().holding, true);
  assert.match(env.playerRoot().className, /is-holding/);
  assert.ok(env.anims.every((a) => a.state === 'paused'), '停住');
  assert.ok(env.timers.filter((t) => t.alive).length === 1, '只剩停格上限計時（保險時間不計）');
  env.ctx.document.hidden = false;
  env.docListeners.visibilitychange.forEach((fn) => fn());
  assert.ok(env.anims.every((a) => a.state === 'paused'), '切回分頁也繼續停著');
  env.P.release();
  assert.equal(env.P.state().holding, false);
  assert.doesNotMatch(env.playerRoot().className, /is-holding/);
  assert.ok(env.anims.every((a) => a.state === 'running'), '放行後接著播');
  env.clock().onfinish();
  assert.deepStrictEqual(done, ['end']);
});

test('停格：停格點之前就放行的話不停，直接播完', () => {
  const env = makeEnv();
  env.P.play(HOLDING, { hold: true });
  env.P.release();
  holdClock(env).onfinish();
  assert.equal(env.P.state().holding, false);
  assert.ok(env.anims.every((a) => a.state === 'running'));
});

test('停格：超過上限自動放行；GM 預覽（沒有 hold）不停格；停格中仍可略過', () => {
  const env = makeEnv();
  env.P.play(HOLDING, { hold: true });
  holdClock(env).onfinish();
  const cap = env.timers.find((t) => t.alive);
  assert.equal(cap.ms, 20000, '與開機等待逾時同長');
  cap.fn();
  assert.equal(env.P.state().holding, false);
  assert.equal(env.P.state().released, true);

  const gm = makeEnv();
  gm.P.play(HOLDING, {});
  assert.equal(holdClock(gm), undefined, '沒有停格時鐘');
  assert.ok(!gm.playerRoot().children.some((c) => c.className === 'intro-hold-dots'), '不顯示圓點');

  const sk = makeEnv();
  const done = [];
  sk.P.play(HOLDING, { hold: true, onDone: (r) => done.push(r) });
  holdClock(sk).onfinish();
  sk.P.skip();
  sk.anims.find((a) => a.el === sk.playerRoot()).onfinish();
  assert.deepStrictEqual(done, ['skip']);
  assert.ok(sk.timers.every((t) => !t.alive || t.ms !== 20000), '收掉時清掉停格上限計時');
});

test('有停格點的時間軸：停住那一格的圖層都已完全淡入、停格後才開始淡出', () => {
  const { ctx } = makeEnv();
  const withHold = Object.entries(ctx.INTRO_TIMELINES).filter(([, tl]) => tl.holdAt);
  assert.ok(withHold.length >= 2, 'title 與 prologue 都有停格點');
  for (const [key, tl] of withHold) {
    assert.ok(tl.holdAt > 0 && tl.holdAt < tl.duration, key);
    // 停格點時還在畫面上的圖層（較早結束的鏡頭不受限）
    for (const l of tl.layers.filter((x) => x.at + x.dur > tl.holdAt)) {
      const name = key + ' ' + (l.cls || l.str);
      const fadeOutStart = l.at + l.dur - (l.fadeOut === undefined ? 400 : l.fadeOut);
      assert.ok(l.at + (l.fadeIn === undefined ? 400 : l.fadeIn) <= tl.holdAt, '停格前已完全淡入：' + name);
      assert.ok(fadeOutStart >= tl.holdAt, '停格後才開始淡出：' + name);
    }
  }
  assert.ok(ctx.INTRO_TIMELINES.title.duration <= 3000, '標題開場載入很快時總長不超過 3 秒');
});

test('序章：四幕30秒、使用正式繪景與聲景', () => {
  const env = makeEnv();
  const tl = env.ctx.INTRO_TIMELINES.prologue;
  assert.ok(tl, '有 prologue');
  assert.equal(tl.duration, 30000);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(tl.scenes.map(s => [s.id, s.at, s.dur]))), [
    ['heaven_collapse', 0, 6000], ['angel_fall', 6000, 7000],
    ['desolate_human_world', 13000, 8000], ['rise_and_quest', 21000, 9000]
  ]);
  assert.ok(tl.skippable !== false, '可略過');
  for (const l of tl.layers.filter((x) => x.kind === 'image')) {
    assert.ok(fs.existsSync(path.join(root, l.src.split('?')[0])), '圖檔存在：' + l.src);
  }
  assert.equal(tl.layers.filter(l => l.kind === 'image').length, 5);
  assert.deepStrictEqual(Array.from(tl.layers.filter(l => l.kind === 'text'), l => l.str), [2414, 2415, 2416, 2417], 'v2四句旁白字幕共用String');
  assert.equal(tl.audio.narration, undefined, '依使用者續修沒有語音／人聲');
  assert.deepStrictEqual(Array.from(tl.layers.filter(l => l.kind === 'motion'), l => l.motion), ['heaven', 'fall', 'wasteland', 'awakening', 'rising', 'standing']);
  assert.equal(tl.holdAt, 29000, '完整迎敵畫面等UI');
  assert.equal(tl.revealDuration, 1000, '最後1秒淡入真正HUD');
  for (const url of Object.values(tl.audio).filter(v => typeof v === 'string')) assert.ok(fs.existsSync(path.join(root, url.split('?')[0])), url);
  for (const l of tl.layers.filter(l => l.kind === 'motion' && l.src)) assert.ok(fs.existsSync(path.join(root, l.src.split('?')[0])), l.src);
  assert.match(read('css/intro.css'), /\.intro-image-cinema\s*\{\s*object-fit: contain;/, '完整羽翼適配直式畫面');
});

test('序章整層收尾與聲音：暫停／seek／恢復／略過／中止都清理，標題不載聲景', () => {
  const calls = [];
  let soundClock;
  const audio = { create(config, clock) { soundClock = clock; calls.push('create'); return {
    start() { calls.push('start'); }, pause() { calls.push('pause'); }, dispose() { calls.push('dispose'); }
  }; } };
  const env = makeEnv({ audio });
  env.P.play(env.ctx.INTRO_TIMELINES.prologue, { id: 'prologue' });
  assert.deepStrictEqual(calls, ['create', 'start']);
  const rootFade = env.anims.find(a => a.el.className === 'intro-stage');
  assert.equal(rootFade.timing.delay, 29000); assert.equal(rootFade.timing.duration, 1000);
  assert.equal(rootFade.timing.fill, 'both', '收尾合成層從開場就準備，不在交接幀才掛入');
  assert.ok(!env.anims.some(a => a.el === env.playerRoot()), '時鐘與控制的祖先不參與收尾淡出');
  env.clock().currentTime = 17000; assert.equal(soundClock(), 17000);
  env.ctx.document.hidden = true; env.docListeners.visibilitychange[0]();
  env.ctx.document.hidden = false; env.docListeners.visibilitychange[0]();
  assert.deepStrictEqual(calls.slice(-2), ['pause', 'start']);
  env.P.seek(22000); assert.equal(calls.at(-1), 'pause');
  env.docListeners.visibilitychange[0](); assert.equal(calls.at(-1), 'pause', 'seek不自動復播');
  env.P.skip(); assert.equal(calls.at(-1), 'pause');
  env.P.abort(); assert.equal(calls.at(-1), 'dispose');
  calls.length = 0;
  env.P.play(env.ctx.INTRO_TIMELINES.title, {}); assert.deepStrictEqual(calls, []);
});

test('收掉 Loading 時會中止正在手動播放的序章', () => {
  const html = read('index.html');
  assert.match(html, /IntroPlayer\.isPlaying\(\)\) IntroPlayer\.abort\('veil'\)/, 'hideLoadingScreen 收掉動畫');
  const iData = html.indexOf('js/intro-data.js'), iPlayer = html.indexOf('js/intro-player.js'), iBridge = html.indexOf('js/bridge.js');
  assert.ok(iData > 0 && iData < iPlayer && iPlayer < iBridge, '資料 → 播放器 → bridge 的載入順序');
  assert.match(html, /css\/intro\.css\?v=/);
});

/* ---------- 手動重播 ---------- */
test('重播按鈕播放前五鏡，播完回到按鈕且可再從頭播放', () => {
  const env = makeEnv({ replayButton: true });
  const click = env.replayBtn.listeners.click[0];
  let stopped = false;
  click({ stopPropagation() { stopped = true; } });
  assert.ok(stopped, '點擊不冒泡');
  const video = env.playerRoot().children[0].children[0];
  assert.equal(video.tag, 'video');
  assert.equal(video.src.split('?')[0], 'opening_animation/opening_cinematic_full.mp4');
  assert.ok(fs.existsSync(path.join(root, video.src.split('?')[0])));
  assert.ok(video.playsInline);
  assert.equal(video.paused, false);
  assert.equal(env.P.state().duration, 93500);
  assert.equal(env.clock(), undefined, '影片以媒體時間為準');
  assert.ok(!env.playerRoot().children.some((c) => c.className === 'intro-hold-dots'), '重播不停格');
  assert.equal(env.P.replay(), false, '播放中再點無效');
  video.listeners.ended[0]();
  assert.equal(env.P.isPlaying(), false);
  assert.equal(env.playerRoot(), undefined);
  assert.ok(video.unloaded, '釋放影片');
  assert.equal(env.replayBtn.focused, 1, '焦點回到按鈕');
  assert.deepStrictEqual(Object.keys(env.store), [], '不寫看過紀錄');
  click({});
  assert.equal(env.P.state().time, 0);
  assert.notEqual(env.playerRoot().children[0].children[0], video);
  env.P.abort();
});

test('正式影片按媒體時間淡入旁白，每次播放重新讀取文字檔', async () => {
  const filename = 'opening_animation/旁白.md';
  assert.ok(fs.existsSync(path.join(root, filename)));
  const firstLine = '序章旁白測試';
  const original = [
    '| 鏡號 | 開始 | 結束 | 淡入（毫秒） | 淡出（毫秒） | 旁白 |',
    '| --- | --- | --- | --- | --- | --- |',
    '| 1 | 00:00:04.280 | 00:00:09.560 | 580 | 680 | ' + firstLine + ' |',
    '| 2 | 00:00:17.180 | 00:00:20.470 | 560 | 490 | 第二句 |'
  ].join('\n');
  const requests = [];
  let markdown = original;
  const env = makeEnv({ fetch: async (url, options) => {
    requests.push({ url, options });
    return { ok: true, text: async () => markdown };
  } });
  const ready = () => new Promise(resolve => setImmediate(resolve));
  const captions = () => env.playerRoot().children[0].children[1];
  assert.ok(env.P.replay());
  await ready();
  assert.equal(captions().hidden, true);
  env.P.seek(4570);
  assert.equal(captions().hidden, false);
  assert.equal(captions().style.opacity, '0.5');
  assert.equal(captions().attrs['data-shot'], '1');
  assert.equal(captions().children[0].textContent, firstLine);
  env.P.seek(20000);
  assert.ok(+captions().style.opacity < 1, '淡出依影片時間');
  env.P.seek(50700);
  assert.equal(captions().hidden, true);
  env.P.abort();
  assert.equal(requests[0].options.signal.aborted, true);
  markdown = original.replace(firstLine, '<b>新旁白</b>');
  assert.ok(env.P.replay());
  await ready();
  env.P.seek(6000);
  assert.equal(captions().children[0].textContent, '<b>新旁白</b>', '只呈現純文字');
  assert.deepStrictEqual(requests.map(r => [r.url, r.options.cache]),
    [[filename, 'no-cache'], [filename, 'no-cache']]);
  env.P.abort();
});

test('成片以荒漠第一首配樂及獨立音效跟隨影片，離場才恢復遊戲音訊', () => {
  const calls = [];
  let audioConfig, audioClock;
  const handoff = { track: 'audio/zones/desert-ascendant.mp3', audio: {} };
  const audio = { create(config, clock) {
    audioConfig = config; audioClock = clock;
    return { prepare() { calls.push('intro prepare'); }, start() { calls.push('intro start'); },
      pause(keepMusic) { calls.push(keepMusic ? 'intro pause effects' : 'intro pause'); },
      updatePlayback() { calls.push(['intro update', clock()]); },
      takeSceneMusic() { calls.push('intro handoff'); return handoff; },
      dispose() { calls.push('intro dispose'); } };
  } };
  const env = makeEnv({ replayButton: true, audio, soundGate: (kind, active, music) => {
    if (kind === 'ui' && !active) assert.equal(music, handoff);
    calls.push(kind + ' ' + active);
  } });
  assert.equal(env.P.replay(), true);
  const video = env.playerRoot().children[0].children[0];
  assert.equal(video.muted, true);
  assert.equal(audioConfig.music, env.ctx.ZONES.desert.bgm);
  assert.equal(audioConfig.sfx, 'opening_animation/opening_cinematic_full-sfx.mp3?v=1');
  assert.equal(audioConfig.musicFade.from, 88500);
  assert.equal(audioConfig.musicFade.to, 93450);
  assert.ok(fs.existsSync(path.join(root, audioConfig.sfx.split('?')[0])));
  assert.deepEqual(calls, ['ui true', 'battle true', 'intro prepare']);
  video.listeners.playing[0]();
  video.listeners.waiting[0]();
  assert.deepEqual(calls.slice(-2), ['intro start', 'intro pause']);
  video.currentTime = 109.35;
  video.listeners.timeupdate[0]();
  assert.deepEqual(calls.at(-1), ['intro update', 109350]);
  env.ctx.document.hidden = true;
  env.docListeners.visibilitychange[0]();
  assert.equal(video.paused, true);
  env.ctx.document.hidden = false;
  env.docListeners.visibilitychange[0]();
  assert.equal(video.paused, false);
  assert.equal(env.P.state().time, 109350);
  assert.equal(audioClock(), 109350);
  video.listeners.playing[0]();
  assert.equal(calls.at(-1), 'intro start');
  env.P.skip();
  assert.equal(video.paused, true);
  assert.equal(calls.at(-1), 'intro pause effects');
  env.anims.find(a => a.el === env.playerRoot()).onfinish();
  assert.deepEqual(calls.slice(-4), ['intro handoff', 'intro dispose', 'ui false', 'battle false']);
  assert.equal(env.P.isPlaying(), false);
  assert.equal(env.replayBtn.focused, 1);
});

test('成片載入失敗時釋放播放器，能重新點擊重播', () => {
  const gates = [];
  const env = makeEnv({ replayButton: true, soundGate: (kind, active) => gates.push([kind, active]) });
  env.P.replay();
  const video = env.playerRoot().children[0].children[0];
  video.listeners.error[0]();
  assert.equal(env.playerRoot(), undefined);
  assert.ok(video.unloaded);
  assert.equal(env.replayBtn.focused, 1);
  assert.deepEqual(gates, [['ui', true], ['battle', true], ['ui', false], ['battle', false]]);
  assert.equal(env.P.replay(), true);
  env.P.abort();
});

test('瀏覽器拒絕成片播放時回到重播按鈕', async () => {
  const env = makeEnv({ replayButton: true, videoPlay: () => Promise.reject(new Error('playback denied')) });
  env.P.replay();
  const reason = await new Promise(resolve => env.P.whenIdle(resolve));
  assert.equal(reason, 'error');
  assert.equal(env.playerRoot(), undefined);
  assert.equal(env.replayBtn.focused, 1);
});

test('重播按鈕在設定「說明」頁、文字走 String 表', () => {
  const html = read('index.html');
  const pane = /<section id="settings-pane-help"[\s\S]*?<\/section>/.exec(html)[0];
  assert.match(pane, /<button type="button" id="btn-replay-intro"[^>]*data-str="2413"/);
  const ids = new Set(read('config/CSV/String.csv').split(/\r?\n/).slice(1).map((l) => l.split(',')[0]));
  assert.ok(ids.has('2413'));
});
