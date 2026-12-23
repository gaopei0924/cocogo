import { act } from "react";
import { createRoot } from "react-dom/client";
import { ThemeProvider, createTheme } from "@mui/material/styles";
import { dictHandlers } from "./DictHandler";
import { OPT_DICT_BING, OPT_DICT_YOUDAO } from "../../config";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("../../apis", () => ({
  apiMicrosoftDict: jest.fn(),
  apiYoudaoDict: jest.fn(),
}));

// 發音按鈕換成看得到參數的替身：有道的英音、美音要用瀏覽器內建的語音，不再連到百度
jest.mock("./AudioBtn", () => {
  const { createElement } = require("react");
  return {
    AudioBtn: () => null,
    BrowserTtsBtn: ({ text, lang }) =>
      createElement("span", { "data-tts-lang": lang, "data-tts-text": text }),
  };
});

jest.mock("../../hooks/I18n", () => {
  const { I18N } = jest.requireActual("../../config/i18n");
  return {
    useI18n:
      () =>
      (key, defaultText = "") =>
        I18N[key]?.zh_TW ?? defaultText,
  };
});

// 用跟擴充功能相同的主色，確認高亮跟著主題走
const theme = createTheme({
  palette: { mode: "light", primary: { main: "#0E7490" } },
});

function render(node) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(<ThemeProvider theme={theme}>{node}</ThemeProvider>);
  });
  return { container, root };
}

const findByText = (container, text) =>
  [...container.querySelectorAll("span")].find(
    (el) => el.textContent === text && el.children.length === 0
  );

describe("詞典例句", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  test("必應：查詢字的高亮改用主題主色，標題用繁中", () => {
    const data = {
      word: "run",
      trs: [{ pos: "v.", def: "跑" }],
      ecs: [{ pos: "v.", lis: ["跑步"] }],
      sentences: [{ eng: "I run every day", chs: "我每天跑步" }],
    };
    const { container, root } = render(
      dictHandlers[OPT_DICT_BING].uiTrans(data)
    );

    const word = findByText(container, "run");
    expect(word).toBeTruthy();
    expect(window.getComputedStyle(word).color).toBe("rgb(14, 116, 144)");
    expect(container.innerHTML).not.toMatch(/#1e88e5|rgb\(30, 136, 229\)/i);
    expect(container.textContent).toContain("英漢雙解");
    expect(container.textContent).toContain("例句");
    expect(container.textContent).not.toContain("英汉双解");
    act(() => root.unmount());
  });

  test("有道：查詢字的高亮同樣改用主題主色", () => {
    const data = {
      ec: {
        word: { "return-phrase": "run", trs: [{ pos: "v.", tran: "跑" }] },
      },
      blng_sents_part: {
        "sentence-pair": [
          { sentence: "We run fast", "sentence-translation": "我們跑得快" },
        ],
      },
    };
    const { container, root } = render(
      dictHandlers[OPT_DICT_YOUDAO].uiTrans(data)
    );

    const word = findByText(container, "run");
    expect(word).toBeTruthy();
    expect(window.getComputedStyle(word).color).toBe("rgb(14, 116, 144)");
    expect(container.textContent).toContain("例句");
    act(() => root.unmount());
  });

  // 中文沒有斜體字形，瀏覽器只會硬把字壓斜，小字讀起來很吃力
  test.each([
    [
      "必應",
      OPT_DICT_BING,
      { word: "run", sentences: [{ eng: "I run.", chs: "我每天跑步" }] },
    ],
    [
      "有道",
      OPT_DICT_YOUDAO,
      {
        ec: { word: { "return-phrase": "run" } },
        blng_sents_part: {
          "sentence-pair": [
            { sentence: "I run.", "sentence-translation": "我每天跑步" },
          ],
        },
      },
    ],
  ])("%s：中文例句不用斜體", (_, dict, data) => {
    const { container, root } = render(dictHandlers[dict].uiTrans(data));

    const chinese = [...container.querySelectorAll("div")].find(
      (el) => el.textContent === "我每天跑步"
    );
    expect(chinese).toBeTruthy();
    expect(window.getComputedStyle(chinese).fontStyle).not.toBe("italic");
    act(() => root.unmount());
  });

  test("有道：英音、美音用瀏覽器內建的語音，不把單字送到百度", () => {
    const data = {
      ec: {
        word: {
          "return-phrase": "harbor",
          ukphone: "ˈhɑːbə",
          usphone: "ˈhɑrbər",
        },
      },
    };
    const { root } = render(dictHandlers[OPT_DICT_YOUDAO].uiAudio(data));

    // 容器掛在 document.body 底下，直接查整份文件
    const voices = [...document.querySelectorAll("[data-tts-lang]")].map(
      (el) => [el.dataset.ttsLang, el.dataset.ttsText]
    );
    expect(voices).toEqual([
      ["en-GB", "harbor"],
      ["en-US", "harbor"],
    ]);
    expect(document.body.innerHTML).not.toMatch(/baidu|gettts/i);
    act(() => root.unmount());
  });
});
