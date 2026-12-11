'use strict';
if (typeof STR !== 'function') { var STR = function (id) { return '[#' + id + ']'; }; } // STR 安全網：單檔載入時的備援，真正的實作在 js/strings.js
/* ============ 狀態系統（Status） ============
   技能／狀態分工（2026-08-11 技能及狀態改造）：
     - 技能（js/skills2.js）＝「一次性效果」：本體傷害、治療、護盾、法力…施放當下結算完畢。
     - 狀態（本檔）＝「有持續時間的效果」：持續傷害、持續回復、控場、增益／減益。
   例：火球術 ＝ 一次性魔法火屬性傷害 ＋「燃燒」狀態（火屬性持續傷害）。

   ---- 唯一定義來源 ----
   所有狀態的身分（ID／名稱／圖標）與行為（效果／傷害／持續時間／作用間隔）一律寫在下方
   STATUS 表；表由 config/Excel/Status.xlsx ↔ config/CSV/Status.csv 撥離管理
   （→ tools/config_tables.cjs SCHEMAS.Status，與其他六表同一顆「套用參數.bat」）。
   程式端不得再有第二份狀態定義：UI 的圖示與名稱、戰鬥日誌、技能說明文字全部讀這張表。

   ---- 技能如何引用狀態 ----
   新版技能（Skills2 表）以「我方狀態／敵方狀態」欄引用狀態表的狀態ID，
   授予入口一律是 applyStatus；狀態表定義預設值，技能端可覆寫效果值與持續時間。

   ---- 物理儲存 ----
   狀態實例仍存放在實體既有的三個容器（dots／buffs／effects），但一律由本檔的
   applyStatus 寫入，且每筆實例都帶 sid 指回狀態表；容器只是「索引」，不是第二套系統。
   低階寫入器 applyDot／applyBuff／applyEffect 留在 js/combat.js（控場遞減、無敵免疫等
   戰鬥規則在那裡），本檔負責「狀態是什麼、數值多少、多久跳一次」。 */

/* 作用間隔預設值：狀態表沒填時採用。0＝不分段（連續結算，等同改造前的行為）。 */
var STATUS_DEFAULT_INTERVAL = 1;

/* ---- 狀態表（撥離：config/CSV/Status.csv → 本字面值） ----
   欄位語意：
     name        狀態名稱（戰鬥日誌與 UI 顯示）
     icon        狀態圖標
     kind        狀態分類：buff＝增益／debuff＝減益／ctrl＝控場（決定 UI 配色與淨化範圍）
     effect      狀態效果：dot＝持續傷害／hot＝持續回復／stat＝屬性增減／ctrl＝行動限制／shield＝吸收護盾
     key         效果鍵值：stat→增益鍵（atkUp…）；ctrl→效果鍵（stun/slow/invuln）；hot→hot；shield→shield；dot 留空
     elem        傷害屬性（fire/ice/lightning/poison/light/dark；空＝無屬性）
     dmgSource   傷害來源：skill＝占技能傷害%／maxHp＝占最大生命%（護盾＝占施法者最大生命%）／value＝直接數值
     dmg         狀態傷害：每次作用的量，依 dmgSource 解讀（stat/ctrl 不使用）
     capStat     傷害上限參照屬性（空＝無上限），capMult＝倍率；上限＝施法者該屬性 × 倍率
     val         效果數值：stat 的增減幅度%（dot/hot/ctrl 不使用）
     dur         持續時間（秒）
     interval    作用間隔時間（秒）；0＝不分段
     stack       疊加規則：refresh＝重新計時（後蓋前）／strongest＝取高並重新計時／
                 stack＝疊層（單層值取高、層數 +1 至上限，實際效果＝單層值 × 層數）
     maxStacks   最大疊層（stack 規則用；其餘規則填 1）
     desc        說明

   ---- 設計文檔的 buff 規則 → 本表 stack 欄（2026-08-17 文檔補列）----
     重上：持續時間內再次獲得同一個 buff，時間重計                 → refresh
     疊加：特定 buff 可疊次數，每次疊加時次數 +1 且時間重計         → stack（maxStacks 為上限）
     取代：同類型但強度不同的 buff（緩速 -30% ／ -50%），
           新的覆蓋舊的、時間重計，除非技能特別說明可並存          → refresh（後蓋前，不比大小）
   ⚠️ strongest（取高並重新計時）不在文檔的三條規則內，是既有持續傷害的歷史行為；
      本次不更動既有狀態的疊加規則（會改動已調校完成的數值），新增狀態一律依上表選規則。 */
