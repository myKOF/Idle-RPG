# 一次性遷移與外部存檔特別處理

## ⭐ 上市後的存檔遷移：存檔格式版本 `saveSchema`（2026-11-17 起，Steam 任務 F）

上市前的遷移用「每個遷移一個具名旗標」（本文件下方的登錄），而且政策是「內測結束刪檔重來」。
**上市（Steam 版發售）之後不再刪檔**，存檔改由一個遞增的格式版本號管理：

- 版本號與遷移登錄表在 `js/save-schema.js`：`SAVE_SCHEMA_VERSION`（上市基準為 **1**）與 `SAVE_SCHEMA_MIGRATIONS`。
- `newGameState()` 帶目前版本；沒有 `saveSchema` 的存檔（上市前的存檔）視為 0。
- `migrateSave()` 一開頭（`mergeDefaults` 之前）取得存檔版本，最後依版本號依序執行登錄表裡比它新的遷移，再把 `saveSchema` 標成目前版本。

### 什麼時候要升版

| 變更 | 要不要升版 |
|---|---|
| 新增欄位、舊存檔補預設值就能正常運作 | **不用**——`mergeDefaults` 本來就會補 |
| 改欄位名稱、改資料結構、改數值的意義或單位、表格插入／刪除導致存檔裡的索引要平移 | **要**：版本 +1，並登錄一筆遷移 |

### 怎麼寫一筆上市後的遷移

1. `js/save-schema.js`：`SAVE_SCHEMA_VERSION` +1，在 `SAVE_SCHEMA_MIGRATIONS` 末尾加
   `{ to: 新版本, name: '描述V1', date: 'YYYY-MM-DD', migrate: function (data) { ... } }`。
   版本必須逐一遞增；登錄表有錯時遊戲會拒絕讀檔（不會跑一半），測試也會擋。
2. `migrate(data)` 只做純資料轉換：不讀 `G`、不碰 UI。它看到的是**已補齊預設值**的存檔，
   判斷「舊不舊」一律靠版本號，**不需要、也不要**再在 `mergeDefaults` 前偷看欄位或另設完成旗標。
   `mergeDefaults` 只補缺、不刪欄位，舊結構的值在 `migrate` 裡仍讀得到。
3. 測試照 `tests/save-schema.test.cjs` 的「遷移範本」寫三件事：舊存檔被正確轉換、重複讀檔不再轉換、新局不受影響。
4. 在本文件下方登錄（目的、處理範圍、測試）。

### 上市後的遷移永久保留

上市前的遷移可以在「所有外部存檔都遷移完」後刪除；**上市後的不行**——Steam 玩家可能隔一年才回鍋，
帶著版本 1 的存檔直接開最新版。遷移鏈必須從 1 一路接到最新，中間任何一筆都不能刪。

### 存檔比遊戲新

Steam 測試分支（beta）切回正式版，或兩台電腦版本不同時，Steam Cloud 會把新版本寫的存檔帶到舊版本的遊戲。
舊程式若照常載入，下一次自動存檔就會把新進度覆寫掉。所以：

- 開機時（`js/start-menu.js` → `js/save_origin.js`）發現 `saveSchema` 比遊戲新：顯示攔截畫面，只有「離開遊戲」，**不顯示開始選單**（「新遊戲」也會覆寫那份存檔）。
- `migrateSave()` 遇到同樣情況直接丟例外（錯誤碼 `SAVE_SCHEMA_TOO_NEW`），是讀檔清單等其他路徑的最後防線。
- 文字在 String 表 2528～2530。

### 上市前的具名旗標遷移怎麼處理

下方登錄的具名旗標遷移（`taskInsertChestRelicV1` 等）照舊保留並執行，它們只影響沒有 `saveSchema` 的上市前存檔。
桌面版（Steam）的存檔位置與網頁版不同、玩家都是新局，所以上市後可依各條目的「日後清理」移除；
但若決定讓內測玩家把網頁版存檔匯入 Steam 版，就要保留到匯入功能下線為止。

## 存檔格式14：`taskReorderEarlyForgeV1`（2026-12-13）

- Task 表第 4～8 項改為精良自動分解、裝上 3 個熔爐零件、強化、洗煉、強化飛刀。第 3、11 項更名，任務身分與獎勵維持。
- 把格式 13 的已領範圍換成新順序，選擇第一個未領的索引。原本已領且落在後方的索引記於 `taskState.reorderedClaimed`，輪到時直接略過，並保留既有的全身 +10 已領旗標。整條遷移不發獎。
- 更舊的存檔先依序套用格式 13 及之前的遷移。新局直接使用格式 14，重讀冪等。回歸見 `tests/task-guide-reorder.test.cjs`。

## 存檔格式13：`taskInsertAttributePointsV1`（2026-12-11）

- Task由61項擴為62項：第1項後插入第2項「使用10個屬性投點」，獎勵100000金幣。格式12索引0／1保持，2～61加1；恰在索引1者接新任務，已越過者略過，全部完成61轉62。
- 只平移任務索引，不發獎、不改分配點數與其他玩家資料，保留enhance10AlreadyClaimed。更舊版本完整串接歷史遷移；新局直接格式13，重讀冪等，永久保留。回歸見tests/task-attribute-points.test.cjs。

## 存檔格式12：`taskInsertDefense200V1`（2026-12-03）

- Task由53項擴為54項：封魔塔第1層後插入第27項雙防200。格式11索引0～26保持、27～53加1；恰在26者接新任務，已越過者略過，全部完成53轉54。
- 更舊版本先跑既有遷移，包含本輪只新增雙防50的中間版本。只改任務索引，不發獎／更動屬性／寶石，enhance10AlreadyClaimed身份保持；新局格式12、冪等，永久保留。

## 存檔格式11：`taskInsertDefenseBothV1`（2026-12-03）

- Task由52項擴為53項：全身+10後插入第25項雙防50。格式10索引0～24保持、25～52加1；恰在24者接新任務，已越過者略過，全部完成52轉53。
- 保留格式10的enhance10AlreadyClaimed標記，中段舊玩家略過已領+10後仍須完成新雙防任務；不發獎或更動裝備／寶石／屬性。更舊版本依序串接，新局帶現行格式、重讀冪等，永久保留。

## 存檔格式10：`taskMoveEnhance10V1`（2026-12-02）

