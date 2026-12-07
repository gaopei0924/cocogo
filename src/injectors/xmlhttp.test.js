/**
 * YouTube 字幕攔截器（injectors/xmlhttp.js）。
 *
 * Chrome 版在 YouTube 頁面一開始就裝上這個攔截器，內容腳本要晚很多才開始聽；
 * 打開影片時 CC 已經開著的話，第一份字幕在那之前就回來了。這裡確認攔截器記得那份字幕、
 * 內容腳本來要時再送一次，而且不會為此多送任何請求。
 *
 * jsdom 的 postMessage 不帶 event.source，這裡換成跟瀏覽器一樣帶上 source 的版本；
 * XMLHttpRequest 換成不連網路的替身，由測試決定回應什麼、什麼時候回應。
 */
import { XMLHttpRequestInjector } from "./xmlhttp";
import { MSG_XHR_DATA_YOUTUBE, MSG_XHR_REPLAY_YOUTUBE } from "../config";

const INSTALLED_KEY = Symbol.for("cocogo.youtube.timedtext");
const timedTextUrl = (videoId) =>
  `/api/timedtext?v=${videoId}&lang=en&fmt=json3&pot=POT`;
const responseFor = (videoId) =>
  JSON.stringify({ events: [{ tStartMs: 0, segs: [{ utf8: videoId }] }] });

// 不連網路的 XMLHttpRequest 替身：記下每一個建立的請求，respond() 模擬回應到了
class FakeXhr {
  static instances = [];

  constructor() {
    this.listeners = {};
    FakeXhr.instances.push(this);
  }

  open(method, url) {
    this.method = method;
    this.url = url;
  }

  addEventListener(type, listener) {
    this.listeners[type] = [...(this.listeners[type] || []), listener];
  }

  send() {}

  respond(text) {
    this.responseURL = new URL(this.url, "https://www.youtube.com").href;
    this.responseText = text;
    (this.listeners.load || []).forEach((listener) => listener.call(this, {}));
  }
}

// 攔截器會改寫替身的 open，每個測試結束要換回來，否則下一個測試會包上好幾層
const fakeOpen = FakeXhr.prototype.open;

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

let originalXhr;
let originalPostMessage;
let windowListeners;
let received;

// 頁面上的播放器送出一個請求，回應立刻回來
function playerRequest(url, response) {
  const xhr = new XMLHttpRequest();
  xhr.open("GET", url);
  xhr.send();
  xhr.respond(response);
  return xhr;
}

// 內容腳本（或其他來源）送來的請求
function askForReplay(data, source = window) {
  window.dispatchEvent(new MessageEvent("message", { data, source }));
}

const startListening = () =>
  window.addEventListener("message", (event) => {
    if (event.data?.type === MSG_XHR_DATA_YOUTUBE) received.push(event.data);
  });

beforeEach(() => {
  FakeXhr.instances = [];
  received = [];
  originalXhr = window.XMLHttpRequest;
  originalPostMessage = window.postMessage;
  window.XMLHttpRequest = FakeXhr;
  // 跟瀏覽器一樣：訊息非同步送到同一個視窗，source 是送出的視窗
  window.postMessage = (data) => {
    setTimeout(() => {
      window.dispatchEvent(
        new MessageEvent("message", { data, source: window })
      );
    }, 0);
  };

  // 攔截器在 window 上的監聽不會自己移除，記下來在測試結束時拆掉
  windowListeners = [];
  const addEventListener = window.addEventListener.bind(window);
  jest
    .spyOn(window, "addEventListener")
    .mockImplementation((type, listener, options) => {
      windowListeners.push([type, listener, options]);
      addEventListener(type, listener, options);
    });
});

afterEach(() => {
  jest.restoreAllMocks();
  windowListeners.forEach(([type, listener, options]) =>
    window.removeEventListener(type, listener, options)
  );
  FakeXhr.prototype.open = fakeOpen;
  window.XMLHttpRequest = originalXhr;
  window.postMessage = originalPostMessage;
  delete window[INSTALLED_KEY];
});

