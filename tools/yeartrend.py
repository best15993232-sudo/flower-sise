# 그래프의 '작년 같은 때' 선 자료를 data/yeartrend.json 으로 만듭니다.
#
# - 시세 파일(data/snapshot.json)의 기준주 월요일(meta.week[0])과 8주 칸 수(meta.weekLabels)에 맞춰
#   그래프 칸마다 52주(364일) 전 같은 주(월·수·금) 거래량 가중평균을 품목별로 계산합니다.
#   칸 = 최근 8주 + 앞으로 2주 (작년에 이 뒤로 값이 어떻게 움직였는지 미리 보여 주려고)
# - 자료: data/history/items-YYYY-MM.csv (경매일 × 품목 합계). 품목 전체만 있고 품종별은 없습니다.
# - 그 주 거래량이 MIN_QTY 속 미만이면 비워 둡니다(null). 기록이 없는 주도 비워 둡니다. 0원으로 만들지 않습니다.
# - 화면은 base 가 시세 파일 기준주와 같을 때만 이 파일을 씁니다.
import csv, glob, json, os, sys
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'data', 'yeartrend.json')
MIN_QTY = 100
AHEAD = 2


def main():
    snap = json.load(open(os.path.join(ROOT, 'data', 'snapshot.json'), encoding='utf-8'))
    meta = snap['index']['meta']
    base = date.fromisoformat(meta['week'][0])
    n = len(meta.get('weekLabels') or [])
    if not n:
        print('시세 파일에 8주 칸이 없어 작년 선을 만들지 않아요'); return 0
    mons = [base + timedelta(days=7 * (i - (n - 1))) for i in range(n + AHEAD)]
    ly = [m - timedelta(days=364) for m in mons]

    want = {str(m + timedelta(days=k)) for m in ly for k in (0, 2, 4)}
    day = defaultdict(lambda: [0, 0])   # (경매일, 품목) -> [거래량, 거래금액]
    for f in sorted(glob.glob(os.path.join(ROOT, 'data', 'history', 'items-*.csv'))):
        with open(f, encoding='utf-8') as fh:
            for r in csv.DictReader(fh):
                if r['경매일'] in want:
                    x = day[(r['경매일'], r['품목'])]
                    x[0] += int(r['거래량(속)']); x[1] += int(r['거래금액(원)'])

    names = sorted({k[1] for k in day})
    items = {}
    for nm in names:
        row = []
        for m in ly:
            q = a = 0
            for k in (0, 2, 4):
                x = day.get((str(m + timedelta(days=k)), nm))
                if x:
                    q += x[0]; a += x[1]
            row.append(round(a / q) if q >= MIN_QTY else None)
        if any(v is not None for v in row):
            items[nm] = row

    out = {'base': str(base), 'weeks': [str(m) for m in ly], 'items': items}
    old = None
    if os.path.exists(OUT):
        try:
            old = json.load(open(OUT, encoding='utf-8'))
        except ValueError:
            pass
    if old and {k: v for k, v in old.items() if k != 'built'} == out:
        print('작년 선 자료 그대로'); return 0
    out = {'built': datetime.now(timezone(timedelta(hours=9))).strftime('%Y-%m-%d %H:%M'), **out}
    with open(OUT, 'w', encoding='utf-8') as fh:
        json.dump(out, fh, ensure_ascii=False, separators=(',', ':'))
        fh.write('\n')
    full = sum(1 for v in items.values() if all(x is not None for x in v))
    print(f'작년 선 자료: 품목 {len(items)}개 (모든 칸이 찬 품목 {full}개), 작년 {ly[0]} ~ {ly[-1]}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
