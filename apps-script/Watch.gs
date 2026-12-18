/**
 * Watch.gs  (고장 알림)
 *
 * 1시간마다 watchHealth 가 아래 세 가지를 살피고, 문제가 있으면 메일을 보냅니다.
 *  1. 비교 자료 빠짐: 원자료의 기준주·지난주 블록 날짜가 설정 C8~C13 과 다름
 *     (이번 일처럼 제목은 11/23 주인데 내용은 11/16 주인 경우), 또는 지난 날인데 '집계 없음'
 *  2. 주간 작업 고장: 설정 23행이 '실패', '진행 중'이 1시간 넘게 이어짐,
 *     '보류'가 금요일 17시가 지나도 남아 있음
 *  4. aT 자료 늦음: 이번 주 월·수·금 본경매가 다음 날 12시가 지나도 '이번주원자료'에 비어 있음
 *     (2026-12-16 수요일 자료를 aT가 다음 날까지 주지 않았던 경우. 공휴일이면 무시)
 *  5. 노트북 중계: 노트북에 부탁한 날짜가 40분 넘게 안 채워짐, 노트북이 3시간 넘게 연락 없음
 *     (스크립트 속성 RELAY_TOKEN 이 있을 때만. Relay.gs 참고)
 *  3. 사이트 시세 파일 지연: 시트 시세 집계(25행)는 새로 됐는데
 *     사이트 snapshot.json 의 집계 시각이 2시간 넘게 따라오지 못함 (GitHub 예약 작업이 밀린 경우)
 *
 * 같은 문제는 6시간에 한 번만 다시 알립니다. 풀리면 '해결됨' 메일을 한 번 보냅니다.
 * 받는 사람: 스크립트 속성 ALERT_EMAIL. 없으면 이 스크립트를 실행하는 구글 계정.
 * 처음 한 번 watchTest 를 실행해서 메일이 오는지 확인하세요. (메일 보내기 권한 허용 필요)
 *
 * 선택: 스크립트 속성 GH_TOKEN 에 GitHub 토큰을 넣으면, 시세 파일이 20분 넘게 늦을 때
 * 메일 대신 먼저 '시세 파일 미리 만들기'를 직접 실행시키고, 4시간이 넘어도 안 되면 메일을 보냅니다.
 * 토큰은 이 저장소 하나, Actions 'Read and write' 권한만 준 fine-grained 토큰을 씁니다.
 * 넣은 뒤 watchDispatchTest 로 시험합니다. 토큰이 만료되거나 실행이 거절되면 'GitHub 토큰' 메일이 갑니다.
 * 스크립트 속성 GH_TOKEN_UNTIL 에 토큰 만료일(예: 2027-12-11)을 넣으면, 만료 7일 전부터
 * 하루 한 번 '토큰 만료 예정' 메일을 보냅니다. 새 토큰으로 바꾸고 이 날짜도 고치면 멈춥니다.
 */

var WATCH_SNAPSHOT_URL = 'https://best15993232-sudo.github.io/flower-sise/data/snapshot.json';
var WATCH_REPO = 'best15993232-sudo/flower-sise';
var WATCH_WORKFLOW = 'snapshot.yml';
var WATCH_LAG_MIN = 120;          // 시세 파일이 이만큼 늦으면 문제
var WATCH_LAG_TOKEN_MIN = 240;    // GH_TOKEN 이 있으면 직접 실행해 보고, 이만큼 늦을 때만 메일
var WATCH_DISPATCH_MIN = 20;      // GH_TOKEN 이 있으면 시세 파일이 이만큼 늦을 때 직접 실행
var WATCH_JOB_MIN = 60;           // 주간 작업 '진행 중'이 이만큼 넘으면 문제
var WATCH_RESUME_MIN = 15;        // 주간 작업이 이만큼 아무 진행이 없으면 이어 하기를 다시 걸어 줌
var WATCH_REPEAT_MS = 6 * 60 * 60 * 1000;
var WATCH_EXPIRE_DAYS = 7;        // 토큰 만료 며칠 전부터 알릴지
var WATCH_LATE_HOUR = 12;         // 본경매 다음 날 이 시각(서울)까지 aT 자료가 없으면 알림
var WATCH_REPEAT_CODE_MS = { tokenExpire: 24 * 60 * 60 * 1000, late: 24 * 60 * 60 * 1000 }; // 하루 한 번만
var WATCH_RELAY_NEED_MIN = 40;    // 노트북에 부탁한 날짜가 이만큼 안 채워지면 알림
var WATCH_RELAY_SEEN_MIN = 180;   // 노트북이 이만큼 연락이 없으면 알림 (10분마다 묻는 것이 정상)
var WATCH_PROP = 'WATCH_STATE';

