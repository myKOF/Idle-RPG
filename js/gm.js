'use strict';
/* ============ 本機 GM 指令面板（僅供開發環境） ============
   只負責面板與鍵盤事件。指令解析與執行在 js/gm_exec.js，由 Worker 載入。
   一律送 gm.exec 指令，不在主執行緒直接執行——狀態的權威在 Worker。 */

(function () {
  var gmUi = null;
  var parseGeneration = 0;
  var editBatchSequence = 0;

  function cancelPendingParse() {
    parseGeneration++;
    if (typeof AiKeySetting !== 'undefined' && typeof AiKeySetting.cancelNaturalCommand === 'function') {
      AiKeySetting.cancelNaturalCommand();
    }
  }

  /* 本機判定。gm_exec.js 也有同名函式，但 P5 起那支只由 Worker 載入，
     主執行緒拿不到——這裡是純環境檢查、沒有狀態，複製一份比為了它把
     577 行的指令實作載進主執行緒划算。兩邊的判定條件必須一致。 */
  function isGMHost() {
    var host = (typeof location !== 'undefined' && location.hostname) || '';
    return host === 'localhost' || host === '127.0.0.1' || host === '::1';
  }

  /* ---- 畫面端指令：只影響主執行緒的畫面，不碰遊戲狀態，所以不送 Worker ----
     「狀態的權威在 Worker」這條規則管的是遊戲狀態；顯示／隱藏一塊診斷文字不是狀態，
     送去 Worker 只會換來一個它無法處理的指令（Worker 拿不到 DOM）。
     和其他 GM 指令一樣不落地：重新整理後回到預設。
     指令名稱比對不分大小寫，與 gm_exec.js 一致。 */
  var CLIENT_COMMANDS = {
    /* Performance_Information [on|off]：戰鬥區 FPS 計數器下方的效能診斷文字（js/battle-perf.js）。
       預設隱藏；不帶參數＝切換，所以「再輸入一次就關」。 */
    performance_information: function (args) {
      var word = String(args[0] === undefined ? '' : args[0]).toLowerCase();
      if (typeof BattlePerf === 'undefined' || !BattlePerf.enabled) {
        return { ok: false, message: '效能資訊未啟用（網址帶了 ?perf=0，或不是內部版本）' };
      }
      var want;
      if (word === '') want = !BattlePerf.visible;
      else if (word === '1' || word === 'on' || word === 'show') want = true;
      else if (word === '0' || word === 'off' || word === 'hide') want = false;
      else return { ok: false, message: '格式：Performance_Information [on|off]（省略＝切換）' };
      BattlePerf.setVisible(want);
      return {
        ok: true,
        message: want ? '效能資訊：已顯示（再輸入一次 Performance_Information 關閉）' : '效能資訊：已隱藏（只留 FPS）'
      };
    },

    /* intro [名稱|list|stop]：直接播放開頭動畫（js/intro-player.js、時間軸在 js/intro-data.js）。
       省略名稱＝播第一條時間軸。遊戲照常在底下跑，動畫只是疊在最上層預覽，播完或略過就收掉。 */
    intro: function (args) {
      if (typeof IntroPlayer === 'undefined' || typeof INTRO_TIMELINES === 'undefined') {
        return { ok: false, message: '開頭動畫未載入（js/intro-player.js／js/intro-data.js）' };
      }
      var keys = Object.keys(INTRO_TIMELINES);
      var word = args[0] === undefined ? '' : String(args[0]);
      var lower = word.toLowerCase();
      if (lower === 'list') return { ok: true, message: '可播放的開頭動畫：' + (keys.join('、') || '（無）') };
      if (lower === 'stop') {
        if (!IntroPlayer.isPlaying()) return { ok: false, message: '目前沒有在播放開頭動畫' };
        IntroPlayer.abort('gm');
        return { ok: true, message: '已停止開頭動畫' };
      }
      var id = word || keys[0];
      if (!id || !Object.prototype.hasOwnProperty.call(INTRO_TIMELINES, id)) {
        return { ok: false, message: '沒有名為「' + id + '」的開頭動畫（可用：' + (keys.join('、') || '無') + '）' };
      }
      if (IntroPlayer.isPlaying()) return { ok: false, message: '開頭動畫正在播放中（intro stop 停止）' };
      if (!IntroPlayer.play(INTRO_TIMELINES[id], { id: id })) {
        return { ok: false, message: '開頭動畫「' + id + '」播放失敗（時間軸有誤或瀏覽器不支援，詳見 Console）' };
      }
      return { ok: true, message: '播放開頭動畫「' + id + '」（點擊畫面或按 Esc／Space／Enter 略過）' };
    }
  };

  /* 不是畫面端指令就回 null，交給 Worker。 */
  function runClientCommand(text) {
    if (!isGMHost()) return null;
    var parts = String(text || '').trim().split(/\s+/);
    var name = parts.shift().toLowerCase();
    var fn = Object.prototype.hasOwnProperty.call(CLIENT_COMMANDS, name) ? CLIENT_COMMANDS[name] : null;
    return fn ? fn(parts) : null;
  }

  function syncTestFlags(res) {
    if (res && res.invasionStarted && typeof WorldMapUI !== 'undefined') WorldMapUI.close();
    if (res && res.skillUnlock !== undefined && typeof window !== 'undefined') {
      if (!window.GM_TEST) window.GM_TEST = {};
      window.GM_TEST.skillUnlock = res.skillUnlock;
      if (typeof UI !== 'undefined' && UI.dirty) {
        UI.dirty.skills = true;
        UI.dirty.battle = true;
      }
    }
  }

  function appendSelectionContext(cmdLine) {
    if (!cmdLine || typeof cmdLine !== 'string') return cmdLine;
    if (cmdLine.indexOf('@sel:') >= 0) return cmdLine;
    if (typeof UI === 'undefined' || !UI.sel) return cmdLine;
    if (UI.sel.source === 'inv' && UI.sel.id) {
      return cmdLine + ' @sel:inv:' + UI.sel.id;
    }
    if ((UI.sel.source === 'equip' || UI.sel.source === 'equip-slot') && UI.sel.slot) {
      return cmdLine + ' @sel:equip:' + UI.sel.slot + (UI.sel.id ? (':' + UI.sel.id) : '');
    }
    return cmdLine;
  }

  function appendGMEditContext(line, batch) {
    var selected = appendSelectionContext(line);
    if (/^(modequip|editequip|equipmod|setequip|itemmod|meq|改裝備)\s/i.test(selected)) {
      return selected.replace(/\s+@gm-batch:[^\s]+/g, '') + ' @gm-batch:' + batch;
    }
    return selected;
  }

  function newGMEditBatch() {
    return 'gm' + Date.now().toString(36) + '_' + (++editBatchSequence);
  }

  function executeCommandSequence(commands, originPrompt, source) {
    if (typeof AiKeySetting !== 'undefined' && typeof AiKeySetting.applyAffixOverflowPolicy === 'function') {
      commands = AiKeySetting.applyAffixOverflowPolicy(commands, originPrompt);
    }
    var batch = newGMEditBatch();
    var sourceLabel = source === 'cache' ? '⚡ 快取' : source === 'local' ? '⚡ 本機' : '🤖 AI';
    setGMStatus(sourceLabel + '解析為：[' + commands.join('; ') + ']，執行中…', true);
    var index = 0;
    var results = [];
    var stopOnFailure = commands.some(function (cmd) { return /^invasion(?:\s|$)/i.test(cmd); });

    function next() {
      var interrupted = stopOnFailure && results.length && !results[results.length - 1].ok;
      if (index >= commands.length || interrupted) {
        var allOk = results.every(function (r) { return r.ok; });
        if (typeof AiKeySetting !== 'undefined') {
          if (allOk && source === 'cloud' && typeof AiKeySetting.rememberNaturalCommand === 'function') {
            AiKeySetting.rememberNaturalCommand(originPrompt, commands);
          } else if (!allOk && source === 'cache' && typeof AiKeySetting.forgetNaturalCommand === 'function') {
            AiKeySetting.forgetNaturalCommand(originPrompt);
          }
        }
        var summary = results.map(function (r) { return r.message; }).join(' | ');
        var attempted = commands.slice(0, index).join('; ');
        setGMStatus(sourceLabel + ' 已執行 [' + attempted + ']：' + summary +
          (interrupted && index < commands.length ? '｜後續指令已停止。' : ''), allOk);
        if (typeof blog === 'function') {
          blog('🤖 [AI GM] ' + originPrompt + ' ➔ ' + attempted, allOk ? 'good' : 'bad');
        }
        return;
      }
      var cmd = appendGMEditContext(commands[index++], batch);
      WorkerBridge.send('gm.exec', { line: cmd }).then(function (res) {
        syncTestFlags(res);
        results.push({ ok: !!(res && res.ok), message: res && res.message ? res.message : '成功' });
        next();
      }).catch(function (err) {
        results.push({ ok: false, message: err && err.message ? err.message : '失敗' });
        next();
      });
    }
    next();
  }

  function executeSingleWorkerCommand(text) {
    setGMStatus('執行中…', true);
    var payload = appendGMEditContext(text, newGMEditBatch());
    WorkerBridge.send('gm.exec', { line: payload }).then(function (res) {
      syncTestFlags(res);
      setGMStatus(res && res.message ? res.message : '已執行', !!(res && res.ok));
    }).catch(function (err) {
      setGMStatus(err && err.message ? err.message : '指令執行失敗', false);
    });
  }

  /* 送出指令。若為自然語言且本機具備 Gemini Key，透過 AI 轉譯後執行。 */
  function submitGMCommand(text) {
    var rawText = String(text || '').trim();
    if (!rawText) return;
    cancelPendingParse();
    var generation = parseGeneration;

    var local = runClientCommand(rawText);
    if (local) { setGMStatus(local.message, local.ok); return; }

    var hasChinese = /[^\x00-\x7F]/.test(rawText);
    var firstWord = rawText.split(/\s+/)[0].toLowerCase();
    var isKnownEnglishCmd = /^(invasion|task|gold|g|scrap|essence|dust|mat|material|gem|rune|runeword|legend|legendary|book|equip|equipment|equipset|equip_set|set|suit|fullset|full_set|gearset|gear_set|part|bag|inv_cap|invcap|inv_size|invsize|inv_expand|bag_expand|expand_inv|stage_clear|stage_jump|stage|set_stage|setstage|stage_set|stageset|zone_jump|zone|kill|multikill|mk|k|reincarnation|reincarnate|turn|level|lv|skillxp|masterylv|skill_point|skillpoint|skillpoints|skill_points|sp|skill2max|skillmax|skills2max|skill_unlock|tower_trial_clear|tower_hell_clear|tower_purgatory_clear|tower_trial_reset|tower_hell_reset|tower_purgatory_reset|tower_jump|god|spawn|spawnelite|test_map|testmap|clear|help|\?|modequip|editequip|equipmod|setequip|itemmod|meq|改裝備)$/i.test(firstWord);

    if (hasChinese && !isKnownEnglishCmd) {
      if (typeof AiKeySetting !== 'undefined') {
        if (typeof AiKeySetting.parseFastPath === 'function') {
          var fastCmds = AiKeySetting.parseFastPath(rawText);
          if (fastCmds && fastCmds.length) {
            executeCommandSequence(fastCmds, rawText, 'local');
            return;
          }
        }
        if (typeof AiKeySetting.isInvasionPrompt === 'function' && AiKeySetting.isInvasionPrompt(rawText)) {
          setGMStatus('無法辨識魔軍入侵指令。請試用「查看魔軍入侵狀態」或「在人界生成紫門」。', false);
          return;
        }
        if (typeof AiKeySetting.getCachedNaturalCommand === 'function') {
          var cachedCmds = AiKeySetting.getCachedNaturalCommand(rawText);
          if (cachedCmds) {
            executeCommandSequence(cachedCmds, rawText, 'cache');
            return;
          }
        }
        if (typeof AiKeySetting.parseNaturalCommand === 'function') {
          var apiKey = AiKeySetting.getApiKey();
          if (!apiKey) {
            setGMStatus('⚠️ 檢測到白話指令，但尚未設定 Gemini 金鑰。請按 Esc ➔ 設置貼上金鑰。', false);
            return;
          }
          var timing = AiKeySetting.getNaturalTiming();
          var parseDeadline = Date.now() + timing.totalTimeoutMs;
          setGMStatus('🤖 AI 正在理解指令中…（每次最多30秒，最多重試3次）', true);
          AiKeySetting.parseNaturalCommand(rawText, undefined, function (progress) {
            if (generation !== parseGeneration) return;
            var text = progress.reason === 'timeout' ? '已超過30秒無回應，重試中…' :
              progress.reason === 'error' ? '雲端解析失敗，重試中…' : 'AI 正在理解指令中…';
            setGMStatus('🤖 ' + text + '（' + progress.model + (progress.retry ? '，重試' + progress.retry + '/3' : '，每次最多30秒') + '）', true);
          }).then(function (cmdList) {
            if (generation !== parseGeneration) return;
            // 背景分頁的 timer 可能延後觸發，交付指令前再核對實際時間。
            if (Date.now() >= parseDeadline) {
              cancelPendingParse();
              setGMStatus('❌ 雲端解析已達等待上限，已取消，指令未執行。', false);
              return;
            }
            if (!cmdList || !cmdList.length) {
              setGMStatus('❌ AI 無法識別該指令，請換個說法試試。', false);
              return;
            }
            executeCommandSequence(cmdList, rawText, 'cloud');
          }).catch(function (err) {
            if (generation !== parseGeneration) return;
            setGMStatus('❌ AI 解析失敗：' + (err && err.message ? err.message : String(err)), false);
          });
          return;
        }
      }
    }

    executeSingleWorkerCommand(rawText);
  }

  function setGMStatus(message, ok) {
    if (!gmUi || !gmUi.status) return;
    gmUi.status.textContent = message;
    gmUi.status.className = ok ? 'gm-status good' : 'gm-status bad';
  }

  function closeGM() {
    cancelPendingParse();
    if (!gmUi) return;
    gmUi.panel.style.display = 'none';
  }

  function openGM() {
    if (!gmUi || !isGMHost()) return;
    gmUi.panel.style.display = 'block';
    gmUi.input.value = '';
    setGMStatus('', true);
    gmUi.input.focus();
  }

  function initGM() {
    if (!isGMHost() || gmUi || typeof document === 'undefined') return;
    var panel = document.createElement('div');
    panel.id = 'gm-command-panel';
    panel.style.display = 'none';
    var input = document.createElement('textarea');
    input.rows = 3;
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.placeholder = 'GM 指令（可輸入白話文，例：加全身強化+50神話4太古裝備、加金幣1000億）';
    var status = document.createElement('div');
    status.className = 'gm-status';
    panel.appendChild(input);
    panel.appendChild(status);
    var shortcuts = document.createElement('div');
    shortcuts.style.cssText = 'display:flex;flex-wrap:wrap;gap:4px;margin-top:6px';
    function addShortcut(label, handler, title) {
      var button = document.createElement('button');
      button.type = 'button';
      button.textContent = label;
      button.title = title || label;
      button.style.cssText = 'font-size:11px;padding:3px 7px;cursor:pointer';
      button.addEventListener('click', handler);
      shortcuts.appendChild(button);
    }
    if (typeof AiKeySetting !== 'undefined' && typeof AiKeySetting.getNaturalPresets === 'function') {
      AiKeySetting.getNaturalPresets().forEach(function (preset) {
        addShortcut(preset.label, function () {
          cancelPendingParse();
          input.value = preset.prompt;
          setGMStatus('已填入常用指令，確認內容後按 Enter 執行。', true);
          input.focus();
        }, preset.prompt);
      });
      addShortcut('清除翻譯快取', function () {
        cancelPendingParse();
        AiKeySetting.clearNaturalCommandCache();
        setGMStatus('已清除本機翻譯快取。', true);
        input.focus();
      });
    }
    panel.appendChild(shortcuts);
    (document.getElementById('ui-shell') || document.body).appendChild(panel);

    input.addEventListener('keydown', function (e) {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        e.stopPropagation();
        if (e.repeat) return;
        var val = input.value;
        if (!val.trim()) return;
        submitGMCommand(val);
        input.value = '';
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeGM();
      }
    });

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229 && !e.repeat && isGMHost()) {
        var ae = document.activeElement;
        if (ae === gmUi.input) return;
        var isClosed = gmUi.panel.style.display === 'none';
        if (isClosed && ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.isContentEditable)) return;
        e.preventDefault();
        if (isClosed) openGM();
        else gmUi.input.focus();
      }
    });

    gmUi = { panel: panel, input: input, status: status };
  }

  if (typeof window !== 'undefined') {
    window.initGM = initGM;
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', initGM);
    } else {
      initGM();
    }
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { initGM: initGM, runClientCommand: runClientCommand };
  }
})();
