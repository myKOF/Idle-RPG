# 冥火女妖 BOSS16（鬼火女法師）

使用者 2026-12-17 交付 `BOSS16.glb`（第 16 隻封魔塔BOSS第 1 套材質，已綁骨架、沒有動作），要求：

- 做移動、攻擊×3、死亡五段動作；移動不是走或跑，而是像鬼魂在天上飄。
- 攻擊是魔法攻擊，不是用手打。
- 清掉兩手腕垂到腳邊的飄帶；手上兩團鬼火網格換成動態的粒子特效（要寫實的火焰，不要像素風、不要太濃）。
- 三招攻擊的特效做成遠程飛行子彈攻擊玩家（2026-12-18）。
- 第 2 套材質 `BOSS16_2.glb`（2026-12-18）：清理與動作照第 1 套套用，雙手火焰改成青色，接入遊戲。
- 第 3 套材質 `BOSS16_3.glb`（2026-12-18）：比照第 2 套，火焰改成橘紅色。

Claude 在 Blender 5.2 以腳本完成清理、掛點與五段動作，鬼火特效用專案的 VFX Preset 製作。外部素材只有鬼火圖集的來源照片（素材庫 `new_materials/fire`，CC0）。

| 遊戲動作 | 內容 | 時長 |
| --- | --- | ---: |
| Walk | 鬼魂般的空中飄行：離地 0.22 米上下浮沉，長袍與袖子往後拖曳波動（站立共用第 0 格） | 1.33秒 |
| Attack1 | 右手收到胸前聚能，往前推掌放出鬼火彈 | 1.20秒 |
| Attack2 | 雙手在胸前合攏聚能，雙掌一起推出大鬼火球 | 1.33秒 |
| Attack3 | 浮高、雙手托過頭頂聚成大鬼火球，再往前下方砸向目標腳下 | 1.60秒 |
| Die | 後仰尖嘯、雙手向上掙扎，往下崩落、趴伏在攤開的長袍上 | 2.40秒 |

左右以角色自己為準。

## 鬼火與遠程鬼火子彈

女妖的普攻在模擬層是一般的敵方遠程出手；畫面端由 `js/boss-wraith-fx.js` 攔下這則出手事件，不畫通用的敵方投射物，改在實際播放的施法動作的出手格，從手上發射鬼火子彈飛向玩家（命中、傷害與時序仍由模擬層決定）：

| 動作 | 蓄力（格） | 出手（格） | 發射點 | 子彈 → 命中 | 飛行 |
| --- | ---: | ---: | --- | --- | --- |
| Attack1 | 3 | 15 | 右手 Fx_FireR | `boss16-bolt` → `boss16-bolt-hit`（胸口） | 最快（9 模型公尺／秒） |
| Attack2 | 4 | 22 | 兩手中間 | `boss16-orb-big` → `boss16-orb-big-hit`（胸口） | 較慢（6.5） |
| Attack3 | 4 | 34 | 兩手中間 | `boss16-orb-big` → `boss16-orb-big-hit`＋`boss16-pillar`（腳下） | 8，斜砸到腳下後噴出火柱 |

- 兩手常駐 `boss16-ghostfire`（對準 Fx_FireL／Fx_FireR），死亡時收掉。
- 蓄力期間在出手的手上播 `boss16-charge`（跟著手走），出手時在發射點播 `boss16-muzzle`。
- 飛行速度以模型公尺計，乘上本體在畫面上的每公尺像素。子彈不帶旋轉：火焰一律往上竄，火尾由留在原地的世界座標粒子自然形成。
- 普攻在三招之間隨機挑、不連續兩下同一招（與鬼面、巫妖相同）；技能施放一律用 Attack3 動作，特效由技能表負責。動作沒播出來時，等 1.8 秒仍從右手發一顆鬼火彈，讓命中照樣顯示。
- Preset 由 `tools/vfx/authoring/author/boss16.cjs` 製作，id 在 `js/data.js` 的 `VFX_COMBAT_DEFAULTS.bossWraith`，並登記在 `docs/vfx/VFX_PRESET_USAGE_OUTSIDE_TABLES.md`（程式寫死的特效）。
- `js/battle-renderer.js` 把女妖加進共用掛勾 `S.bossFx`（與鬼面、巫妖同一組）。
- 鬼火圖集 `claude-authored/boss16-void-empress-20261217/vfx/ghostfire-photo_256x256.png` 已登記在 `vfx/asset-index.json`，語意規則 `claude/boss16-ghostfire-photo`（`vfx/semantic-rules.json`）。遊戲用的複本由 `tools/vfx/export-assets.cjs` 匯出到 `images/vfx/assets/`。

## 第 2 套：蒼焰女妖（青色鬼火）

