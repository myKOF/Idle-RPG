# 《神力之巔》序章第三部終章（01:09.5 – 01:54.4）— 電影級復刻分鏡製作手冊

> [!IMPORTANT]
> **給 Gemini 的執行指示**：
> 本文件為《神力之巔》序章 **第三部終章（對應原片 Shot 04 撐地起身舉劍 ＋ Shot 05 荒漠孤身迎戰終章，合成全長 34.000 秒 / 1920×1080、30 fps、1020 幀）** 的電影級復刻分鏡規格，銜接第二部結尾胸口希望金光爆發之後，一路推進至全片淡黑收尾。
> 請依照下方 **Clip 09 ～ Clip 12** 各自指定的「原片構圖基準圖」、「電影風格基準圖」與對應的 **生成指令**，依序生成 4 段 16:9 AAA 寫實暗黑奇幻 3D CGI 電影影片。
> - 每一段皆為 **單一連續一鏡到底（single continuous unbroken shot）**，**禁止任何剪接轉場、文字、字幕或黑邊**。
> - 每段皆嚴格遵守人體與裝甲結構（**絕不多生手腳或手指**、鎧甲碎布隨風自然飄動但不讓金屬四肢變形），並以「圖 1」鎖定構圖、「圖 2」升級為 AAA 3D CG 電影畫質。

---

## 總覽：第三部終章精確時間軸卡點表（34.0 秒 / 30 fps）

| 段落代號 | 對應原片區段與旁白 | 目標長度 | 核心節拍點 | 檔名（合成輸入用） |
|---|---|---|---|---|
| **Clip 09 (Shot 4A)** | Shot 4 開場（`01:11`「凝聚最後的力量」） | 8.00s（+0.5s 疊化） | 右手鎧甲重重撐入黃沙、五指抓地、細沙滑落、遠處長劍半埋沙中，金色光粒自指縫升起 | `clip_09_shot4a.mp4` |
| **Clip 10 (Shot 4B)** | Shot 4 中段（`01:21`「為了守護最後的淨土」） | 8.00s（+0.5s 疊化） | 單膝半跪於荒漠、左手按胸、右手撐地蓄力，破爛白披風在狂風中獵獵翻飛，身體微微抬起準備起身 | `clip_10_shot4b.mp4` |
| **Clip 11 (Shot 4C)** | Shot 4 尾段（`01:28.5`「再次舉起手中之劍」） | 8.00s（+0.5s 疊化） | 側身站起緊握長劍、黃沙自劍刃傾瀉而下，白色光粒環繞周身升騰、披風狂舞 | `clip_11_shot4c.mp4` |
| **Clip 12 (Shot 5)** | Shot 5 終章（`01:35`「哪怕孤身一人」） | 10.00s（含尾段 3s 淡黑） | 大天使長背影孤身邁步迎向遠方巨型古石拱門與湧現的地面／飛行魔軍，**右手長劍迸發耀眼純白星芒光束** | `clip_12_shot5.mp4` |

> [!TIP]
> **參考圖檔案位置（已納入 Git 追蹤）**：
> 所有 8 張參考圖皆位於 `opening_animation/cinematic_part3_pack/refs/`。傳給 Gemini 時請**另開全新對話**並**逐段生成**，每次只夾帶該段落指定的 **2 張 PNG**（首段一併附本 `.md` 檔）。

---

## Clip 09｜第四鏡之一：右手鎧甲撐地特寫（`00:00.0 – 00:08.0`）

- **參考圖 1（原片構圖基準）**：`orig_09_74s00.png`（`opening_animation/cinematic_part3_pack/refs/orig_09_74s00.png`）
- **參考圖 2（電影風格基準）**：`ref_hand_sand.png`（`opening_animation/cinematic_part3_pack/refs/ref_hand_sand.png`）
- **目標運鏡**：低角度微距特寫，鎧甲右手五指用力扣進荒漠黃沙，細沙從指節滑落、微弱金白光粒自地面升騰，左後方景深散景中可見半埋於沙中的長劍，鏡頭極緩慢微推並伴隨蓄力時的細微震顫。

