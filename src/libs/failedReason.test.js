/**
 * 寫在重試圖示旁邊的一句原因：放不放得下、放在哪裡、連結只認真的點擊。
 * jsdom 不排版，位置、寬度、字級由測試給；真的排版（不撐寬、不多一頁、看得清楚）
 * 在 e2e/run.py 第 25 組用瀏覽器看。
 */
import {
  FAILED_REASON_CLASS,
  MIN_REASON_ROOM,
  getReasonRoom,
  insertFailedReason,
  isSpotCovered,
} from "./failedReason";
import { formatPageErrorReason } from "./pageErrorText";
import { createMissingApiKeyError } from "../apis/keyFallback";
import { I18N, UI_LANGS } from "../config";

// jsdom 無法把事件設成 isTrusted，帶 mockTrusted 標記的事件視為真實事件
jest.mock("./trustedEvent", () => {
  const actual = jest.requireActual("./trustedEvent");
  return {
    ...actual,
    isTrustedEvent: (event) =>
      event?.mockTrusted === true || actual.isTrustedEvent(event),
  };
});

const rect = (left, top, width, height) => ({
  left,
  top,
  width,
  height,
  right: left + width,
  bottom: top + height,
});
const NO_RECT = rect(0, 0, 0, 0);
// jsdom 算出來的 display 不分行內與區塊，照瀏覽器的預設樣式給
const BLOCK_TAGS = ["p", "h2", "div", "main", "body"];

let rects; // 元素 → 它的方塊（跨頁的段落每一頁一塊）
let fontSizes; // 元素 → 算出來的字級，沒給的是 16px

const place = (element, ...boxes) => rects.set(element, boxes);

// 段落：原文、換行、譯文元素裡的重試圖示。圖示寬 16px、在段落的最左邊
const buildParagraph = ({
  tag = "p",
  before = "The harbor was silent before dawn",
  wrapper = '<br><font class="cocogo-inner"><span id="marker"><svg></svg></span></font>',
  after = "",
  style = "",
} = {}) => {
  document.body.innerHTML = `<${tag} id="block" style="${style}">${before}<cocogo-t class="cocogo-wrapper notranslate">${wrapper}</cocogo-t>${after}</${tag}>`;
  const block = document.getElementById("block");
  const marker = document.getElementById("marker");
  place(block, rect(100, 50, 600, 60));
  place(marker, rect(100, 90, 16, 16));
  return { block, marker };
};

beforeEach(() => {
  rects = new Map();
  fontSizes = new Map();
  jest
    .spyOn(Element.prototype, "getClientRects")
    .mockImplementation(function () {
      return rects.get(this) || [];
    });
  jest
    .spyOn(Element.prototype, "getBoundingClientRect")
    .mockImplementation(function () {
      return rects.get(this)?.[0] || NO_RECT;
    });
  const realStyle = window.getComputedStyle.bind(window);
  jest.spyOn(window, "getComputedStyle").mockImplementation((element) => {
    const style = realStyle(element);
    return {
      display:
        element.style.display ||
        (BLOCK_TAGS.includes(element.localName) ? "block" : "inline"),
      textAlign: style.textAlign,
      direction: element.closest("[style*='rtl']") ? "rtl" : "ltr",
      writingMode: element.style.getPropertyValue("--test-writing-mode"),
      paddingLeft: style.paddingLeft,
      paddingRight: style.paddingRight,
      borderLeftWidth: style.borderLeftWidth,
      borderRightWidth: style.borderRightWidth,
      fontSize: `${fontSizes.get(element) || 16}px`,
    };
  });
});

afterEach(() => {
  jest.restoreAllMocks();
  delete document.elementsFromPoint;
  document.body.innerHTML = "";
});

