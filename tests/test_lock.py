#!/usr/bin/env python3
"""소소 가계부 · 앱 잠금(4자리 숫자) 화면 테스트 (v1.6.4)

설정에서 잠금 켜기(1차 → 확인 2차) → ‘지금 잠그기’ → 틀린 번호 오류 → 맞는 번호로 해제
→ 새로고침해도 잠금 유지(본문 가림) → 끄기까지 실제 앱 화면으로 확인합니다.

Firestore 는 건드리지 않습니다(잠금 테스트는 로컬 저장소만 사용).

실행: python3 tests/test_lock.py
스크린샷: ../../downloads/soso-lock-*.png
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


def seed_state(memo='잠금 테스트 지출', theme='chiikawa'):
    """잠금이 꺼진 상태로 시작하는 저장 데이터 (클라우드는 꺼 둠)"""
    return {
        'version': 1,
        'theme': theme,
        'settings': {
            'geminiKey': '', 'aiProvider': 'gemini', 'geminiModel': 'gemini-3.5-flash-lite',
            'ollamaUrl': 'http://localhost:11434', 'ollamaModel': 'qwen2.5vl:7b',
            'defaultMethod': '국민카드', 'defaultSalary': 0,
            'lock': {'enabled': False, 'pinHash': '', 'setAt': 0},
            'cloud': {'enabled': False, 'config': None, 'ledgerId': '', 'docId': '', 'pinHash': '', 'includeKeys': False}
        },
        'months': {
            '2026-12': {
                'ym': '2026-12', 'salary': 5000000, 'fixedGroups': [],
                'txs': [{'id': 't-1', 'date': '2026-12-03', 'type': 'expense', 'category': '식비',
                         'memo': memo, 'amount': 12000, 'method': '국민카드', 'source': 'manual'}],
                'assets': {'deposit': 0, 'savings': 0, 'invest': 0, 'debt': 0}
            }
        },
        'accounts': []
    }


def new_ctx(browser, base, state=None, width=1440, height=950, mobile=False):
    ctx = browser.new_context(
        viewport={'width': width, 'height': height},
        device_scale_factor=1, is_mobile=mobile, has_touch=mobile,
        service_workers='block', locale='ko-KR', timezone_id='Asia/Seoul'
    )
    # 실제 Firestore 로 요청이 나가지 않도록 막습니다.
    ctx.route('**firestore.googleapis.com/**', lambda r: r.abort())
    ctx.route('**identitytoolkit.googleapis.com/**', lambda r: r.abort())
    page = ctx.new_page()
    errors = []
    page.on('console', lambda m: errors.append('[console.error] ' + m.text) if m.type == 'error' else None)
    page.on('pageerror', lambda e: errors.append('[pageerror] ' + str(e)))
    if state is not None:
        # 첫 진입에서만 씨앗을 심습니다 — 새로고침 뒤에는 앱이 저장한 값을 그대로 씁니다.
        page.add_init_script("try { if (!localStorage.getItem('soso-ledger:data:v1')) "
                             "localStorage.setItem('soso-ledger:data:v1', %s); } catch (e) {}"
                             % json.dumps(json.dumps(state, ensure_ascii=False)))
    return ctx, page, errors


def arm_lock(page, pin='2580'):
    """첫 진입에서만 잠금을 켜 둡니다(새로고침하면 앱이 저장한 값을 그대로 씀)."""
    page.add_init_script("""
