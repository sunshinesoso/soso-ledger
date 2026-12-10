#!/usr/bin/env python3
"""소소 가계부 오프라인 단일 파일 사본(HTML 1개)을 만듭니다.

index.html + css/style.css + js/*.js + 아이콘·치이카와 이미지를 한 파일에 인라인으로 넣습니다.
실행:
    python3 tools/build_single.py                 # → ../../downloads/소소가계부_앱.html (워크스페이스 기준)
    python3 tools/build_single.py 결과경로.html
"""
import base64
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
DEFAULT_OUT = os.path.join(os.path.dirname(os.path.dirname(ROOT)), "downloads", "소소가계부_앱.html")

NOTE_CSS = """
/* 단일 파일 사본 안내 */
.single-note{display:flex;gap:8px;align-items:center;justify-content:space-between;background:var(--primary-soft);border:1px solid var(--primary-soft-2);color:var(--primary-ink);border-radius:12px;padding:9px 12px;font-size:11.5px;margin:0 0 12px;line-height:1.5}
.single-note button{border:0;background:transparent;color:var(--primary-ink);font-size:14px;padding:0 4px}
"""

NOTE_HTML = (
    '  <div class="single-note" id="singleNote"><span>이 파일은 <b>오프라인 사본</b>입니다. '
    '폰 홈 화면에 앱으로 설치하려면 <b>sunshinesoso.github.io/soso-ledger</b> 주소로 접속해 주세요. '
    '클라우드 동기화는 설정에서 Firebase를 연결하면 이 파일에서도 동작합니다.</span>'
    '<button type="button" onclick="document.getElementById(\'singleNote\').remove()" aria-label="닫기">✕</button></div>\n'
)

FOOTER = (
    '<footer class="foot"><span>소소 가계부 · <b>오프라인 단일 파일 사본</b> · '
    '<span id="footStore">데이터는 이 브라우저에만 저장됩니다</span></span></footer>'
)


def read(path):
    with open(os.path.join(ROOT, path), encoding="utf-8") as f:
        return f.read()


def data_uri(path, mime):
    with open(os.path.join(ROOT, path), "rb") as f:
        return "data:%s;base64,%s" % (mime, base64.b64encode(f.read()).decode("ascii"))


def build(html):
    css = read("css/style.css")
    js = "\n".join(read(p) for p in ("js/core.js", "js/cloud.js", "js/app.js"))

    html = html.replace('  <link rel="manifest" href="manifest.json">\n', "")
    html = html.replace(
        '<link rel="icon" href="icons/icon.svg" type="image/svg+xml">',
        '<link rel="icon" href="%s">' % data_uri("icons/icon-192.png", "image/png"),
    )
    html = html.replace(
        '<link rel="apple-touch-icon" href="icons/icon-192.png">',
        '<link rel="apple-touch-icon" href="%s">' % data_uri("icons/icon-192.png", "image/png"),
    )
    html = html.replace(
        '<link rel="stylesheet" href="css/style.css">',
        "<style>\n" + css + NOTE_CSS + "</style>",
    )

    # 치이카와 테마 이미지도 파일 안에 넣어 둡니다(사본은 icons/ 폴더가 없어도 열려야 함)
    for icon in ("icons/chiikawa_mascot.png", "icons/chiikawa_friends.png"):
        html = html.replace('src="%s"' % icon, 'src="%s"' % data_uri(icon, "image/png"))
    html = html.replace('<div class="app">\n', '<div class="app">\n' + NOTE_HTML, 1)

    # 푸터: 사본 표시 + 앱이 상태 문구를 바꿀 수 있는 span 유지
    start = html.find('<footer class="foot">')
    end = html.find("</footer>", start) + len("</footer>")
    if start >= 0 and end > start:
        html = html[:start] + FOOTER + html[end:]

    html = html.replace(
        '<script src="js/core.js"></script>\n<script src="js/cloud.js"></script>\n<script src="js/app.js"></script>',
        "<script>\n" + js + "\n</script>",
    )
    return html


def main():
    html = build(read("index.html"))
    out = sys.argv[1] if len(sys.argv) > 1 else DEFAULT_OUT
    os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
    with open(out, "w", encoding="utf-8") as f:
        f.write(html)
    print("wrote", out, "(%.0f KB)" % (len(html.encode("utf-8")) / 1024))


if __name__ == "__main__":
    main()
