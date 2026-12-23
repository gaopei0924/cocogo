#!/usr/bin/env python3
"""Chrome 線上應用程式商店的截圖與小型宣傳圖。

把建置好的擴充功能載入 Chrome，翻譯服務換成本機的模擬伺服器（mock_ai.py，譯文改成這裡事先寫好的
繁體中文），在自己寫的示範頁上實際操作後截圖。畫面都是擴充功能真的畫出來的，只有譯文是固定的。

輸出（都是不帶透明度的 PNG，商店的規格）：
    01-ebook.png        1280x800  電子書章節的雙語對照
    02-panel.png        1280x800  文章頁的雙語對照與網頁內的 Cocogo 面板
    03-selection.png    1280x800  選取文字後的翻譯框
    04-privacy.png      1280x800  第一次打開設定頁的第三方服務說明
    promo-440x280.png   440x280   小型宣傳圖（不能分語系，中英文都放）

示範內容沒有著作權問題：電子書是珍・奧斯汀《傲慢與偏見》第一章開頭（1813 年出版，公有領域），
文章是自己寫的；中文都是自己翻的。示範頁掛在 .example 網域（RFC 2606 保留給範例用，不是任何真的網站），
由 Playwright 直接回應，Cocogo 面板的「套用到哪個網站」才不會顯示 127.0.0.1。浮動按鈕先隱藏，畫面比較乾淨。

用法（在 repo 根目錄，先 pnpm build:chrome）：

    python3 e2e/store_screenshots.py --chrome <Chrome for Testing> --out <資料夾>
    python3 e2e/store_screenshots.py --ui-lang en ...   # 英文介面

需要 Playwright 與 Pillow（pip install playwright pillow）；瀏覽器的要求跟 run.py 一樣。
"""

import argparse
import asyncio
import json
import os
import re
import sys
import tempfile
from pathlib import Path

from PIL import Image
from playwright.async_api import async_playwright

import mock_ai
import run

REPO_ROOT = Path(__file__).resolve().parent.parent
SHOT_SIZE = (1280, 800)
PROMO_SIZE = (440, 280)
SCALE = 2  # 用兩倍解析度截圖再縮小，字的邊緣比較乾淨

BOOK_TITLE = "Pride and Prejudice · Jane Austen"
EBOOK_PARAGRAPHS = [
    "It is a truth universally acknowledged, that a single man in possession of a good fortune, must be in want of a wife.",
    "However little known the feelings or views of such a man may be on his first entering a neighbourhood, this truth is so well fixed in the minds of the surrounding families, that he is considered the rightful property of some one or other of their daughters.",
    "“My dear Mr. Bennet,” said his lady to him one day, “have you heard that Netherfield Park is let at last?”",
    "Mr. Bennet replied that he had not.",
    "“But it is,” returned she; “for Mrs. Long has just been here, and she told me all about it.”",
    "Mr. Bennet made no answer.",
]

ARTICLE_TITLE = "Reading in a Second Language, One Paragraph at a Time"
ARTICLE_DEK = "Small habits that make long articles and novels feel less daunting."
ARTICLE_PARAGRAPHS = [
    "Reading in a language you are still learning can feel slow at first. You stop at every unfamiliar word, lose the thread of the sentence, and start again.",
    "Bilingual reading keeps you moving. The original paragraph stays on top, and the translation sits right below it, so you can check your understanding without leaving the page.",
    "Try reading the original first. Glance at the translation only when a sentence does not make sense, then read the original once more.",
    "Over time you will need the translation less often. Familiar phrases start to stand out, and whole paragraphs make sense on their own.",
]
SELECTION = "Glance at the translation only when a sentence does not make sense"
SITE_NAME = "Slow Reader Journal"
EBOOK_URL = "https://books.example/pride-and-prejudice/chapter-1.html"
ARTICLE_URL = "https://www.slowreader.example/reading-in-a-second-language.html"

