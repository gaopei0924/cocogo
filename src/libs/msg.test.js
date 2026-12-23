/**
 * 分頁訊息：
 * - sendTabMsg 廣播給分頁裡所有 frame（翻譯開關等指令）。
 * - sendTopFrameMsg 只問頂層 frame（Popup 查詢規則）：多 frame 頁面（例如 Kobo 閱讀器）
 *   每個 frame 都會回覆自己的規則，廣播時誰先回覆不一定，可能拿到章節 iframe 的規則。
 *   頂層 frame 沒有接收端時（被黑名單擋下、尚未啟動、預先轉譯的頁面）才退回廣播。
 */
import { browser } from "./browser";
import {
  getCurTab,
  normalizeBgError,
  toBgMessageError,
  sendBgMsg,
  sendTabMsg,
  sendTopFrameMsg,
} from "./msg";

jest.mock("./browser", () => ({
  browser: {
    tabs: { query: jest.fn(), sendMessage: jest.fn() },
    runtime: { sendMessage: jest.fn() },
  },
}));

const NO_RECEIVER =
  "Could not establish connection. Receiving end does not exist.";
const ACTION = "trans_getrule";
const ARGS = { x: 1 };

beforeEach(() => {
  browser.tabs.query.mockResolvedValue([{ id: 7 }]);
});

// 規則和黑名單會拿整串網址比：網頁自己看到的網址沒有帳號密碼，工具列面板看到的要一樣
describe("getCurTab", () => {
  test.each([
    ["http://admin:pw@nas/photos", "http://nas/photos"],
    ["https://user@www.example.com:8443/a", "https://www.example.com:8443/a"],
    // 後面的 @ 是網址的一部分
    ["https://example.com/@user", "https://example.com/@user"],
    ["https://example.com?mail=a@b.c", "https://example.com?mail=a@b.c"],
    ["file:///books/a@b/c.html", "file:///books/a@b/c.html"],
  ])("%s 的網址是 %s", async (url, expected) => {
    browser.tabs.query.mockResolvedValue([{ id: 7, url, title: "t" }]);

    await expect(getCurTab()).resolves.toEqual({
      id: 7,
      url: expected,
      title: "t",
    });
  });

  test("沒有分頁、讀不到網址時照舊", async () => {
    browser.tabs.query.mockResolvedValueOnce([]);
    await expect(getCurTab()).resolves.toBeUndefined();
    await expect(getCurTab()).resolves.toEqual({ id: 7 });
  });
});

describe("sendTopFrameMsg", () => {
  test("只送給頂層 frame（frameId 0）", async () => {
    const reply = { rule: { transOpen: "true" }, setting: {} };
    browser.tabs.sendMessage.mockResolvedValue(reply);

    await expect(sendTopFrameMsg(ACTION, ARGS)).resolves.toBe(reply);

    expect(browser.tabs.sendMessage).toHaveBeenCalledTimes(1);
    expect(browser.tabs.sendMessage).toHaveBeenCalledWith(
      7,
      { action: ACTION, args: ARGS },
      { frameId: 0 }
    );
  });

  test.each([
    NO_RECEIVER,
    "Receiving end does not exist.",
    "Could not establish connection.",
  ])("頂層 frame 沒有接收端（%s）時退回廣播", async (message) => {
    const reply = { rule: {}, setting: {} };
    browser.tabs.sendMessage
      .mockRejectedValueOnce(new Error(message))
      .mockResolvedValueOnce(reply);

    await expect(sendTopFrameMsg(ACTION, ARGS)).resolves.toBe(reply);

    expect(browser.tabs.sendMessage).toHaveBeenCalledTimes(2);
    // 退回的廣播不帶 frameId，與 sendTabMsg 相同
    expect(browser.tabs.sendMessage.mock.calls[1]).toEqual([
      7,
      { action: ACTION, args: ARGS },
    ]);
  });

  test("退回廣播也沒有接收端時靜默回傳 undefined", async () => {
    browser.tabs.sendMessage.mockRejectedValue(new Error(NO_RECEIVER));

    await expect(sendTopFrameMsg(ACTION)).resolves.toBeUndefined();
    expect(browser.tabs.sendMessage).toHaveBeenCalledTimes(2);
  });

  test("其他錯誤原樣丟出，不再廣播", async () => {
    browser.tabs.sendMessage.mockRejectedValue(new Error("boom"));

    await expect(sendTopFrameMsg(ACTION)).rejects.toThrow("boom");
    expect(browser.tabs.sendMessage).toHaveBeenCalledTimes(1);
  });

  test("退回廣播時的其他錯誤也原樣丟出", async () => {
    browser.tabs.sendMessage
      .mockRejectedValueOnce(new Error(NO_RECEIVER))
      .mockRejectedValueOnce(new Error("boom"));

    await expect(sendTopFrameMsg(ACTION)).rejects.toThrow("boom");
  });

  test("沒有作用中的分頁時什麼都不送", async () => {
    browser.tabs.query.mockResolvedValue([]);

    await expect(sendTopFrameMsg(ACTION)).resolves.toBeUndefined();
    expect(browser.tabs.sendMessage).not.toHaveBeenCalled();
  });
});

