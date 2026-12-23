# Cocogo

[繁體中文](README.md) | [English](README.en.md) | [日本語](README.ja.md) | [한국어](README.ko.md)

Cocogo 是 Chrome 擴充功能，把外文網頁變成雙語對照：原文一行、譯文一行，預設譯成繁體中文（台灣）。

Cocogo 以 [KISS Translator](https://github.com/fishjar/kiss-translator)（原作者 Gabe）為基礎修改，依 GPL-3.0 授權發布，由 gaopei0924 獨立維護，不是 KISS Translator 的官方版本。

## 功能

- **整頁雙語對照**：按 Alt+Q、工具列按鈕、右鍵選單或網頁上的浮動按鈕開啟，捲到哪裡譯到哪裡。
- **網頁版電子書**：在網頁閱讀器裡逐段對照閱讀。
- **選字翻譯**：選取文字後按翻譯按鈕（或 Alt+S），在翻譯框看譯文，可以同時比較幾個服務的結果。
- **懸停翻譯**：按住左邊的 Ctrl 鍵，把滑鼠移到段落上。
- **輸入框翻譯**：在輸入框按 Alt+I；密碼欄位一律不送出。
- **YouTube™ 雙語字幕**：開啟字幕後同時顯示原文與譯文，可以用 AI 斷句。
- **網站規則、譯文樣式、收藏詞彙、快速鍵**。
- **同步（選用）**：透過你自己的 WebDAV 等伺服器同步設定，上傳前先在瀏覽器裡加密。

## 翻譯服務

支援 OpenAI、Claude、Gemini、DeepSeek、OpenRouter、Azure AI、Cloudflare AI、DeepL、DeepLX、Ollama、Chrome 內建 AI 等服務，也可以接自己架設的相容服務。預設是 OpenAI，要自己申請並填入 API 金鑰。

## 隱私

- 開發者不蒐集任何資料，沒有接收網頁內容的伺服器，也沒有分析或廣告程式。
- 要翻譯的文字從你的瀏覽器直接送到你選的服務；API 金鑰只存在你的瀏覽器裡。
- 沒有填金鑰時，文字不會送出。
- 會用到你沒有選的第三方服務的功能（沒有金鑰時改用 Google 翻譯、線上字典、輸入建議、字幕查字），第一次打開設定頁時會先說明，你同意才會開啟，之後可以在「基本設定」修改。改用 Google 翻譯時，翻譯框、Cocogo 面板與 YouTube 字幕選單會標出實際翻譯的服務。
- 不執行任何從網路下載的程式碼，網站規則與服務設定裡的程式碼欄位也不會執行。
- 翻譯快取只存在你的電腦裡，預設 7 天後自動刪除，可以在設定改成 30 或 90 天。

完整說明見[隱私權政策](https://gaopei0924.github.io/cocogo-rules/privacy.html)。

## 安裝

- [從 Chrome 線上應用程式商店安裝](https://chromewebstore.google.com/detail/cocogo/oeafhcjagkjibcijbhppcjagfpcehddd)，之後會自動更新。
- 自己建置：見下一節。

## 從原始碼建置

需要 Node.js 與 pnpm（2026-12 用 Node.js 25、pnpm 10 建置）。

```sh
git clone https://github.com/gaopei0924/cocogo.git
cd cocogo
pnpm install
pnpm build:chrome   # 輸出到 build/chrome
```

到 `chrome://extensions` 打開「開發人員模式」，按「載入未封裝項目」，選 `build/chrome` 資料夾。

- 單元測試：`pnpm test`
- 端對端測試、商店截圖：見 [e2e/README.md](e2e/README.md)
- 上架用的 zip：`pnpm zip`

repo 裡還留著 KISS Translator 的 Firefox、Edge、Thunderbird、油猴腳本等建置腳本；Cocogo 目前只發佈、也只測試 Chrome 版。

## 和 KISS Translator 的差異

逐項說明見 [CHANGELOG.md](CHANGELOG.md) 與 [NOTICE](NOTICE)，主要是：

- 新的名稱與標誌，預設繁體中文（台灣）。
- 拿掉會執行程式碼的功能（Sval 直譯器、規則與服務設定裡的 Hook），符合 Chrome 線上應用程式商店的規定。
- 用到第三方服務之前先說明、取得同意；沒有金鑰就不送出。
- 網頁不能自己叫 Cocogo 翻譯；匯入、同步、訂閱來的資料先檢查再使用。
- 加強網頁版電子書閱讀器的雙語對照。

## 授權

GPL-3.0，見 [LICENSE](LICENSE)。原著作權與修改說明見 [NOTICE](NOTICE)，第三方套件的授權見 `public/THIRD-PARTY-LICENSES.txt`。

## 聯絡

- 問題回報：[GitHub Issues](https://github.com/gaopei0924/cocogo/issues)
- Email：support@wowgaopei.com

## 商標

Google 翻譯與 YouTube 是 Google LLC 的商標；其他商標屬於各自的所有人。Cocogo 與這些公司沒有關係，也沒有獲得它們的認可或贊助。
