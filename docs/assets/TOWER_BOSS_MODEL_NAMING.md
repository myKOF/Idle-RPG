# 封魔塔BOSS 3D 模型命名規則

使用者要求（2026-11-16）：NPC 表裡封魔塔BOSS 的 3D 模型與動作名稱不統一，一律改成 BOSS1、BOSS2 這樣的檔名，動作一律用 Walk、Die、Attack1／2／3。

## 規則

- 檔名：`images/models/npc3d/bossN.glb`、`bossN_lv2.glb`、`bossN_lv3.glb`，N＝第幾隻封魔塔BOSS，lv2／lv3 是同一隻的第二、三階貼圖版。
- 動作（GLB 內的動畫名稱，也是 NPC 表 AC:AH 欄）：`Walk`（站立與移動共用）、`Attack1`、`Attack2`、`Attack3`、`Die`。
- 新增BOSS一律照此命名；`tests/npc3d-config.test.cjs` 的最後一項會擋下不符的檔名與動作名。

## 對照（2026-11-16 改名）

| 第幾隻 | 角色 | 新檔名 | 舊檔名 | 動作改名 |
| --- | --- | --- | --- | --- |
| 1 | 骷髏王 | `boss1.glb` | `boss1.glb` | 無（本來就是標準動作名） |
| 1 | 骷髏王Ⅱ | `boss1_lv2.glb` | `boss2.glb` | 無 |
| 1 | 骷髏王Ⅲ | `boss1_lv3.glb` | `boss3.glb` | 無 |
| 2 | 樹人 | `boss2.glb` | `treant.glb` | Unsteady_Walk→Walk、Weapon_Combo_2→Attack1、Attack→Attack2、Basic_Jump→Attack3、Shot_and_Fall_Forward→Die |
| 2 | 樹人Ⅱ／Ⅲ | `boss2_lv2.glb`／`boss2_lv3.glb` | `treant_lv2／lv3.glb` | 同上 |
| 3 | 雷霆巨獸（骷髏王Ⅲ） | `boss3.glb`／`boss3_lv2.glb`／`boss3_lv3.glb` | `boss3_character*.glb` | Running→Walk、Basic_Jump→Attack1、Right_Hand_Sword_Slash→Attack2、Shield_Push_Left→Attack3、Shot_and_Fall_Forward→Die |
| 4 | 半人馬（2026-11-18 接入） | `boss4.glb`／`boss4_lv2.glb`／`boss4_lv3.glb` | 新增 | Thrust→Attack1、Slash→Attack2、Power→Attack3、Death→Die（見 `BOSS4_SOURCE.md`） |
| 5 | 鬼面 | `boss5.glb`／`boss5_lv2.glb`／`boss5_lv3.glb` | 同 | 本來就是 |
| 7 | 岩石怪（2026-11-19 三套材質） | `boss7.glb`／`boss7_lv2.glb`／`boss7_lv3.glb` | 五個動作GLB合併；BOSS7_2／3貼圖套回核准骨架 | run_fast_10_inplace→Walk、Axe_Spin_Attack→Attack1、Attack→Attack2、Spartan_Kick→Attack3、Shot_and_Fall_Forward→Die |
| 11 | 炎斧魔王（2026-12-10 三套材質） | `boss11.glb`／`boss11_lv2.glb`／`boss11_lv3.glb` | 新增 | 三套共用標準動作（見 `BOSS11_SOURCE.md`） |
| 12 | 鐮刀死神（2026-12-12 三套材質） | `boss12.glb`／`boss12_lv2.glb`／`boss12_lv3.glb` | 新增 | 三套共用標準動作（見 `BOSS12_SOURCE.md`） |
| 13 | 骸骨巫妖（2026-12-12～13 三套材質，法師） | `boss13.glb`／`boss13_lv2.glb`／`boss13_lv3.glb` | 新增；第 2、3 套貼圖套回首套骨架 | 三段遠程施法＋專屬法術子彈，第 2 套冰青色、第 3 套血紅色子彈（見 `BOSS13_SOURCE.md`） |
| 15 | 骸骨騎士（2026-12-15～16 三套材質，巨劍＋盾） | `boss15.glb`／`boss15_lv2.glb`／`boss15_lv3.glb` | 新增；原法杖換成自製巨劍；第 2、3 套貼圖套回首套骨架，巨劍各改配色 | 標準動作（見 `BOSS15_SOURCE.md`） |
| 16 | 冥火女妖（2026-12-17～18 三套材質，鬼火女法師） | `boss16.glb`／`boss16_lv2.glb`／`boss16_lv3.glb` | 新增；使用者已綁骨架，清掉飄帶、手上鬼火網格換成粒子；第 2、3 套貼圖套回首套成品，鬼火改青色／橘紅色 | 標準動作＋三招遠程鬼火子彈（見 `BOSS16_SOURCE.md`） |
| 17 | 鏈球魔王（2026-12-23 兩套材質） | `boss17.glb`／`boss17_lv2.glb` | 風暴泰坦、魔軍破壞者 | 右手正握，第二招雙手下砸（見 `BOSS17_SOURCE.md`） |

注意：`boss2.glb`、`boss3.glb` 這兩個檔名**原本是第1隻骷髏王的第二、三階**，現在分別是樹人與第3隻BOSS，舊版瀏覽器快取以 `?v=` 版號（`js/npc3d.js` 的 `VERSION`）區分，已換新。第4隻BOSS半人馬已於 2026-11-18 接為 `boss4.glb`。

