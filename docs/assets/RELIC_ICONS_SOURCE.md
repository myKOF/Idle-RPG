# 遺物圖標（2026-11-29）

目前依 Relics 表編號為35件。使用者核准五把鑰匙預覽，精良與史詩之鑰另依回饋修直柄身／尾端後核准；本次只接入圖標，不改玩法、效果或配置表。

- 遊戲版本：images/relics/relic-01.webp 至 relic-35.webp，256×256 WebP quality 88。既有30張逐位元保持；五張新圖僅等比縮圖、補黑色留白與編碼，完整輪廓放入既有CSS圓框，未繪入外框。逐張尺寸／留白記錄於PROMPTS.json的exportOptions。
- 五把鑰匙：31青銅之鑰（古銅）、32精良之鑰（銀藍／藍寶石，修直版）、33史詩之鑰（銀紫／紫晶／哥德翼飾，修直版）、34傳說之鑰（橘金火焰）、35神話之鑰（暗金／神聖羽翼）。每件使用內建image_gen單獨生成；兩張修正版使用同工具編修，原圖完整保存。
- 素材來源：全為原創生成，只參照專案自製遺物與寶箱的材質、配色及構圖，沒有引入第三方美術。RPG Mote Studio可連線，但像素繪圖方式不適合此套金屬／琺瑯／寶石細節，因此沿用image_gen。
- 提示詞：docs/assets/RELIC_ICONS_PROMPTS.json保存35件完整提示詞；32／33另保存edit提示詞與references中的精確編修輸入。originals保存核准成品，沒有依賴聊天、Temp或個人絕對路徑。
- 素材庫：由tools/vfx/vfx-library-root.cjs解析本機位置，現行完整套件為codex-authored/relic-icons-20261129；保存35張核准原PNG、35張遊戲WebP、2張必要編修參考、PROMPTS.json、SOURCE.md及SHA256 manifest，共74項。
- 歷史來源codex-authored/relic-icons-20261109原32件完整保留。現行1～21沿用舊1～21；22～28沿用舊23～29；29～30沿用舊31～32。刪除的舊22／30只保存在歷史套件，不再匯出。精剛鑽原提示詞名稱為刻工鑿，現行名稱與Relics表一致；造型與像素未改。
- node tools/assets/export-relic-icons.cjs --apply由現行套件匯出；--check核對全部來源及35張遊戲圖、兩份來源文件的SHA256。每個來源的相對路徑穩定，舊封存套件不會覆寫新編號。
- 中央升級光環沿用UI CSS，沒有新增VFX Preset或音效；本次只更新圖示與載入快取版本，沒有系統功能或解鎖條件變動。
