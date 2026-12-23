import { useEffect, useCallback, useRef } from "react";
import { isGm } from "../libs/client";
import { kissLog } from "../libs/log";
import { subscribeInnerAction } from "../libs/innerChannel";
import { isTrustedEvent } from "../libs/trustedEvent";
import { isIframe } from "../libs/iframe";
import { isReaderSite } from "../libs/readerPage";
import {
  focusedSelectionElsewhere,
  hasLiveSelection,
  inspectChildFrames,
  shouldHandleOpenTranbox,
} from "../libs/tranboxRouting";
import { useLangMap } from "./I18n";
import { MSG_OPEN_TRANBOX } from "../config";
// 只要元素 ID：從 app.js 拿，不經過 config 的總入口
import { APP_CONSTS } from "../config/app";

// Cocogo 放在網頁上的介面（懸浮球、翻譯框、面板），各是 body 底下的一個 shadow host
const OWN_HOST_IDS = Object.values(APP_CONSTS);

/**
 * 這個 Esc 是不是沒有按給網頁的任何東西：
 * - 網頁上沒有元素有焦點，按鍵的目標就是 body；
 * - 在閱讀器自己的網站上（外殼與章節 iframe 都算），焦點不在輸入欄位：外殼把每一次 Esc 都攔下來，
 *   從結果看不出它有沒有用到；章節裡有沒有同樣攔沒有查到，照同一個方式處理。
 *
 * @param {EventTarget} target 按鍵的目標
 * @returns {boolean}
 */
const isUnclaimedEscape = (target) =>
  target === document.body ||
  target === document.documentElement ||
  (isReaderSite() && !/^(input|textarea)$/i.test(target?.nodeName));

// 這個 frame 裡開著的面板與翻譯框，後打開的排後面
let openLayers = [];
// 已經用來關過東西的按鍵：同一個 Esc 會經過好幾個監聽的地方、每一層又各有一組監聽，只關一次
const handledEvents = new WeakSet();

// 這個 Esc 該關哪一個：在誰裡面按的就關誰；在別的地方按的，關最後打開的那一個
const layerForEvent = ({ target }) =>
  openLayers.find(({ hostId }) => hostId === target?.id) ??
  openLayers[openLayers.length - 1];

/**
 * 浮在網頁上的面板開著時，按 Esc 關閉。劃詞翻譯框與頁面內的 Cocogo 面板共用；
 * 兩個都開著時一次只關一個（見 layerForEvent），才不會為了收面板，連剛查的字也不見了。
 *
 * 有的網頁在最外層接走 Esc，document 收不到：Kobo 閱讀器（v1.17.1）在 <html> 的冒泡階段對每一次
 * Esc 都呼叫 stopPropagation 與 preventDefault，不管有沒有東西要關。所以看按鍵是在哪裡按的：
 * - 在 Cocogo 自己的介面裡（點懸浮球打開面板，焦點就在球上）：按鍵從介面冒泡出來時就決定。
 *   框裡的 MUI 下拉選單收到 Esc 會自己關閉並停止冒泡，這時只關選單、不連面板一起關。
 * - 沒有按給網頁的任何東西（isUnclaimedEscape）：面板在最上層，按鍵往下傳到 <html> 時就決定。
 * - 在網頁的元素上：等按鍵冒泡到 document。網頁自己用掉的（停止冒泡、defaultPrevented）不算。
 *
 * 網頁的對話框常在 window／document 的捕獲階段攔 Esc，三種都輪不到這裡，只關網頁的對話框。
 *
 * 另外：
 * - 不呼叫 preventDefault：網頁照樣收得到這個 Esc。
 * - 輸入法選字中按的 Esc（isComposing）不算。
 *   Safari 會先送 compositionend 再送 keydown，用來取消注音選字的 Esc 這時 isComposing
 *   已是 false、只剩 keyCode 229 看得出來，所以 229 也跳過（MUI Modal 也這樣判斷）。
 * - 只認使用者真的按下的鍵，網頁偽造的 keydown 關不掉面板。
 *
 * @param {boolean} open 面板是否開著；關著時不監聽
 * @param {() => void} onClose 關閉面板
 * @param {string} hostId 面板的 shadow host 的 ID（APP_CONSTS）
 */
export function useEscapeToClose(open, onClose, hostId) {
  // 登記自己開著。和下面的監聽分開：onClose 換了新的函式時，不能把順序排到最後
  const layerRef = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const layer = { hostId };
    layerRef.current = layer;
    openLayers = [...openLayers, layer];
    return () => {
      openLayers = openLayers.filter((item) => item !== layer);
    };
  }, [open, hostId]);

  useEffect(() => {
    if (!open) return undefined;

    const closeOnEscape = (e) => {
      if (
        handledEvents.has(e) ||
        layerForEvent(e) !== layerRef.current ||
        e.key !== "Escape" ||
        e.isComposing ||
        e.keyCode === 229 ||
        e.defaultPrevented
      ) {
        return;
      }
      if (!isTrustedEvent(e)) return;
      handledEvents.add(e);
      onClose();
    };

    // 監聽掛在 host 上，不是掛在 shadow root 裡：框裡的元件都處理完、按鍵要離開 Cocogo 時才輪到它。
    // 懸浮球和面板是不同的 host，而且可能在面板打開之後才出現，所以按下 Esc 時才掛
    const watchedHosts = new Set();
    const handleCapture = (e) => {
      if (e.key !== "Escape") return;
      const { target } = e;
      if (OWN_HOST_IDS.includes(target?.id)) {
        watchedHosts.add(target);
        target.addEventListener("keydown", closeOnEscape);
      } else if (isUnclaimedEscape(target)) {
        closeOnEscape(e);
      }
    };

    const root = document.documentElement;
    root.addEventListener("keydown", handleCapture, true);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      root.removeEventListener("keydown", handleCapture, true);
      document.removeEventListener("keydown", closeOnEscape);
      watchedHosts.forEach((host) =>
        host.removeEventListener("keydown", closeOnEscape)
      );
    };
  }, [open, onClose]);
}