| 參考圖 1：原片構圖基準 (`orig_09_74s00.png`) | 參考圖 2：電影風格基準 (`ref_hand_sand.png`) |
|---|---|
| ![Clip 09 原片構圖基準](./cinematic_part3_pack/refs/orig_09_74s00.png) | ![Clip 09 電影風格基準](./cinematic_part3_pack/refs/ref_hand_sand.png) |

### 給 Gemini 的生成指令（Clip 09 — 請直接依此段 Prompt 生成）
```text
Create an ultra-realistic AAA dark fantasy 3D CGI cinematic 16:9 video in a single continuous unbroken extreme close-up shot (no scene cuts, no text, no subtitles, no black letterbox bars). Use orig_09_74s00.png (first image) as the exact close-up composition, and transform it completely into the photorealistic 3D CGI film quality, weathered metallic scratches, fine sand physics, and dramatic dusk lighting of ref_hand_sand.png (second reference image).

STRICT ANATOMY LOCK: Strictly ONE armored right hand with exactly FIVE fingers pressing into the sand (no extra fingers, no extra limbs).

[0-4s] Extreme low-angle close-up on the weathered silver-and-gold gothic armored right gauntlet pressing heavily into fine golden-brown desert sand, tattered ivory cloth fluttering off the wrist in the desert wind. In the softly blurred left background, the ornate longsword lies half-buried in the sand.
[4-8s] The armored fingers slowly tighten and dig deeper into the sand with tremendous resolve, displacing fine sand grains as subtle luminous golden-white energy motes begin to drift gently upward around the gauntlet and forearm. The camera slowly pushes in with a subtle cinematic micro-tremor of gathering strength.
```

---

## Clip 10｜第四鏡之二：單膝半跪撐地、伸手握柄起劍（`00:08.0 – 00:16.0`）`[v3 修正版：劍柄朝右手前＋1秒落沙]`

- **參考圖 1（原片構圖基準）**：`orig_10_82s50.png`（`opening_animation/cinematic_part3_pack/refs/orig_10_82s50.png`）
- **參考圖 2（電影風格基準）**：`ref_kneel.png`（`opening_animation/cinematic_part3_pack/refs/ref_kneel.png`）
- **v3 動作流程**：
  1. 人物單膝半跪、右手掌重重撐地（面朝右、固定側面機位，絕不轉向）。
  2. **長劍方向反過來**：劍柄與護手正好朝左位於人物右手正前方、劍尖指向右下方遠處。
  3. 右手向前伸出，自然握住劍柄。
  4. 緩慢將長劍從沙中拿起，殘沙自然滑落 **約 1 秒後完全結束**（之後劍刃保持潔淨，不再持續冒沙）。

| 參考圖 1：原片構圖基準 (`orig_10_82s50.png`) | 參考圖 2：電影風格基準 (`ref_kneel.png`) |
|---|---|
| ![Clip 10 原片構圖基準](./cinematic_part3_pack/refs/orig_10_82s50.png) | ![Clip 10 電影風格基準](./cinematic_part3_pack/refs/ref_kneel.png) |

### 給 Gemini 的生成指令（Clip 10 v3 — 請另開全新對話，附上述 2 張圖並貼上）
```text
Create an ultra-realistic AAA dark fantasy 3D CGI cinematic 16:9 video in a single continuous unbroken medium shot (no scene cuts, no text, no subtitles, no black letterbox bars). Use orig_10_82s50.png (first image) for the kneeling character pose and framing, and transform it completely into the photorealistic 3D CGI film quality, cracked ivory-silver metallic armor, billowing tattered cloth, and twilight desert lighting of ref_kneel.png (second reference image).

STRICT CAMERA, ORIENTATION & SWORD LAYOUT LOCK:
- Keep the exact same side-profile camera angle and body orientation facing right throughout the entire clip. DO NOT turn or flip the character's facing direction, and DO NOT orbit the camera. Only a very slow, gentle straight push-in is allowed.
- REVERSED SWORD ORIENTATION: Strictly ONE ornate longsword lies on the desert sand directly in front of the archangel's right hand, with the SWORD HILT AND CROSSGUARD pointing LEFT directly in front of the right gauntlet (within easy reach) and the BLADE TIP pointing away to the lower-right. NO second sword anywhere.
- STRICT ANATOMY LOCK: Strictly TWO arms and TWO legs with natural human proportions (no extra hands or limbs).

[0-2.5s] The hooded archangel kneels on one knee facing right in the windswept desert sand, right armored palm pressing firmly into the sand for support, left armored hand resting on the cracked chestplate, torn ivory cloak whipping to the left in the desert wind. The single longsword rests on the sand right in front of the right hand with its hilt facing the hand.
[2.5-5.0s] Gathering resolve, the archangel lifts the right armored hand from the sand, reaches smoothly forward toward the hilt directly ahead, and wraps the five armored fingers firmly around the sword grip.
[5.0-8.0s] The archangel slowly lifts the longsword up off the desert floor. Loose sand clinging to the blade slides off naturally for ONLY about 1 second (5.0s-6.2s) and finishes falling completely—after 6.2s the blade is clean and dry with ZERO falling sand for the rest of the clip as subtle golden light motes drift upward in the wind.
```

