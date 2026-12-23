import { isIframe } from "./iframe";
import { isMobile } from "./mobile";
import { getReaderPageBounds } from "./readerPage";
import { limitNumber } from "./utils";

// 選取文字旁邊那顆翻譯按鈕的邊長：桌面 24px（20px 太小，不好點也不好找），行動裝置 32px 觸控尺寸。
// 畫按鈕（views/Selection/TranBtn.js）和算它放不放得下用同一個，不然算起來放得下、畫出來卻被切掉一角
export const TRANBTN_SIZE = isMobile ? 32 : 24;

// 滑鼠離按鈕這麼近就算在它底下：手稍微動一下就會按到
const TRANBTN_POINTER_MARGIN = 4;
// 按鈕要避開滑鼠時離它這麼遠
const TRANBTN_POINTER_GAP = 12;

// 左右拉伸触发区的宽度 (8px 左侧 + 8px 右侧)
const TRANBOX_SIDE_GRIP_WIDTH = 16;
// 翻译框非内容区的高度 (36px Header + 8px 顶部拉伸区 + 8px 底部拉伸区)
const TRANBOX_CHROME_HEIGHT = 52;
// 框外圍透明的拉伸區寬度：外框貼齊選取文字時，看得到的框和字之間就隔這麼遠
const TRANBOX_GRIP_WIDTH = TRANBOX_SIDE_GRIP_WIDTH / 2;

// 內容區有這麼高就夠看了：選取文字的下面放得下這個高度就放下面，不用跟上面比誰比較空
export const ROOMY_CONTENT_HEIGHT = 240;
// 選取文字的上面、下面都不到這個高度（選了一整頁）時不避開：框會矮到只剩標題列，不如照完整的高度打開
const MIN_SIDE_HEIGHT = 160;
// 內容區矮到這樣時，上方的選單與原文欄位就佔掉大半，字典的解釋要捲動才看得到（見 TranBox.js 的 autoCompact）
const TIGHT_CONTENT_HEIGHT = 400;

/**
 * 获取翻译框包含拉伸触发区在内的整体外部宽度
 */
export function getTranBoxOuterWidth(contentWidth) {
  return contentWidth + TRANBOX_SIDE_GRIP_WIDTH;
}

/**
 * 获取翻译框包含 Header 和拉伸触发区在内的整体外部高度
 */
export function getTranBoxOuterHeight(contentHeight) {
  return contentHeight + TRANBOX_CHROME_HEIGHT;
}

/**
 * 翻譯框左右能放的範圍（視窗座標）。一般是整個視窗；
 * 閱讀器章節裡給了 bounds（某一頁的左緣與寬度，見 libs/readerPage.js）就只在那一頁裡。
 * @param {{left: number, width: number}|null} [bounds]
 * @returns {{left: number, width: number}}
 */
function getHorizontalRange(bounds) {
  return bounds || { left: 0, width: window.innerWidth };
}

/**
 * 获取翻译框内容区允许的最大宽度 (防止整体外部宽度超出视口；給了 bounds 就是不超出那一頁)
 */
export function getMaxTranBoxContentWidth(bounds) {
  return Math.max(
    0,
    getHorizontalRange(bounds).width - TRANBOX_SIDE_GRIP_WIDTH
  );
}

/**
 * 获取翻译框内容区允许的最大高度 (防止整体外部高度超出视口)
 */
export function getMaxTranBoxContentHeight() {
  return Math.max(0, window.innerHeight - TRANBOX_CHROME_HEIGHT);
}

/**
 * 翻譯框預設的內容區大小：精簡樣式（或行動裝置）是 400x200；
 * 否則寬度跟著視窗（給了 bounds 就是那一頁）在 400～800 之間，高度跟著視窗在 200～600 之間。
 * 一律不超出能放的範圍。
 * @param {boolean} compact 精簡樣式或行動裝置
 * @param {{left: number, width: number}|null} [bounds]
 * @returns {{w: number, h: number}}
 */
