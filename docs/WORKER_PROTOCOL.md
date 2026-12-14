# Worker 協議 v98

v98（2026-12-14 魔軍入侵關卡與結算）`battle.demonRealm.portals[].stage` 為入口的首波關卡，`active.stage` 為當前波次關卡，`exiting` 表示已確認結果、仍在離場演出。`active.hazards[].damage` 為生成時依該波關卡 NPC 攻擊力計算的原始傷害。`result.masteryXp` 為隨金幣與經驗待領取的技能熟練度經驗，`result.loot[]` 以 `kind`、物品識別欄位及 `count` 記錄已取得的物品。確認結果只發放待領取的收益，掉落物已於戰鬥入帳。舊存檔結果可以缺少新增欄位。

v97（2026-12-13 魔軍入侵）新增 `invasion.start({id:str})` 與 `invasion.confirm({id:str})`。兩者成功回傳 null，失敗回傳錯誤文字。`battle.demonRealm` 投影 `portal`（身分、門色、界域與座標）、`active`（門色、詞綴、波次、剩餘秒數與傷害場域）及 `result`（身分、結束原因、已完成波數、總波數、金幣與經驗）。場域使用戰場世界座標與權威模擬幾何。結果待確認可存檔，戰鬥本身在重新載入時結束。

v96（2026-12-12 傳奇附魔背包資格）：`inv.items[]`新增布林`forgeEnchantEligible`，由Worker以完整裝備呼叫正式資格判斷，主端不再拿缺少passive／imprint的精簡物品誤判不可附魔。資格不包含鎖定及作業中限制，主端另行判斷，放入指令仍以真裝備重驗。同次面板依品質、部位、武器類型及有效傳奇數共用資格，不保存跨次快取；合法池改動立即反映。格線差異比對包含該欄，明細仍按detailIds索取，不回傳整包傳奇／詞條。指令數105、玩法與存檔不變。

v95（2026-12-12 傳奇附魔）：`forge.setOperation` 新增 `enchant`。新增 `forge.setEnchantTarget({slotIndex:int, passiveKey:str})`（slotIndex 0～1）及 `forge.stopEnchant({})`，指令共105條。成功回null，非法目標、重覆目標、未開放或製作中回錯誤字串。沿用 `forge.start` 及 `craftProgress`，每輪時間由 DIVINE_FORGE.enchantDurationMs 提供。`forge.forge.enchantTargets` 依裝備自身／刻印傳奇順序保存目標鍵；以目前效果是否等於目標判斷鎖定，`rate` 提供 matched、remaining、unitCost、materialCost。雙格同輪各隨機一次且結果不同；已命中格保留並不扣材料。每輪結算前重驗，依尚未命中格數扣太古精華，不花金幣、不銷毀裝備。全部命中、材料不足或手動停止即停止；停止取消尚未結算的輪。沿用既有暫停及讀檔計時，離線過期每Tick最多結算一輪。

v94（2026-12-11 批次開箱）在 `chest.open` 成功且達 512 筆獎勵時，Worker 以 `rewardPack` 取代 ACK 內的 `rewards`。每個索引保留原顯示順序，`codes`（Uint32）對應 `templates` 中的樣板，`openings`（Uint16）與 `amounts`（Float64）覆蓋樣板的箱序及數量。三個陣列直接轉移所有權，裝備仍為一格一件。Bridge 在派送前還原對外介面，首次讀取 `rewards` 會得到 v88 原格式的完整陣列。結果視窗可直接查可見索引。小批、失敗及指令參數維持原樣。

v93（2026-12-11 角色屬性投點）新增 `player.adjustAttribute({ key, delta })`。key 是 Equipment_Affix 詞條池的 id。delta 為正整數時投入、負整數時退回，0 重置該項。Worker 依餘額或已投點數限制每批數量。增加時另依穿戴中屬性與實際上限限制為可完整生效的點數，已達上限則不扣點。空白、全鎖定、未達詞條門檻或無效詞條不可操作，塔戰沿用配置鎖。成功回傳 `{ available, allocated }`，分別是未分配總點數與該項已投點數。更新 `header.player.attributeAllocations`（詞條 id 對應已投整數點數）與實際、預覽屬性。重新讀檔按進度和現行配置計算總額，無效分配自動退還。指令數從 102 增至 103。

v92（戰鬥評估）在 `battle.combatRating` 投影實際攻防與生效中的效果。

v91（2026-12-10 遺物一鍵升級）：新增 `relic.upgradeAll({})`（101 → 102）。單一指令逐級扣除各遺物的同名庫存，升至各自可達的最高等級。ACK 依遺物表順序回傳 `[{ relicId, before, after }]`，每件有升級的遺物回傳一筆。無可升級時回傳空陣列。結果同步至 `header`、`inv`、`tower`。

v90（2026-12-10 封魔塔多首領）：`battle.tower.bosses` 與 `tower.runtime.bosses` 依出場順序投影全部首領，`boss` 保留 NPC 表指定的第一隻。第一隻仍使用 `tb-float`，其餘使用從 1 起算的 `tb-float-N`。FLOAT、VFX、ACT 沿用既有欄位傳遞各首領的定址。已擊倒者留在快照供死亡演出，離場清空。指令及存檔格式維持。

v89（2026-12-07 背包效能）：`inv` 請求可帶 `itemEvaluation:false`，略過每件背包裝備的 `score` 與 `slots`。遊戲介面使用此投影。省略時仍提供兩欄，供模擬策略換裝。件數、容量、明細、目前裝備投影與評分維持原契約。

v88（2026-12-06 寶箱逐箱結果）：`chest.open`成功回傳的`rewards`每筆增加`opening`（零起算箱序），依箱序、該箱輪次及掉落格順序排列；重複金幣／材料按每次掉落原數量保留，寶石／符文／遺物／裝備逐件一筆（`n:1`，裝備的`items`也為單件）。不跨箱合併或依種類／品質重排；空箱無獎勵列，後續箱序不回填。實際抽獎與聚合入帳順序、批次開始時等級門檻、指令數及存檔格式不變。主端直接依陣列順序顯示，日誌仍為一行摘要。

v87（2026-12-01 多級升級特效）：`levelup`事件新增可選`count`（本次實際升級數，省略視為1），仍以單則事件傳遞最終`level`。顯示端最多保留10次待播，成功播放一次扣一次，每200ms播一次；期間新事件可補入至10次。初次沿原位置緩衝，冷載入與掉幀不齊發；暫停保留、隱藏／清場／玩家死亡取消待播，過期非同步載入不復活舊佇列。經驗結算／震懾及音效規則不變，指令數與存檔格式不變。

v86（2026-12-01 符文十次合成）：`rune.composeAll({runeId,maxCount?:int})`新增可選單批次數上限，Worker限制於1至2500，省略維持全部合成2500次上限。符文庫「合成10」傳10；不足十次時完成可負擔的次數，逐次共用composeRune，保留配方、遺物節省與成就。回傳既有`{made,err}`，有產出即成功。單次合成與指令數、存檔格式不變。

v85（2026-11-27 寶石全階合成）：`gem.composeAll({type,level,toMax?:boolean})`增加可選toMax。省略／false仍只處理level且上限2500次；true從1階依序合成至GEM_FORGE_MAX_LEVEL，逐次共用composeGems，保留金幣／配方／遺物節省與任務統計，庫存不足或金幣不足後仍檢查其他階可處理庫存，不混合種類。回傳既有`{made,err}`，有任意產出時err為null；每階成功另寫原有合成紀錄。只使用原始安全整數庫存，避免壞資料無限迴圈；不更改其他寶石種類／鑲嵌／融合／存檔。指令數不變，主端一次發送並共用兩秒演出，權威ACK成功與兩秒皆完成才顯示成功。

v84（2026-11-26 飛刀重鎖）：`vfx.area.knifeId` 為每把飛刀的唯一暫態身份。同身份的新起飛事件以權威 sourceX/Y、x/y、controlX/Y 及 travelMs 替換原段；`area.knifeStop=true` 只結束該刀身，既有尾粒子自然消退，不造成傷害。目標死亡／離場時由模擬層在飛刀當前位置重新選敵，未命中不消耗彈射次數，回呼與下一跳以真正抵達的敵人為準。無候選結束，追魂刃依既有範圍／期限返回待機。Worker 另保留既有 `preserveDeadTargets`／`loopReturn` 旗標，避免致死命中後的彈射起點被顯示端誤擋；舊事件缺少 knifeId 時沿用獨立段播放，缺少 knifeStop 時不取消其他飛刀。指令與存檔格式不變。

v83（2026-11-19 神祕商人限時會話）：`tower.merchant` 新增 `expiresAt`（Unix實際時鐘毫秒，關閉為0）。每次成功消耗邀請券的召喚／刷新後，依Store「存在時間(秒)」重置期限，預設600秒；重複open冪等、購買／金幣升級及失敗操作不延長。切換功能不close；手動close或到期結束，Worker loop在選單暫停前檢查期限，面板及全部商店指令亦檢查到期。到期標記tower dirty並發tick，客戶端返回塔列表；期限本身不存檔，boot／load重設。指令數與存檔格式維持。

v82（2026-11-19 離線波次）：`notice.key === 'offlineSummary'` 的 `data` 新增 `waves`（已結算戰鬥場次），`kills` 表示實際怪物隻數。單一怪物種類欄位 `elite` 由新版摘要移除，介面仍可顯示缺少 `waves` 的舊摘要。

v81（2026-11-12 寶箱裝備等級與太古星）：`chest.open` 的 `k: 'equip'` 獎勵保留 `r`（品質）和 `n`（總件數），以 `items: [{ icon, level, ancientCount, n }]` 取代 `icons`。同品質、同圖示、同裝備等級及同太古條數可共用一筆，UI 按 `n` 逐件呈現。等級及太古條數在 Worker 產生裝備時取得，涵蓋直接拆解的裝備。發放與存檔格式維持。

v80（2026-11-12 寶箱獎勵）：`chest.open` 成功時，每筆 `k: 'equip'` 獎勵沿用 `r`（品質）與 `n`（總件數），另帶 `icons`（相對 `images/` 的圖檔路徑到件數的對照）。同圖示、同品質的件數合計，包含送入熔爐、背包及直接拆解的所有掉落裝備。主執行緒據此逐件顯示圖示。指令、發放規則及存檔格式維持。

v79（2026-11-12 熔爐寶箱）：新增 `chest.open({chestId:int, count:int})` 與 `chest.upgrade({chestId:int})`（99→101）。開啟成功回 `{ chestId, opened, doubled, rewards:[{k, n, …}], equip:{forge, inv, salvaged} }`，失敗（未知、未解鎖、數量 0、沒有掉落）回錯誤字串；count 超過持有數時開到持有數為止。升級成功回 null，未解鎖／滿級／金幣不足回錯誤字串，不扣任何東西。存檔新增 `player.chests = { 編號: { lv, xp, n, on } }`（缺欄由 mergeDefaults 補空、migrateSave 的 sanitizeChests 淨化）；`newforge` 面板新增 `chests` 唯讀投影。寶箱定義、升級費用與掉落機率由兩端共載的 `CHESTS`（js/chest_data.js，來源 config/Excel/Chest.xlsx）與 js/chest.js 純函式提供。說明見 docs/CHEST_SYSTEM.md。

v78（2026-11-11 神祕商人）：`gem.shopRefresh({})` 在有效會話內先驗庫存，再以 1 張邀請券換貨，回傳規格與 99 條指令維持。新存檔的 `player.gemShop` 只需要 `level` 與 `items`，舊存檔的刷新計數與時鐘可讀入但無作用。召喚與手動刷新成功後以既有 `tower.merchant.tickets` 及 `header.player` 同步券數，商品最多 40 件。


v77（2026-11-09 遺物）：新增 `relic.upgrade({relicId:int})`（98→99）——遺物升一級，消耗下一級「升級數量」件同名遺物；成功回 null，未取得／已滿級／件數不足回錯誤字串，不扣任何東西。存檔新增 `player.relics = { 編號: { lv, n } }`（lv＝等級，0 為未解鎖；n＝尚未用掉的件數）與 `player.relicReturnUntil`（晨鐘加成到期毫秒），缺欄由 mergeDefaults 補空。兩者隨既有 `header.player` 投影，不新增面板；遺物名稱、分類、各級數值與說明由兩端共載的 `RELICS`（js/relic_data.js，來源 config/Excel/Relics.xlsx）提供。效果數值一律經 js/relic.js `relicValue(效果鍵)` 讀取，主執行緒（強化碎片、洗煉精華、背包擴充上限與費用、商人售價、封魔塔限時）讀 header 面板的遺物等級，與 Worker 結算同一支函式。取得遺物（`relicGrant`）來自熔爐寶箱（v79）與 GM 指令 `relic`。


