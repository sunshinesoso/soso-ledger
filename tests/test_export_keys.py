#!/usr/bin/env python3
"""소소 가계부 · JSON 내보내기에서 API 키 빼기 (v1.7.6)

실제 앱 화면(Playwright)으로 확인합니다.
  - 설정의 데이터 백업 안내에 “내보낸 JSON에는 API 키가 들어가지 않습니다”가 보인다
  - ⬇ JSON 내보내기로 받은 파일의 settings.geminiKey·settings.cloud.config.apiKey 가 빈 값이고,
    파일 어디에도 가짜로 심어 둔 키 문자열이 없다
  - 내보낸 뒤에도 이 브라우저에 저장된 키는 그대로다(영수증 AI·클라우드 연결이 끊기지 않음)
  - 기록(내역·고정지출·통장·카테고리)은 예전처럼 파일에 담긴다
  - 그 파일을 ⬆ 불러오기 하면 Gemini 키 칸이 이 기기의 키로 그대로 채워지고 기록도 복원된다
  - 키가 들어 있던 예전 파일을 불러오면 그 파일의 키를 쓴다
  - 폰(390px)에서도 설정 화면 안내·버튼이 가로로 넘치지 않는다

가짜 키만 씁니다(실제 Gemini 키 아님). Firestore 로는 요청이 나가지 않습니다.
실행: python3 tests/test_export_keys.py
스크린샷: ../../downloads/soso-export-keys-*.png
"""
import functools
import http.server
import json
import os
import socketserver
import sys
import tempfile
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

from playwright.sync_api import sync_playwright  # noqa: E402

R = []

FAKE_GEMINI = 'AIzaSyTEST-fake-gemini-key-0001'
FAKE_FIREBASE = 'TEST-fake-firebase-api-key-0002'
LEGACY_GEMINI = 'AIzaSyTEST-legacy-gemini-key-0003'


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


def seed_state(gemini=FAKE_GEMINI, firebase=FAKE_FIREBASE):
    """키가 들어 있는 가계부 기록 (클라우드는 연결 정보만 있고 요청은 막아 둡니다)"""
    return {
        'version': 1,
        'theme': 'chiikawa',
        'settings': {
            'geminiKey': gemini, 'aiProvider': 'gemini', 'geminiModel': 'gemini-3.5-flash-lite',
            'ollamaUrl': 'http://localhost:11434', 'ollamaModel': 'qwen2.5vl:7b',
            'defaultMethod': '국민카드', 'defaultSalary': 5000000,
            'lock': {'enabled': False, 'pinHash': '', 'setAt': 0},
            'cloud': {
                'enabled': False,
                'config': {'apiKey': firebase, 'projectId': 'soso-test-proj', 'appId': '1:2:web:3'},
                'ledgerId': 'soso-home', 'docId': 'doc-test', 'pinHash': '', 'includeKeys': True
            }
        },
        'months': {
            '2026-12': {
                'ym': '2026-12', 'salary': 5000000,
                'fixedGroups': [{
                    'id': 'g1', 'name': '구독', 'items': [
                        {'id': 'i1', 'name': '유튜브 프리미엄', 'expected': 14900, 'actual': 14900,
                         'category': '구독', 'kind': 'fixed', 'day': 12}
                    ]
                }],
                'txs': [{'id': 't-1', 'date': '2026-12-03', 'type': 'expense', 'category': '식비',
                         'memo': '내보내기 테스트 장보기', 'amount': 12000, 'method': '국민카드',
                         'source': 'manual'}],
                'assets': {'deposit': 0, 'savings': 0, 'invest': 0, 'debt': 0}
            }
        },
        'accounts': [{'id': 'acc-a', 'name': '생활비 통장', 'kind': 'bank', 'opening': 1000000, 'entries': []}]
    }


def new_ctx(browser, base, state=None, width=1440, height=950, mobile=False):
    ctx = browser.new_context(
        viewport={'width': width, 'height': height},
        device_scale_factor=1, is_mobile=mobile, has_touch=mobile,
        service_workers='block', locale='ko-KR', timezone_id='Asia/Seoul',
        accept_downloads=True
    )
    ctx.route('**firestore.googleapis.com/**', lambda r: r.abort())
    ctx.route('**identitytoolkit.googleapis.com/**', lambda r: r.abort())
    page = ctx.new_page()
    errors = []
    page.on('console', lambda m: errors.append('[console.error] ' + m.text) if m.type == 'error' else None)
    page.on('pageerror', lambda e: errors.append('[pageerror] ' + str(e)))
    if state is not None:
        page.add_init_script(
            "try { if (!localStorage.getItem('soso-ledger:data:v1')) "
            "localStorage.setItem('soso-ledger:data:v1', %s); } catch (e) {}"
            % json.dumps(json.dumps(state, ensure_ascii=False))
        )
    return ctx, page, errors


