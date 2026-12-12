#!/usr/bin/env python3
"""소소 가계부 · 영수증·빠른 입력 결제수단 통일 화면 테스트 (v1.6.13)

실제 앱 화면(Playwright)으로 확인합니다.
  - 영수증으로 입력의 결제수단이 내역 직접 입력과 같은 목록([카드]/[통장]/현금/직접 입력...)이고,
    직접 입력...을 고를 때만 입력칸(예: 페이코, 쿠팡)이 열리고 그 값이 저장됨
  - 영수증 AI가 읽은 결제수단이 목록에 있으면 자동 선택, 없으면 직접 입력... + 그 값 유지
  - 빠른 입력의 결제 칩이 예비비 탭 카드·통장 목록으로 바뀌고, 직접 입력... 칩에서 입력칸이 열림
  - 빠른 입력 저장 값·할부 미리보기(카드 청구일)가 고른 결제수단을 따라감
  - 예비비 탭에서 계좌를 추가·이름 변경하면 빠른 입력 칩에 바로 반영
  - 폰(390px)에서도 동작

클라우드는 끈 상태로 돌리므로 실제 Firestore 문서는 건드리지 않습니다.
Gemini 호출은 가짜 응답으로 바꿔 실제 API를 부르지 않습니다.
실행: python3 tests/test_receipt_quick_method.py
스크린샷: ../../downloads/soso-receipt-quick-method-*.png
"""
import base64
import functools
import http.server
import json
import os
import socketserver
import sys
import threading

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
WORKSPACE = os.path.dirname(os.path.dirname(ROOT))
DOWNLOADS = os.path.join(WORKSPACE, 'downloads')
LIBS = '/workspace/libs/usr/lib/x86_64-linux-gnu'

# Playwright 브라우저가 시스템 라이브러리를 찾도록 (없으면 그냥 진행)
if os.path.isdir(LIBS) and LIBS not in os.environ.get('LD_LIBRARY_PATH', ''):
    env = dict(os.environ)
    env['LD_LIBRARY_PATH'] = LIBS + (':' + env['LD_LIBRARY_PATH'] if env.get('LD_LIBRARY_PATH') else '')
    os.execve(sys.executable, [sys.executable] + sys.argv, env)

os.makedirs(DOWNLOADS, exist_ok=True)

DATA_KEY = 'soso-ledger:data:v1'
UI_KEY = 'soso-ledger:ui:v1'
R = []

# 1x1 PNG — 영수증 사진 자리에 넣을 최소 이미지
PNG_1PX = base64.b64decode(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
)

AI_STUB = """
(function () {
  var orig = window.fetch;
  window.__aiMethod = '신한카드';
  window.__aiCalls = 0;
  window.fetch = function (url, opts) {
    var u = String(url && url.url ? url.url : url);
    if (u.indexOf('generativelanguage.googleapis.com') >= 0) {
      window.__aiCalls += 1;
      var payload = {
        store: '하나로마트', date: '2026-12-12', total: 15800, method: window.__aiMethod,
        items: [
          { name: '우유', amount: 3000, category: '식비' },
          { name: '세제', amount: 12800, category: '생필품' }
        ]
      };
      var body = { candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] } }] };
      return Promise.resolve(new Response(JSON.stringify(body), {
        status: 200, headers: { 'Content-Type': 'application/json' }
      }));
    }
    return orig.apply(window, arguments);
  };
})();
"""


def check(name, cond, extra=''):
    R.append((bool(cond), name, extra))
    print(('PASS  ' if cond else 'FAIL  ') + name + (('   [' + str(extra) + ']') if extra and not cond else ''))


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


def serve():
    srv = socketserver.ThreadingTCPServer(('127.0.0.1', 0), functools.partial(Quiet, directory=ROOT))
    srv.daemon_threads = True
    port = srv.server_address[1]
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, port


