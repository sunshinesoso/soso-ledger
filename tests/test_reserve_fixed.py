#!/usr/bin/env python3
"""소소 가계부 · 예비비 통장 수정 + 고정지출 실지출만 비우기 화면 테스트 (v1.6.2)

실제 앱 화면(Playwright)으로 확인합니다.
  - 예비비: 통장 추가 → 헤더의 `수정` 버튼 → 이름·기초 잔액 수정 → 잔액 재계산 → 새로고침 후 유지
  - 예비비: 수정 모달에서 이름을 비우면 안내 토스트가 뜨고 모달이 닫히지 않음
  - 고정지출: `🧹 실지출만 비우기` → 확인 창 취소 시 그대로, 확인 시 예상금액은 남고 실지출만 0
  - 고정지출: 다른 달 기록·월별 가계부 내역은 건드리지 않고, 새로고침 후에도 유지

클라우드는 끈 상태로 돌리므로 실제 Firestore 문서는 건드리지 않습니다.
실행: python3 tests/test_reserve_fixed.py
스크린샷: ../../downloads/soso-reserve-fixed-*.png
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


def item(iid, name, expected, actual, day=15):
    return {
        'id': iid, 'name': name, 'expected': expected, 'actual': actual,
        'category': '고정지출', 'kind': 'fixed', 'day': day, 'method': '국민카드'
    }


def seed_state():
    return {
        'version': 1,
        'theme': 'mint',
        'settings': {
            'geminiKey': '', 'aiProvider': 'gemini', 'geminiModel': 'gemini-3.5-flash-lite',
            'ollamaUrl': 'http://localhost:11434', 'ollamaModel': 'qwen2.5vl:7b',
            'defaultMethod': '국민카드', 'defaultSalary': 0,
            'cloud': {'enabled': False, 'config': None, 'ledgerId': 'soso-home',
                      'docId': '', 'pinHash': '', 'includeKeys': False}
        },
        'months': {
            '2026-12': {
                'ym': '2026-12', 'salary': 5000000,
                'fixedGroups': [
                    {'id': 'g1', 'name': '국민카드', 'items': [
                        item('i1', '통신비', 50000, 50000, 15),
                        item('i2', '보험료', 120000, 0, 25)
                    ]},
                    {'id': 'g2', 'name': '농협7020', 'items': [
                        item('i3', '관리비', 30000, 30000, 5)
                    ]}
                ],
                'txs': [{'id': 't1', 'date': '2026-12-03', 'type': 'expense', 'category': '식비',
                         'memo': '이번 달 마트', 'amount': 12000, 'method': '국민카드', 'source': 'manual'}],
                'assets': {'deposit': 1000000, 'savings': 200000, 'invest': 0, 'debt': 0}
            },
            '2026-11': {
                'ym': '2026-11', 'salary': 5000000,
                'fixedGroups': [
                    {'id': 'g11', 'name': '국민카드', 'items': [item('i11', '통신비', 50000, 51000, 15)]}
                ],
                'txs': [{'id': 't11', 'date': '2026-11-05', 'type': 'expense', 'category': '식비',
                         'memo': '지난달 마트', 'amount': 30000, 'method': '국민카드', 'source': 'manual'}],
                'assets': {'deposit': 900000, 'savings': 100000, 'invest': 0, 'debt': 0}
            }
        },
        'accounts': [
            {'id': 'acc-a', 'name': '생활비 통장', 'opening': 300000,
             'entries': [{'id': 'e1', 'date': '2026-12-03', 'memo': '장보기', 'amount': -50000}]}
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
    page.wait_for_timeout(400)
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


def month(page, ym):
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


def main():
    from playwright.sync_api import sync_playwright
    srv, port = serve()
    base = 'http://127.0.0.1:%d/index.html' % port

    with sync_playwright() as p:
        browser = p.chromium.launch(args=['--no-sandbox'])
        shots = []
        ctx, page, errors = new_page(browser, base, seed_state())

        # ---------------------------------------------------------- 예비비: 통장 추가
        open_tab(page, 'reserve')
        body = body_text(page)
        check('예비비 탭에 통장 카드', '생활비 통장' in body and '통장 삭제' in body)
        check('통장 카드마다 수정 버튼(1개)', page.locator('.acc-card [data-action="edit-account"]').count() == 1,
              page.locator('.acc-card [data-action="edit-account"]').count())
        shots.append(shot(page, 'soso-reserve-fixed-reserve-tab.png', full=True))

        page.click('[data-action="add-account"]')
        page.wait_for_timeout(200)
        modal = page.locator('#modalRoot .modal').first
        check('추가 모달 제목 “통장 추가”', '통장 추가' in modal.inner_text())
        check('추가 모달 버튼 “추가”', page.locator('#modalRoot [data-action="account-save"]').first.inner_text().strip() == '추가',
              page.locator('#modalRoot [data-action="account-save"]').first.inner_text())
        page.fill('#accName', '여행 통장')
        page.fill('#accOpening', '100000')
        page.click('#modalRoot [data-action="account-save"]')
        page.wait_for_timeout(300)
        check('추가 안내 토스트', '통장을 추가했습니다' in toast_text(page), toast_text(page))
        check('통장 2개 저장', len(accounts(page)) == 2, len(accounts(page)))
        check('새 통장 카드 표시', '여행 통장' in body_text(page) and '100,000' in body_text(page))
        check('추가 모달 닫힘', page.locator('#modalRoot .modal').count() == 0)

        # ---------------------------------------------------------- 예비비: 수정 모달 열기
        acc_card(page, '생활비 통장').locator('[data-action="edit-account"]').click()
        page.wait_for_timeout(250)
        modal = page.locator('#modalRoot .modal').first
        mtext = modal.inner_text()
        check('수정 모달 제목 “통장 수정”', '통장 수정' in mtext and '통장 추가' not in mtext, mtext[:40])
        check('수정 모달 버튼 “저장”',
              page.locator('#modalRoot [data-action="account-save"]').first.inner_text().strip() == '저장',
              page.locator('#modalRoot [data-action="account-save"]').first.inner_text())
        check('이름 미리 채움', page.input_value('#accName') == '생활비 통장', page.input_value('#accName'))
        check('기초 잔액 미리 채움', page.input_value('#accOpening').replace(',', '') == '300000',
              page.input_value('#accOpening'))
        shots.append(shot(page, 'soso-reserve-fixed-edit-modal.png'))

        # 빈 이름 → 안내 토스트, 모달 유지
        page.fill('#accName', '')
        page.click('#modalRoot [data-action="account-save"]')
        page.wait_for_timeout(250)
        check('빈 이름 안내 토스트', '통장 이름을 입력해 주세요' in toast_text(page), toast_text(page))
        check('빈 이름이면 모달이 닫히지 않음', page.locator('#modalRoot .modal').count() == 1)
        check('빈 이름이면 통장 수 그대로', len(accounts(page)) == 2, len(accounts(page)))

        # 이름·기초 잔액 수정 저장
        page.fill('#accName', '생활비 통장(수정)')
        page.fill('#accOpening', '400000')
        page.click('#modalRoot [data-action="account-save"]')
        page.wait_for_timeout(300)
        check('수정 안내 토스트', '통장을 수정했습니다' in toast_text(page), toast_text(page))
        check('수정 모달 닫힘', page.locator('#modalRoot .modal').count() == 0)
        check('통장이 추가되지 않음(2개 유지)', len(accounts(page)) == 2, len(accounts(page)))
        accs = accounts(page)
        edited = [a for a in accs if a['id'] == 'acc-a'][0]
        check('저장된 이름', edited['name'] == '생활비 통장(수정)', edited['name'])
        check('저장된 기초 잔액', edited['opening'] == 400000, edited['opening'])
        check('입출금 기록 그대로', len(edited['entries']) == 1 and edited['entries'][0]['amount'] == -50000,
              edited.get('entries'))
        body = body_text(page)
        check('화면 이름 갱신', '생활비 통장(수정)' in body and '생활비 통장 ' not in body)
        check('잔액 재계산(400,000 - 50,000 = 350,000)', '350,000' in body)
        shots.append(shot(page, 'soso-reserve-fixed-after-edit.png', full=True))

        # ---------------------------------------------------------- 새로고침 후 유지
        page.reload(wait_until='load')
        page.wait_for_timeout(500)
        open_tab(page, 'reserve')
        body = body_text(page)
        check('새로고침 후 이름 유지', '생활비 통장(수정)' in body)
        check('새로고침 후 기초 잔액 유지', '기초 400,000원' in body, [l for l in body.split('\n') if '기초' in l][:2])
        check('새로고침 후 잔액 유지', '350,000' in body)
        check('새로고침 후 통장 수 2개', len(accounts(page)) == 2, len(accounts(page)))

        # ---------------------------------------------------------- 고정지출: 실지출만 비우기
        open_tab(page, 'fixed')
        body = body_text(page)
        check('고정지출 탭에 비우기 버튼', page.locator('[data-action="clear-fixed-actual"]').count() == 1,
              page.locator('[data-action="clear-fixed-actual"]').count())
        check('버튼 문구 “🧹 실지출만 비우기”', '실지출만 비우기' in body)
        check('처음 실지출 합계 80,000원', '80,000원' in body, [l for l in body.split('\n') if '80,000' in l][:3])
        shots.append(shot(page, 'soso-reserve-fixed-fixed-tab.png', full=True))

        # 확인 창 취소 → 그대로
        page.once('dialog', lambda d: d.dismiss())
        page.click('[data-action="clear-fixed-actual"]')
        page.wait_for_timeout(400)
        m12 = month(page, '2026-12')
        actuals = [it['actual'] for g in m12['fixedGroups'] for it in g['items']]
        check('확인 취소하면 실지출 그대로', actuals == [50000, 0, 30000], actuals)
        check('취소 시 토스트 없음', '비웠습니다' not in toast_text(page), toast_text(page))

        # 확인 → 예상은 남고 실지출만 0
        dialogs = []
        page.once('dialog', lambda d: (dialogs.append(d.message), d.accept()))
        page.click('[data-action="clear-fixed-actual"]')
        page.wait_for_timeout(500)
        check('확인 창 문구', bool(dialogs) and '예상금액은 그대로 두고 실지출만' in dialogs[0], dialogs)
        check('비우기 안내 토스트', '고정지출 실지출을 비웠습니다' in toast_text(page), toast_text(page))
        m12 = month(page, '2026-12')
        actuals = [it['actual'] for g in m12['fixedGroups'] for it in g['items']]
        expecteds = [it['expected'] for g in m12['fixedGroups'] for it in g['items']]
        check('이번 달 실지출 모두 0', actuals == [0, 0, 0], actuals)
        check('예상금액 그대로', expecteds == [50000, 120000, 30000], expecteds)
        check('그룹·항목 구조 그대로', [g['name'] for g in m12['fixedGroups']] == ['국민카드', '농협7020'],
              [g['name'] for g in m12['fixedGroups']])
        check('월별 가계부 내역 그대로', len(m12['txs']) == 1 and m12['txs'][0]['amount'] == 12000, m12['txs'])
        check('예비비 통장 그대로', len(stored(page)['accounts']) == 2, len(stored(page)['accounts']))
        check('자산 그대로', m12['assets']['deposit'] == 1000000, m12['assets'])
        m11 = month(page, '2026-11')
        check('지난달 실지출 그대로', m11['fixedGroups'][0]['items'][0]['actual'] == 51000,
              m11['fixedGroups'][0]['items'][0]['actual'])
        check('지난달 내역 그대로', len(m11['txs']) == 1 and m11['txs'][0]['amount'] == 30000, m11['txs'])
        body = body_text(page)
        check('화면 실지출 합계 0원', '고정지출 합계(실지출)' in body and '0원' in body)
        check('화면 예상 합계 유지(200,000원)', '200,000' in body, [l for l in body.split('\n') if '200,000' in l][:3])
        shots.append(shot(page, 'soso-reserve-fixed-cleared.png', full=True))

        # 한 번 더 누르면 “비울 실지출 없음” (확인 창 없이 안내 토스트만)
        page.click('[data-action="clear-fixed-actual"]')
        page.wait_for_timeout(400)
        check('비울 것이 없으면 안내 토스트', '비울 실지출 내역이 없습니다' in toast_text(page), toast_text(page))
        check('비울 것이 없으면 실지출은 0 그대로',
              [it['actual'] for g in month(page, '2026-12')['fixedGroups'] for it in g['items']] == [0, 0, 0])

        # ---------------------------------------------------------- 새로고침 후 유지
        page.reload(wait_until='load')
        page.wait_for_timeout(500)
        open_tab(page, 'fixed')
        m12 = month(page, '2026-12')
        actuals = [it['actual'] for g in m12['fixedGroups'] for it in g['items']]
        expecteds = [it['expected'] for g in m12['fixedGroups'] for it in g['items']]
        check('새로고침 후 실지출 0 유지', actuals == [0, 0, 0], actuals)
        check('새로고침 후 예상금액 유지', expecteds == [50000, 120000, 30000], expecteds)
        check('새로고침 후에도 지난달 그대로', month(page, '2026-11')['fixedGroups'][0]['items'][0]['actual'] == 51000)
        open_tab(page, 'reserve')
        check('새로고침 후 예비비 통장 2개', len(accounts(page)) == 2, len(accounts(page)))
        check('콘솔·페이지 오류 없음(PC)', not errors, errors[:3])
        ctx.close()

        # ---------------------------------------------------------- 모바일 390px
        ctx, page, errors = new_page(browser, base, seed_state(), width=390, height=844, mobile=True)
        open_tab(page, 'reserve')
        edit_btn = page.locator('.acc-card [data-action="edit-account"]').first
        check('모바일: 수정 버튼 보임', edit_btn.is_visible())
        edit_btn.click()
        page.wait_for_timeout(250)
        check('모바일: 수정 모달 열림', page.locator('#modalRoot .modal').count() == 1)
        page.fill('#accName', '생활비')
        page.click('#modalRoot [data-action="account-save"]')
        page.wait_for_timeout(300)
        check('모바일: 수정 저장', '통장을 수정했습니다' in toast_text(page), toast_text(page))
        shots.append(shot(page, 'soso-reserve-fixed-mobile-reserve.png', full=True))
        open_tab(page, 'fixed')
        check('모바일: 비우기 버튼 보임', page.locator('[data-action="clear-fixed-actual"]').first.is_visible())
        shots.append(shot(page, 'soso-reserve-fixed-mobile-fixed.png', full=True))
        check('콘솔·페이지 오류 없음(모바일)', not errors, errors[:3])
        ctx.close()

        browser.close()

    srv.shutdown()
    print('-' * 60)
    passed = sum(1 for ok, _, _ in R if ok)
    print('%d passed, %d failed, %d total' % (passed, len(R) - passed, len(R)))
    print('스크린샷:')
    for s in shots:
        print('  ' + s)
    return 0 if passed == len(R) else 1


if __name__ == '__main__':
    sys.exit(main())
