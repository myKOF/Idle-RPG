'use strict';
/* =============================================================================
   config_tables.cjs — 六系統（技能/寶石/天賦/裝備詞條/NPC/任務）配置撥離管線
   -----------------------------------------------------------------------------
   將 js/skills2.js、js/data.js 與 js/status.js 中的內容資料表撥離成獨立、可用 Excel 編輯的
   xlsx + CSV；並能把編輯後的表單「回寫」進遊戲 JS（雙向）。

   模式：
     node tools/config_tables.cjs --gen              # 由現有 JS 產生四份 CSV + xlsx（bootstrap / 重新產生）
     node tools/config_tables.cjs --sync             # 由 xlsx 轉出 CSV（供 .bat：讀使用者編輯後的 xlsx）
     node tools/config_tables.cjs --apply            # 試跑：由 CSV 重建 JS 字面值，只報告不寫檔
     node tools/config_tables.cjs --apply --write    # 實際寫回 JS（先備份、寫入後 node --check、失敗還原）

   九表 ↔ JS 字面值：
     Skills2           ← SKILLS2（js/skills2.js，2026-08-13 新版主動技能系統）
     Status            ← STATUS（js/status.js，2026-08-11 技能及狀態改造）
     Gems              ← GEM_TYPES（js/data.js）
     Talents           ← TALENT_TREES（js/data.js）
     Equipment_Affix   ← AFFIX_POOL + PASSIVE_POOL + GODFORGE_POOL（js/data.js）
     NPC               ← 各地圖 NPC pool（js/data.js）
     Task              ← TASKS（js/data.js，2026-08-05 任務系統）
     Gem_resonance     ← GEM_RESONANCE_SETTINGS + GEM_RESONANCE_REGIONS + GEM_RESONANCE_UPGRADES（js/gem_resonance_data.js，2026-10-17 寶石共鳴；xlsx 由 Excel 建立，--gen 只寫 CSV）
     Runes             ← RUNE_SETTINGS + RUNES + RUNEWORDS（js/runeword_data.js，2026-10-07 符文取代附魔；xlsx 由 Excel 建立，--gen 只寫 CSV）

   原理：這些是「純資料字面值」（`var NAME = {…};`）。--gen 以字串感知的括號配對
   萃取字面值 → eval（沙盒，僅需 ACCESSORY_SLOTS 前置）→ 依 schema 攤平成表格列。
   --apply 反向：讀表格列 → 依 schema 重建整個字面值物件 → 就地替換該 `var NAME = …;` 區塊。
   安全：--write 前備份、寫入後對每個目標檔 `node --check`，任一失敗全部還原。
   ============================================================================= */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const vm = require('vm');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const CSV_DIR = path.join(ROOT, 'config', 'CSV');
const XLSX_DIR = path.join(ROOT, 'config', 'Excel');
const JS = {
  data: path.join(ROOT, 'js', 'data.js'),
  skills2: path.join(ROOT, 'js', 'skills2.js'),
  status: path.join(ROOT, 'js', 'status.js'),
  runes: path.join(ROOT, 'js', 'runeword_data.js'),
  elite: path.join(ROOT, 'js', 'elite_data.js'),
  gemRes: path.join(ROOT, 'js', 'gem_resonance_data.js'),
  ach: path.join(ROOT, 'js', 'achievement_data.js'),
  relic: path.join(ROOT, 'js', 'relic_data.js'),
  chest: path.join(ROOT, 'js', 'chest_data.js')
};
const WRITE = process.argv.includes('--write');

/* ===========================================================================
   基礎工具：讀寫、CSV、JS 字面值萃取／eval／輸出
   =========================================================================== */
function readUtf8(p) { return fs.readFileSync(p, 'utf8'); }
function writeUtf8(p, s) { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s, 'utf8'); }

/* ---- CSV（RFC-4180、去 BOM、輸出帶 BOM + CRLF，與既有工具一致） ---- */
function csvParse(text) {
  if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
  const rows = []; let f = '', row = [], q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\r') { /* skip */ }
    else if (c === '\n') { row.push(f); rows.push(row); row = []; f = ''; }
    else f += c;
  }
  if (f.length || row.length) { row.push(f); rows.push(row); }
  return rows;
}
function csvField(v) {
  const s = v == null ? '' : String(v);
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
function csvStringify(rows) {
  return '﻿' + rows.map(r => r.map(csvField).join(',')).join('\r\n') + '\r\n';
}

/* ---- 字串感知括號配對：從 `var NAME =` 之後的第一個 { 或 [ 掃到對應的收合 ---- */
function extractLiteral(src, varName) {
  const decl = new RegExp('\\bvar\\s+' + varName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*=\\s*');
  const m = decl.exec(src);
  if (!m) throw new Error('找不到 var ' + varName);
  let i = m.index + m[0].length;
  const open = src[i];
  if (open !== '{' && open !== '[') throw new Error(varName + ' 不是物件/陣列字面值');
  const close = open === '{' ? '}' : ']';
  let depth = 0, str = null;
  for (; i < src.length; i++) {
    const c = src[i];
    if (str) {
      if (c === '\\') { i++; continue; }
      if (c === str) str = null;
      continue;
    }
    // 略過註解（僅在非字串狀態；避免註解內的 { } ' " 干擾括號配對）
    if (c === '/' && src[i + 1] === '/') { i++; while (i + 1 < src.length && src[i + 1] !== '\n') i++; continue; }
    if (c === '/' && src[i + 1] === '*') { i += 2; while (i + 1 < src.length && !(src[i] === '*' && src[i + 1] === '/')) i++; i++; continue; }
    if (c === "'" || c === '"') { str = c; continue; }
    if (c === '{' || c === '[') depth++;
    else if (c === '}' || c === ']') { depth--; if (depth === 0) break; }
  }
  if (depth !== 0) throw new Error(varName + ' 括號未配對');
  // 收合後應接著分號
  let end = i + 1;
  while (end < src.length && /\s/.test(src[end])) end++;
  if (src[end] === ';') end++;
  const declStart = m.index;
  return { declStart, valueStart: m.index + m[0].length, close: i, end,
    header: src.slice(declStart, m.index + m[0].length), literal: src.slice(m.index + m[0].length, i + 1) };
}
// 資料字面值裡的 STR(編號)（顯示文字走 String 表）eval 時要解得出來：讀 js/strings_data.js 的繁體中文，與遊戲預設語言相同。
// 找不到資料檔（例如測試用的暫存目錄）就回傳 [#編號]，不拋例外。
let _strData = null;
function STR(id, first) {
  if (!_strData) {
    try {
      const ctx = {};
      vm.createContext(ctx);
      vm.runInContext(fs.readFileSync(path.join(ROOT, 'js', 'strings_data.js'), 'utf8'), ctx);
      _strData = vm.runInContext('STRING_DATA', ctx);
    } catch (e) { _strData = {}; }
  }
  const row = _strData[id];
  if (!row) return '[#' + id + ']';
  if (arguments.length < 2) return row[0];
  const args = (arguments.length === 2 && first !== null && typeof first === 'object') ? first : Array.prototype.slice.call(arguments, 1);
  return row[0].replace(/\{([A-Za-z0-9_]+)\}/g, (whole, key) => (args[key] === undefined ? whole : (args[key] === null ? '' : String(args[key]))));
}
// eval 純資料字面值（沙盒；僅提供資料檔會引用到的常數 ACCESSORY_SLOTS）
function evalLiteral(literal) {
  const ACCESSORY_SLOTS = ['ring', 'amulet'];
  // eslint-disable-next-line no-eval
  return eval('(' + literal + ')');
}

/* ---- JS 字面值輸出（單引號字串、合法識別字/整數鍵不加引號） ---- */
function isIdentKey(k) { return /^[A-Za-z_$][\w$]*$/.test(k); }
function isIntKey(k) { return /^(0|[1-9]\d*)$/.test(k); }
function quoteStr(s) {
  return "'" + String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n').replace(/\r/g, '\\r') + "'";
}
function jsLit(v) {
  if (v === null) return 'null';
  if (typeof v === 'number') return numStr(v);
  if (typeof v === 'boolean') return String(v);
  if (typeof v === 'string') return quoteStr(v);
  if (Array.isArray(v)) return '[' + v.map(jsLit).join(', ') + ']';
  if (typeof v === 'object') {
    const parts = Object.keys(v).map(k => {
      const key = (isIdentKey(k) || isIntKey(k)) ? k : quoteStr(k);
      return key + ': ' + jsLit(v[k]);
    });
    return '{ ' + parts.join(', ') + ' }';
  }
  return String(v);
}
function numStr(n) {
  if (!isFinite(n)) return String(n);
  let out = String(n);
  if (out.indexOf('e') >= 0 || out.indexOf('E') >= 0) out = n.toFixed(12).replace(/\.?0+$/, '');
  return out;
}

/* ---- 欄值型別小工具 ---- */
function toNum(s) { const n = Number(String(s).trim()); if (!isFinite(n)) throw new Error('非數字：「' + s + '」'); return n; }
function toBool(s) { const t = String(s).trim().toUpperCase(); return t === 'TRUE' || t === '是' || t === '1' || t === 'Y'; }
function boolCell(b) { return b ? 'TRUE' : 'FALSE'; }
function splitList(s) { const t = String(s == null ? '' : s).trim(); return t === '' ? [] : t.split(';').map(x => x.trim()).filter(x => x !== ''); }
function joinList(a) { return (a || []).join(';'); }

/* ===========================================================================
   xlsx 讀（ZIP inflate + 工作表 + sharedStrings；取第一張表）
   =========================================================================== */
function readZipEntries(buf) {
  const entries = {}; let i = 0;
  while (i + 4 <= buf.length) {
    const sig = buf.readUInt32LE(i);
    if (sig !== 0x04034b50) break;
    const method = buf.readUInt16LE(i + 8);
    const compSize = buf.readUInt32LE(i + 18);
    const nameLen = buf.readUInt16LE(i + 26);
    const extraLen = buf.readUInt16LE(i + 28);
    const name = buf.toString('utf8', i + 30, i + 30 + nameLen);
    const dataStart = i + 30 + nameLen + extraLen;
    const raw = buf.slice(dataStart, dataStart + compSize);
    entries[name] = method === 8 ? zlib.inflateRawSync(raw) : raw;
    i = dataStart + compSize;
  }
  return entries;
}
function decodeXml(s) {
  return s.replace(/\r\n?/g, '\n').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (m, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (m, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&amp;/g, '&')
    // Excel 原生存檔的 CR 等字串逸出；單次解碼保留 _x005F_ 保護的字面值。
    .replace(/_x([0-9a-fA-F]{4})_/g, (m, h) => String.fromCharCode(parseInt(h, 16)));
}
function colIndex(ref) { const m = /^([A-Z]+)/.exec(ref); let n = 0; for (const ch of m[1]) n = n * 26 + (ch.charCodeAt(0) - 64); return n - 1; }
/* 命名空間正規化：OpenXML SDK 系工具存的 <x:row>/<x:c>… 剝成 <row>/<c>…（屬性如 r:id 不受影響） */
function stripNsPrefix(xml) { return xml.replace(/<(\/?)[A-Za-z_][\w.-]*:/g, '<$1'); }
function parseSharedStrings(xml) {
  if (!xml) return [];
  xml = stripNsPrefix(xml);
  const out = [];
  xml.replace(/<si>([\s\S]*?)<\/si>/g, (m, inner) => {
    let t = ''; inner.replace(/<t[^>]*>([\s\S]*?)<\/t>/g, (mm, x) => { t += x; return ''; }); out.push(decodeXml(t)); return '';
  });
  return out;
}
function parseSheet(xml, shared, formatNumber) {
  xml = stripNsPrefix(xml);
  const rows = [];
  xml.replace(/<row\b([^>]*)>([\s\S]*?)<\/row>/g, (m, rowAttr, inner) => {
    const rm = /\br="(\d+)"/.exec(rowAttr);
    const rowIdx = rm ? parseInt(rm[1], 10) - 1 : rows.length;
    while (rows.length < rowIdx) rows.push([]);
    const cells = [];
    // 剝掉自閉合空儲存格（無值），避免配對式匹配把它與下一格黏在一起
    inner = inner.replace(/<c\b[^>]*\/>/g, '');
    inner.replace(/<c\b([^>]*)>([\s\S]*?)<\/c>/g, (mm, attr, body) => {
      const refM = /\br="([A-Z]+\d+)"/.exec(attr);
      if (!refM) return '';
      const tm = /t="([^"]+)"/.exec(attr); const t = tm ? tm[1] : '';
      let val = ''; const vm = /<v>([\s\S]*?)<\/v>/.exec(body);
      if (t === 's') { if (vm) val = shared[parseInt(vm[1], 10)] || ''; }
      else if (t === 'inlineStr') { let s = ''; body.replace(/<t[^>]*>([\s\S]*?)<\/t>/g, (x, y) => { s += y; return ''; }); val = decodeXml(s); }
      else if (t === 'str') { if (vm) val = decodeXml(vm[1]); }
      else if (vm) val = formatNumber && (!t || t === 'n') ? formatNumber(vm[1]) : vm[1];
      cells[colIndex(refM[1])] = val; return '';
    });
    rows[rowIdx] = cells; return '';
  });
  for (let r = 0; r < rows.length; r++) if (!rows[r]) rows[r] = [];
  return rows;
}
function resolveFirstSheet(entries) {
  const wb = stripNsPrefix(entries['xl/workbook.xml'] ? entries['xl/workbook.xml'].toString('utf8') : '');
  const rels = stripNsPrefix(entries['xl/_rels/workbook.xml.rels'] ? entries['xl/_rels/workbook.xml.rels'].toString('utf8') : '');
  const relMap = {};
  // 屬性順序不限（Excel 寫 Id 在前、OpenXML SDK 系寫 Target 在前）
  rels.replace(/<Relationship\b[^>]*>/g, (tag) => {
    const id = (/\bId="([^"]+)"/.exec(tag) || [])[1];
    const target = (/\bTarget="([^"]+)"/.exec(tag) || [])[1];
    if (id && target) relMap[id] = target;
    return '';
  });
  const sheets = [];
  wb.replace(/<sheet\b[^>]*\/?>/g, (tag) => {
    const rid = (/r:id="([^"]+)"/.exec(tag) || [])[1] || '';
    const name = (/\bname="([^"]*)"/.exec(tag) || [])[1] || '';
    sheets.push({ rid, name }); return '';
  });
  const chosen = sheets[0]; if (!chosen) throw new Error('xlsx 無工作表');
  let target = relMap[chosen.rid]; if (!target) throw new Error('找不到工作表關聯');
  target = target.replace(/^\/?xl\//, '').replace(/^\//, '');
  return { path: 'xl/' + target, name: chosen.name };
}
function readXlsxRows(xlsxPath) {
  const buf = fs.readFileSync(xlsxPath);
  const entries = readZipEntries(buf);
  const shared = parseSharedStrings(entries['xl/sharedStrings.xml'] ? entries['xl/sharedStrings.xml'].toString('utf8') : '');
  const sheet = resolveFirstSheet(entries);
  // 參數表與專用 CSV 匯出器共用數值格式，避免 Excel 公式快取帶入浮點尾數。
  const formatNumber = sheet.name === 'game_parameters' ? require('./xlsx_to_csv.cjs').cleanNum : null;
  const rows = parseSheet(entries[sheet.path].toString('utf8'), shared, formatNumber);
  const width = rows.reduce((w, r) => Math.max(w, r.length), 0);
  return rows.map(r => { const o = []; for (let c = 0; c < width; c++) o.push(r[c] == null ? '' : r[c]); return o; });
}

/* ===========================================================================
   xlsx 寫（純 Node ZIP：數字寫 numeric、其餘 inlineStr）
   =========================================================================== */