export function getDefaultTranBoxSize(compact, bounds) {
  const maxWidth = getMaxTranBoxContentWidth(bounds);
  const maxHeight = getMaxTranBoxContentHeight();
  const width = compact
    ? 400
    : limitNumber(getHorizontalRange(bounds).width, 400, 800);
  const height = compact ? 200 : limitNumber(maxHeight, 200, 600);
  return {
    w: Math.min(width, maxWidth),
    h: Math.min(height, maxHeight),
  };
}

/**
 * 翻譯框允許的最小 X 座標：一般是 0，給了 bounds 就是那一頁的左緣
 */
export function getMinTranBoxX(bounds) {
  return getHorizontalRange(bounds).left;
}

/**
 * 获取翻译框允许的最大 X 坐标 (防止右侧拉伸区溢出屏幕；給了 bounds 就是不超出那一頁的右緣)
 */
export function getMaxTranBoxX(contentWidth, bounds) {
  const { left, width } = getHorizontalRange(bounds);
  return left + Math.max(0, width - getTranBoxOuterWidth(contentWidth));
}

/**
 * 获取翻译框允许的最大 Y 坐标 (防止底部拉伸区溢出屏幕)
 */
export function getMaxTranBoxY(contentHeight) {
  return Math.max(0, window.innerHeight - getTranBoxOuterHeight(contentHeight));
}

/**
 * 翻譯框目前所在的那一頁（閱讀器章節才有，見 libs/readerPage.js）；一般網頁回傳 null。
 * 用框的中心點判斷：開框時寬度與位置都已經收進同一頁，中心一定在那一頁裡。
 * 拖曳、拉伸時用它當範圍，框才不會被拖到看不到的別頁；
 * 視窗大小改變時用它讓框不跨頁（頁寬變了之後那一頁不一定還是看得到的那一頁，見 hooks/useTranBoxState.js）。
 * @param {{x: number, y: number}} position 翻譯框的位置
 * @param {{w: number, h: number}} size 翻譯框內容區的大小
 * @returns {{left: number, width: number}|null}
 */
export function getTranBoxPageBounds(position, size) {
  return getReaderPageBounds(position.x + getTranBoxOuterWidth(size.w) / 2);
}

/**
 * 翻譯框畫在哪裡、內容區最高多高（視窗座標）。
 * placement 是這一次的暫時擺法（見 hooks/useTranBoxState.js 的 boxPlacement），沒有的欄位照使用者放的位置與大小。
 * 不管哪一種，內容都不會高到超出視窗：框暫時縮矮的時候可以拖到比較下面，
 * 之後從那裡到視窗底邊剩多少就用多少。
 * @param {{x: number, y: number}} position 使用者放的位置
 * @param {{w: number, h: number}} size 使用者要的內容區大小
 * @param {{x?: number, y?: number, above?: boolean, maxHeight?: number, tight?: boolean}|null} [placement]
 * @returns {{position: {x: number, y: number, above: boolean}, maxHeight: number, tight: boolean}}
 *   above 為 true 時 y 是框的底邊、框往上長，否則是頂邊；
 *   tight 是矮到上方的選單與原文欄位要先收起來才看得到內容（使用者自己要的高度就這麼矮時不算）
 */
export function getShownTranBox(position, size, placement) {
  const viewHeight = window.innerHeight;
  const { x = position.x, above = false } = placement || {};
  const y = Math.min(placement?.y ?? position.y, viewHeight);
  const room = (above ? y : viewHeight - y) - TRANBOX_CHROME_HEIGHT;
  const maxHeight = Math.max(
    0,
    Math.min(size.h, placement?.maxHeight ?? size.h, room)
  );
  return {
    position: { x, y, above },
    maxHeight,
    tight:
      placement?.tight ?? maxHeight < Math.min(size.h, TIGHT_CONTENT_HEIGHT),
  };
}

/**
 * 開框時從使用者放的哪裡開始：內容少的框可以拖到視窗最下面，下一次查字的內容不一定那麼少，
 * 太低時往上移到夠看的高度放得下。重新打開網頁讀回存著的位置時也是這樣收（見 hooks/useTranBoxState.js）
 * @param {{x: number, y: number}} position 使用者放的位置
 * @param {{w: number, h: number}} size 使用者要的內容區大小
 * @returns {{x: number, y: number}}
 */
