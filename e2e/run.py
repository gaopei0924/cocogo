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


async def put_rule(worker, url_prefix, args):
    """在 Popup 改了規則：一樣送給分頁裡的每個 frame（libs/msg.js 的 sendTabMsg）。送到了回傳 "ok"。"""
    return await worker.evaluate(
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
        [url_prefix, args],
    )


async def ask_tab(worker, url_prefix, action):
    """同 send_action，回傳分頁裡最先回覆的 frame 的回答（工具列的 Popup 拿到的）；沒有 frame 回覆時是 None。"""
    return await worker.evaluate(
        """async ([prefix, action]) => {
          const tabs = await chrome.tabs.query({});
          const tab = tabs.find((t) => (t.url || "").startsWith(prefix));
          return (await chrome.tabs.sendMessage(tab.id, { action })) ?? null;
        }""",
        [url_prefix, action],
    )


# 網頁裡的 Cocogo 面板上的按鈕：先捲到看得見的地方，再回傳它的位置與狀態；沒有這顆按鈕時是 null
PANEL_BUTTON = """(label) => {
  const root = document.querySelector("#cocogo-popup")?.shadowRoot;
  const button = root && Array.from(root.querySelectorAll("button")).find((el) => el.textContent.trim() === label);
  if (!button) return null;
  button.scrollIntoView({ block: "nearest" });
  const rect = button.getBoundingClientRect();
  return {
    x: rect.left + rect.width / 2,
    y: rect.top + rect.height / 2,
    disabled: button.disabled,
    expanded: button.getAttribute("aria-expanded"),
  };
}"""


async def next_frame(page):
    """等剛才的改動真的畫出來，再量位置。

    面板變高、下面超出視窗時要往上挪，是瀏覽器畫下一個畫面時才做的（ResizeObserver），電腦忙時會晚一點；
    太早量會量到還沒挪的位置，照著按就按空了。使用者看到的一定是挪好的。
    """
    await page.evaluate(
        """() => new Promise((done) => {
          requestAnimationFrame(() => requestAnimationFrame(done));
          setTimeout(done, 1000); // 分頁在背景時不會畫畫面，不要一直等
        })"""
    )


async def press_panel_button(page, label, timeout=8):
    """用真的滑鼠按網頁面板上的按鈕（網頁腳本送出的 click() 會被擋）；回傳有沒有按到。"""

    async def ready():
        await next_frame(page)
        button = await page.evaluate(PANEL_BUTTON, label)
        return button if button and not button["disabled"] else None

    button = await until(ready, timeout=timeout)
    if button:
        await page.mouse.click(button["x"], button["y"])
    return bool(button)


