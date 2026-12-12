#!/usr/bin/env python3
"""소소 가계부 · 고정지출 ‘카테고리별 / 결제 수단별’ 보기 화면 테스트 (v1.6.14)

실제 앱 화면(Playwright)으로 확인합니다.
  - 요약 카드 아래에 `[카테고리별] [결제 수단별]` 토글이 있고 기본은 카테고리별
  - 카테고리별 보기는 기존 그룹이 달라도 항목의 카테고리 기준으로 다시 묶인다
  - 각 카테고리 카드의 ‘＋ 이 카테고리에 항목 추가’는 그 카테고리가 선택된 채 열리고,
    저장하면 그 카테고리 이름의 그룹으로 들어간다
  - 항목 수정에는 ‘지출 그룹’ 칸이 없고 카테고리만 고르며, 카테고리를 바꾸면
    저장 뒤 그 카테고리 카드로 바로 옮겨 간다(저장 데이터의 그룹도 카테고리로 이동)
  - 결제 수단별로 바꾸면 카드/통장/현금/직접 입력/미지정 순서로 카드가 생기고,
    카드마다 건수·예상 합계·실지출 합계와 차이 배지가 나오며 항목 줄에는 카테고리 배지가 붙는다
  - 결제 수단별 보기에서 실지출을 고치면 그 카드의 합계·배지가 바로 바뀐다
  - 항목 수정(✎)에서 결제 수단을 바꾸면 그 항목이 다른 결제 수단 카드로 옮겨 간다
  - 새로고침해도 고른 보기가 유지되고, 390px 폰 화면에서도 한 열로 넘침 없이 보인다

클라우드는 끈 상태로 돌리므로 실제 Firestore 문서는 건드리지 않습니다.
실행: python3 tests/test_fixed_split.py
스크린샷: ../../downloads/soso-fixed-split-*.png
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
                    {'id': 'g1', 'name': '돈물 · 구독', 'items': [
                        item('i1', '넷플릭스·유튜브', 32000, 32000, 12, '신한카드', '통신'),
                        item('i2', '자동차 보험료', 158000, 158000, 20, '신한카드', '보험'),
                        item('i3', '어린이집·학원비', 300000, 300000, 25, '신한카드', '교육')
                    ]},
                    {'id': 'g2', 'name': '주거 · 관리', 'items': [
                        item('i4', '아파트 관리비', 280000, 262000, 'last', '생활비 통장', '주거·공과금'),
                        item('i5', '주택 대출 이자', 850000, 850000, 15, '생활비 통장', '주거·공과금'),
                        item('i6', '도시가스·전기', 130000, 100000, 22, '생활비 통장', '주거·공과금')
                    ]},
                    {'id': 'g3', 'name': '가족 · 용돈', 'items': [
                        item('i7', '부모님 용돈', 150000, 140000, 5, '', '기타')
                    ]},
                    {'id': 'g4', 'name': '생활 · 기타', 'items': [
                        item('i8', '페이코 정기결제', 20000, 20000, 8, '페이코', '여가'),
                        item('i9', '경조사비', 50000, 50000, 3, '현금', '경조사')
                    ]}
                ],
                'txs': [],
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


def fixed_items(page, ym='2026-12'):
    st = stored(page) or {}
    out = {}
    for g in ((st.get('months') or {}).get(ym) or {}).get('fixedGroups') or []:
        for it in g.get('items') or []:
            out[it['id']] = it
    return out


def shot(page, name, full=False):
    path = os.path.join(DOWNLOADS, name)
    page.screenshot(path=path, full_page=full)
    return path


def open_fixed(page):
    page.click('.tab[data-tab="fixed"]')
    page.wait_for_timeout(250)


def switch_view(page, value):
    page.click('[data-action="fixed-view"][data-value="%s"]' % value)
    page.wait_for_timeout(300)


def method_titles(page):
    return page.evaluate("Array.from(document.querySelectorAll('.method-card .gname')).map(function (e) { return e.textContent.trim(); })")


def category_titles(page):
    return page.evaluate("Array.from(document.querySelectorAll('.category-card .gname')).map(function (e) { return e.textContent.trim(); })")


def main():
    from playwright.sync_api import sync_playwright
    srv, port = serve()
    base = 'http://127.0.0.1:%d/index.html' % port

    with sync_playwright() as p:
        browser = p.chromium.launch(args=['--no-sandbox'])
        shots = []
        ctx, page, errors = new_page(browser, base, seed_state())

        # ---------------------------------------------------------- 토글 · 기본 보기
        open_fixed(page)
        check('분류 보기 토글 있음',
              page.locator('[data-action="fixed-view"]').count() == 2,
              page.locator('[data-action="fixed-view"]').count())
        check('카테고리별 버튼 이름', page.inner_text('[data-action="fixed-view"][data-value="group"]').strip() == '카테고리별')
        check('결제 수단별 버튼 이름', page.inner_text('[data-action="fixed-view"][data-value="method"]').strip() == '결제 수단별')
        check('기본은 카테고리별 선택',
              page.get_attribute('[data-action="fixed-view"][data-value="group"]', 'aria-pressed') == 'true')
        check('처음에는 카테고리 카드 7개 · 결제 수단 카드 없음',
              page.locator('.category-card').count() == 7 and page.locator('.method-card').count() == 0,
              [page.locator('.category-card').count(), page.locator('.method-card').count()])
        check('카테고리 카드 순서는 지출 카테고리 순서',
              category_titles(page) == ['주거·공과금', '통신', '교육', '보험', '여가', '경조사', '기타'],
              category_titles(page))
        check('카테고리 카드 헤더에 예상·실 합계', '예상 1,260,000 · 실 1,212,000' in body_text(page),
              [l for l in body_text(page).split('\n') if '1,212,000' in l][:2])
        check('카테고리별 요약 문구', '카테고리 7개 · 항목 9개 · 초과 0개' in body_text(page),
              [l for l in body_text(page).split('\n') if '카테고리 7개' in l][:2])
        check('‘＋ 그룹 추가’ 버튼은 사라짐', page.locator('[data-action="add-group"]').count() == 0)
        check('카테고리 카드마다 항목 추가 버튼', page.locator('[data-action="add-item-cat"]').count() == 7,
              page.locator('[data-action="add-item-cat"]').count())
        shots.append(shot(page, 'soso-fixed-split-group.png', full=True))

        # ---------------------------------------------------------- 카테고리 카드에서 항목 추가
        page.locator('.category-card', has_text='통신').locator('[data-action="add-item-cat"]').first.click()
        page.wait_for_timeout(300)
        check('항목 추가 모달 — 카테고리 기본값이 그 카테고리',
              page.eval_on_selector('#itemCat', 'e => e.value') == '통신',
              page.eval_on_selector('#itemCat', 'e => e.value'))
        check('항목 추가 모달 — 지출 그룹 선택칸 없음',
              page.locator('#itemCat').count() == 1 and page.locator('#itemGroup').count() == 0)
        page.fill('#itemName', '인터넷+TV')
        page.fill('#itemExpected', '38000')
        page.fill('#itemActual', '38000')
        page.click('#modalRoot [data-action="item-save"]')
        page.wait_for_timeout(400)
        added = [it for g in (stored(page)['months']['2026-12']['fixedGroups']) for it in g['items'] if it['name'] == '인터넷+TV']
        check('항목이 카테고리 이름의 그룹에 저장됨',
              bool(added) and added[0]['category'] == '통신' and
              [g['name'] for g in stored(page)['months']['2026-12']['fixedGroups'] if any(it['id'] == added[0]['id'] for it in g['items'])] == ['통신'],
              stored(page)['months']['2026-12']['fixedGroups'])
        check('통신 카드 합계가 늘어남', '예상 70,000 · 실 70,000' in body_text(page),
              [l for l in body_text(page).split('\n') if '70,000' in l][:3])
        # 뒤 검사(결제 수단별 합계)를 위해 방금 넣은 항목은 지웁니다
        page.click('[data-action="del-item"][data-iid="%s"]' % added[0]['id'])
        page.wait_for_timeout(300)
        check('카테고리 카드에서 항목 삭제', not any(it['name'] == '인터넷+TV'
              for g in stored(page)['months']['2026-12']['fixedGroups'] for it in g['items']))

        # ---------------------------------------------------------- 카테고리를 바꾸면 바로 그 카드로
        page.locator('.category-card', has_text='여가').locator('[data-action="edit-item"][data-iid="i8"]').first.click()
        page.wait_for_timeout(300)
        check('항목 수정 모달 — 카테고리 = 지금 카테고리(여가)',
              page.eval_on_selector('#itemCat', 'e => e.value') == '여가',
              page.eval_on_selector('#itemCat', 'e => e.value'))
        page.select_option('#itemCat', '식비')
        page.click('#modalRoot [data-action="item-save"]')
        page.wait_for_timeout(400)
        moved = [it for g in (stored(page)['months']['2026-12']['fixedGroups']) for it in g['items'] if it['id'] == 'i8']
        moved_group = [g['name'] for g in stored(page)['months']['2026-12']['fixedGroups'] if any(it['id'] == 'i8' for it in g['items'])]
        check('카테고리를 바꾼 항목이 식비 그룹으로 이동', bool(moved) and moved[0]['category'] == '식비' and moved_group == ['식비'], moved_group)
        titles2 = category_titles(page)
        check('여가 카드는 사라지고 식비 카드가 생김', '여가' not in titles2 and '식비' in titles2, titles2)
        check('식비 카드에 그 항목이 보임',
              '페이코 정기결제' in page.locator('.category-card', has_text='식비').first.inner_text())
        check('이동 토스트 안내', '식비' in toast_text(page) and '옮겼' in toast_text(page), toast_text(page))

        # ---------------------------------------------------------- 결제 수단별 전환
        switch_view(page, 'method')
        check('결제 수단별 선택 표시',
              page.get_attribute('[data-action="fixed-view"][data-value="method"]', 'aria-pressed') == 'true')
        check('결제 수단 카드 5개', page.locator('.method-card').count() == 5,
              page.locator('.method-card').count())
        check('지출 그룹 카드는 보이지 않음', page.locator('.group-card:not(.method-card)').count() == 0,
              page.locator('.group-card:not(.method-card)').count())
        titles = method_titles(page)
        check('카드 순서 — 카드 → 통장 → 현금 → 직접 입력 → 미지정',
              titles == ['[카드] 신한카드', '[통장] 생활비 통장', '현금', '페이코', '결제수단 미지정'], titles)
        check('상단 요약 — 결제 수단 5개 · 항목 9개 · 예상 1,970,000',
              '결제 수단 5개 · 항목 9개 · 예상 합계 1,970,000원' in body_text(page),
              [l for l in body_text(page).split('\n') if '결제 수단 5개' in l][:2])
        metas = page.evaluate("Array.from(document.querySelectorAll('.method-card .mh-meta')).map(function (e) { return e.textContent.trim(); })")
        check('카드 헤더 — 건수·예상·실지출 합계',
              metas == [
                  '3건 · 예상 490,000원 · 실지출 490,000원',
                  '3건 · 예상 1,260,000원 · 실지출 1,212,000원',
                  '1건 · 예상 50,000원 · 실지출 50,000원',
                  '1건 · 예상 20,000원 · 실지출 20,000원',
                  '1건 · 예상 150,000원 · 실지출 140,000원',
              ], metas)
        badges = page.evaluate("Array.from(document.querySelectorAll('.method-card .mh-badge')).map(function (e) { return e.textContent.trim(); })")
        check('차이 배지 — 일치 / 절감', badges.count('예상 일치') == 3 and '-48,000원' in badges and '-10,000원' in badges, badges)

        # ---------------------------------------------------------- 항목 줄 배지
        first = page.locator('.method-card').first.locator('.gi-row').nth(1)
        check('신한카드 첫 항목 이름', first.locator('.gi-name-t').inner_text().strip() == '넷플릭스·유튜브',
              first.locator('.gi-name-t').inner_text())
        check('항목 줄에 카테고리 배지',
              first.locator('.fixed-group-badge').inner_text().strip() == '통신',
              first.locator('.fixed-group-badge').count())
        check('항목 줄에 매월 12일 배지',
              first.locator('.fixed-day-badge').inner_text().strip() == '매월 12일',
              first.locator('.fixed-day-badge').count())
        days = page.evaluate("Array.from(document.querySelectorAll('.method-card .fixed-day-badge')).map(function (e) { return e.textContent.trim(); })")
        check('매월 말일 배지도 그대로', '매월 말일' in days, days)
        check('미지정 카드 항목에도 카테고리 배지가 있음',
              page.locator('.method-card').nth(4).locator('.fixed-group-badge').first.inner_text().strip() == '기타')
        check('두 가지 보기 방식 안내 카드', '두 가지 보기 방식 안내' in body_text(page))
        shots.append(shot(page, 'soso-fixed-split-method.png', full=True))

        # ---------------------------------------------------------- 실지출 수정 → 카드 합계 반영
        act = page.locator('[data-action="fixed-actual"][data-iid="i1"]')
        check('결제 수단별 보기에서도 실지출 입력칸', act.count() == 1, act.count())
        act.click()
        act.fill('40000')
        act.press('Enter')
        page.wait_for_timeout(400)
        check('실지출 40,000 저장', fixed_items(page)['i1']['actual'] == 40000, fixed_items(page)['i1'].get('actual'))
        metas = page.evaluate("Array.from(document.querySelectorAll('.method-card .mh-meta')).map(function (e) { return e.textContent.trim(); })")
        check('신한카드 합계가 498,000으로 반영', metas[0] == '3건 · 예상 490,000원 · 실지출 498,000원', metas[0])
        heads = page.evaluate("Array.from(document.querySelectorAll('.method-card .mh-top')).map(function (e) { return e.innerText.replace(/\\n/g, ' | '); })")
        check('초과 배지 ▲ 8,000원 초과', '▲ 8,000원 초과' in heads[0], heads[0])
        check('초과한 실지출 칸 빨간 표시', 'over' in (act.get_attribute('class') or ''), act.get_attribute('class'))
        note = page.inner_text('#fixedViewNote')
        check('상단 요약 예상 합계는 그대로 1,970,000', '1,970,000' in note, note)
        shots.append(shot(page, 'soso-fixed-split-edited.png', full=True))

        # ---------------------------------------------------------- 항목 수정 모달의 결제 수단
        page.click('[data-action="edit-item"][data-iid="i1"]')
        page.wait_for_timeout(300)
        check('항목 수정 모달 열림', page.locator('#modalRoot .modal').count() == 1)
        check('모달 결제 수단 선택칸', page.locator('#itemMethodSelect').count() == 1)
        check('저장된 결제 수단이 선택돼 있음',
              page.eval_on_selector('#itemMethodSelect', 'e => e.value') == '신한카드',
              page.eval_on_selector('#itemMethodSelect', 'e => e.value'))
        opts = page.evaluate("Array.from(document.querySelectorAll('#itemMethodSelect option')).map(function (o) { return o.textContent.trim(); })")
        check('계좌 목록형 옵션 — 카드/통장/현금/직접 입력',
              opts[:2] == ['지정 안 함', '[카드] 신한카드'] and '[통장] 생활비 통장' in opts and '현금' in opts and '직접 입력...' in opts,
              opts)
        page.select_option('#itemMethodSelect', '현금')
        page.click('#modalRoot [data-action="item-save"]')
        page.wait_for_timeout(400)
        check('결제 수단 저장', fixed_items(page)['i1']['method'] == '현금', fixed_items(page)['i1'].get('method'))
        titles = method_titles(page)
        check('옮겨 간 뒤에도 카드 순서 그대로', titles == ['[카드] 신한카드', '[통장] 생활비 통장', '현금', '페이코', '결제수단 미지정'], titles)
        metas = page.evaluate("Array.from(document.querySelectorAll('.method-card .mh-meta')).map(function (e) { return e.textContent.trim(); })")
        check('신한카드 2건으로 줄어듦', metas[0] == '2건 · 예상 458,000원 · 실지출 458,000원', metas[0])
        check('현금 2건으로 늘어남', metas[2] == '2건 · 예상 82,000원 · 실지출 90,000원', metas[2])
        rows_cash = page.locator('.method-card').nth(2).locator('.gi-row').count()
        check('현금 카드에 두 항목', rows_cash == 3, rows_cash)  # 머리줄 1 + 항목 2

        # ---------------------------------------------------------- 새로고침 후 보기 유지
        page.reload(wait_until='load')
        page.wait_for_timeout(600)
        open_fixed(page)
        check('새로고침 뒤에도 결제 수단별 보기 유지',
              page.get_attribute('[data-action="fixed-view"][data-value="method"]', 'aria-pressed') == 'true')
        check('새로고침 뒤 저장된 보기 값', page.evaluate("JSON.parse(localStorage.getItem('%s') || '{}').fixedView" % UI_KEY) == 'method')
        check('새로고침 뒤 결제 수단 저장 유지', fixed_items(page)['i1']['method'] == '현금', fixed_items(page)['i1'].get('method'))
        check('콘솔·페이지 오류 없음(PC)', not errors, errors[:3])
        ctx.close()

        # ---------------------------------------------------------- 모바일 390px
        ctx, page, errors = new_page(browser, base, seed_state(), width=390, height=844, mobile=True)
        open_fixed(page)
        switch_view(page, 'method')
        check('모바일: 결제 수단 카드 5개', page.locator('.method-card').count() == 5,
              page.locator('.method-card').count())
        box = page.locator('.method-card').first.bounding_box()
        check('모바일: 카드가 한 열로 화면 폭에 맞음', bool(box) and box['width'] > 300 and box['width'] <= 390, box)
        overflow = page.evaluate("document.documentElement.scrollWidth - window.innerWidth")
        check('모바일: 가로 넘침 없음', overflow <= 1, overflow)
        check('모바일: 토글 버튼 보임', page.locator('[data-action="fixed-view"][data-value="method"]').is_visible())
        act = page.locator('[data-action="fixed-actual"][data-iid="i4"]')
        check('모바일: 실지출 칸 보임', act.is_visible())
        act.click()
        act.fill('270000')
        act.press('Enter')
        page.wait_for_timeout(400)
        check('모바일: 실지출 270,000 저장', fixed_items(page)['i4']['actual'] == 270000, fixed_items(page)['i4'].get('actual'))
        metas = page.evaluate("Array.from(document.querySelectorAll('.method-card .mh-meta')).map(function (e) { return e.textContent.trim(); })")
        check('모바일: 통장 카드 합계 반영', metas[1] == '3건 · 예상 1,260,000원 · 실지출 1,220,000원', metas[1])
        shots.append(shot(page, 'soso-fixed-split-mobile.png', full=True))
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