describe("YouTube 字幕攔截器", () => {
  test("訊息類型和 config/msg.js 的常數一致（注入器不能 import，只能硬寫）", () => {
    const source = String(XMLHttpRequestInjector);
    expect(source).toContain(`"${MSG_XHR_DATA_YOUTUBE}"`);
    expect(source).toContain(`"${MSG_XHR_REPLAY_YOUTUBE}"`);
  });

  test("字幕回應照舊送給內容腳本", async () => {
    XMLHttpRequestInjector();
    startListening();

    playerRequest(timedTextUrl("abc123"), responseFor("abc123"));
    await flush();

    expect(received).toEqual([
      {
        type: MSG_XHR_DATA_YOUTUBE,
        url: `https://www.youtube.com${timedTextUrl("abc123")}`,
        response: responseFor("abc123"),
      },
    ]);
  });

  test("內容腳本開始聽之前就回來的字幕，來要時再送一次，不多送請求", async () => {
    XMLHttpRequestInjector();
    // 頁面一載入、CC 已經開著：播放器馬上要字幕，這時還沒有人在聽
    playerRequest(timedTextUrl("abc123"), responseFor("abc123"));
    await flush();
    expect(received).toEqual([]);

    startListening();
    askForReplay({ type: MSG_XHR_REPLAY_YOUTUBE, videoId: "abc123" });
    await flush();

    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({
      type: MSG_XHR_DATA_YOUTUBE,
      response: responseFor("abc123"),
    });
    // 重送的是頁面裡已經拿到的回應：除了播放器自己那一個，沒有新的請求
    expect(FakeXhr.instances).toHaveLength(1);
  });

  test("只留最後一份；要的是別部影片時不回", async () => {
    XMLHttpRequestInjector();
    playerRequest(timedTextUrl("first"), responseFor("first"));
    playerRequest(timedTextUrl("second"), responseFor("second"));
    await flush();
    startListening();

    askForReplay({ type: MSG_XHR_REPLAY_YOUTUBE, videoId: "first" });
    await flush();
    expect(received).toEqual([]);

    askForReplay({ type: MSG_XHR_REPLAY_YOUTUBE, videoId: "second" });
    await flush();
    expect(received.map((data) => data.response)).toEqual([
      responseFor("second"),
    ]);
  });

  test("別的視窗送來的、沒帶影片 ID 的、類型不對的請求都不理", async () => {
    XMLHttpRequestInjector();
    playerRequest(timedTextUrl("abc123"), responseFor("abc123"));
    await flush();
    startListening();

    askForReplay({ type: MSG_XHR_REPLAY_YOUTUBE, videoId: "abc123" }, null);
    askForReplay({ type: MSG_XHR_REPLAY_YOUTUBE });
    askForReplay({ type: MSG_XHR_REPLAY_YOUTUBE, videoId: ["abc123"] });
    askForReplay({ type: "SOMETHING_ELSE", videoId: "abc123" });
    askForReplay("COCOGO_XHR_REPLAY_YOUTUBE");
    await flush();

    expect(received).toEqual([]);
  });

  test("還沒收到任何字幕時，來要也不回", async () => {
    XMLHttpRequestInjector();
    startListening();

    askForReplay({ type: MSG_XHR_REPLAY_YOUTUBE, videoId: "abc123" });
    await flush();

    expect(received).toEqual([]);
  });

  test("不是字幕的請求不經手、也不記住", async () => {
    XMLHttpRequestInjector();
    startListening();

    const xhr = playerRequest("/api/stats/watchtime?v=abc123", "{}");
    askForReplay({ type: MSG_XHR_REPLAY_YOUTUBE, videoId: "abc123" });
    await flush();

    expect(xhr.listeners.load).toBeUndefined();
    expect(received).toEqual([]);
  });

  test("跑兩次（背景頁提早登記的，再加上內容腳本注入的 <script>）只包一層", async () => {
    XMLHttpRequestInjector();
    const patched = XMLHttpRequest.prototype.open;
    XMLHttpRequestInjector();
    expect(XMLHttpRequest.prototype.open).toBe(patched);
    startListening();

    playerRequest(timedTextUrl("abc123"), responseFor("abc123"));
    await flush();
    expect(received).toHaveLength(1);

    askForReplay({ type: MSG_XHR_REPLAY_YOUTUBE, videoId: "abc123" });
    await flush();
    expect(received).toHaveLength(2);
  });
});
