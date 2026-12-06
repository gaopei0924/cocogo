/**
 * 劃詞時只讀使用者選到的原文：雙語對照時 Cocogo 插在段落裡的譯文不算。
 *
 * jsdom 的 selection.toString() 和瀏覽器一樣會把範圍裡的文字全部帶出來（包含插入的譯文），
 * 所以這裡用真的 Selection 與 Range 測；XHTML 章節用 DOMParser 解析出來的 XML 文件測。
 */
import {
  INJECTED_BUBBLE_CLASS,
  INJECTED_WRAPPER_CLASS,
  findContextContainer,
  readContextText,
  readSelectionText,
} from "./selectionText";

jest.mock("../apis", () => ({ apiTranslate: jest.fn() }));
jest.mock("./msg", () => ({ sendBgMsg: jest.fn() }));

const TRANSLATION = "譯：The library is open.";

/**
 * 照 libs/translator.js 的樣子，在段落最後插入譯文容器。
 * @param {Element} paragraph
 * @param {string} translation 譯文
 * @param {Object} [options]
 * @param {boolean} [options.transOnly] 「僅顯示譯文」：分隔用的 <br> 是藏起來的
 * @returns {Element} 譯文容器
 */
function appendTranslation(paragraph, translation, { transOnly = false } = {}) {
  const doc = paragraph.ownerDocument;
  const wrapper = doc.createElement("cocogo-t");
  wrapper.setAttribute("class", `${INJECTED_WRAPPER_CLASS} notranslate`);
  const br = doc.createElement("br");
  if (transOnly) br.setAttribute("hidden", "");
  const inner = doc.createElement("font");
  inner.textContent = translation;
  wrapper.appendChild(br);
  wrapper.appendChild(inner);
  paragraph.appendChild(wrapper);
  return wrapper;
}

function createParagraph(text, translation, options) {
  const paragraph = document.createElement("p");
  paragraph.textContent = text;
  document.body.appendChild(paragraph);
  if (translation) appendTranslation(paragraph, translation, options);
  return paragraph;
}

// 連按三下選整段：範圍是整個段落的內容
function selectContents(node) {
  const selection = window.getSelection();
  selection.removeAllRanges();
  const range = document.createRange();
  range.selectNodeContents(node);
  selection.addRange(range);
  return selection;
}

// 拖曳選取：從 startNode 的 startOffset 到 endNode 的 endOffset
function selectBetween(startNode, startOffset, endNode, endOffset) {
  const selection = window.getSelection();
  selection.removeAllRanges();
  const range = document.createRange();
  range.setStart(startNode, startOffset);
  range.setEnd(endNode, endOffset);
  selection.addRange(range);
  return selection;
}

beforeEach(() => {
  document.body.innerHTML = "";
  window.getSelection().removeAllRanges();
});

