import {
  buildApiSettingPath,
  isLinkableApiSlug,
  pickInitialApiSlug,
  readRequestedApiSlug,
} from "./optionsLink";

describe("isLinkableApiSlug", () => {
  it("接受內建服務與「類型_UUID」格式", () => {
    expect(isLinkableApiSlug("OpenAI")).toBe(true);
    expect(
      isLinkableApiSlug("OpenAI_0f8e7d6c-1a2b-4c3d-9e8f-1234567890ab")
    ).toBe(true);
  });

  it("拒絕可能夾帶網址或路徑的字串", () => {
    for (const bad of [
      "",
      "../popup.html",
      "OpenAI?x=1",
      "a/b",
      "https://evil.example",
      "x".repeat(81),
      null,
      undefined,
      42,
    ]) {
      expect(isLinkableApiSlug(bad)).toBe(false);
    }
  });
});

describe("buildApiSettingPath", () => {
  it("合格的服務代號帶上 ?api=", () => {
    expect(buildApiSettingPath("OpenAI")).toBe("/apis?api=OpenAI");
  });

  it("沒有或不合格時只開 API 設定", () => {
    expect(buildApiSettingPath()).toBe("/apis");
    expect(buildApiSettingPath("a/b")).toBe("/apis");
  });
});

describe("pickInitialApiSlug", () => {
  const slugs = ["BuiltinAI", "Google2", "OpenAI", "Claude"];

  it("網址指定的服務優先", () => {
    expect(
      pickInitialApiSlug(slugs, { requested: "Claude", inUse: "OpenAI" })
    ).toBe("Claude");
  });

  it("沒有指定時選全域規則正在用的服務", () => {
    expect(pickInitialApiSlug(slugs, { inUse: "OpenAI" })).toBe("OpenAI");
  });

  it("指定的服務不在清單裡就往下找，最後才選第一個", () => {
    expect(
      pickInitialApiSlug(slugs, { requested: "Gone", inUse: "OpenAI" })
    ).toBe("OpenAI");
    expect(pickInitialApiSlug(slugs, { requested: "Gone", inUse: "*" })).toBe(
      "BuiltinAI"
    );
  });

  it("清單是空的回傳空字串", () => {
    expect(pickInitialApiSlug([], { inUse: "OpenAI" })).toBe("");
    expect(pickInitialApiSlug(undefined)).toBe("");
  });
});

describe("readRequestedApiSlug", () => {
  it("讀出 hash 路由裡的 ?api=", () => {
    expect(readRequestedApiSlug("#/apis?api=OpenAI")).toBe("OpenAI");
    expect(readRequestedApiSlug(buildApiSettingPath("Claude_1-2"))).toBe(
      "Claude_1-2"
    );
  });

  it("沒有指定或格式不合時回傳空字串", () => {
    expect(readRequestedApiSlug("#/apis")).toBe("");
    expect(readRequestedApiSlug("#/apis?api=a%2Fb")).toBe("");
    expect(readRequestedApiSlug("")).toBe("");
    expect(readRequestedApiSlug(undefined)).toBe("");
  });
});
