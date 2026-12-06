/**
 * 翻譯框文字大小（tranboxSetting.textSize）：新安裝是標準大小；
 * 舊設定沒有這個欄位、或從之後的版本匯入了不認得的值，都當成標準大小，不會讓翻譯框壞掉。
 */
import {
  DEFAULT_SETTING,
  DEFAULT_TRANBOX_SETTING,
  OPT_TRANBOX_TEXT_SIZE_ALL,
  OPT_TRANBOX_TEXT_SIZE_STANDARD,
  getTranboxTextZoom,
} from "./setting";

describe("翻譯框文字大小", () => {
  test("新安裝預設是標準大小", () => {
    expect(OPT_TRANBOX_TEXT_SIZE_STANDARD).toBe("standard");
    expect(DEFAULT_TRANBOX_SETTING.textSize).toBe("standard");
    expect(DEFAULT_SETTING.tranboxSetting.textSize).toBe("standard");
  });

  test("四種大小由小到大，標準大小不縮放", () => {
    expect(OPT_TRANBOX_TEXT_SIZE_ALL).toEqual([
      "small",
      "standard",
      "large",
      "xlarge",
    ]);
    const zooms = OPT_TRANBOX_TEXT_SIZE_ALL.map(getTranboxTextZoom);
    expect(zooms).toEqual([...zooms].sort((a, b) => a - b));
    expect(getTranboxTextZoom("standard")).toBe(1);
    expect(getTranboxTextZoom("large")).toBe(1.15);
    expect(getTranboxTextZoom("xlarge")).toBe(1.3);
    expect(getTranboxTextZoom("small")).toBe(0.9);
  });

  test.each([
    ["舊設定沒有這個欄位", undefined],
    ["空值", null],
    ["之後版本才有的值", "huge"],
    ["物件內建屬性名稱", "constructor"],
    ["物件內建屬性名稱", "toString"],
    ["數字", 2],
  ])("%s（%p）當成標準大小", (_, value) => {
    expect(getTranboxTextZoom(value)).toBe(1);
  });
});
