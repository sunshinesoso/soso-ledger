#!/usr/bin/env python3
"""소소 가계부 v1.9.3 화면(E2E) 검사 — 영수증 품목·단가·수량 상세 보기.

  - 데스크톱(1280×800)·모바일(390×844) 두 화면
  - receiptItems·store 가 든 영수증 내역 줄: ≡ 배지 + (N품목), 클릭 커서
  - 행 본문을 누르면 영수증 품목 상세 모달(카테고리 배지·날짜·결제수단·상호명 제목·품목/단가/수량/금액 표·카테고리 합계)
  - 닫기(버튼·✕)·바깥 클릭으로 닫힘, ✎ 내역 수정 → 상세 닫고 내역 수정 모달로 전환
  - 금액·카테고리를 수정해 저장해도 receiptItems·store 가 그대로 남음
  - receiptItems 가 없는 일반 내역 줄은 배지·클릭 동작 없음
  - 설정에 현재 버전(1.9.4) · 콘솔/페이지 오류 0건 · 스크린샷은 tests/e2e/shots/ 에 저장

실행:
    python3 tests/e2e/check_v193.py            # 로컬 파일을 띄워 검사
    python3 tests/e2e/check_v193.py --live     # 배포된 GitHub Pages 검사
"""
import json
import os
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
PORT = 8773
LIVE = '--live' in sys.argv
BASE = 'https://sunshinesoso.github.io/soso-ledger/' if LIVE else f'http://127.0.0.1:{PORT}/'
CHROME = os.environ.get('PLAYWRIGHT_CHROMIUM') or None
DATA_KEY = 'soso-ledger:data:v1'

os.makedirs(SHOTS, exist_ok=True)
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


def shot(page, name):
    page.screenshot(path=os.path.join(SHOTS, name), full_page=False)


def seed_state():
    return {
        'version': 1,
        'theme': 'mint',
        'settings': {
            'defaultMethod': '국민카드',
            'expenseCategories': ['식비', '생필품', '교통', '교육', '기타'],
            'incomeCategories': ['급여', '부수입', '기타수입'],
            'cloud': {'enabled': False, 'config': None, 'ledgerId': 'soso-home',
                      'docId': '', 'pinHash': '', 'includeKeys': False}
        },
        'months': {
            '2026-12': {
                'ym': '2026-12', 'salary': 0, 'fixedGroups': [],
                'txs': [
                    {
                        'id': 'r_food', 'date': '2026-12-20', 'type': 'expense', 'category': '식비',
                        'memo': '이마트 현풍점 보조개 사과 1봉·국산콩 부침두부 300g·서울우유 1L 외 1개',
                        'amount': 24500, 'method': '국민카드', 'source': 'receipt', 'seq': 0,
                        'store': '이마트 현풍점',
                        'receiptItems': [
                            {'name': '보조개 사과 1봉', 'unitPrice': 9900, 'qty': 1, 'amount': 9900},
                            {'name': '국산콩 부침두부 300g', 'unitPrice': 2400, 'qty': 2, 'amount': 4800},
                            {'name': '서울우유 1L', 'unitPrice': 2900, 'qty': 2, 'amount': 5800},
                            {'name': '대파 1단', 'unitPrice': 4000, 'qty': 1, 'amount': 4000}
                        ]
                    },
                    {
                        'id': 'r_life', 'date': '2026-12-20', 'type': 'expense', 'category': '생필품',
                        'memo': '이마트 현풍점 물티슈·주방세제', 'amount': 12800, 'method': '국민카드',
                        'source': 'receipt', 'seq': 1, 'store': '이마트 현풍점',
                        'receiptItems': [
                            {'name': '물티슈', 'unitPrice': 3900, 'qty': 2, 'amount': 7800},
                            {'name': '주방세제', 'unitPrice': 5000, 'qty': 1, 'amount': 5000}
                        ]
                    },
                    {
                        'id': 'plain', 'date': '2026-12-19', 'type': 'expense', 'category': '식비',
                        'memo': '메가커피 아메리카노 (직접 입력)', 'amount': 2000, 'method': '신한카드',
                        'source': 'manual'
                    }
                ],
                'assets': {'deposit': 0, 'savings': 0, 'invest': 0, 'debt': 0}
            }
        },
        'accounts': []
    }


INIT = """
(function () {
  try {
    if (!localStorage.getItem('%s')) localStorage.setItem('%s', %s);
  } catch (e) {}
})();
""" % (DATA_KEY, DATA_KEY, json.dumps(json.dumps(seed_state(), ensure_ascii=False)))


