#!/usr/bin/env python3
"""소소 가계부 · “자동 최신 적용” 화면 테스트 (v1.6.1)

가짜 Firestore transport를 페이지 안에 물려, 앱을 여는 순간
  - 모달 없이 더 최근 기록이 적용되는지
  - 클라우드 최신 / 이 기기 최신 토스트가 뜨는지
  - 덮어쓰기 직전 자동 백업이 남고 “↩ 자동 백업 복원”으로 되돌아가는지
를 실제 앱 화면으로 확인합니다.

실행: python3 tests/test_sync_auto.py
스크린샷: ../../downloads/soso-sync-auto-*.png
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


def tx(memo, amount=12000, day='03'):
    return {
        'id': 't-' + memo, 'date': '2026-12-' + day, 'type': 'expense', 'category': '식비',
        'memo': memo, 'amount': amount, 'method': '국민카드', 'source': 'manual'
    }


def base_state(memo='이 기기 기록'):
    return {
        'version': 1,
        'theme': 'mint',
        'settings': {
            'geminiKey': '', 'aiProvider': 'gemini', 'geminiModel': 'gemini-3.5-flash-lite',
            'ollamaUrl': 'http://localhost:11434', 'ollamaModel': 'qwen2.5vl:7b',
            'defaultMethod': '국민카드', 'defaultSalary': 0,
            'cloud': {
                'enabled': True,
                'config': {'apiKey': 'AIzaTESTKEY', 'projectId': 'soso-home', 'appId': '1:1:web:test'},
                'ledgerId': 'soso-home', 'docId': 'soso-home', 'pinHash': '', 'includeKeys': False
            }
        },
        'months': {
            '2026-12': {
                'ym': '2026-12', 'salary': 5000000, 'fixedGroups': [],
                'txs': [tx(memo)],
                'assets': {'deposit': 0, 'savings': 0, 'invest': 0, 'debt': 0}
            }
        },
        'accounts': []
    }


def cloud_state(memo='클라우드 기록'):
    st = base_state(memo)
    st['settings'] = {k: v for k, v in st['settings'].items() if k != 'cloud'}
    st['settings']['cloud'] = None
    return st


def cloud_doc(memo, updated_at):
    return {
        'schema': 1, 'appVersion': '1.3.0', 'updatedAt': updated_at, 'updatedBy': 'PC',
        'state': cloud_state(memo)
    }


def init_script(local_state, local_changed_at, doc, backup=None):
    """페이지 스크립트보다 먼저: localStorage 씨앗 + 가짜 Firestore transport 주입"""
    return """
