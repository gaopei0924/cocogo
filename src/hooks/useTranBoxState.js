import { useState, useEffect, useRef, useCallback } from "react";
import { limitNumber } from "../libs/utils";
import { isMobile } from "../libs/mobile";
import { debouncePutTranBox, getTranBox } from "../libs/storage";
import { isIframe } from "../libs/iframe";
import {
  ROOMY_CONTENT_HEIGHT,
  getDefaultTranBoxSize,
  getMaxTranBoxContentWidth,
  getMaxTranBoxContentHeight,
  getMinTranBoxX,
  getMaxTranBoxX,
  getMaxTranBoxY,
  getShownTranBox,
  getTranBoxOuterWidth,
  getTranBoxOuterHeight,
  getTranBoxPageBounds,
} from "../libs/tranboxPosition";

/**
 * 限制翻译框的尺寸和位置，确保其不会溢出当前浏览器视口
 * @param {Object} size 当前翻译框的内容尺寸 {w, h}
 * @param {Object} position 当前翻译框的坐标位置 {x, y}
 * @param {{left: number, width: number}|null} [bounds] 閱讀器章節裡翻譯框所在的那一頁；一般網頁不給，就是整個視窗
 * @param {number} [shownHeight] 框在這個位置上只要多高就好：使用者把縮矮的框（見 boxPlacement）放在比較低的地方時，
 *   照完整的高度收會把它推到上面去，不在他放的地方。完整的高度放不進視窗時不看這個，照舊從最上面開始放
 * @returns {Object} 修正后的安全尺寸和位置 {size, position}
 */
function clampTranBoxBounds(size, position, bounds, shownHeight = size.h) {
  const maxH = getMaxTranBoxContentHeight();
  const nextW = Math.min(size.w, getMaxTranBoxContentWidth(bounds));
  const nextH = Math.min(size.h, maxH);
  const fitH = size.h > maxH ? maxH : Math.min(size.h, shownHeight);

  return {
    size: {
      w: nextW,
      h: nextH,
    },
    position: {
      x: limitNumber(
        position.x,
        getMinTranBoxX(bounds),
        getMaxTranBoxX(nextW, bounds)
      ),
      y: limitNumber(position.y, 0, getMaxTranBoxY(fitH)),
    },
  };
}

// 舊版（2.3.2 以前）存的位置和預設位置差這麼多像素以內，就當成使用者沒有自己放過：
// 按標題列的按鈕時手抖會移動一兩像素，視窗的高度也常差一條書籤列
const OLD_PLACE_TOLERANCE = 24;

/**
 * 舊版存的紀錄是不是使用者自己放的。舊版不管他有沒有動過框都會存，只能看樣子猜：
 * 大小是預設值、位置也接近預設的才當成沒放過。猜錯成「自己放的」只是不會多讓開同一行；
 * 猜錯成「沒放過」的話，他放好的框每查一個字就跑掉一次
 */
function isPlacedByUser(stored, defaultSize, defaultPosition) {
  const { w, h, x, y } = stored;
  if (x === undefined || y === undefined) return false;
  return !(
    w === defaultSize.w &&
    h === defaultSize.h &&
    Math.abs(x - defaultPosition.x) <= OLD_PLACE_TOLERANCE &&
    Math.abs(y - defaultPosition.y) <= OLD_PLACE_TOLERANCE
  );
}

/**
 * 划词翻译框位置、尺寸及基础风格状态管理器自定义 Hook
 *
 * // REVIEW: 1. 属性变更不同步隐患。
 * //    `simpleStyle`、`hideClickAway`、`followSelection` 等状态是由初始传入的 `tranboxSetting` 属性进行 `useState` 初始化的。
 * //    如果用户在后续运行中，通过设置页面或控制面板动态修改了这些全局配置（导致传入的 `tranboxSetting` 改变），
 * //    本 Hook 内部的 state 不会同步接收并更新，导致翻译框依然处于挂载时的陈旧状态。
 * //    推荐通过 `useEffect` 监听 `tranboxSetting` 的改变并调用对应的 `set` 函数进行状态同步。
 */
