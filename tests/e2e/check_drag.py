#!/usr/bin/env python3
"""소소 가계부 · 카테고리 이름 수정 + 드래그 순서 변경 화면(E2E) 테스트 (v1.7.2)

실제 앱 화면(Playwright)으로 확인합니다.
  - 화살표(◀ ▶)가 사라지고 칩·계좌 카드에 손잡이(6점)가 생겼다
  - 카테고리 칩 ‘수정’ → 이름 바꾸기 모달 → 저장하면
      · 설정 목록의 같은 자리에서 이름이 바뀌고
      · 지난 모든 달의 내역(txs)·고정지출(items) 카테고리도 함께 바뀐다
      · 이체 내역은 그대로, 이미 있는 이름·기본 카테고리(기타)는 막는다
  - 카테고리 칩을 마우스로 끌어(HTML5 drag) 순서를 바꾸면 저장되고,
    내역 입력 드롭다운·빠른 입력 칩이 새 순서를 따른다
  - 통장·카드 카드를 손잡이로 끌어 같은 구분 안에서 순서를 바꾸면 저장되고,
    결제수단 목록(txMethodOptions)도 새 순서를 따른다
  - 모바일(390px·터치)에서도 손가락 드래그로 카테고리·계좌 순서가 바뀌고 가로 넘침이 없다
  - 콘솔 오류 0건

클라우드는 끈 상태로 돌리므로 실제 Firestore 문서는 건드리지 않습니다.
실행: python3 tests/e2e/check_drag.py
스크린샷: tests/e2e/shots/
"""
import functools
import http.server
import json
import os
import socketserver
import sys
import threading

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
SHOTS = os.path.join(HERE, 'shots')
LIBS = '/workspace/libs/usr/lib/x86_64-linux-gnu'

if os.path.isdir(LIBS) and LIBS not in os.environ.get('LD_LIBRARY_PATH', ''):
    env = dict(os.environ)
    env['LD_LIBRARY_PATH'] = LIBS + (':' + env['LD_LIBRARY_PATH'] if env.get('LD_LIBRARY_PATH') else '')
    os.execve(sys.executable, [sys.executable] + sys.argv, env)

from playwright.sync_api import sync_playwright

os.makedirs(SHOTS, exist_ok=True)

DATA_KEY = 'soso-ledger:data:v1'
FAILS = []


def check(name, cond, extra=''):
    if not cond:
        FAILS.append(name)
    print(('  ok   ' if cond else '  FAIL ') + name + (('   [' + str(extra) + ']') if extra and not cond else ''))


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


def serve():
    srv = socketserver.ThreadingTCPServer(('127.0.0.1', 0), functools.partial(Quiet, directory=ROOT))
    srv.daemon_threads = True
    port = srv.server_address[1]
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, 'http://127.0.0.1:%d/' % port


def fixed_item(iid, name, amount, category, day, method):
    return {'id': iid, 'name': name, 'expected': amount, 'actual': amount,
            'category': category, 'kind': 'fixed', 'day': day, 'method': method}