function watchHealth() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var tz = tz_(ss);
  var problems = {};
  [watchRaw_, watchLate_, watchJob_, watchSnapshot_, watchTokenDate_, watchRelay_].forEach(function (check) {
    try {
      check(ss, tz, problems);
    } catch (e) {
      problems['check_' + check.name] = '검사 중 오류 (' + check.name + '): ' + String(e.message || e).slice(0, 200);
    }
  });
  watchNotify_(problems, tz);
  Logger.log(Object.keys(problems).length ? JSON.stringify(problems) : '이상 없음');
  return problems;
}

/** 메일이 잘 오는지 확인용. 한 번 실행해 보세요. */
function watchTest() {
  var to = watchTo_();
  MailApp.sendEmail(to, '[꽃시세] 알림 시험 메일',
    '꽃시세 고장 알림이 이 주소로 옵니다.\n\n지금 검사 결과:\n' +
    watchText_(watchHealthDry_()) + '\n');
  return to + ' 로 시험 메일을 보냈습니다.';
}

/** 메일 없이 검사만 (watchTest 용) */
function watchHealthDry_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var tz = tz_(ss);
  var problems = {};
  [watchRaw_, watchLate_, watchJob_, watchSnapshot_, watchTokenDate_, watchRelay_].forEach(function (check) {
    try { check(ss, tz, problems, true); }
    catch (e) { problems['check_' + check.name] = '검사 중 오류: ' + String(e.message || e).slice(0, 200); }
  });
  return problems;
}


/* ---------- 1. 비교 자료 ---------- */

function watchRaw_(ss, tz, problems) {
  var now = new Date();
  var wd = Number(Utilities.formatDate(now, tz, 'u'));
  var hour = Number(Utilities.formatDate(now, tz, 'H'));
  if (wd === 1 && hour < 7) return; // 월요일 5시 다시 받기를 기다림
  if (readJob_()) return;           // 받는 중에는 2번 검사가 맡음

  var todayKey = dayKey_(now, tz);
  var want = requireSheet_(ss, '설정').getRange('C8:C13').getValues();
  var raw = requireSheet_(ss, '원자료');
  var names = ['기준주 월', '기준주 수', '기준주 금', '지난주 월', '지난주 수', '지난주 금'];
  var bad = [];
  for (var b = 0; b < 6; b++) {
    if (!(want[b][0] instanceof Date)) { bad.push(names[b] + ': 설정 날짜가 비었음'); continue; }
    var expect = dayKey_(want[b][0], tz);
    var got = raw.getRange(2, b * BLOCK_WIDTH + 1).getValue();
    var gotKey = got instanceof Date ? dayKey_(got, tz) : String(got).slice(0, 10);
    if (gotKey === expect || got === '경매 없음') continue;
    if (got === '집계 없음' && expect >= todayKey) continue;
    bad.push(names[b] + ' ' + expect + ': 원자료에 ' + (got === '' ? '빈칸' : gotKey) + ' 이(가) 들어 있음');
  }
  if (bad.length) {
    problems.raw = '원자료가 설정 날짜와 맞지 않아 지난주 비교값이 빠집니다.\n  - ' + bad.join('\n  - ') +
      '\n  → 시트 메뉴 경매 데이터 > 원자료 갱신 을 실행하고 설정 23행이 완료가 되는지 보세요.';
  }
}

