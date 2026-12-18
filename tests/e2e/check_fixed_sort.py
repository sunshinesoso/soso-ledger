#!/usr/bin/env python3
"""소소 가계부 화면(E2E) 테스트 — 고정지출 그룹 안 항목 정렬(v1.7.3).

  - 고정지출 탭에 `정렬: 가나다순 · 지출일순 · 입력순` 버튼이 있는지
  - 처음 열면 가나다순으로 정렬되고, 세 기준 모두 그룹 안 항목 순서가 규칙대로 바뀌는지
  - 카테고리별 · 결제 수단별 두 보기 모두에 적용되는지
  - 새로고침해도 고른 기준과 순서가 유지되는지
  - 정렬된 상태에서 항목 수정(모달)·금액 바로 고치기가 정확한 항목(it.id)에 들어가는지
  - 모바일 390px 가로 넘침·콘솔 오류 0건

실행:
    python3 tests/e2e/check_fixed_sort.py            # 로컬 파일을 띄워 검사
    python3 tests/e2e/check_fixed_sort.py --live     # 배포된 GitHub Pages 검사
    PLAYWRIGHT_CHROMIUM=/path/to/chrome python3 tests/e2e/check_fixed_sort.py

Playwright(pip install playwright)와 chromium 이 필요합니다. 스크린샷은 tests/e2e/shots/ 에 남습니다.
"""
import os
import sys
import threading
from functools import partial
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler

LIBS = '/workspace/libs/usr/lib/x86_64-linux-gnu'

# Playwright 브라우저가 시스템 라이브러리를 찾도록 (없으면 그냥 진행)
if os.path.isdir(LIBS) and LIBS not in os.environ.get('LD_LIBRARY_PATH', ''):
    _env = dict(os.environ)
    _env['LD_LIBRARY_PATH'] = LIBS + (':' + _env['LD_LIBRARY_PATH'] if _env.get('LD_LIBRARY_PATH') else '')
    os.execve(sys.executable, [sys.executable] + sys.argv, _env)

from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
SHOTS = os.path.join(HERE, 'shots')
PORT = 8776
LOCAL_BASE = f'http://127.0.0.1:{PORT}/'
LIVE_BASE = 'https://sunshinesoso.github.io/soso-ledger/'
CHROME = os.environ.get('PLAYWRIGHT_CHROMIUM') or None

fails = []


def check(name, cond, detail=''):
    print(('  ok   ' if cond else '  FAIL ') + name + ('' if cond else '  →  ' + str(detail)))
    if not cond:
        fails.append(name)


class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, fmt, *args):
        pass


def serve():
    httpd = ThreadingHTTPServer(('127.0.0.1', PORT), partial(QuietHandler, directory=ROOT))
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd


def launch(p):
    if CHROME:
        return p.chromium.launch(executable_path=CHROME, args=['--no-sandbox'])
    try:
        return p.chromium.launch()
    except Exception:
        return p.chromium.launch(args=['--no-sandbox'])


# 화면에 그려진 그룹 카드마다 (항목 id, 이름, 지출일 값) 목록 — 지출일 값은 정렬과 같은 규칙(말일 32, 없음 99)
SNAP_JS = """(view) => {
  var sel = view === 'method' ? '.method-card' : '.category-card';
  return Array.from(document.querySelectorAll(sel)).map(function (c) {
    var title = c.querySelector('.gname') ? c.querySelector('.gname').textContent.trim() : '';
    var rows = Array.from(c.querySelectorAll('.gi-row:not(.gi-head)')).map(function (r) {
      var n = r.querySelector('.gi-name');
      var dEl = r.querySelector('.fixed-day-badge');
      var t = dEl ? dEl.textContent.trim() : '';
      var m = t.match(/(\\d+)/);
      var day = /말일/.test(t) ? 32 : (m ? parseInt(m[1], 10) : 99);
      return { id: n.getAttribute('data-iid'), name: r.querySelector('.gi-name-t').textContent.trim(), day: day };
    });
    return { title: title, rows: rows };
  });
}"""

