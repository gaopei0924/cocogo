"""E2E 測試用的網頁：一般文章頁，以及仿 Kobo 網頁閱讀器結構的頁面。

仿 Kobo 的頁面照 2026-11-19 讀到的 Kobo Reader v1.16.2 程式做（查證紀錄在 src/config/rules.js）：
外殼掛在 #root 底下；每一章是 .ReadingOrderView 裡的 div.ReadingItem，內含一個
sandbox="allow-same-origin allow-scripts" 的 iframe；閱讀器先放進空的 iframe，
等它載入完再把 src 指到章節內容的 Blob（blob: 網址），EPUB 內文的型別是 application/xhtml+xml。
它不是真的 Kobo 閱讀器：章節內容是自己寫的，劃線、閱讀位置這些閱讀器功能都沒有。
分頁另外有一個最小的仿製版（paged_shell），只模擬多欄排版與量頁數。
"""

import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ARTICLE = """<!doctype html><html lang="en"><head><meta charset="utf-8"><title>The Quiet Harbor</title>
<meta name="description" content="A short test article about a harbor town."></head><body>
<h1>The Quiet Harbor</h1>
<p id="p1">The harbor was silent before dawn, and the boats rocked gently against the pier.</p>
<p id="p2">An old fisherman mended his nets while the gulls circled above the water.</p>
<p id="p3">Read the <a href="https://example.com/guide">visitor guide</a> and run <code>make harbor</code> before you arrive.</p>
<p id="p4">Prices start at $5 & go up to $20 for the <i>evening</i> tour.</p>
<p id="p5">By noon the market was crowded with people from the nearby villages.</p>
<p id="p6">When the sun went down, lanterns were lit along the narrow streets.</p>
<form><input id="t1" type="text" value="good morning my friend"><input id="pw" type="password" value="hunter2-secret">
<textarea id="ta">see you tomorrow at the pier</textarea></form>
</body></html>"""


# Shadow DOM 的頁面：載入 1.5 秒後才建立 shadow root（擴充功能要先換掉 attachShadow 才收得到通知）
SHADOW = """<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Shadow</title></head><body>
<p id="outer">A paragraph outside any shadow root.</p>
<div id="host"></div>
<script>
  setTimeout(() => {
    const root = document.getElementById("host").attachShadow({ mode: "open" });
    root.innerHTML = '<p id="inner">A paragraph inside a shadow root.</p>';
  }, 1500);
</script>
</body></html>"""


GIF = "data:image/gif;base64,R0lGODlhAQABAAAAACw="

# 一章裡會出現的譯文容器數：標題、兩句的 div、單句的 p、註腳、圖片各一個，
# 用 <br/> 斷成兩行的詩是兩個
WRAPPERS_PER_CHAPTER = 7

# 章節 iframe 的載入方式
XHTML = "application/xhtml+xml"  # Blob，XML 文件（EPUB 內文，閱讀器實際的做法）
HTML = "text/html"  # Blob，HTML 文件（書裡沒登記型別時閱讀器的預設）
SRCDOC = "srcdoc"  # srcdoc 屬性（一般網站常見，閱讀器沒有用）


def chapter(number):
    """一章的內文。同一份標記當 XHTML 或 HTML 解析都合法。

    仿 Kobo 書籍的寫法：每一句包在 span.koboSpan 裡（閱讀器用它的 id 記閱讀位置）。
    段落特意涵蓋 XML 文件容易出錯的內容：行內圖片、<br/>、註腳的上標、&#160;。
    """
    return f"""<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="en">
<head><meta charset="utf-8"/><title>Chapter {number}</title></head><body>
<header><h2><span class="koboSpan" id="kobo.1.1">Chapter {number}</span></h2></header>
<div class="para"><span class="koboSpan" id="kobo.2.1">It was the best of times in chapter {number}, </span><span class="koboSpan" id="kobo.2.2">and the city was wide awake.</span></div>
<p><span class="koboSpan" id="kobo.3.1">Nobody in the house expected Mr.&#160;Darcy on such a stormy night in chapter {number}.</span></p>
<p class="note"><span class="koboSpan" id="kobo.4.1">The letter in chapter {number} was dated 1815</span><sup><a epub:type="noteref" href="#fn1">1</a></sup><span class="koboSpan" id="kobo.4.2"> and signed in <i>blue ink</i> &amp; sealed.</span></p>
<p class="map"><span class="koboSpan" id="kobo.5.1">A small map of chapter {number} </span><img src="{GIF}" alt="map"/><span class="koboSpan" id="kobo.5.2"> was folded inside the cover.</span></p>
<p class="poem"><span class="koboSpan" id="kobo.6.1">The first line of the poem in chapter {number},</span><br/><span class="koboSpan" id="kobo.6.2">and the second line follows it.</span></p>
</body></html>"""


