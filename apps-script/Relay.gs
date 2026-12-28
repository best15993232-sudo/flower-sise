/**
 * Relay.gs  (aT가 막혔을 때 손으로 붙여 넣기)
 *
 * 2026-12-18 부터 aT 웹 방화벽이 구글(Apps Script)·GitHub 서버의 요청을 'Block Page'로 막습니다.
 * 사용자 브라우저(한국 인터넷)에서는 잘 열리므로, aT 화면을 복사해 시트에 붙여 넣어 대신 채웁니다.
 *
 * 흐름
 *  1. 시트가 하던 대로 aT에서 직접 받습니다 (fetchInto_ → relayFetchDays_). 잘 받히면 예전과 똑같습니다.
 *  2. 막히면 그 날짜 자료를 다른 곳에서 찾습니다.
 *     - 숨긴 탭 '중계자료': 사용자가 붙여 넣은 자료
 *     - 원자료·이번주원자료·추이원자료: 이미 받아 둔 지난 날짜 (지난주 자료 등은 다시 받을 필요 없음)
 *     - 화·목·토·일은 절화 경매가 없으므로 빈 날로 봅니다.
 *  3. 어디에도 없으면 '붙여 넣을 날짜'(스크립트 속성 RELAY_NEED)에 적고 실패로 끝냅니다.
 *     주간 작업(금요일 확정 등)은 실패로 끝내지 않고 1시간마다 다시 보며 기다립니다.
 *  4. 사용자가 메뉴 '경매 데이터 > aT 자료 붙여 넣기'에서 날짜별로 붙여 넣으면
 *     1분 뒤 relayApply 가 오늘·이번 주를 다시 갱신하고, 기다리던 주간 작업을 이어 합니다.
 * 상태: 설정 탭 26행 (B26 마지막으로 붙여 넣은 시각, C26 결과)
 * 고장 알림: Watch.gs 의 watchRelay_ (지난 날짜가 붙여 넣기를 40분 넘게 기다림)
 */

var RELAY_SHEET = '중계자료';
var RELAY_BLOCKS = 24;                  // 날짜 24개까지 보관 (가장 오래 전에 넣은 것부터 덮어씀)
var RELAY_PROP_NEED = 'RELAY_NEED';     // {날짜: 처음 필요해진 시각(ms)}
var RELAY_ROW = 26;
var RELAY_NEED_KEEP_MS = 7 * 24 * 60 * 60 * 1000; // 이보다 오래된 '붙여 넣을 날짜'는 버림
var RELAY_APPLY_FN = 'relayApply';
var RELAY_WAIT_SEC = 3600;              // 주간 작업이 붙여 넣기를 기다리며 다시 보는 간격
var RELAY_SOURCES = ['이번주원자료', '원자료', '추이원자료'];
var relayStrict_ = '';                 // 주간 작업 중이면 그 종류 (runJob_ 이 켬)


/* ---------- aT 받기 (fetchInto_ 가 부름) ---------- */

function relayBlocked_(text) {
  return /Block Page|웹 방화벽|보안정책에 위배/.test(String(text).slice(0, 5000));
}

/** 절화 경매가 있는 요일 (월·수·금) */
function relayAuctionDay_(key) {
  var wd = keyDate_(key).getDay();
  return (wd === 1 || wd === 3 || wd === 5) && !auctionHoliday_(key);
}

/**
 * dates 각각의 aT 원자료 행 목록을 돌려줍니다.
 * aT에서 직접 받고, 막히거나 실패하면 붙여 넣은 자료나 이미 받아 둔 자료를 씁니다.
 * 둘 다 없으면 '붙여 넣을 날짜'에 적고 오류를 냅니다 (오류의 relayWait 가 true).
 */
