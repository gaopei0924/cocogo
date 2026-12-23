"""E2E 測試用的網頁：一般文章頁、內嵌跨源框架的頁面，以及仿 Kobo 網頁閱讀器結構的頁面。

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


# 長頁面：段落比一批多（第 14 組把每批設成 4 段），每 5 封信後面夾一則一模一樣的「Reply to this letter」
# （像留言底下每則都有的回覆按鈕）。標題、20 封信與回覆共 22 種不同的文字，25 個段落
LONG_WRITERS = (
    "Alice Bruno Clara Daniel Elena Felix Grace Henry Irene Jonas "
    "Karen Lucas Maria Nolan Olive Peter Quinn Rosa Simon Tessa"
).split()


def long_article():
    paragraphs = []
    for number, writer in enumerate(LONG_WRITERS, start=1):
        paragraphs.append(
            f'<p id="l{number}">{writer} wrote letter {number} about the tides near the old lighthouse.</p>'
        )
        if number % 5 == 0:
            paragraphs.append(f'<p id="r{number // 5}">Reply to this letter</p>')
    return (
        '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Letters</title></head><body>\n'
        "<h1>Letters from the Harbor</h1>\n" + "\n".join(paragraphs) + "\n</body></html>"
    )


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


# 好幾個畫面長的文章（60 段，每段兩行左右）：在中間開啟翻譯時，畫面上方也有一大段在預先翻譯的範圍裡
# 網址是 /road.html（/long.html 是第 14 組的信件頁）
LONG_ARTICLE_PARAGRAPHS = 60
LONG_ARTICLE = (
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>The Long Road</title></head><body>'
    + "".join(
        f'<p id="p{i}">Paragraph {i}. The road wound through the hills for many miles, past orchards and '
        "quiet farms, and nobody in the carriage spoke until the lights of the next town finally came "
        "into view below them.</p>"
        for i in range(1, LONG_ARTICLE_PARAGRAPHS + 1)
    )
    + "</body></html>"
)
# 內容會變動的頁面：「載入更多」把新段落加在最後，前端框架不斷放進空的文字節點。
# window.loadMore(n) 加 n 段；window.startAnchors() 開始每 200 毫秒動一次，window.stopAnchors() 停止，
# window.anchorTicks 是動了幾次
FEED = """<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Harbor Feed</title></head><body>
<h1>Harbor Feed</h1>
<div id="feed">
  <p id="f1">The ferry leaves the old pier at seven every morning.</p>
  <p id="f2">Tickets are sold at the small kiosk beside the lighthouse.</p>
  <p id="f3">Bring a warm coat because the wind on the water is cold.</p>
</div>
<script>
(function () {
  var feed = document.getElementById("feed"), next = 4, timer = null;
  window.anchorTicks = 0;
  // 帶換行與縮排的 HTML 字串（insertAdjacentHTML、jQuery 的 append 都是這樣加內容的）
  window.loadMore = function (count) {
    var html = "";
    for (var i = 0; i < count; i += 1, next += 1) {
      html += '\\n  <p id="f' + next + '">Post number ' + next + " arrived after the page had loaded.</p>\\n";
    }
    feed.insertAdjacentHTML("beforeend", html);
  };
  // Vue、Svelte 這類框架的定位節點：容器與段落裡各放一個空的文字節點，容器開頭放一個換行，
  // 再把兩段之間原有的空白改成另一種空白
  window.startAnchors = function () {
    var gap = document.getElementById("f1").nextSibling;
    timer = setInterval(function () {
      window.anchorTicks += 1;
      feed.appendChild(document.createTextNode(""));
      feed.insertBefore(document.createTextNode("\\n  "), feed.firstChild);
      document.getElementById("f1").appendChild(document.createTextNode(""));
      gap.nodeValue = window.anchorTicks % 2 ? "\\n" : "\\n    ";
    }, 200);
  };
  window.stopAnchors = function () { clearInterval(timer); };
})();
</script></body></html>"""
# 內嵌跨源框架的頁面：iframe 載入同一台測試伺服器的文章頁，但網域寫成 localhost，
# 和外層的 127.0.0.1 不同源（外層讀不到裡面的選取文字）。{port} 由伺服器換成自己的連接埠
FRAMED = """<!doctype html><html lang="en"><head><meta charset="utf-8"><title>The Lighthouse</title></head><body>
<p id="outer">The town council met on Tuesday to discuss repairs to the lighthouse.</p>
<iframe id="embed" src="http://localhost:{port}/article.html" style="width:760px;height:360px;border:1px solid #ccc"></iframe>
</body></html>"""


# 輸入框翻譯用的頁面：一般 textarea，與一個自己處理貼上的富文本編輯器
# （仿 ChatGPT、Slack 這類：攔下貼上、把每一行排成一段 <p>，游標停在最後面）
EDITOR = """<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Editor</title></head><body>
<textarea id="plain" style="width:600px;height:60px">see you at the harbor tomorrow</textarea>
<div id="rich" contenteditable="true" style="width:600px;min-height:80px;border:1px solid #ccc">First line of the note<br>Second line of the note</div>
<script>
  document.getElementById("rich").addEventListener("paste", (event) => {
    event.preventDefault();
    const editor = event.currentTarget;
    const lines = event.clipboardData.getData("text/plain").split("\\n");
    editor.replaceChildren(...lines.map((line) => {
      const p = document.createElement("p");
      p.textContent = line;
      return p;
    }));
    const range = document.createRange();
    range.selectNodeContents(editor);
    range.collapse(false);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
  });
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


