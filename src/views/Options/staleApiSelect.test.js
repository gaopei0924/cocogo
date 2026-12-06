/**
 * 翻譯服務選單存著已刪除或停用的服務時，要補上一個標示用的選項並說明，
 * 不能像以前一樣整個欄位一片空白、看不出哪裡出問題。
 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import MenuItem from "@mui/material/MenuItem";
import TextField from "@mui/material/TextField";
import { getStaleApiSelect } from "./staleApiSelect";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const i18n = (key) => key;
const transApis = [
  { apiSlug: "OpenAI", apiName: "OpenAI" },
  { apiSlug: "Gemini", apiName: "My Gemini", isDisabled: true },
];
const options = transApis.filter((api) => !api.isDisabled);

let container;
let root;

const renderSelect = (value, { multiple = false } = {}) => {
  const stale = getStaleApiSelect({ value, options, transApis, i18n });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root.render(
      <TextField
        select
        label="translate_service"
        value={value}
        onChange={() => {}}
        error={stale.error}
        helperText={stale.helperText}
        SelectProps={{ multiple }}
      >
        <MenuItem value="*">follow_global_rule</MenuItem>
        {options.map((api) => (
          <MenuItem key={api.apiSlug} value={api.apiSlug}>
            {api.apiName}
          </MenuItem>
        ))}
        {stale.items}
      </TextField>
    );
  });
  return stale;
};

const shownValue = () =>
  container.querySelector(".MuiSelect-select").textContent;
const helperText = () =>
  container.querySelector(".MuiFormHelperText-root")?.textContent || "";

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("getStaleApiSelect", () => {
  test("a listed service needs no extra item and no hint", () => {
    const stale = renderSelect("OpenAI");

    expect(stale.items).toEqual([]);
    expect(stale.error).toBe(false);
    expect(shownValue()).toBe("OpenAI");
    expect(helperText()).toBe("");
  });

  test("'follow global rule' is not treated as a missing service", () => {
    const stale = renderSelect("*");

    expect(stale.items).toEqual([]);
    expect(shownValue()).toBe("follow_global_rule");
  });

  test("a deleted service shows a marker instead of a blank field, as an error", () => {
    const stale = renderSelect("Deleted");

    expect(shownValue()).toBe("api_option_missing");
    expect(stale.error).toBe(true);
    expect(helperText()).toBe("api_option_missing_helper");
    expect(container.querySelector(".Mui-error")).not.toBeNull();
    // 找不到的服務不能再被選回來
    expect(stale.items[0].props.disabled).toBe(true);
  });

  test("a disabled service keeps its name with a 'disabled' mark and a hint", () => {
    const stale = getStaleApiSelect({
      value: "Gemini",
      options,
      transApis,
      i18n: (key) => (key === "api_option_disabled" ? "{name} (off)" : key),
    });

    expect(stale.items).toHaveLength(1);
    expect(stale.items[0].props.children).toBe("My Gemini (off)");
    expect(stale.items[0].props.disabled).toBe(false);
    expect(stale.error).toBe(false);
    expect(stale.helperText).toBe("api_option_disabled_helper");
    renderSelect("Gemini");
    expect(shownValue()).toBe("api_option_disabled");
  });

  test("multi-select: one marker per stale service, still clickable so it can be removed", () => {
    const stale = renderSelect(["OpenAI", "Deleted", "Gone"], {
      multiple: true,
    });

    expect(stale.items.map((item) => item.props.value)).toEqual([
      "Deleted",
      "Gone",
    ]);
    expect(stale.items.every((item) => item.props.disabled === false)).toBe(
      true
    );
    expect(stale.error).toBe(true);
    expect(shownValue()).toContain("api_option_missing");
  });
});