def body_text(page):
    return page.evaluate("document.body.innerText")


def shot(page, name):
    path = os.path.join(DOWNLOADS, name)
    page.screenshot(path=path)
    return path


def stored_state(page):
    raw = page.evaluate("localStorage.getItem('soso-ledger:data:v1')")
    return json.loads(raw) if raw else None


def open_settings(page):
    page.click('[data-action="open-settings"]')
    page.wait_for_timeout(400)


def export_file(page, tmpdir, tag):
    """설정의 ⬇ JSON 내보내기를 눌러 실제로 받은 파일을 읽습니다."""
    with page.expect_download() as dl:
        page.click('[data-action="export-json"]')
    d = dl.value
    path = os.path.join(tmpdir, 'export-%s.json' % tag)
    d.save_as(path)
    with open(path, encoding='utf-8') as f:
        text = f.read()
    return path, text


def import_file(page, path):
    """⬆ 불러오기 — 파일 선택 창에 파일을 넣고 확인 대화상자를 수락합니다."""
    page.once('dialog', lambda d: d.accept())
    page.set_input_files('#importFile', path)
    page.wait_for_timeout(900)


def main():
    srv, port = serve()
    base = 'http://127.0.0.1:%d/index.html' % port
    tmpdir = tempfile.mkdtemp(prefix='soso-export-')
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(args=['--no-sandbox'])

            # ---------------------------------------------- 1) 내보내기 — 키가 파일에 없음
            ctx, page, errors = new_ctx(browser, base, seed_state())
            page.goto(base, wait_until='load')
            page.wait_for_timeout(800)
            check('1) 가계부가 열림', '2026년 12월' in body_text(page), body_text(page)[:120])
            open_settings(page)
            check('1) 설정에 데이터 백업 안내', '내보낸 JSON에는' in body_text(page) and 'API 키가 들어가지 않습니다' in body_text(page),
                  body_text(page)[-400:])
            page.evaluate("""document.querySelector('[data-action="export-json"]').scrollIntoView({block:'center'})""")
            page.wait_for_timeout(250)
            shot(page, 'soso-export-keys-01-settings.png')

            path, text = export_file(page, tmpdir, 'one')
            data = json.loads(text)
            check('1) 받은 파일 이름이 백업 JSON', os.path.basename(path).startswith('export-one.json'))
            check('1) 파일의 Gemini 키 칸이 빈 값', data.get('settings', {}).get('geminiKey') == '',
                  data.get('settings', {}).get('geminiKey'))
            check('1) 파일의 클라우드 apiKey 칸이 빈 값',
                  data.get('settings', {}).get('cloud', {}).get('config', {}).get('apiKey') == '',
                  data.get('settings', {}).get('cloud', {}).get('config'))
            check('1) 파일 어디에도 Gemini 키 문자열 없음', FAKE_GEMINI not in text)
            check('1) 파일 어디에도 클라우드 API 키 문자열 없음', FAKE_FIREBASE not in text)
            check('1) 내역·고정지출·통장은 파일에 그대로',
                  data['months']['2026-12']['txs'][0]['amount'] == 12000
                  and data['months']['2026-12']['fixedGroups'][0]['items'][0]['actual'] == 14900
                  and data['accounts'][0]['name'] == '생활비 통장')
            check('1) 클라우드의 나머지 설정은 남음',
                  data['settings']['cloud']['config'].get('projectId') == 'soso-test-proj'
                  and data['settings']['cloud'].get('ledgerId') == 'soso-home')

            after = stored_state(page)
            check('1) 내보낸 뒤 이 브라우저의 Gemini 키는 그대로', after['settings']['geminiKey'] == FAKE_GEMINI)
            check('1) 내보낸 뒤 클라우드 apiKey 도 그대로', after['settings']['cloud']['config']['apiKey'] == FAKE_FIREBASE)
            check('1) 키 입력칸에 이 기기 키가 그대로', page.input_value('#setGeminiKey') == FAKE_GEMINI)
            check('1) 저장 파일 안내 토스트', '백업 파일을 저장했습니다' in body_text(page), body_text(page)[-300:])
            check('1) 콘솔·페이지 오류 없음', not errors, errors[:3])
            ctx.close()

            # ---------------------------------------------- 2) 새 파일 불러오기 — 이 기기 키 유지 + 기록 복원
            ctx, page, errors = new_ctx(browser, base, seed_state())
            page.goto(base, wait_until='load')
            page.wait_for_timeout(800)
            open_settings(page)
            # 빈 키 파일을 불러오기 전에 화면의 기록을 지워, 복원이 실제로 일어나는지 봅니다.
            page.evaluate("""() => {
                const d = JSON.parse(localStorage.getItem('soso-ledger:data:v1'));
                d.months = {}; d.accounts = [];
                localStorage.setItem('soso-ledger:data:v1', JSON.stringify(d));
            }""")
            page.reload(wait_until='load')
            page.wait_for_timeout(800)
            open_settings(page)
            check('2) 불러오기 전에는 기록이 비어 있음', '내보내기 테스트 장보기' not in body_text(page))
            check('2) 불러오기 전 Gemini 키는 이 기기 값', page.input_value('#setGeminiKey') == FAKE_GEMINI)

            import_file(page, path)
            check('2) 불러왔다고 알림', '백업을 불러왔습니다' in body_text(page), body_text(page)[-300:])
            check('2) 내역 복원', '내보내기 테스트 장보기' in body_text(page), body_text(page)[:300])
            check('2) 통장 복원', (stored_state(page).get('accounts') or [{}])[0].get('name') == '생활비 통장',
                  (stored_state(page).get('accounts') or [])[:1])
            open_settings(page)
            check('2) 불러온 뒤에도 Gemini 키가 그대로 남아 있음', page.input_value('#setGeminiKey') == FAKE_GEMINI,
                  page.input_value('#setGeminiKey'))
            st = stored_state(page)
            check('2) 저장소의 키도 그대로', st['settings']['geminiKey'] == FAKE_GEMINI)
            check('2) 저장소의 클라우드 apiKey 도 그대로', st['settings']['cloud']['config']['apiKey'] == FAKE_FIREBASE)
            check('2) 다른 설정(기본 월급·테마)도 복원', st['settings']['defaultSalary'] == 5000000 and st['theme'] == 'chiikawa')
            shot(page, 'soso-export-keys-02-imported.png')
            check('2) 콘솔·페이지 오류 없음', not errors, errors[:3])
            ctx.close()

            # ---------------------------------------------- 3) 키가 든 예전 파일 — 그 파일의 키를 씀
            legacy = json.loads(text)
            legacy['settings']['geminiKey'] = LEGACY_GEMINI
            legacy_path = os.path.join(tmpdir, 'legacy.json')
            with open(legacy_path, 'w', encoding='utf-8') as f:
                json.dump(legacy, f, ensure_ascii=False)

            ctx, page, errors = new_ctx(browser, base, seed_state())
            page.goto(base, wait_until='load')
            page.wait_for_timeout(800)
            open_settings(page)
            import_file(page, legacy_path)
            open_settings(page)
            check('3) 예전 파일의 Gemini 키를 씀', page.input_value('#setGeminiKey') == LEGACY_GEMINI,
                  page.input_value('#setGeminiKey'))
            st3 = stored_state(page)
            check('3) 저장소에도 예전 파일의 키', st3['settings']['geminiKey'] == LEGACY_GEMINI)
            check('3) 콘솔·페이지 오류 없음', not errors, errors[:3])
            ctx.close()

            # ---------------------------------------------- 4) 폰 화면 — 안내·버튼이 넘치지 않음
            ctx, page, errors = new_ctx(browser, base, seed_state(), width=390, height=844, mobile=True)
            page.goto(base, wait_until='load')
            page.wait_for_timeout(800)
            open_settings(page)
            check('4) 폰에서도 백업 안내가 보임', 'API 키가 들어가지 않습니다' in body_text(page))
            over = page.evaluate("""() => {
                const m = document.querySelector('#modalRoot');
                const bad = [];
                m.querySelectorAll('p, button, .inline-actions').forEach(el => {
                    const r = el.getBoundingClientRect();
                    if (r.right > document.documentElement.clientWidth + 1) bad.push(el.tagName + ':' + Math.round(r.right));
                });
                return bad;
            }""")
            check('4) 폰에서 가로 넘침 없음', not over, over[:4])
            page.evaluate("""document.querySelector('[data-action="export-json"]').scrollIntoView({block:'center'})""")
            page.wait_for_timeout(250)
            shot(page, 'soso-export-keys-03-mobile.png')
            check('4) 콘솔·페이지 오류 없음', not errors, errors[:3])
            ctx.close()

            browser.close()
    finally:
        srv.shutdown()

    passed = sum(1 for r in R if r[0])
    failed = len(R) - passed
    print('-' * 60)
    print('%d passed, %d failed, %d total' % (passed, failed, len(R)))
    print('스크린샷:')
    for f in sorted(os.listdir(DOWNLOADS)):
        if f.startswith('soso-export-keys-'):
            print('  ' + os.path.join(DOWNLOADS, f))
    return 0 if failed == 0 else 1


if __name__ == '__main__':
    sys.exit(main())
