import { useEffect, useCallback } from "react";
import { isGm } from "../libs/client";
import { kissLog } from "../libs/log";
import { subscribeInnerAction } from "../libs/innerChannel";
import { isTrustedEvent } from "../libs/trustedEvent";
import { isIframe } from "../libs/iframe";
import {
  focusedSelectionElsewhere,
  hasLiveSelection,
  inspectChildFrames,
  shouldHandleOpenTranbox,
} from "../libs/tranboxRouting";
import { useLangMap } from "./I18n";
import { MSG_OPEN_TRANBOX } from "../config";

/**
 * 浮在網頁上的面板開著時，按 Esc 關閉。劃詞翻譯框與頁面內的 Cocogo 面板共用。
 *
 * - 掛在 document 的冒泡階段：框裡的 MUI 下拉選單收到 Esc 會自己關閉並停止冒泡，
 *   這時只關選單、不連面板一起關。
 * - 不呼叫 preventDefault：網頁（例如 Kobo 閱讀器）照樣收得到這個 Esc。
 * - 網頁已經處理掉的 Esc（defaultPrevented）、輸入法選字中按的 Esc（isComposing）不算。
 *   Safari 會先送 compositionend 再送 keydown，用來取消注音選字的 Esc 這時 isComposing
 *   已是 false、只剩 keyCode 229 看得出來，所以 229 也跳過（MUI Modal 也這樣判斷）。
 * - 只認使用者真的按下的鍵，網頁偽造的 keydown 關不掉面板。
 *
 * @param {boolean} open 面板是否開著；關著時不監聽
 * @param {() => void} onClose 關閉面板
 */
export function useEscapeToClose(open, onClose) {
  useEffect(() => {
    if (!open) return undefined;

    const handleKeyDown = (e) => {
      if (
        e.key !== "Escape" ||
        e.isComposing ||
        e.keyCode === 229 ||
        e.defaultPrevented
      ) {
        return;
      }
      if (!isTrustedEvent(e)) return;
      onClose();
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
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
  useEscapeToClose(showBox, handleClose);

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
