/**
 * 擴充功能更新或重新載入後，舊分頁上方的「請重新整理頁面」提示（libs/reloadHint.js）：
 * 只在頂層頁面、自己的 shadow root 裡、每個頁面只顯示一次，按鈕只認真實的點擊，XHTML 文件也能用。
 */
jest.mock("./log", () => ({
  ...jest.requireActual("./log"),
  kissLog: jest.fn(),
}));
// 🔒 按鈕只認真實的點擊；jsdom 無法把事件設成 isTrusted，帶 mockTrusted 標記的事件視為真實操作
jest.mock("./trustedEvent", () => {
  const actual = jest.requireActual("./trustedEvent");
  return {
    ...actual,
    isTrustedEvent: (event) =>
      event?.mockTrusted === true || actual.isTrustedEvent(event),
  };
});

const { I18N } = require("../config");

const TEXTS = {
  message: "Cocogo was updated. Reload this page.",
  reload: "Reload page",
  close: "Close",
};

// 「只顯示一次」記在模組裡：每個測試載入一份新的模組，等於一個新的頁面
const loadModule = () => {
  let mod;
  jest.isolateModules(() => {
    mod = require("./reloadHint");
  });
  return mod;
};

// 可以控制 location.reload、是不是頂層的假 window（jsdom 的 location.reload 換不掉）
const fakeWin = ({ doc = document, top, dark = false } = {}) => {
  const win = {
    document: doc,
    location: { reload: jest.fn() },
    matchMedia: () => ({ matches: dark }),
  };
  win.self = win;
  win.top = top || win;
  return win;
};

const realClick = () => {
  const event = new MouseEvent("click", { bubbles: true, composed: true });
  event.mockTrusted = true;
  return event;
};

const hostOf = (doc, id) => doc.getElementById(id);
const partsOf = (host) => {
  const card = host.shadowRoot.firstElementChild;
  const [message, reloadButton, closeButton] = card.children;
  return { card, message, reloadButton, closeButton };
};

beforeEach(() => {
  // 說明文字是提示掛上之後才填的（給螢幕閱讀器念），用假的計時器控制
  jest.useFakeTimers();
  document.documentElement.innerHTML =
    '<head></head><body><div id="root"><p>Page</p></div></body>';
});

afterEach(() => {
  jest.useRealTimers();
  document
    .querySelectorAll("[id$='-reload-hint']")
    .forEach((node) => node.remove());
});

describe("createReloadHintTexts", () => {
  test("captures the three strings in the UI language", () => {
    const { createReloadHintTexts } = loadModule();

    expect(createReloadHintTexts("zh_TW")).toEqual({
      message: I18N.page_reload_hint.zh_TW,
      reload: I18N.popup_reload_page.zh_TW,
      close: I18N.close.zh_TW,
    });
    expect(createReloadHintTexts("en").message).toBe(I18N.page_reload_hint.en);
  });

  test("falls back to the default UI language", () => {
    const { createReloadHintTexts } = loadModule();
    expect(createReloadHintTexts(undefined).message).toBe(
      I18N.page_reload_hint.zh_TW
    );
  });
});

