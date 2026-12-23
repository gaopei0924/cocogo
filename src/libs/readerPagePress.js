/**
 * @file readerPagePress.js
 * @description 在閱讀器（Kobo）的書頁上點一下或按 Esc，收起網頁上的 Cocogo 面板。
 *
 * 面板在最外層的網頁，書的內文在章節 iframe 裡。點擊與按鍵不會傳出 iframe，面板自己收不到：
 * 點旁邊會收起來的做法在一般網頁有用，在書頁上就沒有反應。所以由章節裡的內容腳本看到之後，
 * 對頂層視窗派送一個不帶內容的事件，面板開著時聽到就收起來（見 views/Action/index.js）。
 *
 * 不用頂層視窗的 blur 判斷：閱讀器換頁、排版時會自己把焦點移進章節，面板會莫名其妙收起來。
 *
 * 只看，不攔：這一次點擊或按鍵照樣交給閱讀器，該翻頁就翻頁。
 */

import { APP_CONSTS } from "../config/app";
import { isTrustedEvent } from "./trustedEvent";

// 🔒 網頁看得到、也能自己派送這個事件。它不帶內容，頂層收到也只做一件事：收起面板，
//    網頁偽造它頂多就是把面板關掉
export const READER_PAGE_PRESS_EVENT = "cocogo:reader-page-press";

// Cocogo 放在章節裡的介面：翻譯框（shadow host），以及選字之後的鸚鵡按鈕（直接掛在 body 上）
const OWN_HOST_IDS = Object.values(APP_CONSTS);
const TRANBTN_CLASS = "KT-tranbtn";

const isOwnInterface = (target) =>
  OWN_HOST_IDS.includes(target?.id) ||
  Boolean(target?.closest?.(`.${TRANBTN_CLASS}`));

// 翻譯框開著時，這一次 Esc 是拿來關翻譯框的（見 hooks/useTranboxShortcuts.js 的 useEscapeToClose）。
// 直接看畫面上有沒有：這裡比它更早收到按鍵，框還沒關
const isTranboxOpen = (doc) =>
  Boolean(
    doc
      .getElementById(APP_CONSTS.boxID)
      ?.shadowRoot?.querySelector('[role="dialog"]')
  );

// 章節是 XHTML，nodeName 是小寫，所以不分大小寫
const isEditable = (target) =>
  /^(input|textarea|select)$/i.test(target?.nodeName) ||
  Boolean(target?.isContentEditable);

/**
 * 通知頂層視窗：使用者點了書頁，或在書頁上按了 Esc。
 * 只有和頂層同源時送得到（Kobo 的章節是同源的 blob:）；跨源會丟 SecurityError，就不送。
 */
const notifyTopFrame = (win) => {
  try {
    const { top } = win;
    if (!top || top === win) return;
    // 用頂層視窗自己的 Event 建事件，和 extContext.js 的 notifyTopFrameContextLost 一樣
    top.dispatchEvent(new top.Event(READER_PAGE_PRESS_EVENT));
  } catch {
    // 跨源，頂層不是閱讀器自己的網頁
  }
};

/**
 * 在章節 iframe 裡看使用者有沒有點書頁或按 Esc。只給閱讀器網站的 iframe 用（由 TranslatorManager 判斷）。
 *
 * 掛在 window 的捕獲階段：閱讀器會在中途攔下 Esc（見 useEscapeToClose 的說明），往下傳的時候才看得到。
 *
 * @param {Window} [win] 章節的 window
 * @returns {() => void} 停止
 */
export const watchReaderPagePress = (win = window) => {
  const handlePointerDown = (e) => {
    // 只算左鍵與觸控：按右鍵是要開選單，一般網頁點右鍵也不會收起面板
    if (e.button !== 0 || !isTrustedEvent(e) || isOwnInterface(e.target)) {
      return;
    }
    notifyTopFrame(win);
  };

  const handleKeyDown = (e) => {
    if (
      e.key !== "Escape" ||
      // 輸入法選字中的 Esc（Safari 只看得出 keyCode 229），以及輸入欄位裡的 Esc，都有自己的用途
      e.isComposing ||
      e.keyCode === 229 ||
      isEditable(e.target) ||
      !isTrustedEvent(e) ||
      isTranboxOpen(win.document)
    ) {
      return;
    }
    notifyTopFrame(win);
  };

  win.addEventListener("pointerdown", handlePointerDown, true);
  win.addEventListener("keydown", handleKeyDown, true);
  return () => {
    win.removeEventListener("pointerdown", handlePointerDown, true);
    win.removeEventListener("keydown", handleKeyDown, true);
  };
};