# Kobo Reader v1.17.1 掛在 <html> 冒泡階段的按鍵處理（2026-12-19 讀到的程式，照行為重寫）：
# 焦點不在輸入欄位時，Esc 一律 stopPropagation() 加 preventDefault()，掛在 document 的監聽收不到；
# window.readerKeys 記下閱讀器自己收到的按鍵。章節文件裡有沒有同樣的處理沒有查到；
# paged_shell 的章節也掛一份，條件比較嚴：擴充功能在章節裡也開得了翻譯框
READER_KEYS = """
window.readerKeys = [];
window.listenKeys = function (doc) {
  doc.documentElement.addEventListener("keydown", function (event) {
    if (/^(input|textarea)$/i.test(event.target.tagName)) return;
    window.readerKeys.push(event.key);
    if (event.key !== "Escape") return;
    event.stopPropagation();
    event.preventDefault();
  });
};
window.listenKeys(document);
"""

# Kobo Reader v1.17.1 套用「字型大小」的做法（2026-12-19 讀到的程式，照行為重寫）：章節載入時以 body 的
# 字級為準，大小不一樣的元素逐個寫上行內的 rem，再加一條「其他元素一律 1rem」的樣式，讀者選的大小寫在
# <html>。只在載入時做一次，所以之後才放進章節的元素（譯文）沒有行內字級，會吃到那條 1rem
FONT_SCALER = """
window.scaleFonts = function (doc, px) {
  var size = function (el) { return parseFloat(getComputedStyle(el).fontSize); };
  var base = size(doc.body);
  var elements = Array.prototype.slice.call(doc.body.querySelectorAll("*"));
  var ratios = elements.map(function (el) { return size(el) / base; });
  elements.forEach(function (el, index) {
    if (el.style.fontSize || ratios[index] !== 1) el.style.fontSize = ratios[index] + "rem";
  });
  var sheet = doc.createElementNS("http://www.w3.org/1999/xhtml", "style");
  sheet.id = "ur-font-size";
  sheet.textContent = 'body *:not([class^="mjx-"]) { font-size: 1rem; }';
  doc.head.appendChild(sheet);
  doc.documentElement.style.fontSize = px + "px";
};
"""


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
{READER_KEYS}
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


def heading_chapter(number):
    """標題中間夾著一個空的 aria-hidden 錨點，剛好把第一個字切開。

    照真書上看到的結構，標題是自己編的。Kobo 規則忽略 [aria-hidden='true']，
    以前標題開頭的「Th」會被單獨送去翻譯。
    """
    body = (
        '<h2 id="heading"><span class="koboSpan" id="kobo.1.1">Th</span>'
        '<a aria-hidden="true" id="anchor-7"></a>'
        '<span class="koboSpan" id="kobo.1.2">e Quiet Harbor</span></h2>'
        f'<p><span class="koboSpan" id="kobo.2.1">The boats of chapter {number} '
        "came home before the storm.</span></p>"
    )
    return _chapter_document(f"Chapter {number}", body)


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


def text_chapter(paragraphs=14, marked_heading=False):
    """好幾頁長的一章，每段兩句、各包一個 koboSpan。marked_heading：標題也包（真書的每一段文字都有）。"""
    heading = "Chapter 1"
    if marked_heading:
        heading = f'<span class="koboSpan" id="kobo.0.1">{heading}</span>'
    body = f'<h2 id="p0">{heading}</h2>' + "".join(
        f'<p id="p{i}"><span class="koboSpan" id="kobo.{i}.1">Paragraph {i}. {LONG_SENTENCE} </span>'
        f'<span class="koboSpan" id="kobo.{i}.2">{LONG_SENTENCE}</span></p>'
        for i in range(1, paragraphs + 1)
    )
    return _chapter_document("Chapter 1", body)


# 佔滿一整頁的插圖，前後都換到新的一頁。電子書的整頁插圖常常包在 <svg> 裡；
# 直接放 <img> 的話，擴充功能本來就看著它，翻走時會收到通知，測不出「沒有人通知」的情形
FULL_PAGE_PICTURE = (
    '<div style="break-before:column;height:100%"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" '
    'style="display:block;width:100%;height:100%"><rect width="100" height="100" fill="#8ab"/></svg></div>'
)


def long_paragraph_chapter(before=30, sentences=40, after=12, picture=False):
    """中間有一段特別長、佔滿好幾頁的一章（第 before + 1 段），前後都是兩句的段落。

    中間那幾頁沒有任何段落是從那裡開始的，觀察者只看段落開頭的那一塊，在那幾頁一段都不會回報。
    長的那一段後面換到新的一頁：雙頁並排停在它的最後一頁時，左頁整頁是它，右頁剛好從下一段開始。
    picture：長的那一段後面先是一整頁的插圖，再接下一段。
    """

    def paragraph(i, count, style=""):
        spans = "".join(
            f'<span class="koboSpan" id="kobo.{i}.{j}">{f"Paragraph {i}. " if j == 1 else ""}{LONG_SENTENCE} </span>'
            for j in range(1, count + 1)
        )
        return f'<p id="p{i}"{style}>{spans}</p>'

    long = before + 1
    body = "".join(paragraph(i, sentences if i == long else 2) for i in range(1, long + 1))
    body += FULL_PAGE_PICTURE if picture else ""
    body += paragraph(long + 1, 2, ' style="break-before:column"')
    body += "".join(paragraph(i, 2) for i in range(long + 2, long + after + 1))
    return _chapter_document("One long paragraph", body)


SHORT_SENTENCE = "The lamp in the hallway flickered twice before the old house went quiet again that night."


def short_chapter(paragraphs=66):
    """很多短段落的一章（每段約 100 個字、沒有標題），給「隱藏原文」的先翻下一頁用。

    只顯示譯文時一頁放得下的段落比原文多；每段一樣長、譯文都只有一行，每一頁的段落數才會一樣，
    「下一頁是不是已經翻好」就不受字型影響。第一段不留上外距：換欄的地方外距會被截掉，
    只有第一頁的開頭留著，第一頁就會比後面每一頁少放一段。
    """
    first = ' style="margin-top:0"'
    body = "".join(
        f'<p id="p{i}"{first if i == 1 else ""}>'
        f'<span class="koboSpan" id="kobo.{i}.1">Paragraph {i}. {SHORT_SENTENCE}</span></p>'
        for i in range(1, paragraphs + 1)
    )
    return _chapter_document("Short paragraphs", body)