async def open_more_options(page, timeout=8):
    """把網頁面板的「更多選項」展開（不常用的開關、記住本站設定、黑名單都收在裡面）；已經展開就不動。"""

    async def state():
        return await page.evaluate(PANEL_BUTTON, "更多選項")

    async def expanded():
        return ((await state()) or {}).get("expanded") == "true"

    if not await until(state, timeout=timeout):
        return False
    if not await expanded():
        await press_panel_button(page, "更多選項")
    return bool(await until(expanded, timeout=4, interval=0.1))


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
# text 是譯文；失敗的段落旁邊可能寫著一句原因（第 25 組），那不是譯文，不算進來
PARAGRAPHS = """() => Array.from(document.querySelectorAll("h1, p")).map((el) => {
  const wrapper = el.querySelector("cocogo-t");
  const reason = wrapper && wrapper.querySelector(".cocogo-reason");
  const source = ((el.firstChild && el.firstChild.textContent) || "").trim().slice(0, 10);
  return {
    id: el.id || el.tagName,
    has: !!wrapper,
    busy: !!(wrapper && wrapper.querySelector("[aria-busy]")),
    retry: !!(wrapper && wrapper.querySelector(".cocogo-retry")),
    text: wrapper ? wrapper.innerText.replace(reason ? reason.innerText : "", "").trim() : "",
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
        "額度用完時請讀者去儲值，不是叫人稍候再試",
        bool(panel) and "請到服務商網站儲值" in panel["text"] and "過一會兒再試" not in panel["text"],
        panel,
    )
    check(
        "錯誤浮層用品牌色，不是舊的 KISS 藍",
        bool(panel) and "8, 145, 178" in panel["colors"] and "32, 156, 238" not in panel["colors"],
        panel,
    )
    label = await page.get_attribute("#p1 cocogo-t .cocogo-retry", "aria-label")
    check(
        "重試圖示有名稱，錯誤浮層說明處理好之後按一個圖示會全部重試",
        label == "翻譯失敗，按一下重新翻譯"
        and bool(panel)
        and "處理好之後，按任何一個圖示就會全部重新翻譯。" in panel["text"],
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
    put = await put_rule(worker, KOBO_ORIGIN, {"apiSlug": SECOND_API_SLUG, "textStyle": "dash_box"})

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
        "text": pages.paged_shell(pages.text_chapter(marked_heading=True)),
        "deaf": pages.paged_shell(pages.text_chapter(marked_heading=True), relayout_on_resize=False),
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
        """目前這一頁的譯文都寫完、沒有排好還沒執行的重排、後面的頁都翻得到。

        重新排版之後，閱讀器照記下的位置回去；會離開眼前這一頁時，擴充功能先不請，等下一次翻頁
        （src/libs/readerPlace.js）。離量到的最後一頁還遠時，內容可以先超出去，不影響閱讀；
        最後兩頁就一定要對上，不然超出去的那幾頁翻不到。
        """
        reader = await reader_state()
        state = await chapter_state(reader["page"])
        if not state or state["busy"] or state["untranslatedHere"] or reader["pendingRelayout"]:
            return None
        near_end = reader["page"] >= reader["pages"] - 2
        return None if near_end and state["neededPages"] > reader["pages"] else (reader, state)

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


# 章節裡 Cocogo 借給譯文的位置標記、放在內文外面的替身（見 src/libs/readerPlace.js）
BORROWED_MARKS = """() => document.querySelectorAll('cocogo-t[id], html > :not(head):not(body)[id^="kobo."]').length"""


# 仿閱讀器裡，從眼前這一頁開始的段落：翻好了沒、原文還在不在
STARTING_HERE = """([width, spread]) => {
  const { chapter, page } = window.reader;
  const doc = document.querySelectorAll("iframe")[chapter].contentDocument;
  return Array.from(doc.querySelectorAll('[id^="p"]')).flatMap((el) => {
    const first = Array.from(el.getClientRects()).find((rect) => rect.width > 0);
    const at = first ? Math.floor((first.left + 1) / width) : -1;
    if (at < page || at >= page + spread) return [];
    const copy = el.cloneNode(true);
    copy.querySelectorAll("cocogo-t").forEach((node) => node.remove());
    return [{ id: el.id, translated: !!el.querySelector("cocogo-t"), original: !!copy.textContent.trim() }];
  });
}"""


async def scenario_reading_place(playwright, opts):
    print("29. 仿閱讀器記住讀到哪裡：重新排版之後，讀者還在原本那一段")
    env = await start(playwright, opts, "ok", True)
    page, worker = env["page"], env["worker"]
    chapters = [pages.text_chapter(count, marked_heading=True) for count in (18, 8)]
    # 最後一頁剛好是前一頁接過來的幾行譯文；中間有一段佔好幾頁
    ending = [pages.text_chapter(count, marked_heading=True) for count in (10, 8)]
    middle = [pages.long_paragraph_chapter(before=2, sentences=40, after=8), pages.text_chapter(8)]
    # 書的樣式把外層固定成一頁高：框只在第一頁，裡面的字照樣往後面的頁排
    wrapped = pages.long_paragraph_chapter(before=6, sentences=30, after=8)
    wrapped = [wrapped.replace("<body>", '<body><div style="height:100%">').replace("</body>", "</div></body>")]
    assert wrapped[0].count("<div") == 1, "章節的寫法變了，外層沒有加上去"
    # 最後一頁加回原文會多出一頁，下一章只有一頁：剛好會這樣的段數，單頁和雙頁不一樣
    back = {1: 16, 2: 18}
    shells = {
        f"{layout}{kind}": pages.place_shell(content, spread=spread)
        for layout, spread in (("single", 1), ("spread", 2))
        for kind, content in (
            ("", chapters),
            ("-ending", ending),
            ("-middle", middle),
            ("-wrapped", wrapped),
            ("-talk", [pages.talk_chapter()]),
            ("-style", [pages.talk_chapter(35)]),
            ("-back", [pages.text_chapter(back[spread], marked_heading=True), pages.text_chapter(2, marked_heading=True)]),
        )
    }
    # 看有沒有送出去的書，文字要是沒有翻過的（翻過的直接用快取，本來就不會送）
    for layout, spread in (("single", 1), ("spread", 2)):
        unread = pages.text_chapter(36, marked_heading=True).replace("Paragraph ", f"Part {layout} ")
        shells[f"{layout}-jump"] = pages.place_shell([unread], spread=spread)

    async def serve_shell(route):
        body = shells[route.request.url.rsplit("/", 1)[-1]]
        await route.fulfill(status=200, content_type="text/html; charset=utf-8", body=body)

    await env["context"].route(KOBO_ORIGIN + "/**", serve_shell)

    async def reader():
        return await page.evaluate("window.reader")

    async def open_book(name):
        await page.goto(f"{KOBO_ORIGIN}/read/{name}")
        await page.wait_for_function("window.reader && window.reader.ready")
        await asyncio.sleep(1.5)

    async def settled():
        """譯文都回來、請過的重排也排好了：位置和內容一秒多都沒有再變。"""
        last = None
        since = time.monotonic()
        deadline = since + 15
        while time.monotonic() < deadline:
            now = await page.evaluate(
                """() => {
                  const frames = Array.from(document.querySelectorAll("iframe"), (frame) => frame.contentDocument);
                  const busy = frames.some((doc) => doc.querySelector('cocogo-t [aria-busy="true"]'));
                  const { chapter, page, pages, relayouts, pendingRelayout } = window.reader;
                  const text = frames.map((doc) => doc.body.textContent.length);
                  return busy || pendingRelayout ? null : JSON.stringify([chapter, page, pages, relayouts.length, text]);
                }"""
            )
            if now is None or now != last:
                last = now
                since = time.monotonic()
            elif time.monotonic() - since > 1.3:
                return True
            await asyncio.sleep(0.1)
        return False

    async def stay_after(change):
        """做一件事（翻頁、按開關），停下來之後那一段還在不在眼前。回傳 (那一段, 還在不在)。"""
        await change()
        top = await page.evaluate("window.topOfPage()")
        await settled()
        return top, await page.evaluate("(top) => window.isOnPage(top)", top)

    async def marks_left():
        """還留著幾個借用的標記。閱讀器排好之後會再量一次才拿掉，等它幾秒。"""

        async def tidy():
            left = sum([await frame.evaluate(BORROWED_MARKS) for frame in page.frames[1:]])
            return left <= 1 or None

        await until(tidy, timeout=4)
        return sum([await frame.evaluate(BORROWED_MARKS) for frame in page.frames[1:]])

    async def open_last(spread):
        """跳到第一章的最後一頁。譯文載入之後頁數會變，跳到不變為止。"""
        for _ in range(6):
            now = await reader()
            if now["page"] + spread >= now["pages"][0]:
                break
            await page.evaluate("(at) => window.openAt(at)", now["pages"][0] - 1)
            await settled()

    for layout, label in (("single", "單頁"), ("spread", "雙頁並排")):
        spread = 1 if layout == "single" else 2
        # A. 中英對照往後讀到下一章：每翻一頁都等譯文出來、閱讀器排好，再看剛翻到的那一段還在不在眼前
        await open_book(layout)
        before = (await reader())["pages"]
        await send_action(worker, KOBO_ORIGIN, "toggle_translate")
        await settled()
        left = []
        read = set()
        on_translation = 0
        turned = 0
        while turned < 40:
            visible = await page.evaluate(
                """() => {
                  const { chapter } = window.reader;
                  const doc = document.querySelectorAll("iframe")[chapter].contentDocument;
                  return Array.from(doc.querySelectorAll('[id^="p"]'), ({ id }) => ({ chapter, id }))
                    .filter((paragraph) => window.isOnPage(paragraph)).map(({ id }) => id);
                }"""
            )
            if (await reader())["chapter"] > 0:
                break
            read.update(visible)
            top, stayed = await stay_after(lambda: page.evaluate("window.turn(1)"))
            turned += 1
            on_translation += top["translated"]
            if not stayed:
                left.append({"翻到": top, "停在": await page.evaluate("window.topOfPage()")})
        now = await reader()
        check(
            f"{label}，中英對照往後讀：重新排版之後，剛翻到的那一段都還在眼前",
            on_translation > 0 and now["relayouts"] and not left,
            {"翻頁": turned, "最上面是譯文的頁": on_translation, "重排": len(now["relayouts"]), "離開了": left},
        )
        check(
            f"{label}，讀到下一章之前，這一章每一段都露出來過（譯文多出來的頁沒有被跳過）",
            now["chapter"] == 1 and now["page"] == 0 and len(read) == 19 and now["pages"][0] > before[0],
            {"停在": [now["chapter"], now["page"]], "看過的段落": len(read), "頁數": [before[0], now["pages"][0]]},
        )
        marks = await marks_left()
        check(f"{label}，停著讀的時候，借給譯文的標記都拿掉了（閱讀器記著的那一個留到下次翻頁）", marks <= 1, marks)

        # B. 讀到一半按「隱藏原文」：閱讀器記下的那一句收起來了，以前會回到這一章的第一頁
        await open_book(layout)
        await send_action(worker, KOBO_ORIGIN, "toggle_translate")
        await settled()
        for _ in range(4 if layout == "single" else 2):
            await page.evaluate("window.turn(1)")
            await settled()
        steps = {}
        for name in ("隱藏原文", "顯示原文", "再隱藏原文"):
            count = len((await reader())["relayouts"])
            top, stayed = await stay_after(lambda: send_action(worker, KOBO_ORIGIN, "toggle_translate_only"))
            state = await reader()
            steps[name] = {"那一段": top["id"], "還在": stayed, "停在": [state["chapter"], state["page"]],
                           "重排": len(state["relayouts"]) - count}
        check(
            f"{label}，讀到一半按「隱藏原文」「顯示原文」：正在看的那一段都還在眼前",
            all(step["還在"] for step in steps.values()),
            steps,
        )
        top, stayed = await stay_after(lambda: page.evaluate("window.turn(1)"))
        check(f"{label}，接著往後翻一頁，也停在翻到的那一段", stayed, top)

        # C. 打開讀到一半的書：從前一頁接過來的那一段加上譯文，前一頁最後幾行的分法會跟著變
        moved = {}
        for at in range(spread, 4, spread):
            await open_book(layout)
            await page.evaluate("(at) => window.openAt(at)", at)
            top = await page.evaluate("window.topOfPage()")
            await send_action(worker, KOBO_ORIGIN, "toggle_translate")
            await settled()
            now = await reader()
            if [now["chapter"], now["page"]] != [0, at] or not await page.evaluate("(top) => window.isOnPage(top)", top):
                moved[at] = {"最上面": top, "停在": [now["chapter"], now["page"]], "重排": now["relayouts"]}
        check(f"{label}，打開讀到一半的書：譯文載入之後，還停在打開的那一頁", not moved, moved)

        # D. 在一章的最後一頁切換：最後幾行退到前一頁的話，這一頁會變成空白的
        await open_book(f"{layout}-ending")
        await send_action(worker, KOBO_ORIGIN, "toggle_translate")
        await settled()
        await open_last(spread)
        steps = {}
        for name in ("隱藏原文", "顯示原文", "再隱藏原文"):
            before = await page.evaluate("window.topOfPage()")
            await send_action(worker, KOBO_ORIGIN, "toggle_translate_only")
            await settled()
            now = await reader()
            steps[name] = {"之前": before, "之後": await page.evaluate("window.topOfPage()"),
                           "停在": [now["chapter"], now["page"]], "頁數": now["pages"][0]}
        check(
            f"{label}，在一章的最後一頁按「隱藏原文」「顯示原文」：不會變成空白頁，也不會跑到下一章",
            all(step["停在"][0] == 0 and step["之後"]["id"] for step in steps.values()),
            steps,
        )

        # E. 眼前整頁都是同一段譯文的中間：那一段的原文不在這一頁，收起來只會讓正在讀的字跑掉
        await open_book(f"{layout}-middle")
        await send_action(worker, KOBO_ORIGIN, "toggle_translate")
        await settled()
        whole = None
        for _ in range(16):
            await page.evaluate("window.turn(1)")
            await settled()
            top = await page.evaluate("window.topOfPage()")
            at = await reader()
            end = await page.evaluate("(id) => window.lastPageOf(id)", top["id"])
            if top["translated"] and at["page"] + spread <= end:
                whole = top
                break
        await send_action(worker, KOBO_ORIGIN, "toggle_translate_only")
        await settled()
        top = await page.evaluate("window.topOfPage()")
        check(
            f"{label}，整頁都是一段長譯文的中間時按「隱藏原文」：眼前的字沒有動",
            whole is not None and top["text"] == whole["text"],
            {"按之前": whole, "按之後": top},
        )

        # F. 從目錄跳到同一章的後面：中間的每一頁都會滑過眼前，但讀者沒有要看
        await open_book(f"{layout}-jump")
        await send_action(worker, KOBO_ORIGIN, "toggle_translate")
        await settled()
        target = (await reader())["pages"][0] - 2 * spread
        passed = await page.evaluate(
            """(target) => {
              const doc = document.querySelector("iframe").contentDocument;
              return Array.from(doc.querySelectorAll('p[id^="p"]'))
                .filter((el) => !el.querySelector("cocogo-t") && window.lastPageOf(el.id) < target)
                .map(({ id }) => id);
            }""",
            target,
        )
        mock("/__reset")
        await page.evaluate("(at) => window.slideTo(at)", target)
        top = await page.evaluate("window.topOfPage()")
        await settled()
        texts = [text for entry in mock("/__log") for text in (entry.get("texts") or [])]
        wasted = [name for name in passed if any(f"Part {layout} {name[1:]}." in text for text in texts)]
        now = await reader()
        check(
            f"{label}，從目錄跳到同一章的後面：停在要去的那一段，中間滑過去的段落沒有送出",
            passed and texts and not wasted and await page.evaluate("(top) => window.isOnPage(top)", top),
            {"滑過去的": passed, "送了的": wasted, "送出": len(texts), "要去的": top,
             "停在": [now["chapter"], now["page"]]},
        )

        # G. 讀了幾頁才按「隱藏原文」，再一頁一頁滑回去：滑到一半瀏覽器就回報了，那時段落的開頭還在前面的頁
        await open_book(f"{layout}-talk")
        await send_action(worker, KOBO_ORIGIN, "toggle_translate")
        await settled()

        async def slide(pages_by):
            await page.evaluate("(by) => window.slideTo(window.reader.page + by)", pages_by)
            await settled()

        for _ in range(4):
            await slide(spread)
        await send_action(worker, KOBO_ORIGIN, "toggle_translate_only")
        await settled()
        still = {}
        count = 0
        for _ in range(8):  # 前面的頁變短了，翻回第一頁不一定剛好四次
            if not (await reader())["page"]:
                break
            await slide(-spread)
            here = await page.evaluate(STARTING_HERE, [pages.PAGE_WIDTH, spread])
            count += len(here)
            left = [item["id"] for item in here if item["original"] or not item["translated"]]
            if left:
                still[(await reader())["page"]] = left
        check(
            f"{label}，讀了幾頁才按「隱藏原文」，再滑回去：從那一頁開始的段落都只剩譯文",
            count > 8 and not still and not (await reader())["page"],
            {"看過": count, "原文還在的": still},
        )

        # H. 外層固定成一頁高的書，停在長段落原文的中間：一樣要找得到眼前第一個字
        await open_book(f"{layout}-wrapped")
        await send_action(worker, KOBO_ORIGIN, "toggle_translate")
        await settled()
        for _ in range(12):
            await page.evaluate("window.turn(1)")
            await settled()
            top = await page.evaluate("window.topOfPage()")
            if top["id"] == "p7" and not top["translated"] and not top["text"].startswith("Paragraph"):
                break
        steps = {}
        for name in ("隱藏原文", "顯示原文"):
            top, stayed = await stay_after(lambda: send_action(worker, KOBO_ORIGIN, "toggle_translate_only"))
            steps[name] = {"那一段": top["id"], "還在": stayed, "停在": (await reader())["page"]}
        check(
            f"{label}，外層固定成一頁高的書按「隱藏原文」「顯示原文」：正在看的那一段還在眼前",
            all(step["那一段"] == "p7" and step["還在"] for step in steps.values()),
            steps,
        )

        # I. 整章翻好之後換成有外框的譯文樣式：每一段都變高一點，最後一段被推到新的一頁
        await open_book(f"{layout}-style")
        await put_rule(worker, KOBO_ORIGIN, {"textStyle": "style_none"})
        await send_action(worker, KOBO_ORIGIN, "toggle_translate")
        await settled()
        for _ in range(12):
            now = await reader()
            if now["page"] + spread >= now["pages"][0]:
                break
            await page.evaluate("window.turn(1)")
            await settled()
        before = await page.evaluate("window.lastPageOf('p35')")
        top, stayed = await stay_after(lambda: put_rule(worker, KOBO_ORIGIN, {"textStyle": "blockquote"}))
        after = await page.evaluate("window.lastPageOf('p35')")
        now = await reader()
        check(
            f"{label}，整章翻好之後換成有外框的譯文樣式：被推到新的一頁的最後一段翻得到，正在看的還在眼前",
            stayed and before < after < now["pages"][0],
            {"最後一段原本在第幾頁": before, "現在": after, "頁數": now["pages"][0], "正在看": top, "還在": stayed},
        )

        # J. 只看譯文時翻到下一章，再翻回來：直接就是上一章的最後一頁。在那裡按「顯示原文」，這一章會變長
        await open_book(f"{layout}-back")
        await send_action(worker, KOBO_ORIGIN, "toggle_translate")
        await settled()
        await send_action(worker, KOBO_ORIGIN, "toggle_translate_only")
        await settled()
        await open_last(spread)
        chapters_seen = []
        for by in (-1, -1, 1, 1, 1, -1):  # 先往回兩頁：停在這幾頁過，原文才收起來
            await page.evaluate("(by) => window.turn(by)", by)
            await settled()
            chapters_seen.append((await reader())["chapter"])
        back_at = await reader()
        top, stayed = await stay_after(lambda: send_action(worker, KOBO_ORIGIN, "toggle_translate_only"))
        now = await reader()
        check(
            f"{label}，從下一章翻回上一章的最後一頁再按「顯示原文」：還在那一段，沒有又跳到下一章",
            chapters_seen == [0, 0, 0, 0, 1, 0] and now["pages"][0] > back_at["pages"][0] and stayed,
            {"那一段": top, "停在": [now["chapter"], now["page"]], "頁數": [back_at["pages"][0], now["pages"][0]],
             "經過的章": chapters_seen, "重排": now["relayouts"][len(back_at["relayouts"]):]},
        )

    check("閱讀器頁面沒有 JS 錯誤", not env["errors"], env["errors"])
    await env["context"].close()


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
# 一般網頁上離畫面 margin 以內的段落
NEAR_SCREEN = """(margin) => Array.from(document.querySelectorAll("p")).filter((p) => {
  const rect = p.getBoundingClientRect();
  return rect.bottom > -margin && rect.top < window.innerHeight + margin;
}).map((p) => p.id)"""


# 章節裡從第 start 頁起，第一個「最上面那一段是從上一頁延續過來」的頁
CONTINUED_PAGE = """([pageWidth, start]) => {
  for (const p of document.querySelectorAll("p")) {
    const pages = Array.from(p.getClientRects()).map((rect) => Math.floor(rect.left / pageWidth));
    const last = pages[pages.length - 1];
    if (pages.length > 1 && last >= start) return last;
  }
  return -1;
}"""


# 章節裡某一段的每一塊各在第幾頁
PAGES_OF = """([pageWidth, id]) => Array.from(document.getElementById(id).getClientRects())
  .map((rect) => Math.floor(rect.left / pageWidth))"""


# 直向捲動的閱讀器：每一段的上緣離畫面上緣多遠、在不在畫面上、整段在畫面上面、譯文是不是完整的
SCROLLED_CHAPTER = """() => {
  const view = document.querySelector(".ReadingOrderView").getBoundingClientRect();
  const frame = document.querySelector("iframe");
  const offset = frame.getBoundingClientRect().top - view.top;
  return Array.from(frame.contentDocument.querySelectorAll("p")).map((p) => {
    const rect = p.getBoundingClientRect();
    const [top, bottom] = [rect.top + offset, rect.bottom + offset];
    const wrapper = p.querySelector("cocogo-t");
    const busy = !!(wrapper && wrapper.querySelector("[aria-busy]"));
    const text = wrapper && !busy ? wrapper.innerText.trim() : "";
    return {
      id: p.id,
      top: Math.round(top),
      on: bottom > 1 && top < view.height - 1,
      above: bottom <= 1,
      full: !!text && text.endsWith((p.firstElementChild || p).textContent.trim().slice(-12)),
    };
  });
}"""


# 滑到重試圖示上出現的錯誤浮層：文字、左右邊界，以及每顆按鈕的位置、有沒有超出浮層
# （章節是 XHTML，標籤名稱是小寫，比較前統一大小寫）
ERROR_POPOVER = """() => {
  const panel = Array.from(document.body.children).find((el) =>
    el.tagName.toUpperCase() === "SPAN" && el.classList.contains("notranslate") && el.style.display !== "none");
  if (!panel) return null;
  const box = panel.getBoundingClientRect();
  return {
    text: panel.innerText,
    left: box.left,
    right: box.right,
    buttons: Array.from(panel.querySelectorAll("button")).map((button) => {
      const rect = button.getBoundingClientRect();
      return {
        text: button.innerText.trim(),
        x: rect.left + rect.width / 2,
        y: rect.top + rect.height / 2,
        inside: rect.left >= box.left && rect.right <= box.right && rect.bottom <= box.bottom,
      };
    }),
  };
}"""

OPEN_API_SETTING = "打開 API 設定"
FIX_FIRST_HINT = "處理好之後，按任何一個圖示就會全部重新翻譯。"
AUTH_REASON = "API 金鑰不正確或已失效，請到設定頁的「API 設定」檢查。"
REFUSED_REASON = "服務商拒絕了這次請求。可能是金鑰、帳號或地區沒有權限，請到設定頁的「API 設定」檢查。"
MODEL_REASON = "找不到服務網址或模型，請到設定頁的「API 設定」檢查網址與模型名稱。"
BILLING_REASON = "帳號額度用完，或還沒付款。請到服務商網站儲值或調高用量上限，再回來重新翻譯。"

# 直接寫在失敗段落旁邊的原因（寫在哪一段、文字、裡面連結的位置、那一行看不看得到），
# 以及看得到重試圖示的段落（照文件順序）。area 是章節露出來的那一頁 [頁寬, 第幾頁]，一般網頁不用給
FAILED_REASONS = """(area) => {
  const [left, right] = area ? [area[0] * area[1], area[0] * (area[1] + 1)] : [0, innerWidth];
  const visible = (el) => {
    const rect = el.getBoundingClientRect();
    const middle = rect.top + rect.height / 2;
    return rect.width > 0 && rect.left >= left && rect.right <= right && middle > 0 && middle < innerHeight;
  };
  const host = (el) => {
    const block = el.closest("h1, h2, p");
    return block.id || block.localName;
  };
  const icons = Array.from(document.querySelectorAll(".cocogo-retry")).filter(visible);
  return {
    busy: document.querySelectorAll("cocogo-t [aria-busy]").length,
    icons: icons.map(host),
    // 第一個沒有被畫面上緣切到的圖示：原因寫在這一段才整句看得到
    whole: icons.filter((el) => el.getBoundingClientRect().top > -2).map(host)[0],
    reasons: Array.from(document.querySelectorAll(".cocogo-reason")).map((el) => {
      const link = el.querySelector("button");
      const rect = link && link.getBoundingClientRect();
      return {
        id: host(el),
        text: el.textContent,
        visible: visible(el.firstElementChild),
        link: link && { text: link.textContent, x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 },
      };
    }),
  };
}"""

# 暫時藏起那句原因，看每一段的位置與大小有沒有不同：沒有不同就沒有推動內文、也不會多一頁
REASON_MOVES_NOTHING = """() => {
  const reason = document.querySelector(".cocogo-reason");
  const layout = () => JSON.stringify(Array.from(document.querySelectorAll("h1, h2, p")).map((el) =>
    Array.from(el.getClientRects()).map((r) => [r.left, r.top, r.width, r.height].map((n) => Math.round(n * 10)))));
  if (!reason) return null;
  const shown = layout();
  const display = reason.style.display;
  reason.style.display = "none";
  const hidden = layout();
  reason.style.display = display;
  return shown === hidden;
}"""


# 按空白鍵捲了多少：記住畫面最下面那一段，捲完再看它往上移了多少。
# 不能直接看捲動位置：上面的段落長高時，頁面會自己捲回一點
MARK_LOWEST = """() => {
  const el = Array.from(document.querySelectorAll("p")).filter((p) => p.getBoundingClientRect().top < innerHeight).pop();
  window.__lowest = { el, top: el.getBoundingClientRect().top };
}"""
MOVED_AND_LINES = """() => {
  const { el, top } = window.__lowest;
  const reason = document.querySelector(".cocogo-reason");
  const lines = reason
    ? reason.firstElementChild.getBoundingClientRect().height / parseFloat(getComputedStyle(reason).fontSize) / 1.4
    : 0;
  return [Math.round(top - el.getBoundingClientRect().top), Math.round(lines)];
}"""


# 捲到某一段的重試圖示離畫面上緣只有 10px
ICON_TO_TOP = """(id) => window.scrollBy({
  top: document.querySelector(`#${id} .cocogo-retry`).getBoundingClientRect().top - 10,
  behavior: "instant",
})"""

# 那一句寫在哪一段，以及每一行的字看不看得到（點在字的上緣與下緣附近，最上層是不是它）
REASON_LINES = """() => {
  const reason = document.querySelector(".cocogo-reason");
  if (!reason) return null;
  const text = reason.firstElementChild, box = text.getBoundingClientRect();
  const size = parseFloat(getComputedStyle(reason).fontSize), line = size * 1.4;
  const seen = (y) => text.contains(document.elementFromPoint(box.left + 8, y));
  return {
    at: reason.closest("p, h1").id,
    top: Math.round(box.top),
    lines: Array.from({ length: Math.round(box.height / line) }, (_, i) =>
      seen(box.top + i * line + 0.2 * size + 1) && seen(box.top + i * line + 1.2 * size - 1)),
  };
}"""


async def error_popover(page, frame, selector):
    """真的滑鼠移到這個重試圖示上，回傳浮層的內容。"""
    await page.mouse.move(2, 2)
    await frame.locator(selector).hover()
    return await until(lambda: frame.evaluate(ERROR_POPOVER), timeout=4)


def button_names(panel):
    return [button["text"] for button in (panel or {}).get("buttons", [])]


def api_setting_button(panel):
    return next((b for b in (panel or {}).get("buttons", []) if b["text"] == OPEN_API_SETTING), None)


async def press_open_api_setting(page, frame, button):
    """真的滑鼠按下打開設定頁的按鈕（浮層裡的，或那句原因裡的連結）；章節 iframe 裡的座標要加上 iframe 的位置。
    回傳新開的設定頁網址，以及這段時間多送了幾個翻譯請求。"""
    if not button:
        return None, None
    origin = {"x": 0, "y": 0}
    if frame != page.main_frame:
        origin = await (await frame.frame_element()).bounding_box()
    known = list(page.context.pages)
    before = len(mock("/__log"))
    await page.mouse.move(origin["x"] + button["x"], origin["y"] + button["y"], steps=6)
    await page.mouse.down()
    await page.mouse.up()

    async def opened():
        return next((p.url for p in page.context.pages if p not in known and "options.html#" in p.url), None)

    url = await until(opened, timeout=6)
    await asyncio.sleep(1.0)  # 留時間給可能多送的請求（不該有）
    await page.bring_to_front()
    return url, len(mock("/__log")) - before


async def scenario_page_errors_and_skim(playwright, opts):
    """第 25 組：快速捲過去、連翻過去的段落不送翻；翻譯失敗時的說明與「打開 API 設定」。"""
    print("25. 快速捲過去、連翻過去的段落不送翻，停下來的地方才翻；翻譯失敗時說清楚要做什麼")
    env = await start(playwright, opts, "ok", False)
    page, worker, context = env["page"], env["worker"], env["context"]

    def sent_ids(prefix):
        return [pid for pid in paragraph_ids(mock("/__log"), prefix) if pid != "H1"]

    def repeated(ids):
        return sorted({pid for pid in ids if ids.count(pid) > 1})

    async def start_over():
        """先離開前一頁再清掉紀錄：它還沒送完的請求才不會算到下一頁（電腦忙的時候會晚到）。"""
        await page.goto("about:blank")
        await asyncio.sleep(0.5)
        mock("/__reset")

    # 電腦忙的時候捲動會卡一下（超過 transInterval 的 100 毫秒），等於讀者在那裡停過，
    # 那附近的段落送出去是對的。所以看的是「大多沒有送」，不是「一段都沒送」；改之前是全部都送
    def mostly_skipped(passed, sent):
        skipped = [pid for pid in passed if pid not in sent]
        return len(passed) >= 40 and len(skipped) > len(passed) / 2, {
            "經過的": len(passed),
            "沒送的": len(skipped),
        }

    # --- 一般網頁：三百段的長文章，用真的滑鼠滾輪一路捲到底 ---
    prefix = URLS["web"] + "/x25"

    async def serve_long(route):
        again = re.search(r"/long(\d+)", route.request.url)
        body = pages.long_read(300, f" Reading {again.group(1)}." if again else "")
        await route.fulfill(status=200, content_type="text/html; charset=utf-8", body=body)

    await context.route(prefix + "/**", serve_long)

    async def screen_done():
        """畫面上的段落都有完整的譯文時，回傳它們的 id。"""
        on = [i for i in await page.evaluate(SCREEN_STATE) if i["where"] == "on"]
        return [i["id"] for i in on] if on and all(i["full"] and not i["busy"] for i in on) else None

    # 電腦很忙時每捲一下都隔 0.1 秒以上，等於讀者在每個地方都停過，送出去是對的，量不出東西：
    # 換一篇再捲一次，最多三次
    for attempt in range(1, 4):
        await start_over()
        mock("/__mode?m=ok")
        await page.goto(f"{prefix}/long{attempt}")
        await asyncio.sleep(1.0)
        await send_action(worker, prefix, "toggle_translate")
        await until(screen_done, timeout=10)
        await asyncio.sleep(0.8)  # 畫面下方那一段（rootMargin 範圍內）也送完
        before = set(sent_ids("a"))
        top = await page.evaluate(
            """() => {
              window.__steps = [];
              let last = 0;
              addEventListener("scroll", () => {
                const now = performance.now();
                if (last) window.__steps.push(Math.round(now - last));
                last = now;
              });
              const title = document.querySelector("h1").getBoundingClientRect().top;
              return { scrolled: Math.round(scrollY), title: Math.round(title) };
            }"""
        )
        await page.mouse.move(500, 350)
        for _ in range(200):
            await page.mouse.wheel(0, 700)
            await asyncio.sleep(0.02)
            if await page.evaluate("scrollY + innerHeight >= document.documentElement.scrollHeight - 2"):
                break
        steps = await page.evaluate("window.__steps")
        stops = sum(step >= 100 for step in steps)
        if stops <= 5:
            break
        print(f"  （資訊）第 {attempt} 次捲得太慢：{len(steps)} 下裡有 {stops} 下隔了 0.1 秒以上")
    check(
        "從網頁最上面開始翻譯：頁面沒有自己往下捲，標題還在畫面上",
        top["scrolled"] == 0 and top["title"] >= 0,
        top,
    )
    landed = await until(screen_done, timeout=10)
    await asyncio.sleep(1.0)  # 留時間給可能多送的請求（不該有）
    sent = sent_ids("a")
    # 譯文放進去之後段落大約變成兩倍高，觀察範圍（上下各 2000px）用兩倍算才不會少算
    near = set(await page.evaluate(NEAR_SCREEN, 4000))
    passed = [f"a{n}" for n in range(1, 301) if f"a{n}" not in before | near]
    ok, detail = mostly_skipped(passed, sent)
    detail["隔了 0.1 秒以上的"] = f"{stops} / {len(steps)}"
    check("用滑鼠滾輪快速捲到底：中間捲過去的段落沒有送出翻譯", ok, detail)
    check(
        "停下來的地方照常翻好",
        bool(landed) and "a300" in landed,
        {"畫面上": landed or await page.evaluate(SCREEN_STATE)},
    )
    print(f"  （資訊）三百段裡送了 {len(sent)} 段；經過 {detail['經過的']} 段，其中 {detail['沒送的']} 段沒送")

    # 捲回中間：剛才跳過的段落這時才翻
    halfway = passed[len(passed) // 2:]
    middle = next((pid for pid in halfway if pid not in sent), halfway[0])
    await page.evaluate("(id) => document.getElementById(id).scrollIntoView({ block: 'center' })", middle)
    await asyncio.sleep(0.5)
    back = await until(screen_done, timeout=10)
    await asyncio.sleep(1.0)
    sent = sent_ids("a")
    check(
        "捲回剛才跳過的地方：這時才翻，每一段只送一次",
        bool(back) and middle in back and middle in sent and not repeated(sent),
        {"畫面上": back, "送了兩次以上": repeated(sent)},
    )

    # --- 同樣的文章，先捲到中間才開始翻譯：前面的段落變高了，正在讀的那一段要留在原位 ---
    await page.goto(prefix + "/middle")
    await asyncio.sleep(1.0)
    await page.evaluate("document.getElementById('a60').scrollIntoView({ block: 'center' })")
    await asyncio.sleep(0.4)
    place = "(id) => Math.round(document.getElementById(id).getBoundingClientRect().top)"
    reading = await page.evaluate(place, "a60")
    await send_action(worker, prefix, "toggle_translate")
    done = await until(screen_done, timeout=10)
    await asyncio.sleep(0.8)
    now = await page.evaluate(place, "a60")
    check(
        "捲到中間才開始翻譯：正在讀的那一段留在原位（差不到一行）",
        bool(done) and "a60" in done and abs(now - reading) <= 20,
        {"翻譯前": reading, "翻譯後": now, "翻好的": done},
    )

    # --- 半個螢幕寬的視窗：面板打開時剛好蓋住畫面正中央，按上面的開關時，正在讀的那一段一樣留在原位 ---
    size = page.viewport_size
    await page.set_viewport_size({"width": 756, "height": 800})
    await page.goto(prefix + "/narrow")
    await asyncio.sleep(1.0)
    await page.evaluate("document.getElementById('a60').scrollIntoView({ block: 'center' })")
    await asyncio.sleep(0.4)
    left, top, right, bottom = (await page.evaluate(PANEL_LAYOUT))["ball"]
    await page.mouse.move((max(left, 0) + right) / 2, (top + bottom) / 2)  # 懸浮球平常只露出一半
    await asyncio.sleep(0.3)
    await page.mouse.down()
    await page.mouse.up()
    in_center = "document.elementFromPoint(innerWidth / 2, innerHeight / 2).id"

    async def center_covered():
        return await page.evaluate(in_center) == "cocogo-popup"

    covered = bool(await until(center_covered, timeout=5, interval=0.1))
    spots = [await page.evaluate(place, "a60")]
    for name in ("transOpen", "transOnly", "transOnly"):
        await press_switch(page, name)
        await until(screen_done, timeout=10)
        await asyncio.sleep(0.8)
        spots.append(await page.evaluate(place, "a60"))
    check(
        "半個螢幕寬、面板蓋住畫面正中央：按「翻譯」，再按兩次「隱藏原文」，正在讀的那一段都留在原位（差不到一行）",
        covered and max(spots) - min(spots) <= 20,
        {"面板蓋住正中央": covered, "依序的位置": spots},
    )
    await page.set_viewport_size(size)

    # --- 仿閱讀器：按住方向鍵那樣連翻三十頁（每頁停 40 毫秒）---
    shell = pages.paged_shell(pages.text_chapter(150))

    async def serve_shell(route):
        await route.fulfill(status=200, content_type="text/html; charset=utf-8", body=shell)

    await context.route(KOBO_ORIGIN + "/**", serve_shell)
    await start_over()
    mock("/__mode?m=ok")
    await page.goto(KOBO_ORIGIN + "/read/x25")
    await page.wait_for_function("window.reader && window.reader.ready")
    await asyncio.sleep(1.5)
    await send_action(worker, KOBO_ORIGIN, "toggle_translate")

    def chapter():
        return next(frame for frame in page.frames if frame != page.main_frame)

    async def page_done(page_index):
        """章節的這一頁（含跨頁的段落）都有完整的譯文時，回傳它們的 id。"""
        try:
            state = await chapter().evaluate(CHAPTER_PARAGRAPHS, [pages.PAGE_WIDTH, page_index])
        except Exception:  # noqa: BLE001  章節換頁中
            return None
        here = [s for s in state if s["here"]]
        settled = here and all(s["full"] and not s["pending"] for s in here)
        return [s["id"] for s in here] if settled else None

    await until(lambda: page_done(0), timeout=10)
    await asyncio.sleep(1.5)  # 先翻的下一頁也送完、閱讀器重排完
    before = set(sent_ids("p"))
    # 停在最上面那一段是從上一頁延續過來的頁：觀察者只認段落開頭的那一頁，這種段落最容易漏掉
    stop = await chapter().evaluate(CONTINUED_PAGE, [pages.PAGE_WIDTH, 30])
    await page.evaluate(
        """async (last) => {
          for (let n = 1; n <= last; n += 1) {
            window.gotoPage(n);
            await new Promise((resolve) => setTimeout(resolve, 40));
          }
        }""",
        stop,
    )
    landed = await until(lambda: page_done(stop), timeout=10)
    following = await until(lambda: page_done(stop + 1), timeout=10)
    await asyncio.sleep(1.0)
    sent = sent_ids("p")
    first = min((int(pid[1:]) for pid in landed or []), default=0)
    passed = [f"p{n}" for n in range(1, first) if f"p{n}" not in before]
    ok, detail = mostly_skipped(passed, sent)
    check("仿閱讀器連翻三十幾頁：翻過去的段落沒有送出翻譯", stop >= 30 and ok, {"停在": stop, **detail})
    check(
        "停下來的這一頁（連同從上一頁延續過來的段落）與下一頁都翻好了",
        bool(landed) and bool(following),
        {"這一頁": landed, "下一頁": following},
    )
    print(f"  （資訊）停在第 {stop + 1} 頁，送了 {len(sent)} 段；經過 {detail['經過的']} 段，其中 {detail['沒送的']} 段沒送")

    target = await chapter().evaluate(CONTINUED_PAGE, [pages.PAGE_WIDTH, 14])
    await page.evaluate("(n) => window.gotoPage(n)", target)
    back = await until(lambda: page_done(target), timeout=10)
    await asyncio.sleep(1.0)
    sent = sent_ids("p")
    check(
        "直接翻回剛才跳過的那一頁：這時才翻，連同從上一頁延續過來的段落，每一段只送一次",
        bool(back) and set(back) <= set(sent) and not repeated(sent),
        {"第幾頁": target + 1, "這一頁": back, "送了兩次以上": repeated(sent)},
    )

    # --- 接著讀上次讀到一半的地方：先跳到那一頁才開翻譯，最上面那一段的開頭在上一頁 ---
    await start_over()
    await page.goto(KOBO_ORIGIN + "/read/x25-resume")
    await page.wait_for_function("window.reader && window.reader.ready")
    await asyncio.sleep(1.5)
    resume = await chapter().evaluate(CONTINUED_PAGE, [pages.PAGE_WIDTH, 10])
    await page.evaluate("(n) => window.gotoPage(n)", resume)
    await asyncio.sleep(0.5)
    state = await chapter().evaluate(CHAPTER_PARAGRAPHS, [pages.PAGE_WIDTH, resume])
    top = next((s["id"] for s in state if s["here"]), None)
    await send_action(worker, KOBO_ORIGIN, "toggle_translate")
    opened_here = await until(lambda: page_done(resume), timeout=10) or []
    check(
        "直接打開讀到一半的地方：最上面從上一頁延續過來的那一段也有譯文",
        bool(top) and opened_here[:1] == [top],
        {"第幾頁": resume + 1, "最上面": top, "翻好的": opened_here},
    )
    await asyncio.sleep(1.0)  # 先翻的下一頁也送完
    mock("/__reset")
    await send_action(worker, KOBO_ORIGIN, "trans_refresh")

    async def all_resent():
        return set(opened_here) <= set(sent_ids("p"))

    await until(all_resent, timeout=6)
    await until(lambda: page_done(resume), timeout=10)
    again = sent_ids("p")
    check(
        "按「重新翻譯畫面上的段落」：這一頁的每一段都重翻，連同最上面那一段，每段只送一次",
        bool(opened_here) and set(opened_here) <= set(again) and not repeated(again),
        {"這一頁": opened_here, "重送的": again},
    )

    async def originals_hidden(page_index, kept=None):
        """章節這一頁的段落（kept 那一段除外）都只剩譯文時，回傳它們的 id。"""
        try:
            items = await chapter().evaluate(CHAPTER_PARAGRAPHS, [pages.PAGE_WIDTH, page_index])
        except Exception:  # noqa: BLE001  章節換頁中
            return None
        here = [item for item in items if item["here"] and item["id"] != kept]
        return [item["id"] for item in here] if here and all(i["done"] and not i["original"] for i in here) else None

    # 最上面那一段的前半在上一頁：現在就收起原文的話，正在看的那幾行會跑到上一頁去
    await send_action(worker, KOBO_ORIGIN, "toggle_translate_only")
    hidden = await until(lambda: originals_hidden(resume, top), timeout=10) or []
    state = await chapter().evaluate(CHAPTER_PARAGRAPHS, [pages.PAGE_WIDTH, resume])
    kept = next((s for s in state if s["id"] == top), {})
    check(
        "按「隱藏原文」：從這一頁開始的每一段都只剩譯文，上一頁延續過來的那一段先不動",
        bool(hidden) and bool(kept.get("here")) and bool(kept.get("original")),
        {"最上面": top, "只剩譯文的": hidden, "最上面那一段": kept},
    )
    async def kept_state():
        items = await chapter().evaluate(CHAPTER_PARAGRAPHS, [pages.PAGE_WIDTH, resume - 1])
        return next((item for item in items if item["id"] == top), {})

    async def kept_hidden():
        state = await kept_state()
        return state.get("done") and not state.get("original")

    # 只看那一段自己：前面幾段換成譯文後變長，它可能已經被推到下一頁
    await page.evaluate("(n) => window.gotoPage(n)", resume - 1)
    check(
        "翻回那一段開頭的那一頁：它也只剩譯文了",
        bool(await until(kept_hidden, timeout=10)),
        await kept_state(),
    )

    # --- 有一段特別長、佔滿好幾頁：中間那幾頁沒有段落是從那裡開始的，觀察者一段都不會回報 ---
    shell = pages.paged_shell(pages.long_paragraph_chapter())
    long = "p31"

    async def open_long(name, spread=1):
        """重新打開這一章；書頁上面蓋一層透明的翻頁區（真的閱讀器也有這種東西），底下那一頁還是讀者正在讀的。"""
        await start_over()
        await page.goto(f"{KOBO_ORIGIN}/read/x25-{name}")
        await page.wait_for_function("window.reader && window.reader.ready")
        await page.evaluate(
            """(width) => {
              document.querySelector(".ReadingOrderView").style.width = width + "px";
              const zone = document.createElement("div");
              zone.style.cssText = "position:fixed;inset:0;z-index:9";
              document.body.append(zone);
            }""",
            pages.PAGE_WIDTH * spread,
        )
        await asyncio.sleep(1.5)

    async def pages_of_long():
        return await chapter().evaluate(PAGES_OF, [pages.PAGE_WIDTH, long])

    async def long_sent():
        return long in sent_ids("p")

    await open_long("long")
    middle = (await pages_of_long())[1]
    await page.evaluate("(n) => window.gotoPage(n)", middle)
    await asyncio.sleep(0.5)
    nothing = await ask_tab(worker, KOBO_ORIGIN, "trans_refresh")  # 翻譯還沒開，沒有東西可以重送
    await send_action(worker, KOBO_ORIGIN, "toggle_translate")
    filled = await until(lambda: page_done(middle), timeout=10)
    await asyncio.sleep(1.0)  # 留時間給可能多送的請求（不該有）
    check(
        "打開書就停在「整頁都是同一段的中間」：眼前這一段有譯文，前後頁的都沒有送",
        filled == [long] and sent_ids("p") == [long],
        {"第幾頁": middle + 1, "翻好的": filled, "送出的": sent_ids("p")},
    )
    mock("/__reset")
    reply = await ask_tab(worker, KOBO_ORIGIN, "trans_refresh")
    await until(long_sent, timeout=6)
    filled = await until(lambda: page_done(middle), timeout=10)
    await asyncio.sleep(1.0)
    check(
        "在這一頁按「重新翻譯畫面上的段落」：只重送眼前這一段，一次",
        filled == [long] and sent_ids("p") == [long],
        {"這一頁": filled, "重送的": sent_ids("p")},
    )
    check(
        "按鈕問得到重送了幾段：翻譯關著時沒有 frame 回報，這一頁回報 1 段",
        nothing is None and reply == {"retranslated": 1},
        {"翻譯關著時": nothing and sorted(nothing), "這一頁": reply if not reply or "rule" not in reply else sorted(reply)},
    )
    await send_action(worker, KOBO_ORIGIN, "toggle_translate_only")
    hidden = await until(lambda: originals_hidden(middle), timeout=10)
    check("在這一頁按「隱藏原文」：眼前這一段只剩譯文", hidden == [long], hidden)
    await send_action(worker, KOBO_ORIGIN, "toggle_translate_only")

    await open_long("long-flip")
    await send_action(worker, KOBO_ORIGIN, "toggle_translate")
    await until(lambda: page_done(0), timeout=10)
    await asyncio.sleep(1.5)
    before = set(sent_ids("p"))
    middle = (await pages_of_long())[1]
    await page.evaluate(
        """async (last) => {
          for (let n = 1; n <= last; n += 1) {
            window.gotoPage(n);
            await new Promise((resolve) => setTimeout(resolve, 40));
          }
        }""",
        middle,
    )
    filled = await until(lambda: page_done(middle), timeout=10)
    await asyncio.sleep(1.0)
    after_long = [pid for pid in sent_ids("p") if int(pid[1:]) > int(long[1:])]
    check(
        "連翻後停在「整頁都是同一段的中間」：眼前這一段翻好了，它後面的沒有送",
        long not in before and filled == [long] and not after_long,
        {"第幾頁": middle + 1, "翻好的": filled, "它後面送出的": after_long},
    )

    # 看著下一章時（這一章整個在畫面外）翻回來：沒有哪一段進來、也沒有哪一段離開，段落的觀察者什麼都不會說。
    # 這一段前面翻過、有快取，不會再送請求，所以看有譯文的是哪幾段
    async def translated():
        return await chapter().evaluate(
            "() => Array.from(document.querySelectorAll('cocogo-t'), (el) => el.closest('p')?.id)"
        )

    await open_long("long-back")
    middle = (await pages_of_long())[1]
    await page.evaluate("window.gotoPage(window.reader.pages)")
    await asyncio.sleep(0.5)
    await send_action(worker, KOBO_ORIGIN, "toggle_translate")
    await asyncio.sleep(1.5)
    away = await translated()
    await page.evaluate("(n) => window.gotoPage(n)", middle)
    filled = await until(lambda: page_done(middle), timeout=10)
    await asyncio.sleep(1.0)
    back = await translated()
    check(
        "從下一章翻回來，停在「整頁都是同一段的中間」：眼前這一段有譯文，其他的都沒有翻",
        not away and filled == [long] and back == [long],
        {"第幾頁": middle + 1, "還沒翻回來就翻的": away, "這一頁": filled, "有譯文的": back},
    )

    # 同一章裡隔著一整頁的插圖：插圖那一頁本來就沒有段落，章節又一直都在畫面上，更沒有東西會通知
    shell = pages.paged_shell(pages.long_paragraph_chapter(picture=True))
    await open_long("picture")
    ending = (await pages_of_long())[-1]
    await page.evaluate("(n) => window.gotoPage(n)", ending + 1)
    await asyncio.sleep(0.5)
    state = await chapter().evaluate(CHAPTER_PARAGRAPHS, [pages.PAGE_WIDTH, ending + 1])
    on_picture = [s["id"] for s in state if s["here"]]
    await send_action(worker, KOBO_ORIGIN, "toggle_translate")
    await asyncio.sleep(1.5)
    away = await translated()
    await page.evaluate("(n) => window.gotoPage(n)", ending)
    filled = await until(lambda: page_done(ending), timeout=10)
    check(
        "從整頁都是插圖的那一頁翻回來：前一頁只有長段落的結尾，也有譯文",
        not on_picture and long not in away and filled == [long],
        {"插圖那一頁的段落": on_picture, "還沒翻回來就翻的": away, "這一頁": filled},
    )

    # 雙頁並排：左頁整頁是延續過來的段落，右頁從下一段開始
    shell = pages.paged_shell(pages.long_paragraph_chapter())
    await page.set_viewport_size({"width": 1280, "height": 700})
    await open_long("long-spread", spread=2)
    left = (await pages_of_long())[-1]
    await page.evaluate("(n) => window.gotoPage(n)", left)
    await asyncio.sleep(0.5)
    on_right = await chapter().evaluate(CHAPTER_PARAGRAPHS, [pages.PAGE_WIDTH, left + 1])
    await send_action(worker, KOBO_ORIGIN, "toggle_translate")

    async def spread_done():
        both = [await page_done(left), await page_done(left + 1)]
        return both if all(both) else None

    both = await until(spread_done, timeout=10)
    check(
        "雙頁並排，左頁整頁是延續過來的段落、右頁才開始下一段：兩頁都有譯文",
        next((s["id"] for s in on_right if s["here"]), None) == "p32" and bool(both) and both[0] == [long],
        {"左頁是第幾頁": left + 1, "翻好的": both},
    )
    await page.set_viewport_size({"width": 1000, "height": 700})

    # --- 每段只有一句話：觀察的是行內的 span，往後翻頁時前後都看得到，觀察者不會再回報 ---
    shell = pages.paged_shell(pages.short_chapter())
    await start_over()
    await page.goto(KOBO_ORIGIN + "/read/x25-short")
    await page.wait_for_function("window.reader && window.reader.ready")
    await asyncio.sleep(1.5)
    await send_action(worker, KOBO_ORIGIN, "toggle_translate")
    await until(lambda: page_done(0), timeout=10)
    await asyncio.sleep(1.5)

    async def next_continued(at):
        """一頁一頁往後翻，直到第一段是從上一頁延續過來的那一頁：第幾頁、這一頁的段落、結束在上一頁的那一段。"""
        for at in range(at + 1, at + 9):
            await page.evaluate("(n) => window.gotoPage(n)", at)
            await until(lambda: page_done(at), timeout=10)
            await asyncio.sleep(1.5)  # 閱讀器重排完
            here = await page_done(at) or []
            if here and (await chapter().evaluate(PAGES_OF, [pages.PAGE_WIDTH, here[0]]))[0] < at:
                return at, here, f"p{int(here[0][1:]) - 1}"
        return at, [], None

    at, here, ended = await next_continued(0)
    await send_action(worker, KOBO_ORIGIN, "toggle_translate_only")
    await asyncio.sleep(2.0)
    state = await chapter().evaluate(CHAPTER_PARAGRAPHS, [pages.PAGE_WIDTH, at])
    originals = {s["id"]: s["original"] for s in state}
    check(
        "每段只有一句話時按「隱藏原文」：從這一頁開始的收起來，延續過來的、已經結束在上一頁的都不動",
        len(here) > 1 and not any(originals[pid] for pid in here[1:]) and originals[here[0]] and originals[ended],
        {"第幾頁": at + 1, "這一頁": here, "上一段": ended, "原文還在的": [pid for pid, shown in originals.items() if shown][:12]},
    )
    await send_action(worker, KOBO_ORIGIN, "toggle_translate_only")
    await asyncio.sleep(2.0)

    at, here, ended = await next_continued(await page.evaluate("window.reader.page"))
    before = set(sent_ids("p"))
    mock("/__reset")
    await send_action(worker, KOBO_ORIGIN, "trans_refresh")
    await asyncio.sleep(1.0)
    await until(lambda: page_done(at), timeout=10)
    await asyncio.sleep(1.0)
    again = sent_ids("p")
    # 譯文變短時後面的段落會先翻好（沒有送過的），那不算重送
    not_here = [pid for pid in again if pid in before and pid not in here]
    check(
        "換到下一頁這樣的地方按「重新翻譯」：這一頁的都重送，已經結束在上一頁的沒有",
        bool(here) and set(here) <= set(again) and not not_here,
        {"第幾頁": at + 1, "這一頁": here, "重送的": again, "不在這一頁的": not_here},
    )

    # --- 直向捲動的閱讀器：整章是一欄，上面捲過去的段落左右位置和眼前的一樣 ---
    shell = pages.scroll_shell(pages.text_chapter(40))
    await start_over()
    await page.goto(KOBO_ORIGIN + "/read/x25-scroll")
    await page.wait_for_function("window.reader && window.reader.ready")
    await asyncio.sleep(1.5)
    await page.evaluate("window.scrollChapter('p20')")
    await asyncio.sleep(0.5)

    async def on_screen():
        return [s for s in await page.evaluate(SCROLLED_CHAPTER) if s["on"]]

    async def screen_full():
        state = await on_screen()
        return state if state and all(s["full"] for s in state) else None

    reading = (await on_screen())[0]
    await send_action(worker, KOBO_ORIGIN, "toggle_translate")
    done = await until(screen_full, timeout=10) or []
    await asyncio.sleep(1.0)
    above = [s["id"] for s in await page.evaluate(SCROLLED_CHAPTER) if s["above"]]
    sent = sent_ids("p")
    check(
        "直向捲動、捲到中間才開始翻譯：上面看不到的段落沒有送，正在讀的那一段留在原位",
        bool(done) and done[0]["id"] == reading["id"] and abs(done[0]["top"] - reading["top"]) <= 2
        and not set(above) & set(sent),
        {"翻譯前最上面": reading, "翻譯後畫面上": [(s["id"], s["top"]) for s in done], "上面卻送了的": sorted(set(above) & set(sent))},
    )
    mock("/__reset")
    await send_action(worker, KOBO_ORIGIN, "trans_refresh")
    await asyncio.sleep(1.0)
    here = [s["id"] for s in await until(screen_full, timeout=10) or []]
    await asyncio.sleep(1.0)
    again = sent_ids("p")
    check(
        "直向捲動時按「重新翻譯」：只重送畫面上的段落，一次",
        bool(here) and set(here) <= set(again) and not repeated(again) and not set(again) & set(above),
        {"畫面上": here, "重送的": again},
    )
    check("頁面沒有 JS 錯誤", not env["errors"], env["errors"])
    await context.close()

    # --- 翻譯失敗：哪些錯誤有「打開 API 設定」、按了會怎樣 ---
    article = URLS["web"] + "/article.html"
    env = await start(playwright, opts, "http401", False, url=article)
    page, worker, context = env["page"], env["worker"], env["context"]
    icon = "#p2 cocogo-t .cocogo-retry"

    async def article_popover(mode):
        """這種錯誤的浮層：重新打開文章、開翻譯，等七段都失敗了再把滑鼠移到圖示上。"""
        await start_over()
        mock("/__mode?m=" + mode)
        if mode == "http429":
            mock_ai.STATE["count429"] = -99  # 平常只有第一個請求回 429；這裡要一直限流
        await page.goto(article)
        await asyncio.sleep(1.0)
        await send_action(worker, URLS["web"], "toggle_translate")

        async def all_failed():
            items = await page.evaluate(PARAGRAPHS)
            return bool(items) and all(i["retry"] and not i["busy"] for i in items)

        await until(all_failed, timeout=20)
        return await error_popover(page, page.main_frame, icon)

    panel = await article_popover("http401")
    check(
        "金鑰不對：浮層請讀者處理好再重試，並且有「打開 API 設定」，按鈕沒有超出浮層",
        bool(panel)
        and "API 金鑰不正確或已失效" in panel["text"]
        and FIX_FIRST_HINT in panel["text"]
        and button_names(panel) == [OPEN_API_SETTING, "複製"]
        and all(button["inside"] for button in panel["buttons"]),
        panel,
    )
    url, extra = await press_open_api_setting(page, page.main_frame, api_setting_button(panel))
    items = await page.evaluate(PARAGRAPHS)
    check(
        "真的滑鼠按下去：打開設定頁並選好出錯的服務，沒有送出重試，圖示都還在",
        bool(url) and url.endswith("options.html#/apis?api=OpenAI") and extra == 0 and all(i["retry"] for i in items),
        {"網址": url, "多送的請求": extra},
    )
    panel = await article_popover("model404")
    check(
        "找不到模型：也有「打開 API 設定」",
        bool(panel) and FIX_FIRST_HINT in panel["text"] and OPEN_API_SETTING in button_names(panel),
        panel,
    )
    # 403 不一定是金鑰不對：說錯的話，讀者會去換一把一樣不能用的金鑰
    refused = {}
    for mode, reason, detail in (
        ("region403", REFUSED_REASON, "Country, region, or territory not supported"),
        ("model403", MODEL_REASON, "does not have access to model"),
    ):
        panel = await article_popover(mode) or {"text": ""}
        beside = [r["text"] for r in (await page.evaluate(FAILED_REASONS))["reasons"]]
        ok = reason in panel["text"] and detail in panel["text"] and beside == [reason]
        refused[mode] = {
            "對": ok and OPEN_API_SETTING in button_names(panel),
            "浮層": panel["text"],
            "段落旁邊": beside,
        }
    check(
        "被服務商拒絕（地區不能用、專案不能用這個模型）：不說金鑰不對，浮層和段落旁邊那一句一致，附上服務商的原因",
        all(item["對"] for item in refused.values()),
        refused,
    )
    panel = await article_popover("quota429")
    check(
        "額度用完：請讀者去儲值，沒有「打開 API 設定」，最後一行不叫人一直按",
        bool(panel)
        and "請到服務商網站儲值" in panel["text"]
        and FIX_FIRST_HINT in panel["text"]
        and button_names(panel) == ["複製"],
        panel,
    )
    # 當成一般限流的話，要等半分鐘、重送好幾次，才看得到一句「稍候再試」
    unpaid = {}
    for mode, detail in (
        ("inactive429", "Your account is not active"),
        ("limit400", "Billing hard limit has been reached"),
    ):
        panel = await article_popover(mode) or {"text": "", "buttons": []}
        beside = [r["text"] for r in (await page.evaluate(FAILED_REASONS))["reasons"]]
        times = max(sent_counts(mock("/__log")).values(), default=0)
        ok = BILLING_REASON in panel["text"] and detail in panel["text"] and beside == [BILLING_REASON]
        unpaid[mode] = {
            "對": ok and button_names(panel) == ["複製"] and times == 1,
            "浮層": panel["text"],
            "段落旁邊": beside,
            "同一段送了幾次": times,
        }
    check(
        "帳號還沒付款、用到自己設的上限：和額度用完一樣請讀者去儲值，同一段不重送",
        all(item["對"] for item in unpaid.values()),
        unpaid,
    )
    for mode, label in (("http429", "限流"), ("http500", "服務商出錯")):
        panel = await article_popover(mode)
        check(
            f"{label}：沒有「打開 API 設定」，照舊說按一個圖示會全部重試",
            bool(panel) and "共有 7 段翻譯失敗" in panel["text"] and button_names(panel) == ["複製"],
            panel,
        )

    # --- 不必把滑鼠移到圖示上：畫面上第一個失敗的段落旁邊直接寫一句原因 ---
    async def reason_on_first(frame, area=None, at=None, not_at=None):
        """整頁只有一句、寫在看得到的第一個失敗段落旁邊時，回傳狀態。第一個圖示被畫面上緣切到時，
        可能還留在那裡（整句捲出去才換），也可能已經在下一個。at、not_at：另外要求寫在、不能寫在哪一段。"""
        try:
            state = await frame.evaluate(FAILED_REASONS, area)
        except Exception:  # noqa: BLE001  章節換頁中
            return None
        if state["busy"] or len(state["reasons"]) != 1 or not state["icons"]:
            return None
        reason = state["reasons"][0]
        ok = reason["id"] in (state["icons"][0], state["whole"]) and reason["visible"]
        return state if ok and reason["id"] != not_at and at in (None, reason["id"]) else None

    async def serve_errors(route):
        await route.fulfill(status=200, content_type="text/html; charset=utf-8", body=pages.long_read(60))

    await context.route(prefix + "/**", serve_errors)

    async def open_failing(mode):
        await start_over()
        mock("/__mode?m=" + mode)
        await page.goto(prefix + "/errors")
        await asyncio.sleep(1.0)
        await send_action(worker, prefix, "toggle_translate")

    async def several_failed():
        return await page.evaluate("document.querySelectorAll('.cocogo-retry').length > 3")

    await open_failing("http500")
    await until(several_failed, timeout=10)
    await asyncio.sleep(2.5)  # 自動補翻一次，再失敗
    state = await page.evaluate(FAILED_REASONS)
    check(
        "服務商出錯（會自動補翻）：只有圖示，不寫原因",
        len(state["icons"]) > 2 and not state["reasons"],
        state,
    )

    await open_failing("http401")
    await until(several_failed, timeout=10)
    await page.evaluate("window.scrollTo(0, 0)")
    state = await until(lambda: reason_on_first(page, at="h1"), timeout=10)
    check(
        "金鑰不對：畫面上第一個失敗的段落旁邊直接寫出原因，整頁只有一句，不影響排版",
        bool(state)
        and state["reasons"][0]["text"] == AUTH_REASON
        and await page.evaluate(REASON_MOVES_NOTHING) is True,
        state or await page.evaluate(FAILED_REASONS),
    )
    await page.mouse.move(500, 350)
    for _ in range(12):
        await page.mouse.wheel(0, 250)
        await asyncio.sleep(0.05)
    below = await until(lambda: reason_on_first(page, not_at="h1"), timeout=10)
    passed_by = await page.evaluate(FAILED_REASONS)
    await page.evaluate("window.scrollTo(0, 0)")
    top = await until(lambda: reason_on_first(page, at="h1"), timeout=10)
    sent = json.dumps([entry.get("texts") for entry in mock("/__log")], ensure_ascii=False)
    check(
        "捲到別處就換到那裡的第一個失敗段落，捲回來再換回去；它沒有被當成原文送去翻",
        bool(below) and bool(top) and "Paragraph" in sent and "金鑰" not in sent,
        {"捲下去": (below or passed_by)["reasons"], "捲回來": top and top["reasons"]},
    )
    url, extra = await press_open_api_setting(page, page.main_frame, top and top["reasons"][0]["link"])
    check(
        "按那一句裡的「API 設定」：打開設定頁並選好出錯的服務，沒有送出重試",
        bool(url) and url.endswith("options.html#/apis?api=OpenAI") and extra == 0,
        {"網址": url, "多送的請求": extra},
    )
    mock("/__mode?m=ok")
    await page.locator("h1 cocogo-t .cocogo-retry").click()

    async def all_fixed():
        state = await page.evaluate(FAILED_REASONS)
        return bool(await screen_done()) and not state["icons"] and not state["reasons"]

    check(
        "修好之後按重試：那一句消失，畫面上的段落都翻好了",
        bool(await until(all_fixed, timeout=10)),
        await page.evaluate(FAILED_REASONS),
    )

    # 網頁設了平滑捲動、欄位又窄（那一句折成好幾行）：每換一次位置都會把頁面捲回一點，
    # 不能打斷讀者正在捲的那一下。前面翻好的段落有快取，換一批文字才會真的失敗
    async def serve_smooth(route):
        body = pages.long_read(60).replace("<style>", "<style>html{scroll-behavior:smooth}")
        body = body.replace("Paragraph", "Passage")
        await route.fulfill(status=200, content_type="text/html; charset=utf-8", body=body)

    await context.route(prefix + "/smooth", serve_smooth)
    size = page.viewport_size
    await page.set_viewport_size({"width": 390, "height": 700})
    mock("/__mode?m=quota429")
    await page.goto(prefix + "/smooth")
    await asyncio.sleep(1.0)
    await send_action(worker, prefix, "toggle_translate")
    await until(several_failed, timeout=10)
    scrolled, folded = [], []
    for _ in range(5):
        await page.evaluate(MARK_LOWEST)
        await page.keyboard.press("Space")
        await asyncio.sleep(1.2)
        moved, lines = await page.evaluate(MOVED_AND_LINES)
        scrolled.append(moved)
        folded.append(lines)
    check(
        "整頁失敗、網頁有平滑捲動、那一句折成好幾行：按空白鍵每次照樣捲一整頁",
        max(folded) > 1 and all(distance > 700 * 0.8 for distance in scrolled),
        {"每次捲了": scrolled, "那一句幾行": folded},
    )

    # 停下來時，第一個圖示剛好貼著畫面上緣：寫在那裡的話，為了讓下面的內文不動，前面幾行會被推出畫面
    failed = [i for i in await page.evaluate(PARAGRAPHS) if i["retry"] and i["id"].startswith("a")]
    landed = {}
    for pid in [i["id"] for i in failed[4:13:4]]:
        await page.evaluate("window.scrollTo({ top: 0, behavior: 'instant' })")
        await asyncio.sleep(0.5)
        await page.evaluate(ICON_TO_TOP, pid)
        await asyncio.sleep(0.8)
        landed[pid] = await page.evaluate(REASON_LINES)
    check(
        "第一個失敗的圖示貼著畫面上緣：那一句整句看得到，不會只剩最後一行",
        len(landed) == 3 and all(state and len(state["lines"]) > 1 and all(state["lines"]) for state in landed.values()),
        landed,
    )
    await page.set_viewport_size(size)

    # 仿閱讀器：章節在 sandbox 的 iframe 裡，翻到第三頁再按
    shell = pages.paged_shell(pages.text_chapter(14))

    async def serve_failed_shell(route):
        await route.fulfill(status=200, content_type="text/html; charset=utf-8", body=shell)

    await context.route(KOBO_ORIGIN + "/**", serve_failed_shell)

    async def icon_on_third_page():
        try:
            state = await chapter().evaluate(FAILED_STATE, [pages.PAGE_WIDTH, 2])
        except Exception:  # noqa: BLE001  章節換頁中
            return None
        return state["iconHere"][0] if state["iconHere"] and not state["busy"] else None

    async def open_failing_reader(mode):
        """重新打開這一章，回傳第三頁上第一個失敗的段落。"""
        await start_over()
        mock("/__mode?m=" + mode)
        await page.goto(KOBO_ORIGIN + "/read/x25-" + mode)
        await page.wait_for_function("window.reader && window.reader.ready")
        await asyncio.sleep(1.5)
        await page.evaluate("window.gotoPage(2)")
        await asyncio.sleep(0.5)
        await send_action(worker, KOBO_ORIGIN, "toggle_translate")
        return await until(icon_on_third_page, timeout=15)

    failed_id = await open_failing_reader("http500")
    await asyncio.sleep(2.5)  # 自動補翻一次，再失敗；頁數變多時閱讀器也重排完了
    state = await chapter().evaluate(FAILED_REASONS, [pages.PAGE_WIDTH, 2])
    only_icons = await page.evaluate("window.reader.pages")
    check(
        "仿閱讀器，服務商出錯：章節裡也只有圖示，不寫原因",
        bool(failed_id) and bool(state["icons"]) and not state["reasons"],
        state,
    )

    failed_id = await open_failing_reader("http401")
    panel = await error_popover(page, chapter(), f"#{failed_id} .cocogo-retry") if failed_id else None
    check(
        "仿閱讀器：章節裡的浮層也有「打開 API 設定」，整個在露出來的那一頁裡",
        bool(panel)
        and button_names(panel) == [OPEN_API_SETTING, "複製"]
        and all(button["inside"] for button in panel["buttons"])
        and panel["left"] >= 2 * pages.PAGE_WIDTH
        and panel["right"] <= 3 * pages.PAGE_WIDTH,
        panel,
    )
    url, extra = await press_open_api_setting(page, chapter(), api_setting_button(panel))
    check(
        "仿閱讀器按下去：打開同一頁設定，沒有送出重試，也沒有翻頁",
        bool(url)
        and url.endswith("options.html#/apis?api=OpenAI")
        and extra == 0
        and await page.evaluate("window.reader.page") == 2,
        {"網址": url, "多送的請求": extra},
    )

    reader_counts = "(({ pages, resizeEvents, relayouts }) => ({ pages, resizeEvents, relayouts }))(window.reader)"
    here = await until(lambda: reason_on_first(chapter(), [pages.PAGE_WIDTH, 2]), timeout=10)
    await asyncio.sleep(1.5)  # 失敗的圖示讓頁數變多時，閱讀器也重排完了
    before = await page.evaluate(reader_counts)
    moves_nothing = [await chapter().evaluate(REASON_MOVES_NOTHING)]
    await page.evaluate("window.gotoPage(3)")
    following = await until(lambda: reason_on_first(chapter(), [pages.PAGE_WIDTH, 3]), timeout=10)
    moves_nothing.append(await chapter().evaluate(REASON_MOVES_NOTHING))
    await page.evaluate("window.gotoPage(2)")
    back = await until(lambda: reason_on_first(chapter(), [pages.PAGE_WIDTH, 2]), timeout=10)
    await asyncio.sleep(1.5)  # 換位置之後 0.8 秒會量一次版面，有需要才請閱讀器重排
    after = await page.evaluate(reader_counts)
    check(
        "仿閱讀器：原因寫在這一頁第一個失敗的段落旁邊，翻頁就換到那一頁，翻回來再換回來，一直只有一句",
        bool(here)
        and bool(following)
        and bool(back)
        and here["reasons"][0]["text"] == AUTH_REASON
        and back["reasons"] == here["reasons"],
        {"第三頁": here and here["reasons"], "第四頁": following and following["reasons"], "翻回來": back and back["reasons"]},
    )
    check(
        "仿閱讀器：每一段的位置、頁數都和沒有這一句時一樣，也沒有再請閱讀器重排",
        moves_nothing == [True, True] and before["pages"] == only_icons and before == after,
        {"只有圖示時的頁數": only_icons, "之前": before, "之後": after, "位置一樣": moves_nothing},
    )
    print(f"  （資訊）這一章 {after['pages']} 頁，閱讀器重排了 {after['relayouts']} 次")
    mock("/__mode?m=ok")
    await chapter().locator(f"#{failed_id} .cocogo-retry").click()

    async def chapter_fixed():
        state = await chapter().evaluate(FAILED_REASONS, [pages.PAGE_WIDTH, 2])
        return bool(await page_done(2)) and not state["reasons"]

    check("仿閱讀器：修好之後按重試，那一句消失，這一頁翻好了", bool(await until(chapter_fixed, timeout=10)))
    check("頁面沒有 JS 錯誤（翻譯失敗的部分）", not env["errors"], env["errors"])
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
    panel_opened = await open_more_options(page)
    await send_action(worker, URLS["web"], "toggle_popup")  # 關起來，面板留在分頁裡
    await asyncio.sleep(0.5)
    await save_elsewhere("sk-e2e-newer-2222")
    await send_action(worker, URLS["web"], "toggle_popup")
    added = await press_panel_button(page, "加入黑名單")
    after = await stored_when(lambda s: "127.0.0.1" in s.get("blacklist", ""))
    check(
        "舊分頁的面板加入黑名單：只改黑名單，之後才存的金鑰還在",
        panel_opened
        and added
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
    """第 16 組的後半：網頁面板的「一律翻譯這個網站」與「記住本站設定」（背景頁代存，網址用分頁自己的）。"""
    print("16. 網頁面板「一律翻譯這個網站」：存進個人規則、重新整理就自動翻譯，關掉後不再自動翻譯")
    article = URLS["web"] + "/article.html"
    pattern = URLS["web"].split("//", 1)[1]  # 127.0.0.1:<port>，面板「套用到哪個網站」選單的第一項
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

    # --- 「記住本站設定」也經背景頁存，只存面板改得到的欄位 ---
    await send_action(worker, URLS["web"], "toggle_popup")
    pressed = await open_more_options(page) and await press_panel_button(page, "記住本站設定")

    async def remembered():
        return await page.evaluate(
            """() => !!document.querySelector("#cocogo-popup")?.shadowRoot
              ?.querySelector(".MuiAlert-message")?.textContent.includes("已記住這個網站的設定")"""
        )

    told = await until(remembered, timeout=6)
    rule = await site_rule()
    check(
        "什麼都沒改就按「記住本站設定」：不留一條沒有作用、又會蓋住別的規則的空規則",
        pressed and told and rule is None,
        {"按到": pressed, "說已記住": told, "rule": rule and rule.get("pattern")},
    )
    changed = await press_switch(page, "hasRichText")
    # 提示蓋著這顆按鈕；動了別的開關它就該收起來，不必等 3 秒，不然第二次會按在提示上、沒有存
    closed = await until(lambda: page.evaluate(NO_PANEL_MESSAGE), timeout=1.5, interval=0.1)
    pressed = await press_panel_button(page, "記住本站設定")
    rule = await until(site_rule, timeout=6)
    check(
        "網頁面板的「記住本站設定」存得進去，選擇器與樣式不凍結",
        changed
        and closed
        and pressed
        and bool(rule)
        and rule.get("hasRichText") == "false"
        and rule.get("transOpen") == "*"
        and rule.get("selector") == ""
        and rule.get("keepSelector") == ""
        and "isPlainText" not in rule,
        {
            "按到": [changed, closed, pressed],
            "rule": rule and {k: rule.get(k) for k in ("hasRichText", "transOpen", "selector", "isPlainText")},
        },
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


# 設定頁上被標出來的欄位：代號、看不看得到（在畫面裡，也沒有被固定的頁首蓋住）
FOCUSED_SETTINGS = """() => {
  const bar = document.querySelector("header").getBoundingClientRect();
  return Array.from(document.querySelectorAll("[data-setting-focus]")).map((el) => {
    const rect = el.getBoundingClientRect();
    const field = el.querySelector("[name]");
    return {
      name: el.dataset.setting || (field && field.getAttribute("name")),
      visible: rect.height > 0 && rect.top >= bar.bottom && rect.bottom <= innerHeight,
    };
  });
}"""


async def scenario_settings_search_and_menus(playwright, opts):
    print("28. 設定頁：搜尋設定並標出那一格、選服務的選單、提醒要重新整理")
    env = await start(playwright, opts, patch=lambda setting: setting.update(thirdPartyConsent="granted"))
    page, context = env["page"], env["context"]
    base = f"chrome-extension://{env['ext_id']}/options.html"
    search = page.get_by_role("combobox", name="搜尋設定")
    results = page.get_by_role("option")

    async def open_options(hash_path):
        # 只換 # 後面的話瀏覽器不會重新載入，先離開再進來，才等於從別處打開
        await page.goto("about:blank")
        await page.goto(base + hash_path)
        await search.wait_for(timeout=8000)

    async def hash_now():
        return await page.evaluate("location.hash")

    async def focused(name, timeout=4):
        """等到只有這一格被標出來，而且看得到。"""

        async def shown():
            return await page.evaluate(FOCUSED_SETTINGS) == [{"name": name, "visible": True}]

        ok = await until(shown, timeout=timeout, interval=0.1)
        return ok, "" if ok else await page.evaluate(FOCUSED_SETTINGS)

    async def search_for(text):
        await search.click()
        await page.keyboard.type(text)
        await results.first.wait_for(timeout=4000)
        return [text.split() for text in await results.all_inner_texts()]

    # --- 搜尋 ---
    await open_options("#/")
    found = await search_for("字典")
    check(
        "在「基本設定」打「字典」：前兩筆有「AI 字典使用的服務」，寫著它在「選取文字翻譯」",
        ["AI", "字典使用的服務", "選取文字翻譯"] in found[:2],
        found[:3],
    )
    await results.filter(has_text="AI 字典使用的服務").click()
    ok, detail = await focused("aiDictApiSlug")
    check(
        "按下去就到那一頁，那一格在畫面裡而且標了外框",
        ok and await hash_now() == "#/tranbox?focus=aiDictApiSlug",
        detail or await hash_now(),
    )

    async def unmarked():
        return await page.evaluate(FOCUSED_SETTINGS) == []

    check("外框過幾秒自己消失", await until(unmarked, timeout=6))

    await page.keyboard.press("/")
    await page.keyboard.type("快取")
    await results.first.wait_for(timeout=4000)
    await page.keyboard.press("Enter")
    ok, detail = await focused("cacheDays")
    check("按「/」搜尋「快取」、按 Enter：收合的「進階設定」自己展開，標出快取那一格", ok, detail)

    await page.keyboard.press("/")
    await page.keyboard.type("蘋果派")
    empty = page.get_by_text("找不到這項設定").last
    await empty.wait_for(timeout=4000)
    check("找不到時說明換個說法", await results.count() == 0, await empty.inner_text())

    # --- 中文不打空白：頁名和要找的東西連在一起打。「翻譯框大小」沒有同義詞，要拆成兩段才找得到 ---
    # --- 「網域」是面板以前的名稱：全域規則的網址固定是 *，要填別的得在「個人規則」 ---
    # --- 「關閉」「停用」是要做的事，不是名稱：「API 設定」裡剛好有一格叫「停用」，不能帶到那裡 ---
    for text, title, place, name in (
        ("字幕大小", "原文樣式", "字幕翻譯", "originTextStyle"),
        ("翻譯框大小", "翻譯框文字大小", "選取文字翻譯", "textSize"),
        ("關閉浮動按鈕", "浮動按鈕", "基本設定", "isHide"),
        ("網域", "個人規則", "規則設定", "personalRules"),
    ):
        await open_options("#/")
        found = await search_for(text)
        await page.keyboard.press("Enter")
        ok, detail = await focused(name)
        check(
            f"打「{text}」：第一筆是「{place}」的「{title}」，按 Enter 就標出那一格",
            found[0] == [title, place] and ok,
            [found[:3], detail],
        )
    check(
        "「網域」帶到「個人規則」時分頁也切過去，看得到「新增」",
        await page.get_by_role("tab", name="個人規則", selected=True).count() == 1
        and await page.get_by_role("button", name="新增", exact=True).is_visible(),
    )

    # --- 從別的地方直接打開 ?focus= ---
    await open_options("#/tranbox?focus=aiDictApiSlug")
    ok, detail = await focused("aiDictApiSlug")
    check("直接打開帶 ?focus= 的網址（面板送來的）也標出那一格", ok, detail)
    for bad in ("#/tranbox?focus=nope", "#/tranbox?focus=%22%5D%2Cbody%7B", "#/tranbox?focus="):
        await open_options(bad)
        await asyncio.sleep(1.8)  # 欄位最多找 1.5 秒
        marked = await page.evaluate(FOCUSED_SETTINGS)
        works = await page.locator('input[name="aiDictApiSlug"]').count()
        check(f"亂打的 {bad} 照常打開那一頁，什麼都不標", marked == [] and works == 1, marked)

    # --- 「API 設定」是右欄自己捲動：等「進階」展開完才捲過去，那一格才不會又被推到畫面外 ---
    await open_options("#/")
    await search_for("自訂 Body 參數")
    await page.keyboard.press("Enter")
    ok, detail = await focused("customBody")
    await asyncio.sleep(0.8)
    marked = await page.evaluate(FOCUSED_SETTINGS)
    check(
        "從別頁搜尋收在「進階」裡的「自訂 Body 參數」：展開完那一格還在畫面裡",
        ok and marked == [{"name": "customBody", "visible": True}],
        [detail, marked],
    )

    # --- 選著的服務沒有那一格（Google2 連串流傳輸都沒有）：標出服務清單，不能什麼都沒反應 ---
    async def marked_names():
        return [item["name"] for item in await page.evaluate(FOCUSED_SETTINGS)]

    async def on_api_list():
        return await marked_names() == ["apiList"]

    await open_options("#/apis?api=Google2")
    await search_for("串流渲染模式")
    await page.keyboard.press("Enter")
    check(
        "選著沒有串流的服務時搜尋「串流渲染模式」：標出服務清單，讓人先選服務",
        await until(on_api_list, timeout=4, interval=0.1),
        await marked_names(),
    )

    # --- 標出「模型」：只是看到那一格，不能自己帶著金鑰去讀清單 ---
    await env["worker"].evaluate(RECORD_WORKER_FETCHES)

    async def model_lists():
        fetched = await env["worker"].evaluate("() => self.__e2eFetches")
        return [url for url in fetched if url.endswith("/models")]

    await open_options("#/")
    await search_for("模型")
    await page.keyboard.press("Enter")
    ok, detail = await focused("model")
    await asyncio.sleep(1.0)
    on_arrival = await model_lists()
    await page.keyboard.press("Tab")
    asked = await until(model_lists, timeout=4)
    check(
        "搜尋「模型」標出那一格時沒有送出請求，按 Tab 進到輸入框才去讀模型清單",
        ok and on_arrival == [] and len(asked) == 1,
        [detail, on_arrival, asked],
    )

    # --- API 設定有未儲存的修改：先問 ---
    await open_options("#/apis?api=OpenAI")
    name_field = page.locator('input[name="apiName"]')
    await name_field.fill("改了名字")
    dialog = page.get_by_role("dialog")
    await search_for("AI 字典")
    await page.keyboard.press("Enter")
    await dialog.wait_for(timeout=4000)
    check("「API 設定」還沒儲存時按搜尋結果：先問，不直接離開", await hash_now() == "#/apis?api=OpenAI")
    await dialog.get_by_role("button", name="取消").click()
    await dialog.wait_for(state="hidden", timeout=4000)
    check("取消後留在原地，剛才的修改還在", await name_field.input_value() == "改了名字")

    found = await search_for("溫度")
    await page.keyboard.press("Enter")
    ok, detail = await focused("temperature")
    check(
        "搜尋同一頁的欄位：直接標出來，不問、修改也還在",
        ok and await dialog.count() == 0 and await name_field.input_value() == "改了名字",
        [detail, found[:1]],
    )

    # 選了一筆，還在捲過去就馬上再找別的：到了之後不能把焦點搶過去，不然字打到一半就不見
    await search_for("溫度")
    await page.keyboard.press("Enter")
    await page.keyboard.press("/")
    await page.keyboard.type("DeepSeek", delay=60)
    typed = await search.input_value()
    check("還沒捲到就馬上再找一次：打的字都留在搜尋框", typed == "DeepSeek" and await results.count() > 0, typed)

    await page.keyboard.press("Enter")
    await dialog.wait_for(timeout=4000)
    await dialog.get_by_role("button", name="捨棄變更").click()

    async def switched():
        return await name_field.input_value() == "DeepSeek"

    check(
        "搜尋別的翻譯服務：問一次，捨棄後就換到那個服務的表單",
        await until(switched, timeout=4) and await hash_now() == "#/apis?api=DeepSeek",
        await hash_now(),
    )

    # --- 規則設定：每一條規則的表單都有同名的欄位，搜尋指的是全域規則那一份 ---
    async def marked_rule():
        """現在在哪個分頁、標出來的那一格屬於哪一條規則。"""
        return await page.evaluate(
            """() => {
              const tab = document.querySelector('main [role="tab"][aria-selected="true"]');
              const rule = document.querySelector("[data-setting-focus]")?.closest(".MuiAccordion-root");
              return [tab?.innerText, rule?.querySelector(".MuiAccordionSummary-root").innerText.trim()];
            }"""
        )

    async def on_global_rule():
        return await marked_rule() == ["全域規則", "[全域規則] *"]

    rule_rows = page.locator("main .MuiAccordionSummary-root")
    await open_options("#/rules")
    await page.get_by_role("tab", name="個人規則").click()
    await page.get_by_role("button", name="新增", exact=True).click()
    await page.locator('[name="pattern"]').fill("example.com")
    await page.get_by_role("button", name="儲存", exact=True).click()
    for tab, row in (("個人規則", rule_rows.filter(has_text="example.com")), ("訂閱規則", rule_rows)):
        await page.get_by_role("tab", name=tab).click()
        await row.first.click()
        await search_for("隱藏原文")
        await results.filter(has_text="規則設定").first.click()
        ok = await until(on_global_rule, timeout=4, interval=0.1)
        check(f"在「{tab}」點開一條時搜尋「隱藏原文」：切到全域規則，標的是那裡的那一格", ok, await marked_rule())

    # --- 規則改到一半：換分頁、離開這一頁都會把表單收掉，先問 ---
    await open_options("#/rules")
    await page.get_by_role("tab", name="個人規則").click()
    await rule_rows.filter(has_text="example.com").first.click()
    await page.get_by_role("button", name="編輯", exact=True).click()
    roots = page.locator('main [name="rootsSelector"]')
    await roots.fill(".my-article")
    await search_for("AI 專業術語")
    await results.filter(has_text="規則設定").first.click()
    await dialog.wait_for(timeout=4000)
    asked = await dialog.inner_text()
    await dialog.get_by_role("button", name="取消").click()
    await dialog.wait_for(state="hidden", timeout=4000)
    await asyncio.sleep(1.8)  # 取消之後不能又自己換過去
    check(
        "個人規則改到一半時搜尋全域規則的欄位：先問，取消就留在原地、內容還在",
        "「example.com」的變更還沒儲存" in asked
        and await marked_rule() == ["個人規則", None]
        and await roots.input_value() == ".my-article",
        [asked, await marked_rule()],
    )

    await search_for("AI 專業術語")
    await results.filter(has_text="規則設定").first.click()
    await dialog.get_by_role("button", name="捨棄變更").click()
    ok, detail = await focused("aiTerms")
    check("捨棄之後切到「全域規則」，接著標出那一格", ok and await on_global_rule(), detail or await marked_rule())

    await roots.fill(".my-global")
    await search_for("不翻譯節點選擇器")
    await page.keyboard.press("Enter")
    ok, detail = await focused("ignoreSelector")
    same_page = ok and await dialog.count() == 0 and await roots.input_value() == ".my-global"
    await search_for("快取")
    await page.keyboard.press("Enter")
    await dialog.wait_for(timeout=4000)
    stayed = await hash_now()
    await dialog.get_by_role("button", name="儲存並繼續").click()
    ok, detail = await focused("cacheDays")
    await open_options("#/rules")
    check(
        "全域規則改到一半時搜尋同一份表單的欄位不問；搜尋別頁的先問，選「儲存並繼續」會先存好再過去",
        same_page and stayed.startswith("#/rules") and ok and await roots.input_value() == ".my-global",
        [same_page, stayed, detail, await roots.input_value()],
    )
    # 還原，後面的檢查用預設的規則
    await page.get_by_role("button", name="編輯", exact=True).click()
    await roots.fill("body")
    await page.get_by_role("button", name="儲存", exact=True).click()

    # --- 操作後的提示放在標題列下面，不蓋住搜尋框；它還在的時候搜尋，清單要疊在它上面 ---
    size = page.viewport_size
    toast = page.get_by_role("alert").filter(has_text="已儲存全域規則")
    for width in (size["width"], 390):
        await open_options("#/rules")
        await page.get_by_role("button", name="編輯", exact=True).click()
        await roots.fill(f"body, .w{width}")
        await page.set_viewport_size({"width": width, "height": size["height"]})
        await page.get_by_role("button", name="儲存", exact=True).click()
        await toast.wait_for(timeout=4000)
        gap = await page.evaluate(
            """() => document.querySelector(".MuiSnackbar-root").getBoundingClientRect().top -
              document.querySelector("header").getBoundingClientRect().bottom"""
        )
        await page.keyboard.press("/")
        await page.keyboard.type("快取")
        await results.first.wait_for(timeout=4000)
        on_top = await results.first.evaluate(
            """(option) => {
              const { left, top, width, height } = option.getBoundingClientRect();
              return option.contains(document.elementFromPoint(left + width / 2, top + height / 2));
            }"""
        )
        check(
            f"視窗寬 {width}：操作後的提示在標題列下面；這時搜尋，結果沒有被提示蓋住",
            0 <= gap <= 24 and on_top and await toast.count() == 1,
            [gap, on_top, await toast.count()],
        )
        await page.set_viewport_size(size)
    await open_options("#/rules")
    await page.get_by_role("button", name="編輯", exact=True).click()
    await roots.fill("body")
    await page.get_by_role("button", name="儲存", exact=True).click()

    # --- 編輯規則時「儲存／取消」固定在畫面下方：走到哪一格都要看得到 ---
    async def field_place():
        """焦點那一格（連同標籤與說明）有沒有被上面的標題列或下面那一列蓋住；焦點不在欄位上時是 None。"""
        return await page.evaluate(
            """() => {
              const field = document.activeElement.closest("main .MuiFormControl-root");
              if (!field) return null;
              const { top, bottom } = field.getBoundingClientRect();
              const bar = document.querySelector('main button[type="submit"]').parentElement;
              const seen =
                top >= document.querySelector("header").getBoundingClientRect().bottom &&
                bottom <= bar.getBoundingClientRect().top;
              return [field.querySelector("label").textContent, seen];
            }"""
        )

    await page.set_viewport_size({"width": 1280, "height": 600})
    await open_options("#/rules")
    await page.get_by_role("button", name="編輯", exact=True).click()
    await roots.focus()
    walked = []
    for _ in range(40):
        await page.keyboard.press("Tab")
        place = await field_place()
        if not place:
            break
        walked.append(place)
    check(
        "視窗不高時編輯規則，一路按 Tab：每一格都停在下方固定的操作列之上",
        len(walked) > 15 and all(seen for _, seen in walked),
        walked,
    )

    # 只露出上面一點點的欄位：點下去畫面不動（一動，雙擊的第二下就點到別的地方），打字變高才捲上來
    half = page.locator('main .MuiFormControl-root:has([name="blockSelector"])')

    async def show_top_of(field):
        """捲到這一格只露出最上面一點點，下面被固定的那一列蓋住。"""
        await field.evaluate(
            """(field) => {
              const bar = document.querySelector('main button[type="submit"]').parentElement;
              scrollBy(0, field.getBoundingClientRect().top - bar.getBoundingClientRect().top + 24);
            }"""
        )
        await next_frame(page)
        return await field.bounding_box()

    async def scrolled_to():
        return await page.evaluate("() => Math.round(scrollY)")

    await page.locator('main [name="blockSelector"]').fill("article")
    await asyncio.sleep(0.3)  # 填了字，欄位名稱要一下才會移到框線上；太早點會點到名稱
    box = await show_top_of(half)
    before = await scrolled_to()
    await page.mouse.dblclick(box["x"] + 40, box["y"] + 18)
    await next_frame(page)
    picked = await page.evaluate("() => getSelection().toString()")
    check(
        "在只露出一半的欄位連按兩下：畫面不動，選到的就是那個字",
        await scrolled_to() == before and picked == "article",
        [before, await scrolled_to(), picked],
    )
    for _ in range(4):
        await page.keyboard.press("Enter")
    await asyncio.sleep(0.2)
    grown = await field_place()
    check("接著在裡面換行變高：整格都捲到看得到的地方", grown == ["區塊元素選擇器", True], grown)

    # 切到別的分頁再回來，游標還在那一格，畫面要留在離開時的地方
    await page.evaluate("() => scrollTo(0, 0)")
    await next_frame(page)
    other = await context.new_page()
    await other.goto("about:blank")
    await asyncio.sleep(0.2)
    await page.bring_to_front()
    await asyncio.sleep(0.4)
    came_back = [await scrolled_to(), await page.evaluate("() => document.activeElement.name")]
    await other.close()
    await page.bring_to_front()
    check("切到別的分頁再回來：游標還在，畫面沒有自己跳走", came_back == [0, "blockSelector"], came_back)
    await page.get_by_role("button", name="取消", exact=True).click()

    # --- 改到一半時按標題列的開關、收起來、去新增別的網站：打好的字都要還在 ---
    await page.set_viewport_size(size)
    await open_options("#/rules")
    await page.get_by_role("tab", name="個人規則").click()
    await rule_rows.filter(has_text="example.com").first.click()
    await page.get_by_role("button", name="編輯", exact=True).click()
    await roots.fill(".half-done")
    switch = rule_rows.filter(has_text="example.com").first.locator('input[type="checkbox"]')
    await switch.click()

    async def rule_is_off():
        return not await switch.is_checked()

    turned_off = await until(rule_is_off, timeout=4)
    after_switch = await roots.input_value()
    await rule_rows.filter(has_text="example.com").first.click(position={"x": 60, "y": 20})
    await asyncio.sleep(0.4)
    await rule_rows.filter(has_text="example.com").first.click(position={"x": 60, "y": 20})
    await asyncio.sleep(0.4)
    after_folding = await roots.input_value()
    await page.get_by_role("button", name="新增", exact=True).click()
    await page.locator('main [name="pattern"]').first.fill("foo.test")
    await asyncio.sleep(1.0)
    after_adding = await rule_rows.filter(has_text="example.com").count()
    check(
        "規則改到一半按標題列的開關、收起再打開、按「新增」打別的網址：剛才打的字都還在",
        turned_off and after_switch == ".half-done" and after_folding == ".half-done" and after_adding == 1,
        [turned_off, after_switch, after_folding, after_adding],
    )
    await search_for("快取")
    await page.keyboard.press("Enter")
    await dialog.wait_for(timeout=4000)
    await dialog.get_by_role("button", name="捨棄變更").click()
    await focused("cacheDays")

    # --- 網頁放大到 150%：右欄很矮時，「儲存」那一列不能把「API 設定」的表單整個蓋住 ---
    await page.set_viewport_size({"width": 960, "height": 527})
    await open_options("#/apis?api=OpenAI")
    covered, walked = [], 0
    room = await page.evaluate(
        """() => {
          const bar = document.querySelector("main [data-fixed-bar]");
          let pane = bar.parentElement;
          while (pane && !["auto", "scroll"].includes(getComputedStyle(pane).overflowY)) pane = pane.parentElement;
          return Math.round(pane.clientHeight - bar.offsetHeight);
        }"""
    )
    await page.locator('input[name="apiName"]').focus()
    for _ in range(30):
        await page.keyboard.press("Tab")
        await next_frame(page)
        place = await page.evaluate(
            """() => {
              const at = document.activeElement;
              const bar = document.querySelector("main [data-fixed-bar]");
              if (bar.contains(at) || !bar.parentElement.contains(at)) return null;
              // 讀不到模型清單之類的說明是走到之後才出現的，看輸入框那一塊就好
              const { top, bottom } = (at.closest(".MuiInputBase-root") || at).getBoundingClientRect();
              const name = at.closest(".MuiFormControl-root")?.querySelector("label") || at;
              const seen =
                top >= document.querySelector("header").getBoundingClientRect().bottom - 1 &&
                bottom <= Math.min(bar.getBoundingClientRect().top, innerHeight) + 1;
              return [name.textContent, seen];
            }"""
        )
        if not place:
            break
        walked += 1
        if not place[1]:
            covered.append(place[0])
    check(
        "視窗很小時（放大到 150%）「API 設定」：表單看得到的高度夠用，一路按 Tab 走到的都沒被那一列蓋住",
        room >= 200 and walked > 10 and covered == [],
        [room, walked, covered],
    )
    await page.set_viewport_size(size)

    # --- 改了之後開著的網頁要重新整理 ---
    hints, said = {}, {}
    for path in ("tranbox", "subtitle", "rules", "apis"):
        await open_options(f"#/{path}")
        hints[path] = [
            text
            for text in await page.locator("main p").all_inner_texts()
            if text.endswith("要重新整理才會套用。")
        ]
        said[path] = (await page.locator("main").inner_text()).count("重新整理")
    check(
        "選取文字翻譯、字幕、規則的最上面提醒要重新整理；會直接套用的「API 設定」不提醒",
        hints
        == {
            "tranbox": ["改了就自動儲存。已經開著的網頁要重新整理才會套用。"],
            "subtitle": ["改了就自動儲存。已經開著的 YouTube 頁面要重新整理才會套用。"],
            "rules": ["儲存後，已經開著的網頁要重新整理才會套用。"],
            "apis": [],
        },
        hints,
    )
    check(
        "同一頁只說一次：「翻譯框文字大小」、字幕快速鍵的說明不再重複要重新整理",
        said == {"tranbox": 1, "subtitle": 1, "rules": 1, "apis": 0},
        said,
    )

    # 說的要是真的：先開著的網頁照舊是雙語，重新整理之後才隱藏原文
    reader = await context.new_page()
    await reader.goto(URLS["web"] + "/article.html")
    await asyncio.sleep(1.0)

    async def shows(count):
        """模擬服務回的譯文是「譯：」加原文：雙語時這句出現兩次，隱藏原文時只有一次。"""
        text = await reader.evaluate("document.body.innerText")
        return "譯：An old fisherman" in text and text.count("An old fisherman") == count

    await page.bring_to_front()
    await open_options("#/rules")
    await page.get_by_role("button", name="編輯", exact=True).click()
    await page.locator('.MuiTextField-root:has(input[name="transOnly"])').get_by_role("combobox").click()
    await results.filter(has_text="啟用").click()
    await page.get_by_role("button", name="儲存", exact=True).click()
    saved = page.get_by_text("已儲存全域規則")
    await saved.wait_for(timeout=4000)
    message = await saved.inner_text()
    check("儲存規則的提示也說開著的網頁要重新整理", "已經開著的網頁要重新整理才會套用" in message, message)
    await reader.bring_to_front()
    await send_action(env["worker"], URLS["web"], "toggle_translate")
    unchanged = await until(lambda: shows(2), timeout=10)
    await reader.reload()
    await asyncio.sleep(1.0)
    await send_action(env["worker"], URLS["web"], "toggle_translate")
    applied = await until(lambda: shows(1), timeout=10)
    check("說的是真的：開著的網頁照舊是雙語，重新整理後才隱藏原文", unchanged and applied, [unchanged, applied])
    await reader.close()
    await page.bring_to_front()

    # --- 選服務的選單：只有 OpenAI 填了金鑰 ---
    dict_field = page.locator('.MuiTextField-root:has(input[name="aiDictApiSlug"])')
    dict_help = dict_field.locator(".MuiFormHelperText-root")

    async def open_dict_menu():
        await dict_field.get_by_role("combobox").click()
        await results.first.wait_for(timeout=4000)
        return await results.all_inner_texts()

    async def saved_dict_api():
        return (await get_setting(page))["tranboxSetting"].get("aiDictApiSlug")

    await open_options("#/tranbox")
    off_help = await dict_help.inner_text()
    menu = await open_dict_menu()
    keyless = [text for text in menu if "未填金鑰" in text]
    check(
        "「AI 字典使用的服務」：「停用」之後第一個就是填好金鑰的 OpenAI，沒填的排在後面並標「未填金鑰」",
        menu[:2] == ["停用", "OpenAI"]
        and keyless
        and menu.index(keyless[0]) > menu.index("OpenAI")
        and await page.get_by_role("listbox").get_by_text("還沒填金鑰", exact=True).count() == 1,
        menu,
    )
    # 選單打開時停在目前選的「停用」，往下一格就是 OpenAI
    await page.keyboard.press("ArrowDown")
    await page.keyboard.press("Enter")

    async def saved_openai():
        return await saved_dict_api() == "OpenAI"

    ok = await until(saved_openai, timeout=4)
    on_help = await dict_help.inner_text()
    check("用鍵盤選 OpenAI：存的值和以前一樣", ok, await saved_dict_api())
    check(
        "欄位下方說明：停用時講會多什麼，選好之後講什麼時候送出、費用算誰的",
        "就會多一個「AI 字典」分頁" in off_help
        and "打開「AI 字典」分頁才會送出" in on_help
        and "費用算在你自己的金鑰" in on_help,
        [off_help, on_help],
    )

    setting = await get_setting(page)
    setting["tranboxSetting"]["aiDictApiSlug"] = "-"
    for api in setting["transApis"]:
        if api["apiSlug"] == "OpenAI":
            api["isDisabled"] = True
    await put_setting(page, setting)
    await open_options("#/tranbox")
    menu = await open_dict_menu()
    paused = results.filter(has_text="OpenAI（已停用）")
    unselectable = await paused.get_attribute("aria-disabled") == "true"
    # 選單打開時有放大的動畫：停好再量位置，電腦忙的時候才不會按到別格
    await (await paused.element_handle()).wait_for_element_state("stable")
    box = await paused.bounding_box()
    await page.mouse.click(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
    await asyncio.sleep(0.3)
    check(
        "停用 OpenAI 之後：選單最後看得到「OpenAI（已停用）」，但選不到它",
        "OpenAI" not in menu and unselectable and await saved_dict_api() == "-",
        [menu, unselectable, await saved_dict_api()],
    )
    await page.keyboard.press("Escape")
    await page.get_by_role("listbox").wait_for(state="hidden", timeout=4000)
    await dict_help.get_by_role("link", name="API 設定").click()
    await name_field.wait_for(timeout=4000)
    check(
        "下方的「API 設定」連結直接帶到停用中的 OpenAI",
        await hash_now() == "#/apis?api=OpenAI" and await name_field.input_value() == "OpenAI",
        [await hash_now(), await name_field.input_value()],
    )

    check("頁面沒有 JS 錯誤", not env["errors"], env["errors"])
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

    async def expand_form(frame):
        """框為了避開選取的字而變矮時會先用精簡模式，原文欄位收起來了；按標題列的「精簡模式」展開才量得到。"""

        async def expanded():
            return bool((await frame.evaluate(TRANFORM_SIZES))["field"])

        spot = None if await expanded() else await frame.evaluate(COMPACT_BUTTON_CENTER)
        if spot:
            left, top_edge = await origin(frame)
            await page.mouse.click(left + spot["x"], top_edge + spot["y"])
            await until(expanded, timeout=5)

    await expand_form(second)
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
    await expand_form(second)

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

# 第 18、25 組：章節裡每一段落在不在第 page 頁（換算方式同 PAGED_STATE）、在等譯文還是已經翻好、
# 譯文是不是完整的、原文還在不在（「隱藏原文」時收起來了）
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
    original: !!source,
  };
})"""


