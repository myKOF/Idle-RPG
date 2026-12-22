# 不在配置表、但遊戲中有用到的 Preset

- 世界地圖魔軍傳送門使用 `css/demon-realm.css` 的沿邊光流、捲入門洞的旋流、煙光與散射光粒。原裂隙輪廓取自 `images/world-map/demon-realm-portal.webp`，三種門色沿用入侵表。減少動態模式固定裂隙輪廓，放慢光流、旋流及煙光並保留四顆光粒。
- 世界地圖按鈕在 Worker 回報有魔軍門時，由 `css/demon-realm.css` 播放整顆按鈕的鮮紅脈動，並在左側顯示原創 `images/world-map/demon-realm-alert.png`。門消失即清除，減少動態模式放慢脈動。
- 魔軍入侵進場與結算退場共用封魔塔的黑圈。由 `js/battle-renderer.js` 收合、在全黑時切換場景，再揭幕。模擬同步延後入侵首波與退場後的野外戰鬥。
- 傳奇附魔目標格：`js/ui.js`依已選目標加入`is-targeted`，`css/divine-forge.css`的`forge-enchant-target-glow`以2秒CSS橘框光暈與簡易星形表示已選；名稱置於格旁。命中後`is-matched`停止脈動並改深橘底，移除目標／取回裝備／切換模式隨節點更新清除，減少動態時保留靜態橘框。純UI原創CSS，不使用戰場Preset或新增特效素材。（2026-12-12）

VFX Editor 的 Preset 下拉會在每個 id 後面標出「它被用在哪裡」，這樣挑 preset 時
一眼就看得出哪個特效被誰使用、哪些還是孤兒。

用途來源有兩個：

1. **配置表**（自動掃描，不必維護）
   `config/CSV/Skills2.csv`、`Status.csv` 的特效欄位。
   只要任一欄填了某個 preset id，就算那一列的技能／狀態有在用它。
2. **本檔**（人工維護）
   **程式裡寫死的** preset：普攻、天罰、敵方出手這類不屬於任何一列技能的固定對應
   （`js/data.js` 的 `VFX_COMBAT_DEFAULTS`），以及 Runtime 裡寫死的特殊處理。

**兩邊都有的時候兩邊一起顯示**：表上的技能排前面，本檔的用途接在後面。
例如 `proj-ice-shard` 會標成「水流彈·寒霜擴散、冰霜新星·極致之冰、敵方遠程·冰」。

## 規則

- 特效只存在兩種情況：**配置表填入的**，或**程式裡寫死的**。不應存在第三種情況。
- 程式裡寫死、配置表沒有用到的 preset，**一律登記**在這份清單，標出是誰在用。
- 寫死的對應**表上也有人用**時同樣要登記，否則寫死的那一邊在下拉上是隱形的。
- 不必另外標註「沒有被使用」：下拉上**沒有任何顯示**，就代表它沒有被任何地方使用。

這條規則同時寫在 `AI_RULES.md` 與各 AI 的規範檔裡。

## 為什麼要人工維護一份清單

grep 找得到「哪裡寫死了這個 id」，寫不出「是誰在用」：下拉上要顯示的是「天罰」
「冰屬性敵人的遠程攻擊」這種人看得懂的用途，只有人寫得出來。

但人工清單會過期，所以有 `tests/vfx-preset-usage.test.cjs` 夾住：

- 本檔列的每一個 id 都必須真的存在於 `vfx/presets/`（USAGE-1）
- 本檔列的每一個 id 都必須真的還在 `js/` 裡被引用（刪掉功能卻忘了刪這一列 → 轉紅，USAGE-2）
- `js/` 裡寫死、而配置表沒有的 preset，都必須列在本檔（新增寫死對應卻忘了登記 → 轉紅，USAGE-3）
- `VFX_COMBAT_DEFAULTS` 裡的每一份都必須列在本檔，**表上也有人用的一樣要列**（USAGE-3B）

也就是說：**這份清單不會靜靜地過期**，它只會在你改動的當下轉紅一次。

## 清單

「顯示標籤」就是下拉上接在 id 後面的那串字。要短——太長會把選單撐爆。
同一個 id 有不同用途時各寫一列。

