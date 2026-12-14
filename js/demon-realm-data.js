'use strict';
/* Generated from config/Excel/demon_realm_effect.xlsx. */
var DEMON_REALM_DATA_VERSION = 'f289bbfa';
var DEMON_REALM_CONFIG = {
  "rules": {
    "waveIntervalSec": 10,
    "eliteGroupsPerWave": 4,
    "accelerateBelowEnemyCount": 6,
    "bossWaveInterval": 10,
    "bossesPerBossWave": 4,
    "waveCount": 30,
    "stageIncrementPerWave": 1,
    "enabled": true,
    "colorUnlocks": {
      "red": {
        "zone": "Icefield",
        "clearedStage": 150
      },
      "purple": {
        "zone": "mist_forest",
        "clearedStage": 200
      },
      "blackPurple": {
        "zone": "lava_mountain",
        "clearedStage": 250
      }
    },
    "portalCooldownSecRange": [
      8,
      12
    ],
    "challengeLimitSec": 360,
    "fieldDamageIntervalSec": 1,
    "spawnRadiusM": 60,
    "groupSpreadM": 3,
    "goldPerWaveMultiplier": 1,
    "xpPerWaveMultiplier": 1,
    "portalLocations": [
      [
        "human",
        28,
        35
      ],
      [
        "human",
        31,
        62
      ],
      [
        "human",
        62,
        75
      ],
      [
        "human",
        78,
        27
      ],
      [
        "human",
        77,
        57
      ],
      [
        "human",
        48,
        35
      ],
      [
        "human",
        23,
        72
      ],
      [
        "god",
        34,
        38
      ],
      [
        "god",
        41,
        56
      ],
      [
        "god",
        30,
        68
      ],
      [
        "god",
        83,
        24
      ],
      [
        "god",
        91,
        43
      ],
      [
        "god",
        66,
        42
      ],
      [
        "god",
        13,
        58
      ]
    ],
    "maxActivePortals": 5,
    "minimumWaveIntervalSec": 3,
    "enemyLoot": true,
    "portalLifetimeSec": 7200
  },
  "difficulties": {
    "red": {
      "name": "地獄兵團入侵",
      "stageOffset": -20,
      "effectCountMin": 0,
      "effectCountMax": 1,
      "weight": 60,
      "countWeights": [
        1,
        1
      ],
      "color": "#cd3436"
    },
    "purple": {
      "name": "地獄魔將入侵",
      "stageOffset": -8,
      "effectCountMin": 1,
      "effectCountMax": 2,
      "weight": 30,
      "countWeights": [
        1,
        1
      ],
      "color": "#9349ea"
    },
    "blackPurple": {
      "name": "深淵魔王軍入侵",
      "stageOffset": 1,
      "effectCountMin": 1,
      "effectCountMax": 3,
      "weight": 10,
      "countWeights": [
        1,
        1,
        1
      ],
      "color": "#422054"
    }
  },
  "effects": {
    "field-01": {
      "id": "field-01",
      "name": "大地崩壞",
      "description": "每秒受到最大生命值 20% 的地屬性傷害。",
      "params": {
        "elements": [
          "earth"
        ],
        "hpPct": 20
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "field-02": {
      "id": "field-02",
      "name": "極寒領域",
      "description": "每秒受到最大生命值 20% 的水屬性傷害。",
      "params": {
        "elements": [
          "water"
        ],
        "hpPct": 20
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "field-03": {
      "id": "field-03",
      "name": "煉獄焚身",
      "description": "每秒受到最大生命值 20% 的火屬性傷害。",
      "params": {
        "elements": [
          "fire"
        ],
        "hpPct": 20
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "field-04": {
      "id": "field-04",
      "name": "無盡風蝕",
      "description": "每秒受到最大生命值 20% 的風屬性傷害。",
      "params": {
        "elements": [
          "wind"
        ],
        "hpPct": 20
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "field-05": {
      "id": "field-05",
      "name": "雷霆禁域",
      "description": "每秒受到最大生命值 20% 的雷屬性傷害。",
      "params": {
        "elements": [
          "lightning"
        ],
        "hpPct": 20
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "field-06": {
      "id": "field-06",
      "name": "劇毒瘴氣",
      "description": "每秒受到最大生命值 20% 的毒屬性傷害。",
      "params": {
        "elements": [
          "poison"
        ],
        "hpPct": 20
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "field-07": {
      "id": "field-07",
      "name": "黑暗侵蝕",
      "description": "每秒受到最大生命值 20% 的闇屬性傷害。",
      "params": {
        "elements": [
          "dark"
        ],
        "hpPct": 20
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "field-08": {
      "id": "field-08",
      "name": "神聖審判",
      "description": "每秒受到最大生命值 20% 的聖屬性傷害。",
      "params": {
        "elements": [
          "holy"
        ],
        "hpPct": 20
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "field-09": {
      "id": "field-09",
      "name": "冰火煉獄",
      "description": "每秒分別受到最大生命值 15% 的水、火屬性傷害。",
      "params": {
        "elements": [
          "water",
          "fire"
        ],
        "hpPct": 15
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "field-10": {
      "id": "field-10",
      "name": "風雷交加",
      "description": "每秒分別受到最大生命值 15% 的風、雷屬性傷害。",
      "params": {
        "elements": [
          "wind",
          "lightning"
        ],
        "hpPct": 15
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "field-11": {
      "id": "field-11",
      "name": "腐化大地",
      "description": "每秒分別受到最大生命值 15% 的地、毒屬性傷害。",
      "params": {
        "elements": [
          "earth",
          "poison"
        ],
        "hpPct": 15
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "field-12": {
      "id": "field-12",
      "name": "光闇湮滅",
      "description": "每秒分別受到最大生命值 15% 的聖、闇屬性傷害。",
      "params": {
        "elements": [
          "holy",
          "dark"
        ],
        "hpPct": 15
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "field-13": {
      "id": "field-13",
      "name": "八元素混沌",
      "description": "每秒受到八種元素各 5% 最大生命值的傷害。",
      "params": {
        "elements": [
          "earth",
          "water",
          "fire",
          "wind",
          "lightning",
          "poison",
          "dark",
          "holy"
        ],
        "hpPct": 5
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "field-14": {
      "id": "field-14",
      "name": "元素輪迴",
      "description": "每秒受到最大生命值 30% 的元素傷害，每隔 10 秒隨機切換元素。",
      "params": {
        "hpPct": 30,
        "elementPeriodSec": 10
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "field-15": {
      "id": "field-15",
      "name": "深淵腐蝕",
      "description": "每秒受到最大生命值 10% 的闇屬性傷害，每經過 10 秒提高 2 個百分點，最高 50%。",
      "params": {
        "elements": [
          "dark"
        ],
        "hpPct": 10,
        "increasePctPoints": 2,
        "rampPeriodSec": 10,
        "capPct": 50
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "field-16": {
      "id": "field-16",
      "name": "沸血地獄",
      "description": "每秒受到最大生命值 15% 的火屬性傷害，每隔 5 秒提升至 45% 一次。",
      "params": {
        "elements": [
          "fire"
        ],
        "hpPct": 15,
        "burstPeriodSec": 5,
        "burstPct": 45
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "field-17": {
      "id": "field-17",
      "name": "衰亡瘟疫",
      "description": "每秒受到最大生命值 10% 的毒屬性傷害，生命低於 50% 時提高至 25%。",
      "params": {
        "elements": [
          "poison"
        ],
        "hpPct": 10,
        "lowHpThresholdPct": 50,
        "lowHpDamagePct": 25
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "field-18": {
      "id": "field-18",
      "name": "寒冰絕境",
      "description": "每秒受到最大生命值 10% 的水屬性傷害，生命越低，傷害越高，最高 40%。",
      "params": {
        "elements": [
          "water"
        ],
        "hpPct": 10,
        "capPct": 40
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "field-19": {
      "id": "field-19",
      "name": "元素共振",
      "description": "每秒受到最大生命值 25% 的元素傷害，傷害屬性為玩家當前抗性最低的元素。",
      "params": {
        "hpPct": 25
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "field-20": {
      "id": "field-20",
      "name": "混沌天災",
      "description": "每秒受到最大生命值 10% 的火、風、雷、毒屬性傷害，共計 40%。",
      "params": {
        "elements": [
          "fire",
          "wind",
          "lightning",
          "poison"
        ],
        "hpPct": 10
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "hazard-01": {
      "id": "hazard-01",
      "name": "天雷降世",
      "description": "每隔 3～5 秒，朝玩家所在位置劈下一道落雷。 每次傷害以關卡 NPC 攻擊力 200% 計算。",
      "params": {
        "repeatSec": 6,
        "radiusM": 3,
        "npcDamagePct": 200,
        "telegraphSec": 0.7,
        "durationSec": 0,
        "count": 1,
        "spreadM": 5,
        "tickSec": 1,
        "moveMPerSec": 5,
        "element": "lightning",
        "repeatSecMin": 3,
        "repeatSecMax": 5
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "hazard-02": {
      "id": "hazard-02",
      "name": "隕石天災",
      "description": "每隔 5～8 秒，在玩家附近隨機落下 3～5 顆火焰隕石。 每次傷害以關卡 NPC 攻擊力 200% 計算。",
      "params": {
        "repeatSec": 6,
        "radiusM": 3,
        "npcDamagePct": 200,
        "telegraphSec": 0.7,
        "durationSec": 0,
        "count": 1,
        "spreadM": 5,
        "tickSec": 1,
        "moveMPerSec": 5,
        "element": "fire",
        "repeatSecMin": 5,
        "repeatSecMax": 8,
        "countMin": 3,
        "countMax": 5
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "hazard-03": {
      "id": "hazard-03",
      "name": "寒冰箭雨",
      "description": "每隔 5 秒，朝玩家所在區域降下大量冰箭。 每次傷害以關卡 NPC 攻擊力 100% 計算。",
      "params": {
        "repeatSec": 5,
        "radiusM": 1.5,
        "npcDamagePct": 100,
        "telegraphSec": 0.7,
        "durationSec": 0,
        "count": 8,
        "spreadM": 5,
        "tickSec": 1,
        "moveMPerSec": 5,
        "element": "water"
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "hazard-04": {
      "id": "hazard-04",
      "name": "大地尖刺",
      "description": "每隔 4 秒，從玩家腳下冒出地刺，造成地屬性傷害。 每次傷害以關卡 NPC 攻擊力 180% 計算。",
      "params": {
        "repeatSec": 4,
        "radiusM": 3,
        "npcDamagePct": 180,
        "telegraphSec": 0.7,
        "durationSec": 0,
        "count": 1,
        "spreadM": 5,
        "tickSec": 1,
        "moveMPerSec": 5,
        "element": "earth"
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "hazard-05": {
      "id": "hazard-05",
      "name": "烈焰噴泉",
      "description": "場景隨機出現火焰噴發點，持續噴發 5 秒。 每次傷害以關卡 NPC 攻擊力 100% 計算。",
      "params": {
        "repeatSec": 6,
        "radiusM": 2,
        "npcDamagePct": 100,
        "telegraphSec": 0.7,
        "durationSec": 5,
        "count": 1,
        "spreadM": 5,
        "tickSec": 1,
        "moveMPerSec": 5,
        "element": "fire"
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "hazard-06": {
      "id": "hazard-06",
      "name": "毀滅龍捲",
      "description": "每隔 10 秒生成一道追蹤玩家的風龍捲，持續 8 秒。 每次傷害以關卡 NPC 攻擊力 120% 計算。",
      "params": {
        "repeatSec": 10,
        "radiusM": 3,
        "npcDamagePct": 120,
        "telegraphSec": 0.7,
        "durationSec": 8,
        "count": 1,
        "spreadM": 5,
        "tickSec": 1,
        "moveMPerSec": 5,
        "element": "wind"
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "hazard-07": {
      "id": "hazard-07",
      "name": "劇毒沼澤",
      "description": "每隔 5 秒在玩家腳下生成一片持續 6 秒的毒沼。 每次傷害以關卡 NPC 攻擊力 70% 計算。",
      "params": {
        "repeatSec": 5,
        "radiusM": 3,
        "npcDamagePct": 70,
        "telegraphSec": 0.7,
        "durationSec": 6,
        "count": 1,
        "spreadM": 5,
        "tickSec": 1,
        "moveMPerSec": 5,
        "element": "poison"
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "hazard-08": {
      "id": "hazard-08",
      "name": "黑暗裂隙",
      "description": "場景隨機生成闇屬性裂隙，吸引附近玩家並造成持續傷害。 每次傷害以關卡 NPC 攻擊力 100% 計算。",
      "params": {
        "repeatSec": 6,
        "radiusM": 3,
        "npcDamagePct": 100,
        "telegraphSec": 0.7,
        "durationSec": 6,
        "count": 1,
        "spreadM": 5,
        "tickSec": 1,
        "moveMPerSec": 5,
        "element": "dark",
        "pullMPerSec": 3
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "hazard-09": {
      "id": "hazard-09",
      "name": "神罰光柱",
      "description": "每隔 6 秒從天而降一道神聖光柱，對範圍內玩家造成傷害。 每次傷害以關卡 NPC 攻擊力 220% 計算。",
      "params": {
        "repeatSec": 6,
        "radiusM": 3,
        "npcDamagePct": 220,
        "telegraphSec": 0.7,
        "durationSec": 0,
        "count": 1,
        "spreadM": 5,
        "tickSec": 1,
        "moveMPerSec": 5,
        "element": "holy"
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "hazard-10": {
      "id": "hazard-10",
      "name": "連環地震",
      "description": "每隔 10 秒觸發連續 3 次地震，造成全場地玩家屬性傷害。 每次傷害以關卡 NPC 攻擊力 140% 計算。",
      "params": {
        "repeatSec": 10,
        "radiusM": 100,
        "npcDamagePct": 140,
        "telegraphSec": 0.7,
        "durationSec": 0,
        "count": 3,
        "spreadM": 5,
        "tickSec": 1,
        "moveMPerSec": 5,
        "element": "earth",
        "burstIntervalSec": 0.6
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "hazard-11": {
      "id": "hazard-11",
      "name": "冰霜新星",
      "description": "每隔 8 秒在玩家附近生成冰霜爆炸，命中時附帶冰凍效果。 每次傷害以關卡 NPC 攻擊力 180% 計算。",
      "params": {
        "repeatSec": 8,
        "radiusM": 3,
        "npcDamagePct": 180,
        "telegraphSec": 0.7,
        "durationSec": 0,
        "count": 1,
        "spreadM": 5,
        "tickSec": 1,
        "moveMPerSec": 5,
        "element": "water",
        "freezeSec": 1
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "hazard-12": {
      "id": "hazard-12",
      "name": "雷電矩陣",
      "description": "每隔 10 秒生成多個雷電節點，節點之間形成持續傷害的電網。 每次傷害以關卡 NPC 攻擊力 100% 計算。",
      "params": {
        "repeatSec": 10,
        "radiusM": 3,
        "npcDamagePct": 100,
        "telegraphSec": 0.7,
        "durationSec": 5,
        "count": 4,
        "spreadM": 5,
        "tickSec": 1,
        "moveMPerSec": 5,
        "element": "lightning",
        "lineWidthM": 1
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "hazard-13": {
      "id": "hazard-13",
      "name": "地獄火牆",
      "description": "場景隨機生成橫向或縱向火牆，並逐漸向玩家方向移動。 每次傷害以關卡 NPC 攻擊力 110% 計算。",
      "params": {
        "repeatSec": 6,
        "radiusM": 3,
        "npcDamagePct": 110,
        "telegraphSec": 0.7,
        "durationSec": 9,
        "count": 1,
        "spreadM": 5,
        "tickSec": 1,
        "moveMPerSec": 5,
        "element": "fire",
        "lineLengthM": 28,
        "lineWidthM": 1.5
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "hazard-14": {
      "id": "hazard-14",
      "name": "風刃亂舞",
      "description": "每隔 3 秒從場景邊緣射出多道風刃，穿越整個戰場。 每次傷害以關卡 NPC 攻擊力 120% 計算。",
      "params": {
        "repeatSec": 3,
        "radiusM": 3,
        "npcDamagePct": 120,
        "telegraphSec": 0.7,
        "durationSec": 6,
        "count": 5,
        "spreadM": 5,
        "tickSec": 1,
        "moveMPerSec": 10,
        "element": "wind"
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "hazard-15": {
      "id": "hazard-15",
      "name": "腐蝕酸雨",
      "description": "每隔 15 秒降下一場持續 5 秒的毒雨，造成毒屬性傷害。 每次傷害以關卡 NPC 攻擊力 80% 計算。",
      "params": {
        "repeatSec": 15,
        "radiusM": 100,
        "npcDamagePct": 80,
        "telegraphSec": 0.7,
        "durationSec": 5,
        "count": 1,
        "spreadM": 5,
        "tickSec": 1,
        "moveMPerSec": 5,
        "element": "poison"
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "hazard-16": {
      "id": "hazard-16",
      "name": "虛空爆破",
      "description": "玩家附近隨機生成 3 個黑暗能量球，2 秒後產生大範圍爆炸。 每次傷害以關卡 NPC 攻擊力 200% 計算。",
      "params": {
        "repeatSec": 6,
        "radiusM": 5,
        "npcDamagePct": 200,
        "telegraphSec": 0.7,
        "durationSec": 0,
        "count": 3,
        "spreadM": 5,
        "tickSec": 1,
        "moveMPerSec": 5,
        "element": "dark",
        "delaySec": 2
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "hazard-17": {
      "id": "hazard-17",
      "name": "聖光掃射",
      "description": "場景生成旋轉式神聖光束，持續掃射戰場 6 秒。 每次傷害以關卡 NPC 攻擊力 120% 計算。",
      "params": {
        "repeatSec": 6,
        "radiusM": 22,
        "npcDamagePct": 120,
        "telegraphSec": 0.7,
        "durationSec": 6,
        "count": 1,
        "spreadM": 5,
        "tickSec": 1,
        "moveMPerSec": 5,
        "element": "holy",
        "lineWidthM": 1.5,
        "rotationTurns": 1
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "hazard-18": {
      "id": "hazard-18",
      "name": "元素地雷",
      "description": "場景持續生成隨機元素地雷，玩家接近時觸發爆炸。 每次傷害以關卡 NPC 攻擊力 180% 計算。",
      "params": {
        "repeatSec": 6,
        "radiusM": 3,
        "npcDamagePct": 180,
        "telegraphSec": 0.7,
        "durationSec": 14,
        "count": 2,
        "spreadM": 5,
        "tickSec": 1,
        "moveMPerSec": 5,
        "triggerRadiusM": 2
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "hazard-19": {
      "id": "hazard-19",
      "name": "追魂魔彈",
      "description": "每隔 5 秒從場景外生成 5 顆追蹤玩家的闇屬性魔彈。 每次傷害以關卡 NPC 攻擊力 110% 計算。",
      "params": {
        "repeatSec": 5,
        "radiusM": 0.7,
        "npcDamagePct": 110,
        "telegraphSec": 0.7,
        "durationSec": 7,
        "count": 5,
        "spreadM": 5,
        "tickSec": 1,
        "moveMPerSec": 8,
        "element": "dark"
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "hazard-20": {
      "id": "hazard-20",
      "name": "混沌轟炸",
      "description": "每隔 5 秒隨機觸發落雷、隕石、冰箭、地刺或神聖光柱其中一種。 傷害倍率依抽中的災害。",
      "params": {
        "repeatSec": 5,
        "radiusM": 3,
        "telegraphSec": 0.7,
        "durationSec": 0,
        "count": 1,
        "spreadM": 5,
        "tickSec": 1,
        "moveMPerSec": 5,
        "choices": [
          "hazard-01",
          "hazard-02",
          "hazard-03",
          "hazard-04",
          "hazard-09"
        ]
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "enemy-01": {
      "id": "enemy-01",
      "name": "死亡爆裂",
      "description": "敵人死亡時產生爆炸，對附近玩家造成火屬性傷害。 每次傷害以關卡 NPC 攻擊力 150% 計算。",
      "params": {
        "element": "fire",
        "radiusM": 4,
        "npcDamagePct": 150,
        "telegraphSec": 0.7
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "enemy-02": {
      "id": "enemy-02",
      "name": "腐敗屍骸",
      "description": "敵人死亡後留下一片持續 5 秒的毒霧。 每次傷害以關卡 NPC 攻擊力 45% 計算。",
      "params": {
        "element": "poison",
        "durationSec": 5,
        "radiusM": 4,
        "npcDamagePct": 45
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "enemy-03": {
      "id": "enemy-03",
      "name": "寒冰葬禮",
      "description": "敵人死亡時釋放冰霜新星，造成水屬性傷害及冰凍效果。 每次傷害以關卡 NPC 攻擊力 120% 計算。",
      "params": {
        "element": "water",
        "radiusM": 5,
        "npcDamagePct": 120,
        "freezeSec": 1,
        "telegraphSec": 0.7
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "enemy-04": {
      "id": "enemy-04",
      "name": "雷魂潰散",
      "description": "敵人死亡時朝玩家釋放 3 道追蹤落雷。 每次傷害以關卡 NPC 攻擊力 60% 計算。",
      "params": {
        "element": "lightning",
        "count": 3,
        "durationSec": 4,
        "radiusM": 0.7,
        "moveMPerSec": 10,
        "npcDamagePct": 60
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "enemy-05": {
      "id": "enemy-05",
      "name": "亡魂詛咒",
      "description": "敵人死亡後釋放亡魂，追蹤玩家並造成闇屬性傷害。 每次傷害以關卡 NPC 攻擊力 120% 計算。",
      "params": {
        "element": "dark",
        "durationSec": 6,
        "radiusM": 0.8,
        "moveMPerSec": 6,
        "npcDamagePct": 120
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "enemy-06": {
      "id": "enemy-06",
      "name": "荊棘反震",
      "description": "玩家命中敵人時，每次受到關卡 NPC 攻擊力 25% 的物理反震。",
      "params": {
        "npcDamagePct": 25
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "enemy-07": {
      "id": "enemy-07",
      "name": "元素反噬",
      "description": "玩家造成元素傷害時，受到關卡 NPC 攻擊力 25% 的元素反噬，按原攻擊的元素傷害比例分攤。",
      "params": {
        "npcDamagePct": 25
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "enemy-08": {
      "id": "enemy-08",
      "name": "狂暴軍團",
      "description": "所有敵人的攻擊力提高 100%。",
      "params": {
        "attackIncreasePct": 100
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "enemy-09": {
      "id": "enemy-09",
      "name": "疾速殺戮",
      "description": "所有敵人的攻擊速度提高 100%。",
      "params": {
        "attackSpeedIncreasePct": 100
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "enemy-10": {
      "id": "enemy-10",
      "name": "致命獠牙",
      "description": "敵人的暴擊率提高 30 個百分點，暴擊傷害提高 100%。",
      "params": {
        "critChancePctPoints": 30,
        "critDamageIncreasePct": 100
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "enemy-11": {
      "id": "enemy-11",
      "name": "破甲重擊",
      "description": "敵人每次攻擊命中，使玩家防禦力降低 5%，持續 5 秒，最多疊加 10 層。",
      "params": {
        "defenseReductionPct": 5,
        "durationSec": 5,
        "maxStacks": 10
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "enemy-12": {
      "id": "enemy-12",
      "name": "汲血魔物",
      "description": "敵人攻擊命中時，額外造成關卡 NPC 攻擊力 60% 的傷害，並恢復與實扣生命相同的數值。",
      "params": {
        "npcDamagePct": 60
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "enemy-13": {
      "id": "enemy-13",
      "name": "噬魔軍團",
      "description": "敵人攻擊命中時，額外消耗玩家最大魔力值的 5%。",
      "params": {
        "mpPct": 5
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "enemy-14": {
      "id": "enemy-14",
      "name": "劇毒之牙",
      "description": "敵人攻擊命中時施加中毒，每秒造成關卡 NPC 攻擊力 20% 的毒傷害，持續 5 秒，最多疊加 5 層。",
      "params": {
        "element": "poison",
        "npcDamagePct": 20,
        "durationSec": 5,
        "maxStacks": 5
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "enemy-15": {
      "id": "enemy-15",
      "name": "撕裂傷口",
      "description": "敵人攻擊命中時施加流血，每秒造成關卡 NPC 攻擊力 20% 的物理傷害，持續 5 秒，最多疊加 5 層。",
      "params": {
        "element": "physical",
        "npcDamagePct": 20,
        "durationSec": 5,
        "maxStacks": 5
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "enemy-16": {
      "id": "enemy-16",
      "name": "元素破壞者",
      "description": "敵人每次攻擊命中，使玩家全元素抗性降低 2 個百分點，持續 5 秒，最多疊加 10 層。",
      "params": {
        "resistanceReductionPctPoints": 2,
        "durationSec": 5,
        "maxStacks": 10
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "enemy-17": {
      "id": "enemy-17",
      "name": "瀕死狂化",
      "description": "敵人生命低於 30% 時，攻擊力及攻擊速度提高 150%。",
      "params": {
        "hpThresholdPct": 30,
        "attackIncreasePct": 150,
        "attackSpeedIncreasePct": 150
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "enemy-18": {
      "id": "enemy-18",
      "name": "復仇軍團",
      "description": "每當一名敵人死亡，附近敵人攻擊力提高 10%，持續 10 秒，最多疊加 10 層。",
      "params": {
        "attackIncreasePct": 10,
        "durationSec": 10,
        "maxStacks": 10,
        "radiusM": 12
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "enemy-19": {
      "id": "enemy-19",
      "name": "破盾利爪",
      "description": "敵人對玩家護盾造成 300% 傷害，並在擊破護盾時追加關卡 NPC 攻擊力 120% 的傷害。",
      "params": {
        "shieldDamagePct": 300,
        "npcDamagePct": 120
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "enemy-20": {
      "id": "enemy-20",
      "name": "絕命反擊",
      "description": "敵人單次受到超過自身關卡 NPC 攻擊力 160% 的傷害時，立即朝玩家釋放一道能量衝擊波，每名敵人每 3 秒最多觸發一次。",
      "params": {
        "hitThresholdHpPct": 20,
        "cooldownSec": 3,
        "durationSec": 4,
        "radiusM": 1,
        "moveMPerSec": 11,
        "npcDamagePct": 160
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "stats-01": {
      "id": "stats-01",
      "name": "生命枯萎",
      "description": "玩家最大生命值降低 50%。",
      "params": {
        "reductionPct": 50
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "stats-02": {
      "id": "stats-02",
      "name": "魔力枯竭",
      "description": "玩家最大魔力值降低 50%。",
      "params": {
        "reductionPct": 50
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "stats-03": {
      "id": "stats-03",
      "name": "力量禁錮",
      "description": "玩家造成的所有傷害降低 50%。",
      "params": {
        "reductionPct": 50
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "stats-04": {
      "id": "stats-04",
      "name": "防禦崩解",
      "description": "玩家防禦力降低 50%。",
      "params": {
        "reductionPct": 50
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "stats-05": {
      "id": "stats-05",
      "name": "脆弱詛咒",
      "description": "玩家受到的所有一般戰鬥傷害提高 50%。",
      "params": {
        "damageTakenIncreasePct": 50
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "stats-06": {
      "id": "stats-06",
      "name": "元素衰弱",
      "description": "玩家所有元素有效抗性降低 30 個百分點。",
      "params": {
        "resistanceReductionPctPoints": 30
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "stats-07": {
      "id": "stats-07",
      "name": "治療禁制",
      "description": "玩家受到的所有治療及生命自然恢復效果降低 75%。",
      "params": {
        "reductionPct": 75
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "stats-08": {
      "id": "stats-08",
      "name": "靈魂飢渴",
      "description": "玩家吸血及吸魔效果降低 75%。",
      "params": {
        "reductionPct": 75
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "stats-09": {
      "id": "stats-09",
      "name": "破碎屏障",
      "description": "玩家獲得的所有護盾值降低 50%。",
      "params": {
        "reductionPct": 50
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "stats-10": {
      "id": "stats-10",
      "name": "遲緩詛咒",
      "description": "玩家攻擊速度及移動速度降低 50%。",
      "params": {
        "reductionPct": 50
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "stats-11": {
      "id": "stats-11",
      "name": "時間禁錮",
      "description": "玩家技能實際冷卻時間延長 100%。",
      "params": {
        "cooldownIncreasePct": 100
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "stats-12": {
      "id": "stats-12",
      "name": "暴擊封鎖",
      "description": "玩家暴擊率及額外暴擊傷害降低 50%。",
      "params": {
        "reductionPct": 50
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "stats-13": {
      "id": "stats-13",
      "name": "精準喪失",
      "description": "玩家命中率及閃避率降低 50%。",
      "params": {
        "reductionPct": 50
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "stats-14": {
      "id": "stats-14",
      "name": "裝備封印",
      "description": "隨機封印一個已穿戴的裝備部位，使該裝備及其附加效果完全失效。",
      "params": {
        "slotCount": 1
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "stats-15": {
      "id": "stats-15",
      "name": "寶石黯淡",
      "description": "所有裝備鑲嵌寶石及寶石共鳴效果完全失效。",
      "params": {},
      "weights": [
        1,
        1,
        1
      ]
    },
    "stats-16": {
      "id": "stats-16",
      "name": "符文沉寂",
      "description": "所有符文及符文真言效果完全失效。",
      "params": {},
      "weights": [
        1,
        1,
        1
      ]
    },
    "stats-17": {
      "id": "stats-17",
      "name": "神鑄剝奪",
      "description": "所有神鑄相關的屬性與特殊效果完全失效。",
      "params": {},
      "weights": [
        1,
        1,
        1
      ]
    },
    "stats-18": {
      "id": "stats-18",
      "name": "威能禁制",
      "description": "所有裝備威能效果完全失效。",
      "params": {},
      "weights": [
        1,
        1,
        1
      ]
    },
    "stats-19": {
      "id": "stats-19",
      "name": "遺物沉睡",
      "description": "所有神界遺物提供的屬性及特殊效果完全失效。",
      "params": {},
      "weights": [
        1,
        1,
        1
      ]
    },
    "stats-20": {
      "id": "stats-20",
      "name": "終極封印",
      "description": "所有技能的終極進化效果失效，僅保留未進化的基礎技能及其正常等級效果。",
      "params": {},
      "weights": [
        1,
        1,
        1
      ]
    },
    "stats-21": {
      "id": "stats-21",
      "name": "強化歸零",
      "description": "所有裝備強化等級提供的額外屬性暫時失效。",
      "params": {},
      "weights": [
        1,
        1,
        1
      ]
    },
    "stats-22": {
      "id": "stats-22",
      "name": "四維衰退",
      "description": "玩家力量、敏捷、智力及耐力降低 50%。",
      "params": {
        "reductionPct": 50
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "stats-23": {
      "id": "stats-23",
      "name": "技能退化",
      "description": "所有技能的有效等級降低 50%，最低為 1 級。",
      "params": {
        "reductionPct": 50,
        "minLevel": 1
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "stats-24": {
      "id": "stats-24",
      "name": "技能禁制",
      "description": "隨機封印六個技能欄位中的兩個，被封印欄位無法施放技能。",
      "params": {
        "slotCount": 2,
        "eligibleSlots": 6
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "stats-25": {
      "id": "stats-25",
      "name": "元素鈍化",
      "description": "玩家所有元素穿透效果降低 75%。",
      "params": {
        "reductionPct": 75
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "stats-26": {
      "id": "stats-26",
      "name": "不治之傷",
      "description": "玩家無法透過吸血、生命自然恢復或治療效果恢復生命。",
      "params": {},
      "weights": [
        1,
        1,
        1
      ]
    },
    "stats-27": {
      "id": "stats-27",
      "name": "無盾領域",
      "description": "玩家無法獲得任何護盾。",
      "params": {},
      "weights": [
        1,
        1,
        1
      ]
    },
    "stats-28": {
      "id": "stats-28",
      "name": "禁斷魔力",
      "description": "所有技能的魔力消耗提高 200%。",
      "params": {
        "manaCostIncreasePct": 200
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "stats-29": {
      "id": "stats-29",
      "name": "轉生剝奪",
      "description": "所有轉生提供的額外戰鬥屬性暫時失效。",
      "params": {},
      "weights": [
        1,
        1,
        1
      ]
    },
    "stats-30": {
      "id": "stats-30",
      "name": "神力消散",
      "description": "玩家所有對敵人造成的控制效果持續時間降低 75%。",
      "params": {
        "reductionPct": 75
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "player-01": {
      "id": "player-01",
      "name": "大地反噬",
      "description": "每次施放地屬性技能時，受到關卡 NPC 攻擊力 50% 的地屬性傷害。",
      "params": {
        "element": "earth",
        "npcDamagePct": 50
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "player-02": {
      "id": "player-02",
      "name": "寒冰反噬",
      "description": "每次施放水屬性技能時，受到關卡 NPC 攻擊力 50% 的水屬性傷害。",
      "params": {
        "element": "water",
        "npcDamagePct": 50
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "player-03": {
      "id": "player-03",
      "name": "烈焰反噬",
      "description": "每次施放火屬性技能時，受到關卡 NPC 攻擊力 50% 的火屬性傷害。",
      "params": {
        "element": "fire",
        "npcDamagePct": 50
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "player-04": {
      "id": "player-04",
      "name": "風切反噬",
      "description": "每次施放風屬性技能時，受到關卡 NPC 攻擊力 50% 的風屬性傷害。",
      "params": {
        "element": "wind",
        "npcDamagePct": 50
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "player-05": {
      "id": "player-05",
      "name": "雷電反噬",
      "description": "每次施放雷屬性技能時，受到關卡 NPC 攻擊力 50% 的雷屬性傷害。",
      "params": {
        "element": "lightning",
        "npcDamagePct": 50
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "player-06": {
      "id": "player-06",
      "name": "劇毒反噬",
      "description": "每次施放毒屬性技能時，受到關卡 NPC 攻擊力 50% 的毒屬性傷害。",
      "params": {
        "element": "poison",
        "npcDamagePct": 50
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "player-07": {
      "id": "player-07",
      "name": "黑暗反噬",
      "description": "每次施放闇屬性技能時，受到關卡 NPC 攻擊力 50% 的闇屬性傷害。",
      "params": {
        "element": "dark",
        "npcDamagePct": 50
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "player-08": {
      "id": "player-08",
      "name": "神聖反噬",
      "description": "每次施放聖屬性技能時，受到關卡 NPC 攻擊力 50% 的聖屬性傷害。",
      "params": {
        "element": "holy",
        "npcDamagePct": 50
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "player-09": {
      "id": "player-09",
      "name": "血之代價",
      "description": "每次施放技能時，獲得一層流血效果，每秒受到相當於關卡 NPC 攻擊力 10%的傷害，持續 5 秒，最多疊加 10 層。",
      "params": {
        "npcDamagePct": 10,
        "durationSec": 5,
        "maxStacks": 10
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "player-10": {
      "id": "player-10",
      "name": "魔力灼燒",
      "description": "每次消耗魔力施放技能時，額外受到關卡 NPC 攻擊力 35% 的闇屬性傷害。",
      "params": {
        "element": "dark",
        "npcDamagePct": 35
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "player-11": {
      "id": "player-11",
      "name": "護盾反噬",
      "description": "每次獲得護盾時，受到關卡 NPC 攻擊力 35% 的傷害，減免後直接扣生命。",
      "params": {
        "npcDamagePct": 35
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "player-12": {
      "id": "player-12",
      "name": "治療詛咒",
      "description": "每次獲得有效的主動治療時，在接下來 3 秒內受到合計關卡 NPC 攻擊力 90% 的闇屬性傷害。",
      "params": {
        "element": "dark",
        "npcDamagePct": 90,
        "durationSec": 3
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "player-13": {
      "id": "player-13",
      "name": "嗜血反噬",
      "description": "每次吸血實際補到生命時，在接下來 3 秒內受到合計關卡 NPC 攻擊力 60% 的流血傷害。",
      "params": {
        "npcDamagePct": 60,
        "durationSec": 3
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "player-14": {
      "id": "player-14",
      "name": "暴擊反噬",
      "description": "玩家造成暴擊時，受到關卡 NPC 攻擊力 25% 的傷害，每秒最多觸發 3 次。",
      "params": {
        "npcDamagePct": 25,
        "maxPerSec": 3
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "player-15": {
      "id": "player-15",
      "name": "殺戮詛咒",
      "description": "玩家每擊殺 10 名敵人，立即受到關卡 NPC 攻擊力 200% 的闇屬性傷害。",
      "params": {
        "element": "dark",
        "killCount": 10,
        "npcDamagePct": 200
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "player-16": {
      "id": "player-16",
      "name": "狂攻代價",
      "description": "玩家在 3 秒內施放超過 5 次技能時，觸發能量過載，受到關卡 NPC 攻擊力 160% 的雷屬性傷害。",
      "params": {
        "element": "lightning",
        "castCountThreshold": 5,
        "windowSec": 3,
        "npcDamagePct": 160
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "player-17": {
      "id": "player-17",
      "name": "進化禁忌",
      "description": "每次施放具有終極進化效果的技能時，額外受到相當於關卡 NPC 攻擊力 60%的傷害。",
      "params": {
        "npcDamagePct": 60
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "player-18": {
      "id": "player-18",
      "name": "元素過載",
      "description": "連續施放 3 次相同元素的技能時，受到關卡 NPC 攻擊力 200% 的對應元素傷害，隨後重置計數。",
      "params": {
        "castCount": 3,
        "npcDamagePct": 200
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "player-19": {
      "id": "player-19",
      "name": "疾行詛咒",
      "description": "玩家每累計移動一定距離，受到關卡 NPC 攻擊力 60% 的風屬性傷害。",
      "params": {
        "element": "wind",
        "npcDamagePct": 60,
        "distanceM": 20
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "player-20": {
      "id": "player-20",
      "name": "控制反噬",
      "description": "玩家成功對敵人施加控制效果時，自身也受到 1 秒的 50% 減速，每 3 秒最多觸發一次。",
      "params": {
        "slowPct": 50,
        "durationSec": 1,
        "cooldownSec": 3
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "player-21": {
      "id": "player-21",
      "name": "閃避代價",
      "description": "玩家每次成功閃避敵人攻擊時，消耗最大魔力值的 10%。",
      "params": {
        "mpPct": 10
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "player-22": {
      "id": "player-22",
      "name": "格擋反震",
      "description": "玩家成功格擋敵人攻擊時，額外受到關卡 NPC 攻擊力 35% 的地屬性傷害。",
      "params": {
        "element": "earth",
        "npcDamagePct": 35
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "player-23": {
      "id": "player-23",
      "name": "貪婪詛咒",
      "description": "玩家每拾取一件戰利品，受到關卡 NPC 攻擊力 10% 的闇屬性傷害。",
      "params": {
        "element": "dark",
        "npcDamagePct": 10
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "player-24": {
      "id": "player-24",
      "name": "多重禁忌",
      "description": "單次技能命中超過 10 名不同敵人時，受到關卡 NPC 攻擊力 110% 的傷害。",
      "params": {
        "targetCountThreshold": 10,
        "npcDamagePct": 110,
        "eligibleSlots": 6
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "player-25": {
      "id": "player-25",
      "name": "持續施法詛咒",
      "description": "每存在一個由玩家維持的持續傷害區域，每秒額外受到相當於關卡 NPC 攻擊力 20%的傷害。",
      "params": {
        "npcDamagePct": 20
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "player-26": {
      "id": "player-26",
      "name": "召喚代價",
      "description": "每召喚一個單位或戰鬥分身，受到相當於關卡 NPC 攻擊力 85%的傷害。",
      "params": {
        "npcDamagePct": 85
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "player-27": {
      "id": "player-27",
      "name": "靈魂透支",
      "description": "玩家施放技能後，最大生命值降低 2%，持續 10 秒，最多疊加 10 層。",
      "params": {
        "maxHpReductionPct": 2,
        "durationSec": 10,
        "maxStacks": 10
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "player-28": {
      "id": "player-28",
      "name": "技能疲勞",
      "description": "同一技能連續施放 5 次後，下一次該技能的冷卻時間延長 100%，隨後重置計數。",
      "params": {
        "castCount": 5,
        "cooldownIncreasePct": 100
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "player-29": {
      "id": "player-29",
      "name": "元素紊亂",
      "description": "每次施放元素技能後，對應元素抗性降低 5 個百分點，持續 5 秒，每種元素最多疊加 5 層。",
      "params": {
        "resistanceReductionPctPoints": 5,
        "durationSec": 5,
        "maxStacksPerElement": 5
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "player-30": {
      "id": "player-30",
      "name": "絕境禁術",
      "description": "玩家生命低於 30% 時，每次施放技能額外受到相當於關卡 NPC 攻擊力 40%的傷害。",
      "params": {
        "hpThresholdPct": 30,
        "npcDamagePct": 40
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "special-01": {
      "id": "special-01",
      "name": "死亡終局",
      "description": "玩家死亡後無法復活，直接判定祕境挑戰失敗。",
      "params": {},
      "weights": [
        1,
        1,
        1
      ]
    },
    "special-02": {
      "id": "special-02",
      "name": "不死軍團",
      "description": "所有敵人首次死亡後，將以 100% 生命值復活一次。",
      "params": {
        "reviveCount": 1,
        "reviveHpPct": 100
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "special-03": {
      "id": "special-03",
      "name": "魔王入侵",
      "description": "每隔 10 秒隨機召喚一隻 BOSS 加入戰場。",
      "params": {
        "repeatSec": 10,
        "bossCount": 1
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "special-04": {
      "id": "special-04",
      "name": "敵我不分",
      "description": "玩家的技能傷害敵人時，自己每次受到關卡 NPC 攻擊力 35% 的傷害。",
      "params": {
        "npcDamagePct": 35
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "special-05": {
      "id": "special-05",
      "name": "無限分裂",
      "description": "普通敵人死亡後分裂成兩隻小型敵人，分裂產生的敵人不會再次分裂。",
      "params": {
        "splitCount": 2,
        "maxSplitDepth": 1,
        "childHpMultiplier": 0.5,
        "childDamageMultiplier": 0.5
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "special-06": {
      "id": "special-06",
      "name": "菁英世界",
      "description": "每群菁英額外出現 2 隻菁英怪物。",
      "params": {
        "extraElites": 2
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "special-07": {
      "id": "special-07",
      "name": "魔王盛宴",
      "description": "祕境最終 BOSS 數量由一隻增加為三隻。",
      "params": {
        "extraBosses": 2
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "special-08": {
      "id": "special-08",
      "name": "無盡援軍",
      "description": "每隔 10 秒在玩家周圍額外召喚 10 名敵人。",
      "params": {
        "repeatSec": 10,
        "count": 10
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "special-09": {
      "id": "special-09",
      "name": "絕對庇護",
      "description": "場上存在指定菁英守護者時，其餘敵人處於無敵狀態，必須優先擊殺守護者。",
      "params": {
        "guardiansPerWave": 1
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "special-10": {
      "id": "special-10",
      "name": "共生契約",
      "description": "場上隨機兩名敵人建立生命連結，雙方受到的傷害平均分攤。",
      "params": {
        "linkCount": 2
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "special-11": {
      "id": "special-11",
      "name": "雙生魔王",
      "description": "兩隻 BOSS 必須在 10 秒內先後擊殺，否則先死亡的 BOSS 將滿血復活。",
      "params": {
        "pairCount": 2,
        "windowSec": 10,
        "reviveHpPct": 100
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "special-12": {
      "id": "special-12",
      "name": "元素輪轉",
      "description": "所有敵人每隔 10 秒隨機獲得一種元素的高額抗性，並降低另一種元素抗性。",
      "params": {
        "repeatSec": 10,
        "highResistancePctPoints": 100,
        "lowResistancePctPoints": 30
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "special-13": {
      "id": "special-13",
      "name": "不朽循環",
      "description": "敵人每隔 15 秒獲得持續 3 秒的無敵狀態。",
      "params": {
        "repeatSec": 15,
        "durationSec": 3
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "special-14": {
      "id": "special-14",
      "name": "時間末日",
      "description": "必須在指定時間內完成祕境，超時直接判定失敗。",
      "params": {
        "limitSec": 180
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "special-15": {
      "id": "special-15",
      "name": "永夜降臨",
      "description": "每隔 20 秒進入持續 5 秒的永夜狀態，玩家無法鎖定敵人，但已施放的持續技能仍然有效。",
      "params": {
        "repeatSec": 20,
        "durationSec": 5
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "special-16": {
      "id": "special-16",
      "name": "神恩剝奪",
      "description": "每隔 10 秒清除玩家身上所有可驅散的增益效果。",
      "params": {
        "repeatSec": 10
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "special-17": {
      "id": "special-17",
      "name": "混沌變異",
      "description": "每隔 15 秒，場上隨機一隻普通敵人進化為菁英，或一隻菁英進化為 BOSS。",
      "params": {
        "repeatSec": 15,
        "count": 1
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "special-18": {
      "id": "special-18",
      "name": "靈魂祭壇",
      "description": "戰場定期生成祭壇，持續恢復附近敵人的生命值，玩家必須摧毀祭壇才能阻止恢復。",
      "params": {
        "repeatSec": 15,
        "radiusM": 8,
        "healHpPctPerSec": 8,
        "altarHpMultiplier": 1
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "special-19": {
      "id": "special-19",
      "name": "血肉融合",
      "description": "場上每累計死亡 20 名敵人，就會生成一隻具有強大戰力的融合魔物。",
      "params": {
        "deathCount": 20,
        "hpMultiplier": 4,
        "damageMultiplier": 2
      },
      "weights": [
        1,
        1,
        1
      ]
    },
    "special-20": {
      "id": "special-20",
      "name": "混沌意志",
      "description": "每隔 30 秒額外隨機獲得一條混沌詞綴，持續至本次祕境結束，最多額外增加 5 條。",
      "params": {
        "repeatSec": 30,
        "maxExtraEffects": 5
      },
      "weights": [
        1,
        1,
        1
      ]
    }
  },
  "categories": {
    "field": [
      "field-01",
      "field-02",
      "field-03",
      "field-04",
      "field-05",
      "field-06",
      "field-07",
      "field-08",
      "field-09",
      "field-10",
      "field-11",
      "field-12",
      "field-13",
      "field-14",
      "field-15",
      "field-16",
      "field-17",
      "field-18",
      "field-19",
      "field-20"
    ],
    "hazard": [
      "hazard-01",
      "hazard-02",
      "hazard-03",
      "hazard-04",
      "hazard-05",
      "hazard-06",
      "hazard-07",
      "hazard-08",
      "hazard-09",
      "hazard-10",
      "hazard-11",
      "hazard-12",
      "hazard-13",
      "hazard-14",
      "hazard-15",
      "hazard-16",
      "hazard-17",
      "hazard-18",
      "hazard-19",
      "hazard-20"
    ],
    "enemy": [
      "enemy-01",
      "enemy-02",
      "enemy-03",
      "enemy-04",
      "enemy-05",
      "enemy-06",
      "enemy-07",
      "enemy-08",
      "enemy-09",
      "enemy-10",
      "enemy-11",
      "enemy-12",
      "enemy-13",
      "enemy-14",
      "enemy-15",
      "enemy-16",
      "enemy-17",
      "enemy-18",
      "enemy-19",
      "enemy-20"
    ],
    "stats": [
      "stats-01",
      "stats-02",
      "stats-03",
      "stats-04",
      "stats-05",
      "stats-06",
      "stats-07",
      "stats-08",
      "stats-09",
      "stats-10",
      "stats-11",
      "stats-12",
      "stats-13",
      "stats-14",
      "stats-15",
      "stats-16",
      "stats-17",
      "stats-18",
      "stats-19",
      "stats-20",
      "stats-21",
      "stats-22",
      "stats-23",
      "stats-24",
      "stats-25",
      "stats-26",
      "stats-27",
      "stats-28",
      "stats-29",
      "stats-30"
    ],
    "player": [
      "player-01",
      "player-02",
      "player-03",
      "player-04",
      "player-05",
      "player-06",
      "player-07",
      "player-08",
      "player-09",
      "player-10",
      "player-11",
      "player-12",
      "player-13",
      "player-14",
      "player-15",
      "player-16",
      "player-17",
      "player-18",
      "player-19",
      "player-20",
      "player-21",
      "player-22",
      "player-23",
      "player-24",
      "player-25",
      "player-26",
      "player-27",
      "player-28",
      "player-29",
      "player-30"
    ],
    "special": [
      "special-01",
      "special-02",
      "special-03",
      "special-04",
      "special-05",
      "special-06",
      "special-07",
      "special-08",
      "special-09",
      "special-10",
      "special-11",
      "special-12",
      "special-13",
      "special-14",
      "special-15",
      "special-16",
      "special-17",
      "special-18",
      "special-19",
      "special-20"
    ]
  }
};