def seed_state():
    """지난 달·이번 달 기록(내역·고정지출·이체·수입)과 통장 3·카드 2를 넣어 둡니다."""
    return {
        'version': 1,
        'theme': 'mint',
        'settings': {
            'geminiKey': '', 'aiProvider': 'gemini', 'geminiModel': 'gemini-3.5-flash-lite',
            'ollamaUrl': 'http://localhost:11434', 'ollamaModel': 'qwen2.5vl:7b',
            'defaultMethod': '신한카드', 'defaultSalary': 0,
            'expenseCategories': ['식비', '생필품', '교통', '구독', '교육', '기타'],
            'incomeCategories': ['급여', '부수입', '기타수입'],
            'cloud': {'enabled': False, 'config': None, 'ledgerId': 'soso-home',
                      'docId': '', 'pinHash': '', 'includeKeys': False}
        },
        'months': {
            '2026-11': {
                'ym': '2026-11', 'salary': 4500000,
                'fixedGroups': [{'id': 'g11', 'name': '고정', 'items': [
                    fixed_item('i11', '넷플릭스', 17000, '구독', 12, '신한카드'),
                    fixed_item('i12', '급식비', 100000, '식비', 5, '신한카드')
                ]}],
                'txs': [
                    {'id': 't11', 'date': '2026-11-03', 'type': 'expense', 'category': '식비',
                     'memo': '하나로마트', 'amount': 38000, 'method': '신한카드', 'source': 'manual'},
                    {'id': 't12', 'date': '2026-11-20', 'type': 'transfer', 'category': '이체',
                     'memo': '저축 이체', 'amount': 100000, 'method': '', 'source': 'transfer'},
                    {'id': 't13', 'date': '2026-11-25', 'type': 'income', 'category': '급여',
                     'memo': '월급', 'amount': 3000000, 'method': '', 'source': 'manual'}
                ],
                'assets': {'deposit': 1000000, 'savings': 200000, 'invest': 0, 'debt': 0}
            },
            '2026-12': {
                'ym': '2026-12', 'salary': 4500000,
                'fixedGroups': [{'id': 'g21', 'name': '고정', 'items': [
                    fixed_item('i21', '넷플릭스', 17000, '구독', 12, '신한카드'),
                    fixed_item('i22', '급식비', 100000, '식비', 5, '신한카드')
                ]}],
                'txs': [
                    {'id': 't21', 'date': '2026-12-04', 'type': 'expense', 'category': '식비',
                     'memo': '동네 마트', 'amount': 42000, 'method': '신한카드', 'source': 'manual'},
                    {'id': 't22', 'date': '2026-12-05', 'type': 'expense', 'category': '교육',
                     'memo': '문제집', 'amount': 18000, 'method': '국민카드', 'source': 'manual'}
                ],
                'assets': {'deposit': 1000000, 'savings': 200000, 'invest': 0, 'debt': 0}
            }
        },
        'accounts': [
            {'id': 'acc-living', 'kind': 'bank', 'name': '생활비 통장', 'opening': 2000000, 'entries': []},
            {'id': 'acc-fixed', 'kind': 'bank', 'name': '고정지출 통장', 'opening': 1000000, 'entries': []},
            {'id': 'acc-travel', 'kind': 'bank', 'name': '여행 통장', 'opening': 300000, 'entries': []},
            {'id': 'acc-shinhan', 'kind': 'card', 'name': '신한카드', 'opening': 0, 'entries': []},
            {'id': 'acc-kb', 'kind': 'card', 'name': '국민카드', 'opening': 0, 'entries': []}
        ]
    }


INIT = """
(function () {
  try {
    if (!localStorage.getItem('%s')) localStorage.setItem('%s', %s);
  } catch (e) {}
})();
""" % (DATA_KEY, DATA_KEY, json.dumps(json.dumps(seed_state(), ensure_ascii=False)))


def new_page(browser, base, mobile=False):
    ctx = browser.new_context(
        viewport={'width': 390, 'height': 844} if mobile else {'width': 1440, 'height': 940},
        device_scale_factor=1, is_mobile=mobile, has_touch=mobile,
        service_workers='block', locale='ko-KR', timezone_id='Asia/Seoul'
    )
    page = ctx.new_page()
    errs = []
    page.on('console', lambda m: errs.append('[console.error] ' + m.text) if m.type == 'error' else None)
    page.on('pageerror', lambda e: errs.append('[pageerror] ' + str(e)))
    page.add_init_script(script=INIT)
    page.goto(base, wait_until='load')
    page.wait_for_timeout(500)
    return ctx, page, errs


def stored(page):
    return page.evaluate("JSON.parse(localStorage.getItem('%s') || 'null')" % DATA_KEY)


def cats(page, kind='expense'):
    key = 'incomeCategories' if kind == 'income' else 'expenseCategories'
    return ((stored(page) or {}).get('settings') or {}).get(key) or []


def chip_names(page, group=0):
    return page.eval_on_selector_all(
        '#categorySection .cat-group:nth-of-type(%d) .cat-name' % (group + 1),
        'els => els.map(e => e.textContent.trim())')


def open_settings(page):
    page.click('[data-action="open-settings"]')
    page.wait_for_timeout(400)


def toast_text(page):
    return page.evaluate("(document.querySelector('#toast') || {}).textContent || ''")


def month(page, ym):
    return ((stored(page) or {}).get('months') or {}).get(ym) or {}