describe("readSelectionText", () => {
  test("連按三下選整段：只留原文，不帶 Cocogo 插入的譯文", () => {
    const paragraph = createParagraph("The library is open.", TRANSLATION);
    const selection = selectContents(paragraph);

    // 瀏覽器給的選取文字夾著譯文
    expect(selection.toString()).toContain("譯：");
    expect(readSelectionText(selection)).toBe("The library is open.");
  });

  test("拖曳跨到下一段：兩段原文各自一行，中間的譯文不算", () => {
    const first = createParagraph("The library is open.", TRANSLATION);
    const second = createParagraph(
      "Come in and read.",
      "譯：Come in and read."
    );

    // 從第一段的 library 選到第二段的 in
    const selection = selectBetween(first.firstChild, 4, second.firstChild, 7);

    expect(selection.toString()).toContain("譯：");
    expect(readSelectionText(selection)).toBe("library is open.\nCome in");
  });

  test("只選到原文、沒碰到譯文：和原本的選取文字完全一樣", () => {
    const paragraph = createParagraph("The  library\n is open.", TRANSLATION);
    const selection = selectBetween(
      paragraph.firstChild,
      0,
      paragraph.firstChild,
      13
    );

    expect(readSelectionText(selection)).toBe(selection.toString().trim());
    expect(readSelectionText(selection)).toBe("The  library");
  });

  test("網頁上沒有 Cocogo 的譯文：和原本的選取文字完全一樣", () => {
    const first = createParagraph("First  line.");
    const second = createParagraph("Second line.");
    const selection = selectBetween(first.firstChild, 0, second.firstChild, 6);

    expect(readSelectionText(selection)).toBe(selection.toString().trim());
  });

  test("在譯文裡選字（想查譯文裡的詞）：照樣讀得到", () => {
    const paragraph = createParagraph("The library is open.", TRANSLATION);
    const translated = paragraph.querySelector("font").firstChild;
    const selection = selectBetween(translated, 2, translated, 13);

    expect(readSelectionText(selection)).toBe("The library");
  });

  test("「僅顯示譯文」時畫面上只剩譯文，選到的譯文要留著", () => {
    // 原文已經從網頁拿掉，段落裡只有譯文容器
    const paragraph = createParagraph("", TRANSLATION, { transOnly: true });
    const selection = selectContents(paragraph);

    expect(readSelectionText(selection)).toBe(TRANSLATION);
  });

  test("懸停翻譯的氣泡不算選取的文字", () => {
    const paragraph = createParagraph("The library is open.");
    const bubble = document.createElement("div");
    bubble.className = `${INJECTED_BUBBLE_CLASS} notranslate`;
    bubble.textContent = TRANSLATION;
    paragraph.appendChild(bubble);

    expect(readSelectionText(selectContents(paragraph))).toBe(
      "The library is open."
    );
  });

  test("原文裡的行內標籤與連續空白照畫面上的樣子整理", () => {
    const paragraph = document.createElement("p");
    paragraph.innerHTML =
      "The <em>old</em>\n   library<br>is open.<script>ignored()</script>";
    document.body.appendChild(paragraph);
    appendTranslation(paragraph, TRANSLATION);

    expect(readSelectionText(selectContents(paragraph))).toBe(
      "The old library\nis open."
    );
  });

  // 瀏覽器的 selection.toString() 不帶畫面上看不到、選不到的文字；自己走 DOM 時也要跳過，
  // 不然使用者沒選到的網頁文字會被送去翻譯（jsdom 的 toString 不看樣式，所以這裡比的是整理後的結果）
  describe("範圍裡有譯文、也有看不到或選不到的文字", () => {
    function createBilingual(html) {
      const paragraph = document.createElement("p");
      paragraph.innerHTML = html;
      document.body.appendChild(paragraph);
      appendTranslation(paragraph, TRANSLATION);
      return paragraph;
    }

    test("display: none 與 hidden 屬性藏起來的內容不算", () => {
      const paragraph = createBilingual(
        'The library<span style="display:none"> 51.5N 0.1W</span>' +
          "<span hidden> draft note</span> is open."
      );

      expect(readSelectionText(selectContents(paragraph))).toBe(
        "The library is open."
      );
    });

    test("visibility: hidden 的不算，裡面改回 visible 的照算", () => {
      const paragraph = createBilingual(
        'The <span style="visibility:hidden">secret ' +
          '<b style="visibility:visible">old </b>stash </span>library is open.'
      );

      expect(readSelectionText(selectContents(paragraph))).toBe(
        "The old library is open."
      );
    });

    test("不讓選取的文字（user-select: none）不算，例如行號、按鈕上的字", () => {
      const paragraph = createBilingual(
        '<span style="user-select:none">12 </span>The library is open.' +
          '<span style="user-select:none"> Copy</span>'
      );

      expect(readSelectionText(selectContents(paragraph))).toBe(
        "The library is open."
      );
    });

    test("收起來的 <details> 只算標題，打開的整個都算", () => {
      const closed = document.createElement("div");
      closed.innerHTML =
        "<p>The library is open.</p>" +
        "<details><summary>Opening hours</summary><p>Nine to five.</p></details>";
      document.body.appendChild(closed);
      appendTranslation(closed.querySelector("p"), TRANSLATION);

      expect(readSelectionText(selectContents(closed))).toBe(
        "The library is open.\nOpening hours"
      );

      closed.querySelector("details").setAttribute("open", "");
      expect(readSelectionText(selectContents(closed))).toBe(
        "The library is open.\nOpening hours\nNine to five."
      );
    });

    test("下拉選單的選項、輸入框的預設文字、SVG 的說明文字不算", () => {
      const paragraph = createBilingual(
        "The library is open. <select><option>Monday</option></select>" +
          "<textarea>Leave a note</textarea>" +
          "<svg><title>Map pin</title><desc>A red marker</desc></svg>"
      );

      expect(readSelectionText(selectContents(paragraph))).toBe(
        "The library is open."
      );
    });

    test("讀不到樣式（文件沒有視窗）時照樣濾掉譯文，不出錯", () => {
      const doc = new DOMParser().parseFromString(
        "<html><body><p>The library is open.</p></body></html>",
        "text/html"
      );
      const paragraph = doc.querySelector("p");
      appendTranslation(paragraph, TRANSLATION);
      expect(doc.defaultView).toBeNull();

      const range = doc.createRange();
      range.selectNodeContents(paragraph);
      const selection = {
        rangeCount: 1,
        getRangeAt: () => range,
        toString: () => range.toString(),
      };

      expect(readSelectionText(selection)).toBe("The library is open.");
    });
  });

  test("濾完什麼都不剩：退回原本的選取文字，查詢不會失效", () => {
    // 段落裡沒有原文、只有雙語對照的譯文容器（不該發生，但不能讓選取變成空的）
    const paragraph = createParagraph("", TRANSLATION);
    const selection = selectContents(paragraph);

    expect(readSelectionText(selection)).toBe(TRANSLATION);
  });

  test("沒有選取、或選取物件讀不出範圍：不出錯", () => {
    expect(readSelectionText(null)).toBe("");
    expect(readSelectionText(undefined)).toBe("");
    expect(readSelectionText({ toString: () => "   " })).toBe("");
    expect(readSelectionText({ toString: () => " word ", rangeCount: 0 })).toBe(
      "word"
    );
    expect(
      readSelectionText({
        toString: () => "word",
        rangeCount: 1,
        getRangeAt: () => {
          throw new Error("detached");
        },
      })
    ).toBe("word");
  });

  test("XHTML 章節（XML 文件，標籤名稱是小寫）一樣濾得掉譯文", () => {
    const doc = new DOMParser().parseFromString(
      '<html xmlns="http://www.w3.org/1999/xhtml"><body>' +
        "<p>The library is open.</p><p>Come in and read.</p>" +
        "</body></html>",
      "application/xhtml+xml"
    );
    const [first, second] = doc.querySelectorAll("p");
    appendTranslation(first, TRANSLATION);
    appendTranslation(second, "譯：Come in and read.");
    // XML 文件裡 nodeName 是小寫，HTML 文件裡是大寫，兩種都要認得
    expect(first.nodeName).toBe("p");
    expect(document.createElement("p").nodeName).toBe("P");

    const range = doc.createRange();
    range.setStart(first.firstChild, 4);
    range.setEnd(second.firstChild, 7);
    const selection = {
      rangeCount: 1,
      getRangeAt: () => range,
      toString: () => range.toString(),
    };

    expect(selection.toString()).toContain("譯：");
    expect(readSelectionText(selection)).toBe("library is open.\nCome in");
  });
});

