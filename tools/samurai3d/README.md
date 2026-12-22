# samurai3d — 白衣女武士 3D 角色製作流程

以一張原畫為依據，用 Blender 5.2 背景模式腳本從頭建出遊戲用角色（人體＋服裝＋配件＋頭髮＋骨架＋PBR 貼圖）。
全部步驟都是腳本，可從頭重跑。工作檔放 `tmp/samurai3d/`（git 忽略）。

## 依賴

- Blender 5.2（`C:/Program Files/Blender Foundation/Blender 5.2/blender.exe`）
- MakeHuman MPFB2 原始碼 `D:/MyGame/Codex-Tools/mpfb2/src`、MakeHuman 資料 `D:/MyGame/MakeHuman/makehuman/data`（路徑在 `common.py`）
- 系統 Python 3＋Pillow＋numpy（`gen_textures.py`、`compare_sheet.py`）
- 原畫放 `tmp/samurai3d/concept.png`

## 步驟

| 步驟 | 腳本 | 輸入 → 輸出 |
| --- | --- | --- |
| 0 | `python tools/samurai3d/gen_textures.py` | 花紋 tile、髮絲 atlas → `work/tex/` |
| 1 | `s1_body.py -- WORK` | MakeHuman 女性人體＋game_engine 骨架 → `s1_body.blend` |
| 2 | `s2_geometry.py -- WORK`（內含 `s2_parts.py`） | 和服、內襯、裙、腰帶、繩結、衣領、袖、肩甲、斗笠、刀、弓、髮片 → `s2_geo.blend` |
| 3 | `s3_materials.py -- WORK [res] [ao_samples]` | 刪被遮住的身體面、UV atlas、程序著色烘焙 PBR → `s3_mat.blend`、`work/textures/` |
| 4 | `s4_rig.py -- WORK` | 裙／袖／髮輔助骨、武器骨、權重、測試走路與原畫姿勢 → `s4_rig.blend` |
| 5 | `s5_deliver.py -- WORK OUT steps` | steps：`export,stills,concept,wire,turn,report` → GLB／FBX／blend、渲染圖、線框、360 影片、report.json |
| 5b | `python tools/samurai3d/encode_turntable.py OUT` | turn 步驟的 PNG 序列 → 360 度 MP4（imageio-ffmpeg） |
| — | `render_views.py` | 各階段審查渲染（正、側、背、臉、原畫視角…，可套動作） |
| — | `python tools/samurai3d/compare_sheet.py 原畫 渲染 輸出` | 原畫與渲染並排對比圖 |

Blender 腳本的執行方式：

```
blender -b 輸入.blend --python-exit-code 1 --python tools/samurai3d/sN_xxx.py -- tmp/samurai3d/work [參數]
```

步驟 1 不需輸入 blend（`blender -b --python ...`）。

## 慣例

- 角色面向 -Y，+X 是角色自己的左側；身高約 1.70 m。
- 骨架沿用 MPFB game_engine（UE 命名：pelvis、spine_01..03、upperarm_l…）並加輔助骨，共 104 骨，每頂點最多 4 骨。
- 材質 7 個（Cloth、Gear、Weapons、Skin、Hair、HairCap、Eyes），主要貼圖 4K、武器 2K。
- 預覽算繪用 view transform「Khronos PBR Neutral」（AgX 會把紅色洗成粉紅）。
