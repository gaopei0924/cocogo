#!/usr/bin/env python3
"""Cocogo 升級測試：同一個瀏覽器裡先載入舊建置，再換成新建置。

run.py 每一組都從全新安裝開始，測不到「已經用了一陣子的安裝換成新版」會怎樣。
這支腳本先用舊建置填好設定、翻譯一頁（留下舊版的設定、規則快取與譯文快取），
再把同一個資料夾換成新建置，在擴充功能頁按「重新載入」（跟換上 build/chrome 之後的做法一樣），
檢查跑的是新建置、設定還在、翻譯正常。

未封裝擴充功能的 ID 由資料夾路徑決定，所以新舊建置輪流放進同一個暫存資料夾，
設定才會沿用；不會動到 --old、--new 指到的資料夾。

不要改成關掉 Chrome、用同一個設定檔重開：Chrome for Testing 151 以 --load-extension 重開時，
擴充功能每次收到的都是全新安裝（onInstalled 的 reason 是 install），而且背景程式還是舊建置的，
資料夾裡已經換成新建置也一樣（2026-12-04 查到）。

用法（在 repo 根目錄）：

    cp -R build/chrome /tmp/cocogo-old       # 換上新建置之前，先留一份目前在用的
    pnpm build:chrome
    python3 e2e/upgrade.py --old /tmp/cocogo-old --chrome /usr/bin/google-chrome
"""

import argparse
import asyncio
import json
import os
import shutil
import sys
import tempfile
import time
from pathlib import Path

from playwright.async_api import async_playwright

import mock_ai
import pages
import run
from run import check, mock


def parse_args():
    parser = argparse.ArgumentParser(description="Cocogo 升級測試")
    parser.add_argument("--old", required=True, help="舊建置的資料夾（裡面要有 manifest.json）")
    parser.add_argument(
        "--new",
        default=str(run.REPO_ROOT / "build" / "chrome"),
        help="新建置的資料夾（預設 build/chrome）",
    )
    parser.add_argument(
        "--chrome",
        default=os.environ.get("COCOGO_E2E_CHROME", ""),
        help="Chrome／Chromium 執行檔；不給就用 Playwright 內建的 Chromium",
    )
    parser.add_argument("--headed", action="store_true", help="顯示瀏覽器視窗")
    opts = parser.parse_args()
    for name in ("old", "new"):
        folder = Path(getattr(opts, name)).resolve()
        if not (folder / "manifest.json").is_file():
            parser.error(f"--{name} 指到的 {folder} 裡沒有 manifest.json")
        setattr(opts, name, folder)
    return opts


def manifest_version(folder):
    """manifest 的版本號，例如 (2, 2, 0)。"""
    version = json.loads((folder / "manifest.json").read_text(encoding="utf-8"))["version"]
    return tuple(int(part) for part in version.split("."))


def build_label(folder):
    """建置識別；11/19 之前的建置沒有 build-info.json，只有版本號。"""
    info_file = folder / "build-info.json"
    if info_file.is_file():
        return json.loads(info_file.read_text(encoding="utf-8")).get("id", "")
    return ""


async def chapters_translated(page):
    """仿 Kobo 頁面的兩章都翻完（每章的容器數對、沒有載入中或重試），外殼沒有被翻。"""
    probe_js = """[
      document.querySelectorAll("cocogo-t").length,
      document.querySelectorAll("cocogo-t [aria-busy]").length,
      document.querySelectorAll(".cocogo-retry").length,
    ]"""

    async def probe():
        try:
            top = await page.main_frame.evaluate('document.querySelectorAll("cocogo-t").length')
            chapters = [
                await frame.evaluate(probe_js) for frame in page.frames if frame != page.main_frame
            ]
        except Exception:  # noqa: BLE001  章節換頁中
            return None
        done = top == 0 and chapters == [[pages.WRAPPERS_PER_CHAPTER, 0, 0]] * 2
        return (top, chapters) if done else None

    return await run.until(probe, timeout=12)


