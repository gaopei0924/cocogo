/**
 * 設定頁操作後的提示（「已儲存」「測試成功」）放在哪裡。真正的版面在 e2e 第 28 組量。
 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { AlertProvider, useAlert } from "./Alert";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let container;
let root;
let alert;

function Page() {
  alert = useAlert();
  return null;
}

// 顯示一則提示，回傳它離視窗上緣多遠
const showWith = (props) => {
  const mount = () =>
    root.render(
      <AlertProvider {...props}>
        <Page />
      </AlertProvider>
    );
  act(mount);
  act(() => {
    alert.success("已儲存");
    jest.advanceTimersByTime(0);
  });
  const toast = document.querySelector(".MuiSnackbar-root");
  expect(toast.textContent).toBe("已儲存");
  return window.getComputedStyle(toast).top;
};

beforeEach(() => {
  jest.useFakeTimers();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  jest.useRealTimers();
});

test("上面有固定的標題列時，可以指定放在它下面", () => {
  expect(showWith({ top: 57 })).toBe("57px");
});

test("沒有指定就貼著視窗上緣", () => {
  expect(showWith({})).toBe("8px");
});