describe("getReasonRoom", () => {
  test("is the free width to the right of the icon, minus a gap", () => {
    const { marker } = buildParagraph();
    expect(getReasonRoom(marker)).toBe(700 - 116 - 8);
  });

  test("does not count the padding and border of the paragraph", () => {
    const { marker } = buildParagraph({
      style: "padding: 0 20px 0 0; border-right: 2px solid red",
    });
    expect(getReasonRoom(marker)).toBe(700 - 22 - 116 - 8);
  });

  test("a short sentence has the icon right after the text: only the rest of that line", () => {
    const { marker } = buildParagraph({
      wrapper:
        '<span class="cocogo-space"> </span><font class="cocogo-inner"><span id="marker"><svg></svg></span></font>',
    });
    place(marker, rect(400, 90, 16, 16));
    expect(getReasonRoom(marker)).toBe(700 - 416 - 8);
  });

  test("a translation shown above the original has its own line too", () => {
    const { marker } = buildParagraph({
      before: "",
      wrapper:
        '<font class="cocogo-inner"><span id="marker"><svg></svg></span></font><br>',
      after: "The harbor was silent before dawn",
    });
    expect(getReasonRoom(marker)).toBe(700 - 116 - 8);
  });

  test("is 0 when it cannot be measured or a sentence would not fit", () => {
    const { block, marker } = buildParagraph();
    place(block, rect(100, 50, 16 + 8 + MIN_REASON_ROOM, 60));
    expect(getReasonRoom(marker)).toBe(MIN_REASON_ROOM);
    place(block, rect(100, 50, 16 + 8 + MIN_REASON_ROOM - 1, 60));
    expect(getReasonRoom(marker)).toBe(0);
    rects.clear();
    expect(getReasonRoom(marker)).toBe(0);
  });

  // 放了會把後面的字推走
  test("is 0 when something else follows on the same line", () => {
    const icon =
      '<font class="cocogo-inner"><span id="marker"><svg></svg></span></font>';
    [
      { after: " and the boats rocked" },
      { after: ' <a href="#">and more</a>' },
      { after: '<img alt="">' },
      {
        before: '<a href="#">The harbor</a>',
        wrapper: `<span> </span>${icon}`,
        after: " was silent",
      },
    ].forEach((options) => {
      const { marker } = buildParagraph(options);
      expect([options, getReasonRoom(marker)]).toEqual([options, 0]);
    });
  });

  test("a line break, a block or something hidden after the icon does not count", () => {
    [
      "<br>and the boats rocked",
      "<div>and the boats rocked</div>",
      '<span style="display: none">and the boats rocked</span>',
      "\n  <!-- end -->\n",
    ].forEach((after) => {
      const { marker } = buildParagraph({ after });
      expect([after, getReasonRoom(marker)]).toEqual([after, 576]);
    });
  });

  describe("centred and right-aligned text", () => {
    test.each(["center", "right", "end"])(
      "%s: the whole line when the icon has a line of its own",
      (align) => {
        const { marker } = buildParagraph({ style: `text-align: ${align}` });
        place(marker, rect(392, 90, 16, 16));
        expect(getReasonRoom(marker)).toBe(600 - 16 - 8);
      }
    );

    // 章名這種置中的短標題：加長那一行，標題會往左移
    test("nothing when the icon follows the text", () => {
      const { marker } = buildParagraph({
        tag: "h2",
        style: "text-align: center",
        wrapper:
          '<span> </span><font class="cocogo-inner"><span id="marker"><svg></svg></span></font>',
      });
      place(marker, rect(480, 90, 16, 16));
      expect(getReasonRoom(marker)).toBe(0);
    });

    test("a right-to-left page counts as right-aligned", () => {
      const { marker } = buildParagraph({ style: "direction: rtl" });
      place(marker, rect(684, 90, 16, 16));
      expect(getReasonRoom(marker)).toBe(600 - 16 - 8);
    });
  });

  test("a paragraph that continues on the next page is measured on the page with the icon", () => {
    const { block, marker } = buildParagraph();
    place(block, rect(0, 300, 560, 90), rect(660, 0, 560, 60));
    place(marker, rect(660, 38, 20, 20));
    expect(getReasonRoom(marker)).toBe(1220 - 680 - 8);
  });

  test("a translation style that is a box of its own is measured inside the box", () => {
    const { marker } = buildParagraph({
      wrapper:
        '<br hidden><font class="cocogo-inner" style="display: block; padding: 0 10px"><span id="marker"><svg></svg></span></font>',
    });
    place(marker.parentElement, rect(100, 80, 300, 40));
    place(marker, rect(110, 90, 16, 16));
    expect(getReasonRoom(marker)).toBe(390 - 126 - 8);
  });

  test("vertical text has no room for a horizontal sentence", () => {
    const { marker } = buildParagraph({
      style: "--test-writing-mode: vertical-rl",
    });
    expect(getReasonRoom(marker)).toBe(0);
  });
});

