/**
 * Auction.gs  (aT 양재 화훼공판장 경매 자료 받기)
 *
 * aT 경매 자료를 받아 세 탭에 적습니다.
 *  원자료        기준주 월·수·금 3 + 지난주 3 + 작년 같은 주 3 + 오늘 1 = 10블록
 *  추이원자료    최근 8주 월·수·금 = 24블록
 *  이번주원자료  이번 주 월·수·금 3블록 (금요일 확정 전에도 이번 주 경매를 보여 주려고)
 * 블록 하나는 11칸 (자료 10칸 + 빈칸 1칸) 입니다.
 *
 * 금요일 확정(fridayPublishWeek)과 월요일 다시 받기(weeklyUpdate)는 받을 날짜가 많아서
 * 한 번에 하면 6분 제한에 걸립니다. 그래서 날짜 3개씩 나눠서 숨긴 '받는중_' 탭에 먼저 받고,
 * 다 받은 뒤에 한 번에 원자료·추이원자료로 옮깁니다. 진행 상황은 설정 탭 23행에 적힙니다.
 *
 * aT 서비스키는 스크립트 속성 AT_API_KEY 에서만 읽습니다. 코드에 키를 적지 마세요.
 * 자동 실행 시각은 Setup.gs 의 installAllTriggers 에 있습니다.
 */

var AT_ENDPOINT = 'http://flower.at.or.kr/api/returnData.api';
var BLOCK_WIDTH = 11;
var FIELD_COUNT = 10;
var PAGE_SIZE = 5000;

var WEEK_BLOCKS = 10;   // 원자료: 기준주 3 + 지난주 3 + 전년 3 + 오늘 1
var TODAY_BLOCK = 9;    // 원자료 '오늘' 블록의 0-기준 위치 (10번째)
var TREND_BLOCKS = 24;  // 추이원자료: 8주 x 월·수·금
var REBUILD_STEP = 8;   // 전체 재구축 시 한 번에 처리할 블록 수

var PROP_KEY = 'AT_API_KEY';
var PROP_CURSOR = 'TREND_CURSOR';
var PROP_LAST_MONDAY = 'TREND_LAST_MONDAY';

var STAMP_WEEK = { row: 18, label: '원자료 마지막 갱신' };
var STAMP_TREND = { row: 19, label: '추이원자료 마지막 갱신' };
var STAMP_TODAY = { row: 20, label: '오늘 마지막 확인' };
var STAMP_THIS_WEEK = { row: 24, label: '이번 주 원자료 마지막 갱신' };

var THIS_WEEK_SHEET = '이번주원자료'; // 이번 주 월·수·금 3블록

// aT 공식 안내로 확인된 양재 절화 경매 휴장일 (월·수·금 중). 새로 확인되면 여기에 더합니다.
// 사이트 index.html 의 AUCTION_HOLIDAYS 도 같이 고칩니다.
var AUCTION_HOLIDAYS = { '2027-01-01': '신정' };
function auctionHoliday_(key) { return AUCTION_HOLIDAYS[key] || ''; }


/* ---------- 시트 메뉴 ---------- */

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('경매 데이터')
    .addItem('처음 설치 (자동으로 이어서, 약 10분)', 'setupAll')
    .addSeparator()
    .addItem('오늘 경매 갱신 (약 20초)', 'menuToday_')
    .addItem('이번 주 경매 갱신 (약 30초)', 'menuThisWeek_')
    .addItem('원자료 갱신 (나눠서 받음, 설정 23행 확인)', 'menuWeek_')
    .addItem('추이원자료 갱신 (약 1분)', 'menuTrend_')
    .addItem('시세 집계 다시 만들기 (약 30초)', 'menuIndex_')
    .addItem('aT 자료 붙여 넣기 (aT가 막혔을 때)', 'relayPasteDialog')
    .addSeparator()
    .addItem('주간 작업 이어서 하기', 'menuJobContinue_')
    .addItem('주간 작업 취소', 'menuJobCancel_')
    .addSeparator()
    .addItem('추이원자료 이어서 받기', 'menuRebuildStep_')
    .addItem('추이원자료 처음부터 다시 받기', 'menuRebuildReset_')
    .addToUi();
}

function menuToday_() { runFromMenu_('오늘 경매 갱신', updateTodayOnly); }
function menuThisWeek_() { runFromMenu_('이번 주 경매 갱신', updateThisWeekRaw); }
function menuWeek_() {
  runFromMenu_('원자료 갱신', function () {
    return startJob_('raw') + ' 설정 탭 23행에서 진행 상황을 볼 수 있어요.';
  });
}
function menuTrend_() {
  runFromMenu_('추이원자료 갱신', function () { updateTrendRaw(); refreshPriceIndexSafe(); });
}
function menuIndex_() { runFromMenu_('시세 집계', refreshPriceIndex); }
function menuJobContinue_() { runFromMenu_('주간 작업 이어서 하기', jobContinue); }
function menuJobCancel_() { runFromMenu_('주간 작업 취소', cancelWeekJob); }

function menuRebuildStep_() {
  runFromMenu_('추이원자료 이어서 받기', function () {
    var state = rebuildTrendStep();
    return state.done
      ? '전체 ' + TREND_BLOCKS + '블록 완료했습니다.'
      : state.cursor + ' / ' + TREND_BLOCKS + ' 블록까지 받았습니다. 메뉴에서 한 번 더 눌러 이어가세요.';
  });
}

function menuRebuildReset_() {
  var ui = SpreadsheetApp.getUi();
  if (ui.alert('처음부터 다시 받기',
      '진행 위치를 0으로 되돌립니다. 이어서 받기를 세 번 눌러야 끝납니다. 진행할까요?',
      ui.ButtonSet.YES_NO) !== ui.Button.YES) return;
  resetTrendRebuild();
  ui.alert('되돌렸습니다', '이제 "추이원자료 이어서 받기"를 눌러 주세요.', ui.ButtonSet.OK);
}

