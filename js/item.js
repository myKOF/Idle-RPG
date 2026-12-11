'use strict';
if (typeof STR !== 'function') { var STR = function (id) { return '[#' + id + ']'; }; } // STR 安全網：單檔載入時的備援，真正的實作在 js/strings.js
/* ============ 裝備 / 物品生成 / 寶石 ============ */

/* ---- 寶石庫存（G.player.gems = { type: {1..5: count} }） ---- */
function gemCount(type, lv) {
  var t = G.player.gems[type];
  return (t && t[lv]) || 0;
}
function addGem(type, lv, n) {
  if (!GEM_TYPES[type]) return; // 空開放池不產生物品；取下／退回舊寶石仍可使用本函式。
  if (!G.player.gems[type]) {
    G.player.gems[type] = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  }
  G.player.gems[type][lv] = Math.max(0, (G.player.gems[type][lv] || 0) + (n === undefined ? 1 : n));
  UI.dirty.header = true; UI.dirty.gems = true;
}
function randomGemType() { return pick(Object.keys(GEM_TYPES).filter(isGemEnabled)) || null; }
/* 野外掉落用：依擊殺怪物的等級，按 GEM_TYPES[].dropLevels（配置表 Gems「掉落等級」）當權重挑一種寶石。
   沒填掉落等級的寶石＝任何怪物等級權重 1；全部權重為 0（該等級沒有任何寶石可掉）回傳 null。
   總掉落次數仍由 Zone_Stage_Drops 決定，這裡只決定種類。 */
function gemDropWeight(type, monsterLevel) {
  var def = GEM_TYPES[type];
  if (!def || !isGemEnabled(type)) return 0;
  var rows = def.dropLevels;
  if (!Array.isArray(rows) || !rows.length) return 1;
  var w = 0;
  for (var i = 0; i < rows.length; i++) {
    if (monsterLevel >= rows[i][0] && monsterLevel <= rows[i][1]) w += Number(rows[i][2]) || 0;
  }
  return w;
}
function gemDropPoolForLevel(monsterLevel) {
  var lv = Math.max(1, Math.floor(Number(monsterLevel) || 1));
  var keys = Object.keys(GEM_TYPES), weights = [], total = 0, i;
  for (i = 0; i < keys.length; i++) { var w = gemDropWeight(keys[i], lv); weights.push(w); total += w; }
  return { level: lv, keys: keys, weights: weights, total: total };
}
function randomGemTypeForLevel(monsterLevel, batch) {
  var pool = batch && batch.gemPool;
  if (!pool || pool.level !== monsterLevel) {
    pool = gemDropPoolForLevel(monsterLevel);
    if (batch) batch.gemPool = pool;
  }
  var keys = pool.keys, weights = pool.weights, total = pool.total, i;
  if (total <= 0) return null;
  var roll = Math.random() * total;
  for (i = 0; i < keys.length; i++) {
    roll -= weights[i];
    if (weights[i] > 0 && roll < 0) return keys[i];
  }
  for (i = keys.length - 1; i >= 0; i--) if (weights[i] > 0) return keys[i];
  return null;
}
function totalGemsOfLevel(lv) {
  var sum = 0;
  for (var t in GEM_TYPES) if (isGemEnabled(t)) sum += gemCount(t, lv);
  return sum;
}
function totalGemsAll() {
  var sum = 0;
  for (var t in GEM_TYPES) for (var lv = 1; lv <= GEM_FORGE_MAX_LEVEL; lv++) sum += gemCount(t, lv);
  return sum;
}
// 消耗一顆指定等級的寶石（取存量最多的種類）；回傳種類或 null
function takeGemOfLevel(lv) {
  var best = null, bestN = 0;
  for (var t in GEM_TYPES) {
    if (!isGemEnabled(t)) continue;
    var n = gemCount(t, lv);
    if (n > bestN) { best = t; bestN = n; }
  }
  if (!best) return null;
  addGem(best, lv, -1);
  return best;
}
function gemLabel(type, lv) {
  return GEM_TYPES[type].emoji + GEM_NAMES[lv] + GEM_TYPES[type].name;
}

/* ================ 寶石合成 / 轉換 / 拆解（2026-07-09 改版） ================ */

function fuseableGemTypesAtLevel(lv) {
  var types = [];
  var needed = gemComposeInputCount(lv);
  if (!needed) return types;
  for (var type in GEM_TYPES) {
    if (isGemEnabled(type) && gemCount(type, lv) >= needed) types.push(type);
  }
  return types;
}

// 寶石合成：依階級配方消耗同種同級素材與金幣，產出同種下一級。回傳 null=成功。
// 選擇全部類型時，每次挑選一種目前足夠的寶石，絕不混合種類。
function composeGems(type, lv) {
  var needed = gemComposeInputCount(lv);
  if (!needed) return lv === GEM_FORGE_MAX_LEVEL ? STR(1517) : STR(1469);
  if (type === GEM_TYPE_ALL) {
    var availableTypes = fuseableGemTypesAtLevel(lv);
    if (!availableTypes.length) return STR(1518);
    return composeGems(availableTypes[0], lv);
  }
  if (!GEM_TYPES[type]) return STR(43);
  if (!isGemEnabled(type)) return STR(1519);
  if (gemCount(type, lv) < needed) return STR(1476, GEM_NAMES[lv], GEM_TYPES[type].name, needed);
  var cost = FUSE_GOLD_COST[lv];
  if (G.player.gold < cost) return STR(42, fmt(cost));
  G.player.gold -= cost;
  // 遺物「刻工鑿」：有機率少消耗一顆素材
  var saved = (typeof relicRoll === 'function' && relicRoll('gemComposeSave')) ? 1 : 0;
  addGem(type, lv, -(needed - saved));
  addGem(type, lv + 1, 1);
  // 任務進度：累計合成次數（與 upgraded / enchanted 同住 factory.stats）
  if (G.factory && G.factory.stats) G.factory.stats.gemComposed = (G.factory.stats.gemComposed || 0) + 1;
  UI.dirty.header = true; UI.dirty.gems = true;
  return null;
}

/* 寶石轉換（九宮格）：多組 {type, lv, n} 一次性轉換為目標種類
   規則：同階任意兩顆換一顆指定種類，未成組不扣；每格同種同級，融合寶石不可轉換。
   回傳 null=成功，否則錯誤訊息 */
function convertGems(slots, targetType) {
  if (!Object.prototype.hasOwnProperty.call(GEM_TYPES, targetType)) return STR(1520);
  if (!isGemEnabled(targetType)) return STR(1521);
  if (!Array.isArray(slots) || !slots.length) return STR(1522);
  if (slots.length > GEM_CONVERT_SLOTS) return STR(1523, GEM_CONVERT_SLOTS);
  var requested = {};
  for (var i = 0; i < slots.length; i++) {
    var s = slots[i];
    if (!s || !Object.prototype.hasOwnProperty.call(GEM_TYPES, s.type)) return STR(43);
    if (!isGemEnabled(s.type)) return STR(1524);
    if (!Number.isInteger(s.lv) || s.lv < 1 || s.lv > GEM_FORGE_MAX_LEVEL) return STR(1525, GEM_FORGE_MAX_LEVEL);
    if (!Number.isInteger(s.n) || s.n < 1 || s.n > GEM_CONVERT_STACK) return STR(1526, GEM_CONVERT_STACK);
    var key = s.type + ':' + s.lv;
    requested[key] = (requested[key] || 0) + s.n;
    if (gemCount(s.type, s.lv) < requested[key]) return STR(1527, GEM_NAMES[s.lv], GEM_TYPES[s.type].name);
  }
  var plan = gemConvertPlan(slots);
  if (!plan.consumed.length) return STR(1528, GEM_CONVERT_INPUT_COUNT);
  plan.consumed.forEach(function (s) {
    addGem(s.type, s.lv, -s.n);
  });
  Object.keys(plan.outputs).forEach(function (lv) { addGem(targetType, Number(lv), plan.outputs[lv]); });
  UI.dirty.gems = true; UI.dirty.header = true;
  return null;
}

// 九宮格普通寶石拆解：原子驗證所有初始庫存，免費無損拆回前一階。
function dismantleGems(slots) {
  if (!Array.isArray(slots) || !slots.length) return { err: STR(1522) };
  if (slots.length > GEM_CONVERT_SLOTS) return { err: STR(1523, GEM_CONVERT_SLOTS) };
  var requested = {};
  for (var i = 0; i < slots.length; i++) {
    var s = slots[i];
    if (!s || !Object.prototype.hasOwnProperty.call(GEM_TYPES, s.type)) return { err: STR(43) };
    if (!isGemEnabled(s.type)) return { err: STR(1529) };
    if (!Number.isInteger(s.lv) || s.lv < 2 || s.lv > GEM_FORGE_MAX_LEVEL) return { err: STR(1530) };
    if (!Number.isInteger(s.n) || s.n < 1 || s.n > GEM_CONVERT_STACK) return { err: STR(1526, GEM_CONVERT_STACK) };
    var key = s.type + ':' + s.lv;
    requested[key] = (requested[key] || 0) + s.n;
    if (gemCount(s.type, s.lv) < requested[key]) return { err: STR(1527, GEM_NAMES[s.lv], GEM_TYPES[s.type].name) };
  }
  var plan = gemDismantlePlan(slots);
  slots.forEach(function (s) { addGem(s.type, s.lv, -s.n); });
  plan.outputs.forEach(function (s) { addGem(s.type, s.lv, s.n); });
  UI.dirty.gems = true; UI.dirty.header = true;
  return plan;
}

