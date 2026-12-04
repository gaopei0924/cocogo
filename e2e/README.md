# E2E 煙霧測試

把建置好的 Chrome 版載入真的 Chrome，翻譯服務換成本機的模擬伺服器，在測試頁上實際操作一遍。Jest 測的是各個模組；這裡測的是整條路徑：背景頁啟動、內容腳本、請求與解析、寫回 DOM、iframe 之間的同步。

不會連到任何外部網站，也不需要 API 金鑰。測試用的瀏覽器以 `--host-resolver-rules` 讓本機以外的網域一律解析失敗，擴充功能背景頁的規則訂閱同步、版本檢查也連不出去，結果不受網路狀況影響。

## 需要的東西

- Python 3.9 以上與 Playwright：`pip install playwright`（Playwright 1.65 起要 Python 3.10 以上；macOS 內建的 `/usr/bin/python3` 是 3.9，可以用 `uv venv --python 3.13` 另建一個環境）
- 瀏覽器，二選一：
  - Playwright 內建的 Chromium：`playwright install chromium`
  - 自己指定執行檔：`--chrome <路徑>`，要用 Chromium 或 Chrome for Testing。一般版的 Google Chrome 從 137 版起不再接受 `--load-extension`，不能用。
- 建置好的擴充功能：`pnpm build:chrome`（預設讀 `build/chrome`），或用 `--ext` 指到 `pnpm pack:local` 解壓縮出來的 `cocogo/` 資料夾

## 怎麼跑

在 repo 根目錄：

```bash
python3 e2e/run.py                                   # 全部 11 組，約 2 分鐘
python3 e2e/run.py --only 7,8                        # 只跑指定的組別
python3 e2e/run.py --headed                          # 顯示瀏覽器視窗
python3 e2e/run.py --chrome /usr/bin/google-chrome   # 指定瀏覽器（也可設 COCOGO_E2E_CHROME）
```

全部通過時結束碼是 0，有任何一項失敗是 1。

## 測了什麼

| 組別 | 內容 |
| --- | --- |
| 1 | 全新安裝會打開設定頁；整頁翻譯（串流與非串流），連結、`code`、實體保留 |
| 2 | 模型漏掉一段時，只有那一段顯示重試，其餘段落沒有錯位 |
| 3 | HTTP 200 裡夾帶「額度用完」：顯示服務商的說明，點重試只重送那一組，金鑰不進 DOM |
| 4 | 429 加 `Retry-After` 會等待後翻完；401 不重試轟炸 |
| 5 | 輸入框翻譯（Alt+I）：密碼欄位不送，文字欄位與 `textarea` 會翻 |
| 6 | 劃詞翻譯框是具名對話框、按 Esc 關閉；Popup 與英文介面的選項名稱 |
| 7 | 仿 Kobo 閱讀器：外殼不翻、章節 iframe 會翻（`blob:` 網址的 XHTML、HTML 與 `srcdoc` 三種），行內圖片、註腳上標、句子標記都正常，翻頁新增的章節跟著頂層的開關與「僅顯示譯文」；章節不是多欄分頁時不對外殼送 `resize` |
| 8 | 譯文回來前切換「僅顯示譯文」，晚到的段落也跟著目前的顯示方式 |
| 9 | 規則快取還是舊版建置留下的內建清單（有 `*.kobo.com`、沒有閱讀器規則）時，閱讀器網址仍套用閱讀器規則 |
| 10 | 仿閱讀器的分頁排版（多欄、量頁數、章節 iframe 不能捲動、`resize` 會重新量頁數）：擴充功能放進章節的容器不讓頁數多一頁；譯文只翻目前這一頁附近、不捲動章節文件；譯文把章節撐長後擴充功能請閱讀器重新量，一路翻到最後一頁每一段都翻得到；關掉翻譯後縮回原本的頁數；閱讀器不理會 `resize` 時最多請三次就停（這一段要等約 20 秒） |
| 11 | Shadow DOM 與網站偵測：全域規則打開「掃描全部節點」後，注入頁面的腳本有執行，之後才建立的 Shadow DOM 裡的段落也翻到；網頁用固定的擴充功能網址（`chrome-extension://<ID>/injector-shadowroot.js`）讀不到 Cocogo 的檔案（manifest 的 `use_dynamic_url`） |

## 升級測試

`run.py` 每一組都從全新安裝開始。`upgrade.py` 測的是已經用了一陣子的安裝換成新版：先載入舊建置（填設定、翻譯一頁），再把同一個資料夾換成新建置、在擴充功能頁按「重新載入」（跟換上 `build/chrome` 之後的做法一樣），檢查跑的是新建置、擴充功能 ID 不變、設定與金鑰還在、整頁與仿 Kobo 章節都能翻、不會自己打開設定頁；舊建置是 2.2.0 以後時，也檢查讀過的頁面直接用升級前的譯文快取。

