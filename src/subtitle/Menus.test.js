import { act } from "react";
import { createRoot } from "react-dom/client";
import { Menus, fitMenuInPlayer } from "./Menus";
import {
  CAPTION_CC_OFF,
  CAPTION_FAILED,
  CAPTION_NONE,
  CAPTION_PROCESSING,
  CAPTION_READY,
  CAPTION_SAME_LANG,
  CAPTION_STOPPED,
  CAPTION_WAITING,
} from "./captionStatus";
import { newI18n } from "../config/i18n";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("../config", () => ({
  API_SPE_TYPES: { ai: new Set(["OpenAI"]) },
}));
// jsdom 無法把事件設成 isTrusted：帶 mockTrusted 標記的視為使用者真的按的
jest.mock("../libs/trustedEvent.js", () => {
  const actual = jest.requireActual("../libs/trustedEvent.js");
  return {
    ...actual,
    isTrustedEvent: (event) =>
      (event?.nativeEvent ?? event)?.mockTrusted === true ||
      actual.isTrustedEvent(event),
  };
});

/**
 * 在元素上按一下。
 *
 * @param {HTMLElement} element 要按的元素。
 * @param {boolean} [trusted=true] 是使用者真的按的，還是網頁自己派送的假事件。
 */
const press = (element, trusted = true) => {
  const event = new MouseEvent("click", { bubbles: true, cancelable: true });
  if (trusted) event.mockTrusted = true;
  act(() => {
    element.dispatchEvent(event);
  });
};

/** 在元素上按一下鍵盤；trusted 同上。回傳那個事件，好看它有沒有被攔下來。 */
const pressKey = (element, key, trusted = true) => {
  const event = new KeyboardEvent("keydown", {
    key,
    bubbles: true,
    cancelable: true,
  });
  if (trusted) event.mockTrusted = true;
  act(() => {
    element.dispatchEvent(event);
  });
  return event;
};

// 舊 KISS 藍 rgba(32,156,238)，jsdom 會正規化成帶空白的寫法
const OLD_BLUE = /32,\s*156,\s*238/;
// BRAND_COLOR #0891B2
const BRAND_RGB = /8,\s*145,\s*178/;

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

/**
 * 渲染字幕快捷選單。
 *
 * @param {Object} [formData] 覆寫表單值。
 * @param {Object} [props] 其他要覆寫的屬性（例如 keyNotice）。
 * @param {Object} [into] 畫在哪裡：上一次的渲染結果（換屬性重畫），或自己準備好的容器。
 * @returns {{container: HTMLElement, root: Object}} 渲染結果。
 */
function renderMenus(formData = {}, props = {}, into = {}) {
  const { container = document.createElement("div") } = into;
  if (!container.isConnected) document.body.appendChild(container);
  const { root = createRoot(container) } = into;

  act(() => {
    root.render(
      <Menus
        i18n={(key) => key}
        formData={{
          segSlug: "openai",
          isBilingual: true,
          skipAd: false,
          ...formData,
        }}
        progressed={100}
        updateSetting={jest.fn()}
        downloadSubtitle={jest.fn()}
        transApis={[
          { apiSlug: "openai", apiName: "OpenAI", apiType: "OpenAI" },
        ]}
        {...props}
      />
    );
  });

  return { container, root };
}

