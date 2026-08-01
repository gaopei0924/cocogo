# 暫置的 CI 設定

`release.yml` 原本位於 `.github/workflows/`，內容未經修改。

移到這裡的唯一原因：推送時使用的 OAuth token 不具備 `workflow` scope，
GitHub 會拒絕「建立或更新 .github/workflows/ 底下的檔案」。

## 想啟用 CI 時

1. 授予權限：

   ```bash
   gh auth refresh -h github.com -s workflow
   ```

2. 移回原位並推送：

   ```bash
   mkdir -p .github/workflows
   git mv .github/workflows-pending/release.yml .github/workflows/release.yml
   git commit -m "ci: 啟用 release workflow"
   git push
   ```

## 這個 workflow 會做什麼

推送 `v*` 標籤時觸發：建置並打包 → 上傳 artifact →
把 `build/web` 部署到本 repo 的 GitHub Pages → 依 CHANGELOG 建立 GitHub Release。

內容是通用的（部署目標就是本 repo），不含任何上游專屬設定。
