import { FAVICON_BASE64 } from "./icon.base64";
import { buildBrandMarkSvg } from "./brandMarkSvg";
import { BRAND_MARK, brandMarkViewBox } from "../../libs/svg";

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

  test("draws the parrot (head, face, eye, beak) in the active colours", () => {
    const svg = parse(buildBrandMarkSvg());
    const [head, face, beak] = [...svg.querySelectorAll("path")];
    const eye = svg.querySelector("circle");

    expect(svg.getAttribute("viewBox")).toBe(brandMarkViewBox(0.96));
    expect(head.getAttribute("d")).toBe(BRAND_MARK.head);
    expect(head.getAttribute("fill")).toBe(BRAND_MARK.colors.active.head);
    expect(face.getAttribute("fill")).toBe(BRAND_MARK.colors.active.face);
    expect(beak.getAttribute("d")).toBe(BRAND_MARK.beak);
    expect(beak.getAttribute("fill")).toBe(BRAND_MARK.colors.active.beak);
    expect(eye.getAttribute("r")).toBe(String(BRAND_MARK.eye.r));
    expect(eye.getAttribute("fill")).toBe(BRAND_MARK.colors.active.eye);
  });

  test("paints the beak last so it sits on top of the face", () => {
    const svg = parse(buildBrandMarkSvg());
    const order = [...svg.children].map((el) =>
      el.tagName === "circle" ? "eye" : el.getAttribute("d")
    );
    expect(order).toEqual([
      BRAND_MARK.head,
      BRAND_MARK.face,
      "eye",
      BRAND_MARK.beak,
    ]);
  });

  test("can draw the idle (grey) variant", () => {
    const svg = parse(buildBrandMarkSvg({ active: false }));
    expect(svg.querySelector("path").getAttribute("fill")).toBe(
      BRAND_MARK.colors.idle.head
    );
  });

  test("is plain ASCII so btoa can encode it", () => {
    expect(/^[\x20-\x7e]*$/.test(buildBrandMarkSvg())).toBe(true);
  });
});
