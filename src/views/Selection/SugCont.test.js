import { act } from "react";
import { createRoot } from "react-dom/client";
import SugCont from "./SugCont";
import { useAsyncNow } from "../../hooks/Fetch";
import { apiBaiduSuggest, apiYoudaoSuggest } from "../../apis";
import { kissLog } from "../../libs/log";
import { I18N } from "../../config/i18n";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("../../apis", () => ({
  apiBaiduSuggest: jest.fn(),
  apiYoudaoSuggest: jest.fn(),
}));

jest.mock("../../config", () => ({
  OPT_SUG_BAIDU: "Baidu",
  OPT_SUG_YOUDAO: "Youdao",
}));

jest.mock("../../hooks/Fetch", () => ({
  useAsyncNow: jest.fn(),
}));

jest.mock("../../hooks/I18n", () => {
  const { I18N } = jest.requireActual("../../config/i18n");
  return { useI18n: () => (key) => I18N[key].zh_TW };
});

jest.mock("../../libs/log", () => ({
  kissLog: jest.fn(),
}));

/**
 * 渲染聯想詞面板。
 *
 * @param {Object} props SugCont 參數。
 * @returns {{container: HTMLElement, root: Object}} 渲染結果。
 */
function renderSug(props) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);

  act(() => {
    root.render(<SugCont text="hello" {...props} />);
  });

  return { container, root };
}

describe("SugCont", () => {
  let rendered;

  beforeEach(() => {
    useAsyncNow.mockReset();
    useAsyncNow.mockReturnValue({ loading: false, error: "", data: null });
  });

  afterEach(() => {
    act(() => {
      rendered?.root.unmount();
    });
    rendered = null;
    document.body.innerHTML = "";
  });

  test("不支援的聯想詞來源顯示在地化提示，不再寫死英文", () => {
    rendered = renderSug({ enSug: "unknown" });

    expect(rendered.container.textContent).toContain(
      I18N.sug_not_supported.zh_TW
    );
    expect(rendered.container.textContent).not.toContain("Sug not support");
    expect(useAsyncNow).not.toHaveBeenCalled();
  });

  test("只查詢目前選用的聯想詞來源", () => {
    useAsyncNow.mockReturnValue({
      loading: false,
      error: "",
      data: [{ entry: "hello", explain: "你好" }],
    });

    rendered = renderSug({ enSug: "Youdao" });

    expect(useAsyncNow).toHaveBeenCalledWith(apiYoudaoSuggest, "hello");
    expect(useAsyncNow).not.toHaveBeenCalledWith(apiBaiduSuggest, "hello");
    expect(rendered.container.textContent).toContain("你好");
  });

  // 建議只是附帶的：查不到時不跳紅框，不然會和字典的失敗說明疊成兩個。
  // 翻譯框在網頁讀得到的 open shadow root 裡：原始錯誤（可能帶查詢網址）只寫進 kissLog
  test.each(["Youdao", "Baidu"])(
    "%s 查詢失敗時只有一行小字，不是紅框，也不顯示原始錯誤",
    (enSug) => {
      useAsyncNow.mockReturnValue({
        loading: false,
        error: "Request failed: 500 https://dict.youdao.com/suggest?q=hello",
        data: null,
      });

      rendered = renderSug({ enSug });

      expect(rendered.container.querySelector('[role="alert"]')).toBeNull();
      expect(rendered.container.textContent).toBe("英文建議查詢失敗。");
      // 字級用主題的：直接寫 rem 會跟著網頁的根字級走，在 Kobo 的書上變成大字
      expect(
        rendered.container.querySelector(".MuiTypography-caption")
      ).not.toBeNull();
      expect(kissLog).toHaveBeenCalledWith(
        "suggest lookup error: ",
        expect.stringContaining("youdao.com")
      );
    }
  );
});