try {
  if (!sessionStorage.getItem('soso-lock-seeded')) {
    sessionStorage.setItem('soso-lock-seeded', '1');
    var d = JSON.parse(localStorage.getItem('soso-ledger:data:v1'));
    var h = 5381, s = 'soso-lock:' + %s;
    for (var i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
    d.settings.lock = { enabled: true, pinHash: 'p' + (h >>> 0).toString(36), setAt: 1765000000000 };
    localStorage.setItem('soso-ledger:data:v1', JSON.stringify(d));
  }
} catch (e) {}
""" % json.dumps(pin))


def body_text(page):
    return page.evaluate("document.body.innerText")


def lock_on_screen(page):
    return page.evaluate("!!document.querySelector('#lockRoot.on')")


def toast_text(page):
    return page.evaluate("document.querySelector('#toast').textContent || ''")


def stored_lock(page):
    return page.evaluate("""() => {
      try {
        var d = JSON.parse(localStorage.getItem('soso-ledger:data:v1') || 'null');
        return d && d.settings ? d.settings.lock : null;
      } catch (e) { return null; }
    }""")


def stored_raw(page):
    return page.evaluate("localStorage.getItem('soso-ledger:data:v1') || ''")


def tap(page, digits):
    for d in digits:
        page.click('[data-action="lock-key"][data-key="%s"]' % d)
        page.wait_for_timeout(40)


def shot(page, name, full=False):
    path = os.path.join(DOWNLOADS, name)
    page.screenshot(path=path, full_page=full)
    return path


def main():
    from playwright.sync_api import sync_playwright
    srv, port = serve()
    base = 'http://127.0.0.1:%d/index.html' % port

    with sync_playwright() as p:
        browser = p.chromium.launch(args=['--no-sandbox'])
        shots = []
        PIN = '2580'

        # ------------------------------------------------------------ 1) 잠금 꺼진 기본 상태
        ctx, page, errors = new_ctx(browser, base)
        page.goto(base, wait_until='load')
        page.wait_for_timeout(700)
        check('1) 처음 열면 잠금 화면 없음', not lock_on_screen(page))
        check('1) html.lock-boot 없음(본문 가림 없음)', not page.evaluate("document.documentElement.classList.contains('lock-boot')"))
        check('1) 가계부 본문이 바로 보임', '2026년 12월' in body_text(page) and '빠른 입력' in body_text(page),
              body_text(page)[:120])
        shots.append(shot(page, 'soso-lock-01-before.png'))

        # 설정 → 앱 잠금 섹션
        page.click('[data-action="open-settings"]')
        page.wait_for_timeout(350)
        check('1) 설정에 앱 잠금 섹션', page.locator('#lockSection').count() == 1)
        check('1) 섹션 제목 4자리 숫자', '앱 잠금 (4자리 숫자)' in body_text(page))
        check('1) 스위치 꺼짐', page.get_attribute('[data-action="lock-toggle"]', 'aria-checked') == 'false')
        check('1) “잠금 켜기 (4자리 정하기)” 버튼', page.locator('[data-action="lock-change"]').count() == 1)
        check('1) 설정 버전 1.6.4', '버전 1.6.4' in body_text(page))
        page.evaluate("document.getElementById('lockSection').scrollIntoView({block:'center'})")
        page.wait_for_timeout(250)
        shots.append(shot(page, 'soso-lock-02-settings-off.png'))
        check('1) 콘솔·페이지 오류 없음', not errors, errors[:3])
        ctx.close()

        # ------------------------------------------------------------ 2) 켜기: 1차 → 확인 2차
        ctx, page, errors = new_ctx(browser, base, seed_state())
        page.goto(base, wait_until='load')
        page.wait_for_timeout(700)
        page.click('[data-action="open-settings"]')
        page.wait_for_timeout(350)
        page.click('[data-action="lock-change"]')
        page.wait_for_timeout(400)
        check('2) 설정 1단계 잠금 화면', lock_on_screen(page) and '새 비밀번호 4자리를 입력하세요' in body_text(page))
        check('2) 1/2 표시', '1/2' in body_text(page))
        check('2) 키패드 0~9 + 지우기', page.locator('[data-action="lock-key"]').count() == 10
              and page.locator('[data-action="lock-clear"]').count() == 1
              and page.locator('[data-action="lock-del"]').count() == 1)
        check('2) 설정 중에는 본문 스크롤 잠김', page.evaluate("document.body.classList.contains('locked')"))
        shots.append(shot(page, 'soso-lock-03-set-step1.png'))

        tap(page, '12')
        check('2) 두 자리 입력 시 점 2개', page.locator('.lock-dot.on').count() == 2, page.locator('.lock-dot.on').count())
        page.click('[data-action="lock-del"]')
        check('2) 한 자리 지우기 → 점 1개', page.locator('.lock-dot.on').count() == 1, page.locator('.lock-dot.on').count())
        page.click('[data-action="lock-clear"]')
        check('2) 지우기 → 점 0개', page.locator('.lock-dot.on').count() == 0)

        tap(page, PIN)
        page.wait_for_timeout(300)
        check('2) 4자리 입력하면 확인 단계로', '확인을 위해 한 번 더 입력하세요' in body_text(page) and '2/2' in body_text(page))
        shots.append(shot(page, 'soso-lock-04-set-step2.png'))

        # 다른 숫자 → 불일치
        tap(page, '1111')
        page.wait_for_timeout(400)
        check('2) 두 번이 다르면 오류 안내', '두 번 입력한 숫자가 달라요' in body_text(page), body_text(page)[:200])
        check('2) 불일치 뒤 1단계로 돌아감', '1/2' in body_text(page))
        check('2) 아직 잠금 꺼져 있음', (stored_lock(page) or {}).get('enabled') is not True, stored_lock(page))

        # 같은 숫자로 두 번 → 켜짐
        tap(page, PIN)
        page.wait_for_timeout(300)
        tap(page, PIN)
        page.wait_for_timeout(500)
        lk = stored_lock(page)
        check('2) 같은 숫자 두 번 → 잠금 켜짐 저장', lk and lk.get('enabled') is True and lk.get('pinHash', '').startswith('p'), lk)
        check('2) 잠금 화면 닫힘', not lock_on_screen(page))
        check('2) 켰다는 토스트', '앱 잠금을 켰어요' in toast_text(page), toast_text(page))
        check('2) 4자리가 저장소에 그대로 남지 않음', PIN not in stored_raw(page))
        check('2) 설정에 켜짐 상태·비밀번호 변경·지금 잠그기',
              page.locator('[data-action="lock-now"]').count() == 1 and page.locator('[data-action="lock-toggle"]').count() == 1
              and page.get_attribute('[data-action="lock-toggle"]', 'aria-checked') == 'true')
        shots.append(shot(page, 'soso-lock-05-settings-on.png'))

        # 날짜·금액 같은 기존 기록은 그대로
        check('2) 기존 가계부 기록 유지', '잠금 테스트 지출' in body_text(page))
        check('2) 콘솔·페이지 오류 없음', not errors, errors[:3])
        ctx.close()

        # ------------------------------------------------------------ 3) 지금 잠그기 · 틀린 번호 · 해제
        ctx, page, errors = new_ctx(browser, base, seed_state())
        arm_lock(page)
        page.goto(base, wait_until='load')
        page.wait_for_timeout(900)
        check('3) 잠금 켜진 상태로 열면 잠금 화면', lock_on_screen(page))
        check('3) 본문 기록이 가려짐', '잠금 테스트 지출' not in body_text(page))
        shots.append(shot(page, 'soso-lock-06-unlock.png'))

        tap(page, '1111')
        page.wait_for_timeout(400)
        check('3) 틀린 번호 안내', '비밀번호가 맞지 않아요' in body_text(page), body_text(page)[:200])
        check('3) 틀린 뒤에도 잠금 유지', lock_on_screen(page) and '잠금 테스트 지출' not in body_text(page))
        check('3) 점 다시 0개', page.locator('.lock-dot.on').count() == 0)
        shots.append(shot(page, 'soso-lock-07-wrong.png'))

        # 키보드 입력으로 해제
        page.keyboard.type(PIN, delay=60)
        page.wait_for_timeout(500)
        check('3) 키보드 입력으로 해제', not lock_on_screen(page))
        check('3) 해제 뒤 기록 보임', '잠금 테스트 지출' in body_text(page))
        check('3) lock-boot·locked 클래스 정리', not page.evaluate("document.documentElement.classList.contains('lock-boot') || document.body.classList.contains('locked')"))

        # 새로고침 유지
        page.reload(wait_until='load')
        page.wait_for_timeout(900)
        check('3) 새로고침하면 다시 잠금', lock_on_screen(page))
        tap(page, PIN)
        page.wait_for_timeout(500)
        check('3) 새로고침 뒤에도 같은 4자리로 해제', not lock_on_screen(page) and '잠금 테스트 지출' in body_text(page))
        check('3) 콘솔·페이지 오류 없음', not errors, errors[:3])
        ctx.close()

        # ------------------------------------------------------------ 4) 잊은 비밀번호 안내
        ctx, page, errors = new_ctx(browser, base, seed_state())
        arm_lock(page, '9999')       # 이 사람이 모르는 4자리 — 잠금 화면은 뜨고 풀리지 않는 상태
        page.goto(base, wait_until='load')
        page.wait_for_timeout(800)
        check('4) 잠금 켜짐이면 알 수 없는 해시여도 잠금 화면', lock_on_screen(page))
        check('4) “비밀번호를 잊으셨어요?” 안내', page.locator('[data-action="lock-forgot"]').count() == 1)
        page.click('[data-action="lock-forgot"]')
        page.wait_for_timeout(300)
        check('4) 잊었을 때 안내 문구', '비밀번호 변경' in body_text(page) and '잠금이 풀립니다' in body_text(page))
        shots.append(shot(page, 'soso-lock-08-forgot.png'))
        check('4) 콘솔·페이지 오류 없음', not errors, errors[:3])
        ctx.close()

        # ------------------------------------------------------------ 5) 끄기 → 잠금 없이 열림
        ctx, page, errors = new_ctx(browser, base, seed_state())
        arm_lock(page)
        page.goto(base, wait_until='load')
        page.wait_for_timeout(800)
        tap(page, PIN)
        page.wait_for_timeout(500)
        page.click('[data-action="open-settings"]')
        page.wait_for_timeout(350)
        page.click('[data-action="lock-toggle"]')
        page.wait_for_timeout(500)
        lk = stored_lock(page)
        check('5) 스위치로 끄면 저장에서 꺼짐', lk and lk.get('enabled') is False and lk.get('pinHash') == '', lk)
        check('5) 껐다는 토스트', '앱 잠금을 껐어요' in toast_text(page), toast_text(page))
        page.reload(wait_until='load')
        page.wait_for_timeout(800)
        check('5) 새로고침해도 잠금 화면 없음', not lock_on_screen(page) and '잠금 테스트 지출' in body_text(page))
        check('5) 콘솔·페이지 오류 없음', not errors, errors[:3])
        ctx.close()

        # ------------------------------------------------------------ 6) 폰 화면(390)
        ctx, page, errors = new_ctx(browser, base, seed_state(), width=390, height=844, mobile=True)
        arm_lock(page)
        page.goto(base, wait_until='load')
        page.wait_for_timeout(900)
        check('6) 폰에서 잠금 화면', lock_on_screen(page))
        tap(page, '25')
        check('6) 폰 키패드 두 자리 표시', page.locator('.lock-dot.on').count() == 2)
        shots.append(shot(page, 'soso-lock-09-mobile.png'))
        page.click('[data-action="lock-clear"]')
        tap(page, PIN)
        page.wait_for_timeout(500)
        check('6) 폰에서 해제', not lock_on_screen(page) and '잠금 테스트 지출' in body_text(page))
        page.click('[data-action="open-settings"]')
        page.wait_for_timeout(400)
        page.evaluate("document.getElementById('lockSection').scrollIntoView({block:'center'})")
        page.wait_for_timeout(250)
        shots.append(shot(page, 'soso-lock-10-mobile-settings.png'))
        check('6) 폰에서 가로 넘침 없음', page.evaluate("document.documentElement.scrollWidth <= window.innerWidth + 1"),
              page.evaluate("[document.documentElement.scrollWidth, window.innerWidth]"))
        check('6) 콘솔·페이지 오류 없음', not errors, errors[:3])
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
