/**
 * Relay.gs  (노트북 중계: aT가 구글 서버를 막을 때 대신 받아 오기)
 *
 * 2026-12-18 부터 aT 웹 방화벽이 구글(Apps Script)·GitHub 서버의 요청을 'Block Page'로 막습니다.
 * 한국 집·사무실 인터넷에서는 잘 열리므로, 24시간 켜 둔 노트북이 aT 자료를 받아 이 웹 앱으로 보내 줍니다.
 *
 * 흐름
 *  1. 시트가 하던 대로 aT에서 직접 받습니다 (fetchInto_). 잘 받히면 노트북은 쓰지 않습니다.
 *  2. 막히면 숨긴 탭 '중계자료'에 노트북이 보낸 자료가 있는지 보고, 있으면 그것을 씁니다.
 *  3. 없으면 그 날짜를 '필요한 날짜'(스크립트 속성 RELAY_NEED)에 적고 평소처럼 실패로 끝냅니다.
 *  4. 노트북은 10분마다 필요한 날짜를 묻고(need), aT에서 받아 보내고(push), 끝났다고 알립니다(done).
 *  5. done 을 받으면 1분 뒤 relayApply 가 오늘·이번 주 갱신을 다시 돌리고, 주간 작업이 있으면 이어 합니다.
 *
 * 비밀번호: 스크립트 속성 RELAY_TOKEN. 노트북 설치 프로그램이 만들어 보여 준 값을 넣습니다.
 *  이 값이 없으면 중계는 꺼져 있고, 시트는 예전과 똑같이 동작합니다.
 *  이 값은 저장소·코드·대화에 적지 않습니다.
 * 상태: 설정 탭 26행 (B26 노트북이 마지막으로 자료를 보낸 시각, C26 결과)
 * 고장 알림: Watch.gs 의 watchRelay_ (필요한 날짜가 40분 넘게 안 채워짐, 노트북이 3시간 넘게 연락 없음)
 */

var RELAY_SHEET = '중계자료';
var RELAY_BLOCKS = 24;                  // 날짜 24개까지 보관 (가장 오래 전에 받은 것부터 덮어씀)
var RELAY_PROP_TOKEN = 'RELAY_TOKEN';
var RELAY_PROP_NEED = 'RELAY_NEED';     // {날짜: 처음 필요해진 시각(ms)}
var RELAY_PROP_STATE = 'RELAY_STATE';   // {seen: 마지막 연락, at: 마지막 보고, ok, msg}
var RELAY_ROW = 26;
var RELAY_FRESH_MIN = 20;               // 오늘·앞날 자료는 이보다 오래되면 새로 받아 달라고 함
var RELAY_USE_HOURS = 6;                // 오늘·앞날 자료는 이보다 오래되면 쓰지 않음
var RELAY_NEED_KEEP_MS = 2 * 24 * 60 * 60 * 1000; // 이보다 오래된 '필요한 날짜'는 버림
var RELAY_APPLY_FN = 'relayApply';


/* ---------- 웹 앱 입구 (노트북이 부름) ---------- */

function doPost(e) {
  var out;
  try {
    var body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    out = relayHandle_(body);
  } catch (err) {
    out = { ok: false, error: String(err.message || err).slice(0, 300) };
  }
  return ContentService.createTextOutput(JSON.stringify(out))
    .setMimeType(ContentService.MimeType.JSON);
}

function relayHandle_(body) {
  var props = PropertiesService.getScriptProperties();
  var token = props.getProperty(RELAY_PROP_TOKEN) || '';
  if (token.length < 16 || !relaySame_(String(body.token || ''), token)) {
    return { ok: false, error: '비밀번호가 맞지 않습니다.' };
  }
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var tz = tz_(ss);
  relaySaveState_({ seen: Date.now() });

  if (body.action === 'need') return { ok: true, dates: relayNeedDates_(tz, body.mode === 'main') };
  if (body.action === 'push') return relayPush_(ss, tz, String(body.date || ''), String(body.xml || ''));
  if (body.action === 'done') return relayDone_(ss, tz, body);
  return { ok: false, error: '모르는 요청: ' + body.action };
}

