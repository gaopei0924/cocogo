/**
 * AI 術語輸入框下方的即時辨識結果：認得幾條、哪幾條沒有譯文。
 * 用真正的文案字典，順便檢查五種介面語言的句子接得起來。
 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import TextField from "@mui/material/TextField";
import AiTermsHelper from "./AiTermsHelper";
import { I18N } from "../../config";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let mockUiLang;
jest.mock("../../hooks/Setting", () => ({
  useSetting: () => ({ setting: { uiLang: mockUiLang } }),
}));

jest.mock("../../hooks/Fetch", () => ({
  useGet: () => ({ data: "", loading: false, error: null }),
}));

let container;
let root;

const mount = (value, uiLang = "zh_TW") => {
  mockUiLang = uiLang;
  act(() => {
    root.render(<AiTermsHelper value={value} />);
  });
};

const summary = () => container.querySelector("span")?.textContent ?? null;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
});

describe("AiTermsHelper", () => {
  test("shows only the instructions while the field is empty", () => {
    mount("");

    expect(container.textContent).toBe(I18N.ai_terms_helper.zh_TW);
    expect(summary()).toBeNull();
  });

  test.each([[undefined], [null], ["  \n "]])(
    "shows no count for %j",
    (value) => {
      mount(value);

      expect(summary()).toBeNull();
    }
  );

  test("counts terms written with full-width punctuation", () => {
    mount("Hermione，妙麗；Ron,榮恩\nHogwarts，霍格華茲");

    expect(summary()).toBe("已辨識 3 條術語。");
    expect(container.querySelector("span").getAttribute("aria-live")).toBe(
      "polite"
    );
    expect(container.textContent).toBe(
      `${I18N.ai_terms_helper.zh_TW}已辨識 3 條術語。`
    );
  });

  // 分隔符號打錯（這裡用了冒號）的條目會被列為沒有譯文，使用者馬上看得到
  test("lists the terms without a translation", () => {
    mount("Hermione，妙麗\nHogwarts\nMuggle: 麻瓜");

    expect(summary()).toBe(
      "已辨識 3 條術語。其中 2 條沒有譯文，翻譯時會保留原文：Hogwarts、Muggle: 麻瓜"
    );
  });

  test("lists at most five terms without a translation", () => {
    mount("a1\nb2\nc3\nd4\ne5\nf6\ng7");

    expect(summary()).toBe(
      "已辨識 7 條術語。其中 7 條沒有譯文，翻譯時會保留原文：a1、b2、c3、d4、e5…"
    );
  });

  test("updates when the field content changes", () => {
    mount("Ron,榮恩");
    expect(summary()).toBe("已辨識 1 條術語。");

    mount("Ron,榮恩\nSnape，石內卜");
    expect(summary()).toBe("已辨識 2 條術語。");

    mount("");
    expect(summary()).toBeNull();
  });

  test("terms containing replacement patterns are shown literally", () => {
    mount("$& and $1\nRon,榮恩");

    expect(summary()).toBe(
      "已辨識 2 條術語。其中 1 條沒有譯文，翻譯時會保留原文：$& and $1"
    );
  });

  test("English joins the sentences with a space and the terms with commas", () => {
    mount("Hermione,妙麗\nHogwarts\nQuidditch", "en");

    expect(summary()).toBe(
      "Terms recognized: 3. 2 without a translation (kept as is): Hogwarts, Quidditch"
    );
  });

  test.each(["zh", "ja", "ko"])("%s fills in the numbers", (uiLang) => {
    mount("Hermione,妙麗\nHogwarts", uiLang);

    expect(summary()).toContain("2");
    expect(summary()).toContain("1");
    expect(summary()).toContain("Hogwarts");
    expect(summary()).not.toMatch(/\{(count|terms)\}/);
  });

  // 實際的用法：當成 TextField 的 helperText，要接在輸入框的說明上（aria-describedby）
  test("works as the helper text of a text field", () => {
    mockUiLang = "zh_TW";
    act(() => {
      root.render(
        <TextField
          label="terms"
          name="aiTerms"
          value="Ron,榮恩"
          onChange={() => {}}
          helperText={<AiTermsHelper value="Ron,榮恩" />}
          multiline
        />
      );
    });

    const field = container.querySelector('textarea[name="aiTerms"]');
    const helper = document.getElementById(
      field.getAttribute("aria-describedby")
    );

    expect(helper.tagName).toBe("P");
    expect(helper.textContent).toContain("已辨識 1 條術語。");
    // <p> 裡面不能再放區塊元素
    expect(helper.querySelector("div, p")).toBeNull();
  });
});

describe("glossary copy", () => {
  const UI_LANG_CODES = ["zh", "en", "zh_TW", "ja", "ko"];
  const KEYS = ["ai_terms_helper", "ai_terms_count", "ai_terms_untranslated"];

  test.each(KEYS)("%s has text in all five languages", (key) => {
    UI_LANG_CODES.forEach((lang) => {
      expect([lang, typeof I18N[key]?.[lang]]).toEqual([lang, "string"]);
      expect(I18N[key][lang].trim()).toBe(I18N[key][lang]);
      expect(I18N[key][lang]).not.toBe("");
    });
  });

  test.each(KEYS)("%s uses full-width punctuation in zh_TW", (key) => {
    expect(I18N[key].zh_TW).not.toMatch(/[:;,!?()]/);
  });

  test("placeholders are kept in every language", () => {
    UI_LANG_CODES.forEach((lang) => {
      expect([lang, I18N.ai_terms_count[lang]]).toEqual([
        lang,
        expect.stringContaining("{count}"),
      ]);
      expect([lang, I18N.ai_terms_untranslated[lang]]).toEqual([
        lang,
        expect.stringContaining("{count}"),
      ]);
      expect([lang, I18N.ai_terms_untranslated[lang]]).toEqual([
        lang,
        expect.stringContaining("{terms}"),
      ]);
    });
  });

  // 說明裡的範例要真的能被解析：照著範例打，就是一條有譯文的術語
  test("the zh_TW example in the instructions parses as one translated term", () => {
    const example = I18N.ai_terms_helper.zh_TW.match(/例如「([^」]+)」/)[1];
    const { parseAITerms } = jest.requireActual("../../libs/utils");

    expect(parseAITerms(example)).toEqual({ Hermione: "妙麗" });
  });

  test("the instructions say that full-width punctuation is accepted", () => {
    expect(I18N.ai_terms_helper.zh_TW).toContain("全形");
    expect(I18N.ai_terms_helper.zh).toContain("全角");
    expect(I18N.ai_terms_helper.en).toMatch(/full-width/i);
    expect(I18N.ai_terms_helper.ja).toContain("全角");
    expect(I18N.ai_terms_helper.ko).toContain("전각");
  });
});
