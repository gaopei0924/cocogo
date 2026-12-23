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
  getMaxTranBoxY,
  getTranBoxOuterHeight,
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
import { getReaderPageBounds } from "../libs/readerPage";
import {
  captureSelection,
  isCapturedSelection,
  isSelectionKey,
  isSelectionOnScreen,
} from "../libs/userSelection";

const TRANBTN_SIZE = isMobile ? 32 : 20;
const TRANBTN_MOUSE_GAP = isMobile ? 16 : 12;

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
  const viewportLeft = window.scrollX;
  const viewportTop = window.scrollY;
  const viewportRight = viewportLeft + window.innerWidth;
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

function getSelectionRects(selection) {
  try {
    if (!selection || selection.rangeCount === 0) return null;
    const range = selection.getRangeAt(0);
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

function getSelectionPositionFromRect(rect) {
  if (!rect) return null;
  return {
    x: rect.right + window.scrollX,
    y: rect.bottom + window.scrollY,
  };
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
 * 閱讀器章節（多欄分頁，見 libs/readerPage.js）裡選取文字所在的那一頁；
 * 不是閱讀器章節、選取在翻譯框裡、或沒有位置可用時回傳 null（照一般網頁處理）。
 */
function getSnapshotPageBounds(snapshot) {
  const rect = snapshot?.rect;
  if (!rect || snapshot.source === "panel") return null;
  // 往右移一點再判斷：文字貼著頁面左緣時，小數誤差不會把它算到前一頁
  return getReaderPageBounds(rect.left + Math.min(1, (rect.width || 0) / 2));
}

/**
 * 计算翻译框跟随选区时的最佳显示位置。
 * 默认显示在选区下方，若下方空间不足则智能翻转到上方。若选区过大导致上下均无空间，则停靠在视口顶部。
 * 給了 bounds（閱讀器章節裡選取文字所在的那一頁）時，左右只在那一頁裡。
 */
function getFollowBoxPosition(rect, boxOffsetX, boxOffsetY, boxSize, bounds) {
  const x = (rect.left + rect.right) / 2 + boxOffsetX;
  const bottomY = rect.bottom + boxOffsetY;
  const maxY = getMaxTranBoxY(boxSize.h);
  const y =
    bottomY + getTranBoxOuterHeight(boxSize.h) > window.innerHeight
      ? rect.top - getTranBoxOuterHeight(boxSize.h) - boxOffsetY
      : bottomY;

  return {
    x: limitNumber(
      x,
      getMinTranBoxX(bounds),
      getMaxTranBoxX(boxSize.w, bounds)
    ),
    y: limitNumber(y, 0, maxY),
  };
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
  setBoxPosition,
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
  // 這個 frame 在閱讀器章節裡開過框了沒有（見 placeBoxOnReaderPage）
  const sizedOnReaderPageRef = useRef(false);

  const getActiveSelection = useCallback(
    () => selectionRootRef.current?.getSelection?.() || window.getSelection(),
    []
  );

  useAutoHideTranBtn(showBtn, setShowBtn, getActiveSelection);

  // 閱讀器章節（Kobo 這類多欄分頁的章節 iframe）：不管有沒有釘住，翻譯框一律放在選取文字旁邊，
  // 寬度與左右位置都收在選取文字所在的那一頁。章節裡的固定座標是整章的座標，
  // 照一般網頁放在上次的位置或視窗正中間，第二頁以後多半落在看不到的地方。
  // 要在開框的當下算：章節 iframe 是先建好空的、閱讀器之後才定寬度，掛載時量到的尺寸不能用。
  // 框的大小也一樣：掛載時照當時的視窗算的預設大小可能小到不能用，這個 frame 第一次開框時
  // 照現在這一頁重新算一次；之後沿用目前的大小（使用者可能自己拉過）
  const placeBoxOnReaderPage = useCallback(
    (snapshot) => {
      const bounds = getSnapshotPageBounds(snapshot);
      if (!bounds) return;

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
      setBoxPosition(
        getFollowBoxPosition(
          snapshot.rect,
          boxOffsetX,
          boxOffsetY,
          size,
          bounds
        )
      );
    },
    [
      boxSize,
      setBoxSize,
      getPreferredBoxSize,
      setBoxPosition,
      boxOffsetX,
      boxOffsetY,
    ]
  );

  // focus：開框後要不要把焦點移進原文欄位。要和 setShowBox 在同一批更新裡設定，
  // 原文欄位只在掛載（框打開）的那一刻讀一次
  const commitSelectionSnapshot = useCallback(
    (snapshot, { focus = false } = {}) => {
      if (!snapshot?.text) return;

      // 已經送去翻譯過的字，之後快速鍵在選取消失後沿用它（見 handleToggleTranbox）也直接翻：
      // 送的還是同一段字，不會多送出網頁想要的東西
      pendingSelectionRef.current = { ...snapshot, fromUser: true };
      committedSelectionRef.current = snapshot;
      placeBoxOnReaderPage(snapshot);
      setSelText(snapshot.text);
      setTextContext(snapshot.context);
      setShowBtn(false);
      setDraftText("");
      setText(snapshot.text);
      setBoxAutoFocus(focus);
      setShowBox(true);
    },
    [placeBoxOnReaderPage]
  );

  // 🔒 快速鍵開框、但選取不是使用者自己選的或看不到（見 isUserSelection）：框照樣打開、
  //    字填進原文欄位，不翻譯、也不帶上下文（上下文不在欄位裡，使用者看不到送出了什麼）。
  //    使用者看過再按 ⌘/Ctrl + Enter 或 ✓ 才翻（見 Selection/TranForm.js 的 draft）
  const openDraft = useCallback(
    (snapshot) => {
      // 框裡已經是這份選取了：再按一次快速鍵是關框（見 hasNewSelection）
      committedSelectionRef.current = snapshot;
      placeBoxOnReaderPage(snapshot);
      setShowBtn(false);
      setTextContext("");
      setText("");
      setDraftText(snapshot.text);
      setBoxAutoFocus(true);
      setShowBox(true);
    },
    [placeBoxOnReaderPage]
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
          rect: live?.rect || null,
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

      if (snapshot.rect && followSelection) {
        setBoxPosition(
          getFollowBoxPosition(
            snapshot.rect,
            boxOffsetX,
            boxOffsetY,
            boxSize,
            getSnapshotPageBounds(snapshot)
          )
        );
      }

      if (triggerMode === OPT_TRANBOX_TRIGGER_SELECT) {
        commitSelectionSnapshot(snapshot);
        return;
      }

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
          : getSelectionPositionFromRect(snapshot.lastRect) ||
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
      boxOffsetX,
      boxOffsetY,
      commitSelectionSnapshot,
      boxSize,
      setBoxPosition,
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
      setShowBox((pre) => !pre);
      return;
    }

    selectionRootRef.current = document;

    if (snapshot.rect && followSelection) {
      setBoxPosition(
        getFollowBoxPosition(
          snapshot.rect,
          boxOffsetX,
          boxOffsetY,
          boxSize,
          getSnapshotPageBounds(snapshot)
        )
      );
    }

    if (fromUser) {
      commitSelectionSnapshot(snapshot, { focus: true });
    } else {
      openDraft(snapshot);
    }
  }, [
    followSelection,
    boxOffsetX,
    boxOffsetY,
    setBoxPosition,
    boxSize,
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