def options(page, selector):
    return page.eval_on_selector_all(selector + ' option', 'els => els.map(e => e.textContent.trim())')


# ---- 터치 드래그 (모바일·태블릿) — 실제 TouchEvent 를 만들어 던집니다 ----
TOUCH_HELPER = """
(() => {
window.__touchDrag = function (step, x, y) {
  var target = document.elementFromPoint(x, y) || document.body;
  var t = new Touch({ identifier: 1, target: target, clientX: x, clientY: y,
                      pageX: x, pageY: y, screenX: x, screenY: y });
  var end = step === 'touchend' || step === 'touchcancel';
  var ev = new TouchEvent(step, {
    bubbles: true, cancelable: true, composed: true,
    touches: end ? [] : [t], targetTouches: end ? [] : [t], changedTouches: [t]
  });
  target.dispatchEvent(ev);
};
})()
"""


def touch_drag(page, from_sel, to_x, to_y, hold_ms=260):
    """손가락으로 꾹 눌러(hold_ms) 끌어 옮깁니다. from_sel 은 손잡이/칩 요소."""
    box = page.locator(from_sel).bounding_box()
    sx, sy = box['x'] + box['width'] / 2, box['y'] + box['height'] / 2
    page.evaluate(TOUCH_HELPER)
    page.evaluate("([s,x,y]) => window.__touchDrag(s,x,y)", ['touchstart', sx, sy])
    page.wait_for_timeout(hold_ms)
    for i in range(1, 6):
        page.evaluate("([s,x,y]) => window.__touchDrag(s,x,y)",
                      ['touchmove', sx + (to_x - sx) * i / 5, sy + (to_y - sy) * i / 5])
        page.wait_for_timeout(30)
    page.evaluate("([s,x,y]) => window.__touchDrag(s,x,y)", ['touchend', to_x, to_y])
    page.wait_for_timeout(400)


def center(sel, page):
    b = page.locator(sel).bounding_box()
    return b['x'] + b['width'] / 2, b['y'] + b['height'] / 2


# ------------------------------------------------------------------ 데스크톱

def expand_bank(page):
    """v1.9.0 — 통장 탭의 반복 이체 카드·통장 카드는 기본 접힘입니다. 검사 전에 펼칩니다."""
    page.wait_for_timeout(300)
    if page.locator('.rt-card.collapsed').count():
        page.click('.rt-head-toggle')
        page.wait_for_timeout(250)
    if page.locator('.acc-card.acc-collapsed').count():
        page.click('[data-action="acc-toggle-all"]')
        page.wait_for_timeout(300)


