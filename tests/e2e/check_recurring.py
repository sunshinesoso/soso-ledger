#!/usr/bin/env python3
"""소소 가계부 화면(E2E) 테스트 — 매달 반복 이체·예정 체크 (v1.7.1).

실제 브라우저에서 아래를 확인합니다. 데스크톱(1440px)·모바일(390px) 두 화면, 콘솔 오류 0건.
  1. `⇄ 이체` 입력에서 `매달 반복 이체에도 등록` + `매달 이체 일자` → 이번 달은 ‘이체 완료’로 기록
  2. 다음 달을 열면 `이체 예정(☐)`이 저절로 생기고, 그 상태로는 통장 잔액이 바뀌지 않음
  3. ☐ → ☑ 체크하면 보내는 통장 -, 받는 통장 + 로 잔액이 바뀌고, 다시 누르면 되돌아감
  4. `수정`에서 보내는 통장만 이번 달용으로 바꾸면(이번 달만 수정) 다음 달 규칙은 그대로
  5. `저장 + 바로 완료`로 이번 달만 다른 통장에서 나간 것으로 반영
  6. 다음 달 예정은 여전히 기존 통장 → `건너뜀` → `되돌리기`
  7. `등록된 매달 반복 이체 → 해제` — 앞으로 예정은 사라지고 완료한 이체는 남음
  8. 통장 카드 최근 입출금의 `[예정]` 표시

실행:
    python3 tests/e2e/check_recurring.py                 # 로컬 파일을 띄워 검사
    python3 tests/e2e/check_recurring.py --live          # 배포된 GitHub Pages 검사
    PLAYWRIGHT_CHROMIUM=/path/to/chrome python3 tests/e2e/check_recurring.py

Playwright(pip install playwright)와 chromium 이 필요합니다. 스크린샷은 tests/e2e/shots/ 에 남습니다.
"""
import os
import re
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
PORT = 8773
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


def ym_of(page):
    """화면에 보이는 ‘2026년 12월’ → '2026-12'"""
    label = page.inner_text('#monthLabel')
    m = re.search(r'(\d{4})\s*년\s*(\d{1,2})\s*월', label)
    return f'{m.group(1)}-{int(m.group(2)):02d}'


def next_ym(ym, delta=1):
    y, m = int(ym[:4]), int(ym[5:7])
    idx = y * 12 + (m - 1) + delta
    return f'{idx // 12}-{idx % 12 + 1:02d}'


def balances(page):
    """통장 탭 계좌 카드의 이름 → 표시 잔액"""
    return page.evaluate("""() => {
      const out = {};
      document.querySelectorAll('#view .acc-card').forEach(c => {
        const raw = (c.querySelector('.acc-name') || {}).textContent || '';
        const name = raw.replace(/^\\s*(통장|카드)\\s*/, '').trim();
        const t = (c.querySelector('.acc-balance') || {}).textContent || '';
        const n = Number(String(t).replace(/[^0-9-]/g, ''));
        if (name) out[name] = n;
      });
      return out;
    }""")


def items(page, status):
    return page.eval_on_selector_all(f'.rt-item.{status}', 'els => els.map(e => e.innerText)')