# 模擬服務回的譯文（自己翻的）。key 是去掉多餘空白後的原文
TRANSLATIONS = {
    BOOK_TITLE: "傲慢與偏見 · 珍・奧斯汀",
    "Chapter 1": "第一章",
    EBOOK_PARAGRAPHS[0]: "一個家財萬貫的單身男子，必定想娶一位妻子——這是眾所公認的道理。",
    EBOOK_PARAGRAPHS[1]: "這樣的男子初到一個地方落腳時，無論他的心思與想法多麼不為人知，這個道理早已深植在左鄰右舍的心中，大家都認定他理所當然該歸自家某個女兒所有。",
    EBOOK_PARAGRAPHS[2]: "「親愛的班奈特先生，」有一天，班奈特太太對丈夫說，「你聽說了嗎？內瑟菲爾德莊園終於租出去了。」",
    EBOOK_PARAGRAPHS[3]: "班奈特先生回答說沒聽說。",
    EBOOK_PARAGRAPHS[4]: "「可是真的租出去了，」她接著說，「朗太太剛剛來過，什麼都跟我說了。」",
    EBOOK_PARAGRAPHS[5]: "班奈特先生沒有答腔。",
    ARTICLE_TITLE: "用第二語言閱讀，一次讀一段",
    ARTICLE_DEK: "幾個小習慣，讓長文章與小說不再那麼難以開始。",
    ARTICLE_PARAGRAPHS[0]: "用還在學的語言閱讀，一開始可能很慢：每遇到不認識的字就停下來，讀著讀著就跟不上句子，只好從頭再來。",
    ARTICLE_PARAGRAPHS[1]: "雙語對照能讓你一直讀下去。原文段落在上，譯文就在正下方，不用離開頁面就能確認自己有沒有讀懂。",
    ARTICLE_PARAGRAPHS[2]: "試著先讀原文。只有在句子讀不懂時才看一眼譯文，接著再讀一次原文。",
    ARTICLE_PARAGRAPHS[3]: "久而久之，你需要譯文的次數會越來越少。熟悉的片語會開始跳出來，整段文字也能自己讀懂。",
    SELECTION: "只有在句子讀不懂時才看一眼譯文",
    SITE_NAME: "慢讀者期刊",
}
MISSING = []


def normalize(text):
    return re.sub(r"\s+", " ", text or "").strip()


def demo_translate(text):
    """模擬服務的譯文：查表；查不到就照 mock_ai 原本的做法，並記下來（截圖前會檢查）。"""
    key = normalize(text)
    if key in TRANSLATIONS:
        return TRANSLATIONS[key]
    MISSING.append(key)
    return "譯：" + text


EBOOK_HTML = """<!doctype html><html lang="en"><head><meta charset="utf-8">
<title>Pride and Prejudice — Chapter 1</title>
<style>
  html { background: #f6f1e7; }
  body { margin: 0; color: #2b2925; font-family: Georgia, "Times New Roman", serif; }
  main { max-width: 700px; margin: 0 auto; padding: 52px 40px 80px; }
  .book { font: 600 14px/1.5 -apple-system, "Helvetica Neue", Arial, sans-serif;
          letter-spacing: .08em; color: #8a7d64; margin: 0 0 6px; }
  h1 { font-size: 34px; font-weight: 600; margin: 0 0 26px; }
  p { font-size: 19px; line-height: 1.65; margin: 0 0 18px; }
</style></head><body><main>
<p class="book">%(book)s</p>
<h1>Chapter 1</h1>
%(paragraphs)s
</main></body></html>"""

ARTICLE_HTML = """<!doctype html><html lang="en"><head><meta charset="utf-8">
<title>%(title)s</title>
<style>
  html { background: #ffffff; }
  body { margin: 0; color: #1f2933; font-family: -apple-system, "Helvetica Neue", Arial, sans-serif; }
  header { border-bottom: 1px solid #e4e7eb; padding: 18px 48px; font-weight: 700; font-size: 18px;
           letter-spacing: .02em; color: #334e68; }
  main { max-width: 720px; margin: 0 auto; padding: 40px 40px 80px; }
  body.left main { max-width: 640px; margin: 0 0 0 72px; }
  h1 { font-size: 36px; line-height: 1.2; margin: 0 0 12px; color: #102a43; }
  .dek { font-size: 19px; color: #52606d; margin: 0 0 28px; }
  p { font-size: 18px; line-height: 1.7; margin: 0 0 18px; }
</style></head><body>
<header>%(site)s</header>
<main>
<h1>%(title)s</h1>
<p class="dek">%(dek)s</p>
%(paragraphs)s
</main></body></html>"""