def talk_chapter(paragraphs=48):
    """整章都是對話：每段只有一句，有的一行都排不滿。"""
    lines = ("Not yet, she said.", "The boats are late.", SHORT_SENTENCE, "Then we wait.")
    body = '<h2 id="p0"><span class="koboSpan" id="kobo.0.1">The Quiet Harbor</span></h2>'
    for number in range(1, paragraphs + 1):
        text = f"Line {number}. {lines[number % len(lines)]}"
        body += f'<p id="p{number}"><span class="koboSpan" id="kobo.{number}.1">{text}</span></p>'
    return _chapter_document("Chapter 1", body)


def emphasis_chapter(paragraphs=14):
    """text_chapter 前面再加兩段斜體：整段斜體的引文，以及句子裡用 <i> 標的書名。"""
    quote = (
        '<p id="it1" style="font-style:italic"><span class="koboSpan" id="kobo.it1.1">'
        "Nobody remembered who had written these lines on the wall of the mill.</span></p>"
    )
    title = (
        '<p id="it2"><span class="koboSpan" id="kobo.it2.1">She read the title, '
        "<i>The Quiet Harbor</i>, twice before opening the book.</span></p>"
    )
    chapter = text_chapter(paragraphs)
    heading = "</h2>"
    assert heading in chapter, "章名的寫法變了，兩段斜體沒有地方放"
    return chapter.replace(heading, heading + quote + title, 1)


# 照真的書量到的比例（2026-12-16、12-19）：內文是 body 的 1.167 倍，章名 2.333 倍，小標題 1.333 倍
STYLED_CSS = (
    "h1{font-size:2.333em;line-height:1.25}h2{font-size:1.333em}p{font-size:1.167em;margin:0 0 .6em}"
    "p.note{font-size:.8em}p.plain{font-size:1em}.caps{font-size:.8em;text-transform:uppercase}"
)


def styled_chapter():
    """每種文字大小不一樣的一章：章名、小標題、內文、句子裡縮小的字、附註，以及跟 body 一樣大的段落。"""

    def spans(number, *sentences):
        return "".join(
            f'<span class="koboSpan" id="kobo.{number}.{index}">{text}</span>'
            for index, text in enumerate(sentences, start=1)
        )

    body = (
        f'<h1 id="f1">{spans(1, "The Quiet Harbor")}</h1>'
        f'<h2 id="f2">{spans(2, "The first winter")}</h2>'
        f'<p id="f3">{spans(3, "The harbor was silent before dawn.")}</p>'
        f'<p id="f4">{spans(4, "She read the title, <i>The Quiet Harbor</i>, twice. ", "Then she opened the book.")}</p>'
        f'<p id="f5"><span class="caps">The boats</span> {spans(5, "came home before the storm reached the bay.")}</p>'
        f'<p id="f6" class="note">{spans(6, "This note is printed in smaller letters than the story.")}</p>'
        f'<p id="f7" class="plain">{spans(7, "This paragraph is as large as the rest of the page.")}</p>'
    )
    return _chapter_document("Chapter 1", body).replace("</head>", f"<style>{STYLED_CSS}</style></head>")


def long_read(paragraphs=40, note=""):
    """比畫面長好幾倍的一般文章：段落之間留空，從頭捲到底要好幾個畫面。note 加在每一段後面，讓文字和別篇不同。"""
    body = "".join(
        f'<p id="a{i}">Paragraph {i}. {LONG_SENTENCE}{note}</p>' for i in range(1, paragraphs + 1)
    )
    return (
        '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Long Read</title>'
        "<style>p{margin:0 0 60px;line-height:1.6}</style></head><body><h1>Long Read</h1>"
        f"{body}</body></html>"
    )


# ---------------------------------------------------------------------------
# 哪些內容要翻、哪些略過（第 13 組後半）
# ---------------------------------------------------------------------------

# 仿日文維基百科（Vector 2022 外觀）：側欄目錄整塊在 <nav id="mw-panel-toc"> 裡，
# 標題與資訊框有只有漢字的短詞。由 context.route 回應 https://ja.wikipedia.org/wiki/…，
# 網址才比對得到各語言維基百科的內建規則
WIKI_JA = """<!doctype html><html lang="ja" dir="ltr"><head><meta charset="utf-8"><title>港町 - Wikipedia</title></head>
<body class="skin-vector-2022"><div class="vector-column-start">
<nav id="mw-panel-toc" role="navigation" aria-label="目次"><div id="vector-toc" class="vector-toc">
<ul id="mw-panel-toc-list" class="vector-toc-contents">
<li id="toc0" class="vector-toc-list-item"><a class="vector-toc-link" href="#"><div class="vector-toc-text">冒頭</div></a></li>
<li id="toc1" class="vector-toc-list-item"><a class="vector-toc-link" href="#approach"><div class="vector-toc-text"><span class="vector-toc-numb">1</span> <span>アプローチ</span></div></a></li>
<li id="toc2" class="vector-toc-list-item"><a class="vector-toc-link" href="#history"><div class="vector-toc-text"><span class="vector-toc-numb">2</span> <span>歴史</span></div></a></li>
</ul></div></nav></div>
<main id="content"><h1 id="firstHeading">港町</h1>
<div id="mw-content-text"><div class="mw-parser-output">
<p id="w1">港町は、海に面した小さな町で、古くから漁業と交易で栄えてきた。</p>
<h2 id="approach">アプローチ</h2>
<p id="w2">町へは鉄道とバスで行くことができる。</p>
<h2 id="history">歴史</h2>
<p id="w3">江戸時代には港として整備され、多くの船が出入りした。</p>
<h2 id="outline">概要</h2>
</div></div></main></body></html>"""