// 舊單顆／全部指令相容，同樣使用無損前一階規則。
function dismantleGem(type, lv) {
  var result = dismantleGems([{ type: type, lv: lv, n: 1 }]);
  return result.err ? result : { n: result.outputs[0].n, level: lv - 1 };
}

// 融合寶石拆解：依融合次數推算 1 階總成本 × 0.7，依其屬性種類均分（餘數給第一種）
function dismantleFusedGem(id) {
  var fg = findFusedGem(id);
  if (!fg) return { err: STR(1531) };
  if (!isFusedGemEnabled(fg)) return { err: STR(1532) };
  if (fg.divine) return { err: STR(2185) };
  var total = fusedGemDismantleYield(fg);
  removeFusedGem(id);
  var types = fg.stats.map(function (s) { return s.type; });
  var per = Math.floor(total / types.length);
  var got = [];
  types.forEach(function (t, i) {
    var n = per + (i === 0 ? total - per * types.length : 0);
    if (n > 0) { addGem(t, 1, n); got.push({ type: t, n: n }); }
  });
  UI.dirty.gems = true; UI.dirty.header = true;
  return { got: got, total: total };
}

/* ================ 融合寶石（雙屬性，僅 5 階可融合） ================
   G.player.fusedGems = [ { id, stats:[{type,mult}x1~2], level:5, fusions:n, leaves:m } ]
   mult   = 「相當於幾顆 5 階寶石」的倍率；數值 = 5 階寶石數值 × mult（fusedStatValue →
            js/formula.js §8）。存倍率而不存數值，寶石 base／曲線一改就會等比跟著變。
   fusions = 融合世代（次數）：兩顆一般寶石 → 1；兩顆融合 1 次的再融合 → 2
             （取雙方較大值 +1，用於顯示與成功率遞減）
   leaves  = 素材 5 階寶石總數（融合樹的葉子數，雙方相加）：拆解成本推算用 */
function fusedGemStatText(fg) {
  return fg.stats.map(function (s) {
    var gt = GEM_TYPES[s.type];
    var v = fusedStatValue(s);
    return gt.statName.replace('%', '') + ' +' + (gt.pct ? pctStr(v) : fmt(v));
  }).join('、');
}
/* 寶石圖（js/data.js 的 gemIconSrc）。cls＝各處用來定尺寸的 class（css/gems.css）。
   融合寶石是兩種屬性的合體：兩顆 5 階寶石圖斜疊成一個圖示（同屬性融合只有一種，就單顆）。 */
function gemIconHTML(type, level, cls) {
  if (!GEM_TYPES[type]) return '';
  return '<img class="gem-ico' + (cls ? ' ' + cls : '') + '" src="' + gemIconSrc(type, level) + '" alt="" draggable="false" decoding="async">';
}
function fusedGemIconHTML(fg, cls) {
  var stats = fg.stats || [];
  var two = stats.length > 1;
  return '<span class="gem-ico-fused' + (two ? ' is-pair' : '') + (fg.divine ? ' is-divine' : '') + (cls ? ' ' + cls : '') + '">' +
    (fg.divine ? '<span class="gem-divine-frame" aria-hidden="true"></span><span class="gem-divine-orb" aria-hidden="true"></span><span class="gem-divine-sparks" aria-hidden="true"></span>' : '') +
    stats.map(function (s) { return gemIconHTML(s.type, fg.level || GEM_MAX_LEVEL, 'gem-ico-part'); }).join('') + '</span>';
}
function fusedGemLabel(fg) {
  if (fg.divine) return STR(2203, fusedGemStatText(fg));
  var emojis = fg.stats.map(function (s) { return GEM_TYPES[s.type].emoji; }).join('');
  return STR(1533, emojis, fusedGemStatText(fg));
}
function findFusedGem(id) {
  var list = G.player.fusedGems || [];
  for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
  return null;
}
function removeFusedGem(id) {
  var list = G.player.fusedGems || [];
  for (var i = 0; i < list.length; i++) {
    if (list[i].id === id) { return list.splice(i, 1)[0]; }
  }
  return null;
}