# ---------------------------------------------------------------------------
# 第 26 組：選一個字查詢的整個過程（翻譯按鈕、框的位置、字典、出錯的時候）
# ---------------------------------------------------------------------------

# 背景頁：英文字典（Bing）與英文建議（有道）改由這裡回應，不連到外部網站；晚 0.3 秒才回，框打開之後內容才變多。
# mode：ok 查得到；down 連不上。self.__dictionary.fetches 記下送了哪些查詢（[字典或建議, 查的字]）。
# 每次換 mode 都清空快取，同一個字才會真的再查一次（一筆一筆刪：背景頁一直拿著開好的快取，整個刪掉它不知道）
FAKE_DICTIONARIES = """async ([mode, cacheName]) => {
  const cache = await caches.open(cacheName);
  for (const request of await cache.keys()) await cache.delete(request);
  const installed = Boolean(self.__dictionary);
  self.__dictionary = { mode, fetches: [] };
  if (installed) return;

  // 和真的字典一樣還原成原形：查 miles，標題是 mile
  const entry = (word) => `<html><body>
    <div class="qdef">
      <div class="hd_area"><div id="headword"><h1><strong>${word.replace(/s$/, "")}</strong></h1></div></div>
      <ul><li><span class="pos">n.</span><span class="def"><span>第一個解釋</span></span></li>
      <li><span class="pos">v.</span><span class="def"><span>第二個解釋</span></span></li></ul>
    </div>
    <div id="sentenceSeg">${[1, 2]
      .map((n) => `<div class="se_li"><div class="sen_en">Example ${n} with ${word}.</div><div class="sen_cn">例句的翻譯 ${n}</div></div>`)
      .join("")}</div></body></html>`;
  const suggestions = (word) => ({
    result: { code: 200, msg: "success" },
    data: { query: word, entries: [{ entry: word, explain: "n. 建議的解釋" }, { entry: word + "s", explain: "n. 另一個字" }] },
  });

  const original = self.fetch;
  self.fetch = async function (input, ...rest) {
    const url = new URL(String((input && input.url) || input));
    const isDict = url.hostname.endsWith("bing.com") && url.pathname === "/dict/search";
    const isSuggest = url.hostname === "dict.youdao.com" && url.pathname === "/suggest";
    if (!isDict && !isSuggest) return original.call(this, input, ...rest);

    const word = url.searchParams.get("q").toLowerCase();
    self.__dictionary.fetches.push([isDict ? "dict" : "suggest", word]);
    await new Promise((resolve) => setTimeout(resolve, 300));
    if (self.__dictionary.mode === "down") throw new TypeError("Failed to fetch");
    return isDict
      ? new Response(entry(word), { headers: { "content-type": "text/html; charset=utf-8" } })
      : new Response(JSON.stringify(suggestions(word)), { headers: { "content-type": "application/json" } });
  };
}"""