| preset id | 顯示標籤 | 用在哪裡 |
| --- | --- | --- |
| `invasion-warning` | 魔軍入侵·災害預警 | 圓形災害依真實碰撞半徑與元素色投影到地面。 |
| `invasion-fire-wall` | 魔軍入侵·地獄火牆 | 整段碰撞線共用一道低矮火浪，三張共用貼圖以亮度與形狀曲線做出流動，沒有序列幀及粒子。 |
| `invasion-rift` | 魔軍入侵·黑暗裂隙 | 在持續吸引的判定圓內播放渦流。 |
| `invasion-acid-rain` | 魔軍入侵·腐蝕酸雨 | 在全場酸雨生效時播放有限面積的酸雨粒子。 |
| `invasion-mine` | 魔軍入侵·元素地雷 | 依隨機取得的元素調色，使用實際觸發半徑。 |
| `invasion-affliction` | 魔軍入侵·玩家受蝕 | 減益造成扣血或吸收護盾時依共用節流間隔在玩家腳下播放。 |
| `bolt-sky-lightning` | 魔軍入侵·天雷降世 | 落雷在預警結束時落到判定中心。 |
| `proj-meteor-small` | 魔軍入侵·隕石天災落體 | 隕石沿預警結束前的短段飛向落點。 |
| `proj-ice-shard` | 魔軍入侵·寒冰箭雨落體 | 各冰箭朝對應的判定落點飛行。 |
| `hit-icearrow-shatter` | 魔軍入侵·寒冰箭雨爆點 | 冰箭在各落點碎裂。 |
| `pillar-rock-spike` | 魔軍入侵·大地尖刺 | 地刺從判定中心突出。 |
| `ground-mire-magma-10` | 魔軍入侵·烈焰噴泉 | 噴發時間跟隨持續場域。 |
| `invasion-tornado` | 魔軍入侵·毀滅龍捲 | 沿用玩家水龍捲的旋轉柱貼圖，敵方綠色版只有一層。原點和尺寸跟隨追蹤碰撞體。 |
| `ground-mire-poison` | 魔軍入侵·毒沼與腐敗屍骸 | 劇毒沼澤及腐敗屍骸共用毒沼，半徑取各自的場域。 |
| `pillar-light` | 魔軍入侵·神罰光柱 | 金紅光柱在預警結束時落下。 |
| `burst-rock-petrify` | 魔軍入侵·連環地震 | 每波地震各播放一次有限範圍的碎石衝擊。 |
| `burst-ice-blast` | 魔軍入侵·冰霜新星與寒冰葬禮 | 兩種冰系災害共用結霜爆發。 |
| `bolt-chain-lightning` | 魔軍入侵·雷電矩陣 | 持續版紫電由各判定線段的起點接到終點。 |
| `ground-homing-wind-crescent` | 魔軍入侵·風刃亂舞 | 沿用玩家風刃輪廓，播放時用藍綠色並依碰撞體移動。 |
| `burst-detonate-dark` | 魔軍入侵·虛空爆破 | 暗球倒數完畢，在判定中心爆炸。 |
| `invasion-holy-beam` | 魔軍入侵·聖光掃射 | 沿用玩家大地守護「生命反射之盾」的光束。暖金敵方配色共用一張貼圖。預警先顯示細光，生效後加亮加寬，沿碰撞線旋轉，超出播放預算時以單線顯示。 |
| `proj-dark-orb` | 魔軍入侵·暗球／魔彈／亡魂 | 虛空爆破蓄力、追魂魔彈及亡魂詛咒共用暗球。 |
| `burst-fire-shockwave-small` | 魔軍入侵·隕石／死亡／地雷爆炸 | 依判定半徑及所屬元素調整衝擊波。 |
| `proj-lightning` | 魔軍入侵·雷魂潰散 | 每個雷魂沿追蹤彈體移動。 |
| `burst-vacuum-shockwave` | 魔軍入侵·絕命反擊 | 沿反擊彈體的位置及方向播放。 |
| `level-up` | 升級特效 LEVELUP | `js/battle-renderer.js` 的 LEVELUP 事件，在螢幕 float 層由共用 Core／Pixi backend 播放；程序光圈、聚散粒子、螺旋及 String2314 文字皆由同一 Preset 控制。多級升級每200ms播放一次，待播最多10次、播放期間可補入至上限，沿暫停／清場生命週期。 |
| `mark-green` | 天穹崩裂風刃落點 | `js/skills2.js` 的暴風屏障skyfallStars巨大風刃；Runtime依落下物件本體尺寸繪製綠色提示圈，起飛顯示、落地回收，與傷害AOE分開。 |
| `mark-blue` | 天穹崩裂雷殞石落點 | `js/skills2.js` 的暴風屏障skyfallStars雷星；Runtime依雷殞石本體尺寸繪製藍色提示圈，其他角色沿表借用雷球第七階。 |
| `field-water-prison-dome` | 水牢天瀑罩子分層 | Status 表的水牢持續特效；`js/vfx-runtime.js` 將同一份 Preset 的地板和透明罩子拆為前後子部件播放，共用權威半徑及位置。 |
| `hit-basic-irregular` | 普攻 | 我方普通攻擊的命中爆點（含連擊的額外段） |
| `bolt-sky-lightning` | 天罰 | 神鑄特效【天罰】追加的落雷（`js/combat.js`） |
| `hit-lightning` | 天罰 | 天罰落雷的命中爆點 |
| `hit-lightning` | 迅雷穿刺 | 傳奇特效【迅雷穿刺】連鎖的命中爆點 |
| `proj-meteor-small` | 小隕石 | 由 Runtime 依 variant 取用的小隕石投射物 |
| `hit-fire-explosion` | 小隕石 | 小隕石落地的爆點 |
| `slash-enemy-melee` | 敵方近戰 | 敵人近身攻擊的斬擊 |
| `proj-enemy-bolt` | 敵方遠程 | 無屬性敵人的遠程投射物 |
| `hit-enemy` | 敵方命中 | 無屬性敵人打中我方的爆點（近戰與遠程共用） |
| `proj-dragon-devour` | 敵方遠程·火 | 火屬性敵人的遠程投射物 |
| `proj-ice-shard` | 敵方遠程·冰 | 冰屬性敵人的遠程投射物 |
| `proj-lightning` | 敵方遠程·雷 | 雷屬性敵人的遠程投射物 |
| `proj-poison-drop` | 敵方遠程·毒 | 毒屬性敵人的遠程投射物 |
| `proj-light-orb` | 敵方遠程·光 | 光屬性敵人的遠程投射物 |
| `proj-dark-orb` | 敵方遠程·暗 | 暗屬性敵人的遠程投射物 |
| `proj-earth-rock` | 敵方遠程·地 | 地屬性敵人的遠程投射物 |
| `proj-wind-crescent` | 敵方遠程·風 | 風屬性敵人的遠程投射物 |
| `hit-fire` | 敵方命中·火 | 火屬性敵人打中我方的爆點（近戰與遠程共用） |
| `hit-ice` | 敵方命中·冰 | 冰屬性敵人打中我方的爆點 |
| `hit-lightning` | 敵方命中·雷 | 雷屬性敵人打中我方的爆點 |
| `hit-poison` | 敵方命中·毒 | 毒屬性敵人打中我方的爆點 |
| `hit-light` | 敵方命中·光 | 光屬性敵人打中我方的爆點 |
| `hit-dark` | 敵方命中·暗 | 暗屬性敵人打中我方的爆點 |
| `hit-earth` | 敵方命中·地 | 地屬性敵人打中我方的爆點 |
| `hit-wind` | 敵方命中·風 | 風屬性敵人打中我方的爆點 |
| `boss-oni-eye` | 鬼面眼睛紅光 | 第5隻封魔塔BOSS（NPC tower_boss_5）的常駐特效；`js/boss-oni-fx.js` 以 `VFX_COMBAT_DEFAULTS.bossOni` 取用，對準模型 Eye_L／Eye_R 掛點，每眼一份，循環。 |
| `boss-oni-mist` | 鬼面紅霧拖尾 | 鬼面BOSS的常駐紅霧；`js/boss-oni-fx.js` 對準模型 Fx_Back 掛點循環播放，粒子為世界座標，BOSS 移動時自然拖尾。 |
| `boss-oni-ram-hit` | 鬼面撞擊 | 鬼面BOSS攻擊動作 Attack1（臉部衝撞）的撞擊爆點；`js/boss-oni-fx.js` 在動作 0.633 秒的撞擊格播在目標身上。 |
| `boss-oni-spit` | 鬼面吐氣 | 鬼面BOSS攻擊動作 Attack2 吐出小骷髏時，嘴前（Fx_Mouth）的綠氣。 |
| `boss-oni-skull` | 鬼面小骷髏 | 鬼面BOSS攻擊動作 Attack2 的三顆小骷髏飛行物（一顆射向目標、兩顆左右偏 30 度各飛 60 米）；`js/boss-oni-fx.js` 逐幀移動。 |
| `boss-oni-skull-hit` | 鬼面小骷髏命中 | 鬼面BOSS射向目標的那顆小骷髏抵達目標時的爆點。 |
| `boss-oni-flame` | 鬼面火焰 | 鬼面BOSS攻擊動作 Attack3 的火焰；`js/boss-oni-fx.js` 從 Fx_Mouth 沿目標方向播放，以 scaleX＝距離/200 拉長，最長 15 米。 |
| `boss-oni-shatter` | 鬼面碎裂 | 鬼面BOSS死亡動作第 2 秒碎裂時在身體中心的爆散（紅霧、火星、碎屑）。 |
| `boss-oni-spit-blue` | 鬼面藍版吐氣 | 第22層藍色鬼面（tower_boss_22）攻擊動作 Attack2 的嘴前吐氣；`js/boss-oni-fx.js` 取 `VFX_COMBAT_DEFAULTS.bossOni.variants`。 |
| `boss-oni-skull-blue` | 鬼面藍版小骷髏 | 第22層藍色鬼面攻擊2 的三顆小骷髏飛行物（青藍色）。 |
| `boss-oni-skull-hit-blue` | 鬼面藍版小骷髏命中 | 第22層藍色鬼面射向目標的小骷髏抵達時的爆點。 |
| `boss-oni-flame-blue` | 鬼面藍版火焰 | 第22層藍色鬼面攻擊3 的藍白色火焰，其餘規則同紅版。 |
| `boss-oni-spit-purple` | 鬼面紫版吐氣 | 第39層紫色鬼面（tower_boss_39）攻擊動作 Attack2 的嘴前吐氣。 |
| `boss-oni-skull-purple` | 鬼面紫版小骷髏 | 第39層紫色鬼面攻擊2 的三顆小骷髏飛行物（紫色）。 |
| `boss-oni-skull-hit-purple` | 鬼面紫版小骷髏命中 | 第39層紫色鬼面射向目標的小骷髏抵達時的爆點。 |
| `boss-oni-flame-purple` | 鬼面紫版火焰 | 第39層紫色鬼面攻擊3 的紫色火焰，其餘規則同紅版。 |
| `boss-oni-eye-blue` | 鬼面藍版眼睛 | 第22層藍色鬼面（tower_boss_22）的常駐眼睛光，藍色；規則同紅版。 |
| `boss-oni-mist-blue` | 鬼面藍版霧氣 | 第22層藍色鬼面的常駐拖尾霧氣，藍色。 |
| `boss-oni-eye-purple` | 鬼面紫版眼睛 | 第39層紫色鬼面（tower_boss_39）的常駐眼睛光，紫色。 |
| `boss-oni-mist-purple` | 鬼面紫版霧氣 | 第39層紫色鬼面的常駐拖尾霧氣，紫色。 |
| `boss-lich-orb-glow` | 巫妖法球紫光 | 第13隻封魔塔BOSS 骸骨巫妖（tower_boss_13）左手法球的常駐紫光；`js/boss-lich-fx.js` 每幀對準 Fx_Orb 掛點，死亡時收掉。 |
| `boss-lich-charge` | 巫妖施法蓄力 | 骸骨巫妖三個施法動作的蓄力漩渦：攻擊1／攻擊3 在 Fx_Orb（法球），攻擊2 在 Fx_Staff（杖頭骷髏），從蓄力格持續到出手格。 |
| `boss-lich-muzzle` | 巫妖出手閃光 | 骸骨巫妖三個施法動作出手格的閃光，朝目標方向。 |
| `boss-lich-bolt` | 巫妖法術子彈 | 骸骨巫妖攻擊1（左手推出法球）與攻擊2（舉杖砸地）的法術子彈飛行物；`js/boss-lich-fx.js` 逐幀追向目標。 |
| `boss-lich-bolt-hit` | 巫妖法術子彈命中 | 骸骨巫妖法術子彈抵達目標時的爆點。 |
| `boss-lich-orb-big` | 巫妖大法球 | 骸骨巫妖攻擊3（浮空雙手施法）的大法球飛行物。 |
| `boss-lich-orb-big-hit` | 巫妖大法球命中 | 骸骨巫妖大法球抵達目標時的爆點。 |
| `boss-lich-orb-glow-frost` | 巫妖法球冰青光 | 第30層霜骨巫妖（tower_boss_30，骸骨巫妖第 2 套白袍青綠貼圖）左手法球的常駐光，冰青色；規則同紫色版。 `js/boss-lich-fx.js` 依 `VFX_COMBAT_DEFAULTS.bossLich.variants.tower_boss_30` 取用。 |
| `boss-lich-charge-frost` | 巫妖冰青蓄力 | 霜骨巫妖（tower_boss_30）施法蓄力漩渦，冰青色；規則同紫色版。 `js/boss-lich-fx.js` 依 `VFX_COMBAT_DEFAULTS.bossLich.variants.tower_boss_30` 取用。 |
| `boss-lich-muzzle-frost` | 巫妖冰青出手閃光 | 霜骨巫妖（tower_boss_30）出手格閃光，冰青色。 `js/boss-lich-fx.js` 依 `VFX_COMBAT_DEFAULTS.bossLich.variants.tower_boss_30` 取用。 |
| `boss-lich-bolt-frost` | 巫妖冰青法術子彈 | 霜骨巫妖（tower_boss_30）攻擊1／攻擊2 的法術子彈，冰青色。 `js/boss-lich-fx.js` 依 `VFX_COMBAT_DEFAULTS.bossLich.variants.tower_boss_30` 取用。 |
| `boss-lich-bolt-hit-frost` | 巫妖冰青子彈命中 | 霜骨巫妖（tower_boss_30）法術子彈命中爆點，冰青色。 `js/boss-lich-fx.js` 依 `VFX_COMBAT_DEFAULTS.bossLich.variants.tower_boss_30` 取用。 |
| `boss-lich-orb-big-frost` | 巫妖冰青大法球 | 霜骨巫妖（tower_boss_30）攻擊3 的大法球，冰青色。 `js/boss-lich-fx.js` 依 `VFX_COMBAT_DEFAULTS.bossLich.variants.tower_boss_30` 取用。 |
| `boss-lich-orb-big-hit-frost` | 巫妖冰青大法球命中 | 霜骨巫妖（tower_boss_30）大法球命中爆點，冰青色。 `js/boss-lich-fx.js` 依 `VFX_COMBAT_DEFAULTS.bossLich.variants.tower_boss_30` 取用。 |
| `boss-lich-orb-glow-blood` | 巫妖法球血紅光 | 第47層血咒巫妖（tower_boss_47，骸骨巫妖第 3 套血紅長袍貼圖）左手法球的常駐光，血紅色；規則同紫色版。 `js/boss-lich-fx.js` 依 `VFX_COMBAT_DEFAULTS.bossLich.variants.tower_boss_47` 取用。 |
| `boss-lich-charge-blood` | 巫妖血紅蓄力 | 血咒巫妖（tower_boss_47）施法蓄力漩渦，血紅色；規則同紫色版。 `js/boss-lich-fx.js` 依 `VFX_COMBAT_DEFAULTS.bossLich.variants.tower_boss_47` 取用。 |
| `boss-lich-muzzle-blood` | 巫妖血紅出手閃光 | 血咒巫妖（tower_boss_47）出手格閃光，血紅色。 `js/boss-lich-fx.js` 依 `VFX_COMBAT_DEFAULTS.bossLich.variants.tower_boss_47` 取用。 |
| `boss-lich-bolt-blood` | 巫妖血紅法術子彈 | 血咒巫妖（tower_boss_47）攻擊1／攻擊2 的法術子彈，血紅色。 `js/boss-lich-fx.js` 依 `VFX_COMBAT_DEFAULTS.bossLich.variants.tower_boss_47` 取用。 |
| `boss-lich-bolt-hit-blood` | 巫妖血紅子彈命中 | 血咒巫妖（tower_boss_47）法術子彈命中爆點，血紅色。 `js/boss-lich-fx.js` 依 `VFX_COMBAT_DEFAULTS.bossLich.variants.tower_boss_47` 取用。 |
| `boss-lich-orb-big-blood` | 巫妖血紅大法球 | 血咒巫妖（tower_boss_47）攻擊3 的大法球，血紅色。 `js/boss-lich-fx.js` 依 `VFX_COMBAT_DEFAULTS.bossLich.variants.tower_boss_47` 取用。 |
| `boss-lich-orb-big-hit-blood` | 巫妖血紅大法球命中 | 血咒巫妖（tower_boss_47）大法球命中爆點，血紅色。 `js/boss-lich-fx.js` 依 `VFX_COMBAT_DEFAULTS.bossLich.variants.tower_boss_47` 取用。 |
| `boss16-ghostfire` | 冥火女妖手上鬼火 | 第16隻封魔塔BOSS 冥火女妖（tower_boss_16）兩手掌上常駐的紫色鬼火（寫實火焰序列，世界座標粒子，飄移時拖尾）；`js/boss-wraith-fx.js` 每幀對準 Fx_FireL／Fx_FireR 掛點，死亡時收掉。 |
| `boss16-charge` | 冥火女妖施法蓄力 | 冥火女妖三個施法動作的蓄力（火星與火苗往手心吸、手上火焰燒旺）：攻擊1 右手，攻擊2／攻擊3 雙手，從蓄力格持續到出手格。 |
| `boss16-muzzle` | 冥火女妖出手閃光 | 冥火女妖出手格的紫色閃光與火焰爆開，攻擊1 在右手，攻擊2／攻擊3 在兩手中間。 |
| `boss16-bolt` | 冥火女妖鬼火彈 | 冥火女妖攻擊1（右手推掌）的遠程鬼火彈，拖著火尾飛向玩家胸口；`js/boss-wraith-fx.js` 逐幀追向目標。 |
| `boss16-bolt-hit` | 冥火女妖鬼火彈命中 | 鬼火彈抵達目標時炸開的紫火。 |
| `boss16-orb-big` | 冥火女妖大鬼火球 | 冥火女妖攻擊2（雙手推出，飛向胸口）與攻擊3（雙手高舉砸下，飛向腳下）的大鬼火球，較慢、周圍有火星環繞。 |
| `boss16-orb-big-hit` | 冥火女妖大鬼火球命中 | 大鬼火球抵達目標時的爆炸，比鬼火彈大。 |
| `boss16-pillar` | 冥火女妖鬼火火柱 | 冥火女妖攻擊3 的大鬼火球砸在玩家腳下後噴出的紫色火柱（與 `boss16-orb-big-hit` 同時播放）。 |
| `boss16-ghostfire-cyan` | 蒼焰女妖手上青色鬼火 | 第33層蒼焰女妖（tower_boss_33，冥火女妖第 2 套材質）兩手常駐的青色鬼火；規則同紫色版，圖集為 `ghostfire-cyan_256x256.png`。 `js/boss-wraith-fx.js` 依 `VFX_COMBAT_DEFAULTS.bossWraith.variants.tower_boss_33` 取用。 |
| `boss16-charge-cyan` | 蒼焰女妖青色蓄力 | 蒼焰女妖（tower_boss_33）施法蓄力，青色；規則同紫色版。 `js/boss-wraith-fx.js` 依 `VFX_COMBAT_DEFAULTS.bossWraith.variants.tower_boss_33` 取用。 |
| `boss16-muzzle-cyan` | 蒼焰女妖青色出手閃光 | 蒼焰女妖（tower_boss_33）出手格閃光，青色。 `js/boss-wraith-fx.js` 依 `VFX_COMBAT_DEFAULTS.bossWraith.variants.tower_boss_33` 取用。 |
| `boss16-bolt-cyan` | 蒼焰女妖青色鬼火彈 | 蒼焰女妖（tower_boss_33）攻擊1 的遠程鬼火彈，青色。 `js/boss-wraith-fx.js` 依 `VFX_COMBAT_DEFAULTS.bossWraith.variants.tower_boss_33` 取用。 |
| `boss16-bolt-hit-cyan` | 蒼焰女妖青色鬼火彈命中 | 蒼焰女妖（tower_boss_33）鬼火彈命中，青色。 `js/boss-wraith-fx.js` 依 `VFX_COMBAT_DEFAULTS.bossWraith.variants.tower_boss_33` 取用。 |
| `boss16-orb-big-cyan` | 蒼焰女妖青色大鬼火球 | 蒼焰女妖（tower_boss_33）攻擊2／攻擊3 的大鬼火球，青色。 `js/boss-wraith-fx.js` 依 `VFX_COMBAT_DEFAULTS.bossWraith.variants.tower_boss_33` 取用。 |
| `boss16-orb-big-hit-cyan` | 蒼焰女妖青色大鬼火球命中 | 蒼焰女妖（tower_boss_33）大鬼火球命中，青色。 `js/boss-wraith-fx.js` 依 `VFX_COMBAT_DEFAULTS.bossWraith.variants.tower_boss_33` 取用。 |
| `boss16-pillar-cyan` | 蒼焰女妖青色火柱 | 蒼焰女妖（tower_boss_33）攻擊3 砸地後的火柱，青色。 `js/boss-wraith-fx.js` 依 `VFX_COMBAT_DEFAULTS.bossWraith.variants.tower_boss_33` 取用。 |
| `boss16-ghostfire-ember` | 赤焰女妖手上橘紅火焰 | 第50層赤焰女妖（tower_boss_50，冥火女妖第 3 套材質）兩手常駐的橘紅色火焰；規則同紫色版，圖集為 `ghostfire-ember_256x256.png`。 `js/boss-wraith-fx.js` 依 `VFX_COMBAT_DEFAULTS.bossWraith.variants.tower_boss_50` 取用。 |
| `boss16-charge-ember` | 赤焰女妖橘紅蓄力 | 赤焰女妖（tower_boss_50）施法蓄力，橘紅色；規則同紫色版。 `js/boss-wraith-fx.js` 依 `VFX_COMBAT_DEFAULTS.bossWraith.variants.tower_boss_50` 取用。 |
| `boss16-muzzle-ember` | 赤焰女妖橘紅出手閃光 | 赤焰女妖（tower_boss_50）出手格閃光，橘紅色。 `js/boss-wraith-fx.js` 依 `VFX_COMBAT_DEFAULTS.bossWraith.variants.tower_boss_50` 取用。 |
| `boss16-bolt-ember` | 赤焰女妖橘紅火彈 | 赤焰女妖（tower_boss_50）攻擊1 的遠程火彈，橘紅色。 `js/boss-wraith-fx.js` 依 `VFX_COMBAT_DEFAULTS.bossWraith.variants.tower_boss_50` 取用。 |
| `boss16-bolt-hit-ember` | 赤焰女妖橘紅火彈命中 | 赤焰女妖（tower_boss_50）火彈命中，橘紅色。 `js/boss-wraith-fx.js` 依 `VFX_COMBAT_DEFAULTS.bossWraith.variants.tower_boss_50` 取用。 |
| `boss16-orb-big-ember` | 赤焰女妖橘紅大火球 | 赤焰女妖（tower_boss_50）攻擊2／攻擊3 的大火球，橘紅色。 `js/boss-wraith-fx.js` 依 `VFX_COMBAT_DEFAULTS.bossWraith.variants.tower_boss_50` 取用。 |
| `boss16-orb-big-hit-ember` | 赤焰女妖橘紅大火球命中 | 赤焰女妖（tower_boss_50）大火球命中，橘紅色。 `js/boss-wraith-fx.js` 依 `VFX_COMBAT_DEFAULTS.bossWraith.variants.tower_boss_50` 取用。 |
| `boss16-pillar-ember` | 赤焰女妖橘紅火柱 | 赤焰女妖（tower_boss_50）攻擊3 砸地後的火柱，橘紅色。 `js/boss-wraith-fx.js` 依 `VFX_COMBAT_DEFAULTS.bossWraith.variants.tower_boss_50` 取用。 |
| `en-poison-cross` | 毒素加持 | 配置表指定；`js/vfx-runtime.js` 將 flow 圖層拆成同份 Preset 的四臂，各含三段無縫材質，依權威事件逐步顯露／投影與回收 |
| `ground-firewall` | 火牆 | `js/vfx-runtime.js` 寫死的火牆三柱播放處理（火龍捲第 7 階在 2026-09-12 由無限火牆改成無限火龍後，技能表已經沒有任何一列填它） |
| `bolt-chain-travel-bluewhite` | 連鎖閃電彈射 | Skills2 第 1 階攻擊特效指定；`js/vfx-runtime.js` 另有此 Preset 的圖集寬度及移動端點追蹤處理 |
| `hit-thunderstrike-bluewhite` | 落雷命中 | `js/vfx-runtime.js` playRole 的受擊角色：填這份時改走 playThunderstrike（腳底錨定、跟著目標走的落雷擺法）。2026-09-18 補登記——Codex 15942105 起程式寫死了它，目前沒有任何表格填入（落雷術第 1 階的攻擊特效是 `bolt-thunderstrike-bluewhite`）。 |