/* ================ 神祕商人 ================ */
// 會話只存在模擬執行期間，重新載入不會免費恢復已離去的商人。
var MYSTERY_MERCHANT_OPEN = false;
var MYSTERY_MERCHANT_EXPIRES_AT = 0;
var MYSTERY_INVITATION_ID = 'mystery_invitation';
function merchantInvitationCount(player) {
  var n = Number(player && player.consumables && player.consumables[MYSTERY_INVITATION_ID]);
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
}
function addMerchantInvitations(n) {
  if (!Number.isSafeInteger(n) || n <= 0) return 0;
  var p = G.player;
  if (!p.consumables || typeof p.consumables !== 'object' || Array.isArray(p.consumables)) p.consumables = {};
  p.consumables[MYSTERY_INVITATION_ID] = Math.min(Number.MAX_SAFE_INTEGER, merchantInvitationCount(p) + n);
  UI.dirty.header = true; UI.dirty.tower = true;
  return n;
}
function gemShop() {
  if (!G.player.gemShop) G.player.gemShop = { level: 1, items: [] };
  var s = G.player.gemShop;
  s.level = clamp(s.level || 1, 1, GEM_SHOP_MAX_LEVEL);
  return s;
}
// 各類商品共用權重、交易與存貨流程；遺物透過既有 relicGrant 發放件數。
var MYSTERY_MERCHANT_PROVIDERS = {
  gem: {
    available: function () { return Object.keys(GEM_TYPES).some(isGemEnabled); },
    roll: function (level) {
      var tiers = GEM_SHOP_TIER_TABLE[level - 1] || GEM_SHOP_TIER_TABLE[0];
      // 遺物「熔晶坩堝」：7 級以上寶石的權重另外乘上 (1 + 數值%)
      if (typeof relicBoostWeights === 'function') tiers = relicBoostWeights(tiers, 'merchantHighGem', function (lv) { return lv >= RELIC_MERCHANT_HIGH_GEM_LEVEL; });
      var lv = wpick(tiers);
      return { kind: 'gem', type: randomGemType(), lv: lv, price: gemShopPrice(lv), sold: false };
    },
    canBuy: function (it) { return isGemEnabled(it.type) ? null : STR(1542); },
    grant: function (it) { addGem(it.type, it.lv, 1); }
  },
  equipment: {
    available: function () { return true; },
    roll: function (shopLevel) {
      var cfg = MYSTERY_MERCHANT_SETTINGS;
      var level = Math.max(1, Math.floor(merchantEquipmentProgressLevel() * cfg.equipmentLevelMultiplier));
      var range = merchantEquipmentRarityRange();
      var rarityPairs = merchantLevelPairs(MERCHANT_EQUIPMENT_RARITY_TABLE, shopLevel);
      if (rarityPairs) {
        rarityPairs = rarityPairs.filter(function (pair) { return pair[0] >= range.min && pair[0] <= range.max; });
        if (!rarityPairs.length) rarityPairs = [[range.max, 1]];
      } else {
        rarityPairs = [];
        for (var rr = range.min; rr <= range.max; rr++) rarityPairs.push([rr, 1]);
      }
      if (typeof relicBoostWeights === 'function') rarityPairs = relicBoostWeights(rarityPairs, 'merchantHighEquip', function (r) { return r >= RELIC_MERCHANT_HIGH_EQUIP_RARITY; });
      var rarity = wpick(rarityPairs);
      var ancientPairs = merchantLevelPairs(MERCHANT_EQUIPMENT_ANCIENT_LEVEL_TABLE, shopLevel) ||
        MERCHANT_EQUIPMENT_ANCIENT_COUNT_TABLE.filter(function (pair) { return pair[1] > 0; });
      var ancientCount = wpick(ancientPairs);
      var slots = merchantLevelPairs(MERCHANT_EQUIPMENT_SLOT_TABLE, shopLevel);
      var equipment = makeEquipment(G.stage && G.stage.current || 1, { level: level, rarity: rarity, ancientCount: ancientCount, slot: slots && wpick(slots) });
      return { kind: 'equipment', equipment: equipment, price: Math.round(cfg.equipmentPriceBase * equipment.level * (equipment.rarity + 1)), sold: false };
    },
    canBuy: function () {
      // 先拒絕滿載交易，避免掉落入口留下「已丟棄」的日誌。
      var full = typeof newForgeTryIntake === 'function' && G.newForge
        ? newForgeTotalQueued() >= NEW_FORGE_QUEUE_CAP
        : G.factory.conveyor.length >= conveyorCap();
      return full ? STR(2443) : null;
    },
    grant: function (it) {
      // 沿用掉落入爐流程；滿載時保留商品，交易端不扣款或標示售出。
      return pushConveyor(it.equipment) ? null : STR(2443);
    }
  },
  rune: {
    available: function (level) { return merchantRunePairs(level).length > 0; },
    roll: function (level) {
      var runePairs = merchantRunePairs(level);
      if (typeof relicBoostWeights === 'function') runePairs = relicBoostWeights(runePairs, 'merchantHighRune', function (r) { return r.tier >= RELIC_MERCHANT_HIGH_RUNE_TIER; });
      var rune = wpick(runePairs);
      return { kind: 'rune', runeId: rune.id, price: Math.round(MYSTERY_MERCHANT_SETTINGS.runePriceBase * Math.pow(rune.tier, MYSTERY_MERCHANT_SETTINGS.runePriceExponent)), sold: false };
    },
    canBuy: function (it) { return RUNE_BY_ID[it.runeId] ? null : STR(2443); },
    grant: function (it) { addRune(it.runeId, 1); }
  },
  relic: {
    // 遺物不佔保底格，完全照類別權重抽（2026-11-29：保底讓低權重遺物每批必出）
    reserveSlot: false,
    available: function (level) { return typeof relicGrant === 'function' && merchantRelicPairs(level).length > 0; },
    roll: function (level) {
      var relic = wpick(merchantRelicPairs(level));
      return { kind: 'relic', relicId: relic.id, price: Math.round(MYSTERY_MERCHANT_SETTINGS.relicPriceBase), sold: false };
    },
    canBuy: function (it) {
      return typeof relicGrant === 'function' && typeof RELIC_BY_ID !== 'undefined' && Number.isSafeInteger(it.relicId) && RELIC_BY_ID[it.relicId] ? null : STR(2443);
    },
    grant: function (it) { relicGrant(it.relicId, 1); }
  }
};
function merchantLevelPairs(table, level) {
  var pairs = table[level - 1];
  return pairs && pairs.filter(function (pair) { return pair[1] > 0; });
}
function merchantRunePairs(level) {
  if (typeof RUNES === 'undefined') return [];
  var pairs = merchantLevelPairs(MERCHANT_RUNE_TIER_TABLE, level);
  if (pairs) {
    return pairs.map(function (pair) { return [RUNES[pair[0] - 1], pair[1]]; })
      .filter(function (pair) { return !!pair[0]; });
  }
  return RUNES.filter(function (r) { return r.tier >= MYSTERY_MERCHANT_SETTINGS.runeMinTier && r.tier <= MYSTERY_MERCHANT_SETTINGS.runeMaxTier; })
    .map(function (r) { return [r, 1]; });
}
function merchantRelicPairs(level) {
  if (typeof RELICS === 'undefined' || typeof RELIC_BY_ID === 'undefined') return [];
  // 既有遺物只有編號與持有等級；保留內部 Tier 欄名以相容既有參數錨點。
  var pairs = merchantLevelPairs(MERCHANT_RELIC_TIER_TABLE, level);
  if (pairs) {
    return pairs.map(function (pair) { return [RELIC_BY_ID[pair[0]], pair[1]]; })
      .filter(function (pair) { return !!pair[0]; });
  }
  return RELICS.filter(function (relic) { return relic.id >= MYSTERY_MERCHANT_SETTINGS.relicMinTier && relic.id <= MYSTERY_MERCHANT_SETTINGS.relicMaxTier; })
    .map(function (relic) { return [relic, 1]; });
}
function merchantEquipmentProgressLevel() {
  // stage.best 是目前場景的即時進度；其他場景由既有進度讀取器取值。
  var highest = 1;
  Object.keys(ZONES).forEach(function (zoneKey) {
    var best = Number(zoneBestProgress(zoneKey));
    if (Number.isFinite(best)) highest = Math.max(highest, Math.min(zoneMaxStage(zoneKey), Math.floor(best)));
  });
  return highest;
}
function merchantEquipmentRarityRange() {
  // 已通關最高層只決定品質上限，不看目前選取層數；尚未通關以首層為基準。
  var floor = Math.max(1, Math.floor(Number(G.tower && G.tower.highest) || 0));
  var rates = towerBossDropFor(floor).equipmentRates, cap = 0;
  for (var i = 0; i < rates.length; i++) if (rates[i] > 0) cap = i;
  var max = Math.min(cap, MYSTERY_MERCHANT_SETTINGS.equipmentMaxRarity, RARITIES.length - 1);
  return { min: Math.min(MYSTERY_MERCHANT_SETTINGS.equipmentMinRarity, max), max: max };
}
function merchantCategoryPairs(level) {
  var pairs = merchantLevelPairs(MERCHANT_CATEGORY_TABLE, level) || ['gem', 'equipment', 'rune', 'relic'].map(function (kind) {
    return [kind, MYSTERY_MERCHANT_SETTINGS[kind + 'Weight']];
  });
  return pairs.filter(function (pair) {
    var provider = MYSTERY_MERCHANT_PROVIDERS[pair[0]];
    return pair[1] > 0 && provider && provider.available(level);
  });
}
function merchantPanelView() {
  var active = mysteryMerchantActive();
  return { active: active, expiresAt: active ? MYSTERY_MERCHANT_EXPIRES_AT : 0, tickets: merchantInvitationCount(G.player), shop: gemShop() };
}
function expireMysteryMerchant() {
  if (!MYSTERY_MERCHANT_OPEN || Date.now() < MYSTERY_MERCHANT_EXPIRES_AT) return false;
  closeMysteryMerchant();
  return true;
}
function mysteryMerchantActive() {
  expireMysteryMerchant();
  return MYSTERY_MERCHANT_OPEN;
}
function openMysteryMerchant() {
  if (mysteryMerchantActive()) return null;
  if (G.tower && G.tower.active) return STR(2441);
  var error = restockMerchantWithInvitation();
  if (error) return error;
  MYSTERY_MERCHANT_OPEN = true;
  return null;
}
function closeMysteryMerchant() {
  MYSTERY_MERCHANT_OPEN = false;
  MYSTERY_MERCHANT_EXPIRES_AT = 0;
  UI.dirty.tower = true;
  return null;
}
function rollGemShop(level) {
  var s = gemShop();
  level = level || s.level;
  var pairs = merchantCategoryPairs(level);
  if (!pairs.length) return false;
  var countPairs = GEM_SHOP_COUNT_TABLE[level - 1] || GEM_SHOP_COUNT_TABLE[0];
  var size = Math.min(MYSTERY_MERCHANT_SLOTS, wpick(countPairs));
  // 保底：有貨且正權重的類別依列內順序各先放一格；reserveSlot:false 的類別（遺物）只參與權重補位。
  var reserved = pairs.filter(function (pair) { return MYSTERY_MERCHANT_PROVIDERS[pair[0]].reserveSlot !== false; });
  var items = [];
  for (var i = 0; i < size; i++) {
    var kind = i < reserved.length ? reserved[i][0] : wpick(pairs);
    items.push(MYSTERY_MERCHANT_PROVIDERS[kind].roll(level));
  }
  if (!items.length) return false;
  s.items = items;
  UI.dirty.gems = true; UI.dirty.tower = true;
  return true;
}
function restockMerchantWithInvitation() {
  if (!merchantInvitationCount(G.player)) return STR(2437);
  if (!rollGemShop()) return STR(2449);
  G.player.consumables[MYSTERY_INVITATION_ID]--;
  MYSTERY_MERCHANT_EXPIRES_AT = Date.now() + MYSTERY_MERCHANT_SETTINGS.durationSeconds * 1000;
  UI.dirty.header = true;
  return null;
}
function refreshGemShop() {
  if (!mysteryMerchantActive()) return STR(2441);
  return restockMerchantWithInvitation();
}
function upgradeGemShop() {
  if (!mysteryMerchantActive()) return STR(2441);
  var s = gemShop();
  if (s.level >= GEM_SHOP_MAX_LEVEL) return STR(1540);
  var cost = gemShopUpgradeCost(s.level);
  if (G.player.gold < cost) return STR(1539, fmt(cost));
  if (!rollGemShop(s.level + 1)) return STR(2449);
  G.player.gold -= cost;
  s.level++;
  UI.dirty.header = true;
  return null;
}
function merchantItemPrice(it) {
  var price = it && Number.isFinite(it.price) && it.price >= 0 ? it.price : (it && !it.kind ? gemShopPrice(it.lv) : Infinity);
  // 遺物「優惠金卡」：購買價 -N%（標價不變，結帳與顯示都讀這支；兩端共載）
  if (Number.isFinite(price) && typeof relicDiscount === 'function') price = Math.round(relicDiscount('merchantDiscount', price));
  return Math.max(1, price);
}
function buyShopGem(idx) {
  if (!mysteryMerchantActive()) return STR(2441);
  if (!Number.isInteger(idx) || idx < 0) return STR(1541);
  var item = gemShop().items[idx];
  if (!item || item.sold) return STR(1541);
  var provider = MYSTERY_MERCHANT_PROVIDERS[item.kind || 'gem'];
  if (!provider) return STR(2443);
  var error = provider.canBuy(item);
  if (error) return error;
  var price = merchantItemPrice(item);
  if (!Number.isFinite(price)) return STR(2443);
  if (G.player.gold < price) return STR(1539, fmt(price));
  error = provider.grant(item);
  if (error) return error;
  G.player.gold -= price; item.sold = true;
  UI.dirty.gems = true; UI.dirty.header = true; UI.dirty.tower = true;
  return null;
}
function buyAllShopGems() {
  if (!mysteryMerchantActive()) return STR(2441);
  var bought = 0, spent = 0, items = gemShop().items;
  for (var i = 0; i < items.length; i++) {
    var price = merchantItemPrice(items[i]);
    if (!items[i].sold && buyShopGem(i) === null) { bought++; spent += price; }
  }
  return { bought: bought, spent: spent };
}

/* ---- 裝備插槽 ---- */
function getItemAncientCount(it) {
  if (it && Number.isFinite(Number(it.ancientCount))) {
    return Math.max(0, Math.floor(Number(it.ancientCount)));
  }
  if (!it || !Array.isArray(it.affixes)) return 0;
  var c = 0;
  for (var i = 0; i < it.affixes.length; i++) {
    if (it.affixes[i] && it.affixes[i].ancient) c++;
  }
  if (it.imprint && !it.imprint.inactive && it.imprint.affix && it.imprint.affix.ancient && it.imprint.affix.ancientForgeOrder) c++;
  return c;
}