function relayFetchDays_(dates, tz, label) {
  var keys = dates.map(function (d) {
    if (!(d instanceof Date)) throw new Error('경매일이 날짜가 아닙니다: ' + d);
    return dayKey_(d, tz);
  });
  var responses = null;
  var fetchError = '';
  try {
    responses = UrlFetchApp.fetchAll(dates.map(function (date) {
      return { url: atUrl_(date, tz), muteHttpExceptions: true, followRedirects: true };
    }));
  } catch (e) {
    fetchError = String(e.message || e).slice(0, 150);
  }

  var ctx = { tz: tz };
  var todayKey = dayKey_(new Date(), tz);
  var out = [];
  var want = [];
  var done = [];
  var firstError = '';
  for (var i = 0; i < keys.length; i++) {
    var why;
    if (!responses) {
      why = fetchError;
    } else if (responses[i].getResponseCode() !== 200) {
      why = relayBlocked_(responses[i].getContentText()) ? 'aT 방화벽 차단 (Block Page)'
        : '응답 코드 ' + responses[i].getResponseCode();
    } else {
      var text = responses[i].getContentText();
      var result = relayBlocked_(text) ? { rows: [], note: 'aT 방화벽 차단 (Block Page)' } : parseItems_(text);
      if (!result.note) { out.push(result.rows); done.push(keys[i]); continue; }
      why = result.note;
    }

    var saved = relayRead_(keys[i], ctx);
    // 주간 작업은 지난 경매일이 아직 0건이면 붙여 넣을 때까지 기다립니다 (한 번 지나가면 다시 받지 않으므로).
    // 2026-12-28: 12-23 을 0건으로 지나간 뒤에 1,088건을 붙여 넣어서 원자료·추이에 빠졌음.
    // 금요일 확정은 오늘(금) 자료도 기다립니다.
    if (saved && saved.need && !saved.rows.length && relayStrict_ &&
        (keys[i] < todayKey || relayStrict_ === 'friday')) saved = null;
    if (saved) {
      out.push(saved.rows);
      if (saved.need) want.push(keys[i]);
    } else {
      out.push(null);
      want.push(keys[i]);
      if (!firstError) firstError = keys[i] + ': ' + why;
    }
  }

  var need = relayNeedMap_();
  var changed = false;
  done.forEach(function (k) { if (need[k]) { delete need[k]; changed = true; } });
  if (want.length) {
    // 주간 작업 중이면 남은 날짜도 한꺼번에 알려서, 한 번에 다 붙여 넣을 수 있게 합니다.
    var job = readJob_();
    if (job) {
      job.groups.slice(job.next).forEach(function (g) {
        g.keys.forEach(function (k) {
          var r = relayRead_(k, ctx);
          if (want.indexOf(k) < 0 && (!r || r.need)) want.push(k);
        });
      });
    }
    var now = Date.now();
    want.forEach(function (k) { if (!need[k]) { need[k] = now; changed = true; } });
  }
  if (changed) relaySaveNeed_(need);

  if (firstError) {
    var err = new Error(label + ' ' + firstError +
      ' · 메뉴 경매 데이터 > aT 자료 붙여 넣기 를 기다리는 중');
    err.relayWait = true;
    throw err;
  }
  return out;
}

/**
 * aT에서 직접 못 받은 날짜의 자료: {rows, need}. 기다려야 하면 null.
 * 붙여 넣은 자료와 이미 받아 둔 자료(지난 날짜만) 중 건수가 많은 쪽을 씁니다.
 *  - 경매가 없는 요일(화·목·토·일): 빈 목록
 *  - 오늘·앞날인데 아직 없음: 빈 목록('집계 없음'). 오늘이면 붙여 넣을 날짜로 알려 둠 (need)
 *    (2026-12-21~24: 앞날인 금요일이 없다고 이번 주 갱신 전체가 실패했던 것을 고침)
 *  - 지난 날인데 없음: null (실패로 끝내고 붙여 넣기를 기다림)
 *  - 붙여 넣은 자료가 0건: 다음 날 12시 전에 넣은 것이면 aT가 늦은 것일 수 있어 계속 알려 둠
 */
function relayRead_(key, ctx) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var todayKey = dayKey_(new Date(), ctx.tz);
  var auction = relayAuctionDay_(key);
  var best = null;
  var bestN = -1;
  var pastedAt = 0;

  var sheet = ss.getSheetByName(RELAY_SHEET);
  if (sheet) {
    var head = relayHeads_(sheet).filter(function (h) { return h.key === key && h.at; })[0];
    if (head) { best = { sheet: sheet, b: head.b }; bestN = head.n; pastedAt = head.at; }
  }

  if (key < todayKey) {
    var found = relayIndex_(ctx)[key] || [];
    found.forEach(function (f) {
      var n = countRows_(f.sheet, f.b);
      if (n > bestN && n > 0) { best = f; bestN = n; }
    });
  }

  if (bestN > 0) {
    return { rows: best.sheet.getRange(2, best.b * BLOCK_WIDTH + 1, bestN, FIELD_COUNT).getValues(), need: false };
  }
  if (!auction) return { rows: [], need: false };
  if (best) {
    // 0건을 붙여 넣었음. 다음 날 12시가 지나서 넣은 0건이면 공휴일 등으로 보고 끝냅니다.
    var settled = pastedAt >= keyDate_(key).getTime() + 24 * 3600000;
    return { rows: [], need: !settled };
  }
  if (key > todayKey) return { rows: [], need: false };
  if (key === todayKey) return { rows: [], need: true };
  return null;
}