/** 길이가 같아도 앞에서 틀린 곳을 바로 알려 주지 않도록 끝까지 비교 */
function relaySame_(a, b) {
  if (a.length !== b.length) return false;
  var diff = 0;
  for (var i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** 노트북이 받아 올 날짜. main(정해진 시각)이면 오늘과 이번 주 지난 월·수·금도 넣습니다. */
function relayNeedDates_(tz, main) {
  var keys = Object.keys(relayNeedMap_());
  if (main) {
    var todayKey = dayKey_(new Date(), tz);
    relayThisWeekKeys_(tz).concat([todayKey]).forEach(function (k) {
      if (k <= todayKey && keys.indexOf(k) < 0) keys.push(k);
    });
  }
  return keys.sort().slice(-40);
}

function relayThisWeekKeys_(tz) {
  var now = new Date();
  var wd = Number(Utilities.formatDate(now, tz, 'u'));
  var p = dayKey_(now, tz).split('-');
  var monday = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]) - (wd - 1), 12);
  return mwf_(monday).map(function (d) { return dayKey_(d, tz); });
}

function relayPush_(ss, tz, key, xml) {
  if (!/^\d{4}-\d\d-\d\d$/.test(key)) return { ok: false, error: '날짜 모양이 아닙니다: ' + key };
  if (relayBlocked_(xml)) return { ok: false, error: '노트북에서도 aT가 막았습니다 (Block Page)' };
  var result = parseItems_(xml);
  if (result.note) return { ok: false, error: result.note.slice(0, 200) };
  relayStore_(ss, key, result.rows);
  var need = relayNeedMap_();
  if (need[key]) {
    delete need[key];
    relaySaveNeed_(need);
  }
  return { ok: true, date: key, rows: result.rows.length };
}

function relayDone_(ss, tz, body) {
  var sent = [].concat(body.sent || []).map(String);
  var failed = [].concat(body.failed || []).map(String);
  var error = String(body.error || '');
  var ok = !failed.length && !error;
  var msg = ok
    ? '정상 · ' + sent.length + '일치 보냄' + (sent.length ? ' (' + sent.join(', ') + ')' : '')
    : '실패: ' + (error ? error + ' ' : '') + failed.join(' / ') +
      (sent.length ? ' · 보낸 날짜 ' + sent.join(', ') : '');
  msg = msg.slice(0, 300);
  relaySaveState_({ at: Date.now(), ok: ok, msg: msg });
  var setting = requireSheet_(ss, '설정');
  setting.getRange(RELAY_ROW, 1).setValue('노트북 중계 마지막 보고');
  setting.getRange(RELAY_ROW, 2).setNumberFormat('yyyy-mm-dd hh:mm').setValue(new Date());
  setting.getRange(RELAY_ROW, 3).setValue(msg);

  if (sent.length) {
    piDeleteTriggers_(RELAY_APPLY_FN);
    ScriptApp.newTrigger(RELAY_APPLY_FN).timeBased().after(60 * 1000).create();
  }
  return { ok: true };
}

/** 노트북이 자료를 보낸 뒤 1분 뒤에 돕니다. 오늘·이번 주를 다시 받고, 주간 작업이 있으면 이어 하게 합니다. */
function relayApply() {
  piDeleteTriggers_(RELAY_APPLY_FN);
  var job = readJob_();
  try {
    updateTodayOnly();
  } catch (e) {
    Logger.log('중계 뒤 오늘 갱신 실패: ' + (e.message || e));
  }
  if (job) scheduleJob_(30); // 주간 작업은 따로 실행 (한 번의 실행이 6분을 넘지 않도록)
}


/* ---------- aT 받기 (fetchInto_ 가 부름) ---------- */

function relayEnabled_() {
  return (PropertiesService.getScriptProperties().getProperty(RELAY_PROP_TOKEN) || '').length >= 16;
}

function relayBlocked_(text) {
  return /Block Page|웹 방화벽|보안정책에 위배/.test(String(text).slice(0, 5000));
}