敵人專用技能（2026-10-13）：菁英、高級菁英、野外 BOSS、封魔塔 BOSS 的技能特效已全部改填在 Skills2 表（類別＝enemy），屬於「配置表填入」，不在這份清單；`js/elite.js`、`js/elite_data.js` 不再寫死任何 preset id（tests/elite-data.test.cjs 的 ELITE-DATA-5 守著）。

除了 `js/vfx-runtime.js` 那三列，上面全部來自 `js/data.js` 的
`VFX_COMBAT_DEFAULTS`（2026-09-03 建立，目錄來源是 `tools/vfx/authoring/vfx-catalog.cjs` 的
`COMBAT_DEFAULTS`）。各組是誰在用：`basicAttack` 在 `js/combat.js`（普攻）、`smite` 在
`js/combat.js`（神鑄特效天罰）、
敵方的幾組經由 `vfxEnemyRoles()` 在 `js/combat.js`、
`meteorSmall` 由 Runtime 依 variant 取用。

### 更新紀錄

- **2026-09-09**：普攻原本掛 `slash-phys-big`（斬擊本體）＋ `proj-swordwave`（飛出的劍氣）＋
  `hit-phys`，後來整組換成單一的命中爆點，爆點本身又從 `hit-basic-burst` 換成
  `hit-basic-irregular`（兩次都是 USAGE-2／3 抓到的）。`slash-phys-big` 與 `proj-swordwave`
  因此變成孤兒——preset 檔還在，但遊戲裡已經沒有人用。