def new_page(browser, width, height, mobile=False):
    ctx = browser.new_context(viewport={'width': width, 'height': height}, locale='ko-KR',
                              is_mobile=mobile, has_touch=mobile)
    page = ctx.new_page()
    errs = []
    page.on('console', lambda m: errs.append('console: ' + m.text) if m.type == 'error' else None)
    page.on('pageerror', lambda e: errs.append('pageerror: ' + str(e)))
    page.on('dialog', lambda d: d.accept())
    page.add_init_script(script=INIT)
    page.goto(BASE, wait_until='networkidle')
    page.wait_for_timeout(800)
    return ctx, page, errs


def state_of(page):
    return page.evaluate("JSON.parse(localStorage.getItem('%s'))" % DATA_KEY)


def find_tx(page, tid):
    st = state_of(page)
    for t in st['months']['2026-12']['txs']:
        if t.get('id') == tid:
            return t
    return None


def modal_info(page):
    return page.evaluate("""() => {
      const m = document.querySelector('.modal.receipt-detail');
      if (!m) return null;
      const rows = Array.from(m.querySelectorAll('tbody tr')).map(tr =>
        Array.from(tr.querySelectorAll('td')).map(td => td.innerText.trim()));
      return {
        chip: (m.querySelector('.rd-meta .chip') || {}).innerText || '',
        date: (m.querySelector('.rd-date') || {}).innerText || '',
        title: (m.querySelector('.rd-title') || {}).innerText || '',
        heads: Array.from(m.querySelectorAll('thead th')).map(th => th.innerText.trim()),
        rows: rows,
        sumLabel: (m.querySelector('.rd-sum-label') || {}).innerText || '',
        sumAmt: (m.querySelector('.rd-sum-amt') || {}).innerText || '',
        buttons: Array.from(m.querySelectorAll('.rd-actions button')).map(b => b.innerText.trim())
      };
    }""")