function runFromMenu_(title, fn) {
  var ui = SpreadsheetApp.getUi();
  try {
    var message = fn();
    ui.alert(title + ' 완료', message || '설정 탭의 갱신 시각을 확인하세요.', ui.ButtonSet.OK);
  } catch (e) {
    ui.alert(title + ' 실패', String(e.message || e), ui.ButtonSet.OK);
  }
}


/* ---------- 실행 진입점 ---------- */

/**
 * 월요일 5시 트리거. 원자료 10블록과 추이원자료 새 블록을 나눠서 받습니다.
 * (금요일 확정이 실패했을 때의 안전장치. 기준주는 설정 C8:C17 그대로)
 */
function weeklyUpdate() {
  return startJob_('weekly');
}

/** 원자료 10블록 (기준주 3, 지난주 3, 전년 3, 오늘 1) 을 한 번에 받습니다. 처음 설치에서만 씁니다. */
function updateWeekRaw() {
  return withLock_(function () {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var tz = tz_(ss);
    var dates = requireSheet_(ss, '설정').getRange('C8:C17').getValues()
      .map(function (row) { return row[0]; });
    if (dates.length !== WEEK_BLOCKS) {
      throw new Error('설정 C8:C17에 날짜 ' + WEEK_BLOCKS + '개가 있어야 합니다.');
    }
    fetchInto_(requireSheet_(ss, '원자료'), dates, tz, '원자료', 0, true);
    stamp_(ss, STAMP_WEEK);
    stamp_(ss, STAMP_TODAY);
  });
}

/** 오늘 블록만 다시 받습니다. 하루 여러 번 돌려도 부담이 없습니다. */
function updateTodayOnly() {
  // 주간 작업이 한 묶음을 받는 중이면 최대 2분 기다립니다.
  return withLock_(function () {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var tz = tz_(ss);
    var today = requireSheet_(ss, '설정').getRange('C17').getValue();
    fetchInto_(requireSheet_(ss, '원자료'), [today], tz, '오늘', TODAY_BLOCK, false);
    stamp_(ss, STAMP_TODAY);

    // 붙여 넣은 자료가 원자료·추이원자료보다 많으면 그 칸을 채웁니다 (Relay.gs). 실패해도 오늘 갱신은 성공.
    try {
      relayPatchAll_(ss, tz);
    } catch (e) {
      Logger.log('붙여 넣은 자료 반영 실패: ' + (e.message || e));
    }

    // 금요일 확정 뒤에는 방금 받은 금요일 경매로 기준주 금요일 칸도 채웁니다. 실패해도 오늘 갱신은 성공.
    try {
      fridayTopUp_(ss, tz);
    } catch (e) {
      Logger.log('금요일 채우기 실패: ' + (e.message || e));
    }

    // 이번 주 월·수·금도 함께 저장. 실패해도 오늘 갱신은 성공으로 끝냅니다.
    try {
      thisWeekInto_(ss, tz);
    } catch (e) {
      requireSheet_(ss, '설정').getRange(STAMP_THIS_WEEK.row, 3)
        .setValue('실패: ' + String(e.message || e).slice(0, 180));
      Logger.log('이번 주 원자료 실패: ' + (e.message || e));
    }
    // 시세 집계는 1분 뒤 따로 실행 (한 번의 실행이 6분 제한을 넘지 않도록)
    piScheduleRefresh_();
  }, 120000);
}

/** 이번 주 월·수·금 3블록만 다시 받습니다. 메뉴에서 바로 돌릴 때 씁니다. */
function updateThisWeekRaw() {
  return withLock_(function () {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    thisWeekInto_(ss, tz_(ss));
    piRefreshSafe_(ss);
  });
}

/**
 * 오늘이 속한 주(월~일)의 월·수·금을 '이번주원자료' 탭에 기록합니다.
 * 1행에는 각 블록의 날짜, 2행부터 경매 원자료가 들어갑니다.
 * 아직 오지 않은 날은 '집계 없음'으로 남습니다. 탭이 없으면 새로 만듭니다.
 */
function thisWeekInto_(ss, tz) {
  var sheet = ss.getSheetByName(THIS_WEEK_SHEET) || ss.insertSheet(THIS_WEEK_SHEET);
  var now = new Date();
  var wd = Number(Utilities.formatDate(now, tz, 'u')); // 1=월~7=일
  var p = Utilities.formatDate(now, tz, 'yyyy-MM-dd').split('-');
  var monday = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]) - (wd - 1), 12);
  var dates = [0, 2, 4].map(function (d) {
    var date = new Date(monday);
    date.setDate(date.getDate() + d);
    return date;
  });

  fetchInto_(sheet, dates, tz, '이번 주', 0, false);
  dates.forEach(function (date, b) {
    sheet.getRange(1, b * BLOCK_WIDTH + 1).setNumberFormat('yyyy-mm-dd').setValue(date);
  });

  var setting = requireSheet_(ss, '설정');
  stamp_(ss, STAMP_THIS_WEEK);
  setting.getRange(STAMP_THIS_WEEK.row, 3).setValue('정상');
}

/**
 * 추이원자료를 갱신합니다. (메뉴용. 월요일 자동 실행은 weeklyUpdate 가 나눠서 합니다)
 * 지난 실행 이후 지난 주 수만큼 블록을 왼쪽으로 밀고, 비워진 끝부분만 새로 받습니다.
 */
