import { useState, useCallback, useMemo, useEffect, useRef } from "react";
import { sleep, limitNumber } from "../libs/utils";
import { isMobile } from "../libs/mobile";
import { isTrustedEvent } from "../libs/trustedEvent";
import useAutoHideTranBtn from "./useAutoHideTranBtn";
import {
  APP_CONSTS,
  OPT_TRANBOX_BTN_POSITION_FIXED,
  OPT_TRANBOX_BTN_POSITION_MOUSE,
  OPT_TRANBOX_TRIGGER_HOVER,
  OPT_TRANBOX_TRIGGER_SELECT,
  OPT_TRANBOX_INTERACT_CLICK,
  OPT_TRANBOX_INTERACT_DBLCLICK,
} from "../config";
import {
  getMaxTranBoxContentWidth,
  getMaxTranBoxContentHeight,
  getMinTranBoxX,
  getMaxTranBoxX,
  getOpeningTranBoxPosition,
  getTranBoxAwayFromSelection,
  getTranBoxBesideSelection,
  getTranBoxPageBounds,
  getTranBoxTop,
  getTranBtnPosition,
  isTranBoxInView,
  TRANBTN_SIZE,
} from "../libs/tranboxPosition";
import {
  isInTranboxResult,
  isSelectionInTranboxResult,
} from "../libs/tranboxResult";
import {
  comparableText,
  findContextContainer,
  readContextText,
  readSelectionText,
} from "../libs/selectionText";
import { getSelectionLine } from "../libs/selectionLine";
import { getReaderPageBounds } from "../libs/readerPage";
import {
  captureSelection,
  isCapturedSelection,
  isSelectionKey,
  isSelectionOnScreen,
} from "../libs/userSelection";

const TRANBTN_MOUSE_GAP = isMobile ? 16 : 12;
// 視窗大小停下來多久之後才重新擺翻譯框（毫秒）：拉視窗時 resize 會連續送出，
// 閱讀器也要一點時間才重新分頁完
const REPLACE_BOX_DELAY_MS = 100;

function getPointerPosition(e) {
  const touch = e?.changedTouches?.[0] || e?.touches?.[0];
  if (typeof touch?.pageX === "number" && typeof touch?.pageY === "number") {
    return {
      x: touch.pageX,
      y: touch.pageY,
    };
  }

  if (typeof e?.pageX === "number" && typeof e?.pageY === "number") {
    return {
      x: e.pageX,
      y: e.pageY,
    };
  }

  return null;
}

function limitButtonPosition(value, min, max) {
  const safeMax = Math.max(min, max);
  return Math.min(Math.max(value, min), safeMax);
}

function getPointerButtonPosition(
  pointerPosition,
  btnOffsetX = 0,
  btnOffsetY = 0
) {
  if (!pointerPosition) return null;

  const offsetX = Number(btnOffsetX) || 0;
  const offsetY = Number(btnOffsetY) || 0;
  // 閱讀器章節的視窗有好幾頁寬，左右只算滑鼠所在的那一頁，不然頁面右緣的按鈕會被切掉
  const { left: pageLeft, width: pageWidth } = getReaderPageBounds(
    pointerPosition.x - window.scrollX
  ) || { left: 0, width: window.innerWidth };
  const viewportLeft = window.scrollX + pageLeft;
  const viewportTop = window.scrollY;
  const viewportRight = viewportLeft + pageWidth;
  const viewportBottom = viewportTop + window.innerHeight;

  let left = pointerPosition.x + TRANBTN_MOUSE_GAP + offsetX;
  let top = pointerPosition.y + TRANBTN_MOUSE_GAP + offsetY;

  if (left + TRANBTN_SIZE > viewportRight) {
    left = pointerPosition.x - TRANBTN_MOUSE_GAP - TRANBTN_SIZE + offsetX;
  }
  if (top + TRANBTN_SIZE > viewportBottom) {
    top = pointerPosition.y - TRANBTN_MOUSE_GAP - TRANBTN_SIZE + offsetY;
  }

  const finalLeft = limitButtonPosition(
    left,
    viewportLeft,
    viewportRight - TRANBTN_SIZE
  );
  const finalTop = limitButtonPosition(
    top,
    viewportTop,
    viewportBottom - TRANBTN_SIZE
  );

  return {
    x: finalLeft - offsetX,
    y: finalTop - offsetY,
  };
}

function getEventPath(e) {
  return typeof e?.composedPath === "function" ? e.composedPath() : [];
}

function getOriginalEventTarget(e) {
  return getEventPath(e)?.[0] || e?.target;
}

function getSelectionRootFromEvent(e) {
  const target = getOriginalEventTarget(e);
  const root = target?.getRootNode?.();
  return root?.getSelection ? root : document;
}

function isTranboxEvent(e) {
  return getEventPath(e).some(
    (node) =>
      node?.id === APP_CONSTS.boxID ||
      node?.classList?.contains?.(`${APP_CONSTS.boxID}_wrapper`)
  );
}

function isPanelInteractiveTarget(target) {
  return Boolean(
    target?.closest?.(
      'button, input, textarea, select, [role="tab"], [role="button"]'
    )
  );
}

