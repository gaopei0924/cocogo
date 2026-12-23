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

const render = (word = "apple", props = {}) => {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(<FavBtn word={word} title="收藏" {...props} />);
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

  // 同一個字的幾種寫法：句首的大寫、字典還原之前與之後
  describe("同一個字", () => {
    const pressed = (container) =>
      container.querySelector("button").getAttribute("aria-pressed");
    const press = (container) =>
      act(() => {
        container
          .querySelector("button")
          .dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });

    it("不分大小寫：收藏過句首的 Harbor，句中的 harbor 也是已收藏，按下去拿掉的是清單裡那一筆", () => {
      mockFavWords = { Harbor: { createdAt: 1 }, harbors: { createdAt: 2 } };
      const { container, root } = render("harbor");
      expect(pressed(container)).toBe("true");
      press(container);
      expect(mockToggleFav.mock.calls).toEqual([["Harbor"]]);
      act(() => root.unmount());
    });

    it("收藏的是選到的字形（habits）：字典還原成 habit 之後仍然是已收藏", () => {
      mockFavWords = { habits: { createdAt: 1 } };
      const { container, root } = render("habit", { alias: "habits" });
      expect(pressed(container)).toBe("true");
      press(container);
      expect(mockToggleFav.mock.calls).toEqual([["habits"]]);
      act(() => root.unmount());
    });

    it("兩種都在清單裡（以前重複收的）：按一次就都拿掉", () => {
      mockFavWords = { habit: { createdAt: 1 }, habits: { createdAt: 2 } };
      const { container, root } = render("habit", { alias: "habits" });
      press(container);
      expect(mockToggleFav.mock.calls).toEqual([["habit"], ["habits"]]);
      act(() => root.unmount());
    });

    it("都沒收藏過：收的是 word，不是選到的字形", () => {
      const { container, root } = render("habit", { alias: "habits" });
      expect(pressed(container)).toBe("false");
      press(container);
      expect(mockToggleFav.mock.calls).toEqual([["habit"]]);
      act(() => root.unmount());
    });
  });

  it("收藏過的「constructor」顯示為已收藏", () => {
    mockFavWords = { constructor: { createdAt: 1 } };
    const { container, root } = render("constructor");
    expect(container.querySelector("button").getAttribute("aria-pressed")).toBe(
      "true"
    );
    act(() => root.unmount());
  });
});
