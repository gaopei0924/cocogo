/**
 * 快速鍵（Alt+S）或右鍵選單要「打開翻譯框」時，分頁裡每個 frame 都收得到指令，
 * 但只該有一個 frame 動作：這裡測每個 frame 自己怎麼判斷要不要接手。
 */
import { APP_CONSTS } from "../config/app";
import {
  focusedSelectionElsewhere,
  hasLiveSelection,
  inspectChildFrames,
  shouldHandleOpenTranbox,
} from "./tranboxRouting";

describe("shouldHandleOpenTranbox", () => {
  // 每個 iframe 的文件各有各的選取：上一章選的字還留著，使用者已經到下一章選了別的字
  describe("自己有選取文字，但焦點在另一個也有選取文字的 frame 上", () => {
    test("子 frame：讓給它，不開第二個框", () => {
      expect(
        shouldHandleOpenTranbox({
          isIframe: true,
          hasSelection: true,
          selectionElsewhere: true,
        })
      ).toBe(false);
    });

    test("頂層 frame：也讓給它", () => {
      expect(
        shouldHandleOpenTranbox({
          hasSelection: true,
          selectionElsewhere: true,
        })
      ).toBe(false);
    });

    test("自己的框開著：照樣接手（要能關掉）", () => {
      expect(
        shouldHandleOpenTranbox({
          isIframe: true,
          boxOpen: true,
          hasSelection: true,
          selectionElsewhere: true,
        })
      ).toBe(true);
    });
  });

  describe("子 frame（沒帶文字）", () => {
    test("沒有選取文字、框也沒開：不動作", () => {
      expect(shouldHandleOpenTranbox({ isIframe: true })).toBe(false);
    });

    test("現在有選取文字：接手", () => {
      expect(
        shouldHandleOpenTranbox({ isIframe: true, hasSelection: true })
      ).toBe(true);
    });

    test("自己的框開著：接手（要能關掉）", () => {
      expect(shouldHandleOpenTranbox({ isIframe: true, boxOpen: true })).toBe(
        true
      );
    });

    // 頂層沒有接收端時背景頁會把 force 廣播給所有 frame，子 frame 不能因此各開一個空白框
    test("不理會 force", () => {
      expect(shouldHandleOpenTranbox({ isIframe: true, force: true })).toBe(
        false
      );
    });
  });

  describe("頂層 frame（沒帶文字）", () => {
    test("一般網頁：照常開（空白框或選取的文字）", () => {
      expect(shouldHandleOpenTranbox()).toBe(true);
      expect(shouldHandleOpenTranbox({ hasSelection: true })).toBe(true);
    });

    test("自己的框開著：接手（關掉）", () => {
      expect(shouldHandleOpenTranbox({ boxOpen: true, childOwns: true })).toBe(
        true
      );
    });

    test("讀得到的子 frame 有選取文字或開著的框：讓給它", () => {
      expect(shouldHandleOpenTranbox({ childOwns: true })).toBe(false);
    });

    test("焦點在讀不到的跨源 iframe 裡：先不動，由那個 frame 判斷", () => {
      expect(shouldHandleOpenTranbox({ focusInUnreadableFrame: true })).toBe(
        false
      );
    });

    test("背景頁確認沒有 frame 接手（force）：開空白框", () => {
      expect(
        shouldHandleOpenTranbox({ force: true, focusInUnreadableFrame: true })
      ).toBe(true);
      expect(shouldHandleOpenTranbox({ force: true, childOwns: true })).toBe(
        true
      );
    });
  });
});

describe("hasLiveSelection", () => {
  test("看視窗現在的選取文字，只有空白不算", () => {
    expect(hasLiveSelection({ getSelection: () => "word" })).toBe(true);
    expect(hasLiveSelection({ getSelection: () => "  \n " })).toBe(false);
    expect(hasLiveSelection({ getSelection: () => null })).toBe(false);
    expect(hasLiveSelection({})).toBe(false);
  });

  test("讀不到（視窗已經卸載）時當作沒有", () => {
    const win = {
      getSelection: () => {
        throw new Error("detached");
      },
    };

    expect(hasLiveSelection(win)).toBe(false);
  });
});

// 假的視窗：selection 是選取文字、boxOpen 是它的翻譯框開著、frames 是子視窗
const fakeWindow = ({
  selection = "",
  boxOpen = false,
  frames = [],
  activeElement = null,
} = {}) => {
  const win = {
    getSelection: () => ({ toString: () => selection }),
    document: {
      activeElement,
      getElementById: (id) =>
        boxOpen && id === APP_CONSTS.boxID
          ? {
              shadowRoot: {
                querySelector: (selector) =>
                  selector === ".KT-draggable" ? {} : null,
              },
            }
          : null,
    },
    frames: { length: frames.length },
  };
  frames.forEach((frame, index) => {
    win.frames[index] = frame;
  });
  return win;
};