- `BOSS16_2.glb` 與第 1 套原檔的頂點位置、UV、三角面、骨架與權重逐一相同，只有三張貼圖不同（紫袍銀飾）。所以不重做清理與動作，而是以素材包 `tools/skin_swap.cjs`（沿用 BOSS13）依材質用途把三張貼圖套回首套成品，產生 `boss16_lv2.glb`；除貼圖外與首套逐位元相同。首套動作若再修改，重跑這支工具即可同步。
- 青色鬼火：
  - 同一支圖集產生器加 `--palette cyan`，產生 `ghostfire-cyan_256x256.png`，形狀、裁切、不透明度與紫色版相同，只換色階。
  - `boss16.cjs` 以兩組色票各產生一套 Preset，青色版 id 加 `-cyan`（共 8 個）。
  - `VFX_COMBAT_DEFAULTS.bossWraith.variants.tower_boss_33` 整組換成青色：手上鬼火、蓄力、出手、子彈、命中、火柱全部是青色。形狀與時序相同。
- 頭像 `boss16_wraith_lv2.png`，兩手疊青色鬼火。
- 名稱「蒼焰女妖」由 Claude 依青色火焰暫定；其餘設定與第 1 套相同（其他 BOSS 三套同屬性的做法）。

## 第 3 套：赤焰女妖（橘紅色火焰）

- `BOSS16_3.glb`（深褐長袍、紅色飾甲）同樣與首套原檔的頂點、UV、三角面、骨架、權重完全相同，以同一支 `skin_swap.cjs` 產生 `boss16_lv3.glb`（除貼圖外與首套逐位元相同）。
- 橘紅色火焰：
  - 圖集產生器加 `--palette ember`，產生 `ghostfire-ember_256x256.png`。
  - Preset id 加 `-ember`（8 個）。
  - `VFX_COMBAT_DEFAULTS.bossWraith.variants.tower_boss_50` 整組換成橘紅色。
- 頭像 `boss16_wraith_lv3.png`。
- 名稱「赤焰女妖」由 Claude 暫定，其餘設定與第 1 套相同。

## 遊戲中的位置

封魔塔 17 隻 × 3 套材質排法的第 16 隻（見 `TOWER_BOSS_MODEL_NAMING.md`）。三套都取代原本暫用的 2D 聖焰審判官，三套設定相同：

| 材質 | NPC 表列與識別碼 | 名稱 | 封魔塔樓層 | 模型 | 頭像 | 鬼火 |
| --- | --- | --- | --- | --- | --- | --- |
| 第 1 套（紅紫長袍） | 第 497 列 `tower_boss_16` | 冥火女妖 | 16／66／116 | `images/models/npc3d/boss16.glb` | `sprites/boss/boss16_wraith.png` | 紫色 |
| 第 2 套（紫袍銀飾） | 第 514 列 `tower_boss_33` | 蒼焰女妖 | 33／83／133 | `images/models/npc3d/boss16_lv2.glb` | `sprites/boss/boss16_wraith_lv2.png` | 青色 |
| 第 3 套（深褐長袍、紅色飾甲） | 第 531 列 `tower_boss_50` | 赤焰女妖 | 50／100／150 | `images/models/npc3d/boss16_lv3.glb` | `sprites/boss/boss16_wraith_lv3.png` | 橘紅色 |

頭像都是 1080 透明底、半身，兩手帶鬼火。
- 黑暗屬性遠程法師（魔法型），專屬技能烈焰火球＋魔力吸取，隨機技能 4~6 個（名稱、屬性與技能由使用者 2026-12-18 選定）。
- 攻擊距離 32 米與移動速度 21 沿用原列。攻擊速度由每秒 3 次改為 1 次，與其他 3D BOSS 同一套（施法動作約 1.2～1.6 秒）。
- 生命／攻擊／防禦／命中／閃避倍率沿用原本的樓層倍率。
- 備註「外觀：冥火女妖1／2／3」（`tools/config_tables.cjs` 的 `NPC_MODEL_LOOK.boss16`）。
- 長袍下看不到腳，量不到步幅：移動動作以原速播放（共用 Hero3D 的既有規則）。

## 素材庫與匯出

素材庫 `claude-authored/boss16-void-empress-20261217/` 保存以下內容，重建方式寫在包內的 `SOURCE.md`：

- 使用者原檔。
- 製作腳本：清理、掛點、動作、頭像、鬼火圖集、Pixi 預覽合成。
- 可編輯的 Blender 檔與成品。
- 動作參數、半速 GIF、攻擊特效預覽與實機驗證結果。

匯出用 `node tools/boss16/export.cjs --apply`，驗證用 `--check`。實機驗證用 `node tools/boss16/verify-runtime.cjs 16`（第 2、3 套用 `33`、`50`），結果在素材庫 `qa/runtime/`、`qa/runtime_lv2/`、`qa/runtime_lv3/`，三套都通過：

- 逐動作取樣 180 個姿勢都通過。
- 第 16、33、50 層實戰看到 Walk／Attack1／2／3，兩手鬼火同時出現，鬼火子彈實際在飛。
- 死亡約 2.5 秒後消失，Console 沒有錯誤。