export default function useTranBoxState(tranboxSetting) {
  // 解构获取翻译面板的初始参数设置项
  const {
    simpleStyle: initSimpleStyle = false,
    hideClickAway: initHideClickAway = false,
    followSelection: initFollowMouse = false,
    boxOffsetX = 0,
    boxOffsetY = 10,
  } = tranboxSetting;

  // 初始理想大小：极简/移动端 400x200，否则宽在 400 ~ 800、高在 200 ~ 600 之间取当前窗口的合适范围
  // （算法在 libs/tranboxPosition.js 的 getDefaultTranBoxSize）
  const { w: boxWidth, h: boxHeight } = getDefaultTranBoxSize(
    isMobile || initSimpleStyle
  );
  const initialBoxSizeRef = useRef({
    w: boxWidth,
    h: boxHeight,
  });
  const initialBoxPositionRef = useRef({
    x: (window.innerWidth - getTranBoxOuterWidth(boxWidth)) / 2,
    y: (window.innerHeight - getTranBoxOuterHeight(boxHeight)) / 2,
  });

  // 面板尺寸状态管理 (w: 宽, h: 高)
  const [boxSize, setBoxSize] = useState(initialBoxSizeRef.current);

  // 面板位置状态管理 (x: 左间距, y: 顶间距)
  const [boxPosition, setBoxPosition] = useState(initialBoxPositionRef.current);

  // 這一次開框的暫時擺法（由 hooks/useSelectionController.js 的 placeBox 決定），蓋過上面的大小與位置。
  // 不寫進儲存、也不寫回 boxSize：下一次開框從使用者放的位置、要的大小重新算，才不會越查越矮。
  // - x、y：框會蓋住選取的字時，暫時挪到哪裡；above：y 是框的底邊，內容變多時往上長
  // - maxHeight：那一側放得下的內容高度
  // - tight：使用者拖曳、拉伸時記著按下時是不是矮框的樣子（見 getShownTranBox），中途不切換
  // - auto：自動擺的，使用者還沒自己動過
  const [boxPlacement, setBoxPlacement] = useState(null);
  // 畫面上的框：位置、內容區最高多高、是不是矮框
  const shownBox = getShownTranBox(boxPosition, boxSize, boxPlacement);
  // 框這一次不在使用者放的位置上（會蓋到字而讓開、跟著選取、書頁裡）
  const isAway = boxPlacement?.x !== undefined || boxPlacement?.y !== undefined;
  // 在使用者放的位置上，內容區最高多高（框不在那裡時另外算）
  const ownHeight = isAway
    ? getShownTranBox(boxPosition, boxSize).maxHeight
    : shownBox.maxHeight;

  // 使用者存過的大小（還沒照視窗收過的原值）：給 getPreferredBoxSize 用，存回去的也是它
  const storedBoxSizeRef = useRef(null);
  // 使用者剛剛自己動過的（拖曳、拉大小、按「固定位置」），還沒交給儲存：大小 { w, h }、位置 { x, y, vh }，
  // vh 是放的時候視窗多高（下次讀回來時用它判斷位置要不要往上收，見下面）。只寫他動過的，寫進儲存時是合併的：
  // - 在比較小的視窗打開網頁、改變視窗大小、跟著選取移動，都只是這一頁暫時的樣子，
  //   寫回去的話會蓋掉他放好的位置，回到大視窗也回不去
  // - 沒動到的那一樣，這一頁記著的可能是舊的：他後來在別的分頁調過
  const userChangeRef = useRef(null);
  // 框是不是在使用者自己放的地方。沒放過時在預設的位置，查字時可以多讓開一點
  // （見 hooks/useSelectionController.js 的 placeBox）。只拉大小不算放過
  const [isOwnPlace, setIsOwnPlace] = useState(false);

  // 還沒照視窗收過的大小 size、位置 place（和在那裡有多高）：視窗改變時都從這裡重新收，
  // 縮小再放回來才會回到原來的樣子。空的就是現在的 boxSize、boxPosition 還沒收過
  const fullBoxRef = useRef({});
  const putBoxSize = useCallback((size) => {
    fullBoxRef.current.size = null;
    setBoxSize(size);
  }, []);
  const putBoxPosition = useCallback((position) => {
    fullBoxRef.current.place = null;
    setBoxPosition(position);
  }, []);
  // 大小或視窗變了：使用者放的位置重新收一次
  const fitBoxPosition = () => {
    const full = fullBoxRef.current;
    full.place = full.place || { position: boxPosition, height: ownHeight };
    const { position } = clampTranBoxBounds(
      full.size || boxSize,
      full.place.position,
      getTranBoxPageBounds(boxPosition, boxSize),
      full.place.height
    );
    setBoxPosition(position);
  };

  // 使用者動了框的位置：之後以現在這裡為準（會記住）
  const putUserPosition = ({ x, y }) => {
    userChangeRef.current = {
      ...userChangeRef.current,
      x,
      y,
      vh: window.innerHeight,
    };
    putBoxPosition({ x, y });
  };

  // 使用者拖標題列：框放在他放的地方。這一次為了避開字縮矮的高度先留著，一拖就取消的話，
  // 框會突然變高，又蓋住剛避開的字。只是被視窗底邊擋住的高度不算：內容還少時拖到很下面、
  // 之後譯文出來了，往上拖要長得回來
  const moveBox = ({ x, y }) => {
    putUserPosition({ x, y });
    setIsOwnPlace(true);
    setBoxPlacement({
      maxHeight: boxPlacement?.maxHeight,
      tight: shownBox.tight,
    });
  };

  // 使用者拉邊緣：{ x, w }，有拉高度時再加上 { y, h, maxHeight }（見 Selection/DraggableResizable.js）
  const resizeBox = ({ x, w, y, h = boxSize.h, maxHeight }) => {
    // 寬、高分開看：只拉寬時，高度還是他原本要的，不是這個視窗收過的
    const wanted = storedBoxSizeRef.current || boxSize;
    storedBoxSizeRef.current = {
      w: w === boxSize.w ? wanted.w : w,
      h: h === boxSize.h ? wanted.h : h,
    };
    userChangeRef.current = {
      ...userChangeRef.current,
      ...storedBoxSizeRef.current,
    };
    setBoxSize({ w, h });
    fullBoxRef.current.size = storedBoxSizeRef.current;

    const { position: shown, tight } = shownBox;
    const isWidthOnly = y === undefined;
    setBoxPlacement({
      ...(isAway && { x, y }),
      maxHeight,
      // 只拉寬：上下的位置、暫時縮矮的高度、固定住哪一邊都照舊
      ...(isWidthOnly && {
        y: boxPlacement?.y,
        above: boxPlacement?.above,
        maxHeight: boxPlacement?.maxHeight,
      }),
      tight,
    });

    // 拉左邊、上面時框的位置也變了。框為了避開字挪走的那個方向只是這一次的，他放的位置不變；
    // 沒有挪走的方向（例如只往下讓開、左右沒動）就跟著改，下次開出來才和他拉完的一樣
    const place = {
      x: shown.x === boxPosition.x ? x : boxPosition.x,
      y:
        isWidthOnly || shown.above || shown.y !== boxPosition.y
          ? boxPosition.y
          : y,
    };
    if (place.x !== boxPosition.x || place.y !== boxPosition.y) {
      putUserPosition(place);
    } else if (isAway) {
      fitBoxPosition();
    }
  };

  // 极简样式状态
  const [simpleStyle, setSimpleStyle] = useState(initSimpleStyle);
  // 点击空白处是否收起状态
  const [hideClickAway, setHideClickAway] = useState(initHideClickAway);
  // 是否跟随文字选区定位状态
  const [followSelection, setFollowSelection] = useState(initFollowMouse);
  // 跟著選取移動的框按下「固定位置」：之後都停在現在這裡，一樣記住
  const changeFollowSelection = (updater) => {
    if (followSelection) {
      const { x, y, above } = shownBox.position;
      putUserPosition({ x, y: above ? boxPosition.y : y });
      setIsOwnPlace(true);
    }
    setFollowSelection(updater);
  };

  // 首次挂载副作用：从 Storage 中读取之前保存的持久化翻译面板尺寸和位置，并根据当前浏览器窗口边界重新进行溢出修正
  useEffect(() => {
    (async () => {
      try {
        const stored = (await getTranBox()) || {};
        const { w, h, x, y, vh, own } = stored;
        const hasSize = w > 0 && h > 0;
        const size = hasSize ? { w, h } : initialBoxSizeRef.current;
        // 只拉過大小、沒搬過框的紀錄裡沒有位置：從預設的位置開始，一樣要照他拉的大小收進視窗，
        // 不然拉寬過的框在比較窄的視窗、放大的網頁裡，關閉鈕會在畫面外
        const place = {
          x: x ?? initialBoxPositionRef.current.x,
          y: y ?? initialBoxPositionRef.current.y,
        };
        const next = clampTranBoxBounds(
          size,
          place,
          null,
          // 存的時候視窗沒有比現在高：再低的位置也是使用者自己放的（框正好縮矮著），照他放的。
          // 預設的位置是照現在的視窗算的，也一樣。
          // 不然就是在比較高的視窗存的（例如外接螢幕），照完整的高度往上移
          y == null || vh <= window.innerHeight
            ? ROOMY_CONTENT_HEIGHT
            : undefined
        );

        if (hasSize) {
          storedBoxSizeRef.current = size;
          fullBoxRef.current.size = size;
          setBoxSize(next.size);
        }
        fullBoxRef.current.place = {
          position: place,
          height: getShownTranBox(next.position, next.size).maxHeight,
        };
        setBoxPosition(next.position);
        setIsOwnPlace(
          own ??
            isPlacedByUser(
              stored,
              initialBoxSizeRef.current,
              initialBoxPositionRef.current
            )
        );
      } catch (err) {
        // 忽略异常
      }
    })();
  }, []);

  // 翻譯框「想要」的大小：使用者存過的優先，沒有就照現在的視窗（給了 bounds 就是那一頁）算預設值。
  // 閱讀器章節的 iframe 是先建好空的、閱讀器之後才定大小，掛載時照當時的視窗算出來（或收過）的大小
  // 可能小到不能用；章節裡第一次開框時用這個重新算一次（見 hooks/useSelectionController.js）
  const getPreferredBoxSize = useCallback(
    (bounds) =>
      storedBoxSizeRef.current ||
      getDefaultTranBoxSize(isMobile || simpleStyle, bounds),
    [simpleStyle]
  );

  // 监听浏览器窗口大小变化，动态限制翻译框边界，防止窗口缩小导致翻译框被挤出屏幕
  useEffect(() => {
    function handleResize() {
      // 閱讀器章節重新排版時章節的視窗也會收到 resize：照翻譯框所在的那一頁收，不是整章的寬度。
      // 這裡只保證框不跨頁、不比一頁寬。頁寬變了（視窗大小、字級）之後，框原本的位置落在哪一頁、
      // 是不是閱讀器露出來的那一頁，章節自己不知道；下次開框會照選取文字重新放
      // （hooks/useSelectionController.js 的 placeBox）
      const full = fullBoxRef.current;
      full.size = full.size || boxSize;
      const { size } = clampTranBoxBounds(
        full.size,
        boxPosition,
        getTranBoxPageBounds(boxPosition, boxSize)
      );
      setBoxSize(size);
      fitBoxPosition();
      // 使用者拉過大小、這一次暫時擺在別處的框：沒有人會重新擺它（見 useSelectionController 的
      // replaceBoxRef），一樣收進視窗，標題列那排按鈕才按得到
      if (isAway && !boxPlacement.auto) {
        const { position, maxHeight } = shownBox;
        const { x, y } = clampTranBoxBounds(
          size,
          position,
          getTranBoxPageBounds(position, boxSize),
          maxHeight
        ).position;
        setBoxPlacement({
          ...boxPlacement,
          x,
          // 固定住底邊的框，頂邊怎麼收由 getShownTranBox 決定
          y: position.above ? boxPlacement.y : y,
        });
      }
    }

    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  });

  // 副作用：使用者改了翻译面板的大小 (boxSize) 或位置 (boxPosition) 时，防抖式将其写入存储进行持久化保存
  // 注意：在 iframe 内运行时，不触发持久化，避免多框架环境读写冲突导致布局错乱
  useEffect(() => {
    const change = userChangeRef.current;
    if (isIframe || !change) return;
    userChangeRef.current = null;
    debouncePutTranBox({ ...change, own: isOwnPlace });
  }, [boxSize, boxPosition, isOwnPlace]);

  return {
    boxSize,
    setBoxSize: putBoxSize,
    getPreferredBoxSize,
    boxPosition,
    setBoxPosition: putBoxPosition,
    isOwnPlace,
    boxPlacement,
    setBoxPlacement,
    shownBox,
    moveBox,
    resizeBox,
    simpleStyle,
    setSimpleStyle,
    hideClickAway,
    setHideClickAway,
    followSelection,
    setFollowSelection: changeFollowSelection,
    boxOffsetX,
    boxOffsetY,
  };
}