# 繁體中文的網頁：短標題、內文都是中文，整頁翻譯不能送出去；只有英文那段要翻
ZH_TW = """<!doctype html><html lang="zh-Hant-TW"><head><meta charset="utf-8"><title>港口小鎮</title></head><body>
<h2 id="z1">關於我們</h2>
<h2 id="z2">最新消息</h2>
<p id="z3">歡迎來到港口小鎮，這裡有新鮮的海產和美麗的夕陽。</p>
<p id="z4">The harbor opens at seven every morning.</p>
</body></html>"""

# 該跳過的與不該跳過的：分隔線、頁碼這類沒有文字的段落；句尾是版本號的日文句子；帶注音的日文
RUBY_SENTENCE = (
    "<ruby>漢字<rt>かんじ</rt></ruby>を<ruby>読<rp>(</rp><rt>よ</rt><rp>)</rp></ruby>む練習をした。"
)
SKIP_RULES = f"""<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Harbor Notes</title></head><body>
<h1 id="s0">Notes from the Harbor</h1>
<p id="s1">The boats came back just before the storm reached the bay.</p>
<p id="s2">* * *</p>
<p id="s3">— 12 —</p>
<p id="s4">(1)</p>
<p id="s5" lang="ja">最新バージョンは3.12</p>
<p id="s6" lang="ja">{RUBY_SENTENCE}</p>
<p id="s7">She wrote the name of the ship on the board and left.</p>
</body></html>"""

# 同一段注音放在 XHTML 文件裡（XML 文件的 tagName 是小寫；語言標在 xml:lang）
RUBY_XHTML = f"""<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="ja" lang="ja"><head><meta charset="utf-8"/><title>第一章</title></head><body>
<h2 id="x1">第一章</h2>
<p id="x2">{RUBY_SENTENCE}</p>
</body></html>"""

# 模擬服務改成原樣回傳時用：短的人名不必再顯示一次，長的段落照舊顯示
SAME_TEXT = f"""<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Names</title></head><body>
<p id="e1">GitHub</p>
<p id="e2">Ada Lovelace</p>
<p id="e3">{LONG_SENTENCE}</p>
</body></html>"""


def paged_shell(chapter_markup, relayout_on_resize=True, font_px=None):
    """照閱讀器的做法排一章：多欄樣式、量頁數、把 .ReadingItem 的寬度定成「頁數 x 頁寬」。

    樣式與量法是照 Kobo Reader v1.16.2 的程式重寫的最小版本（2026-11-30 對過 v1.17.0，沒有變）：
    body 定高定寬加 column-width，內容往右溢出成一欄一欄；頁數取範圍內每個方塊的右邊界減掉
    body 左緣，所以高度 0 的區塊也算數。章節 iframe 不能捲動（scrolling="no"），超出量到的寬度就看不到。
    window.reader.pages 是量到的頁數，window.gotoPage(n) 翻頁，window.relayout() 重新量。

    relayout_on_resize 照 v1.17.0：頂層視窗的 resize（尺寸沒變也算）經 100ms 防抖、再 200ms 防抖後
    重新量頁數，停在原本那一頁。設成 False 就是不理會 resize 的閱讀器。
    window.reader.resizeEvents 是收到幾次 resize，relayouts 是因此重排幾次，
    pendingRelayout 是還有沒有排好、還沒執行的重排。

    font_px 是讀者選的文字大小：給了就照閱讀器的做法改寫章節的字級（FONT_SCALER），不給就不動字級。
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
{READER_KEYS}{FONT_SCALER}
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
    if ({json.dumps(font_px)}) window.scaleFonts(doc, {json.dumps(font_px)});
    window.listenKeys(doc);
    window.relayout();
    window.reader.ready = true;
  }};
  item.appendChild(frame);
}})();
</script></body></html>"""


def scroll_shell(chapter_markup):
    """直向捲動的閱讀器：章節 iframe 和整章一樣高、一樣不能捲動，由外層的 .ReadingOrderView 捲動。

    章節不是多欄分頁，所以擴充功能不會請外殼重排（見 src/libs/hostRelayout.js）；
    這裡內容一變高就重定 iframe 的高度，內容才不會被裁掉。
    window.scrollChapter(id) 把那一段的一半捲到畫面最上面。
    """
    return f"""<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Kobo Reader</title>
<style>body{{margin:0}}
.ReadingOrderView{{position:relative;width:{PAGE_WIDTH}px;height:{PAGE_HEIGHT}px;overflow-x:hidden;overflow-y:auto}}
.ReadingItem{{position:relative;width:{PAGE_WIDTH}px}}
.ReadingItem>iframe{{border:0;width:100%;height:100%;display:block}}</style></head><body>
<div id="root"><div class="ReadingOrderView"><div class="ReadingItem"></div></div></div>
<script>
window.reader = {{ ready: false }};
(function () {{
  var view = document.querySelector(".ReadingOrderView"), item = document.querySelector(".ReadingItem");
  var frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "allow-same-origin allow-scripts");
  frame.scrolling = "no";
  window.scrollChapter = function (id) {{
    var rect = frame.contentDocument.getElementById(id).getBoundingClientRect();
    view.scrollTop = Math.round((rect.top + rect.bottom) / 2);
  }};
  var fit = function () {{
    item.style.height = Math.ceil(frame.contentDocument.body.getBoundingClientRect().bottom + 20) + "px";
  }};
  var blank = true;
  frame.onload = function () {{
    if (blank) {{
      blank = false;
      frame.src = URL.createObjectURL(new Blob([{json.dumps(chapter_markup)}], {{ type: "{XHTML}" }}));
      return;
    }}
    frame.onload = null;
    fit();
    new ResizeObserver(fit).observe(frame.contentDocument.body);
    window.reader.ready = true;
  }};
  item.appendChild(frame);
}})();
</script></body></html>"""


