#!/usr/bin/env python3
"""소소 가계부 화면(E2E) 테스트 — 이체 ‘저축·도약계좌 합계에 포함’ (v1.7.5).

실제 브라우저에서 아래를 확인합니다. 데스크톱(1440px)·모바일(390px) 두 화면, 콘솔 오류 0건.
  1. `⇄ 이체` 입력·수정 모달에 `저축·도약계좌 합계에 포함` 체크가 보이고 **처음에는 꺼져 있음**
  2. 받는 곳을 `청년도약계좌`(이름에 도약)로 골라도 **자동으로 체크되지 않음**
  3. 체크하지 않은 이체는 `저축·도약계좌` 카드와 `이번 달 총 지출` 모두 그대로
  4. 수정에서 체크하면 **저축·도약계좌 카드에만** 더해지고 `이번 달 총 지출`은 그대로
  5. 다시 열면 체크 상태가 그대로 보이고, 체크를 풀면 원래대로 돌아감
  6. 체크한 이체를 매달 반복 이체로 등록하면 규칙에도 표시가 남고,
     다음 달 `이체 예정(☐)`을 체크했을 때 그 달 저축·도약계좌에 들어감

실행:
    python3 tests/e2e/check_savings_transfer.py                 # 로컬 파일을 띄워 검사
    python3 tests/e2e/check_savings_transfer.py --live          # 배포된 GitHub Pages 검사
    PLAYWRIGHT_CHROMIUM=/path/to/chrome python3 tests/e2e/check_savings_transfer.py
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


def ym_of(page):
    label = page.inner_text('#monthLabel')
    m = re.search(r'(\d{4})\s*년\s*(\d{1,2})\s*월', label)
    return f'{m.group(1)}-{int(m.group(2)):02d}'


def next_ym(ym, delta=1):
    y, m = int(ym[:4]), int(ym[5:7])
    idx = y * 12 + (m - 1) + delta
    return f'{idx // 12}-{idx % 12 + 1:02d}'


def kpis(page):
    """월별 가계부 요약 — 이름표별 값(숫자만).

    v1.8.2부터 상단 KPI 카드 5장이 1박스 요약(.month-summary)으로 바뀌었습니다.
    예전 .kpi 카드가 있으면 그것을, 없으면 이번 달 요약 박스에서 읽습니다.
    """
    return page.evaluate("""() => {
      const num = (t) => Number(String(t || '').replace(/[^0-9-]/g, ''));
      const out = {};
      document.querySelectorAll('#view .kpi').forEach(k => {
        const label = ((k.querySelector('.kpi-label') || {}).textContent || '').trim();
        const value = num(((k.querySelector('.kpi-value') || {}).textContent || ''));
        const sub = ((k.querySelector('.kpi-sub') || {}).textContent || '').trim();
        if (label) out[label] = { value: value, sub: sub };
      });
      const box = document.querySelector('#view .month-summary');
      if (box) {
        const cols = box.querySelectorAll('.ms-col');
        cols.forEach(col => {
          const label = ((col.querySelector('.ms-label') || {}).textContent || '').trim();
          const value = num(((col.querySelector('.ms-value') || {}).textContent || ''));
          if (label) out[label] = { value: value, sub: '' };
        });
        const acc = box.querySelector('.ms-item.ms-acc');
        if (acc) out['저축·도약계좌'] = { value: num(acc.textContent), sub: '' };
        const living = box.querySelector('.ms-item:not(.ms-acc)');
        if (living) out['생활비'] = { value: num(living.textContent), sub: '' };
      }
      return out;
    }""")


def state(page):
    return page.evaluate("() => JSON.parse(localStorage.getItem('soso-ledger:data:v1') || '{}')")


def acc_id(page, name):
    return page.evaluate(
        "(n) => { const s = JSON.parse(localStorage.getItem('soso-ledger:data:v1') || '{}');"
        " const a = (s.accounts || []).find(x => x.name === n); return a ? a.id : ''; }", name)


def month_state(page, ym):
    return (state(page).get('months') or {}).get(ym) or {}


def transfer_txs(page, ym):
    return [t for t in (month_state(page, ym).get('txs') or []) if t.get('type') == 'transfer']


def open_tab(page, tab):
    page.click(f'.tab[data-tab="{tab}"]')
    page.wait_for_timeout(400)
    if tab == 'reserve':
        expand_bank(page)


def open_transfer_modal(page):
    page.click('[data-action="add-tx"]')
    page.wait_for_timeout(250)
    page.click('[data-action="tx-type"][data-value="transfer"]')
    page.wait_for_timeout(250)


def edit_transfer_row(page, memo):
    page.click(f'.tr-row:has-text("{memo}") [data-action="edit-tx"]')
    page.wait_for_timeout(350)


def savings_box(page):
    """체크 칸 상태 — 보이는지/체크됐는지/문구."""
    el = page.query_selector('#txSavings')
    if el is None:
        return {'present': False}
    return {
        'present': True,
        'hidden': page.eval_on_selector('#txSavingsBlock', 'el => !!el.hidden'),
        'checked': page.is_checked('#txSavings'),
        'label': page.inner_text('#txSavingsBlock'),
    }


def add_bank(page, name, opening='0'):
    open_tab(page, 'reserve')
    page.click('[data-action="add-bank"]')
    page.wait_for_timeout(300)
    page.fill('#accName', name)
    page.fill('#accOpening', opening)
    page.click('[data-action="account-save"]')
    page.wait_for_timeout(500)


def no_overflow(page):
    return page.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth') <= 1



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

    k0 = kpis(page)
    check('시작: 저축·도약계좌 카드 읽기', '저축·도약계좌' in k0, k0.keys())
    base_saving = k0['저축·도약계좌']['value']
    base_expense = k0['이번 달 총 지출']['value']
    check('시작: 요약 박스에 저축 항목', '저축' in page.inner_text('#view .month-summary'), page.inner_text('#view .month-summary')[:200])
    check('시작: 저축 합계는 고정지출 저축만', base_saving > 0, base_saving)

    # --- 이름에 ‘도약’이 들어간 통장을 하나 만들어 둡니다
    add_bank(page, '청년도약계좌')
    doyak = acc_id(page, '청년도약계좌')
    check('이름에 도약이 들어간 통장 추가', bool(doyak), doyak)

    # 1) 이체 모달 — 체크 칸이 보이고 처음에는 꺼져 있음
    open_tab(page, 'monthly')
    open_transfer_modal(page)
    box = savings_box(page)
    check('이체 모달에 저축·도약계좌 체크 칸', box.get('present') and not box.get('hidden'), box)
    check('체크 문구', '저축·도약계좌 합계에 포함' in box.get('label', ''), box.get('label'))
    check('새 이체는 체크가 꺼진 채로 열림', box.get('checked') is False, box)

    # 2) 받는 곳을 청년도약계좌로 바꿔도 자동으로 켜지지 않음
    page.select_option('#txFrom', 'acc-living')
    page.select_option('#txTo', doyak)
    page.wait_for_timeout(200)
    box2 = savings_box(page)
    check('받는 통장이 청년도약계좌여도 자동 체크 안 됨', box2.get('checked') is False, box2)
    check('도움말에 직접 체크해야 한다는 안내', '직접 체크' in box2.get('label', ''), box2.get('label'))

    page.fill('#txDate', date)
    page.fill('#txAmount', '300000')
    page.fill('#txMemo', '도약계좌 납입')
    page.screenshot(path=os.path.join(SHOTS, 'savings_transfer_modal_desktop.png'))
    check('모달 가로 넘침 없음', no_overflow(page))
    page.click('[data-action="tx-save"]')
    page.wait_for_timeout(600)
    toast = page.inner_text('#toast')
    check('이체 저장 안내', '이체를 저장했어요' in toast, toast)
    check('체크 안 했으니 저축 포함 안내는 없음', '저축·도약계좌에 포함' not in toast, toast)

    # 3) 체크하지 않은 이체 — 저축 카드·총 지출 모두 그대로
    k1 = kpis(page)
    check('체크 안 한 이체는 저축 카드 그대로', k1['저축·도약계좌']['value'] == base_saving,
          (base_saving, k1['저축·도약계좌']))
    check('체크 안 한 이체는 총 지출 그대로', k1['이번 달 총 지출']['value'] == base_expense,
          (base_expense, k1['이번 달 총 지출']))
    row = page.inner_text('.tr-row:has-text("도약계좌 납입")')
    check('이체 줄에 저축 포함 배지는 아직 없음', '저축·도약 포함' not in row, row)
    tx0 = [t for t in transfer_txs(page, ym) if t.get('memo') == '도약계좌 납입']
    check('저장된 이체에 표시가 없음', len(tx0) == 1 and not tx0[0].get('includeInSavings'), tx0)

    # 4) 수정에서 체크 → 저축 카드에만 더해짐
    edit_transfer_row(page, '도약계좌 납입')
    box3 = savings_box(page)
    check('수정 모달에도 체크 칸', box3.get('present') and box3.get('checked') is False, box3)
    page.check('#txSavings')
    page.wait_for_timeout(200)
    check('체크하면 안내 색이 바뀜(.on)', page.eval_on_selector('.tx-savings-toggle', 'el => el.classList.contains("on")'))
    page.click('[data-action="tx-save"]')
    page.wait_for_timeout(600)
    check('수정 안내에 저축 포함', '저축·도약계좌에 포함' in page.inner_text('#toast'), page.inner_text('#toast'))

    k2 = kpis(page)
    check('체크한 이체가 저축 카드에 더해짐', k2['저축·도약계좌']['value'] == base_saving + 300000,
          (base_saving, k2['저축·도약계좌']))
    check('체크한 이체 줄에 저축·도약 포함 배지', '저축·도약 포함' in page.inner_text('#txBody'), page.inner_text('#txBody')[:300])
    check('이번 달 총 지출은 그대로', k2['이번 달 총 지출']['value'] == base_expense,
          (base_expense, k2['이번 달 총 지출']))
    row2 = page.inner_text('.tr-row:has-text("도약계좌 납입")')
    check('이체 줄에 저축·도약 포함 배지', '저축·도약 포함' in row2, row2)
    page.screenshot(path=os.path.join(SHOTS, 'savings_transfer_checked_desktop.png'), full_page=True)

    # 5) 다시 열면 체크 상태가 보이고, 그대로 저장해도 합계가 흔들리지 않음
    edit_transfer_row(page, '도약계좌 납입')
    box4 = savings_box(page)
    check('수정하면 저장된 체크 상태가 보임', box4.get('checked') is True, box4)
    page.click('[data-action="tx-save"]')
    page.wait_for_timeout(500)
    k3 = kpis(page)
    check('그대로 저장해도 저축 카드 그대로', k3['저축·도약계좌']['value'] == base_saving + 300000, k3['저축·도약계좌'])
    check('그대로 저장해도 총 지출 그대로', k3['이번 달 총 지출']['value'] == base_expense, k3['이번 달 총 지출'])

    # 체크를 풀면 원래대로
    edit_transfer_row(page, '도약계좌 납입')
    page.uncheck('#txSavings')
    page.wait_for_timeout(150)
    page.click('[data-action="tx-save"]')
    page.wait_for_timeout(500)
    k4 = kpis(page)
    check('체크를 풀면 저축 카드 원래대로', k4['저축·도약계좌']['value'] == base_saving, k4['저축·도약계좌'])
    check('체크를 풀면 배지도 사라짐', '저축·도약 포함' not in page.inner_text('#txBody'), page.inner_text('#txBody')[:300])
    check('체크를 풀면 총 지출 그대로', k4['이번 달 총 지출']['value'] == base_expense, k4['이번 달 총 지출'])
    row3 = page.inner_text('.tr-row:has-text("도약계좌 납입")')
    check('체크를 풀면 배지도 사라짐', '저축·도약 포함' not in row3, row3)

    # 6) 체크 + 매달 반복 이체로 등록 → 규칙에 표시가 남고 다음 달 예정에도 이어짐
    edit_transfer_row(page, '도약계좌 납입')
    page.check('#txSavings')
    page.check('#txRec')
    page.wait_for_timeout(200)
    page.select_option('#txRecDay', '25')
    page.click('[data-action="tx-save"]')
    page.wait_for_timeout(700)
    rules = state(page).get('recurringTransfers') or []
    check('반복 규칙 1개', len(rules) == 1, rules)
    check('반복 규칙에 저축 표시가 남음', bool(rules) and rules[0].get('includeInSavings') is True, rules)
    plans = month_state(page, ym).get('transferPlans') or []
    check('이번 달 반복 줄에도 저축 표시', bool(plans) and plans[0].get('includeInSavings') is True, plans)
    check('이번 달 저축 카드 = 저축 + 300,000', kpis(page)['저축·도약계좌']['value'] == base_saving + 300000,
          kpis(page)['저축·도약계좌'])
    check('이체 내역은 1건(중복 생성 없음)',
          len([t for t in transfer_txs(page, ym) if t.get('memo') == '도약계좌 납입']) == 1, transfer_txs(page, ym))

    nxt = next_ym(ym)
    page.click('[data-action="month-next"]')
    page.wait_for_timeout(500)
    check('다음 달로 이동', ym_of(page) == nxt, (nxt, ym_of(page)))
    kn = kpis(page)
    check('다음 달 시작 저축 카드 0원', kn['저축·도약계좌']['value'] == 0, kn['저축·도약계좌'])
    open_tab(page, 'reserve')
    page.wait_for_timeout(300)
    page.click('.rt-item.pending [data-action="rt-toggle"]')
    page.wait_for_timeout(600)
    open_tab(page, 'monthly')
    kn2 = kpis(page)
    check('다음 달 예정을 체크하면 저축 카드에 들어감', kn2['저축·도약계좌']['value'] == 300000, kn2['저축·도약계좌'])
    check('다음 달 총 지출은 0원 그대로', kn2['이번 달 총 지출']['value'] == 0, kn2['이번 달 총 지출'])
    page.click('[data-action="month-prev"]')
    page.wait_for_timeout(450)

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
    k0 = kpis(page)
    base_saving = k0['저축·도약계좌']['value']
    base_expense = k0['이번 달 총 지출']['value']

    add_bank(page, '적금 통장')
    sav = acc_id(page, '적금 통장')
    check('모바일: 이름에 적금이 들어간 통장 추가', bool(sav), sav)

    open_tab(page, 'monthly')
    open_transfer_modal(page)
    box = savings_box(page)
    check('모바일 이체 모달에 체크 칸', box.get('present') and not box.get('hidden'), box)
    check('모바일 새 이체는 체크 꺼짐', box.get('checked') is False, box)
    page.select_option('#txFrom', 'acc-fixed')
    page.select_option('#txTo', sav)
    page.wait_for_timeout(200)
    check('모바일: 받는 통장이 적금이어도 자동 체크 안 됨', savings_box(page).get('checked') is False, savings_box(page))
    page.fill('#txDate', f'{ym}-26')
    page.fill('#txAmount', '200000')
    page.fill('#txMemo', '적금 자동이체')
    page.check('#txSavings')
    page.wait_for_timeout(200)
    page.screenshot(path=os.path.join(SHOTS, 'savings_transfer_modal_mobile.png'))
    check('모바일 모달 가로 넘침 없음', no_overflow(page))
    page.click('[data-action="tx-save"]')
    page.wait_for_timeout(600)

    k1 = kpis(page)
    check('모바일: 체크한 이체가 저축 카드에 더해짐', k1['저축·도약계좌']['value'] == base_saving + 200000,
          (base_saving, k1['저축·도약계좌']))
    check('모바일: 이번 달 총 지출은 그대로', k1['이번 달 총 지출']['value'] == base_expense, k1['이번 달 총 지출'])
    check('모바일 가로 넘침 없음', no_overflow(page))
    page.screenshot(path=os.path.join(SHOTS, 'savings_transfer_mobile.png'), full_page=True)

    edit_transfer_row(page, '적금 자동이체')
    check('모바일 수정에서도 체크 상태 유지', savings_box(page).get('checked') is True, savings_box(page))
    check('모바일 수정 모달 가로 넘침 없음', no_overflow(page))
    page.uncheck('#txSavings')
    page.click('[data-action="tx-save"]')
    page.wait_for_timeout(500)
    check('모바일: 체크를 풀면 저축 카드 원래대로', kpis(page)['저축·도약계좌']['value'] == base_saving,
          kpis(page)['저축·도약계좌'])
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
    page.wait_for_timeout(250)

    ym = ym_of(page)
    k0 = kpis(page)
    base_saving = k0['저축·도약계좌']['value']
    base_expense = k0['이번 달 총 지출']['value']

    open_transfer_modal(page)
    box = savings_box(page)
    check('라이브: 이체 모달에 저축·도약계좌 체크 칸', box.get('present') and not box.get('hidden'), box)
    check('라이브: 새 이체는 체크 꺼짐', box.get('checked') is False, box)
    page.fill('#txDate', f'{ym}-27')
    page.fill('#txAmount', '100000')
    page.fill('#txMemo', '저축 이체 확인')
    page.check('#txSavings')
    page.wait_for_timeout(200)
    page.click('[data-action="tx-save"]')
    page.wait_for_timeout(700)
    k1 = kpis(page)
    check('라이브: 체크한 이체가 저축 카드에 더해짐', k1['저축·도약계좌']['value'] == base_saving + 100000,
          (base_saving, k1['저축·도약계좌']))
    check('라이브: 이번 달 총 지출은 그대로', k1['이번 달 총 지출']['value'] == base_expense,
          (base_expense, k1['이번 달 총 지출']))

    edit_transfer_row(page, '저축 이체 확인')
    check('라이브: 수정에서 체크 상태 유지', savings_box(page).get('checked') is True, savings_box(page))
    page.uncheck('#txSavings')
    page.click('[data-action="tx-save"]')
    page.wait_for_timeout(600)
    check('라이브: 체크를 풀면 저축 카드 원래대로', kpis(page)['저축·도약계좌']['value'] == base_saving,
          kpis(page)['저축·도약계좌'])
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
    print(f'{len(fails)} failed' if fails else 'ALL SAVINGS TRANSFER UI CHECKS PASSED')
    return 1 if fails else 0


if __name__ == '__main__':
    sys.exit(main())
