/*!
 * soso-ledger · cloud.js (v1.4.0)
 * Firebase Firestore 실시간 동기화.
 *
 *  - 위쪽 절반: 설정 코드 파서·공유 문서 경로·보안 규칙·동기화 판단 같은 "순수 로직"
 *    (DOM·네트워크 없음 → quickjs 테스트에서 그대로 돌립니다)
 *  - 아래쪽 절반: 브라우저에서 Firebase JS SDK(CDN ESM)를 불러오는 얇은 클라이언트
 *
 *  서버가 없는 정적 페이지(GitHub Pages)에서 그대로 동작해야 하므로
 *  SDK는 필요할 때만 동적 import로 가져옵니다. 설정을 넣지 않으면 이 파일은 아무 일도 하지 않습니다.
 */
(function (root, factory) {
  var api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.SosoCloud = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  var VERSION = '1.4.0';
  var SCHEMA = 1;
  var SDK_VERSION = '11.6.0';
  var CDN = 'https://www.gstatic.com/firebasejs/' + SDK_VERSION;
  var COLLECTION = 'ledgers';

  /* firebaseConfig 에서 실제로 쓰는 키만 남깁니다. (콘솔 '구성'에서 복사한 값) */
  var CONFIG_KEYS = [
    'apiKey', 'authDomain', 'projectId', 'storageBucket',
    'messagingSenderId', 'appId', 'measurementId', 'databaseURL'
  ];
  var REQUIRED_KEYS = ['apiKey', 'projectId', 'appId'];

  /* soso-home 프로젝트의 기본 설정 — 우리 아이 플래너(work/kids-planner/js/store.js)와 같은 Firestore를 씁니다.
     설정 화면에 아무것도 붙여넣지 않아도 이 값으로 연결되고, 붙여넣은 설정이 있으면 그 값이 우선합니다.
     (Firebase 웹 설정은 공개 값입니다. 보안은 Firestore 규칙이 담당합니다.) */
  var DEFAULT_FIREBASE_CONFIG = {
    apiKey: 'AIzaSyBX61AuRoYzcxHoy_eL0488TA9p4e5qMe4',
    authDomain: 'soso-home.firebaseapp.com',
    projectId: 'soso-home',
    storageBucket: 'soso-home.firebasestorage.app',
    messagingSenderId: '856688327439',
    appId: '1:856688327439:web:a05506d8c6e1c62f191c7a'
  };

  var PIN_MIN = 8;          /* PIN을 경로 키로 쓸 때 최소 길이 */
  var HASH_ROUNDS = 1024;   /* 무작위 대입을 느리게 하는 반복 횟수 */
  var LEDGER_MIN = 3;
  var LEDGER_MAX = 32;
  var DOC_KEY_MIN = 6;      /* 문서 ID를 직접 넣을 때 `~` 뒤 키의 최소·최대 길이 */
  var DOC_KEY_MAX = 64;

  /* ================================================================ 작은 도구 */
  function isObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
  function clone(v) { return JSON.parse(JSON.stringify(v)); }
  function str(v) { return v == null ? '' : String(v); }

  /* ================================================================ firebaseConfig 파서
     Firebase 콘솔은 아래 모양을 그대로 복사해 줍니다.
       const firebaseConfig = {
         apiKey: "AIza…",
         authDomain: "soso-home.firebaseapp.com",
         projectId: "soso-home",
         storageBucket: "soso-home.firebasestorage.app",
         messagingSenderId: "1234567890",
         appId: "1:1234567890:web:abcdef"
       };
     JSON(쌍따옴표) · 작은따옴표 · 따옴표 없는 키 · 주석 · 끝 쉼표 · initializeApp(...) 감싼 형태까지 받습니다.
  */

  /* 문자열 안의 //, /* 는 건드리지 않고 주석만 지웁니다. */
  function stripComments(src) {
    var out = '', i = 0, n = src.length, q = '';
    while (i < n) {
      var c = src.charAt(i), d = src.charAt(i + 1);
      if (q) {
        out += c;
        if (c === '\\') { out += d || ''; i += 2; continue; }
        if (c === q) q = '';
        i++;
        continue;
      }
      if (c === '"' || c === "'" || c === '`') { q = c; out += c; i++; continue; }
      if (c === '/' && d === '/') { while (i < n && src.charAt(i) !== '\n') i++; continue; }
      if (c === '/' && d === '*') {
        i += 2;
        while (i < n && !(src.charAt(i) === '*' && src.charAt(i + 1) === '/')) i++;
        i += 2;
        continue;
      }
      out += c;
      i++;
    }
    return out;
  }

  /* 작은따옴표 문자열을 큰따옴표로 (내부 " 는 이스케이프) */
  function normalizeQuotes(src) {
    var out = '', i = 0, n = src.length, q = '';
    while (i < n) {
      var c = src.charAt(i);
      if (q === '"') {
        out += c;
        if (c === '\\') { out += src.charAt(i + 1) || ''; i += 2; continue; }
        if (c === '"') q = '';
        i++;
        continue;
      }
      if (c === '"') { q = '"'; out += c; i++; continue; }
      if (c === "'") {
        /* 여는 작은따옴표 → " */
        out += '"';
        i++;
        var buf = '';
        while (i < n) {
          var ch = src.charAt(i);
          if (ch === '\\') { buf += src.charAt(i + 1) || ''; i += 2; continue; }
          if (ch === "'") { i++; break; }
          if (ch === '"') { buf += '\\"'; i++; continue; }
          buf += ch;
          i++;
        }
        out += buf + '"';
        continue;
      }
      out += c;
      i++;
    }
    return out;
  }

  /* 첫 { 부터 짝이 맞는 } 까지 (문자열 무시) */
  function firstObject(src) {
    var start = src.indexOf('{');
    if (start < 0) return null;
    var depth = 0, q = '', i = start, n = src.length;
    for (; i < n; i++) {
      var c = src.charAt(i);
      if (q) {
        if (c === '\\') { i++; continue; }
        if (c === q) q = '';
        continue;
      }
      if (c === '"' || c === "'" || c === '`') { q = c; continue; }
      if (c === '{') depth++;
      else if (c === '}') {
        depth--;
        if (depth === 0) return src.slice(start, i + 1);
      }
    }
    return null;
  }

  /* "{ apiKey: 'x' }" → JSON 문자열 */
  function toJson(src) {
    var s = stripComments(src);
    s = firstObject(s) || s;
    s = normalizeQuotes(s);
    s = s.replace(/([{,]\s*)([A-Za-z_$][A-Za-z0-9_$]*)\s*:/g, '$1"$2":');
    s = s.replace(/,(\s*[}\]])/g, '$1');
    return s.trim();
  }

  function pickConfig(obj) {
    var out = {};
    CONFIG_KEYS.forEach(function (k) {
      if (obj[k] != null && typeof obj[k] === 'string' && obj[k].trim()) out[k] = obj[k].trim();
    });
    return out;
  }

  /* key: value 줄만 붙여넣은 경우 (콘솔을 한 줄씩 옮겼을 때) */
  function parseKeyValueLines(src) {
    var out = {}, hit = 0;
    String(src).split(/\r?\n/).forEach(function (line) {
      var m = line.match(/^\s*["']?([A-Za-z][A-Za-z0-9_]*)["']?\s*[:=]\s*["']?([^"',]+?)["']?\s*,?\s*$/);
      if (!m) return;
      if (CONFIG_KEYS.indexOf(m[1]) < 0) return;
      out[m[1]] = m[2].trim();
      hit++;
    });
    return hit ? out : null;
  }

  function missingConfigKeys(cfg) {
    var c = cfg || {};
    return REQUIRED_KEYS.filter(function (k) { return !c[k]; });
  }

  function defaultFirebaseConfig() { return pickConfig(DEFAULT_FIREBASE_CONFIG); }

  /**
   * 실제로 쓸 firebaseConfig 를 고릅니다.
   *   source 'saved'   : 붙여넣어 저장해 둔 설정 (기본값보다 우선)
   *   source 'default' : 아무것도 없음 → 내장 기본 soso-home 설정
   *   source 'partial' : 일부만 붙여넣음 → missing 에 빠진 키를 담아 안내
   */
  function resolveConfig(cfg) {
    var c = pickConfig(cfg || {});
    if (!Object.keys(c).length) return { config: defaultFirebaseConfig(), source: 'default', missing: [] };
    var miss = missingConfigKeys(c);
    if (miss.length) return { config: c, source: 'partial', missing: miss };
    return { config: c, source: 'saved', missing: [] };
  }

  /**
   * 가계부 공유 ID 칸에 문서 ID를 통째로(`soso-home~0123456789abcdef`) 넣은 경우를 읽습니다.
   * `~` 가 없으면 null(기존처럼 공유 ID + 비밀번호 방식).
   * → { ok:true, docId, ledgerId } | { ok:false, error } | null
   */
  function parseDocIdInput(raw) {
    var s = str(raw).replace(/\s+/g, '');
    if (s.indexOf('~') < 0) return null;
    var at = s.indexOf('~');
    var head = s.slice(0, at), key = s.slice(at + 1);
    if (!head || !key) return { ok: false, error: '문서 ID는 “공유 ID~키” 모양이어야 해요. (예: soso-home~0123456789abcdef)' };
    if (!/^[A-Za-z0-9_-]+$/.test(head)) return { ok: false, error: '문서 ID 앞부분(공유 ID)은 영문·숫자·-·_ 만 쓸 수 있어요.' };
    if (!/^[A-Za-z0-9_-]+$/.test(key)) return { ok: false, error: '문서 ID 뒷부분(키)은 영문·숫자만 쓸 수 있어요.' };
    var base = normalizeLedgerId(head);
    if (base.length < LEDGER_MIN) return { ok: false, error: '문서 ID 앞부분(공유 ID)은 3자 이상이어야 해요. (예: soso-home)' };
    if (key.length < DOC_KEY_MIN || key.length > DOC_KEY_MAX) return { ok: false, error: '문서 ID 뒷부분(키) 길이를 확인해 주세요. (6~64자)' };
    return { ok: true, docId: s, ledgerId: base };
  }

  /**
   * 붙여넣은 코드/JSON → { ok, config, missing, source, error }
   * error 는 사용자가 바로 읽을 수 있는 한국어 문장입니다.
   */
  function parseFirebaseConfig(text) {
    var raw = str(text);
    if (!raw.trim()) return { ok: false, config: {}, missing: REQUIRED_KEYS.slice(), error: 'firebaseConfig 내용을 붙여넣어 주세요.' };

    /* 1) JSON 그대로 */
    try {
      var direct = JSON.parse(raw.trim());
      if (isObj(direct)) {
        var cfg0 = pickConfig(direct);
        var miss0 = missingConfigKeys(cfg0);
        return {
          ok: miss0.length === 0, config: cfg0, missing: miss0, source: 'json',
          error: miss0.length ? missingMessage(miss0) : ''
        };
      }
    } catch (e) { /* 다음 방법으로 */ }

    /* 2) JS 객체 리터럴 */
    try {
      var jsonText = toJson(raw);
      var obj = JSON.parse(jsonText);
      if (isObj(obj)) {
        var cfg = pickConfig(obj);
        var miss = missingConfigKeys(cfg);
        return {
          ok: miss.length === 0, config: cfg, missing: miss, source: 'js',
          error: miss.length ? missingMessage(miss) : ''
        };
      }
    } catch (e2) { /* 다음 방법으로 */ }

    /* 3) key: value 줄 */
    var lines = parseKeyValueLines(raw);
    if (lines) {
      var cfg2 = pickConfig(lines);
      var miss2 = missingConfigKeys(cfg2);
      return {
        ok: miss2.length === 0, config: cfg2, missing: miss2, source: 'lines',
        error: miss2.length ? missingMessage(miss2) : ''
      };
    }

    return {
      ok: false, config: {}, missing: REQUIRED_KEYS.slice(), source: '',
      error: '코드를 읽지 못했어요. Firebase 콘솔의 “내 앱” → “SDK 설정 및 구성”에서 firebaseConfig 블록을 통째로 복사해 붙여넣어 주세요.'
    };
  }

  function missingMessage(miss) {
    var names = { apiKey: 'apiKey', projectId: 'projectId', appId: 'appId' };
    return '설정에 ' + miss.map(function (k) { return names[k] || k; }).join(', ') + ' 값이 빠졌습니다. 웹 앱 구성(firebaseConfig)을 다시 복사해 주세요.';
  }

  /* ================================================================ 공유 공간 ID · 경로 */
  function normalizeLedgerId(raw) {
    return str(raw).toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/-{2,}/g, '-')
      .replace(/^[-_]+|[-_]+$/g, '')
      .slice(0, LEDGER_MAX);
  }

  function hex8(n) {
    var s = (n >>> 0).toString(16);
    while (s.length < 8) s = '0' + s;
    return s;
  }

  /**
   * 연결 비밀번호 → 문서 경로 키(16자리 16진수).
   * 비밀번호 원문은 저장하지도, 전송하지도 않습니다. 같은 비밀번호면 어느 기기에서나 같은 값이 나옵니다.
   * (암호학적 보안이 아니라 "경로를 모르면 못 찾는다" 방식이라 최소 8자를 요구합니다)
   */
  function hashKey(pin, salt, rounds) {
    var s = 'soso-ledger|' + str(salt) + '|' + str(pin);
    var r = rounds == null ? HASH_ROUNDS : rounds;
    var h1 = 0x811c9dc5, h2 = 0x85ebca6b;
    for (var k = 0; k < r; k++) {
      for (var i = 0; i < s.length; i++) {
        var c = s.charCodeAt(i) + k;
        h1 ^= c;
        h1 = (h1 + ((h1 << 1) + (h1 << 4) + (h1 << 7) + (h1 << 8) + (h1 << 24))) >>> 0;
        h2 = (h2 ^ c) >>> 0;
        h2 = (h2 + ((h2 << 5) + (h2 << 9) + (h2 << 13))) >>> 0;
        h2 = ((h2 << 7) | (h2 >>> 25)) >>> 0;
      }
      h2 = (h2 + (h1 >>> 3)) >>> 0;
    }
    return hex8(h1) + hex8(h2);
  }

  function buildDocId(ledgerId, pin) {
    var base = normalizeLedgerId(ledgerId);
    if (!base) return '';
    if (!pin) return base;
    return base + '~' + hashKey(pin, base).slice(0, 16);
  }

  function docPath(docId) { return COLLECTION + '/' + docId; }

  /* 연결 전 점검: 설정·공유 ID·비밀번호를 한 번에 봅니다.
     - 설정이 비어 있으면 내장 기본(soso-home) 설정으로 통과합니다.
     - 공유 ID 칸에 `soso-home~키` 처럼 문서 ID를 통째로 넣으면 비밀번호 없이 그 문서로 연결합니다. */
  function validateConnection(input) {
    var o = input || {};
    var errors = [];
    var resolved = resolveConfig(o.config);
    if (resolved.missing.length) errors.push({ code: 'config', message: missingMessage(resolved.missing) });

    var direct = parseDocIdInput(o.ledgerId);
    var base = '', pin = '', docId = '', isDirect = false;
    if (direct) {
      if (!direct.ok) {
        errors.push({ code: 'doc_id', message: direct.error });
      } else {
        base = direct.ledgerId;
        docId = direct.docId;      /* 비밀번호 없이 입력한 문서 ID 그대로 */
        isDirect = true;
      }
    } else {
      base = normalizeLedgerId(o.ledgerId);
      if (!base) {
        errors.push({ code: 'ledger_id', message: '가계부 공유 ID를 영문·숫자 3~32자로 정해 주세요. (예: soso-home)' });
      } else if (base.length < LEDGER_MIN) {
        errors.push({ code: 'ledger_id', message: '공유 ID는 3자 이상이어야 해요. (예: soso-home)' });
      }
      pin = str(o.pin);
      if (pin && pin.length < PIN_MIN) {
        errors.push({ code: 'pin_short', message: '연결 비밀번호는 8자 이상으로 정해 주세요. 폰에서 같은 값을 입력하면 같은 가계부에 연결됩니다.' });
      }
      docId = base ? buildDocId(base, pin) : '';
    }

    return {
      ok: errors.length === 0 && !!docId,
      errors: errors,
      config: resolved.config,
      configSource: resolved.source,
      ledgerId: base,
      directDoc: isDirect,
      pinHash: (pin && base) ? hashKey(pin, base).slice(0, 16) : '',
      docId: errors.length ? '' : docId
    };
  }

  /* 연결 전에 보여줄 보안 규칙 — 이 문서 하나만 열고 나머지는 모두 닫습니다. */
  function rulesText(docId) {
    var id = str(docId).replace(/'/g, '');
    return [
      "rules_version = '2';",
      'service cloud.firestore {',
      '  match /databases/{database}/documents {',
      "    match /" + COLLECTION + "/{docId} {",
      "      allow read, write: if docId == '" + id + "';",
      '    }',
      '    match /{document=**} {',
      '      allow read, write: if false;',
      '    }',
      '  }',
      '}'
    ].join('\n');
  }

  /* 무료 DB 만들기 요약 — 설정 모달 접이식 안내와 보고서가 같은 문장을 씁니다. */
  function setupSteps() {
    return [
      'console.firebase.google.com 접속 → 프로젝트 만들기(이름은 아무거나, 예: soso-home)',
      '왼쪽 “빌드 → Firestore Database” → 데이터베이스 만들기 → 위치 asia-northeast3(서울) → 프로덕션 모드',
      '프로젝트 설정(⚙) → 내 앱 → 웹(</>) 앱 등록 → “SDK 설정 및 구성”의 firebaseConfig 복사',
      '같은 화면의 Firestore “규칙” 탭에 아래 보안 규칙을 붙여넣고 게시',
      '이 앱 설정 → 클라우드 동기화에 공유 ID·비밀번호를 넣고 “연결” (firebaseConfig 칸은 비워 두어도 기본 내장 설정으로 연결됩니다)'
    ];
  }

  /* ================================================================ 상태 요약 · 병합 판단 */
  function summarizeState(state) {
    var s = state || {};
    var months = s.months || {};
    var keys = Object.keys(months).sort();
    var txs = 0, fixed = 0, fixedActual = 0, assets = 0, salary = 0;
    keys.forEach(function (k) {
      var m = months[k] || {};
      txs += (m.txs || []).length;
      (m.fixedGroups || []).forEach(function (g) {
        (g.items || []).forEach(function (it) {
          fixed++;
          if (Number(it.actual) > 0) fixedActual++;
        });
      });
      var a = m.assets || {};
      if (Number(a.deposit) || Number(a.savings) || Number(a.invest) || Number(a.debt)) assets++;
      if (Number(m.salary) > 0) salary++;
    });
    var accounts = (s.accounts || []).length;
    var entries = (s.accounts || []).reduce(function (n, a) { return n + ((a.entries || []).length); }, 0);
    return {
      months: keys.length,
      monthKeys: keys,
      lastYM: keys.length ? keys[keys.length - 1] : '',
      txs: txs,
      fixedItems: fixed,
      fixedActual: fixedActual,
      assets: assets,
      salary: salary,
      accounts: accounts,
      entries: entries,
      hasData: txs > 0 || fixedActual > 0 || entries > 0 || assets > 0
    };
  }

  /* 동기화에 의미 있는 부분만 비교(연결 정보·기기별 값 제외) */
  function comparable(state) {
    var s = state || {};
    var core = root.SosoCore;
    var settings = Object.assign({}, s.settings || {});
    delete settings.cloud;
    delete settings.geminiKey;
    /* 기기 내부 마이그레이션 표시 — 비교에는 넣지 않습니다 */
    delete settings.catV19;
    /* 카테고리 관리(v1.6.15) 이전에 올린 클라우드 기록에는 카테고리 목록이 없습니다.
       그때는 기본 목록(구독 포함)을 쓰던 것과 같은 상태라, 없으면 기본 목록으로 보고 비교합니다.
       사용자가 카테고리를 추가·삭제하면 그때부터 값이 달라져 정상적으로 다른 기록이 됩니다. */
    settings.expenseCategories = normalizedCategoryList(settings.expenseCategories, defaultCategories('expense'));
    settings.incomeCategories = normalizedCategoryList(settings.incomeCategories, defaultCategories('income'));
    var lbRaw = settings.livingBudget;
    delete settings.livingBudget;
    if (core && core.normalizeLivingBudget) {
      settings.livingBudget = core.normalizeLivingBudget(lbRaw);
    }
    /* 주택자금 목표(v1.9.0) — 없던 기록도 기본값(0)으로 보고 같게 비교합니다 */
    if (core && core.normalizeHousingGoal) {
      settings.housingGoal = core.normalizeHousingGoal(settings.housingGoal);
    }
    /* 앱 잠금이 없던 시절(v1.6.3 이전)에 올린 클라우드 기록도 ‘잠금은 꺼짐’으로 보고
       같은 내용인지 비교합니다 — 잠금을 추가했다는 이유로 다르다고 판단하지 않도록. */
    var lock = settings.lock || {};
    delete settings.lock;
    settings.lock = {
      enabled: !!lock.enabled && !!lock.pinHash,
      pinHash: String(lock.pinHash || ''),
      setAt: Number(lock.setAt) || 0
    };
    /* 카드별 청구일이 없던 시절(v1.6.4 이전)에 올린 클라우드 기록도 ‘청구일 미설정’으로 보고
       같은 내용인지 비교합니다 — 청구일 칸을 추가했다는 이유로 다르다고 판단하지 않도록.
       기본 4개 카드 말고 설정에서 직접 추가한 카드도 값까지 맞춰 비교합니다.
       추가한 카드는 이름 순으로 넣어, 기기마다 저장 순서가 달라도 같은 내용으로 판단합니다. */
    var billing = (settings.cardBillingDays && typeof settings.cardBillingDays === 'object') ? settings.cardBillingDays : {};
    delete settings.cardBillingDays;
    var billDays = {};
    var billDay = function (v) {
      var d = Math.round(Number(v));
      return (d >= 1 && d <= 31) ? d : null;
    };
    var extra = {};
    Object.keys(billing).forEach(function (key) {
      var name = String(key).replace(/\s+/g, '').replace(/[<>"'`\\]/g, '');
      if (!name) return;
      if (extra[name] == null) extra[name] = billing[key];
    });
    ['국민카드', '현대카드', '롯데카드', '신한카드'].forEach(function (card) {
      billDays[card] = billDay(billing[card]);
      delete extra[card];
    });
    Object.keys(extra).sort().forEach(function (name) {
      billDays[name] = billDay(extra[name]);
    });
    settings.cardBillingDays = billDays;
    /* 설정 칸의 순서는 저장 시점마다 달라질 수 있어(정리·이전으로 키가 다시 붙는 경우) 이름 순으로 맞춰 비교합니다. */
    var sortedSettings = {};
    Object.keys(settings).sort().forEach(function (k) { sortedSettings[k] = settings[k]; });
    settings = sortedSettings;
    /* 계좌 구분(kind)이 없던 시절(v1.6.6 이전)에 올린 클라우드 기록은 '통장'으로 보고 비교합니다 —
       구분 칸을 추가했다는 이유로 다르다고 판단하지 않도록.
       카드의 연결 통장·청구할인·선결제(v1.7.0)는 값이 있을 때만 넣어, 없던 기록과도 같게 비교합니다. */
    var accounts = (Array.isArray(s.accounts) ? s.accounts : []).map(function (a) {
      var o = a || {};
      var out = {
        id: o.id,
        name: o.name,
        kind: o.kind === 'card' ? 'card' : 'bank',
        opening: o.opening,
        color: o.color,
        entries: o.entries || []
      };
      var core0 = root.SosoCore;
      if (o.linkedBankId) out.linkedBankId = String(o.linkedBankId);
      /* v1.9.0 계좌 옵션 — 없던 기록은 기본값으로 보고, 기본과 다를 때만 비교에 넣습니다 */
      if (o.openingDate && /^\d{4}-\d{2}-\d{2}$/.test(String(o.openingDate))) out.openingDate = String(o.openingDate);
      if (o.isLoan) out.isLoan = true;
      var incSavDefault = (core0 && core0.defaultAccountIncludeInSavings) ? core0.defaultAccountIncludeInSavings(o.name) : false;
      var incSav = (typeof o.includeInSavings === 'boolean') ? o.includeInSavings : incSavDefault;
      if (incSav !== incSavDefault) out.includeInSavings = incSav;
      var adj = (core0 && core0.normalizeAdjustments) ? core0.normalizeAdjustments(o.adjustments) : [];
      if (adj.length) {
        out.adjustments = adj.map(function (x) { return { id: x.id, ym: x.ym, amount: x.amount, memo: x.memo }; })
          .sort(function (x, y) { return String(x.id).localeCompare(String(y.id)); });
      }
      var pre = (core0 && core0.normalizePrepayments) ? core0.normalizePrepayments(o.prepayments) : [];
      if (pre.length) {
        out.prepayments = pre.map(function (x) { return { id: x.id, date: x.date, bankId: x.bankId, amount: x.amount, memo: x.memo }; })
          .sort(function (x, y) { return String(x.id).localeCompare(String(y.id)); });
      }
      return out;
    });
    /* 매달 반복 이체(v1.7.1) — 규칙은 state.recurringTransfers, 달별 예정 줄은 month.transferPlans 입니다.
       없던 기록(예전 버전이 올린 문서)과도 같게 비교하려고 빈 목록은 넣지 않고, 순서가 달라도
       같은 내용이 되도록 id 순으로 정렬합니다. */
    var months = {};
    var src = (s.months && typeof s.months === 'object') ? s.months : {};
    Object.keys(src).forEach(function (k) {
      var m = src[k] || {};
      months[k] = {
        ym: m.ym || k,
        salary: Number(m.salary) || 0,
        fixedGroups: m.fixedGroups || [],
        txs: m.txs || [],
        assets: m.assets || { deposit: 0, savings: 0, invest: 0, debt: 0 }
      };
      var plans = (core && core.normalizeTransferPlans) ? core.normalizeTransferPlans(m.transferPlans) : [];
      if (plans.length) {
        months[k].transferPlans = plans.map(function (p) {
          var po = {
            id: p.id, ruleId: p.ruleId, from: p.from, to: p.to, date: p.date,
            amount: p.amount, memo: p.memo, status: p.status, txId: p.txId,
            includeInSavings: !!p.includeInSavings,
            edited: !!p.edited
          };
          if (p.auto) po.auto = true;
          if (p.linkedTxId) po.linkedTxId = p.linkedTxId;
          return po;
        }).sort(function (x, y) { return String(x.id).localeCompare(String(y.id)); });
      }
    });
    var rules = (core && core.normalizeRecurringTransfers) ? core.normalizeRecurringTransfers(s.recurringTransfers) : [];
    var recurring = rules.map(function (r) {
      return {
        id: r.id, from: r.from, to: r.to, amount: r.amount, memo: r.memo,
        day: r.day, startYm: r.startYm, active: r.active !== false,
        includeInSavings: !!r.includeInSavings
      };
    }).sort(function (x, y) { return String(x.id).localeCompare(String(y.id)); });
    return JSON.stringify({
      theme: s.theme, settings: settings, months: months, accounts: accounts,
      recurringTransfers: recurring
    });
  }

  function sameData(a, b) { return comparable(a) === comparable(b); }

  /* 카테고리 목록 비교용 — 앱이 없던 시점의 기본 목록(core.js 와 같은 값) */
  var FALLBACK_EXPENSE_CATEGORIES = [
    '식비', '생필품', '교통', '주거·공과금', '통신', '교육', '의료',
    '보험', '여가', '의류·미용', '경조사', '자녀', '저축', '구독', '기타'
  ];
  var FALLBACK_INCOME_CATEGORIES = ['급여', '부수입', '이자', '기타수입'];

  function defaultCategories(kind) {
    var core = root.SosoCore;
    if (kind === 'income') {
      return (core && core.defaultIncomeCategories) ? core.defaultIncomeCategories() : FALLBACK_INCOME_CATEGORIES.slice();
    }
    return (core && core.defaultExpenseCategories) ? core.defaultExpenseCategories() : FALLBACK_EXPENSE_CATEGORIES.slice();
  }

  /* 이름을 다듬고 중복을 빼 비교합니다. 값이 비어 있으면 기본 목록으로 봅니다. */
  function normalizedCategoryList(raw, fallback) {
    if (!Array.isArray(raw) || !raw.length) return fallback.slice();
    var out = [];
    raw.forEach(function (v) {
      var n = String(v == null ? '' : v).replace(/[<>"'`\\]/g, '').replace(/\s+/g, ' ').trim();
      if (!n || out.indexOf(n) >= 0) return;
      out.push(n);
    });
    return out.length ? out : fallback.slice();
  }

  /* 아직 아무것도 건드리지 않은 예시 데이터인지 (폰을 처음 열었을 때) */
  function looksUntouchedSample(state, sample) {
    if (!sample) return false;
    var a = state || {}, b = sample || {};
    return JSON.stringify({ months: a.months || {}, accounts: a.accounts || [] }) ===
      JSON.stringify({ months: b.months || {}, accounts: b.accounts || [] });
  }

  function isRemoteEmpty(doc) {
    if (!doc || !doc.state) return true;
    return !summarizeState(doc.state).hasData;
  }

  /**
   * 연결 직후 어떻게 할지 결정합니다. 기본은 “더 최근에 저장된 쪽”이 이깁니다.
   *   upload   : 클라우드가 비었거나, 이 기기가 더 최근에 저장됨(newest-local)
   *   download : 이 기기에 의미 있는 기록이 없거나, 클라우드가 더 최근에 저장됨(newest-cloud)
   *   same     : 이미 같은 내용 → 그냥 실시간 감시만 시작
   *   choose   : opts.manual === true 일 때만(설정의 “기록 직접 비교”) 사용자가 고른다
   *
   * localAt = 이 기기가 마지막으로 “사용자가 바꾼 기록”을 저장한 시각(ms).
   *            앱이 스스로 만든 빈 달·예시 데이터는 여기에 넣지 않습니다(0 = 기록 없음).
   */
  function planMerge(localState, remoteDoc, opts) {
    var o = opts || {};
    var localSum = summarizeState(localState);
    if (!remoteDoc || !remoteDoc.state) return { action: 'upload', reason: 'empty-cloud', local: localSum, remote: null };
    var remoteSum = summarizeState(remoteDoc.state);
    var remoteAt = Number(remoteDoc.updatedAt) || 0;
    var localAt = Number(o.localAt) || 0;
    var meta = { remoteUpdatedAt: remoteAt, remoteUpdatedBy: str(remoteDoc.updatedBy), localAt: localAt };
    var out;
    if (isRemoteEmpty(remoteDoc)) {
      out = { action: 'upload', reason: 'remote-empty', local: localSum, remote: remoteSum };
      return Object.assign(out, meta);
    }
    /* 이 기기에 의미 있는 기록이 없거나, 아직 예시 데이터 그대로 → 클라우드 것을 받는다 */
    if (!localSum.hasData || looksUntouchedSample(localState, o.sample)) {
      out = { action: 'download', reason: 'local-sample', local: localSum, remote: remoteSum };
      return Object.assign(out, meta);
    }
    if (sameData(localState, remoteDoc.state)) {
      out = { action: 'same', reason: 'same', local: localSum, remote: remoteSum };
      return Object.assign(out, meta);
    }
    out = { action: 'choose', reason: 'both-have-data', local: localSum, remote: remoteSum };
    Object.assign(out, meta);
    if (o.manual === true) return out;              /* 사용자가 직접 비교를 눌렀을 때만 모달 */
    if (remoteAt >= localAt) {                       /* 기록 없음(0)이면 클라우드가 이김 */
      out.action = 'download';
      out.reason = 'newest-cloud';
    } else {
      out.action = 'upload';
      out.reason = 'newest-local';
    }
    return out;
  }

  /* 다른 기기 시계가 앞서 있어도 새 변경이 항상 더 큰 값이 되게 합니다 */
  function nextUpdatedAt(now, lastRemoteAt) {
    var n = Number(now) || 0;
    var l = Number(lastRemoteAt) || 0;
    return Math.max(n, l + 1);
  }

  /* 클라우드로 보낼 상태 — 연결 정보와 (선택하지 않으면) Gemini 키는 빼고 보냅니다 */
  function sanitizeStateForCloud(state, includeKeys) {
    var copy = clone(state || {});
    if (copy.settings) {
      delete copy.settings.cloud;
      if (!includeKeys) delete copy.settings.geminiKey;
    }
    return copy;
  }

  function makeDoc(state, opts) {
    var o = opts || {};
    var at = nextUpdatedAt(o.now, o.lastRemoteAt);
    return {
      schema: SCHEMA,
      appVersion: VERSION,
      updatedAt: at,
      updatedBy: str(o.deviceId || 'device'),
      state: sanitizeStateForCloud(state, !!o.includeKeys)
    };
  }

  var STATUS = {
    local: { label: '로컬만 저장', short: '로컬', tone: 'local', hint: '이 기기 브라우저에만 저장하고 있어요' },
    connecting: { label: '연결 중…', short: '연결 중', tone: 'connecting', hint: 'Firebase에 연결하는 중이에요' },
    live: { label: '실시간 동기화 중', short: '동기화', tone: 'live', hint: 'PC·폰에 바로 반영되고 있어요' },
    error: { label: '동기화 오류', short: '오류', tone: 'error', hint: '동기화를 잠시 멈췄어요. 저장은 이 기기에 계속됩니다' }
  };

  function statusInfo(status) { return STATUS[status] || STATUS.local; }

  function describeError(err) {
    if (!err) return '알 수 없는 오류가 났어요';
    var code = str(err.code || '');
    var msg = str(err.message || err);
    if (/permission[-_ ]?denied/i.test(code + ' ' + msg)) {
      return 'Firestore 보안 규칙이 막고 있어요. 설정의 “보안 규칙 복사”를 콘솔 규칙에 붙여넣고 게시했는지 확인해 주세요.';
    }
    if (/unavailable|offline|network/i.test(code + ' ' + msg)) {
      return '네트워크가 끊겼거나 Firestore에 닿지 못했어요. 연결되면 자동으로 다시 시도합니다.';
    }
    if (/not[-_ ]?found|does not exist|database/i.test(code + ' ' + msg)) {
      return 'Firestore 데이터베이스가 아직 없어요. 콘솔에서 “Firestore Database → 데이터베이스 만들기”를 먼저 해 주세요.';
    }
    if (/api[-_ ]?key|invalid[-_ ]?argument|app[-_ ]?id|project/i.test(code + ' ' + msg)) {
      return 'firebaseConfig 값이 맞지 않아요. 콘솔의 구성 값을 다시 복사해 붙여넣어 주세요.';
    }
    if (/unauthenticated/i.test(code + ' ' + msg)) {
      return 'Firestore 규칙이 로그인을 요구하고 있어요. 위 안내의 규칙으로 바꿔 주세요.';
    }
    return '동기화 오류: ' + msg;
  }

  /* ================================================================ 동기화 엔진 (순수 로직)
     transport = { read(): Promise<doc|null>, write(doc): Promise, watch(cb): unsub }
     실제 Firestore 대신 가짜 transport를 넣어 테스트에서 두 기기를 흉내 낼 수 있습니다.
  */
  function createSyncEngine(opts) {
    var o = opts || {};
    var status = 'local', detail = '';
    var lastRemoteAt = 0, lastPushedAt = 0, lastSyncedAt = 0;
    /* 클라우드에서 읽기만 하고 아직 적용하지 않은 문서의 시각.
       “이 기기 데이터로 덮어쓰기”를 골라도 상대보다 큰 updatedAt 으로 써야 다른 기기가 받아 갑니다. */
    var seenRemoteAt = 0;
    var applying = 0, stopped = true, timer = null, unsub = null, token = 0;
    var lastPushedSignature = '';
    var remoteDoc = null;

    var timers = o.timers || {
      set: function (fn, ms) {
        if (typeof setTimeout === 'function') return setTimeout(fn, ms);
        return Promise.resolve().then(fn);
      },
      clear: function (id) { if (typeof clearTimeout === 'function') clearTimeout(id); }
    };

    function setStatus(s, d) {
      if (status === s && detail === (d || '')) return;
      status = s;
      detail = d || '';
      if (o.onStatus) o.onStatus(status, detail);
    }
    function isApplying() { return applying > 0; }
    function getStatus() { return { status: status, detail: detail, lastSyncedAt: lastSyncedAt, lastRemoteAt: lastRemoteAt }; }
    function localChangedAt() { return o.getLocalAt ? (Number(o.getLocalAt()) || 0) : 0; }

    function signature(state) { return JSON.stringify(sanitizeStateForCloud(state, !!(o.includeKeys && o.includeKeys()))); }

    function makeNextDoc(force) {
      var at = nextUpdatedAt(o.now ? o.now() : Date.now(), Math.max(lastRemoteAt, seenRemoteAt));
      var state = sanitizeStateForCloud(o.getState(), !!(o.includeKeys && o.includeKeys()));
      return { at: at, doc: { schema: SCHEMA, appVersion: VERSION, updatedAt: at, updatedBy: str(o.deviceId || 'device'), state: state } };
    }

    function push(reason, force) {
      if (stopped || applying) return Promise.resolve({ ok: false, skipped: 'not-connected' });
      var sig = signature(o.getState());
      if (!force && reason === 'local-change' && sig === lastPushedSignature) {
        return Promise.resolve({ ok: false, skipped: 'unchanged' });
      }
      var made = makeNextDoc(force);
      lastPushedAt = made.at;
      if (made.at > seenRemoteAt) seenRemoteAt = made.at;
      return Promise.resolve()
        .then(function () { return o.transport.write(made.doc); })
        .then(function () {
          lastPushedSignature = sig;
          lastSyncedAt = made.at;
          setStatus('live');
          if (o.onSynced) o.onSynced('push', made.at);
          return { ok: true, updatedAt: made.at, reason: reason };
        })
        .catch(function (err) {
          setStatus('error', describeError(err));
          if (o.onError) o.onError(err);
          return { ok: false, error: describeError(err) };
        });
    }

    function schedule(ms) {
      if (stopped || applying) return;
      var my = ++token;
      timers.clear(timer);
      timer = timers.set(function () {
        if (my !== token) return;
        push('local-change');
      }, ms == null ? 800 : ms);
    }

    /* 원격 스냅샷 수신 — 여기서 절대 다시 push 하지 않습니다(무한 루프 방지의 핵심) */
    function handleRemote(doc, force) {
      if (stopped || !doc || !doc.state) return false;
      var at = Number(doc.updatedAt) || 0;
      if (at && at <= lastRemoteAt && !force) return false;    /* 이미 처리한 스냅샷 */
      if (!at) at = lastRemoteAt + 1;
      if (at > lastRemoteAt) lastRemoteAt = at;
      if (at > seenRemoteAt) seenRemoteAt = at;
      remoteDoc = doc;
      var mine = str(doc.updatedBy) === str(o.deviceId || 'device');
      if (mine && at === lastPushedAt) {                        /* 내가 방금 쓴 것의 메아리 */
        lastSyncedAt = at;
        setStatus('live');
        if (o.onSynced) o.onSynced('echo', at);
        return false;
      }
      applying++;
      try {
        var next = clone(doc.state);
        if (o.mergeLocal) next = o.mergeLocal(next, o.getState()) || next;
        o.setState(next, { remote: true, updatedAt: at, updatedBy: str(doc.updatedBy) });
        lastPushedSignature = signature(o.getState());
        lastSyncedAt = at;
      } catch (e) {
        setStatus('error', '받은 데이터를 적용하지 못했어요: ' + (e && e.message ? e.message : e));
        if (o.onError) o.onError(e);
        return false;
      } finally {
        applying--;
      }
      setStatus('live');
      if (o.onSynced) o.onSynced('pull', at);
      if (o.onRemote) o.onRemote(doc);
      return true;
    }

    function startWatch() {
      if (unsub || !o.transport.watch) return;
      unsub = o.transport.watch(function (doc) { handleRemote(doc); });
    }

    function connect(opt) {
      var p = opt || {};
      stopped = false;
      setStatus('connecting');
      token++;
      return Promise.resolve()
        .then(function () { return o.transport.read(); })
        .then(function (doc) {
          remoteDoc = doc || null;
          if (doc && doc.updatedAt) seenRemoteAt = Math.max(seenRemoteAt, Number(doc.updatedAt) || 0);
          var plan = planMerge(o.getState(), doc, {
            sample: o.sample ? o.sample() : null,
            localAt: localChangedAt(),
            manual: p.manual === true
          });
          if (p.choice === 'cloud') return resolveChoice('cloud', doc);
          if (p.choice === 'local') return resolveChoice('local', doc);
          /* 자동으로 한쪽을 덮어쓰기 전에 앱이 직전 기록을 백업할 수 있게 알립니다 */
          if (plan.reason === 'newest-cloud' || plan.reason === 'newest-local') {
            if (o.onAutoMerge) {
              try { o.onAutoMerge(plan, doc); } catch (e) { /* 백업 실패해도 동기화는 계속 */ }
            }
          }
          if (plan.action === 'upload') {
            return push('init', true).then(function (r) { startWatch(); return { ok: r.ok, plan: plan, pushed: r }; });
          }
          if (plan.action === 'download') {
            handleRemote(doc);
            startWatch();
            return { ok: true, plan: plan, applied: true };
          }
          if (plan.action === 'same') {
            lastRemoteAt = Math.max(lastRemoteAt, Number(doc.updatedAt) || 0);
            lastPushedSignature = signature(o.getState());
            startWatch();
            setStatus('live');
            return { ok: true, plan: plan };
          }
          /* choose — 앱이 확인 창을 띄웁니다 */
          return { ok: true, needsChoice: true, plan: plan, remote: doc };
        })
        .catch(function (err) {
          setStatus('error', describeError(err));
          if (o.onError) o.onError(err);
          return { ok: false, error: describeError(err) };
        });
    }

    function resolveChoice(kind, doc) {
      var target = doc || remoteDoc;
      if (kind === 'cloud') {
        if (target && target.state) handleRemote(target);
        startWatch();
        setStatus('live');
        return Promise.resolve({ ok: true, choice: 'cloud' });
      }
      return push('overwrite', true).then(function (r) {
        startWatch();
        return { ok: r.ok, choice: 'local', pushed: r };
      });
    }

    function stop() {
      stopped = true;
      token++;
      timers.clear(timer);
      if (unsub) { try { unsub(); } catch (e) { /* 이미 닫힘 */ } }
      unsub = null;
      setStatus('local');
    }

    /* 설정의 “기록 직접 비교” — 읽기만 하고 아무것도 바꾸지 않습니다. manual 계획이라 다르면 choose가 나옵니다 */
    function compare() {
      return Promise.resolve()
        .then(function () { return o.transport.read(); })
        .then(function (doc) {
          remoteDoc = doc || null;
          if (doc && doc.updatedAt) seenRemoteAt = Math.max(seenRemoteAt, Number(doc.updatedAt) || 0);
          var plan = planMerge(o.getState(), doc, {
            sample: o.sample ? o.sample() : null,
            localAt: localChangedAt(),
            manual: true
          });
          return { ok: true, plan: plan, remote: doc || null };
        })
        .catch(function (err) {
          return { ok: false, error: describeError(err), plan: null, remote: null };
        });
    }

    /* 수동으로 클라우드 내용을 당겨오기 (설정의 “클라우드에서 가져오기”) */
    function pull() {
      if (stopped) return Promise.resolve({ ok: false, error: '먼저 클라우드에 연결해 주세요' });
      return Promise.resolve()
        .then(function () { return o.transport.read(); })
        .then(function (doc) {
          if (!doc || !doc.state) return { ok: false, error: '클라우드에 저장된 기록이 없어요' };
          var applied = handleRemote(doc, true);
          return { ok: true, applied: applied };
        })
        .catch(function (err) {
          setStatus('error', describeError(err));
          if (o.onError) o.onError(err);
          return { ok: false, error: describeError(err) };
        });
    }

    return {
      connect: connect,
      resolveChoice: resolveChoice,
      push: push,
      pull: pull,
      compare: compare,
      schedule: schedule,
      handleRemote: handleRemote,
      stop: stop,
      isApplying: isApplying,
      getStatus: getStatus,
      lastRemoteAt: function () { return lastRemoteAt; },
      lastRemoteDoc: function () { return remoteDoc; }
    };
  }

  /* ================================================================ Firebase 클라이언트 */
  var sdkPromise = null;

  /* 동적 import — 이 파일이 일반 스크립트로 로드되어도 되도록 Function 생성자로 감쌉니다 */
  function dynamicImport(url) {
    return new Function('u', 'return import(u);')(url);
  }

  function loadSdk() {
    if (!sdkPromise) {
      sdkPromise = Promise.all([
        dynamicImport(CDN + '/firebase-app.js'),
        dynamicImport(CDN + '/firebase-firestore.js')
      ]).then(function (mods) { return { app: mods[0], store: mods[1] }; });
      sdkPromise.catch(function () { sdkPromise = null; });
    }
    return sdkPromise;
  }

  /**
   * Firestore transport — 엔진이 쓰는 read/write/watch를 실제 SDK로 구현합니다.
   * 같은 projectId를 여러 번 initializeApp 하면 오류가 나므로 앱 이름을 고정해 재사용합니다.
   */
  function createFirebaseTransport(config, docId, opts) {
    var o = opts || {};
    var mods = null, ref = null, appName = 'soso-' + str(config && config.projectId || 'app');
    function setup() {
      if (ref) return Promise.resolve(ref);
      return loadSdk().then(function (m) {
        mods = m;
        var app;
        try { app = m.app.getApp(appName); }
        catch (e) { app = m.app.initializeApp(config, appName); }
        var db = m.store.getFirestore(app);
        ref = m.store.doc(db, COLLECTION, docId);
        return ref;
      });
    }
    return {
      setup: setup,
      read: function () {
        return setup().then(function (r) {
          return mods.store.getDoc(r).then(function (snap) { return snap.exists() ? snap.data() : null; });
        });
      },
      write: function (data) {
        return setup().then(function (r) { return mods.store.setDoc(r, data); });
      },
      watch: function (cb) {
        var closed = false, unsub = function () {};
        setup().then(function (r) {
          if (closed) return;
          unsub = mods.store.onSnapshot(r, function (snap) {
            if (closed || !snap.exists()) return;
            if (snap.metadata && snap.metadata.hasPendingWrites) return; /* 내가 쓴 것의 로컬 에코는 건너뜀 */
            cb(snap.data());
          }, function (err) {
            if (o.onError) o.onError(err);
          });
        }).catch(function (err) { if (o.onError) o.onError(err); });
        return function () { closed = true; try { unsub(); } catch (e) { /* noop */ } };
      }
    };
  }

  var API = {
    VERSION: VERSION,
    DEFAULT_FIREBASE_CONFIG: DEFAULT_FIREBASE_CONFIG,
    SCHEMA: SCHEMA,
    SDK_VERSION: SDK_VERSION,
    CDN: CDN,
    COLLECTION: COLLECTION,
    CONFIG_KEYS: CONFIG_KEYS,
    REQUIRED_KEYS: REQUIRED_KEYS,
    PIN_MIN: PIN_MIN,
    HASH_ROUNDS: HASH_ROUNDS,
    STATUS: STATUS,

    /* 순수 로직 */
    parseFirebaseConfig: parseFirebaseConfig,
    missingConfigKeys: missingConfigKeys,
    defaultFirebaseConfig: defaultFirebaseConfig,
    resolveConfig: resolveConfig,
    parseDocIdInput: parseDocIdInput,
    normalizeLedgerId: normalizeLedgerId,
    hashKey: hashKey,
    buildDocId: buildDocId,
    docPath: docPath,
    validateConnection: validateConnection,
    rulesText: rulesText,
    setupSteps: setupSteps,
    summarizeState: summarizeState,
    comparable: comparable,
    sameData: sameData,
    looksUntouchedSample: looksUntouchedSample,
    planMerge: planMerge,
    nextUpdatedAt: nextUpdatedAt,
    sanitizeStateForCloud: sanitizeStateForCloud,
    makeDoc: makeDoc,
    statusInfo: statusInfo,
    describeError: describeError,
    createSyncEngine: createSyncEngine,

    /* 브라우저 전용 */
    loadSdk: loadSdk,
    createFirebaseTransport: createFirebaseTransport
  };
  return API;
});
