import * as svgModule from "./svg";
import { createLoadingSVG } from "./svg";

const SVG_NS = "http://www.w3.org/2000/svg";
const REDUCE_QUERY = "(prefers-reduced-motion: reduce)";

// jsdom 16 沒有 Element.prototype.animate 與 window.matchMedia，
// 測試會暫時塞假的進去，結束後一定要還原，避免影響其他測試檔
const hadAnimate = Object.prototype.hasOwnProperty.call(
  Element.prototype,
  "animate"
);
const realAnimate = Element.prototype.animate;
const hadMatchMedia = Object.prototype.hasOwnProperty.call(
  window,
  "matchMedia"
);
const realMatchMedia = window.matchMedia;

// 假的 Element.animate：記下每次呼叫的目標、關鍵影格與選項，並回傳可操作的假 Animation
function stubAnimate() {
  const calls = [];
  Element.prototype.animate = jest.fn(function (keyframes, options) {
    const animation = {
      onfinish: null,
      play: jest.fn(),
      cancel: jest.fn(),
      effect: { updateTiming: jest.fn() },
    };
    calls.push({ target: this, keyframes, options, animation });
    return animation;
  });
  return calls;
}

function mockMatchMedia(reduce) {
  window.matchMedia = jest.fn((query) => ({
    matches: query === REDUCE_QUERY ? reduce : false,
    media: query,
  }));
}

const circlesOf = (svg) =>
  Array.from(svg.getElementsByTagNameNS(SVG_NS, "circle"));

afterEach(() => {
  if (hadAnimate) {
    Element.prototype.animate = realAnimate;
  } else {
    delete Element.prototype.animate;
  }
  if (hadMatchMedia) {
    window.matchMedia = realMatchMedia;
  } else {
    delete window.matchMedia;
  }
  document.body.innerHTML = "";
});

describe("createLoadingSVG 載入中三個點", () => {
  test("結構不變：viewBox、三個品牌色圓點，且完全沒有 SMIL 動畫元素", () => {
    const svg = createLoadingSVG();

    expect(svg.namespaceURI).toBe(SVG_NS);
    expect(svg.getAttribute("viewBox")).toBe("-20 0 100 100");

    const circles = circlesOf(svg);
    expect(circles).toHaveLength(3);
    expect(circles.map((c) => c.getAttribute("cx"))).toEqual(["6", "30", "54"]);
    circles.forEach((c) => expect(c.getAttribute("fill")).toBe("#0891B2"));

    // SMIL 會觸發 Blink 斷言讓分頁當掉，一個都不能留
    for (const tag of ["animate", "animateTransform", "animateMotion", "set"]) {
      expect(svg.getElementsByTagNameNS(SVG_NS, tag)).toHaveLength(0);
    }
    // 也不靠每個 SVG 各塞一份 <style>（在 HTML 文件裡等於全頁樣式表）
    expect(svg.getElementsByTagNameNS(SVG_NS, "style")).toHaveLength(0);
  });

  test("對螢幕閱讀器隱藏：aria-hidden=true、focusable=false", () => {
    const svg = createLoadingSVG();
    expect(svg.getAttribute("aria-hidden")).toBe("true");
    expect(svg.getAttribute("focusable")).toBe("false");
  });

  test("環境沒有 Element.animate（例如 jsdom）時不會出錯，三點靜止顯示", () => {
    expect(typeof Element.prototype.animate).toBe("undefined");
    let svg;
    expect(() => {
      svg = createLoadingSVG();
    }).not.toThrow();
    expect(circlesOf(svg)).toHaveLength(3);
  });

  test("有 Element.animate 時，每個圓點各動一次：振幅 15/10/5、延遲 100/200/300 ms", () => {
    const calls = stubAnimate();
    const svg = createLoadingSVG();
    const circles = circlesOf(svg);

    expect(calls).toHaveLength(3);
    const expected = [
      { amp: 15, delay: 100 },
      { amp: 10, delay: 200 },
      { amp: 5, delay: 300 },
    ];
    calls.forEach((call, i) => {
      expect(call.target).toBe(circles[i]);
      expect(call.keyframes.map((k) => k.transform)).toEqual([
        `translateY(${expected[i].amp}px)`,
        `translateY(-${expected[i].amp}px)`,
        `translateY(${expected[i].amp}px)`,
      ]);
      expect(call.options).toEqual(
        expect.objectContaining({
          duration: 1000,
          delay: expected[i].delay,
          // 兩輪之間保持在最低點，重播才不會閃回中線
          fill: "both",
        })
      );
      // 不可用 Infinity：無限動畫會讓已移除的節點一直被時間軸抓著、整頁持續重繪
      expect(Number.isFinite(call.options.iterations)).toBe(true);
    });
  });

  test("跑完一輪時圓點還在頁面上，就把延遲歸零再跑下一輪", () => {
    const calls = stubAnimate();
    const svg = createLoadingSVG();
    document.body.appendChild(svg);

    expect(calls).toHaveLength(3);
    calls.forEach(({ animation }) => {
      expect(typeof animation.onfinish).toBe("function");
      animation.onfinish();
      expect(animation.effect.updateTiming).toHaveBeenCalledWith({ delay: 0 });
      expect(animation.play).toHaveBeenCalledTimes(1);
      expect(animation.cancel).not.toHaveBeenCalled();
    });
  });

  test("跑完一輪時圓點已被移除，就停下來不再重播，並取消動畫讓圓點回到中線", () => {
    const calls = stubAnimate();
    const svg = createLoadingSVG();
    document.body.appendChild(svg);
    svg.remove();

    expect(calls).toHaveLength(3);
    calls.forEach(({ animation }) => {
      animation.onfinish();
      expect(animation.play).not.toHaveBeenCalled();
      // 不取消的話 fill: "both" 會把圓點定在最低點；之後若又被接回頁面，
      // 三個點會停成高低不齊的樣子，取消後則和「減少動態效果」一樣整齊靜止
      expect(animation.cancel).toHaveBeenCalledTimes(1);
    });
  });

  test("在 Shadow DOM 裡（例如 Kobo）也算在頁面上，會繼續跑", () => {
    const calls = stubAnimate();
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = host.attachShadow({ mode: "open" });
    root.appendChild(createLoadingSVG());

    expect(calls).toHaveLength(3);
    calls.forEach(({ animation }) => {
      animation.onfinish();
      expect(animation.play).toHaveBeenCalledTimes(1);
    });
  });

  test("使用者開啟「減少動態效果」時不呼叫 animate，三點靜止", () => {
    const calls = stubAnimate();
    mockMatchMedia(true);

    const svg = createLoadingSVG();

    expect(window.matchMedia).toHaveBeenCalledWith(REDUCE_QUERY);
    expect(calls).toHaveLength(0);
    expect(circlesOf(svg)).toHaveLength(3);
  });

  test("沒有開啟「減少動態效果」時照常動", () => {
    const calls = stubAnimate();
    mockMatchMedia(false);

    createLoadingSVG();

    expect(calls).toHaveLength(3);
  });

  test("matchMedia 丟錯時不會壞掉，當成沒有偏好照常動", () => {
    const calls = stubAnimate();
    window.matchMedia = jest.fn(() => {
      throw new Error("boom");
    });

    expect(() => createLoadingSVG()).not.toThrow();
    expect(calls).toHaveLength(3);
  });
});

describe("svg.js 匯出", () => {
  test("不再匯出沒人使用、內含 SMIL 的 loadingSvg 字串", () => {
    expect("loadingSvg" in svgModule).toBe(false);
  });
});