var STATUS = {
  bleed: { name: '流血', icon: '🩸', kind: 'debuff', effect: 'dot', key: '', elem: '', dmgSource: 'skill', dmg: 25, capStat: '', capMult: 0, val: 0, dur: 5, interval: 1, stack: 'strongest', maxStacks: 1, desc: '傷口持續失血，每次作用造成技能傷害的一部分。' },
  burn: { name: '燃燒', icon: '🔥', kind: 'debuff', effect: 'dot', key: '', elem: 'fire', dmgSource: 'skill', dmg: 20, capStat: '', capMult: 0, val: 0, dur: 4, interval: 1, stack: 'strongest', maxStacks: 1, desc: '火焰持續灼燒，每次作用造成火屬性傷害。' },
  poison: { name: '中毒', icon: '☠️', kind: 'debuff', effect: 'dot', key: '', elem: 'poison', dmgSource: 'skill', dmg: 40, capStat: '', capMult: 0, val: 0, dur: 6, interval: 1, stack: 'strongest', maxStacks: 1, desc: '毒素侵蝕血脈，每次作用造成毒屬性傷害。' },
  corrode: { name: '侵蝕', icon: '🕳️', kind: 'debuff', effect: 'dot', key: '', elem: 'dark', dmgSource: 'skill', dmg: 25, capStat: '', capMult: 0, val: 0, dur: 4, interval: 1, stack: 'strongest', maxStacks: 1, desc: '暗影侵蝕軀體，每次作用造成暗屬性傷害。' },
  plague: { name: '瘟疫', icon: '🦠', kind: 'debuff', effect: 'dot', key: '', elem: 'poison', dmgSource: 'skill', dmg: 40, capStat: '', capMult: 0, val: 0, dur: 6, interval: 1, stack: 'strongest', maxStacks: 1, desc: '疫病蔓延，每次作用造成毒屬性傷害。' },
  deathCurse: { name: '詛咒', icon: '💀', kind: 'debuff', effect: 'dot', key: '', elem: 'dark', dmgSource: 'maxHp', dmg: 2.4, capStat: 'matk', capMult: 6, val: 0, dur: 5, interval: 1, stack: 'strongest', maxStacks: 1, desc: '每次作用造成目標最大生命一定比例的傷害，總量受施法者魔攻上限限制。' },
  stun: { name: '暈眩', icon: '😵', kind: 'ctrl', effect: 'ctrl', key: 'stun', elem: '', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 0, dur: 1, interval: 0, stack: 'refresh', maxStacks: 1, desc: '無法行動；持續時間受控場遞減與韌性影響。' },
  slow: { name: '減速', icon: '🐌', kind: 'ctrl', effect: 'ctrl', key: 'slow', elem: '', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 0, dur: 3, interval: 0, stack: 'refresh', maxStacks: 1, desc: '攻擊速度下降；持續時間受控場遞減與韌性影響。' },
  invuln: { name: '無敵結界（免疫一切傷害與負面效果）', icon: '✨', kind: 'buff', effect: 'ctrl', key: 'invuln', elem: '', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 0, dur: 3, interval: 0, stack: 'refresh', maxStacks: 1, desc: '免疫一切傷害與負面狀態。' },
  regen: { name: '再生', icon: '💚', kind: 'buff', effect: 'hot', key: 'hot', elem: '', dmgSource: 'maxHp', dmg: 2.5, capStat: '', capMult: 0, val: 0, dur: 6, interval: 0, stack: 'strongest', maxStacks: 1, desc: '每秒回復最大生命的一定比例。' },
  shield: { name: '護盾', icon: '🛡️', kind: 'buff', effect: 'shield', key: 'shield', elem: '', dmgSource: 'maxHp', dmg: 18, capStat: '', capMult: 0, val: 0, dur: 15, interval: 0, stack: 'strongest', maxStacks: 1, desc: '吸收傷害的屏障，占施法者最大生命一定比例；被打完或時間到就消失（時間到時未用完的部分一併消失）。' },
  atkUp: { name: '攻擊', icon: '⚔️', kind: 'buff', effect: 'stat', key: 'atkUp', elem: '', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 15, dur: 6, interval: 0, stack: 'refresh', maxStacks: 1, desc: '攻擊力提高。' },
  defUp: { name: '防禦', icon: '🛡️', kind: 'buff', effect: 'stat', key: 'defUp', elem: '', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 40, dur: 6, interval: 0, stack: 'refresh', maxStacks: 1, desc: '防禦力提高。' },
  aspdUp: { name: '攻速', icon: '⚡', kind: 'buff', effect: 'stat', key: 'aspdUp', elem: '', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 25, dur: 6, interval: 0, stack: 'refresh', maxStacks: 1, desc: '攻擊速度提高。' },
  evasionUp: { name: '閃避', icon: '🌀', kind: 'buff', effect: 'stat', key: 'evasionUp', elem: '', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 25, dur: 5, interval: 0, stack: 'refresh', maxStacks: 1, desc: '閃避提高。' },
  critDmgUp: { name: '爆傷', icon: '💥', kind: 'buff', effect: 'stat', key: 'critDmgUp', elem: '', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 40, dur: 6, interval: 0, stack: 'refresh', maxStacks: 1, desc: '爆擊傷害提高。' },
  blockUp: { name: '格擋', icon: '🔰', kind: 'buff', effect: 'stat', key: 'blockUp', elem: '', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 12, dur: 6, interval: 0, stack: 'refresh', maxStacks: 1, desc: '格擋率提高。' },
  thornsUp: { name: '反震', icon: '🌵', kind: 'buff', effect: 'stat', key: 'thornsUp', elem: '', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 15, dur: 6, interval: 0, stack: 'refresh', maxStacks: 1, desc: '反震傷害提高。' },
  lootUp: { name: '掉寶', icon: '🎁', kind: 'buff', effect: 'stat', key: 'lootUp', elem: '', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 15, dur: 10, interval: 0, stack: 'refresh', maxStacks: 1, desc: '掉寶率提高。' },
  penUp: { name: '物理/魔法穿透', icon: '🗡️', kind: 'buff', effect: 'stat', key: 'penUp', elem: '', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 25, dur: 5, interval: 0, stack: 'refresh', maxStacks: 1, desc: '物理與魔法穿透提高。' },
  allDmgUp: { name: '所有傷害提高', icon: '🌌', kind: 'buff', effect: 'stat', key: 'allDmgUp', elem: '', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 0, dur: 5, interval: 0, stack: 'refresh', maxStacks: 1, desc: '符文真言增益：所有傷害提高。' },
  legendaryDarkUp: { name: '暗影強化', icon: '🌑', kind: 'buff', effect: 'stat', key: 'legendaryDarkUp', elem: 'dark', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 0, dur: 5, interval: 0, stack: 'refresh', maxStacks: 1, desc: '傳奇特效：暗屬性傷害提高。' },
  legendaryGuardRed: { name: '守護減傷', icon: '🛡️', kind: 'buff', effect: 'stat', key: 'legendaryGuardRed', elem: '', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 0, dur: 5, interval: 0, stack: 'refresh', maxStacks: 1, desc: '傳奇特效：受到的傷害降低。' },
  legendaryLightShieldRed: { name: '聖盾減傷', icon: '🔆', kind: 'buff', effect: 'stat', key: 'legendaryLightShieldRed', elem: 'light', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 0, dur: 5, interval: 0, stack: 'refresh', maxStacks: 1, desc: '傳奇特效：受到的傷害降低。' },
  atkDown: { name: '攻擊', icon: '⚔️', kind: 'debuff', effect: 'stat', key: 'atkDown', elem: '', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 18, dur: 6, interval: 0, stack: 'refresh', maxStacks: 1, desc: '目標攻擊力下降。' },
  defDown: { name: '防禦', icon: '🛡️', kind: 'debuff', effect: 'stat', key: 'defDown', elem: '', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 0, dur: 6, interval: 0, stack: 'refresh', maxStacks: 1, desc: '目標防禦力下降（舊存檔融合技快照相容保留，新設計改用穿透提升）。' },
  sgBleed: { name: '血刃流血', icon: '🩸', kind: 'debuff', effect: 'dot', key: '', elem: '', dmgSource: 'skill', dmg: 30, capStat: '', capMult: 0, val: 0, dur: 5, interval: 1, stack: 'strongest', maxStacks: 1, desc: '新版技能【血刃斬】：每次作用造成技能傷害一定比例的傷害；每跳量與間隔由技能各階決定（引擎以 dps 覆寫）。' },
  sgPoison: { name: '血刃劇毒', icon: '☠️', kind: 'debuff', effect: 'dot', key: '', elem: 'poison', dmgSource: 'skill', dmg: 25, capStat: '', capMult: 0, val: 0, dur: 4, interval: 0.5, stack: 'strongest', maxStacks: 1, desc: '新版技能【血毒刃】：毒屬性持續傷害；每跳量與間隔由技能各階決定（引擎以 dps 覆寫）。', vfx: { apply: 'curse-poison', tick: 'hit-poison' } },
  sgIronBleed: { name: '鐵血裂傷', icon: '🗡️', kind: 'debuff', effect: 'dot', key: '', elem: '', dmgSource: 'skill', dmg: 100, capStat: '', capMult: 0, val: 0, dur: 3, interval: 0.35, stack: 'refresh', maxStacks: 1, desc: '新版技能【鐵血之舞】：依施法者物理攻擊計算流血；附近敵人按自身流血基準的承受比例計算。自身流血直接扣生命、不吃護盾。' },
  sgGale: { name: '狂風', icon: '💨', kind: 'buff', effect: 'stat', key: 'sgGale', elem: '', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 20, dur: 5, interval: 0, stack: 'refresh', maxStacks: 1, desc: '新版技能【狂風斬】：攻速額外提高（突破攻速上限、與自身攻速相乘）。' },
  sgFrenzyCr: { name: '狂暴·爆擊率', icon: '🔥', kind: 'buff', effect: 'stat', key: 'sgCritUp', elem: '', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 50, dur: 6, interval: 0, stack: 'refresh', maxStacks: 1, desc: '新版技能【狂暴之舞】：爆擊率提高。' },
  sgFrenzyCd: { name: '狂暴·爆擊傷害', icon: '💥', kind: 'buff', effect: 'stat', key: 'sgCritDmgUp', elem: '', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 200, dur: 6, interval: 0, stack: 'refresh', maxStacks: 1, desc: '新版技能【狂暴之舞】：爆擊傷害提高。' },
  sgStorm: { name: '暴風化身', icon: '🌪️', kind: 'buff', effect: 'stat', key: 'sgStorm', elem: '', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 0, dur: 3, interval: 0, stack: 'refresh', maxStacks: 1, desc: '新版技能【暴風亂舞】：化身暴風，期間自動施放雙刀亂舞、可以普攻及施放技能。', vfx: { aura: 'ground-storm-dance' } },
  sgBloodrage: { name: '嗜血狂怒', icon: '💢', kind: 'buff', effect: 'stat', key: 'sgBloodrage', elem: '', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 20, dur: 8, interval: 0, stack: 'refresh', maxStacks: 1, desc: '新版技能【嗜血狂怒】：攻速乘算提高（突破攻速上限）；期間各階狂怒效果生效。', vfx: { aura: 'aura-bloodrage' } },
  sgArmorBrk: { name: '破甲', icon: '⚒️', kind: 'debuff', effect: 'stat', key: 'sgDefBrk', elem: '', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 25, dur: 4, interval: 0, stack: 'stack', maxStacks: 4, desc: '新版技能【破甲擊】：防禦降低（可疊層，疊層時重置時間；獨立鍵、與舊 defDown 減益加總計算）。' },
  sgBurn: { name: '烈焰燃燒', icon: '🔥', kind: 'debuff', effect: 'dot', key: '', elem: 'fire', dmgSource: 'skill', dmg: 20, capStat: '', capMult: 0, val: 0, dur: 5, interval: 0.5, stack: 'strongest', maxStacks: 1, desc: '新版技能【火球術／火柱／無限星環】：火屬性持續傷害；每跳量與間隔由技能各階決定（引擎以 dps 覆寫）。', vfx: { tick: 'st-tick-fire' } },
  sgFireAmp: { name: '火焰增幅', icon: '🔥', kind: 'buff', effect: 'stat', key: 'sgFireAmp', elem: 'fire', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 0, dur: 4, interval: 0, stack: 'stack', maxStacks: 50, desc: '新版技能【火焰增幅】：範圍內每次燃燒作用疊一層火屬性傷害提升，最多 50 層，每次觸發重置時間；與傳奇烈火狩各自計算層數。' },
  sgFirehunt: { name: '火狩', icon: '☄️', kind: 'buff', effect: 'stat', key: 'sgFirehunt', elem: 'fire', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 0, dur: 4, interval: 0, stack: 'refresh', maxStacks: 1, desc: '新版技能【火狩】：火狩環繞自身的剩餘時間；【再生】的擊殺延長會累加在這裡。' },
  sgRockArmor: { name: '岩甲', icon: '🪨', kind: 'buff', effect: 'stat', key: 'sgRockArmor', elem: 'earth', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 0, dur: 10, interval: 0, stack: 'refresh', maxStacks: 1, desc: '新版技能【岩甲術】：岩甲護盾的剩餘時間；第 3、5、6、7 階的效果只在此期間生效（護盾本身走「護盾」狀態）。' },
  sgRockAmp: { name: '岩甲增幅', icon: '🪨', kind: 'buff', effect: 'stat', key: 'sgRockAmp', elem: '', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 0, dur: 3, interval: 0, stack: 'refresh', maxStacks: 1, desc: '新版技能【岩甲增幅】：損失護盾換得的傷害增幅（層數由引擎累加成單一數值，故用後蓋前並重置時間）。' },
  sgMire: { name: '泥沼緩速', icon: '🟤', kind: 'debuff', effect: 'stat', key: 'sgMire', elem: 'earth', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 50, dur: 1, interval: 0, stack: 'refresh', maxStacks: 1, desc: '新版技能【泥沼術】：攻速與移動速度下降（效果值＝攻速下降%）。同類型緩速依「取代」規則後蓋前並重新計時；為場域型持續重塗，不吃控場遞減與韌性。' },
  sgMirePoison: { name: '泥沼劇毒', icon: '☠️', kind: 'debuff', effect: 'dot', key: '', elem: 'poison', dmgSource: 'skill', dmg: 25, capStat: '', capMult: 0, val: 0, dur: 1, interval: 0.5, stack: 'refresh', maxStacks: 1, desc: '新版技能【毒沼術】：毒性持續傷害；每跳量與間隔由技能各階決定（引擎以 dps 覆寫），站在沼澤中才會被重塗。' },
  sgMireLava: { name: '熔岩灼燒', icon: '🌋', kind: 'debuff', effect: 'dot', key: '', elem: 'fire', dmgSource: 'skill', dmg: 70, capStat: '', capMult: 0, val: 0, dur: 1, interval: 0.4, stack: 'refresh', maxStacks: 1, desc: '新版技能【熔岩沼】：火焰持續傷害；每跳量與間隔由技能各階決定（引擎以 dps 覆寫），站在岩漿中才會被重塗。' },
  sgThunderOrb: { name: '環體電球', icon: '🔵', kind: 'buff', effect: 'stat', key: 'sgThunderOrb', elem: 'lightning', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 0, dur: 6, interval: 0, stack: 'refresh', maxStacks: 1, desc: '新版技能【環體電球】：電球環繞自身的剩餘時間（與火狩各自一格，兩者互不覆蓋）。' },
  sgFrost: { name: '寒霜', icon: '❄️', kind: 'debuff', effect: 'stat', key: 'sgFrost', elem: 'ice', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 20, dur: 5, interval: 0, stack: 'stack', maxStacks: 5, desc: '新版技能【寒霜狀態】的層數與緩速：每疊 1 層使移動速度下降（效果值＝單層下降% × 層數），攻速倍率則為（1 − 單層下降%）^層數，疊滿層數時凍結。比照泥沼緩速為場域型重塗，緩速本身不吃控場遞減與韌性。' },
  sgFrostBite: { name: '寒霜凍傷', icon: '🧊', kind: 'debuff', effect: 'dot', key: '', elem: 'ice', dmgSource: 'skill', dmg: 50, capStat: '', capMult: 0, val: 0, dur: 5, interval: 0.5, stack: 'strongest', maxStacks: 1, desc: '新版技能【寒霜狀態】的寒冰持續傷害；每跳量＝施放群組本體傷害 B × 寒霜共用倍率 ×（50×目前寒霜總層數＋該來源寒霜階每級增量×該階等級）%，總層數包含所有技能來源（引擎以 dps 覆寫）。', vfx: { tick: 'st-tick-ice' } },
  sgFrozen: { name: '凍結', icon: '🥶', kind: 'debuff', effect: 'stat', key: 'sgFrozen', elem: 'ice', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 0, dur: 3, interval: 0, stack: 'refresh', maxStacks: 1, desc: '新版技能【寒霜狀態】疊滿層數的凍結標記。行動限制本身由「暈眩」承擔（因此完整沿用 BOSS 控場免疫、韌性折減與控場遞減），本狀態只標記「正在凍結中」，供【水龍捲】增傷與【寒冰爆裂箭】判定冰爆時機。' },
  sgIceRevert: { name: '寒冰逆轉', icon: '💧', kind: 'debuff', effect: 'stat', key: 'sgIceRevert', elem: 'ice', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 20, dur: 6, interval: 0, stack: 'refresh', maxStacks: 1, desc: '新版技能【寒冰逆轉】：敵人的屬性標籤強制改為寒冰，且受到的寒冰傷害提高（效果值＝提高%）。' },
  sgFrostbody: { name: '寒冰體', icon: '❄️', kind: 'buff', effect: 'stat', key: 'sgFrostbody', elem: 'ice', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 25, dur: 6, interval: 0, stack: 'refresh', maxStacks: 1, desc: '新版技能【冰霜新星】：施放後 6 秒內，攻擊你的敵人有 25% 機率被附加寒霜狀態。' },
  sgWindRend: { name: '風切', icon: '💨', kind: 'debuff', effect: 'stat', key: 'sgWindRend', elem: 'wind', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 80, dur: 4, interval: 0, stack: 'stack', maxStacks: 6, desc: '新版技能【風切狀態】的減益本體：移動速度下降（效果值＝單層下降%，不隨層數再加深）且命中率下降；層數只影響風切割裂的每跳傷害，當下允許的層數上限由真空斬【無限風切】與傳奇【裂痕】決定（表上的上限只是天花板）。' },
  sgWindCut: { name: '風切割裂', icon: '💨', kind: 'debuff', effect: 'dot', key: '', elem: 'wind', dmgSource: 'skill', dmg: 50, capStat: '', capMult: 0, val: 0, dur: 4, interval: 0.5, stack: 'strongest', maxStacks: 1, desc: '新版技能【風切狀態】的風系持續傷害；每跳量占施放群組的本體技能傷害並隨風切層數提高（引擎以 dps 覆寫）。' },
  sgWindSlow: { name: '狂風緩速', icon: '🍃', kind: 'debuff', effect: 'stat', key: 'sgWindSlow', elem: 'wind', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 20, dur: 3, interval: 0, stack: 'refresh', maxStacks: 1, desc: '新版技能【狂風碎裂】：被風刃命中的敵人移動速度與攻速下降（共用效果值＝各自下降%）。同類型緩速依「取代」規則後蓋前並重新計時。' },
  sgStormBarrier: { name: '暴風屏障', icon: '🌪️', kind: 'buff', effect: 'stat', key: 'sgStormBarrier', elem: 'wind', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 10, dur: 8, interval: 0, stack: 'refresh', maxStacks: 1, desc: '新版技能【暴風屏障】：屏障的剩餘時間與傷害減免（效果值＝減免%）；第 2～6 階的效果只在此期間生效（護盾由節拍逐次給予）。', vfx: { aura: 'ground-storm-barrier' } },
  sgVoidBlade: { name: '虛空斬', icon: '🌀', kind: 'buff', effect: 'stat', key: 'sgVoidBlade', elem: 'wind', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 0, dur: 6, interval: 0, stack: 'refresh', maxStacks: 1, desc: '新版技能【虛空斬】：虛空斬擊還會在場上繞行多久（環繞場域的剩餘時間投影，比照火狩）。' },
  sgStormGod: { name: '暴風神體', icon: '⛈️', kind: 'buff', effect: 'stat', key: 'sgStormGod', elem: 'wind', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 99, dur: 2, interval: 0, stack: 'refresh', maxStacks: 1, desc: '新版技能【暴風神體】：風暴之神附體期間的傷害減免（效果值＝減免%），且風系傷害額外乘算提高。與暴風屏障是分開的兩個狀態。', vfx: { aura: 'ground-storm-god' } },
  sgThrustVuln: { name: '千瘡百孔', icon: '🕳️', kind: 'debuff', effect: 'stat', key: 'sgThrustVuln', elem: '', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 4, dur: 5, interval: 0, stack: 'stack', maxStacks: 10, desc: '傳奇特效【千瘡百孔】：每次突刺命中疊 1 層，每層使該敵人受到的「突刺」傷害提高（效果值＝單層提高%；只放大突刺技能自己的傷害，普攻與其他技能不吃）；層數上限由特效參數決定。' },
  sgThrustWound: { name: '重傷', icon: '🩹', kind: 'debuff', effect: 'stat', key: 'sgThrustWound', elem: '', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 20, dur: 5, interval: 0, stack: 'refresh', maxStacks: 1, desc: '傳奇特效【貫日之刺】：突刺命中時機率使敵人重傷（效果值＝受到的傷害提高%）。沒有附加條件，狀態在身上就算數，走 skill2VulnACfg 的同一個 totalDmgPct；不疊層，重複命中只刷新時間。' },
  sgSoulRend: { name: '靈魂撕裂', icon: '👻', kind: 'debuff', effect: 'stat', key: 'sgSoulRend', elem: 'dark', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 1, dur: 30, interval: 0, stack: 'stack', maxStacks: 100, desc: '超神進化【暗影絕殺者】：每次突刺命中疊 1 層，每層使該敵人受到的傷害提高（效果值＝單層提高%）；層數上限與單層值由技能參數決定。' },
  sgThrustBleed: { name: '穿心裂血', icon: '🩸', kind: 'debuff', effect: 'dot', key: '', elem: '', dmgSource: 'skill', dmg: 50, capStat: '', capMult: 0, val: 0, dur: 5, interval: 0.5, stack: 'strongest', maxStacks: 1, desc: '傳奇特效【穿心裂血】：突刺附加的流血；每跳量與間隔由特效參數決定（引擎以 dps 覆寫）。' },
  sgPhantomDodge: { name: '幻影殘像', icon: '🌫️', kind: 'buff', effect: 'stat', key: 'sgPhantomDodge', elem: '', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 30, dur: 2, interval: 0, stack: 'refresh', maxStacks: 1, desc: '超神進化【幻影八方陣】：期間有一定機率絕對閃避敵方攻擊（效果值＝機率%）；此擲骰與命中率無關，先於命中判定結算。' },
  sgDeathReaper: { name: '死亡收割', icon: '☠️', kind: 'buff', effect: 'stat', key: 'sgDeathReaper', elem: '', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 25, dur: 8, interval: 0, stack: 'stack', maxStacks: 20, desc: '超神進化【死亡收割者】：飛刀每殺死 1 個敵人疊 1 層，每層使你造成的所有傷害提高（效果值＝單層提高%）；層數上限與單層值由技能參數決定。' },
  sgKnifeWaltz: { name: '輪舞刃', icon: '🔪', kind: 'buff', effect: 'stat', key: 'sgKnifeWaltz', elem: '', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 0, dur: 5, interval: 0, stack: 'refresh', maxStacks: 1, desc: '傳奇特效【輪舞刃】：繞行在你周圍的飛刀還會留在場上多久（環繞場域的剩餘時間投影，比照火狩）。' },
  sgSlayerMark: { name: '殺神', icon: '⚰️', kind: 'buff', effect: 'stat', key: 'sgSlayerMark', elem: '', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 2, dur: 6, interval: 0, stack: 'stack', maxStacks: 100, desc: '超神進化【殺神領域】：領域內的敵人死亡時疊 1 層，每層使你造成的所有傷害提高（效果值＝單層% × 層數）。' },
  sgVenomField: { name: '萬毒侵蝕', icon: '🧪', kind: 'debuff', effect: 'dot', key: '', elem: 'poison', dmgSource: 'skill', dmg: 100, capStat: '', capMult: 0, val: 0, dur: 6, interval: 0.5, stack: 'stack', maxStacks: 10, desc: '超神進化【萬毒血霧】：領域內每次作用疊 1 層，每跳量＝單層量 × 層數（引擎以 dps 覆寫）。' },
  sgKagura: { name: '神樂灼焰', icon: '🎇', kind: 'debuff', effect: 'dot', key: '', elem: 'fire', dmgSource: 'skill', dmg: 10, capStat: '', capMult: 0, val: 0, dur: 6, interval: 0.5, stack: 'stack', maxStacks: 20, desc: '超神進化【火之神樂】：雙刀亂舞每命中 1 次疊 1 層，每跳量＝單層量 × 層數（引擎以 dps 覆寫）；狀態生效期間將敵人屬性改為火屬性，結束後恢復。' },
  sgDeathDefer: { name: '不屈之誓', icon: '🕯️', kind: 'buff', effect: 'stat', key: 'sgDeathDefer', elem: '', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 100, dur: 10, interval: 0, stack: 'refresh', maxStacks: 1, desc: '傳奇【不屈之誓】：死亡延後生效的期間，你造成的所有傷害提高。', vfx: { aura: 'ground-cyclone-avatar' } },
  sgBloodMist: { name: '血霧壟罩', icon: '🌫️', kind: 'debuff', effect: 'stat', key: 'sgBloodMist', elem: '', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 0, dur: 0.6, interval: 0, stack: 'refresh', maxStacks: 1, desc: '傳奇【血霧】：站在血霧裡的標記，受傷時回復施放者生命。效果值＝血霧生成當下定版的回復比例%（沒有任何屬性讀這個鍵，它只是把數值帶在標記上）。' },
  sgCounterWrath: { name: '怒火', icon: '😡', kind: 'buff', effect: 'stat', key: 'sgCounterWrath', elem: '', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 30, dur: 6, interval: 0, stack: 'refresh', maxStacks: 1, desc: '傳奇【怒火】：反擊累積達門檻時獲得，期間你造成的所有傷害提高。' },
  sgBurnBlood: { name: '燃血', icon: '🩸', kind: 'buff', effect: 'stat', key: 'sgBurnBlood', elem: '', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 1, dur: 4, interval: 0, stack: 'stack', maxStacks: 50, desc: '傳奇【燃血】：【血飲術】每造成 1 次自身生命損失疊 1 層，每層使你造成的所有傷害提高（效果值＝單層% × 層數）。' },
  sgThornsRage: { name: '屠戮', icon: '🪓', kind: 'buff', effect: 'stat', key: 'sgThornsRage', elem: '', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 5, dur: 4, interval: 0, stack: 'stack', maxStacks: 10, desc: '傳奇【屠戮者】：狂怒期間每擊殺 1 個敵人疊 1 層，每層使【嗜血反震】的效果提高（效果值＝單層% × 層數）。' },
  sgWarGodKill: { name: '戰神屠錄', icon: '📜', kind: 'buff', effect: 'stat', key: 'sgWarGodKill', elem: '', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 4, dur: 99999, interval: 0, stack: 'stack', maxStacks: 100, desc: '超神進化【戰神屠錄】：狂怒期間每擊殺 1 個敵人疊 1 層，每層使你造成的所有傷害提高（效果值＝單層% × 層數）；設計為「持續到死亡為止」，因此持續時間給一個單場戰鬥不可能走完的值，實際回收靠死亡時的 resetSkill2RT。' },
  sgAsuraFist: { name: '阿修羅霸王拳', icon: '👊', kind: 'buff', effect: 'stat', key: 'sgAsuraFist', elem: '', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 500, dur: 1, interval: 0, stack: 'refresh', maxStacks: 1, desc: '超神進化【阿修羅霸王拳】：每隔一段時間自動發動，作用期間你造成的所有傷害提高、連擊觸發率提升至 100%；連擊次數仍依目前連擊數，每擊殺 1 個敵人延長同一狀態的持續時間。', vfx: { aura: 'aura-bloodrage' } },
  sgStarfall: { name: '地爆天星', icon: '☄️', kind: 'buff', effect: 'stat', key: 'sgStarfall', elem: 'fire', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 0, dur: 60, interval: 0, stack: 'refresh', maxStacks: 1, desc: '超神進化【地爆天星】：距離下一顆超巨型殞石落下還有多久（剩餘時間即倒數，效果值本身沒有意義；比照【暴風化身】【火狩】的純計時狀態）。' },
  sgBurnAmp: { name: '爆燃', icon: '🔥', kind: 'debuff', effect: 'stat', key: 'sgBurnAmp', elem: 'fire', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 10, dur: 4, interval: 0, stack: 'refresh', maxStacks: 1, desc: '傳奇特效【爆燃】：火龍捲每造成 1 段傷害就疊 1 層，使該敵人受到的燃燒傷害提高（效果值＝目前的總提高%）。設計文檔未設層數上限，因此由引擎累加成單一數值後「後蓋前」，不使用狀態表的疊層規則。' },
  sgPetrify: { name: '石化', icon: '🗿', kind: 'debuff', effect: 'stat', key: 'sgPetrify', elem: 'earth', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 1, dur: 2, interval: 0, stack: 'refresh', maxStacks: 1, desc: '超神進化【超重岩之術】：石化期間無法行動且屬性標籤轉為地。行動限制沿用暈眩、BOSS免控、韌性與控場遞減；石化標記及轉地與實際暈眩時間一致，結束後恢復原屬性。不再附加地系易傷。' },
  sgStiffen: { name: '僵化', icon: '🌐', kind: 'debuff', effect: 'stat', key: 'sgStiffen', elem: 'earth', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 65, dur: 5, interval: 0, stack: 'refresh', maxStacks: 1, desc: '超神進化【超重力場】：重力場扭曲造成的僵化。移動速度、攻速與造成的傷害同時下降（效果值＝三者共用的下降%）；比照【泥沼緩速】不吃控場遞減與韌性。' },
  sgMireBleed: { name: '泥沼裂傷', icon: '🩸', kind: 'debuff', effect: 'dot', key: '', elem: '', dmgSource: 'skill', dmg: 150, capStat: '', capMult: 0, val: 0, dur: 5, interval: 0.5, stack: 'strongest', maxStacks: 1, desc: '傳奇特效【侵蝕】：泥沼術附加的流血；每跳量與間隔由特效參數決定（引擎以 dps 覆寫）。比照【穿心裂血】採「取高並重新計時」，因此每一拍重塗不會把剩餘時間鎖死在滿值。' },
  sgPlague: { name: '惡疫', icon: '🦠', kind: 'debuff', effect: 'dot', key: '', elem: 'poison', dmgSource: 'skill', dmg: 200, capStat: '', capMult: 0, val: 0, dur: 8, interval: 0.35, stack: 'strongest', maxStacks: 1, desc: '超神進化【惡疫魔沼】：沼澤塗上的毒性持續傷害；每跳量與間隔由超神進化參數決定（引擎以 dps 覆寫）。與泥沼的其他狀態不同，離開沼澤後仍會走完自己的持續時間，因此不採「只給兩跳」的重塗規則。' },
  sgInferno: { name: '火獄烙印', icon: '🌋', kind: 'debuff', effect: 'stat', key: 'sgInferno', elem: 'fire', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 1, dur: 8, interval: 0, stack: 'refresh', maxStacks: 1, desc: '超神進化【深淵火獄】：敵人的屬性標籤強制改為火屬性（效果值本身沒有意義，比照【地爆天星】只是一個計時容器）。屬性改寫走 skill2ForcedAttr，與【寒冰逆轉】同一個掛點。' },
  sgSuperconduct: { name: '超導電荷', icon: '🔋', kind: 'buff', effect: 'stat', key: 'sgSuperconduct', elem: 'lightning', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 2, dur: 99999, interval: 0, stack: 'stack', maxStacks: 100, desc: '超神進化【永恒超導體】：閃電鏈每經過自身 1 次疊 1 層，每層使你的雷電傷害提高（效果值＝單層% × 層數）；設計未寫持續時間，比照【戰神屠錄】採「持續到死亡為止」，因此持續時間給一個單場戰鬥不可能走完的值，實際回收靠死亡時的 resetSkill2RT。' },
  sgThunderQuake: { name: '震雷', icon: '⚡', kind: 'debuff', effect: 'stat', key: 'sgThunderQuake', elem: 'lightning', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 25, dur: 8, interval: 0, stack: 'refresh', maxStacks: 1, desc: '傳奇特效【震雷】：被落雷術擊中留下的雷痕（效果值＝該敵人「暈眩中」時受到的傷害提高%）。只有同時暈眩中才會吃到增傷，因此持續時間只要蓋得住一次落雷的暈眩即可。' },
  sgWaterPrison: { name: '水牢', icon: '🌊', kind: 'debuff', effect: 'stat', key: 'sgWaterPrison', elem: 'ice', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 50, dur: 6, interval: 0, stack: 'refresh', maxStacks: 1, desc: '超神進化【水牢天瀑】：被關進水牢的敵人（效果值＝受到的傷害提高%）。攻擊力下降那一半沿用既有的【攻擊】減益 atkDown，不另建一筆。' },
  sgWindErode: { name: '風蝕', icon: '🌬️', kind: 'debuff', effect: 'stat', key: 'sgWindErode', elem: 'wind', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 25, dur: 4, interval: 0, stack: 'refresh', maxStacks: 1, desc: '傳奇特效【風蝕】：被風刃擊中留下的風蝕（效果值＝受到的傷害提高%）。沒有附加條件，狀態在身上就算數，走 skill2VulnACfg 的同一個 totalDmgPct。' },
  sgSlayerDomain: { name: '殺神領域', icon: '⚰️', kind: 'buff', effect: 'stat', key: 'sgSlayerDomain', elem: 'dark', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 0, dur: 99999, interval: 0, stack: 'refresh', maxStacks: 1, desc: '超神進化【殺神領域】：展開中的領域，跟著你移動；持續特效依領域半徑縮放。持續時間只是讓它一直掛著：領域在不在由超神進化與技能列裝配決定，卸下或換掉超神就移除。', vfx: { aura: 'ground-mire' } },
  sgVenomDomain: { name: '萬毒血霧', icon: '☣️', kind: 'buff', effect: 'stat', key: 'sgVenomDomain', elem: 'poison', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 0, dur: 99999, interval: 0, stack: 'refresh', maxStacks: 1, desc: '超神進化【萬毒血霧】：展開中的毒霧領域，跟著你移動；持續特效依領域半徑縮放（領域內敵人身上的【萬毒侵蝕】另計）。持續時間只是讓它一直掛著：領域在不在由超神進化與技能列裝配決定，卸下或換掉超神就移除。', vfx: { aura: 'ground-mire-poison' } },
  sgFireGodBody: { name: '火神降臨', icon: '🔥', kind: 'buff', effect: 'stat', key: 'sgFireGodBody', elem: 'fire', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 0, dur: 99999, interval: 0, stack: 'refresh', maxStacks: 1, desc: '超神進化【火神降臨】：火焰纏身，定時灼燒周圍敵人；持續特效依作用半徑縮放、跟著你移動。持續時間只是讓它一直掛著：領域在不在由超神進化與技能列裝配決定，卸下或換掉超神就移除。', vfx: { aura: 'ground-domain-fire' } },
  sgPetrifyDomain: { name: '超重岩領域', icon: '🗿', kind: 'buff', effect: 'stat', key: 'sgPetrifyDomain', elem: 'earth', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 0, dur: 4, interval: 0, stack: 'refresh', maxStacks: 1, desc: '超神進化【超重岩之術】：施放時石化24米內敵人，之後4秒每0.5秒升起4道岩柱。領域跟隨玩家、按24米半徑顯示；持續固定4秒，不依岩甲護盾時間，也不對新進入者重複石化。', vfx: { aura: 'ground-domain-earth' } },
  sgGravityDomain: { name: '超重力場', icon: '🌐', kind: 'buff', effect: 'stat', key: 'sgGravityDomain', elem: 'earth', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 0, dur: 10, interval: 0, stack: 'refresh', maxStacks: 1, desc: '超神進化【超重力場】：岩甲護盾存在期間展開的重力場，進入的敵人僵化；持續特效依領域半徑縮放、跟著你移動。持續到岩甲護盾結束（實際秒數由岩甲術給）。', vfx: { aura: 'ground-domain-earth-10' } },
  sgWaterPrisonDomain: { name: '水牢天瀑', icon: '🫧', kind: 'buff', effect: 'stat', key: 'sgWaterPrisonDomain', elem: 'ice', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 0, dur: 6, interval: 0, stack: 'refresh', maxStacks: 1, desc: '超神進化【水牢天瀑】：周圍的水牢罩子（半徑依技能範圍，跟著玩家移動）；期間受到的遠程傷害降低，圈內敵人攻擊下降且受到傷害提高，水牢結束時撤除。', vfx: { aura: 'field-water-prison-dome' } },
  sgAbyssDomain: { name: '海淵葬界', icon: '🌊', kind: 'buff', effect: 'stat', key: 'sgAbyssDomain', elem: 'ice', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 0, dur: 99999, interval: 0, stack: 'refresh', maxStacks: 1, desc: '超神進化【海淵葬界】：永久展開的寒冰領域，跟著你移動；持續特效依領域半徑縮放。持續時間只是讓它一直掛著：領域在不在由超神進化與技能列裝配決定，卸下或換掉超神就移除。', vfx: { aura: 'ground-domain-ice' } },
  eInvuln: { name: '無敵護罩', icon: '🛡️', kind: 'buff', effect: 'stat', key: 'eInvuln', elem: '', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 0, dur: 3, interval: 0, stack: 'refresh', maxStacks: 1, desc: '敵人專用（高級敵人技能【護盾】【庇護光環】【不死鳥】）：身上罩著金色光罩，期間免疫所有傷害。這是畫面標記，免疫本身由敵人技能引擎結算；持續時間由技能給。', vfx: { aura: 'en-gold-dome' } },
  eEnrage: { name: '狂暴', icon: '😡', kind: 'buff', effect: 'stat', key: 'eEnrage', elem: '', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 0, dur: 99999, interval: 0, stack: 'refresh', maxStacks: 1, desc: '敵人專用（高級敵人技能【狂暴】）：生命低於門檻後進入，攻擊力與攻速大幅提高，直到死亡為止。這是畫面標記，數值由敵人技能引擎結算。', vfx: { apply: 'en-burst-blood', aura: 'en-aura-enrage' } },
  eRage: { name: '怒意', icon: '🔥', kind: 'buff', effect: 'stat', key: 'eRage', elem: '', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 0, dur: 8, interval: 0, stack: 'refresh', maxStacks: 1, desc: '敵人專用（高級敵人技能【血祭】【復仇】）：攻擊力提高的怒氣狀態（血祭＝限時、復仇＝每死一個同伴疊一次並持續到死亡）。這是畫面標記，數值由敵人技能引擎結算。', vfx: { apply: 'en-rage-burst', aura: 'en-aura-rage' } },
  eRegen: { name: '再生', icon: '💚', kind: 'buff', effect: 'stat', key: 'eRegen', elem: '', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 0, dur: 99999, interval: 2, stack: 'refresh', maxStacks: 1, desc: '敵人專用（高級敵人技能【再生】）：每隔一段時間回復最大生命的一個比例，直到死亡為止。這是畫面標記，回復由敵人技能引擎結算；每次回復播「作用特效」。', vfx: { tick: 'en-burst-holy' } },
  eCurse: { name: '衰弱詛咒', icon: '🧿', kind: 'debuff', effect: 'stat', key: 'eCurse', elem: '', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 0, dur: 7, interval: 0, stack: 'refresh', maxStacks: 1, desc: '敵人專用（高級敵人技能【衰弱詛咒】）：被詛咒的玩家攻擊力與防禦力降低（降幅由「攻擊」「防禦」減益狀態結算）。這是畫面標記，用來顯示詛咒的上身特效與剩餘時間。', vfx: { apply: 'en-curse-dark' } },
  sgFirehuntAmp: { name: '烈火狩', icon: '🔥', kind: 'buff', effect: 'stat', key: 'sgFirehuntAmp', elem: 'fire', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 2, dur: 1, interval: 0, stack: 'stack', maxStacks: 20, desc: '傳奇【烈火狩】：火狩持續期間按節拍疊加火屬性傷害提升，最多 20 層，滿層只刷新時間；火狩全部消失後到期，與火焰增幅各自計算層數。' },
  sgRebirthGuard: { name: '天地共生減傷', icon: '🛡️', kind: 'buff', effect: 'stat', key: 'sgRebirthGuard', elem: '', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 50, dur: 5, interval: 0, stack: 'refresh', maxStacks: 1, desc: '天地共生復活後受到的傷害降低；不滅意志擊殺可延長持續時間。' },
  angelAfterglow: { name: '天使餘輝', icon: '😇', kind: 'buff', effect: 'stat', key: 'angelAfterglow', elem: '', dmgSource: '', dmg: 0, capStat: '', capMult: 0, val: 50, dur: 14400, interval: 0, stack: 'refresh', maxStacks: 1, desc: '升級經驗值與技能熟練經驗+50%，金幣獲得+100%。', goldBonus: 100 }
};

