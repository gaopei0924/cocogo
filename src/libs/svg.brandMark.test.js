/**
 * 介面裡的品牌標記（鸚鵡頭）：YouTube 字幕按鈕用 createLogoSVG，
 * Popup、劃詞翻譯框用 Logo 元件（components/Logo/brandMarkSvg.js）。兩者都讀 config/brandMark.json。
 */
import {
  BRAND_MARK,
  brandMarkShapes,
  brandMarkViewBox,
  createLogoSVG,
} from "./svg";

describe("brandMarkViewBox", () => {
  test("fill=1 時貼齊鸚鵡的外框（取較長的一邊，置中）", () => {
    const [x, y, side, side2] = brandMarkViewBox(1).split(" ").map(Number);
    const { bounds } = BRAND_MARK;
    expect(side).toBe(Math.max(bounds.width, bounds.height));
    expect(side2).toBe(side);
    expect(x).toBe(bounds.x);
    expect(y + side / 2).toBeCloseTo(bounds.y + bounds.height / 2, 1);
  });

  test("fill 越小，四周留白越多", () => {
    const side = (fill) => Number(brandMarkViewBox(fill).split(" ")[2]);
    expect(side(0.8)).toBeGreaterThan(side(0.96));
    expect(side(0.8)).toBeCloseTo(BRAND_MARK.bounds.width / 0.8, 1);
  });
});

describe("brandMarkShapes", () => {
  test("頭、臉、眼睛、嘴依序畫，翻譯中用彩色", () => {
    const shapes = brandMarkShapes(true);
    expect(shapes.map(({ tag }) => tag)).toEqual([
      "path",
      "path",
      "circle",
      "path",
    ]);
    expect(shapes.map(({ attrs }) => attrs.fill)).toEqual([
      BRAND_MARK.colors.active.head,
      BRAND_MARK.colors.active.face,
      BRAND_MARK.colors.active.eye,
      BRAND_MARK.colors.active.beak,
    ]);
  });

  test("停用用灰色", () => {
    expect(brandMarkShapes(false)[0].attrs.fill).toBe(
      BRAND_MARK.colors.idle.head
    );
  });
});

describe("createLogoSVG", () => {
  test("預設是停用的灰色鸚鵡，四周留白", () => {
    const svg = createLogoSVG();
    expect(svg.getAttribute("width")).toBe("24");
    expect(svg.getAttribute("viewBox")).toBe(brandMarkViewBox(0.8));
    expect(svg.querySelectorAll("path")).toHaveLength(3);
    expect(svg.querySelector("circle")).not.toBeNull();
    expect(svg.querySelector("path").getAttribute("fill")).toBe(
      BRAND_MARK.colors.idle.head
    );
  });

  test("翻譯中是彩色", () => {
    const svg = createLogoSVG({ isSelected: true });
    const [, , beak] = svg.querySelectorAll("path");
    expect(beak.getAttribute("fill")).toBe(BRAND_MARK.colors.active.beak);
    expect(beak.getAttribute("d")).toBe(BRAND_MARK.beak);
  });

  test("可以自訂尺寸與 viewBox", () => {
    const svg = createLogoSVG({
      width: "40",
      height: "40",
      viewBox: "0 0 1024 1024",
    });
    expect(svg.getAttribute("width")).toBe("40");
    expect(svg.getAttribute("viewBox")).toBe("0 0 1024 1024");
  });

  test("是 SVG 命名空間的元素（放進 HTML 頁面才畫得出來）", () => {
    const svg = createLogoSVG();
    expect(svg.namespaceURI).toBe("http://www.w3.org/2000/svg");
    expect(svg.firstChild.namespaceURI).toBe("http://www.w3.org/2000/svg");
  });
});
