/**
 * 🔒 網頁內的 Popup 掛在 open shadow root，網頁拿得到裡面的節點。
 *
 * 防護罩（libs/trustedEvent.js shieldUntrustedEvents）刻意不擋 input 事件，
 * 而 MUI 的下拉選單旁邊有一個隱藏的「自動填入」原生 <input>，它的 input 事件會走到 onChange。
 * 網頁改掉這個輸入框的值再派送 input 事件，就能在使用者完全沒操作時改目標語言、
 * 翻譯服務、譯文樣式，翻譯開著時還會讓所有段落重新翻譯（每次都是新的快取 miss）。
 * 這裡確認：這條路徑一律被忽略，使用者真的從選單挑選仍然有效。
 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import PopupCont from "./PopupCont";
import { sendTabMsg, getCurTab, sendBgMsg } from "../../libs/msg";
import { shieldUntrustedEvents } from "../../libs/trustedEvent";
import { getDomainOptions } from "../../libs/url";
import { getSiteRuleState, saveRule } from "../../libs/rules";
import { MSG_SAVE_RULE, MSG_TRANS_REFRESH } from "../../config";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("../../libs/msg", () => ({
  sendBgMsg: jest.fn(),
  sendTabMsg: jest.fn(),
  getCurTab: jest.fn(),
}));

jest.mock("../../libs/client", () => ({
  ...jest.requireActual("../../libs/client"),
  isExt: true,
}));

jest.mock("../../hooks/I18n", () => ({
  ...jest.requireActual("../../hooks/I18n"),
  useI18n: () => (key) => key,
}));

jest.mock("../../hooks/Setting", () => ({
  useSetting: () => ({
    setting: { uiLang: "zh_TW", blacklist: "" },
    updateSetting: jest.fn(),
  }),
}));

jest.mock("../../hooks/CustomStyles", () => ({
  useAllTextStyles: () => ({
    allTextStyles: [
      { styleSlug: "style_a", styleName: "Style A" },
      { styleSlug: "style_b", styleName: "Style B" },
    ],
  }),
}));

jest.mock("../../libs/cache", () => ({
  tryClearCaches: jest.fn(() => Promise.resolve(true)),
}));

// 「更多選項」展開還是收起存在儲存裡（libs/storage.js 會連帶載入擴充功能 API）。
// 這裡要看的東西多半在裡面，當成使用者上次留著展開；收起時的樣子見 PopupCont.moreOptions.test.js
jest.mock("../../libs/storage", () => ({
  getPanelState: async () => ({ moreOptions: true }),
  putPanelState: async () => {},
}));

jest.mock("../../libs/rules", () => ({
  SITE_RULE_KEYS: ["transOpen"],
  SAVE_RULE_DISABLED_ERROR:
    "save rule: a disabled rule with this pattern exists",
  saveRule: jest.fn(),
  getSiteRuleState: jest.fn(),
}));

const RULE = Object.freeze({
  transOpen: "true",
  textStyle: "style_a",
  apiSlug: "api_a",
  fromLang: "auto",
  toLang: "zh-TW",
});

const SETTING = Object.freeze({
  transApis: [
    { apiSlug: "api_a", apiName: "API A" },
    { apiSlug: "api_b", apiName: "API B" },
  ],
});

// 網頁環境的原生 value setter：繞過 React 對受控輸入框的值追蹤
const nativeValueSetter = Object.getOwnPropertyDescriptor(
  HTMLInputElement.prototype,
  "value"
).set;

const mounted = [];

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

/**
 * @param {{ shielded: boolean, isContent?: boolean }} options
 *   shielded=true 時比照 ShadowDomManager 掛在有防護罩的 shadow root；
 *   isContent=false 時網域選項改從（模擬的）分頁網址產生
 */
async function mountPopup({ shielded, isContent = true }) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const scope = shielded ? host.attachShadow({ mode: "open" }) : host;
  if (shielded) shieldUntrustedEvents(scope);
  const appRoot = document.createElement("div");
  scope.appendChild(appRoot);
  const root = createRoot(appRoot);
  const processActions = jest.fn();
  const setRule = jest.fn();
  await act(async () => {
    root.render(
      <PopupCont
        rule={RULE}
        setting={SETTING}
        setRule={setRule}
        setSetting={jest.fn()}
        handleOpenSetting={jest.fn()}
        processActions={processActions}
        isContent={isContent}
      />
    );
  });
  await flush();
  mounted.push({ root, host });
  return { scope, processActions, setRule };
}

