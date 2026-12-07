/**
 * XMLHttpRequest 拦截注入器
 * 主要用于重写原生的 XMLHttpRequest.prototype.open，拦截页面中的特定请求（例如 YouTube 的 `timedtext` 歌词/字幕接口）。
 * 拦截成功后，它会监听加载事件，并通过安全信道将字幕原始响应文本派发给上层 Content Script，以实现视频/音频双语字幕渲染。
 *
 * 什麼時候裝上：
 * - Chrome／Edge 版由背景頁照設定登記，在 YouTube 網頁一開始（document_start、MAIN world）就執行這個檔案，
 *   比播放器的第一個字幕請求早（條件和內容腳本注入時相同，見 subtitle/youtubeCaptionHook.js）。
 *   打開影片時 CC 已經開著，播放器會在網頁載入初期就要字幕；以前只靠內容腳本之後再注入
 *   （要等網頁載入完與讀完設定），常常晚了一步，那份字幕沒攔到，選單就一直停在「等待字幕中 [0%]」，
 *   要使用者把 CC 關掉再打開。
 * - 內容腳本照舊會用 <script> 再注入同一個檔案（Firefox、油猴版沒有提早登記）；已經裝過就直接結束，
 *   不會把 open 再包一層、讓每份字幕送兩次。
 *
 * 字幕回應來的時候內容腳本可能還沒開始聽，所以這裡記住最後一份；內容腳本準備好、或 YouTube 站內換完頁之後，
 * 會送 COCOGO_XHR_REPLAY_YOUTUBE（帶 videoId）來要，同一部影片的就再送一次。
 * 重送的是頁面裡已經拿到的那份回應，不會多送任何網路請求。
 *
 * ⚠️ 注入器以 toString 序列化送進頁面，不可帶 istanbul 計數器（否則 --coverage 時
 *    頁面腳本會 ReferenceError），所以函式前標了 istanbul ignore next，不要拿掉。
 *    也因為會被序列化，函式裡不能用到模組範圍的變數或 import。
 */
export const XMLHttpRequestInjector = /* istanbul ignore next */ () => {
  try {
    // 同一個頁面只裝一次（背景頁提早登記的和內容腳本注入的 <script> 跑的是同一份）
    const installedKey = Symbol.for("cocogo.youtube.timedtext");
    if (window[installedKey]) return;
    window[installedKey] = true;

    // ⚠️ 必须与 src/config/msg.js 的 MSG_XHR_DATA_YOUTUBE、MSG_XHR_REPLAY_YOUTUBE 保持一致。
    //    注入器以序列化方式送入页面环境，无法 import 常量，故只能硬编码。
    //    两处不同步会导致 YouTube 字幕拦截「静默失效」。
    const dataType = "COCOGO_XHR_DATA_YOUTUBE";
    const replayType = "COCOGO_XHR_REPLAY_YOUTUBE";
    // 最後一份字幕回應；只留一份，換影片後被新的蓋掉
    let lastData = null;

    // 向主应用派发字幕数据，使用了安全的原点限制 (window.location.origin)
    const post = (data) => window.postMessage(data, window.location.origin);

    const originalOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (...args) {
      const url = args[1];
      // 匹配 YouTube 的 timedtext 字幕网络请求链接
      if (typeof url === "string" && url.includes("timedtext")) {
        this.addEventListener("load", function () {
          // REVIEW: 接口拦截不完全风险。
          // 目前仅重写拦截了 `XMLHttpRequest` 对象，但这极易因网页底层升级或使用了 `fetch` API 获取字幕而失效。
          // 许多现代网页应用正在用 `fetch` 全面替代 `XHR`。
          // 推荐同步劫持 `window.fetch` 方法，以实现对不同 HTTP 请求客户端的完整兼容拦截。
          const data = {
            type: dataType,
            url: this.responseURL,
            response: this.responseText,
          };
          lastData = data;
          post(data);
        });
      }
      return originalOpen.apply(this, args);
    };

    // 內容腳本來要字幕：只回同一個視窗送來的請求，只重送同一部影片的那份
    window.addEventListener("message", (event) => {
      const request = event.data;
      if (
        event.source !== window ||
        !request ||
        request.type !== replayType ||
        !lastData ||
        typeof request.videoId !== "string"
      ) {
        return;
      }
      try {
        if (new URL(lastData.url).searchParams.get("v") !== request.videoId) {
          return;
        }
      } catch (err) {
        return;
      }
      post(lastData);
    });
  } catch (err) {
    console.log("XMLHttpRequestInjector", err);
  }
};