v76（2026-11-09 神祕商人）：新增 merchant.open／merchant.close（共98指令）。tower新增 merchant={active,tickets,shop}，shop沿用player.gemShop，items為gem／equipment／rune混合商品；每格含kind／price／sold及類別payload（寶石type／lv、裝備equipment、符文runeId）。header.player新增consumables.mystery_invitation；不加入高頻view或置頂材料。open先驗券、鋪貨成功後扣1券，同一會話重複open冪等；close及存檔重載結束會話，會話本身不存檔。既有gem.shop*指令全部驗證會話，購買同步tower／gems／header／inv。遺物供應器保留，未實作前不產生商品。券每次塔BOSS勝利按Store百分比掉1張，重複結果不重複發放。詳見MYSTERY_MERCHANT.md。

v75（2026-11-09 塔BOSS停步出手）：`act` 支援敵方 `attack`／`cast`，`elId=tb-float`、`target=tp-float`，`lockMs` 為整段動作站定時間；不改傷害／特效原有結算時機。同一出手只送一次，顯示層與位置同樣延遲240ms，移動插值結束後才播放，動作按剩餘鎖定時間播完。BOSS暫態 `_towerActionUntil`／`_towerActionKind`／`_towerHasActed`／`_towerStopForAction`／`_towerLastMoveAt`／`_towerMovedThisTick` 只控制該場戰鬥，不存檔；跑位 `_rp.x/y` 為塔戰固定世界目標，野外仍相對玩家。`model3d.clips` 僅必填walk，其餘可空；空攻擊使用站姿、空死亡淡出，有填名稱必須存在GLB。指令96條、存檔及傷害數值不變。

v74（2026-11-09 塔戰邊界）：`PANEL battle.tower.arena`新增可選暫態幾何 `{cx,cy,viewWidth,viewHeight,halfWidth,halfHeight}`，皆為有限數值、尺寸為正，單位為世界座標。場地中心在開戰時固定；基準法陣場景四邊各外擴原寬／高50%，移動區總寬高兩倍，縱向依地面投影換算。Worker限制玩家及BOSS、跑位目標與強制位移；顯示層用同一中心與基準尺寸，視窗或全螢幕不改實際戰鬥大小。退場清空，舊快照缺欄維持舊法陣構圖；指令與存檔不變。

v73（2026-11-06 技能音效）：`vfx.sfx`新增可選角色至音效ID映射，`act.sfx`可帶施放音效；維持既有音效欄位及事件語意。

v72（2026-11-04 精鑄材料）：`forge.rate`新增`materialCost`（實際消耗材料數）及`affordableStones`（目前庫存可負擔的最大成功率增量份數）。`forge.stones`／`forge.setStones.count`仍為成功率增量份數；中央與加減面板顯示`materialCost`，成功率依份數計算。太古精鑄由`ancientEssence`扣款，第2條精鑄與最終成功率級距倍率相乘並向上取整；其餘模式仍扣`dust`。所有費用／門檻由game_parameters管理，先驗證完整材料，三秒到期再驗證及一次扣款；不足拒絕，保留原料。指令數與存檔欄位不變。

v71（2026-11-04 精鑄穿戴來源）：`forge`存檔與既有完整面板投影新增可選`equipmentOrigin={itemId:string,setIndex:int,slot:string}`，僅太古精鑄從目前穿戴裝備入槽時寫入。成功或取消還原原套原欄（含存讀及作業中換套），被替換／主副手衝突的裝備完整退包；背包素材或缺少來源的舊存檔仍回背包，不推測來源。結算／退料清除來源，失敗沿既有配方消耗。精鑄期間仍維持既有卸裝入槽流程；神聖刻印行為不變。指令、參數、面板數不變。

v70（2026-11-03 裝備品質重編）：所有裝備／篩選／排序／拆解門檻改用R0～R11強度順序：普通、精良、稀有、獨特、史詩、傳說、神話、創世、神鑄神話、神鑄創世、混沌、神鑄混沌。`forge.setQuality`只接受`6|7|10`，神鑄產物對應`8|9|11`；神鑄候選投影同步。指令與面板數不變。存檔`equipmentRarityVersion=2`，缺欄先將舊8→9、9→10、10→11、11→8，再補預設和正規化；裝備、法陣結果、熔爐品質陣列／舊actions、拆解設定皆一併轉換，相同引用只轉一次。品質數值欄位及物品ID保持。單件拆解在移出背包前拒絕上鎖裝備，沿用String2163。

v69（2026-11-03 解鎖提示）：新增 `ui.markUnlockSeen({id:string})`（指令95→96），Worker以純共載system-unlocks索引驗證ID與目前正式解鎖條件，只記錄可提示且已開放的項目。`G.uiUnlockSeen={id:true}`隨存檔保存，新局空表、舊存檔由mergeDefaults補空；header新增`systemUnlocks={available:string[],seen:string[]}`，只投影登記的ID。主端不修改G、不另建localStorage進度；各內部頁籤獨立已讀，父圖標彙總尚未讀頁籤。`forgeUnlocked`事件不再帶modal，不顯示開放公告彈窗；轉生前確認與其解鎖預告保持。缺少新header欄位時主端不提示。

v68（2026-11-01 神鑄身上切頁）：`forge.placeItem({itemId})`於太古精鑄／神聖刻印可取目前啟用套裝的`G.equipment`裝備，先驗證解鎖／鎖定／資格／槽位，再原子卸下並移入法陣，更新屬性快取及forge／inv／equip／header面板。裝備神鑄仍只接受背包素材，備用預覽套裝不納入。取消／成功沿用退回背包，失敗沿既有配方消耗；不新增指令、參數或存檔欄位。UI身上來源讀既有inv.equipment完整投影，不依equipView。

v67（2026-10-31 封魔塔自動推進）：新增 `tower.setAutoAdvance({on:boolean})`，指令94→95。`G.tower.autoAdvance` 為可選存檔欄位，缺欄預設開啟；`tower` 面板沿用完整 tower 投影。一般勝利且未達最高層、金幣足夠時，結算新增 `advanceFloor`，沿用 `autoContinue`／`autoCountdown` 三秒倒數及 `tower.stopAuto` 停止；`tower.confirmResult` 退出本場後依設定接下一層，再走原挑戰資格／費用檢查。連挑含最後一場均不轉入推進，失敗／撤退不推進，重複結算確認不再重開戰鬥。Worker notice 使用既有 towerResult 結構傳遞。

v66（2026-10-31 太古精鑄）：背包格投影新增 `ancientForgeCount`（同件裝備精鑄成功累計）與 `ancientForgeOrders`（目前可見精鑄詞條序號字串：`''`／`'1'`／`'2'`／`'12'`），主端共用資格判斷與星星分色，列表差異比對包含兩欄。完整裝備新增可選 `ancientForgeCount`、各轉化詞條新增 `ancientForgeOrder: 1|2`，JSON存讀保留；洗煉沿用位置標記，移除刻印附加詞條不返還已用額度。舊資料缺欄視為未記錄，不以自然太古數猜測精鑄次數；舊快照無來源時沿用原色。`ancientCount`計入精鑄轉化的刻印附加詞條。指令與面板數不變。

v65（2026-10-31 成就系統）：`PANEL_KEYS` 新增 `achv`（成就頁投影：`{ list: [{id, at, prog, goal}], got }`，只送達成時間與進度）；指令數不變。成就名稱、圖示、條件文字由兩端共載的 `ACHIEVEMENTS`（js/achievement_data.js，來源 config/Excel/Achievement.xlsx）提供，不進協議；判定與累計統計（js/achievements.js）只在 Worker 端載入，存檔欄位 `G.achv = { got, st }`。達成時送一次 `notice` 事件 `key: 'achievementUnlocked'`（`data.id`）。

v65（2026-10-31 內測威能頁捷徑）：新增 `talent.devSetPage({turn:1..10, full:boolean})`，指令93→94。Worker以自己的location驗證既有內測主機範圍（file、本機、私有區網、.local／.test），外服直接拒絕。只設定已解鎖目標轉數的啟用節點為TALENT_MAX_LEVEL或0，不扣／退金幣；沿用BOSS戰配置鎖，沒有新存檔欄位。一次talentRefresh同步屬性與場上魔物威脅，dirty為talents／header／equip／skills／battle／tower。UI只在內測顯示右上角切換按鈕、以Worker快照判斷全滿及目前頁，等待回覆與面板期間鎖住按鈕及同頁節點。

v64（2026-10-29 神鑄體驗）：神鑄指令7→10，總數91→94。新增`forge.setQuality({rarity:6|7|9})`、`forge.autoFill({})`及`forge.setAuto({on:boolean})`；`forge.start`改呼叫startForge啟動3000ms作業。只有forgeTick到期才沿同一doForge配方再次驗證並原子結算，UI不能提前扣料／擲骰。作業中拒絕重啟、換品質／模式、取放素材及變更石頭，允許關閉連續自動讓本輪完成。

version=2的forge新增`quality`（缺省6）、`stonePreference`（缺省原stones）、`auto`（缺省false）及可選`crafting={startedAt,durationMs}`。forge面板新增`craftProgress={durationMs,elapsedMs,paused}|null`，UI按此時長／進度由中心向外亮起，菜單暫停與既有crafting時間補償共用。空裝備法陣rate改以所選品質預覽。裝備素材原子補滿足額才搬動；連續自動精確重用石頭偏好，裝備／金幣／指定石頭不足停止，單Tick最多結算一次，不追補離線自動消耗。成功失敗記錄保留最新10行。

v63（2026-10-28 神鑄改造）：神鑄指令10→7，總數94→91。保留forge.placeItem、removeItem、placeGem、unloadAll、start；新增forge.setOperation（mode=equip／ancient／gem／imprint）與forge.setStones（count=非負整數）。刪除cancel／toggleDust／autoFillDust／setAuto／setAutoFill，舊指令不執行。start由Worker完整驗證轉數、配方、神性之石與金幣後一次結算，沒有計時與自動重複。

forge子狀態／存檔為version=2、operation、六格slots、stones、result、log、unlocked及unlockNotified；石頭只預選，仍在dust庫存。面板另帶rate／slotsNeeded／modes；params.craft只增加裝備候選投影。舊版待製作於讀檔補預設值前記錄來源版本，再取消並完整退料一次。神鑄神話追加rarity=11，舊0..10不重編號，不自然掉落。

裝備可帶單一imprint（kind及可選index／affix／passive／refund），原詞條及孔不被刻印直接改寫，重刻撤回舊效果。神級寶石沿既有fusedGems及socket.fused容器，帶divine=true、level=10、兩筆stats（type及divine=true），數值依10級配置及game_parameters保留率回算，不可再次融合／拆解。主端只取快照，與Worker共用DIVINE_FORGE及純函式。

v62補修（2026-10-27 GM降級／重置返點）：沿用相同points及legacyPointCredit欄位，額度保留擴及成功的普通階／終極降級與重置。退點前僅補足已存在的超額投資差額，等級實際減少多少就釋出多少點；重複空重置、拒絕操作及面板查詢不增加額度。正常熟練度預算最高480，GM投資的獨立保留額度可超過此值；沒有新增存檔或協議欄位。重選亦共用同一退點前置函式。此前已由舊版清除的投資沒有歷史退款紀錄，不能由重置後等級精確反推，不猜測補點。

v62（2026-10-27 終極重選返點）：`skills.skills2.points` 欄位不變；total改為熟練度點數加上存檔中可選的 `player.skills2.legacyPointCredit`（缺省0，非負有限整數），spent仍是原始投資，available=max(0,total-spent)。只有成功重選且原投資超支時，才把尚未被總額涵蓋的超支部分加入保留額度；先驗證金幣／門檻／選擇與報價，失敗不改任何資源。如此零餘額Lv.10重選Lv.1淨返9點，可再投入並持久保存；Lv.1反覆重選不額外發點。面板純讀取，熟練度與保留額度於tips分開說明，指令數與快照結構不變。舊版存檔缺省額度仍可讀；舊版程式不認得此額度，應使用本版快取。

