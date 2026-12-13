/**
 * 佐賀 × 福岡 7天6夜 最終住宿全攻略 — 行前／入住實戰檢核表 Google 試算表即時同步腳本
 * 部署方式：Google 試算表 → 擴充功能 → Apps Script → 貼上此程式碼 → 部署為「網頁應用程式」
 * 執行身分：我 ｜ 誰可以存取：所有人
 */

var SHEET_CHECKLIST = '行前與入住檢核表';

function escapeSheetFormula_(val) {
  var s = val == null ? '' : String(val);
  if (/^[=+\-@\t\r]/.test(s)) {
    return "'" + s;
  }
  return s;
}

function formatTs_(ts) {
  var n = Number(ts) || 0;
  if (!n) return '';
  return Utilities.formatDate(new Date(n), 'Asia/Taipei', 'yyyy/MM/dd HH:mm:ss');
}

function jsonOut_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function ensureChecklistSheet_(ss) {
  var sheet = ss.getSheetByName(SHEET_CHECKLIST);
  if (!sheet) {
    sheet = ss.insertSheet(SHEET_CHECKLIST);
  }
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(['項目ID', '完成狀態', '檢核事項內容', '最後更新時間', 'checked', 'ts']);
    sheet.setFrozenRows(1);
    sheet.getRange(1, 1, 1, 6).setBackground('#F6D27A').setFontWeight('bold');
    sheet.hideColumns(5, 2);
  }
  return sheet;
}

function readExistingChecklist_(sheet) {
  var items = {};
  var metaText = {};
  var rows = sheet.getDataRange().getValues();
  for (var i = 1; i < rows.length; i++) {
    var row = rows[i];
    var id = String(row[0] || '').trim();
    if (!id) continue;
    var checked =
      row[4] === true ||
      row[4] === 'TRUE' ||
      String(row[1] || '').indexOf('已完成') !== -1;
    items[id] = {
      checked: checked,
      ts: Number(row[5]) || 0
    };
    metaText[id] = String(row[2] || '');
  }
  return { items: items, metaText: metaText };
}

function doGet(e) {
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = ensureChecklistSheet_(ss);
    var data = readExistingChecklist_(sheet);
    return jsonOut_({
      ok: true,
      serverTime: Date.now(),
      items: data.items
    });
  } catch (err) {
    return jsonOut_({ ok: false, error: String(err) });
  }
}

function doPost(e) {
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var payload = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = ensureChecklistSheet_(ss);
    var existing = readExistingChecklist_(sheet);

    var incomingItems = payload.items || {};
    var catalog = payload.catalog || [];

    var order = [];
    catalog.forEach(function (entry) {
      if (!entry || !entry.id) return;
      if (order.indexOf(entry.id) === -1) order.push(entry.id);
      if (entry.text) existing.metaText[entry.id] = String(entry.text);
    });
    Object.keys(existing.items).forEach(function (id) {
      if (order.indexOf(id) === -1) order.push(id);
    });
    Object.keys(incomingItems).forEach(function (id) {
      if (order.indexOf(id) === -1) order.push(id);
    });

    var merged = {};
    var rows = [['項目ID', '完成狀態', '檢核事項內容', '最後更新時間', 'checked', 'ts']];
    var rowColors = [];

    order.forEach(function (id) {
      var cur = existing.items[id] || { checked: false, ts: 0 };
      var inc = incomingItems[id] || { checked: false, ts: 0 };
      var incTs = Number(inc.ts) || 0;
      var curTs = Number(cur.ts) || 0;
      var useInc = incTs > curTs;
      var resolvedChecked = useInc ? Boolean(inc.checked) : Boolean(cur.checked);
      var resolvedTs = useInc ? incTs : curTs;

      merged[id] = {
        checked: resolvedChecked,
        ts: resolvedTs
      };

      rows.push([
        escapeSheetFormula_(id),
        resolvedChecked ? '✅ 已完成' : '⬜ 待辦',
        escapeSheetFormula_(existing.metaText[id] || ''),
        resolvedTs ? formatTs_(resolvedTs) : '尚未更新',
        resolvedChecked,
        resolvedTs
      ]);
      rowColors.push(resolvedChecked ? '#EBF5E5' : '#FFFFFF');
    });

    sheet.clearContents();
    sheet.getRange(1, 1, rows.length, 6).setValues(rows);
    sheet.setFrozenRows(1);
    sheet.getRange(1, 1, 1, 6).setBackground('#F6D27A').setFontWeight('bold');
    sheet.hideColumns(5, 2);

    if (rows.length > 1) {
      for (var r = 0; r < rowColors.length; r++) {
        sheet.getRange(r + 2, 1, 1, 4).setBackground(rowColors[r]);
      }
      sheet.getRange(2, 3, rows.length - 1, 1).setWrap(true);
      sheet.setColumnWidth(1, 90);
      sheet.setColumnWidth(2, 110);
      sheet.setColumnWidth(3, 560);
      sheet.setColumnWidth(4, 175);
    }

    return jsonOut_({
      ok: true,
      serverTime: Date.now(),
      items: merged
    });
  } catch (err) {
    return jsonOut_({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}
