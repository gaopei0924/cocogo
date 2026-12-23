/**
 * 網頁對畫在它上面的 fixed 元素做了什麼：放大幾倍（scale），以及 left／top 是 0 時元素在視窗的哪裡（x、y）。
 *
 * 一般是 1 倍、從視窗左上角算起。網頁在 <html> 或 <body> 上用了 zoom、transform 或 filter 時不是，
 * 照視窗的座標寫 left／top，元素會有一截在畫面外：面板最下面的「設定」、下拉選單的前幾個選項就按不到。
 *
 * @param {HTMLElement} el position: fixed 的元素
 * @returns {{scale: number, x: number, y: number}}
 */
export const measureFrame = (el) => {
  const rect = el.getBoundingClientRect();
  if (!rect.width) return { scale: 1, x: 0, y: 0 }; // 還沒畫出來
  // offsetWidth 是整數，寬度有小數時會差一點點：那不是放大
  const ratio = rect.width / el.offsetWidth;
  const scale = Math.abs(ratio - 1) > 0.01 ? ratio : 1;
  const originOf = (actual, styled) => {
    const origin = actual - (parseFloat(styled) || 0) * scale;
    return Math.abs(origin) > 1 ? origin : 0;
  };
  return {
    scale,
    x: originOf(rect.left, el.style.left),
    y: originOf(rect.top, el.style.top),
  };
};

/**
 * 把鋪滿整個畫面的 fixed 外層擺回視窗上，裡面照視窗座標擺的東西才會在對的地方、也知道最高多高。
 * 一般的網頁本來就對，不動它。
 *
 * @param {HTMLElement} layer position: fixed、四邊都是 0 的元素
 */
export const coverViewport = (layer) => {
  const { scale, x, y } = measureFrame(layer);
  if (scale === 1 && x === 0 && y === 0) {
    // 沒有位移，但外層是整張網頁那麼高：網頁還沒捲動時就是這樣
    const { height } = layer.getBoundingClientRect();
    if (height <= window.innerHeight + 1) return;
  }
  Object.assign(layer.style, {
    left: `${-x / scale}px`,
    top: `${-y / scale}px`,
    right: "auto",
    bottom: "auto",
    width: "100vw",
    height: "100vh",
  });
  if (scale !== 1) {
    layer.style.transformOrigin = "0 0";
    layer.style.transform = `scale(${1 / scale})`;
  }
};
