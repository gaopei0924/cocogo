/**
 * 設定頁「選翻譯服務」的選單：能直接用的排前面、還沒填金鑰的標出來、停用中的看得到但不能選，
 * 收起來時只顯示名稱。只影響怎麼列，存的值不變。
 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import MenuItem from "@mui/material/MenuItem";
import TextField from "@mui/material/TextField";
import { DEFAULT_API_LIST } from "../../config";
import { I18N } from "../../config/i18n";
import { getApiSelect } from "./apiMenuItems";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const UI_LANG_CODES = ["zh", "en", "zh_TW", "ja", "ko"];

const i18n = (key) => I18N[key]?.zh_TW || "";
const aiUsage = { off: "停用時的說明。", on: "啟用時的說明。" };

const api = (apiType, extra) => ({
  ...DEFAULT_API_LIST.find((item) => item.apiType === apiType),
  isDisabled: false,
  ...extra,
});
// 照「API 設定」的順序：OpenAI 夾在中間
const transApis = [
  api("Google2"),
  api("DeepSeek"),
  api("OpenAI", { key: "sk-test" }),
  api("Gemini"),
  api("Ollama"),
  api("Claude", { url: "https://proxy.example.com/v1/messages" }),
];
const enabled = (apis) => apis.filter((item) => !item.isDisabled);
const offItem = (
  <MenuItem key="-" value="-">
    停用
  </MenuItem>
);

let container;
let root;
let onChange;

const render = ({ value, apis = transApis, multiple = false, ...rest }) => {
  const select = getApiSelect({
    value,
    options: enabled(apis),
    transApis: apis,
    i18n,
    ...rest,
  });
  act(() => {
    root.render(
      <TextField
        select
        name="service"
        label="服務"
        value={value}
        onChange={onChange}
        error={select.error}
        helperText={select.helperText}
        SelectProps={{ multiple, renderValue: select.renderValue }}
      >
        {select.items}
      </TextField>
    );
  });
  return select;
};

const combobox = () => container.querySelector(".MuiSelect-select");
const shownValue = () => combobox().textContent;
const helper = () => container.querySelector(".MuiFormHelperText-root");
const helperText = () => helper()?.textContent || "";
const helperLink = () => helper()?.querySelector("a");
const open = () =>
  act(() => {
    combobox().dispatchEvent(
      new MouseEvent("mousedown", { bubbles: true, button: 0 })
    );
  });
const listbox = () => document.querySelector('[role="listbox"]');
const options = () => Array.from(listbox().querySelectorAll('[role="option"]'));
const optionTexts = () => options().map((item) => item.textContent);
const optionValues = () =>
  options().map((item) => item.getAttribute("data-value"));
const rows = () =>
  Array.from(listbox().children).map((item) => item.textContent);
const isOff = (item) => item.getAttribute("aria-disabled") === "true";

beforeEach(() => {
  onChange = jest.fn();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("選單的排列", () => {
  test("能直接用的在前，還沒填金鑰的在小標題後面並標「未填金鑰」，各組維持原本的順序", () => {
    render({ value: "Google2" });
    open();

    // 不需要金鑰的（Google2、Ollama）、改成自己網址的（Claude）都算能直接用
    expect(rows()).toEqual([
      "Google2",
      "OpenAI",
      "Ollama",
      "Claude",
      "還沒填金鑰",
      "DeepSeek 未填金鑰",
      "Gemini 未填金鑰",
    ]);
  });

  test("只有一組時不放小標題", () => {
    render({
      value: "OpenAI",
      apis: [api("OpenAI", { key: "sk-test" }), api("Ollama")],
    });
    open();
    expect(rows()).toEqual(["OpenAI", "Ollama"]);
  });

  test("全部都沒填金鑰時也不放小標題，每一項自己有標示", () => {
    render({ value: "DeepSeek", apis: [api("DeepSeek"), api("Gemini")] });
    open();
    expect(rows()).toEqual(["DeepSeek 未填金鑰", "Gemini 未填金鑰"]);
  });

  test("特殊選項留在最前面", () => {
    render({ value: "-", leading: [offItem] });
    open();
    expect(rows().slice(0, 2)).toEqual(["停用", "Google2"]);
  });

  test("沒有特殊選項時可以傳 false（規則頁的全域規則就是這樣）", () => {
    render({ value: "OpenAI", leading: [false] });
    open();
    expect(rows()[0]).toBe("Google2");
  });

  test("AI 選單列出停用中的 AI 服務：放最後、不能選", () => {
    const apis = [
      api("Google2"),
      api("OpenAI", { key: "sk-test", isDisabled: true }),
      api("Ollama"),
      api("Gemini"),
      api("Claude", { isDisabled: true }),
      api("DeepL", { key: "k", isDisabled: true }),
    ];
    render({
      value: "-",
      apis,
      options: apis.filter((item) =>
        ["Ollama", "Gemini"].includes(item.apiType)
      ),
      leading: [offItem],
      aiUsage,
    });
    open();

    // DeepL 不是 AI 服務，選不到，不列
    expect(optionTexts()).toEqual([
      "停用",
      "Ollama",
      "Gemini 未填金鑰",
      "OpenAI（已停用）",
      "Claude（已停用）",
    ]);
    expect(options().map(isOff)).toEqual([false, false, false, true, true]);
  });

  test("一般選單只列「填過金鑰卻停用」的，其他停用的不列", () => {
    render({
      value: "Google2",
      apis: [
        api("Google2"),
        api("OpenAI", { key: "sk-test", isDisabled: true }),
        api("Claude", { isDisabled: true }),
        api("Tencent", { isDisabled: true }),
      ],
    });
    open();
    expect(optionTexts()).toEqual(["Google2", "OpenAI（已停用）"]);
  });

  test("內建的公開金鑰不是使用者填的，停用後不列", () => {
    render({
      value: "OpenAI",
      apis: [
        api("Google2", { isDisabled: true }),
        api("OpenAI", { key: "sk-test" }),
      ],
    });
    open();
    expect(optionTexts()).toEqual(["OpenAI"]);
  });

  test("目前選的剛好停用：只出現一次，標著「已停用」", () => {
    render({
      value: "OpenAI",
      apis: [
        api("Google2"),
        api("OpenAI", { key: "sk-test", isDisabled: true }),
        api("Gemini"),
      ],
      aiUsage,
    });
    expect(shownValue()).toBe("OpenAI（已停用）");
    open();
    expect(rows()).toEqual([
      "Google2",
      "OpenAI（已停用）",
      "還沒填金鑰",
      "Gemini 未填金鑰",
    ]);
  });

  test("沒有名稱的服務用代號，不會是一列空白", () => {
    render({
      value: "OpenAI",
      apis: [
        api("OpenAI", { key: "sk-test", apiName: "  " }),
        api("Gemini", { key: "k", apiName: "", isDisabled: true }),
      ],
    });
    expect(shownValue()).toBe("OpenAI");
    open();
    expect(optionTexts()).toEqual(["OpenAI", "Gemini（已停用）"]);
  });
});

describe("收起來時顯示的文字", () => {
  test("只有服務名稱，不帶「未填金鑰」", () => {
    render({ value: "Gemini" });
    expect(shownValue()).toBe("Gemini");
  });

  test("特殊選項顯示它自己的文字", () => {
    render({ value: "-", leading: [offItem] });
    expect(shownValue()).toBe("停用");
  });

  test("多選用頓號串起來，並包含停用與刪除的服務", () => {
    render({
      value: ["Google2", "Gemini", "OpenAI", "Deleted"],
      multiple: true,
      apis: [
        api("Google2"),
        api("Gemini"),
        api("OpenAI", { key: "sk-test", isDisabled: true }),
      ],
    });
    expect(shownValue()).toBe(
      "Google2、Gemini、OpenAI（已停用）、（已刪除或不存在的服務）"
    );
    // 多選時停用的還是可以點，才能把它從清單裡拿掉
    open();
    const paused = options().find((item) =>
      item.textContent.includes("OpenAI")
    );
    expect(isOff(paused)).toBe(false);
  });
});

describe("操作", () => {
  const press = (key) =>
    act(() => {
      listbox().dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true })
      );
    });

  test("選了之後交出去的就是服務代號，和以前一樣", () => {
    render({ value: "Google2" });
    open();
    act(() => options()[4].click());

    expect(optionValues()[4]).toBe("DeepSeek");
    expect(onChange.mock.calls[0][0].target).toEqual({
      name: "service",
      value: "DeepSeek",
    });
  });

  test("小標題和分隔線不是選項，鍵盤會跳過", () => {
    const apis = [
      api("OpenAI", { key: "sk-test" }),
      api("Gemini"),
      api("Claude", { isDisabled: true }),
    ];
    render({ value: "OpenAI", apis, aiUsage });
    open();

    // 小標題、分隔線各佔一列，但不算選項
    expect(listbox().children).toHaveLength(5);
    expect(options()).toHaveLength(3);
    listbox()
      .querySelectorAll('[role="presentation"]')
      .forEach((item) => {
        expect(item.hasAttribute("tabindex")).toBe(false);
        expect(item.hasAttribute("aria-selected")).toBe(false);
      });

    expect(document.activeElement.textContent).toBe("OpenAI");
    press("ArrowDown");
    expect(document.activeElement.textContent).toBe("Gemini 未填金鑰");
    // 剩下的是停用的，不能選，停在原地
    press("ArrowDown");
    expect(document.activeElement.textContent).toBe("Gemini 未填金鑰");
    press("ArrowUp");
    expect(document.activeElement.textContent).toBe("OpenAI");
  });

  test("點停用中的服務不會選到它", () => {
    render({
      value: "-",
      apis: [api("OpenAI", { key: "sk-test", isDisabled: true })],
      leading: [offItem],
      aiUsage,
    });
    open();
    const paused = options().find((item) =>
      item.textContent.includes("OpenAI")
    );
    // MUI 用 pointer-events: none 擋滑鼠，讀螢幕軟體看 aria-disabled
    expect(isOff(paused)).toBe(true);
    expect(getComputedStyle(paused).pointerEvents).toBe("none");
  });
});

describe("欄位下方的說明", () => {
  test("一般選單平常沒有說明", () => {
    render({ value: "OpenAI" });
    expect(helperText()).toBe("");
  });

  test("AI 選單停用時說明打開會多什麼，並說找不到服務時去哪裡", () => {
    render({ value: "-", leading: [offItem], aiUsage });

    expect(helperText()).toBe(
      "停用時的說明。找不到想用的服務？到「API 設定」打開它。"
    );
    expect(helperLink().textContent).toBe("API 設定");
    expect(helperLink().getAttribute("href")).toBe("#/apis");
  });

  test("AI 選單啟用時說明什麼時候送出，費用算在自己的金鑰", () => {
    render({ value: "OpenAI", leading: [offItem], aiUsage });
    expect(helperText()).toBe(
      "啟用時的說明。費用算在你自己的金鑰。找不到想用的服務？到「API 設定」打開它。"
    );
  });

  test("不需要金鑰的服務不提費用", () => {
    render({ value: "Ollama", leading: [offItem], aiUsage });
    expect(helperText()).toContain("啟用時的說明。");
    expect(helperText()).not.toContain("費用");
  });

  test("AI 選單選了還沒填金鑰的服務：直接說要先填，連結帶到那個服務", () => {
    const { error } = render({ value: "Gemini", leading: [offItem], aiUsage });

    expect(error).toBe(true);
    expect(helperText()).toBe(
      "這個服務還沒填金鑰，填好才能用。請到「API 設定」填入。"
    );
    expect(helperLink().getAttribute("href")).toBe("#/apis?api=Gemini");
  });

  test("填過金鑰卻停用的 AI 服務只有一個時，連結直接帶到它", () => {
    const paused = (apiType) =>
      api(apiType, { key: "sk-test", isDisabled: true });
    const href = (...apis) => {
      render({ value: "-", apis, leading: [offItem], aiUsage });
      return helperLink().getAttribute("href");
    };

    expect(
      href(paused("OpenAI"), api("Claude", { isDisabled: true }), api("Ollama"))
    ).toBe("#/apis?api=OpenAI");
    // 有好幾個就不猜是哪一個；都沒填過金鑰也一樣
    expect(href(paused("OpenAI"), paused("Gemini"))).toBe("#/apis");
    expect(href(api("Claude", { isDisabled: true }))).toBe("#/apis");
    // 不是 AI 服務的，這個選單本來就選不到
    expect(href(paused("DeepL"))).toBe("#/apis");
  });

  test("服務已停用、已刪除的說明優先，蓋過用途說明", () => {
    const apis = [
      api("Google2"),
      api("OpenAI", { key: "sk-test", isDisabled: true }),
    ];
    const disabled = render({ value: "OpenAI", apis, aiUsage });
    expect(disabled.error).toBe(false);
    expect(helperText()).toBe(I18N.api_option_disabled_helper.zh_TW);
    // 說明裡的「API 設定」直接帶到那個服務，一般選單也一樣
    expect(helperLink().getAttribute("href")).toBe("#/apis?api=OpenAI");
    render({ value: "OpenAI", apis });
    expect(helperLink().getAttribute("href")).toBe("#/apis?api=OpenAI");

    const missing = render({ value: "Deleted", apis, aiUsage });
    expect(missing.error).toBe(true);
    expect(helperText()).toBe(I18N.api_option_missing_helper.zh_TW);
  });

  test("額外的提醒放在用途說明前面，用紅字；服務找不到時先說找不到", () => {
    const warning = "會再翻譯一次";
    const apis = [
      api("OpenAI", { key: "sk-test" }),
      api("Claude", { isDisabled: true }),
    ];
    const { error } = render({ value: "OpenAI", apis, aiUsage, warning });
    expect(error).toBe(false);
    expect(helperText()).toMatch(/^會再翻譯一次啟用時的說明。/);

    render({ value: "Claude", apis, aiUsage, warning });
    expect(helperText()).toBe(warning);

    render({ value: "Deleted", apis, aiUsage, warning });
    expect(helperText()).toBe(I18N.api_option_missing_helper.zh_TW);
  });

  // 連結是在句子裡找「API 設定」這個頁名做出來的，五種語言都要寫同一個名字
  test.each(
    [
      "ai_service_find_helper",
      "ai_service_no_key_helper",
      "api_option_disabled_helper",
    ].flatMap((key) => UI_LANG_CODES.map((lang) => [key, lang]))
  )("%s 寫得出「API 設定」的連結（%s）", (key, lang) => {
    expect(I18N[key][lang].split(I18N.apis_setting[lang])).toHaveLength(2);
  });
});
