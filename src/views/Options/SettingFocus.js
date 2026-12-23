import { useEffect, useRef } from "react";
import { useLocation } from "react-router-dom";
import GlobalStyles from "@mui/material/GlobalStyles";
import { alpha } from "@mui/material/styles";
import { readRequestedFocus } from "../../libs/optionsLink";
import {
  FOCUS_ATTRIBUTE,
  LANDING_ATTRIBUTE,
  revealSetting,
  stopRevealing,
} from "./revealSetting";
import { findSettingEntry } from "./settingsIndex";

const focusStyles = (theme) => {
  const { main } = theme.palette.primary;
  const tint = alpha(main, theme.palette.mode === "dark" ? 0.16 : 0.1);
  return {
    [`[${FOCUS_ATTRIBUTE}]`]: {
      outline: `2px solid ${main}`,
      outlineOffset: -2,
      backgroundColor: tint,
      scrollMarginTop: 72, // 頁首是固定的，別讓它蓋住
      transition:
        "outline-color .4s ease, background-color .4s ease, box-shadow .4s ease",
    },
    // 欄位外面留一點空間；7px 剛好在自己的標籤與下一格的標籤中間，兩邊都不會壓到。
    // 按鈕有自己的大小，服務清單外面的容器會裁掉超出去的外框，都畫在裡面
    [`[${FOCUS_ATTRIBUTE}]:not(button):not([data-setting="apiList"])`]: {
      outlineOffset: 7,
      borderRadius: 6,
      boxShadow: `0 0 0 7px ${tint}`,
    },
    // 重複寫是為了蓋過上面那一條
    [`[${FOCUS_ATTRIBUTE}="leaving"][${FOCUS_ATTRIBUTE}][${FOCUS_ATTRIBUTE}]`]:
      {
        outlineColor: "transparent",
        backgroundColor: "transparent",
        boxShadow: "0 0 0 7px transparent",
      },
    // 跳過來時焦點放在整格上（見 revealSetting.js），外框淡出之後不要又留一圈焦點外框
    [`[${LANDING_ATTRIBUTE}]:focus-visible:not([${FOCUS_ATTRIBUTE}])`]: {
      outline: "none",
    },
  };
};

/**
 * 把網址指定的那一格標出來（`?focus=欄位代號`）：頁首的搜尋結果、Popup 與網頁上「打開設定」的
 * 連結都用它。只認索引裡有的代號，亂打的不會有任何動作。
 */
export default function SettingFocus() {
  const location = useLocation();
  const lastPathRef = useRef("");

  // 每次點連結 location 都是新的物件：同一個結果再選一次，也會再標一次
  useEffect(() => {
    const { pathname, search } = location;
    const lastPath = lastPathRef.current;
    lastPathRef.current = pathname;
    const entry = findSettingEntry(pathname, readRequestedFocus(search));
    if (entry) {
      revealSetting(entry, { samePage: lastPath === pathname });
    } else if (lastPath) {
      // 沒有指定哪一格：從最上面看起，不沿用上一頁捲到的位置
      document.documentElement.scrollTop = 0;
    }
    return stopRevealing;
  }, [location]);

  return <GlobalStyles styles={focusStyles} />;
}
