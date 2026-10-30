import { useState, useEffect, useCallback, useMemo } from "react";
import Box from "@mui/material/Box";
import Divider from "@mui/material/Divider";
import { sendBgMsg, sendTabMsg, getCurTab } from "../../libs/msg";
import { browser } from "../../libs/browser";
import { useDocumentLang } from "../../hooks/I18n";
import Header from "./Header";
import {
  MSG_OPEN_SEPARATE_WINDOW,
  MSG_TRANS_GETRULE,
  resolveApiPromptList,
} from "../../config";
import { kissLog } from "../../libs/log";
import PopupCont from "./PopupCont";
import PopupFooter from "./PopupFooter";
import { PopupLoading, PopupUnavailable } from "./PopupStates";
import {
  POPUP_STATUS,
  getUnavailableReason,
  isRuleResponse,
  removeMatchingBlacklistEntries,
} from "./popupStatus";
import TranForm from "../Selection/TranForm";
import { useSetting } from "../../hooks/Setting";

// 本頁設定維持原寬度；文字翻譯分頁一列有三個下拉選單，放寬一點才看得清楚選了什麼
const POPUP_WIDTH = 360;
const TRANTAB_WIDTH = 480;

/**
 * 向目前分頁的內容腳本查詢規則；失敗時記錄並回傳 undefined。
 */
async function queryTabRule() {
  try {
    return await sendTabMsg(MSG_TRANS_GETRULE);
  } catch (err) {
    kissLog("query rule", err);
    return undefined;
  }
}

/**
 * 取得目前分頁（網址與 id）；失敗時回傳 null。
 */
async function queryCurrentTab() {
  try {
    return (await getCurTab()) || null;
  } catch (err) {
    kissLog("query current tab", err);
    return null;
  }
}

/**
 * 文本翻译面板组件 (用于直接在 Popup 中输入文本进行翻译)
 */
function Trantab() {
  const [text, setText] = useState("");
  // 获取全局设置
  const { setting } = useSetting();

  const {
    tranboxSetting: {
      enDict,
      enSug,
      apiSlugs,
      fromLang,
      toLang,
      toLang2,
      aiDictApiSlug,
      aiDictPromptSlug,
    } = {},
    transApis,
    langDetector,
    prompts,
    subtitleSetting,
  } = setting || {};
  const resolvedTransApis = useMemo(
    () => resolveApiPromptList(transApis, prompts, subtitleSetting),
    [prompts, subtitleSetting, transApis]
  );

  return (
    <Box sx={{ p: 2 }}>
      {/* 渲染主动文本输入翻译表单组件 */}
      <TranForm
        text={text}
        setText={setText}
        apiSlugs={apiSlugs || []}
        fromLang={fromLang}
        toLang={toLang}
        toLang2={toLang2}
        transApis={resolvedTransApis}
        simpleStyle={false}
        langDetector={langDetector}
        enDict={enDict}
        enSug={enSug}
        aiDictApiSlug={aiDictApiSlug}
        aiDictPromptSlug={aiDictPromptSlug}
        prompts={prompts}
      />
    </Box>
  );
}

/**
 * 本頁無法使用時的內容：空狀態說明加上頁尾連結。
 */
function UnavailableView({ tab, onTextTranslate, onOpenSetting }) {
  const { setting: contextSetting, updateSetting } = useSetting();
  const [blacklistRemoved, setBlacklistRemoved] = useState(false);
  const tabUrl = tab?.url || "";
  const reason = getUnavailableReason({
    url: tabUrl,
    blacklist: contextSetting?.blacklist,
  });

  const handleReload = useCallback(async () => {
    try {
      await browser.tabs.reload(tab?.id);
      window.close();
    } catch (err) {
      kissLog("reload tab", err);
    }
  }, [tab?.id]);

  const handleRemoveFromBlacklist = useCallback(() => {
    updateSetting((pre) => ({
      ...pre,
      blacklist: removeMatchingBlacklistEntries(pre?.blacklist, tabUrl),
    }));
    setBlacklistRemoved(true);
  }, [tabUrl, updateSetting]);

  return (
    <>
      <PopupUnavailable
        reason={reason}
        blacklistRemoved={blacklistRemoved}
        onTextTranslate={onTextTranslate}
        onReload={handleReload}
        onRemoveFromBlacklist={handleRemoveFromBlacklist}
      />
      <Box sx={{ px: 2, pb: 1 }}>
        <PopupFooter onOpenSetting={onOpenSetting} />
      </Box>
    </>
  );
}