function isPanelInteractiveEvent(e) {
  return getEventPath(e).some((node) => isPanelInteractiveTarget(node));
}

function isTranButtonEvent(e) {
  return getEventPath(e).some((node) =>
    node?.classList?.contains?.("KT-tranbtn")
  );
}

function isUsableRect(rect) {
  if (!rect) return false;
  return Boolean(
    rect.width ||
      rect.height ||
      rect.left ||
      rect.right ||
      rect.top ||
      rect.bottom
  );
}

function getRangeRects(range) {
  try {
    const rect = range.getBoundingClientRect();
    const rects = range.getClientRects();
    return {
      rect,
      lastRect: rects.length > 0 ? rects[rects.length - 1] : rect,
      rects: Array.from(rects),
    };
  } catch {
    return null;
  }
}

function getSelectionRects(selection) {
  return selection?.rangeCount ? getRangeRects(selection.getRangeAt(0)) : null;
}

// 選取範圍的副本：之後網頁捲動、重新排版，或選取換掉、消失了，都還量得到這段文字現在在哪裡
function cloneSelectionRange(selection) {
  try {
    return selection.getRangeAt(0).cloneRange();
  } catch {
    return null;
  }
}

/**
 * 閱讀器章節裡選取範圍跨了頁時，只留使用者看得到的那一頁裡的部分。
 * 連按三下選整段，這一段可能是從上一頁接過來的（或接到下一頁）：整個範圍的外框橫跨兩頁，
 * 左緣在前一頁，照它放的話翻譯框會開在看不到的那一頁。章節自己不知道閱讀器露出哪一頁，
 * 但放開滑鼠的位置一定在看得到的那一頁，所以用它來挑。
 * 不是閱讀器章節、沒有滑鼠位置、沒有跨頁、或滑鼠那一頁沒選到東西時回傳 null（照整個範圍）。
 */
function getSelectionRectsOnPointerPage(selectionRects, pointerPosition) {
  if (!pointerPosition || !selectionRects?.rects) return null;
  const bounds = getReaderPageBounds(pointerPosition.x - window.scrollX);
  if (!bounds) return null;

  const rects = selectionRects.rects.filter(isUsableRect);
  const onPage = rects.filter((rect) => {
    const center = (rect.left + rect.right) / 2;
    return center >= bounds.left && center < bounds.left + bounds.width;
  });
  if (onPage.length === 0 || onPage.length === rects.length) return null;

  const left = Math.min(...onPage.map((rect) => rect.left));
  const top = Math.min(...onPage.map((rect) => rect.top));
  const right = Math.max(...onPage.map((rect) => rect.right));
  const bottom = Math.max(...onPage.map((rect) => rect.bottom));
  return {
    rect: {
      left,
      top,
      right,
      bottom,
      width: right - left,
      height: bottom - top,
    },
    lastRect: onPage[onPage.length - 1],
  };
}

/**
 * 閱讀器章節（多欄分頁，見 libs/readerPage.js）裡這段文字所在的那一頁；
 * 不是閱讀器章節、或沒有位置可用時回傳 null（照一般網頁處理）。
 */
function getRectPageBounds(rect) {
  if (!rect) return null;
  // 往右移一點再判斷：文字貼著頁面左緣時，小數誤差不會把它算到前一頁
  return getReaderPageBounds(rect.left + Math.min(1, (rect.width || 0) / 2));
}

/**
 * 「固定位置」的翻譯按鈕：貼著選取文字最後一行的右下角，放不下才換地方（見 getTranBtnPosition）。
 * 回傳整份文件的座標，而且先扣掉使用者設定的偏移：按鈕自己會再加上去（見 Selection/TranBtn.js）
 */
function getSelectionButtonPosition(
  { rect, lastRect, pointerPosition },
  btnOffsetX,
  btnOffsetY
) {
  if (!lastRect) return null;

  const offsetX = Number(btnOffsetX) || 0;
  const offsetY = Number(btnOffsetY) || 0;
  const { x, y } = getTranBtnPosition(rect, lastRect, {
    offsetX,
    offsetY,
    bounds: getRectPageBounds(lastRect),
    pointer: pointerPosition && {
      x: pointerPosition.x - window.scrollX,
      y: pointerPosition.y - window.scrollY,
    },
  });
  return {
    x: x - offsetX + window.scrollX,
    y: y - offsetY + window.scrollY,
  };
}

/**
 * 選取文字現在的位置（視窗座標）。選完到按下翻譯按鈕之間網頁可能捲動過，
 * 框開著的時候也可能重新排版，所以用當時的範圍重新量；量不到時用做快照當時的位置。
 */
function getSnapshotRect(snapshot) {
  const current = snapshot.range && getRangeRects(snapshot.range);
  const onPage = getSelectionRectsOnPointerPage(
    current,
    snapshot.pointerPosition
  );
  if (onPage) return onPage.rect;
  return isUsableRect(current?.rect) ? current.rect : snapshot.rect;
}

// 上下文最多留這麼多字
const CONTEXT_MAX_LENGTH = 1000;

