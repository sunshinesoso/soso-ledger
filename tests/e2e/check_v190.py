#!/usr/bin/env python3
"""소소 가계부 v1.9.0 화면(E2E) 검사 — 실제 브라우저에서 개편 화면을 조작합니다.

  - 데스크톱(1280×800)·모바일(390×844) 두 화면
  - 핵심 탭(월별 가계부·고정지출·연간 통합·캘린더·통장·자산관리·카드·설정) 순회 + 콘솔/페이지 오류 0건
  - v1.9.0 기능: 월 예산 기준 생활비 카드·검산 줄, 환급(음수 지출)·귀속월, 카드 생활비 자동 예정 이체 생성/확정,
    통장 탭 반복 이체·통장 카드 기본 접힘과 모두 펼치기, 계정 병합 모달, 은행 잔액 확인,
    고정지출 예상값 업데이트, 주택자금 목표 진행률 카드, 설정의 생활비 예산·카드별 출금 통장 매핑, 상단 새로고침 버튼
  - 스크린샷은 tests/e2e/shots/ 에 저장

실행:
    python3 tests/e2e/check_v190.py
"""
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
PORT = 8772
LIVE = '--live' in sys.argv
BASE = 'https://sunshinesoso.github.io/soso-ledger/' if LIVE else f'http://127.0.0.1:{PORT}/'
CHROME = os.environ.get('PLAYWRIGHT_CHROMIUM') or None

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


def state_of(page):
    return page.evaluate("JSON.parse(localStorage.getItem('soso-ledger:data:v1'))")


def shot(page, name):
    page.screenshot(path=os.path.join(SHOTS, name), full_page=True)


def new_page(browser, width, height, mobile=False):
    ctx = browser.new_context(viewport={'width': width, 'height': height}, locale='ko-KR',
                              is_mobile=mobile, has_touch=mobile)
    page = ctx.new_page()
    errs = []
    page.on('console', lambda m: errs.append('console: ' + m.text) if m.type == 'error' else None)
    page.on('pageerror', lambda e: errs.append('pageerror: ' + str(e)))
    page.on('dialog', lambda d: d.accept())
    page.goto(BASE, wait_until='networkidle')
    page.wait_for_timeout(700)
    return ctx, page, errs