def build_pages():
    paragraphs = lambda items: "\n".join(f"<p>{text}</p>" for text in items)  # noqa: E731
    return {
        EBOOK_URL: EBOOK_HTML % {"book": BOOK_TITLE, "paragraphs": paragraphs(EBOOK_PARAGRAPHS)},
        ARTICLE_URL: ARTICLE_HTML
        % {
            "site": SITE_NAME,
            "title": ARTICLE_TITLE,
            "dek": ARTICLE_DEK,
            "paragraphs": paragraphs(ARTICLE_PARAGRAPHS),
        },
    }


DOCUMENTS = build_pages()


async def serve_demo_pages(context):
    """示範頁由 Playwright 直接回應：不經 DNS（外部網域都被擋掉），也不會真的連到任何網站。"""

    async def fulfill(route):
        url = route.request.url.split("?")[0]
        body = DOCUMENTS.get(url)
        if body is None:
            await route.fulfill(status=404, body="not found")
        else:
            await route.fulfill(status=200, content_type="text/html; charset=utf-8", body=body)

    await context.route(re.compile(r"^https://[^/]+\.example/"), fulfill)


# ---------------------------------------------------------------------------
# 瀏覽器
# ---------------------------------------------------------------------------


async def launch(playwright, opts):
    """跟 run.launch 一樣載入擴充功能、擋掉外部網域，只是視窗固定 1280x800、兩倍解析度。"""
    args = [
        f"--disable-extensions-except={opts.ext}",
        f"--load-extension={opts.ext}",
        "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1 , EXCLUDE localhost",
        "--hide-scrollbars",
    ]
    if hasattr(os, "geteuid") and os.geteuid() == 0:
        args.append("--no-sandbox")
    launch_opts = {
        "headless": not opts.headed,
        "args": args,
        "viewport": {"width": SHOT_SIZE[0], "height": SHOT_SIZE[1]},
        "device_scale_factor": SCALE,
    }
    if opts.chrome:
        launch_opts["executable_path"] = opts.chrome
        if not opts.headed:
            args.append("--headless=new")
    else:
        launch_opts["channel"] = "chromium"
    context = await playwright.chromium.launch_persistent_context(
        tempfile.mkdtemp(prefix="cocogo-shots-"), **launch_opts
    )
    if not context.service_workers:
        await context.wait_for_event("serviceworker", timeout=15000)
    worker = context.service_workers[0]
    return context, worker, worker.url.split("/")[2]


async def prepare(playwright, opts, consent="granted"):
    """全新安裝、OpenAI 指到模擬服務（有測試金鑰），介面語言與第三方服務的同意照參數。"""
    context, worker, ext_id = await launch(playwright, opts)
    await serve_demo_pages(context)
    options, _ = await run.options_page(context, ext_id)

    def patch(setting):
        setting["uiLang"] = opts.ui_lang
        setting["thirdPartyConsent"] = consent
        # 翻譯框固定放在文章下方（位置寫在下面的 Cocogo_tranbox），高度跟著內容
        setting["tranboxSetting"]["followSelection"] = False
        setting["tranboxSetting"]["autoHeight"] = True

    await run.configure(options, stream=False, patch=patch)
    await options.evaluate(
        """([fab, tranbox]) => chrome.storage.local.set({
             Cocogo_fab: JSON.stringify(fab),
             Cocogo_tranbox: JSON.stringify(tranbox),
           })""",
        [{"isHide": True}, {"w": 660, "h": 250, "x": 262, "y": 452}],
    )
    return context, worker, ext_id, options


