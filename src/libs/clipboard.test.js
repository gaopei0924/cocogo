import { copyText, shadowRootOf } from "./clipboard";

describe("copyText", () => {
  const originalClipboard = navigator.clipboard;
  const originalExec = document.execCommand;

  afterEach(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: originalClipboard,
      configurable: true,
    });
    document.execCommand = originalExec;
    document.body.innerHTML = "";
  });

  const setClipboard = (value) =>
    Object.defineProperty(navigator, "clipboard", {
      value,
      configurable: true,
    });

  it("Clipboard API 可用時直接寫入", async () => {
    const writeText = jest.fn(() => Promise.resolve());
    setClipboard({ writeText });
    document.execCommand = jest.fn(() => true);

    await expect(copyText("hello")).resolves.toBe(true);
    expect(writeText).toHaveBeenCalledWith("hello");
    expect(document.execCommand).not.toHaveBeenCalled();
  });

  it("http 網頁沒有 Clipboard API：改用暫時文字框，用完就移除", async () => {
    setClipboard(undefined);
    let copiedValue = null;
    document.execCommand = jest.fn((cmd) => {
      copiedValue = document.activeElement?.value;
      return cmd === "copy";
    });

    await expect(copyText("你好")).resolves.toBe(true);
    expect(document.execCommand).toHaveBeenCalledWith("copy");
    expect(copiedValue).toBe("你好");
    expect(document.querySelector("textarea")).toBeNull();
  });

  it("writeText 被拒（網頁沒焦點）也會改用備援", async () => {
    setClipboard({
      writeText: jest.fn(() => Promise.reject(new Error("not focused"))),
    });
    document.execCommand = jest.fn(() => true);

    await expect(copyText("x")).resolves.toBe(true);
    expect(document.execCommand).toHaveBeenCalledWith("copy");
  });

  it("兩種方法都失敗回傳 false，不丟錯誤", async () => {
    setClipboard(undefined);
    document.execCommand = jest.fn(() => false);
    await expect(copyText("x")).resolves.toBe(false);

    document.execCommand = jest.fn(() => {
      throw new Error("denied");
    });
    await expect(copyText("x")).resolves.toBe(false);
    expect(document.querySelector("textarea")).toBeNull();
  });

  it("按鈕在 Shadow DOM 裡時，暫時文字框放進同一個 shadow root，複製後焦點回到按鈕", async () => {
    setClipboard(undefined);
    const host = document.createElement("div");
    document.body.appendChild(host);
    const shadow = host.attachShadow({ mode: "open" });
    const button = document.createElement("button");
    shadow.appendChild(button);
    button.focus();

    let parentOfTextarea = null;
    document.execCommand = jest.fn(() => {
      parentOfTextarea = shadow.querySelector("textarea")?.parentNode;
      return true;
    });

    expect(shadowRootOf(button)).toBe(shadow);
    await expect(
      copyText("x", { container: shadowRootOf(button) })
    ).resolves.toBe(true);
    expect(parentOfTextarea).toBe(shadow);
    expect(document.body.querySelector("textarea")).toBeNull();
    expect(shadow.activeElement).toBe(button);
  });

  it("不在 Shadow DOM 裡時 shadowRootOf 回傳 undefined", () => {
    const el = document.createElement("span");
    document.body.appendChild(el);
    expect(shadowRootOf(el)).toBeUndefined();
    expect(shadowRootOf(undefined)).toBeUndefined();
  });
});