function xmlEsc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
function colName(idx) { let n = idx + 1, s = ''; while (n > 0) { const r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); } return s; }
function isNumericCell(v) { return typeof v === 'number' || (typeof v === 'string' && /^-?(0|[1-9]\d*)(\.\d+)?$/.test(v.trim()) && v.trim() !== ''); }
function sheetXml(rows) {
  const parts = ['<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'];
  const isSkills2 = rows[0] && rows[0].includes('作用方式與距離用途（唯讀說明）');
  if (isSkills2) {
    parts.push('<sheetViews><sheetView workbookViewId="0"><pane xSplit="3" ySplit="1" topLeftCell="D2" activePane="bottomRight" state="frozen"/></sheetView></sheetViews><cols>');
    rows[0].forEach((label, i) => {
      const width = i >= 21 ? (i === rows[0].length - 1 ? 90 : 34) :
        (/JSON|效果說明/.test(label) ? 55 : /名稱|解鎖/.test(label) ? 24 : 15);
      parts.push('<col min="'+(i+1)+'" max="'+(i+1)+'" width="'+width+'" customWidth="1"/>');
    });
    parts.push('</cols>');
  }
  parts.push('<sheetData>');
  rows.forEach((row, ri) => {
    parts.push('<row r="' + (ri + 1) + '">');
    row.forEach((cell, ci) => {
      if (cell === '' || cell == null) return;
      const ref = colName(ci) + (ri + 1);
      if (isNumericCell(cell)) parts.push('<c r="' + ref + '"><v>' + String(cell).trim() + '</v></c>');
      else parts.push('<c r="' + ref + '" t="inlineStr"><is><t xml:space="preserve">' + xmlEsc(cell) + '</t></is></c>');
    });
    parts.push('</row>');
  });
  parts.push('</sheetData>');
  if (isSkills2) parts.push('<autoFilter ref="A1:'+colName(rows[0].length-1)+rows.length+'"/>');
  parts.push('</worksheet>');
  return Buffer.from(parts.join(''), 'utf8');
}
function zipStore(files) {
  // files: [{name, data(Buffer)}] → 產生 deflate ZIP
  const locals = []; const centrals = []; let offset = 0;
  const dosTime = 0, dosDate = 0x21; // 1980-01-01 固定（Date.now 不可用且無需真實時間）
  files.forEach(f => {
    const data = f.data;
    const comp = zlib.deflateRawSync(data);
    const crc = zlib.crc32(data) >>> 0;
    const nameBuf = Buffer.from(f.name, 'utf8');
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0, 6); lh.writeUInt16LE(8, 8);
    lh.writeUInt16LE(dosTime, 10); lh.writeUInt16LE(dosDate, 12); lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(nameBuf.length, 26); lh.writeUInt16LE(0, 28);
    locals.push(lh, nameBuf, comp);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0, 8); ch.writeUInt16LE(8, 10);
    ch.writeUInt16LE(dosTime, 12); ch.writeUInt16LE(dosDate, 14); ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt16LE(0, 30); ch.writeUInt16LE(0, 32); ch.writeUInt16LE(0, 34); ch.writeUInt16LE(0, 36);
    ch.writeUInt32LE(0, 38); ch.writeUInt32LE(offset, 42);
    centrals.push(ch, nameBuf);
    offset += lh.length + nameBuf.length + comp.length;
  });
  const localBuf = Buffer.concat(locals);
  const centralBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(0, 4); eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8); eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12); eocd.writeUInt32LE(localBuf.length, 16); eocd.writeUInt16LE(0, 20);
  return Buffer.concat([localBuf, centralBuf, eocd]);
}
function writeXlsx(xlsxPath, sheetName, rows, extraSheets) {
  // extraSheets（選填）：[{ name, rows }] 追加工作表（第 2 頁起）；讀取端（readXlsxRows/sync）只讀第一張表，
  // 追加表僅供人閱讀（例如 Skills 的「變量定義」說明頁）。
  const sheets = [{ name: sheetName, rows: rows }].concat(extraSheets || []);
  const contentTypes = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
    sheets.map((s, i) => '<Override PartName="/xl/worksheets/sheet' + (i + 1) + '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>').join('') +
    '</Types>';
  const rootRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
    '</Relationships>';
  const workbook = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
    '<sheets>' + sheets.map((s, i) => '<sheet name="' + xmlEsc(s.name) + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>').join('') + '</sheets></workbook>';
  const wbRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    sheets.map((s, i) => '<Relationship Id="rId' + (i + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet' + (i + 1) + '.xml"/>').join('') +
    '</Relationships>';
  const files = [
    { name: '[Content_Types].xml', data: Buffer.from(contentTypes, 'utf8') },
    { name: '_rels/.rels', data: Buffer.from(rootRels, 'utf8') },
    { name: 'xl/workbook.xml', data: Buffer.from(workbook, 'utf8') },
    { name: 'xl/_rels/workbook.xml.rels', data: Buffer.from(wbRels, 'utf8') }
  ];
  sheets.forEach((s, i) => files.push({ name: 'xl/worksheets/sheet' + (i + 1) + '.xml', data: sheetXml(s.rows) }));
  fs.mkdirSync(path.dirname(xlsxPath), { recursive: true });
  fs.writeFileSync(xlsxPath, zipStore(files));
}

/* ===========================================================================
   六表 schema：extract(把 JS 值攤平成 rows) / rebuild(rows 重建字面值文字)
   每個 schema：{ name, jsFile, sheet, header, extract(vals)->dataRows, rebuild(dataRows)->{var:newText} }
   dataRows 不含表頭；rows() 皆以表頭名稱定位欄位（容忍使用者調欄序）。
   =========================================================================== */
function rowGetter(header) {
  // 標題格允許「第一行=欄名、換行後=中文說明」；欄位對應一律取第一行。
  const idx = {}; header.forEach((h, i) => { idx[String(h).split('\n')[0].trim()] = i; });
  return (row, name) => { const i = idx[name]; return i == null ? '' : (row[i] == null ? '' : String(row[i])); };
}

const SCHEMAS = {};

/* ---- NPC ← 各地圖 NPC pool ----
   NPC.csv 管理 NPC 基本資料與移動／攻擊三項（2026-09-29）：移動速度（米/秒 → runSpeed）、
   攻擊速度（次/秒 → atkSpeed）、攻擊距離（米 → atkRange）、視野範圍（米 → sightRanges，各類型獨立）；hpMult／atkMult／defMult 等戰鬥倍率
   仍保留在 js/data.js，不讓「表格沒有的欄位」在套用時被清掉。
   舊的 aspdMult 已被 atkSpeed 取代（絕對值，不再是倍率）；套用時一併刪除，避免兩套攻速並存。
   外觀欄沿用既有 NPC.csv 語意：舊地圖填 emoji，亡靈山脈等有獨立外觀 key 的
   NPC 填 appearance key；套用時依既有物件是否有 appearance 欄位判斷寫回位置。 */
const NPC_POOL_DEFS = [
  { zone: 'desert', varName: 'DESERT_POOL' },
  { zone: 'Icefield', varName: 'ICEFIELD_POOL' },
  { zone: 'mist_forest', varName: 'MIST_FOREST_POOL' },
  { zone: 'lava_mountain', varName: 'LAVA_MOUNTAIN_POOL' },
  { zone: 'swamp', varName: 'SWAMP_POOL' },
  { zone: 'thunder_peak', varName: 'THUNDER_PEAK_POOL' },
  { zone: 'undead_mountains', varName: 'UNDEAD_MOUNTAINS_POOL' },
  { zone: 'god_battlefield', varName: 'GOD_BATTLEFIELD_POOL' },
  { zone: 'god_chaos', varName: 'GOD_CHAOS_POOL' },
  { zone: 'god_sanctuary', varName: 'GOD_SANCTUARY_POOL' }
];

/* 「類型」欄（2026-10-13 菁英改造）：每個 NPC 四列 normal／elite／elite_adv／boss，另有封魔塔 BOSS 的 tower_boss 列。
     normal      普通敵人（基本資料只讀這一列）
     elite       菁英（體型 1.6 倍、淡藍光暈）
     elite_adv   高級菁英（體型 2.2 倍、黃色光暈）
     boss        野外 BOSS（體型 3.4 倍、光暈顏色隨屬性）
     tower_boss  封魔塔 BOSS（所屬地圖識別碼＝tower；順序＝BOSS_LIST 的順序；體型 5~7 倍）
   - 基本資料（名稱、屬性、外觀、移動／攻擊、權重）只讀 normal 列；其他類型的這些欄位是複製品，改了不會生效。
     例外：tower_boss 列沒有 normal 列，名稱、屬性、外觀、移動速度／攻擊速度／攻擊距離就讀它自己
     （2026-11-08 起封魔塔 BOSS 的攻速不再由參數表「4-高塔BOSS」各塔設定，改由這三欄逐隻設定）。
   - 技能三欄（任何非 normal 類型都可填）：
       專屬技能    Skills2 表「類別＝enemy」的群組ID（e_ 開頭），用「;」分隔；這種敵人一定會有的技能
       隨機技能下限／上限  從「隨機技能池」（Skills2 敵人技能中 pool＝random 的那些）抽幾個（含頭尾）
     （技能特效在 Skills2 表，這張表不再放特效欄。）
   - 「備註」是唯讀說明（由 Skills2 的技能資料自動產生），套用時不讀。 */
const NPC_TYPES = ['normal', 'elite', 'elite_adv', 'boss', 'tower_boss'];
const NPC_SKILL_TYPES = ['elite', 'elite_adv', 'boss', 'tower_boss'];
const NPC_TOWER_ZONE = 'tower';
const NPC_TYPE_LABEL = { normal: '普通', elite: '菁英', elite_adv: '高級菁英', boss: '野外BOSS', tower_boss: '封魔塔BOSS' };
/* 敵人技能目錄：優先讀 CSV（同一次套用若新增了技能，NPC 表可以直接引用），沒有 CSV 才讀 js/skills2.js。 */
function enemySkillCatalog() {
  const out = {};
  try {
    const rows = csvParse(readUtf8(csvPathOf('Skills2')));
    const get = rowGetter(rows[0]);
    rows.slice(1).forEach(r => {
      if (get(r, '類別').trim() !== ENEMY_CLASS) return;
      const id = get(r, '群組ID').trim();
      if (!id) return;
      let fx = {};
      try { fx = JSON.parse(get(r, '效果參數(JSON)') || '{}'); } catch (e) { /* 由 Skills2 本身的檢查報錯 */ }
      out[id] = { name: get(r, '群組名稱'), pool: fx.pool || '', desc: get(r, '效果說明模板') };
    });
    if (Object.keys(out).length) return out;
  } catch (e) { /* 沒有 CSV */ }
  if (fs.existsSync(JS.skills2)) {
    const defs = evalLiteral(extractLiteral(readUtf8(JS.skills2), 'ENEMY_SKILLS2').literal);
    Object.keys(defs).forEach(id => { out[id] = { name: defs[id].name, pool: (defs[id].fx || {}).pool || '', desc: defs[id].desc || '' }; });
  }
  return out;
}
function npcSkillNote(type, sk, catalog) {
  if (type === 'normal') return '普通攻擊，沒有特殊技能。';
  const parts = [];
  const ex = (sk && sk.ex) || [];
  if (ex.length) parts.push('專屬：' + ex.map(id => (catalog[id] ? catalog[id].name + '（' + catalog[id].desc + '）' : id)).join('；'));
  const rnd = sk && sk.rnd;
  if (rnd && rnd[1] > 0) parts.push('隨機：從隨機技能池抽 ' + (rnd[0] === rnd[1] ? rnd[0] : rnd[0] + '~' + rnd[1]) + ' 個');
  return parts.length ? NPC_TYPE_LABEL[type] + '｜' + parts.join('｜') : NPC_TYPE_LABEL[type] + '｜沒有技能';
}
/* 封魔塔 BOSS 的外觀名稱（使用者 2026-11-18）：改成新版 3D 模型（images/models/npc3d/bossN[_lvM].glb）的列，
   備註最前面寫「外觀：名稱＋第幾套材質｜」，例如 骷髏王1、樹人3；同一模型的 _lv2／_lv3 是第 2／3 套材質。 */
const NPC_MODEL_LOOK = { boss1: '骷髏王', boss2: '樹人', boss3: '雷霆巨獸', boss4: '半人馬', boss5: '鬼面', boss6: '深淵領主', boss7: '岩石怪', boss8: '石像鬼', boss9: '四足蜥蜴獸', boss10: '熔岩巨人', boss11: '炎斧魔王', boss12: '鐮刀死神', boss13: '骸骨巫妖', boss14: '深淵領主', boss15: '骸骨騎士', boss16: '冥火女妖', boss17: '鏈球魔王' };
function npcTowerImageNote(b, slot, period) {
  const floors = [slot, slot + period, slot + 2 * period].join('、');
  return '主首領第 ' + floors + ' 層共用' + (b.model3d ? '頭像、3D 模型及動作' : '頭像');
}
function npcLookNote(b) {
  const m = /npc3d\/(boss\d+)(?:_lv(\d+))?\.glb$/.exec((b && b.model3d && b.model3d.file) || '');
  return m && NPC_MODEL_LOOK[m[1]] ? '外觀：' + NPC_MODEL_LOOK[m[1]] + (m[2] || '1') + '｜' : '';
}
function npcSkillCells(sk) {
  const ex = (sk && sk.ex) || [];
  const rnd = (sk && sk.rnd) || [0, 0];
  return [ex.join(';'), rnd[1] > 0 ? numStr(rnd[0]) : '', rnd[1] > 0 ? numStr(rnd[1]) : ''];
}
/* NPC 序列幀（2026-10-31）：「站立／移動／攻擊／死亡圖像」填 images/sprites/npc/ 的檔名（不含 .png，清單在 npc.json 的 stems）。
   不是檔名的格子（舊版 emoji 寫「舊版:🐸」、封魔塔 BOSS 的靜態圖檔名）一律視為尚無序列幀；
   檔名格式正確卻不在 npc.json 就中止套用，免得拼錯字讓敵人靜靜退回 emoji。
   「圖像備註」純說明（新版正式圖像／舊版圖像、缺哪些圖），不寫回遊戲。 */
const NPC_SPRITE_ACTIONS = [['idle', '站立圖像'], ['walk', '移動圖像'], ['attack', '攻擊圖像'], ['die', '死亡圖像']];
/* NPC 各階級個別戰鬥倍率：野外四類列寫入各 NPC 的 statMults，僅乘本列所代表的階級；
   tower_boss 列乘在「4-高塔BOSS」的樓層公式上（js/formula.js bossStatsFor）。
   空白或 1＝不變（欄位不寫入）；防禦倍率同時作用於物防與魔防。
   反向匯出時各列缺省值填 1；舊的 NPC 共用 hpMult／atkMult／defMult 保留原語意。 */
const NPC_STAT_MULT_COLUMNS = [['生命倍率', 'hpMult'], ['攻擊倍率', 'atkMult'], ['防禦倍率', 'defMult'],
  ['命中倍率', 'hitMult'], ['閃避倍率', 'dodgeMult']];
const NPC_MODEL_COLUMNS = [['idle', '3D站立動作'], ['walk', '3D移動動作'], ['attack1', '3D攻擊1動作'],
  ['attack2', '3D攻擊2動作'], ['attack3', '3D攻擊3動作'], ['die', '3D死亡動作']];
function npcModelCells(entry) {
  const model = entry.model3d || {};
  return [model.file || ''].concat(NPC_MODEL_COLUMNS.map(([key]) => (model.clips || {})[key] || ''));
}
function npcModelFromRow(row, get, where) {
  const file = get(row, '3D模型').trim();
  const clips = Object.fromEntries(NPC_MODEL_COLUMNS.map(([key, label]) => [key, get(row, label).trim()]));
  if (!file) {
    if (Object.values(clips).some(Boolean)) throw new Error(where + '：填寫 3D 動作時必須指定「3D模型」');
    return null;
  }
  if (!/^images\/models\/[a-zA-Z0-9_\/-]+\.glb$/.test(file) || file.split('/').includes('..')) {
    throw new Error(where + '「3D模型」必須是 images/models/ 下的本機 GLB 路徑：' + file);
  }
  const target = path.join(ROOT, file);
  if (!fs.existsSync(target)) throw new Error(where + ' 的 3D 模型不存在：' + file);
  const bytes = fs.readFileSync(target);
  if (bytes.length < 20 || bytes.readUInt32LE(0) !== 0x46546c67 || bytes.readUInt32LE(4) !== 2) {
    throw new Error(where + ' 的 3D 模型不是有效 GLB 2：' + file);
  }
  const gltf = JSON.parse(bytes.subarray(20, 20 + bytes.readUInt32LE(12)).toString('utf8'));
  const available = new Set((gltf.animations || []).map(a => a.name));
  for (const [key, label] of NPC_MODEL_COLUMNS) {
    if ((key === 'walk' && !clips[key]) || (clips[key] && !available.has(clips[key]))) throw new Error(where + '「' + label + '」不在 GLB 動作中：' + clips[key]);
  }
  return { file, clips };
}
function npcSpriteStems() {
  const p = path.join(ROOT, 'images', 'sprites', 'npc', 'npc.json');
  return fs.existsSync(p) ? Object.keys(JSON.parse(fs.readFileSync(p, 'utf8')).stems || {}) : [];
}
function npcSpriteCells(entry) {
  const sp = entry.sprite || {};
  const old = '舊版:' + (entry.emoji || entry.appearance || '');
  /* 缺的動作寫「（缺）」讓使用者一眼看到；圖像備註是人工維護的說明（新版／舊版、缺哪些圖），由 --gen 產生的只是起始文字 */
  return NPC_SPRITE_ACTIONS.map(a => sp[a[0]] || (sp.idle ? '（缺）' : old)).concat([sp.idle ? '新版正式圖像' : '舊版圖像（emoji 備援），尚無正式圖：缺站立／移動／攻擊／死亡']);
}
SCHEMAS.NPC = {
  name: 'NPC', jsFile: 'data', sheet: 'NPC', vars: NPC_POOL_DEFS.map(d => d.varName).concat(['BOSS_LIST']),
  header: ['NPC識別碼', 'NPC名稱', '所屬地圖識別碼', '類型', '屬性', '外觀', '站立圖像', '移動圖像', '攻擊圖像', '死亡圖像', '圖像備註', '縮放比',
    '移動速度(米/秒)', '攻擊速度(次/秒)', '攻擊距離(米)', '視野範圍(米)', '魔法型（1是／0否）', '出現權重']
    .concat(NPC_STAT_MULT_COLUMNS.map(([label]) => label),
      ['專屬技能', '隨機技能下限', '隨機技能上限', '備註', '3D模型'], NPC_MODEL_COLUMNS.map(([, label]) => label)),
  extract(src) {
    const rows = [];
    const catalog = enemySkillCatalog();
    NPC_POOL_DEFS.forEach(def => {
      const pool = evalLiteral(extractLiteral(src, def.varName).literal);
      pool.forEach((entry, index) => {
        const id = entry.id || (def.zone + '_' + (index + 1));
        const base = [entry.attr || '', entry.appearance || entry.emoji || ''].concat(npcSpriteCells(entry), [numStr(entry.scale > 0 ? entry.scale : 1),
          numStr(entry.runSpeed == null ? '' : entry.runSpeed), numStr(entry.atkSpeed == null ? '' : entry.atkSpeed),
          numStr(entry.atkRange == null ? '' : entry.atkRange),
          entry.magic ? '1' : '0', numStr(entry.weight == null ? 1 : entry.weight)]);
        ['normal', 'elite', 'elite_adv', 'boss'].forEach(type => {
          const sk = type === 'normal' ? null : (entry.skills && entry.skills[type]) || null;
          const row = [id, entry.name, def.zone, type].concat(base, npcSkillCells(sk), [npcSkillNote(type, sk, catalog)]);
          row.splice(15, 0, numStr(entry.sightRanges && entry.sightRanges[type] != null ? entry.sightRanges[type] : 50));
          const mults = entry.statMults && entry.statMults[type] || {};
          row.splice(18, 0, ...NPC_STAT_MULT_COLUMNS.map(([, key]) => numStr(mults[key] == null ? 1 : mults[key])));
          rows.push(row.concat(npcModelCells(entry)));
        });
      });
    });
    const bosses = evalLiteral(extractLiteral(src, 'BOSS_LIST').literal);
    bosses.forEach((b, index) => {
      const sk = (b.skills) || null;
      rows.push([b.id || ('tower_boss_' + (index + 1)), b.name, NPC_TOWER_ZONE, 'tower_boss', b.attr || b.elem || '', b.emoji || '',
        b.img || '', b.img || '', b.img || '', b.img || '', npcTowerImageNote(b, index + 1, bosses.length), numStr(b.scale > 0 ? b.scale : 1),
        numStr(b.runSpeed == null ? '' : b.runSpeed), numStr(b.atkSpeed == null ? '' : b.atkSpeed),
        numStr(b.atkRange == null ? '' : b.atkRange), numStr(b.sightRange == null ? 50 : b.sightRange), b.elem ? '1' : '0', ''].concat(
        NPC_STAT_MULT_COLUMNS.map(([, key]) => numStr(b[key] == null ? 1 : b[key])), npcSkillCells(sk), [npcLookNote(b) + npcSkillNote('tower_boss', sk, catalog)], npcModelCells(b)));
    });
    return rows;
  },
  rebuild(dataRows, header, existingSrc) {
    if (!existingSrc) throw new Error('NPC 套用缺少 js/data.js 原始內容');
    const get = rowGetter(header);
    const rowsByZone = {};
    const oldById = {};
    const defByZone = {};
    NPC_POOL_DEFS.forEach(def => {
      rowsByZone[def.zone] = [];
      defByZone[def.zone] = def;
      const pool = evalLiteral(extractLiteral(existingSrc, def.varName).literal);
      pool.forEach((entry, index) => {
        const id = entry.id || (def.zone + '_' + (index + 1));
        oldById[id] = entry;
      });
    });
    const oldBosses = evalLiteral(extractLiteral(existingSrc, 'BOSS_LIST').literal);
    const catalog = enemySkillCatalog();
    const spriteStems = npcSpriteStems();
    const randomPoolSize = Object.keys(catalog).filter(k => catalog[k].pool === 'random').length;
    const skillsById = {};     // id → { type → { ex, rnd } }
    const sightById = {};      // 各類型列自己的視野（米），不由 normal 列覆蓋
    const statMultsById = {}; // id → type → 五倍率，各階級獨立，不由 normal 列覆蓋
    const towerRows = [];
    const seen = {};
    const lineOf = index => '第 ' + (index + 2) + ' 列';
    /* 移動／攻擊三項（normal 列與 tower_boss 列共用）：空白格＝沿用系統預設（欄位不寫入）；填了就必須是正數，
       填 0 或負數多半是誤植，寧可中止套用也不要讓敵人靜靜變成不動或不攻擊。 */
    const applyMoveAttack = (o, row, index) => {
      [['移動速度(米/秒)', 'runSpeed'], ['攻擊速度(次/秒)', 'atkSpeed'], ['攻擊距離(米)', 'atkRange']].forEach(function (pair) {
        const raw = get(row, pair[0]).trim();
        if (raw === '') { delete o[pair[1]]; return; }
        const v = toNum(raw);
        if (!(v > 0)) throw new Error('NPC ' + lineOf(index) + '「' + pair[0] + '」必須是大於 0 的數字：' + raw);
        o[pair[1]] = v;
      });
    };
    dataRows.forEach((row, index) => {
      const id = get(row, 'NPC識別碼').trim();
      if (id === '') return;
      const type = (get(row, '類型').trim().toLowerCase()) || 'normal';
      if (NPC_TYPES.indexOf(type) < 0) throw new Error('NPC ' + lineOf(index) + '的「類型」只能是 ' + NPC_TYPES.join('／') + '：' + type);
      if (seen[id + '|' + type]) throw new Error('NPC ' + lineOf(index) + '：' + id + ' 的 ' + type + ' 列重複');
      seen[id + '|' + type] = true;
      const sightRaw = get(row, '視野範圍(米)').trim();
      const sight = sightRaw === '' ? 50 : Number(sightRaw);
      if (!Number.isFinite(sight) || !(sight > 0)) throw new Error('NPC ' + lineOf(index) + '「視野範圍(米)」必須是大於 0 的有限數字：' + sightRaw);
      if (!sightById[id]) sightById[id] = {};
      sightById[id][type] = sight;
      if (type !== 'tower_boss') {
        const mults = {};
        NPC_STAT_MULT_COLUMNS.forEach(([label, key]) => {
          const raw = get(row, label).trim();
          if (raw === '' || Number(raw) === 1) return;
          const value = Number(raw), positive = key === 'hpMult' || key === 'atkMult';
          if (!Number.isFinite(value) || value < 0 || (positive && value === 0)) {
            throw new Error('NPC ' + lineOf(index) + '（' + id + ' ' + type + '）「' + label + '」必須是' + (positive ? '大於 0' : '0 以上') + '的數字：' + raw);
          }
          mults[key] = value;
        });
        if (!statMultsById[id]) statMultsById[id] = {};
        if (Object.keys(mults).length) statMultsById[id][type] = mults;
      }
      if (NPC_SKILL_TYPES.indexOf(type) >= 0) {
        const where = 'NPC ' + lineOf(index) + '（' + id + ' ' + type + '）';
        const ex = get(row, '專屬技能').split(/[;；,，\s]+/).map(t => t.trim()).filter(Boolean);
        ex.forEach(k => { if (!catalog[k]) throw new Error(where + '的專屬技能「' + k + '」不是 Skills2 表的敵人技能（類別＝enemy）'); });
        if (new Set(ex).size !== ex.length) throw new Error(where + '的專屬技能重複：' + ex.join(';'));
        const loRaw = get(row, '隨機技能下限').trim(), hiRaw = get(row, '隨機技能上限').trim();
        const lo = loRaw === '' ? 0 : toNum(loRaw), hi = hiRaw === '' ? lo : toNum(hiRaw);
        if (!(lo >= 0) || !(hi >= lo) || lo !== Math.floor(lo) || hi !== Math.floor(hi)) throw new Error(where + '的隨機技能數量要是 0 或正整數，且上限不得小於下限（目前 ' + loRaw + '~' + hiRaw + '）');
        if (hi > randomPoolSize) throw new Error(where + '的隨機技能上限 ' + hi + ' 超過隨機技能池的 ' + randomPoolSize + ' 種');
        const entry = {};
        if (ex.length) entry.ex = ex;
        if (hi > 0) entry.rnd = [lo, hi];
        if (type === 'tower_boss') towerRows.push({ id: id, row: row, index: index, skills: entry });
        else {
          if (!skillsById[id]) skillsById[id] = {};
          if (Object.keys(entry).length) skillsById[id][type] = entry;
        }
      }
      if (type !== 'normal') return;   // 基本資料只認 normal 列（tower_boss 另行處理）
      const zone = get(row, '所屬地圖識別碼').trim();
      if (!defByZone[zone]) throw new Error('NPC ' + lineOf(index) + '的地圖識別碼不存在：' + zone);
      const old = oldById[id];
      const o = old ? Object.assign({}, old) : {};
      o.id = id;
      o.name = get(row, 'NPC名稱');
      const attr = get(row, '屬性').trim();
      if (attr) o.attr = attr; else delete o.attr;
      const visual = get(row, '外觀');
      if (old && Object.prototype.hasOwnProperty.call(old, 'appearance')) {
        o.appearance = visual;
        if (!o.emoji) o.emoji = visual;
      } else {
        o.emoji = visual;
        delete o.appearance;
      }
      o.magic = toBool(get(row, '魔法型（1是／0否）'));
      o.weight = toNum(get(row, '出現權重'));
      const sprite = {};
      NPC_SPRITE_ACTIONS.forEach(a => {
        const v = get(row, a[1]).trim();
        if (!/^[a-z0-9_]+$/.test(v)) return;
        if (spriteStems.indexOf(v) < 0) throw new Error('NPC ' + lineOf(index) + '「' + a[1] + '」的圖像 ' + v + ' 不在 images/sprites/npc/npc.json（先放進圖檔並執行 tools/npc-sprites/build_npc_sprites.py）');
        sprite[a[0]] = v;
      });
      if (sprite.idle) o.sprite = sprite; else delete o.sprite;
      const model = npcModelFromRow(row, get, 'NPC ' + lineOf(index) + '（' + id + '）');
      if (model) o.model3d = model; else delete o.model3d;
      /* 縮放比：相對目前預設大小的倍數（1＝不變），NPC 所有階級共用，只認 normal 列；空白或 1 都不寫入 */
      const scaleRaw = get(row, '縮放比').trim();
      if (scaleRaw === '' || Number(scaleRaw) === 1) delete o.scale;
      else {
        const sv = Number(scaleRaw);
        if (!(sv > 0) || !Number.isFinite(sv)) throw new Error('NPC ' + lineOf(index) + '「縮放比」必須是大於 0 的數字：' + scaleRaw);
        o.scale = sv;
      }
      applyMoveAttack(o, row, index);
      delete o.aspdMult;
      delete o.eliteSkills;
      delete o.skills;
      rowsByZone[zone].push(o);
    });
    NPC_POOL_DEFS.forEach(def => rowsByZone[def.zone].forEach(o => {
      o.sightRanges = sightById[o.id];
      delete o.statMults;
      const mults = statMultsById[o.id];
      if (mults && Object.keys(mults).length) o.statMults = mults;
      const sk = skillsById[o.id];
      if (sk && Object.keys(sk).length) o.skills = sk;
    }));
    /* 封魔塔 BOSS（2026-11-08 改為每關一列）：tower_boss_N＝第 N 關，識別碼必須從 1 依序排列、不可跳號；
       列數就是一輪的關數，超過的樓層從第 1 列重新輪（js/formula.js towerBossDefFor）。站立圖像同時用於列表頭像與載入備援。 */
    if (!towerRows.length) throw new Error('NPC 表至少要有 1 列 tower_boss（封魔塔第 1 關）');
    towerRows.forEach((t, i) => {
      if (t.id !== 'tower_boss_' + (i + 1)) {
        throw new Error('NPC ' + lineOf(t.index) + '：tower_boss 列的識別碼必須依關卡順序排列，這一列應為 tower_boss_' + (i + 1) + '（目前 ' + t.id + '）');
      }
    });
    const oldBossById = {};
    oldBosses.forEach((b, i) => { oldBossById[b.id || ('tower_boss_' + (i + 1))] = b; });
    const bosses = towerRows.map((t, i) => {
      const old = oldBossById[t.id] || { name: '', emoji: '', elem: null, attr: '', img: '' };
      const b = Object.assign({}, old);
      b.id = 'tower_boss_' + (i + 1);
      b.sightRange = sightById[t.id].tower_boss;
      const name = get(t.row, 'NPC名稱'); if (name) b.name = name;
      const emoji = get(t.row, '外觀'); if (emoji) b.emoji = emoji;
      const portrait = get(t.row, '站立圖像').trim(); if (portrait) b.img = portrait;
      const attr = get(t.row, '屬性').trim(); if (attr) b.attr = attr;
      if (!b.name) throw new Error('NPC ' + lineOf(t.index) + '（' + t.id + '）缺少「NPC名稱」');
      /* 元素：魔法型＝1 的 BOSS 以「屬性」的元素魔法攻擊（js/tower.js：elem 決定魔攻與元素附傷），0＝物理 BOSS */
      b.elem = toBool(get(t.row, '魔法型（1是／0否）')) ? (b.attr || null) : null;
      const model = npcModelFromRow(t.row, get, 'NPC ' + lineOf(t.index) + '（' + t.id + '）');
      if (model) b.model3d = model; else delete b.model3d;
      const scaleRaw = get(t.row, '縮放比').trim();
      if (scaleRaw === '' || Number(scaleRaw) === 1) delete b.scale;
      else {
        const scale = Number(scaleRaw);
        if (!(scale > 0) || !Number.isFinite(scale)) throw new Error('NPC ' + lineOf(t.index) + '「縮放比」必須是大於 0 的數字：' + scaleRaw);
        b.scale = scale;
      }
      applyMoveAttack(b, t.row, t.index);   // 移動速度／攻擊速度／攻擊距離：以本列為準（js/tower.js makeBoss）
      NPC_STAT_MULT_COLUMNS.forEach(([label, key]) => {
        const raw = get(t.row, label).trim();
        if (raw === '' || Number(raw) === 1) { delete b[key]; return; }
        const v = Number(raw);   // 不用 toNum：非數字也要報出是哪一欄
        const needPositive = key === 'hpMult' || key === 'atkMult';
        if (!Number.isFinite(v) || v < 0 || (needPositive && v === 0)) {
          throw new Error('NPC ' + lineOf(t.index) + '（' + t.id + '）「' + label + '」必須是' + (needPositive ? '大於 0' : '0 以上') + '的數字：' + raw);
        }
        b[key] = v;
      });
      delete b.skills;
      if (Object.keys(t.skills).length) b.skills = t.skills;
      return b;
    });
    const out = NPC_POOL_DEFS.reduce((acc, def) => {
      if (!rowsByZone[def.zone].length) throw new Error('NPC 缺少地圖資料：' + def.zone);
      acc[def.varName] = 'var ' + def.varName + ' = [\n' +
        rowsByZone[def.zone].map(o => '  ' + jsLit(o)).join(',\n') + '\n];';
      return acc;
    }, {});
    out.BOSS_LIST = 'var BOSS_LIST = [\n' + bosses.map(o => '  ' + jsLit(o)).join(',\n') + '\n];';
    return out;
  }
};

/* ---- Gems ← GEM_TYPES ---- */
SCHEMAS.Gems = {
  name: 'Gems', jsFile: 'data', sheet: 'Gems', vars: ['GEM_TYPES'],
  // 1~10 階的能力值逐階直接寫在表上（values[0]＝1 階 … values[9]＝10 階）；不再有「基礎值／線性」公式。
  header: ['id', '名稱', 'icon圖號', '屬性桶', '屬性名稱', '百分比', '1級', '2級', '3級', '4級', '5級', '6級', '7級', '8級', '9級', '10級', '開放', '掉落等級'],
  extract(src) {
    const GEM_TYPES = evalLiteral(extractLiteral(src, 'GEM_TYPES').literal);
    return Object.keys(GEM_TYPES).map(id => {
      const g = GEM_TYPES[id];
      const vals = [];
      for (let i = 0; i < 10; i++) vals.push(numStr(g.values[i]));
      const dl = (g.dropLevels || []).map(d => '{' + d[0] + '~' + d[1] + ',' + numStr(d[2]) + '}').join('|');
      return [id, g.name, g.emoji, g.stat, g.statName, boolCell(!!g.pct)].concat(vals, [g.enabled === false ? '0' : '1', dl]);
    });
  },
  rebuild(dataRows, header) {
    const get = rowGetter(header);
    const entries = dataRows.filter(r => get(r, 'id').trim() !== '').map(r => {
      const id = get(r, 'id').trim();
      const open = get(r, '開放').trim();
      if (open !== '' && open !== '0' && open !== '1') throw new Error('Gems ' + id + '：開放只能填 1 或 0');
      const values = [];
      for (let lv = 1; lv <= 10; lv++) values.push(toNum(get(r, lv + '級')));
      const o = { name: get(r, '名稱'), emoji: get(r, 'icon圖號'), stat: get(r, '屬性桶'),
        statName: get(r, '屬性名稱'), pct: toBool(get(r, '百分比')), values: values, enabled: open !== '0' };
      /* 掉落等級：{怪物等級下限~上限,權重}|… ；空白＝所有等級都可掉（權重 1）。
         野外掉落時以擊殺怪物的等級查表，權重只決定「這次掉的寶石是哪一種」（item.js randomGemTypeForLevel）。 */
      const dlRaw = header.indexOf('掉落等級') >= 0 ? get(r, '掉落等級').trim() : '';
      if (dlRaw !== '') {
        o.dropLevels = dlRaw.split('|').map(seg => {
          const m = /^\{\s*(\d+)\s*~\s*(\d+)\s*,\s*(\d+(?:\.\d+)?)\s*\}$/.exec(seg.trim());
          if (!m) throw new Error('Gems ' + id + '：掉落等級格式應為 {1~20,0.1}|{21~100,0.2}，錯誤片段「' + seg + '」');
          const lo = Number(m[1]), hi = Number(m[2]);
          if (lo < 1 || hi < lo) throw new Error('Gems ' + id + '：掉落等級範圍需 1 ≤ 下限 ≤ 上限：「' + seg + '」');
          return [lo, hi, Number(m[3])];
        });
      }
      return '  ' + id + ': ' + jsLit(o);
    });
    return { GEM_TYPES: 'var GEM_TYPES = {\n' + entries.join(',\n') + '\n};' };
  }
};

/* ---- Talents ← TALENT_TREES ---- */
SCHEMAS.Talents = {
  name: 'Talents', jsFile: 'data', sheet: 'Talents', vars: ['TALENT_TREES'],
  noXlsxGen: true,
  header: ['類型', '轉數', 'id', '名稱', 'icon圖號', '屬性桶', '每級增加值', '威脅值', '停用', '停用原因', '升級金幣基數', '升級金幣倍率', '說明'],
  extract(src) {
    const TALENT_TREES = evalLiteral(extractLiteral(src, 'TALENT_TREES').literal);
    const rows = [];
    Object.keys(TALENT_TREES).map(Number).sort((a, b) => a - b).forEach(turn => {
      TALENT_TREES[turn].forEach(t => {
        rows.push(['轉生天賦', String(turn), t.id, t.name, t.emoji, t.stat,
          numStr(t.per), numStr(t.threat),
          t.disabled ? 'TRUE' : '', t.disabledReason || '',
          numStr(t.goldBase), numStr(t.goldGrow), t.desc]);
      });
    });
    return rows;
  },
  rebuild(dataRows, header) {
    const get = rowGetter(header);
    const trees = {};
    dataRows.forEach(r => {
      const kind = get(r, '類型').trim(); const id = get(r, 'id').trim();
      if (id === '') return;
      if (kind !== '轉生天賦') throw new Error('Talents 類型僅允許轉生天賦：' + id);
      {
        const turn = String(toNum(get(r, '轉數')));
        const o = { id: id, name: get(r, '名稱'), emoji: get(r, 'icon圖號'), stat: get(r, '屬性桶'),
          per: toNum(get(r, '每級增加值')), threat: toNum(get(r, '威脅值')),
          goldBase: toNum(get(r, '升級金幣基數')), goldGrow: toNum(get(r, '升級金幣倍率')) };
        o.desc = get(r, '說明');
        if (toBool(get(r, '停用'))) { o.disabled = true; o.disabledReason = get(r, '停用原因'); }
        (trees[turn] || (trees[turn] = [])).push(o);
      }
    });
    const turnKeys = Object.keys(trees).map(Number).sort((a, b) => a - b);
    const treeText = 'var TALENT_TREES = {\n' + turnKeys.map(turn => {
      const items = trees[turn].map(o => '    ' + jsLit(o)).join(',\n');
      return '  ' + turn + ': [\n' + items + '\n  ]';
    }).join(',\n') + '\n};';
    return { TALENT_TREES: treeText };
  }
};

/* ---- Equipment_Affix ← AFFIX_POOL + PASSIVE_POOL + GODFORGE_POOL + SCORE_WEIGHTS ----
   戰力權重（SCORE_WEIGHTS）不佔獨立列：以「戰力權重」欄放在對應詞條列上
   （2026-07-23 自主參數表「表-戰力權重」撥離；經使用者確認採欄位制避免重覆列）。
   空白＝未列入 SCORE_WEIGHTS，戰力評分以 1 計。 */
SCHEMAS.Equipment_Affix = {
  name: 'Equipment_Affix', jsFile: 'data', sheet: 'Equipment_Affix', vars: ['AFFIX_POOL', 'PASSIVE_POOL', 'GODFORGE_POOL', 'SCORE_WEIGHTS'],
  // 「出現部位」欄表頭帶多行中文說明（rowGetter 取第一行對應欄名，其餘為給使用者看的註解）
  header: ['池', 'id', '名稱', '基礎值', '每級成長', '百分比', '權重', '戰力權重', '最低稀有度',
    '出現部位\n空白＝不限（全部部位）\nweapon＝主／副武器；helmet＝頭盔\nshoulder＝肩甲；chest＝胸甲；belt＝腰帶\ngloves＝護手；wrist＝手腕；legs＝護腿\nboots＝靴子；ring＝戒指 I／II；amulet＝項鍊\nall_lock＝全鎖定（不會出現在任何裝備部位上，也不會出現在屬性面板）\n多部位用 ; 分隔，例如 ring;amulet＝戒指與項鍊',
    '每階perR', '屬性桶stats', '說明', '效果類型', '關聯技能', '限定武器類型', '效果參數JSON', '屬性投點增加值'],
  extract(src) {
    const AFFIX_POOL = evalLiteral(extractLiteral(src, 'AFFIX_POOL').literal);
    const PASSIVE_POOL = evalLiteral(extractLiteral(src, 'PASSIVE_POOL').literal);
    const GODFORGE_POOL = evalLiteral(extractLiteral(src, 'GODFORGE_POOL').literal);
    const SCORE_WEIGHTS = evalLiteral(extractLiteral(src, 'SCORE_WEIGHTS').literal);
    const rows = [];
    Object.keys(AFFIX_POOL).forEach(id => {
      const a = AFFIX_POOL[id];
      rows.push(['詞條池', id, a.name, numStr(a.base), numStr(a.lv), boolCell(!!a.pct), numStr(a.weight),
        SCORE_WEIGHTS[id] == null ? '' : numStr(SCORE_WEIGHTS[id]),
        a.minR == null ? '' : numStr(a.minR), a.slots ? joinList(a.slots) : '', '', '', '', '', '', '', '',
        a.pointValue == null ? '' : numStr(a.pointValue)]);
    });
    // 防呆：SCORE_WEIGHTS 若出現「非詞條 id」的鍵（目前沒有），仍需落表以免 round-trip 遺失
    Object.keys(SCORE_WEIGHTS).forEach(id => {
      if (!AFFIX_POOL[id]) rows.push(['戰力權重', id, id, '', '', '', '', numStr(SCORE_WEIGHTS[id]), '', '', '', '非詞條屬性的戰力權重（僅寶石等來源）。', '', '', '', '']);
    });
    Object.keys(PASSIVE_POOL).forEach(id => {
      const p = PASSIVE_POOL[id];
      rows.push(['傳奇特效', id, p.name, numStr(p.base), '', '', '', '', '', '', numStr(p.perR), '', p.desc,
        p.type || '', p.relatedSkill || '',
        p.weaponTypes ? joinList(p.weaponTypes) : '', p.fx ? JSON.stringify(p.fx) : '']);
    });
    Object.keys(GODFORGE_POOL).forEach(id => {
      const g = GODFORGE_POOL[id];
      rows.push(['神鑄特效', id, g.name, numStr(g.base), '', '', '', '', '', '', '', g.stats ? joinList(g.stats) : '', g.desc, '', '', '', '']);
    });
    rows.forEach(r => { if (r.length < this.header.length) r.push(''); });
    return rows;
  },
  rebuild(dataRows, header) {
    const get = rowGetter(header);
    const affix = [], passive = [], god = [], weights = [];
    dataRows.forEach(r => {
      const pool = get(r, '池').trim(); const id = get(r, 'id').trim();
      if (id === '') return;
      if (pool === '詞條池') {
        const o = { name: get(r, '名稱'), base: toNum(get(r, '基礎值')),
          lv: toNum(get(r, '每級成長')), pct: toBool(get(r, '百分比')), weight: toNum(get(r, '權重')) };
        if (get(r, '最低稀有度').trim() !== '') o.minR = toNum(get(r, '最低稀有度'));
        const slots = splitList(get(r, '出現部位')); if (slots.length) o.slots = slots;
        const point = get(r, '屬性投點增加值').trim();
        if (point) {
          o.pointValue = Number(point);
          if (!Number.isFinite(o.pointValue) || o.pointValue <= 0)
            throw new Error('Equipment_Affix ' + id + ' 屬性投點增加值須為正數或留白');
        }
        affix.push('  ' + id + ': ' + jsLit(o));
        // 「戰力權重」欄：空白＝不列入 SCORE_WEIGHTS（評分以 1 計）
        if (get(r, '戰力權重').trim() !== '') weights.push('  ' + id + ': ' + numStr(toNum(get(r, '戰力權重'))));
      } else if (pool === '傳奇特效') {
        const o = { name: get(r, '名稱'), desc: get(r, '說明'), base: toNum(get(r, '基礎值')), perR: toNum(get(r, '每階perR')) };
        const effectType = get(r, '效果類型').trim();
        const relatedSkill = get(r, '關聯技能').trim();
        const weaponTypes = splitList(get(r, '限定武器類型'));
        const fxText = get(r, '效果參數JSON').trim();
        if (effectType || relatedSkill || weaponTypes.length || fxText) o.legendary = true;
        if (effectType) o.type = effectType;
        if (relatedSkill) o.relatedSkill = relatedSkill;
        if (weaponTypes.length) o.weaponTypes = weaponTypes;
        if (fxText) o.fx = parseJsonCell(fxText, 'Equipment_Affix ' + id);
        passive.push('  ' + id + ': ' + jsLit(o));
      } else if (pool === '神鑄特效') {
        const o = { name: get(r, '名稱'), desc: get(r, '說明'), base: toNum(get(r, '基礎值')) };
        const stats = splitList(get(r, '屬性桶stats')); if (stats.length) o.stats = stats;
        god.push('  ' + id + ': ' + jsLit(o));
      } else if (pool === '戰力權重') {
        // 防呆列：非詞條 id 的權重（值在「戰力權重」欄）
        if (get(r, '戰力權重').trim() !== '') weights.push('  ' + id + ': ' + numStr(toNum(get(r, '戰力權重'))));
      }
    });
    return {
      AFFIX_POOL: 'var AFFIX_POOL = {\n' + affix.join(',\n') + '\n};',
      PASSIVE_POOL: 'var PASSIVE_POOL = {\n' + passive.join(',\n') + '\n};',
      GODFORGE_POOL: 'var GODFORGE_POOL = {\n' + god.join(',\n') + '\n};',
      SCORE_WEIGHTS: 'var SCORE_WEIGHTS = {\n' + weights.join(',\n') + '\n};'
    };
  }
};

/* ---- 特效欄位（2026-09-03 VFX Preset 化）----
   技能表（Skills2 每一列）六欄：施放特效／攻擊特效／飛行子彈／受擊特效／地板特效／持續場域特效；
   狀態表三欄：施加特效／持續特效／作用特效。每一格填 vfx/presets/<id>.json 的檔名（不含 .json，
   填了 .json 也接受）。留白＝這一列在該角色沒有特效；整列都留白時 JS 字面值不寫 vfx 欄位。
   JS 端的形狀：技能 sk.vfx = { cast, attack, projectile, hit, ground, field }、狀態 st.vfx = { apply, aura, tick }。
   角色語意見 docs/vfx/VFX_RUNTIME_ADAPTER.md；顯示層（js/vfx-runtime.js）只認 preset id，
   套用前會檢查檔名與已接線角色，錯誤只報告、不覆寫任何遊戲 JS。 */
const SKILL_VFX_COLUMNS = [['施放特效', 'cast'], ['攻擊特效', 'attack'], ['飛行子彈', 'projectile'], ['受擊特效', 'hit'], ['地板特效', 'ground'], ['持續場域特效', 'field']];
const STATUS_VFX_COLUMNS = [['施加特效', 'apply'], ['持續特效', 'aura'], ['作用特效', 'tick']];
function vfxIdFromCell(s) {
  const t = String(s == null ? '' : s).trim();
  return t.replace(/\.json$/i, '');
}
function vfxCells(vfx, columns) {
  return columns.map(c => (vfx && vfx[c[1]]) ? String(vfx[c[1]]) : '');
}
function vfxFromRow(get, row, columns) {
  const out = {};
  columns.forEach(c => { const id = vfxIdFromCell(get(row, c[0])); if (id) out[c[1]] = id; });
  return Object.keys(out).length ? out : null;
}

/* ---- 音效欄位（2026-11-06 技能音效）----
   Skills2 十一個音效欄與十一個特效欄一一對應：某角色的特效播出那一刻，同角色的音效跟著響
   （施放音效例外：跟著施法動作，在硬直結束時響）。本體六欄留白沿前階繼承；觸發五欄只讀本列、
   只能填在該觸發角色有接線的列（接線表同觸發特效，tools/skills2-vfx.cjs）。
   每一格填 js/sfx-synth.js 登記的音效 id。JS 端：sk.sfx／sk.triggerSfx，形狀同 vfx／triggerVfx。 */
const SKILL_SFX_COLUMNS = [['施放音效', 'cast'], ['攻擊音效', 'attack'], ['飛行音效', 'projectile'], ['受擊音效', 'hit'], ['地板音效', 'ground'], ['持續場域音效', 'field']];
const SKILL_TRIGGER_SFX_COLUMNS = [['觸發音效', 'attack'], ['觸發子彈音效', 'projectile'], ['觸發命中音效', 'hit'], ['觸發地板音效', 'ground'], ['觸發持續場域音效', 'field']];
let sfxIdCache = null;
function sfxIds() {
  if (!sfxIdCache) {
    const file = path.join(ROOT, 'js', 'sfx-synth.js');
    delete require.cache[require.resolve(file)];
    sfxIdCache = new Set(require(file).ids());
  }
  return sfxIdCache;
}
function sfxFromRow(get, row, columns) {
  const out = {};
  columns.forEach(c => { const id = String(get(row, c[0]) == null ? '' : get(row, c[0])).trim(); if (id) out[c[1]] = id; });
  return Object.keys(out).length ? out : null;
}
/* 音效名稱與觸發接線檢查：錯誤一次說清楚是哪一列、哪一欄、怎麼改 */
/* 只有音效、沒有觸發特效的觸發列（2026-11-12）：同一個事件的外觀沿用本體，只有聲音要分開。
   這些列不寫 triggerVfx，特效解析完全不受影響；程式在該事件明確讀 triggerSfx（js/skills2.js sgSfxTrigger）。 */
const SFX_ONLY_TRIGGERS = {
  'knife.3': { roles: ['hit'], note: '飛刀彈射命中（第 3 階起，含超神的彈射）只讀本列「觸發命中音效」；第一次命中仍是受擊音效。' }
};
function sfxTriggerEvent(gid, stage) {
  const ev = skills2Vfx.event(gid, stage), only = SFX_ONLY_TRIGGERS[gid + '.' + stage];
  if (!ev) return only || null;
  if (!only) return ev;
  return { roles: Array.from(new Set(ev.roles.concat(only.roles))) };
}
function validateSkillSfx(gid, stage, body, trigger) {
  const ids = sfxIds(), where = 'Skills2 ' + gid + '/' + stage;
  const check = (label, id) => {
    if (ids.has(id)) return;
    const near = Array.from(ids).filter(v => presetNameDistance(v, id) <= 2).slice(0, 3);
    throw new Error(where + '「' + label + '」＝「' + id + '」不是登記過的音效。' +
      (near.length ? '相近名稱：' + near.join('、') + '。' : '') + '可用名稱見 js/sfx-synth.js 的 RECIPES。');
  };
  SKILL_SFX_COLUMNS.forEach(([label, role]) => { if (body && body[role]) check(label, body[role]); });
  const ev = sfxTriggerEvent(gid, stage);
  SKILL_TRIGGER_SFX_COLUMNS.forEach(([label, role]) => {
    if (!trigger || !trigger[role]) return;
    if (!ev || !ev.roles.includes(role)) {
      throw new Error(where + '「' + label + '」未接線：這一列' + (ev ? '沒有這個觸發角色' : '沒有獨立觸發事件') +
        '，填了也不會響。可填的觸發音效欄：' + (ev ? SKILL_TRIGGER_SFX_COLUMNS.filter(c => ev.roles.includes(c[1])).map(c => '「' + c[0] + '」').join('、') : '無') + '。');
    }
    check(label, trigger[role]);
  });
}

function excelColumn(index) {
  let result = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) result = String.fromCharCode(65 + (n - 1) % 26) + result;
  return result;
}
function presetNameDistance(a, b) {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(next[j - 1] + 1, prev[j] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = next;
  }
  return prev[b.length];
}
/* 表格檢查與編譯分開：一次列出所有特效問題，保留原始實體列號（包括空白列）。
   不依技能名稱或 Preset 的尾碼決定接線；接線只由群組／階段／角色登錄決定。 */
function validateVfxTable(name, dataRows, header, options = {}) {
  if (name !== 'Skills2' && name !== 'Status') return [];
  const columns = name === 'Skills2' ? SKILL_VFX_COLUMNS.concat(skills2Vfx.columns) : STATUS_VFX_COLUMNS;
  const presetNames = options.presetNames || new Set(fs.readdirSync(path.join(ROOT, 'vfx', 'presets'))
    .filter(f => /\.json$/i.test(f)).map(f => f.replace(/\.json$/i, '')));
  const get = rowGetter(header), issues = [], labels = header.map(h => String(h).split('\n')[0].trim());
  dataRows.forEach((row, index) => {
    const id = get(row, name === 'Skills2' ? '群組ID' : '狀態ID').trim();
    if (!id) return;
    const tier = get(row, '階數').trim(), stage = Number(tier) >= SKILLS2_ULT_ROW_BASE ? get(row, '超神ID').trim() : tier;
    const title = get(row, name === 'Skills2' ? '階段名稱' : '狀態名稱').trim() || id;
    const rowNumber = index + (options.startRow || 2);
    const isEnemy = name === 'Skills2' && get(row, '類別').trim() === ENEMY_CLASS;   // 敵人專用技能：觸發欄當作次要角色，不看玩家技能的接線登記
    columns.forEach(([label, role]) => {
      const raw = get(row, label), preset = vfxIdFromCell(raw);
      if (!preset) return;
      const cell = excelColumn(labels.indexOf(label)) + rowNumber;
      const where = `${name}.xlsx 第${rowNumber}列「${title}」（${id}${name === 'Skills2' ? '/' + stage : ''}）\n    ${cell}「${label}」＝「${raw}」`;
      const trigger = name === 'Skills2' && skills2Vfx.columns.some(c => c[0] === label) && !isEnemy;
      if (trigger) {
        const event = skills2Vfx.event(id, stage);
        if (!event || !event.roles.includes(role)) {
          const allowed = event ? skills2Vfx.columns.filter(c => event.roles.includes(c[1])).map(c => '「' + c[0] + '」').join('、') : '無';
          issues.push(`${where}\n    原因：未接線。這個技能階段${event ? '沒有此觸發角色' : '沒有獨立觸發事件'}，改 Preset 名稱不會新增事件。\n    可用觸發欄：${allowed}。\n    修正：清除此格；本體外觀填本體欄（例如「飛行子彈」「受擊特效」），不要填入觸發欄。需要新增觸發行為時須先接線；請參照同列「特效作用說明」。`);
          return;
        }
      }
      if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(preset)) {
        issues.push(`${where}\n    原因：不是有效的 Preset 檔名。\n    修正：填 vfx/presets 內的檔名，可含 .json；不要填路徑、用途標籤或其他文字。`);
        return;
      }
      if (!presetNames.has(preset)) {
        const near = Array.from(presetNames).map(value => ({ value, distance: presetNameDistance(preset.toLowerCase(), value.toLowerCase()) }))
          .filter(v => v.distance <= Math.max(2, Math.floor(preset.length / 5))).sort((a, b) => a.distance - b.distance || a.value.localeCompare(b.value)).slice(0, 3);
        issues.push(`${where}\n    原因：找不到 vfx/presets/${preset}.json（檔名大小寫也須一致）。${near.length ? '\n    相近可用名稱：' + near.map(v => v.value).join('、') + '。' : ''}\n    修正：改成現有 Preset 檔名；合法換名可正常套用，請先保存同名 Preset 檔案。若是誤改，恢復原名稱後重新執行「套用參數.bat」。`);
      }
    });
  });
  return issues;
}

function parseJsonCell(s, label) {
  try { return JSON.parse(s); }
  catch (e) { throw new Error(label + ' JSON 解析失敗：' + e.message + '\n  內容：' + s); }
}

/* ---- Task 表的「參數定義」說明頁（xlsx 第二頁；程式不讀取，僅供編表者查閱）----
   與其他配置說明頁同慣例：內容登錄在此，--gen 重生表格時一併寫出。
   同步流程只讀第一頁（readXlsxRows 取第一張表），本頁不影響管線。 */
const TASK_GLOSSARY_ROWS = [
  ['任務表（Task）欄位與參數定義'],
  ['本頁為說明頁，程式不讀取；第一頁「Task」才是資料來源。改完存檔（Ctrl+S）後雙擊「套用參數.bat」套用，在本機遊戲頂欄點擊更新。'],
  [''],
  ['── 各欄位 ──'],
  ['順序：任務編號（1 起）。玩家依此順序逐一領取，只有當前任務可領。⚠️ 鑰匙欄：請勿變動既有列的順序值，改了會被當成新任務。'],
  ['任務說明：遊戲內顯示的任務名稱（戰鬥區快捷列與任務總覽）。'],
  ['目標類型：進度怎麼計算，見下方「目標類型」清單。'],
  ['目標參數：搭配目標類型的附加參數；多個值用直線「|」分隔，格式見各類型說明。'],
  ['目標數量：達成門檻；進度 ≥ 此值即可領取。'],
  ['獎勵類型：發什麼獎，見下方「獎勵類型」清單。'],
  ['獎勵參數：搭配獎勵類型的附加參數，格式見各類型說明。'],
  ['獎勵數量：發放數量。'],
  ['獎勵顯示：遊戲內顯示的獎勵文字。⚠️ 程式是照「獎勵類型/參數/數量」發獎，此欄只負責顯示——改數值時記得同步改這裡，否則玩家看到的和實拿的會不一致。'],
  ['備註：純說明欄，給編表的人看，不會進遊戲（也不寫回程式）。'],
  [''],
  ['── 目標類型（與目標參數格式） ──'],
  ['equipSlots＝身上部位數：計算身上滿足條件的部位數（共 13 部位；雙手武器視同佔用主手＋副手兩格）。'],
  ['　　目標參數＝最低品質|最低等級|最低強化（第三段可省略，預設0）。例：0|0＝任意裝備、2|0＝稀有(含)以上、4|50＝史詩(含)以上且裝備等級50(含)以上、0|0|10＝強化+10(含)以上。品質索引見下方對照表。'],
  ['upgradeCount＝累計強化成功次數（失敗不計）。目標參數留空。'],
  ['attributePoints＝目前有效分配的屬性投點總數；跨屬性加總，未分配點數不計，退點或重置後進度回落。目標參數留空。'],
  ['rerollCount＝累計洗煉次數（整件洗與單條洗各計 1 次）。目標參數留空。'],
  ['enchantCount＝累計附魔成功次數（被拒不計）。目標參數留空。⚠️ 附魔功能已關閉（由符文取代），目前沒有任務使用此類型。'],
  ['runeSocketCount＝累計鑲入符文的次數（成功才計；拆下再鑲會再計一次）。目標參數留空。'],
  ['composeCount＝累計寶石合成次數（「全部合成」一次合 N 組計 N）。目標參數留空。'],
  ['chestOpenCount＝累計開啟寶箱的個數（任何品質的寶箱皆算；一次開 N 個計 N）。目標參數留空。'],
  ['chestLevel＝指定寶箱目前等級（必須已解鎖）；目標參數＝Chest表寶箱編號，目標數量＝等級。例：參數1、數量20＝青銅寶箱達20級。'],
  ['relicCount＝累計獲得的遺物件數（任何遺物皆算，重複件也算；拿去升級用掉的件數不會扣回）。目標參數留空。'],
  ['socketCount＝身上目前同時鑲嵌的寶石數（拔下即減，重複拔裝不累加）。目標參數留空＝任意寶石（含融合寶石）；填寶石ID＝只計該種類，任意等級皆算，例kyanite＝藍晶石。'],
  ['skillEquipCount＝目前技能欄已裝配且可用的技能數（卸下即減，重複裝卸不累加）。目標參數留空。'],
  ['skillUpgradeCount＝累計成功升級技能次數（各階學習及終極進化學習／升級皆計；失敗、降級及切換終極選項不計；降級不扣次數）。舊存檔以目前已投入技能點數作為最低累計。目標參數留空。'],
  ['forgeParts＝所有熔爐目前已裝配的零件總數（卸下即減）。目標參數留空。'],
  ['forgePartLevel＝目前等級最高的熔爐零件是幾級（任一種零件達 N 級即可；零件等級是全域的，卸下不影響）。目標參數留空。'],
  ['ancientCount＝身上裝備的太古詞條（帶✡星）總數。目標參數留空。'],
  ['maxHp＝生命最大值（屬性面板數值；掉回門檻以下進度也會掉）。目標參數留空。'],
  ['defenseBoth＝目前穿戴方案的物理及魔法防禦都達到目標數量（取兩者較小值為進度）。目標參數留空，例數量50＝物防及魔防皆達50，下降後進度即時回落。'],
  ['stageClear＝通關指定地圖第 N 關（N＝目標數量）。目標參數＝地圖識別碼，見下方對照表。可以指定該地圖的最後一關。'],
  ['towerFloor＝高塔已通關的最高層數（N＝目標數量）。目標參數留空；層數與塔別無關（試煉/地獄/煉獄同一條層數軸）。'],
  [''],
  ['── 獎勵類型（與獎勵參數格式） ──'],
  ['gold＝金幣、scrap＝裝備碎片、essence＝附魔精華：獎勵參數留空；獎勵數量＝發放量。'],
  ['skillXp＝技能熟練度經驗：獎勵參數留空；獎勵數量＝經驗值。'],
  ['gem＝寶石：獎勵參數＝等級，或等級|寶石ID（例3|kyanite＝3級藍晶石）；省略ID時每顆種類各自隨機，獎勵數量＝顆數。'],
  ['book＝附魔書：獎勵參數＝附魔書 id（見下方對照表）；獎勵數量＝本數。⚠️ 附魔功能已關閉，附魔書不再有用，請勿再當獎勵。'],
  ['rune＝符文：獎勵參數＝符文 id（r01～r33，名稱與階數見 Runes 表）；獎勵數量＝顆數。'],
  ['equip＝裝備：獎勵參數＝品質|等級|太古數；獎勵數量＝件數。'],
  ['　　品質＝品質索引（見下方對照表）；'],
  ['　　等級＝裝備等級；填 0＝依玩家當前關卡自動決定（裝備等級以 50 關為一階：1~49 關為 1 級裝、50~99 關為 50 級裝…）；'],
  ['　　太古數＝固定太古詞條條數；整段留空＝依一般掉落規則自然擲骰。例：3|1＝獨特 1 級（太古自然擲骰）、4|50|2＝史詩 50 級固定 2 條太古。'],
  [''],
  ['── 品質索引對照 ──'],
  ['0＝普通、1＝精良、2＝稀有、3＝獨特、4＝史詩、5＝傳說、6＝神話、7＝創世、8＝神鑄創世、9＝混沌、10＝神鑄混沌'],
  [''],
  ['── 地圖識別碼對照 ──'],
  ['desert＝荒漠、Icefield＝冰原、mist_forest＝迷霧森林、lava_mountain＝熔岩山、swamp＝月影沼澤、thunder_peak＝落雷峰、undead_mountains＝亡靈山脈、god_battlefield＝太古戰場、god_chaos＝混沌界、god_sanctuary＝永恒神殿'],
  [''],
  ['── 附魔書 id 對照 ──'],
  ['fire＝火焰附魔、ice＝冰凍附魔、lightning＝閃電附魔、poison＝毒液附魔、light＝聖光附魔、dark＝暗影附魔'],
  ['fireRes＝火焰抗性、iceRes＝冰霜抗性、lightningRes＝雷電抗性、poisonRes＝劇毒抗性、lightRes＝聖光抗性、darkRes＝暗影抗性、ctrlRes＝控制抵抗'],
  ['loot＝尋寶附魔、haste＝疾行附魔、vigor＝活力附魔、clarity＝澄明附魔、focus＝專注附魔、fortune＝財運附魔、wisdom＝智慧附魔'],
  [''],
  ['── 新增／修改任務注意 ──'],
  ['1. 任務嚴格照「順序」逐一領取；新增任務請接在最後一列、給新的順序值。'],
  ['2. 玩家存檔只記「已領到第幾個」，刪除或重排既有任務會讓舊玩家的進度指到錯的任務；上線後請避免刪列與重排，要停用就把該任務改成極易達成的內容。'],
  ['3. 累計型（強化/洗煉/附魔/合成）跨任務共用同一個計數：例「強化10次」與「強化20次」共用，前者完成時後者即為 10/20。'],
  ['4. 品質/等級門檻是「以上皆可」：稀有任務穿史詩也算。'],
  ['5. 改完別忘了同步「獎勵顯示」欄的文字。'],
  ['6. 2026-09-29 移除舊版技能系統：原「學習治療技能『再生術』」與「升級防禦技能『魔法屏障』至 5 級」兩個任務已刪除，skillLevel 目標類型不再存在；玩家存檔的領取進度已由存檔遷移（legacySkillRemovalV1）平移。'],
  ['7. 2026-11-12 在原第 16、31 個任務之後插入「開啟10個寶箱」與「獲得3件遺物」：已領取進度由存檔遷移（taskInsertChestRelicV1）平移，已經走過插入點的舊玩家視同略過新任務。'],
  ['skillTier＝指定技能目前已學會的最高普通階數（不要求裝配）。目標參數＝Skills2群組ID；目標數量＝階數（1起）。例：knife搭配2＝強化飛刀、搭配3＝彈射飛刀；更高階亦符合。'],
  ['skillUlt＝指定終極進化目前生效的等級（不要求裝配）。目標參數＝群組ID:超神ID；目標數量＝最低等級。例：knife:petalStorm搭配1＝暴雨梨花；只解鎖、未學會或選擇其他進化不算。'],
  ['merchantInvitation＝神祕商人邀請券：獎勵參數留空；獎勵數量＝張數，累加至既有邀請券庫存。'],
  ['8. 2026-11-20 插入強化飛刀、彈射飛刀及暴雨梨花任務（順序5、10、27）：存檔格式2的taskInsertSkillEvolutionV1依序平移已領進度，已越過插入點者略過新任務；新局照表順序完成。']
];

/* ---- Task ← TASKS（js/data.js）主線任務表（2026-08-05 任務系統） ----
   目標類型：equipSlots（參數=最低品質|最低等級|最低強化；第三段可省略）/ attributePoints / upgradeCount / rerollCount /
   enchantCount / composeCount / chestOpenCount / chestLevel（參數=寶箱ID）/ relicCount / socketCount（參數可填寶石ID）/ forgeParts / forgePartLevel /
   skillEquipCount / skillUpgradeCount / skillTier（參數=群組ID、數量=普通階數）/
   skillUlt（參數=群組ID:超神ID、數量=最低等級）/ ancientCount / maxHp / defenseBoth（數量=雙防最低值）/ stageClear（參數=地圖識別碼）/ towerFloor。
   獎勵類型：gold / scrap / essence / skillXp / merchantInvitation（參數留空、數量=張數）/ gem（參數=寶石等級[|寶石ID]）/
   book（參數=附魔書id）/ equip（參數=品質|等級|太古數；等級 0=依當前關卡、太古空白=自然擲骰）。
   「備註」不寫回 JS。「新增說明」供任務跳轉後的箭頭框顯示，留空則不顯示。
   第二頁「參數定義」＝ TASK_GLOSSARY_ROWS（說明頁，程式不讀取）。 */
SCHEMAS.Task = {
  name: 'Task', jsFile: 'data', sheet: 'Task', vars: ['TASKS'],
  extraSheets: [{ name: '參數定義', rows: TASK_GLOSSARY_ROWS }],
  header: ['順序', '任務說明', '目標類型', '目標參數', '目標數量', '獎勵類型', '獎勵參數', '獎勵數量', '獎勵顯示', '備註', '新增說明'],
  extract(src) {
    const TASKS = evalLiteral(extractLiteral(src, 'TASKS').literal);
    return TASKS.map(t => [numStr(t.order), t.name, t.type, t.param || '', numStr(t.count),
      t.rewardType, t.rewardParam || '', numStr(t.rewardQty), t.rewardLabel || '', '', t.guideNote || '']);
  },
  rebuild(dataRows, header) {
    const get = rowGetter(header);
    const entries = dataRows.filter(r => get(r, '順序').trim() !== '').map(r => {
      const o = { order: Math.floor(toNum(get(r, '順序'))), name: get(r, '任務說明'), type: get(r, '目標類型').trim() };
      const param = get(r, '目標參數').trim(); if (param !== '') o.param = param;
      o.count = toNum(get(r, '目標數量'));
      o.rewardType = get(r, '獎勵類型').trim();
      const rp = get(r, '獎勵參數').trim(); if (rp !== '') o.rewardParam = rp;
      o.rewardQty = toNum(get(r, '獎勵數量'));
      o.rewardLabel = get(r, '獎勵顯示');
      const guideNote = get(r, '新增說明');
      if (guideNote.trim()) o.guideNote = guideNote;
      if (o.type === '') throw new Error('任務 ' + o.order + ' 缺目標類型');
      if (o.rewardType === '') throw new Error('任務 ' + o.order + ' 缺獎勵類型');
      return '  ' + jsLit(o);
    });
    return { TASKS: 'var TASKS = [\n' + entries.join(',\n') + '\n];' };
  }
};

/* ---- Status ← STATUS（js/status.js）狀態表（2026-08-11 技能及狀態改造） ----
   技能＝一次性效果、狀態＝有持續時間的效果。本表是全遊戲狀態的唯一定義來源：
   持續傷害、持續回復、控場、增益／減益的名稱、圖標、數值、持續時間與作用間隔都在這裡調。
   技能引用狀態時可覆寫「狀態傷害」與「持續時間」（保留各技能與里程碑的成長曲線），
   其餘欄位一律以本表為準。第二頁「欄位定義」＝ STATUS_GLOSSARY_ROWS（說明頁，程式不讀取）。 */
const STATUS_EFFECT_KINDS = ['dot', 'hot', 'stat', 'ctrl', 'shield'];
const STATUS_GLOSSARY_ROWS = [
  ['狀態ID'],
  ['用途：狀態的唯一識別碼，技能的「基礎fx(JSON)」以 status 陣列用這個 ID 引用；'],
  ['注意：這是鑰匙欄，改了會被當成新狀態，已引用它的技能會找不到狀態；'],
  [''],
  ['狀態名稱 / 狀態圖標'],
  ['用途：戰鬥日誌、敵我狀態列與技能說明文字顯示用；程式端不再有第二份對照表，改這裡就會全部一起改；'],
  [''],
  ['狀態分類'],
  ['buff＝增益（我方有利）；debuff＝減益（負面）；ctrl＝控場（限制行動）；'],
  ['用途：決定 UI 配色，以及「淨化」會清掉哪些狀態（只清 debuff 與 ctrl）；'],
  [''],
  ['狀態效果'],
  ['dot＝持續傷害（每次作用扣血）；'],
  ['hot＝持續回復（每秒回復最大生命%）；'],
  ['stat＝屬性增減（攻擊、防禦、閃避…）；'],
  ['ctrl＝行動限制（暈眩、減速、無敵）；'],
  ['shield＝吸收護盾（占施法者最大生命%，吃護盾效率；被打完或時間到就消失）；'],
  [''],
  ['效果鍵值'],
  ['狀態效果＝stat 時填增益鍵：atkUp/defUp/aspdUp/evasionUp/critDmgUp/blockUp/thornsUp/lootUp/penUp/atkDown/defDown 等；'],
  ['狀態效果＝ctrl 時填 stun（暈眩）/slow（減速）/invuln（無敵）；'],
  ['狀態效果＝hot 時固定填 hot；shield 時固定填 shield；dot 留空；'],
  ['注意：這是接線鍵，對應戰鬥程式讀取的欄位，不要自行改名；'],
  [''],
  ['傷害屬性'],
  ['fire＝火／ice＝冰／lightning＝雷／poison＝毒／light＝聖／dark＝暗；空白＝無屬性；'],
  ['用途：持續傷害的屬性歸屬（顯示與分類用）；'],
  [''],
  ['傷害來源'],
  ['skill＝占「施放當下的技能傷害」百分比（燃燒、流血、中毒…）；'],
  ['maxHp＝占「目標最大生命」百分比（死亡詛咒）；持續回復與護盾則是占「施法者最大生命」百分比；'],
  ['value＝直接數值（不經百分比換算）；'],
  [''],
  ['狀態傷害'],
  ['每次作用的量，依「傷害來源」解讀（skill/maxHp 填百分比數字，value 填數值）；'],
  ['狀態效果＝hot 時＝每秒回復的最大生命%；shield 時＝護盾量占最大生命%；stat／ctrl 不使用本欄；'],
  ['技能可在自己的 fx 覆寫本欄（例：火球術的燃燒 20%、隕石術的燃燒 30%）；'],
  [''],
  ['傷害上限參照 / 傷害上限倍率'],
  ['上限＝施法者的該項屬性 × 倍率（例：matk 與 6 ＝ 魔攻 ×6）；參照欄留空＝無上限；'],
  ['用途：避免「占最大生命%」型的持續傷害在高血量敵人身上暴衝；'],
  [''],
  ['效果數值'],
  ['狀態效果＝stat 時的增減幅度%（例：攻擊提升 15 ＝ 攻擊力 +15%）；dot／hot／ctrl 不使用；'],
  ['技能可在自己的 fx 覆寫本欄；'],
  [''],
  ['持續時間'],
  ['狀態生效的秒數；技能可在自己的 fx 覆寫（保留里程碑成長）；'],
  ['護盾（shield）也吃這一欄：時間到時還沒被打掉的護盾會一併消失；'],
  ['注意：控場類（暈眩、減速）的實際秒數還會再乘上控場遞減與目標韌性；'],
  [''],
  ['作用間隔時間'],
  ['持續傷害每隔幾秒結算一次（例：1 ＝ 每秒跳一次傷害）；'],
  ['0＝不分段，改為連續結算（每一幀依比例扣血）；stat／ctrl 類填 0；'],
  ['注意：狀態到期時會把不足一次間隔的餘額補跳，所以「總傷害＝狀態傷害×(持續時間÷作用間隔)」恆成立，'],
  ['　　　調整作用間隔只改變跳傷的節奏，不改變總量；'],
  [''],
  ['疊加規則 / 最大疊層'],
  ['refresh＝重新計時（後蓋前，增益的預設）；'],
  ['strongest＝取高並重新計時（目前持續傷害採用）；'],
  ['stack＝疊層：重複施加時「單層值取高、層數 +1」直到最大疊層，實際效果值＝單層值 × 層數；'],
  ['　　　　持續時間一律以最後一次施加重新計時，層數不會各自倒數；'],
  ['最大疊層＝疊加規則為 stack 時的上限（必須大於 1），其餘規則填 1；'],
  ['把任何一列的疊加規則改成 stack、最大疊層填 2 以上，該狀態立刻就會疊層，不必改程式；'],
  ['戰鬥畫面與提示框會在狀態名後面顯示「×層數」；'],
  [''],
  ['── 新增狀態注意 ──'],
  ['1. 新增一列即可新增狀態；要讓技能用到它，還要在 Skills 表該技能的「基礎fx(JSON)」加 status 引用，'],
  ['   例：{"dmgType":"magic","stat":"matk","base":300,"per":60,"status":[{"id":"burn"}]}；'],
  ['2. status 陣列可帶 dmg／dur／val 覆寫本表預設值，例 {"id":"burn","dmg":35,"dur":5}；不帶就吃本表的值；'],
  ['3. 狀態效果＝stat／ctrl 的「效果鍵值」必須是程式認得的鍵，不能自創；dot／hot 則可自由新增。'],
  [''],
  ['施加特效 / 持續特效 / 作用特效（2026-09-03 VFX Preset 化；2026-09-18 狀態的畫面只填在這裡）'],
  ['中了狀態之後長什麼樣子只填在本表，不填在 Skills2——不論哪個技能附加這個狀態，畫面都一樣；'],
  ['每一格填 VFX 編輯器存出來的 Preset 檔名（vfx/presets/<檔名>.json，不含 .json；含 .json 也接受）；'],
  ['施加特效＝狀態第一次出現在目標身上時，在身體中心播一次（重新計時／疊層不重播）；'],
  ['持續特效＝狀態存在期間掛在目標腳底循環播放、畫在角色下面（Preset 應設 loop）；照 Preset 的世界尺寸畫，編輯器看到多大遊戲就多大；'],
  ['　代表一個範圍的狀態（以玩家為中心的領域：殺神領域、火神降臨、海淵葬界…）例外：持續特效依領域的實際半徑縮放並跟著玩家走，範圍變大畫面就跟著變大；'],
  ['　這類領域狀態的持續時間填 99999＝「領域在就一直在」，實際由技能決定何時撤掉；'],
  ['作用特效＝持續傷害每跳一次在身體中心播一次（只對 dot 有意義；同一拍多個敵人會合併成一則事件）；'],
  ['留白＝該狀態沒有那一段畫面。'],
  [''],
  ['金幣加成：天使餘輝的金幣獲得加成百分比；效果數值為升級／技能熟練經驗加成百分比，持續時間為新帳號獲得後的實際秒數。'],
  ['天使餘輝只於新帳號建立時發放，離線仍計時；重登、死亡、轉生與切換戰鬥不刷新，舊帳號不補發。']
];

SCHEMAS.Status = {
  name: 'Status', jsFile: 'status', sheet: 'Status', vars: ['STATUS'],
  extraSheets: [{ name: '欄位定義', rows: STATUS_GLOSSARY_ROWS }],
  header: ['狀態ID', '狀態名稱', '狀態圖標', '狀態分類', '狀態效果', '效果鍵值', '傷害屬性', '傷害來源',
    '狀態傷害', '傷害上限參照', '傷害上限倍率', '效果數值', '持續時間', '作用間隔時間', '疊加規則', '最大疊層']
    .concat(STATUS_VFX_COLUMNS.map(c => c[0])).concat(['金幣加成', '說明']),
  extract(src) {
    const STATUS = evalLiteral(extractLiteral(src, 'STATUS').literal);
    return Object.keys(STATUS).map(id => {
      const s = STATUS[id];
      return [id, s.name, s.icon, s.kind, s.effect, s.key || '', s.elem || '', s.dmgSource || '',
        numStr(s.dmg || 0), s.capStat || '', numStr(s.capMult || 0), numStr(s.val || 0),
        numStr(s.dur || 0), numStr(s.interval || 0), s.stack || 'refresh', numStr(s.maxStacks || 1)]
        .concat(vfxCells(s.vfx, STATUS_VFX_COLUMNS)).concat([s.goldBonus === undefined ? '' : numStr(s.goldBonus), s.desc || '']);
    });
  },
  rebuild(dataRows, header) {
    const get = rowGetter(header);
    const entries = dataRows.filter(r => get(r, '狀態ID').trim() !== '').map(r => {
      const id = get(r, '狀態ID').trim();
      const effect = get(r, '狀態效果').trim();
      const key = get(r, '效果鍵值').trim();
      if (STATUS_EFFECT_KINDS.indexOf(effect) < 0) {
        throw new Error('狀態「' + id + '」的狀態效果必須是 ' + STATUS_EFFECT_KINDS.join('/') + '，目前是「' + effect + '」');
      }
      if ((effect === 'stat' || effect === 'ctrl' || effect === 'hot') && key === '') {
        throw new Error('狀態「' + id + '」的狀態效果是 ' + effect + '，必須填「效果鍵值」');
      }
      const o = {
        name: get(r, '狀態名稱'), icon: get(r, '狀態圖標'),
        kind: get(r, '狀態分類').trim() || 'debuff', effect: effect, key: key,
        elem: get(r, '傷害屬性').trim(), dmgSource: get(r, '傷害來源').trim(),
        dmg: toNum(get(r, '狀態傷害').trim() || '0'),
        capStat: get(r, '傷害上限參照').trim(), capMult: toNum(get(r, '傷害上限倍率').trim() || '0'),
        val: toNum(get(r, '效果數值').trim() || '0'),
        dur: toNum(get(r, '持續時間').trim() || '0'),
        interval: toNum(get(r, '作用間隔時間').trim() || '0'),
        stack: get(r, '疊加規則').trim() || 'refresh',
        maxStacks: toNum(get(r, '最大疊層').trim() || '1'),
        desc: get(r, '說明')
      };
      const goldBonus = get(r, '金幣加成').trim();
      if (goldBonus !== '') o.goldBonus = toNum(goldBonus);
      const statusVfx = vfxFromRow(get, r, STATUS_VFX_COLUMNS);
      if (statusVfx) o.vfx = statusVfx;
      return '  ' + id + ': ' + jsLit(o);
    });
    if (!entries.length) throw new Error('Status 表沒有任何狀態列');
    return { STATUS: 'var STATUS = {\n' + entries.join(',\n') + '\n};' };
  }
};

/* ---- Skills2 ← SKILLS2（js/skills2.js）新版主動技能群組（2026-08-13 技能改造第一批） ----
   8 群組 × 7 階；同群組前端顯示為同一個技能。每列＝一階；群組層欄位（名稱／圖標／
   range／冷卻／消耗）取自該群組「階數=1」那一列，其餘列的群組欄位僅供閱讀對照。
   「效果參數(JSON)」鍵值慣例：<鍵>＝不含升級效果的底值、<鍵>Per＝每級增量（值＝底值＋增量×等級）；
   Lv.1 就已含 1 級升級效果，底值本身不是任何實際等級會出現的數字。
   「效果說明模板」內的 {鍵} 於遊戲顯示時代入目前等級的計算值。
   第二頁「欄位定義」＝ SKILLS2_GLOSSARY_ROWS（說明頁，程式不讀取）。 */
const SKILLS2_GLOSSARY_ROWS = [
  ['群組ID'],
  ['用途：技能群組唯一識別碼（裝載欄鍵為 sg:<群組ID>、存檔等級以此為鍵）；'],
  ['注意：這是鑰匙欄，改了會被當成新群組，玩家已投資的等級會對不上；'],
  [''],
  ['階數'],
  ['1~7；第 1 階為技能本體（預設開啟 Lv.1），前一階至少 Lv.1 才可投資下一階；'],
  ['每階上限 10 級（固定，不隨轉生提高）；'],
  ['8/9/10 ＝「超神進化」（第 8 階）的三選一選項 1/2/3——不是第 8~10 階；'],
  ['　　　　玩家把前 7 階全部練滿後，只能從這三個效果裡選一個，選中的那一個可再升 10 級；'],
  ['　　　　同一個群組要嘛不填（尚未開放），要嘛三列一起填（8、9、10 缺一不可）；'],
  [''],
  ['超神ID'],
  ['只有階數 8/9/10 的列要填。程式判定用的穩定鍵（例如 phantomOcta），存檔存的是選項索引；'],
  ['注意：這是鑰匙欄，改了會讓程式找不到對應效果（引擎以此 id 判斷施放時該套哪一套規則）；'],
  ['　　　三個選項的排列順序也是鑰匙：存檔記的是索引，重新排序會讓玩家已選的效果換成別的；'],
  [''],
  ['range'],
  ['技能初始涵蓋範圍，格式為「長*寬」（米），例如 6*2；只供幾何計算，後續升級倍率／追加距離由程式套用；'],
  ['不適合矩形表示或尚未定義初始矩形的技能可留白；此欄不會寫入遊戲內說明文字；'],
  ['環繞型技能（火狩）以此欄描述單一環繞體的體積（例如 3*3），半徑取長寬較大者的一半；'],
  [''],
  ['傷害類型 / 傷害屬性'],
  ['傷害類型：phys＝物理（吃物攻與物穿）、magic＝魔法（吃魔攻與魔穿）；留白＝phys；'],
  ['傷害屬性：fire/ice/lightning/poison/light/dark/earth，本體傷害整段歸屬該屬性（吃元素抗性與屬性傷害提升）；留白＝無屬性；'],
  ['兩欄都只需填在階數=1 那一列（整個群組共用）；'],
  [''],
  ['擊中回復觸發系數'],
  ['擊中回復觸發系數：此技能命中時，吸血與吸魔「各擲一次」的觸發機率；留白＝100%（命中必定觸發）。例：50%＝命中時 50% 觸發吸血、另外 50% 觸發吸魔；'],
  ['只需填在階數=1 那一列（整個群組共用）；只影響該技能的直接命中，普通攻擊與持續傷害（DoT）維持必定觸發；'],
  [''],
  ['冷卻時間 / 施法消耗'],
  ['冷卻時間：整個群組共用（同群組是同一個技能）；只需填在階數=1 那一列，其餘列僅供對照；'],
  ['施法消耗：階數=1 那一列＝群組的施法消耗（主動技能施放時扣的魔）；'],
  ['　　　　　反擊依最高已學習階段扣魔（超神優先，不累加）；二次反擊／狂化反殺觸發時另扣該階消耗；'],
  ['　　　　　主動技能目前只讀群組值，後續列填多少都不影響施放成本；'],
  [''],
  ['效果參數(JSON)'],
  ['其餘未拆成獨立欄的數值參數；距離、間隔、長寬與角度請改右側中文欄。命名慣例：<鍵>＝不含升級效果的底值、<鍵>Per＝每級增量，值＝底值＋增量×等級；'],
  ['　　　　Lv.1 就已含 1 級升級效果（底值＋增量×1），練滿 10 級＝底值＋增量×10；底值本身不會直接出現在遊戲裡；'],
  ['常用鍵：pct＝傷害/效果百分比、chance＝機率%、add＝追加次數/目標數（小數部分以機率觸發）、'],
  ['　　　　count＝目標/次數、m＝距離（米，近戰攻擊距離=5米換算）、sec＝秒數、deg＝角度、'],
  ['　　　　dotPct＝每跳傷害%（占技能傷害）、dotSec＝持續秒數、dotGap＝作用間隔秒、'],
  ['　　　　gapPct＝間隔縮短%、times＝連擊次數、max＝連鎖上限/疊層上限、cr/cd＝爆擊率/爆擊傷害%、hits＝段數、'],
  ['　　　　mult＝倍率%（反擊·招架：格擋減傷值×此倍率）、def＝防禦降低%（破甲）、'],
  ['　　　　self＝自身損血%（血飲術反噬，占最大生命）、kill＝每擊殺追加量（狂化連殺連擊數）、'],
  ['　　　　castM＝施法距離（米，決定這個技能站多遠可以開始施放；留白＝近戰 5 米，'],
  ['　　　　　　　　高階可覆寫低階，例如殞石術把射程由 30 改成 20）、'],
  ['　　　　len/wid＝矩形場域的長與寬（米，火牆）、respawn＝場域消失後可再召喚的次數；'],
  ['　　　　rps＝每秒旋轉圈數、rings＝環繞場域的道數（火狩第 2 道在更外圈且反向旋轉）；'],
  ['注意：鍵名是程式接線，不能自創或改名；只調數字即可；'],
  ['疾風斬調整：第 1 階 castM＝起手施放距離（米），gap＝每段攻擊間隔（秒，傷害／特效同步）；'],
  ['　　　　　　第 4 階 m＝以主目標為中心的擴散搜尋半徑（米）；第 7 階 m＝月牙傷害半徑（米），特效同步等比縮放；'],
  ['　　　　　　月牙使用第 7 階 castM，可與第 1 階獨立調整。range 欄不控制疾風斬／月牙斬；'],
  [''],
  ['解鎖轉生/等級/封魔塔層級'],
  ['用途：一般階與超神進化各選項的門檻；格式「轉生次數|等級」或「轉生次數|等級|封魔塔層級」，第三段留白／省略＝無塔層限制；'],
  ['注意：留白＝無門檻；未解鎖的階一律視為 Lv.0（含第 1 階的預設開啟），已投入的等級留在存檔裡，'],
  ['　　　達到門檻就原樣回來；'],
  [''],
  ['升級金幣基數 / 升級金幣倍率'],
  ['升到下一級費用＝基數 × 倍率^目前等級（取整）；'],
  [''],
  ['效果說明模板'],
  ['遊戲內顯示的說明文字；{鍵} 會代入目前等級的計算值（鍵名同各獨立數值欄對應的 fx 鍵或「效果參數(JSON)」）。'],
  [''],
  ['施放特效 / 攻擊特效 / 飛行子彈 / 受擊特效 / 地板特效 / 持續場域特效（2026-09-03 VFX Preset 化）'],
  ['每一格填 VFX 編輯器存出來的 Preset 檔名（vfx/presets/<檔名>.json，不含 .json；含 .json 也接受）；'],
  ['每一列＝該階（或該超神選項）「引入」的特效：第 1 階那一列是技能本體，後面各階只填那一階新增的畫面'],
  ['　　（例：火球術第 1 階＝火球＋受擊、第 3 階火球爆裂＝小火球＋大爆炸、第 7 階殞石術＝隕石＋落點預警）；'],
  ['程式依事件指定的來源列取用特效；本體特效逐欄繼承，觸發特效只讀本列，詳見置頂的本體／觸發特效說明。'],
  ['施放特效＝角色身上；攻擊特效＝攻擊本體（斬弧／爆發／光束／雷柱／護罩）；飛行子彈＝會移動的東西（含環繞體）；'],
  ['受擊特效＝命中爆點；地板特效＝地面法陣、痕跡、軌道環及落點預警（舊場域設定仍相容）；持續場域特效＝雷球、龍捲風、毒霧等持續作用的本體，可固定、移動或跟隨角色，依技能範圍縮放；填 Preset 檔名，速度、持續時間、傷害間隔仍由技能參數決定。'],
  ['整列留白：技能本體沿前階繼承；附加效果不播放。整條來源都無特效時不退回舊版畫法；換外觀可在 VFX 編輯器另存新檔名再填入。'],
  [''],
  ['施放音效 / 攻擊音效 / 飛行音效 / 受擊音效 / 地板音效 / 持續場域音效，觸發音效 / 觸發子彈音效 / 觸發命中音效 / 觸發地板音效 / 觸發持續場域音效（2026-11-06 技能音效）'],
  ['與同名的特效欄一一對應：該角色的特效播出那一刻，這格的音效跟著響（例：受擊音效＝受擊特效出現時）；施放音效例外，跟著施法動作、在技能放出去那一刻響。'],
  ['填 js/sfx-synth.js 登記的音效名稱（例：fireball、meteor-fly、firepillar）。本體六欄留白沿前階繼承、超神空欄從第七階繼承；觸發五欄只讀本列，只能填在該觸發角色有接線的列。'],
  ['音效分三種：單次（命中、爆炸）；飛行（長度自動對齊飛行時間，例 meteor-fly）；循環（場域存在期間持續，例 firepillar（火龍捲），填在施放音效時播固定秒數）。'],
  ['地板／持續場域欄的單次音效預設只在場域出生時響一次；場域本身定時作用的（雷球、暴風撕裂、泥沼術）每次作用都響。敵人身上的 debuff 每跳不發聲。敵人技能列不接音效。'],
  ['飛刀第 3 階（彈射飛刀）的「觸發命中音效」＝每次彈射命中的聲音；這一列沒有觸發特效，外觀沿用本體。第一次命中仍讀「受擊音效」。']
];
/* 「冷卻時間」是群組層欄位：程式只讀階數=1 那一列，其餘列**僅供對照**，
   因此編表者可以在後續列寫自己的註記（例如各階原本設想的冷卻曲線）。
   --gen 會整份重建表格，若不特別保留就會被群組值蓋掉——沿用既有註記保留規則，
   重建時從現有 CSV 依「群組ID+階數」帶回來。
   ⚠️「施法消耗」自 2026-08-19 起改為**每階真欄位**（tiers[i].cost）：群組層仍取階數=1
   那一列（castSkill2 的施放成本），但每一列同時是該階的「觸發消耗」，被動技能（反擊）
   逐階扣魔就讀這個值。因此它不再需要 note 保留機制——值本身就在 JS 字面值裡。 */
function skills2TierNoteMap() {
  const map = {};
  try {
    const rows = csvParse(readUtf8(csvPathOf('Skills2')));
    if (!rows.length) return map;
    const idx = name => rows[0].findIndex(h => String(h).split('\n')[0].trim() === name);
    const gIdx = idx('群組ID'), tIdx = idx('階數'), cdIdx = idx('冷卻時間'), costIdx = idx('施法消耗');
    if (gIdx < 0 || tIdx < 0 || cdIdx < 0 || costIdx < 0) return map;
    rows.slice(1).forEach(r => {
      const gid = (r[gIdx] || '').trim();
      const tier = (r[tIdx] || '').trim();
      if (gid && tier) map[gid + '|' + tier] = { cd: r[cdIdx] || '', cost: r[costIdx] || '' };
    });
  } catch (e) { /* 沒有現成 CSV（首次 bootstrap）就留空 */ }
  return map;
}
/* 每階的施法消耗：新版字面值直接帶 tiers[i].cost；尚未套用過新版的舊字面值
   （只有群組層 cost）退回「現有 CSV 的註記值 → 群組值」，--gen 才不會把編表者
   已經填好的每階魔力曲線洗成同一個數字。 */
/* 超神進化（第 8 階三選一）在 Skills2 表裡的「階數」起始值：8、9、10 ＝選項 1、2、3。
   接在第 7 階之後而不是另開一張表，是因為它本來就屬於同一個技能群組的成長線，
   編表者在同一頁就能看到「這個技能練滿之後有哪三條路」。 */
const SKILLS2_ULT_ROW_BASE = 8;

function skills2TierCostCell(tier, note, groupCost) {
  if (tier && tier.cost !== undefined && tier.cost !== null) return numStr(tier.cost);
  if (note && note.cost !== '') return note.cost;
  return numStr(groupCost);
}

const skills2Geometry = require('./skills2-geometry.cjs');
const SKILLS2_GEOMETRY_COLUMNS = skills2Geometry.legacy;
function skills2OtherFx(fx) { return JSON.stringify(skills2Geometry.strip(fx)); }
function skills2GeometryCells(gid, stage, t, range) {
 const cells=skills2Geometry.extract(gid,stage,t.fx||{},range);
 return skills2Geometry.columns.map(c=>cells[c]).concat([t.desc||'']);
}
// 移除已被新格式取代的旧幾何說明；保留其餘技能／特效定義。
for (let i=SKILLS2_GLOSSARY_ROWS.length-1;i>=0;i--) {
 if (/range|castM|len\/wid|m＝距離|作用距離|每級增加（米）/.test(String(SKILLS2_GLOSSARY_ROWS[i][0]))) SKILLS2_GLOSSARY_ROWS.splice(i,1);
}
SKILLS2_GLOSSARY_ROWS.unshift(...skills2Geometry.help);

const skills2Vfx = require('./skills2-vfx.cjs');
const SKILLS2_VFX_USAGE_HELP = skills2Vfx.help;
SKILLS2_GLOSSARY_ROWS.unshift(...SKILLS2_VFX_USAGE_HELP);

/* ---- 我方狀態／敵方狀態（2026-09-18 狀態表格化）----
   每一列可填施放時對自己、命中時對敵人附加的狀態（js/skills2.js row.status = { self, enemy }）。
   格子語法：條目以「;」（或換行、全形「；」）分隔，每個條目＝狀態ID，可帶參數：
     sgGale(val=pct, dur=sec)   參數值為數字，或本列「效果參數」的鍵名（隨等級成長）
   參數：val 效果數值／dmg 狀態傷害／dur 持續秒數／gap 作用間隔／max 層數上限／chance 機率%／stacks 一次疊幾層。
   登記在 js/skills2.js SKILL2_STATUS_SLOTS 的列，前幾格是技能原有的施加點（觸發時機與數值公式由技能決定），
   其後的條目才是「附加條目」（我方＝施放時、敵方＝本技能每次命中）。本段負責解析、驗證與往返。 */
const SKILLS2_STATUS_COLUMNS = [['我方狀態', 'self'], ['敵方狀態', 'enemy']];
const SKILLS2_STATUS_PARAMS = ['val', 'dmg', 'dur', 'gap', 'max', 'chance', 'stacks'];
const SKILLS2_STATUS_SIDE_LABEL = { self: '我方', enemy: '敵方' };
const STATUS_EFFECT_LABEL = { dot: '持續傷害', hot: '持續回復', stat: '屬性增減', ctrl: '行動限制', shield: '吸收護盾' };
function skills2StatusSlots() {
  return evalLiteral(extractLiteral(readUtf8(JS.skills2), 'SKILL2_STATUS_SLOTS').literal);
}
/* 狀態表目錄（ID → 狀態效果）。--apply 時以 CSV 為準：同一次套用若新增了狀態，Skills2 可以直接引用。 */
function statusCatalog() {
  const rows = csvParse(readUtf8(csvPathOf('Status')));
  const get = rowGetter(rows[0]);
  const out = {};
  rows.slice(1).forEach(r => { const id = get(r, '狀態ID').trim(); if (id) out[id] = get(r, '狀態效果').trim(); });
  return out;
}
function skills2StatusCell(list) {
  return (list || []).map(e => {
    const params = SKILLS2_STATUS_PARAMS.filter(k => e[k] !== undefined).map(k => k + '=' + e[k]);
    return e.id + (params.length ? '(' + params.join(', ') + ')' : '');
  }).join('; ');
}
/* 解析一格。where＝錯誤訊息的位置描述；fx＝本列效果參數（驗證鍵名）；slots＝本格的登記位置。 */
function skills2StatusFromCell(value, where, fx, slots, catalog) {
  const text = String(value || '').trim();
  if (!text) return [];
  return text.split(/[;；\n]/).map(s => s.trim()).filter(Boolean).map((part, idx) => {
    const m = /^([A-Za-z_][A-Za-z0-9_]*)\s*(?:[(（]([^)）]*)[)）])?$/.exec(part);
    if (!m) throw new Error(where + '：看不懂「' + part + '」，格式是 狀態ID 或 狀態ID(參數=值, …)');
    const id = m[1];
    if (!catalog[id]) throw new Error(where + '：狀態表沒有「' + id + '」');
    const slot = slots[idx];
    if (slot && slot.effect && catalog[id] !== slot.effect) {
      throw new Error(where + '：第 ' + (idx + 1) + ' 格是「' + slot.label + '」，必須填' +
        STATUS_EFFECT_LABEL[slot.effect] + '（' + slot.effect + '）類的狀態，「' + id + '」是 ' + catalog[id]);
    }
    const entry = { id: id };
    (m[2] || '').split(/[,，]/).map(s => s.trim()).filter(Boolean).forEach(kv => {
      const p = /^([A-Za-z]+)\s*[=＝]\s*(\S+)$/.exec(kv);
      if (!p) throw new Error(where + '：「' + id + '」的參數「' + kv + '」要寫成 鍵=值');
      const key = p[1], raw = p[2];
      if (SKILLS2_STATUS_PARAMS.indexOf(key) < 0) {
        throw new Error(where + '：「' + id + '」沒有參數「' + key + '」，可用 ' + SKILLS2_STATUS_PARAMS.join('／'));
      }
      if (key === 'dmg' && slot) {
        throw new Error(where + '：第 ' + (idx + 1) + ' 格「' + slot.label + '」的傷害由技能公式計算，不能用 dmg 覆寫；請改「效果參數」');
      }
      if (/^-?\d+(?:\.\d+)?$/.test(raw)) { entry[key] = Number(raw); return; }
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(raw)) throw new Error(where + '：「' + id + '」的 ' + key + ' 要填數字或效果參數的鍵名，目前是「' + raw + '」');
      if (!fx || (fx[raw] === undefined && fx[raw + 'Per'] === undefined)) {
        throw new Error(where + '：「' + id + '」的 ' + key + '=' + raw + '，但本列效果參數沒有「' + raw + '」');
      }
      entry[key] = raw;
    });
    return entry;
  });
}
/* 說明頁：自動列出每個登記位置（改表的人要知道哪幾格是技能原有的施加點、該填什麼類型）。 */
function skills2StatusHelpRows() {
  let slots = {};
  try { slots = skills2StatusSlots(); } catch (e) { /* 首次 bootstrap 還沒有登記表 */ }
  const rows = [
    ['我方狀態 / 敵方狀態（2026-09-18 狀態表格化）'],
    ['我方狀態＝施放時套在自己身上（被動技能以觸發當作施放）；敵方狀態＝這個技能命中敵人時附加。每列只在該階有等級（超神＝選中）時生效。'],
    ['格式：狀態ID，多個以「;」分隔；可帶參數：狀態ID(參數=值, …)，例：atkDown(val=10, dur=3); stun(chance=25, dur=sec)'],
    ['參數：val 效果數值／dmg 狀態傷害／dur 持續秒數／gap 作用間隔／max 層數上限／chance 機率%／stacks 一次疊幾層；沒填的吃狀態表。'],
    ['參數值填數字＝固定值；填本列「效果參數」的鍵名（例 sec、pct）＝隨該階等級成長。'],
    ['狀態長什麼樣子（上身特效、身上的持續特效、每跳特效）一律填在 Status 表，不填在這裡。'],
    ['下列是技能原有的施加點：前幾格的觸發時機與數值由技能公式決定，格子只決定施加哪一個狀態；'],
    ['　換成別的狀態，技能後續各階（例：燃燒結束的爆燃、流血中的虛弱增傷）會跟著作用在新狀態上；'],
    ['　格子留空＝不施加；超出下列格數的條目，依上面的通用規則附加。'],
  ];
  Object.keys(slots).forEach(key => {
    const parts = key.split('.');
    const stage = /^\d+$/.test(parts[1]) ? '第 ' + parts[1] + ' 階' : '超神 ' + parts[1];
    const list = slots[key].map((s, i) => '第 ' + (i + 1) + ' 格 ' + s.label +
      (s.effect ? '〔限' + STATUS_EFFECT_LABEL[s.effect] + '〕' : '')).join('；');
    rows.push(['　' + parts[0] + ' ' + stage + '（' + SKILLS2_STATUS_SIDE_LABEL[parts[2]] + '）：' + list]);
  });
  rows.push(['']);
  return rows;
}
// 排在置頂的本體／觸發特效說明（skills2Vfx.help）之後：置頂那一段是既有的閱讀順序（tests/skills2-vfx-usage.test.cjs 守著）
SKILLS2_GLOSSARY_ROWS.splice(SKILLS2_VFX_USAGE_HELP.length, 0, ...skills2StatusHelpRows());

