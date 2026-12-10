#!/usr/bin/env python3
"""소소 가계부 · “기본 설정 내장 + 문서 ID 바로 연결” 화면 테스트 (v1.6.1)

가짜 Firestore transport를 페이지 안에 물려(실제 soso-home 데이터는 절대 건드리지 않음)
  - 설정 → 클라우드 동기화에 firebaseConfig를 비워 두어도 기본(soso-home) 내장 안내가 뜨고 연결되는지
  - 공유 ID 칸에 문서 ID(test-home~0123456789abcdef)를 통째로 넣고 비밀번호를 비우면 바로 연결되는지
  - 이미 연결된 상태에서 비밀번호를 비우고 “다시 연결”하면 기존 문서가 유지되는지
  - 붙여넣은 설정이 기본값을 덮어쓰고, 지우면 기본값으로 돌아가는지
를 실제 앱 화면으로 확인합니다.

실행: python3 tests/test_cloud_default.py
스크린샷: ../../downloads/soso-cloud-default-*.png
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

DOC = 'test-home~0123456789abcdef'      # 테스트용 더미 문서 ID (실제 문서 해시 아님)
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


def state(cloud):
    return {
        'version': 1,
        'theme': 'mint',
        'settings': {
            'geminiKey': '', 'aiProvider': 'gemini', 'geminiModel': 'gemini-3.5-flash-lite',
            'ollamaUrl': 'http://localhost:11434', 'ollamaModel': 'qwen2.5vl:7b',
            'defaultMethod': '국민카드', 'defaultSalary': 0,
            'cloud': cloud
        },
        'months': {
            '2026-12': {
                'ym': '2026-12', 'salary': 5000000, 'fixedGroups': [],
                'txs': [{'id': 't1', 'date': '2026-12-03', 'type': 'expense', 'category': '식비',
                         'memo': '이 기기 기록', 'amount': 12000, 'method': '국민카드', 'source': 'manual'}],
                'assets': {'deposit': 0, 'savings': 0, 'invest': 0, 'debt': 0}
            }
        },
        'accounts': []
    }


def init_script(local_state):
    """페이지 스크립트보다 먼저: localStorage 씨앗 + 가짜 Firestore transport 주입"""
    return """