describe("showReloadHint", () => {
  test("adds one out-of-flow notice under <html>, outside the page body", () => {
    const { showReloadHint, RELOAD_HINT_ID } = loadModule();
    const win = fakeWin();

    expect(showReloadHint(TEXTS, { win })).toBe(true);

    const host = hostOf(document, RELOAD_HINT_ID);
    expect(host.parentNode).toBe(document.documentElement);
    expect(document.body.contains(host)).toBe(false);
    expect(host.classList.contains("notranslate")).toBe(true);
    expect(host.getAttribute("translate")).toBe("no");
    expect(host.style.position).toBe("fixed");
    // 內容都在 shadow root 裡，網頁的 DOM 讀不到文字、樣式也碰不到
    expect(host.textContent).toBe("");
    expect(host.shadowRoot).not.toBeNull();

    const { card, message, reloadButton, closeButton } = partsOf(host);
    expect(card.getAttribute("role")).toBe("status");
    // 即時區域先空著放上頁面，稍後才填文字：螢幕閱讀器才會把它當成變化念出來
    expect(message.textContent).toBe("");
    jest.advanceTimersByTime(100);
    expect(message.textContent).toBe(TEXTS.message);
    expect(reloadButton.localName).toBe("button");
    expect(reloadButton.textContent).toBe(TEXTS.reload);
    expect(closeButton.getAttribute("aria-label")).toBe(TEXTS.close);
    // 不靠 <style>：網站的 CSP 擋內嵌樣式表時照樣有樣式
    expect(host.shadowRoot.querySelector("style")).toBeNull();
  });

  test("the reload button reloads on a real click only", () => {
    const { showReloadHint, RELOAD_HINT_ID } = loadModule();
    const win = fakeWin();
    showReloadHint(TEXTS, { win });
    const { reloadButton } = partsOf(hostOf(document, RELOAD_HINT_ID));

    // 🔒 open shadow root 網頁拿得到按鈕，click() 不能替讀者重新整理頁面
    reloadButton.click();
    expect(win.location.reload).not.toHaveBeenCalled();

    reloadButton.dispatchEvent(realClick());
    expect(win.location.reload).toHaveBeenCalledTimes(1);
  });

  test("the close button removes it, and it never comes back on this page", () => {
    const { showReloadHint, RELOAD_HINT_ID } = loadModule();
    const win = fakeWin();
    showReloadHint(TEXTS, { win });
    const { closeButton } = partsOf(hostOf(document, RELOAD_HINT_ID));

    closeButton.click();
    expect(hostOf(document, RELOAD_HINT_ID)).not.toBeNull();

    closeButton.dispatchEvent(realClick());
    expect(hostOf(document, RELOAD_HINT_ID)).toBeNull();
    expect(win.location.reload).not.toHaveBeenCalled();

    expect(showReloadHint(TEXTS, { win })).toBe(false);
    expect(hostOf(document, RELOAD_HINT_ID)).toBeNull();
  });

  test("a second call while it is showing does not add another one", () => {
    const { showReloadHint, RELOAD_HINT_ID } = loadModule();
    const win = fakeWin();

    expect(showReloadHint(TEXTS, { win })).toBe(true);
    expect(showReloadHint(TEXTS, { win })).toBe(false);
    expect(document.querySelectorAll(`#${RELOAD_HINT_ID}`)).toHaveLength(1);
  });

  // Kobo 的章節 iframe 靠內容寬度量頁數，裡面不能多任何元素
  test("never renders inside a child frame", () => {
    const { showReloadHint, RELOAD_HINT_ID } = loadModule();
    const win = fakeWin({ top: {} });

    expect(showReloadHint(TEXTS, { win })).toBe(false);
    expect(hostOf(document, RELOAD_HINT_ID)).toBeNull();
  });

  test("does nothing without texts", () => {
    const { showReloadHint, RELOAD_HINT_ID } = loadModule();

    expect(showReloadHint(null, { win: fakeWin() })).toBe(false);
    expect(hostOf(document, RELOAD_HINT_ID)).toBeNull();
  });

  // 閱讀器外殼常在整個文件上聽點擊來翻頁：按提示上的按鈕不能順便翻頁
  test("presses on the notice do not reach the page's own handlers", () => {
    const { showReloadHint, RELOAD_HINT_ID } = loadModule();
    showReloadHint(TEXTS, { win: fakeWin() });
    const { closeButton } = partsOf(hostOf(document, RELOAD_HINT_ID));
    const pageHandler = jest.fn();
    document.addEventListener("click", pageHandler);
    document.addEventListener("pointerdown", pageHandler);

    closeButton.dispatchEvent(
      new Event("pointerdown", { bubbles: true, composed: true })
    );
    closeButton.dispatchEvent(realClick());

    document.removeEventListener("click", pageHandler);
    document.removeEventListener("pointerdown", pageHandler);
    expect(pageHandler).not.toHaveBeenCalled();
  });

  test.each([
    ["dark", "dark", false],
    ["auto on a dark system", "auto", true],
  ])(
    "uses the dark surface when the setting is %s",
    (_label, darkMode, dark) => {
      const { showReloadHint, RELOAD_HINT_ID } = loadModule();
      showReloadHint(TEXTS, { win: fakeWin({ dark }), darkMode });
      const { card } = partsOf(hostOf(document, RELOAD_HINT_ID));

      expect(card.style.background).not.toMatch(/255, 255, 255|#fff/i);
    }
  );

  test("stays light when the setting says light, even on a dark system", () => {
    const { showReloadHint, RELOAD_HINT_ID } = loadModule();
    showReloadHint(TEXTS, { win: fakeWin({ dark: true }), darkMode: "light" });
    const { card } = partsOf(hostOf(document, RELOAD_HINT_ID));

    expect(card.style.background).toMatch(/255, 255, 255|#fff/i);
  });

  // 電子書等 XHTML 頁面是 XML 文件：innerHTML 走 XML 解析、createElement 不保證是 HTML 元素
  test("works in an XHTML (XML) document without parsing any HTML", () => {
    const { showReloadHint, RELOAD_HINT_ID } = loadModule();
    const xhtml = new DOMParser().parseFromString(
      '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>t</title></head><body><p>Text</p></body></html>',
      "application/xhtml+xml"
    );
    const innerHtmlSetter = jest.spyOn(Element.prototype, "innerHTML", "set");
    const win = fakeWin({ doc: xhtml });

    expect(showReloadHint(TEXTS, { win })).toBe(true);
    expect(innerHtmlSetter).not.toHaveBeenCalled();
    innerHtmlSetter.mockRestore();

    const host = xhtml.getElementById(RELOAD_HINT_ID);
    expect(host.parentNode).toBe(xhtml.documentElement);
    expect(host.namespaceURI).toBe("http://www.w3.org/1999/xhtml");
    const { message, reloadButton } = partsOf(host);
    jest.advanceTimersByTime(100);
    expect(message.textContent).toBe(TEXTS.message);
    expect(reloadButton.namespaceURI).toBe("http://www.w3.org/1999/xhtml");

    reloadButton.dispatchEvent(realClick());
    expect(win.location.reload).toHaveBeenCalledTimes(1);
  });

  test("a failure while building it is logged, not thrown", () => {
    const { showReloadHint } = loadModule();
    const { kissLog } = require("./log");
    const win = fakeWin();
    const attach = jest
      .spyOn(Element.prototype, "attachShadow")
      .mockImplementation(() => {
        throw new Error("no shadow dom here");
      });

    expect(() => showReloadHint(TEXTS, { win })).not.toThrow();
    expect(showReloadHint(TEXTS, { win })).toBe(false);
    attach.mockRestore();
    expect(kissLog).toHaveBeenCalled();
  });
});
