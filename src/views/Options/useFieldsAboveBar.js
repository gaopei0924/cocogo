import { useRef } from "react";

const showWholeField = (container, target) => {
  const bar = container.querySelector("[data-fixed-bar]");
  // 下拉選單畫在容器外面，它的事件也會傳到這裡
  if (!bar || bar.contains(target) || !container.contains(target)) {
    return;
  }
  // 「進階」之類的標題也走得到，那就是它自己
  const field = target.closest(".MuiFormControl-root") || target;
  // 上面讓開固定的頁首（和 SettingFocus.js 一樣）。視窗窄、文字長的語言，那一列會有兩三行高，用當下的高度
  field.style.scrollMargin = `72px 0 ${bar.offsetHeight + 8}px`;
  field.scrollIntoView?.({ block: "nearest" });
};

/**
 * 「儲存／取消」「儲存／測試連線」那一列固定在下方，瀏覽器以為它後面的欄位看得到，不會自己捲，
 * 按 Tab 走過去就看不到自己在哪一格。用鍵盤走到的、打字變高的那一格，整格捲到那一列上方。
 *
 * 用滑鼠點的不捲：要點的地方本來就看得到，畫面一動，雙擊選字、連按數字欄位的小箭頭就會點到別的地方。
 *
 * 用法：回傳的事件放在包著欄位與那一列的容器上，固定住的那一列加上 data-fixed-bar。
 */
export default function useFieldsAboveBar() {
  const leftFrom = useRef(null);

  const onFocus = ({ currentTarget, target }) => {
    const isBack = leftFrom.current === target;
    leftFrom.current = null;
    // 焦點在整格上是搜尋設定跳過來的，那時還在捲過去，不要打斷
    if (!isBack && !target.matches(":active, .MuiFormControl-root")) {
      showWholeField(currentTarget, target);
    }
  };

  // 切到別的分頁、別的視窗再回來，瀏覽器會對原本那一格再說一次「走到這裡」：
  // 不算，畫面停在離開時看的地方
  const onBlur = ({ target }) => {
    leftFrom.current = document.activeElement === target ? target : null;
  };

  const onInput = ({ currentTarget, target }) => {
    if (target.matches(":active")) {
      return;
    }
    // 換行之後，欄位要等畫面更新完才會變高
    requestAnimationFrame(() => showWholeField(currentTarget, target));
  };

  return { onFocus, onBlur, onInput };
}