/**
 * Popup 浮窗页面主入口组件
 */
export default function Popup() {
  useDocumentLang();
  // 讀取狀態：loading（等待內容腳本回應）→ ready 或 unavailable
  const [status, setStatus] = useState(POPUP_STATUS.LOADING);
  // 目前分頁（只在無法使用時用來判斷原因）
  const [tab, setTab] = useState(null);
  // 当前网页的翻译规则设置
  const [rule, setRule] = useState(null);
  // 全局通用设置
  const [setting, setSetting] = useState(null);
  // 是否展示文本翻译输入框面板 (为 true 时显示文本翻译，为 false 时显示网页设置)
  const [showTrantab, setShowTrantab] = useState(false);
  // 是否以独立翻译窗口的模式运行 (通过 URL Hash #tranbox 识别)
  const [isSeparate] = useState(
    () => window.location.hash.slice(1) === "tranbox"
  );

  // 跳转到浏览器插件的设置选项页面
  const handleOpenSetting = useCallback(() => {
    browser?.runtime.openOptionsPage();
  }, []);

  // 页面挂载时：获取当前网页的规则和全局配置
  useEffect(() => {
    if (isSeparate) {
      return undefined;
    }

    let cancelled = false;
    (async () => {
      const res = await queryTabRule();
      if (cancelled) return;

      if (isRuleResponse(res)) {
        setRule(res.rule);
        setSetting(res.setting);
        setStatus(POPUP_STATUS.READY);
        return;
      }

      const curTab = await queryCurrentTab();
      if (cancelled) return;
      setTab(curTab);
      setStatus(POPUP_STATUS.UNAVAILABLE);
    })();

    return () => {
      cancelled = true;
    };
  }, [isSeparate]);

  // 切换“网页翻译配置”与“输入翻译面板”两个标签页
  const toggleTab = useCallback(() => {
    setShowTrantab((pre) => !pre);
  }, []);

  const showTextTranslate = useCallback(() => {
    setShowTrantab(true);
  }, []);

  // 请求后台 Background 在独立的无边框小窗口中打开当前翻译页面，并关闭当前 Popup
  const openSeparateWindow = useCallback(() => {
    sendBgMsg(MSG_OPEN_SEPARATE_WINDOW);
    window.close();
  }, []);

  // 独立窗口模式下只显示文本翻译输入框组件
  if (isSeparate) {
    return (
      <Box>
        <Trantab />
      </Box>
    );
  }

  const renderContent = () => {
    if (showTrantab) {
      return <Trantab />;
    }
    if (status === POPUP_STATUS.LOADING) {
      return <PopupLoading />;
    }
    if (status === POPUP_STATUS.UNAVAILABLE) {
      return (
        <UnavailableView
          tab={tab}
          onTextTranslate={showTextTranslate}
          onOpenSetting={handleOpenSetting}
        />
      );
    }
    return (
      <PopupCont
        rule={rule}
        setting={setting}
        setRule={setRule}
        setSetting={setSetting}
        handleOpenSetting={handleOpenSetting}
      />
    );
  };

  return (
    <Box width={showTrantab ? TRANTAB_WIDTH : POPUP_WIDTH}>
      {/* 头部组件 */}
      <Header
        toggleTab={toggleTab}
        openSeparateWindow={openSeparateWindow}
        trantabActive={showTrantab}
      />
      <Divider />
      {/* 内容区域 (可垂直滚动) */}
      <Box sx={{ overflowY: "auto", maxHeight: 500 }}>{renderContent()}</Box>
    </Box>
  );
}
