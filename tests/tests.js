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

    /* ---------------------------------------------------- 데이터 비우기(카드 분류만 남기기) */
    var cardNames = ['국민카드', '현대카드', '롯데카드', '신한카드', '국민은행·보험대출', '농협7020', '나영국민', '주유·관리비·모임비·저축', '용돈·경조사·미용·청년도약·학자금'];
    eq('비우기: emptyCardGroups 9개 이름', C.emptyCardGroups().map(function (g) { return g.name; }), cardNames);
    ok('비우기: emptyCardGroups 항목 없음', C.emptyCardGroups().every(function (g) { return g.items.length === 0; }), C.emptyCardGroups());

    var withSettings = C.sampleState();
    withSettings.theme = 'pink';
    withSettings.settings.geminiKey = 'AIzaTESTKEY';
    withSettings.settings.geminiModel = 'gemini-2.5-pro';
    withSettings.settings.aiProvider = 'ollama';
    withSettings.settings.ollamaUrl = 'http://192.168.0.10:11434';
    withSettings.settings.ollamaModel = 'qwen2.5vl:7b';
    withSettings.settings.defaultMethod = '신한카드';
    withSettings.settings.defaultSalary = 3200000;
    withSettings.settings.cloud = C.normalizeCloudSettings({
      enabled: true,
      config: { apiKey: 'AIzaCFG', projectId: 'soso-home', appId: '1:2:web:3' },
      ledgerId: 'soso-home', docId: 'ledger-soso-home', pinHash: 'hash123', includeKeys: true
    });
    var cleared = C.clearDataKeepCards(withSettings, '2026-12');
    eq('비우기: 그룹 이름 9개 유지', cleared.months['2026-12'].fixedGroups.map(function (g) { return g.name; }), cardNames);
    ok('비우기: 그룹 항목은 모두 빈 배열', cleared.months['2026-12'].fixedGroups.every(function (g) { return g.items.length === 0; }), cleared.months['2026-12'].fixedGroups);
    eq('비우기: 지정한 한 달만 남음', Object.keys(cleared.months), ['2026-12']);
    eq('비우기: 수입·지출 내역 비움', cleared.months['2026-12'].txs.length, 0);
    eq('비우기: 월급 0', cleared.months['2026-12'].salary, 0);
    eq('비우기: 예비비 통장 비움', cleared.accounts, []);
    ok('비우기: 자산 0', cleared.months['2026-12'].assets.deposit === 0 && cleared.months['2026-12'].assets.savings === 0 && cleared.months['2026-12'].assets.invest === 0 && cleared.months['2026-12'].assets.debt === 0, cleared.months['2026-12'].assets);
    eq('비우기: 테마 유지', cleared.theme, 'pink');
    eq('비우기: Gemini 키·모델 유지', [cleared.settings.geminiKey, cleared.settings.geminiModel], ['AIzaTESTKEY', 'gemini-2.5-pro']);
    eq('비우기: AI 제공자·Ollama 설정 유지', [cleared.settings.aiProvider, cleared.settings.ollamaUrl, cleared.settings.ollamaModel], ['ollama', 'http://192.168.0.10:11434', 'qwen2.5vl:7b']);
    eq('비우기: 기본 결제수단 유지', cleared.settings.defaultMethod, '신한카드');
    eq('비우기: 기본 월급은 0으로', cleared.settings.defaultSalary, 0);
    eq('비우기: 클라우드 연결 정보 유지', [cleared.settings.cloud.enabled, cleared.settings.cloud.ledgerId, cleared.settings.cloud.docId, cleared.settings.cloud.pinHash, cleared.settings.cloud.includeKeys, cleared.settings.cloud.config && cleared.settings.cloud.config.projectId], [true, 'soso-home', 'ledger-soso-home', 'hash123', true, 'soso-home']);
    eq('비우기: ym 없으면 이번 달 하나', Object.keys(C.clearDataKeepCards(withSettings).months).length, 1);
    ok('비우기: 원본 상태는 변경 없음', withSettings.months['2026-12'].txs.length > 0 && withSettings.accounts.length === 4 && withSettings.settings.geminiKey === 'AIzaTESTKEY', [withSettings.months['2026-12'].txs.length, withSettings.accounts.length]);

    /* ---------------------------------------------------- 클라우드: firebaseConfig 파서 */
    var CL = root.SosoCloud;
    ok('클라우드: 모듈 로드', !!CL && CL.VERSION === '1.2.0', CL && CL.VERSION);

    var pasted = '// Firebase 콘솔에서 복사\nconst firebaseConfig = {\n  apiKey: "AIzaSyTESTKEY1234",\n  authDomain: "soso-home.firebaseapp.com",\n  projectId: "soso-home",\n  storageBucket: "soso-home.firebasestorage.app",\n  messagingSenderId: "1234567890",\n  appId: "1:1234567890:web:abcdef"\n};';
    var p1 = CL.parseFirebaseConfig(pasted);
    ok('클라우드: const firebaseConfig 코드 파싱',
      p1.ok && p1.config.apiKey === 'AIzaSyTESTKEY1234' && p1.config.projectId === 'soso-home' && p1.config.appId === '1:1234567890:web:abcdef', p1);
    eq('클라우드: 값 안의 https:// 를 주석으로 먹지 않음', p1.config.authDomain, 'soso-home.firebaseapp.com');
    eq('클라우드: 파싱 출처(js)', p1.source, 'js');

    var p2 = CL.parseFirebaseConfig('{"apiKey":"k","authDomain":"a.firebaseapp.com","projectId":"p1","appId":"1:2:web:3"}');
    ok('클라우드: JSON 형태 파싱', p2.ok && p2.config.projectId === 'p1' && p2.source === 'json', p2);

    var loose = "// 복사한 코드\nconst firebaseConfig = {\n  apiKey: 'AIza_low',\n  authDomain: 'x.firebaseapp.com',\n  projectId: 'x-home',\n  appId: '1:9:web:9',\n};\n/* 끝 */\nfirebase.initializeApp(firebaseConfig);";
    var p3 = CL.parseFirebaseConfig(loose);
    ok('클라우드: 작은따옴표·끝 쉼표·주석·initializeApp 감싼 코드',
      p3.ok && p3.config.apiKey === 'AIza_low' && p3.config.projectId === 'x-home', p3);

    var p4 = CL.parseFirebaseConfig('apiKey=AIza_line\nprojectId: line-home\nappId: "1:5:web:5"');
    ok('클라우드: 키:값 줄 형태', p4.ok && p4.config.projectId === 'line-home' && p4.source === 'lines', p4);

    var p5 = CL.parseFirebaseConfig('그냥 글자');
    ok('클라우드: 잘못된 입력은 안내 문구', !p5.ok && /firebaseConfig/.test(p5.error), p5);
    var p6 = CL.parseFirebaseConfig('{"projectId":"p"}');
    ok('클라우드: 빠진 항목 알려주기', !p6.ok && p6.missing.indexOf('apiKey') >= 0 && p6.error.indexOf('apiKey') >= 0, p6);

    /* ---------------------------------------------------- 클라우드: 공유 ID·비밀번호·경로 */
    eq('클라우드: 공유 ID 정리', CL.normalizeLedgerId('  Soso Home! '), 'soso-home');
    eq('클라우드: 한글 공유 ID는 비움', CL.normalizeLedgerId('우리집'), '');
    var d1 = CL.buildDocId('soso-home', 'my-secret-pin');
    var d2 = CL.buildDocId('soso-home', 'my-secret-pin');
    var d3 = CL.buildDocId('soso-home', 'other-secret');
    ok('클라우드: 같은 비밀번호 → 같은 문서 경로', d1 === d2 && d1.indexOf('soso-home~') === 0, d1);
    ok('클라우드: 다른 비밀번호 → 다른 문서 경로', d1 !== d3, [d1, d3]);
    ok('클라우드: 비밀번호 원문이 경로에 남지 않음', d1.indexOf('my-secret-pin') < 0, d1);
    eq('클라우드: 비밀번호 없으면 공유 ID 그대로', CL.buildDocId('soso-home', ''), 'soso-home');

    var v1 = CL.validateConnection({ config: p1.config, ledgerId: 'soso-home', pin: 'short' });
    ok('클라우드: 짧은 비밀번호는 거부', !v1.ok && v1.errors[0].code === 'pin_short', v1);
    var v2 = CL.validateConnection({ config: p1.config, ledgerId: 'soso-home', pin: 'long-enough-pin' });
    ok('클라우드: 연결 점검 통과', v2.ok && v2.docId === CL.buildDocId('soso-home', 'long-enough-pin'), v2);
    var v3 = CL.validateConnection({ config: {}, ledgerId: 'ab', pin: '' });
    ok('클라우드: 설정·ID 오류를 함께 안내', !v3.ok && v3.errors.length === 2, v3);
    ok('클라우드: 연결 점검 시 설정값 정리', v2.ok && v2.config.projectId === 'soso-home', v2.config);

    var rules = CL.rulesText(v2.docId);
    ok('클라우드: 보안 규칙에 문서 경로 포함', rules.indexOf("docId == '" + v2.docId + "'") >= 0, rules);
    ok('클라우드: 보안 규칙은 기본 차단', rules.indexOf('allow read, write: if false;') >= 0, rules);
    eq('클라우드: 무료 DB 안내 5단계', CL.setupSteps().length, 5);

    /* ---------------------------------------------------- 클라우드: 올릴 내용·요약·판단 */
    var st = C.normalizeState({ months: { '2026-12': { ym: '2026-12', txs: [{ date: '2026-12-01', amount: 1000, category: '식비' }] } } });
    st.settings.geminiKey = 'AIza-secret';
    st.settings.cloud = C.normalizeCloudSettings({ enabled: true, config: p1.config, ledgerId: 'soso-home', docId: 'soso-home', pinHash: 'x' });
    var sani = CL.sanitizeStateForCloud(st, false);
    ok('클라우드: 연결 정보는 클라우드에 올리지 않음', !sani.settings.cloud, sani.settings);
    ok('클라우드: Gemini 키는 기본으로 빼고 올림', !sani.settings.geminiKey, sani.settings.geminiKey);
    ok('클라우드: 원본 상태는 그대로', st.settings.geminiKey === 'AIza-secret' && !!st.settings.cloud, st.settings);
    eq('클라우드: 키 포함 선택 시 함께 전송', CL.sanitizeStateForCloud(st, true).settings.geminiKey, 'AIza-secret');

    var sum = CL.summarizeState(C.sampleState());
    ok('클라우드: 요약 — 3개월·내역 있음', sum.months === 3 && sum.txs > 0 && sum.hasData, sum);
    ok('클라우드: 빈 상태 요약', CL.summarizeState(C.normalizeState({})).hasData === false);

    var emptyLocal = C.normalizeState({ months: { '2026-12': { ym: '2026-12', txs: [] } } });
    eq('클라우드: 빈 클라우드 → 이 기기 데이터 업로드', CL.planMerge(emptyLocal, null).action, 'upload');
    var sampleDoc = CL.makeDoc(C.sampleState(), { now: 1000, deviceId: 'B' });
    eq('클라우드: 내용이 같으면 그대로', CL.planMerge(C.sampleState(), sampleDoc).action, 'same');
    eq('클라우드: 건드리지 않은 예시 데이터는 클라우드 것을 받음',
      CL.planMerge(C.sampleState(), CL.makeDoc(st, { now: 2000, deviceId: 'B' }), { sample: C.sampleState() }).action, 'download');
    eq('클라우드: 양쪽에 기록이 있으면 사용자 선택',
      CL.planMerge(st, sampleDoc, { sample: C.sampleState() }).action, 'choose');
    eq('클라우드: updatedAt은 항상 더 커짐',
      [CL.nextUpdatedAt(1000, 0), CL.nextUpdatedAt(1000, 1000), CL.nextUpdatedAt(1000, 5000)], [1000, 1001, 5001]);

    var badgeLabels = ['local', 'live', 'error'].map(function (s) { return CL.statusInfo(s).label; });
    eq('클라우드: 상태 배지 문구', badgeLabels, ['로컬만 저장', '실시간 동기화 중', '동기화 오류']);
    eq('클라우드: 연결 중 배지 문구', CL.statusInfo('connecting').label, '연결 중…');
    ok('클라우드: 권한 오류는 보안 규칙 안내',
      CL.describeError({ code: 'permission-denied', message: 'Missing or insufficient permissions.' }).indexOf('보안 규칙') >= 0);

    var docShape = CL.makeDoc(st, { now: 7000, deviceId: 'A', lastRemoteAt: 7000, includeKeys: false });
    ok('클라우드: 올릴 문서 구조', docShape.schema === 1 && docShape.updatedAt === 7001 && docShape.updatedBy === 'A' &&
      !!docShape.state && !docShape.state.settings.cloud, docShape);

    var nc = C.normalizeState({ settings: { cloud: { enabled: 1, config: { apiKey: 'k', projectId: 'p' }, ledgerId: 'soso-home', docId: 'd', pinHash: 'h', includeKeys: 1 } } });
    ok('정규화: 클라우드 설정', nc.settings.cloud.enabled === true && nc.settings.cloud.config.projectId === 'p' && nc.settings.cloud.includeKeys === true, nc.settings.cloud);
    ok('정규화: 클라우드 설정 기본값', C.normalizeState({}).settings.cloud.enabled === false && C.normalizeState({}).settings.cloud.config === null);

    return summaryOf();
  }

  function summaryOf() {
    var passed = results.filter(function (r) { return r.ok; }).length;
    return {
      total: results.length,
      passed: passed,
      failed: results.length - passed,
      failures: results.filter(function (r) { return !r.ok; }),
      results: results
    };
  }

  /* ================================================================ 동기화 엔진 테스트
     실제 Firestore 대신 메모리 클라우드를 쓰는 가짜 transport로 두 기기를 흉내 냅니다.
     핵심은 “받은 것을 적용할 때 다시 올리지 않는가”(왕복 무한 루프 없음)입니다. */

  function fakeCloud() { return { doc: null, writes: 0, reads: 0, watchers: [] }; }

  function fakeTransport(cloud) {
    return {
      read: function () {
        cloud.reads++;
        return Promise.resolve(cloud.doc ? JSON.parse(JSON.stringify(cloud.doc)) : null);
      },
      write: function (doc) {
        var copy = JSON.parse(JSON.stringify(doc));
        cloud.doc = copy;
        cloud.writes++;
        Promise.resolve().then(function () {
          cloud.watchers.slice().forEach(function (w) { w(JSON.parse(JSON.stringify(copy))); });
        });
        return Promise.resolve();
      },
      watch: function (cb) {
        cloud.watchers.push(cb);
        return function () { var i = cloud.watchers.indexOf(cb); if (i >= 0) cloud.watchers.splice(i, 1); };
      }
    };
  }

  function fakeTimers() {
    var q = [];
    return {
      set: function (fn) { q.push(fn); return q.length; },
      clear: function () { /* token 으로 무효화됩니다 */ },
      flush: function () {
        var list = q.slice();
        q.length = 0;
        list.forEach(function (fn) { try { fn(); } catch (e) { /* noop */ } });
      }
    };
  }

  function flushAsync() {
    var p = Promise.resolve();
    for (var i = 0; i < 15; i++) p = p.then(function () { });
    return p;
  }

  function runEngineTests() {
    var C = root.SosoCore, CL = root.SosoCloud;
    function month(ym, txs) { return { ym: ym, salary: 0, txs: txs || [], fixedGroups: [] }; }
    function tx(day, amount, memo) {
      return {
        id: 'tx-' + day + '-' + amount, date: '2026-12-' + day, type: 'expense',
        category: '식비', memo: memo || '', amount: amount, method: '', source: 'manual'
      };
    }

    /* 1) 빈 클라우드 → 이 기기 데이터 업로드 */
    var cloud1 = fakeCloud();
    var s1 = C.normalizeState({ months: { '2026-12': month('2026-12', [tx('02', 5000)]) } });
    var applied1 = 0;
    var e1 = CL.createSyncEngine({
      transport: fakeTransport(cloud1), timers: fakeTimers(), deviceId: 'A',
      getState: function () { return s1; },
      setState: function (next) { s1 = C.normalizeState(next); applied1++; },
      now: function () { return 1000; }
    });

    return e1.connect({}).then(function (res) {
      ok('엔진: 빈 클라우드면 이 기기 데이터를 올림', res.ok && res.plan.action === 'upload' && cloud1.writes === 1, { res: res, writes: cloud1.writes });
      ok('엔진: 올린 문서 구조·기기 표시', cloud1.doc.schema === 1 && cloud1.doc.updatedBy === 'A' && cloud1.doc.state.months['2026-12'].txs.length === 1, cloud1.doc);
      eq('엔진: 연결 후 실시간 동기화 상태', e1.getStatus().status, 'live');
      ok('엔진: 업로드할 때 내 상태를 되쓰지 않음', applied1 === 0, applied1);
      e1.stop();

      /* 2) 두 기기 실시간 반영 + 무한 루프 없음 */
      var cloud2 = fakeCloud();
      var sA = C.normalizeState({ months: { '2026-12': month('2026-12', [tx('01', 1000)]) } });
      var sB = C.normalizeState({});
      var tA = fakeTimers(), tB = fakeTimers();
      var eB;
      var eA = CL.createSyncEngine({
        transport: fakeTransport(cloud2), timers: tA, deviceId: 'A',
        getState: function () { return sA; },
        setState: function (next) { sA = C.normalizeState(next); },
        now: function () { return 1000; }
      });
      eB = CL.createSyncEngine({
        transport: fakeTransport(cloud2), timers: tB, deviceId: 'B',
        getState: function () { return sB; },
        /* 앱의 persist()와 같은 위치: 상태를 받은 뒤 저장(=schedule)을 부릅니다 */
        setState: function (next) { sB = C.normalizeState(next); eB.schedule(0); },
        sample: function () { return C.sampleState(); },
        now: function () { return 2000; }
      });

      return eA.connect({}).then(function () {
        return eB.connect({ choice: 'cloud' }).then(function () {
          var afterInit = cloud2.writes;
          eq('엔진: 다른 기기 기록이 B로 내려옴', sB.months['2026-12'].txs.length, 1);
          eq('엔진: B는 받기만 하고 쓰지 않음', cloud2.writes, afterInit);

          sA.months['2026-12'].txs.push(tx('03', 2500, '카페'));
          eA.schedule(0);
          tA.flush();
          return flushAsync().then(function () {
            eq('엔진: A 변경이 B에 새로고침 없이 반영', sB.months['2026-12'].txs.length, 2);
            eq('엔진: 쓰기는 A의 초기+변경 두 번만', cloud2.writes, 2);
            tB.flush();
            return flushAsync().then(function () {
              eq('엔진: B가 받은 뒤 다시 올리지 않음(루프 없음)', cloud2.writes, 2);
              eq('엔진: A 상태는 그대로', sA.months['2026-12'].txs.length, 2);

              sB.months['2026-12'].txs.push(tx('04', 700, '버스'));
              eB.schedule(0);
              tB.flush();
              return flushAsync().then(function () {
                eq('엔진: B 변경이 A에 반영', sA.months['2026-12'].txs.length, 3);
                eq('엔진: 왕복해도 쓰기 3회', cloud2.writes, 3);
                tA.flush();
                return flushAsync().then(function () {
                  eq('엔진: 왕복 수신 후에도 쓰기 그대로', cloud2.writes, 3);
                  eq('엔진: 두 기기 내용이 같아짐', CL.comparable(sA), CL.comparable(sB));
                  eA.stop(); eB.stop();

                  /* 3) 양쪽에 기록 → 사용자 선택 */
                  var cloud4 = fakeCloud();
                  var remoteState = C.normalizeState({ months: { '2026-12': month('2026-12', [tx('01', 9000), tx('02', 3000)]) } });
                  cloud4.doc = CL.makeDoc(remoteState, { now: 5000, deviceId: 'PC' });
                  var sLocal = C.normalizeState({ months: { '2026-12': month('2026-12', [tx('05', 1200)]) } });
                  var e4 = CL.createSyncEngine({
                    transport: fakeTransport(cloud4), timers: fakeTimers(), deviceId: 'PHONE',
                    getState: function () { return sLocal; },
                    setState: function (next) { sLocal = C.normalizeState(next); },
                    sample: function () { return C.sampleState(); },
                    now: function () { return 1000; }
                  });
                  return e4.connect({}).then(function (res4) {
                    ok('엔진: 양쪽에 기록이 있으면 선택을 물음', res4.needsChoice === true && res4.plan.action === 'choose', res4);
                    eq('엔진: 선택 전에는 쓰지 않음', cloud4.writes, 0);
                    var before4 = cloud4.doc.updatedAt;
                    return e4.resolveChoice('local').then(function (r4) {
                      ok('엔진: 이 기기로 덮어쓰기', r4.ok && cloud4.writes === 1 && cloud4.doc.state.months['2026-12'].txs.length === 1, { r: r4, writes: cloud4.writes });
                      ok('엔진: 덮어쓴 문서가 더 최신', cloud4.doc.updatedAt > before4, [before4, cloud4.doc.updatedAt]);
                      e4.stop();

                      var cloud5 = fakeCloud();
                      cloud5.doc = CL.makeDoc(remoteState, { now: 5000, deviceId: 'PC' });
                      var s5 = C.normalizeState({ months: { '2026-12': month('2026-12', [tx('05', 1200)]) } });
                      var e5 = CL.createSyncEngine({
                        transport: fakeTransport(cloud5), timers: fakeTimers(), deviceId: 'PHONE',
                        getState: function () { return s5; },
                        setState: function (next) { s5 = C.normalizeState(next); },
                        sample: function () { return C.sampleState(); },
                        now: function () { return 1000; }
                      });
                      return e5.connect({}).then(function (r5a) {
                        ok('엔진: 클라우드 선택 전에도 선택 요청', r5a.needsChoice === true, r5a);
                        return e5.resolveChoice('cloud').then(function (r5b) {
                          ok('엔진: 클라우드 데이터 불러오기', r5b.ok && s5.months['2026-12'].txs.length === 2, { r: r5b, n: s5.months['2026-12'].txs.length });
                          eq('엔진: 불러온 뒤에는 올리지 않음', cloud5.writes, 0);
                          e5.stop();

                          /* 4) 수동으로 클라우드에서 가져오기 */
                          var cloud6 = fakeCloud();
                          var s6 = C.normalizeState({ months: { '2026-12': month('2026-12', [tx('01', 100)]) } });
                          var e6 = CL.createSyncEngine({
                            transport: fakeTransport(cloud6), timers: fakeTimers(), deviceId: 'D',
                            getState: function () { return s6; },
                            setState: function (next) { s6 = C.normalizeState(next); },
                            now: function () { return 100; }
                          });
                          return e6.connect({}).then(function () {
                            cloud6.doc = CL.makeDoc(C.normalizeState({ months: { '2026-12': month('2026-12', [tx('07', 4000), tx('08', 6000)]) } }), { now: 9000, deviceId: 'PC' });
                            return e6.pull().then(function (r6) {
                              ok('엔진: 클라우드에서 가져오기', r6.ok && r6.applied && s6.months['2026-12'].txs.length === 2, { r: r6, n: s6.months['2026-12'].txs.length });
                              eq('엔진: 가져온 뒤 상태', e6.getStatus().status, 'live');
                              var before6 = cloud6.writes;
                              e6.stop();
                              e6.schedule(0);
                              return flushAsync().then(function () {
                                eq('엔진: 연결을 끊으면 올리지 않음', cloud6.writes, before6);
                              });
                            });
                          });
                        });
                      });
                    });
                  });
                });
              });
            });
          });
        });
      });
    });
  }

  function runAll() {
    try { run(); }
    catch (e) { results.push({ name: '계산 테스트 실행 오류', ok: false, actual: String(e && e.stack ? e.stack : e) }); }
    return runEngineTests()
      .catch(function (e) {
        results.push({ name: '동기화 엔진 테스트 실행 오류', ok: false, actual: String(e && e.stack ? e.stack : e) });
      })
      .then(function () { return summaryOf(); });
  }

  if (typeof module === 'object' && module.exports) {
    module.exports = { run: run, runAll: runAll };
  } else {
    root.__runTests__ = runAll;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