/* ---- 反查索引 ----
   舊有呼叫點（元素特效、傳奇特效、融合技快照）不帶 sid，改由鍵值／名稱反查補上，
   讓每一筆狀態實例都能連回狀態表拿到圖標與名稱。 */
var STATUS_BY_KEY = {};
var STATUS_BY_NAME = {};
(function buildStatusIndex() {
  for (var sid in STATUS) {
    var d = STATUS[sid];
    if (d.key) STATUS_BY_KEY[d.key] = sid;
    if (d.name && !STATUS_BY_NAME[d.name]) STATUS_BY_NAME[d.name] = sid;
  }
})();

function statusDef(sid) {
  return (sid && STATUS[sid]) ||
    (typeof rwStackedStatusDef === 'function' ? rwStackedStatusDef(sid) : null);
}
/* 疊加規則傳給低階寫入器；未指定＝維持各容器原本的行為（持續傷害取高、增益後蓋前）。 */
/* maxOverride：呼叫端（技能／特效）可把層數上限往上調，表上的值是預設值。
   例：突刺超神進化【暗影絕殺者】的靈魂撕裂上限寫在技能參數裡，隨版本調整；
   狀態表只負責「這個狀態是疊層制、單層值多少、預設疊幾層」。 */
function statusStackCfg(def, maxOverride) {
  if (!def || def.stack !== 'stack') return def ? { rule: def.stack } : null;
  var max = Math.floor(Number(maxOverride) || 0);
  if (!(max > 0)) max = Math.floor(Number(def.maxStacks) || 0);
  return { rule: 'stack', max: Math.max(1, max) };
}
function statusIdByKey(key) { return STATUS_BY_KEY[key] || (statusDef(key) ? key : ''); }
/* 激昂只提高敵方可疊層減益；由兩個低階寫入器呼叫，避免高低階重複加成。 */
function legendaryDebuffStackCfg(ent, sid, cfg) {
  if (!ent || !ent.maxHp || !cfg || cfg.rule !== 'stack' || !statusIsDebuff(sid) || typeof getStats !== 'function') return cfg;
  var st = getStats();
  if (!st || !st.legendaryEffects || !st.legendaryEffects.elation) return cfg;
  return { rule: cfg.rule, max: Math.max(1, Number(cfg.max) || 1) + passiveValueFor('elation') };
}
function statusIdByName(name) { return STATUS_BY_NAME[name] || ''; }
function statusName(sid, fallback) { var d = statusDef(sid); return d ? d.name : (fallback || ''); }
/* 增益鍵的顯示名稱：狀態表是唯一來源（表上查無的鍵才回傳原鍵，供除錯辨識）。 */
function buffLabel(key) { return statusName(statusIdByKey(key), key); }
function statusIcon(sid, fallback) { var d = statusDef(sid); return d ? d.icon : (fallback || '✨'); }
/* 狀態的特效欄位（2026-09-03 VFX Preset 化）：st.vfx = { apply 施加, aura 持續, tick 作用 }，
   唯一來源 config/CSV/Status.csv 的三個特效欄——狀態長什麼樣子只寫在這裡，不寫在技能表
   （2026-09-18：哪個技能附加這個狀態，看起來都一樣）。
   statusVfxRoles(sid, 'apply'／'tick') 回傳可直接掛在 VFX 事件上的角色表 { hit: <presetId> }：
   施加與作用都是「落在目標身上的一下」，語意就是受擊（身體中心）；持續特效由顯示層依面板快照
   掛在腳底（js/vfx-runtime.js syncStatuses）。沒填回傳 null。 */