function updateTrendRaw() {
  return withLock_(function () {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var tz = tz_(ss);
    var sheet = requireSheet_(ss, '추이원자료');
    var props = PropertiesService.getScriptProperties();

    var monday = requireSheet_(ss, '설정').getRange('C8').getValue();
    if (!(monday instanceof Date)) throw new Error('설정 C8이 날짜가 아닙니다.');
    var mondayKey = Utilities.formatDate(monday, tz, 'yyyy-MM-dd');

    var weeks = weeksSinceLastRun_(props.getProperty(PROP_LAST_MONDAY), monday, tz);
    if (weeks === null) {
      throw new Error('마지막 실행 기록이 없거나 간격이 너무 큽니다. ' +
        '메뉴의 "추이원자료 처음부터 다시 받기"로 전체를 받아 주세요.');
    }

    var shift = weeks * 3;
    if (shift > 0) shiftTrendLeft_(sheet, shift);
    var newCount = Math.max(shift, 3); // 같은 주에 다시 돌리면 마지막 3블록만 갱신
    var startBlock = TREND_BLOCKS - newCount;
    fetchTrendBlocks_(sheet, startBlock, newCount, tz);

    props.setProperty(PROP_LAST_MONDAY, mondayKey);
    stamp_(ss, STAMP_TREND);
  });
}

/** 추이원자료 전체 재구축을 한 단계 진행합니다. 메뉴에서 반복 호출합니다. */
function rebuildTrendStep() {
  return withLock_(function () {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var tz = tz_(ss);
    var sheet = requireSheet_(ss, '추이원자료');
    var props = PropertiesService.getScriptProperties();
    var cursor = Number(props.getProperty(PROP_CURSOR) || '0');

    var count = Math.min(REBUILD_STEP, TREND_BLOCKS - cursor);
    if (count <= 0) {
      props.deleteProperty(PROP_CURSOR);
      return { cursor: TREND_BLOCKS, done: true };
    }

    fetchTrendBlocks_(sheet, cursor, count, tz);
    cursor += count;
    props.setProperty(PROP_CURSOR, String(cursor));

    if (cursor >= TREND_BLOCKS) {
      props.deleteProperty(PROP_CURSOR);
      var monday = requireSheet_(ss, '설정').getRange('C8').getValue();
      props.setProperty(PROP_LAST_MONDAY, Utilities.formatDate(monday, tz, 'yyyy-MM-dd'));
      stamp_(ss, STAMP_TREND);
      Logger.log('추이원자료 전체 완료.');
      return { cursor: TREND_BLOCKS, done: true };
    }
    Logger.log('추이원자료 ' + cursor + '/' + TREND_BLOCKS + ' 블록.');
    return { cursor: cursor, done: false };
  });
}

function resetTrendRebuild() {
  var props = PropertiesService.getScriptProperties();
  props.setProperty(PROP_CURSOR, '0');
  props.deleteProperty(PROP_LAST_MONDAY);
}

/** aT 응답 점검용. 서비스키가 맞는지 확인할 때 실행하고 로그를 봅니다. */
function logAtFields() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var date = requireSheet_(ss, '설정').getRange('C8').getValue();
  var xml = UrlFetchApp.fetch(atUrl_(date, tz_(ss)), { muteHttpExceptions: true }).getContentText();
  var items = findItems_(XmlService.parse(xml).getRootElement());
  if (!items.length) { Logger.log('item 없음. 응답 앞부분:\n' + xml.slice(0, 600)); return; }
  Logger.log('item 수: ' + items.length);
  Logger.log('필드 순서: ' + items[0].getChildren().map(function (c) { return c.getName(); }).join(', '));
}


/* ---------- 추이원자료 보조 ---------- */

/** 지난 실행 이후 지난 주 수. 0~4주면 숫자, 그 밖이면 null (전체 재구축 필요). */
function weeksSinceLastRun_(stored, monday, tz) {
  if (!stored) return null;
  var parts = String(stored).split('-');
  if (parts.length !== 3) return null;
  var before = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]), 12);
  var current = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate(), 12);
  var days = Math.round((current - before) / 86400000);
  if (days < 0 || days % 7 !== 0) return null;
  var weeks = days / 7;
  return weeks <= 4 ? weeks : null;
}

/** 블록을 왼쪽으로 shiftBlocks 만큼 밀고 오른쪽 빈 자리를 비웁니다. 1행 수식은 건드리지 않습니다. */
function shiftTrendLeft_(sheet, shiftBlocks) {
  var keep = (TREND_BLOCKS - shiftBlocks) * BLOCK_WIDTH;
  var rows = Math.max(sheet.getMaxRows() - 1, 1);
  sheet.getRange(2, shiftBlocks * BLOCK_WIDTH + 1, rows, keep)
    .copyTo(sheet.getRange(2, 1, rows, keep), SpreadsheetApp.CopyPasteType.PASTE_VALUES, false);
  sheet.getRange(2, keep + 1, rows, shiftBlocks * BLOCK_WIDTH).clearContent();
  SpreadsheetApp.flush();
  Logger.log('추이원자료 ' + shiftBlocks + '블록 왼쪽으로 이동.');
}

function fetchTrendBlocks_(sheet, startBlock, count, tz) {
  var dates = [];
  for (var b = startBlock; b < startBlock + count; b++) {
    dates.push(sheet.getRange(1, b * BLOCK_WIDTH + 1).getValue());
  }
  fetchInto_(sheet, dates, tz, '추이원자료', startBlock, true);
}

/** 추이원자료 t번째 블록(0~23)의 경매일. 1행 수식과 같은 규칙입니다. */
function trendDate_(monday, t) {
  return addDays_(monday, -7 * (7 - Math.floor(t / 3)) + 2 * (t % 3));
}


/* ---------- 공통 ---------- */

function withLock_(fn, waitMs) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(waitMs || 2000)) {
    throw new Error('다른 갱신이 이미 실행 중입니다. 끝난 뒤 다시 시도하세요.');
  }
  try { return fn(); } finally { lock.releaseLock(); }
}

function tz_(ss) { return ss.getSpreadsheetTimeZone() || 'Asia/Seoul'; }

