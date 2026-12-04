#!/usr/bin/env python3
"""Cocogo E2E 煙霧測試。

把建置好的 Chrome 版（預設 build/chrome）載入真的 Chrome，翻譯服務換成本機的模擬伺服器
（mock_ai.py），在測試頁（pages.py）上實際操作一遍，檢查單元測試碰不到的整條路徑：
背景頁啟動、內容腳本、請求與解析、寫回 DOM、iframe 之間的同步。

用法（在 repo 根目錄）：

    pnpm build:chrome
    python3 e2e/run.py                      # 用 Playwright 內建的 Chromium
    python3 e2e/run.py --chrome /usr/bin/google-chrome --ext build/chrome
    python3 e2e/run.py --only 7             # 只跑第 7 組（仿 Kobo 閱讀器）

不會連到任何外部網站，也不需要 API 金鑰。細節見 e2e/README.md。
"""

import argparse
import asyncio
import json
import os
import sys
import tempfile
import urllib.request
from pathlib import Path

from playwright.async_api import async_playwright

import mock_ai
import pages

REPO_ROOT = Path(__file__).resolve().parent.parent
SETTING_KEY = "Cocogo_setting_v2"
RULES_CACHE_PREFIX = "Cocogo_rulescache_"
TEST_API_KEY = "sk-e2e-test-0000"
KOBO_ORIGIN = "https://readnow.kobo.com"

RESULTS = []
URLS = {"ai": "", "web": ""}


def check(name, ok, detail=""):
    """記錄一項檢查的結果；失敗時印出細節。"""
    RESULTS.append((name, bool(ok), str(detail)))
    suffix = f"  [{detail}]" if detail and not ok else ""
    print(("  PASS " if ok else "  FAIL ") + name + suffix)


def mock(path):
    """呼叫模擬翻譯服務的控制端點（/__mode、/__log、/__reset）。"""
    with urllib.request.urlopen(URLS["ai"] + path, timeout=5) as res:
        return json.loads(res.read().decode())


async def until(probe, timeout=12.0, interval=0.25):
    """重複呼叫 probe 直到回傳真值或逾時；回傳最後一次的結果。"""
    deadline = asyncio.get_event_loop().time() + timeout
    while True:
        value = await probe()
        if value or asyncio.get_event_loop().time() >= deadline:
            return value
        await asyncio.sleep(interval)


# ---------------------------------------------------------------------------
# 瀏覽器與擴充功能
# ---------------------------------------------------------------------------


async def launch(playwright, opts, profile=None):
    """啟動 Chrome 並載入擴充功能，回傳 (context, service worker, 擴充功能 ID)。

    profile 不給就用全新的設定檔；升級測試（upgrade.py）把設定檔放在自己的暫存資料夾，結束時一起刪掉。
    """
    args = [
        f"--disable-extensions-except={opts.ext}",
        f"--load-extension={opts.ext}",
        # 不連到任何外部網站：背景頁一安裝就會同步遠端規則檔，連得上網路時快取會被遠端那份蓋掉，
        # 第 9 組的前提（快取是內建規則）就不成立，結果也跟著網路狀況變。外部網域一律解析失敗；
        # 測試頁與模擬翻譯服務在 127.0.0.1，readnow.kobo.com 由 context.route 直接回應，不走 DNS。
        "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1 , EXCLUDE localhost",
    ]
    if hasattr(os, "geteuid") and os.geteuid() == 0:
        args.append("--no-sandbox")  # 以 root 執行（容器、CI）時 Chrome 需要這個旗標
    launch_opts = {"headless": not opts.headed, "args": args}
    if opts.chrome:
        launch_opts["executable_path"] = opts.chrome
        if not opts.headed:
            args.append("--headless=new")  # 舊的 headless 模式不載入擴充功能
    else:
        launch_opts["channel"] = "chromium"  # Playwright 內建 Chromium 的新 headless 模式
    context = await playwright.chromium.launch_persistent_context(
        profile or tempfile.mkdtemp(prefix="cocogo-e2e-"), **launch_opts
    )
    if not context.service_workers:
        await context.wait_for_event("serviceworker", timeout=15000)
    worker = context.service_workers[0]
    return context, worker, worker.url.split("/")[2]


def find_options_page(context):
    return next((page for page in context.pages if "options.html" in page.url), None)


async def options_page(context, ext_id):
    """取得設定頁：全新安裝時擴充功能會自己打開一次，等不到才手動開。"""

    async def opened():
        return find_options_page(context)

    page = await until(opened, timeout=6)
    auto_opened = page is not None
    if page is None:
        page = await context.new_page()
        await page.goto(f"chrome-extension://{ext_id}/options.html")
    await page.wait_for_load_state("domcontentloaded")

    async def stored():
        return await page.evaluate(
            "(key) => chrome.storage.local.get(key).then((r) => r[key] || null)",
            SETTING_KEY,
        )

    await until(stored, timeout=8)  # 等預設設定寫進 storage
    return page, auto_opened


async def get_setting(page):
    raw = await page.evaluate(
        "(key) => chrome.storage.local.get(key).then((r) => r[key])", SETTING_KEY
    )
    return json.loads(raw) if isinstance(raw, str) else raw


async def put_setting(page, setting):
    await page.evaluate(
        "([key, value]) => chrome.storage.local.set({ [key]: value })",
        [SETTING_KEY, json.dumps(setting, ensure_ascii=False)],
    )


async def configure(page, stream=True, patch=None):
    """把 OpenAI 服務指到模擬伺服器並填入測試金鑰；介面語言固定繁體中文。"""
    setting = await get_setting(page)
    for api in setting["transApis"]:
        if api["apiSlug"] == "OpenAI":
            api["url"] = URLS["ai"] + "/v1/chat/completions"
            api["key"] = TEST_API_KEY
            api["useStream"] = stream
    setting["uiLang"] = "zh_TW"
    if patch:
        patch(setting)
    await put_setting(page, setting)