// 跨源的子視窗：讀 document 會丟 SecurityError
const crossOriginWindow = () => ({
  get document() {
    throw new DOMException("Blocked a frame", "SecurityError");
  },
});

const frameElement = (contentWindow, nodeName = "IFRAME") => ({
  nodeName,
  contentWindow,
});

describe("focusedSelectionElsewhere", () => {
  // 假的 frame：selection 是選取文字、focused 是焦點在它自己身上、mounted 是掛著 Cocogo 的翻譯框
  const fakeFrame = ({
    selection = "",
    focused = false,
    mounted = true,
    activeElement = null,
  } = {}) => ({
    getSelection: () => ({ toString: () => selection }),
    document: {
      activeElement,
      hasFocus: () => focused,
      getElementById: (id) => (mounted && id === APP_CONSTS.boxID ? {} : null),
    },
    frames: { length: 0 },
  });

  // 把幾個 frame 掛在同一個頂層視窗底下
  const underTop = (top, ...children) => {
    top.top = top;
    top.frames = { length: children.length };
    children.forEach((child, index) => {
      child.top = top;
      top.frames[index] = child;
    });
    return top;
  };

  test("上一章的選取還留著、焦點在剛選了字的下一章：上一章讓給它", () => {
    const previous = fakeFrame({ selection: "stormy" });
    const current = fakeFrame({ selection: "expected", focused: true });
    underTop(fakeFrame(), previous, current);

    expect(focusedSelectionElsewhere(previous)).toBe(true);
    expect(focusedSelectionElsewhere(current)).toBe(false);
  });

  test("焦點不在任何有選取文字的 frame 上（閱讀器把焦點收回外殼）：都不讓", () => {
    const previous = fakeFrame({ selection: "stormy" });
    const current = fakeFrame({ selection: "expected" });
    underTop(fakeFrame({ focused: true }), previous, current);

    expect(focusedSelectionElsewhere(previous)).toBe(false);
    expect(focusedSelectionElsewhere(current)).toBe(false);
  });

  test("拿著焦點的 frame 沒有選取文字：不讓", () => {
    const previous = fakeFrame({ selection: "stormy" });
    underTop(fakeFrame(), previous, fakeFrame({ focused: true }));

    expect(focusedSelectionElsewhere(previous)).toBe(false);
  });

  test("拿著焦點的 frame 沒有掛 Cocogo 的翻譯框：讓了也沒人接手，所以不讓", () => {
    const previous = fakeFrame({ selection: "stormy" });
    const editor = fakeFrame({
      selection: "draft",
      focused: true,
      mounted: false,
    });
    underTop(fakeFrame(), previous, editor);

    expect(focusedSelectionElsewhere(previous)).toBe(false);
  });

  test("頂層有選取文字、焦點在也有選取文字的子 frame 裡：頂層讓給它", () => {
    const child = fakeFrame({ selection: "expected", focused: true });
    // 焦點在子 frame 裡時，頂層文件的 hasFocus() 也是 true，要看 activeElement 是不是 iframe
    const top = underTop(
      fakeFrame({
        selection: "menu",
        focused: true,
        activeElement: frameElement(child),
      }),
      child
    );

    expect(focusedSelectionElsewhere(top)).toBe(true);
    expect(focusedSelectionElsewhere(child)).toBe(false);
  });

  test("子 frame 有選取文字、焦點在也有選取文字的頂層：子 frame 讓給頂層", () => {
    const child = fakeFrame({ selection: "stormy" });
    const top = underTop(
      fakeFrame({ selection: "title", focused: true }),
      child
    );

    expect(focusedSelectionElsewhere(child)).toBe(true);
    expect(focusedSelectionElsewhere(top)).toBe(false);
  });

  test("跨源的子 frame 讀不到頂層：照原本的規則，不讓", () => {
    const child = fakeFrame({ selection: "stormy" });
    child.top = crossOriginWindow();

    expect(focusedSelectionElsewhere(child)).toBe(false);
  });

  test("一般網頁（只有頂層）：不讓", () => {
    const top = underTop(fakeFrame({ selection: "word", focused: true }));

    expect(focusedSelectionElsewhere(top)).toBe(false);
    expect(focusedSelectionElsewhere()).toBe(false);
  });
});