describe("findContextContainer", () => {
  test("在原文裡選字：上下文是那一段", () => {
    const paragraph = createParagraph("The library is open.", TRANSLATION);

    expect(findContextContainer(paragraph.firstChild)).toBe(paragraph);
  });

  test("在雙語對照的譯文裡選字：上下文是那段譯文，不是夾著原文的段落", () => {
    const paragraph = createParagraph("The library is open.", TRANSLATION);
    const wrapper = paragraph.querySelector(`.${INJECTED_WRAPPER_CLASS}`);

    expect(findContextContainer(wrapper.querySelector("font").firstChild)).toBe(
      wrapper
    );
  });

  test("沒有節點：回傳 null", () => {
    expect(findContextContainer(null)).toBeNull();
    expect(findContextContainer(undefined)).toBeNull();
  });
});

describe("readContextText", () => {
  test("段落裡有雙語對照的譯文：上下文只留原文", () => {
    const paragraph = createParagraph("The library is open.", TRANSLATION);

    expect(paragraph.textContent).toContain("譯：");
    expect(readContextText(paragraph)).toBe("The library is open.");
  });

  // 上下文是 AI 字典快取鍵的一部分：譯文還在載入與寫完之後，同一個字要算同一次
  test("譯文還在載入與寫完之後，上下文相同", () => {
    const paragraph = createParagraph("The library is open.", "");
    const wrapper = appendTranslation(paragraph, "");
    const loading = readContextText(paragraph);

    wrapper.querySelector("font").textContent = TRANSLATION;

    expect(readContextText(paragraph)).toBe(loading);
    expect(loading).toBe("The library is open.");
  });

  test("段落裡有譯文時，藏起來的內容也不放進上下文", () => {
    const paragraph = document.createElement("p");
    paragraph.innerHTML =
      'The library<span style="display:none"> hidden metadata</span> is open.';
    document.body.appendChild(paragraph);
    appendTranslation(paragraph, TRANSLATION);

    expect(readContextText(paragraph)).toBe("The library is open.");
  });

  test("沒有 Cocogo 的譯文：就是原本的 textContent", () => {
    const paragraph = createParagraph("The  library\n is open.");

    expect(readContextText(paragraph)).toBe(paragraph.textContent);
  });

  test("上下文是譯文容器本身（在譯文裡選字）：讀得到譯文", () => {
    const paragraph = createParagraph("The library is open.", TRANSLATION);
    const wrapper = paragraph.querySelector(`.${INJECTED_WRAPPER_CLASS}`);

    expect(readContextText(wrapper)).toBe(TRANSLATION);
  });

  test("「僅顯示譯文」的段落：上下文是畫面上的譯文", () => {
    const paragraph = createParagraph("", TRANSLATION, { transOnly: true });

    expect(readContextText(paragraph)).toBe(TRANSLATION);
  });

  test("容器很大時收集到上限就停", () => {
    const section = document.createElement("div");
    document.body.appendChild(section);
    for (let i = 0; i < 50; i += 1) {
      const paragraph = document.createElement("p");
      paragraph.textContent = `Paragraph number ${i} of the chapter.`;
      section.appendChild(paragraph);
      appendTranslation(paragraph, `譯：第 ${i} 段`);
    }

    const text = readContextText(section, 100);

    expect(text).not.toContain("譯：");
    expect(text.length).toBeGreaterThanOrEqual(100);
    expect(text.length).toBeLessThan(200);
  });

  test("沒有容器：空字串", () => {
    expect(readContextText(null)).toBe("");
  });
});

// selectionText.js 為了不把整個翻譯器拉進劃詞翻譯框，自己寫了一份 class 名稱；兩邊要一致
describe("class names stay in sync with the translator", () => {
  test("和 Translator.KISS_CLASS 相同", () => {
    const { Translator } = require("./translator");

    expect(INJECTED_WRAPPER_CLASS).toBe(Translator.KISS_CLASS.warpper);
    expect(INJECTED_BUBBLE_CLASS).toBe(Translator.KISS_CLASS.hoverBubble);
  });
});
