/**
 * @file fabPosition.js
 * @description 懸浮球貼邊的座標計算（純函式，不碰 DOM 與儲存）。
 * 座標都是左上角的 px。「收起」是平常只露出半顆，「展開」是滑鼠移入或鍵盤聚焦時整顆貼齊視窗邊。
 */

// max 比 min 小（視窗比東西還小）時取 min，貼齊上緣或左邊
const clamp = (value, min, max) => Math.max(min, Math.min(value, max));

/**
 * 離視窗哪一邊最近。
 * @returns {"left"|"right"|"top"|"bottom"}
 */
export const getNearestEdge = ({
  x,
  y,
  width,
  height,
  windowWidth,
  windowHeight,
}) => {
  const right = windowWidth - x - width;
  const bottom = windowHeight - y - height;
  switch (Math.min(x, y, right, bottom)) {
    case right:
      return "right";
    case x:
      return "left";
    case bottom:
      return "bottom";
    default:
      return "top";
  }
};

/**
 * 貼在指定的那一邊時，左上角的座標。沿著邊的那一軸也收在畫面裡，視窗變小時才不會跑到看不到的地方。
 *
 * @param {Object} params
 * @param {string} params.edge 貼著哪一邊
 * @param {boolean} [params.expanded] 展開（整顆看得到）；預設是收起
 * @param {number} [params.inset] 展開時離視窗邊的距離（鍵盤聚焦時用，讓焦點環不被切掉）
 */
export const getEdgePosition = ({
  edge,
  x,
  y,
  width,
  height,
  windowWidth,
  windowHeight,
  expanded = false,
  inset = 0,
}) => {
  const maxX = windowWidth - width - inset;
  const maxY = windowHeight - height - inset;
  const position = { x: clamp(x, inset, maxX), y: clamp(y, inset, maxY) };
  switch (edge) {
    case "right":
      position.x = expanded ? maxX : windowWidth - width / 2;
      break;
    case "left":
      position.x = expanded ? inset : -width / 2;
      break;
    case "bottom":
      position.y = expanded ? maxY : windowHeight - height / 2;
      break;
    default:
      position.y = expanded ? inset : -height / 2;
  }
  return position;
};

/**
 * 把存下來的位置換成現在這個視窗裡的座標，以及它貼在哪一邊。
 *
 * 存的是收起時的座標（x、y，px）和它佔當時視窗的比例（rx、ry）。視窗大小每次都可能不一樣，
 * 有比例就用比例換算；px 除以比例就是當時的視窗大小，看得出那時候貼的是哪一邊。
 * 不能用現在的視窗重新找最近的一邊：在小視窗或很大的視窗裡會找到別的邊，球就自己換了位置。
 *
 * 舊版只存了 px，不知道當時的視窗多大：貼著左邊或上緣時，那一軸不會大於 0；
 * 兩軸都大於 0 就只可能貼著右邊或下緣，在這兩邊裡選比較近的。
 *
 * @param {Object} params
 * @param {Object} params.saved 儲存的內容 { x, y, rx, ry }；沒有拖過時是空物件
 * @param {number} params.size 懸浮球的邊長
 * @returns {{x: number, y: number, edge: string}}
 */
export const getSavedFabPosition = ({
  saved: { x, y, rx, ry } = {},
  size,
  windowWidth,
  windowHeight,
}) => {
  const hasPixels = Number.isFinite(x) && Number.isFinite(y);

  if (hasPixels && Number.isFinite(rx) && Number.isFinite(ry)) {
    return {
      x: rx * windowWidth,
      y: ry * windowHeight,
      edge: getNearestEdge({
        x,
        y,
        width: size,
        height: size,
        // 比例是 0 時座標也是 0，推不出當時的大小；這一軸不是貼著邊的那一軸，用現在的就好
        windowWidth: rx ? x / rx : windowWidth,
        windowHeight: ry ? y / ry : windowHeight,
      }),
    };
  }

  if (hasPixels) {
    const nearLeftOrTop = x <= y ? "left" : "top";
    const nearRightOrBottom =
      windowWidth - x <= windowHeight - y ? "right" : "bottom";
    return {
      x,
      y,
      edge: x <= 0 || y <= 0 ? nearLeftOrTop : nearRightOrBottom,
    };
  }

  // 還沒有拖過：貼在左邊、上下置中
  return { x: -size / 2, y: windowHeight / 2, edge: "left" };
};
