/**
 * 網頁裡的 Cocogo 介面打開設定頁：請背景頁開，舊分頁送不出去時不丟錯；油猴腳本直接開網頁版設定頁。
 */
import { MSG_OPEN_OPTIONS } from "../config";

const mockSendBgMsg = jest.fn();
const mockRunDetached = jest.fn();
let mockIsExt = true;

jest.mock("./msg", () => ({
  sendBgMsg: (...args) => mockSendBgMsg(...args),
}));
jest.mock("./client", () => ({
  get isExt() {
    return mockIsExt;
  },
}));
jest.mock("./extContext", () => ({
  runDetached: (...args) => mockRunDetached(...args),
}));

// eslint-disable-next-line import/first
import { openOptions } from "./openOptions";

describe("openOptions", () => {
  let open;

  beforeEach(() => {
    mockIsExt = true;
    // jest 設定了 resetMocks：每個測試前都要重新給替身內容
    mockSendBgMsg.mockImplementation(() => Promise.resolve());
    mockRunDetached.mockImplementation((fn) => fn());
    open = jest.spyOn(window, "open").mockImplementation(() => null);
  });

  afterEach(() => open.mockRestore());

  test("擴充功能：請背景頁打開指定的分頁，並交給 runDetached 接住送不出去的情況", () => {
    openOptions({ path: "/apis", apiSlug: "OpenAI" });

    expect(mockSendBgMsg).toHaveBeenCalledWith(MSG_OPEN_OPTIONS, {
      path: "/apis",
      apiSlug: "OpenAI",
    });
    expect(mockRunDetached).toHaveBeenCalledWith(expect.any(Function), {
      inUse: true,
    });
    expect(open).not.toHaveBeenCalled();
  });

  test("沒指定分頁時打開一般的設定頁", () => {
    openOptions();
    expect(mockSendBgMsg).toHaveBeenCalledWith(MSG_OPEN_OPTIONS, undefined);
  });

  test("油猴腳本：開網頁版設定頁，路徑照樣只接受清單裡的", () => {
    mockIsExt = false;
    openOptions({ path: "/tranbox", focus: "aiDictApiSlug" });
    openOptions({ path: "https://evil.example/" });
    openOptions();

    const base = String(process.env.REACT_APP_OPTIONSPAGE);
    expect(open.mock.calls).toEqual([
      [`${base}#/tranbox?focus=aiDictApiSlug`, "_blank"],
      [base, "_blank"],
      [base, "_blank"],
    ]);
    expect(mockSendBgMsg).not.toHaveBeenCalled();
  });
});