## 樓層排法：17 隻 × 3 套材質（使用者 2026-12-16；原 2026-12-10 為 18 隻）

遊戲預計有 17 隻封魔塔BOSS，每隻三套材質，共 51 套。每座塔 50 層、NPC 表 `tower_boss_1`～`tower_boss_50` 各一列，51／101 層起回到第 1 列（地獄塔、煉獄塔共用同一組列）。

- 第 s 套材質的第 k 隻在第 (s−1)×17＋k 列：第 1 套在第 1～17 列，第 2 套在第 18～34 列，第 3 套在第 35～50 列。
- 只有第 17 隻的第 3 套（第 51 列）用不到。
- 難度與外觀分開：各列的生命／攻擊／防禦／命中／閃避倍率代表樓層難度，留在原列；名稱、外觀、圖像、模型、動作、速度、射程、技能及備註跟著 BOSS 移動（2026-12-16 重排時倍率完全沒動）。
- 51～100、101～150 層用的 BOSS 外觀與 1～50 層完全相同（使用者 2026-12-16 確認）。
- 第 16 隻三套都已接入（2026-12-18）：冥火女妖（第 16 列）、蒼焰女妖（第 33 列）、赤焰女妖（第 50 列）；聖焰審判官已不在塔裡。
- 第 17 隻已使用兩套 3D 外觀。第 17 列為風暴泰坦，第 34 列為魔軍破壞者，兩套共用右手鏈球與雙手重砸。
- NPC 表只維護 50 列主首領。活頁簿「封魔塔樓層對照」由這些列查出 1～150 層外觀。每座塔的第 n 層都用第一座塔第 n 層的頭像、模型和動作。地獄塔和煉獄塔依「4-高塔BOSS」的同時出場首領數加抽 1、2 隻，額外外觀不與場上同名、同頭像或同模型的首領重複。
- 2026-12-16 重排後各隻的列：

  | 第幾隻 | 第 1 套 | 第 2 套 | 第 3 套 |
  | --- | --- | --- | --- |
  | k（1～16） | k | 17＋k | 34＋k |
  | 例：鬼面（5） | 5 | 22 | 39 |
  | 例：鐮刀死神（12） | 12 | 29 | 46 |
  | 例：骸骨巫妖（13） | 13 | 30 | 47 |
  | 例：深淵領主（14） | 14 | 31 | 48 |
  | 例：骸骨騎士（15） | 15 | 32 | 49 |
  | 17 | 17 | 34 | （用不到） |

- 鬼面的藍／紫特效綁在 `tower_boss_22`／`tower_boss_39`，巫妖的冰青／血紅特效綁在 `tower_boss_30`／`tower_boss_47`（`js/boss-oni-fx.js`、`js/boss-lich-fx.js`、`js/data.js` 的 `VFX_COMBAT_DEFAULTS.bossOni／bossLich.variants`）。冥火女妖的紫色鬼火綁在 `tower_boss_16`、蒼焰女妖的青色鬼火綁在 `tower_boss_33`、赤焰女妖的橘紅色火焰綁在 `tower_boss_50`（`js/boss-wraith-fx.js`、`VFX_COMBAT_DEFAULTS.bossWraith.variants`）。
- 2026-12-16 以前的 `BOSS*_SOURCE.md`、`TOWER_*_SOURCE.md` 寫的列號與樓層是當時的排法（10 隻或 18 隻 × 3 套），以本節為準。

## NPC 表備註的外觀名稱（使用者 2026-11-18）

改成新版 3D 模型的列，`備註` 最前面寫「外觀：名稱＋第幾套材質｜」（骷髏王1、樹人3、半人馬2…，`_lv2`／`_lv3` 為第 2／3 套）。備註由 `tools/config_tables.cjs` 自動產生，名稱對照在 `NPC_MODEL_LOOK`；新增BOSS時要在那裡加上名稱。

## 實作

- `tools/meshy-pipeline/src/normalize-tower-boss-models.cjs`：改名＋只改 GLB 的 JSON 區塊裡的動畫名稱（二進位網格、貼圖、動作內容逐位元不動），並同步素材庫各資產包的 `exports/`、`manifest.json`（路徑與 SHA-256）。原有的 `export-tower-*.cjs --check` 全部仍通過。
- 素材庫裡的 Blender 可編輯來源（.blend）與各資產包的說明文件保持原樣，裡面仍用舊檔名與舊動作名；`docs/assets/TOWER_*_SOURCE.md` 是當時的紀錄，以本文件的對照表為準。
- 立繪／頭像（`images/sprites/boss/boss_treant*.png`、`boss3_character*.png` 等）沒有改名（使用者只要求模型與動作）。
- 舊的製作腳本（`prepare_tower_*`、`package_tower_*`）仍輸出舊名稱；重新製作後要再跑上面的正規化工具。

各隻接入的時間與材質說明見各自的 `BOSS*_SOURCE.md`；目前所在的列以上面「樓層排法」為準。

第 15 隻骸骨騎士三套材質都已接入：骸骨騎士（第 15 列，`boss15.glb`）、聖骸騎士（第 32 列，藍鋼金甲、酒紅披風，`boss15_lv2.glb`）、冥骸騎士（第 49 列，黑金甲、紫披風，`boss15_lv3.glb`，2026-12-16）。三套共用骨架與五段動作，巨劍各配一套顏色。