v61（2026-10-27 傳奇）：完整物品／裝備套快照及存檔可帶 `legendaryEquipOrder` 正數，記錄該套穿戴先後；缺少時以既有 SLOT_LIST 順序優先於新裝備。移動欄位保留順序，卸下再裝排最後，同名特效只取最先穿的一件；主端以快照呼叫共用純函式判斷灰字 `(重覆)`，不讀 G。`stats.blockDmgRedCap` 是目前格擋總減傷上限（缺省沿用參數表），面板與戰鬥共用。未增加指令或第二份遊戲狀態。

v60（2026-10-27 技能點）：`skills.skills2.points={total,spent,available}`，total為熟練度等級，spent以存檔原始普通階與終極等級計算、排除每群組免費第一階Lv.1，available=max(0,total-spent)。未解鎖／暫時失效投資仍占點。升一級需1點及原金幣費用，一鍵滿級逐級驗證；降級／重置自動返點、不退金幣。終極重選先返還舊等級點數、再投入Lv.1；超支舊檔保留技能且不得追加投資，沒有新增存檔欄位或指令。主端缺points時以0點停用升級，協議不符仍由bridge拒絕連線。

v59（2026-10-21 飛彈剎停齊射）：VFX `area.brake` 可選布林，飛行進度使用三次ease-out；`holdSec` 是抵達後停留秒數；`holdAngle`／`startAngle` 是判定平面弧度，由顯示層投影並平滑轉向。`elite-missile-flight` 使用真實時間播放粒子、抵達後尾跡自然淡出。新事件仍攜帶完整起終點／控制點／travelMs，齊射與命中時間均由模擬決定。缺欄維持原曲線與抵達即收束；指令、快照、存檔結構不變。

v58（2026-10-18 符文資訊）：`gems.runewordSeen` 的 `{ id: 1 }` 表示資訊已永久解鎖，來源為成功成形或通關 Runes 表 `towerUnlockFloor` 指定樓層。塔勝利立即寫入、讀檔依最高已通關樓層補記；只增不減。正式／內測皆適用，內測全部預覽不寫記錄。欄位結構、存檔版本與 94 條指令不變。

v57（2026-10-18 熔爐輸送帶）：`newforge.furnaces[].belt[]` 新增裝備實例 `id`；每爐新增 `cycleDurationSec`（入爐週期）及 `cycleRemainingSec`（目前剩餘時間），兩者皆以權威 `newForgeFurnaceSpeed` 將模擬timer換算為實秒。主端按ID保留節點與位置、右側進入向左插補，離帶後短暫完成入爐；純顯示不延後或重複結算。舊快照缺ID按外觀及序號退化，缺時間沿既有間隔。指令仍94條，存檔與拆解規則不變。

v56（2026-10-18 熔爐正式圖示）：`newforge.furnaces[].belt[]` 新增可選 `weaponType`（字串或null），與裝備頁共用 `itemIconFile`／`weaponIconForItem` 選擇正式圖示。舊快照缺欄退回部位圖示。指令仍94條，存檔、路由與拆解規則不變；主端／Worker快取同步。

v55（2026-10-18 寶石工坊）：保留v54潛力移除，新增 `gem.dismantleSlots {slots:[{type,lv,n}]}` → `dismantleGems`（93→94條）；最多9格、每格1～1000顆、階級2～10。全部初始庫存驗證成功後，免費無損拆回前一階、數量沿合成逆配方；先扣所有原料才給產出，失敗不扣。dirty=`gems/header`，舊單顆／全部拆解沿同樣新公式。主端預覽共用 `gemDismantlePlan`，存檔格式不變。

v54（2026-10-18 潛力系統移除）：刪除四條 `talent.potentialUpgrade/Max/Downgrade/Delete` 指令（97→93條）、惰性查詢 `availableSkillPoints`，`skills` 投影移除 `points/budget`，只保留 `loadout/loadoutSize/skills2/mastery`。`talents` 只投影現行威能等級，不再建立 `potentialLevels`；裝載只接受 `sg:`。舊潛力投入退回威能池、欄位刪除及裝載清理由讀檔遷移處理；主端／Worker快取同步失效。

v53（2026-10-17 寶石共鳴）：新增指令`gem.resonanceSocket {region,hole,type,level?}`、`gem.resonanceUnsocket {region,hole,index}`、`gem.resonanceUpgrade {region,hole}`（指令94→97；鑲嵌與取下列入 BOSS 戰配置鎖）；gems 面板新增`resonance={holes}`（`G.player.resonance`，舊快照缺欄視為空）。存檔新增`player.resonance`，由 mergeDefaults 補預設，不需 Migration。規格見 docs/GEM_RESONANCE.md。

v52（2026-10-14 Esc全遊戲暫停）：新增主端訊息`MENU_PAUSE: menuPause {paused:bool}`，BOOT可攜帶`menuPaused`以維持Worker重啟時的菜單狀態。暫停整體loop與決定論loop，不改原combat paused；暫停時間不進catchup，既有欠帳保留，神鑄startedAt在恢復及暫停存檔時排除菜單時間。背景遊戲指令排隊，恢復後依序執行；save／settings／stats、面板與PING仍回應。Worker的分批timeout透過GameClock暫停，離線結算chunk也不繼續；主端同時暫停Pixi／DOM特效／遊戲計時器，WebGL以暫存單幀保持原畫面，恢復時釋放；設定返回菜單保持暫停，重啟先保存暫停快照再刷新。指令仍94條，存檔格式不變。

v51（2026-10-14 Esc菜單）：新增`save.auto`（無參數，指令93→94），Worker從權威G產生auto_current快照，PERSIST.kind新增`autoNow`，ACK.result回傳persist token。主執行緒WorkerBridge.saveAutoNow()僅在該token的IndexedDB交易成功後resolve，寫入失敗／逾時reject，支援PERSIST完成早於ACK。不建立手動存檔、不要求資料夾，沿原自動存檔格式；此明確玩家操作不受測試模式的未要求自動寫入抑制。Esc離開必須先await成功，失敗不離開；定期資料夾同步沿原流程。
> 協議版本：`WORKER_PROTOCOL_VERSION = 94`　最後更新：2026-12-11

v92 新增 `battle.combatRating`。投影目前攻擊、防禦、攻擊增幅、有效減傷及條件型免傷供頂欄和角色提示共用。沒有戰鬥角色時為 `null`。

v50（2026-10-08 BOSS 戰配置鎖）：新增共用判定 `bossFightBlocksCommand(name)`。`G.tower.active` 期間（含登場、暫停、結算未退出）既有換裝／換套、裝備強化／洗煉／附魔、寶石鑲卸與融合寶石、符文刻印／抹除、技能裝載與排序、技能降級／重置／超神進化切換、威能與潛力變更指令，均以既有錯誤封包 `{ok:false,error:'BOSS 戰中不可變更戰鬥配置'}` 拒絕，在解析物件與扣資源前守門。UI 共用同一判定並置灰入口；自動穿裝在戰中暫停。退出後恢復；純瀏覽、庫存素材合成、一般技能升級保留。指令仍 93 條，參數、快照、存檔格式不變。

v49（2026-10-08 符文刻印／抹除）：`rune.unsocket` 改為 `rune.erase(itemId, index)`——抹除已刻印的符文：扣設定的幣種（預設裝備碎片與附魔精華；費用＝`runeEraseCost`：符文階數 × 裝備稀有度倍率 × `RUNE_SETTINGS.erase` 每階單價，幣種可含金幣），符文消失不退還，孔恢復為空；資源不足回錯誤字串。指令數不變（93）。「刻印」沒有新指令：UI 先在本機暫存要放的符文，按下刻印才依孔位順序逐顆送 `rune.socket(itemId, runeId, index)`。

v48（2026-10-07 符文真言隱藏）：`gems` 面板新增 `runewordSeen = { 真言id: 1 }`，即 `G.player.runewordSeen`（成形過的符文真言，隨存檔；`rwMarkSeen` 在 `socketRune` 成形時寫入，`save.js` 讀檔時對目前已成形的裝備補記）。主執行緒的符文頁據此決定圖鑑與符文庫顯示配方與效果、或只顯示問號；舊快照缺欄時視為全部未激活。指令數不變（93）；存檔新增 `player.runewordSeen`（缺欄＝空）。

v47（2026-10-06 技能列計時）：`battle.skillTimers` 為裝配新版技能的唯讀投影，key 為 `sg:<群組id>`，值為 `{mode, remaining, total, cost, paused}`。mode 為 `active`（本體冷卻）、`periodic`（取代主動施放的固定節拍）、`passive`（受擊／恆時被動）；remaining／total 單位秒，cost 為實際施放／觸發法力門檻，paused 表示倒地／死亡中節拍凍結。天霸風神斬直接讀執行期下一施放時刻，total 與排程共用間隔函式；天地共生／不屈鬥魂讀觸發後的 skillCds 及其技能配置，逆轉乾坤保留首觸發後才開始充能。仍有主動施放的附加週期效果不取代本體冷卻。高塔由 G.tower.active 選擇實際玩家，修正原 rebirthCharges 讀取不存在的 TOWER.active。投影不改 skillCds／存檔；舊快照缺 skillTimers 時 UI 沿用 skillCds，正式 bridge 仍要求雙端同版本。

v46（2026-10-07 符文取代附魔）：符文改鑲在裝備專屬的符文孔 `it.runes`（`[符文id|null, …]`，最多 4 孔，孔數由稀有度決定，不再與寶石共用 `item.sockets`）；新增指令 `rune.unsocket(itemId, index)`→`unsocketRune`（取下符文；原本借用 `gem.unsocket` 的分流作廢），指令 92 → 93。`rune.socket` 的 `index` 現在指符文孔索引（省略＝第一個空孔）。附魔功能關閉（`data.js` `ENCHANT_ENABLED = false`）：`item.enchant`／`item.removeEnchant` 指令保留，呼叫時回報「附魔功能已關閉」。存檔：`item.runes` 為新欄位（缺欄＝沒有符文）；v45 期間放在寶石鑲孔裡的 `{ rune }` 由 `rwMigrateSocketRunes` 讀檔時搬進符文孔（冪等）；任務新增目標類型 `runeSocketCount`、獎勵類型 `rune`。
v45（2026-10-06 符文真言）：新增 4 條指令（88 → 92）——`rune.socket(itemId, runeId, index?)`→`socketRune`、`rune.compose(runeId)`→`composeRune`、`rune.composeAll(runeId)`（Worker 內一次跑完，上限 2500 次）、`rune.dismantle(runeId)`→`dismantleRune`；`gems` 面板新增 `runes`（`{符文id: 數量}`）。符文是計數素材、沒有實例 id，所以用 `runeId` 定位；鑲孔內容為 `{ rune: id }`，取下沿用 `gem.unsocket`（`unsocketGem` 依內容分流）。符文真言是衍生狀態（`rwActiveWord` 當場判定），不進存檔也不進協議。存檔新增 `player.runes`，舊存檔由 `mergeDefaults` 補空表，無需遷移旗標。

v44：`gem.socket`新增可選`index`（0起算的鑲孔）及`level`（指定寶石階級）；`gem.socketFused`新增可選`index`。UI選孔／選寶石後明確送出，Worker拒絕非法孔位、已有寶石及無庫存，不覆蓋、不扣款。省略參數維持第一空孔／最高階自動鑲嵌，供既有熔爐策略使用；指令數、寶石數值及存檔格式不變。

v43：VFX事件新增可選`bodyLength`（飛行物本體長度，正有限數、世界單位），Worker shim與既有`lineWidth`一起透傳給Runtime。原因：巨型風刃的判定雖然已放大，漏傳刀身長度會使特效退回Preset固定尺寸。缺省沿用接收端既有尺寸退化；非法值不透傳，不改指令數、判定或存檔。