(function () {
  var FAKE = window.__fakeCloud = { doc: null, writes: 0, reads: 0, watchers: [] };
  var real = null;
  Object.defineProperty(window, 'SosoCloud', {
    configurable: true,
    get: function () { return real; },
    set: function (v) {
      real = v;
      if (!v || !v.createFirebaseTransport) return;
      var orig = v.createFirebaseTransport;
      v.createFirebaseTransport = function (cfg, docId) {
        FAKE.lastConfig = cfg;
        FAKE.lastDocId = docId;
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
  try { localStorage.setItem('soso-ledger:data:v1', %s); } catch (e) {}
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


def saved_cloud(page):
    return page.evaluate("JSON.parse(localStorage.getItem('soso-ledger:data:v1')).settings.cloud")


def body_text(page):
    return page.evaluate("document.body.innerText")


def toast_text(page):
    return page.evaluate("document.querySelector('#toast').textContent || ''")


def badge(page):
    el = page.locator('#cloudBadge .sb-text')
    return el.first.text_content() if el.count() else ''


def shot(page, name):
    path = os.path.join(DOWNLOADS, name)
    page.screenshot(path=path)
    return path


def open_cloud(page):
    page.click('[data-action="open-settings"]')
    page.wait_for_timeout(300)
    page.evaluate("document.getElementById('cloudSection').scrollIntoView({block:'center'})")
    page.wait_for_timeout(200)


def main():
    from playwright.sync_api import sync_playwright
    srv, port = serve()
    base = 'http://127.0.0.1:%d/index.html' % port

    with sync_playwright() as p:
        browser = p.chromium.launch(args=['--no-sandbox'])
        shots = []

        # ---------------------------------------------- 1) 처음 연결: 기본 config + 문서 ID, 비밀번호 없이
        ctx, page, errors = new_page(browser, base, state({
            'enabled': False, 'config': None, 'ledgerId': 'soso-home', 'docId': '', 'pinHash': '', 'includeKeys': False
        }))
        open_cloud(page)
        check('1) 설정 화면이 열림', page.locator('#cloudSection').count() == 1)
        check('1) 기본 내장 안내 표시', '기본 내장됨 · soso-home (직접 입력 시 덮어씀)' in body_text(page), body_text(page)[:300])
        check('1) firebaseConfig 라벨이 (선택)', '(선택)' in body_text(page))
        check('1) 문서 ID 안내 문구', '비밀번호 없이 바로 연결돼요' in body_text(page))
        shots.append(shot(page, 'soso-cloud-default-settings.png'))

        page.fill('#cloudLedger', DOC)
        page.wait_for_timeout(150)
        check('1) 규칙 미리보기가 입력한 문서 ID 기준', ("docId == '" + DOC + "'") in page.locator('#cloudRules').text_content(),
              page.locator('#cloudRules').text_content()[:200])
        page.click('[data-action="cloud-connect"]')
        page.wait_for_timeout(900)
        cs = saved_cloud(page)
        check('1) 비밀번호 없이 연결됨(오류 토스트 없음)', '확인해 주세요' not in toast_text(page) and '8자' not in toast_text(page), toast_text(page))
        check('1) 저장된 docId = 입력한 전체 문서 ID', cs and cs.get('docId') == DOC, cs)
        check('1) 저장된 표시용 공유 ID = ~ 앞부분', cs and cs.get('ledgerId') == 'test-home', cs)
        check('1) 기본값을 쓰므로 설정은 비워 둠(config 없음)', cs and cs.get('config') is None, cs)
        check('1) 상태 배지 = 실시간 동기화 중', badge(page) == '실시간 동기화 중', badge(page))
        fc = page.evaluate("({ cfg: window.__fakeCloud.lastConfig, docId: window.__fakeCloud.lastDocId, writes: window.__fakeCloud.writes })")
        check('1) 내장 기본 설정으로 Firestore 연결', fc['cfg'] and fc['cfg'].get('projectId') == 'soso-home'
              and fc['cfg'].get('apiKey') == 'AIzaSyBX61AuRoYzcxHoy_eL0488TA9p4e5qMe4', fc['cfg'])
        check('1) 연결 문서 경로 = ledgers/' + DOC, fc['docId'] == DOC, fc['docId'])
        check('1) 빈 클라우드라 이 기기 기록을 올림', fc['writes'] == 1, fc['writes'])
        page.evaluate("document.getElementById('cloudSection').scrollIntoView({block:'center'})")
        page.wait_for_timeout(200)
        shots.append(shot(page, 'soso-cloud-default-connected.png'))
        check('1) 연결 후에도 공유 ID 표시가 깔끔(해시 없음)', '공유 ID test-home' in body_text(page), body_text(page)[-500:])
        check('1) 콘솔·페이지 오류 없음', not errors, errors[:3])
        ctx.close()

        # ---------------------------------------------- 2) 이미 연결된 상태에서 비밀번호 비우고 “다시 연결”
        ctx, page, errors = new_page(browser, base, state({
            'enabled': True, 'config': None, 'ledgerId': 'soso-home', 'docId': 'soso-home', 'pinHash': '', 'includeKeys': False
        }))
        page.wait_for_timeout(700)
        open_cloud(page)
        page.click('[data-action="cloud-connect"]')       # 비밀번호 칸은 비어 있음
        page.wait_for_timeout(900)
        cs = saved_cloud(page)
        check('2) 기존 docId 유지(비밀번호 다시 입력 불필요)', cs and cs.get('docId') == 'soso-home', cs)
        check('2) 상태 배지 = 실시간 동기화 중', badge(page) == '실시간 동기화 중', badge(page))
        check('2) 콘솔·페이지 오류 없음', not errors, errors[:3])
        ctx.close()

        # ---------------------------------------------- 3) 붙여넣은 설정이 기본값을 덮어쓰고, 지우면 기본값으로
        ctx, page, errors = new_page(browser, base, state({
            'enabled': False, 'config': None, 'ledgerId': 'soso-home', 'docId': '', 'pinHash': '', 'includeKeys': False
        }))
        open_cloud(page)
        page.fill('#cloudConfig', '{"apiKey":"AIzaDUMMYKEY9999","authDomain":"other.firebaseapp.com",'
                                 '"projectId":"other-home","appId":"1:99:web:99"}')
        page.click('[data-action="cloud-parse"]')
        page.wait_for_timeout(300)
        check('3) 붙여넣은 설정 저장 안내', '직접 넣은 설정 사용 중 · other-home' in body_text(page), body_text(page)[:400])
        page.click('[data-action="cloud-clear-config"]')
        page.wait_for_timeout(300)
        check('3) 지우면 기본 내장 안내로 돌아옴', '기본 내장됨 · soso-home' in body_text(page), body_text(page)[:400])
        check('3) 콘솔·페이지 오류 없음', not errors, errors[:3])
        ctx.close()

        # ---------------------------------------------- 4) 모바일 화면
        ctx, page, errors = new_page(browser, base, state({
            'enabled': False, 'config': None, 'ledgerId': 'soso-home', 'docId': '', 'pinHash': '', 'includeKeys': False
        }), width=390, height=844, mobile=True)
        open_cloud(page)
        check('4) 모바일에서도 기본 내장 안내', '기본 내장됨 · soso-home' in body_text(page))
        page.fill('#cloudLedger', DOC)
        page.click('[data-action="cloud-connect"]')
        page.wait_for_timeout(900)
        cs = saved_cloud(page)
        check('4) 모바일에서도 문서 ID로 연결', cs and cs.get('docId') == DOC, cs)
        shots.append(shot(page, 'soso-cloud-default-mobile.png'))
        check('4) 콘솔·페이지 오류 없음', not errors, errors[:3])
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
