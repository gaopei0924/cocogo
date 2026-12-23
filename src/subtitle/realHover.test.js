import { watchRealHover } from "./realHover";
import {
  moveMouseBy,
  moveMouseOnto,
  sendMouse,
  slideUnderMouse,
} from "./mouse.testUtils";

jest.mock("../libs/trustedEvent", () => {
  const actual = jest.requireActual("../libs/trustedEvent");
  return {
    ...actual,
    isTrustedEvent: (event) =>
      event?.mockTrusted === true || actual.isTrustedEvent(event),
  };
});

describe("滑鼠真的移過來，才算停在上面", () => {
  let element;
  let onEnter;
  let onLeave;
  let hover;

  const watch = (options = {}) => {
    hover = watchRealHover(element, { onEnter, onLeave, ...options });
  };
  const leave = () => sendMouse(element, "pointerleave");

  beforeEach(() => {
    element = document.createElement("div");
    document.body.replaceChildren(element);
    onEnter = jest.fn();
    onLeave = jest.fn();
  });

  afterEach(() => hover.stop());

  test("真的移進來：馬上算，之後在上面移動不會重複算", () => {
    watch();

    const move = moveMouseOnto(element);
    expect(onEnter).toHaveBeenCalledTimes(1);
    expect(onEnter).toHaveBeenCalledWith(move, { wasResting: false });

    moveMouseBy(element, 100);
    expect(onEnter).toHaveBeenCalledTimes(1);

    leave();
    expect(onLeave).toHaveBeenCalledTimes(1);
  });

  test("東西自己跑到滑鼠底下：不算；使用者移動滑鼠就算，而且說得出它本來就在上面", () => {
    watch();

    slideUnderMouse(element);
    expect(onEnter).not.toHaveBeenCalled();

    const move = moveMouseBy(element, 9);
    expect(onEnter).toHaveBeenCalledTimes(1);
    expect(onEnter).toHaveBeenCalledWith(move, { wasResting: true });
  });

  // 手還放在滑鼠上、碰到桌子：以前動 1 px 影片就自己停住
  test("停著的滑鼠被碰了一下：來回動幾 px 都不算，離原來的地方夠遠才算", () => {
    watch();
    slideUnderMouse(element);

    [1, -2, 3, 2, -4, 8].forEach((px) => moveMouseBy(element, px));
    expect(onEnter).not.toHaveBeenCalled();

    moveMouseBy(element, 1);
    expect(onEnter).toHaveBeenCalledTimes(1);
  });

  test("自己跑過來又自己跑走：離開照樣通知，不在上面之後的移動不算", () => {
    watch();

    slideUnderMouse(element);
    leave();
    expect(onLeave).toHaveBeenCalledTimes(1);

    moveMouseBy(element, 100);
    expect(onEnter).not.toHaveBeenCalled();
  });

  test("自己跑過來過，離開之後再真的移進來：馬上算", () => {
    watch();
    slideUnderMouse(element);
    moveMouseBy(element, 1);
    leave();

    const move = moveMouseOnto(element);

    expect(onEnter).toHaveBeenCalledWith(move, { wasResting: false });
  });

  // 手指按著不動時沒有「移動」，等下去就查不了字
  test.each(["touch", "pen"])("%s 碰到就算，和以前一樣", (pointerType) => {
    watch();

    const enter = sendMouse(element, "pointerenter", { pointerType });

    expect(onEnter).toHaveBeenCalledTimes(1);
    expect(onEnter).toHaveBeenCalledWith(enter, { wasResting: false });
  });

  test("🔒 網頁腳本偽造的移動不算；之後真的動了照樣算", () => {
    watch();
    slideUnderMouse(element);

    moveMouseBy(element, 100, { trusted: false });
    expect(onEnter).not.toHaveBeenCalled();

    moveMouseBy(element, 100);
    expect(onEnter).toHaveBeenCalledTimes(1);
  });

  test("rest：已經停在上面的先不算，碰一下也不算，真的再移動才又算", () => {
    watch();
    moveMouseOnto(element);

    hover.rest();
    moveMouseBy(element, 2);
    moveMouseBy(element, -1);
    expect(onEnter).toHaveBeenCalledTimes(1);

    const move = moveMouseBy(element, 20);
    expect(onEnter).toHaveBeenCalledTimes(2);
    expect(onEnter).toHaveBeenLastCalledWith(move, { wasResting: true });
  });

  test("rest：滑鼠不在上面就什麼都不做", () => {
    watch();
    moveMouseOnto(element);
    leave();

    hover.rest();
    moveMouseBy(element, 100);

    expect(onEnter).toHaveBeenCalledTimes(1);
  });

  test("isOver：滑鼠在不在上面，自己跑過來、沒算的也是", () => {
    watch();
    expect(hover.isOver).toBe(false);

    slideUnderMouse(element);
    expect(hover.isOver).toBe(true);

    leave();
    expect(hover.isOver).toBe(false);
  });

  // 清單的外框聽的是 mouse 事件：手指點一下之後，瀏覽器會補送一組 mouseenter、mousemove，
  // 換成 pointer 事件的話，手指放開就算離開，和以前不一樣
  test("可以改聽 mouse 事件", () => {
    watch({ type: "mouse" });

    sendMouse(element, "pointerenter", { pointerType: "touch" });
    expect(onEnter).not.toHaveBeenCalled();

    moveMouseOnto(element, { kind: "mouse" });
    expect(onEnter).toHaveBeenCalledTimes(1);

    sendMouse(element, "mouseleave");
    expect(onLeave).toHaveBeenCalledTimes(1);
  });

  // 換影片、關掉字幕時要拿得乾淨，不能越積越多
  test.each([
    ["還在等滑鼠動", () => slideUnderMouse(element)],
    ["已經停在上面", () => moveMouseOnto(element)],
  ])("stop：監聽全部拿掉（%s）", (_, act) => {
    const listening = new Set();
    const add = element.addEventListener.bind(element);
    const remove = element.removeEventListener.bind(element);
    element.addEventListener = (type, ...rest) => {
      listening.add(type);
      add(type, ...rest);
    };
    element.removeEventListener = (type, ...rest) => {
      listening.delete(type);
      remove(type, ...rest);
    };
    watch();
    act();
    onEnter.mockClear();

    hover.stop();

    expect([...listening]).toEqual([]);
    moveMouseOnto(element);
    leave();
    expect(onEnter).not.toHaveBeenCalled();
    expect(onLeave).not.toHaveBeenCalled();
  });

  // 一句字幕裡有好幾個字，外面還有字幕框：每一層各自在等，滑鼠只有一隻
  describe("一層包一層", () => {
    let words;
    let onWord;
    let wordHovers;

    beforeEach(() => {
      watch();
      onWord = jest.fn();
      words = ["small", "habits"].map((word) => {
        const el = document.createElement("span");
        el.dataset.word = word;
        element.append(el);
        return el;
      });
      wordHovers = words.map((word) =>
        watchRealHover(word, {
          onEnter: (_event, info) => onWord(word.dataset.word, info),
          onLeave: () => {},
        })
      );
    });

    const slideAllUnderMouse = () => {
      slideUnderMouse(element);
      sendMouse(words[0], "pointerenter");
    };
    // 從第一個字滑到旁邊的字
    const crossToNextWord = (px) => {
      const next = { movementX: px };
      moveMouseBy(document.body, px); // 滑鼠到了新的位置，瀏覽器接著送離開與進來
      sendMouse(words[0], "pointerleave");
      sendMouse(words[1], "pointerenter");
      sendMouse(words[1], "pointermove", next);
    };

    test("手抖剛好滑到旁邊的字：外面和裡面都不算", () => {
      slideAllUnderMouse();

      crossToNextWord(3);

      expect(onWord).not.toHaveBeenCalled();
      expect(onEnter).not.toHaveBeenCalled();
    });

    test("真的移到旁邊的字：兩層都算，而且都知道滑鼠本來就在上面", () => {
      slideAllUnderMouse();

      crossToNextWord(60);

      expect(onWord.mock.calls).toEqual([["habits", { wasResting: true }]]);
      expect(onEnter).toHaveBeenCalledWith(expect.anything(), {
        wasResting: true,
      });
    });

    test("外面說看完了（rest），手抖滑到旁邊的字也不算", () => {
      moveMouseOnto(element);
      moveMouseOnto(words[0]);
      onWord.mockClear();
      hover.rest();
      wordHovers[0].rest();

      crossToNextWord(3);

      expect(onWord).not.toHaveBeenCalled();
    });

    test("停著的時候整句被換掉（舊的字不會收到離開）：新的字照樣能用", () => {
      moveMouseOnto(words[0]);
      slideUnderMouse(words[1]);
      onWord.mockClear();
      words[1].remove();

      moveMouseOnto(words[0]);

      expect(onWord.mock.calls).toEqual([["small", { wasResting: false }]]);
    });
  });
});