- 依使用者Task表排序，原第15項「將全身裝備強化至+10」移到第24項，其餘中段任務前移；總數52不變。格式9索引0～14及24～52保持，15～23減1並在taskState保留enhance10AlreadyClaimed，表示該移動任務早已領獎。
- task面板依身份標記移動任務已領；流程到達該任務時直接略過並清除此記錄，不發獎。尚未領過的舊玩家及新局依新順序正常完成並只領一次；ACK、下一任務文字與面板同源。
- 更舊格式先完整執行歷史遷移再套用此筆；只改任務進度表示，不發放／追回獎勵或改其他玩家狀態。新局直接格式10，重讀冪等，舊版拒讀格式10以免覆寫；遷移永久保留。
- 回歸：tests/task-reorder-enhance.test.cjs，涵蓋格式9全部53個合法索引的已領身份、歷史0～8鏈、實際Worker領獎／略過／面板及存讀、新局與未領者。

## 存檔格式9：`taskInsertEmeraldV1`（2026-12-02）

- Task表由51項擴為52項：藍晶石之後新增第19項鑲嵌2顆綠寶石，獎勵2顆3級黑曜石。格式8索引0～18保持、19～51加1；索引18者接新任務，已越過者略過，全部完成51轉52，不重領既有獎勵。
- 更舊版本先跑既有遷移，包含本輪只插入藍晶石的中間版本。只改任務索引，不發獎或更動裝備／寶石／材料；新局直接格式9，重複讀檔冪等，永久保留。
- 專項回歸涵蓋全部52個格式8合法索引、原任務身份與已領狀態、舊版本串接及新局／存讀。

## 存檔格式8：`taskInsertKyaniteV1`（2026-12-02）

- Task表由50項擴為51項：第17項任意5顆鑲嵌後插入第18項「鑲嵌2顆藍晶石」。原任務內容與相對順序保持。
- 格式7索引0～17保持、18～50加1；索引17者接藍晶石新任務，已越過者略過，全部完成50轉51，不重領舊獎勵。更舊版本先跑既有遷移。
- 只改任務索引，不改裝備／寶石／材料或發放獎勵。新局直接格式8，重複讀檔冪等；永久保留，舊程式依既有版本防護拒讀新格式。回歸涵蓋全部51個格式7合法索引、歷史串接及新局。

## 存檔格式7：	askInsertGemSocketV1（2026-12-02）

- Task表由49項擴為50項：合成寶石2次之後插入第17項「裝備任意鑲嵌寶石5顆」。格式6索引0～16保持、17～49加1，恰在索引16接新任務；已越過者略過，全部完成49轉50。
- 格式5及更舊存檔先轉格式6，再套用此遷移；也相容本輪只插入熔爐任務的中間版本。只改任務索引，不發／追回獎勵、不改裝備或寶石。新局格式7、讀檔冪等；永久保留，舊程式拒讀較新格式。
- 測試涵蓋全部50個格式6合法索引、全部歷史版本串接與已領任務身份、新局及存讀。

## 存檔格式6：	askInsertForgePartsV1（2026-12-02）

- Task表由48項擴為49項：精良自動分解設定後插入第7項「裝上3個熔爐零件」。原任務內容與相對順序保持。
- 格式5索引0～6保持、7～48加1。索引6者接著完成新任務；已越過者略過，全部完成48轉49，避免重領既有獎勵。僅轉任務索引，不改零件／熔爐或獎勵；永久保留且冪等。
- 最終格式7再處理寶石插入：對格式5原始索引而言，0～6保持、7～15加1、16～48加2；原索引6／15分別接熔爐／寶石新任務。測試涵蓋全部49個格式5合法索引及歷史版本串接。

## 存檔格式5：`skillZeroLevelV1`（2026-11-27）

- 使用者核准一次性重置舊技能並退還原投入點數。普通階及已選超神清空，僅保留飛刀／火球第一階各1級；快捷欄清理未學習項目，保留原欄位位置。金幣不退款，其他進度保持。
- 舊制總點數為熟練等級加legacyPointCredit，第一階免費；新制總點數=熟練等級+legacyPointCredit，所有階都占點。舊熟練保持（不足2級補至2），先退回原付費投資，再由同一預算支付兩項初始技能；只有既有GM額度／超支投資保存於legacyPointCredit，不將舊免費第一階轉成額外點數。正常480級存檔重置後總480點、初始兩技能占2點、剩478點。
- 舊升級任務計數至少保留原已付費投資，不將開局兩級計為升級；經驗與任務領取進度保持。新局直接格式5、熟練2級／已投2點／剩0點，讀檔不補回缺項技能，不再重置；永久保留此遷移，舊程式拒讀格式5。

## 存檔格式4：`taskInsertTowerBossV1`（2026-11-26）

- Task表由46項擴為48項：新順序20為封魔塔第1層BOSS成功、35為第20層BOSS成功；原任務相對順序保持。
- 格式3及更舊存檔先完成既有遷移，再依插入後索引19及34（0起）平移下一個可領索引。恰在插入點者接著完成新任務，已越過者略過；原46項全部完成者為48，不重領既有獎勵。
- 只轉換任務索引，不發放／追回獎勵，不改封魔塔進度或戰鬥。新局直接帶格式4，重複讀檔冪等；永久保留遷移，舊程式仍依既有版本防護拒絕新存檔。測試涵蓋全部47個格式3合法索引、全部舊版本串接及新局／存讀。

## 存檔格式3：`taskInsertChestUpgradeV1`（2026-11-26）

- Task表從43項擴為46項：新順序11為青銅寶箱20級、12為開啟任意寶箱1個、14為全身強化+10；原順序14的熔爐精良設定前移至新順序6，其餘原任務相對順序保持。
- 格式2及更舊存檔先完成原遷移，再將下一個可領索引依重排與三項插入平移。恰在插入位置者接著完成新任務；已越過者略過，原本全部43項完成者為46，不重領獎勵。前移的熔爐任務也依同一政策：已過新位置者略過；尚未到達者照新順序執行，避免單一idx無法表達已領取的中間空洞而造成重領。
- 僅轉換任務索引，不改金幣／材料／裝備／寶箱狀態。新局直接使用格式3，重複載入冪等，舊程式依版本防護拒絕格式3存檔。測試涵蓋全部44個合法格式2索引、邊界、前移項目、0／1串接及新局；此遷移永久保留。

## 存檔格式2：`taskInsertSkillEvolutionV1`（2026-11-20）