describe("sendTabMsg", () => {
  test("廣播給分頁裡所有 frame（不帶 frameId）", async () => {
    browser.tabs.sendMessage.mockResolvedValue("ok");

    await expect(sendTabMsg(ACTION, ARGS)).resolves.toBe("ok");
    expect(browser.tabs.sendMessage.mock.calls[0]).toEqual([
      7,
      { action: ACTION, args: ARGS },
    ]);
  });

  test("沒有接收端時靜默回傳 undefined", async () => {
    browser.tabs.sendMessage.mockRejectedValue(new Error(NO_RECEIVER));

    await expect(sendTabMsg(ACTION)).resolves.toBeUndefined();
  });

  test("其他錯誤原樣丟出", async () => {
    browser.tabs.sendMessage.mockRejectedValue(new Error("boom"));

    await expect(sendTabMsg(ACTION)).rejects.toThrow("boom");
  });
});

// Chrome 原生 runtime.onMessage（瀏覽器已內建 browser 物件時，webextension-polyfill 不會接手）：
// 背景頁回傳的 Promise 被拒絕時，發送端拿到的是 "Uncaught Error: <原訊息>"，錯誤名稱也一律變成 Error。
// 不還原的話，HTTP 狀態解析不到（400/402 照樣重試、429 不冷卻），AbortError 也被當成一般錯誤。
describe("sendBgMsg", () => {
  test("把背景頁的回覆原樣傳回", async () => {
    browser.runtime.sendMessage.mockResolvedValue({ ok: 1 });

    await expect(sendBgMsg(ACTION, ARGS)).resolves.toEqual({ ok: 1 });
    expect(browser.runtime.sendMessage).toHaveBeenCalledWith({
      action: ACTION,
      args: ARGS,
    });
  });

  test("去掉 Chrome 加的 Uncaught Error: 前綴，HTTP 錯誤的 JSON 才讀得到", async () => {
    const json = JSON.stringify({ url: "", status: 400, response: "bad" });
    browser.runtime.sendMessage.mockRejectedValue(
      new Error(`Uncaught Error: ${json}`)
    );

    const err = await sendBgMsg(ACTION, ARGS).catch((e) => e);

    expect(err).toBeInstanceOf(Error);
    expect(err.message).toBe(json);
    expect(err.name).toBe("Error");
  });

  test.each([
    ["AbortError", "The operation was aborted."],
    ["TimeoutError", "signal timed out"],
    ["TypeError", "Failed to fetch"],
  ])("還原錯誤名稱（%s）", async (name, message) => {
    browser.runtime.sendMessage.mockRejectedValue(
      new Error(`Uncaught ${name}: ${message}`)
    );

    const err = await sendBgMsg(ACTION, ARGS).catch((e) => e);

    expect(err.name).toBe(name);
    expect(err.message).toBe(message);
  });

  test("沒有前綴的錯誤（webextension-polyfill、Firefox）原樣丟出", async () => {
    const original = new Error("boom");
    browser.runtime.sendMessage.mockRejectedValue(original);

    await expect(sendBgMsg(ACTION, ARGS)).rejects.toBe(original);
  });
});

describe("normalizeBgError", () => {
  test.each([null, undefined, "text", { message: 1 }])(
    "不是帶字串訊息的錯誤時原樣回傳（%p）",
    (value) => {
      expect(normalizeBgError(value)).toBe(value);
    }
  );

  test("非 Error 的拒絕值（Uncaught <文字>）也去掉前綴", () => {
    expect(normalizeBgError(new Error("Uncaught plain text")).message).toBe(
      "plain text"
    );
  });

  test("保留原本的錯誤當 cause", () => {
    const original = new Error("Uncaught Error: x");
    expect(normalizeBgError(original).cause).toBe(original);
  });
});

