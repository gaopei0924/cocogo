import { act } from "react";
import { createRoot } from "react-dom/client";
import Logo from "./index";
import { BRAND_NAME } from "../../config/brand";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

function renderImg(element) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => root.render(element));
  const img = container.querySelector("img");
  act(() => root.unmount());
  container.remove();
  return img;
}

describe("Logo", () => {
  test("is named after the brand by default instead of the English word Logo", () => {
    expect(renderImg(<Logo />).getAttribute("alt")).toBe(BRAND_NAME);
  });

  test("can be marked decorative with an empty alt", () => {
    expect(renderImg(<Logo alt="" />).getAttribute("alt")).toBe("");
  });
});