def kobo_shell():
    """閱讀器外殼：兩章已載入，window.addChapter(n, kind, markup) 模擬翻頁時新增章節 iframe。"""
    chapters = json.dumps([chapter(1), chapter(2)])
    return f"""<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Kobo Reader</title></head><body>
<div id="root"><nav role="navigation"><span>Library settings and table of contents for this book</span></nav>
<p id="shellp">This shell paragraph belongs to the reader chrome and must stay untranslated.</p>
<div class="ReadingOrderView"></div>
</div><div id="splash-screen"></div>
<script>
// 這裡的章節不是多欄分頁，擴充功能不該請外殼重排（見 src/libs/hostRelayout.js）
window.resizeEvents = 0;
window.addEventListener("resize", function () {{ window.resizeEvents += 1; }});
window.addChapter = function (n, kind, markup) {{
  var item = document.createElement("div");
  item.id = "chapter" + n + ".xhtml";
  item.classList.add("ReadingItem");
  document.querySelector(".ReadingOrderView").appendChild(item);
  var frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "allow-same-origin allow-scripts");
  frame.setAttribute("allow", "autoplay; fullscreen 'none'");
  frame.setAttribute("data-chapterURL", item.id);
  frame.scrolling = "no";
  frame.style.cssText = "width:600px;height:420px;border:0";
  if (kind === "{SRCDOC}") {{
    frame.srcdoc = markup;
  }} else {{
    // 閱讀器的順序：空的 iframe（about:blank）先載入完，才把 src 換成 Blob 的網址
    frame.onload = function () {{
      frame.onload = null;
      frame.src = URL.createObjectURL(new Blob([markup], {{ type: kind }}));
    }};
  }}
  item.appendChild(frame);
}};
{chapters}.forEach(function (markup, index) {{
  window.addChapter(index + 1, "{XHTML}", markup);
}});
</script></body></html>"""


# ---------------------------------------------------------------------------
# 仿閱讀器的分頁排版
# ---------------------------------------------------------------------------

PAGE_WIDTH = 600
PAGE_HEIGHT = 400
PAGE_MARGIN = 20
BLOCK_PAGES = 3

LONG_SENTENCE = (
    "The rain had not stopped for three days, and the river behind the old mill "
    "was rising faster than anyone in the village could remember."
)


def _chapter_document(title, body):
    return (
        '<html xmlns="http://www.w3.org/1999/xhtml" lang="en"><head><meta charset="utf-8"/>'
        f"<title>{title}</title></head><body>{body}</body></html>"
    )


def block_chapter():
    """每一欄剛好放一個定高區塊，最後一個區塊的下邊界加上外距超過欄高。

    這樣排版不受字型影響：內文一定是 BLOCK_PAGES 欄；任何接在後面、還留在排版流裡的區塊
    （就算高度是 0）都會被排到第 BLOCK_PAGES + 1 欄。
    """
    block = (
        f'<div class="block" style="height:{PAGE_HEIGHT - 20}px;margin:0 0 30px;'
        'break-inside:avoid;overflow:hidden">Fixed block {n}.</div>'
    )
    body = "".join(block.replace("{n}", str(n)) for n in range(1, BLOCK_PAGES + 1))
    return _chapter_document("Blocks", body)


def text_chapter(paragraphs=14):
    """好幾頁長的一章，每段兩句、各包一個 koboSpan。"""
    body = "<h2>Chapter 1</h2>" + "".join(
        f'<p id="p{i}"><span class="koboSpan" id="kobo.{i}.1">Paragraph {i}. {LONG_SENTENCE} </span>'
        f'<span class="koboSpan" id="kobo.{i}.2">{LONG_SENTENCE}</span></p>'
        for i in range(1, paragraphs + 1)
    )
    return _chapter_document("Chapter 1", body)


