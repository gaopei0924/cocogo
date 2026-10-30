import { act } from "react";
import { createRoot } from "react-dom/client";
import KeyFallbackSwitch from "./KeyFallbackSwitch";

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

function renderSwitch() {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root.render(<KeyFallbackSwitch />);
  });
}

const getCheckbox = () => container.querySelector('input[type="checkbox"]');

describe("KeyFallbackSwitch", () => {
  beforeEach(() => {
    mockUpdateSetting.mockReset();
    mockSetting = {};
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  test("is on for an old setting that has never stored the switch", () => {
    renderSwitch();

    expect(getCheckbox().checked).toBe(true);
    expect(container.textContent).toContain("key_fallback_switch");
    // 開關旁要說清楚：沒有金鑰時文字會送到 Google
    expect(container.textContent).toContain("key_fallback_switch_helper");
  });

  test("turning it off stores false", () => {
    renderSwitch();

    act(() => {
      getCheckbox().click();
    });

    expect(mockUpdateSetting).toHaveBeenCalledWith({
      fallbackOnMissingKey: false,
    });
  });

  test("turning it back on stores true", () => {
    mockSetting = { fallbackOnMissingKey: false };
    renderSwitch();

    expect(getCheckbox().checked).toBe(false);
    act(() => {
      getCheckbox().click();
    });

    expect(mockUpdateSetting).toHaveBeenCalledWith({
      fallbackOnMissingKey: true,
    });
  });

  test("links the helper text to the switch for screen readers", () => {
    renderSwitch();

    const describedBy = getCheckbox().getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy).textContent).toBe(
      "key_fallback_switch_helper"
    );
  });
});