// 補齊插槽陣列（舊存檔裝備 / 稀有度提升後）；雙手武器鑲孔數 ×1.75 捨去（socketCountFor）
function ensureSockets(it) {
  var n = socketCountFor(it.rarity, it);
  if (!it.sockets) it.sockets = [];
  while (it.sockets.length < n) it.sockets.push(null);
  return it.sockets;
}

/* 雙手武器數量補齊（2026-08-05 雙手改造：詞條 +1、鑲孔 ×1.75 捨去）。
   舊存檔的既有雙手武器由 migrateSave 逐件呼叫（js/save.js fixLoadedItem）：
   詞條不足補至「稀有度固定條數＋加成」——只補不刪（舊版表若曾給更多條就保留），
   補的詞條照一般產出擲骰、不與現有詞條重複、一律非太古（太古位置產出時定終身）；
   鑲孔走 ensureSockets 只加不減。冪等：數量已達標即 no-op。
   附魔欄位數與詞條/特效數值倍率都是讀取時當場算（enchantCapFor／affixValue），無須遷移。 */
function normalizeTwoHandItemCounts(it) {
  if (typeof isTwoHandItem !== 'function' || !isTwoHandItem(it)) return it;
  ensureSockets(it);
  var r = RARITIES[clamp(it.rarity, 0, RARITIES.length - 1)];
  if (!r || !Array.isArray(it.affixes)) return it;
  var target = r.affix[0] + TWO_HAND_BONUS_AFFIXES;
  var guard = 0;
  while (it.affixes.length < target && guard++ < 50) {
    var added = rollAffixes(1, it.rarity, it.slot, undefined, undefined, it.level).filter(function (na) {
      return !it.affixes.some(function (a) { return a.key === na.key; });
    });
    if (added.length) it.affixes = it.affixes.concat(added);
  }
  return it;
}
// 鑲嵌：從庫存取一顆該種類最高等級的寶石放入第一個空槽（含 6~10 階神鑄寶石）
function socketGem(it, type, index, level) {
  if (!isGemEnabled(type)) return STR(1467);
  ensureSockets(it);
  var idx = index == null ? it.sockets.indexOf(null) : index;
  if (!Number.isInteger(idx) || idx < 0 || idx >= it.sockets.length) return STR(1543);
  if (it.sockets[idx] !== null) return STR(1544);
  if (!GEM_TYPES[type]) return STR(1545);
  var lv = 0;
  if (level != null) {
    if (!Number.isInteger(level) || level < 1 || level > GEM_FORGE_MAX_LEVEL) return STR(1469);
    if (gemCount(type, level) > 0) lv = level;
  } else {
    for (var l = GEM_FORGE_MAX_LEVEL; l >= 1; l--) { if (gemCount(type, l) > 0) { lv = l; break; } }
  }
  if (!lv) return STR(1545);
  addGem(type, lv, -1);
  it.sockets[idx] = { type: type, level: lv };
  markStatsDirty();
  return null; // 成功
}
// 鑲嵌融合寶石（從 fusedGems 庫存移入插槽）
function socketFusedGem(it, fusedId, index) {
  if (!isFusedGemEnabled(findFusedGem(fusedId))) return STR(1546);
  ensureSockets(it);
  var idx = index == null ? it.sockets.indexOf(null) : index;
  if (!Number.isInteger(idx) || idx < 0 || idx >= it.sockets.length) return STR(1543);
  if (it.sockets[idx] !== null) return STR(1544);
  var fg = removeFusedGem(fusedId);
  if (!fg) return STR(1531);
  it.sockets[idx] = { fused: fg };
  markStatsDirty();
  UI.dirty.gems = true;
  return null;
}

// 取下指定插槽的寶石回到庫存（一般 / 融合皆可）
function unsocketGem(it, idx) {
  if (!it.sockets || !it.sockets[idx]) return false;
  var g = it.sockets[idx];
  if (g.fused) {
    if (!G.player.fusedGems) G.player.fusedGems = [];
    G.player.fusedGems.push(g.fused);
    UI.dirty.gems = true;
  } else {
    addGem(g.type, g.level, 1);
  }
  it.sockets[idx] = null;
  markStatsDirty();
  return true;
}

/* 稀有度擲骰 rollRarity、詞條強度值 rollAffixStrength、詞條數值 affixValue、
   詞條區間 getAffixLimits → js/formula.js §5 / §6 */

// ancientSet：太古位置集合（{索引:true}）。太古改版（2026-07-23）：太古與否只看位置，
// 產出時由 pickAncientPositions 決定、洗煉時沿用原位置；太古位置數值必為滿值。
// 只擲「強度值」不算數值：數值一律由 affixValue 當場算（詞條存檔改造 → formula.js §6），
// 所以這裡不需要裝備等級來算值，rarityIdx 只用於過濾高階詞條池（minR）。
// itemLevel：裝備等級，只用來過濾「等級前不出現」的詞條（AFFIX_LEVEL_GATES → data.js）；
// 不傳（undefined）＝不過濾，呼叫端手上沒有裝備時維持舊行為。
function equipmentAffixPool(rarityIdx, slot, itemLevel) {
  var pool = [];
  for (var k in AFFIX_POOL) {
    var d = AFFIX_POOL[k];
    if (typeof affixIsAllLocked === 'function' && affixIsAllLocked(k)) continue;
    if (d.minR !== undefined && rarityIdx < d.minR) continue;          // 高階詞條限稀有度
    if (d.slots && slot && d.slots.indexOf(slot) < 0) continue;        // 部位專屬詞條
    if (typeof affixAvailableAtLevel === 'function' && !affixAvailableAtLevel(k, itemLevel)) continue;  // 等級前不出現
    pool.push([k, d.weight]);
  }
  return pool;
}
// 整數權重用查表保留 wpick 的右閉區間及亂數恰為 0 的邊界；其他配置走原演算法。
function equipmentWeightTable(pool) {
  var total = 0;
  for (var i = 0; i < pool.length; i++) {
    var w = pool[i][1];
    if (!Number.isSafeInteger(w) || w < 0 || (total += w) > 4096) return null;
  }
  if (!total) return null;
  var table = [pool[0][0]];
  for (var j = 0; j < pool.length; j++) {
    for (var n = 0; n < pool[j][1]; n++) table.push(pool[j][0]);
  }
  return table;
}
// 同一批只共用由配置決定的候選池，抽取、去重與強度仍逐條處理。
function rollAffixes(count, rarityIdx, slot, ancientSet, affixCap, itemLevel, batch, scratch) {
  var pool, table;
  if (batch) {
    var pools = batch.affixes || (batch.affixes = Object.create(null));
    var id = rarityIdx + ':' + slot + ':' + itemLevel;
    var cached = pools[id];
    if (!cached) {
      pool = equipmentAffixPool(rarityIdx, slot, itemLevel);
      cached = pools[id] = { pool: pool, table: equipmentWeightTable(pool) };
    }
    pool = cached.pool;
    table = cached.table;
  } else pool = equipmentAffixPool(rarityIdx, slot, itemLevel);
  var out = scratch || [], length = 0, guard = 0;
  while (length < count && guard++ < 300) {
    var key = table ? table[Math.ceil(Math.random() * (table.length - 1))] : wpick(pool);
    var i = 0;
    while (i < length && out[i].key !== key) i++;
    if (i < length) continue;
    var ancient = !!(ancientSet && ancientSet[length]);
    var roll = ancient ? STRENGTH_ROLL_MAX : rollAffixStrength(affixCap);
    if (out[length]) {
      out[length].key = key; out[length].roll = roll; out[length].ancient = ancient;
    } else out.push({ key: key, roll: roll, ancient: ancient });
    length++;
  }
  out.length = length;
  return out;
}

// 裝備產出時從 n 個詞條位置隨機挑 k 個作為太古位置（回傳 {索引:true}）
function pickAncientPositions(n, k) {
  var idx = [], set = {};
  for (var i = 0; i < n; i++) idx.push(i);
  for (var j = 0; j < k && idx.length; j++) {
    set[idx.splice(Math.floor(Math.random() * idx.length), 1)[0]] = true;
  }
  return set;
}

