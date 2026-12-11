'use strict';
if (typeof STR !== 'function') { var STR = function (id) { return '[#' + id + ']'; }; } // STR 安全網：單檔載入時的備援，真正的實作在 js/strings.js
/* 神鑄。素材入槽時移出庫存；執行時才依功能扣除材料。 */
function forgeMigrateState(data, scanSeen) {
  var f = data.forge;
  if (f && f.version === 2) {
    if (f.unlocked === undefined) f.unlocked = !!f.unlockNotified;
    if (!DIVINE_FORGE_MODES[f.operation]) f.operation = 'ancient';
    var turn = Number(data.player.reincarnations) || 0;
    // 已放入素材或開始作業的舊配方留在原模式，直到玩家取回或換頁。
    if (turn < divineForgeUnlock(f.operation) && !f.crafting && !(f.slots || []).some(Boolean) &&
        (f.unlocked || progressReached(data.player.level, turn, FORGE_UNLOCK_LEVEL, FORGE_UNLOCK_REINCARNATION))) {
      var availableMode = Object.keys(DIVINE_FORGE_MODES).find(function (mode) { return turn >= divineForgeUnlock(mode); });
      if (availableMode) {
        f.operation = availableMode;
        f.stones = f.stonePreference = 0;
        f.result = null;
      }
    }
    if ([6, 7, 10].indexOf(f.quality) < 0) f.quality = 6;
    if (!Number.isInteger(f.stonePreference) || f.stonePreference < 0) f.stonePreference = Math.max(0, Math.floor(Number(f.stones) || 0));
    f.auto = f.operation === 'equip' && f.auto === true;
    if (scanSeen) {
      var seen = Math.max(Number.isInteger(f.seenRarity) ? f.seenRarity : 6, forgeScanSeenRarity(data));
      if (seen > 6) f.seenRarity = seen; // 預設 6 不寫入；補回漏記品質且不降低歷史紀錄。
    }
    return f;
  }
  // 舊製作尚未扣款，取消並完整退回素材，包括滿背包。
  ((f && f.slots) || []).forEach(function (it) {
    if (!it) return;
    if (it.kind === 'gem') {
      var gems = data.player.gems || (data.player.gems = {});
      var byLv = gems[it.type] || (gems[it.type] = {});
      byLv[it.level] = (Number(byLv[it.level]) || 0) + 1;
    } else (data.inventory || (data.inventory = [])).push(it);
  });
  data.forge = { version: 2, operation: 'ancient', slots: [null, null, null, null, null, null],
    stones: 0, stonePreference: 0, quality: 6, auto: false, result: null, log: [], unlocked: !!(f && (f.unlocked || f.unlockNotified)),
    unlockNotified: !!(f && f.unlockNotified) };
  if (scanSeen) {
    var seen0 = Math.max(f && Number.isInteger(f.seenRarity) ? f.seenRarity : 6, forgeScanSeenRarity(data));
    if (seen0 > 6) data.forge.seenRarity = seen0;
  }
  return data.forge;
}
/* 裝備品質分頁解鎖：記下玩家擁有過的最高裝備品質（創世／混沌第一次入手才開放對應分頁）。
   每次讀檔補掃現有裝備，修復早期GM／直接入爐未記錄的品質；一般面板查詢不補掃。 */
