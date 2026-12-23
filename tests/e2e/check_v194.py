#!/usr/bin/env python3
"""소소 가계부 v1.9.4 화면(E2E) 검사 — 카드별 접기/펼치기 + 할부 모아보기 접기·합계.

  - 카드 탭: 카드마다 기본 접힘(.acc-collapsed), 헤더(.acc-head)에 카드명·카드 배지·출금 통장·결제일·
    이번 달 결제 예정 금액·결제 예정일·화살표(▾)가 한눈에 보이고 aria-expanded=false
  - 헤더를 누르면 그 카드만 펼쳐짐(▴, 기존 청구서 내역 그대로) → 다시 누르면 접힘
  - `모두 펼치기`/`모두 접기`(card-toggle-all) 버튼(.acc-toolbar)으로 카드만 한꺼번에 접고 펼침
  - 통장 탭의 acc-toggle-all·통장 접힘 상태와 서로 간섭하지 않음
  - 할부 모아보기: 기본 접힘(ui.instOpen=false), 헤더 버튼(inst-toggle)으로 펼침/접힘.
    접혀 있어도 합계 요약(진행 중 N건·월 합계·남은 할부 총액)이 보이고, 펼쳤을 때만 개별 .inst-item
  - 진행 중인 할부가 없으면 요약 박스·토글 없이 빈 안내만
  - 설정에 버전 1.9.4 · 데스크톱(1280×800)·모바일(390×844) 가로 넘침 없음 · 콘솔/페이지 오류 0건
  - 스크린샷은 tests/e2e/shots/ 에 저장

실행:
    python3 tests/e2e/check_v194.py            # 로컬 파일을 띄워 검사
    python3 tests/e2e/check_v194.py --live     # 배포된 GitHub Pages 검사
"""
import json
import os
import sys
import threading
from functools import partial
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler

LIBS = '/workspace/libs/usr/lib/x86_64-linux-gnu'
if os.path.isdir(LIBS) and LIBS not in os.environ.get('LD_LIBRARY_PATH', ''):
    _env = dict(os.environ)
    _env['LD_LIBRARY_PATH'] = LIBS + (':' + _env['LD_LIBRARY_PATH'] if _env.get('LD_LIBRARY_PATH') else '')
    os.execve(sys.executable, [sys.executable] + sys.argv, _env)

from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
SHOTS = os.path.join(HERE, 'shots')
PORT = 8774
LIVE = '--live' in sys.argv
BASE = 'https://sunshinesoso.github.io/soso-ledger/' if LIVE else f'http://127.0.0.1:{PORT}/'
CHROME = os.environ.get('PLAYWRIGHT_CHROMIUM') or None
DATA_KEY = 'soso-ledger:data:v1'

os.makedirs(SHOTS, exist_ok=True)
fails = []


def check(name, cond, detail=''):
    print(('  ok   ' if cond else '  FAIL ') + name + ('' if cond else '  →  ' + str(detail)))
    if not cond:
        fails.append(name)


class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, fmt, *args):
        pass


def serve():
    httpd = ThreadingHTTPServer(('127.0.0.1', PORT), partial(QuietHandler, directory=ROOT))
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd


def launch(p):
    if CHROME:
        return p.chromium.launch(executable_path=CHROME, args=['--no-sandbox'])
    try:
        return p.chromium.launch()
    except Exception:
        return p.chromium.launch(args=['--no-sandbox'])


def shot(page, name, full=False):
    page.screenshot(path=os.path.join(SHOTS, name), full_page=full)


def norm(text):
    return ' '.join(str(text).split())


def plain_tx(iid, date, amount, method, memo='일반 지출'):
    return {'id': iid, 'date': date, 'type': 'expense', 'category': '식비', 'memo': memo,
            'amount': amount, 'method': method}


def inst_tx(iid, date, n, of, amount, method, name, gid, category='생필품'):
    return {'id': iid, 'date': date, 'type': 'expense', 'category': category, 'memo': name,
            'amount': amount, 'method': method,
            'inst': {'id': gid, 'n': n, 'of': of, 'total': amount * of}}