// scratch 僅供已確定當場拆解的獎勵使用，下一件會覆寫，不能放入佇列、背包或裝備欄。
function makeEquipment(stage, opts, batch, scratch) {
  opts = opts || {};
  var slot = opts.slot || pick(ITEM_TYPES);
  var rarity = (opts.rarity !== undefined) ? opts.rarity : rollRarity(stage, opts.lootBonus);
  rarity = clamp(rarity, 0, RARITIES.length - 1);
  // 裝備等級分段（equipmentTierLevel → formula.js §6）：1~49 關掉 1 級裝、50~99 關掉 50 級裝、100~149 關掉 100 級裝…
  var lvl = equipmentTierLevel(opts.level || stage);
  var r = RARITIES[rarity];
  // 武器：決定武器類型（12 種；opts.weaponType 可指定，否則均等隨機）。
  // 必須先於詞條數決定——雙手武器詞條數 +1（TWO_HAND_BONUS_AFFIXES → data.js）。
  var weaponType = null;
  if (slot === 'weapon') {
    weaponType = (opts.weaponType && WEAPON_TYPES[opts.weaponType]) ? opts.weaponType : pick(Object.keys(WEAPON_TYPES));
  }
  var twoHand = !!(weaponType && WEAPON_TYPES[weaponType].cat === 'twoHand');
  var affixCount = ri(r.affix[0], r.affix[1]) + (twoHand ? TWO_HAND_BONUS_AFFIXES : 0);
  // 幸運值影響太古條數；需偏重高數值的產出流程以 opts.affixCap 明確傳入詞條上限率。
  var luck = 0;
  if (typeof G !== 'undefined' && G && G.player) {
    var pst = getStats();
    luck = pst.luck;
  }
  // 太古詞條：產出時依詞條數量擲骰條數（rollAncientAffixCount → formula.js §6），位置隨機後永久固定。
  // opts.ancientCount 可指定條數（任務獎勵「任意2太古史詩裝備」用；超過詞條數自然截到上限）
  var ancientWant;
  if (typeof opts.ancientCount === 'number') ancientWant = Math.max(0, Math.floor(opts.ancientCount));
  else if (batch) ancientWant = rollAncientAffixCount(affixCount, luck, batch);
  else ancientWant = rollAncientAffixCount(affixCount, luck);
  var ancientSet = pickAncientPositions(affixCount, ancientWant);
  // 即拆仍保留編號序列、名稱、太古位置與所有擲骰，圖示和下一件裝備均不可改變。
  var id;
  if (scratch) nextUidIndex();
  else id = uid();
  var name = RARITY_PREFIX[rarity] + pick(weaponType ? WEAPON_TYPES[weaponType].basenames : SLOT_BASENAMES[slot]);
  var affixes = rollAffixes(affixCount, rarity === 8 ? 6 : rarity, slot, ancientSet, opts.affixCap, lvl, batch, scratch && scratch.affixes);
  var it = scratch || {
    id: id, kind: 'equip', slot: slot, rarity: rarity, level: lvl, name: name, affixes: affixes,
    passive: null, enchant: null, sockets: [], upgrade: 0, rerollCount: 0, synthesized: false, locked: false
  };
  if (scratch) {
    it.slot = slot; it.rarity = rarity; it.level = lvl; it.name = name;
    it.affixes = affixes; it.weaponType = weaponType;
  } else {
    if (weaponType) {
      it.weaponType = weaponType;
      it.weaponAbility = null;
    }
    ensureSockets(it);
  }
  // 達到參數表的最低品質才附帶傳奇特效；候選池沿用各效果的限制。
  if (rarity >= PASSIVE_MIN_RARITY) {
    var passiveKeys;
    if (batch) {
      var passives = batch.passives || (batch.passives = Object.create(null));
      var poolKey = rarity + ':' + slot + ':' + weaponType;
      passiveKeys = passives[poolKey] || (passives[poolKey] = passiveKeysForItem(it));
    } else passiveKeys = passiveKeysForItem(it);
    if (passiveKeys.length) {
      // 只存 key：傳奇特效數值完全由 key + 稀有度決定（passiveValue → formula.js §6）
      var passive = pick(passiveKeys);
      if (!scratch) it.passive = { key: passive };
    }
  }
  return it;
}

/* 附魔威力/數值公式（enchantPower、enchantValueFor）→ js/formula.js §6 */

/* ---- 多附魔欄位 ----
   附魔數量依稀有度（普通 0、精良~獨特 1、史詩~神話 2、創世/神鑄創世 3）。
   舊存檔單附魔（it.enchant）延遲轉換為 it.enchants 陣列。 */
function itemEnchants(it) {
  /* 附魔功能關閉時（data.js ENCHANT_ENABLED）一律視為沒有附魔：屬性、評分、顯示都不計。
     回傳新陣列、不改動 it——it.enchants／舊的 it.enchant 原樣留著，改回 true 即恢復。 */
  if (!ENCHANT_ENABLED) return [];
  if (!it.enchants) {
    it.enchants = it.enchant ? [it.enchant] : [];
    delete it.enchant;
  }
  return it.enchants;
}

/* 對裝備套用附魔：同類附魔取較高值；有空欄位則新增；全滿則覆蓋最後一欄。
   存的是「附魔當下的寶石等級」而非數值（enchantValue → js/formula.js §6），
   所以「取較高」是比算出來的數值——既有那條可能帶變異倍率，不能只比寶石等級。 */
function applyEnchantTo(item, bookKey, gemLevel) {
  if (!ENCHANT_ENABLED) return item;
  var ens = itemEnchants(item);
  var gemLv = Math.max(0, Number(gemLevel) || 0);
  var val = enchantValueFor(item, bookKey, gemLv);
  for (var i = 0; i < ens.length; i++) {
    if (ens[i].key === bookKey) {
      if (val > enchantValue(item, ens[i])) ens[i] = { key: bookKey, gemLv: gemLv };
      return item;
    }
  }
  if (ens.length < enchantCapFor(item)) ens.push({ key: bookKey, gemLv: gemLv });
  else ens[ens.length - 1] = { key: bookKey, gemLv: gemLv };
  return item;
}

/* ---- 手動附魔（裝備介面操作，比照寶石鑲嵌） ---- */
// 物品種類 → 可用附魔類別
function enchantCatForType(type) {
  type = slotTypeOf(type);
  if (type === 'weapon' || type === 'ring' || type === 'gloves' || type === 'wrist') return 'atk';
  if (type === 'amulet' || type === 'boots') return 'util';
  return 'def'; // helmet / shoulder / chest / belt / legs
}
// 附魔：消耗 1 本書 + 精華；同類附魔僅可升級為更高數值。回傳 null=成功
function manualEnchant(it, bookKey) {
  if (!ENCHANT_ENABLED) return STR(1121);
  var e = ENCHANTS[bookKey];
  if (!e) return STR(1122);
  if ((G.player.books[bookKey] || 0) < 1) return STR(1123, e.name);
  var cat = enchantCatForType(it.slot);
  if (e.cat !== cat) {
    var catNames = { atk: STR(71), def: STR(72), util: STR(1124) };
    return STR(1125, SLOT_INFO[it.slot].name, catNames[cat]);
  }
  if (G.player.essence < ENCHANT_ESSENCE_COST) return STR(1126, ENCHANT_ESSENCE_COST);
  var ens = itemEnchants(it);
  var same = null;
  for (var i = 0; i < ens.length; i++) if (ens[i].key === bookKey) { same = ens[i]; break; }
  if (same) {
    if (enchantValueFor(it, bookKey, 0) <= enchantValue(it, same)) return STR(1127);
  } else if (ens.length >= enchantCapFor(it)) {
    return STR(1128);
  }
  G.player.books[bookKey]--;
  G.player.essence -= ENCHANT_ESSENCE_COST;
  applyEnchantTo(it, bookKey, 0);
  G.factory.stats.enchanted++;
  markStatsDirty();
  UI.dirty.equip = true; UI.dirty.inv = true; UI.dirty.header = true;
  return null;
}
// 取下附魔：返還 1 本附魔書（精華不退）
function removeEnchantAt(it, idx) {
  if (!ENCHANT_ENABLED) return false;
  var ens = itemEnchants(it);
  var en = ens[idx];
  if (!en) return false;
  ens.splice(idx, 1);
  G.player.books[en.key] = (G.player.books[en.key] || 0) + 1;
  markStatsDirty();
  UI.dirty.equip = true; UI.dirty.inv = true; UI.dirty.header = true;
  return true;
}

/* 強化倍率 upgradeMult、戰力評分 itemScore（含 SCORE_WEIGHTS 權重表）、
   分解產出 salvageResult → js/formula.js §6 */

function rerollResourceError(cost) {
  var missing = [];
  if (G.player.gold < cost.gold) missing.push(STR(73, fmt(cost.gold)));
  if (G.player.essence < cost.essence) missing.push(STR(1129, cost.essence));
  return missing.length ? STR(1130, missing.join('、')) : null;
}
function consumeRerollResources(cost) {
  G.player.gold -= cost.gold;
  G.player.essence -= cost.essence;
  // 任務進度：累計洗煉次數。整件洗與單條洗都經過這裡，各計 1 次
  if (G.factory && G.factory.stats) G.factory.stats.rerolled = (G.factory.stats.rerolled || 0) + 1;
}

// 傳奇數值由 passiveValue 讀固定基礎值；裝備參數僅保留呼叫相容。
function passiveLine(it, p) {
  var d = PASSIVE_POOL[p.key];
  var val = passiveValue(it, p);
  var desc = d.desc.replace(/\{v\}/g, fmt1(val));
  if (d.fx && d.fx.stagger) desc = desc.replace('{tick}', fmt1(val / d.fx.stagger.sec));
  return '【' + d.name + '】' + desc;
}

/* 裝備上殘留、實際不生效的傳奇特效後綴（AI_RULES 8.3：顯示與計算一致）：
   舊版停用（js/data.js LEGACY_LEGENDARY_DISABLED，閘門在 legendary.js legendaryHas）、
   符文真言專屬（RUNEWORD_ONLY_LEGENDARY，formula.js 聚合時略過裝備自身的同名詞條）。生效的特效回傳 ''。 */
function passiveInactiveNote(key) {
  if (typeof LEGACY_LEGENDARY_DISABLED !== 'undefined' && LEGACY_LEGENDARY_DISABLED[key]) return STR(2419);
  if (typeof RUNEWORD_ONLY_LEGENDARY !== 'undefined' && RUNEWORD_ONLY_LEGENDARY[key]) return STR(2420);
  return '';
}

// it：附魔數值需要裝備等級與稀有度才能算（enchantValue → js/formula.js §6）
function enchantLine(it, en) {
  var e = ENCHANTS[en.key];
  var raw = enchantValue(it, en);
  var val = en.key === 'loot' ? effectiveDropRateEffect(raw) : raw;
  // 六系抗性附魔＝獨立乘區，顯示為「XX屬性抗性額外+N%」
  if (ENCHANT_RES_MAP[en.key]) {
    return STR(1131, e.emoji, e.name.replace('抗性', '屬性抗性'), pctStr(val));
  }
  var vs = (e.cat === 'atk') ? '+' + fmt(val) : '+' + pctStr(val);
  return e.emoji + ' ' + e.name + ' ' + vs;
}