def desktop(browser, base):
    ctx, page, errs = new_page(browser, base)
    page.evaluate(TOUCH_HELPER)

    # 1) 화살표가 사라지고 손잡이·수정이 생겼는지
    open_settings(page)
    page.eval_on_selector('#categorySection', 'el => el.scrollIntoView()')
    page.wait_for_timeout(200)
    body = page.inner_text('#categorySection')
    check('카테고리 관리에 ◀ ▶ 없음', '◀' not in body and '▶' not in body, body[:120])
    check('화살표 버튼(.cat-move) 없음', page.locator('#categorySection .cat-move').count() == 0)
    names = chip_names(page)
    # v1.9.0 — 새 기본 카테고리 ‘대출이자’가 저장 목록 끝(기타 앞)에 한 번 추가됩니다.
    check('지출 칩 순서 그대로', names == ['식비', '생필품', '교통', '구독', '교육', '대출이자'], names)
    check('칩마다 손잡이', page.locator('#categorySection .cat-group:first-of-type .cat-grip').count() == 6)
    check('칩마다 수정 버튼', page.locator('#categorySection .cat-group:first-of-type .cat-edit').count() == 6)
    check('기타에는 손잡이·수정 없음',
          page.locator('#categorySection .cat-group:first-of-type .cat-chip.locked .cat-grip').count() == 0 and
          page.locator('#categorySection .cat-group:first-of-type .cat-chip.locked .cat-edit').count() == 0)
    page.screenshot(path=os.path.join(SHOTS, 'drag_settings_desktop.png'))

    # 2) 이름 수정 — 지난 기록까지 함께 바뀌는지
    page.click('#categorySection .cat-chip[data-drag-key="식비"] .cat-edit')
    page.wait_for_timeout(300)
    modal = page.inner_text('#modalRoot')
    check('이름 수정 모달이 열림', '카테고리 이름 바꾸기' in modal and '기존 이름' in modal, modal[:160])
    check('기존 이름이 채워짐', page.input_value('#catRenameInput') == '식비', page.input_value('#catRenameInput'))
    page.fill('#catRenameInput', '밥값')
    page.click('[data-action="cat-rename-save"]')
    page.wait_for_timeout(500)
    check('수정 뒤 설정으로 돌아옴', '카테고리 관리' in page.inner_text('#modalRoot'))
    check('칩 이름이 바뀜 · 같은 자리', chip_names(page)[0] == '밥값', chip_names(page))
    check('설정 목록도 바뀜', cats(page)[0] == '밥값' and '식비' not in cats(page), cats(page))
    t11 = [t for t in month(page, '2026-11').get('txs', []) if t['id'] == 't11']
    check('지난달 내역 카테고리 함께 바뀜', t11 and t11[0]['category'] == '밥값', t11)
    t21 = [t for t in month(page, '2026-12').get('txs', []) if t['id'] == 't21']
    check('이번 달 내역 카테고리 함께 바뀜', t21 and t21[0]['category'] == '밥값', t21)
    items = [i for g in month(page, '2026-11').get('fixedGroups', []) for i in g.get('items', [])]
    check('지난달 고정지출 카테고리 함께 바뀜',
          [i['category'] for i in items if i['id'] == 'i12'] == ['밥값'], items)
    items2 = [i for g in month(page, '2026-12').get('fixedGroups', []) for i in g.get('items', [])]
    check('이번 달 고정지출 카테고리 함께 바뀜',
          [i['category'] for i in items2 if i['id'] == 'i22'] == ['밥값'], items2)
    tr = [t for t in month(page, '2026-11').get('txs', []) if t['id'] == 't12']
    check('이체 내역은 그대로', tr and tr[0]['category'] == '이체', tr)
    inc = [t for t in month(page, '2026-11').get('txs', []) if t['id'] == 't13']
    check('수입 내역은 그대로', inc and inc[0]['category'] == '급여', inc)
    check('토스트에 바뀐 기록 수 안내', '이름을 바꿨어요' in toast_text(page), toast_text(page))
    page.screenshot(path=os.path.join(SHOTS, 'drag_settings_renamed.png'))

    # 2b) 중복 이름은 막는다
    page.click('#categorySection .cat-chip[data-drag-key="밥값"] .cat-edit')
    page.wait_for_timeout(250)
    page.fill('#catRenameInput', '구독')
    page.click('[data-action="cat-rename-save"]')
    page.wait_for_timeout(350)
    check('이미 있는 이름은 막힘', '이미 목록에 있는 카테고리' in toast_text(page), toast_text(page))
    check('막히면 모달이 그대로', '카테고리 이름 바꾸기' in page.inner_text('#modalRoot'))
    page.click('[data-action="cat-rename-cancel"]')
    page.wait_for_timeout(350)
    check('취소하면 설정으로 돌아옴', '카테고리 관리' in page.inner_text('#modalRoot'))
    check('취소하면 이름 그대로', chip_names(page)[0] == '밥값', chip_names(page))

    # 3) 카테고리 마우스 드래그 (교육 → 맨 앞)
    page.eval_on_selector('#categorySection', 'el => el.scrollIntoView()')
    page.wait_for_timeout(200)
    src = page.locator('#categorySection .cat-chip[data-drag-key="교육"]')
    dst = page.locator('#categorySection .cat-chip[data-drag-key="밥값"]')
    src.scroll_into_view_if_needed()
    src.drag_to(dst, target_position={'x': 4, 'y': 12})
    page.wait_for_timeout(450)
    after = chip_names(page)
    check('마우스로 카테고리 순서 바꿈', after[0] == '교육' and after[1] == '밥값', after)
    saved = cats(page)
    check('바뀐 순서가 저장됨', saved[0] == '교육' and saved[-1] == '기타', saved)
    check('기타는 맨 끝 고정', saved[-1] == '기타', saved)
    page.screenshot(path=os.path.join(SHOTS, 'drag_settings_after_drag.png'))

    # 새로고침해도 유지 + 내역 입력·빠른 입력이 새 순서
    page.click('[data-action="close-modal"]')
    page.wait_for_timeout(200)
    page.click('[data-action="add-tx"]')
    page.wait_for_timeout(300)
    tx_cats = options(page, '#txCat')
    check('내역 입력 카테고리도 새 순서', tx_cats[0] == '교육' and tx_cats[1] == '밥값', tx_cats[:4])
    page.click('[data-action="close-modal"]')
    page.wait_for_timeout(200)
    page.click('[data-action="open-quick"]')
    page.wait_for_timeout(400)
    quick = page.eval_on_selector_all('#quickCats .quick-chip', """els => els.map(function (b) {
        var c = b.cloneNode(true); var e = c.querySelector('.qc-emoji'); if (e) e.remove();
        return c.textContent.trim(); })""")
    check('빠른 입력 칩도 새 순서', quick.index('교육') < quick.index('밥값'), quick[:5])
    page.click('[data-action="close-quick"]')
    page.wait_for_timeout(250)

    # 4) 통장 드래그 — 같은 구분 안에서만
    page.click('.tab[data-tab="reserve"]')
    expand_bank(page)
    page.wait_for_timeout(400)
    check('통장 카드에 ◀ ▶ 없음', page.locator('.acc-grid .ord-btn').count() == 0)
    banks = page.eval_on_selector_all('.acc-grid .acc-card .acc-name', 'els => els.map(e => e.textContent.trim())')
    check('통장 카드에 손잡이', page.locator('.acc-grid .acc-card .acc-grip').count() == 3, banks)
    src = page.locator('.acc-grid .acc-card').nth(2).locator('.acc-grip')
    dst = page.locator('.acc-grid .acc-card').nth(0)
    src.scroll_into_view_if_needed()
    src.drag_to(dst, target_position={'x': 120, 'y': 12})
    page.wait_for_timeout(450)
    after = page.eval_on_selector_all('.acc-grid .acc-card .acc-name', 'els => els.map(e => e.textContent.trim())')
    check('통장 순서 바꿈', after[0].endswith('여행 통장') and after[1].endswith('생활비 통장'), after)
    acc_order = [a['name'] for a in (stored(page) or {}).get('accounts', [])]
    check('계좌 순서 저장', acc_order[:3] == ['여행 통장', '생활비 통장', '고정지출 통장'], acc_order)
    check('카드 순서는 그대로', acc_order[3:] == ['신한카드', '국민카드'], acc_order)
    page.screenshot(path=os.path.join(SHOTS, 'drag_bank_desktop.png'), full_page=True)

    page.click('.tab[data-tab="monthly"]')
    page.wait_for_timeout(300)
    page.click('[data-action="add-tx"]')
    page.wait_for_timeout(300)
    methods = page.eval_on_selector_all('#txMethodSelect option', 'els => els.map(e => e.textContent.trim())')
    check('결제수단 목록도 새 통장 순서', methods[2] == '[통장] 여행 통장' and methods[3] == '[통장] 생활비 통장', methods)
    page.click('[data-action="close-modal"]')
    page.wait_for_timeout(200)

    # 5) 카드 드래그
    page.click('.tab[data-tab="card"]')
    page.wait_for_timeout(400)
    check('카드 탭에 ◀ ▶ 없음', page.locator('.acc-grid .ord-btn').count() == 0)
    src = page.locator('.acc-grid .acc-card').nth(1).locator('.acc-grip')
    dst = page.locator('.acc-grid .acc-card').nth(0)
    src.scroll_into_view_if_needed()
    src.drag_to(dst, target_position={'x': 160, 'y': 14})
    page.wait_for_timeout(450)
    after = page.eval_on_selector_all('.acc-grid .acc-card .acc-name', 'els => els.map(e => e.textContent.trim())')
    check('카드 순서 바꿈', after[0].endswith('국민카드') and after[1].endswith('신한카드'), after)
    acc_order = [a['name'] for a in (stored(page) or {}).get('accounts', [])]
    check('카드 순서 저장 · 통장 순서 유지',
          acc_order == ['여행 통장', '생활비 통장', '고정지출 통장', '국민카드', '신한카드'], acc_order)
    page.screenshot(path=os.path.join(SHOTS, 'drag_card_desktop.png'), full_page=True)

    # 6) 새로고침해도 그대로
    page.reload(wait_until='load')
    page.wait_for_timeout(600)
    open_settings(page)
    page.eval_on_selector('#categorySection', 'el => el.scrollIntoView()')
    page.wait_for_timeout(150)
    check('새로고침 뒤 카테고리 순서 유지', chip_names(page)[0] == '교육', chip_names(page))
    check('새로고침 뒤 이름 유지', chip_names(page)[1] == '밥값', chip_names(page))
    check('설정에 버전 표시', __import__('re').search(r'버전\s+\d+\.\d+\.\d+', page.inner_text('#modalRoot')) is not None, page.inner_text('#modalRoot')[-120:])
    check('데스크톱 콘솔 오류 없음', not errs, errs[:4])
    ctx.close()