/* ---- 敵人專用技能（2026-10-13 菁英改造）----
   Skills2 表新增「類別」欄：留白＝玩家技能（SKILLS2）；enemy＝敵人專用技能（ENEMY_SKILLS2，js/skills2.js）。
   敵人列只有一階（階數＝1），沿用同一批欄位：
     群組ID／群組名稱／群組圖標／傷害類型／傷害屬性／冷卻時間（單一數字，或「最短~最長」秒）／效果參數(JSON)／效果說明模板
     十一個特效欄（本體六欄＋觸發五欄）＝這個技能各個畫面角色用的 Preset，角色語意見「欄位定義」頁。
   範圍、速度、間隔填在範圍用途欄（2026-10-21，接線見 tools/skills2-geometry.cjs 的 enemyRoutes），其餘參數留在 JSON；
   距離一律用「米」、時間用「秒」（引擎換算成座標單位）。解鎖、金幣欄敵人列不使用。 */
const ENEMY_CLASS = 'enemy';
const ENEMY_VFX_ROLES = SKILL_VFX_COLUMNS.concat(skills2Vfx.columns);   // 本體六欄＋觸發五欄（敵人列全部可填，不受玩家技能接線限制）
function parseEnemyCd(raw, where) {
  const t = String(raw == null ? '' : raw).trim();
  const m = /^([0-9]+(?:[.][0-9]+)?)(?:[ ]*[~～-][ ]*([0-9]+(?:[.][0-9]+)?))?$/.exec(t);
  if (!m) throw new Error(where + '：冷卻時間要填數字或「最短~最長」，目前是「' + t + '」');
  const a = Number(m[1]), b = m[2] === undefined ? a : Number(m[2]);
  if (b < a) throw new Error(where + '：冷卻時間的最長不得小於最短');
  return [a, b];
}
function enemyCdCell(cd) {
  if (!Array.isArray(cd)) return '';
  return cd[0] === cd[1] ? numStr(cd[0]) : numStr(cd[0]) + '~' + numStr(cd[1]);
}
function enemyRowFromDef(gid, d) {
  const roles = SKILL_VFX_COLUMNS.map(c => (d.vfx && d.vfx[c[1]]) || '')
    .concat(skills2Vfx.columns.map(c => (d.triggerVfx && d.triggerVfx[c[1]]) || ''));
  return { gid, d, roles };
}
function enemyDefFromRow(get, r, gid, catalog) {
  const where = 'Skills2 敵人技能「' + gid + '」';
  const fxRaw = get(r, '效果參數(JSON)').trim();
  let fx;
  try { fx = fxRaw ? JSON.parse(fxRaw) : {}; }
  catch (e) { throw new Error(where + '「效果參數(JSON)」解析失敗：' + e.message); }
  if (!fx.arch) throw new Error(where + '「效果參數(JSON)」缺 arch（行為原型）');
  if (fx.pool !== 'random' && fx.pool !== 'exclusive') throw new Error(where + '「效果參數(JSON)」的 pool 只能是 random（隨機技能池）或 exclusive（專屬技能）');
  /* 範圍、速度、間隔填在表格欄位（2026-10-21），併回引擎參數；接線與「留在 JSON 的原因」見 tools/skills2-geometry.cjs 的 enemyRoutes。 */
  try { fx = skills2Geometry.enemyApply(gid, fx, label => get(r, label)); }
  catch (e) { throw new Error(where + '：' + e.message); }
  const dmgType = get(r, '傷害類型').trim();
  if (dmgType && !/^(phys|magic)$/.test(dmgType)) throw new Error(where + '：傷害類型只能是 phys 或 magic');
  const d = { name: get(r, '群組名稱'), emoji: get(r, '群組圖標') };
  if (dmgType) d.dmgType = dmgType;
  const elem = get(r, '傷害屬性').trim();
  if (elem) d.elem = elem;
  const cd = get(r, '冷卻時間').trim();
  if (cd !== '') d.cd = parseEnemyCd(cd, where);
  d.fx = fx;
  /* fx.presets＝這個技能額外用到的 Preset（例如飛彈的四種顏色）：一樣要檢查檔案存在，並由預載清單帶進顯示層。 */
  if (fx.presets !== undefined) {
    if (!Array.isArray(fx.presets)) throw new Error(where + '：fx.presets 要是 Preset 名稱的陣列');
    const have = new Set(fs.readdirSync(path.join(ROOT, 'vfx', 'presets')).filter(x => x.slice(-5) === '.json').map(x => x.slice(0, -5)));
    fx.presets.forEach(id => { if (!have.has(id)) throw new Error(where + '：fx.presets 的「' + id + '」找不到 vfx/presets/' + id + '.json'); });
  }
  const vfx = vfxFromRow(get, r, SKILL_VFX_COLUMNS);
  if (vfx) d.vfx = vfx;
  const tv = vfxFromRow(get, r, skills2Vfx.columns);
  if (tv) d.triggerVfx = tv;
  /* 敵人技能尚未接音效：填了不會響，直接拒絕，免得以為生效 */
  const enemySfx = sfxFromRow(get, r, SKILL_SFX_COLUMNS.concat(SKILL_TRIGGER_SFX_COLUMNS.map(c => [c[0], 'trigger-' + c[1]])));
  if (enemySfx) throw new Error(where + '：敵人技能沒有接音效，請清除音效欄（' + Object.keys(enemySfx).join('、') + '）');
  /* 狀態欄（2026-10-14）：我方狀態＝施放者自己身上的狀態（護盾、狂暴…）；敵方狀態＝玩家身上的狀態（詛咒…）。
     狀態長什麼樣子（上身、持續、作用特效）只寫在 Status 表。 */
  const status = {};
  SKILLS2_STATUS_COLUMNS.forEach(([label, side]) => {
    const list = skills2StatusFromCell(get(r, label), where + '「' + label + '」', fx, [], catalog || {});
    if (list.length) status[side] = list;
  });
  if (Object.keys(status).length) d.status = status;
  d.desc = get(r, '效果說明模板');
  return d;
}