/* 物品完整說明 HTML。

   ⚠️ 這是**純函式**：不得讀取 G，也不得改動傳入的物品。
   主執行緒（Worker 架構下沒有 G）與 Worker 兩邊都要能呼叫，讀 G 會讓 ui.js 用不了它，
   而 ui.js 用不了它的結果，就是那邊再長出一份簡化重寫的第二套實作，然後兩份慢慢分歧。

   洗煉模式只渲染屬性選取，費用與執行按鈕由 UI 裝備操作列處理。 */
function itemSocketHTML(it, mode) {
  var sockets = Array.isArray(it.sockets) ? it.sockets : [];
  var h = '<div class="it-sockets">' + (mode ? '' : '<div class="it-sockets-title">' + STR(1132) + '</div>');
  for (var si = 0; si < sockets.length; si++) {
    var g = sockets[si], text;
    var socketMult = divineSocketMultiplier(it, si);
    if (g && g.fused) text = (si + 1) + '. ' + fusedGemIconHTML(g.fused, 'gi-inline') + ' ' + esc(STR(1133, g.fused.stats.map(function (s) { var def = GEM_TYPES[s.type], v = fusedStatValue(s) * socketMult; return def.statName + ' +' + (def.pct ? pctStr(v) : fmt(v)); }).join('、')));
    else if (g && GEM_TYPES[g.type]) {
      var gt = GEM_TYPES[g.type];
      text = '<span class="sk-name">' + (si + 1) + '. ' + gemIconHTML(g.type, g.level, 'gi-inline') + ' ' + esc(GEM_NAMES[g.level] + gt.name) + '</span>' +
        '<span class="sk-val">' + esc(gt.statName.replace('%', '')) + ' +' +
        (gt.pct ? pctStr(gemStatValue(g.type, g.level) * socketMult) : fmt(gemStatValue(g.type, g.level) * socketMult)) + '</span>';
    } else text = STR(1134, (si + 1));
    var cls = 'socket ' + (socketMult > 1 ? 'sacred-socket ' : '') + (g ? 'filled' + (g.fused ? ' fused-socket' : '') : 'empty');
    if (mode) {
      h += '<div class="' + cls + ' socket-row' + (mode.selIdx === si ? ' is-socket-selected' : '') + '">' +
        '<button type="button" class="socket-pick" data-socket-pick="' + si + '" aria-pressed="' + (mode.selIdx === si) + '"' +
        (mode.pending ? ' disabled' : '') + '>' + text + '</button>';
      if (g) h += '<button type="button" class="socket-remove" data-socket-remove="' + si + '" aria-label="' + STR(1135, (si + 1)) + '"' + (mode.pending ? ' disabled' : '') + '>' + STR(74) + '</button>';
      h += '</div>';
    } else {
      h += '<span class="' + cls + '">' + text + '</span>';
    }
  }
  if (!sockets.length) h += '<div class="equip-material-empty">' + STR(1136) + '</div>';
  return h + '</div>';
}

/* 符文石圖（js/runeword_data.js 的 runeStoneSrc）。cls＝各處用來定尺寸與位置的 class。
   主執行緒的符文頁、裝備符文面板、背包角標與裝備詳情共用這一個入口。 */
function runeStoneHTML(id, cls) {
  if (!RUNE_BY_ID[id]) return '';
  return '<img class="rune-stone' + (cls ? ' ' + cls : '') + '" src="' + runeStoneSrc(id) + '" alt="" draggable="false" decoding="async">';
}

/* 符文孔區塊（取代原本附魔欄位的位置；符文與符文真言 → js/runeword.js）。
   純函式（不讀 G、不改 it）。mode＝符文鑲嵌頁（與 itemSocketHTML 的 mode 同形，{ selIdx, pending, draft }）：
   每孔變成可選取的列（data-socket-pick）；已刻印的符文右側是「抹除」（data-rune-erase，提示列出費用，符文退回符文庫）；
   draft＝{ 孔索引: 符文id }，還沒刻印的暫放符文，列上是「取消」（data-rune-undraft），按下方「刻印」才真的鑲上；省略 mode 時只是唯讀顯示。
   構成目前符文真言的那幾顆，圖示底下有旋轉光暈（.rs-halo）。
   符文真言成形時列出名稱與全部效果；未成形時不給任何提示（不說差哪幾顆，讓玩家自己探索）。
   沒有符文孔的裝備（普通品質）：唯讀顯示不輸出任何東西；鑲嵌頁輸出一行說明。 */
function itemRuneHTML(it, mode) {
  if (typeof rwSlots !== 'function') return '';
  var slots = rwSlots(it);
  if (!slots.length) {
    return mode ? '<div class="it-sockets it-runes"><div class="equip-material-empty">' + STR(1642, rwRegularMaxSlots()) + '</div></div>' : '';
  }
  var rwAct = rwActiveWord(it);
  var filled = slots.filter(Boolean).length;
  var h = '<div class="it-sockets it-runes">' + (mode ? '' : '<div class="it-sockets-title">' + STR(1643, filled, slots.length) + '</div>');
  for (var i = 0; i < slots.length; i++) {
    var id = slots[i];
    var draftId = (!id && mode && mode.draft && mode.draft[i] && RUNE_BY_ID[mode.draft[i]]) ? mode.draft[i] : null;
    var shown = id || draftId;
    var inWord = !!id && !!rwAct && i >= rwAct.start && i < rwAct.start + rwAct.word.runes.length;
    var icon = runeStoneHTML(shown, 'rs-row');
    if (inWord) icon = '<span class="rs-halo">' + icon + '</span>';
    var text = shown
      ? '<span class="sk-name">' + (i + 1) + '. ' + icon + ' ' + esc(runeLabel(shown)) + '</span>' +
        '<span class="sk-val">' + esc(rwRuneStatLine(it, shown)) + '</span>'
      : STR(1644, (i + 1));
    var cls = 'socket ' + (shown ? 'filled rune-socket' + (inWord ? ' runeword-socket' : '') + (draftId ? ' is-draft' : '') : 'empty');
    if (!mode) {
      h += '<span class="' + cls + '">' + text + '</span>';
      continue;
    }
    h += '<div class="' + cls + ' socket-row' + (mode.selIdx === i ? ' is-socket-selected' : '') + '">' +
      '<button type="button" class="socket-pick" data-socket-pick="' + i + '" aria-pressed="' + (mode.selIdx === i) + '"' +
      (mode.pending ? ' disabled' : '') + '>' + text + '</button>';
    if (id) {
      var cost = runeEraseCost(it, id);
      h += '<button type="button" class="socket-remove" data-rune-erase="' + i + '" aria-label="' + STR(1645, (i + 1)) + '" data-tip="' + esc(STR(1646, runeEraseCostText(cost))) + '"' + (mode.pending ? ' disabled' : '') + '>' + STR(75) + '</button>';
    } else if (draftId) {
      h += '<button type="button" class="socket-remove" data-rune-undraft="' + i + '" aria-label="' + STR(1647, (i + 1)) + '"' + (mode.pending ? ' disabled' : '') + '>' + STR(76) + '</button>';
    }
    h += '</div>';
  }
  if (rwAct) {
    h += '<div class="it-runeword" style="--rw-c:' + RUNEWORD_TIER_COLORS[rwAct.word.tier] + '"><div class="it-runeword-name">' + STR(1648, esc(rwAct.word.name)) + '<span class="it-runeword-tier">' + esc(RUNEWORD_TIER_NAMES[rwAct.word.tier]) + '</span></div>';
    rwDescribeEntries(rwAct.word, it).forEach(function (e) {
      h += '<div class="it-runeword-line"' + (e.color ? ' style="color:' + e.color + '"' : '') + '>' + esc(e.text) + '</div>';
    });
    h += '</div>';
  }   // 沒成形時不給任何提示：符文真言要玩家自己探索
  return h + '</div>';
}