/** 원자료·이번주원자료·추이원자료의 블록별 첫 자료 날짜 → [{sheet, b}] (한 번 실행에 한 번만 읽음) */
function relayIndex_(ctx) {
  if (ctx.index) return ctx.index;
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var index = {};
  RELAY_SOURCES.forEach(function (name) {
    var sheet = ss.getSheetByName(name);
    if (!sheet) return;
    var row = sheet.getRange(2, 1, 1, sheet.getMaxColumns()).getValues()[0];
    for (var b = 0; b * BLOCK_WIDTH < row.length; b++) {
      var v = row[b * BLOCK_WIDTH];
      var k = v instanceof Date ? dayKey_(v, ctx.tz) : String(v).slice(0, 10);
      if (!/^\d{4}-\d\d-\d\d$/.test(k)) continue;
      (index[k] = index[k] || []).push({ sheet: sheet, b: b });
    }
  });
  ctx.index = index;
  return index;
}

function relayNeedMap_() {
  var need = {};
  try { need = JSON.parse(PropertiesService.getScriptProperties().getProperty(RELAY_PROP_NEED) || '{}'); }
  catch (e) { need = {}; }
  var now = Date.now();
  Object.keys(need).forEach(function (k) { if (now - need[k] > RELAY_NEED_KEEP_MS) delete need[k]; });
  return need;
}

function relaySaveNeed_(need) {
  PropertiesService.getScriptProperties().setProperty(RELAY_PROP_NEED, JSON.stringify(need));
}


/**
 * 붙여 넣은 자료(중계자료)가 원자료·추이원자료의 같은 날짜 칸보다 건수가 많으면 그 칸을 바꿉니다.
 * 이미 지나간 날짜를 나중에 붙여 넣어도 비교 자료에 반영되게 하려는 것입니다.
 * updateTodayOnly 와 주간 작업이 끝날 때 부릅니다. 주간 작업 중에는 하지 않습니다 (끝날 때 함).
 */
function relayPatchAll_(ss, tz) {
  if (readJob_()) return [];
  var store = ss.getSheetByName(RELAY_SHEET);
  if (!store) return [];
  var byKey = {};
  relayHeads_(store).forEach(function (h) { if (h.key && h.n > 0) byKey[h.key] = h; });
  if (!Object.keys(byKey).length) return [];

  var targets = [];
  var raw = ss.getSheetByName('원자료');
  if (raw) {
    requireSheet_(ss, '설정').getRange('C8:C17').getValues().forEach(function (r, b) {
      if (r[0] instanceof Date) targets.push({ sheet: raw, b: b, key: dayKey_(r[0], tz) });
    });
  }
  var trend = ss.getSheetByName('추이원자료');
  if (trend) {
    var row = trend.getRange(1, 1, 1, Math.min(TREND_BLOCKS * BLOCK_WIDTH, trend.getMaxColumns())).getValues()[0];
    for (var b = 0; b * BLOCK_WIDTH < row.length; b++) {
      var v = row[b * BLOCK_WIDTH];
      if (v instanceof Date) targets.push({ sheet: trend, b: b, key: dayKey_(v, tz) });
    }
  }

  var done = [];
  targets.forEach(function (t) {
    var h = byKey[t.key];
    if (!h) return;
    var have = countRows_(t.sheet, t.b);
    if (h.n <= have) return;
    var rows = store.getRange(2, h.b * BLOCK_WIDTH + 1, h.n, FIELD_COUNT).getValues();
    var col = t.b * BLOCK_WIDTH + 1;
    ensureRows_(t.sheet, h.n);
    t.sheet.getRange(2, col, Math.max(t.sheet.getMaxRows() - 1, 1), FIELD_COUNT).clearContent();
    t.sheet.getRange(2, col, h.n, FIELD_COUNT).setValues(rows);
    done.push(t.sheet.getName() + ' ' + t.key + ' ' + have + '→' + h.n + '건');
  });
  if (done.length) {
    SpreadsheetApp.flush();
    Logger.log('붙여 넣은 자료 반영: ' + done.join(', '));
  }
  return done;
}


/* ---------- 붙여 넣기 창 (메뉴) ---------- */

