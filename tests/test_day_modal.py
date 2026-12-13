#!/usr/bin/env python3
"""소소 가계부 · 캘린더 날짜 모달의 고정지출 금액 표시 테스트 (v1.6.19)

실제 앱 화면(Playwright)으로 확인합니다.
  - 캘린더에서 그 날 고정지출이 있는 날짜를 누르면 날짜 모달이 열리고,
    고정지출 줄에 **실지출 금액**(`-150,000원`)이 나온다 (`-0원` 버그 회귀 방지)
  - 일반 지출 줄도 함께 나오고, 위쪽 요약의 그날 지출 합계 = 고정지출 + 일반 지출
  - 지출 일자를 정하지 않은 고정지출은 1일에 담겨 보인다(캘린더 규칙 그대로)

클라우드는 끈 상태로 돌리므로 실제 Firestore 문서는 건드리지 않습니다.
실행: python3 tests/test_day_modal.py
스크린샷: ../../downloads/soso-day-modal-*.png
"""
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

if os.path.isdir(LIBS) and LIBS not in os.environ.get('LD_LIBRARY_PATH', ''):
    env = dict(os.environ)
    env['LD_LIBRARY_PATH'] = LIBS + (':' + env['LD_LIBRARY_PATH'] if env.get('LD_LIBRARY_PATH') else '')
    os.execve(sys.executable, [sys.executable] + sys.argv, env)

os.makedirs(DOWNLOADS, exist_ok=True)

DATA_KEY = 'soso-ledger:data:v1'
R = []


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
            'geminiKey': '', 'aiProvider': 'gemini', 'geminiModel': 'gemini-3.5-flash-lite',
            'ollamaUrl': 'http://localhost:11434', 'ollamaModel': 'qwen2.5vl:7b',
            'defaultMethod': '국민카드', 'defaultSalary': 0,
            'cloud': {'enabled': False, 'config': None, 'ledgerId': 'soso-home',
                      'docId': '', 'pinHash': '', 'includeKeys': False}
        },
        'months': {
            '2026-12': {
                'ym': '2026-12', 'salary': 5000000,
                'fixedGroups': [
                    {'id': 'g1', 'name': '주거·공과금', 'items': [
                        {'id': 'i1', 'name': '관리비', 'expected': 150000, 'actual': 150000,
                         'category': '주거·공과금', 'kind': 'fixed', 'day': 10, 'method': '생활비 통장'},
                        {'id': 'i2', 'name': '가스', 'expected': 40000, 'actual': 42000,
                         'category': '주거·공과금', 'kind': 'fixed', 'day': 'last', 'method': '생활비 통장'}
                    ]},
                    {'id': 'g2', 'name': '통신', 'items': [
                        {'id': 'i3', 'name': '통신비', 'expected': 50000, 'actual': 50000,
                         'category': '통신', 'kind': 'fixed', 'day': 15, 'method': '국민카드'},
                        {'id': 'i4', 'name': '날짜 미정 정기결제', 'expected': 9000, 'actual': 9000,
                         'category': '구독', 'kind': 'fixed', 'method': '국민카드'}
                    ]}
                ],
                'txs': [
                    {'id': 't1', 'date': '2026-12-10', 'type': 'expense', 'category': '식비',
                     'memo': '하나로마트 장보기', 'amount': 54000, 'method': '생활비 통장', 'source': 'manual'},
                    {'id': 't2', 'date': '2026-12-10', 'type': 'income', 'category': '부수입',
                     'memo': '중고 판매', 'amount': 20000, 'method': '', 'source': 'manual'},
                    {'id': 't3', 'date': '2026-12-11', 'type': 'expense', 'category': '식비',
                     'memo': '점심', 'amount': 12000, 'method': '현금', 'source': 'manual'}
                ],
                'assets': {'deposit': 1000000, 'savings': 200000, 'invest': 0, 'debt': 0}
            }
        },
        'accounts': [
            {'id': 'acc-living', 'name': '생활비 통장', 'kind': 'bank', 'opening': 1000000, 'entries': []},
            {'id': 'acc-card', 'name': '국민카드', 'kind': 'card', 'opening': 0, 'entries': []}
        ]
    }


