import { BRAND_COLOR } from "../config/brand";
import { apiMicrosoftDict } from "../apis/index.js";
import { subscribeAddWord } from "../libs/addWordChannel";
import { addWordHoverStyles, WordTooltipController } from "./wordHover";
import {
  moveMouseBy,
  moveMouseOnto,
  sendMouse,
  slideUnderMouse,
} from "./mouse.testUtils";

jest.mock("../apis/index.js", () => ({
  apiMicrosoftDict: jest.fn(),
}));
// jsdom 無法把事件設成 isTrusted，帶 mockTrusted 標記的事件視為真實的滑鼠移入
jest.mock("../libs/trustedEvent", () => {
  const actual = jest.requireActual("../libs/trustedEvent");
  return {
    ...actual,
    isTrustedEvent: (event) =>
      event?.mockTrusted === true || actual.isTrustedEvent(event),
  };
});

describe("addWordHoverStyles", () => {
  beforeEach(() => {
    document.head.innerHTML = "";
  });

  test("字幕查詞的底線、氣泡標題與詞性標記改用品牌色，不再殘留舊的淺藍", () => {
    addWordHoverStyles();

    const css = document.head.querySelector("style").textContent;
    expect(css).not.toMatch(/#4fc3f7/i);
    expect(css).toContain(`text-decoration-color: ${BRAND_COLOR};`);
    expect(css.match(new RegExp(`color: ${BRAND_COLOR};`, "g"))).toHaveLength(
      3
    );
  });

  // 中文沒有斜體字形，瀏覽器只會硬把字壓斜；斜體只留給音標
  test("中文例句和「查詢中」不用斜體", () => {
    addWordHoverStyles();

    const css = document.head.querySelector("style").textContent;
    const italic = (
      css.match(/[^{}]+\{[^}]*font-style: italic[^}]*\}/g) || []
    ).map((rule) => rule.match(/\.kiss-word[\w-]*/)[0]);
    expect(italic).toEqual([".kiss-word-phonetic"]);
  });

  test("重複呼叫只會注入一份樣式", () => {
    addWordHoverStyles();
    addWordHoverStyles();

    expect(document.head.querySelectorAll("style")).toHaveLength(1);
  });
});

describe("WordTooltipController close button", () => {
  const DICT_RESULT = {
    aus: [{ key: "美", phonetic: "həˈloʊ" }],
    trs: [{ pos: "int.", def: "你好" }],
    sentences: [{ eng: "Hello there.", chs: "你好。" }],
  };

  beforeEach(() => {
    document.body.innerHTML = "";
    apiMicrosoftDict.mockReset();
  });

  // 氣泡的 HTML 會先經過 DOMPurify，行內的 onclick 會被拿掉，所以關閉鈕必須另外綁事件
  test.each([
    ["查到字典結果", () => apiMicrosoftDict.mockResolvedValue(DICT_RESULT)],
    ["查無定義", () => apiMicrosoftDict.mockResolvedValue(null)],
    ["查詢失敗", () => apiMicrosoftDict.mockRejectedValue(new Error("down"))],
  ])("%s時，按 × 會關閉氣泡", async (_label, arrange) => {
    arrange();
    const controller = new WordTooltipController({});

    await controller.showWordTooltip("hello");

    const closeButton = document.querySelector(".kiss-word-tooltip-close");
    expect(closeButton).not.toBeNull();
    expect(closeButton.getAttribute("onclick")).toBeNull();

    closeButton.click();

    expect(document.querySelector(".kiss-word-tooltip")).toBeNull();
    expect(controller.tooltipEl).toBeNull();
  });
});

