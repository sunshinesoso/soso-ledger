#!/usr/bin/env python3
"""소소 가계부 · 내역 입력(다른 달 날짜) → 고정지출 반영 테스트 (v1.6.17)

실제 앱 화면(Playwright)으로 확인합니다.
  - 12월 화면에서 11월 날짜로 지출을 입력하며 ‘매달 나가는 고정지출에도 등록’을 체크하면
    · 그 지출이 일반 내역(m.txs)에는 남지 않고(이중 지출 없음, v1.6.16)
    · 11월 고정지출에 그 카테고리 그룹(통신)이 만들어지며 실지출까지 반영됨
    · 이미 열려 있던 12월 고정지출에도 같은 그룹이 없으면 만들어 예상만 들어감(빠지지 않음)
  - 기존 11월 내역을 수정하며 체크하면 그 내역이 m.txs에서 빠져 고정지출로 옮겨지고
    그 달 총 지출은 그대로(1배) 유지됨
  - 고정지출 화면에서 11월 → 12월로 넘겨도 두 달 모두에 넷플릭스가 보임
  - 내역 입력의 ‘고정지출 그룹·새 그룹 이름’ 칸은 없고 카테고리 하나로만 이어짐
  - (v1.6.17) 같은 이름·같은 카테고리에서 금액이 다른 여러 건(교육 · 교원 84,000·78,150·62,900)을
    순서대로 고정지출로 옮기면 각각 별도 항목으로 들어가고, 12월에도 세 건이 모두 이어지며
    총 지출이 정확히 합산됨. 고정지출 탭에서 같은 이름 항목도 id 기준으로 따로 수정·삭제됨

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


def dup_seed_state():
    """v1.6.17 — 나영님 제보 상황: 11월 ‘교육’ 카테고리에 같은 이름(교원)의 지출이 금액만 다르게 여러 건.
    11월에는 아직 고정지출이 없고, 12월에는 교원 84,000 슬롯(예상만, 실지출 0)이 이어져 있는 상태."""
    def tx(tid, date, amount):
        return {'id': tid, 'date': date, 'type': 'expense', 'category': '교육',
                'memo': '교원', 'amount': amount, 'method': '롯데카드', 'source': 'manual'}

    nov = month_obj('2026-11')
    nov['txs'] = [tx('t1', '2026-11-03', 84000), tx('t2', '2026-11-05', 78150), tx('t3', '2026-11-10', 62900)]
    dec = month_obj('2026-12')
    dec['fixedGroups'] = [
        {'id': 'g-edu', 'name': '교육', 'items': [
            {'id': 'i-edu1', 'name': '교원', 'expected': 84000, 'actual': 0,
             'category': '교육', 'kind': 'fixed', 'day': 3, 'method': '롯데카드'}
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
        'months': {'2026-11': nov, '2026-12': dec},
        'accounts': [
            {'id': 'a1', 'kind': 'card', 'name': '신한카드', 'opening': 0, 'entries': []},
            {'id': 'a2', 'kind': 'card', 'name': '국토카드', 'opening': 0, 'entries': []},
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


def kpi_expense(page):
    """이번 달 총 지출 KPI — [값, '고정 … + 변동 …']"""
    return page.evaluate("""(() => {
      const k = Array.from(document.querySelectorAll('.kpi'))
        .find(e => (e.querySelector('.kpi-label') || {}).textContent && e.querySelector('.kpi-label').textContent.indexOf('총 지출') >= 0);
      if (!k) return null;
      return [k.querySelector('.kpi-value').textContent.trim(), k.querySelector('.kpi-sub').textContent.trim()];
    })()""")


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
        check('고정지출로 등록한 지출은 일반 내역(m.txs)에 남지 않음', len(nov_tx) == 0, nov.get('txs'))
        check('12월 거래 내역에도 들어가지 않음', not [t for t in (dec.get('txs') or []) if t.get('memo') == '넷플릭스'],
              dec.get('txs'))
        check('그 달 총 지출이 1배(17,000)', total_expense(nov) == 17000, total_expense(nov))
        kpi = kpi_expense(page)
        check('화면 이번 달 총 지출도 17,000원 · 고정 17,000 + 변동 0',
              bool(kpi) and '17,000' in kpi[0] and '변동 0' in kpi[1], kpi)
        # v1.6.19 — 고정지출 행은 월별 가계부에 기본으로 함께 보입니다(버튼은 ‘고정지출 숨기기’)
        check('기본: 고정지출 숨기기 버튼',
              '고정지출 숨기기' in page.locator('[data-action="toggle-fixed"]').inner_text(),
              page.locator('[data-action="toggle-fixed"]').inner_text())
        check('표에 고정지출 한 줄로만(이중 없음)', page.locator('#txBody tr', has_text='넷플릭스').count() == 1,
              page.locator('#txBody tr', has_text='넷플릭스').count())
        check('표 합계도 17,000 한 번', '17,000' in page.locator('#txBody').inner_text(), page.locator('#txBody').inner_text())
        page.click('[data-action="toggle-fixed"]')
        page.wait_for_timeout(250)

        # ---------------------------------------------------------- 기존 11월 내역을 수정하며 고정지출 체크
        page.click('#view [data-action="add-tx"]')
        page.wait_for_timeout(350)
        page.fill('#txDate', '2026-11-05')
        page.fill('#txAmount', '7900')
        page.fill('#txMemo', '왓챠 구독')
        page.select_option('#txCat', '구독')
        page.select_option('#txMethodSelect', '신한카드')
        page.click('#modalRoot [data-action="tx-save"]')
        page.wait_for_timeout(500)
        nov = month(page, '2026-11')
        var_row = [t for t in (nov.get('txs') or []) if t.get('memo') == '왓챠 구독']
        check('체크하지 않은 지출은 예전처럼 일반 내역으로 들어감', len(var_row) == 1, nov.get('txs'))
        check('합계 = 고정 17,000 + 변동 7,900', total_expense(nov) == 24900, total_expense(nov))
        check('표에 일반 지출로 한 줄', page.locator('#view tr:has-text("왓챠 구독")').count() == 1,
              page.locator('#view tr:has-text("왓챠 구독")').count())

        page.locator('#view tr:has-text("왓챠 구독") [data-action="edit-tx"]').first.click()
        page.wait_for_timeout(400)
        check('수정 모달이 열림', page.locator('#txAmount').count() == 1)
        check('수정 모드에서는 고정지출 체크가 꺼져 있음', not page.locator('#txFixed').is_checked())
        page.check('#txFixed')
        page.wait_for_timeout(250)
        page.select_option('#txFixedDay', '5')
        page.fill('#txFixedName', '왓챠 구독')
        page.click('#modalRoot [data-action="tx-save"]')
        page.wait_for_timeout(600)

        nov = month(page, '2026-11')
        check('수정하며 체크하면 일반 내역에서 빠짐',
              not [t for t in (nov.get('txs') or []) if t.get('memo') == '왓챠 구독'], nov.get('txs'))
        moved = group_of(page, '2026-11', '왓챠 구독')
        check('고정지출 구독 그룹으로 옮겨짐', [x[0] for x in moved] == ['구독'], moved)
        check('옮긴 항목 예상·실지출 7,900 · 지출 일자 5일',
              bool(moved) and [moved[0][1].get('expected'), moved[0][1].get('actual'), moved[0][1].get('day')]
              == [7900, 7900, 5], moved)
        check('옮겨도 그 달 총 지출은 그대로(1배 유지)', total_expense(nov) == 24900, total_expense(nov))
        kpi = kpi_expense(page)
        check('화면 총 지출도 그대로 24,900원 · 고정 24,900 + 변동 0',
              bool(kpi) and '24,900' in kpi[0] and '변동 0' in kpi[1], kpi)
        page.click('[data-action="toggle-fixed"]')
        page.wait_for_timeout(300)
        check('표에는 고정지출 한 줄로만', page.locator('#txBody tr', has_text='왓챠 구독').count() == 1,
              page.locator('#txBody tr', has_text='왓챠 구독').count())
        moved_row = page.locator('#txBody tr', has_text='왓챠 구독').first
        moved_cat = moved_row.locator('.chip').first.inner_text().strip()
        check('고정지출 행 카테고리 열 = 실제 카테고리(구독)', moved_cat == '구독', moved_cat)
        moved_badge = moved_row.locator('.badge-fixed').inner_text().strip()
        check('고정지출 행 내용 열 = 고정지출 배지', moved_badge == '고정지출', moved_badge)
        nf11 = page.locator('#txBody tr', has_text='넷플릭스').first
        check('신규 등록한 고정지출도 카테고리 열 = 통신',
              nf11.locator('.chip').first.inner_text().strip() == '통신',
              nf11.locator('.chip').first.inner_text())
        page.click('[data-action="toggle-fixed"]')   # 다시 접어 둔 상태에서도
        page.wait_for_timeout(250)
        check('접어 두면 표에 고정지출 행은 숨김', page.locator('#txBody tr', has_text='왓챠 구독').count() == 0,
              page.locator('#txBody tr').count())
        page.select_option('[data-action="filter-cat"]', '구독')   # 카테고리를 고르면 그 카테고리 고정지출도 함께
        page.wait_for_timeout(350)
        texts = page.evaluate("Array.from(document.querySelectorAll('#txBody tr')).map(function(r){return r.innerText;})")
        check('카테고리 필터 구독 = 그 카테고리 고정지출 행', len(texts) == 1 and '왓챠 구독' in texts[0], texts)
        page.select_option('[data-action="filter-cat"]', 'all')
        page.wait_for_timeout(300)
        check('옮겼다는 토스트', '옮겼어요' in toast_text(page), toast_text(page))
        shots.append(shot(page, 'soso-fixed-month-moved.png'))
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

        # ---------------------------------------------------------- v1.6.17 같은 이름·다른 금액 여러 건
        ctx, page, errors = new_page(browser, base, dup_seed_state())
        page.click('[data-action="month-prev"]')
        page.wait_for_timeout(450)
        check('v1.6.17: 11월 화면으로 이동', '11월 수입·지출 내역' in body_text(page),
              [l for l in body_text(page).split('\n') if '수입·지출 내역' in l][:2])
        check('v1.6.17: 11월 교원 세 건이 일반 지출로 있음',
              page.locator('#txBody tr:has-text("교원")').count() == 3,
              page.locator('#txBody tr:has-text("교원")').count())

        for amt in ['84,000', '78,150', '62,900']:
            row = page.locator('#txBody tr:has-text("교원"):has-text("%s")' % amt).first
            row.locator('[data-action="edit-tx"]').click()
            page.wait_for_timeout(400)
            page.check('#txFixed')
            page.wait_for_timeout(250)
            page.select_option('#txFixedDay', '3')
            page.fill('#txFixedName', '교원')
            page.click('#modalRoot [data-action="tx-save"]')
            page.wait_for_timeout(650)
            check('v1.6.17: 교원 %s 옮김 토스트' % amt, '옮겼어요' in toast_text(page), toast_text(page))

        nov_edu = [it for _, it in group_of(page, '2026-11', '교원')]
        dec_edu = [it for _, it in group_of(page, '2026-12', '교원')]
        nov_groups = sorted({g for g, _ in group_of(page, '2026-11', '교원')})
        check('v1.6.17: 11월 고정지출 교육 그룹에 교원 세 건',
              len(nov_edu) == 3 and nov_groups == ['교육'], [nov_groups, nov_edu])
        check('v1.6.17: 11월 세 건의 실지출 = 84,000·78,150·62,900',
              sorted(int(x['actual']) for x in nov_edu) == [62900, 78150, 84000], nov_edu)
        check('v1.6.17: 11월 세 건은 서로 다른 항목 id',
              len({x['id'] for x in nov_edu}) == 3, [x['id'] for x in nov_edu])
        check('v1.6.17: 11월 일반 내역(m.txs)에는 교원이 남지 않음',
              not [t for t in (month(page, '2026-11').get('txs') or []) if t.get('memo') == '교원'],
              month(page, '2026-11').get('txs'))
        check('v1.6.17: 12월에도 교원 세 건이 이어짐', len(dec_edu) == 3, dec_edu)
        check('v1.6.17: 12월 세 건의 예상 = 84,000·78,150·62,900',
              sorted(int(x['expected']) for x in dec_edu) == [62900, 78150, 84000], dec_edu)
        check('v1.6.17: 12월 세 건의 실지출은 모두 비어 있음',
              all(int(x['actual']) == 0 for x in dec_edu), dec_edu)
        check('v1.6.17: 12월 기존 84,000 슬롯을 다시 만들지 않음',
              len([x for x in dec_edu if int(x['expected']) == 84000]) == 1, dec_edu)
        check('v1.6.17: 11월 총 지출 225,050 (고정만)', total_expense(month(page, '2026-11')) == 225050,
              total_expense(month(page, '2026-11')))

        # v1.6.19 — 고정지출 행이 기본으로 보입니다
        check('v1.6.17: 11월 표에 교원 세 줄', page.locator('#txBody tr:has-text("교원")').count() == 3,
              page.locator('#txBody tr:has-text("교원")').count())
        check('v1.6.17: 세 줄 모두 고정지출 배지', page.locator('#txBody tr .badge-fixed').count() == 3,
              page.locator('#txBody tr .badge-fixed').count())
        row_cats = page.evaluate(
            "Array.from(document.querySelectorAll('#txBody tr')).map(function(r){"
            "var c = r.querySelector('.chip'); return c ? c.textContent.trim() : '';})")
        check('v1.6.17: 세 줄 모두 카테고리 열 = 교육', row_cats == ['교육', '교육', '교육'], row_cats)
        body = page.locator('#txBody').inner_text()
        check('v1.6.17: 표에 세 금액이 모두 보임',
              all(a in body for a in ['84,000', '78,150', '62,900']), body)
        kpi = kpi_expense(page)
        check('v1.6.17: 화면 11월 총 지출 225,050원 · 고정 225,050 + 변동 0',
              bool(kpi) and '225,050' in kpi[0] and '변동 0' in kpi[1], kpi)
        shots.append(shot(page, 'soso-fixed-dupname-month.png'))

        # ------------------------------------------------ 고정지출 탭 — 같은 이름 여러 항목을 id 로 따로 수정·삭제
        page.click('.tab[data-tab="fixed"]')
        page.wait_for_timeout(450)
        check('v1.6.17: 고정지출 화면은 11월', '11월 고정지출' in body_text(page),
              [l for l in body_text(page).split('\n') if '고정지출 (예상' in l][:2])
        edu_card = page.locator('.category-card', has_text='교육').first
        check('v1.6.17: 교육 카드에 교원 세 줄', edu_card.locator('.gi-row', has_text='교원').count() == 3,
              edu_card.inner_text())
        check('v1.6.17: 세 줄 금액 칸 = 84,000·78,150·62,900',
              edu_card.locator('[data-action="fixed-actual"]').evaluate_all(
                  "els => els.map(function(e){return e.value;})") == ['84,000', '78,150', '62,900'],
              edu_card.locator('[data-action="fixed-actual"]').evaluate_all(
                  "els => els.map(function(e){return e.value;})"))
        check('v1.6.17: 교육 카드 예상·실 225,050', '예상 225,050' in body_text(page),
              [l for l in body_text(page).split('\n') if '225,050' in l][:3])
        shots.append(shot(page, 'soso-fixed-dupname-list.png', full=True))

        before = {it['id']: int(it['actual']) for _, it in group_of(page, '2026-11', '교원')}
        second_inp = edu_card.locator('.gi-row', has_text='교원').nth(1).locator('[data-action="fixed-actual"]')
        second_inp.fill('78000')
        second_inp.press('Enter')
        page.wait_for_timeout(450)
        after = {it['id']: int(it['actual']) for _, it in group_of(page, '2026-11', '교원')}
        check('v1.6.17: 두 번째 줄만 78,000 으로 바뀌고 나머지는 그대로',
              after == {k: (78000 if v == 78150 else v) for k, v in before.items()}, [before, after])
        check('v1.6.17: 고친 뒤에도 세 건 그대로', len(after) == 3, after)
        del_id = [it['id'] for _, it in group_of(page, '2026-11', '교원') if int(it['actual']) == 62900][0]
        edu_card.locator('.gi-row', has_text='교원').nth(2).locator('.gi-del').click()
        page.wait_for_timeout(450)
        left = [it['id'] for _, it in group_of(page, '2026-11', '교원')]
        check('v1.6.17: 세 번째 줄만 삭제되고 두 건이 남음',
              len(left) == 2 and del_id not in left, [del_id, left])
        check('v1.6.17: 12월은 그대로 세 건', len(group_of(page, '2026-12', '교원')) == 3,
              group_of(page, '2026-12', '교원'))
        check('v1.6.17: 삭제 뒤 교육 카드 예상 162,150', '예상 162,150' in body_text(page),
              [l for l in body_text(page).split('\n') if '162,150' in l][:3])

        page.click('[data-action="month-next"]')
        page.wait_for_timeout(450)
        check('v1.6.17: 12월 고정지출 화면에 교원 세 줄',
              page.locator('.category-card', has_text='교육').first.locator('.gi-row', has_text='교원').count() == 3,
              body_text(page))
        check('v1.6.17: 12월 교원 예상 합계 225,050', '예상 225,050' in body_text(page),
              [l for l in body_text(page).split('\n') if '225,050' in l][:3])
        shots.append(shot(page, 'soso-fixed-dupname-dec.png', full=True))
        check('v1.6.17: 콘솔·페이지 오류 없음', not errors, errors[:3])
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