function requireSheet_(ss, name) {
  var sheet = ss.getSheetByName(name);
  if (!sheet) throw new Error("'" + name + "' 탭을 찾을 수 없습니다.");
  return sheet;
}

function stamp_(ss, spec) {
  var setting = requireSheet_(ss, '설정');
  setting.getRange(spec.row, 1).setValue(spec.label);
  setting.getRange(spec.row, 2)
    .setNumberFormat('yyyy-mm-dd hh:mm')
    .setValue(new Date());
}

function atKey_() {
  var key = PropertiesService.getScriptProperties().getProperty(PROP_KEY);
  if (!key) throw new Error('스크립트 속성 ' + PROP_KEY + '가 없습니다.');
  return key;
}

function atUrl_(date, tz) {
  if (!(date instanceof Date)) throw new Error('경매일이 날짜가 아닙니다: ' + date);
  return AT_ENDPOINT +
    '?kind=f001' +
    '&serviceKey=' + encodeURIComponent(atKey_()) +
    '&baseDate=' + Utilities.formatDate(date, tz, 'yyyy-MM-dd') +
    '&flowerGubn=1&dataType=xml&countPerPage=' + PAGE_SIZE;
}

/** <items> 아래 <item> 목록. IMPORTXML의 //items/item 과 같은 대상입니다. */
function findItems_(element) {
  if (element.getName() === 'items') return element.getChildren('item');
  var children = element.getChildren();
  for (var i = 0; i < children.length; i++) {
    var found = findItems_(children[i]);
    if (found.length) return found;
  }
  return [];
}

/** 첫 item의 자식 순서를 기준으로 삼아 IMPORTXML과 같은 열 순서를 유지합니다. */
function parseItems_(xml) {
  var root;
  try { root = XmlService.parse(xml).getRootElement(); }
  catch (e) { return { rows: [], note: 'XML 파싱 실패: ' + String(xml).slice(0, 200) }; }

  var items = findItems_(root);
  if (!items.length) return { rows: [], note: '' };

  var names = items[0].getChildren().map(function (c) { return c.getName(); }).slice(0, FIELD_COUNT);
  var rows = items.map(function (item) {
    var row = [];
    for (var i = 0; i < FIELD_COUNT; i++) {
      if (i < names.length) {
        var child = item.getChild(names[i]);
        row.push(child ? child.getText() : '');
      } else { row.push(''); }
    }
    return row;
  });
  return { rows: rows, note: '' };
}

function ensureRows_(sheet, dataRows) {
  var need = dataRows + 1;
  var have = sheet.getMaxRows();
  if (have < need) sheet.insertRowsAfter(have, need - have);
}

function ensureColumns_(sheet, lastCol) {
  var have = sheet.getMaxColumns();
  if (have < lastCol) sheet.insertColumnsAfter(have, lastCol - have);
}

/**
 * dates를 startBlock 위치부터 차례로 기록합니다.
 * 이번에 쓸 구간만 비우므로 다른 블록은 건드리지 않습니다.
 * requireAny가 true면 모든 날짜가 비었을 때 인증 실패로 보고 오류를 냅니다.
 */
function fetchInto_(sheet, dates, tz, label, startBlock, requireAny) {
  // aT에서 직접 받고, 막히면 붙여 넣은 자료나 이미 받아 둔 자료를 씁니다 (Relay.gs)
  var days = relayFetchDays_(dates, tz, label);

  var todayKey = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd');
  var parsed = [];
  var maxRows = 0;
  var emptyCount = 0;

  for (var i = 0; i < days.length; i++) {
    if (!days[i].length) emptyCount++;
    maxRows = Math.max(maxRows, days[i].length);
    parsed.push(days[i]);
  }

  if (requireAny && emptyCount === days.length) {
    throw new Error(label + ': 모든 날짜가 비었습니다. ' + PROP_KEY +
      '를 확인하고 logAtFields() 로 응답을 점검하세요.');
  }

  var firstCol = startBlock * BLOCK_WIDTH + 1;
  var width = dates.length * BLOCK_WIDTH;
  ensureColumns_(sheet, firstCol + width - 1);
  ensureRows_(sheet, maxRows);
  sheet.getRange(2, firstCol, Math.max(sheet.getMaxRows() - 1, 1), width).clearContent();

  for (var b = 0; b < parsed.length; b++) {
    var col = firstCol + b * BLOCK_WIDTH;
    if (!parsed[b].length) {
      // 아직 지나지 않은 날은 '집계 없음', 이미 지난 날은 확정이므로 '경매 없음'
      var dayKey = Utilities.formatDate(dates[b], tz, 'yyyy-MM-dd');
      sheet.getRange(2, col).setValue(dayKey >= todayKey ? '집계 없음' : '경매 없음');
    } else {
      sheet.getRange(2, col, parsed[b].length, FIELD_COUNT).setValues(parsed[b]);
    }
  }

  SpreadsheetApp.flush();
  Logger.log(label + ' 블록 ' + (startBlock + 1) + '~' + (startBlock + dates.length) +
    ' 기록. 최대 ' + maxRows + '행, 빈 날짜 ' + emptyCount + '개.');
}


/* ---------- 금요일 주간 확정 ----------
 * 금요일 경매가 다 들어오면 이번 주를 '기준주'로 바꿉니다.
 * 설정 B22 에 확정한 금요일을 적고, B5 수식이 그 날짜를 보고 기준주를 옮깁니다.
 * 12시에 자료가 덜 들어왔으면 16시에 다시 시도합니다.
 * 12시에 확정됐으면 16시·18시에는 금요일 경매만 다시 받아 기준주 금요일 칸을 채웁니다 (fridayTopUp_).
 * 받는 일은 아래 '주간 작업 나눠 받기'가 합니다.
 */