- Task表由40項擴充為43項，在現行順序5、10、27插入強化飛刀、彈射飛刀與暴雨梨花；原任務相對順序保留。
- `js/save-schema.js` 登錄 `to: 2`；版本0／1在既有舊技能移除、寶箱及遺物插入遷移之後執行。將舊40項表的下一個可領索引依序與新表插入點4、9、26（0起）比較，只有已越過者加1；恰在插入點者接著做新任務。原先全部領完40項者成為43，避免重領。
- 只平移領取索引，不發放／追回獎勵、不改技能或材料。新局直接帶格式2，重複載入不再平移；舊版本遊戲會依既有防護拒絕格式2存檔。
- 驗證：`tests/task-evolution.test.cjs` 包含全部41個合法舊索引、各插入點邊界、原任務對應、全部領完、重複讀檔、新局與最舊遷移串接；`tests/save-schema.test.cjs` 保留版本登錄與未來存檔防護。此遷移永久保留。

## 裝備品質順序 v2（2026-11-03）

`equipmentRarityVersion` 缺欄的舊存檔由 `migrateEquipmentRarityOrder` 在補預設與裝備數值正規化前轉換：舊R0～R7不變，R8→R9、R9→R10、R10→R11、R11→R8。涵蓋全部裝備容器、神鑄結果、法陣所選／已見品質、拆解門檻與新舊熔爐品質設定；相同物件引用去重，避免equipment及equipmentSets共用時二次重編。轉換後設為2，新局直接帶2，反覆讀檔不重做。裝備ID、鎖定、等級、詞條強度來源及鑲嵌不因重編而改寫；實際數值會正常使用最新配置倍率。歷史最大門檻11維持包含全部品質。

> **狀態：目前生效中的一次性遷移有 `loadoutCapClampV1`（2026-08-11 新增）與 `legacySkillRemovalV1`（2026-09-29 新增，舊版技能系統移除），見下方登錄。**
> 在那之前的全部遷移已於 2026-07-28 移除。
>
> ⚠️ 本文件下方仍列著 `equipSetPotentialLimitV1`、`externalGoldRecoveryV1`、
> `normalDmgAffixScaleV2`～`V4` 等條目，但 2026-08-11 以 `grep` 確認
> **`js/` 底下沒有任何對應程式碼**——它們是 2026-07-28 清除時未一併移除的過期紀錄，
> 不是生效中的遷移。要看「現在有哪些」，以 `grep -rn "ONE-TIME MIGRATION" js/` 為準。
>
> 移除原因：Web Worker 大重構結束、內測通過後會更新至外部並**刪檔重來**，
> 因此不再需要相容任何既有存檔。`js/save.js` 的 12 個帶旗標遷移區塊與
> `js/player.js` 的 7 個完成旗標已一併刪除，相關測試檔亦已移除。
>
> ⚠️ **刪除時刻意保留的東西**（不要一起清掉）：
> - **結構相容處理**：`hadEquipmentSets`（單套裝備轉三套）、`hadZone`、
>   `hadSalvageSlots`、`hadSkillPointBudget` 等補缺欄位的處理。這些不是一次性遷移，
>   是讓舊格式讀得進來的必要轉換。
> - **無旗標的冪等正規化**：融合技 `fx` 快照清理、融合寶石世代制（`leaves` 欄位）、
>   輸送帶上限裁切、已淘汰零件回收。對新存檔本來就是 no-op，留著沒有成本。
> - **裝備數值來源換算**（2026-08-01 裝備數值存檔改造，`normalizeItemValueSources` →
>   `js/formula.js` §6，由 `migrateSave` 的 `fixLoadedItem` 逐件呼叫）：把舊存檔的凍結
>   數值反推成可重算的來源值——詞條 `affixes[].val` → `roll`（強度值）、傳奇特效
>   `passive.val` 直接移除（由 key + 稀有度推導）、神鑄特效 `godPassives[].val` → `roll`、
>   附魔 `enchants[].val` → `gemLv`（附魔當下的寶石等級）。
>   來源欄位已存在就是 no-op，故為冪等正規化而非一次性遷移，不設完成旗標。
>   **⚠️ 有時序要求**：換算用的是「現行參數推出的基準值」，所以這段程式必須在
>   **下一次調整詞條／特效／附魔數值之前上線**。若先調參數再讓玩家載入舊存檔，
>   反推會用新基準值算，結果是把舊數值原封不動保留下來——正好是這次改造要消滅的狀態，
>   而且不會有任何錯誤訊息。細節與飄移實測見 `game_formula.md` §6.4~6.6。
>   相關測試：`tests/affix-roll-storage.test.cjs`（含八個裝備容器的掃描覆蓋）、
>   `tests/effect-value-storage.test.cjs`（傳奇／神鑄特效與附魔）。
> - **自動機組零件與融合寶石的來源值換算**（2026-08-01，同一波改造的第三階段，冪等無旗標）：
>   零件（`data.factory.parts` 與各熔爐 `parts` 快照）丟掉可推導的 `val`／`name`
>   （`ensurePartSource` → `js/formula.js` §7，由 migrateSave 的零件清理段與
>   `sanitizeNewForge` 呼叫）；融合寶石的 `stats[].val` → `mult`（5 階等值倍率，
>   `ensureFusedGemSource` → §8，由 migrateSave 既有的 `fixFusedGem` 逐顆呼叫，
>   涵蓋 `player.fusedGems` 與所有容器插槽內的融合寶石）。
>   **這一段讓 `gemAttrDmgBaseV1` 那類「改寶石 base 後手動縮放融合寶石快照」的
>   一次性遷移從此不再需要**：改 base／曲線後融合寶石數值會自動等比套用。
>   相關測試：`tests/part-fused-value-storage.test.cjs`。
> - **2026-07-30 技能融合改造的結構相容處理**（`migrateSave`，冪等、無旗標）：
>   技能等級夾回新上限（10／轉生後 15，等級推導制自動退點＋`_skillCapClampNotice`）、
>   舊 `skillPointBudget` → `skillMastery.level`（扣基礎 2 點、保底已花費；欄位移除，
>   `hadSkillMastery`/`hadSkillPointBudget` 於 mergeDefaults 前判斷）、
>   舊融合記錄補 `seed`＋`algo:2`（補上後結果固定，重複讀檔不變）並清可重建的 fx 快照、
>   被融合佔用素材自裝載欄卸下。狀態：已實作（tests/skill-fusion-rework.test.cjs 遷移兩案）。
> - **開機公告的傳輸管線**（`sim.worker.js` 的 BOOTED notices）：目前只剩
>   `_skillPointRepairNotice` 有產生者，但管線保留，日後要加公告不必重接。
>
> 日後若要再加一次性遷移，請依下方原則登錄，並在**狀態欄以程式碼為準**填寫——
> 本表曾把從未實作的 `gemAttrDmgBaseV1` 記成「已實作」長達九天，
> 只憑 PLAN.md 的 `[DONE]` 就填了狀態。

