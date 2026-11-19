"""E2E 測試用的網頁：一般文章頁，以及仿 Kobo 網頁閱讀器結構的頁面。

仿 Kobo 的頁面照 2026-11-19 讀到的 Kobo Reader v1.16.2 程式做（查證紀錄在 src/config/rules.js）：
外殼掛在 #root 底下；每一章是 .ReadingOrderView 裡的 div.ReadingItem，內含一個
sandbox="allow-same-origin allow-scripts" 的 iframe；閱讀器先放進空的 iframe，
等它載入完再把 src 指到章節內容的 Blob（blob: 網址），EPUB 內文的型別是 application/xhtml+xml。
它不是真的 Kobo 閱讀器：章節內容是自己寫的，分頁、劃線這些閱讀器功能都沒有。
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
window.addChapter = function (n, kind, markup) {{
  var item = document.createElement("div");
  item.id = "chapter" + n + ".xhtml";
  item.classList.add("ReadingItem");
  document.querySelector(".ReadingOrderView").appendChild(item);
  var frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "allow-same-origin allow-scripts");
  frame.setAttribute("allow", "autoplay; fullscreen 'none'");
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


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        body = (ARTICLE if self.path.startswith("/article") else "<p>404</p>").encode()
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
