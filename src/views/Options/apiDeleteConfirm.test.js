/**
 * 刪除翻譯服務前的確認內容：沒有地方在用時維持原本那一句；有的話列出哪些地方在用、刪除後會怎樣。
 * 「刪除後會怎樣」要看使用者允不允許改用 Google，不能一律說會改用 Google 翻譯。
 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import {
  buildApiDeleteMessage,
  formatApiDeleteOutcome,
  formatApiUsageLines,
} from "./apiDeleteConfirm";
import {
  API_USAGE_AI_DICT,
  API_USAGE_GLOBAL_RULE,
  API_USAGE_INPUT,
  API_USAGE_RULES,
  API_USAGE_SUBTITLE,
  API_USAGE_SUBTITLE_CONTEXT,
  API_USAGE_SUBTITLE_SEG,
  API_USAGE_TRANBOX,
} from "../../libs/apiUsage";
import { newI18n } from "../../config";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const keyI18n = (key) => key;
const zhTW = newI18n("zh_TW");

const renderText = (node) => {
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() => root.render(node));
  const lines = [...container.querySelectorAll("span")].map(
    (span) => span.textContent
  );
  const text = container.textContent;
  act(() => root.unmount());
  return { lines, text };
};

describe("formatApiUsageLines", () => {
  test("names each place with the wording the settings page uses", () => {
    expect(
      formatApiUsageLines(
        [
          { type: API_USAGE_GLOBAL_RULE },
          { type: API_USAGE_RULES, patterns: ["a.example", "b.example"] },
          { type: API_USAGE_INPUT },
          { type: API_USAGE_SUBTITLE },
          { type: API_USAGE_SUBTITLE_SEG },
          { type: API_USAGE_SUBTITLE_CONTEXT },
          { type: API_USAGE_TRANBOX },
          { type: API_USAGE_AI_DICT },
        ],
        zhTW
      )
    ).toEqual([
      "網頁翻譯（全域規則）",
      "2 條個人規則：a.example、b.example",
      "輸入框翻譯",
      "字幕翻譯",
      "字幕翻譯：AI 智慧斷句",
      "字幕翻譯：增強智慧上下文",
      "選取文字翻譯",
      "選取文字翻譯：AI 字典使用的服務",
    ]);
  });

  test("lists at most three sites and keeps the real count", () => {
    const [line] = formatApiUsageLines(
      [
        {
          type: API_USAGE_RULES,
          patterns: ["a.example", "b.example", "c.example", "d.example"],
        },
      ],
      zhTW
    );
    expect(line).toBe("4 條個人規則：a.example、b.example、c.example…");
  });

  test("a site pattern with $& is shown as typed", () => {
    const [line] = formatApiUsageLines(
      [{ type: API_USAGE_RULES, patterns: ["$&.example"] }],
      zhTW
    );
    expect(line).toBe("1 條個人規則：$&.example");
  });

  test("unknown usage types and bad input are skipped", () => {
    expect(formatApiUsageLines([{ type: "future" }], keyI18n)).toEqual([]);
    expect(formatApiUsageLines(null, keyI18n)).toEqual([]);
  });
});

describe("formatApiDeleteOutcome", () => {
  test("page and subtitle translation switch to Google only when the user allows it", () => {
    const usages = [{ type: API_USAGE_GLOBAL_RULE }];
    expect(formatApiDeleteOutcome(usages, keyI18n, true)).toEqual([
      "api_usage_after_google",
    ]);
    expect(formatApiDeleteOutcome(usages, keyI18n, false)).toEqual([
      "api_usage_after_stop",
    ]);
  });

  test("input, selection and AI subtitle features never switch service", () => {
    expect(
      formatApiDeleteOutcome([{ type: API_USAGE_INPUT }], keyI18n, true)
    ).toEqual(["api_usage_after_repick"]);
  });

  test("mixed usages get both explanations", () => {
    expect(
      formatApiDeleteOutcome(
        [{ type: API_USAGE_SUBTITLE }, { type: API_USAGE_TRANBOX }],
        keyI18n,
        false
      )
    ).toEqual(["api_usage_after_stop", "api_usage_after_repick"]);
  });

  test("the no-consent wording never promises Google", () => {
    expect(zhTW("api_usage_after_stop")).not.toMatch(/Google/);
    expect(zhTW("api_usage_after_stop")).toContain("不會送出");
  });
});

describe("buildApiDeleteMessage", () => {
  const question = "刪除「OpenAI」？填入的金鑰也會一起刪除。";

  test("an unused service keeps exactly the original sentence", () => {
    expect(
      buildApiDeleteMessage({
        i18n: zhTW,
        question,
        targets: [{ name: "OpenAI", usages: [] }],
        fallbackActive: false,
      })
    ).toBe(question);
    expect(
      buildApiDeleteMessage({ i18n: zhTW, question, targets: undefined })
    ).toBe(question);
  });

  test("a service in use lists where and says what happens next", () => {
    const { lines, text } = renderText(
      buildApiDeleteMessage({
        i18n: zhTW,
        question,
        targets: [
          {
            name: "OpenAI",
            usages: [
              { type: API_USAGE_GLOBAL_RULE },
              { type: API_USAGE_INPUT },
            ],
          },
        ],
        fallbackActive: false,
      })
    );

    expect(text.startsWith(question)).toBe(true);
    expect(lines).toEqual([
      "這個服務正在使用中：",
      "• 網頁翻譯（全域規則）",
      "• 輸入框翻譯",
      zhTW("api_usage_after_stop"),
      zhTW("api_usage_after_repick"),
    ]);
  });

  test("a bulk delete names each service that is in use and skips the unused ones", () => {
    const { lines } = renderText(
      buildApiDeleteMessage({
        i18n: zhTW,
        question: "確定要刪除選取的 3 個翻譯服務嗎？",
        targets: [
          { name: "OpenAI", usages: [{ type: API_USAGE_GLOBAL_RULE }] },
          { name: "Unused", usages: [] },
          { name: "My $& Claude", usages: [{ type: API_USAGE_SUBTITLE }] },
        ],
        fallbackActive: true,
      })
    );

    expect(lines).toEqual([
      "「OpenAI」正在使用中：",
      "• 網頁翻譯（全域規則）",
      "「My $& Claude」正在使用中：",
      "• 字幕翻譯",
      zhTW("api_usage_after_google"),
    ]);
  });
});