function fridayPublishWeek() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var tz = tz_(ss);
  var now = new Date();
  var wd = Number(Utilities.formatDate(now, tz, 'u')); // 1=월~7=일
  if (wd !== 5) {
    Logger.log('금요일이 아니므로 전환하지 않습니다.');
    return '금요일이 아닙니다.';
  }
  var hour = Number(Utilities.formatDate(now, tz, 'H'));
  if (hour < 11) {
    Logger.log('11시 이전이므로 오늘 경매 집계 완료를 기다립니다.');
    return '11시 이전, 전환 보류';
  }
  var marked = requireSheet_(ss, '설정').getRange('B22').getValue();
  if (marked instanceof Date && dayKey_(marked, tz) === dayKey_(now, tz)) {
    // 12시 확정 때는 금요일 경매가 덜 들어와 있습니다 (2026-12-11: 국화 16%, 스톡크 1% 미만).
    // 16시에는 오늘 경매를 다시 받아 기준주 금요일 칸을 채웁니다 (updateTodayOnly → fridayTopUp_).
    updateTodayOnly();
    return '이미 확정됨. 금요일 경매를 다시 받아 기준주 금요일 칸을 채웠습니다.';
  }
  return startJob_('friday');
}

/**
 * 금요일 확정 뒤, 원자료 '오늘' 블록(방금 받은 금요일 경매)을
 * 원자료 기준주 금요일 블록(3번째)과 추이원자료 맨 끝 블록으로 복사합니다.
 * 확정할 때 금요일 경매가 덜 들어와 있던 것을 월요일 새벽까지 기다리지 않고 채우려는 것입니다.
 * 날짜가 모두 같고, 새 자료 건수가 기존 이상일 때만 복사합니다. 주간 작업이 진행 중이면 하지 않습니다.
 */
function fridayTopUp_(ss, tz) {
  if (readJob_()) return '';
  var setting = requireSheet_(ss, '설정');
  var marked = setting.getRange('B22').getValue();
  var today = setting.getRange('C17').getValue();
  var weekFri = setting.getRange('C10').getValue();
  if (!(marked instanceof Date) || !(today instanceof Date) || !(weekFri instanceof Date)) return '';
  var key = dayKey_(today, tz);
  if (dayKey_(marked, tz) !== key || dayKey_(weekFri, tz) !== key) return '';

  var raw = requireSheet_(ss, '원자료');
  var fresh = countRows_(raw, TODAY_BLOCK);
  var old = countRows_(raw, 2);
  if (fresh === 0 || fresh < old) {
    Logger.log('금요일 채우기 건너뜀: 새 ' + fresh + '건, 기존 ' + old + '건');
    return '';
  }
  copyBlocks_(raw, TODAY_BLOCK, raw, 2, 1);

  var trend = requireSheet_(ss, '추이원자료');
  var last = TREND_BLOCKS - 1;
  var trendDay = trend.getRange(1, last * BLOCK_WIDTH + 1).getValue();
  if (trendDay instanceof Date && dayKey_(trendDay, tz) === key) {
    copyBlocks_(raw, TODAY_BLOCK, trend, last, 1);
  }
  SpreadsheetApp.flush();
  Logger.log('금요일 채우기: ' + old + '건 → ' + fresh + '건');
  return '금요일 ' + old + '건 → ' + fresh + '건';
}


/* ---------- 주간 작업 나눠 받기 ----------
 * 할 일을 날짜 하나씩 '묶음'으로 나눠 스크립트 속성 WEEK_JOB 에 적어 두고,
 * 한 번 실행에서 JOB_BUDGET_MS 가 지나면 멈춘 뒤 1분 뒤 jobContinue 로 이어 갑니다.
 * aT 응답이 6분 넘게 멈추면 실행이 강제로 끊기므로, 받기 전에 '7분 뒤 이어 하기'를 먼저 걸어 둡니다.
 * (2026-12-04 금요일: 작년 같은 주 묶음에서 두 번 끊긴 뒤 이어 하기가 사라져 몇 시간 늦어졌음)
 * 받은 자료는 숨긴 탭(받는중_원자료, 받는중_추이)에 쌓았다가 다 받은 뒤 한 번에 옮깁니다.
 * 그래서 중간에 멈춰도 원자료·추이원자료는 예전 자료 그대로 맞는 상태로 남습니다.
 *
 *  friday  금요일 확정: 이번 주·지난주·작년 같은 주 9일 → 원자료, 이번 주 → 추이 맨 끝, 마지막에 B22
 *  weekly  월요일 다시 받기: 설정 C8:C17 10일 → 원자료, 추이 새 블록
 *  raw     메뉴 '원자료 갱신': 설정 C8:C17 10일 → 원자료
 * 추이에 넣을 날짜가 원자료에도 있으면 다시 받지 않고 원자료에서 복사합니다.
 */

var JOB_PROP = 'WEEK_JOB';
var JOB_FN = 'jobContinue';
var JOB_GROUP = 1;                       // 한 묶음에 받는 날짜 수 (한 날짜가 멈춰도 다른 날짜는 잃지 않도록 1)
var JOB_BUDGET_MS = 150 * 1000;          // 이 시간이 지나면 새 묶음을 시작하지 않음 (6분 제한 안에 끝나도록)
var JOB_APPLY_BUDGET_MS = 210 * 1000;    // 옮기기는 이 시간 전에만 시작
var JOB_MAX_TRIES = 6;                   // 같은 묶음이 오류나 시간 초과로 계속 실패하면 이만큼 시도한 뒤 멈춤
var JOB_RETRY_SEC = 300;                 // 오류 후 다시 시도까지 기다리는 시간
var JOB_SAFETY_SEC = 420;                // 받는 도중 6분 제한에 끊겨도 이 시간 뒤 저절로 이어 하기
var JOB_STALE_MS = 3 * 60 * 60 * 1000;   // 이보다 오래된 작업은 버리고 새로 시작
var STAGE_RAW = '받는중_원자료';
var STAGE_TREND = '받는중_추이';
var JOB_NAMES = { friday: '금요일 확정', weekly: '월요일 다시 받기', raw: '원자료 갱신' };