TRANSLATED = """() => {
  const blocks = Array.from(document.querySelectorAll("main h1, main p"));
  return blocks.length > 0 && blocks.every((el) => {
    const wrapper = el.querySelector("cocogo-t");
    return wrapper && !wrapper.querySelector("[aria-busy]") && wrapper.innerText.trim();
  });
}"""


async def open_translated(context, worker, url):
    page = await context.new_page()
    await page.goto(url)
    await asyncio.sleep(1.0)  # 等內容腳本啟動
    await run.send_action(worker, url, "toggle_translate")

    async def done():
        return await page.evaluate(TRANSLATED)

    if not await run.until(done, timeout=15):
        raise RuntimeError(f"{url} 沒有翻完")
    await page.mouse.move(SHOT_SIZE[0] - 2, 2)  # 滑鼠移開，不留懸停狀態
    await asyncio.sleep(0.6)
    return page


def save(png_path, size):
    """兩倍解析度的截圖縮成商店要的尺寸，去掉透明度。"""
    with Image.open(png_path) as image:
        image.convert("RGB").resize(size, Image.LANCZOS).save(png_path, optimize=True)


async def shoot(page, out, name, size=SHOT_SIZE):
    path = out / name
    await page.screenshot(path=str(path))
    save(path, size)
    print(f"  {name}")


# ---------------------------------------------------------------------------
# 截圖
# ---------------------------------------------------------------------------


async def shot_ebook_and_panel(playwright, opts, out):
    context, worker, _, options = await prepare(playwright, opts)
    await options.close()

    page = await open_translated(context, worker, EBOOK_URL)
    await shoot(page, out, "01-ebook.png")
    await page.close()

    page = await open_translated(context, worker, ARTICLE_URL)
    await page.evaluate("document.body.classList.add('left')")  # 文章靠左，右邊放面板
    await run.send_action(worker, ARTICLE_URL, "toggle_popup")

    async def panel_open():
        return await page.evaluate(
            """() => Array.from(document.querySelectorAll("*")).some((el) =>
                 el.shadowRoot && el.shadowRoot.querySelector('input[name="apiSlug"]'))"""
        )

    if not await run.until(panel_open, timeout=8):
        raise RuntimeError("網頁內的 Cocogo 面板沒有打開")
    await asyncio.sleep(0.5)
    # 抓著面板的標題列拖到右上角（標題列左半部，避開關閉按鈕）
    bar = await page.evaluate(
        """() => {
          for (const el of document.querySelectorAll("*")) {
            const root = el.shadowRoot;
            if (!root || !root.querySelector('input[name="apiSlug"]')) continue;
            const handle = Array.from(root.querySelectorAll("*")).find((n) => n.style && n.style.cursor === "move");
            if (!handle) return null;
            const r = handle.getBoundingClientRect();
            return { x: r.left + 150, y: r.top + 18, left: r.left, top: r.top, width: r.width };
          }
          return null;
        }"""
    )
    if not bar:
        raise RuntimeError("找不到 Cocogo 面板的標題列")
    dx = SHOT_SIZE[0] - bar["width"] - 36 - bar["left"]
    dy = 84 - bar["top"]
    await page.mouse.move(bar["x"], bar["y"])
    await page.mouse.down()
    await page.mouse.move(bar["x"] + dx / 2, bar["y"] + dy / 2, steps=10)
    await page.mouse.move(bar["x"] + dx, bar["y"] + dy, steps=10)
    await page.mouse.up()
    await page.mouse.move(SHOT_SIZE[0] - 2, SHOT_SIZE[1] - 2)
    await asyncio.sleep(0.8)
    await shoot(page, out, "02-panel.png")
    await context.close()