/* 欄位定義頁的「敵人專用技能」說明（排在最後，不動前面既有的閱讀順序）。 */
SKILLS2_GLOSSARY_ROWS.push(
  [''],
  ['── 敵人專用技能（2026-10-13；「類別」欄＝enemy 的列）──'],
  ['類別留白＝玩家技能；填 enemy＝敵人專用技能，只給菁英、高級菁英、野外 BOSS、封魔塔 BOSS 使用，不會出現在玩家的技能欄。群組ID 一律 e_ 開頭，只有一階（階數＝1）。'],
  ['敵人技能的來源與用法在 NPC 表：「專屬技能」填這裡的群組ID（這種敵人一定會有）；「隨機技能下限／上限」是從「隨機技能池」（效果參數 pool＝random 的那些）抽幾個。'],
  ['冷卻時間：填一個秒數，或「最短~最長」（例 3~6＝每次施放後隨機等 3 到 6 秒）；被動技能留白。傷害類型 phys／magic、傷害屬性沿用玩家技能的寫法。'],
  ['範圍、速度、間隔填在表格欄位（2026-10-21）：傷害範圍、狀態／控制範圍、生成位置範圍、碰撞體尺寸、飛行距離、生成／環間間距、拋物線高度、每秒半徑擴張、每段或每跳間隔、飛行子彈速度。'],
  ['　單位同欄名（米、秒、米／秒），敵人只有一階所以只填底值（不收「,每級增量」）；長*寬的欄位填 18*3.9。每個技能用哪幾欄、各代表什麼，見 tools/skills2-geometry.cjs 的 enemyRoutes；填了沒接線的欄位、或 JSON 裡還留著已接線的鍵，都會拒絕匯入。'],
  ['效果參數(JSON)：只放表格沒有對應欄位的參數（距離用「米」、時間用「秒」）。共通鍵：pool（random 隨機技能池／exclusive 專屬）、arch（行為原型，程式裡有對應才有效）、kind（active 主動／passive 被動）、color（光環與日誌用色）、'],
  ['　dmg（傷害倍率，乘敵人攻擊力）、warn（預警秒數）、life／dur（持續秒數）、repo（1＝施放前先跑位）、needs（group＝需要同群夥伴才有意義，單獨一隻的 BOSS 抽不到）。其餘鍵依 arch 而不同，見 js/elite.js 與 docs/ELITE_AFFIXES.md。'],
  ['特效欄位（敵人列十一欄全可填，檢查只看 Preset 檔案存在）：施放特效＝施法者身上；攻擊特效＝爆發／落點；飛行子彈＝彈體本身；受擊特效＝玩家被打中；'],
  ['　地板特效＝預警圈／地面標記；持續場域特效＝持續存在的場域本體；觸發特效／觸發子彈／觸發命中特效／觸發地板特效／觸發持續場域特效＝第二層（各技能怎麼用見該列「效果說明模板」與 docs/ELITE_AFFIXES.md）。'],
  ['敵人技能的特效不要和玩家技能相同：同形態時也要換顏色（敵人專用 Preset 以 en- 開頭，見 tools/vfx/authoring/author/enemy-skills.cjs）。額外用到的 Preset（例如飛彈的四種顏色）填在效果參數的 presets 陣列。'],
  ['我方狀態／敵方狀態（敵人列也能填）：我方狀態＝施放者自己身上的狀態（例：護盾→eInvuln）；敵方狀態＝玩家身上的狀態（例：衰弱詛咒→eCurse）。格式同玩家技能（狀態ID，可帶 dur 等參數）。狀態上身、持續、作用的畫面一律填在 Status 表，不填在這裡。'],
  ['這些列的解鎖、金幣欄不使用（留白）。']
);

function skills2UnlockCell(unlock) {
  if (!unlock) return '';
  return numStr(unlock.reinc || 0) + '|' + numStr(unlock.lv || 0) +
    (unlock.tower != null ? '|' + numStr(unlock.tower) : '');
}