- **2026-09-14**：使用者回報敵方的冰片子彈在遊戲裡到處都是，下拉上卻沒標。原因是舊規則
  「表上有人用就不必登記，而且表上有的就不顯示本檔」——`proj-ice-shard` 被水流彈與冰霜新星的
  階段用到，冰屬性敵人那一邊就整個隱形。同樣被吃掉的還有毒／風的敵方投射物、七種屬性的
  敵方爆點、小隕石的爆點與兩種連鎖電擊。規則改成兩邊一起顯示，這些全部補登記，由 USAGE-3B 守住。
  同時把 `bolt-sky-lightning` 的「天罰／連鎖閃電」更正為「天罰／雷霆過載」：
  `chainLightning` 那一組是潛力技能雷霆過載在用，不是技能表上的【連鎖閃電】。
- **2026-09-14 補充**：同一天一度把 `ground-firewall` 放進另一段「程式有引用、但不算用途」，
  讓它在下拉上顯示成孤兒。使用者指正：特效只存在兩種情況——配置表填入的、程式裡寫死的，
  寫死的都必須寫在清單裡，才能一眼看出哪個特效被誰使用。已改回清單並拿掉那一段。
  使用者並說明：不必另外標註「沒有被使用」，下拉上沒有任何顯示就代表沒有被使用。