def place_shell(chapters, spread=1):
    """照閱讀器記住讀到哪裡的做法排好幾章：重新排版之後回到記下的位置，不是停在同一個頁碼。

    規則是 2026-12-23 讀 Kobo Reader v1.17.1 公開的程式整理的，這裡重寫成最小的版本：
    - 一開始翻頁就記，畫面還沒動。記的是新的一頁第一個看得到的字（或圖片）：
      它外面 id 以 kobo. 開頭的元素，和它是裡面的第幾個字。
    - 外面沒有這種元素（譯文），或那一刻整章一個 span[id^="kobo."] 都沒有：
      改記百分之幾，而且是用下一頁算的。這一頁是空白的話，記的是「#」這個 id。
    - 重新排版（頂層視窗的 resize，100 + 200 毫秒之後）把每一章都重新量一次頁數，再照記下的回去：
      用 id 找到元素，那個字在哪一頁就停在哪一頁；元素不見了就回到這一章的第一頁。
      記下的位置不變，翻頁才換新的；照百分之幾回去超出這一章時，就是下一章的第一頁。
    spread 是一次看到幾頁（雙頁並排是 2，每一章從左邊那一頁開始）。

    window.turn(1 或 -1) 翻頁，翻到底就換章；window.openAt(頁) 是從第一章的這一頁開始讀，
    window.slideTo(頁) 一樣，但像從目錄跳過去那樣用滑的：半秒之內經過中間的每一頁；
    window.topOfPage() 是眼前第一個字在哪一段、從那裡開始的幾個字（空白的一頁沒有）；
    window.isOnPage(段落) 是那一段有沒有在眼前，window.lastPageOf(id) 是它排到第幾頁。window.reader 的 chapter、page 是現在的位置，
    relayouts 是每次重排之前和之後的位置。章節裡的段落 id 要從 p 開頭。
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
.ReadingOrderView{{position:relative;width:{PAGE_WIDTH * spread}px;height:{PAGE_HEIGHT}px;overflow:hidden}}
.ReadingItem{{position:absolute;top:0;left:0;height:{PAGE_HEIGHT}px}}
.ReadingItem>iframe{{border:0;width:100%;height:100%}}</style></head><body>
<div id="root"><div class="ReadingOrderView"></div></div><div id="splash-screen"></div>
<script>
{READER_KEYS}
window.reader = {{ ready: false, chapter: 0, page: 0, pages: [], relayouts: [], pendingRelayout: false }};
(function () {{
  var W = {PAGE_WIDTH}, SPREAD = {spread}, reader = window.reader, items = [], place = null;
  var docOf = function (c) {{ return items[c].firstChild.contentDocument; }};

  function measure(c) {{
    var doc = docOf(c), range = doc.createRange();
    range.selectNodeContents(doc.body);
    var left = doc.body.getBoundingClientRect().left, farthest = left;
    Array.prototype.forEach.call(range.getClientRects(), function (rect) {{
      if (rect.right > farthest) farthest = rect.right;
    }});
    var count = Math.max(1, Math.ceil(Math.round((farthest - left) * 100) / 100 / W));
    reader.pages[c] = Math.ceil(count / SPREAD) * SPREAD;
    items[c].style.width = reader.pages[c] * W + "px";
  }}

  // 每一章接在前一章的右邊，整排一起移動
  function show(slides) {{
    var x = -reader.page * W;
    for (var c = 0; c < reader.chapter; c += 1) x -= reader.pages[c] * W;
    items.forEach(function (item, c) {{
      item.style.transition = slides ? "transform 0.5s" : "none";
      item.style.transform = "translateX(" + x + "px)";
      x += reader.pages[c] * W;
    }});
  }}

  function firstShown(c, left) {{
    var doc = docOf(c), range = doc.createRange(), node, box;
    var walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    while ((node = walker.nextNode())) {{
      if (node.nodeType === 1 ? !/^(?:img|svg|br)$/i.test(node.localName) : !/\\S/.test(node.nodeValue)) continue;
      range.selectNodeContents(node);
      box = (node.nodeType === 1 ? node : range).getBoundingClientRect();
      if (box.width && box.height && Math.floor(box.right) > left) return node;
    }}
    return null;
  }}

  // 元素裡的每一個字：回呼收到第幾個字、它的位置（併掉的空白沒有位置），回傳 true 就停
  function eachLetter(el, visit) {{
    var doc = el.ownerDocument, range = doc.createRange(), index = 0, node;
    var walker = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    while ((node = walker.nextNode())) {{
      for (var i = 0; i < node.nodeValue.length; i += 1, index += 1) {{
        range.setStart(node, i);
        range.setEnd(node, i + 1);
        if (visit(index, range.getClientRects()[0])) return;
      }}
    }}
  }}

  function remember() {{
    var c = reader.chapter, left = reader.page * W, node = firstShown(c, left);
    var el = node && (node.nodeType === 1 ? node : node.parentElement);
    var mark = el && docOf(c).querySelector('span[id^="kobo."]') && el.closest('[id^="kobo."]');
    place = {{ chapter: c, id: mark ? mark.id : node ? "" : "#", offset: 0, share: (reader.page + 1) / reader.pages[c] }};
    if (mark && mark.getBoundingClientRect().left < left) {{
      eachLetter(mark, function (index, rect) {{
        place.offset = index;
        return rect && rect.left > left;
      }});
    }}
  }}

  window.relayout = function () {{
    var from = [reader.chapter, reader.page], x = 0;
    items.forEach(function (item, c) {{ measure(c); }});
    var el = place.id && docOf(place.chapter).getElementById(place.id);
    if (el) {{
      eachLetter(el, function (index, rect) {{
        if (index === place.offset && rect) x = rect.left;
        return index === place.offset;
      }});
    }} else if (!place.id) {{
      x = Math.floor(place.share * reader.pages[place.chapter]) * W;
    }}
    reader.chapter = place.chapter;
    reader.page = Math.floor(x / (W * SPREAD)) * SPREAD;
    if (reader.page >= reader.pages[reader.chapter] && reader.chapter + 1 < items.length) {{
      reader.chapter += 1;
      reader.page = 0;
    }}
    show();
    reader.relayouts.push({{ from: from, to: [reader.chapter, reader.page] }});
  }};

  window.turn = function (direction) {{
    var c = reader.chapter, page = reader.page + direction * SPREAD;
    if (page >= reader.pages[c]) {{ c += 1; page = 0; }}
    else if (page < 0) {{ c -= 1; page = c < 0 ? 0 : reader.pages[c] - SPREAD; }}
    if (c < 0 || c >= items.length) return false;
    reader.chapter = c;
    reader.page = page;
    remember();
    show();
    return true;
  }};

  window.openAt = function (page, slides) {{
    reader.chapter = 0;
    reader.page = page - (page % SPREAD);
    remember();
    show(slides);
  }};
  window.slideTo = function (page) {{ window.openAt(page, true); }};

  window.topOfPage = function () {{
    var node = firstShown(reader.chapter, reader.page * W);
    var el = node && (node.nodeType === 1 ? node : node.parentElement);
    var paragraph = el && el.closest('[id^="p"]');
    var text = "", range = node && node.ownerDocument.createRange();
    for (var i = 0; node && node.nodeType === 3 && !text && i < node.nodeValue.length; i += 1) {{
      range.setStart(node, i);
      range.setEnd(node, i + 1);
      if (range.getBoundingClientRect().left > reader.page * W) text = node.nodeValue.slice(i, i + 24);
    }}
    return {{
      chapter: reader.chapter,
      id: paragraph ? paragraph.id : "",
      text: text,
      translated: Boolean(el && el.closest("cocogo-t")),
    }};
  }};
  // 這一章的一段排到第幾頁
  window.lastPageOf = function (id) {{
    var rects = docOf(reader.chapter).getElementById(id).getClientRects();
    return Math.floor(rects[rects.length - 1].left / W);
  }};
  window.isOnPage = function (paragraph) {{
    if (paragraph.chapter !== reader.chapter) return false;
    var el = docOf(paragraph.chapter).getElementById(paragraph.id), left = reader.page * W;
    return Boolean(el) && Array.prototype.some.call(el.getClientRects(), function (rect) {{
      return rect.width && Math.floor(rect.right) > left && rect.left < left + W * SPREAD;
    }});
  }};

  var resizeTimer = null, relayoutTimer = null;
  window.addEventListener("resize", function () {{
    if (!reader.ready) return;
    reader.pendingRelayout = true;
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(function () {{
      clearTimeout(relayoutTimer);
      relayoutTimer = setTimeout(function () {{
        window.relayout();
        reader.pendingRelayout = false;
      }}, 200);
    }}, 100);
  }});

  var waiting = {json.dumps(chapters)};
  var total = waiting.length;
  waiting.forEach(function (markup, c) {{
    var item = document.createElement("div"), frame = document.createElement("iframe"), blank = true;
    item.id = "chapter" + (c + 1) + ".xhtml";
    item.classList.add("ReadingItem");
    items.push(item);
    frame.setAttribute("sandbox", "allow-same-origin allow-scripts");
    frame.setAttribute("data-chapterURL", item.id);
    frame.scrolling = "no";
    frame.onload = function () {{
      if (blank) {{
        blank = false;
        frame.src = URL.createObjectURL(new Blob([markup], {{ type: "{XHTML}" }}));
        return;
      }}
      frame.onload = null;
      var sheet = docOf(c).createElementNS("http://www.w3.org/1999/xhtml", "style");
      sheet.textContent = {json.dumps(style)};
      docOf(c).head.appendChild(sheet);
      window.listenKeys(docOf(c));
      measure(c);
      total -= 1;
      if (total) return;
      remember();
      show();
      reader.ready = true;
    }};
    item.appendChild(frame);
    document.querySelector(".ReadingOrderView").appendChild(item);
  }});
}})();
</script></body></html>"""