function relayPasteDialog() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var info = relayPasteInfo_(ss, tz_(ss));
  var tpl = atUrl_(keyDate_('2000-01-01'), tz_(ss)); // 다른 날짜용 aT 주소 (날짜 자리만 바꿈)
  var html = HtmlService.createHtmlOutput(relayDialogHtml_(info, tpl)).setWidth(620).setHeight(640);
  SpreadsheetApp.getUi().showModalDialog(html, 'aT 자료 붙여 넣기');
}

/** 창에 보여 줄 날짜: 붙여 넣을 날짜 + 이번 주 월·수·금 (오늘까지) */
function relayPasteInfo_(ss, tz) {
  var need = relayNeedMap_();
  var todayKey = dayKey_(new Date(), tz);
  var job = readJob_();
  var jobKeys = [];
  if (job) job.groups.forEach(function (g) { jobKeys = jobKeys.concat(g.keys); });
  var keys = Object.keys(need);
  relayThisWeekKeys_(tz).forEach(function (k) { if (k <= todayKey && keys.indexOf(k) < 0) keys.push(k); });
  keys.sort();

  var sheet = ss.getSheetByName(RELAY_SHEET);
  var heads = sheet ? relayHeads_(sheet) : [];
  var names = ['일', '월', '화', '수', '목', '금', '토'];
  return keys.map(function (k) {
    var h = heads.filter(function (x) { return x.key === k && x.at; })[0];
    return {
      key: k,
      day: names[keyDate_(k).getDay()],
      url: atUrl_(keyDate_(k), tz),
      need: !!need[k],
      why: need[k] ? (jobKeys.indexOf(k) >= 0 ? JOB_NAMES[job.kind] + '에 필요' : '아직 없음') : '이번 주',
      have: h ? h.n + '건 넣음 (' + Utilities.formatDate(new Date(h.at), tz, 'MM-dd HH:mm') + ')' : ''
    };
  });
}

function relayThisWeekKeys_(tz) {
  var now = new Date();
  var wd = Number(Utilities.formatDate(now, tz, 'u'));
  var p = dayKey_(now, tz).split('-');
  var monday = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]) - (wd - 1), 12);
  return mwf_(monday).map(function (d) { return dayKey_(d, tz); });
}

/** 창에서 [보내기]를 누르면 부릅니다. */
function relayPaste(key, text) {
  key = String(key || '');
  if (!/^\d{4}-\d\d-\d\d$/.test(key)) return { ok: false, msg: '날짜를 먼저 고르세요.' };
  text = String(text || '');
  if (relayBlocked_(text)) return { ok: false, msg: '붙여 넣은 내용이 aT 차단 화면입니다. aT 화면이 자료로 열렸는지 확인하세요.' };
  var result = relayParse_(text);
  if (result.note) return { ok: false, msg: result.note };
  var first = result.rows.length ? String(result.rows[0][0]).slice(0, 10) : '';
  if (/^\d{4}-\d\d-\d\d$/.test(first) && first !== key) {
    return { ok: false, msg: '붙여 넣은 자료는 ' + first + ' 자료입니다. ' + key + ' 링크를 열어 다시 복사하세요.' };
  }

  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var tz = tz_(ss);
  relayStore_(ss, key, result.rows);
  var need = relayNeedMap_();
  if (need[key]) { delete need[key]; relaySaveNeed_(need); }

  var msg = key + ' ' + (result.rows.length ? result.rows.length + '건' : '경매 없음');
  var setting = requireSheet_(ss, '설정');
  setting.getRange(RELAY_ROW, 1).setValue('aT 자료 붙여 넣기');
  setting.getRange(RELAY_ROW, 2).setNumberFormat('yyyy-mm-dd hh:mm').setValue(new Date());
  setting.getRange(RELAY_ROW, 3).setValue('정상 · ' + msg);

  // 여러 날짜를 잇달아 넣을 수 있게, 마지막으로 넣고 1분 뒤에 한 번만 갱신합니다.
  piDeleteTriggers_(RELAY_APPLY_FN);
  ScriptApp.newTrigger(RELAY_APPLY_FN).timeBased().after(60 * 1000).create();
  return { ok: true, msg: msg + ' 저장. 1분쯤 뒤 시트가 갱신됩니다.', left: Object.keys(need).length };
}

