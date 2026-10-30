/**
 * iframe 轉發訊息的 targetOrigin：能確定子 iframe 來源時一律指定具體來源，
 * 只有無法確定時才退回 "*"（此時轉發內容已由 TranslatorManager 去除敏感資料）。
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

  test("uses the src origin for a cross-origin frame", () => {
    expect(
      resolveFrameTargetOrigin(
        crossOriginFrame({ src: "https://ads.example/frame?id=1#x" })
      )
    ).toBe("https://ads.example");
    expect(
      resolveFrameTargetOrigin(
        crossOriginFrame({ src: "http://localhost:8080/embed" })
      )
    ).toBe("http://localhost:8080");
  });

  test("uses the creator origin for a blob: frame", () => {
    expect(
      resolveFrameTargetOrigin(
        crossOriginFrame({ src: "blob:https://reader.example/1234-5678" })
      )
    ).toBe("https://reader.example");
  });

  test("keeps the src origin for a sandbox that allows same-origin", () => {
    expect(
      resolveFrameTargetOrigin(
        crossOriginFrame({
          src: "https://embed.example/",
          sandbox: "allow-scripts allow-same-origin",
        })
      )
    ).toBe("https://embed.example");
  });

  test("falls back to * for an opaque-origin sandboxed frame", () => {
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
        crossOriginFrame({ src: "https://embed.example/", sandbox: "" })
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

  test("posts to every iframe with a specific targetOrigin", () => {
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
      "https://cdn.example"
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
    expect(spy.mock.calls[0][1]).not.toBe("*");
  });

  test("never uses * for a cross-origin frame whose src is known", () => {
    const frame = crossOriginFrame({ src: "https://ads.example/frame" });
    jest.spyOn(document, "querySelectorAll").mockReturnValue([frame]);

    sendIframeMsg("toggle_translate");

    expect(frame.contentWindow.postMessage).toHaveBeenCalledWith(
      { action: "toggle_translate", args: undefined },
      "https://ads.example"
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