v42：新增 `skill2.ultSwitch` → `skills2UltSwitch(group, opt, fromOpt, fromLv, cost)`（指令表 87 → 88 條）。`opt`／`fromOpt` 為 0..2 的整數，`fromLv` 為 1..10 的整數，`cost` 為非負有限數字。UI 二次確認顯示舊技能／等級、新技能 Lv.1、原投資不退還與完整金幣費用；確認前不送指令。Worker 先驗證解鎖、原選擇／等級及配置表首次選擇費用與報價一致、餘額足夠，再一次扣款並替換選擇為 Lv.1。過期確認、相同選項或驗證失敗均保留舊技能與金幣，避免分開刪除／選擇造成投資遺失；不改存檔格式。

v41：`passivePanel` 移除 `hpDrainBase`／`mpDrainBase`／`hpDrain`／`mpDrain`；`lifesteal`／`manaSteal` 改為套用汲取倍率後每次回復的定值，缺欄沿主執行緒 fallback。

v40（2026-09-29 舊版技能系統移除）：**刪除**指令 `skill.learn`／`skill.maxUpgrade`／`skill.downgrade`／`skill.delete`／`skill.fuse`／`skill.deleteFusion` 與參數型別 `ids`（凍結指令表 93 → 87 條）；`TICK_VIEW_KEYS` 移除 `magicScroll`；`skills` 面板投影只剩 `loadout`／`loadoutSize`／`skills2`／`points`／`budget`／`mastery`（不再有 `skills`／`unlocks`／`fusions`／`unlockLv`／`maxLv`／`scrolls`／`fusionCosts`）。保留 `skill.equipLoadout`／`skill.unequipLoadout`／`skill.reorderLoadout` 與 `skill2.*`、`talent.potential*`。

v39 新增可選 `vfx.area.chainId`（字串）：同一條雷鏈的各跳共用 id；`variant=lightning-chain-end` 帶相同 id 且 targets 可為空，要求立即收掉該鏈所有飛行本體及尾流，不等待播放完畢，不影響其他鏈。終止事件由模擬在沒有候選、達到彈射上限或取消時送出，透過既有 area 白名單傳遞；不入存檔。雷鏈同時攜帶 `area.homingSpeed`（世界單位／秒），以共用 `projectileHomingStep` 逐步追蹤移動目標；`travelMs` 僅為起飛估時，不能當作命中期限。抵達才结算傷害、排追加打擊與下一跳。舊事件沒有 homingSpeed 時才保留既有估時播放；高塔無世界座標時亦採相容退化。

v38 的 `battle` 面板新增 `rebirthCharges`（整數或 `null`）：逆轉乾坤啟用時回報目前實際可用的復活次數，供技能圖標顯示；未啟用時為 `null`。此值由模擬層計算，不進存檔。原因是累積次數屬於 Worker 執行期狀態，主執行緒不能由技能冷卻自行推算。

v37 新增 `vfx.area.flightOrbit = {origin:{x,y}|null, heading, speed, length, radius, phase, spin}`，全為未投影世界幾何。中心沿 heading 以 speed 前進 length，成員以 phase 起角、spin 弧度／秒、radius 半徑公轉。六枚同波同時起飛；舊事件缺省維持既有路徑。origin=null 僅無座標高塔取畫面起點；模擬仍延後命中。模擬與畫面共用 util.projectileOrbitPoint。

v36 新增事件種類 `act`（角色動作）：`{ act, elId, target, lockMs }`。目前只有 `act: 'cast'`＝技能開始施放（`js/skills.js beginSkillCast`，施放硬直的起點；新版、舊版、潛能技能共用），超神重複施放與暴風之舞化身這類自動連發不送。`elId` 是施放者的浮字圖層（`pv-float`／`tp-float`），`target` 是主要目標的圖層 id 或 `null`，`lockMs` 是施放硬直毫秒數（結束時技能才放出去、特效才出現）。顯示層據此面向目標、播施法動作，並把「釋放」那一幀對到特效出現的那一刻。走 `visual` 訊息。主執行緒不認得的事件種類一律略過，舊主執行緒不受影響。

v35 新增可選 `battle.field.player._sgRevival = {startAt, endAt}`（GT 秒）。表示不屈鬥魂的復甦過程：玩家保留站姿向上飄起，HP 為模擬端提供的逐漸回復值，不代表真正死亡。缺省表示未復甦；完成或重置時移除。不設 reviveCd、不觸發敵群死亡清場。
> **單一資料來源是 `js/worker/protocol.js`。** 本文件是說明；兩者衝突時以程式碼為準。
>
> 遷移（P0～P5）已於 2026-07-28 完成，Worker 是模擬與存檔的唯一權威，舊單執行緒路徑已移除。
> 修改協議請由 Claude 統一改 `protocol.js`、同步本文件、遞增版本號，並在第 8 節記下**為什麼**改——
> 那張表的價值在於理由，不在於流水帳。

---

## 1. 職責邊界

| | 主執行緒 | Worker |
|---|---|---|
| 遊戲狀態 `G` | ❌ 只有唯讀鏡像 | ✅ 唯一權威 |
| 遊戲時間 `GT` | ❌ | ✅ |
| 主迴圈 `gameTick` | ❌ | ✅ 唯一 `setInterval` |
| DOM / 渲染 / 事件 | ✅ | ❌ |
| `localStorage` / IndexedDB / 存檔資料夾 | ✅ | ❌（Worker 無此 API） |
| 存檔序列化 / `migrateSave` / 離線結算 | ❌ | ✅ |
| 純函式與設定表（`util` / `data` / `formula`） | ✅ 共載 | ✅ 共載 |

**共載規則**：`util.js`、`data.js`、`formula.js` 兩邊都載入，讓 `ui.js` 既有的 `fmt`、`esc`、`clamp`、設定表查詢維持同步呼叫。共載檔案內**不得出現任何狀態變更**——它們必須是純函式與常數。任何人若在共載檔中寫入 `G`，等於製造雙權威來源，屬嚴重違規。

---

## 2. 訊息總表

### 主執行緒 → Worker

| type | payload | 說明 |
|---|---|---|
| `boot` | `{ save, now, maxRunId, safeMode? }` | 開機。`save` 由主執行緒讀出且**未經 migrate**，可為 `null`（新遊戲）。`maxRunId` 供重新開局編號。`safeMode`（v6 新增）為 `true` 時跳過離線結算 |
| `load` | `{ save }` | **v2 新增**。執行中讀檔：替換整份狀態，不需要 reload |
| `cmd` | `{ id, name, args }` | 執行指令。`id` 由主執行緒遞增，用於配對 `ack` |
| `panel` | `{ name, params? }` | 索取面板資料，`name` 必須是 `PANEL_KEYS` 之一。`params` 由各面板自行定義（v5 新增），目前只有 `inv` 使用 |
| `visibility` | `{ hidden, at }` | 分頁顯示狀態變更。v9 起隱藏**不改變模擬行為**，只用來在切走時落地一次 `shutdown` |
| `saveResult` | `{ token, ok, error }` | 回報 `persist` 的落地結果，`token` 來自 `persist` |
| `ping` | `{ t }` | 存活探測 |

### Worker → 主執行緒

| type | payload | 說明 |
|---|---|---|
| `booted` | `{ snapshot, offlineSummary, notices, protocolVersion }` | 開機完成。`protocolVersion` 不符時主執行緒必須報錯而非硬跑 |
| `tick` | `{ view, dirty, events, catchup }` | 高頻。`view` 為小量純量、`dirty` 為髒面板鍵陣列、`events` 為一般合批事件、`catchup` 為目前欠帳秒數（見 6.1） |
| `visual` | `{ events }` | 技能施放飄字、重要 VFX 與角色動作（`act`，v36）；同一個模擬步驟內合併後低延遲送出，不等待下一個一般 tick |
| `panel` | `{ name, data }` | 面板完整資料 |
| `full` | `{ snapshot }` | 完整狀態（開檔、讀檔、GM 指令、重開遊戲後） |
| `persist` | `{ token, kind, payload: { json, meta, lb? } }` | 請主執行緒落地存檔，`kind` 見 `PERSIST_KINDS`。**v2 起附 `meta`**（由 Worker 以 `saveRecMeta()` 產生），主執行緒不得改用自己那份過期的 `G` 推算。**`lb`（2026-12-14，可選、不升版）**：目前這局的 Steam 排行榜分數 `{ LB_xxx: 整數 }`（`js/leaderboards.js`），重開新局的 fresh 狀態不帶；主執行緒在寫入成功後才轉給 `DesktopLeaderboards.onPersist`，缺欄位時忽略 |
| `ack` | `{ id, ok, result, error }` | 指令結果 |
| `error` | `{ where, message, stack }` | Worker 內未捕捉錯誤 |
| `pong` | `{ t }` | |

---

## 3. 快照分層（效能硬規則）

**禁止每個 tick 傳送整份 `G`。** 背包數百件裝備全量 structured clone，只會把卡頓從「計算」搬到「序列化」，等於白做。

| 層級 | 頻率 | 內容 |
|---|---|---|
| `tick.view` | 5 Hz | 只有 `TICK_VIEW_KEYS` 列出的純量：資源、等級、血魔、關卡、暫停狀態等 |

`tick.view` 裡有**兩個時鐘**，用途不同，不可互換：

| 欄位 | 語意 | 戰鬥暫停時 |
| :--- | :--- | :--- |
| 88 | 2026-12-06 | 寶箱結果增加零起算`opening`，逐箱／輪／掉落序保留各次獎勵，物品逐件回傳，防止主端將不同寶箱的獎勵合併／重排；抽獎與入帳不變。 |
| 43 | 2026-10-03 | VFX透傳飛行物bodyLength，與lineWidth共同表達實際體積，修正巨型風刃判定已放大但畫面固定尺寸。 |
| `gt` | 遊戲時鐘（`js/util.js` 的 `GT`），衡量「打了多久」，給玩家看 | **停住** |
| `simT` | 模擬時鐘（`js/worker/sim.worker.js` 的 `SIM_T`，v14 新增），衡量「模擬跑了多久」 | 照走 |

暫停期間 `simStep` 仍在跑 `factoryTick` / `newForgeTick` / `forgeTick`，狀態有在動，
但 `gt` 完全不動。所以任何想用時間軸把兩次執行對齊的東西——真人軌跡重播
（`scripts/sim/trace.js`）、瀏覽器↔headless 交叉驗證（`scripts/cross_check.js`）——
**一律用 `simT`**。用 `gt` 會在暫停那一段整批錯開，而且分岔點會落在暫停之後好幾秒，
看起來像別的原因。
| `tick.dirty` | 5 Hz | 髒面板鍵陣列，來自模擬層既有的 `UI.dirty.*` 標記 |
| `panel` | 需要時 | 主執行緒看到 `dirty` 且該面板正在顯示時才索取 |

### `inv` 面板（v5 起為投影）

背包清單預設回傳格子與換裝評估欄位。完整的 `affixes`、`sockets` 與 `passive` 由明細提供：

```
panel { name:'inv', params:{ detailIds?: [id, ...], full?: true, items?: false, itemEvaluation?: false } }
  → { items: [{ id, rarity, slot, level, upgrade, synthesized, locked,
                name, weaponType, enchant, enchants, kind, ancientCount,
                ancientForgeCount, ancientForgeOrders, forgeEnchantEligible, score?, slots? }],
      details: { <id>: <完整裝備> } | null,
      count, cap, settings, equipment, viewEquipment }
```

`params.items = false` 略過整份清單。`params.itemEvaluation = false` 保留格子，略過每件的評分與可穿部位；兩個選項各自維持其餘面板欄位與明細。

`params.full = true` 一次回全部裝備的完整資料，給**關鍵字搜尋**用——它要比對詞條、
傳奇特效、太古詞條，正是投影裁掉的那些。關鍵字篩選只在內網／本機出現
（`ui.js` 的 `isInternalServer()`），正式環境玩家看不到該輸入框，這條路徑不會落到玩家身上。
實測 800 件時 full 模式為 468 KB、主執行緒分派 10.5 ms，因此**只在搜尋時使用**。

⚠️ 不要為了搜尋把詞條加回投影：實測加回 `affixes` 後裁切效益從 56% 掉到 17%。

實測後期存檔 800 件：完整資料 305 KB，投影後 **133 KB（少 56%）**。
保留 `affixes` 只能少 17%——詞條就是主體，所以它必須排除。

