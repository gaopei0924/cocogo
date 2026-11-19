import fs from "fs";
import path from "path";

// 主題與譯文樣式相關的檔案不應再出現上游的舊 KISS 藍、MUI 預設藍或舊懸浮球漸層。
// 這些顏色在白底都不到 AA，也讓網頁內元件看起來和設定頁不是同一個產品。
const SRC = path.resolve(__dirname, "..");
const THEMED_FILES = [
  "hooks/Theme.js",
  "libs/style.js",
  "libs/translator.js", // 翻譯失敗的錯誤浮層（重試圖示旁）
  "config/styles.js",
  "views/Action/ContentFab.js",
  "views/Action/Draggable.js",
  "views/Selection/TranBtn.js",
  "views/Selection/DictHandler.js",
  "views/Options/FavWords.js",
  "views/Options/DarkModeButton.js",
  "views/Options/StylesSetting.js",
];

const LEGACY_COLORS = [
  /#1e88e5/i, // MUI 預設藍（字典、生詞本）
  /#1976d2/i, // MUI 預設 primary
  /#209cee/i, // 舊 KISS 藍
  /rgba?\(\s*32\s*,\s*156\s*,\s*238/i, // 舊 KISS 藍的 rgb 寫法
  /#06b6d4/i, // 舊懸浮球漸層起點（白色圖示只有 2.43:1）
  /#0284c7/i, // 舊懸浮球漸層終點
  /#0073e6|#ff4da6/i, // 舊發光樣式的藍與粉紅
];

describe("主題相關檔案不殘留舊配色", () => {
  test.each(THEMED_FILES)("%s", (file) => {
    const code = fs.readFileSync(path.join(SRC, file), "utf8");
    LEGACY_COLORS.forEach((pattern) => {
      expect(code).not.toMatch(pattern);
    });
  });
});
