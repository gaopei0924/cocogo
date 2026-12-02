/**
 * 第三方服務的告知與同意（config/setting.js 的 thirdPartyConsent）：
 * 第一次打開設定頁時的說明視窗、基本設定的開關，以及 Popup 的提示。
 * Chrome 線上應用程式商店要求在擴充功能裡清楚告知、取得同意之後，
 * 才能把文字送給使用者沒有選的服務（Google 翻譯備援、Bing／有道／漢典字典、輸入建議、字幕查字）。
 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import ThirdPartyConsentDialog, {
  THIRD_PARTY_CONSENT_ITEM_KEYS,
} from "./ThirdPartyConsentDialog";
import ThirdPartyConsentSwitch from "./ThirdPartyConsentSwitch";
import ThirdPartyConsentNotice from "../Popup/ThirdPartyConsentNotice";
import {
  hasThirdPartyConsent,
  isKeyFallbackActive,
  isThirdPartyConsentPending,
  newI18n,
} from "../../config";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("../../hooks/I18n", () => ({
  useI18n: () => (key) => key,
}));

const mockUpdateSetting = jest.fn();
let mockSetting;
jest.mock("../../hooks/Setting", () => ({
  useSetting: () => ({
    setting: mockSetting,
    updateSetting: mockUpdateSetting,
  }),
}));

let container;
let root;

function render(element) {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root.render(element);
  });
}

// MUI 的 Dialog 掛在 document.body 底下的 portal，要從整份文件找
const dialog = () => document.querySelector('[role="dialog"]');
const buttonByText = (text) =>
  [...document.querySelectorAll("button")].find(
    (button) => button.textContent === text
  );

afterEach(() => {
  act(() => {
    root?.unmount();
  });
  container?.remove();
  document.body.innerHTML = "";
  mockUpdateSetting.mockReset();
});

describe("consent helpers", () => {
  test.each([
    ["granted", true, false],
    ["denied", false, false],
    ["unset", false, true],
    [undefined, false, true],
    ["something else", false, true],
  ])("thirdPartyConsent %p", (value, granted, pending) => {
    const setting = { thirdPartyConsent: value };
    expect(hasThirdPartyConsent(setting)).toBe(granted);
    expect(isThirdPartyConsentPending(setting)).toBe(pending);
  });

  test("Google fallback needs both the switch and consent", () => {
    expect(isKeyFallbackActive({ thirdPartyConsent: "granted" })).toBe(true);
    expect(
      isKeyFallbackActive({
        thirdPartyConsent: "granted",
        fallbackOnMissingKey: false,
      })
    ).toBe(false);
    expect(isKeyFallbackActive({ fallbackOnMissingKey: true })).toBe(false);
    expect(isKeyFallbackActive(undefined)).toBe(false);
  });

  test("every message the dialog shows exists in Traditional Chinese and English", () => {
    const keys = [
      "third_party_consent_title",
      "third_party_consent_intro",
      ...THIRD_PARTY_CONSENT_ITEM_KEYS,
      "third_party_consent_note",
      "third_party_consent_accept",
      "third_party_consent_decline",
      "third_party_consent_switch",
      "third_party_consent_switch_helper",
      "third_party_lookup_paused",
      "popup_third_party_pending",
      "popup_third_party_review",
    ];
    for (const lang of ["zh_TW", "en"]) {
      const i18n = newI18n(lang);
      for (const key of keys) {
        expect(i18n(key)).not.toBe(key);
      }
    }
  });

  test("the disclosure names every service the text can go to", () => {
    const zh = newI18n("zh_TW");
    const listed = THIRD_PARTY_CONSENT_ITEM_KEYS.map((key) => zh(key)).join(
      "\n"
    );
    for (const name of ["Google", "Bing", "有道", "中國大陸", "漢典", "百度"]) {
      expect(listed).toContain(name);
    }
    // Bing 字典 2026-12 起不附 Cookie（apis/index.js 的 apiMicrosoftDict），說明不能再這樣寫
    expect(listed).not.toContain("Cookie");
  });
});

describe("ThirdPartyConsentDialog", () => {
  test("asks once while the user has not decided", () => {
    mockSetting = { thirdPartyConsent: "unset" };
    render(<ThirdPartyConsentDialog />);

    expect(dialog()).not.toBeNull();
    expect(dialog().textContent).toContain("third_party_consent_title");
    for (const key of THIRD_PARTY_CONSENT_ITEM_KEYS) {
      expect(dialog().textContent).toContain(key);
    }
  });

  test.each(["granted", "denied"])(
    "stays away once the user chose %s",
    (value) => {
      mockSetting = { thirdPartyConsent: value };
      render(<ThirdPartyConsentDialog />);

      expect(dialog()).toBeNull();
    }
  );

  test("an old setting without the field is asked too", () => {
    mockSetting = {};
    render(<ThirdPartyConsentDialog />);

    expect(dialog()).not.toBeNull();
  });

  test.each([
    ["third_party_consent_accept", "granted"],
    ["third_party_consent_decline", "denied"],
  ])("pressing %s stores %s", (buttonText, value) => {
    mockSetting = { thirdPartyConsent: "unset" };
    render(<ThirdPartyConsentDialog />);

    act(() => {
      buttonByText(buttonText).click();
    });

    expect(mockUpdateSetting).toHaveBeenCalledWith({
      thirdPartyConsent: value,
    });
  });

  test("cannot be dismissed with Escape (the user has to choose)", () => {
    mockSetting = { thirdPartyConsent: "unset" };
    render(<ThirdPartyConsentDialog />);

    act(() => {
      dialog().dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
      );
    });

    expect(dialog()).not.toBeNull();
    expect(mockUpdateSetting).not.toHaveBeenCalled();
  });
});

describe("ThirdPartyConsentSwitch", () => {
  const checkbox = () => container.querySelector('input[type="checkbox"]');

  test("is off until the user agrees, and turning it on stores the consent", () => {
    mockSetting = { thirdPartyConsent: "unset" };
    render(<ThirdPartyConsentSwitch />);

    expect(checkbox().checked).toBe(false);
    expect(container.textContent).toContain(
      "third_party_consent_switch_helper"
    );
    act(() => {
      checkbox().click();
    });
    expect(mockUpdateSetting).toHaveBeenCalledWith({
      thirdPartyConsent: "granted",
    });
  });

  test("turning it off stores a refusal", () => {
    mockSetting = { thirdPartyConsent: "granted" };
    render(<ThirdPartyConsentSwitch />);

    expect(checkbox().checked).toBe(true);
    act(() => {
      checkbox().click();
    });
    expect(mockUpdateSetting).toHaveBeenCalledWith({
      thirdPartyConsent: "denied",
    });
  });
});

describe("ThirdPartyConsentNotice (popup)", () => {
  test("points to the settings page while the choice is pending", () => {
    mockSetting = { thirdPartyConsent: "unset" };
    const onOpenSetting = jest.fn();
    render(<ThirdPartyConsentNotice onOpenSetting={onOpenSetting} />);

    expect(container.textContent).toContain("popup_third_party_pending");
    act(() => {
      buttonByText("popup_third_party_review").click();
    });
    expect(onOpenSetting).toHaveBeenCalledTimes(1);
  });

  test.each(["granted", "denied"])(
    "is hidden after the user chose %s",
    (value) => {
      mockSetting = { thirdPartyConsent: value };
      render(<ThirdPartyConsentNotice onOpenSetting={jest.fn()} />);

      expect(container.textContent).toBe("");
    }
  );
});