/**
 * dates 각각의 aT 원자료 행 목록을 돌려줍니다.
 * aT에서 직접 받고, 막히거나 실패하면 노트북이 보낸 자료를 씁니다.
 * 둘 다 없으면 노트북에 부탁해 두고 오류를 냅니다. (중계가 꺼져 있으면 예전처럼 바로 오류)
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

  var relayOn = relayEnabled_();
  var out = [];
  var want = [];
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
      if (!result.note) { out.push(result.rows); continue; }
      why = result.note;
    }
    if (!relayOn) throw new Error(label + ' ' + keys[i] + ': ' + why);

    var saved = relayRead_(keys[i], tz);
    if (saved) {
      out.push(saved.rows);
      if (saved.stale) want.push(keys[i]);
    } else {
      out.push(null);
      want.push(keys[i]);
      if (!firstError) firstError = keys[i] + ': ' + why;
    }
  }

  if (want.length) {
    // 주간 작업 중이면 남은 날짜를 한꺼번에 부탁해서, 노트북이 한 번에 다 받아 오게 합니다.
    var job = readJob_();
    if (job) {
      job.groups.slice(job.next).forEach(function (g) { want = want.concat(g.keys); });
    }
    relayAddNeed_(want);
  }
  if (firstError) {
    throw new Error(label + ' ' + firstError + ' · 노트북 중계 자료를 기다리는 중 (설정 26행)');
  }
  return out;
}

function relayAddNeed_(keys) {
  var need = relayNeedMap_();
  var now = Date.now();
  keys.forEach(function (k) { if (!need[k]) need[k] = now; });
  relaySaveNeed_(need);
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

function relayState_() {
  try { return JSON.parse(PropertiesService.getScriptProperties().getProperty(RELAY_PROP_STATE) || '{}'); }
  catch (e) { return {}; }
}

function relaySaveState_(patch) {
  var state = relayState_();
  Object.keys(patch).forEach(function (k) { state[k] = patch[k]; });
  PropertiesService.getScriptProperties().setProperty(RELAY_PROP_STATE, JSON.stringify(state));
}


/* ---------- '중계자료' 탭 ----------
 * 날짜 하나가 한 블록 (11칸). 1행: 날짜, 받은 시각(ms), 행 수. 2행부터 aT 원자료 10칸.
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
  var row = sheet.getRange(1, 1, 1, RELAY_BLOCKS * BLOCK_WIDTH).getValues()[0];
  var heads = [];
  for (var b = 0; b < RELAY_BLOCKS; b++) {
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

/**
 * 보관된 자료. 없거나 너무 오래됐으면 null.
 * stale 이 true 면 쓰되 노트북에 새로 받아 달라고 합니다.
 *  - 오늘·앞날: 20분 지나면 stale, 6시간 지나면 쓰지 않음 (그날 경매가 계속 들어오므로)
 *  - 지난 날인데 비어 있었음: 이틀 동안은 20분 지나면 stale (aT 자료가 늦게 오는 경우)
 *  - 지난 날이고 자료 있음: 그대로 씀
 */
function relayRead_(key, tz) {
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(RELAY_SHEET);
  if (!sheet) return null;
  var head = relayHeads_(sheet).filter(function (h) { return h.key === key; })[0];
  if (!head || !head.at) return null;
  var age = Date.now() - head.at;
  var todayKey = dayKey_(new Date(), tz);
  var stale = false;
  if (key >= todayKey) {
    if (age > RELAY_USE_HOURS * 3600000) return null;
    stale = age > RELAY_FRESH_MIN * 60000;
  } else if (!head.n) {
    var dayEnd = keyDate_(key).getTime() + 2 * 24 * 3600000;
    stale = head.at < dayEnd && age > RELAY_FRESH_MIN * 60000;
  }
  var rows = head.n ? sheet.getRange(2, head.b * BLOCK_WIDTH + 1, head.n, FIELD_COUNT).getValues() : [];
  return { rows: rows, stale: stale };
}