/**
 * 節點所在的那一段，畫面上看得到的文字整理成上下文：Cocogo 的譯文、藏起來的內容都不算
 * （見 libs/selectionText.js）。找不到這樣的一段時是空字串：不送上下文，
 * 不會退回元素或整個網頁的 textContent。
 * 多讀幾倍的字再整理，連續空白併掉之後才夠 CONTEXT_MAX_LENGTH
 */
function readContextAround(node) {
  return readContextText(findContextContainer(node), CONTEXT_MAX_LENGTH * 4)
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, CONTEXT_MAX_LENGTH);
}

// 節點在網頁元件的 shadow root 裡面
function isInShadowTree(node) {
  const root = node?.getRootNode?.();
  return Boolean(root && root !== node && root.host);
}

/**
 * AI 字典的上下文：選取文字所在的那一段。範圍正常時只看選取所在的地方，
 * 那裡找不到一段就不送上下文，不改看放開滑鼠的地方。
 * Chrome 在網頁的 shadow DOM 裡選字時，window.getSelection() 的文字是對的，
 * 範圍卻收合在宿主外面（指向宿主的父元素），從範圍找不到選取的那一段；
 * 只有這時才改用放開滑鼠處（事件真正的目標，在 shadow DOM 裡面）所在的那一段。
 */
function getSelectionContext(selection, target) {
  try {
    const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
    if (range && !range.collapsed) {
      return readContextAround(range.commonAncestorContainer);
    }
    return isInShadowTree(target) ? readContextAround(target) : "";
  } catch {
    return "";
  }
}

// 比對兩段文字是不是同一段選取：瀏覽器給右鍵選單的文字，空白與換行和 selection.toString()
// 不一定相同（換行可能變成空白、也可能整個不見），所以把空白全部拿掉再比
const withoutSpaces = (text) => text.replace(/\s+/g, "");
const sameSelectionText = (a, b) =>
  typeof a === "string" &&
  typeof b === "string" &&
  withoutSpaces(a) !== "" &&
  withoutSpaces(a) === withoutSpaces(b);

// 網頁上現在的選取是不是這份快照的那一段。做了快照之後，雙語對照的譯文可能才插進選取範圍：
// 瀏覽器給的文字多了譯文，這時改用濾掉譯文的原文比
const isSnapshotSelection = (snapshot, selection) => {
  const raw = selection?.toString().trim();
  if (!snapshot || !raw) return false;
  if (
    sameSelectionText(snapshot.rawText, raw) ||
    sameSelectionText(snapshot.text, raw)
  ) {
    return true;
  }
  const own = readSelectionText(selection);
  return own !== raw && comparableText(own) === comparableText(snapshot.text);
};