/** 트리거나 메뉴가 부르는 이어 하기. 할 일이 없으면 아무것도 하지 않습니다. */
function jobContinue() {
  var t0 = Date.now();
  piDeleteTriggers_(JOB_FN);
  var job = readJob_();
  if (!job) return '진행 중인 주간 작업이 없습니다.';
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) {
    scheduleJob_(120);
    return '다른 갱신이 실행 중이라 2분 뒤 이어서 합니다.';
  }
  try {
    return runJob_(job, t0);
  } finally {
    lock.releaseLock();
  }
}

/** 진행 중인 주간 작업을 버립니다. 원자료·추이원자료는 건드리지 않습니다. */
function cancelWeekJob() {
  piDeleteTriggers_(JOB_FN);
  PropertiesService.getScriptProperties().deleteProperty(JOB_PROP);
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  setJobStatus_(ss, '취소됨 · ' + nowText_(tz_(ss)));
  return '주간 작업을 취소했습니다.';
}

function startJob_(kind) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var tz = tz_(ss);
  var old = readJob_();
  if (old && Date.now() - old.startedAt < JOB_STALE_MS) {
    if (old.kind !== kind) {
      throw new Error(JOB_NAMES[old.kind] + ' 작업이 아직 진행 중입니다. ' +
        '끝난 뒤 다시 하거나 메뉴의 "주간 작업 취소"로 취소하세요.');
    }
    return jobContinue();
  }
  var job;
  try {
    job = planJob_(ss, tz, kind);
  } catch (e) {
    setJobStatus_(ss, '실패: ' + JOB_NAMES[kind] + ' · ' + String(e.message || e).slice(0, 180));
    throw e;
  }
  saveJob_(job);
  setJobStatus_(ss, '진행 중: ' + JOB_NAMES[kind] + ' 0/' + job.groups.length + ' 묶음 · ' + nowText_(tz));
  return jobContinue();
}

/** 받을 날짜를 정하고 묶음으로 나눕니다. */
function planJob_(ss, tz, kind) {
  var rawKeys;
  var monday;
  if (kind === 'friday') {
    var now = new Date();
    monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 4, 12);
    rawKeys = mwf_(monday).concat(mwf_(addDays_(monday, -7)), mwf_(addDays_(monday, -364)))
      .map(function (d) { return dayKey_(d, tz); });
  } else {
    var dates = requireSheet_(ss, '설정').getRange('C8:C17').getValues()
      .map(function (row) { return row[0]; });
    if (dates.length !== WEEK_BLOCKS) {
      throw new Error('설정 C8:C17에 날짜 ' + WEEK_BLOCKS + '개가 있어야 합니다.');
    }
    dates.forEach(function (d, i) {
      if (!(d instanceof Date)) throw new Error('설정 C' + (8 + i) + '이 날짜가 아닙니다: ' + d);
    });
    rawKeys = dates.map(function (d) { return dayKey_(d, tz); });
    monday = keyDate_(rawKeys[0]);
  }

  var groups = [];
  for (var b = 0; b < rawKeys.length; b += JOB_GROUP) {
    // 기준주 월·수·금이 모두 비었는지는 옮기기 전에 따로 봅니다 (공휴일 하루는 비어도 됨).
    groups.push({ t: 'raw', start: b, keys: rawKeys.slice(b, b + JOB_GROUP), must: false });
  }

  var job = {
    kind: kind,
    startedAt: Date.now(),
    mondayKey: dayKey_(monday, tz),
    fridayKey: kind === 'friday' ? dayKey_(new Date(), tz) : '',
    rawBlocks: rawKeys.length,
    groups: groups,
    next: 0,
    tries: 0,
    trend: null
  };

  if (kind !== 'raw') {
    var last = PropertiesService.getScriptProperties().getProperty(PROP_LAST_MONDAY);
    var weeks = weeksSinceLastRun_(last, monday, tz);
    if (kind === 'friday' && (weeks === null || weeks > 1)) {
      throw new Error('추이 기준 주차가 어긋나 있습니다 (마지막 ' + last + ', 이번 ' + job.mondayKey +
        '). 월요일 다시 받기(weeklyUpdate) 상태를 먼저 확인하세요.');
    }
    if (weeks === null) {
      throw new Error('추이원자료 마지막 실행 기록이 없거나 간격이 너무 큽니다. ' +
        '메뉴의 "추이원자료 처음부터 다시 받기"로 전체를 받아 주세요.');
    }
    var shift = weeks * 3;
    var count = Math.max(shift, 3); // 같은 주에 다시 돌리면 마지막 3블록만 갱신
    var start = TREND_BLOCKS - count;
    var copies = [];
    var run = null;
    for (var t = start; t < TREND_BLOCKS; t++) {
      var key = dayKey_(trendDate_(monday, t), tz);
      var src = rawKeys.indexOf(key);
      if (src >= 0) { copies.push([t, src]); run = null; continue; }
      if (run && run.start + run.keys.length === t && run.keys.length < JOB_GROUP) {
        run.keys.push(key);
      } else {
        run = { t: 'trend', start: t, keys: [key], must: false };
        groups.push(run);
      }
    }
    job.trend = { last: last || '', shift: shift, shifted: false, copies: copies };
  }
  return job;
}