```bash
cp -R build/chrome /tmp/cocogo-old       # 換上新建置之前，先留一份目前在用的
pnpm build:chrome
python3 e2e/upgrade.py --old /tmp/cocogo-old --chrome /usr/bin/google-chrome
```

新舊建置會輪流複製到同一個暫存資料夾（未封裝擴充功能的 ID 由路徑決定），不會動到 `--old`、`--new` 指到的資料夾。重新載入前會在擴充功能頁打開開發人員模式，沒開的話 Chrome 會把重新載入的未封裝擴充功能停用。

不要改成關掉 Chrome、用同一個設定檔重開：Chrome for Testing 151 以 `--load-extension` 重開時，擴充功能每次收到的都是全新安裝（`onInstalled` 的 reason 是 `install`），背景程式也還是舊建置的。

## 商店截圖

`store_screenshots.py` 把建置好的擴充功能載入瀏覽器，翻譯服務換成本機的模擬服務（譯文是腳本裡事先寫好的繁體中文），在示範頁上實際操作後截圖。示範頁是《傲慢與偏見》第一章開頭（公版書）與一篇自己寫的英文短文，掛在 `.example` 網域（保留給範例用，不是真的網站），由 Playwright 直接回應。另外要裝 Pillow（`pip install pillow`）。

```bash
pnpm build:chrome
python3 e2e/store_screenshots.py --chrome <Chrome for Testing> --out <資料夾>/zh_TW
python3 e2e/store_screenshots.py --chrome <Chrome for Testing> --out <資料夾>/en --ui-lang en
```

輸出 `01-ebook.png`、`02-panel.png`、`03-selection.png`、`04-privacy.png`（1280×800）與 `promo-440x280.png`（中英文共用），都是不帶透明度的 PNG。設定頁的標題列會顯示建置識別，上架用的截圖要用提交後重新建置的版本截。

## 檔案

- `run.py`：啟動瀏覽器、套用測試設定、逐組檢查
- `upgrade.py`：升級測試，沿用 `run.py` 的工具
- `store_screenshots.py`：商店截圖（1280×800）與小型宣傳圖（440×280），見下方「商店截圖」
- `mock_ai.py`：OpenAI 相容的模擬翻譯服務，譯文是「譯：」加原文，可以切換成漏段、額度用完、限流、回得慢等模式
- `pages.py`：測試頁（一般文章、仿 Kobo 閱讀器）

## 限制

- 第 7 組的頁面是照 2026-11-19 讀到的 Kobo Reader v1.16.2 程式做的（查證紀錄在 `src/config/rules.js`）：外殼在 `#root` 底下，章節是 `.ReadingItem` 裡的沙盒 iframe，內容用 `blob:` 網址載入，型別是 `application/xhtml+xml`。章節內容是自己寫的，閱讀器的分頁、劃線、閱讀位置都沒有模擬，**不能取代用真書在 Kobo 閱讀器上確認**。測試時 `readnow.kobo.com` 的請求都由測試頁回應，不會真的連過去。
- 第 10 組的排版與量頁數的方式也是照同一版閱讀器的程式重寫的最小版本（2026-11-30 對過 v1.17.0），一樣只是仿製。收到 `resize` 之後的重排只模擬「100ms 加 200ms 防抖、重新量、停在原本那一頁」；真的閱讀器是依閱讀位置跳回去，而且會同時重量所有已載入的章節。它會印出一行資訊：原本幾頁、雙語對照翻完幾頁、閱讀器重排了幾次。
- 瀏覽器的快捷鍵（Alt+Q、Alt+S）由 Chrome 自己處理，測試沒辦法按；改成從背景頁送出同一個指令。
- 升級測試是關掉瀏覽器再換檔案。瀏覽器開著時直接換掉 `build/chrome`、還沒按「重新載入」的那段時間（新舊程式混在一起）測不到。
- 2026-11-19 以 Chrome for Testing 153（`--chrome`）跑過。2026-11-30 在 macOS 上以 Playwright 1.65 快取裡的 Chrome for Testing（`~/Library/Caches/ms-playwright/chromium-1234/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`，用 `--chrome` 指定）跑過；Playwright 1.65 需要 Python 3.10 以上。不帶 `--chrome`、改用 Playwright 內建 Chromium 的那條路徑是照 Playwright 文件寫的，還沒有實際跑過。