async def send_action(worker, url_prefix, action):
    """從背景頁對分頁送指令，等同使用者按快捷鍵（例如 Alt+Q 送的是 toggle_translate）。"""
    return await worker.evaluate(
        """async ([prefix, action]) => {
          const tabs = await chrome.tabs.query({});
          const tab = tabs.find((t) => (t.url || "").startsWith(prefix));
          if (!tab) return "no tab";
          try {
            await chrome.tabs.sendMessage(tab.id, { action });
          } catch (err) {
            return "error: " + err.message;
          }
          return "ok";
        }""",
        [url_prefix, action],
    )


async def start(playwright, opts, mode="ok", stream=True, patch=None, url=None):
    """每個情境都用全新的設定檔：重設模擬服務、載入擴充功能、套用測試設定、開測試頁。"""
    mock("/__reset")
    mock("/__mode?m=" + mode)
    context, worker, ext_id = await launch(playwright, opts)
    options, auto_opened = await options_page(context, ext_id)
    header = await options.evaluate("document.body.innerText.split('\\n')[0]")
    await configure(options, stream=stream, patch=patch)
    page = await context.new_page()
    await page.set_viewport_size({"width": 1000, "height": 700})
    errors = []
    page.on("pageerror", lambda err: errors.append(str(err)[:200]))
    if url:
        await page.goto(url)
        await asyncio.sleep(1.0)  # 等內容腳本啟動
    return {
        "context": context,
        "worker": worker,
        "ext_id": ext_id,
        "page": page,
        "errors": errors,
        "auto_opened": auto_opened,
        "header": header,
    }


# ---------------------------------------------------------------------------
# 頁面狀態
# ---------------------------------------------------------------------------

# 每個段落的譯文狀態；own 表示譯文裡有這一段自己的原文開頭（模擬服務回的是「譯：」加原文）
PARAGRAPHS = """() => Array.from(document.querySelectorAll("h1, p")).map((el) => {
  const wrapper = el.querySelector("cocogo-t");
  const source = ((el.firstChild && el.firstChild.textContent) || "").trim().slice(0, 10);
  return {
    id: el.id || el.tagName,
    has: !!wrapper,
    busy: !!(wrapper && wrapper.querySelector("[aria-busy]")),
    retry: !!(wrapper && wrapper.querySelector(".cocogo-retry")),
    text: wrapper ? wrapper.innerText.trim() : "",
    html: wrapper ? wrapper.innerHTML : "",
    own: !!wrapper && wrapper.innerText.includes(source),
  };
})"""


async def settled_paragraphs(page, timeout=12.0):
    """等每個段落都有結果（譯文或重試圖示）再回傳狀態。"""

    async def probe():
        items = await page.evaluate(PARAGRAPHS)
        done = items and all(
            item["has"] and not item["busy"] and (item["retry"] or item["text"])
            for item in items
        )
        return items if done else None

    return (await until(probe, timeout=timeout)) or await page.evaluate(PARAGRAPHS)


def find(items, paragraph_id):
    return next(item for item in items if item["id"] == paragraph_id)


# ---------------------------------------------------------------------------
# 情境
# ---------------------------------------------------------------------------


async def scenario_page_translation(playwright, opts):
    print("1. 安裝與整頁翻譯")
    article = URLS["web"] + "/article.html"
    for stream in (True, False):
        label = "串流" if stream else "非串流"
        env = await start(playwright, opts, "ok", stream, url=article)
        if stream:
            check("全新安裝會自動打開設定頁", env["auto_opened"])
            check("設定頁標題是 Cocogo 加版本號", env["header"].startswith("Cocogo v"), env["header"])
        await send_action(env["worker"], URLS["web"], "toggle_translate")
        items = await settled_paragraphs(env["page"])
        check(
            f"{label}：每個段落都有自己的譯文",
            len(items) == 7 and all(i["own"] and not i["retry"] for i in items),
            [(i["id"], i["has"], i["own"], i["retry"]) for i in items],
        )
        p3, p4 = find(items, "p3")["html"], find(items, "p4")["html"]
        check(
            f"{label}：連結與 code 保留",
            '<a href="https://example.com/guide">' in p3 and "<code>make harbor</code>" in p3,
            p3[:200],
        )
        check(f"{label}：& 實體與 <i> 保留", "$5 &amp; go" in p4 and "<i>evening</i>" in p4, p4[:200])
        log = mock("/__log")
        check(
            f"{label}：請求帶金鑰，stream 旗標正確",
            bool(log) and all(e["auth"] == f"Bearer {TEST_API_KEY}" and e["stream"] == stream for e in log),
        )
        check(f"{label}：頁面沒有 JS 錯誤", not env["errors"], env["errors"])
        await env["context"].close()


async def scenario_skipped_segment(playwright, opts):
    print("2. 模型漏掉一段（依段落編號對位）")
    article = URLS["web"] + "/article.html"
    for stream in (True, False):
        label = "串流" if stream else "非串流"
        env = await start(playwright, opts, "skip1", stream, url=article)
        page = env["page"]
        await send_action(env["worker"], URLS["web"], "toggle_translate")
        items = await settled_paragraphs(page)
        # 被漏掉的是「超過 2 段的批次」裡的第 2 段；批次怎麼切受時序影響，從模擬服務的紀錄反查
        skipped = [e["texts"][1] for e in mock("/__log") if e["n_segments"] and e["n_segments"] > 2]
        sources = await page.evaluate(
            """() => Object.fromEntries(Array.from(document.querySelectorAll("h1, p")).map((el) =>
              [el.id || el.tagName, ((el.firstChild && el.firstChild.textContent) || "").trim().slice(0, 12)]))"""
        )
        expected = sorted(k for k, v in sources.items() if any(t.startswith(v) for t in skipped))
        retried = sorted(i["id"] for i in items if i["retry"])
        check(
            f"{label}：只有被漏掉的那一段顯示重試，其餘沒有錯位",
            len(skipped) >= 1 and retried == expected and all(i["own"] for i in items if i["id"] not in retried),
            f"expected={expected} retry={retried} own={[(i['id'], i['own']) for i in items]}",
        )
        await env["context"].close()