/** 이번 주 월·수·금 본경매가 다음 날 12시가 지나도 비어 있으면 알림 (aT 자료 늦음) */
function watchLate_(ss, tz, problems) {
  var sheet = ss.getSheetByName(THIS_WEEK_SHEET);
  if (!sheet) return;
  var now = Date.now();
  var head = sheet.getRange(1, 1, 2, 3 * BLOCK_WIDTH).getValues();
  var names = ['월', '수', '금'];
  var late = [];
  for (var b = 0; b < 3; b++) {
    var d = head[0][b * BLOCK_WIDTH];
    if (!(d instanceof Date)) continue;
    var key = dayKey_(d, tz);
    var due = watchParse_(key + ' 00:00').getTime() + (24 + WATCH_LATE_HOUR) * 3600000;
    if (now < due) continue;
    var got = head[1][b * BLOCK_WIDTH];
    if (got instanceof Date || /^\d{4}-\d\d-\d\d/.test(String(got))) continue; // 자료 있음
    late.push(key + '(' + names[b] + '): ' + (got === '' ? '빈칸' : got));
  }
  if (late.length) {
    problems.late = 'aT가 이번 주 본경매 자료를 다음 날까지 주지 않았습니다. 사이트 최신 날짜가 그 전날에 머뭅니다.\n  - ' +
      late.join('\n  - ') +
      '\n  공휴일이라 경매가 없던 날이면 무시하세요. 시트는 하루 4번 다시 받으므로 aT에 올라오면 저절로 채워집니다.' +
      '\n  → 다른 시세 사이트나 aT 화훼유통정보에 그날 값이 있는데도 계속 비면, 메뉴 경매 데이터 > 이번 주 경매 갱신 을 실행해 보세요.';
  }
}


/* ---------- 2. 주간 작업 ---------- */

function watchJob_(ss, tz, problems, dry) {
  var status = String(requireSheet_(ss, '설정').getRange('B23').getValue() || '');
  var job = readJob_();
  var now = new Date();

  if (job) {
    // 6분 제한 등으로 실행이 끊기면 이어 하기 예약이 사라질 수 있어 다시 걸어 줍니다.
    var idle = (Date.now() - (job.updatedAt || job.startedAt)) / 60000;
    var waiting = ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === JOB_FN; });
    if (!dry && !waiting && idle > WATCH_RESUME_MIN) scheduleJob_(60);
    var mins = Math.round((Date.now() - job.startedAt) / 60000);
    if (mins > WATCH_JOB_MIN) {
      problems.job = JOB_NAMES[job.kind] + ' 작업이 ' + mins + '분째 끝나지 않았습니다. (설정 23행: ' + status + ')' +
        '\n  → Apps Script 실행 기록에서 jobContinue 오류를 확인하세요.';
    }
    return;
  }
  if (status.indexOf('실패') === 0) {
    problems.job = '주간 작업이 실패했습니다. (설정 23행: ' + status + ')' +
      '\n  → 원인을 고친 뒤 금요일이면 fridayPublishWeek, 아니면 메뉴의 원자료 갱신을 실행하세요.';
  } else if (status.indexOf('진행 중') === 0) {
    problems.job = '설정 23행은 진행 중인데 남은 작업 기록이 없습니다. 중간에 끊긴 것 같습니다. (' + status + ')' +
      '\n  → 메뉴의 원자료 갱신을 다시 실행하세요.';
  } else if (status.indexOf('보류') === 0) {
    var wd = Number(Utilities.formatDate(now, tz, 'u'));
    var hour = Number(Utilities.formatDate(now, tz, 'H'));
    if ((wd === 5 && hour >= 17) || wd >= 6) {
      problems.job = '금요일 확정이 보류된 채 끝났습니다. 월요일 5시에 지난주 자료로 다시 받습니다. (' + status + ')' +
        '\n  → 급하면 aT 자료가 다 올라왔는지 본 뒤 메뉴의 원자료 갱신을 실행하세요.';
    }
  }
}


/* ---------- 3. 사이트 시세 파일 ---------- */