export function getOpeningTranBoxPosition({ x, y }, size) {
  const height = Math.min(size.h, ROOMY_CONTENT_HEIGHT);
  return { x, y: Math.min(y, getMaxTranBoxY(height)) };
}

/**
 * 擺好的框最高時，頂邊在哪裡
 * @param {{y: number, above?: boolean, maxHeight?: number}} placement
 * @returns {number}
 */
export function getTranBoxTop({ y, above, maxHeight }) {
  return above ? y - getTranBoxOuterHeight(maxHeight) : y;
}

/**
 * 框照現在的擺法最高時，右邊、下面有沒有超出視窗（視窗變小、網頁放大之後檢查用）
 * @param {{x: number, y: number, above?: boolean, maxHeight: number}} box above 為 true 時 y 是底邊
 * @param {number} contentWidth
 * @returns {boolean}
 */
export function isTranBoxInView({ x, y, above, maxHeight }, contentWidth) {
  const bottom = above ? y : y + getTranBoxOuterHeight(maxHeight);
  return (
    x + getTranBoxOuterWidth(contentWidth) <= window.innerWidth &&
    bottom <= window.innerHeight
  );
}

/**
 * 把框放在選取文字的下面或上面，高度收在那一側的空間裡。兩側都太小時回傳 null。
 * 放在上面時固定的是底邊（above）：譯文與字典陸續載入、框變高時往上長，不會往下蓋住選取的字。
 */
function placeTranBoxOnSide(rect, contentHeight, { offsetY, preferBelow }) {
  const viewHeight = window.innerHeight;
  const intoView = (y) => Math.min(Math.max(y, 0), viewHeight);
  // 偏移量從看得到的框算起。拉伸區已經佔了一段，設成 0 或負的也不會蓋到字
  const gap = Math.max(0, offsetY - TRANBOX_GRIP_WIDTH);
  // 座標有小數時往遠離選取文字的方向取整數
  const belowEdge = intoView(Math.ceil(rect.bottom) + gap);
  const aboveEdge = intoView(Math.floor(rect.top) - gap);
  const below = viewHeight - belowEdge;
  const above = aboveEdge;

  const roomyBelow =
    preferBelow &&
    below >=
      getTranBoxOuterHeight(Math.min(contentHeight, ROOMY_CONTENT_HEIGHT));
  if (!roomyBelow && Math.max(above, below) < MIN_SIDE_HEIGHT) return null;

  const goesBelow = roomyBelow || below >= above;
  const maxHeight = Math.min(
    contentHeight,
    (goesBelow ? below : above) - TRANBOX_CHROME_HEIGHT
  );
  return goesBelow
    ? { y: belowEdge, maxHeight }
    : { y: aboveEdge, above: true, maxHeight };
}

/**
 * 翻譯框開在選取文字旁邊時（閱讀器章節、跟隨選取）的上下位置與這一次的高度上限。
 * 下面放得下夠看的高度就放下面，不然放比較空的那一側，內容更長時在框裡捲動：
 * 剛選的字和那一行一直看得到。選了一整頁、兩側都沒地方時貼著頂端，用完整的高度。
 * @param {{top: number, bottom: number}} rect 選取文字（視窗座標）
 * @param {number} contentHeight 使用者要的內容區高度。每次都從它重新算，不能拿上一次縮過的高度來算，不然會越查越矮
 * @param {number} [offsetY] 使用者設定的縱向偏移
 * @returns {{y: number, above?: boolean, maxHeight?: number}}
 */
export function getTranBoxBesideSelection(rect, contentHeight, offsetY = 0) {
  return (
    placeTranBoxOnSide(rect, contentHeight, { offsetY, preferBelow: true }) || {
      y: 0,
    }
  );
}