async def reload_extension(context, manager, ext_id):
    """在擴充功能頁（manager）按「重新載入」，回傳（新的 service worker，擴充功能頁上的資訊）。

    跟使用者換版的做法一樣：新建置放進同一個資料夾後重新載入，擴充功能收到的 onInstalled 是
    update，背景程式換成新建置。未封裝的擴充功能要在開發人員模式下重新載入，沒開的話 Chrome
    會把它停用（停用原因 unsupportedDeveloperExtension），所以先打開開發人員模式。
    """
    await manager.evaluate(
        "chrome.developerPrivate.updateProfileConfiguration({inDeveloperMode: true})"
    )
    async with context.expect_event("serviceworker", timeout=15000) as started:
        await manager.evaluate(
            "(id) => chrome.developerPrivate.reload(id, {failQuietly: true})", ext_id
        )
    worker = await started.value
    info = await manager.evaluate(
        "(id) => chrome.developerPrivate.getExtensionInfo(id)"
        ".then((info) => ({state: info.state, version: info.version}))",
        ext_id,
    )
    return worker, info


# 背景頁上次每日整理的時間（src/config/storage.js 的 STOKEY_HOUSEKEEPING_AT），只存在這台裝置
HOUSEKEEPING_KEY = "Cocogo_housekeeping_at"
# 背景頁啟動後延後幾秒才檢查要不要每日整理（src/background.js 的 HOUSEKEEPING_DELAY）
HOUSEKEEPING_DELAY = 5.0


async def housekeeping_at(page):
    """擴充功能頁面（設定頁或 service worker）讀到的上次每日整理時間（毫秒）。"""
    return await page.evaluate(
        "(key) => chrome.storage.local.get(key).then((r) => r[key])", HOUSEKEEPING_KEY
    )


# 擴充功能失效後舊分頁上方的「請重新整理頁面」提示（src/libs/reloadHint.js 的 RELOAD_HINT_ID）
RELOAD_HINT_ID = "cocogo-reload-hint"
HAS_HINT_JS = f'!!document.getElementById("{RELOAD_HINT_ID}")'


async def page_runtime_errors(manager, ext_id, prefixes):
    """擴充功能頁「錯誤」裡，發生在這些網址的頁面上的紀錄（也就是內容腳本的錯誤）。"""
    errors = await manager.evaluate(
        "(id) => chrome.developerPrivate.getExtensionInfo(id)"
        ".then((info) => (info.runtimeErrors || []).map((e) => ({message: e.message, url: e.contextUrl || ''})))",
        ext_id,
    )
    return [error for error in errors if any(error["url"].startswith(p) for p in prefixes)]