async def scenario_provider_error(playwright, opts):
    print("3. HTTP 200 裡夾帶「額度用完」")
    env = await start(playwright, opts, "error200", True, url=URLS["web"] + "/article.html")
    page = env["page"]
    await send_action(env["worker"], URLS["web"], "toggle_translate")
    items = await settled_paragraphs(page)
    check("每段都顯示重試圖示，沒有半段譯文", all(i["retry"] and i["text"] == "" for i in items))

    await page.locator("#p1 cocogo-t .cocogo-retry").hover()
    panel_js = """() => {
      const panel = Array.from(document.body.children).find((el) =>
        el.tagName === "SPAN" && el.classList.contains("notranslate") && el.style.display !== "none");
      if (!panel) return null;
      const button = panel.querySelector("button");
      return { text: panel.innerText, colors: panel.style.border + " " + (button ? button.style.border : "") };
    }"""

    async def panel_shown():
        return await page.evaluate(panel_js)

    panel = await until(panel_shown, timeout=4)
    check(
        "錯誤浮層顯示服務商的說明",
        bool(panel) and "You exceeded your current quota" in panel["text"] and "翻譯失敗" in panel["text"],
        panel,
    )
    check(
        "錯誤浮層用品牌色，不是舊的 KISS 藍",
        bool(panel) and "8, 145, 178" in panel["colors"] and "32, 156, 238" not in panel["colors"],
        panel,
    )

    mock("/__mode?m=ok")
    mock("/__reset")
    await page.locator("#p1 cocogo-t .cocogo-retry").click()

    async def p1_done():
        items = await page.evaluate(PARAGRAPHS)
        return items if find(items, "p1")["own"] else None

    items = (await until(p1_done, timeout=8)) or await page.evaluate(PARAGRAPHS)
    log = mock("/__log")
    check(
        "點重試只重送那一組",
        len(log) == 1 and log[0]["n_segments"] == 1 and find(items, "p1")["own"] and sum(i["retry"] for i in items) == 6,
        f"requests={[e['n_segments'] for e in log]} retry={sum(i['retry'] for i in items)}",
    )
    html = await page.evaluate("document.documentElement.outerHTML")
    check("金鑰沒有出現在網頁 DOM", TEST_API_KEY not in html)
    await env["context"].close()


async def scenario_rate_limit(playwright, opts):
    print("4. 限流與金鑰錯誤")
    article = URLS["web"] + "/article.html"
    env = await start(playwright, opts, "http429", True, url=article)
    await send_action(env["worker"], URLS["web"], "toggle_translate")

    async def all_translated():
        items = await env["page"].evaluate(PARAGRAPHS)
        return items if items and all(i["own"] and not i["retry"] for i in items) else None

    items = (await until(all_translated, timeout=15)) or await env["page"].evaluate(PARAGRAPHS)
    log = mock("/__log")
    gaps = [round(e["t"] - log[0]["t"], 2) for e in log]
    check(
        "429 加 Retry-After: 1：等約 1 秒後全部翻完",
        all(i["own"] and not i["retry"] for i in items) and len(gaps) >= 2 and gaps[1] >= 0.9,
        gaps,
    )
    await env["context"].close()

    env = await start(playwright, opts, "http401", True, url=article)
    await send_action(env["worker"], URLS["web"], "toggle_translate")
    items = await settled_paragraphs(env["page"])
    await asyncio.sleep(2.5)  # 留時間給可能的重試（不該有）
    log = mock("/__log")
    check(
        "401 不會重試轟炸（每批只送一次串流請求，不再改用非串流重送）",
        all(i["retry"] for i in items) and 1 <= len(log) <= 2,
        f"requests={len(log)}",
    )
    await env["context"].close()


async def scenario_input_and_tranbox(playwright, opts):
    print("5. 輸入框翻譯（Alt+I）")

    def to_chinese(setting):
        setting["inputRule"]["toLang"] = "zh-TW"  # 預設譯成英文，測試頁的文字本來就是英文

    env = await start(playwright, opts, "ok", False, patch=to_chinese, url=URLS["web"] + "/article.html")
    page, worker = env["page"], env["worker"]

    async def press_alt_i(selector):
        mock("/__reset")
        await page.click(selector)
        await asyncio.sleep(0.3)
        await page.keyboard.down("AltLeft")
        await page.keyboard.press("KeyI")
        await page.keyboard.up("AltLeft")

    await press_alt_i("#pw")
    await asyncio.sleep(2.5)
    password = await page.eval_on_selector("#pw", "(el) => el.value")
    check("密碼欄位不送出、內容不變", password == "hunter2-secret" and len(mock("/__log")) == 0, password)

    values = {}
    for selector in ("#t1", "#ta"):
        await press_alt_i(selector)

        async def translated(selector=selector):
            value = await page.eval_on_selector(selector, "(el) => el.value")
            return value if value.startswith("譯：") else None

        values[selector] = await until(translated, timeout=8)
    check("文字欄位與 textarea 會翻譯", all(values.values()), values)

    print("6. 劃詞翻譯框與 Popup")
    mock("/__reset")
    box = await page.eval_on_selector(
        "#p2", "(el) => { const r = el.getBoundingClientRect(); return [r.left, r.top, r.height]; }"
    )
    y = box[1] + box[2] / 2
    await page.mouse.move(box[0] + 5, y)
    await page.mouse.down()
    await page.mouse.move(box[0] + 300, y, steps=10)
    await page.mouse.up()
    await asyncio.sleep(0.8)
    await send_action(worker, URLS["web"], "open_tranbox")  # 等同按 Alt+S
    dialog_js = """() => {
      const root = document.querySelector("#cocogo-box").shadowRoot;
      const dialog = root.querySelector("[role=dialog]");
      return { label: dialog ? dialog.getAttribute("aria-label") : null, text: root.textContent };
    }"""

    async def box_translated():
        state = await page.evaluate(dialog_js)
        return state if "譯：An old fisherman" in state["text"] else None

    state = (await until(box_translated, timeout=8)) or await page.evaluate(dialog_js)
    check(
        "翻譯框是具名對話框並顯示譯文",
        state["label"] == "Cocogo 翻譯框" and "譯：An old fisherman" in state["text"],
        state["label"],
    )
    await page.keyboard.press("Escape")

    async def box_closed():
        return (await page.evaluate(dialog_js))["label"] is None

    check("按 Esc 關閉翻譯框", await until(box_closed, timeout=4))

    popup = await env["context"].new_page()
    popup_errors = []
    popup.on("pageerror", lambda err: popup_errors.append(str(err)[:200]))
    await popup.goto(f"chrome-extension://{env['ext_id']}/popup.html")

    async def popup_ready():
        text = await popup.evaluate("document.body.innerText")
        return text if "設定" in text else None

    text = await until(popup_ready, timeout=6)
    check("Popup 正常顯示（繁體中文）且沒有錯誤", bool(text) and "Cocogo" in text and not popup_errors, popup_errors)
    await popup.close()

    options = find_options_page(env["context"])
    setting = await get_setting(options)
    setting["uiLang"] = "en"
    await put_setting(options, setting)
    await options.reload()

    async def english_ui():
        text = await options.evaluate("document.body.innerText")
        return text if "Context Menus" in text else None

    text = (await until(english_ui, timeout=8)) or ""
    check(
        "英文介面的右鍵選單選項不顯示鍵名",
        "Simple Context Menus" in text and "Simple_context_menus" not in text,
    )
    await env["context"].close()