def seed_state():
    return {
        'version': 1,
        'theme': 'mint',
        'settings': {
            'geminiKey': 'test-key', 'aiProvider': 'gemini', 'geminiModel': 'gemini-3.5-flash-lite',
            'ollamaUrl': 'http://localhost:11434', 'ollamaModel': 'qwen2.5vl:7b',
            'defaultMethod': '국민카드', 'defaultSalary': 0,
            'cardBillingDays': {'신한카드': 14},
            'cloud': {'enabled': False, 'config': None, 'ledgerId': 'soso-home',
                      'docId': '', 'pinHash': '', 'includeKeys': False}
        },
        'months': {
            '2026-12': {
                'ym': '2026-12', 'salary': 5000000, 'fixedGroups': [], 'txs': [],
                'assets': {'deposit': 1000000, 'savings': 200000, 'invest': 0, 'debt': 0}
            }
        },
        'accounts': [
            {'id': 'acc-shinhan', 'name': '신한카드', 'kind': 'card', 'opening': 0, 'entries': []},
            {'id': 'acc-kb', 'name': '국민카드', 'kind': 'card', 'opening': 0, 'entries': []},
            {'id': 'acc-life', 'name': '생활비 통장', 'kind': 'bank', 'opening': 300000, 'entries': []}
        ]
    }


def init_script(local_state):
    return """
(function () {
  try {
    /* 첫 방문에만 씨앗을 넣습니다(새로고침해도 앱이 저장한 기록을 덮어쓰지 않도록) */
    if (!localStorage.getItem('soso-ledger:data:v1')) {
      localStorage.setItem('soso-ledger:data:v1', %s);
    }
  } catch (e) {}
})();
""" % json.dumps(json.dumps(local_state, ensure_ascii=False))


def new_page(browser, base, local_state, width=1440, height=950, mobile=False):
    ctx = browser.new_context(
        viewport={'width': width, 'height': height},
        device_scale_factor=1, is_mobile=mobile, has_touch=mobile,
        service_workers='block', locale='ko-KR', timezone_id='Asia/Seoul'
    )
    page = ctx.new_page()
    errors = []
    page.on('console', lambda m: errors.append('[console.error] ' + m.text) if m.type == 'error' else None)
    page.on('pageerror', lambda e: errors.append('[pageerror] ' + str(e)))
    page.add_init_script(script=init_script(local_state))
    page.add_init_script(script=AI_STUB)
    page.goto(base, wait_until='load')
    page.wait_for_timeout(400)
    return ctx, page, errors


def body_text(page):
    return page.evaluate("document.body.innerText")


def stored(page):
    return page.evaluate("JSON.parse(localStorage.getItem('%s') || 'null')" % DATA_KEY)


def saved_ui(page):
    return page.evaluate("JSON.parse(localStorage.getItem('%s') || '{}')" % UI_KEY)


def month(page, ym='2026-12'):
    st = stored(page) or {}
    return (st.get('months') or {}).get(ym) or {}


def txs(page, ym='2026-12'):
    return month(page, ym).get('txs') or []


def shot(page, name, full=False):
    path = os.path.join(DOWNLOADS, name)
    page.screenshot(path=path, full_page=full)
    return path


def open_tab(page, tab):
    page.click('.tab[data-tab="%s"]' % tab)
    page.wait_for_timeout(250)


def open_receipt_manual(page, base):
    page.goto(base + '?receipt=1', wait_until='load')
    page.wait_for_timeout(500)
    page.click('#modalRoot [data-action="receipt-manual"]')
    page.wait_for_timeout(300)


def receipt_options(page):
    return page.evaluate(
        "Array.from(document.querySelectorAll('#receiptMethodSelect option')).map(function(o){return o.textContent.trim();})")


def pick_receipt_file(page, method):
    page.evaluate("window.__aiMethod = %s" % json.dumps(method))
    page.set_input_files('#receiptFile', files=[{
        'name': 'receipt.png', 'mimeType': 'image/png', 'buffer': PNG_1PX
    }])
    page.wait_for_timeout(100)


