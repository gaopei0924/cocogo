/**
 * XMLHttpRequest 拦截注入器
 * 主要用于重写原生的 XMLHttpRequest.prototype.open，拦截页面中的特定请求（例如 YouTube 的 `timedtext` 歌词/字幕接口）。
 * 拦截成功后，它会监听加载事件，并通过安全信道将字幕原始响应文本派发给上层 Content Script，以实现视频/音频双语字幕渲染。
 *
 * ⚠️ 注入器以 toString 序列化送進頁面，不可帶 istanbul 計數器（否則 --coverage 時
 *    頁面腳本會 ReferenceError），所以函式前標了 istanbul ignore next，不要拿掉。
 */
export const XMLHttpRequestInjector = /* istanbul ignore next */ () => {
  try {
    const originalOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (...args) {
      const url = args[1];
      // 匹配 YouTube 的 timedtext 字幕网络请求链接
      if (typeof url === "string" && url.includes("timedtext")) {
        this.addEventListener("load", function () {
          // 向主应用派发字幕数据，使用了安全的原点限制 (window.location.origin)
          // REVIEW: 接口拦截不完全风险。
          // 目前仅重写拦截了 `XMLHttpRequest` 对象，但这极易因网页底层升级或使用了 `fetch` API 获取字幕而失效。
          // 许多现代网页应用正在用 `fetch` 全面替代 `XHR`。
          // 推荐同步劫持 `window.fetch` 方法，以实现对不同 HTTP 请求客户端的完整兼容拦截。
          window.postMessage(
            {
              // ⚠️ 必须与 src/config/msg.js 的 MSG_XHR_DATA_YOUTUBE 保持一致。
              //    注入器以序列化方式送入页面环境，无法 import 常量，故只能硬编码。
              //    两处不同步会导致 YouTube 字幕拦截「静默失效」。
              type: "COCOGO_XHR_DATA_YOUTUBE",
              url: this.responseURL,
              response: this.responseText,
            },
            window.location.origin
          );
        });
      }
      return originalOpen.apply(this, args);
    };
  } catch (err) {
    console.log("XMLHttpRequestInjector", err);
  }
};