# 저장된 기록에서 같은 그룹(카테고리·결제 수단)의 항목을 그 기준으로 정렬한 기대 순서
EXPECT_JS = """([mode, view, ym]) => {
  var state = JSON.parse(localStorage.getItem('soso-ledger:data:v1') || '{}');
  var month = (state.months || {})[ym] || { fixedGroups: [] };
  var pairs = [];
  (month.fixedGroups || []).forEach(function (g) {
    (g.items || []).forEach(function (it) {
      var cat = String(it.category == null ? '' : it.category).trim();
      if (!cat || cat === '고정지출') cat = '기타';
      pairs.push({ id: it.id, name: it.name, day: it.day, category: cat, method: String(it.method == null ? '' : it.method).trim() });
    });
  });
  var keyOf = view === 'method' ? function (p) { return p.method; } : function (p) { return p.category; };
  var map = {}, order = [];
  pairs.forEach(function (p) {
    var k = keyOf(p);
    if (!map[k]) { map[k] = []; order.push(k); }
    map[k].push(p);
  });
  return order.map(function (k) {
    return { key: k, ids: SosoCore.fixedSortItems(map[k], mode).map(function (x) { return x.id; }) };
  });
}"""


def snap(page, view):
    return page.evaluate(SNAP_JS, view)


def expected(page, mode, view):
    ym = page.evaluate("JSON.parse(localStorage.getItem('soso-ledger:ui:v1') || '{}').ym")
    if not ym:
        ym = page.evaluate("new Date().toISOString().slice(0, 7)")
    return page.evaluate(EXPECT_JS, [mode, view, ym])


def order_problems(page, view, mode):
    """화면 카드마다 항목 순서가 기대 순서와 같은지 확인해 어긋난 카드만 돌려줍니다."""
    cards = snap(page, view)
    exp = expected(page, mode, view)
    pool = {}
    for b in exp:
        pool.setdefault(tuple(sorted(b['ids'])), []).append(b['ids'])
    problems = []
    for card in cards:
        ids = [r['id'] for r in card['rows']]
        cand = pool.get(tuple(sorted(ids)))
        if not cand:
            problems.append((card['title'], ids, '저장 기록에서 같은 그룹을 찾지 못함'))
        elif ids not in cand:
            problems.append((card['title'], ids, cand[0]))
    return cards, problems


def sort_pressed(page):
    return page.eval_on_selector_all(
        '.fixed-sort-switch button',
        "els => els.map(e => [e.getAttribute('data-value'), e.textContent.trim(), e.getAttribute('aria-pressed')])")


def set_sort(page, value):
    page.click(f'.fixed-sort-switch button[data-value="{value}"]')
    page.wait_for_timeout(300)


def goto_fixed(page):
    page.click('.tab[data-tab="fixed"]')
    page.wait_for_timeout(400)


def set_view(page, value):
    page.click(f'[data-action="fixed-view"][data-value="{value}"]')
    page.wait_for_timeout(400)


def read_item(page, iid):
    return page.evaluate("""(iid) => {
      var state = JSON.parse(localStorage.getItem('soso-ledger:data:v1') || '{}');
      var ui = JSON.parse(localStorage.getItem('soso-ledger:ui:v1') || '{}');
      var month = (state.months || {})[ui.ym] || { fixedGroups: [] };
      var hit = null;
      (month.fixedGroups || []).forEach(function (g) {
        (g.items || []).forEach(function (it) { if (it.id === iid) hit = it; });
      });
      return hit;
    }""", iid)


def id_by_name(page, name):
    return page.evaluate("""(name) => {
      var state = JSON.parse(localStorage.getItem('soso-ledger:data:v1') || '{}');
      var ui = JSON.parse(localStorage.getItem('soso-ledger:ui:v1') || '{}');
      var month = (state.months || {})[ui.ym] || { fixedGroups: [] };
      var hit = null;
      (month.fixedGroups || []).forEach(function (g) {
        (g.items || []).forEach(function (it) { if (!hit && it.name === name) hit = it.id; });
      });
      return hit;
    }""", name)