function statusVfxPreset(sid, role) { var d = statusDef(sid); return (d && d.vfx && d.vfx[role]) || ''; }
function statusVfxRoles(sid, role) {
  var id = statusVfxPreset(sid, role);
  if (!id) return null;
  return role === 'aura' ? { ground: id } : { hit: id };
}
function statusIsDebuff(sid) { var d = statusDef(sid); return !!d && d.kind === 'debuff'; }

/* 控場分類（控場效果遞減，規則見 js/formula.js「控場效果遞減」）：效果鍵 → 它屬於哪幾類控場。
     act   無法普攻、施放技能與行動      aspd  攻速降低      move  移動速度降低
   只列「會讓敵人傷害降低或移動變慢」的效果鍵，其餘狀態（持續傷害、增傷減傷、純標記）不在此列。
   凍結（sgFrozen）與石化（sgPetrify）是標記，石化另改寫屬性；行動限制由「暈眩」承擔，已算在 stun 的 act 裡。
   新增會限制敵人行動或降低其攻速／移速的狀態時，要把效果鍵登記到這裡，否則不會吃到控場遞減。 */
var CC_CATS_BY_KEY = {
  stun: ['act'],
  slow: ['aspd'], aspdDown: ['aspd'], attackSpeedDown: ['aspd'],
  sgMire: ['aspd', 'move'], sgFrost: ['aspd', 'move'], sgStiffen: ['aspd', 'move'],
  sgWindRend: ['move'], sgWindSlow: ['aspd', 'move']
};
function statusControlCats(key) { return CC_CATS_BY_KEY[key] || null; }