- **2026-09-29**：使用者回報下拉上標著「傳說連鎖閃電」，但遊戲裡查遍特效也沒有這個名字——
  那不是任何東西的名稱，是當初在文件上取的描述。實際在用的是兩個**傳奇特效**：
  【閃電飛越】（施放魔法技能時觸發）與【迅雷穿刺】（突刺命中時附加），兩者走同一條
  `legendaryScheduleChain`（2026-09-29 舊版技能移除後【閃電飛越】已刪，只剩【迅雷穿刺】）。使用者要求「用在傳說特效就顯示傳說特效的名稱」，因此
  `bolt-sky-lightning`／`bolt-chain-lightning`／`hit-lightning` 三列拆成一個使用者一列，
  標籤一律採 `Equipment_Affix.csv`（傳奇／神鑄特效）與 `Skills.csv`（潛力技能）上的名稱。
  由 USAGE-17 守住：「用在哪裡」講了是哪一種來源，標籤就必須是那張表上的名稱本身，
  設計師改名時當場轉紅。

## 格式規定（測試會檢查）

- 表格只有三欄，順序固定：id、顯示標籤、用在哪裡。
- id 一律用反引號包起來，不加副檔名。
- 顯示標籤不得含有括號（半形或全形）或逗號——它會被塞進 `「<id>（<標籤>）」` 這個字串裡。
- 同一個 id 有不同用途時各寫一列，兩列的標籤不要一樣。