---
## 使用原則

- 一次性遷移只能處理舊存檔資料，不可改變新存檔的正常遊戲流程。
- 每個遷移都必須有唯一標記，例如 `fusionBuffDebuffV2`。
- 遷移完成後必須寫入標記，重複讀檔不得再次修改同一份資料。
- 遷移區塊請在程式中加上 `ONE-TIME MIGRATION` 註解，方便日後搜尋與刪除。
- 刪除遷移程式時，不能連同仍在使用的永久性存檔相容處理一併刪除。

## 目前登錄與規劃中的遷移

### `taskInsertChestRelicV1`：主線任務表插入「開啟寶箱」「獲得遺物」兩個任務

**狀態：已實作（2026-11-12）。`js/save.js` 的 `ONE-TIME MIGRATION: taskInsertChestRelicV1` 區塊、`js/player.js` 的 `taskInsertChestRelicV1: true`。**

**目的**：企劃在 Task 表索引 16 插入「開啟10個寶箱」（`chestOpenCount`）、索引 32 插入「獲得3件遺物」（`relicCount`），
後面任務的順序值全部往後移。存檔只記 `taskState.idx`（下一個可領取的索引），不平移的話已走過插入點的玩家會把領過的任務再領一次。

**執行時機**：`migrateSave(data)` 的任務索引夾限之前，排在 `legacySkillRemovalV1` 的索引平移之後（依時間先後套用）。
於 `mergeDefaults` 前捕捉 `hadTaskInsertChestRelicV1`；新帳號由 `newGameState()` 預帶 `true`。

**處理範圍**：只動 `taskState.idx`：先 `idx > 16 → +1`，再以平移後的值 `idx > 32 → +1`。
還沒走到插入點的玩家（idx ≤ 插入點）會接著做到新任務；已經走過的視同略過新任務（不補發獎勵）。

**測試方式**：`tests/task-chest-relic.test.cjs`（六個索引邊界、舊表全部領完仍是全部領完、重複讀檔冪等、新帳號不觸發；
並守住兩個新任務仍在索引 16／32，表上位置一變就要改遷移）。

**日後清理**：所有外部存檔皆完成遷移後，移除 `js/save.js` 的區塊與旗標捕捉、`js/player.js` 的預置旗標、
測試檔中的遷移案例與索引守衛，保留本紀錄註明已下線。

### `legacySkillRemovalV1`：舊版技能系統整批移除，存檔卸載已裝備的舊技能

**狀態：已實作（2026-09-29）。以程式碼為準——`js/save.js` 的 `ONE-TIME MIGRATION: legacySkillRemovalV1` 區塊、`js/player.js` 的 `legacySkillRemovalV1: true`、`js/worker/sim.worker.js` 的 `_legacySkillRemoval` 公告。**

**目的**：`SKILLS` 一般技能（物理／魔法／防禦／特殊／被動）、技能融合、45 機制族與魔法卷軸整批刪除，
只留新版技能群組（`sg:<群組id>`）與潛力技能（`potential:<id>`）。舊存檔的技能資料不能留在存檔裡，
更不能讓裝載欄留著指向已不存在技能的鍵（施放端會撞到 undefined）。

**執行時機**：`migrateSave(data)` 中，排在 `loadoutCapClampV1` 之前
（先卸下舊技能，再依上限裁切剩餘格位）。以 `data.legacySkillRemovalV1` 為完成標記，
於 `mergeDefaults` 前捕捉 `hadLegacySkillRemovalV1`（新帳號由 `newGameState()` 預帶 `true`）。

**處理範圍**：

- `player.skills`（已學等級）、`player.skillUnlocks`、`player.fusions`、`player.magicScroll` 直接刪除。
  技能點是「總預算 − 已投入（潛力技能等級）」的推導制，舊技能等級一刪就等於全額退還，不需另外發點。
- `player.loadout`：只保留 `sg:` 與 `potential:` 開頭的鍵，其餘（舊技能、融合技）一律換成空格，
  再把尾端空格修掉；中間空格保留（裝載欄允許有洞）。
- 裝備上的傳奇特效：`fixLoadedItem` 發現 `it.passive` 的 key 已不在 `PASSIVE_POOL`（18 條只作用於舊技能的傳奇特效已刪）
  就移除該特效，物品本體保留。此段為冪等，不受旗標限制。
- 主線任務：移除原索引 6、16 兩個以舊技能為目標的任務，`taskState.idx` 以
  `idx − (idx>6 ? 1 : 0) − (idx>16 ? 1 : 0)` 平移，已領取進度對得上、不會重複領到後面的任務。
- 有實際清除內容時設 `data._legacySkillRemoval = { skills, fusions, equipped, scrolls }`，
  由 Worker 的 BOOTED notices 公告一次（可用技能點只有 Worker 算得出來，所以文字在那邊組）。

**為何是旗標式**：欄位刪除本身冪等，但任務索引平移重跑會把進度再往前拉一格，
而且公告只該出現一次。

**測試方式**：`tests/legacy-skill-removal-migration.test.cjs`（舊技能卸載、保留 sg／potential、
尾端壓實、任務索引平移三個邊界、重複讀檔冪等、新帳號不觸發、公告內容、傳奇特效剝除）。

**日後清理**：所有外部存檔皆完成遷移後，移除 `js/save.js` 的區塊與 `hadLegacySkillRemovalV1` 捕捉、
`js/player.js` 的預置旗標、`js/worker/sim.worker.js` 的公告分支與本測試檔，並保留本紀錄註明已下線。

### `loadoutCapClampV1`：技能裝載欄上限下修後裁切超額格數

**狀態：已實作（2026-08-11）。以程式碼為準——`js/save.js` 的 `ONE-TIME MIGRATION: loadoutCapClampV1` 區塊、`js/player.js` 的 `loadoutCapClampV1: true`、`js/worker/sim.worker.js` 的 `_loadoutCapClampNotice` 公告。**

