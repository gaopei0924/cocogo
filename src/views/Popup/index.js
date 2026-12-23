import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import Box from "@mui/material/Box";
import Divider from "@mui/material/Divider";
import { sendBgMsg, sendTopFrameMsg, getCurTab } from "../../libs/msg";
import { browser } from "../../libs/browser";
import { useDocumentLang } from "../../hooks/I18n";
import Header from "./Header";
import {
  MSG_OPEN_OPTIONS,
  MSG_OPEN_SEPARATE_WINDOW,
  MSG_TRANS_GETRULE,
  resolveApiPromptList,
} from "../../config";
import { kissLog } from "../../libs/log";
import PopupCont from "./PopupCont";
import PopupFooter from "./PopupFooter";
import PopupPane from "./PopupPane";
import { PopupLoading, PopupUnavailable } from "./PopupStates";
import ThirdPartyConsentNotice from "./ThirdPartyConsentNotice";
import {
  POPUP_STATUS,
  canCheckFileAccess,
  getUnavailableReason,
  isRuleResponse,
  needsFileAccessHint,
  shouldProbeDocument,
} from "./popupStatus";
import { useBlacklistRemoval } from "./useBlacklistRemoval";
import { loadMoreOptions } from "./useMoreOptions";
import { waitForTabRule } from "./waitForTabRule";
import TranForm from "../Selection/TranForm";
import { useSetting } from "../../hooks/Setting";
import { isInBlacklist } from "../../libs/blacklist";

// 本頁設定維持原寬度；文字翻譯分頁一列有三個下拉選單，放寬一點才看得清楚選了什麼
const POPUP_WIDTH = 360;
const TRANTAB_WIDTH = 480;
// Chrome 的工具列面板最高就是 600px，超過的話整頁會多出一條捲軸，連頁首都捲走。
// 頁首、第三方服務的提示、內容、頁尾全部加起來不超過它；放不下時只有內容會捲動（見 PopupPane.js）
const POPUP_MAX_HEIGHT = 600;

/**
 * 工具列面板最高可以到多少（px）。
 * Chrome 的 600px 是縮放前的大小：使用者把「網頁縮放」的預設值調成 125% 時，裡面只放得下 480px，
 * 照 600px 排的話會多出一條捲軸，最下面的「設定」掉到視窗外面。
 * 問不到（舊瀏覽器、不支援）就照 100% 算。
 */
function usePopupMaxHeight() {
  const [maxHeight, setMaxHeight] = useState(POPUP_MAX_HEIGHT);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const { defaultZoomFactor } = await browser.tabs.getZoomSettings();
        if (!cancelled && defaultZoomFactor > 1) {
          setMaxHeight(Math.floor(POPUP_MAX_HEIGHT / defaultZoomFactor));
        }
      } catch (err) {
        kissLog("query default zoom", err);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  return maxHeight;
}

/**
 * 向目前分頁的頂層 frame 查詢規則；失敗時記錄並回傳 undefined。
 * 只問頂層：章節 iframe 等子 frame 也會回覆自己的規則，「儲存規則」會把它存成整個網站的規則。
 */
async function queryTabRule() {
  try {
    return await sendTopFrameMsg(MSG_TRANS_GETRULE);
  } catch (err) {
    kissLog("query rule", err);
    return undefined;
  }
}

// 等分頁載入時用的計時（waitForTabRule 的 sleep）
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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
 * 查詢「允許存取檔案網址」是否開啟；不支援或無法信任結果的瀏覽器回傳 undefined。
 */
async function queryFileAccess() {
  const extensionApi = browser?.extension;
  if (
    !canCheckFileAccess(process.env.REACT_APP_CLIENT) ||
    typeof extensionApi?.isAllowedFileSchemeAccess !== "function"
  ) {
    return undefined;
  }
  try {
    // 以方法呼叫，原生 browser 物件拆開來呼叫會丟 Illegal invocation
    return Boolean(await extensionApi.isAllowedFileSchemeAccess());
  } catch (err) {
    kissLog("query file access", err);
    return undefined;
  }
}

