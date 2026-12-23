#!/usr/bin/env python3
"""소소 가계부 화면(E2E) 테스트 — 실제 브라우저에서 v1.7.1 화면을 조작합니다.

계산 테스트(tests/run_tests.py)와 별개로, 화면이 그려지고 버튼이 실제로 동작하는지 봅니다.
  - 데스크톱(1440px)·모바일(390px) 두 화면
  - 카드 탭: 카드 추가 → 선결제 → 청구할인 → 할부 모아보기
  - 통장 탭: 카드 출금 예정 · 손잡이를 끌어 통장 순서 바꾸기
  - 이체 목록에 카드가 없는지, 설정의 카테고리 칩을 끌어 순서 바꾸기(◀ ▶ 없음)
  - 콘솔 오류 0건

실행:
    python3 tests/e2e/check_ui.py                 # 로컬 파일을 띄워 검사
    python3 tests/e2e/check_ui.py --live          # 배포된 GitHub Pages 검사
    PLAYWRIGHT_CHROMIUM=/path/to/chrome python3 tests/e2e/check_ui.py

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
PORT = 8771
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



def expand_bank(page):
    """v1.9.0 — 통장 탭의 반복 이체 카드·통장 카드는 기본 접힘입니다. 검사 전에 펼칩니다."""
    page.wait_for_timeout(300)
    if page.locator('.rt-card.collapsed').count():
        page.click('.rt-head-toggle')
        page.wait_for_timeout(250)
    if page.locator('.acc-card.acc-collapsed').count():
        page.click('[data-action="acc-toggle-all"]')
        page.wait_for_timeout(300)


def expand_cards(page):
    """v1.9.4 — 카드 탭의 카드도 기본 접힘입니다. 검사 전에 펼칩니다."""
    page.wait_for_timeout(250)
    if page.locator('.acc-card-bill.acc-collapsed').count():
        page.click('[data-action="card-toggle-all"]')
        page.wait_for_timeout(250)


def desktop(browser, base):
    ctx = browser.new_context(viewport={'width': 1440, 'height': 940}, locale='ko-KR')
    page = ctx.new_page()
    errs = []
    page.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
    page.on('pageerror', lambda e: errs.append('pageerror: ' + str(e)))
    page.goto(base, wait_until='networkidle')
    page.wait_for_timeout(600)

    tabs = page.eval_on_selector_all('.tab', 'els => els.map(e => e.textContent.trim())')
    check('탭 7개 · 순서', tabs == ['월별 가계부', '고정지출', '연간 통합', '캘린더', '통장', '자산관리', '카드'], tabs)

    page.click('.tab[data-tab="card"]')
    page.wait_for_timeout(300)
    body = page.inner_text('#view')
    check('카드 탭 요약 3칸', all(t in body for t in ['카드 결제 예정 합계', '선결제 · 청구할인 차감 합계', '월 누적 사용']), body[:300])

    # 카드 추가 (국민카드 · 결제일 25일 · 고정지출 통장 연결)
    page.click('[data-action="add-card"]')
    page.wait_for_timeout(250)
    page.fill('#accName', '국민카드')
    page.select_option('#accBillingDay', '25')
    page.select_option('#accLinkedBank', 'acc-fixed')
    page.click('[data-action="account-save"]')
    page.wait_for_timeout(400)
    expand_cards(page)
    body = page.inner_text('#view')
    check('카드 추가 후 카드 1장', '국민카드' in body and '11월 사용액' in body, body[:400])
    check('결제일·연결 통장 표시', '결제일 25일' in body and '고정지출 통장' in body, body[:400])

    def due_now():
        t = page.inner_text('.acc-card-bill .bill-line.total')
        return int(''.join(ch for ch in t if ch.isdigit()))

    due0 = due_now()
    check('최종 출금 예정액 > 0', due0 > 0, due0)

    page.click('.acc-card-bill [data-action="card-prepay"]')
    page.wait_for_timeout(250)
    opts = page.eval_on_selector_all('#prepayBank option', 'els => els.map(e => e.textContent)')
    check('선결제 통장 목록에 카드 없음', all('카드' not in o for o in opts) and len(opts) == 4, opts)
    page.fill('#prepayAmount', '30000')
    page.click('[data-action="card-prepay-save"]')
    page.wait_for_timeout(400)
    due1 = due_now()
    check('선결제만큼 출금 예정 감소', due1 == due0 - 30000, (due0, due1))

    page.click('.acc-card-bill [data-action="card-adj-open"]')
    page.wait_for_timeout(250)
    page.fill('#adjAmount', '5000')
    page.fill('#adjMemo', '통신비 할인')
    page.click('[data-action="card-adj-add"]')
    page.wait_for_timeout(400)
    due2 = due_now()
    check('청구할인만큼 출금 예정 감소', due2 == due1 - 5000, (due1, due2))
    page.click('[data-action="close-modal"]')
    page.wait_for_timeout(200)
    body = page.inner_text('#view')
    check('청구할인 메모 표시', '통신비 할인' in body, body[:500])
    check('할부 모아보기 섹션', '할부 모아보기' in body, body[-300:])
    page.screenshot(path=os.path.join(SHOTS, 'card_desktop.png'), full_page=True)

    # 통장 탭
    page.click('.tab[data-tab="reserve"]')
    expand_bank(page)
    page.wait_for_timeout(300)
    body = page.inner_text('#view')
    check('통장 탭에 카드 출금 예정', '국민카드 출금 예정' in body and '출금 후 예상 잔액' in body, body[:800])
    check('통장 탭에 카드 계좌 없음', 'badge-kind card' not in page.inner_html('#view'), '카드 배지')
    names = page.eval_on_selector_all('.acc-grid .acc-name', 'els => els.map(e => e.textContent.trim())')
    grip = page.locator('.acc-grid .acc-card').nth(1).locator('.acc-grip')
    grip.scroll_into_view_if_needed()
    grip.drag_to(page.locator('.acc-grid .acc-card').nth(0), target_position={'x': 90, 'y': 12})
    page.wait_for_timeout(400)
    after = page.eval_on_selector_all('.acc-grid .acc-name', 'els => els.map(e => e.textContent.trim())')
    check('통장 순서 바꾸기', after[0] == names[1] and after[1] == names[0], (names, after))
    page.screenshot(path=os.path.join(SHOTS, 'bank_desktop.png'), full_page=True)

    # 일반 이체 목록에 카드 없음
    page.click('.tab[data-tab="monthly"]')
    page.wait_for_timeout(300)
    page.click('[data-action="add-tx"]')
    page.wait_for_timeout(300)
    page.click('[data-action="tx-type"][data-value="transfer"]')
    page.wait_for_timeout(250)
    from_opts = page.eval_on_selector_all('#txFrom option', 'els => els.map(e => e.textContent)')
    to_opts = page.eval_on_selector_all('#txTo option', 'els => els.map(e => e.textContent)')
    check('이체 보내는 곳에 카드 없음', all('[카드]' not in o for o in from_opts), from_opts)
    check('이체 받는 곳에 카드 없음', all('[카드]' not in o for o in to_opts), to_opts)
    check('이체 목록은 통장 4개', len(from_opts) == 4 and len(to_opts) == 4, (from_opts, to_opts))
    page.click('[data-action="close-modal"]')
    page.wait_for_timeout(200)

    # 설정 → 카테고리 순서
    page.click('[data-action="open-settings"]')
    page.wait_for_timeout(450)
    page.eval_on_selector('#categorySection', 'el => el.scrollIntoView()')
    page.wait_for_timeout(200)
    chips = page.eval_on_selector_all('#categorySection .cat-group:first-of-type .cat-chip', 'els => els.map(e => e.textContent.trim())')
    check('카테고리 칩에 ◀ ▶ 없음', all('◀' not in c and '▶' not in c for c in chips), chips)
    check('카테고리 칩에 손잡이·수정',
      page.locator('#categorySection .cat-group:first-of-type .cat-grip').count() >= 2 and
      page.locator('#categorySection .cat-group:first-of-type .cat-edit').count() >= 2)
    before = page.eval_on_selector_all('#categorySection .cat-group:first-of-type .cat-name', 'els => els.map(e => e.textContent)')
    src = page.locator('#categorySection .cat-group:first-of-type .cat-chip').nth(1)
    src.scroll_into_view_if_needed()
    src.drag_to(page.locator('#categorySection .cat-group:first-of-type .cat-chip').nth(0), target_position={'x': 4, 'y': 12})
    page.wait_for_timeout(400)
    after = page.eval_on_selector_all('#categorySection .cat-group:first-of-type .cat-name', 'els => els.map(e => e.textContent)')
    check('카테고리 순서 바꾸기', after[0] == before[1] and after[1] == before[0], (before, after))
    saved = page.evaluate("JSON.parse(localStorage.getItem('soso-ledger:data:v1')).settings.expenseCategories.slice(0,3)")
    check('카테고리 순서 저장', saved[0] == before[1], (before, saved))
    page.screenshot(path=os.path.join(SHOTS, 'settings_category.png'))
    page.click('[data-action="close-modal"]')
    page.wait_for_timeout(200)

    # 새로고침 뒤 유지 + 버전
    page.reload(wait_until='networkidle')
    page.wait_for_timeout(600)
    page.click('[data-action="open-settings"]')
    page.wait_for_timeout(450)
    import re as _re
    _ver = _re.search(r'버전\s+(\d+\.\d+\.\d+)', page.inner_text('#modalRoot'))
    check('설정에 버전 표시', bool(_ver) and _ver.group(1).startswith('1.'), page.inner_text('#modalRoot')[-200:])
    page.click('[data-action="close-modal"]')
    page.click('.tab[data-tab="card"]')
    page.wait_for_timeout(300)
    expand_cards(page)
    body = page.inner_text('#view')
    check('새로고침 뒤 카드 유지', '국민카드' in body and '통신비 할인' in body, body[:300])
    check('데스크톱 콘솔 오류 없음', not errs, errs[:5])
    ctx.close()


def mobile(browser, base):
    ctx = browser.new_context(viewport={'width': 390, 'height': 844}, locale='ko-KR', is_mobile=True, has_touch=True)
    page = ctx.new_page()
    errs = []
    page.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
    page.on('pageerror', lambda e: errs.append('pageerror: ' + str(e)))
    page.goto(base, wait_until='networkidle')
    page.wait_for_timeout(600)
    page.click('.tab[data-tab="card"]')
    page.wait_for_timeout(300)
    page.click('[data-action="add-card"]')
    page.wait_for_timeout(250)
    page.fill('#accName', '국민카드')
    page.select_option('#accBillingDay', '25')
    page.select_option('#accLinkedBank', 'acc-fixed')
    page.click('[data-action="account-save"]')
    page.wait_for_timeout(400)
    expand_cards(page)
    page.click('.acc-card-bill [data-action="card-prepay"]')
    page.wait_for_timeout(250)
    page.fill('#prepayAmount', '30000')
    page.click('[data-action="card-prepay-save"]')
    page.wait_for_timeout(400)
    page.screenshot(path=os.path.join(SHOTS, 'card_mobile.png'), full_page=True)
    check('모바일 가로 넘침 없음', page.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth') <= 1,
      page.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth'))
    page.click('.tab[data-tab="reserve"]')
    expand_bank(page)
    page.wait_for_timeout(300)
    page.screenshot(path=os.path.join(SHOTS, 'bank_mobile.png'), full_page=True)
    check('모바일 통장 가로 넘침 없음', page.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth') <= 1,
      page.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth'))
    check('모바일 콘솔 오류 없음', not errs, errs[:5])
    ctx.close()


def live(browser):
    ctx = browser.new_context(viewport={'width': 1440, 'height': 940}, locale='ko-KR')
    page = ctx.new_page()
    errs = []
    page.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
    page.on('pageerror', lambda e: errs.append('pageerror: ' + str(e)))
    page.goto(LIVE_BASE, wait_until='networkidle')
    page.wait_for_timeout(1200)
    tabs = page.eval_on_selector_all('.tab', 'els => els.map(e => e.textContent.trim())')
    check('라이브 탭 7개', len(tabs) == 7 and tabs[-1] == '카드', tabs)
    page.click('[data-action="open-settings"]')
    page.wait_for_timeout(600)
    check('라이브 버전 1.7.6', '버전 1.7.6' in page.inner_text('#modalRoot'), page.inner_text('#modalRoot')[-200:])
    page.click('[data-action="close-modal"]')
    page.click('.tab[data-tab="card"]')
    page.wait_for_timeout(500)
    body = page.inner_text('#view')
    check('라이브 카드 탭', '카드 결제' in body and '할부 모아보기' in body, body[:300])
    page.click('.tab[data-tab="reserve"]')
    expand_bank(page)
    page.wait_for_timeout(400)
    check('라이브 통장 탭', '＋ 통장 추가' in page.inner_text('#view'), page.inner_text('#view')[:200])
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
    print(f'{len(fails)} failed' if fails else 'ALL UI CHECKS PASSED')
    return 1 if fails else 0


if __name__ == '__main__':
    sys.exit(main())