**目的**：裝載欄上限由參數表「1-成長經驗／技能裝載欄」param c 下修（20 → 10）。
裝備時的檢查（`js/skills.js` 的 `equipSkillToLoadout`）只擋「再裝上去」，不會回頭裁切既有內容，
所以舊存檔裝著超過現行上限的技能時，那些格子會一直掛著並持續生效。

**執行時機**：

- `migrateSave(data)` 中，**排在技能融合改造遷移「裝載欄清出被融合佔用素材」之後**。
  順序不能反：先裁再清會讓最終格數少於上限。
- 以 `data.loadoutCapClampV1` 為完成標記，於 `mergeDefaults` 前捕捉 `hadLoadoutCapClampV1`
  （新帳號由 `newGameState()` 預帶 `true`，merge 也會把它補進舊存檔，補完再判斷就永遠是 true）。

**處理範圍**：

- 只動 `data.player.loadout`：長度超過 `loadoutSizeFor(等級, 轉生次數)` 時 `slice(0, 上限)`，保留排在前面的格子。
- 上限用 `js/formula.js` 的 `loadoutSizeFor(level, reincarnations)`——`loadoutSize()` 讀的是全域 `G`，
  遷移階段存檔還沒掛上 `G`，必須用這個純函式版本對「存檔裡的」等級與轉數計算。
- 有裁切時設 `data._loadoutCapClampNotice`，由 Worker 的 BOOTED notices 公告一次。

**保留資料**：技能等級、已學狀態、技能點、熟練度、融合記錄完全不動——只是把技能從裝載欄卸下，玩家可自行重排。

**為何是旗標式而非冪等正規化**：裁切後長度就已合法，重跑確實是 no-op；
但玩家日後可能在等級不足時手動排出較多格子（或上限再度調整），
讀檔一再修剪會變成持續干預正常遊戲流程，違反「一次性遷移不可改變新存檔的正常遊戲流程」。

**測試方式**：`tests/loadout-cap-clamp-migration.test.cjs` 驗證超額裁切、保留前段、
未超額不動、重複讀檔冪等、新帳號不觸發、公告文字、與融合素材清出的先後順序。

**日後清理**：所有外部存檔皆完成遷移後，移除 `js/save.js` 的區塊與 `hadLoadoutCapClampV1` 捕捉、
`js/player.js` 的預置旗標、`js/worker/sim.worker.js` 的公告分支與本測試檔，並保留本紀錄註明已下線。

### `gemAttrDmgBaseV1`：六屬性傷害寶石數值下修（base 0.5→0.2）融合寶石快照縮放

**狀態：已實作（2026-07-28）。**

> ⚠️ 本項曾被錯記為「已實作（2026-07-19）」，`PLAN.md:428` 也標了 `[DONE]`，
> 但 `js/save.js` 與 `js/player.js` 從未有過對應程式碼——
> `git log -S "gemAttrDmgBaseV1"` 在整個歷史的 `js/` 目錄下命中 0 次。
> 期間 `data.js` 的 `base` 已下修為 0.2，所以那段期間產生的屬性傷害融合寶石
> 快照停在舊值（現行標準的 2.5 倍），而且會透過後續融合一路傳遞。
> 2026-07-28 補上實作，`tests/gem-attr-dmg-base.test.cjs` 六條全過。
>
> **教訓：本表的「狀態」欄要以程式碼為準，不能只憑 PLAN 的 `[DONE]` 填寫。**

**目的**：六大「對屬性敵人傷害」寶石（尖晶石／海藍寶石／天河石／橄欖石／黃水晶／黑碧璽）每級數值由 `base=0.5` 下修為 `base=0.2`（Lv1 0.2%、每級 +0.2% 至 Lv5 1.0%、Lv6 起前一級 ×2）。鑲嵌與庫存的一般寶石以 `gemStatValue(type, level)` 動態計算，改 `base` 即自動套用；但**融合寶石**的 `stats[].val` 是融合當下的固定值快照，需一次性縮放才會套用新值。

**執行時機**：

- 在 `migrateSave(data)` 的三套裝備遷移之後、`normalDmgAffixScale` 系列之前執行。
- 以 `data.gemAttrDmgBaseV1` 作為一次性完成標記（於 `mergeDefaults` 前捕捉 `hadGemAttrDmgBaseV1`，避免 merge 補預設 true 使遷移被跳過）；新帳號由 `newGameState` 預先標記完成。

**處理範圍**：

- 對象＝`GEM_TYPES` 中 `linear && stat 以 dmgVs 開頭` 的六種寶石；縮放係數 = 0.2 ÷ 0.5 = **0.4**（線性曲線下，縮放 base 等價於整體 ×0.4，與階級無關）。
- 掃描：融合寶石庫存 `data.player.fusedGems`，以及所有容器中鑲嵌於插槽的融合寶石 `it.sockets[].fused`——三套裝備、背包、輸送帶、合成暫存、新熔爐佇列與熔爐帶、神鑄槽。每個融合寶石 `stats[]` 中屬於這六種的 `val` 乘 0.4（四捨五入至小數 2 位）。

**保留資料／冪等條件**：只縮放這六種寶石 stat 的 `val`，其他屬性（雙屬性融合寶石的另一個 stat）、等級、融合次數、leaves 完全保留；標記寫入後重複讀檔不再縮放。

**測試方式**：`tests/gem-attr-dmg-base.test.cjs` 驗證 `gemStatValue` 新數值（Lv1~10）、融合寶石快照縮放、雙屬性只縮放對應 stat、鑲嵌插槽內融合寶石一併處理、重複讀檔冪等、新帳號不觸發。

**日後清理**：所有外部存檔皆完成遷移後，移除 `js/save.js` 的 `gemAttrDmgBaseV1` 區塊與 `js/player.js` 旗標，保留本紀錄註明已下線。

### `talentTreesV2RespecV4`：天賦升級消耗再調整（基礎改轉數+9）第四次重置退點

**狀態：已實作（2026-07-19）。**

**目的**：天賦升級消耗基礎由「轉數+2」調整為「轉數+9」（Lv.51 起每級加倍規則不變）。已依前一版成本配點的外部玩家需重新配置，故再次重置天賦並依**前一版成本**（Lv.1～50 每級 轉數+2、Lv.51 起每級 (轉數+2)×2）退還天賦點。

**執行時機**：

- 在 `migrateSave(data)` 的 `talentTreesV2RespecV3` 區塊之後、依新天賦樹補齊等級之前執行。
- 以 `data.talentTreesV2RespecV4` 作為一次性完成標記；新帳號由 `newGameState` 預先標記完成。

