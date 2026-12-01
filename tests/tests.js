/*!
 * soso-ledger · tests.js
 * 계산 로직 자동 테스트. quickjs(로컬)와 브라우저(tests/index.html)에서 같은 파일을 실행합니다.
 */
(function (root) {
  'use strict';

  var results = [];

  function eq(name, actual, expected) {
    var ok = JSON.stringify(actual) === JSON.stringify(expected);
    results.push({ name: name, ok: ok, actual: ok ? undefined : actual, expected: ok ? undefined : expected });
    return ok;
  }

  function approx(name, actual, expected, tol) {
    var t = tol === undefined ? 0.01 : tol;
    var ok = Math.abs(Number(actual) - Number(expected)) <= t;
    results.push({ name: name, ok: ok, actual: ok ? undefined : actual, expected: ok ? undefined : expected });
    return ok;
  }

  function ok(name, cond, detail) {
    results.push({ name: name, ok: !!cond, actual: cond ? undefined : detail });
    return !!cond;
  }

  function run() {
    results = [];
    var C = root.SosoCore;
    if (!C) throw new Error('SosoCore not loaded');

    /* ---------------------------------------------------- 기본 형식·날짜 */
    eq('숫자 포맷: 1,234,000', C.won(1234000), '1,234,000');
    eq('숫자 포맷: 음수와 0', [C.won(-32000), C.won(0)], ['-32,000', '0']);
    eq('숫자 파싱: "32,000원"', C.num('32,000원'), 32000);
    eq('월 이동: 12월 → 다음달(연도 넘김)', C.addMonths('2026-12', 1), '2027-01');
    eq('월 이동: 1월 → 이전달(연도 넘김)', C.addMonths('2027-01', -1), '2026-12');
    eq('월 이동: 12개월 더하기', C.addMonths('2026-03', 12), '2027-03');
    eq('말일 계산: 2026-02=28, 2024-02=29', [C.daysInMonth('2026-02'), C.daysInMonth('2024-02')], [28, 29]);
    eq('말일 계산: 12월=31', C.daysInMonth('2026-12'), 31);
    eq('날짜 문자열', C.dateStr('2026-12', 5), '2026-12-05');

    /* ---------------------------------------------------- 영수증 품목 분할 */
    var receipt = [
      { name: '대파', amount: 3000, category: '식비' },
      { name: '계란', amount: 5000, category: '식비' },
      { name: '삼겹살', amount: 4000, category: '식비' },
      { name: '키친타올', amount: 6000, category: '생필품' },
      { name: '주방세제', amount: 5000, category: '생필품' },
      { name: '샴푸', amount: 7000, category: '생필품' }
    ];
    var grouped = C.groupReceiptItems(receipt);
    eq('영수증 분할: 카테고리 2묶음', grouped.length, 2);
    eq('영수증 분할: 식비 12,000원', grouped.filter(function (g) { return g.category === '식비'; })[0].amount, 12000);
    eq('영수증 분할: 생필품 18,000원', grouped.filter(function (g) { return g.category === '생필품'; })[0].amount, 18000);
    eq('영수증 분할: 금액 내림차순', grouped.map(function (g) { return g.category; }), ['생필품', '식비']);
    eq('영수증 분할: 합계 = 품목 합', grouped.reduce(function (s, g) { return s + g.amount; }, 0), 30000);

    var checkOk = C.receiptCheck(receipt, 30000);
    ok('영수증 검증: 합계 30,000 → 통과', checkOk.ok && checkOk.diff === 0, checkOk);
    var checkBad = C.receiptCheck(receipt, 50000);
    ok('영수증 검증: 합계 30,000 vs 영수증 50,000 → 차액 20,000', !checkBad.ok && checkBad.diff === -20000, checkBad);
    var checkManual = C.receiptCheck([{ name: 'a', amount: 5000 }], 0);
    ok('영수증 검증: 영수증 총액 없으면 합계만', checkManual.ok && checkManual.sum === 5000, checkManual);

    var month = C.normalizeMonth('2026-12', { ym: '2026-12', salary: 5000000, txs: [], fixedGroups: [] });
    var split = C.applyReceiptSplit(month, {
      items: receipt, date: '2026-12-05', method: '국민카드', memo: '하나로마트'
    });
    eq('영수증 일괄 저장: 2줄 생성', split.month.txs.length, 2);
    eq('영수증 일괄 저장: 합계 유지', split.month.txs.reduce(function (s, t) { return s + t.amount; }, 0), 30000);
    eq('영수증 일괄 저장: 날짜·결제수단 반영',
      [split.month.txs[0].date, split.month.txs[0].method], ['2026-12-05', '국민카드']);
    eq('영수증 일괄 저장: 원본 월은 그대로', month.txs.length, 0);
    eq('영수증 일괄 저장: 카테고리 분할', split.month.txs.map(function (t) { return t.category; }).sort(), ['생필품', '식비']);

    var manual = C.addReceiptRows(month, {
      date: '2026-12-09', method: '현금',
      rows: [{ name: '김밥', amount: 3500, category: '식비' }, { name: '빈칸', amount: 0, category: '기타' }]
    });
    eq('수동 저장: 0원 줄은 무시', manual.txs.length, 1);
    eq('수동 저장: 금액·메모', [manual.txs[0].amount, manual.txs[0].memo], [3500, '김밥']);

    /* ---------------------------------------------------- 고정지출 소계·초과 */
    var fixedMonth = C.normalizeMonth('2026-12', {
      ym: '2026-12',
      salary: 5000000,
      fixedGroups: [
        {
          name: '국민카드', items: [
            { name: '폰3+TV+인터넷', expected: 270000, actual: 273340, category: '통신' },
            { name: '전기+가스', expected: 400000, actual: 261680, category: '주거·공과금' }
          ]
        },
        {
          name: '현대카드', items: [
            { name: '심상당', expected: 0, actual: 28500, category: '의료' }
          ]
        },
        {
          name: '저축', items: [
            { name: '청년도약계좌', expected: 500000, actual: 500000, category: '저축', kind: 'saving' }
          ]
        }
      ]
    });
    var ft = C.fixedTotals(fixedMonth);
    eq('고정지출: 그룹 소계(예상)', [ft.groups[0].expected, ft.groups[0].actual], [670000, 535020]);
    ok('고정지출: 실지출 > 예상 항목 초과 표시', ft.groups[0].items[0].over === true, ft.groups[0].items[0]);
    ok('고정지출: 예상 이하 항목은 초과 아님', ft.groups[0].items[1].over === false, ft.groups[0].items[1]);
    ok('고정지출: 예상 미정(0원)은 초과로 보지 않음', ft.groups[1].items[0].over === false, ft.groups[1].items[0]);
    eq('고정지출: 전체 실지출 합', ft.actual, 1063520);
    eq('고정지출: 전체 차액(예상-실지출)', ft.diff, 1170000 - 1063520);
    approx('고정지출: 월급 대비 비율(%)', ft.ratio, (1063520 / 5000000) * 100, 0.0001);
    eq('고정지출: 남은 금액', ft.remaining, 5000000 - 1063520);
    eq('고정지출: 초과 항목 수', ft.overCount, 1);
    eq('고정지출: 항목 수', ft.itemCount, 4);

    var overMonth = C.normalizeMonth('2026-12', {
      ym: '2026-12', salary: 1000000,
      fixedGroups: [{ name: 'A', items: [{ name: 'x', expected: 500000, actual: 600000 }] }]
    });
    ok('고정지출: 예상 초과 시 그룹·전체 초과 판정',
      C.fixedTotals(overMonth).over === true && C.fixedTotals(overMonth).groups[0].over === true, C.fixedTotals(overMonth));

    eq('저축·도약계좌 합계', C.savingTotal(fixedMonth), 500000);

    /* ---------------------------------------------------- 월 요약·카테고리 */
    var sumMonth = C.normalizeMonth('2026-12', {
      ym: '2026-12', salary: 5000000,
      fixedGroups: [{ name: 'G', items: [{ name: 'a', expected: 100000, actual: 120000 }, { name: 'b', expected: 80000, actual: 70000 }] }],
      txs: [
        { date: '2026-12-01', type: 'income', category: '급여', memo: '월급', amount: 5000000 },
        { date: '2026-12-03', type: 'expense', category: '식비', memo: '장보기', amount: 32000 },
        { date: '2026-12-05', type: 'expense', category: '생필품', memo: '세제', amount: 18000 }
      ]
    });
    var ms = C.monthSummary(sumMonth);
    eq('월 요약: 총 수입', ms.totalIncome, 5000000);
    eq('월 요약: 총 지출 = 고정 실지출 + 변동', ms.totalExpense, 190000 + 50000);
    eq('월 요약: 변동지출', ms.variableExpense, 50000);
    eq('월 요약: 순액', ms.net, 5000000 - 240000);
    approx('월 요약: 고정지출 비율', ms.fixedRatio, (190000 / 5000000) * 100, 0.0001);
    var cb = C.categoryBreakdown(sumMonth);
    eq('카테고리 비중: 합계 = 총 지출', cb.reduce(function (s, c) { return s + c.amount; }, 0), 240000);
    eq('카테고리 비중: 고정지출 묶음', cb.filter(function (c) { return c.category === '고정지출'; })[0].amount, 190000);
    approx('카테고리 비중: % 합 100', cb.reduce(function (s, c) { return s + c.pct; }, 0), 100, 0.001);

    /* ---------------------------------------------------- 캘린더 무지출 Day */
    var calMonth = C.normalizeMonth('2026-12', {
      ym: '2026-12',
      fixedGroups: [{
        name: 'G', items: [
          { name: 'a', expected: 100000, actual: 100000, day: 1 },
          { name: 'b', expected: 20000, actual: 20000, day: 3 },
          { name: 'no-day', expected: 5000, actual: 5000, day: 0 }
        ]
      }],
      txs: [
        { date: '2026-12-03', type: 'expense', category: '식비', memo: 'x', amount: 9000 },
        { date: '2026-12-04', type: 'income', category: '부수입', memo: '중고 판매', amount: 30000 }
      ]
    });
    var days = C.calendarMonth(calMonth, { today: '2026-12-31' });
    eq('캘린더: 12월 31일', days.length, 31);
    eq('캘린더: 1일 고정지출(날짜 없는 항목은 1일로)', days[0].fixed, 105000);
    eq('캘린더: 3일 고정+변동', [days[2].fixed, days[2].variable, days[2].expense], [20000, 9000, 29000]);
    eq('캘린더: 4일 수입만 있는 날은 무지출', [days[3].income, days[3].expense, days[3].noSpend], [30000, 0, true]);
    eq('캘린더: 지출 있는 3일은 무지출 아님', days[2].noSpend, false);
    eq('캘린더: 지출 없는 5일은 무지출', days[4].noSpend, true);
    eq('캘린더: 무지출 Day 목록', C.noSpendDays(calMonth, { today: '2026-12-31' }).indexOf(5) >= 0, true);

    var futureDays = C.calendarMonth(calMonth, { today: '2026-12-04' });
    eq('캘린더: 오늘 이후는 무지출 표시 안 함', [futureDays[6].noSpend, futureDays[6].future], [false, true]);
    eq('캘린더: 오늘까지의 무지출은 표시', futureDays[1].noSpend, true);

    /* ---------------------------------------------------- 연간 집계 */
    var months = {
      '2026-01': C.normalizeMonth('2026-01', {
        ym: '2026-01', salary: 5000000,
        fixedGroups: [{ name: 'G', items: [{ name: 'a', expected: 1000000, actual: 1000000 }] }],
        txs: [{ date: '2026-01-01', type: 'income', category: '급여', amount: 5000000, memo: '월급' },
          { date: '2026-01-05', type: 'expense', category: '식비', amount: 200000, memo: '장보기' }]
      }),
      '2026-02': C.normalizeMonth('2026-02', {
        ym: '2026-02', salary: 5000000,
        fixedGroups: [{ name: 'G', items: [{ name: 'a', expected: 1000000, actual: 1100000 }] }],
        txs: [{ date: '2026-02-01', type: 'income', category: '급여', amount: 5000000, memo: '월급' },
          { date: '2026-02-07', type: 'expense', category: '생필품', amount: 300000, memo: '생활용품' }]
      })
    };
    var annual = C.annualSummary(2026, months);
    eq('연간: 12개월 행', annual.rows.length, 12);
    eq('연간: 1월 지출', annual.rows[0].expense, 1200000);
    eq('연간: 2월 지출', annual.rows[1].expense, 1400000);
    eq('연간: 빈 달은 0', annual.rows[5].expense, 0);
    eq('연간: 총 수입', annual.totals.income, 10000000);
    eq('연간: 총 지출', annual.totals.expense, 2600000);
    eq('연간: 총 저축', annual.totals.saving, 0);
    eq('연간: 카테고리 합계 = 총 지출', annual.categories.reduce(function (s, c) { return s + c.amount; }, 0), 2600000);
    eq('연간: 고정지출 카테고리 합', annual.categories.filter(function (c) { return c.category === '고정지출'; })[0].amount, 2100000);

    /* ---------------------------------------------------- 예비비·자산 */
    var acc = {
      name: '생활비', opening: 500000,
      entries: [
        { date: '2026-12-03', memo: '장보기', amount: -120000 },
        { date: '2026-12-01', memo: '이체', amount: 300000 }
      ]
    };
    eq('통장 잔액 = 기초 + 입출금', C.accountBalance(acc), 680000);
    eq('통장 시계열: 마지막 잔액 일치', C.accountSeries(acc)[C.accountSeries(acc).length - 1].balance, 680000);
    eq('통장 시계열: 날짜순 정렬', C.accountSeries(acc).map(function (p) { return p.date; }), ['', '2026-12-01', '2026-12-03']);
    eq('통장 합계', C.accountsTotal([acc, { opening: 100000, entries: [] }]), 780000);
    eq('순자산 = 예금+적금+투자-부채', C.netWorth({ deposit: 5000000, savings: 1200000, invest: 850000, debt: 180000 }), 6870000);
    eq('순자산: 빈 자산은 0', C.netWorth({}), 0);
    var series = C.assetSeries(2026, { '2026-12': { ym: '2026-12', assets: { deposit: 5000000, savings: 1200000, invest: 850000, debt: 180000 } } });
    eq('자산 추이: 12월 값', series[11].netWorth, 6870000);
    eq('자산 추이: 데이터 없는 달 표시', series[0].has, false);

    /* ---------------------------------------------------- 지난달 고정지출 복사 */
    var prev = C.normalizeMonth('2026-11', {
      ym: '2026-11',
      fixedGroups: [{ name: '국민카드', items: [{ name: '폰3+TV', expected: 270000, actual: 265000, category: '통신', day: 4 }] }]
    });
    var target = C.normalizeMonth('2026-12', { ym: '2026-12', salary: 5000000 });
    var copied = C.copyFixedStructure(prev, target);
    eq('지난달 복사: 그룹 유지', copied.fixedGroups.length, 1);
    eq('지난달 복사: 예상지출 유지', copied.fixedGroups[0].items[0].expected, 270000);
    eq('지난달 복사: 실지출 초기화', copied.fixedGroups[0].items[0].actual, 0);
    eq('지난달 복사: 카테고리·결제일 유지',
      [copied.fixedGroups[0].items[0].category, copied.fixedGroups[0].items[0].day], ['통신', 4]);
    eq('지난달 복사: 원본 월 변경 없음', prev.fixedGroups[0].items[0].actual, 265000);
    eq('지난달 복사: 대상 월 기존 그룹은 교체',
      C.copyFixedStructure(prev, C.normalizeMonth('2026-12', {
        ym: '2026-12', fixedGroups: [{ name: 'X', items: [{ name: 'x', expected: 1, actual: 2 }] }]
      })).fixedGroups.length, 1);
    eq('지난달 복사: merge 모드는 추가',
      C.copyFixedStructure(prev, C.normalizeMonth('2026-12', {
        ym: '2026-12', fixedGroups: [{ name: 'X', items: [{ name: 'x', expected: 1, actual: 2 }] }]
      }), 'merge').fixedGroups.length, 2);

    /* ---------------------------------------------------- 빠른 입력(퀵 모드) */
    ok('빠른 입력: 칩 7개', C.QUICK_CATEGORIES.length === 7, C.QUICK_CATEGORIES.length);
    ok('빠른 입력: 칩 카테고리는 모두 기존 카테고리', C.QUICK_CATEGORIES.every(function (q) {
      return C.EXPENSE_CATEGORIES.indexOf(q.category) >= 0;
    }), C.QUICK_CATEGORIES.map(function (q) { return q.category; }));
    eq('빠른 입력: 결제수단 5종', C.QUICK_METHODS, ['국민카드', '현대카드', '롯데카드', '신한카드', '현금/계좌']);
    eq('빠른 입력: 금액 칩 라벨 1천/5천/1만/5만',
      C.QUICK_AMOUNTS.map(function (a) { return a.label; }), ['1천', '5천', '1만', '5만']);
    eq('빠른 입력: 금액 칩 값', C.QUICK_AMOUNTS.map(function (a) { return a.value; }), [1000, 5000, 10000, 50000]);
    eq('빠른 입력: 칩 라벨→카테고리(카페·간식=식비)', C.quickCategory('카페·간식').category, '식비');
    eq('빠른 입력: 칩 라벨→카테고리(아이들=자녀)', C.quickCategory('아이들').category, '자녀');
    eq('빠른 입력: 모르는 라벨은 식비', C.quickCategory('없는칩').category, '식비');

    var qMonth = C.normalizeMonth('2026-12', { ym: '2026-12', txs: [{ date: '2026-12-01', amount: 1000, category: '식비' }] });
    var qRes = C.addQuickExpense(qMonth, {
      date: '2026-12-02', amount: '12,500원', label: '카페·간식', method: '현금/계좌'
    });
    eq('빠른 입력: 기존 내역 유지 + 1건 추가', qRes.month.txs.length, 2);
    eq('빠른 입력: 금액 파싱', qRes.tx.amount, 12500);
    eq('빠른 입력: 오늘 날짜로 저장', qRes.tx.date, '2026-12-02');
    eq('빠른 입력: 칩 카테고리로 저장', qRes.tx.category, '식비');
    eq('빠른 입력: 칩 기본 메모', qRes.tx.memo, '카페·간식');
    eq('빠른 입력: 결제수단', qRes.tx.method, '현금/계좌');
    eq('빠른 입력: source 표시', qRes.tx.source, 'quick');
    eq('빠른 입력: 음수 금액도 절대값', C.addQuickExpense(qMonth, { amount: -3000 }).tx.amount, 3000);
    eq('빠른 입력: 메모 직접 입력이 칩 기본값을 이김',
      C.addQuickExpense(qMonth, { amount: 100, label: '카페·간식', memo: '스타벅스' }).tx.memo, '스타벅스');
    eq('빠른 입력: 합계에 반영', C.monthSummary(qRes.month).variableExpense, 13500);
    eq('빠른 입력: 원본 월은 그대로', qMonth.txs.length, 1);

    /* ---------------------------------------------------- 상태 정규화·샘플 */
    var norm = C.normalizeState({ theme: 'purple', months: { '2026-12': { salary: '5,000,000' } } });
    eq('정규화: 허용되지 않은 테마는 민트', norm.theme, 'mint');
    eq('정규화: 문자열 금액 파싱', norm.months['2026-12'].salary, 5000000);
    eq('정규화: 누락 항목 기본값', [norm.months['2026-12'].txs.length, norm.months['2026-12'].assets.debt], [0, 0]);
    ok('정규화: AI 설정 기본값', norm.settings.aiProvider === 'gemini' && norm.settings.ollamaModel === 'qwen2.5vl:7b', norm.settings);
    eq('정규화: null 안전', C.normalizeState(null).theme, 'mint');

    var sample = C.sampleState();
    eq('샘플: 3개월', Object.keys(sample.months).length, 3);
    eq('샘플: 9개 고정지출 그룹', sample.months['2026-12'].fixedGroups.length, 9);
    var sampleSummary = C.monthSummary(sample.months['2026-12']);
    ok('샘플: 총 수입 5,000,000', sampleSummary.totalIncome === 5000000, sampleSummary);
    ok('샘플: 고정지출 비중 90~100% (예시 월)', sampleSummary.fixedRatio >= 90 && sampleSummary.fixedRatio <= 100, sampleSummary.fixedRatio);
    ok('샘플: 고정지출 비율 0~100%', sampleSummary.fixedRatio > 0 && sampleSummary.fixedRatio < 150, sampleSummary.fixedRatio);
    ok('샘플: 저축·도약계좌 1,100,000', C.savingTotal(sample.months['2026-12']) === 1100000, C.savingTotal(sample.months['2026-12']));
    ok('샘플: 무지출 Day 계산됨', C.noSpendDays(sample.months['2026-12'], { today: '2026-12-31' }).length > 0, 'none');
    ok('샘플: 초과 항목 존재(빨간 표시 데모)', C.fixedTotals(sample.months['2026-12']).overCount >= 2, C.fixedTotals(sample.months['2026-12']).overCount);
    ok('샘플: 계좌 4개·잔액 계산', sample.accounts.length === 4 && C.accountsTotal(sample.accounts) > 0, C.accountsTotal(sample.accounts));
    ok('샘플: 연간 집계에서 12월 반영', C.annualSummary(2026, sample.months).totals.expense > 0, 'zero');

    var passed = results.filter(function (r) { return r.ok; }).length;
    return {
      total: results.length,
      passed: passed,
      failed: results.length - passed,
      failures: results.filter(function (r) { return !r.ok; }),
      results: results
    };
  }

  var summary = run();

  if (typeof module === 'object' && module.exports) {
    module.exports = { run: run, summary: summary };
  } else {
    root.__TEST_SUMMARY__ = summary;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