# ------------------------------------------------------------------ 모바일
def mobile(browser, base):
    ctx, page, errs = new_page(browser, base, mobile=True)
    page.evaluate(TOUCH_HELPER)

    open_settings(page)
    page.wait_for_timeout(200)
    names = chip_names(page)
    check('모바일: 칩에 손잡이·수정', page.locator('#categorySection .cat-grip').count() >= 5)

    # 손가락으로 칩 드래그 — 교통(3번째)을 맨 앞으로
    before = chip_names(page)
    chip = '#categorySection .cat-chip[data-drag-key="교통"] .cat-grip'
    page.locator(chip).scroll_into_view_if_needed()
    box0 = page.locator('#categorySection .cat-chip[data-drag-key="식비"]').bounding_box()
    touch_drag(page, chip, box0['x'] + 6, box0['y'] + box0['height'] / 2)
    after = chip_names(page)
    check('모바일: 손가락으로 카테고리 순서 바꿈', after[0] == '교통' and after[1] == '식비', (before, after))
    check('모바일: 바뀐 순서 저장', cats(page)[0] == '교통', cats(page))
    page.screenshot(path=os.path.join(SHOTS, 'drag_settings_mobile.png'))

    page.click('[data-action="close-modal"]')
    page.wait_for_timeout(200)

    # 손가락으로 통장 드래그 — 여행 통장을 맨 앞으로
    page.click('.tab[data-tab="reserve"]')
    expand_bank(page)
    page.wait_for_timeout(400)
    before = page.eval_on_selector_all('.acc-grid .acc-card .acc-name', 'els => els.map(e => e.textContent.trim())')
    handle = '.acc-grid .acc-card:nth-of-type(3) .acc-grip'
    page.locator(handle).scroll_into_view_if_needed()
    box0 = page.locator('.acc-grid .acc-card').nth(0).bounding_box()
    touch_drag(page, handle, box0['x'] + 120, box0['y'] + 14)
    after = page.eval_on_selector_all('.acc-grid .acc-card .acc-name', 'els => els.map(e => e.textContent.trim())')
    check('모바일: 손가락으로 통장 순서 바꿈', after[0].endswith('여행 통장'), (before, after))
    acc_order = [a['name'] for a in (stored(page) or {}).get('accounts', [])]
    check('모바일: 계좌 순서 저장', acc_order[0] == '여행 통장', acc_order)
    page.screenshot(path=os.path.join(SHOTS, 'drag_bank_mobile.png'), full_page=True)

    over = page.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth')
    check('모바일 가로 넘침 없음', over <= 1, over)
    check('모바일 콘솔 오류 없음', not errs, errs[:4])
    ctx.close()


def main():
    srv, base = serve()
    try:
        with sync_playwright() as p:
            chrome = os.environ.get('PLAYWRIGHT_CHROMIUM') or None
            if chrome:
                browser = p.chromium.launch(executable_path=chrome, args=['--no-sandbox'])
            else:
                try:
                    browser = p.chromium.launch()
                except Exception:
                    browser = p.chromium.launch(args=['--no-sandbox'])
            desktop(browser, base)
            mobile(browser, base)
            browser.close()
    finally:
        srv.shutdown()
    print('-' * 60)
    print('%d failed' % len(FAILS) if FAILS else 'ALL DRAG CHECKS PASSED')
    return 1 if FAILS else 0


if __name__ == '__main__':
    sys.exit(main())