/* 狀態表數值取用：ctx 沒給就吃表上的預設值。 */
function statusNum(ctxVal, defVal) {
  var v = Number(ctxVal);
  return (ctxVal === undefined || ctxVal === null || ctxVal === '' || !isFinite(v)) ? Number(defVal) || 0 : v;
}

/* 依「傷害來源」把狀態傷害換算成每秒傷害（dps）。
   儲存採 dps 而非「每跳量」，是為了讓既有的 DoT 引爆（剩餘總值＝dps×剩餘秒數）、
   DoT 轉移與延長等機制不必改算法；每跳實際傷害＝dps×作用間隔（tickStatuses）。
   ctx：
     base   技能傷害基準（dmgSource='skill' 用）
     dps    直接指定每秒傷害（元素特效／傳奇／融合快照用，優先於 dmgSource）
     dmg    覆寫狀態表的「狀態傷害」
     mult   效果倍率（技能天賦加成等）
     stats  施法者屬性（解算傷害上限 capStat×capMult 用） */
function statusDps(ent, def, ctx) {
  var mult = statusNum(ctx.mult, 1);
  if (ctx.dps !== undefined && ctx.dps !== null) return Number(ctx.dps) * mult;
  var amount = statusNum(ctx.dmg, def.dmg);
  var per;
  if (def.dmgSource === 'maxHp') per = (Number(ent && ent.maxHp) || 0) * amount / 100 * (typeof bossPctHpFactor === 'function' ? bossPctHpFactor(ent) : 1);
  else if (def.dmgSource === 'value') per = amount;
  else per = statusNum(ctx.base, 0) * amount / 100;
  if (def.capStat && def.capMult > 0 && ctx.stats) {
    var cap = (Number(ctx.stats[def.capStat]) || 0) * def.capMult;
    if (cap > 0) per = Math.min(per, cap);
  }
  return per * mult;
}