SCHEMAS.Skills2 = {
  name: 'Skills2', jsFile: 'skills2', sheet: 'Skills2', vars: ['SKILLS2', 'ENEMY_SKILLS2'],
  extraSheets: [{ name: '欄位定義', rows: SKILLS2_GLOSSARY_ROWS }],
  /* 「階數」8／9／10 ＝ 超神進化（第 8 階）的三選一選項 1／2／3（2026-08-19）。
     它不是 tiers 的第 8~10 個元素，回寫時進 g.ult[0..2]（見 rebuild）；
     「超神ID」欄只有這三列要填，是程式判定用的穩定鍵（存檔存索引、程式判 id）。 */
  header: ['群組ID', '群組名稱', '群組圖標', '傷害類型', '傷害屬性', '冷卻時間', '施法消耗', '階數',
    '解鎖轉生/等級/封魔塔層級', '階段名稱',
    '效果參數(JSON)', '升級金幣基數', '升級金幣倍率', '效果說明模板']
    .concat(SKILL_VFX_COLUMNS.map(c => c[0])).concat(['超神ID'])
    .concat(skills2Geometry.columns).concat(['作用方式與距離用途（唯讀說明）']).concat(skills2Vfx.columns.map(c=>c[0]))
    .concat(SKILL_SFX_COLUMNS.map(c => c[0])).concat(SKILL_TRIGGER_SFX_COLUMNS.map(c => c[0])).concat([skills2Vfx.noteColumn])
    .concat(SKILLS2_STATUS_COLUMNS.map(c => c[0])).concat(['類別', '擊中回復觸發系數']),
  extract(src) {
    const SKILLS2 = evalLiteral(extractLiteral(src, 'SKILLS2').literal);
    const notes = skills2TierNoteMap();
    const rows = [];
    Object.keys(SKILLS2).forEach(gid => {
      const g = SKILLS2[gid];
      (g.tiers || []).forEach((t, i) => {
        // 階數 1 是權威（回寫 JS 只讀這一列）；其餘列若表上原本就有註記值就保留
        const note = i > 0 ? notes[gid + '|' + String(i + 1)] : null;
        rows.push([gid, g.name, g.emoji, g.dmgType || '', g.elem || '',
          (note && note.cd !== '') ? note.cd : numStr(g.cd),
          skills2TierCostCell(t, note, g.cost), String(i + 1),
          skills2UnlockCell(t.unlock), t.name,
          skills2OtherFx(t.fx || {}), numStr(t.goldBase || 0), numStr(t.goldGrow || 1), t.desc || '']
          .concat(vfxCells(t.vfx, SKILL_VFX_COLUMNS)).concat(['']).concat(skills2GeometryCells(gid,String(i+1),t,g.range)).concat(vfxCells(t.triggerVfx,skills2Vfx.columns))
          .concat(vfxCells(t.sfx, SKILL_SFX_COLUMNS)).concat(vfxCells(t.triggerSfx, SKILL_TRIGGER_SFX_COLUMNS)).concat([skills2Vfx.note(gid,String(i+1))])
          .concat(SKILLS2_STATUS_COLUMNS.map(c => skills2StatusCell(t.status && t.status[c[1]]))).concat(['', i === 0 && g.drainPct !== undefined ? numStr(g.drainPct) + '%' : '']));
      });
      // 超神進化三選一：階數固定接在各階之後（SKILLS2_ULT_ROW_BASE + 選項索引）
      (g.ult || []).forEach((o, i) => {
        const note = notes[gid + '|' + String(SKILLS2_ULT_ROW_BASE + i)];
        rows.push([gid, '', '', '', '',
          (note && note.cd !== '') ? note.cd : '',
          skills2TierCostCell(o, note, g.cost), String(SKILLS2_ULT_ROW_BASE + i),
          skills2UnlockCell(o.unlock), o.name,
          skills2OtherFx(o.fx || {}), numStr(o.goldBase || 0), numStr(o.goldGrow || 1), o.desc || '']
          .concat(vfxCells(o.vfx, SKILL_VFX_COLUMNS)).concat([o.id || '']).concat(skills2GeometryCells(gid,o.id,o)).concat(vfxCells(o.triggerVfx,skills2Vfx.columns))
          .concat(vfxCells(o.sfx, SKILL_SFX_COLUMNS)).concat(vfxCells(o.triggerSfx, SKILL_TRIGGER_SFX_COLUMNS)).concat([skills2Vfx.note(gid,o.id)])
          .concat(SKILLS2_STATUS_COLUMNS.map(c => skills2StatusCell(o.status && o.status[c[1]]))).concat(['', '']));
      });
    });
    let enemyDefs = {};
    try { enemyDefs = evalLiteral(extractLiteral(src, 'ENEMY_SKILLS2').literal); } catch (e) { /* 尚未建立敵人技能表 */ }
    const header = this.header;
    Object.keys(enemyDefs).forEach(gid => {
      const d = enemyDefs[gid];
      const split = skills2Geometry.enemyExtract(gid, d.fx || {});
      const byName = { '群組ID': gid, '類別': ENEMY_CLASS, '群組名稱': d.name, '階段名稱': d.name, '群組圖標': d.emoji, '傷害類型': d.dmgType || '', '傷害屬性': d.elem || '',
        '冷卻時間': enemyCdCell(d.cd), '階數': '1', '效果參數(JSON)': JSON.stringify(split.fx), '效果說明模板': d.desc || '' };
      Object.keys(split.cells).forEach(label => { if (split.cells[label] !== '') byName[label] = split.cells[label]; });
      SKILL_VFX_COLUMNS.forEach(c => { byName[c[0]] = (d.vfx && d.vfx[c[1]]) || ''; });
      skills2Vfx.columns.forEach(c => { byName[c[0]] = (d.triggerVfx && d.triggerVfx[c[1]]) || ''; });
      SKILLS2_STATUS_COLUMNS.forEach(c => { byName[c[0]] = skills2StatusCell(d.status && d.status[c[1]]); });
      rows.push(header.map(h => (byName[h] === undefined ? '' : byName[h])));
    });
    return rows;
  },
  rebuild(dataRows, header) {
    const get = rowGetter(header);
    for(const [label] of skills2Vfx.columns) if(!header.includes(label)) throw Error('Skills2 缺少新版觸發欄「'+label+'」，請先遷移 Excel');
    /* 音效欄缺欄就整批拒絕：舊表照套會把所有技能音效清空 */
    for(const [label] of SKILL_SFX_COLUMNS.concat(SKILL_TRIGGER_SFX_COLUMNS)) if(!header.includes(label)) throw Error('Skills2 缺少音效欄「'+label+'」，請換成新版 Skills2.xlsx');
    for(const label of ['特殊效果','特殊用途特效','特效用途特效']) if(header.includes(label)) throw Error('Skills2 舊用途欄尚未遷移：'+label);
    const groups = {};
    const order = [];
    /* 狀態欄是必要欄：舊格式的表沒有這兩欄，照舊套用會把所有技能附加的狀態清空（流血、燃燒…全部失效），
       所以缺欄就整批拒絕，請先換成新版 Excel。 */
    const missingStatus = SKILLS2_STATUS_COLUMNS.map(c => c[0]).filter(c => !header.map(h => String(h).split('\n')[0].trim()).includes(c));
    if (missingStatus.length) throw new Error('Skills2 表缺少「' + missingStatus.join('」「') + '」欄（舊格式），請先換成新版 Skills2.xlsx');
    const statusSlots = skills2StatusSlots();
    const catalog = statusCatalog();
    const seenSlotRows = {};
    const enemyGroups = {};
    const enemyOrder = [];
    dataRows.filter(r => get(r, '群組ID').trim() !== '').forEach(r => {
      const gid = get(r, '群組ID').trim();
      const klass = get(r, '類別').trim();
      if (klass !== '' && klass !== ENEMY_CLASS) throw new Error('Skills2 群組「' + gid + '」的「類別」只能留白（玩家技能）或 enemy（敵人專用）：' + klass);
      if (klass === ENEMY_CLASS) {
        if (enemyGroups[gid]) throw new Error('Skills2 敵人技能「' + gid + '」重複');
        if (!/^e_[A-Za-z0-9_]+$/.test(gid)) throw new Error('Skills2 敵人技能的群組ID要以 e_ 開頭（例：e_firechain）：' + gid);
        enemyGroups[gid] = enemyDefFromRow(get, r, gid, catalog);
        enemyOrder.push(gid);
        return;
      }
      const tierIdx = Math.floor(toNum(get(r, '階數')));
      if (!(tierIdx >= 1)) throw new Error('Skills2 群組「' + gid + '」有一列缺「階數」');
      if (!groups[gid]) {
        // 鍵的順序＝回寫 JS 字面值的欄位順序，須與手寫時一致（留白的欄位稍後移除）
        groups[gid] = { name: '', emoji: '', range: '', dmgType: '', elem: '', cd: 0, cost: 0, tiers: [], ult: [] };
        order.push(gid);
      }
      if (tierIdx === 1) {
        groups[gid].name = get(r, '群組名稱');
        groups[gid].emoji = get(r, '群組圖標');
        groups[gid].range = get(r, 'range').trim();
        if (groups[gid].range && !/^\d+(?:\.\d+)?\s*\*\s*\d+(?:\.\d+)?$/.test(groups[gid].range)) {
          throw new Error('Skills2 群組「' + gid + '」的 range 必須是「長*寬」（例如 6*2）');
        }
        groups[gid].dmgType = get(r, '傷害類型').trim();
        groups[gid].elem = get(r, '傷害屬性').trim();
        if (groups[gid].dmgType && !/^(phys|magic)$/.test(groups[gid].dmgType)) {
          throw new Error('Skills2 群組「' + gid + '」的傷害類型只能是 phys 或 magic（留白＝phys）');
        }
        groups[gid].cd = toNum(get(r, '冷卻時間'));
        groups[gid].cost = toNum(get(r, '施法消耗'));
        /* 擊中回復觸發系數：此技能命中時，吸血、吸魔「各自」擲一次的觸發機率（%）；留白＝100%（必定觸發）。
           只讀階數=1 那一列（群組共用）；可寫 50 或 50%。 */
        const drainRaw = header.indexOf('擊中回復觸發系數') >= 0 ? get(r, '擊中回復觸發系數').trim().replace(/[%％]$/, '').trim() : '';
        if (drainRaw !== '') {
          const dv = Number(drainRaw);
          if (!Number.isFinite(dv) || dv < 0 || dv > 100) throw new Error('Skills2 群組「' + gid + '」的「擊中回復觸發系數」必須是 0～100 的百分比（例：50%），目前是「' + get(r, '擊中回復觸發系數') + '」');
          groups[gid].drainPct = dv;
        }
      }
      const fxRaw = get(r, '效果參數(JSON)').trim();
      let fx;
      try { fx = fxRaw ? JSON.parse(fxRaw) : {}; }
      catch (e) { throw new Error('Skills2 群組「' + gid + '」第 ' + tierIdx + ' 階「效果參數(JSON)」解析失敗：' + e.message); }
      if (header.includes(skills2Geometry.labels.damage)) {
        const missing=skills2Geometry.columns.filter(c=>!header.includes(c));
        if(missing.length)throw new Error('Skills2範圍v2缺少欄位：'+missing.join('、'));
        const obsolete=['range',...SKILLS2_GEOMETRY_COLUMNS.map(c=>c[0])].filter(c=>!skills2Geometry.columns.includes(c)&&header.includes(c));
        if(obsolete.length)throw new Error('Skills2不可混用新舊範圍欄：'+obsolete.join('、'));
        const keys=[...skills2Geometry.spatialKeys,'gap','deg','speed'];
        const duplicated=Object.keys(fx).filter(k=>keys.includes(k)||keys.some(base=>k===base+'Per'));
        if(duplicated.length)throw new Error('Skills2幾何參數請填用途欄，不可重複填JSON：'+duplicated.join(','));
        const geo=skills2Geometry.apply(gid,tierIdx>=8?get(r,'超神ID').trim():String(tierIdx),fx,label=>get(r,label));
        fx=geo.fx;
        if (tierIdx===1) groups[gid].range=geo.range||'';
      } else {
      SKILLS2_GEOMETRY_COLUMNS.forEach(([label, key]) => {
        if (!header.includes(label)) return; // 舊格式相容
        const raw = get(r, label).trim();
        delete fx[key];
        if (raw === '') return;
        const value = Number(raw);
        if (key === 'speed' && !(value > 0)) {
          throw new Error('Skills2 '+gid+' 第 '+tierIdx+' 階「'+label+'」必須大於零');
        }
        if (!Number.isFinite(value) || (!key.endsWith('Per') && value < 0)) {
          throw new Error('Skills2 '+gid+' 第 '+tierIdx+' 階「'+label+'」必須是有效數字（底值不得小於零）');
        }
        fx[key] = value;
      });
      }
      /* 同時接受使用者 Excel 的「封魔塔等級」命名與舊版兩段欄名。 */
      const unlockRaw = get(r, '解鎖轉生/等級/封魔塔層級').trim() ||
        get(r, '解鎖轉生/等級/封魔塔等級').trim() || get(r, '解鎖轉生/等級').trim();
      let unlock = null;
      if (unlockRaw) {
        const m = /^(\d+)\s*\|\s*(\d+)(?:\s*\|\s*(\d*))?$/.exec(unlockRaw);
        if (!m) {
          throw new Error('Skills2 群組「' + gid + '」第 ' + tierIdx +
            ' 階的「解鎖轉生/等級/封魔塔層級」必須是「轉生次數|等級」或「轉生次數|等級|封魔塔層級」（例如 10|50|80），目前是「' + unlockRaw + '」');
        }
        unlock = { reinc: Number(m[1]), lv: Number(m[2]) };
        if (m[3]) unlock.tower = Number(m[3]);
      }
      /* 每階的施法消耗供最高階基本消耗及追加效果使用；留白／0 不寫進字面值，
         讓「這一階不耗魔」在程式端就是「沒有這個欄位」。 */
      const tierCost = toNum(get(r, '施法消耗'));
      /* 特效欄位（五欄）：這一階／這一個超神選項引入的特效；整列留白就不寫 vfx。 */
      const tierVfx = vfxFromRow(get, r, SKILL_VFX_COLUMNS);
      /* 我方狀態／敵方狀態：整列都空就不寫 status。 */
      const stageKey = tierIdx >= SKILLS2_ULT_ROW_BASE ? get(r, '超神ID').trim() : String(tierIdx);
      const triggerVfx = vfxFromRow(get,r,skills2Vfx.columns);
      skills2Vfx.validate(gid,stageKey,triggerVfx);
      const tierSfx = sfxFromRow(get, r, SKILL_SFX_COLUMNS);
      const triggerSfx = sfxFromRow(get, r, SKILL_TRIGGER_SFX_COLUMNS);
      validateSkillSfx(gid, stageKey, tierSfx, triggerSfx);
      const triggerData = skills2Vfx.event(gid,stageKey)
        ? Object.assign({triggerVfx:triggerVfx || {}}, triggerSfx ? {triggerSfx:triggerSfx} : null)
        : (triggerSfx && SFX_ONLY_TRIGGERS[gid + '.' + stageKey] ? {triggerSfx:triggerSfx} : null);   // 只有音效的觸發列不寫 triggerVfx
      const sfxData = tierSfx ? { sfx: tierSfx } : null;
      const status = {};
      SKILLS2_STATUS_COLUMNS.forEach(([label, side]) => {
        const where = 'Skills2 ' + gid + ' ' + (tierIdx >= SKILLS2_ULT_ROW_BASE ? '超神 ' + stageKey : '第 ' + tierIdx + ' 階') + '「' + label + '」';
        seenSlotRows[gid + '.' + stageKey + '.' + side] = true;
        const list = skills2StatusFromCell(get(r, label), where, fx, statusSlots[gid + '.' + stageKey + '.' + side] || [], catalog);
        if (list.length) status[side] = list;
      });
      const tierStatus = Object.keys(status).length ? { status: status } : null;
      /* 階數 >= 8：超神進化的三選一選項（不是第 8~10 階）。
         欄位順序須與手寫字面值一致：id／name／cost／fx／goldBase／goldGrow／desc（／vfx）。 */
      if (tierIdx >= SKILLS2_ULT_ROW_BASE) {
        const ultIdx = tierIdx - SKILLS2_ULT_ROW_BASE;
        const ultId = get(r, '超神ID').trim();
        if (!ultId) {
          throw new Error('Skills2 群組「' + gid + '」階數=' + tierIdx + '（超神進化）缺「超神ID」');
        }
        groups[gid].ult[ultIdx] = Object.assign({
          id: ultId, name: get(r, '階段名稱'), cost: tierCost, fx: fx,
          goldBase: toNum(get(r, '升級金幣基數')), goldGrow: toNum(get(r, '升級金幣倍率')),
          desc: get(r, '效果說明模板')
        }, unlock ? { unlock } : null, tierVfx ? { vfx: tierVfx } : null, sfxData, triggerData, tierStatus);
        return;
      }
      groups[gid].tiers[tierIdx - 1] = Object.assign(
        { name: get(r, '階段名稱') },
        unlock ? { unlock } : null,
        tierCost > 0 ? { cost: tierCost } : null,
        {
          fx,
          goldBase: toNum(get(r, '升級金幣基數')), goldGrow: toNum(get(r, '升級金幣倍率')),
          desc: get(r, '效果說明模板')
        },
        tierVfx ? { vfx: tierVfx } : null, sfxData, triggerData, tierStatus);
    });
    // 登記表（js/skills2.js SKILL2_STATUS_SLOTS）指到的列必須存在：打錯鍵的位置會永遠讀不到狀態
    Object.keys(statusSlots).forEach(key => {
      if (!seenSlotRows[key]) throw new Error('SKILL2_STATUS_SLOTS 的「' + key + '」在 Skills2 表找不到對應的列');
    });
    order.forEach(gid => {
      const g = groups[gid];
      if (!g.tiers.length) throw new Error('Skills2 群組「' + gid + '」沒有任何階');
      g.tiers.forEach((t, i) => { if (!t) throw new Error('Skills2 群組「' + gid + '」缺第 ' + (i + 1) + ' 階'); });
      if (!g.name) throw new Error('Skills2 群組「' + gid + '」階數=1 那一列缺「群組名稱」');
      // 留白＝沿用預設（物理、無屬性）：不寫進字面值，避免八個武技群組多出兩個空欄位
      if (!g.dmgType) delete g.dmgType;
      if (!g.elem) delete g.elem;
      /* 超神進化：沒有就整個欄位不寫（尚未開放的群組不該多出一個空陣列）；
         有就必須剛好三個且不缺號，否則 UI 的三選一會出現空卡片。 */
      if (!g.ult.length) { delete g.ult; return; }
      if (g.ult.length !== 3) {
        throw new Error('Skills2 群組「' + gid + '」的超神進化必須剛好 3 個選項（階數 8、9、10），目前 ' + g.ult.length + ' 個');
      }
      g.ult.forEach((o, i) => {
        if (!o) throw new Error('Skills2 群組「' + gid + '」缺超神進化選項 ' + (i + 1) + '（階數 ' + (SKILLS2_ULT_ROW_BASE + i) + '）');
      });
    });
    const entries = order.map(gid => '  ' + (isIdentKey(gid) ? gid : quoteStr(gid)) + ': ' + jsLit(groups[gid]));
    const enemyEntries = enemyOrder.map(gid => '  ' + (isIdentKey(gid) ? gid : quoteStr(gid)) + ': ' + jsLit(enemyGroups[gid]));
    return {
      SKILLS2: 'var SKILLS2 = {\n' + entries.join(',\n') + '\n};',
      ENEMY_SKILLS2: 'var ENEMY_SKILLS2 = {\n' + enemyEntries.join(',\n') + '\n};'
    };
  }
};

/* ---- Runes ← RUNE_SETTINGS + RUNES + RUNEWORDS（js/runeword_data.js；2026-10-07 符文取代附魔）----
   一張表、三種列（「類型」欄區分，用篩選看各自的那一段）：
     設定        全域設定（孔數、合成／拆解、屬性縮放、掉落）。id＝設定鍵、「設定值」＝數字。
     符文        33 種符文。列的先後順序＝階數（第 1 列是第 1 階），不可重排；「階」欄僅供對照。
                 三個部位各一條屬性（2026-10-13 符文系統 V2）：「武器詞條／倍率」＝鑲在武器（主手、副手、雙手）時的屬性；
                 「防具詞條／倍率」＝鑲在防具（頭肩胸腰手腕腿靴八件）時的屬性；「飾品詞條／倍率」＝鑲在飾品（戒指、項鍊）時的屬性。
                 倍率＝「詞條可能範圍的下限」的幾倍（裝備詳情提示裡「可能出現的詞條 [2828 ~ 4241]」的 2828 就是 1 倍；
                 隨裝備等級、稀有度、強化成長；雙手武器的詞條本身 ×2，符文跟著 ×2）。
     符文真言    符文組合與其全部能力，和符文列一樣「一格一個參數」（2026-11-05 由壓縮字串拆成獨立欄位）：
                 配方＝「符文1～符文N」依序各填一顆（名稱或 id），最多「符文孔數上限」顆；
                 適用裝備＝標記或裝備欄位／武器類型，用「;」分隔（多項為「或」）；
                 屬性加成＝「屬性N詞條／屬性N倍率」；被動＝「被動N／被動N數值」；傳奇特效＝「傳奇特效N」；
                 靜態效果＝「效果N／效果N數值」；
                 事件觸發＝「觸發N時機／機率(%)／每N(秒/次)／血量低於(%)／冷卻(秒)」＋「觸發N動作M／觸發N動作M參數」
                 （參數＝「鍵:值」用「;」分隔，buffRandom 的 from 寫成 from:sid=值,sid=值）。
                 欄數不夠時照同樣的名稱往後加欄（例如 屬性6詞條、觸發3時機、觸發1動作4），套用時依表頭自動讀到。
                 舊的壓縮欄（配方、屬性加成、被動、傳奇特效、靜態效果、事件觸發(JSON)）已移除，表頭若還有就整次中止，避免兩套並存。
   說明文字（裝備詳情、符文頁圖鑑）由資料自動產生，不另設說明欄。
   寫回：rebuild 整塊重建 RUNE_SETTINGS／RUNES／RUNEWORDS 三個字面值（語意無變更時不動檔案）。
   xlsx 不由 --gen 產生（AI_RULES 8.5 禁止手拼 xlsx XML）；初次建立用 tools/excel-create-table.ps1（Excel COM）。 */
/* 「類型」欄的符文真言列：新名稱「符文真言」，舊名稱「符文之語」仍讀得進來（Excel 還沒改過名時 --sync 不會壞；寫回一律用新名稱）。 */
const RUNEWORD_KINDS = ['符文真言', '符文之語'];
/* 符文真言的拆欄：預設欄數＝目前資料的最大用量（--gen／extract 用；資料超過就報錯，請在表上照名稱加欄）。
   重建（rebuild）不看這裡，依表頭實際有的「符文N／屬性N詞條／觸發N動作M…」欄位讀取，所以在 Excel 加欄即可擴充。 */
const RW_TABLE_COLS = { recipe: 5, stats: 5, passives: 1, legend: 2, fx: 6, procs: 2, acts: 3 };
// 事件觸發每條的條件欄：[表頭後綴, procs 物件的鍵]；輸出順序＝此順序再接 acts
const RW_PROC_FIELDS = [['機率(%)', 'chance'], ['每N(秒/次)', 'every'], ['血量低於(%)', 'below'], ['冷卻(秒)', 'cd']];
/* 各動作可填的參數（套用時檢查，打錯鍵會被引擎靜默忽略，所以在表格層擋下）。依 js/runeword.js rwRunActs／rwPickTargets 實際讀取的欄位。 */
const RW_ACT_PARAMS = {
  dmg: ['pct', 'elem', 'type', 'to', 'n'], execute: ['hpBelow'], heal: ['pctMax'], shield: ['pctMax', 'sec'], mana: ['pctMax'],
  buff: ['sid', 'val', 'sec', 'max'], buffRandom: ['sec', 'from'], stun: ['sec', 'to', 'n'], slow: ['sec', 'to', 'n'],
  dot: ['pct', 'sec', 'name', 'to', 'n', 'type'], cdr: ['sec'], refresh: ['n'], recast: [], castRandom: [], invuln: ['sec'], cleanse: []
};
const RW_OLD_PACKED_COLS = ['配方', '屬性加成', '被動', '傳奇特效', '靜態效果', '事件觸發(JSON)'];
const rwH = {
  rune: n => '符文' + n,
  statKey: n => '屬性' + n + '詞條', statVal: n => '屬性' + n + '倍率',
  passKey: n => '被動' + n, passVal: n => '被動' + n + '數值',
  legend: n => '傳奇特效' + n,
  fxKey: n => '效果' + n, fxVal: n => '效果' + n + '數值',
  procOn: p => '觸發' + p + '時機', procField: (p, suffix) => '觸發' + p + suffix,
  act: (p, m) => '觸發' + p + '動作' + m, actParam: (p, m) => '觸發' + p + '動作' + m + '參數'
};
const rwRange = n => Array.from({ length: n }, (_, i) => i + 1);
function runewordRecipeHeader() { return rwRange(RW_TABLE_COLS.recipe).map(rwH.rune); }
function runewordEffectHeader() {
  const h = [];
  rwRange(RW_TABLE_COLS.stats).forEach(n => h.push(rwH.statKey(n), rwH.statVal(n)));
  rwRange(RW_TABLE_COLS.passives).forEach(n => h.push(rwH.passKey(n), rwH.passVal(n)));
  rwRange(RW_TABLE_COLS.legend).forEach(n => h.push(rwH.legend(n)));
  rwRange(RW_TABLE_COLS.fx).forEach(n => h.push(rwH.fxKey(n), rwH.fxVal(n)));
  rwRange(RW_TABLE_COLS.procs).forEach(p => {
    h.push(rwH.procOn(p));
    RW_PROC_FIELDS.forEach(f => h.push(rwH.procField(p, f[0])));
    rwRange(RW_TABLE_COLS.acts).forEach(m => h.push(rwH.act(p, m), rwH.actParam(p, m)));
  });
  return h;
}
/* 動作參數格：{act:'dmg', pct:60, elem:'fire'} → "pct:60;elem:fire"；buffRandom 的 from → "from:atkUp=25,aspdUp=25" */
function runewordActParamText(a) {
  return Object.keys(a).filter(k => k !== 'act').map(k => {
    const v = a[k];
    if (k === 'from') return 'from:' + v.map(o => o.sid + '=' + numStr(o.val)).join(',');
    return k + ':' + (typeof v === 'number' ? numStr(v) : String(v));
  }).join(';');
}
/* 一組符文真言攤平成 { 表頭: 值 }（配方填名稱）。超過預設欄數就報錯（請在表上照名稱加欄後再擴充 RW_TABLE_COLS）。 */
function runewordCells(w, nameById) {
  const o = {};
  const over = (what, n, max) => { if (n > max) throw new Error('符文真言「' + w.name + '」的' + what + '有 ' + n + ' 個，超過表格預設欄數 ' + max + '（RW_TABLE_COLS）'); };
  over('配方符文', w.runes.length, RW_TABLE_COLS.recipe);
  w.runes.forEach((id, i) => { o[rwH.rune(i + 1)] = nameById[id] || id; });
  const stats = w.stats || []; over('屬性加成', stats.length, RW_TABLE_COLS.stats);
  stats.forEach((s, i) => { o[rwH.statKey(i + 1)] = s[0]; o[rwH.statVal(i + 1)] = numStr(s[1]); });
  const pas = Object.keys(w.passives || {}); over('被動', pas.length, RW_TABLE_COLS.passives);
  pas.forEach((k, i) => { o[rwH.passKey(i + 1)] = k; o[rwH.passVal(i + 1)] = numStr(w.passives[k]); });
  const lg = w.legend || []; over('傳奇特效', lg.length, RW_TABLE_COLS.legend);
  lg.forEach((k, i) => { o[rwH.legend(i + 1)] = k; });
  const fx = Object.keys(w.fx || {}); over('靜態效果', fx.length, RW_TABLE_COLS.fx);
  fx.forEach((k, i) => { o[rwH.fxKey(i + 1)] = k; o[rwH.fxVal(i + 1)] = numStr(w.fx[k]); });
  const procs = w.procs || []; over('事件觸發', procs.length, RW_TABLE_COLS.procs);
  procs.forEach((pr, pi) => {
    const p = pi + 1;
    o[rwH.procOn(p)] = pr.on;
    RW_PROC_FIELDS.forEach(f => { if (pr[f[1]] !== undefined) o[rwH.procField(p, f[0])] = numStr(pr[f[1]]); });
    over('事件觸發第 ' + p + ' 條的動作', (pr.acts || []).length, RW_TABLE_COLS.acts);
    (pr.acts || []).forEach((a, ai) => { o[rwH.act(p, ai + 1)] = a.act; o[rwH.actParam(p, ai + 1)] = runewordActParamText(a); });
  });
  return o;
}
const RUNE_TABLE_HEADER = ['類型', 'id', '名稱', '階／級距', '武器詞條', '武器倍率', '防具詞條', '防具倍率', '飾品詞條', '飾品倍率']
  .concat(runewordRecipeHeader(), ['適用裝備'], runewordEffectHeader(), ['風味文字', '設定值', '備註', '封魔塔解鎖層數']);