function watchSnapshot_(ss, tz, problems, dry) {
  var sheetBuilt = requireSheet_(ss, '설정').getRange('B25').getValue();
  var sheetKey = sheetBuilt instanceof Date
    ? Utilities.formatDate(sheetBuilt, tz, 'yyyy-MM-dd HH:mm')
    : String(sheetBuilt).slice(0, 16);
  if (!/^\d{4}-\d\d-\d\d \d\d:\d\d$/.test(sheetKey)) return;

  var res = UrlFetchApp.fetch(WATCH_SNAPSHOT_URL + '?t=' + Date.now(), { muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) {
    problems.snapshot = '사이트 시세 파일을 읽지 못했습니다 (응답 ' + res.getResponseCode() + ').';
    return;
  }
  var snap = JSON.parse(res.getContentText());
  var siteKey = String((((snap || {}).index || {}).meta || {}).builtAt || '').slice(0, 16);
  if (siteKey >= sheetKey) return; // 시트 집계를 이미 따라옴

  var sinceMin = Math.round((Date.now() - watchParse_(sheetKey).getTime()) / 60000);
  var token = PropertiesService.getScriptProperties().getProperty('GH_TOKEN');
  if (token && sinceMin > WATCH_DISPATCH_MIN && !dry) {
    var code = watchDispatch_(token);
    if (code !== 204) {
      problems.token = 'GitHub 토큰(GH_TOKEN)으로 시세 파일 작업을 실행하지 못했습니다 (응답 ' + code + ').' +
        '\n  401 이면 토큰이 만료됐거나 잘못 넣은 것, 403·404 면 권한(Actions 읽기·쓰기)이나 저장소 선택을 확인하세요.' +
        '\n  → 새 토큰을 만들어 스크립트 속성 GH_TOKEN 값을 바꾼 뒤 watchDispatchTest 를 실행해 보세요.';
    }
  }
  if (sinceMin <= (token ? WATCH_LAG_TOKEN_MIN : WATCH_LAG_MIN)) return;

  problems.snapshot = '사이트 시세 파일이 ' + sinceMin + '분째 시트를 따라오지 못했습니다.' +
    '\n  시트 집계 ' + sheetKey + ' / 사이트 ' + (siteKey || '알 수 없음') +
    '\n  → GitHub 저장소 Actions 탭에서 "시세 파일 미리 만들기"를 Run workflow 로 직접 실행하세요.';
}

/** GitHub 토큰 만료일이 다가오면 알림 (스크립트 속성 GH_TOKEN_UNTIL) */
function watchTokenDate_(ss, tz, problems) {
  var props = PropertiesService.getScriptProperties();
  var until = String(props.getProperty('GH_TOKEN_UNTIL') || '').trim();
  if (!props.getProperty('GH_TOKEN') || !until) return;
  if (!/^\d{4}-\d\d-\d\d$/.test(until)) {
    problems.tokenExpire = '스크립트 속성 GH_TOKEN_UNTIL 값이 날짜 모양이 아닙니다: ' + until + ' (예: 2027-12-11)';
    return;
  }
  var today = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd');
  var days = Math.round((watchParse_(until + ' 00:00') - watchParse_(today + ' 00:00')) / 86400000);
  if (days > WATCH_EXPIRE_DAYS) return;
  problems.tokenExpire = (days > 0 ? 'GitHub 토큰(GH_TOKEN)이 ' + days + '일 뒤(' + until + ') 만료됩니다.'
      : 'GitHub 토큰(GH_TOKEN)이 ' + until + ' 에 만료됐습니다.') +
    '\n  → GitHub Settings > Developer settings > Fine-grained tokens 에서 토큰을 Regenerate 하거나 새로 만들고' +
    '\n    (flower-sise 하나, Actions 읽기·쓰기), 스크립트 속성 GH_TOKEN 값과 GH_TOKEN_UNTIL 날짜를 바꾼 뒤' +
    '\n    watchDispatchTest 를 실행하세요.';
}

/** 'yyyy-MM-dd HH:mm' (서울 시간) → Date */
function watchParse_(key) {
  var m = key.match(/^(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d)/);
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4] - 9, +m[5]));
}

/** GitHub '시세 파일 미리 만들기'를 직접 실행 (GH_TOKEN 이 있을 때만) */
function watchDispatch_(token) {
  var res = UrlFetchApp.fetch('https://api.github.com/repos/' + WATCH_REPO + '/actions/workflows/' +
    WATCH_WORKFLOW + '/dispatches', {
    method: 'post',
    contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json' },
    payload: JSON.stringify({ ref: 'main' }),
    muteHttpExceptions: true
  });
  Logger.log('시세 파일 작업 직접 실행: 응답 ' + res.getResponseCode() + ' (204 면 성공)');
  return res.getResponseCode();
}