詳情面板與格子 tooltip 需要完整資料，改用 `detailIds` 按需索取（單次上限 200 件）。
建議 UI 一次索取「目前可見範圍 + 選取項」，避免每次 hover 都往返。
| `full` | 罕見 | 開檔、讀檔、GM 指令、重開遊戲 |

**髒區來源沿用既有機制**：模擬層現有 158 處 `UI.dirty.*` 標記與 `markStatsDirty()` 直接就是髒區訊號，Worker 端只需在每個 tick 結尾收集並清空，不需要新設一套。`PANEL_KEYS` 因此與 `UI.dirty` 的鍵名完全一致，**不得新增別名**。

---

## 4. 指令規則

### 4.1 物件識別（v3 修正）

`postMessage` 是 structured clone，傳過去的是複本，改複本不會影響 Worker 內的真實狀態，所以對象一律用識別字串表達。

但 **v1 說的「一律傳 item.id」是錯的**——識別方式因物件而異：

| 物件 | 識別方式 | 說明 |
|---|---|---|
| 裝備、零件 | 實例 `id`（`uid()`） | 有唯一實例 |
| 融合寶石 | 實例 `id` | `socketFusedGem(it, fusedId)` |
| **一般寶石** | `type` + `level` | **沒有 id**，是計數。`socketGem(it, type)`、`dismantleGem(type, lv)` |
| 技能、天賦、附魔書 | 定義鍵（definition key） | 不是實例 id |
| 熔爐 | 數字 `id` | `nf.nextId++` 產生，型別是 `int` 不是 `str` |

**解析改為逐指令白名單**：指令的 `resolve` 欄位列出哪些參數要由 id 解析成物件。
v1 用「參數名叫 `itemId` 就自動解析」的慣例會出事——`forgePlaceItem(id)` 收的是字串 id，
自動解析會把物件傳進去。

**同 id 歧義一律拒絕**：存檔會同時序列化 `G.equipment` 與 active 的 `G.equipmentSets`，
同一件裝備可能有兩份同 id 的複本。Worker 的 `resolveItem` 命中多個不同物件時直接回錯，
不猜——猜錯會複製或吃掉玩家的裝備。

### 4.1.1 參數約束

型別檢查擋不住列舉值與範圍，所以指令可宣告 `limit`：

- `enum`：`settings.set.key` 只允許 `compareEq`；`forge.setOperation.mode` 只允許四種神鑄功能。
  任意 key/value 等於開一個能寫進任何狀態的後門。
- `min` / `max`：例如 `tower.start.floor >= 1`。

**多餘參數一律拒絕**（v3）。放行未宣告的欄位，會讓「主執行緒與 Worker 版本不一致」靜靜通過：
指令看起來成功了，但多送的那個參數根本沒被讀取。

### 4.2 指令是非同步的

送出 `cmd` 到收到 `ack` 至少隔一個 tick。UI 必須：

- 對高頻操作（連點升級、批次分解）做按鈕鎖定或樂觀更新，避免重複送出。
- **不得**在送出指令後立刻讀鏡像 `G` 並假設已生效。

### 4.3 失敗處理

指令失敗回 `ack{ ok:false, error }`。`error` 是給開發者看的字串，玩家提示一律走 `events` 的 `log` / `notice`，不要在主執行緒另寫一套錯誤文案。

### 4.4 指令清單

完整清單見 `js/worker/protocol.js` 的 `COMMANDS`，現行共 **94 條**
（v1 凍結時 67 條，v3 補 14 條、v4 再補 4 條、v8 補 1 條、v16 補 1 條、v18 補 1 條、v19 補 2 條、
v21 補 2 條、v23 補 1 條）。

⚠️ **指令名請以 `protocol.js` 為準，不要憑印象寫。** `WorkerBridge.send()` 會在送出前用
`validateCommand` 擋掉未知名稱，所以寫錯的名字根本送不出去。實際踩過：驗收報告引用了
`item.salvageAllUnlocked`、`gem.buy`、`skill.equip`、`forge.setSlot` 等 9 個不存在的名稱
（真實名稱是 `item.salvageBulk`、`gem.shopBuy`、`skill.equipLoadout`、`forge.placeItem`），
導致整份報告的證據欄失去支撐。要確認實際送出什麼，攔 `WorkerBridge.send` 最可靠。

`fn` 欄位是 Worker 內要呼叫的既有函式名。`fn: null` 共 **23 條**，表示沒有可直接呼叫的
既有函式，由 `sim.worker.js` 的 `COMMAND_IMPL` 實作，分三類：

- **原子操作**：`item.equip` / `item.unequip` / `item.salvage` / `item.salvageBulk` 等。
  這些在舊 UI 裡除了呼叫模擬層函式，還包含「從背包移除、替換下來的裝備退回背包」等
  狀態轉移，只呼叫既有函式會複製出第二件物品。
- **存檔指令**（`save.auto` / `save.manual` / `save.toFolder` / `save.restart`）：原本宣告直接呼叫
  `manualSave` / `createManualSaveToFolderV2` / `restartGame` 是錯的——那些會碰
  localStorage、IndexedDB、File System Access 與 `location.reload`，Worker 一律不能碰。
  改為「產生 payload → 發 persist」。
- **純狀態寫入**：`item.setLock`、`settings.set`、`stage.setAutoAdvance`、
  `newforge.markTabSeen` 等，舊 UI 是直接改 `G` 的欄位。

> ✅ P5 已完成：`ui.js` 不再讀寫 `G` / `FIELD` / `TOWER` / `forgeState()`，
> 也不再直接呼叫任何協議表裡有指令的模擬層函式。主執行緒的重複 `G` 已移除，
> `index.html` 不再載入 `special_rules` / `legendary` / `factory` / `newforge` /
> `forge` / `gm_exec`——那六支只在 Worker 內執行。

### 4.5 不開放為指令的函式

`INTERNAL_ONLY` 包含 `addToInventory`、`addMerchantInvitations`、`rollGemShop`、`restockMerchantWithInvitation`、`forgeLog` 與 `newForgeReturnUnroutable`。商店換貨由 Worker 內的召喚、手動刷新或升級指令觸發。UI 只送指令並渲染投影。

`LAZY_QUERIES`：`forgeState`、`gemShop`、`skillLevel`、`availableSkillPoints` 是查詢（前兩者會惰性建立子狀態），只能在 Worker 端執行，主執行緒改由 snapshot／panel 取得結果。

---

## 5. 存檔流程

存檔格式**完全不變**，向後相容既有存檔。改變的只有「誰負責寫入」。

實作分工（v2 起）：

- 主執行緒 `js/storage.js`：唯一落地端。底層重用 save.js 既有的
  `idbSetAutoV2` / `writeRawToFolder` / `writeAutoMetaV2` / `saveFolderMetaV2`，
  所以檔名規則與存檔格式完全不變。
- Worker `installStorageGuards()`：載入後就地換掉 `saveGame` / `syncSaveFolder` /
  `manualSave` / `createManualSaveToFolderV2` / `restartGame` / `loadGame` /
  `loadLatestFolderSave`，讓模擬層照常呼叫、落地端換人。**不修改 save.js 本身**
  （那 17 支是既有測試的受測對象）。
- Worker `shim.js`：`localStorage` 是會拋錯的陷阱。漏網路徑會大聲失敗，
  不會靜靜寫進一個不會落地的地方。`SHIM_DIAG.storage` 恆為空才算乾淨。

### 開機

```
主：讀存檔資料夾 + IndexedDB 快取 → 取較新者（不 migrate）
主 → boot { save, now, maxRunId }
Worker：migrateSave → 收集公告
Worker → booted { snapshot, offlineSummary: null, notices }
主：渲染、關閉 Loading
Worker：分批執行 applyOfflineProgress → 送收益摘要與資源快照 → 自動存檔
```

**主執行緒不得 migrate。** 遷移是 Worker 的職責；兩邊都做會讓一次性遷移跑兩次。

### 自動存檔

```
Worker（每 15 秒）：序列化 + saveRecMeta → persist { token, kind:'auto', payload:{json,meta} }
主：完整快照寫 IndexedDB，localStorage 只留小型 metadata（沿用 saveGameV2 策略）
主 → saveResult { token, ok, error }
Worker：更新 savedAt 基準；失敗則退回上一次成功值
```

### 重新開局 / 執行中讀檔

```
save.restart：Worker 先 persist 舊局 → 產生 newGameState（runId = max(maxRunId, G.runId)+1）
              → persist { kind:'restart' } → 主執行緒寫入後 location.reload()

load 訊息：  主執行緒讀出存檔 → load { save }
              → Worker 先 persist 目前進度 → 替換 G → migrate → 離線結算
              → full → 再 persist 鎖定 savedAt 基準
```

執行中讀檔不需要 reload——舊路徑靠 `location.reload()` 換狀態，Worker 架構下直接替換 `G` 即可。

**`savedAt` 只能在收到 `saveResult{ok:true}` 後更新。** 若在送出 `persist` 當下就更新，寫入失敗時會讓離線結算基準錯位，導致收益漏算或重複結算。

### 分頁隱藏 / 離線結算（v9 改）

**遊戲規則：分頁在背景＝仍在線上掛機，只有整個遊戲被關掉才算離線。**
隱藏分頁維持即時模擬。正式開機與手動讀檔會在載入該存檔後分批執行 `applyOfflineProgress`，完成前避免把中途收益寫進檔案。

`visibility` 訊息剩下的唯一作用是「切走時落地一次 `shutdown`」，讓分頁後來被瀏覽器丟棄時至少有個新的存檔點。

⚠️ **切回前景時不得重設 `_lastTickAt`。** 那段正是玩家掛機的時間，重設等於直接丟掉。

---

## 6. 背景節流與補償

Web Worker **不能**豁免瀏覽器背景分頁節流；Chrome 對背景分頁的 worker timer 一樣會降頻。節流只會降低取樣頻率，不會讓時間消失——**補償機制負責把時間補回來**。

v9 的補償方式：經過時間一律進 `_catchupDebt`（不截斷），每次 `loop` 花至多 `CATCHUP_BUDGET_MS`(30ms) 的 CPU 補進度，補不完的留到下一次。用 CPU 預算而不是固定秒數，是因為每步成本隨裝置與存檔大小差很多：固定秒數在慢機器上會卡住 Worker、在快機器上又補得沒必要地慢。另有 `MAX_CATCHUP_STEPS`(2000) 當保險絲，避免計時來源被替換成不前進的假時鐘時（既有測試就是如此）跑成一次超長的同步工作。

欠帳上限 `MAX_CATCHUP_DEBT_SEC` 取 `OFFLINE_MAX_HOURS`(24h)，與離線收益同上限——背景掛機不該比關掉遊戲更優待。

### 6.1 節流一律以真實時間為基準（v9.1）

送 tick、自動存檔、資料夾同步的節流**必須用 `Date.now()` 判斷，不得累加「這次 loop 模擬掉的遊戲秒數」**。兩者平常相等（一次 loop 就是一步 `TICK_MS`），但補欠帳時一次 loop 會模擬掉數十秒遊戲時間，門檻立刻被跨過：自動存檔會變成每個 loop 一次、資料夾同步約 1.3 秒一次，各放大約 150 與 450 倍。每一次都是「整份存檔序列化 → 跨執行緒複製 → 主執行緒 gzip 與 IndexedDB／檔案寫入」，主執行緒因此被塞滿，指令要等十秒才有反應。

> 2026-07-29 事故：兩個分頁整夜掛機，早上任何操作都要等十秒，其中一個還跳出「離線 6 小時」——分頁從未關閉。成因就是上述放大，watchdog 收不到訊息把正在補進度的 Worker 判死並重啟，重啟丟掉欠帳、改用固定費率的離線收益結算。

配套三項：

| 項目 | 規則 |
|---|---|
| `tick.catchup` | Worker 回報目前欠帳（秒，未滿 `CATCHUP_REPORT_MIN_SEC` 回報 0）。主執行緒據此放寬存活監測門檻——正在補進度的 Worker 是忙，不是死 |
| `G.savedAt` | 語意是「模擬已推進到的時刻」，寫入時往回扣掉 `_catchupDebt`。照實寫成寫入時刻，會讓未模擬完的那段被下次開機的離線結算誤認為已結算而蒸發 |
| 落地端合併 | `auto` / `folder` 為「最新覆蓋前一份」的寫入，同種類在飛行中只保留最新一筆待寫；被合併掉的請求仍須收到**取代它那次寫入的真實結果**（見 `js/storage.js`） |

