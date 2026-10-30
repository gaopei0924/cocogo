/**
 * iframe 轉發訊息的 targetOrigin：只有讀得到子 iframe 的實際來源（同源）時才指定具體來源，
 * 跨源一律用 "*"（轉發內容已由 TranslatorManager 去除敏感資料）。
 * 不能用 src 推測：src 只是初始網址，iframe 轉址或在框內導覽後，瀏覽器會靜默丟棄訊息。
 */
jest.mock("./log", () => ({ kissLog: jest.fn() }));

const { kissLog } = require("./log");
const { resolveFrameTargetOrigin, sendIframeMsg } = require("./iframe");

// 模擬跨源 iframe：讀取 contentWindow.location 會丟 SecurityError
const crossOriginFrame = ({ src = "", sandbox = null } = {}) => ({
  src,
  getAttribute: (name) => (name === "sandbox" ? sandbox : null),
  contentWindow: {
    get location() {
      throw new DOMException("Blocked a frame", "SecurityError");
    },
    postMessage: jest.fn(),
  },
});

// 模擬讀得到 location 的同源 iframe。瀏覽器中 about:blank / srcdoc iframe 會繼承建立者的
// 來源；jsdom 沒有實作這個繼承（回報 "null"），所以這裡用替身而不是真的 iframe 元素。
const readableFrame = (origin, { src = "" } = {}) => ({
  src,
  getAttribute: () => null,
  contentWindow: { location: { origin }, postMessage: jest.fn() },
});

const PAGE_ORIGIN = "https://book.example";

describe("resolveFrameTargetOrigin", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  test("uses the frame's real origin when it is readable (same-origin, about:blank)", () => {
    expect(resolveFrameTargetOrigin(readableFrame(PAGE_ORIGIN))).toBe(
      PAGE_ORIGIN
    );
    // 讀得到的實際來源優先於 src（src 屬性不會隨著 iframe 內的導覽更新）
    expect(
      resolveFrameTargetOrigin(
        readableFrame(PAGE_ORIGIN, { src: "https://old.example/" })
      )
    ).toBe(PAGE_ORIGIN);
  });

  // 回歸：src 屬性停在初始網址，實際文件可能已轉址（http→https、裸網域→www、語系或 SSO 轉址）
  //       或在框內導覽到別的網站。若拿 src 的來源當 targetOrigin，瀏覽器會比對失敗、靜默丟棄訊息。
  test("does not guess from src when a cross-origin frame may have redirected", () => {
    const redirected = crossOriginFrame({ src: "http://example.com/embed" });
    // 實際文件位於 https://www.example.com，跨源讀不到；唯一能送達的寫法是 "*"
    expect(resolveFrameTargetOrigin(redirected)).toBe("*");
    expect(
      resolveFrameTargetOrigin(
        crossOriginFrame({ src: "https://ads.example/frame?id=1#x" })
      )
    ).toBe("*");
    expect(
      resolveFrameTargetOrigin(
        crossOriginFrame({ src: "blob:https://reader.example/1234-5678" })
      )
    ).toBe("*");
  });

  test("uses * for sandboxed frames that cannot be read", () => {
    expect(
      resolveFrameTargetOrigin(
        crossOriginFrame({
          src: "https://embed.example/",
          sandbox: "allow-scripts",
        })
      )
    ).toBe("*");
    expect(
      resolveFrameTargetOrigin(
        crossOriginFrame({
          src: "https://embed.example/",
          sandbox: "allow-scripts allow-same-origin",
        })
      )
    ).toBe("*");
  });

  test("falls back to * when the origin cannot be known", () => {
    // 先建立成 about:blank 再被腳本導向跨源頁面：src 屬性是空的
    expect(resolveFrameTargetOrigin(crossOriginFrame({ src: "" }))).toBe("*");
    expect(
      resolveFrameTargetOrigin(crossOriginFrame({ src: "data:text/html,hi" }))
    ).toBe("*");
    expect(
      resolveFrameTargetOrigin(crossOriginFrame({ src: "not a url" }))
    ).toBe("*");
  });

  test("treats a readable opaque origin ('null') as unknown", () => {
    const frame = {
      src: "",
      getAttribute: () => null,
      contentWindow: { location: { origin: "null" } },
    };
    expect(resolveFrameTargetOrigin(frame)).toBe("*");
  });
});

describe("sendIframeMsg", () => {
  afterEach(() => {
    jest.restoreAllMocks();
    document.body.innerHTML = "";
  });

  test("posts to every iframe: exact origin when readable, * for cross-origin", () => {
    const sameOrigin = readableFrame(PAGE_ORIGIN);
    const crossOrigin = crossOriginFrame({ src: "https://cdn.example/x" });
    jest
      .spyOn(document, "querySelectorAll")
      .mockReturnValue([sameOrigin, crossOrigin]);

    sendIframeMsg("toggle_translate", { toLang: "ja" });

    const message = { action: "toggle_translate", args: { toLang: "ja" } };
    expect(sameOrigin.contentWindow.postMessage).toHaveBeenCalledWith(
      message,
      PAGE_ORIGIN
    );
    expect(crossOrigin.contentWindow.postMessage).toHaveBeenCalledWith(
      message,
      "*"
    );
  });

  test("works with real iframe elements in the document", () => {
    const frame = document.createElement("iframe");
    frame.src = "https://embed.example/page";
    document.body.appendChild(frame);
    const spy = jest
      .spyOn(frame.contentWindow, "postMessage")
      .mockImplementation(() => {});

    sendIframeMsg("toggle_translate");

    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith(
      { action: "toggle_translate", args: undefined },
      resolveFrameTargetOrigin(frame)
    );
  });

  test("one failing frame does not stop the broadcast and is logged", () => {
    const broken = crossOriginFrame({ src: "https://a.example/" });
    broken.contentWindow.postMessage.mockImplementation(() => {
      throw new DOMException("could not be cloned", "DataCloneError");
    });
    const detached = { src: "", getAttribute: () => null, contentWindow: null };
    const healthy = crossOriginFrame({ src: "https://b.example/" });
    jest
      .spyOn(document, "querySelectorAll")
      .mockReturnValue([broken, detached, healthy]);

    expect(() => sendIframeMsg("toggle_translate")).not.toThrow();
    expect(healthy.contentWindow.postMessage).toHaveBeenCalledTimes(1);
    expect(kissLog).toHaveBeenCalled();
  });
});