**處理範圍**：

- 依 `talentList()` 逐節點以 `min(L,50)×(轉數+2) + max(0,L−50)×(轉數+2)×2` 累計退點後，`levels` 與 `potentialLevels` 全數清空；退點加入 `data.player.reincarnationTalentPoints`。
- 有退點時設定 `data._talentRespecNotice`（戰鬥日誌公告）；「已 1 轉且曾升級任一天賦」時另設 `data._talentRespecConfirm`，由 `main.js` 彈出與前次相同的一次性二次確認窗「天賦系統已重新改造，請重新配置！」。
- 跳版舊檔（V1～V4 旗標皆缺）：前面的遷移先清空天賦，V4 看到空天賦 → 不重複退點、不重複彈窗。

**保留資料／冪等條件**：同前三次；標記寫入後重複讀檔不再退點。

**測試方式**：`tests/talent-respec-migration.test.cjs` 驗證前一版成本退點（含 51 級以上加倍段）、彈窗條件、冪等、跳版舊檔不重複退點、新帳號不觸發。

**日後清理**：與 `talentTreesV2RespecV1`～`V3` 一同下線（四塊 `ONE-TIME MIGRATION` 區塊、`js/player.js` 四個旗標、`js/main.js` 公告與確認窗區塊）。

### `talentTreesV2RespecV3`：天賦升級消耗再調整（基礎改轉數+2）第三次重置退點

**狀態：已實作（2026-07-19）。**

**目的**：天賦升級消耗基礎由「轉數+1」調整為「轉數+2」（Lv.51 起每級加倍規則不變）。已依前一版成本配點的外部玩家需重新配置，故再次重置天賦並依**前一版成本**（Lv.1～50 每級 轉數+1、Lv.51 起每級 (轉數+1)×2）退還天賦點。

**執行時機**：

- 在 `migrateSave(data)` 的 `talentTreesV2RespecV2` 區塊之後、依新天賦樹補齊等級之前執行。
- 以 `data.talentTreesV2RespecV3` 作為一次性完成標記；新帳號由 `newGameState` 預先標記完成。

**處理範圍**：

- 依 `talentList()` 逐節點以 `min(L,50)×(轉數+1) + max(0,L−50)×(轉數+1)×2` 累計退點後，`levels` 與 `potentialLevels` 全數清空；退點加入 `data.player.reincarnationTalentPoints`。
- 有退點時設定 `data._talentRespecNotice`（戰鬥日誌公告）；「已 1 轉且曾升級任一天賦」時另設 `data._talentRespecConfirm`，由 `main.js` 彈出與前次相同的一次性二次確認窗「天賦系統已重新改造，請重新配置！」。
- 跳版舊檔（V1/V2/V3 旗標皆缺）：前面的遷移先清空天賦，V3 看到空天賦 → 不重複退點、不重複彈窗。

**保留資料／冪等條件**：同前兩次；標記寫入後重複讀檔不再退點。

**測試方式**：`tests/talent-respec-migration.test.cjs` 驗證前一版成本退點（含 51 級以上加倍段）、彈窗條件、冪等、跳版舊檔不重複退點、新帳號不觸發。

**日後清理**：與 `talentTreesV2RespecV1`／`V2` 一同下線（三塊 `ONE-TIME MIGRATION` 區塊、`js/player.js` 三個旗標、`js/main.js` 公告與確認窗區塊）。

### `talentTreesV2RespecV2`：天賦升級消耗改制（Lv.51 起加倍）第二次重置退點

**狀態：已實作（2026-07-19）。**

**目的**：天賦升級消耗改制——Lv.1～50 每級 = 轉數+1、Lv.51～100 每級加倍 = (轉數+1)×2。已依前一版成本（每級 轉數+1 固定值）配點的外部玩家需重新配置，故再次重置天賦並依**前一版成本**退還天賦點。

**執行時機**：

- 在 `migrateSave(data)` 的 `talentTreesV2RespecV1` 區塊之後、依新天賦樹補齊等級之前執行。
- 以 `data.talentTreesV2RespecV2` 作為一次性完成標記；新帳號由 `newGameState` 預先標記完成。

**處理範圍**：

- 依 `talentList()` 逐節點以 `等級 × (轉數 + 1)` 累計退點後，`levels` 與 `potentialLevels` 全數清空；退點加入 `data.player.reincarnationTalentPoints`。
- 有退點時設定 `data._talentRespecNotice`（戰鬥日誌公告）；「已 1 轉且曾升級任一天賦」（退點 > 0 且 `reincarnations ≥ 1`）時另設 `data._talentRespecConfirm`，由 `main.js` 彈出與 V1 相同的一次性二次確認窗「天賦系統已重新改造，請重新配置！」。
- 跳版舊檔（V1/V2 旗標皆缺）：V1 先清空天賦並退舊制點數，V2 此時看到空天賦 → 不重複退點、不重複彈窗。

**保留資料／冪等條件**：同 `talentTreesV2RespecV1`；標記寫入後重複讀檔不再退點。

**測試方式**：`tests/talent-respec-migration.test.cjs` 驗證前一版成本退點、彈窗條件、冪等、跳版舊檔不重複退點、新帳號不觸發。

**日後清理**：與 `talentTreesV2RespecV1` 一同下線（兩塊 `ONE-TIME MIGRATION` 區塊、`js/player.js` 兩個旗標、`js/main.js` 公告與確認窗區塊）。

### `talentTreesV2RespecV1`：天賦系統 V2（1～10 轉）改版重置退點

**狀態：已實作（2026-07-19）。**

**目的**：天賦系統依《天賦V2.xlsx》全面改版——天賦樹由 1～5 轉重排並擴充為 1～10 轉、升級成本由「目標等級」改為「該天賦轉數 + 1（固定值/級）」。舊配置的節點 id 與成本結構皆無法對應新制，故將舊存檔的天賦全數重置，並依**舊制成本**退還天賦點。

**執行時機**：

- 在 `migrateSave(data)` 的天賦欄位健檢之後、依新天賦樹補齊等級之前執行。
- 以 `data.talentTreesV2RespecV1` 作為一次性完成標記；新帳號由 `newGameState` 預先標記完成。

**處理範圍**：