/* 裝備功能與懸停詳情共用標題，僅讀取傳入的物品與選項。 */
function itemHeaderHTML(it, opts) {
  opts = opts || {};
  var showAffixReroll = opts.showAffixReroll !== false;
  var r = RARITIES[it.rarity];
  var levelRarity = RARITIES[equipmentLevelRarityIndex(it.level)] || r;
  var curScore = itemScore(it);

  // 詞條池內容保留為隱藏模板，點擊按鈕時會搬到 body 層的獨立浮層，避免被詳情捲軸裁切。
  var poolHtml = '<div class="it-pool-box" aria-hidden="true">';
  poolHtml += '<div class="it-pool-title">' + STR(1137) + '</div>';
  for (var k in AFFIX_POOL) {
    var d = AFFIX_POOL[k];
    if (typeof affixIsAllLocked === 'function' && affixIsAllLocked(k)) continue;
    if (d.minR !== undefined && it.rarity < d.minR) continue;
    if (d.slots && d.slots.indexOf(it.slot) < 0 && d.slots.indexOf('all') < 0) continue;
    if (typeof affixAvailableAtLevel === 'function' && !affixAvailableAtLevel(k, it.level)) continue;   // 等級前不出現
    var reqRarity = d.minR ? ' <span style="font-size:10.5px;color:' + RARITIES[d.minR].color + '">(' + RARITIES[d.minR].name + '+)</span>' : '';

    var baseVal = affixBaseValue(k, it.level, it.rarity);
    if (typeof isTwoHandItem === 'function' && isTwoHandItem(it)) baseVal *= TWO_HAND_AFFIX_VALUE_MULT;
    var vMin = baseVal * 0.8;
    var vMax = baseVal * AFFIX_MAX_VALUE_MULT;
    var strMin = d.pct ? Math.round(vMin * 10) / 10 + '%' : Math.round(vMin);
    var strMax = d.pct ? Math.round(vMax * 10) / 10 + '%' : Math.round(vMax);

    poolHtml += '<div class="it-pool-item" style="display:flex; justify-content:space-between; gap:12px;">' +
      '<span>• ' + d.name + reqRarity + '</span>' +
      '<span style="color:#71717a; font-size:11.5px; font-family:monospace;">[' + strMin + ' ~ ' + strMax + ']</span>' +
      '</div>';
  }
  poolHtml += '</div>';

  var wdet = (typeof weaponDef === 'function') ? weaponDef(it) : null; // 武器類型（非武器＝null）
  var lockBtnHtml = '<button type="button" class="btn btn-it-lock' + (it.locked ? ' locked' : '') + '" data-act="lock" title="' + (it.locked ? STR(1138) : STR(1139)) + '" aria-label="' + (it.locked ? STR(1140) : STR(1141)) + '">' +
    '<svg viewBox="0 0 24 24" class="it-lock-svg" aria-hidden="true">' +
    '<rect x="4" y="10" width="16" height="12" rx="2" ry="2"></rect>' +
    '<path d="' + (it.locked ? 'M7 10V7a5 5 0 0 1 10 0v3' : 'M7 10V7a5 5 0 0 1 9.5-2.2') + '"></path>' +
    '</svg>' +
    '</button>';
  var headActionsHtml = '<span class="it-head-actions">' +
    (opts.isEquipped ? STR(1142) : '') +
    lockBtnHtml +
    (showAffixReroll ? '<button type="button" class="btn-it-pool" data-affix-pool-toggle aria-label="' + STR(1143) + '">!</button>' + poolHtml : '') +
    '</span>';

  var h = '<div class="it-name" style="position:relative; color:' + r.color + '">' +
    (equipIconFile(it) ? '<img class="it-name-icon" src="images/' + equipIconFile(it) + '" alt="">' : (wdet ? wdet.emoji : SLOT_INFO[it.slot].emoji) + ' ') + esc(it.name) +
    (it.upgrade ? ' <span class="it-up' + ((opts && opts.justUpgraded) ? ' upgrade-pop' : '') + '">+' + it.upgrade + '</span>' : '') +
    (it.synthesized ? ' ' + STR(1144) : '') +
    headActionsHtml +
    '</div>';

  var rarityLabel = '<span class="it-rarity" style="--item-rarity-color:' + r.color + '">' + esc(r.name) + '</span>';
  var typeLabel = typeof itemTypeLabel === 'function' ? itemTypeLabel(it) : SLOT_INFO[it.slot].name;
  h += '<div class="it-sub"><span>' + STR(1145, rarityLabel, typeLabel) +
    '<span class="it-level" style="color:' + levelRarity.color + '">' + STR(1146, it.level) + '</span>';
  return '' + h + '</span>' + STR(1147, fmt(curScore)) + '</div>';
}

function itemDetailHTML(it, cmp, opts) {
  cmp = null; // 裝備比較改版：不再在單個 tips 中進行屬性差值比較
  opts = opts || {};
  var h = itemHeaderHTML(it, opts);
  if (opts.socket && opts.socket.active) return '<div class="equip-socket-header">' + h + '</div><div class="equip-socket-page">' + itemSocketHTML(it, opts.socket) + '</div>';
  var showAffixReroll = opts.showAffixReroll !== false;
  /* selIdx 是 it.affixes 的索引；洗完保留選取位置，執行入口在下方操作列。 */
  var reroll = opts.reroll || null;
  var rerollActive = !!(reroll && reroll.active);
  var rerollSelIdx = rerollActive ? reroll.selIdx : -1;

  h += '<div class="it-affixes' + (rerollActive ? ' is-reroll-mode' : '') + '">';
  var um = upgradeMult(it);
  var curMap = {};
  for (var i = 0; i < it.affixes.length; i++) {
    var a = it.affixes[i], av = affixValue(it, a);
    curMap[a.key] = (curMap[a.key] || 0) + (a.key === 'loot' ? effectiveDropRateEffect(av) : av) * um;
  }
  var cmpMap = {};
  if (cmp) {
    var cum = upgradeMult(cmp);
    for (var i = 0; i < cmp.affixes.length; i++) {
      var a = cmp.affixes[i], cav = affixValue(cmp, a);
      cmpMap[a.key] = (cmpMap[a.key] || 0) + (a.key === 'loot' ? effectiveDropRateEffect(cav) : cav) * cum;
    }
  }

  var processedKeys = {};
  for (var i = 0; i < it.affixes.length; i++) {
    var k = it.affixes[i].key;
    if (processedKeys[k]) continue;
    processedKeys[k] = true;
    var vCur = curMap[k];
    var vCmp = cmpMap[k] || 0;
    var def = AFFIX_POOL[k];
    if (!def) continue;   // 已從參數表下架的詞條：不渲染（數值仍以凍結值計入屬性與評分）
    var name = esc(def.name.replace('%', ''));

    var limits = getAffixLimits(k, it.level, it.rarity, it);
    // 滿值高亮改看強度值（精確判定，不再靠 0.01 容差比對數值）；太古位置恆視為滿值
    var isMax = !!it.affixes[i].ancient || (Number(it.affixes[i].roll) || 0) >= STRENGTH_ROLL_MAX;
    var limitMult = k === 'loot' ? DROP_RATE_EFFECT_MULT : 1;
    var minDisplay = def.pct ? pctStr(limits.min * um * limitMult) : fmt(limits.min * um * limitMult);
    var maxDisplay = def.pct ? pctStr(limits.max * um * limitMult) : fmt(limits.max * um * limitMult);
    var isImprinted = it.imprint && !it.imprint.inactive && it.imprint.index === i && (it.imprint.kind === 'sacredAffix' || it.imprint.kind === 'ancientAffix');
    var isAncient = !!it.affixes[i].ancient || !!isImprinted;
    var limitTip = isAncient
      ? STR(1148)
      : STR(1149, minDisplay, maxDisplay);

    var forgedClass = isAncient ? ancientForgeAffixClass(it.affixes[i].ancientForgeOrder) : '';
    var valColor = forgedClass ? 'var(--ancient-forge-color)' : isImprinted ? '#60a5fa' : isMax ? '#fbbf24' : '';
    var valHtml = '<span' + (valColor ? ' style="color:' + valColor + ';font-weight:bold"' : '') + '>' + (def.pct ? pctStr(vCur) : fmt(vCur)) + '</span>';

    var rrSelected = rerollActive && i === rerollSelIdx;

    var diffStr = '';
    if (vCmp !== 0) {
      var diff = vCur - vCmp;
      if (Math.abs(diff) > 0.05) {
        if (diff > 0) diffStr = ' <span style="color: #4ade80">↑' + (def.pct ? pctStr(diff) : fmt(diff)) + '</span>';
        else diffStr = ' <span style="color: #fca5a5">↓' + (def.pct ? pctStr(-diff) : fmt(-diff)) + '</span>';
      }
    }

    var lineStyle = isImprinted ? 'color:#60a5fa;' : (vCmp === 0 && cmp && !isAncient) ? 'color: #4ade80;' : '';
    var catClass = ' afx-' + affixCat(k);   // 詞條分類分色（基礎紫/進攻粉/防禦青/功能綠）
    if (isAncient) catClass += ' ancient-affix';
    if (isImprinted) catClass += ' sacred-affix';
    catClass += forgedClass;
    var marker = isAncient ? '<span class="ancient-star" aria-label="' + STR(1150) + '">✡</span>' : '◆';
    if (showAffixReroll) {
      var rowClass = rerollActive ? ' is-reroll-pickable' + (rrSelected ? ' is-reroll-selected' : '') : '';
      h += '<div class="it-affix-row it-affix' + catClass + rowClass + '" style="' + lineStyle + '">' +
        '<div class="it-affix-text"' + (rerollActive ? ' data-reroll-pick="' + i + '"' : '') + '><span class="act-btn-tooltip" style="cursor:help;" data-tip="' + esc(limitTip) + '"><span class="afx-label">' + marker + ' ' + name + '</span><span class="afx-val">+' + valHtml + '</span></span>' +
        diffStr + '</div></div>';
    } else {
      h += '<div class="it-affix' + catClass + '" style="' + lineStyle + '"><span class="act-btn-tooltip" style="cursor:help;" data-tip="' + esc(limitTip) + '"><span class="afx-label">' + marker + ' ' + name + '</span><span class="afx-val">+' + valHtml + '</span></span>' +
        diffStr + '</div>';
    }
  }
  if (cmp) {
    for (var i = 0; i < cmp.affixes.length; i++) {
      var k = cmp.affixes[i].key;
      if (processedKeys[k]) continue;
      processedKeys[k] = true;
      var vCmp = cmpMap[k];
      var def = AFFIX_POOL[k];
      var name = esc(def.name.replace('%', ''));
      var cmpMarker = cmp.affixes[i].ancient ? '<span class="ancient-star">✡</span>' : '◆';
      h += '<div class="it-affix' + (cmp.affixes[i].ancient ? ' ancient-affix' : '') + '" style="color: #f87171; text-decoration: line-through;">' + cmpMarker + ' ' + name + ' -' + (def.pct ? pctStr(vCmp) : fmt(vCmp)) + '</div>';
    }
  }
  h += '</div>';

  var passive = it.rarity >= PASSIVE_MIN_RARITY ? it.passive : null;
  var cmpPassive = cmp && cmp.rarity >= PASSIVE_MIN_RARITY ? cmp.passive : null;
  if (cmpPassive && (!passive || passive.key !== cmpPassive.key)) {
    h += '<div class="it-passive" style="color: #f87171; text-decoration: line-through;">' + esc(passiveLine(cmp, cmp.passive)) + '</div>';
  }
  if (passive) {
    var inactiveNote = passiveInactiveNote(it.passive.key);
    if (inactiveNote) {
      h += '<div class="it-passive it-passive-inactive" style="color: #6b7280">' + esc(passiveLine(it, it.passive) + inactiveNote) + '</div>';
    } else if (equippedPassiveRepeated(it, opts.equipment, opts.asuraOn)) {
      h += '<div class="it-passive it-passive-repeated" style="color: #6b7280">' + esc(passiveLine(it, it.passive) + STR(2145)) + '</div>';
    } else if (!cmp) {
      h += '<div class="it-passive">' + esc(passiveLine(it, it.passive)) + '</div>';
    } else if (!cmpPassive || cmpPassive.key !== it.passive.key) {
      h += '<div class="it-passive">' + esc(passiveLine(it, it.passive)) + '</div>';
    } else {
      h += '<div class="it-passive">' + esc(passiveLine(it, it.passive)) + '</div>';
    }
  }

  if (it.imprint) {
    var ip = it.imprint;
    h += '<div class="it-imprint" style="color:#60a5fa">' + esc(STR(2177, STR(2178 + ['sacredAffix','ancientAffix','sacredSocket','extraAffix','extraAncient','legendary','refund'].indexOf(ip.kind), DIVINE_FORGE.refundRate * 100))) + '</div>';
    if (ip.affix && AFFIX_POOL[ip.affix.key]) {
      var def = AFFIX_POOL[ip.affix.key], value = affixValue(it, ip.affix) * um;
      var ipForgedClass = ip.affix.ancient ? ancientForgeAffixClass(ip.affix.ancientForgeOrder) : '';
      h += '<div class="it-imprint' + ipForgedClass + '" style="color:#60a5fa">' + (ipForgedClass ? '<span class="ancient-star">✡</span> ' : '') + esc(def.name) + ' +' + (def.pct ? pctStr(value) : fmt(value)) + '</div>';
    }
    if (ip.passive && it.rarity >= PASSIVE_MIN_RARITY) {
      var ipInactiveNote = passiveInactiveNote(ip.passive.key);
      h += ipInactiveNote
        ? '<div class="it-imprint it-passive-inactive" style="color: #6b7280">' + esc(passiveLine(it, ip.passive) + ipInactiveNote) + '</div>'
        : '<div class="it-imprint" style="color:var(--ancient-affix-color)">' + esc(passiveLine(it, ip.passive)) + '</div>';
    }
  }

  // 附魔與寶石區塊可移至裝備頁右側；懸停提示仍保留完整效果。
  if (!rerollActive && opts.showEnhancements !== false) {
    // 附魔（多欄位，數量依稀有度）
    var itEns = itemEnchants(it);
    var cmpEns = cmp ? itemEnchants(cmp) : [];
    var cmpEnMap = {};
    cmpEns.forEach(function (ce) { cmpEnMap[ce.key] = enchantValue(cmp, ce); });
    var itEnKeys = {};
    itEns.forEach(function (en2) { itEnKeys[en2.key] = true; });
    // 對方有而自己沒有的附魔（劃線顯示）
    cmpEns.forEach(function (ce) {
      if (!itEnKeys[ce.key] && ENCHANTS[ce.key]) {
        h += '<div class="it-enchant" style="color: #f87171; text-decoration: line-through;">' + esc(enchantLine(cmp, ce)) + '</div>';
      }
    });
    itEns.forEach(function (en, enIdx) {
      var e = ENCHANTS[en.key];
      if (!e) return;
      if (!cmp) {
        var canRemove = !!(opts.enchant && opts.enchant.active);
        var removeAttrs = canRemove ? ' data-enchant-remove="' + enIdx + '" data-tip="' + STR(1152) + '"' : '';
        h += '<div class="it-enchant' + (canRemove ? ' removable' : '') + '"' + removeAttrs + '>' + esc(enchantLine(it, en)) + '</div>';
      } else if (!(en.key in cmpEnMap)) {
        h += '<div class="it-enchant" style="color: #4ade80">' + esc(enchantLine(it, en)) + '</div>';
      } else {
        var ediff = enchantValue(it, en) - cmpEnMap[en.key];
        var ediffStr = '';
        if (Math.abs(ediff) > 0.05) {
          var dfStr = (e.cat === 'atk') ? fmt(Math.abs(ediff)) : pctStr(Math.abs(ediff));
          ediffStr = ediff > 0
            ? ' <span style="color: #4ade80">↑' + dfStr + '</span>'
            : ' <span style="color: #f87171">↓' + dfStr + '</span>';
        }
        var env = enchantValue(it, en);
        var vs = (e.cat === 'atk') ? '+' + fmt(env) : '+' + pctStr(env);
        h += '<div class="it-enchant">' + e.emoji + ' ' + esc(e.name) + ' ' + vs + ediffStr + '</div>';
      }
    });

    // 符文孔：接在附魔原本的位置（附魔功能關閉後，上面的附魔迴圈不會輸出任何東西）
    h += itemRuneHTML(it, null);

    /* 寶石插槽。
       這裡刻意不呼叫 ensureSockets(it)——渲染函式不該改狀態。鑲孔補齊已由 Worker 在
       開機與讀檔時統一處理（sim.worker.js 的 backfillItemSockets），在這裡再補一次，
       碰到的還是 UI 端的快照複本，改了也不會回到權威狀態，只是白費而且誤導。 */
    if (Array.isArray(it.sockets) && it.sockets.length) h += itemSocketHTML(it, null);
  }
  return h;
}

