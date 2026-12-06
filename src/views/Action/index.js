import ThemeProvider from "../../hooks/Theme";
import Draggable from "./Draggable";
import { useEffect, useMemo, useCallback, useState } from "react";
import { SettingProvider } from "../../hooks/Setting";
import Header from "../Popup/Header";
import Box from "@mui/material/Box";
import Divider from "@mui/material/Divider";
import useWindowSize from "../../hooks/WindowSize";
import { MSG_OPEN_OPTIONS, MSG_POPUP_TOGGLE, newI18n } from "../../config";
import PopupCont from "../Popup/PopupCont";
import { isExt } from "../../libs/client";
import { sendBgMsg } from "../../libs/msg";
import { runDetached } from "../../libs/extContext";
import {
  OPTIONS_API_PATH,
  buildApiSettingPath,
  isLinkableApiSlug,
} from "../../libs/optionsLink";
import { subscribeInnerAction } from "../../libs/innerChannel";
import { useEscapeToClose } from "../../hooks/useTranboxShortcuts";

/**
 * 内容页悬浮控制面板的主入口视图组件
 * 负责当用户点击翻译悬浮球时，在页面中央弹出一个浮动的选项设置及网页翻译状态控制面板 (PopupCont)
 */
export default function Action({ translator, processActions }) {
  const [showPopup, setShowPopup] = useState(true); // 是否显示弹窗面板
  const [rule, setRule] = useState(translator.rule); // 当前网页翻译规则状态缓存
  const [setting, setSetting] = useState(translator.setting); // 全局配置状态缓存
  const windowSize = useWindowSize();

  // 点击“设置”图标，在浏览器新标签页中打开扩展 Options 设置页
  // 擴充功能更新後舊分頁送不出去：不丟錯，改由頁面上方提示重新整理（見 libs/extContext.js 的 runDetached）
  const handleOpenSetting = useCallback(() => {
    if (isExt) {
      runDetached(() => sendBgMsg(MSG_OPEN_OPTIONS), { inUse: true });
    } else {
      window.open(process.env.REACT_APP_OPTIONSPAGE, "_blank");
    }
  }, []);

  // 沒有金鑰的提示旁「填入金鑰」：直接打開設定頁的 API 設定並先選好缺金鑰的服務
  // （背景頁只接受固定的幾個分頁，服務代號格式不合就忽略）
  const handleOpenApiSetting = useCallback((apiSlug) => {
    const linkable = isLinkableApiSlug(apiSlug) ? apiSlug : undefined;
    if (isExt) {
      runDetached(
        () =>
          sendBgMsg(MSG_OPEN_OPTIONS, {
            path: OPTIONS_API_PATH,
            apiSlug: linkable,
          }),
        { inUse: true }
      );
    } else {
      window.open(
        `${process.env.REACT_APP_OPTIONSPAGE}#${buildApiSettingPath(linkable)}`,
        "_blank"
      );
    }
  }, []);

  // 绑定挂载副作用：点击页面空白区域（window 外部）时自动收起面板
  useEffect(() => {
    const handleWindowClick = () => {
      setShowPopup(false);
    };
    window.addEventListener("click", handleWindowClick);
    return () => {
      window.removeEventListener("click", handleWindowClick);
    };
  }, []);

  // 面板開著時按 Esc 關閉（規則見 hooks/useTranboxShortcuts.js 的 useEscapeToClose）
  const handleClosePopup = useCallback(() => setShowPopup(false), []);
  useEscapeToClose(showPopup, handleClosePopup);

  // 订阅扩展的内部指令，用以接收点击悬浮球等动作触发的展开/收起面板信号。
  // 🔒 走模組內的通道而不是 document 事件，網頁無法偽造（見 libs/innerChannel.js）
  useEffect(
    () =>
      subscribeInnerAction((message) => {
        if (message?.action === MSG_POPUP_TOGGLE) {
          setShowPopup((pre) => !pre);
        }
      }),
    []
  );

  // 当面板被打开时，拉取并同步 Translator 最新生效的规则与设置状态数据
  useEffect(() => {
    if (showPopup) {
      setRule(translator.rule);
      setSetting(translator.setting);
    }
  }, [showPopup, translator]);

  // 根据当前视口尺寸计算弹出面板的理想定位与尺寸，保证其限制在屏幕视口内并居中显示
  const popProps = useMemo(() => {
    const width = Math.min(windowSize.w, 360);
    const height = Math.min(windowSize.h, 442);
    const left = (windowSize.w - width) / 2;
    const top = (windowSize.h - height) / 2;
    return {
      windowSize,
      width,
      height,
      left,
      top,
    };
  }, [windowSize]);

  // 面板的可讀名稱。這裡還在 SettingProvider 外面，不能用 useI18n，
  // 直接依目前設定的介面語言讀字典（缺字時由 newI18n 退回繁中、英文）
  const panelLabel = newI18n(setting?.uiLang)("content_panel_label");

  return (
    <SettingProvider context="contentPopup">
      <ThemeProvider>
        {showPopup && (
          <Draggable
            key="pop"
            {...popProps}
            usePaper // 启用阴影卡片卡纸背景
            dialogLabel={panelLabel} // 以具名對話框呈現給螢幕閱讀器（不是強制回應）
            handler={
              // 指针按下此 Header 区域可以整体拖动面板
              <Box style={{ cursor: "move" }}>
                <Header
                  onClose={() => {
                    setShowPopup(false);
                  }}
                />
                <Divider />
              </Box>
            }
          >
            <Box width={360}>
              <PopupCont
                rule={rule}
                setting={setting}
                setRule={setRule}
                setSetting={setSetting}
                handleOpenSetting={handleOpenSetting}
                handleOpenApiSetting={handleOpenApiSetting}
                processActions={processActions}
                isContent={true} // 标明是直接嵌入在网页内容上的浮层面板，而不是浏览器扩展栏顶部的 popup 面板
              />
            </Box>
          </Draggable>
        )}
      </ThemeProvider>
    </SettingProvider>
  );
}