// 背景頁這一端：Chrome 原生的訊息通道只帶得回「原生 Error」的訊息，
// fetch 逾時、取消丟出的 DOMException 要先換成同名的 Error
describe("toBgMessageError", () => {
  test.each([
    ["TimeoutError", "The operation timed out."],
    ["AbortError", "The operation was aborted."],
  ])("DOMException（%s）換成同名、同訊息的 Error", (name, message) => {
    const original = new DOMException(message, name);

    const error = toBgMessageError(original);

    expect(Object.prototype.toString.call(error)).toBe("[object Error]");
    expect(error.name).toBe(name);
    expect(error.message).toBe(message);
    expect(error.cause).toBe(original);
  });

  // Chrome 交回發送端的訊息是 "Uncaught <名稱>: <訊息>"；經 normalizeBgError 還原後名稱還在
  test("換過的錯誤經訊息通道來回一趟，名稱與訊息都還原得回來", () => {
    const sent = toBgMessageError(
      new DOMException("The operation timed out.", "TimeoutError")
    );
    const received = normalizeBgError(new Error(`Uncaught ${String(sent)}`));

    expect(received.name).toBe("TimeoutError");
    expect(received.message).toBe("The operation timed out.");
  });

  // 較舊的 Chrome 沒有內建 browser 物件，訊息通道由 webextension-polyfill 包裝：
  // 背景頁拒絕的錯誤只有 message 交回發送端（new Error(reply.message)），名稱要寫在訊息裡才過得去
  describe("通道由 webextension-polyfill 包裝時", () => {
    const original = { chrome: globalThis.chrome, browser: globalThis.browser };

    beforeEach(() => {
      globalThis.chrome = { runtime: { id: "cocogo" } };
      delete globalThis.browser;
    });

    afterEach(() => {
      Object.entries(original).forEach(([key, value]) => {
        if (value === undefined) {
          delete globalThis[key];
        } else {
          globalThis[key] = value;
        }
      });
    });

    test("名稱寫進訊息，發送端只拿到 message 也還原得回來", () => {
      const sent = toBgMessageError(
        new DOMException("signal timed out", "TimeoutError")
      );
      // polyfill 交回發送端的錯誤
      const received = normalizeBgError(new Error(sent.message));

      expect(sent.name).toBe("TimeoutError");
      expect(received.name).toBe("TimeoutError");
      expect(received.message).toBe("signal timed out");
    });

    test("本來就是 Error 的（HTTP 錯誤）訊息不動", () => {
      const plain = new Error('{"status":429}');

      expect(toBgMessageError(plain)).toBe(plain);
      expect(plain.message).toBe('{"status":429}');
    });

    test("名稱不像錯誤型別的不寫進訊息", () => {
      const error = toBgMessageError({ message: "boom", name: "weird name" });

      expect(error.message).toBe("boom");
    });

    test("瀏覽器內建 browser 物件時（原生通道）訊息不加前綴", () => {
      globalThis.browser = { runtime: { id: "cocogo" } };

      const sent = toBgMessageError(
        new DOMException("signal timed out", "TimeoutError")
      );

      expect(sent.name).toBe("TimeoutError");
      expect(sent.message).toBe("signal timed out");
    });
  });

  test("本來就是 Error 的原樣回傳", () => {
    const plain = new Error('{"status":429}');
    const typed = new TypeError("Failed to fetch");
    class HttpError extends Error {}
    const custom = new HttpError("boom");

    expect(toBgMessageError(plain)).toBe(plain);
    expect(toBgMessageError(typed)).toBe(typed);
    expect(toBgMessageError(custom)).toBe(custom);
  });

  test.each([null, undefined, "text", 42, { code: 1 }])(
    "沒有訊息可帶的值原樣回傳（%p）",
    (value) => {
      expect(toBgMessageError(value)).toBe(value);
    }
  );

  test("像錯誤的一般物件也換成 Error，名稱不是字串時維持 Error", () => {
    const error = toBgMessageError({ message: "boom", name: 7 });

    expect(Object.prototype.toString.call(error)).toBe("[object Error]");
    expect(error.name).toBe("Error");
    expect(error.message).toBe("boom");
  });
});
