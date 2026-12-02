/**
 * Setup.gs  (처음 설치 + 자동 실행)
 *
 * 새 스프레드시트에서 setupAll 을 한 번 실행하면 아래를 차례로 합니다.
 *  1. 탭 만들기: 설정(날짜 수식 포함), 원자료, 추이원자료, 이번주원자료
 *  2. 원자료 10블록 받기
 *  3. 추이원자료 24블록 받기 (8블록씩 세 번)
 *  4. 이번주원자료 받기
 *  5. 시세 집계 만들기
 *  6. 자동 실행 걸기
 * 한 번에 다 못 하면 1분 뒤 자동으로 이어서 합니다. 보통 5~10분이면 끝납니다.
 * 진행 상황은 설정 탭 27행에 적힙니다.
 * 중간에 오류가 나면 원인을 고친 뒤 setupAll 을 다시 실행하면 멈춘 단계부터 이어 갑니다.
 * 처음부터 다시 하려면 resetSetup 을 실행한 뒤 setupAll 을 실행하세요.
 *
 * 그 전에 꼭: 프로젝트 설정 > 스크립트 속성에 AT_API_KEY (aT 서비스키) 를 넣어 두세요.
 */

var SETUP_PROP = 'SETUP_STAGE';
var SETUP_LIMIT_MS = 2 * 60 * 1000;
var SETUP_ROW = 27;

function setupStages_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  return [
    ['탭 만들기', function () { atKey_(); setupSheets_(ss); }],
    ['원자료 받기', function () { updateWeekRaw(); }],
    ['추이원자료 1/3', function () { resetTrendRebuild(); rebuildTrendStep(); }],
    ['추이원자료 2/3', function () { rebuildTrendStep(); }],
    ['추이원자료 3/3', function () { rebuildTrendStep(); }],
    ['이번 주 원자료', function () { withLock_(function () { thisWeekInto_(ss, tz_(ss)); }); }],
    ['시세 집계', function () { refreshPriceIndex(); }],
    ['자동 실행 걸기', function () { installAllTriggers(); }]
  ];
}

function setupAll() {
  var t0 = Date.now();
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var props = PropertiesService.getScriptProperties();
  piDeleteTriggers_('setupAll');
  var stages = setupStages_();
  var stage = Number(props.getProperty(SETUP_PROP) || 0);

  while (stage < stages.length && Date.now() - t0 < SETUP_LIMIT_MS) {
    var name = stages[stage][0];
    try {
      stages[stage][1]();
    } catch (e) {
      setupNote_(ss, '멈춤: ' + name + ' 단계 오류 · ' + String(e.message || e).slice(0, 150));
      setupToast_(ss, name + ' 단계에서 멈췄어요. 설정 탭 27행을 보세요.');
      throw e;
    }
    stage++;
    props.setProperty(SETUP_PROP, String(stage));
    setupNote_(ss, '진행 중: ' + stage + ' / ' + stages.length + ' (' + name + ' 끝)');
  }

  if (stage < stages.length) {
    ScriptApp.newTrigger('setupAll').timeBased().after(60 * 1000).create();
    setupToast_(ss, stage + ' / ' + stages.length + ' 단계 끝. 1분 뒤 자동으로 이어서 합니다.');
    return;
  }
  props.deleteProperty(SETUP_PROP);
  setupNote_(ss, '설치 완료 · ' + Utilities.formatDate(new Date(), tz_(ss), 'yyyy-MM-dd HH:mm'));
  setupToast_(ss, '설치가 끝났어요. 이제 웹 앱으로 배포하면 됩니다.');
}

function resetSetup() {
  PropertiesService.getScriptProperties().deleteProperty(SETUP_PROP);
  piDeleteTriggers_('setupAll');
}

function setupNote_(ss, text) {
  try {
    var sh = ss.getSheetByName('설정');
    if (!sh) return;
    sh.getRange(SETUP_ROW, 1).setValue('처음 설치');
    sh.getRange(SETUP_ROW, 2).setValue(text);
    SpreadsheetApp.flush();
  } catch (ignore) {}
}

function setupToast_(ss, text) {
  try { ss.toast(text, '처음 설치', 10); } catch (ignore) {}
  Logger.log(text);
}

