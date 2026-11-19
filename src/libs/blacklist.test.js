import { isInBlacklist } from "./blacklist";

describe("isInBlacklist", () => {
  test("逗號分隔的清單", () => {
    expect(
      isInBlacklist(
        "https://a.example.com/x",
        "https://b.example.com,a.example.com"
      )
    ).toBe(true);
  });

  test("換行分隔的清單", () => {
    expect(
      isInBlacklist(
        "https://a.example.com/x",
        "https://b.example.com\na.example.com"
      )
    ).toBe(true);
  });

  // 預設黑名單是用 ",\n" 接起來的
  test("逗號加換行分隔的清單", () => {
    expect(
      isInBlacklist(
        "https://a.example.com/x",
        "https://b.example.com,\nhttps://a.example.com"
      )
    ).toBe(true);
  });

  test("每一項前後的空白不影響比對", () => {
    const blacklist = "  https://a.example.com  ,\n   https://b.example.com ";
    expect(isInBlacklist("https://a.example.com/page", blacklist)).toBe(true);
    expect(isInBlacklist("https://b.example.com/page", blacklist)).toBe(true);
  });

  test("空的項目永遠不會比對成功", () => {
    const blacklist = ",,\n\n , \n";
    expect(isInBlacklist("https://a.example.com/", blacklist)).toBe(false);
    expect(isInBlacklist(" ", blacklist)).toBe(false);
  });

  test("不在清單裡的網址", () => {
    expect(
      isInBlacklist(
        "https://c.example.com/",
        "https://a.example.com,b.example.com"
      )
    ).toBe(false);
  });

  test("沒給黑名單時一律不在黑名單內", () => {
    expect(isInBlacklist("https://a.example.com/")).toBe(false);
    expect(isInBlacklist("https://a.example.com/", "")).toBe(false);
  });

  test("網址是空字串時不在黑名單內", () => {
    expect(isInBlacklist("", "a.example.com")).toBe(false);
  });
});