/**
 * 在分頁裡讀 document.contentType，分辨「還沒重新整理」與「根本不是網頁」。
 * 讀不到（錯誤頁、被政策封鎖等）時回傳 undefined，交給網址判斷。
 */
async function probeDocumentType(tab) {
  const scripting = browser?.scripting;
  if (
    !tab?.id ||
    typeof scripting?.executeScript !== "function" ||
    !shouldProbeDocument(tab.url)
  ) {
    return undefined;
  }
  try {
    const results = await scripting.executeScript({
      target: { tabId: tab.id },
      func: () => document.contentType,
    });
    const result = Array.isArray(results) ? results[0]?.result : undefined;
    return typeof result === "string" ? result : undefined;
  } catch (err) {
    kissLog("probe document type", err);
    return undefined;
  }
}

/**
 * 聯絡不到內容腳本時，收集判斷原因需要的資訊。
 *
 * @returns {Promise<{ fileAccessAllowed?: boolean, contentType?: string }>}
 */
async function diagnoseTab(tab) {
  const [fileAccessAllowed, contentType] = await Promise.all([
    queryFileAccess(),
    probeDocumentType(tab),
  ]);
  return { fileAccessAllowed, contentType };
}

/**
 * 清單裡內容沒變的項目沿用上一次的物件；整份都沒變時連陣列也沿用。
 *
 * 這個畫面會跟著別處存的設定更新（獨立的翻譯視窗可能開很久）。翻譯結果的元件用服務設定的
 * 物件引用判斷要不要重新翻譯，而展開提示詞每次都產生新物件：不這樣做的話，設定頁改了不相干的
 * 服務、提示詞或字幕設定，視窗裡的文字就會被每個服務重新送出一次（進行中的串流翻譯會中斷重來）。
 *
 * @param {Array<Object>} list
 * @returns {Array<Object>}
 */