def desktop(browser):
    print('\n[데스크톱 1280×800]')
    ctx, page, errs = new_page(browser, 1280, 800)

    tabs = page.eval_on_selector_all('.tab', 'els => els.map(e => e.textContent.trim())')
    check('탭 7개', tabs == ['월별 가계부', '고정지출', '연간 통합', '캘린더', '통장', '자산관리', '카드'], tabs)

    # 1) 월별 가계부 — 생활비 일일 예산 카드는 기본 접힘, 누르면 펼쳐짐
    check('생활비 카드: 기본 접힘', page.locator('.living-card.collapsed').count() == 1 and
          page.locator('.living-head-toggle[aria-expanded="false"]').count() == 1)
    v = page.inner_text('.living-card')
    check('생활비 카드: 접힌 요약(오늘 남은 금액)', '생활비 일일 예산' in v and '오늘 남은 금액' in v and '검산' not in v, v[:200])
    check('생활비 카드: 접힘 상태엔 내부 내용 없음',
          page.locator('.living-card .lb-main').count() == 0 and page.locator('.living-card .lb-cross').count() == 0)
    cg = page.evaluate("""() => {
      const r = s => { const e = document.querySelector(s); const b = e.getBoundingClientRect();
        return {l: b.left, r: b.right, cy: b.top + b.height / 2}; };
      return {card: r('.living-card'), title: r('.living-h2'), sum: r('.living-head-summary'), chev: r('.living-chev'),
              fs: getComputedStyle(document.querySelector('.living-head-summary b')).fontSize};
    }""")
    check('생활비 카드: 제목 왼쪽·금액+화살표 오른쪽 끝', cg['title']['l'] < cg['card']['l'] + 40 and
          cg['sum']['l'] > cg['title']['r'] and cg['card']['r'] - cg['chev']['r'] < 22, cg)
    check('생활비 카드: 접힌 금액 17px', cg['fs'] == '17px', cg['fs'])
    shot(page, 'v191_monthly_desktop_collapsed.png')

    page.click('.living-head-toggle')
    page.wait_for_timeout(250)
    check('생활비 카드: 눌러서 펼침', page.locator('.living-card.collapsed').count() == 0 and
          page.locator('.living-head-toggle[aria-expanded="true"]').count() == 1)
    v = page.inner_text('#view')
    check('생활비 카드: 월 예산 기준(기본) 표시', '월 예산 기준(기본)' in v, v[:400])
    check('생활비 카드: 검산 줄 표시', '검산' in v and '월 예산 기준 남은 금액' in v, v[:600])
    check('생활비 카드: 일평균(일회성 제외)', '일평균(일회성 제외)' in v, v[:600])
    check('생활비 카드: 기준 전환 버튼', page.locator('.lb-mode-switch [data-action="living-mode"]').count() == 2)
    check('상단 새로고침 버튼', page.locator('#refreshBtn[data-action="refresh-app"]').count() == 1 and
          page.locator('#refreshBtn svg').count() == 1 and
          page.eval_on_selector('#refreshBtn', 'el => el.closest(".brand") !== null'))
    shot(page, 'v190_monthly_desktop.png')

    page.click('.living-head-toggle')
    page.wait_for_timeout(200)
    check('생활비 카드: 다시 눌러 접힘', page.locator('.living-card.collapsed').count() == 1 and
          page.locator('.living-card .lb-main').count() == 0)
    page.click('.living-head-toggle')
    page.wait_for_timeout(200)

    page.click('[data-action="living-mode"][data-mode="balance"]')
    page.wait_for_timeout(250)
    v = page.inner_text('#view')
    check('통장 잔액 기준(검산) 전환', '통장 잔액 기준(검산)' in v, v[:400])
    page.click('[data-action="living-mode"][data-mode="budget"]')
    page.wait_for_timeout(200)
    check('월 예산 기준으로 되돌림', '월 예산 기준(기본)' in page.inner_text('#view'))

    # 2) 환급(음수 지출) 입력 — 입금 계좌·귀속월·태그 칸
    page.click('[data-action="add-tx"]')
    page.wait_for_timeout(250)
    check('지출 추가 옵션(귀속월·태그) 보임', not page.eval_on_selector('#txExpenseOptsBlock', 'el => el.hidden') and
          page.locator('#txAttrYm').count() == 1 and page.locator('#txOneTime').count() == 1 and
          page.locator('#txExcludeBudget').count() == 1)
    check('양수일 때는 입금 계좌 칸 숨김', page.eval_on_selector('#txRefundBlock', 'el => el.hidden'))
    page.fill('#txAmount', '-5000')
    page.wait_for_timeout(120)
    check('음수 금액이면 입금 계좌·예산 반영 칸', not page.eval_on_selector('#txRefundBlock', 'el => el.hidden') and
          page.locator('#txRefundAccount').count() == 1 and page.locator('#txApplyBudget').count() == 1)
    page.fill('#txMemo', '실비 환급 테스트')
    page.select_option('#txCat', '식비')
    page.fill('#txAttrYm', '2026-12')
    page.click('[data-action="tx-save"]')
    page.wait_for_timeout(300)
    check('환급 저장 후 배지 표시', 'badge-refund' in page.inner_html('#view') and '환급' in page.inner_text('#view'))
    st = state_of(page)
    neg = [t for t in st['months']['2026-12']['txs'] if t.get('memo') == '실비 환급 테스트']
    check('환급 내역 저장(음수·귀속월)', len(neg) == 1 and neg[0]['amount'] == -5000 and neg[0].get('attrYm') == '2026-12', neg)

    # 환급 수정: 예산 반영 해제·귀속월 지우기 → 다시 체크하면 기본값(true)으로 저장
    page.locator('#txBody tr', has_text='실비 환급 테스트').first.locator('[data-action="edit-tx"]').click()
    page.wait_for_timeout(250)
    check('환급 수정 모달: 음수면 환급 칸 보임', not page.eval_on_selector('#txRefundBlock', 'el => el.hidden'))
    page.uncheck('#txApplyBudget')
    page.fill('#txAttrYm', '')
    page.click('[data-action="tx-save"]')
    page.wait_for_timeout(300)
    st = state_of(page)
    neg2 = [t for t in st['months']['2026-12']['txs'] if t.get('memo') == '실비 환급 테스트'][0]
    check('환급 수정: 귀속월 지움·예산 반영 해제 저장', neg2.get('applyToBudget') is False and not neg2.get('attrYm'), neg2)
    page.locator('#txBody tr', has_text='실비 환급 테스트').first.locator('[data-action="edit-tx"]').click()
    page.wait_for_timeout(250)
    page.check('#txApplyBudget')
    page.fill('#txAttrYm', '2026-12')
    page.click('[data-action="tx-save"]')
    page.wait_for_timeout(300)
    st = state_of(page)
    neg3 = [t for t in st['months']['2026-12']['txs'] if t.get('memo') == '실비 환급 테스트'][0]
    check('환급 수정: 다시 체크하면 기본값(true)으로 저장', ('applyToBudget' not in neg3) and neg3.get('attrYm') == '2026-12', neg3)

    # 3) 카드 생활비 자동 예정 이체 — 통장 추가 + 카드 추가
    page.click('.tab[data-tab="reserve"]')
    page.wait_for_timeout(300)
    v = page.inner_text('#view')
    check('통장 탭: 통장 카드 기본 접힘', page.locator('.acc-card').count() >= 4 and
          page.locator('.acc-card.acc-collapsed').count() == page.locator('.acc-card').count(),
          (page.locator('.acc-card').count(), page.locator('.acc-card.acc-collapsed').count()))
    check('통장 탭: 모두 펼치기 / 계정 병합 버튼', page.locator('[data-action="acc-toggle-all"]').count() == 1 and
          page.locator('[data-action="open-merge-account"]').count() == 1)

    page.click('[data-action="add-bank"]')
    page.wait_for_timeout(250)
    check('계좌 추가 모달: 기준일·저축 포함·대출 계좌', page.locator('#accOpeningDate').count() == 1 and
          page.locator('#accIncludeInSavings').count() == 1 and page.locator('#accIsLoan').count() == 1)
    page.fill('#accName', '나영이카드+애들학원비 통장')
    page.fill('#accOpening', '1000000')
    page.click('[data-action="account-save"]')
    page.wait_for_timeout(350)
    check('통장 추가됨', '나영이카드+애들학원비 통장' in page.inner_text('#view'))

    page.click('.tab[data-tab="card"]')
    page.wait_for_timeout(250)
    page.click('[data-action="add-card"]')
    page.wait_for_timeout(250)
    page.fill('#accName', '신한카드')
    page.select_option('#accBillingDay', '25')
    page.click('[data-action="account-save"]')
    page.wait_for_timeout(350)
    check('카드 추가됨', '신한카드' in page.inner_text('#view'))
    shot(page, 'v190_card_desktop.png')

    # 생활비 카테고리 카드 지출 → 자동 예정 이체
    page.click('.tab[data-tab="monthly"]')
    page.wait_for_timeout(250)
    page.click('[data-action="add-tx"]')
    page.wait_for_timeout(250)
    page.fill('#txAmount', '25000')
    page.fill('#txMemo', '마트 테스트')
    page.select_option('#txCat', '식비')
    # 결제수단 목록에서 [카드] 신한카드 선택
    opts = page.eval_on_selector_all('#txMethodSelect option', 'els => els.map(e => e.value)')
    check('결제수단 목록에 신한카드', '신한카드' in opts, opts)
    page.select_option('#txMethodSelect', '신한카드')
    page.click('[data-action="tx-save"]')
    page.wait_for_timeout(350)
    st = state_of(page)
    plans = st['months']['2026-12'].get('transferPlans', [])
    auto = [p for p in plans if p.get('auto') and p.get('amount') == 25000]
    check('카드 생활비 지출 → 자동 예정 이체 생성', len(auto) == 1 and auto[0]['status'] == 'pending' and
          auto[0].get('to') and auto[0].get('from') and auto[0].get('linkedTxId'), plans)

    # 4) 매달 반복 이체 등록 → 통장 탭 기본 접힘 확인
    page.click('[data-action="add-tx"]')
    page.wait_for_timeout(250)
    page.click('[data-action="tx-type"][data-value="transfer"]')
    page.wait_for_timeout(200)
    page.fill('#txAmount', '10000')
    page.fill('#txMemo', '반복 이체 테스트')
    page.check('#txRec')
    page.wait_for_timeout(120)
    page.click('[data-action="tx-save"]')
    page.wait_for_timeout(350)

    page.click('.tab[data-tab="reserve"]')
    page.wait_for_timeout(300)
    v = page.inner_text('#view')
    check('통장 탭: 카드값 자동 이체 예정 카드', '카드값 자동 이체 예정' in v and '이번 주 일괄 확정' in v and '이번 달 일괄 확정' in v, v[:800])
    rt_text = page.inner_text('.rt-card') if page.locator('.rt-card').count() else ''
    check('반복 이체 카드 기본 접힘', page.locator('.rt-card.collapsed').count() == 1 and
          '완료 1건' in rt_text, rt_text)
    page.click('.rt-head-toggle')
    page.wait_for_timeout(250)
    check('반복 이체 카드 펼침', page.locator('.rt-card.collapsed').count() == 0 and page.locator('.rt-item').count() >= 1)
    page.click('.rt-head-toggle')
    page.wait_for_timeout(200)
    check('반복 이체 카드 다시 접힘', page.locator('.rt-card.collapsed').count() == 1)

    # 자동 예정 이체 확정
    row = page.locator('.auto-row').first
    check('자동 예정 이체 줄 표시', row.count() == 1 and '25,000원' in row.inner_text(), row.inner_text() if row.count() else '')
    before = state_of(page)
    page.locator('[data-action="auto-confirm"]').first.click()
    page.wait_for_timeout(350)
    st = state_of(page)
    done_tx = [t for t in st['months']['2026-12']['txs'] if t.get('source') == 'card-auto']
    check('자동 예정 이체 확정 → 이체 내역 생성', len(done_tx) == 1 and done_tx[0]['amount'] == 25000 and
          done_tx[0]['type'] == 'transfer', done_tx)
    check('확정 후 잔액 반영', any(t['id'] == done_tx[0]['from'] for t in st['accounts']))

    # 통장 펼침/모두 펼치기
    page.locator('.acc-head').first.click()
    page.wait_for_timeout(250)
    check('통장 카드 클릭 → 펼침', page.locator('.acc-card.acc-collapsed').count() == page.locator('.acc-card').count() - 1)
    page.click('[data-action="acc-toggle-all"]')
    page.wait_for_timeout(250)
    check('모두 펼치기', page.locator('.acc-card.acc-collapsed').count() == 0)
    shot(page, 'v190_bank_desktop.png')

    # 은행 잔액 확인
    page.locator('[data-action="bank-balance-check"]').first.click()
    page.wait_for_timeout(250)
    page.fill('#bankActualBalance', '500000')
    page.click('[data-action="bank-balance-save"]')
    page.wait_for_timeout(300)
    mt = page.inner_text('#modalRoot')
    check('은행 잔액 확인 결과: 차이·원인 후보', '차이 (은행 − 앱)' in mt and '원인 후보' in mt, mt[:500])
    page.click('[data-action="close-modal"]')
    page.wait_for_timeout(200)

    # 계정 병합 모달
    page.click('[data-action="open-merge-account"]')
    page.wait_for_timeout(250)
    check('계정 병합 모달', '계정 병합' in page.inner_text('#modalRoot') and page.locator('#mergeFrom').count() == 1)
    page.click('[data-action="close-modal"]')
    page.wait_for_timeout(150)

    page.click('[data-action="acc-toggle-all"]')
    page.wait_for_timeout(200)

    # 5) 고정지출 — 예상값 업데이트 버튼
    page.click('.tab[data-tab="fixed"]')
    page.wait_for_timeout(300)
    cnt = page.locator('[data-action="update-expected"]').count()
    check('고정지출 예상값 업데이트 버튼', cnt >= 1, cnt)
    if cnt:
        target = page.locator('[data-action="update-expected"]').first
        gid = target.get_attribute('data-gid')
        iid = target.get_attribute('data-iid')
        before_st = state_of(page)
        page.wait_for_timeout(50)
        target.click()
        page.wait_for_timeout(250)
        check('예상값 업데이트 클릭', '예상지출을' in page.inner_text('#toast'), page.inner_text('#toast'))
    shot(page, 'v190_fixed_desktop.png')

    # 6) 카드 탭 · 자산관리(주택자금 목표)
    page.click('.tab[data-tab="assets"]')
    page.wait_for_timeout(300)
    v = page.inner_text('#view')
    check('주택자금 목표 카드', '주택자금 목표' in v and page.locator('#hg-target').count() == 1 and
          page.locator('#hg-expectedRefund').count() == 1 and page.locator('#hg-expectedBonus').count() == 1)
    page.fill('#hg-target', '50000000')
    page.locator('#hg-target').blur()
    page.wait_for_timeout(250)
    page.fill('#hg-expectedRefund', '1000000')
    page.locator('#hg-expectedRefund').blur()
    page.wait_for_timeout(250)
    check('목표 금액 입력 → 진행률 표시', page.locator('.hg-pct').inner_text().endswith('%'), page.locator('.hg-pct').inner_text())
    shot(page, 'v190_assets_desktop.png')

    # 7) 설정 — 생활비 예산 모달 · 버전 1.9.0
    page.click('[data-action="open-settings"]')
    page.wait_for_timeout(350)
    sm = page.inner_text('#modalRoot')
    check('설정에 버전 1.9.2', '버전 1.9.2' in sm, sm[-200:])
    page.click('[data-action="close-modal"]')
    page.wait_for_timeout(150)
    page.click('.tab[data-tab="monthly"]')
    page.wait_for_timeout(250)
    page.click('[data-action="open-living-budget"]')
    page.wait_for_timeout(300)
    lm = page.inner_text('#modalRoot')
    check('생활비 설정: 기준 이름', '월 예산 기준 (기본)' in lm and '통장 잔액 기준 (검산용)' in lm, lm[:400])
    check('생활비 설정: 카드값 자동 이체·카드별 출금 통장', page.locator('#lbCardAuto').count() == 1 and
          page.locator('#lbCardBank_신한').count() == 1 and page.locator('#lbCardBank_국민').count() == 1)
    page.click('[data-action="save-living-budget"]')
    page.wait_for_timeout(300)
    check('생활비 설정 저장 토스트', '생활비 예산 설정을 저장했어요' in page.inner_text('#toast'), page.inner_text('#toast'))

    # 8) 통장 순회 + 나머지 탭 (오류 없는지)
    for tab in ['annual', 'calendar']:
        page.click(f'.tab[data-tab="{tab}"]')
        page.wait_for_timeout(200)
    page.click('.tab[data-tab="calendar"]')
    page.wait_for_timeout(200)
    shot(page, 'v190_calendar_desktop.png')

    check('데스크톱 콘솔·페이지 오류 없음', not errs, errs[:5])
    ctx.close()