/* ---- 唯一的狀態授予入口 ----
   ent  目標實體（玩家戰鬥實體或敵人）
   sid  狀態ID（狀態表的鍵）
   ctx  覆寫值與情境：{ base, dps, dmg, val, dur, interval, mult, stats }
   回傳：ctrl 類回傳實際生效秒數（控場遞減後）／其餘回傳 true；未生效回傳 false。
   控場遞減、BOSS 控制免疫、無敵免疫等戰鬥規則仍由 js/combat.js 的低階寫入器負責。 */
function applyStatus(ent, sid, ctx) {
  var def = statusDef(sid);
  if (!ent || !def) return false;
  ctx = ctx || {};
  var dur = statusNum(ctx.dur, def.dur);
  if (!(dur > 0)) return false;
  /* 施加特效只在「第一次出現在目標身上」時播（重新計時／疊層不重播）：先記下施加前在不在。 */
  var fresh = !!(def.vfx && def.vfx.apply) && !statusActive(ent, sid);
  var res = statusWrite(ent, sid, def, dur, ctx);
  if (fresh && typeof statusApplyVfxCollect === 'function' && statusActive(ent, sid)) statusApplyVfxCollect(ent, sid);
  if (Number(ctx.vfxR) > 0) statusSetVfxR(ent, sid, def, Number(ctx.vfxR));
  return res;
}
/* 持續特效的顯示半徑（世界像素）：代表一個範圍的狀態（以玩家為中心的領域）把權威半徑記在實例上，
   顯示層的持續特效依它縮放並跟著實體走（AI_RULES 8.3：範圍特效要跟判定同步）。
   沒記＝照 Preset 的世界尺寸畫。控場類存在 effects（只有到期時刻）不帶半徑。 */