const RUNE_SETTING_NOTES = {
  maxSlots: '符文孔數的硬上限，也是符文真言最多能有幾顆符文。各稀有度的符文孔數不在這張表：在 game_parameters.xlsx「表-稀有度」各列的參數g。',
  twoHandBonusSlots: '雙手武器的符文孔比一般裝備多幾個（加法，不是倍數；0＝一樣多）。只加在本來就有符文孔的稀有度上（孔數 0 的稀有度，雙手武器也沒有符文孔）；最多孔稀有度的孔數加上它不得超過符文孔數上限。',
  erase_scrapPerTier: '抹除已刻印的符文要付的裝備碎片：每階單價（0＝不收這種幣）。實付＝單價 × 符文階數 × 裝備稀有度倍率（RARITIES 的詞條數值倍率），無條件進位。符文抹除後直接消失、不退還。',
  erase_essencePerTier: '抹除已刻印的符文要付的附魔精華：每階單價（0＝不收這種幣）。算法同裝備碎片。',
  erase_goldPerTier: '抹除已刻印的符文要付的金幣：每階單價（0＝不收這種幣；預設不收）。算法同裝備碎片。',
  composeCount: '合成：同種符文幾顆合成下一階 1 顆。',
  composeMaxTier: '能合成到第幾階；更高階的符文只能靠擊殺與封魔塔掉落。',
  dismantleYield: '拆解 1 顆得到低一階符文幾顆；必須小於合成所需顆數。≥2 會讓一顆高階符文拆出指數倍的低階符文、破壞稀有度，所以預設 1（只能降階頂替、不會變多）。',
  statScale: '全域縮放：符文與符文真言的屬性加成一律乘此值（平衡用旋鈕，1＝不縮放）。',
  rw_depthLimit: '符文真言事件觸發的巢狀上限：擊殺→觸發→再擊殺…最多連鎖幾層，超過就不再觸發（防無限連鎖）。',
  rw_hiHpPct: '「對高血敵人增傷」的門檻（%）：敵人生命比例高於此值才算高血（靜態效果 dmgHiHpPct）。',
  rw_loHpPct: '「對低血敵人增傷」的門檻（%）：敵人生命比例低於此值才算低血（靜態效果 dmgLoHpPct）。',
  rw_selfFullPct: '「自身高血增傷」的門檻（%）：自身生命比例達到此值以上才生效（靜態效果 dmgSelfFullPct）。',
  rw_selfLowPct: '「自身低血增傷」的門檻（%）：自身生命比例在此值以下才生效（靜態效果 dmgSelfLowPct）。',
  rw_perFoeMax: '「每多一隻敵人增傷」最多計入的敵人數（靜態效果 dmgPerFoePct）。',
  rw_dmgMultMin: '符文真言傷害乘區的下限倍率（代價型效果為負數時，總乘區不會低於此值）。',
  rw_aspdMultMin: '符文真言攻速乘區的下限倍率（靜態效果 aspdMult 為負數時不會低於此值）。',
  rw_cdFactorMin: '符文真言技能冷卻倍率的下限（靜態效果 cdPct 再大也不會讓冷卻低於原本的這個倍率）。',
  rw_tickCatchUp: '每秒觸發（tick）的補算上限：一次更新最多補觸發幾次（掛機久了不至於一次爆發大量觸發）。'
};
const RUNE_TIER_NAMES_FOR_TABLE = ['', '普通', '精良', '史詩', '傳說'];   // 沿用裝備品質名稱（js/runeword_data.js RUNEWORD_TIER_RARITY）
/* Runes 表的「欄位說明」頁（xlsx 第二頁；程式不讀取，僅供編表者查閱）。 */
const RUNE_GLOSSARY_ROWS = [
  ['符文表（Runes）欄位與規則說明'],
  ['本頁為說明頁，程式不讀取；第一頁「Runes」才是資料來源。改完存檔（Ctrl+S）後雙擊「套用參數.bat」套用，在本機遊戲頂欄點擊更新。'],
  ['套用時會檢查：詞條鍵、符文名稱、適用裝備、效果鍵、事件觸發 JSON、孔數上限等；任何一格打錯都會整次中止並指出是哪一列哪一格，遊戲程式不會被改到。'],
  [''],
  ['── 三種列（「類型」欄；用篩選看各自的那一段）──'],
  ['設定：全域設定。id 是鑰匙欄，不可改名；數值填在「設定值」。'],
  ['符文：33 種符文。列的先後順序＝階數（第 1 列＝第 1 階），id 依序為 r01～r33，不可重排、不可增刪。'],
  ['符文真言：符文組合與其全部能力。可以新增列（id 以 rw_ 開頭、英數字、不重複）、刪除列、修改任何欄位。'],
  [''],
  ['── 設定列 ──'],
  ['maxSlots：符文孔數上限，同時也是符文真言最多能有幾顆符文。'],
  ['各稀有度的符文孔數：不在這張表。在 config/Excel/game_parameters.xlsx 的「表-稀有度」各列（編號 321～331）的「參數g」；0～上限，不可隨稀有度變少。符文孔取代原本的附魔欄位，與寶石鑲孔分開。'],
  ['twoHandBonusSlots：雙手武器的符文孔比一般裝備多幾個（加法，不是倍數；0＝一樣多）。只加在本來就有符文孔的稀有度上；最多孔稀有度的孔數加上它不得超過上限。5 顆符文的真言只能用在雙手武器，要靠這一格才做得出來。'],
  ['erase_scrapPerTier／erase_essencePerTier／erase_goldPerTier：抹除已刻印符文的費用（裝備碎片／附魔精華／金幣各自的每階單價，0＝不收這種幣）。實付＝單價 × 符文階數 × 裝備稀有度倍率，無條件進位；符文抹除後消失、不退還。'],
  ['composeCount／composeMaxTier／dismantleYield：合成（同種幾顆→下一階 1 顆）、最高合成階（更高階只能掉落）、拆解產出（必須小於合成所需顆數；預設 1＝只能降階頂替、不會變多）。'],
  ['statScale：全域屬性縮放，符文與符文真言的屬性加成一律乘此值（平衡用旋鈕，1＝不縮放）。'],
  ['rw_*：符文真言的戰鬥機制數值。rw_depthLimit 事件觸發巢狀上限；rw_hiHpPct／rw_loHpPct 對高血／低血敵人增傷的生命門檻(%)；rw_selfFullPct／rw_selfLowPct 自身高血／低血增傷門檻(%)；rw_perFoeMax 每多一敵增傷最多計幾隻；'],
  ['　　rw_dmgMultMin／rw_aspdMultMin／rw_cdFactorMin 傷害乘區、攻速乘區、冷卻倍率的下限（代價型負值不會把倍率壓得更低）；rw_tickCatchUp 每秒觸發一次更新最多補算幾次。這些門檻的說明文字（String 表 1680／1681／1683／1684／1685）會自動代入此處的數值。'],
  ['　　取得難度只由「配方最高階那顆符文」決定；各級距的最高階區間與估算小時數見 docs/RUNEWORD_DESIGN.md，估算用 node tools/rw_econ_probe.cjs。'],
  [''],
  ['── 符文列 ──'],
  ['武器詞條／武器倍率：符文鑲在武器（主手、副手、雙手）時給的屬性（詞條鍵見 Equipment_Affix 表的詞條池）。倍率＝「詞條可能範圍的下限」的幾倍：裝備詳情提示的「可能出現的詞條 [2828 ~ 4241]」，2828 就是 1 倍，不再另乘 1.2。數值隨裝備等級、稀有度、強化成長；雙手武器的詞條本身 ×2，符文跟著 ×2。'],
  ['　　是「額外附加」的一條屬性，直接加進角色該屬性的加總，不是乘在裝備原有詞條上，也不是乘整個角色的數值。'],
  ['防具詞條／防具倍率：符文鑲在防具（頭、肩、胸、腰、手、腕、腿、靴八件）時給的屬性，規則同上，但不乘雙手倍率。'],
  ['飾品詞條／飾品倍率：符文鑲在飾品（戒指兩枚、項鍊）時給的屬性，規則同上，但不乘雙手倍率。'],
  ['　　每顆符文在三個部位各有一條屬性，固定一條、不能加第二條；倍率必須大於 0。'],
  ['單獨鑲著就有效；組成符文真言時，符文真言的屬性與能力另外並存。'],
  [''],
  ['── 符文真言列 ──'],
  ['封魔塔解鎖層數：非負整數；通關該層 BOSS 即永久解鎖該真言配方與效果資訊（正式版與內測版皆適用）。留白或 0＝不由塔解鎖，仍可自行成功成形解鎖；允許預先填超過目前塔上限的層數。已解鎖不因門檻調高而撤銷。'],
  ['級距：1 普通／2 精良／3 史詩／4 傳說（沿用裝備品質的名稱與顏色）。只影響圖鑑的分組與顏色，不影響數值（強度要自己調屬性加成與效果）。'],
  ['符文真言和符文列一樣「一格一個參數」：鍵（詞條／效果／動作）一欄、數值一欄。欄數不夠就照同樣的名稱往後加欄（例如 屬性6詞條＋屬性6倍率、效果7＋效果7數值、觸發3時機、觸發1動作4＋觸發1動作4參數），套用時依表頭自動讀到；用不到的格子留空。'],
  ['配方（符文1～符文5）：每格一顆符文，依序從「符文1」連續往右填（名稱或 id 皆可，中間不可空格）。至少 2 顆、最多＝符文孔數上限；順序不同就是不同配方，不得與別的符文真言完全相同。成形條件＝依序放進連續的符文孔，且裝備類型符合。'],
  ['適用裝備：用「;」分隔，多項為「或」。標記：any 任意、armor 八件防具、jewelry 戒指＋項鍊、mainHand 主手與雙手武器、twoHand 雙手武器、oneHand 單手武器、offHand 副手、melee 近戰武器、caster 施法類武器／副手；'],
  ['　　也可填裝備欄位（weapon、helmet、shoulder、chest、belt、gloves、wrist、legs、boots、ring、amulet）或武器類型鍵（sword1h、dagger1h、staff2h、shield、focus… 見 data.js WEAPON_TYPES）。'],
  ['屬性加成（屬性N詞條／屬性N倍率）：詞條鍵填在「屬性N詞條」、倍率填在「屬性N倍率」，例如 屬性1詞條＝atkPct、屬性1倍率＝1.2。倍率＝「基礎值」（同符文列：詞條可能範圍的下限）的幾倍，與符文不同的是不乘雙手倍率（雙手武器的優勢是 5 孔）；負數＝代價。同一組符文真言穿在多件裝備上時，各件的屬性都計。'],
  ['　　符文專用的合成屬性：elemDmgAll＝全屬性傷害提升（火冰雷毒聖暗地風八種元素傷害提升各加同樣的值；符文列與真言的屬性加成都能填）。'],
  ['被動（被動N／被動N數值）：鍵限 thorns（反震）、smite（天罰）、undying（不朽）、sunder（破甲）、trueDmg（真傷）、omniDrain（萬象汲取）、soulEater、annihilate、sanctuary、godWrath；並入既有被動。'],
  ['傳奇特效（傳奇特效N）：借用既有傳奇特效（Equipment_Affix 表傳奇特效池的 id，一格一個），不受該特效原本的武器類型限制，但仍需要配戴對應技能才有感。'],
  ['靜態效果（效果N／效果N數值）：效果鍵填「效果N」、數字填「效果N數值」，數字固定、不隨稀有度成長；同一組不可重複同一個鍵。可用鍵：'],
  ['　　dmgPct 造成傷害%、skillDmgPct 技能傷害%、basicDmgPct 普攻傷害%、aspdMult 攻速額外乘算%、cdPct 技能冷卻-%（乘算）、manaCostRedPct 法力消耗-%、maxHitPct 單次受傷上限（最大生命%）、maxHpPct 最大生命%（乘算，負數＝代價）、'],
  ['　　dmgHiHpPct 對高血(>70%)敵人增傷%、dmgLoHpPct 對低血(<30%)敵人增傷%、dmgSoloPct 只有一隻敵人時增傷%、dmgPerFoePct 每多一隻敵人增傷%、dmgSelfFullPct 自身高血增傷%、dmgSelfLowPct 自身低血增傷%、dmgCtrlPct 對被控場敵人增傷%、'],
  ['　　killHealPct 擊殺回血%、killManaPct 擊殺回魔%、runeFindPct 符文掉落率+%、selfDrainPct 每秒損失最大生命%（代價）、splashPct 普攻擴散給其他敵人%、'],
  ['　　reviveHpPct／reviveCdSec／reviveInvulnSec／reviveDmgPct／reviveDmgSec／reviveRefresh 死亡復活（生命%、冷卻秒、無敵秒、之後增傷%與秒數、是否重置技能冷卻）。'],
  ['事件觸發（觸發1、觸發2…各一條）：「觸發N時機」＝什麼時候觸發；「觸發N機率(%)」＝觸發機率（留空＝必定）；「觸發N每N(秒/次)」＝tick 的秒數，或 hit 等事件「每幾次」才觸發；'],
  ['　　「觸發N血量低於(%)」＝lowhp 的生命門檻；「觸發N冷卻(秒)」＝內建冷卻（留空＝無）。觸發後依序執行「觸發N動作1、動作2、動作3」，每個動作的數值填在右邊的「觸發N動作M參數」。'],
  ['　　時機：hit 普攻命中、crit 普攻暴擊、kill 擊殺、hurt 受傷、block 格擋、cast 施放技能、tick 每 N 秒（必填每N）、lowhp 生命低於門檻（必填血量低於）。'],
  ['　　動作參數＝「鍵:值」用「;」分隔，例如 dmg 的參數 pct:60;elem:lightning;to:all（60% 雷傷打全體）。各動作可填的鍵（?＝可省略）：'],
  ['　　dmg pct, elem?, type?(magic/phys), to?(target/all/rand/attacker), n?、heal pctMax、shield pctMax, sec、mana pctMax、buff sid, val, sec, max?、buffRandom sec, from（寫成 from:atkUp=25,aspdUp=25）、stun／slow sec, to?, n?、'],
  ['　　dot pct, sec, name(poison/burn/bleed/corrode), to?, n?, type?、cdr sec、refresh n?、invuln sec、execute hpBelow；recast、castRandom、cleanse 不需參數。elem 可填 fire/ice/lightning/poison/light/dark/earth/wind/random。打錯鍵會整次中止。'],
  ['風味文字：圖鑑與詳情顯示的一句話，可留空。符文列＝符文庫詳情裡形容這顆符文的文字；符文真言列＝圖鑑裡那組真言的一句話。效果說明文字由資料自動產生，不需要另外寫。'],
  ['備註：設定列＝該設定的說明；符文列＝兩側屬性的中文名稱與倍率；符文真言列＝屬性中文名稱與倍率，加上被動／靜態效果／事件觸發／借用傳奇特效的中文說明（與遊戲內圖鑑同一份文字）。'],
  ['　　備註是自動產生的參考，不進遊戲、不影響套用；你改了能力之後，備註不會自動更新（請 AI 重新產生），以左邊各欄實際內容為準。']
];
/* 備註欄的「能力中文名稱說明」：依該列目前的內容產生（符文＝兩側屬性的中文名與倍率；符文真言＝屬性中文名與倍率＋
   被動／靜態效果／事件觸發／借用傳奇特效的中文說明，文字與遊戲內圖鑑同源 rwDescribeLines）。
   純參考：不寫回遊戲、不影響套用；使用者改了能力後，備註要重新產生才會跟上（--gen Runes 或 annotateRuneRows）。 */
function runeNoteEnv() {
  try {
    const ctx = { console, Math: Object.create(Math) };
    vm.createContext(ctx);
    ['util.js', 'strings_data.js', 'strings.js', 'data.js', 'runeword_data.js', 'runeword.js'].forEach(f => {
      vm.runInContext(readUtf8(path.join(ROOT, 'js', f)), ctx, { filename: f });
    });
    return ctx;
  } catch (e) { return null; }
}
function annotateRuneRows(rows) {
  const header = rows[0];
  const col = header.indexOf('備註');
  if (col < 0) return rows;
  let rebuilt;
  try { rebuilt = SCHEMAS.Runes.rebuild(rows.slice(1), header); } catch (e) { return rows; }   // 表有錯誤就不加註解（套用時會報錯）
  const runes = evalLiteral(extractLiteral(rebuilt.RUNES, 'RUNES').literal);
  const words = evalLiteral(extractLiteral(rebuilt.RUNEWORDS, 'RUNEWORDS').literal);
  const env = runeNoteEnv();
  const name = key => { const d = env && env.rwStatDef(key); return d ? d.name.replace(/%$/, '') : key; };
  const notes = {};
  runes.forEach(r => {
    notes[r.id] = '武器：' + name(r.w[0]) + '×' + numStr(r.w[1]) + '｜防具：' + name(r.a[0]) + '×' + numStr(r.a[1]) + '｜飾品：' + name(r.j[0]) + '×' + numStr(r.j[1]) + '（×倍＝詞條可能範圍下限的倍數）';
  });
  words.forEach(w => {
    const stats = (w.stats || []).map(s => name(s[0]) + '×' + numStr(s[1])).join('、');
    const rest = env ? Array.from(env.rwDescribeLines(w)).slice((w.stats || []).length) : [];
    notes[w.id] = (stats ? '屬性：' + stats : '') + (rest.length ? (stats ? '｜' : '') + rest.join('；') : '');
  });
  return rows.map((r, i) => {
    if (!i || (r[0] !== '符文' && !RUNEWORD_KINDS.includes(r[0])) || notes[r[1]] === undefined) return r;
    const out = r.slice(); out[col] = notes[r[1]]; return out;
  });
}
const RUNE_TABLE_WIDTHS = RUNE_TABLE_HEADER.map(h => {
  const fixed = { 類型: 8, id: 18, 名稱: 14, '階／級距': 9, 適用裝備: 18, 風味文字: 36, 設定值: 10, 備註: 50, 封魔塔解鎖層數: 10 };
  if (fixed[h] !== undefined) return fixed[h];
  if (/參數$/.test(h)) return 28;
  if (/^傳奇特效\d+$/.test(h)) return 20;
  return /詞條$|倍率$|數值$/.test(h) ? 12 : 14;
});

/* 各稀有度的符文孔數：配置表 game_parameters「表-稀有度」的參數g（apply_params 寫回 data.js 的 RARITIES.runeSlots）。
   Runes 表的檢查（配方長度與孔數）要用到它。套用參數.bat 先把 xlsx 轉成 CSV 再跑這裡，所以讀 CSV 就是 Excel 最新的值；
   測試可用環境變數 GAME_PARAMETERS_CSV 指到暫存檔。 */
function runeRaritySlots(rarities) {
  const file = process.env.GAME_PARAMETERS_CSV || path.join(CSV_DIR, 'game_parameters.csv');
  if (!fs.existsSync(file)) throw new Error('找不到 ' + file + '（Runes 表檢查要讀 game_parameters「表-稀有度」的符文孔數）');
  const rows = csvParse(readUtf8(file)).filter(r => r.length > 1);
  const head = rows[0], cCat = head.indexOf('系統分類'), cName = head.indexOf('名稱'), cSlots = head.indexOf('參數g');
  if (cCat < 0 || cName < 0 || cSlots < 0) throw new Error('game_parameters.csv 表頭缺少「系統分類」「名稱」或「參數g」');
  return rarities.map(r => {
    const row = rows.find(x => x[cCat] === '表-稀有度' && x[cName] === r.name);
    if (!row) throw new Error('game_parameters.csv 找不到「表-稀有度／' + r.name + '」這一列');
    const raw = String(row[cSlots] == null ? '' : row[cSlots]).trim();
    return raw === '' ? NaN : Number(raw);
  });
}
function runeTableRarities() {
  const RARITIES = evalLiteral(extractLiteral(readUtf8(JS.data), 'RARITIES').literal);
  return RARITIES.map(r => ({ key: r.key, name: r.name, baseRarity: r.baseRarity }));
}
// 設定列：[[settingKey, 說明, 取值函式(settings)]]
function runeSettingDefs(rarities) {
  const defs = [['maxSlots', '符文孔數上限', s => s.maxSlots]];
  defs.push(['twoHandBonusSlots', '雙手武器額外符文孔數', s => s.twoHandBonusSlots || 0]);
  defs.push(['erase_scrapPerTier', '抹除費用：裝備碎片(每階)', s => s.erase.scrapPerTier]);
  defs.push(['erase_essencePerTier', '抹除費用：附魔精華(每階)', s => s.erase.essencePerTier]);
  defs.push(['erase_goldPerTier', '抹除費用：金幣(每階)', s => s.erase.goldPerTier]);
  defs.push(['composeCount', '合成所需顆數', s => s.composeCount]);
  defs.push(['composeMaxTier', '最高合成階', s => s.composeMaxTier]);
  defs.push(['dismantleYield', '拆解產出顆數', s => s.dismantleYield]);
  defs.push(['statScale', '全域屬性縮放', s => s.statScale]);
  defs.push(['rw_depthLimit', '真言觸發巢狀上限', s => s.combat.depthLimit]);
  defs.push(['rw_hiHpPct', '對高血敵人增傷門檻(%)', s => s.combat.hiHpPct]);
  defs.push(['rw_loHpPct', '對低血敵人增傷門檻(%)', s => s.combat.loHpPct]);
  defs.push(['rw_selfFullPct', '自身高血增傷門檻(%)', s => s.combat.selfFullPct]);
  defs.push(['rw_selfLowPct', '自身低血增傷門檻(%)', s => s.combat.selfLowPct]);
  defs.push(['rw_perFoeMax', '每多一敵增傷最多計幾隻', s => s.combat.perFoeMax]);
  defs.push(['rw_dmgMultMin', '真言傷害乘區下限', s => s.combat.dmgMultMin]);
  defs.push(['rw_aspdMultMin', '真言攻速乘區下限', s => s.combat.aspdMultMin]);
  defs.push(['rw_cdFactorMin', '真言冷卻倍率下限', s => s.combat.cdFactorMin]);
  defs.push(['rw_tickCatchUp', '每秒觸發補算上限', s => s.combat.tickCatchUp]);
  return defs;
}
const RW_NUM_RE = /^-?(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:[eE][-+]?[0-9]+)?$/;
/* 依表頭找出符文真言各組欄位實際有哪些編號（使用者可在 Excel 照名稱加欄）。
   鍵欄與值欄必須成對；有「觸發N…」卻沒有「觸發N時機」也算錯；舊的壓縮欄還在就中止（避免兩套資料並存、其中一套被靜默忽略）。 */
function runewordHeaderLayout(header) {
  const names = header.map(h => String(h).split('\n')[0].trim());
  const old = RW_OLD_PACKED_COLS.filter(n => names.includes(n));
  if (old.length) throw new Error('Runes 表還有舊的壓縮欄位「' + old.join('、') + '」：符文真言已改成一格一個參數（符文1～N、屬性N詞條／倍率、效果N／數值、觸發N…），請刪除舊欄位');
  const nums = re => { const s = new Set(); names.forEach(n => { const m = re.exec(n); if (m) s.add(Number(m[1])); }); return Array.from(s).sort((a, b) => a - b); };
  const pair = (keyRe, valRe, keyName, valName) => {
    const keys = nums(keyRe), vals = nums(valRe);
    vals.forEach(n => { if (keys.indexOf(n) < 0) throw new Error('Runes 表有「' + valName(n) + '」欄，但缺少成對的「' + keyName(n) + '」欄'); });
    keys.forEach(n => { if (vals.indexOf(n) < 0) throw new Error('Runes 表有「' + keyName(n) + '」欄，但缺少成對的「' + valName(n) + '」欄'); });
    return keys;
  };
  const procs = nums(/^觸發(\d+)時機$/);
  names.forEach(n => {
    const m = /^觸發(\d+)\D/.exec(n);
    if (m && procs.indexOf(Number(m[1])) < 0) throw new Error('Runes 表有「' + n + '」欄，但缺少「' + rwH.procOn(m[1]) + '」欄');
  });
  const acts = {};
  procs.forEach(p => { acts[p] = pair(new RegExp('^觸發' + p + '動作(\\d+)$'), new RegExp('^觸發' + p + '動作(\\d+)參數$'), m => rwH.act(p, m), m => rwH.actParam(p, m)); });
  return {
    recipe: nums(/^符文(\d+)$/),
    stats: pair(/^屬性(\d+)詞條$/, /^屬性(\d+)倍率$/, rwH.statKey, rwH.statVal),
    passives: pair(/^被動(\d+)$/, /^被動(\d+)數值$/, rwH.passKey, rwH.passVal),
    legend: nums(/^傳奇特效(\d+)$/),
    fx: pair(/^效果(\d+)$/, /^效果(\d+)數值$/, rwH.fxKey, rwH.fxVal),
    procs: procs, acts: acts
  };
}
/* 一個動作：動作鍵＋參數格「鍵:值;鍵:值」→ { act, ...參數 }（參數順序照格子裡寫的）。 */
function runewordParseAct(act, text, where) {
  const fail = msg => { throw new Error(msg); };
  const a = { act: act };
  const allowed = RW_ACT_PARAMS[act] || [];
  splitList(text).forEach(part => {
    const m = /^([A-Za-z_][A-Za-z0-9_]*)\s*:\s*(.+)$/.exec(part);
    if (!m) fail(where + '格式錯誤：「' + part + '」（應為 鍵:值，用 ; 分隔）');
    const k = m[1], raw = m[2].trim();
    if (allowed.indexOf(k) < 0) fail(where + '：動作 ' + act + ' 沒有參數「' + k + '」' + (allowed.length ? '（可填 ' + allowed.join('、') + '）' : '（這個動作不需要參數）'));
    if (a[k] !== undefined) fail(where + '：參數「' + k + '」重複');
    if (k === 'from') {
      a.from = raw.split(',').map(x => x.trim()).filter(x => x !== '').map(x => {
        const mm = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(\S+)$/.exec(x);
        if (!mm || !RW_NUM_RE.test(mm[2])) fail(where + '：from 的「' + x + '」格式錯誤（應為 狀態id=數值，用 , 分隔）');
        return { sid: mm[1], val: Number(mm[2]) };
      });
      if (!a.from.length) fail(where + '：from 至少要一個 狀態id=數值');
    } else a[k] = RW_NUM_RE.test(raw) ? Number(raw) : raw;
  });
  if (act === 'dmg' && !(a.pct > 0)) fail(where + '：dmg 缺 pct');
  if (act === 'buffRandom' && !a.from) fail(where + '：buffRandom 缺 from');
  return a;
}
/* 讀一列符文真言的拆欄 → { recipe:[名稱或id], stats:[[鍵,倍率]], passives:[[鍵,值]], legend:[id], fx:[[鍵,值]], procs:[...] } */
function runewordReadCells(get, r, L, w, V) {
  const fail = msg => { throw new Error(msg); };
  const cell = name => get(r, name).trim();
  const num = (name, v) => { if (!RW_NUM_RE.test(v)) fail(w + '：「' + name + '」必須是數字，目前是「' + v + '」'); return Number(v); };
  const recipe = []; let gap = 0;
  L.recipe.forEach(n => {
    const t = cell(rwH.rune(n));
    if (t === '') { if (!gap) gap = n; return; }
    if (gap) fail(w + '：配方「' + rwH.rune(gap) + '」空白但「' + rwH.rune(n) + '」有填（配方要從符文1起連續往右填）');
    recipe.push(t);
  });
  const pairs = (nums, keyName, valName, validKeys, label, unique) => {
    const out = [], seen = new Set();
    nums.forEach(n => {
      const k = cell(keyName(n)), v = cell(valName(n));
      if (k === '' && v === '') return;
      if (k === '') fail(w + '：「' + valName(n) + '」有數值但「' + keyName(n) + '」空白');
      if (v === '') fail(w + '：「' + keyName(n) + '」填了「' + k + '」但「' + valName(n) + '」空白');
      if (validKeys && !validKeys.has(k)) fail(w + '：「' + keyName(n) + '」的' + label + '鍵「' + k + '」不存在');
      if (unique && seen.has(k)) fail(w + '：' + label + '「' + k + '」重複填了兩次');
      seen.add(k);
      out.push([k, num(valName(n), v)]);
    });
    return out;
  };
  const procs = [];
  L.procs.forEach(p => {
    const pw = w + '：事件觸發第 ' + p + ' 條';
    const on = cell(rwH.procOn(p));
    const fields = RW_PROC_FIELDS.map(f => [f, cell(rwH.procField(p, f[0]))]);
    const acts = [];
    L.acts[p].forEach(m => {
      const act = cell(rwH.act(p, m)), param = cell(rwH.actParam(p, m));
      if (act === '' && param === '') return;
      if (act === '') fail(pw + '：「' + rwH.actParam(p, m) + '」有參數但「' + rwH.act(p, m) + '」空白');
      if (!V.acts.has(act)) fail(pw + '的動作「' + act + '」不是已知動作（' + Array.from(V.acts).join('／') + '）');
      acts.push(runewordParseAct(act, param, pw + '「' + rwH.actParam(p, m) + '」'));
    });
    if (on === '') {
      if (acts.length || fields.some(x => x[1] !== '')) fail(pw + '：「' + rwH.procOn(p) + '」空白，但同一條還填了其他格');
      return;
    }
    if (!V.triggers.has(on)) fail(pw + '的時機「' + on + '」不是已知觸發（' + Array.from(V.triggers).join('／') + '）');
    const o = { on: on };
    fields.forEach(x => {
      if (x[1] === '') return;
      const name = rwH.procField(p, x[0][0]), n = num(name, x[1]);
      if (!(n > 0)) fail(pw + '：「' + name + '」必須大於 0（不限制就留空）');
      o[x[0][1]] = n;
    });
    if (o.chance > 100) fail(pw + '：「' + rwH.procField(p, '機率(%)') + '」不可超過 100');
    if (on === 'tick' && !(o.every > 0)) fail(pw + '：tick 必須有 every（填「' + rwH.procField(p, '每N(秒/次)') + '」）');
    if (on === 'lowhp' && !(o.below > 0)) fail(pw + '：lowhp 必須有 below（填「' + rwH.procField(p, '血量低於(%)') + '」）');
    if (!acts.length) fail(pw + '：沒有動作（填「' + rwH.act(p, 1) + '」）');
    o.acts = acts;
    procs.push(o);
  });
  return {
    recipe: recipe,
    stats: pairs(L.stats, rwH.statKey, rwH.statVal, V.affix, '屬性加成', false),
    passives: pairs(L.passives, rwH.passKey, rwH.passVal, V.passiveKeys, '被動', true),
    legend: L.legend.map(n => cell(rwH.legend(n))).filter(x => x !== ''),
    fx: pairs(L.fx, rwH.fxKey, rwH.fxVal, V.fxKeys, '靜態效果', true),
    procs: procs
  };
}
function runeTableVocab() {
  const dataSrc = readUtf8(JS.data), runeSrc = readUtf8(JS.runes);
  const lit = (src, name) => evalLiteral(extractLiteral(src, name).literal);
  return {
    affix: new Set(Object.keys(lit(dataSrc, 'AFFIX_POOL')).concat(Object.keys(lit(runeSrc, 'RW_STAT_ALIASES')))),   // 詞條池＋符文專用的合成屬性（如 elemDmgAll）
    passivePool: lit(dataSrc, 'PASSIVE_POOL'),
    weaponTypes: new Set(Object.keys(lit(dataSrc, 'WEAPON_TYPES'))),
    twoHandTypes: new Set(Object.entries(lit(dataSrc, 'WEAPON_TYPES')).filter(e => e[1].cat === 'twoHand').map(e => e[0])),
    baseTokens: new Set(lit(runeSrc, 'RW_BASE_TOKENS')),
    fxKeys: new Set(lit(runeSrc, 'RW_FX_KEYS')),
    passiveKeys: new Set(lit(runeSrc, 'RW_PASSIVE_KEYS')),
    triggers: new Set(lit(runeSrc, 'RW_PROC_TRIGGERS')),
    acts: new Set(lit(runeSrc, 'RW_ACTS'))
  };
}
const RUNE_SLOT_TOKENS = ['weapon', 'helmet', 'shoulder', 'chest', 'belt', 'gloves', 'wrist', 'legs', 'boots', 'ring', 'amulet'];

