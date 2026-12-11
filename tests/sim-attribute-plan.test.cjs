/* 屬性投點（使用者 2026-12-11，r.attributePlan）：
     「生存不夠補生存，夠的話就補傷害，特殊屬性例如經驗值或是寶石鑲嵌率這種，在初期屬性點數較少的情況下效果很低
       不建議投放，但是中後期開始也納入選擇，至少應該在2轉或3轉後再納入」 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const vm = require('vm');
const { createPolicy } = require(path.join(__dirname, '..', 'scripts/sim/policy.js'));

const CFG = { panel: 'panels.attrPlan', batchFrac: 1,
  danger: { deaths: 'panels.battle.lootStats.sources.field.deaths', windowMin: 60, maxDeaths: 3 },
  special: { keys: ['gemEff', 'xpBonus'], fromReinc: 2, share: 0.2 } };
const pol = () => createPolicy({ name: 't', decideEveryGameSec: 1, needPanels: [], lists: {},
  rules: [{ id: 'attr', cmd: 'player.adjustAttribute', attributePlan: CFG }] });

const KEYS = {
  hpPct: { room: -1, dOff: 0, dEhp: 0.10 },
  vit: { room: -1, dOff: 0, dEhp: 0.04 },
  critRate: { room: 30, dOff: 0.21, dEhp: 0 },
  int: { room: -1, dOff: 0.08, dEhp: 0 },
  gemEff: { room: -1, dOff: 0, dEhp: 0 },
  xpBonus: { room: -1, dOff: 0, dEhp: 0 }
};
function st(o) {
  return { gameTimeSec: o.t || 100, view: {}, panels: {
    attrPlan: { available: o.available, budget: o.budget || o.available, allocated: o.allocated || {}, reinc: o.reinc || 0, keys: o.keys || KEYS },
    battle: { lootStats: { sources: { field: { deaths: o.deaths || 0 } } } }
  } };
}
const cmds = (p, s) => p.decide(s).map((c) => c.args.key + '+' + c.args.delta);

test('掛得住：可用點數全投給輸出增幅最高的；到上限就接著投下一名', () => {
  assert.deepEqual(cmds(pol(), st({ available: 20 })), ['critRate+20']);
  assert.deepEqual(cmds(pol(), st({ available: 100 })), ['critRate+30', 'int+70'], '暴擊率只剩 30 點空間，其餘給智力');
});

test('掛不住（最近 60 分鐘死 3 次以上）：改投生存增幅最高的', () => {
  const p = pol();
  p.decide(st({ available: 100, deaths: 0, t: 100 }));
  assert.deepEqual(cmds(p, st({ available: 100, deaths: 5, t: 200 })), ['hpPct+100']);
});

test('特殊屬性：2 轉以前不投；2 轉起掛得住時先補到總點數 20%，依清單順序', () => {
  assert.deepEqual(cmds(pol(), st({ available: 100, budget: 1000, reinc: 1 })), ['critRate+30', 'int+70'], '1 轉：不碰特殊屬性');
  assert.deepEqual(cmds(pol(), st({ available: 100, budget: 1000, reinc: 2 })), ['gemEff+100'], '總點數 1000 的 20%＝200，這一輪的 100 點全給鑲嵌率');
  assert.deepEqual(cmds(pol(), st({ available: 500, budget: 1000, reinc: 2, allocated: { gemEff: 150 } })), ['gemEff+50', 'critRate+30', 'int+420'], '補到 200 點為止，剩下的同一輪投傷害');
  assert.deepEqual(cmds(pol(), st({ available: 100, budget: 1000, reinc: 3, allocated: { gemEff: 120, xpBonus: 80 } })), ['critRate+30', 'int+70'], '已滿 20%：回到傷害');
  const capped = Object.assign({}, KEYS, { gemEff: { room: 10, dOff: 0, dEhp: 0 } });
  assert.deepEqual(cmds(pol(), st({ available: 300, budget: 1000, reinc: 2, keys: capped })), ['gemEff+10', 'xpBonus+190', 'critRate+30', 'int+70'], '鑲嵌率到上限換經驗，補滿 20% 後剩下投傷害');
  const full = Object.assign({}, KEYS, { gemEff: { room: 0, dOff: 0, dEhp: 0 } });
  assert.deepEqual(cmds(pol(), st({ available: 300, budget: 1000, reinc: 2, keys: full })), ['xpBonus+200', 'critRate+30', 'int+70'], '鑲嵌率到上限：換下一項');
});

test('特殊屬性：掛不住時先顧生存，不投特殊屬性', () => {
  const p = pol();
  p.decide(st({ available: 100, budget: 1000, reinc: 3, deaths: 0, t: 100 }));
  assert.deepEqual(cmds(p, st({ available: 100, budget: 1000, reinc: 3, deaths: 9, t: 200 })), ['hpPct+100']);
});

test('沒有可投點數、或全部增幅為 0 時不送指令', () => {
  assert.deepEqual(cmds(pol(), st({ available: 0 })), []);
  const zero = { hpPct: { room: -1, dOff: 0, dEhp: 0 } };
  assert.deepEqual(cmds(pol(), st({ available: 50, keys: zero })), []);
});

test('九份策略都接上（含照存檔擬的兩份手動策略）：attr-alloc 規則、needPanels 有 attrPlan、評估清單不含無用屬性', () => {
  const fs = require('fs');
  for (const f of ['default', 'light', 'moderate', 'heavy', 'lategame', 'extreme', 'extreme.roi', 'manual', 'manual.casual']) {
    const p = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'scripts/sim/policy.' + f + '.json'), 'utf8'));
    const r = p.rules.find((x) => x.id === 'attr-alloc');
    assert.ok(r && r.cmd === 'player.adjustAttribute', f);
    assert.equal(r.attributePlan.special.fromReinc, 2, f);
    assert.ok(p.needPanels.includes('attrPlan'), f);
    const keys = p.panelParams.attrPlan.keys;
    for (const bad of ['normalDmg', 'normalDmgRed', 'tenacity', 'dmgVsLight', 'resDark']) assert.ok(!keys.includes(bad), f + ' 不該評估 ' + bad);
  }
});

test('遊戲實跑：面板試算不改動投點，送出的指令遊戲接受且點數確實扣掉', () => {
  const { createEngine } = require(path.join(__dirname, '..', 'scripts/sim/engine.js'));
  const e = createEngine({ seed: 3 });
  e.boot(null);
  e.stepSeconds(20);
  vm.runInContext('G.player.level = 200; markStatsDirty();', e.ctx);
  e.stepSeconds(3);
  const keys = ['hpPct', 'vit', 'critRate', 'int', 'gemEff'];
  const P = JSON.parse(JSON.stringify(e.panel('attrPlan', { keys, probe: 20 })));
  assert.equal(P.available, 200, '0轉200級包含首級的屬性點');
  assert.deepEqual(JSON.parse(JSON.stringify(vm.runInContext('G.player.attributeAllocations || {}', e.ctx))), {}, '試算後沒有留下投點');
  assert.ok(P.keys.critRate.dOff > 0 && P.keys.hpPct.dEhp > 0, JSON.stringify(P.keys));
  const out = pol().decide({ gameTimeSec: e.gameTimeSec(), view: {}, panels: { attrPlan: P, battle: { lootStats: { sources: { field: { deaths: 0 } } } } } });
  assert.equal(out.length, 1);
  const r = e.cmd(out[0].name, out[0].args);
  assert.ok(r && r.ok, JSON.stringify(r));
  const P2 = JSON.parse(JSON.stringify(e.panel('attrPlan', { keys, probe: 20 })));
  assert.equal(P2.available, P.available - out[0].args.delta);
  assert.equal(P2.available, 0, '策略將可用點數一次全投');
  assert.equal(P2.allocated[out[0].args.key], out[0].args.delta);
});