describe("inspectChildFrames", () => {
  test("沒有子 frame：都不是", () => {
    expect(inspectChildFrames(fakeWindow())).toEqual({
      childOwns: false,
      focusInUnreadableFrame: false,
    });
  });

  test("焦點在同源的章節 iframe、裡面有選取文字：子 frame 接手", () => {
    const chapter = fakeWindow({ selection: "library" });
    const top = fakeWindow({
      frames: [chapter],
      activeElement: frameElement(chapter),
    });

    expect(inspectChildFrames(top).childOwns).toBe(true);
  });

  // Kobo 選完字之後可能把焦點還給外殼：不能只沿著焦點找
  test("焦點已經回到外殼，章節 iframe 裡的選取文字還在：子 frame 接手", () => {
    const empty = fakeWindow();
    const chapter = fakeWindow({ selection: "library" });
    const top = fakeWindow({ frames: [empty, chapter] });

    expect(inspectChildFrames(top)).toEqual({
      childOwns: true,
      focusInUnreadableFrame: false,
    });
  });

  test("子 frame 的翻譯框開著（沒有選取文字）：子 frame 接手，才關得掉", () => {
    const chapter = fakeWindow({ boxOpen: true });
    const top = fakeWindow({ frames: [chapter] });

    expect(inspectChildFrames(top).childOwns).toBe(true);
  });

  test("巢狀的同源 iframe 也看得到", () => {
    const inner = fakeWindow({ selection: "library" });
    const outer = fakeWindow({ frames: [inner] });
    const top = fakeWindow({ frames: [outer] });

    expect(inspectChildFrames(top).childOwns).toBe(true);
  });

  test("XHTML 外殼裡 iframe 的標籤名稱是小寫，一樣認得", () => {
    const chapter = fakeWindow({ selection: "library" });
    const top = fakeWindow({ activeElement: frameElement(chapter, "iframe") });

    expect(inspectChildFrames(top).childOwns).toBe(true);
  });

  test("焦點在跨源 iframe 裡：讀不到，回報 focusInUnreadableFrame", () => {
    const foreign = crossOriginWindow();
    const top = fakeWindow({
      frames: [foreign],
      activeElement: frameElement(foreign),
    });

    expect(inspectChildFrames(top)).toEqual({
      childOwns: false,
      focusInUnreadableFrame: true,
    });
  });

  test("沙盒 iframe 的 contentWindow 讀到就丟錯：一樣算讀不到", () => {
    const element = {
      nodeName: "IFRAME",
      get contentWindow() {
        throw new DOMException("Blocked a frame", "SecurityError");
      },
    };
    const top = fakeWindow({ activeElement: element });

    expect(inspectChildFrames(top).focusInUnreadableFrame).toBe(true);
  });

  test("網頁上有跨源 iframe 但焦點不在裡面：頂層照常處理", () => {
    const top = fakeWindow({
      frames: [crossOriginWindow(), fakeWindow()],
      activeElement: { nodeName: "BODY" },
    });

    expect(inspectChildFrames(top)).toEqual({
      childOwns: false,
      focusInUnreadableFrame: false,
    });
  });

  test("焦點在 shadow root 裡的 iframe：穿過 open shadow root 找到它", () => {
    const chapter = fakeWindow({ selection: "library" });
    const host = {
      nodeName: "READER-VIEW",
      shadowRoot: { activeElement: frameElement(chapter) },
    };
    const top = fakeWindow({ activeElement: host });

    expect(inspectChildFrames(top).childOwns).toBe(true);
  });

  test("用真的 iframe：同源子 frame 的選取文字與開著的翻譯框", () => {
    document.body.innerHTML = "";
    const iframe = document.createElement("iframe");
    document.body.appendChild(iframe);
    const child = iframe.contentWindow;

    expect(inspectChildFrames(window).childOwns).toBe(false);

    // 子 frame 的翻譯框開著：容器的 open shadow root 裡有 .KT-draggable
    const host = child.document.createElement("div");
    host.id = APP_CONSTS.boxID;
    child.document.body.appendChild(host);
    const shadow = host.attachShadow({ mode: "open" });
    expect(inspectChildFrames(window).childOwns).toBe(false);

    const box = child.document.createElement("div");
    box.className = "KT-draggable";
    shadow.appendChild(box);
    expect(inspectChildFrames(window).childOwns).toBe(true);

    // 框關掉之後，子 frame 選了字
    box.remove();
    expect(inspectChildFrames(window).childOwns).toBe(false);
    const paragraph = child.document.createElement("p");
    paragraph.textContent = "The library is open.";
    child.document.body.appendChild(paragraph);
    child.getSelection().selectAllChildren(paragraph);
    expect(inspectChildFrames(window).childOwns).toBe(true);

    iframe.remove();
  });

  test("整個讀不到時當作沒有，頂層照常處理", () => {
    const broken = {
      get document() {
        throw new Error("gone");
      },
    };

    expect(inspectChildFrames(broken)).toEqual({
      childOwns: false,
      focusInUnreadableFrame: false,
    });
  });
});