- 逐一讀取 `data.player.talents.levels`（含已不存在的舊節點 id），每個節點依舊制成本 `L × (L + 1) / 2` 累計退點後，`levels` 與 `potentialLevels` 全數清空。
- 退還點數加入 `data.player.reincarnationTalentPoints`；有退點時設定 `data._talentRespecNotice`，載入後由 `main.js` 以戰鬥日誌公告一次。
- **一次性改版二次確認窗**：外部玩家「已 1 轉**且**曾升級任一天賦」（退點 > 0 且 `reincarnations ≥ 1`）時另設 `data._talentRespecConfirm`，載入後由 `main.js` 以共用確認窗（`showConfirmDialog`）彈出「天賦系統已重新改造，請重新配置！」，顯示後即刪除旗標；0 轉或未點過天賦的存檔不彈窗。

**保留資料**：轉生次數、既有未花用天賦點、技能點與其他玩家資料完全保留；潛力技能目前鎖定中，等級理論上皆為 0，一併歸零不退技能點。

**冪等條件**：標記寫入後重複讀檔不再退點（`tests/talent-respec-migration.test.cjs` 驗證）。

**測試方式**：`tests/talent-respec-migration.test.cjs` 驗證舊節點退點（Lv.8 → 36 點、Lv.100 → 5050 點）、重複載入不重複退點、無天賦舊存檔僅標記不公告、新帳號不觸發。

**日後清理**：所有外部存檔皆完成遷移後，可移除 `js/save.js` 的 `ONE-TIME MIGRATION: talentTreesV2RespecV1` 區塊、`js/player.js` 的旗標與 `js/main.js` 的 `_talentRespecNotice` 公告與 `_talentRespecConfirm` 確認窗區塊，並保留本紀錄註明已下線。

### `normalDmgAffixScaleV1`：既有普通敵人傷害詞條降為 1/10

**狀態：已實作。**

**目的**：配合「對普通敵人傷害%」新規則（`base=0.3`、`lv=0.035`），將外部玩家既有裝備與各裝備容器中已保存的 `normalDmg` 詞條固定值同步降低為原值的 1/10。

**執行時機**：

- 在 `migrateSave(data)` 完成裝備套遷移後執行。
- 處理三套裝備、背包、舊輸送帶、合成暫存區、新熔爐佇列／在途裝備與神鑄槽位。
- 以 `data.normalDmgAffixScaleV1` 作為一次性完成標記；讀檔第二次不再縮放。

**保留資料**：只修改 `affix.key === 'normalDmg'` 的 `affix.val`，四捨五入至一位小數；菁英／BOSS 詞條、裝備等級、稀有度、強化與其它裝備資料均保留。

**測試方式**：`tests/normal-damage-affix-migration.test.cjs` 驗證多個存放位置、既有數值 `26174.1 → 2617.4`、其它敵種詞條不變，以及重複讀檔不會再次除以 10。

### `fusionBuffDebuffV2`：融合技能增益／減益規則重算

**狀態：規劃中，尚未實作。**

**目的**：配合融合規則改版，讓外部玩家既有的融合技能套用新規則，不必重新消耗素材融合。

**新規則**：

- 增益效果最多保留 2 種。
- 減益效果最多保留 2 種。
- 同一類型效果不重複保留，取實際數值較高者。
- 未涉及的技能等級、技能點、融合名稱、素材記錄與變異效果均保留。

**執行時機**：

- 在 `migrateSave(data)` 讀取存檔時執行。
- 只處理 `data.player.fusions`。
- 以 `data.fusionBuffDebuffV2` 作為一次性完成標記。
- 標記存在後不得再次重算。

**預計涉及位置**：

- `js/save.js`：讀檔時的一次性遷移入口與完成標記。
- `js/skills.js`：融合效果整理、同類型取高及增益／減益上限規則。
- `game_formula.md`：同步記錄正式融合公式，不放置遷移程式細節。

### `specialBuffTrimV1`：移除特殊技能第二增益

**狀態：已實作。**

**目的**：配合特殊技能平衡調整，移除 `timeWarp`、`blinkDodge`、`overload` 的第二個增益效果。

**正式規則**：這三個特殊技能只保留主要增益；新技能定義已在 `js/skills.js` 的 `UNLOCKS` 移除對應 `buff2`。

**既有存檔處理**：

- `migrateSave(data)` 讀檔時只執行一次。
- 依融合技能的 `components` 判斷是否含上述特殊技能。
- 若既有融合快照的 `fx.buff2` 是被移除的效果，刪除該 `buff2`。
- 不重置融合技能等級、技能點、名稱、素材記錄或變異效果。
- 完成標記為 `data.specialBuffTrimV1 = true`。

**資料限制**：舊版融合存檔只保存融合後的效果快照，未保存每個素材的完整效果快照；因此本次遷移只移除能由 `components` 與 `fx.buff2` 明確辨識的效果，不猜測其它增益。

### `fusionFxDynamicV1`：融合技效果改為動態重算、移除 fx 快照

**狀態：已實作。**

**性質（例外說明）**：這是**永久性的冪等正規化**，不是傳統「日後移除」的旗標式一次性遷移，故**不寫入完成旗標**——`fx` 一旦移除即不存在，重複讀檔（含重新匯入舊備份）自然無副作用。列此登錄僅為讓維護者理解為何讀檔會刪 `fx`。

**正式規則**：融合技不再保存效果快照。`G.player.fusions[]` 只保存 `id / name / cost / cd / maxLv / components / componentLevels / mutation / flavor`；`fx` 由 `skillDef()`→`buildFusionRuntimeDef()` 依素材技能**現行定義** + 凍結的 `componentLevels` + 已存 `mutation` 即時重算（純函式 `fusionAggregateFx` 與 `fuseSkills` 共用）。因此調整素材技能定義，既有融合技自動跟著變（素材等級凍結不變）。

**既有存檔處理**：

- 於 `migrateSave(data)` 讀檔時執行，**置於 `skillDmgV2`、`specialBuffTrimV1` 兩個既有融合遷移之後**（讓旗標式一次性遷移仍先作用於舊快照）。
- 對每個 `data.player.fusions` 記錄：若同時具備 `fx`、`components`、`componentLevels` 且 `buildFusionRuntimeDef(fs)` 能成功重建，則 `delete fs.fx`。
- 素材技能已不存在而無法重建者**保留** `fx` 快照作後備（`skillDef` 對這類記錄退回快照）。

**影響**：既有融合技的效果數值會由「凍結快照」改為「以現行 SKILLS 定義重算」。若某素材技能定義自融合後曾變動，重算後數值會隨之改變（此為預期行為）。`skillDmgV2` 的等比加成因此被取代——重算即得調整後數值。