def desktop(browser):
    print('\n[데스크톱 1280×800]')
    ctx, page, errs = new_page(browser, 1280, 800)

    # 목록 — ≡ 배지·품목 수·클릭 커서
    badge_cnt = page.locator('#txBody .receipt-badge').count()
    check('목록: receiptItems 있는 줄 2개에 ≡ 배지', badge_cnt == 2, badge_cnt)
    body = page.inner_text('#txBody')
    check('목록: 품목 수 표시 (4품목)·(2품목)', '(4품목)' in body and '(2품목)' in body, body)
    first = page.locator('#txBody tr.tx-receipt-row', has_text='보조개 사과').first
    check('목록: 영수증 줄에 tx-receipt-row·open-receipt', first.count() == 1 and
          first.get_attribute('data-action') == 'open-receipt')
    cur = page.eval_on_selector('#txBody tr.tx-receipt-row', 'el => getComputedStyle(el).cursor')
    check('목록: 영수증 줄 클릭 커서 pointer', cur == 'pointer', cur)
    plain = page.locator('#txBody tr', has_text='메가커피').first
    check('목록: 일반 줄은 배지·open-receipt 없음', plain.locator('.receipt-badge').count() == 0 and
          plain.get_attribute('data-action') is None)
    page.locator('.card-head', has_text='수입·지출 내역').scroll_into_view_if_needed()
    page.wait_for_timeout(250)
    shot(page, 'v193_desktop_list.png')

    # 일반 줄 클릭 → 아무 모달도 안 열림
    plain.locator('.memo-cell').click()
    page.wait_for_timeout(200)
    check('일반 줄 클릭: 모달 안 열림', page.locator('#modalRoot .modal').count() == 0)

    # 영수증 줄 클릭 → 품목 상세 모달
    first.locator('.memo-cell').click()
    page.wait_for_timeout(300)
    info = modal_info(page)
    check('상세 모달 열림', info is not None, page.inner_text('#modalRoot')[:200])
    if info:
        check('상세: 카테고리 배지 식비', info['chip'] == '식비', info['chip'])
        check('상세: 날짜·결제수단 2026-12-20 · 국민카드', info['date'] == '2026-12-20 · 국민카드', info['date'])
        check('상세: 제목 이마트 현풍점 영수증 품목', info['title'] == '이마트 현풍점 영수증 품목', info['title'])
        check('상세: 표 머리 품목·단가·수량·금액', info['heads'] == ['품목', '단가', '수량', '금액'], info['heads'])
        check('상세: 품목 4줄', len(info['rows']) == 4, info['rows'])
        check('상세: 둘째 줄 단가 2,400원 × 수량 2 = 4,800원',
              info['rows'][1] == ['국산콩 부침두부 300g', '2,400원', '2', '4,800원'], info['rows'][1])
        check('상세: 마지막 줄 대파 1단', info['rows'][3] == ['대파 1단', '4,000원', '1', '4,000원'], info['rows'][3])
        check('상세: 합계 식비 합계 (4개 품목) 24,500원',
              info['sumLabel'] == '식비 합계 (4개 품목)' and info['sumAmt'] == '24,500원',
              (info['sumLabel'], info['sumAmt']))
        check('상세: 버튼 ✎ 내역 수정 · 닫기', info['buttons'] == ['✎ 내역 수정', '닫기'], info['buttons'])
    shot(page, 'v193_desktop_modal.png')

    # 닫기 버튼
    page.locator('#modalRoot .rd-actions [data-action="close-modal"]').click()
    page.wait_for_timeout(250)
    check('상세: 닫기 버튼으로 닫힘', page.locator('#modalRoot .modal').count() == 0)

    # ✕ 버튼
    first.locator('.memo-cell').click()
    page.wait_for_timeout(250)
    page.locator('#modalRoot .receipt-detail .close-x').click()
    page.wait_for_timeout(200)
    check('상세: ✕ 버튼으로 닫힘', page.locator('#modalRoot .modal').count() == 0)

    # 바깥(배경) 클릭
    first.locator('.memo-cell').click()
    page.wait_for_timeout(250)
    page.locator('.modal-backdrop').click(position={'x': 8, 'y': 8})
    page.wait_for_timeout(200)
    check('상세: 바깥 클릭으로 닫힘', page.locator('#modalRoot .modal').count() == 0)

    # ✎ 버튼은 상세 대신 내역 수정 모달을 바로 연다
    first.locator('[data-action="edit-tx"]').click()
    page.wait_for_timeout(300)
    check('✎ 버튼: 상세 없이 내역 수정 모달만 열림',
          page.locator('#modalRoot .receipt-detail').count() == 0 and
          page.locator('#modalRoot .modal').count() == 1 and
          '내역 수정' in page.inner_text('#modalRoot .modal header'))
    page.click('[data-action="close-modal"]')
    page.wait_for_timeout(200)

    # 상세 → ✎ 내역 수정 → 금액·카테고리 수정 저장 → receiptItems·store 유지
    first.locator('.memo-cell').click()
    page.wait_for_timeout(250)
    page.locator('#modalRoot [data-action="receipt-detail-edit"]').click()
    page.wait_for_timeout(300)
    check('상세 ✎ 내역 수정: 상세 닫고 내역 수정 모달로 전환',
          page.locator('#modalRoot .receipt-detail').count() == 0 and
          '내역 수정' in page.inner_text('#modalRoot .modal header') and
          page.locator('#txAmount').count() == 1)
    check('내역 수정 모달: 기존 금액·내용·카테고리 채워짐',
          page.input_value('#txAmount') == '24,500' and page.input_value('#txCat') == '식비',
          (page.input_value('#txAmount'), page.input_value('#txCat')))
    shot(page, 'v193_desktop_edit.png')
    page.fill('#txAmount', '25000')
    page.click('[data-action="tx-save"]')
    page.wait_for_timeout(350)
    saved = find_tx(page, 'r_food')
    check('금액 수정 저장: 금액 25,000 반영', saved and saved['amount'] == 25000, saved and saved.get('amount'))
    check('금액 수정 저장: receiptItems 4개·store 그대로',
          saved and len(saved.get('receiptItems', [])) == 4 and saved.get('store') == '이마트 현풍점' and
          saved['receiptItems'][1]['unitPrice'] == 2400 and saved['receiptItems'][1]['qty'] == 2, saved)

    first = page.locator('#txBody tr.tx-receipt-row', has_text='보조개 사과').first
    check('금액 수정 후 목록에 ≡ (4품목) 유지', first.locator('.receipt-badge').count() == 1 and
          '(4품목)' in first.inner_text(), first.inner_text())

    # 카테고리를 바꿔도 receiptItems·store 유지
    first.locator('[data-action="edit-tx"]').click()
    page.wait_for_timeout(250)
    page.select_option('#txCat', '교육')
    page.click('[data-action="tx-save"]')
    page.wait_for_timeout(350)
    saved2 = find_tx(page, 'r_food')
    check('카테고리 수정 저장: 교육·25,000 반영',
          saved2 and saved2['category'] == '교육' and saved2['amount'] == 25000, saved2)
    check('카테고리 수정 저장: receiptItems 4개·store 그대로',
          saved2 and len(saved2.get('receiptItems', [])) == 4 and saved2.get('store') == '이마트 현풍점', saved2)

    first = page.locator('#txBody tr.tx-receipt-row', has_text='보조개 사과').first
    first.locator('.memo-cell').click()
    page.wait_for_timeout(300)
    info2 = modal_info(page)
    check('수정 뒤 상세: 교육 배지·합계 25,000원·품목 4개 유지',
          info2 is not None and info2['chip'] == '교육' and
          info2['sumLabel'] == '교육 합계 (4개 품목)' and info2['sumAmt'] == '25,000원' and len(info2['rows']) == 4,
          info2)
    page.keyboard.press('Escape')
    page.wait_for_timeout(200)
    check('상세: Esc로도 닫힘', page.locator('#modalRoot .modal').count() == 0)

    # 생필품 상세 (2품목)
    life = page.locator('#txBody tr.tx-receipt-row', has_text='물티슈').first
    life.locator('.memo-cell').click()
    page.wait_for_timeout(300)
    info3 = modal_info(page)
    check('생필품 상세: 2품목·12,800원', info3 is not None and info3['chip'] == '생필품' and
          info3['rows'][0] == ['물티슈', '3,900원', '2', '7,800원'] and
          info3['sumLabel'] == '생필품 합계 (2개 품목)' and info3['sumAmt'] == '12,800원', info3)
    page.locator('#modalRoot .rd-actions [data-action="close-modal"]').click()
    page.wait_for_timeout(200)

    # 설정 버전
    page.click('[data-action="open-settings"]')
    page.wait_for_timeout(350)
    sm = page.inner_text('#modalRoot')
    check('설정에 버전 1.9.4', '버전 1.9.4' in sm, sm[-200:])
    page.click('[data-action="close-modal"]')
    page.wait_for_timeout(150)

    check('데스크톱 콘솔·페이지 오류 없음', not errs, errs[:5])
    ctx.close()


