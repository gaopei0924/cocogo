import { useEffect, useRef } from "react";

/**
 * 一般的左鍵點擊。按著修飾鍵是要開新分頁或新視窗，目前這頁不會被卸載，不需要攔。
 *
 * @param {MouseEvent} event
 * @returns {boolean}
 */
const isPlainLeftClick = (event) =>
  event.button === 0 &&
  !event.defaultPrevented &&
  !event.metaKey &&
  !event.ctrlKey &&
  !event.shiftKey &&
  !event.altKey;

/**
 * 找出被點到的頁內 hash 連結（例如側欄的 `#/rules`）。
 * 外部連結、開新視窗的連結，以及指向目前頁面的連結都不算。
 *
 * @param {EventTarget|null} target
 * @returns {HTMLAnchorElement|null}
 */
const findInAppHashLink = (target) => {
  const anchor = target instanceof Element ? target.closest("a[href]") : null;
  if (!anchor || (anchor.target && anchor.target !== "_self")) {
    return null;
  }
  const href = anchor.getAttribute("href") || "";
  if (!href.startsWith("#") || href === window.location.hash) {
    return null;
  }
  return anchor;
};

/**
 * 攔下設定頁內的頁面切換（側欄、頁首的頁內連結）。
 * 設定頁用的是元件版 <HashRouter>，沒有 useBlocker 可用，
 * 所以在 document 的捕獲階段先攔下點擊，確認之後再重新點一次同一個連結，
 * 讓 NavLink 照原本的方式切換頁面。瀏覽器的上一頁按鈕不在攔截範圍內。
 *
 * @param {(proceed: () => void, href: string) => boolean} guard 回傳 true 表示要攔下；
 *   之後由 guard 決定要不要呼叫 proceed 繼續前往連結。href 是連結要去的地方（`#/rules?focus=…`）
 */
export default function useInAppLinkGuard(guard) {
  const guardRef = useRef(guard);

  useEffect(() => {
    guardRef.current = guard;
  }, [guard]);

  useEffect(() => {
    let bypass = false;

    const handleClick = (event) => {
      if (bypass || !isPlainLeftClick(event)) {
        return;
      }
      const anchor = findInAppHashLink(event.target);
      if (!anchor) {
        return;
      }

      const proceed = () => {
        bypass = true;
        try {
          anchor.click();
        } finally {
          bypass = false;
        }
      };

      if (guardRef.current(proceed, anchor.getAttribute("href"))) {
        event.preventDefault();
        event.stopPropagation();
      }
    };

    document.addEventListener("click", handleClick, true);
    return () => document.removeEventListener("click", handleClick, true);
  }, []);
}