def init_script(local_state):
    return """
(function () {
  try {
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
    page.goto(base, wait_until='load')
    page.wait_for_timeout(450)
    return ctx, page, errors


def shot(page, name, full=False):
    path = os.path.join(DOWNLOADS, name)
    page.screenshot(path=path, full_page=full)
    return path


def open_tab(page, tab):
    page.click('.tab[data-tab="%s"]' % tab)
    page.wait_for_timeout(300)


def open_day(page, date):
    page.click('.cal-cell[data-action="open-day"][data-date="%s"]' % date)
    page.wait_for_timeout(350)
    return page.locator('#modalRoot .modal').inner_text() if page.locator('#modalRoot .modal').count() \
        else page.evaluate("document.getElementById('modalRoot').innerText")


def main():
    from playwright.sync_api import sync_playwright
    srv, port = serve()
    base = 'http://127.0.0.1:%d/index.html' % port

    with sync_playwright() as p:
        browser = p.chromium.launch(args=['--no-sandbox'])
        ctx, page, errors = new_page(browser, base, seed_state())

        # ---------------------------------------------------------- 12월 10일: 고정지출 + 일반 지출 + 수입
        open_tab(page, 'calendar')
        body = open_day(page, '2026-12-10')
        check('날짜 모달 열림(12월 10일)', '12월 10일 내역' in body, body[:120])
        check('고정지출 실지출 금액이 보임(-150,000원)', '-150,000' in body, body)
        check('-0원 으로 나오지 않음', '-0원' not in body and '-0 ' not in body, body)
        check('고정지출 항목명·카테고리', '관리비' in body and '주거·공과금' in body, body)
        check('일반 지출 금액(-54,000원)', '-54,000' in body, body)
        check('수입 금액(+20,000원)', '+20,000' in body, body)
        check('요약: 그날 지출 = 고정 150,000 + 일반 54,000 = 204,000',
              '지출 204,000원' in body, body)
        shot(page, 'soso-day-modal-fixed.png')
        page.click('#modalRoot [data-action="close-modal"]')
        page.wait_for_timeout(250)

        # ---------------------------------------------------------- 말일 고정지출은 31일
        last = open_day(page, '2026-12-31')
        check('말일 고정지출: 31일에 -42,000원', '-42,000' in last and '가스' in last, last)
        page.click('#modalRoot [data-action="close-modal"]')
        page.wait_for_timeout(250)

        # ---------------------------------------------------------- 지출 일자 없는 고정지출은 1일
        first = open_day(page, '2026-12-01')
        check('지출 일자 없는 고정지출은 1일에 담김', '-9,000' in first and '날짜 미정 정기결제' in first, first)
        page.click('#modalRoot [data-action="close-modal"]')
        page.wait_for_timeout(250)

        # ---------------------------------------------------------- 고정지출 없는 날은 일반 지출만
        plain = open_day(page, '2026-12-11')
        check('고정지출 없는 날: 일반 지출만 -12,000원', '-12,000' in plain and '-0원' not in plain, plain)
        page.click('#modalRoot [data-action="close-modal"]')
        page.wait_for_timeout(250)
        check('콘솔·페이지 오류 없음(PC)', not errors, errors)
        ctx.close()

        # ---------------------------------------------------------- 폰 390px
        ctx2, page2, errors2 = new_page(browser, base, seed_state(), width=390, height=844, mobile=True)
        open_tab(page2, 'calendar')
        mobile = open_day(page2, '2026-12-10')
        check('모바일: 고정지출 금액 -150,000원', '-150,000' in mobile, mobile)
        check('모바일: -0원 없음', '-0원' not in mobile, mobile)
        shot(page2, 'soso-day-modal-fixed-mobile.png')
        check('콘솔·페이지 오류 없음(모바일)', not errors2, errors2)
        ctx2.close()
        browser.close()

    srv.shutdown()
    passed = sum(1 for ok, _, _ in R if ok)
    print('-' * 60)
    print('%d passed, %d failed, %d total' % (passed, len(R) - passed, len(R)))
    print('스크린샷:')
    for name in sorted(os.listdir(DOWNLOADS)):
        if name.startswith('soso-day-modal-'):
            print('  ' + os.path.join(DOWNLOADS, name))
    return 0 if passed == len(R) else 1


if __name__ == '__main__':
    sys.exit(main())
