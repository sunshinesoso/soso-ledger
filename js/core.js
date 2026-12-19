/*!
 * soso-ledger · core.js
 * 소소 가계부의 계산 로직만 모은 파일. DOM에 의존하지 않아 테스트(quickjs/브라우저)에서 그대로 씁니다.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.SosoCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var VERSION = 1;
  var THEMES = ['mint', 'gray', 'pink', 'chiikawa'];

  var EXPENSE_CATEGORIES = [
    '식비', '생필품', '교통', '주거·공과금', '통신', '교육', '의료',
    '보험', '대출이자', '여가', '의류·미용', '경조사', '자녀', '저축', '구독', '기타'
  ];
  var INCOME_CATEGORIES = ['급여', '부수입', '이자', '기타수입'];
  var FIXED_CATEGORY = '고정지출';
  /* 사용자가 지울 수 없는 마지막 기본 카테고리 — 늘 목록 맨 끝에 둡니다. */
  var DEFAULT_EXPENSE_CATEGORY = '기타';
  var DEFAULT_INCOME_CATEGORY = '기타수입';
  /* 카테고리로 쓸 수 없는 이름 — 내역 구분·필터에서 이미 쓰는 말입니다. */
  var RESERVED_CATEGORIES = ['고정지출', '이체', '전체'];
  var CATEGORY_NAME_MAX = 10;

  /* 내역 구분 — 지출·수입·이체. 이체는 월 지출/수입 합계에 넣지 않고 계좌 잔액에만 반영합니다. */
  var TX_TYPES = ['expense', 'income', 'transfer'];
  var TRANSFER_CATEGORY = '이체';
  var ACCOUNT_KINDS = ['bank', 'card'];
  var ACCOUNT_KIND_LABEL = { bank: '통장', card: '카드' };

  /* 영수증 AI(Gemini) 모델 — 2026년에 새로 만든 API 키는 구형 모델을 404로 막습니다. */
  var DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
  var RETIRED_GEMINI_MODELS = ['gemini-2.5-flash'];
  /* 호출이 '모델 없음'으로 실패하면 이 순서로 다시 시도합니다. */
  var GEMINI_MODEL_CANDIDATES = [
    'gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-2.5-flash-lite', 'gemini-1.5-flash'
  ];

  /* 빠른 입력 모드의 원터치 칩 — 라벨은 짧게, 저장은 기존 카테고리로(통계 호환) */
  var QUICK_CATEGORIES = [
    { label: '식비', category: '식비', emoji: '🍚', memo: '' },
    { label: '생필품', category: '생필품', emoji: '🧻', memo: '' },
    { label: '카페·간식', category: '식비', emoji: '☕', memo: '카페·간식' },
    { label: '교통·주유', category: '교통', emoji: '🚗', memo: '교통·주유' },
    { label: '의료', category: '의료', emoji: '💊', memo: '' },
    { label: '아이들', category: '자녀', emoji: '🧸', memo: '아이들' },
    { label: '기타', category: '기타', emoji: '📦', memo: '' }
  ];
  /* 예전 빠른 입력의 고정 결제수단 — v1.6.13부터 화면은 예비비 탭의 카드·통장 목록을 씁니다.
     (저장된 기록·옛 화면과의 호환을 위해 목록 자체는 남겨 둡니다.) */
  var QUICK_METHODS = ['국민카드', '현대카드', '롯데카드', '신한카드', '현금/계좌'];
  var QUICK_AMOUNTS = [
    { value: 1000, label: '1천' },
    { value: 5000, label: '5천' },
    { value: 10000, label: '1만' },
    { value: 50000, label: '5만' }
  ];

  /* 할부 개월 수 — 자주 쓰는 값은 바로 고르고, 그 밖은 직접 입력(2~36개월) */
  var INSTALLMENT_MONTHS = [1, 2, 3, 4, 5, 6, 10, 12];
  var INSTALLMENT_MIN = 2;
  var INSTALLMENT_MAX = 36;

  /* 카드별 청구일 — 할부 2회차부터 어느 날에 담을지 카드마다 정해 둡니다.
     미설정(null)이면 결제일과 같은 일자로 담깁니다.
     기본 4개는 늘 목록에 두고, 설정에서 직접 추가한 카드(삼성카드·우리카드 등)도 함께 씁니다. */
  var CARD_BILLING_CARDS = ['국민카드', '현대카드', '롯데카드', '신한카드'];
  var CARD_BILLING_BRANDS = { '국민카드': '국민', '현대카드': '현대', '롯데카드': '롯데', '신한카드': '신한' };
  var CARD_NAME_MAX = 12;

  /* ---------------------------------------------------------------- 카테고리 관리 (v1.6.15) */
  /* 카테고리는 state.settings.expenseCategories / incomeCategories 에 저장합니다.
     저장된 목록이 없던 예전 기록은 기본 목록(구독 포함)을 씁니다 — 한 번 저장된 뒤에는
     사용자가 지운 카테고리를 다시 넣지 않으므로, 배열이 있는지 여부만으로 구분합니다. */
  function defaultExpenseCategories() { return EXPENSE_CATEGORIES.slice(); }
  function defaultIncomeCategories() { return INCOME_CATEGORIES.slice(); }

  /* 화면에 그대로 그리는 이름이라 따옴표·꺾쇠 같은 글자를 빼고, 앞뒤 공백을 정리합니다. */
  function normalizeCategoryName(name) {
    return String(name == null ? '' : name)
      .replace(/[<>"'`\\]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  /* 저장된 목록을 다듬습니다 — 빈 이름·예약 이름·중복을 빼고, 지울 수 없는 기본(기타)을
     맨 끝에 둡니다. 목록이 아예 없으면(예전 기록) 기본 목록을 돌려줍니다. */
  function normalizeCategoryList(raw, defaults, lastName) {
    var defs = Array.isArray(defaults) ? defaults.slice() : [];
    var keep = lastName || defs[defs.length - 1] || '';
    if (!Array.isArray(raw)) return defs;
    var out = [];
    raw.forEach(function (v) {
      var n = normalizeCategoryName(v);
      if (!n) return;
      if (RESERVED_CATEGORIES.indexOf(n) >= 0) return;
      if (out.indexOf(n) >= 0) return;
      out.push(n);
    });
    if (!out.length) return defs;
    if (keep) {
      var at = out.indexOf(keep);
      if (at < 0) out.push(keep);
      else if (at !== out.length - 1) { out.splice(at, 1); out.push(keep); }
    }
    return out;
  }

  /* 상태(state)나 설정(settings) 어느 쪽을 넘겨도 그 사용자의 카테고리 목록을 돌려줍니다. */
  function settingsOf(src) {
    var o = (src && typeof src === 'object') ? src : {};
    return (o.settings && typeof o.settings === 'object') ? o.settings : o;
  }

  function getExpenseCategories(src) {
    var s = settingsOf(src);
    return normalizeCategoryList(s.expenseCategories, EXPENSE_CATEGORIES, DEFAULT_EXPENSE_CATEGORY);
  }

  function getIncomeCategories(src) {
    var s = settingsOf(src);
    return normalizeCategoryList(s.incomeCategories, INCOME_CATEGORIES, DEFAULT_INCOME_CATEGORY);
  }

  /* 카테고리 추가 — 빈 값·너무 긴 이름·예약 이름·이미 있는 이름은 넣지 않고 이유를 돌려줍니다.
     새 카테고리는 마지막 기본 카테고리(기타) 바로 앞에 들어갑니다. */
  function addCategory(raw, name, kind) {
    var income = kind === 'income';
    var defs = income ? INCOME_CATEGORIES : EXPENSE_CATEGORIES;
    var last = income ? DEFAULT_INCOME_CATEGORY : DEFAULT_EXPENSE_CATEGORY;
    var list = normalizeCategoryList(raw, defs, last);
    var n = normalizeCategoryName(name);
    if (!n) return { ok: false, reason: 'empty', categories: list };
    if (n.length > CATEGORY_NAME_MAX) return { ok: false, reason: 'long', categories: list };
    if (RESERVED_CATEGORIES.indexOf(n) >= 0) return { ok: false, reason: 'reserved', categories: list };
    if (list.indexOf(n) >= 0) return { ok: false, reason: 'dup', name: n, categories: list };
    var at = list.indexOf(last);
    if (at < 0) list.push(n); else list.splice(at, 0, n);
    return { ok: true, name: n, categories: list };
  }

  /* 카테고리 삭제 — 마지막 기본 카테고리(기타·기타수입)는 지우지 않습니다.
     이미 기록된 내역·고정지출의 카테고리 글자는 건드리지 않습니다(화면에는 그대로 남음). */
  function removeCategory(raw, name, kind) {
    var income = kind === 'income';
    var defs = income ? INCOME_CATEGORIES : EXPENSE_CATEGORIES;
    var last = income ? DEFAULT_INCOME_CATEGORY : DEFAULT_EXPENSE_CATEGORY;
    var list = normalizeCategoryList(raw, defs, last);
    var n = normalizeCategoryName(name);
    if (!n) return { ok: false, reason: 'missing', categories: list };
    if (n === last) return { ok: false, reason: 'default', name: n, categories: list };
    var at = list.indexOf(n);
    if (at < 0) return { ok: false, reason: 'missing', name: n, categories: list };
    list.splice(at, 1);
    return { ok: true, name: n, categories: list };
  }

  /* 카테고리 순서 바꾸기 (v1.7.0) — ◀ ▶ 로 한 칸씩 옵깁니다.
     지울 수 없는 기본 카테고리(기타·기타수입)는 늘 맨 끝에 두고 그 자리로는 옮기지 않습니다. */
  function moveCategory(raw, name, delta, kind) {
    var income = kind === 'income';
    var defs = income ? INCOME_CATEGORIES : EXPENSE_CATEGORIES;
    var last = income ? DEFAULT_INCOME_CATEGORY : DEFAULT_EXPENSE_CATEGORY;
    var list = normalizeCategoryList(raw, defs, last);
    var n = normalizeCategoryName(name);
    var at = list.indexOf(n);
    if (at < 0) return { ok: false, reason: 'missing', categories: list };
    if (n === last) return { ok: false, reason: 'locked', categories: list };
    var to = at + (delta < 0 ? -1 : 1);
    /* 0 ~ (마지막-1) 사이에서만 움직입니다 — 기타는 제자리 */
    if (to < 0 || to > list.length - 2) return { ok: false, reason: 'edge', categories: list };
    list.splice(at, 1);
    list.splice(to, 0, n);
    return { ok: true, name: n, categories: list, from: at, to: to };
  }

  /* 카테고리 목록 받기 — 배열을 그대로 넘겨도 되고, 상태(state)·설정(settings)을 넘겨도 됩니다. */
  function categoryListOf(raw, kind) {
    var income = kind === 'income';
    var defs = income ? INCOME_CATEGORIES : EXPENSE_CATEGORIES;
    var last = income ? DEFAULT_INCOME_CATEGORY : DEFAULT_EXPENSE_CATEGORY;
    var src = raw;
    if (!Array.isArray(src)) {
      var st = settingsOf(src);
      src = st[income ? 'incomeCategories' : 'expenseCategories'];
    }
    return normalizeCategoryList(src, defs, last);
  }

  /* 카테고리 이름 바꾸기 (v1.7.2) — 같은 자리에서 이름만 바꿉니다.
     지울 수 없는 기본 카테고리(기타·기타수입)는 바꾸지 않고, 이미 있는 이름·예약 이름은 막습니다. */
  function renameCategory(raw, name, newName, kind) {
    var list = categoryListOf(raw, kind);
    var last = kind === 'income' ? DEFAULT_INCOME_CATEGORY : DEFAULT_EXPENSE_CATEGORY;
    var n = normalizeCategoryName(name);
    var nn = normalizeCategoryName(newName);
    if (!n || list.indexOf(n) < 0) return { ok: false, reason: 'missing', name: n, categories: list };
    if (n === last) return { ok: false, reason: 'default', name: n, categories: list };
    if (!nn) return { ok: false, reason: 'empty', name: n, categories: list };
    if (nn.length > CATEGORY_NAME_MAX) return { ok: false, reason: 'long', name: n, categories: list };
    if (RESERVED_CATEGORIES.indexOf(nn) >= 0) return { ok: false, reason: 'reserved', name: n, categories: list };
    if (nn === n) return { ok: false, reason: 'same', name: n, categories: list };
    if (list.indexOf(nn) >= 0) return { ok: false, reason: 'dup', name: nn, categories: list };
    var at = list.indexOf(n);
    list[at] = nn;
    return { ok: true, name: n, newName: nn, at: at, categories: list };
  }

  /* 카테고리 이름을 바꾸면 지난 기록의 카테고리 글자도 함께 바꿉니다 (v1.7.2).
     - 모든 달의 내역(txs) — 그 구분(지출/수입)의 내역만
     - 모든 달의 고정지출 항목(items)의 category
     - 예전 기록이 구분(kind) 자리에 카테고리를 넣어 둔 경우 그 kind
     고정지출 그룹 이름은 화면에서 카테고리로 묶어 보여 주므로 건드리지 않습니다. */
  function renameCategoryRecords(months, name, newName, kind) {
    var income = kind === 'income';
    var from = normalizeCategoryName(name);
    var to = normalizeCategoryName(newName);
    var out = { txCount: 0, itemCount: 0 };
    if (!from || !to || from === to) return out;
    var src = (months && typeof months === 'object') ? months : {};
    Object.keys(src).forEach(function (k) {
      var m = src[k];
      if (!m || typeof m !== 'object') return;
      (Array.isArray(m.txs) ? m.txs : []).forEach(function (t) {
        if (!t) return;
        var type = t.type === 'income' ? 'income' : (t.type === 'transfer' ? 'transfer' : 'expense');
        if (type === 'transfer') return;               /* 이체는 카테고리가 늘 ‘이체’ */
        if ((type === 'income') !== income) return;    /* 지출↔수입은 이름이 같아도 다른 목록 */
        if (String(t.category || '') !== from) return;
        t.category = to;
        out.txCount++;
      });
      (Array.isArray(m.fixedGroups) ? m.fixedGroups : []).forEach(function (g) {
        (Array.isArray(g && g.items) ? g.items : []).forEach(function (it) {
          if (!it) return;
          var changed = false;
          if (String(it.category || '') === from) { it.category = to; changed = true; }
          /* 예전 기록 중 구분(kind) 자리에 카테고리 이름이 들어 있던 경우만 함께 바꿉니다. */
          var kd = String(it.kind || '');
          if (kd && kd !== 'saving' && kd !== 'fixed' && kd === from) { it.kind = to; changed = true; }
          if (changed) out.itemCount++;
        });
      });
    });
    return out;
  }

  /* 카테고리를 드래그한 자리로 옮기기 (v1.7.2).
     toIndex는 ‘옮길 카테고리를 뺀 목록’에서 놓은 자리(0 ~ 마지막-1)입니다.
     지울 수 없는 기본 카테고리(기타·기타수입)는 늘 맨 끝에 남습니다. */
  function moveCategoryTo(raw, name, toIndex, kind) {
    var last = kind === 'income' ? DEFAULT_INCOME_CATEGORY : DEFAULT_EXPENSE_CATEGORY;
    var list = categoryListOf(raw, kind);
    var n = normalizeCategoryName(name);
    var at = list.indexOf(n);
    if (at < 0) return { ok: false, reason: 'missing', categories: list };
    if (n === last) return { ok: false, reason: 'locked', categories: list };
    var max = list.length - 2;                        /* 기타는 늘 맨 끝 */
    var to = Math.round(num(toIndex));
    if (!isFinite(to) || to < 0) to = 0;
    if (to > max) to = max;
    if (to === at) return { ok: true, name: n, categories: list, from: at, to: at };
    list.splice(at, 1);
    list.splice(to, 0, n);
    return { ok: true, name: n, categories: list, from: at, to: to };
  }

  /* ---------------------------------------------------------------- 숫자/날짜 */
  function num(v) {
    if (typeof v === 'number') return isFinite(v) ? v : 0;
    if (v === null || v === undefined) return 0;
    var n = Number(String(v).replace(/[,\s원₩]/g, ''));
    return isFinite(n) ? n : 0;
  }

  /* 금액 칸에 '120,000+45,000'처럼 +로 이어 적은 식을 합산합니다.
     카드값처럼 한 칸에 여러 금액을 더해 넣을 때 씁니다.
     +가 없는 값은 num(v)와 같게 읽고, 빈 값이거나 0 이하면 0입니다. */
  function sumExpr(v) {
    if (typeof v === 'number') return isFinite(v) && v > 0 ? Math.round(v) : 0;
    var s = String(v === null || v === undefined ? '' : v).replace(/＋/g, '+');
    if (s.indexOf('+') < 0) {
      var single = num(s);
      return single > 0 ? Math.round(single) : 0;
    }
    var sum = 0;
    s.split('+').forEach(function (part) { sum += num(part); });
    return sum > 0 ? Math.round(sum) : 0;
  }

  function round(n) { return Math.round(num(n)); }

  function won(n) {
    var v = round(n);
    var neg = v < 0;
    var s = String(Math.abs(v)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return (neg ? '-' : '') + s;
  }

  function wonUnit(n) { return won(n) + '원'; }

  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  function ymKey(year, month) { return String(year) + '-' + pad2(month); }

  function parseYM(key) {
    var parts = String(key || '').split('-');
    return { year: Number(parts[0]) || 1970, month: Number(parts[1]) || 1 };
  }

  function isYM(key) { return /^\d{4}-(0[1-9]|1[0-2])$/.test(String(key || '')); }

  function daysInMonth(key) {
    var p = parseYM(key);
    return new Date(p.year, p.month, 0).getDate();
  }

  function addMonths(key, delta) {
    var p = parseYM(key);
    var idx = p.year * 12 + (p.month - 1) + num(delta);
    return ymKey(Math.floor(idx / 12), (idx % 12) + 1);
  }

  /* 전월·다음 달 — 2026-01의 전월은 2025-12로 해가 넘어갑니다. */
  function prevYM(key) { return addMonths(key, -1); }
  function nextYM(key) { return addMonths(key, 1); }

  function dateStr(key, day) { return key + '-' + pad2(day); }

  /* ---------------------------------------------------------------- 고정지출 지출일자 */
  /* 매달 나가는 고정지출의 ‘매달 지출 일자’ — 1~31 정수, 말일은 'last', 정하지 않았으면 0.
     예전 기록(숫자 없음·0)은 그대로 0으로 두어 캘린더에서 1일에 담깁니다. */
  function normalizeFixedDay(v) {
    if (v === 'last' || String(v == null ? '' : v).toLowerCase() === 'last') return 'last';
    var n = Math.round(num(v));
    return (isFinite(n) && n >= 1 && n <= 31) ? n : 0;
  }

  /* '매월 12일' / '매월 말일' / '' */
  function fixedDayLabel(day) {
    var d = normalizeFixedDay(day);
    if (d === 'last') return '매월 말일';
    return d ? '매월 ' + d + '일' : '';
  }

  /* ---------------------------------------------------------------- 고정지출 항목 정렬 (v1.7.3) */
  /* 고정지출 그룹 안 항목을 화면에서만 정렬합니다 — 저장 데이터(항목 순서·id)는 건드리지 않습니다.
     · name  : 가나다순(localeCompare 'ko') → 같으면 지출일 → 같으면 원래 순서
     · day   : 지출일순(1~31 → 말일 32 → 일자 없음 99) → 같으면 가나다순 → 원래 순서
     · input : 입력한 순서 그대로 */
  var FIXED_SORTS = ['name', 'day', 'input'];
  var FIXED_SORT_LABEL = { name: '가나다순', day: '지출일순', input: '입력순' };

  function fixedSortMode(v) {
    return FIXED_SORTS.indexOf(v) >= 0 ? v : 'input';
  }

  /* 정렬용 지출일 값 — 말일은 32, 일자를 정하지 않았으면 99(맨 뒤) */
  function fixedSortDay(day) {
    var d = normalizeFixedDay(day);
    if (d === 'last') return 32;
    return d ? d : 99;
  }

  /* 두 고정지출 항목을 정렬 기준으로 비교합니다(0이면 같은 순서 → 부른 쪽이 원래 순서를 유지). */
  function fixedSortCompare(a, b, mode) {
    var m = fixedSortMode(mode);
    if (m === 'input') return 0;
    var na = String(a && a.name == null ? '' : a.name);
    var nb = String(b && b.name == null ? '' : b.name);
    if (m === 'name') {
      var byName = na.localeCompare(nb, 'ko');
      if (byName) return byName;
      return fixedSortDay(a && a.day) - fixedSortDay(b && b.day);
    }
    var dd = fixedSortDay(a && a.day) - fixedSortDay(b && b.day);
    if (dd) return dd;
    return na.localeCompare(nb, 'ko');
  }

  /* 항목 배열을 정렬한 새 배열로 돌려줍니다(원본은 그대로).
     같은 값이면 원래 자리를 지키도록 index 를 마지막 tie-break 로 씁니다. */
  function fixedSortItems(items, mode) {
    var m = fixedSortMode(mode);
    var list = (items || []).map(function (it, i) { return { it: it, i: i }; });
    if (m === 'input') return list.map(function (x) { return x.it; });
    list.sort(function (x, y) {
      return fixedSortCompare(x.it, y.it, m) || (x.i - y.i);
    });
    return list.map(function (x) { return x.it; });
  }

  /* 그 달에 실제로 며칠인지 — 말일이면 그 달 마지막 날(2월 28/29일 등), 정하지 않았으면 0 */
  function fixedDayOfMonth(day, ym) {
    var d = normalizeFixedDay(day);
    if (d === 'last') return daysInMonth(ym);
    if (!d) return 0;
    return Math.min(d, daysInMonth(ym));
  }

  /* ---------------------------------------------------------------- 할부 */
  /* 개월 수를 실제 입력할 수 있는 값으로 다듬습니다(1~36). */
  function instMonths(v) {
    var n = Math.round(num(v));
    if (!isFinite(n) || n < 1) n = 1;
    if (n > INSTALLMENT_MAX) n = INSTALLMENT_MAX;
    return n;
  }

  /* 총액을 개월 수로 나눈 회차별 금액 — 원 단위 자투리는 첫 달에 더합니다.
     예) 300,000원 × 3개월 → [100000, 100000, 100000], 100,000원 × 3개월 → [33340, 33330, 33330] */
  function instAmounts(total, months) {
    var t = Math.abs(round(total));
    var n = instMonths(months);
    var each = Math.floor(t / n);
    var rest = t - each * n;
    var out = [];
    for (var i = 0; i < n; i++) out.push(i === 0 ? each + rest : each);
    return out;
  }

  /* 카드 이름 다듬기 — 띄어쓰기를 없애 '삼성 카드'와 '삼성카드'를 같은 카드로 봅니다(최대 12자).
     화면에 그대로 그리는 이름이라 따옴표·꺾쇠 같은 글자는 빼 둡니다. */
  function normalizeCardName(name) {
    return String(name == null ? '' : name).replace(/\s+/g, '').replace(/[<>"'`\\]/g, '');
  }

  /* 기본 카드 + 직접 추가한 카드 이름 목록 (기본 4개가 먼저, 추가한 카드는 넣은 순서대로) */
  function billingCardNames(cardBillingDays) {
    var o = (cardBillingDays && typeof cardBillingDays === 'object') ? cardBillingDays : {};
    var out = CARD_BILLING_CARDS.slice();
    Object.keys(o).forEach(function (key) {
      var name = normalizeCardName(key);
      if (!name || out.indexOf(name) >= 0) return;
      out.push(name);
    });
    return out;
  }

  /* 설정에서 지울 수 없는 기본 카드인지 */
  function isDefaultBillingCard(name) {
    return CARD_BILLING_CARDS.indexOf(normalizeCardName(name)) >= 0;
  }

  /* 카드별 청구일 설정을 정리합니다 — 기본 4개 키를 늘 두고, 추가한 카드도 함께 1~31 또는 null로 맞춥니다. */
  function normalizeCardBillingDays(raw) {
    var o = (raw && typeof raw === 'object') ? raw : {};
    var out = {};
    function put(name, day) {
      var d = Math.round(num(day));
      out[name] = (isFinite(d) && d >= 1 && d <= 31) ? d : null;
    }
    CARD_BILLING_CARDS.forEach(function (name) { put(name, o[name]); });
    Object.keys(o).forEach(function (key) {
      var name = normalizeCardName(key);
      if (!name) return;
      if (out.hasOwnProperty(name)) {
        if (out[name] == null) put(name, o[key]);
        return;
      }
      put(name, o[key]);
    });
    return out;
  }

  /* 카드 추가 — 빈 이름·이미 있는 이름·너무 긴 이름은 넣지 않고 이유를 돌려줍니다. */
  function addCardBillingDay(raw, name, day) {
    var days = normalizeCardBillingDays(raw);
    var n = normalizeCardName(name);
    var d = Math.round(num(day));
    if (!n) return { ok: false, reason: 'empty', days: days };
    if (n.length > CARD_NAME_MAX) return { ok: false, reason: 'long', days: days };
    if (days.hasOwnProperty(n)) return { ok: false, reason: 'dup', card: n, days: days };
    if (!(isFinite(d) && d >= 1 && d <= 31)) return { ok: false, reason: 'day', days: days };
    days[n] = d;
    return { ok: true, card: n, days: days };
  }

  /* 추가한 카드 지우기 — 기본 4개 카드는 지우지 않습니다(청구일은 미설정으로 바꿀 수 있음). */
  function removeCardBillingDay(raw, name) {
    var days = normalizeCardBillingDays(raw);
    var n = normalizeCardName(name);
    if (n && CARD_BILLING_CARDS.indexOf(n) >= 0) return { ok: false, reason: 'default', days: days };
    if (!n || !days.hasOwnProperty(n)) return { ok: false, reason: 'missing', days: days };
    delete days[n];
    return { ok: true, card: n, days: days };
  }

  /* 결제수단 글자('국민카드', 'KB국민체크', '삼성카드')에서 카드 이름을 찾습니다. 없으면 ''. */
  function billingCardKey(method, cardBillingDays) {
    var m = String(method == null ? '' : method).replace(/\s+/g, '');
    if (!m) return '';
    /* 이름이 긴 카드부터 맞춰 봅니다('삼성체크카드'가 '삼성카드'보다 먼저) */
    var names = billingCardNames(cardBillingDays).sort(function (a, b) { return b.length - a.length; });
    var i;
    for (i = 0; i < names.length; i++) {
      if (m.indexOf(names[i]) >= 0) return names[i];
    }
    for (i = 0; i < names.length; i++) {
      var brand = CARD_BILLING_BRANDS[names[i]] ||
        (names[i].slice(-2) === '카드' && names[i].length > 2 ? names[i].slice(0, -2) : '');
      if (brand && brand.length >= 2 && m.indexOf(brand) >= 0) return names[i];
    }
    return '';
  }

  /* 결제수단에 맞는 청구일(1~31). 미설정이거나 카드가 아니면 0. */
  function billingDayFor(cardBillingDays, method) {
    var key = billingCardKey(method, cardBillingDays);
    if (!key) return 0;
    var days = normalizeCardBillingDays(cardBillingDays);
    return days[key] || 0;
  }

  /* 할부 회차별 날짜.
     1회차는 결제한 날 그대로, 2회차부터는 청구일이 있으면 그 날(그 달에 그 날이 없으면 말일),
     없으면 결제일과 같은 일자(그 달에 그 날이 없으면 말일)로 담습니다. */
  function instDates(date, months, billingDay) {
    var base = String(date || todayStr()).slice(0, 10);
    var baseYm = isYM(base.slice(0, 7)) ? base.slice(0, 7) : todayStr().slice(0, 7);
    var day = Math.min(Math.max(Math.round(num(base.slice(8, 10))) || 1, 1), 31);
    var bill = Math.round(num(billingDay));
    if (!(bill >= 1 && bill <= 31)) bill = 0;
    var n = instMonths(months);
    var out = [];
    for (var i = 0; i < n; i++) {
      var ym = addMonths(baseYm, i);
      var want = i === 0 ? day : (bill || day);
      out.push(dateStr(ym, Math.min(want, daysInMonth(ym))));
    }
    return out;
  }

  /* 할부 내역이면 '할부 2/3', 아니면 '' */
  function instLabel(inst) {
    if (!inst || !inst.of || inst.of < 2) return '';
    return '할부 ' + inst.n + '/' + inst.of;
  }

  function weekdayOf(key, day) {
    var p = parseYM(key);
    return new Date(p.year, p.month - 1, day).getDay(); // 0=일
  }

  function todayStr(d) {
    var t = d || new Date();
    return t.getFullYear() + '-' + pad2(t.getMonth() + 1) + '-' + pad2(t.getDate());
  }

  var uidSeq = 0;
  function uid(prefix) {
    uidSeq += 1;
    return (prefix || 'id') + '-' + Date.now().toString(36) + '-' + uidSeq.toString(36);
  }

  /* ---------------------------------------------------------------- 정규화 */
  /* 클라우드 동기화 연결 정보 — 데이터가 아니라 '이 기기의 연결 설정'입니다.
     동기화 문서에는 실려 나가지 않고(Firestore에 저장 안 됨), 기기마다 따로 가집니다. */
  function defaultCloud() {
    return {
      enabled: false,
      config: null,
      ledgerId: '',
      docId: '',
      pinHash: '',
      includeKeys: false
    };
  }

  var CLOUD_CONFIG_KEYS = ['apiKey', 'authDomain', 'projectId', 'storageBucket', 'messagingSenderId', 'appId', 'measurementId', 'databaseURL'];

  function normalizeCloudSettings(c) {
    var o = (c && typeof c === 'object') ? c : {};
    var cfg = (o.config && typeof o.config === 'object') ? o.config : null;
    var clean = null;
    if (cfg) {
      clean = {};
      CLOUD_CONFIG_KEYS.forEach(function (k) {
        if (cfg[k] != null && String(cfg[k]).trim()) clean[k] = String(cfg[k]).trim();
      });
      if (!clean.apiKey && !clean.projectId && !clean.appId) clean = null;
    }
    return {
      enabled: !!o.enabled,
      config: clean,
      ledgerId: String(o.ledgerId || ''),
      docId: String(o.docId || ''),
      pinHash: String(o.pinHash || ''),
      includeKeys: !!o.includeKeys
    };
  }

  var DEFAULT_LIVING_CATEGORIES = ['식비', '생필품', '의료', '의류·미용'];
  /* 카드 사용 시 자동 이체 대상에서 빼는 카테고리 (v1.9.0) — 고정지출은 일반 지출에 없어 따로 뺍니다. */
  var AUTO_TRANSFER_EXCLUDED_CATEGORIES = ['교육', '보험', '대출이자'];
  /* 카드별 출금 통장 기본 매핑 (v1.9.0) — 이름이 비슷한 통장이 있으면 자동으로 찾습니다. */
  var DEFAULT_CARD_BANK_NAMES = {
    '신한': '나영이카드+애들학원비 통장',
    '롯데': '나영이카드+애들학원비 통장',
    '국민': '성태 카드 통장',
    '현대': '성태 카드 통장'
  };

  function defaultLivingBudget() {
    return {
      /* v1.9.0 — 기본은 ‘월 예산 기준’. 통장 잔액 기준은 검산용입니다. */
      mode: 'budget',
      monthlyBudget: 1000000,
      weekendMultiplier: 1.5,
      useHolidays: true,
      bankAccountId: '',
      categories: DEFAULT_LIVING_CATEGORIES.slice(),
      /* 카드 생활비 지출 → 생활비통장에서 카드 출금 통장으로 예정 이체 자동 생성 */
      cardAutoTransfer: true,
      /* 카드 브랜드(신한·롯데·국민·현대…) → 출금 통장 id (비어 있으면 이름으로 자동 찾기) */
      cardBanks: {}
    };
  }

  function normalizeCardBanks(raw) {
    var out = {};
    var o = (raw && typeof raw === 'object') ? raw : {};
    Object.keys(o).forEach(function (k) {
      var key = String(k || '').replace(/카드$/, '').trim();
      var v = String(o[k] == null ? '' : o[k]).trim();
      if (key && v) out[key] = v;
    });
    return out;
  }

  function normalizeLivingBudget(raw) {
    var def = defaultLivingBudget();
    var o = (raw && typeof raw === 'object') ? raw : {};
    var cats = Array.isArray(o.categories)
      ? o.categories.map(normalizeCategoryName).filter(function (c, i, arr) { return c && arr.indexOf(c) === i; })
      : def.categories.slice();
    var mult = num(o.weekendMultiplier);
    if (!(mult >= 1 && mult <= 5)) mult = def.weekendMultiplier;
    /* v1.9.0 마이그레이션: 예전 버전은 기본값으로 저장된 mode:'balance' 가 ‘사용자가 고른 값’인지
       구분할 수 없습니다. v1.9.0 이전 기록(v2 표시 없음)의 balance 는 기본값이었으므로 budget 으로 옮깁니다.
       설정에서 통장 잔액 기준을 고르면 v2:true 와 함께 저장되어 그대로 유지됩니다. */
    var isBudget = o.mode !== 'balance' || o.v2 !== true;
    return {
      mode: isBudget ? 'budget' : 'balance',
      monthlyBudget: o.monthlyBudget != null ? Math.max(0, num(o.monthlyBudget)) : def.monthlyBudget,
      weekendMultiplier: Math.round(mult * 100) / 100,
      useHolidays: o.useHolidays !== false,
      bankAccountId: String(o.bankAccountId || ''),
      categories: cats,
      cardAutoTransfer: o.cardAutoTransfer !== false,
      cardBanks: normalizeCardBanks(o.cardBanks),
      v2: true
    };
  }

  /* ---------------------------------------------------------------- 주택자금 목표 (v1.9.0) */
  function defaultHousingGoal() {
    return { target: 0, expectedRefund: 0, expectedBonus: 0 };
  }

  function normalizeHousingGoal(raw) {
    var o = (raw && typeof raw === 'object') ? raw : {};
    return {
      target: Math.max(0, num(o.target)),
      expectedRefund: Math.max(0, num(o.expectedRefund)),
      expectedBonus: Math.max(0, num(o.expectedBonus))
    };
  }

  /* 주택자금 목표 진행률 — 현재 자산(순자산) + 예정 환급·상여 대비 목표 금액 */
  function housingGoalProgress(goal, opts) {
    var g = normalizeHousingGoal(goal);
    var o = opts || {};
    var current = num(o.currentAssets);
    var monthlySavings = num(o.monthlySavings);
    var upcoming = g.expectedRefund + g.expectedBonus;
    var available = current + upcoming;
    var remaining = Math.max(0, g.target - available);
    var pct = g.target > 0 ? Math.max(0, Math.min(100, (available / g.target) * 100)) : 0;
    var monthsLeft = (g.target > 0 && remaining > 0 && monthlySavings > 0) ? Math.ceil(remaining / monthlySavings) : 0;
    return {
      target: g.target,
      currentAssets: current,
      monthlySavings: monthlySavings,
      expectedRefund: g.expectedRefund,
      expectedBonus: g.expectedBonus,
      upcoming: upcoming,
      available: available,
      remaining: remaining,
      pct: pct,
      monthsLeft: monthsLeft,
      reached: g.target > 0 && available >= g.target
    };
  }

  function defaultSettings() {
    return {
      geminiKey: '',
      aiProvider: 'gemini',
      geminiModel: DEFAULT_GEMINI_MODEL,
      ollamaUrl: 'http://localhost:11434',
      ollamaModel: 'qwen2.5vl:7b',
      defaultMethod: '국민카드',
      defaultSalary: 0,
      /* 카드별 청구일 — 할부 2회차부터 이 날짜로 담깁니다(미설정이면 결제일과 같은 날) */
      cardBillingDays: normalizeCardBillingDays(null),
      /* 카테고리 목록 — 설정에서 추가·삭제할 수 있고 클라우드로 함께 동기화됩니다.
         저장된 값이 없던 예전 기록은 이 기본 목록(구독 포함)을 씁니다. */
      expenseCategories: defaultExpenseCategories(),
      incomeCategories: defaultIncomeCategories(),
      livingBudget: defaultLivingBudget(),
      /* 주택자금 목표 (v1.9.0) — 목표 금액·예정 환급·예정 상여 */
      housingGoal: defaultHousingGoal(),
      /* 앱 잠금 — 4자리 숫자. 화면에 그대로 남기지 않도록 해시만 보관합니다. */
      lock: { enabled: false, pinHash: '', setAt: 0 },
      cloud: defaultCloud()
    };
  }

  function normalizeItem(it, gi, ii) {
    var o = it || {};
    var expected = num(o.expected);
    var actual = num(o.actual);
    var category = o.category || (o.kind === 'saving' ? '저축' : FIXED_CATEGORY);
    return {
      id: o.id || 'item-' + gi + '-' + ii,
      name: String(o.name || '항목'),
      expected: expected,
      actual: actual,
      category: category,
      kind: o.kind === 'saving' ? 'saving' : 'fixed',
      day: normalizeFixedDay(o.day),
      method: o.method || ''
    };
  }

  function normalizeGroup(g, gi) {
    var o = g || {};
    var items = (Array.isArray(o.items) ? o.items : []).map(function (it, ii) {
      return normalizeItem(it, gi, ii);
    });
    return {
      id: o.id || 'group-' + gi,
      name: String(o.name || '그룹'),
      items: items
    };
  }

  function normalizeTx(t, i) {
    var o = t || {};
    var type = o.type === 'income' ? 'income' : (o.type === 'transfer' ? 'transfer' : 'expense');
    var tx = {
      id: o.id || 'tx-' + i,
      date: String(o.date || '').slice(0, 10),
      type: type,
      category: o.category || (type === 'income' ? '기타수입' : (type === 'transfer' ? TRANSFER_CATEGORY : '기타')),
      memo: String(o.memo || ''),
      amount: type === 'expense' ? round(o.amount) : Math.abs(num(o.amount)),
      method: o.method || '',
      source: o.source || 'manual'
    };
    /* 이체 내역은 보내는 계좌(from)와 받는 계좌(to)를 남깁니다. 다른 구분에는 남기지 않습니다. */
    if (type === 'transfer') {
      tx.from = String(o.from || '');
      tx.to = String(o.to || '');
      /* 저축성 이체 (v1.7.5) — 사용자가 직접 체크한 이체만 ‘저축·도약계좌’ 합계에 들어갑니다.
         받는 통장 이름(적금·저축·도약·청약)으로는 절대 자동으로 켜지 않습니다.
         체크하지 않은 이체는 이 칸을 만들지 않아(없음 = 포함 안 함) 예전 기록·클라우드 비교가 그대로입니다. */
      if (o.includeInSavings) tx.includeInSavings = true;
    }
    /* 수입 내역은 입금 통장(to)을 남깁니다 — 이체의 받는 계좌와 같은 칸을 씁니다.
       통장을 고르지 않은 수입은 칸을 만들지 않아 예전 저장 파일과도 그대로 맞습니다. */
    if (type === 'income' && String(o.to || '')) {
      tx.to = String(o.to);
    }
    /* 환급(마이너스 지출) 추가 항목 (v1.9.0) — 있는 값만 저장해 예전 파일과 모양이 같게 둡니다.
       · refundAccountId : 환급금이 실제로 들어오는 통장(입금 계좌)
       · attrYm          : 귀속월 — 통계·생활비 예산은 이 달에 반영(잔액은 실제 입금일 기준)
       · applyToBudget    : false 이면 생활비 예산 한도에는 반영하지 않고 카테고리 통계에만 반영
       · oneTime         : 일회성 지출 — 평균 계산에서 제외
       · excludeFromBudget: 예산 제외 — 생활비 예산에서 빼기 */
    if (type === 'expense') {
      if (String(o.refundAccountId || '')) tx.refundAccountId = String(o.refundAccountId);
      if (isYM(o.attrYm)) tx.attrYm = o.attrYm;
      if (o.applyToBudget === false) tx.applyToBudget = false;
      if (o.oneTime) tx.oneTime = true;
      if (o.excludeFromBudget) tx.excludeFromBudget = true;
      if (String(o.autoTransferId || '')) tx.autoTransferId = String(o.autoTransferId);
      /* v1.9.3 — 영수증으로 저장한 줄의 세부 품목(이름·단가·수량·금액)과 상호명.
         없던 기록에는 이 칸을 만들지 않아 저장 파일·클라우드 비교가 그대로입니다. */
      if (Array.isArray(o.receiptItems) && o.receiptItems.length) {
        var rlines = o.receiptItems.map(normalizeReceiptItem).filter(function (x) { return x.amount > 0; });
        if (rlines.length) tx.receiptItems = rlines;
      }
      if (String(o.store || '').trim()) tx.store = String(o.store).trim();
    }
    /* 할부로 나눠 담은 내역이면 회차 정보를 남깁니다(저장·동기화 뒤에도 유지).
       일반 내역에는 이 칸을 만들지 않아 저장 파일이 불필요하게 커지지 않습니다. */
    if (o.inst && num(o.inst.of) > 1) {
      tx.inst = {
        id: String(o.inst.id || ''),
        n: Math.min(Math.max(num(o.inst.n) || 1, 1), num(o.inst.of)),
        of: num(o.inst.of),
        total: Math.abs(num(o.inst.total)) || Math.abs(num(o.amount))
      };
    }
    return tx;
  }

  /* 계좌 구분 — 통장(bank) / 카드(card). 구분이 없던 예전 기록은 통장으로 봅니다. */
  function normalizeAccountKind(kind) {
    return kind === 'card' ? 'card' : 'bank';
  }

  /* 청구할인·보정 (v1.7.0) — 카드 계좌에 달아 두고, 그 달(ym) 결제 예정액에서 뺍니다.
     금액은‘차감’이라 음수로 보관합니다(5,000을 넣어도 -5,000). */
  function normalizeAdjustments(raw) {
    return (Array.isArray(raw) ? raw : []).map(function (a, i) {
      var o = a || {};
      var amt = num(o.amount);
      if (amt > 0) amt = -amt;
      return {
        id: String(o.id || ('adj-' + (i + 1))),
        ym: isYM(o.ym) ? o.ym : '',
        amount: amt,
        memo: String(o.memo || '')
      };
    }).filter(function (a) { return !!a.ym && a.amount !== 0; });
  }

  /* 선결제 (v1.7.0) — 통장에서 카드로 미리 넣은 돈. 일반 이체(type:'transfer')와 달리
     카드 계좌에 붙여 두어, 그 통장 잔액에서 -되고 그 달 카드 결제 예정액에서도 -됩니다. */
  function normalizePrepayments(raw) {
    return (Array.isArray(raw) ? raw : []).map(function (p, i) {
      var o = p || {};
      return {
        id: String(o.id || ('prep-' + (i + 1))),
        date: String(o.date || '').slice(0, 10),
        bankId: String(o.bankId || ''),
        amount: Math.abs(num(o.amount)),
        memo: String(o.memo || '')
      };
    }).filter(function (p) { return !!p.date && p.amount > 0; });
  }

  /* 그 달(ym)에 이 카드에 넣은 청구할인·보정 차감 합계 (양수) */
  function cardAdjustTotal(acc, ym) {
    var key = String(ym || '');
    return (acc && Array.isArray(acc.adjustments) ? acc.adjustments : []).reduce(function (s, a) {
      if (!a || a.ym !== key) return s;
      return s + Math.abs(num(a.amount));
    }, 0);
  }

  /* 그 달(ym)에 이 카드로 넣은 선결제 합계 (양수) */
  function cardPrepayTotal(acc, ym) {
    var key = String(ym || '');
    return (acc && Array.isArray(acc.prepayments) ? acc.prepayments : []).reduce(function (s, p) {
      if (!p || String(p.date || '').slice(0, 7) !== key) return s;
      return s + Math.abs(num(p.amount));
    }, 0);
  }

  /* 한 통장에서 카드로 나간 선결제 — 잔액·입출금 목록에 반영합니다. 날짜순. */
  function bankPrepayments(accounts, bankId) {
    var id = String(bankId || '');
    var out = [];
    if (!id) return out;
    (Array.isArray(accounts) ? accounts : []).forEach(function (a) {
      if (!a || a.kind !== 'card') return;
      (Array.isArray(a.prepayments) ? a.prepayments : []).forEach(function (p) {
        if (!p || String(p.bankId || '') !== id) return;
        out.push({
          id: p.id, date: String(p.date || '').slice(0, 10), amount: Math.abs(num(p.amount)),
          memo: p.memo || '', cardId: a.id, cardName: a.name || ''
        });
      });
    });
    out.sort(function (x, y) { return String(x.date).localeCompare(String(y.date)); });
    return out;
  }

  /* 선결제로 통장 잔액에서 빠진 합계 (양수) */
  function prepayNet(accounts, bankId) {
    return bankPrepayments(accounts, bankId).reduce(function (s, p) { return s + p.amount; }, 0);
  }

  /* 한 카드의 그 달 청구서 — 전월 사용액(일반+고정지출)에서 선결제·청구할인을 뺀 최종 출금 예정액.
     opts: { months, ym, cardBillingDays } */
  function cardBill(acc, opts) {
    var o = opts || {};
    var months = (o.months && typeof o.months === 'object') ? o.months : {};
    var ym = isYM(o.ym) ? o.ym : '';
    var prevKey = ym ? prevYM(ym) : '';
    var prev = (prevKey && months[prevKey]) || { txs: [], fixedGroups: [] };
    var usage = cardUsageDetail(prev, acc && acc.name, o.cardBillingDays);
    var prepay = cardPrepayTotal(acc, ym);
    var adjust = cardAdjustTotal(acc, ym);
    var raw = usage.total - prepay - adjust;
    return {
      ym: ym,
      prevYm: prevKey,
      usage: usage,
      prepay: prepay,
      adjust: adjust,
      raw: raw,
      due: Math.max(0, raw)
    };
  }

  function accountKindLabel(kind) {
    return ACCOUNT_KIND_LABEL[normalizeAccountKind(kind)];
  }

  /* 계좌 순서 바꾸기 (v1.7.0) — 같은 구분(통장끼리 · 카드끼리) 안에서만 한 칸씩 옵깁니다.
     화면(통장·카드 탭)과 결제수단 목록이 이 순서를 그대로 따릅니다. */
  function moveAccount(accounts, id, delta) {
    var list = (Array.isArray(accounts) ? accounts : []).slice();
    var at = -1;
    list.forEach(function (a, i) { if (at < 0 && a && a.id === id) at = i; });
    if (at < 0) return { ok: false, accounts: list };
    var kind = normalizeAccountKind(list[at].kind);
    var dir = delta < 0 ? -1 : 1;
    var to = at + dir;
    while (to >= 0 && to < list.length && normalizeAccountKind(list[to] && list[to].kind) !== kind) to += dir;
    if (to < 0 || to >= list.length) return { ok: false, accounts: list };
    var tmp = list[at];
    list[at] = list[to];
    list[to] = tmp;
    return { ok: true, accounts: list, from: at, to: to };
  }

  /* 계좌를 드래그한 자리로 옮기기 (v1.7.2) — 같은 구분(통장끼리·카드끼리) 안에서만 옮깁니다.
     toIndex는 ‘옮길 계좌를 뺀 같은 구분 목록’에서 놓은 자리(0 ~ 마지막)입니다.
     통장과 카드가 한 배열에 섞여 있어도 서로의 자리를 빼앗지 않습니다. */
  function moveAccountTo(accounts, id, toIndex) {
    var list = (Array.isArray(accounts) ? accounts : []).slice();
    var at = -1;
    list.forEach(function (a, i) { if (at < 0 && a && a.id === id) at = i; });
    if (at < 0) return { ok: false, accounts: list };
    var kind = normalizeAccountKind(list[at].kind);
    var same = [];
    list.forEach(function (a, i) { if (normalizeAccountKind(a && a.kind) === kind) same.push(i); });
    var from = same.indexOf(at);
    var to = Math.round(num(toIndex));
    if (!isFinite(to) || to < 0) to = 0;
    if (to > same.length - 1) to = same.length - 1;
    if (to === from) return { ok: true, accounts: list, from: from, to: to, moved: false };
    var dragged = list.splice(at, 1)[0];
    var rest = [];
    list.forEach(function (a) { if (normalizeAccountKind(a && a.kind) === kind) rest.push(a); });
    var insertAt;
    if (rest.length === 0) {
      insertAt = 0;
    } else if (to >= rest.length) {
      insertAt = list.indexOf(rest[rest.length - 1]) + 1;   /* 같은 구분의 맨 끝 */
    } else {
      insertAt = list.indexOf(rest[to]);
    }
    list.splice(insertAt, 0, dragged);
    return { ok: true, accounts: list, from: from, to: to, moved: true };
  }

  /* ---------------------------------------------------------------- 매달 반복 이체 (v1.7.1) */
  /* 규칙(state.recurringTransfers) — 매달 같은 날 같은 통장 사이로 옮기는 이체의 ‘틀’입니다.
     { id, from, to, amount, memo, day(1~31 또는 'last'), startYm, active, createdAt }
     이번 달 인스턴스(month.transferPlans) — 달마다 하나씩 생기는 ‘이번 달 예정/완료/건너뜀’입니다.
     { id, ruleId, from, to, date, amount, memo, status, txId, edited }
     예정(pending)·건너뜀(skipped)은 통장 잔액에 반영하지 않고, 완료(done)만 실제 이체 내역(tx)을
     만들어 잔액·최근 입출금에 반영합니다. 그래서 잔액 계산은 예전 그대로입니다. */
  var TRANSFER_PLAN_STATUS = ['pending', 'done', 'skipped'];
  var TRANSFER_PLAN_LABEL = { pending: '이체 예정', done: '이체 완료', skipped: '건너뜀' };

  function normalizeTransferPlanStatus(v) {
    return TRANSFER_PLAN_STATUS.indexOf(v) >= 0 ? v : 'pending';
  }

  function transferPlanLabel(status) { return TRANSFER_PLAN_LABEL[normalizeTransferPlanStatus(status)]; }

  /* 규칙 다듬기 — 통장 두 개가 다르고 금액·시작 달이 있어야 쓸 수 있는 규칙입니다. */
  function normalizeRecurringTransfers(raw) {
    var seen = [];
    return (Array.isArray(raw) ? raw : []).map(function (r, i) {
      var o = r || {};
      var from = String(o.from || '');
      var to = String(o.to || '');
      var rule = {
        id: String(o.id || ('rec-' + (i + 1))),
        from: from,
        to: to,
        amount: Math.abs(num(o.amount)),
        memo: String(o.memo || ''),
        day: normalizeFixedDay(o.day),
        startYm: isYM(o.startYm) ? o.startYm : '',
        active: o.active === false ? false : true,
        /* 매달 반복 이체로 만든 이체도 ‘저축·도약계좌 합계에 포함’을 그대로 이어받습니다(v1.7.5) */
        includeInSavings: !!o.includeInSavings,
        createdAt: num(o.createdAt)
      };
      if (!rule.from || !rule.to || rule.from === rule.to) return null;
      if (!rule.amount || !rule.startYm) return null;
      if (seen.indexOf(rule.id) >= 0) return null;
      seen.push(rule.id);
      return rule;
    }).filter(function (r) { return !!r; });
  }

  /* 달별 인스턴스 다듬기 — 날짜·금액이 없는 줄은 버립니다. */
  function normalizeTransferPlans(raw) {
    return (Array.isArray(raw) ? raw : []).map(function (p, i) {
      var o = p || {};
      var status = normalizeTransferPlanStatus(o.status);
      var plan = {
        id: String(o.id || ('plan-' + (i + 1))),
        ruleId: String(o.ruleId || ''),
        from: String(o.from || ''),
        to: String(o.to || ''),
        date: String(o.date || '').slice(0, 10),
        amount: Math.abs(num(o.amount)),
        memo: String(o.memo || ''),
        status: status,
        txId: status === 'done' ? String(o.txId || '') : '',
        includeInSavings: !!o.includeInSavings,
        edited: !!o.edited
      };
      /* 카드 생활비 자동 이체 (v1.9.0) — 있는 값만 남겨 예전 저장 파일과 모양을 유지합니다.
         자동으로 만든 예정 이체는 auto:true, 지출 내역과는 linkedTxId 로 연결됩니다. */
      if (o.auto) plan.auto = true;
      if (String(o.linkedTxId || '')) plan.linkedTxId = String(o.linkedTxId);
      return plan;
    }).filter(function (p) { return !!p.date && p.amount > 0; });
  }

  /* 규칙 → 그 달의 인스턴스. id를 ‘규칙 + 달’로 정해 두어 PC·폰이 같은 달을 열어도 같은 줄이 됩니다. */
  function transferPlanId(ruleId, ym) { return 'plan-' + String(ruleId || '') + '-' + String(ym || ''); }

  /* 그 규칙이 그 달에 해당하는지 — 시작한 달부터, 해제(active:false)하면 그 뒤로는 없음 */
  function recurringRuleApplies(rule, ym) {
    if (!rule || rule.active === false) return false;
    if (!isYM(rule.startYm) || !isYM(ym)) return false;
    return rule.startYm <= ym;
  }

  /* 그 달에 실제로 며칠에 이체하는지 — 말일이면 그 달 마지막 날(2월 28/29일 등) */
  function recurringTransferDate(rule, ym) {
    var d = fixedDayOfMonth(rule && rule.day, ym) || 1;
    return String(ym) + '-' + pad2(d);
  }

  /* ‘매월 25일’ / ‘매월 말일’ — 실제 날짜(date)를 주면 그 날짜의 일로 보여 줍니다. */
  function recurringDayLabel(dayOrDate) {
    var v = String(dayOrDate == null ? '' : dayOrDate);
    if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return '매월 ' + Number(v.slice(8, 10)) + '일';
    return fixedDayLabel(dayOrDate);
  }

  function transferPlanFromRule(rule, ym) {
    return {
      id: transferPlanId(rule.id, ym),
      ruleId: String(rule.id || ''),
      from: String(rule.from || ''),
      to: String(rule.to || ''),
      date: recurringTransferDate(rule, ym),
      amount: Math.abs(num(rule.amount)),
      memo: String(rule.memo || ''),
      status: 'pending',
      txId: '',
      includeInSavings: !!rule.includeInSavings,
      edited: false
    };
  }

  /* 그 달에 규칙별 예정 이체가 없으면 만들어 둡니다(이미 있으면 건드리지 않음). 만든 개수를 돌려줍니다. */
  function ensureTransferPlans(month, rules, ym) {
    var m = (month && typeof month === 'object') ? month : null;
    if (!m) return 0;
    if (!Array.isArray(m.transferPlans)) m.transferPlans = [];
    var key = isYM(ym) ? ym : (isYM(m.ym) ? m.ym : '');
    if (!key) return 0;
    var added = 0;
    (Array.isArray(rules) ? rules : []).forEach(function (r) {
      if (!recurringRuleApplies(r, key)) return;
      var pid = transferPlanId(r.id, key);
      var exists = m.transferPlans.some(function (p) {
        return p && (p.id === pid || (p.ruleId && p.ruleId === r.id));
      });
      if (exists) return;
      m.transferPlans.push(transferPlanFromRule(r, key));
      added += 1;
    });
    return added;
  }

  /* 이미 열려 있는 달들에도 예정 이체를 채웁니다 — 규칙을 새로 만들었거나 클라우드에서 받았을 때. */
  function backfillTransferPlans(months, rules, fromYm) {
    var map = (months && typeof months === 'object') ? months : {};
    var start = isYM(fromYm) ? fromYm : '';
    var added = 0;
    Object.keys(map).forEach(function (k) {
      if (!isYM(k)) return;
      if (start && k < start) return;
      added += ensureTransferPlans(map[k], rules, k);
    });
    return added;
  }

  /* 규칙 해제 — 규칙을 멈추고, 그 달부터 아직 완료하지 않은 예정·건너뜀 줄을 지웁니다.
     이미 완료한 이체(지난 기록)는 그대로 둡니다. 지운 개수를 돌려줍니다. */
  function removeRecurringRule(months, ruleId, fromYm) {
    var map = (months && typeof months === 'object') ? months : {};
    var id = String(ruleId || '');
    var start = isYM(fromYm) ? fromYm : '';
    var removed = 0;
    Object.keys(map).forEach(function (k) {
      var m = map[k];
      if (!m || !Array.isArray(m.transferPlans)) return;
      if (start && k < start) return;
      m.transferPlans = m.transferPlans.filter(function (p) {
        if (!p || String(p.ruleId || '') !== id) return true;
        if (p.status === 'done') return true;
        removed += 1;
        return false;
      });
    });
    return removed;
  }

  /* ☑ 이체 완료 — 그 달에 실제 이체 내역(tx)을 만들어 두 통장 잔액에 반영합니다.
     예정·건너뜀은 이 내역을 만들지 않아 잔액이 그대로입니다. */
  function completeTransferPlan(month, plan) {
    var m = month;
    var p = plan;
    if (!m || !p) return null;
    if (p.status === 'done' && p.txId) return null;
    if (!p.from || !p.to || p.from === p.to) return null;
    if (!Array.isArray(m.txs)) m.txs = [];
    var tx = {
      id: uid('tx'), date: p.date, type: 'transfer', category: TRANSFER_CATEGORY,
      memo: String(p.memo || ''), amount: Math.abs(num(p.amount)), method: '',
      from: p.from, to: p.to, source: 'recurring'
    };
    /* 이 줄이 자동 생성된 카드 생활비 예정 이체면 만들어지는 이체 내역에도 표시를 달아 둡니다 */
    if (p.auto) tx.source = 'card-auto';
    /* 이 줄이 저축성 이체면 만들어지는 이체 내역도 같은 표시를 달고 나옵니다(v1.7.5) */
    if (p.includeInSavings) tx.includeInSavings = true;
    m.txs.push(tx);
    p.status = 'done';
    p.txId = tx.id;
    return tx;
  }

  /* ☐ 이체 완료 풀기 — 만들어 둔 이체 내역을 지워 두 통장 잔액을 원래대로 돌립니다. */
  function reopenTransferPlan(months, plan) {
    var p = plan;
    if (!p) return false;
    var removed = false;
    if (p.txId) {
      var id = p.txId;
      Object.keys(months || {}).forEach(function (k) {
        var mm = months[k];
        if (!mm || !Array.isArray(mm.txs)) return;
        var before = mm.txs.length;
        mm.txs = mm.txs.filter(function (t) { return !t || t.id !== id; });
        if (mm.txs.length !== before) removed = true;
      });
    }
    p.status = 'pending';
    p.txId = '';
    return removed;
  }

  /* 한 달의 예정·완료·건너뜀 줄을 날짜순으로 — 화면·합계가 같은 순서를 씁니다. */
  function transferPlansOf(month, ym) {
    var m = month || {};
    var key = isYM(ym) ? ym : '';
    return normalizeTransferPlans(m.transferPlans).filter(function (p) {
      return !key || p.date.slice(0, 7) === key;
    }).sort(function (x, y) {
      var d = String(x.date).localeCompare(String(y.date));
      if (d !== 0) return d;
      return String(x.id).localeCompare(String(y.id));
    });
  }

  function normalizeAssets(a) {
    var o = a || {};
    return {
      deposit: num(o.deposit),
      savings: num(o.savings),
      invest: num(o.invest),
      debt: num(o.debt)
    };
  }

  function normalizeMonth(key, m) {
    var o = m || {};
    var ym = isYM(o.ym) ? o.ym : (isYM(key) ? key : ymKey(parseYM(key).year, parseYM(key).month));
    return {
      ym: ym,
      salary: num(o.salary),
      fixedGroups: (Array.isArray(o.fixedGroups) ? o.fixedGroups : []).map(normalizeGroup),
      txs: (Array.isArray(o.txs) ? o.txs : []).map(normalizeTx),
      assets: normalizeAssets(o.assets),
      /* 매달 반복 이체의 그 달 줄(예정·완료·건너뜀). 없던 달은 빈 목록입니다. */
      transferPlans: normalizeTransferPlans(o.transferPlans)
    };
  }

  function normalizeState(raw) {
    var s = (raw && typeof raw === 'object') ? raw : {};
    var out = {
      version: VERSION,
      theme: THEMES.indexOf(s.theme) >= 0 ? s.theme : 'mint',
      settings: Object.assign(defaultSettings(), s.settings || {}),
      months: {},
      accounts: [],
      recurringTransfers: []
    };
    out.settings.cloud = normalizeCloudSettings(s.settings && s.settings.cloud);
    out.settings.cardBillingDays = normalizeCardBillingDays(out.settings.cardBillingDays);
    /* 카테고리 목록 — 배열이 있으면 그대로 쓰고(지운 카테고리를 다시 넣지 않음),
       없던 예전 기록만 기본 목록으로 채웁니다. */
    out.settings.expenseCategories = normalizeCategoryList(out.settings.expenseCategories, EXPENSE_CATEGORIES, DEFAULT_EXPENSE_CATEGORY);
    out.settings.incomeCategories = normalizeCategoryList(out.settings.incomeCategories, INCOME_CATEGORIES, DEFAULT_INCOME_CATEGORY);
    /* v1.9.0 — 새 기본 카테고리 ‘대출이자’를 기존 목록에도 한 번만 넣어 줍니다.
       사용자가 나중에 지워도 catV19 표시가 있어 다시 넣지 않습니다. */
    if (!out.settings.catV19) {
      var expList = out.settings.expenseCategories.slice();
      if (expList.indexOf('대출이자') < 0) {
        var lastCat = expList.length ? expList[expList.length - 1] : '';
        var atLoan = expList.indexOf('보험');
        if (atLoan >= 0) expList.splice(atLoan + 1, 0, '대출이자');
        else expList.splice(Math.max(0, expList.length - 1), 0, '대출이자');
        if (expList[expList.length - 1] !== lastCat && lastCat) {
          expList.splice(expList.indexOf(lastCat), 1);
          expList.push(lastCat);
        }
        out.settings.expenseCategories = expList;
      }
      out.settings.catV19 = true;
    }
    out.settings.livingBudget = normalizeLivingBudget(s.settings && s.settings.livingBudget);
    out.settings.housingGoal = normalizeHousingGoal(s.settings && s.settings.housingGoal);
    var lk = out.settings.lock || {};
    out.settings.lock = {
      enabled: !!lk.enabled && !!lk.pinHash,
      pinHash: String(lk.pinHash || ''),
      setAt: num(lk.setAt)
    };
    /* 예전에 저장된 구형 모델(또는 빈 값)은 최신 모델로 조용히 옮깁니다 */
    out.settings.geminiModel = normalizeGeminiModel(out.settings.geminiModel);
    var months = s.months || {};
    out.months = {};
    Object.keys(months).forEach(function (k) {
      out.months[k] = normalizeMonth(k, months[k]);
    });
    /* 매달 반복 이체 규칙 — 없던 기록(v1.7.0 이전)은 빈 목록입니다. */
    out.recurringTransfers = normalizeRecurringTransfers(s.recurringTransfers);
    out.accounts = (Array.isArray(s.accounts) ? s.accounts : []).map(function (a, i) {
      var o = a || {};
      var accName = String(o.name || '통장');
      var accKind = normalizeAccountKind(o.kind);
      var openDate = String(o.openingDate || '').trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(openDate)) openDate = '';
      var acc = {
        id: o.id || 'acc-' + i,
        name: accName,
        kind: accKind,
        opening: num(o.opening),
        /* v1.9.0 — 기초잔액 기준일: 이 날짜 이전의 거래·이체는 잔액 계산에서 뺍니다. 비어 있으면 예전처럼 전부 반영 */
        openingDate: openDate,
        /* v1.9.0 — 저축 포함 여부(기본: 경조사·미용·여행·차량 적립 통장은 제외) */
        includeInSavings: (typeof o.includeInSavings === 'boolean') ? o.includeInSavings : defaultAccountIncludeInSavings(accName),
        /* v1.9.0 — 대출 계좌(원금 상환은 이체로, 이자는 지출로) */
        isLoan: !!o.isLoan,
        color: o.color || '',
        /* 카드 — 연결 출금 통장, 청구할인·보정, 선결제 (v1.7.0).
           통장 계좌에는 이 칸을 만들지 않아 저장 파일이 불필요하게 커지지 않습니다. */
        linkedBankId: accKind === 'card' ? String(o.linkedBankId || '') : '',
        adjustments: accKind === 'card' ? normalizeAdjustments(o.adjustments) : [],
        prepayments: accKind === 'card' ? normalizePrepayments(o.prepayments) : [],
        entries: (Array.isArray(o.entries) ? o.entries : []).map(function (e, ei) {
          return {
            id: e.id || 'entry-' + i + '-' + ei,
            date: String(e.date || '').slice(0, 10),
            memo: String(e.memo || ''),
            amount: num(e.amount)
          };
        })
      };
      /* 은행 잔액 확인 값 (v1.9.0) — 있는 값만 보관 */
      if (o.bankCheckedBalance != null && isFinite(Number(o.bankCheckedBalance))) {
        acc.bankCheckedBalance = num(o.bankCheckedBalance);
        acc.bankCheckedAt = String(o.bankCheckedAt || '');
      }
      return acc;
    });
    return out;
  }

  /* ---------------------------------------------------------------- 저장 파일(JSON)
     내보낸 파일에는 비밀값(API 키)을 담지 않습니다.
       · settings.geminiKey            — 영수증 AI에 쓰는 Gemini 키 (이 브라우저에만 두는 값)
       · settings.cloud.config.apiKey  — 클라우드 동기화용 Firebase 웹 API 키
     칸을 지우지 않고 빈 문자열로 두어 예전 파일과 모양이 같게 하고,
     불러올 때(importState) 이 기기에 있던 값으로 다시 채웁니다. */
  function stripApiKeys(state) {
    var copy = JSON.parse(JSON.stringify(state && typeof state === 'object' ? state : {}));
    var st = copy.settings;
    if (!st || typeof st !== 'object') return copy;
    if ('geminiKey' in st) st.geminiKey = '';
    var cloud = st.cloud;
    if (cloud && typeof cloud === 'object' && cloud.config && typeof cloud.config === 'object'
        && 'apiKey' in cloud.config) {
      cloud.config.apiKey = '';
    }
    return copy;
  }

  /* JSON 내보내기용 상태 — 원본 state 는 건드리지 않고 키만 뺀 사본을 돌려줍니다. */
  function exportState(state) {
    return stripApiKeys(state);
  }

  /* 저장 파일 불러오기 — 파일의 비밀값 칸이 비어 있으면(키를 뺀 새 파일) 이 기기에 있던 값을 그대로 씁니다.
     예전 파일처럼 키가 들어 있으면 파일의 값을 따릅니다(그대로 복원).
     클라우드 연결 정보는 ‘이 기기의 설정’이라, 키가 빠진 파일의 projectId·appId 에
     이 기기의 apiKey 를 섞으면 연결이 깨집니다 — 그때는 이 기기의 연결 정보를 통째로 그대로 둡니다. */
  function importState(raw, current) {
    var incoming = JSON.parse(JSON.stringify(raw && typeof raw === 'object' ? raw : {}));
    var cur = (current && current.settings && typeof current.settings === 'object') ? current.settings : {};
    if (!incoming.settings || typeof incoming.settings !== 'object') incoming.settings = {};
    if (!incoming.settings.geminiKey && cur.geminiKey) incoming.settings.geminiKey = String(cur.geminiKey);
    var fileCloud = incoming.settings.cloud;
    var fileCfg = fileCloud && typeof fileCloud === 'object' ? fileCloud.config : null;
    if (!(fileCfg && typeof fileCfg === 'object' && fileCfg.apiKey) && cur.cloud) {
      incoming.settings.cloud = JSON.parse(JSON.stringify(cur.cloud));
    }
    return normalizeState(incoming);
  }

  function emptyMonth(key, salary) {
    return normalizeMonth(key, { ym: key, salary: salary || 0 });
  }

  /* ---------------------------------------------------------------- 고정지출 */
  function fixedTotals(month) {
    var m = month || {};
    var groups = (m.fixedGroups || []).map(function (g) {
      var items = (g.items || []).map(function (it) {
        var expected = num(it.expected);
        var actual = num(it.actual);
        return {
          id: it.id,
          name: it.name,
          expected: expected,
          actual: actual,
          category: it.category || FIXED_CATEGORY,
          kind: it.kind === 'saving' ? 'saving' : 'fixed',
          day: normalizeFixedDay(it.day),
          /* 결제 수단별 보기에서 묶는 기준 — 계좌 이름 그대로이거나 직접 입력한 문자열 */
          method: String(it.method == null ? '' : it.method).trim(),
          /* 예상이 0(미정)이면 초과 판정하지 않음 */
          over: expected > 0 && actual > expected,
          diff: expected - actual
        };
      });
      var expectedSum = items.reduce(function (s, i) { return s + i.expected; }, 0);
      var actualSum = items.reduce(function (s, i) { return s + i.actual; }, 0);
      return {
        id: g.id,
        name: g.name,
        items: items,
        expected: expectedSum,
        actual: actualSum,
        diff: expectedSum - actualSum,
        over: expectedSum > 0 && actualSum > expectedSum,
        count: items.length,
        overCount: items.filter(function (i) { return i.over; }).length
      };
    });

    var expected = groups.reduce(function (s, g) { return s + g.expected; }, 0);
    var actual = groups.reduce(function (s, g) { return s + g.actual; }, 0);
    var salary = num(m.salary);
    return {
      groups: groups,
      expected: expected,
      actual: actual,
      diff: expected - actual,
      over: expected > 0 && actual > expected,
      salary: salary,
      ratio: salary > 0 ? (actual / salary) * 100 : 0,
      remaining: salary - actual,
      overCount: groups.reduce(function (s, g) { return s + g.overCount; }, 0),
      itemCount: groups.reduce(function (s, g) { return s + g.count; }, 0)
    };
  }

  function savingTotal(month) {
    var m = month || {};
    var sum = 0;
    (m.fixedGroups || []).forEach(function (g) {
      (g.items || []).forEach(function (it) {
        if (it.kind === 'saving' || it.category === '저축') sum += num(it.actual);
      });
    });
    (m.txs || []).forEach(function (t) {
      if (t.type === 'expense' && t.category === '저축') { sum += num(t.amount); return; }
      /* 이체는 원래 저축이 아닙니다. 다만 사용자가 ‘저축·도약계좌 합계에 포함’을 직접 체크한
         저축성 이체(v1.7.5)만 여기에 더합니다 — 지출 합계(totalExpense)에는 들어가지 않습니다. */
      if (t.type === 'transfer' && t.includeInSavings) sum += num(t.amount);
    });
    return sum;
  }

  /* 저축성 이체(v1.7.5) — 체크된 이체만 모은 금액. KPI 카드의 작은 안내와 화면 확인에 씁니다. */
  function savingsTransferTotal(month) {
    var m = month || {};
    return (m.txs || []).reduce(function (s, t) {
      return s + ((t && t.type === 'transfer' && t.includeInSavings) ? num(t.amount) : 0);
    }, 0);
  }

  /* ---------------------------------------------------------------- 월 요약 */
  /* months 를 주면 귀속월(attrYm)을 반영한 내역으로 집계합니다(통계는 귀속월, 잔액은 실제 날짜). */
  function monthSummary(month, months) {
    var m = effectiveMonth(month, months);
    var txs = m.txs || [];
    var totalIncome = txs.reduce(function (s, t) {
      return s + (t.type === 'income' ? num(t.amount) : 0);
    }, 0);
    var variableExpense = txs.reduce(function (s, t) {
      return s + (t.type === 'expense' ? num(t.amount) : 0);
    }, 0);
    /* 이체는 지출도 수입도 아니라 합계에서 빼고 따로 셉니다 */
    var transfer = txs.reduce(function (s, t) {
      return s + (t.type === 'transfer' ? num(t.amount) : 0);
    }, 0);
    var fixed = fixedTotals(m);
    var salary = num(m.salary) || totalIncome;
    var totalExpense = fixed.actual + variableExpense;
    var income = totalIncome || salary;
    return {
      ym: m.ym,
      salary: salary,
      totalIncome: income,
      savedIncome: totalIncome,
      fixedExpected: fixed.expected,
      fixedActual: fixed.actual,
      variableExpense: variableExpense,
      totalExpense: totalExpense,
      transferTotal: transfer,
      saving: savingTotal(m),
      savingTransfer: savingsTransferTotal(m),
      fixedRatio: salary > 0 ? (fixed.actual / salary) * 100 : 0,
      remaining: salary - fixed.actual,
      net: income - totalExpense,
      assets: normalizeAssets(m.assets),
      netWorth: netWorth(m.assets)
    };
  }

  function categoryBreakdown(month, months) {
    var m = effectiveMonth(month, months);
    var map = {};
    function add(cat, amt) {
      if (!amt) return;
      map[cat] = (map[cat] || 0) + amt;
    }
    var fixed = fixedTotals(m);
    fixed.groups.forEach(function (g) {
      g.items.forEach(function (it) {
        if (!it.actual) return;
        add(it.kind === 'saving' || it.category === '저축' ? '저축' : FIXED_CATEGORY, it.actual);
      });
    });
    (m.txs || []).forEach(function (t) {
      /* 수입·이체는 지출 분류에 넣지 않습니다 */
      if (t.type !== 'expense') return;
      add(t.category || '기타', num(t.amount));
    });
    var total = Object.keys(map).reduce(function (s, k) { return s + map[k]; }, 0);
    return Object.keys(map).map(function (k) {
      return { category: k, amount: map[k], pct: total > 0 ? (map[k] / total) * 100 : 0 };
    }).sort(function (a, b) { return b.amount - a.amount; });
  }

  /* ---------------------------------------------------------------- 생활비 일일 예산 (v1.8.0) */
  var KR_FIXED_HOLIDAYS = {
    '01-01': '신정', '03-01': '삼일절', '05-05': '어린이날', '06-06': '현충일',
    '08-15': '광복절', '10-03': '개천절', '10-09': '한글날', '12-25': '성탄절'
  };
  var KR_LUNAR_HOLIDAYS = {
    '2025-01-28': '설날', '2025-01-29': '설날', '2025-01-30': '설날', '2025-03-03': '대체공휴일',
    '2025-05-05': '부처님오신날', '2025-05-06': '대체공휴일', '2025-10-05': '추석',
    '2025-10-06': '추석', '2025-10-07': '추석', '2025-10-08': '대체공휴일',
    '2026-02-16': '설날', '2026-02-17': '설날', '2026-02-18': '설날', '2026-03-02': '대체공휴일',
    '2026-05-24': '부처님오신날', '2026-05-25': '대체공휴일', '2026-08-17': '대체공휴일',
    '2026-09-24': '추석', '2026-09-25': '추석', '2026-09-26': '추석', '2026-10-05': '대체공휴일',
    '2027-02-06': '설날', '2027-02-07': '설날', '2027-02-08': '설날', '2027-02-09': '대체공휴일',
    '2027-05-13': '부처님오신날', '2027-09-14': '추석', '2027-09-15': '추석', '2027-09-16': '추석'
  };

  function isKoreanHoliday(date) {
    var ds = String(date || '').slice(0, 10);
    if (!ds) return false;
    return !!(KR_FIXED_HOLIDAYS[ds.slice(5)] || KR_LUNAR_HOLIDAYS[ds]);
  }

  function isWeightedDay(date, cfg) {
    var ds = String(date || '').slice(0, 10);
    if (!ds) return false;
    var p = ds.split('-');
    var dt = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
    var wd = dt.getDay();
    if (wd === 0 || wd === 6) return true;
    return (cfg && cfg.useHolidays !== false) && isKoreanHoliday(ds);
  }

  function findLivingBank(accounts, cfg) {
    var list = Array.isArray(accounts) ? accounts : [];
    var banks = list.filter(function (a) { return a && a.kind !== 'card'; });
    if (cfg && cfg.bankAccountId) {
      for (var i = 0; i < banks.length; i++) {
        if (banks[i].id === cfg.bankAccountId) return banks[i];
      }
    }
    for (var j = 0; j < banks.length; j++) {
      if (/생활비/.test(String(banks[j].name || ''))) return banks[j];
    }
    return null;
  }

  /* ---------------------------------------------------------------- 귀속월·환급·예산 반영 (v1.9.0) */
  /* 내역이 통계에서 어느 달에 잡히는지 — attrYm(귀속월)이 있으면 그 달, 없으면 실제 날짜의 달 */
  function txEffectiveYm(t) {
    if (!t || typeof t !== 'object') return '';
    if (isYM(t.attrYm)) return t.attrYm;
    return String(t.date || '').slice(0, 7);
  }

  /* 통계용 달 — 모든 달의 내역 중 귀속월이 이 달인 것을 모으고, 이 달에 담겼지만 귀속월이 다른 달인 것은 뺍니다.
     months 를 주지 않으면 넘긴 달 그대로 돌려줍니다(예전 테스트·단일 달 계산 호환). */
  function effectiveMonth(month, months) {
    var m = (month && typeof month === 'object') ? month : {};
    var map = (months && typeof months === 'object') ? months : null;
    if (!map) return m;
    var ym = isYM(m.ym) ? m.ym : '';
    if (!ym) return m;
    var seen = {}, list = [];
    function push(t) {
      if (!t) return;
      var k = t.id ? String(t.id) : ('#' + list.length);
      if (seen[k]) return;
      seen[k] = true;
      list.push(t);
    }
    Object.keys(map).forEach(function (k) {
      var mm = map[k];
      if (!mm) return;
      (mm.txs || []).forEach(function (t) { if (t && txEffectiveYm(t) === ym) push(t); });
    });
    (m.txs || []).forEach(function (t) { if (t && txEffectiveYm(t) === ym) push(t); });
    return Object.assign({}, m, { txs: list });
  }

  /* 생활비 일일 예산·한도 계산에 넣을 지출인지 — ‘예산 제외’ 또는 ‘생활비 예산에 반영 안 함’은 뺍니다. */
  function appliesToLivingBudget(t) {
    if (!t || t.type !== 'expense') return false;
    if (t.excludeFromBudget === true) return false;
    if (t.applyToBudget === false) return false;
    return true;
  }

  /* 생활비 통계.
     · byCategory       : 예산에 반영되는 카테고리별 월 순지출(지출 − 환급, 음수 가능)
     · clampedByCategory: 한도 계산용 — 카테고리별 순지출이 0원 미만이면 0원으로 본 값(다른 카테고리와 상쇄하지 않음)
     · byCategoryAll    : 예산 제외·반영 안 함까지 포함한 카테고리 통계(순부담)
     · spentTotal       : 한도 계산용 월 생활비 순지출 = Σ clampedByCategory
     · spentBeforeToday : 어제까지의 순지출(같은 방식으로 카테고리별 0원 바닥)
     · spentToday       : 오늘 쓴 생활비(카테고리별 0원 바닥)
     oneTime(일회성) 지출은 평균 계산에서 뺍니다. */
  function livingExpenseStats(month, cfg, today, months) {
    var m = effectiveMonth(month, months);
    var c = normalizeLivingBudget(cfg);
    var catSet = {};
    c.categories.forEach(function (k) { catSet[k] = true; });
    var td = today || todayStr();
    var byCategory = {}, byCategoryAll = {}, beforeCat = {}, todayCat = {}, afterTodayCat = {};
    c.categories.forEach(function (k) {
      byCategory[k] = 0; byCategoryAll[k] = 0; beforeCat[k] = 0; todayCat[k] = 0; afterTodayCat[k] = 0;
    });
    var byDay = {};
    var hasRefund = false, oneTimeTotal = 0, excludedTotal = 0, rawSpentTotal = 0;
    var exclOneTimeSum = 0, dayCounts = {};

    (m.txs || []).forEach(function (t) {
      if (!t || t.type !== 'expense') return;
      var cat = t.category || '기타';
      if (!catSet[cat]) return;
      var amt = num(t.amount);
      if (amt < 0) hasRefund = true;
      byCategoryAll[cat] = (byCategoryAll[cat] || 0) + amt;
      var dStr = String(t.date || '').slice(0, 10);
      var dNum = Number(dStr.slice(8, 10));
      if (!appliesToLivingBudget(t)) {
        excludedTotal += amt;
        return;
      }
      if (t.oneTime) oneTimeTotal += amt;
      else if (amt > 0) exclOneTimeSum += amt;
      rawSpentTotal += amt;
      byCategory[cat] = (byCategory[cat] || 0) + amt;
      if (dNum >= 1) {
        byDay[dNum] = (byDay[dNum] || 0) + amt;
        dayCounts[dNum] = (dayCounts[dNum] || 0) + 1;
      }
      if (dStr) {
        if (dStr < td) beforeCat[cat] += amt;
        else if (dStr === td) todayCat[cat] += amt;
        else afterTodayCat[cat] += amt;
      }
    });

    var clampedByCategory = {};
    var spentTotal = 0, spentBeforeToday = 0, spentToday = 0, spentFromToday = 0;
    c.categories.forEach(function (k) {
      clampedByCategory[k] = Math.max(0, byCategory[k] || 0);
      spentTotal += clampedByCategory[k];
      spentBeforeToday += Math.max(0, beforeCat[k] || 0);
      spentToday += Math.max(0, todayCat[k] || 0);
      spentFromToday += Math.max(0, (todayCat[k] || 0) + (afterTodayCat[k] || 0));
    });

    /* 평균 계산 — 일회성 지출을 뺀 하루 평균 생활비(오늘이 있는 달은 오늘까지 지난 날 수로 나눔) */
    var ym = m.ym || td.slice(0, 7);
    var tdYM = td.slice(0, 7);
    var elapsed = ym === tdYM ? Number(td.slice(8, 10)) : (ym < tdYM ? daysInMonth(ym) : 0);
    var avgDailyExclOneTime = elapsed > 0 ? Math.round(exclOneTimeSum / elapsed) : 0;

    return {
      categories: c.categories,
      byCategory: byCategory,
      clampedByCategory: clampedByCategory,
      byCategoryAll: byCategoryAll,
      byDay: byDay,
      spentTotal: spentTotal,
      spentBeforeToday: spentBeforeToday,
      spentToday: spentToday,
      spentFromToday: spentFromToday,
      rawSpentTotal: rawSpentTotal,
      excludedTotal: excludedTotal,
      oneTimeTotal: oneTimeTotal,
      avgDailyExclOneTime: avgDailyExclOneTime,
      elapsedDays: elapsed,
      hasRefund: hasRefund
    };
  }

  /* 아직 카드 출금 통장으로 옮기지 않은 자동 예정 이체 합계 (카드 생활비) */
  function pendingAutoTransfers(state, bankId) {
    var st = (state && typeof state === 'object') ? state : {};
    var months = (st.months && typeof st.months === 'object') ? st.months : {};
    var id = String(bankId || '');
    var list = [];
    Object.keys(months).sort().forEach(function (k) {
      var m = months[k];
      ((m && m.transferPlans) || []).forEach(function (p) {
        if (!p || p.status !== 'pending' || !p.auto) return;
        if (id && String(p.from) !== id) return;
        list.push(Object.assign({ ym: k }, p));
      });
    });
    var total = list.reduce(function (sum, p) { return sum + num(p.amount); }, 0);
    return { list: list, total: total };
  }

  /* 한 통장에서 나가야 할 ‘예정(pending)’ 이체 전체 합계 — 반복 이체 + 자동 카드 이체.
     fromId 를 주면 그 통장이 보내는 예정만 셉니다. */
  function pendingOutTotal(months, bankId) {
    var map = (months && typeof months === 'object') ? months : {};
    var id = String(bankId || '');
    var total = 0, count = 0;
    Object.keys(map).forEach(function (k) {
      ((map[k] && map[k].transferPlans) || []).forEach(function (p) {
        if (!p || p.status !== 'pending') return;
        if (id && String(p.from) !== id) return;
        total += num(p.amount);
        count += 1;
      });
    });
    return { total: total, count: count };
  }

  function livingDailyPlan(month, state, today) {
    var st = (state && typeof state === 'object') ? state : {};
    var cfg = normalizeLivingBudget(st.settings && st.settings.livingBudget);
    var m = effectiveMonth(month, st.months);
    var ym = m.ym || todayStr().slice(0, 7);
    var td = today || todayStr();
    var tdYM = td.slice(0, 7);
    var totalDays = daysInMonth(ym);
    var mult = cfg.weekendMultiplier || 1.5;

    var stats = livingExpenseStats(m, cfg, td, st.months);
    var bank = findLivingBank(st.accounts, cfg);
    var bankBalance = bank ? accountBalance(bank, { months: st.months, accounts: st.accounts }) : null;
    var pending = pendingAutoTransfers(st, bank ? bank.id : '');
    var pendingCardOut = pending.total;
    var bankAvailable = bankBalance !== null ? (bankBalance - pendingCardOut) : null;
    var effectiveMode = (cfg.mode === 'balance' && bankAvailable !== null) ? 'balance' : 'budget';

    /* 월 예산 기준 남은 예산과 통장 잔액 기준(검산)의 차이 */
    var budgetRemaining = cfg.monthlyBudget - stats.spentTotal;
    var balanceGap = bankAvailable !== null ? (bankAvailable - budgetRemaining) : null;
    var gapThreshold = Math.max(50000, Math.round(Math.max(0, cfg.monthlyBudget) * 0.1));
    var largeGap = balanceGap !== null && Math.abs(balanceGap) >= gapThreshold;

    var dayWeights = [];
    var totalMonthWeight = 0;
    for (var d = 1; d <= totalDays; d++) {
      var ds = dateStr(ym, d);
      var w = isWeightedDay(ds, cfg) ? mult : 1;
      dayWeights[d] = { date: ds, weight: w, weighted: w > 1, holiday: isKoreanHoliday(ds) };
      totalMonthWeight += w;
    }

    var currentDay = ym === tdYM ? Number(td.slice(8, 10)) : (ym < tdYM ? totalDays + 1 : 1);
    var remainingPool = effectiveMode === 'balance' ? bankAvailable : budgetRemaining;
    var initialPool = effectiveMode === 'balance'
      ? (bankAvailable + stats.spentTotal)
      : cfg.monthlyBudget;
    /* 오늘 예산 = (월 예산 − 어제까지의 생활비 순지출) ÷ (오늘 포함 남은 가중일수)
       — 오늘 쓴 돈은 ‘오늘 예산’에서 빼지 않고 ‘오늘 남은 금액’에서만 뺍니다(이중 차감 금지). */
    var poolAtTodayStart;
    if (ym === tdYM) {
      poolAtTodayStart = effectiveMode === 'balance'
        ? (bankAvailable + stats.spentToday)
        : (cfg.monthlyBudget - stats.spentBeforeToday);
    } else {
      poolAtTodayStart = ym > tdYM ? initialPool : 0;
    }

    var remWeight = 0;
    for (var rd = Math.max(1, currentDay); rd <= totalDays; rd++) remWeight += dayWeights[rd].weight;
    /* 화면에 보여 줄 실제 남은 달력 일수(오늘 포함 말일까지). 계산에는 remWeight를 그대로 씁니다. */
    var remDays = Math.max(0, totalDays - Math.max(1, currentDay) + 1);

    var baseUnit = totalMonthWeight > 0 ? (initialPool / totalMonthWeight) : 0;
    var todayUnit = remWeight > 0 ? (poolAtTodayStart / remWeight) : 0;
    var todayInfo = (currentDay >= 1 && currentDay <= totalDays) ? dayWeights[currentDay] : { weight: 1, weighted: false };
    var todayBudget = Math.round(todayUnit * todayInfo.weight);
    var todayRemaining = todayBudget - stats.spentToday;
    var baseTodayBudget = Math.round(baseUnit * todayInfo.weight);

    /* 달력 각 날짜별 예산·실지출 계산 */
    var days = {};
    var simPool = initialPool;
    var simRemWeight = totalMonthWeight;
    for (var i = 1; i <= totalDays; i++) {
      var dw = dayWeights[i];
      var spent = stats.byDay[i] || 0;
      var dayBudget;
      if (ym === tdYM && i >= currentDay) {
        dayBudget = Math.round(todayUnit * dw.weight);
      } else if (ym > tdYM) {
        dayBudget = Math.round(baseUnit * dw.weight);
      } else {
        var u = simRemWeight > 0 ? (simPool / simRemWeight) : 0;
        dayBudget = Math.round(u * dw.weight);
        simPool -= spent;
        simRemWeight -= dw.weight;
      }
      var isPast = ym < tdYM || (ym === tdYM && i < currentDay);
      var isToday = ym === tdYM && i === currentDay;
      days[i] = {
        day: i,
        date: dw.date,
        weighted: dw.weighted,
        holiday: dw.holiday,
        budget: dayBudget,
        spent: spent,
        diff: dayBudget - spent,
        isPast: isPast,
        isToday: isToday,
        isFuture: !isPast && !isToday
      };
    }

    return {
      cfg: cfg,
      mode: effectiveMode,
      requestedMode: cfg.mode,
      bank: bank,
      bankBalance: bankBalance,
      pendingCardOut: pendingCardOut,
      pendingCardList: pending.list,
      bankAvailable: bankAvailable,
      budgetRemaining: budgetRemaining,
      balanceGap: balanceGap,
      largeGap: largeGap,
      gapThreshold: gapThreshold,
      balanceCheck: {
        bankBalance: bankBalance,
        pendingCardOut: pendingCardOut,
        bankAvailable: bankAvailable,
        budgetRemaining: budgetRemaining,
        gap: balanceGap,
        largeGap: largeGap,
        threshold: gapThreshold
      },
      initialPool: initialPool,
      remainingPool: remainingPool,
      poolAtTodayStart: poolAtTodayStart,
      stats: stats,
      totalMonthWeight: totalMonthWeight,
      remWeight: remWeight,
      remDays: remDays,
      baseWeekdayBudget: Math.round(baseUnit),
      baseWeekendBudget: Math.round(baseUnit * mult),
      weekdayBudget: Math.round(todayUnit),
      weekendBudget: Math.round(todayUnit * mult),
      todayWeighted: todayInfo.weighted,
      todayBudget: todayBudget,
      todaySpent: stats.spentToday,
      todayRemaining: todayRemaining,
      todayDeltaVsBase: todayBudget - baseTodayBudget,
      /* 오늘 남은 금액이 1일~말일 기준 기본 일일 예산(평일/주말 해당 기준액)에서 얼마나 다른지 (v1.8.2 카드 배지) */
      todayVsMonthBase: todayRemaining - baseTodayBudget,
      days: days
    };
  }

  /* ---------------------------------------------------------------- 저축 포함 계좌 (v1.9.0) */
  /* 기본값: 경조사·미용·여행·차량 적립 통장은 저축에서 빼고, 이름이 적금·저축·도약·청약·세이프박스 등인
     적립 통장만 저축으로 봅니다. 설정(계좌 수정)에서 계좌마다 직접 바꿀 수 있습니다. */
  function defaultAccountIncludeInSavings(name) {
    var n = String(name == null ? '' : name);
    if (/경조사|미용|여행|차량/.test(n)) return false;
    return /예금|적금|저축|도약|청약|세이프박스|투자|증권|연금|비상금|적립/.test(n);
  }

  function isSavingsAccount(acc) { return !!(acc && acc.includeInSavings); }

  /* 저축 포함으로 표시한 통장들의 잔액 합계 */
  function savingsAccountsTotal(accounts, opts) {
    return (Array.isArray(accounts) ? accounts : []).reduce(function (s, a) {
      if (!a || normalizeAccountKind(a.kind) === 'card') return s;
      if (!isSavingsAccount(a)) return s;
      return s + accountBalance(a, opts);
    }, 0);
  }

  /* ---------------------------------------------------------------- 카드 → 출금 통장 매핑·자동 예정 이체 (v1.9.0) */
  function cardBrandOf(method, cardBillingDays) {
    var key = '';
    if (method) key = cardNameOf(method, cardBillingDays) || normalizeCardName(method);
    if (!key) return '';
    return String(key).replace(/\s+/g, '').replace(/카드$/, '');
  }

  function knownCardBrands(cardBillingDays, cfg) {
    var set = { '신한': true, '롯데': true, '국민': true, '현대': true };
    billingCardNames(cardBillingDays).forEach(function (name) {
      var b = String(name).replace(/카드$/, '');
      if (b) set[b] = true;
    });
    var cb = (cfg && cfg.cardBanks) || {};
    Object.keys(cb).forEach(function (k) { if (k) set[String(k).replace(/카드$/, '')] = true; });
    return set;
  }

  /* 카드 결제수단(method)에 매핑된 출금 통장 id.
     ① 설정의 카드별 출금 통장 매핑 → ② 등록된 카드 계좌의 연결 출금 통장 →
     ③ 이름으로 자동 찾기(신한·롯데 → 나영이카드+애들학원비 통장, 국민·현대 → 성태 카드 통장) */
  function cardOutBankId(method, accounts, cfg, cardBillingDays) {
    var brand = cardBrandOf(method, cardBillingDays);
    if (!brand) return '';
    var list = Array.isArray(accounts) ? accounts : [];
    var banks = list.filter(function (a) { return a && normalizeAccountKind(a.kind) !== 'card'; });
    if (!banks.length) return '';
    var byId = {};
    banks.forEach(function (b) { byId[b.id] = b; });
    var c = normalizeLivingBudget(cfg);
    var map = c.cardBanks || {};
    var mapped = map[brand] || map[brand + '카드'] || '';
    if (mapped && byId[mapped]) return mapped;
    var cardNm = cardNameOf(method, cardBillingDays);
    var cardAcc = null;
    list.forEach(function (a) {
      if (cardAcc || !a || normalizeAccountKind(a.kind) !== 'card') return;
      if (normalizeCardName(a.name) === normalizeCardName(cardNm) ||
          normalizeCardName(a.name) === normalizeCardName(method)) cardAcc = a;
    });
    if (cardAcc && cardAcc.linkedBankId && byId[cardAcc.linkedBankId]) return cardAcc.linkedBankId;
    var wantName = DEFAULT_CARD_BANK_NAMES[brand];
    if (wantName) {
      var hit = null;
      var wantNorm = normalizeCardName(wantName);
      banks.forEach(function (b) { if (!hit && normalizeCardName(b.name) === wantNorm) hit = b; });
      if (!hit && (brand === '신한' || brand === '롯데')) {
        banks.forEach(function (b) { if (!hit && /나영이카드|애들학원비|학원비/.test(String(b.name || ''))) hit = b; });
      }
      if (!hit && (brand === '국민' || brand === '현대')) {
        banks.forEach(function (b) { if (!hit && /성태/.test(String(b.name || ''))) hit = b; });
      }
      if (hit) return hit.id;
    }
    return '';
  }

  /* 지출 한 건이 자동 예정 이체 대상인지 — 생활비 카테고리 + 카드 결제 + 양수 금액.
     고정지출·교육·보험·대출이자·예산 제외·예산 반영 안 함은 뺍니다. */
  function autoTransferSpec(tx, opts) {
    var o = opts || {};
    if (!tx || tx.type !== 'expense') return null;
    var cfg = normalizeLivingBudget(o.cfg);
    if (cfg.cardAutoTransfer === false) return null;
    var accounts = Array.isArray(o.accounts) ? o.accounts : [];
    if (!accounts.length) return null;
    var cat = tx.category || '기타';
    if (cfg.categories.indexOf(cat) < 0) return null;
    if (AUTO_TRANSFER_EXCLUDED_CATEGORIES.indexOf(cat) >= 0) return null;
    if (tx.excludeFromBudget === true) return null;
    if (tx.applyToBudget === false) return null;
    var amount = num(tx.amount);
    if (!(amount > 0)) return null;
    var brand = cardBrandOf(tx.method, o.billingDays);
    if (!brand) return null;
    var isCard = accounts.some(function (a) { return a && normalizeAccountKind(a.kind) === 'card' && methodMatchesAccount(tx.method, a); });
    if (!isCard && !knownCardBrands(o.billingDays, cfg)[brand]) return null;
    var livingBank = findLivingBank(accounts, cfg);
    if (!livingBank) return null;
    var toBankId = cardOutBankId(tx.method, accounts, cfg, o.billingDays);
    if (!toBankId || toBankId === livingBank.id) return null;
    return {
      from: livingBank.id,
      to: toBankId,
      amount: Math.abs(round(amount)),
      date: String(tx.date || '').slice(0, 10),
      memo: '카드값 · ' + (tx.memo || tx.category || '생활비')
    };
  }

  function findAutoPlan(months, tx) {
    var hit = null, hitYm = '';
    if (!tx || !months) return hit;
    Object.keys(months).forEach(function (k) {
      var m = months[k];
      if (!m) return;
      (m.transferPlans || []).forEach(function (p) {
        if (!p || hit) return;
        if ((tx.autoTransferId && p.id === tx.autoTransferId) || (p.linkedTxId && String(p.linkedTxId) === String(tx.id))) {
          hit = p; hitYm = k;
        }
      });
    });
    return hit ? { plan: hit, ym: hitYm } : null;
  }

  /* 카드 생활비 지출과 연결된 예정 이체를 만들거나 고치거나 지웁니다.
     - 대상을 새로 만들면 pending 예정 이체(auto:true)를 그 달(지출 날짜의 달)에 넣습니다.
     - 이미 연결된 pending 이체가 있으면 통장·금액·날짜를 맞추고, 달이 바뀌면 옮깁니다.
     - 더 이상 대상이 아니거나 지출이 지워지면 pending 이체를 지웁니다. 이미 확정(done)한 이체는 건드리지 않습니다. */
  function syncAutoTransfer(months, tx, opts) {
    if (!months || !tx) return { action: 'none' };
    var spec = autoTransferSpec(tx, opts);
    var found = findAutoPlan(months, tx);
    if (!spec) {
      if (found && found.plan.status === 'pending') {
        var fm = months[found.ym];
        if (fm && Array.isArray(fm.transferPlans)) {
          fm.transferPlans = fm.transferPlans.filter(function (p) { return p !== found.plan; });
        }
        delete tx.autoTransferId;
        return { action: 'removed', plan: found.plan };
      }
      if (!found && tx.autoTransferId) delete tx.autoTransferId;
      return { action: 'none' };
    }
    if (found) {
      var p = found.plan;
      if (p.status === 'pending') {
        var targetYm = String(spec.date || '').slice(0, 7);
        if (isYM(targetYm) && targetYm !== found.ym) {
          var oldM = months[found.ym];
          if (oldM && Array.isArray(oldM.transferPlans)) oldM.transferPlans = oldM.transferPlans.filter(function (x) { return x !== p; });
          if (!months[targetYm]) months[targetYm] = emptyMonth(targetYm, 0);
          if (!Array.isArray(months[targetYm].transferPlans)) months[targetYm].transferPlans = [];
          months[targetYm].transferPlans.push(p);
        }
        p.from = spec.from; p.to = spec.to; p.amount = spec.amount; p.date = spec.date; p.memo = spec.memo;
        p.auto = true; p.linkedTxId = String(tx.id);
        tx.autoTransferId = p.id;
        return { action: 'updated', plan: p };
      }
      /* 이미 확정(done)·건너뜀(skipped)한 줄은 그대로 두고 연결만 남깁니다 */
      p.linkedTxId = p.linkedTxId || String(tx.id);
      tx.autoTransferId = p.id;
      return { action: 'kept', plan: p };
    }
    var dym = String(spec.date || '').slice(0, 7);
    if (!isYM(dym)) return { action: 'none' };
    if (!months[dym]) months[dym] = emptyMonth(dym, 0);
    if (!Array.isArray(months[dym].transferPlans)) months[dym].transferPlans = [];
    if (months[dym].transferPlans.some(function (x) { return x && x.id === ('auto-' + tx.id); })) {
      return { action: 'none' };
    }
    var plan = {
      id: 'auto-' + tx.id,
      ruleId: '',
      from: spec.from,
      to: spec.to,
      date: spec.date,
      amount: spec.amount,
      memo: spec.memo,
      status: 'pending',
      txId: '',
      includeInSavings: false,
      edited: false,
      auto: true,
      linkedTxId: String(tx.id)
    };
    months[dym].transferPlans.push(plan);
    tx.autoTransferId = plan.id;
    return { action: 'created', plan: plan };
  }

  /* 지출을 지울 때 — 연결된 pending 자동 예정 이체도 함께 지웁니다. 확정(done)한 이체는 그대로 둡니다. */
  function removeAutoTransfer(months, tx) {
    if (!months || !tx) return { action: 'none' };
    var found = findAutoPlan(months, tx);
    if (found && found.plan.status === 'pending') {
      var fm = months[found.ym];
      if (fm && Array.isArray(fm.transferPlans)) {
        fm.transferPlans = fm.transferPlans.filter(function (p) { return p !== found.plan; });
      }
      return { action: 'removed', plan: found.plan };
    }
    return { action: 'none' };
  }

  /* ---------------------------------------------------------------- 계정 병합 (v1.9.0) */
  /* 중복 계좌(fromId)를 남길 계좌(toId)로 합칩니다. 같은 구분(통장↔통장, 카드↔카드)끼리만.
     기초 잔액·직접 입출금·이체(from/to)·수입(to)·환급 입금 계좌·카드 연결·선결제·결제수단 문자열·
     생활비 통장 설정·카드 출금 통장 매핑까지 대상 계좌로 옮기고 원본 계좌를 지웁니다. */
  function mergeAccounts(state, fromId, toId) {
    var st = state;
    if (!st || typeof st !== 'object') return { ok: false, reason: 'state' };
    var accounts = Array.isArray(st.accounts) ? st.accounts : [];
    var from = null, to = null;
    accounts.forEach(function (a) {
      if (!a) return;
      if (a.id === fromId) from = a;
      if (a.id === toId) to = a;
    });
    if (!from || !to || from === to) return { ok: false, reason: 'missing' };
    if (normalizeAccountKind(from.kind) !== normalizeAccountKind(to.kind)) return { ok: false, reason: 'kind' };
    var fromName = String(from.name || '').replace(/\s+/g, '').toLowerCase();
    var fromNorm = normalizeCardName(from.name).toLowerCase();
    var moved = { entries: 0, transfers: 0, incomes: 0, refunds: 0, expenses: 0, plans: 0, prepayments: 0, adjustments: 0 };

    to.opening = num(to.opening) + num(from.opening);
    /* 기초잔액 기준일은 더 이른 날짜(없으면 있는 쪽)를 씁니다 */
    if (from.openingDate && (!to.openingDate || from.openingDate < to.openingDate)) to.openingDate = from.openingDate;
    if (!Array.isArray(to.entries)) to.entries = [];
    (from.entries || []).forEach(function (e) { if (e) { to.entries.push(e); moved.entries += 1; } });

    var months = (st.months && typeof st.months === 'object') ? st.months : {};
    Object.keys(months).forEach(function (k) {
      var m = months[k];
      if (!m) return;
      (m.txs || []).forEach(function (t) {
        if (!t) return;
        if (t.type === 'transfer') {
          if (String(t.from) === String(fromId)) { t.from = toId; moved.transfers += 1; }
          if (String(t.to) === String(fromId)) { t.to = toId; moved.transfers += 1; }
        }
        if (String(t.to) === String(fromId)) { t.to = toId; moved.incomes += 1; }
        if (String(t.refundAccountId) === String(fromId)) { t.refundAccountId = toId; moved.refunds += 1; }
        if (t.type === 'expense' && t.method != null && String(t.method) !== '') {
          if (methodMatchesAccount(t.method, from)) { t.method = to.name; moved.expenses += 1; }
        }
      });
      (m.fixedGroups || []).forEach(function (g) {
        (g && g.items || []).forEach(function (it) {
          if (it && it.method != null && String(it.method) !== '' && methodMatchesAccount(it.method, from)) {
            it.method = to.name; moved.expenses += 1;
          }
        });
      });
      (m.transferPlans || []).forEach(function (p) {
        if (!p) return;
        if (String(p.from) === String(fromId)) { p.from = toId; moved.plans += 1; }
        if (String(p.to) === String(fromId)) { p.to = toId; moved.plans += 1; }
      });
    });

    (accounts).forEach(function (a) {
      if (!a) return;
      if (a.kind === 'card') {
        if (a.linkedBankId === fromId) a.linkedBankId = toId;
        if (from.kind === 'card') {
          if (!Array.isArray(a.adjustments)) a.adjustments = [];
          (from.adjustments || []).forEach(function (x) { if (x) { a.adjustments.push(x); moved.adjustments += 1; } });
          if (!Array.isArray(a.prepayments)) a.prepayments = [];
          (from.prepayments || []).forEach(function (x) {
            if (!x) return;
            if (x.bankId === fromId) x.bankId = toId;
            a.prepayments.push(x); moved.prepayments += 1;
          });
          if (!a.linkedBankId && from.linkedBankId) a.linkedBankId = from.linkedBankId;
        } else {
          (a.prepayments || []).forEach(function (x) { if (x && x.bankId === fromId) { x.bankId = toId; moved.prepayments += 1; } });
        }
      } else if (String(a.id) === String(toId)) {
        if (typeof from.includeInSavings === 'boolean') a.includeInSavings = from.includeInSavings || a.includeInSavings;
        if (from.isLoan) a.isLoan = true;
      }
    });
    /* from 카드의 선결제는 to 카드로 옮겼으니 from 은 지웁니다. from 통장의 선결제는 위에서 bankId 를 바꿈 */
    st.accounts = accounts.filter(function (a) { return a && a.id !== fromId; });

    var lb = st.settings && st.settings.livingBudget;
    if (lb) {
      if (lb.bankAccountId === fromId) lb.bankAccountId = toId;
      if (lb.cardBanks) {
        Object.keys(lb.cardBanks).forEach(function (k) { if (lb.cardBanks[k] === fromId) lb.cardBanks[k] = toId; });
      }
    }
    return { ok: true, state: st, moved: moved, from: from, to: to };
  }

  /* ---------------------------------------------------------------- 반복 이체 나누기 (v1.9.0) */
  /* 합쳐진 반복 이체 하나(예: 청년도약 50만 + 학자금 3만)를 여러 규칙으로 나눕니다.
     parts: [{ amount, memo, to? }] — from/day/startYm 은 원래 규칙을 따르고, 다음 달부터 새 규칙들의 예정이 생깁니다.
     기존 규칙은 fromYm(기본: 이번 달)부터 해제하고, 이미 완료한 이체는 그대로 둡니다. */
  function splitRecurringTransfer(state, ruleId, parts, fromYm) {
    var st = state;
    if (!st || !Array.isArray(st.recurringTransfers)) return { ok: false, reason: 'state' };
    var rule = null;
    st.recurringTransfers.forEach(function (r) { if (r && r.id === ruleId) rule = r; });
    if (!rule) return { ok: false, reason: 'missing' };
    var list = (Array.isArray(parts) ? parts : []).map(function (x) { return x || {}; })
      .filter(function (x) { return num(x.amount) > 0; });
    if (list.length < 2) return { ok: false, reason: 'parts' };
    var start = isYM(fromYm) ? fromYm : (isYM(rule.startYm) ? rule.startYm : todayStr().slice(0, 7));
    var newRules = list.map(function (x, i) {
      var to = String(x.to || rule.to || '');
      var amount = Math.abs(round(x.amount));
      var memo = String(x.memo == null || x.memo === '' ? ((rule.memo || '반복 이체') + ' ' + (i + 1)) : x.memo);
      var nr = {
        id: uid('rec'),
        from: String(x.from || rule.from || ''),
        to: to,
        amount: amount,
        memo: memo,
        day: rule.day,
        startYm: start,
        active: true,
        includeInSavings: (x.includeInSavings == null ? (typeof rule.includeInSavings === 'boolean' ? rule.includeInSavings : false) : !!x.includeInSavings),
        createdAt: Date.now()
      };
      return nr;
    }).filter(function (r) { return r.from && r.to && r.from !== r.to && r.amount > 0; });
    if (newRules.length < 2) return { ok: false, reason: 'parts' };
    /* 원래 규칙은 그 달부터 해제(지난 달 이전 완료 기록 유지) */
    rule.active = false;
    removeRecurringRule(st.months, ruleId, start);
    newRules.forEach(function (r) { st.recurringTransfers.push(r); });
    backfillTransferPlans(st.months, st.recurringTransfers, start);
    return { ok: true, rules: newRules, old: rule, fromYm: start };
  }

  /* ---------------------------------------------------------------- 은행 잔액 검산 (v1.9.0) */
  /* 앱 잔액과 은행에서 확인한 실제 잔액의 차이, 그 원인 후보를 정리합니다.
     actualBalance 를 주지 않으면 원인 목록과 내역 구분만 돌려줍니다. */
  function accountBalanceBreakdown(acc, opts) {
    var a = acc || {};
    var o = opts || {};
    var months = (o.months && typeof o.months === 'object') ? o.months : {};
    var since = /^\d{4}-\d{2}-\d{2}$/.test(String(a.openingDate || '')) ? a.openingDate : '';
    var entriesAll = Array.isArray(a.entries) ? a.entries : [];
    var entriesIn = since ? entriesAll.filter(function (e) { return !e || !e.date || e.date >= since; }) : entriesAll;
    var entriesBefore = since ? entriesAll.filter(function (e) { return e && e.date && e.date < since; }) : [];
    var entrySum = entriesIn.reduce(function (s, e) { return s + num(e && e.amount); }, 0);

    var transfersAll = [];
    Object.keys(months).forEach(function (k) {
      var m = months[k];
      (m && m.txs || []).forEach(function (t) {
        if (!t || t.type !== 'transfer') return;
        if (String(t.from) === a.id || String(t.to) === a.id) transfersAll.push({ t: t, ym: k });
      });
    });
    var transfersIn = since ? transfersAll.filter(function (x) { return String(x.t.date || '').slice(0, 10) >= since; }) : transfersAll;
    var transfersBefore = since ? transfersAll.filter(function (x) { return String(x.t.date || '').slice(0, 10) < since; }) : [];
    var transferSum = transfersIn.reduce(function (s, x) {
      return s + (String(x.t.from) === a.id ? -num(x.t.amount) : num(x.t.amount));
    }, 0);
    var transfersBeforeSum = transfersBefore.reduce(function (s, x) {
      return s + (String(x.t.from) === a.id ? -num(x.t.amount) : num(x.t.amount));
    }, 0);

    var incomeSum = 0;
    Object.keys(months).forEach(function (k) {
      var m = months[k];
      (m && m.txs || []).forEach(function (t) {
        if (!t || t.type !== 'income' || String(t.to) !== a.id) return;
        if (since && String(t.date || '').slice(0, 10) < since) return;
        incomeSum += num(t.amount);
      });
    });
    var refundSum = accountRefunds(months, a.id, { since: since }).reduce(function (s, r) { return s + r.amount; }, 0);
    var expSum = 0;
    Object.keys(months).forEach(function (k) {
      var m = months[k];
      (m && m.txs || []).forEach(function (t) {
        if (!t || t.type !== 'expense') return;
        var amt = num(t.amount);
        if (!(amt > 0)) return;
        if (!methodMatchesAccount(t.method, a)) return;
        if (since && String(t.date || '').slice(0, 10) < since) return;
        expSum += amt;
      });
      (m && m.fixedGroups || []).forEach(function (g) {
        (g && g.items || []).forEach(function (it) {
          if (!it || it.kind === 'saving') return;
          var amt = num(it.actual);
          if (!(amt > 0)) return;
          if (!methodMatchesAccount(it.method, a)) return;
          var day = fixedDayOfMonth(it.day, k);
          var dstr = day ? dateStr(k, day) : '';
          if (since && (dstr ? dstr < since : k < since.slice(0, 7))) return;
          expSum += amt;
        });
      });
    });
    var preIn = since ? bankPrepayments(o.accounts || [], a.id).filter(function (p) { return String(p.date || '').slice(0, 10) >= since; }) : bankPrepayments(o.accounts || [], a.id);
    var preAll = bankPrepayments(o.accounts || [], a.id);
    var prepaySum = preIn.reduce(function (s, p) { return s + p.amount; }, 0);
    var prepayBefore = preAll.reduce(function (s, p) { return s + p.amount; }, 0) - prepaySum;

    var appBalance = accountBalance(a, { months: months, accounts: o.accounts, cardUsage: o.cardUsage });

    /* 아직 반영되지 않은 예정 이체(확인 전) — 이 통장에서 나가는 것/들어오는 것 */
    var pendOut = 0, pendOutCount = 0, pendIn = 0, pendInCount = 0;
    Object.keys(months).forEach(function (k) {
      var m = months[k];
      (m && m.transferPlans || []).forEach(function (p) {
        if (!p || p.status !== 'pending') return;
        if (String(p.from) === a.id) { pendOut += num(p.amount); pendOutCount += 1; }
        else if (String(p.to) === a.id) { pendIn += num(p.amount); pendInCount += 1; }
      });
    });
    /* 기초잔액 기준일 이전에 적힌 내역(잔액에서 빠짐) */
    var beforeNet = entriesBefore.reduce(function (s, e) { return s + num(e.amount); }, 0) + transfersBeforeSum + prepayBefore;
    /* 같은 계좌를 이름으로 쓴 지출인데 결제수단이 다른 이름이라 빠진 후보? 간단하게 —
       고정지출 실지출이 0(미입력)인 항목 수, 결제수단이 이 통장 이름과 비슷한 미등록 지출 수 등은 생략 */

    var actual = (o.actualBalance == null || o.actualBalance === '') ? null : num(o.actualBalance);
    var diff = actual === null ? null : (actual - appBalance);
    var causes = [];
    if (pendOut) causes.push({ kind: 'pending-out', text: '아직 확정하지 않은 예정 이체 ' + pendOutCount + '건 (' + won(pendOut) + '원) — 통장에서 나갈 예정이지만 잔액에 아직 반영되지 않았어요', amount: -pendOut });
    if (pendIn) causes.push({ kind: 'pending-in', text: '아직 확정하지 않은 예정 이체(받는 돈) ' + pendInCount + '건 (' + won(pendIn) + '원)', amount: pendIn });
    if (entriesBefore.length || transfersBefore.length || prepayBefore) {
      causes.push({ kind: 'before-opening-date', text: '기초잔액 기준일(' + since + ') 이전 내역 ' + (entriesBefore.length + transfersBefore.length) + '건이 잔액에서 빠져 있어요', amount: beforeNet });
    }
    if (o.accounts && o.accounts.some(function (c) { return c && c.kind === 'card' && c.linkedBankId === a.id; })) {
      causes.push({ kind: 'card-bill', text: '연결된 카드가 있으면 카드 결제 예정액은 카드 탭에서 확인하세요' });
    }
    causes.push({ kind: 'unrecorded', text: '은행에서 실제로는 이체·출금·입금됐는데 앱에 기록하지 않은 건이 있는지 최근 입출금을 확인해 보세요' });
    if (a.isLoan) causes.push({ kind: 'loan', text: '대출 원금 상환은 이체(대출 계좌로 보내기), 이자는 대출이자 지출로 기록해야 잔액이 맞아요' });

    return {
      opening: num(a.opening),
      openingDate: since,
      entries: entrySum,
      entriesCount: entriesIn.length,
      entriesBeforeCount: entriesBefore.length,
      transfers: transferSum,
      transfersCount: transfersIn.length,
      transfersBeforeCount: transfersBefore.length,
      income: incomeSum,
      refunds: refundSum,
      expenses: expSum,
      prepayments: prepaySum,
      pendingOut: pendOut, pendingOutCount: pendOutCount,
      pendingIn: pendIn, pendingInCount: pendInCount,
      appBalance: appBalance,
      actualBalance: actual,
      diff: diff,
      causes: causes
    };
  }
  function accountCheck(acc, opts) { return accountBalanceBreakdown(acc, opts); }

  /* ---------------------------------------------------------------- 캘린더 */
  function calendarMonth(month, opts) {
    var o = opts || {};
    var m = month || {};
    var ym = m.ym || o.ym || '1970-01';
    var total = daysInMonth(ym);
    var today = o.today || null;
    var fixedByDay = {};
    var undated = 0;

    (m.fixedGroups || []).forEach(function (g) {
      (g.items || []).forEach(function (it) {
        var amt = num(it.actual);
        if (!amt) return;
        /* 말일('last')은 그 달 마지막 날에 담습니다 */
        var d = fixedDayOfMonth(it.day, ym);
        if (d >= 1 && d <= total) fixedByDay[d] = (fixedByDay[d] || 0) + amt;
        else undated += amt;
      });
    });
    if (undated) fixedByDay[1] = (fixedByDay[1] || 0) + undated;

    var txByDay = {};
    (m.txs || []).forEach(function (t) {
      var d = Number(String(t.date || '').slice(8, 10));
      if (!d) return;
      var key = d;
      if (!txByDay[key]) txByDay[key] = { income: 0, variable: 0, transfer: 0, txs: [] };
      if (t.type === 'income') txByDay[key].income += num(t.amount);
      else if (t.type === 'transfer') txByDay[key].transfer += num(t.amount);
      else txByDay[key].variable += num(t.amount);
      txByDay[key].txs.push(t);
    });

    var days = [];
    for (var d = 1; d <= total; d++) {
      var date = dateStr(ym, d);
      var bucket = txByDay[d] || { income: 0, variable: 0, transfer: 0, txs: [] };
      var fixed = fixedByDay[d] || 0;
      var expense = fixed + bucket.variable;
      var future = today ? date > today : false;
      days.push({
        day: d,
        date: date,
        weekday: weekdayOf(ym, d),
        income: bucket.income,
        fixed: fixed,
        variable: bucket.variable,
        transfer: bucket.transfer,
        expense: expense,
        noSpend: expense === 0 && !future,
        future: future,
        txs: bucket.txs
      });
    }
    return days;
  }

  function noSpendDays(month, opts) {
    return calendarMonth(month, opts).filter(function (d) { return d.noSpend; }).map(function (d) { return d.day; });
  }

  /* ---------------------------------------------------------------- 연간 집계 */
  function annualSummary(year, months) {
    var rows = [];
    var catMap = {};
    var totals = { income: 0, expense: 0, fixed: 0, variable: 0, saving: 0, net: 0, transfer: 0, fixedRatio: 0 };
    for (var mo = 1; mo <= 12; mo++) {
      var key = ymKey(year, mo);
      var exists = !!(months && months[key]);
      var month = exists ? months[key] : { ym: key };
      var row = { ym: key, month: mo, income: 0, expense: 0, fixed: 0, variable: 0, saving: 0, net: 0, transfer: 0 };
      if (exists) {
        var s = monthSummary(month, months);
        row.income = s.totalIncome;
        row.expense = s.totalExpense;
        row.fixed = s.fixedActual;
        row.variable = s.variableExpense;
        row.saving = s.saving;
        row.transfer = s.transferTotal;
        row.net = s.totalIncome - s.totalExpense;
        categoryBreakdown(month, months).forEach(function (c) {
          catMap[c.category] = (catMap[c.category] || 0) + c.amount;
        });
      } else if (months) {
        /* 달은 열려 있지 않지만 다른 달의 환급이 귀속월(attrYm)로 이 달을 가리키는 경우 */
        var sx = monthSummary(month, months);
        if (sx.totalExpense || sx.totalIncome) {
          row.income = sx.totalIncome;
          row.expense = sx.totalExpense;
          row.variable = sx.variableExpense;
          row.net = sx.totalIncome - sx.totalExpense;
          categoryBreakdown(month, months).forEach(function (c) {
            catMap[c.category] = (catMap[c.category] || 0) + c.amount;
          });
        }
      }
      rows.push(row);
      totals.income += row.income;
      totals.expense += row.expense;
      totals.fixed += row.fixed;
      totals.variable += row.variable;
      totals.saving += row.saving;
      totals.transfer += row.transfer;
      totals.net += row.net;
    }
    totals.fixedRatio = totals.income > 0 ? (totals.fixed / totals.income) * 100 : 0;
    var catTotal = Object.keys(catMap).reduce(function (s, k) { return s + catMap[k]; }, 0);
    var categories = Object.keys(catMap).map(function (k) {
      return { category: k, amount: catMap[k], pct: catTotal > 0 ? (catMap[k] / catTotal) * 100 : 0 };
    }).sort(function (a, b) { return b.amount - a.amount; });
    return { year: year, rows: rows, totals: totals, categories: categories, catTotal: catTotal };
  }

  /* ---------------------------------------------------------------- 예비비·자산 */
  /* 계좌의 기초잔액 기준일(openingDate) — 이 날짜 이전 거래는 잔액 계산에서 뺍니다. */
  function accountSince(acc) {
    var d = String((acc && acc.openingDate) || '').trim();
    return /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : '';
  }
  function sinceDateOk(date, since) {
    if (!since) return true;
    var ds = String(date || '').slice(0, 10);
    if (!ds) return true;
    return ds >= since;
  }

  /* 한 계좌에 들어오고 나간 이체를 모두 모읍니다.
     보내는 곳(from)은 -, 받는 곳(to)은 + 로 잡습니다. since(기준일)를 주면 그 날 이전 이체는 뺍니다. */
  function accountTransfers(months, accountId, since) {
    var id = String(accountId || '');
    var map = (months && typeof months === 'object') ? months : {};
    var out = [];
    if (!id) return out;
    Object.keys(map).sort().forEach(function (key) {
      var m = map[key] || {};
      (m.txs || []).forEach(function (t) {
        if (!t || t.type !== 'transfer') return;
        var isIn = String(t.to) === id;
        var isOut = String(t.from) === id;
        if (!isIn && !isOut) return;
        var date = String(t.date || '').slice(0, 10);
        if (!sinceDateOk(date, since)) return;
        out.push({
          id: t.id,
          ym: key,
          date: date,
          memo: String(t.memo || ''),
          amount: num(t.amount),
          dir: isOut ? 'out' : 'in',
          other: isIn ? String(t.from || '') : String(t.to || ''),
          tx: t
        });
      });
    });
    return out;
  }

  /* 이체로 인한 계좌 잔액 변화 합계 (받은 것 +, 보낸 것 -) */
  function transferNet(months, accountId, since) {
    return accountTransfers(months, accountId, since).reduce(function (s, t) {
      return s + (t.dir === 'in' ? t.amount : -t.amount);
    }, 0);
  }

  /* 한 통장으로 들어온 수입(income) 내역 — 입금 통장(to)이 이 계좌인 것만 날짜순으로 모읍니다.
     통장을 고르지 않은 수입은 어느 잔액에도 넣지 않습니다. */
  function accountIncomes(months, accountId, since) {
    var id = String(accountId || '');
    var map = (months && typeof months === 'object') ? months : {};
    var out = [];
    if (!id) return out;
    Object.keys(map).sort().forEach(function (key) {
      var m = map[key] || {};
      (m.txs || []).forEach(function (t) {
        if (!t || t.type !== 'income') return;
        if (String(t.to || '') !== id) return;
        var date = String(t.date || '').slice(0, 10);
        if (!sinceDateOk(date, since)) return;
        out.push({
          id: t.id,
          ym: key,
          date: date,
          memo: String(t.memo || ''),
          category: String(t.category || ''),
          amount: num(t.amount),
          dir: 'in',
          tx: t
        });
      });
    });
    return out;
  }

  /* 수입이 이 계좌 잔액에 더한 합계 */
  function incomeNet(months, accountId, since) {
    return accountIncomes(months, accountId, since).reduce(function (s, t) { return s + t.amount; }, 0);
  }

  /* 환급(마이너스 지출)이 입금된 통장 — refundAccountId 가 이 계좌인 환급을 모읍니다.
     잔액은 실제 입금일(date) 기준으로 그 달에 + 됩니다(귀속월 attrYm 과 무관). */
  function accountRefunds(months, accountId, opts) {
    var id = String(accountId || '');
    var map = (months && typeof months === 'object') ? months : {};
    var since = (opts && opts.since) ? String(opts.since) : '';
    var out = [];
    if (!id) return out;
    Object.keys(map).sort().forEach(function (key) {
      var m = map[key] || {};
      (m.txs || []).forEach(function (t) {
        if (!t || t.type !== 'expense') return;
        if (num(t.amount) >= 0) return;
        if (String(t.refundAccountId || '') !== id) return;
        var date = String(t.date || '').slice(0, 10);
        if (!sinceDateOk(date, since)) return;
        out.push({
          id: t.id, ym: key, date: date, memo: String(t.memo || ''),
          category: String(t.category || ''), amount: Math.abs(num(t.amount)),
          dir: 'in', kind: 'refund', tx: t
        });
      });
    });
    return out;
  }

  /* 환급으로 이 계좌 잔액에 더해진 합계 (양수) */
  function refundNet(months, accountId, since) {
    return accountRefunds(months, accountId, { since: since }).reduce(function (s, r) { return s + r.amount; }, 0);
  }

  /* 결제수단 칸에 저장된 값이 이 계좌를 가리키는지 봅니다.
     txMethodOptions가 저장하는 값은 계좌 이름 그대로라 이름으로 맞추고,
     공백·대소문자는 무시하며(‘생활비통장’ = ‘생활비 통장’), 예전 기록처럼 계좌 id로 남아 있어도 같은 계좌로 봅니다. */
  function methodMatchesAccount(method, acc) {
    var m = String(method == null ? '' : method).replace(/\s+/g, '').toLowerCase();
    if (!m) return false;
    var a = acc || {};
    var name = String(a.name == null ? '' : a.name).replace(/\s+/g, '').toLowerCase();
    if (name && m === name) return true;
    var id = String(a.id == null ? '' : a.id).replace(/\s+/g, '').toLowerCase();
    return !!(id && m === id);
  }

  /* 한 통장에서 결제수단으로 빠져나간 지출 — 일반 지출(t.type === 'expense')과
     고정지출 실지출(actual) 중 결제수단이 이 통장인 것을 한 목록으로 모읍니다.
     - 금액은 통장에서 나간 돈이라 +금액으로 돌려주고 방향은 dir: 'out' 입니다.
     - 고정지출은 날짜가 그 달 ‘매달 지출 일자’(말일 포함)이고, 지출일을 정하지 않은 항목은 '' 입니다.
     - 카드 계좌는 전월 사용분을 cardUsage로 따로 빼므로 여기서는 비웁니다(두 번 빼지 않도록).
     - 고정지출로 등록하면 일반 지출(m.txs)에서는 빠지므로(v1.6.16) 두 목록을 각각 모으면 겹치지 않습니다.
     - 저축(kind === 'saving')은 지출이 아니라 저축이라 여기서 세지 않습니다.
     - 환급(입금 계좌 refundAccountId 가 있는 마이너스 지출)은 accountRefunds 로 따로 더하므로 여기서 뺍니다(중복 방지).
     - acc.openingDate(기초잔액 기준일)가 있으면 그 날 이전 지출은 뺍니다. */
  function accountExpenses(months, acc) {
    var a = (typeof acc === 'string') ? { name: acc } : (acc || {});
    var out = [];
    if (a.kind === 'card') return out;
    var since = accountSince(a);
    var map = (months && typeof months === 'object') ? months : {};
    Object.keys(map).sort().forEach(function (key) {
      if (!isYM(key)) return;
      var m = map[key] || {};
      (m.txs || []).forEach(function (t) {
        if (!t || t.type !== 'expense') return;
        if (!methodMatchesAccount(t.method, a)) return;
        if (num(t.amount) < 0 && String(t.refundAccountId || '')) return;
        var d = String(t.date || '').slice(0, 10);
        if (!sinceDateOk(d, since)) return;
        out.push({
          id: t.id, ym: key, date: d,
          memo: String(t.memo || ''), category: String(t.category || ''),
          amount: num(t.amount), dir: 'out', kind: 'expense', fixed: false, tx: t
        });
      });
      (m.fixedGroups || []).forEach(function (g) {
        if (!g) return;
        (g.items || []).forEach(function (it, idx) {
          if (!it || it.kind === 'saving') return;
          var amt = num(it.actual);
          if (!(amt > 0)) return;
          if (!methodMatchesAccount(it.method, a)) return;
          var day = fixedDayOfMonth(it.day, key);
          var fxDate = day ? dateStr(key, day) : '';
          if (since && (fxDate ? fxDate < since : key < since.slice(0, 7))) return;
          out.push({
            id: it.id || ('fixed-' + key + '-' + idx),
            ym: key, date: fxDate,
            memo: String(it.name || ''), category: String(it.category || ''),
            amount: amt, dir: 'out', kind: 'expense', fixed: true,
            group: String(g.name || ''), item: it
          });
        });
      });
    });
    return out;
  }

  /* 결제수단이 이 통장인 지출 합계 (통장에서 나간 돈이라 양수) */
  function expenseNet(months, acc) {
    return accountExpenses(months, acc).reduce(function (s, e) { return s + e.amount; }, 0);
  }

  /* 계좌의 모든 입출금 내역 — 직접 기록한 입출금(entry) + 이체 + 수입 입금 + 환급 + 결제 지출 + 카드 선결제를 한 목록으로.
     금액은 통장 입장에서 + (들어옴) / - (나감) 이고, 최근 날짜가 먼저 옵니다.
     accounts 를 넘기면 그 통장에서 카드로 나간 선결제도 함께 보여 줍니다.
     acc.openingDate(기초잔액 기준일)가 있으면 그 날 이전 내역은 목록에서도 뺍니다. */
  function accountMoves(acc, months, accounts) {
    var a = acc || {};
    var since = accountSince(a);
    var out = [];
    (a.entries || []).forEach(function (e) {
      if (!sinceDateOk(e.date, since)) return;
      var amt = num(e.amount);
      out.push({
        id: e.id, date: String(e.date || '').slice(0, 10), memo: String(e.memo || ''),
        amount: amt, kind: 'entry', dir: amt < 0 ? 'out' : 'in'
      });
    });
    accountTransfers(months, a.id, since).forEach(function (t) {
      out.push({
        id: t.id, ym: t.ym, date: t.date, memo: t.memo,
        amount: t.dir === 'in' ? t.amount : -t.amount,
        kind: 'transfer', dir: t.dir, other: t.other
      });
    });
    accountIncomes(months, a.id, since).forEach(function (t) {
      out.push({
        id: t.id, ym: t.ym, date: t.date, memo: t.memo,
        category: t.category, amount: t.amount, kind: 'income', dir: 'in'
      });
    });
    accountRefunds(months, a.id, { since: since }).forEach(function (r) {
      out.push({
        id: r.id, ym: r.ym, date: r.date, memo: r.memo || ('환급 · ' + (r.category || '')),
        category: r.category, amount: r.amount, kind: 'refund', dir: 'in'
      });
    });
    /* 결제수단으로 통장에서 나간 지출 — 잔액에서 빠지는 것과 같은 금액을 -로 보여 줍니다 */
    accountExpenses(months, a).forEach(function (e) {
      out.push({
        id: e.id, ym: e.ym, date: e.date, memo: e.memo, category: e.category,
        amount: -e.amount, kind: 'expense', dir: 'out', fixed: e.fixed, group: e.group
      });
    });
    /* 카드 선결제 — 통장에서 카드로 미리 넣은 돈 */
    if (accounts && a.kind !== 'card') {
      bankPrepayments(accounts, a.id).forEach(function (p) {
        if (!sinceDateOk(p.date, since)) return;
        out.push({
          id: p.id, date: p.date, memo: p.memo || ('선결제 · ' + p.cardName),
          amount: -p.amount, kind: 'prepay', dir: 'out', cardId: p.cardId, cardName: p.cardName
        });
      });
    }
    out.sort(function (x, y) {
      var d = String(y.date).localeCompare(String(x.date));
      if (d !== 0) return d;
      return Math.abs(y.amount) - Math.abs(x.amount);
    });
    return out;
  }

  /* 계좌 잔액 = 기초 잔액 + 직접 기록한 입출금 + 이체(-/+) + 그 통장으로 들어온 수입(+) + 환급(+) - 그 통장으로 결제한 지출(-)
     opts.months 를 주면 그 달들에 담긴 이체·수입·결제 지출 내역을 함께 셉니다.
     opts.cardUsage 를 주면 카드 계좌에서 그 금액(전월 사용분 = 이번 달 결제 예정)을 빼서 보여 줍니다.
     카드 계좌는 결제 예정액(cardUsage)으로 이미 빼므로 결제 지출을 또 빼지 않습니다.
     acc.openingDate(기초잔액 기준일)가 있으면 그 날 이전 내역은 계산에서 빼고, 그 날의 잔액을 기초 잔액으로 봅니다. */
  function accountBalance(acc, opts) {
    var a = acc || {};
    var o = opts || {};
    var since = accountSince(a);
    var bal = num(a.opening);
    bal += (a.entries || []).reduce(function (s, e) {
      if (!sinceDateOk(e && e.date, since)) return s;
      return s + num(e && e.amount);
    }, 0);
    if (o.months) {
      bal += transferNet(o.months, a.id, since);
      bal += incomeNet(o.months, a.id, since);
      if (a.kind !== 'card') {
        bal -= expenseNet(o.months, a);
        bal += refundNet(o.months, a.id, since);
      }
    }
    /* 카드 선결제로 그 통장에서 나간 돈 */
    if (o.accounts && a.kind !== 'card') {
      var pre = bankPrepayments(o.accounts, a.id);
      if (since) pre = pre.filter(function (p) { return sinceDateOk(p.date, since); });
      bal -= pre.reduce(function (s, p) { return s + p.amount; }, 0);
    }
    if (o.cardUsage) bal -= Math.abs(num(o.cardUsage));
    return bal;
  }

  function accountsTotal(accounts, opts) {
    return (accounts || []).reduce(function (s, a) { return s + accountBalance(a, opts); }, 0);
  }

  function accountSeries(acc, opts) {
    var a = acc || {};
    var o = opts || {};
    var since = accountSince(a);
    var moves = (a.entries || []).filter(function (e) { return sinceDateOk(e && e.date, since); }).map(function (e) {
      return { date: String(e.date || '').slice(0, 10), amount: num(e.amount), memo: e.memo };
    });
    if (o.months) {
      accountTransfers(o.months, a.id, since).forEach(function (t) {
        moves.push({
          date: t.date,
          amount: t.dir === 'in' ? t.amount : -t.amount,
          memo: '이체 ' + (t.dir === 'in' ? '받음' : '보냄') + (t.memo ? ' · ' + t.memo : '')
        });
      });
      accountIncomes(o.months, a.id, since).forEach(function (t) {
        moves.push({
          date: t.date,
          amount: t.amount,
          memo: '수입' + (t.memo ? ' · ' + t.memo : (t.category ? ' · ' + t.category : ''))
        });
      });
      accountRefunds(o.months, a.id, { since: since }).forEach(function (r) {
        moves.push({
          date: r.date,
          amount: r.amount,
          memo: '환급' + (r.memo ? ' · ' + r.memo : (r.category ? ' · ' + r.category : ''))
        });
      });
      accountExpenses(o.months, a).forEach(function (e) {
        moves.push({
          date: e.date,
          amount: -e.amount,
          memo: '지출' + (e.memo ? ' · ' + e.memo : (e.category ? ' · ' + e.category : ''))
        });
      });
    }
    if (o.accounts && a.kind !== 'card') {
      bankPrepayments(o.accounts, a.id).forEach(function (p) {
        if (!sinceDateOk(p.date, since)) return;
        moves.push({ date: p.date, amount: -p.amount, memo: '선결제 · ' + (p.cardName || '카드') });
      });
    }
    moves.sort(function (x, y) { return String(x.date).localeCompare(String(y.date)); });
    var bal = num(a.opening);
    var series = [{ date: since || '', balance: bal }];
    moves.forEach(function (m) {
      bal += num(m.amount);
      series.push({ date: m.date, balance: bal, memo: m.memo });
    });
    return series;
  }

  /* 카드 계좌 이름에서 카드 이름을 찾습니다 — 'KB국민카드'처럼 카드 이름을 통째로 품은 이름도 그 카드로 봅니다.
     ('나영국민' 같은 통장 이름이 '국민카드'로 잘못 잡히지 않도록 이름이 카드 이름을 담고 있을 때만) */
  function cardNameOf(cardName, cardBillingDays) {
    var norm = normalizeCardName(cardName);
    if (!norm) return '';
    var names = billingCardNames(cardBillingDays).sort(function (a, b) { return b.length - a.length; });
    for (var i = 0; i < names.length; i++) {
      if (norm.indexOf(names[i]) >= 0) return names[i];
    }
    return norm;
  }

  /* 결제수단·카드 이름을 비교할 키 — 청구일 목록에 있는 카드면 그 카드 이름,
     목록에 없는 카드(삼성카드 등)는 이름을 그대로 다듬어 씁니다(이름이 정확히 같을 때만).
     카드 계좌 이름과 결제수단이 같은데 청구일 설정에 없어 사용액이 0으로 보이던 문제를 막습니다. */
  function cardMatchKey(method, cardBillingDays) {
    return billingCardKey(method, cardBillingDays) || normalizeCardName(method);
  }

  /* 카드 계좌의 그 달 사용액을 일반 지출과 고정지출로 나눠 냅니다.
     - tx: 결제수단이 그 카드인 지출 내역 합계
     - fixed: 그 카드로 나간 고정지출 실지출 합계 — 항목에 결제수단이 있으면 그 결제수단을 따르고,
       결제수단이 없는 항목만 그룹 이름이 카드 이름과 같을 때 셉니다('나영국민' 같은 통장 이름이
       '국민카드'로 잘못 잡히지 않도록). 저축 항목은 카드 사용액에서 뺍니다.
     카드 이름은 공백을 없애 비교합니다('삼성 카드' = '삼성카드').
     결제는 보통 다음 달에 이뤄지므로, 그 달 결제 예정액을 낼 때는 전월 달을 넘겨 씁니다. */
  function cardUsageDetail(month, cardName, cardBillingDays) {
    var name = cardNameOf(cardName, cardBillingDays);
    var m = month || {};
    var tx = 0, fixed = 0;
    if (!name) return { tx: 0, fixed: 0, total: 0 };
    (m.txs || []).forEach(function (t) {
      if (!t || t.type !== 'expense') return;
      if (cardMatchKey(t.method, cardBillingDays) === name) tx += num(t.amount);
    });
    (m.fixedGroups || []).forEach(function (g) {
      if (!g) return;
      var groupName = normalizeCardName(g.name);
      (g.items || []).forEach(function (it) {
        if (!it || it.kind === 'saving') return;
        var byItem = !!it.method && cardMatchKey(it.method, cardBillingDays) === name;
        var byGroup = !it.method && groupName === name;
        if (byItem || byGroup) fixed += num(it.actual);
      });
    });
    return { tx: tx, fixed: fixed, total: tx + fixed };
  }

  /* 그 달 그 카드 사용액 합계(일반 지출 + 고정지출) */
  function cardUsage(month, cardName, cardBillingDays) {
    return cardUsageDetail(month, cardName, cardBillingDays).total;
  }

  /* 할부 모아보기 (v1.7.0) — 여러 달에 나누어 담긴 할부 내역을 한 묶음으로 모읍니다.
     같은 할부는 inst.id 로 묶고, 예전 기록처럼 id가 없으면 결제수단·내용·개월·총액으로 묶습니다. */
  function installmentGroups(months) {
    var map = {};
    var out = [];
    Object.keys(months || {}).sort().forEach(function (key) {
      if (!isYM(key)) return;
      var m = months[key] || {};
      (m.txs || []).forEach(function (t) {
        if (!t || !t.inst || num(t.inst.of) <= 1) return;
        var instId = String(t.inst.id || '');
        var k = instId ? ('id:' + instId)
          : ['x', t.method || '', t.memo || '', num(t.inst.of), num(t.inst.total)].join('|');
        var g = map[k];
        if (!g) {
          g = {
            key: k, name: String(t.memo || t.category || '할부'), method: String(t.method || ''),
            of: num(t.inst.of), total: num(t.inst.total), items: []
          };
          map[k] = g;
          out.push(g);
        }
        g.items.push({ id: t.id, ym: key, date: t.date, n: num(t.inst.n), amount: num(t.amount) });
      });
    });
    out.forEach(function (g) {
      g.items.sort(function (a, b) { return a.n - b.n || String(a.ym).localeCompare(String(b.ym)); });
    });
    return out;
  }

  /* 그 달(ym) 기준 할부 현황 — 그 달 회차·월 납입액·남은 횟수와 금액 */
  function installmentSummary(months, ym) {
    var target = isYM(ym) ? ym : '';
    return installmentGroups(months).map(function (g) {
      var cur = null, upto = null;
      g.items.forEach(function (it) {
        if (target && it.ym === target && (!cur || it.n > cur.n)) cur = it;
        if (!target || it.ym <= target) { if (!upto || it.n > upto.n) upto = it; }
      });
      var used = cur || upto;
      var n = used ? used.n : 0;
      var monthly = g.items.length ? g.items[g.items.length - 1].amount : Math.round(g.total / g.of);
      var remainingCount = Math.max(0, g.of - n);
      var remainingAmount = g.items.filter(function (it) { return it.n > n; })
        .reduce(function (s, it) { return s + it.amount; }, 0);
      return {
        key: g.key, name: g.name, method: g.method, of: g.of, total: g.total,
        n: n || (g.items.length ? g.items[0].n : 1), current: !!cur,
        monthly: monthly, remainingCount: remainingCount, remainingAmount: remainingAmount,
        done: n >= g.of
      };
    });
  }

  function netWorth(assets) {
    var a = normalizeAssets(assets);
    return a.deposit + a.savings + a.invest - a.debt;
  }

  function assetSeries(year, months) {
    var out = [];
    for (var mo = 1; mo <= 12; mo++) {
      var key = ymKey(year, mo);
      var month = months && months[key];
      out.push({ ym: key, month: mo, netWorth: month ? netWorth(month.assets) : 0, has: !!month });
    }
    return out;
  }

  /* ---------------------------------------------------------------- 영수증 AI 모델 */
  /* 저장된 모델명을 정리합니다. 비었거나 더 이상 쓸 수 없는 모델이면 최신 기본값으로. */
  function normalizeGeminiModel(model) {
    var m = String(model == null ? '' : model).trim().replace(/^models\//, '');
    if (!m) return DEFAULT_GEMINI_MODEL;
    if (RETIRED_GEMINI_MODELS.indexOf(m) >= 0) return DEFAULT_GEMINI_MODEL;
    return m;
  }

  /* 저장된 모델을 맨 앞에 두고, 실패했을 때 시도할 후보를 이어 붙입니다. */
  function geminiModelsToTry(model) {
    var list = [normalizeGeminiModel(model)];
    GEMINI_MODEL_CANDIDATES.forEach(function (m) {
      if (list.indexOf(m) < 0) list.push(m);
    });
    return list;
  }

  /* 모델 자체를 쓸 수 없어서 난 오류인지 판단합니다(키 오류·할당량 오류와 구분).
     구글은 404 NOT_FOUND 또는 "... is no longer available to new users" 문구로 알려 줍니다. */
  function isModelUnavailableError(status, message) {
    if (Number(status) === 404) return true;
    var msg = String(message == null ? '' : message).toLowerCase();
    return /not[\s_-]?found|no longer available|not available|not supported|unsupported|deprecated|decommissioned|does not exist|invalid model|모델을 찾을 수 없|지원하지 않|더 이상 사용할 수 없/.test(msg);
  }

  /* 모델 후보를 차례로 시도합니다. '모델을 쓸 수 없음' 오류일 때만 다음 후보로 넘어가고,
     성공하면 { model: 실제로 성공한 모델, text: 결과, attempts: 시도 횟수 }를 돌려줍니다.
     call(model, index) 은 문자열 또는 Promise를 반환합니다. */
  function tryGeminiModels(models, call, opts) {
    var list = (Array.isArray(models) ? models : []).slice();
    var o = opts || {};
    var lastErr = null;

    function attempt(i) {
      if (i >= list.length) {
        var base = (lastErr && lastErr.message) ? lastErr.message : 'Gemini 호출에 실패했습니다.';
        var err = new Error(base + ' (모델 ' + list.join(', ') + ' 모두 사용할 수 없어요 — 설정에서 Gemini 모델을 확인해 주세요)');
        err.tries = list.length;
        err.unavailable = true;
        return Promise.reject(err);
      }
      var model = list[i];
      return Promise.resolve().then(function () {
        return call(model, i);
      }).then(function (text) {
        return { model: model, text: text, attempts: i + 1 };
      }, function (err) {
        if (!isModelUnavailableError(err && err.status, err && err.message)) throw err;
        lastErr = err;
        if (typeof o.onUnavailable === 'function') {
          try { o.onUnavailable(model, err); } catch (e) { /* 무시 */ }
        }
        return attempt(i + 1);
      });
    }

    return attempt(0);
  }

  /* ---------------------------------------------------------------- 상호명 → 큰 분류 */
  /* 영수증 품목을 다 읽지 못해도 상호명만으로 큰 분류 한 줄은 남기기 위한 규칙.
     위에서부터 먼저 맞는 규칙을 씁니다(예: '도시가스'는 교통의 '가스'보다 먼저 주거·공과금). */
  var STORE_CATEGORY_RULES = [
    { category: '의료', words: ['약국', '병원', '의원', '치과', '한의원', '내과', '소아과', '피부과', '정형외과', '안과', '이비인후과', '의료', '클리닉'] },
    { category: '주거·공과금', words: ['도시가스', '전기', '수도', '관리비', '공과금', '임대'] },
    { category: '교통', words: ['주유소', '주유', '오일', '가스', '주차', '택시', '버스', '지하철', '기차', '카센터', '정비', '세차', '통행료', '하이패스', '대리운전'] },
    { category: '의류·미용', words: ['미용', '헤어', '네일', '올리브영', '화장품', '의류', '패션', '세탁', '이발'] },
    { category: '생필품', words: ['다이소', '철물', '생필품', '생활용품'] },
    { category: '교육', words: ['학원', '교재', '서점', '문구', '교육'] },
    { category: '여가', words: ['영화', '노래방', 'pc방', '여행', '숙박', '호텔', '펜션', '캠핑', '수영장'] },
    { category: '식비', words: ['고깃간', '구움', '고기', '식당', '카페', '커피', '베이커리', '빵', '치킨', '피자', '분식', '반찬', '푸드', '마트', '국밥', '김밥', '떡볶이', '정육', '식품', '레스토랑', '주점', '호프', '도시락', '샐러드', '한식', '중식', '일식', '양식', '뷔페'] }
  ];

  function inferCategoryFromStore(store) {
    var name = String(store == null ? '' : store).toLowerCase().replace(/\s+/g, '');
    if (!name) return '기타';
    for (var i = 0; i < STORE_CATEGORY_RULES.length; i++) {
      var words = STORE_CATEGORY_RULES[i].words;
      for (var j = 0; j < words.length; j++) {
        if (name.indexOf(words[j].toLowerCase()) >= 0) return STORE_CATEGORY_RULES[i].category;
      }
    }
    return '기타';
  }

  /* AI 답변에서 JSON 객체만 꺼냅니다(코드블록·설명이 섞여도). */
  function extractJson(text) {
    var s = String(text == null ? '' : text).trim();
    s = s.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
    var start = s.indexOf('{');
    var end = s.lastIndexOf('}');
    if (start >= 0 && end > start) s = s.slice(start, end + 1);
    return JSON.parse(s);
  }

  function normalizeReceiptDate(v) {
    var m = /^(\d{4})[-./](\d{1,2})[-./](\d{1,2})/.exec(String(v == null ? '' : v).trim());
    if (!m) return '';
    return m[1] + '-' + pad2(Number(m[2])) + '-' + pad2(Number(m[3]));
  }

  /* 영수증 품목 한 줄 정리 (v1.9.3) — 품목명·단가·수량·금액.
     · qty: 수량(정수). 없거나 0 이하면 기본 1
     · unitPrice: 단가(원 단위 정수). 없으면 amount ÷ qty 를 반올림해 채웁니다
     · amount: 줄 금액(원 단위 정수) */
  function normalizeReceiptItem(it) {
    var o = it || {};
    var qtyRaw = o.qty != null ? o.qty : (o.quantity != null ? o.quantity : (o.count != null ? o.count : 1));
    var qty = Math.round(Math.abs(num(qtyRaw)));
    if (!(qty > 0)) qty = 1;
    var amount = Math.abs(Math.round(num(o.amount != null ? o.amount : o.price)));
    var unitRaw = o.unitPrice != null ? o.unitPrice : (o.unit_price != null ? o.unit_price : o.unit);
    var unitPrice = Math.round(Math.abs(num(unitRaw)));
    if (!(unitPrice > 0)) unitPrice = Math.round(amount / qty);
    return {
      name: String(o.name || o.item || '품목'),
      unitPrice: unitPrice,
      qty: qty,
      amount: amount
    };
  }

  /* AI가 준 JSON(문자열)에서 영수증 한 장을 뽑습니다.
     품목을 못 읽어도 상호명·총액만 있으면 큰 분류 1줄로 살립니다.
     opts.categories 에 그 사용자의 지출 카테고리 목록을 넘기면, 목록에 없는 분류만 '기타'로 둡니다
     (설정에서 추가한 카테고리(반려동물·구독)가 저장 과정에서 '기타'로 뭉개지지 않도록). */
  function parseReceiptPayload(raw, opts) {
    var cats = (opts && Array.isArray(opts.categories) && opts.categories.length)
      ? opts.categories.slice() : EXPENSE_CATEGORIES.slice();
    var data;
    if (typeof raw === 'string') {
      data = extractJson(raw);
    } else {
      data = raw;
    }
    if (!data || typeof data !== 'object') data = {};

    var store = String(data.store || data.storeName || data.merchant || '').trim();
    var inferred = inferCategoryFromStore(store);
    if (cats.indexOf(inferred) < 0) inferred = DEFAULT_EXPENSE_CATEGORY;

    var items = (Array.isArray(data.items) ? data.items : []).map(function (it) {
      var o = it || {};
      var category = normalizeCategoryName(String(o.category || o.cat || '').trim());
      if (cats.indexOf(category) < 0) category = DEFAULT_EXPENSE_CATEGORY;
      if (category === DEFAULT_EXPENSE_CATEGORY && inferred !== DEFAULT_EXPENSE_CATEGORY) category = inferred;
      var line = normalizeReceiptItem(o);
      return {
        name: line.name,
        unitPrice: line.unitPrice,
        qty: line.qty,
        amount: line.amount,
        category: category
      };
    }).filter(function (it) { return it.amount > 0; });

    var total = Math.abs(num(data.total));
    if (!items.length && total > 0) {
      /* 품목을 못 읽었어도 총액은 살립니다 — 상호명으로 큰 분류를 정해 1줄 */
      items = [{ name: '영수증 합계', unitPrice: total, qty: 1, amount: total, category: inferred }];
    }

    return {
      store: store,
      date: normalizeReceiptDate(data.date),
      total: total,
      method: String(data.method || data.payment || data.paymentMethod || data.card || '').trim(),
      items: items
    };
  }

  /* 품목 목록 → 영수증 모달의 줄(카테고리별 합계).
     v1.9.3 — 각 줄에 그 카테고리로 묶인 세부 품목(items: 이름·단가·수량·금액)을 함께 실어
     저장된 내역에서 ‘영수증 품목 상세’를 열 수 있게 합니다. */
  function receiptRowsFromItems(items) {
    return groupReceiptItems(items).map(function (g) {
      return {
        category: g.category,
        name: g.names.length > 3 ? (g.names.slice(0, 3).join('·') + ' 외 ' + (g.names.length - 3) + '개') : g.names.join('·'),
        amount: g.amount,
        items: g.items.map(function (x) { return { name: x.name, unitPrice: x.unitPrice, qty: x.qty, amount: x.amount }; })
      };
    });
  }

  /* ---------------------------------------------------------------- 영수증 분할 */
  function groupReceiptItems(items) {
    var map = {};
    var order = [];
    (items || []).forEach(function (it) {
      var cat = (it && it.category) || '기타';
      if (!map[cat]) { map[cat] = { category: cat, amount: 0, count: 0, names: [], items: [] }; order.push(cat); }
      map[cat].amount += num(it && it.amount);
      map[cat].count += 1;
      if (it && it.name) map[cat].names.push(String(it.name));
      if (it) {
        var line = normalizeReceiptItem(it);
        if (line.amount > 0) map[cat].items.push(line);
      }
    });
    return order.map(function (c) { return map[c]; }).filter(function (g) { return g.amount !== 0; })
      .sort(function (a, b) { return b.amount - a.amount; });
  }

  function receiptCheck(items, expectedTotal) {
    var list = items || [];
    var sum = list.reduce(function (s, i) { return s + num(i && i.amount); }, 0);
    var expected = num(expectedTotal);
    var diff = expected > 0 ? sum - expected : 0;
    var count = list.filter(function (i) { return num(i && i.amount) > 0; }).length;
    return {
      sum: sum,
      expected: expected,
      diff: diff,
      ok: expected > 0 ? Math.abs(diff) < 1 : sum > 0,
      count: count
    };
  }

  function addReceiptRows(month, opts) {
    var o = opts || {};
    var base = normalizeMonth(o.ym || (month && month.ym), month);
    var date = o.date || (base.ym + '-01');
    var rows = (o.rows || []).filter(function (r) { return num(r && r.amount) > 0; });
    var method = o.method || '';
    var memoPrefix = o.memo || '';
    var store = String(o.store != null ? o.store : memoPrefix).trim();
    var newTxs = rows.map(function (r, i) {
      var name = r.memo || r.name || '';
      /* 품목 대신 '영수증 합계'만 읽힌 경우 상호명과 겹치므로 상호명만 메모로 둡니다 */
      var memo = (name === '영수증 합계' && memoPrefix) ? memoPrefix : (memoPrefix ? (memoPrefix + ' ' + name).trim() : name);
      var tx = {
        id: uid('tx'),
        date: date,
        type: 'expense',
        category: r.category || '기타',
        memo: memo,
        amount: Math.abs(num(r.amount)),
        method: method,
        source: 'receipt',
        seq: i
      };
      /* v1.9.3 — 카테고리로 묶인 세부 품목(이름·단가·수량·금액)과 상호명을 내역에 함께 저장합니다.
         이 칸이 있어야 목록의 ≡ 배지와 영수증 품목 상세 모달이 열립니다. */
      var lines = Array.isArray(r.receiptItems) ? r.receiptItems : (Array.isArray(r.items) ? r.items : null);
      if (lines && lines.length) {
        var clean = lines.map(normalizeReceiptItem).filter(function (x) { return x.amount > 0; });
        if (clean.length) tx.receiptItems = clean;
      }
      if (store) tx.store = store;
      return tx;
    });
    return Object.assign({}, base, { txs: base.txs.concat(newTxs) });
  }

  /* ---------------------------------------------------------------- 빠른 입력 */
  /* 빠른 입력 칩의 이름 → 저장 카테고리. 칩 이름이 아니면 null(설정에서 추가한 카테고리는
     이름이 곳 카테고리라 app.js 가 그 이름을 그대로 씁니다). */
  function quickPresetFor(label) {
    return QUICK_CATEGORIES.filter(function (q) { return q.label === label; })[0] || null;
  }

  function quickCategory(label) {
    return quickPresetFor(label) || QUICK_CATEGORIES[0];
  }

  /* 결제수단 이름 맞추기 — 예비비 탭에 등록한 카드·통장 이름(목록)과
     영수증 AI가 읽은 값이나 직접 입력한 값을 비교합니다.
     앞의 [카드]/[통장] 표시·공백·대소문자는 무시하고, 같은 이름일 때만 그 이름을 돌려줍니다.
     (목록에 없으면 '' — 화면은 ‘직접 입력...’으로 열어 값을 그대로 살립니다.) */
  function matchMethodName(value, names) {
    var v = String(value == null ? '' : value).trim().replace(/^\[(카드|통장)\]\s*/, '');
    if (!v) return '';
    var list = (Array.isArray(names) ? names : []).map(function (n) { return String(n == null ? '' : n).trim(); });
    var i;
    for (i = 0; i < list.length; i++) if (list[i] && list[i] === v) return list[i];
    var norm = function (s) { return s.replace(/\s+/g, '').toLowerCase(); };
    for (i = 0; i < list.length; i++) if (list[i] && norm(list[i]) === norm(v)) return list[i];
    return '';
  }

  /* 금액·카테고리·결제수단만으로 오늘 지출 한 건을 만든다 (월별 가계부에 그대로 합쳐짐) */
  function addQuickExpense(month, opts) {
    var o = opts || {};
    var base = normalizeMonth(o.ym || (month && month.ym), month);
    var date = /^\d{4}-\d{2}-\d{2}$/.test(String(o.date || '')) ? String(o.date) : (base.ym + '-01');
    var preset = o.label ? quickPresetFor(o.label) : null;
    var explicit = (o.category == null ? '' : String(o.category)).trim();
    var tx = {
      id: uid('tx'),
      date: date,
      type: 'expense',
      category: explicit || (preset ? preset.category : DEFAULT_EXPENSE_CATEGORY),
      memo: String(o.memo != null && o.memo !== '' ? o.memo : (preset ? preset.memo : '')),
      amount: round(o.amount),
      method: o.method || '',
      source: 'quick'
    };
    return {
      month: Object.assign({}, base, { txs: base.txs.concat([tx]) }),
      tx: tx
    };
  }

  function applyReceiptSplit(month, opts) {
    /* 품목 리스트를 카테고리별로 합쳐서 저장 (영수증 1장 → 2~3줄) */
    var o = opts || {};
    var groups = groupReceiptItems(o.items);
    var rows = groups.map(function (g) {
      return { category: g.category, amount: g.amount, memo: g.names.join(', '), items: g.items };
    });
    return { month: addReceiptRows(month, Object.assign({}, o, { rows: rows })), rows: rows };
  }

  /* ---------------------------------------------------------------- 지난달 복사 */
  function copyFixedStructure(prevMonth, targetMonth, mode) {
    var target = normalizeMonth((targetMonth && targetMonth.ym) || '', targetMonth);
    var groups = ((prevMonth && prevMonth.fixedGroups) || []).map(function (g, gi) {
      return {
        id: 'copy-' + uid(g.id || ('g' + gi)),
        name: g.name,
        items: (g.items || []).map(function (it, ii) {
          return {
            id: 'copy-item-' + gi + '-' + ii + '-' + uidSeq,
            name: it.name,
            expected: num(it.expected),
            actual: 0,
            category: it.category || FIXED_CATEGORY,
            kind: it.kind === 'saving' ? 'saving' : 'fixed',
            day: normalizeFixedDay(it.day),
            method: it.method || ''
          };
        })
      };
    });
    var base = mode === 'merge' ? target.fixedGroups : [];
    return Object.assign({}, target, { fixedGroups: base.concat(groups) });
  }

  /* 새 달을 만들 때 이어받을 고정지출 달 — 그 달보다 앞선 달 중 항목이 있는 가장 가까운 달.
     매달 나가는 고정지출(예상·지출일자·분류·결제수단)이 다음 달에도 그대로 이어지도록 합니다. */
  function previousFixedMonth(months, ym) {
    var map = (months && typeof months === 'object') ? months : {};
    var keys = Object.keys(map).filter(function (k) { return isYM(k) && k < ym; }).sort();
    for (var i = keys.length - 1; i >= 0; i--) {
      var m = map[keys[i]];
      var has = m && Array.isArray(m.fixedGroups) && m.fixedGroups.some(function (g) {
        return g && Array.isArray(g.items) && g.items.length > 0;
      });
      if (has) return m;
    }
    return null;
  }

  /* 내역 입력에서 ‘매달 나가는 고정지출에도 등록’을 체크했을 때 부르는 함수.
     - 이번 달: 고른 그룹(없으면 만듦)에 항목을 넣습니다. 같은 이름·같은 금액 항목이 있으면
       예상(예산)은 그대로 두고 비어 있을 때만 이번 금액으로 채우며, 실지출·지출일자를 맞춥니다.
       금액이 다르면 별도 항목으로 넣습니다(v1.6.17).
     - 이미 만들어 둔 다음 달들: 같은 이름 그룹이 있으면 그 그룹에도 항목을 넣어(실지출 0)
       다음 달부터도 같은 지출일자로 이어지게 합니다. 없던 그룹은 다음 달에 만들지 않습니다.
     반환: { ym, group, item, months: [반영한 달], created } */
  /* 내역 입력에서 ‘매달 나가는 고정지출에도 등록’을 챌 때 부릅니다.
     입력한 달(ym)에는 그룹이 없으면 만들고, 그 뒤에 이미 열려 있는 달에도
     같은 이름의 그룹이 없으면 만들어 항목을 이어 줍니다(v1.6.14).
     뒤 달의 항목은 예상만 넣고 실지출은 0으로 둡니다.
     같은 이름이라도 금액이 다르면 별도 항목으로 넣습니다(v1.6.17). */
  function registerFixedFromTx(months, opts) {
    var o = opts || {};
    var map = (months && typeof months === 'object') ? months : {};
    var ym = isYM(o.ym) ? o.ym : todayStr().slice(0, 7);
    var groupName = String(o.groupName == null ? '' : o.groupName).trim() || FIXED_CATEGORY;
    var name = String(o.name == null ? '' : o.name).trim() || '고정지출';
    var amount = Math.abs(round(o.amount));
    var day = normalizeFixedDay(o.day);
    var method = String(o.method == null ? '' : o.method);
    var category = String(o.category || FIXED_CATEGORY);
    var touched = [];
    var created = false;

    function apply(month, isCurrent) {
      if (!month || typeof month !== 'object') return false;
      var groups = Array.isArray(month.fixedGroups) ? month.fixedGroups : (month.fixedGroups = []);
      var g = null;
      groups.forEach(function (x) {
        if (!g && x && String(x.name == null ? '' : x.name).trim() === groupName) g = x;
      });
      if (!g) {
        /* 뒤 달에도 그룹이 없으면 만들어서 이어 줍니다(11월에 등록한 고정지출이 12월에 비치지 않도록) */
        g = { id: uid('g'), name: groupName, items: [] };
        groups.push(g);
      }
      if (!Array.isArray(g.items)) g.items = [];
      /* v1.6.17 — 같은 이름(예: 교육 · 교원)이어도 금액이 다른 여러 건을 각각 따로 넣습니다.
         예전에는 이름만 같으면 첫 항목을 찾아 금액을 덮어써서, 이미 실지출이 채워진
         ‘교원 84,000’이 있는 달에 ‘교원 78,150’을 넣으면 아무 일도 일어나지 않았습니다.
         재사용 조건:
         - 입력한 달: 아직 실지출이 비어 있는 항목(앞 달에서 넘어온 미납 슬롯) 또는
           같은 금액으로 이미 들어간 항목(같은 내역을 다시 저장·중복 클릭)만 재사용
         - 이미 열려 있는 다음 달: 같은 이름·같은 예상금액 항목만 재사용
         맞는 항목이 없으면 새 항목(uid('i'))으로 추가합니다. */
      var it = null;
      g.items.forEach(function (x) {
        if (it || !x) return;
        if (String(x.name == null ? '' : x.name).trim() !== name) return;
        if (isCurrent) {
          if (!num(x.actual) || num(x.actual) === amount) it = x;
        } else if (num(x.expected) === amount) {
          it = x;
        }
      });
      if (it) {
        if (isCurrent) {
          if (!num(it.expected)) it.expected = amount;
          /* forceActual — 이미 있던 항목의 실지출도 이번 금액으로 맞춥니다(내역을 고쳐서 옮길 때) */
          if (!num(it.actual) || o.forceActual) it.actual = amount;
          if (day) it.day = day;
          if (method) it.method = method;
          if (!it.category) it.category = category;
        }
        return true;
      }
      it = {
        id: uid('i'),
        name: name,
        expected: amount,
        actual: isCurrent ? amount : 0,
        category: category,
        kind: 'fixed',
        day: day,
        method: method
      };
      g.items.push(it);
      if (isCurrent) created = true;
      return true;
    }

    if (apply(map[ym], true)) touched.push(ym);
    Object.keys(map).sort().forEach(function (k) {
      if (!isYM(k) || k <= ym) return;
      var m = map[k];
      /* 이미 열려 있는 앞으로의 달에만 이어 줍니다(아직 없는 달을 새로 만들지는 않음) */
      if (!m || typeof m !== 'object') return;
      if (apply(m, false)) touched.push(k);
    });
    return { ym: ym, group: groupName, item: name, months: touched, created: created };
  }

  /* ---------------------------------------------------------------- 샘플 데이터 */
  /* 나영님 고정지출 표의 '항목 구조'를 기본 템플릿으로 옮기되,
     실제 금액은 예시용으로 1,000원 단위 반올림한 값입니다(민감정보·계좌번호 없음). */
  var SAMPLE_GROUPS = [
    {
      name: '국민카드', items: [
        ['애플 빨간펜', 461000, 461000, '교육', 'fixed', 1],
        ['폰3+TV+인터넷', 270000, 273000, '통신', 'fixed', 4],
        ['정수기', 20000, 10000, '주거·공과금', 'fixed', 10],
        ['보험(애플+여보메리츠)', 213000, 213000, '보험', 'fixed', 1],
        ['전기+가스', 400000, 262000, '주거·공과금', 'fixed', 15],
        ['쏘렌토 KIA 어플', 6000, 6000, '교통', 'fixed', 5]
      ]
    },
    {
      name: '현대카드', items: [
        ['현대 심상당', 0, 29000, '의료', 'fixed', 12],
        ['여보 약값+병원비', 11000, 40000, '의료', 'fixed', 12],
        ['월간 과자팩', 11000, 11000, '식비', 'fixed', 20]
      ]
    },
    {
      name: '롯데카드', items: [
        ['다온이 침대+책', 70000, 61000, '교육', 'fixed', 3],
        ['다온이 옷+지훈이 후드', 76000, 76000, '의류·미용', 'fixed', 3],
        ['교원', 50000, 50000, '교육', 'fixed', 3]
      ]
    },
    {
      name: '신한카드', items: [
        ['임대료', 150000, 150000, '주거·공과금', 'fixed', 3],
        ['다온이 방과후', 120000, 40000, '교육', 'fixed', 3],
        ['넷플릭스', 22000, 17000, '여가', 'fixed', 3],
        ['디즈니+', 7000, 7000, '여가', 'fixed', 3],
        ['쿠팡 멤버십', 8000, 5000, '여가', 'fixed', 3],
        ['카카오모빌리티', 6000, 6000, '교통', 'fixed', 3]
      ]
    },
    {
      name: '국민은행·보험대출', items: [
        ['보험대출', 180000, 180000, '보험', 'fixed', 25],
        ['우체국보험', 175000, 175000, '보험', 'fixed', 25],
        ['삼성보험', 150000, 150000, '보험', 'fixed', 25],
        ['지훈이 방과후', 120000, 120000, '교육', 'fixed', 25]
      ]
    },
    {
      name: '농협7020', items: [
        ['다온이 체육관리', 170000, 170000, '교육', 'fixed', 26],
        ['다온이 미술학원비', 150000, 150000, '교육', 'fixed', 26]
      ]
    },
    {
      name: '나영국민', items: [
        ['지훈이 학원비', 320000, 150000, '교육', 'fixed', 26]
      ]
    },
    {
      name: '주유·관리비·모임비·저축', items: [
        ['주유', 100000, 98000, '교통', 'fixed', 6],
        ['관리비', 100000, 100000, '주거·공과금', 'fixed', 5],
        ['여행모임비', 50000, 50000, '여가', 'fixed', 8],
        ['내모임', 10000, 10000, '여가', 'fixed', 8],
        ['저축', 600000, 600000, '저축', 'saving', 25]
      ]
    },
    {
      name: '용돈·경조사·미용·청년도약·학자금', items: [
        ['여보 용돈', 100000, 100000, '기타', 'fixed', 25],
        ['내 용돈', 70000, 70000, '기타', 'fixed', 25],
        ['지훈이 용돈', 43000, 43000, '기타', 'fixed', 25],
        ['다온이 용돈', 17000, 17000, '기타', 'fixed', 25],
        ['경조사+여행', 250000, 250000, '경조사', 'fixed', 15],
        ['미용', 50000, 50000, '의류·미용', 'fixed', 20],
        ['청년도약계좌', 500000, 500000, '저축', 'saving', 25],
        ['학자금 대출', 30000, 30000, '교육', 'fixed', 25]
      ]
    }
  ];

  function sampleGroups(mode) {
    var gi = 0;
    return SAMPLE_GROUPS.map(function (g) {
      gi += 1;
      var ii = 0;
      return {
        id: 'sample-g' + gi,
        name: g.name,
        items: g.items.map(function (row) {
          ii += 1;
          var expected = row[1];
          var actual = mode === 'past' ? (expected > 0 ? expected : row[2]) : row[2];
          return {
            id: 'sample-g' + gi + '-i' + ii,
            name: row[0],
            expected: expected,
            actual: actual,
            category: row[3],
            kind: row[4] === 'saving' ? 'saving' : 'fixed',
            day: row[5] || 0,
            method: g.name
          };
        })
      };
    });
  }

  function sampleTxs(ym, kind) {
    var vars = {
      '2026-12': [
        ['01', '식비', '하나로마트 (식재료)', 32000, '국민카드'],
        ['01', '생필품', '하나로마트 (생필품)', 18000, '국민카드'],
        ['02', '식비', '김밥천국', 9000, '현금'],
        ['04', '식비', '배달 야식', 24500, '카카오페이'],
        ['07', '생필품', '세탁세제·주방세제', 21500, '쿠팡'],
        ['09', '식비', '점심', 12000, '국민카드'],
        ['12', '의류·미용', '다온이 양말', 12000, '롯데카드'],
        ['14', '여가', '아이들 영화', 26000, '현대카드'],
        ['17', '교통', '주유', 30000, '국민카드'],
        ['22', '식비', '외식', 18000, '신한카드']
      ],
      '2026-11': [
        ['03', '식비', '하나로마트', 36500, '국민카드'],
        ['06', '생필품', '생활용품', 24000, '쿠팡'],
        ['12', '식비', '외식', 45000, '신한카드'],
        ['18', '교통', '주유', 58000, '국민카드'],
        ['24', '식비', '배달', 21000, '카카오페이']
      ],
      '2026-10': [
        ['02', '식비', '하나로마트', 41000, '국민카드'],
        ['09', '생필품', '생활용품', 27500, '쿠팡'],
        ['16', '여가', '나들이', 62000, '신한카드'],
        ['21', '식비', '외식', 39000, '국민카드']
      ]
    };
    var list = (vars[ym] || []).map(function (r, i) {
      return {
        id: 'sample-tx-' + ym + '-' + i,
        date: ym + '-' + r[0],
        type: 'expense',
        category: r[1],
        memo: r[2],
        amount: r[3],
        method: r[4],
        source: 'sample'
      };
    });
    if (kind !== 'no-income') {
      var monthName = Number(String(ym).slice(5, 7));
      list.unshift({
        id: 'sample-income-' + ym,
        date: ym + '-01',
        type: 'income',
        category: '급여',
        memo: monthName + '월 월급',
        amount: 5000000,
        method: '급여통장',
        source: 'sample'
      });
    }
    return list;
  }

  var SAMPLE_ASSETS = {
    '2026-10': { deposit: 4300000, savings: 800000, invest: 600000, debt: 220000 },
    '2026-11': { deposit: 4600000, savings: 1000000, invest: 700000, debt: 200000 },
    '2026-12': { deposit: 5000000, savings: 1200000, invest: 850000, debt: 180000 }
  };

  function sampleState() {
    var state = normalizeState({
      version: VERSION,
      theme: 'mint',
      settings: defaultSettings(),
      months: {},
      accounts: [
        {
          id: 'acc-living', name: '생활비 통장', opening: 500000, entries: [
            { id: 'e1', date: '2026-12-01', memo: '월급 이체', amount: 300000 },
            { id: 'e2', date: '2026-12-03', memo: '장보기', amount: -120000 },
            { id: 'e3', date: '2026-12-07', memo: '마트', amount: -41500 }
          ]
        },
        {
          id: 'acc-fixed', name: '고정지출 통장', opening: 1000000, entries: [
            { id: 'e4', date: '2026-12-01', memo: '월급 이체', amount: 1500000 },
            { id: 'e5', date: '2026-12-25', memo: '자동이체 묶음', amount: -1450000 }
          ]
        },
        {
          id: 'acc-emergency', name: '비상금 통장', opening: 2000000, entries: [
            { id: 'e6', date: '2026-12-02', memo: '비상금 적립', amount: 200000 }
          ]
        },
        {
          id: 'acc-travel', name: '여행 통장', opening: 300000, entries: [
            { id: 'e7', date: '2026-12-08', memo: '여행 적립', amount: 100000 }
          ]
        }
      ]
    });

    ['2026-10', '2026-11', '2026-12'].forEach(function (ym) {
      state.months[ym] = normalizeMonth(ym, {
        ym: ym,
        salary: 5000000,
        fixedGroups: sampleGroups('current'),
        txs: sampleTxs(ym),
        assets: SAMPLE_ASSETS[ym]
      });
    });
    return state;
  }

  /* 카드/통장 분류(그룹) 이름만 남긴 빈 그룹 목록 — 데이터 비우기용 */
  function emptyCardGroups() {
    return SAMPLE_GROUPS.map(function (g, i) {
      return {
        id: 'group-' + (i + 1),
        name: g.name,
        items: []
      };
    });
  }

  /* 카드/통장 분류만 남기고 가계부 데이터를 비웁니다.
     테마와 설정(클라우드 연결 정보·Gemini 키·AI 제공자 등)은 그대로 보존합니다. */
  function clearDataKeepCards(prevState, ym) {
    var prev = (prevState && typeof prevState === 'object') ? prevState : {};
    var targetYm = isYM(ym) ? ym : todayStr().slice(0, 7);
    var settings = Object.assign(defaultSettings(), prev.settings || {});
    settings.cloud = normalizeCloudSettings(prev.settings && prev.settings.cloud);
    settings.defaultSalary = 0;
    var months = {};
    months[targetYm] = normalizeMonth(targetYm, {
      ym: targetYm,
      salary: 0,
      fixedGroups: emptyCardGroups(),
      txs: [],
      assets: { deposit: 0, savings: 0, invest: 0, debt: 0 }
    });
    return normalizeState({
      version: VERSION,
      theme: THEMES.indexOf(prev.theme) >= 0 ? prev.theme : 'mint',
      settings: settings,
      months: months,
      accounts: []
    });
  }

  /* 이번 달만 남기고 고정지출 '예상'만 남깁니다.
     - 이번 달에 항목이 있으면 그 구조(이름·예상·분류·결제일·수단)를 그대로 두고 실지출(actual)만 0으로
     - 항목이 하나도 없으면 샘플 고정지출 구조의 예상 금액으로 채웁니다(actual은 0)
     - 지난달 이전 기록, 수입·지출 내역, 월급, 예비비·자산은 모두 비우고
       테마·설정(Gemini 키·AI 제공자·클라우드 연결 정보)은 그대로 보존합니다. */
  function resetKeepFixedExpected(prevState, ym) {
    var prev = (prevState && typeof prevState === 'object') ? prevState : {};
    var targetYm = isYM(ym) ? ym : todayStr().slice(0, 7);
    var settings = Object.assign(defaultSettings(), prev.settings || {});
    settings.cloud = normalizeCloudSettings(prev.settings && prev.settings.cloud);
    settings.defaultSalary = 0;

    var prevMonth = prev.months && prev.months[targetYm];
    var prevGroups = (prevMonth && Array.isArray(prevMonth.fixedGroups)) ? prevMonth.fixedGroups : [];
    var hasItems = prevGroups.some(function (g) {
      return g && Array.isArray(g.items) && g.items.length > 0;
    });

    function expectedOnly(groups) {
      return groups.map(function (g, gi) {
        var ng = normalizeGroup(g, gi);
        return {
          id: ng.id,
          name: ng.name,
          items: ng.items.map(function (it) {
            return {
              id: it.id,
              name: it.name,
              expected: it.expected,
              actual: 0,
              category: it.category,
              kind: it.kind,
              day: it.day,
              method: it.method
            };
          })
        };
      });
    }

    var groups = hasItems ? expectedOnly(prevGroups) : expectedOnly(sampleGroups('current'));

    var months = {};
    months[targetYm] = normalizeMonth(targetYm, {
      ym: targetYm,
      salary: 0,
      fixedGroups: groups,
      txs: [],
      assets: { deposit: 0, savings: 0, invest: 0, debt: 0 }
    });

    return normalizeState({
      version: VERSION,
      theme: THEMES.indexOf(prev.theme) >= 0 ? prev.theme : 'mint',
      settings: settings,
      months: months,
      accounts: []
    });
  }

  /* ---------------------------------------------------------------- 내보내기 */
  var API = {
    VERSION: VERSION,
    THEMES: THEMES,
    EXPENSE_CATEGORIES: EXPENSE_CATEGORIES,
    INCOME_CATEGORIES: INCOME_CATEGORIES,
    DEFAULT_EXPENSE_CATEGORY: DEFAULT_EXPENSE_CATEGORY,
    DEFAULT_INCOME_CATEGORY: DEFAULT_INCOME_CATEGORY,
    RESERVED_CATEGORIES: RESERVED_CATEGORIES,
    CATEGORY_NAME_MAX: CATEGORY_NAME_MAX,
    defaultExpenseCategories: defaultExpenseCategories,
    defaultIncomeCategories: defaultIncomeCategories,
    normalizeCategoryName: normalizeCategoryName,
    normalizeCategoryList: normalizeCategoryList,
    getExpenseCategories: getExpenseCategories,
    getIncomeCategories: getIncomeCategories,
    addCategory: addCategory,
    removeCategory: removeCategory,
    moveCategory: moveCategory,
    renameCategory: renameCategory,
    renameCategoryRecords: renameCategoryRecords,
    moveCategoryTo: moveCategoryTo,
    moveAccountTo: moveAccountTo,
    FIXED_CATEGORY: FIXED_CATEGORY,
    TX_TYPES: TX_TYPES, TRANSFER_CATEGORY: TRANSFER_CATEGORY,
    ACCOUNT_KINDS: ACCOUNT_KINDS, ACCOUNT_KIND_LABEL: ACCOUNT_KIND_LABEL,
    normalizeAccountKind: normalizeAccountKind, accountKindLabel: accountKindLabel,
    moveAccount: moveAccount,
    normalizeAdjustments: normalizeAdjustments, normalizePrepayments: normalizePrepayments,
    TRANSFER_PLAN_STATUS: TRANSFER_PLAN_STATUS, TRANSFER_PLAN_LABEL: TRANSFER_PLAN_LABEL,
    normalizeTransferPlanStatus: normalizeTransferPlanStatus, transferPlanLabel: transferPlanLabel,
    normalizeRecurringTransfers: normalizeRecurringTransfers, normalizeTransferPlans: normalizeTransferPlans,
    transferPlanId: transferPlanId, recurringRuleApplies: recurringRuleApplies,
    recurringTransferDate: recurringTransferDate, recurringDayLabel: recurringDayLabel,
    transferPlanFromRule: transferPlanFromRule, ensureTransferPlans: ensureTransferPlans,
    backfillTransferPlans: backfillTransferPlans, removeRecurringRule: removeRecurringRule,
    transferPlansOf: transferPlansOf,
    completeTransferPlan: completeTransferPlan, reopenTransferPlan: reopenTransferPlan,
    cardAdjustTotal: cardAdjustTotal, cardPrepayTotal: cardPrepayTotal,
    bankPrepayments: bankPrepayments, prepayNet: prepayNet, cardBill: cardBill,
    installmentGroups: installmentGroups, installmentSummary: installmentSummary,
    accountTransfers: accountTransfers, transferNet: transferNet,
    cardUsage: cardUsage, cardUsageDetail: cardUsageDetail, cardNameOf: cardNameOf, cardMatchKey: cardMatchKey,
    accountIncomes: accountIncomes, incomeNet: incomeNet, accountMoves: accountMoves,
    accountExpenses: accountExpenses, expenseNet: expenseNet, methodMatchesAccount: methodMatchesAccount,
    INSTALLMENT_MONTHS: INSTALLMENT_MONTHS,
    INSTALLMENT_MIN: INSTALLMENT_MIN, INSTALLMENT_MAX: INSTALLMENT_MAX,
    instMonths: instMonths, instAmounts: instAmounts, instLabel: instLabel,
    CARD_BILLING_CARDS: CARD_BILLING_CARDS, CARD_NAME_MAX: CARD_NAME_MAX,
    normalizeCardName: normalizeCardName, billingCardNames: billingCardNames,
    isDefaultBillingCard: isDefaultBillingCard,
    normalizeCardBillingDays: normalizeCardBillingDays,
    addCardBillingDay: addCardBillingDay, removeCardBillingDay: removeCardBillingDay,
    billingCardKey: billingCardKey,
    billingDayFor: billingDayFor, instDates: instDates,
    QUICK_CATEGORIES: QUICK_CATEGORIES, QUICK_METHODS: QUICK_METHODS, QUICK_AMOUNTS: QUICK_AMOUNTS,
    quickCategory: quickCategory, quickPresetFor: quickPresetFor, matchMethodName: matchMethodName, addQuickExpense: addQuickExpense,
    num: num, sumExpr: sumExpr, round: round, won: won, wonUnit: wonUnit, pad2: pad2,
    ymKey: ymKey, parseYM: parseYM, isYM: isYM, daysInMonth: daysInMonth,
    addMonths: addMonths, prevYM: prevYM, nextYM: nextYM,
    dateStr: dateStr, weekdayOf: weekdayOf, todayStr: todayStr,
    uid: uid,
    defaultSettings: defaultSettings,
    defaultCloud: defaultCloud, normalizeCloudSettings: normalizeCloudSettings,
    CLOUD_CONFIG_KEYS: CLOUD_CONFIG_KEYS,
    normalizeState: normalizeState, normalizeMonth: normalizeMonth,
    exportState: exportState, importState: importState, stripApiKeys: stripApiKeys,
    emptyMonth: emptyMonth,
    fixedTotals: fixedTotals, savingTotal: savingTotal, savingsTransferTotal: savingsTransferTotal,
    monthSummary: monthSummary, categoryBreakdown: categoryBreakdown,
    calendarMonth: calendarMonth, noSpendDays: noSpendDays,
    annualSummary: annualSummary,
    accountBalance: accountBalance, accountsTotal: accountsTotal,
    accountSeries: accountSeries, netWorth: netWorth, assetSeries: assetSeries,
    groupReceiptItems: groupReceiptItems, receiptCheck: receiptCheck,
    addReceiptRows: addReceiptRows, applyReceiptSplit: applyReceiptSplit,
    DEFAULT_GEMINI_MODEL: DEFAULT_GEMINI_MODEL,
    GEMINI_MODEL_CANDIDATES: GEMINI_MODEL_CANDIDATES,
    normalizeGeminiModel: normalizeGeminiModel, geminiModelsToTry: geminiModelsToTry,
    isModelUnavailableError: isModelUnavailableError, tryGeminiModels: tryGeminiModels,
    inferCategoryFromStore: inferCategoryFromStore,
    extractJson: extractJson, parseReceiptPayload: parseReceiptPayload,
    normalizeReceiptItem: normalizeReceiptItem,
    receiptRowsFromItems: receiptRowsFromItems,
    copyFixedStructure: copyFixedStructure,
    previousFixedMonth: previousFixedMonth,
    registerFixedFromTx: registerFixedFromTx,
    normalizeFixedDay: normalizeFixedDay,
    FIXED_SORTS: FIXED_SORTS, FIXED_SORT_LABEL: FIXED_SORT_LABEL,
    fixedSortMode: fixedSortMode, fixedSortDay: fixedSortDay,
    fixedSortCompare: fixedSortCompare, fixedSortItems: fixedSortItems,
    fixedDayLabel: fixedDayLabel,
    fixedDayOfMonth: fixedDayOfMonth,
    emptyCardGroups: emptyCardGroups,
    clearDataKeepCards: clearDataKeepCards,
    resetKeepFixedExpected: resetKeepFixedExpected,
    DEFAULT_LIVING_CATEGORIES: DEFAULT_LIVING_CATEGORIES,
    DEFAULT_CARD_BANK_NAMES: DEFAULT_CARD_BANK_NAMES,
    AUTO_TRANSFER_EXCLUDED_CATEGORIES: AUTO_TRANSFER_EXCLUDED_CATEGORIES,
    defaultLivingBudget: defaultLivingBudget,
    normalizeLivingBudget: normalizeLivingBudget,
    defaultHousingGoal: defaultHousingGoal,
    normalizeHousingGoal: normalizeHousingGoal,
    housingGoalProgress: housingGoalProgress,
    isKoreanHoliday: isKoreanHoliday,
    isWeightedDay: isWeightedDay,
    findLivingBank: findLivingBank,
    livingExpenseStats: livingExpenseStats,
    livingDailyPlan: livingDailyPlan,
    txEffectiveYm: txEffectiveYm,
    effectiveMonth: effectiveMonth,
    appliesToLivingBudget: appliesToLivingBudget,
    pendingAutoTransfers: pendingAutoTransfers,
    pendingOutTotal: pendingOutTotal,
    defaultAccountIncludeInSavings: defaultAccountIncludeInSavings,
    isSavingsAccount: isSavingsAccount,
    savingsAccountsTotal: savingsAccountsTotal,
    cardBrandOf: cardBrandOf,
    knownCardBrands: knownCardBrands,
    cardOutBankId: cardOutBankId,
    autoTransferSpec: autoTransferSpec,
    syncAutoTransfer: syncAutoTransfer,
    removeAutoTransfer: removeAutoTransfer,
    mergeAccounts: mergeAccounts,
    splitRecurringTransfer: splitRecurringTransfer,
    accountBalanceBreakdown: accountBalanceBreakdown,
    accountCheck: accountCheck,
    accountRefunds: accountRefunds,
    refundNet: refundNet,
    accountSince: accountSince,
    sampleState: sampleState
  };
  return API;
});