# ---------------------------------------------------------------------------
# 第 18 組後半：上一頁回來、關掉翻譯後版面復原、原樣保留的內容
# ---------------------------------------------------------------------------

# 按「上一頁」回來的文章：頁面自己記下這次是不是從往返快取回來（pageshow 的 persisted），
# 測試才分得出瀏覽器有沒有真的用往返快取
BACK_ARTICLE = """<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Harbor Diary</title>
<script>window.addEventListener("pageshow", function (e) {
  if (e.persisted) document.documentElement.setAttribute("data-restored", "1");
});</script></head><body>
<h1 id="b0">Harbor Diary</h1>
<p id="b1">The ferry left the harbor at seven, carrying mail and a few sleepy passengers.</p>
<p id="b2">By the time it reached the island, the fog had lifted from the water.</p>
<p id="b3">A boy on the pier waved at the captain and ran back to the village.</p>
<p id="b4">In the evening the same ferry brought back baskets of fish and fresh bread.</p>
<p><a id="next" href="/back-next">Read the next entry</a></p>
</body></html>"""

BACK_NEXT = """<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Next Entry</title></head><body>
<h1>Next Entry</h1><p id="n1">Nothing much happened on the second day.</p>
</body></html>"""

# 「最多兩行」的標題（樣式表）與固定高度的摘要（行內樣式）：翻譯時 Cocogo 解開，關掉翻譯後要恢復
CLAMP = """<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Clamped Cards</title>
<style>.clamp{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;width:260px}</style>
</head><body>
<h2 id="c1" class="clamp">A very long card title about the old lighthouse keeper who kept the lamp burning through every storm of the winter</h2>
<p id="c2" style="max-height: 40px; overflow: hidden">The summary under the card is cut to a fixed height by the page itself, so only the first lines show.</p>
</body></html>"""