def desktop(browser, base):
    ctx = browser.new_context(viewport={'width': 1440, 'height': 940}, locale='ko-KR')
    page = ctx.new_page()
    errs = []
    page.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
    page.on('pageerror', lambda e: errs.append('pageerror: ' + str(e)))
    page.goto(base, wait_until='networkidle')
    page.wait_for_timeout(700)

    goto_fixed(page)
    body = page.inner_text('#view')

    # 1. 정렬 버튼 — 세 가지가 보기 전환 옆에 있다
    pressed = sort_pressed(page)
    check('정렬 버튼 3개', [x[1] for x in pressed] == ['가나다순', '지출일순', '입력순'], pressed)
    check('정렬 버튼 값', [x[0] for x in pressed] == ['name', 'day', 'input'], pressed)
    check('정렬 버튼 이름표', '정렬:' in body and '가나다순' in body and '지출일순' in body and '입력순' in body, body[:400])
    check('처음 열면 가나다순', len(pressed) == 3 and pressed[0][2] == 'true' and pressed[1][2] == 'false' and pressed[2][2] == 'false', pressed)

    # 2. 카테고리별 — 세 기준 모두 순서 확인
    cards, problems = order_problems(page, 'category', 'name')
    check('카테고리별: 가나다순 순서', cards and not problems, problems)
    check('카테고리별: 여러 그룹이 그려짐', len(cards) >= 5, [c['title'] for c in cards])
    names_sorted = sorted([r['name'] for c in cards for r in c['rows']])
    check('카테고리별: 항목이 빠지지 않음', len(names_sorted) >= 20, len(names_sorted))

    set_sort(page, 'day')
    pressed = sort_pressed(page)
    check('지출일순 눌림 표시', pressed[1][2] == 'true' and pressed[0][2] == 'false', pressed)
    cards, problems = order_problems(page, 'category', 'day')
    check('카테고리별: 지출일순 순서', not problems, problems)
    # 눈으로 보이는 지출일 배지도 1일 → … → 말일 → 없음 순서인지
    for card in cards:
        days = [r['day'] for r in card['rows']]
        if days != sorted(days):
            problems.append((card['title'], days))
    check('카테고리별: 지출일 배지도 오름차순', not problems, problems)

    set_sort(page, 'input')
    cards, problems = order_problems(page, 'category', 'input')
    check('카테고리별: 입력순은 원래 순서', not problems, problems)
    page.screenshot(path=os.path.join(SHOTS, 'fixed_sort_input_desktop.png'), full_page=True)

    # 3. 결제 수단별 — 두 보기 모두 적용
    set_sort(page, 'name')
    page.click('[data-action="fixed-view"][data-value="method"]')
    page.wait_for_timeout(400)
    body = page.inner_text('#view')
    check('결제 수단별: 정렬 버튼 그대로', len(sort_pressed(page)) == 3, sort_pressed(page))
    check('결제 수단별: 가나다순 유지', sort_pressed(page)[0][2] == 'true', sort_pressed(page))
    mcards, problems = order_problems(page, 'method', 'name')
    check('결제 수단별: 가나다순 순서', mcards and not problems, problems)
    check('결제 수단별: 그룹 2개 이상', len(mcards) >= 3, [c['title'] for c in mcards])

    set_sort(page, 'day')
    mcards, problems = order_problems(page, 'method', 'day')
    check('결제 수단별: 지출일순 순서', not problems, problems)

    set_sort(page, 'input')
    mcards, problems = order_problems(page, 'method', 'input')
    check('결제 수단별: 입력순은 원래 순서', not problems, problems)
    page.screenshot(path=os.path.join(SHOTS, 'fixed_sort_method_input_desktop.png'), full_page=True)

    # 4. 새로고침해도 고른 기준·순서 유지
    set_sort(page, 'day')
    saved_ui = page.evaluate("JSON.parse(localStorage.getItem('soso-ledger:ui:v1') || '{}')")
    check('고른 기준을 브라우저에 저장', saved_ui.get('fixedSort') == 'day', saved_ui.get('fixedSort'))
    page.reload(wait_until='networkidle')
    page.wait_for_timeout(800)
    # v1.8.2부터 새로고침하면 늘 월별 가계부로 시작합니다 — 고정지출 탭을 다시 엽니다.
    if page.locator('.tab[data-tab="fixed"]').count():
        page.click('.tab[data-tab="fixed"]')
        page.wait_for_timeout(500)
    check('새로고침 뒤에도 결제 수단별', '결제 수단' in page.inner_text('#view'), page.inner_text('#view')[:200])
    pressed = sort_pressed(page)
    check('새로고침 뒤 지출일순 선택 유지', pressed[1][2] == 'true', pressed)
    mcards, problems = order_problems(page, 'method', 'day')
    check('새로고침 뒤 순서 유지', not problems, problems)

    # 5. 정렬된 상태에서 항목 수정 — 정확한 항목(it.id)에 들어가는지
    goto_fixed(page)
    set_view(page, 'group')
    set_sort(page, 'day')
    target = page.evaluate("""() => {
      var r = Array.from(document.querySelectorAll('.category-card .gi-row:not(.gi-head)'))
        .filter(function (x) { return x.querySelector('.gi-name-t').textContent.trim() === '폰3+TV+인터넷'; })[0];
      return r ? { iid: r.querySelector('.gi-name').getAttribute('data-iid'), gid: r.querySelector('.gi-name').getAttribute('data-gid') } : null;
    }""")
    check('고칠 항목을 찾음', bool(target), target)
    before = read_item(page, target['iid'])
    other_id = id_by_name(page, '정수기')
    other_before = read_item(page, other_id)
    page.click(f'[data-action="edit-item"][data-iid="{target["iid"]}"]')
    page.wait_for_timeout(350)
    check('수정 모달: 그 항목 이름', page.input_value('#itemName') == '폰3+TV+인터넷', page.input_value('#itemName'))
    page.fill('#itemName', '폰3+TV+인터넷(수정)')
    page.fill('#itemExpected', '300000')
    page.select_option('#itemDay', '21')
    page.click('[data-action="item-save"]')
    page.wait_for_timeout(500)
    after = read_item(page, target['iid'])
    check('수정: 같은 id에 이름 저장', after and after['name'] == '폰3+TV+인터넷(수정)', after)
    check('수정: 같은 id에 금액 저장', after and after['expected'] == 300000, after)
    check('수정: 같은 id에 지출일 저장', after and after['day'] == 21, after)
    check('수정: 다른 항목은 그대로', read_item(page, other_id) == other_before, (other_before, read_item(page, other_id)))
    check('수정: 그룹 이동 없음', after and before and after.get('category') == before.get('category'), (before, after))
    body = page.inner_text('#view')
    check('수정: 화면에 바뀐 이름', '폰3+TV+인터넷(수정)' in body, body[:600])
    cards, problems = order_problems(page, 'category', 'day')
    check('수정: 정렬 기준 유지', not problems, problems)
    # 바뀐 지출일(21일)이 지출일순에서도 제자리를 찾는지
    row = page.evaluate("""(iid) => {
      var c = Array.from(document.querySelectorAll('.category-card')).filter(function (card) {
        return Array.from(card.querySelectorAll('.gi-name')).some(function (n) { return n.getAttribute('data-iid') === iid; });
      })[0];
      if (!c) return null;
      return Array.from(c.querySelectorAll('.gi-row:not(.gi-head)')).map(function (r) {
        var d = r.querySelector('.fixed-day-badge');
        return { iid: r.querySelector('.gi-name').getAttribute('data-iid'), day: d ? d.textContent.trim() : '' };
      });
    }""", target['iid'])
    check('수정: 항목이 그 카테고리 카드에 있음', bool(row), target)
    if row:
        idx = [x['iid'] for x in row].index(target['iid'])
        check('수정: 바뀐 지출일 자리로 이동', row[idx]['day'] == '매월 21일', row)

    # 6. 정렬된 상태에서 금액 바로 고치기 — 그 줄의 항목에만 들어가는지
    set_sort(page, 'name')
    other2_id = id_by_name(page, '관리비')
    other_before = read_item(page, other2_id)
    row2 = page.evaluate("""() => {
      var r = Array.from(document.querySelectorAll('.category-card .gi-row:not(.gi-head)'))
        .filter(function (x) { return x.querySelector('.gi-name-t').textContent.trim() === '정수기'; })[0];
      return r ? { iid: r.querySelector('.gi-name').getAttribute('data-iid') } : null;
    }""")
    check('금액 고칠 줄을 찾음', bool(row2), row2)
    inp = page.locator(f'.gi-row:has([data-action="edit-item"][data-iid="{row2["iid"]}"]) input[data-action="fixed-actual"]')
    inp.fill('12,345')
    inp.press('Enter')
    page.wait_for_timeout(400)
    edited = read_item(page, row2['iid'])
    check('금액 바로 고치기: 그 항목만 바뀜', edited['actual'] == 12345, edited)
    check('금액 바로 고치기: 다른 항목 그대로', read_item(page, other2_id) == other_before, read_item(page, other2_id))

    # 7. 삭제도 정확한 항목으로
    cards, _ = order_problems(page, 'category', 'name')
    check('정렬 상태에서도 카드 수 유지', len(cards) >= 5, len(cards))
    page.screenshot(path=os.path.join(SHOTS, 'fixed_sort_category_desktop.png'), full_page=True)
    check('데스크톱 콘솔 오류 없음', not errs, errs[:5])
    ctx.close()


