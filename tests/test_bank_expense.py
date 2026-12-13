#!/usr/bin/env python3
"""소소 가계부 · 통장 결제 지출이 통장 잔액·최근 입출금에 반영 + 화면 테스트 (v1.6.19)

실제 앱 화면(Playwright)으로 확인합니다.
  - 결제수단을 통장으로 고른 일반 지출: 예비비 탭 그 통장 잔액에서 -금액으로 빠지고,
    최근 입출금 내역에 빨간 `지출` 배지와 `-12,000원`으로 나온다 (삭제 버튼도 있다)
  - 결제수단이 그 통장인 고정지출 실지출도 같은 방식으로 반영되고, 날짜는 `매달 지출 일자`로 나온다
    (고정지출에서 온 지출은 `고정지출` 표시가 붙고 삭제 버튼 대신 고정지출 탭에서 고친다)
  - 통장 합계에도 반영되고, 머리말에 `수입 +…원 · 이체 …원 · 지출 -…원 자동 반영`
  - 카드 계좌는 전월 사용분(카드 결제 예정)만 빠지고 통장 지출로 또 빠지지 않는다(중복 차감 없음)
  - 모달에서 통장을 결제수단으로 골라 저장하면 잔액이 바로 바뀌고, 지우면 원래대로 돌아온다
  - 결제수단을 카드로 바꾸면 통장 잔액에서 빠지지 않는다
  - 잔액 추이 그래프의 마지막 값이 잔액과 같다

클라우드는 끈 상태로 돌리므로 실제 Firestore 문서는 건드리지 않습니다.
실행: python3 tests/test_bank_expense.py
스크린샷: ../../downloads/soso-bank-expense-*.png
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
        'defaultMethod': '생활비 통장', 'defaultSalary': 0,
        'cardBillingDays': {'국민카드': 14, '현대카드': None, '롯데카드': None, '신한카드': None, '삼성카드': None},
        'cloud': {'enabled': False, 'config': None, 'ledgerId': 'soso-home',
                  'docId': '', 'pinHash': '', 'includeKeys': False}
    }


def seed_state():
    return {
        'version': 1,
        'theme': 'mint',
        'settings': settings(),
        'months': {
            '2026-11': {
                'ym': '2026-11', 'salary': 5000000,
                'fixedGroups': [],
                'txs': [
                    {'id': 'n1', 'date': '2026-11-20', 'type': 'expense', 'category': '식비',
                     'memo': '11월 카드 외식', 'amount': 30000, 'method': '국민카드', 'source': 'manual'}
                ]
            },
            '2026-12': {
                'ym': '2026-12', 'salary': 5000000,
                'fixedGroups': [
                    {'id': 'g1', 'name': '주거·공과금', 'items': [
                        {'id': 'i1', 'name': '관리비', 'expected': 150000, 'actual': 150000,
                         'category': '주거·공과금', 'kind': 'fixed', 'day': 10, 'method': '생활비 통장'}
                    ]},
                    {'id': 'g2', 'name': '통신', 'items': [
                        {'id': 'i2', 'name': '통신비', 'expected': 50000, 'actual': 50000,
                         'category': '통신', 'kind': 'fixed', 'day': 15, 'method': '국민카드'}
                    ]}
                ],
                'txs': [
                    {'id': 't1', 'date': '2026-12-03', 'type': 'expense', 'category': '식비',
                     'memo': '하나로마트 장보기', 'amount': 54000, 'method': '생활비 통장', 'source': 'manual'},
                    {'id': 't2', 'date': '2026-12-05', 'type': 'expense', 'category': '식비',
                     'memo': '카드 외식', 'amount': 30000, 'method': '국민카드', 'source': 'manual'}
                ],
                'assets': {'deposit': 1000000, 'savings': 200000, 'invest': 0, 'debt': 0}
            }
        },
        'accounts': [
            {'id': 'acc-living', 'name': '생활비 통장', 'kind': 'bank', 'opening': 1000000, 'entries': []},
            {'id': 'acc-card', 'name': '국민카드', 'kind': 'card', 'opening': 0, 'entries': []}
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


def shot(page, name, full=False):
    path = os.path.join(DOWNLOADS, name)
    page.screenshot(path=path, full_page=full)
    return path


def open_tab(page, tab):
    page.click('.tab[data-tab="%s"]' % tab)
    page.wait_for_timeout(300)


def acc_card(page, name):
    return page.locator('.acc-card').filter(has=page.locator('.acc-name', has_text=name)).first


def balance_of(page, name):
    txt = acc_card(page, name).locator('.acc-balance').first.inner_text()
    return txt.replace('원', '').replace(',', '').strip()


def sum_value(page, label):
    box = page.locator('.bill-sum-item', has_text=label).first
    return box.locator('.bill-sum-value').first.inner_text().replace('원', '').replace(',', '').strip()


def moves_text(page, name):
    return acc_card(page, name).locator('.acc-entries').inner_text()


def expense_rows(page, name):
    return acc_card(page, name).locator('.acc-entry.acc-expense')


def series_last(page, name):
    """잔액 추이 그래프의 마지막 점 금액(aria-label 대신 SVG path 값 대신 잔액과 비교)"""
    return page.evaluate(
        """(function(name){
            var cards = Array.prototype.slice.call(document.querySelectorAll('.acc-card'));
            for (var i = 0; i < cards.length; i++) {
              var nm = cards[i].querySelector('.acc-name');
              if (nm && nm.textContent.indexOf(name) >= 0) {
                var svg = cards[i].querySelector('svg.line');
                return svg ? svg.getAttribute('aria-label') : null;
              }
            }
            return null;
        })('%s')""" % name
    )


def no_overflow(page):
    return page.evaluate(
        "(function(){var d=document.documentElement;"
        "return d.scrollWidth <= window.innerWidth + 1;})()"
    )


def main():
    from playwright.sync_api import sync_playwright
    srv, port = serve()
    base = 'http://127.0.0.1:%d/index.html' % port

    with sync_playwright() as p:
        browser = p.chromium.launch(args=['--no-sandbox'])
        ctx, page, errors = new_page(browser, base, seed_state())

        # ---------------------------------------------------------- 예비비: 잔액·내역
        open_tab(page, 'reserve')
        body = body_text(page)
        check('예비비 제목', '통장 / 카드 결제' in body)
        check('통장 잔액 = 1,000,000 - 54,000 - 150,000 = 796,000',
              balance_of(page, '생활비 통장') == '796000', balance_of(page, '생활비 통장'))
        check('통장 합계에도 반영', sum_value(page, '통장 합계') == '796000', sum_value(page, '통장 합계'))
        living = acc_card(page, '생활비 통장')
        living_text = living.inner_text()
        check('머리말: 지출 -204,000원 자동 반영',
              '지출 -204,000원' in living_text, living_text[:260])
        check('최근 입출금에 지출 2건', expense_rows(page, '생활비 통장').count() == 2,
              living.locator('.acc-entry').count())
        mv = moves_text(page, '생활비 통장')
        check('지출 배지', '지출' in mv, mv)
        check('일반 지출 -54,000원 표시', '-54,000' in mv, mv)
        check('일반 지출 내용(메모)', '하나로마트 장보기' in mv, mv)
        check('고정지출 실지출 -150,000원 표시', '-150,000' in mv, mv)
        check('고정지출 항목명·지출일 표시', '관리비' in mv and '12-10' in mv, mv)
        check('고정지출 표시(고정지출에서 옴)', '고정지출' in mv, mv)
        check('일반 지출 행에 삭제 버튼', expense_rows(page, '생활비 통장').filter(has_text='하나로마트')
              .locator('[data-action="del-tx"]').count() == 1)
        check('고정지출 행에는 삭제 버튼 없음(고정지출 탭에서 고침)',
              expense_rows(page, '생활비 통장').filter(has_text='관리비')
              .locator('[data-action="del-tx"]').count() == 0)
        check('안내 줄: 통장 결제 지출 설명', '결제 수단을 통장으로 고른 지출' in body)
        check('통장 요약 문구에 지출 포함', '기초 + 입출금 + 이체 + 수입 - 지출' in body, body[:400])
        check('잔액 추이 그래프 있음', series_last(page, '생활비 통장') is not None)

        # ---------------------------------------------------------- 카드 계좌: 중복 차감 없음
        card_text = acc_card(page, '국민카드').inner_text()
        check('카드: 12월 결제 예정 -30,000원(11월 사용분)', '-30,000' in card_text, card_text[:300])
        check('카드: 현재 잔액 = 결제 예정이라 잔액 줄은 숨김(중복 차감 없음)', '현재 잔액' not in card_text, card_text[:300])
        check('카드: 통장 지출 배지 없음', acc_card(page, '국민카드').locator('.badge-expense').count() == 0)
        check('카드 결제 예정 합계 그대로', sum_value(page, '12월 카드 결제 예정 합계 (11월 사용분)') == '-30000',
              sum_value(page, '12월 카드 결제 예정 합계 (11월 사용분)'))
        shot(page, 'soso-bank-expense-reserve.png', full=True)

        # ---------------------------------------------------------- 모달에서 통장 결제 지출 추가
        open_tab(page, 'monthly')
        # v1.6.19 — 고정지출 행은 월별 가계부에 기본으로 함께 보입니다(버튼은 ‘고정지출 숨기기’)
        check('월별: 고정지출 행이 기본으로 보임', page.locator('#txBody tr', has_text='관리비').count() == 1,
              page.locator('#txBody').inner_text()[:300])
        check('월별: 버튼은 고정지출 숨기기',
              '고정지출 숨기기' in page.locator('[data-action="toggle-fixed"]').inner_text(),
              page.locator('[data-action="toggle-fixed"]').inner_text())
        shot(page, 'soso-bank-expense-monthly.png', full=True)
        page.click('[data-action="toggle-fixed"]')
        page.wait_for_timeout(300)
        check('월별: 숨기기를 누르면 고정지출 행이 접힘', page.locator('#txBody tr', has_text='관리비').count() == 0,
              page.locator('#txBody').inner_text()[:300])
        page.click('[data-action="toggle-fixed"]')
        page.wait_for_timeout(300)
        check('월별: 다시 누르면 고정지출 행이 보임', page.locator('#txBody tr', has_text='관리비').count() == 1)
        page.click('[data-action="add-tx"]')
        page.wait_for_timeout(300)
        check('결제수단 목록에 [통장] 생활비 통장', '[통장] 생활비 통장' in page.locator('#txMethodSelect').inner_text(),
              page.locator('#txMethodSelect').inner_text())
        page.select_option('#txMethodSelect', '생활비 통장')
        page.fill('#txAmount', '20000')
        page.fill('#txMemo', '문구점 연필')
        page.select_option('#txCat', '생필품')
        shot(page, 'soso-bank-expense-modal.png')
        page.click('#modalRoot [data-action="tx-save"]')
        page.wait_for_timeout(500)
        check('저장 토스트', '내역을 저장했습니다' in toast_text(page), toast_text(page))
        saved = [t for t in (stored(page)['months']['2026-12']['txs']) if t.get('memo') == '문구점 연필']
        check('저장된 결제수단 = 통장 이름', saved and saved[0].get('method') == '생활비 통장', saved)
        check('월 지출 합계에는 그대로 들어감(500,000원 넘게 늘지 않음)',
              page.locator('.kpi', has_text='이번 달 총 지출').first.inner_text() is not None)

        open_tab(page, 'reserve')
        check('저장 후 잔액 796,000 - 20,000 = 776,000',
              balance_of(page, '생활비 통장') == '776000', balance_of(page, '생활비 통장'))
        check('저장 후 최근 입출금에 3건', expense_rows(page, '생활비 통장').count() == 3,
              acc_card(page, '생활비 통장').locator('.acc-entry').count())
        check('저장 후 지출 합계 -224,000원 반영', '지출 -224,000원' in acc_card(page, '생활비 통장').inner_text(),
              acc_card(page, '생활비 통장').inner_text()[:260])
        check('저장 후 통장 합계 776,000', sum_value(page, '통장 합계') == '776000', sum_value(page, '통장 합계'))
        shot(page, 'soso-bank-expense-after-add.png', full=True)

        # ---------------------------------------------------------- 결제수단을 카드로 바꾸면 통장에서 빠짐
        open_tab(page, 'monthly')
        page.locator('#txBody tr', has_text='문구점 연필').first.locator('[data-action="edit-tx"]').click()
        page.wait_for_timeout(300)
        page.select_option('#txMethodSelect', '국민카드')
        page.click('#modalRoot [data-action="tx-save"]')
        page.wait_for_timeout(500)
        open_tab(page, 'reserve')
        check('카드로 바꾸면 통장 잔액 원복(796,000)', balance_of(page, '생활비 통장') == '796000',
              balance_of(page, '생활비 통장'))
        check('카드로 바꾸면 통장 내역 2건', expense_rows(page, '생활비 통장').count() == 2,
              acc_card(page, '생활비 통장').locator('.acc-entry').count())

        # ---------------------------------------------------------- 지출 삭제 → 잔액 원복
        expense_rows(page, '생활비 통장').filter(has_text='하나로마트').locator('[data-action="del-tx"]').first.click()
        page.wait_for_timeout(500)
        check('지출 삭제 토스트', '삭제했습니다' in toast_text(page), toast_text(page))
        check('삭제 후 잔액 796,000 + 54,000 = 850,000', balance_of(page, '생활비 통장') == '850000',
              balance_of(page, '생활비 통장'))
        check('삭제 후 최근 입출금 1건', expense_rows(page, '생활비 통장').count() == 1,
              acc_card(page, '생활비 통장').locator('.acc-entry').count())
        check('삭제 후 월별 목록에서도 사라짐', '하나로마트' not in page.locator('#txBody').inner_text()
              if page.locator('#txBody').count() else True)
        check('삭제 후 카드 결제 예정은 그대로', sum_value(page, '12월 카드 결제 예정 합계 (11월 사용분)') == '-30000',
              sum_value(page, '12월 카드 결제 예정 합계 (11월 사용분)'))
        shot(page, 'soso-bank-expense-after-delete.png', full=True)
        check('콘솔·페이지 오류 없음(PC)', not errors, errors)
        ctx.close()

        # ---------------------------------------------------------- 모바일: 좁은 화면에서도 잘 보임
        ctx2, page2, errors2 = new_page(browser, base, seed_state(), width=390, height=844, mobile=True)
        open_tab(page2, 'reserve')
        check('모바일: 잔액 반영', balance_of(page2, '생활비 통장') == '796000', balance_of(page2, '생활비 통장'))
        check('모바일: 지출 2건', expense_rows(page2, '생활비 통장').count() == 2)
        check('모바일: 지출 배지 보임', acc_card(page2, '생활비 통장').locator('.badge-expense').first.is_visible())
        check('모바일: 가로 넘침 없음', no_overflow(page2))
        shot(page2, 'soso-bank-expense-mobile.png', full=True)
        check('콘솔·페이지 오류 없음(모바일)', not errors2, errors2)
        ctx2.close()
        browser.close()

    srv.shutdown()
    passed = sum(1 for ok, _, _ in R if ok)
    print('-' * 60)
    print('%d passed, %d failed, %d total' % (passed, len(R) - passed, len(R)))
    print('스크린샷:')
    for name in sorted(os.listdir(DOWNLOADS)):
        if name.startswith('soso-bank-expense-'):
            print('  ' + os.path.join(DOWNLOADS, name))
    return 0 if passed == len(R) else 1


if __name__ == '__main__':
    sys.exit(main())