/**
 * 「固定位置」的框會蓋到選取的字時，這一次暫時挪到哪裡。用框最高時的大小判斷：內容是陸續載入的。
 * 查完字通常會接著讀那一句，所以盡量整行都不蓋。依序試：
 * 1. 整行都讓開（左右照那一行的字），高度不變：右、左、下、上裡移動最少又放得下的
 * 2. 放在字的上面或下面，高度縮到那一側的空間：縮完還夠看才這樣放（和閱讀器章節同一個標準）
 * 3. 只讓開選取的字，高度不變：會蓋住同一行的一些字，但比矮到只剩兩三行好
 * 4. 都沒有地方：放到比較空的上面或下面，能多高就多高
 * 沒蓋到選取的字、只蓋到同一行其他的字時（文章靠左的網頁，查每一行左邊的字）平常不動；
 * 給了 keepLineClear 就也讓開，但只試 1、2，不行就留在原位，不為了這個把框縮到不夠看
 * @param {{left: number, top: number, right: number, bottom: number}|null} rect 選取文字（視窗座標）
 * @param {{x: number, y: number}} position 使用者放的位置
 * @param {{w: number, h: number}} size 使用者要的內容區大小
 * @param {{left: number, right: number}|null} [line] 選取文字那一行的字左右佔到哪裡；量不到時只看選取的字
 * @param {boolean} [keepLineClear] 框在預設的位置（使用者沒有自己放過）時是 true
 * @returns {{x: number, y: number, above?: boolean, maxHeight: number}|null}
 *   不用挪（沒蓋到、不知道選取在哪裡、選取比畫面還高、框架比螢幕還高）或挪了也沒地方放時是 null
 */
export function getTranBoxAwayFromSelection(
  rect,
  position,
  size,
  line,
  keepLineClear = false
) {
  const { innerWidth: viewWidth, innerHeight: viewHeight } = window;
  if (!rect || rect.bottom - rect.top >= viewHeight) return null;
  // 自動撐高、自己不捲動的內嵌框架（例如網頁信箱的信件內文）會比螢幕還高：
  // innerHeight 是整個框架，不是看得到的範圍，挪開的框可能掉到畫面外
  if (isIframe && viewHeight > window.screen.height) return null;

  const { x, y } = position;
  const { maxHeight } = getShownTranBox(position, size);
  const width = getTranBoxOuterWidth(size.w);
  const height = getTranBoxOuterHeight(maxHeight);
  const lineLeft = Math.min(rect.left, line?.left ?? rect.left);
  const lineRight = Math.max(rect.right, line?.right ?? rect.right);
  const covers = (left, right) =>
    x < right && x + width > left && y < rect.bottom && y + height > rect.top;
  const coversSelection = covers(rect.left, rect.right);
  if (!coversSelection && !(keepLineClear && covers(lineLeft, lineRight))) {
    return null;
  }

  // 放得下的裡面移動最少的，一樣近時留排在前面的；都放不下時是 null。
  // 高度照判斷時用的：使用者放得比較低、框本來就縮矮著時，挪到上面後也不能再變高蓋回來
  const nearest = (spots) => {
    const distance = (spot) => Math.abs(spot.x - x) + Math.abs(spot.y - y);
    const best = spots
      .filter(
        (spot) =>
          spot.x >= 0 &&
          spot.y >= 0 &&
          spot.x + width <= viewWidth &&
          spot.y + height <= viewHeight
      )
      .reduce(
        (found, spot) =>
          !found || distance(spot) < distance(found) ? spot : found,
        null
      );
    return best && { ...best, maxHeight };
  };
  const beside = (left, right) => [
    { x: Math.ceil(right), y },
    { x: Math.floor(left) - width, y },
  ];

  const clearOfLine = nearest([
    ...beside(lineLeft, lineRight),
    { x, y: Math.ceil(rect.bottom) },
    { x, y: Math.floor(rect.top) - height },
  ]);
  if (clearOfLine) return clearOfLine;

  const side = placeTranBoxOnSide(rect, size.h, {
    offsetY: 0,
    preferBelow: false,
  });
  const onSide = side && { x, ...side };
  if (side && side.maxHeight >= Math.min(maxHeight, ROOMY_CONTENT_HEIGHT)) {
    return onSide;
  }
  if (!coversSelection) return null;
  return nearest(beside(rect.left, rect.right)) || onSide;
}