(function () {
  var FAKE = window.__fakeCloud = { doc: %s, writes: 0, reads: 0, watchers: [] };
  var real = null;
  Object.defineProperty(window, 'SosoCloud', {
    configurable: true,
    get: function () { return real; },
    set: function (v) {
      real = v;
      if (!v || !v.createFirebaseTransport) return;
      v.createFirebaseTransport = function () {
        return {
          read: function () {
            FAKE.reads++;
            return Promise.resolve(FAKE.doc ? JSON.parse(JSON.stringify(FAKE.doc)) : null);
          },
          write: function (d) {
            var copy = JSON.parse(JSON.stringify(d));
            FAKE.doc = copy; FAKE.writes++;
            Promise.resolve().then(function () {
              FAKE.watchers.slice().forEach(function (w) { w(JSON.parse(JSON.stringify(copy))); });
            });
            return Promise.resolve();
          },
          watch: function (cb) {
            FAKE.watchers.push(cb);
            return function () { var i = FAKE.watchers.indexOf(cb); if (i >= 0) FAKE.watchers.splice(i, 1); };
          }
        };
      };
    }
  });
  try {
    localStorage.setItem('soso-ledger:data:v1', %s);
    localStorage.setItem('soso-ledger:sync:v1', JSON.stringify({ deviceId: 'dev-test', localChangedAt: %s }));
    var backup = %s;
    if (backup) localStorage.setItem('soso-ledger-auto-backup', JSON.stringify(backup));
  } catch (e) { /* noop */ }
})();
""" % (
        json.dumps(doc) if doc else 'null',
        json.dumps(json.dumps(local_state, ensure_ascii=False)),
        json.dumps(local_changed_at),
        json.dumps(json.dumps(backup, ensure_ascii=False)) if backup else 'null',
    )


def new_page(browser, base, local_state, local_changed_at, doc, width=1440, height=950, mobile=False, backup=None):
    ctx = browser.new_context(
        viewport={'width': width, 'height': height},
        device_scale_factor=1, is_mobile=mobile, has_touch=mobile,
        service_workers='block', locale='ko-KR', timezone_id='Asia/Seoul'
    )
    page = ctx.new_page()
    errors = []
    page.on('console', lambda m: errors.append('[console.error] ' + m.text) if m.type == 'error' else None)
    page.on('pageerror', lambda e: errors.append('[pageerror] ' + str(e)))
    page.add_init_script(script=init_script(local_state, local_changed_at, doc, backup))
    page.goto(base, wait_until='load')
    return ctx, page, errors


def modal_count(page):
    return page.evaluate("document.querySelectorAll('#modalRoot .modal').length")


def toast_text(page):
    return page.evaluate("document.querySelector('#toast').textContent || ''")


def body_text(page):
    return page.evaluate("document.body.innerText")


def backup_of(page):
    return page.evaluate("JSON.parse(localStorage.getItem('soso-ledger-auto-backup') || 'null')")


def fake_cloud(page):
    return page.evaluate("({ writes: window.__fakeCloud.writes, doc: window.__fakeCloud.doc })")


def shot(page, name, full=False):
    path = os.path.join(DOWNLOADS, name)
    page.screenshot(path=path, full_page=full)
    return path


def main():
    from playwright.sync_api import sync_playwright
    srv, port = serve()
    base = 'http://127.0.0.1:%d/index.html' % port
    now = 1765000000000          # 2026-12-06 무렵(ms)
    older = now - 3600 * 1000

    with sync_playwright() as p:
        browser = p.chromium.launch(args=['--no-sandbox'])
        shots = []

        # ---------------------------------------------------------- 1) 클라우드가 최신
        ctx, page, errors = new_page(browser, base, base_state('이 기기 기록'), older, cloud_doc('클라우드 기록', now))
        page.wait_for_timeout(900)
        check('1) 모달이 뜨지 않음', modal_count(page) == 0, modal_count(page))
        t = toast_text(page)
        check('1) 클라우드 최신 안내 토스트', '클라우드의 최신 기록' in t and '불러왔어요' in t, t)
        check('1) 화면에 클라우드 기록 적용', '클라우드 기록' in body_text(page) and '이 기기 기록' not in body_text(page))
        bk = backup_of(page)
        check('1) 자동 백업 남음(cloud-won · 이 기기 기록)', bool(bk) and bk.get('dir') == 'cloud-won'
              and '이 기기 기록' in json.dumps(bk.get('state'), ensure_ascii=False), bk and bk.get('dir'))
        check('1) 클라우드는 덮어쓰지 않음', fake_cloud(page)['writes'] == 0, fake_cloud(page)['writes'])
        shots.append(shot(page, 'soso-sync-auto-pc-1440.png'))
        # 토스트가 보이는 화면도 한 장
        page.reload(wait_until='load')
        page.wait_for_timeout(500)
        shots.append(shot(page, 'soso-sync-auto-toast.png'))

        # 설정 → 데이터 백업 · 클라우드 동기화 섹션
        page.click('[data-action="open-settings"]')
        page.wait_for_timeout(300)
        check('1) 설정에 자동 백업 시각 표시', '자동 백업:' in body_text(page) and '클라우드 최신 기록을 받기 전' in body_text(page))
        check('1) 설정 버전 1.6.18', '버전 1.6.18' in body_text(page))
        page.evaluate("document.getElementById('autoBackupInfo').scrollIntoView({block:'center'})")
        page.wait_for_timeout(200)
        shots.append(shot(page, 'soso-sync-auto-settings-backup.png'))
        page.evaluate("document.getElementById('cloudSection').scrollIntoView({block:'center'})")
        page.wait_for_timeout(200)
        shots.append(shot(page, 'soso-sync-auto-settings-cloud.png'))
        check('1) 설정에 “기록 직접 비교” 버튼', page.locator('[data-action="cloud-compare"]').count() == 1)
        check('1) 콘솔·페이지 오류 없음', not errors, errors[:3])
        ctx.close()

        # ---------------------------------------------------------- 2) 이 기기가 최신
        ctx, page, errors = new_page(browser, base, base_state('이 기기 기록'), now, cloud_doc('클라우드 기록', older))
        page.wait_for_timeout(900)
        check('2) 모달이 뜨지 않음', modal_count(page) == 0, modal_count(page))
        t = toast_text(page)
        check('2) 이 기기 최신 안내 토스트', '이 기기의 최신 기록' in t and '올렸어요' in t, t)
        fc = fake_cloud(page)
        check('2) 클라우드가 이 기기 기록으로 바뀜', fc['writes'] == 1 and '이 기기 기록' in json.dumps(fc['doc'], ensure_ascii=False), fc['writes'])
        bk = backup_of(page)
        check('2) 자동 백업 남음(local-won · 클라우드 기록)', bool(bk) and bk.get('dir') == 'local-won'
              and '클라우드 기록' in json.dumps(bk.get('state'), ensure_ascii=False), bk and bk.get('dir'))
        check('2) 화면은 이 기기 기록 유지', '이 기기 기록' in body_text(page))
        check('2) 콘솔·페이지 오류 없음', not errors, errors[:3])
        ctx.close()

        # ---------------------------------------------------------- 3) 내용이 같음
        same_doc = cloud_doc('이 기기 기록', older)
        ctx, page, errors = new_page(browser, base, base_state('이 기기 기록'), now, same_doc)
        page.wait_for_timeout(900)
        check('3) 모달 없음', modal_count(page) == 0, modal_count(page))
        t = toast_text(page)
        check('3) 안내 토스트도 없음(조용히)', '최신 기록' not in t and '올렸어요' not in t, t)
        check('3) 클라우드는 그대로', fake_cloud(page)['writes'] == 0, fake_cloud(page)['writes'])
        check('3) 자동 백업 없음', backup_of(page) is None, backup_of(page))
        check('3) 콘솔·페이지 오류 없음', not errors, errors[:3])
        ctx.close()

        # ---------------------------------------------------------- 4) 앱이 만든 빈 달뿐 + 클라우드 최신
        idle = base_state('무시')
        idle['months'] = {}                     # 이 기기에는 그 달 기록이 없음 → 앱이 빈 달을 자동 생성
        ctx, page, errors = new_page(browser, base, idle, now, cloud_doc('클라우드 기록', older))
        page.wait_for_timeout(900)
        check('4) 모달 없음', modal_count(page) == 0, modal_count(page))
        check('4) 빈 달을 자동 생성해도 클라우드 기록을 받음', '클라우드 기록' in body_text(page))
        check('4) 클라우드를 빈 달로 덮어쓰지 않음', fake_cloud(page)['writes'] == 0, fake_cloud(page)['writes'])
        check('4) 콘솔·페이지 오류 없음', not errors, errors[:3])
        ctx.close()

        # ---------------------------------------------------------- 5) 자동 백업 복원 + 직접 비교 모달
        ctx, page, errors = new_page(browser, base, base_state('이 기기 기록'), older, cloud_doc('클라우드 기록', now))
        page.wait_for_timeout(900)
        page.click('[data-action="open-settings"]')
        page.wait_for_timeout(300)
        page.once('dialog', lambda d: d.accept())
        page.click('[data-action="restore-auto-backup"]')
        page.wait_for_timeout(700)
        check('5) 복원 후 이 기기 기록이 돌아옴', '이 기기 기록' in body_text(page) and '클라우드 기록' not in body_text(page))
        check('5) 복원 안내 토스트', '자동 백업으로 되돌렸어요' in toast_text(page), toast_text(page))
        page.wait_for_timeout(1400)      # 복원 내용이 클라우드로 올라갈 때까지 기다린다

        # 직접 비교: 클라우드를 다른 내용으로 바꿔 두고 버튼을 누르면 그때만 모달
        page.evaluate("""() => {
          var doc = JSON.parse(JSON.stringify(window.__fakeCloud.doc));
          doc.updatedAt = Date.now() + 5000;
          doc.state.months['2026-12'].txs[0].memo = '다른 기기 기록';
          window.__fakeCloud.doc = doc;
        }""")
        page.click('[data-action="open-settings"]')      # 복원이 모달을 닫으므로 다시 연다
        page.wait_for_timeout(300)
        page.evaluate("document.getElementById('cloudSection').scrollIntoView({block:'center'})")
        page.wait_for_timeout(200)
        page.click('[data-action="cloud-compare"]')
        page.wait_for_timeout(500)
        check('5) 직접 비교를 누르면 선택 모달', page.locator('#modalRoot .choice-grid').count() == 1, page.locator('#modalRoot .choice-grid').count())
        check('5) 모달에 양쪽 요약', '클라우드' in body_text(page) and '이 기기' in body_text(page))
        shots.append(shot(page, 'soso-sync-auto-compare.png'))
        page.click('.modal [data-action="close-modal"]')
        page.wait_for_timeout(200)
        check('5) 콘솔·페이지 오류 없음', not errors, errors[:3])
        ctx.close()

        # ---------------------------------------------------------- 6) 모바일 첫 화면(모달 없음)
        ctx, page, errors = new_page(browser, base, base_state('이 기기 기록'), older, cloud_doc('클라우드 기록', now),
                                     width=390, height=844, mobile=True)
        page.wait_for_timeout(900)
        check('6) 모바일에서도 모달 없음', modal_count(page) == 0, modal_count(page))
        check('6) 모바일에서 클라우드 기록 적용', '클라우드 기록' in body_text(page))
        shots.append(shot(page, 'soso-sync-auto-mobile-390.png'))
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
