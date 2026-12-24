import { act } from "react";
import { createRoot } from "react-dom/client";
import SafeMarkdown from "./SafeMarkdown";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

// Jest 讀不了 react-markdown（只有 ESM 版），用照著它的規則畫圖片和連結的替身：
// 沒有指定元件時就畫 <img>、<a>。真正的套件由 E2E 第 30 組檢查
jest.mock("react-markdown", () => {
  const React = jest.requireActual("react");
  return function MockReactMarkdown({ children, components = {} }) {
    const [, isImage, text, url] = /(!?)\[(.*)\]\((.*)\)/.exec(children) || [];
    return React.createElement(
      "p",
      null,
      "港口 ",
      url !== undefined &&
        (isImage
          ? React.createElement(components.img || "img", {
              alt: text,
              src: url,
            })
          : React.createElement(components.a || "a", { href: url }, text))
    );
  };
});

const show = async (markdown) => {
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () => {
    root.render(<SafeMarkdown>{markdown}</SafeMarkdown>);
  });
  return container;
};

describe("SafeMarkdown", () => {
  test("圖片不載入，只顯示它的說明文字", async () => {
    const view = await show(
      "![夕陽下的港口](https://pics.example.test/pixel.png)"
    );
    expect(view.querySelector("img")).toBeNull();
    expect(view.innerHTML).not.toContain("pics.example.test");
    expect(view.textContent).toBe("港口 夕陽下的港口");
  });

  test("沒有說明文字的圖片什麼都不顯示", async () => {
    const view = await show("![](https://pics.example.test/pixel.png)");
    expect(view.innerHTML).toBe("<p>港口 </p>");
  });

  test("連結開新分頁，正在讀的網頁不會不見", async () => {
    const link = (await show("[字源](https://words.example.test/a?b=1)"))
      .firstElementChild.firstElementChild;
    expect(link.getAttribute("href")).toBe("https://words.example.test/a?b=1");
    expect(link.target).toBe("_blank");
    expect(link.rel).toBe("noopener noreferrer");
    expect(link.textContent).toBe("字源");
  });

  test("寄信的連結不開新分頁", async () => {
    const link = (await show("[寫信](mailto:help@example.test)"))
      .firstElementChild.firstElementChild;
    expect(link.getAttribute("href")).toBe("mailto:help@example.test");
    expect(link.hasAttribute("target")).toBe(false);
  });

  // eslint-disable-next-line no-script-url
  test.each(["CHANGELOG.md", "#section", "/map", "javascript:void(0)"])(
    "沒有地方可去的連結只留文字：%s",
    async (href) => {
      const view = await show(`[這一節](${href})`);
      expect(view.innerHTML).toBe("<p>港口 這一節</p>");
    }
  );
});