function statusSetVfxR(ent, sid, def, r) {
  var inst = null;
  if (def.effect === 'dot') {
    for (var i = 0; ent.dots && i < ent.dots.length; i++) if (ent.dots[i] && ent.dots[i].sid === sid) inst = ent.dots[i];
  } else if (def.effect !== 'ctrl') {
    inst = ent.buffs && ent.buffs[def.effect === 'shield' ? 'shield' : def.key];
  }
  if (inst) inst.vfxR = r;
}
function statusWrite(ent, sid, def, dur, ctx) {
  var mult = statusNum(ctx.mult, 1);
  switch (def.effect) {
    case 'dot':
      return applyDot(ent, statusDps(ent, def, ctx), dur, def.name, sid,
        statusNum(ctx.interval, def.interval), statusStackCfg(def, ctx.maxStacks), ctx.source || ctx);
    case 'hot':
    case 'stat':
      return applyBuff(ent, def.key, statusNum(ctx.val, def.effect === 'hot' ? def.dmg : def.val) * mult, dur, sid,
        statusStackCfg(def, ctx.maxStacks));
    case 'ctrl':
      return applyEffect(ent, def.key, dur, sid);
    case 'shield':
      // 護盾量＝施法者最大生命 × 效果值%（吃護盾效率與技能護盾上限，規則在 js/combat.js）
      return applyShield(ent, statusNum(ctx.val, def.dmg) * mult, dur, sid,
        ctx.stats, statusStackCfg(def, ctx.maxStacks));
  }
  return false;
}