/* ---- 裝備洗煉（隨機重骰所有詞條；費用公式 rerollCost → js/formula.js §7） ---- */
// 回傳 null=成功，否則錯誤訊息
function rerollItemAffixes(it) {
  var cost = rerollCost(it);
  var err = rerollResourceError(cost);
  if (err) return err;
  consumeRerollResources(cost);
  it.rerollCount = (Number(it.rerollCount) || 0) + 1;
  var affixCap = getStats().affixCap;
  // 太古位置永久固定：洗煉沿用原太古位置（必滿值換種類），非太古位置永不洗出太古
  var ancientSet = {};
  var forgedOrders = it.affixes.map(function (a) { return a.ancientForgeOrder; });
  for (var ai = 0; ai < it.affixes.length; ai++) {
    if (it.affixes[ai].ancient) ancientSet[ai] = true;
  }
  it.affixes = rollAffixes(it.affixes.length, it.rarity, it.slot, ancientSet, affixCap, it.level);
  it.affixes.forEach(function (a, i) { if (a.ancient && forgedOrders[i]) a.ancientForgeOrder = forgedOrders[i]; });
  markStatsDirty();
  UI.dirty.header = true; UI.dirty.equip = true; UI.dirty.inv = true;
  return null;
}

// 單獨重骰某一個屬性的種類與數值；太古位置維持太古（必滿值，只換種類）
function rerollSingleAffix(it, affixKey) {
  var cost = rerollCost(it);
  var err = rerollResourceError(cost);
  if (err) return err;

  var targetIdx = -1;
  var used = {};
  for (var i = 0; i < it.affixes.length; i++) {
    if (it.affixes[i].key === affixKey) {
      targetIdx = i;
    } else {
      used[it.affixes[i].key] = true;
    }
  }
  if (targetIdx < 0) return STR(1153);

  var pool = [];
  for (var k in AFFIX_POOL) {
    var d = AFFIX_POOL[k];
    if (typeof affixIsAllLocked === 'function' && affixIsAllLocked(k)) continue;
    if (d.minR !== undefined && it.rarity < d.minR) continue;
    if (d.slots && it.slot && d.slots.indexOf(it.slot) < 0) continue;
    if (typeof affixAvailableAtLevel === 'function' && !affixAvailableAtLevel(k, it.level)) continue;   // 等級前不出現
    if (used[k]) continue;
    pool.push([k, d.weight]);
  }

  if (pool.length === 0) return STR(1154);

  consumeRerollResources(cost);
  it.rerollCount = (Number(it.rerollCount) || 0) + 1;

  var affixCap = getStats().affixCap;
  var newKey = wpick(pool);
  // 太古與否只看位置：太古位置洗煉必為滿值、只變換詞條種類；非太古位置永不洗出太古
  var isAncient = !!it.affixes[targetIdx].ancient;
  var forgedOrder = it.affixes[targetIdx].ancientForgeOrder;
  it.affixes[targetIdx] = {
    key: newKey,
    roll: isAncient ? STRENGTH_ROLL_MAX : rollAffixStrength(affixCap),
    ancient: isAncient
  };
  if (isAncient && forgedOrder) it.affixes[targetIdx].ancientForgeOrder = forgedOrder;

  markStatsDirty();
  UI.dirty.header = true; UI.dirty.equip = true; UI.dirty.inv = true;
  return null;
}

// 自動機組零件生成（node 未指定時「依節點均衡」挑選，避免分解零件過多稀釋合成零件）
function makePart(tier, node) { return null; }
function partDesc(p) {
  // 小於 1 的機率值保留兩位小數（如 0.15%），其餘一位
  var val = effectivePartEffectValue(p.key, partValue(p));
  var vs = (val < 1) ? String(Math.round(val * 100) / 100) : fmt1(val);
  return PART_TYPES[p.key].desc.replace('{v}', vs);
}
