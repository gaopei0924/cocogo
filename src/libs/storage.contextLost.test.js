/**
 * 翻譯框的位置與大小在視窗大小一變就寫一次（debouncePutTranBox），沒有人等結果。
 * 擴充功能更新後舊分頁裡 storage 已經是 undefined，以前每寫一次就多一筆沒人處理的錯誤
 * （擴充功能「錯誤」頁的「Cannot read properties of undefined (reading 'local')」）；
 * 現在安靜略過，並通知管理器提示重新整理。
 */
// webextension-polyfill 在非擴充功能環境載入時會直接丟錯；這裡用下面的假 browser
jest.mock("webextension-polyfill", () => ({}));
jest.mock("./client", () => ({ isExt: true, isGm: false }));
jest.mock("./browser", () => ({
  get browser() {
    return mockBrowser;
  },
}));

let mockBrowser;

const { STOKEY_TRANBOX } = require("../config");
const { debouncePutTranBox } = require("./storage");
const { onContextLost } = require("./extContext");

const nextMacrotask = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("debouncePutTranBox", () => {
  let unhandled;
  let cleanups;

  beforeEach(() => {
    unhandled = jest.fn();
    process.on("unhandledRejection", unhandled);
    cleanups = [() => process.off("unhandledRejection", unhandled)];
  });

  afterEach(() => {
    cleanups.forEach((cleanup) => cleanup());
  });

  test("still writes the box position while the extension is alive", async () => {
    const set = jest.fn(() => Promise.resolve());
    const get = jest.fn(() => Promise.resolve({}));
    mockBrowser = {
      runtime: { id: "cocogo-test" },
      storage: { local: { get, set } },
    };

    debouncePutTranBox({ x: 1 });
    await new Promise((resolve) => setTimeout(resolve, 350));

    expect(set).toHaveBeenCalledWith({ [STOKEY_TRANBOX]: '{"x":1}' });
  });

  test("after the extension is reloaded, a failed write is quiet and reported", async () => {
    // 失效後 runtime.id 是 undefined，storage 也讀不到了
    mockBrowser = { runtime: {} };
    const listener = jest.fn();
    cleanups.push(onContextLost(listener));

    debouncePutTranBox({ x: 2 });
    await new Promise((resolve) => setTimeout(resolve, 350));
    await nextMacrotask();
    await nextMacrotask();

    expect(listener).toHaveBeenCalledTimes(1);
    expect(unhandled).not.toHaveBeenCalled();
  });
});
