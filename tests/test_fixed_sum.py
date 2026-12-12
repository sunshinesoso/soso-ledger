#!/usr/bin/env python3
"""소소 가계부 · 고정지출 금액+금액 합산 화면 테스트 (v1.6.10)

실제 앱 화면(Playwright)으로 확인합니다.
  - 고정지출 탭의 예상지출·실지출 칸이 `inputmode="text"` (폰·태블릿 키보드에서 + 입력 가능)
  - `120000+45000` 입력 후 포커스 아웃 → 165,000 으로 합산·저장
  - `30000+15000` 입력 후 Enter → 45,000 으로 바로 합산·저장 (+ 안내 토스트)
  - 항목 추가 모달의 예상지출 칸에서도 `10000+20000` 합산 저장
  - 일반 숫자·쉼표 숫자는 예전처럼 그대로, 새로고침 후에도 합산 값 유지

클라우드는 끈 상태로 돌리므로 실제 Firestore 문서는 건드리지 않습니다.
실행: python3 tests/test_fixed_sum.py
스크린샷: ../../downloads/soso-fixed-sum-*.png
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

# Playwright 브라우저가 시스템 라이브러리를 찾도록 (없으면 그냥 진행)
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


def item(iid, name, expected, actual, day=15, category='기타'):
    return {
        'id': iid, 'name': name, 'expected': expected, 'actual': actual,
        'category': category, 'kind': 'fixed', 'day': day, 'method': '국민카드'
    }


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
                    {'id': 'g1', 'name': '국민카드', 'items': [
                        item('i1', '카드값', 0, 0, 14, '기타'),
                        item('i2', '통신비', 50000, 0, 15, '통신')
                    ]}
                ],
                'txs': [],
                'assets': {'deposit': 1000000, 'savings': 200000, 'invest': 0, 'debt': 0}
            }
        },
        'accounts': []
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
    page.goto(base, wait_until='load')
    page.wait_for_timeout(400)
    return ctx, page, errors


def body_text(page):
    return page.evaluate("document.body.innerText")


def toast_text(page):
    return page.evaluate("document.querySelector('#toast').textContent || ''")


def stored(page):
    return page.evaluate("JSON.parse(localStorage.getItem('%s') || 'null')" % DATA_KEY)


def month(page, ym):
    st = stored(page) or {}
    return (st.get('months') or {}).get(ym) or {}


def fixed_items(page, gid=None):
    """gid 를 주면 그 그룹, 아니면 그 달 모든 그룹의 항목(카테고리별 보기처럼)"""
    groups = month(page, '2026-12').get('fixedGroups') or []
    out = []
    for g in groups:
        if gid and g.get('id') != gid:
            continue
        out.extend(g.get('items') or [])
    return out


def shot(page, name, full=False):
    path = os.path.join(DOWNLOADS, name)
    page.screenshot(path=path, full_page=full)
    return path


def open_tab(page, tab):
    page.click('.tab[data-tab="%s"]' % tab)
    page.wait_for_timeout(250)


def main():
    from playwright.sync_api import sync_playwright
    srv, port = serve()
    base = 'http://127.0.0.1:%d/index.html' % port

    with sync_playwright() as p:
        browser = p.chromium.launch(args=['--no-sandbox'])
        shots = []
        ctx, page, errors = new_page(browser, base, seed_state())

        # ---------------------------------------------------------- 입력 칸·키보드
        open_tab(page, 'fixed')
        exp = page.locator('[data-action="fixed-expected"][data-iid="i1"]')
        act = page.locator('[data-action="fixed-actual"][data-iid="i1"]')
        check('고정지출 예상·실지출 칸 있음', exp.count() == 1 and act.count() == 1,
              [exp.count(), act.count()])
        check('예상지출 칸 inputmode=text', exp.get_attribute('inputmode') == 'text',
              exp.get_attribute('inputmode'))
        check('실지출 칸 inputmode=text', act.get_attribute('inputmode') == 'text',
              act.get_attribute('inputmode'))
        check('모든 고정지출 금액 칸이 inputmode=text',
              page.evaluate("Array.from(document.querySelectorAll('[data-action=\"fixed-expected\"],[data-action=\"fixed-actual\"]')).every(function(e){return e.getAttribute('inputmode')==='text';})"))
        body = body_text(page)
        check('처음 예상 합계 50,000원', '50,000' in body, [l for l in body.split('\n') if '50,000' in l][:2])
        shots.append(shot(page, 'soso-fixed-sum-before.png', full=True))

        # ---------------------------------------------------------- 예상지출: 포커스 아웃으로 합산
        exp.click()
        exp.fill('120000+45000')
        page.click('h2')  # 포커스 아웃
        page.wait_for_timeout(400)
        items = fixed_items(page)
        check('예상지출 120000+45000 → 165,000 저장',
              items[0]['expected'] == 165000, items[0].get('expected'))
        check('예상지출 칸 표시 165,000', exp.input_value() == '165,000', exp.input_value())
        check('합산 안내 토스트', '로 합산했습니다' in toast_text(page), toast_text(page))
        body = body_text(page)
        check('화면 예상 합계 215,000 (165,000+50,000)', '215,000' in body,
              [l for l in body.split('\n') if '215,000' in l][:2])
        shots.append(shot(page, 'soso-fixed-sum-expected.png', full=True))

        # ---------------------------------------------------------- 실지출: Enter 로 바로 합산
        act.click()
        act.fill('30000+15000')
        act.press('Enter')
        page.wait_for_timeout(400)
        items = fixed_items(page)
        check('실지출 30000+15000 → 45,000 저장', items[0]['actual'] == 45000, items[0].get('actual'))
        check('실지출 칸 표시 45,000', act.input_value() == '45,000', act.input_value())
        body = body_text(page)
        check('화면 실지출 합계 45,000', '45,000' in body,
              [l for l in body.split('\n') if '45,000' in l][:3])
        shots.append(shot(page, 'soso-fixed-sum-actual.png', full=True))

        # ---------------------------------------------------------- 쉼표·일반 숫자
        exp.click()
        exp.fill('120,000 + 45,000 + 5,000')
        exp.press('Enter')
        page.wait_for_timeout(400)
        check('쉼표·공백 섞인 식도 합산(170,000)',
              fixed_items(page)[0]['expected'] == 170000, fixed_items(page)[0].get('expected'))
        exp.click()
        exp.fill('200000')
        exp.press('Enter')
        page.wait_for_timeout(400)
        check('+ 없는 숫자는 그대로 저장(200,000)',
              fixed_items(page)[0]['expected'] == 200000, fixed_items(page)[0].get('expected'))
        exp.click()
        exp.fill('')
        exp.press('Enter')
        page.wait_for_timeout(400)
        check('빈 칸은 0으로', fixed_items(page)[0]['expected'] == 0, fixed_items(page)[0].get('expected'))
        check('빈 칸 표시도 비움', exp.input_value() == '', exp.input_value())

        # ---------------------------------------------------------- 항목 추가 모달에서도 합산
        page.locator('.category-card', has_text='통신').locator('[data-action="add-item-cat"]').first.click()
        page.wait_for_timeout(300)
        check('항목 추가 모달 열림', page.locator('#modalRoot .modal').count() == 1)
        check('모달 예상지출 칸 inputmode=text',
              page.get_attribute('#itemExpected', 'inputmode') == 'text',
              page.get_attribute('#itemExpected', 'inputmode'))
        page.fill('#itemName', '보험료')
        page.fill('#itemExpected', '10000+20000')
        page.fill('#itemActual', '30000')
        page.click('#modalRoot [data-action="item-save"]')
        page.wait_for_timeout(400)
        check('모달 저장 토스트', '항목을 저장했습니다' in toast_text(page), toast_text(page))
        items = fixed_items(page)
        added = [it for it in items if it['name'] == '보험료']
        check('모달 예상지출 10000+20000 → 30,000',
              bool(added) and added[0]['expected'] == 30000, added)
        check('모달 실지출 30,000 그대로', bool(added) and added[0]['actual'] == 30000, added)
        body = body_text(page)
        check('화면 예상 합계 80,000 (30,000+50,000)', '80,000' in body,
              [l for l in body.split('\n') if '80,000' in l][:2])
        shots.append(shot(page, 'soso-fixed-sum-added.png', full=True))

        # ---------------------------------------------------------- 새로고침 후 유지
        page.reload(wait_until='load')
        page.wait_for_timeout(600)
        open_tab(page, 'fixed')
        items = fixed_items(page)
        check('새로고침 후 카드값 실지출 45,000 유지',
              [it for it in items if it['name'] == '카드값'][0]['actual'] == 45000, items)
        check('새로고침 후 보험료 예상 30,000 유지',
              [it for it in items if it['name'] == '보험료'][0]['expected'] == 30000, items)
        check('새로고침 후 합산 값이 식이 아닌 숫자',
              page.locator('[data-action="fixed-actual"][data-iid="i1"]').input_value() == '45,000',
              page.locator('[data-action="fixed-actual"][data-iid="i1"]').input_value())
        check('콘솔·페이지 오류 없음(PC)', not errors, errors[:3])
        ctx.close()

        # ---------------------------------------------------------- 모바일 390px
        ctx, page, errors = new_page(browser, base, seed_state(), width=390, height=844, mobile=True)
        open_tab(page, 'fixed')
        exp = page.locator('[data-action="fixed-expected"][data-iid="i1"]')
        check('모바일: 예상지출 칸 보임', exp.is_visible())
        check('모바일: inputmode=text', exp.get_attribute('inputmode') == 'text', exp.get_attribute('inputmode'))
        exp.click()
        exp.fill('120000+45000')
        exp.press('Enter')
        page.wait_for_timeout(400)
        check('모바일: 120000+45000 → 165,000', fixed_items(page)[0]['expected'] == 165000,
              fixed_items(page)[0].get('expected'))
        shots.append(shot(page, 'soso-fixed-sum-mobile.png', full=True))
        check('콘솔·페이지 오류 없음(모바일)', not errors, errors[:3])
        ctx.close()

        browser.close()

    srv.shutdown()
    print('-' * 60)
    passed = sum(1 for okc, _, _ in R if okc)
    print('%d passed, %d failed, %d total' % (passed, len(R) - passed, len(R)))
    print('스크린샷:')
    for s in shots:
        print('  ' + s)
    return 0 if passed == len(R) else 1


if __name__ == '__main__':
    sys.exit(main())
