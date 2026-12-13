#!/usr/bin/env python3
"""소소 가계부 · 결제수단 목록 + 매달 고정지출 등록 화면 테스트 (v1.6.16)

실제 앱 화면(Playwright)으로 확인합니다.
  - 내역 입력의 결제 수단이 목록형 드롭다운([카드]/[통장]/현금)이고, 계좌 목록을 그대로 보여 줌
  - 목록에 없는 결제수단은 ‘직접 입력...’으로 저장·수정됨
  - 지출에서 ☑ 매달 나가는 고정지출에도 등록 → 그룹·매달 지출 일자·항목명이 열리고
    이번 달 고정지출(예상·실지출)에 반영됨 — 일반 내역(m.txs)에는 남지 않아 이중 지출 없음(v1.6.16)
  - 이미 만들어 둔 다음 달에도 같은 그룹이면 들어가고, 새로 여는 다음 달은 지출 일자와 함께 이어짐
  - 고정지출 탭 이름 옆 ‘매월 12일’ 배지, 항목 수정 모달에서 ‘매달 지출 일자’ 변경(말일)
  - 수입·이체에서는 고정지출 칸이 숨겨짐, 폰(390px)에서도 동작
  - 월별 표의 고정지출 행: 카테고리 열 = 실제 카테고리, 내용 열 항목명 옆 = ‘고정지출’ 배지,
    카테고리 필터(통신/고정지출)가 일반 지출과 고정지출을 함께/고정지출만 보여 줌 (v1.6.16)

클라우드는 끈 상태로 돌리므로 실제 Firestore 문서는 건드리지 않습니다.
실행: python3 tests/test_tx_fixed.py
스크린샷: ../../downloads/soso-tx-fixed-*.png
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


def item(iid, name, expected, actual, day):
    return {
        'id': iid, 'name': name, 'expected': expected, 'actual': actual,
        'category': '통신', 'kind': 'fixed', 'day': day, 'method': ''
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
                    {'id': 'g1', 'name': '구독·통신', 'items': [item('i1', '유튜브', 14900, 0, 'last')]}
                ],
                'txs': [],
                'assets': {'deposit': 1000000, 'savings': 200000, 'invest': 0, 'debt': 0}
            },
            '2027-01': {
                'ym': '2027-01', 'salary': 5000000,
                'fixedGroups': [
                    {'id': 'jg1', 'name': '구독·통신', 'items': [item('ji1', '유튜브', 14900, 0, 'last')]}
                ],
                'txs': [],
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
    page.goto(base, wait_until='load')
    page.wait_for_timeout(400)
    return ctx, page, errors


def body_text(page):
    return page.evaluate("document.body.innerText")


def toast_text(page):
    return page.evaluate("document.querySelector('#toast').textContent || ''")


def stored(page):
    return page.evaluate("JSON.parse(localStorage.getItem('%s') || 'null')" % DATA_KEY)


def total_expense(ym_state):
    """그 달 총 지출 = 고정지출 실지출 합 + 일반 지출 합 (core.js monthSummary 와 같은 식)"""
    fixed = 0
    for g in (ym_state.get('fixedGroups') or []):
        for it in (g.get('items') or []):
            try:
                fixed += int(it.get('actual') or 0)
            except (TypeError, ValueError):
                pass
    var = 0
    for t in (ym_state.get('txs') or []):
        if t.get('type') == 'expense':
            try:
                var += int(t.get('amount') or 0)
            except (TypeError, ValueError):
                pass
    return fixed + var


def month(page, ym):
    st = stored(page) or {}
    return (st.get('months') or {}).get(ym) or {}


def fixed_items(page, ym='2026-12', gid=None):
    groups = month(page, ym).get('fixedGroups') or []
    if gid:
        for g in groups:
            if g.get('id') == gid:
                return g.get('items') or []
        return []
    out = []
    for g in groups:
        out.extend(g.get('items') or [])
    return out


def shot(page, name, full=False):
    path = os.path.join(DOWNLOADS, name)
    page.screenshot(path=path, full_page=full)
    return path


def open_tab(page, tab):
    page.click('.tab[data-tab="%s"]' % tab)
    page.wait_for_timeout(250)


def open_tx_modal(page):
    page.click('#view [data-action="add-tx"]')
    page.wait_for_timeout(350)


def main():
    from playwright.sync_api import sync_playwright
    srv, port = serve()
    base = 'http://127.0.0.1:%d/index.html' % port

    with sync_playwright() as p:
        browser = p.chromium.launch(args=['--no-sandbox'])
        shots = []
        ctx, page, errors = new_page(browser, base, seed_state())

        # ---------------------------------------------------------- 결제 수단 목록
        open_tab(page, 'monthly')
        open_tx_modal(page)
        check('내역 입력 모달 열림', page.locator('#modalRoot .modal').count() == 1)
        sel = page.locator('#txMethodSelect')
        check('결제 수단이 목록형 드롭다운', sel.count() == 1)
        check('예전 자유 입력 칸은 없음', page.locator('#txMethod').count() == 0)
        opts = page.evaluate("Array.from(document.querySelectorAll('#txMethodSelect option')).map(function(o){return o.textContent.trim();})")
        check('카드 계좌가 [카드]로 목록에', '[카드] 신한카드' in opts and '[카드] 국민카드' in opts, opts)
        check('통장 계좌가 [통장]으로 목록에', '[통장] 생활비 통장' in opts, opts)
        check('현금·직접 입력 항목 있음', '현금' in opts and '직접 입력...' in opts, opts)
        check('기본 결제수단(국민카드)이 선택돼 있음', sel.input_value() == '국민카드', sel.input_value())
        check('직접 입력 칸은 처음엔 숨김', page.locator('#txMethodCustom').is_hidden())
        shots.append(shot(page, 'soso-tx-fixed-modal.png'))

        # ---------------------------------------------------------- 지출 입력 + 고정지출 등록
        sel.select_option('신한카드')
        page.fill('#txAmount', '17000')
        page.fill('#txMemo', '넷플릭스')
        page.select_option('#txCat', '통신')
        page.fill('#txDate', '2026-12-12')
        page.wait_for_timeout(200)
        check('결제수단을 바꿔도 직접 입력 칸은 숨김', page.locator('#txMethodCustom').is_hidden())
        check('고정지출 체크박스 있음', page.locator('#txFixed').count() == 1)
        check('고정지출 칸은 처음엔 접혀 있음', page.locator('#txFixedBody').is_hidden())
        page.check('#txFixed')
        page.wait_for_timeout(200)
        check('체크하면 고정지출 칸이 열림', page.locator('#txFixedBody').is_visible())
        check('고정지출 그룹·새 그룹 이름 칸은 없앰(카테고리로 통일)',
              page.locator('#txFixedGroup').count() == 0 and page.locator('#txFixedNewGroup').count() == 0)
        check('매달 지출 일자·항목명만 남음',
              page.locator('#txFixedDay').count() == 1 and page.locator('#txFixedName').count() == 1)
        check('안내 — 위에서 고른 카테고리가 고정지출 카테고리(그룹)가 됨',
              '위에서 고른 카테고리가 그대로 고정지출 카테고리' in body_text(page))
        day_val = page.locator('#txFixedDay').input_value()
        check('매달 지출 일자 기본값 = 날짜의 일(12)', day_val == '12', day_val)
        check('항목명이 내용 칸을 따라감', page.locator('#txFixedName').input_value() == '넷플릭스',
              page.locator('#txFixedName').input_value())
        check('안내 문구', '지출 일자와 함께 이어집니다' in body_text(page))
        shots.append(shot(page, 'soso-tx-fixed-checked.png'))

        page.click('#modalRoot [data-action="tx-save"]')
        page.wait_for_timeout(500)
        check('저장 토스트에 고정지출 안내', '고정지출' in toast_text(page), toast_text(page))
        dec_txs = month(page, '2026-12').get('txs') or []
        check('고정지출로 등록한 지출은 일반 내역(m.txs)에 남지 않음',
              not [t for t in dec_txs if t.get('memo') == '넷플릭스'], dec_txs)
        check('그 달 총 지출은 1배(17,000)', total_expense(month(page, '2026-12')) == 17000,
              total_expense(month(page, '2026-12')))
        nf = [it for it in fixed_items(page) if it['name'] == '넷플릭스']
        nf_group = [g['name'] for g in (month(page, '2026-12').get('fixedGroups') or [])
                    if any(it['name'] == '넷플릭스' for it in g.get('items') or [])]
        check('이번 달 고정지출에 넷플릭스 추가', bool(nf), fixed_items(page))
        check('고른 카테고리(통신) 이름의 그룹에 들어감', nf_group == ['통신'], nf_group)
        check('예상·실지출 17,000', bool(nf) and [nf[0]['expected'], nf[0]['actual']] == [17000, 17000], nf)
        check('지출 일자 12 저장', bool(nf) and nf[0]['day'] == 12, nf)
        check('고정지출 항목 결제수단 신한카드', bool(nf) and nf[0].get('method') == '신한카드', nf)

        # ---------------------------------------------------------- 이미 있던 다음 달에도 반영
        jan = fixed_items(page, '2027-01')
        jan_nf = [it for it in jan if it['name'] == '넷플릭스']
        jan_groups = [g['name'] for g in (month(page, '2027-01').get('fixedGroups') or [])
                      if any(it['name'] == '넷플릭스' for it in g.get('items') or [])]
        check('이미 만들어 둔 1월에도 넷플릭스', bool(jan_nf), jan)
        check('1월에는 통신 그룹을 새로 만들어 넣음', jan_groups == ['통신'], jan_groups)
        check('1월의 기존 그룹은 그대로', any(g['name'] == '구독·통신' for g in (month(page, '2027-01').get('fixedGroups') or [])))
        check('1월 넷플릭스 실지출은 0', bool(jan_nf) and jan_nf[0]['actual'] == 0, jan_nf)
        check('1월 넷플릭스 지출 일자 12', bool(jan_nf) and jan_nf[0]['day'] == 12, jan_nf)

        # ---------------------------------------------------------- 표의 카테고리·고정지출 배지 위치 (v1.6.16)
        open_tx_modal(page)
        page.fill('#txAmount', '12000')
        page.fill('#txMemo', '휴대폰 케이스')
        page.select_option('#txCat', '통신')
        page.select_option('#txMethodSelect', '현금')
        page.click('#modalRoot [data-action="tx-save"]')
        page.wait_for_timeout(450)

        # v1.6.19 — 고정지출 행은 기본으로 함께 보입니다
        check('기본: 고정지출 숨기기 버튼',
              '고정지출 숨기기' in page.locator('[data-action="toggle-fixed"]').inner_text(),
              page.locator('[data-action="toggle-fixed"]').inner_text())
        nf_row = page.locator('#txBody tr', has_text='넷플릭스').first
        nf_cat = nf_row.locator('.chip').first.inner_text().strip()
        check('고정지출 행 카테고리 열 = 실제 카테고리(통신)', nf_cat == '통신', nf_cat)
        nf_badge = nf_row.locator('.badge-fixed').inner_text().strip()
        check('고정지출 행 내용 열 = 항목명 옆 고정지출 배지', nf_badge == '고정지출', nf_badge)
        check('카테고리 열에 예전 고정지출 칩은 없음', nf_row.locator('.chip.cat-고정지출').count() == 0,
              nf_row.locator('.chip.cat-고정지출').count())
        check('고정지출 행은 tr-fixed 로 표시', 'tr-fixed' in (nf_row.get_attribute('class') or ''),
              nf_row.get_attribute('class'))
        var_row = page.locator('#txBody tr', has_text='휴대폰 케이스').first
        check('일반 지출 행에는 고정지출 배지 없음', var_row.locator('.badge-fixed').count() == 0,
              var_row.inner_text())
        check('일반 지출 행 카테고리도 통신', var_row.locator('.chip').first.inner_text().strip() == '통신')

        page.click('[data-action="toggle-fixed"]')
        page.wait_for_timeout(250)
        page.select_option('[data-action="filter-cat"]', '통신')
        page.wait_for_timeout(350)
        texts = page.evaluate("Array.from(document.querySelectorAll('#txBody tr')).map(function(r){return r.innerText;})")
        check('카테고리 필터 통신 = 일반 지출 + 고정지출 함께',
              len(texts) == 2 and any('휴대폰 케이스' in t for t in texts) and any('넷플릭스' in t for t in texts),
              texts)
        page.select_option('[data-action="filter-cat"]', '고정지출')
        page.wait_for_timeout(350)
        texts = page.evaluate("Array.from(document.querySelectorAll('#txBody tr')).map(function(r){return r.innerText;})")
        check('카테고리 필터 고정지출 = 고정지출 행만',
              len(texts) == 1 and '넷플릭스' in texts[0] and all('휴대폰 케이스' not in t for t in texts), texts)
        check('고정지출 행마다 고정지출 배지', page.locator('#txBody tr .badge-fixed').count() == 1,
              page.locator('#txBody tr .badge-fixed').count())
        shots.append(shot(page, 'soso-tx-fixed-table.png'))
        page.select_option('[data-action="filter-cat"]', 'all')
        page.wait_for_timeout(350)

        # ---------------------------------------------------------- 고정지출 탭 배지
        open_tab(page, 'fixed')
        body = body_text(page)
        check('고정지출 탭에 넷플릭스 보임', '넷플릭스' in body)
        check('이름 옆 매월 12일 배지', bool(page.locator('.fixed-day-badge', has_text='매월 12일').count()),
              page.evaluate("Array.from(document.querySelectorAll('.fixed-day-badge')).map(function(b){return b.textContent;})"))
        check('말일 배지도 표시(유튜브)', '매월 말일' in page.evaluate(
            "Array.from(document.querySelectorAll('.fixed-day-badge')).map(function(b){return b.textContent;}).join(',')"))
        shots.append(shot(page, 'soso-tx-fixed-list.png', full=True))

        # ---------------------------------------------------------- 항목 수정 모달에서 지출 일자
        page.click('.gi-name:has-text("넷플릭스")')
        page.wait_for_timeout(300)
        check('항목 수정 모달 열림', page.locator('#itemDay').count() == 1)
        check('수정 모달 지출 일자 = 12일', page.locator('#itemDay').input_value() == '12',
              page.locator('#itemDay').input_value())
        day_opts = page.evaluate("Array.from(document.querySelectorAll('#itemDay option')).map(function(o){return o.textContent.trim();})")
        check('지출 일자 선택지: 선택 안 함·1~31·말일', day_opts[0] == '선택 안 함' and '매월 31일' in day_opts and '매월 말일' in day_opts,
              day_opts[:3])
        shots.append(shot(page, 'soso-tx-fixed-item-modal.png'))
        page.select_option('#itemDay', 'last')
        page.click('#modalRoot [data-action="item-save"]')
        page.wait_for_timeout(400)
        nf = [it for it in fixed_items(page) if it['name'] == '넷플릭스']
        check('지출 일자를 말일로 저장', bool(nf) and nf[0]['day'] == 'last', nf)
        check('말일 배지로 바뀜', page.locator('.fixed-day-badge', has_text='매월 말일').count() >= 2,
              page.evaluate("Array.from(document.querySelectorAll('.fixed-day-badge')).map(function(b){return b.textContent;})"))

        # ---------------------------------------------------------- 다음 달(새로 여는 달)에 이어짐
        page.click('[data-action="month-next"]')
        page.wait_for_timeout(400)
        page.click('[data-action="month-next"]')
        page.wait_for_timeout(500)
        feb = fixed_items(page, '2027-02')
        feb_nf = [it for it in feb if it['name'] == '넷플릭스']
        check('새로 연 2월에 넷플릭스가 이어짐', bool(feb_nf), feb)
        check('2월 넷플릭스 예상 17,000·실지출 0', bool(feb_nf) and [feb_nf[0]['expected'], feb_nf[0]['actual']] == [17000, 0], feb_nf)
        check('2월에도 1월의 지출 일자(12일) 유지', bool(feb_nf) and feb_nf[0]['day'] == 12, feb_nf)

        # 2월에서 말일로 바꾸고 새 달(3월)을 열면 말일이 그대로 이어짐
        page.click('.gi-name:has-text("넷플릭스")')
        page.wait_for_timeout(300)
        page.select_option('#itemDay', 'last')
        page.click('#modalRoot [data-action="item-save"]')
        page.wait_for_timeout(400)
        page.click('[data-action="month-next"]')
        page.wait_for_timeout(500)
        mar = [it for it in fixed_items(page, '2027-03') if it['name'] == '넷플릭스']
        check('3월에도 말일 지출 일자가 이어짐', bool(mar) and mar[0]['day'] == 'last', mar)
        check('3월 넷플릭스 실지출은 0', bool(mar) and mar[0]['actual'] == 0, mar)

        # ---------------------------------------------------------- 직접 입력 결제수단
        open_tab(page, 'monthly')
        open_tx_modal(page)
        page.select_option('#txMethodSelect', '__custom__')
        page.wait_for_timeout(150)
        check('직접 입력 고르면 입력칸 열림', page.locator('#txMethodCustom').is_visible())
        page.fill('#txMethodCustom', '페이코')
        page.fill('#txAmount', '3500')
        page.fill('#txMemo', '커피')
        page.click('#modalRoot [data-action="tx-save"]')
        page.wait_for_timeout(400)
        txs = month(page, '2026-12').get('txs') or []
        custom_tx = [t for t in txs if t.get('memo') == '커피']
        check('직접 입력한 페이코로 저장', bool(custom_tx) and custom_tx[0]['method'] == '페이코', custom_tx)

        # 기존 내역을 열면 직접 입력이 선택된 채로 값이 살아 있음
        page.locator('tr:has-text("커피") [data-action="edit-tx"]').first.click()
        page.wait_for_timeout(400)
        if page.locator('#txMethodSelect').count():
            check('기존 결제수단(페이코)은 직접 입력으로 열림',
                  page.locator('#txMethodSelect').input_value() == '__custom__' and page.locator('#txMethodCustom').input_value() == '페이코',
                  [page.locator('#txMethodSelect').input_value(), page.locator('#txMethodCustom').input_value()])
            check('수정 모드에서는 고정지출 체크가 꺼져 있음', not page.locator('#txFixed').is_checked())
            page.click('#modalRoot [data-action="close-modal"]')
            page.wait_for_timeout(200)
        else:
            check('기존 결제수단(페이코)은 직접 입력으로 열림', False, '수정 모달이 열리지 않음')

        # ---------------------------------------------------------- 수입·이체에는 고정지출 칸 없음
        open_tx_modal(page)
        page.click('#modalRoot [data-action="tx-type"][data-value="income"]')
        page.wait_for_timeout(150)
        check('수입에서는 고정지출 칸 숨김', page.locator('#txFixedBlock').is_hidden())
        check('수입에서는 결제 수단 숨김', page.locator('#txMethodField').is_hidden())
        page.click('#modalRoot [data-action="tx-type"][data-value="transfer"]')
        page.wait_for_timeout(150)
        check('이체에서도 고정지출 칸 숨김', page.locator('#txFixedBlock').is_hidden())
        page.click('#modalRoot [data-action="close-modal"]')
        page.wait_for_timeout(200)

        # ---------------------------------------------------------- 새로고침 후 유지
        page.reload(wait_until='load')
        page.wait_for_timeout(600)
        open_tab(page, 'fixed')
        check('새로고침 후에도 넷플릭스 유지', '넷플릭스' in body_text(page))
        check('새로고침 후 배지 유지', page.locator('.fixed-day-badge', has_text='매월 말일').count() >= 1)
        check('콘솔·페이지 오류 없음(PC)', not errors, errors[:3])
        ctx.close()

        # ---------------------------------------------------------- 모바일 390px
        ctx, page, errors = new_page(browser, base, seed_state(), width=390, height=844, mobile=True)
        open_tx_modal(page)
        check('모바일: 결제 수단 목록 보임', page.locator('#txMethodSelect').is_visible())
        page.select_option('#txMethodSelect', '생활비 통장')
        page.fill('#txAmount', '12000')
        page.fill('#txMemo', '정기 구독')
        page.check('#txFixed')
        page.wait_for_timeout(250)
        check('모바일: 고정지출 칸 펼쳐짐', page.locator('#txFixedBody').is_visible())
        # 기본 지출 일자는 입력한 날짜의 일 - 날짜 칸(오늘)에서 읽어 비교합니다
        today_day = str(int(page.evaluate("document.getElementById('txDate').value").split('-')[2]))
        check('모바일: 지출 일자 = 날짜 칸의 일', page.locator('#txFixedDay').input_value() == today_day,
              page.locator('#txFixedDay').input_value())
        shots.append(shot(page, 'soso-tx-fixed-mobile.png'))
        page.click('#modalRoot [data-action="tx-save"]')
        page.wait_for_timeout(500)
        m_items = fixed_items(page)
        sub = [it for it in m_items if it['name'] == '정기 구독']
        check('모바일: 고정지출에도 등록됨', bool(sub) and sub[0]['actual'] == 12000 and str(sub[0]['day']) == today_day, sub)
        check('모바일: 일반 내역에는 남지 않음',
              not [t for t in (month(page, '2026-12').get('txs') or []) if t.get('memo') == '정기 구독'],
              month(page, '2026-12').get('txs'))
        check('모바일: 고정지출 항목 결제수단 생활비 통장',
              bool(sub) and sub[0].get('method') == '생활비 통장', sub)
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