def mobile(browser):
    print('\n[모바일 390×844]')
    ctx, page, errs = new_page(browser, 390, 844, mobile=True)

    badge = page.locator('#txBody .receipt-badge')
    check('모바일: ≡ 배지 2개·(4품목) 표시', badge.count() == 2 and '(4품목)' in page.inner_text('#txBody'),
          page.inner_text('#txBody'))
    shot(page, 'v193_mobile_list.png')

    row = page.locator('#txBody tr.tx-receipt-row', has_text='보조개 사과').first
    row.locator('.memo-cell').click()
    page.wait_for_timeout(350)
    info = modal_info(page)
    check('모바일: 상세 모달 열림·제목·4줄·합계', info is not None and
          info['title'] == '이마트 현풍점 영수증 품목' and len(info['rows']) == 4 and
          info['sumAmt'] == '24,500원' and info['buttons'] == ['✎ 내역 수정', '닫기'], info)
    geo = page.evaluate("""() => {
      const m = document.querySelector('.modal.receipt-detail');
      if (!m) return null;
      const b = m.getBoundingClientRect();
      const w = document.querySelector('.rd-table-wrap');
      return {l: b.left, r: b.right, t: b.top, b: b.bottom, w: b.width,
              vw: window.innerWidth, vh: window.innerHeight,
              sw: document.documentElement.scrollWidth,
              tw: w ? w.scrollWidth : 0, cw: w ? w.clientWidth : 0};
    }""")
    check('모바일: 모달이 화면 안에 들어옴(가로 넘침 없음)',
          geo is not None and geo['l'] >= -1 and geo['r'] <= geo['vw'] + 1 and
          geo['sw'] <= geo['vw'] + 1 and geo['tw'] <= geo['cw'] + 2, geo)
    check('모바일: 모달 내용이 화면 높이 안에서 스크롤 가능',
          geo is not None and geo['t'] >= -1 and geo['b'] <= geo['vh'] + 1, geo)
    shot(page, 'v193_mobile_modal.png')

    # 상세 → 내역 수정 전환
    page.locator('#modalRoot [data-action="receipt-detail-edit"]').click()
    page.wait_for_timeout(300)
    check('모바일: 상세 ✎ 내역 수정 → 내역 수정 모달',
          page.locator('#modalRoot .receipt-detail').count() == 0 and page.locator('#txAmount').count() == 1)
    shot(page, 'v193_mobile_edit.png')
    page.click('[data-action="close-modal"]')
    page.wait_for_timeout(200)

    check('모바일 콘솔·페이지 오류 없음', not errs, errs[:5])
    ctx.close()


def main():
    httpd = None if LIVE else serve()
    try:
        with sync_playwright() as p:
            browser = launch(p)
            desktop(browser)
            mobile(browser)
            browser.close()
    finally:
        if httpd:
            httpd.shutdown()
    print('\n' + ('FAILED: ' + ', '.join(fails) if fails else 'ALL PASSED'))
    return 1 if fails else 0


if __name__ == '__main__':
    sys.exit(main())