function forgeScanSeenRarity(data) {
  var best = 6;
  function note(it) { if (it && it.kind !== 'gem') best = Math.max(best, divineForgeBaseRarity(it.rarity)); }
  (data.inventory || []).forEach(note);
  Object.keys(data.equipment || {}).forEach(function (slot) { note(data.equipment[slot]); });
  Object.keys(data.equipmentSets || {}).forEach(function (key) {
    var set = data.equipmentSets[key];
    Object.keys(set || {}).forEach(function (slot) { note(set[slot]); });
  });
  ((data.forge && data.forge.slots) || []).forEach(note);
  ((data.factory && data.factory.conveyor) || []).forEach(note);
  ((data.factory && data.factory.synthBuffer) || []).forEach(note);
  var nf = data.newForge;
  ((nf && nf.queue) || []).forEach(note);
  ((nf && nf.furnaces) || []).forEach(function (fu) {
    ((fu && fu.queue) || []).forEach(note);
    ((fu && fu.belt) || []).forEach(note);
  });
  return best;
}
function forgeNoteRarity(it) {
  if (!it || it.kind === 'gem' || !G || !G.forge) return;
  var base = divineForgeBaseRarity(it.rarity);
  if (base <= (G.forge.seenRarity || 6)) return; // 大批開箱／入爐不為已見品質反覆整理神鑄狀態。
  var f = forgeState();
  if (base > (f.seenRarity || 6)) { f.seenRarity = base; UI.dirty.forge = true; }
}
function forgeState() { return forgeMigrateState(G); }
function forgeUnlocked() {
  if (!G || !G.player) return false;
  var f = forgeState();
  if (progressReached(G.player.level, reincarnationCount(), FORGE_UNLOCK_LEVEL, FORGE_UNLOCK_REINCARNATION)) f.unlocked = true;
  return !!f.unlocked;
}
function forgeOperationUnlocked(mode) {
  return !!DIVINE_FORGE_MODES[mode] && forgeUnlocked() && progressReached(G.player.level, reincarnationCount(), 1, divineForgeUnlock(mode));
}
function forgeLog(msg, cls) {
  var f = forgeState();
  f.log.unshift({ msg: msg, cls: cls || '' });
  f.log.length = Math.min(f.log.length, 10);
  UI.dirty.forge = true;
}
function forgeMode() { return forgeState().operation; }
function forgeItemCount() { return forgeState().slots.filter(Boolean).length; }
function forgeRarity() {
  var first = forgeState().slots.filter(Boolean)[0];
  return first && first.kind !== 'gem' ? first.rarity : null;
}
function forgeSetOperation(mode) {
  if (forgeState().crafting) return STR(2209);
  if (!forgeOperationUnlocked(mode)) return STR(2160, divineForgeUnlock(mode));
  forgeUnloadAll();
  forgeState().auto = false;
  forgeState().operation = mode;
  forgeState().result = null;
  delete forgeState().enchantTargets;
  forgeCapRecipeStones(forgeRateInfo());
  UI.dirty.forge = true;
  return null;
}
function forgeRateInfo() {
  var f = forgeState();
  // 空法陣仍可依所選品質預設石頭數，不需先放入裝備。
  var view = f.operation === 'equip' && !forgeItemCount()
    ? Object.assign({}, f, { slots: [{ rarity: f.quality }] }) : f;
  return divineForgeRateInfo(view, divineForgeMaterialOwned(f.operation, G.player));
}
function forgeCapRecipeStones(info) {
  if (!info) return;
  var f = forgeState();
  // 配方上限可因切換功能改變；庫存不足仍由驗證拒絕，不縮減連續鑄造的投入偏好。
  f.stones = Math.min(f.stones, info.maxStones);
  f.stonePreference = Math.min(f.stonePreference, info.maxStones);
}
function forgeDustCount() {
  var f = forgeState(), info = forgeRateInfo();
  forgeCapRecipeStones(info);
  f.stones = info ? info.stones : 0;
  return f.stones;
}
function forgeSetStones(count) {
  if (forgeState().crafting) return STR(2209);
  if (!Number.isInteger(count) || count < 0) return STR(2161);
  forgeState().stones = count;
  forgeDustCount();
  forgeState().stonePreference = forgeState().stones;
  UI.dirty.forge = true;
  return null;
}
function forgePlaceItem(id) {
  var f = forgeState();
  if (f.crafting) return STR(2209);
  if (!forgeOperationUnlocked(f.operation)) return STR(2160, divineForgeUnlock(f.operation));
  if (f.operation === 'gem') return STR(2162);
  var index = G.inventory.findIndex(function (it) { return it.id === id; });
  var equippedSlot = null, it = index >= 0 ? G.inventory[index] : null;
  // 僅單件精鑄／刻印可取目前穿戴裝備；所有資格驗證通過後才卸下。
  if (!it && (f.operation === 'ancient' || f.operation === 'imprint')) {
    for (var sk in G.equipment) {
      if (G.equipment[sk] && G.equipment[sk].id === id) { equippedSlot = sk; it = G.equipment[sk]; break; }
    }
  }
  if (!it) return STR(1243);
  if (equippedSlot !== null && G.tower && G.tower.active) return STR(164);
  if (it.locked) return STR(2163);
  if (!divineForgeItemEligible(it, f.operation)) return STR(2164);
  if (f.operation === 'equip' && forgeRarity() !== null && forgeRarity() !== it.rarity) return STR(2165, DIVINE_FORGE.equipCount);
  var slot = f.slots.indexOf(null);
  if (slot < 0 || slot >= divineForgeSlotCount(f.operation)) return STR(1247);
  if (equippedSlot !== null) {
    if (f.operation === 'ancient') f.equipmentOrigin = { itemId: it.id, setIndex: G.equipActive || 0, slot: equippedSlot };
    G.equipment[equippedSlot] = null;
    f.slots[slot] = it;
    markStatsDirty();
    UI.dirty.equip = UI.dirty.header = true;
  } else f.slots[slot] = G.inventory.splice(index, 1)[0];
  f.result = null;
  if (f.operation === 'enchant') f.enchantTargets = [];
  forgeDustCount();
  UI.dirty.forge = UI.dirty.inv = true;
  return null;
}
function forgePlaceGem(type, level) {
  var f = forgeState();
  if (f.crafting) return STR(2209);
  if (!forgeOperationUnlocked(f.operation)) return STR(2160, divineForgeUnlock(f.operation));
  if (f.operation !== 'gem' || level !== GEM_FORGE_MAX_LEVEL || !GEM_TYPES[type] || !isGemEnabled(type)) return STR(2166, GEM_FORGE_MAX_LEVEL, DIVINE_FORGE.gemPerType);
  var counts = {};
  f.slots.filter(Boolean).forEach(function (g) { counts[g.type] = (counts[g.type] || 0) + 1; });
  if ((counts[type] || 0) >= DIVINE_FORGE.gemPerType || (!counts[type] && Object.keys(counts).length >= 2)) return STR(2166, GEM_FORGE_MAX_LEVEL, DIVINE_FORGE.gemPerType);
  if (gemCount(type, level) < 1) return STR(44, gemLabel(type, level));
  var slot = f.slots.indexOf(null);
  if (slot < 0) return STR(1247);
  addGem(type, level, -1);
  f.slots[slot] = { kind: 'gem', type: type, level: level };
  f.result = null;
  forgeDustCount();
  UI.dirty.forge = true;
  return null;
}
function forgeReturnItem(it) {
  forgeNoteRarity(it);
  G.inventory.push(it);
  UI.dirty.inv = true;
}
// 來源只記錄太古精鑄的穿戴素材；背包與舊存檔缺少來源時沿用退回背包。
function forgeReturnAncientItem(it, origin) {
  var eq = origin && origin.itemId === it.id && Number.isInteger(origin.setIndex) &&
    Array.isArray(G.equipmentSets) && G.equipmentSets[origin.setIndex];
  if (!eq || equipSlotsForItem(it).indexOf(origin.slot) < 0) { forgeReturnItem(it); return; }
  // 作業期間可能已換裝；被擠下的裝備完整退包，不走滿背包自動分解。
  var partner = null;
  if (origin.slot === 'weapon' && isTwoHandItem(it) && eq.weapon2 &&
      !(asuraDualWieldOn() && isTwoHandItem(eq.weapon2))) partner = 'weapon2';
  if (origin.slot === 'weapon2' && isTwoHandItem(eq.weapon) &&
      !(isTwoHandItem(it) && asuraDualWieldOn())) partner = 'weapon';
  if (partner) { forgeReturnItem(eq[partner]); eq[partner] = null; }
  var order = it.legendaryEquipOrder;
  var replaced = equipItem(it, origin.slot, eq);
  if (order > 0) it.legendaryEquipOrder = order;
  if (replaced) forgeReturnItem(replaced);
  forgeNoteRarity(it);
  markStatsDirty();
  UI.dirty.inv = UI.dirty.equip = UI.dirty.header = true;
}
function forgeRemoveItem(index) {
  var f = forgeState();
  if (f.crafting) return STR(2209);
  if (!Number.isInteger(index) || index < 0 || index >= FORGE_SLOTS) return STR(2161);
  var it = f.slots[index];
  if (!it) return null;
  f.slots[index] = null;
  if (it.kind === 'gem') addGem(it.type, it.level, 1);
  else if (f.operation === 'ancient') forgeReturnAncientItem(it, f.equipmentOrigin);
  else forgeReturnItem(it);
  if (f.equipmentOrigin && f.equipmentOrigin.itemId === it.id) delete f.equipmentOrigin;
  if (f.operation === 'enchant') delete f.enchantTargets;
  forgeDustCount();
  UI.dirty.forge = true;
  return null;
}
function forgeUnloadAll() {
  if (forgeState().crafting) return STR(2209);
  forgeState().auto = false;
  var n = forgeItemCount();
  for (var i = 0; i < FORGE_SLOTS; i++) forgeRemoveItem(i);
  forgeState().stones = 0;
  UI.dirty.forge = true;
  return n;
}
function forgeSetQuality(rarity) {
  var f = forgeState();
  if (f.crafting) return STR(2209);
  if ([6, 7, 10].indexOf(rarity) < 0) return STR(2164);
  if (rarity !== f.quality) {
    forgeUnloadAll();
    f.quality = rarity;
    f.stones = f.stonePreference;
    forgeDustCount();
    f.stonePreference = f.stones;
    UI.dirty.inv = UI.dirty.forge = true;
  }
  return null;
}
function forgeAutoFill() {
  var f = forgeState();
  if (f.crafting) return STR(2209);
  if (f.operation !== 'equip') return STR(2164);
  if (!forgeOperationUnlocked(f.operation)) return STR(2160, divineForgeUnlock(f.operation));
  if (f.slots.some(function (it) { return it && it.rarity !== f.quality; })) return STR(2165, DIVINE_FORGE.equipCount);
  var missing = DIVINE_FORGE.equipCount - forgeItemCount();
  // 全部候選足額才入槽；鎖定與已神鑄的裝備不會被自動消耗。
  var candidates = G.inventory.filter(function (it) {
    return it && !it.locked && it.rarity === f.quality && divineForgeItemEligible(it, 'equip');
  });
  if (candidates.length < missing) return STR(2210);
  for (var i = 0; i < missing; i++) forgePlaceItem(candidates[i].id);
  f.stones = f.stonePreference;
  forgeDustCount();
  return null;
}
function forgeStopAuto(reason) {
  forgeState().auto = false;
  if (reason) forgeLog(STR(2211, reason), 'warn');
  UI.dirty.forge = true;
}
function forgeSetAuto(on) {
  var f = forgeState();
  if (on && f.operation !== 'equip') return STR(2164);
  if (!on) { forgeStopAuto(); return null; }
  if (!forgeOperationUnlocked(f.operation)) return STR(2160, divineForgeUnlock(f.operation));
  f.auto = true;
  if (!f.crafting) return forgeAutoNext();
  UI.dirty.forge = true;
  return null;
}
function forgeAutoNext() {
  var f = forgeState(), error = forgeAutoFill();
  if (!error && (G.player.dust || 0) < f.stonePreference) error = STR(2168);
  if (!error) { f.stones = f.stonePreference; error = startForge(); }
  if (error) forgeStopAuto(error);
  return error || null;
}
function forgeApplyImprint(it, stones) {
  delete it.imprint;
  var kinds = ['sacredAffix', 'ancientAffix', 'sacredSocket', 'extraAffix', 'extraAncient', 'legendary', 'refund'];
  // 遺物「神賜之戒」：傳奇特效的權重另外乘上 (1 + 數值%)
  var kind = wpick(kinds.map(function (key) {
    var w = DIVINE_FORGE[key + 'Weight'];
    if (key === 'legendary' && typeof relicPct === 'function') w *= 1 + relicPct('imprintLegendary');
    return [key, w];
  }));
  var candidates = [], imprint = { kind: kind };
  if (kind === 'sacredAffix' || kind === 'ancientAffix') {
    it.affixes.forEach(function (a, i) { if (!!a.ancient === (kind === 'sacredAffix')) candidates.push(i); });
  } else if (kind === 'sacredSocket') {
    (it.sockets || []).forEach(function (_, i) { candidates.push(i); });
  }
  // 不可套用的結果仍保留原權重；無效果且撤回舊刻印。
  if (kind === 'sacredAffix' || kind === 'ancientAffix' || kind === 'sacredSocket') {
    if (candidates.length) imprint.index = pick(candidates);
    else imprint.inactive = true;
  } else if (kind === 'extraAffix' || kind === 'extraAncient') {
    imprint.affix = rollAffixes(1, it.rarity === 8 ? 6 : it.rarity, it.slot, kind === 'extraAncient' ? { 0: true } : {}, undefined, it.level)[0];
    if (!imprint.affix) imprint.inactive = true;
  } else if (kind === 'legendary') {
    var keys = passiveKeysForItem(it).filter(function (key) { return !it.passive || key !== it.passive.key; });
    if (keys.length) imprint.passive = { key: pick(keys) };
    else imprint.inactive = true;
  } else {
    imprint.refund = Math.floor(stones * DIVINE_FORGE.refundRate);
    G.player.dust += imprint.refund;
  }
  if (imprint.inactive) {
    imprint = { kind: 'refund', refund: Math.floor(stones * DIVINE_FORGE.refundRate) };
    G.player.dust += imprint.refund;
  }
  it.imprint = imprint;
  return imprint;
}
function forgeValidate() {
  var f = forgeState(), mode = f.operation;
  if (!forgeOperationUnlocked(mode)) return STR(2160, divineForgeUnlock(mode));
  var items = f.slots.filter(Boolean), counts = {};
  if (items.length !== divineForgeSlotCount(mode)) return STR(2167);
  if (mode === 'gem') {
    if (items.some(function (g) { return g.kind !== 'gem' || g.level !== GEM_FORGE_MAX_LEVEL || !GEM_TYPES[g.type] || !isGemEnabled(g.type); })) return STR(2166, GEM_FORGE_MAX_LEVEL, DIVINE_FORGE.gemPerType);
    items.forEach(function (g) { counts[g.type] = (counts[g.type] || 0) + 1; });
    if (Object.keys(counts).length !== 2 || Object.keys(counts).some(function (t) { return counts[t] !== DIVINE_FORGE.gemPerType; })) return STR(2166, GEM_FORGE_MAX_LEVEL, DIVINE_FORGE.gemPerType);
  } else if (items.some(function (it) { return it.locked || !divineForgeItemEligible(it, mode) || (mode === 'equip' && it.rarity !== items[0].rarity); })) return STR(2164);
  if (mode === 'enchant') {
    var targets = Array.isArray(f.enchantTargets) ? f.enchantTargets : [], passives = divineForgeEnchantPassives(items[0]), pool = passiveKeysForItem(items[0]);
    if (targets.length !== passives.length || passives.some(function (_, i) { return pool.indexOf(targets[i]) < 0 || targets.indexOf(targets[i]) !== i; })) return STR(2650);
    if (!divineForgeEnchantInfo(f).remaining) return STR(2651);
  }
  var info = forgeRateInfo();
  if (!info || f.stones !== info.stones || divineForgeMaterialOwned(mode, G.player) < info.materialCost) return STR(2309, divineForgeMaterialName(mode));
  if (G.player.gold < info.cost) return STR(1267, fmt(info.cost), fmt(G.player.gold));
  return null;
}
// UI指令只啟動作業；結算仍由同一份原子配方處理，模擬工具可直接使用doForge。
var DIVINE_FORGE_DURATION_MS = 3000;
function startForge() {
  var f = forgeState();
  if (f.crafting) return STR(2209);
  forgeCapRecipeStones(forgeRateInfo());
  var error = forgeValidate();
  if (error) return error;
  f.result = null;
  f.crafting = { startedAt: Date.now(), durationMs: f.operation === 'enchant' ? DIVINE_FORGE.enchantDurationMs : DIVINE_FORGE_DURATION_MS };
  UI.dirty.forge = true;
  return null;
}
function doForge() {
  var f = forgeState();
  if (f.crafting) return STR(2209);
  var error = forgeValidate();
  if (error) return error;
  if (f.operation === 'enchant') return forgeEnchantOnce();
  var mode = f.operation, items = f.slots.filter(Boolean), counts = {}, info = forgeRateInfo(), origin = f.equipmentOrigin;
  if (mode === 'gem') items.forEach(function (g) { counts[g.type] = (counts[g.type] || 0) + 1; });
  G.player.gold -= info.cost;
  var materialKey = divineForgeMaterialKey(mode);
  G.player[materialKey] = (G.player[materialKey] || 0) - info.materialCost;
  // 遺物「精煉神石」：消耗神性之石的模式有機率返還 25%（太古精鑄用太古精華，不適用）
  if (materialKey === 'dust' && info.materialCost > 0 && typeof relicRoll === 'function' && relicRoll('forgeDustRefund')) {
    var dustBack = Math.floor(info.materialCost * RELIC_FORGE_REFUND_RATE);
    if (dustBack > 0) { G.player.dust += dustBack; blog(STR(2471, dustBack), 'good', 'factory'); }
  }
  f.slots = [null, null, null, null, null, null];
  delete f.equipmentOrigin;
  f.stones = 0; f.result = null;
  var success = chance(info.total), message;
  if (success) {
    if (mode === 'equip') {
      if (typeof achAddStat === 'function') achAddStat('divineConsumed', items.length);
      var maxLevel = Math.max.apply(null, items.map(function (it) { return it.level; }));
      var out = makeEquipment(maxLevel, {
        rarity: divineForgeOutputRarity(items[0].rarity), level: maxLevel, affixCap: getStats().affixCap
      });
      forgeReturnItem(out);
      f.result = { name: out.name, rarity: out.rarity, slot: out.slot, level: out.level };
      message = STR(2169, out.name);
    } else if (mode === 'gem') {
      var fg = { id: uid(), divine: true, level: GEM_FORGE_MAX_LEVEL,
        stats: Object.keys(counts).map(function (type) { return { type: type, divine: true }; }) };
      (G.player.fusedGems || (G.player.fusedGems = [])).push(fg);
      f.result = { kind: 'divineGem', gem: fg };
      message = STR(2170, fusedGemStatText(fg));
    } else {
      var item = items[0];
      if (mode === 'ancient') {
        var a = pick(divineForgeAncientCandidates(item));
        item.ancientForgeCount = divineForgeAncientCount(item) + 1;
        a.ancientForgeOrder = item.ancientForgeCount;
        a.ancient = true; a.roll = STRENGTH_ROLL_MAX;
        if (typeof achAddStat === 'function') achAddStat('ancientCast', 1);
        if (item.imprint && item.imprint.affix === a) item.imprint.kind = 'extraAncient';
      } else forgeApplyImprint(item, info.stones);
      if (mode === 'ancient') forgeReturnAncientItem(item, origin);
      else forgeReturnItem(item);
      f.result = { name: item.name, rarity: item.rarity, slot: item.slot, level: item.level };
      message = STR(2169, item.name);
      if (mode === 'imprint' && item.imprint) {
        var ip = item.imprint;
        if (ip.kind !== 'refund' && typeof achAddStat === 'function') achAddStat('imprint', 1);
        var kindIndex = ['sacredAffix','ancientAffix','sacredSocket','extraAffix','extraAncient','legendary','refund'].indexOf(ip.kind);
        message += ' · ' + (ip.kind === 'refund' ? STR(2201, ip.refund) : STR(2177, STR(2178 + kindIndex)));
      }
    }
  } else if (mode === 'equip') {
    var remaining = items.slice(), lost = ri(DIVINE_FORGE.failMin, DIVINE_FORGE.failMax);
    for (var n = 0; n < lost; n++) remaining.splice(ri(0, remaining.length - 1), 1);
    remaining.forEach(forgeReturnItem);
    if (typeof achAddStat === 'function') achAddStat('divineConsumed', lost);
    message = STR(2171, lost, remaining.length);
  } else message = STR(2172);
  forgeLog(message, success ? 'good' : 'bad');
  blog(message, success ? 'good' : 'warn', 'factory');
  if (typeof markStatsDirty === 'function') markStatsDirty();
  UI.dirty.header = UI.dirty.inv = UI.dirty.gems = UI.dirty.equip = UI.dirty.forge = true;
  return null;
}
function forgeTick(now) {
  if (!G.forge) return;
  var f = forgeState(), job = f.crafting;
  if (!job) return;
  UI.dirty.forge = true;
  if (now < job.startedAt + job.durationMs) return;
  delete f.crafting;
  var error = doForge();
  if (error) {
    if (f.auto) forgeStopAuto(error);
    else forgeLog(error, 'warn');
    return;
  }
  // 每個Tick最多結算一次；背景節流／離線不追補大量不可見的自動消耗。
  if (f.operation === 'enchant' && divineForgeEnchantInfo(f).remaining) {
    var nextError = startForge();
    if (nextError) forgeLog(nextError, 'warn');
  } else if (f.auto) forgeAutoNext();
}