# 一章的狀態：文件型別、譯文容器數，以及 XML 文件容易出錯的幾段
CHAPTER_STATE = """() => {
  const q = (selector) => document.querySelector(selector);
  return {
    href: location.href,
    contentType: document.contentType,
    lowerTagName: document.body.tagName === "body",
    wrappers: document.querySelectorAll("cocogo-t").length,
    busy: document.querySelectorAll("cocogo-t [aria-busy]").length,
    retries: document.querySelectorAll(".cocogo-retry").length,
    imageInTranslation: !!q("p.map cocogo-t img"),
    supInTranslation: !!q("p.note cocogo-t sup"),
    strayXmlns: document.querySelectorAll("cocogo-t [xmlns]").length,
    markerCopies: document.querySelectorAll("cocogo-t .koboSpan").length,
    sameIdCount: document.querySelectorAll('[id="kobo.2.1"]').length,
    text: document.body.innerText,
  };
}"""


async def scenario_kobo_reader(playwright, opts):
    print("7. 仿 Kobo 閱讀器（外殼 #root，章節是 blob: 網址的 XHTML iframe）")
    env = await start(playwright, opts, "ok", True)
    page, worker = env["page"], env["worker"]
    shell = pages.kobo_shell()
    per_chapter = pages.WRAPPERS_PER_CHAPTER

    async def serve_shell(route):
        await route.fulfill(status=200, content_type="text/html; charset=utf-8", body=shell)

    # 不會真的連到 Kobo：這個網域的請求全部由測試頁回應，網址才比對得到閱讀器規則
    await env["context"].route(KOBO_ORIGIN + "/**", serve_shell)
    await page.goto(KOBO_ORIGIN + "/read/book-1")
    await asyncio.sleep(1.5)

    def chapter_frames():
        return [frame for frame in page.frames if frame != page.main_frame]

    async def chapter_states():
        """每一章的狀態；章節正在換頁（about:blank 換成 Blob）時讀不到，回傳 None。"""
        try:
            return [await frame.evaluate(CHAPTER_STATE) for frame in chapter_frames()]
        except Exception:  # noqa: BLE001  換頁中 frame 的執行環境會被換掉
            return None

    async def counts():
        states = await chapter_states()
        if states is None:
            return None
        top = await page.main_frame.evaluate('document.querySelectorAll("cocogo-t").length')
        return top, [state["wrappers"] for state in states]

    async def expect(name, chapters, timeout=10):
        expected = (0, chapters)

        async def probe():
            return (await counts()) == expected

        ok = await until(probe, timeout=timeout)
        check(name, ok, f"expected={expected} got={await counts()}")

    async def settled_states(timeout=10):
        """等每一章的譯文都寫完（沒有載入中的容器）再回傳狀態。"""

        async def probe():
            states = await chapter_states()
            return states if states and all(state["busy"] == 0 for state in states) else None

        return (await until(probe, timeout=timeout)) or (await chapter_states()) or []

    async def add_chapter(number, kind):
        await page.evaluate(
            "([n, kind, markup]) => window.addChapter(n, kind, markup)",
            [number, kind, pages.chapter(number)],
        )

    await expect("載入後不自動翻譯", [0, 0], timeout=4)
    states = await chapter_states() or []
    check(
        "章節是 blob: 網址的 XML 文件（tagName 小寫）",
        len(states) == 2
        and all(
            state["href"].startswith("blob:" + KOBO_ORIGIN)
            and state["contentType"] == pages.XHTML
            and state["lowerTagName"]
            for state in states
        ),
        [(state["href"][:30], state["contentType"]) for state in states],
    )

    await send_action(worker, KOBO_ORIGIN, "toggle_translate")
    await expect("開啟後：外殼不翻，兩章內文（含 header 標題與 div 段落）都翻", [per_chapter] * 2)
    first = ((await settled_states()) or [{}])[0]
    check(
        "XHTML 章節：帶行內圖片的段落有譯文，圖片留在譯文裡，沒有重試圖示",
        first.get("imageInTranslation") and first.get("retries") == 0,
        {key: first.get(key) for key in ("imageInTranslation", "retries")},
    )
    check(
        "XHTML 章節：註腳編號的上標留在譯文裡，沒有多帶 xmlns 屬性",
        first.get("supInTranslation") and first.get("strayXmlns") == 0,
        {key: first.get(key) for key in ("supInTranslation", "strayXmlns")},
    )
    sent = [text for entry in mock("/__log") for text in (entry.get("texts") or [])]
    plain = "It was the best of times in chapter 1, and the city was wide awake."
    check(
        "句子標記（span.koboSpan）不換成占位標籤，整段當一般文字送出",
        plain in sent,
        [text for text in sent if "best of times in chapter 1" in text],
    )
    check(
        "譯文裡沒有句子標記的複本，文件裡的 id 不重複",
        first.get("markerCopies") == 0 and first.get("sameIdCount") == 1,
        {key: first.get(key) for key in ("markerCopies", "sameIdCount")},
    )

    await add_chapter(3, pages.XHTML)
    await expect("翻頁新增的第 3 章自動跟著翻", [per_chapter] * 3)
    await send_action(worker, KOBO_ORIGIN, "toggle_translate")
    await expect("關閉後所有章節還原", [0] * 3)
    await add_chapter(4, pages.HTML)
    await asyncio.sleep(2.5)  # 留時間給新章節啟動；它不該開始翻譯
    await expect("關閉狀態下新增的第 4 章（HTML 的 Blob）維持原文", [0] * 4, timeout=1)
    await send_action(worker, KOBO_ORIGIN, "toggle_translate")
    await expect("再開啟：四章都翻", [per_chapter] * 4)

    await send_action(worker, KOBO_ORIGIN, "toggle_translate_only")
    await asyncio.sleep(1.5)
    await add_chapter(5, pages.SRCDOC)

    async def only_translations():
        states = await chapter_states()
        if not states or len(states) != 5:
            return None
        bodies = [state["text"] for state in states]
        ok = all(
            "譯：" in body and "It was the best" not in body.replace("譯：It was the best", "")
            for body in bodies
        )
        return bodies if ok else None

    bodies = await until(only_translations, timeout=10)
    check("僅顯示譯文：新增的第 5 章（srcdoc）也只顯示譯文", bool(bodies))
    states = await settled_states()
    check(
        "五章都沒有重試圖示",
        len(states) == 5 and all(state["retries"] == 0 for state in states),
        [state["retries"] for state in states],
    )
    resize_events = await page.evaluate("window.resizeEvents")
    check("章節不是多欄分頁：不請外殼重新排版", resize_events == 0, resize_events)
    check("閱讀器頁面沒有 JS 錯誤", not env["errors"], env["errors"])
    await env["context"].close()