function runJob_(job, t0) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var tz = tz_(ss);
  var name = JOB_NAMES[job.kind];

  while (job.next < job.groups.length) {
    if (Date.now() - t0 > JOB_BUDGET_MS) return pauseJob_(ss, tz, job, 60, '');
    var g = job.groups[job.next];
    var what = g.keys.join(',');
    // 시도 횟수를 먼저 적어 둡니다. 6분 제한에 끊기면 아래 catch 도 돌지 않기 때문입니다.
    job.tries = (job.tries || 0) + 1;
    if (job.tries > JOB_MAX_TRIES) {
      var why = job.lastError || '받는 도중 6분 제한에 끊김 (aT 응답 지연)';
      clearJob_();
      setJobStatus_(ss, '실패: ' + name + ' · ' + what + ' 를 ' + JOB_MAX_TRIES + '번 시도해도 못 받음 · ' +
        why.slice(0, 120) + ' · ' + nowText_(tz));
      throw new Error(name + ' ' + what + ': ' + why);
    }
    saveJob_(job);
    scheduleJob_(JOB_SAFETY_SEC);
    if (job.tries > 1) {
      setJobStatus_(ss, '진행 중: ' + name + ' ' + job.next + '/' + job.groups.length + ' 묶음 · ' +
        what + ' 다시 시도 ' + job.tries + '/' + JOB_MAX_TRIES + ' · ' + nowText_(tz));
    }
    relayStrict_ = job.kind;
    try {
      fetchInto_(stageSheet_(ss, g.t === 'raw' ? STAGE_RAW : STAGE_TREND),
        g.keys.map(keyDate_), tz, name + (g.t === 'raw' ? ' 원자료' : ' 추이'), g.start, g.must);
      relayStrict_ = '';
    } catch (e) {
      relayStrict_ = '';
      job.lastError = String(e.message || e).slice(0, 150);
      if (e.relayWait) {
        // aT가 막혀서 사용자가 붙여 넣기를 기다림 (Relay.gs). 실패로 끝내지 않고 1시간마다 다시 봅니다.
        job.tries = 0;
        job.waiting = true;
        return pauseJob_(ss, tz, job, RELAY_WAIT_SEC, 'aT 자료 붙여 넣기 기다리는 중 (메뉴 경매 데이터 > aT 자료 붙여 넣기)');
      }
      return pauseJob_(ss, tz, job, JOB_RETRY_SEC,
        '오류, 5분 뒤 다시 시도 (' + job.tries + '/' + JOB_MAX_TRIES + ') ' + job.lastError);
    }
    job.tries = 0;
    job.lastError = '';
    job.waiting = false;

    // 금요일 건수 검사는 이번 주 월·수·금(블록 0~2)을 다 받은 뒤 한 번
    if (job.kind === 'friday' && g.t === 'raw' && g.start < 3 && g.start + g.keys.length >= 3) {
      var hold = fridayGuard_(ss, job);
      if (hold) {
        clearJob_();
        setJobStatus_(ss, '보류: ' + hold + ' · ' + nowText_(tz));
        Logger.log(hold);
        return hold;
      }
    }
    job.next++;
    saveJob_(job);
    setJobStatus_(ss, '진행 중: ' + name + ' ' + job.next + '/' + job.groups.length + ' 묶음 · ' + nowText_(tz));
  }

  if (Date.now() - t0 > JOB_APPLY_BUDGET_MS) return pauseJob_(ss, tz, job, 60, '옮기기만 남음');
  scheduleJob_(JOB_SAFETY_SEC); // 옮기다 끊겨도 다시 이어 하도록 (끝나면 clearJob_ 이 지움)
  return applyJob_(ss, tz, job);
}

/**
 * 공식 '완료' 표시가 없으므로 건수로 확인합니다. (예전 금요일 확정과 같은 기준)
 * 받는중_원자료에 이번 주 월·수·금이 들어온 뒤 부릅니다. 문제없으면 빈 글자.
 */
function fridayGuard_(ss, job) {
  var stage = requireSheet_(ss, STAGE_RAW);
  var counts = [0, 1, 2].map(function (b) { return countRows_(stage, b); });
  // 공식 휴장일(AUCTION_HOLIDAYS)은 비어 있어도 됩니다. 정상 경매일은 그대로 300건 이상이어야 합니다.
  var keys = [0, 1, 2].map(function (b) {
    var g = (job && job.groups || []).filter(function (x) { return x.t === 'raw' && x.start === b; })[0];
    return g ? g.keys[0] : '';
  });
  var short = [0, 1, 2].filter(function (b) { return !auctionHoliday_(keys[b]) && counts[b] < 300; });
  if (short.length) {
    return '월·수·금 중 경매 원자료 300건 미만: ' + counts.join('/') +
      '. 경매 종료를 확정할 수 없어 주간 전환을 보류합니다.';
  }
  var prior = countRows_(requireSheet_(ss, '원자료'), 2); // 지금 기준주의 금요일
  if (!auctionHoliday_(keys[2]) && prior >= 300 && counts[2] < prior * 0.55) {
    return '금요일 경매 건수(' + counts[2] + ')가 지난주 금요일(' + prior +
      ')의 55% 미만입니다. 집계 진행 중일 수 있어 전환을 보류합니다.';
  }
  return '';
}