export default function useSelectionController({
  tranboxSetting,
  followSelection,
  boxOffsetX,
  boxOffsetY,
  boxSize,
  setBoxSize,
  getPreferredBoxSize,
  boxPosition,
  setBoxPosition,
  isOwnPlace,
  boxPlacement,
  setBoxPlacement,
  hideClickAway,
}) {
  const {
    hideTranBtn = false,
    triggerMode,
    btnPositionMode = OPT_TRANBOX_BTN_POSITION_FIXED,
    btnOffsetX = 0,
    btnOffsetY = 0,
    tranboxInteractMode = "-",
  } = tranboxSetting;

  const [showBox, setShowBox] = useState(false);
  // 上一次送出查詢、重新擺框是什麼時候（見 Selection/TranBox.js 標題列的 ignoreDoubleClick）
  const [openedAt, setOpenedAt] = useState(0);
  // 開框時要不要把鍵盤焦點移進原文欄位：只有從鍵盤開的（快速鍵、油猴選單）才要。
  // 用滑鼠選字開的框不搶焦點，方向鍵、空白鍵照樣留給網頁（例如 Kobo 翻頁）
  const [boxAutoFocus, setBoxAutoFocus] = useState(false);
  const [showBtn, setShowBtn] = useState(false);
  const [selectedText, setSelText] = useState("");
  const [text, setText] = useState("");
  // 快速鍵開框時選取不是使用者自己選的（見 openDraft）：字先放進原文欄位、不翻譯
  const [draftText, setDraftText] = useState("");
  const [textContext, setTextContext] = useState("");
  const [position, setPosition] = useState({ x: 0, y: 0 });
  const selectionRootRef = useRef(document);
  const pendingSelectionRef = useRef(null);
  // 目前（或上一次）框裡翻的是哪一份選取（見 hasNewSelection）
  const committedSelectionRef = useRef(null);
  // 🔒 使用者最後一次用滑鼠、觸控或鍵盤選取鍵在網頁上選的範圍與文字（見 libs/userSelection.js）
  const userSelectionRef = useRef(null);
  // 按下滑鼠（觸控）那一刻的選取：放開時選取變了，才是使用者這一下選的（見 handleSelectionEvent）
  const selectionAtPressRef = useRef(null);
  // 按了鍵盤選取鍵、還沒記下新選取的計時器（見 flushKeyboardSelection）
  const keyboardCaptureTimerRef = useRef(null);
  // 這個 frame 在閱讀器章節裡開過框了沒有（見 fitBoxToReaderPage）
  const sizedOnReaderPageRef = useRef(false);
  // 框現在的位置是照哪一份選取擺的（見 placeBox）；視窗大小改變時照它重新擺
  const placedSnapshotRef = useRef(null);

  const getActiveSelection = useCallback(
    () => selectionRootRef.current?.getSelection?.() || window.getSelection(),
    []
  );

  useAutoHideTranBtn(showBtn, setShowBtn, getActiveSelection);

  // 閱讀器章節裡框的大小：寬度收在選取文字所在的那一頁。
  // 要在開框的當下算：章節 iframe 是先建好空的、閱讀器之後才定寬度，掛載時照當時的視窗算的預設大小
  // 可能小到不能用，這個 frame 第一次開框時照現在這一頁重新算一次；之後沿用目前的大小（使用者可能自己拉過）
  const fitBoxToReaderPage = useCallback(
    (bounds) => {
      const preferred = sizedOnReaderPageRef.current
        ? null
        : getPreferredBoxSize?.(bounds);
      sizedOnReaderPageRef.current = true;
      const base = preferred || boxSize;
      const size = {
        w: Math.min(base.w, getMaxTranBoxContentWidth(bounds)),
        h: Math.min(base.h, getMaxTranBoxContentHeight()),
      };
      if (size.w !== boxSize.w || size.h !== boxSize.h) {
        setBoxSize?.(size);
      }
      return size;
    },
    [boxSize, setBoxSize, getPreferredBoxSize]
  );

  // 開框時（以及視窗大小改變後）框放哪裡：不蓋住剛選的字，讀者才能對照前後文。
  // - 閱讀器章節（Kobo 這類多欄分頁的章節 iframe）：不管有沒有釘住，一律放在選取文字的下面或上面，
  //   左右收在選取文字所在的那一頁。章節裡的固定座標是整章的座標，照一般網頁放在上次的位置
  //   或視窗正中間，第二頁以後多半落在看不到的地方
  // - 跟隨選取：一樣放在選取文字的下面或上面，範圍是整個視窗
  // - 固定位置：停在使用者放的地方，真的會蓋到選取的字才暫時挪開，盡量連同一行的字都不蓋；
  //   使用者放的位置（會存起來）不變。使用者沒有自己放過時，蓋到同一行其他的字也挪開
  // 高度縮到剩下的空間時只限制這一次（boxPlacement），不改使用者要的大小
  const placeBox = useCallback(
    (snapshot) => {
      // 在翻譯框裡選的字：框就在眼前，不動
      if (snapshot.source === "panel") return;

      placedSnapshotRef.current = snapshot;
      const rect = getSnapshotRect(snapshot);
      const bounds = getRectPageBounds(rect);
      if (!bounds && !followSelection) {
        const start = getOpeningTranBoxPosition(boxPosition, boxSize);
        setBoxPlacement({
          auto: true,
          ...(start.y < boxPosition.y && { y: start.y }),
          ...getTranBoxAwayFromSelection(
            rect,
            start,
            boxSize,
            getSelectionLine(snapshot.range, rect),
            !isOwnPlace
          ),
        });
        return;
      }
      if (!rect) return;

      const size = bounds ? fitBoxToReaderPage(bounds) : boxSize;
      const placement = getTranBoxBesideSelection(rect, size.h, boxOffsetY);
      setBoxPosition({
        x: limitNumber(
          (rect.left + rect.right) / 2 + boxOffsetX,
          getMinTranBoxX(bounds),
          getMaxTranBoxX(size.w, bounds)
        ),
        y: getTranBoxTop(placement),
      });
      setBoxPlacement({ auto: true, ...placement });
    },
    [
      followSelection,
      boxOffsetX,
      boxOffsetY,
      boxSize,
      boxPosition,
      isOwnPlace,
      setBoxPosition,
      setBoxPlacement,
      fitBoxToReaderPage,
    ]
  );

  // 視窗大小改變後（拉視窗、閱讀器改字級）：這一次的位置與高度上限是照舊的視窗算的，
  // 框開著、使用者也還沒自己動過的話，照同一段字重新擺一次
  const replaceBoxRef = useRef(null);
  useEffect(() => {
    replaceBoxRef.current = () => {
      const snapshot = placedSnapshotRef.current;
      if (!showBox || !boxPlacement?.auto || !snapshot) return;

      const rect = getSnapshotRect(snapshot);
      // 閱讀器重新分頁後那段字可能換了一頁。章節自己不知道讀者正在看哪一頁，框不跟過去
      const bounds = getRectPageBounds(rect);
      const boxBounds = getTranBoxPageBounds(boxPosition, boxSize);
      const isGone =
        !rect ||
        rect.bottom <= 0 ||
        rect.top >= window.innerHeight ||
        (bounds && bounds.left !== boxBounds?.left);
      if (!isGone) {
        placeBox(snapshot);
        return;
      }

      // 那段字看不到了（捲走了、換到別頁）：不用避開它，框留在原地。
      // 視窗小到放不下時，回到使用者放的位置（useTranBoxState 已經把那裡收進新的視窗）：
      // 不然標題列那排按鈕會留在畫面外，關不掉、也拖不回來
      const box = { ...boxPosition, maxHeight: boxSize.h, ...boxPlacement };
      if (!isTranBoxInView(box, boxSize.w)) setBoxPlacement({ auto: true });
    };
  });
  // 監聽只掛一次、從 ref 拿最新的函式：useTranBoxState 也聽 resize，它先更新了狀態，
  // 這裡跟著狀態重新掛監聽的話，會漏掉正在處理的這一次。
  // 行動裝置不做：打字時跳出鍵盤也是 resize，框會在使用者打字時跳走
  useEffect(() => {
    if (isMobile) return;

    let timer = null;
    const handleResize = () => {
      clearTimeout(timer);
      timer = setTimeout(() => replaceBoxRef.current(), REPLACE_BOX_DELAY_MS);
    };
    window.addEventListener("resize", handleResize);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("resize", handleResize);
    };
  }, []);

  // focus：開框後要不要把焦點移進原文欄位。要和 setShowBox 在同一批更新裡設定，
  // 原文欄位只在掛載（框打開）的那一刻讀一次
  const commitSelectionSnapshot = useCallback(
    (snapshot, { focus = false } = {}) => {
      if (!snapshot?.text) return;

      // 已經送去翻譯過的字，之後快速鍵在選取消失後沿用它（見 handleToggleTranbox）也直接翻：
      // 送的還是同一段字，不會多送出網頁想要的東西
      pendingSelectionRef.current = { ...snapshot, fromUser: true };
      committedSelectionRef.current = snapshot;
      placeBox(snapshot);
      setSelText(snapshot.text);
      setTextContext(snapshot.context);
      setShowBtn(false);
      setDraftText("");
      setText(snapshot.text);
      setBoxAutoFocus(focus);
      setOpenedAt(Date.now());
      setShowBox(true);
    },
    [placeBox]
  );

  // 🔒 快速鍵開框、但選取不是使用者自己選的或看不到（見 isUserSelection）：框照樣打開、
  //    字填進原文欄位，不翻譯、也不帶上下文（上下文不在欄位裡，使用者看不到送出了什麼）。
  //    使用者看過再按 ⌘/Ctrl + Enter 或 ✓ 才翻（見 Selection/TranForm.js 的 draft）
  const openDraft = useCallback(
    (snapshot) => {
      // 框裡已經是這份選取了：再按一次快速鍵是關框（見 hasNewSelection）
      committedSelectionRef.current = snapshot;
      placeBox(snapshot);
      setShowBtn(false);
      setTextContext("");
      setText("");
      setDraftText(snapshot.text);
      setBoxAutoFocus(true);
      setShowBox(true);
    },
    [placeBox]
  );

  // 翻譯框送出（快速鍵、✓、貼上）：草稿已經變成要翻的字，不再留著
  const submitText = useCallback((value) => {
    setDraftText("");
    setText(value);
  }, []);

  // 記下用鍵盤選的範圍。按鍵改選取是在 keydown 處理完之後，所以按下時排到下一輪才記；
  // 快速鍵開框時還沒輪到的話當場補記（那時選取早就改好了）
  const flushKeyboardSelection = useCallback(() => {
    if (keyboardCaptureTimerRef.current === null) return;
    clearTimeout(keyboardCaptureTimerRef.current);
    keyboardCaptureTimerRef.current = null;
    userSelectionRef.current = captureSelection(window.getSelection());
  }, []);

  // 現在的選取是使用者自己選的（不是網頁用程式選的），而且至少一部分還在畫面上
  const isUserSelection = useCallback(
    (selection) => {
      flushKeyboardSelection();
      const captured = userSelectionRef.current;
      return (
        isCapturedSelection(selection, captured) &&
        isSelectionOnScreen(selection, captured.pointerPosition)
      );
    },
    [flushKeyboardSelection]
  );

  const createSelectionSnapshot = useCallback(
    (selection, pointerPosition, source, target) => {
      // 雙語對照時，選取範圍裡 Cocogo 自己插入的譯文不算（見 libs/selectionText.js）
      const currentSelectedText = readSelectionText(selection);
      if (!currentSelectedText) return null;
      const selectionRects = getSelectionRects(selection);
      // 閱讀器章節裡選取範圍跨頁時，位置只看使用者看得到的那一頁
      const onPage = getSelectionRectsOnPointerPage(
        selectionRects,
        pointerPosition
      );
      const rect =
        onPage?.rect ||
        (isUsableRect(selectionRects?.rect) ? selectionRects.rect : null);
      const lastRect =
        onPage?.lastRect ||
        (isUsableRect(selectionRects?.lastRect)
          ? selectionRects.lastRect
          : rect);

      return {
        text: currentSelectedText,
        // 瀏覽器看到的選取文字（可能夾著譯文），只用來和右鍵選單送來的文字比對
        rawText: selection.toString().trim(),
        context: getSelectionContext(selection, target),
        pointerPosition,
        source,
        range: cloneSelectionRange(selection),
        rect,
        lastRect,
      };
    },
    []
  );

  // 快速鍵與右鍵選單沒有滑鼠位置。同一段選取剛才是用滑鼠選的話，沿用當時放開滑鼠的位置：
  // 閱讀器章節裡選取範圍跨頁時，靠它知道使用者看的是哪一頁（見 getSelectionRectsOnPointerPage）
  const createLiveSnapshot = useCallback(
    (selection) => {
      const pending = pendingSelectionRef.current;
      const sameAsPending =
        pending?.source === "page" && isSnapshotSelection(pending, selection);
      return createSelectionSnapshot(
        selection,
        (sameAsPending && pending.pointerPosition) || null,
        "page"
      );
    },
    [createSelectionSnapshot]
  );

  // 框開著時，網頁上現在選取的是不是另一段文字（和框裡正在翻的那一段不同）。
  // 用滑鼠開的框不搶焦點，讀者會開著框繼續翻頁、再選別的字按快速鍵：
  // 這時要改翻新選的字，不是把（可能留在上一頁、已經看不到的）框關掉。
  // 選取在翻譯框自己裡面時不算：Chrome 對 shadow root 裡的選取一律回報 isCollapsed。
  // 🔒 網頁用程式換的選取也不算：框開著時按快速鍵照樣是關框，不改翻網頁選的字
  const hasNewSelection = useCallback(() => {
    try {
      const selection = window.getSelection();
      if (!selection?.toString().trim() || selection.isCollapsed) return false;
      flushKeyboardSelection();
      if (!isCapturedSelection(selection, userSelectionRef.current)) {
        return false;
      }
      // 框裡是還沒送出的草稿，使用者自己選了看得到的字：要翻，和草稿是同一個字也一樣
      if (draftText && isUserSelection(selection)) return true;
      return !isSnapshotSelection(committedSelectionRef.current, selection);
    } catch {
      return false;
    }
  }, [draftText, flushKeyboardSelection, isUserSelection]);

  // inputText 是右鍵選單「翻譯所選文字」帶來的文字；按翻譯按鈕時不帶。
  // 兩者通常是滑鼠操作，開框後不搶鍵盤焦點；翻譯按鈕是用鍵盤（Tab 再按 Enter 或空白鍵）
  // 按下去的時候傳 focus: true，不然按鈕收起來之後焦點會掉回網頁，鍵盤使用者找不到剛開的框
  const handleOpenTranbox = useCallback(
    (inputText, { focus = false } = {}) => {
      const pending = pendingSelectionRef.current;
      if (!inputText) {
        commitSelectionSnapshot(
          pending || { text: selectedText, context: "", source: "manual" },
          { focus }
        );
        return;
      }

      // 右鍵選單的文字和這個 frame 現在（或剛才記下）的選取是同一段時，用選取的快照：
      // 上下文、位置都在，雙語對照夾進來的譯文也已經濾掉。
      // 瀏覽器給的文字空白可能不同，所以不看空白（見 sameSelectionText）
      const live = createLiveSnapshot(getActiveSelection());
      const matched = [live, pending].find(
        (item) =>
          item &&
          (sameSelectionText(item.rawText, inputText) ||
            sameSelectionText(item.text, inputText))
      );
      commitSelectionSnapshot(
        matched || {
          text: inputText,
          context: "",
          source: "manual",
          // 文字對不上時至少沿用目前選取的位置，閱讀器章節裡才知道要開在哪一頁
          range: live?.range || null,
          rect: live?.rect || null,
          pointerPosition: live?.pointerPosition || null,
        }
      );
    },
    [
      commitSelectionSnapshot,
      createLiveSnapshot,
      getActiveSelection,
      selectedText,
    ]
  );

  const processSelectionSnapshot = useCallback(
    (snapshot) => {
      if (!snapshot?.text) {
        setShowBtn(false);
        return;
      }

      pendingSelectionRef.current = snapshot;
      setSelText(snapshot.text);

      // 翻译框内交互模式：拦截面板内选区，等待用户单击/双击触发
      if (snapshot.source === "panel" && tranboxInteractMode !== "-") {
        return;
      }

      if (triggerMode === OPT_TRANBOX_TRIGGER_SELECT) {
        commitSelectionSnapshot(snapshot);
        return;
      }

      // 跟隨選取：還沒按翻譯按鈕，開著的框就先移到新選的字旁邊
      if (followSelection) placeBox(snapshot);

      if (hideTranBtn) {
        setShowBtn(false);
        return;
      }

      const buttonPosition =
        btnPositionMode === OPT_TRANBOX_BTN_POSITION_MOUSE &&
        snapshot.pointerPosition
          ? getPointerButtonPosition(
              snapshot.pointerPosition,
              btnOffsetX,
              btnOffsetY
            )
          : getSelectionButtonPosition(snapshot, btnOffsetX, btnOffsetY) ||
            getPointerButtonPosition(
              snapshot.pointerPosition,
              btnOffsetX,
              btnOffsetY
            );

      if (buttonPosition) {
        setShowBtn(true);
        setPosition(buttonPosition);
      } else {
        setShowBtn(false);
      }
    },
    [
      hideTranBtn,
      triggerMode,
      tranboxInteractMode,
      btnPositionMode,
      btnOffsetX,
      btnOffsetY,
      followSelection,
      commitSelectionSnapshot,
      placeBox,
    ]
  );

  // 🔒 使用者在網頁上（不是翻譯框裡）放開滑鼠，而且這一下改了選取：記下來，
  //    快速鍵開框時比對（見 isUserSelection）。放開的當下就記，不等下面的 200 毫秒，
  //    網頁來不及先換掉；選取跟按下去時一樣（點了按鈕、連結）不算，
  //    網頁事先用程式選好的字不會因為使用者隨手點一下就被當成使用者選的
  const recordReleasedSelection = useCallback((e) => {
    const current = window.getSelection();
    if (!isCapturedSelection(current, selectionAtPressRef.current)) {
      userSelectionRef.current = captureSelection(
        current,
        getPointerPosition(e)
      );
    }
  }, []);

  // 🔒 只認真實的放開滑鼠／觸控：網頁能先用程式選好任意文字再派送 mouseup，
  //    劃詞即翻譯模式下會直接開框翻譯（還有字典與語音預載），花掉使用者的額度
  const handleSelectionEvent = useCallback(
    async (e) => {
      if (!isTrustedEvent(e)) return;
      if (e.button === 2) return;
      if (isTranButtonEvent(e)) return;

      const isFromTranbox = isTranboxEvent(e);
      if (isFromTranbox && isPanelInteractiveEvent(e)) return;
      const target = getOriginalEventTarget(e);
      // 在譯文閱讀區塊裡選字是為了閱讀或複製，比照輸入框略過；
      // 單擊／雙擊的框內互動模式由下方 handleInteract 另外處理，不受影響
      if (isFromTranbox && isInTranboxResult(target)) return;

      // 必须在 await 释放事件循环前获取 selectionRoot，否则 e.composedPath() 会被清空
      const selectionRoot = isFromTranbox
        ? getSelectionRootFromEvent(e)
        : document;

      const pointerPosition = getPointerPosition(e);
      if (!isFromTranbox) {
        // 捕獲階段記過一次了（見下面的 effect）；網頁可能在自己的 mouseup 裡調整選取（例如補齊整個字），
        // 事件傳到這裡時以調整後的為準
        recordReleasedSelection(e);
        selectionAtPressRef.current = null;
      }
      await sleep(isFromTranbox ? 0 : 200);

      const selection = isFromTranbox
        ? selectionRoot.getSelection?.()
        : window.getSelection();
      // 從譯文裡開始拖曳、放開時已超出區塊，也一樣略過（在更新 selectionRoot 之前返回）
      if (isFromTranbox && isSelectionInTranboxResult(selection)) return;

      selectionRootRef.current = selectionRoot;

      const snapshot = createSelectionSnapshot(
        selection,
        pointerPosition,
        isFromTranbox ? "panel" : "page",
        target
      );
      // 🔒 這時讀到的選取是不是使用者自己選的、看得到（和快速鍵開框時同一套檢查）。
      //    選取之後消失了，快速鍵沿用這份記錄時要看（見 handleToggleTranbox）：
      //    網頁可以趁這 200 毫秒換掉選取，或事先選好字、等使用者隨手點一下再清掉選取。
      //    翻譯框裡選的字不算：框關掉之後就看不到了
      if (snapshot) {
        snapshot.fromUser = !isFromTranbox && isUserSelection(selection);
      }

      processSelectionSnapshot(snapshot);
    },
    [
      createSelectionSnapshot,
      isUserSelection,
      processSelectionSnapshot,
      recordReleasedSelection,
    ]
  );

  const handleToggleTranbox = useCallback(() => {
    setShowBtn(false);

    let selection = window.getSelection();
    let snapshot = createLiveSnapshot(selection);

    // 尝试读取当前激活的根节点（如 ShadowRoot）中的选区
    if (!snapshot?.text && selectionRootRef.current) {
      selection =
        selectionRootRef.current.getSelection?.() || window.getSelection();
      snapshot = createLiveSnapshot(selection);
    }
    // 🔒 選取是使用者自己選的、還看得到，才一開框就翻譯；不是的話字先填進欄位（見 openDraft）
    let fromUser = Boolean(snapshot?.text) && isUserSelection(selection);

    // 选取已经不在了：改用最後一次放開滑鼠時記下的劃詞快照。
    // 🔒 記下時是使用者自己選的、看得到（或已經送去翻譯過）才直接翻，不然一樣先填進欄位
    if (!snapshot?.text && pendingSelectionRef.current?.text) {
      snapshot = pendingSelectionRef.current;
      fromUser = snapshot.fromUser === true;
    }

    if (!snapshot?.text) {
      setBoxAutoFocus(true);
      // 空白的框沒有要避開的字：停在使用者放的位置（放得太低時往上移一點）
      const { y } = getOpeningTranBoxPosition(boxPosition, boxSize);
      setBoxPlacement(y < boxPosition.y ? { y } : null);
      setShowBox((pre) => !pre);
      return;
    }

    selectionRootRef.current = document;

    if (fromUser) {
      commitSelectionSnapshot(snapshot, { focus: true });
    } else {
      openDraft(snapshot);
    }
  }, [
    boxPosition,
    boxSize,
    setBoxPlacement,
    createLiveSnapshot,
    commitSelectionSnapshot,
    isUserSelection,
    openDraft,
  ]);

  const btnEvent = useMemo(() => {
    if (isMobile) {
      return "onTouchEnd";
    } else if (triggerMode === OPT_TRANBOX_TRIGGER_HOVER) {
      return "onMouseOver";
    }
    return "onMouseUp";
  }, [triggerMode]);

  useEffect(() => {
    const eventName = isMobile ? "touchend" : "mouseup";

    window.addEventListener(eventName, handleSelectionEvent);
    return () => {
      window.removeEventListener(eventName, handleSelectionEvent);
    };
  }, [handleSelectionEvent]);

  // 有些網頁的對話框、編輯器會攔下 mouseup（停止冒泡），上面的處理收不到：在捕獲階段先記一次，
  // 使用者在那裡選的字，按快速鍵才不會被當成網頁選的
  useEffect(() => {
    const eventName = isMobile ? "touchend" : "mouseup";
    const handleRelease = (e) => {
      if (!isTrustedEvent(e) || e.button === 2) return;
      if (isTranButtonEvent(e) || isTranboxEvent(e)) return;
      recordReleasedSelection(e);
    };

    window.addEventListener(eventName, handleRelease, true);
    return () => {
      window.removeEventListener(eventName, handleRelease, true);
    };
  }, [recordReleasedSelection]);

  // 按下滑鼠（觸控）那一刻的選取，放開時比對（見 handleSelectionEvent）
  useEffect(() => {
    const eventName = isMobile ? "touchstart" : "mousedown";
    const handlePress = (e) => {
      if (!isTrustedEvent(e)) return;
      selectionAtPressRef.current = captureSelection(window.getSelection());
    };

    window.addEventListener(eventName, handlePress, true);
    return () => {
      window.removeEventListener(eventName, handlePress, true);
    };
  }, []);

  // 🔒 用鍵盤選字（按住 Shift 移動游標、⌘/Ctrl + A）也算使用者自己選的（見 flushKeyboardSelection）。
  //    翻譯框裡的按鍵（原文欄位裡選字）不算，那不是網頁上的選取
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (!isTrustedEvent(e) || !isSelectionKey(e) || isTranboxEvent(e)) {
        return;
      }
      clearTimeout(keyboardCaptureTimerRef.current);
      keyboardCaptureTimerRef.current = setTimeout(flushKeyboardSelection, 0);
    };

    window.addEventListener("keydown", handleKeyDown, true);
    return () => {
      clearTimeout(keyboardCaptureTimerRef.current);
      keyboardCaptureTimerRef.current = null;
      window.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [flushKeyboardSelection]);

  useEffect(() => {
    if (!hideClickAway) return;

    const handleHideBox = () => {
      const selection = window.getSelection();
      if (selection && selection.toString().trim() !== "") {
        return; // Ignore click away if user is selecting text on the page
      }
      setShowBox(false);
    };
    window.addEventListener("click", handleHideBox);
    return () => {
      window.removeEventListener("click", handleHideBox);
    };
  }, [hideClickAway]);

  // 监听翻译框内交互事件（单击/双击选中文本触发新翻译）
  useEffect(() => {
    if (
      tranboxInteractMode !== OPT_TRANBOX_INTERACT_CLICK &&
      tranboxInteractMode !== OPT_TRANBOX_INTERACT_DBLCLICK
    ) {
      return;
    }

    const eventName =
      tranboxInteractMode === OPT_TRANBOX_INTERACT_DBLCLICK
        ? "dblclick"
        : "mouseup";

    // 🔒 同上：網頁拿得到翻譯框的 open shadow root，能在框裡選字後派送偽造事件
    function handleInteract(e) {
      if (!isTrustedEvent(e) || !isTranboxEvent(e)) return;
      const target = getOriginalEventTarget(e);
      const selectionRoot = getSelectionRootFromEvent(e);
      const selection = selectionRoot.getSelection?.() || window.getSelection();
      const snapshot = createSelectionSnapshot(
        selection,
        getPointerPosition(e),
        "panel",
        target
      );
      commitSelectionSnapshot(snapshot);
    }

    document.addEventListener(eventName, handleInteract, true);
    return () => {
      document.removeEventListener(eventName, handleInteract, true);
    };
  }, [tranboxInteractMode, createSelectionSnapshot, commitSelectionSnapshot]);

  return {
    showBox,
    setShowBox,
    openedAt,
    boxAutoFocus,
    showBtn,
    setShowBtn,
    selectedText,
    setSelText,
    text,
    // 給翻譯框用的 setText：送出時一併清掉草稿
    setText: submitText,
    draftText,
    textContext,
    position,
    setPosition,
    handleOpenTranbox,
    handleToggleTranbox,
    hasNewSelection,
    btnEvent,
  };
}
