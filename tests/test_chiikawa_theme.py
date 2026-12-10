#!/usr/bin/env python3
"""소소 가계부 · 치이카와 테마 화면 테스트 (v1.6.3)

실제 앱 화면으로 확인합니다.
  - 처음 여는 기기의 기본 테마는 그대로 민트(기존 사용자 테마가 바뀌지 않음)
  - 상단 테마 칩에 「치이카와」가 있고, 누르면 바로 치이카와 테마로 바뀜
  - 치이카와일 때 상단 로고가 치이카와 마스코트 이미지로 바뀌고(실제로 로드됨),
    화면 아래 삼총사 일러스트가 보임
  - 새로고침해도 치이카와 테마가 유지됨(localStorage 저장)
  - 설정 창의 테마 버튼에서도 전환되고, 민트로 되돌리면 이미지가 다시 숨음
  - 치이카와 이미지는 HTTP 200으로 받아지고 콘솔 오류가 없음

실행: python3 tests/test_chiikawa_theme.py
스크린샷: ../../downloads/soso-chiikawa-local-*.png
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


def shot(page, name, full=False):
    path = os.path.join(DOWNLOADS, name)
    page.screenshot(path=path, full_page=full)
    return path


def theme_of(page):
    return page.evaluate("document.body.dataset.theme")


def brand_sub(page):
    return page.evaluate("document.getElementById('brandSub').textContent")


def stored_theme(page):
    return page.evaluate(
        "(function(){try{var s=JSON.parse(localStorage.getItem('soso-ledger:data:v1')||'null');"
        "return s && s.theme;}catch(e){return 'ERR ' + e;}})()"
    )


def img_state(page, selector):
    return page.evaluate(
        """(function(sel){
             var el = document.querySelector(sel);
             if (!el) return null;
             var r = el.getBoundingClientRect();
             var cs = getComputedStyle(el);
             return {
               found: true,
               visible: !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length) && cs.visibility !== 'hidden' && cs.display !== 'none',
               display: cs.display,
               naturalWidth: el.naturalWidth || 0,
               complete: !!el.complete,
               src: el.currentSrc || el.src,
               w: Math.round(r.width), h: Math.round(r.height)
             };
           })(%s)""" % json.dumps(selector)
    )


def main():
    from playwright.sync_api import sync_playwright
    srv, port = serve()
    base = 'http://127.0.0.1:%d/index.html' % port

    with sync_playwright() as p:
        browser = p.chromium.launch(args=['--no-sandbox'])
        ctx = browser.new_context(viewport={'width': 1440, 'height': 950}, device_scale_factor=1,
                                 locale='ko-KR', timezone_id='Asia/Seoul', service_workers='block')
        page = ctx.new_page()
        errors, responses = [], []
        page.on('console', lambda m: errors.append('[console.error] ' + m.text) if m.type == 'error' else None)
        page.on('pageerror', lambda e: errors.append('[pageerror] ' + str(e)))
        page.on('response', lambda r: responses.append((r.url, r.status)) if 'chiikawa' in r.url else None)
        # 클라우드(Firestore) 접속은 이 테스트와 무관하므로 막아 둡니다(실제 문서 보호).
        page.route('**/*', lambda route: route.abort()
                   if ('firestore.googleapis.com' in route.request.url or 'gstatic.com' in route.request.url)
                   else route.continue_())

        page.goto(base, wait_until='load')
        page.wait_for_timeout(500)

        # ---------------------------------------------------- 1) 기본은 민트 그대로
        check('1) 처음 여는 기기의 기본 테마는 민트', theme_of(page) == 'mint', theme_of(page))
        check('1) 민트일 때 로고는 기존 SVG', img_state(page, '.logo svg')['visible']
              and not img_state(page, '.logo .chiikawa-logo-img')['visible'])
        check('1) 민트일 때 삼총사 일러스트 숨김', not img_state(page, '.chiikawa-peek')['visible'])
        dots = page.evaluate("""Array.from(document.querySelectorAll('.theme-switch .theme-dot'))
                                   .map(function(b){return b.getAttribute('data-value') + ':' + b.textContent.trim();})""")
        check('1) 상단 테마 칩 4개(Mint·Gray·Pink·치이카와)',
              dots == ['mint:Mint', 'gray:Gray', 'pink:Pink', 'chiikawa:치이카와'], dots)

        # ---------------------------------------------------- 2) 치이카와 선택
        page.click('.theme-switch .theme-dot[data-value="chiikawa"]')
        page.wait_for_timeout(450)
        check('2) 누르면 바로 치이카와 테마', theme_of(page) == 'chiikawa', theme_of(page))
        check('2) 상단 제목이 “치이카와 · 우리 집 살림”', '치이카와' in brand_sub(page), brand_sub(page))
        logo = img_state(page, '.logo .chiikawa-logo-img')
        check('2) 상단 로고가 치이카와 마스코트 이미지로 바뀜',
              logo['visible'] and logo['naturalWidth'] > 0 and 'chiikawa_mascot.png' in logo['src'], logo)
        check('2) 그때 기존 SVG 로고는 숨김', not img_state(page, '.logo svg')['visible'])
        peek = img_state(page, '.chiikawa-peek img')
        check('2) 화면 아래 삼총사 일러스트 표시',
              peek['visible'] and peek['naturalWidth'] > 0 and 'chiikawa_friends.png' in peek['src']
              and peek['w'] > 150, peek)
        bg = page.evaluate("getComputedStyle(document.body).backgroundColor")
        check('2) 크림 바탕(#fff9f5)', bg == 'rgb(255, 249, 245)', bg)
        pressed = page.evaluate("""Array.from(document.querySelectorAll('.theme-switch .theme-dot'))
                                     .map(function(b){return b.getAttribute('data-value') + '=' + b.getAttribute('aria-pressed');})""")
        check('2) 선택 표시(aria-pressed)가 치이카와로', 'chiikawa=true' in pressed and 'mint=false' in pressed, pressed)
        check('2) 테마가 저장됨(localStorage)', stored_theme(page) == 'chiikawa', stored_theme(page))
        shots = [shot(page, 'soso-chiikawa-local-pc-1440.png', full=True)]

        # ---------------------------------------------------- 3) 새로고침 후 유지
        page.reload(wait_until='load')
        page.wait_for_timeout(700)
        check('3) 새로고침해도 치이카와 유지', theme_of(page) == 'chiikawa', theme_of(page))
        check('3) 새로고침 후에도 로고 이미지 로드', img_state(page, '.logo .chiikawa-logo-img')['naturalWidth'] > 0)
        check('3) 새로고침 후에도 삼총사 일러스트 표시', img_state(page, '.chiikawa-peek')['visible'])
        check('3) 새로고침 후 제목도 치이카와', '치이카와' in brand_sub(page), brand_sub(page))

        # ---------------------------------------------------- 4) 설정 창에서 전환
        page.click('[data-action="open-settings"]')
        page.wait_for_timeout(400)
        sdots = page.evaluate("""Array.from(document.querySelectorAll('#modalRoot [data-action="theme"]'))
                                    .map(function(b){return b.getAttribute('data-value');})""")
        check('4) 설정 창 테마 목록에 치이카와', 'chiikawa' in sdots and len(sdots) >= 4, sdots)
        page.click('#modalRoot [data-action="theme"][data-value="mint"]')
        page.wait_for_timeout(350)
        check('4) 설정에서 민트로 되돌리면 즉시 반영', theme_of(page) == 'mint', theme_of(page))
        check('4) 민트로 돌아가면 로고 SVG 복귀', img_state(page, '.logo svg')['visible']
              and not img_state(page, '.logo .chiikawa-logo-img')['visible'])
        check('4) 민트로 돌아가면 삼총사 숨김', not img_state(page, '.chiikawa-peek')['visible'])
        page.click('#modalRoot [data-action="theme"][data-value="chiikawa"]')
        page.wait_for_timeout(350)
        check('4) 설정에서 다시 치이카와 선택', theme_of(page) == 'chiikawa' and stored_theme(page) == 'chiikawa')
        page.evaluate("document.getElementById('modalRoot').innerHTML = ''")
        page.wait_for_timeout(200)
        shots.append(shot(page, 'soso-chiikawa-local-settings.png'))

        # ---------------------------------------------------- 5) 이미지 응답·오류
        img_res = [(u.split('/')[-1], s) for u, s in responses]
        mascot = [s for n, s in img_res if 'mascot' in n]
        friends = [s for n, s in img_res if 'friends' in n]
        check('5) 마스코트 이미지 HTTP 200', mascot and all(s == 200 for s in mascot), img_res)
        check('5) 삼총사 이미지 HTTP 200', friends and all(s == 200 for s in friends), img_res)
        check('5) 콘솔·페이지 오류 없음', not errors, errors[:3])

        # ---------------------------------------------------- 6) 모바일 폭에서도 표시
        ctx2 = browser.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2,
                                   is_mobile=True, has_touch=True, locale='ko-KR',
                                   timezone_id='Asia/Seoul', service_workers='block')
        page2 = ctx2.new_page()
        errors2 = []
        page2.on('pageerror', lambda e: errors2.append(str(e)))
        page2.route('**/*', lambda route: route.abort()
                    if ('firestore.googleapis.com' in route.request.url or 'gstatic.com' in route.request.url)
                    else route.continue_())
        page2.goto(base, wait_until='load')
        page2.wait_for_timeout(400)
        page2.click('.theme-switch .theme-dot[data-value="chiikawa"]')
        page2.wait_for_timeout(450)
        peek2 = img_state(page2, '.chiikawa-peek img')
        check('6) 모바일에서도 삼총사 일러스트 보임', peek2['visible'] and peek2['naturalWidth'] > 0 and peek2['w'] <= 300, peek2)
        check('6) 모바일에서 로고 이미지 로드', img_state(page2, '.logo .chiikawa-logo-img')['naturalWidth'] > 0)
        shots.append(shot(page2, 'soso-chiikawa-local-mobile.png', full=True))
        check('6) 모바일 오류 없음', not errors2, errors2[:2])
        ctx2.close()

        ctx.close()
        browser.close()

    srv.shutdown()
    total = len(R)
    ok = sum(1 for r in R if r[0])
    print('-' * 60)
    print(f'{ok} passed, {total - ok} failed, {total} total')
    print('스크린샷:', ', '.join(shots))
    return 0 if ok == total else 1


if __name__ == '__main__':
    sys.exit(main())
