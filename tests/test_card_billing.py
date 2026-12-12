#!/usr/bin/env python3
"""소소 가계부 · 전월 카드값 자동 계산 화면 테스트 (v1.6.18)

실제 앱 화면(Playwright)으로 확인합니다.
  - 예비비 상단 요약: 통장 합계 옆에 `{이번 달} 카드 결제 예정 합계 ({전월}월 사용분)`이 -금액으로 표시
  - 카드마다 우측 상단에 전월 사용분 결제 예정 금액(-)과 `{이번 달} {청구일}일 결제 예정`(미설정이면 `청구일 미설정`)
  - 카드 내부 박스: `{전월}월 사용액 (전월.01 ~ 전월.말일)` · `일반 지출 + 고정지출` · `합계`
  - 하단 알약: `{이번 달}월 누적 사용 ... (다음 달 {다음 달}월 청구 예정)`
  - 당월 지출은 이번 달 결제 예정에 들어가지 않고 다음 달 청구로 넘어감
  - 1월 화면은 전년 12월 사용분을 결제 예정으로 계산
  - Mint·Gray·Pink·치이카와 4개 테마와 PC·태블릿·폰 폭에서 가로 넘침 없이 보임

클라우드는 끈 상태로 돌리므로 실제 Firestore 문서는 건드리지 않습니다.
실행: python3 tests/test_card_billing.py
스크린샷: ../../downloads/soso-card-billing-*.png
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


def fixed_item(iid, name, actual, method=None):
    it = {'id': iid, 'name': name, 'expected': actual, 'actual': actual,
          'category': '고정지출', 'kind': 'fixed', 'day': 15}
    if method:
        it['method'] = method
    return it


def tx(iid, date, amount, method, memo=''):
    return {'id': iid, 'date': date, 'type': 'expense', 'category': '식비',
            'memo': memo, 'amount': amount, 'method': method, 'source': 'manual'}


def seed_state():
    return {
        'version': 1,
        'theme': 'mint',
        'settings': {
            'geminiKey': '', 'aiProvider': 'gemini', 'geminiModel': 'gemini-3.5-flash-lite',
            'ollamaUrl': 'http://localhost:11434', 'ollamaModel': 'qwen2.5vl:7b',
            'defaultMethod': '국민카드', 'defaultSalary': 0,
            'cardBillingDays': {
                '국민카드': 14, '현대카드': None, '롯데카드': None, '신한카드': None, '삼성카드': 25
            },
            'cloud': {'enabled': False, 'config': None, 'ledgerId': 'soso-home',
                      'docId': '', 'pinHash': '', 'includeKeys': False}
        },
        'months': {
            '2025-12': {
                'ym': '2025-12', 'salary': 0,
                'fixedGroups': [],
                'txs': [tx('p1', '2025-12-31', 11000, '국민카드', '12월 마지막 날')]
            },
            '2026-01': {
                'ym': '2026-01', 'salary': 0,
                'fixedGroups': [],
                'txs': [tx('j1', '2026-01-02', 5000, '국민카드', '1월 첫 지출')]
            },
            '2026-11': {
                'ym': '2026-11', 'salary': 5000000,
                'fixedGroups': [
                    {'id': 'g11', 'name': '고정', 'items': [
                        fixed_item('f1', '통신비', 200000, '국민카드'),
                        fixed_item('f2', '보험료', 130000, '국민카드'),
                        fixed_item('f3', '관리비', 120000, '삼성카드')
                    ]}
                ],
                'txs': [
                    tx('a1', '2026-11-05', 300000, 'KB국민체크', '지난달 마트'),
                    tx('a2', '2026-11-23', 212000, '국민카드', '지난달 외식'),
                    tx('a3', '2026-11-12', 220000, '삼성카드', '지난달 가전'),
                    tx('a4', '2026-11-19', 45000, '현대카드', '지난달 주유'),
                    tx('a5', '2026-11-10', 9000, '토스페이', '지난달 카페')
                ]
            },
            '2026-12': {
                'ym': '2026-12', 'salary': 5000000,
                'fixedGroups': [],
                'txs': [
                    tx('b1', '2026-12-03', 100000, '국민카드', '이번 달 마트'),
                    tx('b2', '2026-12-09', 115000, '국민카드', '이번 달 외식'),
                    tx('b3', '2026-12-04', 98000, '삼성카드', '이번 달 가전')
                ]
            }
        },
        'accounts': [
            {'id': 'acc-a', 'name': '생활비 통장', 'opening': 3450000, 'entries': []},
            {'id': 'card-kb', 'name': 'KB국민카드', 'kind': 'card', 'opening': 0, 'entries': []},
            {'id': 'card-ss', 'name': '삼성카드', 'kind': 'card', 'opening': 0, 'entries': []},
            {'id': 'card-hd', 'name': '현대카드', 'kind': 'card', 'opening': 0, 'entries': []}
        ]
    }


def init_script(local_state):
    return """
