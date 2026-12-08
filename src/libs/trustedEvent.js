/**
 * @file trustedEvent.js
 * @description 🔒 區分使用者的真實操作與網頁腳本偽造的事件。
 *
 * 瀏覽器只把使用者真正的滑鼠、觸控、鍵盤操作（含輔助技術與鍵盤觸發的 click）標成 isTrusted；
 * 網頁用 dispatchEvent、element.click()、new Event() 造出的事件一律是 false。
 * 會翻譯、查字典、播放語音或送出網路請求的入口都要先通過這裡的檢查，
 * 否則任何網頁都能在使用者毫無操作時叫 Cocogo 翻譯，花掉使用者的 API 額度，
 * 甚至把譯文寫回網頁 DOM、拿使用者的金鑰當免費翻譯服務。
 *
 * 限制：focus()／blur() 觸發的焦點事件、execCommand("insertText") 觸發的 input 事件
 * 也是 isTrusted，這類事件無法靠本檢查區分，所以不能拿它們當送出翻譯的入口
 * （翻譯框的原文欄位失焦不送出，見 tranbox.js 的說明與殘留風險）。
 * 油猴模式下若腳本跑在網頁環境，網頁能改寫事件相關原型，這裡只能盡力而為。
 */

/**
 * 事件是否來自使用者的真實操作；只有嚴格等於 true 才算。
 *
 * 🔒 先看事件自己的 isTrusted：原生事件的 isTrusted 是瀏覽器設定、改不掉的自有屬性，
 * React 18 的合成事件也會照抄原生事件的值。nativeEvent 只能多擋、不能放行：
 * 油猴腳本跑在網頁環境時，網頁能在偽造的原生事件上加一個 nativeEvent = { isTrusted: true }，
 * 若優先看 nativeEvent，偽造事件就會被當成真實操作。
 *
 * @param {Event|{isTrusted?: boolean, nativeEvent?: Event}|null|undefined} event
 * @returns {boolean}
 */
export const isTrustedEvent = (event) =>
  event?.isTrusted === true &&
  (event.nativeEvent == null || event.nativeEvent.isTrusted === true);

// MUI Select 隱藏的「自動填入」輸入框能觸發 onChange 的原生事件
const SELECT_AUTOFILL_EVENT_TYPES = Object.freeze(["input", "change"]);

/**
 * 🔒 MUI TextField select 的 onChange 是否來自旁邊那個隱藏的「自動填入」原生 <input>。
 *
 * MUI 5 在每個 select 旁放一個隱藏的 <input>（SelectInput 的 "Support autofill"），
 * 它的 input／change 事件會直接走到 onChange。防護罩刻意不擋 input 事件（見下方 SHIELDED_EVENT_TYPES），
 * 網頁又拿得到 open shadow root，改掉輸入框的值再派送 input 事件，就能在使用者沒操作時
 * 換掉翻譯語言、翻譯服務、譯文樣式，翻譯開著時還會讓所有段落重新翻譯。
 * 光把 input 加進防護罩也擋不住：focus() 加 execCommand("insertText") 造得出 isTrusted 的 input 事件。
 *
 * 真的從選單挑選時，MUI 會把 click／keydown 複製成一個新的原生事件交給 onChange，
 * 那不是 React 合成事件、沒有 nativeEvent；自動填入路徑則是 nativeEvent 為 input／change 的合成事件。
 *
 * @param {Event|{nativeEvent?: Event}|null|undefined} event
 * @returns {boolean}
 */
export const isSelectAutofillEvent = (event) =>
  SELECT_AUTOFILL_EVENT_TYPES.includes(event?.nativeEvent?.type);

/**
 * 包住 TextField select 的 onChange：自動填入路徑一律忽略，真的從選單挑選照常處理。
 * 網頁內的介面（Popup、劃詞翻譯框）的每個 select 都要用。
 *
 * @template {(event: any, ...rest: any[]) => any} T
 * @param {T} handler
 * @returns {(event: any, ...rest: any[]) => (ReturnType<T>|undefined)}
 */
export const ignoreSelectAutofill =
  (handler) =>
  (event, ...rest) =>
    isSelectAutofillEvent(event) ? undefined : handler(event, ...rest);

/**
 * 防護罩攔截的事件類型：能讓 React／MUI 介面執行動作的滑鼠、指標、觸控、鍵盤、表單與焦點事件。
 *
 * 刻意不含 "input"：輸入框翻譯在 execCommand 失敗時會自己派送合成的 input 事件把譯文寫回
 * （inputTranslate.js setNativeValue），焦點在劃詞翻譯框的輸入框時也一樣，擋掉會讓備援失效。
 * 放行它也不會多給網頁能力：網頁本來就能用 execCommand("insertText") 送出 isTrusted 的 input 事件。
 * 代價是 MUI select 的隱藏輸入框收得到偽造的 input 事件，所以各個 select 要用 ignoreSelectAutofill 包住。
 */
export const SHIELDED_EVENT_TYPES = Object.freeze([
  "click",
  "dblclick",
  "auxclick",
  "contextmenu",
  "mousedown",
  "mouseup",
  "mouseover",
  "mouseout",
  "pointerdown",
  "pointerup",
  "pointerover",
  "pointerout",
  "touchstart",
  "touchend",
  "keydown",
  "keyup",
  "keypress",
  "beforeinput",
  "change",
  "submit",
  "focusin",
  "focusout",
  "paste",
  "drop",
]);

const SHIELD_OPTIONS = Object.freeze({ capture: true });

/**
 * 攔下偽造事件：停止傳遞，可取消的順便取消預設動作
 * （例如合成的 click 仍會切換 checkbox、送出表單）。
 * @param {Event} event
 */
const blockUntrustedEvent = (event) => {
  if (isTrustedEvent(event)) return;
  if (event.cancelable) event.preventDefault();
  event.stopImmediatePropagation();
};

/**
 * 在 Shadow DOM 根節點掛上防護罩：網頁偽造的事件到不了裡面的 React／MUI 介面。
 *
 * 必須在 ReactDOM.createRoot 之前呼叫。ShadowRoot 在捕獲路徑上比 React 的根容器更外層，
 * 這裡 stopImmediatePropagation 後，React 的捕獲與冒泡監聽都收不到。
 * 不在各個元件的 handler 個別檢查 isTrusted：MUI Select 的 onChange 收到的是重新建構的事件
 * （isTrusted 永遠是 false），逐一檢查會讓真實使用者的選單失效。
 *
 * @param {ShadowRoot|EventTarget|null} root
 * @returns {() => void} 移除防護罩的清理函式
 */
export const shieldUntrustedEvents = (root) => {
  if (!root) return () => {};
  SHIELDED_EVENT_TYPES.forEach((type) =>
    root.addEventListener(type, blockUntrustedEvent, SHIELD_OPTIONS)
  );
  return () => {
    SHIELDED_EVENT_TYPES.forEach((type) =>
      root.removeEventListener(type, blockUntrustedEvent, SHIELD_OPTIONS)
    );
  };
};