/** 붙여 넣은 뒤 1분 뒤에 돕니다. 오늘·이번 주를 다시 갱신하고, 기다리던 주간 작업을 이어 하게 합니다. */
function relayApply() {
  piDeleteTriggers_(RELAY_APPLY_FN);
  var job = readJob_();
  try {
    updateTodayOnly();
  } catch (e) {
    Logger.log('붙여 넣기 뒤 오늘 갱신 실패: ' + (e.message || e));
  }
  if (job) scheduleJob_(30); // 주간 작업은 따로 실행 (한 번의 실행이 6분을 넘지 않도록)
}

/**
 * 붙여 넣은 글에서 aT 자료를 읽습니다.
 * 브라우저 화면을 복사하면 맨 위에 안내 문구가 붙거나 &amp; 같은 표시가 풀려 있어서,
 * XML 로 읽어 보고 안 되면 <item> 태그를 직접 찾습니다. 열 순서는 parseItems_ 와 같습니다.
 */
function relayParse_(text) {
  var start = text.indexOf('<');
  if (start < 0) return { rows: [], note: 'aT 자료가 아닙니다. aT 화면에서 Ctrl+A, Ctrl+C 로 전부 복사해 주세요.' };
  var xml = text.slice(start);
  var parsed = parseItems_(xml);
  if (!parsed.note) return parsed;

  var items = xml.match(/<item>[\s\S]*?<\/item>/g) || [];
  if (!items.length) {
    if (/<items[\s>\/]|totalCount|resultCode|<response/.test(xml)) return { rows: [], note: '' };
    return { rows: [], note: 'aT 자료 모양을 찾지 못했습니다. 화면 전체를 복사했는지 확인해 주세요.' };
  }
  var unescape = function (s) {
    return s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'").replace(/&amp;/g, '&').trim();
  };
  var fields = function (item) {
    var map = {};
    var order = [];
    var re = /<(\w+)>([\s\S]*?)<\/\1>|<(\w+)\s*\/>/g;
    var m;
    var body = item.replace(/^<item>|<\/item>$/g, '');
    while ((m = re.exec(body))) {
      var name = m[1] || m[3];
      order.push(name);
      map[name] = m[1] ? unescape(m[2]) : '';
    }
    return { map: map, order: order };
  };
  var names = fields(items[0]).order.slice(0, FIELD_COUNT);
  var rows = items.map(function (item) {
    var map = fields(item).map;
    var row = [];
    for (var i = 0; i < FIELD_COUNT; i++) row.push(i < names.length && map[names[i]] !== undefined ? map[names[i]] : '');
    return row;
  });
  return { rows: rows, note: '' };
}


/* ---------- '중계자료' 탭 ----------
 * 날짜 하나가 한 블록 (11칸). 1행: 날짜, 넣은 시각(ms), 행 수. 2행부터 aT 원자료 10칸.
 * 글자 그대로 보관해서(서식 '@'), 직접 받은 것과 똑같은 값으로 옮겨 적습니다.
 */

function relaySheet_(ss) {
  var sheet = ss.getSheetByName(RELAY_SHEET);
  if (!sheet) {
    sheet = ss.insertSheet(RELAY_SHEET);
    sheet.hideSheet();
  }
  ensureColumns_(sheet, RELAY_BLOCKS * BLOCK_WIDTH);
  return sheet;
}

function relayHeads_(sheet) {
  var width = Math.min(RELAY_BLOCKS * BLOCK_WIDTH, sheet.getMaxColumns());
  var row = sheet.getRange(1, 1, 1, width).getValues()[0];
  var heads = [];
  for (var b = 0; b * BLOCK_WIDTH < width; b++) {
    var c = b * BLOCK_WIDTH;
    heads.push({ b: b, key: String(row[c] || ''), at: Number(row[c + 1]) || 0, n: Number(row[c + 2]) || 0 });
  }
  return heads;
}

function relayStore_(ss, key, rows) {
  var sheet = relaySheet_(ss);
  var heads = relayHeads_(sheet);
  var pick = heads.filter(function (h) { return h.key === key; })[0] ||
    heads.filter(function (h) { return !h.key; })[0] ||
    heads.slice().sort(function (a, b) { return a.at - b.at; })[0];
  var col = pick.b * BLOCK_WIDTH + 1;
  ensureRows_(sheet, rows.length);
  sheet.getRange(2, col, Math.max(sheet.getMaxRows() - 1, 1), FIELD_COUNT).clearContent();
  if (rows.length) {
    sheet.getRange(2, col, rows.length, FIELD_COUNT).setNumberFormat('@').setValues(rows);
  }
  sheet.getRange(1, col, 1, 3).setNumberFormat('@').setValues([[key, String(Date.now()), String(rows.length)]]);
  SpreadsheetApp.flush();
}