async def orphaned_tabs(context, manager, worker, ext_id, kobo, article):
    """C. 分頁開著的時候擴充功能又重新載入一次（同一份新建置）：舊分頁裡的內容腳本失效。

    舊分頁要安靜收工：已經翻好的譯文留著、不畫重試圖示、擴充功能頁的「錯誤」不多出紀錄；
    讀者正在翻譯的分頁在頂層顯示一次「請重新整理頁面」，章節 iframe 裡不畫；沒在用的分頁不提示。
    這一段要舊建置本身已經有這些處理，所以用新建置換新建置。
    """
    print("C. 分頁開著時擴充功能又重新載入一次：舊分頁的內容腳本失效")
    prefixes = (run.KOBO_ORIGIN, run.URLS["web"])
    idle = await context.new_page()
    await idle.goto(article)
    await asyncio.sleep(1.0)

    # 對照組：先確定擴充功能頁真的收得到這個擴充功能的錯誤，下面「沒有多出紀錄」才有意義
    try:
        await manager.evaluate(
            "(id) => chrome.developerPrivate.updateExtensionConfiguration("
            "{extensionId: id, errorCollection: true})",
            ext_id,
        )
    except Exception as err:  # noqa: BLE001  舊版 Chrome 沒有這個設定，預設就會收
        print(f"   （沒辦法打開錯誤收集：{str(err)[:80]}）")
    await worker.evaluate("() => { setTimeout(() => { throw new Error('cocogo-e2e-probe'); }, 0); }")

    async def probe_recorded():
        errors = await manager.evaluate(
            "(id) => chrome.developerPrivate.getExtensionInfo(id)"
            ".then((info) => (info.runtimeErrors || []).map((e) => e.message))",
            ext_id,
        )
        return any("cocogo-e2e-probe" in message for message in errors)

    check("對照組：擴充功能頁收得到這個擴充功能的錯誤", bool(await run.until(probe_recorded, timeout=6)))
    before = await page_runtime_errors(manager, ext_id, prefixes)

    worker, _ = await reload_extension(context, manager, ext_id)
    await asyncio.sleep(1.0)

    # 讀者回到 Kobo 分頁、點了一下頁面：舊的內容腳本發現自己失效
    await kobo.bring_to_front()
    await kobo.click("#shellp")
    shown = await run.until(lambda: kobo.main_frame.evaluate(HAS_HINT_JS), timeout=6)
    check("正在翻譯的 Kobo 分頁：頂層出現「請重新整理頁面」提示", bool(shown))
    hint_text = await kobo.main_frame.evaluate(
        f'document.getElementById("{RELOAD_HINT_ID}")?.shadowRoot?.textContent || ""'
    )
    check("提示是介面語言（繁體中文），有重新整理的按鈕", "重新整理" in hint_text, hint_text)
    chapters = [frame for frame in kobo.frames if frame != kobo.main_frame]
    in_chapters = [await frame.evaluate(HAS_HINT_JS) for frame in chapters]
    check("章節 iframe 裡不畫提示（會讓閱讀器多量一頁）", not any(in_chapters), in_chapters)
    check(
        "已經翻好的譯文留著，沒有載入中的容器，也沒有重試圖示",
        bool(await chapters_translated(kobo)),
    )

    # 翻到新的一章：新的 iframe 拿到的是新建置的內容腳本，頂層的提示還是只有一個
    await kobo.evaluate(
        "([n, kind, markup]) => window.addChapter(n, kind, markup)",
        [3, pages.XHTML, pages.chapter(3)],
    )
    await asyncio.sleep(2.5)
    hints = await kobo.main_frame.evaluate(
        f'document.querySelectorAll("#{RELOAD_HINT_ID}").length'
    )
    new_chapter = [frame for frame in kobo.frames if frame != kobo.main_frame][-1]
    check(
        "翻到新的一章之後：提示還是只有一個，新章節裡沒有",
        hints == 1 and not await new_chapter.evaluate(HAS_HINT_JS),
        hints,
    )
    # 視窗大小改變：以前舊分頁每次都寫一次翻譯框位置，寫不進去就多一筆錯誤
    await kobo.set_viewport_size({"width": 1100, "height": 760})
    await asyncio.sleep(1.5)

    # 沒在用 Cocogo 的分頁：點了也不提示，否則每次更新每個開著的分頁都會跳出來
    await idle.bring_to_front()
    await idle.click("h1")
    await asyncio.sleep(1.5)
    check("沒在翻譯的分頁不提示", not await idle.evaluate(HAS_HINT_JS))

    await asyncio.sleep(1.0)
    after = await page_runtime_errors(manager, ext_id, prefixes)
    check(
        "舊分頁的內容腳本沒有在擴充功能頁的「錯誤」留下紀錄",
        len(after) == len(before),
        [error["message"][:120] for error in after[len(before):]],
    )

    # 按提示上的按鈕重新整理：之後一切照常
    await kobo.bring_to_front()
    async with kobo.expect_navigation():
        await kobo.locator(f"#{RELOAD_HINT_ID} button").first.click()
    await asyncio.sleep(1.5)
    await run.send_action(worker, run.KOBO_ORIGIN, "toggle_translate")
    check(
        "按「重新整理頁面」之後又能翻譯，提示也不見了",
        bool(await chapters_translated(kobo)) and not await kobo.main_frame.evaluate(HAS_HINT_JS),
    )
    await idle.close()