SCHEMAS.Runes = {
  name: 'Runes', jsFile: 'runes', sheet: 'Runes', vars: ['RUNE_SETTINGS', 'RUNES', 'RUNEWORDS'],
  noXlsxGen: true,
  extraSheets: [{ name: '欄位說明', rows: RUNE_GLOSSARY_ROWS }],
  widths: RUNE_TABLE_WIDTHS,
  header: RUNE_TABLE_HEADER,
  extract(src) {
    const settings = evalLiteral(extractLiteral(src, 'RUNE_SETTINGS').literal);
    const RUNES = evalLiteral(extractLiteral(src, 'RUNES').literal);
    const WORDS = evalLiteral(extractLiteral(src, 'RUNEWORDS').literal);
    const nameById = {}; RUNES.forEach(r => { nameById[r.id] = r.name; });
    const col = {}; RUNE_TABLE_HEADER.forEach((h, i) => { col[h] = i; });
    const mk = (kind, obj) => { const row = RUNE_TABLE_HEADER.map(() => ''); row[col['類型']] = kind; Object.keys(obj).forEach(k => { row[col[k]] = obj[k] == null ? '' : String(obj[k]); }); return row; };
    const rows = [];
    runeSettingDefs(runeTableRarities()).forEach(([key, label, get]) => {
      rows.push(mk('設定', { id: key, 名稱: label, 設定值: numStr(get(settings)), 備註: RUNE_SETTING_NOTES[key] || '' }));
    });
    RUNES.forEach((r, i) => {
      rows.push(mk('符文', { id: r.id, 名稱: r.name, '階／級距': String(i + 1), 武器詞條: r.w[0], 武器倍率: numStr(r.w[1]), 防具詞條: r.a[0], 防具倍率: numStr(r.a[1]), 飾品詞條: r.j[0], 飾品倍率: numStr(r.j[1]), 風味文字: r.flavor || '' }));
    });
    WORDS.forEach(w => {
      rows.push(mk('符文真言', Object.assign({
        id: w.id, 名稱: w.name, '階／級距': String(w.tier), '封魔塔解鎖層數': numStr(w.towerUnlockFloor || 0),
        適用裝備: joinList(w.bases), 風味文字: w.flavor || ''
      }, runewordCells(w, nameById))));
    });
    return annotateRuneRows([RUNE_TABLE_HEADER].concat(rows)).slice(1);
  },
  rebuild(dataRows, header) {
    const get = rowGetter(header);
    const V = runeTableVocab();
    if (!header.includes('封魔塔解鎖層數')) throw new Error('Runes 表缺少「封魔塔解鎖層數」欄，請先更新 Excel，避免清空塔解鎖設定');
    const RWC = runewordHeaderLayout(header);
    const rarities = runeTableRarities();
    const fail = msg => { throw new Error(msg); };
    const setRows = [], runeRows = [], wordRows = [];
    dataRows.forEach((r, i) => {
      const kind = get(r, '類型').trim();
      if (kind === '') return;
      const item = { r, line: i + 2, id: get(r, 'id').trim(), name: get(r, '名稱').trim() };
      if (kind === '設定') setRows.push(item);
      else if (kind === '符文') runeRows.push(item);
      else if (RUNEWORD_KINDS.includes(kind)) wordRows.push(item);
      else fail('第 ' + item.line + ' 列的「類型」是「' + kind + '」，只能是 設定／符文／符文真言');
    });
    const where = (it, what) => 'Runes 表 第' + it.line + '列（' + what + '「' + (it.name || it.id) + '」）';

    /* ---- 設定 ---- */
    const defs = runeSettingDefs(rarities);
    const val = {};
    setRows.forEach(it => {
      if (!defs.some(d => d[0] === it.id)) fail(where(it, '設定') + '：未知的設定鍵「' + it.id + '」（設定列的 id 是鑰匙欄，不可改名）');
      if (val[it.id] !== undefined) fail(where(it, '設定') + '：設定鍵重複');
      const s = get(it.r, '設定值').trim();
      if (s === '' || !isFinite(Number(s))) fail(where(it, '設定') + '：「設定值」必須是數字，目前是「' + s + '」');
      val[it.id] = Number(s);
    });
    defs.forEach(d => { if (val[d[0]] === undefined) fail('Runes 表缺少設定列「' + d[0] + '」（' + d[1] + '）'); });
    const isInt = n => Number.isInteger(n);
    const maxSlots = val.maxSlots;
    if (!isInt(maxSlots) || maxSlots < 1 || maxSlots > 8) fail('Runes 表：符文孔數上限必須是 1~8 的整數');
    const slots = runeRaritySlots(rarities);
    slots.forEach((n, i) => {
      if (!isInt(n) || n < 0 || n > maxSlots) fail('game_parameters「表-稀有度」「' + rarities[i].name + '」的參數g（符文孔數）必須是 0~' + maxSlots + ' 的整數（Runes 表的符文孔數上限），目前是 ' + n);
    });
    // 追加的神鑄神話保留存檔ID；依品質階序檢查，不把追加ID當最高品質。
    const ordered = rarities.map((r, i) => ({ name:r.name, slots:slots[i], rank:r.baseRarity === undefined ? i : r.baseRarity + 0.5 })).sort((a,b) => a.rank - b.rank);
    ordered.forEach((r,i) => {
      if (i && r.slots < ordered[i-1].slots) fail('game_parameters「表-稀有度」：符文孔數（參數g）不可隨稀有度變少（' + ordered[i-1].name + ' ' + ordered[i-1].slots + ' → ' + r.name + ' ' + r.slots + '）');
    });
    if (!(Math.max.apply(null, slots) >= 1)) fail('game_parameters「表-稀有度」的參數g（符文孔數）全是 0，沒有任何裝備能鑲符文');
    const bonus = val.twoHandBonusSlots;
    if (!isInt(bonus) || bonus < 0) fail('Runes 表：雙手武器額外符文孔數必須是 ≥0 的整數');
    if (Math.max.apply(null, slots) + bonus > maxSlots) fail('Runes 表：最高稀有度的孔數 ' + Math.max.apply(null, slots) + '（game_parameters 參數g）＋雙手加成 ' + bonus + ' 超過符文孔數上限 ' + maxSlots);
    ['erase_scrapPerTier', 'erase_essencePerTier', 'erase_goldPerTier'].forEach(k => { if (!(val[k] >= 0)) fail('Runes 表：「' + k + '」必須是 ≥0 的數字（0＝不收這種幣）'); });
    if (!isInt(val.composeMaxTier) || val.composeMaxTier < 1) fail('Runes 表：最高合成階必須是 ≥1 的整數');
    if (!isInt(val.composeCount) || val.composeCount < 2) fail('Runes 表：合成所需顆數必須是 ≥2 的整數');
    if (!isInt(val.dismantleYield) || val.dismantleYield < 1 || val.dismantleYield >= val.composeCount) fail('Runes 表：拆解產出必須是 1~（合成所需顆數-1）的整數，否則拆解會賺');
    if (!(val.statScale > 0)) fail('Runes 表：全域屬性縮放必須大於 0');
    if (!isInt(val.rw_depthLimit) || val.rw_depthLimit < 1) fail('Runes 表：真言觸發巢狀上限必須是 ≥1 的整數');
    ['rw_hiHpPct', 'rw_loHpPct', 'rw_selfFullPct', 'rw_selfLowPct'].forEach(k => { if (!(val[k] >= 0 && val[k] <= 100)) fail('Runes 表：「' + k + '」必須是 0~100 的數字（%）'); });
    if (!isInt(val.rw_perFoeMax) || val.rw_perFoeMax < 1) fail('Runes 表：每多一敵增傷最多計幾隻必須是 ≥1 的整數');
    ['rw_dmgMultMin', 'rw_aspdMultMin', 'rw_cdFactorMin'].forEach(k => { if (!(val[k] > 0 && val[k] <= 1)) fail('Runes 表：「' + k + '」必須大於 0 且不超過 1'); });
    if (!isInt(val.rw_tickCatchUp) || val.rw_tickCatchUp < 1) fail('Runes 表：每秒觸發補算上限必須是 ≥1 的整數');

    /* ---- 符文 ---- */
    if (!runeRows.length) fail('Runes 表沒有任何符文列');
    const runeIds = new Set(), runeNames = {};
    const runes = runeRows.map((it, idx) => {
      const expectId = 'r' + String(idx + 1).padStart(2, '0');
      if (it.id !== expectId) fail(where(it, '符文') + '：id 必須是「' + expectId + '」（符文列的順序＝階數，id 依序連號，不可重排或改名）');
      if (!it.name) fail(where(it, '符文') + '：缺名稱');
      if (runeNames[it.name]) fail(where(it, '符文') + '：名稱重複');
      const tier = get(it.r, '階／級距').trim();
      if (tier !== '' && Number(tier) !== idx + 1) fail(where(it, '符文') + '：「階」是 ' + tier + '，但這一列是第 ' + (idx + 1) + ' 個符文（階由列順序決定，請勿重排）');
      runeIds.add(it.id); runeNames[it.name] = it.id;
      const side = (kc, mc, label) => {
        const key = get(it.r, kc).trim(), mult = Number(get(it.r, mc).trim());
        if (!V.affix.has(key)) fail(where(it, '符文') + '：「' + kc + '」的詞條「' + key + '」不在詞條池（Equipment_Affix 表）');
        if (!(mult > 0)) fail(where(it, '符文') + '：「' + mc + '」必須大於 0');
        return [key, mult];
      };
      const rune = { id: it.id, name: it.name, w: side('武器詞條', '武器倍率'), a: side('防具詞條', '防具倍率'), j: side('飾品詞條', '飾品倍率') };
      const rf = get(it.r, '風味文字').trim();
      if (rf) rune.flavor = rf;
      return rune;
    });

    /* ---- 符文真言 ---- */
    if (!wordRows.length) fail('Runes 表沒有任何符文真言列');
    const wordIds = new Set(), wordNames = new Set(), recipes = new Set();
    const words = wordRows.map(it => {
      const w = where(it, '符文真言');
      if (!/^rw_[A-Za-z0-9_]+$/.test(it.id)) fail(w + '：id 必須是 rw_ 開頭的英數字（鑰匙欄）');
      if (wordIds.has(it.id)) fail(w + '：id 重複');
      if (!it.name) fail(w + '：缺名稱');
      if (wordNames.has(it.name)) fail(w + '：名稱重複');
      wordIds.add(it.id); wordNames.add(it.name);
      const tier = Number(get(it.r, '階／級距').trim());
      if (!isInt(tier) || tier < 1 || tier > 4) fail(w + '：「級距」必須是 1~4（1 普通／2 精良／3 史詩／4 傳說）');
      const cells = runewordReadCells(get, it.r, RWC, w, V);
      const recipe = cells.recipe.map(t => {
        if (runeIds.has(t)) return t;
        if (runeNames[t]) return runeNames[t];
        return fail(w + '：配方裡的「' + t + '」不是符文（請填符文名稱或 id）');
      });
      if (recipe.length < 2) fail(w + '：配方至少要 2 顆符文');
      if (recipe.length > maxSlots) fail(w + '：配方有 ' + recipe.length + ' 顆符文，超過符文孔數上限 ' + maxSlots);
      const regularMax = Math.max.apply(null, slots);
      const twoHandOnly = splitList(get(it.r, '適用裝備')).length > 0 && splitList(get(it.r, '適用裝備')).every(b => b === 'twoHand' || V.twoHandTypes.has(b));
      if (recipe.length > regularMax && !twoHandOnly) fail(w + '：配方有 ' + recipe.length + ' 顆符文，超過一般裝備最多 ' + regularMax + ' 孔；只有「適用裝備」全是雙手武器（twoHand 或雙手武器類型）的真言才能超過');
      const key = recipe.join(',');
      if (recipes.has(key)) fail(w + '：配方與別的符文真言完全相同');
      recipes.add(key);
      const bases = splitList(get(it.r, '適用裝備'));
      if (!bases.length) fail(w + '：「適用裝備」不可空白（要填 any 才是不限）');
      bases.forEach(b => {
        if (!(V.baseTokens.has(b) || RUNE_SLOT_TOKENS.indexOf(b) >= 0 || V.weaponTypes.has(b))) fail(w + '：適用裝備「' + b + '」不是已知標記、裝備欄位或武器類型');
      });
      const unlockText = get(it.r, '封魔塔解鎖層數').trim();
      const unlockFloor = unlockText === '' ? 0 : Number(unlockText);
      if (!Number.isSafeInteger(unlockFloor) || unlockFloor < 0) fail(w + '：「封魔塔解鎖層數」必須為非負整數，留白／0＝僅自行成形解鎖');
      const o = { id: it.id, name: it.name, tier: tier, runes: recipe, bases: bases, towerUnlockFloor: unlockFloor };
      if (cells.stats.length) o.stats = cells.stats;
      if (cells.passives.length) { o.passives = {}; cells.passives.forEach(p => { o.passives[p[0]] = p[1]; }); }
      if (cells.fx.length) { o.fx = {}; cells.fx.forEach(p => { o.fx[p[0]] = p[1]; }); }
      if (cells.procs.length) o.procs = cells.procs;
      const legend = cells.legend;
      legend.forEach(k => { if (!(V.passivePool[k] && V.passivePool[k].legendary)) fail(w + '：借用的傳奇特效「' + k + '」不存在於傳奇特效池'); });
      if (legend.length) o.legend = legend;
      const flavor = get(it.r, '風味文字').trim();
      if (flavor) o.flavor = flavor;
      return o;
    });

    /* ---- 輸出 ---- */
    const settingsText = 'var RUNE_SETTINGS = {\n' +
      '  maxSlots: ' + numStr(maxSlots) + ',\n' +
      '  twoHandBonusSlots: ' + numStr(bonus) + ',\n' +
      '  erase: ' + jsLit({ scrapPerTier: val.erase_scrapPerTier, essencePerTier: val.erase_essencePerTier, goldPerTier: val.erase_goldPerTier }) + ',\n' +
      '  composeCount: ' + numStr(val.composeCount) + ',\n' +
      '  composeMaxTier: ' + numStr(val.composeMaxTier) + ',\n' +
      '  dismantleYield: ' + numStr(val.dismantleYield) + ',\n' +
      '  statScale: ' + numStr(val.statScale) + ',\n' +
      '  combat: ' + jsLit({ depthLimit: val.rw_depthLimit, hiHpPct: val.rw_hiHpPct, loHpPct: val.rw_loHpPct, selfFullPct: val.rw_selfFullPct, selfLowPct: val.rw_selfLowPct, perFoeMax: val.rw_perFoeMax, dmgMultMin: val.rw_dmgMultMin, aspdMultMin: val.rw_aspdMultMin, cdFactorMin: val.rw_cdFactorMin, tickCatchUp: val.rw_tickCatchUp }) + '\n};';
    const runesText = 'var RUNES = [\n' + runes.map(r => '  ' + jsLit(r)).join(',\n') + '\n];';
    const wordLines = [];
    let lastTier = 0;
    words.forEach((w, i) => {
      if (w.tier !== lastTier) {
        lastTier = w.tier;
        wordLines.push((i ? '\n' : '') + '  /* ===== 第' + ['', '一', '二', '三', '四'][w.tier] + '級　' + RUNE_TIER_NAMES_FOR_TABLE[w.tier] + ' ===== */');
      }
      const head = '{ id: ' + quoteStr(w.id) + ', name: ' + quoteStr(w.name) + ', tier: ' + w.tier + ', runes: ' + jsLit(w.runes) + ', bases: ' + jsLit(w.bases);
      const rest = ['towerUnlockFloor', 'stats', 'passives', 'fx', 'procs', 'legend', 'flavor'].filter(k => w[k] !== undefined).map(k => k + ': ' + jsLit(w[k]));
      wordLines.push('  ' + head + (rest.length ? ',\n' + rest.map(l => '    ' + l).join(',\n') : '') + ' }' + (i < words.length - 1 ? ',' : ''));
    });
    const wordsText = 'var RUNEWORDS = [\n' + wordLines.join('\n') + '\n];';
    return { RUNE_SETTINGS: settingsText, RUNES: runesText, RUNEWORDS: wordsText };
  }
};

/* ---- Gem_resonance ← GEM_RESONANCE_SETTINGS + GEM_RESONANCE_REGIONS + GEM_RESONANCE_UPGRADES（js/gem_resonance_data.js；2026-10-17 寶石共鳴）----
   一張表、三種列（「類型」欄區分）：
     設定  id＝設定鍵（perLevelPct＝孔每升 1 級讓相鄰孔寶石多算幾 %；maxPct＝該加成上限 %）、「設定值」＝數字。
     區域  版面順序固定：前 6 列是外圍區（從正上方順時針），最後 1 列是中央區，不可重排。
           「可鑲寶石」＝GEM_TYPES 的 id 用「;」分隔，*＝不限種類；「中心容量」＝中心孔可放幾顆（外圈孔固定 1 顆）；
           「孔位最低階」＝7 個整數用「;」分隔，依序是 中心;外圈1;外圈2;…;外圈6（外圈 1 在正上方，順時針）。
     升級  id＝升到第幾級（1 起算、連續）；金幣；寶石階級＋寶石數量＝同種寶石（該孔目前鑲的種類）。列數＝孔等級上限。
   寫回：rebuild 整塊重建三個字面值（語意無變更時不動檔案）。xlsx 不由 --gen 產生（AI_RULES 8.5）。 */
const GEM_RES_HEADER = ['類型', 'id', '名稱', '可鑲寶石', '中心容量', '孔位最低階', '金幣', '寶石階級', '寶石數量', '設定值', '備註'];
const GEM_RES_NOTES = {
  perLevelPct: '孔每升 1 級，相鄰孔裡每顆寶石的能力多算這個 %（加成＝孔等級 × 此值，不超過上限）。',
  maxPct: '孔等級帶來的相鄰加成上限 %。'
};
SCHEMAS.Gem_resonance = {
  name: 'Gem_resonance', jsFile: 'gemRes', sheet: 'Gem_resonance', vars: ['GEM_RESONANCE_SETTINGS', 'GEM_RESONANCE_REGIONS', 'GEM_RESONANCE_UPGRADES'],
  noXlsxGen: true,
  header: GEM_RES_HEADER,
  extract(src) {
    const settings = evalLiteral(extractLiteral(src, 'GEM_RESONANCE_SETTINGS').literal);
    const regions = evalLiteral(extractLiteral(src, 'GEM_RESONANCE_REGIONS').literal);
    const ups = evalLiteral(extractLiteral(src, 'GEM_RESONANCE_UPGRADES').literal);
    const col = {}; GEM_RES_HEADER.forEach((h, i) => { col[h] = i; });
    const mk = (kind, obj) => { const row = GEM_RES_HEADER.map(() => ''); row[col['類型']] = kind; Object.keys(obj).forEach(k => { row[col[k]] = String(obj[k]); }); return row; };
    const rows = [];
    Object.keys(settings).forEach(k => rows.push(mk('設定', { id: k, 設定值: numStr(settings[k]), 備註: GEM_RES_NOTES[k] || '' })));
    regions.forEach(r => rows.push(mk('區域', { id: r.id, 名稱: r.name, 可鑲寶石: r.types ? joinList(r.types) : '*', 中心容量: numStr(r.centerCap), 孔位最低階: joinList(r.minLv.map(numStr)) })));
    ups.forEach((u, i) => rows.push(mk('升級', { id: String(i + 1), 金幣: numStr(u.gold), 寶石階級: numStr(u.gemLv), 寶石數量: numStr(u.gemCount) })));
    return rows;
  },
  rebuild(dataRows, header) {
    const get = rowGetter(header);
    const fail = msg => { throw new Error(msg); };
    const gemIds = new Set(Object.keys(evalLiteral(extractLiteral(readUtf8(JS.data), 'GEM_TYPES').literal)));
    const isInt = n => Number.isInteger(n);
    const settings = {}, regions = [], ups = [];
    dataRows.forEach((r, i) => {
      const kind = get(r, '類型').trim();
      if (kind === '') return;
      const id = get(r, 'id').trim();
      const where = 'Gem_resonance 表 第' + (i + 2) + '列（' + kind + '「' + id + '」）';
      const num = (col, min) => {
        let n; try { n = toNum(get(r, col)); } catch (e) { fail(where + '的「' + col + '」' + e.message); }
        if (n < min) fail(where + '的「' + col + '」不得小於 ' + min);
        return n;
      };
      if (kind === '設定') {
        if (!(id in GEM_RES_NOTES)) fail(where + '：未知設定鍵（只能是 ' + Object.keys(GEM_RES_NOTES).join('／') + '）');
        settings[id] = num('設定值', 0);
      } else if (kind === '區域') {
        const typeText = get(r, '可鑲寶石').trim();
        let types = null;
        if (typeText !== '*') {
          types = splitList(typeText);
          if (!types.length) fail(where + '：「可鑲寶石」不可空白（不限種類請填 *）');
          types.forEach(t => { if (!gemIds.has(t)) fail(where + '：寶石種類「' + t + '」不在 Gems 表'); });
        }
        const cap = num('中心容量', 1);
        if (!isInt(cap) || cap > 6) fail(where + '：「中心容量」必須是 1~6 的整數');
        const minLv = splitList(get(r, '孔位最低階')).map(Number);
        if (minLv.length !== 7 || minLv.some(n => !isInt(n) || n < 1 || n > 10)) fail(where + '：「孔位最低階」必須是 7 個 1~10 的整數（中心;外圈1~6）');
        regions.push({ id, name: get(r, '名稱').trim(), types, centerCap: cap, minLv });
      } else if (kind === '升級') {
        const gemLv = num('寶石階級', 1), gemCount = num('寶石數量', 1);
        if (Number(id) !== ups.length + 1) fail(where + '：升級列的 id 必須從 1 起連續（這裡應為 ' + (ups.length + 1) + '）');
        if (!isInt(gemLv) || gemLv > 10 || !isInt(gemCount)) fail(where + '：寶石階級須為 1~10、數量須為整數');
        ups.push({ gold: num('金幣', 0), gemLv, gemCount });
      } else fail(where + '：「類型」只能是 設定／區域／升級');
    });
    Object.keys(GEM_RES_NOTES).forEach(k => { if (!(settings[k] > 0)) fail('Gem_resonance 表缺少或不正確的設定列「' + k + '」（必須大於 0）'); });
    if (regions.length !== 7) fail('Gem_resonance 表必須有 7 列區域（6 個外圍區＋最後 1 個中央區），目前 ' + regions.length + ' 列');
    if (new Set(regions.map(r => r.id)).size !== regions.length) fail('Gem_resonance 表：區域 id 不可重複');
    if (!ups.length) fail('Gem_resonance 表沒有任何升級列');
    return {
      GEM_RESONANCE_SETTINGS: 'var GEM_RESONANCE_SETTINGS = ' + jsLit({ perLevelPct: settings.perLevelPct, maxPct: settings.maxPct }) + ';',
      GEM_RESONANCE_REGIONS: 'var GEM_RESONANCE_REGIONS = [\n' + regions.map(o => '  ' + jsLit(o)).join(',\n') + '\n];',
      GEM_RESONANCE_UPGRADES: 'var GEM_RESONANCE_UPGRADES = [\n' + ups.map(o => '  ' + jsLit(o)).join(',\n') + '\n];'
    };
  }
};

/* ---- Achievement ← ACHIEVEMENTS（js/achievement_data.js）成就表（2026-10-31） ----
   欄位：編號／名稱／圖示（images/achievements/<圖示>.png）／達成條件（顯示給玩家）／目標類型／目標參數／目標數量。
   「達成條件」是給玩家看的文字，「目標類型」才是程式判定用的（js/achievements.js achProgress）。
   skillUlt 的目標參數＝「群組ID:超神ID」（Skills2 表的群組ID與超神ID欄）。xlsx 由 Excel 本身維護，--gen 只寫 CSV。 */
const ACH_TYPES = ['equipFull', 'level', 'enhanceLevel', 'ancientEquipped', 'rerollCount', 'socketEquipped', 'gemLevel', 'gemAllTypes',
  'gemDivine', 'godEquip', 'ancientCast', 'imprintCount', 'dualLegend', 'divineConsumed', 'upgradeCount', 'forgePartsMax', 'goldTotal',
  'runewordActive', 'runewordDistinct', 'runeMade', 'runewordTier', 'reincarnation', 'towerFloor', 'monsterPower', 'skillUlt'];
SCHEMAS.Achievement = {
  name: 'Achievement', jsFile: 'ach', sheet: 'Achievement', vars: ['ACHIEVEMENTS'], noXlsxGen: true,
  header: ['編號', '名稱', '圖示', '達成條件', '目標類型', '目標參數', '目標數量'],
  extract(src) {
    return evalLiteral(extractLiteral(src, 'ACHIEVEMENTS').literal).map(a => [numStr(a.id), a.name, a.icon, a.desc, a.type, a.param || '', numStr(a.count)]);
  },
  rebuild(dataRows, header) {
    const get = rowGetter(header);
    const fail = msg => { throw new Error(msg); };
    let skills = null;
    try { skills = evalLiteral(extractLiteral(readUtf8(JS.skills2), 'SKILLS2').literal); } catch (e) { skills = null; }
    const seen = new Set();
    const entries = dataRows.filter(r => get(r, '編號').trim() !== '').map((r, i) => {
      const where = 'Achievement 表 第' + (i + 2) + '列';
      let id; try { id = toNum(get(r, '編號')); } catch (e) { fail(where + '的「編號」' + e.message); }
      if (!Number.isInteger(id) || id < 1) fail(where + '：「編號」必須是正整數');
      if (seen.has(id)) fail(where + '：編號 ' + id + ' 重複');
      seen.add(id);
      const o = { id, name: get(r, '名稱').trim(), icon: get(r, '圖示').trim(), desc: get(r, '達成條件').trim(), type: get(r, '目標類型').trim() };
      if (o.name === '') fail(where + '（編號 ' + id + '）：「名稱」不可空白');
      if (o.icon === '') fail(where + '（編號 ' + id + '）：「圖示」不可空白');
      if (!/^[A-Za-z0-9_-]+$/.test(o.icon)) fail(where + '（編號 ' + id + '）：「圖示」只能用英數、底線、連字號（對應 images/achievements/<圖示>.png）');
      if (!ACH_TYPES.includes(o.type)) fail(where + '（編號 ' + id + '）：「目標類型」未知：「' + o.type + '」（可用：' + ACH_TYPES.join('／') + '）');
      const param = get(r, '目標參數').trim(); if (param !== '') o.param = param;
      try { o.count = toNum(get(r, '目標數量') || '0'); } catch (e) { fail(where + '（編號 ' + id + '）的「目標數量」' + e.message); }
      if (o.count < 0) fail(where + '（編號 ' + id + '）：「目標數量」不得小於 0');
      if (o.type === 'skillUlt') {
        const m = /^([A-Za-z0-9_]+):([A-Za-z0-9_]+)$/.exec(param);
        if (!m) fail(where + '（編號 ' + id + '）：skillUlt 的「目標參數」必須是「群組ID:超神ID」');
        if (skills) {
          const g = skills[m[1]];
          if (!g) fail(where + '（編號 ' + id + '）：Skills2 沒有群組「' + m[1] + '」');
          if (!(Array.isArray(g.ult) && g.ult.some(u => u.id === m[2]))) fail(where + '（編號 ' + id + '）：群組「' + m[1] + '」沒有超神「' + m[2] + '」');
        }
      }
      return '  ' + jsLit(o);
    });
    if (!entries.length) fail('Achievement 表沒有任何成就列');
    return { ACHIEVEMENTS: 'var ACHIEVEMENTS = [\n' + entries.join(',\n') + '\n];' };
  }
};

/* 地圖的出怪設定（菁英機率、群成員數、小怪／菁英群／BOSS 數量）也寫在 Zones 表，投影成 data.js 的 ZONE_ENCOUNTER。
   儲存格寫法：多段用 | 分隔；每段 {關卡下限~上限,值…}，數量欄可寫單一數字或「下限~上限」。 */
const ZONE_ENCOUNTER_COLS = [
  { key: 'eliteChance', label: '普通關菁英機率', vals: 1, count: false },
  { key: 'eliteSize', label: '菁英群成員數權重', vals: 2, count: false },
  { key: 'elitePure', label: '純菁英群機率', vals: 1, count: false },
  { key: 'mobCount', label: '小怪數量權重', vals: 2, count: true },
  { key: 'eliteCount', label: '菁英群數量權重', vals: 2, count: true },
  { key: 'bossCount', label: 'BOSS數量權重', vals: 2, count: true }
];
function parseZoneCell(raw, col, zone, maxStage) {
  const where = 'Zones ' + zone + ' / ' + col.label;
  const segs = String(raw == null ? '' : raw).split(/[|\n]/).map(x => x.trim()).filter(Boolean);
  if (!segs.length) throw new Error(where + ' 沒有任何設定');
  const num = '(-?\\d+(?:\\.\\d+)?)';
  const re = col.count
    ? new RegExp('^\\{\\s*(\\d+)\\s*~\\s*(\\d+)\\s*,\\s*(\\d+)\\s*(?:~\\s*(\\d+)\\s*)?,\\s*' + num + '\\s*\\}$')
    : new RegExp('^\\{\\s*(\\d+)\\s*~\\s*(\\d+)\\s*,\\s*' + num + '\\s*' + (col.vals === 2 ? ',\\s*' + num + '\\s*' : '') + '\\}$');
  const rows = [];
  segs.forEach(seg => {
    const m = re.exec(seg);
    if (!m) throw new Error(where + ' 格式無法解析：「' + seg + '」（應為 ' + (col.count ? '{關卡下限~上限,數量或數量範圍,權重}' : col.vals === 2 ? '{關卡下限~上限,隻數,權重}' : '{關卡下限~上限,機率}') + '）');
    const lo = Number(m[1]), hi = Number(m[2]);
    if (!(hi >= lo)) throw new Error(where + ' 關卡區間上下界顛倒：「' + seg + '」');
    if (col.count) {
      const a = Number(m[3]), b = m[4] === undefined ? a : Number(m[4]), w = Number(m[5]);
      if (!(b >= a) || !(w >= 0)) throw new Error(where + ' 數量或權重無效：「' + seg + '」');
      rows.push({ lo, hi, a, b, w });
    } else {
      const v = [Number(m[3])].concat(col.vals === 2 ? [Number(m[4])] : []);
      if (v.some(n => !(n >= 0))) throw new Error(where + ' 數值不可為負：「' + seg + '」');
      rows.push({ lo, hi, v });
    }
  });
  if (col.count) {   // 依關卡區間分組成 [[下限, 上限, [[數量, 權重]…]]…]，並要求 1~關卡上限 全被涵蓋
    const groups = [];
    rows.forEach(r => {
      let g = groups.find(x => x[0] === r.lo && x[1] === r.hi);
      if (!g) { g = [r.lo, r.hi, []]; groups.push(g); }
      for (let n = r.a; n <= r.b; n++) g[2].push([n, r.w]);
    });
    for (let s = 1; s <= maxStage; s++) {
      if (!groups.some(g => s >= g[0] && s <= g[1])) throw new Error(where + ' 第 ' + s + ' 關沒有被任何區間涵蓋');
    }
    return groups;
  }
  return rows.map(r => [r.lo, r.hi].concat(r.v));
}
function zoneCellText(col, table) {   // parseZoneCell 的反向（extract 用）
  if (!col.count) return table.map(r => '{' + r.join(',') + '}').join('|');
  const out = [];
  table.forEach(g => {
    const pairs = g[2];
    for (let i = 0; i < pairs.length;) {
      let j = i;
      while (j + 1 < pairs.length && pairs[j + 1][0] === pairs[j][0] + 1 && pairs[j + 1][1] === pairs[i][1]) j++;
      out.push('{' + g[0] + '~' + g[1] + ',' + (j > i ? pairs[i][0] + '~' + pairs[j][0] : pairs[i][0]) + ',' + pairs[i][1] + '}');
      i = j + 1;
    }
  });
  return out.join('|');
}
function zoneEncounterLiteral(entries) {
  return 'var ZONE_ENCOUNTER = {\n' + entries.map(([id, o]) => '  ' + id + ': {\n' +
    ZONE_ENCOUNTER_COLS.map(c => '    ' + c.key + ': ' + JSON.stringify(o[c.key]).replace(/\],\[/g, '], [')).join(',\n') + '\n  }').join(',\n') + '\n};';
}

/* 地圖中繼資料也由 Excel 投影；上限／名稱／前置不再依賴手工同步。 */
SCHEMAS.Zones = {
  name:'Zones',jsFile:'data',sheet:'地圖',noXlsxGen:true,vars:['ZONES','ZONE_LIST','REALMS','ZONE_ENCOUNTER'],
  header:['順序','地圖識別碼','地圖名稱','BGM','BGM2','位面','關卡上限','前置地圖識別碼','前置通關關卡','最低轉生次數','生命倍率','攻擊倍率','防禦倍率','攻速倍率','經驗金幣獎勵倍率'].concat(ZONE_ENCOUNTER_COLS.map(c=>c.label)),
  evaluate(literal) {
    const scope={STR,ZONE_ENEMY_TABLES:Object.fromEntries(NPC_POOL_DEFS.map(d=>[d.zone,d.zone]))};
    NPC_POOL_DEFS.forEach(d=>scope[d.varName]=d.varName);
    return vm.runInNewContext('('+literal+')',scope);
  },
  rebuild(rows,header,src) {
    const get=rowGetter(header),defs=Object.fromEntries(NPC_POOL_DEFS.map(d=>[d.zone,d]));
    const emoji={desert:'🏜️',Icefield:'🧊',mist_forest:'🌲',lava_mountain:'🌋',swamp:'🌙',thunder_peak:'🌩️',undead_mountains:'⛰️',god_battlefield:'⚔️',god_chaos:'🌀',god_sanctuary:'✨'};
    const ordered=rows.filter(r=>get(r,'地圖識別碼')).slice().sort((a,b)=>Number(get(a,'順序'))-Number(get(b,'順序')));
    const seen=new Set(),zones=[],realmZones={human:[],god:[]},encounter=[];
    for(const row of ordered) {
      const id=get(row,'地圖識別碼'),realm=get(row,'位面'),cap=Number(get(row,'關卡上限')),req=get(row,'前置地圖識別碼');
      if(!defs[id]||seen.has(id)||!realmZones[realm]||!Number.isInteger(cap)||cap<1)throw new Error('Zones 地圖識別碼／位面／上限無效：'+id);
      if(req&&!seen.has(req))throw new Error('Zones 前置必須在本地圖之前：'+id+' → '+req);
      const reqStage=Number(get(row,'前置通關關卡')),rebirth=Number(get(row,'最低轉生次數'));
      if(!Number.isInteger(reqStage)||reqStage<0||req&&!reqStage||!Number.isInteger(rebirth)||rebirth<0)throw new Error('Zones 前置關卡／轉生次數必須為有效整數：'+id);
      if(req&&reqStage>Number(get(ordered.find(r=>get(r,'地圖識別碼')===req),'關卡上限')))throw new Error('Zones 前置關卡超過上限：'+id);
      seen.add(id);realmZones[realm].push(id);
      const fields={name:get(row,'地圖名稱'),emoji:emoji[id],realm,maxStage:cap};
      const bgm=get(row,'BGM').trim();
      if(bgm)fields.bgm=bgm;
      const bgm2=get(row,'BGM2').trim();
      if(bgm2)fields.bgm2=bgm2;
      if(req){fields.reqZone=req;fields.reqStage=reqStage;}
      if(rebirth)fields.reqReincarnation=rebirth;
      for(const [field,label] of [['hpMult','生命倍率'],['atkMult','攻擊倍率'],['defMult','防禦倍率'],['aspdMult','攻速倍率'],['rewardMult','經驗金幣獎勵倍率']]){const n=Number(get(row,label));if(!Number.isFinite(n)||n<=0)throw new Error('Zones '+id+' '+label+' 必須大於0');fields[field]=n;}
      encounter.push([id,Object.fromEntries(ZONE_ENCOUNTER_COLS.map(c=>[c.key,parseZoneCell(get(row,c.label),c,id,cap)]))]);
      zones.push('  '+id+': { pool: '+defs[id].varName+', enemyTable: ZONE_ENEMY_TABLES.'+id+', '+Object.entries(fields).map(([k,v])=>k+': '+JSON.stringify(v)).join(', ')+' }');
    }
    if(seen.size!==NPC_POOL_DEFS.length)throw new Error('Zones 缺少地圖資料');
    return {ZONE_ENCOUNTER:zoneEncounterLiteral(encounter),ZONES:'var ZONES = {\n'+zones.join(',\n')+'\n};',ZONE_LIST:'var ZONE_LIST = '+JSON.stringify([...seen])+';',REALMS:'var REALMS = '+jsLit({human:{name:'凡人界',emoji:'🌍',zones:realmZones.human},god:{name:'神界',emoji:'✨',zones:realmZones.god}})+';'};
  },
  extract(src) {
    const zones=this.evaluate(extractLiteral(src,'ZONES').literal),enc=evalLiteral(extractLiteral(src,'ZONE_ENCOUNTER').literal),list=evalLiteral(extractLiteral(src,'ZONE_LIST').literal);
    return list.map((id,i)=>{const z=zones[id];return [i+1,id,z.name,z.bgm||'',z.bgm2||'',z.realm,z.maxStage,z.reqZone||'',z.reqStage||'',z.reqReincarnation||0,z.hpMult,z.atkMult,z.defMult,z.aspdMult,z.rewardMult].concat(ZONE_ENCOUNTER_COLS.map(c=>zoneCellText(c,enc[id][c.key]))).map(String);});
  }
};
/* ---- Relics ← RELICS（js/relic_data.js）遺物表（2026-11-09） ----
   一列＝一件遺物的一個等級。同一件遺物的各等級列共用「編號」，名稱／分類／效果鍵每列都要填且必須一致。
   等級必須從 1 連續編到最高級；「升級數量」＝從上一級升到這一級要消耗幾件同名遺物（第 1 級＝取得時的第一件）。
   「數值強度」是這一級的效果數值（單位由效果鍵決定，見 js/relic.js RELIC_EFFECT_KEYS 的說明）；
   「效果說明」顯示給玩家，可寫 {v} 代入數值強度。效果鍵必須是程式已接線的鍵，否則整次中止。
   xlsx 由 Excel 本身維護，--gen 只寫 CSV。 */
