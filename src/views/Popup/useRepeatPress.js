import { useContext, useRef } from "react";
import PanelMoveContext from "../Action/panelMove";

// 「同一個地方」：手沒有移動時，連點兩下的位置最多差這麼多（px）。
// 手指點的位置，瀏覽器會挪到最近的按鈕上，差得比較多
const SAME_SPOT = 3;
const SAME_SPOT_TOUCH = 12;
// 手指點完就離開了，看不出是不是還停在那裡：只有這麼久（毫秒）以內再點才算
const TOUCH_WINDOW = 1000;

/**
 * 在同一個地方連按「更多選項」時，第二下不會按到別的東西。
 *
 * 網頁上的面板展開後放不下，會整個往上移，「更多選項」跟著跑掉，滑鼠底下換成別的開關：
 * 習慣連點兩下、或看一眼就想收起來的人，第二下就把「選取文字翻譯」之類的關掉了，而且常常沒發現。
 * 所以按過之後滑鼠還停在原地又按一次時，不讓那個東西收到，當成又按了一次「更多選項」，
 * 並把面板放回按第一下之前的地方，按鈕就又回到滑鼠底下。
 *
 * 滑鼠一移動、內容一捲動就不算了：底下是什麼，使用者已經看到才按的。
 *
 * @param {(event?: React.MouseEvent) => void} onToggle 展開或收起
 * @returns {{ buttonRef: React.RefObject, handleToggle: Function, guardProps: Object }}
 *   handleToggle 給「更多選項」的 onClick；guardProps 放在面板內容的最外層
 */
export default function useRepeatPress(onToggle) {
  const panelMove = useContext(PanelMoveContext);
  const buttonRef = useRef(null);
  // 上一次按「更多選項」：在哪裡、什麼時候、面板那時在哪裡
  const lastPressRef = useRef(null);
  const forget = () => {
    lastPressRef.current = null;
  };

  const handleToggle = (event) => {
    forget();
    // 鍵盤按的（detail 是 0）沒有滑鼠位置可以比
    if (event?.detail > 0) {
      lastPressRef.current = {
        x: event.clientX,
        y: event.clientY,
        time: Date.now(),
        isTouch: event.nativeEvent?.pointerType === "touch",
        position: panelMove?.getPosition(),
      };
    }
    onToggle();
  };

  const isSameSpot = ({ clientX, clientY }) => {
    const { x, y, isTouch } = lastPressRef.current;
    const range = isTouch ? SAME_SPOT_TOUCH : SAME_SPOT;
    return Math.abs(clientX - x) <= range && Math.abs(clientY - y) <= range;
  };

  const isRepeat = (event) => {
    const last = lastPressRef.current;
    return (
      last !== null &&
      event.detail > 0 &&
      isSameSpot(event) &&
      !(last.isTouch && Date.now() - last.time > TOUCH_WINDOW) &&
      // 按鈕還在原地（沒有移動）就照平常的方式按
      !buttonRef.current?.contains(event.target)
    );
  };

  const swallow = (event) => {
    event.preventDefault();
    event.stopPropagation();
  };

  const guardProps = {
    onPointerMoveCapture: (event) => {
      if (lastPressRef.current && !isSameSpot(event)) forget();
    },
    onWheelCapture: forget,
    onKeyDownCapture: forget,
    // 下拉選單在按下去（不是放開）的時候就打開，所以按下時也要擋
    onMouseDownCapture: (event) => {
      if (isRepeat(event)) swallow(event);
    },
    onClickCapture: (event) => {
      if (!isRepeat(event)) return;
      swallow(event);
      const { position } = lastPressRef.current;
      forget(); // 按鈕回到滑鼠底下了，再按就是真的按到它
      if (position) panelMove?.moveTo(position);
      onToggle();
    },
  };

  return { buttonRef, handleToggle, guardProps };
}
