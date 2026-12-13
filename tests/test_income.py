#!/usr/bin/env python3
"""소소 가계부 · 수입 입금 통장 + 통장 잔액 자동 + 반영 화면 테스트 (v1.6.9)

실제 앱 화면(Playwright)으로 확인합니다.
  - 내역 입력 모달: 구분 `수입`을 고르면 결제수단·할부 칸이 숨고 **입금 통장** 드롭다운이 보인다
    (통장만 목록에 오르고 카드 계좌는 빠짐, `선택 안 함` + `[통장] 이름 (현재 잔액 …원)`)
  - 저장하면 그 통장 잔액에 +금액이 바로 반영되고, 토스트로 어느 통장에 반영했는지 알려 준다
  - 월별 목록: 수입 행에 `입금: 생활비 통장` 표시, 수입 합계에만 들어가고 지출 합계는 그대로
  - 예비비(통장·카드 계좌) 탭: 카드 요약에 `수입 +…원 · 이체 …원 자동 반영`,
    최근 입출금에 `수입` 배지 → 수정·삭제하면 월별 내역과 함께 잔액이 원복
  - 통장을 고르지 않은 수입은 어느 잔액에도 들어가지 않음
  - 통장이 하나도 없으면 안내 + 모달 안에서 통장 바로 추가

클라우드는 끈 상태로 돌리므로 실제 Firestore 문서는 건드리지 않습니다.
실행: python3 tests/test_income.py
스크린샷: ../../downloads/soso-income-*.png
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


def settings():
    return {
        'geminiKey': '', 'aiProvider': 'gemini', 'geminiModel': 'gemini-3.5-flash-lite',
        'ollamaUrl': 'http://localhost:11434', 'ollamaModel': 'qwen2.5vl:7b',
        'defaultMethod': '국민카드', 'defaultSalary': 0,
        'cloud': {'enabled': False, 'config': None, 'ledgerId': 'soso-home',
                  'docId': '', 'pinHash': '', 'includeKeys': False}
    }


def month_2026_12():
    return {
        'ym': '2026-12', 'salary': 5000000,
        'fixedGroups': [
            {'id': 'g1', 'name': '국민카드', 'items': [
                {'id': 'i1', 'name': '통신비', 'expected': 50000, 'actual': 50000,
                 'category': '통신', 'kind': 'fixed', 'day': 15, 'method': '국민카드'}
            ]}
        ],
        'txs': [
            {'id': 't1', 'date': '2026-12-03', 'type': 'expense', 'category': '식비',
             'memo': '하나로마트 장보기', 'amount': 54000, 'method': '국민카드', 'source': 'manual'}
        ],
        'assets': {'deposit': 1000000, 'savings': 200000, 'invest': 0, 'debt': 0}
    }


BANK_ACCOUNTS = [
    {'id': 'acc-living', 'name': '생활비 통장', 'kind': 'bank', 'opening': 1250000, 'entries': []},
    {'id': 'acc-salary', 'name': '급여 통장', 'kind': 'bank', 'opening': 0, 'entries': []},
    {'id': 'acc-card', 'name': '국민카드', 'kind': 'card', 'opening': 0, 'entries': []}
]


def seed_state(accounts=None):
    return {
        'version': 1,
        'theme': 'mint',
        'settings': settings(),
        'months': {'2026-12': month_2026_12()},
        'accounts': accounts if accounts is not None else [dict(a) for a in BANK_ACCOUNTS]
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
    page.wait_for_timeout(450)
    return ctx, page, errors


def body_text(page):
    return page.evaluate("document.body.innerText")


def toast_text(page):
    return page.evaluate("document.querySelector('#toast').textContent || ''")


def stored(page):
    return page.evaluate("JSON.parse(localStorage.getItem('%s') || 'null')" % DATA_KEY)


def accounts(page):
    st = stored(page) or {}
    return st.get('accounts') or []


def month(page, ym='2026-12'):
    st = stored(page) or {}
    return (st.get('months') or {}).get(ym) or {}


def incomes(page, ym='2026-12'):
    return [t for t in (month(page, ym).get('txs') or []) if t.get('type') == 'income']


def shot(page, name, full=False):
    path = os.path.join(DOWNLOADS, name)
    page.screenshot(path=path, full_page=full)
    return path


def open_tab(page, tab):
    page.click('.tab[data-tab="%s"]' % tab)
    page.wait_for_timeout(250)


def acc_card(page, name):
    return page.locator('.acc-card', has_text=name).first


def balance_of(page, name):
    """계좌 카드에 크게 보이는 잔액 글자"""
    txt = acc_card(page, name).locator('.acc-balance').first.inner_text()
    return txt.replace('원', '').replace(',', '').strip()


def kpi_value(page, label):
    box = page.locator('.kpi', has_text=label).first
    return box.locator('.kpi-value').first.inner_text().replace('원', '').replace(',', '').strip()


def sum_value(page, label):
    """예비비 요약(통장 합계·카드 결제 예정 합계)의 큰 글자"""
    box = page.locator('.bill-sum-item', has_text=label).first
    return box.locator('.bill-sum-value').first.inner_text().replace('원', '').replace(',', '').strip()


def income_row(page, memo):
    return page.locator('#txBody tr', has_text=memo).first


def main():
    from playwright.sync_api import sync_playwright
    srv, port = serve()
    base = 'http://127.0.0.1:%d/index.html' % port

    with sync_playwright() as p:
        browser = p.chromium.launch(args=['--no-sandbox'])
        ctx, page, errors = new_page(browser, base, seed_state())
        page.on('dialog', lambda d: d.accept())

        # ---------------------------------------------------------- 수입 모달: 입금 통장 칸
        income_before = kpi_value(page, '이번 달 수입')
        expense_before = kpi_value(page, '이번 달 총 지출')

        page.click('[data-action="add-tx"]')
        page.wait_for_timeout(250)
        check('처음엔 결제수단 보임', page.locator('#txMethodField').is_visible())
        check('처음엔 입금 통장 숨김', not page.locator('#txIncomeField').is_visible())

        page.click('[data-action="tx-type"][data-value="income"]')
        page.wait_for_timeout(250)
        check('수입: 입금 통장 칸 보임', page.locator('#txIncomeField').is_visible())
        check('수입: 결제수단 숨김', not page.locator('#txMethodField').is_visible())
        check('수입: 할부 숨김', not page.locator('#txInstField').is_visible())
        check('수입: 이체 칸 숨김', not page.locator('#txTransferBlock').is_visible())
        check('수입: 카테고리 보임', page.locator('#txCatField').is_visible())
        check('수입: 안내 문구', '저장하면 고른 통장 잔액에 + 금액이 자동 반영돼요.' in page.locator('#txIncomeHint').inner_text(),
              page.locator('#txIncomeHint').inner_text())

        opts = page.locator('#txToAccount option')
        labels = [opts.nth(i).inner_text() for i in range(opts.count())]
        check('입금 통장: 선택 안 함 + 통장 2개(카드 제외)', opts.count() == 3, labels)
        check('입금 통장: 첫 줄 선택 안 함', labels[0].strip() == '선택 안 함', labels[0])
        check('입금 통장: [통장] 이름 · 현재 잔액 표시',
              '[통장] 생활비 통장' in labels[1] and '현재 잔액 1,250,000원' in labels[1], labels[1])
        check('입금 통장: 카드 계좌는 목록에 없음', all('국민카드' not in x for x in labels), labels)
        check('입금 통장: 기본값은 선택 안 함', page.input_value('#txToAccount') == '', page.input_value('#txToAccount'))

        page.select_option('#txToAccount', 'acc-living')
        page.fill('#txAmount', '2500000')
        page.fill('#txMemo', '12월 월급')
        check('수입: 카테고리 기본 급여', page.input_value('#txCat') == '급여', page.input_value('#txCat'))
        shot(page, 'soso-income-modal.png')

        page.click('#modalRoot [data-action="tx-save"]')
        page.wait_for_timeout(450)
        check('수입 저장 토스트에 통장 이름', '수입을 저장했어요' in toast_text(page) and '생활비 통장' in toast_text(page),
              toast_text(page))

        saved = incomes(page)
        check('저장된 수입 1건', len(saved) == 1, month(page)['txs'])
        check('저장된 입금 통장(to)', saved[0].get('to') == 'acc-living' if saved else False, saved)
        check('수입 금액·카테고리', [saved[0]['amount'], saved[0]['category']] == [2500000, '급여'] if saved else False, saved)
        check('수입에는 결제수단 안 남김', saved[0].get('method') == '' if saved else False, saved)

        row = income_row(page, '12월 월급')
        check('월별 목록: 입금 통장 표시', '입금: 생활비 통장' in row.inner_text(), row.inner_text())
        check('월별 목록: 수입 금액 + 표시', '+2,500,000원' in row.inner_text(), row.inner_text())
        check('이번 달 수입 KPI에 수입 내역 반영', kpi_value(page, '이번 달 수입') == '2500000',
              [income_before, kpi_value(page, '이번 달 수입')])
        check('지출 합계는 그대로', kpi_value(page, '이번 달 총 지출') == expense_before,
              [expense_before, kpi_value(page, '이번 달 총 지출')])
        shot(page, 'soso-income-monthly.png', full=True)

        # ---------------------------------------------------------- 계좌 탭: 잔액 + 자동 반영
        open_tab(page, 'reserve')
        body = body_text(page)
        check('계좌 탭 제목', '통장 (' in body and '월 기준)' in body, body[:120])
        check('생활비 통장 잔액 +2,500,000', balance_of(page, '생활비 통장') == '3750000', balance_of(page, '생활비 통장'))
        living = acc_card(page, '생활비 통장')
        check('카드 요약: 수입·이체 자동 반영', '수입 +2,500,000원 · 이체 0원 자동 반영' in living.inner_text(),
              living.inner_text()[:200])
        check('최근 입출금에 수입 배지', living.locator('.badge-income').count() == 1, living.locator('.acc-entry').count())
        check('최근 입출금에 수입 금액', '+2,500,000' in living.inner_text(), living.inner_text()[:260])
        check('수입 입금 행 강조 클래스', living.locator('.acc-entry.acc-income').count() == 1)
        check('통장 잔액 합계에 반영', sum_value(page, '통장 합계') == '3750000', sum_value(page, '통장 합계'))
        check('안내 줄에 수입 설명', '이체·수입·결제 지출·카드 선결제가 자동으로 반영' in body, body[:200])
        shot(page, 'soso-income-accounts.png', full=True)

        # ---------------------------------------------------------- 수입 수정 → 잔액 이동
        open_tab(page, 'monthly')
        income_row(page, '12월 월급').locator('[data-action="edit-tx"]').click()
        page.wait_for_timeout(250)
        check('수정 모달: 수입 선택 상태',
              page.locator('[data-action="tx-type"][data-value="income"]').get_attribute('aria-pressed') == 'true')
        check('수정 모달: 입금 통장 미리 선택', page.input_value('#txToAccount') == 'acc-living', page.input_value('#txToAccount'))
        check('수정 모달: 결제수단 숨김', not page.locator('#txMethodField').is_visible())
        check('수정 모달: 금액 미리 채움', page.input_value('#txAmount').replace(',', '') == '2500000',
              page.input_value('#txAmount'))
        page.fill('#txAmount', '3000000')
        page.select_option('#txToAccount', 'acc-salary')
        page.click('#modalRoot [data-action="tx-save"]')
        page.wait_for_timeout(450)
        check('수입 수정 토스트', '수정했어요' in toast_text(page) and '급여 통장' in toast_text(page), toast_text(page))
        check('수정 후 입금 통장 변경', (incomes(page)[0].get('to') if incomes(page) else None) == 'acc-salary', incomes(page))
        open_things = body_text(page)
        check('월별 목록: 바뀐 통장 표시', '입금: 급여 통장' in open_things)
        open_tab(page, 'reserve')
        check('옮기기 전 통장 잔액 원복', balance_of(page, '생활비 통장') == '1250000', balance_of(page, '생활비 통장'))
        check('옮긴 통장에 +3,000,000', balance_of(page, '급여 통장') == '3000000', balance_of(page, '급여 통장'))

        # ---------------------------------------------------------- 통장 미지정 수입
        open_tab(page, 'monthly')
        page.click('[data-action="add-tx"]')
        page.wait_for_timeout(250)
        page.click('[data-action="tx-type"][data-value="income"]')
        page.wait_for_timeout(200)
        check('통장 미지정: 선택 안 함 그대로', page.input_value('#txToAccount') == '')
        page.select_option('#txCat', '부수입')
        page.fill('#txAmount', '500000')
        page.fill('#txMemo', '중고 판매')
        page.click('#modalRoot [data-action="tx-save"]')
        page.wait_for_timeout(450)
        check('통장 미지정 저장 토스트', '내역을 저장했습니다' in toast_text(page), toast_text(page))
        loose = [t for t in incomes(page) if t.get('memo') == '중고 판매']
        check('통장 미지정 수입은 to 없음', loose and 'to' not in loose[0], loose)
        loose_row = income_row(page, '중고 판매')
        check('월별 목록: 통장 없으면 입금 표시 없음', '입금:' not in loose_row.inner_text(), loose_row.inner_text())
        check('수입 합계에는 들어감', kpi_value(page, '이번 달 수입') == '3500000', kpi_value(page, '이번 달 수입'))
        open_tab(page, 'reserve')
        check('통장 미지정: 급여 통장 잔액 그대로', balance_of(page, '급여 통장') == '3000000', balance_of(page, '급여 통장'))

        # ---------------------------------------------------------- 계좌 카드에서 수입 삭제 → 잔액 원복
        acc_card(page, '급여 통장').locator('[data-action="del-tx"]').first.click()
        page.wait_for_timeout(450)
        check('수입 삭제 토스트', '내역을 삭제했습니다' in toast_text(page), toast_text(page))
        check('삭제 후 급여 통장 잔액 원복', balance_of(page, '급여 통장') == '0', balance_of(page, '급여 통장'))
        check('삭제 후 수입 배지 사라짐', acc_card(page, '급여 통장').locator('.badge-income').count() == 0)
        check('저장된 수입 1건만 남음', len(incomes(page)) == 1, incomes(page))
        open_tab(page, 'monthly')
        check('월별 목록에서도 사라짐', '12월 월급' not in page.locator('#txBody').inner_text(),
              page.locator('#txBody').inner_text()[:200])
        check('수입 합계 원복', kpi_value(page, '이번 달 수입') == '500000', kpi_value(page, '이번 달 수입'))
        check('콘솔·페이지 오류 없음(PC)', not errors, errors)
        ctx.close()

        # ---------------------------------------------------------- 통장이 없을 때: 안내 + 바로 추가 (모바일)
        only_card = [{'id': 'c1', 'name': '국민카드', 'kind': 'card', 'opening': 0, 'entries': []}]
        ctx2, page2, errors2 = new_page(browser, base, seed_state(accounts=only_card), width=390, height=844, mobile=True)
        page2.click('[data-action="add-tx"]', force=True)
        page2.wait_for_timeout(250)
        page2.click('[data-action="tx-type"][data-value="income"]')
        page2.wait_for_timeout(200)
        check('통장 없음: 안내 문구', '통장이 하나도 없어요' in page2.locator('#txIncomeField').inner_text(),
              page2.locator('#txIncomeField').inner_text()[:200])
        check('통장 없음: 바로 추가 칸', page2.locator('#txQuickBankName').is_visible())
        check('통장 없음: 안내 문구는 그대로', '자동 반영돼요' in page2.locator('#txIncomeHint').inner_text())
        shot(page2, 'soso-income-no-bank-mobile.png')
        page2.fill('#txQuickBankName', '생활비 통장')
        page2.click('[data-action="tx-quick-bank"]')
        page2.wait_for_timeout(450)
        check('빠른 통장 추가 토스트', '통장을 추가했습니다' in toast_text(page2), toast_text(page2))
        check('빠른 추가 후 통장 1개', len([a for a in accounts(page2) if a.get('kind') != 'card']) == 1, accounts(page2))
        check('빠른 추가 후 입금 통장 선택됨', page2.input_value('#txToAccount') != '', page2.input_value('#txToAccount'))
        check('빠른 추가 후에도 수입 모달 유지', page2.locator('#txIncomeField').is_visible())
        page2.fill('#txAmount', '300000')
        page2.fill('#txMemo', '모바일 급여')
        page2.click('#modalRoot [data-action="tx-save"]')
        page2.wait_for_timeout(450)
        check('모바일: 수입 저장', '수입을 저장했어요' in toast_text(page2), toast_text(page2))
        check('모바일: 수입 1건 저장', len(incomes(page2)) == 1, incomes(page2))
        open_tab(page2, 'reserve')
        check('모바일: 새 통장 잔액 반영', balance_of(page2, '생활비 통장') == '300000', balance_of(page2, '생활비 통장'))
        shot(page2, 'soso-income-mobile-saved.png', full=True)
        check('콘솔·페이지 오류 없음(모바일)', not errors2, errors2)
        ctx2.close()
        browser.close()

    srv.shutdown()
    passed = sum(1 for ok, _, _ in R if ok)
    print('-' * 60)
    print('%d passed, %d failed, %d total' % (passed, len(R) - passed, len(R)))
    print('스크린샷:')
    for name in sorted(os.listdir(DOWNLOADS)):
        if name.startswith('soso-income-'):
            print('  ' + os.path.join(DOWNLOADS, name))
    return 0 if passed == len(R) else 1


if __name__ == '__main__':
    sys.exit(main())