> 舊版是「單次最多補 10 秒，更長轉離線結算」。那個 10 秒上限是**主執行緒才需要的限制**（在那裡補 10 秒以上會凍畫面），搬進 Worker 後理由不再成立。實測（Node/V8）模擬 1 小時遊戲時間：新手存檔 1.5 秒、後期存檔（Lv.260、背包 800 件）2.4 秒 CPU，而且完全不佔主執行緒。

Worker 真正的收益是：主執行緒永不被模擬阻塞、批次操作不凍結畫面、計時不與渲染搶執行緒。

---

## 7. 禁止事項（違反即退回）

1. 禁止使用 `SharedArrayBuffer`／`Atomics`（需 COOP/COEP 標頭，本專案伺服器與部署環境未必可設）。
2. 禁止把模擬層 `js/*.js` 改成 ESM 或加 `export`——116 支既有測試檔（512 個案例）以 `vm.runInContext` 載入原始檔，改了會全數失效。
3. 禁止在 `protocol.js` 以外定義訊息型別或指令名稱。
4. 禁止每則日誌一次 `postMessage`，一律合批進 `tick.events`。
5. 禁止在 tick 傳送整份 `G` 或整個背包。
6. 禁止在共載檔（`util`/`data`/`formula`）寫入狀態。
7. 禁止主執行緒直接改鏡像 `G` 後就當作生效。
8. 禁止改變存檔格式。

---

## 8. 版本

2026-09-10（v29）：火狩 `area.members` 逐團提供 `{id, phase, radiusBase, companion, parentId}`，搭配 `orbitAge`、`companionGap` 與 `companionPreset`；細節以 protocol.js 的 VFX 註解為準。母體／伴生不再以總數均分角度；伴生依當前體積直徑加外緣間隙跟隨，正反向、成長與螺旋共用權威幾何。生成與消耗立即補送，空陣列清除該圈；缺省／null 保留舊事件行為。理由：核准的紅藍伴生必須跟在黃紅母體後方，不能只換整圈顏色，或出現畫面與接觸判定分離。

2026-09-09（v28）：VFX 角色表新增可選 `field`（持續場域特效）。雷球等持續本體可獨立於 `ground` 地面提示設定；不改模擬傷害、移動參數或存檔格式，舊 ground 仍相容。主頁與 Worker 共用新版協議及資源快取版本。

