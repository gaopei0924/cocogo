import {
  exportColon,
  exportLabels,
  exportLine,
  formatExportTime,
} from "./wordExport";
import { I18N } from "../config/i18n";

const i18nOf = (lang) => (key) => I18N[key]?.[lang] || "";

describe("exportLabels", () => {
  it("繁中介面：標題與欄位都是繁體", () => {
    const labels = exportLabels(i18nOf("zh_TW"));
    expect(labels).toEqual({
      title: "生詞本匯出檔",
      time: "匯出時間",
      phonetic: "音標",
      definition: "釋義",
      examples: "例句",
      videoTitle: "影片標題",
      videoLink: "影片連結",
      jumpToTime: "跳到影片的這個時間點",
    });
  });

  it("五種介面語言每個欄位都有翻譯", () => {
    for (const lang of ["zh", "en", "zh_TW", "ja", "ko"]) {
      const labels = exportLabels(i18nOf(lang));
      Object.values(labels).forEach((text) => expect(text).toBeTruthy());
    }
  });

  it("沒有翻譯函式時用英文備援，不會出現空白", () => {
    expect(exportLabels().title).toBe("Vocabulary export");
    expect(exportLabels(() => "").definition).toBe("Definition");
  });
});

describe("exportLine / exportColon", () => {
  it("中日文用全形冒號，其他語言用半形冒號加空格", () => {
    expect(exportLine("匯出時間", "x", "zh_TW")).toBe("匯出時間：x");
    expect(exportLine("エクスポート日時", "x", "ja")).toBe(
      "エクスポート日時：x"
    );
    expect(exportLine("Exported", "x", "en")).toBe("Exported: x");
    expect(exportColon("zh")).toBe("：");
    expect(exportColon("ko")).toBe(":");
  });
});

describe("formatExportTime", () => {
  const date = new Date(2026, 11, 4, 8, 30, 0);

  it("用介面語言的日期格式，不再固定中國大陸格式", () => {
    expect(formatExportTime("zh_TW", date)).toBe(
      date.toLocaleString("zh-Hant-TW")
    );
    expect(formatExportTime("en", date)).toBe(date.toLocaleString("en"));
  });

  it("沒給語言就用瀏覽器預設", () => {
    expect(formatExportTime(undefined, date)).toBe(date.toLocaleString());
  });
});