def mobile(browser):
    print('\n[모바일 390×844]')
    ctx, page, errs = new_page(browser, 390, 844, mobile=True)

    v = page.inner_text('#view')
    check('모바일: 생활비 카드 기본 접힘 + 오늘 남은 금액', page.locator('.living-card.collapsed').count() == 1 and
          '오늘 남은 금액' in page.inner_text('.living-card'), page.inner_text('.living-card')[:200])
    shot(page, 'v191_monthly_mobile_collapsed.png')
    page.click('.living-head-toggle')
    page.wait_for_timeout(300)
    v = page.inner_text('#view')
    check('모바일: 눌러서 펼친 생활비 카드', page.locator('.living-card.collapsed').count() == 0 and
          '월 예산 기준(기본)' in v and '검산' in v, v[:400])
    shot(page, 'v191_monthly_mobile_expanded.png')
    page.click('.living-head-toggle')
    page.wait_for_timeout(250)
    check('모바일: 다시 접힘', page.locator('.living-card.collapsed').count() == 1)
    check('모바일: 새로고침 버튼 보임', page.locator('#refreshBtn').is_visible())
    shot(page, 'v190_monthly_mobile.png')

    # 상단 헤더 배치 — 새로고침은 최상단 오른쪽 끝, 둘째 줄에 월 이동·테마·잠금·설정이 한 줄
    page.click('[data-action="theme"][data-value="chiikawa"]')
    page.wait_for_timeout(300)
    geo = page.evaluate("""() => {
      const r = s => { const e = document.querySelector(s); if (!e) return null;
        const b = e.getBoundingClientRect();
        return {l: b.left, t: b.top, r: b.right, b: b.bottom, w: b.width, h: b.height, cy: b.top + b.height / 2}; };
      return {rf: r('#refreshBtn'), brand: r('.brand'), nav: r('#monthNav'), theme: r('.theme-switch'),
              gear: r('.top-actions .gear'), vw: window.innerWidth, sw: document.documentElement.scrollWidth};
    }""")
    rf, brand, nav, theme, gear = geo['rf'], geo['brand'], geo['nav'], geo['theme'], geo['gear']
    check('모바일 헤더: 새로고침 버튼이 브랜드 줄(.brand) 안', bool(rf and brand) and
          rf['l'] >= brand['l'] - 1 and rf['r'] <= brand['r'] + 1 and abs(rf['cy'] - brand['cy']) < 12,
          {'rf': rf, 'brand': brand})
    check('모바일 헤더: 새로고침 버튼이 최상단 오른쪽 끝', rf and brand and brand['r'] - rf['r'] < 8, {'rf': rf, 'brand': brand})
    check('모바일 헤더: 새로고침 버튼 둥근 네모 34×34', abs(rf['w'] - 34) < 1.5 and abs(rf['h'] - 34) < 1.5, rf)
    check('모바일 헤더: 둘째 줄에 월 이동·테마·잠금·설정 한 줄',
          max(nav['cy'], theme['cy'], gear['cy']) - min(nav['cy'], theme['cy'], gear['cy']) < 12 and
          nav['t'] > rf['b'] - 1 and nav['l'] < theme['l'] < gear['l'],
          {'nav': nav, 'theme': theme, 'gear': gear})
    check('모바일 헤더: 가로 스크롤 없음', geo['sw'] <= geo['vw'] + 1, geo['sw'])
    page.screenshot(path=os.path.join(SHOTS, 'v191_header_mobile_chiikawa.png'), clip={'x': 0, 'y': 0, 'width': 390, 'height': 260})
    page.click('[data-action="theme"][data-value="mint"]')
    page.wait_for_timeout(200)

    # 캘린더 — 이번 주 7일 기본 + 월 전체 펼치기
    page.click('.tab[data-tab="calendar"]')
    page.wait_for_timeout(300)
    cv = page.inner_text('#view')
    check('모바일 캘린더: 이번 주 보기 + 월 전체 펼치기', '이번 주' in cv and '월 전체 펼치기' in cv and
          page.locator('.cal-cell').count() == 7, (cv[:100], page.locator('.cal-cell').count()))
    shot(page, 'v190_calendar_mobile.png')
    page.click('[data-action="cal-toggle-expand"]')
    page.wait_for_timeout(250)
    check('모바일 캘린더: 월 전체 펼침', page.locator('.cal-cell').count() > 7)

    # 통장 탭 — 기본 접힘
    page.click('.tab[data-tab="reserve"]')
    page.wait_for_timeout(300)
    check('모바일 통장: 카드 기본 접힘', page.locator('.acc-card').count() >= 4 and
          page.locator('.acc-card.acc-collapsed').count() == page.locator('.acc-card').count())
    shot(page, 'v190_bank_mobile.png')
    page.locator('.acc-head').first.click()
    page.wait_for_timeout(250)
    check('모바일 통장: 카드 펼침', page.locator('.acc-card.acc-collapsed').count() == page.locator('.acc-card').count() - 1)

    # 고정지출 · 카드 · 자산관리 · 설정 순회
    for tab, must in [('fixed', '고정지출'), ('card', '카드 결제'), ('assets', '주택자금 목표')]:
        page.click(f'.tab[data-tab="{tab}"]')
        page.wait_for_timeout(300)
        check(f'모바일 {tab} 탭', must in page.inner_text('#view'))
        if tab in ('fixed', 'assets', 'card'):
            shot(page, f'v190_{tab}_mobile.png')

    page.click('[data-action="open-settings"]')
    page.wait_for_timeout(400)
    check('모바일 설정 열림', '설정' in page.inner_text('#modalRoot') and '버전 1.9.2' in page.inner_text('#modalRoot'))
    shot(page, 'v190_settings_mobile.png')
    page.click('[data-action="close-modal"]')
    page.wait_for_timeout(150)

    # 환급 입력 모달 모바일 확인
    page.click('.tab[data-tab="monthly"]')
    page.wait_for_timeout(250)
    page.click('[data-action="add-tx"]')
    page.wait_for_timeout(300)
    page.fill('#txAmount', '-3000')
    page.wait_for_timeout(150)
    check('모바일 환급 칸 표시', not page.eval_on_selector('#txRefundBlock', 'el => el.hidden'))
    page.click('[data-action="close-modal"]')
    page.wait_for_timeout(150)

    check('모바일 콘솔·페이지 오류 없음', not errs, errs[:5])
    ctx.close()


def main():
    httpd = None if LIVE else serve()
    try:
        with sync_playwright() as p:
            browser = launch(p)
            desktop(browser)
            mobile(browser)
            browser.close()
    finally:
        if httpd:
            httpd.shutdown()
    print('\n' + ('모든 검사 통과' if not fails else f'실패 {len(fails)}건: ' + ', '.join(fails)))
    return 0 if not fails else 1


if __name__ == '__main__':
    sys.exit(main())
