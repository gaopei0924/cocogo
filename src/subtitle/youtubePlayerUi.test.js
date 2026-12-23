import DomManager from "../libs/domManager.js";
import { SUBTITLE_WINDOW_BG } from "../config/setting.js";
import { YouTubePlayerUi } from "./youtubePlayerUi.js";

const mockDestroy = jest.fn();
const mockHide = jest.fn();
const mockShow = jest.fn();
const mockUpdateProps = jest.fn();

jest.mock("../libs/domManager.js", () => jest.fn());

jest.mock("../config", () => ({
  APP_NAME: "Kiss Translator",
}));

jest.mock("../libs/svg.js", () => ({
  createLogoSVG: ({ isSelected } = {}) => {
    const el = global.document.createElement("span");
    el.dataset.selected = isSelected ? "true" : "false";
    return el;
  },
}));

jest.mock("./Menus.js", () => ({
  Menus: () => null,
}));

// 對比計算（WCAG 2.x）：半透明的深色底疊在全白的影片畫面上，文字再疊在這個底上
const parseColor = (value) => {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value.trim());
  if (hex) {
    const digits =
      hex[1].length === 3 ? hex[1].replace(/./g, (ch) => ch + ch) : hex[1];
    const n = parseInt(digits, 16);
    return { r: n >> 16, g: (n >> 8) & 255, b: n & 255, a: 1 };
  }
  const [r, g, b, a = 1] = value.match(/[\d.]+/g).map(Number);
  return { r, g, b, a };
};
const over = (top, bottom) => ({
  r: top.r * top.a + bottom.r * (1 - top.a),
  g: top.g * top.a + bottom.g * (1 - top.a),
  b: top.b * top.a + bottom.b * (1 - top.a),
  a: 1,
});
const luminance = ({ r, g, b }) =>
  [r, g, b]
    .map((channel) => {
      const c = channel / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    })
    .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
const WHITE = { r: 255, g: 255, b: 255, a: 1 };
/**
 * 文字在「半透明底色疊在白色畫面上」的對比。
 *
 * @param {string} text 文字顏色。
 * @param {string} background 底色（可以是半透明）。
 * @param {number} [textOpacity=1] 文字所在元素的 opacity。
 * @returns {number} 對比值，例如 4.5。
 */