def seed_state(with_inst=True):
    months = {}

    def add(ym, *items):
        m = months.setdefault(ym, {'ym': ym, 'salary': 0, 'fixedGroups': [], 'txs': [],
                                   'assets': {'deposit': 0, 'savings': 0, 'invest': 0, 'debt': 0}})
        m['txs'].extend(items)

    # 2026년 11월 사용분 → 2026년 12월 결제 예정: 국민 520,000 / 신한 480,000 / 롯데 420,000
    add('2026-11',
        plain_tx('nov-kb', '2026-11-10', 465000, '국민카드', '11월 마트'),
        plain_tx('nov-sh', '2026-11-12', 480000, '신한카드', '11월 학원·장보기'),
        plain_tx('nov-lt', '2026-11-14', 320000, '롯데카드', '11월 생활용품'))

    if with_inst:
        # 의류 할부 (국민카드 · 6회 · 월 55,000) — 10월 1회차 … 3월 6회차, 12월은 3/6회차
        clothes = ['2026-10', '2026-11', '2026-12', '2027-01', '2027-02', '2027-03']
        for i, ym in enumerate(clothes, 1):
            add(ym, inst_tx('inst-cloth-%d' % i, ym + '-15', i, 6, 55000, '국민카드', '의류 할부', 'inst-cloth'))
        # 가전 할부 (롯데카드 · 6회 · 월 100,000) — 11월 1회차 … 4월 6회차, 12월은 2/6회차
        home = ['2026-11', '2026-12', '2027-01', '2027-02', '2027-03', '2027-04']
        for i, ym in enumerate(home, 1):
            add(ym, inst_tx('inst-home-%d' % i, ym + '-05', i, 6, 100000, '롯데카드', '가전 할부', 'inst-home'))
        # 학원비 할부 (신한카드 · 6회 · 월 30,000) — 12월 1회차 … 5월 6회차, 12월은 1/6회차
        school = ['2026-12', '2027-01', '2027-02', '2027-03', '2027-04', '2027-05']
        for i, ym in enumerate(school, 1):
            add(ym, inst_tx('inst-school-%d' % i, ym + '-08', i, 6, 30000, '신한카드', '학원비 할부', 'inst-school', '교육'))

    return {
        'version': 1,
        'theme': 'chiikawa',
        'settings': {
            'defaultMethod': '국민카드',
            'expenseCategories': ['식비', '생필품', '교통', '교육', '기타'],
            'incomeCategories': ['급여', '부수입', '기타수입'],
            'cardBillingDays': {'국민카드': 14, '신한카드': 25, '롯데카드': 20, '현대카드': None},
            'cloud': {'enabled': False, 'config': None, 'ledgerId': 'soso-home',
                      'docId': '', 'pinHash': '', 'includeKeys': False}
        },
        'months': months,
        'accounts': [
            {'id': 'bank-seongtae', 'name': '성태 카드 통장', 'kind': 'bank', 'opening': 2000000, 'entries': []},
            {'id': 'bank-nayeong', 'name': '나영이카드+학원비', 'kind': 'bank', 'opening': 1500000, 'entries': []},
            {'id': 'card-kb', 'name': '국민카드', 'kind': 'card', 'opening': 0, 'entries': [],
             'linkedBankId': 'bank-seongtae'},
            {'id': 'card-sh', 'name': '신한카드', 'kind': 'card', 'opening': 0, 'entries': [],
             'linkedBankId': 'bank-nayeong'},
            {'id': 'card-lt', 'name': '롯데카드', 'kind': 'card', 'opening': 0, 'entries': [],
             'linkedBankId': 'bank-nayeong'}
        ]
    }


def init_script(seed):
    return """
(function () {
  try {
    if (!localStorage.getItem('%s')) localStorage.setItem('%s', %s);
  } catch (e) {}
})();
""" % (DATA_KEY, DATA_KEY, json.dumps(json.dumps(seed, ensure_ascii=False)))