async def shot_selection(playwright, opts, out):
    context, worker, _, options = await prepare(playwright, opts)
    await options.close()
    page = await context.new_page()
    await page.goto(ARTICLE_URL)
    await asyncio.sleep(1.0)

    # 只留第二、三段，翻譯框放在文章下方不擋到字
    await page.evaluate(
        "(() => { const ps = document.querySelectorAll('main p'); ps[4].remove(); ps[1].remove(); })()"
    )
    # 照使用者的做法：用滑鼠拖曳選取第三段的第二句，再按選取文字旁出現的翻譯按鈕
    ends = await page.evaluate(
        """(target) => {
          const p = Array.from(document.querySelectorAll("main p")).find((el) => el.textContent.includes(target));
          const node = p.firstChild;
          const start = node.textContent.indexOf(target);
          const range = document.createRange();
          range.setStart(node, start);
          range.setEnd(node, start + target.length);
          const rects = Array.from(range.getClientRects());
          const first = rects[0];
          const last = rects[rects.length - 1];
          return [first.left + 1, first.top + first.height / 2, last.right - 1, last.top + last.height / 2];
        }""",
        SELECTION,
    )
    await page.mouse.move(ends[0], ends[1])
    await page.mouse.down()
    await page.mouse.move(ends[2], ends[3], steps=12)
    await page.mouse.up()

    async def tran_button():
        return await page.evaluate(
            """() => {
              for (const el of document.querySelectorAll("*")) {
                const button = el.shadowRoot && el.shadowRoot.querySelector(".KT-tranbtn");
                if (button) {
                  const r = button.getBoundingClientRect();
                  return r.width ? [r.left + r.width / 2, r.top + r.height / 2] : null;
                }
              }
              return null;
            }"""
        )

    button = await run.until(tran_button, timeout=5)
    if button:
        await page.mouse.click(button[0], button[1])
    else:
        await run.send_action(worker, ARTICLE_URL, "open_tranbox")  # 等同按 Alt+S
    expected = TRANSLATIONS[SELECTION]

    async def box_ready():
        return await page.evaluate(
            """(expected) => {
              const host = document.querySelector("#cocogo-box");
              return !!(host && host.shadowRoot && host.shadowRoot.textContent.includes(expected));
            }""",
            expected,
        )

    if not await run.until(box_ready, timeout=10):
        raise RuntimeError("翻譯框沒有顯示譯文")
    await page.mouse.move(SHOT_SIZE[0] - 2, 2)
    await asyncio.sleep(0.8)
    await shoot(page, out, "03-selection.png")
    await context.close()


async def shot_privacy(playwright, opts, out):
    # 還沒決定要不要使用第三方服務：設定頁一打開就跳出說明
    context, _, ext_id, options = await prepare(playwright, opts, consent="unset")
    await options.goto(f"chrome-extension://{ext_id}/options.html")

    async def dialog_open():
        return await options.evaluate(
            """() => !!document.querySelector('[role="dialog"]')"""
        )

    if not await run.until(dialog_open, timeout=8):
        raise RuntimeError("設定頁沒有跳出第三方服務說明")
    await asyncio.sleep(0.8)
    await shoot(options, out, "04-privacy.png")
    await context.close()


def brand_mark_svg(size):
    mark = json.loads((REPO_ROOT / "src/config/brandMark.json").read_text(encoding="utf-8"))
    bounds, colors = mark["bounds"], mark["colors"]["active"]
    side = max(bounds["width"], bounds["height"]) / 0.86
    view_box = " ".join(
        str(round(n, 2))
        for n in (
            bounds["x"] + bounds["width"] / 2 - side / 2,
            bounds["y"] + bounds["height"] / 2 - side / 2,
            side,
            side,
        )
    )
    eye = mark["eye"]
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}" viewBox="{view_box}">'
        f'<path d="{mark["head"]}" fill="{colors["head"]}"/>'
        f'<path d="{mark["face"]}" fill="{colors["face"]}"/>'
        f'<circle cx="{eye["cx"]}" cy="{eye["cy"]}" r="{eye["r"]}" fill="{colors["eye"]}"/>'
        f'<path d="{mark["beak"]}" fill="{colors["beak"]}"/></svg>'
    )