describe("isSpotCovered", () => {
  // 這個高度以上被固定在畫面上方的選單蓋住。圖示自己畫在選單上面
  const coverAbove = (bottom, { block, marker, node }) => {
    const header = document.createElement("header");
    document.body.append(header);
    const wrapper = marker.closest(".cocogo-wrapper");
    document.elementsFromPoint = (x, y) => [
      marker.firstChild,
      marker,
      ...(node ? [node] : []),
      ...(y < bottom ? [header] : []),
      wrapper,
      block,
      document.body,
    ];
  };

  test("is false when the browser cannot tell", () => {
    const { marker } = buildParagraph();
    expect(isSpotCovered(marker)).toBe(false);
  });

  test("looks at what is under the icon, not at the icon itself", () => {
    const page = buildParagraph();
    coverAbove(90, page);
    expect(isSpotCovered(page.marker)).toBe(false);
    coverAbove(100, page);
    expect(isSpotCovered(page.marker)).toBe(true);
  });

  // 這時寫上去，字的上半截會看不到；換到下一段才看得完整
  test("圖示只露出下半截時，還沒寫上去的當成被蓋住", () => {
    const page = buildParagraph();
    // 圖示從 90 到 106：選單蓋到 96 時，它的中間還看得到
    coverAbove(96, page);
    expect(isSpotCovered(page.marker)).toBe(true);
    // 已經寫在旁邊的不急著換，等整句都看不到
    const node = insertFailedReason(page.marker, {
      full: "說明",
      brief: "說明",
      lang: "zh-TW",
      room: 300,
    });
    place(node.firstChild, rect(124, 90, 300, 16 * 1.4));
    coverAbove(96, { ...page, node });
    expect(isSpotCovered(page.marker, node)).toBe(false);
  });

  test("a point outside the window counts as covered", () => {
    const { marker } = buildParagraph();
    document.elementsFromPoint = () => [];
    expect(isSpotCovered(marker)).toBe(true);
  });

  // 折成兩行時頁面會跟著捲，圖示往上移一行：第一行被蓋住、第二行還看得到就留著，
  // 否則放上去之後變成「被蓋住」，拿掉之後又變成「沒被蓋住」，會一直來回換
  test("a reason on two lines is covered only when both lines are", () => {
    const page = buildParagraph();
    const node = insertFailedReason(page.marker, {
      full: "說明",
      brief: "說明",
      lang: "zh-TW",
      room: 300,
    });
    place(node.firstChild, rect(124, 90, 300, 2 * 16 * 1.4));
    coverAbove(100, { ...page, node });
    expect(isSpotCovered(page.marker)).toBe(true);
    expect(isSpotCovered(page.marker, node)).toBe(false);
    coverAbove(125, { ...page, node });
    expect(isSpotCovered(page.marker, node)).toBe(true);
  });
});