def new_page(browser, seed, width, height, mobile=False):
    ctx = browser.new_context(viewport={'width': width, 'height': height}, locale='ko-KR',
                              is_mobile=mobile, has_touch=mobile)
    page = ctx.new_page()
    errs = []
    page.on('console', lambda m: errs.append('console: ' + m.text) if m.type == 'error' else None)
    page.on('pageerror', lambda e: errs.append('pageerror: ' + str(e)))
    page.on('dialog', lambda d: d.accept())
    page.add_init_script(script=init_script(seed))
    page.goto(BASE, wait_until='networkidle')
    page.wait_for_timeout(800)
    return ctx, page, errs


def no_overflow(page):
    return page.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth') <= 1


def card_by_name(page, name):
    return page.locator('.acc-card-bill').filter(has=page.locator('.acc-name', has_text=name)).first


def desktop(browser):
    print('\n[데스크톱 1280×800]')
    ctx, page, errs = new_page(browser, seed_state(), 1280, 800)

    page.click('.tab[data-tab="card"]')
    page.wait_for_timeout(400)

    # ---------------------------------------------------------- 기본: 카드 3장 모두 접힘
    cards = page.locator('.acc-card-bill')
    check('카드 탭: 카드 3장', cards.count() == 3, cards.count())
    check('카드 탭: 카드 모두 기본 접힘', page.locator('.acc-card-bill.acc-collapsed').count() == 3,
          page.locator('.acc-card-bill.acc-collapsed').count())
    check('카드 탭: 헤더(.acc-head) 3개 · role=button · aria-expanded=false',
          page.locator('.acc-card-bill .acc-head').count() == 3 and
          page.eval_on_selector_all('.acc-card-bill .acc-head',
                                    'els => els.every(e => e.getAttribute("role") === "button" && e.getAttribute("tabindex") === "0" && e.getAttribute("aria-expanded") === "false")'))
    check('카드 탭: 접힌 상태엔 청구서 내역(.bill-box·.bill-lines) 없음',
          page.locator('.acc-card-bill .bill-box').count() == 0 and
          page.locator('.acc-card-bill .bill-lines').count() == 0)

    kb = card_by_name(page, '국민카드')
    kb_text = norm(kb.inner_text())
    check('접힌 국민카드: 카드 배지·이름·출금 통장·결제일',
          '카드' in kb_text and '국민카드' in kb_text and
          '출금 통장: 성태 카드 통장' in kb_text and '결제일 14일' in kb_text, kb_text)
    check('접힌 국민카드: 이번 달 결제 예정 -520,000원 · 12월 14일 결제 예정',
          '-520,000원' in kb_text and '12월 14일 결제 예정' in kb_text, kb_text)
    check('접힌 국민카드: 펼치기 화살표 ▾', kb.locator('.acc-chev').inner_text().strip() == '▾',
          kb.locator('.acc-chev').inner_text())
    check('접힌 신한카드: -480,000원 · 12월 25일 결제 예정',
          '-480,000원' in norm(card_by_name(page, '신한카드').inner_text()) and
          '12월 25일 결제 예정' in norm(card_by_name(page, '신한카드').inner_text()))
    check('접힌 롯데카드: -420,000원 · 12월 20일 결제 예정',
          '-420,000원' in norm(card_by_name(page, '롯데카드').inner_text()) and
          '12월 20일 결제 예정' in norm(card_by_name(page, '롯데카드').inner_text()))
    check('카드 카드마다 드래그 손잡이(.acc-grip) 유지', page.locator('.acc-card-bill .acc-grip').count() == 3,
          page.locator('.acc-card-bill .acc-grip').count())

    # ---------------------------------------------------------- 툴바
    tb = page.locator('.acc-toolbar.card-toolbar')
    check('카드 그리드 위 툴바(.acc-toolbar) · 안내 + 모두 펼치기',
          tb.count() == 1 and '카드별 내역' in tb.inner_text() and
          tb.locator('[data-action="card-toggle-all"]').inner_text().strip() == '모두 펼치기',
          tb.inner_text() if tb.count() else '')
    check('카드 탭에 통장용 acc-toggle-all 은 없음', page.locator('[data-action="acc-toggle-all"]').count() == 0)

    shot(page, 'v194_desktop_collapsed.png', full=True)

    # ---------------------------------------------------------- 카드 한 장 펼치기/접기
    kb.locator('.acc-head').click()
    page.wait_for_timeout(300)
    check('국민카드 헤더 클릭 → 그 카드만 펼침(1 펼침 · 2 접힘)',
          page.locator('.acc-card-bill.acc-collapsed').count() == 2 and
          card_by_name(page, '국민카드').locator('.acc-head').get_attribute('aria-expanded') == 'true')
    check('펼친 국민카드: 화살표 ▴', card_by_name(page, '국민카드').locator('.acc-chev').inner_text().strip() == '▴',
          card_by_name(page, '국민카드').locator('.acc-chev').inner_text())
    kb_open = card_by_name(page, '국민카드')
    kb_open_text = norm(kb_open.inner_text())
    check('펼친 국민카드: 기존 청구서 내역 그대로',
          '11월 사용액 (11.01 ~ 11.30)' in kb_open_text and
          '일반 지출 520,000원 + 고정지출 0원' in kb_open_text and
          '합계 520,000원' in kb_open_text and
          '선결제' in kb_open_text and '청구할인 · 보정' in kb_open_text and
          '최종 출금 예정액' in kb_open_text and '520,000원' in kb_open_text and
          '12월 누적 사용 55,000원' in kb_open_text and
          '(다음 달 1월 14일 청구 예정)' in kb_open_text, kb_open_text)
    check('펼친 국민카드: 선결제·청구할인·수정·삭제 버튼 유지',
          kb_open.locator('[data-action="card-prepay"]').count() == 1 and
          kb_open.locator('[data-action="card-adj-open"]').count() == 1 and
          kb_open.locator('[data-action="edit-account"]').count() == 1 and
          kb_open.locator('[data-action="del-account"]').count() == 1)
    check('펼친 카드 1장일 때 툴바는 아직 모두 펼치기',
          page.locator('[data-action="card-toggle-all"]').inner_text().strip() == '모두 펼치기')
    shot(page, 'v194_desktop_one_open.png', full=True)

    card_by_name(page, '국민카드').locator('.acc-head').click()
    page.wait_for_timeout(300)
    check('국민카드 헤더 다시 클릭 → 접힘', page.locator('.acc-card-bill.acc-collapsed').count() == 3 and
          page.locator('.acc-card-bill .bill-box').count() == 0)

    # ---------------------------------------------------------- 모두 펼치기 / 모두 접기
    page.click('[data-action="card-toggle-all"]')
    page.wait_for_timeout(300)
    check('모두 펼치기 → 카드 3장 모두 펼침 · 라벨 모두 접기',
          page.locator('.acc-card-bill.acc-collapsed').count() == 0 and
          page.locator('.acc-card-bill .bill-box').count() == 3 and
          page.locator('[data-action="card-toggle-all"]').inner_text().strip() == '모두 접기')
    check('모두 펼친 카드: aria-expanded=true · 화살표 ▴',
          page.eval_on_selector_all('.acc-card-bill .acc-head', 'els => els.every(e => e.getAttribute("aria-expanded") === "true")') and
          page.eval_on_selector_all('.acc-card-bill .acc-chev', 'els => els.every(e => e.textContent.trim() === "▴")'))
    shot(page, 'v194_desktop_expanded.png', full=True)

    card_by_name(page, '신한카드').locator('.acc-head').click()
    page.wait_for_timeout(300)
    check('한 장만 접으면 라벨이 모두 펼치기로 돌아옴',
          page.locator('.acc-card-bill.acc-collapsed').count() == 1 and
          page.locator('[data-action="card-toggle-all"]').inner_text().strip() == '모두 펼치기')
    page.click('[data-action="card-toggle-all"]')
    page.wait_for_timeout(300)
    check('한 장 접힌 상태에서 모두 펼치기 → 다시 3장 펼침',
          page.locator('.acc-card-bill.acc-collapsed').count() == 0)
    page.click('[data-action="card-toggle-all"]')
    page.wait_for_timeout(300)
    check('모두 접기 → 카드 3장 모두 접힘 · 라벨 모두 펼치기',
          page.locator('.acc-card-bill.acc-collapsed').count() == 3 and
          page.locator('[data-action="card-toggle-all"]').inner_text().strip() == '모두 펼치기')

    # ---------------------------------------------------------- 통장 탭과 상태 비간섭
    page.click('.tab[data-tab="reserve"]')
    page.wait_for_timeout(350)
    banks = page.locator('.acc-card')
    check('통장 탭: 통장 2개 기본 접힘 · 카드 접힘 상태는 따로',
          banks.count() == 2 and page.locator('.acc-card.acc-collapsed').count() == 2,
          (banks.count(), page.locator('.acc-card.acc-collapsed').count()))
    check('통장 탭: 통장용 acc-toggle-all 버튼', page.locator('[data-action="acc-toggle-all"]').count() == 1 and
          page.locator('[data-action="card-toggle-all"]').count() == 0)
    page.click('[data-action="acc-toggle-all"]')
    page.wait_for_timeout(300)
    check('통장 모두 펼치기 → 통장 2개 펼침',
          banks.count() == 2 and page.locator('.acc-card.acc-collapsed').count() == 0)

    page.click('.tab[data-tab="card"]')
    page.wait_for_timeout(350)
    check('통장을 펼쳐도 카드 탭 카드들은 기본 접힘 그대로',
          page.locator('.acc-card-bill.acc-collapsed').count() == 3)
    card_by_name(page, '롯데카드').locator('.acc-head').click()
    page.wait_for_timeout(300)
    check('카드 탭에서 롯데카드 펼침(1 펼침 · 2 접힘)',
          page.locator('.acc-card-bill.acc-collapsed').count() == 2)

    page.click('.tab[data-tab="reserve"]')
    page.wait_for_timeout(350)
    check('카드를 펼쳐도 통장 접힘 상태는 그대로(통장 2개 펼침 유지)',
          page.locator('.acc-card.acc-collapsed').count() == 0 and
          page.locator('[data-action="acc-toggle-all"]').inner_text().strip() == '모두 접기')
    page.click('[data-action="acc-toggle-all"]')
    page.wait_for_timeout(300)
    check('통장 모두 접기 → 통장 2개 접힘',
          page.locator('.acc-card.acc-collapsed').count() == 2)

    page.click('.tab[data-tab="card"]')
    page.wait_for_timeout(350)
    check('통장 모두 접기도 카드 상태를 건드리지 않음(롯데카드만 펼침 유지)',
          page.locator('.acc-card-bill.acc-collapsed').count() == 2 and
          card_by_name(page, '롯데카드').locator('.acc-head').get_attribute('aria-expanded') == 'true')

    # ---------------------------------------------------------- 할부 모아보기
    inst = page.locator('.inst-card')
    check('할부 모아보기 카드 존재', inst.count() == 1)
    check('할부 모아보기: 기본 접힘 · 헤더가 inst-toggle 버튼 · aria-expanded=false',
          page.locator('.inst-head-toggle').count() == 1 and
          page.locator('.inst-head-toggle').get_attribute('aria-expanded') == 'false' and
          page.locator('.inst-head-toggle').get_attribute('data-action') == 'inst-toggle')
    check('할부 모아보기: 헤더에 제목·힌트·화살표 ▾',
          '할부 모아보기' in norm(page.locator('.inst-head-toggle').inner_text()) and
          '12월 기준' in norm(page.locator('.inst-head-toggle').inner_text()) and
          page.locator('.inst-chev').inner_text().strip() == '▾',
          page.locator('.inst-head-toggle').inner_text())
    check('할부 모아보기: 접힌 상태엔 개별 할부(.inst-item) 없음', page.locator('.inst-item').count() == 0)
    sum_text = norm(page.locator('.inst-summary').inner_text())
    check('할부 합계 요약: 진행 중 3건', '진행 중 3건' in sum_text, sum_text)
    check('할부 합계 요약: 월 합계 185,000원 (100,000+55,000+30,000)', '월 합계 185,000원' in sum_text, sum_text)
    check('할부 합계 요약: 남은 할부 총액 715,000원 (400,000+165,000+150,000)',
          '남은 할부 총액 715,000원' in sum_text, sum_text)
    check('할부 합계 요약: 남은 총액은 강조(--danger) 색',
          page.eval_on_selector('.inst-sum-pill.total b', 'el => getComputedStyle(el).color') == 'rgb(214, 69, 69)',
          page.eval_on_selector('.inst-sum-pill.total b', 'el => getComputedStyle(el).color'))
    shot(page, 'v194_desktop_inst_collapsed.png', full=True)

    page.click('.inst-head-toggle')
    page.wait_for_timeout(300)
    check('할부 헤더 클릭 → 펼침(목록 3건) · aria-expanded=true · 화살표 ▴ · inst-open',
          page.locator('.inst-item').count() == 3 and
          page.locator('.inst-head-toggle').get_attribute('aria-expanded') == 'true' and
          page.locator('.inst-chev').inner_text().strip() == '▴' and
          page.locator('.inst-card.inst-open').count() == 1)
    inst_text = norm(page.locator('.inst-card').inner_text())
    check('펼친 할부: 가전 할부 (롯데카드 · 2/6회차) 월 100,000원 · 남은 4회 · 400,000원',
          '가전 할부' in inst_text and '(롯데카드 · 2/6회차)' in inst_text and
          '월 100,000원' in inst_text and '남은 4회 · 400,000원' in inst_text, inst_text)
    check('펼친 할부: 의류 할부 (국민카드 · 3/6회차) 월 55,000원 · 남은 3회 · 165,000원',
          '의류 할부' in inst_text and '(국민카드 · 3/6회차)' in inst_text and
          '월 55,000원' in inst_text and '남은 3회 · 165,000원' in inst_text, inst_text)
    check('펼친 할부: 학원비 할부 (신한카드 · 1/6회차) 월 30,000원 · 남은 5회 · 150,000원',
          '학원비 할부' in inst_text and '(신한카드 · 1/6회차)' in inst_text and
          '월 30,000원' in inst_text and '남은 5회 · 150,000원' in inst_text, inst_text)
    check('펼친 상태에서도 합계 요약 유지', '진행 중 3건' in inst_text and '월 합계 185,000원' in inst_text and
          '남은 할부 총액 715,000원' in inst_text)
    shot(page, 'v194_desktop_inst_open.png', full=True)

    page.click('.inst-head-toggle')
    page.wait_for_timeout(300)
    check('할부 헤더 다시 클릭 → 접힘(목록 0건, 요약은 유지)',
          page.locator('.inst-item').count() == 0 and
          '진행 중 3건' in norm(page.locator('.inst-summary').inner_text()) and
          page.locator('.inst-head-toggle').get_attribute('aria-expanded') == 'false')

    check('데스크톱 가로 넘침 없음', no_overflow(page))

    # ---------------------------------------------------------- 설정 버전
    page.click('[data-action="open-settings"]')
    page.wait_for_timeout(350)
    sm = page.inner_text('#modalRoot')
    check('설정에 버전 1.9.4', '버전 1.9.4' in sm, sm[-200:])
    page.click('[data-action="close-modal"]')
    page.wait_for_timeout(150)

    check('데스크톱 콘솔·페이지 오류 없음', not errs, errs[:5])
    ctx.close()


