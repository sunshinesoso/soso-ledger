#!/usr/bin/env python3
"""소소 가계부 · 내역 입력(다른 달 날짜) → 고정지출 반영 테스트 (v1.6.14)

실제 앱 화면(Playwright)으로 확인합니다.
  - 12월 화면에서 11월 날짜로 지출을 입력하며 ‘매달 나가는 고정지출에도 등록’을 체크하면
    · 거래 내역이 입력한 11월에 들어가고(12월로 새지 않음)
    · 11월 고정지출에 그 카테고리 그룹(통신)이 만들어지며 실지출까지 반영됨
    · 이미 열려 있던 12월 고정지출에도 같은 그룹이 없으면 만들어 예상만 들어감(빠지지 않음)
  - 고정지출 화면에서 11월 → 12월로 넘겨도 두 달 모두에 넷플릭스가 보임
  - 내역 입력의 ‘고정지출 그룹·새 그룹 이름’ 칸은 없고 카테고리 하나로만 이어짐

클라우드는 끈 상태로 돌리므로 실제 Firestore 문서는 건드리지 않습니다.
실행: python3 tests/test_fixed_month_tx.py
스크린샷: ../../downloads/soso-fixed-month-*.png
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
UI_KEY = 'soso-ledger:ui:v1'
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


def month_obj(ym, salary=4500000):
    return {
        'ym': ym, 'salary': salary, 'fixedGroups': [], 'txs': [],
        'assets': {'deposit': 1000000, 'savings': 200000, 'invest': 0, 'debt': 0}
    }


def seed_state():
    dec = month_obj('2026-12')
    dec['fixedGroups'] = [
        {'id': 'g1', 'name': '국민카드', 'items': [
            {'id': 'i1', 'name': '폰3+TV+인터넷', 'expected': 270000, 'actual': 270000,
             'category': '통신', 'kind': 'fixed', 'day': 4, 'method': '국민카드'},
            {'id': 'i2', 'name': '가족 실비보험', 'expected': 240000, 'actual': 240000,
             'category': '보험', 'kind': 'fixed', 'day': 10, 'method': '국민카드'}
        ]}
    ]
    return {
        'version': 1,
        'theme': 'mint',
        'settings': {
            'geminiKey': '', 'aiProvider': 'gemini', 'geminiModel': 'gemini-3.5-flash-lite',
            'ollamaUrl': 'http://localhost:11434', 'ollamaModel': 'qwen2.5vl:7b',
            'defaultMethod': '신한카드', 'defaultSalary': 0,
            'cloud': {'enabled': False, 'config': None, 'ledgerId': 'soso-home',
                      'docId': '', 'pinHash': '', 'includeKeys': False}
        },
        'months': {'2026-12': dec},
        'accounts': [
            {'id': 'a1', 'kind': 'card', 'name': '신한카드', 'opening': 0, 'entries': []},
            {'id': 'a2', 'kind': 'card', 'name': '국민카드', 'opening': 0, 'entries': []},
            {'id': 'a3', 'kind': 'bank', 'name': '생활비 통장', 'opening': 2000000, 'entries': []}
        ]
    }


def init_script(local_state, ui_state):
    return """