**涉及位置**：`js/skills.js`（`fusionAggregateFx` / `applyFusionMutationByKey` / `buildFusionRuntimeDef` / `resolveFusionRecord` / `skillDef` / `fuseSkills`）、`js/save.js`（讀檔正規化）、`game_formula.md` §9.3。

## 何時可以刪除

符合以下條件後，才可以移除該遷移：

1. 所有仍在使用的外部舊存檔都已至少讀取並儲存過一次。
2. 已確認正式存檔中的 `fusionBuffDebuffV2` 標記均為 `true`。
3. 已備份一份仍含舊資料的存檔，用於必要時回溯測試。
4. 新開局、舊存檔首次讀取、已遷移存檔再次讀取三種情況都驗證完成。

## 清理步驟

1. 搜尋並確認所有一次性代碼：

   ```text
   fusionBuffDebuffV2
   ONE-TIME MIGRATION
   ```

2. 移除 `js/save.js` 中只服務此遷移的判斷、重算呼叫與標記寫入。
3. 移除只為舊存檔重算而存在的輔助函式；保留正常融合時仍會使用的共用函式。
4. 若確認不再需要保存標記，再移除新存檔中的 `fusionBuffDebuffV2` 欄位；若仍需支援匯入舊備份，應暫時保留讀取相容性。
5. 更新 `PLAN.md`、`PATCH.md` 或版本紀錄，記下遷移已完成並清理。
6. 重新搜尋上述關鍵字，確認沒有殘留無用途的特別處理。

## 測試存檔時的注意事項

- 重新開始測試時，若要測試「未遷移的舊存檔」，必須使用備份檔或手動移除遷移標記；不要修改正式玩家存檔。
- 測試一次性遷移時，至少確認：效果數值正確、第二個減益能保留、同類型效果取高、第二次讀檔不再重複變更。
- 不可因為測試方便而刪除整個 `migrateSave`；其中可能還包含技能點、寶石、場景與其它永久存檔相容邏輯。
### `normalDmgAffixScaleV2`：恢復先前被縮小的普通敵人傷害詞條

- `data.normalDmgAffixScaleV1` 存在且 V2 不存在時，將既有 `normalDmg` 詞條值乘回 10；未套用 V1 的存檔不縮放。
- 處理裝備套裝、背包、輸送帶、合成暫存區、新熔爐佇列與神鑄槽，完成後寫入 V2 標記避免重複。

### `normalDmgAffixScaleV3`：修復仍低於恢復後基準的普通敵人傷害詞條

- 針對沒有 V1 標記、或 V2 執行前已留下低值的既有裝備，檢查 `normalDmg` 是否低於目前非太古最低擲值。
- 只有低於該基準的值才乘回 10；已正常的非太古值與太古值不變，完成後寫入 V3 標記避免重複處理。
- 同樣涵蓋裝備套裝、背包、輸送帶、合成暫存區、新熔爐佇列與神鑄槽。

### `normalDmgAffixScaleV4`：修正成長係數誤放大造成的過高值

- 先前曾將 `normalDmg` 的基礎值與成長係數同時放大，造成高等級既有值過高；本次以目前太古詞條上限為判斷基準，超過上限的值除回 10。
- 已正常的非太古值與太古值不變，處理完成後寫入 V4 標記避免重複；涵蓋所有既有裝備容器。
### `externalGoldRecoveryV1`

- **唯一標記**：`data.externalGoldRecoveryV1`
- **觸發時機**：既有存檔首次經過 `migrateSave()`（玩家刷新／讀取存檔時）。
- **處理範圍**：只處理玩家目前持有的 `data.player.gold`；新帳號由 `newGameState()` 預先帶有 `true`，不會套用。
- **門檻與公式**：只有 `data.player.gold > 10^16` 才執行 `Math.sqrt(data.player.gold) * 10000`；金幣 `<= 10^16` 時維持原值。
- **冪等條件**：遷移完成後寫入旗標；後續刷新看到旗標即跳過，不會再次開平方。
- **保留資料**：只改動金幣數值與遷移旗標，不改動其他資源或帳號進度。
- **測試**：`tests/external-gold-migration.test.cjs` 覆蓋首次處理、重複刷新與新帳號排除。
- **日後清理**：確認所有正式帳號已完成一次載入並持久化旗標後，移除遷移程式、測試與本節紀錄。

### `equipSetPotentialLimitV1`：多套裝備與潛力技能新門檻限制相容

- **唯一標記**：`data.equipSetPotentialLimitV1`
- **觸發時機**：既有存檔首次經過 `migrateSave()`（玩家刷新／讀取存檔時）。
- **處理範圍**：
  - 玩家等級低於 `2000` 級時，強制將裝備套與檢視套重置回第 1 套 (`equipActive = 0`, `equipView = 0`)。
  - 玩家轉生次數低於 `3` 轉時，強制清空所有潛力技能等級 (`potentialLevels = {}`)。
- **新帳號排除**：新帳號由 `newGameState()` 預先標記為 `true`，不會重置。
- **冪等條件**：遷移完成後寫入旗標；後續載入看到旗標即跳過。
- **保留資料**：保留玩家已持有的多套裝備清單，僅重置當前使用與檢視指標；清空潛力技能點數時，原投入的技能點會動態退還，保留點數總量。
- **測試**：`tests/equip-set-preview-stats.test.cjs` 驗證安全限制，`tests/talents.test.cjs` 驗證潛力技能解鎖。
- **日後清理**：確認所有存檔已載入並套用後，移除 `js/save.js` 遷移旗標捕捉與重置邏輯、`js/player.js` 中的預置旗標，保留此紀錄。

## powerThreatV1 — 天堂威能與潛力十級制（2026-10-15）

- 狀態：已實作於 talents.js migratePowerSave，save.js migrateSave 在 mergeDefaults 前保留原旗標，等級夾限前執行；player.js 新局預帶 true。
- 舊威能按歷史一至五十級每級轉數加九、之後雙倍計算退點；舊潛力依原等級與原 skillUpgradeCost 推算退還金幣，清空兩組等級與潛力裝載，保留其他技能及資源。既有存檔未記錄逐次實付金幣，退還依目前保留的舊費用公式估算。
- 旗標完成後持久化；重複讀檔不再次退點，新制度十級以內的存檔也不得靠等級猜測已遷移。專項 tests/power-rework.test.cjs 覆蓋舊制高等級、低等級、重複載入與新局。