async def scenario_trans_only_while_pending(playwright, opts):
    print("8. 譯文回來前切換「僅顯示譯文」")
    env = await start(playwright, opts, "slow", False, url=URLS["web"] + "/article.html")
    page, worker = env["page"], env["worker"]
    # 段落裡除了譯文容器以外還看得到的文字，也就是原文
    originals_js = """() => Array.from(document.querySelectorAll("h1, p")).map((el) =>
      Array.from(el.childNodes)
        .filter((node) => !(node.nodeType === 1 && node.tagName === "COCOGO-T"))
        .map((node) => node.textContent).join("").trim())"""

    await send_action(worker, URLS["web"], "toggle_translate")

    async def loading():
        items = await page.evaluate(PARAGRAPHS)
        return items and all(item["has"] for item in items) and any(item["busy"] for item in items)

    check("譯文還在載入中", await until(loading, timeout=4, interval=0.05))
    await send_action(worker, URLS["web"], "toggle_translate_only")
    items = await settled_paragraphs(page)
    originals = await page.evaluate(originals_js)
    check(
        "晚到的譯文也只顯示譯文，原文不留在頁面上",
        all(item["own"] and not item["retry"] for item in items) and not any(originals),
        originals,
    )

    await send_action(worker, URLS["web"], "toggle_translate_only")

    async def bilingual():
        return all(await page.evaluate(originals_js))

    check("切回雙語後每段的原文都放回來", await until(bilingual, timeout=5))
    check("頁面沒有 JS 錯誤", not env["errors"], env["errors"])
    await env["context"].close()


# 把規則快取改成 11/01 的建置留下的樣子：有 *.kobo.com，沒有閱讀器規則
DROP_READER_RULE = """async ([prefix, readerPattern]) => {
  const all = await chrome.storage.local.get(null);
  const key = Object.keys(all).find((name) => name.startsWith(prefix));
  if (!key) return null;
  const raw = all[key];
  const rules = typeof raw === "string" ? JSON.parse(raw) : raw;
  const kept = rules.filter((rule) => rule.pattern !== readerPattern);
  await chrome.storage.local.set({ [key]: typeof raw === "string" ? JSON.stringify(kept) : kept });
  return {
    removed: rules.length - kept.length,
    kobo: kept.map((rule) => rule.pattern).filter((pattern) => /kobo/.test(pattern)),
  };
}"""