# 選取文字的外框（frame 自己的座標）
SELECTION_RECT = """() => {
  const selection = getSelection();
  if (!selection.rangeCount) return null;
  const rect = selection.getRangeAt(0).getBoundingClientRect();
  return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
}"""

# 在章節裡某一段的第一句開頭與結尾（frame 自己的座標），拖曳選一整句用
SENTENCE_ENDS = """(id) => {
  const text = document.querySelector("#" + id + " .koboSpan").firstChild;
  const range = document.createRange();
  range.setStart(text, 0);
  range.setEnd(text, text.data.trimEnd().length);
  const rects = Array.from(range.getClientRects());
  const first = rects[0], last = rects[rects.length - 1];
  return [first.left + 1, first.top + first.height / 2, last.right - 1, last.top + last.height / 2];
}"""


# 選取文字的每一行（frame 自己的座標）
SELECTION_LINES = """() => Array.from(getSelection().getRangeAt(0).getClientRects()).map((rect) => (
  { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom }
))"""

# 章節第 page 頁（從 0 算）最下面的那一行（frame 自己的座標）
LAST_LINE = """([width, page]) => {
  const lines = Array.from(document.querySelectorAll("p")).flatMap((paragraph) => {
    const range = document.createRange();
    range.selectNodeContents(paragraph);
    return Array.from(range.getClientRects());
  });
  const last = lines
    .filter((rect) => rect.left >= page * width && rect.left < (page + 1) * width)
    .reduce((lowest, rect) => (rect.bottom > lowest.bottom ? rect : lowest));
  return { left: last.left, top: last.top, right: last.right, bottom: last.bottom };
}"""


# 翻譯框裡每一個紅框的文字
BOX_ALERTS = """() => Array.from(
  document.querySelector("#cocogo-box")?.shadowRoot.querySelectorAll("[role=alert]") || [], (el) => el.textContent)"""

# 翻譯框裡看得到的按鈕與分頁：名稱、有沒有按下、方框（frame 自己的座標）
BOX_CONTROLS = """() => {
  const root = document.querySelector("#cocogo-box")?.shadowRoot;
  return Array.from(root?.querySelectorAll("button, [role=tab]") || [])
    .filter((el) => el.getClientRects().length > 0)
    .map((el) => {
      const { left, top, right, bottom } = el.getBoundingClientRect();
      const name = el.getAttribute("aria-label") || el.textContent;
      return { name, pressed: el.getAttribute("aria-pressed"), left, top, right, bottom };
    });
}"""

# 網頁自己的程式按翻譯框裡的按鈕（不是真的滑鼠或鍵盤）
PRESS_BY_SCRIPT = """(name) => Array.from(document.querySelector("#cocogo-box")?.shadowRoot.querySelectorAll("button") || [])
  .find((el) => el.textContent === name)?.click()"""


def covers(box, target):
    """兩個方框有沒有重疊（小數誤差不算）。"""
    return bool(box and target) and (
        box["left"] < target["right"] - 0.5
        and box["right"] > target["left"] + 0.5
        and box["top"] < target["bottom"] - 0.5
        and box["bottom"] > target["top"] + 0.5
    )


def edges(rect):
    """失敗時印的方框：左、上、右、下。"""
    return [round(rect[key]) for key in ("left", "top", "right", "bottom")] if rect else None


async def scenario_lookup_box(playwright, opts):
    print("26. 選字查詢：框不蓋住剛選的字、最後一行的翻譯按鈕按得到、AI 字典分頁也能收藏、字典連不上可以重試、金鑰不對時打得開 API 設定（仿 Kobo 與一般網頁）")

    def lookup_settings(setting):
        setting["thirdPartyConsent"] = "granted"  # 英文字典與英文建議要同意使用第三方服務才查
        setting["tranboxSetting"]["aiDictApiSlug"] = "OpenAI"

    env = await start(playwright, opts, "ok", False, patch=lookup_settings)
    page, worker, context = env["page"], env["worker"], env["context"]
    options = find_options_page(context)
    await page.set_viewport_size({"width": 1280, "height": 800})

    # 仿真的書上的大小：一頁 900x660、文字 24.64px
    width, height = 900, 660
    standard_page = pages.PAGE_WIDTH, pages.PAGE_HEIGHT
    pages.PAGE_WIDTH, pages.PAGE_HEIGHT = width, height
    try:
        reader_html = pages.paged_shell(pages.text_chapter(), font_px=24.64)
    finally:
        pages.PAGE_WIDTH, pages.PAGE_HEIGHT = standard_page

    async def serve_reader(route):
        await route.fulfill(status=200, content_type="text/html; charset=utf-8", body=reader_html)

    await context.route(KOBO_ORIGIN + "/**", serve_reader)

    async def change_tranbox(**changes):
        """改翻譯框的設定（網頁載入時才讀，改完要重新打開網頁）。"""
        setting = await get_setting(options)
        setting["tranboxSetting"].update(changes)
        await put_setting(options, setting)

    async def use_dictionaries(mode):
        await worker.evaluate(FAKE_DICTIONARIES, [mode, HTTP_CACHE_NAME])

    async def ready(frame):
        async def probe():
            return (await frame.evaluate(TRANBOX_STATE))["ready"]

        await until(probe, timeout=10)

    async def open_reader():
        """打開仿 Kobo 的書，回傳 (章節 frame, 章節左上角在畫面上的位置)。"""
        await page.goto(KOBO_ORIGIN + "/read/book-1")
        await page.wait_for_function("window.reader && window.reader.ready")
        chapter = next(frame for frame in page.frames if frame != page.main_frame)
        await ready(chapter)
        place = await (await chapter.frame_element()).bounding_box()
        return chapter, (place["x"], place["y"])

    async def selected(frame, text=None):
        """等翻譯按鈕出現，回傳 (選取的方框, 按鈕的方框)。"""

        async def probe():
            state = await frame.evaluate(TRANBOX_STATE)
            return state if state["button"] and text in (None, state["selection"]) else None

        state = await until(probe, timeout=5, interval=0.05)
        return await frame.evaluate(SELECTION_RECT), state and state["button"]

    async def select_word(frame, origin, area, pattern=r"\b[a-z]{5,}\b"):
        """用真的滑鼠連按兩下，選範圍裡的第一個字；回傳 (那個字, 選取的方框, 按鈕的方框)。"""
        word = await frame.evaluate(FIND_WORD, [pattern] + area)
        if not word:
            return None, None, None
        await page.mouse.dblclick(origin[0] + word["x"], origin[1] + word["y"])
        return (word["word"], *await selected(frame, word["word"]))

    async def click_at(origin, rect):
        """用真的滑鼠按一個方框的正中間。"""
        x = origin[0] + (rect["left"] + rect["right"]) / 2
        y = origin[1] + (rect["top"] + rect["bottom"]) / 2
        await page.mouse.move(x, y)
        await page.mouse.down()
        await page.mouse.up()

    async def drag(start, end):
        """用真的滑鼠從 start 拖到 end（畫面座標）。"""
        await page.mouse.move(*start)
        await page.mouse.down()
        await page.mouse.move(*end, steps=8)
        await page.mouse.up()
        await next_frame(page)

    async def open_box(frame, origin, selection, button, loaded):
        """按翻譯按鈕，一路看到內容載入完；回傳 (框最後的狀態, 途中有沒有蓋到選取的字)。"""
        if not button:
            return {}, False
        await click_at(origin, button)
        covered = False
        state = {}
        deadline = time.monotonic() + 8
        while time.monotonic() < deadline:
            state = await frame.evaluate(TRANBOX_STATE)
            covered = covered or covers(state["box"], selection)
            if state["open"] and all(text in state["text"] for text in loaded):
                break
            await asyncio.sleep(0.05)
        await asyncio.sleep(0.2)  # 內容剛放進去，等框長到最後的高度
        state = await frame.evaluate(TRANBOX_STATE)
        return state, covered or covers(state["box"], selection)

    async def controls(frame, name):
        """翻譯框裡看得到、名稱以 name 開頭的按鈕與分頁。"""
        return [item for item in await frame.evaluate(BOX_CONTROLS) if item["name"].startswith(name)]

    async def wait_controls(frame, name, after_gone=False):
        """等按鈕出現；after_gone：先等現在的不見（按了「重試」），再等下一次出現。"""

        async def gone():
            return not await controls(frame, name)

        async def probe():
            return await controls(frame, name)

        if after_gone and not await until(gone, timeout=5, interval=0.02):
            return []
        return await until(probe, timeout=5, interval=0.05) or []

    async def close_box(frame):
        await page.keyboard.press("Escape")

        async def closed():
            return not (await frame.evaluate(TRANBOX_STATE))["open"]

        await until(closed, timeout=5, interval=0.05)

    # A. 仿 Kobo：在書頁的上、中、下五個高度各查一個字，再查一句話。框不蓋住選取的文字、
    #    整個在這一頁裡，字典與譯文載入完（框變高）之後也一樣
    heights = [[250, top, width - 40, top + 80] for top in (100, 230, 370, 505, 560)]
    kinds = [
        ("自動高度、字典有回應", True, "ok", "例句的翻譯 2"),
        ("自動高度、字典連不上", True, "down", "查詢失敗"),
        ("固定高度、字典有回應", False, "ok", "例句的翻譯 2"),
    ]
    for name, auto_height, dictionary, dictionary_text in kinds:
        await change_tranbox(autoHeight=auto_height)
        await use_dictionaries(dictionary)
        chapter, origin = await open_reader()
        total_pages = await page.evaluate("window.reader.pages")
        problems, shapes = [], []
        # 最後再查一次第一個高度：每次都照同一套規則算，不會越查越矮
        for area in heights + heights[:1]:
            word, selection, button = await select_word(chapter, origin, area)
            state, covered = await open_box(
                chapter, origin, selection, button, [f"譯：{word}", dictionary_text]
            )
            box = state.get("box")
            shapes.append(edges(box))
            inside = bool(box) and (
                box["left"] >= -0.5 and box["right"] <= width + 0.5 and box["top"] >= -0.5 and box["bottom"] <= height + 0.5
            )
            if covered or not inside or dictionary_text not in state.get("text", ""):
                problems.append({"字": word, "選取": edges(selection), "框": edges(box), "蓋到": covered, "在頁內": inside})
            await close_box(chapter)
        check(f"仿 Kobo 五個高度各查一個字（{name}）：框不蓋住那個字、整個在這一頁裡", not problems, problems)
        check(f"連續查了五個字再回到第一個（{name}）：框的位置與高度跟第一次一樣", shapes[0] == shapes[-1], shapes)
        pages_after = await page.evaluate("window.relayout(), window.reader.pages")
        check(f"查完之後頁數不變（{name}）", pages_after == total_pages, f"{pages_after} != {total_pages}")

    await use_dictionaries("ok")
    await change_tranbox(autoHeight=True)
    chapter, origin = await open_reader()
    start_x, start_y, end_x, end_y = await chapter.evaluate(SENTENCE_ENDS, "p2")
    await page.mouse.move(origin[0] + start_x, origin[1] + start_y)
    await page.mouse.down()
    await page.mouse.move(origin[0] + end_x, origin[1] + end_y, steps=10)
    await page.mouse.up()
    selection, button = await selected(chapter)
    state, covered = await open_box(chapter, origin, selection, button, ["譯：Paragraph 2."])
    check(
        "仿 Kobo 選一整句：框也不蓋住那一句",
        state.get("open") and not covered,
        {"選取": edges(selection), "框": edges(state.get("box"))},
    )
    await close_box(chapter)

    # 書頁中間的一句：上下都放不下高的框，選單自動收起來（使用者沒有選精簡模式），「複製」要留著
    start_x, start_y, end_x, end_y = await chapter.evaluate(SENTENCE_ENDS, "p3")
    await page.mouse.move(origin[0] + start_x, origin[1] + start_y)
    await page.mouse.down()
    await page.mouse.move(origin[0] + end_x, origin[1] + end_y, steps=10)
    await page.mouse.up()
    selection, button = await selected(chapter)
    state, _ = await open_box(chapter, origin, selection, button, ["譯：Paragraph 3."])
    compact, copy = await controls(chapter, "精簡模式"), await controls(chapter, "複製")
    check(
        "書頁中間的一句：框變矮、選單自動收起來時，譯文與 AI 字典旁邊都還有「複製」",
        [item["pressed"] for item in compact] == ["true"] and len(copy) == 2,
        {"選取": edges(selection), "框": edges(state.get("box")), "精簡": compact, "複製": copy},
    )
    await close_box(chapter)

    # 一般網頁開著「跟隨選取」時照同一套規則放（以前框比剩下的空間高就往上推，蓋住剛選的字）
    await change_tranbox(followSelection=True)
    await page.goto(URLS["web"] + "/road.html")
    web = page.main_frame
    await ready(web)
    rows = [[300, 90, 900, 190], [300, 360, 900, 460], [300, 640, 900, 740]]
    problems = []
    for area in rows:
        word, selection, button = await select_word(web, (0, 0), area)
        state, covered = await open_box(web, (0, 0), selection, button, [f"譯：{word}", "例句的翻譯 2"])
        box = state.get("box")
        if covered or not box or box["top"] < -0.5 or box["bottom"] > 800.5:
            problems.append({"字": word, "選取": edges(selection), "框": edges(box)})
        await close_box(web)
    check("一般網頁開著「跟隨選取」：框在選取的字旁邊、不蓋住它、不超出視窗", not problems, problems)
    await change_tranbox(followSelection=False)

    # B. 一般網頁，框停在「固定位置」（標題列的釘住）：真的會蓋到選取的字才暫時挪開
    async def stored_box():
        """使用者放的位置與要的大小（只存在這台電腦，停下來半秒才寫）。"""
        await asyncio.sleep(1.0)
        raw = await options.evaluate("() => chrome.storage.local.get('Cocogo_tranbox').then((r) => r.Cocogo_tranbox || null)")
        return json.loads(raw) if isinstance(raw, str) else raw

    async def lookup(area, pattern=r"\b[a-z]{5,}\b"):
        """在一般網頁查一個字，回傳 (選取的方框, 框的方框, 途中有沒有蓋到)；框留著。"""
        word, selection, button = await select_word(web, (0, 0), area, pattern)
        state, covered = await open_box(web, (0, 0), selection, button, [f"譯：{word}", "例句的翻譯 2"])
        return selection, state.get("box"), covered

    await page.goto(URLS["web"] + "/road.html")
    await ready(web)
    placed = await stored_box()
    problems, hidden_lines = [], []
    for area in rows:
        selection, box, covered = await lookup(area)
        if covered or not box:
            problems.append({"選取": edges(selection), "框": edges(box)})
        # 文章和視窗一樣寬，框不在那一行的上面或下面就是蓋住了同一行的其他字
        elif box["top"] < selection["bottom"] - 0.5 and box["bottom"] > selection["top"] + 0.5:
            hidden_lines.append({"選取": edges(selection), "框": edges(box)})
        await close_box(web)
    check("一般網頁 1280x800 三個高度的字：框都不蓋住選取", not problems, problems)
    check("同一行後面的字也看得到，查完可以接著讀", not hidden_lines, hidden_lines)
    after = await stored_box()
    check("沒有自己動過框：暫時挪開的位置與大小不會記下來", placed is None and after is None, f"{placed} -> {after}")

    # 視窗變小（例如打開開發人員工具）：框還開著，照同一段字重新擺，一樣不蓋住
    selection, box, _ = await lookup(rows[1])
    await page.set_viewport_size({"width": 1280, "height": 640})
    await asyncio.sleep(0.6)
    selection, state = await web.evaluate(SELECTION_RECT), await web.evaluate(TRANBOX_STATE)
    check(
        "框開著時視窗變矮：框仍不蓋住選取的字，也不超出視窗",
        state["open"] and not covers(state["box"], selection) and state["box"]["bottom"] <= 640.5,
        {"選取": edges(selection), "框": edges(state["box"])},
    )
    await page.set_viewport_size({"width": 1280, "height": 800})
    await close_box(web)

    # 那個字捲到畫面外之後視窗變小（把網頁放大也一樣）：不用避開它了，但標題列不能留在畫面外
    await lookup(rows[1])
    await page.mouse.move(100, 600)
    await page.mouse.wheel(0, 900)

    async def scrolled_away():
        return (await web.evaluate(SELECTION_RECT))["bottom"] < 0

    away = await until(scrolled_away, timeout=5)
    await page.set_viewport_size({"width": 800, "height": 500})
    await asyncio.sleep(0.6)
    box = (await web.evaluate(TRANBOX_STATE))["box"]
    header = await controls(web, "關閉")
    if header:
        await click_at((0, 0), header[0])
    await asyncio.sleep(0.3)
    check(
        "那個字捲到畫面外之後視窗變小：框還整個在畫面裡，按得到「關閉」",
        away
        and 0 <= box["left"]
        and box["right"] <= 800.5
        and 0 <= box["top"]
        and box["bottom"] <= 500.5
        and not (await web.evaluate(TRANBOX_STATE))["open"],
        {"捲出去了": bool(away), "框": edges(box), "關閉": header and edges(header[0])},
    )
    await page.set_viewport_size({"width": 1280, "height": 800})

    # 一句話的框很短：往外拉是想要大一點，記下來的高度不能變成看到的那麼矮，上緣也不能跳走
    async def open_sentence_box():
        await page.goto(URLS["web"] + "/road.html")
        await ready(web)
        line = await web.evaluate(FIND_WORD, [r"\bmiles\b"] + rows[1])
        await page.mouse.click(line["x"], line["y"], click_count=3)
        state, _ = await open_box(web, (0, 0), *await selected(web), ["譯：Paragraph"])
        return state["box"]

    box = await open_sentence_box()
    grab = (box["left"] + box["right"]) / 2, box["bottom"] - 6
    await drag(grab, (grab[0], grab[1] + 60))
    pulled = (await web.evaluate(TRANBOX_STATE))["box"]
    placed = await stored_box() or {}
    check(
        "一句話的框往外拉：記下來的高度比原本要的高，上緣留在原地",
        box["bottom"] - box["top"] < 400 and placed.get("h", 0) > 600 and abs(pulled["top"] - box["top"]) <= 1,
        {"拉之前": edges(box), "拉之後": edges(pulled), "記下來的": placed},
    )
    await close_box(web)
    await options.evaluate("() => chrome.storage.local.remove('Cocogo_tranbox')")

    # 下面還有空間就拖得下去（以前照內容最多時的高度算，常常一動也不動）
    box = await open_sentence_box()
    grab = box["left"] + 200, box["top"] + 26
    await drag(grab, (grab[0], grab[1] + 700))
    lowest = (await web.evaluate(TRANBOX_STATE))["box"]
    check(
        "一句話的框拖得到畫面最下面",
        box["bottom"] < 740 and edges(lowest) == edges({**box, "top": 800 - box["bottom"] + box["top"], "bottom": 800}),
        {"原本": edges(box), "拖到底": edges(lowest)},
    )
    await close_box(web)
    await options.evaluate("() => chrome.storage.local.remove('Cocogo_tranbox')")
    await page.goto(URLS["web"] + "/road.html")
    await ready(web)

    # 使用者自己拖過：停在他放的地方（蓋到字也一樣），之後照舊從那裡開始
    _, box, _ = await lookup(rows[1])
    grab = box["left"] + 200, box["top"] + 26  # 標題列上沒有按鈕的地方
    await page.mouse.move(*grab)
    await page.mouse.down()
    await page.mouse.move(24 + 200, 16 + 26, steps=8)
    await page.mouse.up()
    state = await web.evaluate(TRANBOX_STATE)
    placed = await stored_box() or {}
    check(
        "使用者拖過的框停在他放的地方，位置也記下來",
        edges(state["box"])[:2] == [24, 16] and [round(placed.get(key, -1)) for key in ("x", "y")] == [24, 16],
        f"box={edges(state['box'])} stored={placed}",
    )
    await close_box(web)
    below = [300, 690, 900, 798]  # 他放的位置蓋不到的地方
    _, moved, covered = await lookup(rows[1])
    await close_box(web)
    _, back, _ = await lookup(below)
    check(
        "之後會蓋到字時一樣暫時挪開，沒蓋到時回到使用者放的地方",
        not covered and edges(moved)[:2] != [24, 16] and edges(back)[:2] == [24, 16],
        {"會蓋到": edges(moved), "蓋不到": edges(back)},
    )
    await page.goto(URLS["web"] + "/road.html")
    await ready(web)
    _, box, _ = await lookup(below)
    after = await stored_box()
    check(
        "重新打開網頁：框還是開在使用者放的地方",
        edges(box)[:2] == [24, 16] and after == placed,
        f"box={edges(box)} stored={placed} -> {after}",
    )
    await close_box(web)

    # 在比較小的視窗打開網頁：框縮小才放得下，只有這一頁這樣，不能蓋掉他放好的位置與大小
    await page.set_viewport_size({"width": 700, "height": 460})
    await page.goto(URLS["web"] + "/road.html")
    await ready(web)
    _, small, _ = await lookup([60, 300, 660, 440])
    await close_box(web)
    after = await stored_box()
    await page.set_viewport_size({"width": 1280, "height": 800})
    await page.goto(URLS["web"] + "/road.html")
    await ready(web)
    _, back, _ = await lookup(below)
    check(
        "在小視窗打開過網頁：回到大視窗，框還是原本的位置與大小",
        after == placed and edges(back) == edges(box) and small["bottom"] <= 460.5,
        {"小視窗": edges(small), "回來": edges(back), "原本": edges(box), "記下來的": after},
    )
    await close_box(web)

    # 網頁開著的時候視窗縮小一次再放回來（分割畫面、開開發人員工具）：以前框就一直是縮過的高度
    await options.evaluate("() => chrome.storage.local.remove('Cocogo_tranbox')")
    await page.goto(URLS["web"] + "/road.html")
    await ready(web)
    _, box, _ = await lookup(rows[1])
    await close_box(web)
    for view_height in (300, 800):  # 矮到比查這個字時框的高度還矮，沒恢復才看得出來
        await page.set_viewport_size({"width": 1280, "height": view_height})
        await asyncio.sleep(0.3)
    _, back, _ = await lookup(rows[1])
    check("視窗縮小再放回來：之後查字的框和原本一樣大", box and edges(back) == edges(box), {"原本": edges(box), "回來": edges(back)})
    await close_box(web)

    # 文章靠左、右邊是側欄的網頁（很多新聞網站）：查每一行左邊的字，預設位置的框沒有蓋到那個字，
    # 但蓋住同一行後面的字。沒有自己放過框就讓開；自己放的照他放的
    await web.evaluate("() => Object.assign(document.body.style, { width: '640px', margin: '0 0 0 80px' })")
    starts = [[90, top, 225, top + 100] for top in (90, 360, 640)]
    unused = r"\b(?!quiet|farms|orchards|lights)[a-z]{5,}\b"  # 後面幾段要用還沒查過的字

    def hides_line(box, selection):
        return covers(box, {**selection, "left": 80, "right": 720})

    async def line_problems():
        """查每一行左邊的字，回傳蓋住同一行後面的字的那幾次。"""
        problems = []
        for area in starts:
            selection, box, _ = await lookup(area, unused)
            if not box or selection["right"] > 232 or hides_line(box, selection):
                problems.append({"選取": edges(selection), "框": edges(box)})
            await close_box(web)
        return problems

    problems = await line_problems()
    check("文章靠左的網頁查一行左邊的字：同一行後面的字也看得到", not problems, problems)

    # 讓開、縮矮著的框拉小一次：下次就是拉完的大小（以前高度要拉兩三次），而且只記大小。
    # 以前暫時讓開的地方會變成使用者放的位置，之後也不再讓開同一行
    _, box, _ = await lookup(starts[1], unused)
    corner = box["right"] - 6, box["bottom"] - 6
    await drag(corner, (corner[0] - 60, corner[1] - 90))
    pulled = (await web.evaluate(TRANBOX_STATE))["box"]
    await close_box(web)
    _, again, _ = await lookup(starts[1], unused)
    await close_box(web)
    problems = await line_problems()
    record = await stored_box() or {}
    sizes = [[round(it["right"] - it["left"]), round(it["bottom"] - it["top"])] for it in (box, pulled, again)]
    check(
        "讓開的框拉小一次就記住大小，之後查別行一樣讓開",
        sizes[1] == sizes[2] == [sizes[0][0] - 60, sizes[0][1] - 90] and not problems and "x" not in record,
        {"原本、拉小、下次的大小": sizes, "蓋到": problems, "記下來的": record},
    )

    # 那一行只有幾個字、右邊是空的（短標題、單字清單、段落最後一行）：框留在預設的位置
    await web.evaluate("() => { document.querySelector('#p3').textContent = 'lonely path'; }")
    selection, box, covered = await lookup([70, 74, 232, 700], r"\blonely\b")
    check(
        "那一行右邊沒有字：框不用讓開，留在預設的位置",
        box and edges(box)[:2] == [232, 74] and not covered and box["bottom"] > selection["top"],
        {"選取": edges(selection), "框": edges(box)},
    )
    await close_box(web)

    # 從 2.3.2 以前升級的人自己放好的框（那時存的紀錄沒寫是不是他放的）：照他放的，不會每查一個字就跑掉
    old_record = {"w": 460, "h": 600, "x": 700, "y": 129}
    await options.evaluate("(record) => chrome.storage.local.set({ Cocogo_tranbox: JSON.stringify(record) })", old_record)
    await page.goto(URLS["web"] + "/road.html")
    await ready(web)
    await web.evaluate("() => Object.assign(document.body.style, { width: '640px', margin: '0 0 0 80px' })")
    places = []
    for area in starts:
        _, box, _ = await lookup(area, unused)
        places.append(edges(box)[:2])
        await close_box(web)
    check("舊版自己放好的框：升級後還是開在那裡", places == [[700, 129]] * 3, places)

    _, box, _ = await lookup(starts[1], unused)
    grab = box["left"] + 200, box["top"] + 26
    await page.mouse.move(*grab)
    await page.mouse.down()
    await page.mouse.move(240 + 200, 100 + 26, steps=8)
    await page.mouse.up()
    await close_box(web)
    selection, box, covered = await lookup(starts[1], unused)
    check(
        "自己把框放在那裡之後：沒蓋到選取的字就停在他放的地方",
        edges(box)[:2] == [240, 100] and not covered and hides_line(box, selection),
        {"選取": edges(selection), "框": edges(box)},
    )
    await close_box(web)

    # 在大視窗把框拉得很寬（只拉過大小，沒有自己放過），之後視窗變窄：框要整個在畫面裡，右上角的「關閉」才按得到
    mine = await stored_box()
    await options.evaluate(
        "(record) => chrome.storage.local.set({ Cocogo_tranbox: JSON.stringify(record) })",
        {"w": 1000, "h": 600, "own": False},
    )
    await page.set_viewport_size({"width": 900, "height": 800})
    await page.goto(URLS["web"] + "/road.html")
    await ready(web)
    _, box, covered = await lookup([20, 100, 880, 300], unused)
    close = (await controls(web, "關閉"))[:1]
    check(
        "框在大視窗拉寬過，換到比較窄的視窗：整個在畫面裡，按得到「關閉」",
        box and box["left"] >= -0.5 and box["right"] <= 900.5 and not covered
        and len(close) == 1 and close[0]["right"] <= 900,
        {"框": edges(box), "關閉": close},
    )
    await close_box(web)
    await page.set_viewport_size({"width": 1280, "height": 800})
    await options.evaluate("(record) => chrome.storage.local.set({ Cocogo_tranbox: JSON.stringify(record) })", mine)

    # C. 書頁最後一行的字：翻譯按鈕整顆看得到、按得到（以前掉到書頁下面，只看得到 2px）
    chapter, _ = await open_reader()
    await page.evaluate("window.gotoPage(1)")
    place = await (await chapter.frame_element()).bounding_box()
    origin = place["x"], place["y"]
    last = await chapter.evaluate(LAST_LINE, [width, 1])

    def button_problem(button, lines, area):
        """按鈕有沒有超出看得到的範圍（左、上、右、下），或蓋到選取的字；都沒有時是空字串。"""
        if not button:
            return "沒有按鈕"
        left, top, right, bottom = area
        if (
            button["left"] < left - 0.5
            or button["top"] < top - 0.5
            or button["right"] > right + 0.5
            or button["bottom"] > bottom + 0.5
        ):
            return f"超出 {area}：{edges(button)}"
        return "" if not any(covers(button, line) for line in lines) else f"蓋到選取的字：{edges(button)}"

    this_page = (width, 0, 2 * width, height)
    word, selection, button = await select_word(
        chapter, origin, [width, last["top"] - 3, 2 * width, last["bottom"] + 3]
    )
    problem = button_problem(button, [selection], this_page) if word else "找不到字"
    state, covered = await open_box(chapter, origin, selection, button, [f"譯：{word}"])
    check(
        "書頁高 660、最後一行的字：翻譯按鈕整顆看得到、不蓋住那個字",
        last["bottom"] > height - 24 and not problem,
        {"最後一行": edges(last), "字": word, "問題": problem},
    )
    check("用滑鼠按得到，翻譯框打開也不蓋住那個字", state.get("open") and not covered, edges(state.get("box")))
    await close_box(chapter)

    # 從上面兩行拖曳到最後一行：按鈕在最後一行的右邊，滑鼠旁邊
    middle = (last["top"] + last["bottom"]) / 2
    line_height = last["bottom"] - last["top"]
    end = origin[0] + last["right"] - 20, origin[1] + middle
    await page.mouse.move(origin[0] + last["left"] + 200, end[1] - 2 * line_height)
    await page.mouse.down()
    await page.mouse.move(*end, steps=10)
    await page.mouse.up()
    selection, button = await selected(chapter)
    lines = await chapter.evaluate(SELECTION_LINES)
    problem = button_problem(button, lines, this_page)
    distance = max(abs(button[edge] + origin[axis] - end[axis]) for axis, edge in enumerate(("left", "top"))) if button else None
    state, _ = await open_box(chapter, origin, selection, button, ["譯："])
    check(
        "選了好幾行、結尾在最後一行：按鈕在滑鼠旁邊，整顆看得到、不蓋住選取、按得到",
        not problem and distance is not None and distance < 60 and state.get("open"),
        {"問題": problem, "離滑鼠": distance, "框": edges(state.get("box"))},
    )
    await close_box(chapter)

    # 一般網頁捲動過、選的字在畫面最下面一行
    await page.goto(URLS["web"] + "/road.html")
    await ready(web)
    await web.evaluate(
        """() => {
          const range = document.createRange();
          range.selectNodeContents(document.querySelector("#p40"));
          scrollBy(0, range.getClientRects()[0].bottom - innerHeight + 3);
        }"""
    )
    word, selection, button = await select_word(web, (0, 0), [300, 770, 900, 800])
    problem = button_problem(button, [selection], (0, 0, 1280, 800)) if word else "找不到字"
    state, _ = await open_box(web, (0, 0), selection, button, [f"譯：{word}"])
    check(
        "一般網頁畫面最下面一行的字：翻譯按鈕一樣整顆看得到、按得到",
        not problem and state.get("open"),
        {"字": word, "選取": edges(selection), "問題": problem},
    )
    await close_box(web)

    # 從上面拖到這一行：按鈕收進畫面時不能剛好收到滑鼠底下，
    # 不然原地再點一下（想取消選取）會變成把整段送出去翻譯
    last = await web.evaluate(
        """() => {
          const range = document.createRange();
          range.selectNodeContents(document.querySelector("#p40"));
          const { left, top, bottom } = range.getClientRects()[0];
          return { left, middle: (top + bottom) / 2 };
        }"""
    )
    end = last["left"] + 500, last["middle"]
    await page.mouse.move(last["left"] + 200, end[1] - 60)
    await page.mouse.down()
    await page.mouse.move(*end, steps=10)
    await page.mouse.up()
    _, button = await selected(web)
    sent = len(mock("/__log"))
    beside = button and (button["left"] - end[0] >= 8 or end[0] - button["right"] >= 8 or end[1] - button["bottom"] >= 8)
    await page.mouse.down()
    await page.mouse.up()
    await asyncio.sleep(0.8)
    check(
        "拖到畫面最下面一行：翻譯按鈕在滑鼠旁邊，原地再點一下不會送出翻譯",
        beside and not (await web.evaluate(TRANBOX_STATE))["open"] and len(mock("/__log")) == sent,
        {"滑鼠": [round(value) for value in end], "按鈕": edges(button), "多送": len(mock("/__log")) - sent},
    )

    # 連點兩下翻譯按鈕：框開在字的下面，第二下剛好落在標題列的按鈕上。
    # 框本來就開著、換查下一個字時也一樣（那時標題列早就在畫面上了）
    toggles = ("鎖定", "固定位置", "精簡模式")
    for name, first in (("連點兩下翻譯按鈕", None), ("框開著時換查下一個字、連點兩下", [300, 300, 900, 360])):
        await options.evaluate("() => chrome.storage.local.remove('Cocogo_tranbox')")
        await page.goto(URLS["web"] + "/road.html")
        await ready(web)
        if first:
            await lookup(first, unused)
            await asyncio.sleep(0.6)
        word, selection, button = await select_word(web, (0, 0), [880, 90, 1060, 190])
        spot = button["left"] + 5, button["bottom"] - 4  # 標題列兩顆按鈕之間有縫，不按在正中間
        await page.mouse.click(*spot, click_count=2, delay=60)

        async def opened_box():
            state = await web.evaluate(TRANBOX_STATE)
            return state["open"] and f"譯：{word}" in state["text"]

        stays = await until(opened_box, timeout=5)
        await asyncio.sleep(0.3)
        items = await web.evaluate(BOX_CONTROLS)
        under = [item["name"] for item in items if item["left"] <= spot[0] <= item["right"] and item["top"] <= spot[1] <= item["bottom"]]
        pressed = [item["pressed"] for toggle in toggles for item in items if item["name"].startswith(toggle)]
        check(
            f"{name}：框留著，第二下底下的標題列按鈕沒有被按到",
            stays and (await web.evaluate(TRANBOX_STATE))["open"] and len(under) == 1 and pressed == ["true", "true", "false"],
            {"字": word, "底下的按鈕": under, "鎖定、固定、精簡": pressed},
        )
        await close_box(web)

    # D. AI 字典分頁也能收藏，收的和預設字典是同一個字（還原成原形的字）；選一句話時沒有收藏按鈕
    await use_dictionaries("ok")
    await page.goto(URLS["web"] + "/road.html")
    await ready(web)
    word, selection, button = await select_word(web, (0, 0), rows[0], r"\bmiles\b")
    await open_box(web, (0, 0), selection, button, [f"譯：{word}", "例句的翻譯 2"])
    in_default = await controls(web, "收藏")
    ai_tab = await controls(web, "AI 字典")
    if ai_tab:
        await click_at((0, 0), ai_tab[0])
    in_ai = await wait_controls(web, "收藏")
    check("AI 字典分頁也有收藏按鈕，和預設字典一樣只有一顆", len(in_default) == 1 and len(in_ai) == 1, [in_default, in_ai])
    if in_ai:
        await click_at((0, 0), in_ai[0])
    saved_in_ai = await wait_controls(web, "已收藏")
    await click_at((0, 0), (await controls(web, "預設字典"))[0])
    saved_in_default = await wait_controls(web, "已收藏")
    await options.goto(f"chrome-extension://{env['ext_id']}/options.html#/words")

    async def listed():
        return "1. mile" in (await options.inner_text("body")).splitlines()

    check(
        "按了就收藏：兩個分頁都顯示已收藏，收藏詞彙裡找得到字典還原成的原形",
        word == "miles" and len(saved_in_ai) == 1 and len(saved_in_default) == 1 and await until(listed, timeout=5),
        {"字": word, "AI 字典": saved_in_ai, "預設字典": saved_in_default},
    )
    fetches = await worker.evaluate("self.__dictionary.fetches")
    check("收藏、切換分頁都沒有多查一次", fetches == [["dict", "miles"], ["suggest", "miles"]], fetches)
    # 停在 AI 字典接著查下一個字：預設字典還沒查過，不知道原形，收的是選到的 hills。
    # 看過預設字典（還原成 hill）之後還是同一個字：愛心是滿的，不會多收一筆，按一下就取消
    async def saved_words():
        raw = await options.evaluate("() => chrome.storage.local.get('Cocogo_words').then((r) => r.Cocogo_words || {})")
        return sorted(json.loads(raw) if isinstance(raw, str) else raw)

    async def press_control(name, then):
        """按一下名稱以 name 開頭的按鈕或分頁，回傳 then 出現了幾個；沒有可以按的是 0。"""
        found = await controls(web, name)
        if not found:
            return 0
        await click_at((0, 0), found[0])
        return len(await wait_controls(web, then))

    await press_control("AI 字典", "已收藏")
    word, selection, button = await select_word(web, (0, 0), [150] + rows[0][1:], r"\bhills\b")
    await open_box(web, (0, 0), selection, button, [f"譯：{word}"])
    steps = [await press_control("收藏", "已收藏"), await saved_words()]
    await click_at((0, 0), (await controls(web, "預設字典"))[0])

    async def base_form():
        return "Example 2 with hills" in (await web.evaluate(TRANBOX_STATE))["text"]

    steps += [bool(await until(base_form, timeout=5)), len(await controls(web, "已收藏"))]
    steps += [await press_control("AI 字典", "已收藏"), await press_control("已收藏", "收藏"), await saved_words()]
    check(
        "在 AI 字典收藏、看過預設字典再回來：還是已收藏，清單裡只有一筆，按一下就取消",
        steps == [1, ["hills", "mile"], True, 1, 1, 1, ["mile"]],
        steps,
    )
    await close_box(web)
    line = await web.evaluate(FIND_WORD, [r"\bmiles\b"] + rows[0])
    await page.mouse.click(line["x"], line["y"], click_count=3)
    selection, button = await selected(web)
    state, _ = await open_box(web, (0, 0), selection, button, ["譯：Paragraph"])
    in_sentence = await controls(web, "收藏")
    check(
        "選一句話：有 AI 字典，沒有收藏按鈕",
        len(await controls(web, "AI 字典")) == 1 and not in_sentence,
        {"框": edges(state.get("box")), "收藏": in_sentence},
    )
    await close_box(web)

    # E. 字典連不上：說是哪一個字典、有「重試」；附帶的英文建議只用一行字帶過，不疊成兩個紅框
    await use_dictionaries("down")
    await page.goto(URLS["web"] + "/road.html")
    await ready(web)
    word, selection, button = await select_word(web, (0, 0), rows[0], r"\borchards\b")
    state, _ = await open_box(web, (0, 0), selection, button, [f"譯：{word}", "查詢失敗。", "英文建議查詢失敗。"])
    alerts = await web.evaluate(BOX_ALERTS)
    retry = await controls(web, "重試")
    check(
        "字典連不上：說是哪一個字典、有重試，只有一個紅框",
        alerts == ["Bing 字典查詢失敗。"] and len(retry) == 1 and "英文建議查詢失敗。" in state["text"],
        {"紅框": alerts, "重試": retry, "框": state.get("text", "")[-120:]},
    )
    looked_up = "self.__dictionary.fetches.map(([kind]) => kind)"
    before = await worker.evaluate(looked_up)
    if retry:
        await click_at((0, 0), retry[0])
    again = await wait_controls(web, "重試", after_gone=True) if retry else []
    still_down = await worker.evaluate(looked_up)
    await worker.evaluate("() => { self.__dictionary.mode = 'ok'; }")
    if again:
        await click_at((0, 0), again[0])

    async def shown():
        state = await web.evaluate(TRANBOX_STATE)
        return "第一個解釋" in state["text"] and not await controls(web, "重試")

    check(
        "按一次重試只多查一次，連得上之後就換成字典內容",
        before == ["dict", "suggest"]
        and still_down == before + ["dict"]
        and await until(shown, timeout=5)
        and await worker.evaluate(looked_up) == still_down + ["dict"],
        {"之前": before, "還連不上時按": still_down, "最後": await worker.evaluate(looked_up)},
    )
    await close_box(web)
    # F. 金鑰不對：說明下面直接放「打開 API 設定」，按了打開出錯的那個服務（網頁自己按沒有用）；
    #    改好金鑰回到原本的網頁，開著的框已經翻好。額度用完要去服務商網站儲值，兩種按鈕都不放
    await use_dictionaries("ok")
    mock("/__mode?m=http401")
    await page.goto(URLS["web"] + "/road.html")
    await ready(web)
    word, selection, button = await select_word(web, (0, 0), rows[0], r"\bquiet\b")
    await open_box(web, (0, 0), selection, button, ["HTTP 401"])
    alerts = await web.evaluate(BOX_ALERTS)
    open_setting = await controls(web, "打開 API 設定")
    check(
        "金鑰不對：說明下面是「打開 API 設定」，沒有重試",
        len(alerts) == 1 and "金鑰不正確" in alerts[0] and len(open_setting) == 1 and not await controls(web, "重試"),
        {"紅框": alerts, "打開 API 設定": open_setting},
    )

    async def press_and_follow(press, timeout=8):
        """按下去，回傳新打開的分頁（沒有就是 None）。"""
        known = list(context.pages)

        async def opened():
            return next((tab for tab in context.pages if tab not in known), None)

        await press()
        tab = await until(opened, timeout=timeout)
        if tab:
            await tab.wait_for_load_state()
        return tab

    forged = await press_and_follow(lambda: web.evaluate(PRESS_BY_SCRIPT, "打開 API 設定"), timeout=3)
    tab = await press_and_follow(lambda: click_at((0, 0), open_setting[0])) if open_setting else None

    async def openai_chosen():
        return tab and await tab.locator('[data-api-slug="OpenAI"] .Mui-selected').count() == 1

    check(
        "真的用滑鼠按才會打開設定頁，而且已經選好 OpenAI；網頁自己按打不開",
        not forged and tab and tab.url.endswith("/options.html#/apis?api=OpenAI") and await until(openai_chosen, timeout=5),
        {"網頁自己按": forged and forged.url, "滑鼠": tab and tab.url},
    )
    mock("/__mode?m=ok")
    if tab:
        key = tab.locator('[name="key"]')
        await key.click()  # 金鑰平常遮起來、不能改，點進去才能打字
        await key.fill("sk-e2e-replaced-key")
        await tab.get_by_role("button", name="儲存", exact=True).click()

    async def translated():
        return f"譯：{word}" in (await web.evaluate(TRANBOX_STATE))["text"]

    check(
        "改好金鑰，原本網頁開著的框自己翻好，不用重新選字",
        await until(translated, timeout=5) and not await web.evaluate(BOX_ALERTS),
        (await web.evaluate(TRANBOX_STATE))["text"][:200],
    )
    if tab:
        await tab.close()
    await page.bring_to_front()
    await close_box(web)

    mock("/__mode?m=quota429")
    word, selection, button = await select_word(web, (0, 0), rows[0], r"\bfarms\b")
    state, _ = await open_box(web, (0, 0), selection, button, ["HTTP 429"])
    offered = await controls(web, "重試") + await controls(web, "打開 API 設定")
    check(
        "額度用完：說要去儲值，沒有重試也沒有「打開 API 設定」",
        "帳號額度用完" in state.get("text", "") and not offered,
        {"框": state.get("text", "")[:200], "按鈕": offered},
    )
    await close_box(web)

    # 設定頁的測試區用同一個元件：一樣按得開，開在新分頁，打好的字還在
    mock("/__mode?m=http401")
    await options.bring_to_front()
    await options.goto(f"chrome-extension://{env['ext_id']}/options.html#/playground")
    field = options.locator("textarea").first
    await field.fill("A quiet farm by the river.")
    await field.press("Control+Enter")
    # 一句話同時送翻譯和 AI 字典，兩邊都失敗時各有一顆
    in_playground = options.get_by_role("button", name="打開 API 設定").first
    try:
        tab = await press_and_follow(lambda: in_playground.click(timeout=10000))
    except Exception:  # 按鈕沒出現：下面的檢查會說明
        tab = None
    check(
        "設定頁的測試區：按「打開 API 設定」開新分頁，打好的字還在",
        tab and tab.url.endswith("/options.html#/apis?api=OpenAI") and await field.input_value() == "A quiet farm by the river.",
        {"打開": tab and tab.url, "有按鈕": await in_playground.count(), "測試區": options.url},
    )
    if tab:
        await tab.close()
    mock("/__mode?m=ok")

    check("頁面沒有 JS 錯誤", not env["errors"], env["errors"])
    await context.close()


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
    put = await put_rule(worker, KOBO_ORIGIN, {"transOnlyRevert": "true"})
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

