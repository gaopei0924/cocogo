import { act } from "react";
import { createRoot } from "react-dom/client";
import { Menus } from "./Menus";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("../config", () => ({
  API_SPE_TYPES: { ai: new Set(["OpenAI"]) },
}));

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
 * @returns {{container: HTMLElement, root: Object}} 渲染結果。
 */
function renderMenus(formData = {}, props = {}) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);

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
    act(() => {
      trigger.click();
    });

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

      // 兩個下拉、五個開關
      expect(rows).toHaveLength(7);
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

      act(() => {
        row.click();
      });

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
        const event = new KeyboardEvent("keydown", {
          key,
          bubbles: true,
          cancelable: true,
        });
        act(() => {
          row.dispatchEvent(event);
        });
        // 空白鍵不能捲動頁面，也不能讓 YouTube 當成播放／暫停
        expect(event.defaultPrevented).toBe(true);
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

      const event = new KeyboardEvent("keydown", {
        key: "k",
        bubbles: true,
        cancelable: true,
      });
      act(() => {
        row.dispatchEvent(event);
      });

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
