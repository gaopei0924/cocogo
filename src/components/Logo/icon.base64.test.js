import { FAVICON_BASE64 } from "./icon.base64";
import { buildBrandMarkSvg } from "./brandMarkSvg";
import { BRAND_MARK } from "../../libs/svg";

const SVG_PREFIX = "data:image/svg+xml;base64,";

const decode = (dataUri) =>
  Buffer.from(dataUri.slice(SVG_PREFIX.length), "base64").toString("utf8");

describe("Logo icon data", () => {
  test("is the Cocogo brand mark, not the old KISS favicon", () => {
    expect(FAVICON_BASE64.startsWith(SVG_PREFIX)).toBe(true);
    expect(FAVICON_BASE64).not.toMatch(/^data:image\/x-icon/);
    expect(decode(FAVICON_BASE64)).toBe(buildBrandMarkSvg());
  });

  test("is small enough to inline everywhere", () => {
    expect(FAVICON_BASE64.length).toBeLessThan(2000);
  });
});

describe("buildBrandMarkSvg", () => {
  const parse = (svg) =>
    new DOMParser().parseFromString(svg, "image/svg+xml").documentElement;

  test("draws the BRAND_MARK geometry in the active brand colour", () => {
    const svg = parse(buildBrandMarkSvg());
    const [background, lineTop, lineBottom] = [...svg.querySelectorAll("rect")];

    expect(svg.getAttribute("viewBox")).toBe(BRAND_MARK.viewBox);
    expect(background.getAttribute("fill")).toBe(BRAND_MARK.colorActive);
    expect(background.getAttribute("rx")).toBe(String(BRAND_MARK.background.rx));
    expect(lineTop.getAttribute("width")).toBe(String(BRAND_MARK.lineTop.width));
    expect(lineBottom.getAttribute("fill-opacity")).toBe(
      String(BRAND_MARK.lineBottomOpacity)
    );
  });

  test("can draw the idle (grey) variant", () => {
    const svg = parse(buildBrandMarkSvg({ active: false }));
    expect(svg.querySelector("rect").getAttribute("fill")).toBe(
      BRAND_MARK.colorIdle
    );
  });
});