(function () {
  try {
    if (!localStorage.getItem('soso-ledger:data:v1')) {
      localStorage.setItem('soso-ledger:data:v1', %s);
    }
    if (!localStorage.getItem('soso-ledger:ui:v1')) {
      localStorage.setItem('soso-ledger:ui:v1', %s);
    }
  } catch (e) {}
})();
""" % (json.dumps(json.dumps(local_state, ensure_ascii=False)),
       json.dumps(json.dumps(ui_state, ensure_ascii=False)))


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
    page.add_init_script(script=init_script(local_state, {'tab': 'monthly', 'ym': '2026-12', 'year': 2026, 'fixedView': 'group'}))
    page.goto(base, wait_until='load')
    page.wait_for_timeout(400)
    return ctx, page, errors


def stored(page):
    return page.evaluate("JSON.parse(localStorage.getItem('%s') || 'null')" % DATA_KEY)


def month(page, ym):
    st = stored(page) or {}
    return (st.get('months') or {}).get(ym) or {}


def group_of(page, ym, item_name):
    out = []
    for g in (month(page, ym).get('fixedGroups') or []):
        for it in (g.get('items') or []):
            if it.get('name') == item_name:
                out.append((g.get('name'), it))
    return out


def body_text(page):
    return page.evaluate("document.body.innerText")


def toast_text(page):
    return page.evaluate("document.querySelector('#toast').textContent || ''")


def shot(page, name, full=False):
    path = os.path.join(DOWNLOADS, name)
    page.screenshot(path=path, full_page=full)
    return path


def main():
    from playwright.sync_api import sync_playwright
    srv, port = serve()
    base = 'http://127.0.0.1:%d/index.html' % port

    with sync_playwright() as p:
        browser = p.chromium.launch(args=['--no-sandbox'])
        shots = []
        ctx, page, errors = new_page(browser, base, seed_state())

        # ---------------------------------------------------------- 12월 화면에서 11월 날짜로 입력
        check('처음 화면은 12월', '12월' in page.inner_text('.month-label'), page.inner_text('.month-label'))
        check('11월 달은 아직 없음', '2026-11' not in (stored(page).get('months') or {}),
              list((stored(page).get('months') or {}).keys()))
        page.click('#view [data-action="add-tx"]')
        page.wait_for_timeout(350)
        page.fill('#txDate', '2026-11-25')
        page.fill('#txAmount', '17000')
        page.fill('#txMemo', '넷플릭스')
        page.select_option('#txCat', '통신')
        page.select_option('#txMethodSelect', '신한카드')
        page.check('#txFixed')
        page.wait_for_timeout(250)
        check('고정지출 칸 열림', page.locator('#txFixedBody').is_visible())
        check('고정지출 그룹 칸 없음', page.locator('#txFixedGroup').count() == 0)
        check('새 그룹 이름 칸 없음', page.locator('#txFixedNewGroup').count() == 0)
        page.fill('#txFixedDay', '12') if False else page.select_option('#txFixedDay', '12')
        page.fill('#txFixedName', '넷플릭스')
        shots.append(shot(page, 'soso-fixed-month-txmodal.png'))
        page.click('#modalRoot [data-action="tx-save"]')
        page.wait_for_timeout(600)

        # ---------------------------------------------------------- 저장 결과
        nov = month(page, '2026-11')
        dec = month(page, '2026-12')
        check('11월 달이 만들어짐', bool(nov.get('ym')), nov.get('ym'))
        nov_tx = [t for t in (nov.get('txs') or []) if t.get('memo') == '넷플릭스']
        check('거래 내역이 입력한 11월에 들어감', len(nov_tx) == 1 and nov_tx[0].get('date') == '2026-11-25', nov.get('txs'))
        check('12월 거래 내역에는 들어가지 않음', not [t for t in (dec.get('txs') or []) if t.get('memo') == '넷플릭스'],
              dec.get('txs'))
        nov_hit = group_of(page, '2026-11', '넷플릭스')
        check('11월 고정지출에 통신 그룹으로 들어감', [x[0] for x in nov_hit] == ['통신'], nov_hit)
        check('11월 고정지출 예상·실지출 17,000',
              bool(nov_hit) and [nov_hit[0][1].get('expected'), nov_hit[0][1].get('actual')] == [17000, 17000], nov_hit)
        check('11월 고정지출 지출 일자 12일', bool(nov_hit) and nov_hit[0][1].get('day') == 12, nov_hit)
        dec_hit = group_of(page, '2026-12', '넷플릭스')
        check('12월에도 통신 그룹을 만들어 넣음', [x[0] for x in dec_hit] == ['통신'], dec_hit)
        check('12월은 예상만 17,000 · 실지출 0',
              bool(dec_hit) and [dec_hit[0][1].get('expected'), dec_hit[0][1].get('actual')] == [17000, 0], dec_hit)
        check('12월의 기존 국민카드 그룹은 그대로',
              any(g.get('name') == '국민카드' and len(g.get('items') or []) == 2 for g in (dec.get('fixedGroups') or [])))
        check('저장 토스트에 고정지출 안내', '고정지출' in toast_text(page), toast_text(page))

        # ---------------------------------------------------------- 11월 · 12월 고정지출 화면
        page.click('.tab[data-tab="fixed"]')
        page.wait_for_timeout(400)
        check('저장 뒤 고정지출 화면은 11월', '11월 고정지출' in body_text(page),
              [l for l in body_text(page).split('\n') if '고정지출 (예상' in l][:2])
        txt = body_text(page)
        check('11월 화면에 통신 카드와 넷플릭스', '통신' in txt and '넷플릭스' in txt)
        check('11월 통신 카드 예상·실 17,000', '예상 17,000 · 실 17,000' in txt,
              [l for l in txt.split('\n') if '17,000' in l][:3])
        shots.append(shot(page, 'soso-fixed-month-nov.png', full=True))

        page.click('[data-action="month-next"]')
        page.wait_for_timeout(400)
        check('다음 달(12월)로 이동', '12월 고정지출' in body_text(page),
              [l for l in body_text(page).split('\n') if '고정지출 (예상' in l][:2])
        txt = body_text(page)
        check('12월 화면에도 넷플릭스가 보임', '넷플릭스' in txt)
        nf_row = page.locator('.category-card', has_text='통신').locator('.gi-row', has_text='넷플릭스').first
        nf_exp = nf_row.locator('[data-action="fixed-expected"]').input_value()
        nf_act = nf_row.locator('[data-action="fixed-actual"]').input_value()
        check('12월 넷플릭스 예상 17,000 · 실지출 비어 있음', nf_exp == '17,000' and nf_act == '', [nf_exp, nf_act])
        check('12월 기존 항목도 그대로', '폰3+TV+인터넷' in txt and '가족 실비보험' in txt)
        shots.append(shot(page, 'soso-fixed-month-dec.png', full=True))
        check('콘솔·페이지 오류 없음', not errors, errors[:3])
        ctx.close()

        # ---------------------------------------------------------- 폰 390px
        ctx, page, errors = new_page(browser, base, seed_state(), width=390, height=844, mobile=True)
        page.click('#view [data-action="add-tx"]') if page.locator('#view [data-action="add-tx"]').count() else page.click('[data-action="add-tx"]')
        page.wait_for_timeout(350)
        page.fill('#txDate', '2026-11-20')
        page.fill('#txAmount', '9000')
        page.fill('#txMemo', '유튜브 프리미엄')
        page.select_option('#txCat', '통신')
        page.check('#txFixed')
        page.wait_for_timeout(250)
        page.select_option('#txFixedDay', '20')
        page.click('#modalRoot [data-action="tx-save"]')
        page.wait_for_timeout(600)
        nov_hit = group_of(page, '2026-11', '유튜브 프리미엄')
        check('모바일: 11월 고정지출에 통신 그룹으로 들어감', [x[0] for x in nov_hit] == ['통신'], nov_hit)
        dec_hit = group_of(page, '2026-12', '유튜브 프리미엄')
        check('모바일: 12월에도 이어짐', [x[0] for x in dec_hit] == ['통신'], dec_hit)
        page.click('.tab[data-tab="fixed"]')
        page.wait_for_timeout(400)
        overflow = page.evaluate("document.documentElement.scrollWidth - window.innerWidth")
        check('모바일: 가로 넘침 없음', overflow <= 1, overflow)
        shots.append(shot(page, 'soso-fixed-month-mobile.png', full=True))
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