def paged_shell(chapter_markup, relayout_on_resize=True):
    """照閱讀器的做法排一章：多欄樣式、量頁數、把 .ReadingItem 的寬度定成「頁數 x 頁寬」。

    樣式與量法是照 Kobo Reader v1.16.2 的程式重寫的最小版本（2026-11-30 對過 v1.17.0，沒有變）：
    body 定高定寬加 column-width，內容往右溢出成一欄一欄；頁數取範圍內每個方塊的右邊界減掉
    body 左緣，所以高度 0 的區塊也算數。章節 iframe 不能捲動（scrolling="no"），超出量到的寬度就看不到。
    window.reader.pages 是量到的頁數，window.gotoPage(n) 翻頁，window.relayout() 重新量。

    relayout_on_resize 照 v1.17.0：頂層視窗的 resize（尺寸沒變也算）經 100ms 防抖、再 200ms 防抖後
    重新量頁數，停在原本那一頁。設成 False 就是不理會 resize 的閱讀器。
    window.reader.resizeEvents 是收到幾次 resize，relayouts 是因此重排幾次，
    pendingRelayout 是還有沒有排好、還沒執行的重排。
    """
    column = PAGE_WIDTH - 2 * PAGE_MARGIN
    style = (
        "html{margin:0 !important;padding:0 !important}"
        "body *{box-sizing:border-box}"
        f"body{{height:{PAGE_HEIGHT}px !important;width:{column}px !important;"
        f"margin:0 {PAGE_MARGIN}px !important;padding:0 !important;"
        f"column-width:{column}px !important;column-gap:{2 * PAGE_MARGIN}px !important;"
        "column-fill:auto !important;word-wrap:break-word}"
        f"html *{{max-width:{column}px !important}}"
    )
    return f"""<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Kobo Reader</title>
<style>body{{margin:0}}
.ReadingOrderView{{position:relative;width:{PAGE_WIDTH}px;height:{PAGE_HEIGHT}px;overflow:hidden}}
.ReadingItem{{position:absolute;top:0;left:0;height:{PAGE_HEIGHT}px}}
.ReadingItem>iframe{{border:0;width:100%;height:100%}}</style></head><body>
<div id="root"><div class="ReadingOrderView"></div></div><div id="splash-screen"></div>
<script>
window.reader = {{ pages: 0, page: 0, ready: false, resizeEvents: 0, relayouts: 0, pendingRelayout: false }};
(function () {{
  var item = document.createElement("div");
  item.id = "chapter1.xhtml";
  item.classList.add("ReadingItem");
  document.querySelector(".ReadingOrderView").appendChild(item);
  var frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "allow-same-origin allow-scripts");
  frame.setAttribute("data-chapterURL", item.id);
  frame.scrolling = "no";

  window.relayout = function () {{
    var doc = frame.contentDocument, range = doc.createRange();
    range.selectNodeContents(doc.body);
    var left = doc.body.getBoundingClientRect().left, farthest = left;
    Array.prototype.forEach.call(range.getClientRects(), function (rect) {{
      if (rect.right > farthest) farthest = rect.right;
    }});
    var extent = Math.round((farthest - left) * 100) / 100;
    window.reader.pages = Math.max(1, Math.ceil(extent / {PAGE_WIDTH}));
    item.style.width = window.reader.pages * {PAGE_WIDTH} + "px";
  }};
  window.gotoPage = function (n) {{
    window.reader.page = n;
    item.style.transform = "translateX(" + -n * {PAGE_WIDTH} + "px)";
  }};

  // v1.17.0：resize → 100ms 防抖（app/windowResize）→ relayout() → 200ms 防抖 → 重新量、回到原本的位置
  var resizeTimer = null, relayoutTimer = null;
  window.addEventListener("resize", function () {{
    window.reader.resizeEvents += 1;
    if (!{json.dumps(relayout_on_resize)} || !window.reader.ready) return;
    window.reader.pendingRelayout = true;
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(function () {{
      clearTimeout(relayoutTimer);
      relayoutTimer = setTimeout(function () {{
        window.relayout();
        window.gotoPage(window.reader.page);
        window.reader.relayouts += 1;
        window.reader.pendingRelayout = false;
      }}, 200);
    }}, 100);
  }});

  var blank = true;
  frame.onload = function () {{
    if (blank) {{
      blank = false;
      frame.src = URL.createObjectURL(new Blob([{json.dumps(chapter_markup)}], {{ type: "{XHTML}" }}));
      return;
    }}
    frame.onload = null;
    var doc = frame.contentDocument;
    var sheet = doc.createElementNS("http://www.w3.org/1999/xhtml", "style");
    sheet.id = "ur-style";
    sheet.textContent = {json.dumps(style)};
    doc.head.appendChild(sheet);
    window.relayout();
    window.reader.ready = true;
  }};
  item.appendChild(frame);
}})();
</script></body></html>"""


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        if self.path.startswith("/article"):
            body = ARTICLE
        elif self.path.startswith("/shadow"):
            body = SHADOW
        else:
            body = "<p>404</p>"
        body = body.encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def start(port=0):
    """啟動測試頁伺服器，回傳 (server, base_url)。"""
    server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, f"http://127.0.0.1:{server.server_address[1]}"