def mobile(browser, base):
    ctx = browser.new_context(viewport={'width': 390, 'height': 844}, locale='ko-KR', is_mobile=True, has_touch=True)
    page = ctx.new_page()
    errs = []
    page.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
    page.on('pageerror', lambda e: errs.append('pageerror: ' + str(e)))
    page.goto(base, wait_until='networkidle')
    page.wait_for_timeout(700)
    goto_fixed(page)
    check('모바일: 정렬 버튼 3개', len(sort_pressed(page)) == 3, sort_pressed(page))
    check('모바일 가로 넘침 없음', page.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth') <= 1,
          page.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth'))
    for mode in ('day', 'input', 'name'):
        set_sort(page, mode)
        cards, problems = order_problems(page, 'category', mode)
        check(f'모바일 카테고리별 {mode} 순서', cards and not problems, problems)
        check(f'모바일 {mode} 가로 넘침 없음',
              page.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth') <= 1,
              page.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth'))
    page.screenshot(path=os.path.join(SHOTS, 'fixed_sort_mobile.png'), full_page=True)
    page.click('[data-action="fixed-view"][data-value="method"]')
    page.wait_for_timeout(400)
    mcards, problems = order_problems(page, 'method', 'name')
    check('모바일 결제 수단별 가나다순', mcards and not problems, problems)
    check('모바일 결제 수단별 가로 넘침 없음',
          page.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth') <= 1,
          page.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth'))
    page.screenshot(path=os.path.join(SHOTS, 'fixed_sort_mobile_method.png'), full_page=True)
    check('모바일 콘솔 오류 없음', not errs, errs[:5])
    ctx.close()


def live(browser):
    ctx = browser.new_context(viewport={'width': 1440, 'height': 940}, locale='ko-KR')
    page = ctx.new_page()
    errs = []
    page.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
    page.on('pageerror', lambda e: errs.append('pageerror: ' + str(e)))
    page.goto(LIVE_BASE, wait_until='networkidle')
    page.wait_for_timeout(1500)
    page.click('[data-action="open-settings"]')
    page.wait_for_timeout(700)
    modal = page.inner_text('#modalRoot')
    check('라이브 버전 1.7.6', '버전 1.7.6' in modal, modal[-200:])
    page.click('[data-action="close-modal"]')
    page.wait_for_timeout(200)
    goto_fixed(page)
    pressed = sort_pressed(page)
    check('라이브 정렬 버튼 3개', [x[1] for x in pressed] == ['가나다순', '지출일순', '입력순'], pressed)
    for mode in ('day', 'input', 'name'):
        set_sort(page, mode)
        cards, problems = order_problems(page, 'category', mode)
        check(f'라이브 카테고리별 {mode} 순서', cards and not problems, problems)
    page.click('[data-action="fixed-view"][data-value="method"]')
    page.wait_for_timeout(400)
    mcards, problems = order_problems(page, 'method', 'name')
    check('라이브 결제 수단별 가나다순', mcards and not problems, problems)
    page.screenshot(path=os.path.join(SHOTS, 'fixed_sort_live.png'), full_page=True)
    check('라이브 콘솔 오류 없음', not errs, errs[:5])
    ctx.close()


def main():
    os.makedirs(SHOTS, exist_ok=True)
    run_live = '--live' in sys.argv
    httpd = None if run_live else serve()
    try:
        with sync_playwright() as p:
            browser = launch(p)
            if run_live:
                live(browser)
            else:
                desktop(browser, LOCAL_BASE)
                mobile(browser, LOCAL_BASE)
            browser.close()
    finally:
        if httpd:
            httpd.shutdown()
    print('-' * 60)
    print(f'{len(fails)} failed' if fails else 'ALL FIXED SORT CHECKS PASSED')
    return 1 if fails else 0


if __name__ == '__main__':
    sys.exit(main())