# 原樣保留的內容：只有一段指令的清單項目、行內與獨立的 KaTeX 公式（照 KaTeX 的輸出縮寫）
KATEX_X = (
    '<span class="katex"><span class="katex-mathml"><math xmlns="http://www.w3.org/1998/Math/MathML">'
    "<semantics><mrow><mi>x</mi><mo>=</mo><mn>1</mn></mrow>"
    '<annotation encoding="application/x-tex">x=1</annotation></semantics></math></span>'
    '<span class="katex-html" aria-hidden="true"><span class="base"><span class="mord mathnormal">x</span>'
    '<span class="mrel">=</span></span><span class="base"><span class="mord">1</span></span></span></span>'
)
VERBATIM = f"""<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Setup Notes</title>
<style>.katex-display{{display:block;text-align:center}}</style></head><body>
<h1 id="v0">Setup Notes</h1>
<ul><li id="v1"><code>npm install --save-dev harbor-tools</code></li>
<li id="v2">Install the packages before you build the project.</li></ul>
<p id="v3">Let {KATEX_X} be the starting value of the counter.</p>
<p id="v4"><span class="katex-display">{KATEX_X}</span></p>
<p id="v5">The counter grows by one every time a boat arrives.</p>
</body></html>"""


# 仿 YouTube 影片頁（第 21、23、27 組，網址由 context.route 回應）：只有 Cocogo 字幕功能用得到的部分——
# 播放器的 video、控制列與 CC 按鈕、廣告容器、右邊的欄位（字幕清單放在那裡）、
# ytInitialPlayerResponse 裡的字幕軌清單。
# CC 開著：<head> 裡的腳本一開始就送出字幕請求，跟打開影片時 CC 已經開著的 YouTube 播放器一樣，
# 比擴充功能的內容腳本（document_idle）早。網址加上 &cc=off 就是 CC 關著打開影片，播放器不要字幕。
# 它不是真的 YouTube：影片是畫布畫出來的（__playVideo）或一段沒有聲音的錄音（__loadSeekable，可以跳時間），
# 也不驗證 pot 權杖。
YOUTUBE_VIDEO = "e2eVideo001"
YOUTUBE_NEXT_VIDEO = "e2eVideo002"
# 句子多、長短不一的影片：右邊的字幕清單要捲，才測得到跳過去之後有沒有跟上
YOUTUBE_LONG_VIDEO = "e2eVideo003"
YOUTUBE_LINES = {
    YOUTUBE_VIDEO: [
        "Hello there and welcome to the harbor tour.",
        "Today we follow the boats out to sea.",
        "The tide is turning faster than usual.",
    ],
    YOUTUBE_NEXT_VIDEO: [
        "The next video starts at the lighthouse.",
        "Its keeper has lived there for forty years.",
    ],
    YOUTUBE_LONG_VIDEO: [
        f"Boat number {number} left the harbor before sunrise"
        + (
            " and nobody on the pier could say when the crew would come back with the morning catch."
            if number % 3 == 0
            else "."
        )
        for number in range(1, 81)
    ],
}


def youtube_timedtext(video_id):
    """json3 格式的字幕：每句 3 秒，從 0 秒開始。"""
    lines = YOUTUBE_LINES.get(video_id, ["No captions."])
    events = [
        {"tStartMs": index * 3000, "dDurationMs": 3000, "segs": [{"utf8": text}]}
        for index, text in enumerate(lines)
    ]
    return json.dumps({"events": events})


