import React from "react";
import ReactDOM from "react-dom/client";
import createCache from "@emotion/cache";
import { CacheProvider } from "@emotion/react";
import Slection from "../views/Selection";
import { shieldUntrustedEvents } from "./trustedEvent";
import {
  DEFAULT_TRANBOX_SETTING,
  APP_CONSTS,
  resolveApiPromptList,
} from "../config";

function resolvePromptProps(props = {}) {
  return {
    ...props,
    transApis: resolveApiPromptList(
      props.transApis,
      props.prompts,
      props.subtitleSetting
    ),
  };
}

export class TransboxManager {
  #container = null;
  #reactRoot = null;
  #shadowContainer = null;
  #cache = null;
  #props = {};

  constructor(initialProps = {}) {
    this.#props = resolvePromptProps(initialProps);

    const { tranboxSetting = DEFAULT_TRANBOX_SETTING } = this.#props;
    if (tranboxSetting?.transOpen) {
      this.enable();
    }
  }

  isEnabled() {
    return !!this.#container && document.body.contains(this.#container);
  }

  enable() {
    if (!this.isEnabled()) {
      this.disable(); // 容器跟著舊的 <body> 離開網頁時，先卸載再建新的
      this.#container = document.createElement("div");
      this.#container.id = APP_CONSTS.boxID;
      this.#container.className = "notranslate";
      // 容器不能佔網頁的版面。它是 body 最後一個區塊，高度雖然是 0，在多欄排版裡仍可能被排到
      // 新的一欄：Kobo 閱讀器量頁數時連 0 高度的區塊也算，章節最後就多出一頁空白；
      // body 是 flex／grid 又有 gap 的網頁則會多一格間距。固定在文件原點就不參與排版。
      // 框內的元件是 position: fixed，按鈕另外掛在 body 底下，都不受這個容器的定位影響。
      this.#container.style.cssText = "position:absolute;top:0;left:0;";

      document.body.appendChild(this.#container);
      this.#shadowContainer = this.#container.attachShadow({ mode: "open" });
      // 🔒 劃詞翻譯框開著時，網頁能從 open shadow root 點框裡的按鈕、選單（多服務翻譯、
      //    語音、AI 字典、另開視窗）。React 掛載前加上防護罩擋掉偽造事件，見 libs/trustedEvent.js。
      //    focus()／blur() 與 execCommand("insertText") 產生的是 isTrusted 事件，防護罩擋不住：
      //    網頁能在原文欄位塞字、再把焦點移走。所以原文欄位失焦不送出，只有使用者真的按
      //    ⌘/Ctrl + Enter 或點 ✓ 才翻譯（見 views/Selection/TranForm.js）；快速鍵開框時，
      //    網頁用程式選好的字也只填進欄位、不送出（見 libs/userSelection.js）。
      //    殘留風險：框開著時網頁仍能先換掉欄位裡的字、改框裡的樣式與焦點，等使用者自己按送出時，
      //    送出的就是換過的字，欄位裡顯示的不一定是那些字；每次都要使用者先開框、真的按一下，一次最多送一次。
      //    只有 closed shadow root 擋得住，但那會讓依賴 composedPath 的劃詞判斷與框內 Alt+I 失效，因此不改。
      //    下拉選單（服務、語言）不在殘留範圍：TranForm 用 ignoreSelectAutofill 擋 MUI 隱藏輸入框的 input。
      shieldUntrustedEvents(this.#shadowContainer);
      const shadowRootElement = document.createElement("div");
      shadowRootElement.className = `${APP_CONSTS.boxID}_wrapper notranslate`;
      this.#shadowContainer.appendChild(shadowRootElement);

      this.#cache = createCache({
        key: APP_CONSTS.boxID,
        prepend: true,
        container: this.#shadowContainer,
      });

      this.#reactRoot = ReactDOM.createRoot(shadowRootElement);
      this.#render();
    }
  }

  #render() {
    if (!this.#reactRoot || !this.#cache) {
      return;
    }

    this.#reactRoot.render(
      <React.StrictMode>
        <CacheProvider value={this.#cache}>
          <Slection {...this.#props} />
        </CacheProvider>
      </React.StrictMode>
    );
  }

  disable() {
    // 不看 isEnabled()：有些網站換頁時整個換掉 <body>（例如 Turbo），容器跟著離開網頁。這時也要卸載，
    // 否則它掛在 document 上的監聽還在，選字會多出一個翻譯按鈕，關掉選字翻譯也關不掉它
    if (!this.#reactRoot) {
      return;
    }
    this.#reactRoot.unmount();
    this.#container.remove();
    this.#container = null;
    this.#reactRoot = null;
    this.#shadowContainer = null;
    this.#cache = null;
  }

  toggle() {
    if (this.isEnabled()) {
      this.disable();
    } else {
      this.enable();
    }
  }

  /**
   * 更新属性并根据开关状态决定重新启用或禁用
   * // REVIEW: React 组件热更新失效隐患。
   * // 如果翻译框当前已启用且仍然保持开启，在调用 `update(newProps)` 时，合并新 props 后会走 `else { this.enable() }` 分支。
   * // 然而，在 `enable()` 方法内部首行有判断保护：`if (!this.isEnabled()) { ... }`。
   * // 导致当翻译框已经在页面中活跃（isEnabled() 为 true）时，`enable()` 会直接跳出执行，并不重新调用 render。
   * // 这样导致新传入并合并的 `newProps` 根本无法渲染到底层的 `Slection` 组件上，翻译框配置无法动态同步。
   * @param {Object} newProps - 新的属性配置
   */
  update(newProps) {
    this.#props = resolvePromptProps({ ...this.#props, ...newProps });
    if (this.isEnabled()) {
      if (!this.#props.tranboxSetting?.transOpen) {
        this.disable();
      } else {
        this.#render();
      }
      return;
    }

    if (this.#props.tranboxSetting?.transOpen) {
      this.enable();
    }
  }

  /**
   * 設定頁改了翻譯服務（金鑰、模型）或提示詞：換上新的清單，框開著就重新渲染（見 TranslatorManager 的設定監看）。
   * 只換這兩項，不碰開關：上面的 update() 會照 props 裡的 transOpen 開關框，讀者在這個分頁關掉的框
   * （toggle 不改 props）、黑名單網站上關著的框都會被它打開，所以不能用在這裡。
   * @param {{transApis?: Array<Object>, prompts?: Array<Object>}} apiSetting
   */
  updateApiSetting({ transApis, prompts } = {}) {
    const next = { ...this.#props };
    if (Array.isArray(transApis)) next.transApis = transApis;
    if (Array.isArray(prompts)) next.prompts = prompts;
    this.#props = resolvePromptProps(next);
    if (this.isEnabled()) {
      this.#render();
    }
  }
}