| 版本 | 日期 | 變更 |
| :--- | :--- | :--- |
| 82 | 2026-11-19 | 離線摘要新增 `waves`，分別顯示以時間換算的場次與依野外權重抽得的擊殺隻數。 |
| 58 | 2026-10-18 | 符文資訊：gems.runewordSeen 擴充為成功成形或封魔塔通關永久解鎖，沿用既有欄位結構與指令。 |
| 50 | 2026-10-08 | BOSS 戰期間共用配置變更限制；既有指令回錯誤，指令數與封包格式不變。 |
| 49 | 2026-10-08 | 符文刻印／抹除：rune.unsocket 改為 rune.erase（扣碎片與附魔精華、符文不退還），指令數不變。 |
| 48 | 2026-10-07 | 符文真言隱藏：gems 面板新增 runewordSeen（成形過的符文真言），存檔新增 player.runewordSeen。 |
| 47 | 2026-10-06 | battle 新增技能列權威計時投影 skillTimers。 |
| 46 | 2026-10-07 | 符文取代附魔：符文改鑲專屬符文孔 it.runes（最多 4 孔），新增 rune.unsocket，附魔功能關閉。 |
| 45 | 2026-10-06 | 符文真言：新增 rune.socket／compose／composeAll／dismantle 四條指令，gems 面板新增 runes 欄位。 |
| 44 | 2026-10-04 | 鑲嵌指令新增可選孔位／階級，UI選孔所見即所得，拒絕覆蓋並保留舊自動鑲嵌呼叫。 |
| 42 | 2026-10-03 | 超神進化原子切換，驗證確認時的原選擇、等級與報價；避免扣款不足或過期確認刪除原技能。 |
| 41 | 2026-10-01 | 吸血／吸魔改定值，passivePanel 移除四個以每秒回復換算的欄位。 |
| 40 | 2026-09-29 | **舊版技能系統移除**：刪除 6 條 `skill.*` 舊技能指令與 `ids` 參數型別、`TICK_VIEW_KEYS` 的 `magicScroll`、`skills` 面板的舊技能欄位（見上）。 |
| 37 | 2026-09-22 | 星環旋轉編隊幾何；讓畫面與旋轉路徑命中同步，避免只畫旋轉卻仍打中心直線。 |
| 36 | 2026-09-22 | **角色動作事件**：新增事件種類 `act`＝`{ act, elId, target, lockMs }`，目前只有 `act: 'cast'`（技能開始施放）。發送端：`js/skills.js beginSkillCast`（經 `shim.js emitPlayerAct`）；接收端：`js/ui.js` 轉給 `BattleRenderer.onAct`。走 `visual` 訊息。指令表未變動（仍 93 條）。<br>理由：主角換成有施法動作的騎士（Special1）。技能特效大多交給 Preset 播，顯示層在 Preset 接手之後就不再碰角色，所以技能一直沒有施法動作；而用特效事件去猜「哪一則是施放」也不可靠——同一次施放會送出很多則（子段、飛行物命中、場域週期）。只有模擬層知道技能真的開始施放、硬直多長，所以由它說。 |
| 27 | 2026-09-03 | **狀態每跳的 Preset 特效**：`vfx` 事件新增**可選**旗標 `presetOnly`。帶著它的事件只有 VFX Preset 端畫得出來（值來自狀態表的「作用特效」欄），沒有接上 Preset Runtime 的顯示層必須**整則忽略**，而不是退回泛用畫法。發送端：`js/combat.js` 的 `statusTickVfxFlush()`——同一個模擬步驟裡，同一個狀態打在多個敵人身上合併成一則（最多 8 個目標）。指令表未變動（仍 93 條）。<br>理由：DoT 每秒跳兩次，若沒有這個旗標，`?vfx=legacy` 或 Preset 組裝失敗時，每一次跳動都會退回泛用受擊爆點，畫面會變成滿場火花——那是**新增的**畫面，不是「維持舊畫法」。 |
| 26 | 2026-09-03 | **VFX Preset 化**：`vfx` 事件新增**可選**欄位 `vfx`＝`{ cast, attack, projectile, hit, ground }`（角色 → `vfx/presets/<id>.json` 的 preset id，每個鍵都可省略）。值來自技能表／狀態表新增的特效欄（`config/CSV/Skills.csv`、`Skills2.csv` 五欄；`Status.csv` 三欄，經 config_tables.cjs 回寫成 `sk.vfx`／`tiers[i].vfx`／`ult[i].vfx`／`st.vfx`），由發送端依「這一發屬於表上哪一列」帶出（`js/skills.js skillVfxSpec`、`js/skills2.js sgVfxRoles`：extra.vfxTier／vfxUlt／vfxGid／vfxRoles）。顯示層有這個欄位就以 VFX Core 播 Preset，`fxKind`／`variant`／`travelMs`／`area` 仍決定行為與時序；沒有欄位＝退回程式畫法，舊事件完全相容。指令表未變動（仍 93 條）。<br>理由：使用者要求「用 VFX 編輯器重做全部特效，且每個技能用到的特效檔名都寫在技能表裡、之後自己改」。長相要能由表格換掉，事件就必須帶「表上寫的那幾個檔名」；而行為與時序（AI_RULES 8.3 的計算層／表現層一致）仍由既有欄位負責，兩者分離才不會讓改一個檔名就改動命中時序。 |
| 25 | 2026-08-26 | **火狩圈距與火神降臨**：環形 `area` 再新增 `rGrowTo`／`rGrowSec`（**這一道環**的半徑在幾秒內長到幾倍；最內圈恆為 1）。另外明確化一條既有約定：環形事件的 `r` 送的是**出生半徑**而不是當下半徑——顯示層的節點合併鍵含半徑，送當下值會讓每次補送都被當成另一道環而多畫一圈。<br>同批新增兩個變體（依 v17 規則本身不動協議）：`aura` 的 `follow-aura`（玩家錨定、逐幀跟隨的領域光環，供【火神降臨】與岩甲術兩個領域共用）與 `projectile` 的 `firehunt-ring`（翻轉中的火焰圓環）。指令表未變動（仍 93 條）。<br>理由：【烈陽星環】把火狩體積放大時，內外圈的間距必須照同一個比例拉開，否則兩圈的火狩會疊在一起——而那個間距**就是模擬層接觸判定用的幾何**（AI_RULES 8.3），只寫在顯示層會讓畫面與傷害範圍對不起來。 |
| 24 | 2026-08-25 | **火狩超神進化的環繞成長**：環形 `area` 新增五個**可選**欄位——`growMax`（螺旋外擴的上限半徑 px）、`spiral`（1＝每一團各自從圓心往外長，形成螺旋；0＝整環一起長）、`spiralLag`（相鄰兩團的出生間隔秒數，決定螺旋張多開）、`orbGrowTo`／`orbGrowSec`（環繞體體積在幾秒內長到幾倍）。發送端 `js/skills2.js sgOrbitEmitVfx`，繪製端 `js/battle-renderer.js spawnFireHunt`；缺少欄位的舊事件退化成 0／1＝改造前的畫法，指令表未變動（仍 93 條）。<br>理由：超神【無限星環】的螺旋與【烈陽星環】的體積成長**就是模擬層接觸判定用的幾何**（AI_RULES 8.3），只寫在顯示層會讓「畫面看到的火狩」與「實際打得到的範圍」對不起來——這正是這類環繞技能最難查的一種回報。 |
| 23 | 2026-08-19 | **超神進化（技能第 8 格）**：新增指令 `skill2.ultPick`（`fn: skills2UltPick`，js/skills2.js；args `{group, opt}`，opt 限 0~2），92 → **93**；既有四條 `skill2.*` 的 tier 上限由 0~6 放寬到 0~**7**——索引 7 是「超神進化」那一格（`SG_ULT_SLOT`），由 Worker 端各指令以 `sgIsUltSlot` 分流，沒開放超神進化的群組傳 7 會被回「未知階數」。`skills` 面板快照的 `skills2` 新增 `ult` 欄位＝`{群組id: {pick, lv}}`（只送**存檔上的選擇**，解鎖條件由 UI 端以共載的 `sgUltUnlockedBy` 重算，理由同 `progress` 欄位）。<br>資料形狀刻意**不進 tiers**：前 7 階是「循序解鎖、同時生效、各自升級」，超神進化是「三選一、只有選中的生效」，兩種語意混在同一個陣列會讓等級正規化、存檔夾限與參數表校驗全部長出例外分支。定義放在群組層的 `SKILLS2[gid].ult`（仍在同一張 Skills2 表，階數 8/9/10 ＝選項 1/2/3），存檔放 `G.player.skills2.ult`，因此 `SG_TIER_COUNT` 維持 7、既有 7 元素等級陣列的所有讀寫完全不動。 |
| 22 | 2026-08-17 | **火狩 VFX 速度同步**：環形 `area` 新增可選 `spinRate`（弧度／秒），由 `js/skills2.js` 傳遞模擬層實際角速度，`js/battle-renderer.js` 依此繪製；缺少欄位的舊事件仍以 `spin` 方向退回預設速度。<br>理由：先前模擬層已將火狩降速至 0.455 圈／秒，但事件只傳方向，Canvas 固定每秒 1 圈，導致玩家看到的旋轉速度沒有變。 |
| 21 | 2026-08-16 | **新版技能一鍵滿級與重置**：新增指令 `skill2.max`／`skill2.delete`，90 → **92**。 |
| 20 | 2026-08-15 | **技能視覺事件低延遲傳遞**：新增 Worker → 主執行緒 `visual` 訊息。技能施放飄字與重要 `vfx` 事件由 `shim` 在同一模擬步驟內先合併，再由 Worker 一次送出；一般日誌、掉落、資源與面板事件仍隨 `tick` 合批。<br>理由：技能 CD／ready queue 已在 Worker 內獨立運作，但原本視覺事件要等 5Hz 的一般 tick，造成最多約 0.2 秒的畫面延遲；新增專用通道只降低顯示延遲，不改變遊戲時間、傷害或技能施放規則。 |
| 19 | 2026-08-13 | **新版主動技能系統（技能改造第一批）**：新增指令 `skill2.learn` / `skill2.downgrade`（`fn: skills2Learn / skills2Downgrade`，js/skills2.js；args `{group, tier}`，tier 限 0~6），88 → **90**。`skills` 面板快照新增 `skills2` 欄位＝`{ tierMax, levels: {群組id: [各階等級]} }`。<br>6 群組 × 7 階；同群組在前端顯示為同一個技能。定義表 `SKILLS2` 在共載檔 `js/skills2.js`（唯一來源 `config/Excel/Skills2.xlsx` ↔ `config/CSV/Skills2.csv`，經 config_tables.cjs 回寫），所以名稱、各階說明模板、費用公式**不進協議**——兩端讀同一張表，面板只投影會變動的各階等級。裝載沿用 `skill.equipLoadout` / `skill.unequipLoadout`（id 帶 `'sg:'` 前綴，比照 `'potential:'` 的並行前例），施放沿用 pickAndCastSkill 的統一迴圈與冷卻表（`pEnt.skillCds['sg:<群組id>']`）。舊技能系統完全不動——與新系統並行供調教，之後另案刪除。 |
| 18 | 2026-08-05 | **主線任務系統**：`PANEL_KEYS` 新增 `task`（任務總覽投影，僅回傳每筆任務的 `{idx, prog, claimed, current, ready}` 動態欄位）；`TICK_VIEW_KEYS` 新增 `taskIdx` / `taskProg` / `taskReady`（戰鬥區上方任務快捷列的三個純量）；新增指令 `task.claim`（`fn: taskClaim`，js/tasks.js），87 → **88**。<br>任務定義表 `TASKS` 在共載檔 `js/data.js`（唯一來源 `config/CSV/Task.csv`，經套用參數.bat 回寫），所以名稱、目標數量、獎勵文字**不進協議**——兩端讀同一張表，tick 只送會變動的三個純量，面板只送進度與領取狀態。任務進度邏輯與領獎（js/tasks.js）只在 Worker 端載入；主執行緒不載 tasks.js，比照 factory / newforge。<br>累計型進度（強化/附魔）重用 `G.factory.stats` 既有統計；洗煉與寶石合成兩個新計數 `rerolled` / `gemComposed` 加進同一個 stats 物件，由 item.js 對應成功點遞增——不另設第二套統計家。 |
| 17 | 2026-08-04 | **戰鬥特效酷炫化**：`vfx` 事件新增四個**可選**欄位——`elem`（元素鍵，顯示層據此挑元素化畫法與受擊特效）、`cat`（技能分類，另有 `basic`＝普攻、`enemy`＝敵方動作）、`variant`（特效變體字串；顯示層不認得就退回原型預設畫法，所以加變體不用動協議）、`delayMs`（整則特效的基礎延遲，追加劍氣／天罰用）。`fxKind` 新增 `curse`（敵身詛咒）、`chain`（連鎖雷鏈，`targets` 順序即彈跳路徑）、`impact`（純受擊反饋）。<br>發送端擴充：普攻與天罰改由 `combat.js` 直接組 `vfx` 事件（劍氣投射＋神雷），普攻浮字開始帶 `delayMs`（與劍氣飛行同一個數，比照技能的 travelMs 同步規則）；雷霆過載與連鎖餘波由 `potential.js` 送 `chain` 事件。<br>理由：舊版七原型只有「顏色」一個維度，火球和暗影箭除了色碼沒有差別，普攻更是完全沒有畫面。畫法仍全部在主執行緒 `js/vfx.js`——模擬層只多描述「是什麼屬性、哪種變體」，不碰任何 DOM 字眼。<br>指令表未變動（仍 87 條） |
| 16 | 2026-08-04 | **熔爐零件升級**：新增 `newforge.upgradePart`，由 Worker 執行零件升級與金幣扣除；指令表 86 → 87 條。 |
| 15 | 2026-08-02 | **詞條規則外送**：`equip` 面板新增 `affixRules`＝`{詞條鍵: {slots, minR}}`，取自 `AFFIX_POOL`，是靜態遊戲規則。<br>加它的理由：任何「想洗出某條詞條」的一方原本都得自己抄一份可用部位清單，抄錯不會有徵兆。實測踩過——AI 策略手寫的清單裡放了 `weapon`（命中率根本不能出現在武器上）與 `bracers`（遊戲的鍵是 `wrist`），375 次洗煉一條都沒洗出來，而且沒有任何錯誤訊息。規則的唯一來源是 `AFFIX_POOL`，讀它就不會有第二份會過期的副本。<br>指令表未變動（仍 86 條）<br>2026-10-05 追加**可選**欄位 `gateLevel`＝裝備等級 ≤ 此值時這條詞條洗不出來（`AFFIX_LEVEL_GATES`，0＝無門檻）；舊讀取端不認得就忽略，協議版本不動 |
| 14 | 2026-08-01 | **真人軌跡重播**：`TICK_VIEW_KEYS` 新增 `simT`（模擬時鐘，`js/worker/sim.worker.js` 的 `SIM_T`）。與既有 `gt` 的唯一差別是戰鬥暫停時 `gt` 停住、`simT` 照走。<br>加這個欄位的理由是既有的 `gt` 當不了對齊軸：暫停期間 `simStep` 仍在跑 `factoryTick`/`newForgeTick`/`forgeTick`，狀態有在動而 `gt` 沒記錄到，於是重播與交叉驗證在暫停那一段整批錯開（實測：暫停在 `gt=51.8`，`verify_trace` 到 `gt=55.2` 才 FAIL，分岔點看起來像別的原因）。<br>同時修正 `requestPersist`：決定論測試模式（`?seed=N`）下不再執行**非自願**的落地（`auto`/`folder`/`shutdown`），`manual`/`manualFolder`/`restart` 照常。先前 `onVisibility` 的 `SHUTDOWN` 沒有被擋，測試模式切一次分頁就會用種子化亂數跑出來的狀態蓋掉玩家的 `auto_current`——與 `installTestSeed` 檔頭宣稱的「不落地存檔」不符。<br>指令表未變動（仍 86 條） |
| 13 | 2026-07-30 | **技能融合系統改造**：`TICK_VIEW_KEYS` 新增 `magicScroll`（魔法卷軸，融合材料）；`skills` 面板快照新增 `mastery`（技能熟練度 `{level, xp, xpMax, maxLevel}`）、`scrolls`（卷軸持有量）、`fusionCosts`（每素材金幣/卷軸費用），`points/budget` 改為熟練度制即時計算（`availableSkillPoints()`/`totalSkillPoints()`，不再讀已移除的 `skillPointBudget` 欄位）。融合記錄改 `{components, seed}` 種子重算制——記錄仍原樣隨面板傳主執行緒，兩端共用 `buildFusionRuntimeDef` 重建，故無新訊息型別；指令表未變動（仍 86 條） |
| 10 | 2026-07-29 | 事件新增 `vfx`：技能／增益特效。`{ fxKind, glyph, color, targets, cells, dur, count }`，隨 tick 合批，與 `float` 走同一條路。<br>新版戰鬥規格要求「所有技能或 buff 都要有簡易特效」。特效必須由**模擬層決定何時發生**——只有那一側知道技能真的施放了、打到誰、範圍蓋住哪幾格；但特效**怎麼畫**完全屬於主執行緒，所以事件只描述語意（原型／顏色／目標／格子），一個 DOM 字眼都不帶。<br>`targets` 沿用 `float` 的圖層 id 定址（`mv-float-N`／`tb-float`），理由與 `float` 相同：structured clone 過來的實體複本永遠比不出識別。<br>`cells` 是棋盤格座標，給領域與天降類特效定位；非區域類為 `null`。<br>指令表未變動 |
| 9 | 2026-07-28 | **背景休眠機制移除**：分頁在背景＝仍在線上掛機，只有整個遊戲被關掉才算離線（使用者定案的遊戲規則）。`visibility` 移除 `pip` 欄位；指令表未變動（仍 86 條）。<br>舊版隱藏逾 60 秒就停止推進、回前景改用離線收益補。問題有三：①離線收益是**另一套固定費率模型**（每 20 秒殺一隻 `best−10` 的菁英怪，與玩家實際 DPS 及所在關卡無關），拿它替代即時模擬等於在背景換一套玩法；②休眠門檻用 `_hiddenAt` 起算、離線結算的 60 秒下限卻用 `savedAt` 起算，兩個基準不同，背景約 60～120 秒這段兩邊都不給，收益是 0；③與掛機遊戲的直覺相反。<br>`pip` 一併移除：它存在的唯一理由是「PiP 觀戰中要豁免休眠」，休眠沒了就沒有接收端，留著就是死欄位。PiP 功能本身不受影響（狀態仍在 `ui.js` 的 `MINI`）。<br>降頻補償改為「欠帳 + CPU 預算分次補完」，見第 6 節 |
| 8 | 2026-07-28 | 新增指令 `app.handoff`：把進度落地成 `shutdown` 並停止模擬迴圈。指令表 85 → **86**。<br>多分頁互斥（`js/tablock.js`）用。Worker 是「模擬與存檔的唯一權威」，但那個唯一只在單一分頁內成立——開兩個分頁就是兩顆 Worker 各自每 15 秒把整份狀態寫進同一個 `auto_current`，後寫的整份蓋掉先寫的。實測兩個分頁跑 50 秒後分別是 Lv.3／第 1 關與 Lv.4／第 7 關。<br>交接時必須**先落地、後放手**：接管方是拿到鎖之後才讀存檔的，順序反了就是 e85ff42 那個競態的重演（舊資料在新分頁讀完之後才寫進去）。主執行緒自己是落地端，所以由 `WorkerBridge.handoff()` 等 `persist` 寫入回報完成才釋出鎖。<br>停迴圈不是效能考量，是保險：只要落地與 reload 之間任何一步出錯，一顆不再持有鎖卻還在存檔的 Worker 就是這套鎖要防的問題本身。<br>沒有新增訊息型別；`4a10998` 那個 v8（battle 面板補 stats）已於 `dbc54d1` revert，版號在此重新使用 |
| 7 | 2026-07-28 | `visibility` 新增 `pip`：迷你監控視窗（PiP）開著時豁免背景休眠，也不落地 `shutdown`。<br>P5 把主執行緒的模擬迴圈整個移除時，`main.js` 的 `miniMonitorActive()` 一併消失，這條語意就斷了——玩家開 PiP 正是為了邊做別的事邊看戰鬥，分頁雖然隱藏但畫面確實在被觀看。<br>PiP 狀態在 `ui.js` 的 `MINI`，Worker 看不到，由 Bridge 隨 `visibility` 轉發；PiP 只能在分頁可見時開啟，所以後續的 `visibilitychange` 必然帶對狀態。Bridge 另在 watchdog 輪詢變化補送，但隱藏分頁的計時器會被瀏覽器降頻，那條路徑只當保險。<br>指令表未變動（仍 85 條） |
| 6 | 2026-07-27 | `boot` 新增 `safeMode`：為 `true` 時跳過離線結算。<br>搭配 Bridge 的失效自動重啟（連續 3 次為上限）。離線結算是開機流程裡最會爆的一段——要讀存檔時間戳、重跑一段模擬、再結算獎勵，任何一環碰到異常資料都會拋錯，而拋錯就等於開不了機。安全模式讓玩家至少進得去、匯得出存檔。<br>指令表未變動（仍 85 條） |
| 1 | 2026-07-27 | 初版凍結：6 種入向訊息、8 種出向訊息、11 個面板鍵、67 條指令 |
| 2 | 2026-07-27 | P2 存檔搬遷：新增 `load` 訊息與 `restart` 落地種類；`persist` payload 加 `meta`；`boot` 加 `maxRunId`；`save.*` 三條改為 `fn:null` 並由 Worker 端實作（原宣告會呼叫碰 I/O 的函式，與設計衝突） |
| 5.1 | 2026-07-27 | 補齊 P3 剩餘三個面板所需的投影：`header` 加 `viewStats`／`dps`／`settings`／`autoEquip`／`equipView`／`equipActive`；`equip` 加 `settings`／`stats`／`viewStats`；`inv` 加 `settings`／`equipment`／`viewEquipment` 與 `params.full`（dev 關鍵字搜尋用）。<br>寶石商店的首次鋪貨與 8 小時定時重置移入 Worker tick——原本由 UI 呼叫 `rollGemShop`／`shopHourlyReset`（兩者都在 `INTERNAL_ONLY` 名單），等於「有沒有打開寶石頁」決定商店會不會刷新 |
| 5 | 2026-07-27 | P4 背包裁切：`panel` 訊息新增 `params`；`inv` 改為欄位投影 + `detailIds` 按需索取明細。實測後期存檔 305 KB → 133 KB（少 56%），主執行緒分派 3.2 ms → 2.5 ms。趁 Codex 尚未轉換背包頁時定案，避免他們照舊結構寫完再改一次 |
| 4 | 2026-07-27 | 收斂 Codex `UI_STATE_INVENTORY.md` 盤點的 10 項缺口。<br>新增 `gem.composeAll`、`gem.dismantleAll`（現行 UI 是最多 2500／999 次的同步迴圈，逐次跨執行緒不可行）、`tower.confirmResult`（含連挑續場，語意大於 `finish`）、`stats.reset`（`RUN_STATS`／`LOOT_STATS` 都在 Worker 內）。<br>`tower.start` 改 `fn:null`：手動挑戰同時代表取消等待中的連挑，兩步必須同一原子操作。<br>四項「渲染函式在改狀態」改為搬回 Worker 而非開指令：資源顯示旗標、鑲孔補齊、神鑄開放公告已完成；**護盾正規化經查證不需要搬**——模擬層的 `refreshShieldMaxAfterGain` 已在每一條護盾寫入路徑維護該欄位，`ui.js` 的 `playerShieldMax` 是冗餘，其「版本號遷移」分支永遠不會執行（戰鬥實體是純執行期物件，存檔不含實體）。改為請 Codex 縮成純讀取。<br>`item.toSynth` 不新增：功能被 `SYNTHESIS_ENABLED = false` 關閉。<br>指令總數 81 → **85** |
| 3.1 | 2026-07-27 | 新增 `PERSIST_KINDS.MANUAL_FOLDER`。P2 把 `manualSave` 與 `createManualSaveToFolderV2` 併成同一條資料夾路徑，導致未連接資料夾時「一鍵分解前的保護存檔」靜靜失敗——多數玩家沒接資料夾，那份保護存檔等於不存在。現在 `save.manual` 寫瀏覽器存檔記錄（空間不足才退回資料夾），`save.toFolder` 沒接資料夾就明確失敗 |
| 3 | 2026-07-27 | P3 前置：收斂 Codex 審查提出的指令形狀缺口，逐條比對過實際函式簽章後修正。<br>①**物件識別**：一般寶石改傳 `type`+`level`（沒有 id）、融合寶石用 `fusedId`、熔爐 id 改 `int`、零件改 `partKey`。<br>②**簽章對齊**：`rerollSingleAffix` 改 `affixKey`、`forgePlaceItem` 不解析成物件、`forgePlaceGem` 改 `type`+`level`、`forgeToggleDust` 補 `index`、`convertGems` 改 `slots`+`targetType`、`fuseGemsV2` 改 `ref` 結構。<br>③**補 14 條遺漏指令**（見上）。<br>④**解析改逐指令白名單** `resolve`，同 id 歧義一律拒絕。<br>⑤**參數約束** `limit`（enum/min/max）與**拒絕多餘參數**。<br>⑥ `item.equip`/`unequip`/`salvage` 改為 `fn:null` 原子操作（只呼叫既有函式會複製出第二件物品）。<br>⑦ 補齊 `dirty` metadata（分解鑲寶石裝備會髒 `header`/`gems` 等） |