const contrastOverWhite = (text, background, textOpacity = 1) => {
  const bg = over(parseColor(background), WHITE);
  const fg = over({ ...parseColor(text), a: textOpacity }, bg);
  const [light, dark] = [luminance(fg), luminance(bg)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
};

describe("YouTubePlayerUi", () => {
  let setting;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    DomManager.mockImplementation(() => ({
      destroy: mockDestroy,
      hide: mockHide,
      show: mockShow,
      updateProps: mockUpdateProps,
    }));
    document.body.innerHTML = "";
    setting = { hideSubtitleButton: false, showLoadNotification: true };
  });

  afterEach(() => {
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
  });

  function createUi(videoEl = null, extra = {}) {
    return new YouTubePlayerUi({
      getSetting: () => setting,
      getMenuProps: () => ({ progressed: 0 }),
      getVideoEl: () => videoEl,
      ...extra,
    });
  }

  test("removes and reinjects the subtitle toggle button", () => {
    document.body.innerHTML = '<div class="ytp-right-controls"></div>';
    const controls = document.querySelector(".ytp-right-controls");
    const ui = createUi();

    ui.injectToggleButton(controls);
    expect(document.querySelector(".kiss-subtitle-button")).not.toBeNull();

    setting.hideSubtitleButton = true;
    ui.removeToggleButton();
    expect(document.querySelector(".kiss-subtitle-button")).toBeNull();
    expect(mockDestroy).toHaveBeenCalledTimes(1);

    setting.hideSubtitleButton = false;
    ui.injectToggleButton(controls);
    expect(document.querySelector(".kiss-subtitle-button")).not.toBeNull();
  });

  test("hides notification when loading notification setting is disabled", () => {
    document.body.innerHTML = "<div><div><video></video></div></div>";
    const videoEl = document.querySelector("video");
    const ui = createUi(videoEl);

    ui.showNotification("loading");
    const notification = document.querySelector(".kiss-notification");
    expect(notification.textContent).toBe("loading");
    expect(notification.style.opacity).toBe("1");

    setting.showLoadNotification = false;
    ui.showNotification("hidden");
    expect(notification.style.opacity).toBe("0");
  });

  describe("subtitle menu button", () => {
    const i18n = (key) => ({ subtitle_menu_button: "字幕設定" })[key] || "";
    const getButton = () => document.querySelector(".kiss-subtitle-button");
    const isLogoSelected = () =>
      getButton().firstElementChild.dataset.selected === "true";
    // 記下 document 上 capture 階段的監聽：選單關著的時候一個都不能留
    const activeListeners = () => {
      const count = (spy, type) =>
        spy.mock.calls.filter(
          ([eventType, , capture]) => eventType === type && capture === true
        ).length;
      return {
        pointerdown:
          count(addSpy, "pointerdown") - count(removeSpy, "pointerdown"),
        keydown: count(addSpy, "keydown") - count(removeSpy, "keydown"),
      };
    };
    let addSpy;
    let removeSpy;

    function injectButton(extra = { i18n }) {
      document.body.innerHTML =
        '<div id="player"><div class="ytp-right-controls"></div></div><p id="elsewhere"></p>';
      const ui = createUi(null, extra);
      ui.injectToggleButton(document.querySelector(".ytp-right-controls"));
      return ui;
    }

    beforeEach(() => {
      addSpy = jest.spyOn(document, "addEventListener");
      removeSpy = jest.spyOn(document, "removeEventListener");
    });

    afterEach(() => {
      // 拆掉還留著的監聽，免得影響下一個測試
      addSpy.mock.calls.forEach(([type, listener, capture]) =>
        document.removeEventListener(type, listener, capture)
      );
      addSpy.mockRestore();
      removeSpy.mockRestore();
    });

    test("says what it is and whether the menu is open", () => {
      injectButton();

      expect(getButton().getAttribute("aria-label")).toBe(
        "Kiss Translator 字幕設定"
      );
      expect(getButton().getAttribute("aria-expanded")).toBe("false");

      getButton().click();
      expect(getButton().getAttribute("aria-expanded")).toBe("true");
      expect(isLogoSelected()).toBe(true);
      expect(mockShow).toHaveBeenCalledTimes(1);

      getButton().click();
      expect(getButton().getAttribute("aria-expanded")).toBe("false");
      expect(isLogoSelected()).toBe(false);
      expect(mockHide).toHaveBeenCalledTimes(1);
    });

    test("falls back to the product name when no wording is available", () => {
      injectButton({});

      expect(getButton().getAttribute("aria-label")).toBe("Kiss Translator");
    });

    test("pressing somewhere else closes the menu", () => {
      injectButton();
      getButton().click();

      document
        .getElementById("elsewhere")
        .dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));

      expect(mockHide).toHaveBeenCalledTimes(1);
      expect(getButton().getAttribute("aria-expanded")).toBe("false");
      expect(isLogoSelected()).toBe(false);
    });

    test("pressing somewhere else is not cancelled, so the page still gets the click", () => {
      injectButton();
      getButton().click();
      const event = new MouseEvent("pointerdown", {
        bubbles: true,
        cancelable: true,
      });
      const pageListener = jest.fn();
      document
        .getElementById("elsewhere")
        .addEventListener("pointerdown", pageListener);

      document.getElementById("elsewhere").dispatchEvent(event);

      expect(event.defaultPrevented).toBe(false);
      expect(pageListener).toHaveBeenCalledTimes(1);
    });

    // 按鈕自己的 click 會負責關；pointerdown 先關一次的話，click 又會把它打開
    test("pressing the button itself closes the menu once, without reopening it", () => {
      injectButton();
      getButton().click();

      getButton().dispatchEvent(
        new MouseEvent("pointerdown", { bubbles: true })
      );
      expect(mockHide).not.toHaveBeenCalled();
      getButton().click();

      expect(mockHide).toHaveBeenCalledTimes(1);
      expect(mockShow).toHaveBeenCalledTimes(1);
      expect(getButton().getAttribute("aria-expanded")).toBe("false");
    });

    test("pressing inside the menu area keeps it open", () => {
      injectButton();
      getButton().click();
      const menuArea = document.createElement("div");
      document.querySelector(".kiss-subtitle-controls").appendChild(menuArea);

      menuArea.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));

      expect(mockHide).not.toHaveBeenCalled();
      expect(getButton().getAttribute("aria-expanded")).toBe("true");
    });

    test("Esc closes the menu without swallowing the key", () => {
      injectButton();
      getButton().click();
      const event = new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      });
      const pageListener = jest.fn();
      window.addEventListener("keydown", pageListener);

      document.body.dispatchEvent(event);
      window.removeEventListener("keydown", pageListener);

      expect(mockHide).toHaveBeenCalledTimes(1);
      expect(getButton().getAttribute("aria-expanded")).toBe("false");
      expect(event.defaultPrevented).toBe(false);
      expect(pageListener).toHaveBeenCalledTimes(1);
    });

    test("other keys leave the menu open", () => {
      injectButton();
      getButton().click();

      document.body.dispatchEvent(
        new KeyboardEvent("keydown", { key: " ", bubbles: true })
      );
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", { key: "k", bubbles: true })
      );

      expect(mockHide).not.toHaveBeenCalled();
    });

    test("listens for Esc and outside presses only while the menu is open", () => {
      injectButton();
      expect(activeListeners()).toEqual({ pointerdown: 0, keydown: 0 });

      getButton().click();
      expect(activeListeners()).toEqual({ pointerdown: 1, keydown: 1 });

      getButton().click();
      expect(activeListeners()).toEqual({ pointerdown: 0, keydown: 0 });

      // 再打開、用 Esc 關：一樣不留監聽
      getButton().click();
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
      );
      expect(activeListeners()).toEqual({ pointerdown: 0, keydown: 0 });

      // 選單關著時按 Esc（例如退出全螢幕）跟我們無關
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
      );
      expect(mockHide).toHaveBeenCalledTimes(2);
    });

    test("removing the button while the menu is open also stops listening", () => {
      const ui = injectButton();
      getButton().click();

      ui.removeToggleButton();

      expect(activeListeners()).toEqual({ pointerdown: 0, keydown: 0 });
      expect(() =>
        document.body.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
        )
      ).not.toThrow();
    });

    test("a button injected again starts closed", () => {
      const ui = injectButton();
      getButton().click();
      ui.removeToggleButton();

      ui.injectToggleButton(document.querySelector(".ytp-right-controls"));

      expect(getButton().getAttribute("aria-expanded")).toBe("false");
      getButton().click();
      expect(getButton().getAttribute("aria-expanded")).toBe("true");
      expect(mockShow).toHaveBeenCalledTimes(2);
    });
  });

  // 選單最下面那一行看的是 YouTube 的 CC 按鈕；按鈕的樣子會自己變（播完廣告、換影片、字幕清單晚一點才載入），
  // 選單開著時要跟著換說法，不然會停在「等待字幕中」或說錯
  describe("while the menu is open, the state of YouTube's CC button", () => {
    const SETTLE_MS = 300;
    const getCcButton = () =>
      document.querySelector("button.ytp-subtitles-button");
    // MutationObserver 的回呼排在 microtask
    const settle = async (ms = SETTLE_MS) => {
      await Promise.resolve();
      jest.advanceTimersByTime(ms);
    };

    function openMenu({ dimmed = false, ad = false } = {}) {
      document.body.innerHTML = `
        <div class="html5-video-player ${ad ? "ad-showing" : ""}">
          <div class="ytp-right-controls">
            <button class="ytp-subtitles-button" aria-pressed="false"><svg ${
              dimmed ? 'fill-opacity="0.3"' : ""
            }></svg></button>
          </div>
        </div>`;
      const ui = createUi();
      ui.injectToggleButton(document.querySelector(".ytp-right-controls"));
      document.querySelector(".kiss-subtitle-button").click();
      mockUpdateProps.mockClear();
      return ui;
    }

    test("播完廣告、按鈕恢復正常後，選單重寫一次", async () => {
      openMenu({ dimmed: true, ad: true });

      // 真的 YouTube：廣告的標記先拿掉，約 90 毫秒後圖示才恢復
      document
        .querySelector(".html5-video-player")
        .classList.remove("ad-showing");
      await settle(90);
      getCcButton().querySelector("svg").removeAttribute("fill-opacity");
      await settle();

      // 中間那一下（看起來像「這部影片沒有字幕」）不寫出來
      expect(mockUpdateProps).toHaveBeenCalledTimes(1);
    });

    test("使用者按了 CC 時也重寫", async () => {
      openMenu();

      getCcButton().setAttribute("aria-pressed", "true");
      await settle();

      expect(mockUpdateProps).toHaveBeenCalledTimes(1);
    });

    test("播放器的其他變化不重寫（控制列收起、滑鼠提示）", async () => {
      openMenu();

      document
        .querySelector(".html5-video-player")
        .classList.add("ytp-autohide");
      getCcButton().setAttribute("data-tooltip-title", "字幕 (c)");
      await settle();

      expect(mockUpdateProps).not.toHaveBeenCalled();
    });

    test.each([
      [
        "選單關掉",
        () => document.querySelector(".kiss-subtitle-button").click(),
      ],
      ["按鈕拿掉", (ui) => ui.removeToggleButton()],
    ])("%s之後不再留意", async (_, close) => {
      const ui = openMenu();
      getCcButton().setAttribute("aria-pressed", "true");
      await Promise.resolve();

      close(ui);
      getCcButton().setAttribute("aria-pressed", "false");
      await settle();

      expect(mockUpdateProps).not.toHaveBeenCalled();
    });
  });

  describe("notification bubble", () => {
    function showOne(message, duration) {
      document.body.innerHTML = "<div><div><video></video></div></div>";
      const ui = createUi(document.querySelector("video"));
      ui.showNotification(message, duration);
      return document.querySelector(".kiss-notification");
    }

    test("is announced to screen readers", () => {
      expect(showOne("loading").getAttribute("role")).toBe("status");
    });

    // 螢幕閱讀器常常不唸剛插進頁面就有字的 live region：按鈕放進播放器時先放一個空的
    test("an empty status region is in the player before the first message", () => {
      document.body.innerHTML =
        "<div><div><video></video></div></div><div class='ytp-right-controls'></div>";
      const ui = createUi(document.querySelector("video"));

      ui.injectToggleButton(document.querySelector(".ytp-right-controls"));
      const region = document.querySelector(".kiss-notification");
      expect(region.getAttribute("role")).toBe("status");
      expect(region.textContent).toBe("");
      expect(region.style.opacity).toBe("0");

      ui.showNotification("AI 處理中");
      expect(document.querySelectorAll(".kiss-notification")).toHaveLength(1);
      expect(region.textContent).toBe("AI 處理中");
    });

    test("the text is cleared after it fades out, so a stale notice cannot be read later", () => {
      const notification = showOne("雙語字幕載入失敗！", 6000);

      jest.advanceTimersByTime(6100);
      expect(notification.style.opacity).toBe("0");
      expect(notification.textContent).toBe("雙語字幕載入失敗！");

      jest.advanceTimersByTime(300);
      expect(notification.textContent).toBe("");
    });

    test("a new message shown during the fade-out is not cleared", () => {
      document.body.innerHTML = "<div><div><video></video></div></div>";
      const ui = createUi(document.querySelector("video"));
      ui.showNotification("first", 2000);
      jest.advanceTimersByTime(2100);

      ui.showNotification("second", 2000);
      jest.advanceTimersByTime(500);

      const notification = document.querySelector(".kiss-notification");
      expect(notification.textContent).toBe("second");
      expect(notification.style.opacity).toBe("1");
    });

    // 以前是 rgba(0,0,0,0.5)：白色畫面上白字只有 3.95:1
    test("uses the caption box background, readable over a white video frame", () => {
      const notification = showOne("loading");

      expect(
        contrastOverWhite("#fff", SUBTITLE_WINDOW_BG)
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastOverWhite(
          notification.style.color,
          notification.style.background
        )
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastOverWhite("#fff", notification.style.background)
      ).toBeCloseTo(contrastOverWhite("#fff", SUBTITLE_WINDOW_BG), 5);
    });

    test("a message given a longer time is still there after the default two seconds", () => {
      const notification = showOne("雙語字幕載入失敗！", 6000);

      jest.advanceTimersByTime(5900);
      expect(notification.style.opacity).toBe("1");

      jest.advanceTimersByTime(200);
      expect(notification.style.opacity).toBe("0");
    });
  });

  describe("error notifications", () => {
    function createUiWithVideo() {
      document.body.innerHTML = "<div><div><video></video></div></div>";
      return createUi(document.querySelector("video"));
    }
    const getNotification = () => document.querySelector(".kiss-notification");

    test("keeps the line break between the headline and the hint", () => {
      const ui = createUiWithVideo();

      ui.showNotification("翻譯失敗（HTTP 401）\nAPI 金鑰不正確", 8000, {
        isError: true,
      });

      expect(getNotification().textContent).toBe(
        "翻譯失敗（HTTP 401）\nAPI 金鑰不正確"
      );
      expect(getNotification().style.whiteSpace).toBe("pre-line");
      expect(getNotification().style.opacity).toBe("1");
    });

    test("stays for the requested time instead of the default two seconds", () => {
      const ui = createUiWithVideo();

      ui.showNotification("error", 8000, { isError: true });
      jest.advanceTimersByTime(7900);
      expect(getNotification().style.opacity).toBe("1");

      jest.advanceTimersByTime(200);
      expect(getNotification().style.opacity).toBe("0");
    });

    // 關掉「字幕載入通知」的人也要知道字幕為什麼翻不出來
    test("is shown even when loading notifications are turned off", () => {
      setting.showLoadNotification = false;
      const ui = createUiWithVideo();

      ui.showNotification("loading");
      expect(getNotification()).toBeNull();

      ui.showNotification("error", 8000, { isError: true });
      expect(getNotification().textContent).toBe("error");
      expect(getNotification().style.opacity).toBe("1");

      // 這時來的一般通知不顯示，也不能把錯誤說明關掉
      ui.showNotification("loaded");
      expect(getNotification().textContent).toBe("error");
      expect(getNotification().style.opacity).toBe("1");
    });

    test("is not replaced by a routine notification while it is on screen", () => {
      const ui = createUiWithVideo();

      ui.showNotification("error", 8000, { isError: true });
      ui.showNotification("loaded");
      expect(getNotification().textContent).toBe("error");

      // 時間到了之後，一般通知照常顯示
      jest.advanceTimersByTime(8100);
      ui.showNotification("loaded");
      expect(getNotification().textContent).toBe("loaded");
      expect(getNotification().style.opacity).toBe("1");
    });

    // 字幕重新載入時會先收掉上一次的「載入失敗」，之後的進度通知要能照常顯示
    test("once taken down, routine notifications show again right away", () => {
      const ui = createUiWithVideo();

      ui.showNotification("error", 8000, { isError: true });
      ui.hideNotification();
      ui.showNotification("loaded");

      expect(getNotification().textContent).toBe("loaded");
      expect(getNotification().style.opacity).toBe("1");
    });

    test("a newer error replaces an older one", () => {
      const ui = createUiWithVideo();

      ui.showNotification("first error", 8000, { isError: true });
      ui.showNotification("second error", 8000, { isError: true });

      expect(getNotification().textContent).toBe("second error");
    });
  });
});