# 打開 Cocogo 的字幕選單讀最下面那一行（例如「字幕已就緒」），再關上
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
    check("字幕選單寫「字幕已就緒」，不是「等待字幕中」", status == "字幕已就緒", status)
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
    check("換影片後字幕選單也寫「字幕已就緒」", status == "字幕已就緒", status)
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


# 網頁裡的 Cocogo 面板與懸浮球各在哪裡：[左, 上, 右, 下]，頂層視窗的座標，沒有的是 null。
# 開關用 input 的 name 找，「翻譯」那一個沒有 name，是面板裡的第一個。
# settingsOnTop：「設定」按鈕中間那一點，最上層是不是它自己（被蓋住、捲到看不見就按不到）
PANEL_LAYOUT = """() => {
  const edges = (el) => {
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    return [rect.left, rect.top, rect.right, rect.bottom];
  };
  const root = document.querySelector("#cocogo-popup")?.shadowRoot;
  const panel = root?.querySelector('[role="dialog"]');
  const switches = {};
  panel?.querySelectorAll('input[type="checkbox"]').forEach((el, index) => {
    switches[index ? el.name : "transOpen"] = { edges: edges(el.closest("label")), checked: el.checked };
  });
  const settings = panel && Array.from(panel.querySelectorAll("button")).find((el) => el.textContent.trim() === "設定");
  const spot = edges(settings);
  const menu = root?.querySelector('[role="listbox"]')?.closest(".MuiPaper-root");
  return {
    viewport: [0, 0, innerWidth, innerHeight],
    ball: edges(document.querySelector("#cocogo-fab")?.shadowRoot?.querySelector("button")),
    panel: edges(panel),
    switches,
    settings: spot,
    settingsOnTop: !!spot && settings.contains(root.elementFromPoint((spot[0] + spot[2]) / 2, (spot[1] + spot[3]) / 2)),
    serviceField: edges(panel?.querySelector('input[name="apiSlug"]')?.closest(".MuiInputBase-root")),
    menu: edges(menu),
  };
}"""

# 從現在起，每個畫面看一次面板的左上角，位置變了就記下來：跳走又跳回來的，事後量座標看不出來
WATCH_PANEL = """() => {
  window.__panelSpots = [];
  const look = () => {
    const panel = document.querySelector("#cocogo-popup")?.shadowRoot?.querySelector('[role="dialog"]');
    if (panel) {
      const { left, top } = panel.getBoundingClientRect();
      const last = window.__panelSpots.at(-1);
      if (!last || Math.abs(last[0] - left) > 1 || Math.abs(last[1] - top) > 1) window.__panelSpots.push([left, top]);
    }
    requestAnimationFrame(look);
  };
  look();
}"""

NO_PANEL_MESSAGE = """() => !document.querySelector("#cocogo-popup")?.shadowRoot?.querySelector(".MuiAlert-root")"""

BALL_KEY = "Cocogo_fab"  # 懸浮球的位置與設定（src/config/storage.js 的 STOKEY_FAB）


async def press_switch(page, name):
    """用滑鼠按網頁面板上的開關，等它切換；回傳有沒有切換。"""
    await next_frame(page)
    before = (await page.evaluate(PANEL_LAYOUT))["switches"][name]
    left, top, right, bottom = before["edges"]
    await page.mouse.click((left + right) / 2, (top + bottom) / 2)

    async def switched():
        return (await page.evaluate(PANEL_LAYOUT))["switches"][name]["checked"] != before["checked"]

    return bool(await until(switched, timeout=4, interval=0.1))


async def scenario_page_panel(playwright, opts):
    """第 24 組：網頁裡的 Cocogo 面板與懸浮球。全部用真的滑鼠與鍵盤操作，座標從畫面上量。"""
    print("24. 網頁裡的 Cocogo 面板：開在懸浮球旁邊、按了不會跳走、選單貼著欄位、「設定」按得到；仿 Kobo 點書頁就收起來")

    def consented(setting):
        # 問過要不要使用第三方服務的狀態：還沒回答時，設定頁一打開就是那個問題，後面的選項按不到
        setting["thirdPartyConsent"] = "granted"

    env = await start(playwright, opts, "ok", False, patch=consented)
    page, worker, context = env["page"], env["worker"], env["context"]

    def inside(rect, frame):
        return bool(rect) and all(a >= b - 0.5 for a, b in zip(rect[:2], frame[:2])) and all(
            a <= b + 0.5 for a, b in zip(rect[2:], frame[2:])
        )

    def beside_ball(state):
        """面板在球的左邊或右邊，中間留一點空隙。球要整顆伸出來時量（滑鼠還停在上面）。"""
        panel, ball = state["panel"], state["ball"]
        return bool(panel and ball) and 0 <= max(panel[0] - ball[2], ball[0] - panel[2]) < 24

    def center(rect):
        return (rect[0] + rect[2]) / 2, (rect[1] + rect[3]) / 2

    def same_spot(a, b):
        return bool(a and b) and abs(a[0] - b[0]) <= 1 and abs(a[1] - b[1]) <= 1

    async def panel_is(tab, expected, timeout=8):
        """等面板打開（True）或收起來（False）；回傳那時候的版面，等不到就回傳當時的樣子。"""

        async def probe():
            state = await tab.evaluate(PANEL_LAYOUT)
            return state if bool(state["panel"]) == expected else None

        return (await until(probe, timeout=timeout, interval=0.1)) or await tab.evaluate(PANEL_LAYOUT)

    async def hover_ball(tab):
        """滑鼠移到懸浮球露出來的那一半，等它整顆伸出來；回傳滑鼠的位置。"""
        state = await tab.evaluate(PANEL_LAYOUT)
        ball, view = state["ball"], state["viewport"]
        spot = center([max(ball[0], 0), max(ball[1], 0), min(ball[2], view[2]), min(ball[3], view[3])])
        await tab.mouse.move(*spot)
        await asyncio.sleep(0.3)
        return spot

    async def drag(tab, start_at, end_at):
        await tab.mouse.move(*start_at)
        await tab.mouse.down()
        await tab.mouse.move(*end_at, steps=10)
        await tab.mouse.up()

    async def stored_ball():
        """存起來的懸浮球位置與設定；從背景頁讀，設定頁關著也讀得到。"""
        raw = await worker.evaluate("(key) => chrome.storage.local.get(key).then((r) => r[key] || null)", BALL_KEY)
        return json.loads(raw) if isinstance(raw, str) else raw

    # --- 一般網頁：打開面板 ---
    wide = {"width": 1280, "height": 800}
    await page.set_viewport_size(wide)
    await page.goto(URLS["web"])
    await asyncio.sleep(1.0)  # 等內容腳本啟動
    await page.evaluate(WATCH_PANEL)
    x, y = await hover_ball(page)
    await page.mouse.down()
    await page.mouse.move(x + 3, y + 3)
    await page.mouse.up()
    state = await panel_is(page, True)
    check("按懸浮球時手抖了 3px，面板照樣打開", bool(state["panel"]), state)
    check(
        "面板開在懸浮球旁邊，沒有蓋住球，整個在視窗內",
        beside_ball(state) and inside(state["panel"], state["viewport"]),
        {key: state[key] for key in ("ball", "panel", "viewport")},
    )

    # --- 按開關：以前翻譯完面板會跳走，路上跳出來的說明還會蓋住「隱藏原文」 ---
    turned_on = await press_switch(page, "transOpen")
    await settled_paragraphs(page)
    switches = (await page.evaluate(PANEL_LAYOUT))["switches"]
    (from_x, from_y), (to_x, to_y) = (center(switches[name]["edges"]) for name in ("transOpen", "transOnly"))
    await page.mouse.move(from_x, from_y)
    for step in range(1, 41):  # 約 0.8 秒，一般人移動滑鼠的速度
        await page.mouse.move(from_x + (to_x - from_x) * step / 40, from_y + (to_y - from_y) * step / 40)
        await asyncio.sleep(0.02)
    await page.mouse.down()
    await page.mouse.up()

    async def originals_hidden():
        return (await page.evaluate(PANEL_LAYOUT))["switches"]["transOnly"]["checked"]

    check(
        "滑鼠慢慢從「翻譯」移到「隱藏原文」再按，開關有切換（路上的說明沒有擋住）",
        turned_on and bool(await until(originals_hidden, timeout=4, interval=0.1)),
        turned_on,
    )
    await asyncio.sleep(0.5)  # 面板要是跳走了，這時候看得出來
    spots = await page.evaluate("window.__panelSpots")
    check("從打開的第一個畫面到按完開關，面板都沒有移動", len(spots) == 1, spots)

    # --- 面板拖到右邊：下拉選單跟著欄位走；關掉再打開還在原地 ---
    left, top = spots[0]
    await drag(page, (left + 200, top + 20), (left + 960, top - 20))
    dragged = await page.evaluate(PANEL_LAYOUT)
    await page.mouse.click(*center(dragged["serviceField"]))

    async def menu_open():
        return (await page.evaluate(PANEL_LAYOUT))["menu"]

    await until(menu_open, timeout=4, interval=0.1)
    await asyncio.sleep(0.4)  # 選單展開的動畫
    state = await page.evaluate(PANEL_LAYOUT)
    field, menu = state["serviceField"], state["menu"]
    check(
        "面板拖到右邊後打開「翻譯服務」：選單和欄位左右重疊，整個在視窗內",
        bool(menu)
        and field[0] > left + 500
        and menu[0] < field[2]
        and menu[2] > field[0]
        and inside(menu, state["viewport"]),
        {"欄位": field, "選單": menu},
    )
    await page.mouse.click(300, 400)  # 面板與選單外面的網頁
    await asyncio.sleep(0.6)
    state = await page.evaluate(PANEL_LAYOUT)
    check(
        "點選單外面只關選單，面板還在",
        not state["menu"] and bool(state["panel"]),
        {"選單": state["menu"], "面板": state["panel"]},
    )
    if state["panel"]:
        await page.keyboard.press("Escape")
    closed = await panel_is(page, False, timeout=3)
    await page.mouse.click(*(await hover_ball(page)))
    reopened = await panel_is(page, True)
    check(
        "把面板關掉再打開，還在剛才拖過去的地方",
        not closed["panel"] and same_spot(dragged["panel"], reopened["panel"]),
        {"拖到": dragged["panel"], "關掉": closed["panel"], "再打開": reopened["panel"]},
    )
    await page.keyboard.press("Escape")
    await panel_is(page, False, timeout=3)

    # --- 拖動懸浮球：不算點擊；只有這樣才會換位置 ---
    x, y = await hover_ball(page)
    before = (await page.evaluate(PANEL_LAYOUT))["ball"]
    await drag(page, (x, y), (x, y + 100))
    await asyncio.sleep(0.6)  # 面板要是打開了，這時候看得出來
    state = await page.evaluate(PANEL_LAYOUT)
    check(
        "按住懸浮球拖動 100px：球跟著移動，面板沒有打開",
        abs(state["ball"][1] - before[1] - 100) <= 2 and not state["panel"],
        {"原本": before, "拖動之後": state["ball"], "面板": state["panel"]},
    )
    await drag(page, await hover_ball(page), (wide["width"] - 10, 300))
    await page.mouse.move(640, 700)
    await asyncio.sleep(0.8)  # 等球縮回一半、位置寫進 storage
    home, saved = (await page.evaluate(PANEL_LAYOUT))["ball"], await stored_ball()

    async def ball_in(size):
        """用指定大小的視窗另外開一頁，回傳懸浮球在哪裡。"""
        tab = await context.new_page()
        await tab.set_viewport_size(size)
        await tab.goto(URLS["web"])
        await asyncio.sleep(1.5)
        ball = (await tab.evaluate(PANEL_LAYOUT))["ball"]
        await tab.close()
        return ball

    small = await ball_in({"width": 520, "height": 600})
    again = await ball_in(wide)
    check(
        "懸浮球拖到右邊後用小視窗開一頁：一樣貼著右邊；回到大視窗還在原來的位置，存起來的位置沒有變",
        home[0] < wide["width"] < home[2]
        and bool(small)
        and small[0] < 520 < small[2]
        and same_spot(home, again)
        and bool(saved)
        and await stored_ball() == saved,
        {"大視窗": home, "小視窗": small, "回到大視窗": again, "原本存的": saved, "現在存的": await stored_ball()},
    )
    # 設定頁在拖動之前就開著：改別的懸浮球設定，不能把位置蓋回舊的
    options = find_options_page(context)
    await options.locator('.MuiInputBase-root:has(input[name="isHide"]) [role="combobox"]').click()
    await options.get_by_role("option", name="隱藏", exact=True).click()

    async def ball_hidden():
        stored = await stored_ball()
        return stored if stored and stored.get("isHide") else None

    hidden = await until(ball_hidden, timeout=6) or {}
    check(
        "在設定頁隱藏浮動按鈕：之前拖過去的位置還留著",
        {**hidden, "isHide": None} == {**(saved or {}), "isHide": None} and hidden.get("isHide") is True,
        {"拖動之後": saved, "隱藏之後": hidden},
    )
    await options.locator('.MuiInputBase-root:has(input[name="isHide"]) [role="combobox"]').click()
    await options.get_by_role("option", name="顯示", exact=True).click()
    await asyncio.sleep(0.5)

    # --- 很矮的視窗：以前「設定」在畫面外面，也捲不到 ---
    await options.close()
    await page.set_viewport_size({"width": 1280, "height": 480})
    await page.reload()
    await asyncio.sleep(1.0)
    await page.mouse.click(*(await hover_ball(page)))
    state = await panel_is(page, True)
    whole = inside(state["settings"], state["viewport"]) and state["settingsOnTop"]
    if whole:
        await page.mouse.click(*center(state["settings"]))

    async def settings_page():
        return find_options_page(context)

    check(
        "視窗只有 480px 高：「設定」整顆在畫面內，按下去打開設定頁",
        beside_ball(state) and whole and bool(await until(settings_page, timeout=6)),
        {key: state[key] for key in ("ball", "panel", "settings", "settingsOnTop", "viewport")},
    )
    check("一般網頁沒有 JS 錯誤", not env["errors"], env["errors"])

    # --- 仿 Kobo：譯文把章節撐長之後，擴充功能會請閱讀器重新量（送一次 resize），以前面板會跟著跳走 ---
    shell = pages.paged_shell(pages.text_chapter(14, marked_heading=True))

    async def serve_shell(route):
        await route.fulfill(status=200, content_type="text/html; charset=utf-8", body=shell)

    await context.route(KOBO_ORIGIN + "/**", serve_shell)
    await page.set_viewport_size({"width": 1440, "height": 700})
    await page.goto(KOBO_ORIGIN + "/read/panel")
    await page.wait_for_function("window.reader && window.reader.ready")
    await asyncio.sleep(1.5)  # 等外殼與章節的內容腳本啟動
    chapter = next(frame for frame in page.frames if frame != page.main_frame)
    await page.evaluate(WATCH_PANEL)
    await page.mouse.click(*(await hover_ball(page)))
    opened = await panel_is(page, True)
    turned_on = await press_switch(page, "transOpen")

    async def relaid_out():
        reader = await page.evaluate("window.reader")
        return reader if reader["relayouts"] and not reader["pendingRelayout"] else None

    reader = await until(relaid_out, timeout=12)
    hidden = await press_switch(page, "transOnly")
    await asyncio.sleep(1.5)  # 換成只顯示譯文之後，閱讀器可能再重排一次
    state = await page.evaluate(PANEL_LAYOUT)
    spots = await page.evaluate("window.__panelSpots")
    check(
        "仿 Kobo 按「翻譯」「隱藏原文」、等閱讀器重排完：面板一直在懸浮球旁邊，沒有移動",
        beside_ball(opened) and turned_on and hidden and bool(reader) and len(spots) == 1,
        {"球": opened["ball"], "面板": opened["panel"], "每次移動": spots, "閱讀器": reader},
    )
    check(
        "視窗 1440×700、按過「隱藏原文」：「設定」整顆在畫面內，沒有被蓋住",
        inside(state["settings"], state["viewport"]) and state["settingsOnTop"],
        {key: state[key] for key in ("panel", "settings", "settingsOnTop", "viewport")},
    )

    # --- 仿 Kobo：書的內文在章節 iframe 裡，那裡的點擊與按鍵以前關不掉面板 ---
    await chapter.evaluate(
        "() => { window.__clicks = 0; document.addEventListener('click', () => { window.__clicks += 1; }); }"
    )
    word = await chapter.evaluate(FIND_WORD, ["[a-z]{5,}", 60, 20, 560, 380])
    frame_box = await (await chapter.frame_element()).bounding_box()
    on_page = (frame_box["x"] + word["x"], frame_box["y"] + word["y"])
    await page.mouse.click(*on_page)
    closed = await panel_is(page, False, timeout=3)
    clicks = await chapter.evaluate("window.__clicks")
    check(
        "在書頁上點一下，面板就收起來；閱讀器照樣收到這一下點擊",
        not closed["panel"] and clicks == 1,
        {"面板": closed["panel"], "章節收到的點擊": clicks},
    )
    await send_action(worker, KOBO_ORIGIN, "toggle_popup")
    opened = await panel_is(page, True)
    await page.keyboard.press("Escape")
    closed = await panel_is(page, False, timeout=3)
    check(
        "剛點過書頁（鍵盤焦點在章節裡）時按 Esc，面板也收得起來",
        bool(opened["panel"]) and not closed["panel"],
        {"打開": opened["panel"], "按 Esc 之後": closed["panel"]},
    )

    # 翻譯框開在章節裡、面板也開著：Esc 一次只關一個，先關翻譯框
    async def both():
        """（翻譯框開著嗎, 面板開著嗎）"""
        box, panel = await chapter.evaluate(TRANBOX_STATE), await page.evaluate(PANEL_LAYOUT)
        return bool(box["open"]), bool(panel["panel"])

    async def both_are(expected):
        async def probe():
            return await both() == expected

        await until(probe, timeout=6, interval=0.1)
        await asyncio.sleep(0.4)  # 多關了一個的話，這時候看得出來
        return await both()

    async def translate_button():
        return (await chapter.evaluate(TRANBOX_STATE))["button"]

    await page.mouse.dblclick(*on_page)
    button = await until(translate_button, timeout=5)
    await send_action(worker, KOBO_ORIGIN, "toggle_popup")
    await panel_is(page, True)
    steps = []
    if button:
        await page.mouse.click(
            frame_box["x"] + (button["left"] + button["right"]) / 2,
            frame_box["y"] + (button["top"] + button["bottom"]) / 2,
        )
        steps.append(await both_are((True, True)))
        await page.keyboard.press("Escape")
        steps.append(await both_are((False, True)))
        await page.keyboard.press("Escape")
        steps.append(await both_are((False, False)))
    check(
        "按選取文字旁的翻譯按鈕開翻譯框，面板還在；第一次按 Esc 只關翻譯框，第二次才關面板",
        steps == [(True, True), (False, True), (False, False)],
        {"按鈕": button, "（翻譯框, 面板）": steps},
    )
    check("閱讀器頁面沒有 JS 錯誤", not env["errors"], env["errors"])
    await context.close()

    await scenario_panel_options(playwright, opts)