def youtube_watch(video_id):
    player_response = json.dumps(
        {
            "captions": {
                "playerCaptionsTracklistRenderer": {
                    "captionTracks": [
                        {
                            "baseUrl": f"https://www.youtube.com/api/timedtext?v={video_id}&lang=en",
                            "languageCode": "en",
                            "name": {"simpleText": "English"},
                        }
                    ]
                }
            },
            "videoDetails": {"shortDescription": "A harbor tour."},
        }
    )
    return """<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Harbor Tour - YouTube</title>
<script>
  window.__cc = { requests: [], data: {} };
  // 播放器要字幕（XMLHttpRequest，跟 YouTube 一樣）；記下送出時攔截器裝好了沒有
  window.__requestCaptions = function (videoId, tag) {
    var hooked = String(XMLHttpRequest.prototype.open).indexOf("[native code]") < 0;
    return new Promise(function (resolve) {
      var xhr = new XMLHttpRequest();
      xhr.open("GET", "/api/timedtext?v=" + videoId + "&lang=en&fmt=json3&pot=E2EPOT&c=WEB&tag=" + tag);
      xhr.addEventListener("load", function () {
        window.__cc.requests.push({ tag: tag, video: videoId, hookedWhenSent: hooked, status: xhr.status });
        resolve();
      });
      xhr.send();
    });
  };
  // 數 Cocogo 的攔截器把每個請求的字幕送出幾次
  window.addEventListener("message", function (event) {
    var data = event.data;
    if (data && data.type === "COCOGO_XHR_DATA_YOUTUBE") {
      var tag = new URL(data.url).searchParams.get("tag");
      window.__cc.data[tag] = (window.__cc.data[tag] || 0) + 1;
    }
  });
  // CC 已經開著：一載入就要字幕；CC 關著（&cc=off）時播放器不要字幕
  var ccOff = new URLSearchParams(location.search).get("cc") === "off";
  if (!ccOff) window.__requestCaptions(new URLSearchParams(location.search).get("v"), "initial");
  document.addEventListener("DOMContentLoaded", function () {
    if (ccOff) document.querySelector("button.ytp-subtitles-button").setAttribute("aria-pressed", "false");
  });
  // 滑鼠停在縮圖上的預覽播放器：CC 關著也會替那部影片要字幕
  window.__previewCaptions = function (videoId) { return window.__requestCaptions(videoId, "preview"); };
  // 站內點進一部影片、CC 關著：只有網址與 yt-navigate-finish，播放器不要字幕
  window.__openWithCcOff = function (videoId) {
    history.pushState({}, "", "/watch?v=" + videoId);
    window.dispatchEvent(new Event("yt-navigate-finish"));
  };
  // 使用者打開 CC；YouTube 預覽時要過的字幕有時直接沿用，不會再送一次請求
  window.__turnCcOn = function () {
    document.querySelector("button.ytp-subtitles-button").setAttribute("aria-pressed", "true");
  };
  // 使用者按 YouTube 的 CC 按鈕：切換開關，打開時播放器去要字幕
  document.addEventListener("click", function (event) {
    var button = event.target.closest("button.ytp-subtitles-button");
    if (!button) return;
    var on = button.getAttribute("aria-pressed") !== "true";
    button.setAttribute("aria-pressed", String(on));
    if (on) window.__requestCaptions(new URLSearchParams(location.search).get("v"), "click");
  });
  // 離開影片頁（例如回首頁）：沒有影片編號
  window.__leaveVideo = function () {
    history.pushState({}, "", "/");
    window.dispatchEvent(new Event("yt-navigate-finish"));
  };
  // 讓影片真的播起來（畫布的串流，沒有聲音），滑鼠停在字幕上時的暫停與接著播才測得到
  window.__playVideo = function () {
    var canvas = document.createElement("canvas"), hue = 0;
    canvas.width = 640;
    canvas.height = 360;
    var context = canvas.getContext("2d");
    setInterval(function () {
      hue = (hue + 5) % 360;
      context.fillStyle = "hsl(" + hue + ", 40%, 30%)";
      context.fillRect(0, 0, canvas.width, canvas.height);
    }, 50);
    var video = document.querySelector("video");
    video.srcObject = canvas.captureStream(20);
    return video.play();
  };
  // 換成可以跳時間的影片：一段沒有聲音的錄音（畫布的串流不能設定 currentTime）
  window.__loadSeekable = function (seconds) {
    var rate = 8000, size = seconds * rate, bytes = new Uint8Array(44 + size).fill(128);
    var view = new DataView(bytes.buffer);
    var text = function (at, value) {
      for (var i = 0; i < value.length; i += 1) bytes[at + i] = value.charCodeAt(i);
    };
    text(0, "RIFF"); view.setUint32(4, 36 + size, true); text(8, "WAVEfmt ");
    view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
    view.setUint32(24, rate, true); view.setUint32(28, rate, true);
    view.setUint16(32, 1, true); view.setUint16(34, 8, true);
    text(36, "data"); view.setUint32(40, size, true);
    var video = document.querySelector("video");
    return new Promise(function (resolve) {
      video.addEventListener("loadedmetadata", function () { resolve(video.duration); }, { once: true });
      video.src = URL.createObjectURL(new Blob([bytes], { type: "audio/wav" }));
    });
  };
  // 控制列收起或出現（YouTube 滑鼠停著約 3 秒後自己收起）
  window.__hideControls = function (hidden) {
    document.querySelector(".html5-video-player").classList.toggle("ytp-autohide", hidden);
  };
  // 使用者把 CC 關掉再打開：播放器再要一次字幕
  window.__toggleCC = function () {
    var button = document.querySelector("button.ytp-subtitles-button");
    button.setAttribute("aria-pressed", "false");
    return new Promise(function (resolve) {
      setTimeout(function () {
        button.setAttribute("aria-pressed", "true");
        window.__requestCaptions(new URLSearchParams(location.search).get("v"), "toggle").then(resolve);
      }, 300);
    });
  };
  // 站內換到另一部影片：新影片的字幕先回來，網址與 yt-navigate-finish 之後才換。
  // 攔截器的訊息是非同步送到的：等它送出、內容腳本也收到了（那時網址還是上一部影片）再換網址，
  // 最多等 3 秒（攔截器沒裝上時照樣換，測試會在後面的檢查失敗）
  window.__navigateTo = function (videoId) {
    return window.__requestCaptions(videoId, "next").then(function () {
      return new Promise(function (resolve) {
        var started = Date.now();
        (function wait() {
          if (window.__cc.data.next) setTimeout(resolve, 300);
          else if (Date.now() - started > 3000) resolve();
          else setTimeout(wait, 50);
        })();
      });
    }).then(function () {
      history.pushState({}, "", "/watch?v=" + videoId);
      window.dispatchEvent(new Event("yt-navigate-finish"));
    });
  };
</script>
<style>
  /* 尺寸比照 YouTube 的小播放器：控制列高 48px，收起來時只是看不見、位置還在 */
  html { font-size: 10px; }
  body { margin: 0; display: flex; gap: 16px; }
  .html5-video-player { position: relative; width: 640px; height: 360px; overflow: hidden; background: #000; }
  .html5-video-player:fullscreen { width: 100%; height: 100%; }
  .ytp-chrome-bottom { position: absolute; left: 12px; right: 12px; bottom: 0; height: 48px; display: flex; justify-content: space-between; }
  .ytp-autohide .ytp-chrome-bottom { opacity: 0; }
  .ytp-left-controls, .ytp-right-controls { height: 48px; }
  #secondary-inner { width: 330px; }
</style>
</head><body>
<div id="container"><div class="html5-video-player">
  <div class="html5-video-container"><video muted width="640" height="360"></video></div>
  <div id="ytp-caption-window-container"></div>
  <div class="ytp-chrome-bottom"><div class="ytp-left-controls"></div><div class="ytp-right-controls">
    <button class="ytp-subtitles-button" aria-pressed="true">CC</button>
  </div></div>
  <div class="video-ads"></div>
</div></div>
<div id="secondary-inner"></div>
<script>var ytInitialPlayerResponse = PLAYER_RESPONSE;</script>
</body></html>""".replace("PLAYER_RESPONSE", player_response)


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        if self.path.startswith("/article"):
            body = ARTICLE
        elif self.path.startswith("/long"):
            body = long_article()
        elif self.path.startswith("/shadow"):
            body = SHADOW
        elif self.path.startswith("/road"):
            body = LONG_ARTICLE
        elif self.path.startswith("/framed"):
            body = FRAMED.replace("{port}", str(self.server.server_address[1]))
        elif self.path.startswith("/editor"):
            body = EDITOR
        elif self.path.startswith("/back-next"):
            body = BACK_NEXT
        elif self.path.startswith("/back-article"):
            body = BACK_ARTICLE
        elif self.path.startswith("/clamp"):
            body = CLAMP
        elif self.path.startswith("/verbatim"):
            body = VERBATIM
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
