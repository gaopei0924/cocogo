import { act } from "react";
import { createRoot } from "react-dom/client";
import NetworkListField, { cspListHelperText } from "./NetworkListField";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const mockMessages = {
  import_setting_list_separator: ", ",
  network_list_ignored: "ignored[{0}]",
};
jest.mock("../../hooks/I18n", () => ({
  useI18n: () => (key) => mockMessages[key] ?? key,
}));

let container;
let root;

const render = (value) => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root.render(
      <NetworkListField
        name="csplist"
        label="CSP"
        helperText="helper"
        value={value}
        onChange={() => {}}
      />
    );
  });
};

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const helperText = () => container.querySelector(".MuiFormHelperText-root");

describe("NetworkListField", () => {
  test("shows only the help text when every entry is used", () => {
    render("https://github.com,\nyoudao.com");

    expect(helperText().textContent).toBe("helper");
    expect(
      container.querySelector("textarea").getAttribute("aria-invalid")
    ).toBe("false");
  });

  test("names the entries that are ignored, above the help text", () => {
    render("http,\nhttps://github.com,\n*");

    expect(helperText().textContent).toBe("ignored[http, *]helper");
    expect(
      container.querySelector("textarea").getAttribute("aria-invalid")
    ).toBe("true");
  });

  test("lists at most a few ignored entries, each shortened", () => {
    render(["a".repeat(60), "b b", "c c", "d d"].join("\n"));

    const text = helperText().textContent;
    expect(text).toContain(`${"a".repeat(40)}…`);
    expect(text).not.toContain("a".repeat(41));
    expect(text).toContain("c c…]");
    expect(text).not.toContain("d d");
  });

  test("an empty or missing value is not an error", () => {
    render(undefined);

    expect(helperText().textContent).toBe("helper");
  });
});

describe("cspListHelperText", () => {
  const messages = {
    network_list_helper: "說明一。",
    disabled_csplist_helper: "說明二。",
  };
  const i18n = (key) => messages[key] ?? key;

  test("中文與日文介面直接接句，不留半形空格", () => {
    expect(cspListHelperText(i18n, "zh_TW")).toBe("說明一。說明二。");
    expect(cspListHelperText(i18n, "ja")).toBe("說明一。說明二。");
  });

  test("英文與韓文介面以一個空格接句", () => {
    expect(cspListHelperText(i18n, "en")).toBe("說明一。 說明二。");
    expect(cspListHelperText(i18n, "ko")).toBe("說明一。 說明二。");
  });
});
