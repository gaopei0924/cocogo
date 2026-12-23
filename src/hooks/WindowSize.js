import { useState, useEffect } from "react";

/**
 * 网页看得到的范围有多大（不含捲軸）。
 * 沒有 doctype 的舊網頁（怪異模式），documentElement.clientHeight 是整份文件的高度，不是視窗的，
 * 照它算出來的位置會落在畫面外，所以改用 window.innerHeight。
 * @returns {{ w: number, h: number }}
 */
const getWindowSize = () => ({
  w: document.documentElement.clientWidth,
  h:
    document.compatMode === "BackCompat"
      ? window.innerHeight
      : document.documentElement.clientHeight,
});

// 不支援 ResizeObserver 時，掛上之後過這麼久再量一次（毫秒）
const REMEASURE_DELAY = 200;

/**
 * 视口大小（宽/高）变化监听的自定义 Hook。
 * 大小真的變了才重新 render：翻譯後 Kobo 會收到大小沒變的 resize（見 libs/hostRelayout.js）。
 *
 * 捲軸出現或消失時，看得到的寬度變了，瀏覽器卻不會送 resize：很多網頁載入後內容才變長，
 * 貼在右邊的懸浮球就有一截被捲軸蓋住。那時 <html> 會跟著變窄，所以另外看它的大小。
 * @returns {object} { w: number, h: number }
 */
function useWindowSize() {
  const [windowSize, setWindowSize] = useState(getWindowSize);

  useEffect(() => {
    let last = null;
    // 一直往下捲就載入更多的網頁，<html> 會一直變高：大小沒變就連 setState 都不叫
    const handleResize = () => {
      const next = getWindowSize();
      if (last?.w === next.w && last?.h === next.h) return;
      last = next;
      setWindowSize((prev) =>
        prev.w === next.w && prev.h === next.h ? prev : next
      );
    };
    handleResize(); // 挂载时立即执行一次初始化尺寸

    window.addEventListener("resize", handleResize);
    let observer = null;
    let timer = null;
    if (typeof ResizeObserver === "function") {
      observer = new ResizeObserver(handleResize);
      observer.observe(document.documentElement);
    } else {
      timer = setTimeout(handleResize, REMEASURE_DELAY);
    }
    return () => {
      window.removeEventListener("resize", handleResize);
      observer?.disconnect();
      clearTimeout(timer);
    };
  }, []);

  return windowSize;
}

export default useWindowSize;
