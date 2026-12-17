#!/usr/bin/env python3
"""소소 가계부 · 이체(transfer) + 통장·카드 계좌 관리 화면 테스트 (v1.6.7)

실제 앱 화면(Playwright)으로 확인합니다.
  - 내역 직접 입력 모달: 구분 `지출 | 수입 | ⇄ 이체` 3단 → 이체를 고르면 보내는 곳·받는 곳이 보이고
    카테고리·결제수단 칸이 숨는다, 안내 문구 표시
  - 이체 저장: 월 지출 합계·무지출 판정에서 빠지고, 보내는 곳(-)·받는 곳(+) 계좌 잔액에만 반영
  - 월별 목록: `⇄ 이체` 칩과 `보내는 곳 → 받는 곳`, 유형 필터 `⇄ 이체`
  - 예비비(계좌) 탭: 계좌 잔액·이체 내역 표시, 이체 수정·삭제 시 잔액 자동 일치
  - 계좌 추가 모달: 구분(통장/카드) 선택과 배지, 카드는 이번 달 사용액 표시
  - 계좌가 1개뿐이면 이체 모달에서 안내 + 그 자리에서 계좌 추가

클라우드는 끈 상태로 돌리므로 실제 Firestore 문서는 건드리지 않습니다.
실행: python3 tests/test_transfer.py
스크린샷: ../../downloads/soso-transfer-*.png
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
            ]},
            {'id': 'g2', 'name': '농협7020', 'items': [
                {'id': 'i2', 'name': '관리비', 'expected': 30000, 'actual': 30000,
                 'category': '주거·공과금', 'kind': 'fixed', 'day': 5, 'method': '농협7020'}
            ]}
        ],
        'txs': [
            {'id': 't1', 'date': '2026-12-03', 'type': 'expense', 'category': '식비',
             'memo': '하나로마트 장보기', 'amount': 54000, 'method': '국민카드', 'source': 'manual'}
        ],
        'assets': {'deposit': 1000000, 'savings': 200000, 'invest': 0, 'debt': 0}
    }


def month_2026_11():
    """전월 사용분 — 카드값은 이 달 사용액이 다음 달(12월)에 결제됩니다."""
    return {
        'ym': '2026-11', 'salary': 5000000,
        'fixedGroups': [
            {'id': 'g11', 'name': '국민카드', 'items': [
                {'id': 'i11', 'name': '통신비', 'expected': 50000, 'actual': 50000,
                 'category': '통신', 'kind': 'fixed', 'day': 15, 'method': '국민카드'}
            ]}
        ],
        'txs': [
            {'id': 't11', 'date': '2026-11-03', 'type': 'expense', 'category': '식비',
             'memo': '지난달 하나로마트', 'amount': 54000, 'method': '국민카드', 'source': 'manual'}
        ],
        'assets': {'deposit': 900000, 'savings': 100000, 'invest': 0, 'debt': 0}
    }


def seed_state(accounts=None):
    return {
        'version': 1,
        'theme': 'mint',
        'settings': settings(),
        'months': {'2026-11': month_2026_11(), '2026-12': month_2026_12()},
        'accounts': accounts if accounts is not None else [
            {'id': 'acc-living', 'name': '생활비 통장', 'opening': 1250000, 'entries': []},
            {'id': 'acc-card', 'name': '카드값 통장', 'opening': 420000, 'entries': []}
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
    """월별 가계부 상단 1박스 요약(.month-summary)에서 값만 읽습니다 (v1.8.2부터 5장 KPI → 1박스)."""
    col = page.locator('.month-summary .ms-col', has_text=label).first
    return col.locator('.ms-value').first.inner_text().replace('원', '').replace(',', '').strip()


def main():
    from playwright.sync_api import sync_playwright
    srv, port = serve()
    base = 'http://127.0.0.1:%d/index.html' % port

    with sync_playwright() as p:
        browser = p.chromium.launch(args=['--no-sandbox'])
        ctx, page, errors = new_page(browser, base, seed_state())
        page.on('dialog', lambda d: d.accept())

        # ---------------------------------------------------------- 월별 가계부: 이체 입력
        before_expense = kpi_value(page, '이번 달 총 지출')
        check('처음에는 이체 안내 줄 없음', '이번 달 이체' not in body_text(page))

        page.click('[data-action="add-tx"]')
        page.wait_for_timeout(250)
        segs = page.locator('#modalRoot .seg button')
        check('구분 세그먼트 3개', segs.count() == 3, segs.count())
        check('구분 이름 지출·수입·이체',
              [segs.nth(i).inner_text().strip() for i in range(3)] == ['지출', '수입', '⇄ 이체'],
              [segs.nth(i).inner_text().strip() for i in range(3)])
        check('처음엔 카테고리 보임', page.locator('#txCatField').is_visible())

        page.click('[data-action="tx-type"][data-value="transfer"]')
        page.wait_for_timeout(200)
        check('이체: 보내는 곳 보임', page.locator('#txFrom').is_visible())
        check('이체: 받는 곳 보임', page.locator('#txTo').is_visible())
        check('이체: 카테고리 숨김', not page.locator('#txCatField').is_visible())
        check('이체: 결제수단 숨김', not page.locator('#txMethodField').is_visible())
        check('이체: 안내 문구', '지출 합계에 포함되지 않고' in page.locator('#txTransferHint').inner_text(),
              page.locator('#txTransferHint').inner_text())
        check('이체: 계좌 선택지 2개',
              page.locator('#txFrom option').count() == 2, page.locator('#txFrom option').count())
        check('이체: 선택지에 [통장]·잔액 표시',
              '[통장] 생활비 통장' in page.locator('#txFrom option').first.inner_text() and
              '1,250,000' in page.locator('#txFrom option').first.inner_text(),
              page.locator('#txFrom option').first.inner_text())
        page.select_option('#txFrom', 'acc-living')
        page.select_option('#txTo', 'acc-card')
        page.fill('#txAmount', '350000')
        page.fill('#txMemo', '12월 카드값 이체')
        shot(page, 'soso-transfer-modal.png')

        page.click('#modalRoot [data-action="tx-save"]')
        page.wait_for_timeout(400)
        check('이체 저장 토스트', '이체를 저장했어요' in toast_text(page), toast_text(page))

        txs = month(page)['txs']
        transfer = [t for t in txs if t.get('type') == 'transfer']
        check('저장된 이체 1건', len(transfer) == 1, txs)
        check('저장된 from/to', [transfer[0].get('from'), transfer[0].get('to')] if transfer else None,
              ['acc-living', 'acc-card'])
        check('저장된 금액', transfer[0]['amount'] if transfer else None, 350000)

        body = body_text(page)
        check('목록에 보내는 곳 → 받는 곳', '생활비 통장 → 카드값 통장' in body, body[:400])
        check('목록에 ⇄ 이체 칩', '⇄ 이체' in body)
        check('이체 금액에 -/+ 없음', '350,000원' in body)
        # v1.8.3 — '⇄ 이번 달 이체' 배너는 월별 가계부에서 통장 탭으로 옮겼습니다.
        check('월별 가계부에는 이체 배너 없음', '이번 달 이체' not in body)
        open_tab(page, 'reserve')
        bank_body = body_text(page)
        check('통장 탭에 이체 배너 표시', '이번 달 이체 350,000원' in bank_body, bank_body[:400])
        open_tab(page, 'monthly')
        page.wait_for_timeout(250)
        check('지출 합계는 그대로', kpi_value(page, '이번 달 총 지출') == before_expense,
              [before_expense, kpi_value(page, '이번 달 총 지출')])
        check('이체 행 파란 금액 클래스', page.locator('.tr-row .num.transfer').count() == 1,
              page.locator('.tr-row .num.transfer').count())
        shot(page, 'soso-transfer-monthly.png', full=True)

        # 유형 필터
        page.select_option('[data-action="filter-type"]', 'transfer')
        page.wait_for_timeout(250)
        check('유형 필터 이체: 1건만', page.locator('#txBody tr').count() == 1, page.locator('#txBody tr').count())
        check('유형 필터 이체: 그 행이 이체', '생활비 통장 → 카드값 통장' in page.locator('#txBody').inner_text())
        page.select_option('[data-action="filter-type"]', 'expense')
        page.wait_for_timeout(250)
        check('유형 필터 지출: 이체 빠짐', '⇄ 이체' not in page.locator('#txBody').inner_text(),
              page.locator('#txBody').inner_text()[:200])
        page.select_option('[data-action="filter-type"]', 'all')
        page.wait_for_timeout(200)

        # ---------------------------------------------------------- 계좌 탭: 잔액 반영
        open_tab(page, 'reserve')
        body = body_text(page)
        check('계좌 탭 제목', '통장 / 카드 결제' in body)
        check('보내는 곳 잔액 -350,000', balance_of(page, '생활비 통장') == '900000', balance_of(page, '생활비 통장'))
        check('받는 곳 잔액 +350,000', balance_of(page, '카드값 통장') == '770000', balance_of(page, '카드값 통장'))
        check('통장 배지', acc_card(page, '생활비 통장').locator('.badge-kind.bank').count() == 1)
        check('계좌에 이체 내역 보임', acc_card(page, '생활비 통장').locator('.acc-transfer').count() == 1,
              acc_card(page, '생활비 통장').locator('.acc-entry').count())
        check('이체 내역 금액 -350,000', '-350,000' in acc_card(page, '생활비 통장').inner_text(),
              acc_card(page, '생활비 통장').inner_text()[:200])
        check('이체 합계 요약', '통장 합계' in body and '1,670,000' in body, body[:300])
        shot(page, 'soso-transfer-accounts.png', full=True)

        # ---------------------------------------------------------- 이체 수정 → 잔액 자동 반영
        open_tab(page, 'monthly')
        page.click('.tr-row [data-action="edit-tx"]')
        page.wait_for_timeout(250)
        check('수정 모달: 이체 선택 상태',
              page.locator('[data-action="tx-type"][data-value="transfer"]').get_attribute('aria-pressed') == 'true')
        check('수정 모달: 금액 미리 채움', page.input_value('#txAmount').replace(',', '') == '350000',
              page.input_value('#txAmount'))
        check('수정 모달: 보내는 곳 미리 선택', page.input_value('#txFrom') == 'acc-living', page.input_value('#txFrom'))
        page.fill('#txAmount', '300000')
        page.click('#modalRoot [data-action="tx-save"]')
        page.wait_for_timeout(400)
        check('이체 수정 토스트', '이체 내역을 수정했어요' in toast_text(page), toast_text(page))
        open_tab(page, 'reserve')
        check('수정 후 보내는 곳 잔액', balance_of(page, '생활비 통장') == '950000', balance_of(page, '생활비 통장'))
        check('수정 후 받는 곳 잔액', balance_of(page, '카드값 통장') == '720000', balance_of(page, '카드값 통장'))

        # ---------------------------------------------------------- 이체 삭제 → 잔액 원복
        acc_card(page, '생활비 통장').locator('[data-action="del-transfer-tx"]').first.click()
        page.wait_for_timeout(400)
        check('이체 삭제 토스트', '이체 내역을 삭제했습니다' in toast_text(page), toast_text(page))
        check('삭제 후 보내는 곳 잔액 원복', balance_of(page, '생활비 통장') == '1250000', balance_of(page, '생활비 통장'))
        check('삭제 후 받는 곳 잔액 원복', balance_of(page, '카드값 통장') == '420000', balance_of(page, '카드값 통장'))
        check('이체 내역 사라짐', acc_card(page, '생활비 통장').locator('.acc-transfer').count() == 0)
        check('저장된 이체 0건', len([t for t in month(page)['txs'] if t.get('type') == 'transfer']) == 0)
        open_tab(page, 'monthly')
        check('월별 내역에도 이체 없음',
              page.locator('#txBody .tr-row').count() == 0 and '생활비 통장 → 카드값 통장' not in page.locator('#txBody').inner_text(),
              page.locator('#txBody').inner_text()[:160])

        # ---------------------------------------------------------- 카드 계좌 추가
        open_tab(page, 'reserve')
        page.click('[data-action="add-account"]')
        page.wait_for_timeout(250)
        check('계좌 모달: 구분 선택', page.locator('#modalRoot [data-action="acc-kind"]').count() == 2)
        check('계좌 모달: 카드 안내 처음엔 숨김', not page.locator('#accKindHint').is_visible())
        page.click('#modalRoot [data-action="acc-kind"][data-value="card"]')
        page.wait_for_timeout(150)
        check('계좌 모달: 카드 고르면 안내 보임', page.locator('#accKindHint').is_visible())
        page.fill('#accName', '국민카드')
        page.click('#modalRoot [data-action="account-save"]')
        page.wait_for_timeout(400)
        check('카드 추가 토스트', '카드를 추가했습니다' in toast_text(page), toast_text(page))
        card_acc = [a for a in accounts(page) if a['name'] == '국민카드']
        check('저장된 계좌 구분 card', card_acc and card_acc[0].get('kind') == 'card', card_acc)
        check('카드 배지 표시', acc_card(page, '국민카드').locator('.badge-kind.card').count() == 1)
        card_text = acc_card(page, '국민카드').inner_text()
        check('카드: 전월(11월) 사용액 안내', '11월 사용액 (11.01 ~ 11.30)' in card_text, card_text[:300])
        check('카드: 결제 예정 -104,000원', '-104,000' in card_text, card_text[:300])
        check('카드: 기록이 없으면 잔액 줄은 숨김', '현재 잔액' not in card_text, card_text[:300])
        check('카드 결제 예정 요약', '12월 카드 결제 예정 합계 (11월 사용분)' in body_text(page))
        shot(page, 'soso-transfer-card-account.png', full=True)

        # 카드 계좌로 이체하면 결제 예정이 줄어듦
        open_tab(page, 'monthly')
        page.click('[data-action="add-tx"]')
        page.wait_for_timeout(250)
        page.click('[data-action="tx-type"][data-value="transfer"]')
        page.wait_for_timeout(150)
        card_id = card_acc[0]['id'] if card_acc else ''
        page.select_option('#txFrom', 'acc-living')
        page.select_option('#txTo', card_id)
        page.fill('#txAmount', '104000')
        page.fill('#txMemo', '카드값 결제')
        page.click('#modalRoot [data-action="tx-save"]')
        page.wait_for_timeout(400)
        open_tab(page, 'reserve')
        card_after = acc_card(page, '국민카드').inner_text()
        check('카드 결제 후 잔액 0', '현재 잔액 0원' in card_after, card_after[:300])
        check('이체해도 결제 예정 금액은 그대로', '-104,000' in card_after, card_after[:300])
        check('통장에서 카드값만큼 빠짐', balance_of(page, '생활비 통장') == '1146000', balance_of(page, '생활비 통장'))

        # ---------------------------------------------------------- 안내·오류
        check('콘솔·페이지 오류 없음(PC)', not errors, errors)
        ctx.close()

        # ---------------------------------------------------------- 계좌 1개: 안내 + 그 자리 추가 (모바일)
        ctx2, page2, errors2 = new_page(browser, base, seed_state(
            accounts=[{'id': 'only', 'name': '하나 통장', 'opening': 100000, 'entries': []}]
        ), width=390, height=844, mobile=True)
        page2.click('[data-action="add-tx"]', force=True)
        page2.wait_for_timeout(250)
        page2.click('[data-action="tx-type"][data-value="transfer"]')
        page2.wait_for_timeout(200)
        check('계좌 1개: 안내 문구', '계좌가 2개 이상 필요해요' in page2.locator('#txTransferHint').inner_text()
              or '계좌가 2개 이상 필요해요' in page2.locator('#txTransferBlock').inner_text(),
              page2.locator('#txTransferBlock').inner_text()[:200])
        check('계좌 1개: 빠른 추가 칸', page2.locator('#txQuickAccName').is_visible())
        shot(page2, 'soso-transfer-few-accounts-mobile.png')
        page2.fill('#txQuickAccName', '카드값 통장')
        page2.select_option('#txQuickAccKind', 'bank')
        page2.click('[data-action="tx-quick-account"]')
        page2.wait_for_timeout(350)
        check('빠른 추가 토스트', '계좌를 추가했습니다' in toast_text(page2), toast_text(page2))
        check('빠른 추가 후 계좌 2개', len(accounts(page2)) == 2, len(accounts(page2)))
        check('빠른 추가 후 받는 곳 선택지 2개', page2.locator('#txTo option').count() == 2,
              page2.locator('#txTo option').count())
        check('빠른 추가 후에도 이체 모달 유지', page2.locator('#txFrom').count() == 1)
        page2.fill('#txAmount', '50000')
        page2.fill('#txMemo', '모바일 이체')
        page2.click('#modalRoot [data-action="tx-save"]')
        page2.wait_for_timeout(400)
        check('모바일: 이체 저장', '이체를 저장했어요' in toast_text(page2), toast_text(page2))
        check('모바일: 거래 1건 저장', len([t for t in month(page2)['txs'] if t.get('type') == 'transfer']) == 1)
        shot(page2, 'soso-transfer-mobile-saved.png', full=True)
        check('콘솔·페이지 오류 없음(모바일)', not errors2, errors2)
        ctx2.close()
        browser.close()

    srv.shutdown()
    passed = sum(1 for ok, _, _ in R if ok)
    print('-' * 60)
    print('%d passed, %d failed, %d total' % (passed, len(R) - passed, len(R)))
    print('스크린샷:')
    for name in sorted(os.listdir(DOWNLOADS)):
        if name.startswith('soso-transfer-'):
            print('  ' + os.path.join(DOWNLOADS, name))
    return 0 if passed == len(R) else 1


if __name__ == '__main__':
    sys.exit(main())
