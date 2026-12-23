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
import re
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

from playwright.async_api import async_playwright

import mock_ai
import pages

REPO_ROOT = Path(__file__).resolve().parent.parent
SETTING_KEY = "Cocogo_setting_v2"
RULES_CACHE_PREFIX = "Cocogo_rulescache_"
HTTP_CACHE_NAME = "Cocogo_cache"  # 譯文快取（src/config/storage.js 的 CACHE_NAME）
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


async def launch(playwright, opts, profile=None, bfcache=False):
    """啟動 Chrome 並載入擴充功能，回傳 (context, service worker, 擴充功能 ID)。

    profile 不給就用全新的設定檔；升級測試（upgrade.py）把設定檔放在自己的暫存資料夾，結束時一起刪掉。
    bfcache=True 時允許往返快取（按「上一頁」時直接拿回離開前的頁面）：Playwright 預設會加
    --disable-back-forward-cache 把它關掉。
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
    if bfcache:
        launch_opts["ignore_default_args"] = ["--disable-back-forward-cache"]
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


async def start(playwright, opts, mode="ok", stream=True, patch=None, url=None, bfcache=False):
    """每個情境都用全新的設定檔：重設模擬服務、載入擴充功能、套用測試設定、開測試頁。"""
    mock("/__reset")
    mock("/__mode?m=" + mode)
    context, worker, ext_id = await launch(playwright, opts, bfcache=bfcache)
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


def sent_counts(log):
    """模擬服務的紀錄裡，每一段原文各被送出幾次（用來確認沒有多送、重送）。"""
    counts = {}
    for entry in log:
        for text in entry["texts"] or []:
            counts[text] = counts.get(text, 0) + 1
    return counts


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
        if stream:
            # 寫了字級會蓋掉使用者自訂譯文樣式（class）裡的字級；只有 Kobo 的章節需要寫（第 22 組）
            styled = await env["page"].evaluate('document.querySelectorAll("cocogo-t[style], .cocogo-inner[style]").length')
            check("一般網頁的譯文不寫行內樣式，字級自然跟著原文", styled == 0, styled)
        log = mock("/__log")
        check(
            f"{label}：請求帶金鑰，stream 旗標正確",
            bool(log) and all(e["auth"] == f"Bearer {TEST_API_KEY}" and e["stream"] == stream for e in log),
        )
        check(f"{label}：頁面沒有 JS 錯誤", not env["errors"], env["errors"])
        await env["context"].close()


async def scenario_skipped_segment(playwright, opts):
    print("2. 模型漏掉一段（自動補翻，依段落編號對位）")
    article = URLS["web"] + "/article.html"
    for stream in (True, False):
        label = "串流" if stream else "非串流"
        env = await start(playwright, opts, "skip1", stream, url=article)
        page = env["page"]
        await send_action(env["worker"], URLS["web"], "toggle_translate")
        items = await settled_paragraphs(page)
        log = mock("/__log")
        # 被漏掉的是「超過 2 段的批次」裡的第 2 段；批次怎麼切受時序影響，從模擬服務的紀錄反查
        skipped = [e["texts"][1] for e in log if e["n_segments"] and e["n_segments"] > 2]
        check(
            f"{label}：被漏掉的那一段自動補上，每一段都是自己的譯文、沒有重試圖示",
            len(skipped) >= 1 and len(items) == 7 and all(i["own"] and not i["retry"] for i in items),
            f"skipped={len(skipped)} items={[(i['id'], i['own'], i['retry']) for i in items]}",
        )
        # 補翻只送缺的那一段、只送一次、用一般請求；沒漏段的批次不多送任何請求
        top_ups = [e for e in log if e["texts"] and len(e["texts"]) == 1 and e["texts"][0] in skipped]
        sent = sent_counts(log)
        check(
            f"{label}：只補送被漏掉的那一段（一般請求、一次），其他段落都只送一次",
            len(top_ups) == len(skipped)
            and all(not e["stream"] for e in top_ups)
            and all(count == (2 if text in skipped else 1) for text, count in sent.items()),
            f"requests={[(e['n_segments'], e['stream']) for e in log]} sent={sorted(sent.values())}",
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
    label = await page.get_attribute("#p1 cocogo-t .cocogo-retry", "aria-label")
    check(
        "重試圖示有名稱，錯誤浮層說明按一個圖示會全部重試",
        label == "翻譯失敗，按一下重新翻譯" and bool(panel) and "共有 7 段翻譯失敗" in panel["text"],
        {"aria-label": label, "panel": panel},
    )

    mock("/__mode?m=ok")
    mock("/__reset")
    await page.locator("#p1 cocogo-t .cocogo-retry").click()

    async def all_done():
        items = await page.evaluate(PARAGRAPHS)
        return items if all(i["own"] and not i["retry"] for i in items) else None

    items = (await until(all_done, timeout=8)) or await page.evaluate(PARAGRAPHS)
    log = mock("/__log")
    texts = [text for entry in log for text in (entry.get("texts") or [])]
    # 額度用完不是暫時性的錯誤，不會自動補翻；按了才送，而且各組一起進批次佇列
    check(
        "點一個重試圖示：失敗的七段一起重送，每段只送一次",
        all(i["own"] and not i["retry"] for i in items)
        and len(texts) == 7
        and len(set(texts)) == 7
        and len(log) <= 2,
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

    print("6. 翻譯框與 Popup")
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


# 第二個翻譯服務：一樣指到模擬伺服器，金鑰不同，看請求的 Authorization 就知道是哪個服務送的
SECOND_API_SLUG = "OpenRouter"
SECOND_API_KEY = "sk-e2e-second-0000"


async def scenario_kobo_reader(playwright, opts):
    print("7. 仿 Kobo 閱讀器（外殼 #root，章節是 blob: 網址的 XHTML iframe）")

    def add_second_api(setting):
        for api in setting["transApis"]:
            if api["apiSlug"] == SECOND_API_SLUG:
                api["url"] = URLS["ai"] + "/v1/chat/completions"
                api["key"] = SECOND_API_KEY
                api["isDisabled"] = False

    env = await start(playwright, opts, "ok", True, patch=add_second_api)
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
    check("隱藏原文：新增的第 5 章（srcdoc）也只顯示譯文", bool(bodies))
    states = await settled_states()
    check(
        "五章都沒有重試圖示",
        len(states) == 5 and all(state["retries"] == 0 for state in states),
        [state["retries"] for state in states],
    )
    resize_events = await page.evaluate("window.resizeEvents")
    check("章節不是多欄分頁：不請外殼重新排版", resize_events == 0, resize_events)

    # 讀到一半在 Popup 換了翻譯服務與譯文樣式（Popup 一樣是送給分頁裡的每個 frame）：
    # 已經載入的章節當下就換；之後翻頁才建立的章節也要跟著，不能變回儲存的設定
    style_js = """() => Array.from(document.querySelectorAll(".cocogo-inner"))
      .map((el) => Array.from(el.classList).filter((c) => c !== "cocogo-inner").sort().join(" "))
      .filter((value, index, all) => all.indexOf(value) === index)"""
    first_style_before = await chapter_frames()[0].evaluate(style_js)
    mock("/__reset")
    put = await worker.evaluate(
        """async ([prefix, args]) => {
          const tabs = await chrome.tabs.query({});
          const tab = tabs.find((t) => (t.url || "").startsWith(prefix));
          if (!tab) return "no tab";
          try {
            await chrome.tabs.sendMessage(tab.id, { action: "trans_putrule", args });
          } catch (err) {
            return "error: " + err.message;
          }
          return "ok";
        }""",
        [KOBO_ORIGIN, {"apiSlug": SECOND_API_SLUG, "textStyle": "dash_box"}],
    )

    # 換了翻譯服務，已經載入的章節會整段重翻，新的樣式要等重翻完才出現
    async def first_restyled():
        try:
            styles = await chapter_frames()[0].evaluate(style_js)
        except Exception:  # noqa: BLE001
            return None
        return styles if styles and styles != first_style_before else None

    first_style = await until(first_restyled, timeout=15)
    await settled_states(timeout=15)
    check(
        "Popup 換了譯文樣式：已經載入的章節跟著換",
        put == "ok" and first_style and first_style != first_style_before,
        {"put": put, "before": first_style_before, "after": first_style},
    )
    await add_chapter(6, pages.XHTML)

    async def sixth_settled():
        states = await chapter_states()
        if not states or len(states) != 6:
            return None
        last = states[5]
        return last if last["wrappers"] == per_chapter and last["busy"] == 0 else None

    sixth = await until(sixth_settled, timeout=15)
    sixth_style = await chapter_frames()[5].evaluate(style_js) if sixth else None
    check(
        "換樣式之後才新增的第 6 章也用新的樣式",
        bool(sixth) and sixth_style == first_style,
        {"chapter1": first_style, "chapter6": sixth_style},
    )
    sixth_auth = {
        entry.get("auth")
        for entry in mock("/__log")
        if any("chapter 6" in (text or "") for text in (entry.get("texts") or []))
    }
    check(
        "換翻譯服務之後才新增的第 6 章送到新的服務",
        sixth_auth == {f"Bearer {SECOND_API_KEY}"},
        sixth_auth,
    )

    # 標題中間夾著一個空的 <a aria-hidden="true">（Kobo 規則忽略 aria-hidden）：
    # 整個標題一次送出，不會只把開頭的「Th」單獨送去翻；「隱藏原文」時標題的原文整個收起來
    await page.evaluate(
        "([n, kind, markup]) => window.addChapter(n, kind, markup)",
        [7, pages.XHTML, pages.heading_chapter(7)],
    )
    heading_js = """() => {
      const heading = document.getElementById("heading");
      if (!heading) return null;
      return {
        wrappers: heading.querySelectorAll("cocogo-t").length,
        busy: heading.querySelectorAll("cocogo-t [aria-busy]").length,
        original: Array.from(heading.childNodes)
          .filter((node) => !(node.nodeType === 1 && node.localName === "cocogo-t"))
          .map((node) => node.textContent).join("").trim(),
        translation: Array.from(heading.querySelectorAll(".cocogo-inner"))
          .map((node) => node.textContent).join(" | "),
      };
    }"""

    async def heading_settled():
        frames = chapter_frames()
        if len(frames) != 7:
            return None
        try:
            state = await frames[6].evaluate(heading_js)
        except Exception:  # noqa: BLE001  換頁中 frame 的執行環境會被換掉
            return None
        return state if state and state["wrappers"] and not state["busy"] else None

    heading = await until(heading_settled, timeout=15) or {}
    sent = [text for entry in mock("/__log") for text in (entry.get("texts") or [])]
    heading_sent = [text for text in sent if "Harbor" in text or text.strip() == "Th"]
    check(
        "標題中間夾著空的 aria-hidden 錨點：整個標題一次送出，不會只送開頭的「Th」",
        heading_sent == ["The Quiet Harbor"],
        heading_sent,
    )
    check(
        "這個標題只有一份譯文，隱藏原文時沒有殘留的原文",
        heading.get("wrappers") == 1 and heading.get("original") == "",
        heading,
    )
    check("閱讀器頁面沒有 JS 錯誤", not env["errors"], env["errors"])
    await env["context"].close()


async def scenario_trans_only_while_pending(playwright, opts):
    print("8. 譯文回來前切換「隱藏原文」")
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
        "short": pages.paged_shell(pages.short_chapter()),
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

    async def turn_to_last_page(max_turns):
        """一頁一頁翻到閱讀器量到的最後一頁；每次翻之前先看下一頁是不是已經翻好。

        回傳 (翻了幾次, 等不到譯文的那一頁或 None, 翻過去之前還沒翻好的頁)。
        """
        turned = 0
        stalled = None
        not_ready = []
        for _ in range(max_turns):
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
        return turned, stalled, not_ready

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

    turned, stalled, not_ready = await turn_to_last_page(4 * original_pages + 10)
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

    # E. 「隱藏原文」讀很多短段落的一章：原文收進譯文容器之後，先翻的份量還是照一個畫面的原文算，
    #    每次翻頁之前下一頁都已經翻好（2.2.2 把收起來的原文算成 0 個字，只領先約 600 個字）
    mock("/__mode?m=short")  # 譯文比原文短，只顯示譯文時一頁放得下更多段
    await page.goto(KOBO_ORIGIN + "/read/short")
    await page.wait_for_function("window.reader && window.reader.ready")
    await asyncio.sleep(1.5)
    short_pages = (await reader_state())["pages"]
    await send_action(worker, KOBO_ORIGIN, "toggle_translate_only")
    await until(page_settled, timeout=12)
    await asyncio.sleep(1.5)  # 再等一下，確認沒有繼續往後翻
    state = (await chapter_state(0)) or {}
    # 翻好的段落裡還看得到整句原文的有幾段（譯文只留原文開頭，句尾只有原文才有）
    originals_shown = await chapter_eval(
        """() => Array.from(document.querySelectorAll("p")).filter((p) =>
          p.querySelector("cocogo-t") && p.innerText.includes("that night")).length"""
    )
    check(
        "隱藏原文：翻好的段落只剩譯文，而且只先翻到下一頁附近，不是整章",
        originals_shown == 0 and 0 < state.get("translated", 0) < state.get("total", 0),
        {"還看得到原文": originals_shown, **{key: state.get(key) for key in ("translated", "total")}},
    )
    turned, stalled, not_ready = await turn_to_last_page(4 * short_pages + 10)
    reader = await reader_state()
    state = (await chapter_state(reader["page"])) or {}
    check("隱藏原文：翻頁之後新出現的段落接著翻，每一頁都等得到", stalled is None, stalled)
    check(
        "隱藏原文：每次翻頁之前，下一頁都已經先翻好",
        turned >= 3 and not not_ready,
        {"翻頁": turned, "沒先翻好的頁（頁碼, 沒翻的段落數）": not_ready},
    )
    check(
        "隱藏原文：翻到最後一頁，每一段都翻到",
        state.get("translated") == state.get("total"),
        {key: state.get(key) for key in ("translated", "total")},
    )
    print(f"  （資訊）短段落的一章原本 {short_pages} 頁，只顯示譯文翻了 {turned} 次頁到最後")
    mock("/__mode?m=ok")
    check("閱讀器頁面沒有 JS 錯誤", not env["errors"], env["errors"])
    await env["context"].close()


# 個人規則的全域規則（pattern "*"）改幾個欄位，下一次載入頁面時生效
PATCH_GLOBAL_RULE = """async ([prefix, patch]) => {
  const all = await chrome.storage.local.get(null);
  const key = Object.keys(all).find((name) => name.startsWith(prefix));
  if (!key) return null;
  const raw = all[key];
  const rules = typeof raw === "string" ? JSON.parse(raw) : raw;
  const next = rules.map((rule) => (rule.pattern === "*" ? { ...rule, ...patch } : rule));
  await chrome.storage.local.set({ [key]: typeof raw === "string" ? JSON.stringify(next) : next });
  return next.filter((rule) => rule.pattern === "*").length;
}"""

# 譯文元素算出來的樣式：synthesis 是 "none" 表示瀏覽器不會把沒有斜體字型的字硬壓歪
INNER_STYLE = """(selector) => {
  const inner = document.querySelector(selector + " cocogo-t .cocogo-inner");
  if (!inner) return null;
  const style = getComputedStyle(inner);
  const emphasis = inner.querySelector("i, em");
  return {
    lang: inner.getAttribute("lang"),
    synthesis: style.fontSynthesisStyle,
    fontStyle: style.fontStyle,
    emphasisStyle: emphasis ? getComputedStyle(emphasis).fontStyle : null,
    contentType: document.contentType,
  };
}"""

# 先用 window.__kept 記住當時的譯文容器；之後還連在頁面上，就表示沒有被清掉重做
KEEP_WRAPPERS = '() => { window.__kept = Array.from(document.querySelectorAll("cocogo-t")); }'
KEPT_WRAPPERS = """() => ({
  kept: window.__kept.length,
  connected: window.__kept.filter((el) => el.isConnected).length,
  wrappers: document.querySelectorAll("cocogo-t").length,
  ticks: window.anchorTicks,
})"""

# 長文章每一段的狀態；original 是段落裡譯文容器以外還看得到的文字，也就是原文
LONG_STATE = """() => {
  const paragraphs = Array.from(document.querySelectorAll("p"));
  const original = (el) => Array.from(el.childNodes)
    .filter((node) => !(node.nodeType === 1 && node.tagName === "COCOGO-T"))
    .map((node) => node.textContent).join("").trim();
  const inView = (el) => {
    const rect = el.getBoundingClientRect();
    return rect.bottom > 0 && rect.top < window.innerHeight;
  };
  const done = (el) => {
    const wrapper = el.querySelector("cocogo-t");
    return !!wrapper && !wrapper.querySelector("[aria-busy]") && !!wrapper.innerText.trim();
  };
  return {
    total: paragraphs.length,
    translated: paragraphs.filter(done).length,
    withOriginal: paragraphs.filter((el) => original(el)).map((el) => el.id),
    offscreen: paragraphs.filter((el) => !inView(el)).length,
    boxes: Object.fromEntries(paragraphs.map((el) => {
      const rect = el.getBoundingClientRect();
      return [el.id, [Math.round(rect.top), Math.round(rect.bottom)]];
    })),
    viewport: window.innerHeight,
  };
}"""

# 譯文第一行裡的一個點（滑鼠要停的位置），以及段落下方留白裡的一個點
HOVER_POINTS = """(id) => {
  const el = document.getElementById(id);
  const line = el.querySelector("cocogo-t .cocogo-inner").getClientRects()[0];
  return {
    text: [line.left + 60, line.top + line.height / 2],
    gap: [line.left + 60, el.getBoundingClientRect().bottom + 12],
  };
}"""

# 每 100 毫秒看一次這一段的原文有沒有顯示
ORIGINAL_SAMPLES = """async ([id, count]) => {
  const el = document.getElementById(id);
  const shown = () => Array.from(el.childNodes).some(
    (node) => !(node.nodeType === 1 && node.tagName === "COCOGO-T") && node.textContent.trim());
  const samples = [];
  for (let i = 0; i < count; i += 1) {
    samples.push(shown());
    if (i < count - 1) await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return samples;
}"""

# 分頁排版裡每一段的狀態：落在哪幾頁、譯文寫好了沒、原文（句子標記）是不是還在段落裡
PAGED_PARAGRAPHS = """(pageWidth) => Array.from(document.querySelectorAll("p")).map((p) => {
  const wrapper = p.querySelector("cocogo-t");
  const rects = Array.from(p.getClientRects()).filter((rect) => rect.width > 0 && rect.height > 0);
  return {
    id: p.id,
    pages: Array.from(new Set(rects.map((rect) => Math.floor((rect.left + 1) / pageWidth)))),
    translated: !!wrapper && !wrapper.querySelector("[aria-busy]") && !!wrapper.innerText.trim(),
    original: !!p.querySelector(":scope > .koboSpan"),
  };
})"""


async def scenario_dynamic_pages(playwright, opts):
    print("13. 會變動的網頁與譯文的顯示方式（載入更多、整頁切換顯示方式、懸停看原文、斜體）")
    env = await start(playwright, opts, "ok", True)
    page, worker, context = env["page"], env["worker"], env["context"]
    options = find_options_page(context)
    loop = asyncio.get_event_loop()
    local = {"feed": pages.FEED, "long": pages.long_read()}

    async def serve_local(route):
        body = local.get(route.request.url.rsplit("/", 1)[-1], "<p>404</p>")
        await route.fulfill(status=200, content_type="text/html; charset=utf-8", body=body)

    await context.route(URLS["web"] + "/x13/**", serve_local)

    def sent_texts():
        return [text for entry in mock("/__log") for text in (entry.get("texts") or [])]

    # A. 內容會變動的頁面：新加的內容才翻，前面翻好的不動
    await page.goto(URLS["web"] + "/x13/feed")
    await asyncio.sleep(1.0)
    await send_action(worker, URLS["web"], "toggle_translate")
    items = await settled_paragraphs(page)
    check(
        "動態頁：原有的標題與三段都翻好",
        len(items) == 4 and all(item["own"] and not item["retry"] for item in items),
        [(item["id"], item["own"]) for item in items],
    )
    style = await page.evaluate(INNER_STYLE, "#f1")
    check(
        "一般網頁（HTML）：繁體中文的譯文關掉合成斜體",
        bool(style) and style["lang"] == "zh-TW" and style["synthesis"] == "none",
        style,
    )
    await page.evaluate(KEEP_WRAPPERS)
    mock("/__reset")
    await page.evaluate("window.startAnchors()")
    await asyncio.sleep(2.2)
    await page.evaluate("window.stopAnchors()")
    await asyncio.sleep(0.6)
    kept = await page.evaluate(KEPT_WRAPPERS)
    check(
        "網頁每 200 毫秒放進空的文字節點、改空白：翻好的譯文沒有被清掉重做，也沒有新的請求",
        kept["ticks"] >= 8 and kept["connected"] == kept["kept"] == kept["wrappers"] == 4 and not mock("/__log"),
        {**kept, "請求": len(mock("/__log"))},
    )

    await page.evaluate("window.loadMore(2)")

    async def more_translated():
        items = await page.evaluate(PARAGRAPHS)
        done = len(items) == 6 and all(
            item["has"] and not item["busy"] and item["text"] for item in items
        )
        return items if done else None

    items = (await until(more_translated, timeout=10)) or await page.evaluate(PARAGRAPHS)
    await asyncio.sleep(0.8)  # 再等一下，確認沒有接著重掃
    kept = await page.evaluate(KEPT_WRAPPERS)
    sent = sent_texts()
    check(
        "載入更多：新加的兩段有譯文",
        len(items) == 6 and all(item["own"] and not item["retry"] for item in items),
        [(item["id"], item["has"], item["own"]) for item in items],
    )
    check(
        "載入更多：原有段落的譯文原封不動（還是同一個元素）",
        kept["connected"] == kept["kept"] == 4 and kept["wrappers"] == 6,
        kept,
    )
    check(
        "載入更多：只送出新加的兩段",
        sorted(sent) == [f"Post number {n} arrived after the page had loaded." for n in (4, 5)],
        sent,
    )

    # B. 比畫面長的文章：切換「隱藏原文」時，畫面外翻好的段落一起切換，正在讀的那一段留在原位
    patched = await options.evaluate(
        PATCH_GLOBAL_RULE, ["Cocogo_rules_v", {"transOnlyRevert": "true"}]
    )
    check("全域規則打開了「滑鼠停留時顯示原文」", patched == 1, patched)
    await page.goto(URLS["web"] + "/x13/long")
    await asyncio.sleep(1.0)
    await send_action(worker, URLS["web"], "toggle_translate")

    async def long_state():
        return await page.evaluate(LONG_STATE)

    async def all_translated():
        state = await long_state()
        return state if state["translated"] == state["total"] else None

    def reading(state):
        """畫面上離正中間最近的段落，也就是使用者正在讀的那一段。"""
        center = state["viewport"] / 2
        on_screen = {
            key: box for key, box in state["boxes"].items() if box[1] > 0 and box[0] < state["viewport"]
        }
        return min(
            on_screen,
            key=lambda key: max(on_screen[key][0] - center, 0) + max(center - on_screen[key][1], 0),
        )

    for _ in range(14):  # 一路捲到底，讓每一段都翻好
        if await all_translated():
            break
        await page.evaluate("window.scrollBy(0, 900)")
        await asyncio.sleep(0.6)
    await until(all_translated, timeout=10)
    await page.evaluate('document.getElementById("a20").scrollIntoView()')
    await asyncio.sleep(1.0)
    before = await long_state()
    check(
        "長文章：四十段都翻好，回到中間（畫面外還有二十段以上）",
        before["translated"] == before["total"] == 40
        and len(before["withOriginal"]) == 40
        and before["offscreen"] >= 20,
        {key: before[key] for key in ("translated", "total", "offscreen")},
    )
    mock("/__reset")
    focus = reading(before)
    await send_action(worker, URLS["web"], "toggle_translate_only")

    async def all_hidden():
        state = await long_state()
        return state if not state["withOriginal"] else None

    hidden = (await until(all_hidden, timeout=3, interval=0.1)) or await long_state()
    check(
        "切到「隱藏原文」：不用捲動，畫面外的段落也一起收起原文",
        not hidden["withOriginal"] and hidden["translated"] == 40,
        {"原文還在的段落": hidden["withOriginal"][:8], "translated": hidden["translated"]},
    )
    moved = hidden["boxes"][focus][0] - before["boxes"][focus][0]
    check(
        "前面二十段都變短了，正在讀的那一段留在原位",
        abs(moved) <= 3 and before["boxes"]["a1"][0] < hidden["boxes"]["a1"][0] - 200,
        {"段落": focus, "移動": moved, "第一段": [before["boxes"]["a1"][0], hidden["boxes"]["a1"][0]]},
    )

    # 滑鼠停在譯文上看原文：原文出現之後要一直留著
    async def original_shown(paragraph_id):
        return (await page.evaluate(ORIGINAL_SAMPLES, [paragraph_id, 1]))[0]

    async def shown_a21():
        return await original_shown("a21")

    async def hidden_a21():
        return not await original_shown("a21")

    async def shown_a22():
        return await original_shown("a22")

    async def hidden_a22():
        return not await original_shown("a22")

    # 原文比譯文短，顯示原文時下面的段落會往上移一點；兩段的位置都在還沒懸停時先量好
    first = await page.evaluate(HOVER_POINTS, "a21")
    second = await page.evaluate(HOVER_POINTS, "a22")
    await page.mouse.move(first["text"][0] - 8, first["text"][1])
    await page.mouse.move(*first["text"])
    appeared = await until(shown_a21, timeout=3, interval=0.05)
    samples = await page.evaluate(ORIGINAL_SAMPLES, ["a21", 20])
    check(
        "滑鼠停在譯文上：那一段的原文出現，停著不動的兩秒裡一直顯示、不會閃",
        appeared and all(samples),
        {"出現": appeared, "每 0.1 秒": samples},
    )
    await page.mouse.move(*second["text"], steps=4)
    left = await until(hidden_a21, timeout=2, interval=0.05)
    entered = await until(shown_a22, timeout=3, interval=0.05)
    check("移到下一段的譯文：上一段收起來，換這一段顯示原文", left and entered, [left, entered])
    await page.mouse.move(*second["gap"], steps=4)
    check("滑鼠移到段落外面：原文收起來", await until(hidden_a22, timeout=2, interval=0.05))
    await asyncio.sleep(0.5)

    middle = await long_state()
    focus = reading(middle)
    await send_action(worker, URLS["web"], "toggle_translate_only")

    async def all_back():
        state = await long_state()
        return state if len(state["withOriginal"]) == state["total"] else None

    back = (await until(all_back, timeout=3, interval=0.1)) or await long_state()
    moved = back["boxes"][focus][0] - middle["boxes"][focus][0]
    check(
        "切回雙語：每一段的原文都放回來，一樣不用捲動，正在讀的那一段留在原位",
        len(back["withOriginal"]) == 40 and back["translated"] == 40 and abs(moved) <= 3,
        {"原文": len(back["withOriginal"]), "段落": focus, "移動": moved},
    )
    await asyncio.sleep(0.8)
    check("來回切換顯示方式沒有重新送翻譯請求", not mock("/__log"), sent_texts()[:3])
    check("一般網頁沒有 JS 錯誤", not env["errors"], env["errors"])

    # C. 仿閱讀器的分頁排版（XHTML 章節）：讀到一半切換「隱藏原文」
    # 章節要夠長：後面的段落收起原文之後少兩頁以上，擴充功能才會請閱讀器重新量（見 src/libs/hostRelayout.js）
    shell = pages.paged_shell(pages.emphasis_chapter(22))

    async def serve_shell(route):
        await route.fulfill(status=200, content_type="text/html; charset=utf-8", body=shell)

    await context.route(KOBO_ORIGIN + "/**", serve_shell)
    await page.goto(KOBO_ORIGIN + "/read/emphasis")
    await page.wait_for_function("window.reader && window.reader.ready")
    await asyncio.sleep(1.5)

    def chapter():
        return next(frame for frame in page.frames if frame != page.main_frame)

    async def chapter_paragraphs():
        try:
            return await chapter().evaluate(PAGED_PARAGRAPHS, pages.PAGE_WIDTH)
        except Exception:  # noqa: BLE001  章節換頁中
            return None

    async def reader_state():
        return await page.evaluate(READER_STATE)

    async def near_translated():
        """目前這一頁和下一頁的段落都有譯文，沒有排好還沒執行的重排。"""
        reader = await reader_state()
        items = await chapter_paragraphs()
        if not items or reader["pendingRelayout"]:
            return None
        near = [item for item in items if set(item["pages"]) & {reader["page"], reader["page"] + 1}]
        if not near or not all(item["translated"] for item in near):
            return None
        return reader, items

    async def settle(timeout=25.0):
        """等到連續兩次（相隔 1.2 秒）看到的頁數、重排次數、譯文數、收起原文的段落數都一樣。"""
        deadline = loop.time() + timeout
        last = None
        while loop.time() < deadline:
            current = await near_translated()
            key = current and (
                current[0]["pages"],
                current[0]["relayouts"],
                sum(item["translated"] for item in current[1]),
                sum(item["original"] for item in current[1]),
            )
            if key and key == last:
                return current
            last = key
            await asyncio.sleep(1.2)
        return None

    def on_page(items, index):
        return [item["id"] for item in items if index in item["pages"]]

    await send_action(worker, KOBO_ORIGIN, "toggle_translate")
    check("閱讀器章節：第一頁和下一頁都翻好", bool(await until(near_translated, timeout=12)))
    quote = await chapter().evaluate(INNER_STYLE, "#it1")
    title = await chapter().evaluate(INNER_STYLE, "#it2")
    check(
        "XHTML 章節：整段斜體的引文，譯文仍是斜體樣式，但關掉合成斜體（中文字不會被壓歪）",
        bool(quote)
        and quote["contentType"] == pages.XHTML
        and quote["lang"] == "zh-TW"
        and quote["fontStyle"] == "italic"
        and quote["synthesis"] == "none",
        quote,
    )
    check(
        "XHTML 章節：句子裡的 <i> 留在譯文裡，一樣關掉合成斜體",
        bool(title) and title["emphasisStyle"] == "italic" and title["synthesis"] == "none",
        title,
    )

    # 先一頁一頁翻到最後，整章都翻好（之後內容長度只會因為切換顯示方式而變），再回到第 3 頁
    for _ in range(40):
        reader = await reader_state()
        items = (await chapter_paragraphs()) or []
        if items and all(item["translated"] for item in items) and reader["page"] >= reader["pages"] - 1:
            break
        if reader["page"] < reader["pages"] - 1:
            await page.evaluate("(n) => window.gotoPage(n)", reader["page"] + 1)
        await asyncio.sleep(0.3)
        await until(near_translated, timeout=12)
    await settle()
    await page.evaluate("window.gotoPage(2)")
    settled = await settle()
    reader, items = settled or (await reader_state(), (await chapter_paragraphs()) or [])
    current = reader["page"]
    here = on_page(items, current)
    check(
        "整章翻好後回到第 3 頁：每一段都是雙語對照（原文還在）",
        current == 2
        and bool(here)
        and bool(on_page(items, current + 1))
        and all(item["translated"] and item["original"] for item in items),
        {"page": current, "這一頁": here, "還沒翻": [i["id"] for i in items if not i["translated"]]},
    )
    mock("/__reset")
    await send_action(worker, KOBO_ORIGIN, "toggle_translate_only")

    async def switched():
        items = await chapter_paragraphs()
        return items and not items[-1]["original"]

    await until(switched, timeout=5, interval=0.1)
    settled = await settle()
    after_reader, after = settled or (await reader_state(), (await chapter_paragraphs()) or [])
    here_after = on_page(after, current)
    # 前面兩頁沒有動，這一頁開頭的段落位置就不會變；它收起原文後變短，後面的段落跟著補上來
    check(
        "讀到一半切到「隱藏原文」：閱讀器重排之後還停在原本那幾段",
        after_reader["page"] == current and bool(here_after) and here_after[0] in here[:2],
        {"之前": here, "之後": here_after},
    )
    # 擴充功能從畫面上第一段開始同步。從上一頁接過來的那一段瀏覽器不算在畫面上（只認它開頭的那一塊），
    # 所以這一頁的第一段切不切換都可以；它前面的一定照舊，它後面的一定已經切換
    ids = [item["id"] for item in after]
    first_here = ids.index(here[0]) if here and here[0] in ids else len(ids)
    behind = after[:first_here]
    onward = after[first_here + 1 :]
    ahead_page = [item for item in after if current + 1 in item["pages"]]
    check(
        "這一頁和後面每一段都已經只顯示譯文，不用等翻到",
        bool(onward) and not any(item["original"] for item in onward),
        [item["id"] for item in onward if item["original"]],
    )
    check(
        "下一頁在翻過去之前就已經是「隱藏原文」",
        bool(ahead_page) and all(item["translated"] and not item["original"] for item in ahead_page),
        [(item["id"], item["translated"], item["original"]) for item in ahead_page],
    )
    check(
        "前面幾頁照舊（章節不能捲動，一起變短的話會讀到別的地方去）",
        bool(behind) and all(item["original"] for item in behind),
        [(item["id"], item["original"]) for item in behind],
    )
    relayouts = after_reader["relayouts"] - reader["relayouts"]
    check(
        "整批切換只請閱讀器重排一兩次（不是每段一次），章節變短後頁數跟著減少",
        1 <= relayouts <= 2 and after_reader["pages"] <= reader["pages"] - 2,
        {"重排": relayouts, "頁數": [reader["pages"], after_reader["pages"]]},
    )
    check("切換顯示方式沒有重新送翻譯請求", not mock("/__log"), sent_texts()[:3])
    print(
        f"  （資訊）切換前第 {current + 1} 頁是 {here}，切換後是 {here_after}；"
        f"頁數 {reader['pages']} → {after_reader['pages']}，閱讀器重排 {relayouts} 次"
    )

    # 翻回前一頁：從那一頁開始的段落這時才切換（跟以前一樣）
    await page.evaluate("(n) => window.gotoPage(n)", current - 1)

    async def previous_switched():
        items = await chapter_paragraphs()
        if not items:
            return None
        starting = [item for item in items if item["pages"] and min(item["pages"]) == current - 1]
        return starting and not any(item["original"] for item in starting)

    check("翻回前一頁：從那一頁開始的段落跟著切成「隱藏原文」", await until(previous_switched, timeout=8))
    check("閱讀器頁面沒有 JS 錯誤", not env["errors"], env["errors"])

    # D. 一般文章頁，譯文語言改成法文
    patched = await options.evaluate(PATCH_GLOBAL_RULE, ["Cocogo_rules_v", {"toLang": "fr"}])
    await page.goto(URLS["web"] + "/article.html")
    await asyncio.sleep(1.0)

    async def p2_wrappers():
        return await page.evaluate('document.querySelectorAll("#p2 cocogo-t").length')

    async def p2_translated():
        text = await page.evaluate(
            '(document.querySelector("#p2 cocogo-t") || { innerText: "" }).innerText.trim()'
        )
        return text if text.startswith("譯：") else None

    # 滑鼠懸停翻譯的快捷鍵預設是 Ctrl：按著 Ctrl 點一下再放開，不算按快捷鍵
    box = await page.evaluate(
        '(() => { const r = document.getElementById("p2").getBoundingClientRect();'
        " return [r.left + 80, r.top + r.height / 2]; })()"
    )
    await page.mouse.move(box[0] - 8, box[1])
    await page.mouse.move(*box)
    await asyncio.sleep(0.4)
    await page.keyboard.down("Control")
    await page.mouse.down()
    await page.mouse.up()
    await page.keyboard.up("Control")
    await asyncio.sleep(1.5)
    check("按著 Ctrl 點一下滑鼠再放開：游標下的段落不會被拿去翻譯", await p2_wrappers() == 0)
    await page.keyboard.down("Control")
    await page.keyboard.up("Control")
    hovered = await until(p2_translated, timeout=8)
    check("單獨按一下 Ctrl：游標下的段落照常翻譯", bool(hovered), hovered)

    await send_action(worker, URLS["web"], "toggle_translate")
    await settled_paragraphs(page)
    style = await page.evaluate(INNER_STYLE, "#p4")
    check(
        "譯文是法文時不動：合成斜體照舊（auto），句子裡的 <i> 仍是斜體",
        patched == 1
        and bool(style)
        and style["lang"] == "fr"
        and style["synthesis"] == "auto"
        and style["emphasisStyle"] == "italic",
        style,
    )
    check("文章頁沒有 JS 錯誤", not env["errors"], env["errors"])
    await context.close()


WIKI_ORIGIN = "https://ja.wikipedia.org"

# 指定元素的譯文狀態（元素裡任何一層的譯文容器都算，維基百科目錄的譯文在 li 裡）
WRAPPER_STATE = """(ids) => ids.map((id) => {
  const el = document.getElementById(id);
  const wrapper = el && el.querySelector("cocogo-t");
  return {
    id,
    found: !!el,
    has: !!wrapper,
    busy: !!(wrapper && wrapper.querySelector("[aria-busy]")),
    text: wrapper ? wrapper.textContent.trim() : "",
    ruby: !!(wrapper && wrapper.querySelector("ruby, rt, rp")),
    readings: el ? el.querySelectorAll("rt").length : 0,
  };
})"""


async def scenario_what_gets_translated(playwright, opts):
    print("13（續）. 哪些內容要翻、哪些略過（各語言的維基百科目錄、日文短詞、沒有文字的段落、注音、和原文相同的譯文）")
    env = await start(playwright, opts, "ok", True)
    page, worker, context = env["page"], env["worker"], env["context"]
    local = {
        "skip": (pages.SKIP_RULES, "text/html"),
        "zh": (pages.ZH_TW, "text/html"),
        "same": (pages.SAME_TEXT, "text/html"),
        "ruby.xhtml": (pages.RUBY_XHTML, "application/xhtml+xml"),
    }

    async def serve_local(route):
        body, kind = local.get(route.request.url.rsplit("/", 1)[-1], ("<p>404</p>", "text/html"))
        await route.fulfill(status=200, content_type=f"{kind}; charset=utf-8", body=body)

    async def serve_wiki(route):
        await route.fulfill(status=200, content_type="text/html; charset=utf-8", body=pages.WIKI_JA)

    await context.route(URLS["web"] + "/x13b/**", serve_local)
    # 不會真的連到維基百科：這個網域的請求全部由測試頁回應
    await context.route(WIKI_ORIGIN + "/**", serve_wiki)

    def sent_texts():
        return [text for entry in mock("/__log") for text in (entry.get("texts") or [])]

    async def states(ids):
        return await page.evaluate(WRAPPER_STATE, ids)

    async def settled(ids, timeout=12):
        async def probe():
            items = await states(ids)
            return items if all(i["has"] and not i["busy"] and i["text"] for i in items) else None

        return (await until(probe, timeout=timeout)) or await states(ids)

    async def open_and_translate(url, prefix):
        mock("/__reset")
        await page.goto(url)
        await asyncio.sleep(1.0)
        await send_action(worker, prefix, "toggle_translate")

    # A. 日文維基百科：側欄目錄（在 <nav> 裡）與只有漢字的短標題都翻
    await open_and_translate(WIKI_ORIGIN + "/wiki/%E6%B8%AF%E7%94%BA", WIKI_ORIGIN)
    toc = await settled(["toc0", "toc1", "toc2"])
    check(
        "日文維基百科：側欄目錄（<nav> 裡）每一項都有譯文",
        all(item["has"] and item["text"].startswith("譯：") for item in toc),
        toc,
    )
    headings = await settled(["approach", "history", "outline", "w1"])
    check(
        "日文維基百科：只有漢字的短標題（歴史、概要）照日文送出、有譯文",
        all(item["has"] and item["text"].startswith("譯：") for item in headings),
        headings,
    )
    sent = sent_texts()
    check(
        "日文維基百科：送出的文字裡有「歴史」「概要」「冒頭」",
        all(any(word in text for text in sent) for word in ("歴史", "概要", "冒頭")),
        sent,
    )

    # B. 繁體中文網頁：中文短標題、內文都不送；按懸停快捷鍵指定的那一段照翻
    await open_and_translate(URLS["web"] + "/x13b/zh", URLS["web"])
    english = await settled(["z4"])
    await asyncio.sleep(1.0)  # 中文段落的偵測也做完
    zh_states = await states(["z1", "z2", "z3"])
    sent = sent_texts()
    check(
        "繁體中文網頁：英文那段有譯文，中文的短標題與內文都沒有送出",
        english[0]["has"]
        and not any(item["has"] for item in zh_states)
        and sent == ["The harbor opens at seven every morning."],
        {"sent": sent, "zh": zh_states},
    )
    mock("/__reset")
    box = await page.evaluate(
        '(() => { const r = document.getElementById("z1").getBoundingClientRect();'
        " return [r.left + 20, r.top + r.height / 2]; })()"
    )
    await page.mouse.move(box[0] - 8, box[1])
    await page.mouse.move(*box)
    await asyncio.sleep(0.4)
    await page.keyboard.down("Control")
    await page.keyboard.up("Control")
    forced = await settled(["z1"], timeout=8)
    check(
        "被判斷成「已經是中文」而略過的段落，游標移上去按 Ctrl 就翻",
        forced[0]["has"] and forced[0]["text"] == "譯：關於我們" and sent_texts() == ["關於我們"],
        {"state": forced, "sent": sent_texts()},
    )

    # C. 沒有文字的段落不送；句尾是版本號的日文句子照翻；注音的讀音不送、不進譯文
    await open_and_translate(URLS["web"] + "/x13b/skip", URLS["web"])
    items = await settled(["s0", "s1", "s5", "s6", "s7"])
    await asyncio.sleep(1.0)
    breaks = await states(["s2", "s3", "s4"])
    sent = sent_texts()
    check(
        "分隔線「* * *」、頁碼「— 12 —」、「(1)」沒有送出，也沒有譯文",
        not any(item["has"] for item in breaks)
        and not any(text in sent for text in ("* * *", "— 12 —", "(1)")),
        {"breaks": breaks, "sent": sent},
    )
    check(
        "句尾是版本號的日文句子（最新バージョンは3.12）不再被當成檔名跳過",
        find(items, "s5")["text"] == "譯：最新バージョンは3.12",
        find(items, "s5"),
    )
    ruby = find(items, "s6")
    check(
        "注音：送出的是「漢字を読む練習をした。」，譯文裡沒有讀音，原文的讀音還在",
        "漢字を読む練習をした。" in sent
        and not any("かんじ" in text for text in sent)
        and ruby["text"] == "譯：漢字を読む練習をした。"
        and not ruby["ruby"]
        and ruby["readings"] == 2,
        {"ruby": ruby, "sent": sent},
    )

    # D. XHTML 文件：tagName 是小寫、語言標在 xml:lang
    await open_and_translate(URLS["web"] + "/x13b/ruby.xhtml", URLS["web"])
    xhtml = await settled(["x1", "x2"])
    sent = sent_texts()
    check(
        "XHTML：只有漢字的標題（第一章）照 xml:lang 的日文送出，注音的讀音不送",
        find(xhtml, "x1")["text"] == "譯：第一章"
        and find(xhtml, "x2")["text"] == "譯：漢字を読む練習をした。"
        and not find(xhtml, "x2")["ruby"]
        and find(xhtml, "x2")["readings"] == 2
        and not any("かんじ" in text for text in sent),
        {"xhtml": xhtml, "sent": sent},
    )

    # E. 譯文和原文一模一樣：短的人名不再顯示一次，長的段落照舊顯示
    mock("/__mode?m=echo")
    await open_and_translate(URLS["web"] + "/x13b/same", URLS["web"])
    long_item = await settled(["e3"])
    await asyncio.sleep(1.0)
    names = await states(["e1", "e2"])
    sent = sent_texts()
    check(
        "譯文和原文相同：GitHub、Ada Lovelace 送出了但不重複顯示，長段落照舊顯示",
        "GitHub" in sent
        and "Ada Lovelace" in sent
        and not any(item["has"] for item in names)
        and long_item[0]["has"]
        and long_item[0]["text"] == pages.LONG_SENTENCE,
        {"names": names, "long": long_item, "sent": sent},
    )
    # 使用者按快捷鍵指定的一段，譯文和原文一樣也照樣顯示，不能像是快捷鍵沒反應
    mock("/__reset")
    box = await page.evaluate(
        '(() => { const r = document.getElementById("e1").getBoundingClientRect();'
        " return [r.left + 10, r.top + r.height / 2]; })()"
    )
    await page.mouse.move(box[0] - 8, box[1])
    await page.mouse.move(*box)
    await asyncio.sleep(0.4)
    await page.keyboard.down("Control")
    await page.keyboard.up("Control")
    pressed = await settled(["e1"], timeout=8)
    check(
        "譯文和原文相同的短句，游標移上去按 Ctrl 仍會顯示結果",
        # 剛才送過同一句，結果可能直接從快取拿，不一定再送一次
        pressed[0]["has"] and pressed[0]["text"] == "GitHub" and sent_texts() in ([], ["GitHub"]),
        {"state": pressed, "sent": sent_texts()},
    )
    mock("/__mode?m=ok")

    check("頁面沒有 JS 錯誤", not env["errors"], env["errors"])
    await context.close()


async def scenario_web(playwright, opts):
    """第 13 組：會變動的網頁與譯文的顯示方式，接著是哪些內容要翻、哪些略過。"""
    await scenario_dynamic_pages(playwright, opts)
    await scenario_what_gets_translated(playwright, opts)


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


# 分頁排版裡各段落的翻譯結果；here 是落在指定那一頁的段落，iconHere 是重試圖示落在那一頁的段落
# （跨頁的段落圖示在後面那一頁）
FAILED_STATE = """([pageWidth, page]) => {
  const inPage = (rect) => rect.right > page * pageWidth + 1 && rect.left < (page + 1) * pageWidth - 1;
  const onPage = (p) => Array.from(p.getClientRects()).some(inPage);
  const iconOnPage = (p) => {
    const icon = p.querySelector(".cocogo-retry");
    return !!icon && inPage(icon.getBoundingClientRect());
  };
  const paragraphs = Array.from(document.querySelectorAll("p"));
  const ids = (filter) => paragraphs.filter(filter).map((p) => p.id);
  const done = (p) => {
    const inner = p.querySelector("cocogo-t [lang]");
    return !!inner && !inner.hasAttribute("aria-busy") && !p.querySelector(".cocogo-retry");
  };
  return {
    busy: document.querySelectorAll("cocogo-t [aria-busy]").length,
    failed: ids((p) => !!p.querySelector(".cocogo-retry")),
    done: ids(done),
    here: ids(onPage),
    iconHere: ids(iconOnPage),
  };
}"""

# 畫面上（上下都在視窗範圍內才算看得到一部分）的段落編號
ON_SCREEN = """() => Array.from(document.querySelectorAll("p")).filter((p) => {
  const rect = p.getBoundingClientRect();
  return rect.bottom > 0 && rect.top < window.innerHeight;
}).map((p) => p.id)"""


async def scenario_failed_paragraphs(playwright, opts):
    print("12. 翻譯失敗的段落：自動補翻一次、按一個圖示全部重試；一般網頁先翻畫面上的段落")
    # 非串流：失敗的批次只經過請求池的兩次重試（各隔 1 秒）就顯示重試圖示
    env = await start(playwright, opts, "http500", False)
    page, worker, context = env["page"], env["worker"], env["context"]

    async def go_online():
        """瀏覽器回報網路恢復（先斷線再連上，分頁與章節 iframe 都會收到真的 online 事件）。"""
        await context.set_offline(True)
        await asyncio.sleep(0.3)
        await context.set_offline(False)

    def sent_texts():
        return [text for entry in mock("/__log") for text in (entry.get("texts") or [])]

    # A. 仿閱讀器：這一頁和先翻的下一頁都失敗（服務暫時出錯），服務恢復後翻到下一頁
    shell = pages.paged_shell(pages.text_chapter())

    async def serve_shell(route):
        await route.fulfill(status=200, content_type="text/html; charset=utf-8", body=shell)

    await context.route(KOBO_ORIGIN + "/**", serve_shell)
    await page.goto(KOBO_ORIGIN + "/read/text")
    await page.wait_for_function("window.reader && window.reader.ready")
    await asyncio.sleep(1.5)

    async def chapter_state(page_index):
        frame = next(frame for frame in page.frames if frame != page.main_frame)
        try:
            return await frame.evaluate(FAILED_STATE, [pages.PAGE_WIDTH, page_index])
        except Exception:  # noqa: BLE001  章節換頁中
            return None

    await send_action(worker, KOBO_ORIGIN, "toggle_translate")

    async def all_failed():
        state = await chapter_state(0)
        return state if state and state["failed"] and not state["busy"] else None

    state = (await until(all_failed, timeout=15)) or (await chapter_state(0)) or {}
    failed = set(state.get("failed", []))
    first_page = set(state.get("here", []))
    # 重試圖示就在第一頁上的段落：失敗時已經在讀者眼前，翻到下一頁不會動到它們
    stays_failed = set(state.get("iconHere", []))
    check(
        "服務暫時出錯：這一頁和先翻的下一頁都顯示重試圖示",
        bool(stays_failed) and bool(failed - first_page) and not state.get("done"),
        {"這一頁": sorted(failed & first_page), "後面": sorted(failed - first_page)},
    )

    mock("/__mode?m=ok")
    mock("/__reset")
    await page.evaluate("window.gotoPage(1)")

    async def second_page_done():
        state = await chapter_state(1)
        if not state or state["busy"]:
            return None
        retried = failed & set(state["done"])
        return state if retried and not state["iconHere"] else None

    state = (await until(second_page_done, timeout=10)) or (await chapter_state(1)) or {}
    await asyncio.sleep(1.5)  # 留時間給多餘的重送（不該有）
    state = (await chapter_state(1)) or state
    retried = failed & set(state.get("done", []))
    left_behind = set(state.get("failed", []))
    check(
        "翻到下一頁：這一頁上當時失敗的段落自動補翻好了，不用按重試",
        bool(retried) and not state.get("iconHere") and retried <= set(state.get("here", [])) | (failed - first_page),
        {"補翻好": sorted(retried), "這一頁還有圖示": state.get("iconHere")},
    )
    check(
        "不在畫面上的失敗段落先留著，不會整章一起自動重送",
        bool(stays_failed) and stays_failed <= left_behind and not (retried & stays_failed),
        {"還失敗": sorted(left_behind), "第一頁上的圖示": sorted(stays_failed)},
    )

    await go_online()

    async def none_failed():
        state = await chapter_state(1)
        return state if state and not state["failed"] and not state["busy"] else None

    state = (await until(none_failed, timeout=10)) or (await chapter_state(1)) or {}
    texts = sent_texts()
    check(
        "網路恢復：其餘失敗的段落也自動補翻，整章沒有重試圖示",
        state.get("failed") == [] and failed <= set(state.get("done", [])),
        {"還失敗": state.get("failed")},
    )
    check(
        "補翻的每一段只送一次（沒有重複的請求）",
        len(texts) >= len(failed) and len(texts) == len(set(texts)),
        {"送出": len(texts), "不重複": len(set(texts))},
    )

    # B. 一般網頁：服務一直沒好，自動補翻只做一次；之後按一個圖示全部重試
    mock("/__mode?m=http500")
    mock("/__reset")
    await page.goto(URLS["web"] + "/article.html")
    await asyncio.sleep(1.0)
    await send_action(worker, URLS["web"], "toggle_translate")

    async def article_failed():
        items = await page.evaluate(PARAGRAPHS)
        return items if items and all(i["retry"] and not i["busy"] for i in items) else None

    check("服務暫時出錯：七段都顯示重試圖示", bool(await until(article_failed, timeout=15)))
    before = len(mock("/__log"))
    await go_online()

    async def retried():
        return len(mock("/__log")) > before

    auto_sent = await until(retried, timeout=6)
    await until(article_failed, timeout=15)
    await asyncio.sleep(1.0)
    after_first = len(mock("/__log"))
    await go_online()
    await asyncio.sleep(4.0)  # 等待時間（1 秒）加上請求池的重試，都過了還是沒有新請求
    after_second = len(mock("/__log"))
    items = await page.evaluate(PARAGRAPHS)
    check(
        "網路恢復時自動補翻一次；服務還沒好，再恢復一次也不再自動送",
        auto_sent and after_second == after_first and all(i["retry"] for i in items),
        {"第一次恢復後的請求數": after_first - before, "第二次恢復後多出": after_second - after_first},
    )

    mock("/__mode?m=ok")
    mock("/__reset")
    await page.locator("#p3 cocogo-t .cocogo-retry").click()

    async def article_done():
        items = await page.evaluate(PARAGRAPHS)
        return items if all(i["own"] and not i["retry"] for i in items) else None

    items = (await until(article_done, timeout=8)) or await page.evaluate(PARAGRAPHS)
    texts = sent_texts()
    check(
        "按一個重試圖示：七段都重翻好，每段只送一次",
        all(i["own"] and not i["retry"] for i in items) and len(texts) == 7 and len(set(texts)) == 7,
        {"送出": len(texts), "retry": sum(i["retry"] for i in items)},
    )

    # C. 在長文章中間才開啟翻譯：畫面上的段落排在第一個請求裡，不是先送畫面上方看不到的段落
    await page.goto(URLS["web"] + "/road.html")
    await asyncio.sleep(1.0)
    # 捲到第 30 段：照文件順序的話第一個請求是第 1～20 段，畫面上的一段都不在裡面
    await page.evaluate('document.getElementById("p30").scrollIntoView()')
    await asyncio.sleep(0.5)
    on_screen = await page.evaluate(ON_SCREEN)
    mock("/__reset")
    await send_action(worker, URLS["web"], "toggle_translate")

    async def long_done():
        count = await page.evaluate(
            """() => Array.from(document.querySelectorAll("p")).filter((p) => {
              const inner = p.querySelector("cocogo-t [lang]");
              return inner && !inner.hasAttribute("aria-busy") && inner.innerText.trim();
            }).length"""
        )
        return count == pages.LONG_ARTICLE_PARAGRAPHS

    done = await until(long_done, timeout=15)
    log = mock("/__log")
    first = [text.split(".")[0].replace("Paragraph ", "p") for text in (log[0].get("texts") or [])] if log else []
    texts = sent_texts()
    check(
        "在文章中間開啟翻譯：畫面上的段落都在第一個請求裡",
        bool(on_screen) and all(int(pid[1:]) > 20 for pid in on_screen) and set(on_screen) <= set(first),
        {"畫面上": on_screen, "第一個請求": first},
    )
    print(f"  （資訊）畫面上是 {on_screen[0]}～{on_screen[-1]}，第一個請求送了 {len(first)} 段")
    # 畫面上的之後接下方的，照文件順序；不照遠近上下交錯（p29、p44、p28…），同一個請求裡的段落才連續
    first_numbers = [int(pid[1:]) for pid in first]
    check(
        "第一個請求裡的段落照文件順序：畫面上的，接著是下方的",
        bool(on_screen) and first_numbers[:1] == [int(on_screen[0][1:])] and first_numbers == sorted(first_numbers),
        first,
    )
    check(
        "送出的內容不變：六十段各送一次，請求數和照文件順序時一樣",
        done and len(texts) == pages.LONG_ARTICLE_PARAGRAPHS and len(set(texts)) == len(texts) and len(log) == 3,
        {"段落": len(texts), "請求": [entry["n_segments"] for entry in log]},
    )
    check("頁面沒有 JS 錯誤", not env["errors"], env["errors"])
    await context.close()
# 段落開頭的原文（用來把模擬服務紀錄裡的原文對回頁面上的段落）
PARAGRAPH_SOURCES = """() => Object.fromEntries(Array.from(document.querySelectorAll("h1, p")).map((el) =>
  [el.id || el.tagName, ((el.firstChild && el.firstChild.textContent) || "").trim().slice(0, 12)]))"""

# 滑到重試圖示上出現的錯誤浮層的文字
ERROR_PANEL_TEXT = """() => {
  const panel = Array.from(document.body.children).find((el) =>
    el.tagName === "SPAN" && el.classList.contains("notranslate") && el.style.display !== "none");
  return panel ? panel.innerText : null;
}"""

TAIWAN_NOTE_TAIL = "never Simplified Chinese or Mainland wording."


# 把全域規則的來源語言固定成指定的語言（不偵測）。偵測的結果每段可能不同（短句常偵測不出來），
# 來源語言不同的段落各排各的佇列、各自送出，就看不出同一條佇列裡的批次是怎麼送的
SET_GLOBAL_FROM_LANG = """async ([prefix, lang]) => {
  const all = await chrome.storage.local.get(null);
  const key = Object.keys(all).find((name) => name.startsWith(prefix));
  if (!key) return null;
  const raw = all[key];
  const rules = typeof raw === "string" ? JSON.parse(raw) : raw;
  const next = rules.map((rule) => (rule.pattern === "*" ? { ...rule, fromLang: lang } : rule));
  await chrome.storage.local.set({ [key]: typeof raw === "string" ? JSON.stringify(next) : next });
  return next.filter((rule) => rule.fromLang === lang).length;
}"""


def waiting_counts(log):
    """每個請求送到模擬服務時，還有幾個更早的請求在等回覆（收到了、還沒開始回）。"""
    return [
        sum(1 for other in log if other["t"] < entry["t"] < other.get("t_reply", other["t"]))
        for entry in log
    ]


async def scenario_api_requests(playwright, opts):
    print("14. AI 請求：術語與上下文、補翻也拿不到、逾時不重送、串流中斷只重送剩下的、長頁面同時送兩批")
    article = URLS["web"] + "/article.html"

    def openai(setting):
        return next(api for api in setting["transApis"] if api["apiSlug"] == "OpenAI")

    async def error_panel(page, paragraph_id):
        selector = "h1" if paragraph_id == "H1" else f"#{paragraph_id}"
        await page.locator(f"{selector} cocogo-t .cocogo-retry").hover()

        async def shown():
            return await page.evaluate(ERROR_PANEL_TEXT)

        return (await until(shown, timeout=4)) or ""

    # --- 術語表、上下文、臺灣用語：一般請求，內建的 LINE 批次提示詞，每批 2 段 ---
    terms = {"fisherman": "漁夫", "lanterns": "燈籠", "Zanzibar": "尚吉巴"}

    def with_glossary_and_context(setting):
        api = openai(setting)
        api["batchPromptSlug"] = "batch-translation-line"
        api["batchSize"] = 2
        api["useContext"] = True
        api["contextSize"] = 1
        # 全形、半形標點混用；Zanzibar 不在文章裡
        api["aiTerms"] = "fisherman，漁夫；lanterns,燈籠\nZanzibar，尚吉巴"

    env = await start(playwright, opts, "ok", False, patch=with_glossary_and_context, url=article)
    await send_action(env["worker"], URLS["web"], "toggle_translate")
    items = await settled_paragraphs(env["page"])
    log = mock("/__log")
    sent = sent_counts(log)
    check(
        "正常的批次：每段都翻好，每段原文只送出一次（沒有多餘的請求）",
        len(items) == 7
        and all(i["own"] and not i["retry"] for i in items)
        and len(sent) == 7
        and all(count == 1 for count in sent.values())
        and len(log) >= 3,
        f"requests={[e['n_segments'] for e in log]} sent={sorted(sent.values())}",
    )

    def expected_glossary(entry):
        text = " ".join(entry["texts"] or []).lower()
        return {term: value for term, value in terms.items() if term.lower() in text} or None

    glossaries = [e["glossary"] for e in log]
    check(
        "術語表：全形標點寫的術語認得，每個請求只帶那一批原文裡出現的術語",
        all(e["glossary"] == expected_glossary(e) for e in log)
        and {"fisherman": "漁夫"} in glossaries
        and {"lanterns": "燈籠"} in glossaries
        and None in glossaries,
        glossaries,
    )
    # 批次不一定一個接一個送（後面的批次可能在前一批回來之前就組好），所以不比對每個請求帶了幾回合，
    # 只看：帶的是完整的回合（使用者訊息開頭、問答成對）、不超過設定的 1 回合、而且真的有帶
    rounds = [(len(e["roles"]) - 2) // 2 for e in log]
    check(
        "上下文：帶的是完整的回合（使用者訊息開頭、問答成對），不超過設定的 1 回合",
        all(
            e["roles"] == ["system"] + ["user", "assistant"] * count + ["user"]
            for e, count in zip(log, rounds)
        )
        and rounds[0] == 0
        and max(rounds) == 1,
        [e["roles"] for e in log],
    )
    check(
        "臺灣用語：目標語言是 zh-TW、用內建 LINE 提示詞時，系統提示詞最後補上臺灣用語的要求",
        all(
            e["target"] == "zh-TW"
            and e["system_tail"].endswith(TAIWAN_NOTE_TAIL)
            and "臺灣繁體中文用語" in e["system_tail"]
            for e in log
        ),
        [(e["target"], e["system_tail"][-60:]) for e in log][:2],
    )
    await env["context"].close()

    # --- 補翻也拿不到：那一段顯示重試，說明是白話的「沒有收到譯文」 ---
    env = await start(playwright, opts, "skipAlways", False, url=article)
    page = env["page"]
    await send_action(env["worker"], URLS["web"], "toggle_translate")
    items = await settled_paragraphs(page)
    await asyncio.sleep(1.5)  # 留時間給可能的再次補送（不該有）
    log = mock("/__log")
    skipped = [e["texts"][1] for e in log if e["n_segments"] and e["n_segments"] > 2]
    sources = await page.evaluate(PARAGRAPH_SOURCES)
    expected = sorted(k for k, v in sources.items() if any(t.startswith(v) for t in skipped))
    retried = sorted(i["id"] for i in items if i["retry"])
    sent = sent_counts(log)
    check(
        "補翻也拿不到譯文：只有那一段顯示重試，其餘段落照常，而且只補送一次",
        len(skipped) >= 1
        and retried == expected
        and all(i["own"] for i in items if i["id"] not in retried)
        and all(count == (2 if text in skipped else 1) for text, count in sent.items()),
        f"expected={expected} retry={retried} sent={sorted(sent.values())}",
    )
    panel = await error_panel(page, retried[0]) if retried else ""
    check(
        "錯誤浮層寫的是「這一段沒有收到譯文」，不是程式的英文訊息",
        "翻譯失敗" in panel and "這一段沒有收到譯文" in panel and "No response for item" not in panel,
        panel,
    )
    await env["context"].close()

    # --- AI 一直沒有回應：逾時就回報，同一批不再重送 ---
    def short_timeout(setting):
        openai(setting)["httpTimeout"] = 2  # 秒；模擬服務的 stall 模式等 6 秒才回

    for stream in (True, False):
        label = "串流" if stream else "非串流"
        env = await start(playwright, opts, "stall", stream, patch=short_timeout, url=article)
        page = env["page"]
        await send_action(env["worker"], URLS["web"], "toggle_translate")
        items = await settled_paragraphs(page, timeout=25)
        await asyncio.sleep(7)  # 以前逾時後會改用一般請求、再由請求池重試，這段時間內會看到重送
        log = mock("/__log")
        sent = sent_counts(log)
        check(
            f"{label}逾時：每段顯示重試，同一批只送出一次（不改用別的方式重送、不重試）",
            len(items) == 7
            and all(i["retry"] and i["text"] == "" for i in items)
            and len(sent) == 7
            and all(count == 1 for count in sent.values())
            and all(e["stream"] == stream for e in log),
            f"requests={[(e['n_segments'], e['stream']) for e in log]} sent={sorted(sent.values())}",
        )
        panel = await error_panel(page, "p1")
        check(f"{label}逾時：錯誤浮層說明是服務太久沒有回應", "翻譯服務太久沒有回應" in panel, panel)
        await env["context"].close()

    # --- 串流中途斷線：已經翻好的段落不重送，只把剩下的改用一般請求送一次 ---
    env = await start(playwright, opts, "cut", True, url=article)
    await send_action(env["worker"], URLS["web"], "toggle_translate")
    items = await settled_paragraphs(env["page"])
    log = mock("/__log")
    cut = [e for e in log if e["stream"] and e["n_segments"] and e["n_segments"] > 2]
    resent = [e["texts"] for e in log if not e["stream"]]
    check(
        "串流中斷：每一段最後都有自己的譯文，沒有重試圖示",
        len(cut) >= 1 and len(items) == 7 and all(i["own"] and not i["retry"] for i in items),
        f"cut={len(cut)} items={[(i['id'], i['own'], i['retry']) for i in items]}",
    )
    check(
        "串流中斷：斷線前翻好的第 1 段不重送，其餘段落改用一般請求只送一次",
        len(cut) >= 1 and resent == [e["texts"][1:] for e in cut],
        f"cut={[e['n_segments'] for e in cut]} resent={[len(t) for t in resent]}",
    )
    check("頁面沒有 JS 錯誤", not env["errors"], env["errors"])
    await env["context"].close()

    # --- 長頁面：AI 回得慢（每個請求 1.5 秒），一頁 25 段、每批 4 段 ---
    # 湊滿的下一批不等前一批回來就送（最多同時兩批），請求數跟一批接一批時一樣；
    # 開了上下文時前一批的問答要帶進下一批，仍然一批接一批。重複的「Reply to this letter」只送一次
    long_page = URLS["web"] + "/long.html"
    runs = {}
    for use_context in (False, True):
        label = "開了上下文" if use_context else "同時兩批"

        def small_batches(setting, use_context=use_context):
            api = openai(setting)
            api["batchSize"] = 4
            api["useContext"] = use_context

        env = await start(playwright, opts, "slow", True, patch=small_batches)
        options = find_options_page(env["context"])
        ruled = await options.evaluate(SET_GLOBAL_FROM_LANG, ["Cocogo_rules_v", "en"])
        page = env["page"]
        await page.goto(long_page)
        await asyncio.sleep(1.0)  # 等內容腳本啟動
        began = asyncio.get_event_loop().time()
        await send_action(env["worker"], URLS["web"], "toggle_translate")
        items = await settled_paragraphs(page, timeout=30)
        elapsed = asyncio.get_event_loop().time() - began
        await asyncio.sleep(1)  # 留時間給可能多送的請求（不該有）
        log = mock("/__log")
        sent = sent_counts(log)
        waiting = waiting_counts(log)
        runs[use_context] = log
        print(f"  （{label}：{len(log)} 個請求，各 {[e['n_segments'] for e in log]} 段，約 {elapsed:.1f} 秒翻完）")
        check(
            f"長頁面（{label}）：25 段都翻好，22 種文字各只送一次（重複的句子不再各送一次）",
            len(items) == 25
            and all(i["own"] and not i["retry"] for i in items)
            and len(sent) == 22
            and all(count == 1 for count in sent.values())
            and sent.get("Reply to this letter") == 1,
            f"rule={ruled} items={len(items)} sent={sorted(sent.values())} "
            f"not_own={[i['id'] for i in items if not i['own']]}",
        )
        if use_context:
            check(
                "長頁面（開了上下文）：仍然一批接一批，前一批回來才送下一批",
                len(log) >= 2 and max(waiting) == 0,
                f"waiting={waiting}",
            )
        else:
            check(
                "長頁面（同時兩批）：第二批在第一批回來之前就送出，同時最多兩批",
                len(log) >= 2 and max(waiting) == 1 and waiting[1] == 1,
                f"waiting={waiting}",
            )
            check(
                "長頁面（同時兩批）：提早送出的都是湊滿的一批（每批 4 段），沒有拆成更多請求",
                all(e["n_segments"] == 4 for e, w in zip(log, waiting) if w > 0),
                [(e["n_segments"], w) for e, w in zip(log, waiting)],
            )
        check(f"長頁面（{label}）：頁面沒有 JS 錯誤", not env["errors"], env["errors"])
        await env["context"].close()

    concurrent, serial = runs[False], runs[True]
    check(
        "長頁面：同時送兩批跟一批接一批的請求數、每批段數都一樣",
        sorted(e["n_segments"] for e in concurrent) == sorted(e["n_segments"] for e in serial),
        f"同時={[e['n_segments'] for e in concurrent]} 一批接一批={[e['n_segments'] for e in serial]}",
    )
async def scenario_settings_integrity(playwright, opts):
    print("16. 舊分頁與放著沒關的設定頁，不會把後來改的設定蓋回去")
    article = URLS["web"] + "/article.html"
    env = await start(playwright, opts, "ok", False, url=article)
    page, worker, context = env["page"], env["worker"], env["context"]
    # 全新安裝時自己打開的設定頁：它載入時連測試金鑰都還沒填，是最舊的一個畫面
    old_options = find_options_page(context)

    def openai_key(setting):
        return next(api["key"] for api in setting["transApis"] if api["apiSlug"] == "OpenAI")

    async def save_elsewhere(key, **extra):
        """模擬「之後在別處存了新的金鑰」：直接改儲存，不經過任何已經開著的畫面的狀態。"""
        setting = await get_setting(old_options)
        for api in setting["transApis"]:
            if api["apiSlug"] == "OpenAI":
                api["key"] = key
        setting.update(extra)
        await worker.evaluate(
            "([key, value]) => chrome.storage.local.set({ [key]: value })",
            [SETTING_KEY, json.dumps(setting, ensure_ascii=False)],
        )

    async def stored_when(predicate, timeout=6):
        async def probe():
            setting = await get_setting(old_options)
            return setting if predicate(setting) else None

        return (await until(probe, timeout=timeout)) or await get_setting(old_options)

    find_button = """([host, label]) => {
      const root = document.querySelector(host)?.shadowRoot;
      if (!root) return "no shadow root";
      const button = Array.from(root.querySelectorAll("button")).find(
        (el) => el.getAttribute("aria-label") === label || el.textContent.trim() === label
      );
      if (!button) return "no button";
      if (button.disabled) return "disabled";
      const r = button.getBoundingClientRect();
      return r.width > 0 ? [r.left + r.width / 2, r.top + r.height / 2] : "hidden";
    }"""

    async def click_in_shadow(host, label, timeout=8):
        """用真的滑鼠點擴充功能畫面上的按鈕：網頁腳本送出的 click() 不是使用者操作，擴充功能不理會。"""

        async def located():
            found = await page.evaluate(find_button, [host, label])
            return found if isinstance(found, list) else None

        spot = await until(located, timeout=timeout)
        if not spot:
            return await page.evaluate(find_button, [host, label])
        await page.mouse.click(spot[0], spot[1])
        return "clicked"

    # --- 翻譯框的深色模式按鈕（這個分頁是在金鑰改掉之前載入的） ---
    await save_elsewhere("sk-e2e-newer-1111", thirdPartyConsent="denied")
    before = await get_setting(old_options)
    box = await page.eval_on_selector(
        "#p2", "(el) => { const r = el.getBoundingClientRect(); return [r.left, r.top, r.height]; }"
    )
    y = box[1] + box[2] / 2
    await page.mouse.move(box[0] + 5, y)
    await page.mouse.down()
    await page.mouse.move(box[0] + 300, y, steps=10)
    await page.mouse.up()
    await asyncio.sleep(0.8)
    await send_action(worker, URLS["web"], "open_tranbox")

    clicked = await click_in_shadow("#cocogo-box", "淺色／深色／跟隨系統")
    after = await stored_when(lambda s: s.get("darkMode") != before.get("darkMode"))
    check(
        "舊分頁的翻譯框切換深色模式：只改深色模式，之後才存的金鑰與撤回的同意都還在",
        clicked == "clicked"
        and after.get("darkMode") != before.get("darkMode")
        and openai_key(after) == "sk-e2e-newer-1111"
        and after.get("thirdPartyConsent") == "denied",
        {"clicked": clicked, "darkMode": after.get("darkMode"), "key": openai_key(after)},
    )
    await page.keyboard.press("Escape")

    # --- 網頁上的 Cocogo 面板「加入黑名單」（面板開過一次之後，金鑰才又改了） ---
    await send_action(worker, URLS["web"], "toggle_popup")

    async def panel_ready():
        return await page.evaluate(
            """() => {
              const root = document.querySelector("#cocogo-popup")?.shadowRoot;
              return !!root && root.textContent.includes("加入黑名單");
            }"""
        )

    panel_opened = await until(panel_ready, timeout=8)
    await send_action(worker, URLS["web"], "toggle_popup")  # 關起來，面板留在分頁裡
    await asyncio.sleep(0.5)
    await save_elsewhere("sk-e2e-newer-2222")
    await send_action(worker, URLS["web"], "toggle_popup")
    added = await click_in_shadow("#cocogo-popup", "加入黑名單")
    after = await stored_when(lambda s: "127.0.0.1" in s.get("blacklist", ""))
    check(
        "舊分頁的面板加入黑名單：只改黑名單，之後才存的金鑰還在",
        bool(panel_opened)
        and added == "clicked"
        and "127.0.0.1" in after.get("blacklist", "")
        and openai_key(after) == "sk-e2e-newer-2222"
        and after.get("thirdPartyConsent") == "denied",
        {"panel": panel_opened, "added": added, "key": openai_key(after)},
    )

    # --- 兩個設定頁：在新開的那一頁改了設定，回到一直開著的舊設定頁再改別的 ---
    async def open_advanced(options):
        """數字欄位收在「進階設定」裡，先展開。"""
        await options.wait_for_selector('input[name="minLength"]', state="attached", timeout=8000)
        if not await options.is_visible('input[name="minLength"]'):
            await options.get_by_role("button", name="進階設定（一般不用改）").click()
        await options.wait_for_selector('input[name="minLength"]', timeout=8000)

    new_options = await context.new_page()
    await new_options.goto(f"chrome-extension://{env['ext_id']}/options.html")
    await open_advanced(new_options)
    await new_options.fill('input[name="minLength"]', "9")
    await new_options.keyboard.press("Tab")  # 數字欄位離開時才存
    await stored_when(lambda s: s.get("minLength") == 9)

    await old_options.evaluate("() => { window.location.hash = '#/'; }")
    await open_advanced(old_options)

    async def old_page_shows_nine():
        value = await old_options.input_value('input[name="minLength"]')
        return value if value == "9" else None

    shown = await until(old_page_shows_nine, timeout=6)
    check("一直開著的設定頁會跟著顯示別處改的值", shown == "9", shown)

    await old_options.fill('input[name="maxLength"]', "5000")
    await old_options.keyboard.press("Tab")
    after = await stored_when(lambda s: s.get("maxLength") == 5000)
    check(
        "在舊設定頁改別的選項：另一頁改的值、面板加的黑名單、金鑰都還在",
        after.get("maxLength") == 5000
        and after.get("minLength") == 9
        and "127.0.0.1" in after.get("blacklist", "")
        and openai_key(after) == "sk-e2e-newer-2222"
        and after.get("thirdPartyConsent") == "denied",
        {
            "maxLength": after.get("maxLength"),
            "minLength": after.get("minLength"),
            "blacklist": "127.0.0.1" in after.get("blacklist", ""),
            "key": openai_key(after),
        },
    )

    async def new_page_shows_max():
        value = await new_options.input_value('input[name="maxLength"]')
        return value if value == "5000" else None

    check("另一個設定頁也跟著顯示", await until(new_page_shows_max, timeout=6) == "5000")
    check("過程中頁面沒有錯誤", not env["errors"], env["errors"])
    await context.close()

    await scenario_site_auto_translate(playwright, opts)


async def scenario_site_auto_translate(playwright, opts):
    """第 16 組的後半：網頁面板的「一律翻譯這個網站」與「儲存本站規則」（背景頁代存，網址用分頁自己的）。"""
    print("16. 網頁面板「一律翻譯這個網站」：存進個人規則、重新整理就自動翻譯，關掉後不再自動翻譯")
    article = URLS["web"] + "/article.html"
    pattern = URLS["web"].split("//", 1)[1]  # 127.0.0.1:<port>，面板「網域」選單的第一項
    env = await start(playwright, opts, "ok", False, url=article)
    page, worker, context = env["page"], env["worker"], env["context"]
    rules_key = "Cocogo_rules_v" + json.loads(
        (Path(opts.ext) / "manifest.json").read_text(encoding="utf-8")
    )["version"].split(".")[0]

    async def site_rule():
        raw = await worker.evaluate(
            "(key) => chrome.storage.local.get(key).then((r) => r[key] || null)", rules_key
        )
        rules = json.loads(raw) if isinstance(raw, str) else (raw or [])
        return next((rule for rule in rules if rule.get("pattern") == pattern), None)

    switch_js = """() => {
      const input = document.querySelector("#cocogo-popup")?.shadowRoot?.querySelector("input[name=siteAuto]");
      if (!input) return null;
      const r = input.closest(".MuiSwitch-root").getBoundingClientRect();
      return { checked: input.checked, disabled: input.disabled, x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }"""

    async def open_panel(checked):
        await send_action(worker, URLS["web"], "toggle_popup")

        async def ready():
            state = await page.evaluate(switch_js)
            return state if state and not state["disabled"] and state["checked"] == checked else None

        return await until(ready, timeout=8)

    async def translated_count():
        return sum(1 for item in await page.evaluate(PARAGRAPHS) if item["has"])

    # --- 打開：存成個人規則，這一頁也馬上開始翻 ---
    state = await open_panel(False)
    if state:
        await page.mouse.click(state["x"], state["y"])  # 真的滑鼠：網頁送的 click() 會被擋

    async def saved_on():
        rule = await site_rule()
        return rule if rule and rule.get("transOpen") == "true" else None

    rule = await until(saved_on, timeout=6)
    check(
        "打開開關：只存自動翻譯，選擇器沒有被凍結成個人規則",
        bool(state)
        and bool(rule)
        and rule.get("selector") == ""
        and rule.get("ignoreSelector") == ""
        and rule.get("apiSlug") == "*",
        {"panel": state, "rule": rule and {k: rule.get(k) for k in ("transOpen", "selector", "apiSlug")}},
    )
    items = await settled_paragraphs(page)
    check("打開開關時這一頁也開始翻譯", all(item["own"] for item in items), items[:2])

    # --- 重新整理：不按快捷鍵也自動翻譯（譯文來自剛才的快取，不一定再送出請求） ---
    await page.reload()
    items = await settled_paragraphs(page)
    check("重新整理後自動翻譯", all(item["own"] for item in items), items[:2])

    # --- 關掉：這條只有開關設過的規則被移除，重新整理後不再自動翻譯 ---
    state = await open_panel(True)
    if state:
        await page.mouse.click(state["x"], state["y"])

    async def removed():
        return (await site_rule()) is None

    check("關掉開關：只靠這個開關存的規則被移除", bool(state) and await until(removed, timeout=6), state)
    mock("/__reset")
    await page.reload()
    await asyncio.sleep(3)
    check(
        "關掉後重新整理不再自動翻譯",
        await translated_count() == 0 and len(mock("/__log")) == 0,
        await translated_count(),
    )

    # --- 「儲存本站規則」也經背景頁存，只存面板改得到的欄位 ---
    await send_action(worker, URLS["web"], "toggle_popup")

    async def save_button():
        return await page.evaluate(
            """() => {
              const root = document.querySelector("#cocogo-popup")?.shadowRoot;
              const button = root && Array.from(root.querySelectorAll("button")).find(
                (el) => el.textContent.trim() === "儲存本站規則"
              );
              if (!button || button.disabled) return null;
              const r = button.getBoundingClientRect();
              return [r.left + r.width / 2, r.top + r.height / 2];
            }"""
        )

    spot = await until(save_button, timeout=8)
    if spot:
        await page.mouse.click(spot[0], spot[1])
    rule = await until(site_rule, timeout=6)
    check(
        "網頁面板的「儲存本站規則」存得進去，選擇器與樣式不凍結",
        bool(spot)
        and bool(rule)
        and rule.get("selector") == ""
        and rule.get("keepSelector") == ""
        and "isPlainText" not in rule,
        {"button": spot, "rule": rule and {k: rule.get(k) for k in ("selector", "transOpen", "isPlainText")}},
    )
    check("過程中頁面沒有錯誤", not env["errors"], env["errors"])
    await context.close()

    await scenario_fav_words(playwright, opts)


async def scenario_fav_words(playwright, opts):
    """第 16 組的最後：設定頁「收藏詞彙」的單字刪除與復原、搜尋、匯出的 CSV 匯得回來、匯出釋義要先同意。"""
    print("16. 收藏詞彙頁：刪掉一個字可以復原、自己匯出的 CSV 匯得回來、沒同意第三方服務時不能匯出釋義")
    words_key = "Cocogo_words"
    env = await start(
        playwright, opts, "ok", False, patch=lambda s: s.update(thirdPartyConsent="denied")
    )
    worker, context = env["worker"], env["context"]

    async def stored_words():
        raw = await worker.evaluate(
            "(key) => chrome.storage.local.get(key).then((r) => r[key] || null)", words_key
        )
        return json.loads(raw) if isinstance(raw, str) else (raw or {})

    await worker.evaluate(
        "([key, value]) => chrome.storage.local.set({ [key]: value })",
        [
            words_key,
            json.dumps(
                {"apple": {"createdAt": 1}, "banana": {"createdAt": 3}, "cherry": {"createdAt": 2}}
            ),
        ],
    )
    options = await context.new_page()
    options.on("pageerror", lambda err: env["errors"].append(str(err)[:200]))
    await options.goto(f"chrome-extension://{env['ext_id']}/options.html#/words")
    count = options.locator('[data-testid="fav-words-count"]')
    await count.wait_for(timeout=8000)
    check("收藏詞彙頁顯示字數", await count.inner_text() == "共 3 個詞彙", await count.inner_text())

    # --- 沒同意使用第三方服務：「匯出釋義」停用（它會把每個字送到 Bing／有道） ---
    check(
        "沒同意第三方服務時「匯出釋義」按鈕停用",
        await options.get_by_role("button", name="匯出釋義").is_disabled(),
    )
    check(
        "停用的原因直接寫在頁面上（不是只有滑鼠提示）",
        await options.get_by_text("要先在「基本設定」打開「使用第三方服務」", exact=False).is_visible(),
    )

    # --- 先匯出 CSV，等一下再匯回來 ---
    csv_text = ""
    try:
        async with options.expect_download(timeout=8000) as download_info:
            await options.get_by_role("button", name="匯出（CSV）").click()
        download = await download_info.value
        csv_text = Path(await download.path()).read_text(encoding="utf-8")
    except Exception as err:  # noqa: BLE001 - 下載沒有發生時記在檢查結果裡
        csv_text = f"download failed: {err}"
    check("匯出的 CSV 有欄位名稱列與單字", "Word,Phonetic" in csv_text and '"cherry"' in csv_text, csv_text[:120])

    # --- 刪掉 banana：只拿掉它、不會展開面板；按「復原」放回去，原本的收藏時間也在 ---
    await options.locator('button[aria-label="刪除「banana」"]').click()

    async def banana_gone():
        return "banana" not in await stored_words()

    gone = await until(banana_gone, timeout=6)
    check(
        "按單字旁的刪除鈕：只刪掉那個字，面板沒有被展開",
        gone
        and sorted(await stored_words()) == ["apple", "cherry"]
        and await options.locator('.MuiAccordionSummary-root[aria-expanded="true"]').count() == 0,
        await stored_words(),
    )
    await options.get_by_role("button", name="復原").click()

    async def banana_back():
        words = await stored_words()
        return words if "banana" in words else None

    words = await until(banana_back, timeout=6)
    check(
        "按「復原」放回刪掉的字，連同原本的收藏時間",
        bool(words) and words["banana"].get("createdAt") == 3,
        words,
    )

    # --- 搜尋 ---
    await options.get_by_label("搜尋收藏的詞彙").fill("AN")

    async def filtered():
        text = await count.inner_text()
        return text if text == "找到 1 個，共 3 個" else None

    check("搜尋不分大小寫，只顯示符合的字", await until(filtered, timeout=4), await count.inner_text())
    await options.get_by_label("搜尋收藏的詞彙").fill("")

    # --- 刪掉 cherry 後把剛才匯出的 CSV 匯回來：cherry 回來，不會多出一個叫 Word 的字 ---
    await options.locator('button[aria-label="刪除「cherry」"]').click()

    async def cherry_gone():
        return "cherry" not in await stored_words()

    await until(cherry_gone, timeout=6)
    await options.set_input_files(
        'input[type="file"]',
        files=[
            {
                "name": "cocogo-words.csv",
                # Windows 裝了 Excel 時 .csv 常被當成這個類型；以前會被當成「檔案類型錯誤」
                "mimeType": "application/vnd.ms-excel",
                "buffer": csv_text.encode("utf-8"),
            }
        ],
    )

    async def cherry_back():
        words = await stored_words()
        return words if "cherry" in words else None

    words = await until(cherry_back, timeout=6) or await stored_words()
    message = options.get_by_text("已加入 1 個詞彙，略過 2 個", exact=False)
    shown = await until(lambda: message.is_visible(), timeout=4)
    check(
        "自己匯出的 CSV 匯得回來，並告訴使用者加入幾個、略過幾個",
        sorted(words) == ["apple", "banana", "cherry"] and bool(shown),
        {"words": sorted(words), "message": bool(shown)},
    )
    check("過程中頁面沒有錯誤", not env["errors"], env["errors"])
    await context.close()


# 背景頁（service worker）實際發出的請求網址；之後才發出的 fetch 都會記下來
RECORD_WORKER_FETCHES = """() => {
  if (self.__e2eFetches) return;
  self.__e2eFetches = [];
  const original = self.fetch;
  self.fetch = function (input, ...rest) {
    try {
      self.__e2eFetches.push(String((input && input.url) || input));
    } catch (err) {
      // 記不到網址不影響請求本身
    }
    return original.call(this, input, ...rest);
  };
}"""

# 把翻譯快取每一筆的寫入時間改成幾天前（內容不動），模擬放了一陣子的快取
AGE_HTTP_CACHE = """async ([name, days]) => {
  if (!(await caches.has(name))) return 0;
  const cache = await caches.open(name);
  const requests = await cache.keys();
  const cachedAt = String(Date.now() - days * 24 * 3600 * 1000);
  for (const request of requests) {
    const response = await cache.match(request);
    const headers = new Headers(response.headers);
    headers.set("x-cocogo-cached-at", cachedAt);
    await cache.put(
      request,
      new Response(await response.blob(), {
        status: response.status,
        statusText: response.statusText,
        headers,
      })
    );
  }
  return requests.length;
}"""


async def scenario_missing_service_and_cache_days(playwright, opts):
    print("17. 規則選的翻譯服務已刪除；快取保留時間")
    article = URLS["web"] + "/article.html"

    def drop_openai(setting):
        # 全域規則預設選 OpenAI；把它從清單拿掉，就是「規則選的服務被刪除了」
        setting["transApis"] = [api for api in setting["transApis"] if api["apiSlug"] != "OpenAI"]

    def drop_openai_with_consent(setting):
        drop_openai(setting)
        setting["thirdPartyConsent"] = "granted"

    async def worker_fetches(worker):
        return await worker.evaluate("() => self.__e2eFetches || []")

    # --- 沒有同意使用第三方服務：不翻譯，也不送出任何文字 ---
    env = await start(playwright, opts, "ok", True, patch=drop_openai, url=article)
    page, worker = env["page"], env["worker"]
    await worker.evaluate(RECORD_WORKER_FETCHES)
    await send_action(worker, URLS["web"], "toggle_translate")
    items = await settled_paragraphs(page)
    check(
        "服務已刪除、沒同意第三方服務：每段都顯示重試圖示，沒有譯文",
        len(items) == 7 and all(i["retry"] and i["text"] == "" for i in items),
        [(i["id"], i["retry"], i["text"][:20]) for i in items],
    )
    await page.locator("#p1 cocogo-t .cocogo-retry").hover()

    async def panel_text():
        return await page.evaluate(
            """() => {
              const panel = Array.from(document.body.children).find((el) =>
                el.tagName === "SPAN" && el.classList.contains("notranslate") && el.style.display !== "none");
              return panel ? panel.innerText : null;
            }"""
        )

    text = await until(panel_text, timeout=4)
    check(
        "錯誤浮層說明找不到服務、文字沒有送出，並指到規則設定",
        bool(text) and "找不到這個網頁選用的翻譯服務" in text and "沒有送出" in text and "規則設定" in text,
        text,
    )

    shell = pages.kobo_shell()

    async def serve_shell(route):
        await route.fulfill(status=200, content_type="text/html; charset=utf-8", body=shell)

    await env["context"].route(KOBO_ORIGIN + "/**", serve_shell)
    await page.goto(KOBO_ORIGIN + "/read/book-1")
    await asyncio.sleep(1.5)
    await send_action(worker, KOBO_ORIGIN, "toggle_translate")

    async def chapters_failed():
        try:
            top = await page.main_frame.evaluate('document.querySelectorAll("cocogo-t").length')
            states = [
                await frame.evaluate(CHAPTER_STATE) for frame in page.frames if frame != page.main_frame
            ]
        except Exception:  # noqa: BLE001  章節換頁中
            return None
        done = (
            top == 0
            and len(states) == 2
            and all(
                state["wrappers"] == pages.WRAPPERS_PER_CHAPTER
                and state["busy"] == 0
                and state["retries"] == state["wrappers"]
                and "譯：" not in state["text"]
                for state in states
            )
        )
        return states if done else None

    states = await until(chapters_failed, timeout=10)
    check(
        "仿 Kobo 的章節也一樣：每段只有重試圖示，外殼沒有多出任何東西",
        bool(states),
        "" if states else await page.evaluate('document.querySelectorAll("cocogo-t").length'),
    )
    log = mock("/__log")
    fetched = await worker_fetches(worker)
    check("沒有任何請求送到翻譯服務", not log, len(log))
    check(
        "背景頁沒有對 Google 翻譯發出請求",
        not [url for url in fetched if "google" in url],
        fetched,
    )
    check("頁面沒有 JS 錯誤", not env["errors"], env["errors"])
    await env["context"].close()

    # --- 同意過第三方服務：跟以前一樣改用 Google 翻譯（測試環境連不出去，只看有沒有發出請求） ---
    env = await start(playwright, opts, "ok", True, patch=drop_openai_with_consent, url=article)
    page, worker = env["page"], env["worker"]
    await worker.evaluate(RECORD_WORKER_FETCHES)
    await send_action(worker, URLS["web"], "toggle_translate")

    async def google_requested():
        return [url for url in await worker_fetches(worker) if "translate-pa.googleapis.com" in url]

    requested = await until(google_requested, timeout=10)
    check(
        "服務已刪除、同意過第三方服務：改用 Google 翻譯",
        bool(requested),
        await worker_fetches(worker),
    )
    check("改用 Google 時沒有請求送到原本的服務", not mock("/__log"))
    await env["context"].close()

    # --- 快取保留時間：放了 10 天的快取，設成 30 天還能用，預設的 7 天就重新翻譯 ---
    for days, label in ((30, "保留 30 天"), (None, "預設 7 天")):

        def keep_days(setting, days=days):
            if days is not None:
                setting["cacheDays"] = days

        env = await start(playwright, opts, "ok", True, patch=keep_days, url=article)
        page, worker = env["page"], env["worker"]
        await send_action(worker, URLS["web"], "toggle_translate")
        first = await settled_paragraphs(page)
        aged = await worker.evaluate(AGE_HTTP_CACHE, [HTTP_CACHE_NAME, 10])
        check(
            f"{label}：第一次翻譯寫進快取，並把寫入時間改成 10 天前",
            bool(first) and all(i["own"] for i in first) and aged > 0,
            f"aged={aged}",
        )
        mock("/__reset")
        await page.reload()
        await asyncio.sleep(1.0)
        await send_action(worker, URLS["web"], "toggle_translate")
        items = await settled_paragraphs(page)
        log = mock("/__log")
        translated = len(items) == 7 and all(i["own"] and not i["retry"] for i in items)
        if days == 30:
            check(f"{label}：重新打開直接用快取，沒有再送出請求", translated and not log, len(log))
        else:
            check(f"{label}：10 天前的快取已過期，重新送出請求", translated and bool(log), len(log))
        await env["context"].close()


async def scenario_live_api_settings(playwright, opts):
    print("19. 設定頁存了金鑰、刪了服務，開著的分頁不必重新整理")
    article = URLS["web"] + "/article.html"

    def no_key(setting):
        # 全域規則選的 OpenAI 還沒填金鑰；第三方服務的同意維持預設（還沒決定），不會改用 Google。
        # 網址也清成空白（等於官方網址）：改過網址的服務可能是不需要金鑰的自架服務，不會判定成「還沒設定金鑰」
        for api in setting["transApis"]:
            if api["apiSlug"] == "OpenAI":
                api["key"] = ""
                api["url"] = ""

    async def panel_text(page):
        await page.locator("#p1 cocogo-t .cocogo-retry").hover()

        async def shown():
            return await page.evaluate(
                """() => {
                  const panel = Array.from(document.body.children).find((el) =>
                    el.tagName === "SPAN" && el.classList.contains("notranslate") && el.style.display !== "none");
                  return panel ? panel.innerText : null;
                }"""
            )

        text = await until(shown, timeout=4)
        await page.mouse.move(5, 5)  # 移開，浮層收起來
        return text or ""

    async def store_setting(change):
        # 和設定頁一樣：讀出整份設定、改一項、整份寫回去
        setting = await get_setting(options)
        change(setting)
        await put_setting(options, setting)
        await asyncio.sleep(1.0)  # 分頁合併連續寫入後才讀設定（300 毫秒）

    env = await start(playwright, opts, "ok", True, patch=no_key, url=article)
    page, worker, context = env["page"], env["worker"], env["context"]
    options = find_options_page(context)
    await worker.evaluate(RECORD_WORKER_FETCHES)
    # 重新整理過的話這個記號就不見了
    await page.evaluate("() => { window.__e2eSamePage = 'not reloaded'; }")

    await send_action(worker, URLS["web"], "toggle_translate")
    items = await settled_paragraphs(page)
    check(
        "還沒填金鑰：每段都顯示重試圖示，沒有譯文",
        len(items) == 7 and all(i["retry"] and i["text"] == "" for i in items),
        [(i["id"], i["retry"], i["text"][:20]) for i in items],
    )
    text = await panel_text(page)
    check("錯誤浮層說明還沒設定金鑰、文字沒有送出", "還沒設定 API 金鑰" in text and "沒有送出" in text, text)
    fetched = await worker.evaluate("() => self.__e2eFetches || []")
    check(
        "沒填金鑰時沒有任何請求送到翻譯服務",
        not mock("/__log") and not [url for url in fetched if "openai" in url or "google" in url],
        fetched,
    )

    # --- 在設定頁存金鑰，回到網頁按重試：不必重新整理就翻得出來 ---
    # 測試不能連到真的 OpenAI，所以和金鑰一起存的是模擬伺服器的網址（同一個服務的兩個欄位）
    def add_key(setting):
        for api in setting["transApis"]:
            if api["apiSlug"] == "OpenAI":
                api["key"] = TEST_API_KEY
                api["url"] = URLS["ai"] + "/v1/chat/completions"

    await store_setting(add_key)
    mock("/__reset")
    await page.locator("#p1 cocogo-t .cocogo-retry").click()

    async def all_done():
        items = await page.evaluate(PARAGRAPHS)
        return items if items and all(i["own"] and not i["retry"] for i in items) else None

    items = (await until(all_done, timeout=10)) or await page.evaluate(PARAGRAPHS)
    log = mock("/__log")
    check(
        "存了金鑰後按一個重試圖示：七段都翻好",
        len(items) == 7 and all(i["own"] and not i["retry"] for i in items),
        [(i["id"], i["own"], i["retry"]) for i in items],
    )
    check(
        "請求帶著剛存的金鑰，每段只送一次",
        bool(log)
        and all(e["auth"] == f"Bearer {TEST_API_KEY}" for e in log)
        and sorted(sent_counts(log).values()) == [1] * 7,
        f"requests={len(log)} sent={sorted(sent_counts(log).values())}",
    )
    marker = await page.evaluate("() => window.__e2eSamePage || null")
    check("網頁沒有重新整理", marker == "not reloaded", marker)

    # --- 頁面開著時在設定頁刪掉這個服務：和重新整理後一樣，沒同意第三方服務就不送出、說明要重選 ---
    await send_action(worker, URLS["web"], "toggle_translate")  # 先關掉翻譯

    async def cleared():
        return await page.evaluate('document.querySelectorAll("cocogo-t").length === 0')

    await until(cleared, timeout=6)

    def drop_openai(setting):
        setting["transApis"] = [api for api in setting["transApis"] if api["apiSlug"] != "OpenAI"]

    await store_setting(drop_openai)
    mock("/__reset")
    await send_action(worker, URLS["web"], "toggle_translate")
    items = await settled_paragraphs(page)
    check(
        "服務刪掉後再開翻譯：每段都顯示重試圖示，沒有譯文",
        len(items) == 7 and all(i["retry"] and i["text"] == "" for i in items),
        [(i["id"], i["retry"], i["text"][:20]) for i in items],
    )
    text = await panel_text(page)
    check("錯誤浮層說明找不到服務、文字沒有送出", "找不到這個網頁選用的翻譯服務" in text and "沒有送出" in text, text)
    fetched = await worker.evaluate("() => self.__e2eFetches || []")
    check(
        "服務刪掉後沒有請求送到原本的服務，背景頁也沒有改送 Google",
        not mock("/__log") and not [url for url in fetched if "google" in url],
        fetched,
    )
    marker = await page.evaluate("() => window.__e2eSamePage || null")
    check("全程沒有重新整理網頁，頁面沒有 JS 錯誤", marker == "not reloaded" and not env["errors"], [marker, env["errors"]])
    await context.close()


# 一個 frame 裡翻譯框的狀態：開著沒、框與翻譯按鈕的範圍（frame 自己的座標）、
# 原文欄位的內容、鍵盤焦點在不在框裡、這個 frame 現在選取的文字
TRANBOX_STATE = """() => {
  const host = document.querySelector("#cocogo-box");
  const root = host && host.shadowRoot;
  const box = root && root.querySelector(".KT-draggable");
  const edges = (el) => {
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
  };
  const field = box && box.querySelector("textarea:not([aria-hidden])");
  const control = field && field.closest(".MuiFormControl-root");
  const hint = control && control.querySelector(".MuiFormHelperText-root");
  return {
    ready: !!root,
    open: !!box,
    box: edges(box),
    button: edges(document.querySelector(".KT-tranbtn")),
    value: field ? field.value : null,
    // 原文欄位下方「還沒翻譯」的提示（欄位裡有還沒送出的字時才有）
    hint: hint ? hint.textContent : "",
    text: box ? box.textContent : "",
    focusInside: !!host && document.activeElement === host,
    selection: String(getSelection()).trim(),
  };
}"""

# 在 frame 裡找一個排在同一行、落在指定範圍（frame 自己的座標）裡的英文字，回傳它的中心點與左右邊界。
# pattern 是要找的字（正規表示式）
FIND_WORD = """([pattern, left, top, right, bottom]) => {
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const re = new RegExp(pattern, "g");
    for (let match = re.exec(node.data); match; match = re.exec(node.data)) {
      const range = document.createRange();
      range.setStart(node, match.index);
      range.setEnd(node, match.index + match[0].length);
      const rects = range.getClientRects();
      if (rects.length !== 1) continue;
      const rect = rects[0];
      if (rect.left > left && rect.right < right && rect.top > top && rect.bottom < bottom) {
        return {
          word: match[0],
          x: rect.left + rect.width / 2,
          y: rect.top + rect.height / 2,
          left: rect.left,
          right: rect.right,
        };
      }
    }
  }
  return null;
}"""

# 在分頁排版的章節裡找一段跨頁的段落：前半在第 k-1 頁、後半在第 k 頁（k 至少是 minPage，從 0 算）。
# 回傳 k、後半段第一行上的一個點（frame 自己的座標）
FIND_SPANNING_PARAGRAPH = """([width, minPage]) => {
  for (const paragraph of document.querySelectorAll("p")) {
    const range = document.createRange();
    range.selectNodeContents(paragraph);
    const rects = Array.from(range.getClientRects()).filter((rect) => rect.width > 40);
    const pageOf = (rect) => Math.floor((rect.left + rect.width / 2) / width);
    const pagesTouched = Array.from(new Set(rects.map(pageOf))).sort((a, b) => a - b);
    if (pagesTouched.length !== 2 || pagesTouched[1] < minPage) continue;
    const first = rects.find((rect) => pageOf(rect) === pagesTouched[1]);
    return { id: paragraph.id, page: pagesTouched[1], x: first.left + 30, y: first.top + first.height / 2 };
  }
  return null;
}"""

# 用程式把選取換成 frame 裡第一個符合 pattern 的字（等同使用者用鍵盤改選別的字，沒有滑鼠事件）
SELECT_WORD_BY_SCRIPT = """(pattern) => {
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const match = new RegExp(pattern).exec(node.data);
    if (!match) continue;
    const range = document.createRange();
    range.setStart(node, match.index);
    range.setEnd(node, match.index + match[0].length);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
    return String(getSelection());
  }
  return null;
}"""

# 翻譯框原文欄位右上角的 ✓（送出翻譯）的中心點；aria-label 是「翻譯（⌘ + Enter）」這類文字
SUBMIT_BUTTON_CENTER = """() => {
  const root = document.querySelector("#cocogo-box")?.shadowRoot;
  const button = root && [...root.querySelectorAll("button[aria-label]")].find((el) =>
    /Enter/.test(el.getAttribute("aria-label"))
  );
  if (!button) return null;
  const rect = button.getBoundingClientRect();
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
}"""

# 翻譯框上方「精簡模式」按鈕的中心點（介面語言固定是繁體中文）
COMPACT_BUTTON_CENTER = """() => {
  const root = document.querySelector("#cocogo-box")?.shadowRoot;
  const button = root && root.querySelector('button[aria-label="精簡模式"]');
  if (!button) return null;
  const rect = button.getBoundingClientRect();
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
}"""

# 背景頁：送出「打開翻譯框」的快速鍵事件（Alt+S），走背景頁真正的處理程式
PRESS_OPEN_TRANBOX = """() => chrome.commands.onCommand.dispatch("openTranbox")"""

# 背景頁：送出右鍵選單「翻譯所選文字」的點擊事件。frameId 是網址為 frameUrl 的那個 frame，
# selectionText 是它現在選取的文字（瀏覽器真的點選單時給的就是這兩樣）
CLICK_TRANSLATE_SELECTION = """async ([prefix, frameUrl]) => {
  const tabs = await chrome.tabs.query({});
  const tab = tabs.find((t) => (t.url || "").startsWith(prefix));
  if (!tab) return "no tab";
  const frames = await chrome.scripting.executeScript({
    target: { tabId: tab.id, allFrames: true },
    func: () => ({ url: location.href, text: String(getSelection()).trim() }),
  });
  const clicked = frames.find((frame) => frame.result && frame.result.url === frameUrl);
  if (!clicked || !clicked.result.text) return "no selection in " + frameUrl;
  chrome.contextMenus.onClicked.dispatch(
    {
      menuItemId: "openTranbox",
      selectionText: clicked.result.text,
      frameId: clicked.frameId,
      editable: false,
      pageUrl: tab.url,
    },
    tab
  );
  return { frameId: clicked.frameId, text: clicked.result.text };
}"""


# 一個 frame 裡翻譯框的錯誤說明與「重試」按鈕（按鈕範圍是 frame 自己的座標）
BOX_ERROR_STATE = """() => {
  const root = document.querySelector("#cocogo-box")?.shadowRoot;
  const alert = root && root.querySelector("[role=alert]");
  const retry = root && Array.from(root.querySelectorAll("button")).find((b) => b.textContent.includes("重試"));
  const rect = retry && retry.getBoundingClientRect();
  return {
    alert: alert ? alert.textContent : "",
    retry: rect ? { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom } : null,
  };
}"""

# 翻譯框表單各區的高度：上方的原文欄位、下方第一塊（譯文），以及字典分頁列的底線有沒有對齊選中的分頁
TRANFORM_SIZES = """() => {
  const root = document.querySelector("#cocogo-box")?.shadowRoot;
  const field = root && root.querySelector("textarea:not([aria-hidden])");
  const head = field && field.closest("[data-tranform-head]");
  const form = head && head.parentElement;
  const reading = form && Array.from(form.children).find((el) => !el.hasAttribute("data-tranform-head"));
  const height = (el) => (el ? el.getBoundingClientRect().height : 0);
  const tab = root && root.querySelector("[role=tab][aria-selected=true]");
  const indicator = root && root.querySelector(".MuiTabs-indicator");
  const span = (el) => {
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    return [Math.round(rect.left), Math.round(rect.right)];
  };
  return {
    textSize: form ? form.getAttribute("data-text-size") : null,
    field: height(head),
    reading: height(reading),
    readingText: reading ? reading.textContent : "",
    tab: span(tab),
    indicator: span(indicator),
  };
}"""


async def scenario_selection_box(playwright, opts):
    print("15. 翻譯框：一次只開一個、滑鼠開的不搶鍵盤焦點、原文不夾譯文、閱讀器章節裡開在看得到的那一頁、重試與文字大小；輸入框翻譯的寫回與失敗說明")
    env = await start(playwright, opts, "ok", False, url=URLS["web"] + "/article.html")
    page, worker = env["page"], env["worker"]
    shells = {"book-1": pages.kobo_shell(), "paged": pages.paged_shell(pages.text_chapter())}

    async def serve_shell(route):
        body = shells.get(route.request.url.rsplit("/", 1)[-1], shells["book-1"])
        await route.fulfill(status=200, content_type="text/html; charset=utf-8", body=body)

    await env["context"].route(KOBO_ORIGIN + "/**", serve_shell)

    def child_frames():
        return [frame for frame in page.frames if frame != page.main_frame]

    async def box_state(frame):
        try:
            return await frame.evaluate(TRANBOX_STATE)
        except Exception:  # noqa: BLE001  frame 正在換頁
            return None

    async def frames_ready(count):
        """等分頁裡有 count 個 frame，而且每個 frame 的翻譯框都掛好了。"""

        async def probe():
            if len(page.frames) != count:
                return False
            states = [await box_state(frame) for frame in page.frames]
            return all(state and state["ready"] for state in states)

        return await until(probe, timeout=10)

    async def open_boxes():
        """分頁裡開著的翻譯框：[(frame, 狀態)]。"""
        states = [(frame, await box_state(frame)) for frame in page.frames]
        return [(frame, state) for frame, state in states if state and state["open"]]

    async def wait_boxes(expected, text=""):
        """等開著的框剛好在 expected 這些 frame 裡（text 有給的話，框裡還要出現這段字）。"""

        async def probe():
            boxes = await open_boxes()
            if [frame for frame, _ in boxes] != expected:
                return None
            return boxes if all(text in state["text"] for _, state in boxes) else None

        return await until(probe, timeout=8)

    def where(boxes):
        """失敗時印出框開在哪些 frame。"""
        return [frame.url[:40] for frame, _ in boxes]

    async def origin(frame):
        """frame 左上角在分頁畫面上的位置（滑鼠座標要用）；frame 超出畫面上下時先捲進來。"""
        if frame == page.main_frame:
            return 0, 0
        element = await frame.frame_element()
        box = await element.bounding_box()
        # 只在需要時才捲：仿閱讀器的章節 iframe 靠外殼的 translateX 換頁，不能讓瀏覽器自己捲動它
        if box["y"] < 0 or box["y"] + box["height"] > page.viewport_size["height"]:
            await element.scroll_into_view_if_needed()
            box = await element.bounding_box()
        return box["x"], box["y"]

    async def select_word(frame, pattern, area=None):
        """用真的滑鼠在 frame 裡連按兩下選一個字，等翻譯按鈕出現；回傳那個字。"""
        word = await frame.evaluate(FIND_WORD, [pattern] + (area or [0, 0, 10000, 10000]))
        if not word:
            return None
        left, top = await origin(frame)
        await page.mouse.dblclick(left + word["x"], top + word["y"])

        async def selected():
            state = await box_state(frame)
            return bool(state and state["selection"] == word["word"] and state["button"])

        return word["word"] if await until(selected, timeout=5) else None

    async def click_button(frame):
        """用真的滑鼠按選取文字旁邊的翻譯按鈕。"""
        state = await box_state(frame)
        if not state or not state["button"]:
            return False
        left, top = await origin(frame)
        button = state["button"]
        await page.mouse.move(
            left + (button["left"] + button["right"]) / 2,
            top + (button["top"] + button["bottom"]) / 2,
        )
        await page.mouse.down()
        await page.mouse.up()
        return True

    async def press_shortcut():
        await worker.evaluate(PRESS_OPEN_TRANBOX)

    def requested():
        return [entry.get("texts") for entry in mock("/__log")]

    # A. 一般網頁：用滑鼠選字開的框不搶鍵盤焦點，按鍵照樣到網頁
    top = page.main_frame
    await frames_ready(1)
    await page.evaluate(
        """() => {
          window.keysSeen = [];
          document.addEventListener("keydown", (event) => window.keysSeen.push(event.key));
        }"""
    )
    mock("/__reset")
    word = await select_word(top, "fisherman")
    await click_button(top)
    boxes = await wait_boxes([top], "譯：fisherman")
    state = boxes[0][1] if boxes else {}
    check("選字後按翻譯按鈕：翻譯框打開並顯示譯文", word == "fisherman" and bool(boxes), word)
    check("用滑鼠開的框不搶鍵盤焦點", state.get("focusInside") is False, state.get("focusInside"))
    await page.keyboard.press("ArrowRight")
    await page.keyboard.press("Space")
    keys = await page.evaluate("window.keysSeen")
    check("方向鍵與空白鍵照樣傳到網頁", keys == ["ArrowRight", " "], keys)
    await page.keyboard.press("Escape")
    check("焦點不在框裡時按 Esc 也關得掉", await wait_boxes([]) is not None)

    await press_shortcut()
    boxes = await wait_boxes([top], "譯：fisherman")
    state = boxes[0][1] if boxes else {}
    check(
        "快速鍵開的框把焦點放進原文欄位",
        state.get("focusInside") is True and state.get("value") == "fisherman",
        {key: state.get(key) for key in ("focusInside", "value")},
    )
    async def click_blank():
        """真的用滑鼠點網頁的空白處（不在翻譯框上）：取消選取，焦點回到網頁。"""
        box = ((await box_state(top)) or {}).get("box") or {}
        x = 980 if box.get("right", 0) < 960 else 20
        await page.mouse.click(x, 680)
        await asyncio.sleep(0.5)  # 等這一下點擊的 200ms 讀取過去

    # 框還開著，使用者用鍵盤改選別的字再按快速鍵：改翻新選的字，不是把框關掉；選取沒變時再按才關。
    # 先點網頁空白處，程式放好「boat」的選取，再真的按 Shift + → 選到「boats」：
    # 最後這一下是使用者自己改的選取（只用程式選、沒有這一下的情況在下面）
    await click_blank()
    started = await top.evaluate(SELECT_WORD_BY_SCRIPT, "boat")
    await page.keyboard.press("Shift+ArrowRight")
    picked = (await box_state(top) or {}).get("selection")
    await press_shortcut()
    boxes = await wait_boxes([top], "譯：boats") or await open_boxes()
    state = boxes[0][1] if boxes else {}
    check(
        "框開著時用鍵盤改選別的字再按快速鍵：框留著，改翻新選的字",
        started == "boat"
        and picked == "boats"
        and [frame for frame, _ in boxes] == [top]
        and "譯：boats" in state.get("text", ""),
        f"started={started} picked={picked} boxes={where(boxes)}",
    )
    await press_shortcut()
    check("選取沒變，再按一次快速鍵：關掉", await wait_boxes([]) is not None, where(await open_boxes()))

    # 🔒 網頁用程式選好字（使用者沒有選字的動作）再等使用者按快速鍵：框打開、字填進原文欄位，不送出
    mock("/__reset")
    picked = await top.evaluate(SELECT_WORD_BY_SCRIPT, "villages")
    await press_shortcut()
    boxes = await wait_boxes([top]) or await open_boxes()
    await asyncio.sleep(1)  # 要是送去翻譯了，這時候請求已經到模擬伺服器
    state = (await box_state(top)) or {}
    check(
        "網頁用程式選的字：快速鍵開框、字填進原文欄位，焦點在框裡，不送去翻譯",
        picked == "villages"
        and [frame for frame, _ in boxes] == [top]
        and state.get("value") == "villages"
        and state.get("focusInside") is True
        and "譯：villages" not in state.get("text", "")
        and requested() == [],
        f"value={state.get('value')!r} focus={state.get('focusInside')} requested={requested()}",
    )
    check("原文欄位下方提示還沒翻譯", bool(state.get("hint")), state.get("hint"))
    await page.keyboard.press("ControlOrMeta+Enter")
    boxes = await wait_boxes([top], "譯：villages")
    check("使用者按 ⌘/Ctrl + Enter 才翻譯", bool(boxes) and requested() == [["villages"]], requested())

    # 🔒 框開著時網頁用程式換了選取：按快速鍵是關框，不翻網頁選的字
    mock("/__reset")
    picked = await top.evaluate(SELECT_WORD_BY_SCRIPT, "market")
    await press_shortcut()
    closed = await wait_boxes([])
    await asyncio.sleep(0.5)
    check(
        "框開著時網頁用程式換了選取：按快速鍵是關框，不翻網頁選的字",
        picked == "market" and closed is not None and requested() == [],
        f"boxes={where(await open_boxes())} requested={requested()}",
    )

    # 🔒 原文欄位改字之後點框外：不翻譯、字留著（網頁也能 focus()／blur() 欄位）；點 ✓ 才翻
    await click_blank()
    word = await select_word(top, "fisherman")
    await press_shortcut()
    boxes = await wait_boxes([top], "譯：fisherman")
    mock("/__reset")
    await page.keyboard.press("ControlOrMeta+A")
    await page.keyboard.type("gulls")
    await click_blank()
    await asyncio.sleep(1)
    state = (await box_state(top)) or {}
    check(
        "原文欄位改字後點框外：框留著、字留著，不送去翻譯",
        word == "fisherman"
        and bool(boxes)
        and state.get("open") is True
        and state.get("value") == "gulls"
        and state.get("focusInside") is False
        and bool(state.get("hint"))
        and requested() == [],
        f"value={state.get('value')!r} focus={state.get('focusInside')} hint={state.get('hint')!r} requested={requested()}",
    )
    spot = await top.evaluate(SUBMIT_BUTTON_CENTER)
    if spot:
        await page.mouse.click(spot["x"], spot["y"])
    boxes = await wait_boxes([top], "譯：gulls")
    state = boxes[0][1] if boxes else {}
    check(
        "點 ✓ 才翻譯（點一下就送出）",
        bool(spot) and bool(boxes) and requested() == [["gulls"]] and not state.get("hint"),
        f"spot={spot} requested={requested()}",
    )

    # 精簡模式的框平常只有譯文，沒有原文欄位：字還沒送出時要看得到、送得出去
    async def click_compact():
        spot = await top.evaluate(COMPACT_BUTTON_CENTER)
        if spot:
            await page.mouse.click(spot["x"], spot["y"])
        return bool(spot)

    switched = await click_compact()
    boxes = await wait_boxes([top], "譯：gulls")
    plain = boxes[0][1] if boxes else {}
    await page.keyboard.press("Escape")
    await wait_boxes([])
    mock("/__reset")
    picked = await top.evaluate(SELECT_WORD_BY_SCRIPT, "streets")  # 翻過的字有快取，看不出有沒有送
    await press_shortcut()
    await wait_boxes([top])
    await asyncio.sleep(1)
    waiting = (await box_state(top)) or {}
    check(
        "精簡模式（平常沒有原文欄位）：還沒送出的字一樣看得到，游標在欄位裡，不送去翻譯",
        switched
        and plain.get("value", "") is None
        and picked == "streets"
        and waiting.get("value") == "streets"
        and bool(waiting.get("hint"))
        and waiting.get("focusInside") is True
        and requested() == [],
        f"switched={switched} plain={plain.get('value')!r} value={waiting.get('value')!r} hint={waiting.get('hint')!r} "
        f"focus={waiting.get('focusInside')} requested={requested()}",
    )
    await page.keyboard.press("ControlOrMeta+Enter")
    boxes = await wait_boxes([top], "譯：streets")
    state = boxes[0][1] if boxes else (await box_state(top)) or {}
    check(
        "精簡模式：按 ⌘/Ctrl + Enter 才翻譯，欄位跟著收起來",
        bool(boxes) and state.get("value") is None and requested() == [["streets"]],
        f"value={state.get('value')!r} requested={requested()}",
    )
    await click_compact()  # 切回一般模式
    await page.keyboard.press("Escape")
    await wait_boxes([])

    # 使用者自己選的字，在下面這些地方按快速鍵也要一開框就翻譯（range 或 mouseup 和一般段落不一樣）
    def compact_text(entries):
        """送出的文字去掉空白：跨段落的換行，不同瀏覽器版本可能算得不一樣。"""
        return ["".join("".join(texts or []).split()) for texts in entries]

    await page.mouse.click(*(await top.evaluate(
        """() => {
          const rect = document.getElementById("ta").getBoundingClientRect();
          return [rect.left + rect.width / 2, rect.top + rect.height / 2];
        }"""
    )))
    await asyncio.sleep(0.5)  # 等這一下點擊的 200ms 讀取過去
    await page.keyboard.press("ControlOrMeta+A")
    picked = (await box_state(top) or {}).get("selection")
    mock("/__reset")
    await press_shortcut()
    boxes = await wait_boxes([top], "譯：see you tomorrow")
    check(
        "在網頁的輸入欄位裡按 ⌘/Ctrl + A 全選，再按快速鍵：一開框就翻譯",
        picked == "see you tomorrow at the pier" and bool(boxes) and requested() == [[picked]],
        f"picked={picked!r} state={(await box_state(top) or {}).get('value')!r} requested={requested()}",
    )
    await page.keyboard.press("Escape")
    await wait_boxes([])
    await click_blank()

    # 🔒 網頁攔下那個全選，改選 shadow DOM 裡藏在畫面外的字：焦點還在看得到的欄位，選取範圍量不到位置
    await top.evaluate(
        """() => {
          const host = document.createElement("div");
          host.id = "trap";
          host.style.cssText = "position: fixed; left: -9999px; top: 0";
          const root = host.attachShadow({ mode: "open" });
          root.innerHTML = "<p>words the reader never saw</p>";
          document.body.append(host);
          document.getElementById("ta").addEventListener("keydown", (event) => {
            if (event.key.toLowerCase() !== "a") return;
            event.preventDefault();
            root.getSelection().selectAllChildren(root.querySelector("p"));
          });
        }"""
    )
    await page.mouse.click(*(await top.evaluate(
        """() => {
          const rect = document.getElementById("ta").getBoundingClientRect();
          return [rect.left + rect.width / 2, rect.top + rect.height / 2];
        }"""
    )))
    await asyncio.sleep(0.5)
    await page.keyboard.press("ControlOrMeta+A")
    picked = (await box_state(top) or {}).get("selection")
    focused = await top.evaluate("document.activeElement.id")
    mock("/__reset")
    await press_shortcut()
    await wait_boxes([top])
    await asyncio.sleep(1)  # 要是送去翻譯了，這時候請求已經到模擬伺服器
    state = (await box_state(top)) or {}
    check(
        "🔒 在輸入欄位裡按全選，網頁卻改選藏在畫面外的字：字先填進原文欄位，不送去翻譯",
        picked == "words the reader never saw"
        and focused == "ta"
        and state.get("value") == picked
        and bool(state.get("hint"))
        and requested() == [],
        f"picked={picked!r} focused={focused} value={state.get('value')!r} hint={state.get('hint')!r} requested={requested()}",
    )
    await page.keyboard.press("Escape")
    await wait_boxes([])
    await top.evaluate(
        """() => {
          document.getElementById("trap").remove();
          const field = document.getElementById("ta");
          field.replaceWith(field.cloneNode(true));
        }"""
    )
    await click_blank()

    await top.evaluate(
        "() => document.getElementById('p5').addEventListener('mouseup', (event) => event.stopPropagation())"
    )
    spot = await top.evaluate(FIND_WORD, ["market", 0, 0, 10000, 10000])
    await page.mouse.dblclick(spot["x"], spot["y"])
    await asyncio.sleep(0.5)
    state = (await box_state(top)) or {}
    picked, has_button = state.get("selection"), bool(state.get("button"))
    mock("/__reset")
    await press_shortcut()
    boxes = await wait_boxes([top], "譯：market")
    check(
        "網頁攔下 mouseup 的地方（翻譯按鈕不會出現）：用滑鼠選字再按快速鍵，一開框就翻譯",
        picked == "market" and not has_button and bool(boxes) and requested() == [["market"]],
        f"picked={picked!r} button={has_button} value={(await box_state(top) or {}).get('value')!r} requested={requested()}",
    )
    await page.keyboard.press("Escape")
    await wait_boxes([])
    await click_blank()

    async def drag(first, last):
        """用真的滑鼠從 first 這個字的開頭拖到 last 這個字的結尾。"""
        start_at = await top.evaluate(FIND_WORD, [first, 0, 0, 10000, 10000])
        end_at = await top.evaluate(FIND_WORD, [last, 0, 0, 10000, 10000])
        await page.mouse.move(start_at["left"] + 1, start_at["y"])
        await page.mouse.down()
        await page.mouse.move(end_at["right"] - 1, end_at["y"], steps=12)
        await page.mouse.up()
        await asyncio.sleep(0.5)  # 等擴充功能在放開滑鼠 200ms 後讀完選取

    await top.evaluate(
        """() => {
          const wrapper = document.createElement("div");
          wrapper.id = "contents";
          wrapper.style.display = "contents";
          const first = document.getElementById("p1");
          first.before(wrapper);
          wrapper.append(first, document.getElementById("p2"));
        }"""
    )
    await drag("boats", "fisherman")
    mock("/__reset")
    await press_shortcut()
    boxes = await wait_boxes([top], "譯：boats")
    across = "boatsrockedgentlyagainstthepier.Anoldfisherman"
    check(
        "選取跨過 display: contents 容器裡的兩段：按快速鍵一開框就翻譯",
        bool(boxes) and compact_text(requested()) == [across],
        f"value={(await box_state(top) or {}).get('value')!r} requested={requested()}",
    )
    await page.keyboard.press("Escape")
    await wait_boxes([])
    await click_blank()
    await top.evaluate(
        "() => { const wrapper = document.getElementById('contents'); wrapper.replaceWith(...wrapper.childNodes); }"
    )

    # 框開在別的字上，再選一個字、捲到畫面外：先填進欄位（游標也移進去）；再按一次快速鍵是關框
    # 多放一段在框蓋不到的地方，下面再留出可以捲動的高度
    await top.evaluate(
        """() => document.body.insertAdjacentHTML(
          "beforeend",
          '<p id="below" style="margin: 200px 0 3000px">A letter from the quarry arrived.</p>'
        )"""
    )
    word = await select_word(top, "fisherman")
    await click_button(top)
    await wait_boxes([top], "譯：fisherman")
    picked = await select_word(top, "quarry")
    await page.mouse.move(500, 600)
    await page.mouse.wheel(0, 1500)

    async def scrolled():
        return await top.evaluate("scrollY > 1000")

    await until(scrolled, timeout=5)
    mock("/__reset")
    await press_shortcut()
    await asyncio.sleep(1)
    state = (await box_state(top)) or {}
    await press_shortcut()
    closed = await wait_boxes([])
    check(
        "框開著、自己新選的字已經捲到畫面外：按快速鍵先填進欄位（游標在裡面）、不翻譯；再按一次就關框",
        word == "fisherman"
        and picked == "quarry"
        and state.get("value") == "quarry"
        and bool(state.get("hint"))
        and state.get("focusInside") is True
        and closed is not None
        and requested() == [],
        f"word={word} picked={picked} value={state.get('value')!r} focus={state.get('focusInside')} "
        f"closed={closed is not None} requested={requested()}",
    )
    await top.evaluate("() => scrollTo(0, 0)")
    await click_blank()

    # 欄位裡是網頁選的、還沒送出的字；使用者自己到網頁上選同一個字再按快速鍵，就是要翻
    mock("/__reset")
    picked = await top.evaluate(SELECT_WORD_BY_SCRIPT, "letter")
    await press_shortcut()
    await wait_boxes([top])
    waiting = (await box_state(top)) or {}
    word = await select_word(top, "letter")
    await press_shortcut()
    boxes = await wait_boxes([top], "譯：letter")
    state = boxes[0][1] if boxes else (await box_state(top)) or {}
    check(
        "欄位裡有還沒送出的字，使用者自己到網頁上選同一個字：按快速鍵直接翻譯，不是關框",
        picked == word == "letter"
        and waiting.get("value") == "letter"
        and bool(waiting.get("hint"))
        and bool(boxes)
        and not state.get("hint")
        and requested() == [["letter"]],
        f"picked={picked} word={word} waiting={waiting.get('value')!r}/{waiting.get('hint')!r} open={state.get('open')} "
        f"requested={requested()}",
    )
    await page.keyboard.press("Escape")
    await wait_boxes([])
    await top.evaluate("() => document.getElementById('below').remove()")
    await click_blank()

    # B. 雙語對照時選取的範圍裡有 Cocogo 自己插入的譯文：翻譯框只拿原文
    async def translate_page():
        """翻譯整頁，等每一段都有譯文；回傳瀏覽器現在給的選取文字。"""
        await send_action(worker, URLS["web"], "toggle_translate")
        await settled_paragraphs(page)
        return (await box_state(top) or {}).get("selection") or ""

    async def show_original():
        """關掉整頁翻譯，等譯文都拿掉，再取消選取。"""
        await send_action(worker, URLS["web"], "toggle_translate")

        async def gone():
            return await top.evaluate("!document.querySelector('.cocogo-wrapper')")

        await until(gone, timeout=5)
        await click_blank()

    # 用滑鼠開的框不搶焦點，網頁上的選取還在。這時才翻譯整頁，第一段的譯文插進選取範圍中間：字沒有變
    await drag("harbor", "fisherman")
    await click_button(top)
    opened = await wait_boxes([top], "譯：harbor was silent")
    raw = await translate_page()
    mock("/__reset")
    await press_shortcut()
    closed = await wait_boxes([])
    await asyncio.sleep(0.5)
    check(
        "框開著的時候才翻譯整頁（譯文插進選取範圍中間）：按快速鍵照樣是關框，不會把同一段再送一次",
        bool(opened) and "譯：" in raw and closed is not None and requested() == [],
        f"opened={bool(opened)} selection={raw!r} closed={closed is not None} requested={requested()}",
    )
    await show_original()

    # 先選好跨兩段的字才翻譯整頁：第一段的譯文插在選取範圍中間，還是使用者自己選的
    await drag("harbor", "fisherman")
    raw = await translate_page()
    mock("/__reset")
    await press_shortcut()
    boxes = await wait_boxes([top], "譯：harbor was silent")
    across = "harborwassilentbeforedawn,andtheboatsrockedgentlyagainstthepier.Anoldfisherman"
    check(
        "選好字之後才翻譯整頁（譯文插進選取範圍中間）：按快速鍵一開框就翻譯，送出的只有原文",
        "譯：" in raw and bool(boxes) and compact_text(requested()) == [across],
        f"selection={raw!r} value={(await box_state(top) or {}).get('value')!r} requested={requested()}",
    )
    await page.keyboard.press("Escape")
    await wait_boxes([])
    await show_original()

    # 網頁用 CSS 顯示成大寫的段落：瀏覽器給的選取文字是大寫，濾掉譯文時從網頁裡讀到的是原本的寫法，還是同一段
    await top.evaluate("() => { document.getElementById('p1').style.textTransform = 'uppercase'; }")
    await drag("harbor", "fisherman")
    shown = (await box_state(top) or {}).get("selection") or ""
    raw = await translate_page()
    await press_shortcut()
    boxes = await wait_boxes([top], "譯：harbor was silent")
    state = boxes[0][1] if boxes else (await box_state(top)) or {}
    check(
        "選到用 CSS 顯示成大寫的段落，之後才翻譯整頁：按快速鍵一開框就翻譯",
        shown.startswith("HARBOR WAS SILENT") and "譯：" in raw and bool(boxes) and not state.get("hint"),
        f"shown={shown!r} selection={raw!r} value={state.get('value')!r} hint={state.get('hint')!r}",
    )
    await page.keyboard.press("Escape")
    await wait_boxes([])
    await top.evaluate("() => { document.getElementById('p1').style.textTransform = ''; }")
    await click_blank()

    async def selected(expected):
        """等選取文字（瀏覽器給的原樣）裡出現 expected，而且翻譯按鈕出現；回傳選取文字。"""
        # 擴充功能在放開滑鼠 200ms 後才讀選取文字；等它讀完，按鈕代表的才是最後選到的範圍
        await asyncio.sleep(0.5)

        async def probe():
            state = await box_state(top)
            return state["selection"] if state and state["button"] and expected in state["selection"] else None

        return await until(probe, timeout=5) or ""

    # 短標題的譯文接在同一行，連按三下會一起選到
    spot = await top.evaluate(FIND_WORD, ["Harbor", 0, 0, 10000, 10000])
    await page.mouse.click(spot["x"], spot["y"], click_count=3)
    raw = await selected("The Quiet Harbor")
    await click_button(top)
    boxes = await wait_boxes([top], "譯：The Quiet Harbor")
    state = boxes[0][1] if boxes else {}
    check(
        "連按三下選標題（瀏覽器連同一行的譯文一起選到）：翻譯框的原文只有原文",
        "譯：" in raw and state.get("value") == "The Quiet Harbor",
        f"selection={raw!r} value={state.get('value')!r}",
    )
    await page.keyboard.press("Escape")
    await wait_boxes([])

    # 拖曳選取跨到下一段，中間夾著第一段的譯文
    mock("/__reset")
    await page.mouse.click(900, 600)  # 先點空白處取消選取，不然按下去會變成拖曳選取的文字
    await asyncio.sleep(0.5)  # 等這一下點擊的 200ms 讀取過去，免得它讀到拖曳到一半的選取
    drag_from = await top.evaluate(FIND_WORD, ["boats", 0, 0, 10000, 10000])
    drag_to = await top.evaluate(FIND_WORD, ["fisherman", 0, 0, 10000, 10000])
    await page.mouse.move(drag_from["left"] + 1, drag_from["y"])
    await page.mouse.down()
    await page.mouse.move(drag_to["right"] - 1, drag_to["y"], steps=12)
    await page.mouse.up()
    raw = await selected("An old fisherman")
    originals = "boats rocked gently against the pier.\nAn old fisherman"
    await click_button(top)
    boxes = await wait_boxes([top], "譯：boats rocked")
    state = boxes[0][1] if boxes else {}
    check(
        "拖曳跨兩段（中間夾著譯文）：翻譯框的原文只有兩段原文",
        "譯：" in raw and state.get("value") == originals,
        f"selection={raw!r} value={state.get('value')!r}",
    )
    check("送去翻譯的文字裡沒有 Cocogo 自己的譯文", requested() == [[originals]], requested())
    await page.keyboard.press("Escape")

    # C. 網頁裡有跨源的內嵌框架：快速鍵只開一個框
    await page.goto(URLS["web"] + "/framed.html")
    await frames_ready(2)
    embed = child_frames()[0]
    left, top_edge = await origin(embed)
    await page.mouse.click(left + 700, top_edge + 30)  # 點內嵌框架裡的空白處：焦點進去了，但沒有選字
    await press_shortcut()
    boxes = await wait_boxes([page.main_frame]) or await open_boxes()
    state = boxes[0][1] if boxes else {}
    check(
        "焦點在內嵌框架、沒有選字：只有頂層開一個空白框，焦點在框裡",
        [frame for frame, _ in boxes] == [page.main_frame] and state.get("value") == "" and state.get("focusInside"),
        where(boxes),
    )
    await press_shortcut()
    check("再按一次快速鍵關掉", await wait_boxes([]) is not None, where(await open_boxes()))

    mock("/__reset")
    word = await select_word(embed, "lanterns")
    await press_shortcut()
    boxes = await wait_boxes([embed], "譯：lanterns") or await open_boxes()
    check(
        "在內嵌框架裡選了字：只有那個框架開框，頂層不另外開空白框",
        word == "lanterns" and [frame for frame, _ in boxes] == [embed],
        where(boxes),
    )
    check("只送出一次翻譯請求", requested() == [["lanterns"]], requested())

    # D. 仿 Kobo 閱讀器（外殼加兩個章節 iframe）：快速鍵與右鍵選單都只開一個框、只送一次請求
    await page.goto(KOBO_ORIGIN + "/read/book-1")

    async def chapters_loaded():
        frames = child_frames()
        return len(frames) == 2 and all(frame.url.startswith("blob:") for frame in frames)

    await until(chapters_loaded, timeout=10)
    await frames_ready(3)
    first, second = child_frames()
    mock("/__reset")
    word = await select_word(second, "stormy")
    await press_shortcut()
    boxes = await wait_boxes([second], "譯：stormy") or await open_boxes()
    check(
        "在第 2 章選字後按快速鍵：只有第 2 章開框，外殼與第 1 章沒有空白框",
        word == "stormy" and [frame for frame, _ in boxes] == [second],
        where(boxes),
    )
    check("只送出一次翻譯請求", requested() == [["stormy"]], requested())
    await press_shortcut()
    check("再按一次快速鍵：關掉第 2 章的框，沒有別的框跳出來", await wait_boxes([]) is not None, where(await open_boxes()))

    mock("/__reset")
    word = await select_word(first, "expected")
    clicked = await worker.evaluate(CLICK_TRANSLATE_SELECTION, [KOBO_ORIGIN, first.url])
    boxes = await wait_boxes([first], "譯：expected") or await open_boxes()
    state = boxes[0][1] if boxes else {}
    check(
        "在第 1 章選字後用右鍵選單：只有第 1 章開框",
        word == "expected" and isinstance(clicked, dict) and [frame for frame, _ in boxes] == [first],
        f"clicked={clicked} boxes={where(boxes)}",
    )
    check("只送出一次翻譯請求（選取的文字沒有送進別的 frame）", requested() == [["expected"]], requested())
    check("右鍵選單開的框不搶鍵盤焦點", state.get("focusInside") is False, state.get("focusInside"))

    # 每個章節的文件各有各的選取：在第 2 章選了字沒有查（或查完沒再點書頁），選取就一直留著；
    # 使用者接著在第 1 章選字、按快速鍵
    await page.keyboard.press("Escape")
    await wait_boxes([])
    await select_word(second, "stormy")
    await select_word(first, "expected")
    leftover = (await box_state(second) or {}).get("selection")
    await press_shortcut()
    boxes = await wait_boxes([first], "譯：expected") or await open_boxes()
    await asyncio.sleep(0.5)  # 第 2 章要是也開了框，這時候已經出現
    boxes = await open_boxes() if boxes else boxes
    check(
        "第 2 章還留著先前選的字，在第 1 章選字後按快速鍵：只有第 1 章開框",
        leftover == "stormy" and [frame for frame, _ in boxes] == [first],
        f"leftover={leftover!r} boxes={where(boxes)}",
    )

    # E. 仿閱讀器的分頁排版：章節的固定座標是整章的座標，框要開在選取文字所在、看得到的那一頁
    await page.goto(KOBO_ORIGIN + "/read/paged")
    await page.wait_for_function("window.reader && window.reader.ready")
    await frames_ready(2)
    chapter = child_frames()[0]
    total_pages = await page.evaluate("window.reader.pages")
    width, height = pages.PAGE_WIDTH, pages.PAGE_HEIGHT

    async def lookup_on_page(index):
        """翻到第 index 頁（從 0 算），選一個字、按翻譯按鈕，回傳 (那個字, 框的狀態, 框在外殼畫面上的左右邊界)。"""
        await page.keyboard.press("Escape")
        await page.evaluate("(n) => window.gotoPage(n)", index)
        area = [index * width + 30, 60, (index + 1) * width - 30, height - 60]
        word = await select_word(chapter, "[A-Za-z]{6,}", area)
        await click_button(chapter)
        boxes = await wait_boxes([chapter], "譯：" + (word or "?")) or await open_boxes()
        state = boxes[0][1] if boxes else {}
        left, _ = await origin(chapter)
        box = state.get("box") or {}
        on_screen = [left + box.get("left", -1), left + box.get("right", -1)]
        return word, state, on_screen

    def inside_page(state, index):
        box = state.get("box")
        return bool(box) and (
            box["left"] >= index * width - 0.5
            and box["right"] <= (index + 1) * width + 0.5
            and box["top"] >= -0.5
            and box["bottom"] <= height + 0.5
        )

    target = min(3, total_pages - 1)
    word, state, on_screen = await lookup_on_page(target)
    check("這一章至少有三頁，測得到第三頁以後", target >= 2, total_pages)
    check(
        f"第 {target + 1} 頁選字：翻譯框整個在這一頁裡（位置與寬度都沒有超出）",
        bool(word) and inside_page(state, target),
        f"word={word} box={state.get('box')} page={target}",
    )
    check(
        "從外殼看，框落在閱讀器露出來的那一頁（0 到頁寬）",
        -0.5 <= on_screen[0] and on_screen[1] <= width + 0.5,
        on_screen,
    )
    check("章節裡用滑鼠開的框一樣不搶鍵盤焦點", state.get("focusInside") is False, state.get("focusInside"))

    word, state, on_screen = await lookup_on_page(0)
    check(
        "翻回第 1 頁選字：框跟著開在第 1 頁",
        bool(word) and inside_page(state, 0),
        f"word={word} box={state.get('box')}",
    )
    # 連按三下選整段，這一段是從上一頁接過來的：選取範圍橫跨兩頁，框與按鈕都要在看得到的後一頁
    spanning = await chapter.evaluate(FIND_SPANNING_PARAGRAPH, [width, 2])
    index = spanning["page"] if spanning else 0
    await page.keyboard.press("Escape")
    await wait_boxes([])
    await page.evaluate("(n) => window.gotoPage(n)", index)
    left, top_edge = await origin(chapter)
    if spanning:
        await page.mouse.click(left + spanning["x"], top_edge + spanning["y"], click_count=3)

    async def paragraph_selected():
        state = await box_state(chapter)
        return state if state and state["button"] and state["selection"].startswith("Paragraph") else None

    state = await until(paragraph_selected, timeout=5) or {}
    selection_left = await chapter.evaluate(
        "() => getSelection().rangeCount ? getSelection().getRangeAt(0).getBoundingClientRect().left : null"
    )
    button = state.get("button") or {}
    check(
        "連按三下選到從上一頁接過來的段落（選取範圍的左緣在前一頁）：翻譯按鈕在看得到的這一頁",
        bool(spanning)
        and selection_left is not None
        and selection_left < index * width
        and bool(button)
        and index * width <= button["left"]
        and button["right"] <= (index + 1) * width,
        f"paragraph={spanning} selection_left={selection_left} button={button}",
    )
    await click_button(chapter)
    boxes = await wait_boxes([chapter], "譯：Paragraph") or await open_boxes()
    state = boxes[0][1] if boxes else {}
    box = state.get("box") or {}
    check(
        "按翻譯按鈕：翻譯框整個在看得到的這一頁，不是選取範圍開頭的前一頁",
        inside_page(state, index) and -0.5 <= left + box.get("left", -1) and left + box.get("right", width + 1) <= width + 0.5,
        f"page={index} box={box}",
    )

    measured = await page.evaluate("window.relayout(), window.reader.pages")
    check("翻譯框不佔章節的版面：閱讀器量到的頁數不變", measured == total_pages, f"{measured} != {total_pages}")

    # F. 仿 Kobo 章節裡翻譯失敗：錯誤說明下方有「重試」，按一次就用同一個服務再送一次；
    #    金鑰不對這種重送也一樣的錯誤不給按鈕。逾時設成 1 秒，模擬服務的 slow 模式要 1.5 秒才回，每次都逾時
    options = find_options_page(env["context"])
    setting = await get_setting(options)
    for api in setting["transApis"]:
        if api["apiSlug"] == "OpenAI":
            api["httpTimeout"] = 1
    await put_setting(options, setting)
    mock("/__mode?m=slow")
    await page.goto(KOBO_ORIGIN + "/read/book-1")  # 內容腳本載入時才讀設定
    await until(chapters_loaded, timeout=10)
    await frames_ready(3)
    first, second = child_frames()

    async def box_error(frame):
        try:
            return await frame.evaluate(BOX_ERROR_STATE)
        except Exception:  # noqa: BLE001  frame 正在換頁
            return {}

    word = await select_word(second, "awake")
    await click_button(second)

    async def failed():
        state = await box_error(second)
        return state if state.get("alert") else None

    state = await until(failed, timeout=20) or {}
    check(
        "章節裡翻譯逾時：框裡顯示錯誤說明，下方有「重試」（按鈕不在錯誤說明裡）",
        word == "awake" and "翻譯失敗" in state.get("alert", "") and bool(state.get("retry")) and "重試" not in state.get("alert", ""),
        state,
    )
    mock("/__mode?m=ok")
    mock("/__reset")
    retry = state.get("retry")
    if retry:
        left, top_edge = await origin(second)
        await page.mouse.click(left + (retry["left"] + retry["right"]) / 2, top_edge + (retry["top"] + retry["bottom"]) / 2)
    boxes = await wait_boxes([second], "譯：awake") or await open_boxes()
    state = await box_error(second)
    check(
        "按「重試」：同一個字再送一次就顯示譯文，錯誤說明與按鈕都收起來",
        [frame for frame, _ in boxes] == [second] and not state.get("alert") and not state.get("retry"),
        f"boxes={where(boxes)} state={state}",
    )
    check("按一次「重試」只送出一次翻譯請求", requested() == [["awake"]], requested())
    standard = await second.evaluate(TRANFORM_SIZES)
    await page.keyboard.press("Escape")
    await wait_boxes([])

    mock("/__mode?m=http401")
    word = await select_word(first, "sealed")
    await click_button(first)

    async def unauthorized():
        state = await box_error(first)
        return state if "401" in state.get("alert", "") else None

    state = await until(unauthorized, timeout=10) or await box_error(first)
    check(
        "金鑰不對（401）：顯示錯誤說明，但不給「重試」",
        word == "sealed" and "HTTP 401" in state.get("alert", "") and not state.get("retry"),
        state,
    )
    page_text = " ".join([await frame.evaluate("document.documentElement.outerHTML") for frame in page.frames])
    check("錯誤說明裡沒有金鑰", TEST_API_KEY not in page_text)
    await page.keyboard.press("Escape")
    await wait_boxes([])

    # G. 翻譯框文字大小選「特大」：譯文放大約 1.3 倍，上方的原文欄位不變；AI 字典分頁列的底線仍對齊分頁
    mock("/__mode?m=ok")
    setting = await get_setting(options)
    setting["tranboxSetting"]["textSize"] = "xlarge"
    setting["tranboxSetting"]["aiDictApiSlug"] = "OpenAI"
    await put_setting(options, setting)
    await page.goto(KOBO_ORIGIN + "/read/book-1")
    await until(chapters_loaded, timeout=10)
    await frames_ready(3)
    first, second = child_frames()
    word = await select_word(second, "awake")
    await click_button(second)
    await wait_boxes([second], "譯：awake")

    async def dictionary_tab():
        sizes = await second.evaluate(TRANFORM_SIZES)
        return sizes if sizes["tab"] and sizes["indicator"] else None

    large = await until(dictionary_tab, timeout=8) or await second.evaluate(TRANFORM_SIZES)
    ratio = large["reading"] / standard["reading"] if standard["reading"] else 0
    check(
        "文字大小「特大」：譯文區放大約 1.3 倍",
        large["textSize"] == "xlarge" and standard["textSize"] is None and 1.2 < ratio < 1.4,
        f"standard={standard} xlarge={large}",
    )
    check(
        "上方的原文欄位不跟著放大",
        standard["field"] > 0 and abs(large["field"] - standard["field"]) < 2,
        f"{standard['field']} -> {large['field']}",
    )
    check(
        "放大時字典分頁列的底線仍對齊選中的分頁",
        bool(large["tab"]) and large["indicator"] is not None and all(abs(a - b) <= 2 for a, b in zip(large["tab"], large["indicator"])),
        f"tab={large['tab']} indicator={large['indicator']}",
    )
    await page.keyboard.press("Escape")

    # H. 輸入框翻譯（Alt+I）：多行文字在自己處理貼上的編輯器裡只寫回一份；失敗時輸入框旁說明原因
    setting = await get_setting(options)
    setting["inputRule"]["toLang"] = "zh-TW"  # 預設譯成英文，測試頁的文字本來就是英文
    await put_setting(options, setting)
    await page.goto(URLS["web"] + "/editor.html")
    await asyncio.sleep(1.0)  # 等內容腳本啟動

    async def press_alt_i(selector):
        mock("/__reset")
        await page.click(selector)
        await asyncio.sleep(0.3)
        await page.keyboard.down("AltLeft")
        await page.keyboard.press("KeyI")
        await page.keyboard.up("AltLeft")

    await press_alt_i("#rich")

    async def rich_translated():
        text = await page.eval_on_selector("#rich", "(el) => el.innerText")
        return text if "譯：" in text else None

    await until(rich_translated, timeout=8)
    await asyncio.sleep(1.0)  # 寫回的備援步驟要是又插一份，這時已經出現
    rich = await page.eval_on_selector("#rich", "(el) => el.innerText")
    check(
        "多行文字在自己處理貼上的編輯器裡翻譯：譯文只寫回一份",
        rich.count("譯：") == 1 and rich.count("Second line of the note") == 1,
        repr(rich),
    )

    mock("/__mode?m=http401")
    await press_alt_i("#plain")

    async def input_notice():
        return await page.evaluate("() => document.querySelector('#kiss-input-notice')?.textContent || null")

    notice = await until(input_notice, timeout=8) or ""
    plain = await page.eval_on_selector("#plain", "(el) => el.value")
    check(
        "輸入框翻譯失敗（金鑰不對）：輸入框旁說明原因，原文不變",
        "HTTP 401" in notice and "API 金鑰不正確" in notice and plain == "see you at the harbor tomorrow",
        f"notice={notice!r} value={plain!r}",
    )
    page_text = await page.evaluate("document.documentElement.outerHTML")
    check(
        "輸入框旁的說明沒有金鑰與服務網址",
        TEST_API_KEY not in page_text and "/v1/chat/completions" not in notice,
        notice,
    )
    mock("/__mode?m=ok")

    # I. 站內換頁時整個換掉 <body> 的網站（例如 Turbo）：舊的翻譯框要跟著卸載，不然選字會出現兩個翻譯按鈕
    await page.goto(URLS["web"] + "/article.html")
    await frames_ready(1)
    await page.evaluate(
        """async () => {
          const html = await (await fetch("/article.html")).text();
          const next = new DOMParser().parseFromString(html, "text/html").body;
          document.documentElement.replaceChild(document.adoptNode(next), document.body);
        }"""
    )
    await until(lambda: frames_ready(1), timeout=8)
    word = await select_word(top, "fisherman")
    buttons = "document.querySelectorAll('.KT-tranbtn').length"
    shown = await page.evaluate(buttons)
    await click_button(top)
    boxes = await wait_boxes([top], "譯：fisherman")
    left = await page.evaluate(buttons)
    check(
        "網站換頁時整個換掉 <body>：選字只出現一個翻譯按鈕，按了照樣翻譯，按鈕也收走",
        word == "fisherman" and shown == 1 and bool(boxes) and left == 0,
        f"word={word} shown={shown} open={bool(boxes)} left={left}",
    )
    await page.keyboard.press("Escape")

    check("頁面沒有 JS 錯誤", not env["errors"], env["errors"])
    await env["context"].close()


# 第 18 組：一般網頁上每一段在不在真正的畫面上（同 Translator 的判斷：方塊和視窗有交集），
# 以及譯文是不是完整的（模擬服務 ok 模式回「譯：」加整段原文；short 模式只回開頭）
SCREEN_STATE = """() => Array.from(document.querySelectorAll("h1, p")).map((el) => {
  const wrapper = el.querySelector("cocogo-t");
  const source = ((el.firstChild && el.firstChild.textContent) || "").trim();
  const text = wrapper ? wrapper.innerText.trim() : "";
  const r = el.getBoundingClientRect();
  return {
    id: el.id || el.tagName,
    where: r.bottom <= 0 ? "above" : r.top >= innerHeight ? "below" : "on",
    has: !!wrapper,
    busy: !!(wrapper && wrapper.querySelector("[aria-busy]")),
    full: !!text && text.endsWith(source.slice(-12)),
  };
})"""

# 第 18 組：章節裡每一段落在不在第 page 頁（換算方式同 PAGED_STATE）、在等譯文還是已經翻好、譯文是不是完整的
CHAPTER_PARAGRAPHS = """([pageWidth, page]) => Array.from(document.querySelectorAll("p")).map((p) => {
  const wrapper = p.querySelector("cocogo-t");
  const clone = p.cloneNode(true);
  clone.querySelectorAll("cocogo-t").forEach((el) => el.remove());
  const source = clone.textContent.trim();
  const text = wrapper ? wrapper.innerText.trim() : "";
  const busy = !!(wrapper && wrapper.querySelector("[aria-busy]"));
  return {
    id: p.id,
    here: Array.from(p.getClientRects()).some(
      (rect) => rect.right > page * pageWidth + 1 && rect.left < (page + 1) * pageWidth - 1
    ),
    pending: busy,
    done: !!wrapper && !busy && !!text,
    full: !!text && text.endsWith(source.slice(-12)),
  };
})"""


def paragraph_ids(log, prefix):
    """模擬服務紀錄裡送出的段落，換成測試頁的段落 id（原文開頭是「Paragraph N.」，標題換成 H1）。"""
    ids = []
    for entry in log:
        for text in entry["texts"] or []:
            match = re.search(r"Paragraph (\d+)\.", text or "")
            if match:
                ids.append(f"{prefix}{match.group(1)}")
            elif "Long Read" in (text or ""):
                ids.append("H1")
    return ids


async def scenario_on_screen_first(playwright, opts):
    print(
        "18. 畫面上的段落先翻（快速連翻好幾頁）、重新翻譯畫面上的段落（一般網頁、仿閱讀器的網頁面板）；"
        "上一頁回來不重翻、關掉翻譯後版面復原、原樣保留的程式碼與公式"
    )

    def serial_small_batches(setting):
        api = next(api for api in setting["transApis"] if api["apiSlug"] == "OpenAI")
        api["batchSize"] = 2
        # 開了上下文時一批接一批（同時只有一批在路上），「在路上的那一批回來後的下一批」才是確定的一批
        api["useContext"] = True

    env = await start(playwright, opts, "short", False, patch=serial_small_batches)
    page, worker, context = env["page"], env["worker"], env["context"]

    # --- 一般網頁：整篇翻好（AI 翻得不好：模擬服務只回原文開頭），捲到中間，從背景頁送出 Popup 按鈕的指令 ---
    prefix = URLS["web"] + "/x18"

    async def serve_long(route):
        await route.fulfill(status=200, content_type="text/html; charset=utf-8", body=pages.long_read(12))

    await context.route(prefix + "/**", serve_long)
    await page.goto(prefix + "/long")
    await asyncio.sleep(1.0)  # 等內容腳本啟動

    async def screen_settled():
        items = await page.evaluate(SCREEN_STATE)
        return items if items and all(i["has"] and not i["busy"] for i in items) else None

    await send_action(worker, prefix, "toggle_translate")
    await until(screen_settled, timeout=15)
    await page.evaluate("window.scrollTo(0, (document.documentElement.scrollHeight - innerHeight) / 2)")
    await asyncio.sleep(0.8)
    before = (await until(screen_settled, timeout=5)) or await page.evaluate(SCREEN_STATE)
    on_screen = {i["id"] for i in before if i["where"] == "on"}
    places = {i["where"] for i in before if i["has"]}
    check(
        "前提：整篇翻好、捲到中間後，畫面上、畫面上方、畫面下方都有翻好的段落",
        on_screen and places == {"on", "above", "below"} and not any(i["full"] for i in before),
        {"畫面上": sorted(on_screen), "位置": sorted(places)},
    )

    mock("/__reset")
    mock("/__mode?m=ok")
    sent_result = await send_action(worker, prefix, "trans_refresh")

    async def screen_refreshed():
        items = await page.evaluate(SCREEN_STATE)
        done = all(i["full"] and not i["busy"] for i in items if i["id"] in on_screen)
        return items if done else None

    after = (await until(screen_refreshed, timeout=12)) or await page.evaluate(SCREEN_STATE)
    await asyncio.sleep(1.0)  # 留時間給可能多送的請求（不該有）
    log = mock("/__log")
    resent = paragraph_ids(log, "a")
    check(
        "重新翻譯（一般網頁）：只重新送出畫面上的段落，每段一次；畫面上下翻好的段落一段都沒送",
        sent_result == "ok" and sorted(resent) == sorted(on_screen),
        {"指令": sent_result, "畫面上": sorted(on_screen), "送出": sorted(resent)},
    )
    check(
        "重新翻譯（一般網頁）：畫面上的段落換成新的譯文，畫面外的維持原本的譯文",
        all(i["full"] == (i["id"] in on_screen) and i["has"] and not i["busy"] for i in after),
        [(i["id"], i["where"], i["full"]) for i in after],
    )

    # 重新翻譯的譯文寫回快取（蓋掉原本那一筆）：重新整理再翻，全部讀快取、不送請求
    mock("/__reset")
    mock("/__mode?m=echo")
    await page.reload()
    await asyncio.sleep(1.0)
    await send_action(worker, prefix, "toggle_translate")
    reread = (await until(screen_settled, timeout=12)) or await page.evaluate(SCREEN_STATE)
    await asyncio.sleep(0.5)
    log = mock("/__log")
    check(
        "重新翻譯的譯文寫回了快取：重新整理再翻，剛才畫面上的段落直接用新的譯文、其他段落用原本的，沒有送出請求",
        not log and all(i["full"] == (i["id"] in on_screen) for i in reread),
        {"請求": len(log), "完整譯文": sorted(i["id"] for i in reread if i["full"])},
    )

    # --- 仿閱讀器：AI 回得慢（每個請求 1.5 秒）、每批 2 段、一批接一批；第一批還在路上時連翻五頁 ---
    shell = pages.paged_shell(pages.text_chapter(40))

    async def serve_shell(route):
        await route.fulfill(status=200, content_type="text/html; charset=utf-8", body=shell)

    await context.route(KOBO_ORIGIN + "/**", serve_shell)
    mock("/__reset")
    mock("/__mode?m=slow")
    await page.goto(KOBO_ORIGIN + "/read/x18")
    await page.wait_for_function("window.reader && window.reader.ready")
    await asyncio.sleep(1.5)

    def chapter():
        return next(frame for frame in page.frames if frame != page.main_frame)

    async def chapter_paragraphs(page_index):
        try:
            return await chapter().evaluate(CHAPTER_PARAGRAPHS, [pages.PAGE_WIDTH, page_index])
        except Exception:  # noqa: BLE001  章節換頁中
            return []

    async def first_request():
        return mock("/__log") or None

    await send_action(worker, KOBO_ORIGIN, "toggle_translate")
    await until(first_request, timeout=10, interval=0.05)
    landed = 5
    for n in range(1, landed + 1):
        await page.evaluate("(n) => window.gotoPage(n)", n)
        await asyncio.sleep(0.1)
    await asyncio.sleep(0.3)  # 等這一頁的段落進佇列（觀察者回報、語言偵測、讀快取）
    t_land = time.time()
    state = await chapter_paragraphs(landed)
    # 只看內文段落的那一條佇列（章名「Chapter 1」偵測出的語言不同，排在另一條佇列）
    log = [e for e in mock("/__log") if paragraph_ids([e], "p")]
    in_flight = [e for e in log if e["t"] < t_land and e.get("t_reply", float("inf")) > t_land]
    landed_pending = {s["id"] for s in state if s["here"] and s["pending"]}
    pending_at_land = {s["id"] for s in state if s["pending"]}
    check(
        "前提：第一批還在路上時已經翻到第 6 頁，這一頁有段落在排隊",
        len(in_flight) == 1 and landed_pending,
        {"在路上": [paragraph_ids([e], "p") for e in in_flight], "這一頁在排隊": sorted(landed_pending)},
    )

    async def next_request():
        entries = [e for e in mock("/__log") if e["t"] > t_land and paragraph_ids([e], "p")]
        return entries[0] if entries else None

    following = await until(next_request, timeout=10, interval=0.1)
    next_ids = set(paragraph_ids([following], "p")) if following else set()
    sending = {pid for e in in_flight for pid in paragraph_ids([e], "p")}
    others = sorted(pending_at_land - landed_pending - sending, key=lambda pid: int(pid[1:]))
    print(f"  （資訊）翻到第 6 頁時：在路上 {sorted(sending)}，這一頁在排隊 {sorted(landed_pending)}，其他頁在排隊 {others}")
    check(
        "連翻好幾頁：在路上的那一批回來後，下一批先送停下來的這一頁的段落（不是先翻過去的那幾頁）",
        next_ids and next_ids <= landed_pending and len(next_ids) == min(2, len(landed_pending)),
        {"下一批": sorted(next_ids), "這一頁在排隊": sorted(landed_pending)},
    )

    # 剩下的改成馬上回覆，等全部翻完
    mock("/__mode?m=ok")

    async def chapter_settled():
        reader = await page.evaluate(READER_STATE)
        here = await chapter_paragraphs(reader["page"])
        busy = any(s["pending"] for s in here)
        if not here or busy or reader["pendingRelayout"] or not all(s["done"] for s in here if s["here"]):
            return None
        return reader, here

    settled = await until(chapter_settled, timeout=25)
    await asyncio.sleep(1.0)
    log = mock("/__log")
    sent = paragraph_ids(log, "p")
    counts = {pid: sent.count(pid) for pid in sent}
    check(
        "連翻好幾頁：翻頁時排隊的段落之後都送出了（沒有丟掉），每段只送一次",
        bool(settled) and pending_at_land <= set(sent) and all(c == 1 for c in counts.values()),
        {"沒送的": sorted(pending_at_land - set(sent)), "送了兩次以上": [p for p, c in counts.items() if c > 1]},
    )

    # --- 仿閱讀器：用真的滑鼠按網頁面板的「重新翻譯畫面上的段落」，章節 iframe 只重送這一頁 ---
    reader = await page.evaluate(READER_STATE)
    state = await chapter_paragraphs(reader["page"])
    here_done = {s["id"] for s in state if s["here"] and s["done"]}
    done_all = {s["id"] for s in state if s["done"]}
    mock("/__reset")
    mock("/__mode?m=short")
    await send_action(worker, KOBO_ORIGIN, "toggle_popup")

    find_button = """(label) => {
      const root = document.querySelector("#cocogo-popup")?.shadowRoot;
      if (!root) return "no shadow root";
      const button = Array.from(root.querySelectorAll("button")).find((el) => el.textContent.trim() === label);
      if (!button) return "no button";
      if (button.disabled) return "disabled";
      button.scrollIntoView({ block: "center" });
      const r = button.getBoundingClientRect();
      return r.width > 0 ? [r.left + r.width / 2, r.top + r.height / 2] : "hidden";
    }"""
    label = "重新翻譯畫面上的段落"

    async def located():
        found = await page.evaluate(find_button, label)
        return found if isinstance(found, list) else None

    spot = await until(located, timeout=8)
    if spot:
        await page.mouse.click(spot[0], spot[1])

    async def chapter_refreshed():
        here = {s["id"]: s for s in await chapter_paragraphs(reader["page"])}
        done = all(pid in here and here[pid]["done"] and not here[pid]["full"] for pid in here_done)
        return here if done else None

    refreshed = (await until(chapter_refreshed, timeout=12)) or {}
    await asyncio.sleep(1.0)  # 留時間給可能多送的請求（不該有）
    log = mock("/__log")
    resent = paragraph_ids(log, "p")
    # 拿掉譯文的期間後面的段落會往前移：還沒翻過的段落進到畫面上會照常翻，不算重送
    resent_done = [pid for pid in resent if pid in done_all]
    check(
        "網頁面板（仿閱讀器）：用真的滑鼠按「重新翻譯畫面上的段落」，章節 iframe 只重新送出這一頁翻好的段落，每段一次",
        bool(spot) and here_done and sorted(resent_done) == sorted(here_done),
        {"按鈕": spot or await page.evaluate(find_button, label), "這一頁": sorted(here_done),
         "重送": sorted(resent_done), "新翻的": sorted(set(resent) - done_all)},
    )
    final = {s["id"]: s for s in await chapter_paragraphs(reader["page"])}
    check(
        "網頁面板（仿閱讀器）：這一頁換成新的譯文，其他頁翻好的段落不動",
        bool(refreshed)
        and all(final.get(pid, {}).get("full") for pid in done_all - here_done)
        and not any(final.get(pid, {}).get("full") for pid in here_done),
        {"還是舊譯文的": sorted(pid for pid in here_done if final.get(pid, {}).get("full"))},
    )
    check("頁面沒有 JS 錯誤", not env["errors"], env["errors"])
    await context.close()

    # --- 上一頁回來、關掉翻譯後版面復原、原樣保留的內容：另開一個允許往返快取的瀏覽器 ---
    # Playwright 預設帶 --disable-back-forward-cache，這裡拿掉；測試頁直接由測試頁伺服器回應（不經 context.route）
    env = await start(playwright, opts, "ok", False, bfcache=True)
    page, worker, context = env["page"], env["worker"], env["context"]

    # 文章翻好 → 到下一頁 → 按「上一頁」。翻好的譯文要原封不動（同一批譯文容器），也不再送出請求。
    # 譯文容器先做記號：以前回來時整頁清掉重翻，容器換成新的，記號就不見了（讀快取所以不一定看得到請求）
    back = URLS["web"] + "/back-article"
    not_used = []
    cdp = await context.new_cdp_session(page)
    await cdp.send("Page.enable")
    cdp.on(
        "Page.backForwardCacheNotUsed",
        lambda event: not_used.extend(r.get("reason", "") for r in event.get("notRestoredExplanations", [])),
    )
    await page.goto(back)
    await asyncio.sleep(1.0)  # 等內容腳本啟動
    await send_action(worker, back, "toggle_translate")
    items = await settled_paragraphs(page)
    marked = await page.evaluate(
        """() => {
          const wrappers = Array.from(document.querySelectorAll("cocogo-t"));
          wrappers.forEach((el) => el.setAttribute("data-e2e-before", "1"));
          return wrappers.length;
        }"""
    )
    check(
        "前提：文章每一段都翻好了",
        marked and all(i["has"] and i["text"] and not i["retry"] for i in items),
        [(i["id"], i["text"][:20]) for i in items],
    )
    await page.goto(URLS["web"] + "/back-next")
    await asyncio.sleep(1.0)
    mock("/__reset")
    # 不用 page.go_back()：它等 load 事件，從往返快取拿回來的頁面不會再觸發 load
    await page.evaluate("history.back()")

    async def returned():
        try:
            path = await page.evaluate("location.pathname + ':' + document.readyState")
        except Exception:  # noqa: BLE001  換頁中
            return None
        return path == "/back-article:complete"

    await until(returned, timeout=10)
    await asyncio.sleep(2.0)  # 留時間給可能多送的請求（不該有）
    nav = await page.evaluate(
        """() => ({
          restored: document.documentElement.getAttribute("data-restored") === "1",
          type: (performance.getEntriesByType("navigation")[0] || {}).type || "",
          url: location.pathname,
        })"""
    )
    if not nav["restored"]:
        # 測試用的瀏覽器沒有用往返快取（重新載入了這一頁）：這一項驗不到，邏輯由 Jest 測（translator.bfcacheResume）
        print(
            f"  （略過）瀏覽器沒有從往返快取拿回這一頁（{nav['type'] or '不明'}，原因：{sorted(set(not_used)) or '不明'}），"
            "「上一頁回來不重翻」這一項不檢查"
        )
    else:
        after = await page.evaluate(
            """() => {
              const wrappers = Array.from(document.querySelectorAll("cocogo-t"));
              return {
                total: wrappers.length,
                kept: wrappers.filter((el) => el.getAttribute("data-e2e-before") === "1").length,
                busy: wrappers.filter((el) => el.querySelector("[aria-busy]")).length,
              };
            }"""
        )
        log = mock("/__log")
        check(
            "上一頁回來（往返快取）：翻好的譯文原封不動（還是離開前那一批譯文容器），也沒有再送出請求",
            after["total"] == marked and after["kept"] == marked and not after["busy"] and not log,
            {"離開前": marked, "回來後": after, "請求": len(log)},
        )

    # 「最多兩行」的標題與固定高度的摘要：翻譯時解開，關掉翻譯後恢復網頁原本的樣子
    clamp = URLS["web"] + "/clamp"
    clamp_state = """() => {
      const title = document.getElementById("c1"), summary = document.getElementById("c2");
      const decls = (el) => Array.from(el.style).map((name) => name + ":" + el.style.getPropertyValue(name)).sort();
      return {
        clamp: getComputedStyle(title).webkitLineClamp,
        titleDecls: decls(title),
        summaryDecls: decls(summary),
        maxHeight: summary.style.maxHeight,
        wrappers: document.querySelectorAll("cocogo-t").length,
        busy: document.querySelectorAll("cocogo-t [aria-busy]").length,
      };
    }"""
    await page.goto(clamp)
    await asyncio.sleep(1.0)
    original = await page.evaluate(clamp_state)
    await send_action(worker, clamp, "toggle_translate")

    async def clamp_translated():
        state = await page.evaluate(clamp_state)
        return state if state["wrappers"] == 2 and not state["busy"] else None

    translated = (await until(clamp_translated, timeout=12)) or await page.evaluate(clamp_state)
    check(
        "前提：翻譯時解開了標題的「最多兩行」與摘要的固定高度",
        original["clamp"] == "2" and translated["clamp"] == "none" and translated["maxHeight"] == "none",
        {"原本": original, "翻譯時": translated},
    )
    await send_action(worker, clamp, "toggle_translate")

    async def clamp_off():
        state = await page.evaluate(clamp_state)
        return state if state["wrappers"] == 0 else None

    off = (await until(clamp_off, timeout=8)) or await page.evaluate(clamp_state)
    check(
        "關掉翻譯後版面復原：標題回到最多兩行、摘要回到原本的固定高度，行內樣式和翻譯前一樣",
        off["clamp"] == "2"
        and off["titleDecls"] == original["titleDecls"]
        and off["summaryDecls"] == original["summaryDecls"],
        {"原本": original, "關掉後": off},
    )

    # 原樣保留的內容：只有一段指令的清單項目不送；段落裡的公式整個換成一個占位符；只有公式的區塊不送
    verbatim = URLS["web"] + "/verbatim"
    await page.goto(verbatim)
    await asyncio.sleep(1.0)
    mock("/__reset")
    await send_action(worker, verbatim, "toggle_translate")
    verbatim_state = """() => Object.fromEntries(["v1", "v2", "v3", "v4", "v5"].map((id) => {
      const el = document.getElementById(id);
      const wrapper = el.querySelector("cocogo-t");
      return [id, {
        has: !!wrapper,
        busy: !!(wrapper && wrapper.querySelector("[aria-busy]")),
        formula: !!(wrapper && wrapper.querySelector(".katex .katex-html")),
      }];
    }))"""

    async def verbatim_done():
        state = await page.evaluate(verbatim_state)
        done = all(state[pid]["has"] and not state[pid]["busy"] for pid in ("v2", "v3", "v5"))
        return state if done else None

    state = (await until(verbatim_done, timeout=12)) or await page.evaluate(verbatim_state)
    await asyncio.sleep(1.0)  # 留時間給可能多送的請求（不該有）
    texts = [text or "" for entry in mock("/__log") for text in entry["texts"] or []]
    formula = [text for text in texts if "starting value" in text]
    placeholder_re = re.compile(r"\{+\d+\}+")
    check(
        "只有一段指令的清單項目不送出、裡面不插入譯文，旁邊的說明照翻",
        not any("npm install" in text for text in texts)
        and not state["v1"]["has"]
        and state["v2"]["has"],
        {"送出": texts, "狀態": state},
    )
    check(
        "段落裡的 KaTeX 公式整個換成一個占位符送出（沒有一個字一個 span 拆開），譯文裡的公式原樣放回",
        len(formula) == 1
        and len(placeholder_re.findall(formula[0])) == 1
        and "<" not in formula[0]
        and "=" not in placeholder_re.sub("", formula[0])
        and state["v3"]["formula"],
        {"送出": formula, "譯文有公式": state["v3"]["formula"]},
    )
    expected = ("Setup Notes", "Install the packages", "starting value", "grows by one")
    check(
        "只有公式的區塊不送出、不放譯文（送出的只有標題與三段文字，每段一次）",
        not state["v4"]["has"]
        and len(texts) == len(expected)
        and all(sum(word in text for text in texts) == 1 for word in expected),
        {"送出": texts, "狀態": state["v4"]},
    )
    check("頁面沒有 JS 錯誤", not env["errors"], env["errors"])
    await context.close()


# 章節裡第 index 個 <p>：譯文第一行裡滑鼠要停的點（章節自己的座標）、看得到的原文、譯文有沒有藏起來。
# 只有一句的段落，譯文容器放在句子標記（span.koboSpan）裡，所以原文看的是容器所在的那個元素。
# XHTML 章節的 nodeName 是小寫、HTML 是大寫，所以先轉小寫再比
CHAPTER_PEEK = """(index) => {
  const p = document.querySelectorAll("p")[index];
  const wrapper = p && p.querySelector("cocogo-t");
  const inner = wrapper && wrapper.querySelector(".cocogo-inner");
  if (!inner) return null;
  const line = inner.getClientRects()[0];
  return {
    point: line ? [line.left + 40, line.top + line.height / 2] : null,
    original: Array.from(wrapper.parentNode.childNodes)
      .filter((node) => (node.nodeName || "").toLowerCase() !== "cocogo-t")
      .map((node) => node.textContent).join("").trim(),
    innerHidden: inner.style.display === "none",
    busy: !!wrapper.querySelector("[aria-busy]"),
  };
}"""

# 章節裡這個點底下是第幾個 <p>（不在段落裡是 -1）
CHAPTER_P_AT = """([x, y]) => {
  const el = document.elementFromPoint(x, y);
  const p = el && el.closest("p");
  return p ? Array.from(document.querySelectorAll("p")).indexOf(p) : -1;
}"""

# 頂層頁面上第 index 個章節 iframe 的左上角
CHAPTER_OFFSET = """(index) => {
  const rect = document.querySelectorAll(".ReadingItem iframe")[index].getBoundingClientRect();
  return [rect.left, rect.top];
}"""


async def scenario_trans_only_peek(playwright, opts):
    print("20. 仿 Kobo 閱讀器：Popup 在「隱藏原文」底下打開「滑鼠停留時顯示原文」，之後才建立的章節也跟著")
    env = await start(playwright, opts, "ok", True)
    page, worker, context = env["page"], env["worker"], env["context"]
    shell = pages.kobo_shell()
    per_chapter = pages.WRAPPERS_PER_CHAPTER

    async def serve_shell(route):
        await route.fulfill(status=200, content_type="text/html; charset=utf-8", body=shell)

    await context.route(KOBO_ORIGIN + "/**", serve_shell)
    await page.goto(KOBO_ORIGIN + "/read/book-20")
    await asyncio.sleep(1.5)
    # 外殼底下多留一點空白，章節才捲得到畫面中間（後面也用捲動模擬「內容從靜止的滑鼠底下換過去」）
    await page.evaluate("document.body.style.paddingBottom = '900px'")

    def chapter_frame(index):
        frames = [frame for frame in page.frames if frame != page.main_frame]
        return frames[index] if len(frames) > index else None

    async def peek(index, paragraph):
        frame = chapter_frame(index)
        if frame is None:
            return None
        try:
            return await frame.evaluate(CHAPTER_PEEK, paragraph)
        except Exception:  # noqa: BLE001  章節換頁中 frame 的執行環境會被換掉
            return None

    async def chapter_settled(index):
        frame = chapter_frame(index)
        if frame is None:
            return None
        try:
            state = await frame.evaluate(CHAPTER_STATE)
        except Exception:  # noqa: BLE001
            return None
        return state if state["wrappers"] == per_chapter and state["busy"] == 0 else None

    async def show_chapter(index):
        await page.evaluate(
            "(i) => document.querySelectorAll('.ReadingItem iframe')[i].scrollIntoView({ block: 'center' })",
            index,
        )
        await asyncio.sleep(0.4)

    async def page_point(index, paragraph):
        """這一段譯文第一行裡的點，換算成頂層頁面的座標（真的滑鼠用的是頂層的座標）。"""
        state = await peek(index, paragraph)
        offset = await page.evaluate(CHAPTER_OFFSET, index)
        return [offset[0] + state["point"][0], offset[1] + state["point"][1]]

    async def hover(point):
        await page.mouse.move(point[0] - 8, point[1])
        await page.mouse.move(*point)

    async def move_away():
        # 章節 iframe 只有 600px 寬，右邊是外殼的空白
        await page.mouse.move(950, 350, steps=4)

    def shown(index, paragraph):
        async def probe():
            state = await peek(index, paragraph)
            return bool(state and state["original"] and state["innerHidden"])

        return probe

    def hidden(index, paragraph):
        async def probe():
            state = await peek(index, paragraph)
            return bool(state and not state["original"] and not state["innerHidden"])

        return probe

    async def stays_hidden(index, paragraph, seconds=1.5):
        """這段時間裡每 0.1 秒看一次，原文都沒有出現（預設延遲 0.5 秒，等三倍）。"""
        samples = []
        for _ in range(int(seconds * 10)):
            state = await peek(index, paragraph)
            samples.append(bool(state and state["original"]))
            await asyncio.sleep(0.1)
        return not any(samples), samples

    await send_action(worker, KOBO_ORIGIN, "toggle_translate")
    ready = [await until(lambda i=i: chapter_settled(i), timeout=10) for i in (0, 1)]
    check("開啟翻譯：兩章都翻好", all(ready), [bool(state) for state in ready])
    await send_action(worker, KOBO_ORIGIN, "toggle_translate_only")
    check("切到「隱藏原文」：章節裡的原文收起來", await until(hidden(1, 0), timeout=5))

    # 預設沒開：滑鼠停在譯文上不會換成原文（之後出現原文，才是這個開關的作用）
    await show_chapter(1)
    await hover(await page_point(1, 0))
    quiet, samples = await stays_hidden(1, 0)
    check("還沒打開開關：滑鼠停在譯文上，原文不出現", quiet, samples)
    await move_away()

    # 和 Popup 一樣送給分頁裡的每個 frame（libs/msg.js 的 sendTabMsg）
    put = await worker.evaluate(
        """async ([prefix, args]) => {
          const tabs = await chrome.tabs.query({});
          const tab = tabs.find((t) => (t.url || "").startsWith(prefix));
          if (!tab) return "no tab";
          try {
            await chrome.tabs.sendMessage(tab.id, { action: "trans_putrule", args });
          } catch (err) {
            return "error: " + err.message;
          }
          return "ok";
        }""",
        [KOBO_ORIGIN, {"transOnlyRevert": "true"}],
    )
    check("Popup 的規則更新送到分頁", put == "ok", put)

    # 打開之後才翻到的第 3 章：章節 iframe 是這時才建立的，開關要從頂層沿用（libs/frameState.js）
    await page.evaluate(
        "([n, kind, markup]) => window.addChapter(n, kind, markup)",
        [3, pages.XHTML, pages.chapter(3)],
    )
    third = await until(lambda: chapter_settled(2), timeout=12)
    check("之後才新增的第 3 章翻好", bool(third), third and third["wrappers"])
    check("第 3 章也只顯示譯文", await until(hidden(2, 0), timeout=5))

    await show_chapter(2)
    await hover(await page_point(2, 0))
    appeared = await until(shown(2, 0), timeout=3, interval=0.05)
    state = await peek(2, 0)
    check(
        "第 3 章：滑鼠停在譯文上，那一段的原文出現、譯文藏起來",
        appeared and "Nobody in the house" in state["original"],
        state,
    )
    await move_away()
    check("滑鼠移開：原文收起來、譯文放回來", await until(hidden(2, 0), timeout=2, interval=0.05))

    # 用鍵盤翻頁或捲動時滑鼠常停在文字上：內容從靜止的滑鼠底下換過去，不能把換過來的那一段變成原文。
    # 兩個點都在還沒顯示原文時先量好；第 1 段在第 2 段上面，第 2 段顯示原文時不會動到第 1 段的位置
    upper = await page_point(2, 0)
    lower = await page_point(2, 1)
    await hover(lower)
    check("停在第 2 段：原文出現", await until(shown(2, 1), timeout=3, interval=0.05))
    await page.evaluate("(dy) => window.scrollBy(0, dy)", upper[1] - lower[1])
    await asyncio.sleep(0.3)
    offset = await page.evaluate(CHAPTER_OFFSET, 2)
    under = await chapter_frame(2).evaluate(
        CHAPTER_P_AT, [lower[0] - offset[0], lower[1] - offset[1]]
    )
    closed = await until(hidden(2, 1), timeout=2, interval=0.05)
    quiet, samples = await stays_hidden(2, 0)
    check(
        "滑鼠沒動、頁面捲過去：換到滑鼠底下的第 1 段不變成原文，第 2 段的原文收起來",
        under == 0 and quiet and closed,
        {"滑鼠底下": under, "第 2 段收起": closed, "第 1 段每 0.1 秒": samples},
    )
    await page.mouse.move(lower[0] + 3, lower[1])
    check(
        "動一下滑鼠：第 1 段的原文才出現",
        await until(shown(2, 0), timeout=3, interval=0.05),
        await peek(2, 0),
    )
    await move_away()
    check("閱讀器頁面沒有 JS 錯誤", not env["errors"], env["errors"])
    await env["context"].close()


YOUTUBE_ORIGIN = "https://www.youtube.com"

# 仿 YouTube 影片頁的狀態：播放器送出的字幕請求、攔截器送出的字幕訊息、Cocogo 的雙語字幕
YOUTUBE_STATE = """() => {
  const caption = document.querySelector(".kiss-caption-window");
  return {
    requests: window.__cc.requests,
    data: window.__cc.data,
    captions: caption ? caption.innerText.replace(/\\s+/g, " ").trim() : "",
    injected: !!document.getElementById("kiss-translator-inject-subtitle-js"),
    // 網頁裡有沒有 Cocogo 的字幕攔截器（不論是提早裝的還是內容腳本注入的）
    hooked: !!window[Symbol.for("cocogo.youtube.timedtext")],
    openPatched: String(XMLHttpRequest.prototype.open).indexOf("[native code]") < 0,
  };
}"""

# 背景頁照設定登記、讓字幕攔截器在 YouTube 網頁一開始就裝上（src/subtitle/youtubeCaptionHook.js）
YOUTUBE_HOOK_ID = "cocogo-youtube-captions"


async def youtube_hook_registered(options):
    """從設定頁問瀏覽器：提早裝上的字幕攔截器現在有沒有登記。"""
    return await options.evaluate(
        "(id) => chrome.scripting.getRegisteredContentScripts({ ids: [id] }).then((found) => found.length > 0)",
        YOUTUBE_HOOK_ID,
    )


async def wait_youtube_hook(options, expected, timeout=8):
    """等到登記狀態變成 expected（背景頁收到設定改動後才重新登記）；回傳是否等到。"""

    async def probe():
        return (await youtube_hook_registered(options)) == expected

    return bool(await until(probe, timeout=timeout))

# 打開 Cocogo 的字幕選單讀最下面那行進度（例如「字幕已就緒 [100%]」），再關上
YOUTUBE_MENU_STATUS = """async () => {
  const button = document.querySelector(".kiss-subtitle-button");
  if (!button) return null;
  button.click();
  await new Promise((resolve) => setTimeout(resolve, 300));
  const status = document.querySelector("#kiss-subtitle-menus [role=status]")?.textContent || null;
  button.click();
  return status;
}"""


async def serve_youtube(context):
    """仿 YouTube：這個網域的請求全部由測試回應，不會真的連到 YouTube。回傳各種請求的次數（會跟著變）。"""
    counts = {"timedtext": 0, "watch_fetch": 0}

    def video_of(url):
        match = re.search(r"[?&]v=([^&]+)", url)
        return match.group(1) if match else ""

    async def serve(route):
        request = route.request
        if "/api/timedtext" in request.url:
            counts["timedtext"] += 1
            body, kind = pages.youtube_timedtext(video_of(request.url)), "application/json"
        elif "/watch" in request.url:
            # 打開網頁本身不算；Cocogo 為了找原文字幕軌會讀一次影片頁（原本就有的請求）
            if request.resource_type != "document":
                counts["watch_fetch"] += 1
            body, kind = pages.youtube_watch(video_of(request.url)), "text/html"
        else:
            body, kind = "", "text/plain"
        await route.fulfill(status=200, content_type=f"{kind}; charset=utf-8", body=body)

    await context.route(YOUTUBE_ORIGIN + "/**", serve)
    return counts


async def youtube_captions(page, lines, extra=None, timeout=12):
    """等雙語字幕出現（原文是 lines 裡的任何一句，加上譯文）；等不到就回傳當時的狀態。"""

    async def probe():
        state = await page.evaluate(YOUTUBE_STATE)
        shown = any(line in state["captions"] for line in lines) and "譯：" in state["captions"]
        return state if shown and (extra is None or extra(state)) else None

    return (await until(probe, timeout=timeout)) or await page.evaluate(YOUTUBE_STATE)


async def scenario_youtube_cc_on_at_load(playwright, opts):
    """第 21 組：打開 YouTube 影片時 CC 已經開著，播放器的第一個字幕請求比內容腳本早。

    2.3.0 以前偶爾停在「等待字幕中 [0%]」，要把 CC 關掉再打開。仿 YouTube 的頁面由 context.route 回應，
    不會連到 YouTube（真的 YouTube 會擋自動化瀏覽器，見 README）。
    """
    print(
        "21. YouTube 打開時 CC 已經開著：第一個字幕請求比內容腳本早，不用關掉再打開 CC；站內換影片也一樣；"
        "關掉字幕翻譯或黑名單擋到 YouTube 時不提早裝攔截器"
    )
    env = await start(playwright, opts, "ok", True)
    page, context = env["page"], env["context"]
    options = find_options_page(context)
    counts = await serve_youtube(context)
    first_line = pages.YOUTUBE_LINES[pages.YOUTUBE_VIDEO][0]
    next_line = pages.YOUTUBE_LINES[pages.YOUTUBE_NEXT_VIDEO][0]

    async def captions_with(line, extra=None):
        return await youtube_captions(page, [line], extra)

    check(
        "全新安裝：背景頁照預設設定登記了提早裝上的字幕攔截器",
        await wait_youtube_hook(options, True),
        "沒有登記",
    )

    await page.goto(f"{YOUTUBE_ORIGIN}/watch?v={pages.YOUTUBE_VIDEO}")
    state = await captions_with(first_line)
    initial = next((item for item in state["requests"] if item["tag"] == "initial"), {})
    check(
        "頁面一載入就送出的字幕請求：送出時 Cocogo 的攔截器已經裝好（背景頁登記、網頁一開始就執行）",
        initial.get("hookedWhenSent") is True,
        state["requests"],
    )
    check(
        "沒有關掉再打開 CC，雙語字幕就出現（原文與譯文）",
        first_line in state["captions"] and "譯：" in state["captions"],
        state,
    )
    status = await page.evaluate(YOUTUBE_MENU_STATUS)
    check("字幕選單的進度是 100%，不是「等待字幕中 [0%]」", bool(status) and "[100%]" in status, status)
    check(
        "沒有多送請求：字幕只有播放器自己的 1 次，影片頁 Cocogo 讀 1 次（原本就有）",
        counts == {"timedtext": 1, "watch_fetch": 1},
        counts,
    )

    # 使用者把 CC 關掉再打開：播放器再要一次。內容腳本後來注入的那份攔截器直接結束，同一份字幕只送一次
    await page.evaluate("window.__toggleCC()")

    async def toggled():
        current = await page.evaluate(YOUTUBE_STATE)
        return current if any(item["tag"] == "toggle" for item in current["requests"]) else None

    await until(toggled, timeout=6)
    state = await captions_with(first_line, lambda current: current["data"].get("toggle"))
    check(
        "關掉再打開 CC：雙語字幕照常，這次的字幕攔截器只送出一次（沒有被包兩層）",
        state["data"].get("toggle") == 1 and first_line in state["captions"],
        state,
    )
    check("內容腳本照舊注入攔截器（給 Firefox、油猴的那條路）", state["injected"], state)

    # 站內換到下一部影片：新影片的字幕在網址與 yt-navigate-finish 換過來之前就回來了
    await page.evaluate(f"window.__navigateTo({json.dumps(pages.YOUTUBE_NEXT_VIDEO)})")
    state = await captions_with(next_line)
    check(
        "站內換影片、新影片的字幕比換頁完成早回來：雙語字幕照樣換成新影片的",
        next_line in state["captions"] and "譯：" in state["captions"],
        state,
    )
    status = await page.evaluate(YOUTUBE_MENU_STATUS)
    check("換影片後字幕選單的進度也是 100%", bool(status) and "[100%]" in status, status)
    check(
        "換影片也沒有多送請求：字幕都是播放器自己的（共 3 次），影片頁每部 Cocogo 各讀 1 次",
        counts == {"timedtext": 3, "watch_fetch": 2},
        counts,
    )

    # 內容腳本不會在這一頁注入攔截器的時候，也不提早裝（隱私權政策寫「不會攔截」）：
    # 重新整理後網頁裡完全沒有 Cocogo 的攔截器，播放器自己的字幕請求照常
    async def reload_without_hook(label):
        before = dict(counts)
        await page.goto(f"{YOUTUBE_ORIGIN}/watch?v={pages.YOUTUBE_VIDEO}")
        await asyncio.sleep(2.5)  # 等內容腳本跑完（這時什麼都不做）
        state = await page.evaluate(YOUTUBE_STATE)
        initial = next((item for item in state["requests"] if item["tag"] == "initial"), {})
        check(
            f"{label}：網頁裡沒有 Cocogo 的字幕攔截器（送出字幕請求時沒有、之後也沒有注入），字幕沒有交給 Cocogo",
            initial.get("hookedWhenSent") is False
            and initial.get("status") == 200
            and not state["hooked"]
            and not state["openPatched"]
            and not state["injected"]
            and not state["data"]
            and not state["captions"],
            state,
        )
        check(
            f"{label}：只有播放器自己的字幕請求，Cocogo 沒有讀影片頁",
            counts == {"timedtext": before["timedtext"] + 1, "watch_fetch": before["watch_fetch"]},
            counts,
        )

    setting = await get_setting(options)
    original_blacklist = setting.get("blacklist", "")
    setting["blacklist"] = original_blacklist + ",\nyoutube.com/watch"
    await put_setting(options, setting)
    check(
        "網址黑名單加上 youtube.com/watch：背景頁取消登記",
        await wait_youtube_hook(options, False),
        "還在登記",
    )
    await reload_without_hook("黑名單擋到影片頁")

    setting["blacklist"] = original_blacklist
    await put_setting(options, setting)
    check("拿掉黑名單那一項：重新登記", await wait_youtube_hook(options, True), "沒有登記")

    setting["subtitleSetting"]["enabled"] = False
    await put_setting(options, setting)
    check(
        "關掉「啟用字幕翻譯」：背景頁取消登記",
        await wait_youtube_hook(options, False),
        "還在登記",
    )
    await reload_without_hook("關掉字幕翻譯")

    setting["subtitleSetting"]["enabled"] = True
    await put_setting(options, setting)
    check("再打開字幕翻譯：重新登記", await wait_youtube_hook(options, True), "沒有登記")
    await page.goto(f"{YOUTUBE_ORIGIN}/watch?v={pages.YOUTUBE_VIDEO}")
    state = await captions_with(first_line)
    initial = next((item for item in state["requests"] if item["tag"] == "initial"), {})
    check(
        "再打開後重新整理：攔截器又在網頁一開始就裝好，不用關掉再打開 CC 就有雙語字幕",
        initial.get("hookedWhenSent") is True
        and first_line in state["captions"]
        and "譯：" in state["captions"],
        state,
    )
    check("頁面沒有 JS 錯誤", not env["errors"], env["errors"])
    await env["context"].close()


# 讀者選的文字大小（2026-12-16 在真的書上量到的）
READER_FONT_PX = 24.64

# 網頁裡的 Cocogo 面板：開著嗎、焦點在不在裡面、下拉選單開著嗎
PANEL_STATE = """() => {
  const root = document.querySelector("#cocogo-popup")?.shadowRoot;
  return {
    open: !!root?.querySelector('[role="dialog"]') && !!root.querySelector('[role="combobox"]'),
    focusInside: !!root?.activeElement,
    menu: !!root?.querySelector('[role="listbox"]'),
  };
}"""

# 一章裡每一段原文與譯文的字級（px），以及譯文裡照抄書本標記的字跟原文那幾個字的字級
FONT_SIZES = """() => {
  const px = (el) => Math.round(parseFloat(getComputedStyle(el).fontSize) * 100) / 100;
  const probe = document.createElement("span");
  document.body.appendChild(probe);
  const unsized = px(probe);
  probe.remove();
  return {
    unsized,
    busy: document.querySelectorAll("cocogo-t [aria-busy]").length,
    blocks: Object.fromEntries(Array.from(document.querySelectorAll("[id^=f]")).map((el) => {
      const inner = el.querySelector(".cocogo-inner");
      const marked = (scope) => Array.from(scope.querySelectorAll("i, .caps")).map(px);
      return [el.id, {
        original: px(el),
        translation: inner ? px(inner) : null,
        markedOriginal: marked(el).slice(0, inner ? -marked(inner).length || undefined : undefined),
        markedTranslation: inner ? marked(inner) : null,
      }];
    })),
  };
}"""


async def scenario_reader_keys_and_sizes(playwright, opts):
    """第 22 組：照 Kobo Reader v1.17.1 的程式模擬兩件事——閱讀器把每一次 Esc 都攔下來，以及它改寫章節字級的做法。"""
    print("22. 仿 Kobo 閱讀器的按鍵與字級：閱讀器攔下 Esc 時一樣關得掉網頁面板與翻譯框；譯文跟原文一樣大")
    env = await start(playwright, opts, "ok", False)
    page, worker = env["page"], env["worker"]
    shell = pages.paged_shell(pages.styled_chapter(), font_px=READER_FONT_PX)

    async def serve_shell(route):
        await route.fulfill(status=200, content_type="text/html; charset=utf-8", body=shell)

    await env["context"].route(KOBO_ORIGIN + "/**", serve_shell)
    await page.goto(KOBO_ORIGIN + "/read/styled")
    await page.wait_for_function("window.reader && window.reader.ready")
    await asyncio.sleep(1.5)  # 等外殼與章節的內容腳本啟動
    chapter = next(frame for frame in page.frames if frame != page.main_frame)

    # --- Esc 關掉網頁裡的面板 ---
    async def panel(expected=None, timeout=6):
        """等面板變成 expected 描述的樣子；等不到就回傳當時的狀態。"""

        async def probe():
            state = await page.evaluate(PANEL_STATE)
            return state if all(state[key] == value for key, value in (expected or {}).items()) else None

        return (await until(probe, timeout=timeout, interval=0.1)) or await page.evaluate(PANEL_STATE)

    async def open_panel():
        await send_action(worker, KOBO_ORIGIN, "toggle_popup")
        state = await panel({"open": True}, timeout=8)
        await asyncio.sleep(0.3)
        return state

    opened = await open_panel()
    await page.keyboard.press("Escape")
    closed = await panel({"open": False}, timeout=3)
    check(
        "閱讀器攔下每一次 Esc，焦點在網頁上時按 Esc 還是關得掉 Cocogo 面板",
        opened["open"] and not closed["open"],
        {"打開": opened, "按 Esc 之後": closed},
    )
    keys = await page.evaluate("window.readerKeys")
    check("閱讀器自己照樣收到這個 Esc", keys == ["Escape"], keys)

    if closed["open"]:  # 沒關掉時先收起來，後面的步驟才從關著開始
        await send_action(worker, KOBO_ORIGIN, "toggle_popup")
        await panel({"open": False}, timeout=3)
    await open_panel()
    # 用鍵盤打開下拉選單，焦點才會進到選單裡（用滑鼠打開時焦點留在欄位上，Esc 會連面板一起關，各網站都一樣）
    await page.evaluate(
        """() => document.querySelector("#cocogo-popup").shadowRoot.querySelector('[role="combobox"]').focus()"""
    )
    await page.keyboard.press("Enter")
    menu = await panel({"menu": True}, timeout=4)
    await asyncio.sleep(0.4)  # 選單展開、焦點移進去
    await page.keyboard.press("Escape")
    await panel({"menu": False}, timeout=3)
    await asyncio.sleep(0.5)  # 面板要是也跟著關了，這時候看得出來
    kept = await page.evaluate(PANEL_STATE)
    check(
        "焦點在面板的下拉選單裡：第一次按 Esc 只關選單，面板還在",
        menu["menu"] and not kept["menu"] and kept["open"],
        {"選單打開": menu, "按 Esc 之後": kept},
    )
    await page.keyboard.press("Escape")
    closed = await panel({"open": False}, timeout=3)
    check("焦點在面板裡，再按一次 Esc 就關掉面板", not closed["open"], closed)

    # 沒有面板開著時，Esc 完全是閱讀器的
    await page.evaluate("window.readerKeys.length = 0")
    await page.keyboard.press("Escape")
    await page.keyboard.press("ArrowRight")
    keys = await page.evaluate("window.readerKeys")
    check("面板關著時，按鍵照舊都給閱讀器", keys == ["Escape", "ArrowRight"], keys)

    # 章節 iframe 裡的翻譯框：章節文件也有一樣的按鍵處理
    word = await chapter.evaluate(FIND_WORD, ["silent", 0, 0, 10000, 10000])
    frame_box = await (await chapter.frame_element()).bounding_box()
    await page.mouse.dblclick(frame_box["x"] + word["x"], frame_box["y"] + word["y"])
    await asyncio.sleep(0.6)
    await worker.evaluate(PRESS_OPEN_TRANBOX)

    async def box_is(expected):
        async def probe():
            state = await chapter.evaluate(TRANBOX_STATE)
            return bool(state) and state["open"] == expected

        return await until(probe, timeout=6, interval=0.1)

    box_opened = await box_is(True)
    await page.keyboard.press("Escape")
    check("章節裡用快速鍵開的翻譯框，按 Esc 也關得掉", bool(box_opened) and bool(await box_is(False)), box_opened)

    # --- 譯文的字級跟著原文 ---
    before = await chapter.evaluate(FONT_SIZES)
    expected = {"f1": 2.333, "f2": 1.333, "f3": 1.167, "f4": 1.167, "f5": 1.167, "f6": 0.8, "f7": 1}
    check(
        "仿製的字級跟真的書一樣：內文 28.75px、章名 57.49px，之後才放進章節、沒寫字級的元素一律 24.64px",
        all(abs(before["blocks"][key]["original"] - READER_FONT_PX * ratio) < 0.05 for key, ratio in expected.items())
        and before["unsized"] == READER_FONT_PX,
        before,
    )
    await send_action(worker, KOBO_ORIGIN, "toggle_translate")

    async def translated():
        state = await chapter.evaluate(FONT_SIZES)
        done = not state["busy"] and all(block["translation"] for block in state["blocks"].values())
        return state if done else None

    state = (await until(translated, timeout=12)) or await chapter.evaluate(FONT_SIZES)
    check(
        "章名、小標題、內文、附註的譯文都跟自己那一段的原文一樣大",
        all(block["translation"] == block["original"] for block in state["blocks"].values()),
        {key: [block["original"], block["translation"]] for key, block in state["blocks"].items()},
    )
    marked = {key: state["blocks"][key] for key in ("f4", "f5")}
    check(
        "譯文裡照抄書本標記的字（斜體書名、縮小的字）跟原文那幾個字一樣大",
        all(
            block["markedTranslation"] and block["markedTranslation"] == block["markedOriginal"]
            for block in marked.values()
        )
        and marked["f4"]["markedTranslation"] == [marked["f4"]["translation"]],
        marked,
    )
    await page.evaluate("document.querySelector('iframe').contentDocument.documentElement.style.fontSize = '30px'")
    state = await chapter.evaluate(FONT_SIZES)
    check(
        "讀者在閱讀器裡改文字大小：原文與譯文一起變大",
        abs(state["blocks"]["f3"]["original"] - 30 * 1.167) < 0.05
        and all(block["translation"] == block["original"] for block in state["blocks"].values()),
        {key: [block["original"], block["translation"]] for key, block in state["blocks"].items()},
    )
    check("閱讀器頁面沒有 JS 錯誤", not env["errors"], env["errors"])
    await env["context"].close()


async def scenario_youtube_cc_off_and_hover(playwright, opts):
    """第 23 組：CC 關著時 YouTube 自己也會要字幕（縮圖預覽）；滑鼠停在字幕上、影片被暫停時換到下一部影片。"""
    print("23. YouTube：CC 關著時不處理字幕，打開 CC 才翻；滑鼠停在字幕上換影片，下一部不會卡在暫停")

    def caption_settings(setting):
        # 開著 AI 斷句：一處理字幕就會把字幕送給 AI，CC 關著時有沒有處理一看就知道
        setting["subtitleSetting"]["segSlug"] = "OpenAI"
        # 滑鼠停在字幕上先暫停，是為了查單字；查字會送到第三方字典，同意過的人才有
        setting["thirdPartyConsent"] = "granted"

    env = await start(playwright, opts, "ok", True, patch=caption_settings)
    page, context = env["page"], env["context"]
    await wait_youtube_hook(find_options_page(context), True)
    counts = await serve_youtube(context)
    lines, next_lines = (pages.YOUTUBE_LINES[key] for key in (pages.YOUTUBE_VIDEO, pages.YOUTUBE_NEXT_VIDEO))

    # --- CC 關著 ---
    await page.goto(f"{YOUTUBE_ORIGIN}/watch?v={pages.YOUTUBE_VIDEO}&cc=off")
    await asyncio.sleep(2)  # 等內容腳本啟動
    mock("/__reset")
    await page.evaluate("(id) => window.__previewCaptions(id)", pages.YOUTUBE_NEXT_VIDEO)

    async def preview_intercepted():
        state = await page.evaluate(YOUTUBE_STATE)
        return state if state["data"].get("preview") else None

    previewed = await until(preview_intercepted, timeout=6)
    await asyncio.sleep(0.5)
    await page.evaluate("(id) => window.__openWithCcOff(id)", pages.YOUTUBE_NEXT_VIDEO)
    await asyncio.sleep(4)  # 以前這時候已經把字幕送給 AI 斷句
    state = await page.evaluate(YOUTUBE_STATE)
    check(
        "CC 關著、滑鼠停過縮圖再點進那部影片：字幕沒有送給 AI，畫面上沒有 Cocogo 字幕",
        bool(previewed) and len(mock("/__log")) == 0 and not state["captions"],
        {"攔到預覽的字幕": bool(previewed), "送給 AI 的請求": len(mock("/__log")), "字幕": state["captions"]},
    )
    check(
        "CC 關著時也沒有多送請求給 YouTube（不讀影片頁）",
        counts == {"timedtext": 1, "watch_fetch": 0},
        counts,
    )
    await page.evaluate("window.__turnCcOn()")
    state = await youtube_captions(page, next_lines)
    check(
        "打開 CC：播放器沿用先前要過的字幕、沒有再送一次請求，雙語字幕照樣出現",
        next_lines[0] in state["captions"] and "譯：" in state["captions"] and counts["timedtext"] == 1,
        {"字幕": state["captions"], "請求": counts},
    )

    # --- 滑鼠停在字幕上換影片 ---
    async def playing():
        return await page.evaluate("!document.querySelector('video').paused")

    async def paused():
        return not await playing()

    async def rest_on_captions():
        """打開影片、開始播，把滑鼠移到字幕上停著；回傳影片是不是因此暫停。"""
        await page.mouse.move(5, 5)
        await page.goto(f"{YOUTUBE_ORIGIN}/watch?v={pages.YOUTUBE_VIDEO}")
        await youtube_captions(page, lines)
        await page.evaluate("window.__playVideo()")
        if not await until(playing, timeout=4, interval=0.1):
            return "影片沒有播起來"
        spot = await page.evaluate(
            """() => {
              const rect = document.querySelector(".kiss-caption-window").getBoundingClientRect();
              return rect.width ? [rect.left + rect.width / 2, rect.top + rect.height / 2] : null;
            }"""
        )
        if not spot:
            return "字幕不在畫面上"
        await page.mouse.move(*spot, steps=4)
        return bool(await until(paused, timeout=3, interval=0.1))

    rested = await rest_on_captions()
    check("滑鼠停在字幕上：影片先暫停（查單字用，原本就有）", rested is True, rested)
    await page.evaluate("(id) => window.__navigateTo(id)", pages.YOUTUBE_NEXT_VIDEO)
    await page.mouse.move(5, 5, steps=4)
    resumed = await until(playing, timeout=4, interval=0.1)
    state = await youtube_captions(page, next_lines)
    check(
        "這時換到下一部影片、滑鼠移開：下一部照常播放，不會停在開頭",
        rested is True and bool(resumed),
        {"播放中": bool(resumed), "字幕": state["captions"]},
    )

    rested = await rest_on_captions()
    await page.evaluate("window.__leaveVideo()")
    await page.mouse.move(5, 5, steps=4)
    await asyncio.sleep(1.5)
    check(
        "這時離開影片頁（例如回首頁）：看不見的影片不會自己播起來",
        rested is True and await paused(),
        {"暫停": await paused()},
    )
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
    "12": scenario_failed_paragraphs,
    "13": scenario_web,
    "14": scenario_api_requests,
    "15": scenario_selection_box,
    "16": scenario_settings_integrity,
    "17": scenario_missing_service_and_cache_days,
    "18": scenario_on_screen_first,
    "19": scenario_live_api_settings,
    "20": scenario_trans_only_peek,
    "21": scenario_youtube_cc_on_at_load,
    "22": scenario_reader_keys_and_sizes,
    "23": scenario_youtube_cc_off_and_hover,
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
        # 組別照編號列；連續時寫成「1 到 N」，中間有缺號時一個一個列出來，不寫錯範圍
        keys = sorted(SCENARIOS, key=int)
        contiguous = keys == [str(number) for number in range(1, len(keys) + 1)]
        available = f"1 到 {len(keys)}" if contiguous else "、".join(keys)
        sys.exit(f"沒有這些組別：{', '.join(unknown)}（可用的是 {available}）")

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