# 網頁面板上看得到的東西，由上到下：開關（input 的 name，「翻譯」沒有 name）、選單的名稱、按鈕上的字
PANEL_ITEMS = """() => {
  const panel = document.querySelector("#cocogo-popup")?.shadowRoot?.querySelector('[role="dialog"]');
  if (!panel) return null;
  const rect = panel.getBoundingClientRect();
  return {
    switches: Array.from(panel.querySelectorAll('input[type="checkbox"]'), (el, index) => (index ? el.name : "transOpen")),
    selects: Array.from(panel.querySelectorAll('[role="combobox"]'), (el) =>
      el.closest(".MuiFormControl-root").querySelector("label").textContent
    ),
    buttons: Array.from(panel.querySelectorAll("button"), (el) => el.textContent.trim() || el.getAttribute("aria-label")),
    height: Math.round(rect.height),
  };
}"""

PANEL_KEY = "Cocogo_panel"  # 「更多選項」展開還是收起（src/config/storage.js 的 STOKEY_PANEL）
OLD_PANEL_HEIGHT = 567  # 全部選項都攤在外面時，剛打開的面板有這麼高


async def scenario_panel_options(playwright, opts):
    """第 24 組的後半：面板平常只留常用的，其他收在「更多選項」裡，展開還是收起會記住。"""
    print("24. 網頁裡的 Cocogo 面板：平常只有常用的，其他收在「更多選項」裡，下次打開照上次的樣子")

    def consented(setting):
        setting["thirdPartyConsent"] = "granted"

    env = await start(playwright, opts, "ok", False, patch=consented, url=URLS["web"])
    page, worker, context = env["page"], env["worker"], env["context"]
    await page.set_viewport_size({"width": 1280, "height": 800})
    common_switches = ["transOpen", "siteAuto", "transOnly"]
    more_switches = [
        "autoScan", "scanAll", "hasRichText", "isPlainText", "tranboxEnabled", "mouseHoverEnabled", "inputTransEnabled",
    ]  # fmt: skip
    more_buttons = ["記住本站設定", "加入黑名單", "清除全部快取"]

    async def toggle_panel(expected):
        """按快速鍵打開或關掉面板，等它真的變成那樣。"""
        await send_action(worker, URLS["web"], "toggle_popup")

        async def probe():
            return bool(await page.evaluate(PANEL_ITEMS)) == expected

        await until(probe, timeout=8, interval=0.1)
        return await page.evaluate(PANEL_ITEMS)

    async def stored_panel():
        raw = await worker.evaluate("(key) => chrome.storage.local.get(key).then((r) => r[key] || null)", PANEL_KEY)
        return json.loads(raw) if isinstance(raw, str) else raw

    async def expanded_is(expected):
        async def probe():
            button = await page.evaluate(PANEL_BUTTON, "更多選項")
            return bool(button) and button["expanded"] == expected

        return bool(await until(probe, timeout=4, interval=0.1))

    # --- 第一次打開：只有常用的，比以前矮 ---
    items = await toggle_panel(True)
    below_toggle = items["buttons"][items["buttons"].index("更多選項") + 1 :]
    check(
        "第一次打開：只有「翻譯」「一律翻譯」「隱藏原文」、目標語言、翻譯服務與「重新翻譯」，比以前矮",
        items["switches"] == common_switches
        and items["selects"] == ["目標語言", "翻譯服務"]
        and items["buttons"][: -len(below_toggle)][-2:] == ["重新翻譯畫面上的段落", "更多選項"]
        and not set(more_buttons) & set(items["buttons"])
        and items["height"] < OLD_PANEL_HEIGHT - 100,
        items,
    )

    # --- 鍵盤：收起時走不進去；按 Enter 展開，面板還在視窗裡，「設定」一樣按得到 ---
    focused_js = """() => {
      const el = document.querySelector("#cocogo-popup")?.shadowRoot?.activeElement;
      return el ? el.name || el.textContent.trim() : null;
    }"""
    await page.evaluate("""() => {
      const root = document.querySelector("#cocogo-popup").shadowRoot;
      Array.from(root.querySelectorAll("button")).find((el) => el.textContent.trim() === "更多選項").focus();
    }""")
    await page.keyboard.press("Tab")
    after_toggle = await page.evaluate(focused_js)
    await page.keyboard.press("Shift+Tab")
    await page.keyboard.press("Enter")
    opened = await expanded_is("true")
    await page.keyboard.press("Tab")
    into_options = await page.evaluate(focused_js)
    check(
        "收起時按 Tab 直接走到頁尾；停在「更多選項」按 Enter 就展開，再按 Tab 走進第一個開關",
        after_toggle == below_toggle[0] and opened and into_options == "autoScan",
        {"收起時的下一個": after_toggle, "展開": opened, "展開後的下一個": into_options},
    )
    await next_frame(page)
    items, layout = await page.evaluate(PANEL_ITEMS), await page.evaluate(PANEL_LAYOUT)
    check(
        "展開之後其他選項一個不少，面板沒有超出視窗，「設定」還在最下面",
        items["switches"] == common_switches + more_switches
        and items["selects"][:3] == ["目標語言", "翻譯服務", "原文語言"]
        and items["selects"][3].startswith("譯文樣式")
        and items["selects"][4:] == ["套用到哪個網站"]
        and set(more_buttons) <= set(items["buttons"])
        and layout["panel"][1] >= 0
        and layout["panel"][3] <= layout["viewport"][3]
        and layout["settingsOnTop"],
        {**items, "panel": layout["panel"], "settingsOnTop": layout["settingsOnTop"]},
    )

    # --- 記住：關掉再開、重新整理之後第一次打開，一出現就是展開的，不會先矮再往上跳 ---
    check("展開只存在這台電腦的儲存，不放進設定", await stored_panel() == {"moreOptions": True}, await stored_panel())
    await toggle_panel(False)
    again = await toggle_panel(True)
    await page.reload()
    await asyncio.sleep(1.0)  # 等內容腳本啟動
    await page.evaluate(WATCH_PANEL)
    fresh = await toggle_panel(True)
    await asyncio.sleep(0.6)
    spots = await page.evaluate("window.__panelSpots")
    check(
        "關掉再打開、重新整理後打開，都還是展開的，而且第一個畫面就在定位",
        again["switches"] == fresh["switches"] == common_switches + more_switches and len(spots) == 1,
        {"再打開": again["switches"], "重新整理後": fresh["switches"], "每次移動": spots},
    )

    # --- 再按一次收起來，也會記住 ---
    pressed = await press_panel_button(page, "更多選項")
    closed = await expanded_is("false")
    items = await page.evaluate(PANEL_ITEMS)
    check(
        "再按一次「更多選項」就收起來，也記住了",
        pressed and closed and items["switches"] == common_switches and await stored_panel() == {"moreOptions": False},
        {"開關": items["switches"], "儲存": await stored_panel()},
    )

    # --- 頁尾的直達連結：各自打開那一頁設定 ---
    async def opened_by(press, timeout=6):
        """按下去之後新開的設定頁，回傳 options.html 後面的網址再關掉；沒有開就是 None。"""
        before = set(context.pages)
        await press

        async def settings_tab():
            return next((tab for tab in context.pages if tab not in before and "options.html" in tab.url), None)

        tab = await until(settings_tab, timeout=timeout)
        if not tab:
            return None
        where = tab.url.split("options.html")[1]
        await tab.close()
        return where

    api_slug = await page.evaluate(
        """() => document.querySelector("#cocogo-popup").shadowRoot.querySelector('input[name="apiSlug"]').value"""
    )
    links = {}
    for label in ("翻譯服務", "AI 字典", "YouTube 字幕"):
        links[label] = await opened_by(press_panel_button(page, label))
        await page.bring_to_front()
    check(
        "頁尾的三個連結直接打開那一頁：「翻譯服務」先選好正在用的服務，「AI 字典」指到那一格",
        links
        == {
            "翻譯服務": f"#/apis?api={api_slug}",
            "AI 字典": "#/tranbox?focus=aiDictApiSlug",
            "YouTube 字幕": "#/subtitle",
        },
        links,
    )
    forged = await opened_by(
        page.evaluate("""() => {
          const root = document.querySelector("#cocogo-popup").shadowRoot;
          for (const button of root.querySelectorAll("button")) {
            if (["翻譯服務", "AI 字典", "YouTube 字幕", "設定"].includes(button.textContent.trim())) button.click();
          }
        }"""),
        timeout=1.5,
    )
    check("網頁自己用程式按這些連結，打不開任何分頁", forged is None, forged)

    popup = await context.new_page()
    await popup.goto(f"chrome-extension://{env['ext_id']}/popup.html")
    dict_link = popup.get_by_role("button", name="AI 字典", exact=True)
    await dict_link.wait_for(timeout=8000)
    unavailable = "無法翻譯" in await popup.evaluate("document.body.innerText")
    from_popup = await opened_by(dict_link.click())
    check(
        "工具列面板在不能翻譯的頁面上，也有同樣的連結",
        unavailable and from_popup == "#/tranbox?focus=aiDictApiSlug",
        {"無法翻譯的畫面": unavailable, "打開": from_popup},
    )
    if not popup.is_closed():
        await popup.close()
    check("過程中頁面沒有錯誤", not env["errors"], env["errors"])
    await context.close()

    await scenario_panel_remembers(playwright, opts)


async def scenario_panel_remembers(playwright, opts):
    """第 24 組：在面板上改的東西，重新整理之後哪些還在。看的是頁面上真的顯示的文字。"""
    print("24. 網頁裡的 Cocogo 面板：按「隱藏原文」就開始翻譯，跟著「一律翻譯」記住、關掉不留規則；「記住本站設定」不會變成自動翻譯")
    pattern = URLS["web"].split("//", 1)[1]  # 127.0.0.1:<port>，「套用到哪個網站」的第一項
    env = await start(playwright, opts, "ok", False, url=URLS["web"] + "/article.html")
    page, worker, context = env["page"], env["worker"], env["context"]
    rules_key = "Cocogo_rules_v" + json.loads(
        (Path(opts.ext) / "manifest.json").read_text(encoding="utf-8")
    )["version"].split(".")[0]

    async def site_rule():
        """這個網站的個人規則裡，和這幾個開關有關的欄位；沒有這條規則就是 None。"""
        raw = await worker.evaluate("(key) => chrome.storage.local.get(key).then((r) => r[key] || null)", rules_key)
        rules = json.loads(raw) if isinstance(raw, str) else (raw or [])
        rule = next((rule for rule in rules if rule.get("pattern") == pattern), None)
        return rule and {key: rule.get(key) for key in ("transOpen", "transOnly", "transOnlyRevert")}

    async def shown_texts():
        """頁面上每一段看得到的文字；模擬服務的譯文都是「譯：」加原文。"""
        return await page.evaluate(
            """() => Array.from(document.querySelectorAll("h1, p"), (el) => el.innerText.trim())"""
        )

    async def only_translations():
        async def probe():
            texts = await shown_texts()
            return texts if texts and all(text.startswith("譯：") for text in texts) else None

        return await until(probe, timeout=8)

    async def open_panel():
        await send_action(worker, URLS["web"], "toggle_popup")

        async def ready():
            return (await page.evaluate(PANEL_LAYOUT))["switches"]

        return await until(ready, timeout=8, interval=0.1)

    async def saved_as(expected):
        """等個人規則變成這樣；等不到就回傳 False。"""

        async def probe():
            return (await site_rule()) == expected

        return bool(await until(probe, timeout=6))

    async def reload_quietly():
        """重新整理後什麼都不按；回傳頁面上看得到的文字，與這段時間送出的請求數。"""
        mock("/__reset")
        await page.reload()
        await asyncio.sleep(3)
        return await shown_texts(), len(mock("/__log"))

    # --- 還沒在翻譯時按「隱藏原文」：以前畫面上什麼都沒變，像是壞掉 ---
    await open_panel()
    await press_switch(page, "transOnly")
    hidden = await only_translations()
    switches = (await page.evaluate(PANEL_LAYOUT))["switches"]
    check(
        "還沒在翻譯時按「隱藏原文」：馬上開始翻譯、只看得到譯文，「翻譯」開關也跟著打開",
        bool(hidden) and switches["transOpen"]["checked"] and switches["transOnly"]["checked"],
        {"看到的": (await shown_texts())[:2], "開關": switches},
    )
    await press_switch(page, "transOnly")

    async def both_shown():
        texts = await shown_texts()
        return texts and all("譯：" in text and not text.startswith("譯：") for text in texts)

    check(
        "再按一次只是把原文放回來，翻譯還在；沒開「一律翻譯」時什麼都沒存",
        bool(await until(both_shown, timeout=6)) and await site_rule() is None,
        {"看到的": (await shown_texts())[:2], "規則": await site_rule()},
    )

    # --- 「一律翻譯這個網站」加「隱藏原文」：以前重新整理會自動翻譯，但原文又跑回來 ---
    await press_switch(page, "siteAuto")
    await press_switch(page, "transOnly")
    await press_switch(page, "transOnlyRevert")
    remembered = await saved_as({"transOpen": "true", "transOnly": "true", "transOnlyRevert": "true"})
    check("「一律翻譯」開著時，「隱藏原文」和「滑鼠停留時顯示原文」跟著記住", remembered, await site_rule())
    await page.reload()
    after = await only_translations()
    check("重新整理後自動翻譯，而且仍然只看得到譯文", bool(after), after or await shown_texts())

    # --- 很快地連按：最後存下的要和畫面上的開關一樣 ---
    await open_panel()
    left, top, right, bottom = (await page.evaluate(PANEL_LAYOUT))["switches"]["transOnly"]["edges"]
    ends = []
    for expected in ("*", "true"):  # 本來是開的，連按 5 下是關（和沿用的一樣，存成 *），再 5 下是開
        for _ in range(5):
            await page.mouse.click((left + right) / 2, (top + bottom) / 2)
        same = await saved_as({"transOpen": "true", "transOnly": expected, "transOnlyRevert": "true"})
        shown = (await page.evaluate(PANEL_LAYOUT))["switches"]["transOnly"]["checked"]
        ends.append({"開關": shown, "存對了": same, "規則": await site_rule()})
    check(
        "很快地連按「隱藏原文」：最後存下的和畫面上的開關一樣",
        [end["開關"] for end in ends] == [False, True] and all(end["存對了"] for end in ends),
        ends,
    )

    # --- 關掉「一律翻譯」：這一頁照舊，靠開關存的規則整條收回 ---
    await press_switch(page, "siteAuto")
    gone = await saved_as(None)
    check("關掉「一律翻譯」：不留下規則，這一頁還是原來的樣子", gone and bool(await only_translations()), await site_rule())
    texts, requests = await reload_quietly()
    await open_panel()
    switches = (await page.evaluate(PANEL_LAYOUT))["switches"]
    check(
        "再重新整理就和沒設定過一樣：不翻譯、沒有送出文字，「隱藏原文」也是關的",
        not any("譯：" in text for text in texts) and requests == 0 and not switches["transOnly"]["checked"],
        {"看到的": texts[:2], "請求": requests, "開關": switches},
    )

    # --- 翻譯中按「記住本站設定」：以前會連自動翻譯一起存，下次打開就自己翻、自己送出 ---
    await press_switch(page, "transOpen")
    await press_switch(page, "transOnly")
    before = await only_translations()
    await open_more_options(page)
    pressed = await press_panel_button(page, "記住本站設定")

    async def message():
        return await page.evaluate(
            """() => document.querySelector("#cocogo-popup").shadowRoot.querySelector(".MuiSnackbar-root")?.textContent"""
        )

    told = await until(message, timeout=6)
    rule = await until(site_rule, timeout=6)
    check(
        "翻譯中按「記住本站設定」：說清楚記住了哪個網站，存了「隱藏原文」、沒有存自動翻譯",
        bool(before)
        and pressed
        and told == f"已記住這個網站的設定：{pattern}"
        and rule == {"transOpen": "*", "transOnly": "true", "transOnlyRevert": "*"},
        {"提示": told, "規則": rule},
    )
    texts, requests = await reload_quietly()
    check(
        "重新整理後不會自動翻譯，也沒有送出文字",
        not any("譯：" in text for text in texts) and requests == 0,
        {"看到的": texts[:2], "請求": requests},
    )
    await send_action(worker, URLS["web"], "toggle_translate")
    after = await only_translations()
    check("自己打開翻譯，「隱藏原文」還記得：只看得到譯文", bool(after), after or await shown_texts())

    # --- 仿 Kobo：內文在章節 iframe 裡，「隱藏原文」和「開始翻譯」都要經背景頁轉送進去 ---
    shell = pages.kobo_shell()

    async def serve_shell(route):
        await route.fulfill(status=200, content_type="text/html; charset=utf-8", body=shell)

    async def chapter_texts():
        """每一章看得到的文字；章節正在換頁時讀不到，當成還沒好。"""
        try:
            return [
                await frame.evaluate(
                    """() => Array.from(document.querySelectorAll("h1, p"), (el) => el.innerText.trim()).filter(Boolean)"""
                )
                for frame in page.frames
                if frame != page.main_frame
            ]
        except Exception:  # noqa: BLE001
            return []

    def chapters_translated(count):
        async def probe():
            chapters = await chapter_texts()
            done = len(chapters) == count and all(
                texts and all(text.startswith("譯：") for text in texts) for texts in chapters
            )
            return chapters if done else None

        return probe

    await context.route(KOBO_ORIGIN + "/**", serve_shell)
    await page.goto(KOBO_ORIGIN + "/read/hide-original")
    await asyncio.sleep(1.5)  # 等外殼與章節的內容腳本啟動
    await send_action(worker, KOBO_ORIGIN, "toggle_popup")

    async def panel_ready():
        return (await page.evaluate(PANEL_LAYOUT))["switches"]

    await until(panel_ready, timeout=8, interval=0.1)
    await press_switch(page, "transOnly")
    first = await until(chapters_translated(2), timeout=10)
    await page.evaluate(
        "([n, kind, markup]) => window.addChapter(n, kind, markup)", [3, pages.XHTML, pages.chapter(3)]
    )
    later = await until(chapters_translated(3), timeout=10)
    check(
        "仿 Kobo 還沒在翻譯時按「隱藏原文」：章節裡馬上只剩譯文，之後才翻到的章節也一樣",
        bool(first) and bool(later),
        [texts[:2] for texts in await chapter_texts()],
    )
    check("過程中頁面沒有錯誤", not env["errors"], env["errors"])
    await context.close()

    await scenario_panel_messages(playwright, opts)


# 網頁面板操作後的提示：寫什麼、佔幾行、在哪裡（座標同 PANEL_LAYOUT）；沒有提示時是 null
PANEL_MESSAGE = """() => {
  const root = document.querySelector("#cocogo-popup")?.shadowRoot;
  const bar = root?.querySelector(".MuiSnackbar-root .MuiAlert-root");
  if (!bar) return null;
  const edges = (el) => {
    const { left, top, right, bottom } = el.getBoundingClientRect();
    return [left, top, right, bottom].map(Math.round);
  };
  const text = bar.querySelector(".MuiAlert-message");
  const style = getComputedStyle(text);
  const height = text.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
  return {
    text: text.textContent,
    error: bar.classList.contains("MuiAlert-filledError"),
    lines: Math.round(height / parseFloat(style.lineHeight)),
    box: edges(bar),
    links: edges(root.querySelector("button.MuiLink-button").parentElement),
  };
}"""


async def scenario_panel_messages(playwright, opts):
    """第 24 組的最後：操作後的提示放在哪裡。面板收起時最矮，提示離上面的開關最近，所以在這時候量。"""
    print("24. 網頁裡的 Cocogo 面板：操作後的提示在「設定」上面、兩行以內，不蓋住開關；錯誤比較長、內容捲動時也一樣")
    pattern = URLS["web"].split("//", 1)[1]
    env = await start(playwright, opts, "ok", False, url=URLS["web"] + "/article.html")
    page, worker, context = env["page"], env["worker"], env["context"]
    rules_key = "Cocogo_rules_v" + json.loads(
        (Path(opts.ext) / "manifest.json").read_text(encoding="utf-8")
    )["version"].split(".")[0]

    async def message(containing):
        """等寫著這段文字的提示停好（出現時有放大的動畫，連續兩次量到一樣才算）；回傳它和面板當時的版面。"""
        seen = None

        async def probe():
            nonlocal seen
            before, seen = seen, await page.evaluate(PANEL_MESSAGE)
            if not seen or seen != before or containing not in seen["text"]:
                return None
            return {**await page.evaluate(PANEL_LAYOUT), "message": seen}

        return await until(probe, timeout=6, interval=0.1)

    def in_place(state, lines):
        """和面板一樣寬（兩邊各留 8px）、幾行以內、在「隱藏原文」下面，也沒有蓋到頁尾的連結與「設定」。"""
        if not state:
            return False
        shown, panel = state["message"], state["panel"]
        left, top, right, bottom = shown["box"]
        return (
            abs(left - panel[0] - 8) <= 1
            and abs(panel[2] - right - 8) <= 1
            and shown["lines"] <= lines
            and top >= state["switches"]["transOnly"]["edges"][3]
            and bottom <= shown["links"][1]
            and state["settingsOnTop"]
        )

    def brief(state):
        return state and {**state["message"], "隱藏原文": state["switches"]["transOnly"]["edges"], "面板": state["panel"]}

    async def click_switch(name):
        """只按下去，不等它切換（存不進去時開關不會變）。"""
        left, top, right, bottom = (await page.evaluate(PANEL_LAYOUT))["switches"][name]["edges"]
        await page.mouse.click((left + right) / 2, (top + bottom) / 2)

    await send_action(worker, URLS["web"], "toggle_popup")

    async def panel_ready():
        return (await page.evaluate(PANEL_LAYOUT))["switches"]

    async def more_options_open():
        return (await page.evaluate(PANEL_BUTTON, "更多選項"))["expanded"] == "true"

    await until(panel_ready, timeout=8, interval=0.1)

    # --- 一般的提示 ---
    async def article_translated():
        return await page.evaluate("() => document.body.innerText.includes('譯：')")

    # 還在等回應時沒有翻好的段落可以重送：照實說，不說「已要求」
    mock("/__mode?m=stall")
    await press_switch(page, "transOpen")
    await press_panel_button(page, "重新翻譯畫面上的段落")
    states = [await message("目前沒有翻好的段落")]
    mock("/__mode?m=ok")
    await until(article_translated, timeout=15)
    await press_panel_button(page, "重新翻譯畫面上的段落")
    states.append(await message("已要求重新翻譯"))
    await click_switch("siteAuto")
    states.append(await message("都會自動翻譯"))
    await click_switch("siteAuto")
    states.append(await message("已取消自動翻譯"))
    check(
        "一般的提示和面板一樣寬、兩行以內，沒有蓋住「翻譯」「隱藏原文」與「設定」",
        all(in_place(state, 2) for state in states),
        [brief(state) for state in states],
    )

    # --- 提示蓋著「更多選項」：要去按它時滑鼠會停在提示上，提示就不倒數了 ---
    async def message_gone():
        return await page.evaluate(PANEL_MESSAGE) is None

    more = await page.evaluate(PANEL_BUTTON, "更多選項")
    await page.mouse.move(more["x"], more["y"])
    await asyncio.sleep(3.5)  # 一般的提示 3 秒就收
    covered = await page.evaluate(PANEL_MESSAGE)
    await page.mouse.click(more["x"], more["y"])
    gone = await until(message_gone, timeout=3, interval=0.1)
    await page.mouse.click(more["x"], more["y"])
    opened = await until(more_options_open, timeout=3, interval=0.1)
    check(
        "滑鼠停在提示上，點一下就收起來，再按就是被它蓋住的「更多選項」",
        bool(covered) and bool(gone) and bool(opened),
        {"提示": covered, "收起來": gone, "展開": opened},
    )
    await press_panel_button(page, "更多選項")  # 收回去：後面也在面板最矮的時候量

    # --- 錯誤比較長、留 10 秒：這個網站有一條停用的規則時，要請使用者先去處理 ---
    async def add_disabled_rule():
        raw = await worker.evaluate("(key) => chrome.storage.local.get(key).then((r) => r[key] || null)", rules_key)
        rules = json.loads(raw) if isinstance(raw, str) else (raw or [])
        rules.insert(0, {"pattern": pattern, "enabled": False})
        await worker.evaluate(
            "([key, value]) => chrome.storage.local.set({ [key]: value })", [rules_key, json.dumps(rules)]
        )

    await add_disabled_rule()
    await click_switch("siteAuto")
    failed = await message("已經有一條停用的規則")
    check(
        "錯誤說明比較長，也沒有蓋到「隱藏原文」與「設定」",
        bool(failed) and failed["message"]["error"] and in_place(failed, 4),
        brief(failed),
    )
    still_there = await page.evaluate(PANEL_MESSAGE)
    hidden = await press_switch(page, "transOnly")
    gone = await until(message_gone, timeout=3, interval=0.1)
    check(
        "提示還在的時候按「隱藏原文」：照樣切換，提示也跟著收起來，不會一直蓋著「更多選項」",
        bool(still_there) and hidden and bool(gone),
        {"提示": still_there, "切換": hidden, "收起來": gone},
    )

    # --- 展開之後面板要捲動：提示留在原地，不跟著內容跑掉 ---
    await page.set_viewport_size({"width": 1280, "height": 480})
    await open_more_options(page)
    await press_panel_button(page, "記住本站設定")
    before = await message("已經有一條停用的規則")
    left, top, right, bottom = before["panel"] if before else [0, 0, 0, 0]
    await page.mouse.move((left + right) / 2, top + 80)
    await page.mouse.wheel(0, -2000)

    async def scrolled():
        state = await page.evaluate(PANEL_LAYOUT)
        moved = state["switches"]["transOpen"]["edges"][1] - before["switches"]["transOpen"]["edges"][1]
        return state if moved > 100 else None

    moved = bool(before) and bool(await until(scrolled, timeout=4, interval=0.1))
    after = await message("已經有一條停用的規則")
    check(
        "內容捲動時，提示留在「設定」上面不動；捲回最上面也沒有蓋住「隱藏原文」",
        moved and in_place(after, 4) and after["message"]["box"] == before["message"]["box"],
        {"捲動前": brief(before), "捲動後": brief(after)},
    )
    check("過程中頁面沒有錯誤", not env["errors"], env["errors"])
    await context.close()

    await scenario_panel_second_thoughts(playwright, opts)


# 網頁面板上的一個選單欄位：在哪裡、現在的值；清單有沒有打開、滑鼠停著時的說明寫什麼
PANEL_FIELD = """(label) => {
  const root = document.querySelector("#cocogo-popup")?.shadowRoot;
  const control = Array.from(root?.querySelectorAll(".MuiFormControl-root") || []).find(
    (el) => el.querySelector("label")?.textContent === label
  );
  const input = control?.querySelector("input");
  control?.scrollIntoView({ block: "nearest" });
  const field = control?.querySelector(".MuiInputBase-root")?.getBoundingClientRect();
  return {
    at: field ? [field.left + field.width / 2, field.top + field.height / 2] : null,
    value: input?.value ?? null,
    listOpen: !!root?.querySelector('[role="listbox"]'),
    hint: root?.querySelector('[role="tooltip"]')?.textContent ?? null,
  };
}"""

# 打開的清單裡，寫著這段文字的那一項在哪裡
PANEL_MENU_ITEM = """(text) => {
  const root = document.querySelector("#cocogo-popup")?.shadowRoot;
  const item = Array.from(root?.querySelectorAll('[role="option"]') || []).find((el) => el.textContent.trim() === text);
  if (!item) return null;
  item.scrollIntoView({ block: "nearest" });
  const rect = item.getBoundingClientRect();
  return [rect.left + rect.width / 2, rect.top + rect.height / 2];
}"""


