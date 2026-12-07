/**
 * 注入器守門測試：這些函式會被 String(fn) 序列化，以行內 <script> 送進頁面環境執行。
 *
 * 跑 --coverage 時 istanbul 會在函式本體插入 cov_xxx() 計數器，而 cov_xxx 只存在於模組範圍，
 * 頁面裡的 <script> 一執行就丟 ReferenceError，讓開了 scanAll 的翻譯測試整批失敗。
 * 所以每個序列化函式前都加了 istanbul ignore next；這裡的計數器檢查只在 --coverage 下才有意義，
 * 平常執行時則確認行內注入真的能跑、真的會通知 Shadow Root 建立。
 */
import { injectJs, INJECTOR } from "./index";
import { shadowRootInjector } from "./shadowroot";
import { XMLHttpRequestInjector } from "./xmlhttp";
import { injectScript } from "../libs/gm";

// 非擴充功能（油猴）路徑才會把函式序列化成行內腳本
jest.mock("../libs/client", () => ({ isExt: false }));
jest.mock("../libs/browser", () => ({ browser: undefined }));
// gm.js 經 fetch.js 會載入只能在擴充功能裡跑的 webextension-polyfill；這裡只需要 injectScript
jest.mock("../libs/fetch", () => ({ fetchGM: jest.fn() }));

const SERIALISED = [
  ["shadowRootInjector", shadowRootInjector],
  ["XMLHttpRequestInjector", XMLHttpRequestInjector],
  ["injectScript (gm.js)", injectScript],
];

const INJECT_ID = "cocogo-test-inject-shadowroot";

const originalAttachShadow = Element.prototype.attachShadow;
const originalXhrOpen = XMLHttpRequest.prototype.open;

let pageErrors;
const recordPageError = (event) => {
  pageErrors.push(event.error || event.message);
};

beforeEach(() => {
  pageErrors = [];
  window.addEventListener("error", recordPageError);
});

afterEach(() => {
  window.removeEventListener("error", recordPageError);
  // 注入器會改寫全域原型，一定要還原，避免汙染同一個 worker 的其他測試檔
  Element.prototype.attachShadow = originalAttachShadow;
  XMLHttpRequest.prototype.open = originalXhrOpen;
  document.getElementById(INJECT_ID)?.remove();
  document.body.innerHTML = "";
});

describe("序列化進頁面的注入器", () => {
  test.each(SERIALISED)("%s 的原始碼不含 istanbul 計數器", (_name, fn) => {
    expect(typeof fn).toBe("function");
    expect(String(fn)).not.toMatch(/cov_\w+/);
  });

  test("油猴路徑注入 shadowroot 注入器：行內腳本能執行，attachShadow 會通知頁面", async () => {
    injectJs(INJECTOR.shadowroot, INJECT_ID);

    const script = document.getElementById(INJECT_ID);
    expect(script).not.toBeNull();
    expect(script.tagName).toBe("SCRIPT");
    expect(script.textContent).toBe(`(${shadowRootInjector})()`);
    expect(pageErrors).toEqual([]);
    // 腳本真的跑了：attachShadow 已被替換
    expect(Element.prototype.attachShadow).not.toBe(originalAttachShadow);

    const received = new Promise((resolve) => {
      const onMessage = (event) => {
        if (event.data?.type !== "KISS_SHADOW_ROOT_CREATED") return;
        window.removeEventListener("message", onMessage);
        resolve(event.data);
      };
      window.addEventListener("message", onMessage);
    });

    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = host.attachShadow({ mode: "open" });

    expect(root).toBe(host.shadowRoot);
    await expect(received).resolves.toEqual({
      type: "KISS_SHADOW_ROOT_CREATED",
    });
    expect(pageErrors).toEqual([]);
  });

  test("油猴路徑注入字幕攔截器：序列化後照樣能執行，XMLHttpRequest.open 換成攔截的版本", () => {
    const id = "cocogo-test-inject-subtitle";
    const installedKey = Symbol.for("cocogo.youtube.timedtext");
    try {
      injectJs(INJECTOR.subtitle, id);

      expect(document.getElementById(id)?.textContent).toBe(
        `(${XMLHttpRequestInjector})()`
      );
      // 用到模組範圍的變數的話，序列化後在頁面裡會 ReferenceError
      expect(pageErrors).toEqual([]);
      expect(XMLHttpRequest.prototype.open).not.toBe(originalXhrOpen);
      expect(window[installedKey]).toBe(true);
    } finally {
      document.getElementById(id)?.remove();
      delete window[installedKey];
    }
  });

  test("同一個 id 不會重複注入", () => {
    injectJs(INJECTOR.shadowroot, INJECT_ID);
    const patched = Element.prototype.attachShadow;

    injectJs(INJECTOR.shadowroot, INJECT_ID);

    expect(document.querySelectorAll(`#${INJECT_ID}`)).toHaveLength(1);
    // 沒有再包一層
    expect(Element.prototype.attachShadow).toBe(patched);
  });

  test("未知的注入器名稱什麼都不做", () => {
    injectJs("not-an-injector.js", INJECT_ID);
    expect(document.getElementById(INJECT_ID)).toBeNull();
  });
});