/* ---------- 창 화면 ---------- */

function relayDialogHtml_(info, tpl) {
  var esc = function (s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  };
  var rows = info.map(function (d, i) {
    return '<label class="row' + (d.need ? ' need' : '') + '"><input type="radio" name="d" value="' + i + '"' +
      (i === 0 ? ' checked' : '') + '> <b>' + esc(d.key) + ' (' + d.day + ')</b> <span class="why">' + esc(d.why) +
      '</span> <span class="have" id="have' + i + '">' + esc(d.have) + '</span> <a href="' + esc(d.url) +
      '" target="_blank" onclick="pick(' + i + ')">aT 열기</a></label>';
  }).join('');
  return '<!doctype html><html><head><base target="_top"><style>' +
    'body{font:14px sans-serif;margin:0 4px;color:#222}.row{display:block;padding:6px 4px;border-bottom:1px solid #eee}' +
    '.need b{color:#c0392b}.why{color:#888;font-size:12px}.have{color:#27ae60;font-size:12px}a{margin-left:6px}' +
    'textarea{width:100%;height:150px;margin-top:8px;font:12px monospace}button{padding:6px 14px;margin:6px 6px 0 0}' +
    '#msg{margin-top:8px;white-space:pre-wrap}ol{padding-left:18px;color:#555;font-size:13px}</style></head><body>' +
    '<ol><li>날짜를 고르고 <b>aT 열기</b>를 누르면 새 탭에 aT 자료가 열려요.</li>' +
    '<li>그 탭에서 <b>Ctrl+A</b>, <b>Ctrl+C</b> 를 누르고 이 창으로 돌아와요.</li>' +
    '<li>아래 칸에 <b>Ctrl+V</b> 하고 <b>보내기</b>. 빨간 날짜를 모두 넣으면 끝이에요.</li></ol>' +
    (info.length ? rows : '<p>지금 붙여 넣을 날짜가 없어요.</p>') +
    '<label class="row"><input type="radio" name="d" value="o"' + (info.length ? '' : ' checked') + '> 다른 날짜 ' +
    '<input type="date" id="od" onchange="od()"> <a id="ol" href="#" target="_blank">aT 열기</a>' +
    ' <span class="why">지난 날짜를 다시 넣을 때</span></label>' +
    '<textarea id="t" placeholder="여기에 aT 화면을 붙여 넣으세요 (Ctrl+V)"></textarea>' +
    '<button onclick="send()">보내기</button><button onclick="google.script.host.close()">닫기</button>' +
    '<div id="msg"></div><script>' +
    'var D=' + JSON.stringify(info).replace(/</g, '\\u003c') + ';' +
    'var T=' + JSON.stringify(tpl || '').replace(/</g, '\\u003c') + ';' +
    'function cur(){var r=document.querySelector("input[name=d]:checked");return r?(r.value==="o"?-2:Number(r.value)):-1}' +
    'function curKey(){var i=cur();return i===-2?document.getElementById("od").value:(i>=0?D[i].key:"")}' +
    'function od(){var v=document.getElementById("od").value;document.querySelector("input[value=o]").checked=true;' +
    'document.getElementById("ol").href=v?T.replace("2000-01-01",v):"#";document.getElementById("t").value="";}' +
    'function pick(i){document.querySelectorAll("input[name=d]")[i].checked=true;document.getElementById("t").value="";}' +
    'function say(s){document.getElementById("msg").textContent=s}' +
    'function send(){var i=cur(),k=curKey();if(!k){say("날짜를 먼저 고르세요.");return}var t=document.getElementById("t").value;' +
    'if(!t.trim()){say("붙여 넣은 내용이 없어요.");return}say(k+" 보내는 중...");' +
    'google.script.run.withSuccessHandler(function(r){say(r.msg+(r.ok&&r.left?"\\n아직 넣을 날짜 "+r.left+"개":""));' +
    'if(r.ok&&i>=0){document.getElementById("have"+i).textContent="방금 넣음";document.getElementById("t").value="";' +
    'var rows=document.querySelectorAll(".row");rows[i].classList.remove("need");' +
    'for(var j=0;j<rows.length;j++){if(rows[j].classList.contains("need")){pick(j);break}}}' +
    'if(r.ok&&i<0)document.getElementById("t").value="";})' +
    '.withFailureHandler(function(e){say("실패: "+(e&&e.message||e))}).relayPaste(k,t)}' +
    '</script></body></html>';
}
