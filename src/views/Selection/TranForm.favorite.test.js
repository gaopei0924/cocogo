/**
 * 字典分頁列的收藏按鈕：看 AI 字典時也能收藏，收的和「預設字典」是同一個字。
 *
 * TranForm.test.js 把字典元件換成假的；這裡用真的 DictCont、FavBtn 與收藏詞彙的儲存，
 * 只把查詢函式換掉，才看得到「還原成原形的字」有沒有傳過來、存下來的是什麼。
 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import TranForm from "./TranForm";
import { apiDict, apiMicrosoftDict } from "../../apis";
import { apiZdic } from "../../apis/zdic";
import { STOKEY_WORDS } from "../../config";
import {
  peekStored,
  resetFakeStorage,
  seedStored,
} from "../../libs/fakeExtStorage.testUtils";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock(
  "webextension-polyfill",
  () => require("../../libs/fakeExtStorage.testUtils").fakeBrowser
);
jest.mock("../../libs/client", () => ({ isExt: true, isGm: false }));
jest.mock("../../libs/syncPolyfill", () => ({ syncDataPolyfill: jest.fn() }));

jest.mock("../../apis", () => ({
  apiDict: jest.fn(),
  apiMicrosoftDict: jest.fn(),
  apiYoudaoDict: jest.fn(),
  apiBaiduSuggest: jest.fn(),
  apiYoudaoSuggest: jest.fn(),
}));
jest.mock("../../apis/zdic", () => ({ apiZdic: jest.fn() }));

jest.mock("../../hooks/I18n", () => {
  const { I18N } = jest.requireActual("../../config/i18n");
  return {
    useI18n:
      () =>
      (key, defaultText = "") =>
        I18N[key]?.zh_TW ?? defaultText,
  };
});
jest.mock("../../libs/detect", () => ({
  tryDetectLang: jest.fn(async () => "en"),
}));
jest.mock("react-markdown", () => {
  const React = require("react");
  return ({ children }) => React.createElement("div", null, children);
});
jest.mock("./TranCont", () => () => null);
jest.mock("./AudioBtn", () => ({
  AudioBtn: () => null,
  BrowserTtsBtn: () => null,
}));

let mockSetting;
jest.mock("../../hooks/Setting", () => ({
  useSetting: () => ({ setting: mockSetting }),
}));

const flush = async () => {
  for (let i = 0; i < 8; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
};

describe("TranForm 字典分頁的收藏按鈕", () => {
  let container;
  let root;

  const render = async (text) => {
    act(() => {
      root.render(
        <TranForm
          text={text}
          setText={jest.fn()}
          apiSlugs={[]}
          fromLang="en"
          toLang="zh-TW"
          toLang2="-"
          transApis={[
            {
              apiSlug: "openai",
              apiName: "OpenAI",
              apiType: "OpenAI",
              dictPrompt: "Dictionary prompt",
            },
          ]}
          simpleStyle
          langDetector="-"
          enDict="Bing"
          enSug="-"
          aiDictApiSlug="openai"
          autoFocus={false}
        />
      );
    });
    await flush();
  };

  const press = async (target) => {
    act(() => {
      target.dispatchEvent(
        new MouseEvent("click", { bubbles: true, button: 0 })
      );
    });
    await flush();
  };
  const openTab = (name) =>
    press(
      Array.from(container.querySelectorAll('[role="tab"]')).find(
        (tab) => tab.textContent === name
      )
    );

  // 收藏按鈕：畫面上每一顆的狀態
  const hearts = () =>
    Array.from(container.querySelectorAll("button[aria-pressed]"));
  const saved = () => hearts().map((el) => el.getAttribute("aria-pressed"));
  const storedWords = () => Object.keys(peekStored(STOKEY_WORDS) || {});

  beforeEach(() => {
    resetFakeStorage();
    mockSetting = { thirdPartyConsent: "granted" };
    apiDict.mockReset();
    apiDict.mockResolvedValue("## 解釋");
    apiMicrosoftDict.mockReset();
    // 預設字典把 habits 還原成 habit
    apiMicrosoftDict.mockImplementation(async (word) => ({
      word: word.replace(/s$/, ""),
      trs: [],
      aus: [],
      sentences: [],
    }));
    apiZdic.mockResolvedValue(null);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  test("兩個分頁各有一顆，收的是同一個字（字典還原成的原形），切來切去狀態一致", async () => {
    await render("habits");
    expect(container.querySelector("h6").textContent).toBe("habit");
    expect(saved()).toEqual(["false"]);

    await openTab("AI 字典");
    expect(saved()).toEqual(["false"]);
    await press(hearts()[0]);
    expect(storedWords()).toEqual(["habit"]);
    expect(saved()).toEqual(["true"]);

    await openTab("預設字典");
    expect(saved()).toEqual(["true"]);
    await press(hearts()[0]);
    expect(storedWords()).toEqual([]);

    await openTab("AI 字典");
    expect(saved()).toEqual(["false"]);
    // 收藏不查字典：兩個字典都只在打開分頁時各查過
    expect(apiDict).toHaveBeenCalledTimes(1);
  });

  test("按鈕和分頁在同一列，不在字典內容裡：AI 還在寫、查詢失敗時也按得到", async () => {
    apiDict.mockImplementation(() => new Promise(() => {}));
    await render("habits");
    await openTab("AI 字典");
    const [heart] = hearts();
    expect(
      heart.parentElement.querySelector('[role="tablist"]')
    ).not.toBeNull();
    await press(heart);
    expect(storedWords()).toEqual(["habit"]);

    apiDict.mockRejectedValue(new Error("offline"));
    await render("tides");
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
    await press(hearts()[0]);
    expect(storedWords()).toEqual(["habit", "tides"]);
  });

  test("只用 AI 字典（沒有同意使用第三方服務）：收選取的字，只存單字與時間，不為了收藏去查字典", async () => {
    mockSetting = { thirdPartyConsent: "denied" };
    await render("habits");
    expect(saved()).toEqual(["false"]);

    await press(hearts()[0]);
    expect(peekStored(STOKEY_WORDS)).toEqual({
      habits: { createdAt: expect.any(Number) },
    });
    expect(apiMicrosoftDict).not.toHaveBeenCalled();
    expect(apiDict).toHaveBeenCalledTimes(1);
  });

  test("換了字：收的是新的字，不會收到上一個字的原形", async () => {
    await render("habits");
    await openTab("AI 字典");
    // 使用者選過 AI 字典，新的字直接顯示 AI 字典：預設字典沒查，收選取的字
    await render("villages");
    expect(apiMicrosoftDict).toHaveBeenCalledTimes(1);
    await press(hearts()[0]);
    expect(storedWords()).toEqual(["villages"]);

    await render("habits");
    await press(hearts()[0]);
    expect(storedWords().sort()).toEqual(["habit", "villages"]);
  });

  // 停在 AI 字典連查好幾個字時，預設字典還沒查過，不知道原形
  test("在 AI 字典收藏之後看過預設字典：愛心還是滿的，不會重複收一筆，按一下就能取消", async () => {
    await render("village");
    await openTab("AI 字典");
    await render("habits");
    await press(hearts()[0]);
    expect(storedWords()).toEqual(["habits"]);

    await openTab("預設字典");
    expect(container.querySelector("h6").textContent).toBe("habit");
    expect(saved()).toEqual(["true"]);

    await openTab("AI 字典");
    expect(saved()).toEqual(["true"]);
    await press(hearts()[0]);
    expect(storedWords()).toEqual([]);
    expect(saved()).toEqual(["false"]);
  });

  test("以前重複收的兩筆（habit、habits）：按一次就都拿掉，別的字還在", async () => {
    seedStored(STOKEY_WORDS, {
      habit: { createdAt: 1 },
      habits: { createdAt: 2 },
      harbor: { createdAt: 3 },
    });
    await render("habits");
    expect(saved()).toEqual(["true"]);
    await press(hearts()[0]);
    expect(storedWords()).toEqual(["harbor"]);
    expect(saved()).toEqual(["false"]);
  });

  test("單一個中文字也有；一句話、兩個字以上沒有", async () => {
    await render("書");
    await openTab("AI 字典");
    await press(hearts()[0]);
    expect(storedWords()).toEqual(["書"]);

    for (const text of ["The habits of a village.", "old habits", "圖書館"]) {
      await render(text);
      expect(container.querySelectorAll('[role="tab"]')).toHaveLength(1);
      expect(hearts()).toHaveLength(0);
    }
  });
});
