import { act } from "react";
import { createRoot } from "react-dom/client";
import PopupPane from "./PopupPane";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

function render(ui) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  // eslint-disable-next-line testing-library/no-unnecessary-act
  act(() => root.render(ui));
  return {
    query: (selector) => container.querySelector(selector),
    // 會捲動的那一層（jsdom 不排版，看樣式）
    scroller: () =>
      [...container.querySelectorAll("div")].find(
        (el) => getComputedStyle(el).overflowY === "auto"
      ),
    unmount: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}

// 實際放不放得下、按不按得到由 e2e 第 24 組驗；這裡守住「誰會捲動、誰固定」
describe("PopupPane", () => {
  test("只有內容會捲動，頁尾固定在外面", () => {
    const view = render(
      <PopupPane footer={<button id="setting" />}>
        <input id="content" />
      </PopupPane>
    );

    expect(view.scroller().contains(view.query("#content"))).toBe(true);
    expect(view.scroller().contains(view.query("#setting"))).toBe(false);
    // 面板放不下時縮的是內容，頁尾維持原本的高度
    const footer = view.query("#setting").parentElement;
    expect(getComputedStyle(footer).flexShrink).toBe("0");
    view.unmount();
  });

  test("捲動區不當定位的起點：下拉選單與說明泡泡才不會被它切掉", () => {
    const view = render(<PopupPane>content</PopupPane>);
    const style = getComputedStyle(view.scroller());

    expect(["", "static"]).toContain(style.position);
    expect(["", "none"]).toContain(style.transform);
    view.unmount();
  });

  test("沒有頁尾時不留空白的一列（文字翻譯分頁、載入中）", () => {
    const view = render(<PopupPane>content</PopupPane>);

    expect(view.scroller().parentElement.children).toHaveLength(1);
    view.unmount();
  });
});