async def scenario_stale_rules_cache(playwright, opts):
    print("9. 舊版建置留下的規則快取（有 *.kobo.com，沒有閱讀器規則）")
    env = await start(playwright, opts, "ok", True)
    page, worker = env["page"], env["worker"]
    options = find_options_page(env["context"])
    # 全新安裝的快取初值是這一版的內建規則；拿掉閱讀器規則，就是舊版建置沒同步過就升級上來的狀態
    state = await options.evaluate(DROP_READER_RULE, [RULES_CACHE_PREFIX, KOBO_ORIGIN + "/"])
    check(
        "規則快取裡的 Kobo 規則只剩 *.kobo.com 那一條",
        bool(state) and state["removed"] == 1 and len(state["kobo"]) == 1,
        state,
    )
    shell = pages.kobo_shell()

    async def serve_shell(route):
        await route.fulfill(status=200, content_type="text/html; charset=utf-8", body=shell)

    await env["context"].route(KOBO_ORIGIN + "/**", serve_shell)
    await page.goto(KOBO_ORIGIN + "/read/book-1")
    await asyncio.sleep(1.5)
    await send_action(worker, KOBO_ORIGIN, "toggle_translate")
    expected = (0, [pages.WRAPPERS_PER_CHAPTER] * 2)

    async def counts():
        try:
            top = await page.main_frame.evaluate('document.querySelectorAll("cocogo-t").length')
            chapters = [
                await frame.evaluate('document.querySelectorAll("cocogo-t").length')
                for frame in page.frames
                if frame != page.main_frame
            ]
        except Exception:  # noqa: BLE001  章節換頁中
            return None
        return top, chapters

    async def probe():
        return (await counts()) == expected

    ok = await until(probe, timeout=10)
    if ok:
        await asyncio.sleep(1.0)  # 外殼若被套到舊規則會晚一點才出現譯文，再確認一次
        ok = (await counts()) == expected
    check(
        "仍套用閱讀器規則：外殼不翻，章節標題與 div 段落都翻",
        ok,
        f"expected={expected} got={await counts()}",
    )
    await env["context"].close()


# 分頁排版裡一章的狀態；pageWidth 用來換算段落落在第幾頁，page 是目前翻到的頁。
# neededPages 照閱讀器的量法（範圍內每個方塊的右邊界減掉 body 左緣），untranslatedHere 是落在這一頁、還沒翻的段落
PAGED_STATE = """([pageWidth, page]) => {
  const root = document.documentElement;
  const paragraphs = Array.from(document.querySelectorAll("p"));
  const next = paragraphs.find((p) => !p.querySelector("cocogo-t"));
  const range = document.createRange();
  range.selectNodeContents(document.body);
  const left = document.body.getBoundingClientRect().left;
  let farthest = left;
  for (const rect of range.getClientRects()) farthest = Math.max(farthest, rect.right);
  const onPage = (p) =>
    Array.from(p.getClientRects()).some(
      (rect) => rect.right > page * pageWidth + 1 && rect.left < (page + 1) * pageWidth - 1
    );
  const last = paragraphs[paragraphs.length - 1];
  const lastRects = last ? Array.from(last.getClientRects()) : [];
  return {
    total: paragraphs.length,
    translated: paragraphs.filter((p) => p.querySelector("cocogo-t")).length,
    busy: document.querySelectorAll("cocogo-t [aria-busy]").length,
    untranslatedHere: paragraphs.filter((p) => onPage(p) && !p.querySelector("cocogo-t")).length,
    nextId: next ? next.id : null,
    nextPage: next ? Math.floor(next.getBoundingClientRect().left / pageWidth) : null,
    lastParagraphPage: lastRects.length
      ? Math.floor((lastRects[lastRects.length - 1].right - 1) / pageWidth)
      : null,
    scroll: [root.scrollLeft, root.scrollTop, document.body.scrollLeft, document.body.scrollTop],
    neededPages: Math.max(1, Math.ceil((farthest - left) / pageWidth)),
  };
}"""

READER_STATE = """() => ({
  pages: window.reader.pages,
  page: window.reader.page,
  resizeEvents: window.reader.resizeEvents,
  relayouts: window.reader.relayouts,
  pendingRelayout: window.reader.pendingRelayout,
})"""