def open_transfer_modal(page):
    page.click('[data-action="add-tx"]')
    page.wait_for_timeout(250)
    page.click('[data-action="tx-type"][data-value="transfer"]')
    page.wait_for_timeout(250)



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
    ctx = browser.new_context(viewport={'width': 1440, 'height': 940}, locale='ko-KR')
    page = ctx.new_page()
    errs = []
    page.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
    page.on('pageerror', lambda e: errs.append('pageerror: ' + str(e)))
    page.on('dialog', lambda d: d.accept())
    page.goto(base, wait_until='networkidle')
    page.wait_for_timeout(700)

    ym = ym_of(page)
    date = f'{ym}-25'

    # 기준 잔액
    page.click('.tab[data-tab="reserve"]')
    expand_bank(page)
    page.wait_for_timeout(350)
    b0 = balances(page)
    check('기준 통장 4개 잔액 읽기', all(k in b0 for k in ['생활비 통장', '고정지출 통장', '여행 통장']), b0)
    check('처음에는 반복 이체 체크 없음', '이번 달 반복 이체 체크' not in page.inner_text('#view'), page.inner_text('#view')[:200])

    # 1) 이체 + 매달 반복 이체 등록
    page.click('.tab[data-tab="monthly"]')
    page.wait_for_timeout(250)
    open_transfer_modal(page)
    rec_hidden = page.eval_on_selector('#txRecBlock', 'el => el.hidden')
    check('이체 모달에 매달 반복 이체 체크가 보임', rec_hidden is False)
    check('체크 전에는 매달 이체 일자 숨김', page.eval_on_selector('#txRecBody', 'el => el.hidden') is True)
    page.select_option('#txFrom', 'acc-living')
    page.select_option('#txTo', 'acc-travel')
    page.fill('#txDate', date)
    page.fill('#txAmount', '10000')
    page.fill('#txMemo', '연간 구독 적립')
    page.check('#txRec')
    page.wait_for_timeout(200)
    check('체크하면 매달 이체 일자 보임', page.eval_on_selector('#txRecBody', 'el => el.hidden') is False)
    page.select_option('#txRecDay', '25')
    page.click('[data-action="tx-save"]')
    page.wait_for_timeout(500)
    check('저장 안내에 매달 반복 등록', '매달 반복으로도 등록' in page.inner_text('#toast'), page.inner_text('#toast'))

    page.click('.tab[data-tab="reserve"]')
    expand_bank(page)
    page.wait_for_timeout(400)
    body = page.inner_text('#view')
    check('통장 탭에 이번 달 반복 이체 체크', '이번 달 반복 이체 체크' in body, body[:300])
    done1 = items(page, 'done')
    check('이번 달은 이체 완료로 기록', len(done1) == 1 and '이체 완료' in done1[0] and '연간 구독 적립' in done1[0], done1)
    check('완료 줄에 보내는 → 받는 통장·금액', '생활비 통장 → 여행 통장' in done1[0] and '10,000원' in done1[0], done1)
    b1 = balances(page)
    check('완료로 기록되어 두 통장 잔액 반영',
          b1['생활비 통장'] == b0['생활비 통장'] - 10000 and b1['여행 통장'] == b0['여행 통장'] + 10000, (b0, b1))
    check('등록된 매달 반복 이체 목록', '등록된 매달 반복 이체' in body and '생활비 통장 → 여행 통장 · 매월 25일' in body,
          body[-400:])
    page.screenshot(path=os.path.join(SHOTS, 'recurring_done_desktop.png'), full_page=True)

    # 2) 다음 달을 열면 이체 예정이 생김 + 잔액 그대로
    page.click('[data-action="month-next"]')
    page.wait_for_timeout(450)
    nxt = next_ym(ym)
    check('다음 달로 이동', ym_of(page) == nxt, (ym, ym_of(page)))
    pend = items(page, 'pending')
    check('새 달에 이체 예정이 자동 생성', len(pend) == 1 and '이체 예정' in pend[0], pend)
    check('예정 줄은 ☐ 체크박스', page.inner_text('.rt-item.pending .rt-check').strip() == '☐',
          page.inner_text('.rt-item.pending .rt-check'))
    check('예정 줄 날짜·금액', '매월 25일' in pend[0] and '10,000원' in pend[0] and '미반영' in pend[0], pend)
    b2 = balances(page)
    check('예정만으로는 통장 잔액이 바뀌지 않음', b2 == b1, (b1, b2))
    page.click('.tab[data-tab="reserve"]')   # 통장 탭 유지(다시 그려도 그대로)
    page.wait_for_timeout(250)
    plan_rows = page.eval_on_selector_all('.acc-entry.acc-plan', 'els => els.map(e => e.innerText)')
    check('통장 카드 최근 입출금에 [예정] 표시', any('예정' in r for r in plan_rows), plan_rows)
    check('예정은 잔액 반영 없음 문구', any('잔액 미반영' in r for r in plan_rows), plan_rows)
    page.screenshot(path=os.path.join(SHOTS, 'recurring_pending_desktop.png'), full_page=True)

    # 3) ☐ → ☑ 체크하면 잔액 반영, 다시 누르면 되돌림
    page.click('.rt-item.pending [data-action="rt-toggle"]')
    page.wait_for_timeout(450)
    done2 = items(page, 'done')
    check('체크하면 이체 완료로 바뀜', len(done2) == 1 and '이체 완료' in done2[0], done2)
    b3 = balances(page)
    check('체크하면 두 통장 잔액 반영',
          b3['생활비 통장'] == b2['생활비 통장'] - 10000 and b3['여행 통장'] == b2['여행 통장'] + 10000, (b2, b3))
    check('체크하면 ⇄ 이체 내역도 생김', page.eval_on_selector_all('.acc-entry.acc-transfer', 'els => els.length') > 0)
    page.click('.rt-item.done [data-action="rt-toggle"]')
    page.wait_for_timeout(450)
    b4 = balances(page)
    check('체크를 풀면 이체 예정으로 되돌아감', len(items(page, 'pending')) == 1, items(page, 'pending'))
    check('체크를 풀면 두 통장 잔액도 되돌림', b4 == b2, (b2, b4))

    # 4) 이번 달만 보내는 통장 바꾸기
    page.click('.rt-item.pending [data-action="rt-edit"]')
    page.wait_for_timeout(350)
    modal = page.inner_text('#modalRoot')
    check('수정 모달 제목', '이번 달 예정 이체 수정' in modal, modal[:200])
    check('보내는 통장 후보에 카드 없음',
          all('[카드]' not in o for o in page.eval_on_selector_all('#rtpFrom option', 'els => els.map(e => e.textContent)')))
    check('이번 달만 수정 기본 체크', page.is_checked('#rtpOnlyThis'))
    check('저장만 하기 · 저장 + 바로 완료 버튼', '저장만 하기' in modal and '저장 + 바로 완료' in modal)
    page.screenshot(path=os.path.join(SHOTS, 'recurring_edit_modal.png'))
    page.select_option('#rtpFrom', 'acc-fixed')
    page.click('[data-action="rt-save"][data-mode="save"]')
    page.wait_for_timeout(450)
    pend2 = items(page, 'pending')
    check('이번 달만 보내는 통장 변경', '고정지출 통장 → 여행 통장' in pend2[0] and '이번 달만 변경' in pend2[0], pend2)
    rule_row = page.inner_text('.rt-rule-row')
    check('반복 규칙은 그대로(생활비 통장)', '생활비 통장 → 여행 통장' in rule_row, rule_row)
    b5 = balances(page)
    check('저장만 하기로는 잔액이 바뀌지 않음', b5 == b2, (b2, b5))

    # 5) 저장 + 바로 완료 — 이번 달만 다른 통장에서 나감
    page.click('.rt-item.pending [data-action="rt-edit"]')
    page.wait_for_timeout(350)
    page.select_option('#rtpFrom', 'acc-fixed')
    page.click('[data-action="rt-save"][data-mode="done"]')
    page.wait_for_timeout(450)
    b6 = balances(page)
    check('저장 + 바로 완료로 완료 처리', len(items(page, 'done')) == 1, items(page, 'done'))
    check('이번 달은 바꾼 통장에서 나감',
          b6['고정지출 통장'] == b5['고정지출 통장'] - 10000 and b6['여행 통장'] == b5['여행 통장'] + 10000
          and b6['생활비 통장'] == b5['생활비 통장'], (b5, b6))
    check('완료 줄에 이번 달만 변경 표시', '이번 달만 변경' in items(page, 'done')[0], items(page, 'done'))

    # 6) 그다음 달은 규칙대로 생활비 통장 → 건너뜀 → 되돌리기
    page.click('[data-action="month-next"]')
    page.wait_for_timeout(450)
    after = next_ym(nxt)
    check('그다음 달로 이동', ym_of(page) == after, (after, ym_of(page)))
    pend3 = items(page, 'pending')
    check('다음 달 예정은 기존 규칙(생활비 통장) 그대로', len(pend3) == 1 and '생활비 통장 → 여행 통장' in pend3[0], pend3)
    b7 = balances(page)
    check('다음 달 예정도 잔액 그대로', b7 == b6, (b6, b7))
    page.click('.rt-item.pending [data-action="rt-skip"]')
    page.wait_for_timeout(400)
    skip = items(page, 'skipped')
    check('건너뜀으로 정리', len(skip) == 1 and '건너뜀' in skip[0], skip)
    b8 = balances(page)
    check('건너뜀은 잔액 그대로', b8 == b6, (b6, b8))
    page.click('.rt-item.skipped [data-action="rt-restore"]')
    page.wait_for_timeout(400)
    check('되돌리기 → 다시 이체 예정', len(items(page, 'pending')) == 1, items(page, 'pending'))
    page.screenshot(path=os.path.join(SHOTS, 'recurring_skip_desktop.png'), full_page=True)

    # 7) 규칙 해제 — 예정은 사라지고 완료한 이체는 남음
    page.click('.rt-rule-row [data-action="rt-rule-off"]')
    page.wait_for_timeout(500)
    body = page.inner_text('#view')
    check('해제하면 등록된 반복 이체 목록이 사라짐', '등록된 매달 반복 이체' not in body, body[-300:])
    check('해제하면 이번 달 예정도 사라짐', len(items(page, 'pending')) == 0, items(page, 'pending'))
    page.click('[data-action="month-prev"]')
    page.wait_for_timeout(450)
    check('해제해도 완료한 이체는 그대로', len(items(page, 'done')) == 1, items(page, 'done'))
    check('해제 뒤 통장 잔액 유지', balances(page) == b6, balances(page))

    # 8) 새로고침 뒤에도 그대로 + 버전
    page.reload(wait_until='networkidle')
    page.wait_for_timeout(700)
    page.click('[data-action="open-settings"]')
    page.wait_for_timeout(450)
    check('설정에 버전 표시', __import__('re').search(r'버전\s+\d+\.\d+\.\d+', page.inner_text('#modalRoot')) is not None, page.inner_text('#modalRoot')[-200:])
    page.click('[data-action="close-modal"]')
    page.wait_for_timeout(200)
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

    ym = ym_of(page)
    open_transfer_modal(page)
    page.select_option('#txFrom', 'acc-living')
    page.select_option('#txTo', 'acc-emergency')
    page.fill('#txDate', f'{ym}-10')
    page.fill('#txAmount', '20000')
    page.fill('#txMemo', '비상금 적립')
    page.check('#txRec')
    page.wait_for_timeout(200)
    page.select_option('#txRecDay', '10')
    overflow_modal = page.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth')
    check('모바일 이체 모달 가로 넘침 없음', overflow_modal <= 1, overflow_modal)
    page.screenshot(path=os.path.join(SHOTS, 'recurring_modal_mobile.png'))
    page.click('[data-action="tx-save"]')
    page.wait_for_timeout(500)

    page.click('.tab[data-tab="reserve"]')
    expand_bank(page)
    page.wait_for_timeout(400)
    body = page.inner_text('#view')
    check('모바일 통장 탭에 반복 이체 체크', '이번 달 반복 이체 체크' in body and '비상금 적립' in body, body[:300])
    check('모바일 가로 넘침 없음',
          page.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth') <= 1,
          page.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth'))
    page.screenshot(path=os.path.join(SHOTS, 'recurring_mobile.png'), full_page=True)

    page.click('[data-action="month-next"]')
    page.wait_for_timeout(450)
    check('모바일 다음 달 예정 생성', len(items(page, 'pending')) == 1, items(page, 'pending'))
    check('모바일 다음 달 가로 넘침 없음',
          page.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth') <= 1,
          page.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth'))
    page.screenshot(path=os.path.join(SHOTS, 'recurring_pending_mobile.png'), full_page=True)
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
    page.click('[data-action="open-settings"]')
    page.wait_for_timeout(600)
    check('라이브 버전 1.7.6', '버전 1.7.6' in page.inner_text('#modalRoot'), page.inner_text('#modalRoot')[-200:])
    page.click('[data-action="close-modal"]')
    page.wait_for_timeout(200)
    page.click('.tab[data-tab="reserve"]')
    expand_bank(page)
    page.wait_for_timeout(500)
    body = page.inner_text('#view')
    check('라이브 통장 탭', '＋ 통장 추가' in body, body[:200])
    page.click('.tab[data-tab="monthly"]')
    page.wait_for_timeout(300)
    page.click('[data-action="add-tx"]')
    page.wait_for_timeout(300)
    page.click('[data-action="tx-type"][data-value="transfer"]')
    page.wait_for_timeout(250)
    check('라이브 이체 모달에 매달 반복 이체 체크',
          page.query_selector('#txRec') is not None and '매달 반복 이체에도 등록' in page.inner_text('#txRecBlock'))
    page.click('[data-action="close-modal"]')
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
    print(f'{len(fails)} failed' if fails else 'ALL RECURRING UI CHECKS PASSED')
    return 1 if fails else 0


if __name__ == '__main__':
    sys.exit(main())
