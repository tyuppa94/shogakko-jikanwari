(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    var layouts = null;
    try {
      layouts = require('./excel-layouts.js');
    } catch (e) {}
    if (!layouts || !layouts.workload || !layouts.timetable) {
      try {
        var fs = require('fs');
        var path = require('path');
        var code = fs.readFileSync(path.join(__dirname, 'excel-layouts.js'), 'utf8');
        layouts = new Function(code + '; return typeof ORIGINAL_TEMPLATES !== "undefined" ? ORIGINAL_TEMPLATES : null;')();
      } catch (e2) {}
    }
    if (!layouts && typeof globalThis !== 'undefined' && globalThis.ORIGINAL_TEMPLATES) {
      layouts = globalThis.ORIGINAL_TEMPLATES;
    }
    module.exports = factory(layouts, root);
  } else {
    root.TimetableIO = factory(root.ORIGINAL_TEMPLATES || null, root);
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, function (ORIGINAL_TEMPLATES, root) {
  'use strict';

  // =========================================================================
  // 1. 基本定数
  // =========================================================================
  var SUBJECTS = [
    { id: 'jp', name: '国語', shortName: '国語' },
    { id: 'writing', name: '書写', shortName: '書写' },
    { id: 'social', name: '社会', shortName: '社会' },
    { id: 'math', name: '算数', shortName: '算数' },
    { id: 'science', name: '理科', shortName: '理科' },
    { id: 'life', name: '生活', shortName: '生活' },
    { id: 'music', name: '音楽', shortName: '音楽' },
    { id: 'art', name: '図工', shortName: '図工' },
    { id: 'home', name: '家庭科', shortName: '家庭科' },
    { id: 'pe', name: '体育', shortName: '体育' },
    { id: 'ethics', name: '道徳', shortName: '道徳' },
    { id: 'activity', name: '学活', shortName: '学活' },
    { id: 'integrated', name: '総合・潤い', shortName: '総合' },
    { id: 'gs', name: 'GS', shortName: 'GS' },
    { id: 'jp_math', name: '国・算', shortName: '国・算' },
    { id: 'club', name: 'クラブ', shortName: 'クラブ' }
  ];

  var DAYS = ['月', '火', '水', '木', '金'];

  var ROOMS = {
    classroom: '普通教室',
    science: '理科室',
    music1: '音楽室①',
    music2: '音楽室②',
    art: '図工室',
    home: '家庭科室',
    pe: '体育館・運動場',
    club: 'クラブ・委員会'
  };

  var SUBJECT_MAP = {};
  for (var i = 0; i < SUBJECTS.length; i++) {
    SUBJECT_MAP[SUBJECTS[i].id] = SUBJECTS[i];
  }

  var DEFAULT_PERIODS = {
    1: [5, 5, 5, 5, 5],
    2: [5, 6, 5, 5, 5],
    3: [5, 6, 5, 5, 6],
    4: [5, 6, 6, 6, 6],
    5: [5, 6, 6, 6, 6],
    6: [5, 6, 6, 6, 6]
  };

  var DEFAULT_RULES = {
    scienceNoOverlap56: true,
    musicTwoRooms: true,
    homeNoOverlap56: true,
    artRoomMode: 'shared',
    jpWritingDailyMax1: true,
    mathDailyMax1: true,
    requireSelfClass: true,
    maxSimultaneousPe: 6,
    sameGradePeNoOverlap: true
  };

  var EXCHANGE_CORE_SUBJECTS_56 = ['jp', 'writing', 'social', 'math', 'home', 'pe'];
  var EXCHANGE_CORE_SUBJECTS_4 = ['jp', 'math'];

  // =========================================================================
  // 2. 汎用ユーティリティ
  // =========================================================================
  function deepClone(obj) {
    if (obj === null || typeof obj !== 'object') return obj;
    if (Array.isArray(obj)) {
      var arr = new Array(obj.length);
      for (var j = 0; j < obj.length; j++) arr[j] = deepClone(obj[j]);
      return arr;
    }
    var out = {};
    var keys = Object.keys(obj);
    for (var k = 0; k < keys.length; k++) {
      out[keys[k]] = deepClone(obj[keys[k]]);
    }
    return out;
  }

  function toHankaku(str) {
    if (str == null) return '';
    return String(str)
      .replace(/[０-９Ａ-Ｚａ-ｚ]/g, function (s) {
        return String.fromCharCode(s.charCodeAt(0) - 0xFEE0);
      })
      .replace(/　/g, ' ')
      .replace(/[～〜~－―ー−]/g, '～');
  }

  function toZenkakuNum(str) {
    return String(str).replace(/[0-9]/g, function (d) {
      return String.fromCharCode(d.charCodeAt(0) + 0xFEE0);
    });
  }

  function colToIndex(colStr) {
    var idx = 0;
    for (var c = 0; c < colStr.length; c++) {
      idx = idx * 26 + (colStr.charCodeAt(c) - 64);
    }
    return idx - 1;
  }

  function indexToCol(idx) {
    var s = '';
    var n = idx + 1;
    while (n > 0) {
      var rem = (n - 1) % 26;
      s = String.fromCharCode(65 + rem) + s;
      n = Math.floor((n - 1) / 26);
    }
    return s;
  }

  function parseCellRef(ref) {
    var m = /^([A-Z]+)(\d+)$/.exec(ref);
    if (!m) return null;
    return { col: m[1], colIdx: colToIndex(m[1]), row: parseInt(m[2], 10) };
  }

  function escapeXml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
  }

  function unescapeXml(str) {
    if (!str) return '';
    return str
      .replace(/&#x([0-9A-Fa-f]+);/g, function (_, hex) {
        return String.fromCodePoint(parseInt(hex, 16));
      })
      .replace(/&#(\d+);/g, function (_, dec) {
        return String.fromCodePoint(parseInt(dec, 10));
      })
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&');
  }

  function utf8Encode(str) {
    if (typeof TextEncoder !== 'undefined') {
      return new TextEncoder().encode(String(str));
    }
    return Uint8Array.from(Buffer.from(String(str), 'utf8'));
  }

  function utf8Decode(bytes) {
    if (typeof TextDecoder !== 'undefined') {
      return new TextDecoder('utf-8').decode(bytes);
    }
    return Buffer.from(bytes).toString('utf8');
  }

  function excelSerialToday() {
    var now = new Date();
    // 日本標準時(UTC+9)基準のローカル日付を算出
    var jst = new Date(now.getTime() + 9 * 3600 * 1000);
    var utcMidnight = Date.UTC(jst.getUTCFullYear(), jst.getUTCMonth(), jst.getUTCDate());
    return Math.floor(utcMidnight / 86400000) + 25569;
  }

  function formatDateJa() {
    var now = new Date();
    var jst = new Date(now.getTime() + 9 * 3600 * 1000);
    return jst.getUTCFullYear() + '年' + (jst.getUTCMonth() + 1) + '月' + jst.getUTCDate() + '日';
  }

  function roundHalf(n) {
    return Math.round(n * 2) / 2;
  }

  // =========================================================================
  // 3. 純JS ZIP リーダー・ライター & XML パーサ
  // =========================================================================
  var CRC32_TABLE = (function () {
    var tbl = new Uint32Array(256);
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) {
        c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      }
      tbl[n] = c >>> 0;
    }
    return tbl;
  })();

  function crc32(bytes) {
    var c = 0xffffffff;
    for (var i = 0; i < bytes.length; i++) {
      c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
  }

  function buildZipStored(entries) {
    var localParts = [];
    var centralParts = [];
    var offset = 0;

    for (var i = 0; i < entries.length; i++) {
      var entry = entries[i];
      var nameBytes = utf8Encode(entry.name);
      var dataBytes = typeof entry.data === 'string' ? utf8Encode(entry.data) : entry.data;
      var crc = crc32(dataBytes);
      var size = dataBytes.length;

      // Local File Header (30 bytes + filename)
      var lh = new Uint8Array(30 + nameBytes.length);
      var ldv = new DataView(lh.buffer);
      ldv.setUint32(0, 0x04034b50, true);
      ldv.setUint16(4, 20, true); // version needed
      ldv.setUint16(6, 0x0800, true); // UTF-8 filename flag
      ldv.setUint16(8, 0, true); // method 0 (stored)
      ldv.setUint16(10, 0, true); // mod time
      ldv.setUint16(12, 0x5421, true); // mod date
      ldv.setUint32(14, crc, true);
      ldv.setUint32(18, size, true);
      ldv.setUint32(22, size, true);
      ldv.setUint16(26, nameBytes.length, true);
      ldv.setUint16(28, 0, true); // extra len
      lh.set(nameBytes, 30);

      localParts.push(lh, dataBytes);

      // Central Directory Header (46 bytes + filename)
      var ch = new Uint8Array(46 + nameBytes.length);
      var cdv = new DataView(ch.buffer);
      cdv.setUint32(0, 0x02014b50, true);
      cdv.setUint16(4, 20, true);
      cdv.setUint16(6, 20, true);
      cdv.setUint16(8, 0x0800, true);
      cdv.setUint16(10, 0, true);
      cdv.setUint16(12, 0, true);
      cdv.setUint16(14, 0x5421, true);
      cdv.setUint32(16, crc, true);
      cdv.setUint32(20, size, true);
      cdv.setUint32(24, size, true);
      cdv.setUint16(28, nameBytes.length, true);
      cdv.setUint16(30, 0, true);
      cdv.setUint16(32, 0, true);
      cdv.setUint16(34, 0, true);
      cdv.setUint16(36, 0, true);
      cdv.setUint32(38, 0, true);
      cdv.setUint32(42, offset, true);
      ch.set(nameBytes, 46);

      centralParts.push(ch);
      offset += lh.length + dataBytes.length;
    }

    var cdSize = 0;
    for (var j = 0; j < centralParts.length; j++) cdSize += centralParts[j].length;

    // End of Central Directory (22 bytes)
    var eocd = new Uint8Array(22);
    var edv = new DataView(eocd.buffer);
    edv.setUint32(0, 0x06054b50, true);
    edv.setUint16(4, 0, true);
    edv.setUint16(6, 0, true);
    edv.setUint16(8, entries.length, true);
    edv.setUint16(10, entries.length, true);
    edv.setUint32(12, cdSize, true);
    edv.setUint32(16, offset, true);
    edv.setUint16(20, 0, true);

    var totalLen = offset + cdSize + 22;
    var result = new Uint8Array(totalLen);
    var pos = 0;
    for (var a = 0; a < localParts.length; a++) {
      result.set(localParts[a], pos);
      pos += localParts[a].length;
    }
    for (var b = 0; b < centralParts.length; b++) {
      result.set(centralParts[b], pos);
      pos += centralParts[b].length;
    }
    result.set(eocd, pos);
    return result;
  }

  async function inflateRawBytes(bytes) {
    if (typeof process !== 'undefined' && process.versions && process.versions.node) {
      var zlib = require('zlib');
      return new Uint8Array(zlib.inflateRawSync(bytes));
    }
    if (typeof DecompressionStream !== 'undefined') {
      var ds = new DecompressionStream('deflate-raw');
      var stream = new Blob([bytes]).stream().pipeThrough(ds);
      var ab = await new Response(stream).arrayBuffer();
      return new Uint8Array(ab);
    }
    throw new Error('このブラウザ環境は Deflate 解凍に対応していません。');
  }

  async function readZipEntries(arrayBuffer) {
    var u8 = arrayBuffer instanceof Uint8Array ? arrayBuffer : new Uint8Array(arrayBuffer);
    var dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);

    // EOCD 検索
    var eocdOffset = -1;
    var minOff = Math.max(0, u8.length - 65558);
    for (var p = u8.length - 22; p >= minOff; p--) {
      if (dv.getUint32(p, true) === 0x06054b50) {
        eocdOffset = p;
        break;
      }
    }
    if (eocdOffset < 0) {
      throw new Error('有効なXLSX（ZIP）ファイルではありません。');
    }

    var totalEntries = dv.getUint16(eocdOffset + 10, true);
    var cdOffset = dv.getUint32(eocdOffset + 16, true);
    var files = {};
    var ptr = cdOffset;

    for (var i = 0; i < totalEntries; i++) {
      if (dv.getUint32(ptr, true) !== 0x02014b50) {
        throw new Error('ZIPの中央ディレクトリが破損しています。');
      }
      var method = dv.getUint16(ptr + 10, true);
      var compSize = dv.getUint32(ptr + 20, true);
      var nameLen = dv.getUint16(ptr + 28, true);
      var extraLen = dv.getUint16(ptr + 30, true);
      var commentLen = dv.getUint16(ptr + 32, true);
      var localOff = dv.getUint32(ptr + 42, true);

      var name = utf8Decode(u8.subarray(ptr + 46, ptr + 46 + nameLen));
      ptr += 46 + nameLen + extraLen + commentLen;

      if (dv.getUint32(localOff, true) !== 0x04034b50) continue;
      var lNameLen = dv.getUint16(localOff + 26, true);
      var lExtraLen = dv.getUint16(localOff + 28, true);
      var dataStart = localOff + 30 + lNameLen + lExtraLen;
      var compSlice = u8.subarray(dataStart, dataStart + compSize);

      if (method === 0) {
        files[name] = new Uint8Array(compSlice);
      } else if (method === 8) {
        files[name] = await inflateRawBytes(compSlice);
      } else {
        throw new Error('未対応のZIP圧縮方式(' + method + ')が含まれています: ' + name);
      }
    }
    return files;
  }

  function extractTextWithoutPhonetic(xmlFragment) {
    if (!xmlFragment) return '';
    // <rPh>...</rPh> (フリガナ) と <phoneticPr> を完全に除去してから <t> を結合する
    var cleaned = xmlFragment
      .replace(/<rPh\b[^>]*>[\s\S]*?<\/rPh>/g, '')
      .replace(/<phoneticPr\b[^>]*\/>/g, '')
      .replace(/<phoneticPr\b[^>]*>[\s\S]*?<\/phoneticPr>/g, '');
    var out = '';
    var re = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g;
    var m;
    while ((m = re.exec(cleaned)) !== null) {
      out += unescapeXml(m[1]);
    }
    return out;
  }

  function parseSharedStrings(xmlText) {
    var list = [];
    var siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
    var m;
    while ((m = siRe.exec(xmlText)) !== null) {
      list.push(extractTextWithoutPhonetic(m[1]));
    }
    return list;
  }

  function parseXmlAttributes(attrStr) {
    var attrs = {};
    var re = /([a-zA-Z0-9_:-]+)\s*=\s*"([^"]*)"/g;
    var m;
    while ((m = re.exec(attrStr)) !== null) {
      attrs[m[1]] = unescapeXml(m[2]);
    }
    return attrs;
  }

  function parseWorksheetCells(xmlText, sharedStrings) {
    var cells = {};
    var rows = {};
    var maxRow = 0;
    var maxCol = 0;

    var rowRe = /<row\b([^>]*)>([\s\S]*?)<\/row>/g;
    var rm;
    while ((rm = rowRe.exec(xmlText)) !== null) {
      var rAttrs = parseXmlAttributes(rm[1]);
      var rowNum = parseInt(rAttrs.r || '0', 10);
      if (rowNum > maxRow) maxRow = rowNum;
      var body = rm[2];
      var cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
      var cm;
      while ((cm = cellRe.exec(body)) !== null) {
        var cAttrs = parseXmlAttributes(cm[1]);
        var ref = cAttrs.r;
        if (!ref) continue;
        var parsedRef = parseCellRef(ref);
        if (!parsedRef) continue;
        if (parsedRef.colIdx > maxCol) maxCol = parsedRef.colIdx;
        if (parsedRef.row > maxRow) maxRow = parsedRef.row;

        var inner = cm[2] || '';
        var t = cAttrs.t || '';
        var val = '';
        if (t === 's') {
          var vMatch = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(inner);
          if (vMatch) {
            var idx = parseInt(vMatch[1], 10);
            val = sharedStrings[idx] !== undefined ? sharedStrings[idx] : '';
          }
        } else if (t === 'inlineStr') {
          var isMatch = /<is\b[^>]*>([\s\S]*?)<\/is>/.exec(inner);
          val = isMatch ? extractTextWithoutPhonetic(isMatch[1]) : extractTextWithoutPhonetic(inner);
        } else if (t === 'str' || t === 'e') {
          var sMatch = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(inner);
          val = sMatch ? unescapeXml(sMatch[1]) : '';
        } else if (t === 'b') {
          var bMatch = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(inner);
          val = bMatch && bMatch[1].trim() === '1';
        } else {
          var nMatch = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(inner);
          if (nMatch && nMatch[1] !== '') {
            var num = Number(nMatch[1]);
            val = isNaN(num) ? unescapeXml(nMatch[1]) : num;
          }
        }

        if (val !== '' && val !== null && val !== undefined) {
          cells[ref] = val;
          if (!rows[parsedRef.row]) rows[parsedRef.row] = {};
          rows[parsedRef.row][parsedRef.col] = val;
        }
      }
    }
    return { cells: cells, rows: rows, maxRow: maxRow, maxCol: maxCol };
  }

  async function parseXlsxBuffer(arrayBuffer) {
    var files = await readZipEntries(arrayBuffer);
    var sharedStrings = [];
    if (files['xl/sharedStrings.xml']) {
      sharedStrings = parseSharedStrings(utf8Decode(files['xl/sharedStrings.xml']));
    }

    var relsMap = {};
    if (files['xl/_rels/workbook.xml.rels']) {
      var relXml = utf8Decode(files['xl/_rels/workbook.xml.rels']);
      var relRe = /<Relationship\b([^>]+)\/?>/g;
      var rm;
      while ((rm = relRe.exec(relXml)) !== null) {
        var ra = parseXmlAttributes(rm[1]);
        if (ra.Id && ra.Target) {
          var target = ra.Target.replace(/^\//, '');
          if (target.indexOf('xl/') !== 0) target = 'xl/' + target;
          relsMap[ra.Id] = target;
        }
      }
    }

    var sheets = [];
    if (files['xl/workbook.xml']) {
      var wbXml = utf8Decode(files['xl/workbook.xml']);
      var shRe = /<sheet\b([^>]+)\/?>/g;
      var sm;
      while ((sm = shRe.exec(wbXml)) !== null) {
        var sa = parseXmlAttributes(sm[1]);
        var rId = sa['r:id'] || '';
        var targetPath = relsMap[rId] || ('xl/worksheets/sheet' + (sheets.length + 1) + '.xml');
        if (files[targetPath]) {
          var parsed = parseWorksheetCells(utf8Decode(files[targetPath]), sharedStrings);
          sheets.push({
            name: sa.name || ('Sheet' + (sheets.length + 1)),
            path: targetPath,
            cells: parsed.cells,
            rows: parsed.rows,
            maxRow: parsed.maxRow,
            maxCol: parsed.maxCol
          });
        }
      }
    }

    if (sheets.length === 0 && files['xl/worksheets/sheet1.xml']) {
      var p1 = parseWorksheetCells(utf8Decode(files['xl/worksheets/sheet1.xml']), sharedStrings);
      sheets.push({ name: 'Sheet1', path: 'xl/worksheets/sheet1.xml', cells: p1.cells, rows: p1.rows, maxRow: p1.maxRow, maxCol: p1.maxCol });
    }

    return { sheets: sheets, sharedStrings: sharedStrings };
  }

  // =========================================================================
  // 4. Plan データ構造・プリセット・正規化・時数集計
  // =========================================================================
  function getStandardGradeHours(grade) {
    if (grade === 1) {
      return { jp: 7, writing: 1, math: 4, life: 3, music: 2, art: 2, pe: 3, ethics: 1, activity: 1, gs: 1 };
    }
    if (grade === 2) {
      return { jp: 6, jp_math: 1, writing: 1, math: 5, life: 3, music: 2, art: 2, pe: 3, ethics: 1, activity: 1, gs: 1 };
    }
    if (grade === 3) {
      return { jp: 6, writing: 1, social: 2, math: 5, science: 3, music: 1.5, art: 1.5, pe: 3, ethics: 1, activity: 1, integrated: 1, gs: 1 };
    }
    if (grade === 4) {
      return { jp: 6, writing: 1, social: 3, math: 5, science: 3, music: 1.5, art: 1.5, pe: 3, ethics: 1, activity: 1, integrated: 1, gs: 1, club: 1 };
    }
    return { jp: 4, writing: 1, social: 3, math: 5, science: 3, music: 1.5, art: 1.5, home: 1.5, pe: 2.5, ethics: 1, activity: 1, integrated: 1, gs: 2, club: 1 };
  }

  function createEmptyTimetableForClasses(counts) {
    var tt = {};
    for (var g = 1; g <= 6; g++) {
      var cCount = counts[g] || 0;
      for (var c = 1; c <= cCount; c++) {
        var cid = g + '-' + c;
        tt[cid] = { A: {}, B: {} };
        for (var d = 0; d < 5; d++) {
          tt[cid].A[d] = {};
          tt[cid].B[d] = {};
        }
      }
    }
    return tt;
  }

  function makeUnavailableShortTime() {
    var list = [];
    var labels = {};
    for (var d = 0; d < 5; d++) {
      var ps = [1, 5, 6];
      for (var i = 0; i < ps.length; i++) {
        list.push({ day: d, period: ps[i] });
        labels[d + '-' + ps[i]] = '✖';
      }
    }
    return { list: list, labels: labels };
  }

  function makeUnavailableKyomu() {
    var list = [
      { day: 0, period: 1 },
      { day: 0, period: 2 },
      { day: 0, period: 3 },
      { day: 0, period: 4 },
      { day: 2, period: 5 }
    ];
    var labels = {
      '0-1': '✖',
      '0-2': '✖',
      '0-3': '✖',
      '0-4': '✖',
      '2-5': '初任研'
    };
    return { list: list, labels: labels };
  }

  function createR8Specialists() {
    var kyomu = makeUnavailableKyomu();
    var st6 = makeUnavailableShortTime();
    var st7 = makeUnavailableShortTime();
    return [
      {
        id: 'spec_kyomu',
        name: '教務主任',
        roleLabel: '６年理科',
        musicRoom: null,
        shortTime: false,
        unavailable: kyomu.list,
        unavailableLabel: kyomu.labels,
        notes: '月1〜4不可、水5初任研'
      },
      {
        id: 'spec_honbu1',
        name: '本部１',
        roleLabel: '5年・6年理科',
        musicRoom: null,
        shortTime: false,
        unavailable: [],
        unavailableLabel: {},
        notes: ''
      },
      {
        id: 'spec_honbu2',
        name: '本部２',
        roleLabel: '3年・5年音楽・特支',
        musicRoom: 'music1',
        shortTime: false,
        unavailable: [],
        unavailableLabel: {},
        notes: '音楽室①'
      },
      {
        id: 'spec_honbu3',
        name: '本部３',
        roleLabel: '4年・6年音楽',
        musicRoom: 'music2',
        shortTime: false,
        unavailable: [],
        unavailableLabel: {},
        notes: '音楽室②'
      },
      {
        id: 'spec_honbu4',
        name: '本部４（山縣）',
        roleLabel: '5年・6年G・S',
        musicRoom: null,
        shortTime: false,
        unavailable: [],
        unavailableLabel: {},
        notes: ''
      },
      {
        id: 'spec_honbu5',
        name: '本部５',
        roleLabel: '3年・4年図工',
        musicRoom: null,
        shortTime: false,
        unavailable: [],
        unavailableLabel: {},
        notes: ''
      },
      {
        id: 'spec_honbu6',
        name: '本部６',
        roleLabel: '6年図工・4年書写',
        musicRoom: null,
        shortTime: true,
        unavailable: st6.list,
        unavailableLabel: st6.labels,
        notes: '時短勤務（1・5・6校時不可）'
      },
      {
        id: 'spec_honbu7',
        name: '本部７',
        roleLabel: '5年図工・3年書写',
        musicRoom: null,
        shortTime: true,
        unavailable: st7.list,
        unavailableLabel: st7.labels,
        notes: '時短勤務（1・5・6校時不可）'
      },
      {
        id: 'spec_honbu8',
        name: '本部８',
        roleLabel: '1年補助・補教',
        musicRoom: null,
        shortTime: false,
        unavailable: [],
        unavailableLabel: {},
        notes: ''
      }
    ];
  }

  function createR8PresetPlan() {
    var counts = { 1: 4, 2: 5, 3: 5, 4: 6, 5: 5, 6: 5 };
    var homeroomNames = {};
    var homeroomUnavailable = {};
    var assignments = {};
    var hours = {};

    for (var g = 1; g <= 6; g++) {
      for (var c = 1; c <= counts[g]; c++) {
        var cid = g + '-' + c;
        homeroomNames[cid] = g + '年' + c + '組担任';
        homeroomUnavailable[cid] = [];
        hours[cid] = getStandardGradeHours(g);
        assignments[cid] = {};
        var subKeys = Object.keys(hours[cid]);
        for (var s = 0; s < subKeys.length; s++) {
          assignments[cid][subKeys[s]] = cid;
        }
      }
    }

    // 3年専科
    for (var c3 = 1; c3 <= 5; c3++) {
      assignments['3-' + c3].writing = 'spec_honbu7';
      assignments['3-' + c3].music = 'spec_honbu2';
      assignments['3-' + c3].art = 'spec_honbu5';
    }

    // 4年教科担任＋専科
    for (var c4 = 1; c4 <= 6; c4++) {
      var pairBase = c4 <= 2 ? 1 : (c4 <= 4 ? 3 : 5);
      assignments['4-' + c4].jp = '4-' + pairBase;
      assignments['4-' + c4].math = '4-' + (pairBase + 1);
      assignments['4-' + c4].writing = 'spec_honbu6';
      assignments['4-' + c4].music = 'spec_honbu3';
      assignments['4-' + c4].art = 'spec_honbu5';
    }

    // 5年教科担任＋専科 (R8_持ち授業数（最新）.xlsx 記載どおり)
    for (var c5 = 1; c5 <= 5; c5++) {
      var id5 = '5-' + c5;
      assignments[id5].social = '5-1';
      assignments[id5].writing = (c5 === 1 || c5 === 4 || c5 === 5) ? '5-1' : ('5-' + c5);
      assignments[id5].jp = c5 <= 2 ? '5-2' : '5-5';
      assignments[id5].pe = c5 <= 3 ? '5-2' : '5-5';
      assignments[id5].math = c5 <= 3 ? '5-3' : '5-4';
      assignments[id5].home = c5 === 3 ? '5-3' : '5-4';
      assignments[id5].science = 'spec_honbu1';
      assignments[id5].music = 'spec_honbu2';
      assignments[id5].art = 'spec_honbu7';
      assignments[id5].gs = 'spec_honbu4';
    }

    // 6年教科担任＋専科 (R8_持ち授業数（最新）.xlsx 記載どおり)
    for (var c6 = 1; c6 <= 5; c6++) {
      var id6 = '6-' + c6;
      assignments[id6].social = '6-1';
      assignments[id6].writing = (c6 === 1 || c6 === 5) ? '6-1' : ('6-' + c6);
      assignments[id6].jp = c6 <= 2 ? '6-2' : '6-5';
      assignments[id6].pe = c6 <= 3 ? '6-2' : '6-5';
      assignments[id6].math = c6 <= 3 ? '6-3' : '6-4';
      assignments[id6].home = c6 === 3 ? '6-3' : '6-4';
      assignments[id6].science = c6 <= 3 ? 'spec_kyomu' : 'spec_honbu1';
      assignments[id6].music = 'spec_honbu3';
      assignments[id6].art = 'spec_honbu6';
      assignments[id6].gs = 'spec_honbu4';
    }

    return normalizePlan({
      meta: {
        year: '令和8年度',
        school: '',
        title: '令和8年度 時間割（30学級＋たけのこ）',
        updatedAt: formatDateJa()
      },
      counts: counts,
      hasSpecialNeeds: true,
      periods: deepClone(DEFAULT_PERIODS),
      specialists: createR8Specialists(),
      homeroomNames: homeroomNames,
      homeroomUnavailable: homeroomUnavailable,
      assignments: assignments,
      hours: hours,
      rules: deepClone(DEFAULT_RULES),
      timetable: createEmptyTimetableForClasses(counts),
      extraSlots: [],
      completedStages: [],
      importNotices: [
        'R8年度標準プリセット（全30学級＋たけのこ、5年4組=算数45・家庭1245 / 5年5組=国語345・体育45、教務主任=月1-4・水5初任研、本部6・7=時短）を読み込みました。'
      ]
    });
  }

  function createBlankPlan(opts) {
    opts = opts || {};
    var counts = {};
    var inCounts = opts.counts || {};
    for (var g = 1; g <= 6; g++) {
      var val = parseInt(inCounts[g], 10);
      counts[g] = isNaN(val) ? (g === 1 ? 2 : 2) : Math.max(0, Math.min(12, val));
    }
    var hasSpecialNeeds = opts.hasSpecialNeeds !== undefined ? !!opts.hasSpecialNeeds : false;
    var homeroomNames = {};
    var homeroomUnavailable = {};
    var assignments = {};
    var hours = {};

    var splitUpperSpecs = (counts[5] + counts[6]) >= 10;

    // 汎用専科（必要最小限の標準専科を用意。5・6年10組以上は理科・図工を2名体制に自動拡張）
    var specialists = [
      { id: 'spec_science', name: splitUpperSpecs ? '理科専科①' : '理科専科', roleLabel: splitUpperSpecs ? '5年理科' : '5・6年理科', musicRoom: null, shortTime: false, unavailable: [], unavailableLabel: {}, notes: '' },
      { id: 'spec_music1', name: '音楽専科①', roleLabel: '3・5年音楽', musicRoom: 'music1', shortTime: false, unavailable: [], unavailableLabel: {}, notes: '' },
      { id: 'spec_music2', name: '音楽専科②', roleLabel: '4・6年音楽', musicRoom: 'music2', shortTime: false, unavailable: [], unavailableLabel: {}, notes: '' },
      { id: 'spec_art1', name: '図工専科①', roleLabel: '3・4年図工', musicRoom: null, shortTime: false, unavailable: [], unavailableLabel: {}, notes: '' },
      { id: 'spec_art2', name: splitUpperSpecs ? '図工専科②' : '図工専科②', roleLabel: splitUpperSpecs ? '5年図工' : '5・6年図工', musicRoom: null, shortTime: false, unavailable: [], unavailableLabel: {}, notes: '' },
      { id: 'spec_gs', name: 'GS専科', roleLabel: '5・6年GS', musicRoom: null, shortTime: false, unavailable: [], unavailableLabel: {}, notes: '' }
    ];
    if (splitUpperSpecs) {
      specialists.splice(1, 0, { id: 'spec_science2', name: '理科専科②', roleLabel: '6年理科', musicRoom: null, shortTime: false, unavailable: [], unavailableLabel: {}, notes: '' });
      specialists.splice(6, 0, { id: 'spec_art3', name: '図工専科③', roleLabel: '6年図工', musicRoom: null, shortTime: false, unavailable: [], unavailableLabel: {}, notes: '' });
    }

    for (var gr = 1; gr <= 6; gr++) {
      for (var c = 1; c <= counts[gr]; c++) {
        var cid = gr + '-' + c;
        homeroomNames[cid] = gr + '年' + c + '組担任';
        homeroomUnavailable[cid] = [];
        hours[cid] = getStandardGradeHours(gr);
        assignments[cid] = {};
        var sks = Object.keys(hours[cid]);
        for (var s = 0; s < sks.length; s++) {
          assignments[cid][sks[s]] = cid;
        }
        if (gr === 3) {
          assignments[cid].music = 'spec_music1';
          assignments[cid].art = 'spec_art1';
        } else if (gr === 4) {
          assignments[cid].music = 'spec_music2';
          assignments[cid].art = 'spec_art1';
          if (counts[4] >= 2) {
            var pairIdx = ((c - 1) >> 1) * 2 + 1;
            var mate = Math.min(counts[4], pairIdx + 1);
            assignments[cid].jp = '4-' + pairIdx;
            assignments[cid].math = '4-' + mate;
          }
        } else if (gr === 5) {
          assignments[cid].science = 'spec_science';
          assignments[cid].music = 'spec_music1';
          assignments[cid].art = 'spec_art2';
          assignments[cid].gs = 'spec_gs';
        } else if (gr === 6) {
          assignments[cid].science = splitUpperSpecs ? 'spec_science2' : 'spec_science';
          assignments[cid].music = 'spec_music2';
          assignments[cid].art = splitUpperSpecs ? 'spec_art3' : 'spec_art2';
          assignments[cid].gs = 'spec_gs';
        }
      }
    }

    // 5・6年で2学級以上あるときは自動で均等な教科担任割り当てを提案
    for (var g56 = 5; g56 <= 6; g56++) {
      var n = counts[g56];
      if (n >= 2 && n <= 5) {
        for (var c56 = 1; c56 <= n; c56++) {
          var id56 = g56 + '-' + c56;
          if (n === 2) {
            assignments[id56].social = g56 + '-1';
            assignments[id56].jp = g56 + '-1';
            assignments[id56].writing = g56 + '-1';
            assignments[id56].math = g56 + '-2';
            assignments[id56].home = g56 + '-2';
            assignments[id56].pe = g56 + '-2';
          } else if (n === 3) {
            assignments[id56].social = g56 + '-1';
            assignments[id56].home = g56 + '-1';
            assignments[id56].writing = g56 + '-1';
            assignments[id56].jp = g56 + '-2';
            assignments[id56].pe = c56 <= 2 ? (g56 + '-2') : (g56 + '-3');
            assignments[id56].math = g56 + '-3';
          } else if (n === 4) {
            assignments[id56].social = g56 + '-1';
            assignments[id56].writing = g56 + '-1';
            assignments[id56].pe = g56 + '-2';
            assignments[id56].home = g56 + '-3';
            assignments[id56].jp = c56 <= 2 ? (g56 + '-2') : (g56 + '-4');
            assignments[id56].math = c56 <= 2 ? (g56 + '-3') : (g56 + '-4');
          } else {
            var half = Math.ceil(n / 2);
            assignments[id56].social = g56 + '-1';
            assignments[id56].jp = c56 <= half ? (g56 + '-2') : (g56 + '-' + n);
            assignments[id56].pe = c56 <= half ? (g56 + '-2') : (g56 + '-' + n);
            assignments[id56].math = c56 <= half ? (g56 + '-3') : (g56 + '-4');
            assignments[id56].home = c56 <= half ? (g56 + '-3') : (g56 + '-4');
            assignments[id56].writing = id56;
          }
        }
      } else if (n >= 6) {
        var base = 1;
        while (base <= n) {
          var rem = n - base + 1;
          var tSize = rem === 4 ? 4 : (rem === 2 ? 2 : 3);
          for (var off = 0; off < tSize; off++) {
            var cNum = base + off;
            var tCid = g56 + '-' + cNum;
            if (tSize === 2) {
              assignments[tCid].social = g56 + '-' + base;
              assignments[tCid].jp = g56 + '-' + base;
              assignments[tCid].writing = g56 + '-' + base;
              assignments[tCid].math = g56 + '-' + (base + 1);
              assignments[tCid].home = g56 + '-' + (base + 1);
              assignments[tCid].pe = g56 + '-' + (base + 1);
            } else if (tSize === 3) {
              assignments[tCid].social = g56 + '-' + base;
              assignments[tCid].home = g56 + '-' + base;
              assignments[tCid].writing = g56 + '-' + base;
              assignments[tCid].jp = g56 + '-' + (base + 1);
              assignments[tCid].pe = off < 2 ? (g56 + '-' + (base + 1)) : (g56 + '-' + (base + 2));
              assignments[tCid].math = g56 + '-' + (base + 2);
            } else {
              assignments[tCid].social = g56 + '-' + base;
              assignments[tCid].writing = g56 + '-' + base;
              assignments[tCid].pe = g56 + '-' + (base + 1);
              assignments[tCid].home = g56 + '-' + (base + 2);
              assignments[tCid].jp = off < 2 ? (g56 + '-' + (base + 1)) : (g56 + '-' + (base + 3));
              assignments[tCid].math = off < 2 ? (g56 + '-' + (base + 2)) : (g56 + '-' + (base + 3));
            }
          }
          base += tSize;
        }
      }
    }

    return normalizePlan({
      meta: {
        year: opts.year || '令和8年度',
        school: opts.school || '',
        title: opts.title || '新規時間割案',
        updatedAt: formatDateJa()
      },
      counts: counts,
      hasSpecialNeeds: hasSpecialNeeds,
      periods: deepClone(DEFAULT_PERIODS),
      specialists: specialists,
      homeroomNames: homeroomNames,
      homeroomUnavailable: homeroomUnavailable,
      assignments: assignments,
      hours: hours,
      rules: deepClone(DEFAULT_RULES),
      timetable: createEmptyTimetableForClasses(counts),
      extraSlots: [],
      completedStages: [],
      importNotices: []
    });
  }

  function normalizePlan(rawPlan) {
    var p = rawPlan ? deepClone(rawPlan) : createR8PresetPlan();
    p.meta = p.meta || {};
    p.meta.year = p.meta.year || '令和8年度';
    p.meta.school = p.meta.school || '';
    p.meta.title = p.meta.title || '時間割';
    p.meta.updatedAt = p.meta.updatedAt || formatDateJa();

    p.counts = p.counts || { 1: 4, 2: 5, 3: 5, 4: 6, 5: 5, 6: 5 };
    for (var g = 1; g <= 6; g++) {
      var cnt = parseInt(p.counts[g], 10);
      p.counts[g] = isNaN(cnt) ? 0 : Math.max(0, Math.min(12, cnt));
    }
    p.hasSpecialNeeds = !!p.hasSpecialNeeds;

    p.periods = p.periods || {};
    for (var gp = 1; gp <= 6; gp++) {
      if (!Array.isArray(p.periods[gp]) || p.periods[gp].length !== 5) {
        p.periods[gp] = deepClone(DEFAULT_PERIODS[gp]);
      } else {
        for (var d = 0; d < 5; d++) {
          var pv = parseInt(p.periods[gp][d], 10);
          p.periods[gp][d] = isNaN(pv) ? DEFAULT_PERIODS[gp][d] : Math.max(1, Math.min(7, pv));
        }
      }
    }

    p.rules = p.rules || {};
    var rKeys = Object.keys(DEFAULT_RULES);
    for (var rk = 0; rk < rKeys.length; rk++) {
      var k = rKeys[rk];
      if (p.rules[k] === undefined) p.rules[k] = DEFAULT_RULES[k];
    }
    if (p.rules.artRoomMode !== 'exclusive' && p.rules.artRoomMode !== 'shared') {
      p.rules.artRoomMode = 'shared';
    }
    p.rules.maxSimultaneousPe = Math.max(1, parseInt(p.rules.maxSimultaneousPe, 10) || 6);

    p.specialists = Array.isArray(p.specialists) ? p.specialists : [];
    for (var si = 0; si < p.specialists.length; si++) {
      var sp = p.specialists[si];
      sp.id = sp.id || ('spec_' + (si + 1));
      sp.name = sp.name || ('専科' + (si + 1));
      sp.roleLabel = sp.roleLabel || '';
      sp.musicRoom = sp.musicRoom || null;
      sp.shortTime = !!sp.shortTime;
      sp.unavailable = Array.isArray(sp.unavailable) ? sp.unavailable : [];
      sp.unavailableLabel = sp.unavailableLabel || {};
      sp.notes = sp.notes || '';
      if (sp.shortTime) {
        var existing = {};
        for (var ui = 0; ui < sp.unavailable.length; ui++) {
          existing[sp.unavailable[ui].day + '-' + sp.unavailable[ui].period] = true;
        }
        for (var sd = 0; sd < 5; sd++) {
          var stPs = [1, 5, 6];
          for (var spIdx = 0; spIdx < stPs.length; spIdx++) {
            var key = sd + '-' + stPs[spIdx];
            if (!existing[key]) {
              sp.unavailable.push({ day: sd, period: stPs[spIdx] });
              existing[key] = true;
            }
            if (!sp.unavailableLabel[key]) sp.unavailableLabel[key] = '✖';
          }
        }
      }
    }

    p.homeroomNames = p.homeroomNames || {};
    p.homeroomUnavailable = p.homeroomUnavailable || {};
    p.assignments = p.assignments || {};
    p.hours = p.hours || {};
    p.timetable = p.timetable || {};

    var validClasses = {};
    for (var gr = 1; gr <= 6; gr++) {
      for (var c = 1; c <= p.counts[gr]; c++) {
        var cid = gr + '-' + c;
        validClasses[cid] = true;
        if (!p.homeroomNames[cid]) p.homeroomNames[cid] = gr + '年' + c + '組担任';
        if (!Array.isArray(p.homeroomUnavailable[cid])) p.homeroomUnavailable[cid] = [];
        if (!p.hours[cid]) p.hours[cid] = getStandardGradeHours(gr);
        if (!p.assignments[cid]) p.assignments[cid] = {};
        var hKeys = Object.keys(p.hours[cid]);
        for (var hk = 0; hk < hKeys.length; hk++) {
          if (!p.assignments[cid][hKeys[hk]]) {
            p.assignments[cid][hKeys[hk]] = cid;
          }
        }
        if (!p.timetable[cid]) p.timetable[cid] = { A: {}, B: {} };
        var wks = ['A', 'B'];
        for (var wi = 0; wi < 2; wi++) {
          var wk = wks[wi];
          if (!p.timetable[cid][wk]) p.timetable[cid][wk] = {};
          for (var day = 0; day < 5; day++) {
            if (!p.timetable[cid][wk][day]) p.timetable[cid][wk][day] = {};
          }
        }
      }
    }

    // 削除されたクラスの余剰データを掃除
    var ttKeys = Object.keys(p.timetable);
    for (var ti = 0; ti < ttKeys.length; ti++) {
      if (!validClasses[ttKeys[ti]]) delete p.timetable[ttKeys[ti]];
    }

    p.extraSlots = Array.isArray(p.extraSlots) ? p.extraSlots : [];
    p.completedStages = Array.isArray(p.completedStages) ? p.completedStages : [];
    p.importNotices = Array.isArray(p.importNotices) ? p.importNotices : [];
    return p;
  }

  function calcTeacherWorkloads(plan) {
    var p = normalizePlan(plan);
    var homerooms = [];
    var hrMap = {};
    var specMap = {};
    var specialists = [];

    for (var s = 0; s < p.specialists.length; s++) {
      var sp = p.specialists[s];
      var sEntry = {
        id: sp.id,
        name: sp.name,
        roleLabel: sp.roleLabel,
        bySubject: {},
        total: 0
      };
      specMap[sp.id] = sEntry;
      specialists.push(sEntry);
    }

    for (var g = 1; g <= 6; g++) {
      for (var c = 1; c <= p.counts[g]; c++) {
        var cid = g + '-' + c;
        var hEntry = {
          id: cid,
          grade: g,
          cls: c,
          name: p.homeroomNames[cid] || (g + '年' + c + '組担任'),
          bySubject: {},
          total: 0,
          selfClassOk: true,
          missingSelfSubjects: []
        };
        hrMap[cid] = hEntry;
        homerooms.push(hEntry);
      }
    }

    // 各クラスの授業時数を担当教員ごとに合算
    for (var gr = 1; gr <= 6; gr++) {
      for (var cl = 1; cl <= p.counts[gr]; cl++) {
        var classId = gr + '-' + cl;
        var cHours = p.hours[classId] || {};
        var cAssign = p.assignments[classId] || {};
        var subIds = Object.keys(cHours);
        for (var i = 0; i < subIds.length; i++) {
          var sub = subIds[i];
          var h = Number(cHours[sub]) || 0;
          if (h <= 0) continue;
          var tid = cAssign[sub] || classId;
          var target = hrMap[tid] || specMap[tid];
          if (target) {
            target.bySubject[sub] = roundHalf((target.bySubject[sub] || 0) + h);
            target.total = roundHalf(target.total + h);
          }
        }
      }
    }

    // 特支（たけのこ）の音楽分（2h相当）が専科にあれば集計に加味（extraSlotsに存在するか特支担当専科）
    if (p.hasSpecialNeeds) {
      var tokushiSpec = null;
      for (var j = 0; j < p.specialists.length; j++) {
        if ((p.specialists[j].roleLabel || '').indexOf('特支') >= 0) {
          tokushiSpec = specMap[p.specialists[j].id];
          break;
        }
      }
      if (!tokushiSpec && p.specialists.length > 0) {
        for (var j2 = 0; j2 < p.specialists.length; j2++) {
          if (p.specialists[j2].musicRoom) {
            tokushiSpec = specMap[p.specialists[j2].id];
            break;
          }
        }
      }
      if (tokushiSpec) {
        tokushiSpec.bySubject.tokushi_music = 2;
        tokushiSpec.total = roundHalf(tokushiSpec.total + 2);
      }
    }

    // 自クラス担当チェック（4年: 国語・算数のうち少なくとも1つ、5・6年: 主要教科[国語,書写,社会,算数,家庭科,体育]のうち少なくとも1つを自クラスで担当）
    for (var hi = 0; hi < homerooms.length; hi++) {
      var hr = homerooms[hi];
      var cid2 = hr.id;
      var assign2 = p.assignments[cid2] || {};
      var hrHours = p.hours[cid2] || {};
      if (hr.grade >= 5 && p.counts[hr.grade] >= 2) {
        var hasSelf56 = false;
        for (var k = 0; k < EXCHANGE_CORE_SUBJECTS_56.length; k++) {
          var sk = EXCHANGE_CORE_SUBJECTS_56[k];
          if ((hrHours[sk] || 0) > 0 && assign2[sk] === cid2) {
            hasSelf56 = true;
            break;
          }
        }
        hr.selfClassOk = hasSelf56;
        if (!hasSelf56) hr.missingSelfSubjects = ['教科担任教科のいずれか1教科以上'];
      } else if (hr.grade === 4 && p.counts[4] >= 2) {
        var hasSelf4 = false;
        for (var k4 = 0; k4 < EXCHANGE_CORE_SUBJECTS_4.length; k4++) {
          var sk4 = EXCHANGE_CORE_SUBJECTS_4[k4];
          if ((hrHours[sk4] || 0) > 0 && assign2[sk4] === cid2) {
            hasSelf4 = true;
            break;
          }
        }
        hr.selfClassOk = hasSelf4;
        if (!hasSelf4) hr.missingSelfSubjects = ['国語または算数'];
      }
    }

    var gradeStats = {};
    for (var gs = 4; gs <= 6; gs++) {
      var totals = [];
      for (var hi2 = 0; hi2 < homerooms.length; hi2++) {
        if (homerooms[hi2].grade === gs) totals.push(homerooms[hi2].total);
      }
      if (totals.length > 0) {
        var mn = Math.min.apply(null, totals);
        var mx = Math.max.apply(null, totals);
        gradeStats[gs] = { min: mn, max: mx, diff: roundHalf(mx - mn) };
      } else {
        gradeStats[gs] = { min: 0, max: 0, diff: 0 };
      }
    }

    return {
      homerooms: homerooms,
      specialists: specialists,
      gradeStats: gradeStats
    };
  }

  // =========================================================================
  // 5. 持ち授業数 Excel インポート (importWorkloadXlsx)
  // =========================================================================
  function findHeaderColumns(rows) {
    var colMap = {
      classCol: 'A', roleCol: 'B',
      jp: 'C', writing: 'D', social: 'E', math: 'F', science: 'G',
      life: 'H', music: 'I', art: 'J', home: 'K', pe: 'L',
      ethics: 'M', activity: 'N', integrated: 'O', human: 'P',
      gs: 'Q', gsTime: 'R', tt: 'S', total: 'T', club: 'U'
    };
    var headerRow = 3;
    var rowNums = Object.keys(rows).map(Number).sort(function (a, b) { return a - b; });
    for (var i = 0; i < Math.min(rowNums.length, 10); i++) {
      var r = rows[rowNums[i]];
      var joined = Object.keys(r).map(function (c) { return String(r[c]); }).join(' ');
      if (joined.indexOf('国語') >= 0 && joined.indexOf('算数') >= 0) {
        headerRow = rowNums[i];
        var cols = Object.keys(r);
        for (var j = 0; j < cols.length; j++) {
          var col = cols[j];
          var label = toHankaku(String(r[col])).replace(/\s+/g, '');
          if (label.indexOf('学級') >= 0) colMap.classCol = col;
          else if (label.indexOf('教科担任') >= 0) colMap.roleCol = col;
          else if (label === '国語') colMap.jp = col;
          else if (label === '書写') colMap.writing = col;
          else if (label === '社会') colMap.social = col;
          else if (label === '算数') colMap.math = col;
          else if (label === '理科') colMap.science = col;
          else if (label === '生活') colMap.life = col;
          else if (label === '音楽') colMap.music = col;
          else if (label.indexOf('図画') >= 0 || label.indexOf('図工') >= 0) colMap.art = col;
          else if (label.indexOf('家庭') >= 0) colMap.home = col;
          else if (label === '体育') colMap.pe = col;
          else if (label === '道徳') colMap.ethics = col;
          else if (label.indexOf('特別活動') >= 0 || label === '学活') colMap.activity = col;
          else if (label.indexOf('総合') >= 0) colMap.integrated = col;
          else if (label.indexOf('人プロ') >= 0) colMap.human = col;
          else if (label === 'G.S.' || label === 'GS') colMap.gs = col;
          else if (label.indexOf('G.S.タイム') >= 0 || label.indexOf('GSタイム') >= 0) colMap.gsTime = col;
          else if (label.indexOf('T・T') >= 0 || label === 'TT') colMap.tt = col;
          else if (label === '合計') colMap.total = col;
          else if (label.indexOf('委員会') >= 0 || label.indexOf('クラブ') >= 0) colMap.club = col;
        }
        break;
      }
    }
    return { headerRow: headerRow, colMap: colMap };
  }

  function expandClassNumberTokens(specStr, maxCls) {
    var s = toHankaku(specStr).replace(/組/g, '').trim();
    if (!s) return [];
    var out = [];
    // 例: "1～5" や "1-5"
    var rangeM = /^(\d+)～(\d+)$/.exec(s);
    if (rangeM) {
      var a = parseInt(rangeM[1], 10);
      var b = parseInt(rangeM[2], 10);
      for (var k = a; k <= b; k++) out.push(k);
      return out;
    }
    // 例: "1,2,3" や "1・2"
    if (s.indexOf(',') >= 0 || s.indexOf('、') >= 0 || s.indexOf('・') >= 0) {
      var parts = s.split(/[,、・]/);
      for (var p = 0; p < parts.length; p++) {
        var n = parseInt(parts[p], 10);
        if (!isNaN(n)) out.push(n);
      }
      return out;
    }
    // 例: "12組" / "145組" / "1245組" -> maxCls <= 9 なら1桁ずつ分解（10以上があるときは2桁対応）
    if (/^\d+$/.test(s)) {
      var numVal = parseInt(s, 10);
      if (maxCls >= 10 && numVal <= maxCls && s.length <= 2) {
        out.push(numVal);
      } else if (s.length === 1) {
        out.push(numVal);
      } else {
        for (var idx = 0; idx < s.length; idx++) {
          out.push(parseInt(s.charAt(idx), 10));
        }
      }
    }
    return out;
  }

  function matchSubjectKeyword(txt) {
    var t = toHankaku(txt).replace(/\s+/g, '');
    if (t.indexOf('国語') >= 0) return 'jp';
    if (t.indexOf('書写') >= 0) return 'writing';
    if (t.indexOf('社会') >= 0) return 'social';
    if (t.indexOf('算数') >= 0) return 'math';
    if (t.indexOf('理科') >= 0) return 'science';
    if (t.indexOf('生活') >= 0) return 'life';
    if (t.indexOf('音楽') >= 0) return 'music';
    if (t.indexOf('図工') >= 0 || t.indexOf('図画') >= 0) return 'art';
    if (t.indexOf('家庭') >= 0) return 'home';
    if (t.indexOf('体育') >= 0) return 'pe';
    if (t.indexOf('道徳') >= 0) return 'ethics';
    if (t.indexOf('学活') >= 0 || t.indexOf('特別活動') >= 0) return 'activity';
    if (t.indexOf('総合') >= 0) return 'integrated';
    if (t.indexOf('G.S') >= 0 || t.indexOf('GS') >= 0) return 'gs';
    return null;
  }

  function parseRoleAssignments(roleText, grade, maxCls) {
    var result = [];
    if (!roleText) return result;
    var norm = toHankaku(String(roleText)).trim();
    var segments = norm.split(/[・、／/\n]+/);
    for (var i = 0; i < segments.length; i++) {
      var seg = segments[i].replace(/\s+/g, '');
      if (!seg) continue;
      // パターンA: 12組国語 / 34組算数 / 1～5組社会
      var mPrefix = /^([0-9～,]+組)(.+)$/.exec(seg);
      // パターンB: 社会1～5組 / 書写145組 / 家庭科1245組 / 国語345組
      var mSuffix = /^([^0-9]+)([0-9～,]+組?)$/.exec(seg);
      var subId = null;
      var clsList = [];
      if (mPrefix) {
        subId = matchSubjectKeyword(mPrefix[2]);
        clsList = expandClassNumberTokens(mPrefix[1], maxCls);
      } else if (mSuffix) {
        subId = matchSubjectKeyword(mSuffix[1]);
        clsList = expandClassNumberTokens(mSuffix[2], maxCls);
      }
      if (subId && clsList.length > 0) {
        result.push({ subject: subId, classes: clsList });
      }
    }
    return result;
  }

  function findSpecialistByLabel(specialists, rawName) {
    if (!rawName || typeof rawName !== 'string') return null;
    var target = toHankaku(rawName).replace(/\s+/g, '');
    if (!target || !isNaN(Number(target))) return null;
    var targetBase = target.replace(/[（(][^）)]*[）)]/g, '');
    // 1. 完全一致
    for (var i = 0; i < specialists.length; i++) {
      var nm = toHankaku(specialists[i].name).replace(/\s+/g, '');
      if (nm === target) return specialists[i];
    }
    // 2. 括弧除去後一致（例: 本部4 <-> 本部4（山縣））
    for (var j = 0; j < specialists.length; j++) {
      var nm2 = toHankaku(specialists[j].name).replace(/\s+/g, '');
      var base2 = nm2.replace(/[（(][^）)]*[）)]/g, '');
      if (base2 === targetBase) return specialists[j];
    }
    // 3. 前方一致（例: 教務 <-> 教務主任）
    for (var k = 0; k < specialists.length; k++) {
      var nm3 = toHankaku(specialists[k].name).replace(/\s+/g, '');
      if (nm3.indexOf(targetBase) === 0 || targetBase.indexOf(nm3) === 0) return specialists[k];
    }
    return null;
  }

  async function importWorkloadXlsx(arrayBuffer) {
    var parsed = await parseXlsxBuffer(arrayBuffer);
    var sheet = parsed.sheets[0];
    if (!sheet) throw new Error('持ち授業数シートが見つかりませんでした。');

    var headerInfo = findHeaderColumns(sheet.rows);
    var colMap = headerInfo.colMap;
    var notices = [];

    var titleText = sheet.cells[colMap.classCol + '1'] || sheet.cells['A1'] || '';
    var normTitle = toHankaku(String(titleText));
    var yearMatch = /(令和\s*\d+\s*年度|R\s*\d+年度?)/i.exec(normTitle);
    var yearStr = yearMatch ? yearMatch[1].replace(/\s+/g, '') : '令和8年度';

    var rowNums = Object.keys(sheet.rows).map(Number).sort(function (a, b) { return a - b; });
    var classRows = [];
    var specialistRows = [];
    var remarkTexts = [];
    var currentGrade = 0;
    var hasSpecialNeeds = false;
    var inSpecialNeeds = false;
    var inRemarks = false;
    var lastClassGradeEnded = false;

    for (var idx = 0; idx < rowNums.length; idx++) {
      var rNum = rowNums[idx];
      if (rNum <= headerInfo.headerRow) continue;
      var row = sheet.rows[rNum];
      var aRaw = row[colMap.classCol] != null ? String(row[colMap.classCol]).trim() : '';
      var aNorm = toHankaku(aRaw).replace(/\s+/g, '');

      if (aNorm.indexOf('備考') >= 0) {
        inRemarks = true;
        continue;
      }
      if (inRemarks) {
        var rText = Object.keys(row).map(function (c) { return String(row[c]); }).join(' ');
        if (rText.trim()) remarkTexts.push(rText.trim());
        continue;
      }

      if (aNorm.indexOf('たけのこ') >= 0 || aNorm.indexOf('特別支援') >= 0 || aNorm.indexOf('特支') >= 0) {
        hasSpecialNeeds = true;
        inSpecialNeeds = true;
        currentGrade = 0;
        continue;
      }

      // 学級行の判定（6年2〜5組も正しく読むため、特支の2〜6組を除いて先に判定）
      var gm = /^(\d+)年(?:(\d+)組)?$/.exec(aNorm);
      var cm = /^(\d+)組$/.exec(aNorm);
      if (gm) {
        inSpecialNeeds = false;
        currentGrade = parseInt(gm[1], 10);
        var clsNum = gm[2] ? parseInt(gm[2], 10) : 1;
        classRows.push({ rNum: rNum, grade: currentGrade, cls: clsNum, row: row });
        continue;
      }
      if (cm) {
        if (inSpecialNeeds) continue; // たけのこ2〜6組をスキップ
        if (currentGrade >= 1 && currentGrade <= 6) {
          var clsNum2 = parseInt(cm[1], 10);
          classRows.push({ rNum: rNum, grade: currentGrade, cls: clsNum2, row: row });
          continue;
        }
      }

      // 教務主任・本部X・専科の判定
      if (aNorm) {
        inSpecialNeeds = false;
        specialistRows.push({ rNum: rNum, name: aRaw, normName: aNorm, row: row });
      }
    }

    var counts = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 };
    for (var cr = 0; cr < classRows.length; cr++) {
      var g = classRows[cr].grade;
      if (classRows[cr].cls > counts[g]) counts[g] = classRows[cr].cls;
    }

    // 専科リスト構築
    var specialists = [];
    var musicCount = 0;
    var remarkAll = toHankaku(remarkTexts.join('\n'));

    for (var si = 0; si < specialistRows.length; si++) {
      var sr = specialistRows[si];
      var bLabel = sr.row[colMap.roleCol] != null ? String(sr.row[colMap.roleCol]).trim() : '';
      var bNorm = toHankaku(bLabel);
      var isKyomu = sr.normName.indexOf('教務') >= 0;
      var isMusic = bNorm.indexOf('音楽') >= 0 || (sr.row[colMap.music] != null && Number(sr.row[colMap.music]) > 0);
      var musicRoom = null;
      if (isMusic) {
        musicCount++;
        musicRoom = musicCount === 1 ? 'music1' : 'music2';
      }

      // 時短判定: 名前に時短 / roleに時短 / 本部6・本部7（図工・書写兼務）
      var isShortTime = sr.normName.indexOf('時短') >= 0 || bNorm.indexOf('時短') >= 0 ||
        ((bNorm.indexOf('図工') >= 0 && bNorm.indexOf('書写') >= 0)) ||
        sr.normName === '本部6' || sr.normName === '本部7';

      var unavail = [];
      var unavailLabel = {};
      var notesList = [];
      if (isKyomu) {
        var kUn = makeUnavailableKyomu();
        unavail = kUn.list;
        unavailLabel = kUn.labels;
        notesList.push('月1〜4不可、水5初任研');
        notices.push('「' + sr.name + '」に初期不可枠（月1〜4校時、水5校時＝初任研）を自動設定しました。');
      } else if (isShortTime) {
        var stUn = makeUnavailableShortTime();
        unavail = stUn.list;
        unavailLabel = stUn.labels;
        notesList.push('時短勤務（1・5・6校時不可）');
        notices.push('「' + sr.name + '（' + bLabel + '）」を時短専科（月〜金 1・5・6校時不可）として初期設定しました。');
      }

      var specId = isKyomu ? 'spec_kyomu' : ('spec_' + (si + 1));
      if (/^本部(\d+)/.test(sr.normName)) {
        specId = 'spec_honbu' + /^本部(\d+)/.exec(sr.normName)[1];
      }

      specialists.push({
        id: specId,
        name: sr.name,
        roleLabel: bLabel,
        musicRoom: musicRoom,
        shortTime: isShortTime,
        unavailable: unavail,
        unavailableLabel: unavailLabel,
        notes: notesList.join(' / ')
      });
    }

    var homeroomNames = {};
    var homeroomUnavailable = {};
    var assignments = {};
    var hours = {};

    for (var g2 = 1; g2 <= 6; g2++) {
      for (var c2 = 1; c2 <= counts[g2]; c2++) {
        var cid = g2 + '-' + c2;
        homeroomNames[cid] = g2 + '年' + c2 + '組担任';
        homeroomUnavailable[cid] = [];
        assignments[cid] = {};
        hours[cid] = {};
      }
    }

    // 1. まずB列から教科担任割当を収集し、同時に列ズレチェック＆専科紐付け
    var roleColSubjectsByClass = {};
    for (var ci = 0; ci < classRows.length; ci++) {
      var crItem = classRows[ci];
      var cRow = crItem.row;
      var grd = crItem.grade;
      var clsN = crItem.cls;
      var classId = grd + '-' + clsN;
      var roleStr = cRow[colMap.roleCol] != null ? String(cRow[colMap.roleCol]).trim() : '';
      var parsedRoles = parseRoleAssignments(roleStr, grd, counts[grd]);
      roleColSubjectsByClass[classId] = parsedRoles;

      for (var pr = 0; pr < parsedRoles.length; pr++) {
        var entry = parsedRoles[pr];
        for (var tc = 0; tc < entry.classes.length; tc++) {
          var targetCls = entry.classes[tc];
          if (targetCls >= 1 && targetCls <= counts[grd]) {
            assignments[grd + '-' + targetCls][entry.subject] = classId;
          }
        }
      }

      // 5年1組のような列ズレ補正（B列が「社会1～5組...」なのにC列(国語)に14.5が入っていてE列(社会)が空）
      var hasSocialInRole = false;
      var hasJpInRole = false;
      for (var pr2 = 0; pr2 < parsedRoles.length; pr2++) {
        if (parsedRoles[pr2].subject === 'social') hasSocialInRole = true;
        if (parsedRoles[pr2].subject === 'jp') hasJpInRole = true;
      }
      var cValNum = Number(cRow[colMap.jp]);
      var eValEmpty = cRow[colMap.social] == null || cRow[colMap.social] === '';
      if (hasSocialInRole && !hasJpInRole && !isNaN(cValNum) && cValNum > 0 && eValEmpty) {
        cRow[colMap.social] = cValNum;
        delete cRow[colMap.jp];
        var socialCount = 1;
        for (var pr3 = 0; pr3 < parsedRoles.length; pr3++) {
          if (parsedRoles[pr3].subject === 'social') socialCount = parsedRoles[pr3].classes.length;
        }
        var perClassSocial = Math.round((cValNum / Math.max(1, socialCount)) * 10) / 10;
        notices.push(
          '列ズレ自動補正: 「' + grd + '年' + clsN + '組」はB列（教科担任）が「' + roleStr + '」ですが、C列（国語）に ' +
          cValNum + ' が入力されていたため、社会 ' + cValNum + ' 時間（A/B週平均で各組 週3時間換算・元約' + perClassSocial + 'h）として自動補正しました。'
        );
      }

      // 各教科列の専科名・数値チェック
      var subColKeys = [
        ['jp', colMap.jp], ['writing', colMap.writing], ['social', colMap.social],
        ['math', colMap.math], ['science', colMap.science], ['life', colMap.life],
        ['music', colMap.music], ['art', colMap.art], ['home', colMap.home],
        ['pe', colMap.pe], ['ethics', colMap.ethics], ['activity', colMap.activity],
        ['integrated', colMap.integrated], ['gs', colMap.gs]
      ];
      for (var sc = 0; sc < subColKeys.length; sc++) {
        var subName = subColKeys[sc][0];
        var colLetter = subColKeys[sc][1];
        var cellVal = cRow[colLetter];
        if (typeof cellVal === 'string') {
          var matchedSpec = findSpecialistByLabel(specialists, cellVal);
          if (matchedSpec) {
            assignments[classId][subName] = matchedSpec.id;
          }
        }
      }
    }

    // 2. 実時間割用の週間時数換算 (hours) と未割り当て担任の補完
    var convertedNotesAdded = { 1: false, 2: false, 3: false, 4: false, 5: false, 6: false };
    for (var ci2 = 0; ci2 < classRows.length; ci2++) {
      var cr2 = classRows[ci2];
      var grd2 = cr2.grade;
      var cls2 = cr2.cls;
      var cid2 = grd2 + '-' + cls2;
      var row2 = cr2.row;
      var std = getStandardGradeHours(grd2);

      // セルから読める数値がある単学級教科（1〜3年の国算社理生音図体道学総GSなど）を基本はR8換算ルールと照合
      var hObj = deepClone(std);
      if (grd2 === 1) {
        var rawJp1 = Number(row2[colMap.jp]);
        if (!isNaN(rawJp1) && rawJp1 > 0 && rawJp1 !== 7.5 && Number.isInteger(rawJp1)) {
          hObj.jp = rawJp1;
        }
      } else if (grd2 === 2) {
        // 2年: Excelの国語7.5 + 算数5 + GS0.5 + GST0.5 -> 国語6, 国・算1, 算数5, GS1
        var rawJp2 = Number(row2[colMap.jp]);
        if (!isNaN(rawJp2) && rawJp2 > 0 && rawJp2 !== 7.5 && Number.isInteger(rawJp2)) {
          hObj.jp = rawJp2;
        }
      } else if (grd2 === 3) {
        // 3年: 理科2.6->3, 音楽1.5, 図工1.5, 総合0.7+人プロ0.3->1
        if (!convertedNotesAdded[3]) {
          convertedNotesAdded[3] = true;
          notices.push('時数換算（3年）: 理科 2.6h → 3h、音楽・図工 → 各1.5h（隔週1〜2h）、総合・人プロ合算 → 1h に換算し週27時間と一致させました。');
        }
      } else if (grd2 === 4) {
        if (!convertedNotesAdded[4]) {
          convertedNotesAdded[4] = true;
          notices.push('時数換算（4年）: 社会 2.6h → 3h、音楽・図工 → 各1.5h、総合・人プロ合算 → 1h、クラブ → 1h に換算し週29時間と一致させました。');
        }
      } else if (grd2 >= 5) {
        if (!convertedNotesAdded[grd2]) {
          convertedNotesAdded[grd2] = true;
          notices.push('時数換算（' + grd2 + '年）: 35週表記の端数（音楽・図工・家庭科 1.6〜1.7h → 1.5h、体育 2.6h → 2.5h、総合・人プロ → 1h、委員会/クラブ → 1h）を隔週時間割用の週29時間に換算しました。');
        }
      }

      hours[cid2] = hObj;
      var hKeys = Object.keys(hObj);
      for (var hk = 0; hk < hKeys.length; hk++) {
        if (!assignments[cid2][hKeys[hk]]) {
          assignments[cid2][hKeys[hk]] = cid2;
        }
      }
    }

    var plan = normalizePlan({
      meta: {
        year: yearStr,
        school: '',
        title: yearStr + ' 時間割（持ち授業数より読込）',
        updatedAt: formatDateJa()
      },
      counts: counts,
      hasSpecialNeeds: hasSpecialNeeds,
      periods: deepClone(DEFAULT_PERIODS),
      specialists: specialists,
      homeroomNames: homeroomNames,
      homeroomUnavailable: homeroomUnavailable,
      assignments: assignments,
      hours: hours,
      rules: deepClone(DEFAULT_RULES),
      timetable: createEmptyTimetableForClasses(counts),
      extraSlots: [],
      completedStages: [],
      importNotices: notices
    });

    return { plan: plan, notices: notices };
  }

  // =========================================================================
  // 6. テンプレートXML操作と 原本時間割Excel出力 (exportOriginalTimetableXlsx)
  // =========================================================================
  function getSubjectDisplayName(subjectId, grade, week) {
    if (subjectId === 'club') {
      if (grade >= 5) return week === 'A' ? 'クラブ' : '委員会';
      return 'クラブ';
    }
    if (subjectId === 'integrated') {
      return grade >= 5 ? '総合・潤い' : '総合';
    }
    var sub = SUBJECT_MAP[subjectId];
    return sub ? sub.shortName : String(subjectId || '');
  }

  function getTimetableSlotCol(day, period) {
    // 月(0): B..F (1..5), 火(1): G..L (1..6), 水(2): M..R (1..6), 木(3): S..X (1..6), 金(4): Y..AD (1..6)
    var baseIdx = day === 0 ? 1 : (6 + (day - 1) * 6);
    var colIdx = baseIdx + (period - 1);
    return indexToCol(colIdx);
  }

  function buildClassHomeroomBadge(plan, grade, cls) {
    if (grade < 4) return '';
    var cid = grade + '-' + cls;
    var shortChars = '';
    var checkList = [
      ['jp', '国'],
      ['math', '算'],
      ['social', '社'],
      ['home', '家'],
      ['pe', '体'],
      ['writing', '書']
    ];
    for (var i = 0; i < checkList.length; i++) {
      var sid = checkList[i][0];
      var ch = checkList[i][1];
      var taught = false;
      for (var c2 = 1; c2 <= plan.counts[grade]; c2++) {
        var cid2 = grade + '-' + c2;
        if (plan.assignments[cid2] && plan.assignments[cid2][sid] === cid && (plan.hours[cid2][sid] || 0) > 0) {
          taught = true;
          break;
        }
      }
      if (taught) shortChars += ch;
    }
    return shortChars ? ('　' + shortChars) : '';
  }

  function buildCellXml(ref, styleAttr, value) {
    var sAttr = styleAttr ? (' s="' + styleAttr + '"') : '';
    if (value === null || value === undefined || value === '') {
      return '<c r="' + ref + '"' + sAttr + '/>';
    }
    if (typeof value === 'number' && !isNaN(value)) {
      return '<c r="' + ref + '"' + sAttr + '><v>' + value + '</v></c>';
    }
    var strVal = String(value);
    var preserve = /^\s|\s$|\n/.test(strVal) ? ' xml:space="preserve"' : '';
    return '<c r="' + ref + '"' + sAttr + ' t="inlineStr"><is><t' + preserve + '>' + escapeXml(strVal) + '</t></is></c>';
  }

  function expandMergeCellsSet(mergeList) {
    // 各マージが重複セルを持たないことを保証する
    var validMerges = [];
    var seenRef = {};
    var occupiedCell = {};

    for (var i = 0; i < mergeList.length; i++) {
      var ref = mergeList[i];
      if (!ref || seenRef[ref]) continue;
      var parts = ref.split(':');
      if (parts.length !== 2) continue;
      var p1 = parseCellRef(parts[0]);
      var p2 = parseCellRef(parts[1]);
      if (!p1 || !p2) continue;
      var rMin = Math.min(p1.row, p2.row);
      var rMax = Math.max(p1.row, p2.row);
      var cMin = Math.min(p1.colIdx, p2.colIdx);
      var cMax = Math.max(p1.colIdx, p2.colIdx);

      var conflict = false;
      for (var r = rMin; r <= rMax && !conflict; r++) {
        for (var c = cMin; c <= cMax; c++) {
          if (occupiedCell[r + ':' + c]) {
            conflict = true;
            break;
          }
        }
      }
      if (conflict) continue;

      for (var r2 = rMin; r2 <= rMax; r2++) {
        for (var c2 = cMin; c2 <= cMax; c2++) {
          occupiedCell[r2 + ':' + c2] = true;
        }
      }
      var normRef = indexToCol(cMin) + rMin + ':' + indexToCol(cMax) + rMax;
      seenRef[normRef] = true;
      validMerges.push(normRef);
    }
    return validMerges;
  }

  function applyCellUpdatesToSheetXml(sheetXml, cellUpdates, mergeControls) {
    // 1. 既存の <mergeCells> 抽出と動的更新
    var mcMatch = /<mergeCells\b[^>]*>([\s\S]*?)<\/mergeCells>/.exec(sheetXml);
    var origMerges = [];
    if (mcMatch) {
      var rRe = /ref="([^"]+)"/g;
      var rm;
      while ((rm = rRe.exec(mcMatch[1])) !== null) {
        origMerges.push(rm[1]);
      }
    }

    var removeSet = {};
    var addList = [];
    if (mergeControls) {
      for (var rKey in mergeControls.remove) {
        if (mergeControls.remove[rKey]) removeSet[rKey] = true;
      }
      addList = mergeControls.add || [];
    }

    var filtered = [];
    for (var m = 0; m < origMerges.length; m++) {
      if (!removeSet[origMerges[m]]) filtered.push(origMerges[m]);
    }
    for (var a = 0; a < addList.length; a++) {
      if (!removeSet[addList[a]]) filtered.push(addList[a]);
    }
    var finalMerges = expandMergeCellsSet(filtered);

    // 2. 各 <row> 内のセルを更新し、残存する APP_CELL を全廃する
    var outXml = sheetXml.replace(/<row\b([^>]*)>([\s\S]*?)<\/row>/g, function (fullRow, rowAttrs, rowBody) {
      var rAttr = parseXmlAttributes(rowAttrs);
      var rowNum = parseInt(rAttr.r || '0', 10);
      var newBody = rowBody.replace(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g, function (fullCell, cAttrStr, cInner) {
        var cAttrs = parseXmlAttributes(cAttrStr);
        var ref = cAttrs.r;
        if (!ref) return fullCell;
        var sId = cAttrs.s || '';
        if (Object.prototype.hasOwnProperty.call(cellUpdates, ref)) {
          return buildCellXml(ref, sId, cellUpdates[ref]);
        }
        // 更新対象でないセル：APP_CELL を空セルへ掃除し、それ以外(見出しや数式)は保持
        if (cInner && cInner.indexOf('>APP_CELL<') >= 0) {
          return buildCellXml(ref, sId, '');
        }
        return fullCell;
      });
      // 行に存在しなかった新規セルの追記が必要か確認（通常テンプレートは全セル揃っている）
      return '<row' + rowAttrs + '>' + newBody + '</row>';
    });

    // 3. <mergeCells> 置換
    var newMcXml = '<mergeCells count="' + finalMerges.length + '">' +
      finalMerges.map(function (ref) { return '<mergeCell ref="' + ref + '"/>'; }).join('') +
      '</mergeCells>';
    if (mcMatch) {
      outXml = outXml.replace(/<mergeCells\b[^>]*>[\s\S]*?<\/mergeCells>/, newMcXml);
    }

    return outXml;
  }

  function buildPackageFromTemplate(templateObj, sheetXml, sheetName, printArea) {
    var entries = [];
    var hasDrawing = !!templateObj.entries['xl/drawings/drawing1.xml'];
    var hasRels = !!templateObj.entries['xl/worksheets/_rels/sheet1.xml.rels'];

    var contentTypes = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
      '<Override PartName="/xl/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>' +
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      (hasDrawing ? '<Override PartName="/xl/drawings/drawing1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>' : '') +
      '</Types>';

    var rootRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
      '</Relationships>';

    var wbXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      '<sheets><sheet name="' + escapeXml(sheetName) + '" sheetId="1" r:id="rId1"/></sheets>' +
      (printArea ? ('<definedNames><definedName name="_xlnm.Print_Area" localSheetId="0">\'' + escapeXml(sheetName) + '\'!' + printArea + '</definedName></definedNames>') : '') +
      '<calcPr calcId="191028" fullCalcOnLoad="1"/></workbook>';

    var wbRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
      '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/>' +
      '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
      '</Relationships>';

    entries.push({ name: '[Content_Types].xml', data: contentTypes });
    entries.push({ name: '_rels/.rels', data: rootRels });
    entries.push({ name: 'xl/workbook.xml', data: wbXml });
    entries.push({ name: 'xl/_rels/workbook.xml.rels', data: wbRels });
    entries.push({ name: 'xl/styles.xml', data: templateObj.entries['xl/styles.xml'] });
    entries.push({ name: 'xl/theme/theme1.xml', data: templateObj.entries['xl/theme/theme1.xml'] });
    entries.push({ name: 'xl/worksheets/sheet1.xml', data: sheetXml });
    if (hasDrawing) entries.push({ name: 'xl/drawings/drawing1.xml', data: templateObj.entries['xl/drawings/drawing1.xml'] });
    if (hasRels) entries.push({ name: 'xl/worksheets/_rels/sheet1.xml.rels', data: templateObj.entries['xl/worksheets/_rels/sheet1.xml.rels'] });

    return buildZipStored(entries);
  }

  function findTeacherSlotInPlan(plan, teacherId, week, day, period, isHomeroom) {
    // 1. 勤務不可
    var unavail = null;
    var unavailLabel = {};
    if (isHomeroom) {
      unavail = plan.homeroomUnavailable[teacherId] || [];
    } else {
      for (var s = 0; s < plan.specialists.length; s++) {
        if (plan.specialists[s].id === teacherId) {
          unavail = plan.specialists[s].unavailable || [];
          unavailLabel = plan.specialists[s].unavailableLabel || {};
          break;
        }
      }
    }
    if (unavail) {
      for (var ui = 0; ui < unavail.length; ui++) {
        if (unavail[ui].day === day && unavail[ui].period === period) {
          var lbl = unavailLabel[day + '-' + period] || '✖';
          return { kind: 'unavailable', text: lbl };
        }
      }
    }

    // 2. extraSlots (特支・補教等)
    for (var ei = 0; ei < plan.extraSlots.length; ei++) {
      var ex = plan.extraSlots[ei];
      if (ex.teacherId === teacherId && ex.week === week && ex.day === day && ex.period === period) {
        return { kind: 'extra', text: ex.label || '特支' };
      }
    }

    // 3. 通常授業（timetable全学級検索）
    for (var g = 1; g <= 6; g++) {
      for (var c = 1; c <= plan.counts[g]; c++) {
        var cid = g + '-' + c;
        var slot = plan.timetable[cid] && plan.timetable[cid][week] &&
          plan.timetable[cid][week][day] && plan.timetable[cid][week][day][period];
        if (slot && slot.teacherId === teacherId) {
          if (slot.subject === 'club') {
            if (isHomeroom) {
              return { kind: 'club', text: week === 'A' ? '委員会' : 'クラブ' };
            }
            return { kind: 'club', text: '委ク' };
          }
          return {
            kind: 'class',
            text: toZenkakuNum(g) + 'の' + toZenkakuNum(c)
          };
        }
      }
    }
    return { kind: 'empty', text: '' };
  }

  function canUseOriginalTimetableTemplate(plan) {
    if (!ORIGINAL_TEMPLATES || !ORIGINAL_TEMPLATES.timetable) return false;
    var maxCap = { 1: 4, 2: 5, 3: 5, 4: 6, 5: 5, 6: 5 };
    for (var g = 1; g <= 6; g++) {
      if ((plan.counts[g] || 0) > maxCap[g]) return false;
      var pArr = plan.periods[g] || DEFAULT_PERIODS[g];
      if (pArr[0] > 5) return false; // 月曜6校時以上は不可
      for (var d = 1; d < 5; d++) {
        if (pArr[d] > 6) return false;
      }
    }
    if ((plan.specialists || []).length > 14) return false;
    return true;
  }

  function exportOriginalTimetableXlsx(rawPlan) {
    var plan = normalizePlan(rawPlan);
    if (!canUseOriginalTimetableTemplate(plan)) {
      var fb = exportStandardTimetableXlsx(plan);
      return {
        blobBytes: fb.blobBytes,
        filename: (plan.meta.year || 'R8') + '_時間割一覧_標準形式.xlsx',
        usedFallback: true,
        message: '学級数（上限[4,5,5,6,5,5]）または専科数（上限14名）が学校原本シート容量を超えているため、標準4シート形式で出力しました。'
      };
    }

    var updates = {};
    var mergeRemove = {};
    var mergeAdd = [];

    function setMergedPair(col, r1, r2, valA, valB, isTeacherRow, kindA, kindB) {
      var pairRef = col + r1 + ':' + col + r2;
      if (valA === valB) {
        mergeAdd.push(pairRef);
        updates[col + r1] = valA;
        updates[col + r2] = '';
      } else {
        mergeRemove[pairRef] = true;
        if (isTeacherRow) {
          var outA = valA ? (kindA === 'class' || kindA === 'extra' ? ('A' + valA) : valA) : '';
          var outB = valB ? (kindB === 'class' || kindB === 'extra' ? ('B' + valB) : valB) : '';
          updates[col + r1] = outA;
          updates[col + r2] = outB;
        } else {
          updates[col + r1] = valA;
          updates[col + r2] = valB;
        }
      }
    }

    // ヘッダ R1
    var todaySerial = excelSerialToday();
    updates['B1'] = todaySerial;
    updates['G1'] = (plan.meta.year || '令和8年度') +
      (plan.meta.school ? (' ' + plan.meta.school) : '') +
      '　時間割一覧　　　　　○は道徳、総合・潤い、学活を入れる';
    updates['Y1'] = todaySerial;

    // 1年 (R4..R7) & 2年 (R8..R12)
    var singleRowBases = { 1: 4, 2: 8 };
    var singleCaps = { 1: 4, 2: 5 };
    for (var sg = 1; sg <= 2; sg++) {
      for (var sc = 1; sc <= singleCaps[sg]; sc++) {
        var rSingle = singleRowBases[sg] + (sc - 1);
        if (sc > plan.counts[sg]) {
          updates['A' + rSingle] = '';
          for (var d0 = 0; d0 < 5; d0++) {
            var pMax0 = d0 === 0 ? 5 : 6;
            for (var p0 = 1; p0 <= pMax0; p0++) {
              updates[getTimetableSlotCol(d0, p0) + rSingle] = '';
            }
          }
          continue;
        }
        var cidSingle = sg + '-' + sc;
        updates['A' + rSingle] = sg + '年' + sc + '組';
        for (var d1 = 0; d1 < 5; d1++) {
          var pMax1 = d1 === 0 ? 5 : 6;
          for (var p1 = 1; p1 <= pMax1; p1++) {
            var col1 = getTimetableSlotCol(d1, p1);
            if (p1 > plan.periods[sg][d1]) {
              updates[col1 + rSingle] = '';
              continue;
            }
            var slA = plan.timetable[cidSingle].A[d1][p1];
            var slB = plan.timetable[cidSingle].B[d1][p1];
            var txtA = slA ? getSubjectDisplayName(slA.subject, sg, 'A') : '';
            var txtB = slB ? getSubjectDisplayName(slB.subject, sg, 'B') : '';
            updates[col1 + rSingle] = (txtA === txtB) ? txtA : (txtA && txtB ? (txtA + '/' + txtB) : (txtA || txtB));
          }
        }
      }
    }

    // 3〜6年 (R13-14 .. R53-54)
    var pairRowBases = { 3: 13, 4: 23, 5: 35, 6: 45 };
    var pairCaps = { 3: 5, 4: 6, 5: 5, 6: 5 };
    var summaryCols = ['AF', 'AG', 'AH', 'AI', 'AJ', 'AK', 'AL', 'AM', 'AN', 'AO'];

    for (var pg = 3; pg <= 6; pg++) {
      for (var pc = 1; pc <= pairCaps[pg]; pc++) {
        var r1 = pairRowBases[pg] + (pc - 1) * 2;
        var r2 = r1 + 1;
        if (pc > plan.counts[pg]) {
          updates['A' + r1] = '';
          updates['A' + r2] = '';
          for (var dp0 = 0; dp0 < 5; dp0++) {
            var pm0 = dp0 === 0 ? 5 : 6;
            for (var pp0 = 1; pp0 <= pm0; pp0++) {
              setMergedPair(getTimetableSlotCol(dp0, pp0), r1, r2, '', '', false);
            }
          }
          if (pg >= 5) {
            for (var sc0 = 0; sc0 < summaryCols.length; sc0++) {
              updates[summaryCols[sc0] + r1] = '';
              updates[summaryCols[sc0] + r2] = '';
            }
          }
          continue;
        }

        var cidPair = pg + '-' + pc;
        var badge = buildClassHomeroomBadge(plan, pg, pc);
        updates['A' + r1] = pg + '年' + pc + '組' + badge;
        updates['A' + r2] = '';

        var subCountA = {};
        var subCountB = {};
        for (var dp1 = 0; dp1 < 5; dp1++) {
          var pm1 = dp1 === 0 ? 5 : 6;
          for (var pp1 = 1; pp1 <= pm1; pp1++) {
            var colP = getTimetableSlotCol(dp1, pp1);
            if (pp1 > plan.periods[pg][dp1]) {
              setMergedPair(colP, r1, r2, '', '', false);
              continue;
            }
            var sA = plan.timetable[cidPair].A[dp1][pp1];
            var sB = plan.timetable[cidPair].B[dp1][pp1];
            var tA = sA ? getSubjectDisplayName(sA.subject, pg, 'A') : '';
            var tB = sB ? getSubjectDisplayName(sB.subject, pg, 'B') : '';
            if (sA) subCountA[sA.subject] = (subCountA[sA.subject] || 0) + 1;
            if (sB) subCountB[sB.subject] = (subCountB[sB.subject] || 0) + 1;
            setMergedPair(colP, r1, r2, tA, tB, false);
          }
        }

        // 5・6年 右側集計列 AF..AO (国語,書写,社会,算数,理科,図工,家庭科,体育,○,GS)
        if (pg >= 5) {
          var avgSub = function (sub) {
            return ((subCountA[sub] || 0) + (subCountB[sub] || 0)) / 2;
          };
          var circleCount = avgSub('ethics') + avgSub('activity') + avgSub('integrated');
          var sumVals = [
            avgSub('jp'),
            avgSub('writing'),
            avgSub('social'),
            avgSub('math'),
            avgSub('science'),
            avgSub('art'),
            avgSub('home'),
            avgSub('pe'),
            circleCount,
            avgSub('gs')
          ];
          for (var sci = 0; sci < summaryCols.length; sci++) {
            var sCol = summaryCols[sci];
            mergeAdd.push(sCol + r1 + ':' + sCol + r2);
            updates[sCol + r1] = sumVals[sci];
            updates[sCol + r2] = '';
          }
        }
      }
    }

    // 特支（たけのこ） R55-56
    updates['A55'] = plan.hasSpecialNeeds ? 'たけのこ' : '';
    updates['A56'] = '';
    var tokushiTeacherId = null;
    if (plan.hasSpecialNeeds) {
      for (var ts = 0; ts < plan.specialists.length; ts++) {
        if ((plan.specialists[ts].roleLabel || '').indexOf('特支') >= 0) {
          tokushiTeacherId = plan.specialists[ts].id;
          break;
        }
      }
      if (!tokushiTeacherId) {
        for (var ts2 = 0; ts2 < plan.specialists.length; ts2++) {
          if (plan.specialists[ts2].musicRoom) {
            tokushiTeacherId = plan.specialists[ts2].id;
            break;
          }
        }
      }
    }
    for (var dt = 0; dt < 5; dt++) {
      var pmt = dt === 0 ? 5 : 6;
      for (var pt = 1; pt <= pmt; pt++) {
        var colT = getTimetableSlotCol(dt, pt);
        var valTA = '';
        var valTB = '';
        if (plan.hasSpecialNeeds) {
          if (dt === 3 && pt === 6) {
            valTA = 'クラブ';
            valTB = '委員会';
          } else if (tokushiTeacherId) {
            for (var exi = 0; exi < plan.extraSlots.length; exi++) {
              var exS = plan.extraSlots[exi];
              if (exS.teacherId === tokushiTeacherId && exS.day === dt && exS.period === pt) {
                if (exS.week === 'A') valTA = '音楽';
                if (exS.week === 'B') valTB = '音楽';
              }
            }
          }
        }
        setMergedPair(colT, 55, 56, valTA, valTB, false);
      }
    }

    // 5・6年担任行 R58-77
    var hrBaseRows = { 5: 58, 6: 68 };
    for (var hg = 5; hg <= 6; hg++) {
      for (var hc = 1; hc <= 5; hc++) {
        var hr1 = hrBaseRows[hg] + (hc - 1) * 2;
        var hr2 = hr1 + 1;
        if (hc > plan.counts[hg]) {
          updates['A' + hr1] = '';
          updates['A' + hr2] = '';
          for (var dh0 = 0; dh0 < 5; dh0++) {
            var phm0 = dh0 === 0 ? 5 : 6;
            for (var ph0 = 1; ph0 <= phm0; ph0++) {
              setMergedPair(getTimetableSlotCol(dh0, ph0), hr1, hr2, '', '', true);
            }
          }
          continue;
        }
        var hid = hg + '-' + hc;
        updates['A' + hr1] = hg + '年' + hc + '組';
        updates['A' + hr2] = '';
        for (var dh = 0; dh < 5; dh++) {
          var phm = dh === 0 ? 5 : 6;
          for (var ph = 1; ph <= phm; ph++) {
            var colH = getTimetableSlotCol(dh, ph);
            var resA = findTeacherSlotInPlan(plan, hid, 'A', dh, ph, true);
            var resB = findTeacherSlotInPlan(plan, hid, 'B', dh, ph, true);
            setMergedPair(colH, hr1, hr2, resA.text, resB.text, true, resA.kind, resB.kind);
          }
        }
      }
    }

    // 専科行 R79-96 (最大9名) + R98-107 (10〜14名目)
    var specRowPairs = [
      [79, 80], [81, 82], [83, 84], [85, 86], [87, 88],
      [89, 90], [91, 92], [93, 94], [95, 96],
      [98, 99], [100, 101], [102, 103], [104, 105], [106, 107]
    ];
    for (var spIdx = 0; spIdx < specRowPairs.length; spIdx++) {
      var sr1 = specRowPairs[spIdx][0];
      var sr2 = specRowPairs[spIdx][1];
      var spec = plan.specialists[spIdx];
      if (!spec) {
        updates['A' + sr1] = '';
        updates['A' + sr2] = '';
        for (var ds0 = 0; ds0 < 5; ds0++) {
          var psm0 = ds0 === 0 ? 5 : 6;
          for (var ps0 = 1; ps0 <= psm0; ps0++) {
            setMergedPair(getTimetableSlotCol(ds0, ps0), sr1, sr2, '', '', true);
          }
        }
        continue;
      }
      updates['A' + sr1] = spec.roleLabel || spec.name;
      var dispName = spec.name;
      if (spec.shortTime && dispName.indexOf('時短') < 0) {
        dispName = dispName + '　時短';
      }
      updates['A' + sr2] = dispName;

      for (var ds = 0; ds < 5; ds++) {
        var psm = ds === 0 ? 5 : 6;
        for (var ps = 1; ps <= psm; ps++) {
          var colS = getTimetableSlotCol(ds, ps);
          var spA = findTeacherSlotInPlan(plan, spec.id, 'A', ds, ps, false);
          var spB = findTeacherSlotInPlan(plan, spec.id, 'B', ds, ps, false);
          setMergedPair(colS, sr1, sr2, spA.text, spB.text, true, spA.kind, spB.kind);
        }
      }
    }

    // 専科10名以上でない場合 R98-107 や R108-109 に残る APP_CELL は自動で空になる
    var finalSheetXml = applyCellUpdatesToSheetXml(
      ORIGINAL_TEMPLATES.timetable.sheet,
      updates,
      { remove: mergeRemove, add: mergeAdd }
    );
    var blobBytes = buildPackageFromTemplate(
      ORIGINAL_TEMPLATES.timetable,
      finalSheetXml,
      '時間割一覧',
      '$A$1:$AO$109'
    );

    return {
      blobBytes: blobBytes,
      filename: (plan.meta.year || 'R8') + '_時間割一覧_原本書式.xlsx',
      usedFallback: false,
      message: '学校原本書式（1シート・A/B週動的マージ対応）でExcelファイルを出力しました。'
    };
  }

  // =========================================================================
  // 7. 標準4シート構成 Excel 生成 (exportStandardTimetableXlsx)
  // =========================================================================
  function createSimpleStylesXml() {
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<fonts count="4">' +
      '<font><sz val="10"/><name val="Yu Gothic"/></font>' +
      '<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Yu Gothic"/></font>' +
      '<font><b/><sz val="12"/><name val="Yu Gothic"/></font>' +
      '<font><b/><sz val="10"/><name val="Yu Gothic"/></font>' +
      '</fonts>' +
      '<fills count="6">' +
      '<fill><patternFill patternType="none"/></fill>' +
      '<fill><patternFill patternType="gray125"/></fill>' +
      '<fill><patternFill patternType="solid"><fgColor rgb="FF1E3A8A"/></patternFill></fill>' +
      '<fill><patternFill patternType="solid"><fgColor rgb="FFE0E7FF"/></patternFill></fill>' +
      '<fill><patternFill patternType="solid"><fgColor rgb="FFFEE2E2"/></patternFill></fill>' +
      '<fill><patternFill patternType="solid"><fgColor rgb="FFDCFCE7"/></patternFill></fill>' +
      '</fills>' +
      '<borders count="2">' +
      '<border><left/><right/><top/><bottom/><diagonal/></border>' +
      '<border><left style="thin"><color auto="1"/></left><right style="thin"><color auto="1"/></right><top style="thin"><color auto="1"/></top><bottom style="thin"><color auto="1"/></bottom><diagonal/></border>' +
      '</borders>' +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      '<cellXfs count="7">' +
      '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
      '<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/>' +
      '<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>' +
      '<xf numFmtId="0" fontId="3" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>' +
      '<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>' +
      '<xf numFmtId="0" fontId="0" fillId="4" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>' +
      '<xf numFmtId="0" fontId="0" fillId="5" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>' +
      '</cellXfs>' +
      '</styleSheet>';
  }

  function buildSimpleSheetXml(rowsData, colWidths, merges) {
    var colsXml = '<cols>';
    for (var i = 0; i < colWidths.length; i++) {
      colsXml += '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + colWidths[i] + '" customWidth="1"/>';
    }
    colsXml += '</cols>';

    var sheetDataXml = '<sheetData>';
    for (var r = 0; r < rowsData.length; r++) {
      var rObj = rowsData[r];
      var rNum = r + 1;
      var ht = rObj.ht ? (' ht="' + rObj.ht + '" customHeight="1"') : '';
      sheetDataXml += '<row r="' + rNum + '"' + ht + '>';
      var cells = rObj.cells || [];
      for (var c = 0; c < cells.length; c++) {
        var cell = cells[c];
        if (!cell) continue;
        var col = indexToCol(c);
        sheetDataXml += buildCellXml(col + rNum, cell.s !== undefined ? String(cell.s) : '4', cell.v);
      }
      sheetDataXml += '</row>';
    }
    sheetDataXml += '</sheetData>';

    var validMerges = expandMergeCellsSet(merges || []);
    var mergeXml = validMerges.length > 0
      ? ('<mergeCells count="' + validMerges.length + '">' +
        validMerges.map(function (m) { return '<mergeCell ref="' + m + '"/>'; }).join('') +
        '</mergeCells>')
      : '';

    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<sheetViews><sheetView workbookViewId="0"/></sheetViews>' +
      colsXml + sheetDataXml + mergeXml +
      '<pageSetup paperSize="9" orientation="landscape"/>' +
      '</worksheet>';
  }

  function buildMultiSheetPackage(sheets) {
    var entries = [];
    var ctOverrides = '';
    var wbSheets = '';
    var wbRels = '';
    for (var i = 0; i < sheets.length; i++) {
      var idx = i + 1;
      ctOverrides += '<Override PartName="/xl/worksheets/sheet' + idx + '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>';
      wbSheets += '<sheet name="' + escapeXml(sheets[i].name) + '" sheetId="' + idx + '" r:id="rId' + idx + '"/>';
      wbRels += '<Relationship Id="rId' + idx + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet' + idx + '.xml"/>';
      entries.push({ name: 'xl/worksheets/sheet' + idx + '.xml', data: sheets[i].xml });
    }
    var stylesRelId = 'rId' + (sheets.length + 1);

    entries.push({
      name: '[Content_Types].xml',
      data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
        '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
        ctOverrides + '</Types>'
    });
    entries.push({
      name: '_rels/.rels',
      data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
        '</Relationships>'
    });
    entries.push({
      name: 'xl/workbook.xml',
      data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
        '<sheets>' + wbSheets + '</sheets><calcPr fullCalcOnLoad="1"/></workbook>'
    });
    entries.push({
      name: 'xl/_rels/workbook.xml.rels',
      data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        wbRels +
        '<Relationship Id="' + stylesRelId + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
        '</Relationships>'
    });
    entries.push({ name: 'xl/styles.xml', data: createSimpleStylesXml() });
    return buildZipStored(entries);
  }

  function exportStandardTimetableXlsx(rawPlan) {
    var plan = normalizePlan(rawPlan);
    var maxPeriodsPerDay = [5, 5, 5, 5, 5];
    for (var g = 1; g <= 6; g++) {
      for (var d = 0; d < 5; d++) {
        if ((plan.periods[g][d] || 5) > maxPeriodsPerDay[d]) maxPeriodsPerDay[d] = plan.periods[g][d];
      }
    }

    var slotCols = [];
    for (var d1 = 0; d1 < 5; d1++) {
      for (var p1 = 1; p1 <= maxPeriodsPerDay[d1]; p1++) {
        slotCols.push({ day: d1, period: p1 });
      }
    }

    // --- シート1: 学級別時間割 ---
    var s1Rows = [];
    var s1Merges = [];
    var titleCells = [{ v: (plan.meta.year || '') + ' ' + (plan.meta.title || '時間割一覧（標準形式）'), s: 1 }];
    s1Rows.push({ ht: 24, cells: titleCells });

    var h1 = [{ v: '学級 / 週', s: 2 }];
    var h2 = [{ v: '', s: 2 }];
    s1Merges.push('A2:A3');
    var cPtr = 1;
    for (var d2 = 0; d2 < 5; d2++) {
      var span = maxPeriodsPerDay[d2];
      var startCol = indexToCol(cPtr);
      var endCol = indexToCol(cPtr + span - 1);
      if (span > 1) s1Merges.push(startCol + '2:' + endCol + '2');
      for (var pp = 1; pp <= span; pp++) {
        h1.push({ v: pp === 1 ? (DAYS[d2] + '曜日') : '', s: 2 });
        h2.push({ v: pp + '校時', s: 2 });
        cPtr++;
      }
    }
    h1.push({ v: '週時数', s: 2 });
    h2.push({ v: '', s: 2 });
    s1Merges.push(indexToCol(cPtr) + '2:' + indexToCol(cPtr) + '3');
    s1Rows.push({ ht: 20, cells: h1 });
    s1Rows.push({ ht: 18, cells: h2 });

    for (var gr = 1; gr <= 6; gr++) {
      for (var cl = 1; cl <= plan.counts[gr]; cl++) {
        var cid = gr + '-' + cl;
        var rA = [{ v: gr + '年' + cl + '組 (A週)', s: 3 }];
        var rB = [{ v: gr + '年' + cl + '組 (B週)', s: 3 }];
        var cntA = 0;
        var cntB = 0;
        for (var si = 0; si < slotCols.length; si++) {
          var sc = slotCols[si];
          if (sc.period > plan.periods[gr][sc.day]) {
            rA.push({ v: '—', s: 4 });
            rB.push({ v: '—', s: 4 });
            continue;
          }
          var slA = plan.timetable[cid].A[sc.day][sc.period];
          var slB = plan.timetable[cid].B[sc.day][sc.period];
          if (slA) cntA++;
          if (slB) cntB++;
          rA.push({ v: slA ? getSubjectDisplayName(slA.subject, gr, 'A') : '', s: 4 });
          rB.push({ v: slB ? getSubjectDisplayName(slB.subject, gr, 'B') : '', s: 4 });
        }
        rA.push({ v: cntA, s: 3 });
        rB.push({ v: cntB, s: 3 });
        s1Rows.push({ ht: 18, cells: rA });
        s1Rows.push({ ht: 18, cells: rB });
      }
    }

    var s1ColWidths = [16];
    for (var wi = 0; wi < slotCols.length; wi++) s1ColWidths.push(7.5);
    s1ColWidths.push(8);
    var sheet1Xml = buildSimpleSheetXml(s1Rows, s1ColWidths, s1Merges);

    // --- シート2: 教員別時間割 ---
    var s2Rows = [];
    var s2Merges = [];
    s2Rows.push({ ht: 24, cells: [{ v: '教員別時間割（担任・専科）', s: 1 }] });
    var th1 = [{ v: '教員名', s: 2 }, { v: '担当・週', s: 2 }];
    var th2 = [{ v: '', s: 2 }, { v: '', s: 2 }];
    s2Merges.push('A2:A3', 'B2:B3');
    var tcPtr = 2;
    for (var d3 = 0; d3 < 5; d3++) {
      var sp3 = maxPeriodsPerDay[d3];
      var sc3 = indexToCol(tcPtr);
      var ec3 = indexToCol(tcPtr + sp3 - 1);
      if (sp3 > 1) s2Merges.push(sc3 + '2:' + ec3 + '2');
      for (var p3 = 1; p3 <= sp3; p3++) {
        th1.push({ v: p3 === 1 ? (DAYS[d3] + '曜日') : '', s: 2 });
        th2.push({ v: p3 + '校時', s: 2 });
        tcPtr++;
      }
    }
    th1.push({ v: '週平均h', s: 2 });
    th2.push({ v: '', s: 2 });
    s2Merges.push(indexToCol(tcPtr) + '2:' + indexToCol(tcPtr) + '3');
    s2Rows.push({ ht: 20, cells: th1 });
    s2Rows.push({ ht: 18, cells: th2 });

    var teachersAll = [];
    for (var hg = 1; hg <= 6; hg++) {
      for (var hc = 1; hc <= plan.counts[hg]; hc++) {
        var hid = hg + '-' + hc;
        teachersAll.push({ id: hid, name: plan.homeroomNames[hid] || (hg + '年' + hc + '組担任'), role: hg + '年' + hc + '組', isHomeroom: true });
      }
    }
    for (var spI = 0; spI < plan.specialists.length; spI++) {
      var sItem = plan.specialists[spI];
      teachersAll.push({ id: sItem.id, name: sItem.name, role: sItem.roleLabel || '専科', isHomeroom: false });
    }

    for (var ti = 0; ti < teachersAll.length; ti++) {
      var tch = teachersAll[ti];
      var trA = [{ v: tch.name, s: 3 }, { v: tch.role + ' (A)', s: 3 }];
      var trB = [{ v: '', s: 3 }, { v: tch.role + ' (B)', s: 3 }];
      var rStart = s2Rows.length + 1;
      s2Merges.push('A' + rStart + ':A' + (rStart + 1));
      var sumA = 0;
      var sumB = 0;
      for (var si2 = 0; si2 < slotCols.length; si2++) {
        var slotC = slotCols[si2];
        var resA = findTeacherSlotInPlan(plan, tch.id, 'A', slotC.day, slotC.period, tch.isHomeroom);
        var resB = findTeacherSlotInPlan(plan, tch.id, 'B', slotC.day, slotC.period, tch.isHomeroom);
        if (resA.kind === 'class' || resA.kind === 'extra' || resA.kind === 'club') sumA++;
        if (resB.kind === 'class' || resB.kind === 'extra' || resB.kind === 'club') sumB++;
        trA.push({ v: resA.text, s: resA.kind === 'unavailable' ? 5 : 4 });
        trB.push({ v: resB.text, s: resB.kind === 'unavailable' ? 5 : 4 });
      }
      var avgT = (sumA + sumB) / 2;
      trA.push({ v: avgT, s: 3 });
      trB.push({ v: '', s: 3 });
      s2Merges.push(indexToCol(tcPtr) + rStart + ':' + indexToCol(tcPtr) + (rStart + 1));
      s2Rows.push({ ht: 18, cells: trA });
      s2Rows.push({ ht: 18, cells: trB });
    }
    var s2ColWidths = [16, 16];
    for (var wi2 = 0; wi2 < slotCols.length; wi2++) s2ColWidths.push(7.5);
    s2ColWidths.push(9);
    var sheet2Xml = buildSimpleSheetXml(s2Rows, s2ColWidths, s2Merges);

    // --- シート3: 特別教室・体育稼働表 ---
    var s3Rows = [];
    var s3Merges = [];
    s3Rows.push({ ht: 24, cells: [{ v: '特別教室・体育同時稼働表（A週・B週）', s: 1 }] });
    var rh1 = [{ v: '教室・区分', s: 2 }, { v: '週', s: 2 }];
    for (var si3 = 0; si3 < slotCols.length; si3++) {
      rh1.push({ v: DAYS[slotCols[si3].day] + slotCols[si3].period, s: 2 });
    }
    s3Rows.push({ ht: 20, cells: rh1 });

    var roomChecks = [
      { key: 'science', label: '理科室（5・6年）' },
      { key: 'music1', label: '音楽室①' },
      { key: 'music2', label: '音楽室②' },
      { key: 'home', label: '家庭科室' },
      { key: 'art', label: '図工室' },
      { key: 'pe', label: '体育同時クラス数' }
    ];
    for (var rc = 0; rc < roomChecks.length; rc++) {
      var rDef = roomChecks[rc];
      var wks = ['A', 'B'];
      for (var wki = 0; wki < 2; wki++) {
        var wk = wks[wki];
        var rr = [{ v: rDef.label, s: 3 }, { v: wk + '週', s: 3 }];
        for (var si4 = 0; si4 < slotCols.length; si4++) {
          var slC = slotCols[si4];
          var items = [];
          for (var g4 = 1; g4 <= 6; g4++) {
            for (var c4 = 1; c4 <= plan.counts[g4]; c4++) {
              var cid4 = g4 + '-' + c4;
              var slot4 = plan.timetable[cid4][wk][slC.day][slC.period];
              if (!slot4) continue;
              if (rDef.key === 'science' && slot4.subject === 'science' && g4 >= 5) items.push(g4 + '-' + c4);
              else if (rDef.key === 'home' && slot4.subject === 'home') items.push(g4 + '-' + c4);
              else if (rDef.key === 'art' && slot4.subject === 'art') items.push(g4 + '-' + c4);
              else if (rDef.key === 'pe' && slot4.subject === 'pe') items.push(g4 + '-' + c4);
              else if ((rDef.key === 'music1' || rDef.key === 'music2') && slot4.subject === 'music') {
                var spRoom = 'music1';
                for (var sIdx = 0; sIdx < plan.specialists.length; sIdx++) {
                  if (plan.specialists[sIdx].id === slot4.teacherId && plan.specialists[sIdx].musicRoom) {
                    spRoom = plan.specialists[sIdx].musicRoom;
                  }
                }
                if (g4 >= 3 && spRoom === rDef.key) items.push(g4 + '-' + c4);
              }
            }
          }
          if ((rDef.key === 'music1' || rDef.key === 'music2') && plan.hasSpecialNeeds) {
            for (var ex4 = 0; ex4 < plan.extraSlots.length; ex4++) {
              var exItem = plan.extraSlots[ex4];
              if (exItem.week === wk && exItem.day === slC.day && exItem.period === slC.period && exItem.room === rDef.key) {
                items.push(exItem.label || '特支');
              }
            }
          }
          var txt = rDef.key === 'pe' ? (items.length ? String(items.length) : '') : items.join(',');
          var warnCell = (rDef.key === 'pe' && items.length > plan.rules.maxSimultaneousPe) ||
            (rDef.key !== 'pe' && rDef.key !== 'art' && items.length > 1) ||
            (rDef.key === 'art' && plan.rules.artRoomMode === 'exclusive' && items.length > 1);
          rr.push({ v: txt, s: warnCell ? 5 : 4 });
        }
        s3Rows.push({ ht: 20, cells: rr });
      }
    }
    var s3ColWidths = [18, 6];
    for (var wi3 = 0; wi3 < slotCols.length; wi3++) s3ColWidths.push(7.5);
    var sheet3Xml = buildSimpleSheetXml(s3Rows, s3ColWidths, s3Merges);

    // --- シート4: チェック結果 ---
    var s4Rows = [];
    s4Rows.push({ ht: 24, cells: [{ v: '時間割 自動検証チェック結果', s: 1 }] });
    s4Rows.push({ ht: 20, cells: [{ v: 'チェック項目', s: 2 }, { v: '判定', s: 2 }, { v: '件数', s: 2 }, { v: '詳細内容', s: 2 }] });

    var solverRef = (typeof root !== 'undefined' && root.TimetableSolver) ? root.TimetableSolver : null;
    if (!solverRef && typeof require === 'function') {
      try { solverRef = require('./solver.js'); } catch (e) {}
    }
    if (solverRef && typeof solverRef.auditPlan === 'function') {
      var audit = solverRef.auditPlan(plan);
      for (var ci = 0; ci < audit.categories.length; ci++) {
        var cat = audit.categories[ci];
        var stLabel = cat.status === 'ok' ? '合格' : (cat.status === 'warn' ? '注意' : '違反');
        var stStyle = cat.status === 'ok' ? 6 : 5;
        s4Rows.push({
          ht: 22,
          cells: [
            { v: cat.title, s: 3 },
            { v: stLabel, s: stStyle },
            { v: cat.countText || '', s: 4 },
            { v: (cat.items && cat.items.length) ? cat.items.join(' / ') : '問題ありません。', s: 4 }
          ]
        });
      }
    } else {
      var wl = calcTeacherWorkloads(plan);
      s4Rows.push({
        ht: 22,
        cells: [
          { v: '持ち時数集計', s: 3 },
          { v: '確認', s: 6 },
          { v: wl.homerooms.length + '名', s: 4 },
          { v: '5年時数差:' + wl.gradeStats[5].diff + 'h / 6年時数差:' + wl.gradeStats[6].diff + 'h', s: 4 }
        ]
      });
    }
    var sheet4Xml = buildSimpleSheetXml(s4Rows, [28, 10, 14, 72], []);

    var blobBytes = buildMultiSheetPackage([
      { name: '学級別時間割', xml: sheet1Xml },
      { name: '教員別時間割', xml: sheet2Xml },
      { name: '特別教室・体育稼働表', xml: sheet3Xml },
      { name: 'チェック結果', xml: sheet4Xml }
    ]);

    return {
      blobBytes: blobBytes,
      filename: (plan.meta.year || 'R8') + '_時間割一覧_標準4シート.xlsx',
      message: '全4シート構成（学級別・教員別・特別教室・チェック結果）でExcelファイルを出力しました。'
    };
  }

  // =========================================================================
  // 8. 持ち授業数 Excel エクスポート (exportWorkloadXlsx)
  // =========================================================================
  function buildRoleSummaryForClass(plan, grade, cls) {
    var cid = grade + '-' + cls;
    if (grade < 4) return '';
    var parts = [];
    var order = [
      ['social', '社会'], ['jp', '国語'], ['math', '算数'],
      ['home', '家庭科'], ['pe', '体育'], ['writing', '書写']
    ];
    for (var i = 0; i < order.length; i++) {
      var subId = order[i][0];
      var subLabel = order[i][1];
      var clsNums = [];
      for (var c2 = 1; c2 <= plan.counts[grade]; c2++) {
        var cid2 = grade + '-' + c2;
        if (plan.assignments[cid2] && plan.assignments[cid2][subId] === cid && (plan.hours[cid2][subId] || 0) > 0) {
          clsNums.push(c2);
        }
      }
      if (clsNums.length > 0) {
        var clsStr = clsNums.join('');
        if (clsNums.length === plan.counts[grade] && clsNums.length >= 4) {
          clsStr = '1～' + clsNums[clsNums.length - 1];
        }
        if (grade === 4) {
          parts.push(clsStr + '組' + subLabel);
        } else {
          parts.push(subLabel + clsStr + '組');
        }
      }
    }
    return parts.join('・');
  }

  function exportWorkloadXlsx(rawPlan) {
    var plan = normalizePlan(rawPlan);
    var wl = calcTeacherWorkloads(plan);
    var hrById = {};
    for (var h = 0; h < wl.homerooms.length; h++) hrById[wl.homerooms[h].id] = wl.homerooms[h];
    var spById = {};
    for (var s = 0; s < wl.specialists.length; s++) spById[wl.specialists[s].id] = wl.specialists[s];

    var canUseOrig = ORIGINAL_TEMPLATES && ORIGINAL_TEMPLATES.workload &&
      plan.counts[1] <= 4 && plan.counts[2] <= 5 && plan.counts[3] <= 5 &&
      plan.counts[4] <= 6 && plan.counts[5] <= 5 && plan.counts[6] <= 5 &&
      plan.specialists.length <= 9;

    if (canUseOrig) {
      var updates = {};
      var totalClasses = 0;
      for (var g0 = 1; g0 <= 6; g0++) totalClasses += plan.counts[g0];
      if (plan.hasSpecialNeeds) totalClasses += 6;

      updates['A1'] = (plan.meta.year || '令和8年度') + '　授業持ち時間（' + totalClasses + '学級）';
      updates['O2'] = (plan.meta.updatedAt || formatDateJa()) + '　教務担当';

      var rowBases = { 1: 4, 2: 8, 3: 13, 4: 18, 5: 24, 6: 29 };
      var caps = { 1: 4, 2: 5, 3: 5, 4: 6, 5: 5, 6: 5 };
      var subCols = [
        ['jp', 'C'], ['writing', 'D'], ['social', 'E'], ['math', 'F'],
        ['science', 'G'], ['life', 'H'], ['music', 'I'], ['art', 'J'],
        ['home', 'K'], ['pe', 'L'], ['ethics', 'M'], ['activity', 'N'],
        ['integrated', 'O'], ['gs', 'Q']
      ];
      var allCols = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M', 'N', 'O', 'P', 'Q', 'R', 'S', 'T', 'U'];

      for (var gr = 1; gr <= 6; gr++) {
        for (var cl = 1; cl <= caps[gr]; cl++) {
          var r = rowBases[gr] + (cl - 1);
          for (var ac = 0; ac < allCols.length; ac++) updates[allCols[ac] + r] = '';
          if (cl > plan.counts[gr]) continue;

          var cid = gr + '-' + cl;
          updates['A' + r] = cl === 1 ? (toZenkakuNum(gr) + '年' + toZenkakuNum(cl) + '組') : (toZenkakuNum(cl) + '組');
          updates['B' + r] = buildRoleSummaryForClass(plan, gr, cl);

          var hrData = hrById[cid] || { bySubject: {}, total: 0 };
          var cAssign = plan.assignments[cid] || {};
          var cHours = plan.hours[cid] || {};
          var rowSum = 0;

          for (var sc = 0; sc < subCols.length; sc++) {
            var sid = subCols[sc][0];
            var col = subCols[sc][1];
            var tid = cAssign[sid];
            var specMatch = null;
            for (var spI = 0; spI < plan.specialists.length; spI++) {
              if (plan.specialists[spI].id === tid) {
                specMatch = plan.specialists[spI];
                break;
              }
            }
            if (specMatch) {
              updates[col + r] = specMatch.name;
            } else if (gr <= 3) {
              var hv = Number(cHours[sid] || 0);
              if (hv > 0) {
                updates[col + r] = hv;
                rowSum += hv;
              }
            } else {
              // 4〜6年: 自分が担当する授業合計
              var myH = Number(hrData.bySubject[sid] || 0);
              if (myH > 0) {
                updates[col + r] = myH;
                rowSum += myH;
              }
            }
          }
          if (gr === 2 && (cHours.jp_math || 0) > 0) {
            updates['C' + r] = (Number(updates['C' + r] || 0)) + Number(cHours.jp_math);
            rowSum += Number(cHours.jp_math);
          }
          updates['T' + r] = roundHalf(rowSum);
          if ((cHours.club || 0) > 0 || gr >= 3) updates['U' + r] = '○';
        }
      }

      // 特支行 R34..39
      for (var tr = 0; tr < 6; tr++) {
        var rTok = 34 + tr;
        for (var ac2 = 0; ac2 < allCols.length; ac2++) updates[allCols[ac2] + rTok] = '';
        if (plan.hasSpecialNeeds) {
          updates['A' + rTok] = tr === 0 ? 'たけのこ１組' : (toZenkakuNum(tr + 1) + '組');
          if (tr === 0 || tr === 5) updates['U' + rTok] = '○';
        }
      }

      // 専科行 R40..48
      for (var spIdx = 0; spIdx < 9; spIdx++) {
        var rSp = 40 + spIdx;
        for (var ac3 = 0; ac3 < allCols.length; ac3++) updates[allCols[ac3] + rSp] = '';
        var spObj = plan.specialists[spIdx];
        if (!spObj) continue;
        var spW = spById[spObj.id] || { bySubject: {}, total: 0 };
        updates['A' + rSp] = spObj.name;
        updates['B' + rSp] = spObj.roleLabel || '';
        var spSum = 0;
        for (var sc2 = 0; sc2 < subCols.length; sc2++) {
          var sid2 = subCols[sc2][0];
          var col2 = subCols[sc2][1];
          var sv = Number(spW.bySubject[sid2] || 0);
          if (sv > 0) {
            updates[col2 + rSp] = sv;
            spSum += sv;
          }
        }
        if ((spW.bySubject.tokushi_music || 0) > 0) {
          updates['S' + rSp] = spW.bySubject.tokushi_music;
          spSum += spW.bySubject.tokushi_music;
        }
        updates['T' + rSp] = roundHalf(spSum);
      }

      // 備考行 R50..56
      for (var br = 50; br <= 56; br++) {
        updates['A' + br] = '';
        updates['C' + br] = '';
        updates['T' + br] = '';
        var noteSpec = plan.specialists[br - 50];
        if (noteSpec && (noteSpec.notes || noteSpec.roleLabel)) {
          updates['A' + br] = noteSpec.name;
          updates['C' + br] = noteSpec.roleLabel + (noteSpec.notes ? ('　' + noteSpec.notes) : '');
          var noteW = spById[noteSpec.id];
          updates['T' + br] = (noteW ? noteW.total : 0) + '時間';
        }
      }

      var finalSheetXml = applyCellUpdatesToSheetXml(ORIGINAL_TEMPLATES.workload.sheet, updates, null);
      var blobBytes = buildPackageFromTemplate(
        ORIGINAL_TEMPLATES.workload,
        finalSheetXml,
        '持ち授業数',
        '$A$1:$U$57'
      );
      return {
        blobBytes: blobBytes,
        filename: (plan.meta.year || 'R8') + '_持ち授業数.xlsx',
        usedFallback: false,
        message: '学校原本書式で持ち授業数Excelを出力しました。'
      };
    }

    // 標準書式フォールバック（任意学級数・任意専科数）
    var rows = [];
    rows.push({ ht: 24, cells: [{ v: (plan.meta.year || '令和8年度') + ' 授業持ち時間一覧', s: 1 }] });
    var hdr = ['学級・教員', '教科担任メモ'];
    var subOrder = ['jp', 'writing', 'social', 'math', 'science', 'life', 'music', 'art', 'home', 'pe', 'ethics', 'activity', 'integrated', 'gs', 'jp_math', 'club'];
    for (var so = 0; so < subOrder.length; so++) hdr.push(SUBJECT_MAP[subOrder[so]].shortName);
    hdr.push('合計');
    rows.push({ ht: 22, cells: hdr.map(function (t) { return { v: t, s: 2 }; }) });

    for (var g2 = 1; g2 <= 6; g2++) {
      for (var c2 = 1; c2 <= plan.counts[g2]; c2++) {
        var cid2 = g2 + '-' + c2;
        var rowCells = [{ v: g2 + '年' + c2 + '組', s: 3 }, { v: buildRoleSummaryForClass(plan, g2, c2), s: 4 }];
        var hrD = hrById[cid2] || { bySubject: {}, total: 0 };
        var rSum = 0;
        for (var so2 = 0; so2 < subOrder.length; so2++) {
          var subKey = subOrder[so2];
          var tid2 = plan.assignments[cid2][subKey];
          var spM = null;
          for (var spJ = 0; spJ < plan.specialists.length; spJ++) {
            if (plan.specialists[spJ].id === tid2) { spM = plan.specialists[spJ]; break; }
          }
          if (spM) {
            rowCells.push({ v: spM.name, s: 4 });
          } else {
            var val = g2 <= 3 ? Number(plan.hours[cid2][subKey] || 0) : Number(hrD.bySubject[subKey] || 0);
            if (val > 0) rSum += val;
            rowCells.push({ v: val > 0 ? val : '', s: 4 });
          }
        }
        rowCells.push({ v: roundHalf(rSum), s: 3 });
        rows.push({ ht: 19, cells: rowCells });
      }
    }
    for (var spK = 0; spK < plan.specialists.length; spK++) {
      var spItem = plan.specialists[spK];
      var spD = spById[spItem.id] || { bySubject: {}, total: 0 };
      var spRow = [{ v: spItem.name, s: 3 }, { v: spItem.roleLabel || '', s: 4 }];
      for (var so3 = 0; so3 < subOrder.length; so3++) {
        var v3 = Number(spD.bySubject[subOrder[so3]] || 0);
        spRow.push({ v: v3 > 0 ? v3 : '', s: 4 });
      }
      spRow.push({ v: spD.total, s: 3 });
      rows.push({ ht: 19, cells: spRow });
    }
    var widths = [14, 24];
    for (var wi = 0; wi < subOrder.length; wi++) widths.push(6.5);
    widths.push(8);
    var fbBytes = buildMultiSheetPackage([
      { name: '持ち授業数', xml: buildSimpleSheetXml(rows, widths, []) }
    ]);
    return {
      blobBytes: fbBytes,
      filename: (plan.meta.year || 'R8') + '_持ち授業数_標準.xlsx',
      usedFallback: true,
      message: '学級数または専科数が原本テンプレート容量を超えているため、標準形式で持ち授業数Excelを出力しました。'
    };
  }

  return {
    SUBJECTS: SUBJECTS,
    DAYS: DAYS,
    ROOMS: ROOMS,
    parseXlsxBuffer: parseXlsxBuffer,
    importWorkloadXlsx: importWorkloadXlsx,
    createR8PresetPlan: createR8PresetPlan,
    createBlankPlan: createBlankPlan,
    normalizePlan: normalizePlan,
    calcTeacherWorkloads: calcTeacherWorkloads,
    exportOriginalTimetableXlsx: exportOriginalTimetableXlsx,
    exportStandardTimetableXlsx: exportStandardTimetableXlsx,
    exportWorkloadXlsx: exportWorkloadXlsx
  };
}));
