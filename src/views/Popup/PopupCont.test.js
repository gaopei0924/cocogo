import { act } from "react";
import { createRoot } from "react-dom/client";
import PopupCont from "./PopupCont";
import { sendBgMsg, getCurTab } from "../../libs/msg";
import { tryClearCaches } from "../../libs/cache";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const MOCK_TEXTS = {
  translate_alt: "翻譯",
  text_style_alt: "譯文樣式",
};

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
  useI18n: () => (key) => MOCK_TEXTS[key] || key,
}));

jest.mock("../../hooks/Setting", () => ({
  useSetting: () => ({
    setting: { uiLang: "zh_TW", blacklist: "" },
    updateSetting: jest.fn(),
  }),
}));

jest.mock("../../hooks/CustomStyles", () => ({
  useAllTextStyles: () => ({ allTextStyles: [] }),
}));

jest.mock("../../libs/cache", () => ({
  tryClearCaches: jest.fn(() => Promise.resolve()),
}));

jest.mock("../../libs/rules", () => ({
  saveRule: jest.fn(),
}));

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function render() {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() =>
    root.render(
      <PopupCont
        rule={{ transOpen: "false", textStyle: "", apiSlug: "", fromLang: "auto", toLang: "zh-TW" }}
        setting={{ transApis: [] }}
        setRule={jest.fn()}
        setSetting={jest.fn()}
        handleOpenSetting={jest.fn()}
      />
    )
  );
  await flush();
  return {
    container,
    button: (text) =>
      [...container.querySelectorAll("button")].find(
        (b) => b.textContent === text
      ),
    unmount: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}

describe("PopupCont", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    sendBgMsg.mockResolvedValue([
      { name: "toggleTranslate", shortcut: "Alt+Q" },
      { name: "toggleStyle", shortcut: "Alt+C" },
    ]);
    getCurTab.mockResolvedValue({ id: 1, url: "https://example.com/a" });
  });

  test("labels the main switch with the real shortcut in full-width brackets", async () => {
    const view = await render();

    expect(view.container.textContent).toContain("翻譯（Alt+Q）");
    expect(view.container.textContent).toContain("譯文樣式（Alt+C）");
    view.unmount();
  });

  test("uses the shared footer and never links to the upstream store page", async () => {
    const view = await render();

    expect(view.button("appreciate_support")).not.toBeUndefined();
    expect(view.button("setting")).not.toBeUndefined();
    expect(view.container.innerHTML).not.toMatch(/kiss-translator/i);
    view.unmount();
  });

  test("confirms that the cache was cleared", async () => {
    const view = await render();

    await act(async () => {
      view.button("clear_cache").click();
    });
    await flush();

    expect(tryClearCaches).toHaveBeenCalledTimes(1);
    expect(view.container.textContent).toContain("popup_cache_cleared");
    view.unmount();
  });
});
