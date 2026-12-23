/*!
 * soso-ledger · app.js
 * 화면 렌더링, 입력, AI 영수증 분석, 백업, PWA 등록.
 */
(function () {
  'use strict';

  var C = window.SosoCore;
  var CL = window.SosoCloud || null;
  /* 설정 화면에 보이는 앱 버전 — sw.js 의 CACHE_NAME 과 함께 올립니다. */
  var APP_VERSION = '1.9.4';
  var STORE_KEY = 'soso-ledger:data:v1';
  var UI_KEY = 'soso-ledger:ui:v1';
  /* 동기화 기기 ID·마지막 동기화 시각은 '데이터'가 아니라 기기 정보라 따로 둡니다(클라우드로 나가지 않음) */
  var SYNC_KEY = 'soso-ledger:sync:v1';
  /* 자동으로 한쪽 기록을 덮어쓰기 직전에 둔 직전 기록(최신 한 개만) */
  var AUTO_BACKUP_KEY = 'soso-ledger-auto-backup';
  /* 영수증 사진 선택 창(카메라·앨범)을 다녀오는 동안의 상태 — 페이지가 새로 열려도 살아남도록 sessionStorage */
  var PICK_KEY = 'soso-ledger:pick:v1';
  var pickPending = null, pickReturnTimer = null;

  var TABS = [
    { id: 'monthly', label: '월별 가계부' },
    { id: 'fixed', label: '고정지출' },
    { id: 'annual', label: '연간 통합' },
    { id: 'calendar', label: '캘린더' },
    { id: 'reserve', label: '통장' },
    { id: 'assets', label: '자산관리' },
    { id: 'card', label: '카드' }
  ];

  var THEME_NAME = { mint: 'Mint', gray: 'Gray', pink: 'Pink', chiikawa: '치이카와' };
  var PALETTES = {
    mint: ['#0f9d74', '#34c39f', '#8ad9c2', '#d7b25a', '#4a90e2', '#9b8cf0', '#e07a5f'],
    gray: ['#5b6470', '#7f8a99', '#a9b2bf', '#c9ab63', '#6f93bb', '#9b8cf0', '#c98474'],
    pink: ['#e0648b', '#ef8ba9', '#f7bccb', '#d9ae57', '#7f9bd6', '#a98fd6', '#6cb6a4']
  };

  var state, ui, deferredPrompt = null;

  /* 클라우드 동기화 상태: local(로컬만) / connecting(연결 중) / live(실시간) / error(오류) */
  var syncEngine = null, syncStatus = 'local', syncDetail = '';
  var syncMetaCache = null, remoteToastAt = 0, renderSyncPending = false, syncRetryAt = 0;
  var syncGen = 0;   /* 연결 시도 세대 — 늦게 끝난 이전 시도의 상태 변경을 걸러 냅니다 */
  var CONNECT_TIMEOUT_MS = 15000;

  /* ================================================================ 유틸 */
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function palette() { return PALETTES[state.theme] || PALETTES.mint; }

  /* 설정에서 추가·삭제한 카테고리 목록 (v1.6.15) — 화면 모든 곳이 이 두 함수를 씁니다. */
  function expenseCategories() { return C.getExpenseCategories(state); }
  function incomeCategories() { return C.getIncomeCategories(state); }
  /* 새 내역의 기본 카테고리 — 식비가 목록에 있으면 식비, 아니면 첫 카테고리 */
  function defaultExpenseCategory() {
    var list = expenseCategories();
    return list.indexOf('식비') >= 0 ? '식비' : (list[0] || C.DEFAULT_EXPENSE_CATEGORY);
  }

  /* 내역·고정지출에 이미 적힌 카테고리 중 목록에서 지워진 이름 — 필터·화면에서 빠지지 않게 뒤에 붙입니다. */
  function categoriesInUse(list, m) {
    var out = (list || []).slice();
    var month = m || monthOf(ui.ym);
    ((month && month.txs) || []).forEach(function (t) {
      var c = t && t.type !== 'transfer' && t.category ? String(t.category) : '';
      if (c && out.indexOf(c) < 0) out.push(c);
    });
    ((month && month.fixedGroups) || []).forEach(function (g) {
      (g.items || []).forEach(function (it) {
        var c = it ? fixedCategoryName(it) : '';
        if (c && out.indexOf(c) < 0) out.push(c);
      });
    });
    return out;
  }

  function pctText(v, digits) {
    var d = digits === undefined ? 0 : digits;
    return (Math.round(v * Math.pow(10, d)) / Math.pow(10, d)).toFixed(d) + '%';
  }
  function pctLabel(v) { return v > 0 && v < 10 ? pctText(v, 1) : pctText(v, 0); }
  function bytesToSize(n) { return n > 1024 * 1024 ? (n / 1048576).toFixed(1) + 'MB' : Math.round(n / 1024) + 'KB'; }

  /* 모바일 달력용 아주 짧은 표기: 5,000,000 -> 500만 / 673,000 -> 67만 / 9,000 -> 9,000 */
  function compactWon(n) {
    var v = Math.round(Math.abs(n));
    if (v >= 100000000) return (v / 100000000).toFixed(1).replace(/\.0$/, '') + '억';
    if (v >= 1000000) return Math.round(v / 10000) + '만';
    if (v >= 100000) return (v / 10000).toFixed(0) + '만';
    if (v >= 10000) return (v / 10000).toFixed(1).replace(/\.0$/, '') + '만';
    return C.won(v);
  }

  function calLine(kind, amount) {
    var label = kind === 'income' ? '수입' : kind === 'fixed' ? '고정' : '변동';
    var shortLabel = kind === 'income' ? '수' : kind === 'fixed' ? '고' : '변';
    var signed = kind === 'income' ? amount : -amount;
    var sign = signed >= 0 ? '+' : '-';
    var absAmt = Math.abs(signed);
    return '<span class="cal-line ' + kind + '" title="' + label + ' ' + C.wonUnit(amount) + '">' +
      '<span class="cl-lbl">' + label + '</span><span class="cl-lbl-s">' + shortLabel + '</span><span class="cal-sp"> </span>' +
      '<span class="cl-full">' + sign + C.won(absAmt) + '</span>' +
      '<span class="cl-short">' + sign + compactWon(absAmt) + '</span></span>';
  }

  var toastTimer = null;
  function toast(msg, ms) {
    var el = document.getElementById('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove('show'); }, ms || 2400);
  }

  /* ================================================================ 저장소 */
  function loadState() {
    var raw = null;
    try { raw = localStorage.getItem(STORE_KEY); } catch (e) { raw = null; }
    if (!raw) {
      var seeded = C.sampleState();
      persist(seeded, { auto: true });
      return seeded;
    }
    try {
      var parsed = JSON.parse(raw);
      var next = C.normalizeState(parsed);
      /* 카테고리 관리(v1.6.15) 이전 기록 — 기본 목록(구독 포함)을 한 번 저장해 둡니다.
         한 번 저장된 뒤에는 사용자가 지운 카테고리를 다시 넣지 않습니다. */
      var hadCats = !!(parsed && parsed.settings &&
        Array.isArray(parsed.settings.expenseCategories) && Array.isArray(parsed.settings.incomeCategories));
      if (!hadCats) persist(next, { auto: true });
      return next;
    } catch (e) {
      toast('저장된 데이터를 읽지 못해 예시 데이터로 시작합니다');
      var s = C.sampleState();
      persist(s, { auto: true });
      return s;
    }
  }

  /* persist(next, opts)
     opts.auto = 앱이 스스로 만든 저장(빈 달 자동 생성·예시 데이터·원격 적용 등).
     그때는 “이 기기가 사용자 기록을 바꾼 시각”(localChangedAt)을 올리지 않습니다.
     올리면 앱을 열기만 해도 이 기기가 항상 최신으로 판정되어 클라우드 최신 기록을 못 받습니다. */
  function persist(next, opts) {
    if (next) state = next;
    var auto = !!(opts && opts.auto);
    try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); }
    catch (e) { toast('저장 공간이 부족합니다. 백업 후 정리해 주세요'); }
    if (!auto && (!syncEngine || !syncEngine.isApplying())) {
      saveSyncMeta({ localChangedAt: Date.now() });
    }
    /* 저장은 항상 이 기기에 먼저. 연결돼 있으면 Firestore에도 이어서 씁니다.
       원격 스냅샷을 적용하는 중에는 엔진이 스스로 걸러 냅니다(무한 루프 방지). */
    if (syncEngine) syncEngine.schedule();
  }

  function saveUI() {
    try {
      localStorage.setItem(UI_KEY, JSON.stringify({
        tab: ui.tab, ym: ui.ym, year: ui.year, fixedView: ui.fixedView, fixedSort: ui.fixedSort,
        quickMethod: ui.quick ? ui.quick.method : '',
        quickMethodCustom: ui.quick ? (ui.quick.methodCustom || '') : '',
        quickMethodCustomOn: ui.quick ? !!ui.quick.customOn : false,
        quickCategory: ui.quick ? ui.quick.category : ''
      }));
    } catch (e) { /* noop */ }
  }

  function ensureMonth(ym) {
    var fresh = false;
    if (!state.months[ym]) {
      var prev = state.months[C.addMonths(ym, -1)];
      var salary = prev ? prev.salary : (C.num(state.settings.defaultSalary) || 0);
      var month = C.emptyMonth(ym, salary);
      /* 매달 나가는 고정지출은 다음 달에도 그대로 이어집니다 —
         바로 앞 달(없으면 항목이 있는 가장 가까운 앞 달)의 구조를 실지출 0으로 복사합니다.
         지출 일자(day)도 함께 복사되어 캘린더·고정지출 탭에 같은 날로 표시됩니다. */
      var carry = C.previousFixedMonth(state.months, ym);
      if (carry) month = C.copyFixedStructure(carry, month, 'replace');
      state.months[ym] = month;
      fresh = true;
    }
    /* 매달 반복 이체(v1.7.1) — 그 달이 처음 열릴 때, 또는 반복 규칙이 생겼을 때
       그 달의 ‘이체 예정(☐)’ 줄을 자동으로 만들어 둡니다.
       예정은 통장 잔액에 반영하지 않고, 체크해야 실제 이체 내역이 생깁니다. */
    var added = C.ensureTransferPlans(state.months[ym], state.recurringTransfers || [], ym);
    if (fresh || added) persist(null, { auto: true });   /* 사용자가 고친 게 아니라 화면을 그리려고 만든 빈 달·예정 줄 */
    return state.months[ym];
  }

  /* 불러오기·초기화 직후에는 기록이 있는 달로 이동한다 */
  function focusOnData() {
    var today = C.todayStr().slice(0, 7);
    var keys = Object.keys(state.months).sort();
    var ym = state.months[today] ? today : (keys.length ? keys[keys.length - 1] : today);
    ui.ym = ym;
    ui.year = Number(ym.slice(0, 4));
    ui.tab = 'monthly';
    ui.mode = 'normal';
    ui.filter = { q: '', type: 'all', cat: 'all', hideFixed: false };
  }

  function setMonth(month) {
    state.months[month.ym] = month;
    persist();
  }

  /* ================================================================ 시작 */
  function quickRequested() {
    try { return new URLSearchParams(location.search).get('quick') === '1'; }
    catch (e) { return /[?&]quick=1(&|$)/.test(location.search || ''); }
  }

  /* 앱 아이콘 꾹 누르기 → ‘영수증 바로 찍기’(manifest shortcuts, ?receipt=1).
     영수증 모달을 한 번 열고 주소에서 receipt=1 을 지워, 새로고침해도 또 열리지 않게 합니다. */
  function receiptRequested() {
    try { return new URLSearchParams(location.search).get('receipt') === '1'; }
    catch (e) { return /[?&]receipt=1(&|$)/.test(location.search || ''); }
  }

  function clearReceiptUrl() {
    try {
      var params = new URLSearchParams(location.search);
      params.delete('receipt');
      var qs = params.toString();
      history.replaceState(null, '', location.pathname + (qs ? '?' + qs : '') + location.hash);
    } catch (e) { /* file:// 등에서는 주소만 바뀌지 않고 동작에는 지장 없음 */ }
  }

  /* 빠른 입력의 결제수단 기본값 — 통장·카드 탭의 카드·통장 목록(txMethodOptions)과 맞춥니다.
     · 지난번에 고른 값이 목록에 있으면 그 값
     · 목록에 없는 이름이면 ‘직접 입력...’ 상태로 그 값을 살림
     · 저장된 값이 없으면 설정의 기본 결제수단(목록에 있을 때), 없으면 목록 첫 항목
     · 직접 입력을 골라 둔 상태(글자 없이)도 그대로 기억합니다 */
  function quickMethodDefault(savedUI) {
    var s = savedUI || {};
    var names = txMethodOptions().map(function (o) { return o.value; });
    var saved = String(s.quickMethod || '').trim();
    var savedCustom = String(s.quickMethodCustom || '').trim();
    if (s.quickMethodCustomOn) {
      var txt = savedCustom || saved;
      return { method: txt, methodCustom: txt, customOn: true };
    }
    if (saved) {
      var hit = C.matchMethodName(saved, names);
      if (hit) return { method: hit, methodCustom: '', customOn: false };
      return { method: saved, methodCustom: saved, customOn: true };
    }
    /* 설정의 기본 결제수단은 목록에 있을 때만 쓰고, 없으면 목록 첫 항목(카드→통장→현금) */
    var def = String(state.settings.defaultMethod || '').trim();
    if (def) {
      var defHit = C.matchMethodName(def, names);
      if (defHit) return { method: defHit, methodCustom: '', customOn: false };
    }
    var first = names.length ? names[0] : '';
    return { method: first, methodCustom: '', customOn: !first };
  }

  /* 영수증 모달의 처음 결제수단 — 설정 기본값이 목록에 있으면 그 값, 없으면 목록 첫 항목 */
  function defaultReceiptMethod() {
    var names = txMethodOptions().map(function (o) { return o.value; });
    var def = String(state.settings.defaultMethod || '').trim();
    var hit = C.matchMethodName(def, names);
    return hit || (names.length ? names[0] : '');
  }

  function quickDefaults(savedUI) {
    var s = savedUI || {};
    var dm = quickMethodDefault(savedUI);
    var chips = quickChips();
    var cat = chips.some(function (q) { return q.label === s.quickCategory; })
      ? s.quickCategory : (chips[0] ? chips[0].label : '식비');
    return { amount: 0, memo: '', category: cat, method: dm.method, methodCustom: dm.methodCustom, customOn: dm.customOn, inst: 1 };
  }

  /* ================================================================ 사진 선택 상태
     카메라 앱을 다녀오는 동안 안드로이드가 페이지를 새로 열면 고른 사진은 사라집니다.
     그때도 사용자가 '빠른 입력 화면으로 되돌아간 것처럼' 보이지 않도록, 선택 중이었는지를
     기억해 두었다가 돌아오면 영수증 모달을 다시 띄웁니다. */
  function markPickPending(kind) {
    pickPending = { kind: kind || 'file', at: Date.now() };
    if (pickReturnTimer) { clearTimeout(pickReturnTimer); pickReturnTimer = null; }
  }

  function clearPickPending() {
    pickPending = null;
    if (pickReturnTimer) { clearTimeout(pickReturnTimer); pickReturnTimer = null; }
    try { sessionStorage.removeItem(PICK_KEY); } catch (e) { /* noop */ }
  }

  /* 화면이 가려지는 순간(카메라 앱이 올라옴)에만 기록합니다 — 새로 열렸을 때 복구용 */
  function rememberPickForReload() {
    if (!pickPending) return;
    try { sessionStorage.setItem(PICK_KEY, JSON.stringify(pickPending)); } catch (e) { /* noop */ }
  }

  function storedPick() {
    var raw = null;
    try { raw = sessionStorage.getItem(PICK_KEY); } catch (e) { return null; }
    if (!raw) return null;
    var p = null;
    try { p = JSON.parse(raw); } catch (e) { p = null; }
    if (!p || !p.at || Date.now() - p.at > 10 * 60 * 1000) return null;
    return p;
  }

  function boot() {
    state = loadState();
    document.body.dataset.theme = state.theme;

    var savedUI = {};
    try { savedUI = JSON.parse(localStorage.getItem(UI_KEY) || '{}') || {}; } catch (e) { savedUI = {}; }
    var now = C.todayStr();
    var nowYM = now.slice(0, 7);
    var startYM = C.isYM(savedUI.ym) ? savedUI.ym : nowYM;
    ui = {
      /* v1.8.2 — 어느 탭에서 앱을 껐더라도 다시 열면 항상 '월별 가계부'로 시작합니다. */
      tab: 'monthly',
      ym: startYM,
      year: Number(savedUI.year) || Number(startYM.slice(0, 4)),
      mode: quickRequested() && !receiptRequested() ? 'quick' : 'normal',
      quick: quickDefaults(savedUI),
      filter: { q: '', type: 'all', cat: 'all', hideFixed: false },
      /* 고정지출 보기 방식 — 'group'(카테고리별, 저장 값은 예전 그대로) / 'method'(결제 수단별) */
      fixedView: savedUI.fixedView === 'method' ? 'method' : 'group',
      /* 고정지출 그룹 안 항목 정렬(v1.7.3) — 'name'(가나다순, 처음 열 때) / 'day'(지출일순) / 'input'(입력순) */
      fixedSort: savedUI.fixedSort == null ? 'name' : C.fixedSortMode(savedUI.fixedSort),
      receipt: null,
      dayDate: null,
      /* v1.9.0 — 통장 탭 기본 접힘: 반복 이체 카드·통장 카드(계좌별 펼침 상태) */
      rtOpen: false,
      accOpen: {},
      accAllOpen: false,
      /* v1.9.4 — 카드 탭의 할부 모아보기도 기본 접힘(헤더를 누르면 펼침).
         카드별 접힘/펼침은 통장과 같은 ui.accOpen[계좌 id]를 씁니다(카드 id와 통장 id는 서로 달라요). */
      instOpen: false,
      /* v1.9.1 — 생활비 일일 예산 카드는 기본 접힘(제목·오늘 남은 금액만 한 줄).
         화면을 새로 열면 다시 접히고, 같은 화면에서 펼쳤다면 그대로 둡니다(저장하지 않음). */
      livingCollapsed: true
    };

    buildTabs();
    bindGlobal();
    render();
    initLock();
    registerSW();
    setupInstall();
    initCloud();
    /* ?receipt=1 로 들어오면 영수증 모달을 바로 열어 ‘📷 카메라로 바로 찍기’가
       첫 화면에 보이게 합니다. (탭 없는 input 자동 클릭은 브라우저가 막을 수 있음) */
    if (receiptRequested()) {
      clearReceiptUrl();
      openReceiptModal();
    }
    /* 카메라·앨범을 다녀오는 사이 앱이 새로 열렸다면(안드로이드) 고른 사진은 사라집니다.
       아무 일도 없던 것처럼 빠른 입력 화면으로 돌아가지 않고, 영수증 모달을 다시 띄웁니다. */
    if (storedPick()) {
      clearPickPending();
      setTimeout(function () {
        if (document.getElementById('modalRoot').innerHTML) return;
        ui.receipt = emptyReceipt();
        ui.receipt.notice = '카메라에서 돌아왔어요. 사진을 다시 찍거나 골라 주세요.';
        renderReceiptModal();
        toast('사진을 다시 골라 주세요', 3200);
      }, 320);
    }
    if (ui.mode === 'quick' && !lockView.mode) {
      var qa = document.getElementById('quickAmount');
      if (qa) setTimeout(function () { qa.focus({ preventScroll: true }); }, 120);
    }

    window.addEventListener('beforeinstallprompt', function (e) {
      e.preventDefault();
      deferredPrompt = e;
    });
  }

  function buildTabs() {
    document.getElementById('tabs').innerHTML = TABS.map(function (t) {
      return '<button type="button" class="tab" role="tab" data-action="tab" data-tab="' + t.id + '" aria-selected="false">' + t.label + '</button>';
    }).join('');
  }

  function render() {
    document.body.dataset.theme = state.theme;
    paintMainLock();
    var quick = ui.mode === 'quick';
    document.body.classList.toggle('quick-mode', quick);
    if (quick) {
      document.getElementById('view').innerHTML = quickHTML();
      saveUI();
      updateSyncBadge();
      return;
    }
    Array.prototype.forEach.call(document.querySelectorAll('[data-action="theme"]'), function (b) {
      b.setAttribute('aria-pressed', String(b.getAttribute('data-value') === state.theme));
    });
    Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (b) {
      var on = b.getAttribute('data-tab') === ui.tab;
      b.setAttribute('aria-selected', String(on));
    });
    document.getElementById('brandSub').textContent = THEME_NAME[state.theme] + ' · 우리 집 살림';
    var p = C.parseYM(ui.ym);
    document.getElementById('monthLabel').textContent = p.year + '년 ' + p.month + '월';

    var view = document.getElementById('view');
    view.innerHTML = VIEWS[ui.tab] ? VIEWS[ui.tab]() : '';
    saveUI();
    updateSyncBadge();
  }

  function go(tab) {
    if (ui.tab === tab) return;
    ui.tab = tab;
    render();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  /* ================================================================ 공통 조각 */
  function kpi(label, value, unit, sub, cls) {
    return '<div class="kpi ' + (cls || '') + '">' +
      '<div class="kpi-label">' + esc(label) + '</div>' +
      '<div class="kpi-value">' + value + (unit ? '<small>' + unit + '</small>' : '') + '</div>' +
      '<div class="kpi-sub">' + sub + '</div>' +
      '</div>';
  }

  function card(title, hint, body, actions) {
    return '<section class="card">' +
      '<div class="card-head"><h2>' + esc(title) + '</h2>' +
      '<span class="hint">' + (hint || '') + '</span>' +
      (actions || '') + '</div>' +
      body + '</section>';
  }

  function donutSVG(items, total, centerLabel, centerValue) {
    var size = 150, r = 56, sw = 21, cx = size / 2, cy = size / 2;
    var circ = 2 * Math.PI * r;
    var colors = palette();
    var segs = '';
    var posItems = (items || []).filter(function (it) { return it && it.amount > 0; });
    var posTotal = posItems.reduce(function (s, it) { return s + it.amount; }, 0);
    if (!posItems.length || posTotal <= 0) {
      segs = '<circle cx="' + cx + '" cy="' + cy + '" r="' + r + '" fill="none" stroke="var(--surface-3)" stroke-width="' + sw + '"/>';
    } else {
      var offset = 0;
      posItems.forEach(function (it, i) {
        var len = circ * (it.amount / posTotal);
        segs += '<circle cx="' + cx + '" cy="' + cy + '" r="' + r + '" fill="none" stroke="' + colors[i % colors.length] +
          '" stroke-width="' + sw + '" stroke-dasharray="' + Math.max(len - 1.5, 0) + ' ' + (circ - Math.max(len - 1.5, 0)) +
          '" stroke-dashoffset="' + (-offset) + '" transform="rotate(-90 ' + cx + ' ' + cy + ')" stroke-linecap="butt"/>';
        offset += len;
      });
    }
    return '<svg class="donut" width="' + size + '" height="' + size + '" viewBox="0 0 ' + size + ' ' + size + '" role="img" aria-label="지출 비중 차트">' +
      segs +
      '<text x="' + cx + '" y="' + (cy - 4) + '" text-anchor="middle" font-size="10.5" fill="var(--muted)">' + esc(centerLabel) + '</text>' +
      '<text x="' + cx + '" y="' + (cy + 15) + '" text-anchor="middle" font-size="15" font-weight="700" fill="var(--text-strong)">' + esc(centerValue) + '</text>' +
      '</svg>';
  }

  function lineSVG(points, opts) {
    var o = opts || {};
    var w = 340, h = 130, padL = 6, padR = 6, padT = 14, padB = 22;
    var vals = points.map(function (p) { return p.value; });
    var max = Math.max.apply(null, vals.concat([1]));
    var min = Math.min.apply(null, vals.concat([0]));
    if (max === min) max = min + 1;
    var innerW = w - padL - padR, innerH = h - padT - padB;
    var stepX = points.length > 1 ? innerW / (points.length - 1) : 0;
    var coords = points.map(function (p, i) {
      var x = padL + stepX * i;
      var y = padT + innerH - ((p.value - min) / (max - min)) * innerH;
      return { x: x, y: y, p: p };
    });
    var path = coords.map(function (c, i) { return (i ? 'L' : 'M') + c.x.toFixed(1) + ' ' + c.y.toFixed(1); }).join(' ');
    var area = path + ' L' + (coords[coords.length - 1].x).toFixed(1) + ' ' + (padT + innerH) + ' L' + coords[0].x.toFixed(1) + ' ' + (padT + innerH) + ' Z';
    var dots = coords.map(function (c) {
      return '<circle cx="' + c.x.toFixed(1) + '" cy="' + c.y.toFixed(1) + '" r="2.6" fill="var(--primary)"/>';
    }).join('');
    var labels = coords.map(function (c, i) {
      if (points.length > 8 && i % 2 !== 0 && i !== points.length - 1) return '';
      return '<text x="' + c.x.toFixed(1) + '" y="' + (h - 6) + '" text-anchor="middle" font-size="9" fill="var(--muted)">' + esc(c.p.label) + '</text>';
    }).join('');
    return '<div class="line-wrap"><svg class="line" viewBox="0 0 ' + w + ' ' + h + '" role="img" aria-label="' + esc(o.label || '추이 차트') + '">' +
      '<path d="' + area + '" fill="var(--primary-soft)" opacity=".75"/>' +
      '<path d="' + path + '" fill="none" stroke="var(--primary)" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round"/>' +
      dots + labels +
      '</svg></div>';
  }

  function categoryChip(cat) {
    return '<span class="chip cat-' + esc(cat).replace(/\s/g, '') + '">' + esc(cat) + '</span>';
  }

  /* ---------------------------------------------------------------- 계좌 (통장·카드) */
  /* 화면을 그리려고 빈 달을 만들지 않고, 이미 저장된 달만 봅니다 */
  function monthOf(ym) {
    return state.months[ym] || { ym: ym, txs: [], fixedGroups: [], assets: {} };
  }

  function accountList() { return Array.isArray(state.accounts) ? state.accounts : []; }

  function accountById(id) {
    var hit = null;
    accountList().forEach(function (a) { if (a && a.id === id) hit = a; });
    return hit;
  }

  function accountName(id) {
    var a = accountById(id);
    return a ? a.name : (id ? '삭제된 계좌' : '');
  }

  /* 카드값은 전월 1일~말일 사용분이 그다음 달에 결제됩니다.
     카드 계좌는 전월 사용액을 그 달 '결제 예정' 금액으로 보여 줍니다. */
  function prevMonthOf(ym) {
    var key = C.prevYM(ym || ui.ym);
    return state.months[key] || { ym: key, txs: [], fixedGroups: [], assets: {} };
  }

  function accUsageDetail(acc, ym) {
    if (!acc || acc.kind !== 'card') return { tx: 0, fixed: 0, total: 0 };
    return C.cardUsageDetail(prevMonthOf(ym), acc.name, state.settings.cardBillingDays);
  }

  function accUsage(acc, ym) { return accUsageDetail(acc, ym).total; }

  function accBalance(acc, ym) {
    return C.accountBalance(acc, { months: state.months, accounts: state.accounts, cardUsage: accUsage(acc, ym) });
  }

  function accountOptionLabel(acc) {
    return '[' + C.accountKindLabel(acc.kind) + '] ' + acc.name +
      ' (현재 잔액 ' + C.won(accBalance(acc, ui.ym)) + '원)';
  }

  /* 이체 한 건의 '보내는 곳 → 받는 곳' */
  function transferLabel(t) {
    return accountName(t.from) + ' → ' + accountName(t.to);
  }

  /* ================================================================ 월별 가계부 */
  function returnHTMLRows(m, s) {
    var fixed = C.fixedTotals(m);
    var rows = [];
    fixed.groups.forEach(function (g) {
      g.items.forEach(function (it) {
        if (!it.actual) return;
        rows.push({
          kind: 'fixed', date: it.day ? C.dateStr(m.ym, Math.min(it.day, C.daysInMonth(m.ym))) : '',
          category: it.category, memo: it.name, method: it.method || g.name,
          amount: it.actual, type: 'expense', group: fixedCategoryName(it)
        });
      });
    });
    (m.txs || []).forEach(function (t) {
      rows.push({
        kind: 'tx', id: t.id, date: t.date, category: t.category, memo: t.memo || '',
        method: t.method || '', amount: t.amount, type: t.type, inst: t.inst || null,
        from: t.from || '', to: t.to || '', savings: !!t.includeInSavings,
        attrYm: t.attrYm || '', oneTime: !!t.oneTime, excludeFromBudget: !!t.excludeFromBudget,
        refundAccountId: t.refundAccountId || '',
        receiptItems: (Array.isArray(t.receiptItems) && t.receiptItems.length) ? t.receiptItems : null,
        store: t.store || ''
      });
    });
    var f = ui.filter;
    var q = (f.q || '').trim().toLowerCase();
    rows = rows.filter(function (r) {
      /* 고정지출 접기는 ‘전체 카테고리’일 때만 — 카테고리를 골랐으면 그 카테고리의 일반 지출·고정지출을 함께 보여 줍니다(v1.6.16) */
      if (f.hideFixed && f.type === 'all' && f.cat === 'all' && r.kind === 'fixed') return false;
      if (f.type === 'income' && r.type !== 'income') return false;
      if (f.type === 'expense' && r.type !== 'expense') return false;
      if (f.type === 'transfer' && r.type !== 'transfer') return false;
      if (f.type === 'fixed' && r.kind !== 'fixed') return false;
      if (f.type === 'variable' && (r.kind !== 'tx' || r.type === 'transfer')) return false;
      if (f.cat !== 'all') {
        if (f.cat === '고정지출' ? r.kind !== 'fixed' : r.category !== f.cat) return false;
      }
      if (q) {
        var hay = [r.memo, r.method, r.category, r.group, C.instLabel(r.inst)].join(' ').toLowerCase();
        if (r.type === 'transfer') hay += ' ' + transferLabel(r);
        if (r.savings) hay += ' 저축';
        if (r.type === 'income' && r.to) hay += ' ' + accountName(r.to);
        if (r.receiptItems) hay += ' ' + r.receiptItems.map(function (it) { return it.name || ''; }).join(' ') + ' ' + (r.store || '');
        if (hay.indexOf(q) < 0) return false;
      }
      return true;
    });
    rows.sort(function (a, b) {
      var da = a.date || '', db = b.date || '';
      if (da !== db) return da < db ? 1 : -1;
      return b.amount - a.amount;
    });
    if (!rows.length) {
      return '<tr><td colspan="6" class="empty-note">표시할 내역이 없습니다. + 직접 입력 또는 영수증 사진으로 추가해 보세요.</td></tr>';
    }
    return rows.map(function (r) {
      var isTransfer = r.type === 'transfer';
      var isIncome = r.type === 'income';
      var amt = isTransfer ? C.won(r.amount) + '원'
        : isIncome ? '+' + C.won(r.amount) + '원'
        : (r.amount < 0 ? '+' : '-') + C.won(Math.abs(r.amount)) + '원';
      var dateLabel = r.date ? r.date.slice(5).replace('-', '.') : '–';
      var actions = r.kind === 'tx'
        ? '<button type="button" class="btn ghost sm" data-action="edit-tx" data-id="' + esc(r.id) + '" aria-label="수정">✎</button>' +
          '<button type="button" class="btn ghost sm" data-action="del-tx" data-id="' + esc(r.id) + '" aria-label="삭제">×</button>'
        : '<button type="button" class="btn ghost sm" data-action="goto-fixed" aria-label="고정지출에서 수정">✎</button>';
      var instBadge = r.inst ? '<span class="badge-inst">' + esc(C.instLabel(r.inst)) + '</span>' : '';
      /* v1.9.3 — 영수증으로 저장한 줄에는 내용 앞에 ≡ 배지와 품목 수를 붙이고, 행을 누르면 품목 상세가 열립니다. */
      var hasReceipt = r.kind === 'tx' && Array.isArray(r.receiptItems) && r.receiptItems.length > 0;
      var receiptBadge = hasReceipt ? '<span class="receipt-badge" title="영수증 품목 보기" aria-hidden="true">≡</span>' : '';
      var receiptCount = hasReceipt ? '<span class="receipt-count">(' + r.receiptItems.length + '품목)</span>' : '';
      var extraBadges = '';
      if (r.kind === 'tx' && r.type === 'expense') {
        if (r.amount < 0) extraBadges += '<span class="badge-refund">환급</span>';
        if (r.attrYm) extraBadges += '<span class="badge-attr">귀속 ' + esc(r.attrYm.slice(2).replace('-', '.')) + '</span>';
        if (r.oneTime) extraBadges += '<span class="badge-onetime">일회성</span>';
        if (r.excludeFromBudget) extraBadges += '<span class="badge-excl">예산 제외</span>';
      }
      /* 수입에 입금 통장을 골랐으면 어느 통장으로 들어왔는지 함께 보여 줍니다 */
      var incomeNote = (isIncome && r.to)
        ? '<div class="tiny muted tx-income-note">입금: <b>' + esc(accountName(r.to)) + '</b></div>'
        : ((r.kind === 'tx' && r.type === 'expense' && r.refundAccountId)
          ? '<div class="tiny muted tx-income-note">환급 입금: <b>' + esc(accountName(r.refundAccountId)) + '</b></div>' : '');
      if (isTransfer) {
        return '<tr class="tr-row">' +
          '<td class="date-cell tiny muted">' + esc(dateLabel) + '</td>' +
          '<td><span class="chip cat-이체">⇄ 이체</span></td>' +
          '<td class="memo-cell"><b class="tx-transfer-name">' + esc(transferLabel(r)) + '</b>' +
          (r.memo ? ' <span class="tiny muted">' + esc(r.memo) + '</span>' : '') +
          (r.savings ? '<span class="badge-savings">저축·도약 포함</span>' : '') + '</td>' +
          '<td class="tiny muted">이체</td>' +
          '<td class="num transfer">' + amt + '</td>' +
          '<td class="act-cell">' + actions + '</td>' +
          '</tr>';
      }
      /* v1.6.16 — 고정지출 행은 카테고리 열에 실제 카테고리(주거·공과금·구독…)를, 내용 열 항목명 옆에 ‘고정지출’ 배지를 붙입니다 */
      var rowAttr = hasReceipt
        ? ' class="tx-receipt-row" data-action="open-receipt" data-id="' + esc(r.id) + '"'
        : (r.kind === 'fixed' ? ' class="tr-fixed"' : '');
      return '<tr' + rowAttr + '>' +
        '<td class="date-cell tiny muted">' + esc(dateLabel) + '</td>' +
        '<td>' + categoryChip(r.category || '기타') + '</td>' +
        '<td class="memo-cell">' + receiptBadge + esc(r.memo || '–') + receiptCount + (r.kind === 'fixed' ? '<span class="badge-fixed">고정지출</span>' : '') + instBadge + extraBadges + incomeNote + '</td>' +
        '<td class="tiny muted">' + esc(r.method || '–') + '</td>' +
        '<td class="num ' + (isIncome || (!isTransfer && r.amount < 0) ? 'pos' : 'neg') + '">' + amt + '</td>' +
        '<td class="act-cell">' + actions + '</td>' +
        '</tr>';
    }).join('');
  }

  function txCard(m, s) {
    var cats = categoriesInUse(expenseCategories(), m).concat(['고정지출', C.TRANSFER_CATEGORY]);
    /* 카테고리를 지운 뒤 그 카테고리로 걸려 있던 필터는 ‘전체’로 돌려 놓습니다 */
    if (ui.filter.cat !== 'all' && cats.indexOf(ui.filter.cat) < 0) ui.filter.cat = 'all';
    var fixedCount = C.fixedTotals(m).groups.reduce(function (n, g) {
      return n + g.items.filter(function (it) { return it.actual > 0; }).length;
    }, 0);
    var hideNote = (ui.filter.hideFixed && fixedCount)
      ? '<div class="tiny muted" style="padding:10px 4px 0">고정지출 ' + fixedCount + '건은 목록에서 접어 두었어요. ‘고정지출’ 탭에서 예상과 비교하며 관리할 수 있습니다.</div>'
      : '';
    var options = ['<option value="all">전체 카테고리</option>'].concat(cats.map(function (c) {
      return '<option value="' + esc(c) + '"' + (ui.filter.cat === c ? ' selected' : '') + '>' + esc(c) + '</option>';
    })).join('');
    var typeOptions = [
      ['all', '전체'], ['expense', '지출'], ['income', '수입'], ['transfer', '⇄ 이체'], ['fixed', '고정지출'], ['variable', '변동지출']
    ].map(function (t) {
      return '<option value="' + t[0] + '"' + (ui.filter.type === t[0] ? ' selected' : '') + '>' + t[1] + '</option>';
    }).join('');
    return '<section class="card">' +
      '<div class="card-head"><h2>' + C.parseYM(m.ym).month + '월 수입·지출 내역</h2>' +
      '<div class="filters">' +
      '<input type="search" data-action="filter-q" placeholder="내용·수단 검색" value="' + esc(ui.filter.q) + '" aria-label="내역 검색">' +
      '<select data-action="filter-type" aria-label="유형 필터">' + typeOptions + '</select>' +
      '<select data-action="filter-cat" aria-label="카테고리 필터">' + options + '</select>' +
      (fixedCount ? '<button type="button" class="btn sm ghost" data-action="toggle-fixed" aria-pressed="' + ui.filter.hideFixed + '">' +
        (ui.filter.hideFixed ? '고정지출 ' + fixedCount + '건 보기' : '고정지출 숨기기') + '</button>' : '') +
      '<button type="button" class="btn sm primary" data-action="add-tx">＋ 직접 입력</button>' +
      '</div></div>' +
      '<div class="table-scroll"><table class="tx-table tx-list"><thead><tr>' +
      '<th>날짜</th><th>카테고리</th><th>내용</th><th>결제수단</th><th class="num">금액</th><th></th>' +
      '</tr></thead><tbody id="txBody">' + returnHTMLRows(m, s) + '</tbody></table></div>' + hideNote +
      '</section>';
  }

  function viewMonthly() {
    var m = ensureMonth(ui.ym);
    var s = C.monthSummary(m, state.months);
    var lp = C.livingDailyPlan(m, state, C.todayStr());

    return [
      /* v1.8.2 — 상단 5장 KPI 카드를 1장의 컴팩트 요약 박스로 합칩니다. */
      '<section class="card month-summary" aria-label="이번 달 요약">' +
        '<div class="ms-top">' +
          '<div class="ms-col">' +
            '<div class="ms-label">이번 달 수입</div>' +
            '<div class="ms-value">' + C.won(s.totalIncome) + '<small>원</small></div>' +
          '</div>' +
          '<div class="ms-col">' +
            '<div class="ms-label">이번 달 총 지출</div>' +
            '<div class="ms-value">' + C.won(s.totalExpense) + '<small>원</small></div>' +
          '</div>' +
        '</div>' +
        '<div class="ms-line">' +
          '<span class="ms-item">생활비 <b>' + C.won(lp.stats.spentTotal) + '원</b></span>' +
          '<span class="ms-sep" aria-hidden="true">·</span>' +
          '<span class="ms-item' + (s.fixedRatio >= 100 ? ' ms-danger' : '') + '">고정비중 <b>' + pctText(s.fixedRatio) + '</b></span>' +
          '<span class="ms-sep" aria-hidden="true">·</span>' +
          '<span class="ms-item ms-acc">저축 <b>' + C.won(s.saving) + '원</b></span>' +
        '</div>' +
      '</section>',
      renderLivingBudgetCard(m, lp),
      /* v1.8.3 — ‘⇄ 이번 달 이체’ 배너는 통장 탭으로, ‘N월 지출 비중’ 도넛은 캘린더 탭으로 옮겼습니다.
         월별 가계부는 요약 → 생활비 일일 예산 → 수입·지출 내역 세 섹션만 남깁니다. */
      txCard(m, s)
    ].join('');
  }

  /* ================================================================ 고정지출 */
  /* 고정지출 금액 칸(예상·실지출)은 `120000+45000`처럼 +로 이어 적으면 합산해 저장합니다.
     폰·태블릿 키보드에서도 +를 바로 칠 수 있게 inputmode 는 text 로 둡니다. */
  function fixedItemRow(g, it, opts) {
    var o = opts || {};
    var dayLabel = it.day ? C.fixedDayLabel(it.day) : '';
    /* v1.6.14 — 고정지출의 지출 그룹 = 카테고리. 결제 수단별 보기에서는 그 항목의 카테고리를 보여 줍니다 */
    var tags = (o.groupBadge ? '<span class="fixed-group-badge">' + esc(fixedCategoryName(it)) + '</span>' : '') +
      (dayLabel ? '<span class="fixed-day-badge">' + esc(dayLabel) + '</span>' : '');
    /* v1.9.0 — 예상과 실지출이 다르면 ‘예상값 업데이트’ 버튼 */
    var needsUpd = it.actual > 0 && C.num(it.actual) !== C.num(it.expected);
    var updBtn = needsUpd
      ? '<button type="button" class="btn ghost xs upd-exp" data-action="update-expected" data-gid="' + esc(g.id) + '" data-iid="' + esc(it.id) + '" title="예상을 실지출 ' + C.won(it.actual) + '원으로 바꿉니다">예상값 업데이트</button>'
      : '';
    return '<div class="gi-row">' +
      '<div class="gi-cell-name">' +
      '<button type="button" class="gi-name' + (o.groupBadge ? ' stacked' : '') + '" data-action="edit-item" data-gid="' + esc(g.id) + '" data-iid="' + esc(it.id) + '" title="항목 수정">' +
      '<span class="gi-name-t">' + esc(it.name) + '</span>' +
      (tags ? '<span class="gi-tags">' + tags + '</span>' : '') +
      '</button>' + updBtn +
      '</div>' +
      '<input class="amt" type="text" inputmode="text" data-action="fixed-expected" data-gid="' + esc(g.id) + '" data-iid="' + esc(it.id) + '" value="' + (it.expected ? C.won(it.expected) : '') + '" title="120000+45000 처럼 +로 이어 적으면 합산됩니다" aria-label="' + esc(it.name) + ' 예상지출">' +
      '<input class="amt' + (it.over ? ' over' : '') + '" type="text" inputmode="text" data-action="fixed-actual" data-gid="' + esc(g.id) + '" data-iid="' + esc(it.id) + '" value="' + (it.actual ? C.won(it.actual) : '') + '" title="120000+45000 처럼 +로 이어 적으면 합산됩니다" aria-label="' + esc(it.name) + ' 실지출">' +
      '<button type="button" class="gi-del" data-action="del-item" data-gid="' + esc(g.id) + '" data-iid="' + esc(it.id) + '" aria-label="' + esc(it.name) + ' 삭제">×</button>' +
      '</div>';
  }

  /* 고정지출 금액 칸 하나를 합산해 저장합니다(포커스 아웃·Enter 공통). */
  function commitFixedAmount(el) {
    var action = el.getAttribute('data-action');
    var gid = el.getAttribute('data-gid'), iid = el.getAttribute('data-iid');
    var m = ensureMonth(ui.ym);
    var g = m.fixedGroups.filter(function (x) { return x.id === gid; })[0];
    if (!g) return;
    var it = g.items.filter(function (x) { return x.id === iid; })[0];
    if (!it) return;
    var key = action === 'fixed-expected' ? 'expected' : 'actual';
    var val = C.sumExpr(el.value);
    /* 식을 그대로 두었으면 무엇으로 합산했는지 잠깐 보여 줍니다 */
    var wasExpr = String(el.value || '').indexOf('+') >= 0;
    it[key] = val;
    el.value = val ? C.won(val) : '';
    el.classList.toggle('over', action === 'fixed-actual' && it.expected > 0 && it.actual > it.expected);
    persist();
    refreshFixedNumbers();
    if (wasExpr) toast(it.name + ' ' + (key === 'expected' ? '예상지출' : '실지출') + ' ' + C.won(val) + '원으로 합산했습니다');
  }

  /* ---------------------------------------------------------------- 결제 수단별 보기 */
  /* 고정지출 항목을 결제 수단(item.method)으로 묶습니다.
     순서: 등록된 카드 → 등록된 통장 → 현금 → 직접 입력한 결제수단 → 결제수단 미지정 */
  function fixedMethodBuckets(groups) {
    var map = {}, order = [];
    groups.forEach(function (g) {
      g.items.forEach(function (it) {
        var key = String(it.method == null ? '' : it.method).trim();
        if (!map[key]) { map[key] = { key: key, items: [] }; order.push(key); }
        map[key].items.push({ g: g, it: it });
      });
    });
    var accs = accountList().filter(function (a) { return a && a.name; });
    var cards = accs.filter(function (a) { return C.normalizeAccountKind(a.kind) === 'card'; });
    var banks = accs.filter(function (a) { return C.normalizeAccountKind(a.kind) !== 'card'; });
    var rank = [];
    cards.concat(banks).forEach(function (a) {
      if (map[a.name] && rank.indexOf(a.name) < 0) rank.push(a.name);
    });
    if (map['현금']) rank.push('현금');
    var rest = order.filter(function (k) {
      return k && k !== '현금' && rank.indexOf(k) < 0;
    }).sort(function (a, b) { return a.localeCompare(b, 'ko'); });
    rank = rank.concat(rest);
    if (map['']) rank.push('');
    return rank.map(function (k) { return map[k]; });
  }

  /* 결제 수단 이름 — 통장·카드 탭 계좌와 같은 이름이면 [카드]·[통장]을 붙입니다 */
  function fixedMethodLabel(key) {
    if (!key) return '결제수단 미지정';
    var acc = null;
    accountList().forEach(function (a) { if (!acc && a && a.name === key) acc = a; });
    if (acc) return (C.normalizeAccountKind(acc.kind) === 'card' ? '[카드] ' : '[통장] ') + key;
    return key;
  }

  function fixedMethodTotals(bucket) {
    var expected = 0, actual = 0;
    bucket.items.forEach(function (x) { expected += x.it.expected; actual += x.it.actual; });
    return {
      expected: expected, actual: actual, diff: expected - actual, count: bucket.items.length,
      over: expected > 0 && actual > expected
    };
  }

  /* 예상 대비 차이 배지 — 초과(빨강) / 일치 / 절감(민트) */
  function fixedDiffBadge(expected, actual) {
    if (!expected && !actual) return '<span class="muted tiny">입력 전</span>';
    if (expected > 0 && actual > expected) {
      return '<span class="mh-badge over">▲ ' + C.won(actual - expected) + '원 초과</span>';
    }
    if (expected === actual) return '<span class="mh-badge same">예상 일치</span>';
    return '<span class="mh-badge under">-' + C.won(expected - actual) + '원</span>';
  }

  function fixedMethodMeta(t) {
    return t.count + '건 · 예상 ' + C.won(t.expected) + '원 · 실지출 ' + C.won(t.actual) + '원';
  }

  function methodCard(bucket, idx) {
    var t = fixedMethodTotals(bucket);
    var rows = bucket.items.map(function (x) { return fixedItemRow(x.g, x.it, { groupBadge: true }); }).join('');
    return '<section class="group-card method-card">' +
      '<header class="method-head">' +
      '<div class="mh-top"><span class="gname">' + esc(fixedMethodLabel(bucket.key)) + '</span>' +
      '<span class="gsum" id="mh-' + idx + '">' + fixedDiffBadge(t.expected, t.actual) + '</span></div>' +
      '<div class="mh-meta" id="mm-' + idx + '">' + fixedMethodMeta(t) + '</div>' +
      '</header>' +
      '<div class="group-items">' +
      '<div class="gi-row gi-head"><span>항목 (카테고리 · 일자)</span><span>예상</span><span>실지출</span><span></span></div>' +
      rows +
      '</div></section>';
  }

  /* 그룹(카테고리·결제 수단) 안 항목을 고른 기준으로 정렬합니다 — 화면에 그릴 때만,
     저장 데이터의 항목 순서·id 는 그대로 두어 수정·삭제·클라우드 동기화에 영향이 없습니다. */
  function fixedSortBuckets(buckets) {
    var mode = ui.fixedSort;
    if (mode === 'input') return buckets;
    buckets.forEach(function (b) {
      b.items = b.items.slice().sort(function (x, y) {
        return C.fixedSortCompare(x.it, y.it, mode);
      });
    });
    return buckets;
  }

  /* 정렬 기준 고르기 — 가나다순 / 지출일순 / 입력순 (고른 기준은 브라우저에 기억) */
  function fixedSortHTML() {
    var mode = C.fixedSortMode(ui.fixedSort);
    return '<div class="fixed-sort" role="group" aria-label="고정지출 항목 정렬 기준">' +
      '<span class="fixed-sort-label">정렬:</span>' +
      '<div class="seg fixed-sort-switch">' +
      C.FIXED_SORTS.map(function (k) {
        return '<button type="button" data-action="fixed-sort" data-value="' + k + '" aria-pressed="' + (mode === k) + '">' +
          C.FIXED_SORT_LABEL[k] + '</button>';
      }).join('') +
      '</div></div>';
  }

  /* 결제 수단별 보기 아래쪽 안내 — 두 보기의 차이를 짧게 적어 둡니다 */
  function fixedMethodGuide() {
    return '<section class="card method-guide">' +
      '<div class="card-head"><h2>두 가지 보기 방식 안내</h2></div>' +
      '<ol class="method-guide-list">' +
      '<li><b>카테고리별</b> — 항목의 카테고리(＝지출 그룹)별로 묶어 확인합니다. 카테고리를 바꾸면 그 카테고리 카드로 바로 옮겨 갑니다.</li>' +
      '<li><b>결제 수단별</b> — 등록된 카드·통장, 현금별로 묶어서 카드값/통장값 고정지출의 예상·실지출 합계를 한눈에 확인합니다.</li>' +
      '<li>두 보기 모두에서 예상·실지출 금액을 바로 수정할 수 있고, 항목 수정(✎)에서 카테고리·결제 수단·지출 일자를 바꿀 수 있습니다.</li>' +
      '<li><b>정렬: 가나다순 · 지출일순 · 입력순</b> — 두 보기 모두에서 그룹 안 항목 순서만 바뀌고, 금액·항목 내용은 그대로입니다. 고른 기준은 다음에 열어도 유지됩니다.</li>' +
      '</ol></section>';
  }

  /* ---------------------------------------------------------------- 카테고리별 보기 (v1.6.14) */
  /* 고정지출의 ‘지출 그룹’을 ‘카테고리’와 하나로 봅니다.
     저장 구조(m.fixedGroups)는 기존 기록·결제 수단별 보기·다음 달 이어받기를 위해 그대로 두고,
     화면에서는 모든 그룹의 항목을 항목의 카테고리(it.category) 기준으로 다시 묶어 보여 줍니다.
     항목을 저장할 때 카테고리를 바꾸면 그 카테고리와 같은 이름의 그룹으로 옮겨 담습니다. */
  /* 새 고정지출 항목의 기본 카테고리 — 늘 기타(마지막 기본 카테고리) */
  function defaultFixedCategory() {
    var list = expenseCategories();
    return list.indexOf('기타') >= 0 ? '기타' : (list[list.length - 1] || '기타');
  }

  function fixedCategoryName(it) {
    var c = String((it && it.category) == null ? '' : it.category).trim();
    if (!c || c === C.FIXED_CATEGORY) return '기타';
    return c;
  }

  function fixedCategoryBuckets(groups) {
    var map = {}, order = [];
    (groups || []).forEach(function (g) {
      (g.items || []).forEach(function (it) {
        var key = fixedCategoryName(it);
        if (!map[key]) { map[key] = { key: key, name: key, items: [] }; order.push(key); }
        map[key].items.push({ g: g, it: it });
      });
    });
    /* 순서: 지출 카테고리 순서(식비 → … → 기타), 그 밖의 이름은 가나다순 */
    var catOrder = expenseCategories();
    order.sort(function (a, b) {
      var ia = catOrder.indexOf(a), ib = catOrder.indexOf(b);
      if (ia < 0) ia = 900;
      if (ib < 0) ib = 900;
      if (ia !== ib) return ia - ib;
      return a.localeCompare(b, 'ko');
    });
    return order.map(function (k) { return map[k]; });
  }

  function fixedCategoryTotals(bucket) {
    var expected = 0, actual = 0;
    (bucket.items || []).forEach(function (x) { expected += x.it.expected; actual += x.it.actual; });
    return {
      expected: expected, actual: actual, diff: expected - actual, count: (bucket.items || []).length,
      over: expected > 0 && actual > expected
    };
  }

  function categorySumText(t) {
    return '예상 ' + C.won(t.expected) + ' · 실 ' + C.won(t.actual) +
      (t.over ? ' <b class="over">▲</b>' : '');
  }

  function categoryCard(bucket, idx) {
    var t = fixedCategoryTotals(bucket);
    var rows = bucket.items.length
      ? bucket.items.map(function (x) { return fixedItemRow(x.g, x.it); }).join('')
      : '<div class="empty-note tiny">항목이 없습니다. 아래에서 추가하세요.</div>';
    return '<section class="group-card category-card">' +
      '<header><span class="gname">' + esc(bucket.name) + '</span>' +
      '<span class="gsum" id="ch-' + idx + '">' + categorySumText(t) + '</span></header>' +
      '<div class="group-items">' +
      '<div class="gi-row gi-head"><span>항목 · 지출 일자</span><span>예상</span><span>실지출</span><span></span></div>' +
      rows +
      '</div>' +
      '<div class="group-foot" id="cf-' + idx + '"><span>소계 ' + t.count + '개</span>' +
      '<span>' + fixedDiffBadge(t.expected, t.actual) + '</span></div>' +
      '<footer><div class="inline-actions">' +
      '<button type="button" class="btn sm" data-action="add-item-cat" data-cat="' + esc(bucket.name) + '">＋ 이 카테고리에 항목 추가</button>' +
      '</div></footer>' +
      '</section>';
  }

  function fixedSummaryHTML(ft) {
    var ratio = ft.ratio;
    var over = ft.expected > 0 && ft.actual > ft.expected;
    var barW = Math.min(ratio, 100);
    var overW = Math.max(0, Math.min(ratio - 100, 100));
    return '<div class="grid" style="margin-bottom:12px">' +
      '<div class="fixed-summary" id="fixedSummaryCells">' +
      cell('월급', C.won(ft.salary) + '원', '') +
      cell('고정지출 합계(실지출)', C.won(ft.actual) + '원', over ? 'danger' : 'ok', '예상 ' + C.won(ft.expected) + '원') +
      cell('예상 대비 차이', (ft.diff >= 0 ? '+' : '') + C.won(ft.diff) + '원', ft.diff < 0 ? 'danger' : 'ok') +
      cell('남은 금액', C.won(ft.remaining) + '원', ft.remaining < 0 ? 'danger' : 'ok', '월급 - 고정지출') +
      '</div>' +
      '<div class="progress" aria-hidden="true">' +
      '<span class="bar-fixed" style="width:' + barW.toFixed(1) + '%"></span>' +
      (overW > 0 ? '<span class="bar-over" style="width:' + overW.toFixed(1) + '%"></span>' : '') +
      '</div>' +
      '<div class="progress-note"><span>월급 대비 고정지출 <b>' + pctText(ratio, 1) + '</b> · 저축·도약 ' + C.won(C.savingTotal(state.months[ui.ym])) + '원</span>' +
      '<span>' + (over ? '⚠️ 예상보다 많이 나갔어요' : '예상 범위 안에서 지출 중') + '</span></div>' +
      '</div>';

    function cell(lb, vl, cls, sub) {
      return '<div class="fs-cell"><div class="lb">' + lb + '</div><div class="vl ' + (cls || '') + '">' + vl + '</div>' +
        (sub ? '<div class="tiny muted">' + sub + '</div>' : '') + '</div>';
    }
  }

  function viewFixed() {
    var m = ensureMonth(ui.ym);
    var ft = C.fixedTotals(m);
    var methodView = ui.fixedView === 'method';
    var buckets = fixedSortBuckets(fixedMethodBuckets(ft.groups));
    var cats = fixedSortBuckets(fixedCategoryBuckets(ft.groups));
    var note = methodView
      ? ('결제 수단 ' + buckets.length + '개 · 항목 ' + ft.itemCount + '개 · 예상 합계 ' + C.won(ft.expected) + '원')
      : ('카테고리 ' + cats.length + '개 · 항목 ' + ft.itemCount + '개 · 초과 ' + ft.overCount + '개');
    var emptyNote = '<div class="card empty-note">아직 고정지출 항목이 없습니다. “지난달 고정지출 불러오기”로 지난달 구조를 가져오거나, 아래 버튼으로 항목을 추가해 보세요.' +
      '<div style="margin-top:10px"><button type="button" class="btn sm primary" data-action="add-item-cat" data-cat="기타">＋ 항목 추가</button></div></div>';
    return '<section class="card">' +
      '<div class="card-head"><h2>' + C.parseYM(m.ym).month + '월 고정지출 (예상 vs 실지출)</h2>' +
      '<div class="filters">' +
      '<button type="button" class="btn sm" data-action="clear-fixed-actual">🧹 실지출만 비우기</button>' +
      '<button type="button" class="btn sm" data-action="copy-prev">↺ 지난달 고정지출 불러오기</button>' +
      '</div></div>' +
      '<div class="tiny muted" style="margin-bottom:10px">실지출이 예상보다 크면 빨간색으로 표시됩니다. 예상이 비어 있는(0원) 항목은 초과 판정에서 빠집니다. 금액 칸에 <b>120000+45000</b>처럼 +로 이어 적으면 합산됩니다. ' +
      '<b>카테고리가 곳 고정지출 그룹</b>이라, 항목의 카테고리를 바꾸면 그 카테고리 카드로 바로 옮겨 갑니다.</div>' +
      fixedSummaryHTML(ft) +
      /* 보기 방식 전환 — 카테고리별 / 결제 수단별 */
      '<div class="fixed-view-row">' +
      '<div class="seg fixed-view-switch" role="group" aria-label="고정지출 보기 방식">' +
      '<button type="button" data-action="fixed-view" data-value="group" aria-pressed="' + (!methodView) + '">카테고리별</button>' +
      '<button type="button" data-action="fixed-view" data-value="method" aria-pressed="' + methodView + '">결제 수단별</button>' +
      '</div>' +
      '<span class="fixed-view-note" id="fixedViewNote">' + esc(note) + '</span>' +
      fixedSortHTML() +
      '</div>' +
      '</section>' +
      (methodView
        ? (buckets.length
          ? '<section class="groups-grid method-grid">' + buckets.map(methodCard).join('') + '</section>' + fixedMethodGuide()
          : emptyNote)
        : (cats.length
          ? '<section class="groups-grid">' + cats.map(categoryCard).join('') + '</section>'
          : emptyNote));
  }

  /* ================================================================ 연간 통합 */
  function viewAnnual() {
    var a = C.annualSummary(ui.year, state.months);
    var maxV = Math.max.apply(null, a.rows.map(function (r) { return Math.max(r.income, r.expense); }).concat([1]));
    var bars = a.rows.map(function (r) {
      var hi = (r.income / maxV) * 100, he = (r.expense / maxV) * 100;
      return '<div class="bar-col" title="' + r.month + '월 수입 ' + C.won(r.income) + '원 / 지출 ' + C.won(r.expense) + '원">' +
        '<div class="bar-stack">' +
        '<span class="b-exp" style="height:' + he.toFixed(1) + '%"></span>' +
        '<span class="b-inc" style="height:' + hi.toFixed(1) + '%"></span>' +
        '</div><span class="bar-lb">' + r.month + '</span></div>';
    }).join('');
    var total = a.catTotal;
    var legend = a.categories.length ? a.categories.map(function (c, i) {
      return '<div class="legend-row"><span class="sw" style="background:' + palette()[i % palette().length] + '"></span>' +
        '<span class="nm">' + esc(c.category) + '</span><span class="am">' + C.won(c.amount) + '원 <b class="muted tiny">' + pctLabel(c.pct) + '</b></span></div>';
    }).join('') : '<div class="empty-note">이 해에 기록된 지출이 없습니다.</div>';

    var rows = a.rows.map(function (r) {
      return '<tr><td><b>' + r.month + '월</b></td>' +
        '<td class="num ' + (r.income ? 'pos' : 'muted') + '">' + C.won(r.income) + '</td>' +
        '<td class="num ' + (r.expense ? 'neg' : 'muted') + '">' + C.won(r.expense) + '</td>' +
        '<td class="num muted">' + C.won(r.fixed) + '</td>' +
        '<td class="num muted">' + C.won(r.variable) + '</td>' +
        '<td class="num">' + C.won(r.saving) + '</td>' +
        '<td class="num ' + (r.net >= 0 ? 'pos' : 'neg') + '">' + C.won(r.net) + '</td></tr>';
    }).join('');

    return [
      '<section class="card"><div class="card-head"><h2>연간 통합</h2>' +
      '<div class="month-nav"><button type="button" class="icon-btn" data-action="year-prev" aria-label="이전 해">‹</button>' +
      '<span class="month-label">' + ui.year + '년</span>' +
      '<button type="button" class="icon-btn" data-action="year-next" aria-label="다음 해">›</button></div></div>' +
      '<div class="grid three-col" style="grid-template-columns:repeat(auto-fit,minmax(160px,1fr))">' +
      kpi('연간 총 수입', C.won(a.totals.income), '원', '12개월 합') +
      kpi('연간 총 지출', C.won(a.totals.expense), '원', '고정 ' + C.won(a.totals.fixed) + ' + 변동 ' + C.won(a.totals.variable)) +
      kpi('연간 저축', C.won(a.totals.saving), '원', '저축 + 청년도약', 'kpi-accent') +
      kpi('평균 고정지출 비중', pctText(a.totals.fixedRatio, 1), '', '수입 대비', a.totals.fixedRatio >= 100 ? 'kpi-danger' : '') +
      '</div></section>',
      '<section class="grid two-col">',
      card(ui.year + '년 카테고리 비중', '연간 실지출 기준',
        '<div class="donut-wrap">' + donutSVG(a.categories, total, '연간 지출', C.won(total) + '원') +
        '<div class="donut-legend">' + legend + '</div></div>'),
      card(ui.year + '년 월별 수입·지출', '단위: 원',
        '<div class="bars">' + bars + '</div>' +
        '<div class="bars-legend"><span><i style="background:var(--c3)"></i>수입</span><span><i style="background:var(--primary)"></i>지출</span></div>'),
      '</section>',
      card(ui.year + '년 1~12월 집계', '고정·변동·저축 포함',
        '<div class="tiny scroll-hint">표를 옆으로 넘기면 나머지 칸이 보입니다</div>' +
        '<div class="table-scroll"><table class="tx-table"><thead><tr><th>월</th><th class="num">수입</th><th class="num">지출</th><th class="num">고정</th><th class="num">변동</th><th class="num">저축</th><th class="num">순액</th></tr></thead><tbody>' +
        rows + '</tbody></table></div>')
    ].join('');
  }

  /* ---------------------------------------------------------------- 생활비 일일 예산 카드 (v1.8.0 · v1.8.2 슬림 개편) */
  function renderLivingBudgetCard(m, lp) {
    var cfg = lp.cfg;
    var today = C.todayStr();
    var p = C.parseYM(ui.ym);
    var isCurMonth = ui.ym === today.slice(0, 7);
    var dt = new Date();
    var wnames = ['일', '월', '화', '수', '목', '금', '토'];
    var todayKind = lp.todayWeighted ? (C.isKoreanHoliday(today) && cfg.useHolidays ? '공휴일' : '주말') : '평일';
    var weekendLabel = cfg.useHolidays ? '주말·공휴일' : '주말';
    /* v1.9.0 — 기본은 월 예산 기준. 통장 잔액 기준은 검산용입니다. */
    var isBalance = lp.mode === 'balance' && lp.bankBalance !== null;
    var basisLabel = isBalance ? '통장 잔액 기준(검산)' : '월 예산 기준(기본)';
    var mainLabel = isCurMonth
      ? (basisLabel + ' · 오늘(' + wnames[dt.getDay()] + '·' + todayKind + ') 남은 금액')
      : (basisLabel + ' · ' + p.month + '월 평일 하루 예산');
    var mainVal = isCurMonth ? lp.todayRemaining : lp.weekdayBudget;
    /* 한 달 기준(1일~말일 기본 일일 예산) 중 오늘에 해당하는 기준액과 비교합니다. */
    var delta = lp.todayVsMonthBase;
    var deltaHTML = '';
    if (isCurMonth) {
      if (delta > 0) deltaHTML = '<span class="lb-diff pos">▲ 한 달 기준보다 +' + C.won(delta) + '원 여유</span>';
      else if (delta < 0) deltaHTML = '<span class="lb-diff neg">▼ 한 달 기준보다 ' + C.won(delta) + '원</span>';
      else deltaHTML = '<span class="lb-diff">한 달 기준과 같아요</span>';
    }
    var subText;
    if (isBalance) {
      subText = '생활비통장 잔액 ' + C.won(lp.bankBalance) + '원' +
        (lp.pendingCardOut ? ' − 카드 예정 이체 ' + C.won(lp.pendingCardOut) + '원 = ' + C.won(lp.bankAvailable) + '원' : '') +
        (isCurMonth ? ' · 오늘 예산 ' + C.won(lp.todayBudget) + '원 / 오늘 지출 ' + C.won(lp.todaySpent) + '원' : '');
    } else {
      subText = '예산 ' + C.won(cfg.monthlyBudget) + '원 중 ' + C.won(lp.budgetRemaining) + '원 남음' +
        (isCurMonth ? ' · 오늘 예산 ' + C.won(lp.todayBudget) + '원 / 오늘 지출 ' + C.won(lp.todaySpent) + '원' : '');
    }
    var remText = lp.remDays > 0 ? '<span class="lb-remain">남은 ' + lp.remDays + '일</span>' : '';
    var pills = cfg.categories.map(function (c) {
      var raw = (lp.stats.byCategory && lp.stats.byCategory[c]) || 0;
      var amt = (lp.stats.clampedByCategory && (c in lp.stats.clampedByCategory)) ? lp.stats.clampedByCategory[c] : raw;
      return '<span class="lb-pill">✓ ' + esc(c) + ' ' + C.won(amt) + '원' + (raw < 0 ? ' (환급)' : '') + '</span>';
    }).join('');
    /* 검산 줄 — 통장 잔액 − 아직 옮기지 않은 카드 생활비 예정 이체 vs 월 예산 기준 남은 예산 */
    var crossHTML = '';
    if (lp.bankBalance !== null) {
      var gap = lp.balanceGap;
      crossHTML = '<div class="lb-cross' + (lp.largeGap ? ' warn' : '') + '">' +
        '<span class="lb-cross-t">검산</span> 생활비통장 ' + C.won(lp.bankBalance) + '원' +
        (lp.pendingCardOut ? ' − 카드 예정 이체 ' + C.won(lp.pendingCardOut) + '원' : '') +
        ' = <b>' + C.won(lp.bankAvailable) + '원</b> · 월 예산 기준 남은 금액 <b>' + C.won(lp.budgetRemaining) + '원</b>' +
        (gap !== null ? ' · 차이 <b class="' + (lp.largeGap ? 'neg' : '') + '">' + (gap > 0 ? '+' : '') + C.won(gap) + '원</b>' : '') +
        (lp.largeGap ? '<div class="lb-cross-warn">⚠ 차이가 커요 (' + C.won(lp.gapThreshold) + '원 이상) — 빠진 지출·이체가 없는지 확인해 보세요.</div>' : '') +
        '</div>';
    } else {
      crossHTML = '<div class="lb-cross muted">생활비 통장을 설정하면 잔액과 검산할 수 있어요. ⚙ 설정에서 골라 주세요.</div>';
    }
    var avgNote = '<span class="lb-avg">일평균(일회성 제외) <b>' + C.won(lp.stats.avgDailyExclOneTime) + '원</b>' +
      (lp.stats.elapsedDays ? ' · ' + lp.stats.elapsedDays + '일 기준' : '') + '</span>';

    /* v1.9.1 — 기본은 접힘: 제목과 오늘 남은 금액만 한 줄로 보이고, 누르면 아래 내용이 펼쳐집니다. */
    var summaryText = isCurMonth
      ? '오늘 남은 금액 <b>' + C.won(mainVal) + '원</b>'
      : p.month + '월 평일 예산 <b>' + C.won(mainVal) + '원</b>';
    var summaryHTML = '<span class="living-head-summary' + (mainVal < 0 ? ' over' : '') + '">' + summaryText + '</span>';
    var titleHTML = '<span class="living-h2">생활비 일일 예산</span>';
    if (ui.livingCollapsed) {
      return '<section class="card living-card collapsed">' +
        '<button type="button" class="living-head-toggle" data-action="toggle-living-card" aria-expanded="false" aria-label="생활비 일일 예산 펼쳐서 보기">' +
          titleHTML +
          '<span class="living-head-right">' + summaryHTML +
            '<span class="living-chev" aria-hidden="true">▾</span>' +
          '</span>' +
        '</button>' +
      '</section>';
    }

    return '<section class="card living-card">' +
      '<div class="living-head">' +
        '<button type="button" class="living-head-toggle inline" data-action="toggle-living-card" aria-expanded="true" aria-label="생활비 일일 예산 접기">' +
          '<span class="living-title-wrap">' + titleHTML +
            '<span class="lb-badge">' + weekendLabel + ' ' + cfg.weekendMultiplier + '배</span>' +
          '</span>' +
          '<span class="living-chev" aria-hidden="true">▴</span>' +
        '</button>' +
        '<div class="living-head-actions">' +
          '<div class="seg lb-mode-switch" role="group" aria-label="생활비 예산 계산 기준">' +
            '<button type="button" data-action="living-mode" data-mode="budget" aria-pressed="' + (!isBalance) + '">월 예산 기준</button>' +
            '<button type="button" data-action="living-mode" data-mode="balance" aria-pressed="' + isBalance + '">통장 잔액(검산)</button>' +
          '</div>' +
          '<button type="button" class="btn ghost sm living-set-btn" data-action="open-living-budget" aria-label="예산·카테고리 설정">⚙ 설정</button>' +
        '</div>' +
      '</div>' +
      '<div class="lb-rule">한 달 예산 <b>' + C.won(cfg.monthlyBudget) + '원</b> · 평일 <b>' + C.won(lp.baseWeekdayBudget) + '원</b> · ' +
        weekendLabel + ' <b>' + C.won(lp.baseWeekendBudget) + '원</b> · ' + avgNote + '</div>' +
      '<div class="lb-main">' +
        '<div class="lb-main-head"><span class="lb-main-label">' + mainLabel + '</span>' + remText + '</div>' +
        '<div class="lb-main-row"><span class="lb-main-val' + (mainVal < 0 ? ' over' : '') + '">' + C.won(mainVal) + '원</span>' + deltaHTML + '</div>' +
        '<div class="lb-main-sub">' + subText + '</div>' +
      '</div>' +
      crossHTML +
      (pills ? '<div class="lb-pills">' + pills + '</div>' : '<div class="tiny muted" style="margin-top:8px">포함할 생활비 카테고리를 설정에서 선택해 주세요.</div>') +
    '</section>';
  }

  /* ================================================================ 캘린더 */
  function viewCalendar() {
    var m = ensureMonth(ui.ym);
    var today = C.todayStr();
    var days = C.calendarMonth(m, { today: today });
    var lp = C.livingDailyPlan(m, state, today);
    var p = C.parseYM(ui.ym);
    var firstWeekday = C.weekdayOf(ui.ym, 1);
    var prevYM = C.addMonths(ui.ym, -1);
    var prevDays = C.daysInMonth(prevYM);
    var nextYM = C.addMonths(ui.ym, 1);
    var totalCells = Math.ceil((firstWeekday + days.length) / 7) * 7;
    var head = ['일', '월', '화', '수', '목', '금', '토'].map(function (d, i) {
      return '<div class="' + (i === 0 ? 'sun' : i === 6 ? 'sat' : '') + '">' + d + '</div>';
    }).join('');

    var cells = [];
    for (var i = 0; i < firstWeekday; i++) {
      var pd = prevDays - firstWeekday + 1 + i;
      cells.push('<button type="button" class="cal-cell other" data-action="jump-day" data-ym="' + prevYM + '" data-day="' + pd + '"><span class="dnum">' + C.parseYM(prevYM).month + '.' + pd + '</span></button>');
    }
    days.forEach(function (d) {
      var cls = 'cal-cell';
      if (d.weekday === 0) cls += ' sun';
      if (d.weekday === 6) cls += ' sat';
      if (d.date === today) cls += ' today';
      var ld = lp.days[d.day];
      var lines = '';
      if (ld) {
        lines += '<span class="cal-bgt' + (ld.weighted ? ' wknd' : '') + '">예<span class="cal-sp"> </span>' + compactWon(ld.budget) + '</span>';
        if (ld.spent !== 0) {
          lines += '<span class="cal-spent">쓴<span class="cal-sp"> </span>' + compactWon(ld.spent) + '</span>';
        } else if (ld.isPast || ld.isToday) {
          lines += '<span class="cal-spent muted">쓴<span class="cal-sp"> </span>0</span>';
        }
        if (ld.isToday) {
          lines += '<span class="cal-diff ' + (ld.diff >= 0 ? 'pos' : 'neg') + '">' + (ld.diff >= 0 ? '남<span class="cal-sp"> </span>' + compactWon(ld.diff) : '-' + compactWon(-ld.diff)) + '</span>';
        } else if (ld.isPast) {
          lines += '<span class="cal-diff ' + (ld.diff >= 0 ? 'pos' : 'neg') + '">' + (ld.diff >= 0 ? '+' + compactWon(ld.diff) : '-' + compactWon(-ld.diff)) + '</span>';
        }
      }
      if (d.income) lines += calLine('income', d.income);
      if (d.fixed) lines += calLine('fixed', d.fixed);
      cells.push('<button type="button" class="' + cls + '" data-action="open-day" data-date="' + d.date + '">' +
        '<span class="dnum">' + d.day + (ld && ld.holiday ? '<em class="cal-hol">공</em>' : '') + '</span>' + lines + '</button>');
    });
    for (var j = cells.length; j < totalCells; j++) {
      var nd = j - (firstWeekday + days.length) + 1;
      cells.push('<button type="button" class="cal-cell other" data-action="jump-day" data-ym="' + nextYM + '" data-day="' + nd + '"><span class="dnum">' + C.parseYM(nextYM).month + '.' + nd + '</span></button>');
    }

    var isMobile = typeof window !== 'undefined' && window.innerWidth <= 680;
    var weeklyOnly = isMobile && !ui.calExpanded;
    var displayCells = cells;
    if (weeklyOnly) {
      var targetIdx = -1;
      var curDayNum = ui.ym === today.slice(0, 7) ? Number(today.slice(8, 10)) : 1;
      targetIdx = firstWeekday + curDayNum - 1;
      var weekStart = Math.floor(targetIdx / 7) * 7;
      displayCells = cells.slice(weekStart, weekStart + 7);
    }

    var noSpendList = C.noSpendDays(m, { today: today });
    /* v1.8.3 — 월별 가계부에 있던 ‘N월 지출 비중’ 도넛 카드를 캘린더 아래로 옮겼습니다. */
    var cb = C.categoryBreakdown(m, state.months);
    var donutTotal = cb.reduce(function (a, b) { return a + b.amount; }, 0);
    var legend = cb.length ? cb.map(function (c, i) {
      return '<div class="legend-row"><span class="sw" style="background:' + palette()[i % palette().length] + '"></span>' +
        '<span class="nm">' + esc(c.category) + '</span>' +
        '<span class="am">' + C.won(c.amount) + '원 <b class="muted tiny">' + pctLabel(c.pct) + '</b></span></div>';
    }).join('') : '<div class="empty-note">아직 지출 내역이 없습니다.</div>';
    var donutCard = card(p.month + '월 지출 비중', '실지출 기준',
      '<div class="donut-wrap">' + donutSVG(cb, donutTotal, '총 지출', C.won(donutTotal) + '원') +
      '<div class="donut-legend">' + legend + '</div></div>');
    return '<section class="card">' +
      '<div class="card-head"><div><h2>' + p.year + '년 ' + p.month + '월 캘린더' + (weeklyOnly ? ' · 이번 주' : '') + '</h2>' +
      '<span class="hint">쓴 돈은 \'쓴 O.O만\', 예산 차이는 초록(+)·빨강(-)으로 표시돼요</span></div>' +
      (isMobile ? '<button type="button" class="btn ghost sm" data-action="cal-toggle-expand">' + (ui.calExpanded ? '이번 주만 보기 ▲' : '월 전체 펼치기 ▼') + '</button>' : '') +
      '</div>' +
      '<div class="tiny muted" style="margin-bottom:8px">이번 달 무지출 Day <b>' + noSpendList.length + '일</b>' +
      (noSpendList.length ? ' · ' + noSpendList.join(', ') + '일' : '') + '</div>' +
      '<div class="cal-head">' + head + '</div>' +
      '<div class="cal-grid' + (weeklyOnly ? ' weekly' : '') + '">' + displayCells.join('') + '</div>' +
      '<div class="cal-legend" style="margin-top:10px">' +
      '<span><i style="background:var(--primary)"></i>수입</span>' +
      '<span><i style="background:#2f6f9e"></i>고정지출</span>' +
      '<span><i style="background:#238a55"></i>예산 여유(+)</span>' +
      '<span><i style="background:#d14343"></i>예산 초과(-)</span>' +
      '</div></section>' + donutCard;
  }

  /* ================================================================ 통장 */
  /* v1.7.0부터 예비비 탭을 [통장]으로 바꾸고 카드는 [카드] 탭으로 나눴습니다.
     - 통장 탭: 통장(kind !== 'card')만 보여 주고, 연결한 카드의 이번 달 출금 예정과
       출금 후 예상 잔액을 함께 보여 줍니다.
     - 카드 탭: 카드 결제 예정·선결제·청구할인/보정·할부 모아보기 (아래 viewCard) */
  /* v1.7.2 — 화살표(◀▶) 대신 카드 왼쪽의 손잡이(6점)를 끌어 순서를 바꿉니다. */
  function accountGripHTML() {
    return '<span class="acc-grip" draggable="true" aria-hidden="true" title="끌어서 순서 바꾸기"></span>';
  }

  function accountDeleteBtn(acc) {
    var what = acc.kind === 'card' ? '카드' : '통장';
    return '<button type="button" class="btn ghost sm acc-del" data-action="del-account" data-id="' + esc(acc.id) +
      '" aria-label="' + esc(acc.name) + ' ' + what + ' 삭제" title="' + esc(acc.name) + ' 삭제">✕</button>';
  }

  /* ---------------------------------------------------------------- 매달 반복 이체 (v1.7.1) */
  function ruleById(id) {
    var hit = null;
    (state.recurringTransfers || []).forEach(function (r) { if (!hit && r && r.id === id) hit = r; });
    return hit;
  }

  function planBankName(id) { return accountName(id) || '삭제된 통장'; }

  /* 어떤 이체 내역(txId)에 묶인 ‘이번 달 예정·완료’ 줄 — 달을 가리지 않고 찾습니다 (v1.7.4). */
  function plansOfTx(txId) {
    var out = [];
    if (!txId) return out;
    Object.keys(state.months).forEach(function (k) {
      var mm = state.months[k];
      ((mm && mm.transferPlans) || []).forEach(function (p) {
        if (p && p.txId && String(p.txId) === String(txId)) out.push({ ym: k, plan: p });
      });
    });
    return out;
  }

  /* 이 이체가 이미 살아 있는 반복 규칙에 묶여 있으면 그 규칙·줄을 돌려줍니다 (v1.7.4). */
  function activeRecurringOfTx(txId) {
    var hit = null;
    plansOfTx(txId).forEach(function (x) {
      var r = ruleById(x.plan.ruleId);
      if (!hit && r && r.active !== false) hit = { ym: x.ym, plan: x.plan, rule: r };
    });
    return hit;
  }

  /* 이번 달 예정 이체 한 줄 — ☐ 예정 · ☑ 완료 · 건너뜀 */
  function planRowHTML(p) {
    var rule = ruleById(p.ruleId);
    var dayLabel = (rule && rule.day === 'last') ? '매월 말일' : C.recurringDayLabel(p.date);
    var title = (dayLabel || '반복 이체') + (p.memo ? ' · ' + p.memo : '');
    var fromName = planBankName(p.from);
    var toName = planBankName(p.to);
    var badge = '<span class="rt-badge ' + p.status + '">' + esc(C.transferPlanLabel(p.status)) + '</span>';
    var check = p.status === 'done'
      ? '<button type="button" class="rt-check on" data-action="rt-toggle" data-id="' + esc(p.id) + '" aria-pressed="true" aria-label="이체 완료 풀기">✓</button>'
      : (p.status === 'skipped'
        ? '<button type="button" class="rt-check skip" data-action="rt-restore" data-id="' + esc(p.id) + '" aria-pressed="false" aria-label="건너뜀 되돌리기">↩</button>'
        : '<button type="button" class="rt-check" data-action="rt-toggle" data-id="' + esc(p.id) + '" aria-pressed="false" aria-label="이체 완료로 체크">☐</button>');
    var note = p.status === 'done'
      ? ' <span class="tiny muted">(' + esc(fromName) + ' - / ' + esc(toName) + ' + 반영)</span>'
      : (p.status === 'skipped'
        ? ' <span class="tiny muted">(이번 달은 보내지 않음 · 잔액 그대로)</span>'
        : ' <span class="tiny muted">(미반영)</span>');
    var actions = p.status === 'skipped'
      ? '<button type="button" class="btn ghost xs" data-action="rt-restore" data-id="' + esc(p.id) + '">되돌리기</button>'
      : '<button type="button" class="btn ghost xs" data-action="rt-edit" data-id="' + esc(p.id) + '">수정</button>' +
        (p.status === 'pending'
          ? '<button type="button" class="btn ghost xs" data-action="rt-skip" data-id="' + esc(p.id) + '">건너뜀</button>'
          : '');
    return '<div class="rt-item ' + p.status + '">' +
      check +
      '<div class="rt-main">' +
      '<div class="rt-title"><span class="rt-name">' + esc(title) + '</span>' + badge + '</div>' +
      '<div class="rt-sub">' + esc(fromName) + ' → ' + esc(toName) +
      (p.edited ? ' <span class="rt-edited">(이번 달만 변경)</span>' : '') + '</div>' +
      '<div class="rt-money">' + C.won(p.amount) + '원' + note + '</div>' +
      '</div>' +
      '<div class="rt-actions">' + actions + '</div>' +
      '</div>';
  }

  /* 통장 탭 맨 위의 ‘이번 달 반복 이체 체크’ — v1.9.0: 기본 접힘(제목 + 건수 요약 + 펼침 화살표),
     머리글을 누르면 펼치고 접습니다. 카드 생활비 자동 예정 이체(auto)는 아래 전용 카드에서 따로 보여 줍니다. */
  function recurringCheckHTML(ym) {
    var allPlans = C.transferPlansOf(state.months[ym], ym);
    var plans = allPlans.filter(function (p) { return !p.auto; });
    if (!plans.length) return '';
    var pending = plans.filter(function (p) { return p.status === 'pending'; }).length;
    var done = plans.filter(function (p) { return p.status === 'done'; }).length;
    var skipped = plans.filter(function (p) { return p.status === 'skipped'; }).length;
    var count = '이체 예정 ' + pending + '건 · 완료 ' + done + '건' + (skipped ? ' · 건너뜀 ' + skipped + '건' : '');
    return '<section class="card rt-card' + (ui.rtOpen ? '' : ' collapsed') + '">' +
      '<button type="button" class="rt-head-toggle" data-action="rt-card-toggle" aria-expanded="' + (!!ui.rtOpen) + '">' +
        '<span class="rt-head-title"><h2>이번 달 반복 이체 체크</h2>' +
        '<span class="tiny muted rt-head-count">' + esc(count) + '</span></span>' +
        '<span class="rt-chev" aria-hidden="true">▾</span>' +
      '</button>' +
      (ui.rtOpen
        ? '<div class="rt-card-body">' +
          '<div class="hint tiny muted rt-count">☑ 체크한 이체만 통장 잔액에 반영돼요 · 체크 전에 ‘수정’을 누르면 이번 달만 통장을 바꿀 수 있어요</div>' +
          '<div class="rt-list">' + plans.map(planRowHTML).join('') + '</div>' +
          '<div class="rt-notes">' +
          '<div>· 기본 반복 규칙은 그대로 유지되고, 이번 달만 다른 통장·금액으로 보낼 수 있어요</div>' +
          '<div>· 이번 달만 안 보낸 건 ‘건너뜀’으로 정리하면 잔액은 그대로예요</div>' +
          '</div></div>'
        : '') +
      '</section>';
  }

  /* 통장 탭 맨 아래의 ‘등록된 매달 반복 이체’ — 해제하면 다음 달부터 나오지 않습니다.
     v1.9.0 — 규칙마다 ‘저축 포함’ 토글과 ‘나누기’(합친 규칙을 여러 개로 분리) 버튼을 둡니다. */
  function recurringRulesHTML() {
    var rules = (state.recurringTransfers || []).slice();
    if (!rules.length) return '';
    rules.sort(function (x, y) {
      return (String(x.startYm) + String(x.id)).localeCompare(String(y.startYm) + String(y.id));
    });
    var rows = rules.map(function (r) {
      return '<div class="rt-rule-row">' +
        '<div class="rt-rule-main"><b>' + esc(r.memo || '반복 이체') + '</b>' +
        ' <span class="tiny muted">' + esc(planBankName(r.from)) + ' → ' + esc(planBankName(r.to)) +
        ' · ' + esc(C.fixedDayLabel(r.day) || '매월') + ' · ' + C.won(r.amount) + '원</span>' +
        (r.includeInSavings ? ' <span class="badge-savings">저축 포함</span>' : '') +
        (r.active === false ? ' <span class="badge-flag">해제됨</span>' : '') +
        '</div>' +
        '<div class="rt-rule-actions">' +
        (r.active === false ? '' :
          '<button type="button" class="btn ghost xs' + (r.includeInSavings ? ' on' : '') + '" data-action="rule-savings" data-id="' + esc(r.id) + '" aria-pressed="' + (!!r.includeInSavings) + '">' +
          (r.includeInSavings ? '저축 포함 ✓' : '저축 포함') + '</button>' +
          '<button type="button" class="btn ghost xs" data-action="rule-split-open" data-id="' + esc(r.id) + '" title="합쳐진 반복 이체를 여러 개로 나누기">✂ 나누기</button>' +
          '<button type="button" class="btn ghost xs" data-action="rt-rule-off" data-id="' + esc(r.id) + '">해제</button>') +
        '</div>' +
        '</div>';
    }).join('');
    return '<section class="card rt-rules-card">' +
      '<div class="card-head"><h2>등록된 매달 반복 이체</h2>' +
      '<span class="hint">해제하면 다음 달 예정에서 빠지고, 이미 완료한 이체는 그대로 남아요</span></div>' +
      rows + '</section>';
  }

  /* 카드 생활비 자동 예정 이체 (v1.9.0) — 아직 카드 출금 통장으로 옮기지 않은 ‘예정’ 이체.
     실제 은행 이체 후 [확정]을 누르면 통장 잔액에 반영됩니다. 주간/월말 일괄 확정 버튼도 여기에 둡니다. */
  function endOfWeekStr(today) {
    var p = String(today || C.todayStr()).split('-');
    var d = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
    var wd = d.getDay();               /* 0=일 … 6=토 */
    d.setDate(d.getDate() + ((7 - wd) % 7));
    return d.getFullYear() + '-' + C.pad2(d.getMonth() + 1) + '-' + C.pad2(d.getDate());
  }

  function pendingAutoList() {
    var items = [];
    Object.keys(state.months).sort().forEach(function (k) {
      var m = state.months[k];
      ((m && m.transferPlans) || []).forEach(function (p) {
        if (p && p.status === 'pending' && p.auto) items.push({ ym: k, plan: p });
      });
    });
    items.sort(function (a, b) {
      var d = String(a.plan.date).localeCompare(String(b.plan.date));
      return d !== 0 ? d : String(a.plan.id).localeCompare(String(b.plan.id));
    });
    return items;
  }

  function autoCardTransferHTML(ym) {
    var items = pendingAutoList();
    var cfg = C.normalizeLivingBudget(state.settings.livingBudget);
    var livingBank = C.findLivingBank(state.accounts, cfg);
    var livingBal = livingBank ? accBalance(livingBank, ym) : null;
    var outAll = livingBank ? C.pendingOutTotal(state.months, livingBank.id) : { total: 0, count: 0 };
    var today = C.todayStr();
    var weekEnd = endOfWeekStr(today);
    var monthItems = items.filter(function (x) { return String(x.plan.date).slice(0, 7) === ym; });
    var weekItems = items.filter(function (x) { return String(x.plan.date) <= weekEnd; });
    var sumOf = function (list) { return list.reduce(function (a, x) { return a + C.num(x.plan.amount); }, 0); };
    if (!items.length && cfg.cardAutoTransfer === false) return '';
    var warn = '';
    if (livingBank && outAll.total > livingBal) {
      warn = '<div class="auto-warn">⚠ 예정 이체 합계 <b>' + C.won(outAll.total) + '원</b>이 생활비통장 잔액 <b>' + C.won(livingBal) + '원</b>보다 ' +
        C.won(outAll.total - livingBal) + '원 많아요.</div>';
    }
    var rows = items.map(function (x) {
      var p = x.plan;
      return '<div class="auto-row">' +
        '<div class="auto-main"><b>' + esc(accountName(p.from) || '생활비통장') + ' → ' + esc(accountName(p.to) || '카드 통장') + '</b>' +
        ' <span class="tiny muted">' + esc(String(p.date).slice(5).replace('-', '.')) + (String(p.date).slice(0, 7) !== ym ? ' · ' + esc(String(p.date).slice(0, 7)) : '') + '</span>' +
        '<div class="tiny muted">' + esc(p.memo || '카드 생활비') + '</div></div>' +
        '<div class="auto-money">' + C.won(p.amount) + '원</div>' +
        '<button type="button" class="btn sm primary" data-action="auto-confirm" data-ym="' + esc(x.ym) + '" data-id="' + esc(p.id) + '">확정</button>' +
        '</div>';
    }).join('');
    return '<section class="card auto-card">' +
      '<div class="card-head"><h2>카드값 자동 이체 예정</h2>' +
      '<span class="hint">카드로 쓴 생활비가 생활비통장 → 카드 출금 통장으로 ‘예정’ 상태로 잡혀 있어요' +
      (cfg.cardAutoTransfer === false ? ' · 지금은 자동 생성을 꺼 둔 상태예요' : '') + '</span></div>' +
      warn +
      (items.length
        ? '<div class="auto-list">' + rows + '</div>' +
          '<div class="auto-batch">' +
          '<button type="button" class="btn sm" data-action="auto-confirm-week"' + (weekItems.length ? '' : ' disabled') + '>이번 주 일괄 확정 (' +
            weekItems.length + '건 · ' + C.won(sumOf(weekItems)) + '원)</button>' +
          '<button type="button" class="btn sm" data-action="auto-confirm-month"' + (monthItems.length ? '' : ' disabled') + '>이번 달 일괄 확정 (' +
            monthItems.length + '건 · ' + C.won(sumOf(monthItems)) + '원)</button>' +
          '</div>' +
          '<div class="tiny muted auto-note">실제 은행 이체를 한 뒤 [확정]을 누르면 두 통장 잔액에 반영돼요. 이번 주 = 오늘(포함)부터 일요일까지, 이번 달 = 이 달 예정 전체.</div>'
        : (cfg.cardAutoTransfer === false
          ? '<div class="empty-note tiny">설정 → 생활비 일일 예산에서 <b>카드값 자동 이체</b>를 켜면 카드 생활비 지출을 자동으로 예정 이체로 잡아 줘요.</div>'
          : '<div class="empty-note tiny">지금은 아직 옮기지 않은 예정 이체가 없어요. 생활비 카테고리 카드 지출을 넣으면 여기에 [예정]으로 자동 생성돼요.</div>')) +
      '</section>';
  }

  function confirmAutoPlan(ym, planId, silent) {
    var m = state.months[ym];
    if (!m || !Array.isArray(m.transferPlans)) return null;
    var plan = null;
    m.transferPlans.forEach(function (p) { if (!plan && p && p.id === planId) plan = p; });
    if (!plan || plan.status !== 'pending') return null;
    var tx = C.completeTransferPlan(m, plan);
    if (!tx) return null;
    if (!silent) {
      persist(); render();
      toast(accountName(plan.from) + ' → ' + accountName(plan.to) + ' ' + C.won(plan.amount) + '원 확정 — 두 통장 잔액에 반영했어요', 3200);
    }
    return tx;
  }

  function confirmAutoBatch(scope) {
    var ym = ui.ym;
    var today = C.todayStr();
    var weekEnd = endOfWeekStr(today);
    var items = pendingAutoList().filter(function (x) {
      if (scope === 'week') return String(x.plan.date) <= weekEnd;
      return String(x.plan.date).slice(0, 7) === ym;
    });
    if (!items.length) { toast(scope === 'week' ? '이번 주에 확정할 예정 이체가 없어요' : '이 달에 확정할 예정 이체가 없어요'); return; }
    var total = 0, count = 0;
    items.forEach(function (x) {
      var tx = confirmAutoPlan(x.ym, x.plan.id, true);
      if (tx) { total += C.num(x.plan.amount); count += 1; }
    });
    persist(); render();
    toast((scope === 'week' ? '이번 주' : '이번 달') + ' 예정 이체 ' + count + '건 · ' + C.won(total) + '원을 한꺼번에 확정했어요', 3400);
  }

  /* ---------------------------------------------------------------- 반복 이체 체크 동작 */
  function findPlan(ym, planId) {
    var m = ensureMonth(ym);
    var hit = null;
    (m.transferPlans || []).forEach(function (p) { if (!hit && p && p.id === planId) hit = p; });
    return { month: m, plan: hit };
  }

  function findTxById(id) {
    var hit = null;
    Object.keys(state.months).forEach(function (k) {
      ((state.months[k] || {}).txs || []).forEach(function (t) { if (!hit && t && t.id === id) hit = t; });
    });
    return hit;
  }

  /* ☐ → ☑ : 그 달에 실제 이체 내역을 만들어 두 통장 잔액에 반영합니다. */
  function markPlanDone(month, plan) {
    if (!plan || plan.status === 'done') return null;
    if (!plan.from || !plan.to || plan.from === plan.to) {
      toast('보내는·받는 통장을 먼저 정해 주세요');
      return null;
    }
    return C.completeTransferPlan(month, plan);
  }

  /* ☑ → ☐ : 만들어 둔 이체 내역을 지워 잔액을 되돌립니다. */
  function markPlanPending(plan) {
    if (!plan) return false;
    return C.reopenTransferPlan(state.months, plan);
  }

  function toggleTransferPlan(planId) {
    var hit = findPlan(ui.ym, planId);
    var plan = hit.plan;
    if (!plan) return;
    if (plan.status === 'done') {
      markPlanPending(plan);
      persist(); render();
      toast('이체 완료를 풀었어요 — 두 통장 잔액도 원래대로 돌려놨어요', 3200);
      return;
    }
    var tx = markPlanDone(hit.month, plan);
    if (!tx) return;
    persist(); render();
    toast(planBankName(plan.from) + ' → ' + planBankName(plan.to) + ' ' + C.won(plan.amount) +
      '원을 이체 완료로 반영했어요', 3200);
  }

  function skipTransferPlan(planId) {
    var hit = findPlan(ui.ym, planId);
    var plan = hit.plan;
    if (!plan || plan.status === 'skipped') return;
    if (plan.status === 'done') markPlanPending(plan);
    plan.status = 'skipped';
    plan.txId = '';
    persist(); render();
    toast('이번 달은 건너뜀으로 정리했어요 — 통장 잔액은 그대로예요', 3000);
  }

  function restoreTransferPlan(planId) {
    var hit = findPlan(ui.ym, planId);
    var plan = hit.plan;
    if (!plan) return;
    plan.status = 'pending';
    plan.txId = '';
    persist(); render();
    toast('이번 달 예정 이체로 되돌렸어요');
  }

  /* 이번 달 예정 이체 수정 — 보내는·받는 통장, 날짜, 금액, 메모.
     ‘이번 달만 수정’이 체크돼 있으면(기본) 이번 달 줄만 바뀌고 반복 규칙은 그대로입니다. */
  function openPlanEditModal(planId) {
    var ym = ui.ym;
    var hit = findPlan(ym, planId);
    var plan = hit.plan;
    if (!plan) return;
    var banks = accountList().filter(function (a) { return C.normalizeAccountKind(a.kind) !== 'card'; });
    function bankOpts(sel) {
      return banks.map(function (a) {
        return '<option value="' + esc(a.id) + '"' + (a.id === sel ? ' selected' : '') + '>' + esc(accountOptionLabel(a)) + '</option>';
      }).join('');
    }
    var lastDay = C.daysInMonth(ym);
    var body =
      '<div class="form-grid">' +
      '<div class="field"><label for="rtpFrom">보내는 통장 (이번 달만 변경 가능)</label>' +
      (banks.length ? '<select id="rtpFrom">' + bankOpts(plan.from) + '</select>'
        : '<div class="tx-hint warn">통장이 없어요. 통장 탭에서 먼저 추가해 주세요.</div>') + '</div>' +
      '<div class="field"><label for="rtpTo">받는 통장</label>' +
      (banks.length ? '<select id="rtpTo">' + bankOpts(plan.to) + '</select>'
        : '<div class="tx-hint warn">통장이 없어요.</div>') + '</div>' +
      '<div class="field"><label for="rtpDate">날짜</label>' +
      '<input id="rtpDate" type="date" value="' + esc(plan.date) + '" min="' + esc(ym + '-01') + '" max="' + esc(ym + '-' + C.pad2(lastDay)) + '"></div>' +
      '<div class="field"><label for="rtpAmount">금액</label>' +
      '<input id="rtpAmount" type="text" inputmode="numeric" value="' + esc(C.won(plan.amount)) + '"></div>' +
      '<div class="field full"><label for="rtpMemo">메모</label>' +
      '<input id="rtpMemo" type="text" value="' + esc(plan.memo) + '" placeholder="예: 연간 구독 적립"></div>' +
      '</div>' +
      '<label class="rt-only-toggle" for="rtpOnlyThis"><input type="checkbox" id="rtpOnlyThis" checked>' +
      '<span>이번 달만 수정 (다음 달은 기존 통장·금액 유지)</span></label>' +
      '<div class="tx-hint">체크를 풀면 매달 반복 규칙까지 함께 바뀌어 다음 달 예정에도 적용돼요.</div>';
    var footer = '<button type="button" class="btn" data-action="close-modal">취소</button>' +
      '<button type="button" class="btn" data-action="rt-save" data-mode="save" data-id="' + esc(plan.id) + '">저장만 하기</button>' +
      '<button type="button" class="btn primary" data-action="rt-save" data-mode="done" data-id="' + esc(plan.id) + '">저장 + 바로 완료</button>';
    openModal(modalShell('이번 달 예정 이체 수정', body, footer, 'narrow'));
  }

  /* 반복 규칙이 바뀌면 아직 체크하지 않은 뒤 달 예정 줄도 같은 값으로 맞춥니다. */
  function applyRuleToPending(ruleId) {
    var rule = ruleById(ruleId);
    if (!rule) return;
    Object.keys(state.months).forEach(function (k) {
      var m = state.months[k];
      if (!m || !Array.isArray(m.transferPlans)) return;
      if (k < rule.startYm) return;
      m.transferPlans.forEach(function (p) {
        if (!p || p.ruleId !== rule.id || p.status !== 'pending' || p.edited) return;
        p.from = rule.from; p.to = rule.to; p.amount = rule.amount; p.memo = rule.memo;
        p.date = C.recurringTransferDate(rule, k);
      });
    });
  }

  function savePlanEdit(planId, mode) {
    var ym = ui.ym;
    var hit = findPlan(ym, planId);
    var plan = hit.plan;
    if (!plan) return;
    var fromEl = document.getElementById('rtpFrom');
    var toEl = document.getElementById('rtpTo');
    var from = fromEl ? fromEl.value : plan.from;
    var to = toEl ? toEl.value : plan.to;
    if (!from || !to) { toast('보내는·받는 통장을 골라 주세요'); return; }
    if (from === to) { toast('보내는 통장과 받는 통장이 같아요. 다른 통장을 골라 주세요'); return; }
    var amountEl = document.getElementById('rtpAmount');
    var amount = C.num(amountEl ? amountEl.value : plan.amount);
    if (amount <= 0) { toast('금액을 입력해 주세요'); return; }
    var memoEl = document.getElementById('rtpMemo');
    var dateEl = document.getElementById('rtpDate');
    var date = (dateEl && dateEl.value) || plan.date;
    /* 날짜는 이번 달 안으로 — 다른 달을 골랐으면 이번 달의 같은 일로 맞춥니다 */
    var day = Math.min(Math.max(Number(String(date).slice(8, 10)) || 1, 1), C.daysInMonth(ym));
    plan.date = ym + '-' + C.pad2(day);
    plan.from = from;
    plan.to = to;
    plan.amount = amount;
    plan.memo = memoEl ? memoEl.value.trim() : plan.memo;
    plan.edited = true;
    /* 체크를 풀었으면 다음 달부터도 같은 통장·금액·날짜로 */
    var onlyThis = document.getElementById('rtpOnlyThis');
    var rule = ruleById(plan.ruleId);
    var ruleChanged = !!(rule && onlyThis && !onlyThis.checked);
    if (ruleChanged) {
      rule.from = from;
      rule.to = to;
      rule.amount = amount;
      rule.memo = plan.memo;
      if (rule.day !== 'last') rule.day = day;
      applyRuleToPending(rule.id);
    }
    /* 이미 완료한 줄을 고쳤으면 그 이체 내역도 같은 값으로 */
    if (plan.txId) {
      var tx = findTxById(plan.txId);
      if (tx) { tx.date = plan.date; tx.from = from; tx.to = to; tx.amount = amount; tx.memo = plan.memo; }
    }
    if (mode === 'done' && plan.status !== 'done') markPlanDone(hit.month, plan);
    persist();
    closeModal();
    render();
    toast(mode === 'done'
      ? '이번 달 예정 이체를 고치고 바로 완료로 반영했어요'
      : (ruleChanged ? '이번 달과 매달 반복 규칙을 함께 고쳤어요' : '이번 달 예정 이체만 고쳤어요 — 다음 달은 그대로예요'), 3200);
  }

  /* 반복 규칙 해제 — 다음 달 예정에서 빼고, 이미 완료한 이체는 그대로 둡니다. */
  function removeRuleFlow(ruleId) {
    var rule = ruleById(ruleId);
    if (!rule) return;
    var msg = '매달 반복 이체 ‘' + (rule.memo || '반복 이체') + '’를 해제할까요?\n' +
      '다음 달 예정에서 빠지고, 이미 완료한 이체는 그대로 남습니다.';
    if (!window.confirm(msg)) return;
    state.recurringTransfers = (state.recurringTransfers || []).filter(function (r) { return r.id !== ruleId; });
    C.removeRecurringRule(state.months, ruleId, ui.ym);
    persist();
    render();
    toast('매달 반복 이체를 해제했어요');
  }

  function bankAccountHTML(acc) {
    var ym = ui.ym;
    var bal = accBalance(acc, ym);
    var net = C.transferNet(state.months, acc.id, C.accountSince(acc));
    var incomeIn = C.incomeNet(state.months, acc.id, C.accountSince(acc));
    var expOut = C.expenseNet(state.months, acc);
    var refundIn = C.refundNet(state.months, acc.id, C.accountSince(acc));
    var preOut = C.prepayNet(state.accounts, acc.id);
    var since = C.accountSince(acc);
    var open = !!ui.accOpen[acc.id];

    var checkLine = '';
    if (acc.bankCheckedBalance != null) {
      var chkDiff = C.num(acc.bankCheckedBalance) - bal;
      checkLine = '<div class="tiny muted bank-check-line">은행 잔액 ' + C.won(acc.bankCheckedBalance) + '원 확인' +
        (acc.bankCheckedAt ? ' (' + esc(acc.bankCheckedAt) + ')' : '') + ' · 앱 잔액과 차이 <b class="' + (chkDiff === 0 ? '' : (chkDiff > 0 ? 'pos' : 'neg')) + '">' +
        (chkDiff > 0 ? '+' : '') + C.won(chkDiff) + '원</b></div>';
    }

    var head = '<header class="acc-head" data-action="acc-toggle" data-id="' + esc(acc.id) + '" role="button" tabindex="0" aria-expanded="' + open + '" title="눌러서 펼치기/접기">' +
      '<div class="acc-head-main"><div class="acc-name"><span class="badge-kind bank">' + C.accountKindLabel(acc.kind) + '</span>' + esc(acc.name) +
      (acc.isLoan ? '<span class="badge-flag loan">대출</span>' : '') +
      (acc.includeInSavings ? '<span class="badge-flag">저축 포함</span>' : '') +
      '</div>' +
      '<div class="tiny muted">기초 ' + C.won(acc.opening) + '원' + (since ? ' · 기준일 ' + esc(since) : '') + ' · 기록 ' + (acc.entries || []).length + '건</div>' +
      checkLine + '</div>' +
      '<div class="acc-right"><div class="acc-balance">' + C.won(bal) + '<span class="tiny muted">원</span></div>' +
      '<span class="acc-chev" aria-hidden="true">' + (open ? '▴' : '▾') + '</span></div>' +
      '</header>';

    if (!open) {
      return '<section class="card acc-card acc-collapsed" data-drag-item="account" data-drag-id="' + esc(acc.id) + '">' +
        accountGripHTML() + head + '</section>';
    }

    var series = C.accountSeries(acc, { months: state.months, accounts: state.accounts }).slice(-12).map(function (pt) {
      return { label: pt.date ? pt.date.slice(5).replace('-', '.') : '기초', value: pt.balance };
    });
    /* 직접 기록한 입출금·이체·수입 입금·환급·결제 지출·카드 선결제를 날짜순으로 함께 보여 줍니다 */
    var moves = C.accountMoves(acc, state.months, state.accounts);
    var rows = moves.map(function (mv) {
      var del = mv.kind === 'entry'
        ? '<button type="button" class="gi-del" data-action="del-entry" data-id="' + esc(acc.id) + '" data-eid="' + esc(mv.id) + '" aria-label="기록 삭제">×</button>'
        : (mv.kind === 'transfer'
          ? '<button type="button" class="gi-del" data-action="del-transfer-tx" data-id="' + esc(mv.id) + '" aria-label="이체 내역 삭제">×</button>'
          : (mv.kind === 'prepay'
            ? '<button type="button" class="gi-del" data-action="card-prepay-del" data-cid="' + esc(mv.cardId) + '" data-pid="' + esc(mv.id) + '" aria-label="선결제 취소">×</button>'
            : (mv.kind === 'expense' && mv.fixed
              /* 고정지출에서 온 지출은 고정지출 탭에서 고치고 지우므로 별도 버튼 없이 표시만 */
              ? ''
              : '<button type="button" class="gi-del" data-action="del-tx" data-id="' + esc(mv.id) + '" aria-label="내역 삭제">×</button>')));
      var badge = mv.kind === 'transfer'
        ? '<span class="badge-transfer">⇄ 이체</span> '
        : (mv.kind === 'prepay'
          ? '<span class="badge-prepay">선결제</span> '
          : (mv.kind === 'income'
            ? '<span class="badge-income">수입</span> '
            : (mv.kind === 'refund'
              ? '<span class="badge-refund">환급</span> '
              : (mv.kind === 'expense' ? '<span class="badge-expense">지출</span> ' : ''))));
      var label = mv.memo
        || (mv.kind === 'transfer' ? ('이체 · ' + accountName(mv.other))
          : (mv.kind === 'prepay' ? ('선결제 · ' + (mv.cardName || '카드'))
            : (mv.kind === 'income' ? (mv.category || '수입')
              : (mv.kind === 'refund' ? (mv.category || '환급')
                : (mv.kind === 'expense' ? (mv.category || '지출') : '–')))));
      var html = '<div class="acc-entry' + (mv.kind === 'transfer' ? ' acc-transfer' : (mv.kind === 'income' || mv.kind === 'refund' ? ' acc-income' : (mv.kind === 'expense' || mv.kind === 'prepay' ? ' acc-expense' : ''))) + '">' +
        '<span class="muted tiny">' + esc(mv.date ? mv.date.slice(5) : '–') + '</span>' +
        '<span>' + badge + esc(label) + (mv.fixed ? ' <span class="gi-src">고정지출</span>' : '') + '</span>' +
        '<span class="num ' + (mv.amount >= 0 ? 'pos' : 'neg') + '">' + (mv.amount >= 0 ? '+' : '') + C.won(mv.amount) + '</span>' +
        del + '</div>';
      return { date: String(mv.date || ''), plan: false, html: html };
    });
    /* 이번 달 반복 이체 중 아직 체크하지 않은 ‘예정’ — 잔액에는 넣지 않고 [예정]으로만 보여 줍니다.
       체크(☑)하면 실제 이체 내역이 생겨 위 목록에 ⇄ 이체로 들어옵니다. */
    C.transferPlansOf(monthOf(ym), ym).forEach(function (p) {
      if (p.status !== 'pending') return;
      if (p.from !== acc.id && p.to !== acc.id) return;
      var out = p.from === acc.id;
      var other = accountName(out ? p.to : p.from) || '삭제된 통장';
      rows.push({
        date: p.date, plan: true,
        html: '<div class="acc-entry acc-plan">' +
          '<span class="muted tiny">' + esc(p.date.slice(5)) + '</span>' +
          '<span><span class="badge-plan">예정</span> ' + esc(p.memo || ('반복 이체 · ' + other)) +
          ' <span class="gi-src">잔액 미반영</span></span>' +
          '<span class="num muted">' + (out ? '-' : '+') + C.won(p.amount) + '</span>' +
          '</div>'
      });
    });
    rows.sort(function (x, y) {
      var d = String(y.date).localeCompare(String(x.date));
      if (d !== 0) return d;
      if (x.plan === y.plan) return 0;
      return x.plan ? -1 : 1;
    });
    var moveHTML = rows.length
      ? rows.map(function (r) { return r.html; }).join('')
      : '<div class="empty-note tiny">입출금 기록이 없습니다.</div>';

    /* 이 통장에서 빠져나갈 카드값 — 연결한 카드의 최종 출금 예정액 */
    var linked = accountList().filter(function (c) {
      return c.kind === 'card' && c.linkedBankId && c.linkedBankId === acc.id;
    });
    var forecast = '';
    if (linked.length) {
      var running = bal;
      var frows = linked.map(function (c) {
        var bill = C.cardBill(c, { months: state.months, ym: ym, cardBillingDays: state.settings.cardBillingDays });
        var day = C.billingDayFor(state.settings.cardBillingDays, c.name);
        var when = day ? (C.pad2(C.parseYM(ym).month) + '.' + C.pad2(day)) : '청구일 미설정';
        running -= bill.due;
        return '<div class="bbf-row"><span>' + esc(c.name) + ' 출금 예정 (' + esc(when) + ')</span>' +
          '<span class="num ' + (bill.due ? 'neg' : 'muted') + '">' + (bill.due ? '-' + C.won(bill.due) + '원' : '0원') + '</span></div>';
      }).join('');
      forecast = '<div class="bank-forecast">' +
        '<div class="bbf-title">카드 출금 예정</div>' + frows +
        '<div class="bbf-row total"><span>출금 후 예상 잔액</span>' +
        '<span class="num ' + (running < 0 ? 'neg' : 'pos') + '">' + C.won(running) + '원</span></div>' +
        '</div>';
    }

    var sub = '기초 ' + C.won(acc.opening) + '원 · 기록 ' + (acc.entries || []).length + '건';
    var netNote = (incomeIn || net || expOut || preOut || refundIn)
      ? ' · 수입 ' + (incomeIn > 0 ? '+' : '') + C.won(incomeIn) + '원 · 이체 ' + (net > 0 ? '+' : '') + C.won(net) + '원' +
        (expOut ? ' · 지출 -' + C.won(expOut) + '원' : '') + (refundIn ? ' · 환급 +' + C.won(refundIn) + '원' : '') +
        (preOut ? ' · 선결제 -' + C.won(preOut) + '원' : '') + ' 자동 반영'
      : '';
    return '<section class="card acc-card" data-drag-item="account" data-drag-id="' + esc(acc.id) + '">' +
      accountGripHTML() + head +
      '<div class="tiny muted acc-netnote">' + esc(sub) + esc(netNote) + '</div>' +
      forecast +
      (series.length > 1 ? lineSVG(series, { label: acc.name + ' 잔액 추이' }) : '') +
      '<div class="acc-entries">' + moveHTML + '</div>' +
      '<div class="entry-form">' +
      '<input type="date" data-entry-date="' + esc(acc.id) + '" value="' + C.todayStr() + '" aria-label="날짜">' +
      '<input type="text" data-entry-memo="' + esc(acc.id) + '" placeholder="내용 (예: 장보기)" aria-label="내용">' +
      '<input type="text" inputmode="numeric" data-entry-amount="' + esc(acc.id) + '" placeholder="-12,000" aria-label="금액">' +
      '<button type="button" class="btn sm primary" data-action="add-entry" data-id="' + esc(acc.id) + '">추가</button>' +
      '</div>' +
      '<div class="acc-tools">' +
      '<button type="button" class="btn ghost sm" data-action="bank-balance-check" data-id="' + esc(acc.id) + '">🏦 은행 잔액 확인</button>' +
      '<button type="button" class="btn ghost sm" data-action="edit-account" data-id="' + esc(acc.id) + '">수정</button>' +
      accountDeleteBtn(acc) +
      '</div>' +
      '</section>';
  }

  function viewBank() {
    var ym = ui.ym;
    var p = C.parseYM(ym);
    var m = ensureMonth(ym);   /* 이번 달 반복 이체 예정 줄을 여기서 만들어 둡니다 */
    /* v1.8.3 — 월별 가계부에 있던 ‘⇄ 이번 달 이체’ 배너를 통장 탭 상단으로 옮겼습니다. */
    var s = C.monthSummary(m, state.months);
    var list = accountList();
    var banks = list.filter(function (a) { return a.kind !== 'card'; });
    var cards = list.filter(function (a) { return a.kind === 'card'; });
    var total = C.accountsTotal(banks, { months: state.months, accounts: state.accounts });
    var cardDue = cards.reduce(function (s, c) {
      return s + C.cardBill(c, { months: state.months, ym: ym, cardBillingDays: state.settings.cardBillingDays }).due;
    }, 0);
    var savingsTotal = C.savingsAccountsTotal(banks, { months: state.months, accounts: state.accounts });
    var savingsCount = banks.filter(function (b) { return b.includeInSavings; }).length;

    var anyOpen = banks.some(function (b) { return !!ui.accOpen[b.id]; });
    var allOpen = banks.length > 0 && banks.every(function (b) { return !!ui.accOpen[b.id]; });
    var bankHTML = banks.map(bankAccountHTML).join('');
    var toggleAllLabel = allOpen ? '모두 접기' : '모두 펼치기';
    return '<section class="card bill-summary"><div class="card-head">' +
      '<h2>통장 (' + p.year + '년 ' + p.month + '월 기준)</h2>' +
      '<span class="hint">통장 잔액에 이체·수입·환급·결제 지출·카드 선결제가 자동으로 반영돼요</span>' +
      '<div class="filters"><button type="button" class="btn sm primary" data-action="add-bank">＋ 통장 추가</button></div></div>' +
      '<div class="bill-sum">' +
      '<div class="bill-sum-item"><div class="bill-sum-label">통장 합계</div>' +
      '<div class="bill-sum-value">' + C.won(total) + '<small>원</small></div>' +
      '<div class="bill-sum-sub">통장 ' + banks.length + '개 · 기초 + 입출금 + 이체 + 수입 + 환급 - 지출 - 선결제</div></div>' +
      '<div class="bill-sum-item"><div class="bill-sum-label">' + esc(p.month + '월 카드 출금 예정 합계') + '</div>' +
      '<div class="bill-sum-value ' + (cardDue ? 'neg' : '') + '">' + (cardDue ? '-' : '') + C.won(cardDue) + '<small>원</small></div>' +
      '<div class="bill-sum-sub">' + (cards.length
        ? '카드 ' + cards.length + '개 · 선결제·청구할인 반영 후'
        : '등록된 카드가 없습니다') + '</div></div>' +
      '</div>' +
      '<div class="tiny muted bill-note">※ 카드를 이 통장에 연결하면 카드마다 <b>출금 예정 (MM.DD) → 출금 후 예상 잔액</b>을 보여 줘요. 연결은 카드 탭 → 수정에서 고르고, 카드값을 미리 넣으려면 카드 탭의 <b>＋ 선결제</b>를 쓰세요. 일반 이체는 통장끼리만 돼요.</div>' +
      '<div class="tiny muted bank-savings-note">저축 포함 통장 ' + savingsCount + '개 · 합계 ' + C.won(savingsTotal) + '원 (계좌 수정에서 ‘저축 포함’을 바꿀 수 있어요)</div>' +
      '</section>' +
      (s.transferTotal > 0
        ? '<div class="transfer-strip bank"><span class="tname">⇄ 이번 달 이체 ' + C.won(s.transferTotal) + '원</span>' +
          '<span class="tiny muted">지출·수입 합계에는 들어가지 않고, 보내는 곳(-)·받는 곳(+) 계좌 잔액에만 반영돼요.</span></div>'
        : '') +
      recurringCheckHTML(ym) +
      autoCardTransferHTML(ym) +
      '<div class="acc-toolbar">' +
      '<button type="button" class="btn ghost sm" data-action="acc-toggle-all">' + toggleAllLabel + '</button>' +
      '<button type="button" class="btn ghost sm" data-action="open-merge-account">🔀 계정 병합</button>' +
      '</div>' +
      '<section class="acc-grid" data-drag-container="accounts">' + (bankHTML || '<div class="card empty-note">통장을 추가해 보세요. 이체로 잔액을 옮기려면 통장이 2개 이상 있어야 해요.</div>') + '</section>' +
      recurringRulesHTML();
  }

  /* ================================================================ 카드 */
  /* 카드 한 장의 이번 달 청구서 — 전월 사용액(일반+고정지출) → 선결제 → 청구할인·보정 → 최종 출금 예정액 */
  function cardAccountHTML(acc) {
    var ym = ui.ym;
    var p = C.parseYM(ym);
    var prevP = C.parseYM(C.prevYM(ym));
    var nextP = C.parseYM(C.nextYM(ym));
    var prevLast = C.daysInMonth(C.prevYM(ym));
    var bill = C.cardBill(acc, { months: state.months, ym: ym, cardBillingDays: state.settings.cardBillingDays });
    var day = C.billingDayFor(state.settings.cardBillingDays, acc.name);
    var thisUse = C.cardUsage(monthOf(ym), acc.name, state.settings.cardBillingDays);
    var linkedBank = acc.linkedBankId ? accountById(acc.linkedBankId) : null;
    var subLine = '출금 통장: ' + (linkedBank ? esc(linkedBank.name) : '설정 안 함') +
      ' · 결제일 ' + (day ? day + '일' : '미설정');
    /* v1.9.4 — 카드도 통장처럼 기본은 접힘. 헤더를 누르면 청구서 내역이 펼쳐집니다. */
    var open = !!ui.accOpen[acc.id];

    var adjs = (acc.adjustments || []).filter(function (a) { return a.ym === ym; });
    var adjRows = adjs.map(function (a) {
      return '<div class="bill-line sub"><span>· ' + esc(a.memo || '청구할인·보정') + '</span>' +
        '<span class="num neg">' + C.won(a.amount) + '원</span>' +
        '<button type="button" class="gi-del" data-action="card-adj-del" data-id="' + esc(acc.id) +
        '" data-aid="' + esc(a.id) + '" aria-label="청구할인 삭제">×</button></div>';
    }).join('');
    var over = bill.raw < 0
      ? '<div class="bill-line over-note"><span>차감이 사용액보다 ' + C.won(-bill.raw) + '원 많아 0원으로 보여 줘요</span><span></span><span></span></div>'
      : '';

    var head = '<header class="acc-head" data-action="acc-toggle" data-id="' + esc(acc.id) + '" role="button" tabindex="0" aria-expanded="' + open + '" title="눌러서 펼치기/접기">' +
      '<div class="acc-head-main"><div class="acc-name"><span class="badge-kind card">' +
      C.accountKindLabel(acc.kind) + '</span>' + esc(acc.name) + '</div>' +
      '<div class="tiny muted">' + subLine + '</div></div>' +
      '<div class="bill-head-right"><div class="bill-head"><div class="bill-amount">' + (bill.due ? '-' : '') + C.won(bill.due) + '<small>원</small></div>' +
      '<div class="bill-when">' + esc(p.month + '월 ' + (day ? day + '일 결제 예정' : '청구일 미설정')) + '</div></div>' +
      '<span class="acc-chev" aria-hidden="true">' + (open ? '▴' : '▾') + '</span></div></header>';

    if (!open) {
      return '<section class="card acc-card acc-card-bill acc-collapsed" data-drag-item="account" data-drag-id="' + esc(acc.id) + '">' +
        accountGripHTML() + head + '</section>';
    }

    return '<section class="card acc-card acc-card-bill" data-drag-item="account" data-drag-id="' + esc(acc.id) + '">' +
      accountGripHTML() + head +
      '<div class="bill-box"><div class="bill-box-left">' +
      '<div class="bill-box-title">' + esc(prevP.month + '월 사용액 (' + prevP.month + '.01 ~ ' + prevP.month + '.' + prevLast + ')') + '</div>' +
      '<div class="bill-box-sub">일반 지출 ' + C.won(bill.usage.tx) + '원 + 고정지출 ' + C.won(bill.usage.fixed) + '원</div></div>' +
      '<div class="bill-box-total">합계 <b>' + C.won(bill.usage.total) + '원</b></div></div>' +
      '<div class="bill-lines">' +
      '<div class="bill-line"><span>선결제</span><span class="num ' + (bill.prepay ? 'neg' : 'muted') + '">' +
      (bill.prepay ? '-' + C.won(bill.prepay) + '원' : '0원') + '</span>' +
      '<button type="button" class="btn ghost xs" data-action="card-prepay" data-id="' + esc(acc.id) + '">＋ 선결제</button></div>' +
      '<div class="bill-line"><span>청구할인 · 보정</span><span class="num ' + (bill.adjust ? 'neg' : 'muted') + '">' +
      (bill.adjust ? '-' + C.won(bill.adjust) + '원' : '0원') + '</span>' +
      '<button type="button" class="btn ghost xs" data-action="card-adj-open" data-id="' + esc(acc.id) + '">＋ 청구할인·보정</button></div>' +
      adjRows + over +
      '<div class="bill-line total"><span>최종 출금 예정액</span><span class="num">' + C.won(bill.due) + '원</span><span></span></div>' +
      '</div>' +
      '<div class="bill-foot"><span class="bill-pill">' + esc(p.month + '월 누적 사용 ' + C.won(thisUse) + '원') +
      ' <em>(다음 달 ' + nextP.month + '월' + (day ? ' ' + day + '일' : '') + ' 청구 예정)</em></span>' +
      '<div class="bill-actions">' +
      '<button type="button" class="btn ghost sm" data-action="edit-account" data-id="' + esc(acc.id) + '">수정</button>' +
      accountDeleteBtn(acc) +
      '</div></div>' +
      '</section>';
  }

  /* 할부 모아보기 (v1.9.4) — 기본은 접힘. 헤더 아래 합계 요약은 접혀 있어도 항상 보이고,
     헤더를 누르면 기존 개별 할부 목록이 펼쳐집니다. */
  function installmentSectionHTML(ym) {
    var all = C.installmentSummary(state.months, ym);
    var list = all.filter(function (g) { return !g.done; });
    var open = !!ui.instOpen;
    var monthlySum = list.reduce(function (s, g) { return s + C.num(g.monthly); }, 0);
    var remainSum = list.reduce(function (s, g) { return s + C.num(g.remainingAmount); }, 0);
    var hint = '진행 중인 할부만 보여 줘요 · ' + C.parseYM(ym).month + '월 기준';
    var head = list.length
      ? '<button type="button" class="inst-head-toggle" data-action="inst-toggle" aria-expanded="' + open + '" title="눌러서 펼치기/접기">' +
        '<h2>할부 모아보기</h2>' +
        '<span class="inst-head-right"><span class="hint">' + esc(hint) + '</span>' +
        '<span class="inst-chev" aria-hidden="true">' + (open ? '▴' : '▾') + '</span></span></button>'
      : '<div class="card-head"><h2>할부 모아보기</h2><span class="hint">' + esc(hint) + '</span></div>';
    var summary = list.length
      ? '<div class="inst-summary">' +
        '<div class="inst-sum-left">진행 중 <b>' + list.length + '건</b></div>' +
        '<div class="inst-sum-right">' +
        '<div class="inst-sum-pill"><span class="inst-sum-label">월 합계</span> <b>' + C.won(monthlySum) + '원</b></div>' +
        '<div class="inst-sum-pill total"><span class="inst-sum-label">남은 할부 총액</span> <b>' + C.won(remainSum) + '원</b></div>' +
        '</div></div>'
      : '';
    var rows = list.map(function (g) {
      return '<div class="inst-item">' +
        '<div class="inst-main"><b>' + esc(g.name) + '</b>' +
        '<span class="tiny muted">(' + esc(g.method || '카드') + ' · ' + g.n + '/' + g.of + '회차)</span></div>' +
        '<div class="inst-money">월 ' + C.won(g.monthly) + '원</div>' +
        '<div class="inst-sub">남은 ' + g.remainingCount + '회 · ' + C.won(g.remainingAmount) + '원</div>' +
        '</div>';
    }).join('');
    var body = list.length
      ? (open ? '<div class="inst-list">' + rows + '</div>' : '')
      : '<div class="empty-note">진행 중인 할부가 없습니다. 지출을 넣을 때 할부 개월 수를 고르면 여기에 모여요.</div>';
    return '<section class="card inst-card' + (list.length && open ? ' inst-open' : '') + '">' +
      head + summary + body + '</section>';
  }

  function viewCard() {
    var ym = ui.ym;
    var p = C.parseYM(ym);
    var nextP = C.parseYM(C.nextYM(ym));
    var cards = accountList().filter(function (a) { return a.kind === 'card'; });
    var bills = cards.map(function (c) {
      return {
        acc: c,
        bill: C.cardBill(c, { months: state.months, ym: ym, cardBillingDays: state.settings.cardBillingDays }),
        thisUse: C.cardUsage(monthOf(ym), c.name, state.settings.cardBillingDays)
      };
    });
    var dueSum = bills.reduce(function (s, b) { return s + b.bill.due; }, 0);
    var prepaySum = bills.reduce(function (s, b) { return s + b.bill.prepay; }, 0);
    var adjustSum = bills.reduce(function (s, b) { return s + b.bill.adjust; }, 0);
    var useSum = bills.reduce(function (s, b) { return s + b.thisUse; }, 0);
    var cutSum = prepaySum + adjustSum;
    var allCardsOpen = cards.length > 0 && cards.every(function (c) { return !!ui.accOpen[c.id]; });

    return '<section class="card bill-summary"><div class="card-head">' +
      '<h2>카드 결제 (' + p.year + '년 ' + p.month + '월 기준)</h2>' +
      '<span class="hint">전월 사용액에서 선결제·청구할인을 뺀 금액이 이번 달 출금 예정이에요</span>' +
      '<div class="filters"><button type="button" class="btn sm primary" data-action="add-card">＋ 카드 추가</button></div></div>' +
      '<div class="bill-sum cards3">' +
      '<div class="bill-sum-item"><div class="bill-sum-label">' + esc(p.month + '월 카드 결제 예정 합계') + '</div>' +
      '<div class="bill-sum-value ' + (dueSum ? 'neg' : '') + '">' + (dueSum ? '-' : '') + C.won(dueSum) + '<small>원</small></div>' +
      '<div class="bill-sum-sub">' + (cards.length ? '카드 ' + cards.length + '개 · 선결제·청구할인 반영 후' : '등록된 카드가 없습니다') + '</div></div>' +
      '<div class="bill-sum-item"><div class="bill-sum-label">선결제 · 청구할인 차감 합계</div>' +
      '<div class="bill-sum-value ' + (cutSum ? 'neg' : '') + '">' + (cutSum ? '-' : '') + C.won(cutSum) + '<small>원</small></div>' +
      '<div class="bill-sum-sub">선결제 ' + C.won(prepaySum) + '원 · 청구할인 ' + C.won(adjustSum) + '원</div></div>' +
      '<div class="bill-sum-item"><div class="bill-sum-label">' + esc(p.month + '월 누적 사용 (' + nextP.month + '월 청구 예정)') + '</div>' +
      '<div class="bill-sum-value">' + C.won(useSum) + '<small>원</small></div>' +
      '<div class="bill-sum-sub">일반 지출 + 고정지출 합계</div></div>' +
      '</div>' +
      '<div class="tiny muted bill-note">※ 할부는 1회차가 결제한 달 사용액에 들어가고, 2회차부터는 카드 청구일 기준 그 달 사용액으로 잡혀 다음 달에 결제돼요. <b>＋ 선결제</b>는 통장에서 카드로 미리 넣는 돈이라 그 통장 잔액과 이 카드의 최종 출금 예정액에서 함께 빠져요. <b>＋ 청구할인·보정</b>은 통신비 할인처럼 실제 청구서에서 빠지는 금액을 적어 두는 곳이에요.</div>' +
      '</section>' +
      (cards.length
        ? '<div class="acc-toolbar card-toolbar"><span class="tiny muted">카드별 내역 (눌러서 펼치기/접기)</span>' +
          '<button type="button" class="btn ghost sm" data-action="card-toggle-all">' + (allCardsOpen ? '모두 접기' : '모두 펼치기') + '</button></div>'
        : '') +
      '<section class="acc-grid" data-drag-container="accounts">' + (bills.length
        ? bills.map(function (b) { return cardAccountHTML(b.acc); }).join('')
        : '<div class="card empty-note">카드를 추가해 보세요. 카드 이름을 실제 카드 이름(예: 국민카드)과 같게 두면 그 카드로 쓴 지출·고정지출이 자동으로 모여요.</div>') + '</section>' +
      installmentSectionHTML(ym);
  }

  /* ================================================================ 자산관리 */
  /* 주택자금 목표 진행률 카드 (v1.9.0) — 현재 자산, 월 저축, 예정 환급·상여와 진행률.
     목표 금액·예정 환급·예정 상여는 카드 안의 입력칸에서 바로 고칩니다. */
  function housingGoalCard(m) {
    var g = C.normalizeHousingGoal(state.settings && state.settings.housingGoal);
    var nw = C.netWorth(m.assets);
    var saving = C.savingTotal(m);
    var p = C.housingGoalProgress(g, { currentAssets: nw, monthlySavings: saving });
    var pctTextVal = p.target > 0 ? (Math.round(p.pct * 10) / 10).toFixed(1) : '';
    function fld(label, key, val) {
      return '<div class="field"><label for="hg-' + key + '">' + label + '</label>' +
        '<input id="hg-' + key + '" type="text" inputmode="numeric" data-action="housing-goal" data-key="' + key + '" value="' + (val ? C.won(val) : '') + '" placeholder="0"></div>';
    }
    return '<section class="card housing-card">' +
      '<div class="card-head"><h2>🏠 주택자금 목표</h2><span class="hint">목표 금액·예정 환급·예정 상여는 카드 안에서 바로 고칠 수 있어요</span></div>' +
      '<div class="hg-main">' +
        '<div class="hg-top"><div class="hg-pct">' + (p.target > 0 ? pctTextVal + '%' : '목표 미설정') + '</div>' +
        '<div class="hg-sum">현재 자산 ' + C.won(p.currentAssets) + '원 + 예정 환급·상여 ' + C.won(p.upcoming) + '원 = <b>' + C.won(p.available) + '원</b> <span class="muted">/ 목표 ' + C.won(p.target) + '원</span></div></div>' +
        '<div class="hg-bar" aria-hidden="true"><span style="width:' + Math.min(100, p.pct).toFixed(1) + '%"></span></div>' +
        '<div class="hg-meta">' +
          '<span>현재 자산(순자산) <b>' + C.won(p.currentAssets) + '원</b></span>' +
          '<span>월 저축(이번 달) <b>' + C.won(p.monthlySavings) + '원</b></span>' +
          '<span>예정 환급 <b>' + C.won(p.expectedRefund) + '원</b></span>' +
          '<span>예정 상여 <b>' + C.won(p.expectedBonus) + '원</b></span>' +
        '</div>' +
        '<div class="hg-meta hg-meta-line"><span>' + (p.target > 0
          ? (p.reached ? '🎉 목표 달성!' : '남은 금액 <b>' + C.won(p.remaining) + '원</b>' + (p.monthlySavings > 0 ? ' · 월 저축 기준 약 <b>' + p.monthsLeft + '개월</b> 남음' : ''))
          : '목표 금액을 넣으면 진행률이 나타나요') + '</span></div>' +
      '</div>' +
      '<div class="hg-fields form-grid">' +
        fld('목표 금액', 'target', g.target) +
        fld('예정 환급', 'expectedRefund', g.expectedRefund) +
        fld('예정 상여', 'expectedBonus', g.expectedBonus) +
      '</div>' +
      '</section>';
  }

  function viewAssets() {
    var m = ensureMonth(ui.ym);
    var a = m.assets;
    var nw = C.netWorth(a);
    var series = C.assetSeries(ui.year, state.months).filter(function (r) { return r.has; })
      .map(function (r) { return { label: r.month + '월', value: r.netWorth }; });
    var rows = C.assetSeries(ui.year, state.months).map(function (r) {
      var month = state.months[r.ym];
      var ast = month ? month.assets : null;
      return '<tr><td><b>' + r.month + '월</b></td>' +
        '<td class="num">' + (ast ? C.won(ast.deposit) : '–') + '</td>' +
        '<td class="num">' + (ast ? C.won(ast.savings) : '–') + '</td>' +
        '<td class="num">' + (ast ? C.won(ast.invest) : '–') + '</td>' +
        '<td class="num">' + (ast ? C.won(ast.debt) : '–') + '</td>' +
        '<td class="num"><b>' + (ast ? C.won(C.netWorth(ast)) : '–') + '</b></td></tr>';
    }).join('');

    return [
      housingGoalCard(m),
      card(C.parseYM(ui.ym).month + '월 자산', '이번 달 말 기준으로 입력하세요',
        '<div class="asset-inputs" id="assetInputs">' +
        assetField('예금', 'deposit', a.deposit) +
        assetField('적금', 'savings', a.savings) +
        assetField('투자', 'invest', a.invest) +
        assetField('부채', 'debt', a.debt) +
        '</div>' +
        '<div class="networth"><span class="lb">순자산</span><span class="vl" id="netWorthValue">' + C.won(nw) + '원</span></div>'),
      card(ui.year + '년 순자산 추이', '입력한 달만 표시',
        series.length > 1 ? lineSVG(series, { label: '순자산 추이' }) : '<div class="empty-note">두 달 이상 입력하면 추이가 그려집니다.</div>'),
      card(ui.year + '년 월별 자산', '단위: 원',
        '<div class="tiny scroll-hint">표를 옆으로 넘기면 나머지 칸이 보입니다</div>' +
        '<div class="table-scroll"><table class="tx-table"><thead><tr><th>월</th><th class="num">예금</th><th class="num">적금</th><th class="num">투자</th><th class="num">부채</th><th class="num">순자산</th></tr></thead><tbody>' + rows + '</tbody></table></div>')
    ].join('');
  }

  function assetField(label, key, value) {
    return '<div class="field"><label for="asset-' + key + '">' + label + '</label>' +
      '<input id="asset-' + key + '" type="text" inputmode="numeric" data-action="asset" data-key="' + key + '" value="' + (value ? C.won(value) : '') + '" placeholder="0"></div>';
  }

  var VIEWS = { monthly: viewMonthly, fixed: viewFixed, annual: viewAnnual, calendar: viewCalendar, reserve: viewBank, assets: viewAssets, card: viewCard };

  /* ================================================================ 빠른 지출 입력 모드 */
  /* 앱 아이콘 꾹 누르기 → ‘빠른 지출 입력’(manifest shortcuts, ?quick=1)과
     앱 안의 ⚡ 버튼이 이 화면으로 들어옵니다. 한 화면에서 금액·카테고리·결제수단만 골라 저장합니다. */
  function quickTodayInfo() {
    var today = C.todayStr();
    var m = state.months[today.slice(0, 7)];
    var list = (m ? m.txs : []).filter(function (t) {
      return t.date === today && t.type === 'expense';
    });
    return {
      today: today,
      count: list.length,
      sum: list.reduce(function (s, t) { return s + C.num(t.amount); }, 0),
      recent: list.slice(-3).reverse()
    };
  }

  function quickThemeDots() {
    return ['mint', 'gray', 'pink', 'chiikawa'].map(function (t) {
      return '<button type="button" class="theme-dot" data-action="theme" data-value="' + t + '" aria-label="' + esc(THEME_NAME[t]) + ' 테마" aria-pressed="' + (state.theme === t) + '"><i></i>' + esc(THEME_NAME[t]) + '</button>';
    }).join('');
  }

  /* 빠른 입력의 할부 칩 — 자주 쓰는 개월 수만 둡니다(그 밖은 전체 가계부의 지출 입력에서). */
  var QUICK_INST_MONTHS = [1, 2, 3, 6, 12];

  function quickInstHint() {
    var q = ui.quick;
    var months = C.instMonths(q.inst);
    if (months < 2) return '';
    var amount = C.num(q.amount);
    if (amount < 0) return '마이너스 금액은 일시불로만 저장돼요.';
    if (amount === 0) return '금액을 넣으면 달마다 얼마씩 담기는지 보여 드려요.';
    var parts = C.instAmounts(amount, months);
    var today = C.todayStr();
    var bill = C.billingDayFor(state.settings.cardBillingDays, q.method);
    var card = C.billingCardKey(q.method, state.settings.cardBillingDays);
    var dates = C.instDates(today, months, bill);
    var rule = bill
      ? ('1회차 ' + mdShort(dates[0]) + ' · 2회차~ 매월 ' + bill + '일' + (card ? ' (' + card + ')' : ''))
      : ('1회차 ' + mdShort(dates[0]) + ' · 2회차~ 매월 ' + Number(dates[1].slice(8, 10)) + '일');
    return '<b>월 ' + C.won(parts[0]) + '원 × ' + months + '개월</b><span>' + esc(rule) + '</span>';
  }

  function refreshQuickInst() {
    var box = document.getElementById('quickInstPreview');
    if (!box) return;
    var hint = quickInstHint();
    box.hidden = !hint;
    box.innerHTML = hint;
  }

  /* 통장·카드 탭 계좌를 추가·이름 변경·삭제한 뒤에도 빠른 입력의 결제수단 선택이 목록과 맞도록
     화면을 그리기 전에 맞춥니다. 고른 이름이 목록에서 사라졌으면 ‘직접 입력...’으로 살립니다. */
  function syncQuickMethod() {
    var q = ui.quick;
    if (!q) return;
    var names = txMethodOptions().map(function (o) { return o.value; });
    if (q.customOn) {
      q.method = String(q.methodCustom || '').trim();
      return;
    }
    var v = String(q.method || '').trim();
    if (v) {
      var hit = C.matchMethodName(v, names);
      if (hit) { q.method = hit; return; }
      q.customOn = true;
      q.methodCustom = v;
      return;
    }
    q.method = names.length ? names[0] : '';
    q.customOn = !names.length;
  }

  /* 빠른 입력의 카테고리 칩 — 기본 칩(식비·생필품…)에 설정에서 추가한 카테고리를 이름 그대로 더합니다.
     설정에서 지운 카테고리의 칩은 보이지 않습니다. */
  var CATEGORY_EMOJI = {
    '식비': '🍚', '생필품': '🧻', '교통': '🚗', '주거·공과금': '🏠', '통신': '📱',
    '교육': '📚', '의료': '💊', '보험': '🛡️', '여가': '🎬', '의류·미용': '👕',
    '경조사': '💐', '자녀': '🧸', '저축': '🏦', '구독': '📺', '기타': '📦'
  };

  function quickChips() {
    var cats = expenseCategories();
    var out = [];
    var used = [];
    /* v1.7.2 — 설정에서 바꾼 카테고리 순서를 그대로 따라갑니다.
       기본 칩(카페·간식·교통·주유·아이들)은 그 카테고리 자리에 함께 놓입니다. */
    cats.forEach(function (c) {
      var presets = C.QUICK_CATEGORIES.filter(function (q) {
        return q.category === c && used.indexOf(q.label) < 0;
      });
      if (presets.length) {
        presets.forEach(function (q) {
          used.push(q.label);
          out.push({ label: q.label, category: q.category, emoji: q.emoji, memo: q.memo });
        });
        return;
      }
      if (used.indexOf(c) >= 0) return;
      out.push({ label: c, category: c, emoji: CATEGORY_EMOJI[c] || '🏷️', memo: '' });
      used.push(c);
    });
    return out;
  }

  /* 고른 칩 이름 → 저장할 카테고리 (추가한 카테고리는 이름이 곳 카테고리) */
  function quickSaveCategory(label) {
    var cats = expenseCategories();
    var preset = C.quickPresetFor(label);
    if (preset && cats.indexOf(preset.category) >= 0) return { category: preset.category, memo: preset.memo };
    if (label && cats.indexOf(label) >= 0) return { category: label, memo: '' };
    return { category: defaultExpenseCategory(), memo: '' };
  }

  function quickHTML() {
    syncQuickMethod();
    var q = ui.quick;
    var info = quickTodayInfo();
    var dow = '일월화수목금토'.charAt(new Date().getDay());
    var head = C.parseYM(info.today.slice(0, 7));

    var catChips = quickChips().map(function (c) {
      var on = c.label === q.category;
      return '<button type="button" class="quick-chip' + (on ? ' on' : '') + '" data-action="quick-cat" data-value="' + esc(c.label) + '" aria-pressed="' + on + '">' +
        '<span class="qc-emoji" aria-hidden="true">' + c.emoji + '</span>' + esc(c.label) + '</button>';
    }).join('');

    /* 결제수단 칩 — 내역 직접 입력과 같은 목록(카드 탭 카드 → 통장 탭 통장 → 현금 → 직접 입력...) */
    var methodOpts = txMethodOptions();
    var methodChips = methodOpts.map(function (m) {
      var on = !q.customOn && m.value === q.method;
      return '<button type="button" class="quick-chip method' + (on ? ' on' : '') + '" data-action="quick-method" data-value="' + esc(m.value) + '" aria-pressed="' + on + '">' + esc(m.label) + '</button>';
    }).join('') +
      '<button type="button" class="quick-chip method custom' + (q.customOn ? ' on' : '') + '" data-action="quick-method" data-value="' + TX_METHOD_CUSTOM + '" aria-pressed="' + !!q.customOn + '">직접 입력...</button>';

    var addChips = C.QUICK_AMOUNTS.map(function (a) {
      return '<button type="button" class="quick-add" data-action="quick-add" data-value="' + a.value + '">+' + esc(a.label) + '</button>';
    }).join('') + '<button type="button" class="quick-add clear" data-action="quick-clear">지우기</button>';

    var instChips = QUICK_INST_MONTHS.map(function (n) {
      var on = n === q.inst;
      return '<button type="button" class="quick-chip inst' + (on ? ' on' : '') + '" data-action="quick-inst" data-value="' + n + '" aria-pressed="' + on + '">' +
        (n === 1 ? '일시불' : n + '개월') + '</button>';
    }).join('');

    var recent = info.recent.length ? info.recent.map(function (t) {
      return '<li class="quick-recent-row">' +
        '<span class="qr-cat">' + esc(t.category) + '</span>' +
        '<span class="qr-memo">' + esc(t.memo || '–') + (t.inst ? ' <span class="badge-inst">' + esc(C.instLabel(t.inst)) + '</span>' : '') + '</span>' +
        '<span class="qr-amt' + (t.amount < 0 ? ' pos' : '') + '">' + (t.amount < 0 ? '+' : '-') + C.won(Math.abs(t.amount)) + '원</span>' +
        '<button type="button" class="gi-del" data-action="del-tx" data-id="' + esc(t.id) + '" aria-label="' + esc(t.memo || t.category) + ' 삭제">×</button>' +
        '</li>';
    }).join('') : '';

    return '<section class="quick-view">' +
      '<header class="quick-head">' +
      '<div class="quick-head-text">' +
      '<div class="quick-title">⚡ 빠른 지출 입력</div>' +
      '<div class="quick-date">' + head.month + '월 ' + Number(info.today.slice(8, 10)) + '일 (' + dow + ') · 오늘</div>' +
      '</div>' +
      '<div class="quick-head-actions">' +
      '<div class="theme-switch" role="group" aria-label="테마 선택">' + quickThemeDots() + '</div>' +
      '<button type="button" class="quick-close" data-action="close-quick" aria-label="빠른 입력 닫고 전체 가계부로">✕</button>' +
      '</div></header>' +

      '<div class="quick-receipt-bar">' +
      '<span class="qrb-ico" aria-hidden="true">🧾</span>' +
      '<div class="qrb-txt">' +
      '<b>영수증 사진으로 자동 입력</b>' +
      '<span>찍으면 품목까지 나눠 담아요</span>' +
      '</div>' +
      '<div class="qrb-btns">' +
      '<button type="button" class="primary" data-action="pick-camera">📷 카메라</button>' +
      '<button type="button" data-action="pick-file">🖼️ 앨범</button>' +
      '</div>' +
      '</div>' +

      '<div class="quick-amount" data-filled="' + (q.amount ? '1' : '0') + '">' +
      '<input id="quickAmount" class="quick-amount-input" type="text" inputmode="text" enterkeyhint="done"' +
        ' autocomplete="off" autocorrect="off" spellcheck="false" placeholder="0" value="' + (q.amount ? C.won(q.amount) : '') + '" aria-label="금액">' +
      '<span class="quick-won" aria-hidden="true">원</span>' +
      '</div>' +

      '<div class="quick-adds">' + addChips + '</div>' +

      '<div class="quick-block">' +
      '<div class="quick-label">카테고리</div>' +
      '<div class="quick-chips" id="quickCats">' + catChips + '</div>' +
      '</div>' +

      '<div class="quick-block">' +
      '<div class="quick-label">결제수단 (내역 입력과 동일 목록)</div>' +
      '<div class="quick-chips" id="quickMethods">' + methodChips + '</div>' +
      '<input id="quickMethodCustom" class="quick-method-custom" type="text" enterkeyhint="done"' +
        ' autocomplete="off" data-action="quick-method-custom" value="' + esc(q.methodCustom || '') + '"' +
        ' placeholder="예: 페이코, 쿠팡" aria-label="결제수단 직접 입력"' + (q.customOn ? '' : ' hidden') + '>' +
      '</div>' +

      '<div class="quick-block">' +
      '<div class="quick-label">할부</div>' +
      '<div class="quick-chips" id="quickInst">' + instChips + '</div>' +
      '<div class="quick-inst-hint" id="quickInstPreview"' + (q.inst > 1 ? '' : ' hidden') + '>' + quickInstHint() + '</div>' +
      '</div>' +

      '<input id="quickMemo" class="quick-memo" type="text" enterkeyhint="done" autocomplete="off"' +
        ' placeholder="메모 (선택) 예: 김밥천국" value="' + esc(q.memo) + '" aria-label="메모">' +

      '<button type="button" class="quick-save" data-action="quick-save" data-empty="' + (q.amount ? '0' : '1') + '">저장하기</button>' +

      '<div class="quick-summary"><span>오늘 지출 <b>' + info.count + '건</b></span><span class="sum"><b>' + C.won(info.sum) + '원</b></span></div>' +
      (recent ? '<ul class="quick-recent">' + recent + '</ul>' : '') +

      '<button type="button" class="quick-goto" data-action="close-quick">전체 가계부 보기 →</button>' +
      '</section>';
  }

  function syncQuickAmount() {
    var el = document.getElementById('quickAmount');
    if (!el) return;
    el.value = ui.quick.amount ? C.won(ui.quick.amount) : '';
    var box = el.parentElement;
    if (box) box.dataset.filled = ui.quick.amount ? '1' : '0';
    var save = document.querySelector('.quick-save');
    if (save) save.dataset.empty = ui.quick.amount ? '0' : '1';
    refreshQuickInst();
  }

  function setQuickUrl(on) {
    try {
      var base = location.pathname + location.hash;
      history.replaceState(null, '', on ? (location.pathname + '?quick=1') : base);
    } catch (e) { /* file:// 등에서는 주소만 바뀌지 않고 동작에는 지장 없음 */ }
  }

  function enterQuick() {
    if (document.getElementById('modalRoot').innerHTML) closeModal();
    ui.mode = 'quick';
    ui.ym = C.todayStr().slice(0, 7);
    ui.year = Number(ui.ym.slice(0, 4));
    setQuickUrl(true);
    render();
    setTimeout(function () {
      var el = document.getElementById('quickAmount');
      if (el) el.focus({ preventScroll: true });
    }, 40);
  }

  function exitQuick() {
    if (ui.mode !== 'quick') return;
    ui.mode = 'normal';
    setQuickUrl(false);
    render();
    window.scrollTo({ top: 0 });
  }

  function quickSave() {
    var q = ui.quick;
    var amount = C.num(q.amount);
    if (amount === 0) {
      toast('금액을 먼저 입력해 주세요');
      var el = document.getElementById('quickAmount');
      if (el) el.focus({ preventScroll: true });
      return;
    }
    var today = C.todayStr();
    var ym = today.slice(0, 7);
    var months = amount > 0 ? C.instMonths(q.inst) : 1;
    if (months > 1) {
      var preset = quickSaveCategory(q.category);
      var split = addExpenseSplit({
        ym: ym, date: today, amount: amount, months: months,
        category: preset.category,
        memo: String(q.memo || '').trim() || preset.memo,
        method: q.method, source: 'quick'
      });
      split.txs.forEach(function (mtx) { syncAutoTransferForTx(mtx); });
      ui.ym = ym;
      ui.year = Number(ym.slice(0, 4));
      persist();
      q.amount = 0;
      q.memo = '';
      q.inst = 1;
      saveUI();
      render();
      toast(months + '개월 할부로 나눠 담았어요 (월 ' + C.won(split.parts[0]) + '원)', 3200);
      return;
    }
    var month = ensureMonth(ym);
    var qc = quickSaveCategory(q.category);
    var res = C.addQuickExpense(month, {
      ym: ym, date: today, amount: amount, category: qc.category,
      label: q.category, memo: String(q.memo || '').trim(), method: q.method
    });
    state.months[ym] = res.month;
    syncAutoTransferForTx(res.tx);
    ui.ym = ym;
    ui.year = Number(ym.slice(0, 4));
    persist();
    q.amount = 0;
    q.memo = '';
    saveUI();
    render();
    var amountEl = document.getElementById('quickAmount');
    if (amountEl) amountEl.focus({ preventScroll: true });
    toast('저장됐어요! 계속 입력하거나 전체 가계부로 이동할 수 있어요', 3200);
  }

  /* ================================================================ 모달 */
  function openModal(html) {
    document.getElementById('modalRoot').innerHTML = '<div class="modal-backdrop" data-action="backdrop">' + html + '</div>';
    document.body.style.overflow = 'hidden';
  }
  function closeModal() {
    document.getElementById('modalRoot').innerHTML = '';
    document.body.style.overflow = '';
    catRenameReturn = '';
    ui.receipt = null;
    clearPickPending();
    if (renderSyncPending) { renderSyncPending = false; render(); }
  }
  function modalShell(title, body, footer, cls) {
    return '<div class="modal ' + (cls || '') + '" role="dialog" aria-modal="true" aria-label="' + esc(title) + '">' +
      '<header><h2>' + esc(title) + '</h2><button type="button" class="close-x" data-action="close-modal" aria-label="닫기">✕</button></header>' +
      '<div class="body">' + body + '</div>' +
      (footer ? '<footer>' + footer + '</footer>' : '') +
      '</div>';
  }

  /* ---------------------------------------------------------------- 내역 입력 */
  /* 할부 개월 수 선택지 — 1(일시불)은 기본값, 그 밖은 2~36개월 직접 입력 */
  var INST_OPTIONS = C.INSTALLMENT_MONTHS.map(function (n) {
    return '<option value="' + n + '">' + (n === 1 ? '일시불 (1개월)' : n + '개월') + '</option>';
  }).join('') + '<option value="custom">직접 입력</option>';

  /* 지금 모달에서 고른 할부 개월 수 (직접 입력 포함) */
  function txInstMonths() {
    var sel = document.getElementById('txInst');
    if (!sel) return 1;
    if (sel.value === 'custom') {
      var inp = document.getElementById('txInstCustom');
      return C.instMonths(inp ? inp.value : 2);
    }
    return C.instMonths(sel.value);
  }

  /* '2026-12-10' → '12.10' */
  function mdShort(date) {
    var s = String(date || '');
    return s.length >= 10 ? (s.slice(5, 7) + '.' + s.slice(8, 10)) : s;
  }

  /* 금액·날짜·개월 수가 바뀔 때마다 분할 내역 미리보기를 다시 그립니다.
     1회차는 결제한 날, 2회차부터는 결제수단(카드)에 설정된 청구일로 담기는 것을 그대로 보여 줍니다. */
  function updateInstPreview() {
    var sel = document.getElementById('txInst');
    var box = document.getElementById('txInstPreview');
    if (!sel || !box) return;
    var custom = document.getElementById('txInstCustom');
    var unit = document.querySelector('.inst-custom-unit');
    if (custom) {
      custom.hidden = sel.value !== 'custom';
      if (unit) unit.hidden = sel.value !== 'custom';
      if (sel.value === 'custom' && !custom.value) custom.value = 3;
    }
    var field = document.getElementById('txInstField');
    if (field && field.hidden) { box.hidden = true; box.innerHTML = ''; return; }
    var months = txInstMonths();
    var dateEl = document.getElementById('txDate');
    var amtEl = document.getElementById('txAmount');
    var methodEl = document.getElementById('txMethod');
    var date = (dateEl && dateEl.value) || C.todayStr();
    var amount = C.num(amtEl ? amtEl.value : '');
    var method = txMethodValue() || (methodEl ? methodEl.value.trim() : '');
    if (months < 2 || amount <= 0) {
      box.hidden = true;
      box.innerHTML = '';
      return;
    }
    var parts = C.instAmounts(amount, months);
    var even = parts.every(function (p) { return p === parts[0]; });
    var total = parts.reduce(function (s, p) { return s + p; }, 0);
    var bill = C.billingDayFor(state.settings.cardBillingDays, method);
    var card = C.billingCardKey(method, state.settings.cardBillingDays);
    var dates = C.instDates(date, months, bill);
    var rule = bill
      ? ('1회차 ' + mdShort(dates[0]) + ' · 2회차~ 매월 ' + bill + '일' + (card ? ' (' + card + ' 청구일)' : ''))
      : ('1회차 ' + mdShort(dates[0]) + ' · 2회차~ 매월 ' + Number(dates[1].slice(8, 10)) + '일 (결제일과 같은 날)');
    var hint = bill
      ? '저장하면 ' + months + '개 달에 자동으로 나눠 담겨요.'
      : '⚙ 설정 → 💳 카드별 청구일을 넣으면 그 날짜로 담겨요.';
    box.hidden = false;
    box.innerHTML =
      '<div class="ip-main">월 ' + C.won(parts[0]) + '원 × ' + months + '개월' +
        (even ? '' : ' <span class="ip-tail">(첫 달에 ' + C.won(parts[0] - parts[1]) + '원 더)</span>') + '</div>' +
      '<div class="ip-dates">' + esc(rule) + '</div>' +
      '<div class="ip-sub">' + dates[1] + ' ~ ' + dates[dates.length - 1] + ' · 총 ' + C.won(total) + '원</div>' +
      '<div class="ip-sub ip-hint">' + esc(hint) + '</div>';
  }

  /* ---------------------------------------------------------------- 결제 수단 목록 */
  /* 통장·카드 탭에 등록한 통장·카드를 결제 수단 목록으로 보여 줍니다.
     저장 값은 계좌 이름 그대로라 카드별 사용액(cardUsage)·이체 계산과도 그대로 맞습니다. */
  var TX_METHOD_CUSTOM = '__custom__';

  function txMethodOptions() {
    var cards = [], banks = [];
    accountList().forEach(function (a) {
      if (!a || !a.name) return;
      (a.kind === 'card' ? cards : banks).push(a);
    });
    var opts = [];
    cards.forEach(function (a) { opts.push({ value: a.name, label: '[카드] ' + a.name }); });
    banks.forEach(function (a) { opts.push({ value: a.name, label: '[통장] ' + a.name }); });
    opts.push({ value: '현금', label: '현금' });
    return opts;
  }

  /* 지금 모달에 고른 결제수단 값 (직접 입력 포함) */
  function txMethodValue() {
    var sel = document.getElementById('txMethodSelect');
    if (!sel) {
      var old = document.getElementById('txMethod');   /* 예전 자유 입력 칸(있을 때만) */
      return old ? old.value.trim() : '';
    }
    if (sel.value === TX_METHOD_CUSTOM) {
      var custom = document.getElementById('txMethodCustom');
      return custom ? custom.value.trim() : '';
    }
    return String(sel.value || '').trim();
  }

  /* 지금 모달의 ‘매달 지출 일자’ 선택 값 — 1~31 또는 'last' */
  function txFixedDayValue() {
    var el = document.getElementById('txFixedDay');
    return C.normalizeFixedDay(el ? el.value : '');
  }

  /* 사용자가 직접 고친 칸은 메모·날짜를 따라가지 않습니다 */
  var txFixedTouched = { name: false, day: false };
  /* 매달 반복 이체의 ‘매달 이체 일자’를 사용자가 직접 골랐는지 */
  var txRecTouched = false;

  /* 내역 입력의 ‘매달 나가는 고정지출에도 등록’ 블록 (지출일 때만 보임)
     v1.6.14 — 위에서 고른 카테고리가 그대로 고정지출의 카테고리(＝그룹)가 되므로,
     고정지출 그룹·새 그룹 이름 칸은 없애고 ‘매달 지출 일자’와 ‘항목명’만 받습니다. */
  function txFixedBlockHTML(m, date, memoVal, type) {
    var daySel = C.normalizeFixedDay(String(date || C.todayStr()).slice(8, 10));
    var dayOpts = '';
    for (var d = 1; d <= 31; d++) {
      dayOpts += '<option value="' + d + '"' + (daySel === d ? ' selected' : '') + '>매월 ' + d + '일</option>';
    }
    dayOpts += '<option value="last"' + (daySel === 'last' ? ' selected' : '') + '>매월 말일</option>';
    return '<div class="field full tx-fixed-block" id="txFixedBlock"' + (type === 'expense' ? '' : ' hidden') + '>' +
      '<label class="tx-fixed-toggle" for="txFixed"><input type="checkbox" id="txFixed" data-action="tx-fixed-toggle">' +
      '<span>매달 나가는 고정지출에도 등록</span></label>' +
      '<div class="tx-fixed-body" id="txFixedBody" hidden>' +
      '<div class="form-grid">' +
      '<div class="field"><label for="txFixedDay">매달 지출 일자</label>' +
      '<select id="txFixedDay" data-action="tx-fixed-day">' + dayOpts + '</select></div>' +
      '<div class="field"><label for="txFixedName">고정지출 항목명</label>' +
      '<input id="txFixedName" type="text" data-action="tx-fixed-name" value="' + esc(memoVal || '') + '" placeholder="예: 넷플릭스"></div>' +
      '</div>' +
      '<div class="tx-hint">일반 지출과 겹치지 않게 <b>고정지출로만</b> 들어가요. 위에서 고른 카테고리가 그대로 고정지출 카테고리(그룹)가 되고, 입력한 달에는 실지출까지 반영되며, 그 뒤 달에도 지출 일자와 함께 이어집니다.</div>' +
      '</div></div>';
  }

  /* 날짜를 바꾸면 ‘매달 지출 일자’도 그 날짜의 일로 맞춥니다(사용자가 직접 고른 뒤에는 그대로) */
  function onTxDateChange(el) {
    var d = C.normalizeFixedDay(String(el.value || '').slice(8, 10));
    if (!txRecTouched) {
      var recSel = document.getElementById('txRecDay');
      if (recSel && d) recSel.value = String(d);
    }
    if (txFixedTouched.day) return;
    var sel = document.getElementById('txFixedDay');
    if (!sel) return;
    if (d) sel.value = String(d);
  }

  /* 체크했을 때의 기본값 — 항목명은 내용 칸 값, 날짜는 날짜 칸의 일 */
  function syncTxFixedDefaults() {
    var daySel = document.getElementById('txFixedDay');
    var dateEl = document.getElementById('txDate');
    if (daySel && !txFixedTouched.day && dateEl) {
      var d = C.normalizeFixedDay(String(dateEl.value || '').slice(8, 10));
      if (d) daySel.value = String(d);
    }
    var nameEl = document.getElementById('txFixedName');
    var memoEl = document.getElementById('txMemo');
    if (nameEl && !txFixedTouched.name && memoEl) nameEl.value = memoEl.value;
  }

  function openTxModal(opts) {
    var o = opts || {};
    var d = o.draft || null;   /* 계좌를 그 자리에서 추가하고 다시 열 때 입력값을 이어받습니다 */
    var curMonth = ensureMonth(ui.ym);
    txFixedTouched = { name: false, day: false };
    txRecTouched = false;
    var tx = o.tx;
    var isEdit = !!tx;
    var type = tx ? tx.type : (d ? d.type : (o.type || 'expense'));
    var date = tx ? tx.date : ((d && d.date) ? d.date : (o.date || C.todayStr()));
    var memoVal = tx ? tx.memo : (d ? d.memo : (o.memo || ''));
    var amountVal = tx ? C.won(tx.amount) : (d ? d.amount : (o.amount || ''));
    var methodVal = tx ? tx.method : (d ? d.method : (type === 'income' ? '' : (o.method || state.settings.defaultMethod || '')));
    var catVal = tx ? tx.category : ((d && d.category) ? d.category : (o.category || (type === 'income' ? (incomeCategories()[0] || '급여') : defaultExpenseCategory())));
    var cats = type === 'income' ? incomeCategories() : expenseCategories();
    /* 수정하는 내역의 카테고리가 목록에서 지워졌으면 그 이름도 선택지에 남겨 둡니다 */
    if (catVal && cats.indexOf(catVal) < 0) cats = cats.concat([catVal]);
    var isTransfer = type === 'transfer';
    var isIncome = type === 'income';

    /* 이체 계좌 — 통장만 고릅니다(v1.7.0). 카드는 이체 목록에 나오지 않고, 카드값은 카드 탭의 ‘＋ 선결제’로 넣습니다. */
    var accs = accountList().filter(function (a) { return a.kind !== 'card'; });
    var fromId = tx ? (tx.from || '') : (d && d.from ? d.from : '');
    var toId = tx ? (tx.to || '') : (d && d.to ? d.to : '');
    if (!fromId) {
      fromId = accs[0] ? accs[0].id : '';
    }
    if (!toId) {
      var other = accs.filter(function (a) { return a.id !== fromId; })[0];
      toId = other ? other.id : '';
    }
    function accOptions(sel) {
      return accs.map(function (a) {
        return '<option value="' + esc(a.id) + '"' + (a.id === sel ? ' selected' : '') + '>' +
          esc(accountOptionLabel(a)) + '</option>';
      }).join('');
    }
    var fewAccounts = accs.length < 2;
    var transferField =
      '<div class="tx-transfer" id="txTransferBlock"' + (isTransfer ? '' : ' hidden') + '>' +
      (fewAccounts
        ? '<div class="tx-hint warn">이체하려면 통장이 2개 이상 필요해요. 여기서 바로 추가할 수 있어요.' +
          '<div class="tx-quick-acc">' +
          '<input id="txQuickAccName" type="text" placeholder="통장 이름 (예: 생활비 통장)" aria-label="새 통장 이름">' +
          '<button type="button" class="btn sm primary" data-action="tx-quick-account">＋ 통장 추가</button>' +
          '</div></div>'
        : '') +
      '<div class="field"><label for="txFrom">보내는 곳 (from)</label>' +
      '<select id="txFrom">' + accOptions(fromId) + '</select></div>' +
      '<div class="field"><label for="txTo">받는 곳 (to)</label>' +
      '<select id="txTo">' + accOptions(toId) + '</select></div>' +
      '</div>';

    /* 저축성 이체 (v1.7.5) — 새 이체는 항상 꺼진 채로 열립니다.
       받는 통장 이름에 적금·저축·도약·청약이 들어가도 자동으로 체크하지 않고,
       사용자가 직접 체크한 이체만 ‘저축·도약계좌’ 카드에 더해집니다. */
    var savingsVal = tx ? !!tx.includeInSavings : !!((d && d.includeInSavings) || o.includeInSavings);
    var savingsField =
      '<div class="field full tx-savings-block" id="txSavingsBlock"' + (isTransfer ? '' : ' hidden') + '>' +
      '<label class="tx-savings-toggle' + (savingsVal ? ' on' : '') + '" for="txSavings">' +
      '<input type="checkbox" id="txSavings" data-action="tx-savings-toggle"' + (savingsVal ? ' checked' : '') + '>' +
      '<span>저축·도약계좌 합계에 포함</span></label>' +
      '<div class="tx-hint tiny">통장 이름이 적금·도약이어도 <b>직접 체크해야</b> 합산되고, <b>이번 달 총 지출</b>에는 들어가지 않아요.</div>' +
      '</div>';

    /* 매달 반복 이체 (v1.7.1) — 새 이체를 저장할 때만 보입니다.
       체크하면 그 달은 ‘이체 완료’로 기록되고, 다음 달부터 같은 날 ‘이체 예정(☐)’이 자동으로 생깁니다. */
    var recDaySel = C.normalizeFixedDay(String(date || '').slice(8, 10));
    var recDayOpts = '';
    for (var rd = 1; rd <= 31; rd++) {
      recDayOpts += '<option value="' + rd + '"' + (recDaySel === rd ? ' selected' : '') + '>매월 ' + rd + '일</option>';
    }
    recDayOpts += '<option value="last"' + (recDaySel === 'last' ? ' selected' : '') + '>매월 말일</option>';
    /* 수정할 때도 보여 줍니다(v1.7.4) — 이미 반복 규칙에 묶인 이체면 같은 규칙을 또 만들지 않고 알려만 줍니다. */
    var linkedRec = (isEdit && tx) ? activeRecurringOfTx(tx.id) : null;
    var recurringField =
      '<div class="field full tx-rec-block" id="txRecBlock"' + (isTransfer ? '' : ' hidden') + '>' +
      (linkedRec
        ? '<div class="tx-rec-linked" id="txRecLinked">✓ 이미 매달 반복 이체(<b>' +
          esc(C.fixedDayLabel(linkedRec.rule.day) || '매월') + '</b>)로 등록되어 있어요</div>' +
          '<div class="tx-hint">저장하면 바뀐 통장·금액·내용이 이번 달 반복 이체 줄에도 함께 반영돼요. 반복 자체를 멈추거나 날짜를 바꾸려면 통장 탭 맨 아래 <b>등록된 매달 반복 이체</b>의 <b>해제</b>·<b>수정</b>을 써 주세요.</div>'
        : '<label class="tx-rec-toggle" for="txRec"><input type="checkbox" id="txRec" data-action="tx-rec-toggle">' +
          '<span>매달 반복 이체에도 등록</span></label>' +
          '<div class="tx-rec-body" id="txRecBody" hidden>' +
          '<div class="form-grid">' +
          '<div class="field"><label for="txRecDay">매달 이체 일자</label>' +
          '<select id="txRecDay" data-action="tx-rec-day">' + recDayOpts + '</select></div>' +
          '</div>' +
          '<div class="tx-hint">저장하면 ' + (isEdit ? '이 내역은' : '이번 달은') + ' <b>이체 완료</b>로 기록되고, 다음 달이 열릴 때 같은 날 <b>이체 예정(☐)</b>으로 자동으로 생겨요. 체크하기 전에는 통장 잔액에 반영되지 않아요.</div>' +
          '</div>') +
      '</div>';

    /* 수입의 입금 통장 — 통장(bank)만 고를 수 있습니다(카드는 입금처가 아니에요).
       고르고 저장하면 그 통장 잔액에 + 금액이 자동으로 반영됩니다. */
    var bankAccs = accs.filter(function (a) { return a.kind !== 'card'; });
    var incomeToId = tx ? (tx.to || '') : (d && d.toAccount ? d.toAccount : '');
    var incomeField =
      '<div class="field full" id="txIncomeField"' + (isIncome ? '' : ' hidden') + '>' +
      '<label for="txToAccount">입금 통장</label>' +
      (bankAccs.length
        ? '<select id="txToAccount">' +
          '<option value="">선택 안 함</option>' +
          bankAccs.map(function (a) {
            return '<option value="' + esc(a.id) + '"' + (a.id === incomeToId ? ' selected' : '') + '>' +
              esc(accountOptionLabel(a)) + '</option>';
          }).join('') +
          '</select>'
        : '<div class="tx-hint warn" id="txNoBank">통장이 하나도 없어요. 여기서 통장을 먼저 추가하면 입금 통장으로 고를 수 있어요.' +
          '<div class="tx-quick-acc bank">' +
          '<input id="txQuickBankName" type="text" placeholder="통장 이름 (예: 급여 통장)" aria-label="새 통장 이름">' +
          '<button type="button" class="btn sm primary" data-action="tx-quick-bank">＋ 통장 추가</button>' +
          '</div></div>') +
      '<div class="tx-hint" id="txIncomeHint">저장하면 고른 통장 잔액에 + 금액이 자동 반영돼요.</div>' +
      '</div>';

    /* 결제 수단 — 통장·카드 탭의 통장·카드 계좌를 목록으로 보여 주고,
       목록에 없는 결제수단(예: 페이코·쿠팡)은 ‘직접 입력...’으로 그대로 살립니다. */
    var methodOpts = txMethodOptions();
    var methodInList = methodOpts.some(function (x) { return x.value === methodVal; });
    var pickMethod = methodInList ? methodVal : (methodVal ? TX_METHOD_CUSTOM : (methodOpts[0] ? methodOpts[0].value : TX_METHOD_CUSTOM));
    var customMethod = methodInList ? '' : methodVal;
    var methodField =
      '<div class="field" id="txMethodField"' + (isTransfer || isIncome ? ' hidden' : '') + '>' +
      '<label for="txMethodSelect">결제 수단 (목록)</label>' +
      '<select id="txMethodSelect" data-action="tx-method-select">' +
      methodOpts.map(function (x) {
        return '<option value="' + esc(x.value) + '"' + (x.value === pickMethod ? ' selected' : '') + '>' + esc(x.label) + '</option>';
      }).join('') +
      '<option value="' + TX_METHOD_CUSTOM + '"' + (pickMethod === TX_METHOD_CUSTOM ? ' selected' : '') + '>직접 입력...</option>' +
      '</select>' +
      '<input id="txMethodCustom" class="tx-method-custom" type="text" data-action="tx-method-custom" value="' + esc(customMethod) + '"' +
      ' placeholder="결제수단 직접 입력"' + (pickMethod === TX_METHOD_CUSTOM ? '' : ' hidden') + '>' +
      ((pickMethod === TX_METHOD_CUSTOM && customMethod)
        ? '<div class="tx-hint tiny" id="txMethodHint">‘' + esc(customMethod) + '’는 계좌 목록에 없어 직접 입력으로 열었어요. 통장·카드 탭에서 추가하면 목록에서 고를 수 있어요.</div>'
        : (methodOpts.length > 1 ? '' : '<div class="tx-hint tiny" id="txMethodHint">통장·카드는 통장·카드 탭에서 추가하면 여기 목록에 나와요.</div>')) +
      '</div>';

    var fixedField = txFixedBlockHTML(curMonth, date, memoVal, type);

    var instField = '';
    if (!isEdit) {
      instField =
        '<div class="field full" id="txInstField"' + (type !== 'expense' ? ' hidden' : '') + '>' +
        '<label for="txInst">할부</label>' +
        '<div class="inst-row">' +
        '<select id="txInst" data-action="tx-inst">' + INST_OPTIONS + '</select>' +
        '<input id="txInstCustom" class="inst-custom" type="number" min="2" max="36" inputmode="numeric"' +
        ' data-action="tx-inst-custom" value="3" aria-label="할부 개월 수(2~36)" hidden>' +
        '<span class="inst-custom-unit" hidden>개월</span>' +
        '</div></div>' +
        '<div class="inst-preview full" id="txInstPreview" hidden></div>';
    } else if (tx.inst) {
      instField = '<div class="field full"><label>할부</label><div class="inst-edit-note">' +
        '<span class="badge-inst">' + esc(C.instLabel(tx.inst)) + '</span>' +
        '총 ' + C.won(tx.inst.total) + '원을 ' + tx.inst.of + '개월로 나눈 ' + tx.inst.n + '회차예요 (금액·내용만 수정)' +
        '</div></div>';
    }

    /* v1.9.0 — 지출 추가 옵션: 귀속월·일회성·예산 제외, 그리고 금액이 음수(환급)일 때 입금 계좌·생활비 예산 반영 */
    var attrYmVal = tx ? (tx.attrYm || '') : ((d && d.attrYm) || '');
    var oneTimeVal = tx ? !!tx.oneTime : false;
    var excludeVal = tx ? !!tx.excludeFromBudget : false;
    var refundAccId = tx ? (tx.refundAccountId || '') : ((d && d.refundAccountId) || '');
    var applyBudgetVal = tx ? (tx.applyToBudget !== false) : true;
    var refundShow = type === 'expense' && C.num(amountVal) < 0;
    var refundOpts = '<option value="">선택 안 함</option>' + bankAccs.map(function (a) {
      return '<option value="' + esc(a.id) + '"' + (a.id === refundAccId ? ' selected' : '') + '>' + esc(a.name) + '</option>';
    }).join('');
    var expenseOptsField =
      '<div class="field full tx-exp-opts" id="txExpenseOptsBlock"' + (type === 'expense' ? '' : ' hidden') + '>' +
        '<div class="form-grid">' +
          '<div class="field"><label for="txAttrYm">귀속월 (통계 기준)</label>' +
          '<input id="txAttrYm" type="month" value="' + esc(attrYmVal) + '">' +
          '<div class="tx-hint tiny">입금일과 다른 달을 고르면 통계·생활비 예산은 이 달에 반영돼요 (통장 잔액은 실제 날짜).</div></div>' +
          '<div class="field"><label>태그</label>' +
            '<label class="chk-inline" for="txOneTime"><input type="checkbox" id="txOneTime"' + (oneTimeVal ? ' checked' : '') + '> <span>일회성 (평균 제외)</span></label>' +
            '<label class="chk-inline" for="txExcludeBudget"><input type="checkbox" id="txExcludeBudget"' + (excludeVal ? ' checked' : '') + '> <span>예산 제외</span></label>' +
          '</div>' +
        '</div>' +
        '<div class="tx-refund-block" id="txRefundBlock"' + (refundShow ? '' : ' hidden') + '>' +
          '<div class="field"><label for="txRefundAccount">입금 계좌 (환급)</label>' +
          '<select id="txRefundAccount">' + refundOpts + '</select></div>' +
          '<label class="chk-inline" for="txApplyBudget"><input type="checkbox" id="txApplyBudget"' + (applyBudgetVal ? ' checked' : '') + '> <span>생활비 예산에 반영</span></label>' +
          '<div class="tx-hint tiny">체크를 풀면 카테고리 통계(순부담)에만 반영하고 일일 예산 한도에는 반영하지 않아요. 입금 계좌 잔액에는 항상 실제 입금일에 반영돼요.</div>' +
        '</div>' +
      '</div>';
    var body =
      '<div class="form-grid">' +
      '<div class="field full"><label>구분</label><div class="seg seg-3">' +
      '<button type="button" data-action="tx-type" data-value="expense" aria-pressed="' + (type === 'expense') + '">지출</button>' +
      '<button type="button" data-action="tx-type" data-value="income" aria-pressed="' + (type === 'income') + '">수입</button>' +
      '<button type="button" data-action="tx-type" data-value="transfer" aria-pressed="' + (type === 'transfer') + '">⇄ 이체</button>' +
      '</div></div>' +
      '<div class="field"><label for="txDate">날짜</label><input id="txDate" type="date" value="' + esc(date) + '"></div>' +
      '<div class="field"><label for="txAmount">금액</label><input id="txAmount" type="text" inputmode="text" value="' + esc(amountVal) + '" placeholder="0"></div>' +
      transferField +
      savingsField +
      recurringField +
      '<div class="field" id="txCatField"' + (isTransfer ? ' hidden' : '') + '><label for="txCat">카테고리</label><select id="txCat">' +
      cats.map(function (c) {
        return '<option value="' + esc(c) + '"' + (catVal === c ? ' selected' : '') + '>' + esc(c) + '</option>';
      }).join('') + '</select></div>' +
      methodField +
      incomeField +
      '<div class="field full"><label for="txMemo">내용</label><input id="txMemo" type="text" value="' + esc(memoVal) + '" placeholder="예: 하나로마트 장보기"></div>' +
      fixedField +
      instField +
      expenseOptsField +
      '<div class="tx-hint" id="txTransferHint"' + (isTransfer ? '' : ' hidden') + '>' +
      '※ 이체는 월 지출 합계에 포함되지 않고, 보내는 곳(-)·받는 곳(+) 계좌 잔액에만 반영돼요.' +
      '</div>' +
      '</div>';
    var footer = (isEdit ? '<button type="button" class="btn danger" data-action="tx-delete" data-id="' + esc(tx.id) + '">삭제</button>' : '') +
      '<button type="button" class="btn" data-action="close-modal">취소</button>' +
      '<button type="button" class="btn primary" data-action="tx-save" data-id="' + (tx ? esc(tx.id) : '') + '">저장</button>';
    openModal(modalShell(isEdit ? '내역 수정' : '내역 직접 입력', body, footer, 'narrow'));
    setTimeout(function () {
      var el = document.getElementById('txAmount');
      if (el) el.focus();
      updateInstPreview();
      syncTxRefundBlock();
    }, 60);
  }

  /* 금액이 음수(환급)이고 지출일 때만 입금 계좌·생활비 예산 반영 칸을 보여 줍니다 */
  function syncTxRefundBlock() {
    var typeEl = document.querySelector('[data-action="tx-type"][aria-pressed="true"]');
    var type = typeEl ? typeEl.getAttribute('data-value') : 'expense';
    var amtEl = document.getElementById('txAmount');
    var amt = C.num(amtEl ? amtEl.value : '');
    var block = document.getElementById('txRefundBlock');
    if (block) block.hidden = !(type === 'expense' && amt < 0);
    var opts = document.getElementById('txExpenseOptsBlock');
    if (opts) opts.hidden = type !== 'expense';
  }

  /* 지금 모달에 입력된 값을 담아 둡니다 — 계좌를 그 자리에서 추가한 뒤 모달을 다시 열 때 사용 */
  function txDraftFromForm() {
    function val(id) { var el = document.getElementById(id); return el ? el.value : ''; }
    var typeEl = document.querySelector('[data-action="tx-type"][aria-pressed="true"]');
    return {
      type: typeEl ? typeEl.getAttribute('data-value') : 'expense',
      date: val('txDate'), amount: val('txAmount'), memo: val('txMemo'),
      method: txMethodValue(), category: val('txCat'),
      from: val('txFrom'), to: val('txTo'), toAccount: val('txToAccount'),
      includeInSavings: !!(document.getElementById('txSavings') || {}).checked
    };
  }

  /* 할부면 1회차는 결제한 날, 2회차부터는 카드 청구일에 나눠 담고, 아니면 한 건만 담습니다.
     원 단위 자투리는 첫 달에 더해 합계가 결제 금액과 같아집니다. */
  function addExpenseSplit(opts) {
    var months = Math.max(1, C.instMonths(opts.months));
    var amount = Math.abs(C.num(opts.amount));
    var base = String(opts.date || C.todayStr()).slice(0, 10);
    var baseYm = C.isYM(opts.ym) ? opts.ym : base.slice(0, 7);
    var parts = C.instAmounts(amount, months);
    var gid = months > 1 ? C.uid('inst') : '';
    var bill = C.billingDayFor(state.settings.cardBillingDays, opts.method);
    var dates = C.instDates(base, months, bill);
    var made = [];
    parts.forEach(function (a, i) {
      var ym = C.isYM(dates[i].slice(0, 7)) ? dates[i].slice(0, 7) : C.addMonths(baseYm, i);
      var mm = ensureMonth(ym);
      var tx = {
        id: C.uid('tx'),
        date: dates[i],
        type: 'expense',
        category: opts.category,
        memo: opts.memo || '',
        amount: a,
        method: opts.method || '',
        source: opts.source || 'manual'
      };
      if (months > 1) tx.inst = { id: gid, n: i + 1, of: months, total: amount };
      mm.txs.push(tx);
      made.push(tx);
    });
    return { months: months, parts: parts, txs: made, baseYm: baseYm, dates: dates, billingDay: bill };
  }

  /* 카드 생활비 지출과 연결된 예정 이체 자동 생성·수정·삭제 (v1.9.0) */
  function livingOpts() {
    return {
      accounts: state.accounts,
      cfg: state.settings.livingBudget,
      billingDays: state.settings.cardBillingDays
    };
  }
  function syncAutoTransferForTx(tx) {
    if (!tx) return null;
    return C.syncAutoTransfer(state.months, tx, livingOpts());
  }
  function cleanPatch(p) {
    Object.keys(p || {}).forEach(function (k) { if (p[k] === undefined || p[k] === null) delete p[k]; });
    return p;
  }

  /* 내역 한 건을 어느 달에 있든 지웁니다. 이체였다면 두 계좌 잔액도 자동으로 되돌아갑니다.
     v1.9.0 — 연결된 pending 카드값 예정 이체도 함께 지웁니다. */
  function removeTx(id) {
    var hit = false, removedTx = null;
    Object.keys(state.months).forEach(function (k) {
      var mm = state.months[k];
      if (!mm || !Array.isArray(mm.txs)) return;
      var keep = [];
      mm.txs.forEach(function (t) {
        if (t && t.id === id) { removedTx = t; return; }
        keep.push(t);
      });
      if (keep.length !== mm.txs.length) hit = true;
      mm.txs = keep;
    });
    if (removedTx) C.removeAutoTransfer(state.months, removedTx);
    if (hit) persist();
    return hit;
  }

  function isTransferTx(id) {
    var hit = false;
    Object.keys(state.months).forEach(function (k) {
      ((state.months[k] || {}).txs || []).forEach(function (t) {
        if (t && t.id === id && t.type === 'transfer') hit = true;
      });
    });
    return hit;
  }

  /* 내역 한 건을 고칩니다. 날짜가 다른 달로 바뀌면 그 달로 옮겨 담습니다.
     구분이 이체가 아니게 바뀌면 from 을, 이체도 수입도 아니게 바뀌면 to(입금 통장)를 지웁니다. */
  function updateTx(id, patch) {
    var next = Object.assign({}, patch);
    var isTransfer = next.type === 'transfer';
    var isIncome = next.type === 'income';
    if (!isTransfer) delete next.from;
    if (!isTransfer) delete next.includeInSavings;
    if (!isTransfer && !isIncome) delete next.to;
    /* ↓ saveTx 의 지출 옵션 값은 지우는 경우 null 로 보내고 updateTx 가 그 칸을 지웁니다 */
    var clearKeys = [];
    if (next.type === 'expense') {
      ['attrYm', 'oneTime', 'excludeFromBudget', 'refundAccountId', 'applyToBudget'].forEach(function (k) {
        if (next[k] === null) { delete next[k]; clearKeys.push(k); }
      });
    }
    /* 지출이 아닌 구분으로 바뀌면 지출 전용 항목(귀속월·환급·태그)을 지웁니다 */
    if (next.type !== 'expense') {
      delete next.attrYm; delete next.refundAccountId; delete next.applyToBudget;
      delete next.oneTime; delete next.excludeFromBudget;
      clearKeys = ['attrYm', 'oneTime', 'excludeFromBudget', 'refundAccountId', 'applyToBudget'];
    }
    /* 수입인데 통장을 비웠으면 예전에 고른 통장을 지웁니다 */
    var clearTo = isIncome && !String(next.to || '');
    if (clearTo) delete next.to;
    var target = ensureMonth(String(next.date || '').slice(0, 7) || ui.ym);
    var found = null;
    Object.keys(state.months).forEach(function (k) {
      var mm = state.months[k];
      if (!mm || !Array.isArray(mm.txs)) return;
      var keep = [];
      mm.txs.forEach(function (t) {
        if (t && t.id === id) { found = Object.assign({}, t, next); return; }
        keep.push(t);
      });
      mm.txs = keep;
    });
    if (!found) found = Object.assign({ id: id }, next);
    clearKeys.forEach(function (k) { if (found) delete found[k]; });
    if (!isTransfer) delete found.from;
    if (!isTransfer) delete found.includeInSavings;
    if ((!isTransfer && !isIncome) || clearTo) delete found.to;
    cleanPatch(found);
    if (found.type !== 'expense') {
      delete found.attrYm; delete found.refundAccountId; delete found.applyToBudget;
      delete found.oneTime; delete found.excludeFromBudget;
      /* 지출이 아닌 구분으로 바꾸면 영수증 세부 품목·상호명도 지웁니다(v1.9.3).
         금액·카테고리만 고칠 때는 patch 에 이 칸들이 없어 그대로 남습니다. */
      delete found.receiptItems; delete found.store;
    }
    target.txs.push(found);
    return found;
  }

  function saveTx(id) {
    var date = document.getElementById('txDate').value || C.todayStr();
    var typeEl = document.querySelector('[data-action="tx-type"][aria-pressed="true"]');
    var type = typeEl ? typeEl.getAttribute('data-value') : 'expense';
    var memo = document.getElementById('txMemo').value.trim();
    var amount = C.num(document.getElementById('txAmount').value);
    if (type === 'expense' ? amount === 0 : amount <= 0) { toast('금액을 입력해 주세요'); return; }
    var m = ensureMonth(date.slice(0, 7));

    /* 이체 — 월 지출/수입 합계에는 넣지 않고 계좌 잔액으로만 반영합니다 */
    if (type === 'transfer') {
      var fromEl = document.getElementById('txFrom');
      var toEl = document.getElementById('txTo');
      var from = fromEl ? fromEl.value : '';
      var to = toEl ? toEl.value : '';
      if (!from || !to) { toast('보내는 곳과 받는 곳을 골라 주세요'); return; }
      if (from === to) { toast('보내는 곳과 받는 곳이 같습니다. 다른 계좌를 골라 주세요'); return; }
      /* ‘저축·도약계좌 합계에 포함’은 사용자가 직접 체크한 값만 씀니다(통장 이름으로 자동 판단하지 않음) */
      var savEl = document.getElementById('txSavings');
      var includeInSavings = !!(savEl && savEl.checked);
      var tPatch = {
        date: date, type: 'transfer', category: C.TRANSFER_CATEGORY, memo: memo,
        amount: amount, method: '', from: from, to: to, source: 'manual',
        includeInSavings: includeInSavings
      };
      /* ☑ 매달 반복 이체에도 등록 (v1.7.1) — 규칙을 만들고, 방금 저장한 이체를 이번 달 ‘이체 완료’로 묶습니다.
         v1.7.4: 이미 있는 이체를 수정하면서 처음 등록할 수도 있습니다(규칙을 새로 만들고 이 내역을 그대로 묶음). */
      var recEl = document.getElementById('txRec');
      var makeRecurring = !!(recEl && recEl.checked);
      var linkedRec = id ? activeRecurringOfTx(id) : null;
      if (id) {
        updateTx(id, tPatch);
        if (linkedRec) {
          /* 이미 반복으로 묶인 이체 — 규칙은 그대로 두고 이번 달 줄만 고친 값으로 맞춥니다 */
          makeRecurring = false;
          var lp = linkedRec.plan;
          lp.from = from; lp.to = to; lp.amount = amount; lp.memo = memo;
          lp.includeInSavings = includeInSavings;
          (state.recurringTransfers || []).forEach(function (r) {
            if (r && r.id === lp.ruleId) r.includeInSavings = includeInSavings;
          });
          if (String(lp.date).slice(0, 7) === date.slice(0, 7)) {
            lp.date = date;
          } else if (state.months[linkedRec.ym] && Array.isArray(state.months[linkedRec.ym].transferPlans)) {
            /* 날짜를 다른 달로 옮겼으면 예정 줄도 그 달로 함께 옮깁니다 */
            state.months[linkedRec.ym].transferPlans = state.months[linkedRec.ym].transferPlans.filter(function (p) { return p !== lp; });
            lp.date = date;
            lp.id = C.transferPlanId(lp.ruleId, date.slice(0, 7));
            if (!Array.isArray(m.transferPlans)) m.transferPlans = [];
            if (!m.transferPlans.some(function (p) { return p && p.id === lp.id; })) m.transferPlans.push(lp);
          }
        }
        if (makeRecurring) {
          var dayElEdit = document.getElementById('txRecDay');
          var ruleEdit = {
            id: C.uid('rec'),
            from: from, to: to, amount: amount, memo: memo,
            day: C.normalizeFixedDay(dayElEdit ? dayElEdit.value : ''),
            startYm: date.slice(0, 7), active: true, includeInSavings: includeInSavings, createdAt: Date.now()
          };
          state.recurringTransfers = state.recurringTransfers || [];
          state.recurringTransfers.push(ruleEdit);
          /* 예전에 해제한 규칙에 묶여 남아 있던 완료 줄이 있으면 새 규칙으로 다시 붙여 줄을 두 번 만들지 않습니다 */
          plansOfTx(id).forEach(function (x) { x.plan.ruleId = ruleEdit.id; });
          C.ensureTransferPlans(m, state.recurringTransfers, ruleEdit.startYm);
          C.backfillTransferPlans(state.months, state.recurringTransfers, ruleEdit.startYm);
          var planEdit = (m.transferPlans || []).filter(function (p) { return p.ruleId === ruleEdit.id; })[0];
          if (planEdit) {
            planEdit.from = from; planEdit.to = to; planEdit.date = date; planEdit.amount = amount; planEdit.memo = memo;
            planEdit.includeInSavings = includeInSavings;
            planEdit.status = 'done';
            planEdit.txId = id;
          }
        }
      } else {
        var newTx = Object.assign({ id: C.uid('tx') }, tPatch);
        m.txs.push(newTx);
        if (makeRecurring) {
          var dayEl = document.getElementById('txRecDay');
          var rule = {
            id: C.uid('rec'),
            from: from, to: to, amount: amount, memo: memo,
            day: C.normalizeFixedDay(dayEl ? dayEl.value : ''),
            startYm: date.slice(0, 7), active: true, includeInSavings: includeInSavings, createdAt: Date.now()
          };
          state.recurringTransfers.push(rule);
          /* 이번 달 줄을 만들고, 이미 열려 있는 뒤 달에도 예정 줄을 채웁니다 */
          C.ensureTransferPlans(m, state.recurringTransfers, rule.startYm);
          C.backfillTransferPlans(state.months, state.recurringTransfers, rule.startYm);
          var plan = (m.transferPlans || []).filter(function (p) { return p.ruleId === rule.id; })[0];
          if (plan) {
            plan.from = from; plan.to = to; plan.date = date; plan.amount = amount; plan.memo = memo;
            plan.includeInSavings = includeInSavings;
            plan.status = 'done';
            plan.txId = newTx.id;
          }
        }
      }
      ui.ym = date.slice(0, 7);
      setMonth(ensureMonth(ui.ym));
      closeModal();
      render();
      toast((id ? '이체 내역을 수정했어요'
        : '이체를 저장했어요 — 두 계좌 잔액에 반영했습니다') +
        (includeInSavings ? ' · 저축·도약계좌에 포함' : '') +
        (makeRecurring ? ' · 매달 반복으로도 등록했어요' : ''), 3200);
      return;
    }

    var category = document.getElementById('txCat').value;
    /* 수입에는 결제수단이 없습니다 — 대신 입금 통장(to)을 남깁니다 */
    var method = type === 'income' ? '' : txMethodValue();
    var toAcc = '';
    if (type === 'income') {
      var toEl = document.getElementById('txToAccount');
      toAcc = toEl ? toEl.value : '';
    }
    var months = (id || type !== 'expense' || amount < 0) ? 1 : txInstMonths();
    var patch = { date: date, type: type, category: category, memo: memo, amount: amount, method: method, source: 'manual' };
    if (type === 'income' && toAcc) patch.to = toAcc;
    /* v1.9.0 — 지출 추가 항목: 귀속월·일회성·예산 제외, 환급(음수)일 때 입금 계좌·생활비 예산 반영 */
    if (type === 'expense') {
      var attrEl = document.getElementById('txAttrYm');
      var attrYm = (attrEl && C.isYM(attrEl.value)) ? attrEl.value : '';
      var oneTimeEl = document.getElementById('txOneTime');
      var exclEl = document.getElementById('txExcludeBudget');
      var refEl = document.getElementById('txRefundAccount');
      var applyEl = document.getElementById('txApplyBudget');
      patch.attrYm = attrYm || null;
      patch.oneTime = (oneTimeEl && oneTimeEl.checked) ? true : null;
      patch.excludeFromBudget = (exclEl && exclEl.checked) ? true : null;
      patch.refundAccountId = (amount < 0 && refEl && refEl.value) ? String(refEl.value) : null;
      patch.applyToBudget = (amount < 0 && applyEl && !applyEl.checked) ? false : null;
    }
    if (!id) cleanPatch(patch);

    /* ☑ 매달 나가는 고정지출에도 등록 — 위에서 고른 카테고리가 그대로 고정지출의 카테고리·그룹이 됩니다 */
    var fixedOpt = null;
    var fixedEl = document.getElementById('txFixed');
    if (type === 'expense' && fixedEl && fixedEl.checked) {
      var fnameEl = document.getElementById('txFixedName');
      fixedOpt = {
        ym: date.slice(0, 7),
        groupName: category,
        name: (fnameEl && fnameEl.value.trim()) || memo || '고정지출',
        day: txFixedDayValue(),
        amount: amount,
        method: method,
        category: category
      };
    }
    /* 한 건짜리 지출을 고정지출로 보내면 일반 지출(m.txs)에는 담지 않고 고정지출에만 넣습니다.
       둘 다 담기면 같은 지출이 그 달에 두 번 잡혀 합계가 2배가 되던 문제(v1.6.16).
       할부(months > 1)는 회차별 내역을 그대로 담고 예전처럼 고정지출에도 함께 넣습니다. */
    var fixedOnly = !!(fixedOpt && months === 1);

    var autoRes = null;
    if (fixedOnly) {
      /* 기존 내역을 고정지출로 옮기는 경우 — 일반 지출에 남겨 두면 같은 지출이 두 번 잡힙니다 */
      if (id) {
        var oldFixedTx = findTxById(id);
        Object.keys(state.months).forEach(function (k) {
          var mm = state.months[k];
          if (!mm || !Array.isArray(mm.txs)) return;
          mm.txs = mm.txs.filter(function (t) { return !t || t.id !== id; });
        });
        /* 고정지출로 옮기면 일반 지출용 자동 예정 이체는 더 이상 대상이 아니므로 지웁니다 */
        if (oldFixedTx) C.removeAutoTransfer(state.months, oldFixedTx);
      }
    } else if (id) {
      var savedTx = updateTx(id, patch);
      autoRes = syncAutoTransferForTx(savedTx);
    } else if (months > 1) {
      var split = addExpenseSplit({ ym: date.slice(0, 7), date: date, category: category, memo: memo, amount: amount, method: method, months: months });
      split.txs.forEach(function (mtx) { syncAutoTransferForTx(mtx); });
    } else {
      var addedTx = cleanPatch(Object.assign({ id: C.uid('tx') }, patch));
      m.txs.push(addedTx);
      autoRes = syncAutoTransferForTx(addedTx);
    }
    var autoNote = (autoRes && autoRes.action === 'created' && autoRes.plan)
      ? ' · 카드값 예정 이체도 만들었어요 (' + (accountName(autoRes.plan.to) || '카드 통장') + ')' : '';
    var fixedInfo = null;
    if (fixedOpt) {
      /* 11월 날짜로 입력해도 그 달이 먼저 열려 있어야 고정지출이 들어갑니다 */
      ensureMonth(fixedOpt.ym);
      /* 옮기는(수정) 경우에는 같은 항목의 실지출도 방금 고친 금액으로 맞춥니다 */
      fixedInfo = C.registerFixedFromTx(state.months, Object.assign({ forceActual: !!id }, fixedOpt));
    }
    var fixedNote = fixedInfo ? ' · 고정지출 “' + fixedInfo.group + '”에도 넣었어요' : '';
    ui.ym = date.slice(0, 7);
    setMonth(ensureMonth(ui.ym));
    closeModal();
    render();
    var incomeAcc = (type === 'income' && toAcc) ? accountName(toAcc) : '';
    if (fixedOnly && fixedInfo) {
      toast(id
        ? '고정지출 “' + fixedInfo.group + '”으로 옮겼어요 — 일반 지출에서는 뺐어요'
        : '고정지출 “' + fixedInfo.group + '”에 등록했어요', 3000);
      return;
    }
    if (id) toast((incomeAcc ? '내역을 수정했어요 — ' + incomeAcc + ' 잔액에 반영했습니다' : '내역을 수정했습니다') + fixedNote + autoNote);
    else if (months > 1) {
      var first = C.instAmounts(amount, months)[0];
      toast(months + '개월 할부로 나눠 담았어요 (월 ' + C.won(first) + '원' +
        (split.billingDay ? ' · 2회차부터 매월 ' + split.billingDay + '일' : '') + ')' + fixedNote, 3000);
    } else if (incomeAcc) toast('수입을 저장했어요 — ' + incomeAcc + ' 잔액에 +' + C.won(amount) + '원 반영', 3000);
    else toast('내역을 저장했습니다' + fixedNote + autoNote);
  }

  /* ---------------------------------------------------------------- 영수증 AI */
  /* 프롬프트의 카테고리 목록은 그때그때 설정의 지출 카테고리로 채웁니다(v1.6.15).
     설정에서 추가한 카테고리(반려동물·구독)를 AI가 바로 골라 쓰도록. */
  var AI_PROMPT_TEMPLATE = [
    '너는 한국 가계부 앱 "소소 가계부"의 영수증 인식 도우미다.',
    '사진 속 영수증 한 장을 읽고 아래 JSON만 출력해라. 설명이나 코드블록 표시 없이 JSON 객체 하나만.',
    '',
    '{"store":"상호명","date":"YYYY-MM-DD","total":총 결제금액(정수),"method":"결제수단","items":[{"name":"품목명","unitPrice":단가(정수),"qty":수량(정수),"amount":금액(정수),"category":"큰 분류"}]}',
    '',
    '가장 중요한 것:',
    '- 품목을 한 줄씩 다 읽지 못해도 된다. 대신 상호명(store)·날짜(date)·최종 결제금액(total)·결제수단(method)은 반드시 채운다.',
    '- total 은 영수증의 최종 결제금액이다(할인·부가세 반영, 숫자만, 원 단위 정수).',
    '- 각 품목에는 품목명(name)·단가(unitPrice)·수량(qty)·금액(amount)·큰 분류(category)를 모두 채운다.',
    '- 금액(amount)은 그 품목 줄의 합계(단가×수량, 원 단위 정수)다. 예: "국산콩 부침두부 300g 2,400원 2개 4,800원" → unitPrice 2400, qty 2, amount 4800.',
    '- 수량(qty)이 안 적혀 있으면 1(정수)로 둔다. 단가(unitPrice)가 안 보이면 amount ÷ qty 를 반올림해 채운다.',
    '- 품목이 흐리거나 안 보여도 total 은 절대 비우지 않는다. 그럴 때는 items 에 {"name":"상호명 또는 영수증 합계","unitPrice":total,"qty":1,"amount":total,"category":"큰 분류"} 한 줄만 넣는다.',
    '',
    '큰 분류(category) 규칙 — 품목이 잘 안 보이면 상호명만 보고 정한다:',
    '- 식당·고깃집·카페·분식·베이커리·치킨·피자·반찬·마트·정육·식품점 → 식비',
    '- 편의점·세제·화장지·생필품점·다이소 → 생필품',
    '- 주유소·주차·택시·버스 → 교통, 약국·병원·의원·치과 → 의료',
    '- 미용실·헤어·네일·화장품점 → 의류·미용, 그 밖에 애매하면 기타',
    '- category 는 다음 중 하나만 쓴다: __CATEGORIES__.',
    '',
    '외식 업종(식당·고깃집·카페·분식 등)은 품목을 세세하게 쪼개지 말고 total 전체를 식비 한 줄로 반환해도 된다.',
    '마트·편의점처럼 여러 분류가 섞이는 곳만 품목별로 나누고, 먹는 것은 식비·생활잡화는 생필품으로 나눠 적는다.',
    '',
    'method(결제수단)는 승인 정보에서 읽는다. 예: "KB국민체크", "국민카드", "신한카드", "토스페이", "카카오페이", "현금". 모르면 빈 문자열 "".',
    'store 는 간판에 적힌 상호명 그대로(지점명 포함 가능). date 는 승인 일시의 날짜, 없으면 오늘 날짜.',
    '품목 금액은 원 단위 정수. 봉투·할인·적립 줄은 품목이 아니므로 빼고, 할인은 해당 품목 금액에 반영한다.'
  ].join('\n');

  function aiPrompt() {
    var list = expenseCategories().join(', ');
    return AI_PROMPT_TEMPLATE.split('__CATEGORIES__').join(list);
  }

  function fileToDataURL(file) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () { resolve(String(reader.result)); };
      reader.onerror = function () { reject(new Error('사진을 읽지 못했습니다')); };
      reader.readAsDataURL(file);
    });
  }

  /* 영수증 JSON 해석·줄 묶기는 core.js에 있습니다(자동 테스트 대상).
     설정에서 추가한 카테고리를 살리도록 현재 카테고리 목록을 넘깁니다. */
  function parseReceiptPayload(raw) { return C.parseReceiptPayload(raw, { categories: expenseCategories() }); }
  function receiptRowsFromItems(items) { return C.receiptRowsFromItems(items); }

  /* v1.9.3 — 영수증으로 저장한 내역 줄을 눌렀을 때 여는 품목·단가·수량·금액 상세 모달.
     시안: 카테고리 배지 · 날짜·결제수단 · ‘{상호명} 영수증 품목’ 제목 · 품목 표 · 카테고리 합계. */
  function openReceiptDetailModal(tx) {
    if (!tx || !Array.isArray(tx.receiptItems) || !tx.receiptItems.length) return;
    var items = tx.receiptItems.map(function (it) { return C.normalizeReceiptItem(it); });
    var store = String(tx.store || '').trim();
    var base = store || String(tx.memo || '').trim();
    var title = base ? (base + ' 영수증 품목') : '영수증 품목';
    var metaBits = [];
    if (tx.date) metaBits.push(String(tx.date).slice(0, 10));
    if (tx.method) metaBits.push(String(tx.method));
    var meta = metaBits.join(' · ');
    var cat = tx.category || '기타';
    var totalAmt = Math.abs(C.num(tx.amount));
    var rows = items.map(function (it) {
      var unit = it.unitPrice ? C.won(it.unitPrice) + '원' : '–';
      return '<tr>' +
        '<td class="rd-name">' + esc(it.name || '품목') + '</td>' +
        '<td class="rd-unit">' + unit + '</td>' +
        '<td class="rd-qty">' + esc(String(it.qty || 1)) + '</td>' +
        '<td class="rd-amt">' + C.won(it.amount) + '원</td>' +
        '</tr>';
    }).join('');
    var html =
      '<div class="modal receipt-detail" role="dialog" aria-modal="true" aria-label="' + esc(title) + '">' +
        '<div class="rd-head">' +
          '<div class="rd-head-main">' +
            '<div class="rd-meta">' + categoryChip(cat) +
              (meta ? '<span class="rd-date">' + esc(meta) + '</span>' : '') + '</div>' +
            '<h3 class="rd-title">' + esc(title) + '</h3>' +
          '</div>' +
          '<button type="button" class="close-x" data-action="close-modal" aria-label="닫기">✕</button>' +
        '</div>' +
        '<div class="rd-table-wrap">' +
          '<table class="rd-table">' +
            '<thead><tr><th class="rd-name">품목</th><th class="rd-unit">단가</th><th class="rd-qty">수량</th><th class="rd-amt">금액</th></tr></thead>' +
            '<tbody>' + rows + '</tbody>' +
            '<tfoot><tr><td class="rd-name rd-sum-label" colspan="3">' + esc(cat) + ' 합계 (' + items.length + '개 품목)</td>' +
              '<td class="rd-amt rd-sum-amt">' + C.won(totalAmt) + '원</td></tr></tfoot>' +
          '</table>' +
        '</div>' +
        '<div class="rd-actions">' +
          '<button type="button" class="btn rd-edit-btn" data-action="receipt-detail-edit" data-id="' + esc(tx.id) + '">✎ 내역 수정</button>' +
          '<button type="button" class="btn primary" data-action="close-modal">닫기</button>' +
        '</div>' +
      '</div>';
    openModal(html);
  }

  function geminiEndpoint(model, key) {
    return 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) +
      ':generateContent?key=' + encodeURIComponent(key);
  }

  /* 모델 한 개를 호출합니다. 실패하면 상태 코드와 원문 메시지를 붙인 오류를 던집니다. */
  function callGeminiModel(model, base64, mime, key) {
    return fetch(geminiEndpoint(model, key), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: aiPrompt() }, { inline_data: { mime_type: mime, data: base64 } }] }],
        generationConfig: { temperature: 0.1, response_mime_type: 'application/json' }
      })
    }).then(function (res) {
      return res.text().then(function (body) {
        var json = null;
        try { json = body ? JSON.parse(body) : null; } catch (e) { json = null; }
        if (!res.ok) {
          var apiErr = (json && json.error) || {};
          var msg = apiErr.message || (body ? String(body).slice(0, 180) : ('HTTP ' + res.status));
          var err = new Error('Gemini 오류: ' + msg);
          err.status = res.status;
          err.apiStatus = apiErr.status || '';
          throw err;
        }
        if (!json) throw new Error('Gemini 응답을 읽지 못했습니다(HTTP ' + res.status + '). 잠시 뒤 다시 시도해 주세요.');
        var parts = (json.candidates && json.candidates[0] && json.candidates[0].content && json.candidates[0].content.parts) || [];
        var text = parts.map(function (p) { return p.text || ''; }).join('');
        if (!text) throw new Error('Gemini가 빈 답변을 보냈습니다. 사진을 다시 찍어 보세요.');
        return text;
      });
    });
  }

  function analyzeWithGemini(base64, mime) {
    var s = state.settings;
    if (!s.geminiKey) return Promise.reject(new Error('설정에서 Gemini API 키를 먼저 넣어 주세요.'));

    /* 저장된 모델이 구형(2.5-flash)이거나 비었으면 호출 전에 최신 모델로 바꿔 둡니다. */
    var saved = C.normalizeGeminiModel(s.geminiModel);
    if (s.geminiModel !== saved) {
      s.geminiModel = saved;
      persist(null, { auto: true });
    }

    var models = C.geminiModelsToTry(saved);

    return C.tryGeminiModels(models, function (model) {
      return callGeminiModel(model, base64, mime, s.geminiKey);
    }).then(function (res) {
      /* 폴백 모델로 성공했으면 그 모델을 다음부터 씁니다. */
      if (state.settings.geminiModel !== res.model) {
        state.settings.geminiModel = res.model;
        persist(null, { auto: true });
        toast('Gemini 모델을 ' + res.model + '로 바꿔 분석했습니다');
      }
      return res.text;
    });
  }

  function analyzeWithOllama(base64) {
    var s = state.settings;
    var base = (s.ollamaUrl || 'http://localhost:11434').replace(/\/+$/, '');
    return fetch(base + '/api/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: s.ollamaModel || 'qwen2.5vl:7b', prompt: aiPrompt(), images: [base64], stream: false, format: 'json' })
    }).then(function (res) {
      if (!res.ok) throw new Error('Ollama HTTP ' + res.status + ' — 주소와 모델이 맞는지 확인해 주세요.');
      return res.json();
    }).then(function (json) {
      if (!json.response) throw new Error('Ollama가 빈 답변을 보냈습니다.');
      return json.response;
    });
  }

  function emptyReceipt() {
    return {
      img: '', mime: '', items: [], rows: [], total: '', date: C.todayStr(),
      method: defaultReceiptMethod(), methodCustom: '', customOn: false,
      store: '', status: 'idle', error: '', notice: '', manual: false
    };
  }

  /* 영수증 모달의 결제수단 선택 상태 — 내역 직접 입력과 같은 목록(txMethodOptions)입니다.
     · 목록에 같은 이름이 있으면 그 항목이 선택됩니다 (AI가 읽은 이름 포함)
     · 목록에 없으면 ‘직접 입력...’이 선택되고 그 값이 입력칸에 남습니다
     · 아무 값도 없으면 기본 결제수단, 그것도 없으면 목록 첫 항목 */
  function receiptMethodState() {
    var r = ui.receipt;
    var opts = txMethodOptions();
    var names = opts.map(function (o) { return o.value; });
    var raw = String(r.method || '').trim();
    if (r.customOn) {
      return { opts: opts, pick: TX_METHOD_CUSTOM, custom: String(r.methodCustom || ''), showCustom: true };
    }
    var hit = C.matchMethodName(raw, names);
    if (hit) return { opts: opts, pick: hit, custom: '', showCustom: false };
    if (raw) {
      r.customOn = true;
      r.methodCustom = raw;
      return { opts: opts, pick: TX_METHOD_CUSTOM, custom: raw, showCustom: true };
    }
    var first = names.length ? names[0] : '';
    r.method = first;
    return { opts: opts, pick: first || TX_METHOD_CUSTOM, custom: '', showCustom: !first };
  }

  function openReceiptModal() {
    ui.receipt = emptyReceipt();
    renderReceiptModal();
  }

  function receiptModalBody() {
    var r = ui.receipt;
    var s = state.settings;
    var aiLabel = s.aiProvider === 'gemini'
      ? (s.geminiKey ? 'Gemini ' + s.geminiModel : 'Gemini 키 미설정')
      : ('Ollama ' + (s.ollamaModel || ''));
    var notice = r.notice ? '<div class="alert info">' + esc(r.notice) + '</div>' : '';

    if (!r.img && !r.manual) {
      return notice +
        '<div class="drop" data-action="pick-file" tabindex="0" role="button">' +
        '<span class="big">🧾</span><span class="t">영수증 사진</span>' +
        '<span class="s">이 칸을 누르면 앨범이 열려요 · 카메라는 📷 버튼</span>' +
        '</div>' +
        '<div class="inline-actions receipt-pick">' +
        '<button type="button" class="btn primary" data-action="pick-camera">📷 카메라로 바로 찍기</button>' +
        '<button type="button" class="btn" data-action="pick-file">🖼️ 앨범에서 고르기</button>' +
        '</div>' +
        '<div class="alert info">사진은 이 기기에서만 쓰이고, AI를 쓸 때만 선택한 제공자로 전송됩니다. 키와 데이터는 이 브라우저(localStorage)에만 저장돼요.</div>' +
        '<div class="inline-actions"><button type="button" class="btn" data-action="receipt-manual">AI 없이 직접 입력</button>' +
        '<button type="button" class="btn ghost" data-action="open-settings">AI 설정</button></div>' +
        '<div class="card-sub">현재 AI: ' + esc(aiLabel) + '</div>';
    }

    var ms = receiptMethodState();
    var methodField =
      '<div class="field"><label for="receiptMethodSelect">결제수단 (내역 입력과 동일)</label>' +
      '<select id="receiptMethodSelect" data-action="receipt-method-select">' +
      ms.opts.map(function (o) {
        return '<option value="' + esc(o.value) + '"' + (o.value === ms.pick ? ' selected' : '') + '>' + esc(o.label) + '</option>';
      }).join('') +
      '<option value="' + TX_METHOD_CUSTOM + '"' + (ms.pick === TX_METHOD_CUSTOM ? ' selected' : '') + '>직접 입력...</option>' +
      '</select>' +
      '<input id="receiptMethodCustom" class="tx-method-custom" type="text" data-action="receipt-method-custom"' +
      ' value="' + esc(ms.custom) + '" placeholder="예: 페이코, 쿠팡"' + (ms.showCustom ? '' : ' hidden') + '>' +
      '</div>';

    var head = '<div class="receipt-preview">' +
      (r.img ? '<img src="' + r.img + '" alt="영수증 미리보기">' : '') +
      '<div class="meta">' +
      '<div class="field"><label>날짜</label><input type="date" data-action="receipt-date" value="' + esc(r.date) + '"></div>' +
      methodField +
      '<div class="field"><label>가게 이름 (선택)</label><input type="text" data-action="receipt-store" value="' + esc(r.store) + '" placeholder="하나로마트"></div>' +
      '</div></div>';

    if (r.status === 'loading') {
      return notice + head + '<div class="alert info"><span class="loader"><i></i><i></i><i></i></span> AI가 영수증 품목을 읽고 있어요…</div>';
    }

    if (r.status === 'idle' && !r.manual) {
      return notice + head +
        '<div class="row inline-actions">' +
        '<button type="button" class="btn primary" data-action="receipt-analyze">✨ AI로 품목 분석</button>' +
        '<button type="button" class="btn" data-action="receipt-manual">직접 입력으로 시작</button>' +
        '<button type="button" class="btn ghost" data-action="receipt-reset">사진 다시 선택</button>' +
        '</div>' +
        '<div class="card-sub">' + esc(aiLabel) + '</div>';
    }

    var rows = r.rows.map(function (row, i) {
      var rowCats = expenseCategories();
      if (row.category && rowCats.indexOf(row.category) < 0) rowCats = rowCats.concat([row.category]);
      return '<div class="row-item">' +
        '<select data-action="row-cat" data-idx="' + i + '">' +
        rowCats.map(function (c) {
          return '<option value="' + esc(c) + '"' + (row.category === c ? ' selected' : '') + '>' + esc(c) + '</option>';
        }).join('') + '</select>' +
        '<input type="text" data-action="row-name" data-idx="' + i + '" value="' + esc(row.name) + '" placeholder="품목 설명">' +
        '<input type="text" class="amount" inputmode="numeric" data-action="row-amount" data-idx="' + i + '" value="' + (row.amount ? C.won(row.amount) : '') + '" placeholder="0">' +
        '<button type="button" class="del" data-action="row-del" data-idx="' + i + '" aria-label="줄 삭제">×</button>' +
        '</div>';
    }).join('');

    var sum = r.rows.reduce(function (a, b) { return a + C.num(b.amount); }, 0);
    var expected = C.num(r.total);
    var diff = expected > 0 ? sum - expected : 0;
    var checkClass = expected > 0 ? (Math.abs(diff) < 1 ? 'ok' : 'bad') : (sum > 0 ? 'ok' : '');
    var checkMsg = expected > 0
      ? (Math.abs(diff) < 1 ? '영수증 총액과 일치합니다 ✓' : '영수증 총액과 ' + C.won(Math.abs(diff)) + '원 차이 (' + (diff > 0 ? '많음' : '적음') + ')')
      : '영수증 총액을 입력하면 합계를 검증합니다';

    return notice + head +
      (r.error ? '<div class="alert error">' + esc(r.error) + '</div>' : '') +
      (r.items.length ? '<div class="card-sub">AI가 읽은 품목 ' + r.items.length + '개 → 카테고리별 ' + r.rows.length + '줄로 묶었습니다. 필요하면 줄을 나누세요.</div>' : '') +
      '<div class="rows">' + rows + '</div>' +
      '<div class="inline-actions"><button type="button" class="btn sm" data-action="row-add">＋ 줄 추가</button>' +
      (r.img ? '<button type="button" class="btn sm ghost" data-action="receipt-analyze">다시 분석</button>' : '') +
      '</div>' +
      '<div class="field"><label>영수증 총액</label><input type="text" inputmode="numeric" data-action="receipt-total" value="' + (expected ? C.won(expected) : '') + '" placeholder="합계 검증용"></div>' +
      '<div class="total-check ' + checkClass + '"><span>' + checkMsg + '</span><span class="sum">' + C.won(sum) + '원</span></div>' +
      (r.items.length ? '<details class="card-sub"><summary>AI가 읽은 품목 보기</summary><div class="tiny" style="margin-top:6px;line-height:1.7">' +
        r.items.map(function (it) {
          var qtyNote = (it.qty && it.qty > 1) ? (' (' + C.won(it.unitPrice) + '원 × ' + it.qty + ')') : '';
          return esc(it.category) + ' · ' + esc(it.name) + ' ' + C.won(it.amount) + '원' + qtyNote;
        }).join('<br>') + '</div></details>' : '');
  }

  function renderReceiptModal() {
    var r = ui.receipt;
    var sum = r.rows.reduce(function (a, b) { return a + C.num(b.amount); }, 0);
    var footer = '<button type="button" class="btn" data-action="close-modal">취소</button>' +
      '<button type="button" class="btn primary" data-action="receipt-save"' + (sum > 0 ? '' : ' disabled') + '>가계부에 ' + (r.rows.length || 0) + '줄 저장</button>';
    openModal(modalShell('영수증으로 입력', receiptModalBody(), footer, 'wide'));
  }

  /* 사진을 고르는 순간 따로 ‘AI 분석’ 버튼을 누르지 않아도 바로 읽습니다.
     키가 없으면 어정쩡하게 끝나지 않고, 무엇이 막혔는지와 다음 행동을 보여 줍니다. */
  function aiReady() {
    var s = state.settings;
    if (s.aiProvider === 'ollama') return !!(s.ollamaUrl || s.ollamaModel);
    return !!(s.geminiKey && s.geminiModel);
  }

  function autoAnalyzePicked() {
    var r = ui.receipt;
    if (!r || !r.img) return;
    if (!aiReady()) {
      r.status = 'idle';
      r.manual = false;
      r.notice = '사진은 불러왔지만 AI 키가 없어 자동으로 읽지 않았어요. 설정에서 Gemini API 키를 넣으면 다음부터 사진을 고르는 즉시 품목을 읽습니다.';
      renderReceiptModal();
      return;
    }
    analyzeReceipt();
  }

  function analyzeReceipt() {
    var r = ui.receipt;
    if (!r.img) return;
    r.status = 'loading';
    r.error = '';
    r.notice = '';
    renderReceiptModal();
    var base64 = r.img.split(',')[1];
    var p = state.settings.aiProvider === 'ollama' ? analyzeWithOllama(base64) : analyzeWithGemini(base64, r.mime);
    p.then(function (text) {
      var parsed = parseReceiptPayload(text);
      ui.receipt.items = parsed.items;
      ui.receipt.rows = receiptRowsFromItems(parsed.items);
      ui.receipt.total = parsed.total || '';
      if (parsed.store) ui.receipt.store = parsed.store;
      if (parsed.date) ui.receipt.date = parsed.date;
      if (parsed.method) {
        ui.receipt.method = parsed.method;
        ui.receipt.methodCustom = '';
        ui.receipt.customOn = false;   /* 목록에 있으면 자동 선택, 없으면 직접 입력으로 열립니다 */
      }
      ui.receipt.status = 'ready';
      renderReceiptModal();
      toast('품목 ' + parsed.items.length + '개를 ' + ui.receipt.rows.length + '줄로 나눴습니다');
    }).catch(function (err) {
      ui.receipt.status = 'error';
      ui.receipt.error = (err && err.message ? err.message : '분석에 실패했습니다') + ' — 직접 입력으로 계속할 수 있어요.';
      ui.receipt.manual = true;
      if (!ui.receipt.rows.length) ui.receipt.rows = [{ category: defaultExpenseCategory(), name: '', amount: '' }];
      renderReceiptModal();
    });
  }

  function saveReceipt() {
    var r = ui.receipt;
    var rows = r.rows.filter(function (x) { return C.num(x.amount) > 0; });
    if (!rows.length) { toast('금액이 있는 줄이 없습니다'); return; }
    /* 화면에 고른 결제수단(목록 값 또는 직접 입력 값)을 그대로 저장합니다.
       방금 입력한 직접 입력 글자가 아직 상태에 닿지 않았어도 화면 값을 먼저 봅니다. */
    var selMethod = document.getElementById('receiptMethodSelect');
    if (selMethod) {
      var customInput = document.getElementById('receiptMethodCustom');
      var method = selMethod.value === TX_METHOD_CUSTOM
        ? String((customInput && customInput.value) || '').trim()
        : String(selMethod.value || '').trim();
      r.method = method;
      r.customOn = selMethod.value === TX_METHOD_CUSTOM;
      r.methodCustom = r.customOn ? method : '';
    }
    var month = ensureMonth(ui.ym);
    var beforeCount = (month.txs || []).length;
    var next = C.addReceiptRows(month, {
      date: r.date, method: r.method, memo: r.store, rows: rows
    });
    state.months[next.ym] = next;
    next.txs.slice(beforeCount).forEach(function (tx) { syncAutoTransferForTx(tx); });
    ui.ym = next.ym;
    persist();
    var counted = rows.length;
    closeModal();
    render();
    toast(counted + '줄을 ' + C.parseYM(next.ym).month + '월 가계부에 저장했습니다');
  }

  /* ================================================================ 앱 잠금 (4자리 숫자)
     앱을 열 때 가계부 본문을 덮는 숫자 잠금 화면입니다.
     · 4자리 숫자는 settings.lock.pinHash 로만 보관해 화면에 다시 보여 주지 않습니다.
     · 설정에서 켜고 끄거나 비밀번호를 바꿀 수 있습니다.
     · 클라우드에 연결돼 있으면 설정과 함께 다른 기기에도 같은 4자리가 적용됩니다. */
  var LOCK_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<rect x="4" y="10.4" width="16" height="10.6" rx="3.2"></rect>' +
    '<path d="M8 10.4V7.7a4 4 0 0 1 8 0v2.7"></path>' +
    '<circle cx="12" cy="15.7" r="1.25" fill="currentColor" stroke="none"></circle></svg>';
  var LOCK_AFTER_MS = 3 * 60 * 1000;      /* 다른 앱을 다녀온 뒤 3분이 지나면 다시 잠금 */
  var lockView = { mode: null, digits: '', stage: 'first', firstHash: '', error: '', notice: '', busy: false };
  var lockHiddenAt = 0;

  function lockCfg() {
    if (!state.settings.lock) state.settings.lock = { enabled: false, pinHash: '', setAt: 0 };
    return state.settings.lock;
  }
  function lockOn() { var l = lockCfg(); return !!(l.enabled && l.pinHash); }

  /* 메인 화면 상단(⚙ 옆)의 ‘지금 잠그기’ 버튼 — 앱 잠금이 켜져 있을 때만 보입니다.
     (끔·켬은 설정에서 바꾸므로 그때마다 여기서 다시 맞춥니다) */
  function paintMainLock() {
    var btn = document.getElementById('mainLockBtn');
    if (btn) btn.hidden = !lockOn();
  }
  /* 화면·저장소에 4자리를 그대로 남기지 않기 위한 짧은 해시 — 어깨너머로 보는 것을 막는
     생활용 잠금이라 암호화가 아니라 화면 가림이 목적입니다. */
  function pinHash(pin) {
    var h = 5381, s = 'soso-lock:' + pin;
    for (var i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
    return 'p' + (h >>> 0).toString(36);
  }

  function lockHint() {
    if (lockView.mode === 'set') return lockView.stage === 'first' ? '기억하기 쉬운 숫자로 정해 주세요' : '같은 숫자를 한 번 더 입력해 주세요';
    return '숫자 키패드나 키보드로 입력할 수 있어요';
  }

  function lockScreenHTML() {
    var setup = lockView.mode === 'set';
    var n = lockView.digits.length;
    var dots = '';
    for (var i = 0; i < 4; i++) dots += '<span class="lock-dot' + (i < n ? ' on' : '') + '"></span>';
    var title = setup ? '앱 잠금 설정' : '소소 가계부';
    var sub = setup
      ? (lockView.stage === 'first' ? '새 비밀번호 4자리를 입력하세요' : '확인을 위해 한 번 더 입력하세요')
      : '비밀번호 4자리를 입력하세요';
    var msg = lockView.error
      ? '<p class="lock-msg err" id="lockMsg">' + esc(lockView.error) + '</p>'
      : lockView.notice
        ? '<p class="lock-msg notice" id="lockMsg">' + esc(lockView.notice) + '</p>'
        : '<p class="lock-msg" id="lockMsg">' + lockHint() + '</p>';
    var pad = ['1', '2', '3', '4', '5', '6', '7', '8', '9'].map(function (k) {
      return '<button type="button" class="lock-key" data-action="lock-key" data-key="' + k + '">' + k + '</button>';
    }).join('') +
      '<button type="button" class="lock-key fn" data-action="lock-clear">지우기</button>' +
      '<button type="button" class="lock-key" data-action="lock-key" data-key="0">0</button>' +
      '<button type="button" class="lock-key fn" data-action="lock-del" aria-label="한 자리 지우기"><svg class="lock-del-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.2 5.5h9.3a2.5 2.5 0 0 1 2.5 2.5v8a2.5 2.5 0 0 1-2.5 2.5H9.2L3.4 12z"></path><path d="M12.4 9.6l4.8 4.8M17.2 9.6l-4.8 4.8"></path></svg></button>';
    return '<div class="lock-screen' + (setup ? ' is-setup' : '') + '" role="dialog" aria-modal="true" aria-label="' + (setup ? '앱 잠금 설정' : '앱 잠금') + '">' +
      (setup ? '<button type="button" class="lock-cancel" data-action="lock-cancel" aria-label="취소">✕</button>' : '') +
      '<div class="lock-card">' +
        '<div class="lock-mascot" aria-hidden="true"><img src="icons/chiikawa_mascot.png" alt=""></div>' +
        '<div class="lock-icon" aria-hidden="true">' + LOCK_SVG + '</div>' +
        '<h2>' + title + '</h2>' +
        '<p class="lock-sub">' + sub + (setup ? ' <span class="tiny muted">' + (lockView.stage === 'first' ? '1/2' : '2/2') + '</span>' : '') + '</p>' +
        '<div class="lock-dots" aria-label="' + n + '자리 입력됨">' + dots + '</div>' +
        msg +
        '<div class="lock-pad">' + pad + '</div>' +
        (setup ? '' : '<button type="button" class="lock-forgot" data-action="lock-forgot">비밀번호를 잊으셨어요?</button>') +
      '</div>' +
    '</div>';
  }

  /* 점·안내 문구만 다시 칠합니다 — 키를 누를 때마다 화면 전체를 새로 그리지 않도록 */
  function paintLock() {
    var host = document.getElementById('lockRoot');
    if (!host) return;
    var n = lockView.digits.length;
    Array.prototype.forEach.call(host.querySelectorAll('.lock-dot'), function (d, i) {
      d.classList.toggle('on', i < n);
    });
    var box = host.querySelector('.lock-dots');
    if (box) box.setAttribute('aria-label', n + '자리 입력됨');
    var msg = host.querySelector('#lockMsg');
    if (msg) {
      msg.className = 'lock-msg' + (lockView.error ? ' err' : lockView.notice ? ' notice' : '');
      msg.textContent = lockView.error || lockView.notice || lockHint();
    }
  }

  function showLock(mode) {
    var host = document.getElementById('lockRoot');
    if (!host) return;
    lockView = { mode: mode || 'unlock', digits: '', stage: 'first', firstHash: '', error: '', notice: '', busy: false };
    host.classList.remove('is-out');
    host.innerHTML = lockScreenHTML();
    host.classList.add('on');
    host.setAttribute('aria-hidden', 'false');
    document.body.classList.add('locked');
  }

  function hideLock() {
    var host = document.getElementById('lockRoot');
    lockView = { mode: null, digits: '', stage: 'first', firstHash: '', error: '', notice: '', busy: false };
    paintMainLock();
    document.documentElement.classList.remove('lock-boot');
    document.body.classList.remove('locked');
    if (!host) return;
    host.setAttribute('aria-hidden', 'true');
    host.classList.add('is-out');
    setTimeout(function () {
      host.classList.remove('on', 'is-out');
      host.innerHTML = '';
    }, 240);
  }

  function lockPress(d) {
    if (!lockView.mode || lockView.busy) return;
    if (lockView.digits.length >= 4) lockView.digits = '';
    lockView.digits += d;
    lockView.error = '';
    lockView.notice = '';
    paintLock();
    if (lockView.digits.length === 4) {
      lockView.busy = true;
      setTimeout(lockSubmit, 110);
    }
  }
  function lockDelete() {
    if (!lockView.mode || lockView.busy) return;
    lockView.digits = lockView.digits.slice(0, -1);
    lockView.error = '';
    paintLock();
  }
  function lockClear() {
    if (!lockView.mode || lockView.busy) return;
    lockView.digits = '';
    lockView.error = '';
    paintLock();
  }

  function lockFail(msg) {
    lockView.digits = '';
    lockView.busy = false;
    lockView.error = msg;
    paintLock();
    var card = document.querySelector('.lock-card');
    if (card) {
      card.classList.remove('shake');
      void card.offsetWidth;
      card.classList.add('shake');
    }
  }

  function lockSubmit() {
    var pin = lockView.digits;
    if (pin.length !== 4) { lockView.busy = false; return; }

    if (lockView.mode === 'unlock') {
      if (pinHash(pin) === lockCfg().pinHash) {
        hideLock();
        render();
      } else {
        lockFail('비밀번호가 맞지 않아요. 다시 입력해 주세요.');
      }
      return;
    }

    /* 설정 — 새 비밀번호 1차 → 확인 2차 */
    if (lockView.stage === 'first') {
      lockView.firstHash = pinHash(pin);
      lockView.stage = 'confirm';
      lockView.digits = '';
      lockView.busy = false;
      document.getElementById('lockRoot').innerHTML = lockScreenHTML();
      return;
    }
    if (pinHash(pin) === lockView.firstHash) {
      var wasOn = lockOn();
      lockCfg().enabled = true;
      lockCfg().pinHash = lockView.firstHash;
      lockCfg().setAt = Date.now();
      persist();
      hideLock();
      if (document.getElementById('modalRoot').innerHTML) rerenderSettings();
      toast(wasOn ? '비밀번호를 바꿨어요 · 다음부터 새 4자리를 입력합니다' : '앱 잠금을 켰어요 · 다음부터 앱을 열 때 4자리를 입력합니다', 4200);
    } else {
      lockView.stage = 'first';
      lockView.firstHash = '';
      lockView.digits = '';
      lockView.busy = false;
      document.getElementById('lockRoot').innerHTML = lockScreenHTML();
      lockFail('두 번 입력한 숫자가 달라요. 처음부터 다시 정해 주세요.');
    }
  }

  function handleLockKey(e) {
    if (!lockView.mode) return;
    if (/^[0-9]$/.test(e.key)) { e.preventDefault(); lockPress(e.key); return; }
    if (e.key === 'Backspace') { e.preventDefault(); lockDelete(); return; }
    if (e.key === 'Escape' && lockView.mode === 'set') { e.preventDefault(); hideLock(); return; }
    if (e.key === 'Enter' && lockView.digits.length === 4) { e.preventDefault(); lockSubmit(); }
  }

  /* 설정 안의 ‘앱 잠금’ 영역 */
  function lockSectionHTML() {
    var on = lockOn();
    var l = lockCfg();
    return '<div class="settings-section" id="lockSection">' +
      '<h3>🔒 앱 잠금 (4자리 숫자)</h3>' +
      '<div class="lock-setting-row">' +
        '<div class="lock-setting-text">' +
          '<b>앱을 켤 때 비밀번호 입력</b>' +
          '<p>켜 두면 앱을 열 때마다 4자리 숫자를 입력해야 가계부가 보입니다. 폰을 잠깐 빌려줄 때도 기록이 가려져요.</p>' +
        '</div>' +
        '<button type="button" class="switch" role="switch" aria-checked="' + on + '" aria-label="앱 잠금" data-action="lock-toggle"><span></span></button>' +
      '</div>' +
      (on
        ? '<div class="lock-status"><span class="lock-status-dot" aria-hidden="true"></span>앱 잠금 켜짐 · 4자리 숫자' + (l.setAt ? ' · ' + fmtDateTime(l.setAt) + ' 설정' : '') + '</div>' +
          '<div class="inline-actions">' +
          '<button type="button" class="btn sm" data-action="lock-change">비밀번호 변경</button>' +
          '<button type="button" class="btn sm ghost" data-action="lock-now">🔒 지금 잠그기</button>' +
          '</div>'
        : '<div class="inline-actions"><button type="button" class="btn primary" data-action="lock-change">잠금 켜기 (4자리 정하기)</button></div>') +
      '<p class="tiny muted">비밀번호는 설정에 함께 저장돼 클라우드에 연결된 PC·폰에서 같은 4자리를 씁니다. 잊으면 다른 기기에서 새 번호로 바꿔 주세요.</p>' +
      '</div>';
  }

  function initLock() {
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) { lockHiddenAt = Date.now(); return; }
      var away = lockHiddenAt ? Date.now() - lockHiddenAt : 0;
      lockHiddenAt = 0;
      if (lockOn() && !lockView.mode && away > LOCK_AFTER_MS) showLock('unlock');
    });
    if (lockOn()) showLock('unlock');
  }

  /* 설정 안의 ‘카드별 청구일’ — 할부 2회차부터 이 날짜로 담깁니다.
     기본 4개 카드는 고정이고, ‘❯ 카드 추가’로 넣은 카드는 ✕로 지울 수 있습니다. */
  function billingSectionInner() {
    var days = C.normalizeCardBillingDays(state.settings.cardBillingDays);
    var rows = C.billingCardNames(state.settings.cardBillingDays).map(function (name) {
      var cur = days[name];
      var fixed = C.isDefaultBillingCard(name);
      var opts = '<option value=""' + (cur ? '' : ' selected') + '>미설정 (결제일)</option>';
      for (var d = 1; d <= 31; d++) {
        opts += '<option value="' + d + '"' + (cur === d ? ' selected' : '') + '>매월 ' + d + '일</option>';
      }
      return '<div class="billing-row' + (fixed ? '' : ' added') + '">' +
        '<span class="billing-card" title="' + esc(name) + '">' + esc(name) + '</span>' +
        '<select data-action="set-billing-day" data-card="' + esc(name) + '" aria-label="' + esc(name) + ' 청구일">' + opts + '</select>' +
        '<span class="billing-state' + (cur ? ' on' : '') + '">' + (cur ? '적용 중' : '미설정') + '</span>' +
        (fixed
          ? '<span class="billing-del-slot" aria-hidden="true"></span>'
          : '<button type="button" class="billing-del" data-action="remove-billing-card" data-card="' + esc(name) +
            '" aria-label="' + esc(name) + ' 지우기" title="' + esc(name) + ' 지우기">✕</button>') +
        '</div>';
    }).join('');

    var dayOpts = '<option value="">청구일</option>';
    for (var dd = 1; dd <= 31; dd++) dayOpts += '<option value="' + dd + '">' + dd + '일</option>';

    return '<h3>💳 카드별 청구일</h3>' +
      '<p>할부로 담을 때 <b>1회차는 결제한 날</b>, <b>2회차부터는 그 카드의 청구일</b>로 들어갑니다. 비워 두면 결제일과 같은 날로 담겨요.</p>' +
      '<div class="billing-grid">' + rows + '</div>' +
      '<div class="billing-add">' +
      '<input id="newBillingName" type="text" maxlength="' + C.CARD_NAME_MAX + '" data-action="new-billing-name" ' +
      'placeholder="카드 이름 (예: 삼성카드)" aria-label="추가할 카드 이름" autocomplete="off">' +
      '<select id="newBillingDay" data-action="new-billing-day" aria-label="추가할 카드의 청구일">' + dayOpts + '</select>' +
      '<button type="button" class="btn" data-action="add-billing-card">＋ 추가</button>' +
      '</div>' +
      '<p class="tiny muted">카드가 더 있으면 이름과 청구일을 넣고 <b>추가</b>를 누르세요. 넣은 카드는 ✕로 지울 수 있고, 기본 4개는 그대로 둡니다.</p>' +
      '<p class="tiny muted">예: 국민카드 14일 · 12월 10일 결제한 3개월 할부 → 12.10 / 01.14 / 02.14</p>';
  }

  function billingSectionHTML() {
    return '<div class="settings-section" id="billingSection">' + billingSectionInner() + '</div>';
  }

  /* 카드를 추가·삭제한 뒤 카드별 청구일 칸만 다시 그립니다(설정 모달은 그대로, 스크롤도 유지). */
  function paintBillingSection() {
    var sec = document.getElementById('billingSection');
    if (!sec) return;
    var modal = sec.closest('.modal');
    var top = modal ? modal.scrollTop : 0;
    sec.innerHTML = billingSectionInner();
    if (modal) modal.scrollTop = top;
  }

  /* ---------------------------------------------------------------- 설정 · 카테고리 관리 (v1.6.15) */
  /* 설정 모달의 ‘카테고리 관리’ — 추가·삭제한 카테고리는 내역 입력·고정지출·빠른 입력·
     영수증 AI·필터에 바로 반영되고, 저장된 내역의 카테고리 글자는 건드리지 않습니다. */
  function categoryChipsHTML(list, kind) {
    var last = list.length ? list[list.length - 1] : '';
    return list.map(function (name) {
      var locked = name === last;
      /* 맨 끝 기본 카테고리(기타·기타수입)는 순서도 바꾸지 않고, 이름도 지우지도 않습니다 */
      if (locked) return '<span class="cat-chip locked">' + esc(name) + '</span>';
      /* v1.7.2 — 화살표 대신 손잡이(⠿)를 끌어 순서를 바꾸고, ‘수정’으로 이름을 바꿉니다. */
      return '<span class="cat-chip" data-drag-item="cat" data-drag-kind="' + kind +
        '" data-drag-key="' + esc(name) + '" draggable="true" title="끌어서 순서 바꾸기">' +
        '<span class="cat-grip" aria-hidden="true"></span>' +
        '<span class="cat-name">' + esc(name) + '</span>' +
        '<button type="button" class="cat-edit" data-action="rename-' + kind + '-cat" data-cat="' + esc(name) +
        '" aria-label="' + esc(name) + ' 이름 수정" title="' + esc(name) + ' 이름 수정">수정</button>' +
        '<button type="button" class="cat-del" data-action="remove-' + kind + '-cat" data-cat="' + esc(name) +
        '" aria-label="' + esc(name) + ' 카테고리 삭제" title="' + esc(name) + ' 삭제">×</button>' +
        '</span>';
    }).join('');
  }

  /* 카테고리 순서 바꾸기 — 내역 입력·고정지출·빠른 입력·필터가 이 순서를 그대로 따릅니다.
     (v1.7.2부터 화면에서는 드래그로 바꾸고, 이 함수는 예전 ◀▶ 동작을 부르는 곳이 있을 때만 씁니다.) */
  function moveCategoryFromSettings(name, kind, dir) {
    var income = kind === 'income';
    var res = C.moveCategory(income ? incomeCategories() : expenseCategories(), name, dir, kind);
    if (!res.ok) return;
    if (income) state.settings.incomeCategories = res.categories;
    else state.settings.expenseCategories = res.categories;
    persist();
    paintCategorySection(kind);
    render();
  }

  function categorySectionInner() {
    var exp = expenseCategories();
    var inc = incomeCategories();
    return '<h3>카테고리 관리</h3>' +
      '<p>추가·삭제한 카테고리는 내역 입력, 고정지출, 빠른 입력, 영수증 AI, 필터에 바로 반영됩니다.</p>' +
      '<div class="cat-group">' +
      '<div class="cat-label">지출 카테고리 (' + exp.length + '개)</div>' +
      '<div class="cat-chips" data-drag-container="cats">' + categoryChipsHTML(exp, 'expense') + '</div>' +
      '<div class="cat-add">' +
      '<input id="newExpenseCat" type="text" maxlength="' + C.CATEGORY_NAME_MAX + '" data-action="new-expense-cat" ' +
      'placeholder="새 지출 카테고리 이름 (예: 구독, 반려동물)" aria-label="추가할 지출 카테고리 이름" autocomplete="off">' +
      '<button type="button" class="btn primary sm" data-action="add-expense-cat">＋ 추가</button>' +
      '</div></div>' +
      '<div class="cat-group">' +
      '<div class="cat-label">수입 카테고리 (' + inc.length + '개)</div>' +
      '<div class="cat-chips" data-drag-container="cats">' + categoryChipsHTML(inc, 'income') + '</div>' +
      '<div class="cat-add">' +
      '<input id="newIncomeCat" type="text" maxlength="' + C.CATEGORY_NAME_MAX + '" data-action="new-income-cat" ' +
      'placeholder="새 수입 카테고리 이름" aria-label="추가할 수입 카테고리 이름" autocomplete="off">' +
      '<button type="button" class="btn primary sm" data-action="add-income-cat">＋ 추가</button>' +
      '</div></div>' +
      '<p class="tiny muted">• 칩을 <b>꾹 누른 채 끌거나</b>(모바일·태블릿) <b>마우스로 끌어</b>(PC) 순서를 바꿔요. (‘기타’는 맨 끝 고정)<br>' +
      '• <b>수정</b>을 누르면 이름을 바꿀 수 있고, 지난 내역·고정지출의 카테고리 이름도 함께 바뀌어요.<br>' +
      '• 삭제해도 기존에 입력된 내역/고정지출 기록은 지워지지 않아요.<br>' +
      '• 클라우드에 연결되어 있으면 PC·폰·태블릿에 추가한 카테고리가 같이 동기화돼요.</p>';
  }

  function categorySectionHTML() {
    return '<div class="settings-section" id="categorySection">' + categorySectionInner() + '</div>';
  }

  /* 카테고리만 다시 그립니다 — 설정 모달의 스크롤과 다른 칸의 입력 상태는 그대로 두고,
     방금 쓰던 입력칸에 다시 포커스를 둡니다. */
  function paintCategorySection(kind, focus) {
    var sec = document.getElementById('categorySection');
    if (!sec) return;
    var modal = sec.closest('.modal');
    var top = modal ? modal.scrollTop : 0;
    sec.innerHTML = categorySectionInner();
    if (modal) modal.scrollTop = top;
    /* 드래그·이름 수정 뒤에는 입력칸으로 포커스를 옮기지 않습니다 */
    if (focus === false) return;
    var input = document.getElementById(kind === 'income' ? 'newIncomeCat' : 'newExpenseCat');
    if (input) input.focus({ preventScroll: true });
  }

  /* 카테고리 추가·삭제 — 설정 모달 안에서 그 섹션만 다시 그려 스크롤·입력 상태를 지킵니다. */
  function categoryOpFailed(res, kind) {
    var last = kind === 'income' ? C.DEFAULT_INCOME_CATEGORY : C.DEFAULT_EXPENSE_CATEGORY;
    if (res.reason === 'empty') return '카테고리 이름을 입력해 주세요';
    if (res.reason === 'long') return '카테고리 이름은 ' + C.CATEGORY_NAME_MAX + '자까지 넣을 수 있어요';
    if (res.reason === 'reserved') return '‘고정지출·이체·전체’는 카테고리 이름으로 쓸 수 없어요';
    if (res.reason === 'dup') return '“' + res.name + '”는 이미 목록에 있는 카테고리예요';
    if (res.reason === 'same') return '지금 이름과 같아요';
    if (res.reason === 'default') return '“' + last + '”는 기본 카테고리라 지울 수 없어요';
    return '이미 목록에 없는 카테고리예요';
  }

  function addCategoryFromSettings(kind) {
    var income = kind === 'income';
    var input = document.getElementById(income ? 'newIncomeCat' : 'newExpenseCat');
    var res = C.addCategory(income ? incomeCategories() : expenseCategories(), input ? input.value : '', kind);
    if (!res.ok) {
      toast(categoryOpFailed(res, kind));
      if (input) input.focus({ preventScroll: true });
      return;
    }
    if (income) state.settings.incomeCategories = res.categories;
    else state.settings.expenseCategories = res.categories;
    persist();
    paintCategorySection(kind);
    render();
    toast('“' + res.name + '” 카테고리를 추가했어요');
  }

  function removeCategoryFromSettings(name, kind) {
    var income = kind === 'income';
    var res = C.removeCategory(income ? incomeCategories() : expenseCategories(), name, kind);
    if (!res.ok) { toast(categoryOpFailed(res, kind)); return; }
    if (income) state.settings.incomeCategories = res.categories;
    else state.settings.expenseCategories = res.categories;
    persist();
    paintCategorySection(kind);
    render();
    toast('“' + res.name + '” 카테고리를 지웠어요 — 지난 기록의 카테고리는 그대로예요', 3000);
  }

  /* ---------------------------------------------------------------- 카테고리 이름 수정 (v1.7.2) */
  /* 이름 수정 모달을 닫으면 설정 → 카테고리 관리로 돌아오도록 기억해 둡니다. */
  var catRenameReturn = '';

  function openCategoryRenameModal(name, kind) {
    catRenameReturn = kind || 'expense';
    var income = kind === 'income';
    if (name === (income ? C.DEFAULT_INCOME_CATEGORY : C.DEFAULT_EXPENSE_CATEGORY)) {
      catRenameReturn = '';
      toast('기본 카테고리는 이름을 바꿀 수 없어요');
      return;
    }
    openModal(modalShell('카테고리 이름 바꾸기',
      '<div class="tx-hint">이름을 바꾸면 <b>지난 모든 달의 내역과 고정지출</b>에 들어 있던 카테고리 이름도 함께 바뀌어요.</div>' +
      '<div class="field" style="margin-top:12px"><label>기존 이름</label>' +
      '<div class="cat-old-name">' + esc(name) + '</div></div>' +
      '<div class="field" style="margin-top:10px"><label for="catRenameInput">새 이름</label>' +
      '<input id="catRenameInput" type="text" maxlength="' + C.CATEGORY_NAME_MAX + '" value="' + esc(name) + '" autocomplete="off" ' +
      'placeholder="예: 간식·음료"></div>' +
      '<div class="cat-rename-note">' +
      '<div>• 모든 달의 월별 가계부·고정지출 내역이 자동으로 바뀌어요</div>' +
      '<div>• 이미 있는 다른 카테고리 이름과는 중복할 수 없어요</div>' +
      '<div>• ' + C.CATEGORY_NAME_MAX + '자까지 쓸 수 있고, ‘고정지출·이체·전체’는 쓸 수 없어요</div>' +
      '</div>',
      '<button type="button" class="btn" data-action="cat-rename-cancel">취소</button>' +
      '<button type="button" class="btn primary" data-action="cat-rename-save" data-kind="' + (income ? 'income' : 'expense') +
      '" data-cat="' + esc(name) + '">이름 변경</button>', 'narrow'));
    var input = document.getElementById('catRenameInput');
    if (input) { input.focus({ preventScroll: true }); try { input.select(); } catch (e) { /* noop */ } }
  }

  /* 이름 수정 모달을 닫고 설정 → 카테고리 관리로 돌아갑니다. */
  function closeCategoryRename() {
    var kind = catRenameReturn;
    catRenameReturn = '';
    closeModal();
    if (!kind) return;
    openSettings();
    setTimeout(function () {
      var sec = document.getElementById('categorySection');
      if (sec) sec.scrollIntoView({ block: 'start' });
    }, 30);
  }

  function saveCategoryRename(kind, oldName) {
    var income = kind === 'income';
    var input = document.getElementById('catRenameInput');
    var res = C.renameCategory(income ? incomeCategories() : expenseCategories(), oldName, input ? input.value : '', kind);
    if (!res.ok) {
      var msg = res.reason === 'default'
        ? '“' + oldName + '”은 기본 카테고리라 이름을 바꿀 수 없어요'
        : categoryOpFailed(res, kind);
      toast(msg);
      if (input) { input.focus({ preventScroll: true }); try { input.select(); } catch (e) { /* noop */ } }
      return;
    }
    if (income) state.settings.incomeCategories = res.categories;
    else state.settings.expenseCategories = res.categories;
    /* 지난 모든 달의 내역·고정지출 카테고리도 함께 바꿉니다. */
    var rec = C.renameCategoryRecords(state.months, res.name, res.newName, kind);
    if (ui.filter && ui.filter.cat === res.name) ui.filter.cat = res.newName;
    persist();
    closeCategoryRename();
    render();
    var n = rec.txCount + rec.itemCount;
    toast('“' + res.name + '” → “' + res.newName + '” 이름을 바꿨어요' +
      (n ? ' · 지난 기록 ' + n + '건도 함께 바뀜' : ''), 3800);
  }

  /* ---------------------------------------------------------------- 설정 */
  function openLivingBudgetModal() {
    var cfg = C.normalizeLivingBudget(state.settings && state.settings.livingBudget);
    var banks = (state.accounts || []).filter(function (a) { return a && a.kind !== 'card'; });
    var bankOpts = '<option value="">자동 (이름에 \'생활비\' 포함 통장)</option>' + banks.map(function (b) {
      return '<option value="' + esc(b.id) + '"' + (cfg.bankAccountId === b.id ? ' selected' : '') + '>' + esc(b.name) + '</option>';
    }).join('');
    var cats = expenseCategories();
    var catChecks = cats.map(function (c) {
      var chk = cfg.categories.indexOf(c) >= 0 ? ' checked' : '';
      return '<label class="lb-cat-chk"><input type="checkbox" name="lbCat" value="' + esc(c) + '"' + chk + '> <span>' + esc(c) + '</span></label>';
    }).join('');
    /* v1.9.0 — 카드별 출금 통장 매핑: 신한·롯데 → 나영이카드+애들학원비 통장, 국민·현대 → 성태 카드 통장 (이름으로 자동 찾기, 직접 고르기 가능) */
    var brands = ['신한', '롯데', '국민', '현대'];
    C.billingCardNames(state.settings.cardBillingDays).forEach(function (nm) {
      var b = String(nm).replace(/카드$/, '');
      if (b && brands.indexOf(b) < 0) brands.push(b);
    });
    Object.keys(cfg.cardBanks || {}).forEach(function (b) {
      if (b && brands.indexOf(b) < 0) brands.push(b);
    });
    var cardBankRows = brands.map(function (brand) {
      var cur = (cfg.cardBanks && cfg.cardBanks[brand]) || '';
      var autoName = C.DEFAULT_CARD_BANK_NAMES[brand] || '이름으로 찾기';
      var opts = '<option value="">자동 (' + esc(autoName) + ')</option>' + banks.map(function (b) {
        return '<option value="' + esc(b.id) + '"' + (cur === b.id ? ' selected' : '') + '>' + esc(b.name) + '</option>';
      }).join('');
      return '<div class="lb-cardbank-row"><label for="lbCardBank_' + esc(brand) + '">' + esc(brand) + '카드 출금 통장</label>' +
        '<select id="lbCardBank_' + esc(brand) + '" data-brand="' + esc(brand) + '">' + opts + '</select></div>';
    }).join('');
    var body = '<div class="form-grid">' +
      '<div class="field"><label for="lbMode">계산 기준</label>' +
        '<select id="lbMode"><option value="budget"' + (cfg.mode === 'budget' ? ' selected' : '') + '>월 예산 기준 (기본)</option>' +
        '<option value="balance"' + (cfg.mode === 'balance' ? ' selected' : '') + '>통장 잔액 기준 (검산용)</option></select></div>' +
      '<div class="field"><label for="lbBank">연결할 생활비 통장</label>' +
        '<select id="lbBank">' + bankOpts + '</select></div>' +
      '<div class="field"><label for="lbMonthlyBudget">월 생활비 예산 (원)</label>' +
        '<input id="lbMonthlyBudget" type="number" inputmode="numeric" value="' + cfg.monthlyBudget + '"></div>' +
      '<div class="field"><label for="lbMult">주말 배수 (평일 1.0 대비)</label>' +
        '<input id="lbMult" type="number" step="0.1" min="1" max="5" value="' + cfg.weekendMultiplier + '"></div>' +
      '<div class="field full"><label class="chk-line"><input type="checkbox" id="lbHolidays"' + (cfg.useHolidays ? ' checked' : '') + '> <span>공휴일(12/25 등)에도 주말 배수 적용</span></label></div>' +
      '<div class="field full"><label>생활비에 포함할 카테고리</label>' +
        '<div class="lb-cat-grid">' + catChecks + '</div>' +
        '<div class="tiny muted" style="margin-top:6px">경조사·교육·자녀·차량·용돈 등은 체크하지 않으면 생활비 합계·일일 예산에서 빠집니다.</div></div>' +
      '<div class="field full"><label class="chk-line"><input type="checkbox" id="lbCardAuto"' + (cfg.cardAutoTransfer ? ' checked' : '') + '> <span>카드 생활비 지출 → 생활비통장에서 카드 출금 통장으로 <b>예정 이체 자동 생성</b></span></label>' +
        '<div class="tiny muted" style="margin-top:4px">고정지출·교육·보험·대출이자·예산 제외 지출은 대상에서 빠져요.</div></div>' +
      '<div class="field full"><label>카드별 출금 통장 매핑</label>' +
        '<div class="lb-cardbank-grid">' + cardBankRows + '</div>' +
        '<div class="tiny muted" style="margin-top:6px">비워 두면 이름으로 자동으로 찾아요 (신한·롯데 → 나영이카드+애들학원비 통장, 국민·현대 → 성태 카드 통장). 통장이 없으면 ‘통장 탭’에서 먼저 추가해 주세요.</div></div>' +
      '</div>';
    var footer = '<button type="button" class="btn ghost" data-action="close-modal">취소</button>' +
      '<button type="button" class="btn primary" data-action="save-living-budget">저장</button>';
    openModal(modalShell('생활비 일일 예산 설정', body, footer, 'narrow'));
  }

  function openSettings() {
    var s = state.settings;
    var body =
      categorySectionHTML() +

      '<div class="settings-section"><h3>테마</h3><p>상단에서도 바로 바꿀 수 있어요.</p>' +
      '<div class="seg">' +
      ['mint', 'gray', 'pink', 'chiikawa'].map(function (t) {
        return '<button type="button" data-action="theme" data-value="' + t + '" aria-pressed="' + (state.theme === t) + '">' + THEME_NAME[t] + '</button>';
      }).join('') + '</div></div>' +

      '<div class="settings-section"><h3>기본값</h3>' +
      '<div class="form-grid">' +
      '<div class="field"><label for="setSalary">기본 월급</label><input id="setSalary" type="text" inputmode="numeric" data-action="set-salary" value="' + (s.defaultSalary ? C.won(s.defaultSalary) : '') + '" placeholder="0"></div>' +
      '<div class="field"><label for="setMethod">기본 결제수단</label><input id="setMethod" type="text" data-action="set-method" value="' + esc(s.defaultMethod) + '" placeholder="국민카드"></div>' +
      '</div>' +
      '<p>새 달을 열면 이전 달 월급을 그대로 가져옵니다.</p></div>' +

      billingSectionHTML() +
      lockSectionHTML() +
      cloudSectionHTML() +
      '<div class="settings-section"><h3>영수증 AI</h3>' +
      '<div class="field"><label>제공자</label><div class="seg">' +
      '<button type="button" data-action="set-provider" data-value="gemini" aria-pressed="' + (s.aiProvider !== 'ollama') + '">Gemini (클라우드)</button>' +
      '<button type="button" data-action="set-provider" data-value="ollama" aria-pressed="' + (s.aiProvider === 'ollama') + '">Ollama (집 PC)</button>' +
      '</div></div>' +
      '<div class="form-grid">' +
      '<div class="field full"><label for="setGeminiKey">Gemini API 키</label><input id="setGeminiKey" type="password" data-action="set-gemini-key" value="' + esc(s.geminiKey) + '" placeholder="AIza… (기본은 이 브라우저에만 저장)" autocomplete="off"></div>' +
      '<div class="field"><label for="setGeminiModel">Gemini 모델</label><input id="setGeminiModel" type="text" data-action="set-gemini-model" value="' + esc(s.geminiModel) + '" placeholder="gemini-3.5-flash-lite"></div>' +
      '<div class="field"><label for="setOllamaUrl">Ollama 주소</label><input id="setOllamaUrl" type="text" data-action="set-ollama-url" value="' + esc(s.ollamaUrl) + '" placeholder="http://localhost:11434"></div>' +
      '<div class="field full"><label for="setOllamaModel">Ollama 비전 모델</label><input id="setOllamaModel" type="text" data-action="set-ollama-model" value="' + esc(s.ollamaModel) + '" placeholder="qwen2.5vl:7b"></div>' +
      '</div>' +
      '<p class="tiny">모델은 <span class="kbd">gemini-3.5-flash-lite</span>를 권장합니다. 새로 발급한 API 키는 예전 모델(gemini-2.5-flash)을 쓸 수 없어서, 그 모델이 저장돼 있으면 자동으로 바꾸고, 호출이 실패하면 gemini-3.8-flash → gemini-2.5-flash-lite → gemini-1.5-flash 순서로 다시 시도합니다.</p>' +
      '<p>키는 이 브라우저에만 저장되고 서버로 보내지 않습니다. 집 PC의 Ollama는 <span class="kbd">OLLAMA_ORIGINS</span> 설정이 필요할 수 있어요. 폰에서 쓰려면 같은 와이파이의 PC 주소(예: http://192.168.0.10:11434)를 넣으세요.</p></div>' +

      '<div class="settings-section"><h3>데이터 백업</h3><p>JSON 파일은 만일을 대비한 사본입니다. 클라우드 동기화를 켜면 PC·폰이 자동으로 맞춰지고, 끄면 이 기기 브라우저에만 저장됩니다.<br>기록을 자동으로 덮어쓸 때는 직전 기록을 자동으로 백업해 둡니다.</p>' +
      '<p class="tiny muted">내보낸 JSON에는 <b>Gemini 키·클라우드 API 키가 들어가지 않습니다</b>. 불러올 때는 이 브라우저에 저장된 키를 그대로 씁니다(키가 든 예전 파일은 그 파일의 키를 씁니다).</p>' +
      '<div class="inline-actions">' +
      '<button type="button" class="btn" data-action="export-json">⬇ JSON 내보내기</button>' +
      '<button type="button" class="btn" data-action="import-json">⬆ 불러오기</button>' +
      '<button type="button" class="btn" data-action="restore-auto-backup">↩ 자동 백업 복원</button>' +
      '<button type="button" class="btn danger" data-action="reset-sample">예시 데이터로 초기화</button>' +
      '<button type="button" class="btn primary" data-action="reset-keep-expected">✨ 이번 달 새로 시작 (고정지출 예상만 남기기)</button>' +
      '<button type="button" class="btn danger" data-action="clear-keep-cards">🧹 데이터 비우기 (카드 분류만 남기기)</button>' +
      '</div>' +
      '<p class="tiny muted" id="autoBackupInfo">자동 백업: ' + esc(autoBackupLabel(readAutoBackup())) + '</p>' +
      '<input id="importFile" type="file" accept="application/json,.json" hidden></div>' +

      '<div class="settings-section"><h3>홈 화면에 추가 (안드로이드)</h3>' +
      '<p>Chrome: 오른쪽 위 ⋮ → <b>홈 화면에 추가</b> → 설치.<br>삼성 인터넷: 아래 메뉴 → <b>페이지 추가</b> → <b>홈 화면</b>.<br>설치하면 주소창 없이 앱처럼 열리고 오프라인에서도 기록을 볼 수 있어요.</p>' +
      '<div class="inline-actions"><button type="button" class="btn primary" data-action="install-app">앱으로 설치</button></div>' +
      '<p class="tiny">버전 ' + APP_VERSION + ' · 저장 위치: ' + (syncStatus === 'live' ? '이 브라우저 localStorage + Firestore(실시간 동기화)' : '이 브라우저 localStorage') + ' (약 ' + bytesToSize((JSON.stringify(state) || '').length) + ')</p></div>';

    openModal(modalShell('설정', body, '<button type="button" class="btn primary" data-action="close-modal">닫기</button>', 'wide'));
  }

  /* ================================================================ 클라우드 동기화 (Firestore)
     저장은 언제나 이 기기(localStorage)에 먼저 하고, 연결돼 있으면 Firestore에도 이어서 씁니다.
     상대 기기에서 온 스냅샷을 적용하는 동안에는 엔진이 push를 막아 무한 루프가 생기지 않습니다. */

  function loadSyncMeta() {
    try { return JSON.parse(localStorage.getItem(SYNC_KEY) || '{}') || {}; } catch (e) { return {}; }
  }
  function syncMeta() { if (!syncMetaCache) syncMetaCache = loadSyncMeta(); return syncMetaCache; }
  function saveSyncMeta(patch) {
    var meta = syncMeta();
    Object.keys(patch || {}).forEach(function (k) { meta[k] = patch[k]; });
    try { localStorage.setItem(SYNC_KEY, JSON.stringify(meta)); } catch (e) { /* noop */ }
  }
  function getDeviceId() {
    var meta = syncMeta();
    if (!meta.deviceId) {
      meta.deviceId = 'dev-' + Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-4);
      saveSyncMeta({ deviceId: meta.deviceId });
    }
    return meta.deviceId;
  }

  function fmtDateTime(ms) {
    var n = Number(ms);
    if (!n) return '';
    var d = new Date(n);
    if (isNaN(d.getTime())) return '';
    return (d.getMonth() + 1) + '.' + C.pad2(d.getDate()) + ' ' + C.pad2(d.getHours()) + ':' + C.pad2(d.getMinutes());
  }

  /* ---------------------------------------------------------------- 자동 백업
     자동으로 한쪽을 덮어쓰기 직전에 사라질 쪽 기록을 한 개만 남깁니다.
       dir 'cloud-won' — 클라우드 최신 기록을 받아와서 이 기기 기록이 사라질 때(백업 = 이 기기 기록)
       dir 'local-won' — 이 기기 기록을 올려서 클라우드 기록이 사라질 때(백업 = 클라우드 기록) */
  function readAutoBackup() {
    try {
      var b = JSON.parse(localStorage.getItem(AUTO_BACKUP_KEY) || 'null');
      return b && b.state ? b : null;
    } catch (e) { return null; }
  }
  function saveAutoBackup(dir, snapshot) {
    if (!snapshot) return;
    try {
      localStorage.setItem(AUTO_BACKUP_KEY, JSON.stringify({ at: Date.now(), dir: dir, state: snapshot }));
    } catch (e) { /* 용량이 부족하면 백업만 못 남김 — 동기화는 계속 */ }
  }
  function autoBackupLabel(b) {
    if (!b) return '자동 백업 없음';
    return fmtDateTime(b.at) + ' · ' + (b.dir === 'cloud-won'
      ? '클라우드 최신 기록을 받기 전 이 기기 기록'
      : '이 기기 기록으로 덮어쓰기 전 클라우드 기록');
  }
  /* 엔진이 자동으로 어느 한쪽을 덮어쓰기 직전에 부릅니다.
     덮어써서 사라질 쪽(이 기기 또는 클라우드) 기록을 남깁니다. */
  function handleAutoMerge(plan, doc) {
    if (!plan) return;
    if (plan.reason === 'newest-cloud') saveAutoBackup('cloud-won', C.normalizeState(state));
    else if (plan.reason === 'newest-local') saveAutoBackup('local-won', doc && doc.state ? doc.state : null);
  }

  function restoreAutoBackup() {
    var b = readAutoBackup();
    if (!b) { toast('복원할 자동 백업이 없어요'); return; }
    var when = fmtDateTime(b.at) || '알 수 없는 시각';
    var what = b.dir === 'cloud-won' ? '클라우드 최신 기록을 받기 전의 이 기기 기록' : '이 기기 기록으로 덮어쓰기 전의 클라우드 기록';
    if (!window.confirm(when + ' ' + what + '으로 되돌릴까요?\n지금 화면의 기록은 이 자동 백업 내용으로 바뀝니다.')) return;
    var keepCloud = state.settings.cloud;
    var keepKey = state.settings.geminiKey;
    state = C.normalizeState(b.state);
    state.settings.cloud = keepCloud;                       /* 연결 정보는 지금 것을 그대로 */
    if (!(keepCloud && keepCloud.includeKeys)) state.settings.geminiKey = keepKey;
    persist();                                              /* 사용자가 되돌린 것이니 클라우드에도 반영 */
    focusOnData();
    closeModal();
    render();
    toast(when + ' 자동 백업으로 되돌렸어요', 3600);
  }

  function summaryLine(sum) {
    if (!sum || !sum.hasData) return '기록 없음';
    var parts = [];
    if (sum.months) parts.push(sum.months + '개월');
    if (sum.txs) parts.push('내역 ' + sum.txs + '건');
    if (sum.fixedActual) parts.push('고정지출 ' + sum.fixedActual + '건');
    if (sum.entries) parts.push('입출금 ' + sum.entries + '건');
    return parts.join(' · ') || '기록 있음';
  }

  /* 지금 화면(입력 중인 값) 기준 공유 문서 ID — 규칙 미리보기용 */
  function currentDocId() {
    var cs = state.settings.cloud;
    var ledgerEl = document.getElementById('cloudLedger');
    var pinEl = document.getElementById('cloudPin');
    var ledger = ledgerEl && ledgerEl.value.trim() ? ledgerEl.value : (cs.ledgerId || 'soso-home');
    var direct = CL.parseDocIdInput(ledger);       /* 문서 ID를 통째로 넣은 경우 비밀번호 없이 그대로 */
    if (direct && direct.ok) return direct.docId;
    var pin = pinEl && pinEl.value ? pinEl.value : '';
    if (pin && pin.length >= CL.PIN_MIN) return CL.buildDocId(ledger, pin);
    if (cs.docId) return cs.docId;
    return CL.buildDocId(ledger, '');
  }
  function docPathLabel() { return 'ledgers/' + (currentDocId() || 'soso-home'); }
  function rulesPreview() { return CL.rulesText(currentDocId() || 'soso-home'); }

  /* 공유 ID·비밀번호를 고치면 규칙 미리보기와 문서 경로를 바로 따라 바꿉니다 */
  function refreshRulesPreview() {
    var pre = document.getElementById('cloudRules');
    var pathEl = document.getElementById('cloudDocPath');
    if (pathEl) pathEl.textContent = docPathLabel();
    if (pre) pre.textContent = rulesPreview();
  }

  function configMetaText() {
    var cs = state.settings.cloud;
    if (!CL) return '';
    var r = CL.resolveConfig(cs.config);
    if (r.source === 'default') return '기본 내장됨 · soso-home (직접 입력 시 덮어씀)';
    if (r.source === 'partial') return '저장된 설정이 불완전해요 · ' + r.missing.join(', ') + ' 값이 빠졌습니다';
    var key = r.config.apiKey ? ' · apiKey …' + String(r.config.apiKey).slice(-4) : '';
    return '직접 넣은 설정 사용 중 · ' + (r.config.projectId || 'projectId 없음') + key + ' (지우면 기본값으로 돌아감)';
  }

  function cloudStatusRowHTML() {
    var info = CL ? CL.statusInfo(syncStatus) : { label: '로컬만 저장', tone: 'local', hint: '' };
    var cs = state.settings.cloud;
    var line;
    if (syncStatus === 'live') {
      var meta = syncMeta();
      line = '공유 ID ' + (cs.ledgerId || '') + (meta.lastSyncAt ? ' · 마지막 ' + fmtDateTime(meta.lastSyncAt) : '');
    } else if (syncStatus === 'connecting') {
      line = 'Firebase에 연결하는 중…';
    } else if (syncStatus === 'error') {
      line = syncDetail || info.hint;
    } else {
      line = info.hint;
    }
    return '<div class="sync-row">' +
      '<span class="sync-badge" id="cloudBadge" data-state="' + info.tone + '">' +
      '<span class="sb-dot" aria-hidden="true"></span><span class="sb-text">' + esc(info.label) + '</span></span>' +
      '<span class="tiny ' + (syncStatus === 'error' ? 'sync-err' : 'muted') + '" id="cloudMeta">' + esc(line) + '</span>' +
      '</div>';
  }

  function cloudSectionHTML() {
    if (!CL) {
      return '<div class="settings-section" id="cloudSection"><h3>☁️ 클라우드 동기화</h3>' +
        '<p>동기화 모듈을 불러오지 못했어요. 페이지를 새로고침해 주세요.</p></div>';
    }
    var cs = state.settings.cloud;
    var connected = !!(cs.docId && cs.enabled);
    var steps = CL.setupSteps().map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('');
    var form =
      '<details class="cloud-form"' + (connected ? '' : ' open') + '>' +
      '<summary>연결 설정' + (connected ? ' (공유 ID ' + esc(cs.ledgerId || '') + ')' : '') + '</summary>' +
      '<div class="form-grid">' +
      '<div class="field full"><label for="cloudConfig">firebaseConfig 붙여넣기 <span class="tiny muted">(선택)</span></label>' +
      '<textarea id="cloudConfig" class="code" rows="4" spellcheck="false" autocapitalize="off" placeholder="필요 없으면 비워 두세요 — 기본 soso-home 설정으로 연결됩니다.\n(다른 Firebase 프로젝트를 쓸 때만 여기에 firebaseConfig를 통째로 붙여넣으세요)"></textarea>' +
      '<div class="tiny muted" id="cloudConfigMeta">' + esc(configMetaText()) + '</div>' +
      '<div class="inline-actions"><button type="button" class="btn sm" data-action="cloud-parse">설정 읽기</button>' +
      '<button type="button" class="btn sm ghost" data-action="cloud-clear-config">지우기</button></div></div>' +
      '<div class="field"><label for="cloudLedger">가계부 공유 ID</label>' +
      '<input id="cloudLedger" type="text" value="' + esc(cs.ledgerId || 'soso-home') + '" placeholder="soso-home" autocapitalize="off" spellcheck="false">' +
      '<div class="tiny muted">문서 ID(예: soso-home~0123456789abcdef)를 통째로 넣으면 비밀번호 없이 바로 연결돼요.</div></div>' +
      '<div class="field"><label for="cloudPin">연결 비밀번호 (8자 이상)</label>' +
      '<input id="cloudPin" type="password" value="" placeholder="PC·폰에 같은 값" autocomplete="new-password">' +
      '<div class="tiny muted">문서 ID를 직접 넣었을 때는 비워 두어도 됩니다.</div></div>' +
      '<div class="full inline-actions"><button type="button" class="btn sm ghost" data-action="cloud-gen-pin">비밀번호 자동 만들기</button>' +
      '<label class="check"><input type="checkbox" data-action="cloud-include-keys"' + (cs.includeKeys ? ' checked' : '') + '> Gemini API 키도 함께 동기화</label></div>' +
      '</div></details>';
    var actions = '<div class="inline-actions">' +
      '<button type="button" class="btn primary" data-action="cloud-connect">' + (connected ? '다시 연결' : '☁️ 클라우드에 연결') + '</button>' +
      (connected
        ? '<button type="button" class="btn sm" data-action="cloud-sync-now">⬆ 지금 올리기</button>' +
          '<button type="button" class="btn sm" data-action="cloud-pull">⬇ 클라우드에서 가져오기</button>' +
          '<button type="button" class="btn sm" data-action="cloud-compare">☁️ 기록 직접 비교</button>' +
          '<button type="button" class="btn sm ghost" data-action="cloud-disconnect">연결 끊기</button>'
        : '') +
      '</div>';
    return '<div class="settings-section" id="cloudSection">' +
      '<h3>☁️ 클라우드 동기화 <span class="tiny muted">· PC·폰 공유</span></h3>' +
      '<div id="cloudStatusRow">' + cloudStatusRowHTML() + '</div>' +
      '<p>같은 공유 ID·비밀번호를 넣은 기기끼리 기록이 새로고침 없이 맞춰집니다. 앱을 열면 양쪽 중 <b>더 최근에 저장된 기록</b>을 자동으로 적용하고, 덮어쓰기 직전 기록은 자동 백업해 둡니다. 연결하지 않아도 이 기기 저장은 그대로 동작해요.</p>' +
      '<p class="tiny muted">firebaseConfig는 기본 <b>soso-home</b> 설정이 들어 있어 비워 두어도 됩니다. 다른 Firebase 프로젝트를 쓰려면 붙여넣어 덮어쓰세요(지우면 다시 기본값).</p>' +
      form + actions +
      '<details class="guide"><summary>Firebase 무료 DB 만드는 방법 (요약)</summary><ol>' + steps + '</ol>' +
      '<p class="tiny muted">무료(Spark) 요금제로 충분해요 — 하루 읽기 5만 회·쓰기 2만 회까지 무료이고, 가계부는 하루 수십 번만 씁니다.</p></details>' +
      '<details class="guide"><summary>Firestore 보안 규칙 (복사 → 콘솔 “규칙”에 붙여넣기)</summary>' +
      '<p class="tiny muted">이 가계부 문서 <b id="cloudDocPath">' + esc(docPathLabel()) + '</b> 하나만 열고 나머지는 모두 닫는 규칙이에요. 연결 전이라면 지금 입력한 공유 ID·비밀번호 기준으로 만들어집니다.</p>' +
      '<pre id="cloudRules">' + esc(rulesPreview()) + '</pre>' +
      '<div class="inline-actions"><button type="button" class="btn sm" data-action="cloud-copy-rules">📋 규칙 복사</button></div>' +
      '</details>' +
      '</div>';
  }

  function updateSyncBadge() {
    if (!CL) return;
    var info = CL.statusInfo(syncStatus);
    ['syncBadge', 'cloudBadge'].forEach(function (id) {
      var el = document.getElementById(id);
      if (!el) return;
      el.setAttribute('data-state', info.tone);
      el.setAttribute('aria-label', '동기화 상태: ' + info.label);
      el.setAttribute('title', '동기화 상태: ' + info.label + (syncStatus === 'error' && syncDetail ? ' — ' + syncDetail : ''));
      var t = el.querySelector('.sb-text');
      if (t) t.textContent = info.label;
    });
    var foot = document.getElementById('footStore');
    if (foot) {
      foot.textContent = syncStatus === 'live'
        ? '소소 가계부 · 클라우드와 실시간 동기화 중'
        : '소소 가계부 · 데이터는 이 기기 브라우저에만 저장됩니다';
    }
  }

  function refreshSyncUI() {
    updateSyncBadge();
    var row = document.getElementById('cloudStatusRow');
    if (row) row.innerHTML = cloudStatusRowHTML();
    var metaEl = document.getElementById('cloudConfigMeta');
    if (metaEl) metaEl.textContent = configMetaText();
  }

  /* 설정 모달을 다시 그립니다(버튼을 누른 뒤라 입력 중인 값이 없을 때만 호출) */
  function rerenderSettings() {
    if (!document.getElementById('modalRoot').innerHTML) return;
    var body = document.querySelector('.modal .body');
    var top = body ? body.scrollTop : 0;
    openSettings();
    setTimeout(function () {
      var b = document.querySelector('.modal .body');
      if (b) b.scrollTop = top;
    }, 0);
  }

  function openSyncSection() {
    openSettings();
    setTimeout(function () {
      var sec = document.getElementById('cloudSection');
      if (!sec) return;
      sec.scrollIntoView({ block: 'center' });
      var target = document.getElementById('cloudLedger') || document.getElementById('cloudConfig');
      if (target) target.focus({ preventScroll: true });
    }, 60);
  }

  function parseCloudForm(showToast) {
    var el = document.getElementById('cloudConfig');
    if (!el) return null;
    var parsed = CL.parseFirebaseConfig(el.value);
    var meta = document.getElementById('cloudConfigMeta');
    if (!parsed.ok) {
      if (meta) meta.textContent = parsed.error;
      if (showToast) toast(parsed.error, 5200);
      return null;
    }
    state.settings.cloud.config = parsed.config;
    persist(null, { auto: true });   /* 연결 설정은 기록이 아니라 기기 설정 */
    if (meta) meta.textContent = configMetaText();
    el.value = '';
    if (showToast) toast('설정을 읽었습니다 · ' + (parsed.config.projectId || 'projectId') + ' · 이제 “클라우드에 연결”을 눌러 주세요', 4200);
    return parsed.config;
  }

  function readCloudForm() {
    var cs = state.settings.cloud;
    var cfgEl = document.getElementById('cloudConfig');
    var ledgerEl = document.getElementById('cloudLedger');
    var pinEl = document.getElementById('cloudPin');
    var includeEl = document.querySelector('[data-action="cloud-include-keys"]');
    var config = cs.config;
    if (cfgEl && cfgEl.value.trim()) {
      var parsed = CL.parseFirebaseConfig(cfgEl.value);
      if (!parsed.ok) return { error: parsed.error };
      config = parsed.config;
    }
    return {
      config: config,
      ledgerId: ledgerEl ? ledgerEl.value.trim() : cs.ledgerId,
      pin: pinEl ? pinEl.value : '',
      includeKeys: includeEl ? !!includeEl.checked : cs.includeKeys
    };
  }

  function connectFromForm() {
    var form = readCloudForm();
    if (form.error) { toast(form.error, 5200); return; }
    var cs = state.settings.cloud;
    var v = CL.validateConnection({ config: form.config, ledgerId: form.ledgerId, pin: form.pin });
    if (!v.ok) { toast(v.errors[0].message, 5200); return; }

    var docId = v.docId;
    /* 비밀번호를 다시 넣지 않아도 기존 연결 유지 (문서 ID를 직접 넣었을 때는 그 값을 그대로 씀) */
    if (!v.directDoc && !form.pin && cs.docId) docId = cs.docId;
    if (!docId) { toast('공유 ID를 확인해 주세요', 4000); return; }
    if (cs.docId && cs.docId !== docId &&
      !window.confirm('공유 ID나 비밀번호가 바뀌면 새 공유 공간에 연결됩니다. 기존 클라우드 기록은 지워지지 않아요. 계속할까요?')) return;

    state.settings.cloud = C.normalizeCloudSettings({
      enabled: true,
      /* 붙여넣어 저장한 설정만 보관 — 비우면 내장 기본(soso-home) 설정을 그대로 씁니다 */
      config: v.configSource === 'saved' ? v.config : null,
      ledgerId: v.ledgerId || cs.ledgerId,
      docId: docId,
      pinHash: v.pinHash || cs.pinHash,
      includeKeys: form.includeKeys
    });
    persist(null, { auto: true });   /* 연결 설정은 기록이 아니라 기기 설정 */
    toast('클라우드에 연결하는 중…', 1600);
    beginSync(state.settings.cloud).then(function (res) {
      if (!res) return;
      if (!res.ok) { toast(res.error || '연결하지 못했어요', 5200); }
      else if (!isAutoMergePlan(res.plan)) toast('실시간 동기화를 시작했어요', 3200);
      rerenderSettings();
    });
  }

  function beginSync(cs) {
    if (!CL) return Promise.resolve({ ok: false, error: '동기화 모듈을 불러오지 못했어요' });
    if (!cs || !cs.docId) return Promise.resolve({ ok: false, error: '연결 설정이 없습니다' });
    var rc = CL.resolveConfig(cs.config);
    if (rc.missing.length) return Promise.resolve({ ok: false, error: 'firebaseConfig에 ' + rc.missing.join(', ') + ' 값이 빠졌어요. 다시 복사해 붙여넣어 주세요.' });
    stopSync();
    syncStatus = 'connecting';
    syncDetail = '';
    updateSyncBadge();
    refreshSyncUI();

    var transport = CL.createFirebaseTransport(rc.config, cs.docId, { onError: handleSyncError });
    var gen = ++syncGen;
    var connectTimer = setTimeout(function () {
      if (gen !== syncGen || syncStatus !== 'connecting') return;
      syncStatus = 'error';
      syncDetail = 'Firebase에 연결하지 못했어요. firebaseConfig·Firestore 데이터베이스·보안 규칙을 확인한 뒤 “다시 연결”을 눌러 주세요. (기록은 이 기기에 계속 저장됩니다)';
      updateSyncBadge();
      refreshSyncUI();
    }, CONNECT_TIMEOUT_MS);
    syncEngine = CL.createSyncEngine({
      deviceId: getDeviceId(),
      transport: transport,
      includeKeys: function () { return !!state.settings.cloud.includeKeys; },
      getState: function () { return state; },
      setState: applyRemoteState,
      mergeLocal: mergeRemoteState,
      sample: function () { return C.sampleState(); },
      getLocalAt: function () { return syncMeta().localChangedAt || 0; },
      onAutoMerge: handleAutoMerge,
      now: function () { return Date.now(); },
      onStatus: function (s, d) {
        syncStatus = s;
        syncDetail = d || '';
        updateSyncBadge();
        refreshSyncUI();
      },
      onSynced: function (kind, at) {
        saveSyncMeta({ lastSyncAt: at });
        refreshSyncUI();
      },
      onRemote: function () {
        var now = Date.now();
        if (now - remoteToastAt > 2500) {
          remoteToastAt = now;
          toast('다른 기기에서 바뀐 내용을 불러왔어요');
        }
      },
      onError: handleSyncError
    });
    return syncEngine.connect({}).then(function (res) {
      clearTimeout(connectTimer);
      refreshSyncUI();
      updateSyncBadge();
      notifyAutoMerge(res && res.plan);
      return res;
    }, function (err) {
      clearTimeout(connectTimer);
      throw err;
    });
  }

  /* 모달 대신 짧게 알립니다. 같은 내용·예시 데이터는 조용히. */
  function notifyAutoMerge(plan) {
    if (!plan) return;
    if (plan.reason === 'newest-cloud') {
      toast('클라우드의 최신 기록(' + fmtDateTime(plan.remoteUpdatedAt) + ')을 불러왔어요', 3600);
    } else if (plan.reason === 'newest-local') {
      toast('이 기기의 최신 기록을 클라우드에 올렸어요', 3600);
    }
  }
  function isAutoMergePlan(plan) {
    return !!plan && (plan.reason === 'newest-cloud' || plan.reason === 'newest-local');
  }

  /* 원격 스냅샷 적용 — 엔진이 applying 플래그를 켜 둔 상태라 persist()가 push로 이어지지 않습니다 */
  function applyRemoteState(next) {
    state = C.normalizeState(next);
    persist(null, { auto: true });   /* 클라우드에서 받은 것 — 이 기기 변경 시각을 올리지 않음 */
    document.body.dataset.theme = state.theme;
    renderForRemote();
  }

  /* 클라우드에서 받은 내용 + 이 기기의 연결 정보 합치기 */
  function mergeRemoteState(incoming, current) {
    var local = (current && current.settings) || {};
    if (!incoming.settings) incoming.settings = {};
    incoming.settings.cloud = local.cloud || null;                 /* 연결 정보는 기기별 */
    if (!(local.cloud && local.cloud.includeKeys)) {
      incoming.settings.geminiKey = local.geminiKey || '';         /* 키는 선택했을 때만 따라옴 */
    }
    return incoming;
  }

  /* 입력 중인 칸의 포커스를 뺏지 않도록 잠시 미룹니다 */
  function renderForRemote() {
    var ae = document.activeElement;
    if (ae && ae.closest && ae.closest('#view') && /^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName)) {
      renderSyncPending = true;
      return;
    }
    render();
  }

  function showChoiceModal(remote, plan, opts) {
    var o = opts || {};
    var p = plan || {
      local: CL.summarizeState(state),
      remote: CL.summarizeState(remote && remote.state),
      remoteUpdatedAt: remote && remote.updatedAt
    };
    var body =
      '<p>클라우드에 이미 기록이 있어요. 어느 쪽을 이어서 쓸지 골라 주세요.</p>' +
      '<div class="choice-grid">' +
      '<div class="choice-box"><div class="cb-title">☁️ 클라우드</div>' +
      '<div class="cb-sub">' + esc(summaryLine(p.remote)) + '</div>' +
      '<div class="tiny muted" style="margin-top:4px">마지막 수정 ' + esc(fmtDateTime(p.remoteUpdatedAt) || '알 수 없음') + '</div></div>' +
      '<div class="choice-box"><div class="cb-title">📱 이 기기</div>' +
      '<div class="cb-sub">' + esc(summaryLine(p.local)) + '</div>' +
      '<div class="tiny muted" style="margin-top:4px">공유 ID ' + esc(state.settings.cloud.ledgerId || '') + '</div></div>' +
      '</div>' +
      '<p class="tiny muted">덮어쓰면 반대쪽 기록은 화면에서 사라져요. 사라지는 쪽은 자동 백업되니 설정 → 데이터 백업의 “↩ 자동 백업 복원”으로 되돌릴 수 있습니다.</p>';
    var footer =
      '<div class="choice-actions">' +
      '<button type="button" class="btn danger" data-action="cloud-choice-local">이 기기로 덮어쓰기</button>' +
      '<button type="button" class="btn primary" data-action="cloud-choice-cloud">클라우드 데이터 불러오기</button>' +
      (o.manual
        ? '<button type="button" class="btn ghost wide" data-action="close-modal">닫기</button>'
        : '<button type="button" class="btn ghost wide" data-action="cloud-dismiss">나중에</button>') +
      '</div>';
    openModal(modalShell('클라우드에 기록이 있어요', body, footer, 'narrow'));
  }

  function chooseCloud(kind) {
    if (!syncEngine) { closeModal(); return; }
    /* 사용자가 골라 덮어쓸 때도 사라지는 쪽을 자동 백업해 둡니다 */
    if (kind === 'cloud') saveAutoBackup('cloud-won', C.normalizeState(state));
    else {
      var remoteDoc = syncEngine.lastRemoteDoc && syncEngine.lastRemoteDoc();
      saveAutoBackup('local-won', remoteDoc && remoteDoc.state ? remoteDoc.state : null);
    }
    closeModal();
    syncEngine.resolveChoice(kind).then(function (r) {
      if (!r || !r.ok) toast('연결을 마치지 못했어요', 4200);
      else toast(kind === 'cloud' ? '클라우드 기록을 불러왔습니다' : '이 기기 기록으로 클라우드를 채웠습니다');
      refreshSyncUI();
    });
  }

  /* 설정의 “기록 직접 비교” — 사용자가 원할 때만 예전 선택 모달을 엽니다 */
  function compareCloud() {
    if (!syncEngine) { toast('먼저 클라우드에 연결해 주세요'); return; }
    syncEngine.compare().then(function (r) {
      if (!r || !r.ok) { toast((r && r.error) || '클라우드 기록을 읽지 못했어요', 4800); return; }
      var plan = r.plan || {};
      if (plan.action === 'same') { toast('양쪽 기록이 같아요'); return; }
      if (!r.remote || !r.remote.state) { toast('클라우드에 저장된 기록이 없어요'); return; }
      showChoiceModal(r.remote, plan, { manual: true });
    });
  }

  function dismissChoice() {
    if (syncEngine) syncEngine.stop();
    syncEngine = null;
    state.settings.cloud.enabled = false;
    persist(null, { auto: true });   /* 연결 설정만 바뀜 */
    closeModal();
    syncStatus = 'local';
    syncDetail = '';
    refreshSyncUI();
    toast('연결을 잠시 멈췄어요. 설정에서 다시 연결할 수 있습니다', 4200);
  }

  function disconnectCloud() {
    if (!window.confirm('클라우드 연결을 끊을까요? 이 기기의 기록은 그대로 남고, 클라우드에 저장된 기록도 지워지지 않습니다.')) return;
    stopSync();
    state.settings.cloud.enabled = false;
    persist(null, { auto: true });   /* 연결 설정만 바뀜 */
    refreshSyncUI();
    rerenderSettings();
    toast('이 기기 브라우저에만 저장합니다');
  }

  function stopSync() {
    syncGen++;
    if (syncEngine) { try { syncEngine.stop(); } catch (e) { /* noop */ } }
    syncEngine = null;
    syncStatus = 'local';
    syncDetail = '';
    updateSyncBadge();
  }

  function syncNow() {
    if (!syncEngine) {
      if (state.settings.cloud.docId) beginSync(state.settings.cloud);
      else toast('먼저 클라우드에 연결해 주세요');
      return;
    }
    syncEngine.push('manual', true).then(function (r) {
      if (r && r.ok) toast('클라우드에 올렸습니다 · ' + fmtDateTime(r.updatedAt));
      else toast((r && r.error) || '올리지 못했어요', 4800);
      refreshSyncUI();
    });
  }

  function pullCloud() {
    if (!syncEngine) { toast('먼저 클라우드에 연결해 주세요'); return; }
    if (!window.confirm('클라우드에 저장된 최신 기록으로 이 기기를 덮어쓸까요? 이 기기의 기록은 사라집니다.')) return;
    saveAutoBackup('cloud-won', C.normalizeState(state));   /* 덮어쓰기 직전 이 기기 기록 */
    syncEngine.pull().then(function (r) {
      if (r && r.ok) toast(r.applied ? '클라우드 기록을 불러왔습니다' : '이미 최신 상태예요');
      else toast((r && r.error) || '가져오지 못했어요', 4800);
      refreshSyncUI();
    });
  }

  function fallbackCopy(text) {
    try {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      var ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch (e) { return false; }
  }
  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).then(function () { return true; }, function () { return fallbackCopy(text); });
    }
    return Promise.resolve(fallbackCopy(text));
  }

  function copyRules() {
    var text = rulesPreview();
    var target = document.getElementById('cloudRules');
    if (target) target.textContent = text;
    copyText(text).then(function (ok) {
      toast(ok
        ? '보안 규칙을 복사했어요 — Firebase 콘솔의 “규칙”에 붙여넣고 게시하세요'
        : '복사하지 못했어요. 규칙 칸을 길게 눌러 직접 복사해 주세요', 5200);
    });
  }

  function genPin() {
    var el = document.getElementById('cloudPin');
    if (!el) return;
    var chars = 'abcdefghjkmnpqrstuvwxyz23456789';
    var s = '';
    for (var i = 0; i < 16; i++) s += chars.charAt(Math.floor(Math.random() * chars.length));
    el.type = 'text';
    el.value = s;
    copyText(s);
    toast('비밀번호를 만들었어요(복사됨). 폰에서도 같은 값을 입력하세요', 5200);
  }

  function handleSyncError(err) {
    if (!err) return;
    syncStatus = 'error';
    syncDetail = CL.describeError(err);
    updateSyncBadge();
    refreshSyncUI();
  }

  function initCloud() {
    updateSyncBadge();
    if (!CL) return;
    var cs = state.settings.cloud;
    if (cs.enabled && cs.docId) {
      beginSync(cs);   /* 모달 없이 더 최근 기록을 자동 적용하고, 결과는 토스트로 알립니다 */
    }
    /* 끊겼다가 돌아오면 한 번 더 시도합니다 */
    function retryIfNeeded() {
      if (!state.settings.cloud.enabled || syncStatus !== 'error') return;
      var now = Date.now();
      if (now - syncRetryAt < 8000) return;
      syncRetryAt = now;
      beginSync(state.settings.cloud);
    }
    window.addEventListener('online', retryIfNeeded);
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) retryIfNeeded();
    });
  }

  /* ---------------------------------------------------------------- 고정지출 모달 */
  /* 항목 추가·수정 모달 (v1.6.14 — 고정지출 그룹 = 카테고리)
     예전에는 ‘지출 그룹’을 따로 골랐지만, 지금은 카테고리만 골라 저장합니다.
     저장할 때 카테고리와 같은 이름의 그룹으로 옮겨 담기 때문에, 카테고리를 바꾸면
     화면의 카테고리 카드로 바로 옮겨 갑니다. */
  function fixedFindItem(m, iid) {
    var hit = null;
    ((m && m.fixedGroups) || []).forEach(function (g) {
      (g.items || []).forEach(function (x) { if (!hit && iid && x && x.id === iid) hit = { g: g, it: x }; });
    });
    return hit;
  }

  function openItemModal(gid, iid, opts) {
    var o = opts || {};
    var m = ensureMonth(ui.ym);
    var found = iid ? fixedFindItem(m, iid) : null;
    var it = found ? found.it : null;
    var curCat = it ? fixedCategoryName(it) : (String(o.category || '').trim() || defaultFixedCategory());
    if (curCat === C.FIXED_CATEGORY) curCat = '기타';
    var catList = categoriesInUse(expenseCategories(), m);
    if (catList.indexOf(curCat) < 0) catList.push(curCat);
    /* 결제 수단 — 내역 입력과 같은 목록(카드/통장/현금/직접 입력)을 쓰고, 비용은 미지정으로 둡니다 */
    var methodVal = it ? String(it.method == null ? '' : it.method).trim() : '';
    var methodOpts = txMethodOptions();
    var methodInList = methodOpts.some(function (x) { return x.value === methodVal; });
    var pickMethod = methodInList ? methodVal : (methodVal ? TX_METHOD_CUSTOM : '');
    var customMethod = methodInList ? '' : methodVal;
    var body = '<div class="form-grid">' +
      '<div class="field full"><label for="itemName">항목 이름</label><input id="itemName" type="text" value="' + esc(it ? it.name : '') + '" placeholder="예: 폰3+TV+인터넷"></div>' +
      '<div class="field"><label for="itemCat">카테고리 (고정지출 그룹으로 바로 연결)</label><select id="itemCat">' +
      catList.map(function (c) {
        return '<option value="' + esc(c) + '"' + (curCat === c ? ' selected' : '') + '>' + esc(c) + '</option>';
      }).join('') + '</select></div>' +
      '<div class="field"><label for="itemDay">매달 지출 일자</label><select id="itemDay">' +
      '<option value="">선택 안 함</option>' +
      (function () {
        var cur = C.normalizeFixedDay(it ? it.day : '');
        var out = '';
        for (var d = 1; d <= 31; d++) {
          out += '<option value="' + d + '"' + (cur === d ? ' selected' : '') + '>매월 ' + d + '일</option>';
        }
        out += '<option value="last"' + (cur === 'last' ? ' selected' : '') + '>매월 말일</option>';
        return out;
      })() + '</select></div>' +
      '<div class="field"><label for="itemMethodSelect">결제 수단</label>' +
      '<select id="itemMethodSelect" data-action="item-method-select">' +
      '<option value=""' + (pickMethod === '' ? ' selected' : '') + '>지정 안 함</option>' +
      methodOpts.map(function (x) {
        return '<option value="' + esc(x.value) + '"' + (x.value === pickMethod ? ' selected' : '') + '>' + esc(x.label) + '</option>';
      }).join('') +
      '<option value="' + TX_METHOD_CUSTOM + '"' + (pickMethod === TX_METHOD_CUSTOM ? ' selected' : '') + '>직접 입력...</option>' +
      '</select>' +
      '<input id="itemMethodCustom" class="tx-method-custom" type="text" data-action="item-method-custom" value="' + esc(customMethod) + '" placeholder="결제수단 직접 입력"' + (pickMethod === TX_METHOD_CUSTOM ? '' : ' hidden') + '>' +
      (methodOpts.length > 1 ? '' : '<div class="tx-hint tiny">통장·카드는 통장·카드 탭에서 추가하면 여기 목록에 나와요.</div>') +
      '</div>' +
      '<div class="field"><label for="itemExpected">예상지출</label><input id="itemExpected" type="text" inputmode="text" value="' + (it && it.expected ? C.won(it.expected) : '') + '" placeholder="0" title="120000+45000 처럼 +로 이어 적으면 합산됩니다"></div>' +
      '<div class="field"><label for="itemActual">실지출</label><input id="itemActual" type="text" inputmode="text" value="' + (it ? (it.actual ? C.won(it.actual) : '') : '') + '" placeholder="0" title="120000+45000 처럼 +로 이어 적으면 합산됩니다"></div>' +
      '<div class="field full"><label><input type="checkbox" id="itemSaving" ' + (it && it.kind === 'saving' ? 'checked' : '') + '> 저축 항목 (저축·도약계좌 KPI에 포함)</label></div>' +
      '</div>' +
      '<div class="card-sub" style="margin-top:8px">카테고리를 바꾸면 저장한 뒤 그 카테고리 카드로 바로 옮겨 갑니다.</div>';
    var footer = (it ? '<button type="button" class="btn danger" data-action="item-delete" data-iid="' + esc(it.id) + '">삭제</button>' : '') +
      '<button type="button" class="btn" data-action="close-modal">취소</button>' +
      '<button type="button" class="btn primary" data-action="item-save" data-iid="' + (it ? esc(it.id) : '') + '">저장</button>';
    openModal(modalShell((it ? '항목 수정' : '항목 추가'), body, footer));
  }

  /* ---------------------------------------------------------------- 캘린더 날짜 */
  function openDayModal(date) {
    var m = ensureMonth(date.slice(0, 7));
    var day = C.calendarMonth(m, { today: C.todayStr() }).filter(function (d) { return d.date === date; })[0];
    if (!day) return;
    var fixedItems = [];
    C.fixedTotals(m).groups.forEach(function (g) {
      g.items.forEach(function (it) {
        if (!it.actual) return;
        /* 고정지출 항목의 금액은 actual(실지출) — amount가 아니라서 예전엔 -0원으로 보였습니다 */
        if ((C.fixedDayOfMonth(it.day, m.ym) || 1) === day.day) fixedItems.push({ name: it.name, amount: it.actual, group: fixedCategoryName(it), category: it.category });
      });
    });
    var list = day.txs.map(function (t) {
      if (t.type === 'transfer') {
        return '<div class="acc-entry"><span class="badge-transfer">⇄ 이체</span>' +
          '<span>' + esc(transferLabel(t)) + (t.memo ? ' <span class="tiny muted">' + esc(t.memo) + '</span>' : '') + '</span>' +
          '<span class="num transfer">' + C.won(t.amount) + '</span>' +
          '<button type="button" class="gi-del" data-action="del-tx" data-id="' + esc(t.id) + '">×</button></div>';
      }
      return '<div class="acc-entry"><span class="muted tiny">' + esc(t.category) + '</span>' +
        '<span>' + esc(t.memo || '–') + ' <span class="tiny muted">' + esc(t.method || '') + '</span></span>' +
        '<span class="num ' + (t.type === 'income' ? 'pos' : 'neg') + '">' + (t.type === 'income' ? '+' : '-') + C.won(t.amount) + '</span>' +
        '<button type="button" class="gi-del" data-action="del-tx" data-id="' + esc(t.id) + '">×</button></div>';
    }).join('');
    var fixedList = fixedItems.map(function (it) {
      return '<div class="acc-entry"><span class="muted tiny">고정</span><span>' + esc(it.name) + ' <span class="tiny muted">' + esc(it.group) + '</span></span>' +
        '<span class="num neg">-' + C.won(it.amount) + '</span><span></span></div>';
    }).join('');
    var body = '<div class="card-sub">' + esc(date) + ' · 수입 ' + C.won(day.income) + '원 · 지출 ' + C.won(day.expense) + '원' +
      (day.transfer ? ' · 이체 ' + C.won(day.transfer) + '원' : '') +
      (day.noSpend ? ' · <b>무지출 Day</b>' : '') + '</div>' +
      '<div class="acc-entries" style="max-height:none">' + (list || fixedList ? (list + fixedList) : '<div class="empty-note">이 날 기록이 없습니다.</div>') + '</div>';
    openModal(modalShell(date.slice(5).replace('-', '월 ') + '일 내역', body,
      '<button type="button" class="btn" data-action="close-modal">닫기</button>' +
      '<button type="button" class="btn primary" data-action="add-tx" data-date="' + esc(date) + '">＋ 이 날 내역 추가</button>', 'narrow'));
  }

  /* acc 를 넘기면 그 계좌의 구분·이름·기초 잔액을 고치는 “계좌 수정” 모달이 됩니다.
     v1.7.0 — 카드는 여기서 결제일(청구일)과 연결 출금 통장도 고릅니다.
     opts.kind 를 주면 새로 추가할 때 그 구분(통장·카드)으로 열립니다. */
  function openAccountModal(acc, opts) {
    var editing = !!acc;
    var o = opts || {};
    var kind = acc ? C.normalizeAccountKind(acc.kind) : (o.kind === 'card' ? 'card' : 'bank');
    var curDay = editing ? C.billingDayFor(state.settings.cardBillingDays, acc.name) : 0;
    var curBank = editing && acc.kind === 'card' ? String(acc.linkedBankId || '') : '';
    var banks = accountList().filter(function (a) { return a.kind !== 'card'; });
    var dayOpts = '<option value=""' + (curDay ? '' : ' selected') + '>미설정 (결제일과 같은 날)</option>';
    for (var d = 1; d <= 31; d++) {
      dayOpts += '<option value="' + d + '"' + (curDay === d ? ' selected' : '') + '>매월 ' + d + '일</option>';
    }
    var bankOpts = '<option value=""' + (curBank ? '' : ' selected') + '>선택 안 함</option>' +
      banks.map(function (b) {
        return '<option value="' + esc(b.id) + '"' + (b.id === curBank ? ' selected' : '') + '>' + esc(b.name) + '</option>';
      }).join('');
    var bankOnlyCls = kind === 'card' ? ' hidden' : '';
    openModal(modalShell(editing ? '계좌 수정' : '계좌 추가',
      '<div class="field"><label>구분</label><div class="seg">' +
      '<button type="button" data-action="acc-kind" data-value="bank" aria-pressed="' + (kind === 'bank') + '">통장</button>' +
      '<button type="button" data-action="acc-kind" data-value="card" aria-pressed="' + (kind === 'card') + '">카드</button>' +
      '</div></div>' +
      '<div class="field" style="margin-top:10px"><label for="accName">이름</label>' +
      '<input id="accName" type="text" placeholder="예: 생활비 통장 · 국민카드" value="' + (editing ? esc(acc.name) : '') + '"></div>' +
      '<div class="field" style="margin-top:10px"><label for="accOpening">기초 잔액</label>' +
      '<input id="accOpening" type="text" inputmode="numeric" placeholder="0" value="' + (editing && acc.opening ? C.won(acc.opening) : '') + '"></div>' +
      '<div class="field acc-bank-field" id="accOpenDateField" style="margin-top:10px"' + bankOnlyCls + '>' +
      '<label for="accOpeningDate">기초잔액 기준일 (선택)</label>' +
      '<input id="accOpeningDate" type="date" value="' + (editing ? esc(acc.openingDate || '') : '') + '">' +
      '<div class="tx-hint tiny">이 날짜 이전 거래·이체는 잔액 계산에서 빠져요. 비워 두면 전부 반영해요.</div></div>' +
      '<div class="field acc-bank-field" id="accSavingsField" style="margin-top:10px"' + bankOnlyCls + '>' +
      '<label class="chk-line"><input type="checkbox" id="accIncludeInSavings"' + (editing && acc.includeInSavings ? ' checked' : '') + '> <span>저축 포함 (적립·저축 계좌)</span></label>' +
      '<div class="tx-hint tiny">적금·도약·청약 같은 저축 통장이면 체크해 주세요. 경조사·미용·여행·차량 적립 통장은 체크를 두지 마세요.</div></div>' +
      '<div class="field acc-bank-field" id="accLoanField" style="margin-top:10px"' + bankOnlyCls + '>' +
      '<label class="chk-line"><input type="checkbox" id="accIsLoan"' + (editing && acc.isLoan ? ' checked' : '') + '> <span>대출 계좌 (원금 상환은 이체, 이자는 ‘대출이자’ 지출로)</span></label></div>' +
      '<div class="field acc-card-field" id="accBillingField" style="margin-top:10px"' + (kind === 'card' ? '' : ' hidden') + '>' +
      '<label for="accBillingDay">결제일 (청구일)</label>' +
      '<select id="accBillingDay">' + dayOpts + '</select>' +
      '<div class="tx-hint tiny">할부 2회차부터 이 날짜로 담기고, 카드 탭에서 결제 예정일로 보여 줘요. ⚙ 설정 → 💳 카드별 청구일과 같은 값이에요.</div></div>' +
      '<div class="field acc-card-field" id="accBankField" style="margin-top:10px"' + (kind === 'card' ? '' : ' hidden') + '>' +
      '<label for="accLinkedBank">연결 출금 통장</label>' +
      '<select id="accLinkedBank">' + bankOpts + '</select>' +
      '<div class="tx-hint tiny">' + (banks.length
        ? '통장 탭에서 이 카드의 출금 예정과 출금 후 예상 잔액을 보여 줘요.'
        : '통장을 먼저 추가하면 연결할 수 있어요.') + '</div></div>' +
      '<div class="tx-hint" id="accKindHint" style="margin-top:10px"' + (kind === 'card' ? '' : ' hidden') + '>' +
      '카드는 이름을 카드 이름(예: 국민카드)과 같게 두면, 그 카드로 쓴 지출·고정지출을 모아 이번 달 사용액을 결제 예정으로 보여 줘요.' +
      '</div>',
      '<button type="button" class="btn" data-action="close-modal">취소</button>' +
      '<button type="button" class="btn primary" data-action="account-save"' +
      (editing ? ' data-edit-id="' + esc(acc.id) + '"' : '') + '>' + (editing ? '저장' : '추가') + '</button>', 'narrow'));
  }

  /* v1.9.0 — 계정 병합 모달: 중복 계좌(합칠 계좌)를 남길 계좌로 합칩니다. */
  function openMergeAccountModal() {
    var list = accountList();
    if (list.length < 2) { toast('합칠 계좌가 2개 이상 있어야 해요'); return; }
    var opts = '<option value="">선택</option>' + list.map(function (a) {
      return '<option value="' + esc(a.id) + '">[' + C.accountKindLabel(a.kind) + '] ' + esc(a.name) + '</option>';
    }).join('');
    var body = '<div class="tx-hint">중복된 계좌 두 개를 고르면 <b>합칠 계좌</b>의 기초 잔액·입출금 기록·이체·수입·환급 입금·결제수단·카드 연결·매핑이 모두 <b>남길 계좌</b>로 옮겨지고, 합친 계좌는 지워져요.<br>같은 구분(통장↔통장, 카드↔카드)끼리만 합칠 수 있어요.</div>' +
      '<div class="field" style="margin-top:12px"><label for="mergeFrom">합칠 계좌 (잔액·기록을 옮기고 지워질 계좌)</label>' +
      '<select id="mergeFrom">' + opts + '</select></div>' +
      '<div class="field" style="margin-top:10px"><label for="mergeTo">남길 계좌</label>' +
      '<select id="mergeTo">' + opts + '</select></div>';
    openModal(modalShell('🔀 계정 병합', body,
      '<button type="button" class="btn" data-action="close-modal">취소</button>' +
      '<button type="button" class="btn primary" data-action="merge-account-save">병합하기</button>', 'narrow'));
  }

  function saveMergeAccount() {
    var fromEl = document.getElementById('mergeFrom');
    var toEl = document.getElementById('mergeTo');
    var fromId = fromEl ? fromEl.value : '';
    var toId = toEl ? toEl.value : '';
    if (!fromId || !toId) { toast('합칠 계좌와 남길 계좌를 골라 주세요'); return; }
    if (fromId === toId) { toast('같은 계좌예요. 서로 다른 계좌를 골라 주세요'); return; }
    var from = accountById(fromId), to = accountById(toId);
    if (!from || !to) return;
    if (C.normalizeAccountKind(from.kind) !== C.normalizeAccountKind(to.kind)) {
      toast('통장은 통장끼리, 카드는 카드끼리만 합칠 수 있어요'); return;
    }
    if (!window.confirm('“' + from.name + '” 계좌를 “' + to.name + '”로 합칠까요?\n합친 계좌의 기록·잔액이 옮겨지고 “' + from.name + '”는 지워집니다.')) return;
    var res = C.mergeAccounts(state, fromId, toId);
    if (!res.ok) { toast('병합하지 못했어요'); return; }
    state = res.state;
    persist(); closeModal(); render();
    var mv = res.moved || {};
    toast('“' + from.name + '”을 “' + to.name + '”로 합쳤어요 — 입출금 ' + (mv.entries || 0) + '건 · 이체 ' + (mv.transfers || 0) + '건 · 예정 ' + (mv.plans || 0) + '건 옮김', 3600);
  }

  /* v1.9.0 — 은행 잔액 입력: 앱 잔액과의 차이, 원인 후보 */
  function openBankCheckModal(accId, result) {
    var acc = accountById(accId);
    if (!acc) return;
    var body = '<div class="field"><label for="bankActualBalance">은행 실제 잔액 (원) — ' + esc(C.todayStr()) + ' 기준</label>' +
      '<input id="bankActualBalance" type="text" inputmode="numeric" placeholder="0" value="' +
      (acc.bankCheckedBalance != null ? C.won(acc.bankCheckedBalance) : '') + '"></div>';
    if (result) {
      var d = result.diff;
      body += '<div class="ck-result">' +
        '<div class="ck-row"><span>앱 잔액</span><b>' + C.won(result.appBalance) + '원</b></div>' +
        '<div class="ck-row"><span>은행 실제 잔액</span><b>' + C.won(result.actualBalance) + '원</b></div>' +
        '<div class="ck-row total ' + (d === 0 ? '' : (d > 0 ? 'pos' : 'neg')) + '"><span>차이 (은행 − 앱)</span><b>' + (d > 0 ? '+' : '') + C.won(d) + '원</b></div>' +
        '<div class="ck-sub">구성: 기초 ' + C.won(result.opening) + ' · 입출금 ' + (result.entries >= 0 ? '+' : '') + C.won(result.entries) +
        ' · 이체 ' + (result.transfers >= 0 ? '+' : '') + C.won(result.transfers) + ' · 수입 +' + C.won(result.income) +
        ' · 환급 +' + C.won(result.refunds) + ' · 지출 -' + C.won(result.expenses) + ' · 선결제 -' + C.won(result.prepayments) + '</div>' +
        (result.openingDate ? '<div class="ck-sub">기초잔액 기준일: ' + esc(result.openingDate) + ' (그 이전 내역은 계산에서 빠짐)</div>' : '') +
        '<div class="ck-causes-title">원인 후보</div>' +
        '<ul class="ck-causes">' + result.causes.map(function (c) { return '<li>' + esc(c.text) + '</li>'; }).join('') + '</ul>' +
        '</div>';
    } else {
      body += '<div class="tx-hint" style="margin-top:10px">은행 앱에 보이는 실제 잔액을 넣고 [확인]을 누르면 앱 잔액과의 차이와 원인 후보를 보여 줘요.</div>';
    }
    openModal(modalShell('🏦 ' + acc.name + ' 은행 잔액 확인', body,
      '<button type="button" class="btn" data-action="close-modal">닫기</button>' +
      (result ? '' : '<button type="button" class="btn primary" data-action="bank-balance-save" data-id="' + esc(accId) + '">확인</button>'), 'narrow'));
  }

  function saveBankBalanceCheck(accId) {
    var acc = accountById(accId);
    if (!acc) return;
    var el = document.getElementById('bankActualBalance');
    var actual = C.num(el ? el.value : '');
    acc.bankCheckedBalance = actual;
    acc.bankCheckedAt = C.todayStr();
    persist();
    var result = C.accountCheck(acc, {
      months: state.months, accounts: state.accounts, actualBalance: actual,
      cardUsage: acc.kind === 'card' ? accUsage(acc, ui.ym) : undefined
    });
    render();
    openBankCheckModal(accId, result);
    toast('은행 잔액을 확인했어요 — 차이 ' + (result.diff > 0 ? '+' : '') + C.won(result.diff) + '원', 3200);
  }

  /* v1.9.0 — 반복 이체 ‘저축 포함’ 토글·나누기 */
  function toggleRuleSavings(ruleId) {
    var rule = ruleById(ruleId);
    if (!rule) return;
    rule.includeInSavings = !rule.includeInSavings;
    Object.keys(state.months).forEach(function (k) {
      ((state.months[k] && state.months[k].transferPlans) || []).forEach(function (p) {
        if (p && p.ruleId === ruleId && p.status === 'pending') p.includeInSavings = rule.includeInSavings;
      });
    });
    persist(); render();
    toast('“' + (rule.memo || '반복 이체') + '” ' + (rule.includeInSavings ? '저축 포함으로 표시했어요' : '저축 포함을 꺼 두었어요'));
  }

  function openRuleSplitModal(ruleId) {
    var rule = ruleById(ruleId);
    if (!rule) return;
    var banks = accountList().filter(function (a) { return a.kind !== 'card'; });
    function bankOpts(sel) {
      return banks.map(function (a) {
        return '<option value="' + esc(a.id) + '"' + (a.id === sel ? ' selected' : '') + '>' + esc(a.name) + '</option>';
      }).join('');
    }
    var rows = [0, 1].map(function (i) {
      return '<div class="split-row" data-split-row>' +
        '<div class="field"><label>이름</label><input id="splitMemo' + i + '" type="text" placeholder="예: ' + (i === 0 ? '청년도약계좌' : '학자금 상환') + '"></div>' +
        '<div class="field"><label>금액</label><input id="splitAmt' + i + '" type="text" inputmode="numeric" placeholder="' + (i === 0 ? '500,000' : '30,000') + '" value="' + (i === 0 ? esc(C.won(rule.amount)) : '') + '"></div>' +
        '<div class="field"><label>받는 통장</label><select id="splitTo' + i + '">' + bankOpts(rule.to) + '</select></div>' +
        '</div>';
    }).join('');
    var body = '<div class="tx-hint">합쳐진 반복 이체를 여러 개로 나눠요. (예: 청년도약 월 50만원 / 학자금 상환 3만원)<br>' +
      '기존 규칙 “' + esc(rule.memo || '반복 이체') + '” ' + C.won(rule.amount) + '원은 이번 달부터 해제되고, 아래 규칙들로 나뉘어 예정 이체가 다시 생겨요. 이미 완료한 이체는 그대로 남아요.</div>' +
      '<div style="margin-top:10px">' + rows + '</div>';
    openModal(modalShell('✂ 반복 이체 나누기', body,
      '<button type="button" class="btn" data-action="close-modal">취소</button>' +
      '<button type="button" class="btn primary" data-action="rule-split-save" data-id="' + esc(ruleId) + '">나누기 저장</button>', 'narrow'));
  }

  function saveRuleSplit(ruleId) {
    var parts = [0, 1].map(function (i) {
      var amtEl = document.getElementById('splitAmt' + i);
      var memoEl = document.getElementById('splitMemo' + i);
      var toEl = document.getElementById('splitTo' + i);
      return {
        amount: C.num(amtEl ? amtEl.value : ''),
        memo: memoEl ? memoEl.value.trim() : '',
        to: toEl ? toEl.value : ''
      };
    }).filter(function (p) { return p.amount > 0; });
    if (parts.length < 2) { toast('나눌 금액을 두 개 이상 입력해 주세요'); return; }
    var res = C.splitRecurringTransfer(state, ruleId, parts, ui.ym);
    if (!res.ok) { toast('나누지 못했어요 — 두 개 이상의 금액을 확인해 주세요'); return; }
    persist(); closeModal(); render();
    toast('반복 이체를 ' + res.rules.length + '개로 나눴어요 — 이번 달부터 각각 예정 이체로 생겨요', 3400);
  }

  /* 카드 탭의 ＋ 선결제 — 통장에서 카드로 미리 넣는 돈.
     일반 이체와 달리 카드가 보내는 곳/받는 곳 목록에 나오지 않고, 카드에 기록을 붙여 둡니다.
     그 통장 잔액에서 -되고, 그 달(날짜의 달) 카드 최종 출금 예정액에서도 -됩니다. */
  function openPrepayModal(cardId) {
    var acc = accountById(cardId);
    if (!acc || acc.kind !== 'card') return;
    var banks = accountList().filter(function (a) { return a.kind !== 'card'; });
    var list = (acc.prepayments || []).filter(function (p) { return String(p.date || '').slice(0, 7) === ui.ym; });
    var rows = list.length ? list.map(function (p) {
      return '<div class="adj-row"><span>' + esc(p.date.slice(5).replace('-', '.')) + ' · ' + esc(accountName(p.bankId) || '통장') +
        (p.memo ? ' <span class="tiny muted">' + esc(p.memo) + '</span>' : '') + '</span>' +
        '<span class="num pos">' + C.won(p.amount) + '원</span>' +
        '<button type="button" class="gi-del" data-action="card-prepay-del" data-cid="' + esc(acc.id) +
        '" data-pid="' + esc(p.id) + '" aria-label="선결제 취소">×</button></div>';
    }).join('') : '<div class="empty-note tiny">이 달에 넣은 선결제가 없어요.</div>';
    var bankSel = banks.length
      ? '<select id="prepayBank">' + banks.map(function (b) {
        return '<option value="' + esc(b.id) + '">' + esc(b.name) + ' (잔액 ' + C.won(accBalance(b, ui.ym)) + '원)</option>';
      }).join('') + '</select>'
      : '<div class="tx-hint warn">출금할 통장이 없어요. 통장 탭에서 통장을 먼저 추가해 주세요.</div>';
    openModal(modalShell(acc.name + ' 선결제',
      '<div class="tx-hint">통장에서 카드로 미리 넣으면 그 통장 잔액과 이 카드의 <b>최종 출금 예정액</b>에서 함께 빠져요. (날짜의 달 청구서에 반영)</div>' +
      '<div class="adj-list" style="margin-top:10px">' + rows + '</div>' +
      '<div class="field" style="margin-top:10px"><label for="prepayDate">날짜</label>' +
      '<input id="prepayDate" type="date" value="' + esc(ui.ym === C.todayStr().slice(0, 7) ? C.todayStr() : ui.ym + '-01') + '"></div>' +
      '<div class="field" style="margin-top:10px"><label for="prepayBank">출금할 통장</label>' + bankSel + '</div>' +
      '<div class="field" style="margin-top:10px"><label for="prepayAmount">금액</label>' +
      '<input id="prepayAmount" type="text" inputmode="numeric" placeholder="0"></div>' +
      '<div class="field" style="margin-top:10px"><label for="prepayMemo">내용 (선택)</label>' +
      '<input id="prepayMemo" type="text" placeholder="예: 카드값 미리 넣기"></div>',
      '<button type="button" class="btn" data-action="close-modal">닫기</button>' +
      '<button type="button" class="btn primary" data-action="card-prepay-save" data-id="' + esc(acc.id) + '"' +
      (banks.length ? '' : ' disabled') + '>선결제 저장</button>', 'narrow'));
  }

  function savePrepayment(cardId) {
    var acc = accountById(cardId);
    if (!acc) return;
    var dateEl = document.getElementById('prepayDate');
    var bankEl = document.getElementById('prepayBank');
    var amountEl = document.getElementById('prepayAmount');
    var memoEl = document.getElementById('prepayMemo');
    var date = dateEl ? dateEl.value : '';
    var bankId = bankEl ? bankEl.value : '';
    var amount = C.num(amountEl ? amountEl.value : '');
    if (!date) { toast('날짜를 골라 주세요'); return; }
    if (!bankId) { toast('출금할 통장을 골라 주세요'); return; }
    if (!(amount > 0)) { toast('금액을 넣어 주세요'); return; }
    if (!Array.isArray(acc.prepayments)) acc.prepayments = [];
    acc.prepayments.push({
      id: C.uid('prep'), date: date, bankId: bankId, amount: Math.abs(amount),
      memo: String(memoEl ? memoEl.value.trim() : '')
    });
    persist(); closeModal(); render();
    toast(accountName(bankId) + ' → ' + acc.name + ' 선결제 ' + C.won(amount) + '원을 넣었습니다');
  }

  /* 카드 탭의 ＋ 청구할인·보정 — 그 달 최종 출금 예정액에서 뺄 금액을 메모와 함께 적어 둡니다. */
  function openAdjustModal(cardId) {
    var acc = accountById(cardId);
    if (!acc || acc.kind !== 'card') return;
    var list = (acc.adjustments || []).filter(function (a) { return a.ym === ui.ym; });
    var rows = list.length ? list.map(function (a) {
      return '<div class="adj-row"><span>' + esc(a.memo || '청구할인·보정') + '</span>' +
        '<span class="num neg">' + C.won(a.amount) + '원</span>' +
        '<button type="button" class="gi-del" data-action="card-adj-del" data-id="' + esc(acc.id) +
        '" data-aid="' + esc(a.id) + '" aria-label="청구할인 삭제">×</button></div>';
    }).join('') : '<div class="empty-note tiny">이 달에 넣은 청구할인·보정이 없어요.</div>';
    openModal(modalShell(acc.name + ' 청구할인·보정',
      '<div class="tx-hint">통신비 청구할인처럼 실제 청구서에서 빠지는 금액을 적어 두면 ' + esc(C.parseYM(ui.ym).month) + '월 최종 출금 예정액에서 빠져요.</div>' +
      '<div class="adj-list" style="margin-top:10px">' + rows + '</div>' +
      '<div class="field" style="margin-top:10px"><label for="adjAmount">차감 금액</label>' +
      '<input id="adjAmount" type="text" inputmode="numeric" placeholder="예: 5,000"></div>' +
      '<div class="field" style="margin-top:10px"><label for="adjMemo">메모 (선택)</label>' +
      '<input id="adjMemo" type="text" placeholder="예: 통신비 청구할인"></div>',
      '<button type="button" class="btn" data-action="close-modal">닫기</button>' +
      '<button type="button" class="btn primary" data-action="card-adj-add" data-id="' + esc(acc.id) + '">추가</button>', 'narrow'));
  }

  function addAdjustment(cardId) {
    var acc = accountById(cardId);
    if (!acc) return;
    var amount = Math.abs(C.num(document.getElementById('adjAmount').value));
    var memo = document.getElementById('adjMemo').value.trim();
    if (!(amount > 0)) { toast('차감 금액을 넣어 주세요'); return; }
    if (!Array.isArray(acc.adjustments)) acc.adjustments = [];
    acc.adjustments.push({ id: C.uid('adj'), ym: ui.ym, amount: -amount, memo: memo });
    persist(); render(); openAdjustModal(cardId);
    toast('청구할인 ' + C.won(amount) + '원을 넣었습니다');
  }

  function removeAdjustment(cardId, adjId) {
    var acc = accountById(cardId);
    if (!acc || !Array.isArray(acc.adjustments)) return;
    acc.adjustments = acc.adjustments.filter(function (a) { return a.id !== adjId; });
    persist(); render();
    var modalOpen = !!document.querySelector('#modalRoot .modal');
    if (modalOpen) openAdjustModal(cardId);
  }

  function removePrepayment(cardId, prepId) {
    var acc = accountById(cardId);
    if (!acc || !Array.isArray(acc.prepayments)) return;
    acc.prepayments = acc.prepayments.filter(function (p) { return p.id !== prepId; });
    persist(); render();
    var modalOpen = !!document.querySelector('#modalRoot .modal');
    if (modalOpen) openPrepayModal(cardId);
    toast('선결제를 취소했습니다');
  }

  /* ================================================================ 드래그로 순서 바꾸기 (v1.7.2) */
  /* 카테고리 칩과 통장·카드 카드를 끌어서 순서를 바꿉니다.
     - PC(마우스): HTML5 dragstart · dragover · drop · dragend
     - 모바일·태블릿(손가락): touchstart(꾹 누르기) · touchmove · touchend
     끌고 있는 항목은 #E6F7F0 바탕 · #0F9D74 테두리로 들어 올려 보이고,
     놓일 자리에는 점선 자리(drag-ghost)가 따라가 눈에 보입니다. */
  var dragState = null;
  var DRAG_HOLD_MS = 180;    /* 손가락으로 꾹 누르는 시간 */
  var DRAG_TOL = 8;          /* 이만큼 움직이면 그냥 스크롤로 봅니다 */

  function dragItemOf(target) {
    if (!target || !target.closest) return null;
    return target.closest('[data-drag-item]');
  }

  function dragGhostFor(item) {
    var r = item.getBoundingClientRect();
    var ghost = document.createElement('div');
    ghost.className = 'drag-ghost' + (item.getAttribute('data-drag-item') === 'account' ? ' acc' : '');
    ghost.setAttribute('aria-hidden', 'true');
    ghost.style.width = Math.max(24, Math.round(r.width)) + 'px';
    ghost.style.height = Math.max(18, Math.round(r.height)) + 'px';
    return ghost;
  }

  /* 손가락·마우스가 있는 자리에 맞춰 놓일 자리(점선)를 옮깁니다. */
  function dragPlace(d) {
    var items = Array.prototype.slice.call(d.host.querySelectorAll('[data-drag-item]')).filter(function (el) {
      return el !== d.item;
    });
    var idx = items.length;
    for (var i = 0; i < items.length; i++) {
      var r = items[i].getBoundingClientRect();
      if (d.vertical) {
        if (d.point.y < r.top + r.height / 2) { idx = i; break; }
      } else {
        if (d.point.y < r.top) { idx = i; break; }
        if (d.point.y <= r.bottom && d.point.x < r.left + r.width / 2) { idx = i; break; }
      }
    }
    d.index = idx;
    var before = items[idx] || null;
    if (before) d.host.insertBefore(d.ghost, before);
    else d.host.appendChild(d.ghost);
  }

  function dragBegin(d) {
    d.active = true;
    d.vertical = d.mode === 'account';
    d.ghost = dragGhostFor(d.item);
    d.item.classList.add('dragging');
    d.host.insertBefore(d.ghost, d.item.nextSibling);
    d.index = null;
    dragPlace(d);
    document.body.classList.add('is-dragging');
  }

  function dragCleanupDom(d) {
    if (d.timer) { clearTimeout(d.timer); d.timer = null; }
    if (d.ghost && d.ghost.parentNode) d.ghost.parentNode.removeChild(d.ghost);
    if (d.item) d.item.classList.remove('dragging');
    document.body.classList.remove('is-dragging');
  }

  /* 놓은 자리로 실제 순서를 바꾸고 저장합니다. */
  function dragCommit(d) {
    if (d.index == null) return;
    if (d.mode === 'cat') {
      var kind = d.item.getAttribute('data-drag-kind') === 'income' ? 'income' : 'expense';
      var name = d.item.getAttribute('data-drag-key') || '';
      var income = kind === 'income';
      var res = C.moveCategoryTo(income ? incomeCategories() : expenseCategories(), name, d.index, kind);
      if (!res.ok) return;
      if (income) state.settings.incomeCategories = res.categories;
      else state.settings.expenseCategories = res.categories;
      persist();
      paintCategorySection(kind, false);
      render();
    } else {
      var id = d.item.getAttribute('data-drag-id') || '';
      var moved = C.moveAccountTo(state.accounts, id, d.index);
      if (!moved.ok || !moved.moved) return;
      state.accounts = moved.accounts;
      persist();
      render();
      toast('순서를 바꿨어요', 1400);
    }
  }

  function dragFinish(commit) {
    var d = dragState;
    dragState = null;
    if (!d) return;
    var active = !!d.active;
    var index = d.index;
    dragCleanupDom(d);
    if (!commit || !active) return;
    d.index = index;
    dragCommit(d);
  }

  /* ---- PC: HTML5 드래그 */
  function onDragStart(e) {
    /* 손가락 드래그(touch) 중에는 안드로이드가 스스로 시작하는 끌기를 막습니다. */
    if (dragState && !dragState.mouse) {
      if (e.preventDefault) e.preventDefault();
      return;
    }
    if (dragState) return;
    var item = dragItemOf(e.target);
    if (!item) return;
    /* 통장·카드는 왼쪽 손잡이를 잡았을 때만 끕니다(카드 안 입력칸·버튼 보호) */
    if (item.getAttribute('data-drag-item') === 'account' && !(e.target.closest && e.target.closest('.acc-grip'))) {
      e.preventDefault();
      return;
    }
    var host = item.closest('[data-drag-container]');
    if (!host) return;
    var d = {
      item: item, host: host, mode: item.getAttribute('data-drag-item'), mouse: true,
      point: { x: e.clientX || 0, y: e.clientY || 0 }, active: false, index: null, ghost: null, timer: null
    };
    dragState = d;
    try {
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', item.getAttribute('data-drag-key') || item.getAttribute('data-drag-id') || '');
      if (e.dataTransfer.setDragImage) e.dataTransfer.setDragImage(item, 24, 18);
    } catch (err) { /* DataTransfer 없는 환경 */ }
    dragBegin(d);
  }

  function onDragOver(e) {
    var d = dragState;
    if (!d || !d.mouse) return;
    if (!d.host.contains(e.target)) return;
    e.preventDefault();
    try { e.dataTransfer.dropEffect = 'move'; } catch (err) { /* noop */ }
    d.point = { x: e.clientX || 0, y: e.clientY || 0 };
    dragPlace(d);
  }

  function onDrop(e) {
    var d = dragState;
    if (!d || !d.mouse) return;
    if (!d.host.contains(e.target)) return;
    e.preventDefault();
    dragFinish(true);
  }

  function onDragEnd() {
    if (dragState && dragState.mouse) dragFinish(false);
  }

  /* ---- 모바일·태블릿: 손가락 드래그 (꾹 누른 뒤 이동) */
  function onDragTouchStart(e) {
    if (dragState) return;
    if (!e.touches || e.touches.length !== 1) return;
    var item = dragItemOf(e.target);
    if (!item) return;
    if (item.getAttribute('data-drag-item') === 'account' && !(e.target.closest && e.target.closest('.acc-grip'))) return;
    /* 칩의 ‘수정·×’ 버튼을 누를 때는 드래그를 시작하지 않습니다 */
    if (item.getAttribute('data-drag-item') !== 'account' && e.target.closest && e.target.closest('button')) return;
    var host = item.closest('[data-drag-container]');
    if (!host) return;
    var t = e.touches[0];
    var d = {
      item: item, host: host, mode: item.getAttribute('data-drag-item'), mouse: false,
      point: { x: t.clientX, y: t.clientY }, start: { x: t.clientX, y: t.clientY },
      active: false, index: null, ghost: null, timer: null
    };
    d.timer = setTimeout(function () {
      if (dragState !== d || d.active) return;
      dragBegin(d);
      if (navigator.vibrate) { try { navigator.vibrate(12); } catch (err) { /* noop */ } }
    }, DRAG_HOLD_MS);
    dragState = d;
  }

  function onDragTouchMove(e) {
    var d = dragState;
    if (!d || d.mouse) return;
    if (!d.active) {
      var t0 = e.touches && e.touches[0];
      if (t0 && (Math.abs(t0.clientX - d.start.x) > DRAG_TOL || Math.abs(t0.clientY - d.start.y) > DRAG_TOL)) {
        dragCleanupDom(d);
        dragState = null;      /* 꾹 누르기 전에 움직였으면 그냥 스크롤 */
      }
      return;
    }
    if (e.cancelable) e.preventDefault();   /* 드래그 중에는 화면이 따라 스크롤되지 않게 */
    var t = e.touches && e.touches[0];
    if (!t) return;
    d.point = { x: t.clientX, y: t.clientY };
    dragPlace(d);
  }

  function onDragTouchEnd(e) {
    var d = dragState;
    if (!d || d.mouse) return;
    if (d.active && e.cancelable) e.preventDefault();
    dragFinish(!!d.active);
  }

  function onDragTouchCancel() {
    var d = dragState;
    if (!d || d.mouse) return;
    dragFinish(false);
  }

  /* ================================================================ 이벤트 */
  function bindGlobal() {
    document.addEventListener('click', onClick);
    document.addEventListener('change', onChange);
    document.addEventListener('input', onInput);
    /* v1.7.2 드래그로 순서 바꾸기 */
    document.addEventListener('dragstart', onDragStart);
    document.addEventListener('dragover', onDragOver);
    document.addEventListener('drop', onDrop);
    document.addEventListener('dragend', onDragEnd);
    document.addEventListener('touchstart', onDragTouchStart, { passive: true });
    document.addEventListener('touchmove', onDragTouchMove, { passive: false });
    document.addEventListener('touchend', onDragTouchEnd);
    document.addEventListener('touchcancel', onDragTouchCancel);
    document.addEventListener('keydown', function (e) {
      if (lockView.mode) { handleLockKey(e); return; }
      if (e.key === 'Escape' && document.getElementById('modalRoot').innerHTML) closeModal();
      /* 고정지출 금액 칸에서 Enter 를 누르면 바로 합산·저장합니다(포커스를 옮기지 않아도 됨) */
      if (e.key === 'Enter' && e.target && e.target.getAttribute) {
        var fa = e.target.getAttribute('data-action');
        if (fa === 'fixed-expected' || fa === 'fixed-actual') {
          e.preventDefault();
          commitFixedAmount(e.target);
          e.target.blur();
        }
        /* 항목 추가·수정 모달의 금액 칸에서 Enter → 바로 저장 */
        if (e.target.id === 'itemExpected' || e.target.id === 'itemActual') {
          e.preventDefault();
          var saveBtn = document.querySelector('#modalRoot [data-action="item-save"]');
          if (saveBtn) saveBtn.click();
        }
      }
      if (e.key === 'Enter' && e.target && e.target.id === 'newBillingName') {
        e.preventDefault();
        var addBtn = document.querySelector('[data-action="add-billing-card"]');
        if (addBtn) addBtn.click();
      }
      /* 설정 → 카테고리 관리: Enter 로 바로 추가 */
      if (e.key === 'Enter' && e.target && e.target.id === 'newExpenseCat') {
        e.preventDefault();
        addCategoryFromSettings('expense');
      }
      if (e.key === 'Enter' && e.target && e.target.id === 'newIncomeCat') {
        e.preventDefault();
        addCategoryFromSettings('income');
      }
      /* 카테고리 이름 수정 모달: Enter 로 바로 저장 */
      if (e.key === 'Enter' && e.target && e.target.id === 'catRenameInput') {
        e.preventDefault();
        var renameBtn = document.querySelector('#modalRoot [data-action="cat-rename-save"]');
        if (renameBtn) renameBtn.click();
      }
      if (e.key === 'Enter' && ui.mode === 'quick') {
        var t = e.target;
        if (t && (t.id === 'quickAmount' || t.id === 'quickMemo')) {
          e.preventDefault();
          quickSave();
        }
      }
    });
    window.addEventListener('popstate', function () {
      ui.mode = quickRequested() ? 'quick' : 'normal';
      render();
    });
    /* 다른 기기 기록을 받은 뒤 입력 칸에서 손을 떼면 미뤄 둔 화면 갱신을 이어서 합니다 */
    document.addEventListener('focusout', function () {
      if (!renderSyncPending) return;
      setTimeout(function () {
        var ae = document.activeElement;
        if (ae && ae.closest && ae.closest('#view')) return;
        if (renderSyncPending) { renderSyncPending = false; render(); }
      }, 0);
    });
    window.addEventListener('beforeinstallprompt', function (e) {
      e.preventDefault();
      deferredPrompt = e;
    });
  }

  function findGroup(gid) {
    var m = ensureMonth(ui.ym);
    return { m: m, g: m.fixedGroups.filter(function (x) { return x.id === gid; })[0] };
  }

  function refreshFixedNumbers() {
    var m = state.months[ui.ym];
    var ft = C.fixedTotals(m);
    var cells = document.getElementById('fixedSummaryCells');
    if (cells) {
      var summaryCard = cells.parentElement;
      var holder = document.createElement('div');
      holder.innerHTML = fixedSummaryHTML(ft);
      summaryCard.innerHTML = holder.firstChild.innerHTML;
    }
    ft.groups.forEach(function (g) {
      var gh = document.getElementById('gh-' + g.id);
      var gf = document.getElementById('gf-' + g.id);
      var over = g.expected > 0 && g.actual > g.expected;
      if (gh) {
        gh.innerHTML = (!g.expected && !g.actual)
          ? '<span class="muted tiny">입력 전</span>'
          : (over
            ? '<span class="over">▲ ' + C.won(g.actual - g.expected) + ' 초과</span>'
            : (g.expected === g.actual
              ? '<span class="muted tiny">예상과 동일</span>'
              : '<span>▼ ' + C.won(g.expected - g.actual) + ' 남음</span>'));
      }
      if (gf) {
        gf.innerHTML = '<span>소계 ' + g.items.length + '개</span><span>예상 ' + C.won(g.expected) +
          ' · 실지출 ' + C.won(g.actual) +
          ' <b class="' + (over ? 'neg' : 'muted') + '">' + (over ? '▲' : '') + ' ' + C.won(g.actual - g.expected) + '</b></span>';
      }
    });
    /* 결제 수단별 보기: 카드별 합계·차이 배지와 상단 요약 문구도 바로 반영합니다 */
    var noteEl = document.getElementById('fixedViewNote');
    if (noteEl && ui.fixedView === 'method') {
      var buckets = fixedMethodBuckets(ft.groups);
      noteEl.textContent = '결제 수단 ' + buckets.length + '개 · 항목 ' + ft.itemCount + '개 · 예상 합계 ' + C.won(ft.expected) + '원';
      buckets.forEach(function (b, i) {
        var t = fixedMethodTotals(b);
        var mh = document.getElementById('mh-' + i);
        var mm = document.getElementById('mm-' + i);
        if (mh) mh.innerHTML = fixedDiffBadge(t.expected, t.actual);
        if (mm) mm.textContent = fixedMethodMeta(t);
      });
    }
    /* 카테고리별 보기: 항목 금액을 고치면 그 카테고리 카드의 합계·배지도 바로 반영합니다 */
    if (noteEl && ui.fixedView !== 'method') {
      var cats = fixedCategoryBuckets(ft.groups);
      noteEl.textContent = '카테고리 ' + cats.length + '개 · 항목 ' + ft.itemCount + '개 · 초과 ' + ft.overCount + '개';
      cats.forEach(function (b, i) {
        var ct = fixedCategoryTotals(b);
        var ch = document.getElementById('ch-' + i);
        var cf = document.getElementById('cf-' + i);
        if (ch) ch.innerHTML = categorySumText(ct);
        if (cf) cf.innerHTML = '<span>소계 ' + ct.count + '개</span><span>' + fixedDiffBadge(ct.expected, ct.actual) + '</span>';
      });
    }
  }

  /* 영수증 사진 선택: 카메라·앨범 input 은 본문 밖(#filePickRoot)에 한 벌씩만 있어
     화면이 다시 그려져도 사라지지 않습니다(안드로이드에서 카메라 앱을 다녀온 뒤 사진이 사라지던 원인).
     선택 창을 열기 전에 ‘선택 중’을 기억해 두었다가, 사진이 오면 영수증 모달 → AI 인식으로 이어집니다. */
  function startReceiptPick(kind) {
    if (!ui.receipt) ui.receipt = emptyReceipt();
    markPickPending(kind);
    var input = document.getElementById(kind === 'camera' ? 'receiptCamera' : 'receiptFile');
    if (!input) { clearPickPending(); return; }
    try { input.value = ''; } catch (e) { /* noop */ }
    input.click();
  }

  function onClick(e) {
    var el = e.target.closest('[data-action]');
    if (!el) return;
    var action = el.getAttribute('data-action');

    /* 이름 수정 모달에서 ✕·바깥을 누르면 설정 → 카테고리 관리로 돌아갑니다. */
    if (catRenameReturn && (action === 'close-modal' || action === 'backdrop')) {
      if (action === 'backdrop' && e.target !== el) return;
      closeCategoryRename();
      return;
    }

    switch (action) {
      case 'tab': go(el.getAttribute('data-tab')); break;
      case 'refresh-app': {
        /* v1.9.0 — 상단 🔄 새로고침: PWA에서도 최신 데이터·버전을 바로 다시 불러옵니다. */
        toast('최신 버전으로 새로고침할게요', 1200);
        setTimeout(function () { try { location.reload(); } catch (e) { /* noop */ } }, 60);
        break;
      }
      case 'theme': {
        state.theme = el.getAttribute('data-value'); persist(); render();
        if (document.getElementById('modalRoot').innerHTML && el.closest('.modal')) {
          Array.prototype.forEach.call(el.parentElement.children, function (b) { b.setAttribute('aria-pressed', String(b === el)); });
        }
        break;
      }
      case 'month-prev': ui.ym = C.addMonths(ui.ym, -1); render(); break;
      case 'month-next': ui.ym = C.addMonths(ui.ym, 1); render(); break;
      case 'month-today': ui.ym = C.todayStr().slice(0, 7); ui.year = Number(ui.ym.slice(0, 4)); render(); break;
      case 'year-prev': ui.year -= 1; render(); break;
      case 'year-next': ui.year += 1; render(); break;
      case 'goto-fixed': go('fixed'); break;
      case 'toggle-fixed': ui.filter.hideFixed = !ui.filter.hideFixed; render(); break;
      /* 고정지출 보기 방식 — 카테고리별 / 결제 수단별 */
      case 'fixed-view': {
        var fv = el.getAttribute('data-value') === 'method' ? 'method' : 'group';
        if (ui.fixedView === fv) break;
        ui.fixedView = fv;
        render();
        break;
      }
      /* 고정지출 그룹 안 항목 정렬 — 가나다순 / 지출일순 / 입력순 (화면 정렬만) */
      case 'fixed-sort': {
        var fs = C.fixedSortMode(el.getAttribute('data-value'));
        if (ui.fixedSort === fs) break;
        ui.fixedSort = fs;
        render();
        break;
      }

      case 'open-settings': openSettings(); break;
      case 'toggle-living-card': {
        /* v1.9.1 — 생활비 일일 예산 카드 접기/펼치기 (기본은 접힘, 이 화면에서는 상태 유지)
           화면을 다시 그리고 나면 버튼도 새로 생기므로, 키보드로 눌렀을 때 포커스가 사라지지 않게 다시 잡아 줍니다. */
        var wasFocused = document.activeElement === el;
        ui.livingCollapsed = !ui.livingCollapsed;
        render();
        if (wasFocused) {
          var t = document.querySelector('.living-head-toggle');
          if (t) { try { t.focus({ preventScroll: true }); } catch (e2) { t.focus(); } }
        }
        break;
      }
      case 'close-modal': closeModal(); break;
      case 'living-mode': {
        var mode = el.getAttribute('data-mode') === 'budget' ? 'budget' : 'balance';
        state.settings.livingBudget = C.normalizeLivingBudget(Object.assign({}, state.settings.livingBudget || {}, { mode: mode }));
        persist(); render();
        break;
      }
      case 'open-living-budget': openLivingBudgetModal(); break;
      case 'save-living-budget': {
        var cats = [];
        document.querySelectorAll('input[name="lbCat"]:checked').forEach(function (cb) { cats.push(cb.value); });
        var cardBanks = {};
        document.querySelectorAll('#modalRoot select[data-brand]').forEach(function (sel) {
          var brand = sel.getAttribute('data-brand');
          if (brand && sel.value) cardBanks[brand] = sel.value;
        });
        state.settings.livingBudget = C.normalizeLivingBudget({
          mode: (document.getElementById('lbMode') || {}).value,
          bankAccountId: (document.getElementById('lbBank') || {}).value,
          monthlyBudget: Number((document.getElementById('lbMonthlyBudget') || {}).value || 0),
          weekendMultiplier: Number((document.getElementById('lbMult') || {}).value || 1.5),
          useHolidays: !!(document.getElementById('lbHolidays') || {}).checked,
          categories: cats,
          cardAutoTransfer: !!(document.getElementById('lbCardAuto') || {}).checked,
          cardBanks: cardBanks,
          v2: true
        });
        persist(); closeModal(); render();
        toast('생활비 예산 설정을 저장했어요');
        break;
      }
      case 'cal-toggle-expand': ui.calExpanded = !ui.calExpanded; render(); break;

      /* 카드별 청구일 — 카드 추가·삭제 */
      case 'add-billing-card': {
        var nameEl = document.getElementById('newBillingName');
        var dayEl = document.getElementById('newBillingDay');
        var added = C.addCardBillingDay(state.settings.cardBillingDays,
          nameEl ? nameEl.value : '', dayEl ? dayEl.value : '');
        if (!added.ok) {
          toast(added.reason === 'empty' ? '카드 이름을 입력해 주세요'
            : added.reason === 'long' ? '카드 이름은 ' + C.CARD_NAME_MAX + '자까지 넣을 수 있어요'
            : added.reason === 'dup' ? '이미 목록에 있는 카드예요 — 아래 목록에서 청구일을 바꿔 주세요'
            : '청구일(1~31일)을 고른 뒤 추가해 주세요');
          if (nameEl) nameEl.focus();
          break;
        }
        state.settings.cardBillingDays = added.days;
        persist();
        paintBillingSection();
        toast(added.card + ' 청구일을 매월 ' + added.days[added.card] + '일로 추가했습니다');
        var nameAgain = document.getElementById('newBillingName');
        if (nameAgain) nameAgain.focus();
        break;
      }
      case 'remove-billing-card': {
        var removed = C.removeCardBillingDay(state.settings.cardBillingDays, el.getAttribute('data-card'));
        if (!removed.ok) break;
        state.settings.cardBillingDays = removed.days;
        persist();
        paintBillingSection();
        toast(removed.card + '를 목록에서 지웠습니다');
        break;
      }

      /* 카테고리 관리 — 추가·삭제·순서 */
      case 'add-expense-cat': addCategoryFromSettings('expense'); break;
      case 'add-income-cat': addCategoryFromSettings('income'); break;
      case 'remove-expense-cat': removeCategoryFromSettings(el.getAttribute('data-cat'), 'expense'); break;
      case 'remove-income-cat': removeCategoryFromSettings(el.getAttribute('data-cat'), 'income'); break;
      case 'move-expense-cat': moveCategoryFromSettings(el.getAttribute('data-cat'), 'expense', Number(el.getAttribute('data-dir'))); break;
      case 'move-income-cat': moveCategoryFromSettings(el.getAttribute('data-cat'), 'income', Number(el.getAttribute('data-dir'))); break;
      case 'rename-expense-cat': openCategoryRenameModal(el.getAttribute('data-cat'), 'expense'); break;
      case 'rename-income-cat': openCategoryRenameModal(el.getAttribute('data-cat'), 'income'); break;
      case 'cat-rename-save': saveCategoryRename(el.getAttribute('data-kind'), el.getAttribute('data-cat')); break;
      case 'cat-rename-cancel': closeCategoryRename(); break;

      /* 앱 잠금 */
      case 'lock-key': lockPress(el.getAttribute('data-key')); break;
      case 'lock-del': lockDelete(); break;
      case 'lock-clear': lockClear(); break;
      case 'lock-cancel': hideLock(); break;
      case 'lock-forgot': {
        lockView.error = '';
        lockView.notice = '잊었다면 클라우드에 연결된 다른 기기에서 설정 → 앱 잠금의 “비밀번호 변경”으로 새 번호를 정하면 이 기기에도 적용됩니다. 연결 전이라면 이 기기의 저장 데이터를 지워야 잠금이 풀립니다(기록도 함께 지워져요).';
        paintLock();
        break;
      }
      case 'lock-toggle': {
        if (lockOn()) {
          lockCfg().enabled = false;
          lockCfg().pinHash = '';
          persist();
          paintMainLock();
          rerenderSettings();
          toast('앱 잠금을 껐어요');
        } else {
          showLock('set');
        }
        break;
      }
      case 'lock-change': showLock('set'); break;
      case 'lock-now': showLock('unlock'); break;
      case 'backdrop': if (e.target === el) closeModal(); break;

      /* 빠른 지출 입력 */
      case 'open-quick': enterQuick(); break;
      case 'close-quick': exitQuick(); break;
      case 'quick-save': quickSave(); break;
      case 'quick-add': {
        ui.quick.amount = C.num(ui.quick.amount) + C.num(el.getAttribute('data-value'));
        syncQuickAmount();
        break;
      }
      case 'quick-clear': {
        ui.quick.amount = 0;
        syncQuickAmount();
        break;
      }
      case 'quick-cat': {
        ui.quick.category = el.getAttribute('data-value');
        Array.prototype.forEach.call(el.parentElement.children, function (b) {
          var on = b === el;
          b.setAttribute('aria-pressed', String(on));
          b.classList.toggle('on', on);
        });
        saveUI();
        break;
      }
      case 'quick-method': {
        var mval = el.getAttribute('data-value');
        if (mval === TX_METHOD_CUSTOM) {
          /* 직접 입력 칩 — 기억해 둔 직접 입력 글자가 있으면 그대로 살립니다 */
          ui.quick.customOn = true;
          ui.quick.method = ui.quick.methodCustom || '';
        } else {
          ui.quick.customOn = false;
          ui.quick.method = mval;
        }
        Array.prototype.forEach.call(el.parentElement.children, function (b) {
          var on = b === el;
          b.setAttribute('aria-pressed', String(on));
          b.classList.toggle('on', on);
        });
        var quickCustom = document.getElementById('quickMethodCustom');
        if (quickCustom) {
          quickCustom.hidden = !ui.quick.customOn;
          if (ui.quick.customOn) {
            if (quickCustom.value !== (ui.quick.methodCustom || '')) quickCustom.value = ui.quick.methodCustom || '';
            quickCustom.focus({ preventScroll: true });
          }
        }
        refreshQuickInst();
        saveUI();
        break;
      }
      case 'quick-inst': {
        ui.quick.inst = C.instMonths(el.getAttribute('data-value'));
        Array.prototype.forEach.call(el.parentElement.children, function (b) {
          var on = b === el;
          b.setAttribute('aria-pressed', String(on));
          b.classList.toggle('on', on);
        });
        refreshQuickInst();
        break;
      }

      case 'add-tx': {
        var date = el.getAttribute('data-date') || '';
        if (document.getElementById('modalRoot').innerHTML) closeModal();
        openTxModal({ date: date || undefined, type: 'expense' });
        break;
      }
      case 'edit-tx': {
        var mid = el.getAttribute('data-id');
        var mm = ensureMonth(ui.ym);
        var tx = mm.txs.filter(function (t) { return t.id === mid; })[0];
        if (tx) openTxModal({ tx: tx });
        break;
      }
      /* v1.9.3 — 영수증 품목 상세 모달 열기 / 상세에서 내역 수정으로 전환 */
      case 'open-receipt': {
        var otx = findTxById(el.getAttribute('data-id'));
        if (otx) openReceiptDetailModal(otx);
        break;
      }
      case 'receipt-detail-edit': {
        var etx = findTxById(el.getAttribute('data-id'));
        if (!etx) break;
        closeModal();
        openTxModal({ tx: etx });
        break;
      }
      case 'del-tx': {
        var did = el.getAttribute('data-id');
        removeTx(did);
        if (document.getElementById('modalRoot').innerHTML) closeModal();
        render();
        toast('내역을 삭제했습니다');
        break;
      }
      case 'tx-save': saveTx(el.getAttribute('data-id')); break;

      /* 매달 반복 이체 (v1.7.1) — 이번 달 체크·수정·건너뜀과 규칙 해제 */
      case 'rt-toggle': toggleTransferPlan(el.getAttribute('data-id')); break;
      case 'rt-skip': skipTransferPlan(el.getAttribute('data-id')); break;
      case 'rt-restore': restoreTransferPlan(el.getAttribute('data-id')); break;
      case 'rt-edit': openPlanEditModal(el.getAttribute('data-id')); break;
      case 'rt-save': savePlanEdit(el.getAttribute('data-id'), el.getAttribute('data-mode')); break;
      case 'rt-rule-off': removeRuleFlow(el.getAttribute('data-id')); break;
      case 'tx-delete': {
        var idDel = el.getAttribute('data-id');
        if (!idDel) break;
        if (!window.confirm('이 내역을 삭제할까요?' + (isTransferTx(idDel) ? '\n이체 내역이라 두 계좌 잔액도 원래대로 돌아갑니다.' : ''))) break;
        removeTx(idDel);
        closeModal(); render(); toast('내역을 삭제했습니다');
        break;
      }
      case 'tx-type': {
        Array.prototype.forEach.call(el.parentElement.children, function (b) { b.setAttribute('aria-pressed', String(b === el)); });
        var type = el.getAttribute('data-value');
        var sel = document.getElementById('txCat');
        var cats = type === 'income' ? incomeCategories() : expenseCategories();
        if (sel) {
          var keep = sel.value;
          /* 구분을 바꾸면 그 구분에 없는 카테고리는 첫 항목으로 돌립니다 */
          sel.innerHTML = cats.map(function (c) { return '<option value="' + esc(c) + '"' + (keep === c ? ' selected' : '') + '>' + esc(c) + '</option>'; }).join('');
        }
        /* 이체는 보내는 곳·받는 곳만, 수입은 카테고리·입금 통장만, 지출은 카테고리·결제수단만 보여 줍니다 */
        var isTransfer = type === 'transfer';
        var isIncome = type === 'income';
        var trBlock = document.getElementById('txTransferBlock');
        if (trBlock) trBlock.hidden = !isTransfer;
        var trHint = document.getElementById('txTransferHint');
        if (trHint) trHint.hidden = !isTransfer;
        /* 저축성 이체 체크는 이체에만 — 구분을 바꾸면 칸을 접어 두고, 체크값은 그대로 남겨 둡니다 */
        var savF = document.getElementById('txSavingsBlock');
        if (savF) savF.hidden = !isTransfer;
        /* 매달 반복 이체 등록은 이체에만 */
        var recF = document.getElementById('txRecBlock');
        if (recF) recF.hidden = !isTransfer;
        var catF = document.getElementById('txCatField');
        if (catF) catF.hidden = isTransfer;
        var methodF = document.getElementById('txMethodField');
        if (methodF) methodF.hidden = isTransfer || isIncome;
        /* 고정지출 등록은 지출에만 — 수입·이체로 바꾸면 칸을 접습니다 */
        var fixedF = document.getElementById('txFixedBlock');
        if (fixedF) fixedF.hidden = type !== 'expense';
        var incomeF = document.getElementById('txIncomeField');
        if (incomeF) incomeF.hidden = !isIncome;
        /* 수입·이체에는 할부가 없으니 칸을 접습니다 */
        var instF = document.getElementById('txInstField');
        if (instF) instF.hidden = type !== 'expense';
        syncTxRefundBlock();
        updateInstPreview();
        break;
      }
      case 'tx-quick-account': {
        /* 이체 모달 안에서 통장을 바로 추가하고, 입력하던 값을 그대로 이어받습니다 (v1.7.0: 카드는 이체 목록에 넣지 않아 통장만 추가) */
        var qName = document.getElementById('txQuickAccName');
        var quickName = qName ? qName.value.trim() : '';
        if (!quickName) { toast('통장 이름을 입력해 주세요'); break; }
        var draft = txDraftFromForm();
        var newAcc = {
          id: C.uid('acc'), name: quickName, kind: 'bank',
          opening: 0, entries: [], linkedBankId: '', adjustments: [], prepayments: []
        };
        state.accounts.push(newAcc);
        persist();
        /* 받는 곳이 비었거나 보내는 곳과 같았으면 방금 만든 통장을 받는 곳으로 */
        if (!draft.to || draft.to === draft.from) draft.to = newAcc.id;
        openTxModal({ draft: draft });
        toast('통장을 추가했습니다');
        break;
      }
      case 'tx-quick-bank': {
        /* 수입 모달 안에서 통장이 없을 때 바로 추가 — 입력하던 값은 그대로 이어받습니다 */
        var quName = document.getElementById('txQuickBankName');
        var bankName = quName ? quName.value.trim() : '';
        if (!bankName) { toast('통장 이름을 입력해 주세요'); break; }
        var bankDraft = txDraftFromForm();
        var newBank = {
          id: C.uid('acc'), name: bankName, kind: 'bank', opening: 0, entries: [],
          linkedBankId: '', adjustments: [], prepayments: []
        };
        state.accounts.push(newBank);
        persist();
        bankDraft.toAccount = newBank.id;
        openTxModal({ draft: bankDraft });
        toast('통장을 추가했습니다');
        break;
      }

      /* 고정지출 */
      case 'clear-fixed-actual': {
        /* 이번 달 고정지출의 예상금액은 그대로 두고 실지출만 0원으로 비웁니다.
           다른 달·월별 가계부 내역·통장·카드·자산은 건드리지 않습니다. */
        var cf = C.fixedTotals(ensureMonth(ui.ym));
        if (!cf.itemCount || !cf.actual) { toast('비울 실지출 내역이 없습니다'); break; }
        if (!window.confirm('이번 달 고정지출의 예상금액은 그대로 두고 실지출만 모두 0원으로 비울까요?')) break;
        var cm = ensureMonth(ui.ym);
        cm.fixedGroups.forEach(function (g) {
          (g.items || []).forEach(function (it) { it.actual = 0; });
        });
        persist(); render(); toast('고정지출 실지출을 비웠습니다');
        break;
      }
      case 'copy-prev': {
        var prev = state.months[C.addMonths(ui.ym, -1)];
        if (!prev || !prev.fixedGroups.length) { toast('지난달에 저장된 고정지출이 없습니다'); break; }
        var target = ensureMonth(ui.ym);
        if (target.fixedGroups.length && !window.confirm('이번 달 고정지출 목록을 지난달 구조로 바꿀까요? (이번 달 실지출 입력은 지워집니다)')) break;
        state.months[ui.ym] = C.copyFixedStructure(prev, target, 'replace');
        persist(); render();
        toast('지난달 고정지출 ' + state.months[ui.ym].fixedGroups.length + '개 묶음을 불러왔습니다');
        break;
      }
      case 'add-item': {
        /* 예전 그룹 카드의 ‘항목’ 버튼 — 그 그룹 이름을 카테고리 기본값으로 씁니다 */
        var ag = ensureMonth(ui.ym).fixedGroups.filter(function (g) { return g.id === el.getAttribute('data-gid'); })[0];
        openItemModal(null, null, { category: ag ? ag.name : '기타' });
        break;
      }
      case 'add-item-cat': openItemModal(null, null, { category: el.getAttribute('data-cat') || '기타' }); break;
      case 'edit-item': openItemModal(el.getAttribute('data-gid'), el.getAttribute('data-iid')); break;
      case 'item-save': {
        var iid = el.getAttribute('data-iid');
        var name = document.getElementById('itemName').value.trim();
        if (!name) { toast('항목 이름을 입력해 주세요'); break; }
        var mSel = document.getElementById('itemMethodSelect');
        var methodVal = '';
        if (mSel) {
          if (mSel.value === TX_METHOD_CUSTOM) {
            var mCustom = document.getElementById('itemMethodCustom');
            methodVal = mCustom ? mCustom.value.trim() : '';
          } else {
            methodVal = String(mSel.value || '').trim();
          }
        }
        var catNext = document.getElementById('itemCat').value || '기타';
        var data = {
          name: name,
          category: catNext,
          day: C.normalizeFixedDay(document.getElementById('itemDay').value),
          method: methodVal,
          expected: C.sumExpr(document.getElementById('itemExpected').value),
          actual: C.sumExpr(document.getElementById('itemActual').value),
          kind: document.getElementById('itemSaving').checked ? 'saving' : 'fixed'
        };
        var mgi = ensureMonth(ui.ym);
        /* 카테고리 = 고정지출 그룹 — 같은 이름의 그룹이 없으면 그 자리에서 만듭니다 */
        var grp = null;
        (mgi.fixedGroups || []).forEach(function (g) { if (!grp && g && String(g.name || '').trim() === catNext) grp = g; });
        if (!grp) {
          grp = { id: C.uid('g'), name: catNext, items: [] };
          mgi.fixedGroups.push(grp);
        }
        /* 수정이면 원래 있던 그룹에서 빼서 옮깁니다(카테고리를 바꾼 경우 바로 그 카드로 이동) */
        var prevCat = '';
        if (iid) {
          mgi.fixedGroups.forEach(function (g) {
            var keep = [];
            (g.items || []).forEach(function (x) {
              if (x && x.id === iid) { prevCat = fixedCategoryName(x); return; }
              keep.push(x);
            });
            g.items = keep;
          });
        }
        if (!Array.isArray(grp.items)) grp.items = [];
        grp.items.push(Object.assign({ id: iid || C.uid('i') }, data));
        setMonth(mgi); closeModal(); render();
        toast(prevCat && prevCat !== catNext
          ? '항목을 저장했어요 — “' + catNext + '” 카테고리로 옮겼습니다'
          : '항목을 저장했습니다');
        break;
      }
      case 'item-delete': {
        var iid2 = el.getAttribute('data-iid');
        var mdi = ensureMonth(ui.ym);
        var found2 = fixedFindItem(mdi, iid2);
        if (!found2) break;
        found2.g.items = found2.g.items.filter(function (it) { return it.id !== iid2; });
        setMonth(mdi); closeModal(); render(); toast('항목을 삭제했습니다');
        break;
      }
      case 'del-item': {
        var iid3 = el.getAttribute('data-iid');
        var md3 = ensureMonth(ui.ym);
        var found3 = fixedFindItem(md3, iid3);
        if (!found3) break;
        found3.g.items = found3.g.items.filter(function (it) { return it.id !== iid3; });
        setMonth(md3); render(); toast('항목을 삭제했습니다');
        break;
      }
      case 'update-expected': {
        /* v1.9.0 — 고정지출 ‘예상값 업데이트’: 예상 금액을 실지출 금액으로 맞춥니다. */
        var ugid = el.getAttribute('data-gid'), uiid = el.getAttribute('data-iid');
        var um = ensureMonth(ui.ym);
        var ufound = fixedFindItem(um, uiid);
        if (!ufound) break;
        var uit = ufound.it;
        if (!(C.num(uit.actual) > 0)) { toast('실지출을 먼저 입력해 주세요'); break; }
        uit.expected = C.num(uit.actual);
        setMonth(um); render();
        toast('“' + uit.name + '” 예상지출을 ' + C.won(uit.expected) + '원으로 업데이트했어요');
        break;
      }

      /* v1.9.0 — 통장 기본 접힘 · 카드값 자동 예정 이체 · 계정 병합 · 은행 잔액 확인 · 반복 이체 옵션 */
      case 'rt-card-toggle': ui.rtOpen = !ui.rtOpen; render(); break;
      case 'acc-toggle': {
        var accTid = el.getAttribute('data-id');
        if (!accTid) break;
        ui.accOpen[accTid] = !ui.accOpen[accTid];
        render();
        break;
      }
      case 'acc-toggle-all': {
        /* 통장만 대상 — 카드 탭의 접힘 상태는 건드리지 않습니다. */
        var bankIds = accountList().filter(function (a) { return a && a.kind !== 'card'; }).map(function (a) { return a.id; });
        var everyOpen = bankIds.length > 0 && bankIds.every(function (id) { return !!ui.accOpen[id]; });
        bankIds.forEach(function (id) { ui.accOpen[id] = !everyOpen; });
        render();
        break;
      }
      case 'card-toggle-all': {
        /* v1.9.4 — 카드 탭의 카드들만 한꺼번에 펼치기/접기(통장 상태와 따로). */
        var cardIds = accountList().filter(function (a) { return a && a.kind === 'card'; }).map(function (a) { return a.id; });
        var allOpen = cardIds.length > 0 && cardIds.every(function (id) { return !!ui.accOpen[id]; });
        cardIds.forEach(function (id) { ui.accOpen[id] = !allOpen; });
        render();
        break;
      }
      case 'inst-toggle': {
        ui.instOpen = !ui.instOpen;
        render();
        break;
      }
      case 'auto-confirm': {
        confirmAutoPlan(el.getAttribute('data-ym'), el.getAttribute('data-id'));
        break;
      }
      case 'auto-confirm-week': confirmAutoBatch('week'); break;
      case 'auto-confirm-month': confirmAutoBatch('month'); break;
      case 'open-merge-account': openMergeAccountModal(); break;
      case 'merge-account-save': saveMergeAccount(); break;
      case 'bank-balance-check': openBankCheckModal(el.getAttribute('data-id')); break;
      case 'bank-balance-save': saveBankBalanceCheck(el.getAttribute('data-id')); break;
      case 'rule-savings': toggleRuleSavings(el.getAttribute('data-id')); break;
      case 'rule-split-open': openRuleSplitModal(el.getAttribute('data-id')); break;
      case 'rule-split-save': saveRuleSplit(el.getAttribute('data-id')); break;

      /* 영수증 */
      case 'open-receipt': openReceiptModal(); break;
      case 'pick-camera': startReceiptPick('camera'); break;
      case 'pick-file': startReceiptPick('file'); break;
      case 'receipt-manual': {
        ui.receipt.manual = true;
        ui.receipt.status = 'ready';
        if (!ui.receipt.rows.length) ui.receipt.rows = [{ category: defaultExpenseCategory(), name: '', amount: '' }];
        renderReceiptModal();
        break;
      }
      case 'receipt-analyze': analyzeReceipt(); break;
      case 'receipt-reset': ui.receipt = Object.assign({}, ui.receipt, { img: '', items: [], rows: [], status: 'idle', manual: false, error: '', notice: '' }); renderReceiptModal(); break;
      case 'receipt-save': saveReceipt(); break;
      case 'row-add': ui.receipt.rows.push({ category: defaultExpenseCategory(), name: '', amount: '' }); renderReceiptModal(); break;
      case 'row-del': ui.receipt.rows.splice(Number(el.getAttribute('data-idx')), 1); renderReceiptModal(); break;

      /* 캘린더 */
      case 'open-day': openDayModal(el.getAttribute('data-date')); break;
      case 'jump-day': {
        var jym = el.getAttribute('data-ym');
        ui.ym = jym;
        render();
        openDayModal(jym + '-' + C.pad2(el.getAttribute('data-day')));
        break;
      }

      /* 통장·카드 */
      case 'add-account': openAccountModal(null, { kind: 'bank' }); break;
      case 'add-bank': openAccountModal(null, { kind: 'bank' }); break;
      case 'add-card': openAccountModal(null, { kind: 'card' }); break;
      case 'acc-kind': {
        Array.prototype.forEach.call(el.parentElement.children, function (b) { b.setAttribute('aria-pressed', String(b === el)); });
        var isCardKind = el.getAttribute('data-value') === 'card';
        var kindHint = document.getElementById('accKindHint');
        if (kindHint) kindHint.hidden = !isCardKind;
        var billField = document.getElementById('accBillingField');
        if (billField) billField.hidden = !isCardKind;
        var bankField = document.getElementById('accBankField');
        if (bankField) bankField.hidden = !isCardKind;
        ['accOpenDateField', 'accSavingsField', 'accLoanField'].forEach(function (fid) {
          var fEl = document.getElementById(fid);
          if (fEl) fEl.hidden = isCardKind;
        });
        break;
      }
      case 'move-account': {
        var moved = C.moveAccount(state.accounts, el.getAttribute('data-id'), Number(el.getAttribute('data-dir')));
        if (!moved.ok) break;
        state.accounts = moved.accounts;
        persist(); render();
        break;
      }
      case 'card-prepay': openPrepayModal(el.getAttribute('data-id')); break;
      case 'card-prepay-save': savePrepayment(el.getAttribute('data-id')); break;
      case 'card-prepay-del': removePrepayment(el.getAttribute('data-cid'), el.getAttribute('data-pid')); break;
      case 'card-adj-open': openAdjustModal(el.getAttribute('data-id')); break;
      case 'card-adj-add': addAdjustment(el.getAttribute('data-id')); break;
      case 'card-adj-del': removeAdjustment(el.getAttribute('data-id'), el.getAttribute('data-aid')); break;
      case 'edit-account': {
        var eid0 = el.getAttribute('data-id');
        var editAcc = accountById(eid0);
        if (editAcc) openAccountModal(editAcc);
        break;
      }
      case 'account-save': {
        var an = document.getElementById('accName').value.trim();
        if (!an) { toast('계좌 이름을 입력해 주세요'); break; }
        var opening = C.num(document.getElementById('accOpening').value);
        var kindEl = document.querySelector('[data-action="acc-kind"][aria-pressed="true"]');
        var accKind = kindEl ? C.normalizeAccountKind(kindEl.getAttribute('data-value')) : 'bank';
        var dayEl2 = document.getElementById('accBillingDay');
        var linkedEl = document.getElementById('accLinkedBank');
        var billingDay = accKind === 'card' && dayEl2 ? Number(dayEl2.value) || 0 : 0;
        var linkedBankId = accKind === 'card' && linkedEl ? String(linkedEl.value || '') : '';
        var editId = el.getAttribute('data-edit-id');
        var target = editId ? accountById(editId) : null;
        var openDateEl = document.getElementById('accOpeningDate');
        var openingDate = (openDateEl && /^\d{4}-\d{2}-\d{2}$/.test(openDateEl.value || '')) ? openDateEl.value : '';
        var savEl2 = document.getElementById('accIncludeInSavings');
        var includeInSavings = savEl2 ? !!savEl2.checked : C.defaultAccountIncludeInSavings(an);
        var loanEl2 = document.getElementById('accIsLoan');
        var isLoan = !!(loanEl2 && loanEl2.checked);
        /* 카드 결제일은 설정 → 카드별 청구일과 같은 값을 씀.
           결제일을 비워 두어도 카드 이름은 목록에 등록해, 그 카드로 쓴 지출이 사용액에 잡히게 합니다. */
        if (accKind === 'card') {
          var days = C.normalizeCardBillingDays(state.settings.cardBillingDays);
          var cardKey = C.cardNameOf(an, days) || C.normalizeCardName(an);
          days[cardKey] = billingDay || null;
          state.settings.cardBillingDays = days;
        }
        if (target) {
          target.name = an;
          target.kind = accKind;
          target.opening = opening;
          target.openingDate = openingDate;
          target.includeInSavings = includeInSavings;
          target.isLoan = isLoan;
          target.linkedBankId = linkedBankId;
          if (!Array.isArray(target.adjustments)) target.adjustments = [];
          if (!Array.isArray(target.prepayments)) target.prepayments = [];
          persist(); closeModal(); render(); toast('계좌를 수정했습니다');
          break;
        }
        state.accounts.push({
          id: C.uid('acc'), name: an, kind: accKind, opening: opening,
          openingDate: openingDate, includeInSavings: includeInSavings, isLoan: isLoan,
          entries: [], linkedBankId: linkedBankId, adjustments: [], prepayments: []
        });
        persist(); closeModal(); render(); toast(accKind === 'card' ? '카드를 추가했습니다' : '통장을 추가했습니다');
        break;
      }
      case 'del-account': {
        var aid = el.getAttribute('data-id');
        var acc = accountById(aid);
        if (!acc) break;
        var usedBy = C.accountTransfers(state.months, aid).length;
        var delMsg = '“' + acc.name + '” ' + (acc.kind === 'card' ? '카드를' : '통장을') + ' 삭제할까요?';
        if (usedBy) delMsg += '\n이 계좌로 만든 이체 ' + usedBy + '건은 월별 내역에 그대로 남습니다.';
        if (acc.kind === 'card') {
          var prepN = (acc.prepayments || []).length, adjN = (acc.adjustments || []).length;
          if (prepN || adjN) delMsg += '\n이 카드에 넣은 선결제 ' + prepN + '건·청구할인 ' + adjN + '건도 함께 지워져 통장 잔액이 다시 늘어납니다.';
        }
        var linkedToThis = acc.kind !== 'card' ? accountList().filter(function (c) { return c.kind === 'card' && c.linkedBankId === aid; }).length : 0;
        if (linkedToThis) delMsg += '\n이 통장에 연결된 카드 ' + linkedToThis + '개의 연결이 풀립니다(카드 값은 그대로 남아요).';
        var prepFromThis = acc.kind !== 'card' ? C.prepayNet(state.accounts, aid) : 0;
        if (prepFromThis) delMsg += '\n이 통장에서 카드로 넣은 선결제 ' + C.won(prepFromThis) + '원 기록도 함께 지워집니다.';
        if (!window.confirm(delMsg)) break;
        state.accounts.forEach(function (a) {
          if (!a || a.kind !== 'card') return;
          if (a.linkedBankId === aid) a.linkedBankId = '';
          if (Array.isArray(a.prepayments)) a.prepayments = a.prepayments.filter(function (p) { return p.bankId !== aid; });
        });
        state.accounts = state.accounts.filter(function (a) { return a.id !== aid; });
        persist(); render(); toast('계좌를 삭제했습니다');
        break;
      }
      case 'add-entry': {
        var id = el.getAttribute('data-id');
        var acc2 = accountById(id);
        if (!acc2) break;
        var dateEl = document.querySelector('[data-entry-date="' + id + '"]');
        var memoEl = document.querySelector('[data-entry-memo="' + id + '"]');
        var amtEl = document.querySelector('[data-entry-amount="' + id + '"]');
        var amt = C.num(amtEl.value);
        if (!amt) { toast('금액을 입력해 주세요 (지출은 -12,000 처럼)'); break; }
        acc2.entries.push({ id: C.uid('e'), date: dateEl.value || C.todayStr(), memo: memoEl.value.trim(), amount: amt });
        persist(); render(); toast('입출금을 기록했습니다');
        break;
      }
      case 'del-entry': {
        var ia = el.getAttribute('data-id'), ie = el.getAttribute('data-eid');
        var acc3 = accountById(ia);
        if (!acc3) break;
        acc3.entries = acc3.entries.filter(function (x) { return x.id !== ie; });
        persist(); render(); toast('기록을 삭제했습니다');
        break;
      }
      case 'del-transfer-tx': {
        /* 계좌 화면에서 이체 내역을 지우면 월별 내역에서도 빠지고 잔액도 되돌아갑니다 */
        var tid = el.getAttribute('data-id');
        var hitYm = '', hitTx = null;
        Object.keys(state.months).forEach(function (k) {
          var mm = state.months[k];
          (mm.txs || []).forEach(function (t) {
            if (t && t.id === tid && t.type === 'transfer') { hitYm = k; hitTx = t; }
          });
        });
        if (!hitTx) break;
        if (!window.confirm('이 이체 내역을 삭제할까요? 두 계좌 잔액이 원래대로 돌아갑니다.')) break;
        state.months[hitYm].txs = state.months[hitYm].txs.filter(function (t) { return t.id !== tid; });
        persist(); render(); toast('이체 내역을 삭제했습니다');
        break;
      }

      /* 설정 */
      case 'set-provider': {
        state.settings.aiProvider = el.getAttribute('data-value');
        persist();
        Array.prototype.forEach.call(el.parentElement.children, function (b) { b.setAttribute('aria-pressed', String(b === el)); });
        toast('영수증 AI를 ' + (state.settings.aiProvider === 'ollama' ? 'Ollama' : 'Gemini') + '로 설정했습니다');
        break;
      }
      case 'export-json': exportJSON(); break;
      case 'restore-auto-backup': restoreAutoBackup(); break;
      case 'import-json': { var f = document.getElementById('importFile'); if (f) f.click(); break; }
      case 'reset-sample': {
        if (!window.confirm('모든 기록을 지우고 예시 데이터로 되돌릴까요? (먼저 JSON 백업을 권장합니다)')) break;
        state = C.sampleState();
        persist();
        focusOnData();
        closeModal(); render(); toast('예시 데이터로 초기화했습니다');
        break;
      }
      case 'reset-keep-expected': {
        if (!window.confirm('이번 달 기록을 지우고 고정지출은 예상 금액만 남길까요?\n(머저 JSON 내보내기로 백업을 권장합니다. 수입·지출 내역, 월급, 통장·카드·자산이 비워지고 지난달 이전 기록도 모두 사라집니다. Gemini 키와 클라우드 연결은 그대로 유지됩니다)')) break;
        var newYm = C.isYM(ui.ym) ? ui.ym : C.todayStr().slice(0, 7);
        state = C.resetKeepFixedExpected(state, newYm);
        persist();
        focusOnData();
        closeModal();
        render();
        toast('고정지출 예상만 남기고 이전 기록을 모두 비웠습니다');
        break;
      }
      case 'clear-keep-cards': {
        if (!window.confirm('모든 수입·지출 내역, 고정지출 금액, 통장·카드·자산을 지우고 카드 분류만 남길까요?\n(Gemini 키와 클라우드 동기화 연결은 그대로 유지됩니다)')) break;
        var keepYm = C.isYM(ui.ym) ? ui.ym : C.todayStr().slice(0, 7);
        state = C.clearDataKeepCards(state, keepYm);
        persist();
        focusOnData();
        closeModal();
        render();
        toast('데이터를 비우고 카드 분류만 남겼습니다');
        break;
      }
      case 'install-app': {
        if (deferredPrompt) {
          deferredPrompt.prompt();
          deferredPrompt.userChoice.then(function () { deferredPrompt = null; });
        } else {
          toast('브라우저 메뉴(⋮) → “홈 화면에 추가”를 눌러 주세요');
        }
        break;
      }

      /* 클라우드 동기화 */
      case 'open-sync': openSyncSection(); break;
      case 'cloud-parse': parseCloudForm(true); break;
      case 'cloud-clear-config': {
        state.settings.cloud.config = null;
        persist();
        var cfgEl = document.getElementById('cloudConfig');
        if (cfgEl) cfgEl.value = '';
        refreshSyncUI();
        toast('저장해 둔 firebaseConfig를 지웠습니다 — 기본 내장 soso-home 설정을 씁니다');
        break;
      }
      case 'cloud-gen-pin': genPin(); break;
      case 'cloud-connect': connectFromForm(); break;
      case 'cloud-disconnect': disconnectCloud(); break;
      case 'cloud-sync-now': syncNow(); break;
      case 'cloud-pull': pullCloud(); break;
      case 'cloud-compare': compareCloud(); break;
      case 'cloud-copy-rules': copyRules(); break;
      case 'cloud-choice-cloud': chooseCloud('cloud'); break;
      case 'cloud-choice-local': chooseCloud('local'); break;
      case 'cloud-dismiss': dismissChoice(); break;
      default: break;
    }
  }

  function onChange(e) {
    var el = e.target;
    var action = el.getAttribute('data-action');
    if (!action) {
      if (['receiptFile', 'receiptCamera', 'quickReceiptFile', 'quickReceiptCamera'].indexOf(el.id) >= 0) { onReceiptFile(el); return; }
      if (el.id === 'importFile') { onImportFile(el); return; }
      if (el.id === 'txDate') { onTxDateChange(el); updateInstPreview(); return; }
      if (el.id === 'txMethod' || el.id === 'txMethodSelect' || el.id === 'txMethodCustom') { updateInstPreview(); return; }
      return;
    }
    switch (action) {
      case 'filter-type': ui.filter.type = el.value; render(); break;
      case 'filter-cat': ui.filter.cat = el.value; render(); break;
      case 'tx-inst': updateInstPreview(); break;

      /* 결제 수단 목록 — ‘직접 입력...’을 고를 때만 입력칸을 보여 줍니다 */
      case 'tx-method-select': {
        var customEl = document.getElementById('txMethodCustom');
        if (customEl) customEl.hidden = el.value !== TX_METHOD_CUSTOM;
        updateInstPreview();
        break;
      }
      case 'tx-method-custom': updateInstPreview(); break;

      /* 고정지출 항목 모달의 결제 수단 — ‘직접 입력...’을 고를 때만 입력칸을 보여 줍니다 */
      case 'item-method-select': {
        var itemCustom = document.getElementById('itemMethodCustom');
        if (itemCustom) itemCustom.hidden = el.value !== TX_METHOD_CUSTOM;
        break;
      }

      /* 매달 나가는 고정지출 등록 */
      case 'tx-fixed-toggle': {
        var fbody = document.getElementById('txFixedBody');
        if (fbody) fbody.hidden = !el.checked;
        var tgl = el.closest ? el.closest('.tx-fixed-toggle') : null;
        if (tgl) tgl.classList.toggle('on', !!el.checked);
        if (el.checked) syncTxFixedDefaults();
        break;
      }
      case 'tx-fixed-day': txFixedTouched.day = true; break;
      case 'tx-fixed-name': txFixedTouched.name = true; break;

      /* 매달 반복 이체 등록 — 체크했을 때만 ‘매달 이체 일자’를 보여 줍니다 */
      case 'tx-rec-toggle': {
        var rbody = document.getElementById('txRecBody');
        if (rbody) rbody.hidden = !el.checked;
        var rtgl = el.closest ? el.closest('.tx-rec-toggle') : null;
        if (rtgl) rtgl.classList.toggle('on', !!el.checked);
        break;
      }
      case 'tx-rec-day': txRecTouched = true; break;
      case 'tx-savings-toggle': {
        var stgl = el.closest ? el.closest('.tx-savings-toggle') : null;
        if (stgl) stgl.classList.toggle('on', !!el.checked);
        break;
      }

      case 'fixed-expected':
      case 'fixed-actual': {
        commitFixedAmount(el);
        break;
      }
      case 'asset': {
        var key = el.getAttribute('data-key');
        var ma = ensureMonth(ui.ym);
        ma.assets[key] = C.num(el.value);
        el.value = ma.assets[key] ? C.won(ma.assets[key]) : '';
        persist();
        var nwEl = document.getElementById('netWorthValue');
        if (nwEl) nwEl.textContent = C.won(C.netWorth(ma.assets)) + '원';
        break;
      }
      case 'housing-goal': {
        var hgKey = el.getAttribute('data-key');
        if (['target', 'expectedRefund', 'expectedBonus'].indexOf(hgKey) < 0) break;
        var hg = C.normalizeHousingGoal(state.settings.housingGoal);
        hg[hgKey] = C.num(el.value);
        state.settings.housingGoal = hg;
        el.value = hg[hgKey] ? C.won(hg[hgKey]) : '';
        persist(); render();
        break;
      }

      /* 영수증 모달 */
      case 'receipt-date': ui.receipt.date = el.value; break;
      /* 결제수단 목록 — ‘직접 입력...’을 고를 때만 입력칸을 보여 줍니다(내역 입력과 동일) */
      case 'receipt-method-select': {
        if (el.value === TX_METHOD_CUSTOM) {
          ui.receipt.customOn = true;
          ui.receipt.method = ui.receipt.methodCustom || '';
        } else {
          ui.receipt.customOn = false;
          ui.receipt.method = el.value;
        }
        var receiptCustom = document.getElementById('receiptMethodCustom');
        if (receiptCustom) {
          receiptCustom.hidden = el.value !== TX_METHOD_CUSTOM;
          if (!receiptCustom.hidden) receiptCustom.focus({ preventScroll: true });
        }
        break;
      }
      case 'receipt-method-custom':
        ui.receipt.customOn = true;
        ui.receipt.methodCustom = el.value;
        ui.receipt.method = el.value;
        break;
      case 'receipt-store': ui.receipt.store = el.value; break;
      case 'receipt-total': ui.receipt.total = C.num(el.value); el.value = ui.receipt.total ? C.won(ui.receipt.total) : ''; setTimeout(renderReceiptModal, 0); break;
      case 'row-cat': ui.receipt.rows[Number(el.getAttribute('data-idx'))].category = el.value; break;
      case 'row-name': ui.receipt.rows[Number(el.getAttribute('data-idx'))].name = el.value; break;
      case 'row-amount': {
        var idx = Number(el.getAttribute('data-idx'));
        ui.receipt.rows[idx].amount = C.num(el.value);
        el.value = ui.receipt.rows[idx].amount ? C.won(ui.receipt.rows[idx].amount) : '';
        setTimeout(renderReceiptModal, 0);
        break;
      }

      /* 설정 값 */
      case 'set-salary': state.settings.defaultSalary = C.num(el.value); el.value = state.settings.defaultSalary ? C.won(state.settings.defaultSalary) : ''; persist(); break;
      case 'set-method': state.settings.defaultMethod = el.value.trim(); persist(); break;
      case 'set-billing-day': {
        var card = el.getAttribute('data-card');
        state.settings.cardBillingDays = C.normalizeCardBillingDays(state.settings.cardBillingDays);
        state.settings.cardBillingDays[card] = el.value ? C.num(el.value) : null;
        persist();
        var day = state.settings.cardBillingDays[card];
        var badge = el.parentElement.querySelector('.billing-state');
        if (badge) {
          badge.textContent = day ? '적용 중' : '미설정';
          badge.classList.toggle('on', !!day);
        }
        toast(day ? card + ' 청구일을 매월 ' + day + '일로 저장했습니다' : card + ' 청구일을 지웠습니다 (결제일과 같은 날)');
        break;
      }
      case 'set-gemini-key': state.settings.geminiKey = el.value.trim(); persist(); toast('Gemini 키를 저장했습니다'); break;
      case 'set-gemini-model': state.settings.geminiModel = C.normalizeGeminiModel(el.value); el.value = state.settings.geminiModel; persist(); break;
      case 'set-ollama-url': state.settings.ollamaUrl = el.value.trim() || 'http://localhost:11434'; persist(); break;
      case 'set-ollama-model': state.settings.ollamaModel = el.value.trim() || 'qwen2.5vl:7b'; persist(); break;
      case 'cloud-include-keys': state.settings.cloud.includeKeys = !!el.checked; persist(); break;
      default: break;
    }
  }

  function onInput(e) {
    var el = e.target;
    var action = el.getAttribute('data-action');
    if (el.id === 'txAmount' || el.id === 'txInstCustom' || el.id === 'txMethodCustom') {
      updateInstPreview();
      if (el.id === 'txAmount') syncTxRefundBlock();
      return;
    }
    /* 내용(메모)을 적으면 고정지출 항목명도 따라갑니다 — 직접 고친 뒤에는 그대로 둡니다 */
    if (el.id === 'txMemo') {
      var fixedNameEl = document.getElementById('txFixedName');
      if (fixedNameEl && !txFixedTouched.name) fixedNameEl.value = el.value;
      return;
    }
    if (el.id === 'txFixedName') { txFixedTouched.name = true; return; }
    /* 결제수단을 고치면 그 카드의 청구일이 바로 미리보기에 반영됩니다 */
    if (el.id === 'txMethod') { updateInstPreview(); return; }
    if (el.id === 'quickAmount') {
      var neg = /^\s*-/.test(el.value);
      var digits = String(el.value).replace(/[^\d]/g, '').slice(0, 12);
      var absV = C.num(digits);
      var v = neg ? -absV : absV;
      ui.quick.amount = v;
      var formatted = v ? C.won(v) : (neg ? '-' : '');
      if (el.value !== formatted) el.value = formatted;
      var box = el.parentElement;
      if (box) box.dataset.filled = v ? '1' : '0';
      var save = document.querySelector('.quick-save');
      if (save) save.dataset.empty = v ? '0' : '1';
      refreshQuickInst();
      return;
    }
    if (el.id === 'quickMemo') {
      ui.quick.memo = el.value;
      return;
    }
    /* 빠른 입력 — ‘직접 입력...’ 칸에 적는 값이 그대로 저장 결제수단이 됩니다 */
    if (el.id === 'quickMethodCustom') {
      ui.quick.customOn = true;
      ui.quick.methodCustom = el.value;
      ui.quick.method = el.value;
      refreshQuickInst();
      return;
    }
    /* 영수증 — 직접 입력한 결제수단 */
    if (el.id === 'receiptMethodCustom') {
      ui.receipt.customOn = true;
      ui.receipt.methodCustom = el.value;
      ui.receipt.method = el.value;
      return;
    }
    if (el.id === 'cloudLedger' || el.id === 'cloudPin') {
      refreshRulesPreview();
      return;
    }
    if (action !== 'filter-q') return;
    ui.filter.q = el.value;
    var m = state.months[ui.ym];
    var body = document.getElementById('txBody');
    if (body && m) body.innerHTML = returnHTMLRows(m, C.monthSummary(m, state.months));
  }

  function onReceiptFile(input) {
    var file = input.files && input.files[0];
    if (!file) { clearPickPending(); return; }
    /* 안드로이드 카메라 촬영 파일은 type 이 빈 문자열로 넘어오기도 합니다. */
    if (file.type && !/^image\//.test(file.type)) {
      clearPickPending();
      input.value = '';
      toast('이미지 파일을 선택해 주세요');
      return;
    }
    clearPickPending();
    /* 새 사진으로 새로 시작합니다. 모달이 먼저 열려 있던 경우엔 날짜·결제수단·가게 입력은 살립니다. */
    var prev = ui.receipt;
    var next = emptyReceipt();
    if (prev && !prev.img) {
      next.date = prev.date || next.date;
      next.method = prev.method || next.method;
      next.methodCustom = prev.methodCustom || next.methodCustom;
      next.customOn = !!prev.customOn;
      next.store = prev.store || next.store;
    }
    ui.receipt = next;
    fileToDataURL(file).then(function (url) {
      ui.receipt.img = url;
      ui.receipt.mime = file.type || 'image/jpeg';
      ui.receipt.status = 'idle';
      ui.receipt.manual = false;
      ui.receipt.error = '';
      ui.receipt.notice = '';
      input.value = '';
      /* 사진이 오자마자 영수증 모달을 맨 위에 열고(빠른 입력 화면 위) AI 인식을 시작합니다. */
      renderReceiptModal();
      autoAnalyzePicked();
    }).catch(function (err) {
      toast(err.message || '사진을 읽지 못했습니다');
    });
  }

  function onImportFile(input) {
    var file = input.files && input.files[0];
    if (!file) return;
    var reader = new FileReader();
    reader.onload = function () {
      try {
        var data = JSON.parse(String(reader.result));
        if (!data || !data.months) throw new Error('가계부 백업 파일이 아닙니다');
        if (!window.confirm('현재 기록을 백업 파일 내용으로 바꿀까요? (지금 데이터는 사라집니다)\nGemini 키·클라우드 연결 정보는 이 기기 값을 그대로 둡니다)')) return;
        state = C.importState(data, state);
        persist();
        focusOnData();
        closeModal();
        render();
        toast('백업을 불러왔습니다');
      } catch (err) {
        toast('불러오기 실패: ' + err.message);
      }
    };
    reader.readAsText(file);
  }

  function exportJSON() {
    /* 내보낸 파일에 Gemini 키·클라우드 API 키는 담지 않습니다(원래 state 는 그대로). */
    var payload = JSON.stringify(C.exportState(state), null, 2);
    var blob = new Blob([payload], { type: 'application/json' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = '소소가계부_백업_' + C.todayStr() + '.json';
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 600);
    toast('백업 파일을 저장했습니다');
  }

  /* ================================================================ PWA */
  function registerSW() {
    if (!('serviceWorker' in navigator)) return;
    if (location.protocol === 'file:') return;
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('sw.js').catch(function () { /* 오프라인 캐시는 없어도 동작 */ });
    });
  }

  function setupInstall() {
    window.addEventListener('appinstalled', function () { toast('홈 화면에 설치했습니다'); });
    document.addEventListener('visibilitychange', function () {
      /* 카메라 앱이 올라오면 화면이 가려집니다 — 이때를 기억해 두어야
         앱이 새로 열렸을 때도 영수증 모달을 다시 띄울 수 있습니다. */
      if (document.hidden) { rememberPickForReload(); return; }
      /* 사진 선택 창에서 막 돌아온 순간에는 화면을 다시 그리지 않고 사진을 기다립니다. */
      if (pickPending) { schedulePickReturn(); return; }
      render();
    });
  }

  /* 카메라·앨범에서 돌아왔는데 사진이 넘어오지 않았으면(권한 취소·안드로이드 사진 전달 실패)
     빠른 입력 화면에 멈추지 않고 영수증 모달을 다시 띄워 바로 다시 고를 수 있게 합니다. */
  function schedulePickReturn() {
    if (pickReturnTimer) clearTimeout(pickReturnTimer);
    pickReturnTimer = setTimeout(function () {
      pickReturnTimer = null;
      if (!pickPending) return;
      clearPickPending();
      if (ui.receipt && ui.receipt.img) return;
      if (!document.getElementById('modalRoot').innerHTML) {
        ui.receipt = emptyReceipt();
        ui.receipt.notice = '사진을 가져오지 못했어요. 다시 찍거나 골라 주세요.';
        renderReceiptModal();
      }
      toast('사진을 다시 찍거나 골라 주세요', 3000);
    }, 1500);
  }

  /* ================================================================ go */
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