def main():
    from playwright.sync_api import sync_playwright
    srv, port = serve()
    base = 'http://127.0.0.1:%d/index.html' % port

    with sync_playwright() as p:
        browser = p.chromium.launch(args=['--no-sandbox'])
        shots = []
        ctx, page, errors = new_page(browser, base, seed_state())

        # ================================================================ 1. 영수증 — 결제수단 목록
        open_receipt_manual(page, base)
        check('영수증 모달 열림', page.locator('#modalRoot .modal').count() == 1)
        check('영수증 결제수단이 목록형 드롭다운', page.locator('#receiptMethodSelect').count() == 1)
        check('예전 자유 입력 칸(receipt-method)은 없음', page.locator('[data-action="receipt-method"]').count() == 0)
        opts = receipt_options(page)
        check('카드 계좌가 [카드]로 목록에', '[카드] 신한카드' in opts and '[카드] 국민카드' in opts, opts)
        check('통장 계좌가 [통장]으로 목록에', '[통장] 생활비 통장' in opts, opts)
        check('현금·직접 입력 항목 있음', '현금' in opts and '직접 입력...' in opts, opts)
        check('기본 결제수단(국민카드)이 선택돼 있음',
              page.locator('#receiptMethodSelect').input_value() == '국민카드',
              page.locator('#receiptMethodSelect').input_value())
        check('직접 입력 칸은 처음엔 숨김', page.locator('#receiptMethodCustom').is_hidden())
        check('직접 입력 안내 문구(예: 페이코, 쿠팡)',
              page.locator('#receiptMethodCustom').get_attribute('placeholder') == '예: 페이코, 쿠팡')
        shots.append(shot(page, 'soso-receipt-quick-method-receipt.png'))

        # 직접 입력...을 고르면 그때만 입력칸이 열리고, 그 값이 저장됨
        page.select_option('#receiptMethodSelect', '__custom__')
        page.wait_for_timeout(200)
        check('직접 입력...을 고르면 입력칸 열림', page.locator('#receiptMethodCustom').is_visible())
        page.fill('#receiptMethodCustom', '페이코')
        page.fill('[data-action="row-amount"]', '15800')
        page.locator('[data-action="row-amount"]').press('Tab')   # change 이벤트로 금액 반영
        page.wait_for_timeout(400)
        check('금액을 넣어도 직접 입력 칸이 유지됨', page.locator('#receiptMethodCustom').is_visible())
        check('다시 그려도 직접 입력 값 유지',
              page.locator('#receiptMethodCustom').input_value() == '페이코',
              page.locator('#receiptMethodCustom').input_value())
        page.click('#modalRoot [data-action="receipt-save"]')
        page.wait_for_timeout(500)
        last = txs(page)[-1] if txs(page) else {}
        check('영수증 저장 — 결제수단 직접 입력 값', last.get('method') == '페이코', last.get('method'))
        check('영수증 저장 — 금액 15,800', last.get('amount') == 15800, last.get('amount'))

        # 목록에서 고른 값도 그대로 저장되는지
        open_receipt_manual(page, base)
        page.select_option('#receiptMethodSelect', '신한카드')
        page.wait_for_timeout(150)
        check('목록에서 고르면 직접 입력 칸은 숨김', page.locator('#receiptMethodCustom').is_hidden())
        page.fill('[data-action="row-amount"]', '7000')
        page.locator('[data-action="row-amount"]').press('Tab')
        page.wait_for_timeout(350)
        page.click('#modalRoot [data-action="receipt-save"]')
        page.wait_for_timeout(500)
        last = txs(page)[-1] if txs(page) else {}
        check('영수증 저장 — 목록 값(신한카드)', last.get('method') == '신한카드', last.get('method'))

        # ================================================================ 2. 영수증 AI — 결제수단 자동 선택
        pick_receipt_file(page, '신한카드')
        page.wait_for_selector('#receiptMethodSelect', timeout=8000)
        check('AI 분석 호출됨', page.evaluate("window.__aiCalls") >= 1, page.evaluate("window.__aiCalls"))
        check('AI가 읽은 결제수단이 목록에 있으면 자동 선택',
              page.locator('#receiptMethodSelect').input_value() == '신한카드',
              page.locator('#receiptMethodSelect').input_value())
        check('자동 선택 시 직접 입력 칸은 숨김', page.locator('#receiptMethodCustom').is_hidden())
        check('AI가 읽은 가게 이름 반영',
              page.locator('[data-action="receipt-store"]').input_value() == '하나로마트',
              page.locator('[data-action="receipt-store"]').input_value())
        shots.append(shot(page, 'soso-receipt-quick-method-ai-match.png'))

        # 목록에 없는 결제수단 → 직접 입력... + 그 값
        pick_receipt_file(page, 'KB국민체크')
        page.wait_for_timeout(1200)
        check('AI 결제수단이 목록에 없으면 직접 입력... 선택',
              page.locator('#receiptMethodSelect').input_value() == '__custom__',
              page.locator('#receiptMethodSelect').input_value())
        check('직접 입력 칸에 AI가 읽은 값이 채워짐',
              page.locator('#receiptMethodCustom').input_value() == 'KB국민체크',
              page.locator('#receiptMethodCustom').input_value())
        shots.append(shot(page, 'soso-receipt-quick-method-ai-custom.png'))
        page.click('#modalRoot [data-action="receipt-save"]')
        page.wait_for_timeout(600)
        saved = [t for t in txs(page) if t.get('method') == 'KB국민체크']
        check('AI가 읽은 목록 밖 결제수단이 그대로 저장됨', bool(saved), [t.get('method') for t in txs(page)])
        check('AI 영수증 금액 합계 15,800 저장',
              sum(t.get('amount') or 0 for t in saved) == 15800,
              [(t.get('amount'), t.get('category')) for t in saved])

        # ================================================================ 3. 빠른 입력 — 결제수단 칩
        page.goto(base, wait_until='load')
        page.wait_for_timeout(400)
        page.click('[data-action="open-quick"]' if page.locator('[data-action="open-quick"]').count()
                   else '.fab-quick')
        page.wait_for_timeout(400)
        chips = page.evaluate(
            "Array.from(document.querySelectorAll('#quickMethods .quick-chip.method')).map(function(b){return b.textContent.trim();})")
        check('빠른 입력 칩 — 카드 [카드] 이름', '[카드] 신한카드' in chips and '[카드] 국민카드' in chips, chips)
        check('빠른 입력 칩 — 통장 [통장] 이름', '[통장] 생활비 통장' in chips, chips)
        check('빠른 입력 칩 — 현금·직접 입력...', '현금' in chips and '직접 입력...' in chips, chips)
        check('예전 고정 목록(현대카드·롯데카드·현금/계좌)은 사라짐',
              not any(c in chips for c in ('현대카드', '롯데카드', '현금/계좌')), chips)
        onchip = page.evaluate(
            "Array.from(document.querySelectorAll('#quickMethods .quick-chip.method.on')).map(function(b){return b.textContent.trim();})")
        check('기본 결제수단(국민카드) 칩이 선택됨', onchip == ['[카드] 국민카드'], onchip)
        check('빠른 입력 직접 입력 칸은 처음엔 숨김', page.locator('#quickMethodCustom').is_hidden())
        check('직접 입력 안내 문구(예: 페이코, 쿠팡)',
              page.locator('#quickMethodCustom').get_attribute('placeholder') == '예: 페이코, 쿠팡')
        shots.append(shot(page, 'soso-receipt-quick-method-quick.png'))

        # 카드 + 할부 → 그 카드 청구일로 미리보기
        page.click('#quickMethods [data-value="신한카드"]')
        page.fill('#quickAmount', '30000')
        page.click('#quickInst [data-value="3"]')
        page.wait_for_timeout(300)
        preview = page.locator('#quickInstPreview').inner_text()
        check('할부 미리보기가 고른 카드(신한카드) 청구일을 따름',
              '매월 14일' in preview and '신한카드' in preview, preview)
        check('할부 미리보기 — 월 10,000원 × 3개월', '10,000' in preview and '3개월' in preview, preview)
        page.click('#quickInst [data-value="1"]')
        page.wait_for_timeout(150)

        # 직접 입력... 칩 → 입력칸 → 저장
        page.click('#quickMethods [data-value="__custom__"]')
        page.wait_for_timeout(200)
        check('직접 입력... 칩을 고르면 입력칸 열림', page.locator('#quickMethodCustom').is_visible())
        page.fill('#quickMethodCustom', '페이코')
        page.fill('#quickAmount', '15800')
        page.wait_for_timeout(150)
        page.click('.quick-save')
        page.wait_for_timeout(500)
        quick_tx = [t for t in txs(page) if t.get('source') == 'quick']
        check('빠른 입력 — 직접 입력한 결제수단 저장',
              bool(quick_tx) and quick_tx[-1].get('method') == '페이코',
              quick_tx[-1].get('method') if quick_tx else None)
        check('빠른 입력 — 금액 15,800 저장', bool(quick_tx) and quick_tx[-1].get('amount') == 15800,
              quick_tx[-1].get('amount') if quick_tx else None)
        check('저장 후에도 직접 입력 칸과 값이 남음',
              page.locator('#quickMethodCustom').is_visible() and
              page.locator('#quickMethodCustom').input_value() == '페이코',
              page.locator('#quickMethodCustom').input_value())
        ui = saved_ui(page)
        check('고른 결제수단을 브라우저에 기억(직접 입력)',
              ui.get('quickMethod') == '페이코' and ui.get('quickMethodCustomOn') is True, ui)
        shots.append(shot(page, 'soso-receipt-quick-method-quick-custom.png'))

        # 칩을 다시 누르면 그 값으로 바뀌고 직접 입력 칸은 닫힘
        page.click('#quickMethods [data-value="생활비 통장"]')
        page.wait_for_timeout(200)
        check('다른 칩을 누르면 직접 입력 칸 닫힘', page.locator('#quickMethodCustom').is_hidden())
        check('다른 칩을 누르면 그 결제수단으로 선택',
              page.evaluate("document.querySelector('#quickMethods .quick-chip.method.on').textContent.trim()") == '[통장] 생활비 통장')

        # ================================================================ 4. 예비비 계좌 추가·이름 변경 → 빠른 입력 반영
        page.click('[data-action="close-quick"]')
        page.wait_for_timeout(300)
        open_tab(page, 'reserve')
        page.click('[data-action="add-account"]')
        page.wait_for_timeout(250)
        page.fill('#accName', '우리카드')
        page.click('[data-action="acc-kind"][data-value="card"]')
        page.click('#modalRoot [data-action="account-save"]')
        page.wait_for_timeout(400)
        page.click('[data-action="open-quick"]')
        page.wait_for_timeout(400)
        chips2 = page.evaluate(
            "Array.from(document.querySelectorAll('#quickMethods .quick-chip.method')).map(function(b){return b.textContent.trim();})")
        check('예비비에서 추가한 카드가 빠른 입력 칩에 바로 반영', '[카드] 우리카드' in chips2, chips2)

        # 계좌 이름 변경도 바로 반영
        page.click('[data-action="close-quick"]')
        page.wait_for_timeout(300)
        open_tab(page, 'reserve')
        page.click('[data-action="edit-account"][data-id="acc-life"]')
        page.wait_for_timeout(250)
        page.fill('#accName', '생활비 통장(신)')
        page.click('#modalRoot [data-action="account-save"]')
        page.wait_for_timeout(400)
        page.click('[data-action="open-quick"]')
        page.wait_for_timeout(400)
        chips3 = page.evaluate(
            "Array.from(document.querySelectorAll('#quickMethods .quick-chip.method')).map(function(b){return b.textContent.trim();})")
        check('계좌 이름을 바꾸면 빠른 입력 칩도 바뀜',
              '[통장] 생활비 통장(신)' in chips3 and '[통장] 생활비 통장' not in chips3, chips3)
        check('콘솔·페이지 오류 없음(PC)', len(errors) == 0, json.dumps(errors, ensure_ascii=False))
        shots.append(shot(page, 'soso-receipt-quick-method-quick-accounts.png'))
        ctx.close()

        # ================================================================ 5. 설정 기본 결제수단이 목록에 없을 때 → 목록 첫 항목
        fallback = seed_state()
        fallback['accounts'] = [
            {'id': 'acc-shinhan', 'name': '신한카드', 'kind': 'card', 'opening': 0, 'entries': []},
            {'id': 'acc-life', 'name': '생활비 통장', 'kind': 'bank', 'opening': 300000, 'entries': []}
        ]
        ctx3, fb, fberr = new_page(browser, base, fallback)
        open_receipt_manual(fb, base)
        check('기본 결제수단이 목록에 없으면 영수증은 목록 첫 항목(신한카드)',
              fb.locator('#receiptMethodSelect').input_value() == '신한카드',
              fb.locator('#receiptMethodSelect').input_value())
        check('기본값이 없을 때 직접 입력 칸은 숨김', fb.locator('#receiptMethodCustom').is_hidden())
        fb.goto(base + '?quick=1', wait_until='load')
        fb.wait_for_timeout(500)
        fb_on = fb.evaluate(
            "Array.from(document.querySelectorAll('#quickMethods .quick-chip.method.on')).map(function(b){return b.textContent.trim();})")
        check('기본 결제수단이 목록에 없으면 빠른 입력도 목록 첫 항목', fb_on == ['[카드] 신한카드'], fb_on)
        check('목록에 없는 기본값을 직접 입력으로 열지 않음', fb.locator('#quickMethodCustom').is_hidden())
        ctx3.close()

        # ================================================================ 6. 폰(390px)
        ctx2, m, merr = new_page(browser, base + '?quick=1', seed_state(), width=390, height=844, mobile=True)
        m.wait_for_timeout(500)
        check('모바일: 빠른 입력 결제수단 칩 보임', m.locator('#quickMethods .quick-chip.method').count() >= 4)
        m.click('#quickMethods [data-value="__custom__"]')
        m.wait_for_timeout(250)
        check('모바일: 직접 입력 칸 열림', m.locator('#quickMethodCustom').is_visible())
        m.fill('#quickMethodCustom', '쿠팡')
        m.wait_for_timeout(200)
        no_x = m.evaluate("document.documentElement.scrollWidth <= window.innerWidth + 1")
        check('모바일: 가로 넘침 없음', no_x,
              m.evaluate("[document.documentElement.scrollWidth, window.innerWidth]"))
        m.fill('#quickAmount', '4200')
        m.click('.quick-save')
        m.wait_for_timeout(500)
        mt = [t for t in txs(m) if t.get('source') == 'quick']
        check('모바일: 직접 입력 결제수단으로 저장', bool(mt) and mt[-1].get('method') == '쿠팡',
              mt[-1].get('method') if mt else None)
        shots.append(shot(m, 'soso-receipt-quick-method-mobile.png'))
        check('콘솔·페이지 오류 없음(모바일)', len(merr) == 0, json.dumps(merr, ensure_ascii=False))
        ctx2.close()
        browser.close()

    failed = [r for r in R if not r[0]]
    print('-' * 60)
    print('%d passed, %d failed, %d total' % (len(R) - len(failed), len(failed), len(R)))
    print('스크린샷:')
    for s in shots:
        print('  ' + s)
    return 1 if failed else 0


if __name__ == '__main__':
    sys.exit(main())