/** 받은 자료를 원자료·추이원자료로 옮기고, 금요일이면 기준주를 바꿉니다. */
function applyJob_(ss, tz, job) {
  var props = PropertiesService.getScriptProperties();
  var name = JOB_NAMES[job.kind];
  if (job.trend && !job.trend.shifted && (props.getProperty(PROP_LAST_MONDAY) || '') !== job.trend.last) {
    clearJob_();
    var msg = '받는 동안 추이원자료 기준이 바뀌었습니다. 다시 실행해 주세요.';
    setJobStatus_(ss, '실패: ' + name + ' · ' + msg);
    throw new Error(msg);
  }

  var rawStage = requireSheet_(ss, STAGE_RAW);
  if ([0, 1, 2].every(function (b) { return countRows_(rawStage, b) === 0; })) {
    clearJob_();
    var empty = '기준주 월·수·금이 모두 비었습니다. ' + PROP_KEY + '를 확인하고 logAtFields() 로 응답을 점검하세요.';
    setJobStatus_(ss, '실패: ' + name + ' · ' + empty);
    throw new Error(empty);
  }
  copyBlocks_(rawStage, 0, requireSheet_(ss, '원자료'), 0, job.rawBlocks);
  stamp_(ss, STAMP_WEEK);
  if (job.rawBlocks === WEEK_BLOCKS) stamp_(ss, STAMP_TODAY);

  if (job.trend) {
    var trend = requireSheet_(ss, '추이원자료');
    if (job.trend.shift > 0 && !job.trend.shifted) {
      shiftTrendLeft_(trend, job.trend.shift);
      job.trend.shifted = true;
      saveJob_(job); // 여기서 멈춰도 다음에 또 밀지 않도록
    }
    var trendStage = ss.getSheetByName(STAGE_TREND);
    job.groups.forEach(function (g) {
      if (g.t === 'trend') copyBlocks_(trendStage, g.start, trend, g.start, g.keys.length);
    });
    job.trend.copies.forEach(function (c) { copyBlocks_(rawStage, c[1], trend, c[0], 1); });
    props.setProperty(PROP_LAST_MONDAY, job.mondayKey);
    stamp_(ss, STAMP_TREND);
  }

  if (job.kind === 'friday') {
    // 맨 마지막에만 공개 전환: B5 수식이 새 주간 날짜를 가리키게 됨
    var p = job.fridayKey.split('-');
    requireSheet_(ss, '설정').getRange('B22').setNumberFormat('yyyy-mm-dd')
      .setValue(new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2])));
  }
  SpreadsheetApp.flush();
  clearJob_();
  setJobStatus_(ss, '완료 · ' + name + ' ' +
    (job.kind === 'friday' ? job.fridayKey : job.mondayKey + ' 주') + ' · ' + nowText_(tz));
  try {
    relayPatchAll_(ss, tz); // 받는 동안 늦게 붙여 넣은 자료가 있으면 반영 (Relay.gs)
  } catch (e) {
    Logger.log('붙여 넣은 자료 반영 실패: ' + (e.message || e));
  }
  piScheduleRefresh_(); // 시세 집계는 1분 뒤 따로
  Logger.log(name + ' 완료');
  return name + ' 완료';
}

function pauseJob_(ss, tz, job, sec, note) {
  saveJob_(job);
  setJobStatus_(ss, '진행 중: ' + JOB_NAMES[job.kind] + ' ' + job.next + '/' + job.groups.length + ' 묶음' +
    (note ? ' · ' + note : '') + ' · ' + nowText_(tz));
  scheduleJob_(sec);
  return JOB_NAMES[job.kind] + ': ' + job.next + '/' + job.groups.length + ' 묶음까지 받았고, 이어서 자동으로 합니다.';
}

function scheduleJob_(sec) {
  piDeleteTriggers_(JOB_FN);
  ScriptApp.newTrigger(JOB_FN).timeBased().after(sec * 1000).create();
}

function readJob_() {
  var text = PropertiesService.getScriptProperties().getProperty(JOB_PROP);
  if (!text) return null;
  try { return JSON.parse(text); } catch (e) { return null; }
}

function saveJob_(job) {
  job.updatedAt = Date.now();
  PropertiesService.getScriptProperties().setProperty(JOB_PROP, JSON.stringify(job));
}

function clearJob_() {
  piDeleteTriggers_(JOB_FN);
  PropertiesService.getScriptProperties().deleteProperty(JOB_PROP);
}

function setJobStatus_(ss, text) {
  var settings = requireSheet_(ss, '설정');
  settings.getRange('A22').setValue('이번 주 확정 처리일');
  settings.getRange('A23').setValue('주간 전환 상태');
  settings.getRange('B23').setValue(text);
  SpreadsheetApp.flush();
}

function stageSheet_(ss, name) {
  var sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
    sheet.hideSheet();
  }
  return sheet;
}

/** from 의 fromBlock 부터 count 블록을 to 의 toBlock 자리로 그대로 복사합니다. (2행부터) */
function copyBlocks_(from, fromBlock, to, toBlock, count) {
  var width = count * BLOCK_WIDTH;
  var rows = Math.max(from.getLastRow() - 1, 1);
  var toCol = toBlock * BLOCK_WIDTH + 1;
  ensureColumns_(to, toCol + width - 1);
  ensureRows_(to, rows);
  to.getRange(2, toCol, Math.max(to.getMaxRows() - 1, 1), width).clearContent();
  from.getRange(2, fromBlock * BLOCK_WIDTH + 1, rows, width).copyTo(to.getRange(2, toCol, rows, width));
}

/** 블록의 경매 자료 줄 수 ('집계 없음', '경매 없음' 표시는 빼고) */
function countRows_(sheet, block) {
  var last = sheet.getLastRow();
  if (last < 2) return 0;
  return sheet.getRange(2, block * BLOCK_WIDTH + 1, last - 1, 1).getValues().filter(function (r) {
    return r[0] !== '' && r[0] !== '집계 없음' && r[0] !== '경매 없음';
  }).length;
}

function mwf_(monday) {
  return [0, 2, 4].map(function (d) { return addDays_(monday, d); });
}

function addDays_(date, days) {
  var d = new Date(date.getFullYear(), date.getMonth(), date.getDate(), 12);
  d.setDate(d.getDate() + days);
  return d;
}

function dayKey_(date, tz) { return Utilities.formatDate(date, tz, 'yyyy-MM-dd'); }

function keyDate_(key) {
  var p = String(key).split('-');
  return new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]), 12);
}

function nowText_(tz) { return Utilities.formatDate(new Date(), tz, 'MM-dd HH:mm'); }
