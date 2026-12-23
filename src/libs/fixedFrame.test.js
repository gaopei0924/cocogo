import { coverViewport, measureFrame } from "./fixedFrame";

// jsdom 不排版：fixed 的元素實際畫在哪裡、多大，由測試決定
const fixedElement = (rect, offsetWidth = rect.width) => {
  const el = document.createElement("div");
  Object.defineProperty(el, "offsetWidth", { value: offsetWidth });
  el.getBoundingClientRect = () => rect;
  return el;
};

describe("measureFrame", () => {
  test("一般的網頁：1 倍，從視窗左上角算起；寬度的小數不算放大", () => {
    const el = fixedElement(
      { left: 60.3, top: 100, width: 360.4, height: 391 },
      360
    );
    Object.assign(el.style, { left: "60px", top: "100px" });

    expect(measureFrame(el)).toEqual({ scale: 1, x: 0, y: 0 });
  });

  test("body 有 transform：捲動了 500px，fixed 的元素也跟著往上跑", () => {
    const el = fixedElement({ left: 60, top: -400, width: 360, height: 391 });
    Object.assign(el.style, { left: "60px", top: "100px" });

    expect(measureFrame(el)).toEqual({ scale: 1, x: 0, y: -500 });
  });

  test("還沒畫出來：當成一般的網頁", () => {
    const el = fixedElement({ left: 0, top: 0, width: 0, height: 0 });

    expect(measureFrame(el)).toEqual({ scale: 1, x: 0, y: 0 });
  });
});

describe("coverViewport", () => {
  const { innerWidth: width, innerHeight: height } = window;

  test("一般的網頁：不動它", () => {
    const layer = fixedElement({ left: 0, top: 0, width, height });

    coverViewport(layer);

    expect(layer.style.length).toBe(0);
  });

  test.each([
    ["捲動之後", -500, "500px"],
    ["還在最上面，外層卻有整張網頁那麼高", 0, "0px"],
  ])("body 有 transform，%s：擺回視窗上", (_, top, expected) => {
    const layer = fixedElement({ left: 0, top, width, height: 5000 });

    coverViewport(layer);

    const { left, top: styled, width: w, height: h, transform } = layer.style;
    expect([left, styled, w, h]).toEqual(["0px", expected, "100vw", "100vh"]);
    expect(transform).toBeFalsy();
  });

  test("網頁把整頁放大 1.25 倍：外層縮回來，裡面才能照視窗的座標擺", () => {
    const layer = fixedElement(
      { left: 0, top: -500, width: 1280, height: 1000 },
      1024
    );

    coverViewport(layer);

    expect(layer.style.top).toBe("400px"); // 500 / 1.25
    expect(layer.style.transform).toBe("scale(0.8)");
    expect(layer.style.transformOrigin).toBe("0 0");
  });
});