(function () {
  try {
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


def shot(page, name, full=False):
    path = os.path.join(DOWNLOADS, name)
    page.screenshot(path=path, full_page=full)
    return path


def open_tab(page, tab):
    page.click('.tab[data-tab="%s"]' % tab)
    page.wait_for_timeout(300)


def card(page, name):
    return page.locator('.acc-card').filter(
        has=page.locator('.acc-name', has_text=name)).first


def no_overflow(page):
    return page.evaluate(
        "(function(){var d=document.documentElement;"
        "return d.scrollWidth <= window.innerWidth + 1;})()"
    )


def main():
    from playwright.sync_api import sync_playwright
    srv, port = serve()
    base = 'http://127.0.0.1:%d/index.html' % port
    shots = []

    with sync_playwright() as p:
        browser = p.chromium.launch(args=['--no-sandbox'])
        ctx, page, errors = new_page(browser, base, seed_state())

        open_tab(page, 'reserve')
        text = body_text(page)

        # ---------------------------------------------------------- 요약
        check('요약 제목 “예비비 · 통장 / 카드 결제 (2026년 12월 기준)”',
              '예비비 · 통장 / 카드 결제 (2026년 12월 기준)' in text)
        check('요약: 통장 합계 3,450,000원', '통장 합계' in text and '3,450,000' in text)
        check('요약: 12월 카드 결제 예정 합계 (11월 사용분)', '12월 카드 결제 예정 합계 (11월 사용분)' in text)
        check('요약: 전월 사용 합계 -1,227,000원', '-1,227,000' in text, text[:400])
        check('요약: 계산 기준 안내(전월 1일~말일)',
              '전월(11월 1일~말일) 카드 사용액(일반+고정지출)을 12월 청구 예정으로 자동 계산' in text)

        # ---------------------------------------------------------- KB국민카드
        kb = card(page, 'KB국민카드')
        kb_text = kb.inner_text()
        check('KB국민카드: 우측 상단 결제 예정 -842,000원', '-842,000' in kb_text, kb_text)
        check('KB국민카드: 12월 14일 결제 예정', '12월 14일 결제 예정' in kb_text, kb_text)
        check('KB국민카드: 11월 사용액 (11.01 ~ 11.30)', '11월 사용액 (11.01 ~ 11.30)' in kb_text, kb_text)
        check('KB국민카드: 일반 지출 512,000원 + 고정지출 330,000원',
              '일반 지출 512,000원 + 고정지출 330,000원' in kb_text, kb_text)
        check('KB국민카드: 합계 842,000원', '합계 842,000원' in kb_text, kb_text)
        check('KB국민카드: 12월 누적 사용 215,000원 (다음 달 1월 청구 예정)',
              '12월 누적 사용 215,000원' in kb_text and '(다음 달 1월 청구 예정)' in kb_text, kb_text)
        check('KB국민카드: 기록이 없으면 결제 예정 금액만(잔액 중복 표시 없음)',
              '현재 잔액' not in kb_text, kb_text)
        check('KB국민카드: 기록이 없으면 입출금 기록·입력 칸도 숨김',
              kb.locator('.entry-form').count() == 0 and kb.locator('.acc-entries').count() == 0)
        check('KB국민카드: 당월 결제 예정에 당월 지출(215,000)이 섞이지 않음',
              '-215,000' not in kb_text and '-1,057,000' not in kb_text, kb_text)

        # ---------------------------------------------------------- 삼성카드
        ss = card(page, '삼성카드')
        ss_text = ss.inner_text()
        check('삼성카드: -340,000원 · 12월 25일 결제 예정',
              '-340,000' in ss_text and '12월 25일 결제 예정' in ss_text, ss_text)
        check('삼성카드: 일반 220,000 + 고정 120,000', '일반 지출 220,000원 + 고정지출 120,000원' in ss_text, ss_text)
        check('삼성카드: 12월 누적 사용 98,000원', '12월 누적 사용 98,000원' in ss_text, ss_text)

        # ---------------------------------------------------------- 청구일 미설정 카드
        hd = card(page, '현대카드')
        hd_text = hd.inner_text()
        check('현대카드: 결제 예정 -45,000원', '-45,000' in hd_text, hd_text)
        check('현대카드: 청구일 미설정', '청구일 미설정' in hd_text, hd_text)

        # ---------------------------------------------------------- 계산(저장값)
        summary_val = page.evaluate(
            "(function(){var el=document.querySelectorAll('.bill-sum-item');"
            "return el.length ? el[1].innerText : '';})()"
        )
        check('요약 칸 순서: 통장 합계 다음에 카드 결제 예정 합계',
              '카드 결제 예정 합계' in summary_val, summary_val)
        shots.append(shot(page, 'soso-card-billing-desktop.png', full=True))
        check('데스크톱 가로 넘침 없음', no_overflow(page))

        # ---------------------------------------------------------- 폰 · 태블릿 폭
        for width, name in [(820, 'tablet'), (390, 'mobile')]:
            page.set_viewport_size({'width': width, 'height': 900})
            page.wait_for_timeout(300)
            check('%s(%dpx) 가로 넘침 없음' % (name, width), no_overflow(page))
            kb_box = kb.bounding_box()
            check('%s: 카드가 화면 폭 안에 들어옴' % name,
                  bool(kb_box) and kb_box['width'] <= width - 16, kb_box)
            if width == 390:
                items = page.locator('.bill-sum-item')
                b0, b1 = items.nth(0).bounding_box(), items.nth(1).bounding_box()
                check('폰: 요약 두 칸이 위아래로 쌓임',
                      bool(b0 and b1) and abs(b0['x'] - b1['x']) < 2 and b1['y'] > b0['y'] + 10, [b0, b1])
                pill = kb.locator('.bill-pill').first.bounding_box()
                check('폰: 알약 배지가 카드 폭을 넘지 않음',
                      bool(pill and kb_box) and pill['width'] <= kb_box['width'] + 1, pill)
            shots.append(shot(page, 'soso-card-billing-%s.png' % name, full=True))
        page.set_viewport_size({'width': 1440, 'height': 950})
        page.wait_for_timeout(300)

        # ---------------------------------------------------------- 4개 테마
        themes = [('mint', '민트'), ('gray', '그레이'), ('pink', '핑크'), ('chiikawa', '치이카와')]
        for key, label in themes:
            page.click('.theme-dot[data-value="%s"]' % key)
            page.wait_for_timeout(350)
            theme_now = page.evaluate("document.body.getAttribute('data-theme')")
            check('%s 테마 적용' % label, theme_now == key, theme_now)
            check('%s 테마 가로 넘침 없음' % label, no_overflow(page))
            shots.append(shot(page, 'soso-card-billing-theme-%s.png' % key))
        page.click('.theme-dot[data-value="mint"]')
        page.wait_for_timeout(250)

        ctx.close()

        # ---------------------------------------------------------- 1월 → 전년 12월 사용분
        ctx2, page2, errors2 = new_page(browser, base, seed_state())
        open_tab(page2, 'reserve')
        for _ in range(11):
            page2.click('[data-action="month-prev"]')
            page2.wait_for_timeout(60)
        page2.wait_for_timeout(300)
        jan_text = body_text(page2)
        check('1월 화면 이동', '2026년 1월' in page2.inner_text('.month-label'), page2.inner_text('.month-label'))
        check('1월 요약: 1월 카드 결제 예정 합계 (12월 사용분)', '1월 카드 결제 예정 합계 (12월 사용분)' in jan_text, jan_text[:500])
        check('1월: 전년 12월(2025-12-31) 사용분 11,000원 결제 예정',
              '12월 사용액 (12.01 ~ 12.31)' in jan_text and '-11,000' in jan_text, jan_text[:800])
        check('1월: 다음 달 2월 청구 예정', '(다음 달 2월 청구 예정)' in jan_text)
        check('1월: 당월(1월) 지출 5,000원은 다음 달 청구 안내에만',
              '1월 누적 사용 5,000원' in jan_text)
        shots.append(shot(page2, 'soso-card-billing-january.png', full=True))
        check('1월 화면 콘솔 오류 없음', not errors2, errors2[:3])
        ctx2.close()

        # ---------------------------------------------------------- 카드에 입금 기록이 있으면 잔액·기록 칸 표시
        paid = seed_state()
        paid['months']['2026-12']['txs'].append({
            'id': 'tr1', 'date': '2026-12-10', 'type': 'transfer', 'category': '이체',
            'amount': 200000, 'from': 'acc-a', 'to': 'card-kb'
        })
        ctx3, page3, errors3 = new_page(browser, base, paid)
        open_tab(page3, 'reserve')
        kb3 = card(page3, 'KB국민카드')
        kb3_text = kb3.inner_text()
        check('입금이 있으면 결제 예정(-842,000원)과 잔액(-642,000원)을 함께 표시',
              '-842,000' in kb3_text and '현재 잔액 -642,000원' in kb3_text, kb3_text)
        check('입금이 있으면 입출금 기록 칸이 보임',
              kb3.locator('.entry-form').count() == 1 and '이체' in kb3_text, kb3_text)
        check('입금 뒤에도 전월 사용분 결제 예정 금액은 그대로', '합계 842,000원' in kb3_text, kb3_text)
        check('입금 화면 콘솔 오류 없음', not errors3, errors3[:3])
        ctx3.close()

        # ---------------------------------------------------------- 전월 기록이 없을 때 안내
        fresh = seed_state()
        del fresh['months']['2026-11']
        ctx4, page4, errors4 = new_page(browser, base, fresh)
        open_tab(page4, 'reserve')
        fresh_text = body_text(page4)
        check('전월 기록이 없으면 결제 예정 0원과 안내',
              '-0' in fresh_text and '11월 기록이 아직 없어 전월 사용분이 0원으로 계산돼요' in fresh_text,
              fresh_text[:600])
        check('안내 뒤에도 당월 누적 사용은 그대로',
              '12월 누적 사용 215,000원' in body_text(page4))
        check('전월 없음 화면 콘솔 오류 없음', not errors4, errors4[:3])
        ctx4.close()

        check('콘솔 오류 없음(데스크톱)', not errors, errors[:3])
        browser.close()

    print('-' * 60)
    failed = [r for r in R if not r[0]]
    print('%d passed, %d failed, %d total' % (len(R) - len(failed), len(failed), len(R)))
    print('스크린샷:')
    for s in shots:
        print('  ' + s)
    return 0 if not failed else 1


if __name__ == '__main__':
    sys.exit(main())