/** GH_TOKEN 시험용. 실행하면 '시세 파일 미리 만들기'를 한 번 돌립니다. 204 면 성공. */
function watchDispatchTest() {
  var token = PropertiesService.getScriptProperties().getProperty('GH_TOKEN');
  if (!token) return '스크립트 속성 GH_TOKEN 이 없습니다.';
  var code = watchDispatch_(token);
  var msg = code === 204
    ? '성공 (204). GitHub Actions 탭에 "시세 파일 미리 만들기"가 workflow_dispatch 로 하나 생겼을 거예요.'
    : '실패 (응답 ' + code + '). 401: 토큰 만료·오타, 403·404: Actions 권한이나 저장소 선택을 확인하세요.';
  Logger.log(msg);
  return msg;
}


/* ---------- 5. 노트북 중계 ---------- */

function watchRelay_(ss, tz, problems) {
  if (!relayEnabled_()) return;
  var now = Date.now();
  var state = relayState_();
  var need = relayNeedMap_();
  var late = Object.keys(need).filter(function (k) { return now - need[k] > WATCH_RELAY_NEED_MIN * 60000; });
  var seen = state.seen ? Utilities.formatDate(new Date(state.seen), tz, 'MM-dd HH:mm') : '없음';
  var last = '\n  노트북 마지막 연락: ' + seen + '\n  마지막 결과 (설정 26행): ' + (state.msg || '없음');
  var fix = '\n노트북이 켜져 있고 인터넷이 되는지, 작업 스케줄러의 FlowerRelay 작업이 돌고 있는지 확인하세요.';
  if (!state.seen || now - state.seen > WATCH_RELAY_SEEN_MIN * 60000) {
    problems.relay = '노트북이 ' + Math.round(WATCH_RELAY_SEEN_MIN / 60) + '시간 넘게 시트에 연락하지 않았습니다.' +
      (late.length ? ' 못 받은 aT 날짜: ' + late.sort().join(', ') : '') + last + fix;
  } else if (late.length) {
    problems.relay = 'aT가 시트를 막아서 노트북에 부탁한 날짜를 ' + WATCH_RELAY_NEED_MIN + '분 넘게 못 받았습니다: ' +
      late.sort().join(', ') + last + fix;
  }
}


/* ---------- 메일 ---------- */

function watchNotify_(problems, tz) {
  var props = PropertiesService.getScriptProperties();
  var state = {};
  try { state = JSON.parse(props.getProperty(WATCH_PROP) || '{}'); } catch (e) { state = {}; }
  var now = Date.now();
  var send = {};
  var fixed = [];

  Object.keys(problems).forEach(function (code) {
    var s = state[code];
    if (!s || now - s.sent > (WATCH_REPEAT_CODE_MS[code] || WATCH_REPEAT_MS)) {
      send[code] = problems[code];
      state[code] = { since: s ? s.since : now, sent: now };
    }
  });
  Object.keys(state).forEach(function (code) {
    if (!problems[code]) { fixed.push(code); delete state[code]; }
  });

  var to = watchTo_();
  if (Object.keys(send).length) {
    MailApp.sendEmail(to, '[꽃시세] 확인 필요: ' + Object.keys(send).map(watchLabel_).join(', '),
      watchText_(send) + '\n\n확인 시각: ' + Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd HH:mm') +
      '\n같은 문제는 6시간마다(토큰 만료 예정은 하루 한 번) 다시 알립니다. 풀리면 해결됨 메일이 갑니다.');
  }
  if (fixed.length) {
    MailApp.sendEmail(to, '[꽃시세] 해결됨: ' + fixed.map(watchLabel_).join(', '),
      fixed.map(watchLabel_).join(', ') + ' 문제가 더는 보이지 않습니다.\n확인 시각: ' +
      Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd HH:mm'));
  }
  props.setProperty(WATCH_PROP, JSON.stringify(state));
}

function watchTo_() {
  return PropertiesService.getScriptProperties().getProperty('ALERT_EMAIL') ||
    Session.getEffectiveUser().getEmail();
}

function watchLabel_(code) {
  return { raw: '비교 자료 빠짐', job: '주간 작업', snapshot: '사이트 시세 파일 지연',
    token: 'GitHub 토큰', late: 'aT 자료 늦음', tokenExpire: 'GitHub 토큰 만료 예정',
    relay: '노트북 중계' }[code] || code;
}

function watchText_(problems) {
  var codes = Object.keys(problems);
  if (!codes.length) return '이상 없음';
  return codes.map(function (c) { return '■ ' + watchLabel_(c) + '\n' + problems[c]; }).join('\n\n');
}
