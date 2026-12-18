#!/usr/bin/env python3
"""소소 가계부 화면(E2E) 테스트 — 기존 이체를 수정해 반복 이체로 등록 (v1.7.4).

실제 브라우저에서 아래를 확인합니다. 데스크톱(1440px)·모바일(390px) 두 화면, 콘솔 오류 0건.
  1. 한 번만 넣은 `⇄ 이체`를 `수정`으로 열면 `매달 반복 이체에도 등록` + `매달 이체 일자`(날짜의 일)가 보임
  2. 체크하고 저장하면 반복 규칙이 생기고, 그 이번 달 줄(plan)이 **새 이체를 만들지 않고 기존 이체(txId)**에 묶임
  3. 통장 잔액이 두 번 빠지지 않고(이체 한 건만 반영), 다음 달에 `이체 예정(☐)`이 생김
  4. 같은 이체를 다시 수정하면 `✓ 이미 매달 반복 이체(매월 18일)로 등록되어 있어요` 안내가 나오고
     체크박스가 없어 규칙이 두 번 생기지 않음
  5. 이미 반복으로 묶인 이체의 금액을 고치면 이번 달 `이체 완료` 줄에도 같은 금액이 반영됨

실행:
    python3 tests/e2e/check_recurring_edit.py                 # 로컬 파일을 띄워 검사
    python3 tests/e2e/check_recurring_edit.py --live          # 배포된 GitHub Pages 검사
    PLAYWRIGHT_CHROMIUM=/path/to/chrome python3 tests/e2e/check_recurring_edit.py
"""
import os
import re
import sys
import threading
from functools import partial
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler

LIBS = '/workspace/libs/usr/lib/x86_64-linux-gnu'

if os.path.isdir(LIBS) and LIBS not in os.environ.get('LD_LIBRARY_PATH', ''):
    _env = dict(os.environ)
    _env['LD_LIBRARY_PATH'] = LIBS + (':' + _env['LD_LIBRARY_PATH'] if _env.get('LD_LIBRARY_PATH') else '')
    os.execve(sys.executable, [sys.executable] + sys.argv, _env)

from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
SHOTS = os.path.join(HERE, 'shots')
PORT = 8775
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
    label = page.inner_text('#monthLabel')
    m = re.search(r'(\d{4})\s*년\s*(\d{1,2})\s*월', label)
    return f'{m.group(1)}-{int(m.group(2)):02d}'


def next_ym(ym, delta=1):
    y, m = int(ym[:4]), int(ym[5:7])
    idx = y * 12 + (m - 1) + delta
    return f'{idx // 12}-{idx % 12 + 1:02d}'


def balances(page):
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


def state(page):
    return page.evaluate("() => JSON.parse(localStorage.getItem('soso-ledger:data:v1') || '{}')")


def rules(page):
    return state(page).get('recurringTransfers') or []


def month_state(page, ym):
    return (state(page).get('months') or {}).get(ym) or {}


def plans(page, ym):
    return month_state(page, ym).get('transferPlans') or []


def transfer_txs(page, ym):
    return [t for t in (month_state(page, ym).get('txs') or []) if t.get('type') == 'transfer']


def open_transfer_modal(page):
    page.click('[data-action="add-tx"]')
    page.wait_for_timeout(250)
    page.click('[data-action="tx-type"][data-value="transfer"]')
    page.wait_for_timeout(250)


def edit_transfer_row(page, memo):
    page.click(f'.tr-row:has-text("{memo}") [data-action="edit-tx"]')
    page.wait_for_timeout(350)