async def scenario_paged_layout(playwright, opts):
    print("10. 仿閱讀器的分頁排版（多欄、量頁數、章節 iframe 不能捲動、resize 會重排）")
    env = await start(playwright, opts, "ok", True)
    page, worker = env["page"], env["worker"]
    shells = {
        "blocks": pages.paged_shell(pages.block_chapter()),
        "text": pages.paged_shell(pages.text_chapter()),
        "deaf": pages.paged_shell(pages.text_chapter(), relayout_on_resize=False),
    }

    async def serve_shell(route):
        kind = route.request.url.rsplit("/", 1)[-1]
        body = shells.get(kind, shells["blocks"])
        await route.fulfill(status=200, content_type="text/html; charset=utf-8", body=body)

    await env["context"].route(KOBO_ORIGIN + "/**", serve_shell)

    def chapter():
        return next(frame for frame in page.frames if frame != page.main_frame)

    async def chapter_eval(expression, arg=None):
        try:
            return await chapter().evaluate(expression, arg)
        except Exception:  # noqa: BLE001  章節換頁中
            return None

    async def chapter_state(page_index=0):
        return await chapter_eval(PAGED_STATE, [pages.PAGE_WIDTH, page_index])

    async def reader_state():
        return await page.evaluate(READER_STATE)

    async def page_settled():
        """目前這一頁的譯文都寫完、沒有排好還沒執行的重排、內容沒有超出閱讀器量到的頁數。"""
        reader = await reader_state()
        state = await chapter_state(reader["page"])
        if not state or state["busy"] or state["untranslatedHere"] or reader["pendingRelayout"]:
            return None
        return (reader, state) if state["neededPages"] <= reader["pages"] else None

    # A. 每欄一個定高區塊：擴充功能放進章節的容器不能讓閱讀器多量出一頁
    await page.goto(KOBO_ORIGIN + "/read/blocks")
    await page.wait_for_function("window.reader && window.reader.ready")

    async def box_ready():
        return await chapter_eval('!!document.getElementById("cocogo-box")')

    has_box = await until(box_ready, timeout=6)
    await page.evaluate("window.relayout()")
    measured = await page.evaluate("window.reader.pages")
    check(
        "擴充功能放進章節的容器不佔版面，閱讀器量到的頁數不變",
        has_box and measured == pages.BLOCK_PAGES,
        f"container={has_box} pages={measured} expected={pages.BLOCK_PAGES}",
    )

    # B. 好幾頁長的一章：譯文把章節撐長之後，擴充功能請閱讀器重新量頁數
    await page.goto(KOBO_ORIGIN + "/read/text")
    await page.wait_for_function("window.reader && window.reader.ready")
    await asyncio.sleep(1.5)
    original_pages = (await reader_state())["pages"]
    await send_action(worker, KOBO_ORIGIN, "toggle_translate")

    settled = await until(page_settled, timeout=12)
    await asyncio.sleep(1.5)  # 再等一下，確認沒有繼續往後翻
    reader = await reader_state()
    state = (await chapter_state(reader["page"])) or {}
    # 雙語對照時，這一頁的段落翻好會撐到下一頁，所以看再下一頁：沒有先翻的話，那裡是還沒翻的段落
    ahead = (await chapter_state(reader["page"] + 2)) or {}
    check(
        "只翻目前這一頁附近的段落，不是整章一次送出",
        0 < state.get("translated", 0) < state.get("total", 0),
        {key: state.get(key) for key in ("translated", "total")},
    )
    # 閱讀器的章節照文件順序先翻後面差不多一個畫面（src/libs/readAhead.js）：翻過去不用再等
    check(
        "後面的段落也先翻好了（這一頁的譯文撐到下一頁之後，再下一頁也已經翻好）",
        ahead.get("untranslatedHere") == 0,
        {"再下一頁還沒翻的段落": ahead.get("untranslatedHere"), "第一段沒翻的": ahead.get("nextId")},
    )
    check("擴充功能沒有捲動章節文件", state.get("scroll") == [0, 0, 0, 0], state.get("scroll"))
    check(
        "譯文把章節撐長之後，閱讀器重新量了頁數，內容沒有超出量到的範圍",
        bool(settled) and reader["relayouts"] >= 1 and state.get("neededPages", 99) <= reader["pages"],
        {"原本": original_pages, "量到": reader["pages"], "需要": state.get("neededPages"),
         "重排": reader["relayouts"]},
    )

    # 一頁一頁翻到閱讀器量到的最後一頁；每次翻之前先看下一頁是不是已經翻好
    turned = 0
    stalled = None
    not_ready = []
    for _ in range(4 * original_pages + 10):
        reader = await reader_state()
        if reader["page"] >= reader["pages"] - 1:
            break
        upcoming = (await chapter_state(reader["page"] + 1)) or {}
        if upcoming.get("untranslatedHere") != 0:
            not_ready.append((reader["page"] + 1, upcoming.get("untranslatedHere")))
        await page.evaluate("(n) => window.gotoPage(n)", reader["page"] + 1)
        turned += 1
        await asyncio.sleep(0.3)
        if not await until(page_settled, timeout=12):
            stalled = {"page": reader["page"] + 1, **(await reader_state())}
            break
    reader = await reader_state()
    state = (await chapter_state(reader["page"])) or {}
    check("翻頁之後新出現的段落接著翻，每一頁都等得到", stalled is None, stalled)
    check(
        "每次翻頁之前，下一頁都已經先翻好（翻過去不用看原文等譯文）",
        not not_ready,
        {"翻頁": turned, "沒先翻好的頁（頁碼, 沒翻的段落數）": not_ready},
    )
    check(
        "翻到閱讀器量到的最後一頁：每一段都翻到，最後一段落在量到的範圍內",
        state.get("translated") == state.get("total")
        and state.get("lastParagraphPage") is not None
        and state["lastParagraphPage"] < reader["pages"],
        {key: state.get(key) for key in ("translated", "total", "lastParagraphPage")}
        | {"量到": reader["pages"]},
    )
    # 每翻一頁最多一兩次（同一頁的譯文分批回來）；不會每寫一段就請，也不會停不下來
    check(
        "重排的次數有限（不會每次寫入都請、也不會一直請）",
        1 <= reader["relayouts"] <= 2 * turned + 2,
        {"翻頁": turned, "重排": reader["relayouts"], "resize": reader["resizeEvents"]},
    )
    bilingual_pages = reader["pages"]
    print(
        f"  （資訊）原本 {original_pages} 頁，雙語對照翻完是 {bilingual_pages} 頁；"
        f"翻了 {turned} 次頁，閱讀器重排 {reader['relayouts']} 次、收到 resize {reader['resizeEvents']} 次"
    )

    # C. 關掉翻譯，章節變短：閱讀器縮回原本的頁數（多兩頁以上才請，雙頁並排時多一頁是正常的）
    await send_action(worker, KOBO_ORIGIN, "toggle_translate")

    async def shrunk():
        reader = await reader_state()
        state = await chapter_state(0)
        if not state or state["translated"] or reader["pendingRelayout"]:
            return None
        return reader if reader["pages"] <= original_pages + 1 else None

    reader = (await until(shrunk, timeout=12)) or (await reader_state())
    check(
        "關掉翻譯之後，閱讀器縮回原本的頁數，最後不留一整排空白頁",
        bilingual_pages >= original_pages + 2 and reader["pages"] <= original_pages + 1,
        {"原本": original_pages, "雙語": bilingual_pages, "關掉後": reader["pages"]},
    )
    check("閱讀器頁面沒有 JS 錯誤", not env["errors"], env["errors"])

    # D. 不理會 resize 的閱讀器：最多請三次就停，不會一直送
    await page.goto(KOBO_ORIGIN + "/read/deaf")
    await page.wait_for_function("window.reader && window.reader.ready")
    await asyncio.sleep(1.5)
    before = (await reader_state())["resizeEvents"]
    await send_action(worker, KOBO_ORIGIN, "toggle_translate")

    async def translated_first_page():
        state = await chapter_state(0)
        return state if state and state["translated"] and not state["busy"] else None

    await until(translated_first_page, timeout=10)
    # 三輪（防抖 0.8 秒 + 等回應 3 秒）之後應該停了，再多等幾秒確認沒有繼續送
    await asyncio.sleep(14)
    sent = (await reader_state())["resizeEvents"] - before
    await asyncio.sleep(4)
    sent_later = (await reader_state())["resizeEvents"] - before
    check(
        "閱讀器不理會 resize：請了三次沒有回應就不再送",
        sent == 3 and sent_later == sent,
        {"14 秒內": sent, "再過 4 秒": sent_later},
    )
    check("閱讀器頁面沒有 JS 錯誤", not env["errors"], env["errors"])
    await env["context"].close()


