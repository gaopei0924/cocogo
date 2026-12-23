# 版本號管理與發布指南

這份說明寫的是 Cocogo 目前實際的做法。Cocogo 是 KISS Translator 的分支版本，只發佈 Chrome 版，有兩種裝法：

- 從 [Chrome 線上應用程式商店](https://chromewebstore.google.com/detail/cocogo/oeafhcjagkjibcijbhppcjagfpcehddd) 安裝（2.1.0 起）：新版通過審查後，Chrome 會自動更新。
- 自己建置，或拿到更新包之後，以「載入未封裝項目」的方式安裝：不會自動更新。自己建置的照下面的步驟換版；拿到更新包的照 ZIP 旁邊的「如何更新」說明做，新資料夾要放回原來的位置、名稱也要一樣：不然 Chrome 會當成另一個擴充功能，設定和 API 金鑰不會跟過去。

兩種不要同時開著：會重複翻譯，YouTube 也會出現兩層字幕。

## 版本號放在哪裡

`package.json` 的 `version` 是唯一的來源。下列檔案的版本號都由 `pnpm sync-version` 從 `package.json` 複製過去，**不要手動修改**：

- `.env` 的 `REACT_APP_VERSION`（設定頁顯示的版本、版本檢查用來比較）
- `public/manifest.json`（Chrome／Edge）
- `public/manifest.firefox.json`
- `public/manifest.thunderbird.json`

## 改版本號

```bash
pnpm version:patch          # 2.0.28 -> 2.0.29（修正）
pnpm version:minor          # 2.0.28 -> 2.1.0（新功能）
pnpm version:major          # 2.0.28 -> 3.0.0（大改版）
pnpm version:set -- 2.1.0   # 直接指定
```

這些指令會改 `package.json`（不建立 git tag），接著自動執行 `pnpm sync-version`。

如果是手動改了 `package.json`，請自己再跑一次：

```bash
pnpm sync-version
```

`sync-version` 只要有任何一個檔案沒同步成功，最後會列出失敗的檔案並以非 0 結束，`pnpm version:*` 也會跟著失敗。看到「同步失敗」時先修好那個檔案，再跑 `pnpm sync-version`，不要直接拿去建置。用 `pnpm version:*` 時 `package.json` 已經先改好了，不要再跑一次 `pnpm version:*`，否則會多跳一版。

## 建置

| 指令 | 用途 | 會不會同步版本號 |
| --- | --- | --- |
| `pnpm build:chrome` | 自用：建出 `build/chrome`，到 `chrome://extensions` 按「重新載入」就換成新版 | **不會** |
| `pnpm build` | 一次建所有目標（Chrome、Edge、Thunderbird、Firefox、網頁版、iOS 油猴腳本、規則檔） | 會（第一步就是 `sync-version`） |
| `pnpm zip` | 只在要上傳商店時用：把 `build/` 裡已建好的產物打包成 ZIP | 不會；版本號和 `package.json` 對不上的建置會被當成過期而不打包 |
| `pnpm build+zip` | `pnpm build` 之後接 `pnpm zip` | 會 |

注意：

- 自用只需要 `pnpm build:chrome`。它**不會**同步版本號，所以改了版本號之後一定要先跑 `pnpm sync-version`（用 `pnpm version:*` 改的話已經跑過了），否則 `manifest.json` 的版本號和 `package.json` 對不上，建置會失敗，`build/chrome` 維持上一版不變。
- 如果 `package.json` 裡有 `pnpm pack:local`，要把新版交給另一台電腦時用它：它會重建 Chrome 版，再在 `release/` 產生 ZIP 和中文的「如何更新」說明。
- `pnpm build` 會先跑 `pnpm format`（Prettier 改寫整個專案的 js／json／html），會動到很多檔案，自用時不需要。

## Git 分支與 tag

- 遠端 `origin` 的開發分支是 `dev`，沒有 `master`。修改先在自己的分支完成，再合併回 `dev`。
- 送到商店的每一版都打標籤 `cocogo-v<版本號>`（例如 `cocogo-v2.3.1`），讓人找得到那一版的原始碼（GPL-3.0）。上游原專案用的是 `v*`。
- **打 tag 目前不會觸發任何事。** 自動發布的 `release.yml` 暫置在 `.github/workflows-pending/`，因為推送用的 token 沒有 `workflow` 權限。要啟用時照 [`.github/workflows-pending/README.md`](.github/workflows-pending/README.md) 把它移回 `.github/workflows/`。
- 啟用之後，推送 `v*` tag（`cocogo-v*` 不算）會：建置並打包 → 上傳產物 → 把 `build/web` 部署到 GitHub Pages → 用 `CHANGELOG.md` 第一個 `## ` 段落建立 GitHub Release。

## CHANGELOG

- 每一次修改都在 `CHANGELOG.md` 最上方新增一個 `## ` 段落，最新的在最上面，例如 `## Cocogo 2026-11-01`；有改版本號時把版本號寫進標題。
- `# 上游 KISS Translator 變更紀錄` 以下是原專案的紀錄，**不要修改或刪除**（保留原作者的歷史與歸屬）。

## 設定頁的「有新版本」提示

設定頁開啟時會讀取 `.env` 的 `REACT_APP_VERSION_URL`（目前是 cocogo-rules 的 `version.txt`），內容必須是單純的版本號，例如 `2.0.29`。

- 只有未封裝載入的 Cocogo（開發人員模式，`chrome.management.getSelf()` 的 `installType` 是 `development`）會檢查。從商店或管理政策安裝的會由 Chrome 自動更新，不讀版本檔、不提示（2.2.2 起；商店最早的 2.1.0 沒有這個判斷，Chrome 還沒把它更新到新版之前，打開設定頁也可能看到提示）。
- 只有遠端版本號**比目前版本新**時才顯示提示；相同、比較舊、讀取失敗（例如 404）或內容不是版本號時都不顯示。
- 想讓已安裝的舊版看到提示：給其他電腦的更新包做好之後，把 cocogo-rules 的 `version.txt` 改成那個版本號。版本檔不要比更新包新，不然提示了卻拿不到新版。cocogo-rules 推上去就是正式上線，推送前要先確認。
- `REACT_APP_VERSION_URL` 留空就完全不檢查。
- 提示裡的「下載更新」連結指向 `REACT_APP_RELEASES_URL`，留空時只顯示文字、不放連結。目前是留空的：cocogo-rules 的 Releases 頁沒有任何版本，`release.yml` 啟用後也是發布到主 repo，不會發布到那裡。有實際下載頁時再填入。

## 發布檢查清單（商店版）

1. 測試通過（`CI=true pnpm test --watchAll=false`；`e2e/` 的要先 `pnpm build:chrome` 再跑）、改好版本號與 `CHANGELOG.md` 之後提交
2. 沒有未提交的修改時重新建置：`pnpm build:chrome`，再 `pnpm zip`，得到 `build/chrome.zip`。`build/chrome/manifest.json` 的 `version_name` 括號裡不能有 `dirty`
3. 推送 `dev` 與標籤 `cocogo-v<版本號>`（商店上的每一版都要找得到對應的原始碼）；隱私權政策有改時，一起推送 cocogo-rules 的 `privacy.html`（推上去就是正式上線，推送前要先確認）
4. 到商店後台上傳 `build/chrome.zip`、提交審查；通過之後 Chrome 會自動更新

## 發布檢查清單（自己建置與更新包）

1. 在 `dev`（或你的分支）上確認測試通過：`CI=true pnpm test --watchAll=false`
2. 改版本號：`pnpm version:patch`（或其他 `version:*`）
3. 在 `CHANGELOG.md` 最上方新增這次的 `## ` 段落
4. 建置：`pnpm build:chrome`，到 `chrome://extensions` 重新載入並實際試用
5. 提交並推送到 `origin dev`
6. 做好給其他電腦的更新包之後，更新 cocogo-rules 的 `version.txt`，讓其他安裝看到新版提示（推送前要先確認）

## 相關檔案

- `src/scripts/sync-version.mjs`：從 `package.json` 同步版本號
- `src/scripts/update-version.mjs`：`pnpm version:*` 的實作
- `.github/workflows-pending/release.yml`：暫置中的自動發布流程