describe("insertFailedReason", () => {
  const AUTH = I18N.page_error_hint_auth.zh_TW;
  const insert = (marker, options) =>
    insertFailedReason(marker, {
      full: AUTH,
      brief: "API 金鑰不正確或已失效",
      lang: "zh-TW",
      room: 400,
      openText: I18N.open_api_setting.zh_TW,
      onOpenSettings: jest.fn(),
      ...options,
    });

  test("goes next to the translation element, out of reach of its style", () => {
    const { block, marker } = buildParagraph();
    const node = insert(marker);
    // 模糊、底線、反白這些樣式只套在譯文元素裡面
    expect(node.previousSibling).toBe(marker.parentElement);
    expect(node.textContent).toBe(AUTH);
    expect(block.querySelectorAll(`.${FAILED_REASON_CLASS}`)).toHaveLength(1);
  });

  test("a translation element that is a box of its own keeps it inside", () => {
    const { marker } = buildParagraph({
      wrapper:
        '<font class="cocogo-inner" style="display: block"><span id="marker"><svg></svg></span></font>',
    });
    expect(insert(marker).previousSibling).toBe(marker);
  });

  test("is marked as text that must not be translated, in the UI language", () => {
    const { marker } = buildParagraph();
    const node = insert(marker);
    expect(node.classList.contains("notranslate")).toBe(true);
    expect(node.getAttribute("translate")).toBe("no");
    expect(node.lang).toBe("zh-TW");
    expect(node.dir).toBe("ltr");
  });

  // 閱讀器有 html * { max-width: 欄寬 !important }
  test("its width limit cannot be overridden by the page", () => {
    const { marker } = buildParagraph();
    const { style } = insert(marker, { room: 321 });
    expect(style.getPropertyValue("max-width")).toBe("321px");
    expect(style.getPropertyPriority("max-width")).toBe("important");
  });

  test("the gap is on the side of the icon, also on right-to-left pages", () => {
    const ltr = insert(buildParagraph().marker);
    expect([ltr.style.marginLeft, ltr.style.marginRight]).toEqual(["8px", ""]);
    const rtl = insert(buildParagraph({ style: "direction: rtl" }).marker);
    expect([rtl.style.marginLeft, rtl.style.marginRight]).toEqual(["", "8px"]);
  });

  test("the text is never parsed as HTML", () => {
    const { marker } = buildParagraph();
    const full = '「<img src=x onerror="alert(1)">」還沒設定 API 金鑰。';
    const node = insert(marker, { full, brief: full });
    expect(node.querySelector("img")).toBeNull();
    expect(node.textContent).toContain(full);
  });

  describe("the link to API Settings", () => {
    const uiLangs = UI_LANGS.map(([lang]) => lang);
    const httpError = (status) =>
      new Error(JSON.stringify({ status, response: { error: {} } }));

    test("is the tab name already in the sentence, in every language", () => {
      uiLangs.forEach((uiLang) =>
        [401, 403, 404].forEach((status) => {
          const { marker } = buildParagraph();
          const full = formatPageErrorReason(httpError(status), { uiLang });
          const node = insert(marker, {
            full,
            openText: I18N.open_api_setting[uiLang],
          });
          const links = node.querySelectorAll("button");
          expect([uiLang, status, links.length]).toEqual([uiLang, status, 1]);
          // 和設定頁左邊選單上的分頁名稱一個字都不差，讀者才找得到
          expect(links[0].textContent).toBe(I18N.apis_setting[uiLang]);
          expect(links[0].title).toBe(I18N.open_api_setting[uiLang]);
          // 句子一個字都沒有變
          expect(node.textContent).toBe(full);
        })
      );
    });

    test("is added after the sentence when the sentence does not name the tab", () => {
      uiLangs.forEach((uiLang) => {
        const { marker } = buildParagraph();
        const openText = I18N.open_api_setting[uiLang];
        const full = formatPageErrorReason(
          createMissingApiKeyError({ apiName: "OpenAI" }),
          { uiLang }
        );
        const node = insert(marker, { full, openText });
        const links = node.querySelectorAll("button");
        expect([uiLang, links.length]).toEqual([uiLang, 1]);
        expect(links[0].textContent).toBe(openText);
        expect(node.textContent).toBe(`${full}${openText}`);
      });
    });

    test("is not there when settings would not help", () => {
      const { marker } = buildParagraph();
      const node = insert(marker, { onOpenSettings: undefined });
      expect(node.querySelector("button")).toBeNull();
      expect(node.textContent).toBe(AUTH);
    });

    // 🔒 網頁找得到這個連結：反覆 click() 不能一直打開設定頁
    test("only a real click opens settings", () => {
      const { marker } = buildParagraph();
      const onOpenSettings = jest.fn();
      const link = insert(marker, { onOpenSettings }).querySelector("button");
      link.click();
      link.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      expect(onOpenSettings).not.toHaveBeenCalled();

      const click = new MouseEvent("click", {
        bubbles: true,
        cancelable: true,
      });
      click.mockTrusted = true;
      link.dispatchEvent(click);
      expect(onOpenSettings).toHaveBeenCalledTimes(1);
      expect(click.defaultPrevented).toBe(true);
    });

    // 段落可能整個包在連結裡；閱讀器把章節裡的點擊、空白鍵拿去翻頁
    test("clicks, touches, Enter and Space stay inside; other keys go through", () => {
      const { block, marker } = buildParagraph();
      const link = insert(marker).querySelector("button");
      const seen = [];
      ["pointerdown", "mousedown", "click", "touchend", "keydown"].forEach(
        (type) =>
          block.addEventListener(type, (e) => seen.push(e.key || e.type))
      );
      ["pointerdown", "mousedown", "click", "touchend"].forEach((type) =>
        link.dispatchEvent(new Event(type, { bubbles: true }))
      );
      ["Enter", " ", "ArrowRight", "Escape"].forEach((key) =>
        link.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }))
      );
      expect(seen).toEqual(["ArrowRight", "Escape"]);
    });
  });

  // 一個字 16px 寬、一行 22.4px 高
  describe("when the sentence is too long", () => {
    const FULL = "金".repeat(60);
    const BRIEF = "鑰".repeat(20);
    const LINK = "打開";

    // 內容改了就重算：網頁折行，閱讀器的章節只有一行、量的是需要的寬度
    const layOut = ({ room, iconTop = 90, spotTop = iconTop }) => {
      const textWidth = (line) => {
        const size = parseFloat(line.parentNode.style.fontSize) || 1;
        return line.textContent.length * 16 * size;
      };
      jest
        .spyOn(Element.prototype, "getBoundingClientRect")
        .mockImplementation(function () {
          if (this.parentNode?.classList?.contains(FAILED_REASON_CLASS)) {
            const lines = Math.ceil(textWidth(this) / room);
            return rect(124, spotTop, room, lines * 16 * 1.4);
          }
          if (this.classList.contains(FAILED_REASON_CLASS)) {
            return rect(124, spotTop, room, 22.4);
          }
          return rects.get(this)?.[0] || NO_RECT;
        });
      Object.defineProperty(Element.prototype, "scrollWidth", {
        configurable: true,
        get() {
          return textWidth(this);
        },
      });
    };
    const realScrollWidth = Object.getOwnPropertyDescriptor(
      Element.prototype,
      "scrollWidth"
    );
    afterEach(() => {
      Object.defineProperty(Element.prototype, "scrollWidth", realScrollWidth);
    });

    const insertLong = (room, options) => {
      const { marker } = buildParagraph();
      layOut({ room, ...options });
      return insert(marker, {
        full: FULL,
        brief: BRIEF,
        room,
        openText: LINK,
        ...options,
      });
    };

    test("a web page wraps it, up to three lines", () => {
      expect(insertLong(340).textContent).toBe(FULL + LINK);
      expect(insertLong(300).textContent).toBe(BRIEF + LINK);
    });

    test("a reader page never gets a second line: smaller text first", () => {
      const node = insertLong(62 * 16 * 0.9, { oneLine: true });
      expect(node.textContent).toBe(FULL + LINK);
      // jsdom 不認得 calc 與 clamp，看不到縮小後的字級；瀏覽器裡的樣子由 E2E 確認
    });

    test("then only what happened, then without the link", () => {
      expect(insertLong(500, { oneLine: true }).textContent).toBe(BRIEF + LINK);
      expect(insertLong(200, { oneLine: true }).textContent).toBe(BRIEF);
    });

    // 旁邊有圖片繞著：量的時候夠寬，放了還是折到下一行，這一章可能因此多一頁
    test("nothing is left behind when it still lands on another line", () => {
      expect(
        insertLong(2000, { oneLine: true, iconTop: 90, spotTop: 130 })
      ).toBeNull();
      expect(document.querySelector(`.${FAILED_REASON_CLASS}`)).toBeNull();
    });
  });
});
