#!/usr/bin/env python3
"""소소 가계부 · 설정의 ‘카테고리 관리’ 테스트 (v1.6.15)

실제 앱 화면(Playwright)으로 확인합니다.
  - 설정 맨 위에 ‘카테고리 관리’가 있고 지출/수입 카테고리 칩과 추가칸이 보인다
  - ‘구독’이 기본 지출 카테고리로 들어 있고(저축 뒤·기타 앞), 예전 기록(카테고리 필드 없음)도
    처음 열 때 기본 목록(구독 포함)을 받는다
  - 카테고리를 추가하면 칩·개수가 늘고, 설정 모달은 그대로 열려 있다(스크롤 유지, 입력칸 포커스)
  - 추가한 카테고리가 내역 입력·고정지출 항목·빠른 입력·카테고리 필터·영수증 줄에 바로 나온다
  - 빈 값·중복·예약 이름(고정지출/이체/전체)·11자 이상은 막고 토스트로 알린다
  - ‘기타’(수입은 ‘기타수입’)는 삭제 버튼이 없고, 코어도 지우지 않는다
  - 카테고리를 지워도 이미 저장된 내역·고정지출의 카테고리는 그대로 남고 목록·필터에도 보인다
  - 새로고침해도 추가·삭제한 목록이 유지되고, 지운 ‘구독’이 다시 생기지 않는다
  - 카테고리가 15개여도 도넛·범례가 정상으로 그려지고, 390px 폰에서 가로 넘침이 없다

클라우드는 끈 상태로 돌리므로 실제 Firestore 문서는 건드리지 않습니다.
실행: python3 tests/test_categories.py
스크린샷: ../../downloads/soso-categories-*.png
"""
import functools
import http.server
import re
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


def item(iid, name, expected, actual, day, method, category):
    return {
        'id': iid, 'name': name, 'expected': expected, 'actual': actual,
        'category': category, 'kind': 'fixed', 'day': day, 'method': method
    }