function useUnchangedItems(list) {
  const prevRef = useRef({ list: [], jsons: [] });

  return useMemo(() => {
    const prev = prevRef.current;
    const prevByJson = new Map(
      prev.jsons.map((json, index) => [json, prev.list[index]])
    );
    const jsons = list.map((item) => JSON.stringify(item));
    const items = list.map((item, index) => {
      const kept = prevByJson.get(jsons[index]);
      return kept === undefined ? item : kept;
    });
    const isSame =
      items.length === prev.list.length &&
      items.every((item, index) => item === prev.list[index]);
    const next = isSame ? prev.list : items;
    prevRef.current = { list: next, jsons };
    return next;
  }, [list]);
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
  const resolvedTransApis = useUnchangedItems(
    useMemo(
      () => resolveApiPromptList(transApis, prompts, subtitleSetting),
      [prompts, subtitleSetting, transApis]
    )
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
function UnavailableView({ tab, diagnosis, onTextTranslate, onOpenSetting }) {
  const { setting: contextSetting } = useSetting();
  const tabUrl = tab?.url || "";
  const { fileAccessAllowed, contentType } = diagnosis || {};
  const reason = getUnavailableReason({
    url: tabUrl,
    blacklist: contextSetting?.blacklist,
    contentType,
    fileAccessAllowed,
  });
  const fileAccessHint = needsFileAccessHint({
    url: tabUrl,
    fileAccessAllowed,
  });
  const blacklistRemoval = useBlacklistRemoval(tabUrl);

  const handleReload = useCallback(async () => {
    try {
      await browser.tabs.reload(tab?.id);
      window.close();
    } catch (err) {
      kissLog("reload tab", err);
    }
  }, [tab?.id]);

  return (
    <PopupPane footer={<PopupFooter onOpenSetting={onOpenSetting} />}>
      <PopupUnavailable
        reason={reason}
        fileAccessHint={fileAccessHint}
        blacklist={{
          ...blacklistRemoval.state,
          onRemove: blacklistRemoval.request,
          onConfirm: blacklistRemoval.confirm,
          onCancel: blacklistRemoval.cancel,
        }}
        onTextTranslate={onTextTranslate}
        onReload={handleReload}
      />
    </PopupPane>
  );
}

/**
 * Popup 浮窗页面主入口组件
 */
export default function Popup() {
  useDocumentLang();
  const maxHeight = usePopupMaxHeight();
  // 讀取狀態：loading（等待內容腳本回應）→ ready 或 unavailable
  const [status, setStatus] = useState(POPUP_STATUS.LOADING);
  // 分頁還在載入、內容腳本還沒啟動：載入中的畫面多一句說明（載入完會自動換成設定畫面）
  const [waitingForPage, setWaitingForPage] = useState(false);
  // 目前分頁與診斷結果（只在無法使用時用來判斷原因）
  const [tab, setTab] = useState(null);
  const [diagnosis, setDiagnosis] = useState(null);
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

  // 跳转到浏览器插件的设置选项页面。給了 target（頁尾的直達連結、沒有金鑰時的「填入金鑰」）
  // 就由背景頁直接打開那一頁，成功後關掉這個面板
  const handleOpenSetting = useCallback(async (_event, target) => {
    if (!target) {
      browser?.runtime.openOptionsPage();
      return;
    }
    try {
      await sendBgMsg(MSG_OPEN_OPTIONS, target);
      window.close();
    } catch (err) {
      kissLog("open options page", err);
    }
  }, []);

  // 趁還在等網頁回覆，先問好「更多選項」上次是不是展開的：設定畫面一出來就是對的高度
  useEffect(() => {
    loadMoreOptions();
  }, []);

  // 黑名單裡的網站，內容腳本啟動後也不會回覆：不必等頁面載入，直接顯示「已加入黑名單」的畫面。
  // 用 ref 讀最新的設定，不讓設定變動重跑下面的查詢
  const { setting: contextSetting } = useSetting();
  const blacklistRef = useRef("");
  blacklistRef.current = contextSetting?.blacklist || "";

  // 页面挂载时：获取当前网页的规则和全局配置
  useEffect(() => {
    if (isSeparate) {
      return undefined;
    }

    let cancelled = false;
    (async () => {
      // 分頁還在載入時先等內容腳本啟動，問到了就直接顯示設定（見 waitForTabRule.js）
      const { res, tab: waitedTab } = await waitForTabRule({
        queryRule: queryTabRule,
        queryTab: queryCurrentTab,
        sleep,
        now: () => Date.now(),
        isCancelled: () => cancelled,
        onPageLoading: () => setWaitingForPage(true),
        skipWait: (curTab) => isInBlacklist(curTab?.url, blacklistRef.current),
      });
      if (cancelled) return;

      if (isRuleResponse(res)) {
        setRule(res.rule);
        setSetting(res.setting);
        setStatus(POPUP_STATUS.READY);
        return;
      }

      const curTab = waitedTab || (await queryCurrentTab());
      const curDiagnosis = await diagnoseTab(curTab);
      if (cancelled) return;
      setTab(curTab);
      setDiagnosis(curDiagnosis);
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
      return (
        <PopupPane
          footer={
            <PopupFooter
              onOpenSetting={handleOpenSetting}
              apiSlug={contextSetting?.tranboxSetting?.apiSlugs?.[0]}
            />
          }
        >
          <Trantab />
        </PopupPane>
      );
    }
    if (status === POPUP_STATUS.LOADING) {
      return (
        <PopupPane>
          <PopupLoading waitingForPage={waitingForPage} />
        </PopupPane>
      );
    }
    if (status === POPUP_STATUS.UNAVAILABLE) {
      return (
        <UnavailableView
          tab={tab}
          diagnosis={diagnosis}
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
    <Box
      width={showTrantab ? TRANTAB_WIDTH : POPUP_WIDTH}
      maxHeight={maxHeight}
      display="flex"
      flexDirection="column"
    >
      {/* 头部组件 */}
      <Header
        toggleTab={toggleTab}
        openSeparateWindow={openSeparateWindow}
        trantabActive={showTrantab}
      />
      <Divider />
      {/* 還沒決定要不要使用第三方服務時提示一次（Google 備援與字典暫停中） */}
      <ThirdPartyConsentNotice onOpenSetting={handleOpenSetting} />
      {/* 内容区域 (可垂直滚动) 與固定的頁尾 */}
      {renderContent()}
    </Box>
  );
}
