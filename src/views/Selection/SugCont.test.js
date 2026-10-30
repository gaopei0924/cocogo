import { act } from "react";
import { createRoot } from "react-dom/client";
import SugCont from "./SugCont";
import { useAsyncNow } from "../../hooks/Fetch";
import { apiBaiduSuggest, apiYoudaoSuggest } from "../../apis";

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

jest.mock("../../hooks/I18n", () => ({
  useI18n: () => (key) => `i18n:${key}`,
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

    expect(rendered.container.textContent).toContain("i18n:sug_not_supported");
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
});