async def main():
    opts = parse_args()
    work = Path(tempfile.mkdtemp(prefix="cocogo-upgrade-"))
    opts.ext = str(work / "ext")
    profile = str(work / "profile")
    _, run.URLS["ai"] = mock_ai.start()
    _, run.URLS["web"] = pages.start()
    article = run.URLS["web"] + "/article.html"

    def install(folder):
        shutil.rmtree(opts.ext, ignore_errors=True)
        shutil.copytree(folder, opts.ext)

    async with async_playwright() as playwright:
        print(f"A. 舊建置：{opts.old}（{build_label(opts.old) or '沒有建置識別'}）")
        install(opts.old)
        mock("/__reset")
        mock("/__mode?m=ok")
        context, worker, old_id = await run.launch(playwright, opts, profile=profile)
        options, _ = await run.options_page(context, old_id)

        def patch(setting):
            setting["minLength"] = 3  # 不是預設值的欄位，升級後應該原樣留著

        await run.configure(options, stream=True, patch=patch)
        before = await run.get_setting(options)
        page = await context.new_page()
        await page.goto(article)
        await asyncio.sleep(1.0)
        await run.send_action(worker, run.URLS["web"], "toggle_translate")
        items = await run.settled_paragraphs(page)
        check(
            "舊建置本身能翻譯（舊的設定與快取確實寫進設定檔了）",
            bool(items) and all(item["text"] for item in items),
            [item["id"] for item in items if not item["text"]],
        )
        # 換版前關掉舊建置留下的分頁（設定頁、文章），之後出現的設定頁就一定是新建置打開的。
        # 先開好擴充功能頁再關，瀏覽器才不會因為一個分頁都沒有而結束。
        manager = await context.new_page()
        await manager.goto("chrome://extensions/")
        await manager.wait_for_load_state("domcontentloaded")
        for leftover in [tab for tab in context.pages if tab is not manager]:
            await leftover.close()

        new_label = build_label(opts.new)
        print(f"B. 換成新建置：{opts.new}（{new_label or '沒有建置識別'}），在擴充功能頁按「重新載入」")
        install(opts.new)
        mock("/__reset")
        # 每日整理（ROBUST-5）：先把上次整理的時間改成兩天前。更新時 onInstalled 會自己清快取、同步訂閱，
        # 要馬上寫下這次的時間、讓 5 秒後的延後檢查不再整理一次；沒寫的話延後檢查看到兩天前，就會再整理一遍。
        # 舊建置不認得這個鍵，寫進去不影響它
        await worker.evaluate(
            "([key, value]) => chrome.storage.local.set({[key]: value})",
            [HOUSEKEEPING_KEY, int(time.time() * 1000) - 2 * 24 * 3600 * 1000],
        )
        subscriptions = [
            item.get("url")
            for item in (before.get("subrulesList") or [])
            if isinstance(item, dict) and item.get("url")
        ]
        worker_requests = []

        def record_worker_request(request):
            # 背景頁（service worker）發出的請求；外部網域在測試裡一律解析失敗，但請求本身照樣看得到
            if request.service_worker is not None:
                worker_requests.append(request.url)

        context.on("request", record_worker_request)
        reloaded_at = time.time()
        worker, info = await reload_extension(context, manager, old_id)
        new_id = worker.url.split("/")[2]

        async def housekeeping_written():
            value = await housekeeping_at(worker)
            return value if isinstance(value, (int, float)) and value >= (reloaded_at - 1) * 1000 else None

        written = await run.until(housekeeping_written, timeout=4)
        written_after = time.time() - reloaded_at
        check(
            "更新後 onInstalled 馬上寫下每日整理的時間（不等延後 5 秒的檢查）",
            written is not None and written_after < HOUSEKEEPING_DELAY,
            f"{written} / {written_after:.1f} 秒",
        )
        check("擴充功能 ID 不變", new_id == old_id, f"{old_id} -> {new_id}")
        new_version = ".".join(str(part) for part in manifest_version(opts.new))
        check(
            "重新載入後是新建置，擴充功能沒有被停用",
            info.get("state") == "ENABLED" and info.get("version", "").split(" ")[0] == new_version,
            info,
        )
        # 譯文快取鍵裡的版本：2.2.0 以前是擴充功能的主、次版本號，2.2.1 起固定為 "2.2"
        # （src/config/api.js 的 TRANS_CACHE_VERSION）。舊建置是 2.2.0 以後的話快取鍵相同，
        # 讀過的頁面應該直接用快取、不再送出請求。改了 TRANS_CACHE_VERSION 時這裡也要跟著改。
        cache_kept = manifest_version(opts.old) >= (2, 2, 0)
        await asyncio.sleep(3.0)
        auto_opened = run.find_options_page(context)
        check("升級後不會自己打開設定頁", auto_opened is None, auto_opened.url if auto_opened else "")

        options = await context.new_page()
        await options.goto(f"chrome-extension://{new_id}/options.html")
        await options.wait_for_load_state("domcontentloaded")
        await asyncio.sleep(1.5)
        header = await options.evaluate("document.body.innerText.split('\\n')[0]")
        check("設定頁標題是新建置", "Cocogo" in header and new_label in header, header)
        after = await run.get_setting(options)
        old_api = next(api for api in before["transApis"] if api["apiSlug"] == "OpenAI")
        new_api = next((api for api in after["transApis"] if api["apiSlug"] == "OpenAI"), {})
        check(
            "API 網址與金鑰還在",
            new_api.get("url") == old_api["url"] and new_api.get("key") == run.TEST_API_KEY,
            new_api.get("url"),
        )
        check(
            "其他設定原樣留著",
            after.get("minLength") == 3 and after.get("uiLang") == "zh_TW",
            {key: after.get(key) for key in ("minLength", "uiLang")},
        )
        # 既有使用者升級後不用改設定：更新時背景頁照原本的設定登記 YouTube 字幕攔截器
        # （打開影片時 CC 已經開著也不會停在「等待字幕中 [0%]」；全新安裝見 run.py 第 21 組）
        check(
            "升級後不用改設定：背景頁照原本的設定登記了提早裝上的 YouTube 字幕攔截器",
            await run.wait_youtube_hook(options, True),
            "沒有登記",
        )
        # 等過了延後的檢查（啟動後約 5 秒）：時間還是 onInstalled 寫的那一個（沒有又整理一次），
        # 這段期間背景頁對訂閱規則網址最多只送一次請求
        remaining = reloaded_at + HOUSEKEEPING_DELAY + 1.5 - time.time()
        if remaining > 0:
            await asyncio.sleep(remaining)
        settled = await housekeeping_at(options)
        check(
            "延後的每日整理檢查沒有再整理一次（時間沒有被改寫）",
            written is not None and settled == written,
            f"{written} -> {settled}",
        )
        fetched = [url for url in worker_requests if any(url.startswith(sub) for sub in subscriptions)]
        check(
            "同一次背景頁啟動，訂閱規則網址最多只請求一次",
            bool(subscriptions) and len(fetched) <= 1,
            f"訂閱 {len(subscriptions)} 個、請求 {len(fetched)} 次（背景頁共 {len(worker_requests)} 個請求）",
        )
        context.remove_listener("request", record_worker_request)

        errors = []
        page = await context.new_page()
        page.on("pageerror", lambda err: errors.append(str(err)[:200]))
        await page.goto(article)
        await asyncio.sleep(1.0)
        await run.send_action(worker, run.URLS["web"], "toggle_translate")
        items = await run.settled_paragraphs(page)
        check(
            "用舊設定翻譯整頁：每個段落都有自己的譯文",
            bool(items) and all(item["own"] and not item["retry"] for item in items),
            [(item["id"], item["text"][:30]) for item in items if not item["own"]],
        )
        if cache_kept:
            log = mock("/__log")
            check("讀過的頁面直接用升級前的譯文快取，沒有重新送出請求", not log, len(log))

        shell = pages.kobo_shell()

        async def serve_shell(route):
            await route.fulfill(status=200, content_type="text/html; charset=utf-8", body=shell)

        await context.route(run.KOBO_ORIGIN + "/**", serve_shell)
        kobo = await context.new_page()
        kobo.on("pageerror", lambda err: errors.append(str(err)[:200]))
        await kobo.goto(run.KOBO_ORIGIN + "/read/book-1")
        await asyncio.sleep(1.5)
        await run.send_action(worker, run.KOBO_ORIGIN, "toggle_translate")
        check("用舊的規則快取翻譯仿 Kobo 的章節：外殼不翻，每章都翻完", bool(await chapters_translated(kobo)))
        # 仿 Kobo 的章節升級前沒翻過，一定會送出請求；文章可能直接用快取，所以金鑰在這裡確認
        log = mock("/__log")
        check(
            "請求帶的是原本那把金鑰",
            bool(log) and all(entry["auth"] == f"Bearer {run.TEST_API_KEY}" for entry in log),
            len(log),
        )
        check("頁面沒有 JS 錯誤", not errors, errors)
        await orphaned_tabs(context, manager, worker, new_id, kobo, article)
        check("C 之後頁面也沒有 JS 錯誤", not errors, errors)
        await context.close()

    shutil.rmtree(work, ignore_errors=True)
    failed = [result for result in run.RESULTS if not result[1]]
    print(f"\n結果：{len(run.RESULTS) - len(failed)} / {len(run.RESULTS)} 通過")
    for name, _, detail in failed:
        print(f"  FAILED: {name} | {detail[:300]}")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    asyncio.run(main())
