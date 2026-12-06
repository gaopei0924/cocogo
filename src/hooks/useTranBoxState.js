import { useState, useEffect, useRef, useCallback } from "react";
import { limitNumber } from "../libs/utils";
import { isMobile } from "../libs/mobile";
import { debouncePutTranBox, getTranBox } from "../libs/storage";
import { isIframe } from "../libs/iframe";
import {
  getDefaultTranBoxSize,
  getMaxTranBoxContentWidth,
  getMaxTranBoxContentHeight,
  getMinTranBoxX,
  getMaxTranBoxX,
  getMaxTranBoxY,
  getTranBoxOuterWidth,
  getTranBoxOuterHeight,
  getTranBoxPageBounds,
} from "../libs/tranboxPosition";

/**
 * 限制翻译框的尺寸和位置，确保其不会溢出当前浏览器视口
 * @param {Object} size 当前翻译框的内容尺寸 {w, h}
 * @param {Object} position 当前翻译框的坐标位置 {x, y}
 * @param {{left: number, width: number}|null} [bounds] 閱讀器章節裡翻譯框所在的那一頁；一般網頁不給，就是整個視窗
 * @returns {Object} 修正后的安全尺寸和位置 {size, position}
 */
function clampTranBoxBounds(size, position, bounds) {
  const nextW = Math.min(size.w, getMaxTranBoxContentWidth(bounds));
  const nextH = Math.min(size.h, getMaxTranBoxContentHeight());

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
      y: limitNumber(position.y, 0, getMaxTranBoxY(nextH)),
    },
  };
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

  // 极简样式状态
  const [simpleStyle, setSimpleStyle] = useState(initSimpleStyle);
  // 点击空白处是否收起状态
  const [hideClickAway, setHideClickAway] = useState(initHideClickAway);
  // 是否跟随文字选区定位状态
  const [followSelection, setFollowSelection] = useState(initFollowMouse);

  // 使用者存過的大小（還沒照視窗收過的原值），給 getPreferredBoxSize 用
  const storedBoxSizeRef = useRef(null);

  // 首次挂载副作用：从 Storage 中读取之前保存的持久化翻译面板尺寸和位置，并根据当前浏览器窗口边界重新进行溢出修正
  useEffect(() => {
    (async () => {
      try {
        const { w, h, x, y } = (await getTranBox()) || {};
        if (w > 0 && h > 0) {
          storedBoxSizeRef.current = { w, h };
        }
        const next = clampTranBoxBounds(
          {
            w: w !== undefined ? w : initialBoxSizeRef.current.w,
            h: h !== undefined ? h : initialBoxSizeRef.current.h,
          },
          {
            x: x !== undefined ? x : initialBoxPositionRef.current.x,
            y: y !== undefined ? y : initialBoxPositionRef.current.y,
          }
        );

        if (w !== undefined && h !== undefined) {
          setBoxSize(next.size);
        }
        if (x !== undefined && y !== undefined) {
          setBoxPosition(next.position);
        }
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
      // （hooks/useSelectionController.js 的 placeBoxOnReaderPage）
      const next = clampTranBoxBounds(
        boxSize,
        boxPosition,
        getTranBoxPageBounds(boxPosition, boxSize)
      );
      setBoxSize(next.size);
      setBoxPosition(next.position);
    }

    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, [boxSize, boxPosition]);

  // 副作用：当翻译面板的大小 (boxSize) 或位置 (boxPosition) 发生改变时，防抖式将其写入存储进行持久化保存
  // 注意：在 iframe 内运行时，不触发持久化，避免多框架环境读写冲突导致布局错乱
  useEffect(() => {
    if (!isIframe && boxSize.w > 0 && boxSize.h > 0) {
      debouncePutTranBox({
        ...boxSize,
        ...boxPosition,
      });
    }
  }, [boxSize, boxPosition]);

  return {
    boxSize,
    setBoxSize,
    getPreferredBoxSize,
    boxPosition,
    setBoxPosition,
    simpleStyle,
    setSimpleStyle,
    hideClickAway,
    setHideClickAway,
    followSelection,
    setFollowSelection,
    boxOffsetX,
    boxOffsetY,
  };
}
