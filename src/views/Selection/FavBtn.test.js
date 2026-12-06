import { act } from "react";
import { createRoot } from "react-dom/client";
import FavBtn from "./FavBtn";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const mockToggleFav = jest.fn();
let mockFavWords = {};

jest.mock("../../hooks/FavWords", () => ({
  useFavWords: () => ({ favWords: mockFavWords, toggleFav: mockToggleFav }),
}));

jest.mock("../../hooks/I18n", () => {
  const { I18N } = jest.requireActual("../../config/i18n");
  return {
    useI18n:
      () =>
      (key, defaultText = "") =>
        I18N[key]?.zh_TW ?? defaultText,
  };
});

const render = (word = "apple") => {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(<FavBtn word={word} title="收藏" />);
  });
  return { container, root };
};

describe("FavBtn", () => {
  beforeEach(() => {
    mockFavWords = {};
    document.body.innerHTML = "";
  });

  it("還沒收藏：aria-pressed=false，提示「收藏」", () => {
    const { container, root } = render();
    const button = container.querySelector("button");
    expect(button.getAttribute("aria-pressed")).toBe("false");
    expect(button.getAttribute("aria-label")).toBe("收藏");
    act(() => {
      button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(mockToggleFav).toHaveBeenCalledWith("apple");
    act(() => root.unmount());
  });

  it("已收藏：aria-pressed=true，提示可以再按一次取消，用主題色", () => {
    mockFavWords = { apple: { createdAt: 1 } };
    const { container, root } = render();
    const button = container.querySelector("button");
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect(button.getAttribute("aria-label")).toBe(
      "已收藏（再按一次取消收藏）"
    );
    expect(button.className).toContain("MuiIconButton-colorPrimary");
    act(() => root.unmount());
  });

  // favWords[word] 會讀到物件原型上的東西：constructor、toString 這類字不能因此顯示成已收藏
  it.each(["constructor", "toString", "__proto__"])(
    "沒收藏過的「%s」顯示為未收藏",
    (word) => {
      const { container, root } = render(word);
      const button = container.querySelector("button");
      expect(button.getAttribute("aria-pressed")).toBe("false");
      expect(button.getAttribute("aria-label")).toBe("收藏");
      act(() => root.unmount());
    }
  );

  it("收藏過的「constructor」顯示為已收藏", () => {
    mockFavWords = { constructor: { createdAt: 1 } };
    const { container, root } = render("constructor");
    expect(container.querySelector("button").getAttribute("aria-pressed")).toBe(
      "true"
    );
    act(() => root.unmount());
  });
});