---

## Clip 11｜第四鏡之三：人物站立持劍與史詩鏡頭環景（`00:16.0 – 00:24.0`）`[v3 修正版：站立環景＋無多手＋無落沙]`

- **參考圖 1（原片構圖基準）**：`orig_11_88s50.png`（`opening_animation/cinematic_part3_pack/refs/orig_11_88s50.png`）
- **參考圖 2（電影風格基準）**：`ref_rise_sword.png`（`opening_animation/cinematic_part3_pack/refs/ref_rise_sword.png`）
- **v3 修正重點**：
  1. **務必另開全新對話生成**（避免承接 Clip 10 半跪姿勢導致站立環景消失）。
  2. **人物已穩健站立持劍 ＋ 史詩慢速鏡頭環景（Orbit）**：雙腳穩立荒漠、右手握潔淨長劍斜指右下，鏡頭從前側面平滑環繞展現大氣荒漠全景、狂舞披風與升騰白金光粒，銜接終章背影。
  3. **零多手 ＋ 零落沙**：嚴格鎖定「總共兩條手臂：右手持劍、左手自然垂放左側身旁，**胸甲完全淨空無手**」，且劍刃已潔淨**全程絕不落沙**。

| 參考圖 1：原片構圖基準 (`orig_11_88s50.png`) | 參考圖 2：電影風格基準 (`ref_rise_sword.png`) |
|---|---|
| ![Clip 11 原片構圖基準](./cinematic_part3_pack/refs/orig_11_88s50.png) | ![Clip 11 電影風格基準](./cinematic_part3_pack/refs/ref_rise_sword.png) |

### 給 Gemini 的生成指令（Clip 11 v3 — 請務必另開全新對話，附上述 2 張圖並貼上）
```text
Create an ultra-realistic AAA dark fantasy 3D CGI cinematic 16:9 video in a single continuous unbroken heroic shot (no scene cuts, no text, no subtitles, no black letterbox bars). Use orig_11_88s50.png (first image) as the exact standing hero composition, and transform it completely into the photorealistic 3D CGI film quality, weathered silver-and-gold armor reflections, vast windswept desert vista, and epic twilight lighting of ref_rise_sword.png (second reference image).

STRICT ANATOMY & CLEAN BLADE LOCK:
- Strictly TWO arms total and TWO legs total. The right arm extends downward gripping ONE clean steel longsword angled toward the lower-right; the left arm hangs naturally down at the left side slightly away from the body—the chestplate is 100% BARE AND UNOBSTRUCTED with ZERO hands touching the chest and NO extra hand or third arm anywhere throughout the entire camera orbit.
- CLEAN SWORD: The sword blade is already completely clean and dry—ZERO sand falling or spawning from the blade at any point in this clip.

[0-4s] Heroic full-body shot of the hooded archangel standing tall and resolute on the windswept desert ridge, holding the clean ornate longsword in the right hand while fierce desert wind whips the tattered ivory cloak dramatically to the left. The camera begins a smooth, sweeping low-angle cinematic orbit around the standing hero, revealing the epic scale of the desert mountains and stormy purple-and-amber sky sweeping past in the background.
[4-8s] Continuing the steady, majestic 120-degree cinematic orbit smoothly around the standing archangel toward a dramatic three-quarter rear angle, luminous pure-white and pale-gold light particles awaken and swirl upward around the armor and blade as the tattered cloak billows heroically in the gale, building epic momentum into the final battle.
```