/** 탭과 수식을 만듭니다. 이미 있는 탭은 지우지 않고 필요한 칸만 다시 적습니다. */
function setupSheets_(ss) {
  ss.setSpreadsheetTimeZone('Asia/Seoul');

  // 설정
  var st = ss.getSheetByName('설정') || ss.insertSheet('설정', 0);
  st.getRange('A1').setValue('aT 서비스키는 스크립트 속성 AT_API_KEY 에 넣습니다 (여기에 적지 마세요).');
  st.getRange('A5').setValue('주간 비교 기준일 (금요일 확정 반영)');
  st.getRange('B5').setFormula('=IF(AND(ISNUMBER($B$22),INT($B$22)>=TODAY()-WEEKDAY(TODAY(),2)+1),$B$22,TODAY()-7)');
  st.getRange('A7:C7').setValues([['구간', '요일', '경매일']]);
  var rows = [
    ['이번 주', '월', '=$B$5-WEEKDAY($B$5,2)+1'],
    ['이번 주', '수', '=C8+2'],
    ['이번 주', '금', '=C8+4'],
    ['지난주(비교)', '월', '=C8-7'],
    ['지난주(비교)', '수', '=C9-7'],
    ['지난주(비교)', '금', '=C10-7'],
    ['전년 동기', '월', '=C8-364'],
    ['전년 동기', '수', '=C9-364'],
    ['전년 동기', '금', '=C10-364'],
    ['오늘', '=TEXT(C17,"ddd")', '=TODAY()']
  ];
  st.getRange('A8:A17').setValues(rows.map(function (r) { return [r[0]]; }));
  st.getRange('B8:B16').setValues(rows.slice(0, 9).map(function (r) { return [r[1]]; }));
  st.getRange('B17').setFormula(rows[9][1]);
  st.getRange('C8:C17').setFormulas(rows.map(function (r) { return [r[2]]; }));
  st.getRange('B5').setNumberFormat('yyyy-mm-dd');
  st.getRange('C8:C17').setNumberFormat('yyyy-mm-dd');
  st.getRange('A22:A23').setValues([['이번 주 확정 처리일'], ['주간 전환 상태']]);
  st.setColumnWidth(1, 220);
  st.setColumnWidth(2, 140);

  // 원자료: 1행은 블록 이름표 (설정 A8:C17 을 보여 줌)
  var raw = setupTab_(ss, '원자료', WEEK_BLOCKS);
  for (var b = 0; b < WEEK_BLOCKS; b++) {
    var r = 8 + b;
    raw.getRange(1, b * BLOCK_WIDTH + 1).setFormula(
      "=\"\"&'설정'!A" + r + "&\" \"&'설정'!B" + r + "&\" \"&TEXT('설정'!C" + r + ",\"m/d\")");
  }

  // 추이원자료: 1행은 각 블록의 경매일 (설정 C8 주를 끝으로 하는 8주 월·수·금)
  var tr = setupTab_(ss, '추이원자료', TREND_BLOCKS);
  for (var t = 0; t < TREND_BLOCKS; t++) {
    var back = 7 * (7 - Math.floor(t / 3));
    var plus = 2 * (t % 3);
    tr.getRange(1, t * BLOCK_WIDTH + 1)
      .setFormula("='설정'!$C$8-" + back + '+' + plus)
      .setNumberFormat('yyyy-mm-dd');
  }

  // 이번주원자료: 1행 날짜는 스크립트가 채움
  setupTab_(ss, THIS_WEEK_SHEET, 3);

  // 새 시트에 처음 있던 빈 탭 정리
  ['시트1', 'Sheet1'].forEach(function (n) {
    var sh = ss.getSheetByName(n);
    if (sh && ss.getSheets().length > 1 && sh.getLastRow() === 0) ss.deleteSheet(sh);
  });
  SpreadsheetApp.flush();
}

function setupTab_(ss, name, blocks) {
  var sh = ss.getSheetByName(name) || ss.insertSheet(name);
  ensureColumns_(sh, blocks * BLOCK_WIDTH);
  sh.setFrozenRows(1);
  return sh;
}


/* ---------- 자동 실행 ---------- */

/**
 * installAllTriggers 를 실행하면 아래 자동 실행을 새로 겁니다. (처음 설치 마지막 단계에서 자동 실행)
 * 같은 함수의 기존 트리거는 지우고 다시 걸어서 여러 번 실행해도 겹치지 않습니다.
 *
 *  updateTodayOnly    매일 8시, 11시, 14시, 18시   오늘 경매 + 이번 주 경매 (시세 집계는 1분 뒤 따로)
 *  weeklyUpdate       월요일 5시                  원자료·추이 다시 받기 (금요일 확정이 실패했을 때 안전장치)
 *  fridayPublishWeek  금요일 12시, 16시           주간 확정
 *  watchHealth        1시간마다                   고장 알림 메일 (Watch.gs)
 * 주간 작업을 나눠 받을 때 쓰는 jobContinue 는 필요할 때만 1분 뒤 한 번씩 저절로 걸립니다.
 *
 * 시간은 프로젝트 설정의 시간대 기준입니다. 프로젝트 설정에서 시간대를 (GMT+09:00) 서울로 맞춰 두세요.
 */
function triggerPlan_() {
  return [
    { fn: 'updateTodayOnly', daily: [8, 11, 14, 18] },
    { fn: 'weeklyUpdate', weekly: [[ScriptApp.WeekDay.MONDAY, 5]] },
    { fn: 'fridayPublishWeek', weekly: [[ScriptApp.WeekDay.FRIDAY, 12], [ScriptApp.WeekDay.FRIDAY, 16]] },
    { fn: 'watchHealth', hourly: 1 }
  ];
}

function installAllTriggers() {
  var plan = triggerPlan_();
  var names = plan.map(function (p) { return p.fn; });
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (names.indexOf(t.getHandlerFunction()) !== -1) ScriptApp.deleteTrigger(t);
  });
  var made = [];
  plan.forEach(function (p) {
    (p.daily || []).forEach(function (h) {
      ScriptApp.newTrigger(p.fn).timeBased().everyDays(1).atHour(h).nearMinute(5).create();
      made.push(p.fn + ' 매일 ' + h + '시');
    });
    (p.weekly || []).forEach(function (w) {
      ScriptApp.newTrigger(p.fn).timeBased().onWeekDay(w[0]).atHour(w[1]).nearMinute(5).create();
      made.push(p.fn + ' ' + w[0] + ' ' + w[1] + '시');
    });
    if (p.hourly) {
      ScriptApp.newTrigger(p.fn).timeBased().everyHours(p.hourly).create();
      made.push(p.fn + ' ' + p.hourly + '시간마다');
    }
  });
  Logger.log('자동 실행 ' + made.length + '개를 걸었습니다.\n' + made.join('\n'));
  return made;
}

/** 지금 걸려 있는 자동 실행 목록을 로그로 봅니다. */
function listTriggers() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    Logger.log(t.getHandlerFunction() + ' / ' + t.getEventType());
  });
}