export default function useTranboxShortcuts({
  showBox,
  setShowBox,
  handleToggleTranbox,
  handleOpenTranbox,
  hasNewSelection,
  contextMenuType,
  uiLang,
}) {
  const langMap = useLangMap(uiLang);

  // 快捷展开/隐藏翻译面板的切换函数
  // 框開著、但網頁上選了另一段文字時不關框，改翻新選的字（見 useSelectionController 的 hasNewSelection）
  const handleToggle = useCallback(() => {
    if (showBox && !hasNewSelection?.()) {
      setShowBox(false);
    } else {
      handleToggleTranbox();
    }
  }, [showBox, handleToggleTranbox, hasNewSelection, setShowBox]);

  // 翻譯框開著時按 Esc 關閉
  const handleClose = useCallback(() => setShowBox(false), [setShowBox]);
  useEscapeToClose(showBox, handleClose, APP_CONSTS.boxID);

  // 副作用：订阅打开翻译面板的内部指令（浏览器扩展快捷键触发时由 translatorManager 发出）。
  // 🔒 走模組內的通道而不是 document 事件，網頁無法偽造（見 libs/innerChannel.js）
  // 回傳這個 frame 有沒有接手：分頁裡每個 frame 都收得到指令，但只該有一個 frame 開框
  // （判斷寫在 libs/tranboxRouting.js），背景頁靠回報決定要不要再請頂層開空白框
  useEffect(() => {
    const handleInnerAction = (message) => {
      if (message?.action !== MSG_OPEN_TRANBOX) return false;
      // 右鍵選單找不到頂層 frame 時的廣播（見 background.js 的 openTranboxFromMenu）：
      // 只給頂層，內嵌框架不開框、也不拿選取的文字去翻
      if (message.args?.topOnly === true && isIframe) return false;
      const text = message.args?.text;
      if (typeof text === "string" && text.trim()) {
        handleOpenTranbox?.(text.trim());
        return true;
      }

      // 沒帶文字（快速鍵）。選取文字要讀現在的，不能用先前記下的那一份
      const hasSelection = hasLiveSelection();
      const force = message.args?.force === true;
      const needsChildCheck = !isIframe && !force && !showBox && !hasSelection;
      // 自己有選取文字、框沒開：焦點在另一個也有選取文字的 frame 上時讓給它。
      // force 是背景頁確認沒有人接手之後才送的，這時頂層不再讓
      const selectionElsewhere =
        hasSelection && !showBox && !force && focusedSelectionElsewhere();
      const handles = shouldHandleOpenTranbox({
        isIframe,
        force,
        hasSelection,
        boxOpen: showBox,
        selectionElsewhere,
        ...(needsChildCheck ? inspectChildFrames() : {}),
      });
      if (!handles) return false;

      handleToggle();
      return true;
    };

    return subscribeInnerAction(handleInnerAction);
  }, [handleToggle, handleOpenTranbox, showBox]);

  // 副作用：注册油猴脚本专用的右键菜单/脚本管理器菜单，供用户点击菜单拉起划词翻译框
  // REVIEW: GM.registerMenuCommand 在不同的油猴运行器（如 Tampermonkey 或是 VM/Violentmonkey）中，
  // 有些版本是同步返回菜单项 ID，有些新版本或是特定环境下则是异步返回 Promise。
  // 此处直接执行 menuCommandIds.push(GM.registerMenuCommand(...))，
  // 在异步环境下会存入 Promise 实例，导致 unregisterMenuCommand 接收到 Promise 对象而清理失败或抛出异常。
  useEffect(() => {
    // 仅在油猴脚本运行环境下执行菜单绑定
    if (!isGm) {
      return;
    }

    try {
      const menuCommandIds = [];
      // 当 contextMenuType 不为 0 时（表明启用菜单项），注册“翻译选中文字”菜单项
      contextMenuType !== 0 &&
        menuCommandIds.push(
          GM.registerMenuCommand?.(
            langMap("translate_selected_text"),
            (event) => {
              handleToggleTranbox();
            },
            "S"
          )
        );

      // 组件卸载时销毁注册的菜单项，释放资源
      return () => {
        menuCommandIds.forEach((id) => {
          GM.unregisterMenuCommand?.(id);
        });
      };
    } catch (err) {
      kissLog("registerMenuCommand", err);
    }
  }, [handleToggleTranbox, contextMenuType, langMap]);
}