---

## Clip 12｜第五鏡終章：荒漠孤身迎戰古石拱門與聖劍白光（`00:24.0 – 00:34.0`）`[✅ 已驗收通過，無需重做]`

- **參考圖 1（原片構圖基準）**：`orig_12_105s00.png`（`opening_animation/cinematic_part3_pack/refs/orig_12_105s00.png`）
- **參考圖 2（電影風格基準）**：`ref_finale_arch.png`（`opening_animation/cinematic_part3_pack/refs/ref_finale_arch.png`）
- **修正重點**：解決原先 28s→29s 白光突然閃切跳變的問題——強制要求長劍從 `2.5s` 起由劍柄護手**如液態星光般連續、逐幀平滑流淌蔓延至劍尖（2.5s–6.5s）**，到 `6.5s–10s` 穩定綻放純白聖光與旋轉星芒，全程絕無任何瞬間跳切或亮度斷層。

| 參考圖 1：原片構圖基準 (`orig_12_105s00.png`) | 參考圖 2：電影風格基準 (`ref_finale_arch.png`) |
|---|---|
| ![Clip 12 原片構圖基準](./cinematic_part3_pack/refs/orig_12_105s00.png) | ![Clip 12 電影風格基準](./cinematic_part3_pack/refs/ref_finale_arch.png) |

### 給 Gemini 的生成指令（Clip 12 v2 — 請直接依此段 Prompt 生成）
```text
Create an ultra-realistic AAA dark fantasy 3D CGI cinematic 16:9 video in a single continuous unbroken epic finale shot (no scene cuts, no sudden lighting jumps, no text, no subtitles, no black letterbox bars). Use orig_12_105s00.png (first image) as the exact back-view composition facing the giant ruined stone archway, and transform it completely into the photorealistic 3D CGI film quality, dramatic golden volumetric god-rays, swirling desert wind, and epic dark fantasy atmosphere of ref_finale_arch.png (second reference image).

STRICT CONTINUITY LOCK: All lighting and sword-glow transitions MUST be completely smooth, gradual, and continuous frame-by-frame—strictly NO sudden flash-cut, NO abrupt pop-in of full blade glow, and NO visual discontinuity.

[0-2.5s] Epic back-view shot of the lone hooded archangel in battle-worn ivory-silver and gold-filigree gothic plate armor striding steadily forward across the windswept desert toward a colossal, ancient ruined gothic stone archway glowing against a blazing golden-amber stormy sky. The steel longsword in the right hand is completely unlit at first. The tattered ivory cloak whips fiercely to the left in the desert gale as dozens of dark horned ground demons march out from beneath the ruined archway and swarms of winged flying demons flap and circle across the sky above.
[2.5-6.5s] Starting smoothly at 2.5 seconds, a soft pure-white holy glow gently ignites at the sword hilt and crossguard, then flows gradually and continuously down the length of the steel blade toward the tip over four full seconds, steadily increasing in radiance without any sudden jump or flash-cut.
[6.5-10s] Now seamlessly and completely illuminated, the entire longsword radiates a steady, dazzling pure-white starlight aura with delicate luminous light rays and drifting white sparks against the blowing desert sand as the camera continues pushing forward steadily behind the lone hero walking unwaveringly toward the demon horde beneath the towering archway. Epic AAA cinematic finale lighting.
```

---

## 生成完後的「一鍵幀級精準合成」流程

1. 將 4 支生成完成的 MP4 放入 `opening_animation/cinematic_part3_pack/clips_input/`，並命名為：
   - `clip_09_shot4a.mp4`
   - `clip_10_shot4b.mp4`
   - `clip_11_shot4c.mp4`
   - `clip_12_shot5.mp4`
2. 執行 `node opening_animation/cinematic_part3_pack/assemble_part3.mjs`，即可自動對齊 **1920×1080、30 fps（34.000 秒 / 1020 幀）**，開頭由白金柔光淡入、全段平滑跨溶解、尾段 3 秒畫面與雙音軌同步淡出至全黑，輸出 `opening_animation/cinematic_part3_pack/output_part3_cinematic.mp4`。
3. 三部皆驗收完成後，即可一鍵將 **Part 1 + Part 2 + Part 3** 串接為完整電影級序章全片！