/**
 * 「固定位置」的翻譯按鈕放在哪裡（視窗座標，左上角）。
 * 平常貼著選取文字最後一行的右下角，放得下時和以前一模一樣；放不下才換地方，一樣不蓋住選取的字：
 * - 右邊超出就往左收
 * - 下面放不下（書頁的最後一行）：只選了一行就放到它的上面；選了好幾行先放最後一行的右邊，
 *   滑鼠就在那裡，放到整段的上面會離得很遠
 * 不管放哪裡都不在滑鼠底下：不然放開滑鼠後原地再點一下（平常是取消選取）會按到它、把文字送出去，
 * 「滑鼠懸停觸發」時不用動滑鼠就自己打開
 * @param {{top: number}} rect 整個選取的外框
 * @param {{top: number, right: number, bottom: number}} lastRect 最後一行
 * @param {Object} [options]
 * @param {number} [options.offsetX] 使用者設定的橫向偏移
 * @param {number} [options.offsetY] 使用者設定的縱向偏移
 * @param {{left: number, width: number}|null} [options.bounds] 閱讀器章節裡選取文字所在的那一頁
 * @param {{x: number, y: number}|null} [options.pointer] 放開滑鼠的位置；用鍵盤選的沒有
 * @returns {{x: number, y: number}}
 */
export function getTranBtnPosition(
  rect,
  lastRect,
  { offsetX = 0, offsetY = 0, bounds, pointer } = {}
) {
  const { left: minX, width } = getHorizontalRange(bounds);
  const maxX = minX + width - TRANBTN_SIZE;
  const maxY = window.innerHeight - TRANBTN_SIZE;
  const wantedX = lastRect.right + offsetX;
  const x = Math.max(minX, Math.min(wantedX, maxX));

  // 滑鼠在裡面、或就在旁邊，就往旁邊讓開：先往右，右邊沒地方才往左
  const isOver = (value, start) =>
    value > start - TRANBTN_POINTER_MARGIN &&
    value < start + TRANBTN_SIZE + TRANBTN_POINTER_MARGIN;
  const clearOfPointer = (spot) => {
    if (!pointer || !isOver(pointer.x, spot.x) || !isOver(pointer.y, spot.y))
      return spot;
    const right = pointer.x + TRANBTN_POINTER_GAP;
    const left = pointer.x - TRANBTN_POINTER_GAP - TRANBTN_SIZE;
    return { x: right <= maxX ? right : Math.max(minX, left), y: spot.y };
  };

  // 往左收的按鈕在字的正下方：使用者把縱向偏移設成負的，也不能蓋到字上
  const below =
    lastRect.bottom + (x < wantedX ? Math.max(0, offsetY) : offsetY);
  if (below <= maxY) return clearOfPointer({ x, y: below });

  const lineHeight = lastRect.bottom - lastRect.top;
  const aboveY = rect.top - TRANBTN_SIZE - Math.max(0, offsetY);
  const above = aboveY >= 0 && { x, y: aboveY };
  // 滑鼠通常就停在最後一行的結尾，按鈕放在它的右邊
  const isOnLastLine =
    pointer && pointer.y >= lastRect.top && pointer.y <= lastRect.bottom;
  const besideX = Math.max(
    x,
    lastRect.right,
    isOnLastLine ? pointer.x + TRANBTN_POINTER_GAP : 0
  );
  const beside = besideX <= maxX &&
    lastRect.top < window.innerHeight && {
      x: besideX,
      y: Math.min(
        maxY,
        lastRect.top + Math.max(0, (lineHeight - TRANBTN_SIZE) / 2)
      ),
    };
  const isOneLine = lastRect.top - rect.top < lineHeight / 2;
  return clearOfPointer(
    (isOneLine ? above || beside : beside || above) || {
      x,
      y: Math.max(0, maxY),
    }
  );
}