def open_tab(page, tab):
    page.click(f'.tab[data-tab="{tab}"]')
    page.wait_for_timeout(400)
    if tab == 'reserve':
        expand_bank(page)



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
    date = f'{ym}-18'
    nxt = next_ym(ym)

    open_tab(page, 'reserve')
    b0 = balances(page)
    check('기준 통장 4개 잔액 읽기', all(k in b0 for k in ['생활비 통장', '고정지출 통장', '여행 통장']), b0)
    check('처음에는 반복 이체 규칙 없음', '이번 달 반복 이체 체크' not in page.inner_text('#view'))

    # 1) 한 번만 넣는 이체 — 반복 등록은 하지 않음
    open_tab(page, 'monthly')
    open_transfer_modal(page)
    page.select_option('#txFrom', 'acc-living')
    page.select_option('#txTo', 'acc-travel')
    page.fill('#txDate', date)
    page.fill('#txAmount', '30000')
    page.fill('#txMemo', '보험료 자동이체')
    page.click('[data-action="tx-save"]')
    page.wait_for_timeout(500)
    check('한 번짜리 이체 저장', '이체를 저장했어요' in page.inner_text('#toast'), page.inner_text('#toast'))
    check('저장 때는 반복 등록 안 함', '매달 반복' not in page.inner_text('#toast'), page.inner_text('#toast'))

    open_tab(page, 'reserve')
    b1 = balances(page)
    check('이체 한 건만큼 잔액 반영',
          b1.get('생활비 통장') == b0['생활비 통장'] - 30000 and b1.get('여행 통장') == b0['여행 통장'] + 30000,
          (b0, b1))
    check('아직 반복 이체 체크 카드 없음', '이번 달 반복 이체 체크' not in page.inner_text('#view'))

    # 2) 그 이체를 수정 → 매달 반복 이체 등록 칸이 보임
    open_tab(page, 'monthly')
    edit_transfer_row(page, '보험료 자동이체')
    modal = page.inner_text('#modalRoot')
    check('수정 모달 제목', '내역 수정' in modal, modal[:120])
    check('수정 모달에 매달 반복 이체 체크 보임',
          page.query_selector('#txRecBlock') is not None and not page.eval_on_selector('#txRecBlock', 'el => el.hidden'))
    check('체크박스 문구', '매달 반복 이체에도 등록' in modal, modal[:400])
    check('이미 등록 안내는 아직 없음', page.query_selector('#txRecLinked') is None)
    check('매달 이체 일자 기본값 = 날짜의 일', page.input_value('#txRecDay') == '18', page.input_value('#txRecDay'))
    check('체크 전에는 일자 칸 숨김', page.eval_on_selector('#txRecBody', 'el => el.hidden') is True)
    page.screenshot(path=os.path.join(SHOTS, 'recurring_edit_modal.png'))

    page.check('#txRec')
    page.wait_for_timeout(200)
    check('체크하면 매달 이체 일자 보임', page.eval_on_selector('#txRecBody', 'el => el.hidden') is False)
    check('모달 가로 넘침 없음',
          page.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth') <= 1)
    page.select_option('#txRecDay', '18')
    page.click('[data-action="tx-save"]')
    page.wait_for_timeout(600)
    check('수정 저장 안내에 매달 반복 등록', '이체 내역을 수정했어요' in page.inner_text('#toast')
          and '매달 반복으로도 등록했어요' in page.inner_text('#toast'), page.inner_text('#toast'))

    # 3) 규칙·줄·이체 내역이 한 건씩, 새 이체를 만들지 않음
    rl = rules(page)
    check('반복 규칙 1개 생김', len(rl) == 1, rl)
    if rl:
        check('규칙 값 = 고친 이체',
              rl[0].get('from') == 'acc-living' and rl[0].get('to') == 'acc-travel'
              and rl[0].get('amount') == 30000 and rl[0].get('day') == 18 and rl[0].get('startYm') == ym, rl[0])
    txs = transfer_txs(page, ym)
    check('이번 달 이체 내역은 그대로 1건(중복 생성 없음)', len(txs) == 1, txs)
    pl = plans(page, ym)
    check('이번 달 반복 이체 줄 1개', len(pl) == 1, pl)
    if pl and txs:
        check('그 줄이 기존 이체에 묶임(plan.txId = tx.id)', pl[0].get('txId') == txs[0].get('id'), (pl, txs))
        check('그 줄은 이체 완료', pl[0].get('status') == 'done', pl[0])
        check('그 줄 날짜·금액', pl[0].get('date') == date and pl[0].get('amount') == 30000, pl[0])

    open_tab(page, 'reserve')
    b2 = balances(page)
    check('잔액이 두 번 빠지지 않음(등록 전과 같음)', b2 == b1, (b1, b2))
    done = items(page, 'done')
    check('통장 탭에 이번 달 이체 완료 1건', len(done) == 1 and '생활비 통장 → 여행 통장' in done[0], done)
    check('완료 줄 금액 30,000원', '30,000원' in done[0], done)
    check('등록된 매달 반복 이체 목록', '등록된 매달 반복 이체' in page.inner_text('#view')
          and '매월 18일' in page.inner_text('.rt-rule-row'), page.inner_text('#view')[-300:])
    page.screenshot(path=os.path.join(SHOTS, 'recurring_edit_done_desktop.png'), full_page=True)

    # 다음 달에 이체 예정이 생김
    page.click('[data-action="month-next"]')
    page.wait_for_timeout(450)
    check('다음 달로 이동', ym_of(page) == nxt, (nxt, ym_of(page)))
    pend = items(page, 'pending')
    check('다음 달에 이체 예정 자동 생성', len(pend) == 1 and '이체 예정' in pend[0], pend)
    check('예정 줄 날짜·금액', '매월 18일' in pend[0] and '30,000원' in pend[0] and '미반영' in pend[0], pend)
    b3 = balances(page)
    check('예정은 잔액에 반영 안 됨', b3 == b2, (b2, b3))
    page.screenshot(path=os.path.join(SHOTS, 'recurring_edit_pending_desktop.png'), full_page=True)

    # 4) 같은 이체를 다시 수정 → 이미 등록되어 있다는 안내, 체크박스 없음
    page.click('[data-action="month-prev"]')
    page.wait_for_timeout(450)
    open_tab(page, 'monthly')
    edit_transfer_row(page, '보험료 자동이체')
    modal = page.inner_text('#modalRoot')
    check('다시 수정하면 이미 등록 안내', page.query_selector('#txRecLinked') is not None, modal[:400])
    check('안내 문구에 이미 매달 반복 이체·매월 18일',
          '이미 매달 반복 이체' in modal and '매월 18일' in modal, modal[:400])
    check('그때는 체크박스를 다시 보여 주지 않음', page.query_selector('#txRec') is None, modal[:400])
    page.screenshot(path=os.path.join(SHOTS, 'recurring_edit_linked_modal.png'))
    page.click('[data-action="tx-save"]')
    page.wait_for_timeout(500)
    check('그냥 수정하면 반복 등록 안내는 없음',
          '매달 반복으로도 등록' not in page.inner_text('#toast'), page.inner_text('#toast'))
    check('규칙은 여전히 1개(중복 생성 없음)', len(rules(page)) == 1, rules(page))
    check('이번 달 줄도 여전히 1개', len(plans(page, ym)) == 1, plans(page, ym))
    check('이체 내역도 1건', len(transfer_txs(page, ym)) == 1, transfer_txs(page, ym))

    # 5) 반복으로 묶인 이체의 금액을 고치면 이번 달 완료 줄에도 반영
    edit_transfer_row(page, '보험료 자동이체')
    page.fill('#txAmount', '40000')
    page.click('[data-action="tx-save"]')
    page.wait_for_timeout(600)
    open_tab(page, 'reserve')
    b4 = balances(page)
    check('금액 고치면 그 차이만큼만 잔액 반영',
          b4.get('생활비 통장') == b3['생활비 통장'] - 10000 and b4.get('여행 통장') == b3['여행 통장'] + 10000,
          (b3, b4))
    done2 = items(page, 'done')
    check('이번 달 완료 줄 금액도 40,000원', len(done2) == 1 and '40,000원' in done2[0], done2)

    # 6) 반복을 해제한 뒤 같은 이체를 다시 등록 — 완료 줄이 두 번 생기지 않고 그 줄을 다시 씀
    page.click('.rt-rule-row [data-action="rt-rule-off"]')
    page.wait_for_timeout(600)
    check('해제하면 반복 규칙 0개', len(rules(page)) == 0, rules(page))
    b5 = balances(page)
    open_tab(page, 'monthly')
    edit_transfer_row(page, '보험료 자동이체')
    check('해제 뒤에는 다시 체크박스로 등록 가능', page.query_selector('#txRec') is not None, page.inner_text('#modalRoot')[:300])
    page.check('#txRec')
    page.wait_for_timeout(200)
    page.select_option('#txRecDay', '18')
    page.click('[data-action="tx-save"]')
    page.wait_for_timeout(600)
    check('다시 등록하면 규칙 1개', len(rules(page)) == 1, rules(page))
    check('완료 줄은 여전히 1개(중복 없음)', len(plans(page, ym)) == 1, plans(page, ym))
    check('이체 내역도 1건', len(transfer_txs(page, ym)) == 1, transfer_txs(page, ym))
    open_tab(page, 'reserve')
    check('다시 등록해도 잔액 그대로', balances(page) == b5, (b5, balances(page)))
    check('통장 탭 완료 줄 1건', len(items(page, 'done')) == 1, items(page, 'done'))

    # 버전·콘솔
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
    page.on('dialog', lambda d: d.accept())
    page.goto(base, wait_until='networkidle')
    page.wait_for_timeout(700)

    ym = ym_of(page)
    open_transfer_modal(page)
    page.select_option('#txFrom', 'acc-living')
    page.select_option('#txTo', 'acc-emergency')
    page.fill('#txDate', f'{ym}-05')
    page.fill('#txAmount', '50000')
    page.fill('#txMemo', '비상금 자동이체')
    page.click('[data-action="tx-save"]')
    page.wait_for_timeout(500)

    edit_transfer_row(page, '비상금 자동이체')
    check('모바일 수정 모달에 반복 이체 체크',
          page.query_selector('#txRec') is not None and '매달 반복 이체에도 등록' in page.inner_text('#txRecBlock'))
    check('모바일 매달 이체 일자 기본값', page.input_value('#txRecDay') == '5', page.input_value('#txRecDay'))
    page.check('#txRec')
    page.wait_for_timeout(200)
    page.screenshot(path=os.path.join(SHOTS, 'recurring_edit_modal_mobile.png'))
    check('모바일 수정 모달 가로 넘침 없음',
          page.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth') <= 1)
    page.click('[data-action="tx-save"]')
    page.wait_for_timeout(600)

    open_tab(page, 'reserve')
    check('모바일 통장 탭에 이체 완료 1건', len(items(page, 'done')) == 1, items(page, 'done'))
    check('모바일 반복 규칙 1개', len(rules(page)) == 1, rules(page))
    check('모바일 이체 내역 1건', len(transfer_txs(page, ym)) == 1, transfer_txs(page, ym))
    check('모바일 가로 넘침 없음',
          page.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth') <= 1)
    page.screenshot(path=os.path.join(SHOTS, 'recurring_edit_mobile.png'), full_page=True)

    open_tab(page, 'monthly')
    edit_transfer_row(page, '비상금 자동이체')
    check('모바일 다시 수정하면 이미 등록 안내',
          page.query_selector('#txRecLinked') is not None and page.query_selector('#txRec') is None)
    check('모바일 이미 등록 안내 가로 넘침 없음',
          page.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth') <= 1)
    page.click('[data-action="close-modal"]')
    page.wait_for_timeout(200)
    check('모바일 콘솔 오류 없음', not errs, errs[:5])
    ctx.close()


def live(browser):
    ctx = browser.new_context(viewport={'width': 1440, 'height': 940}, locale='ko-KR')
    page = ctx.new_page()
    errs = []
    page.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
    page.on('pageerror', lambda e: errs.append('pageerror: ' + str(e)))
    page.on('dialog', lambda d: d.accept())
    page.goto(LIVE_BASE, wait_until='networkidle')
    page.wait_for_timeout(1200)

    page.click('[data-action="open-settings"]')
    page.wait_for_timeout(600)
    check('라이브 버전 1.7.6', '버전 1.7.6' in page.inner_text('#modalRoot'), page.inner_text('#modalRoot')[-200:])
    page.click('[data-action="close-modal"]')
    page.wait_for_timeout(200)

    ym = ym_of(page)
    open_transfer_modal(page)
    page.select_option('#txFrom', 'acc-living')
    page.select_option('#txTo', 'acc-travel')
    page.fill('#txDate', f'{ym}-18')
    page.fill('#txAmount', '30000')
    page.fill('#txMemo', '보험료 자동이체')
    page.click('[data-action="tx-save"]')
    page.wait_for_timeout(600)
    edit_transfer_row(page, '보험료 자동이체')
    check('라이브 수정 모달에 매달 반복 이체 체크',
          page.query_selector('#txRec') is not None and '매달 반복 이체에도 등록' in page.inner_text('#txRecBlock'))
    page.check('#txRec')
    page.wait_for_timeout(200)
    page.click('[data-action="tx-save"]')
    page.wait_for_timeout(600)
    open_tab(page, 'reserve')
    check('라이브 반복 규칙 1개', len(rules(page)) == 1, rules(page))
    check('라이브 이체 내역 1건', len(transfer_txs(page, ym)) == 1, transfer_txs(page, ym))
    open_tab(page, 'monthly')
    edit_transfer_row(page, '보험료 자동이체')
    check('라이브 다시 수정하면 이미 등록 안내', page.query_selector('#txRecLinked') is not None)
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
    print(f'{len(fails)} failed' if fails else 'ALL RECURRING EDIT UI CHECKS PASSED')
    return 1 if fails else 0


if __name__ == '__main__':
    sys.exit(main())