# 個人規則的全域規則（pattern "*"）打開「掃描全部節點」：Shadow DOM 裡的段落要靠注入頁面的腳本通知
ENABLE_SCAN_ALL = """async (prefix) => {
  const all = await chrome.storage.local.get(null);
  const key = Object.keys(all).find((name) => name.startsWith(prefix));
  if (!key) return null;
  const raw = all[key];
  const rules = typeof raw === "string" ? JSON.parse(raw) : raw;
  const next = rules.map((rule) => (rule.pattern === "*" ? { ...rule, scanAll: "true" } : rule));
  await chrome.storage.local.set({ [key]: typeof raw === "string" ? JSON.stringify(next) : next });
  return next.filter((rule) => rule.scanAll === "true").length;
}"""

SHADOW_STATE = """() => {
  const host = document.getElementById("host");
  const inner = host && host.shadowRoot && host.shadowRoot.getElementById("inner");
  const wrapper = inner && inner.querySelector("cocogo-t");
  return {
    inner: !!inner,
    translated: wrapper ? wrapper.innerText.trim() : "",
    patched: !Element.prototype.attachShadow.toString().includes("[native code]"),
  };
}"""


async def scenario_shadow_root(playwright, opts):
    print("11. Shadow DOM 與網站偵測")
    env = await start(playwright, opts, "ok", False)
    page, worker = env["page"], env["worker"]
    options = find_options_page(env["context"])
    count = await options.evaluate(ENABLE_SCAN_ALL, "Cocogo_rules_v")
    check("全域規則打開了「掃描全部節點」", count == 1, count)

    url = URLS["web"] + "/shadow.html"
    await page.goto(url)
    await asyncio.sleep(1.0)
    await send_action(worker, URLS["web"], "toggle_translate")

    async def shadow_translated():
        state = await page.evaluate(SHADOW_STATE)
        return state if state["translated"].startswith("譯：") else None

    state = (await until(shadow_translated, timeout=12)) or await page.evaluate(SHADOW_STATE)
    check("注入頁面的腳本有執行（attachShadow 已換成會通知的版本）", state["patched"], state)
    check("之後才建立的 Shadow DOM 裡的段落也翻到了", state["translated"].startswith("譯：A paragraph inside"), state)

    # 🔒 網頁拿固定的擴充功能 ID 讀檔案：讀得到就能偵測有沒有裝 Cocogo。manifest 用了 use_dynamic_url，
    #    只有擴充功能自己（runtime.getURL）拿得到每次啟動都不同的網址
    probe = await page.evaluate(
        """async (id) => {
          try {
            const res = await fetch(`chrome-extension://${id}/injector-shadowroot.js`);
            return "loaded " + res.status;
          } catch (err) {
            return "blocked";
          }
        }""",
        env["ext_id"],
    )
    check("網頁用固定的擴充功能網址讀不到 Cocogo 的檔案", probe == "blocked", probe)
    check("頁面沒有 JS 錯誤", not env["errors"], env["errors"])
    await env["context"].close()


SCENARIOS = {
    "1": scenario_page_translation,
    "2": scenario_skipped_segment,
    "3": scenario_provider_error,
    "4": scenario_rate_limit,
    "5": scenario_input_and_tranbox,  # 第 5、6 組共用同一個瀏覽器
    "6": scenario_input_and_tranbox,
    "7": scenario_kobo_reader,
    "8": scenario_trans_only_while_pending,
    "9": scenario_stale_rules_cache,
    "10": scenario_paged_layout,
    "11": scenario_shadow_root,
}


def parse_args():
    parser = argparse.ArgumentParser(description="Cocogo E2E 煙霧測試")
    parser.add_argument(
        "--ext",
        default=str(REPO_ROOT / "build" / "chrome"),
        help="未封裝擴充功能的資料夾（預設 build/chrome）",
    )
    parser.add_argument(
        "--chrome",
        default=os.environ.get("COCOGO_E2E_CHROME", ""),
        help="Chrome／Chromium 執行檔；不給就用 Playwright 內建的 Chromium（也可設環境變數 COCOGO_E2E_CHROME）",
    )
    parser.add_argument("--headed", action="store_true", help="顯示瀏覽器視窗")
    parser.add_argument("--only", default="", help="只跑指定的組別，逗號分隔，例如 1,7")
    opts = parser.parse_args()
    opts.ext = str(Path(opts.ext).resolve())
    if not (Path(opts.ext) / "manifest.json").is_file():
        parser.error(f"{opts.ext} 裡沒有 manifest.json，請先執行 pnpm build:chrome 或用 --ext 指定資料夾")
    return opts


async def main():
    opts = parse_args()
    _, URLS["ai"] = mock_ai.start()
    _, URLS["web"] = pages.start()
    wanted = [key.strip() for key in opts.only.split(",") if key.strip()] or list(SCENARIOS)
    unknown = [key for key in wanted if key not in SCENARIOS]
    if unknown:
        sys.exit(f"沒有這些組別：{', '.join(unknown)}（可用的是 1 到 {len(SCENARIOS)}）")

    version = json.loads((Path(opts.ext) / "manifest.json").read_text(encoding="utf-8"))
    print(f"擴充功能：{opts.ext}（{version.get('version_name') or version.get('version')}）")
    done = []
    async with async_playwright() as playwright:
        for key in wanted:
            scenario = SCENARIOS[key]
            if scenario in done:
                continue
            done.append(scenario)
            await scenario(playwright, opts)

    failed = [result for result in RESULTS if not result[1]]
    print(f"\n結果：{len(RESULTS) - len(failed)} / {len(RESULTS)} 通過")
    for name, _, detail in failed:
        print(f"  FAILED: {name} | {detail[:300]}")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    asyncio.run(main())