async def scenario_panel_second_thoughts(playwright, opts):
    """第 24 組：手快點了兩下、打開清單又改變主意、改用快速鍵、規則有大有小、網頁自己放大過。"""
    print("24. 網頁裡的 Cocogo 面板：連點「更多選項」不會按到別的開關、清單可以用鍵盤選、快速鍵和開關對得上、大範圍的規則不蓋掉小範圍的、特別的網頁也按得到")
    site, other_site = "https://www.harbor.example", "https://cooking.harbor.example"

    def consented(setting):
        setting["thirdPartyConsent"] = "granted"

    env = await start(playwright, opts, "ok", False, patch=consented)
    page, worker, context = env["page"], env["worker"], env["context"]

    async def serve(route):
        # 網址帶著 zoomed 的那一頁，用自己的樣式把整頁放大 1.5 倍；帶著 filtered 的那一頁，
        # <body> 有濾鏡（有些網站的深色模式），畫在上面的 fixed 元素會跟著網頁一起捲動
        style = ""
        if "zoomed" in route.request.url:
            style = "<style>body{zoom:1.5}</style>"
        elif "filtered" in route.request.url:
            style = "<style>body{filter:brightness(0.98);min-height:3000px}</style>"
        body = pages.ARTICLE.replace("</head>", style + "</head>")
        named = re.match(r"https://([\w.]*example\.com[\w.]*)/", route.request.url)
        if named:
            # 文章早就在快取裡：每個網站再加自己的一段，自動翻譯的話一定數得到請求
            body = body.replace("</body>", f"<p>Opening hours of {named[1]} are on the door.</p></body>")
        await route.fulfill(status=200, content_type="text/html; charset=utf-8", body=body)

    # 後面那一段是名字裡都有 example.com 的四個網站：全部由這裡回應，不會連出去
    await context.route(re.compile(r"https://(\w+\.harbor\.example|(www\.|my)?example\.com|www\.example\.com\.tw)/"), serve)
    await page.set_viewport_size({"width": 1280, "height": 900})

    async def layout():
        return await page.evaluate(PANEL_LAYOUT)

    async def toggle_panel(expected):
        """按快速鍵打開或關掉面板，等它真的變成那樣。"""
        await send_action(worker, page.url.split("/a")[0], "toggle_popup")

        async def probe():
            return bool((await layout())["switches"]) == expected

        await until(probe, timeout=8, interval=0.1)
        await next_frame(page)

    async def visit(url):
        await page.goto(url)
        await asyncio.sleep(1.0)  # 等內容腳本啟動

    async def switches_are(**expected):
        """等開關變成這樣；回傳有沒有變。"""

        async def probe():
            state = (await layout())["switches"]
            return all(name in state and state[name]["checked"] == value for name, value in expected.items())

        return bool(await until(probe, timeout=6, interval=0.1))

    async def shown_texts():
        return await page.evaluate("() => Array.from(document.querySelectorAll('h1, p'), (el) => el.innerText.trim())")

    async def only_translations():
        async def probe():
            texts = await shown_texts()
            return texts and all(text.startswith("譯：") for text in texts)

        return bool(await until(probe, timeout=8))

    async def press_field(label):
        """按一個選單欄位，把清單打開。面板被關掉了就先打開，後面的檢查才做得下去。"""
        if not (await layout())["panel"]:
            await toggle_panel(True)
        await next_frame(page)
        await page.mouse.click(*(await page.evaluate(PANEL_FIELD, label))["at"])
        return await field_is(label, listOpen=True)

    async def field_is(label, **expected):
        async def probe():
            state = await page.evaluate(PANEL_FIELD, label)
            return state if all(state[key] == value for key, value in expected.items()) else None

        return await until(probe, timeout=4, interval=0.1)

    # --- 手快在「更多選項」上點了兩下：展開的內容往上長，第二下底下已經是別的開關 ---
    await visit(site + "/a")
    await toggle_panel(True)
    await open_more_options(page)
    before = {name: item["checked"] for name, item in (await layout())["switches"].items()}
    await press_panel_button(page, "更多選項")
    await toggle_panel(False)
    stayed = []
    for height in (640, 760, 808, 928):  # 在這幾個高度，以前第二下會按到「掃描全部節點」「選取文字翻譯」等開關
        await page.set_viewport_size({"width": 1280, "height": height})
        await toggle_panel(True)
        where = (await layout())["panel"]
        more = await page.evaluate(PANEL_BUTTON, "更多選項")
        for _ in range(2):
            await page.mouse.click(more["x"] - 100, more["y"])
            await asyncio.sleep(0.2)
        await next_frame(page)
        again = await page.evaluate(PANEL_BUTTON, "更多選項")
        stayed.append(again["expanded"] == "false" and (await layout())["panel"] == where)
        await toggle_panel(False)
    await page.set_viewport_size({"width": 1280, "height": 900})
    await toggle_panel(True)
    await open_more_options(page)
    after = {name: item["checked"] for name, item in (await layout())["switches"].items()}
    check(
        "在「更多選項」上連點兩下：展開又收起，面板回到原來的地方，沒有按到底下的開關",
        all(stayed) and len(before) == 10 and after == before,
        {"收起、回到原位": stayed, "之前": before, "之後": after},
    )
    await press_panel_button(page, "更多選項")

    # --- 展開之後滑鼠不動、用滾輪捲到想按的開關：馬上按就要按得到，不能當成連點 ---
    await toggle_panel(False)
    await page.set_viewport_size({"width": 1280, "height": 800})
    await toggle_panel(True)
    more = await page.evaluate(PANEL_BUTTON, "更多選項")
    spot = more["x"] - 100, more["y"]
    await page.mouse.click(*spot)
    await next_frame(page)

    async def lookup_switch():
        item = (await layout())["switches"].get("tranboxEnabled")
        return item and {"checked": item["checked"], "y": (item["edges"][1] + item["edges"][3]) / 2}

    found = await until(lookup_switch, timeout=4, interval=0.1)
    await page.mouse.wheel(0, found["y"] - spot[1])
    await asyncio.sleep(0.3)  # 等捲動停下來
    under = await lookup_switch()
    await page.mouse.down()
    await page.mouse.up()
    pressed = await switches_are(tranboxEnabled=not found["checked"])
    check(
        "展開「更多選項」後不移動滑鼠、直接捲到想按的開關：馬上按就按得到，選項沒有收回去",
        abs(under["y"] - spot[1]) < 10 and pressed,
        {"捲動前": found, "捲動後": under, "滑鼠": spot, "按得到": pressed},
    )
    await press_switch(page, "tranboxEnabled")
    await press_panel_button(page, "更多選項")
    await toggle_panel(False)
    await page.set_viewport_size({"width": 1280, "height": 900})
    await toggle_panel(True)

    # --- 打開清單又改變主意：Esc 只關清單；用鍵盤也選得到 ---
    field = await page.evaluate(PANEL_FIELD, "目標語言")
    opened = await press_field("目標語言")
    await page.keyboard.press("Escape")
    closed = await field_is("目標語言", listOpen=False, value=field["value"])
    check(
        "用滑鼠打開「目標語言」再按 Esc：只關清單，面板還在、語言沒變",
        bool(opened) and bool(closed) and bool((await layout())["panel"]),
        {"打開": opened, "按 Esc 之後": closed or await page.evaluate(PANEL_FIELD, "目標語言")},
    )
    chosen = []
    for key in ("ArrowDown", "ArrowUp"):
        await press_field("目標語言")
        await page.keyboard.press(key)
        await page.keyboard.press("Enter")
        chosen.append(((await field_is("目標語言", listOpen=False)) or {}).get("value"))
    check(
        "清單打開後按方向鍵和 Enter 選得到：往下一個、再往上一個就回到原來的",
        chosen[0] not in (None, field["value"]) and chosen[1] == field["value"],
        [field["value"], *chosen],
    )

    # --- 滑鼠停在開關上的說明：按下去就收起來，不會留在畫面上蓋住下一個開關 ---
    left, top, right, bottom = (await layout())["switches"]["siteAuto"]["edges"]
    spot = (left + right) / 2, (top + bottom) / 2
    await page.mouse.move(*spot)

    async def hint():
        return (await page.evaluate(PANEL_FIELD, "目標語言"))["hint"]

    async def no_hint():
        return await hint() is None

    shown = await until(hint, timeout=3, interval=0.1)
    await page.mouse.click(*spot)
    gone = await until(no_hint, timeout=2, interval=0.1)
    await asyncio.sleep(1.2)
    check(
        "滑鼠停在「一律翻譯這個網站」上有說明，按下去就收起來，滑鼠不移開也不再出現",
        bool(shown) and bool(gone) and await no_hint() and await switches_are(siteAuto=True),
        {"說明": shown, "按下去之後": await hint()},
    )
    await page.mouse.click(*spot)
    await switches_are(siteAuto=False)

    # --- 只用鍵盤：按下去之後焦點還在同一個開關上，說明也收起來 ---
    await page.mouse.move(5, 5)
    await page.evaluate(
        """() => document.querySelector("#cocogo-popup").shadowRoot.querySelector('input[type="checkbox"]').focus()"""
    )
    await page.keyboard.press("Tab")

    async def focused():
        return await page.evaluate("() => document.querySelector('#cocogo-popup').shadowRoot.activeElement?.name ?? null")

    shown = await until(hint, timeout=3, interval=0.1)
    seen = []
    for expected in (True, False):
        await page.keyboard.press("Space")
        seen.append([await switches_are(siteAuto=expected), await focused()])
    gone = await until(no_hint, timeout=2, interval=0.1)
    check(
        "用鍵盤走到「一律翻譯這個網站」、按空白鍵：說明收起來，焦點還在它上面，再按一次就關掉",
        bool(shown) and seen == [[True, "siteAuto"]] + [[True, "siteAuto"]] and bool(gone),
        {"說明": shown, "按空白鍵之後": seen, "說明收起來": bool(gone)},
    )

    # --- 按下開關又不想按了，拖到面板外面才放開：開關沒變，面板也還在 ---
    before = await layout()
    left, top, right, bottom = before["switches"]["transOnly"]["edges"]
    await page.mouse.move((left + right) / 2, (top + bottom) / 2)
    await page.mouse.down()
    await page.mouse.move(before["panel"][2] + 120, before["panel"][1] + 40, steps=5)
    await page.mouse.up()
    await asyncio.sleep(0.5)
    after = await layout()
    await page.mouse.click(before["panel"][2] + 120, before["panel"][1] + 40)

    async def closed_panel():
        return not (await layout())["panel"]

    check(
        "在開關上按住、拖到面板外面放開：開關沒變、面板還在；之後點網頁才收起來",
        after["panel"] == before["panel"]
        and after["switches"]["transOnly"]["checked"] == before["switches"]["transOnly"]["checked"]
        and bool(await until(closed_panel, timeout=4, interval=0.1)),
        {"之前": before["panel"], "之後": after["panel"]},
    )

    # --- 面板開著時改用快速鍵：開關跟著變，再按「隱藏原文」不會反過來把翻譯關掉 ---
    await visit(site + "/a")
    await toggle_panel(True)
    await send_action(worker, site, "toggle_translate")
    followed = await switches_are(transOpen=True)
    await press_switch(page, "transOnly")
    hidden = await only_translations() and await switches_are(transOpen=True, transOnly=True)
    await send_action(worker, site, "toggle_translate")
    off = await switches_are(transOpen=False, transOnly=True)
    left, top, right, bottom = (await layout())["switches"]["transOnly"]["edges"]
    await page.mouse.click((left + right) / 2, (top + bottom) / 2)
    again = await only_translations() and await switches_are(transOpen=True, transOnly=True)
    check(
        "用快速鍵開始翻譯，面板的「翻譯」跟著打開，按「隱藏原文」只剩譯文；用快速鍵關掉，「翻譯」跟著關，按一次「隱藏原文」又只剩譯文",
        followed and hidden and off and again,
        {"跟著打開": followed, "只剩譯文": hidden, "跟著關掉": off, "再按「隱藏原文」": again},
    )
    await toggle_panel(False)

    # --- 規則有大有小：替一個網站記住的，不會被之後替整個網域記住的蓋掉 ---
    await visit(other_site + "/a")
    await toggle_panel(True)
    await press_switch(page, "siteAuto")
    await press_switch(page, "transOnly")
    await only_translations()
    await visit(site + "/a")
    await toggle_panel(True)
    await open_more_options(page)
    await press_field("套用到哪個網站")

    async def whole_domain():
        return await page.evaluate(PANEL_MENU_ITEM, "*.harbor.example")

    async def pick_whole_domain():
        if await until(whole_domain, timeout=4, interval=0.1):
            await asyncio.sleep(0.3)  # 清單打開的動畫
            await page.mouse.click(*(await whole_domain()))
        return await field_is("套用到哪個網站", listOpen=False, value="*.harbor.example")

    item = await pick_whole_domain()
    await press_panel_button(page, "記住本站設定")

    async def told():
        message = await page.evaluate(PANEL_MESSAGE)
        return message and message["text"]

    message = await until(told, timeout=6)
    await visit(other_site + "/a")
    kept = await only_translations()
    await visit(site + "/a")
    await asyncio.sleep(2.0)
    untouched = not any("譯：" in text for text in await shown_texts())
    check(
        "在 www 替整個網域記住設定：cooking 之前記住的「一律翻譯」「隱藏原文」還在，www 也沒有變成自動翻譯",
        bool(item) and message == "已記住這個網站的設定：*.harbor.example" and kept and untouched,
        {"選好網域": item, "提示": message, "cooking 還是只有譯文": kept, "www 沒有翻譯": untouched},
    )

    # 這個網站自己也記住過設定：選整個網域打開「一律翻譯」，再照樣選一次關掉，別的子網域也要跟著停
    async def switch_whole_domain(enabled):
        """在 www 選整個網域，按「一律翻譯這個網站」；回傳按完的提示。"""
        await visit(site + "/a")
        await toggle_panel(True)
        await open_more_options(page)
        await press_field("套用到哪個網站")
        await pick_whole_domain()
        # 那一欄在最下面，開關在最上面：捲回去才按得到
        left, top, right, bottom = (await layout())["panel"]
        await page.mouse.move((left + right) / 2, (top + bottom) / 2)
        await page.mouse.wheel(0, -2000)
        await asyncio.sleep(0.3)
        await press_switch(page, "siteAuto")
        await switches_are(siteAuto=enabled)
        return await until(told, timeout=6)

    async def translates_itself(url):
        """打開這個網址，回傳有沒有自己翻譯、送出了幾個請求。"""
        mock("/__reset")
        await visit(url)
        await asyncio.sleep(1.5)
        return any("譯：" in text for text in await shown_texts()), len(mock("/__log"))

    async def garden_translates():
        return await translates_itself("https://garden.harbor.example/a")

    await toggle_panel(True)
    await open_more_options(page)
    await press_switch(page, "hasRichText")  # 和整個網域的不一樣，才會替這個網站另外存一條
    await press_panel_button(page, "記住本站設定")
    own = await until(told, timeout=6)
    messages = [await switch_whole_domain(True)]
    turned_on, _ = await garden_translates()
    messages.append(await switch_whole_domain(False))
    turned_off = await garden_translates()
    check(
        "選整個網域打開「一律翻譯」：別的子網域也自動翻譯；照樣選一次關掉，就都不翻了",
        own == "已記住這個網站的設定：www.harbor.example"
        and messages == ["之後打開 *.harbor.example 都會自動翻譯", "已取消自動翻譯：*.harbor.example"]
        and turned_on
        and turned_off == (False, 0),
        {"先記住": own, "提示": messages, "打開後的 garden": turned_on, "關掉後的 garden": turned_off},
    )

    # 「這個網站」是它自己和子網域：以前只看網址的網域有沒有同一串字，在 x.com 打開，dropbox.com 也會自動翻譯
    async def switch_this_site(enabled):
        await visit("https://example.com/a")
        await toggle_panel(True)
        await press_switch(page, "siteAuto")
        await switches_are(siteAuto=enabled)
        return await until(told, timeout=6)

    async def own_paragraph_sent():
        """這一頁自己多出來的那一段送出去了沒（文章其他段落在快取裡，早就有譯文）。"""
        return any("Opening hours of example.com are" in text for entry in mock("/__log") for text in entry["texts"] or [])

    turned_on = await switch_this_site(True)
    # 等它送完才去看別的網站：比較晚到的話，會算到下一個網站頭上
    await until(own_paragraph_sent, timeout=6)
    others = {
        url: await translates_itself(url + "/a")
        for url in ("https://www.example.com", "https://myexample.com", "https://www.example.com.tw")
    }
    turned_off = await switch_this_site(False)
    check(
        "在 example.com 打開「一律翻譯」：子網域也自動翻譯；myexample.com、example.com.tw 不會，一個字都沒送出去",
        turned_on == "之後打開 example.com 都會自動翻譯"
        and others["https://www.example.com"] == (True, 1)
        and others["https://myexample.com"] == (False, 0)
        and others["https://www.example.com.tw"] == (False, 0)
        and turned_off == "已取消自動翻譯：example.com",
        {"提示": [turned_on, turned_off], "其他網站（有沒有自己翻、送了幾次）": others},
    )

    # --- 網頁用自己的樣式把整頁放大：面板跟著變大，但整個在視窗裡，「設定」按得到 ---
    await page.set_viewport_size({"width": 1280, "height": 800})
    await visit(site + "/a?zoomed")
    await toggle_panel(True)
    collapsed = await layout()
    await open_more_options(page)
    await next_frame(page)
    expanded = await layout()
    check(
        "網頁自己放大 1.5 倍：面板收起、展開時都整個在視窗裡，「設定」按得到",
        all(
            state["panel"]
            and state["panel"][0] >= -0.5
            and state["panel"][1] >= -0.5
            and state["panel"][2] <= 1280.5
            and state["panel"][3] <= 800.5
            and state["settingsOnTop"]
            for state in (collapsed, expanded)
        ),
        [{key: state[key] for key in ("ball", "panel", "settings", "settingsOnTop")} for state in (collapsed, expanded)],
    )

    # --- 整個網頁套了濾鏡、又捲動過：清單開在視窗裡，拖面板也不會先跳走 ---
    await press_panel_button(page, "更多選項")  # 收回去：面板矮一點，才有地方拖
    await visit(site + "/a?filtered")
    await page.evaluate("() => scrollTo({ top: 600, behavior: 'instant' })")
    await toggle_panel(True)
    opened = await press_field("目標語言")
    await asyncio.sleep(0.3)  # 清單打開的動畫
    menu = (await layout())["menu"]
    item = await page.evaluate(PANEL_MENU_ITEM, "English - English")
    if item:
        await page.mouse.click(*item)
    chosen = await field_is("目標語言", listOpen=False, value="en")
    scrolled = await page.evaluate("() => scrollY")
    await page.evaluate("() => scrollBy({ top: -60, behavior: 'instant' })")
    await next_frame(page)
    before = (await layout())["panel"]
    await page.mouse.move(before[0] + 60, before[1] + 20)
    await page.mouse.down()
    await page.mouse.move(before[0] + 110, before[1] + 50, steps=5)
    after = (await layout())["panel"]
    await page.mouse.up()
    check(
        "整個網頁套了濾鏡、又捲動過：語言清單整個在視窗裡、選得到，網頁沒有自己捲走；拖面板時跟著滑鼠走，不會先跳走",
        bool(opened)
        and bool(menu)
        and menu[1] >= -0.5
        and menu[3] <= 800.5
        and bool(chosen)
        and scrolled == 600
        and abs(after[0] - before[0] - 50) <= 1
        and abs(after[1] - before[1] - 30) <= 1,
        {"清單": menu, "選到": chosen, "網頁捲到": scrolled, "拖之前": before, "拖之後": after},
    )
    check("過程中頁面沒有錯誤", not env["errors"], env["errors"])
    await context.close()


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


# 播放器、字幕框現在的位置（畫面上的座標），以及影片的狀態
YOUTUBE_LAYOUT = """() => {
  const box = (selector) => {
    const rect = document.querySelector(selector)?.getBoundingClientRect();
    if (!rect || !rect.width) return null;
    const { left, top, right, bottom, width, height } = rect;
    return { left, top, right, bottom, width, height, x: left + width / 2, y: top + height / 2 };
  };
  const video = document.querySelector("video");
  return {
    player: box(".html5-video-player"),
    caption: box(".kiss-caption-window"),
    line: box(".kiss-caption-window p"),
    menu: box("#kiss-subtitle-menus > div"),
    paused: video.paused,
    time: video.currentTime,
  };
}"""


# 右邊字幕清單的狀況：標示在哪一句、它離清單可見範圍的正中間多遠、影片時間、跳過哪些時間、選了什麼字
YOUTUBE_LIST = """() => {
  const list = document.querySelector("#kiss-youtube-subtitle-list > div");
  const active = document.querySelector(".kiss-youtube-item.active-subtitle");
  const middle = (element) => {
    const rect = element.getBoundingClientRect();
    return rect.top + rect.height / 2;
  };
  const video = document.querySelector("video");
  return {
    active: active && Number(active.dataset.index),
    fromMiddle: active && Math.round(middle(active) - middle(list)),
    scrollTop: Math.round(list.scrollTop),
    time: video.currentTime,
    paused: video.paused,
    seeks: window.__seeks || [],
    selected: getSelection().toString().trim(),
    focused: document.activeElement.closest(".kiss-youtube-item")?.dataset.index ?? null,
  };
}"""


# 停在單字上查的字典：背景頁去抓 Bing 的結果頁。測試不連外，換成自己寫的內容（只有結構和 Bing 一樣），
# 查過哪些字記在 __lookups；sunrise 故意回得慢
FAKE_DICTIONARY = """() => {
  self.__lookups = [];
  const original = self.fetch;
  self.fetch = async function (input, ...rest) {
    const url = new URL(String((input && input.url) || input), self.location.href);
    if (url.hostname !== "www.bing.com") return original.call(this, input, ...rest);
    const word = url.searchParams.get("q");
    self.__lookups.push(word);
    if (word === "sunrise") await new Promise((resolve) => setTimeout(resolve, 900));
    const example = `<div class="se_li"><div class="sen_en">This example is long enough to need two
      lines and it has the word ${word} in it.</div><div class="sen_cn">例句寫得長一點，這樣說明才會高到要捲動，
      才測得到滾輪捲的是哪裡。</div></div>`;
    return new Response(
      `<div id="headword"><h1>${word}</h1></div><div class="qdef"><ul>
        <li><span class="pos">n.</span><span class="def">第一個意思；第二個意思；第三個比較長的意思</span></li>
        <li><span class="pos">v.</span><span class="def">當動詞的時候，另外一個比較長的意思</span></li>
        <li><span class="pos">adj.</span><span class="def">當形容詞的意思</span></li>
      </ul></div><div id="sentenceSeg">${example.repeat(2)}</div>`,
      { headers: { "Content-Type": "text/html" } }
    );
  };
}"""


# 單字說明的狀況：講哪個字（還在查是空字串，沒開是 null）、它和字幕與那個字的位置、裡面捲到哪裡
YOUTUBE_WORD_TIP = """() => {
  const box = (element) => {
    if (!element) return null;
    const { left, top, right, bottom } = element.getBoundingClientRect();
    return { left, top, right, bottom, x: (left + right) / 2, y: (top + bottom) / 2 };
  };
  const card = document.querySelector(".kiss-word-tooltip-card");
  return {
    word: card && (card.querySelector(".kiss-word-tooltip-header span")?.textContent ?? ""),
    card: box(card),
    caption: box(document.querySelector(".kiss-caption-window")),
    underlined: box(document.querySelector(".kiss-caption-window .kiss-word-hover")),
    scrolled: Math.round(card?.querySelector(".kiss-word-tooltip-body")?.scrollTop ?? 0),
    pageScrolled: Math.round(window.scrollY),
    paused: document.querySelector("video").paused,
  };
}"""