def mobile(browser):
    print('\n[모바일 390×844]')
    ctx, page, errs = new_page(browser, seed_state(), 390, 844, mobile=True)

    page.click('.tab[data-tab="card"]')
    page.wait_for_timeout(400)
    check('모바일: 카드 3장 기본 접힘', page.locator('.acc-card-bill').count() == 3 and
          page.locator('.acc-card-bill.acc-collapsed').count() == 3)
    check('모바일: 할부 기본 접힘 · 합계 요약 보임', page.locator('.inst-item').count() == 0 and
          '진행 중 3건' in norm(page.locator('.inst-summary').inner_text()) and
          '남은 할부 총액 715,000원' in norm(page.locator('.inst-summary').inner_text()))
    check('모바일 가로 넘침 없음(접힘)', no_overflow(page))

    # 접힌 카드 헤더의 금액·화살표가 카드 밖으로 넘치지 않음
    kb = card_by_name(page, '국민카드')
    box = kb.bounding_box()
    amt_box = kb.locator('.bill-amount').first.bounding_box()
    chev_box = kb.locator('.acc-chev').first.bounding_box()
    check('모바일: 결제 예정 금액·화살표가 카드 안에 들어옴',
          bool(box and amt_box and chev_box) and
          amt_box['x'] >= box['x'] and chev_box['x'] + chev_box['width'] <= box['x'] + box['width'] + 1 and
          chev_box['x'] >= amt_box['x'], (box, amt_box, chev_box))
    shot(page, 'v194_mobile_collapsed.png', full=True)

    kb.locator('.acc-head').click()
    page.wait_for_timeout(300)
    check('모바일: 국민카드 펼침', page.locator('.acc-card-bill.acc-collapsed').count() == 2 and
          '최종 출금 예정액' in norm(card_by_name(page, '국민카드').inner_text()))
    check('모바일 가로 넘침 없음(카드 펼침)', no_overflow(page))
    shot(page, 'v194_mobile_one_open.png', full=True)

    page.click('[data-action="card-toggle-all"]')
    page.wait_for_timeout(300)
    check('모바일: 모두 펼치기 → 3장 펼침', page.locator('.acc-card-bill.acc-collapsed').count() == 0)
    check('모바일 가로 넘침 없음(모두 펼침)', no_overflow(page))
    shot(page, 'v194_mobile_expanded.png', full=True)

    page.click('.inst-head-toggle')
    page.wait_for_timeout(300)
    check('모바일: 할부 펼침 → 3건 표시', page.locator('.inst-item').count() == 3)
    check('모바일 가로 넘침 없음(할부 펼침)', no_overflow(page))
    shot(page, 'v194_mobile_inst_open.png', full=True)

    check('모바일 콘솔·페이지 오류 없음', not errs, errs[:5])
    ctx.close()


