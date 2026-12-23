import { cloneElement, useRef, useState } from "react";
import Tooltip from "@mui/material/Tooltip";

/**
 * 面板上的說明泡泡：開關、「重新翻譯畫面上的段落」、標題列的圖示按鈕。鍵盤聚焦時也會出現。
 *
 * 按下去的那一刻就收起來（用鍵盤按也一樣），還沒出現的也不再出現，離開再回來才會：泡泡常常剛好蓋住
 * 下面的開關，按完「一律翻譯這個網站」，接著要找的「隱藏原文」就看不到了。
 *
 * @param {Object} props 與 MUI Tooltip 相同（title、describeChild、placement）
 */
export default function HintTooltip({ children, ...props }) {
  const [open, setOpen] = useState(false);
  // 按過了、還沒離開：用滑鼠按的（"mouse"）等滑鼠離開，用鍵盤按的（"key"）等焦點離開。
  // 要分開看：開關已經有焦點時，在它旁邊的文字上再點一次，瀏覽器會先讓它失去焦點再還給它，
  // 滑鼠其實一直都在
  const pressedWithRef = useRef("");

  const hideOnPress = (pressedWith) => {
    pressedWithRef.current = pressedWith;
    setOpen(false);
  };

  return (
    <Tooltip
      open={open}
      onOpen={() => {
        if (!pressedWithRef.current) setOpen(true);
      }}
      onClose={() => setOpen(false)}
      // 網頁內浮動面板跑在 Shadow DOM 裡，Tooltip 不能 portal 到宿主頁面的 body
      PopperProps={{ disablePortal: true }}
      // 泡泡不接滑鼠：它蓋住的東西要按得到
      disableInteractive
      // 停住 0.6 秒才出現。MUI 預設 0.1 秒，滑鼠只是經過也會一路跳出來。
      // enterNextDelay 要一起設，否則出現過一次之後，移到下一個開關又會馬上跳出來
      enterDelay={600}
      enterNextDelay={600}
      {...props}
    >
      {cloneElement(children, {
        onPointerDown: ({ pointerType }) => {
          // 觸控沒有「停在上面」，長按就是要看說明
          if (pointerType !== "touch") hideOnPress("mouse");
        },
        onKeyDown: ({ key }) => {
          if (key === " " || key === "Enter") hideOnPress("key");
        },
        onMouseLeave: () => {
          pressedWithRef.current = "";
        },
        onBlur: () => {
          if (pressedWithRef.current === "key") pressedWithRef.current = "";
        },
      })}
    </Tooltip>
  );
}