async def scenario_youtube_menu_and_list(playwright, opts):
    """第 27 組：播放器上的字幕選單說得出為什麼沒有字幕、調得到字幕大小；停在字幕上查字；右邊的字幕清單。"""
    print("27. YouTube 的字幕選單、停在字幕上查字、字幕清單")

    def allow_lookups(setting):
        # 停在字幕上先暫停、查單字：會送到第三方字典，同意過的人才有
        setting["thirdPartyConsent"] = "granted"

    env = await start(playwright, opts, "ok", True, patch=allow_lookups)
    page, context = env["page"], env["context"]
    await wait_youtube_hook(find_options_page(context), True)
    counts = await serve_youtube(context)
    lines, long_lines = (
        pages.YOUTUBE_LINES[key] for key in (pages.YOUTUBE_VIDEO, pages.YOUTUBE_LONG_VIDEO)
    )

    async def layout():
        return await page.evaluate(YOUTUBE_LAYOUT)

    async def when(condition, script=YOUTUBE_LAYOUT, timeout=4):
        """等到頁面符合條件；回傳最後一次看到的狀況與是否等到。"""

        async def probe():
            state = await page.evaluate(script)
            return state if condition(state) else None

        found = await until(probe, timeout=timeout, interval=0.05)
        return (found or await page.evaluate(script)), bool(found)

    async def in_list(condition):
        """等到右邊的字幕清單符合條件。"""
        return await when(condition, YOUTUBE_LIST)

    async def open_long_video(at=0.5):
        """打開句子很多的影片、換成可以跳時間的來源，停在 at 秒並等到那一句的雙語字幕。"""
        await page.mouse.move(5, 690)
        await page.goto(f"{YOUTUBE_ORIGIN}/watch?v={pages.YOUTUBE_LONG_VIDEO}")
        await page.evaluate("(seconds) => window.__loadSeekable(seconds)", len(long_lines) * 3)
        await page.evaluate("(at) => { document.querySelector('video').currentTime = at; }", at)
        return await youtube_captions(page, [long_lines[int(at // 3)]])

    async def open_with_cc_off():
        """CC 關著打開影片，等到 Cocogo 的字幕選單按鈕出現；請求次數從 0 算起。"""
        counts.update(timedtext=0, watch_fetch=0)
        await page.goto(f"{YOUTUBE_ORIGIN}/watch?v={pages.YOUTUBE_VIDEO}&cc=off")
        await page.wait_for_selector(".kiss-subtitle-button", timeout=10000)

    # --- CC 沒開時，選單直接說要打開 CC ---
    await open_with_cc_off()
    await page.click("button.ytp-subtitles-button")  # 對照組：使用者自己按 YouTube 的 CC
    await youtube_captions(page, lines)
    by_hand = dict(counts)

    await open_with_cc_off()
    await page.click(".kiss-subtitle-button")
    status = page.locator("#kiss-subtitle-menus [role=status]")
    turn_on = status.locator("button")
    text = await status.text_content()
    check("CC 關著：選單說 CC 沒開，不是「等待字幕中」", text == "CC 字幕沒開，按這裡打開", text)
    await turn_on.evaluate("(button) => button.click()")  # 網頁自己派送的假點擊
    await asyncio.sleep(0.5)
    pressed = await page.get_attribute("button.ytp-subtitles-button", "aria-pressed")
    check("不會自己打開 CC，網頁假裝點擊也不算", pressed == "false" and not counts["timedtext"], [pressed, counts])
    await turn_on.click()
    state = await youtube_captions(page, lines)
    check(
        "按下去：CC 打開、雙語字幕出現，請求次數和自己按 CC 一樣",
        lines[0] in state["captions"] and "譯：" in state["captions"] and counts == by_hand,
        {"字幕": state["captions"], "請求": counts, "自己按 CC": by_hand},
    )
    text = await status.text_content()
    check("字幕準備好了：選單只寫「字幕已就緒」，沒有百分比", text == "字幕已就緒", text)
    title = await page.locator("#kiss-youtube-subtitle-list-container button").first.text_content()
    check("清單的標題也不寫百分比，不會看成字幕大小", title == "雙語字幕", title)

    # 選單在網頁的 DOM 裡，網頁的腳本按得到：下拉選了 AI 服務會馬上送出請求，用的是使用者的金鑰
    menu = page.locator("#kiss-subtitle-menus")
    bilingual = menu.get_by_role("switch", name="雙語顯示")
    segmentation = menu.get_by_text("AI 智慧斷句")
    choice = menu.get_by_text("OpenAI", exact=True)

    async def press_both(press):
        """按雙語開關、按 AI 智慧斷句；回傳開關的狀態、看不看得到選項。看完把選項收起來，它會蓋住開關。"""
        await press(bilingual)
        await press(segmentation)
        await asyncio.sleep(0.3)
        opened = await choice.count() > 0
        if opened:
            await segmentation.click()
        return [await bilingual.get_attribute("aria-checked"), opened]

    forged = await press_both(lambda target: target.evaluate("(element) => element.click()"))
    real = await press_both(lambda target: target.click())
    if real[0] == "false":
        await bilingual.click()  # 還原
    check(
        "網頁假裝點擊：開關不會動、下拉不會打開；真的按才有用",
        forged == ["true", False] and real == ["false", True],
        {"網頁按": forged, "真的按": real},
    )

    # --- 停在字幕上，控制列自己收起來 ---
    await open_long_video()
    await page.evaluate("document.querySelector('video').play()")
    raised, _ = await when(lambda state: state["caption"] and not state["paused"])
    await page.mouse.move(raised["caption"]["x"], raised["caption"]["y"], steps=4)
    _, paused = await when(lambda state: state["paused"])
    await page.evaluate("window.__hideControls(true)")
    await asyncio.sleep(0.5)
    held = await layout()
    check(
        "滑鼠停在字幕上、控制列收起來：字幕留在原地，影片維持暫停",
        paused and held["paused"] and held["caption"]["bottom"] == raised["caption"]["bottom"],
        {"收起來之前": raised, "收起來之後": held},
    )
    await page.mouse.move(5, 690, steps=4)
    left, _ = await when(lambda state: not state["paused"])
    check(
        "滑鼠移開：字幕才往下放，影片接著播",
        not left["paused"] and left["caption"]["bottom"] > raised["caption"]["bottom"] + 40,
        {"移開之前": held, "移開之後": left},
    )
    await page.evaluate("window.__hideControls(false)")
    back, returned = await when(
        lambda state: state["caption"] and state["caption"]["bottom"] == raised["caption"]["bottom"]
    )
    check("控制列出現：字幕馬上讓開", returned, back)

    # --- 選單的「字幕大小」 ---
    def inside_player(state, name):
        outer, inner = state["player"], state[name]
        return bool(inner) and all(
            inner[side] >= outer[side] if side in ("left", "top") else inner[side] <= outer[side]
            for side in ("left", "top", "right", "bottom")
        )

    await page.evaluate("document.querySelector('video').pause()")
    await open_long_video()
    before = await layout()
    # 先把字幕拖高一點：大小和位置存在同一筆，兩個都要記得
    await page.mouse.move(before["caption"]["x"], before["caption"]["y"], steps=4)
    await page.mouse.down()
    await page.mouse.move(before["caption"]["x"], before["caption"]["y"] - 60, steps=4)
    await page.mouse.up()
    await page.mouse.move(5, 690, steps=4)
    dragged = await layout()
    await page.click(".kiss-subtitle-button")
    opened = await layout()
    check("播放器只有 360 高：整張選單都在播放器裡面，不會被切掉", inside_player(opened, "menu"), opened)
    size = page.locator("#kiss-subtitle-menus [role=group]")
    for _ in range(2):
        await size.locator("button").last.click()
    shown = await size.text_content()
    zoomed = await layout()
    check(
        "按兩次「＋」：字幕馬上變成 1.3 倍大，還在播放器裡面",
        shown == "字幕大小130%"
        and 1.2 < zoomed["line"]["height"] / before["line"]["height"] < 1.4
        and inside_player(zoomed, "caption"),
        {"選單": shown, "原本": before["line"], "之後": zoomed},
    )
    await asyncio.sleep(0.6)  # 位置隔 0.3 秒才存
    stored = await find_options_page(context).evaluate(
        "() => chrome.storage.local.get('Cocogo_subtitle_pos').then((all) => JSON.parse(all.Cocogo_subtitle_pos))"
    )
    check(
        "大小和位置存在同一筆，只留在這台電腦（不寫進會同步的設定）",
        stored.get("zoom") == 1.3
        and stored.get("bottomRatio", 0) > 0.1
        and "zoom" not in json.dumps((await get_setting(find_options_page(context)))["subtitleSetting"]),
        stored,
    )
    await open_long_video()
    again = await layout()
    check(
        "重新整理後：大小與拖好的位置都還在",
        abs(again["line"]["height"] - zoomed["line"]["height"]) < 1
        and abs(again["caption"]["bottom"] - dragged["caption"]["bottom"]) < 1,
        {"之前": [zoomed["line"], dragged["caption"]], "重新整理後": again},
    )
    await page.click(".kiss-subtitle-button")
    for _ in range(2):
        await size.locator("button").first.click()
    restored = await layout()
    zoom = await page.evaluate("document.querySelector('.kiss-caption-window').style.zoom")
    check(
        "按「−」回到 100%：和原本一樣大，字幕框上沒有多出樣式",
        restored["line"]["height"] == before["line"]["height"] and zoom == "",
        {"原本": before["line"], "現在": restored["line"], "zoom": zoom},
    )
    await page.click(".kiss-subtitle-button")

    # --- 點清單裡的句子 ---
    def line(index, part=".kiss-youtube-original"):
        return page.locator(f'.kiss-youtube-item[data-index="{index}"] {part}')

    async def forget_seeks():
        await page.evaluate(
            """() => {
              const video = document.querySelector("video");
              if (!window.__seeks) video.addEventListener("seeking", () => window.__seeks.push(video.currentTime));
              window.__seeks = [];
              video.pause();
              getSelection().removeAllRanges();
            }"""
        )

    await open_long_video()
    await forget_seeks()
    await line(2, ".kiss-youtube-translation").click()
    state, jumped = await in_list(lambda state: state["seeks"] and not state["paused"])
    check(
        "點清單裡的一句：影片跳到那一句的開始、接著播，那一句標示起來",
        jumped and state["seeks"] == [6] and state["active"] == 2,
        state,
    )
    await forget_seeks()
    box = await line(3).bounding_box()
    await page.mouse.dblclick(box["x"] + 12, box["y"] + 10)
    await asyncio.sleep(0.6)
    word = await page.evaluate(YOUTUBE_LIST)
    await page.mouse.click(box["x"] + box["width"] - 6, box["y"] + 10)
    await asyncio.sleep(0.6)
    cleared = await page.evaluate(YOUTUBE_LIST)
    await page.mouse.move(box["x"] + 2, box["y"] + 10)
    await page.mouse.down()
    await page.mouse.move(box["x"] + 90, box["y"] + 10, steps=5)
    await page.mouse.up()
    await asyncio.sleep(0.6)
    dragged_text = await page.evaluate(YOUTUBE_LIST)
    check(
        "在清單裡選字（連點兩下、拖曳）、按一下取消選取：都不會跳，影片維持暫停",
        word["selected"] == "Boat"
        and cleared["selected"] == ""
        and dragged_text["selected"].startswith("Boat number")
        and dragged_text["seeks"] == []
        and dragged_text["paused"],
        {"連點兩下": word, "按一下": cleared, "拖曳": dragged_text},
    )
    await forget_seeks()
    await line(4, "button").focus()
    await page.keyboard.press("Enter")
    by_enter, _ = await in_list(lambda state: state["seeks"])
    await page.keyboard.press("ArrowDown")
    await page.keyboard.press("Space")
    by_space, _ = await in_list(lambda state: len(state["seeks"]) == 2)
    check(
        "鍵盤：時間標籤按 Enter、下鍵換句後按空白鍵都會跳，各跳一次，焦點留在按的那一句",
        by_enter["seeks"] == [12]
        and by_enter["focused"] == "4"
        and by_space["seeks"] == [12, 15]
        and by_space["focused"] == "5"
        and not by_space["paused"],
        {"Enter": by_enter, "下鍵＋空白鍵": by_space},
    )

    # --- 跳到別的時間，清單跟到那一句 ---
    async def seek(seconds):
        """拖時間軸、按左右鍵：換時間，不改播放或暫停。"""
        await page.evaluate("(at) => { document.querySelector('video').currentTime = at; }", seconds)

    def centered(state, index):
        return state["active"] == index and abs(state["fromMiddle"]) <= 5

    await open_long_video()
    await seek(121)
    state, followed = await in_list(lambda state: centered(state, 40))
    check("暫停時跳到別的時間：清單標示那一句，並捲到中間", followed and state["paused"], state)

    # 字幕一句接一句、中間沒有空檔：一句的開頭也正好是上一句的結尾
    at_start = []
    for index in (4, 5, 7):
        await seek(index * 3)
        await asyncio.sleep(0.3)
        at_start.append((await page.evaluate(YOUTUBE_STATE))["captions"])
    check(
        "暫停時跳到一句的開頭：畫面上的字幕就是那一句，不是上一句",
        all(text.startswith(f"Boat number {index + 1} ") for text, index in zip(at_start, (4, 5, 7))),
        at_start,
    )
    await seek(121)
    state, _ = await in_list(lambda state: centered(state, 40))

    list_box = await page.locator("#kiss-youtube-subtitle-list").bounding_box()
    await page.mouse.move(list_box["x"] + 20, list_box["y"] + 20)
    await seek(31)
    on_list, marked = await in_list(lambda now: now["active"] != 40)  # 第 10 句在畫面外，看不到標示
    await asyncio.sleep(0.4)
    still = await page.evaluate(YOUTUBE_LIST)
    await page.mouse.move(5, 690)
    after_leave, back_in_view = await in_list(lambda state: centered(state, 10))
    check(
        "滑鼠停在清單上：只換標示、不捲動；移開才捲到那一句",
        marked and still["scrollTop"] == state["scrollTop"] and back_in_view,
        {"停在清單上": [on_list, still], "移開": after_leave},
    )

    await page.evaluate("document.querySelector('.html5-video-player').classList.add('ad-showing')")
    await seek(1)
    await page.evaluate("document.querySelector('video').play()")
    await asyncio.sleep(0.6)
    in_ad = await page.evaluate(YOUTUBE_LIST)
    await page.evaluate("document.querySelector('video').pause()")
    await page.evaluate("document.querySelector('.html5-video-player').classList.remove('ad-showing')")
    await seek(91)
    after_ad, resumed = await in_list(lambda state: centered(state, 30))
    check(
        "播廣告時清單不跟著廣告的時間跑，廣告結束照常跟上",
        centered(in_ad, 10) and resumed,
        {"廣告中": in_ad, "廣告結束": after_ad},
    )

    # --- 停在單字上，說明在旁邊 ---
    async def glide(x, y):
        """用手移動滑鼠的速度，大約半秒才到：太快的話，說明在半路上關掉也看不出來。"""
        start_x, start_y = mouse
        for step in range(1, 26):
            await page.mouse.move(start_x + (x - start_x) * step / 25, start_y + (y - start_y) * step / 25)
            await asyncio.sleep(0.02)
        mouse[:] = x, y

    async def rest_on(word):
        # 模擬服務的譯文就是原文加上「譯：」，同一個字有兩個；取原文那一行的。
        # 譯文分段回來時字幕會整句重畫，剛好拿到換掉的那個節點就量不到，再量一次
        box = await until(page.locator(f'.kiss-caption-window [data-word="{word}"]').first.bounding_box, interval=0.05)
        await glide(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)

    async def in_tip(condition):
        """等到單字的說明符合條件。"""
        return await when(condition, YOUTUBE_WORD_TIP)

    await env["worker"].evaluate(FAKE_DICTIONARY)
    # 前面把字幕拖高過，放回原來的位置
    await find_options_page(context).evaluate("() => chrome.storage.local.remove('Cocogo_subtitle_pos')")
    await open_long_video()
    mouse = [5, 690]
    # 和 YouTube 一樣，播放器上面有搜尋列，下面還有內容、網頁可以捲
    await page.add_style_tag(content="body { padding-top: 90px; height: 2000px; align-items: flex-start; }")
    await page.evaluate("document.querySelector('video').play()")
    await rest_on("harbor")
    tip, opened = await in_tip(lambda state: state["word"] == "harbor")
    check(
        "停在單字上：說明就在字幕上面、對著那個字，沒有蓋住字幕",
        opened
        and 0 <= tip["caption"]["top"] - tip["card"]["bottom"] < 10
        and tip["card"]["left"] < tip["underlined"]["x"] < tip["card"]["right"]
        and tip["card"]["top"] >= 0,
        tip,
    )
    if opened:
        await glide(tip["card"]["x"], tip["card"]["y"])
    await asyncio.sleep(1)
    inside = await page.evaluate(YOUTUBE_WORD_TIP)
    for _ in range(3):
        await page.mouse.wheel(0, 400)
        await asyncio.sleep(0.2)
    scrolled = await page.evaluate(YOUTUBE_WORD_TIP)
    check(
        "滑鼠移進說明：說明還開著、影片還是暫停；滾輪捲的是說明裡面，網頁不動",
        inside["word"] == "harbor"
        and inside["paused"]
        and scrolled["scrolled"] > 0
        and scrolled["pageScrolled"] == 0,
        {"移進去": inside, "滾輪": scrolled},
    )
    example = page.locator(".kiss-word-example-sentence").first
    await example.scroll_into_view_if_needed()
    box = await example.bounding_box()
    await glide(box["x"] + 2, box["y"] + 8)
    await page.mouse.down()
    await glide(tip["card"]["right"] + 60, box["y"] + 8)
    await asyncio.sleep(0.6)
    outside = await page.evaluate(YOUTUBE_WORD_TIP)
    selected = await page.evaluate("getSelection().toString().trim()")
    await glide(box["x"] + 60, box["y"] + 8)
    await page.mouse.up()
    check(
        "按著滑鼠選例句、滑到說明外面：說明還開著、影片不動，選到的還是例句",
        outside["word"] == "harbor"
        and outside["paused"]
        and len(selected) > 10
        and " ".join((await example.text_content()).split()).startswith(selected),
        {"說明": outside["word"], "暫停": outside["paused"], "選到": selected[:80]},
    )
    await glide(5, 690)
    left, closed = await in_tip(lambda state: state["word"] is None and not state["paused"])
    lookups = await env["worker"].evaluate("() => self.__lookups")
    check(
        "移出來：說明關掉、影片接著播，從頭到尾只查一次",
        closed and lookups == ["harbor"],
        {"移出來": left, "查了": lookups},
    )

    await rest_on("sunrise")
    await in_tip(lambda state: state["word"] is not None)
    await rest_on("left")
    await in_tip(lambda state: state["word"] == "left")
    await asyncio.sleep(1.2)
    late = await page.evaluate(YOUTUBE_WORD_TIP)
    lookups = await env["worker"].evaluate("() => self.__lookups")
    check(
        "前一個字查得比較慢：回來以後，說明還是現在停的這個字",
        late["word"] == "left" and lookups == ["harbor", "sunrise", "left"],
        {"說明": late["word"], "查了": lookups},
    )
    await glide(5, 690)

    # --- 滑鼠沒有動，字幕、清單自己跑到它底下 ---
    async def looked_up():
        return len(await env["worker"].evaluate("() => self.__lookups"))

    async def play(speed=1):
        """播放影片：和使用者按空白鍵一樣，不動滑鼠。"""
        await page.evaluate(
            "(speed) => { const video = document.querySelector('video'); video.playbackRate = speed; video.play(); }",
            speed,
        )

    async def stay_until(at):
        """滑鼠不動，等影片播到第 at 秒；中途停住或說明打開就先回來。passed 是經過滑鼠底下的字。"""
        passed = []

        async def probe():
            state = await page.evaluate(
                """([x, y]) => {
                  const video = document.querySelector("video");
                  return {
                    time: video.currentTime,
                    paused: video.paused,
                    tip: !!document.querySelector(".kiss-word-tooltip"),
                    word: document.elementFromPoint(x, y)?.closest(".kiss-subtitle-word")?.dataset.word ?? null,
                  };
                }""",
                mouse,
            )
            if state["word"] and state["word"] not in passed:
                passed.append(state["word"])
            done = state["paused"] or state["tip"] or state["time"] >= at
            return {**state, "passed": passed} if done else None

        return await until(probe, timeout=15, interval=0.05) or {"passed": passed}

    await open_long_video()
    mouse[:] = 5, 690
    await play()
    await rest_on("harbor")
    await in_tip(lambda state: state["word"] == "harbor")
    count = await looked_up()
    await page.evaluate(
        "() => { window.__pauses = 0; document.querySelector('video').addEventListener('pause', () => { window.__pauses += 1; }); }"
    )
    await play(speed=2)
    closed, _ = await in_tip(lambda state: state["word"] is None)
    for shift in (1, -2, 2):  # 按空白鍵的時候，另一隻手多半還放在滑鼠上
        await page.mouse.move(mouse[0] + shift, mouse[1])
        await asyncio.sleep(0.4)
    watched = await stay_until(7.5)  # 換到第三句，滑鼠底下已經是別的字
    check(
        "停在字上查完、自己按播放：說明收掉；之後手抖動個一兩 px、換了兩句，影片一直播、不再查滑鼠底下的字",
        closed["word"] is None
        and watched.get("time", 0) >= 7.5
        and not watched["paused"]
        and not watched["tip"]
        and len(watched["passed"]) > 1
        and await looked_up() == count,
        {"說明": closed["word"], "之後": watched, "多查": await looked_up() - count},
    )
    await glide(5, 690)
    pauses = await page.evaluate("window.__pauses")
    check("看完把滑鼠移開：影片不會頓一下", pauses == 0, pauses)

    await open_long_video(7)
    spot = await until(page.locator('.kiss-caption-window [data-word="nobody"]').first.bounding_box, interval=0.05)
    await seek(4.5)  # 前一句比較短，那個位置是影片，不是字幕
    mouse[:] = 5, 690
    await glide(spot["x"] + spot["width"] / 2, spot["y"] + spot["height"] / 2)
    count = await looked_up()
    await play()
    covered = await stay_until(7.5)
    check(
        "換到比較長的一句，字幕自己跑到沒有動的滑鼠底下：影片照播，也不查那個字",
        covered["passed"] == ["nobody"]
        and not covered["paused"]
        and not covered["tip"]
        and await looked_up() == count,
        {"播到第 7.5 秒": covered, "多查": await looked_up() - count},
    )
    mouse[0] += 12
    await page.mouse.move(*mouse, steps=3)
    moved, opened = await in_tip(lambda state: state["word"] == "nobody" and state["paused"])
    check("這時移動滑鼠、停在字上：影片暫停，照樣查得到那個字", opened, moved)

    # YouTube 進全螢幕、換成劇院模式時會把整個播放器搬到網頁的另一個地方，瀏覽器不會送「滑鼠離開」
    move_player = """(() => {
      const player = document.querySelector(".html5-video-player");
      const place = document.createElement("div");
      document.body.prepend(place);
      place.append(player);
      return player;
    })()"""
    await page.evaluate(f"{move_player}.requestFullscreen()")
    entered, released = await in_tip(lambda state: state["word"] is None and not state["paused"])
    await glide(5, 5)
    await page.evaluate("document.exitFullscreen()")
    check("停在字上時進全螢幕：說明收掉、影片接著播，不會一直停著", released, entered)

    # 按 T 換成劇院模式：和全螢幕不同，沒有任何通知，只有播放器變大、字幕離開了沒有動的滑鼠
    await open_long_video()
    mouse[:] = 5, 690
    await play()
    await rest_on("harbor")
    _, opened = await in_tip(lambda state: state["word"] == "harbor" and state["paused"])
    await page.evaluate(f"void Object.assign({move_player}.style, {{ width: '960px', height: '540px' }})")
    wider, released = await in_tip(lambda state: state["word"] is None and not state["paused"])
    check("停在字上時換成劇院模式：說明收掉、影片接著播，不會一直停著", opened and released, wider)

    # 才剛碰到字、還沒開始查就按 F：說明不會隔一會兒才開在全螢幕的正中間
    await open_long_video()
    mouse[:] = 5, 690
    await play()
    await rest_on("harbor")
    await page.evaluate(f"{move_player}.requestFullscreen()")
    await asyncio.sleep(1.5)
    entered = await page.evaluate(YOUTUBE_WORD_TIP)
    await page.evaluate("document.exitFullscreen()")
    check("剛碰到字就進全螢幕：不會查那個字，影片照播", entered["word"] is None and not entered["paused"], entered)

    # 清單放在 #secondary-inner 裡；換頁之後位置一樣
    await open_long_video(31)
    await in_list(lambda state: centered(state, 10))
    box = await line(11).bounding_box()
    mouse[:] = 5, 690
    count = await looked_up()
    await glide(box["x"] + 30, box["y"] + 8)
    await page.mouse.down()
    await page.mouse.up()
    await play(speed=2)
    state, followed = await when(lambda state: centered(state, 13), YOUTUBE_LIST, timeout=8)
    check(
        "在清單點一句跳過去、手不動：清單接著跟播放捲，也不查滑鼠底下的字",
        followed and not state["paused"] and await looked_up() == count,
        {"清單": state, "多查": await looked_up() - count},
    )

    await page.mouse.move(5, 690)
    await page.goto(f"{YOUTUBE_ORIGIN}/watch?v={pages.YOUTUBE_LONG_VIDEO}&cc=off")
    await page.wait_for_selector(".kiss-subtitle-button", timeout=10000)
    await page.evaluate("(seconds) => window.__loadSeekable(seconds)", len(long_lines) * 3)
    await seek(31)
    await page.mouse.move(list_box["x"] + 60, list_box["y"] + 120)
    # 打開 CC，清單這時才在滑鼠底下出現（和點了右邊的推薦影片、手沒有動一樣）
    await page.evaluate("document.querySelector('button.ytp-subtitles-button').click()")
    await page.wait_for_selector(".kiss-youtube-item", timeout=10000)
    first, shown = await in_list(lambda state: centered(state, 10))
    await seek(121)
    state, followed = await in_list(lambda state: centered(state, 40))
    check(
        "清單在沒有動的滑鼠底下出現：照樣跟著播放捲",
        shown and followed,
        {"剛出現": first, "跳到別的時間": state},
    )
    # 觸控板兩指捲動只有滾輪事件，滑鼠沒有移動
    await page.mouse.wheel(0, 500)
    await asyncio.sleep(0.5)
    scrolled = await page.evaluate(YOUTUBE_LIST)
    await seek(124)
    await asyncio.sleep(0.8)
    kept = await page.evaluate(YOUTUBE_LIST)
    await page.mouse.move(5, 690)
    left, returned = await in_list(lambda state: centered(state, 41))
    check(
        "滑鼠不動、用滾輪捲清單：換句時留在捲到的地方，移開才跟上",
        scrolled["scrollTop"] > state["scrollTop"] + 300 and kept["scrollTop"] == scrolled["scrollTop"] and returned,
        {"跟著播放": state, "捲了": scrolled, "換句": kept, "移開": left},
    )

    # 撥一下觸控板，還在滑行時滑鼠就離開清單：瀏覽器會繼續把滾輪送到清單上
    await page.evaluate(
        """() => {
          window.__lateWheels = 0;
          let left = false;
          const list = document.querySelector("#kiss-youtube-subtitle-list-container");
          list.addEventListener("mouseenter", () => { left = false; });
          list.addEventListener("mouseleave", () => { left = true; });
          list.addEventListener("wheel", () => { window.__lateWheels += left ? 1 : 0; });
        }"""
    )
    await page.mouse.move(list_box["x"] + 60, list_box["y"] + 120, steps=4)
    cdp = await context.new_cdp_session(page)
    fling = asyncio.create_task(
        cdp.send(
            "Input.synthesizeScrollGesture",
            {
                "x": list_box["x"] + 60,
                "y": list_box["y"] + 120,
                "yDistance": -900,
                "speed": 900,
                "gestureSourceType": "mouse",
            },
        )
    )
    await asyncio.sleep(0.4)
    await page.mouse.move(5, 690, steps=4)
    await fling
    await asyncio.sleep(0.4)
    late = await page.evaluate("window.__lateWheels")
    await seek(31)
    state, followed = await in_list(lambda state: centered(state, 10))
    check(
        "清單還在滑行時滑鼠就離開：滾輪晚到也不算在看清單，照樣跟著播放捲",
        late > 0 and followed,
        {"離開之後才到的滾輪": late, "清單": state},
    )

    # --- 金鑰有問題、翻譯停了：通知 8 秒就收掉，錯過的人從選單也看得到 ---
    await page.mouse.move(5, 690)
    mock("/__mode?m=http401")
    # 換一部還沒翻過的影片：翻過的句子有快取，不會送出去
    await page.goto(f"{YOUTUBE_ORIGIN}/watch?v={pages.YOUTUBE_NEXT_VIDEO}")
    await page.wait_for_selector(".kiss-subtitle-button", timeout=10000)
    await page.click(".kiss-subtitle-button")

    async def stopped():
        shown = await status.inner_text()
        return shown if "已停止翻譯" in shown else None

    reason = await until(stopped, timeout=10) or await status.inner_text()
    check(
        "金鑰不正確：選單最下面寫著原因和怎麼辦，不是「字幕已就緒」",
        "API 金鑰不正確" in reason and "重新整理頁面" in reason and "字幕已就緒" not in reason,
        reason,
    )
    mock("/__mode?m=ok")

    check("頁面沒有 JS 錯誤", not env["errors"], env["errors"])
    await env["context"].close()


# 背景頁與設定頁：記下每個對外請求的網址，以及請求指定的 Cookie 處理方式（fetch 的 credentials）。
# 測試環境連不到外部網站，Bing 字典由這裡回一筆帶發音的詞條（音檔要等查到了才會去拿），其他的照樣送出、連線失敗。
RECORD_CREDENTIALS = """() => {
  if (globalThis.__e2eCredentials) return;
  globalThis.__e2eCredentials = [];
  const entry = `<html><body>
    <div class="qdef"><div class="hd_area"><div id="headword"><h1><strong>word</strong></h1></div></div>
    <ul><li><span class="pos">n.</span><span class="def">解釋</span></li></ul></div>
    <div><div>US [wɜrd]</div><div><a id="bigaud_us" data-mp3link="/dict/mediamp3?blob=word"></a></div></div>
  </body></html>`;
  const original = globalThis.fetch;
  globalThis.fetch = function (input, init, ...rest) {
    const url = new URL(String((input && input.url) || input), location.href);
    if (url.protocol.startsWith("http")) {
      globalThis.__e2eCredentials.push([url.origin + url.pathname, (init && init.credentials) || "沒有指定"]);
    }
    if (url.hostname === "www.bing.com" && url.pathname === "/dict/search") {
      return Promise.resolve(new Response(entry, { headers: { "content-type": "text/html; charset=utf-8" } }));
    }
    return original.call(this, input, init, ...rest);
  };
}"""

RECORDED_CREDENTIALS = "() => globalThis.__e2eCredentials || []"

# 每一段加幾個字：翻過的文字會直接用快取，不會再問服務。第一段再放一張網頁自己的圖
FRESH_PARAGRAPHS = """(picture) => {
  document.querySelectorAll("h1, p").forEach((el, index) => el.append(` Boat ${index + 1} is back.`));
  document.querySelector("#p1").insertAdjacentHTML("beforeend", `<img alt="map" src="${picture}">`);
}"""

# 所有譯文裡的圖片、影片，以及服務自己加的粗體字
IN_TRANSLATIONS = """() => {
  const all = (selector) => [...document.querySelectorAll("cocogo-t")].flatMap((el) => [...el.querySelectorAll(selector)]);
  return {
    pictures: all("img").map((img) => img.getAttribute("src")),
    videos: all("video").length,
    bold: all("b").filter((b) => b.textContent === "！").length,
  };
}"""


async def scenario_no_cookies(playwright, opts):
    print(
        "30. 連線不附 Cookie、不存對方給的 Cookie，回覆、訂閱的規則、匯入的規則檔裡夾帶的圖片一張都不載入；"
        "讀模型清單時，金鑰只送給「API 網址」那一家；收藏的中文字不送去查輸入建議"
    )
    article = URLS["web"] + "/article.html"

    # 使用者開過（或登入過）那個服務的網站，瀏覽器裡就會有它的 Cookie
    known = [
        {"name": "e2e_login", "value": "1", "url": URLS["ai"], "httpOnly": True, "sameSite": "Lax"},
        {"name": "e2e_strict", "value": "1", "url": URLS["ai"], "sameSite": "Strict"},
    ]

    async def cookie_names(context):
        return sorted(cookie["name"] for cookie in await context.cookies(URLS["ai"]))

    for stream in (True, False):
        label = "串流" if stream else "非串流"
        env = await start(playwright, opts, "ok", stream)
        page, context, worker = env["page"], env["context"], env["worker"]
        await context.add_cookies(known)
        await page.goto(URLS["ai"] + "/__cookie")
        attached = json.loads(await page.evaluate("document.body.innerText"))["cookie"]
        check(
            f"{label}：先確認瀏覽器裡有這個服務的 Cookie（自己打開它的網址時會附上）",
            "e2e_login=1" in attached and "e2e_strict=1" in attached,
            attached,
        )
        await page.goto(article)
        await asyncio.sleep(1.0)  # 等內容腳本啟動
        await send_action(worker, URLS["web"], "toggle_translate")
        items = await settled_paragraphs(page)
        log = mock("/__log")
        check(
            f"{label}：翻譯照常，送到服務的每個請求都沒有附 Cookie",
            len(items) == 7
            and all(i["own"] and not i["retry"] for i in items)
            and bool(log)
            and all(e["cookie"] == "" and e["stream"] == stream for e in log),
            [(e["stream"], e["cookie"]) for e in log],
        )
        names = await cookie_names(context)
        check(
            f"{label}：服務回覆時要瀏覽器存的 Cookie 沒有存下來，原本的也沒有被動到",
            names == ["e2e_login", "e2e_strict"],
            names,
        )

        # 瀏覽器載入圖片一定會附上 Cookie，網址裡還能夾帶翻譯的內容，所以服務自己寫的圖片根本不能出現在網頁裡
        mock("/__mode?m=pictures")
        await page.goto(article)
        await page.evaluate(FRESH_PARAGRAPHS, pages.GIF)
        await asyncio.sleep(1.0)
        await send_action(worker, URLS["web"], "toggle_translate")
        items = await settled_paragraphs(page)
        await asyncio.sleep(0.5)  # 要載入的話，這時已經送出去了
        shown, loaded = await page.evaluate(IN_TRANSLATIONS), mock("/__pictures")
        check(
            f"{label}：譯文裡夾帶的圖片、背景圖、影片封面一個都沒有載入；文字格式和網頁自己的圖照舊",
            len(items) == 7
            and all(i["own"] and not i["retry"] for i in items)
            and shown == {"pictures": [pages.GIF], "videos": 0, "bold": 7}
            and loaded == [],
            {"譯文裡": shown, "載入了": loaded},
        )
        mock("/__mode?m=ok")
        if stream:
            await env["context"].close()

    options = find_options_page(context)
    site = URLS["web"].split("//", 1)[1]

    async def translated_text(paragraph_ids, added):
        """重新開一次文章再翻譯，回傳這幾段畫面上的字。每段後面加一句：翻過的文字會直接用快取，不會再問服務。"""
        mock("/__reset")
        await page.goto(article)
        await page.evaluate("(text) => document.querySelectorAll('p').forEach((p) => p.append(text))", added)
        await asyncio.sleep(1.0)
        await send_action(worker, URLS["web"], "toggle_translate")

        async def quiet():
            return await page.evaluate(
                "() => document.querySelectorAll('cocogo-t').length > 3 && !document.querySelector('cocogo-t [aria-busy]')"
            )

        await until(quiet, timeout=10)
        await asyncio.sleep(0.5)
        return {
            name: re.sub(r"\s+", " ", await page.locator(f"#{name}").inner_text()).strip()
            for name in paragraph_ids
        }

    # --- 回覆裡的標籤：拿掉會載入檔案的，但字不能跟著不見 ---
    hidden = await options.evaluate(PATCH_GLOBAL_RULE, ["Cocogo_rules_v", {"transOnly": "true"}])
    mock("/__mode?m=tags")
    shown = await translated_text(["p1", "p2", "p5", "p6"], " Come and see.")
    loaded = mock("/__pictures")
    failed = await page.evaluate("() => [...document.querySelectorAll('.cocogo-retry')].map((icon) => icon.closest('p').id)")
    mock("/__mode?m=ok")
    again = None
    if failed == ["p6"]:

        async def retried():
            text = re.sub(r"\s+", " ", await page.locator("#p6").inner_text()).strip()
            return text if text.startswith("譯：") else None

        # 只有一張圖片的那份回覆已經在快取裡：重試要重新問服務，不能又拿到它
        await page.locator("#p6 .cocogo-retry").click()
        again = await until(retried, timeout=8)
    check(
        "回覆裡寫了標籤：沒收尾的 <title> 後面、表頭、公式的字都在；只回一張圖片的那一段留著原文，按重試圖示就重新翻好",
        hidden == 1
        and shown
        == {
            "p1": "使用 <title> 元素來設定網頁的標題。",
            "p2": "名單： 船名 海鷗號",
            "p5": "公式 x=2 完",
            "p6": "When the sun went down, lanterns were lit along the narrow streets. Come and see.",
        }
        and loaded == []
        and again == "譯：When the sun went down, lanterns were lit along the narrow streets. Come and see.",
        {"畫面上": shown, "載入了": loaded, "有重試圖示的": failed, "重試之後": again},
    )
    await options.evaluate(PATCH_GLOBAL_RULE, ["Cocogo_rules_v", {"transOnly": "false"}])

    # --- 訂閱的規則：專業術語和它的樣式是別人寫的，不能讓瀏覽器去抓檔案，也不能把後面的譯文當成網址送出去 ---
    setting = await get_setting(options)
    setting["thirdPartyConsent"] = "granted"  # 沒選過的話，設定頁一打開就先問這件事，按不到後面的東西
    own_lists = setting["subrulesList"]
    setting["subrulesList"] = [{"url": f"{URLS['ai']}/rules.json?site={site}", "selected": True}]
    await put_setting(options, setting)
    shown = await translated_text(["p1", "p2"], " Come back soon.")
    loaded = mock("/__pictures")
    check(
        "訂閱的規則：專業術語照樣替換，裡面夾帶的標籤只是文字，沒有載入任何東西",
        f'<img src="{URLS["ai"]}/picture/term?q= was silent before dawn' in shown["p1"]
        and "while the 海鷗 circled" in shown["p2"]
        and loaded == [],
        {"譯文": shown, "載入了": loaded},
    )

    # --- 匯入的規則檔也可能是別人給的：樣式裡會載入檔案的寫法不留，而且要說 ---
    await options.goto("about:blank")
    await options.goto(f"chrome-extension://{env['ext_id']}/options.html#/rules")
    await options.get_by_role("tab", name="個人規則").click()
    rule = {"pattern": site, "injectCss": f"p{{line-height:2;background:url({URLS['ai']}/picture/imported)}}"}
    await options.set_input_files(
        'input[type="file"]',
        files=[{"name": "rules.json", "mimeType": "application/json", "buffer": json.dumps([rule]).encode()}],
    )
    told = options.get_by_text("已移除規則樣式中會載入外部資源的寫法", exact=False)
    said = bool(await until(told.count, timeout=4))
    mock("/__reset")
    await page.goto(article)
    await asyncio.sleep(1.5)
    line_height = await page.evaluate(
        "() => { const s = getComputedStyle(document.querySelector('#p1')); return parseFloat(s.lineHeight) / parseFloat(s.fontSize); }"
    )
    loaded = mock("/__pictures")
    check(
        "匯入的規則檔：樣式裡的背景圖片沒有載入，其他樣式照用，也告訴使用者拿掉了什麼",
        said and loaded == [] and line_height == 2,
        {"有說": said, "行高": line_height, "載入了": loaded},
    )
    setting = await get_setting(options)
    setting["subrulesList"] = own_lists  # 後面的項目不用那份清單
    await put_setting(options, setting)

    # --- 查單字：字典、發音音檔、英文建議都指定不附 Cookie（要同意使用第三方服務才查，前面已經同意了） ---
    await page.goto(article)
    await asyncio.sleep(1.0)
    await worker.evaluate(RECORD_CREDENTIALS)
    word = await page.evaluate(FIND_WORD, [r"\b[a-z]{6,}\b", 0, 0, 10000, 10000])
    await page.mouse.dblclick(word["x"], word["y"])
    await asyncio.sleep(0.5)
    await worker.evaluate(PRESS_OPEN_TRANBOX)

    async def audio_requested():
        recorded = await worker.evaluate(RECORDED_CREDENTIALS)
        return any("mediamp3" in url for url, _ in recorded)

    await until(audio_requested, timeout=8)
    await asyncio.sleep(0.5)
    recorded = await worker.evaluate(RECORDED_CREDENTIALS)
    asked = {url for url, _ in recorded}
    check(
        "查單字：字典、發音音檔、英文建議和翻譯服務的請求，每一個都指定不附 Cookie",
        {
            "https://www.bing.com/dict/search",
            "https://www.bing.com/dict/mediamp3",
            "https://dict.youdao.com/suggest",
            URLS["ai"] + "/v1/chat/completions",
        }
        <= asked
        and all(credentials == "omit" for _, credentials in recorded),
        recorded,
    )

    # --- AI 字典：回覆是 Markdown，裡面的圖片也不能載入 ---
    setting = await get_setting(options)
    setting["tranboxSetting"]["aiDictApiSlug"] = "OpenAI"
    await put_setting(options, setting)
    mock("/__reset")
    mock("/__mode?m=pictures")
    await page.goto(article)
    await asyncio.sleep(1.0)
    word = await page.evaluate(FIND_WORD, [r"\b[a-z]{6,}\b", 0, 0, 10000, 10000])
    await page.mouse.dblclick(word["x"], word["y"])
    await asyncio.sleep(0.5)
    await worker.evaluate(PRESS_OPEN_TRANBOX)
    box = page.locator("#cocogo-box")
    await box.get_by_role("tab", name="AI 字典").click()
    note = box.get_by_text(mock_ai.PICTURE_NOTE)
    answered = await until(note.count, timeout=8) or await box.get_by_text("停船的地方").count()
    await asyncio.sleep(0.5)
    loaded = mock("/__pictures")
    check(
        "AI 字典：回覆裡的圖片沒有載入，寫出它的說明文字",
        answered == 1 and loaded == [] and await box.locator('img[src*="/picture/"]').count() == 0,
        {"說明文字": answered, "載入了": loaded},
    )
    opened = len(context.pages)
    await box.get_by_text(mock_ai.LINK_IN_DICTIONARY).click()

    async def new_tab():
        return len(context.pages) > opened

    in_new_tab = await until(new_tab, timeout=4)
    check(
        "AI 字典：點回覆裡的連結開新分頁，正在讀的網頁還在",
        in_new_tab and page.url == article,
        {"分頁數": (opened, len(context.pages)), "這個分頁": page.url},
    )
    for extra_page in context.pages[opened:]:
        await extra_page.close()
    mock("/__mode?m=ok")

    # --- 模型清單：服務類型選 OpenAI、「API 網址」改成別家，「模型清單網址」還是預設的那一個 ---
    await options.goto("about:blank")
    await options.goto(f"chrome-extension://{env['ext_id']}/options.html#/apis?api=OpenAI")
    await options.locator('input[name="model"]').click()

    async def listed():
        return mock("/__lists")

    lists = await until(listed, timeout=5) or []
    recorded = await worker.evaluate(RECORDED_CREDENTIALS)
    check(
        "讀模型清單：金鑰送到「API 網址」那一家，沒有附 Cookie",
        [(e["auth"], e["cookie"]) for e in lists] == [(f"Bearer {TEST_API_KEY}", "")],
        lists,
    )
    check(
        "讀模型清單：沒有把金鑰送到服務類型原本的那一家（api.openai.com）",
        not [url for url, _ in recorded if "openai.com" in url],
        [url for url, _ in recorded if url.endswith("/models")],
    )
    listing = options.get_by_role("option", name=mock_ai.MODELS[0])
    check("讀到的是那一家的型號", await until(listing.count, timeout=4) == 1)
    names = await cookie_names(context)
    check("讀過模型清單之後，也沒有存下對方給的 Cookie", names == ["e2e_login", "e2e_strict"], names)

    # --- 收藏詞彙：展開中文字只查漢典；輸入建議只問英文單字（隱私權政策是這樣寫的） ---
    await options.add_init_script(f"({RECORD_CREDENTIALS})()")
    await options.evaluate(
        "(words) => chrome.storage.local.set({ Cocogo_words: words })",
        json.dumps({"港": {"createdAt": 1}, "lantern": {"createdAt": 2}, "old harbor": {"createdAt": 3}}),
    )
    setting = await get_setting(options)
    setting["tranboxSetting"]["aiDictApiSlug"] = "-"  # 只看內建字典
    await put_setting(options, setting)
    await options.goto("about:blank")
    await options.goto(f"chrome-extension://{env['ext_id']}/options.html#/words")
    await asyncio.sleep(1.5)  # 設定頁打開時會檢查新版本，等它問完

    async def asked_when_opened(saved_word):
        """展開收藏的這個字之後，設定頁和背景頁連去的網站。"""
        contexts = (worker, options)
        before = [len(await context.evaluate(RECORDED_CREDENTIALS)) for context in contexts]
        await options.locator(".MuiAccordionSummary-root").filter(has_text=saved_word).click()
        await asyncio.sleep(1.5)
        return sorted(
            {
                url.split("/")[2]
                for context, seen in zip(contexts, before)
                for url, _ in (await context.evaluate(RECORDED_CREDENTIALS))[seen:]
            }
        )

    chinese, english = await asked_when_opened("港"), await asked_when_opened("lantern")
    check(
        "收藏詞彙：展開「港」只問漢典，沒有送到有道；展開英文單字才問 Bing 字典和有道的輸入建議",
        chinese == ["zdic.net"] and english == ["dict.youdao.com", "www.bing.com"],
        {"港": chinese, "lantern": english},
    )
    phrase = await asked_when_opened("old harbor")
    panel = options.locator(".MuiAccordion-root").filter(has_text="old harbor").locator(".MuiAccordionDetails-root")
    said = (await panel.inner_text()).strip()
    check(
        "收藏詞彙：片語沒有字典可以查，寫出「查不到」，不是一塊空白，也沒有送出去",
        phrase == [] and said == "查不到這個字。",
        {"送到": phrase, "寫著": said},
    )

    # --- 設定頁自己抓的檔案（「關於」的說明、檢查新版本） ---
    await options.goto("about:blank")
    await options.goto(f"chrome-extension://{env['ext_id']}/options.html#/about")

    async def both_files():
        recorded = await options.evaluate(RECORDED_CREDENTIALS)
        kinds = {url.rsplit(".", 1)[-1] for url, _ in recorded}
        return recorded if {"md", "txt"} <= kinds else None

    recorded = await until(both_files, timeout=6) or await options.evaluate(RECORDED_CREDENTIALS)
    check(
        "設定頁下載說明文件、檢查新版本：都指定不附 Cookie",
        len(recorded) >= 2 and all(credentials == "omit" for _, credentials in recorded),
        recorded,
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
    "24": scenario_page_panel,
    "25": scenario_page_errors_and_skim,
    "26": scenario_lookup_box,
    "27": scenario_youtube_menu_and_list,
    "28": scenario_settings_search_and_menus,
    "29": scenario_reading_place,
    "30": scenario_no_cookies,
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
