import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, Routes, Route } from "react-router-dom";
import ContentShell from "./ContentShell";
import {
  APIKEY_NOTICE_STATE,
  APIKEY_NOTICE_STORAGE_KEY,
} from "./apiKeyOnboarding";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const ROUTER_FUTURE = { v7_startTransition: true, v7_relativeSplatPath: true };
let mockSetting;

jest.mock("../../hooks/I18n", () => ({
  useI18n: () => (key) => key,
}));

jest.mock("../../hooks/Setting", () => ({
  useSetting: () => ({ setting: mockSetting }),
}));

function Page({ id }) {
  return <div data-testid={id} />;
}

// 擴充功能的本機儲存：用記憶體模擬（真的 libs/storage 會載入只能在擴充功能裡跑的 polyfill）
const mockStore = new Map();
let mockRules;

jest.mock("../../libs/storage", () => ({
  storage: {
    get: (key) => Promise.resolve(mockStore.get(key)),
    set: (key, val) => {
      mockStore.set(key, val);
      return Promise.resolve();
    },
  },
  getRulesWithDefault: () => Promise.resolve(mockRules),
}));

const markFreshInstall = () =>
  mockStore.set(APIKEY_NOTICE_STORAGE_KEY, APIKEY_NOTICE_STATE.PENDING);

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

function render(path) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() =>
    root.render(
      <MemoryRouter initialEntries={[path]} future={ROUTER_FUTURE}>
        <Routes>
          <Route element={<ContentShell />}>
            <Route index element={<Page id="setting-page" />} />
            <Route path="apis" element={<Page id="apis-page" />} />
            <Route path="prompts" element={<Page id="prompts-page" />} />
            <Route path="rules" element={<Page id="rules-page" />} />
          </Route>
        </Routes>
      </MemoryRouter>
    )
  );
  return {
    container,
    byTestId: (id) => container.querySelector(`[data-testid='${id}']`),
    button: (text) =>
      [...container.querySelectorAll("button, a")].find(
        (b) => b.textContent === text
      ),
    unmount: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}

describe("Options ContentShell", () => {
  beforeEach(() => {
    mockStore.clear();
    mockSetting = { transApis: [] };
    mockRules = [{ pattern: "*", apiSlug: "OpenAI" }];
  });

  test("renders the page inside a width-capped container", () => {
    const view = render("/rules");

    const content = view.byTestId("options-content");
    expect(content).not.toBe(null);
    expect(content.contains(view.byTestId("rules-page"))).toBe(true);
    expect(content.getAttribute("data-fill-viewport")).toBe(null);
    view.unmount();
  });

  test("gives the API page a viewport-height frame", () => {
    const view = render("/apis");

    expect(
      view.byTestId("options-content").getAttribute("data-fill-viewport")
    ).toBe("true");
    expect(view.byTestId("apis-page")).not.toBe(null);
    view.unmount();
  });

  test("gives the prompts page the same viewport-height frame", () => {
    const view = render("/prompts");

    expect(
      view.byTestId("options-content").getAttribute("data-fill-viewport")
    ).toBe("true");
    expect(view.byTestId("prompts-page")).not.toBe(null);
    view.unmount();
  });

  test("guides a new user without any API key to the API page", async () => {
    markFreshInstall();
    const view = render("/");
    await flush();

    const notice = view.byTestId("apikey-notice");
    expect(notice).not.toBe(null);
    expect(notice.textContent).toContain("options_apikey_notice_title");

    act(() => {
      view.button("options_apikey_notice_action").click();
    });
    expect(view.byTestId("apis-page")).not.toBe(null);
    // 已經在 API 頁面了，不再重複提示
    expect(view.byTestId("apikey-notice")).toBe(null);
    view.unmount();
  });

  test("can be dismissed and stays dismissed", async () => {
    markFreshInstall();
    const view = render("/");
    await flush();

    const close = view.byTestId("apikey-notice").querySelector(
      "[aria-label='options_dismiss_notice']"
    );
    act(() => close.click());
    await flush();

    expect(view.byTestId("apikey-notice")).toBe(null);
    expect(mockStore.get(APIKEY_NOTICE_STORAGE_KEY)).toBe(
      APIKEY_NOTICE_STATE.DISMISSED
    );
    view.unmount();

    const again = render("/");
    await flush();
    expect(again.byTestId("apikey-notice")).toBe(null);
    again.unmount();
  });

  test("stays hidden once a key is configured", async () => {
    markFreshInstall();
    mockSetting = {
      transApis: [{ apiType: "OpenAI", apiSlug: "OpenAI", key: "sk-test" }],
    };
    const view = render("/");
    await flush();

    expect(view.byTestId("apikey-notice")).toBe(null);
    view.unmount();
  });

  test("stays hidden when the active translator needs no key (Chrome built-in AI)", async () => {
    markFreshInstall();
    mockSetting = {
      transApis: [{ apiType: "BuiltinAI", apiSlug: "BuiltinAI" }],
    };
    mockRules = [{ pattern: "*", apiSlug: "BuiltinAI" }];
    const view = render("/");
    await flush();

    expect(view.byTestId("apikey-notice")).toBe(null);
    view.unmount();
  });

  test("never shows for existing users who updated (no install record)", async () => {
    const view = render("/");
    await flush();

    expect(view.byTestId("apikey-notice")).toBe(null);
    view.unmount();
  });
});