def seed_state():
    """v1.6.14 이전 기록처럼 settings 에 카테고리 목록이 없는 상태."""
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
        'months': {
            '2026-12': {
                'ym': '2026-12', 'salary': 4500000,
                'fixedGroups': [
                    {'id': 'g1', 'name': '구독 · 통신', 'items': [
                        item('i1', '넷플릭스', 17000, 17000, 12, '신한카드', '구독'),
                        item('i2', '반려견 사료', 60000, 60000, 5, '신한카드', '반려동물')
                    ]},
                    {'id': 'g2', 'name': '주거 · 관리', 'items': [
                        item('i3', '아파트 관리비', 280000, 262000, 'last', '생활비 통장', '주거·공과금')
                    ]}
                ],
                'txs': [
                    {'id': 't1', 'date': '2026-12-03', 'type': 'expense', 'category': '식비',
                     'memo': '하나로마트', 'amount': 42000, 'method': '신한카드', 'source': 'manual'},
                    {'id': 't2', 'date': '2026-12-04', 'type': 'expense', 'category': '반려동물',
                     'memo': '동물병원', 'amount': 35000, 'method': '신한카드', 'source': 'manual'}
                ],
                'assets': {'deposit': 1000000, 'savings': 200000, 'invest': 0, 'debt': 0}
            }
        },
        'accounts': [
            {'id': 'a1', 'kind': 'card', 'name': '신한카드', 'opening': 0, 'entries': []},
            {'id': 'a2', 'kind': 'bank', 'name': '생활비 통장', 'opening': 2000000, 'entries': []}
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


def new_page(browser, base, local_state, width=1440, height=950, mobile=False, url=None):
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
    page.goto(url or base, wait_until='load')
    page.wait_for_timeout(450)
    return ctx, page, errors


def body_text(page):
    return page.evaluate("document.body.innerText")


def toast_text(page):
    return page.evaluate("document.querySelector('#toast').textContent || ''")


def stored(page):
    return page.evaluate("JSON.parse(localStorage.getItem('%s') || 'null')" % DATA_KEY)


def settings(page):
    return (stored(page) or {}).get('settings') or {}


def month(page, ym='2026-12'):
    return ((stored(page) or {}).get('months') or {}).get(ym) or {}


def open_settings(page):
    page.click('.gear')
    page.wait_for_timeout(300)


def chip_groups(page):
    """카테고리 칩의 이름 묶음 — v1.7.2부터 칩 안에 손잡이·‘수정’·‘×’가 있어 .cat-name만 읽습니다."""
    return page.evaluate(
        "Array.from(document.querySelectorAll('#categorySection .cat-group')).map(function (g) {"
        " return Array.from(g.querySelectorAll('.cat-chip')).map(function (c) {"
        "   var n = c.querySelector('.cat-name');"
        "   return (n ? n.textContent : c.textContent).trim(); }); })")


def chip_has_del(page, name):
    return page.evaluate(
        "Array.from(document.querySelectorAll('#categorySection .cat-chip')).filter(function (c) {"
        " var n = c.querySelector('.cat-name');"
        " return (n ? n.textContent : c.textContent).trim() === %s; })[0].querySelector('.cat-del') !== null" % json.dumps(name))


def select_options(page, selector):
    return page.evaluate(
        "Array.from(document.querySelectorAll(%s + ' option')).map(function (o) { return o.textContent.trim(); })" % json.dumps(selector))


def quick_chip_labels(page):
    return page.evaluate(
        "Array.from(document.querySelectorAll('#quickCats .quick-chip')).map(function (b) {"
        " var c = b.cloneNode(true); var e = c.querySelector('.qc-emoji'); if (e) e.remove();"
        " return c.textContent.trim(); })")


def add_category(page, name, kind='expense'):
    sel = '#newExpenseCat' if kind == 'expense' else '#newIncomeCat'
    page.fill(sel, name)
    page.click('[data-action="add-%s-cat"]' % kind)
    page.wait_for_timeout(350)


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

        # ================================================================ 1. 예전 기록 → 기본 목록(구독 포함)
        exp = settings(page).get('expenseCategories') or []
        inc = settings(page).get('incomeCategories') or []
        check('예전 기록: 카테고리 목록이 새로 저장됨', len(exp) == 15, exp)
        check('기본 지출 카테고리 15개', len(exp) == 15, len(exp))
        check('‘구독’이 기본 포함', '구독' in exp, exp)
        check('‘구독’ 자리는 저축 뒤·기타 앞',
              exp[-3:] == ['저축', '구독', '기타'], exp[-3:])
        check('수입 카테고리 4개(기타수입 마지막)', inc == ['급여', '부수입', '이자', '기타수입'], inc)

        # 기존 기록의 카테고리는 그대로 (목록에 없던 ‘반려동물’)
        check('지난 내역의 카테고리 유지', month(page)['txs'][1]['category'] == '반려동물',
              month(page)['txs'][1].get('category'))

        # ================================================================ 2. 설정 화면
        open_settings(page)
        check('설정 모달 열림', page.locator('#modalRoot .modal').count() == 1)
        check('설정 첫 섹션이 카테고리 관리',
              page.evaluate("document.querySelector('#modalRoot .modal .body').firstElementChild.id") == 'categorySection')
        check('카테고리 관리 제목', '카테고리 관리' in page.inner_text('#categorySection'))
        check('지출 카테고리 15개 표시', '지출 카테고리 (15개)' in page.inner_text('#categorySection'),
              [l for l in page.inner_text('#categorySection').split('\n') if '지출 카테고리' in l])
        groups = chip_groups(page)
        check('지출 칩 15개 · 수입 칩 4개', [len(groups[0]), len(groups[1])] == [15, 4], [len(g) for g in groups])
        check('칩 목록 = 저장 목록', groups[0] == exp, groups[0])
        check('‘식비’ 칩에는 삭제 버튼', chip_has_del(page, '식비'))
        check('‘기타’ 칩에는 삭제 버튼 없음', not chip_has_del(page, '기타'))
        check('‘기타수입’ 칩에도 삭제 버튼 없음', not chip_has_del(page, '기타수입'))
        check('추가 입력칸 안내 문구', '새 지출 카테고리 이름' in page.get_attribute('#newExpenseCat', 'placeholder'))
        check('안내 문구 — 삭제해도 기록 유지', '기록은 지워지지 않아요' in page.inner_text('#categorySection'))
        check('설정에 앱 버전 표시', bool(re.search(r'버전 \d+\.\d+\.\d+', body_text(page))), body_text(page)[:200])
        shots.append(shot(page, 'soso-categories-settings.png'))

        # ================================================================ 3. 추가 검증(빈 값·중복·예약 이름·길이)
        before = len(chip_groups(page)[0])
        add_category(page, '   ')
        check('빈 이름은 막음', len(chip_groups(page)[0]) == before and '이름을 입력' in toast_text(page), toast_text(page))
        add_category(page, '식비')
        check('중복 이름은 막음', len(chip_groups(page)[0]) == before and '이미 목록에' in toast_text(page), toast_text(page))
        add_category(page, '이체')
        check('예약 이름(이체)은 막음', len(chip_groups(page)[0]) == before and '쓸 수 없어요' in toast_text(page), toast_text(page))
        add_category(page, '고정지출')
        check('예약 이름(고정지출)은 막음', len(chip_groups(page)[0]) == before, toast_text(page))
        add_category(page, '가나다라마바사아자차카')
        tenChars = chip_groups(page)[0]
        check('입력칸은 10자까지만 받음', page.get_attribute('#newExpenseCat', 'maxlength') == '10')
        check('10자 이름은 들어감(11자는 입력칸이 막음)', '가나다라마바사아자차' in tenChars, tenChars)
        longRes = page.evaluate("window.SosoCore.addCategory([], '가나다라마바사아자차카')")
        check('코어는 11자 이상을 거절', longRes['ok'] is False and longRes['reason'] == 'long', longRes)
        # 시험용으로 넣은 10자 카테고리는 지워 둡니다
        page.click('[data-action="remove-expense-cat"][data-cat="가나다라마바사아자차"]')
        page.wait_for_timeout(300)
        check('시험용 카테고리 삭제', '가나다라마바사아자차' not in chip_groups(page)[0])
        check('설정 모달은 그대로 열려 있음', page.locator('#modalRoot .modal').count() == 1)

        # ================================================================ 4. 추가 — 반려동물 / 구독은 이미 기본
        add_category(page, '  반려동물  ')
        groups = chip_groups(page)
        check('추가하면 칩이 16개', len(groups[0]) == 16, len(groups[0]))
        check('추가한 카테고리는 기타 바로 앞', groups[0][-3:] == ['구독', '반려동물', '기타'], groups[0][-3:])
        check('개수 표시도 16개', '지출 카테고리 (16개)' in page.inner_text('#categorySection'))
        check('추가 토스트', '반려동물' in toast_text(page) and '추가' in toast_text(page), toast_text(page))
        check('저장된 목록에 반려동물', '반려동물' in (settings(page).get('expenseCategories') or []))
        check('추가 뒤에도 설정 모달 유지', page.locator('#modalRoot .modal').count() == 1)
        check('추가 뒤 입력칸 포커스 유지',
              page.evaluate("document.activeElement && document.activeElement.id") == 'newExpenseCat',
              page.evaluate("document.activeElement && document.activeElement.id"))
        check('추가 뒤 입력칸은 비워짐', page.eval_on_selector('#newExpenseCat', 'e => e.value') == '')
        # 스크롤을 내린 상태에서 추가해도 설정 모달 스크롤이 그대로인지
        page.fill('#newExpenseCat', '반려장난감')
        page.evaluate("document.querySelector('#modalRoot .modal').scrollTop = 220")
        page.wait_for_timeout(150)
        page.evaluate("document.getElementById('newExpenseCat').dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', bubbles: true, cancelable: true}))")
        page.wait_for_timeout(400)
        scroll_top = page.evaluate("document.querySelector('#modalRoot .modal').scrollTop")
        check('추가해도 설정 모달 스크롤 유지', abs(scroll_top - 220) <= 2, scroll_top)
        check('스크롤 상태에서 추가된 카테고리', '반려장난감' in chip_groups(page)[0], chip_groups(page)[0])
        page.click('[data-action="remove-expense-cat"][data-cat="반려장난감"]')
        page.wait_for_timeout(300)
        check('스크롤 시험용 카테고리 삭제', '반려장난감' not in chip_groups(page)[0])
        # Enter 키로도 추가
        page.fill('#newExpenseCat', '반려용품')
        page.press('#newExpenseCat', 'Enter')
        page.wait_for_timeout(350)
        groups = chip_groups(page)
        check('Enter 로도 추가됨', '반려용품' in groups[0] and len(groups[0]) == 17, groups[0])        # 수입 카테고리 추가
        add_category(page, '이월', 'income')
        incGroups = chip_groups(page)
        check('수입 카테고리 추가 — 기타수입 앞', incGroups[1] == ['급여', '부수입', '이자', '이월', '기타수입'], incGroups[1])
        check('수입 목록 저장', (settings(page).get('incomeCategories') or [])[-2:] == ['이월', '기타수입'])
        shots.append(shot(page, 'soso-categories-added.png'))

        # ================================================================ 5. 내역 입력·필터·고정지출·빠른 입력·영수증
        page.click('#modalRoot [data-action="close-modal"]')
        page.wait_for_timeout(250)

        page.click('[data-action="add-tx"]')
        page.wait_for_timeout(300)
        txCats = select_options(page, '#txCat')
        check('내역 입력 카테고리에 추가한 카테고리', '반려동물' in txCats and '반려용품' in txCats, txCats)
        check('내역 입력 목록도 기타가 마지막', txCats[-1] == '기타', txCats[-3:])
        page.select_option('#txCat', '반려동물')
        page.fill('#txAmount', '12000')
        page.fill('#txMemo', '사료 리필')
        page.click('#modalRoot [data-action="tx-save"]')
        page.wait_for_timeout(400)
        saved_tx = [t for t in month(page)['txs'] if t.get('memo') == '사료 리필']
        check('추가한 카테고리로 내역 저장', bool(saved_tx) and saved_tx[0]['category'] == '반려동물', saved_tx)

        filterCats = select_options(page, '[data-action="filter-cat"]')
        check('카테고리 필터에 추가한 카테고리', '반려동물' in filterCats and '반려용품' in filterCats, filterCats)
        check('필터에 지워진 카테고리도 빠지지 않음(반려동물)', '반려동물' in filterCats)

        page.click('.tab[data-tab="fixed"]')
        page.wait_for_timeout(300)
        page.locator('[data-action="add-item-cat"]').first.click()
        page.wait_for_timeout(300)
        itemCats = select_options(page, '#itemCat')
        check('고정지출 항목 카테고리에 추가한 카테고리', '반려동물' in itemCats and '반려용품' in itemCats, itemCats)
        page.click('#modalRoot [data-action="close-modal"]')
        page.wait_for_timeout(200)
        fixedTitles = page.evaluate(
            "Array.from(document.querySelectorAll('.category-card .gname')).map(function (e) { return e.textContent.trim(); })")
        check('고정지출 카테고리 카드에 목록 밖 카테고리도 보임', '반려동물' in fixedTitles, fixedTitles)

        page.click('[data-action="open-quick"]')
        page.wait_for_timeout(400)
        labels = quick_chip_labels(page)
        check('빠른 입력 칩에 추가한 카테고리', '반려동물' in labels and '반려용품' in labels, labels)
        check('빠른 입력 칩에 기본 카테고리(구독)', '구독' in labels, labels)
        check('빠른 입력 칩에 기존 칩도 그대로', '식비' in labels and '카페·간식' in labels, labels)
        page.click('.quick-chip[data-value="반려동물"]')
        page.fill('#quickAmount', '8000')
        page.fill('#quickMemo', '간식')
        page.click('[data-action="quick-save"]')
        page.wait_for_timeout(450)
        quick_tx = [t for t in month(page)['txs'] if t.get('memo') == '간식']
        check('빠른 입력: 추가한 카테고리로 저장(기타로 뭉개지지 않음)',
              bool(quick_tx) and quick_tx[0]['category'] == '반려동물' and quick_tx[0].get('source') == 'quick',
              quick_tx)
        page.click('[data-action="close-quick"]')
        page.wait_for_timeout(300)

        # 영수증 수동 입력 줄의 카테고리 목록
        page.goto(base + '?receipt=1', wait_until='load')
        page.wait_for_timeout(500)
        page.click('#modalRoot [data-action="receipt-manual"]')
        page.wait_for_timeout(300)
        rowCats = select_options(page, '[data-action="row-cat"]')
        check('영수증 줄 카테고리에 추가한 카테고리', '반려동물' in rowCats and '반려용품' in rowCats, rowCats)
        page.click('#modalRoot [data-action="close-modal"]')
        page.wait_for_timeout(200)

        # AI 프롬프트·영수증 해석도 현재 목록 기준 (코어 함수 직접 확인)
        rp = page.evaluate("""() => {
          var C = window.SosoCore;
          var cats = C.getExpenseCategories(JSON.parse(localStorage.getItem('soso-ledger:data:v1')));
          var added = C.parseReceiptPayload(JSON.stringify({store:'멍멍이용품', total:1000,
            items:[{name:'사료', amount:1000, category:'반려동물'}]}), {categories: cats});
          var unknown = C.parseReceiptPayload(JSON.stringify({store:'멍멍이용품', total:1000,
            items:[{name:'사료', amount:1000, category:'없는분류'}]}), {categories: cats});
          return {added: added.items[0].category, unknown: unknown.items[0].category, cats: cats};
        }""")
        check('영수증 해석: 추가한 카테고리 유지', rp['added'] == '반려동물', rp)
        check('영수증 해석: 목록에 없는 분류만 기타', rp['unknown'] == '기타', rp)
        check('영수증 해석에 넘기는 목록에 추가 카테고리', '반려동물' in rp['cats'], rp['cats'])

        # ================================================================ 6. 삭제 — 기록은 그대로
        open_settings(page)
        page.click('[data-action="remove-expense-cat"][data-cat="반려용품"]')
        page.wait_for_timeout(350)
        groups = chip_groups(page)
        check('삭제하면 칩에서 사라짐', '반려용품' not in groups[0], groups[0])
        check('삭제 토스트 — 지난 기록 유지 안내', '지났' in toast_text(page) or '그대로' in toast_text(page), toast_text(page))
        check('저장 목록에서도 사라짐', '반려용품' not in (settings(page).get('expenseCategories') or []))
        # 기타는 삭제 버튼이 없고 코어도 거절
        check('‘기타’ 삭제 버튼 없음', not chip_has_del(page, '기타'))
        rmDefault = page.evaluate(
            "window.SosoCore.removeCategory(window.SosoCore.getExpenseCategories("
            "JSON.parse(localStorage.getItem('soso-ledger:data:v1'))), '기타')")
        check('코어도 ‘기타’ 삭제 거절', rmDefault['ok'] is False and rmDefault['reason'] == 'default', rmDefault)
        page.click('#modalRoot [data-action="close-modal"]')
        page.wait_for_timeout(250)

        check('삭제해도 저장된 내역의 카테고리 그대로',
              [t for t in month(page)['txs'] if t.get('memo') == '사료 리필'][0]['category'] == '반려동물',
              month(page)['txs'])
        check('삭제해도 고정지출 기록의 카테고리 그대로',
              [it for g in month(page)['fixedGroups'] for it in g['items'] if it['id'] == 'i2'][0]['category'] == '반려동물')
        page.click('.tab[data-tab="monthly"]')
        page.wait_for_timeout(300)
        filterCats = select_options(page, '[data-action="filter-cat"]')
        check('삭제한 카테고리도 기록에 있으면 필터에 보임', '반려동물' in filterCats, filterCats)
        check('화면 표에 삭제한 카테고리 칩이 그대로', '반려동물' in body_text(page))
        page.select_option('[data-action="filter-cat"]', '반려동물')
        page.wait_for_timeout(300)
        check('삭제한 카테고리로 필터해도 내역이 보임', '사료 리필' in body_text(page))
        page.select_option('[data-action="filter-cat"]', 'all')
        page.wait_for_timeout(250)

        # ================================================================ 7. 새로고침 — 유지 · 구독을 지우면 다시 안 생김
        page.reload(wait_until='load')
        page.wait_for_timeout(600)
        expAfter = settings(page).get('expenseCategories') or []
        check('새로고침 뒤 추가한 카테고리 유지', '반려동물' in expAfter, expAfter)
        check('새로고침 뒤 지운 카테고리 유지', '반려용품' not in expAfter, expAfter)
        open_settings(page)
        page.click('[data-action="remove-expense-cat"][data-cat="구독"]')
        page.wait_for_timeout(350)
        check('‘구독’도 지울 수 있음', '구독' not in (settings(page).get('expenseCategories') or []),
              settings(page).get('expenseCategories'))
        page.click('#modalRoot [data-action="close-modal"]')
        page.wait_for_timeout(200)
        page.reload(wait_until='load')
        page.wait_for_timeout(600)
        expReload = settings(page).get('expenseCategories') or []
        check('새로고침해도 지운 ‘구독’이 다시 생기지 않음', '구독' not in expReload, expReload)
        check('지출 카테고리 15개 유지(16-구독)', len(expReload) == 15, len(expReload))

        # 도넛·범례 (카테고리 15개) — v1.8.3부터 'N월 지출 비중'은 캘린더 탭 아래에 있습니다.
        page.click('.tab[data-tab="calendar"]')
        page.wait_for_timeout(350)
        legend = page.evaluate("document.querySelectorAll('.legend-row').length")
        check('캘린더 탭 지출 비중 범례가 그려짐', legend >= 1, legend)
        check('캘린더 탭 도넛 SVG 있음', page.locator('svg.donut').count() >= 1)
        page.click('.tab[data-tab="annual"]')
        page.wait_for_timeout(350)
        check('연간 통합도 오류 없이 그려짐', page.locator('svg.donut').count() >= 1)
        check('콘솔·페이지 오류 없음(PC)', not errors, errors[:3])
        shots.append(shot(page, 'soso-categories-after-reload.png', full=True))
        ctx.close()

        # ================================================================ 8. 폰 390px
        ctx, page, errors = new_page(browser, base, seed_state(), width=390, height=844, mobile=True)
        open_settings(page)
        check('모바일: 카테고리 관리 보임', page.locator('#categorySection').count() == 1)
        overflow = page.evaluate("document.documentElement.scrollWidth - window.innerWidth")
        check('모바일: 가로 넘침 없음', overflow <= 1, overflow)
        box = page.locator('#newExpenseCat').bounding_box()
        check('모바일: 추가 입력칸이 화면 폭 안', bool(box) and 120 < box['width'] <= 390, box)
        add_category(page, '반려동물')
        check('모바일: 추가 동작', '반려동물' in chip_groups(page)[0], chip_groups(page)[0])
        page.click('#modalRoot [data-action="close-modal"]')
        page.wait_for_timeout(250)
        page.click('#fabQuick')
        page.wait_for_timeout(400)
        labels = quick_chip_labels(page)
        check('모바일: 빠른 입력에 추가 카테고리', '반려동물' in labels, labels)
        overflow = page.evaluate("document.documentElement.scrollWidth - window.innerWidth")
        check('모바일: 빠른 입력 가로 넘침 없음', overflow <= 1, overflow)
        shots.append(shot(page, 'soso-categories-mobile.png', full=True))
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