const RELIC_EFFECT_KEYS = ['offlineHours', 'offlineXp', 'offlineEquipDrop', 'returnBuffMinutes', 'offlineTowerReward',
  'salvageScrap', 'salvageEssence', 'salvageXp', 'salvageGold', 'synthBuffer', 'salvageGemChance',
  'inventoryMax', 'inventoryExpandDiscount',
  'merchantDiscount', 'merchantHighGem', 'merchantHighEquip', 'merchantHighRune', 'merchantTicketDrop',
  'gemComposeSave', 'runeComposeSave', 'runeDismantleBonus',
  'rerollEssenceDiscount', 'upgradeScrapDiscount', 'upgradeDouble', 'forgeDustRefund', 'imprintLegendary',
  'towerAutoSpeed', 'towerBossTime',
  'chestRelicChance', 'chestDouble',
  'chestXpBronze', 'chestXpFine', 'chestXpEpic', 'chestXpLegend', 'chestXpMythic'];
SCHEMAS.Relics = {
  name: 'Relics', jsFile: 'relic', sheet: 'Relics', vars: ['RELICS'], noXlsxGen: true,
  header: ['編號', '名稱', '分類', '效果鍵', '等級', '升級數量', '數值強度', '效果說明'],
  extract(src) {
    const out = [];
    evalLiteral(extractLiteral(src, 'RELICS').literal).forEach(r => r.levels.forEach((lv, i) =>
      out.push([numStr(r.id), r.name, r.cat, r.effect, numStr(i + 1), numStr(lv.cost), numStr(lv.value), lv.desc])));
    return out;
  },
  rebuild(dataRows, header) {
    const get = rowGetter(header);
    const fail = msg => { throw new Error(msg); };
    const byId = new Map();
    dataRows.forEach((r, i) => {
      if (get(r, '編號').trim() === '') return;
      const where = 'Relics 表 第' + (i + 2) + '列';
      const num = (col, check, hint) => {
        let n; try { n = toNum(get(r, col)); } catch (e) { fail(where + '的「' + col + '」' + e.message); }
        if (!check(n)) fail(where + '：「' + col + '」' + hint);
        return n;
      };
      const id = num('編號', n => Number.isInteger(n) && n >= 1, '必須是正整數');
      const lv = num('等級', n => Number.isInteger(n) && n >= 1, '必須是正整數');
      const cost = num('升級數量', n => Number.isInteger(n) && n >= 1, '必須是正整數');
      if (lv === 1 && cost !== 1) fail(where + '：第 1 級必須消耗首件解鎖（升級數量為 1）');
      const value = num('數值強度', n => n >= 0, '不得為負數');
      const name = get(r, '名稱').trim(), cat = get(r, '分類').trim(), effect = get(r, '效果鍵').trim(), desc = get(r, '效果說明').trim();
      if (!name) fail(where + '（編號 ' + id + '）：「名稱」不可空白');
      if (!cat) fail(where + '（編號 ' + id + '）：「分類」不可空白');
      if (!desc) fail(where + '（編號 ' + id + '）：「效果說明」不可空白');
      if (!RELIC_EFFECT_KEYS.includes(effect)) fail(where + '（編號 ' + id + '）：「效果鍵」未知：「' + effect + '」（可用：' + RELIC_EFFECT_KEYS.join('／') + '）');
      let relic = byId.get(id);
      if (!relic) { relic = { id, name, cat, effect, levels: [] }; byId.set(id, relic); }
      else if (relic.name !== name || relic.cat !== cat || relic.effect !== effect) fail(where + '（編號 ' + id + '）：同一件遺物各等級的名稱／分類／效果鍵必須一致');
      if (lv !== relic.levels.length + 1) fail(where + '（編號 ' + id + '）：等級必須從 1 連續排列，這列應為第 ' + (relic.levels.length + 1) + ' 級');
      relic.levels.push({ cost, value, desc });
    });
    if (!byId.size) fail('Relics 表沒有任何遺物列');
    const effects = new Set();
    byId.forEach(r => { if (effects.has(r.effect)) fail('Relics 表：效果鍵「' + r.effect + '」被兩件遺物使用（編號 ' + r.id + '）'); effects.add(r.effect); });
    const entries = Array.from(byId.values()).map(r => '  { id: ' + r.id + ', name: ' + quoteStr(r.name) + ', cat: ' + quoteStr(r.cat) +
      ', effect: ' + quoteStr(r.effect) + ', levels: [\n' + r.levels.map(l => '    ' + jsLit(l)).join(',\n') + '\n  ] }');
    return { RELICS: 'var RELICS = [\n' + entries.join(',\n') + '\n];' };
  }
};

/* ---- Chest ← CHESTS（js/chest_data.js）熔爐寶箱表（2026-11-12） ----
   一列＝一種寶箱的一個等級（與 Relics 同樣的排法）。同一種寶箱的各等級列共用「編號」，從 1 連續編到該寶箱的最高配置等級。
   名稱／品質／初始解鎖／升級金幣 a、b 是整種寶箱共用的欄：第 1 級必填，之後留白＝沿用，填了就必須與第 1 級相同。
   所需經驗、R0～R11 拆解經驗、開啟掉落數可逐級設定，留白＝沿用上一級；16 個掉落格全部留白＝沿用上一級的整組掉落。
   升級金幣：從目前等級升一級＝ a ＋ b^目前等級（js/chest.js chestUpgradeCost）。
   掉落格寫法「項目[:參數[:參數2]][*數量]=機率」。開啟掉落數＝每開 1 個擲幾輪（整數，或 a~b 在範圍內隨機輪數）；
   每一輪裡每個掉落格各自獨立擲骰，「=」後為正數機率（%，可超過100）；完整百分比份數為保底掉落次數，餘數再判定一次，格與格互不排擠：
     數量與參數都可寫成範圍 a~b（含頭尾，均勻隨機）；數量符號建議寫 *（× 與 x 也收），省略＝1 個。
     金幣／裝備碎片／附魔精華／太古精華／神性之石／魔魂本源／邀請券／技能經驗／經驗：不帶參數
     寶石:階級（1～10，種類隨機）　符文:階級（1～符文總數）　裝備:品質[:太古條數]（品質填 0～11 或名稱；太古省略＝自然擲骰）
     遺物[:編號]（省略編號＝隨機一件） */
const CHEST_DROP_COLS = 16;
const CHEST_QUALITIES = { '普通': 'common', '稀有': 'rare', '史詩': 'epic', '傳說': 'legendary', '神話': 'mythic' };
const CHEST_RARITY_NAMES = ['普通', '精良', '稀有', '獨特', '史詩', '傳說', '神話', '創世', '神鑄神話', '神鑄創世', '混沌', '神鑄混沌'];
const CHEST_GEM_MAX_LEVEL = 10;   // ＝ js/data.js GEM_FORGE_MAX_LEVEL（tests/chest.test.cjs 核對）
/* 項目名稱 → 程式鍵；param：none 不帶參數、need 必填、opt 選填 */
const CHEST_ITEM_KINDS = {
  '金幣': { k: 'gold', param: 'none' }, '裝備碎片': { k: 'scrap', param: 'none' }, '碎片': { k: 'scrap', param: 'none' },
  '附魔精華': { k: 'essence', param: 'none' }, '太古精華': { k: 'ancientEssence', param: 'none' },
  '神性之石': { k: 'dust', param: 'none' }, '魔魂本源': { k: 'soulOrigin', param: 'none' },
  '邀請券': { k: 'invitation', param: 'none' }, '神祕商人邀請券': { k: 'invitation', param: 'none' },
  '技能經驗': { k: 'skillXp', param: 'none' }, '經驗': { k: 'xp', param: 'none' }, '角色經驗': { k: 'xp', param: 'none' },
  '寶石': { k: 'gem', param: 'need' }, '符文': { k: 'rune', param: 'need' },
  '裝備': { k: 'equip', param: 'need' }, '遺物': { k: 'relic', param: 'opt' }
};
const CHEST_KIND_LABEL = { gold: '金幣', scrap: '裝備碎片', essence: '附魔精華', ancientEssence: '太古精華', dust: '神性之石',
  soulOrigin: '魔魂本源', invitation: '邀請券', skillXp: '技能經驗', xp: '經驗', gem: '寶石', rune: '符文', equip: '裝備', relic: '遺物' };
function chestHeader() {
  const h = ['編號', '寶箱名稱', '寶箱品質', '初始解鎖', '等級', '升級金幣a', '升級金幣b', '寶箱鍛造經驗'];
  CHEST_RARITY_NAMES.forEach((n, i) => h.push('拆解經驗R' + i + '\n' + n));
  h.push('開啟掉落數');
  for (let i = 1; i <= CHEST_DROP_COLS; i++) h.push('掉落' + i);
  return h;
}
function chestRangeText(r) { return r[0] === r[1] ? numStr(r[0]) : numStr(r[0]) + '~' + numStr(r[1]); }
function chestDropText(d) {
  let s = CHEST_KIND_LABEL[d.k];
  if (d.p) s += ':' + chestRangeText(d.p);
  if (d.p2) s += ':' + chestRangeText(d.p2);
  if (!(d.q[0] === 1 && d.q[1] === 1)) s += '*' + chestRangeText(d.q);
  return s + '=' + numStr(d.w);
}
function chestRefCounts() {   // 符文總數、遺物編號：直接讀資料檔，表格寫了不存在的階級／編號就整次中止
  const out = { runes: 0, relics: new Set() };
  try { out.runes = evalLiteral(extractLiteral(readUtf8(JS.runes), 'RUNES').literal).length; } catch (e) {}
  try { evalLiteral(extractLiteral(readUtf8(JS.relic), 'RELICS').literal).forEach(r => out.relics.add(r.id)); } catch (e) {}
  return out;
}
function chestParseRange(text, label, isInt) {
  const m = /^\s*(-?\d+(?:\.\d+)?)\s*(?:[~～]\s*(-?\d+(?:\.\d+)?)\s*)?$/.exec(text);
  if (!m) throw new Error(label + '「' + text + '」不是數字或 a~b 範圍');
  const lo = Number(m[1]), hi = m[2] === undefined ? lo : Number(m[2]);
  if (isInt && (!Number.isInteger(lo) || !Number.isInteger(hi))) throw new Error(label + '「' + text + '」必須是整數');
  if (hi < lo) throw new Error(label + '「' + text + '」範圍下限大於上限');
  return [lo, hi];
}
function chestParseDrop(cell, where, refs) {
  const text = String(cell).trim();
  const eq = text.lastIndexOf('=');
  if (eq < 0) throw new Error(where + '「' + text + '」缺少「=機率」（寫法：項目[:參數][*數量]=機率%）');
  const w = Number(text.slice(eq + 1).trim());
  if (!(w > 0) || !isFinite(w)) throw new Error(where + '「' + text + '」的機率必須是大於 0 的有限數字（每輪獨立掉落機率 %，可超過100）');
  let body = text.slice(0, eq).trim(), q = [1, 1];
  const qm = /^(.*?)\s*[×xX*]\s*([\d.~～\s]+)$/.exec(body);
  if (qm) { body = qm[1].trim(); q = chestParseRange(qm[2], where + '數量', true); }
  if (q[0] < 1) throw new Error(where + '「' + text + '」數量至少為 1');
  const parts = body.split(/[:：]/).map(s => s.trim());
  const def = CHEST_ITEM_KINDS[parts[0]];
  if (!def) throw new Error(where + '「' + text + '」的項目未知：「' + parts[0] + '」（可用：' + Object.keys(CHEST_ITEM_KINDS).join('／') + '）');
  const d = { k: def.k };
  if (parts.length > (def.k === 'equip' ? 3 : 2)) throw new Error(where + '「' + text + '」參數太多');
  if (def.param === 'none' && parts.length > 1) throw new Error(where + '「' + text + '」：' + parts[0] + '不帶參數');
  if (def.param === 'need' && (parts.length < 2 || parts[1] === '')) throw new Error(where + '「' + text + '」：' + parts[0] + '必須寫參數（例：' + parts[0] + ':3）');
  if (parts.length > 1 && parts[1] !== '') {
    let p;
    if (def.k === 'equip') {
      p = parts[1].split(/[~～]/).map(s => { s = s.trim(); const i = CHEST_RARITY_NAMES.indexOf(s); return i >= 0 ? String(i) : s; }).join('~');
      p = chestParseRange(p, where + '裝備品質', true);
      if (p[0] < 0 || p[1] >= CHEST_RARITY_NAMES.length) throw new Error(where + '「' + text + '」裝備品質須為 0～' + (CHEST_RARITY_NAMES.length - 1));
    } else {
      p = chestParseRange(parts[1], where + parts[0] + '參數', true);
      if (def.k === 'gem' && (p[0] < 1 || p[1] > CHEST_GEM_MAX_LEVEL)) throw new Error(where + '「' + text + '」寶石階級須為 1～' + CHEST_GEM_MAX_LEVEL);
      if (def.k === 'rune' && (p[0] < 1 || (refs.runes && p[1] > refs.runes))) throw new Error(where + '「' + text + '」符文階級須為 1～' + refs.runes);
      if (def.k === 'relic') {
        if (p[0] !== p[1]) throw new Error(where + '「' + text + '」遺物編號不可寫範圍');
        if (refs.relics.size && !refs.relics.has(p[0])) throw new Error(where + '「' + text + '」遺物編號 ' + p[0] + ' 不存在');
      }
    }
    d.p = p;
  }
  if (parts.length > 2 && parts[2] !== '') {
    d.p2 = chestParseRange(parts[2], where + '太古條數', true);
    if (d.p2[0] < 0) throw new Error(where + '「' + text + '」太古條數不可為負');
  }
  d.q = q; d.w = w;
  return d;
}
SCHEMAS.Chest = {
  name: 'Chest', jsFile: 'chest', sheet: 'Chest', vars: ['CHESTS'], noXlsxGen: true,
  header: chestHeader(),
  extract(src) {
    const out = [];
    evalLiteral(extractLiteral(src, 'CHESTS').literal).forEach(c => {
      const qName = Object.keys(CHEST_QUALITIES).find(k => CHEST_QUALITIES[k] === c.quality) || c.quality;
      c.levels.forEach((lv, i) => {
        const row = [numStr(c.id), c.name, qName, c.init ? '是' : '否', numStr(i + 1), numStr(c.a), numStr(c.b), numStr(lv.need)]
          .concat(lv.xp.map(numStr)).concat([Array.isArray(lv.rolls) ? chestRangeText(lv.rolls) : numStr(lv.rolls)]);
        for (let j = 0; j < CHEST_DROP_COLS; j++) row.push(lv.drops[j] ? chestDropText(lv.drops[j]) : '');
        out.push(row);
      });
    });
    return out;
  },
  rebuild(dataRows, header) {
    const get = rowGetter(header);
    const fail = msg => { throw new Error(msg); };
    const refs = chestRefCounts();
    const byId = new Map();
    dataRows.forEach((r, i) => {
      if (get(r, '編號').trim() === '') return;
      const where = 'Chest 表 第' + (i + 2) + '列';
      const num = (col, check, hint) => {
        let n; try { n = toNum(get(r, col)); } catch (e) { fail(where + '的「' + col + '」' + e.message); }
        if (!check(n)) fail(where + '：「' + col + '」' + hint);
        return n;
      };
      const id = num('編號', n => Number.isInteger(n) && n >= 1, '必須是正整數');
      const lv = num('等級', n => Number.isInteger(n) && n >= 1, '必須是正整數');
      let chest = byId.get(id);
      const prev = chest ? chest.levels[chest.levels.length - 1] : null;
      if (lv !== (chest ? chest.levels.length : 0) + 1) fail(where + '（編號 ' + id + '）：等級必須從 1 連續排列，這列應為第 ' + ((chest ? chest.levels.length : 0) + 1) + ' 級');
      // 整種寶箱共用的欄：第 1 級必填，之後留白沿用、填了必須相同
      const shared = (col, parse, field) => {
        const raw = get(r, col).trim();
        if (raw === '') { if (!chest) fail(where + '（編號 ' + id + '）：第 1 級的「' + col + '」不可空白'); return chest[field]; }
        const v = parse(raw);
        if (chest && chest[field] !== v) fail(where + '（編號 ' + id + '）：「' + col + '」整種寶箱必須一致（第 1 級為「' + chest[field] + '」）');
        return v;
      };
      const name = shared('寶箱名稱', s => s, 'name');
      const quality = shared('寶箱品質', s => { if (!CHEST_QUALITIES[s]) fail(where + '：「寶箱品質」須為 ' + Object.keys(CHEST_QUALITIES).join('／')); return CHEST_QUALITIES[s]; }, 'quality');
      const init = shared('初始解鎖', s => toBool(s), 'init');
      const a = shared('升級金幣a', s => { const n = Number(s); if (!(n >= 0) || !isFinite(n)) fail(where + '：「升級金幣a」必須是 ≥0 的數字'); return n; }, 'a');
      const b = shared('升級金幣b', s => { const n = Number(s); if (!(n >= 0) || !isFinite(n)) fail(where + '：「升級金幣b」必須是 ≥0 的數字'); return n; }, 'b');
      if (!chest) { chest = { id, name, quality, init, a, b, levels: [] }; byId.set(id, chest); }
      const perLevel = (col, check, hint, prevVal) => {
        if (get(r, col).trim() === '') { if (prevVal === undefined) fail(where + '（編號 ' + id + '）：第 1 級的「' + col + '」不可空白'); return prevVal; }
        return num(col, check, hint);
      };
      const need = perLevel('寶箱鍛造經驗', n => n > 0, '必須大於 0', prev ? prev.need : undefined);
      const xp = CHEST_RARITY_NAMES.map((n, ri) => perLevel('拆解經驗R' + ri, v => v >= 0, '不得為負數', prev ? prev.xp[ri] : undefined));
      let rolls;   // 整數＝固定輪數；a~b＝每開 1 個在範圍內隨機輪數（存成 [a, b]）
      const rollsRaw = get(r, '開啟掉落數').trim();
      if (rollsRaw === '') {
        if (!prev) fail(where + '（編號 ' + id + '）：第 1 級的「開啟掉落數」不可空白');
        rolls = prev.rolls;
      } else {
        let rg; try { rg = chestParseRange(rollsRaw, '開啟掉落數', true); } catch (e) { fail(where + '的' + e.message); }
        if (rg[0] < 1 || rg[1] > 100) fail(where + '：「開啟掉落數」必須是 1～100 的整數（或 a~b 範圍）');
        rolls = rg[0] === rg[1] ? rg[0] : rg;
      }
      let drops = [];
      for (let j = 1; j <= CHEST_DROP_COLS; j++) {
        const cell = get(r, '掉落' + j).trim();
        if (cell !== '') drops.push(chestParseDrop(cell, where + '「掉落' + j + '」', refs));
      }
      if (!drops.length) {
        if (!prev) fail(where + '（編號 ' + id + '）：第 1 級至少要有一個掉落格');
        drops = prev.drops;
      }
      chest.levels.push({ need, xp, rolls, drops });
    });
    if (!byId.size) fail('Chest 表沒有任何寶箱列');
    const entries = Array.from(byId.values()).map(c => '  { id: ' + c.id + ', name: ' + quoteStr(c.name) + ', quality: ' + quoteStr(c.quality) +
      ', init: ' + c.init + ', a: ' + numStr(c.a) + ', b: ' + numStr(c.b) + ', levels: [\n' +
      c.levels.map(l => '    { need: ' + numStr(l.need) + ', xp: ' + jsLit(l.xp) + ', rolls: ' + jsLit(l.rolls) + ', drops: [\n' +
        l.drops.map(d => '      ' + jsLit(d)).join(',\n') + '\n    ] }').join(',\n') + '\n  ] }');
    return { CHESTS: 'var CHESTS = [\n' + entries.join(',\n') + '\n];' };
  }
};

const TABLE_ORDER = ['Skills2', 'Status', 'Gems', 'Talents', 'Equipment_Affix', 'NPC', 'Zones', 'Task', 'Runes', 'Gem_resonance', 'Achievement', 'Relics', 'Chest'];

/* ===========================================================================
   模式：--gen / --sync / --apply
   =========================================================================== */
function csvPathOf(name) { return path.join(CSV_DIR, name + '.csv'); }
function xlsxPathOf(name) { return path.join(XLSX_DIR, name + '.xlsx'); }

/* 讀取各目標 JS。缺檔就略過（不是每個環境都帶齊全部檔案——例如測試複製出的最小專案）；
   真的有表要用到缺的檔時，再由該表的 extract／rebuild 報錯。 */
function readAllJs() {
  const m = {};
  Object.keys(JS).forEach(k => { if (fs.existsSync(JS[k])) m[k] = readUtf8(JS[k]); });
  return m;
}
function existingJsKeys() { return Object.keys(JS).filter(k => fs.existsSync(JS[k])); }
function cmdGen(only) {
  const srcMap = readAllJs();
  TABLE_ORDER.forEach(name => {
    if (only && name !== only) return; // --gen <表名>：只重生指定表，不動其他表
    const sc = SCHEMAS[name];
    const dataRows = sc.extract(srcMap[sc.jsFile]);
    const rows = [sc.header].concat(dataRows);
    writeUtf8(csvPathOf(name), csvStringify(rows));
    if (sc.noXlsxGen) {   // AI_RULES 8.5：不手拼 xlsx XML；xlsx 由 Excel 本身建立／更新
      console.log('  ✔ ' + name + '：' + dataRows.length + ' 列 → CSV（xlsx 請用 tools/excel-create-table.ps1 或 excel-update-sheets.ps1，本工具不寫）');
      return;
    }
    writeXlsx(xlsxPathOf(name), sc.sheet, rows, sc.extraSheets);
    console.log('  ✔ ' + name + '：' + dataRows.length + ' 列 → CSV + xlsx');
  });
  console.log('[gen] 已由 JS 產生' + (only ? '「' + only + '」表' : '七表') + '。');
}

/* --dump-json <表名> <輸出路徑>：把「目前的 CSV」＋說明頁整理成 excel-create-table.ps1／excel-update-sheets.ps1 吃的 JSON。
   用 CSV 當內容（使用者在 Excel 的編輯經 --sync 進了 CSV），所以不會洗掉他的修改。 */
function cmdDumpJson(name, outPath) {
  const sc = SCHEMAS[name];
  if (!sc || !outPath) { console.error('用法：--dump-json <表名> <輸出路徑>'); process.exit(1); }
  let rows = csvParse(readUtf8(csvPathOf(name))).filter(r => r.length > 1 || (r[0] || '') !== '');
  if (name === 'Runes') rows = annotateRuneRows(rows);   // 備註欄的能力中文名稱說明依目前內容重新產生
  const sheets = [{ name: sc.sheet, rows: rows, widths: sc.widths || undefined, table: true }];
  (sc.extraSheets || []).forEach(s => sheets.push({ name: s.name, rows: s.rows }));
  fs.writeFileSync(outPath, JSON.stringify({ sheets: sheets }), 'utf8');
  console.log('  ✔ ' + name + '：' + rows.length + ' 列 + ' + (sheets.length - 1) + ' 張說明頁 → ' + outPath);
}

function cmdSync() {
  TABLE_ORDER.forEach(name => {
    const xp = xlsxPathOf(name);
    if (!fs.existsSync(xp)) { console.log('  – ' + name + '：無 xlsx，略過'); return; }
    let rows;
    try { rows = readXlsxRows(xp); }
    catch (e) { console.error('  ✗ ' + name + ' 讀取 xlsx 失敗（可能被 Excel 鎖定）：' + e.message); process.exit(2); }
    writeUtf8(csvPathOf(name), csvStringify(rows));
    console.log('  ✔ ' + name + '：xlsx → CSV（' + rows.length + ' 列）');
  });
  console.log('[sync] 已由 xlsx 轉出 CSV。');
}

function cmdApply(only) {
  const srcMap = readAllJs();
  const newSrc = Object.assign({}, srcMap);
  const changes = []; // {name, var, changed}
  let hadError = false;

  TABLE_ORDER.forEach(name => {
    if (only && name !== only) return;
    const sc = SCHEMAS[name];
    const cp = csvPathOf(name);
    if (!fs.existsSync(cp)) { console.log('  – ' + name + '：無 CSV，略過'); return; }
    const rawRows = csvParse(readUtf8(cp));
    const allRows = rawRows.filter(r => r.length > 1 && r.some(c => String(c).trim() !== ''));
    if (!allRows.length) { console.log('  – ' + name + '：CSV 空，略過'); return; }
    const header = allRows[0];
    const dataRows = allRows.slice(1);
    const headerIndex = rawRows.indexOf(header);
    let vfxIssues;
    try { vfxIssues = validateVfxTable(name, rawRows.slice(headerIndex + 1), header, { startRow: headerIndex + 2 }); }
    catch (e) { console.error('  ✗ ' + name + ' 特效檔案檢查失敗：' + e.message); hadError = true; return; }
    if (vfxIssues.length) {
      console.error('  ✗ ' + name + ' 特效配置有 ' + vfxIssues.length + ' 個問題：\n  ' + vfxIssues.join('\n\n  '));
      hadError = true; return;
    }
    let rebuilt;
    try { rebuilt = sc.rebuild(dataRows, header, srcMap[sc.jsFile]); }
    catch (e) { console.error('  ✗ ' + name + ' 重建失敗：' + e.message); hadError = true; return; }
    Object.keys(rebuilt).forEach(varName => {
      let loc;
      try { loc = extractLiteral(newSrc[sc.jsFile], varName); }
      catch (e) { console.error('  ✗ ' + name + '/' + varName + ' 定位失敗：' + e.message); hadError = true; return; }
      const newBlock = rebuilt[varName];
      // 語意比對：eval 舊/新字面值深度比較，數值/結構一致即視為無變更（僅格式差異不算）。
      // 僅在「語意有變更」時才就地替換該區塊，避免無編輯時仍反覆重排、抹掉手寫註解、產生無謂 diff。
      const evaluate = sc.evaluate || evalLiteral;
      const oldVal = evaluate(loc.literal);
      const newVal = evaluate(extractLiteral(newBlock, varName).literal);
      const changed = !deepEqual(oldVal, newVal);
      if (changed) newSrc[sc.jsFile] = newSrc[sc.jsFile].slice(0, loc.declStart) + newBlock + newSrc[sc.jsFile].slice(loc.end);
      changes.push({ name, varName, changed, file: sc.jsFile });
    });
  });

  const changed = changes.filter(c => c.changed);
  console.log('=== config_tables apply ' + (WRITE ? '(--write)' : '(dry-run)') + ' ===');
  console.log('重建字面值 ' + changes.length + ' 個（語意變更 ' + changed.length + '）');
  changed.forEach(c => console.log('  • ' + c.name + ' / ' + c.varName + '（' + c.file + '.js）語意有變更'));

  if (hadError) { console.log('\n設定檢查未通過，整次套用已中止，任何遊戲 JS 都未覆寫，保留原本可執行設定。\n請依上方 Excel 格位／欄位說明修正、儲存，再重新執行「套用參數.bat」。'); process.exit(2); }
  if (!WRITE) { console.log('\n這是試跑。加 --write 實際寫回 JS。'); return; }
  if (!changed.length) { console.log('\n無語意變更，未寫檔（CSV 與 JS 一致）。'); return; }

  // 寫入：備份 → 只覆蓋有變更的檔 → node --check → 失敗還原
  const touched = Array.from(new Set(changed.map(c => c.file)));
  const backups = {}; existingJsKeys().forEach(f => { backups[f] = fs.readFileSync(JS[f], 'utf8'); });
  try {
    touched.forEach(f => fs.writeFileSync(JS[f], newSrc[f], 'utf8'));
    existingJsKeys().forEach(f => execFileSync(process.execPath, ['--check', JS[f]]));
    try { fs.writeFileSync(path.join(ROOT, 'params_version.txt'), String(pseudoStamp())); } catch (e) {}
    console.log('\n✔ 已寫回 JS 並通過語法檢查。請在遊戲頂欄點擊更新。');
  } catch (err) {
    Object.keys(backups).forEach(f => fs.writeFileSync(JS[f], backups[f], 'utf8'));
    console.log('\n✗ 寫入後驗證失敗，已還原所有 JS。錯誤：' + err.message);
    process.exit(1);
  }
}
function deepEqual(a, b) {
  if (a === b) return true;
  if (typeof a !== typeof b) return false;
  if (a && b && typeof a === 'object') {
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    const ka = Object.keys(a), kb = Object.keys(b);
    if (ka.length !== kb.length) return false;
    for (const k of ka) { if (!Object.prototype.hasOwnProperty.call(b, k)) return false; if (!deepEqual(a[k], b[k])) return false; }
    return true;
  }
  return false;
}
function pseudoStamp() {
  // 本機更新提示只比較版本檔內容，用自增避免依賴 Date.now。
  try { const cur = Number(fs.readFileSync(path.join(ROOT, 'params_version.txt'), 'utf8').trim()) || 0; return cur + 1; }
  catch (e) { return 1; }
}

/* ---- 進入點 ---- */
if (require.main === module) {
if (process.argv.slice(2).includes('Skills')) {
  console.error('Skills 表已移除，現行技能請使用 Skills2。');
  process.exit(1);
}
if (process.argv.includes('--dump-json')) {
  const at = process.argv.indexOf('--dump-json');
  cmdDumpJson(process.argv[at + 1], process.argv[at + 2]);
  process.exit(0);
}
const mode = process.argv.includes('--gen') ? 'gen'
  : process.argv.includes('--sync') ? 'sync'
  : process.argv.includes('--apply') ? 'apply' : '';
const only = process.argv.find(a => TABLE_ORDER.includes(a));
if (mode === 'gen') cmdGen(only);
else if (mode === 'sync') cmdSync();
else if (mode === 'apply') cmdApply(only);
else {
  console.log('用法：node tools/config_tables.cjs [--gen | --sync | --apply [--write]] [Skills2|Status|Gems|Talents|Equipment_Affix|NPC|Task|Runes|Gem_resonance|Achievement|Relics|Chest]');
  process.exit(1);
}

}
module.exports={RELIC_EFFECT_KEYS,annotateRuneRows,runewordCells,RW_ACT_PARAMS,SCHEMAS,csvParse,csvStringify,readXlsxRows,extractLiteral,evalLiteral,validateVfxTable};