# 小型宣傳圖不能分語系（中英文商店頁用同一張），所以中英文都放
PROMO_HEADLINE = "雙語對照閱讀"
PROMO_TAGLINE = "Bilingual reading, line by line"


async def shot_promo(playwright, opts, out):
    headline, tagline = PROMO_HEADLINE, PROMO_TAGLINE
    browser = await playwright.chromium.launch(
        executable_path=opts.chrome or None, headless=not opts.headed
    )
    page = await browser.new_page(
        viewport={"width": PROMO_SIZE[0], "height": PROMO_SIZE[1]}, device_scale_factor=SCALE
    )
    await page.set_content(
        f"""<!doctype html><html><head><meta charset="utf-8"><style>
          html, body {{ margin: 0; }}
          .tile {{ width: {PROMO_SIZE[0]}px; height: {PROMO_SIZE[1]}px; box-sizing: border-box;
                   display: flex; align-items: center; gap: 26px; padding: 0 34px;
                   background: radial-gradient(circle at 18% 30%, #155e75 0%, #0c4a5e 45%, #0b3442 100%);
                   font-family: -apple-system, "PingFang TC", "Helvetica Neue", Arial, sans-serif; }}
          .badge {{ flex: none; width: 140px; height: 140px; border-radius: 34px; background: #ffffff;
                    display: flex; align-items: center; justify-content: center;
                    box-shadow: 0 10px 28px rgba(0, 0, 0, .28); }}
          .name {{ color: #ffffff; font-weight: 800; font-size: 46px; letter-spacing: -.01em; line-height: 1; }}
          .headline {{ color: #a5f3fc; font-weight: 700; font-size: 21px; margin-top: 14px; }}
          .tagline {{ color: #e0f2fe; font-size: 15px; margin-top: 6px; opacity: .9; }}
        </style></head><body><div class="tile">
          <div class="badge">{brand_mark_svg(118)}</div>
          <div><div class="name">Cocogo</div>
               <div class="headline">{headline}</div>
               <div class="tagline">{tagline}</div></div>
        </div></body></html>"""
    )
    await shoot(page, out, "promo-440x280.png", PROMO_SIZE)
    await browser.close()


def parse_args():
    parser = argparse.ArgumentParser(description="Cocogo 商店截圖與宣傳圖")
    parser.add_argument("--ext", default=str(REPO_ROOT / "build" / "chrome"))
    parser.add_argument("--chrome", default=os.environ.get("COCOGO_E2E_CHROME", ""))
    parser.add_argument("--out", default=str(REPO_ROOT / "build" / "store-assets"))
    parser.add_argument("--ui-lang", default="zh_TW", choices=["zh_TW", "en"])
    parser.add_argument("--headed", action="store_true")
    opts = parser.parse_args()
    opts.ext = str(Path(opts.ext).resolve())
    if not (Path(opts.ext) / "manifest.json").is_file():
        parser.error(f"{opts.ext} 裡沒有 manifest.json，請先執行 pnpm build:chrome 或用 --ext 指定資料夾")
    return opts


async def main():
    opts = parse_args()
    out = Path(opts.out)
    out.mkdir(parents=True, exist_ok=True)
    mock_ai.translate = demo_translate
    _, run.URLS["ai"] = mock_ai.start()
    manifest = json.loads((Path(opts.ext) / "manifest.json").read_text(encoding="utf-8"))
    print(f"擴充功能：{opts.ext}（{manifest.get('version')}），介面語言 {opts.ui_lang}，輸出到 {out}")
    async with async_playwright() as playwright:
        await shot_ebook_and_panel(playwright, opts, out)
        await shot_selection(playwright, opts, out)
        await shot_privacy(playwright, opts, out)
        await shot_promo(playwright, opts, out)
    if MISSING:
        print("這些原文沒有準備譯文，截圖裡會是「譯：」開頭：")
        for text in dict.fromkeys(MISSING):
            print("  -", text[:120])
        sys.exit(1)


if __name__ == "__main__":
    asyncio.run(main())
