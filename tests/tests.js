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

    /* ---------------------------------------------------- 금액+금액 합산 (v1.6.10) */
    eq('합산식: "120000+45000" = 165,000', C.sumExpr('120000+45000'), 165000);
    eq('합산식: 쉼표·공백·원 섞임', C.sumExpr('120,000 + 45,000 + 5,000'), 170000);
    eq('합산식: 한 칸만 있어도 그대로', C.sumExpr('85,000원'), 85000);
    eq('합산식: + 없는 숫자는 num 과 같음',
      [C.sumExpr('150000'), C.sumExpr('150,000'), C.sumExpr(150000), C.num(150000)], [150000, 150000, 150000, 150000]);
    eq('합산식: 빈 값·0·음수는 0', [C.sumExpr(''), C.sumExpr('   '), C.sumExpr(null), C.sumExpr(undefined), C.sumExpr('0'), C.sumExpr(-5000), C.sumExpr(0)],
      [0, 0, 0, 0, 0, 0, 0]);
    eq('합산식: 글자만 있으면 0', [C.sumExpr('abc'), C.sumExpr('+'), C.sumExpr('+ +')], [0, 0, 0]);
    eq('합산식: 전각 더하기(＋)도 합산', C.sumExpr('120000＋45000'), 165000);
    eq('합산식: 공백으로 끝나는 식', C.sumExpr('120000 + 45000 '), 165000);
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
    eq('v193 일괄 저장: 카테고리별 receiptItems·store', [split.month.txs[0].receiptItems.length, split.month.txs[0].store], [3, '하나로마트']);

    var manual = C.addReceiptRows(month, {
      date: '2026-12-09', method: '현금',
      rows: [{ name: '김밥', amount: 3500, category: '식비' }, { name: '빈칸', amount: 0, category: '기타' }]
    });
    eq('수동 저장: 0원 줄은 무시', manual.txs.length, 1);
    eq('수동 저장: 금액·메모', [manual.txs[0].amount, manual.txs[0].memo], [3500, '김밥']);
    ok('수동 저장: 세부 품목 없는 줄에는 receiptItems 없음', !('receiptItems' in manual.txs[0]), manual.txs[0]);

    /* ---------------------------------------------------- 영수증 품목·단가·수량 상세 (v1.9.3) */
    var detailPayload = C.parseReceiptPayload({
      store: '이마트 현풍점', date: '2026-12-20', total: 37300, method: '국민카드',
      items: [
        { name: '보조개 사과 1봉', unitPrice: 9900, qty: 1, amount: 9900, category: '식비' },
        { name: '국산콩 부침두부 300g', unitPrice: 2400, qty: 2, amount: 4800, category: '식비' },
        { name: '서울우유 1L', unitPrice: 2900, qty: 2, amount: 5800, category: '식비' },
        { name: '대파 1단', unitPrice: 4000, qty: 1, amount: 4000, category: '식비' },
        { name: '물티슈', amount: 7800, qty: 2, category: '생필품' },
        { name: '주방세제', unitPrice: 5000, qty: 1, amount: 5000, category: '생필품' }
      ]
    });
    eq('v193 파싱: 품목 단가·수량·금액 그대로',
      detailPayload.items[1], { name: '국산콩 부침두부 300g', unitPrice: 2400, qty: 2, amount: 4800, category: '식비' });
    eq('v193 파싱: 단가가 없으면 amount ÷ qty 반올림',
      [detailPayload.items[4].unitPrice, detailPayload.items[4].qty, detailPayload.items[4].amount], [3900, 2, 7800]);
    var detailDerived = C.parseReceiptPayload({
      store: '하나로마트', total: 15000,
      items: [
        { name: '나누기 반올림', amount: 5000, qty: 3, category: '식비' },
        { name: '수량 없음', amount: 4000, category: '식비' },
        { name: '금액 없이 price', price: 3000, qty: 1, category: '식비' }
      ]
    });
    eq('v193 파싱: 5000 ÷ 3 단가 반올림 1,667', [detailDerived.items[0].unitPrice, detailDerived.items[0].qty], [1667, 3]);
    eq('v193 파싱: 수량이 없으면 기본 1·단가=금액', [detailDerived.items[1].unitPrice, detailDerived.items[1].qty], [4000, 1]);
    eq('v193 파싱: 금액이 없으면 price를 보고 단가·수량 채움',
      [detailDerived.items[2].amount, detailDerived.items[2].unitPrice, detailDerived.items[2].qty], [3000, 3000, 1]);
    var totalOnlyParsed = C.parseReceiptPayload({ store: '고깃간, 구움', date: '2026-12-02', total: 99000, method: 'KB국민체크' });
    eq('v193 파싱: 총액만 읽힌 1줄에도 단가·수량', [totalOnlyParsed.items[0].unitPrice, totalOnlyParsed.items[0].qty], [99000, 1]);
    var detailCustomCat = C.parseReceiptPayload({
      store: '동물병원', total: 20000,
      items: [{ name: '사료', unitPrice: 20000, qty: 1, amount: 20000, category: '반려동물' }]
    }, { categories: ['식비', '반려동물', '기타'] });
    eq('v193 파싱: 추가한 카테고리 유지', detailCustomCat.items[0].category, '반려동물');

    var detailRows = C.receiptRowsFromItems(detailPayload.items);
    eq('v193 묶기: 식비 4품목·생필품 2품목 두 줄',
      detailRows.map(function (r) { return [r.category, r.amount, r.items.length]; }), [['식비', 24500, 4], ['생필품', 12800, 2]]);
    eq('v193 묶기: 줄 이름은 앞 3개 + 외 1개', detailRows[0].name, '보조개 사과 1봉·국산콩 부침두부 300g·서울우유 1L 외 1개');
    eq('v193 묶기: 식비 줄 두 번째 품목', detailRows[0].items[1], { name: '국산콩 부침두부 300g', unitPrice: 2400, qty: 2, amount: 4800 });
    eq('v193 묶기: 생필품 줄 품목', detailRows[1].items,
      [{ name: '물티슈', unitPrice: 3900, qty: 2, amount: 7800 }, { name: '주방세제', unitPrice: 5000, qty: 1, amount: 5000 }]);

    var detailSaved = C.addReceiptRows(C.normalizeMonth('2026-12', { ym: '2026-12' }), {
      date: detailPayload.date, method: detailPayload.method, memo: detailPayload.store, store: detailPayload.store, rows: detailRows
    });
    eq('v193 저장: 카테고리별 2줄·합계 유지',
      [detailSaved.txs.length, detailSaved.txs.reduce(function (s, t) { return s + t.amount; }, 0)], [2, 37300]);
    eq('v193 저장: 식비 줄에 receiptItems·store',
      [detailSaved.txs[0].category, detailSaved.txs[0].receiptItems.length, detailSaved.txs[0].store, detailSaved.txs[0].receiptItems[0].name],
      ['식비', 4, '이마트 현풍점', '보조개 사과 1봉']);
    eq('v193 저장: 생필품 줄에 receiptItems·store',
      [detailSaved.txs[1].category, detailSaved.txs[1].receiptItems.length, detailSaved.txs[1].store], ['생필품', 2, '이마트 현풍점']);
    eq('v193 저장: 메모는 상호명+품목 이름', detailSaved.txs[0].memo, '이마트 현풍점 보조개 사과 1봉·국산콩 부침두부 300g·서울우유 1L 외 1개');

    var totalOnlyRows = C.receiptRowsFromItems(totalOnlyParsed.items);
    var totalOnlySaved = C.addReceiptRows(C.normalizeMonth('2026-12', { ym: '2026-12' }), {
      date: '2026-12-02', method: 'KB국민체크', memo: '고깃간, 구움', rows: totalOnlyRows
    });
    eq('v193 저장: 총액만 읽힌 영수증도 1품목 receiptItems',
      [totalOnlySaved.txs[0].receiptItems.length, totalOnlySaved.txs[0].receiptItems[0].unitPrice, totalOnlySaved.txs[0].store],
      [1, 99000, '고깃간, 구움']);
    eq('v193 저장: 총액만 읽힌 메모는 상호명만', totalOnlySaved.txs[0].memo, '고깃간, 구움');

    var mixedSaved = C.addReceiptRows(C.normalizeMonth('2026-12', { ym: '2026-12' }), {
      date: '2026-12-20', method: '국민카드', memo: '이마트 현풍점',
      rows: [detailRows[0], { category: '식비', name: '직접 추가', amount: 1000 }]
    });
    ok('v193 저장: 품목 없는 수동 줄에는 receiptItems 없음', !('receiptItems' in mixedSaved.txs[1]), mixedSaved.txs[1]);
    eq('v193 저장: 품목 있는 줄은 store 유지', mixedSaved.txs[0].store, '이마트 현풍점');

    /* 저장·동기화·백업을 거쳐도 유지 */
    var detailState = C.normalizeState({
      months: { '2026-12': { ym: '2026-12', txs: detailSaved.txs.concat([
        { id: 'plain', date: '2026-12-19', type: 'expense', category: '식비', amount: 2000, method: '신한카드', memo: '메가커피' }
      ]) } }
    });
    var normRows = detailState.months['2026-12'].txs;
    eq('v193 normalizeState: receiptItems·store 유지',
      [normRows[0].receiptItems.length, normRows[0].receiptItems[1].unitPrice, normRows[0].receiptItems[1].qty, normRows[0].store],
      [4, 2400, 2, '이마트 현풍점']);
    ok('v193 normalizeState: 일반 내역에는 receiptItems·store 없음',
      !('receiptItems' in normRows[2]) && !('store' in normRows[2]), normRows[2]);
    var legacyDetail = C.normalizeState({
      months: { '2026-12': { ym: '2026-12', txs: [{
        id: 'legacy', date: '2026-12-20', type: 'expense', category: '식비', amount: 5800, method: '국민카드', memo: '이마트',
        store: '이마트', receiptItems: [{ name: '서울우유 1L', amount: 5800, qty: 2 }]
      }] } }
    });
    eq('v193 normalizeState: 단가 빠진 receiptItems는 역산',
      legacyDetail.months['2026-12'].txs[0].receiptItems[0], { name: '서울우유 1L', unitPrice: 2900, qty: 2, amount: 5800 });
    var detailExport = JSON.parse(JSON.stringify(C.exportState(detailState)));
    var detailImported = C.importState(detailExport, detailState);
    eq('v193 내보내기·불러오기: receiptItems·store 유지',
      [detailImported.months['2026-12'].txs[0].receiptItems.length, detailImported.months['2026-12'].txs[0].store],
      [4, '이마트 현풍점']);
    var detailCL = root.SosoCloud;
    if (detailCL && detailCL.makeDoc) {
      var detailDoc = detailCL.makeDoc(detailState, { now: 1000, deviceId: 'PC' });
      var detailRe = C.normalizeState(JSON.parse(JSON.stringify(detailDoc.state)));
      eq('v193 클라우드 문서 왕복: receiptItems·store 유지',
        [detailRe.months['2026-12'].txs[1].receiptItems.length, detailRe.months['2026-12'].txs[1].store],
        [2, '이마트 현풍점']);
    }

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

    /* ---------------------------------------------------- 이체·계좌 구분 (v1.6.7) */
    var tState = C.normalizeState({
      months: {
        '2026-12': {
          ym: '2026-12', salary: 5000000,
          fixedGroups: [{ name: '국민카드', items: [{ name: '폰3+TV', expected: 273000, actual: 273000, category: '통신', day: 4 }] }],
          txs: [
            { id: 'i1', date: '2026-12-01', type: 'income', category: '급여', amount: 5000000 },
            { id: 'e1', date: '2026-12-02', type: 'expense', category: '식비', amount: 54000, method: '국민카드' },
            { id: 's1', date: '2026-12-02', type: 'expense', category: '저축', amount: 100000 },
            { id: 't1', date: '2026-12-12', type: 'transfer', from: 'acc-living', to: 'acc-card', amount: 350000, memo: '12월 카드값' }
          ]
        }
      },
      accounts: [
        { id: 'acc-living', name: '생활비 통장', opening: 1250000, entries: [] },
        { id: 'acc-card', name: '카드값 통장', kind: 'card', opening: 420000, entries: [] }
      ]
    });
    var tMonth = tState.months['2026-12'];
    var tSum = C.monthSummary(tMonth);
    eq('이체: 구분·from·to 보존', [tMonth.txs[3].type, tMonth.txs[3].from, tMonth.txs[3].to],
      ['transfer', 'acc-living', 'acc-card']);
    eq('이체: 지출 내역에는 from/to 없음', [tMonth.txs[1].from, tMonth.txs[1].to], [undefined, undefined]);
    eq('이체: 월 변동지출 합계에서 제외', tSum.variableExpense, 154000);
    eq('이체: 월 수입 합계에서 제외', tSum.totalIncome, 5000000);
    eq('이체: 이체 합계는 따로', tSum.transferTotal, 350000);
    eq('이체: 월 총지출 = 고정 + 지출', tSum.totalExpense, 273000 + 154000);
    eq('이체: 카테고리 분류에 없음', C.categoryBreakdown(tMonth).map(function (c) { return c.category; }).indexOf('이체'), -1);
    eq('이체: 저축 합계에서 제외', tSum.saving, 100000);
    eq('이체: 계좌 구분(기본 통장 / 카드)', [tState.accounts[0].kind, tState.accounts[1].kind], ['bank', 'card']);

    var tDays = C.calendarMonth(tMonth, { today: '2026-12-31' });
    eq('이체: 캘린더 그날 변동지출 0·이체 따로', [tDays[11].variable, tDays[11].transfer], [0, 350000]);
    eq('이체만 있는 날은 무지출 Day', tDays[11].noSpend, true);

    eq('이체: 보내는 곳 잔액 -', C.accountBalance(tState.accounts[0], { months: tState.months }), 900000);
    eq('이체: 받는 곳 잔액 +', C.accountBalance(tState.accounts[1], { months: tState.months }), 770000);
    eq('이체: 계좌별 방향', [C.accountTransfers(tState.months, 'acc-living').map(function (t) { return [t.dir, t.amount]; }),
      C.accountTransfers(tState.months, 'acc-card').map(function (t) { return [t.dir, t.amount]; })],
      [[['out', 350000]], [['in', 350000]]]);
    eq('이체: transferNet 부호', [C.transferNet(tState.months, 'acc-living'), C.transferNet(tState.months, 'acc-card')], [-350000, 350000]);
    eq('이체: 잔액 시계열 반영', C.accountSeries(tState.accounts[0], { months: tState.months })[1].balance, 900000);
    eq('이체: 직접 기록과 합쳐짐', C.accountBalance(
      { id: 'acc-living', opening: 1250000, entries: [{ date: '2026-12-03', memo: '장보기', amount: -120000 }] },
      { months: tState.months }), 780000);

    /* 이체 내역을 고치거나 지우면 잔액도 따라 움직입니다 */
    var editedState = C.normalizeState({
      months: {
        '2026-12': {
          ym: '2026-12',
          txs: tMonth.txs.map(function (t) { return t.id === 't1' ? Object.assign({}, t, { amount: 300000 }) : t; })
        }
      },
      accounts: tState.accounts
    });
    eq('이체 수정: 금액을 바꾸면 두 잔액이 함께 바뀜',
      [C.accountBalance(editedState.accounts[0], { months: editedState.months }),
        C.accountBalance(editedState.accounts[1], { months: editedState.months })], [950000, 720000]);
    var deletedState = C.normalizeState({
      months: { '2026-12': { ym: '2026-12', txs: tMonth.txs.filter(function (t) { return t.id !== 't1'; }) } },
      accounts: tState.accounts
    });
    eq('이체 삭제: 잔액이 원래대로 돌아감',
      [C.transferNet(deletedState.months, 'acc-living'), C.transferNet(deletedState.months, 'acc-card')], [0, 0]);

    /* 카드 계좌 — 결제수단·고정지출 그룹이 카드 이름과 같은 것을 모아 사용액을 냅니다 */
    var cardState = C.normalizeState({
      months: tState.months,
      accounts: [{ id: 'c1', name: '국민카드', kind: 'card', opening: 0, entries: [] }]
    });
    eq('카드 사용액: 지출 + 고정지출', C.cardUsage(cardState.months['2026-12'], '국민카드'), 54000 + 273000);
    eq('카드 사용액: 이름 공백 무시', C.cardUsage(cardState.months['2026-12'], '국민 카드'), 327000);
    eq('카드 사용액: 통장 이름은 카드로 안 잡힘', C.cardUsage(tMonth, '나영국민'), 0);
    eq('카드 계좌 잔액 = -이번 달 사용액',
      C.accountBalance(cardState.accounts[0], { months: cardState.months, cardUsage: 327000 }), -327000);
    eq('카드로 이체 받으면 결제 예정이 줄어듦', C.accountBalance(cardState.accounts[0], {
      months: { '2026-12': { ym: '2026-12', txs: [
        { id: 'p1', date: '2026-12-20', type: 'transfer', from: 'acc-living', to: 'c1', amount: 327000 }
      ] } },
      cardUsage: 327000
    }), 0);
    eq('통장 합계는 카드 계좌를 빼고 셈', C.accountsTotal(
      [{ id: 'b1', opening: 500000, entries: [] }, { id: 'c1', kind: 'card', opening: 0, entries: [] }],
      { months: {} }), 500000);

    /* ---------------------------------------------------- 전월 카드값 자동 계산 (v1.6.18) */
    eq('전월·다음 달: 해를 넘어가도 맞음',
      [C.prevYM('2026-01'), C.prevYM('2026-12'), C.nextYM('2026-12'), C.nextYM('2026-01')],
      ['2025-12', '2026-11', '2027-01', '2026-02']);

    var billState = C.normalizeState({
      months: {
        '2025-12': {
          ym: '2025-12',
          txs: [
            { id: 'd1', date: '2025-12-31', type: 'expense', category: '식비', amount: 11000, method: '국민카드' }
          ],
          fixedGroups: []
        },
        '2026-11': {
          ym: '2026-11',
          fixedGroups: [
            { name: '고정', items: [
              { name: '통신', expected: 50000, actual: 51000, kind: 'fixed', method: '국민카드' },
              { name: '보험', expected: 120000, actual: 118000, kind: 'fixed' },
              { name: '적금', expected: 100000, actual: 100000, kind: 'saving', method: '국민카드' }
            ] },
            { name: '국민카드', items: [
              { name: '구독', expected: 14000, actual: 14000, kind: 'fixed' }
            ] }
          ],
          txs: [
            { id: 'a1', date: '2026-11-05', type: 'expense', category: '식비', amount: 30000, method: 'KB국민체크' },
            { id: 'a2', date: '2026-11-30', type: 'expense', category: '생활', amount: 20000, method: '국민카드' },
            { id: 'a3', date: '2026-11-10', type: 'expense', category: '식비', amount: 9000, method: '토스페이' },
            { id: 'a4', date: '2026-11-11', type: 'income', category: '부수입', amount: 500000, method: '국민카드' }
          ]
        },
        '2026-12': {
          ym: '2026-12',
          fixedGroups: [],
          txs: [
            { id: 'b1', date: '2026-12-03', type: 'expense', category: '식비', amount: 7000, method: '국민카드' }
          ]
        }
      },
      accounts: [{ id: 'c1', name: '국민카드', kind: 'card', opening: 0, entries: [] }]
    });
    var novDetail = C.cardUsageDetail(billState.months['2026-11'], '국민카드', billState.settings.cardBillingDays);
    eq('카드 사용 내역: 일반 지출(1일~말일, 수입·다른 카드 제외)과 고정지출 나눔',
      [novDetail.tx, novDetail.fixed, novDetail.total], [50000, 65000, 115000]);
    eq('카드 사용 내역: 합계는 cardUsage와 같음',
      C.cardUsage(billState.months['2026-11'], '국민 카드', billState.settings.cardBillingDays), 115000);
    eq('카드 사용 내역: 저축 항목은 카드 사용액에서 빠짐',
      C.cardUsageDetail(billState.months['2026-11'], '국민카드', {}).fixed, 65000);
    eq('카드 사용 내역: 다른 카드는 0',
      C.cardUsageDetail(billState.months['2026-11'], '현대카드', {}).total, 0);
    eq('카드 사용 내역: 결제수단 없는 고정지출은 그룹 이름이 카드일 때만 셈',
      [C.cardUsageDetail(billState.months['2026-11'], '국민카드', {}).fixed,
        C.cardUsageDetail(billState.months['2026-11'], '고정', {}).fixed], [65000, 118000]);
    eq('전월 사용분이 이번 달 결제 예정액',
      C.accountBalance(billState.accounts[0], {
        months: billState.months,
        cardUsage: C.cardUsage(billState.months[C.prevYM('2026-12')], '국민카드', billState.settings.cardBillingDays)
      }), -115000);
    eq('당월 사용분은 다음 달 결제 예정(1월 → 전년 12월 사용분)',
      [C.cardUsage(billState.months[C.prevYM('2026-01')], '국민카드', billState.settings.cardBillingDays),
        C.cardUsage(billState.months['2026-12'], '국민카드', billState.settings.cardBillingDays)], [11000, 7000]);
    eq('카드 이름이 비면 0',
      C.cardUsageDetail(billState.months['2026-11'], '', {}), { tx: 0, fixed: 0, total: 0 });
    eq('카드 계좌 이름이 카드 이름을 품어도 그 카드로 셈 (KB국민카드)',
      [C.cardUsageDetail(billState.months['2026-11'], 'KB국민카드', {}).total,
        C.cardUsageDetail(billState.months['2026-11'], '나영국민', {}).total], [115000, 0]);

    /* 이체가 섞여도 연간 집계는 지출·수입만 */
    var tAnnual = C.annualSummary(2026, tState.months);
    eq('이체: 연간 지출에서 제외', tAnnual.rows[11].expense, 273000 + 154000);
    eq('이체: 연간 이체 합계', tAnnual.totals.transfer, 350000);

    /* ---------------------------------------------------- 수입 입금 통장 (v1.6.9) */
    var incomeState = C.normalizeState({
      months: {
        '2026-11': {
          ym: '2026-11',
          txs: [{ id: 'i0', date: '2026-11-25', type: 'income', category: '급여', memo: '11월 월급', amount: 1000000, to: 'acc-living' }]
        },
        '2026-12': {
          ym: '2026-12', salary: 5000000,
          txs: [
            { id: 'i1', date: '2026-12-01', type: 'income', category: '급여', memo: '12월 월급', amount: 2500000, to: 'acc-living' },
            { id: 'i2', date: '2026-12-05', type: 'income', category: '부수입', memo: '중고 판매', amount: 50000, to: 'acc-living' },
            { id: 'i3', date: '2026-12-06', type: 'income', category: '이자', memo: '이자', amount: 1200 },
            { id: 'e1', date: '2026-12-07', type: 'expense', category: '식비', memo: '점심', amount: 12000, method: '국민카드', to: 'acc-living' }
          ]
        }
      },
      accounts: [
        { id: 'acc-living', name: '생활비 통장', opening: 1250000, entries: [] },
        { id: 'acc-travel', name: '여행 통장', opening: 300000, entries: [] },
        { id: 'acc-card', name: '국민카드', kind: 'card', opening: 0, entries: [] }
      ]
    });
    var incDec = incomeState.months['2026-12'];
    eq('수입: 입금 통장(to) 보존', [incDec.txs[0].to, incDec.txs[1].to], ['acc-living', 'acc-living']);
    eq('수입: 통장을 고르지 않으면 칸 없음', incDec.txs[2].to, undefined);
    eq('수입: 지출에는 입금 통장을 안 남김', incDec.txs[3].to, undefined);
    eq('수입: 예전 달 기록도 그대로', incomeState.months['2026-11'].txs[0].to, 'acc-living');
    eq('수입: 월 수입 합계는 그대로', C.monthSummary(incDec).totalIncome, 2551200);
    eq('수입: 지출 합계에 안 들어감', C.monthSummary(incDec).variableExpense, 12000);
    eq('수입: 잔액에 + 반영', C.accountBalance(incomeState.accounts[0], { months: incomeState.months }), 4800000);
    eq('수입: 다른 통장은 그대로', C.accountBalance(incomeState.accounts[1], { months: incomeState.months }), 300000);
    eq('수입: 통장 미지정이면 잔액 변화 없음', C.accountBalance(incomeState.accounts[0], {
      months: { '2026-12': { ym: '2026-12', txs: [{ id: 'x1', type: 'income', amount: 7777 }] } }
    }), 1250000);
    eq('수입: 계좌별 입금 목록', C.accountIncomes(incomeState.months, 'acc-living').map(function (t) { return [t.id, t.amount, t.dir, t.ym]; }),
      [['i0', 1000000, 'in', '2026-11'], ['i1', 2500000, 'in', '2026-12'], ['i2', 50000, 'in', '2026-12']]);
    eq('수입: incomeNet 합계', C.incomeNet(incomeState.months, 'acc-living'), 3550000);
    eq('수입: 없는 계좌는 0', C.incomeNet(incomeState.months, 'acc-nope'), 0);
    eq('수입: 계좌 입출금 목록에 수입 포함', C.accountMoves(incomeState.accounts[0], incomeState.months).map(function (m) { return [m.kind, m.amount]; }),
      [['income', 50000], ['income', 2500000], ['income', 1000000]]);
    var incSeries = C.accountSeries(incomeState.accounts[0], { months: incomeState.months });
    eq('수입: 잔액 시계열 마지막 = 잔액', incSeries[incSeries.length - 1].balance, 4800000);
    eq('수입: 통장 합계에 반영', C.accountsTotal(incomeState.accounts.slice(0, 2), { months: incomeState.months }), 5100000);
    eq('수입: JSON 백업에도 보존', C.normalizeState(JSON.parse(JSON.stringify(incomeState))).months['2026-12'].txs[0].to, 'acc-living');

    /* 수정·삭제하면 잔액도 따라 움직입니다 */
    var incEdited = C.normalizeState({
      months: { '2026-12': { ym: '2026-12', txs: incDec.txs.map(function (t) { return t.id === 'i1' ? Object.assign({}, t, { amount: 3000000 }) : t; }) } },
      accounts: incomeState.accounts
    });
    eq('수입 수정: 금액을 바꾸면 잔액이 따라감', C.accountBalance(incEdited.accounts[0], { months: incEdited.months }), 4300000);
    var incMoved = C.normalizeState({
      months: { '2026-12': { ym: '2026-12', txs: [{ id: 'i1', date: '2026-12-01', type: 'income', amount: 2500000, to: 'acc-travel' }] } },
      accounts: incomeState.accounts
    });
    eq('수입 수정: 통장을 옮기면 두 잔액이 함께 바뀜',
      [C.accountBalance(incMoved.accounts[0], { months: incMoved.months }), C.accountBalance(incMoved.accounts[1], { months: incMoved.months })],
      [1250000, 2800000]);
    var incDeleted = C.normalizeState({
      months: { '2026-12': { ym: '2026-12', txs: [] } },
      accounts: incomeState.accounts
    });
    eq('수입 삭제: 잔액이 원래대로', [C.incomeNet(incDeleted.months, 'acc-living'), C.accountBalance(incDeleted.accounts[0], { months: incDeleted.months })], [0, 1250000]);

    /* 수입·이체·직접 입출금이 한 통장에 섞여도 합이 맞습니다 */
    var mixState = C.normalizeState({
      months: {
        '2026-12': {
          ym: '2026-12', txs: [
            { id: 'mi1', date: '2026-12-01', type: 'income', amount: 2500000, to: 'acc-living' },
            { id: 'mt1', date: '2026-12-10', type: 'transfer', from: 'acc-living', to: 'acc-travel', amount: 1000000, memo: '여행 적립' }
          ]
        }
      },
      accounts: [
        { id: 'acc-living', name: '생활비 통장', opening: 100000, entries: [{ id: 'me1', date: '2026-12-02', memo: '장보기', amount: -40000 }] },
        { id: 'acc-travel', name: '여행 통장', opening: 0, entries: [] }
      ]
    });
    eq('수입+이체+입출금 함께 계산',
      [C.accountBalance(mixState.accounts[0], { months: mixState.months }), C.accountBalance(mixState.accounts[1], { months: mixState.months })],
      [1560000, 1000000]);
    eq('수입+이체: 통장 합계', C.accountsTotal(mixState.accounts, { months: mixState.months }), 2560000);
    eq('수입+이체: 계좌 입출금 순서(최근 먼저)', C.accountMoves(mixState.accounts[0], mixState.months).map(function (mv) { return mv.kind; }),
      ['transfer', 'entry', 'income']);

    /* ---------------------------------------------------- 통장 결제 지출 반영 (v1.6.19) */
    /* 결제수단을 통장으로 고른 지출·고정지출은 그 통장 잔액과 최근 입출금에 -로 반영됩니다 */
    var payState = C.normalizeState({
      months: {
        '2026-11': {
          ym: '2026-11',
          txs: [
            { id: 'pv1', date: '2026-11-20', type: 'expense', category: '식비', memo: '11월 장보기', amount: 80000, method: '생활비 통장' }
          ],
          fixedGroups: []
        },
        '2026-12': {
          ym: '2026-12', salary: 5000000,
          txs: [
            /* 통장으로 결제 */
            { id: 'pe1', date: '2026-12-03', type: 'expense', category: '식비', memo: '하나로마트', amount: 54000, method: '생활비 통장' },
            { id: 'pe2', date: '2026-12-07', type: 'expense', category: '생필품', memo: '세제', amount: 12000, method: '생활비통장' },
            { id: 'pe3', date: '2026-12-09', type: 'expense', category: '교통', memo: '주유', amount: 60000, method: 'acc-living' },
            /* 카드 결제·현금·수입·이체는 통장 지출이 아님 */
            { id: 'pc1', date: '2026-12-05', type: 'expense', category: '식비', memo: '카드 외식', amount: 30000, method: '국민카드' },
            { id: 'pc2', date: '2026-12-06', type: 'expense', category: '식비', memo: '현금 커피', amount: 5000, method: '현금' },
            { id: 'pi1', date: '2026-12-01', type: 'income', category: '급여', memo: '월급', amount: 3000000, to: 'acc-living' },
            { id: 'pt1', date: '2026-12-10', type: 'transfer', from: 'acc-living', to: 'acc-card', amount: 200000, memo: '카드값' }
          ],
          fixedGroups: [
            { id: 'pg1', name: '주거·공과금', items: [
              { id: 'pf1', name: '관리비', expected: 150000, actual: 148000, category: '주거·공과금', kind: 'fixed', day: 5, method: '생활비 통장' },
              { id: 'pf2', name: '가스', expected: 40000, actual: 42000, category: '주거·공과금', kind: 'fixed', day: 'last', method: '생활비 통장' }
            ] },
            { id: 'pg2', name: '저축', items: [
              { id: 'pf3', name: '적금', expected: 100000, actual: 100000, category: '저축', kind: 'saving', day: 25, method: '생활비 통장' }
            ] },
            { id: 'pg3', name: '국민카드', items: [
              { id: 'pf4', name: '통신비', expected: 50000, actual: 50000, category: '통신', kind: 'fixed', day: 15, method: '국민카드' }
            ] }
          ]
        }
      },
      accounts: [
        { id: 'acc-living', name: '생활비 통장', opening: 2000000, entries: [] },
        { id: 'acc-card', name: '국민카드', kind: 'card', opening: 0, entries: [] }
      ]
    });
    var payBank = payState.accounts[0];
    var payCard = payState.accounts[1];
    var payM12 = payState.months['2026-12'];
    eq('통장 지출: 일반 지출을 이름으로 모음',
      C.accountExpenses(payState.months, payBank).filter(function (e) { return !e.fixed; })
        .map(function (e) { return e.id; }).sort(), ['pe1', 'pe2', 'pe3', 'pv1']);
    eq('통장 지출: 고정지출 실지출도 함께',
      C.accountExpenses(payState.months, payBank).filter(function (e) { return e.fixed; })
        .map(function (e) { return [e.id, e.amount, e.date]; }).sort(),
      [['pf1', 148000, '2026-12-05'], ['pf2', 42000, '2026-12-31']]);
    eq('통장 지출: 저축 항목은 빼고 셈', C.expenseNet(payState.months, payBank), 80000 + 54000 + 12000 + 60000 + 148000 + 42000);
    eq('통장 지출: 그 달만 보면 그 달 합계', C.expenseNet({ '2026-12': payM12 }, payBank), 54000 + 12000 + 60000 + 148000 + 42000);
    eq('통장 지출: 카드·현금·수입·이체는 안 셈',
      C.accountExpenses(payState.months, payBank).filter(function (e) { return ['pc1', 'pc2', 'pi1', 'pt1', 'pf3'].indexOf(e.id) >= 0; }).length, 0);
    eq('통장 잔액 = 기초 + 수입 - 이체 - 지출',
      C.accountBalance(payBank, { months: payState.months }),
      2000000 + 3000000 - 200000 - (80000 + 54000 + 12000 + 60000 + 148000 + 42000));
    eq('통장 지출: 수입·고정지출·일반 지출이 함께 계산', C.incomeNet(payState.months, 'acc-living'), 3000000);
    eq('통장 지출: 월 지출 합계는 그대로(예전과 같음)', C.monthSummary(payM12).totalExpense,
      (54000 + 12000 + 60000 + 30000 + 5000) + (148000 + 42000 + 100000 + 50000));
    eq('통장 지출: 카드 계좌는 통장 지출로 세지 않음(중복 차감 없음)',
      [C.expenseNet(payState.months, payCard), C.accountExpenses(payState.months, payCard).length], [0, 0]);
    eq('카드 계좌 잔액은 전월 사용분만 뺌',
      C.accountBalance(payCard, { months: payState.months, cardUsage: 50000 }), 200000 - 50000);
    eq('통장 지출: 최근 입출금에 지출로 표시',
      C.accountMoves(payBank, payState.months).filter(function (mv) { return mv.kind === 'expense'; })
        .map(function (mv) { return [mv.id, mv.amount, mv.dir]; }).sort(),
      [['pe1', -54000, 'out'], ['pe2', -12000, 'out'], ['pe3', -60000, 'out'], ['pf1', -148000, 'out'], ['pf2', -42000, 'out'], ['pv1', -80000, 'out']]);
    eq('통장 지출: 입출금 목록은 최근 날짜가 먼저',
      C.accountMoves(payBank, payState.months).map(function (mv) { return mv.id; }),
      ['pf2', 'pt1', 'pe3', 'pe2', 'pf1', 'pe1', 'pi1', 'pv1']);
    eq('통장 지출: 고정지출 표시 유지',
      C.accountMoves(payBank, payState.months).filter(function (mv) { return mv.kind === 'expense' && mv.fixed; })
        .map(function (mv) { return mv.id; }).sort(), ['pf1', 'pf2']);
    var paySeries = C.accountSeries(payBank, { months: payState.months });
    eq('통장 지출: 잔액 추이 마지막 = 잔액', paySeries[paySeries.length - 1].balance,
      C.accountBalance(payBank, { months: payState.months }));
    eq('통장 지출: 통장 합계에 반영', C.accountsTotal([payBank], { months: payState.months }),
      C.accountBalance(payBank, { months: payState.months }));
    eq('통장 지출: 이름 문자열만 넘기면 이름으로 맞춘 지출만', C.expenseNet(payState.months, '생활비 통장'),
      80000 + 54000 + 12000 + 148000 + 42000);
    eq('통장 지출: 다른 통장은 영향 없음',
      [C.expenseNet(payState.months, { id: 'acc-travel', name: '여행 통장' }),
        C.accountBalance({ id: 'acc-travel', name: '여행 통장', opening: 300000, entries: [] }, { months: payState.months })],
      [0, 300000]);
    ok('통장 지출: 이름 공백·대소문자 정규화', C.methodMatchesAccount('생활비 통장', payBank) &&
      C.methodMatchesAccount('생활비통장', payBank) && C.methodMatchesAccount('acc-living', payBank) &&
      !C.methodMatchesAccount('국민카드', payBank) && !C.methodMatchesAccount('', payBank));

    /* 내역을 고치거나 지우면 통장 잔액도 따라 움직입니다 */
    var payEdited = C.normalizeState({
      months: { '2026-12': { ym: '2026-12', txs: payM12.txs.map(function (t) {
        return t.id === 'pe1' ? Object.assign({}, t, { amount: 64000 }) : t;
      }), fixedGroups: payM12.fixedGroups } },
      accounts: payState.accounts
    });
    eq('통장 지출 수정: 금액을 바꾸면 잔액이 따라감', C.accountBalance(payEdited.accounts[0], { months: payEdited.months }),
      2000000 + 3000000 - 200000 - (64000 + 12000 + 60000 + 148000 + 42000));
    var payMoved = C.normalizeState({
      months: { '2026-12': { ym: '2026-12', txs: payM12.txs.map(function (t) {
        return t.id === 'pe1' ? Object.assign({}, t, { method: '국민카드' }) : t;
      }), fixedGroups: payM12.fixedGroups } },
      accounts: payState.accounts
    });
    eq('통장 지출 수정: 결제수단을 카드로 바꾸면 통장에서 빠짐',
      C.accountBalance(payMoved.accounts[0], { months: payMoved.months }),
      2000000 + 3000000 - 200000 - (12000 + 60000 + 148000 + 42000));
    var payDeleted = C.normalizeState({
      months: { '2026-12': { ym: '2026-12', txs: payM12.txs.filter(function (t) { return t.id !== 'pe1'; }), fixedGroups: payM12.fixedGroups } },
      accounts: payState.accounts
    });
    eq('통장 지출 삭제: 잔액이 원래대로 돌아감', C.accountBalance(payDeleted.accounts[0], { months: payDeleted.months }),
      2000000 + 3000000 - 200000 - (12000 + 60000 + 148000 + 42000));
    var payNoFixed = C.normalizeState({
      months: { '2026-12': { ym: '2026-12', txs: payM12.txs, fixedGroups: [] } },
      accounts: payState.accounts
    });
    eq('통장 지출: 고정지출을 지우면 잔액에서도 빠짐', C.accountBalance(payNoFixed.accounts[0], { months: payNoFixed.months }),
      2000000 + 3000000 - 200000 - (54000 + 12000 + 60000));
    eq('통장 지출: 고정지출로 등록된 지출은 일반 지출에 없어 겹치지 않음',
      C.accountExpenses(payState.months, payBank).filter(function (e) { return e.amount === 148000; }).length, 1);

    /* 동기화 비교에도 입금 통장이 그대로 쓰입니다 */
    if (root.SosoCloud) {
      var cloudA = C.normalizeState({
        months: { '2026-12': { ym: '2026-12', txs: [{ id: 'ci1', date: '2026-12-01', type: 'income', amount: 2500000, to: 'acc-living' }] } },
        accounts: [{ id: 'acc-living', name: '생활비 통장', opening: 0, entries: [] }]
      });
      var cloudCopy = JSON.parse(JSON.stringify(cloudA));
      var cloudOther = JSON.parse(JSON.stringify(cloudA));
      cloudOther.months['2026-12'].txs[0].to = 'acc-travel';
      eq('수입: 같은 입금 통장이면 같은 기록', root.SosoCloud.comparable(cloudA), root.SosoCloud.comparable(cloudCopy));
      ok('수입: 입금 통장이 다르면 다른 기록', root.SosoCloud.comparable(cloudA) !== root.SosoCloud.comparable(cloudOther));
      var cloudNoTo = JSON.parse(JSON.stringify(cloudA));
      delete cloudNoTo.months['2026-12'].txs[0].to;
      ok('수입: 통장 미지정 기록과도 구분', root.SosoCloud.comparable(cloudA) !== root.SosoCloud.comparable(cloudNoTo));

      /* 카테고리 관리(v1.6.15) 이전에 올린 기록은 카테고리 목록이 없습니다 — 기본 목록으로 보고 같은 내용이라야 합니다 */
      var cloudCat = C.normalizeState({ settings: { geminiKey: '' }, months: {}, accounts: [] });
      var cloudOld = JSON.parse(JSON.stringify(cloudCat));
      delete cloudOld.settings.expenseCategories;
      delete cloudOld.settings.incomeCategories;
      ok('동기화: 카테고리 목록이 없던 기록과 기본 목록은 같은 내용', root.SosoCloud.sameData(cloudOld, cloudCat));
      var cloudDeleted = JSON.parse(JSON.stringify(cloudCat));
      cloudDeleted.settings.expenseCategories = ['식비', '기타'];
      ok('동기화: 카테고리를 지우면 다른 기록', root.SosoCloud.comparable(cloudDeleted) !== root.SosoCloud.comparable(cloudCat));
    }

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

    /* ---------------------------------------------------- 매달 고정지출 지출 일자(day) */
    eq('지출 일자: 숫자는 1~31 그대로', [C.normalizeFixedDay(12), C.normalizeFixedDay('7')], [12, 7]);
    eq('지출 일자: 말일은 last', [C.normalizeFixedDay('last'), C.normalizeFixedDay('LAST')], ['last', 'last']);
    eq('지출 일자: 0·빈 값·범위 밖은 0', [C.normalizeFixedDay(0), C.normalizeFixedDay(''), C.normalizeFixedDay(null), C.normalizeFixedDay(32)], [0, 0, 0, 0]);
    eq('지출 일자 배지 글자', [C.fixedDayLabel(12), C.fixedDayLabel('last'), C.fixedDayLabel(0)], ['매월 12일', '매월 말일', '']);
    eq('말일은 그 달 마지막 날',
      [C.fixedDayOfMonth('last', '2026-02'), C.fixedDayOfMonth('last', '2024-02'), C.fixedDayOfMonth('last', '2026-12')],
      [28, 29, 31]);
    eq('31일은 짧은 달에서 그 달 말일로', [C.fixedDayOfMonth(31, '2026-04'), C.fixedDayOfMonth(5, '2026-04')], [30, 5]);

    var dayState = C.normalizeState({ months: { '2026-12': { ym: '2026-12', fixedGroups: [{ name: '구독·통신', items: [
      { name: '넷플릭스', expected: 17000, actual: 0, day: 'last' },
      { name: '유튜브', expected: 14900, actual: 0, day: '12' }
    ] }] } } });
    var dayItems = dayState.months['2026-12'].fixedGroups[0].items;
    eq('정규화: 말일(last) 지출일자 유지', dayItems[0].day, 'last');
    eq('정규화: 숫자 지출일자 유지(문자열도 숫자로)', dayItems[1].day, 12);
    eq('고정지출 합계에도 지출일자가 살아 있음', C.fixedTotals(dayState.months['2026-12']).groups[0].items[0].day, 'last');

    var lastCopy = C.copyFixedStructure(
      C.normalizeMonth('2026-11', { ym: '2026-11', fixedGroups: [{ name: '구독·통신', items: [{ name: '넷플릭스', expected: 17000, actual: 17000, day: 'last' }] }] }),
      C.normalizeMonth('2026-12', { ym: '2026-12' }));
    eq('월 복사: 말일 지출일자도 그대로', lastCopy.fixedGroups[0].items[0].day, 'last');
    eq('월 복사: 이번 달 실지출은 0으로', lastCopy.fixedGroups[0].items[0].actual, 0);

    var calLast = C.calendarMonth(C.normalizeMonth('2026-12', {
      ym: '2026-12', fixedGroups: [{ name: '구독·통신', items: [{ name: '넷플릭스', expected: 17000, actual: 17000, day: 'last' }] }]
    }), { today: '2026-12-31' });
    eq('캘린더: 말일 고정지출은 그 달 마지막 날에', [calLast[30].fixed, calLast[0].fixed], [17000, 0]);

    var monthMap = {
      '2026-10': C.normalizeMonth('2026-10', { ym: '2026-10' }),
      '2026-11': C.normalizeMonth('2026-11', { ym: '2026-11', fixedGroups: [{ name: '국민카드', items: [{ name: '통신비', expected: 50000, actual: 50000, day: 15 }] }] }),
      '2026-12': C.normalizeMonth('2026-12', { ym: '2026-12' })
    };
    eq('새 달: 항목이 있는 가장 가까운 앞 달을 이어받음',
      C.previousFixedMonth(monthMap, '2027-01') && C.previousFixedMonth(monthMap, '2027-01').ym, '2026-11');
    eq('새 달: 앞 달이 없으면 null', C.previousFixedMonth({}, '2027-01'), null);

    /* ---------------------------------------------------- 내역 입력 → 매달 고정지출 등록 */
    var regMap = {
      '2026-12': C.normalizeMonth('2026-12', { ym: '2026-12' }),
      '2027-01': C.normalizeMonth('2027-01', { ym: '2027-01', fixedGroups: [
        { name: '구독·통신', items: [] },
        { name: '국민카드', items: [{ name: '통신비', expected: 50000, actual: 50000, day: 15 }] }
      ] }),
      '2027-02': C.normalizeMonth('2027-02', { ym: '2027-02', fixedGroups: [
        { name: '국민카드', items: [{ name: '통신비', expected: 50000, actual: 0, day: 15 }] }
      ] })
    };
    var reg = C.registerFixedFromTx(regMap, {
      ym: '2026-12', groupName: '구독·통신', name: '넷플릭스', amount: 17000, day: 12, method: '신한카드', category: '통신'
    });
    var regGroup = regMap['2026-12'].fixedGroups[0];
    eq('고정지출 등록: 이번 달에 그룹 생성', [regMap['2026-12'].fixedGroups.length, regGroup.name], [1, '구독·통신']);
    eq('고정지출 등록: 예상·실지출·지출일자', [regGroup.items[0].expected, regGroup.items[0].actual, regGroup.items[0].day], [17000, 17000, 12]);
    eq('고정지출 등록: 결제수단·분류', [regGroup.items[0].method, regGroup.items[0].category], ['신한카드', '통신']);
    var jan = regMap['2027-01'].fixedGroups.filter(function (x) { return x.name === '구독·통신'; })[0];
    ok('고정지출 등록: 이미 있는 다음 달에도 같은 그룹에 추가',
      !!jan && jan.items.length === 1 && [jan.items[0].expected, jan.items[0].actual, jan.items[0].day].join(',') === '17000,0,12', jan && jan.items);
    var feb = regMap['2027-02'].fixedGroups.filter(function (x) { return x.name === '구독·통신'; })[0];
    ok('고정지출 등록: 그룹이 없던 다음 달에도 그룹을 만들어 이어 줌',
      !!feb && feb.items.length === 1 && [feb.items[0].expected, feb.items[0].actual].join(',') === '17000,0', feb && feb.items);
    eq('고정지출 등록: 반영한 달 목록', reg.months.join(','), '2026-12,2027-01,2027-02');

    /* v1.6.14 — 11월 날짜로 고정지출을 등록하면 이미 열려 있는 12월에도 그룹을 만들어 넣습니다
       (12월에 같은 이름 그룹이 없어도 빠지지 않아야 함) */
    var novMap = {
      '2026-11': C.normalizeMonth('2026-11', { ym: '2026-11' }),
      '2026-12': C.normalizeMonth('2026-12', { ym: '2026-12', fixedGroups: [
        { name: '국민카드', items: [{ name: '폰3+TV+인터넷', expected: 270000, actual: 0, day: 4 }] }
      ] })
    };
    var nov = C.registerFixedFromTx(novMap, {
      ym: '2026-11', groupName: '통신', name: '넷플릭스', amount: 17000, day: 12, method: '신한카드', category: '통신'
    });
    var novGroup = novMap['2026-11'].fixedGroups.filter(function (x) { return x.name === '통신'; })[0];
    eq('다른 달(11월)과 그 뒤 12월 모두에 등록', nov.months.join(','), '2026-11,2026-12');
    ok('11월에 카테고리 그룹 생성', !!novGroup && novGroup.items[0].actual === 17000, novGroup && novGroup.items);
    var decGroup = novMap['2026-12'].fixedGroups.filter(function (x) { return x.name === '통신'; })[0];
    ok('12월에도 통신 그룹이 만들어져 보임',
      !!decGroup && decGroup.items[0].expected === 17000 && decGroup.items[0].actual === 0, decGroup && decGroup.items);
    eq('12월의 기존 그룹은 그대로', novMap['2026-12'].fixedGroups[0].items.length, 1);

    /* v1.6.17 — 같은 이름·같은 금액으로 다시 등록하면 중복을 만들지 않습니다 */
    var reg2 = C.registerFixedFromTx(regMap, {
      ym: '2026-12', groupName: '구독·통신', name: '넷플릭스', amount: 17000, day: 'last', method: '신한카드', category: '통신'
    });
    var reg2Items = regMap['2026-12'].fixedGroups[0].items;
    eq('고정지출 등록: 같은 이름·같은 금액은 중복으로 만들지 않음', [reg2Items.length, reg2.created], [1, false]);
    eq('고정지출 등록: 손으로 적은 실지출은 덮지 않음', reg2Items[0].actual, 17000);
    eq('고정지출 등록: 지출 일자는 고른 값으로 바뀜', reg2Items[0].day, 'last');
    eq('고정지출 등록: 예상(예산)은 그대로', reg2Items[0].expected, 17000);

    /* v1.6.17 — 같은 이름(교육 · 교원)이라도 금액이 다른 여러 건을 각각 따로 등록
       (예전에는 이름만 보고 첫 항목의 금액을 덮어써 84,000 다음 건들이 모두 사라졌습니다) */
    var dupMap = {
      '2026-11': C.normalizeMonth('2026-11', { ym: '2026-11' }),
      '2026-12': C.normalizeMonth('2026-12', { ym: '2026-12', fixedGroups: [
        { name: '교육', items: [{ name: '교원', expected: 84000, actual: 0, day: 3 }] }
      ] })
    };
    [84000, 78150, 62900].forEach(function (amt) {
      C.registerFixedFromTx(dupMap, {
        ym: '2026-11', groupName: '교육', name: '교원', amount: amt, day: 3, method: '롯데카드', category: '교육', forceActual: true
      });
    });
    var dupNov = dupMap['2026-11'].fixedGroups[0].items;
    eq('같은 이름·다른 금액: 11월에 세 건이 각각 따로',
      dupNov.map(function (x) { return x.actual; }).sort(function (a, b) { return a - b; }), [62900, 78150, 84000]);
    eq('같은 이름·다른 금액: 11월 항목 id 가 모두 다름',
      dupNov.map(function (x) { return x.id; }).filter(function (v, i, a) { return a.indexOf(v) === i; }).length, 3);
    eq('같은 이름·다른 금액: 11월 총 지출 합계(225,050)', C.monthSummary(dupMap['2026-11']).totalExpense, 225050);
    var dupDec = dupMap['2026-12'].fixedGroups[0].items;
    eq('같은 이름·다른 금액: 12월에도 세 건이 이어짐', dupDec.length, 3);
    eq('같은 이름·다른 금액: 12월 예상 합계(225,050)',
      dupDec.reduce(function (a, x) { return a + x.expected; }, 0), 225050);
    eq('같은 이름·다른 금액: 12월 실지출은 모두 비어 있음',
      dupDec.map(function (x) { return x.actual; }), [0, 0, 0]);
    eq('같은 이름·다른 금액: 12월 기존 84,000 슬롯을 다시 만들지 않음',
      dupDec.filter(function (x) { return x.expected === 84000; }).length, 1);

    /* 같은 내역을 다시 저장(중복 클릭)해도 늘지 않음 */
    C.registerFixedFromTx(dupMap, {
      ym: '2026-11', groupName: '교육', name: '교원', amount: 78150, day: 3, method: '롯데카드', category: '교육', forceActual: true
    });
    eq('같은 이름·다른 금액: 같은 금액을 다시 저장해도 늘지 않음',
      [dupMap['2026-11'].fixedGroups[0].items.length, dupMap['2026-12'].fixedGroups[0].items.length], [3, 3]);

    /* 앞 달에서 넘어온 미납 슬롯(실지출 비어 있음)은 예상이 달라도 그 항목을 채웁니다 */
    var slotMap = { '2026-11': C.normalizeMonth('2026-11', { ym: '2026-11', fixedGroups: [
      { name: '교육', items: [{ name: '교원', expected: 84000, actual: 0, day: 3 }] }
    ] }) };
    C.registerFixedFromTx(slotMap, { ym: '2026-11', groupName: '교육', name: '교원', amount: 78150, day: 5, category: '교육' });
    var slotItems = slotMap['2026-11'].fixedGroups[0].items;
    eq('v1.6.17 미납 슬롯은 새로 만들지 않고 그 항목의 실지출만 채움',
      [slotItems.length, slotItems[0].expected, slotItems[0].actual, slotItems[0].day], [1, 84000, 78150, 5]);

    var fillMap = { '2026-12': C.normalizeMonth('2026-12', { ym: '2026-12', fixedGroups: [
      { name: '구독·통신', items: [{ name: '넷플릭스', expected: 0, actual: 0, day: 0 }] }
    ] }) };
    C.registerFixedFromTx(fillMap, { ym: '2026-12', groupName: '구독·통신', name: '넷플릭스', amount: 17000, day: 12 });
    eq('고정지출 등록: 비어 있던 예상·실지출·지출일자를 채움',
      (function () { var it = fillMap['2026-12'].fixedGroups[0].items[0]; return [it.expected, it.actual, it.day]; })(),
      [17000, 17000, 12]);

    /* ---------------------------------------------------- 빠른 입력(퀵 모드) */
    ok('빠른 입력: 칩 7개', C.QUICK_CATEGORIES.length === 7, C.QUICK_CATEGORIES.length);
    ok('빠른 입력: 칩 카테고리는 모두 기존 카테고리', C.QUICK_CATEGORIES.every(function (q) {
      return C.EXPENSE_CATEGORIES.indexOf(q.category) >= 0;
    }), C.QUICK_CATEGORIES.map(function (q) { return q.category; }));
    eq('빠른 입력: 결제수단 5종', C.QUICK_METHODS, ['국민카드', '현대카드', '롯데카드', '신한카드', '현금/계좌']);
    /* v1.6.13 — 영수증·빠른 입력 결제수단을 예비비 계좌 목록과 맞출 때 쓰는 이름 비교 */
    var methodNames = ['신한카드', '국민카드', '생활비 통장', '현금'];
    eq('결제수단 맞추기: 같은 이름', C.matchMethodName('신한카드', methodNames), '신한카드');
    eq('결제수단 맞추기: 공백 무시', C.matchMethodName('생활비통장', methodNames), '생활비 통장');
    eq('결제수단 맞추기: [카드]·[통장] 표시 무시', C.matchMethodName('[카드] 국민카드', methodNames), '국민카드');
    eq('결제수단 맞추기: 현금', C.matchMethodName('현금', methodNames), '현금');
    eq('결제수단 맞추기: 목록에 없으면 빈 값', C.matchMethodName('KB국민체크', methodNames), '');
    eq('결제수단 맞추기: 빈 값', C.matchMethodName('', methodNames), '');
    eq('결제수단 맞추기: 목록이 비어도 안전', C.matchMethodName('현금', []), '');
    eq('빠른 입력: 금액 칩 라벨 1천/5천/1만/5만',
      C.QUICK_AMOUNTS.map(function (a) { return a.label; }), ['1천', '5천', '1만', '5만']);
    eq('빠른 입력: 금액 칩 값', C.QUICK_AMOUNTS.map(function (a) { return a.value; }), [1000, 5000, 10000, 50000]);
    eq('빠른 입력: 칩 라벨→카테고리(카페·간식=식비)', C.quickCategory('카페·간식').category, '식비');
    eq('빠른 입력: 칩 라벨→카테고리(아이들=자녀)', C.quickCategory('아이들').category, '자녀');
    eq('빠른 입력: 모르는 라벨은 식비', C.quickCategory('없는칩').category, '식비');
    eq('빠른 입력: 칩 이름으로 프리셋 찾기', C.quickPresetFor('아이들').category, '자녀');
    eq('빠른 입력: 카테고리 이름은 프리셋 아님', C.quickPresetFor('구독'), null);

    /* ---------------------------------------------------- 카테고리 관리 (v1.6.15) */
    eq('카테고리 기본: 지출 16개', C.EXPENSE_CATEGORIES.length, 16);
    ok('카테고리 기본: 대출이자 포함 (v1.9.0)', C.EXPENSE_CATEGORIES.indexOf('대출이자') >= 0);
    ok('카테고리 기본: 구독 포함', C.EXPENSE_CATEGORIES.indexOf('구독') >= 0);
    eq('카테고리 기본: 구독은 저축 뒤·기타 앞', C.EXPENSE_CATEGORIES.slice(-3), ['저축', '구독', '기타']);
    eq('카테고리 기본: 수입 4개(기타수입 마지막)', C.INCOME_CATEGORIES, ['급여', '부수입', '이자', '기타수입']);

    var legacyState = C.normalizeState({ settings: { geminiKey: '' }, months: {}, accounts: [] });
    eq('예전 기록: 카테고리 필드가 없으면 기본 목록(구독 포함)', legacyState.settings.expenseCategories, C.EXPENSE_CATEGORIES);
    eq('예전 기록: 수입도 기본 목록', legacyState.settings.incomeCategories, C.INCOME_CATEGORIES);
    var noSubState = C.normalizeState({ settings: { expenseCategories: ['식비', '생필품', '기타'] }, months: {} });
    eq('지운 구독은 다시 넣지 않음 (v1.9.0 대출이자만 한 번 추가)', noSubState.settings.expenseCategories, ['식비', '생필품', '대출이자', '기타']);
    eq('기타는 늘 마지막으로 정리',
      C.normalizeState({ settings: { expenseCategories: ['기타', '식비'] }, months: {} }).settings.expenseCategories,
      ['식비', '대출이자', '기타']);
    var loanDeleted = C.normalizeState({ settings: { catV19: true, expenseCategories: ['식비', '기타'] }, months: {} });
    eq('한 번 정리한 뒤에는 대출이자를 지워도 다시 넣지 않음', loanDeleted.settings.expenseCategories, ['식비', '기타']);
    eq('카테고리 목록: 중복·예약 이름 제거',
      C.normalizeCategoryList(['식비', '식비', '이체', '고정지출', '전체', '기타'], C.EXPENSE_CATEGORIES, '기타'),
      ['식비', '기타']);
    eq('카테고리 목록: 빈 배열이면 기본',
      C.normalizeCategoryList([], C.EXPENSE_CATEGORIES, '기타'), C.EXPENSE_CATEGORIES);
    eq('카테고리 getter: settings 로도 state 로도',
      [C.getExpenseCategories({ settings: { expenseCategories: ['가', '기타'] } }),
       C.getExpenseCategories({ expenseCategories: ['나', '기타'] })],
      [['가', '기타'], ['나', '기타']]);

    var addPet = C.addCategory(C.defaultExpenseCategories(), '반려동물');
    eq('카테고리 추가: 기타 바로 앞에 들어감', addPet.categories.slice(-3), ['구독', '반려동물', '기타']);
    eq('카테고리 추가: 이름 정리(앞뒤 공백)', C.addCategory([], '  반려동물  ').name, '반려동물');
    eq('카테고리 추가: 빈 값 거절', C.addCategory([], '   ').reason, 'empty');
    eq('카테고리 추가: 중복 거절', C.addCategory([], '식비').reason, 'dup');
    eq('카테고리 추가: 예약 이름(이체) 거절', C.addCategory([], '이체').reason, 'reserved');
    eq('카테고리 추가: 예약 이름(고정지출) 거절', C.addCategory([], '고정지출').reason, 'reserved');
    eq('카테고리 추가: 예약 이름(전체) 거절', C.addCategory([], '전체').reason, 'reserved');
    ok('카테고리 추가: 10자까지', C.addCategory([], '가나다라마바사아자차').ok);
    eq('카테고리 추가: 11자는 거절', C.addCategory([], '가나다라마바사아자차카').reason, 'long');
    var rmPet = C.removeCategory(addPet.categories, '반려동물');
    ok('카테고리 삭제', rmPet.ok && rmPet.categories.indexOf('반려동물') < 0);
    eq('카테고리 삭제: 기타는 거절', C.removeCategory(addPet.categories, '기타').reason, 'default');
    eq('카테고리 삭제: 없는 이름', C.removeCategory(addPet.categories, '없는것').reason, 'missing');
    eq('수입 카테고리 추가: 기타수입 앞',
      C.addCategory(C.defaultIncomeCategories(), '이월', 'income').categories, ['급여', '부수입', '이자', '이월', '기타수입']);
    eq('수입 카테고리 삭제: 기타수입은 거절', C.removeCategory(C.defaultIncomeCategories(), '기타수입', 'income').reason, 'default');

    var petCats = addPet.categories;
    var receiptKnown = C.parseReceiptPayload(JSON.stringify({
      store: '멍멍이용품', total: 1000, items: [{ name: '사료', amount: 1000, category: '반려동물' }]
    }), { categories: petCats });
    eq('영수증: 추가한 카테고리를 기타로 덮지 않음', receiptKnown.items[0].category, '반려동물');
    var receiptUnknown = C.parseReceiptPayload(JSON.stringify({
      store: '멍멍이용품', total: 1000, items: [{ name: '사료', amount: 1000, category: '없는분류' }]
    }), { categories: petCats });
    eq('영수증: 목록에 없는 분류만 기타', receiptUnknown.items[0].category, '기타');
    var receiptNoOpts = C.parseReceiptPayload(JSON.stringify({
      store: '멍멍이용품', total: 1000, items: [{ name: '사료', amount: 1000, category: '반려동물' }]
    }));
    eq('영수증: 목록을 안 넘기면 기본 목록 기준', receiptNoOpts.items[0].category, '기타');
    var quickPet = C.addQuickExpense(C.normalizeMonth('2026-12', { ym: '2026-12' }), {
      ym: '2026-12', date: '2026-12-12', amount: 8000, category: '반려동물', label: '반려동물'
    });
    eq('빠른 입력: 추가한 카테고리를 그대로 저장', quickPet.tx.category, '반려동물');
    var quickPreset = C.addQuickExpense(C.normalizeMonth('2026-12', { ym: '2026-12' }), {
      ym: '2026-12', date: '2026-12-12', amount: 3000, label: '카페·간식'
    });
    eq('빠른 입력: 칩 이름은 기존 카테고리·메모로', [quickPreset.tx.category, quickPreset.tx.memo], ['식비', '카페·간식']);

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
    eq('빠른 입력: 음수 금액 그대로 저장', C.addQuickExpense(qMonth, { amount: -3000 }).tx.amount, -3000);
    eq('빠른 입력: 메모 직접 입력이 칩 기본값을 이김',
      C.addQuickExpense(qMonth, { amount: 100, label: '카페·간식', memo: '스타벅스' }).tx.memo, '스타벅스');
    eq('빠른 입력: 합계에 반영', C.monthSummary(qRes.month).variableExpense, 13500);
    eq('빠른 입력: 원본 월은 그대로', qMonth.txs.length, 1);

    /* ---------------------------------------------------- 할부 분할 */
    eq('할부: 선택지 1·2·3·4·5·6·10·12개월', C.INSTALLMENT_MONTHS, [1, 2, 3, 4, 5, 6, 10, 12]);
    eq('할부: 정확히 나뉘면 같은 금액', C.instAmounts(300000, 3), [100000, 100000, 100000]);
    eq('할부: 자투리는 첫 달에', C.instAmounts(100000, 3), [33334, 33333, 33333]);
    eq('할부: 자투리 합계 = 총액', C.instAmounts(100000, 3).reduce(function (s, v) { return s + v; }, 0), 100000);
    eq('할부: 1개월은 한 건', C.instAmounts(300000, 1), [300000]);
    eq('할부: 개월 수 상한 36', C.instMonths(99), 36);
    eq('할부: 개월 수 하한 1', C.instMonths(0), 1);
    eq('할부: 문자열 개월 수', C.instMonths('6'), 6);
    eq('할부: 배지 문구', C.instLabel({ n: 2, of: 3 }), '할부 2/3');
    eq('할부: 일반 내역은 배지 없음', C.instLabel(null), '');
    var instMonth = C.normalizeMonth('2026-12', {
      txs: [{ date: '2026-12-10', amount: 100000, memo: '노트북', category: '여가',
              inst: { id: 'g1', n: 2, of: 3, total: 300000 } }]
    });
    eq('할부: 저장·불러오기 뒤에도 회차 유지', instMonth.txs[0].inst, { id: 'g1', n: 2, of: 3, total: 300000 });
    eq('할부: 회차 범위를 넘으면 마지막 회차로', C.normalizeMonth('2026-12', {
      txs: [{ date: '2026-12-10', amount: 1, inst: { n: 9, of: 3 } }]
    }).txs[0].inst.n, 3);
    eq('할부: 일반 내역에는 inst 키를 만들지 않음',
      Object.prototype.hasOwnProperty.call(C.normalizeMonth('2026-12', { txs: [{ date: '2026-12-10', amount: 1 }] }).txs[0], 'inst'), false);

    /* ---------------------------------------------------- 카드별 청구일 */
    eq('청구일: 카드 4개 키를 늘 둔다', Object.keys(C.normalizeCardBillingDays(null)), ['국민카드', '현대카드', '롯데카드', '신한카드']);
    eq('청구일: 미설정은 null', C.normalizeCardBillingDays(null), { '국민카드': null, '현대카드': null, '롯데카드': null, '신한카드': null });
    eq('청구일: 1~31만 저장', C.normalizeCardBillingDays({ '국민카드': 14, '현대카드': 0, '롯데카드': 32, '신한카드': '25' }),
      { '국민카드': 14, '현대카드': null, '롯데카드': null, '신한카드': 25 });
    eq('청구일: 기본 설정도 4개 키', Object.keys(C.defaultSettings().cardBillingDays), ['국민카드', '현대카드', '롯데카드', '신한카드']);
    eq('청구일: 저장·불러오기 뒤에도 유지',
      C.normalizeState({ settings: { cardBillingDays: { '국민카드': 14 } } }).settings.cardBillingDays,
      { '국민카드': 14, '현대카드': null, '롯데카드': null, '신한카드': null });
    eq('청구일: 카드 이름으로 결제수단 찾기', [C.billingCardKey('국민카드'), C.billingCardKey('KB국민체크')], ['국민카드', '국민카드']);
    eq('청구일: 카드가 아닌 결제수단', [C.billingCardKey('현금'), C.billingCardKey('카카오페이'), C.billingCardKey('')], ['', '', '']);
    eq('청구일: 결제수단에 맞는 청구일',
      [C.billingDayFor({ '국민카드': 14, '현대카드': 25 }, '국민카드'), C.billingDayFor({ '국민카드': 14 }, 'KB국민체크'),
       C.billingDayFor({ '국민카드': 14 }, '현대카드'), C.billingDayFor({ '국민카드': 14 }, '현금')],
      [14, 14, 0, 0]);
    eq('청구일: 1회차는 결제일, 2회차~ 매월 청구일',
      C.instDates('2026-12-10', 3, 14), ['2026-12-10', '2027-01-14', '2027-02-14']);
    eq('청구일: 미설정이면 결제일과 같은 날',
      C.instDates('2026-12-10', 3, 0), ['2026-12-10', '2027-01-10', '2027-02-10']);
    eq('청구일: 그 달에 없는 날은 말일로',
      [C.instDates('2026-12-10', 2, 31)[1], C.instDates('2026-12-10', 4, 31)[2]], ['2027-01-31', '2027-02-28']);
    eq('청구일: 결제일이 31일이고 2월이면 말일',
      C.instDates('2026-12-31', 3, 0), ['2026-12-31', '2027-01-31', '2027-02-28']);
    eq('청구일: 1개월은 결제일 한 건', C.instDates('2026-12-10', 1, 14), ['2026-12-10']);

    /* ------------------------------------ 카드 추가·삭제 (v1.6.6) */
    eq('카드 추가: 기본 4개 뒤에 추가 카드가 이름 순서대로',
      Object.keys(C.normalizeCardBillingDays({ '삼성카드': 20 })),
      ['국민카드', '현대카드', '롯데카드', '신한카드', '삼성카드']);
    eq('카드 추가: 띄어쓰기를 없앤 이름으로 저장',
      C.normalizeCardBillingDays({ '삼성 카드': 20 })['삼성카드'], 20);
    eq('카드 추가: 값은 1~31 또는 null',
      C.normalizeCardBillingDays({ '삼성카드': 20, '우리카드': 0, '하나카드': 32 }),
      { '국민카드': null, '현대카드': null, '롯데카드': null, '신한카드': null,
        '삼성카드': 20, '우리카드': null, '하나카드': null });
    eq('카드 추가: 빈 이름은 넣지 않음', C.addCardBillingDay(null, '   ', 20).reason, 'empty');
    eq('카드 추가: 이미 있는 기본 카드는 중복', C.addCardBillingDay({ '국민카드': 14 }, '국민카드', 20).reason, 'dup');
    eq('카드 추가: 이미 추가한 카드도 중복', C.addCardBillingDay({ '삼성카드': 20 }, '삼성카드', 25).reason, 'dup');
    eq('카드 추가: 띄어쓰기가 다르면 같은 카드로 중복 처리',
      C.addCardBillingDay({ '삼성카드': 20 }, '삼성 카드', 25).reason, 'dup');
    eq('카드 추가: 12자를 넘는 이름은 거절', C.addCardBillingDay(null, '아주아주긴카드이름입니다요', 20).reason, 'long');
    eq('카드 추가: 청구일을 고르지 않으면 거절', C.addCardBillingDay(null, '삼성카드', '').reason, 'day');
    var added = C.addCardBillingDay({ '국민카드': 14 }, ' 삼성카드 ', 20);
    eq('카드 추가: 넣으면 ok와 함께 이름·청구일 저장', [added.ok, added.card, added.days['삼성카드'], added.days['국민카드']],
      [true, '삼성카드', 20, 14]);
    eq('카드 삭제: 추가한 카드는 지워짐',
      Object.keys(C.removeCardBillingDay({ '삼성카드': 20 }, '삼성카드').days),
      ['국민카드', '현대카드', '롯데카드', '신한카드']);
    eq('카드 삭제: 기본 4개는 지우지 않음',
      [C.removeCardBillingDay({ '국민카드': 14 }, '국민카드').ok,
       C.removeCardBillingDay({ '국민카드': 14 }, '국민카드').days['국민카드']], [false, 14]);
    eq('카드 삭제: 없는 카드는 missing', C.removeCardBillingDay(null, '없는카드').reason, 'missing');
    eq('카드 목록: 기본 4개는 늘 들어간다', C.billingCardNames(null),
      ['국민카드', '현대카드', '롯데카드', '신한카드']);
    var withExtra = { '국민카드': 14, '삼성카드': 20, '우리카드': 5 };
    eq('카드 이름 찾기: 추가한 카드도 청구일 적용', C.billingDayFor(withExtra, '삼성카드'), 20);
    eq('카드 이름 찾기: 추가한 카드 이름이 들어간 결제수단도 찾음',
      [C.billingCardKey('삼성카드 체크', withExtra), C.billingDayFor(withExtra, '우리카드(신용)')], ['삼성카드', 5]);
    eq('카드 이름 찾기: 브랜드만 적은 결제수단도 찾음',
      [C.billingCardKey('삼성', withExtra), C.billingCardKey('KB국민체크', withExtra)], ['삼성카드', '국민카드']);
    eq('카드 이름 찾기: 이름이 긴 카드부터 맞춤',
      C.billingCardKey('삼성체크카드', { '삼성카드': 20, '삼성체크카드': 7 }), '삼성체크카드');
    eq('카드 추가: 3개월 할부 2회차부터 20일',
      C.instDates('2026-12-10', 3, C.billingDayFor(withExtra, '삼성카드')),
      ['2026-12-10', '2027-01-20', '2027-02-20']);
    eq('카드 추가: 저장·불러오기 뒤에도 유지',
      C.normalizeState({ settings: { cardBillingDays: { '국민카드': 14, '삼성카드': 20 } } }).settings.cardBillingDays,
      { '국민카드': 14, '현대카드': null, '롯데카드': null, '신한카드': null, '삼성카드': 20 });

    /* ---------------------------------------------------- 상태 정규화·샘플 */
    var norm = C.normalizeState({ theme: 'purple', months: { '2026-12': { salary: '5,000,000' } } });
    eq('정규화: 허용되지 않은 테마는 민트', norm.theme, 'mint');
    eq('정규화: 문자열 금액 파싱', norm.months['2026-12'].salary, 5000000);
    eq('정규화: 누락 항목 기본값', [norm.months['2026-12'].txs.length, norm.months['2026-12'].assets.debt], [0, 0]);
    ok('정규화: AI 설정 기본값', norm.settings.aiProvider === 'gemini' && norm.settings.ollamaModel === 'qwen2.5vl:7b', norm.settings);
    eq('정규화: null 안전', C.normalizeState(null).theme, 'mint');

    /* 치이카와 테마(v1.6.3): 허용 목록에 추가하되 기본값은 민트 그대로 */
    eq('테마: 치이카와 허용 목록에 포함', C.THEMES.indexOf('chiikawa') >= 0, true);
    eq('테마: 치이카와 선택 유지', C.normalizeState({ theme: 'chiikawa' }).theme, 'chiikawa');
    eq('테마: 치이카와 저장 후 다시 정규화해도 유지',
      C.normalizeState(C.normalizeState({ theme: 'chiikawa' })).theme, 'chiikawa');
    eq('테마: 새로 시작한 상태의 기본 테마는 민트', C.sampleState().theme, 'mint');
    eq('테마: 치이카와에서 민트로 되돌리기', C.normalizeState({ theme: 'mint' }).theme, 'mint');

    /* 앱 잠금(v1.6.4): 기본은 꺼짐, 켠 값(해시)만 유지 */
    eq('잠금: 새 상태의 기본값은 꺼짐', C.sampleState().settings.lock, { enabled: false, pinHash: '', setAt: 0 });
    eq('잠금: 잠금 정보가 없던 예전 저장은 꺼짐', C.normalizeState({ theme: 'mint' }).settings.lock, { enabled: false, pinHash: '', setAt: 0 });
    var lockNorm = C.normalizeState({ settings: { lock: { enabled: true, pinHash: 'pabc123', setAt: '1765000000000' } } });
    eq('잠금: 켠 값·해시·설정 시각 유지',
      [lockNorm.settings.lock.enabled, lockNorm.settings.lock.pinHash, lockNorm.settings.lock.setAt],
      [true, 'pabc123', 1765000000000]);
    eq('잠금: 다시 정규화해도 그대로', C.normalizeState(lockNorm).settings.lock, lockNorm.settings.lock);
    eq('잠금: 해시 없이 켜진 값은 꺼짐으로', C.normalizeState({ settings: { lock: { enabled: true, pinHash: '' } } }).settings.lock.enabled, false);
    eq('잠금: 저장 후 사용 기록·금액은 그대로',
      C.normalizeState({ settings: { lock: { enabled: true, pinHash: 'pabc123' } }, months: { '2026-12': { salary: '5,000,000' } } }).months['2026-12'].salary,
      5000000);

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

    var chiikawaKeep = C.sampleState();
    chiikawaKeep.theme = 'chiikawa';
    eq('비우기: 치이카와 테마도 유지', C.clearDataKeepCards(chiikawaKeep, '2026-12').theme, 'chiikawa');
    eq('이번 달 새로 시작: 치이카와 테마도 유지', C.resetKeepFixedExpected(chiikawaKeep, '2026-12').theme, 'chiikawa');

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

    /* ---------------------------------------------------- 이번 달 새로 시작(고정지출 예상만 남기기) */
    var keepSrc = C.sampleState();
    keepSrc.theme = 'pink';
    keepSrc.months['2026-11'].txs = [{ id: 'old', date: '2026-11-05', type: 'expense', category: '식비', memo: '지난달', amount: 12000 }];
    keepSrc.settings.geminiKey = 'AIzaKEEP';
    keepSrc.settings.aiProvider = 'ollama';
    keepSrc.settings.geminiModel = 'gemini-2.5-pro';
    keepSrc.settings.defaultSalary = 4100000;
    keepSrc.settings.cloud = C.normalizeCloudSettings({
      enabled: true,
      config: { apiKey: 'AIzaCFG', projectId: 'soso-home', appId: '1:2:web:3' },
      ledgerId: 'soso-home', docId: 'ledger-soso-home', pinHash: 'hash123', includeKeys: false
    });
    var kept = C.resetKeepFixedExpected(keepSrc, '2026-12');
    var keptMonth = kept.months['2026-12'];
    var keptItems = [];
    keptMonth.fixedGroups.forEach(function (g) { keptItems = keptItems.concat(g.items); });

    eq('예상만 남기기: 지정한 한 달만 남음', Object.keys(kept.months), ['2026-12']);
    eq('예상만 남기기: 그룹 이름·개수 유지', keptMonth.fixedGroups.map(function (g) { return g.name; }), cardNames);
    eq('예상만 남기기: 항목 수 유지(38개)', keptItems.length, 38);
    ok('예상만 남기기: 모든 실지출(actual) 0', keptItems.every(function (it) { return it.actual === 0; }), keptItems.filter(function (it) { return it.actual !== 0; }).slice(0, 3));
    ok('예상만 남기기: 예상 금액은 그대로', keptItems.reduce(function (s, it) { return s + it.expected; }, 0) === 5086000, keptItems.reduce(function (s, it) { return s + it.expected; }, 0));
    eq('예상만 남기기: 이름·분류·결제일·수단·id 유지',
      [keptItems[0].name, keptItems[0].category, keptItems[0].day, keptItems[0].method, keptItems[0].id],
      ['애플 빨간펜', '교육', 1, '국민카드', 'sample-g1-i1']);
    ok('예상만 남기기: 저축 항목의 kind 유지', keptItems.filter(function (it) { return it.name === '저축'; })[0].kind === 'saving', keptItems.filter(function (it) { return it.name === '저축'; })[0]);
    var keptTotals = C.fixedTotals(keptMonth);
    ok('예상만 남기기: 합계 — 예상 5,086,000 / 실지출 0', keptTotals.expected === 5086000 && keptTotals.actual === 0, keptTotals);
    eq('예상만 남기기: 수입·지출 내역 비움', keptMonth.txs.length, 0);
    eq('예상만 남기기: 월급 0', keptMonth.salary, 0);
    ok('예상만 남기기: 자산 0', keptMonth.assets.deposit === 0 && keptMonth.assets.savings === 0 && keptMonth.assets.invest === 0 && keptMonth.assets.debt === 0, keptMonth.assets);
    eq('예상만 남기기: 예비비 통장 비움', kept.accounts, []);
    eq('예상만 남기기: 테마 유지', kept.theme, 'pink');
    eq('예상만 남기기: Gemini 키·모델·제공자 유지', [kept.settings.geminiKey, kept.settings.geminiModel, kept.settings.aiProvider], ['AIzaKEEP', 'gemini-2.5-pro', 'ollama']);
    eq('예상만 남기기: 기본 월급은 0으로', kept.settings.defaultSalary, 0);
    eq('예상만 남기기: 클라우드 연결 정보 유지',
      [kept.settings.cloud.enabled, kept.settings.cloud.ledgerId, kept.settings.cloud.docId, kept.settings.cloud.pinHash, kept.settings.cloud.config && kept.settings.cloud.config.projectId],
      [true, 'soso-home', 'ledger-soso-home', 'hash123', 'soso-home']);
    ok('예상만 남기기: 원본 상태는 변경 없음', keepSrc.months['2026-11'].txs.length === 1 && keepSrc.months['2026-12'].fixedGroups[0].items[0].actual > 0, keepSrc.months['2026-12'].fixedGroups[0].items[0]);

    /* 항목이 비어 있으면(데이터 비우기 후) 샘플 고정지출 예상으로 다시 채움 */
    var blank = C.clearDataKeepCards(C.sampleState(), '2026-12');
    var restored = C.resetKeepFixedExpected(blank, '2026-12');
    var restoredMonth = restored.months['2026-12'];
    var restoredItems = [];
    restoredMonth.fixedGroups.forEach(function (g) { restoredItems = restoredItems.concat(g.items); });
    eq('예상만 남기기: 빈 상태 → 샘플 그룹 9개 복원', restoredMonth.fixedGroups.map(function (g) { return g.name; }), cardNames);
    eq('예상만 남기기: 빈 상태 → 샘플 항목 38개', restoredItems.length, 38);
    ok('예상만 남기기: 복원된 항목은 모두 actual 0', restoredItems.every(function (it) { return it.actual === 0; }), restoredItems.filter(function (it) { return it.actual !== 0; }).slice(0, 3));
    ok('예상만 남기기: 복원된 예상 합계 5,086,000', C.fixedTotals(restoredMonth).expected === 5086000, C.fixedTotals(restoredMonth).expected);
    eq('예상만 남기기: ym 없으면 이번 달 하나', Object.keys(C.resetKeepFixedExpected(keepSrc).months).length, 1);

    /* ---------------------------------------------------- 영수증 AI: 모델 자동 이전·폴백 */
    eq('AI 모델: 기본값은 gemini-3.5-flash-lite', C.defaultSettings().geminiModel, 'gemini-3.5-flash-lite');
    eq('AI 모델: 기본 상수', C.DEFAULT_GEMINI_MODEL, 'gemini-3.5-flash-lite');
    eq('AI 모델: 구형 2.5-flash는 최신 모델로', C.normalizeGeminiModel('gemini-2.5-flash'), 'gemini-3.5-flash-lite');
    eq('AI 모델: 빈 값·공백·null은 최신 모델로',
      [C.normalizeGeminiModel(''), C.normalizeGeminiModel('   '), C.normalizeGeminiModel(null), C.normalizeGeminiModel(undefined)],
      ['gemini-3.5-flash-lite', 'gemini-3.5-flash-lite', 'gemini-3.5-flash-lite', 'gemini-3.5-flash-lite']);
    eq('AI 모델: models/ 접두어 제거', C.normalizeGeminiModel('models/gemini-3.5-flash-lite'), 'gemini-3.5-flash-lite');
    eq('AI 모델: 직접 고른 다른 모델은 그대로', C.normalizeGeminiModel('gemini-2.5-pro'), 'gemini-2.5-pro');

    var migratedModel = C.normalizeState({ settings: { geminiModel: 'gemini-2.5-flash', geminiKey: 'AIzaX' } });
    eq('정규화: 기기에 저장된 구형 모델을 자동 이전', migratedModel.settings.geminiModel, 'gemini-3.5-flash-lite');
    ok('정규화: 모델을 옮겨도 API 키는 그대로', migratedModel.settings.geminiKey === 'AIzaX', migratedModel.settings);
    eq('정규화: 모델이 아예 없으면 최신 모델', C.normalizeState({ settings: {} }).settings.geminiModel, 'gemini-3.5-flash-lite');

    eq('AI 폴백: 시도 순서(저장 모델이 맨 앞, 나머지 후보)', C.geminiModelsToTry('gemini-2.5-flash'),
      ['gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-2.5-flash-lite', 'gemini-1.5-flash']);
    eq('AI 폴백: 후보 모델을 직접 지정하면 그것부터', C.geminiModelsToTry('gemini-3.8-flash'),
      ['gemini-3.8-flash', 'gemini-3.5-flash-lite', 'gemini-2.5-flash-lite', 'gemini-1.5-flash']);
    eq('AI 폴백: 마지막 후보를 지정해도 중복 없음', C.geminiModelsToTry('gemini-1.5-flash').length, 4);
    ok('AI 폴백: 404는 모델 없음 오류', C.isModelUnavailableError(404, 'HTTP 404') === true);
    ok('AI 폴백: "no longer available" 문구를 잡아냄',
      C.isModelUnavailableError(400, 'Gemini 오류: This model models/gemini-2.5-flash is no longer available to new users.') === true);
    ok('AI 폴백: 키 오류(400 API key not valid)는 폴백하지 않음',
      C.isModelUnavailableError(400, 'Gemini 오류: API key not valid. Please pass a valid API key.') === false);
    ok('AI 폴백: 할당량 초과(429)는 폴백하지 않음',
      C.isModelUnavailableError(429, 'Gemini 오류: You exceeded your current quota, please check your plan') === false);
    ok('AI 폴백: 503 과부하는 모델 문제가 아님', C.isModelUnavailableError(503, 'The model is overloaded') === false);

    /* ---------------------------------------------------- 상호명 기반 큰 분류 추론 */
    eq('상호명 분류: 고깃간, 구움 → 식비', C.inferCategoryFromStore('고깃간, 구움'), '식비');
    eq('상호명 분류: 이소카페 → 식비', C.inferCategoryFromStore('이소카페'), '식비');
    eq('상호명 분류: 김밥천국 → 식비', C.inferCategoryFromStore('김밥천국'), '식비');
    eq('상호명 분류: 하나로마트 → 식비', C.inferCategoryFromStore('하나로마트'), '식비');
    eq('상호명 분류: 튼튼약국 → 의료', C.inferCategoryFromStore('튼튼약국'), '의료');
    eq('상호명 분류: 연세치과 → 의료', C.inferCategoryFromStore('연세치과의원'), '의료');
    eq('상호명 분류: SK주유소 → 교통', C.inferCategoryFromStore('SK주유소'), '교통');
    eq('상호명 분류: 공영주차장 → 교통', C.inferCategoryFromStore('공영주차장'), '교통');
    eq('상호명 분류: 도시가스는 교통의 가스보다 주거·공과금', C.inferCategoryFromStore('대구도시가스'), '주거·공과금');
    eq('상호명 분류: 준오헤어 → 의류·미용', C.inferCategoryFromStore('준오헤어'), '의류·미용');
    eq('상호명 분류: 올리브영 → 의류·미용', C.inferCategoryFromStore('올리브영 동성로점'), '의류·미용');
    eq('상호명 분류: 다이소 → 생필품', C.inferCategoryFromStore('다이소 대구점'), '생필품');
    eq('상호명 분류: 모르는 가게·빈 값 → 기타',
      [C.inferCategoryFromStore('알수없는가게'), C.inferCategoryFromStore(''), C.inferCategoryFromStore(null)],
      ['기타', '기타', '기타']);

    /* ---------------------------------------------------- AI JSON 해석(method·큰 분류) */
    var case1Raw = JSON.stringify({
      store: '고깃간, 구움', date: '2026-12-02', total: 99000, method: 'KB국민체크'
    });
    var case1 = C.parseReceiptPayload(case1Raw);
    eq('사용자 영수증 1: 상호명', case1.store, '고깃간, 구움');
    eq('사용자 영수증 1: 날짜', case1.date, '2026-12-02');
    eq('사용자 영수증 1: 총액', case1.total, 99000);
    eq('사용자 영수증 1: 결제수단 method', case1.method, 'KB국민체크');
    eq('사용자 영수증 1: 품목이 비어도 식비 1줄',
      case1.items.map(function (i) { return [i.amount, i.category]; }), [[99000, '식비']]);
    var case1Rows = C.receiptRowsFromItems(case1.items);
    eq('사용자 영수증 1: 저장 줄 1개·식비 99,000원', [case1Rows.length, case1Rows[0].category, case1Rows[0].amount], [1, '식비', 99000]);
    var case1Saved = C.addReceiptRows(C.normalizeMonth('2026-12', { ym: '2026-12' }), {
      date: case1.date, method: case1.method, memo: case1.store, rows: case1Rows
    });
    eq('사용자 영수증 1: 가계부에 1건(날짜·결제수단·상호명·큰 분류)',
      [case1Saved.txs.length, case1Saved.txs[0].date, case1Saved.txs[0].method, case1Saved.txs[0].category, case1Saved.txs[0].amount],
      [1, '2026-12-02', 'KB국민체크', '식비', 99000]);
    ok('사용자 영수증 1: 메모에 상호명이 남음', case1Saved.txs[0].memo.indexOf('고깃간, 구움') === 0, case1Saved.txs[0].memo);
    eq('사용자 영수증 1: 총액만 읽혀도 메모는 상호명만(중복 없음)', case1Saved.txs[0].memo, '고깃간, 구움');

    var case2 = C.parseReceiptPayload({
      store: '이소카페', date: '2026.12.2', total: '9,000원', method: '토스페이'
    });
    eq('사용자 영수증 2: 상호명·날짜(점 표기 정규화)·총액',
      [case2.store, case2.date, case2.total], ['이소카페', '2026-12-02', 9000]);
    eq('사용자 영수증 2: 결제수단 토스페이', case2.method, '토스페이');
    var case2Rows = C.receiptRowsFromItems(case2.items);
    eq('사용자 영수증 2: 식비 9,000원 1줄', [case2Rows.length, case2Rows[0].category, case2Rows[0].amount], [1, '식비', 9000]);

    var multiItems = C.parseReceiptPayload({
      store: '고깃간, 구움', total: 99000, method: '국민카드',
      items: [
        { name: '삼겹살', amount: 45000, category: '식비' },
        { name: '목살', amount: 45000, category: '식비' },
        { name: '공기밥', amount: 9000, category: '식비' }
      ]
    });
    var multiRows = C.receiptRowsFromItems(multiItems.items);
    eq('외식: 품목을 다 읽어도 큰 분류 식비 1줄로 묶임',
      [multiRows.length, multiRows[0].category, multiRows[0].amount], [1, '식비', 99000]);

    var catless = C.parseReceiptPayload({
      store: '이소카페', total: 9000,
      items: [{ name: '아메리카노', amount: 4500 }, { name: '케이크', amount: 4500, category: '간식' }]
    });
    eq('분류가 없거나 목록에 없는 품목은 상호명 분류로 채움',
      catless.items.map(function (i) { return i.category; }), ['식비', '식비']);

    var unknownStore = C.parseReceiptPayload({ store: '알수없는가게', total: 5000, items: [] });
    eq('모르는 가게 + 품목 없음 → 기타 1줄',
      [unknownStore.items.length, unknownStore.items[0].category, unknownStore.items[0].amount], [1, '기타', 5000]);

    var partial = C.parseReceiptPayload({
      store: '하나로마트', total: 30000,
      items: [{ name: '대파', amount: 3000, category: '식비' }, { name: '키친타올', amount: 5000, category: '생필품' }]
    });
    eq('마트: 읽은 품목은 식비·생필품으로 나뉨',
      C.receiptRowsFromItems(partial.items).map(function (r) { return r.category; }).sort(), ['생필품', '식비']);

    var fenced = C.parseReceiptPayload('```json\n{"store":"이소카페","total":9000,"payment":"토스페이"}\n```');
    eq('코드블록 JSON도 읽고 payment 필드도 결제수단으로', [fenced.total, fenced.method, fenced.store], [9000, '토스페이', '이소카페']);

    var noTotal = C.parseReceiptPayload({ store: '이소카페', items: [{ name: '아메리카노', amount: 4500, category: '식비' }] });
    eq('총액이 없으면 지어내지 않고 0으로 둠', noTotal.total, 0);
    eq('총액이 없어도 읽은 품목은 유지', noTotal.items.length, 1);

    /* ---------------------------------------------------- 클라우드: firebaseConfig 파서 */
    var CL = root.SosoCloud;
    ok('클라우드: 모듈 로드', !!CL && CL.VERSION === '1.4.0', CL && CL.VERSION);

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
    ok('클라우드: 설정이 비어 있어도 기본 내장 설정으로 보고 ID 오류만 안내', !v3.ok && v3.errors.length === 1 && v3.errors[0].code === 'ledger_id', v3);
    ok('클라우드: 연결 점검 시 설정값 정리', v2.ok && v2.config.projectId === 'soso-home', v2.config);

    /* ------------------------------------------------ 클라우드: 기본 내장 firebaseConfig (v1.6.1) */
    var def = CL.defaultFirebaseConfig();
    ok('기본 설정: soso-home 프로젝트·앱', def.projectId === 'soso-home' && def.apiKey === 'AIzaSyBX61AuRoYzcxHoy_eL0488TA9p4e5qMe4'
      && def.appId === '1:856688327439:web:a05506d8c6e1c62f191c7a' && def.messagingSenderId === '856688327439', def);
    ok('기본 설정: 필수 키가 다 있음', CL.missingConfigKeys(def).length === 0, CL.missingConfigKeys(def));
    eq('기본 설정: 설정이 없으면 default 를 쓴다고 알려 줌', CL.resolveConfig(null).source, 'default');
    eq('기본 설정: 저장된 설정이 있으면 그 값이 우선', CL.resolveConfig(p1.config).config.apiKey, 'AIzaSyTESTKEY1234');
    eq('기본 설정: 일부만 넣으면 default 로 넘기지 않고 빠진 키를 알려 줌', CL.resolveConfig({ apiKey: 'k' }).source, 'partial');
    var vDef = CL.validateConnection({ config: {}, ledgerId: 'soso-home', pin: 'long-enough-pin' });
    ok('기본 설정: config 없이 공유 ID+비밀번호로 연결 통과', vDef.ok && vDef.configSource === 'default'
      && vDef.docId === CL.buildDocId('soso-home', 'long-enough-pin'), vDef);

    /* ------------------------------------------------ 클라우드: 문서 ID 직접 입력(비밀번호 없이) */
    var DOC = 'test-home~0123456789abcdef';        /* 테스트용 더미 값(실제 문서 해시 아님) */
    var vDirect = CL.validateConnection({ config: {}, ledgerId: DOC, pin: '' });
    ok('문서 ID: firebaseConfig 비우고 비밀번호 없이 연결 통과', vDirect.ok && vDirect.docId === DOC, vDirect);
    eq('문서 ID: docId 는 입력한 전체 문자열', vDirect.docId, DOC);
    eq('문서 ID: 표시용 공유 ID 는 ~ 앞부분', vDirect.ledgerId, 'test-home');
    eq('문서 ID: config 는 기본 내장값', vDirect.configSource, 'default');
    ok('문서 ID: directDoc 표시', vDirect.directDoc === true, vDirect.directDoc);
    ok('문서 ID: 앞뒤·중간 공백은 제거', CL.validateConnection({ ledgerId: ' test-home ~ 0123456789abcdef ', pin: '' }).docId === DOC);
    var vDirectPin = CL.validateConnection({ ledgerId: DOC, pin: 'ignored-pin-1234' });
    ok('문서 ID: 비밀번호를 같이 넣어도 문서 ID 그대로(비밀번호로 다시 해시하지 않음)', vDirectPin.ok && vDirectPin.docId === DOC, vDirectPin.docId);
    ok('문서 ID: 보안 규칙이 그 문서만 연다', CL.rulesText(vDirect.docId).indexOf("docId == '" + DOC + "'") >= 0, CL.rulesText(vDirect.docId));
    ok('문서 ID: 잘못된 모양은 안내', !CL.validateConnection({ ledgerId: 'test-home~' }).ok
      && CL.validateConnection({ ledgerId: 'test-home~' }).errors[0].code === 'doc_id');
    ok('문서 ID: 짧은 키 거부', !CL.validateConnection({ ledgerId: 'test-home~abc' }).ok);
    ok('문서 ID: ~ 가 없으면 기존 공유 ID 방식', CL.parseDocIdInput('soso-home') === null);
    eq('문서 ID: 저장해도 docId·ledgerId 유지', (function () {
      var c = C.normalizeCloudSettings({ enabled: true, config: null, ledgerId: vDirect.ledgerId, docId: vDirect.docId, pinHash: '' });
      return [c.docId, c.ledgerId, c.config];
    })(), [DOC, 'test-home', null]);
    /* 기존 방식 회귀: 공유 ID + 8자 이상 비밀번호는 그대로 해시 경로 */
    var vOld = CL.validateConnection({ config: def, ledgerId: 'soso-home', pin: 'my-long-pin' });
    ok('회귀: 공유 ID+8자 비밀번호 연결 유지', vOld.ok && vOld.directDoc === false
      && vOld.docId === CL.buildDocId('soso-home', 'my-long-pin') && vOld.docId.indexOf('~') > 0, vOld);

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

    /* 양쪽에 기록이 있고 다를 때 — 기본은 더 최근에 저장한 쪽 */
    var otherSt = C.normalizeState({ months: { '2026-12': { ym: '2026-12', txs: [{ date: '2026-12-02', amount: 2000, category: '식비' }] } } });
    var otherDoc = CL.makeDoc(otherSt, { now: 5000, deviceId: 'PC' });
    var pm1 = CL.planMerge(st, otherDoc, { sample: C.sampleState(), localAt: 1000 });
    ok('자동 병합: 클라우드가 최신 → download(newest-cloud)', pm1.action === 'download' && pm1.reason === 'newest-cloud', pm1);
    eq('자동 병합: 판단에 쓴 시각', [pm1.remoteUpdatedAt, pm1.localAt], [5000, 1000]);
    var pm2 = CL.planMerge(st, otherDoc, { sample: C.sampleState(), localAt: 9000 });
    ok('자동 병합: 이 기기가 최신 → upload(newest-local)', pm2.action === 'upload' && pm2.reason === 'newest-local', pm2);
    var pm3 = CL.planMerge(st, otherDoc, { sample: C.sampleState() });
    eq('자동 병합: 이 기기 저장 시각이 없으면(0) 클라우드가 이김', [pm3.action, pm3.reason], ['download', 'newest-cloud']);
    var pm4 = CL.planMerge(st, otherDoc, { sample: C.sampleState(), localAt: 5000 });
    eq('자동 병합: 시각이 같으면 클라우드가 이김', [pm4.action, pm4.reason], ['download', 'newest-cloud']);
    var pm5 = CL.planMerge(st, otherDoc, { sample: C.sampleState(), localAt: 9000, manual: true });
    eq('자동 병합: 직접 비교(manual)만 choose', [pm5.action, pm5.reason], ['choose', 'both-have-data']);
    var pm6 = CL.planMerge(st, CL.makeDoc(st, { now: 5000, deviceId: 'PC' }), { sample: C.sampleState(), localAt: 1000 });
    eq('자동 병합: 내용이 같으면 조용히 same', pm6.action, 'same');
    /* 앱 잠금(v1.6.4): 잠금 정보가 없던 시절 올린 클라우드 기록도 같은 내용으로 판단 */
    var oldDoc = CL.makeDoc(st, { now: 5000, deviceId: 'PC' });
    delete oldDoc.state.settings.lock;
    eq('자동 병합: 잠금 없는 예전 클라우드 기록도 same', CL.planMerge(st, oldDoc, { sample: C.sampleState() }).action, 'same');
    /* 카드별 청구일(v1.6.6): 청구일 칸이 없던 시절 올린 클라우드 기록도 같은 내용으로 판단 */
    var oldDoc2 = CL.makeDoc(st, { now: 5000, deviceId: 'PC' });
    delete oldDoc2.state.settings.cardBillingDays;
    eq('자동 병합: 청구일 없는 예전 클라우드 기록도 same', CL.planMerge(st, oldDoc2, { sample: C.sampleState() }).action, 'same');
    var billState = C.normalizeState(st);
    billState.settings.cardBillingDays['국민카드'] = 14;
    eq('자동 병합: 청구일이 다르면 same 아님 → 최신 쪽으로',
      CL.planMerge(billState, oldDoc2, { sample: C.sampleState(), localAt: 9000 }).action, 'upload');
    var lockState = C.normalizeState(st);
    lockState.settings.lock = { enabled: true, pinHash: 'pabc', setAt: 5000 };
    eq('자동 병합: 잠금이 다르면 same 아님 → 최신 쪽으로',
      CL.planMerge(lockState, oldDoc, { sample: C.sampleState(), localAt: 9000 }).action, 'upload');
    /* 카드 추가(v1.6.6): 추가한 카드의 청구일도 클라우드 비교에 포함 */
    var extraA = C.normalizeState(st);
    extraA.settings.cardBillingDays['삼성카드'] = 20;
    var extraB = C.normalizeState(st);
    extraB.settings.cardBillingDays['삼성카드'] = 25;
    eq('자동 병합: 추가한 카드 청구일이 다르면 same 아님', CL.sameData(extraA, extraB), false);
    var extraDoc = CL.makeDoc(extraA, { now: 5000, deviceId: 'PC', lastRemoteAt: 5000 });
    eq('자동 병합: 추가한 카드 청구일이 같으면 same', CL.planMerge(extraA, extraDoc, { sample: C.sampleState() }).action, 'same');
    var orderA = C.normalizeState(st), orderB = C.normalizeState(st);
    delete orderA.settings.cardBillingDays['삼성카드']; delete orderA.settings.cardBillingDays['우리카드'];
    delete orderB.settings.cardBillingDays['삼성카드']; delete orderB.settings.cardBillingDays['우리카드'];
    orderA.settings.cardBillingDays['삼성카드'] = 20; orderA.settings.cardBillingDays['우리카드'] = 5;
    orderB.settings.cardBillingDays['우리카드'] = 5; orderB.settings.cardBillingDays['삼성카드'] = 20;
    eq('자동 병합: 추가한 카드 저장 순서가 달라도 같은 내용', CL.sameData(orderA, orderB), true);
    eq('클라우드: 추가한 카드 청구일도 올릴 문서에 들어감',
      CL.makeDoc(extraA, { now: 1, deviceId: 'A' }).state.settings.cardBillingDays['삼성카드'], 20);
    /* 계좌 구분(kind)이 없던 시절(v1.6.6 이전)에 올린 클라우드 기록도 같은 내용으로 판단 */
    var kindState = C.normalizeState({
      months: st.months,
      accounts: [{ id: 'a1', name: '생활비 통장', opening: 500000, entries: [] }]
    });
    var oldKindDoc = CL.makeDoc(kindState, { now: 5000, deviceId: 'PC' });
    delete oldKindDoc.state.accounts[0].kind;
    eq('자동 병합: 계좌 구분 없는 예전 클라우드 기록도 same',
      CL.planMerge(kindState, oldKindDoc, { sample: C.sampleState() }).action, 'same');
    var cardKindState = C.normalizeState({
      months: st.months,
      accounts: [{ id: 'a1', name: '생활비 통장', kind: 'card', opening: 500000, entries: [] }]
    });
    eq('자동 병합: 통장→카드로 바뀌면 same 아님', CL.sameData(kindState, cardKindState), false);
    eq('클라우드: 계좌 구분도 올릴 문서에 들어감',
      CL.makeDoc(cardKindState, { now: 1, deviceId: 'A' }).state.accounts[0].kind, 'card');
    /* 앱이 화면을 그리려고 빈 달만 자동 생성한 상태(localChangedAt은 그대로) — 클라우드 최신을 받아야 함 */
    var autoMonth = {}
    autoMonth[C.todayStr().slice(0, 7)] = C.emptyMonth(C.todayStr().slice(0, 7), 0);
    var pm7 = CL.planMerge(C.normalizeState({ months: autoMonth }), CL.makeDoc(st, { now: 5000, deviceId: 'PC' }),
      { sample: C.sampleState(), localAt: 9000 });
    eq('자동 병합: 자동 생성한 빈 달뿐이면 이 기기가 “최신”이어도 클라우드를 받음', [pm7.action, pm7.reason], ['download', 'local-sample']);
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

    /* ================================================== v1.7.0 통장·카드 탭
       카드 탭: 결제 예정 · 선결제 · 청구할인 · 할부 모아보기, 순서 바꾸기 */
    var v17days = C.normalizeCardBillingDays({ '국민카드': 25 });
    var v17months = {
      '2026-11': C.normalizeMonth('2026-11', {
        txs: [
          { id: 't1', date: '2026-11-03', type: 'expense', category: '식비', amount: 50000, method: '국민카드' },
          { id: 't2', date: '2026-11-10', type: 'expense', category: '생필품', amount: 20000, method: 'KB국민카드' },
          { id: 't3', date: '2026-11-15', type: 'expense', category: '식비', amount: 30000, method: '현금' }
        ],
        fixedGroups: [{ id: 'g1', name: '통신', items: [{ id: 'i1', name: '휴대폰', actual: 35000, method: '국민카드', category: '통신' }] }]
      })
    };
    var v17state = C.normalizeState({
      months: v17months,
      accounts: [
        { id: 'bank1', name: '카드결제 통장', kind: 'bank', opening: 1500000, entries: [] },
        {
          id: 'card1', name: 'KB국민카드', kind: 'card', opening: 0, entries: [], linkedBankId: 'bank1',
          adjustments: [{ id: 'a1', ym: '2026-12', amount: -5000, memo: '통신비 할인' }],
          prepayments: [{ id: 'p1', date: '2026-12-24', bankId: 'bank1', amount: 30000, memo: '미리 넣기' }]
        }
      ]
    });
    var v17card = v17state.accounts[1], v17bank = v17state.accounts[0];
    eq('v1.7 카드: 연결 통장·청구할인·선결제가 저장됨',
      [v17card.linkedBankId, v17card.adjustments.length, v17card.prepayments.length], ['bank1', 1, 1]);
    eq('v1.7 통장: 카드용 칸은 만들지 않음',
      [v17bank.linkedBankId, v17bank.adjustments.length, v17bank.prepayments.length], ['', 0, 0]);
    eq('v1.7 카드: 전월 사용액 = 일반 + 고정지출', C.cardUsageDetail(v17months['2026-11'], 'KB국민카드', v17days),
      { tx: 70000, fixed: 35000, total: 105000 });
    var samsungMon = C.normalizeMonth('2026-11', {
      txs: [{ id: 's1', date: '2026-11-05', type: 'expense', category: '식비', amount: 33000, method: '삼성카드' }],
      fixedGroups: [{ id: 'sg', name: '통신', items: [{ id: 'si', name: '인터넷', actual: 22000, method: '삼성카드', category: '통신' }] }]
    });
    eq('v1.7 카드: 청구일 미설정 카드도 이름이 같으면 사용액에 잡힘',
      C.cardUsageDetail(samsungMon, '삼성카드', v17days), { tx: 33000, fixed: 22000, total: 55000 });
    eq('v1.7 카드: 이름이 다른 결제수단은 잡지 않음',
      C.cardUsageDetail(samsungMon, '삼성카드', v17days).tx, 33000);
    eq('v1.7 카드: 카드 비교 키', [C.cardMatchKey('삼성카드', v17days), C.cardMatchKey('KB국민카드', v17days)], ['삼성카드', '국민카드']);
    eq('v1.7 카드: 청구할인 합계', C.cardAdjustTotal(v17card, '2026-12'), 5000);
    eq('v1.7 카드: 다른 달 청구할인은 제외', C.cardAdjustTotal(v17card, '2027-01'), 0);
    eq('v1.7 카드: 선결제 합계(날짜의 달)', C.cardPrepayTotal(v17card, '2026-12'), 30000);
    var v17bill = C.cardBill(v17card, { months: v17state.months, ym: '2026-12', cardBillingDays: v17days });
    eq('v1.7 카드: 최종 출금 예정 = 사용액 - 선결제 - 청구할인',
      [v17bill.usage.total, v17bill.prepay, v17bill.adjust, v17bill.due], [105000, 30000, 5000, 70000]);
    var v17over = C.cardBill({
      name: 'KB국민카드', kind: 'card',
      adjustments: [{ id: 'x', ym: '2026-12', amount: -200000 }]
    }, { months: v17state.months, ym: '2026-12', cardBillingDays: v17days });
    eq('v1.7 카드: 차감이 더 크면 0원으로 보여 줌', [v17over.raw, v17over.due], [-95000, 0]);
    eq('v1.7 통장: 선결제만큼 잔액이 줄어듦',
      C.accountBalance(v17bank, { months: v17state.months, accounts: v17state.accounts }), 1470000);
    eq('v1.7 통장: 선결제를 빼지 않으면 예전 그대로',
      C.accountBalance(v17bank, { months: v17state.months }), 1500000);
    var v17moves = C.accountMoves(v17bank, v17state.months, v17state.accounts);
    ok('v1.7 통장: 입출금 목록에 선결제가 보임', v17moves.some(function (m) {
      return m.kind === 'prepay' && m.amount === -30000 && m.cardId === 'card1';
    }), v17moves);
    var v17series = C.accountSeries(v17bank, { months: v17state.months, accounts: v17state.accounts });
    eq('v1.7 통장: 잔액 시계열에도 선결제 반영',
      v17series[v17series.length - 1].balance, 1470000);

    /* 할부 모아보기 */
    function instTx(id, date, n, of, amount, memo) {
      return { id: id, date: date, type: 'expense', category: '생필품', memo: memo, amount: amount, method: '국민카드',
        inst: { id: 'inst-nb', n: n, of: of, total: 1815000 } };
    }
    var v17instMonths = {};
    var v17base = C.parseYM('2026-11');
    for (var vn = 1; vn <= 14; vn++) {
      var vk = C.addMonths('' + v17base.year + '-' + C.pad2(v17base.month), vn - 1);
      v17instMonths[vk] = C.normalizeMonth(vk, {
        txs: [instTx('ins-' + vn, C.dateStr(vk, vn === 1 ? 10 : 14), vn, 14, 129700, '노트북')]
      });
    }
    var v17inst = C.installmentSummary(v17instMonths, '2026-12')[0];
    eq('v1.7 할부: 그 달 회차·월 납입액', [v17inst.n, v17inst.of, v17inst.monthly], [2, 14, 129700]);
    eq('v1.7 할부: 남은 횟수·금액', [v17inst.remainingCount, v17inst.remainingAmount], [12, 1556400]);
    eq('v1.7 할부: 진행 중 표시', v17inst.done, false);
    var v17done = C.installmentSummary({
      '2027-01': C.normalizeMonth('2027-01', { txs: [instTx('d1', '2027-01-14', 3, 3, 10000, '코트')] })
    }, '2027-02')[0];
    eq('v1.7 할부: 회차가 끝난 할부는 완료', [v17done.remainingCount, v17done.done], [0, true]);

    /* 순서 바꾸기 */
    var mvList = ['식비', '생활', '기타'];
    eq('v1.7 카테고리 순서: ◀', C.moveCategory(mvList, '생활', -1, 'expense').categories, ['생활', '식비', '기타']);
    eq('v1.7 카테고리 순서: ▶', C.moveCategory(mvList, '식비', 1, 'expense').categories, ['생활', '식비', '기타']);
    eq('v1.7 카테고리 순서: 기타는 움직이지 않음',
      [C.moveCategory(mvList, '기타', -1, 'expense').ok, C.moveCategory(mvList, '기타', 1, 'expense').ok], [false, false]);
    eq('v1.7 카테고리 순서: 맨 끝으로는 못 감', C.moveCategory(mvList, '생활', 1, 'expense').ok, false);
    eq('v1.7 카테고리 순서: 수입 카테고리도 같은 규칙',
      C.moveCategory(['급여', '부수입', '기타수입'], '급여', 1, 'income').categories, ['부수입', '급여', '기타수입']);
    var mvAccs = [{ id: 'b1', name: '통장A', kind: 'bank' }, { id: 'c1', name: '카드A', kind: 'card' },
      { id: 'b2', name: '통장B', kind: 'bank' }, { id: 'c2', name: '카드B', kind: 'card' }];
    eq('v1.7 계좌 순서: 통장끼리만 자리 바꿈',
      C.moveAccount(mvAccs, 'b1', 1).accounts.map(function (a) { return a.id; }), ['b2', 'c1', 'b1', 'c2']);
    eq('v1.7 계좌 순서: 카드끼리도',
      C.moveAccount(mvAccs, 'c2', -1).accounts.map(function (a) { return a.id; }), ['b1', 'c2', 'b2', 'c1']);
    eq('v1.7 계좌 순서: 끝에서는 그대로', C.moveAccount(mvAccs, 'b1', -1).ok, false);

    /* 클라우드 동기화 — 새 칸도 비교·저장에 포함 */
    var v17a = C.normalizeState({ months: v17months, accounts: v17state.accounts });
    var v17b = C.normalizeState({ months: v17months, accounts: v17state.accounts });
    v17b.accounts[1].linkedBankId = '';
    eq('v1.7 클라우드: 연결 통장이 다르면 다른 기록', CL.sameData(v17a, v17b), false);
    var v17c = C.normalizeState({ months: v17months, accounts: v17state.accounts });
    v17c.accounts[1].adjustments = [];
    eq('v1.7 클라우드: 청구할인이 다르면 다른 기록', CL.sameData(v17a, v17c), false);
    var v17d = C.normalizeState({ months: v17months, accounts: v17state.accounts });
    v17d.accounts[1].prepayments = [];
    eq('v1.7 클라우드: 선결제가 다르면 다른 기록', CL.sameData(v17a, v17d), false);
    var v17doc = CL.makeDoc(v17a, { now: 100, deviceId: 'PC' });
    eq('v1.7 클라우드: 새 칸이 올릴 문서에 들어감',
      [v17doc.state.accounts[1].linkedBankId, v17doc.state.accounts[1].adjustments.length,
        v17doc.state.accounts[1].prepayments.length], ['bank1', 1, 1]);
    eq('v1.7 클라우드: 같은 내용은 same', CL.planMerge(v17a, CL.makeDoc(v17a, { now: 500 }), { sample: C.sampleState() }).action, 'same');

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

  /* v1.6.15 — 설정에서 추가한 카테고리가 클라우드로 건너가 다른 기기에도 반영되는지 */
  function runCategorySyncTests() {
    var C = root.SosoCore, CL = root.SosoCloud;
    if (!CL) return Promise.resolve();
    var cloud = fakeCloud();
    var sA = C.normalizeState({ months: {} });
    sA.settings.expenseCategories = C.addCategory(sA.settings.expenseCategories, '반려동물').categories;
    var sB = C.normalizeState({ months: {} });
    var tB = fakeTimers();
    var eA, eB;
    eA = CL.createSyncEngine({
      transport: fakeTransport(cloud), timers: fakeTimers(), deviceId: 'A',
      getState: function () { return sA; },
      setState: function (next) { sA = C.normalizeState(next); },
      now: function () { return 1000; }
    });
    return eA.connect({}).then(function () {
      ok('카테고리 동기화: 추가한 카테고리가 클라우드 문서에 들어감',
        !!cloud.doc && (cloud.doc.state.settings.expenseCategories || []).indexOf('반려동물') >= 0,
        cloud.doc && cloud.doc.state.settings.expenseCategories);
      eB = CL.createSyncEngine({
        transport: fakeTransport(cloud), timers: tB, deviceId: 'B',
        getState: function () { return sB; },
        setState: function (next) { sB = C.normalizeState(next); },
        sample: function () { return C.sampleState(); },
        now: function () { return 2000; }
      });
      return eB.connect({ choice: 'cloud' }).then(function () {
        eq('카테고리 동기화: 다른 기기에도 들어감', (sB.settings.expenseCategories || []).slice(-3), ['구독', '반려동물', '기타']);
        eq('카테고리 동기화: 두 기기 내용이 같음', CL.comparable(sA), CL.comparable(sB));
        sB.settings.expenseCategories = C.removeCategory(sB.settings.expenseCategories, '구독').categories;
        eB.schedule(0);
        tB.flush();
        return flushAsync().then(function () {
          return flushAsync();
        });
      }).then(function () {
        eq('카테고리 동기화: 지운 카테고리도 반영', (sA.settings.expenseCategories || []).indexOf('구독'), -1);
        ok('카테고리 동기화: 지운 카테고리가 다시 생기지 않음', (sA.settings.expenseCategories || []).indexOf('구독') < 0);
        eA.stop(); eB.stop();
      });
    });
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

                  /* 3) 양쪽에 기록이 다름 → 더 최근 쪽 자동 적용 (모달 없음) */
                  var remoteState = C.normalizeState({ months: { '2026-12': month('2026-12', [tx('01', 9000), tx('02', 3000)]) } });
                  var cloud4 = fakeCloud();
                  cloud4.doc = CL.makeDoc(remoteState, { now: 5000, deviceId: 'PC' });
                  var sLocal = C.normalizeState({ months: { '2026-12': month('2026-12', [tx('05', 1200)]) } });
                  var merge4 = [];
                  var e4 = CL.createSyncEngine({
                    transport: fakeTransport(cloud4), timers: fakeTimers(), deviceId: 'PHONE',
                    getState: function () { return sLocal; },
                    setState: function (next) { sLocal = C.normalizeState(next); },
                    sample: function () { return C.sampleState(); },
                    getLocalAt: function () { return 1000; },     /* 이 기기 기록은 예전에 저장됨 */
                    onAutoMerge: function (plan, doc) { merge4.push({ plan: plan, doc: doc }); },
                    now: function () { return 1000; }
                  });
                  return e4.connect({}).then(function (res4) {
                    ok('엔진: 클라우드가 최신이면 모달 없이 바로 받음', !res4.needsChoice && res4.plan.action === 'download' && res4.plan.reason === 'newest-cloud', res4);
                    eq('엔진: 클라우드 기록이 이 기기에 적용됨', sLocal.months['2026-12'].txs.length, 2);
                    eq('엔진: 받기만 하고 쓰지 않음', cloud4.writes, 0);
                    ok('엔진: 자동 적용 직전 백업 알림(newest-cloud)', merge4.length === 1 && merge4[0].plan.reason === 'newest-cloud' && !!merge4[0].doc.state, merge4);
                    e4.stop();

                    var cloud5 = fakeCloud();
                    cloud5.doc = CL.makeDoc(remoteState, { now: 5000, deviceId: 'PC' });
                    var s5 = C.normalizeState({ months: { '2026-12': month('2026-12', [tx('05', 1200), tx('06', 500)]) } });
                    var merge5 = [];
                    var e5 = CL.createSyncEngine({
                      transport: fakeTransport(cloud5), timers: fakeTimers(), deviceId: 'PHONE',
                      getState: function () { return s5; },
                      setState: function (next) { s5 = C.normalizeState(next); },
                      sample: function () { return C.sampleState(); },
                      getLocalAt: function () { return 9000; },     /* 이 기기가 더 최근 */
                      onAutoMerge: function (plan, doc) { merge5.push({ plan: plan, doc: doc }); },
                      now: function () { return 9000; }
                    });
                    return e5.connect({}).then(function (r5a) {
                      ok('엔진: 이 기기가 최신이면 모달 없이 올림', !r5a.needsChoice && r5a.plan.action === 'upload' && r5a.plan.reason === 'newest-local', r5a);
                      eq('엔진: 클라우드가 이 기기 기록으로 바뀜', cloud5.doc.state.months['2026-12'].txs.length, 2);
                      ok('엔진: 로컬 승리 백업 = 덮어쓰기 전 클라우드 기록', merge5.length === 1 && merge5[0].plan.reason === 'newest-local' && merge5[0].doc.state.months['2026-12'].txs.length === 2, merge5);
                      e5.stop();

                      /* 3-2) 설정의 “기록 직접 비교” — 연결 없이 읽기만, 다르면 choose */
                      var cloud7 = fakeCloud();
                      cloud7.doc = CL.makeDoc(remoteState, { now: 5000, deviceId: 'PC' });
                      var s7 = C.normalizeState({ months: { '2026-12': month('2026-12', [tx('09', 7000)]) } });
                      var e7 = CL.createSyncEngine({
                        transport: fakeTransport(cloud7), timers: fakeTimers(), deviceId: 'PHONE',
                        getState: function () { return s7; },
                        setState: function (next) { s7 = C.normalizeState(next); },
                        sample: function () { return C.sampleState(); },
                        getLocalAt: function () { return 1000; },
                        now: function () { return 1000; }
                      });
                      return e7.compare().then(function (c7) {
                        ok('엔진: 직접 비교는 다르면 choose', c7.ok && c7.plan.action === 'choose' && !!c7.remote.state, c7.plan);
                        eq('엔진: 직접 비교 요약(이 기기·클라우드)', [c7.plan.local.txs, c7.plan.remote.txs], [1, 2]);
                        eq('엔진: 직접 비교는 쓰지 않음', cloud7.writes, 0);
                        cloud7.doc = CL.makeDoc(s7, { now: 6000, deviceId: 'PHONE' });
                        return e7.compare().then(function (c7b) {
                          ok('엔진: 직접 비교 — 같으면 same', c7b.ok && c7b.plan.action === 'same', c7b.plan);
                          e7.stop();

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

  /* ================================================================ Gemini 모델 폴백 테스트
     실제 API 대신 가짜 호출로 '모델을 쓸 수 없음 → 다음 모델', '키 오류 → 즉시 중단'을 확인합니다. */

  function runGeminiFallbackTests() {
    var C = root.SosoCore;
    var MODELS = ['gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-2.5-flash-lite', 'gemini-1.5-flash'];

    function modelError(status, message) {
      var e = new Error(message);
      e.status = status;
      return e;
    }

    var calls = [];
    return C.tryGeminiModels(MODELS, function (model) {
      calls.push(model);
      if (model === 'gemini-3.5-flash-lite') {
        return Promise.reject(modelError(404, 'Gemini 오류: This model models/gemini-3.5-flash-lite is no longer available to new users.'));
      }
      return Promise.resolve('{"store":"이소카페"}');
    }).then(function (res) {
      eq('AI 폴백: 첫 모델이 404면 다음 모델로 재시도', calls, ['gemini-3.5-flash-lite', 'gemini-3.8-flash']);
      eq('AI 폴백: 성공한 모델을 돌려줌', res.model, 'gemini-3.8-flash');
      eq('AI 폴백: 결과·시도 횟수', [res.text, res.attempts], ['{"store":"이소카페"}', 2]);

      var allCalls = [];
      return C.tryGeminiModels(MODELS, function (model) {
        allCalls.push(model);
        return Promise.reject(modelError(404, 'Gemini 오류: model not found'));
      }).then(function () {
        ok('AI 폴백: 모두 실패하면 거부됨', false, 'resolve');
      }, function (err) {
        eq('AI 폴백: 모든 후보를 순서대로 시도', allCalls, MODELS);
        ok('AI 폴백: 모두 실패 안내에 모델 목록',
          /모두 사용할 수 없어요/.test(err.message) && err.message.indexOf('gemini-1.5-flash') >= 0, err.message);
      });
    }).then(function () {
      var keyCalls = [];
      return C.tryGeminiModels(MODELS, function (model) {
        keyCalls.push(model);
        return Promise.reject(modelError(400, 'Gemini 오류: API key not valid. Please pass a valid API key.'));
      }).then(function () {
        ok('AI 폴백: 키 오류는 폴백하지 않음', false, 'resolve');
      }, function (err) {
        eq('AI 폴백: 키 오류면 한 번만 호출', keyCalls, ['gemini-3.5-flash-lite']);
        ok('AI 폴백: 키 오류 메시지를 그대로 전달', /API key not valid/.test(err.message), err.message);
      });
    }).then(function () {
      var okCalls = [];
      return C.tryGeminiModels(MODELS, function (model) {
        okCalls.push(model);
        return '{"total":99000}';
      }).then(function (res) {
        eq('AI 폴백: 첫 모델이 되던 호출은 한 번만', [okCalls.length, res.model, res.attempts], [1, 'gemini-3.5-flash-lite', 1]);
      });
    });
  }

  /* ================================================================ 매달 반복 이체 테스트 (v1.7.1)
     규칙 정리 → 달별 예정 줄 생성 → 예정은 잔액 그대로 → 체크/해제 시 두 통장 잔액 반영/되돌림
     → 건너뜀 → 뒤 달 채우기 → 해제 → 클라우드 비교(comparable) */
  function runRecurringTransferTests() {
    var C = root.SosoCore;
    var CL = root.SosoCloud;

    function monthOf(ym) {
      return { ym: ym, salary: 0, fixedGroups: [], txs: [], assets: { deposit: 0, savings: 0, invest: 0, debt: 0 } };
    }

    /* --- 규칙 다듬기 */
    var rules = C.normalizeRecurringTransfers([
      { id: 'r1', from: 'a', to: 'b', amount: 10000, memo: '구독', day: 'last', startYm: '2026-12' },
      { id: 'r2', from: 'a', to: 'a', amount: 10000, day: 25, startYm: '2026-12' },
      { id: 'r3', from: 'a', to: 'b', amount: 0, day: 25, startYm: '2026-12' },
      { id: 'r4', from: 'a', to: 'b', amount: 5000, day: 31 },
      { id: 'r1', from: 'a', to: 'b', amount: 7000, day: 1, startYm: '2026-12' }
    ]);
    eq('반복 이체: 같은 통장·금액 없음·시작 달 없음은 버림', rules.map(function (r) { return r.id; }), ['r1']);
    eq('반복 이체: 말일 규칙 유지', [rules[0].day, rules[0].amount, rules[0].active], ['last', 10000, true]);

    /* --- 달별 예정 줄 만들기 */
    var rule = {
      id: 'rec-1', from: 'acc-a', to: 'acc-b', amount: 10000, memo: '구독 적립',
      day: 25, startYm: '2026-12', active: true
    };
    var s = C.normalizeState({
      months: { '2026-11': monthOf('2026-11'), '2026-12': monthOf('2026-12'), '2027-01': monthOf('2027-01') },
      accounts: [
        { id: 'acc-a', name: '생활비 통장', opening: 500000 },
        { id: 'acc-b', name: '적립 통장', opening: 0 }
      ]
    });
    s.recurringTransfers.push(rule);
    var addedDec = C.ensureTransferPlans(s.months['2026-12'], s.recurringTransfers, '2026-12');
    var addedNov = C.ensureTransferPlans(s.months['2026-11'], s.recurringTransfers, '2026-11');
    var addedAgain = C.ensureTransferPlans(s.months['2026-12'], s.recurringTransfers, '2026-12');
    eq('반복 이체: 그 달 예정 줄 자동 생성(한 번만)', [addedDec, addedNov, addedAgain], [1, 0, 0]);
    eq('반복 이체: 시작 달 이전에는 안 생김', s.months['2026-11'].transferPlans.length, 0);
    eq('반복 이체: 예정 상태·날짜·금액', [
      s.months['2026-12'].transferPlans[0].status,
      s.months['2026-12'].transferPlans[0].date,
      s.months['2026-12'].transferPlans[0].amount
    ], ['pending', '2026-12-25', 10000]);
    eq('반복 이체: 예정 줄 id는 규칙+달로 고정', s.months['2026-12'].transferPlans[0].id, 'plan-rec-1-2026-12');
    eq('반복 이체: PC·폰이 같은 달을 열어도 같은 id', C.transferPlanFromRule(rule, '2027-01').id, 'plan-rec-1-2027-01');
    eq('반복 이체: 없는 달·규칙은 그대로', C.ensureTransferPlans(null, s.recurringTransfers, '2026-12'), 0);

    /* --- 말일·짧은 달 */
    var lastRule = { id: 'rec-last', from: 'acc-a', to: 'acc-b', amount: 1000, day: 'last', startYm: '2026-02', active: true };
    eq('반복 이체: 말일은 그 달 마지막 날', [
      C.recurringTransferDate(lastRule, '2026-02'),
      C.recurringTransferDate(lastRule, '2024-02'),
      C.recurringTransferDate(lastRule, '2026-12')
    ], ['2026-02-28', '2024-02-29', '2026-12-31']);
    eq('반복 이체: 31일 규칙은 짧은 달에서 말일로', C.recurringTransferDate({ id: 'x', day: 31 }, '2026-02'), '2026-02-28');
    eq('반복 이체: 날짜 표기', [
      C.recurringDayLabel('2026-12-25'), C.recurringDayLabel('last'), C.recurringDayLabel(25)
    ], ['매월 25일', '매월 말일', '매월 25일']);

    /* --- 예정만 있을 때는 잔액·최근 입출금 그대로 */
    function balOf(id) {
      return C.accountBalance(s.accounts.filter(function (a) { return a.id === id; })[0],
        { months: s.months, accounts: s.accounts });
    }
    var before = [balOf('acc-a'), balOf('acc-b')];
    eq('반복 이체: 예정만 있을 때 두 통장 잔액 그대로', [balOf('acc-a'), balOf('acc-b')], before);
    eq('반복 이체: 예정은 최근 입출금에 안 들어감', C.accountMoves(s.accounts[0], s.months, s.accounts).length, 0);
    eq('반복 이체: 예정은 자산 합계에도 그대로', C.accountsTotal(s.accounts, { months: s.months, accounts: s.accounts }), 500000);

    /* --- ☑ 체크 → 실제 이체 내역 → 두 통장 잔액 반영 */
    var decPlan = s.months['2026-12'].transferPlans[0];
    var made = C.completeTransferPlan(s.months['2026-12'], decPlan);
    ok('반복 이체: 체크하면 이체 내역이 생김', !!made && made.type === 'transfer' && made.source === 'recurring', made);
    eq('반복 이체: 체크하면 완료·txId 연결', [decPlan.status, decPlan.txId === made.id], ['done', true]);
    eq('반복 이체: 보내는 통장 -금액', balOf('acc-a'), before[0] - 10000);
    eq('반복 이체: 받는 통장 +금액', balOf('acc-b'), before[1] + 10000);
    eq('반복 이체: 월 지출 합계에는 안 들어감', C.monthSummary(s.months['2026-12']).variableExpense, 0);
    eq('반복 이체: 최근 입출금에 ⇄ 이체로 나옴', C.accountMoves(s.accounts[0], s.months, s.accounts).length, 1);
    eq('반복 이체: 이미 완료면 또 만들지 않음', C.completeTransferPlan(s.months['2026-12'], decPlan), null);

    /* --- ☐ 체크 풀기 → 잔액 되돌림 */
    ok('반복 이체: 체크를 풀면 이체 내역이 지워짐', C.reopenTransferPlan(s.months, decPlan), 'removed');
    eq('반복 이체: 체크 풀면 상태·잔액 되돌림',
      [decPlan.status, decPlan.txId, balOf('acc-a'), balOf('acc-b')], ['pending', '', before[0], before[1]]);

    /* --- 건너뜀은 잔액 그대로 */
    decPlan.status = 'skipped';
    eq('반복 이체: 건너뜀은 잔액·입출금 그대로',
      [balOf('acc-a'), balOf('acc-b'), C.accountMoves(s.accounts[0], s.months, s.accounts).length],
      [before[0], before[1], 0]);
    decPlan.status = 'pending';

    /* --- 시작 달 이후 이미 열려 있던 달도 채움 */
    eq('반복 이체: 이미 열린 뒤 달도 채움', C.backfillTransferPlans(s.months, s.recurringTransfers, rule.startYm), 1);
    eq('반복 이체: 뒤 달 예정 날짜', C.transferPlansOf(s.months['2027-01'], '2027-01')[0].date, '2027-01-25');
    eq('반복 이체: 시작 달 이전 달은 그대로', s.months['2026-11'].transferPlans.length, 0);

    /* --- 날짜순 정렬 · 그 달 줄만 */
    var m2 = monthOf('2026-12');
    m2.transferPlans = [
      { id: 'p2', ruleId: 'x', from: 'a', to: 'b', date: '2026-12-25', amount: 1, status: 'pending' },
      { id: 'p1', ruleId: 'y', from: 'a', to: 'b', date: '2026-12-05', amount: 1, status: 'pending' },
      { id: 'p3', ruleId: 'z', from: 'a', to: 'b', date: '2026-12-15', amount: 1, status: 'done' },
      { id: 'p4', ruleId: 'w', from: 'a', to: 'b', date: '2027-01-05', amount: 1, status: 'pending' }
    ];
    eq('반복 이체: 그 달 줄만 날짜순', C.transferPlansOf(m2, '2026-12').map(function (p) { return p.id; }), ['p1', 'p3', 'p2']);

    /* --- 해제: 예정·건너뜀은 지우고 완료는 남김 */
    C.completeTransferPlan(s.months['2026-12'], s.months['2026-12'].transferPlans[0]);
    s.months['2027-01'].transferPlans[0].status = 'skipped';
    var removedCount = C.removeRecurringRule(s.months, rule.id, '2026-12');
    eq('반복 이체: 해제하면 예정·건너뜀만 지움', removedCount, 1);
    eq('반복 이체: 해제해도 완료한 이체는 남김',
      [s.months['2026-12'].transferPlans.length, s.months['2026-12'].transferPlans[0].status], [1, 'done']);
    eq('반복 이체: 해제한 달 예정은 사라짐', s.months['2027-01'].transferPlans.length, 0);
    s.recurringTransfers = s.recurringTransfers.filter(function (r) { return r.id !== rule.id; });
    s.months['2027-02'] = monthOf('2027-02');
    eq('반복 이체: 해제한 규칙은 새 줄을 안 만듦',
      C.ensureTransferPlans(s.months['2027-02'], s.recurringTransfers, '2027-02'), 0);

    /* --- 클라우드 비교 (comparable) — 예전 기록과도 같게, 내용이 다르면 다르게 */
    var v170 = {
      theme: 'mint', settings: C.defaultSettings(),
      months: { '2026-12': monthOf('2026-12') }, accounts: []
    };
    var v171 = C.normalizeState(v170);
    ok('반복 이체: v1.7.0 기록과 새 기록을 같은 내용으로 비교', CL.comparable(v170) === CL.comparable(v171), 'diff');
    v171.recurringTransfers.push({
      id: 'rec-1', from: 'a', to: 'b', amount: 10000, memo: '', day: 25, startYm: '2026-12', active: true
    });
    ok('반복 이체: 규칙이 생기면 다른 기록으로 판단', CL.comparable(v170) !== CL.comparable(v171), 'same');

    var base = C.normalizeState(v170);
    base.recurringTransfers = [{
      id: 'rec-1', from: 'a', to: 'b', amount: 10000, memo: '구독', day: 25, startYm: '2026-12', active: true
    }];
    C.ensureTransferPlans(base.months['2026-12'], base.recurringTransfers, '2026-12');
    var twin = JSON.parse(JSON.stringify(base));
    ok('반복 이체: 같은 예정 줄은 같은 기록', CL.comparable(base) === CL.comparable(twin), 'diff');
    twin.months['2026-12'].transferPlans[0].status = 'done';
    twin.months['2026-12'].transferPlans[0].txId = 'tx-9';
    ok('반복 이체: 체크 상태가 다르면 다른 기록', CL.comparable(base) !== CL.comparable(twin), 'same');

    var withTwo = JSON.parse(JSON.stringify(base));
    var extraPlan = { id: 'plan-aaa-first', ruleId: 'rec-2', from: 'a', to: 'b', date: '2026-12-05', amount: 5000, memo: '', status: 'pending', txId: '', edited: false };
    withTwo.months['2026-12'].transferPlans = [extraPlan, withTwo.months['2026-12'].transferPlans[0]];
    var reversed = JSON.parse(JSON.stringify(withTwo));
    reversed.months['2026-12'].transferPlans.reverse();
    ok('반복 이체: 예정 줄 순서가 달라도 같은 기록', CL.comparable(withTwo) === CL.comparable(reversed), 'diff');

    var doc = CL.makeDoc(base, { now: 1000, deviceId: 'PC' });
    ok('반복 이체: 클라우드 문서에 규칙·예정 줄이 실림',
      doc.state.recurringTransfers.length === 1 && doc.state.months['2026-12'].transferPlans.length === 1, doc.state.recurringTransfers);
    ok('반복 이체: 클라우드에서 받은 기록 그대로',
      CL.comparable(C.normalizeState(doc.state)) === CL.comparable(base), 'diff');
  }

  /* ---------------------------------------------------- 카테고리 이름 수정·드래그 (v1.7.2) */
  function runCategoryRenameTests() {
    var C = root.SosoCore;
    var CL = root.SosoCloud;

    /* --- 이름 바꾸기 */
    var r = C.renameCategory({ settings: {} }, '식비', '밥값', 'expense');
    ok('이름 수정: 같은 자리에서 바뀜', r.ok && r.categories[0] === '밥값' && r.newName === '밥값', r);
    eq('이름 수정: 개수 그대로', r.categories.length, C.defaultExpenseCategories().length);
    eq('이름 수정: 앞뒤 공백은 정리', C.renameCategory(r.categories, '밥값', '  끼니  ', 'expense').newName, '끼니');
    eq('이름 수정: 이미 있는 이름은 막음', C.renameCategory(r.categories, '밥값', '생필품', 'expense').reason, 'dup');
    eq('이름 수정: 기본 카테고리는 막음', C.renameCategory(r.categories, '기타', '뭐든', 'expense').reason, 'default');
    eq('이름 수정: 같은 이름은 막음', C.renameCategory(r.categories, '밥값', ' 밥값 ', 'expense').reason, 'same');
    eq('이름 수정: 빈 이름은 막음', C.renameCategory(r.categories, '밥값', '   ', 'expense').reason, 'empty');
    eq('이름 수정: 10자 초과는 막음', C.renameCategory(r.categories, '밥값', '가나다라마바사아자차카', 'expense').reason, 'long');
    eq('이름 수정: 예약 이름은 막음', C.renameCategory(r.categories, '밥값', '전체', 'expense').reason, 'reserved');
    eq('이름 수정: 목록에 없는 이름', C.renameCategory(r.categories, '없는이름', '새이름', 'expense').reason, 'missing');
    var ri = C.renameCategory({ settings: { incomeCategories: ['급여', '부수입', '기타수입'] } }, '급여', '월급', 'income');
    ok('이름 수정: 수입 카테고리도 바뀜', ri.ok && ri.categories[0] === '월급' && ri.categories[2] === '기타수입', ri);
    eq('이름 수정: 수입 기본 카테고리는 막음', C.renameCategory(ri.categories, '기타수입', '기타', 'income').reason, 'default');

    /* --- 지난 기록 함께 바꾸기 */
    var months = {
      '2026-11': {
        txs: [
          { id: 'a', type: 'expense', category: '식비', amount: 1000 },
          { id: 'b', type: 'income', category: '급여', amount: 2000 },
          { id: 'c', type: 'transfer', category: '이체', amount: 3000 },
          { id: 'd', type: 'expense', category: '생필품', amount: 4000 }
        ],
        fixedGroups: [
          { id: 'g1', items: [
            { id: 'i1', category: '식비', kind: 'fixed', expected: 10, actual: 10 },
            { id: 'i2', category: '식비', kind: 'saving', expected: 20, actual: 20 },
            { id: 'i3', category: '교통', kind: 'fixed', expected: 30, actual: 30 }
          ] }
        ]
      },
      '2026-12': {
        txs: [{ id: 'e', type: 'expense', category: '식비', amount: 5000 }],
        fixedGroups: []
      }
    };
    var rec = C.renameCategoryRecords(months, '식비', '밥값', 'expense');
    eq('지난 기록: 바뀐 건수', [rec.txCount, rec.itemCount], [2, 2]);
    eq('지난 기록: 모든 달 내역 바뀜',
      [months['2026-11'].txs[0].category, months['2026-12'].txs[0].category], ['밥값', '밥값']);
    eq('지난 기록: 수입·이체·다른 카테고리는 그대로',
      [months['2026-11'].txs[1].category, months['2026-11'].txs[2].category, months['2026-11'].txs[3].category],
      ['급여', '이체', '생필품']);
    eq('지난 기록: 고정지출 항목 카테고리 바뀜',
      months['2026-11'].fixedGroups[0].items.map(function (i) { return i.category; }), ['밥값', '밥값', '교통']);
    eq('지난 기록: 고정지출 kind 는 건드리지 않음',
      months['2026-11'].fixedGroups[0].items.map(function (i) { return i.kind; }), ['fixed', 'saving', 'fixed']);

    var months2 = { '2026-12': { txs: [{ type: 'income', category: '급여' }], fixedGroups: [] } };
    C.renameCategoryRecords(months2, '급여', '월급', 'income');
    eq('지난 기록: 수입 내역도 함께 바뀜', months2['2026-12'].txs[0].category, '월급');
    eq('지난 기록: 없는 이름은 0건', JSON.stringify(C.renameCategoryRecords(months2, '없음', '있음', 'expense')), '{"txCount":0,"itemCount":0}');
    eq('지난 기록: 값이 비면 아무것도 안 함', JSON.stringify(C.renameCategoryRecords(null, 'a', 'b', 'expense')), '{"txCount":0,"itemCount":0}');

    /* --- 카테고리 드래그(원하는 자리로) */
    var mv = C.moveCategoryTo({ settings: {} }, '식비', 2, 'expense');
    eq('카테고리 드래그: 식비를 3번째로', mv.categories.slice(0, 4), ['생필품', '교통', '식비', '주거·공과금']);
    eq('카테고리 드래그: 기타는 맨 끝', mv.categories[mv.categories.length - 1], '기타');
    eq('카테고리 드래그: 맨 앞으로', C.moveCategoryTo({ settings: {} }, '구독', 0, 'expense').categories[0], '구독');
    eq('카테고리 드래그: 끝으로 밀어도 기타 앞',
      C.moveCategoryTo({ settings: {} }, '식비', 99, 'expense').categories.slice(-2), ['식비', '기타']);
    eq('카테고리 드래그: 음수는 맨 앞', C.moveCategoryTo({ settings: {} }, '교육', -5, 'expense').categories[0], '교육');
    eq('카테고리 드래그: 기타는 못 옮김', C.moveCategoryTo({ settings: {} }, '기타', 0, 'expense').reason, 'locked');
    eq('카테고리 드래그: 수입도 됨',
      C.moveCategoryTo({ settings: {} }, '급여', 2, 'income').categories, ['부수입', '이자', '급여', '기타수입']);
    var same = C.moveCategoryTo({ settings: {} }, '식비', 0, 'expense');
    eq('카테고리 드래그: 제자리면 그대로', [same.ok, same.from, same.to], [true, 0, 0]);

    /* --- 계좌 드래그(같은 구분 안에서만) --- */
    var accs = [
      { id: 'b1', kind: 'bank' }, { id: 'c1', kind: 'card' },
      { id: 'b2', kind: 'bank' }, { id: 'c2', kind: 'card' }, { id: 'b3', kind: 'bank' }
    ];
    eq('계좌 드래그: 통장 3 → 맨 앞',
      C.moveAccountTo(accs, 'b3', 0).accounts.map(function (a) { return a.id; }), ['b3', 'b1', 'c1', 'b2', 'c2']);
    eq('계좌 드래그: 통장 1 → 끝',
      C.moveAccountTo(accs, 'b1', 2).accounts.map(function (a) { return a.id; }), ['c1', 'b2', 'c2', 'b3', 'b1']);
    eq('계좌 드래그: 카드끼리만',
      C.moveAccountTo(accs, 'c1', 1).accounts.map(function (a) { return a.id; }), ['b1', 'b2', 'c2', 'c1', 'b3']);
    eq('계좌 드래그: 제자리면 moved=false', C.moveAccountTo(accs, 'c1', 0).moved, false);
    eq('계좌 드래그: 없는 계좌는 그대로', [C.moveAccountTo(accs, 'zz', 0).ok, C.moveAccountTo(accs, 'zz', 0).accounts.length], [false, 5]);
    eq('계좌 드래그: 큰 값은 같은 구분의 맨 끝',
      C.moveAccountTo(accs, 'c1', 99).accounts.map(function (a) { return a.id; }), ['b1', 'b2', 'c2', 'c1', 'b3']);

    /* --- 같은 내용인지 비교(클라우드) — 순서·이름이 다르면 다른 기록 */
    var base = C.normalizeState({ months: { '2026-12': { txs: [{ id: 'x', type: 'expense', category: '식비', amount: 1000 }] } } });
    var renamed = JSON.parse(JSON.stringify(base));
    renamed.settings.expenseCategories = C.renameCategory(base.settings, '식비', '밥값', 'expense').categories;
    C.renameCategoryRecords(renamed.months, '식비', '밥값', 'expense');
    ok('이름 수정: 다른 기록으로 판단', CL.comparable(base) !== CL.comparable(renamed), 'same');
    var moved2 = JSON.parse(JSON.stringify(base));
    moved2.settings.expenseCategories = C.moveCategoryTo(base.settings, '식비', 3, 'expense').categories;
    ok('카테고리 순서: 다른 기록으로 판단', CL.comparable(base) !== CL.comparable(moved2), 'same');
    var sameOrder = JSON.parse(JSON.stringify(base));
    ok('카테고리 순서: 그대로면 같은 기록', CL.comparable(base) === CL.comparable(sameOrder), 'diff');
    var accsA = C.normalizeState({ accounts: [{ id: 'b1', kind: 'bank', name: 'A' }, { id: 'b2', kind: 'bank', name: 'B' }] });
    var accsB = JSON.parse(JSON.stringify(accsA));
    accsB.accounts = C.moveAccountTo(accsA.accounts, 'b2', 0).accounts;
    ok('계좌 순서: 다른 기록으로 판단', CL.comparable(accsA) !== CL.comparable(accsB), 'same');
    var doc = CL.makeDoc(renamed, { now: 1, deviceId: 'PC' });
    eq('이름 수정: 클라우드 문서에 바뀐 이름', doc.state.settings.expenseCategories[0], '밥값');
    eq('이름 수정: 클라우드 문서에 바뀐 내역', doc.state.months['2026-12'].txs[0].category, '밥값');
  }

  /* 고정지출 그룹 안 항목 정렬 (v1.7.3) */
  function runFixedSortTests() {
    var C = root.SosoCore;

    /* --- 기준 이름·기본값 */
    eq('정렬: 세 가지 기준', C.FIXED_SORTS, ['name', 'day', 'input']);
    eq('정렬: 기준 이름', [C.FIXED_SORT_LABEL.name, C.FIXED_SORT_LABEL.day, C.FIXED_SORT_LABEL.input], ['가나다순', '지출일순', '입력순']);
    eq('정렬: 모르는 값은 입력순', C.fixedSortMode('무엇'), 'input');
    eq('정렬: 기준 그대로 읽기', [C.fixedSortMode('name'), C.fixedSortMode('day'), C.fixedSortMode('input')], ['name', 'day', 'input']);
    eq('정렬: 모드 없음도 입력순', C.fixedSortMode(undefined), 'input');

    /* --- 지출일 값: 말일 32, 일자 없음 99 */
    eq('정렬: 지출일 값', [C.fixedSortDay(1), C.fixedSortDay(31), C.fixedSortDay('last'), C.fixedSortDay(0), C.fixedSortDay(undefined), C.fixedSortDay(40)],
      [1, 31, 32, 99, 99, 99]);

    /* --- 가나다순 */
    var items = [
      { id: 'a', name: '피아노 학원', day: 25 },
      { id: 'b', name: '교원 (구몬)', day: 10 },
      { id: 'c', name: '미술 학원', day: 5 },
      { id: 'd', name: '교원 (빨간펜)', day: 15 }
    ];
    eq('정렬 가나다순: 이름 순서', C.fixedSortItems(items, 'name').map(function (x) { return x.id; }), ['b', 'd', 'c', 'a']);
    eq('정렬 가나다순: 원본은 그대로', items.map(function (x) { return x.id; }), ['a', 'b', 'c', 'd']);

    /* 같은 이름이면 지출일 순 — 일자 없는 항목이 맨 뒤 */
    var same = [
      { id: 'x1', name: '교원', day: 20 },
      { id: 'x2', name: '교원', day: 0 },
      { id: 'x3', name: '교원', day: 3 },
      { id: 'x4', name: '교원', day: 'last' }
    ];
    eq('정렬 가나다순: 같은 이름은 지출일순', C.fixedSortItems(same, 'name').map(function (x) { return x.id; }), ['x3', 'x1', 'x4', 'x2']);

    /* 한글 정렬 — 숫자·영문·한글 섞임 */
    var mixed = [
      { id: 'm1', name: 'B보험', day: 1 },
      { id: 'm2', name: '가스', day: 1 },
      { id: 'm3', name: '10월 관리비', day: 1 },
      { id: 'm4', name: '하나카드', day: 1 }
    ];
    eq('정렬 가나다순: 한글·영문·숫자', C.fixedSortItems(mixed, 'name').map(function (x) { return x.name; }),
      ['10월 관리비', 'B보험', '가스', '하나카드']);

    /* --- 지출일순 */
    var days = [
      { id: 'd1', name: '나', day: 0 },
      { id: 'd2', name: '가', day: 31 },
      { id: 'd3', name: '다', day: 'last' },
      { id: 'd4', name: '라', day: 1 },
      { id: 'd5', name: '마', day: 15 }
    ];
    eq('정렬 지출일순: 1일 → 15 → 31 → 말일 → 없음', C.fixedSortItems(days, 'day').map(function (x) { return x.id; }), ['d4', 'd5', 'd2', 'd3', 'd1']);

    /* 같은 날이면 가나다순 */
    var sameDay = [
      { id: 's1', name: '다온이 방과후', day: 25 },
      { id: 's2', name: '가스', day: 25 },
      { id: 's3', name: '나무', day: 25 }
    ];
    eq('정렬 지출일순: 같은 날은 가나다순', C.fixedSortItems(sameDay, 'day').map(function (x) { return x.id; }), ['s2', 's3', 's1']);
    /* 일자 없는 항목끼리도 가나다순 */
    eq('정렬 지출일순: 일자 없음끼리 가나다순',
      C.fixedSortItems([{ id: 'n1', name: '나', day: 0 }, { id: 'n2', name: '가', day: 0 }], 'day').map(function (x) { return x.id; }),
      ['n2', 'n1']);

    /* --- 입력순 */
    eq('정렬 입력순: 그대로', C.fixedSortItems(items, 'input').map(function (x) { return x.id; }), ['a', 'b', 'c', 'd']);
    ok('정렬 입력순: 새 배열', C.fixedSortItems(items, 'input') !== items);
    eq('정렬 입력순: 원본 유지', items.map(function (x) { return x.id; }), ['a', 'b', 'c', 'd']);

    /* --- 빈 목록·값 없음 */
    eq('정렬: 빈 목록', C.fixedSortItems([], 'name'), []);
    eq('정렬: 목록 없음', C.fixedSortItems(null, 'name'), []);
    var noName = [{ id: 'z1', name: undefined, day: 1 }, { id: 'z2', name: '가', day: 1 }];
    eq('정렬: 이름이 비어도 오류 없음', C.fixedSortItems(noName, 'name').map(function (x) { return x.id; }), ['z1', 'z2']);

    /* --- id 보존 · 합계는 그대로 */
    var sorted = C.fixedSortItems(items, 'name');
    eq('정렬: 항목 수 그대로', sorted.length, items.length);
    eq('정렬: 모든 id 보존', sorted.map(function (x) { return x.id; }).sort(), ['a', 'b', 'c', 'd']);
    ok('정렬: 항목 객체 그대로', sorted.every(function (x) { return items.indexOf(x) >= 0; }));

    var month = {
      ym: '2026-12',
      fixedGroups: [{ id: 'g1', name: '국민카드', items: items.slice() }]
    };
    var totals = C.fixedTotals(month);
    var ahead = C.fixedSortItems(totals.groups[0].items, 'day');
    eq('정렬: 합계·개수는 정렬과 무관',
      [ahead.reduce(function (s, i) { return s + i.expected; }, 0), ahead.length],
      [C.fixedTotals(month).expected, C.fixedTotals(month).itemCount]);

    /* --- 실제 저장 모양(샘플)에서 두 보기 모두 같은 규칙 */
    var sample = C.sampleState();
    var fixed = C.fixedTotals(sample.months['2026-12']);
    var edu = fixed.groups.reduce(function (a, g) { return a.concat(g.items.filter(function (it) { return it.category === '교육'; })); }, []);
    var byName = C.fixedSortItems(edu, 'name');
    ok('정렬: 샘플 교육 항목 가나다순', byName.every(function (it, i) {
      if (i === 0) return true;
      var prev = byName[i - 1];
      var c = String(prev.name).localeCompare(String(it.name), 'ko');
      return c < 0 || (c === 0 && C.fixedSortDay(prev.day) <= C.fixedSortDay(it.day));
    }), byName.map(function (x) { return x.name; }));
    var byDay = C.fixedSortItems(edu, 'day');
    ok('정렬: 샘플 교육 항목 지출일순', byDay.every(function (it, i) {
      if (i === 0) return true;
      return C.fixedSortDay(byDay[i - 1].day) <= C.fixedSortDay(it.day);
    }), byDay.map(function (x) { return x.name + ':' + x.day; }));
    eq('정렬: 샘플 입력순은 원래 순서', C.fixedSortItems(edu, 'input').map(function (x) { return x.id; }), edu.map(function (x) { return x.id; }));
  }

  /* ================================================================ 저축성 이체 (v1.7.5)
     직접 체크한 이체만 ‘저축·도약계좌’ 합계에 더하고, 이번 달 총 지출은 그대로인지 확인합니다.
     받는 통장 이름(적금·저축·도약·청약)으로는 절대 자동으로 켜지지 않아야 합니다. */
  function runSavingsTransferTests() {
    var C = root.SosoCore;
    var CL = root.SosoCloud;

    var accounts = [
      { id: 'acc-a', name: '생활비 통장', opening: 1000000 },
      { id: 'acc-doyak', name: '청년도약계좌', opening: 0 },
      { id: 'acc-sav', name: '적금 통장', opening: 0 }
    ];
    var base = C.normalizeState({
      months: {
        '2026-12': {
          ym: '2026-12', salary: 5000000,
          fixedGroups: [{
            id: 'g1', name: '저축', items: [
              { id: 'i1', name: '저축', expected: 600000, actual: 600000, category: '저축', kind: 'saving', day: 25 },
              { id: 'i2', name: '청년도약계좌', expected: 500000, actual: 500000, category: '저축', kind: 'saving', day: 25 }
            ]
          }],
          txs: [
            { id: 't-food', date: '2026-12-03', type: 'expense', category: '식비', memo: '장보기', amount: 40000, method: '국민카드' },
            { id: 't-doyak', date: '2026-12-25', type: 'transfer', from: 'acc-a', to: 'acc-doyak', amount: 300000, memo: '도약계좌' },
            { id: 't-sav', date: '2026-12-26', type: 'transfer', from: 'acc-a', to: 'acc-sav', amount: 200000, memo: '적금' }
          ]
        }
      },
      accounts: accounts
    });
    var m = base.months['2026-12'];
    var fixedSaving = 1100000;   /* 고정지출의 저축 600,000 + 청년도약 500,000 */

    /* --- 통장 이름이 청년도약계좌·적금이어도 체크 전에는 합계에 안 들어감 */
    ok('저축성 이체: 받는 통장이 청년도약계좌여도 자동으로 켜지지 않음', !m.txs[1].includeInSavings, m.txs[1]);
    ok('저축성 이체: 받는 통장이 적금이어도 자동으로 켜지지 않음', !m.txs[2].includeInSavings, m.txs[2]);
    eq('저축성 이체: 체크 전 저축 합계는 고정지출 저축만', C.savingTotal(m), fixedSaving);
    eq('저축성 이체: 체크 전 저축성 이체 합계 0', C.savingsTransferTotal(m), 0);
    eq('저축성 이체: 체크 전 이번 달 총 지출 = 고정 + 변동', C.monthSummary(m).totalExpense, fixedSaving + 40000);

    /* --- 하나만 직접 체크하면 그 이체만 저축 합계에 더해짐 */
    m.txs[1].includeInSavings = true;
    var s1 = C.monthSummary(m);
    eq('저축성 이체: 체크하면 저축 합계에 더해짐', s1.saving, fixedSaving + 300000);
    eq('저축성 이체: 저축성 이체만 따로 센 금액', [s1.savingTransfer, C.savingsTransferTotal(m)], [300000, 300000]);
    eq('저축성 이체: 이번 달 총 지출은 그대로', s1.totalExpense, fixedSaving + 40000);
    eq('저축성 이체: 변동지출도 그대로', s1.variableExpense, 40000);
    eq('저축성 이체: 이체 합계는 따로 셈', s1.transferTotal, 500000);
    eq('저축성 이체: 두 통장 잔액은 예전처럼 반영', [
      C.accountBalance(accounts[0], { months: base.months, accounts: accounts }),
      C.accountBalance(accounts[1], { months: base.months, accounts: accounts })
    ], [500000, 300000]);
    eq('저축성 이체: 무지출 Day 판정은 그대로', C.calendarMonth(m, { today: '2026-12-31' })[25].noSpend, true);

    /* --- 체크를 풀면 원래대로 (수정에서 끄는 경우) */
    m.txs[1].includeInSavings = false;
    eq('저축성 이체: 체크를 풀면 저축 합계에서 빠짐', C.savingTotal(m), fixedSaving);
    eq('저축성 이체: 체크를 풀어도 총 지출은 그대로', C.monthSummary(m).totalExpense, fixedSaving + 40000);
    m.txs[1].includeInSavings = true;
    m.txs[2].includeInSavings = true;
    eq('저축성 이체: 둘 다 체크하면 합쳐서 더해짐', C.savingTotal(m), fixedSaving + 500000);

    /* --- 저장·불러오기·다른 구분과의 관계 */
    var reloaded = C.normalizeMonth('2026-12', m);
    eq('저축성 이체: 저장한 뒤 다시 불러와도 표시가 남음', reloaded.txs[1].includeInSavings, true);
    eq('저축성 이체: 다시 불러와도 저축 합계 같음', C.savingTotal(reloaded), fixedSaving + 500000);
    var off = C.normalizeMonth('2026-12', {
      ym: '2026-12',
      txs: [{ id: 'x', date: '2026-12-25', type: 'transfer', from: 'a', to: 'b', amount: 1000, includeInSavings: false }]
    });
    ok('저축성 이체: 끈 이체는 저장 파일에 빈 칸을 만들지 않음', !('includeInSavings' in off.txs[0]), off.txs[0]);
    eq('저축성 이체: 끈 이체는 저축 합계 0', C.savingTotal(off), 0);
    var expFlag = C.normalizeMonth('2026-12', {
      ym: '2026-12',
      txs: [{ id: 'e', date: '2026-12-25', type: 'expense', category: '식비', amount: 1000, includeInSavings: true }]
    });
    ok('저축성 이체: 지출·수입 내역에는 표시가 붙지 않음', !expFlag.txs[0].includeInSavings, expFlag.txs[0]);
    var incomeFlag = C.normalizeMonth('2026-12', {
      ym: '2026-12',
      txs: [{ id: 'i', date: '2026-12-25', type: 'income', category: '급여', amount: 5000, includeInSavings: true }]
    });
    eq('저축성 이체: 수입은 저축 합계에 안 들어감', C.savingTotal(incomeFlag), 0);

    /* --- 매달 반복 이체도 표시를 이어받음 */
    function recState(flag) {
      var st = C.normalizeState({
        months: { '2026-12': { ym: '2026-12' }, '2027-01': { ym: '2027-01' } },
        accounts: accounts
      });
      st.recurringTransfers.push({
        id: 'rec-1', from: 'acc-a', to: 'acc-doyak', amount: 300000, memo: '도약',
        day: 25, startYm: '2026-12', active: true, includeInSavings: flag
      });
      return st;
    }
    var stOn = recState(true);
    C.ensureTransferPlans(stOn.months['2026-12'], stOn.recurringTransfers, '2026-12');
    C.backfillTransferPlans(stOn.months, stOn.recurringTransfers, '2026-12');
    eq('반복 저축 이체: 규칙의 표시가 예정 줄로 이어짐', stOn.months['2026-12'].transferPlans[0].includeInSavings, true);
    eq('반복 저축 이체: 다음 달 예정 줄에도 이어짐', stOn.months['2027-01'].transferPlans[0].includeInSavings, true);
    eq('반복 저축 이체: 예정만 있을 때는 저축 합계 0', C.savingTotal(stOn.months['2026-12']), 0);
    var recTx = C.completeTransferPlan(stOn.months['2026-12'], stOn.months['2026-12'].transferPlans[0]);
    ok('반복 저축 이체: 체크하면 만든 이체에 표시가 붙음', !!recTx && recTx.includeInSavings === true, recTx);
    eq('반복 저축 이체: 완료하면 저축 합계에 더해짐', C.savingTotal(stOn.months['2026-12']), 300000);
    eq('반복 저축 이체: 완료해도 총 지출은 그대로', C.monthSummary(stOn.months['2026-12']).totalExpense, 0);
    eq('반복 저축 이체: 두 통장 잔액은 예전처럼', [
      C.accountBalance(accounts[0], { months: stOn.months, accounts: accounts }),
      C.accountBalance(accounts[1], { months: stOn.months, accounts: accounts })
    ], [700000, 300000]);
    C.reopenTransferPlan(stOn.months, stOn.months['2026-12'].transferPlans[0]);
    eq('반복 저축 이체: 체크를 풀면 저축 합계도 되돌아감', C.savingTotal(stOn.months['2026-12']), 0);

    var stOff = recState(false);
    C.ensureTransferPlans(stOff.months['2026-12'], stOff.recurringTransfers, '2026-12');
    ok('반복 저축 이체: 표시를 안 한 규칙은 예정 줄도 꺼짐', !stOff.months['2026-12'].transferPlans[0].includeInSavings);
    var offTx = C.completeTransferPlan(stOff.months['2026-12'], stOff.months['2026-12'].transferPlans[0]);
    ok('반복 저축 이체: 표시를 안 했으면 만든 이체도 포함 안 함', !!offTx && !offTx.includeInSavings, offTx);
    eq('반복 저축 이체: 표시를 안 했으면 저축 합계 0', C.savingTotal(stOff.months['2026-12']), 0);
    eq('반복 저축 이체: 저장·불러오기 뒤에도 규칙의 표시 유지',
      C.normalizeState(JSON.parse(JSON.stringify(stOn))).recurringTransfers[0].includeInSavings, true);

    /* --- 클라우드 비교 — 표시가 다르면 다른 기록, 예전 기록과는 같게 */
    var plain = C.normalizeState({
      months: { '2026-12': { ym: '2026-12', txs: [
        { id: 'c1', date: '2026-12-25', type: 'transfer', from: 'a', to: 'b', amount: 1000, memo: '' }
      ] } },
      accounts: []
    });
    var flagged = JSON.parse(JSON.stringify(plain));
    flagged.months['2026-12'].txs[0].includeInSavings = true;
    ok('저축성 이체: 체크가 다르면 다른 기록으로 판단', CL.comparable(plain) !== CL.comparable(flagged), 'same');
    var doc = CL.makeDoc(flagged, { now: 1000, deviceId: 'PC' });
    ok('저축성 이체: 클라우드 문서에 표시가 실림', doc.state.months['2026-12'].txs[0].includeInSavings === true, doc.state.months['2026-12'].txs[0]);
    eq('저축성 이체: 클라우드에서 받은 기록도 저축 합계에 들어감',
      C.savingTotal(C.normalizeState(doc.state).months['2026-12']), 1000);
    var ruleOn = C.normalizeState({ recurringTransfers: [
      { id: 'r1', from: 'a', to: 'b', amount: 1000, day: 25, startYm: '2026-12' },
      { id: 'r2', from: 'a', to: 'c', amount: 2000, day: 25, startYm: '2026-12', includeInSavings: true }
    ] });
    var ruleOff = JSON.parse(JSON.stringify(ruleOn));
    ruleOff.recurringTransfers[1].includeInSavings = false;
    ok('반복 저축 이체: 규칙의 표시가 다르면 다른 기록으로 판단', CL.comparable(ruleOn) !== CL.comparable(ruleOff), 'same');
  }

  /* ================================================================ JSON 내보내기 — API 키 제외 (v1.7.6) */
  function runExportKeyTests() {
    var C = root.SosoCore;
    var FAKE_GEMINI = 'test-gemini-key-do-not-print-0001';
    var FAKE_FIREBASE = 'test-firebase-api-key-0002';

    var live = C.normalizeState({
      theme: 'chiikawa',
      settings: {
        geminiKey: FAKE_GEMINI,
        defaultSalary: 5000000,
        cloud: {
          enabled: true,
          ledgerId: 'soso-home',
          docId: 'doc-abc',
          pinHash: 'hash-xyz',
          includeKeys: true,
          config: { apiKey: FAKE_FIREBASE, projectId: 'soso-proj', appId: '1:2:web:3' }
        }
      },
      months: {
        '2026-12': {
          ym: '2026-12', salary: 5000000,
          fixedGroups: [{ id: 'g1', name: '저축', items: [{ id: 'i1', name: '적금', expected: 300000, actual: 300000, category: '저축', kind: 'saving', day: 25 }] }],
          txs: [{ id: 't1', date: '2026-12-03', type: 'expense', category: '식비', memo: '장보기', amount: 40000, method: '국민카드' }]
        }
      },
      accounts: [{ id: 'acc-a', name: '생활비 통장', opening: 1000000 }]
    });

    var out = C.exportState(live);
    eq('내보내기: Gemini 키는 빈 값으로', out.settings.geminiKey, '');
    eq('내보내기: 클라우드 Firebase apiKey 도 빈 값으로', out.settings.cloud.config.apiKey, '');
    ok('내보내기: 파일 어디에도 Gemini 키가 없음', JSON.stringify(out).indexOf(FAKE_GEMINI) < 0, 'geminiKey exposed');
    ok('내보내기: 파일 어디에도 클라우드 API 키가 없음', JSON.stringify(out).indexOf(FAKE_FIREBASE) < 0, 'cloud apiKey exposed');
    eq('내보내기: 원래 상태의 Gemini 키는 그대로', live.settings.geminiKey, FAKE_GEMINI);
    eq('내보내기: 원래 상태의 클라우드 API 키도 그대로', live.settings.cloud.config.apiKey, FAKE_FIREBASE);

    /* 기록·설정은 그대로 담깁니다(백업 목적 유지) */
    eq('내보내기: 내역이 그대로', [out.months['2026-12'].txs.length, out.months['2026-12'].txs[0].amount], [1, 40000]);
    eq('내보내기: 고정지출·통장·테마도 그대로',
      [out.months['2026-12'].fixedGroups[0].items[0].actual, out.accounts[0].name, out.theme], [300000, '생활비 통장', 'chiikawa']);
    eq('내보내기: 클라우드의 나머지 설정은 남김',
      [out.settings.cloud.ledgerId, out.settings.cloud.config.projectId, out.settings.cloud.config.appId, out.settings.cloud.includeKeys],
      ['soso-home', 'soso-proj', '1:2:web:3', true]);
    eq('내보내기: 다른 설정값도 그대로', out.settings.defaultSalary, 5000000);

    /* 키 칸이 아예 없는 기록·설정에서도 오류 없이 */
    var bare = C.exportState({ months: {}, settings: { defaultSalary: 100 } });
    eq('내보내기: 키 칸·클라우드 설정이 없던 기록도 그대로', [bare.settings.geminiKey === undefined, bare.settings.cloud === undefined, bare.settings.defaultSalary], [true, true, 100]);
    ok('내보내기: 빈 값 대상도 안전', C.exportState(null) && C.exportState(undefined) !== null, 'null');

    /* ---- 불러오기: 새 파일(키 없음) → 이 브라우저의 키를 그대로 ---- */
    var sameDevice = C.importState(out, live);
    eq('불러오기: 새 파일이면 이 기기의 Gemini 키 유지', sameDevice.settings.geminiKey, FAKE_GEMINI);
    eq('불러오기: 새 파일이면 이 기기의 클라우드 API 키 유지', sameDevice.settings.cloud.config.apiKey, FAKE_FIREBASE);
    eq('불러오기: 새 파일이면 연결 정보는 이 기기 것 그대로(프로젝트 안 섞임)',
      sameDevice.settings.cloud.config.projectId, 'soso-proj');
    eq('불러오기: 파일의 기록이 들어옴', sameDevice.months['2026-12'].txs[0].amount, 40000);

    /* 다른 프로젝트에 연결된 기기 — 파일의 projectId 와 이 기기 apiKey 를 섞지 않음 */
    var otherDevice = C.normalizeState({ settings: { cloud: {
      enabled: true, ledgerId: 'my-home', docId: 'doc-mine',
      config: { apiKey: 'test-other-device-key-0005', projectId: 'other-proj', appId: '9:9:web:9' }
    } } });
    var mixed = C.importState(out, otherDevice);
    eq('불러오기: 다른 기기의 연결 정보는 그대로(섞이지 않음)',
      [mixed.settings.cloud.config.apiKey, mixed.settings.cloud.config.projectId, mixed.settings.cloud.config.appId, mixed.settings.cloud.ledgerId],
      ['test-other-device-key-0005', 'other-proj', '9:9:web:9', 'my-home']);
    eq('불러오기: 다른 기기에서도 기록·카테고리는 파일 것', mixed.months['2026-12'].txs[0].memo, '장보기');

    /* 새 기기(저장된 키 없음) → 키는 비어 있고 나머지는 복원 */
    var fresh = C.importState(out, C.normalizeState({}));
    eq('불러오기: 키가 없던 기기에서는 빈 키', fresh.settings.geminiKey, '');
    eq('불러오기: 키가 없던 기기도 기록은 복원', fresh.accounts[0].name, '생활비 통장');

    /* ---- 불러오기: 예전 파일(키 들어 있음) → 파일의 키를 따름 ---- */
    var legacy = C.exportState(live);
    legacy.settings.geminiKey = 'test-legacy-gemini-key-0003';
    legacy.settings.cloud.config.apiKey = 'test-legacy-firebase-key-0004';
    var fromLegacy = C.importState(legacy, live);
    eq('불러오기: 키가 든 예전 파일은 파일의 Gemini 키를 씀', fromLegacy.settings.geminiKey, 'test-legacy-gemini-key-0003');
    eq('불러오기: 키가 든 예전 파일은 파일의 클라우드 키를 씀', fromLegacy.settings.cloud.config.apiKey, 'test-legacy-firebase-key-0004');

    /* ---- 왕복: 내보낸 파일을 다시 불러와도 기록이 같고 키만 기기 값 ---- */
    var back = C.importState(JSON.parse(JSON.stringify(out)), live);
    eq('왕복: 내역·계정·고정지출 그대로',
      [back.months['2026-12'].txs[0].memo, back.accounts[0].opening, back.months['2026-12'].fixedGroups[0].items[0].name],
      ['장보기', 1000000, '적금']);
    ok('왕복: 불러온 상태에는 키가 원래 값으로 돌아옴', back.settings.geminiKey === FAKE_GEMINI && back.settings.cloud.config.apiKey === FAKE_FIREBASE, 'keys');
    eq('왕복: 원본 state 는 변하지 않음', live.settings.geminiKey, FAKE_GEMINI);

    /* 클라우드로 올릴 때도 같은 키가 실리지 않는지(기존 규칙 회귀 확인) */
    var CL = root.SosoCloud;
    if (CL && CL.makeDoc) {
      var docText = JSON.stringify(CL.makeDoc(live, { now: 1000, deviceId: 'PC' }));
      ok('클라우드 문서에도 Gemini 키 없음', docText.indexOf(FAKE_GEMINI) < 0, 'cloud doc exposed key');
    }
  }

  /* ================================================================ 지출 음수(-) 금액 테스트 (v1.7.7) */
  function runNegativeExpenseTests() {
    var C = root.SosoCore;
    eq('C.num: 음수 쉼표 문자열 파싱', C.num('-10,000'), -10000);
    eq('C.won: 음수 포맷', C.won(-10000), '-10,000');

    var m = C.normalizeMonth('2026-12', {
      txs: [
        { id: 't1', date: '2026-12-10', type: 'expense', category: '식비', memo: '마트', amount: 30000, method: '신한카드' },
        { id: 't2', date: '2026-12-11', type: 'expense', category: '식비', memo: '부분취소', amount: -10000, method: '신한카드' },
        { id: 't3', date: '2026-12-11', type: 'income', category: '기타수입', memo: '수입음수차단', amount: -5000 },
        { id: 't4', date: '2026-12-12', type: 'transfer', category: '이체', memo: '이체음수차단', amount: -8000, from: 'a1', to: 'a2' }
      ]
    });
    eq('지출 음수 normalizeTx 유지', m.txs[1].amount, -10000);
    eq('수입 음수 normalizeTx 양수 보정', m.txs[2].amount, 5000);
    eq('이체 음수 normalizeTx 양수 보정', m.txs[3].amount, 8000);

    var quickRes = C.addQuickExpense(m, { ym: '2026-12', date: '2026-12-16', category: '식비', memo: '환불', amount: -2500, method: '생활비' });
    eq('빠른 지출 입력 음수 저장', quickRes.tx.amount, -2500);

    var sum = C.monthSummary(quickRes.month);
    eq('월 지출 합계 음수 차감 반영', sum.variableExpense, 17500);
    eq('카드 사용액 음수 차감 반영', C.cardUsage(quickRes.month, '신한카드'), 20000);

    var cal = C.calendarMonth(quickRes.month);
    var d11 = cal.filter(function (d) { return d.day === 11; })[0];
    eq('캘린더 일자 변동지출 음수 반영', d11.variable, -10000);

    var acc = { id: 'bank1', name: '생활비', kind: 'bank', opening: 100000 };
    var months = { '2026-12': quickRes.month };
    eq('통장 잔액 음수 지출 차감(환급 가산)', C.accountBalance(acc, { months: months }), 102500);
  }

  function runLivingBudgetTests() {
    var C = root.SosoCore;
    var def = C.defaultLivingBudget();
    eq('생활비 기본 모드 budget (v1.9.0)', def.mode, 'budget');
    eq('생활비 기본 카드 자동 이체 켜짐', def.cardAutoTransfer, true);
    eq('생활비 기본 배수 1.5', def.weekendMultiplier, 1.5);
    eq('생활비 기본 카테고리 4개', def.categories.join(','), '식비,생필품,의료,의류·미용');
    ok('성탄절 공휴일 판정', C.isKoreanHoliday('2026-12-25'));
    ok('평일 12/25 공휴일 가중치 ON', C.isWeightedDay('2026-12-25', { useHolidays: true }));
    ok('평일 12/25 공휴일 가중치 OFF', !C.isWeightedDay('2026-12-25', { useHolidays: false }));

    var st = C.normalizeState({
      settings: { livingBudget: { mode: 'budget', monthlyBudget: 1000000, useHolidays: true } },
      accounts: [{ id: 'b1', name: '생활비 통장', kind: 'bank', opening: 437862, entries: [] }],
      months: {
        '2026-12': {
          ym: '2026-12',
          txs: [
            { id: 't1', type: 'expense', date: '2026-12-10', category: '식비', amount: 100000, method: '국민카드' },
            { id: 't2', type: 'expense', date: '2026-12-10', category: '교육', amount: 200000, method: '국민카드' },
            { id: 't3', type: 'expense', date: '2026-12-16', category: '생필품', amount: 10000, method: '국민카드' }
          ]
        }
      }
    });
    var planBudget = C.livingDailyPlan(st.months['2026-12'], st, '2026-12-16');
    eq('생활비 합계: 교육 제외(식비+생필품)', planBudget.stats.spentTotal, 110000);
    eq('생활비 오늘 지출', planBudget.todaySpent, 10000);
    eq('생활비 예산 기준 남은 돈', planBudget.remainingPool, 890000);
    eq('생활비 오늘 남은 금액 = 오늘 예산 - 오늘 지출', planBudget.todayRemaining, planBudget.todayBudget - 10000);
    ok('주말 예산이 평일보다 1.5배 큼', planBudget.weekendBudget > planBudget.weekdayBudget);
    var baseTodayBudget = planBudget.todayWeighted ? planBudget.baseWeekendBudget : planBudget.baseWeekdayBudget;
    eq('생활비 오늘 남은 금액의 한 달 기준 차이 = 남은 금액 - 오늘 기준액',
      planBudget.todayVsMonthBase, planBudget.todayRemaining - baseTodayBudget);

    st.settings.livingBudget.mode = 'balance';
    var planBal = C.livingDailyPlan(st.months['2026-12'], st, '2026-12-16');
    eq('통장 잔액 기준 남은 돈 = 437,862', planBal.remainingPool, 437862);
    eq('통장 잔액 기준 모드', planBal.mode, 'balance');
    var baseBalToday = planBal.todayWeighted ? planBal.baseWeekendBudget : planBal.baseWeekdayBudget;
    eq('통장 잔액 기준: 오늘 남은 금액의 한 달 기준 차이',
      planBal.todayVsMonthBase, planBal.todayRemaining - baseBalToday);

    /* v1.8.4: 화면 표시는 가중치 일수(remWeight) 대신 실제 달력 일수(remDays)를 쓴다. */
    var planToday = C.livingDailyPlan(st.months['2026-12'], st, '2026-12-17');
    eq('12/17 기준 가중치 일수 17.5 유지', planToday.remWeight, 17.5);
    eq('12/17 기준 실제 남은 일수 15일(오늘 포함)', planToday.remDays, 15);
    eq('12/17 검사는 통장 잔액 기준 상태', planToday.mode, 'balance');
    ok('남은 달력 일수는 가중치보다 작다(주말·공휴일 1.5배)', planToday.remDays < planToday.remWeight);

    st.settings.livingBudget.mode = 'budget';
    var planTodayBudget = C.livingDailyPlan(st.months['2026-12'], st, '2026-12-17');
    eq('월 예산 기준에서도 남은 일수 15일', planTodayBudget.remDays, 15);
    eq('월 예산 기준에서도 가중치 일수 17.5 유지', planTodayBudget.remWeight, 17.5);
    st.settings.livingBudget.mode = 'balance';

    var planDec31 = C.livingDailyPlan(st.months['2026-12'], st, '2026-12-31');
    eq('말일(12/31) 기준 남은 일수 1일', planDec31.remDays, 1);

    var planJan = C.livingDailyPlan({
      ym: '2027-01',
      txs: []
    }, st, '2026-12-17');
    eq('다음 달(2027-01) 남은 일수 = 그 달 전체 31일', planJan.remDays, 31);

    var stNov = C.normalizeState({
      settings: { livingBudget: { mode: 'budget', monthlyBudget: 1000000, useHolidays: true } },
      months: {
        '2026-11': {
          ym: '2026-11',
          txs: [
            { id: 'n1', type: 'expense', date: '2026-11-05', category: '식비', amount: 10000, method: '국민카드' }
          ]
        }
      }
    });
    var planNov = C.livingDailyPlan(stNov.months['2026-11'], stNov, '2026-12-17');
    eq('지난 달(2026-11) 남은 일수 0일', planNov.remDays, 0);
  }

  /* ================================================================ v1.9.0 전면 개편 테스트 (1~6)
     생활비 일일 예산(월 예산 기준·환급·귀속월·가중일수·카드 자동 예정 이체), 계정 정합성·주의 항목을 점검합니다. */
  function runV190LivingTests() {
    var C = root.SosoCore;

    /* --- 기본값·마이그레이션 */
    var def = C.defaultLivingBudget();
    eq('v190 생활비 기본 모드 budget', def.mode, 'budget');
    eq('v190 생활비 기본 카드자동예정 켜짐', def.cardAutoTransfer, true);
    eq('v190 생활비 설정: v2 없는 balance 는 budget 으로 이전', C.normalizeLivingBudget({ mode: 'balance' }).mode, 'budget');
    eq('v190 생활비 설정: v2 있는 balance 는 그대로', C.normalizeLivingBudget({ mode: 'balance', v2: true }).mode, 'balance');
    eq('v190 생활비 설정: 카드 매핑 정리', C.normalizeLivingBudget({ cardBanks: { '신한카드': 'b1', '국민': 'b2' } }).cardBanks, { '신한': 'b1', '국민': 'b2' });

    /* --- 가중일수: 평일 1, 주말·공휴일 1.5, 공휴일 배수 ON/OFF */
    ok('v190 가중일수: 평일 금요일 1배', !C.isWeightedDay('2026-12-18', { useHolidays: true }));
    ok('v190 가중일수: 주말 토요일 1.5배', C.isWeightedDay('2026-12-19', { useHolidays: true }));
    ok('v190 가중일수: 성탄절 공휴일 ON', C.isWeightedDay('2026-12-25', { useHolidays: true }));
    ok('v190 가중일수: 성탄절 공휴일 OFF', !C.isWeightedDay('2026-12-25', { useHolidays: false }));

    var st = C.normalizeState({
      settings: { livingBudget: { monthlyBudget: 1000000, weekendMultiplier: 1.5, useHolidays: true } },
      accounts: [{ id: 'b1', name: '생활비 통장', opening: 600000, entries: [] }],
      months: {
        '2026-12': {
          ym: '2026-12',
          txs: [
            { id: 'a1', date: '2026-12-01', type: 'expense', category: '식비', amount: 100000, method: '국민카드' },
            { id: 'a2', date: '2026-12-10', type: 'expense', category: '식비', amount: 50000, method: '생활비 통장' },
            { id: 'a3', date: '2026-12-10', type: 'expense', category: '교육', amount: 200000, method: '국민카드' },
            { id: 'a4', date: '2026-12-15', type: 'expense', category: '생필품', amount: 20000, method: '신한카드' },
            { id: 'a5', date: '2026-12-15', type: 'expense', category: '식비', amount: 10000, method: '국민카드' }
          ]
        }
      }
    });
    var plan = C.livingDailyPlan(st.months['2026-12'], st, '2026-12-15');
    eq('v190 기본 모드 budget', plan.mode, 'budget');
    eq('v190 생활비 카테고리 합계(교육 제외)', plan.stats.spentTotal, 180000);
    eq('v190 어제까지 순지출', plan.stats.spentBeforeToday, 150000);
    eq('v190 오늘 쓴 금액', plan.stats.spentToday, 30000);
    eq('v190 월 예산 남은 금액', plan.remainingPool, 820000);
    eq('v190 12월 전체 가중일수 35.5', plan.totalMonthWeight, 35.5);
    eq('v190 12/15부터 남은 가중일수 19.5', plan.remWeight, 19.5);
    var expectTodayBudget = Math.round((1000000 - 150000) / 19.5);
    eq('v190 오늘 예산 = (월예산 − 어제까지 순지출) ÷ 남은 가중일수', plan.todayBudget, expectTodayBudget);
    eq('v190 오늘 남은 금액 = 오늘 예산 − 오늘 지출', plan.todayRemaining, expectTodayBudget - 30000);
    eq('v190 오늘 예산에는 오늘 지출이 안 들어감(이중 차감 금지)', plan.todayBudget, Math.round(850000 / 19.5));

    /* --- 오늘 지출이 늘어도 오늘 예산은 그대로 */
    var st2 = JSON.parse(JSON.stringify(st));
    st2.months['2026-12'].txs.push({ id: 'a6', date: '2026-12-15', type: 'expense', category: '식비', amount: 20000, method: '국민카드' });
    var plan2 = C.livingDailyPlan(st2.months['2026-12'], st2, '2026-12-15');
    eq('v190 오늘 더 써도 오늘 예산 불변', plan2.todayBudget, expectTodayBudget);
    eq('v190 오늘 더 쓰면 오늘 남은 금액만 줄어듦', plan2.todayRemaining, expectTodayBudget - 50000);

    /* --- 공휴일 배수 OFF면 성탄절은 평일 1배 */
    var stH = JSON.parse(JSON.stringify(st));
    stH.settings.livingBudget.useHolidays = false;
    var planH = C.livingDailyPlan(stH.months['2026-12'], stH, '2026-12-15');
    eq('v190 공휴일 배수 OFF: 월 가중일수 35.0', planH.totalMonthWeight, 35);

    /* --- 카테고리별 순지출 0원 바닥: 환급이 다른 카테고리와 상쇄하지 않음 */
    var stFloor = C.normalizeState({
      settings: { livingBudget: { monthlyBudget: 1000000 } },
      months: {
        '2026-12': {
          ym: '2026-12',
          txs: [
            { id: 'f1', date: '2026-12-03', type: 'expense', category: '식비', amount: 30000, method: '국민카드' },
            { id: 'f2', date: '2026-12-05', type: 'expense', category: '식비', amount: -50000, method: '국민카드' },
            { id: 'f3', date: '2026-12-06', type: 'expense', category: '생필품', amount: 20000, method: '국민카드' }
          ]
        }
      }
    });
    var planF = C.livingDailyPlan(stFloor.months['2026-12'], stFloor, '2026-12-10');
    eq('v190 식비 순지출은 -20,000 (raw)', planF.stats.byCategory['식비'], -20000);
    eq('v190 한도 계산에서 식비는 0원 바닥', planF.stats.clampedByCategory['식비'], 0);
    eq('v190 생필품 20,000 은 그대로 남아 상쇄 안 됨', planF.stats.spentTotal, 20000);
    eq('v190 0원 바닥으로 남은 예산 980,000', planF.remainingPool, 980000);

    /* --- 환급: 입금 계좌·귀속월·생활비 예산 반영 */
    var stRef = C.normalizeState({
      settings: { livingBudget: { monthlyBudget: 1000000 } },
      accounts: [
        { id: 'lb', name: '생활비 통장', opening: 500000, entries: [] },
        { id: 'sv', name: '저축 통장', opening: 100000, entries: [] }
      ],
      months: {
        '2026-12': {
          ym: '2026-12',
          txs: [
            { id: 'e1', date: '2026-12-03', type: 'expense', category: '식비', amount: 50000, method: '국민카드' },
            /* 환급 A: 귀속월 12월, 생활비 예산 반영 → 12월 식비에서 차감, 입금 계좌(생활비 통장)는 실제 입금일(12월)에 + */
            { id: 'rf1', date: '2026-12-20', type: 'expense', category: '식비', amount: -10000, method: '국민카드', refundAccountId: 'lb', attrYm: '2026-12' },
            /* 환급 B: 귀속월 12월, 예산 반영 안 함 → 통계(순부담)에만 반영, 한도엔 안 넣음, 입금 계좌(저축 통장)는 + */
            { id: 'rf2', date: '2026-12-21', type: 'expense', category: '식비', amount: -5000, method: '국민카드', refundAccountId: 'sv', attrYm: '2026-12', applyToBudget: false },
            /* 환급 C: 다음 해 1월 입금이지만 귀속월 12월 → 12월 통계에 들어가고 잔액은 1월 통장에 + */
            { id: 'rf3', date: '2027-01-05', type: 'expense', category: '생필품', amount: -3000, method: '국민카드', refundAccountId: 'lb', attrYm: '2026-12' }
          ]
        },
        '2027-01': { ym: '2027-01', txs: [] }
      }
    });
    var planR = C.livingDailyPlan(stRef.months['2026-12'], stRef, '2026-12-22');
    eq('v190 한도 반영 환급만 차감: 식비 50,000 − 10,000 = 40,000', planR.stats.byCategory['식비'], 40000);
    eq('v190 생필품: 1월 입금분도 귀속월 12월에 차감 −3,000 → 0원 바닥', planR.stats.byCategory['생필품'], -3000);
    eq('v190 한도 지출 합계 = 40,000 (생필품 바닥 0)', planR.stats.spentTotal, 40000);
    eq('v190 카테고리 통계(순부담)에는 예산 반영 안 한 환급도 들어감', planR.stats.byCategoryAll['식비'], 35000);
    eq('v190 귀속월 덕분에 1월 통계는 0', C.livingExpenseStats(stRef.months['2027-01'], stRef.settings.livingBudget, '2027-01-10', stRef.months).spentTotal, 0);
    eq('v190 12월 월 요약(귀속월 반영): 변동지출 32,000 (50,000 − 10,000 − 5,000 − 3,000)', C.monthSummary(stRef.months['2026-12'], stRef.months).variableExpense, 32000);
    eq('v190 1월 월 요약: 변동지출 0 (귀속월 반영)', C.monthSummary(stRef.months['2027-01'], stRef.months).variableExpense, 0);
    eq('v190 12월 카테고리 통계: 식비 35,000',
      C.categoryBreakdown(stRef.months['2026-12'], stRef.months).filter(function (c) { return c.category === '식비'; })[0].amount, 35000);
    eq('v190 입금 계좌 잔액: 생활비 통장 500,000 + 10,000 (12월) + 3,000 (1월 입금) = 513,000',
      C.accountBalance(stRef.accounts[0], { months: stRef.months, accounts: stRef.accounts }), 513000);
    eq('v190 입금 계좌 잔액: 저축 통장 100,000 + 5,000', C.accountBalance(stRef.accounts[1], { months: stRef.months, accounts: stRef.accounts }), 105000);
    eq('v190 환급은 결제수단 통장 잔액과 중복 계산 안 함(생활비 통장 = refundAccountId 뿐)', C.accountRefunds(stRef.months, 'lb').length, 2);

    /* --- 일회성 태그: 평균 계산에서 제외 */
    var stOne = C.normalizeState({
      settings: { livingBudget: { monthlyBudget: 1000000 } },
      months: {
        '2026-12': {
          ym: '2026-12',
          txs: [
            { id: 'o1', date: '2026-12-02', type: 'expense', category: '식비', amount: 30000, method: '국민카드' },
            { id: 'o2', date: '2026-12-03', type: 'expense', category: '식비', amount: 150000, method: '국민카드', oneTime: true }
          ]
        }
      }
    });
    var planO = C.livingDailyPlan(stOne.months['2026-12'], stOne, '2026-12-15');
    eq('v190 일회성 합계', planO.stats.oneTimeTotal, 150000);
    eq('v190 일회성은 한도 지출에는 들어감', planO.stats.spentTotal, 180000);
    eq('v190 일평균: 일회성 빼고 30,000 ÷ 15일 = 2,000', planO.stats.avgDailyExclOneTime, 2000);

    /* --- 검산(통장 잔액 기준): 잔액 − 아직 안 옮긴 카드 예정 이체, 큰 차이 경고 */
    var stChk = C.normalizeState({
      settings: { livingBudget: { monthlyBudget: 1000000, v2: true } },
      accounts: [{ id: 'lb', name: '생활비 통장', opening: 600000, entries: [] }],
      months: {
        '2026-12': {
          ym: '2026-12',
          txs: [
            { id: 'c1', date: '2026-12-05', type: 'expense', category: '식비', amount: 100000, method: '국민카드' },
            { id: 'c2', date: '2026-12-15', type: 'expense', category: '식비', amount: 30000, method: '국민카드' }
          ],
          transferPlans: [
            { id: 'auto-x', from: 'lb', to: 'cardbank', date: '2026-12-20', amount: 50000, status: 'pending', auto: true, linkedTxId: 'c1' }
          ]
        }
      }
    });
    var planC = C.livingDailyPlan(stChk.months['2026-12'], stChk, '2026-12-15');
    eq('v190 검산: 아직 안 옮긴 카드 예정 이체 합계', planC.pendingCardOut, 50000);
    eq('v190 검산: 통장 잔액 − 예정 이체', planC.bankAvailable, 550000);
    eq('v190 검산: 월 예산 기준 남은 금액 870,000', planC.budgetRemaining, 870000);
    eq('v190 검산: 차이 = 550,000 − 870,000', planC.balanceGap, -320000);
    ok('v190 검산: 차이가 크면 경고', planC.largeGap === true && planC.balanceCheck.largeGap === true, planC.balanceCheck);

    stChk.settings.livingBudget = C.normalizeLivingBudget({ monthlyBudget: 1000000, mode: 'balance', v2: true });
    var planCb = C.livingDailyPlan(stChk.months['2026-12'], stChk, '2026-12-15');
    eq('v190 통장 잔액 기준 모드', planCb.mode, 'balance');
    eq('v190 통장 잔액 기준 남은 돈 = 잔액 − 예정 이체', planCb.remainingPool, 550000);
    eq('v190 통장 기준 오늘 예산 = (550,000 + 오늘 지출 30,000) ÷ 19.5', planCb.todayBudget, Math.round(580000 / 19.5));
    eq('v190 통장 기준 오늘 남은 금액', planCb.todayRemaining, Math.round(580000 / 19.5) - 30000);

    /* --- 왼쪽 그대로: 기준 미달이 아닌 검산 여유 (작은 차이) 는 경고 없음 */
    var stSmall = JSON.parse(JSON.stringify(stChk));
    stSmall.accounts[0].opening = 890000;
    stSmall.months['2026-12'].transferPlans = [];
    var planS = C.livingDailyPlan(stSmall.months['2026-12'], stSmall, '2026-12-15');
    eq('v190 검산: 작은 차이 20,000', planS.balanceGap, 20000);
    ok('v190 검산: 작은 차이는 경고 없음', planS.largeGap === false, planS.balanceCheck);
  }

  function runV190RefundAutoTests() {
    var C = root.SosoCore;

    /* --- normalizeTx: 환급 필드 보존, 기본값(반영 true)은 필드를 만들지 않음 */
    var m = C.normalizeMonth('2026-12', {
      txs: [
        { id: 'r1', date: '2026-12-10', type: 'expense', category: '식비', amount: -10000, method: '신한카드', refundAccountId: 'lb', attrYm: '2026-11', applyToBudget: false, oneTime: true, excludeFromBudget: true, autoTransferId: 'auto-r1' },
        { id: 'r2', date: '2026-12-11', type: 'expense', category: '식비', amount: 5000, method: '신한카드' }
      ]
    });
    var r1 = m.txs[0], r2 = m.txs[1];
    eq('v190 normalizeTx 환급: 입금 계좌·귀속월·태그 보존', [r1.refundAccountId, r1.attrYm, r1.applyToBudget, r1.oneTime, r1.excludeFromBudget, r1.autoTransferId],
      ['lb', '2026-11', false, true, true, 'auto-r1']);
    ok('v190 normalizeTx 기본값은 칸을 안 만듦', !('refundAccountId' in r2) && !('attrYm' in r2) && !('applyToBudget' in r2) && !('oneTime' in r2) && !('excludeFromBudget' in r2), r2);
    eq('v190 환급 왕복: JSON 저장·불러오기 뒤에도 유지', C.normalizeState(JSON.parse(JSON.stringify({ months: { '2026-12': m } }))).months['2026-12'].txs[0].applyToBudget, false);

    /* --- 환급 잔액: 입금 계좌 +, 결제수단 통장과 중복 안 함 */
    var accounts = [
      { id: 'lb', name: '생활비 통장', opening: 100000, entries: [] },
      { id: 'sh', name: '신한카드', kind: 'card', opening: 0, entries: [] }
    ];
    var months = {
      '2026-12': C.normalizeMonth('2026-12', {
        txs: [
          { id: 'x1', date: '2026-12-05', type: 'expense', category: '식비', amount: -10000, method: '신한카드', refundAccountId: 'lb' },
          { id: 'x2', date: '2026-12-06', type: 'expense', category: '식비', amount: -5000, method: '생활비 통장', refundAccountId: 'lb' },
          { id: 'x3', date: '2026-12-07', type: 'expense', category: '식비', amount: 7000, method: '생활비 통장' }
        ]
      })
    };
    eq('v190 환급 입금 계좌 잔액: +10,000 +5,000 − 7,000 = 108,000', C.accountBalance(accounts[0], { months: months, accounts: accounts }), 108000);
    eq('v190 refundNet 합계', C.refundNet(months, 'lb'), 15000);
    eq('v190 accountMoves 에 환급 줄 포함', C.accountMoves(accounts[0], months, accounts).filter(function (mv) { return mv.kind === 'refund'; }).length, 2);

    /* --- 카드별 출금 통장 매핑 (기본 이름 자동 매칭 + 직접 지정 우선) */
    var accs = [
      { id: 'lb', name: '생활비 통장', kind: 'bank', opening: 500000, entries: [] },
      { id: 'ny', name: '나영이카드+애들학원비 통장', kind: 'bank', opening: 0, entries: [] },
      { id: 'st', name: '성태 카드 통장', kind: 'bank', opening: 0, entries: [] },
      { id: 'sh', name: '신한카드', kind: 'card', opening: 0, entries: [], linkedBankId: '', adjustments: [], prepayments: [] },
      { id: 'kb', name: '국민카드', kind: 'card', opening: 0, entries: [], linkedBankId: '', adjustments: [], prepayments: [] }
    ];
    var baseState = C.normalizeState({
      settings: { livingBudget: { monthlyBudget: 1000000 } },
      accounts: accs,
      months: { '2026-12': { ym: '2026-12', txs: [] }, '2027-01': { ym: '2027-01', txs: [] } }
    });
    var cfg = baseState.settings.livingBudget;
    var bd = baseState.settings.cardBillingDays;
    eq('v190 매핑 기본: 신한 → 나영이카드+애들학원비 통장', C.cardOutBankId('신한카드', baseState.accounts, cfg, bd), 'ny');
    eq('v190 매핑 기본: 롯데 → 나영이카드+애들학원비 통장', C.cardOutBankId('롯데카드', baseState.accounts, cfg, bd), 'ny');
    eq('v190 매핑 기본: 국민 → 성태 카드 통장', C.cardOutBankId('국민카드', baseState.accounts, cfg, bd), 'st');
    eq('v190 매핑 기본: 현대 → 성태 카드 통장', C.cardOutBankId('현대카드', baseState.accounts, cfg, bd), 'st');
    eq('v190 매핑: 카드 이름이 KB국민카드여도 국민으로', C.cardOutBankId('KB국민카드', baseState.accounts, cfg, bd), 'st');
    eq('v190 매핑: 통장은 카드가 아님', C.cardOutBankId('생활비 통장', baseState.accounts, cfg, bd), '');
    var cfgMap = C.normalizeLivingBudget({ cardBanks: { '신한': 'st' } });
    eq('v190 매핑: 설정에서 고른 통장이 우선', C.cardOutBankId('신한카드', baseState.accounts, cfgMap, bd), 'st');

    /* --- 자동 예정 이체 대상 조건 */
    var opts = { accounts: baseState.accounts, cfg: cfg, billingDays: bd };
    var txFood = { id: 't1', date: '2026-12-18', type: 'expense', category: '식비', amount: 25000, method: '신한카드', memo: '마트' };
    var spec = C.autoTransferSpec(txFood, opts);
    ok('v190 자동 이체 대상: 생활비 카테고리 카드 지출', !!spec && spec.from === 'lb' && spec.to === 'ny' && spec.amount === 25000, spec);
    eq('v190 자동 이체 제외: 교육', C.autoTransferSpec(Object.assign({}, txFood, { category: '교육' }), opts), null);
    eq('v190 자동 이체 제외: 보험', C.autoTransferSpec(Object.assign({}, txFood, { category: '보험' }), opts), null);
    eq('v190 자동 이체 제외: 대출이자', C.autoTransferSpec(Object.assign({}, txFood, { category: '대출이자' }), opts), null);
    eq('v190 자동 이체 제외: 비생활 카테고리(교통)', C.autoTransferSpec(Object.assign({}, txFood, { category: '교통' }), opts), null);
    eq('v190 자동 이체 제외: 예산 제외', C.autoTransferSpec(Object.assign({}, txFood, { excludeFromBudget: true }), opts), null);
    eq('v190 자동 이체 제외: 결제수단이 통장', C.autoTransferSpec(Object.assign({}, txFood, { method: '생활비 통장' }), opts), null);
    eq('v190 자동 이체 제외: 현금', C.autoTransferSpec(Object.assign({}, txFood, { method: '현금' }), opts), null);
    eq('v190 자동 이체 제외: 음수(환급)', C.autoTransferSpec(Object.assign({}, txFood, { amount: -5000 }), opts), null);
    eq('v190 자동 이체 제외: 설정 꺼짐', C.autoTransferSpec(txFood, { accounts: baseState.accounts, cfg: C.normalizeLivingBudget({ cardAutoTransfer: false }), billingDays: bd }), null);

    /* --- 자동 예정 이체 생성·수정·삭제 + 연결 */
    var months2 = baseState.months;
    var t = { id: 't1', date: '2026-12-18', type: 'expense', category: '식비', amount: 25000, method: '신한카드', memo: '마트' };
    var res = C.syncAutoTransfer(months2, t, opts);
    eq('v190 자동 예정 이체: 생성', [res.action, months2['2026-12'].transferPlans.length], ['created', 1]);
    var p = months2['2026-12'].transferPlans[0];
    eq('v190 자동 예정 이체 필드', [p.status, p.auto, p.linkedTxId, p.from, p.to, p.amount, p.date, t.autoTransferId],
      ['pending', true, 't1', 'lb', 'ny', 25000, '2026-12-18', p.id]);
    eq('v190 예정 이체는 잔액에 반영 안 함', C.accountBalance(baseState.accounts[0], { months: months2, accounts: baseState.accounts }), 500000);
    eq('v190 pendingAutoTransfers 합계', C.pendingAutoTransfers(baseState, 'lb').total, 25000);

    t.amount = 30000;
    var res2 = C.syncAutoTransfer(months2, t, opts);
    eq('v190 자동 예정 이체: 수정 → 금액 갱신, 중복 생성 없음', [res2.action, months2['2026-12'].transferPlans.length, months2['2026-12'].transferPlans[0].amount], ['updated', 1, 30000]);

    t.date = '2027-01-05';
    var res3 = C.syncAutoTransfer(months2, t, opts);
    eq('v190 자동 예정 이체: 날짜가 달을 넘어가면 그 달로 이동', [res3.action, months2['2026-12'].transferPlans.length, months2['2027-01'].transferPlans.length, months2['2027-01'].transferPlans[0].date], ['updated', 0, 1, '2027-01-05']);

    t.category = '교육';
    var res4 = C.syncAutoTransfer(months2, t, opts);
    ok('v190 자동 예정 이체: 대상이 아니게 되면 삭제', res4.action === 'removed' && months2['2027-01'].transferPlans.length === 0 && !t.autoTransferId, res4);

    /* --- 삭제: 지출을 지울 때 연결된 pending 예정 이체도 사라짐 */
    var t2 = { id: 't2', date: '2026-12-19', type: 'expense', category: '식비', amount: 12000, method: '국민카드', memo: '편의점' };
    C.syncAutoTransfer(months2, t2, opts);
    eq('v190 두 번째 자동 예정 이체(국민 → 성태)', months2['2026-12'].transferPlans[0].to, 'st');
    var rmr = C.removeAutoTransfer(months2, t2);
    eq('v190 지출 삭제 → 자동 예정 이체 삭제', [rmr.action, months2['2026-12'].transferPlans.length], ['removed', 0]);

    /* --- 확정: completeTransferPlan → 카드 출금 통장으로 이체 내역 생성, 이후 수정은 건드리지 않음 */
    var t3 = { id: 't3', date: '2026-12-20', type: 'expense', category: '생활비카테고리아님' };
    t3.category = '식비'; t3.amount = 40000; t3.method = '신한카드';
    var r3 = C.syncAutoTransfer(months2, t3, opts);
    var plan3 = r3.plan;
    var doneTx = C.completeTransferPlan(months2['2026-12'], plan3);
    ok('v190 확정하면 자동 이체 내역 생성(source card-auto)', !!doneTx && doneTx.source === 'card-auto' && doneTx.from === 'lb' && doneTx.to === 'ny' && doneTx.amount === 40000, doneTx);
    eq('v190 확정 후 생활비통장 −40,000', C.accountBalance(baseState.accounts[0], { months: months2, accounts: baseState.accounts }), 460000);
    eq('v190 확정 후 카드 통장 +40,000', C.accountBalance(baseState.accounts[1], { months: months2, accounts: baseState.accounts }), 40000);
    eq('v190 확정 후 pendingAutoTransfers 에서 빠짐', C.pendingAutoTransfers(baseState, 'lb').total, 0);
    t3.amount = 99000;
    var r3b = C.syncAutoTransfer(months2, t3, opts);
    eq('v190 확정된 예정 이체는 수정해도 금액을 바꾸지 않음', [r3b.action, plan3.amount], ['kept', 40000]);
    eq('v190 확정 후에도 지출 변경이 이체 내역을 바꾸지 않음', doneTx.amount, 40000);

    /* --- pendingOutTotal: 보내는 예정 이체(반복+자동) 합계 */
    months2['2027-01'].transferPlans.push({ id: 'p-rep', ruleId: 'r1', from: 'lb', to: 'ny', date: '2027-01-25', amount: 10000, status: 'pending', memo: '반복' });
    months2['2027-01'].transferPlans.push({ id: 'p-done', ruleId: 'r1', from: 'lb', to: 'ny', date: '2027-01-26', amount: 10000, status: 'done', memo: '완료' });
    eq('v190 pendingOutTotal: pending 만 합산', C.pendingOutTotal(months2, 'lb').total, 10000);
    eq('v190 pendingOutTotal: 건수', C.pendingOutTotal(months2, 'lb').count, 1);
  }

  function runV190AccountTests() {
    var C = root.SosoCore;

    /* --- 계정 병합 */
    var st = C.normalizeState({
      settings: { livingBudget: { bankAccountId: 'a2', cardBanks: { '신한': 'a2' } } },
      accounts: [
        { id: 'a1', name: '생활비', opening: 100000, entries: [{ id: 'e1', date: '2026-12-01', memo: '기록1', amount: 5000 }] },
        { id: 'a2', name: '토스 모임통장', opening: 200000, entries: [{ id: 'e2', date: '2026-12-02', memo: '기록2', amount: -3000 }] },
        { id: 'x1', name: '저축 통장', opening: 0, entries: [] },
        { id: 'c1', name: '신한카드', kind: 'card', opening: 0, entries: [], linkedBankId: 'a2', adjustments: [], prepayments: [{ id: 'pp1', date: '2026-12-03', bankId: 'a2', amount: 4000, memo: '선결제' }] }
      ],
      months: {
        '2026-12': {
          ym: '2026-12',
          txs: [
            { id: 'tr1', date: '2026-12-04', type: 'transfer', from: 'a2', to: 'x1', amount: 10000, memo: '이체' },
            { id: 'in1', date: '2026-12-05', type: 'income', category: '부수입', amount: 50000, to: 'a2' },
            { id: 'ex1', date: '2026-12-06', type: 'expense', category: '식비', amount: 20000, method: '토스 모임통장', memo: '마트' },
            { id: 'rf1', date: '2026-12-07', type: 'expense', category: '식비', amount: -5000, method: '신한카드', refundAccountId: 'a2' },
            { id: 'ex2', date: '2026-12-08', type: 'expense', category: '식비', amount: 7000, method: '생활비', memo: '김밥' }
          ],
          fixedGroups: [{ id: 'g1', name: '식비', items: [{ id: 'fi1', name: '구독', expected: 8000, actual: 8000, category: '식비', kind: 'fixed', day: 10, method: '토스 모임통장' }] }],
          transferPlans: [{ id: 'pl1', from: 'a2', to: 'x1', date: '2026-12-20', amount: 1000, status: 'pending', memo: '적립' }]
        }
      }
    });
    var res = C.mergeAccounts(st, 'a2', 'a1');
    ok('v190 계정 병합 성공', res.ok === true, res);
    eq('v190 병합: 계좌 하나로', st.accounts.length, 3);
    var merged = st.accounts.filter(function (a) { return a.id === 'a1'; })[0];
    eq('v190 병합: 기초 잔액 합', merged.opening, 300000);
    eq('v190 병합: 직접 입출금 합침', merged.entries.length, 2);
    var mt = st.months['2026-12'].txs;
    eq('v190 병합: 이체 from/to 옮김', [mt[0].from, mt[0].to], ['a1', 'x1']);
    eq('v190 병합: 수입 입금 통장 옮김', mt[1].to, 'a1');
    eq('v190 병합: 결제수단 문자열 옮김', [mt[2].method, mt[4].method], ['생활비', '생활비']);
    eq('v190 병합: 환급 입금 계좌 옮김', mt[3].refundAccountId, 'a1');
    eq('v190 병합: 고정지출 결제수단 옮김', st.months['2026-12'].fixedGroups[0].items[0].method, '생활비');
    eq('v190 병합: 예정 이체 옮김', st.months['2026-12'].transferPlans[0].from, 'a1');
    eq('v190 병합: 카드 연결 통장 옮김', st.accounts.filter(function (a) { return a.id === 'c1'; })[0].linkedBankId, 'a1');
    eq('v190 병합: 선결제 통장 옮김', st.accounts.filter(function (a) { return a.id === 'c1'; })[0].prepayments[0].bankId, 'a1');
    eq('v190 병합: 생활비 통장 설정 옮김', st.settings.livingBudget.bankAccountId, 'a1');
    eq('v190 병합: 카드 매핑 옮김', st.settings.livingBudget.cardBanks['신한'], 'a1');
    ok('v190 병합: 통장↔카드 구분 다르면 거부', C.mergeAccounts(st, 'a1', 'c1').ok === false);
    ok('v190 병합: 같은 계좌 거부', C.mergeAccounts(st, 'a1', 'a1').ok === false);
    ok('v190 병합: 없는 계좌 거부', C.mergeAccounts(st, 'zz', 'a1').ok === false);

    /* --- 기초잔액 기준일(openingDate) */
    var acc = {
      id: 'b', name: '생활비 통장', opening: 100000, openingDate: '2026-12-10',
      entries: [
        { id: 'e1', date: '2026-11-30', memo: '전', amount: -20000 },
        { id: 'e2', date: '2026-12-11', memo: '후', amount: -5000 }
      ]
    };
    var other = { id: 'o', name: '저축 통장', opening: 0, entries: [] };
    var card = {
      id: 'c', name: '신한카드', kind: 'card', opening: 0, entries: [], linkedBankId: '',
      adjustments: [], prepayments: [{ id: 'pp1', date: '2026-12-09', bankId: 'b', amount: 4000, memo: '전 선결제' }, { id: 'pp2', date: '2026-12-21', bankId: 'b', amount: 6000, memo: '후 선결제' }]
    };
    var months = {
      '2026-12': C.normalizeMonth('2026-12', {
        txs: [
          { id: 't1', date: '2026-12-05', type: 'transfer', from: 'b', to: 'o', amount: 30000, memo: '기준일 전 이체' },
          { id: 't2', date: '2026-12-12', type: 'income', category: '부수입', amount: 20000, to: 'b', memo: '후 수입' },
          { id: 't3', date: '2026-12-08', type: 'expense', category: '식비', amount: 10000, method: '생활비 통장', memo: '전 지출' },
          { id: 't4', date: '2026-12-15', type: 'expense', category: '식비', amount: 7000, method: '생활비 통장', memo: '후 지출' },
          { id: 't5', date: '2026-12-20', type: 'expense', category: '식비', amount: -3000, method: '신한카드', refundAccountId: 'b', memo: '후 환급' }
        ],
        fixedGroups: [{ id: 'g', name: '식비', items: [{ id: 'fi', name: '구독', expected: 9000, actual: 9000, category: '식비', kind: 'fixed', day: 5, method: '생활비 통장' }] }]
      })
    };
    var accts = [acc, other, card];
    eq('v190 기준일 이전 거래·이체·선결제는 잔액에서 제외', C.accountBalance(acc, { months: months, accounts: accts }), 105000);
    eq('v190 기준일 없으면 예전처럼 전부 반영', C.accountBalance(Object.assign({}, acc, { openingDate: '' }), { months: months, accounts: accts }), 32000);
    eq('v190 accountTransfers 기준일 필터', C.accountTransfers(months, 'b', '2026-12-10').length, 0);
    eq('v190 accountIncomes 기준일 필터', C.accountIncomes(months, 'b', '2026-12-10').length, 1);
    eq('v190 accountMoves 기준일 이전 내역 빠짐', C.accountMoves(acc, months, accts).filter(function (mv) { return mv.kind === 'entry'; }).length, 1);
    eq('v190 accountSeries 시작 날짜 = 기준일', C.accountSeries(acc, { months: months, accounts: accts })[0].date, '2026-12-10');

    /* --- 은행 잔액 확인: 차이·원인 후보 */
    months['2026-12'].transferPlans = [{ id: 'p1', from: 'b', to: 'o', date: '2026-12-25', amount: 12000, status: 'pending', memo: '예정 이체' }];
    var chk = C.accountCheck(acc, { months: months, accounts: accts, actualBalance: 100000 });
    eq('v190 은행 잔액 확인: 앱 잔액', chk.appBalance, 105000);
    eq('v190 은행 잔액 확인: 차이 = 실제 − 앱', chk.diff, -5000);
    eq('v190 은행 잔액 확인: 미확정 예정 이체', [chk.pendingOut, chk.pendingOutCount], [12000, 1]);
    eq('v190 은행 잔액 확인: 기준일 이전 내역 건수', chk.entriesBeforeCount, 1);
    ok('v190 은행 잔액 확인: 원인 후보에 예정 이체·기준일 이전', chk.causes.some(function (c) { return c.kind === 'pending-out'; }) &&
      chk.causes.some(function (c) { return c.kind === 'before-opening-date'; }), chk.causes);
    eq('v190 은행 잔액 확인: 구성 합 = 앱 잔액', chk.opening + chk.entries + chk.transfers + chk.income + chk.refunds - chk.expenses - chk.prepayments, chk.appBalance);
  }

  function runV190GoalsTests() {
    var C = root.SosoCore;

    /* --- 저축 포함 계좌 */
    eq('v190 저축 포함 기본: 경조사·미용·여행·차량은 제외', ['경조사 통장', '미용 적립', '여행 통장', '차량 적립 통장'].map(C.defaultAccountIncludeInSavings), [false, false, false, false]);
    eq('v190 저축 포함 기본: 적금·도약·청약·세이프박스는 포함', ['IBK청년도약계좌', '국민은행 주택청약종합저축', '카카오뱅크 세이프박스', '토스 다온이 적금'].map(C.defaultAccountIncludeInSavings), [true, true, true, true]);
    eq('v190 저축 포함 기본: 생활비·모임통장은 제외', ['생활비 통장', '토스 모임통장'].map(C.defaultAccountIncludeInSavings), [false, false]);
    var stSav = C.normalizeState({
      accounts: [
        { id: 's1', name: '청년도약계좌', opening: 300000 },
        { id: 's2', name: '경조사 통장', opening: 500000 },
        { id: 's3', name: '여행 통장', opening: 100000, includeInSavings: true },
        { id: 's4', name: '생활비 통장', opening: 700000, includeInSavings: false }
      ]
    });
    eq('v190 저축 포함 계좌 정리', stSav.accounts.map(function (a) { return a.includeInSavings; }), [true, false, true, false]);
    eq('v190 저축 포함 통장 합계', C.savingsAccountsTotal(stSav.accounts, { months: {}, accounts: stSav.accounts }), 400000);

    /* --- 대출 계좌 · 대출이자 카테고리 */
    var loanState = C.normalizeState({ accounts: [{ id: 'loan', name: '학자금 대출', opening: 3000000, isLoan: true }] });
    eq('v190 대출 계좌 표시 보존', loanState.accounts[0].isLoan, true);
    var mid = C.normalizeState({ months: {}, settings: { expenseCategories: ['식비', '보험', '기타'] } });
    ok('v190 대출이자 카테고리: 예전 설정에도 추가', mid.settings.expenseCategories.indexOf('대출이자') >= 0 &&
      mid.settings.expenseCategories.indexOf('대출이자') === mid.settings.expenseCategories.indexOf('보험') + 1, mid.settings.expenseCategories);

    /* --- 반복 이체 나누기: 청년도약 50만 / 학자금 3만 */
    var stSplit = C.normalizeState({
      accounts: [{ id: 'a', name: '생활비 통장', opening: 1000000 }, { id: 'b', name: '청년도약계좌', opening: 0 }, { id: 'c', name: '학자금 계좌', opening: 0 }],
      months: { '2026-12': { ym: '2026-12' }, '2027-01': { ym: '2027-01' } },
      recurringTransfers: [{ id: 'r1', from: 'a', to: 'b', amount: 530000, memo: '도약+학자금', day: 25, startYm: '2026-12', active: true, includeInSavings: true }]
    });
    C.backfillTransferPlans(stSplit.months, stSplit.recurringTransfers, '2026-12');
    var decOld = stSplit.months['2026-12'].transferPlans[0];
    var oldTx = C.completeTransferPlan(stSplit.months['2026-12'], decOld);
    var sp = C.splitRecurringTransfer(stSplit, 'r1', [
      { amount: 500000, memo: '청년도약 월 납입', to: 'b' },
      { amount: 30000, memo: '학자금 상환', to: 'c' }
    ], '2026-12');
    ok('v190 반복 이체 나누기 성공', sp.ok && sp.rules.length === 2, sp);
    eq('v190 나눈 규칙 금액 50만 / 3만', sp.rules.map(function (r) { return r.amount; }), [500000, 30000]);
    eq('v190 나눈 규칙 받는 통장', sp.rules.map(function (r) { return r.to; }), ['b', 'c']);
    eq('v190 원래 규칙은 해제됨', stSplit.recurringTransfers.filter(function (r) { return r.id === 'r1'; })[0].active, false);
    eq('v190 이미 완료한 이체는 유지', stSplit.months['2026-12'].txs.filter(function (t) { return t.id === oldTx.id; }).length, 1);
    var janPlans = stSplit.months['2027-01'].transferPlans.filter(function (p) { return p.status === 'pending'; });
    eq('v190 다음 달 예정 이체가 두 규칙으로 분리', janPlans.map(function (p) { return p.amount; }).sort(function (a, b) { return a - b; }), [30000, 500000]);
    eq('v190 나눈 규칙도 저축 포함 이어받음', sp.rules[0].includeInSavings, true);
    ok('v190 한 개 금액이면 나누기 거부', C.splitRecurringTransfer(stSplit, 'r-nope', [{ amount: 1 }]).ok === false);

    /* --- 예산 제외 플래그 */
    var stEx = C.normalizeState({
      settings: { livingBudget: { monthlyBudget: 1000000 } },
      months: {
        '2026-12': {
          ym: '2026-12',
          txs: [
            { id: 'e1', date: '2026-12-03', type: 'expense', category: '식비', amount: 20000, method: '국민카드' },
            { id: 'e2', date: '2026-12-04', type: 'expense', category: '생필품', amount: 10000, method: '국민카드', excludeFromBudget: true }
          ]
        }
      }
    });
    var stExPlan = C.livingDailyPlan(stEx.months['2026-12'], stEx, '2026-12-10');
    eq('v190 예산 제외 지출은 생활비 한도에서 빠짐', stExPlan.stats.spentTotal, 20000);
    eq('v190 예산 제외 지출도 카테고리 통계에는 남음', stExPlan.stats.byCategoryAll['생필품'], 10000);

    /* --- 주택자금 목표 진행률 */
    var hg = C.housingGoalProgress({ target: 50000000, expectedRefund: 1000000, expectedBonus: 2000000 }, { currentAssets: 40000000, monthlySavings: 1000000 });
    eq('v190 주택자금: 현재+예정 = 43,000,000', hg.available, 43000000);
    eq('v190 주택자금: 남은 금액 7,000,000', hg.remaining, 7000000);
    eq('v190 주택자금: 진행률 86%', Math.round(hg.pct), 86);
    eq('v190 주택자금: 월 저축 기준 7개월', hg.monthsLeft, 7);
    ok('v190 주택자금: 목표 미달', hg.reached === false);
    var hgDone = C.housingGoalProgress({ target: 10000000 }, { currentAssets: 12000000, monthlySavings: 500000 });
    ok('v190 주택자금: 목표 달성', hgDone.reached === true && hgDone.pct === 100 && hgDone.remaining === 0, hgDone);
    eq('v190 주택자금: 목표 0이면 0%', C.housingGoalProgress({ target: 0 }, { currentAssets: 5000000 }).pct, 0);
    var hgState = C.normalizeState({ settings: { housingGoal: { target: '50000000', expectedRefund: '1000000', expectedBonus: 2000000 } } });
    eq('v190 주택자금 설정 저장·정리', hgState.settings.housingGoal, { target: 50000000, expectedRefund: 1000000, expectedBonus: 2000000 });
    eq('v190 주택자금 설정 없으면 0', C.normalizeState({}).settings.housingGoal, { target: 0, expectedRefund: 0, expectedBonus: 0 });

    /* --- v1.8.4 이전 기록 호환: 새 칸이 없던 기록도 기본값으로 안전하게 정리된다 */
    var oldRaw = {
      theme: 'mint',
      settings: {
        livingBudget: { mode: 'balance', monthlyBudget: 900000, categories: ['식비', '생필품', '의료', '의류·미용'], useHolidays: true, weekendMultiplier: 1.5, bankAccountId: '' },
        expenseCategories: ['식비', '생필품', '교통', '주거·공과금', '통신', '교육', '의료', '보험', '여가', '의류·미용', '경조사', '자녀', '저축', '구독', '기타'],
        incomeCategories: ['급여', '부수입', '이자', '기타수입']
      },
      months: { '2026-12': { ym: '2026-12', salary: 5000000, fixedGroups: [], txs: [{ id: 't1', date: '2026-12-01', type: 'expense', category: '식비', amount: 10000, method: '국민카드' }], assets: { deposit: 0, savings: 0, invest: 0, debt: 0 } } },
      accounts: [{ id: 'a1', name: '생활비 통장', opening: 100000, entries: [] }]
    };
    var oldNorm = C.normalizeState(oldRaw);
    eq('v190 호환: 예전 livingBudget(balance) → budget', oldNorm.settings.livingBudget.mode, 'budget');
    ok('v190 호환: 예전 카테고리 목록에 대출이자 추가', oldNorm.settings.expenseCategories.indexOf('대출이자') >= 0 && oldNorm.settings.expenseCategories.length === 16, oldNorm.settings.expenseCategories);
    eq('v190 호환: 예전 계좌 기본값(기준일 없음·저축 포함 false·대출 false)',
      [oldNorm.accounts[0].openingDate, oldNorm.accounts[0].includeInSavings, oldNorm.accounts[0].isLoan], ['', false, false]);
    ok('v190 호환: 예전 내역에는 새 칸을 안 만듦', !('attrYm' in oldNorm.months['2026-12'].txs[0]) && !('applyToBudget' in oldNorm.months['2026-12'].txs[0]) && !('autoTransferId' in oldNorm.months['2026-12'].txs[0]), oldNorm.months['2026-12'].txs[0]);
    eq('v190 호환: 예전 기록의 생활비 계산은 그대로', C.livingDailyPlan(oldNorm.months['2026-12'], oldNorm, '2026-12-10').stats.spentTotal, 10000);
    var CL = root.SosoCloud;
    if (CL && CL.makeDoc) {
      var doc = CL.makeDoc(oldNorm, { now: 1000, deviceId: 'PC' });
      var reNorm = C.normalizeState(JSON.parse(JSON.stringify(doc.state)));
      eq('v190 호환: 클라우드 문서 왕복에도 새 설정 유지', [reNorm.settings.livingBudget.mode, reNorm.settings.housingGoal.target, reNorm.accounts[0].includeInSavings], ['budget', 0, false]);
    }
    var exported = JSON.parse(JSON.stringify(C.exportState(oldNorm)));
    exported.months['2026-12'].txs.push({ id: 'rf', date: '2026-12-05', type: 'expense', category: '식비', amount: -2000, refundAccountId: 'a1', attrYm: '2026-12', applyToBudget: false });
    var reImported = C.importState(exported, oldNorm);
    eq('v190 호환: 내보내기·불러오기에도 환급 필드 유지',
      [reImported.months['2026-12'].txs[1].refundAccountId, reImported.months['2026-12'].txs[1].applyToBudget, reImported.months['2026-12'].txs[1].attrYm],
      ['a1', false, '2026-12']);
  }

  function runAll() {
    try { run(); }
    catch (e) { results.push({ name: '계산 테스트 실행 오류', ok: false, actual: String(e && e.stack ? e.stack : e) }); }
    return runGeminiFallbackTests()
      .catch(function (e) {
        results.push({ name: 'AI 폴백 테스트 실행 오류', ok: false, actual: String(e && e.stack ? e.stack : e) });
      })
      .then(function () { return runCategorySyncTests(); })
      .catch(function (e) {
        results.push({ name: '카테고리 동기화 테스트 실행 오류', ok: false, actual: String(e && e.stack ? e.stack : e) });
      })
      .then(function () { return runEngineTests(); })
      .catch(function (e) {
        results.push({ name: '동기화 엔진 테스트 실행 오류', ok: false, actual: String(e && e.stack ? e.stack : e) });
      })
      .then(function () { runRecurringTransferTests(); })
      .catch(function (e) {
        results.push({ name: '반복 이체 테스트 실행 오류', ok: false, actual: String(e && e.stack ? e.stack : e) });
      })
      .then(function () { runCategoryRenameTests(); })
      .catch(function (e) {
        results.push({ name: '카테고리 이름·드래그 테스트 실행 오류', ok: false, actual: String(e && e.stack ? e.stack : e) });
      })
      .then(function () { runFixedSortTests(); })
      .catch(function (e) {
        results.push({ name: '고정지출 정렬 테스트 실행 오류', ok: false, actual: String(e && e.stack ? e.stack : e) });
      })
      .then(function () { runSavingsTransferTests(); })
      .catch(function (e) {
        results.push({ name: '저축성 이체 테스트 실행 오류', ok: false, actual: String(e && e.stack ? e.stack : e) });
      })
      .then(function () { runExportKeyTests(); })
      .catch(function (e) {
        results.push({ name: 'JSON 내보내기 키 제외 테스트 실행 오류', ok: false, actual: String(e && e.stack ? e.stack : e) });
      })
      .then(function () { runNegativeExpenseTests(); })
      .catch(function (e) {
        results.push({ name: '지출 음수 금액 테스트 실행 오류', ok: false, actual: String(e && e.stack ? e.stack : e) });
      })
      .then(function () { runLivingBudgetTests(); })
      .catch(function (e) {
        results.push({ name: '생활비 일일 예산 테스트 실행 오류', ok: false, actual: String(e && e.stack ? e.stack : e) });
      })
      .then(function () { runV190LivingTests(); })
      .catch(function (e) {
        results.push({ name: 'v1.9.0 생활비·환급 테스트 실행 오류', ok: false, actual: String(e && e.stack ? e.stack : e) });
      })
      .then(function () { runV190RefundAutoTests(); })
      .catch(function (e) {
        results.push({ name: 'v1.9.0 환급·카드 자동 이체 테스트 실행 오류', ok: false, actual: String(e && e.stack ? e.stack : e) });
      })
      .then(function () { runV190AccountTests(); })
      .catch(function (e) {
        results.push({ name: 'v1.9.0 계정 정합성 테스트 실행 오류', ok: false, actual: String(e && e.stack ? e.stack : e) });
      })
      .then(function () { runV190GoalsTests(); })
      .catch(function (e) {
        results.push({ name: 'v1.9.0 저축·대출·정리 테스트 실행 오류', ok: false, actual: String(e && e.stack ? e.stack : e) });
      })
      .then(function () { return summaryOf(); });
  }

  if (typeof module === 'object' && module.exports) {
    module.exports = { run: run, runAll: runAll };
  } else {
    root.__runTests__ = runAll;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