describe("字幕快捷選單", () => {
  let rendered;

  afterEach(() => {
    act(() => {
      rendered?.root.unmount();
    });
    rendered = null;
    document.body.innerHTML = "";
  });

  test("開啟中的開關軌道改用品牌色，不再是舊 KISS 藍", () => {
    rendered = renderMenus();
    const html = rendered.container.innerHTML;

    expect(html).not.toMatch(OLD_BLUE);
    expect(html).toMatch(BRAND_RGB);
  });

  test("下拉選單的已選項目用品牌色底，滑出後也恢復品牌色", () => {
    rendered = renderMenus();
    const { container } = rendered;

    // 第一個 Select 是 AI 斷句，點開下拉面板
    const trigger = Array.from(container.querySelectorAll("div")).find(
      (node) =>
        node.textContent === "ai_segmentationOpenAI" &&
        node.style.cursor === "pointer"
    );
    press(trigger);

    const option = Array.from(container.querySelectorAll("div")).find(
      (node) =>
        node.textContent === "OpenAI" && node.style.padding === "8px 12px"
    );
    expect(option.style.background).toMatch(BRAND_RGB);

    act(() => {
      option.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      option.dispatchEvent(new MouseEvent("mouseout", { bubbles: true }));
    });
    expect(option.style.background).toMatch(BRAND_RGB);
    expect(container.innerHTML).not.toMatch(OLD_BLUE);
  });

  // 下拉選了 AI 服務就會送出斷句、分析影片的請求（用的是使用者的金鑰），開關會改這個分頁的設定
  describe("🔒 開關與下拉只認使用者真的按的", () => {
    const rowOf = (text) =>
      Array.from(rendered.container.querySelectorAll("div")).find(
        (node) =>
          node.textContent.startsWith(text) && node.style.cursor === "pointer"
      );
    const optionOf = (text) =>
      Array.from(rendered.container.querySelectorAll("div")).find(
        (node) => node.textContent === text && node.style.padding === "8px 12px"
      );

    test("網頁偽造的點擊與按鍵不會切換開關", () => {
      const updateSetting = jest.fn();
      rendered = renderMenus({ blurTranslation: false }, { updateSetting });
      const row = rowOf("is_blur_translation");

      press(row, false);
      pressKey(row, "Enter", false);
      pressKey(row, " ", false);
      expect(updateSetting).not.toHaveBeenCalled();

      press(row);
      pressKey(row, "Enter");
      expect(updateSetting).toHaveBeenCalledTimes(2);
    });

    test.each([
      ["segSlug", "ai_segmentation"],
      ["aiContextSlug", "ai_enhanced_context"],
    ])("網頁偽造的點擊打不開下拉、也選不了服務（%s）", (name, label) => {
      const updateSetting = jest.fn();
      rendered = renderMenus({ [name]: "-" }, { updateSetting });

      press(rowOf(label), false);
      expect(optionOf("OpenAI")).toBeUndefined();

      press(rowOf(label));
      press(optionOf("OpenAI"), false);
      expect(updateSetting).not.toHaveBeenCalled();
      expect(optionOf("OpenAI")).toBeDefined(); // 使用者打開的，不能被關掉

      press(optionOf("OpenAI"));
      expect(updateSetting).toHaveBeenCalledTimes(1);
      expect(updateSetting).toHaveBeenCalledWith({ name, value: "openai" });
      expect(optionOf("OpenAI")).toBeUndefined();
    });
  });

  // 字幕翻譯的服務沒有金鑰：標出改用 Google 翻譯，或文字不會送出（文字由 YouTubeCaptionProvider 產生）
  test("shows which service really translates the subtitles", () => {
    rendered = renderMenus(
      {},
      {
        keyNotice: {
          text: "Google 翻譯（OpenAI 尚未設定金鑰）",
          isError: false,
        },
      }
    );
    const note = rendered.container.querySelector('[role="note"]');

    expect(note.textContent).toBe("Google 翻譯（OpenAI 尚未設定金鑰）");
    expect(note.style.color).toBe("");
    // 放在進度那一行的上面
    expect(note.nextElementSibling.getAttribute("role")).toBe("status");
  });

  test("highlights the notice when nothing will be sent", () => {
    rendered = renderMenus(
      {},
      {
        keyNotice: { text: "OpenAI 尚未設定金鑰，不會送出翻譯", isError: true },
      }
    );
    const note = rendered.container.querySelector('[role="note"]');

    expect(note.textContent).toBe("OpenAI 尚未設定金鑰，不會送出翻譯");
    expect(note.style.color).toMatch(/255,\s*180,\s*171/);
  });

  test("shows no notice when the service is ready", () => {
    rendered = renderMenus();

    expect(rendered.container.querySelector('[role="note"]')).toBeNull();
  });

  // 選單疊在影片上，畫面全白（簡報、白底文件）時也要讀得清楚：WCAG 的一般文字門檻是 4.5:1
  describe("在全白的影片畫面上", () => {
    const getMenuRoot = (container) =>
      Array.from(container.querySelectorAll("div")).find(
        (node) => node.style.position === "absolute" && node.style.bottom
      );
    const getRows = (container) =>
      Array.from(container.querySelectorAll("div")).filter(
        (node) => node.style.justifyContent === "space-between"
      );

    test("對比的算法本身是對的（舊的配色算出來不及格）", () => {
      // 舊選單：底 0.6、每一列 opacity 0.8；舊通知：底 0.5
      expect(contrastOverWhite("#fff", "rgba(0,0,0,.6)", 0.8)).toBeCloseTo(
        4.34,
        1
      );
      expect(contrastOverWhite("#fff", "rgba(0, 0, 0, 0.5)")).toBeCloseTo(
        3.95,
        1
      );
    });

    test("每一列的文字不再用半透明變淡，對比至少 4.5:1", () => {
      rendered = renderMenus({ listVisible: true });
      const root = getMenuRoot(rendered.container);
      const rows = getRows(rendered.container);

      // 兩個下拉、五個開關、字幕大小
      expect(rows).toHaveLength(8);
      rows.forEach((row) => {
        expect(row.style.opacity).toBe("");
      });
      // 文字顏色沿用 YouTube 控制列的白色／淺灰
      expect(
        contrastOverWhite("#fff", root.style.background)
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastOverWhite("#eee", root.style.background)
      ).toBeGreaterThanOrEqual(4.5);
    });

    test("滑鼠移到一列上只換底色，文字一樣不透明", () => {
      rendered = renderMenus();
      const [row] = getRows(rendered.container);

      act(() => {
        row.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      });

      expect(row.style.opacity).toBe("");
      expect(row.style.background).toMatch(/0\.1\)$/);
    });

    test("下拉選單目前選的值是不透明的淺灰，對比至少 4.5:1", () => {
      rendered = renderMenus();
      const root = getMenuRoot(rendered.container);
      const value = Array.from(rendered.container.querySelectorAll("div")).find(
        (node) => node.textContent === "OpenAI" && node.style.maxWidth
      );

      expect(value.style.opacity).toBe("");
      expect(value.style.color).not.toBe("");
      expect(
        contrastOverWhite(value.style.color, root.style.background)
      ).toBeGreaterThanOrEqual(4.5);
    });

    test("進度那一行（淡一點的字）也有 4.5:1", () => {
      rendered = renderMenus();
      const root = getMenuRoot(rendered.container);
      const status = rendered.container.querySelector('[role="status"]');

      expect(
        contrastOverWhite(
          "#fff",
          root.style.background,
          Number(status.style.opacity || 1)
        )
      ).toBeGreaterThanOrEqual(4.5);
    });

    test("載入失敗的字和「按這裡打開 CC」的按鈕也有 4.5:1", () => {
      rendered = renderMenus({}, { captionStatus: { kind: CAPTION_FAILED } });
      const failed = rendered.container.querySelector('[role="status"]');
      const menuBg = getMenuRoot(rendered.container).style.background;

      expect(failed.style.color).not.toBe("");
      expect(
        contrastOverWhite(
          failed.style.color,
          menuBg,
          Number(failed.style.opacity || 1)
        )
      ).toBeGreaterThanOrEqual(4.5);
      act(() => {
        rendered.root.unmount();
      });

      rendered = renderMenus({}, { captionStatus: { kind: CAPTION_CC_OFF } });
      const button = rendered.container.querySelector('[role="status"] button');
      // 按鈕的底色疊在選單的底色上，選單再疊在白色畫面上
      const buttonContrast = () => {
        const bg = over(
          parseColor(button.style.background),
          over(parseColor(menuBg), WHITE)
        );
        const fg = parseColor(button.style.color);
        return (luminance(fg) + 0.05) / (luminance(bg) + 0.05);
      };
      const resting = button.style.background;
      expect(buttonContrast()).toBeGreaterThanOrEqual(4.5);
      act(() => {
        button.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      });
      expect(button.style.background).not.toBe(resting);
      expect(buttonContrast()).toBeGreaterThanOrEqual(4.5);
      // 外層沒有再變淡
      expect(button.parentElement.style.opacity).toBe("");
    });
  });

  // 以前想放大字幕要離開影片、到設定頁找兩條滑桿，改完還要重新整理
  describe("字幕大小", () => {
    const zhTW = newI18n("zh_TW");
    const renderSize = (captionZoom) => {
      const onCaptionZoomChange = jest.fn();
      rendered = renderMenus(
        {},
        { i18n: zhTW, captionZoom, onCaptionZoomChange }
      );
      const row = Array.from(
        rendered.container.querySelectorAll('[role="group"]')
      ).find((node) => node.getAttribute("aria-label") === "字幕大小");
      const button = (name) => row.querySelector(`[aria-label="${name}"]`);
      return {
        onCaptionZoomChange,
        row,
        smaller: button("縮小字幕"),
        larger: button("放大字幕"),
        value: row.querySelector('[aria-live="polite"]'),
      };
    };
    const isOff = (button) => button.getAttribute("aria-disabled") === "true";

    test.each([
      [1, "100%"],
      [1.15, "115%"],
      [0.9, "90%"],
      [undefined, "100%"],
      ["壞掉的值", "100%"],
    ])("中間寫出現在的大小（%s → %s）", (zoom, text) => {
      const { row, value } = renderSize(zoom);

      expect(row.textContent).toBe(`字幕大小${text}`);
      expect(value.textContent).toBe(text);
    });

    test("按＋大一格、按−小一格", () => {
      const { onCaptionZoomChange, smaller, larger } = renderSize(1.15);
      expect([isOff(smaller), isOff(larger)]).toEqual([false, false]);

      press(larger);
      expect(onCaptionZoomChange).toHaveBeenLastCalledWith(1.3);
      press(smaller);
      expect(onCaptionZoomChange).toHaveBeenLastCalledWith(1);
      expect(onCaptionZoomChange).toHaveBeenCalledTimes(2);
    });

    test.each([
      ["到頂", 2, "larger", "smaller", 1.75],
      ["到底", 0.9, "smaller", "larger", 1],
    ])("%s時那一顆停用，另一顆照常", (_, zoom, end, other, next) => {
      const { onCaptionZoomChange, ...buttons } = renderSize(zoom);
      expect(isOff(buttons[end])).toBe(true);
      expect(isOff(buttons[other])).toBe(false);

      press(buttons[end]);
      expect(onCaptionZoomChange).not.toHaveBeenCalled();
      press(buttons[other]);
      expect(onCaptionZoomChange).toHaveBeenCalledWith(next);
    });

    // 大小會存起來：網頁自己派送的假點擊不能改
    test("網頁偽造的點擊沒有作用", () => {
      const { onCaptionZoomChange, larger } = renderSize(1);

      press(larger, false);

      expect(onCaptionZoomChange).not.toHaveBeenCalled();
    });

    test("鍵盤走得到、按得動，按鍵不會變成播放或暫停；停用時焦點也留得住", () => {
      const { smaller, larger } = renderSize(2);
      const youtube = jest.fn();
      document.body.addEventListener("keydown", youtube);

      [smaller, larger].forEach((button) => {
        expect(button.tagName).toBe("BUTTON");
        expect(button.type).toBe("button");
        // 按到頂的那一刻變成 disabled 的話，瀏覽器會把焦點丟掉
        expect(button.disabled).toBe(false);
        button.focus();
        expect(document.activeElement).toBe(button);
        ["Enter", " "].forEach((key) => {
          const event = new KeyboardEvent("keydown", {
            key,
            bubbles: true,
            cancelable: true,
          });
          act(() => {
            button.dispatchEvent(event);
          });
          expect(event.defaultPrevented).toBe(false);
        });
      });
      document.body.removeEventListener("keydown", youtube);

      expect(youtube).not.toHaveBeenCalled();
    });

    test("選單上的數字跟著新的大小換", () => {
      const { value } = renderSize(1);

      renderMenus({}, { i18n: zhTW, captionZoom: 1.5 }, rendered);

      expect(value.isConnected).toBe(true);
      expect(value.textContent).toBe("150%");
    });
  });

  // 視窗窄的時候播放器只有三百多高：以前選單最上面幾列被切掉，按不到也捲不到
  describe("選單放得進播放器", () => {
    // 量 1440×820 的 YouTube：播放器 996×560，Cocogo 按鈕在 (708, 580)，高 48
    const big = {
      player: { top: 68, right: 1012, height: 560 },
      anchor: { left: 708, bottom: 624 },
      footerHeight: 40,
      rowCount: 8,
    };

    test("一般大小的播放器：位置、列高和以前一樣", () => {
      expect(fitMenuInPlayer(big)).toEqual({
        left: 0,
        bottom: 100,
        rowHeight: 40,
        rowsMaxHeight: null,
      });
    });

    test("矮的播放器：往下靠、每一列矮一點，全部看得到", () => {
      const player = { top: 60, right: 640, height: 360 };
      const anchor = { left: 340, bottom: 416 };

      const fit = fitMenuInPlayer({ ...big, player, anchor });

      expect(fit.bottom).toBe(60);
      expect(fit.rowHeight).toBeLessThan(40);
      expect(fit.rowHeight).toBeGreaterThanOrEqual(26);
      expect(fit.rowsMaxHeight).toBeNull();
      // 選單的上緣：下緣往上數八列、最下面一行與上下留白，要在播放器裡面
      const top = anchor.bottom - fit.bottom - 8 * fit.rowHeight - 40 - 16;
      expect(top).toBeGreaterThanOrEqual(player.top);
    });

    test("再矮就讓上面幾列用捲的，最下面那一行一直看得到", () => {
      const player = { top: 60, right: 426, height: 240 };
      const anchor = { left: 100, bottom: 296 };

      const fit = fitMenuInPlayer({ ...big, player, anchor });

      expect(fit.rowHeight).toBe(26);
      expect(fit.rowsMaxHeight).toBeGreaterThan(26);
      const top = anchor.bottom - fit.bottom - fit.rowsMaxHeight - 40 - 16;
      expect(top).toBeGreaterThanOrEqual(player.top);
    });

    test("按鈕太靠右時選單往左移，不會被播放器的右邊切掉", () => {
      const fit = fitMenuInPlayer({
        ...big,
        anchor: { left: 900, bottom: 624 },
      });

      // 選單寬 266（內容 250 加上左右留白），離播放器右緣至少 8
      expect(900 + fit.left + 266).toBe(1012 - 8);
    });

    test("量不到播放器時照原本的樣子", () => {
      expect(
        fitMenuInPlayer({ ...big, player: { top: 0, right: 0, height: 0 } })
      ).toEqual({ left: 0, bottom: 100, rowHeight: 40, rowsMaxHeight: null });
    });

    test("畫在播放器裡時真的照量到的大小排，播放器變大又恢復原樣", () => {
      let playerHeight = 360;
      let resize;
      global.ResizeObserver = class {
        constructor(callback) {
          resize = callback;
        }
        observe() {}
        disconnect() {}
      };
      const rects = {
        "html5-video-player": () => ({
          top: 0,
          right: 640,
          height: playerHeight,
        }),
        "kiss-subtitle-controls": () => ({
          left: 340,
          bottom: playerHeight - 4,
        }),
      };
      const getRect = jest
        .spyOn(HTMLElement.prototype, "getBoundingClientRect")
        .mockImplementation(function rect() {
          return rects[this.className]?.() ?? { height: 40 };
        });
      const player = document.createElement("div");
      player.className = "html5-video-player";
      const controls = document.createElement("div");
      controls.className = "kiss-subtitle-controls";
      player.appendChild(controls);
      document.body.appendChild(player);
      rendered = renderMenus({}, {}, { container: controls });
      const menu = controls.firstElementChild;

      expect(menu.style.bottom).toBe("60px");
      expect(parseFloat(menu.style.lineHeight)).toBeLessThan(40);

      playerHeight = 720;
      act(() => {
        resize([]);
      });
      expect(menu.style.bottom).toBe("100px");
      expect(menu.style.lineHeight).toBe("40px");

      getRect.mockRestore();
      delete global.ResizeObserver;
    });
  });

  // 以前沒有字幕時一律寫「等待字幕中 [0%]」，CC 沒開、不用翻譯、載入失敗都分不出來
  describe("最下面那一行：現在有沒有字幕、為什麼沒有", () => {
    const zhTW = newI18n("zh_TW");
    const showStatus = (captionStatus, props = {}) => {
      rendered = renderMenus({}, { i18n: zhTW, captionStatus, ...props });
      return rendered.container.querySelector('[role="status"]');
    };

    test.each([
      ["還沒收到字幕", { kind: CAPTION_WAITING }, "等待字幕中"],
      ["準備好了", { kind: CAPTION_READY }, "字幕已就緒"],
      ["影片沒有字幕", { kind: CAPTION_NONE }, "這部影片沒有字幕"],
      [
        "字幕已經是目標語言，影片沒有別的字幕",
        { kind: CAPTION_SAME_LANG, lang: "中文", hasOtherLang: false },
        "現在選的就是中文字幕，不用翻譯。",
      ],
      [
        "字幕已經是目標語言，影片還有別的字幕",
        { kind: CAPTION_SAME_LANG, lang: "中文", hasOtherLang: true },
        "現在選的就是中文字幕，不用翻譯。想看雙語的話，在 YouTube 的字幕設定改選其他語言的字幕。",
      ],
      // 瀏覽器給不出語言名稱時改用通知裡的那一句，不留空格
      [
        "字幕已經是目標語言，但說不出是哪一種",
        { kind: CAPTION_SAME_LANG, lang: "" },
        "原文語言與目標語言相同，不處理字幕",
      ],
      [
        "載入失敗，知道原因",
        { kind: CAPTION_FAILED, reasonKey: "subtitle_load_failed_no_data" },
        "雙語字幕載入失敗！無法取得這條字幕的內容。",
      ],
      ["載入失敗，不知道原因", { kind: CAPTION_FAILED }, "雙語字幕載入失敗！"],
      [
        "金鑰、額度有問題，翻譯停了",
        { kind: CAPTION_STOPPED, lines: ["額度用完了。", "已停止翻譯。"] },
        "額度用完了。已停止翻譯。",
      ],
    ])("%s：只說狀況，不帶百分比", (_, captionStatus, text) => {
      const status = showStatus(captionStatus, { progressed: 0 });

      expect(status.textContent).toBe(text);
      expect(status.querySelector("button")).toBeNull();
    });

    test.each([
      [{ kind: CAPTION_FAILED }, true],
      [{ kind: CAPTION_STOPPED, lines: ["額度用完了。"] }, true],
      [{ kind: CAPTION_READY }, false],
      [{ kind: CAPTION_CC_OFF }, false],
    ])("出了問題的才用錯誤的顏色：%j", (captionStatus, isError) => {
      expect(showStatus(captionStatus).style.color !== "").toBe(isError);
    });

    test("處理中才帶百分比", () => {
      const status = showStatus(
        { kind: CAPTION_PROCESSING },
        { progressed: 35 }
      );

      expect(status.textContent).toBe("字幕處理中…… [35%]");
    });

    test.each([
      [0, "等待字幕中"],
      [40, "字幕處理中…… [40%]"],
      [100, "字幕已就緒"],
    ])("沒有給狀況時照進度（%s%%）判斷", (progressed, text) => {
      expect(showStatus(undefined, { progressed }).textContent).toBe(text);
    });

    // 日文照詞換行要瀏覽器知道這裡是日文；YouTube 網頁自己標的語言常常和 Cocogo 的介面語言不同
    test.each([
      ["zh_TW", "zh-Hant-TW", "keep-all"],
      ["ko", "ko", "keep-all"],
      ["ja", "ja", "auto-phrase"],
    ])(
      "%s：選單標上介面語言，太長時不從詞的中間換行",
      (uiLang, lang, wordBreak) => {
        const status = showStatus({ kind: CAPTION_CC_OFF }, { uiLang });

        expect(status.closest("[lang]").lang).toBe(lang);
        expect(status.style.wordBreak).toBe(wordBreak);
      }
    );

    describe("CC 沒開", () => {
      const showCcOff = () => {
        const onTurnOnCc = jest.fn();
        const status = showStatus({ kind: CAPTION_CC_OFF }, { onTurnOnCc });
        return { onTurnOnCc, button: status.querySelector("button"), status };
      };

      test("說清楚要打開 CC，按這一行就打開", () => {
        const { onTurnOnCc, button, status } = showCcOff();

        expect(status.textContent).toBe("CC 字幕沒開，按這裡打開");
        expect(onTurnOnCc).not.toHaveBeenCalled();

        press(button);

        expect(onTurnOnCc).toHaveBeenCalledTimes(1);
      });

      // 打開 CC 之後會開始翻譯（花使用者的額度），網頁自己派送的假點擊不算
      test("網頁偽造的點擊沒有作用", () => {
        const { onTurnOnCc, button } = showCcOff();

        press(button, false);

        expect(onTurnOnCc).not.toHaveBeenCalled();
      });

      // Enter、空白鍵按在真的 <button> 上，瀏覽器會自己送出 click；這裡確認沒有把它擋掉，
      // 也沒有讓 YouTube 一起收到（空白鍵是播放／暫停）
      test("鍵盤走得到、按得動，按鍵不會變成播放或暫停", () => {
        const { button } = showCcOff();
        const youtube = jest.fn();
        document.body.addEventListener("keydown", youtube);
        document.body.addEventListener("keyup", youtube);

        expect(button.type).toBe("button");
        expect(button.disabled).toBe(false);
        expect(button.tabIndex).toBe(0);
        ["Enter", " "].forEach((key) => {
          ["keydown", "keyup"].forEach((type) => {
            const event = new KeyboardEvent(type, {
              key,
              bubbles: true,
              cancelable: true,
            });
            act(() => {
              button.dispatchEvent(event);
            });
            expect(event.defaultPrevented).toBe(false);
          });
        });
        document.body.removeEventListener("keydown", youtube);
        document.body.removeEventListener("keyup", youtube);

        expect(youtube).not.toHaveBeenCalled();
      });

      test("其他按鍵照常給 YouTube（例如 F 全螢幕）", () => {
        const { button } = showCcOff();
        const youtube = jest.fn();
        document.body.addEventListener("keydown", youtube);

        act(() => {
          button.dispatchEvent(
            new KeyboardEvent("keydown", { key: "f", bubbles: true })
          );
        });
        document.body.removeEventListener("keydown", youtube);

        expect(youtube).toHaveBeenCalledTimes(1);
      });
    });
  });

  // 字幕清單按了「×」之後，要能從這裡再打開（開關只記在這個分頁，由 YouTubeCaptionProvider 處理）
  describe("字幕清單開關", () => {
    const findListSwitch = (container) =>
      Array.from(container.querySelectorAll("div")).find(
        (node) =>
          node.textContent === "show_subtitle_list" &&
          node.style.cursor === "pointer"
      );

    test.each([
      ["清單顯示中", true, false],
      ["清單已收起", false, true],
    ])("%s時按一下會送出相反的狀態", (_, listVisible, expected) => {
      const updateSetting = jest.fn();
      rendered = renderMenus({ listVisible }, { updateSetting });
      const row = findListSwitch(rendered.container);

      // 開著的時候軌道是品牌色
      expect(BRAND_RGB.test(row.lastElementChild.style.background)).toBe(
        listVisible
      );

      press(row);

      expect(updateSetting).toHaveBeenCalledTimes(1);
      expect(updateSetting).toHaveBeenCalledWith({
        name: "listVisible",
        value: expected,
      });
    });

    // 按了清單的「×」之後只能從這裡再打開：鍵盤使用者也要走得到、按得動
    test("鍵盤走得到這一列，Enter 和空白鍵都能切換，按鍵不再往外傳", () => {
      const updateSetting = jest.fn();
      rendered = renderMenus({ listVisible: false }, { updateSetting });
      const row = findListSwitch(rendered.container);

      expect(row.getAttribute("role")).toBe("switch");
      expect(row.getAttribute("aria-checked")).toBe("false");
      expect(row.tabIndex).toBe(0);

      const outside = jest.fn();
      document.body.addEventListener("keydown", outside);
      ["Enter", " "].forEach((key) => {
        // 空白鍵不能捲動頁面，也不能讓 YouTube 當成播放／暫停
        expect(pressKey(row, key).defaultPrevented).toBe(true);
      });
      document.body.removeEventListener("keydown", outside);

      expect(updateSetting).toHaveBeenCalledTimes(2);
      expect(updateSetting).toHaveBeenNthCalledWith(1, {
        name: "listVisible",
        value: true,
      });
      expect(outside).not.toHaveBeenCalled();
    });

    test("其他按鍵不切換，照常往外傳", () => {
      const updateSetting = jest.fn();
      rendered = renderMenus({ listVisible: true }, { updateSetting });
      const row = findListSwitch(rendered.container);
      expect(row.getAttribute("aria-checked")).toBe("true");

      const event = pressKey(row, "k");

      expect(updateSetting).not.toHaveBeenCalled();
      expect(event.defaultPrevented).toBe(false);
    });

    test("放在「顯示原字幕」開關的下面", () => {
      rendered = renderMenus({ listVisible: true });
      const row = findListSwitch(rendered.container);

      expect(row.previousElementSibling.textContent).toBe(
        "show_origin_subtitle"
      );
    });
  });
});
