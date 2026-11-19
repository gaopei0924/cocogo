#!/usr/bin/env python3
"""Cocogo 升級測試：同一個瀏覽器設定檔，先載入舊建置，再換成新建置。

run.py 每一組都從全新安裝開始，測不到「已經用了一陣子的安裝換成新版」會怎樣。
這支腳本先用舊建置填好設定、翻譯一頁（留下舊版的設定、規則快取與譯文快取），
再把同一個資料夾換成新建置、用同一個設定檔重開，檢查設定還在、翻譯正常。

未封裝擴充功能的 ID 由資料夾路徑決定，所以新舊建置輪流放進同一個暫存資料夾，
設定才會沿用；不會動到 --old、--new 指到的資料夾。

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
        await context.close()

        new_label = build_label(opts.new)
        print(f"B. 換成新建置：{opts.new}（{new_label or '沒有建置識別'}），同一個設定檔")
        install(opts.new)
        mock("/__reset")
        context, worker, new_id = await run.launch(playwright, opts, profile=profile)
        check("擴充功能 ID 不變", new_id == old_id, f"{old_id} -> {new_id}")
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
        log = mock("/__log")
        check(
            "請求帶的是原本那把金鑰",
            bool(log) and all(entry["auth"] == f"Bearer {run.TEST_API_KEY}" for entry in log),
            len(log),
        )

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
        check("頁面沒有 JS 錯誤", not errors, errors)
        await context.close()

    shutil.rmtree(work, ignore_errors=True)
    failed = [result for result in run.RESULTS if not result[1]]
    print(f"\n結果：{len(run.RESULTS) - len(failed)} / {len(run.RESULTS)} 通過")
    for name, _, detail in failed:
        print(f"  FAILED: {name} | {detail[:300]}")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    asyncio.run(main())