describe("WordTooltipController hover lookup", () => {
  const createWordSpan = (word = "hello") => {
    const root = document.createElement("div");
    const span = document.createElement("span");
    span.className = "kiss-subtitle-word";
    span.dataset.word = word;
    span.textContent = word;
    root.appendChild(span);
    document.body.appendChild(root);
    return { root, span };
  };

  beforeEach(() => {
    jest.useFakeTimers();
    document.body.innerHTML = "";
    apiMicrosoftDict.mockReset();
    apiMicrosoftDict.mockResolvedValue(null);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  test("🔒 a page-forged hover does not look the word up", () => {
    const controller = new WordTooltipController({});
    const { root, span } = createWordSpan();
    controller.attachSpanListeners(root);

    moveMouseOnto(span, { trusted: false });
    jest.advanceTimersByTime(500);

    expect(apiMicrosoftDict).not.toHaveBeenCalled();
    expect(span.classList.contains("kiss-word-hover")).toBe(false);
  });

  test("a real hover still looks the word up", () => {
    const controller = new WordTooltipController({});
    const { root, span } = createWordSpan("library");
    controller.attachSpanListeners(root);

    moveMouseOnto(span);
    jest.advanceTimersByTime(500);

    expect(apiMicrosoftDict).toHaveBeenCalledWith("library");
    controller.destroy();
  });
});

// 以前說明固定在播放器右上角，離單字很遠：滑鼠往那邊移，說明就關了，例句捲不到、「×」也按不到
describe("查字說明放在字幕旁邊，滑鼠移得進去", () => {
  const VIEW = { width: 1000, height: 800 };
  let controller;
  let onClose;
  let caption;

  const setRect = (element, left, top, width, height) => {
    element.getBoundingClientRect = () => ({
      left,
      top,
      width,
      height,
      right: left + width,
      bottom: top + height,
    });
  };

  // 一句字幕：每個字 60 寬、20 高，一個接一個排在字幕框裡
  const showCaption = (text, { left = 300, top = 700 } = {}) => {
    caption.replaceChildren();
    const words = text.split(" ");
    setRect(caption, left, top, words.length * 60, 50);
    words.forEach((word, index) => {
      const span = document.createElement("span");
      span.className = "kiss-subtitle-word";
      span.dataset.word = word;
      span.textContent = word;
      setRect(span, left + index * 60, top + 5, 60, 20);
      caption.appendChild(span);
    });
    controller.attachSpanListeners(caption);
  };

  const createController = (options = {}) =>
    new WordTooltipController({
      getArea: () => caption,
      getTimestamp: () => 3000,
      onClose,
      ...options,
    });

  const wordOf = (word) => caption.querySelector(`[data-word="${word}"]`);
  const tooltip = () => document.querySelector(".kiss-word-tooltip");
  const card = () => tooltip().querySelector(".kiss-word-tooltip-card");
  const shownWord = () =>
    tooltip()?.querySelector(".kiss-word-tooltip-header span")?.textContent;

  const send = (type, element, init) => sendMouse(element, type, init);
  const enter = moveMouseOnto; // 滑鼠真的移進來
  const nudge = (element) => moveMouseBy(element, 20); // 滑鼠本來就在上面，使用者又移動它
  const leave = (element) => send("pointerleave", element);
  // 滑鼠從這個字離開整句字幕（往上移進說明，或移到別的地方）
  const leaveCaption = (word) => {
    leave(wordOf(word));
    leave(caption);
  };
  const wait = async (ms) => {
    jest.advanceTimersByTime(ms);
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
  };
  // 滑鼠停在單字上，直到說明出現
  const rest = async (word) => {
    enter(wordOf(word));
    await wait(300);
  };
  const goFullscreen = (element) =>
    Object.defineProperty(document, "fullscreenElement", {
      value: element,
      configurable: true,
    });

  const RESULT = {
    trs: [{ pos: "n.", def: "意思" }],
    sentences: [{ eng: "Hello there.", chs: "你好。" }],
  };

  beforeEach(() => {
    jest.useFakeTimers();
    document.body.innerHTML = "";
    apiMicrosoftDict.mockReset();
    apiMicrosoftDict.mockResolvedValue(RESULT);
    Object.defineProperties(document.documentElement, {
      clientWidth: { value: VIEW.width, configurable: true },
      clientHeight: { value: VIEW.height, configurable: true },
    });
    onClose = jest.fn();
    // 滑鼠底下現在是什麼（jsdom 沒有排版，由各個測試指定）
    document.elementFromPoint = () => null;
    caption = document.createElement("div");
    document.body.appendChild(caption);
    controller = createController();
    showCaption("good habits take time");
  });

  afterEach(() => {
    controller.destroy();
    delete document.elementFromPoint;
    delete document.documentElement.clientWidth;
    delete document.documentElement.clientHeight;
    delete document.fullscreenElement;
    jest.useRealTimers();
  });

  // 換了一句、清單捲動之後，滑鼠沒動，底下換成別的字，瀏覽器一樣會送「進來」。以前就這樣自己查起字來：
  // 每個字多送一次字典請求、多收一個生詞，說明一直蓋在影片中間
  describe("字自己跑到滑鼠底下", () => {
    test("不查、也不畫底線；使用者移動滑鼠，一樣停 0.3 秒就查", async () => {
      slideUnderMouse(caption);
      slideUnderMouse(wordOf("habits"));
      await wait(5000);
      expect(apiMicrosoftDict).not.toHaveBeenCalled();
      expect(caption.querySelector(".kiss-word-hover")).toBeNull();

      nudge(wordOf("habits"));
      await wait(299);
      expect(tooltip()).toBeNull();
      await wait(1);
      expect(shownWord()).toBe("habits");
      expect(apiMicrosoftDict).toHaveBeenCalledTimes(1);
    });

    test("看完了（自己按了播放）：說明收掉；手抖一下不查，在同一個字上再移動才又查", async () => {
      await rest("habits");

      controller.rest();
      expect(tooltip()).toBeNull();
      expect(caption.querySelector(".kiss-word-hover")).toBeNull();
      await wait(5000);
      moveMouseBy(wordOf("habits"), 2);
      await wait(5000);
      expect(tooltip()).toBeNull();

      nudge(wordOf("habits"));
      await wait(300);
      expect(shownWord()).toBe("habits");
    });

    // 手指按著不動時沒有「移動」，等下去就查不了字
    test.each(["touch", "pen"])("%s 按住不動照樣查", async (pointerType) => {
      send("pointerenter", wordOf("habits"), { pointerType });
      await wait(300);

      expect(shownWord()).toBe("habits");
    });

    test("滑鼠已經離開這一句，它又自己跑到滑鼠底下：說明照常關掉", async () => {
      await rest("habits");
      leaveCaption("habits");

      slideUnderMouse(caption);
      await wait(1000);

      expect(tooltip()).toBeNull();
    });
  });

  describe("什麼時候關", () => {
    test("滑鼠移進說明就不關，移出來才關", async () => {
      await rest("habits");

      leaveCaption("habits");
      await wait(100);
      enter(tooltip());
      await wait(5000);
      expect(shownWord()).toBe("habits");
      expect(onClose).not.toHaveBeenCalled();

      leave(tooltip());
      await wait(1000);
      expect(tooltip()).toBeNull();
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    // 單字在第二行、譯文排在上面時，要先經過其他的字才到得了說明：慢慢移也不能斷
    test("離開單字但還在這句字幕上：說明留著；離開字幕才關", async () => {
      await rest("habits");

      leave(wordOf("habits"));
      await wait(5000);
      expect(shownWord()).toBe("habits");

      leave(caption);
      await wait(1000);
      expect(tooltip()).toBeNull();
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    test("從說明移回字幕：說明留著；停到同一個字上也不用再查一次", async () => {
      await rest("habits");
      leaveCaption("habits");
      enter(tooltip());
      leave(tooltip());

      enter(caption);
      await wait(1000);
      expect(shownWord()).toBe("habits");
      enter(wordOf("habits"));
      await wait(1000);

      expect(shownWord()).toBe("habits");
      expect(apiMicrosoftDict).toHaveBeenCalledTimes(1);
      expect(onClose).not.toHaveBeenCalled();
    });

    test("往說明移的路上經過別的字：不查那個字，說明還是原來那個字", async () => {
      await rest("habits");
      leave(wordOf("habits"));
      enter(wordOf("take"));
      await wait(150);
      leaveCaption("take");

      enter(tooltip());
      await wait(1000);

      expect(shownWord()).toBe("habits");
      expect(apiMicrosoftDict).toHaveBeenCalledTimes(1);
    });

    test("停到別的字：直接換成那個字，中間不算關掉", async () => {
      await rest("habits");
      leave(wordOf("habits"));

      await rest("take");

      expect(shownWord()).toBe("take");
      expect(document.querySelectorAll(".kiss-word-tooltip")).toHaveLength(1);
      expect(onClose).not.toHaveBeenCalled();
    });

    describe("清單裡每一句是各自一塊", () => {
      let other; // 清單裡的另一句
      const otherWord = () => other.querySelector(".kiss-subtitle-word");
      beforeEach(() => {
        controller = createController({ closeDelay: 600 });
        other = document.createElement("div");
        caption = other;
        showCaption("other words");
        caption = document.createElement("div");
        showCaption("good habits take time");
        document.body.replaceChildren(other, caption);
      });

      test("移到另一句停著、或經過那一句的字：原來那句的說明照常關掉", async () => {
        await rest("habits");
        leaveCaption("habits");
        enter(other);
        enter(otherWord());
        await wait(200);
        leave(otherWord());
        await wait(1000);

        expect(tooltip()).toBeNull();
        expect(onClose).toHaveBeenCalledTimes(1);
      });

      test("停到另一句的字上：換成那個字，不會被前一個字的計時關掉", async () => {
        await rest("habits");
        leaveCaption("habits");
        enter(other);
        enter(otherWord());
        await wait(2000);

        expect(shownWord()).toBe("other");
        expect(onClose).not.toHaveBeenCalled();
      });
    });

    test("按「×」：馬上關掉，並通知說明關了", async () => {
      await rest("habits");
      leaveCaption("habits");
      enter(tooltip());

      tooltip().querySelector(".kiss-word-tooltip-close").click();

      expect(tooltip()).toBeNull();
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    // 位置是照開的時候算的，畫面一變就對不到字了
    test.each([
      ["視窗大小改變", () => window.dispatchEvent(new Event("resize"))],
      [
        "切換全螢幕",
        () => document.dispatchEvent(new Event("fullscreenchange")),
      ],
    ])("%s：關掉", async (_, change) => {
      await rest("habits");

      change();

      expect(tooltip()).toBeNull();
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    // 播放器整個搬走，瀏覽器不會送「離開」。以前說明自己打開，擋在全螢幕的影片中間（清單的字也一樣）
    test.each([
      ["進全螢幕", null, document.body],
      ["離開全螢幕", document.body, null],
    ])("還沒查到就%s：不查了", async (_, from, to) => {
      goFullscreen(from);
      enter(wordOf("habits"));
      await wait(200);

      goFullscreen(to);
      await wait(5000);

      expect(tooltip()).toBeNull();
      expect(apiMicrosoftDict).not.toHaveBeenCalled();
    });
  });

  // 以前滑出說明的邊緣 0.3 秒說明就關掉：選到的變成字幕與網頁上別的字，影片也接著播，例句複製不到
  describe("在說明裡按住滑鼠鍵拖曳選例句，滑到外面", () => {
    const dragOut = async () => {
      await rest("habits");
      leaveCaption("habits");
      enter(tooltip());
      send("pointerdown", tooltip(), { buttons: 1 });
      send("pointerleave", tooltip(), { buttons: 1 });
    };
    const drag = (element) => moveMouseOnto(element, { buttons: 1 });
    const release = (element) => send("pointerup", element, { buttons: 0 });

    test("按著的時候說明一直開著；拖回說明裡放開也不關，之後移出來才關", async () => {
      await dragOut();
      drag(document.body);
      await wait(5000);
      expect(shownWord()).toBe("habits");
      expect(onClose).not.toHaveBeenCalled();

      drag(tooltip());
      release(card());
      await wait(5000);
      expect(shownWord()).toBe("habits");

      leave(tooltip());
      await wait(1000);
      expect(tooltip()).toBeNull();
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    test("在外面放開：和平常移開一樣關掉", async () => {
      await dragOut();
      await wait(5000);

      release(document.body);
      await wait(299);
      expect(shownWord()).toBe("habits");
      await wait(1);
      expect(tooltip()).toBeNull();
    });

    // 不這樣的話，瀏覽器會改選到影片、清單和整頁的字（放開後的翻譯按鈕會送出那一大段）；
    // 放開了沒有還原，整個網頁就選不了字
    test.each([
      ["平常", () => document.body],
      // 瀏覽器會把全螢幕的元素設成可以選字，改 body 傳不進去
      [
        "播放器自己全螢幕",
        () => {
          const player = document.createElement("div");
          document.body.appendChild(player);
          goFullscreen(player);
          return player;
        },
      ],
    ])(
      "%s：在外面按著的時候說明旁邊的字不能選，放開就還原",
      async (_, prepare) => {
        const { style } = prepare();
        style.userSelect = "auto"; // 網頁自己寫的
        await rest("habits");
        enter(tooltip());
        send("pointerdown", card(), { buttons: 1 });
        expect(style.userSelect).toBe("auto");

        send("pointerleave", tooltip(), { buttons: 1 });
        expect(style.userSelect).toBe("none");
        // 拖回說明裡，又滑出去
        drag(tooltip());
        send("pointerleave", tooltip(), { buttons: 1 });
        expect(style.userSelect).toBe("none");

        release(document.body);
        expect(style.userSelect).toBe("auto");
        style.userSelect = "";
      }
    );

    // 按下在說明裡、放開在外面，瀏覽器會算成點在兩邊共同的上層。播放器自己全螢幕時那是播放器，會變成播放或暫停
    test("在外面放開的那一下不會變成點到播放器，之後的點擊照常", async () => {
      const onClick = jest.fn();
      const player = document.createElement("div");
      document.body.appendChild(player);
      player.addEventListener("click", onClick);
      await dragOut();

      release(player);
      send("click", player);
      expect(onClick).not.toHaveBeenCalled();

      await wait(0);
      send("click", player);
      expect(onClick).toHaveBeenCalledTimes(1);
    });

    test("在字幕的字上放開：再移動就照常查那個字", async () => {
      await dragOut();
      drag(caption);
      drag(wordOf("take"));
      release(wordOf("take"));
      await wait(1000);
      expect(tooltip()).toBeNull();

      nudge(wordOf("take"));
      await wait(300);
      expect(shownWord()).toBe("take");
    });

    test("往下拖過字幕：不查經過的字，離開字幕時說明也不關", async () => {
      await dragOut();

      drag(caption);
      drag(wordOf("take"));
      await wait(1000);
      expect(shownWord()).toBe("habits");
      expect(apiMicrosoftDict).toHaveBeenCalledTimes(1);

      leaveCaption("take");
      await wait(1000);
      expect(shownWord()).toBe("habits");
    });

    // 在清單裡從右往左拖著選一句、拖過頭碰到說明：以前也算「在說明裡選字」，清單和字幕的字變成不能選，
    // 瀏覽器改選說明和整個網頁，剛才選的不見了
    test("從外面拖過來的不算：旁邊的字照樣能選，拖出去就和平常移開一樣關掉", async () => {
      await rest("habits");
      send("pointerdown", caption, { buttons: 1 });
      leaveCaption("habits");
      drag(tooltip());
      send("pointerleave", tooltip(), { buttons: 1 });

      expect(document.body.style.userSelect).toBe("");
      await wait(300);
      expect(tooltip()).toBeNull();
    });

    test("在說明裡放開過之後，再從外面拖過來也不算", async () => {
      await rest("habits");
      leaveCaption("habits");
      enter(tooltip());
      send("pointerdown", card(), { buttons: 1 });
      send("pointerup", card());
      leave(tooltip());

      drag(tooltip());
      send("pointerleave", tooltip(), { buttons: 1 });

      expect(document.body.style.userSelect).toBe("");
    });

    // 右邊的清單自己有一個 WordTooltipController，不知道字幕的說明正在選字
    test("拖到清單上：清單也不查經過的字，放開之後再移動才查", async () => {
      const row = document.createElement("div");
      row.innerHTML = `<span class="kiss-subtitle-word" data-word="library">library</span>`;
      document.body.appendChild(row);
      const word = row.firstChild;
      const list = new WordTooltipController({});
      list.attachSpanListeners(row);
      await dragOut();

      drag(row);
      drag(word);
      await wait(1000);
      release(word);
      await wait(1000);
      expect(tooltip()).toBeNull();
      expect(apiMicrosoftDict).toHaveBeenCalledTimes(1);

      nudge(word);
      await wait(300);
      expect(shownWord()).toBe("library");
      list.destroy();
    });

    // 按著時跳出系統選單、切到別的視窗，網頁收不到放開：不能讓說明一直開著、之後都查不了字
    test("沒收到放開：之後滑鼠沒按著鍵動了，就當成放開了", async () => {
      await dragOut();

      send("pointermove", document.body, { buttons: 0 });
      await wait(1000);
      expect(tooltip()).toBeNull();

      await rest("time");
      expect(shownWord()).toBe("time");
    });

    test("還按著說明就沒了（換影片、關掉字幕）：監聽一起拿掉，網頁又能選字、查得了字", async () => {
      const add = jest.spyOn(window, "addEventListener");
      const remove = jest.spyOn(window, "removeEventListener");
      const count = (spy) =>
        spy.mock.calls.filter(([type]) => type.startsWith("pointer")).length;
      await dragOut();
      expect(count(add)).toBeGreaterThan(0);

      controller.destroy();

      expect(count(remove)).toBeGreaterThanOrEqual(count(add));
      expect(document.body.style.userSelect).toBe("");
      release(document.body);
      await wait(1000);
      expect(onClose).toHaveBeenCalledTimes(1);
      add.mockRestore();
      remove.mockRestore();

      await rest("time");
      expect(shownWord()).toBe("time");
    });
  });

  test("說明開著時，它講的那個字一直有底線；說明關了才拿掉", async () => {
    const underlined = () =>
      Array.from(caption.querySelectorAll(".kiss-word-hover")).map(
        (word) => word.dataset.word
      );
    await rest("habits");
    leaveCaption("habits");
    enter(tooltip());
    expect(underlined()).toEqual(["habits"]);

    leave(tooltip());
    enter(caption);
    enter(wordOf("take"));
    expect(underlined()).toEqual(["take"]);
    leaveCaption("take");
    expect(underlined()).toEqual(["habits"]);

    await wait(1000);
    expect(underlined()).toEqual([]);
  });

  describe("查得比較慢", () => {
    // 每個字的回覆由測試決定什麼時候回來
    const answers = {};
    beforeEach(() => {
      apiMicrosoftDict.mockImplementation(
        (word) =>
          new Promise((resolve, reject) => {
            answers[word] = { resolve: () => resolve(RESULT), reject };
          })
      );
    });

    test.each([
      ["查到", () => answers.habits.resolve()],
      ["查詢失敗", () => answers.habits.reject(new Error("down"))],
    ])(
      "前一個字比較晚%s：畫面還是現在停的字，前一個字照樣收進生詞本",
      async (_, answer) => {
        const added = [];
        const unsubscribe = subscribeAddWord((detail) =>
          added.push(detail.word)
        );
        await rest("habits");
        leave(wordOf("habits"));
        await rest("take");
        answers.take.resolve();
        await wait(0);
        expect(shownWord()).toBe("take");

        answer();
        await wait(0);

        expect(shownWord()).toBe("take");
        expect(added).toEqual(["take", "habits"]);
        unsubscribe();
      }
    );

    test("還在查就移開了：結果回來不會再把說明打開", async () => {
      await rest("habits");
      leaveCaption("habits");
      await wait(1000);
      expect(tooltip()).toBeNull();

      answers.habits.resolve();
      await wait(0);

      expect(tooltip()).toBeNull();
    });
  });

  // 譯文回來、換下一句時整句字幕重畫：原來那個字的節點直接拿掉，瀏覽器不會再送「滑鼠離開」
  describe("說明開著時字幕重畫", () => {
    const underlined = () =>
      Array.from(caption.querySelectorAll(".kiss-word-hover"));

    // 譯文比較長、折成兩行時，字幕往上長一行：原文離開了滑鼠底下，說明不移開會蓋住字
    test("還是同一句：說明留著，跟到換上的那個字，不蓋住變高的字幕，也不重查", async () => {
      await rest("habits");

      showCaption("good habits take time", { top: 676 });
      controller.handleWordsReplaced({ isSameLine: true });
      await wait(5000);

      expect(shownWord()).toBe("habits");
      expect(tooltip().style.bottom).toBe(`${VIEW.height - 676}px`);
      expect(underlined()).toEqual([wordOf("habits")]);
      expect(apiMicrosoftDict).toHaveBeenCalledTimes(1);

      leaveCaption("habits");
      await wait(1000);
      expect(tooltip()).toBeNull();
    });

    test("字幕長到上方放不下說明：改放下方", async () => {
      showCaption("good habits take time", { top: 300 });
      await rest("habits");
      expect(tooltip().dataset.side).toBe("above");

      showCaption("good habits take time", { top: 200 });
      controller.handleWordsReplaced({ isSameLine: true });

      expect(tooltip().dataset.side).toBe("below");
      expect(tooltip().style.top).toBe("250px");
      expect(tooltip().style.bottom).toBe("");
    });

    test("同一句有兩個一樣的字：跟到原來停的那一個", async () => {
      showCaption("the cat and the dog");
      const second = () => caption.querySelectorAll('[data-word="the"]')[1];
      enter(second());
      await wait(300);

      showCaption("the cat and the dog", { top: 676 });
      controller.handleWordsReplaced({ isSameLine: true });

      expect(underlined()).toEqual([second()]);
    });

    // 只看譯文時，譯文還沒回來先放原文；譯文一到原文就整行換掉
    test("同一句但那個字不在了：說明留到滑鼠離開字幕", async () => {
      await rest("habits");

      showCaption("譯文", { top: 676 });
      controller.handleWordsReplaced({ isSameLine: true });
      await wait(5000);
      expect(shownWord()).toBe("habits");
      expect(tooltip().style.bottom).toBe(`${VIEW.height - 676}px`);

      leave(caption);
      await wait(1000);
      expect(tooltip()).toBeNull();
    });

    test("換了一句：關掉", async () => {
      await rest("habits");

      showCaption("bad habits take time");
      controller.handleWordsReplaced();
      await wait(1000);

      expect(tooltip()).toBeNull();
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    test("換了一句、滑鼠在說明裡：留到移出來", async () => {
      await rest("habits");
      leaveCaption("habits");
      enter(tooltip());

      showCaption("see you");
      controller.handleWordsReplaced();
      await wait(1000);
      expect(shownWord()).toBe("habits");

      leave(tooltip());
      enter(caption);
      await wait(1000);
      expect(tooltip()).toBeNull();
    });

    // 譯文剛好在等的那 0.3 秒回來：節點換掉了，滑鼠沒動，底下還是同一個字
    test("還沒查就重畫了，底下還是同一個字：照原來的時間查，只查一次", async () => {
      enter(wordOf("habits"));
      await wait(200);

      showCaption("good habits take time");
      controller.handleWordsReplaced({ isSameLine: true });
      document.elementFromPoint = () => wordOf("habits");
      slideUnderMouse(wordOf("habits"));
      await wait(100);

      expect(shownWord()).toBe("habits");
      expect(underlined()).toEqual([wordOf("habits")]);
      await wait(5000);
      expect(apiMicrosoftDict).toHaveBeenCalledTimes(1);
    });

    test("還沒查就重畫了，底下換成別的字：不查", async () => {
      enter(wordOf("habits"));

      showCaption("good habits take time", { top: 676 });
      controller.handleWordsReplaced({ isSameLine: true });
      document.elementFromPoint = () => wordOf("take");
      slideUnderMouse(wordOf("take"));
      await wait(5000);

      expect(apiMicrosoftDict).not.toHaveBeenCalled();
    });

    test("還沒查就重畫了，接著滑鼠離開字幕：不查", async () => {
      enter(wordOf("habits"));

      showCaption("good habits take time");
      controller.handleWordsReplaced({ isSameLine: true });
      document.elementFromPoint = () => wordOf("habits");
      leave(caption);
      await wait(5000);

      expect(apiMicrosoftDict).not.toHaveBeenCalled();
    });

    test("還沒查就重畫了：不拿已經不在畫面上的字去查", async () => {
      enter(wordOf("habits"));
      showCaption("see you");
      controller.handleWordsReplaced();
      await wait(1000);

      expect(apiMicrosoftDict).not.toHaveBeenCalled();
      expect(tooltip()).toBeNull();
    });
  });

  test("清單捲動時收掉；滑鼠在說明裡看的留著", async () => {
    await rest("habits");
    controller.closeUnlessReading();
    expect(tooltip()).toBeNull();

    leaveCaption("habits");
    await rest("habits");
    leaveCaption("habits");
    enter(tooltip());
    controller.closeUnlessReading();
    expect(shownWord()).toBe("habits");
  });

  describe("位置", () => {
    const side = () => tooltip().dataset.side;
    const px = (value) => parseFloat(value);

    test("在字幕上方、對準單字，貼著字幕框，滑鼠移過去中間沒有空隙", async () => {
      await rest("habits");

      expect(side()).toBe("above");
      // 說明的底邊就是字幕框的頂邊（700）；看起來的間隔是說明自己透明的邊
      expect(VIEW.height - px(tooltip().style.bottom)).toBe(700);
      // habits 的中間是 390，說明寬 320
      expect(px(tooltip().style.left)).toBe(390 - 160);
      expect(px(card().style.maxHeight)).toBe(400);
    });

    test.each([
      ["左邊", 0, 8],
      ["右邊", VIEW.width - 60, VIEW.width - 8 - 320],
    ])("單字靠近視窗%s：說明收在視窗內", async (_, left, expected) => {
      showCaption("hi", { left });
      await rest("hi");

      expect(px(tooltip().style.left)).toBe(expected);
    });

    test("字幕被拖到最上面、上方放不下：放在字幕下方", async () => {
      showCaption("good habits", { top: 40 });
      await rest("habits");

      expect(side()).toBe("below");
      expect(px(tooltip().style.top)).toBe(90);
      expect(tooltip().style.bottom).toBe("");
    });

    test("上下都不夠高：放在比較空的那一邊，高度不超過視窗，剩下的在裡面捲", async () => {
      Object.defineProperty(document.documentElement, "clientHeight", {
        value: 400,
        configurable: true,
      });
      showCaption("good habits", { top: 200 });
      await rest("habits");

      expect(side()).toBe("above");
      // 上方 200，扣掉離視窗頂端的 8 與間隔 6
      expect(px(card().style.maxHeight)).toBe(186);
    });

    test("清單裡的單字：放在清單旁邊、和單字同高，不蓋住前後的句子", async () => {
      controller = createController({ besideArea: true });
      showCaption("good habits", { left: 600, top: 300 });
      setRect(caption, 600, 100, 380, 600);
      jest
        .spyOn(HTMLElement.prototype, "offsetHeight", "get")
        .mockReturnValue(200);
      await rest("habits");

      expect(side()).toBe("left");
      expect(px(tooltip().style.left)).toBe(600 - 320);
      // habits 的中間是 315
      expect(px(tooltip().style.top)).toBe(315 - 100);
    });

    test("清單旁邊放不下（視窗很窄，清單和影片一樣寬）：放在單字上方或下方", async () => {
      controller = createController({ besideArea: true });
      showCaption("good habits", { left: 20, top: 500 });
      setRect(caption, 10, 100, 980, 600);
      await rest("habits");

      expect(side()).toBe("above");
      expect(VIEW.height - px(tooltip().style.bottom)).toBe(505);
    });
  });

  describe("掛在哪裡", () => {
    test("平常、整個網頁全螢幕（YouTube 就是這樣）：掛在 body", async () => {
      goFullscreen(document.documentElement);
      await rest("habits");

      expect(tooltip().parentElement).toBe(document.body);
    });

    // 嵌在別的網站裡的播放器：全螢幕的是播放器自己，掛在 body 會被它蓋住
    test("只有播放器全螢幕：掛在播放器裡面才看得到", async () => {
      const player = document.createElement("div");
      document.body.appendChild(player);
      goFullscreen(player);
      await rest("habits");

      expect(tooltip().parentElement).toBe(player);
    });

    test("整頁翻譯不會把說明當成原文送出去", async () => {
      await rest("habits");

      expect(tooltip().classList.contains("notranslate")).toBe(true);
    });
  });

  describe("在說明裡面操作，不會動到播放器和網頁", () => {
    test.each(["click", "dblclick"])("%s 不往外傳", async (type) => {
      const outside = jest.fn();
      document.body.addEventListener(type, outside);
      await rest("habits");

      card().dispatchEvent(new MouseEvent(type, { bubbles: true }));

      expect(outside).not.toHaveBeenCalled();
      document.body.removeEventListener(type, outside);
    });

    const wheel = (target, init) => {
      const event = new WheelEvent("wheel", {
        bubbles: true,
        cancelable: true,
        ...init,
      });
      target.dispatchEvent(event);
      return event;
    };
    // 內容高 500、看得到 300，現在捲到 scrollTop
    const setScroll = (scrollTop, scrollHeight = 500) => {
      const body = tooltip().querySelector(".kiss-word-tooltip-body");
      Object.defineProperties(body, {
        scrollHeight: { value: scrollHeight, configurable: true },
        clientHeight: { value: 300, configurable: true },
        scrollTop: { value: scrollTop, configurable: true },
      });
      return body;
    };

    test.each([
      ["還能往下捲", 0, 100, false],
      ["還能往上捲", 200, -100, false],
      ["捲到底了還往下", 200, 100, true],
      ["在最上面還往上", 0, -100, true],
    ])("滾輪：%s", async (_, scrollTop, deltaY, blocked) => {
      const outside = jest.fn();
      document.body.addEventListener("wheel", outside);
      await rest("habits");

      const event = wheel(setScroll(scrollTop), { deltaY });

      expect(event.defaultPrevented).toBe(blocked);
      expect(outside).not.toHaveBeenCalled();
      document.body.removeEventListener("wheel", outside);
    });

    test("內容不用捲、或滾輪轉在標題上：網頁也不會跟著捲", async () => {
      await rest("habits");

      expect(wheel(setScroll(0, 300), { deltaY: 100 }).defaultPrevented).toBe(
        true
      );
      setScroll(0);
      const header = tooltip().querySelector(".kiss-word-tooltip-header");
      expect(wheel(header, { deltaY: 100 }).defaultPrevented).toBe(true);
    });

    test("Ctrl＋滾輪照常縮放網頁", async () => {
      await rest("habits");

      const event = wheel(setScroll(200), { deltaY: 100, ctrlKey: true });

      expect(event.defaultPrevented).toBe(false);
    });
  });
});
