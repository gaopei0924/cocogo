import ThemeProvider from "../../hooks/Theme";
import Draggable from "./Draggable";
import { useEffect, useCallback, useState } from "react";
import { SettingProvider } from "../../hooks/Setting";
import Header from "../Popup/Header";
import Box from "@mui/material/Box";
import Divider from "@mui/material/Divider";
import {
  APP_CONSTS,
  MSG_POPUP_TOGGLE,
  MSG_TRANS_STATE_CHANGED,
  newI18n,
} from "../../config";
import PopupCont from "../Popup/PopupCont";
import { loadMoreOptions } from "../Popup/useMoreOptions";
import { openOptions } from "../../libs/openOptions";
import { isTrustedEvent } from "../../libs/trustedEvent";
import { subscribeInnerAction } from "../../libs/innerChannel";
import { READER_PAGE_PRESS_EVENT } from "../../libs/readerPagePress";
import { useEscapeToClose } from "../../hooks/useTranboxShortcuts";
import { placePanel, rememberPanelPosition } from "./panelPosition";

// 面板的寬度（px）。高度看內容，由 Draggable 實際量
const PANEL_WIDTH = 360;

// 面板開著時，快速鍵、手勢也改得到的欄位：跟著翻譯器更新。其他欄位只有面板改得到，
// 不整份換掉：「純文字檔模式」不在翻譯器的規則裡，換掉的話開關會自己跳回去
const LIVE_RULE_KEYS = ["transOpen", "transOnly", "textStyle"];

/**
 * 内容页悬浮控制面板的主入口视图组件
 * 负责当用户点击翻译悬浮球时，在懸浮球旁邊弹出一个浮动的选项设置及网页翻译状态控制面板 (PopupCont)
 */
export default function Action({ translator, processActions }) {
  const [showPopup, setShowPopup] = useState(true); // 是否显示弹窗面板
  const [rule, setRule] = useState(translator.rule); // 当前网页翻译规则状态缓存
  const [setting, setSetting] = useState(translator.setting); // 全局配置状态缓存

  // 打開設定頁：「設定」、頁尾的直達連結、沒有金鑰時的「填入金鑰」都走這裡，target 是要直接打開的那一頁。
  // 🔒 面板畫在網頁裡：只認使用者真的按下去的，網頁不能叫 Cocogo 一直開分頁
  const handleOpenSetting = useCallback((event, target) => {
    if (isTrustedEvent(event)) {
      openOptions(target);
    }
  }, []);

  // 先問好「更多選項」上次是不是展開的，第一個畫面就是對的高度，不會先矮再長高。
  // 要比設定先問：設定一到就會畫內容。SettingProvider 在 effect 裡讀設定，這裡也放 effect 的話會排在它後面，
  // 電腦忙的時候就來不及
  useState(() => {
    loadMoreOptions();
  });

  // 绑定挂载副作用：点击页面空白区域（window 外部）时自动收起面板。
  // 在面板裡按住、拖到外面才放開（按下開關又不想按了），瀏覽器說這是點在網頁上：看是在哪裡按下的
  useEffect(() => {
    let pressedInPanel = false;
    const handlePress = ({ target }) => {
      pressedInPanel = target?.id === APP_CONSTS.popupID;
    };
    const handleWindowClick = ({ detail }) => {
      // detail 是 0：用鍵盤按網頁上的連結，和上一次在哪裡按下滑鼠無關
      if (!pressedInPanel || detail === 0) setShowPopup(false);
      pressedInPanel = false;
    };
    window.addEventListener("pointerdown", handlePress, true);
    window.addEventListener("click", handleWindowClick);
    return () => {
      window.removeEventListener("pointerdown", handlePress, true);
      window.removeEventListener("click", handleWindowClick);
    };
  }, []);

  // 面板開著時按 Esc 關閉（規則見 hooks/useTranboxShortcuts.js 的 useEscapeToClose）
  const handleClosePopup = useCallback(() => setShowPopup(false), []);
  useEscapeToClose(showPopup, handleClosePopup, APP_CONSTS.popupID);

  // 在 Kobo 點書頁、或在書頁上按 Esc：那些事件在章節 iframe 裡，上面兩個都收不到，由章節通知
  // （見 libs/readerPagePress.js；網頁也能派送這個事件，頂多是把面板關掉）
  useEffect(() => {
    if (!showPopup) return undefined;
    window.addEventListener(READER_PAGE_PRESS_EVENT, handleClosePopup);
    return () =>
      window.removeEventListener(READER_PAGE_PRESS_EVENT, handleClosePopup);
  }, [showPopup, handleClosePopup]);

  // 订阅扩展的内部指令，用以接收点击悬浮球等动作触发的展开/收起面板信号，以及翻譯開關剛改過的通知。
  // 🔒 走模組內的通道而不是 document 事件，網頁無法偽造（見 libs/innerChannel.js）
  useEffect(
    () =>
      subscribeInnerAction((message) => {
        if (message?.action === MSG_POPUP_TOGGLE) {
          setShowPopup((pre) => !pre);
        } else if (message?.action === MSG_TRANS_STATE_CHANGED) {
          const live = translator.rule;
          setRule((pre) => ({
            ...pre,
            ...Object.fromEntries(
              LIVE_RULE_KEYS.map((key) => [key, live[key]])
            ),
          }));
        }
      }),
    [translator]
  );

  // 要不要送「切換翻譯」，看翻譯器現在的狀態，不看面板畫面上的（見 PopupCont.js 的 setTranslating）
  const getTransOpen = useCallback(
    () => translator.rule.transOpen,
    [translator]
  );

  // 当面板被打开时，拉取并同步 Translator 最新生效的规则与设置状态数据
  useEffect(() => {
    if (showPopup) {
      setRule(translator.rule);
      setSetting(translator.setting);
    }
  }, [showPopup, translator]);

  // 面板的可讀名稱。這裡還在 SettingProvider 外面，不能用 useI18n，
  // 直接依目前設定的介面語言讀字典（缺字時由 newI18n 退回繁中、英文）
  const panelLabel = newI18n(setting?.uiLang)("content_panel_label");

  return (
    <SettingProvider context="contentPopup">
      <ThemeProvider>
        {showPopup && (
          <Draggable
            key="pop"
            getPosition={placePanel} // 開在懸浮球旁邊，拖過就開在拖到的地方
            onDragEnd={rememberPanelPosition}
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
            {/* 直向的 flex、可以比內容矮：視窗不夠高時由 PopupPane 捲動中間的內容 */}
            <Box
              width={PANEL_WIDTH}
              maxWidth="100%"
              display="flex"
              flexDirection="column"
              minHeight={0}
            >
              <PopupCont
                rule={rule}
                setting={setting}
                setRule={setRule}
                setSetting={setSetting}
                handleOpenSetting={handleOpenSetting}
                processActions={processActions}
                getTransOpen={getTransOpen}
                isContent={true} // 标明是直接嵌入在网页内容上的浮层面板，而不是浏览器扩展栏顶部的 popup 面板
              />
            </Box>
          </Draggable>
        )}
      </ThemeProvider>
    </SettingProvider>
  );
}
