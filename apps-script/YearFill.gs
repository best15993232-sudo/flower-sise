/**
 * YearFill.gs  (한 번만 쓰는 작년 자료 채우기)
 *
 * 2025-10-13 ~ 2025-11-20 월·수·금 경매를 품목 합계로 '작년채우기' 탭에 적습니다.
 * 저장소 data/history 기록이 2025-11-21 부터라, 그래프의 '작년 같은 때' 선 앞쪽이 비어 있어서 채웁니다.
 * 칸은 '연간집계_원자료' 와 같습니다: 경매일, 품목, 거래량(속), 거래금액(원), 품종 수.
 * 다른 탭은 건드리지 않습니다.
 *
 * 6분 제한에 걸리지 않게 한 번 실행에 경매일 하루만 받고, 1분 뒤 스스로 이어서 합니다.
 * 한 번 실행이 4분을 넘기면 적지 않고 다음 차례에 그날을 다시 받습니다.
 * 같은 날을 3번 연속 실패하면 멈춥니다. 실행 기록(로그)에 이유가 남습니다.
 *
 * 실행 순서
 *  1) yearFillCheck : 이미 있는 2025-11-21 을 다시 받아 '연간집계_원자료' 와 같은지 확인 (같은 방식으로 세는지 점검)
 *  2) yearFillStart : 처음부터 시작. 그다음은 1분마다 혼자 이어서 함 (20분 안팎)
 *  - yearFillStatus : 어디까지 했는지 로그로 보기
 *  - yearFillStop   : 멈추기 (적어 둔 날은 그대로, 다시 yearFillStep 실행하면 이어서 함)
 * 다 끝나면 이 파일은 지워도 됩니다. 웹 앱 배포(새 버전)는 필요 없습니다.
 */

var YF_FROM = '2025-10-13';
var YF_TO = '2025-11-20';
var YF_SHEET = '작년채우기';
var YF_NEXT = 'YEAR_FILL_NEXT';   // 다음에 받을 날 (스크립트 속성)
var YF_FAIL = 'YEAR_FILL_FAIL';   // 같은 날 연속 실패 횟수
var YF_HEAD = ['경매일', '품목', '거래량(속)', '거래금액(원)', '품종 수'];
var YF_MIN_ITEMS = 50;            // 품목이 이보다 적으면 이상한 자료로 보고 적지 않음
var YF_BUDGET_MS = 4 * 60 * 1000;

function yearFillCheck() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var day = '2025-11-21';
  var got = yfFetchDay_(day, tz_(ss));
  var ref = {};
  requireSheet_(ss, '연간집계_원자료').getDataRange().getDisplayValues().forEach(function (r) {
    if (r[0] === day) ref[r[1]] = [Number(r[2]), Number(r[3])];
  });
  var bad = [], n = 0;
  got.forEach(function (r) {
    n++;
    var x = ref[r[1]];
    if (!x || x[0] !== r[2] || x[1] !== r[3]) bad.push(r[1] + ' 받은 값 ' + r[2] + '속 ' + r[3] + '원 / 시트 ' + (x ? x[0] + '속 ' + x[1] + '원' : '없음'));
  });
  var refN = Object.keys(ref).length;
  if (!bad.length && n === refN) Logger.log('맞음: ' + day + ' 품목 ' + n + '개가 연간집계_원자료와 모두 같아요. yearFillStart 를 실행하세요.');
  else Logger.log('다름 (받은 품목 ' + n + '개, 시트 ' + refN + '개). 아래를 Claude에게 보내 주세요.\n' + bad.slice(0, 20).join('\n'));
}

function yearFillStart() {
  var props = PropertiesService.getScriptProperties();
  props.setProperty(YF_NEXT, YF_FROM);
  props.deleteProperty(YF_FAIL);
  yfSheet_();
  yearFillStep();
}

