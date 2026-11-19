/**
 * Popup「本頁無法使用」的說明文字：黑名單項目代入 {0} 時，
 * 項目裡的 $&、$1、$$ 這類字元要原樣顯示，不能被當成取代語法。
 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { PopupUnavailable } from "./PopupStates";
import { UNAVAILABLE_REASON } from "./popupStatus";
import { BLACKLIST_STEP } from "./useBlacklistRemoval";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const MOCK_TEXTS = {
  popup_blacklist_confirm_shared: "會一起解除：{0}",
  popup_blacklist_removed_entries: "已移除：{0}",
  popup_list_separator: "、",
};

jest.mock("../../hooks/I18n", () => ({
  useI18n: () => (key) => MOCK_TEXTS[key] ?? key,
}));

// useBlacklistRemoval 只拿來取 BLACKLIST_STEP，設定 Hook 換成替身
jest.mock("../../hooks/Setting", () => ({
  useSetting: () => ({ setting: {}, updateSetting: jest.fn() }),
}));

// 含有取代語法字元的黑名單項目（例如 file:// 路徑或網址裡的 $）
const DOLLAR_ENTRIES = ["file:///tmp/$&/a.html", "*.example.com/$1$$"];
const DOLLAR_LIST = DOLLAR_ENTRIES.join("、");

let container;
let root;

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function showUnavailable(blacklist) {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  // 這裡的 render 是 React 18 的 root.render，不是 Testing Library 的 render，仍然需要 act
  // eslint-disable-next-line testing-library/no-unnecessary-act
  act(() => {
    root.render(
      <PopupUnavailable
        reason={UNAVAILABLE_REASON.BLACKLISTED}
        blacklist={blacklist}
        onTextTranslate={jest.fn()}
        onReload={jest.fn()}
      />
    );
  });
  return container.querySelector('[role="status"]').textContent;
}

describe("PopupUnavailable keeps a literal $ in blacklist entries", () => {
  test("the confirm step lists entries exactly as written", () => {
    const text = showUnavailable({
      step: BLACKLIST_STEP.CONFIRM,
      entries: [],
      sharedEntries: DOLLAR_ENTRIES,
    });

    expect(text).toBe(`會一起解除：${DOLLAR_LIST}`);
  });

  test("the removed step lists entries exactly as written", () => {
    const text = showUnavailable({
      step: BLACKLIST_STEP.REMOVED,
      entries: DOLLAR_ENTRIES,
      sharedEntries: [],
    });

    expect(text).toBe(`已移除：${DOLLAR_LIST}`);
  });
});