def empty_installments(browser):
    print('\n[할부 0건]')
    ctx, page, errs = new_page(browser, seed_state(with_inst=False), 1280, 800)
    page.click('.tab[data-tab="card"]')
    page.wait_for_timeout(350)
    check('할부 0건: 요약 박스·토글 없음', page.locator('.inst-summary').count() == 0 and
          page.locator('.inst-head-toggle').count() == 0 and page.locator('.inst-item').count() == 0)
    check('할부 0건: 빈 안내 문구만 표시',
          '진행 중인 할부가 없습니다' in norm(page.locator('.inst-card').inner_text()),
          page.locator('.inst-card').inner_text())
    check('할부 0건: 카드 3장은 기본 접힘', page.locator('.acc-card-bill.acc-collapsed').count() == 3)
    check('할부 0건 콘솔 오류 없음', not errs, errs[:5])
    ctx.close()


def main():
    httpd = None if LIVE else serve()
    try:
        with sync_playwright() as p:
            browser = launch(p)
            desktop(browser)
            mobile(browser)
            empty_installments(browser)
            browser.close()
    finally:
        if httpd:
            httpd.shutdown()
    print('\n' + ('FAILED: ' + ', '.join(fails) if fails else 'ALL PASSED'))
    return 1 if fails else 0


if __name__ == '__main__':
    sys.exit(main())