## 新增一筆的時機

在 `js/` 裡新增一個「寫死的 preset」的時候——**不管表上是不是也有人在用**。
如果那個對應**應該**填在表上，正確的做法是去填表，不是登記到這裡；
本檔是給「結構上沒有欄位可填」的情況用的，不是給偷懶用的。

## 程式寫死的介面轉場

- 背包神鑄流光由 `js/ui-forged-fx.js` 依裝備品質色產生雙光頭旋轉圖集，沿用 3.2 秒週期與各格獨立相位。每次更新最多補八個圖集影格。共用畫布只覆蓋背包可視區並繪製相交的格子，淡化格略過，隱藏後停止更新。拖曳捲動期間保留格子原有的品質外框，流光在捲動停止後按目前可見位置恢復。減少動態時只補需要的靜態相位。（2026-12-10）
- 熔爐寶箱開啟：`js/ui-chest.js`載入`images/chests/opening/`的五品質25幀透明圖集，來源為Blender完整貼圖雙端蓋／內外雙弧面箱蓋／四邊厚壁／厚框與內收斜壁／較窄深處內襯及四角亮邊／固定箱體與同一後緣鉸鏈，原有自製箱圖作貼圖，端蓋取無透明區域、外殼延展自身邊緣色以避免透明破洞；展示角度使外頂與內凹同時可見；內襯與箱底的細紋、邊框、角花、捲草、品質徽紋及襯墊壓紋為自製。`css/chest.css`以JS時間常數分段傳入CSS，圖片解碼且CSS Animation.ready後才開始倒數並扣除CSS已播放時間，名義時長1.65秒、等待實際抵達才揭示；箱體先在正中央以原箱圖2.2倍大小、較前版三倍位移／旋轉幅度抖動1.5秒並歸位，後0.15秒快速播放圖集，同時將箱體縮至原圖0.6倍並移至上方安全區、停在全開幀；光暈不參與箱體縮放，只跟隨位移，以完整半徑加12px留白確保飛行／停靠不裁切。搖晃結束時由掀蓋animationstart事件與提前光效計時器加上has-opening-fx，CSS發散光暈／光束立即顯示並以24秒／18秒反向持續旋轉，共用普通銀白、稀有藍、史詩紫、傳說橘、神話金品質色；掀蓋及上移實際完成才顯示第一行獎勵，其後每 100 毫秒揭示一行（每秒 10 行），物品區下移一行、最多同時顯示十行、超量捲動，玩家手動拖曳／滾輪／觸控／捲動鍵操作後立即全顯示並停止逐行計時，程式跳捲與縮放不略過，並開放確認，確認或Esc清除動畫／提前光效與開箱計時／觀察器及排隊演出。系統減少動態仍播放指定抖動／開蓋／上移與旋轉光暈，僅略過物品彈跳，1500ms起光效、1650ms後待實際抵達再揭示；Blender來源移除BodyRim／LidFrame八根重複桿，消除橫穿鎖飾的直線，保留SolidMouthRim與四邊厚壁；載入失敗退回原箱圖。不呼叫戰場Preset，來源見`images/chests/opening/SOURCE.md`；外部GIF及使用者提供Steam影片僅參考動作節奏，未取用像素。（2026-11-29）
- 熔爐寶箱獲得圖示：`js/ui-chest.js`為金幣、各類資源材料、遺物、寶石、符文及R6以上裝備建立獨立`nfc-res-quality-fx`光層。`css/chest.css`以遮罩圓角框及旋轉conic-gradient繪製3.2秒一圈的品質光框，既有神話／創世／混沌偽元素與物品圖不旋轉；裝備依`itemFrameColor`、寶石依`GEM_TIER_COLORS`、符文依`RUNE_BY_ID.color`，其餘資源沿各自識別色、遺物沿金色圓框。只渲染虛擬視區，捲動以rAF合併並保留重疊格／動畫，只更新進出格，神話底圖共用InventorySkin快取；快速捲動保留靜態外暈、暫停並略過光框遮罩，停下120ms後從原相位續播。滑鼠拖曳放開依速度慣性減速，速度越快滑越遠，再次操作／碰頂底／關閉即停，逐幀使用快取捲動邊界、不重讀版面；太古標記沿背包改為品質色1px菱形。未揭示格暫停光框動畫；系統減少動態仍保留旋轉光框，確認／Esc隨原開箱清理取消。純CSS自製效果，不新增或呼叫戰場Preset與獨立素材。（2026-11-29）
- 序章第四鏡的持劍演出由 Asset 的 `extended-shot-four/shot.js` 及 `rise-scene.js` 合成。半跪以 0.5 秒柔焦疊化接到持劍，披風破邊隨風變形。白色遮罩從第 0 至 6 秒漸亮到 28%。上浮白光粒子以三層發光疊合，發射速率前 4 秒逐步提高到前版兩倍。以初版四倍的遠、近景環繞速度烘入正式連播。（2026-11-18）
- 序章第二鏡群墜背景由 Asset 的 `extended-shot-two/shot-two-effects.js` 分層合成。深淵遠雲與三片近處雲壁分速漂移，前後霧層由各自風速推移，合成後烘焙至正式連播。（2026-11-18）
- 序章第三鏡倒地的布料由 Asset 的 `extended-shot-three-35.5s/shot-ground.js` 遮罩合成，沿用 `extended-shot-four/cloth-motion.js` 變形。遠景控制腰側和肩後破布，近景控制兜帽破邊、胸腹布褶及肩後碎布。布料在透明圖層上以減半的幅度飄動，盔甲由固定底層繪製。肩後和兜帽下緣的布尾由固定端向左飄，套用到倒地演出和第四鏡的金光銜接。（2026-11-18）
- 序章第三鏡天使現身前的荒谷煙塵由 Asset 的 `extended-shot-three-35.5s/shot-ground.js` 合成。雲團與貼地尾跡沿同一風向推移，以紋理擾動羽化邊緣。天使圖層保持隱藏，直到轉場完成且煙塵開始散開，再烘焙至正式連播。（2026-11-18）
- 序章第二鏡大天使長的焦黑破甲、橘紅金屬反光、氣流拉扯的火舌、煙灰碎屑與流光翼由 Asset 的 `extended-shot-two/commander-impact.js` 接到原角色與鏡頭時序，分層合成後烘焙至遊戲正式成片的第 16 至 34 秒。火焰沿用 `source/shot-fire.js` 的程序紋理。（2026-11-18）
- 序章第五鏡聖劍白光由 Asset 的 `extended-shot-five/finale-fx.js` 合成。從第 3 秒起，劍柄、護手和劍身多處向外放射白色光束，光束繞各自的發光位置以每秒 6 度順時針旋轉，並和柔光一同逐漸擴大。光束及光暈尺寸縮至前版的 70%，沿用原亮度曲線。光層跟隨人物近景的位移，從第 14.9 秒起與場景一起淡出，第 19.95 秒達到全黑，烘焙到序章成片。（2026-11-18）
- 開頭序章第二版：js/intro-data.js 指定四幕時序，js/intro-motion.js 與 css/intro.css 繪製裂隙脈動／閃電、碎塊、燃燒旗布／灰燼、落羽、疾雲、風沙、枯草骨骸及鬼火／逼近亡靈。人物使用自製透明素材的連續2D網格變形；所有動態共用IntroPlayer總時鐘，背景、停格、略過、中止與結尾一併暫停／清理，減少動態改為完整靜態人物。來源為自製素材與程序圖形，不呼叫戰場Preset。（2026-11-06）
- 寶石合成／拆解：js/ui-gem-workshop.js 共用下列轉換的CSS黃白聖光、70%亮度與2秒計時；合成涵蓋原料及產出配方，獨立GEM_COMPOSE_FX_MS=2000與CSS gem-compose-flash在兩秒內從scale(0.1)連續放大至scale(1.4)，結束前保持最大亮度；單次、同階全部及全部合成至最高共用同一段演出。拆解涵蓋九宮格及右側產出，沿用原效果。按下即播放，權威確認且兩秒結束後才顯示成功；減少動態時合成光暈保持最大尺寸，以gem-compose-brighten在同一個兩秒內由初始亮度連續增亮至原最大亮度，結束後清除，保留亮框，拆解沿用靜態亮框。不使用圖片或戰場Preset。
- 寶石轉換：js/ui.js 的 runGemConvert 在點擊時啟動，css/gems.css 的 gconv-convert-glow／gconv-convert-icon／gconv-convert-flash 以CSS畫黃白聖光亮框、寶石增亮、光核心及溢出格子的大光暈；光暈強度為原白光70%，起始即有光、末段淡出。時長由 GEM_CONVERT_FX_MS 同時供CSS與清理計時，結束且權威確認後才提示成功。用於九宮格原料及右側產出，不使用圖片或戰場Preset；減少動態時改為靜態亮框，仍保留處理時間。
- 開始選單荒原背景：`js/start-menu-background.js` 疊加隨強弱陣風鼓起的整片旗布。沙霧、餘燼及鎧甲胸縫與斷劍等位置的青綠魂火由左往右，左下加倍飛砂沿羽化遮罩消散。遠山火光依底圖暖色遮罩閃動，右上火線的煙塵翻捲上升，底部受火光照亮並帶細小餘燼。中央拱門後偶發紅色閃電。選單與分頁可見時播放，減少動態時放慢節奏並降低擺幅及風沙不透明度。右側廢拱門以初版底圖暗部局部合成，素材見 `images/start-menu/SOURCE.md`。（2026-11-12）
- 開始選單紅寶石：`css/start-menu.css` 以 3 秒為一輪，兩次明暗起伏疊加暖紅暈和交叉亮芒，隨標誌等比定位。減少動態時呈靜態紅光。（2026-11-12）
- 開始選單中央拱門聖光：`js/start-menu-background.js` 將局部移除石雕花格的 `gate-light-clear.png` 按底圖座標貼入拱門與右側薄雲，在邊界羽化。門洞內使用貼圖霧光做低幅位移，減少動態時放慢並縮小位移。（2026-11-12）