/** 網頁腳本的做法：改隱藏輸入框的值，再派送偽造的 input 事件 */
async function forgeAutofill(input, value) {
  nativeValueSetter.call(input, value);
  const forged = new Event("input", { bubbles: true });
  await act(async () => {
    input.dispatchEvent(forged);
  });
  expect(forged.isTrusted).toBe(false);
}

const autofillInputs = (scope) => [
  ...scope.querySelectorAll("input.MuiSelect-nativeInput"),
];

describe("🔒 Popup 下拉選單的隱藏自動填入輸入框", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    sendBgMsg.mockResolvedValue([]);
    getCurTab.mockResolvedValue({ id: 1, url: "https://sub.example.com/a" });
    getSiteRuleState.mockResolvedValue({ transOpen: false, pattern: "" });
  });

  afterEach(() => {
    mounted.splice(0).forEach(({ root, host }) => {
      act(() => root.unmount());
      host.remove();
    });
  });

  test("對照組：防護罩擋得住偽造的開關點擊", async () => {
    const { scope, processActions } = await mountPopup({ shielded: true });

    await act(async () => {
      scope.querySelector('input[type="checkbox"]').click();
    });

    expect(processActions).not.toHaveBeenCalled();
  });

  // 「一律翻譯這個網站」會寫進個人規則（之後每次打開都自動送出頁面文字）：網頁偽造的點擊不能打開它
  test("網頁偽造的點擊打不開「一律翻譯這個網站」", async () => {
    const { scope, processActions } = await mountPopup({ shielded: true });
    await flush();
    const siteAuto = scope.querySelector('input[name="siteAuto"]');
    expect(siteAuto).not.toBeNull();
    expect(siteAuto.disabled).toBe(false);

    await act(async () => {
      siteAuto.click();
    });
    await flush();

    expect(
      sendBgMsg.mock.calls.filter(([action]) => action === MSG_SAVE_RULE)
    ).toEqual([]);
    expect(saveRule).not.toHaveBeenCalled();
    expect(processActions).not.toHaveBeenCalled();
  });

  test("對照組：沒有防護罩時同樣的點擊會請背景頁存規則", async () => {
    const { scope } = await mountPopup({ shielded: false });
    await flush();

    await act(async () => {
      scope.querySelector('input[name="siteAuto"]').click();
    });
    await flush();

    expect(sendBgMsg).toHaveBeenCalledWith(
      MSG_SAVE_RULE,
      expect.objectContaining({ values: { transOpen: "true" }, inPlace: true })
    );
  });

  // 「隱藏原文」會順便開始翻譯（送出頁面文字），「一律翻譯這個網站」開著時還會寫進個人規則
  test("網頁偽造的點擊打不開「隱藏原文」", async () => {
    getSiteRuleState.mockResolvedValue({ transOpen: true, pattern: "a.com" });
    const { scope, processActions, setRule } = await mountPopup({
      shielded: true,
    });

    await act(async () => {
      scope.querySelector('input[name="transOnly"]').click();
    });
    await flush();

    expect(processActions).not.toHaveBeenCalled();
    expect(setRule).not.toHaveBeenCalled();
    expect(
      sendBgMsg.mock.calls.filter(([action]) => action === MSG_SAVE_RULE)
    ).toEqual([]);
  });

  test("對照組：沒有防護罩時同樣的點擊會改分頁、也會請背景頁存", async () => {
    getSiteRuleState.mockResolvedValue({ transOpen: true, pattern: "a.com" });
    const { scope, processActions } = await mountPopup({ shielded: false });

    await act(async () => {
      scope.querySelector('input[name="transOnly"]').click();
    });
    await flush();

    expect(processActions).toHaveBeenCalledWith({
      action: "trans_putrule",
      args: { transOnly: "true" },
    });
    expect(sendBgMsg).toHaveBeenCalledWith(
      MSG_SAVE_RULE,
      expect.objectContaining({ values: { transOnly: "true" }, inPlace: true })
    );
  });

  // 「重新翻譯畫面上的段落」不讀快取、重新送出，AI 服務會再計費一次：
  // 網頁拿得到面板的 shadow root，偽造的點擊不能替使用者按下去
  const retranslateButton = (scope) =>
    [...scope.querySelectorAll("button")].find(
      (button) => button.textContent === "retranslate_visible"
    );
  const refreshRequests = (processActions) => [
    ...processActions.mock.calls.filter(
      ([request]) => request?.action === MSG_TRANS_REFRESH
    ),
    ...sendBgMsg.mock.calls.filter(([action]) => action === MSG_TRANS_REFRESH),
    ...sendTabMsg.mock.calls.filter(([action]) => action === MSG_TRANS_REFRESH),
  ];

  test("網頁偽造的點擊按不下「重新翻譯畫面上的段落」", async () => {
    const { scope, processActions } = await mountPopup({ shielded: true });
    const button = retranslateButton(scope);
    expect(button).toBeDefined();
    expect(button.disabled).toBe(false);

    await act(async () => {
      button.click();
    });
    await act(async () => {
      button.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 })
      );
    });
    await flush();

    expect(refreshRequests(processActions)).toEqual([]);
    expect(processActions).not.toHaveBeenCalled();
    expect(scope.textContent).not.toContain("popup_retranslate_");
  });

  test("對照組：沒有防護罩時同樣的點擊會送出重新翻譯", async () => {
    const { scope, processActions } = await mountPopup({ shielded: false });

    await act(async () => {
      retranslateButton(scope).click();
    });
    await flush();

    expect(processActions).toHaveBeenCalledWith({
      action: MSG_TRANS_REFRESH,
    });
    expect(refreshRequests(processActions)).toHaveLength(1);
  });

  test.each([
    ["fromLang", "en"],
    ["toLang", "en"],
    ["apiSlug", "api_b"],
    ["textStyle", "style_b"],
  ])(
    "網頁偽造 %s 的 input 事件不會改規則、不會重新翻譯",
    async (name, value) => {
      const { scope, processActions, setRule } = await mountPopup({
        shielded: true,
      });
      const input = scope.querySelector(`input[name="${name}"]`);
      expect(input).not.toBeNull();

      await forgeAutofill(input, value);
      // change 事件被防護罩擋下；這裡直接確認 onChange 那一層也不認
      await act(async () => {
        input.dispatchEvent(new Event("change", { bubbles: true }));
      });

      expect(processActions).not.toHaveBeenCalled();
      expect(setRule).not.toHaveBeenCalled();
      expect(sendTabMsg).not.toHaveBeenCalled();
    }
  );

  test("網頁偽造作用網域的 input 事件不會換掉要存規則的網域", async () => {
    const { scope } = await mountPopup({ shielded: true, isContent: false });
    const domainInput = autofillInputs(scope).at(-1);
    const display = domainInput
      .closest(".MuiInputBase-root")
      .querySelector('[role="combobox"]');
    const options = getDomainOptions("https://sub.example.com/a");
    expect(domainInput.value).toBe(options[0]);
    const before = display.textContent;

    await forgeAutofill(domainInput, options[1]);

    expect(display.textContent).toBe(before);
  });

  test("使用者從選單挑選目標語言仍會更新規則", async () => {
    // jsdom 造不出 isTrusted 事件，不掛防護罩，只驗證 MUI 真正的選單路徑沒被誤擋
    const { scope, processActions, setRule } = await mountPopup({
      shielded: false,
    });
    const display = scope
      .querySelector('input[name="toLang"]')
      .closest(".MuiInputBase-root")
      .querySelector('[role="combobox"]');

    await act(async () => {
      display.dispatchEvent(
        new MouseEvent("mousedown", { bubbles: true, button: 0 })
      );
    });
    await act(async () => {
      scope
        .querySelector('[role="option"][data-value="en"]')
        .dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    expect(setRule).toHaveBeenCalledTimes(1);
    expect(processActions).toHaveBeenCalledWith({
      action: "trans_putrule",
      args: { toLang: "en" },
    });
  });
});