---

## 9. 關鍵設計決策（不得擅自變更）

由 `docs/WORKER_MIGRATION_PLAN.md` 移入。那份是遷移期的暫時文件，P5 完成後已刪除，
但這幾條是長期約束，改動前請先確認理由仍然成立。

1. **不使用 SharedArrayBuffer。** SAB 需要 COOP/COEP 跨源隔離標頭，而 `.claude/serve.ps1`
   是簡易靜態伺服器、部署環境亦未必可設。一律使用 `postMessage` structured clone。
2. **模擬層維持傳統全域腳本寫法。** 禁止把模擬層改為 ESM 或 `export`——一旦改成 ESM，
   既有測試會全數失效，而那些測試正是模擬層行為的唯一保障。此為硬規則。
3. **存檔 I/O 留在主執行緒。** Worker 沒有 `localStorage`，`showDirectoryPicker` 也只有
   主執行緒可用。Worker 負責 `newGameState` / `migrateSave` / `applyOfflineProgress` /
   序列化；主執行緒負責實際讀寫 localStorage、IndexedDB、存檔資料夾。
   **存檔格式不得改變**，必須向後相容既有存檔。
4. **日誌與掉落統計事件化。** Worker 內的 `blog` / `flog` / `window.recordLoot*` 推入事件佇列，
   隨 tick 合批回主執行緒渲染。技能施放飄字與重要 VFX 可走 `visual` 專用訊息，
   但同一個模擬步驟仍必須合併，禁止每則事件一次 `postMessage`。
5. **Snapshot 分層，禁止每 200 ms 傳送整份 `G`。** 詳見第 3 節。
6. **背景＝在線掛機，關掉遊戲才算離線。**（v9 改，取代原本的「保留背景休眠語意」）
   隱藏分頁維持即時模擬，`applyOfflineProgress` 在載入存檔時執行。瀏覽器對背景計時器
   的降頻用「欠帳 + CPU 預算分次補完」吸收，時間不得截斷丟棄（見第 6 節）。
   這條是遊戲規則，不是效能取捨——要改請先問使用者。
7. **同一時間只有一個分頁能跑模擬。**（v8）「Worker 是唯一權威」只在單一分頁內成立，
   跨分頁得靠 `navigator.locks` 的具名獨佔鎖（`js/tablock.js`）補上。拿不到鎖的分頁
   **完全不初始化**——不建 Worker、不 `initUI`、不讀存檔，只顯示可接管的遮罩。
   如此「取得控制權的分頁」永遠是剛載入、還沒跑過任何東西的頁面，不必處理半初始化狀態。
   不用 `localStorage` 自製鎖：那必須配過期時間，而過期時間一旦短於分頁被瀏覽器凍結的
   時間就會誤放行；Web Locks 則在分頁當掉或被丟棄時由瀏覽器自動釋出。
   `BroadcastChannel` 只負責通知讓位，不參與判定——它沒有互斥語意。

---

## 10. 效能基準（改動前後請以同口徑複測）

量測方式：`?measure=1` 取訊息規模與分派耗時；`PerformanceObserver` 的 `longtask`
取主執行緒卡頓。fixture 為 `docs/fixtures/save_lategame.json`（背包 800 件、等級 9999）。

⚠️ 兩份 fixture 大小不同（317 KB → 665 KB），`persist` 的數字不可跨期對照，`panel` 與 `tick` 可比。

| 指標 | 遷移期最差 | 目前（P5 完成） |
|---|---|---|
| `panel` 最大 payload | 312,824 bytes | **143,974 bytes**（背包欄位投影，−54%） |
| `panel` 主執行緒分派 | 3.2 ms | **0.7 ms** |
| `persist` 主執行緒佔用 | 5.85 ms | **1.325 ms**（自動存檔改走 `requestIdleCallback`） |
| 切到裝備頁的 longtask | 66～88 ms，每次必現 | **0**（背包格位虛擬捲動） |
| 穩態 20 秒 longtask | — | **0 次**（>50 ms） |
| 800 件背包捲動 | — | **60.78 FPS**，平均畫格 16.45 ms |
| 開機至可操作 | — | **1,288 ms**（P5 前無同口徑基準） |

兩個踩過的坑，日後最佳化時值得先想起來：

1. **`persist` 不要改用 transferable ArrayBuffer。** 拆解 5.9 ms 後發現組成是
   `new Blob` 2.5 ms + `idbSetAutoV2` 同步部分 2.7 ms + 反序列化約 3 ms。
   ArrayBuffer 只省得到最後一項，而且要把 bytes 還原成字串才能餵給既有儲存函式，
   光 TextDecoder 就要 3 ms 以上，等於白做。真正有效的是「自動存檔沒有時效性，
   不必卡在畫格中間」。
2. **`renderInventory` 的成本不在篩選，在強制同步版面計算。** 分段量測 4.36 ms 的組成：
   寫完 `innerHTML` 立刻碰 `scrollTop` 就佔約 2.3 ms（單獨寫 `innerHTML` 只要 0.51 ms）。
   而且那次 `scrollTop` 還原是多餘的——spacer 讓總高度前後一致，不還原也精確保持原位。

### 測試基準線的統計方式

`npm test` 在遷移開工前就有既有失敗（與遷移無關的斷言過時、CSV 與測試不同步等）。
驗收標準是**不得新增失敗**，不是全綠。

⚠️ node test runner 會在結尾的「failing tests:」摘要區把每筆失敗再列一次，
用 `grep -c '^✖'` 會得到兩倍數字。一律以結尾的 `ℹ fail N` 為準：

```bash
npm test 2>&1 | grep -E "^ℹ (tests|pass|fail)"
```

## v30：水流彈拋物線高度

VFX 事件新增可選 `arcM`，為大於零的有限數，單位米，表示弧線相對起終點連線的最高高度。Worker shim 必須保留此欄位；省略時沿用接收端既有退化行為。水流彈的本體朝向依該曲線切線計算，上升朝上、下降朝下。

### v32：飛刀逐段飛行與到達命中

飛刀起飛事件 hit=false，不提前排受擊；到達才送 impact。area.knifeFlight=true 時，sourceX/sourceY 是不受起點死亡影響的發射座標，x/y 是目標初始座標備援；controlX/controlY 是二次貝茲控制點（null 表示直線）。目標存活時追蹤位置，死亡／離場後依v84立即重鎖並替換同knifeId的路徑，無候選則送knifeStop。area.knifeImpact=true 表示 x/y 為實際命中位置，即使擊殺目標亦可播放。travelMs 為每段權威時長；舊事件缺少旗標時維持原行為。v31 的 cleave-ring 圓心／半徑與擴張時長語意維持不變。

### v33：無限追魂刃生命週期

`vfx.area` 新增 `soulId`（每次施放唯一）、`soulMode`（flight/orbit/stop）、`soulLife`（本段剩餘期限）、`soulReturn`、`orbitR`、`orbitAngle`、`orbitSpin`。同身份的飛行與環繞互相替換；Worker 控制 10 秒期限與命中，主執行緒只呈現位置與待機，避免殘影、多刀與提前命中。

### v34：裝配被動的面板結算值

header／equip 的 stats 與 viewStats 新增 passivePanel：hpRegen、mpRegen 為實際每秒回復；lifesteal、manaSteal 為套用汲取倍率的百分比；hpDrainBase／mpDrainBase 是未乘回復技能倍率的汲取基準，hpDrain／mpDrain 為每次實際汲取量；elemPct 為常駐技能的獨立元素增傷乘區；damageRed 為常駐技能減傷百分比。原 stats 基礎值保持不變，投影不回流到戰鬥或存檔。主執行緒不讀 G 計算加成；舊快照缺欄時顯示基礎值。技能裝卸髒區新增 header／equip，使裝卸立即更新屬性。

### v41：吸血／吸魔改定值

passivePanel 移除 hpDrainBase、mpDrainBase、hpDrain、mpDrain（它們是以每秒回復換算的汲取基準與每次汲取量，吸血／吸魔不再與回復關聯，這四個欄位失去意義）；lifesteal、manaSteal 改為套用汲取倍率後「每次對敵人造成傷害時回復的定值」，不再是百分比。其餘欄位不變。主執行緒讀欄位一律帶 fallback，舊快照缺欄時退回基礎值；缺欄不會報錯，但協議版本不符時 bridge 會拒絕連線，因此新舊主執行緒／Worker 不會混用。