function forgeSetEnchantTarget(index, key) {
  var f = forgeState(), it = f.slots[0];
  if (f.crafting) return STR(2209);
  if (f.operation !== 'enchant' || !forgeOperationUnlocked('enchant')) return STR(2160, divineForgeUnlock('enchant'));
  if (!it || !divineForgeItemEligible(it, 'enchant') || !Number.isInteger(index) || index < 0 || index >= divineForgeEnchantPassives(it).length || passiveKeysForItem(it).indexOf(key) < 0) return STR(2650);
  var targets = Array.isArray(f.enchantTargets) ? f.enchantTargets.slice() : [];
  if (targets.some(function (target, i) { return i !== index && target === key; })) return STR(2650);
  targets[index] = key;
  f.enchantTargets = targets;
  UI.dirty.forge = true;
  return null;
}
function forgeStopEnchant() {
  var f = forgeState();
  if (f.operation !== 'enchant') return STR(2650);
  delete f.crafting;
  UI.dirty.forge = true;
  return null;
}
function forgeEnchantOnce() {
  var f = forgeState(), it = f.slots[0], info = divineForgeEnchantInfo(f);
  var passives = divineForgeEnchantPassives(it), pool = passiveKeysForItem(it), used = [];
  passives.forEach(function (p, i) { if (info.matched[i]) used.push(p.key); });
  passives.forEach(function (p, i) {
    if (info.matched[i]) return;
    var key = pick(pool.filter(function (candidate) { return used.indexOf(candidate) < 0; }));
    p.key = key;
    used.push(key);
  });
  G.player.ancientEssence -= info.materialCost;
  var after = divineForgeEnchantInfo(f);
  forgeLog(STR(after.remaining ? 2652 : 2653, passives.map(function (p) { return PASSIVE_POOL[p.key].name; }).join(' / '), info.materialCost), after.remaining ? '' : 'good');
  if (typeof markStatsDirty === 'function') markStatsDirty();
  UI.dirty.header = UI.dirty.forge = true;
  return null;
}
