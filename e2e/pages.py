"""E2E 測試用的網頁：一般文章頁，以及仿 Kobo 網頁閱讀器結構的頁面。

仿 Kobo 的頁面是照 src/config/rules.js 註解裡的假設做的：外殼掛在 #root 底下，
每一章是 .ReadingItem 裡的 srcdoc iframe，翻頁時才加上新的 iframe。
它不是真的 Kobo 閱讀器，只能驗證「假設成立時」程式的行為。
"""

import html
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


def chapter(number):
    """一章的內文：標題包在 <header> 裡，段落有 div 也有 p。"""
    return f"""<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body>
<header><h2>Chapter {number}</h2></header>
<div class="para">It was the best of times in chapter {number}, and the city was wide awake.</div>
<p>Nobody in the house expected a visitor on such a stormy night in chapter {number}.</p>
</body></html>"""


def kobo_shell():
    """閱讀器外殼：兩章已載入，window.addChapter(n, html) 模擬翻頁時新增章節 iframe。"""
    first = html.escape(chapter(1), quote=True)
    second = html.escape(chapter(2), quote=True)
    return f"""<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Reader</title></head><body>
<div id="root"><nav role="navigation"><span>Library settings and table of contents for this book</span></nav>
<p id="shellp">This shell paragraph belongs to the reader chrome and must stay untranslated.</p>
<div class="ReadingItem"><iframe data-chapterurl="c1" srcdoc="{first}" style="width:600px;height:300px"></iframe></div>
<div class="ReadingItem"><iframe data-chapterurl="c2" srcdoc="{second}" style="width:600px;height:300px"></iframe></div>
</div>
<script>
window.addChapter = function (n, html) {{
  var item = document.createElement("div");
  item.className = "ReadingItem";
  var frame = document.createElement("iframe");
  frame.setAttribute("data-chapterurl", "c" + n);
  frame.style.cssText = "width:600px;height:300px";
  frame.srcdoc = html;
  item.appendChild(frame);
  document.getElementById("root").appendChild(item);
}};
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