function yearFillStep() {
  var t0 = Date.now();
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) { Logger.log('다른 작업이 돌고 있어 1분 뒤 다시'); yfSchedule_(); return; }
  var props = PropertiesService.getScriptProperties();
  try {
    var next = props.getProperty(YF_NEXT);
    if (!next) { yfClearTriggers_(); Logger.log('할 일이 없어요 (yearFillStart 로 시작)'); return; }
    var day = yfAuctionDayFrom_(next);
    if (day > YF_TO) { props.deleteProperty(YF_NEXT); yfClearTriggers_(); Logger.log('작년 채우기 끝. 작년채우기 탭에 ' + yfDays_(yfSheet_()).length + '일'); return; }

    var sh = yfSheet_();
    if (yfDays_(sh).indexOf(day) >= 0) {
      Logger.log(day + ' 이미 있어서 건너뜀');
    } else {
      var rows = yfFetchDay_(day, tz_(SpreadsheetApp.getActiveSpreadsheet()));
      if (Date.now() - t0 > YF_BUDGET_MS) { Logger.log(day + ': 4분을 넘겨 적지 않고 다음 차례에 다시 받아요'); yfSchedule_(); return; }
      if (rows.length < YF_MIN_ITEMS) {
        Logger.log(day + ': 품목 ' + rows.length + '개라 적지 않음 (경매 없는 날일 수 있어요)');
      } else {
        var r0 = sh.getLastRow() + 1;
        sh.getRange(r0, 1, rows.length, 1).setNumberFormat('@');
        sh.getRange(r0, 1, rows.length, YF_HEAD.length).setValues(rows);
        SpreadsheetApp.flush();
        Logger.log(day + ': 품목 ' + rows.length + '개 적음');
      }
    }
    props.setProperty(YF_NEXT, yfAddDays_(day, 1));
    props.deleteProperty(YF_FAIL);
    yfSchedule_();
  } catch (e) {
    var fail = Number(props.getProperty(YF_FAIL) || 0) + 1;
    props.setProperty(YF_FAIL, String(fail));
    if (fail >= 3) { yfClearTriggers_(); Logger.log('같은 날 3번 실패해서 멈춤: ' + e + ' (yearFillStep 을 다시 실행하면 이어서 해요)'); }
    else { Logger.log('실패 ' + fail + '번째, 1분 뒤 다시: ' + e); yfSchedule_(); }
  } finally {
    lock.releaseLock();
  }
}

function yearFillStatus() {
  var props = PropertiesService.getScriptProperties();
  var days = yfDays_(yfSheet_());
  var trig = ScriptApp.getProjectTriggers().filter(function (t) { return t.getHandlerFunction() === 'yearFillStep'; }).length;
  Logger.log('적은 날 ' + days.length + '일 (' + (days[0] || '-') + ' ~ ' + (days[days.length - 1] || '-') + '), 다음 받을 날 ' +
    (props.getProperty(YF_NEXT) || '없음(끝)') + ', 예약 ' + (trig ? '있음' : '없음'));
}

function yearFillStop() {
  yfClearTriggers_();
  Logger.log('멈췄어요. 이어서 하려면 yearFillStep 실행');
}

/* ---------- 보조 ---------- */

/** 그날 경매를 받아 품목 합계 [경매일, 품목, 거래량, 거래금액, 품종 수] 로 돌려줌. 칸: 0 경매일, 2 품목, 3 품종, 8 거래금액, 9 거래량 */
function yfFetchDay_(day, tz) {
  var resp = UrlFetchApp.fetch(atUrl_(yfDate_(day), tz), { muteHttpExceptions: true, followRedirects: true });
  if (resp.getResponseCode() !== 200) throw new Error(day + ': 응답 코드 ' + resp.getResponseCode());
  var res = parseItems_(resp.getContentText());
  if (res.note) throw new Error(day + ': ' + res.note);
  var sum = {}, order = [];
  res.rows.forEach(function (r) {
    if (String(r[0]).slice(0, 10) !== day) return;          // 다른 날 자료가 섞여 오면 버림
    var name = String(r[2]).trim(), q = Number(r[9]) || 0, a = Number(r[8]) || 0;
    if (!name || q <= 0) return;
    if (!sum[name]) { sum[name] = { q: 0, a: 0, v: {} }; order.push(name); }
    sum[name].q += q; sum[name].a += a; sum[name].v[String(r[3]).trim()] = 1;
  });
  order.sort();
  return order.map(function (n) { return [day, n, sum[n].q, sum[n].a, Object.keys(sum[n].v).length]; });
}

function yfSheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(YF_SHEET);
  if (!sh) {
    sh = ss.insertSheet(YF_SHEET);
    sh.getRange(1, 1, 1, YF_HEAD.length).setValues([YF_HEAD]);
    sh.setFrozenRows(1);
  }
  return sh;
}

function yfDays_(sh) {
  var n = sh.getLastRow();
  if (n < 2) return [];
  var seen = {};
  sh.getRange(2, 1, n - 1, 1).getDisplayValues().forEach(function (r) { if (r[0]) seen[r[0]] = 1; });
  return Object.keys(seen).sort();
}

/** day 부터 처음 오는 월·수·금 */
function yfAuctionDayFrom_(day) {
  for (var i = 0; i < 7; i++) {
    var d = yfAddDays_(day, i), w = yfDate_(d).getDay();
    if (w === 1 || w === 3 || w === 5) return d;
  }
  return day;
}

function yfDate_(day) {
  var p = day.split('-');
  return new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]), 12);
}

function yfAddDays_(day, n) {
  var d = yfDate_(day);
  d.setDate(d.getDate() + n);
  return Utilities.formatDate(d, Session.getScriptTimeZone(), 'yyyy-MM-dd');
}

function yfSchedule_() {
  yfClearTriggers_();
  ScriptApp.newTrigger('yearFillStep').timeBased().after(60 * 1000).create();
}

function yfClearTriggers_() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'yearFillStep') ScriptApp.deleteTrigger(t);
  });
}