/* ---- 統一列舉：實體身上生效中的所有狀態 ----
   UI 的狀態列、提示框與戰鬥日誌一律用這支，圖標與名稱直接來自狀態表。
   回傳 [{ sid, name, icon, kind, effect, until, remain, val, dps }]，順序：控場 → 持續傷害 → 增益／減益。 */
/* 帳號限時獎勵以實際到期時間保存，與戰鬥 GT／加速／死亡重建分開。 */
function angelAfterglowRemaining(player, now) {
  var until = Number(player && player.angelAfterglowUntil);
  if (!isFinite(until) || !(until > 0)) return 0;
  return Math.max(0, (until - (now === undefined ? Date.now() : now)) / 1000);
}
function angelAfterglowEntry(ent, now) {
  var remain = angelAfterglowRemaining(ent, now), def = statusDef('angelAfterglow');
  if (!def || !(remain > 0)) return null;
  return { sid: 'angelAfterglow', name: def.name, icon: def.icon, kind: def.kind, effect: def.effect,
    until: GT + remain, wallUntil: ent.angelAfterglowUntil, remain: remain, dur: def.dur, val: 0, dps: 0, stacks: 1 };
}

function statusEntries(ent) {
  return collectStatusEntries(ent, null);
}

// 戰鬥只需負面狀態種類與流血標記。沿用狀態列的解析、過期和去重依據，
// 不建立每個狀態的圖示、剩餘秒數與層數等顯示物件。
function statusDebuffSummary(ent) {
  return collectStatusEntries(ent, { seen: Object.create(null), count: 0, bleed: false });
}
function countStatusDebuff(out, kind, sid, name) {
  if (kind !== 'debuff' && kind !== 'ctrl') return;
  var key = sid || name;
  if (!out.seen[key]) { out.seen[key] = true; out.count++; }
  if (!out.bleed && /bleed/i.test(sid)) out.bleed = true;
}
function collectStatusEntries(ent, summary) {
  var out = summary || [];
  if (!ent) return out;
  var k, sid, def;
  // 護盾：以剩餘吸收量顯示；打完了就不列（時間還沒到也一樣）
  if (!summary && ent.buffs && ent.buffs.shield && ent.buffs.shield.until > GT && (ent.shield || 0) > 0) {
    def = statusDef('shield');
    out.push({ sid: 'shield', name: def.name, icon: def.icon, kind: def.kind, effect: 'shield',
      until: ent.buffs.shield.until, remain: ent.buffs.shield.until - GT, dur: ent.buffs.shield.dur || (def && def.dur) || 0,
      val: Math.max(0, ent.shield || 0), dps: 0, stacks: 1, vfxR: ent.buffs.shield.vfxR || 0 });
  }
  if (ent.effects) {
    for (k in ent.effects) {
      if (!((ent.effects[k] || 0) > GT)) continue;
      sid = statusIdByKey(k);
      def = statusDef(sid);
      if (summary) { countStatusDebuff(out, def ? def.kind : 'ctrl', sid, def ? def.name : k); continue; }
      out.push({ sid: sid, name: def ? def.name : k, icon: def ? def.icon : '❗',
        kind: def ? def.kind : 'ctrl', effect: def ? def.effect : 'ctrl',
        until: ent.effects[k], remain: ent.effects[k] - GT, dur: (def && def.dur) || (ent.effects[k] - GT), val: 0, dps: 0, stacks: 1 });
    }
  }
  if (ent.dots) {
    for (var i = 0; i < ent.dots.length; i++) {
      var d = ent.dots[i];
      if (!d || !(d.until > GT)) continue;
      sid = d.sid || statusIdByName(d.name);
      def = statusDef(sid);
      if (summary) { countStatusDebuff(out, def ? def.kind : 'debuff', sid, def ? def.name : (d.name || STR(733))); continue; }
      out.push({ sid: sid, name: def ? def.name : (d.name || STR(733)), icon: def ? def.icon : '🩸',
        kind: def ? def.kind : 'debuff', effect: 'dot',
        until: d.until, remain: d.until - GT, dur: d.dur || (def && def.dur) || (d.until - GT), val: 0, dps: d.dps || 0, stacks: d.stacks || 1,
        vfxR: d.vfxR || 0 });
    }
  }
  if (ent.buffs) {
    for (k in ent.buffs) {
      var b = ent.buffs[k];
      if (!b || !(b.until > GT)) continue;
      if (k === 'shield') continue; // 護盾已在上方以剩餘吸收量列出
      sid = b.sid || statusIdByKey(k);
      def = statusDef(sid);
      if (summary) { countStatusDebuff(out, def ? def.kind : 'buff', sid, def ? def.name : k); continue; }
      out.push({ sid: sid, name: def ? def.name : k, icon: def ? def.icon : '💪',
        kind: def ? def.kind : 'buff', effect: def ? def.effect : 'stat',
        until: b.until, remain: b.until - GT, dur: b.dur || (def && def.dur) || (b.until - GT), val: b.val || 0, dps: 0, stacks: b.stacks || 1,
        vfxR: b.vfxR || 0 });
    }
  }
  if (summary) return out;
  var angel = angelAfterglowEntry(ent);
  if (angel) out.push(angel);
  return out;
}

/* 指定狀態是否生效中（不分容器）。 */
function statusActive(ent, sid) {
  var def = statusDef(sid);
  if (!ent || !def) return false;
  if (sid === 'angelAfterglow') return angelAfterglowRemaining(ent) > 0;
  if (def.effect === 'ctrl') return (ent.effects && (ent.effects[def.key] || 0) > GT) || false;
  if (def.effect === 'shield') {
    var sb = ent.buffs && ent.buffs.shield;
    return !!(sb && sb.until > GT && (ent.shield || 0) > 0);
  }
  if (def.effect === 'stat' || def.effect === 'hot') {
    var b = ent.buffs && ent.buffs[def.key];
    return !!(b && b.until > GT);
  }
  if (!ent.dots) return false;
  for (var i = 0; i < ent.dots.length; i++) {
    var d = ent.dots[i];
    if (d && d.until > GT && (d.sid === sid || (!d.sid && d.name === def.name))) return true;
  }
  return false;
}
