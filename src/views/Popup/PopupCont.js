import {
  useState,
  useEffect,
  useMemo,
  useCallback,
  useId,
  useRef,
} from "react";
import Box from "@mui/material/Box";
import Stack from "@mui/material/Stack";
import MenuItem from "@mui/material/MenuItem";
import ListSubheader from "@mui/material/ListSubheader";
import FormControlLabel from "@mui/material/FormControlLabel";
import Switch from "@mui/material/Switch";
import Button from "@mui/material/Button";
import Snackbar from "@mui/material/Snackbar";
import MuiAlert from "@mui/material/Alert";
import Typography from "@mui/material/Typography";
import Link from "@mui/material/Link";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import {
  sendBgMsg,
  sendTabMsg,
  sendTopFrameMsg,
  getCurTab,
} from "../../libs/msg";
import { isExt } from "../../libs/client";
import { useI18n, withShortcutHint } from "../../hooks/I18n";
import TextField from "@mui/material/TextField";
import {
  MSG_TRANS_TOGGLE,
  MSG_TRANS_GETRULE,
  MSG_TRANS_PUTRULE,
  MSG_SAVE_RULE,
  MSG_COMMAND_SHORTCUTS,
  MSG_TRANSBOX_TOGGLE,
  MSG_MOUSEHOVER_TOGGLE,
  MSG_TRANSINPUT_TOGGLE,
  MSG_TRANS_REFRESH,
  OPT_LANGS_FROM_REVERSED as OPT_LANGS_FROM,
  OPT_LANGS_TO_REVERSED as OPT_LANGS_TO,
  isKeyFallbackActive,
} from "../../config";
import {
  SAVE_RULE_DISABLED_ERROR,
  SITE_RULE_KEYS,
  getSiteRuleState,
  saveRule,
} from "../../libs/rules";
import {
  KEY_STATUS_MISSING,
  describeMissingKey,
  formatMissingKeyLabel,
  needsKeyFallback,
} from "../../apis/keyFallback";
import {
  STALE_API_MISSING,
  describeStaleApiValues,
  findStaleApiValues,
  formatStaleApiLabel,
} from "../../libs/apiUsage";
import { tryClearCaches } from "../../libs/cache";
import { kissLog } from "../../libs/log";
import { reportContextLost } from "../../libs/extContext";
import { ignoreSelectAutofill } from "../../libs/trustedEvent";
import { getDomainOptions, truncateMiddle } from "../../libs/url";
import { localizeLangOptions, renderShortLang } from "../../libs/langOptions";
import { OPTIONS_API_PATH } from "../../libs/optionsLink";
import { SHADOW_SELECT_PROPS } from "../../libs/shadowMenu";
import { useAllTextStyles } from "../../hooks/CustomStyles";
import { formatShortcut, shortcutLabels } from "../../libs/shortcutLabel";
import { useSetting } from "../../hooks/Setting";
import HintTooltip from "./HintTooltip";
import HintedSwitch, { SMALL_SWITCH_SX } from "./HintedSwitch";
import PopupFooter from "./PopupFooter";
import PopupPane from "./PopupPane";
import useMoreOptions from "./useMoreOptions";
import useRepeatPress from "./useRepeatPress";
import {
  getInputHint,
  getMouseHoverHint,
  getSelectionHint,
} from "./featureHints";
import {
  appendBlacklistEntry,
  hasBlacklistEntry,
  removeBlacklistEntries,
} from "./blacklistEdit";
import { isInBlacklist } from "../../libs/blacklist";

const SNACKBAR_CLOSED = {
  id: 0, // 第幾則
  open: false,
  message: "",
  severity: "success",
};

// 操作後的提示放在「設定」正上方、整條寬，不蓋住上面的開關（工具列面板與網頁上的面板相同）。
// 位置以頁尾為準（見 PopupPane.js），內容捲動時不會跟著跑掉。
// 用行內樣式：MUI 在寬畫面（600px 以上）另有一組置中、縮成內容寬度的 @media 規則，sx 蓋不掉
const SNACKBAR_STYLE = {
  position: "absolute",
  top: "auto",
  bottom: "calc(100% + 8px)",
  left: 8,
  right: 8,
  transform: "none",
  zIndex: 1200, // 比下拉選單（1300）低：提示還在時打開選單，選項不會被蓋住。MUI 預設是 1400
};

// 提示往上長，越高越靠近「隱藏原文」。左右的空白與行距都比 MUI 預設小一點：
// 面板 360px 寬時一般的訊息兩行以內，說明比較長的錯誤也碰不到上面的開關（e2e 第 24 組會量）
const SNACKBAR_ALERT_SX = {
  width: "100%",
  px: 1.5,
  py: 0.25,
  lineHeight: 1.45,
  cursor: "pointer", // 點一下就收起來
  "& .MuiAlert-icon": { mr: 1 },
  "& .MuiAlert-action": { pl: 1 },
  "& .MuiAlert-message": { overflowWrap: "anywhere" },
};

// 「翻譯」是大開關，圖形離元件左緣 9px：拉回來，才會和下面的小開關、選單切齊（見 SMALL_SWITCH_SX）
const MAIN_SWITCH_SX = { ml: "-9px", mr: 0 };

// 把網域填進提示文字的 {0}。用函式當替換值：file:// 頁面的網域是本機路徑，
// 裡面的 $&、$$ 不能被 String.replace 當成替換樣式
const fillDomain = (template, domain) => template.replace("{0}", () => domain);
// 操作後的提示用：太長的網域或本機路徑只留頭尾，不然光是它就佔掉好幾行
const fillShortDomain = (template, domain) =>
  fillDomain(template, truncateMiddle(domain || "", 32));

/**
 * 「更多選項」裡的一段開關：小標加上一列一個的開關。
 * 小標是這一群的名稱，螢幕閱讀器走進來時會先念「這個網站」或「功能開關」，知道改的是哪個範圍。
 */
function SwitchGroup({ title, children }) {
  const titleId = useId();
  return (
    <Box role="group" aria-labelledby={titleId}>
      <Typography
        id={titleId}
        component="div"
        variant="caption"
        color="text.secondary"
        sx={{ fontWeight: 600, mb: 0.5 }}
      >
        {title}
      </Typography>
      <Stack spacing={1.25}>{children}</Stack>
    </Box>
  );
}

/**
 * 「翻譯服務」選單裡的分組小標題（還沒填金鑰的服務排在它下面）。
 *
 * MUI 的 Select 把每個子元素都當成選項，會塞進 role="option"、aria-selected、selected、onClick
 * 這些屬性。小標題不是選項：這裡只收自己要的 children，其餘一律不往下傳，
 * 才不會被螢幕閱讀器念成選項、點了也不會選到東西或關掉選單（selected 也不會寫到 <li> 上）。
 * 沒有 tabindex，鍵盤上下鍵與打字搜尋都會跳過它。
 */
function ApiGroupHeader({ children }) {
  return (
    <ListSubheader
      component="li"
      role="presentation"
      disableSticky
      sx={{ lineHeight: "32px" }}
    >
      {children}
    </ListSubheader>
  );
}
// 選單打開時 MUI 會把第一個子元素標成焦點項目；這個標記讓它跳過小標題（ListSubheader 自己也是這樣標）
ApiGroupHeader.muiSkipListHighlight = true;

// 「記住本站設定」存哪些欄位。要不要自動翻譯只看「一律翻譯這個網站」：
// 以前翻譯中按這顆會連 transOpen 一起存，下次打開就自動翻譯，頁面文字也自動送出去，使用者沒有要這樣
const REMEMBERED_KEYS = SITE_RULE_KEYS.filter((key) => key !== "transOpen");

// 「隱藏原文」與底下的「滑鼠停留時顯示原文」：「一律翻譯這個網站」開著時跟著它一起記住
const HIDE_ORIGINAL_KEYS = ["transOnly", "transOnlyRevert"];

// 「一律翻譯這個網站」開關還沒讀到儲存裡的狀態時
const SITE_AUTO_UNKNOWN = {
  ready: false,
  transOpen: false,
  pattern: "",
  autoPatterns: [],
};

/**
 * Popup 弹窗内容主组件
 *
 * @param {Object} props
 * @param {Object} props.rule - 当前网页的翻译规则（包含启用状态、源/目标语言、样式、各种开关）
 * @param {Object} props.setting - 全局通用设置（包含快捷键、API服务列表、划词/悬浮翻译等配置）
 * @param {Function} props.setRule - 更新当前网页规则状态的 React setter
 * @param {Function} props.setSetting - 更新全局设置状态的 React setter
 * @param {Function} props.handleOpenSetting - 打开配置中心页面的回调函数 (event, target)；
 *   target 指定要直接打開哪一頁（頁尾的直達連結、沒有金鑰時的「填入金鑰」用）
 * @param {Function} [props.processActions] - 自定义动作处理器（若在非标准扩展环境，如 Shadow DOM 内部运行）
 * @param {() => string} [props.getTransOpen] - 網頁上的面板：讀翻譯器現在有沒有在翻譯（"true"／"false"）
 * @param {boolean} [props.isContent=false] - 标识是否直接运行在页面 Content Script 上（如油猴脚本环境）
 */
export default function PopupCont({
  rule,
  setting,
  setRule,
  setSetting,
  handleOpenSetting,
  processActions,
  getTransOpen,
  isContent = false,
}) {
  const i18n = useI18n();
  // 使用全局 Context 中的 Settings
  const { setting: contextSetting, updateSetting } = useSetting();
  // 注册的快捷键指令映射表
  const [commands, setCommands] = useState({});
  // 当前网址提取出来的多级域名候选项（例如 ["google.com", "mail.google.com"]）
  const [domainOptions, setDomainOptions] = useState([]);
  // 当前选中的目标域名规则应用范围
  const [selectedDomain, setSelectedDomain] = useState("");
  // 目前頁面的完整網址：存規則時用它找出這個網站套用的個人規則與沿用的值
  const [pageHref, setPageHref] = useState("");
  // 「一律翻譯這個網站」：儲存裡的規則會不會讓這個網站自動翻譯（不是分頁當下的開關）
  const [siteAuto, setSiteAuto] = useState(SITE_AUTO_UNKNOWN);
  // 正在把上面這個開關存成打開（true）或關閉（false）；沒有在存時是 null
  const [pendingSiteAuto, setPendingSiteAuto] = useState(null);
  // 面板上的「翻譯」現在是開還是關（每次渲染更新，見下方）
  const transOpenRef = useRef(rule?.transOpen);
  // 工具列面板開關翻譯的訊息排隊送，見 setTranslating
  const translateQueueRef = useRef(Promise.resolve());
  // 全局轻量提示条提示状态
  const [snackbar, setSnackbar] = useState(SNACKBAR_CLOSED);
  // 每一則都是新的（id 當 Snackbar 的 key），從頭計時：MUI 只在「打開」時開始倒數，
  // 前一則還在時接著來的那一則，會照前一則剩下的時間收掉，只閃一下
  const showSnackbar = useCallback(
    (severity, message) =>
      setSnackbar(({ id }) => ({ id: id + 1, open: true, severity, message })),
    []
  );
  // 只收畫面上的這一則，同一下點擊才跳出來的要留著（見 content 的 onClick）。
  // 收起來時內容留著：淡出動畫期間才不會從紅色的錯誤變成一條空白的綠色提示
  const closeSnackbar = () =>
    setSnackbar((prev) =>
      prev.open && prev.id === snackbar.id ? { ...prev, open: false } : prev
    );
  // 可用的译文显示样式列表
  const { allTextStyles } = useAllTextStyles();
  // 「更多選項」展開還是收起（下次打開面板也一樣）
  const [moreOpen, switchMoreOptions] = useMoreOptions();
  const moreOptionsId = useId();

  // 从全局配置中读取黑名单字符串数据（多域名用换行或逗号分隔）
  const blacklistValue = contextSetting?.blacklist || "";
  // 介面語言：決定快捷鍵提示用全形或半形括號
  const uiLang = contextSetting?.uiLang;

  // 「套用到哪個網站」選了別的範圍，不是預設的這個網站自己
  const picksWiderScope = selectedDomain !== domainOptions[0];

  // 選取的這一筆是否已經在黑名單裡（完全相同才算）：
  // 按鈕切換的是「這一筆」，萬用字元擋到時不能假裝移得掉
  const isInCurrentBlacklist = useMemo(
    () => hasBlacklistEntry(blacklistValue, selectedDomain),
    [selectedDomain, blacklistValue]
  );

  // 黑名單改完之後的提示。設定頁以外的 updateSetting 要等讀寫完成，回傳有沒有真的寫入
  // （hooks/Setting.js）。false 有兩種：寫入失敗（例如 Cocogo 更新後還沒重新整理的網頁），
  // 或儲存裡本來就是這樣（別的分頁剛改好），後者的結果和使用者要的一樣，照樣算成功。
  // done 由呼叫端判斷；失敗時不說「已加入／已移出」，並請管理器在頁面上方提示重新整理
  const reportBlacklistResult = useCallback(
    (done, messageKey, domain) => {
      if (!done) {
        reportContextLost({ inUse: true });
      }
      showSnackbar(
        done ? "success" : "error",
        fillShortDomain(
          i18n(done ? messageKey : "popup_blacklist_save_failed"),
          domain
        )
      );
    },
    [i18n, showSnackbar]
  );

  // 将当前选中域名加入黑名单的逻辑
  const handleAddToBlacklist = useCallback(async () => {
    const domain = selectedDomain;
    if (!domain) return;
    let alreadyIn = false;
    const changed = await updateSetting((pre) => {
      alreadyIn = hasBlacklistEntry(pre?.blacklist, domain);
      return {
        ...pre,
        blacklist: appendBlacklistEntry(pre?.blacklist, domain),
      };
    });
    reportBlacklistResult(
      changed !== false || alreadyIn,
      "popup_blacklist_added",
      domain
    );
  }, [selectedDomain, updateSetting, reportBlacklistResult]);

  // 将当前选中域名从黑名单中移除的逻辑（只移除這一筆）
  const handleRemoveFromBlacklist = useCallback(async () => {
    const domain = selectedDomain;
    if (!domain) return;
    let alreadyOut = false;
    const changed = await updateSetting((pre) => {
      alreadyOut = !hasBlacklistEntry(pre?.blacklist, domain);
      return {
        ...pre,
        blacklist: removeBlacklistEntries(pre?.blacklist, [domain]),
      };
    });
    reportBlacklistResult(
      changed !== false || alreadyOut,
      "popup_blacklist_removed_one",
      domain
    );
  }, [selectedDomain, updateSetting, reportBlacklistResult]);

  // 工具列面板：問分頁現在有沒有在翻譯（只問頂層，章節 iframe 跟著頂層）。問不到時回傳 undefined
  const queryTransOpen = async () => {
    try {
      const res = await sendTopFrameMsg(MSG_TRANS_GETRULE, { stateOnly: true });
      return res?.rule?.transOpen;
    } catch (err) {
      kissLog("query trans state", err);
      return undefined;
    }
  };

  // 把這個分頁的翻譯打開（"true"）或關掉（"false"）。
  // MSG_TRANS_TOGGLE 是「切換」，不能照面板上的樣子送：面板開著時，用快速鍵、手勢也能開關翻譯，
  // 面板以為還沒開始就送出去，會把剛翻好的頁面關掉。所以先問現在的狀態，已經是要的樣子就不送；
  // 問不到才照面板上的樣子判斷。
  // 很快地連按時照順序一個一個來：前一個還沒切換完就問，問到的會是舊的。
  // ready：先送出去的訊息（「隱藏原文」），等它送到才開始翻譯，原文才不會先閃一下
  const setTranslating = async (value, ready) => {
    const shown = transOpenRef.current;
    transOpenRef.current = value; // 很快又按一次時，畫面可能還沒更新
    setRule((pre) => ({ ...pre, transOpen: value }));

    if (processActions) {
      try {
        if ((getTransOpen?.() ?? shown) !== value) {
          processActions({ action: MSG_TRANS_TOGGLE });
        }
      } catch (err) {
        kissLog("toggle trans", err);
      }
      return;
    }

    const previous = translateQueueRef.current;
    const send = async () => {
      await previous;
      await ready;
      if (((await queryTransOpen()) ?? shown) !== value) {
        await sendTabMsg(MSG_TRANS_TOGGLE);
      }
    };
    translateQueueRef.current = send().catch((err) =>
      kissLog("toggle trans", err)
    );
    await translateQueueRef.current;
  };

  // 切换“网页双语翻译”开启/关闭状态
  const handleTransToggle = (e) =>
    setTranslating(e.target.checked ? "true" : "false");

  // 「選取文字翻譯」「滑鼠懸停翻譯」「輸入框翻譯」的開關存進設定（所有網站）：以前只切換這個分頁，
  // 重新整理、開新分頁或 Kobo 翻到新的一章就又變回設定頁的值。
  // 存的是開關現在顯示的值（checked），不是再切換一次：送給分頁的訊息是「切換」，每個 frame 各自反過來。
  // 經 updateSetting 先讀儲存裡最新的設定、只改這一個欄位（hooks/Setting.js），
  // 不用分頁或面板手上的那一份（可能是舊的；黑名單網站上還被強制關掉，見 common.js）。
  // 這個網站在這項功能的黑名單裡時不存：內容腳本一啟動就會把它關掉，存了這裡也不會生效，
  // 在這種網站上開了又關還會把所有網站都關掉。維持只切換這個分頁，並說明原因
  const saveFeatureSwitch = async (section, field, checked, labelKey) => {
    const label = i18n(labelKey);
    const blockedHere = (stored) =>
      isInBlacklist(pageHref, stored?.[section]?.blacklist);
    const showTabOnly = () =>
      showSnackbar("info", fillDomain(i18n("popup_feature_tab_only"), label));
    if (blockedHere(contextSetting)) {
      showTabOnly();
      return;
    }

    let blocked = false;
    let already = false;
    // 不更新同步時間（syncMeta: false）：按一下開關不該讓這台的整份設定變成比雲端新，
    // 下次同步時把別台電腦改好的設定（服務、金鑰、規則）整份蓋掉
    const changed = await updateSetting(
      (pre) => {
        if (blockedHere(pre)) {
          blocked = true;
          return pre;
        }
        already = pre?.[section]?.[field] === checked;
        return { ...pre, [section]: { ...pre?.[section], [field]: checked } };
      },
      { syncMeta: false }
    );
    if (blocked) {
      showTabOnly();
      return;
    }
    // 和黑名單按鈕一樣：false 可能是寫入失敗，也可能是儲存裡本來就是這個值（別處剛改好）
    const done = changed !== false || already;
    if (!done) {
      reportContextLost({ inUse: true });
    }
    let messageKey = "popup_feature_save_failed";
    if (done) {
      messageKey = checked ? "popup_feature_on" : "popup_feature_off";
    }
    showSnackbar(
      done ? "success" : "error",
      fillDomain(i18n(messageKey), label)
    );
  };

  // 切换“划词翻译框”的开启/关闭状态
  const handleTransboxToggle = async (e) => {
    const { checked } = e.target;
    try {
      // REVIEW: 如果 setting 未加载完毕而为 null（虽有外层拦截，但由于 React 渲染时序仍有可能），pre.tranboxSetting 会抛出 TypeError。建议此处及后续 Toggle 添加安全校验保护，如 pre?.tranboxSetting
      setSetting((pre) => ({
        ...pre,
        tranboxSetting: { ...pre.tranboxSetting, transOpen: e.target.checked },
      }));

      if (!processActions) {
        await sendTabMsg(MSG_TRANSBOX_TOGGLE);
      } else {
        processActions({ action: MSG_TRANSBOX_TOGGLE });
      }
    } catch (err) {
      kissLog("toggle transbox", err);
    }
    await saveFeatureSwitch(
      "tranboxSetting",
      "transOpen",
      checked,
      "selection_translate"
    );
  };

  // 切换“鼠标悬停翻译”的开启/关闭状态
  const handleMousehoverToggle = async (e) => {
    const { checked } = e.target;
    try {
      setSetting((pre) => ({
        ...pre,
        mouseHoverSetting: {
          ...pre.mouseHoverSetting,
          useMouseHover: e.target.checked,
        },
      }));

      if (!processActions) {
        await sendTabMsg(MSG_MOUSEHOVER_TOGGLE);
      } else {
        processActions({ action: MSG_MOUSEHOVER_TOGGLE });
      }
    } catch (err) {
      kissLog("toggle mousehover", err);
    }
    await saveFeatureSwitch(
      "mouseHoverSetting",
      "useMouseHover",
      checked,
      "mousehover_translate"
    );
  };

  // 切换“输入框快捷翻译”的开启/关闭状态
  const handleInputTransToggle = async (e) => {
    const { checked } = e.target;
    try {
      setSetting((pre) => ({
        ...pre,
        inputRule: {
          ...pre.inputRule,
          transOpen: e.target.checked,
        },
      }));

      if (!processActions) {
        await sendTabMsg(MSG_TRANSINPUT_TOGGLE);
      } else {
        processActions({ action: MSG_TRANSINPUT_TOGGLE });
      }
    } catch (err) {
      kissLog("toggle inputtrans", err);
    }
    await saveFeatureSwitch(
      "inputRule",
      "transOpen",
      checked,
      "input_translate"
    );
  };

  // 统一处理翻译规则通用设置项的更新（自動找段落、掃描全部節點、保留粗體與連結、隱藏原文等）
  const handleChange = async (e) => {
    try {
      let { name, value, checked } = e.target;
      // 针对 isPlainText 开关，以布尔值 checked 作为其配置值
      if (name === "isPlainText") {
        value = checked;
      }
      // REVIEW: 项目中对于布尔开关的处理不统一。autoScan、scanAll、hasRichText、transOnly 在 Switch 中传递的是字符串 "true" / "false"（直接修改为 value = checked ? "true" : "false" 会更为干净），而 isPlainText 传递的是原生的布尔值 checked，这在后端规则合并与序列化时易产生数据类型不匹配的问题。
      setRule((pre) => ({ ...pre, [name]: value }));

      if (!processActions) {
        await sendTabMsg(MSG_TRANS_PUTRULE, { [name]: value });
      } else {
        processActions({ action: MSG_TRANS_PUTRULE, args: { [name]: value } });
      }
    } catch (err) {
      kissLog("update rule", err);
    }
  };

  // 「隱藏原文」與「滑鼠停留時顯示原文」：先改這個分頁，另外兩件事也在這裡做
  const handleHideOriginalChange = async (e) => {
    const { name, value } = e.target;
    rememberWithSiteAuto({ [name]: value });
    const sent = handleChange(e);
    // 還沒在翻譯時打開「隱藏原文」：順便開始翻譯，不然按了畫面上什麼都沒變
    // （和快速鍵相同，見 translator.js 的 toggleTransOnly）。關掉時不動翻譯
    if (name === "transOnly" && value === "true") {
      await setTranslating("true", sent);
    }
    await sent;
  };

  // 🔒 下拉選單專用：網頁能從 open shadow root 改 MUI 隱藏的自動填入輸入框並派送 input 事件，
  //    在使用者沒操作時換掉語言、翻譯服務或譯文樣式（見 libs/trustedEvent.js isSelectAutofillEvent）
  const handleSelectChange = ignoreSelectAutofill(handleChange);
  const handleDomainChange = ignoreSelectAutofill((e) =>
    setSelectedDomain(e.target.value)
  );

  // 清除快取會清掉所有網站的譯文，AI 服務重新翻譯要再付費：先在面板裡問一次
  const [confirmingClearCache, setConfirmingClearCache] = useState(false);
  // 收起來就當作不清了，下次展開不會突然看到上次沒回答的確認
  const toggleMoreOptions = () => {
    setConfirmingClearCache(false);
    switchMoreOptions();
  };
  // 展開後面板可能會往上移：在原地再按一次不會按到別的開關
  const moreButton = useRepeatPress(toggleMoreOptions);

  // 手动清除本地的网页翻译缓存数据，依實際結果給使用者回饋
  const handleClearCache = async () => {
    setConfirmingClearCache(false);
    const cleared = await tryClearCaches();
    showSnackbar(
      cleared ? "success" : "error",
      i18n(cleared ? "popup_cache_cleared" : "popup_cache_clear_failed")
    );
  };

  // 重新翻譯畫面上的段落：AI 翻壞一段時不必清掉全部快取，只重送眼前這幾段（不讀快取，AI 服務會再計費）。
  // Popup 廣播給分頁的每個 frame（Kobo 畫面上的段落在章節 iframe 裡，各自重送自己畫面上的）；
  // 網頁面板交給管理器，由它經背景頁轉發給子 frame
  const retranslateHintId = useId();
  const handleRetranslateVisible = async () => {
    try {
      const result = processActions
        ? await processActions({ action: MSG_TRANS_REFRESH })
        : await sendTabMsg(MSG_TRANS_REFRESH);
      // 有 frame 真的重送才說「已要求」。段數是先回報的那一個 frame 的，只拿來分有沒有；
      // 一段都沒送：畫面上沒有翻好的段落，或都還在等回應
      showSnackbar(
        "info",
        i18n(
          result?.retranslated > 0
            ? "popup_retranslate_sent"
            : "popup_retranslate_none"
        )
      );
    } catch (err) {
      kissLog("retranslate visible", err);
    }
  };

  // 讀儲存裡的規則，更新「一律翻譯這個網站」開關。
  // 讀不到（儲存出錯等）時當成沒開、開關照樣能用，不擋面板上的其他操作。
  // 沒有網域可存的頁面（例如瀏覽器內建頁）開關本來就不能按，不必讀
  const refreshSiteAuto = useCallback(async () => {
    if (!pageHref || getDomainOptions(pageHref).length === 0) {
      return;
    }
    try {
      const state = await getSiteRuleState(pageHref);
      setSiteAuto({
        ready: true,
        transOpen: state?.transOpen === true,
        pattern: state?.pattern || "",
        autoPatterns: state?.autoPatterns || [],
      });
    } catch (err) {
      kissLog("read site rule", err);
      setSiteAuto({ ...SITE_AUTO_UNKNOWN, ready: true });
    }
  }, [pageHref]);

  useEffect(() => {
    refreshSiteAuto();
  }, [refreshSiteAuto]);

  // 把面板上的修改存成個人規則：「記住本站設定」與「一律翻譯這個網站」走同一條路（libs/rules.js saveRule）。
  // 網頁面板（擴充功能的內容腳本）請背景頁存，背景頁用它自己看到的分頁網址，這裡不帶網址
  const saveSiteRule = async (values, inPlace = false) => {
    const args = { pattern: selectedDomain, values, inPlace };
    const saved =
      isExt && isContent
        ? await sendBgMsg(MSG_SAVE_RULE, args)
        : await saveRule({ ...args, href: pageHref });
    // 兩個入口都會改到自動翻譯的狀態：存完重讀，開關顯示的才是儲存裡的結果
    await refreshSiteAuto();
    return saved?.pattern || selectedDomain;
  };

  // 存檔失敗的提示：同網域有停用的規則時說清楚要去哪裡處理，其他失敗照舊請使用者稍後再試
  const showSaveRuleError = (err) => {
    showSnackbar(
      "error",
      err?.message === SAVE_RULE_DISABLED_ERROR
        ? fillShortDomain(i18n("popup_rule_disabled_exists"), selectedDomain)
        : i18n("popup_rule_save_failed")
    );
  };

  // 面板上這幾個欄位現在的值（沒有值的不送）
  const currentRuleValues = (keys) =>
    Object.fromEntries(
      keys.filter((key) => rule?.[key] != null).map((key) => [key, rule[key]])
    );

  // 「一律翻譯這個網站」開著時，「隱藏原文」改了就跟著記住，下次自動翻譯出來才會是一樣的畫面；
  // 沒開就只改這個分頁。這是順便做的：存不進去只寫記錄，不擋開關，也不跳提示。
  // 只有規則不只管這個網站時（之前選過 *.kobo.com，或自己寫了好幾個網域）才說：別的網站也跟著變
  const rememberWithSiteAuto = async (values) => {
    // 剛按下「一律翻譯」、還在存：看它要存成什麼，不看還沒更新的舊狀態
    if (!(pendingSiteAuto ?? siteAuto.transOpen)) {
      return;
    }
    try {
      const pattern = await saveSiteRule(values, true);
      if (pattern !== domainOptions[0]) {
        showSnackbar(
          "success",
          fillShortDomain(i18n("popup_rule_saved"), pattern)
        );
      }
    } catch (err) {
      kissLog("remember hide original", err);
    }
  };

  // 「一律翻譯這個網站」：改個人規則的自動翻譯，打開時連同「隱藏原文」現在的樣子一起存；其他欄位不動
  const handleSiteAutoToggle = async (e) => {
    const enabled = e.target.checked;
    // 上一次還在存：不理會，存好了開關才會變
    if (!selectedDomain || pendingSiteAuto !== null) {
      return;
    }

    // 平常只改這個網站正在套用的那一條。打開時自己選了別的範圍，就照他選的存，不然別的子網域不會跟著翻譯；
    // 關掉時選的範圍也會一起關（見 libs/rules.js 的 writeSiteRule）
    const inPlace = !enabled || !picksWiderScope;
    setPendingSiteAuto(enabled);
    try {
      const pattern = await saveSiteRule(
        enabled
          ? { ...currentRuleValues(HIDE_ORIGINAL_KEYS), transOpen: "true" }
          : { transOpen: "false" },
        inPlace
      );
      showSnackbar(
        "success",
        fillShortDomain(
          i18n(enabled ? "popup_site_auto_on" : "popup_site_auto_off"),
          pattern
        )
      );
    } catch (err) {
      kissLog("save site auto translate", err);
      showSaveRuleError(err);
      return;
    } finally {
      setPendingSiteAuto(null);
    }

    // 這一頁還沒在翻譯就開始翻，不用再按一次「翻譯」
    if (enabled) {
      await setTranslating("true");
    }
  };

  // 把目前網頁的網域規則存進設定：等真的存好才說成功，失敗要讓使用者知道
  const handleSaveRule = async () => {
    if (!selectedDomain) {
      return;
    }

    try {
      // 只送面板上改得到的欄位。rule 是分頁裡合併後的整份規則（全域 + 訂閱／內建 + 個人），
      // 整份照存會把訂閱／內建規則的選擇器、樣式凍結成個人規則，之後它們更新就不再生效
      await saveSiteRule(currentRuleValues(REMEMBERED_KEYS));
      showSnackbar(
        "success",
        fillShortDomain(i18n("popup_rule_saved"), selectedDomain)
      );
    } catch (err) {
      kissLog("save rule", err);
      showSaveRuleError(err);
    }
  };

  // 挂载/初始化：根据当前页面环境获取完整的 URL 链接，并生成域名选择项
  useEffect(() => {
    (async () => {
      try {
        let href = "";
        if (!isContent) {
          // 运行在扩展的 Popup 浮窗环境，需要异步获取当前激活 Tab 的 URL
          // REVIEW: 针对空白标签页、浏览器内置页面（如 chrome://）或权限受限页面，getCurTab() 返回的 tab 可能为 undefined 或 tab.url 不存在，虽然外层有 try-catch 保护，但建议添加安全性拦截保障稳定性。
          const tab = await getCurTab();
          href = tab?.url || "";
        } else {
          // 运行在主页面 Content Script（油猴脚本）环境，直接读取 window.location.href
          href = window.location?.href;
        }

        if (href && typeof href === "string") {
          setPageHref(href);
          const options = getDomainOptions(href);
          setDomainOptions(options);
          if (options.length > 0) {
            setSelectedDomain(options[0]);
          }
        }
      } catch (err) {
        kissLog("get domain options", err);
      }
    })();
  }, [isContent]);

  // 查詢瀏覽器裡設定的快速鍵（擴充功能才有），顯示在「翻譯」「譯文樣式」旁邊
  useEffect(() => {
    if (!isExt) return;
    (async () => {
      try {
        const res = await sendBgMsg(MSG_COMMAND_SHORTCUTS);
        setCommands(
          Object.fromEntries(res.map(({ name, shortcut }) => [name, shortcut]))
        );
      } catch (err) {
        kissLog("query cmds", err);
      }
    })();
  }, [setting?.shortcuts]);

  // 油猴腳本用設定頁裡的那一組。存的是按鍵代碼（AltLeft、KeyQ），寫成看得懂的名稱
  const shortcutOf = (name) =>
    isExt
      ? commands[name]
      : formatShortcut(setting?.shortcuts?.[name], shortcutLabels(i18n));

  // 过滤并根据排序权重对当前所有可用的翻译 API 服务进行排序，生成供下拉菜单展示的 API 列表
  const optApis = useMemo(
    () =>
      (setting?.transApis || [])
        .filter((api) => !api.isDisabled)
        .sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0))
        .map((api) => ({
          key: api.apiSlug,
          name: api.apiName || api.apiSlug,
          // 還沒填金鑰（判斷與翻譯時相同：自訂網址或自訂標頭的服務不算）
          needsKey: needsKeyFallback(api),
        })),
    [setting?.transApis]
  );
  // 選單裡可以直接用的排前面，還沒填金鑰的排後面；兩組各自維持原本的排序
  const readyApis = optApis.filter((api) => !api.needsKey);
  const keylessApis = optApis.filter((api) => api.needsKey);

  // 選用的服務還沒填金鑰時標出實際的處理：改用 Google 翻譯，或不送出。
  // 用分頁裡翻譯器的設定（setting），懸停翻譯也用同一個服務；判斷與 apiTranslate 相同
  const ruleApiSlug = rule?.apiSlug;
  const keyStatus = useMemo(
    () =>
      describeMissingKey(
        (setting?.transApis || []).find((api) => api.apiSlug === ruleApiSlug),
        isKeyFallbackActive(setting)
      ),
    [setting, ruleApiSlug]
  );
  const keyStatusLabel = formatMissingKeyLabel(i18n, keyStatus);
  const keyStatusId = useId();

  // 規則選的服務已被刪除或停用：選單補一個標示用的選項並說明，不留一片空白（判斷見 libs/apiUsage.js）
  const staleApis = Array.isArray(setting?.transApis)
    ? findStaleApiValues(ruleApiSlug, {
        options: optApis.map(({ key }) => key),
        transApis: setting.transApis,
      })
    : [];
  const staleApiNotice = describeStaleApiValues(i18n, staleApis);
  const staleApiNoticeId = useId();
  // 兩段說明後面的「填入金鑰」「API 設定」：直接打開「API 設定」並先選好這個服務，不用在清單裡找
  const handleOpenApiSetting = (event) =>
    handleOpenSetting(event, { path: OPTIONS_API_PATH, apiSlug: ruleApiSlug });
  // 「滑鼠停留時顯示原文」群組的名稱指向「隱藏原文」的文字
  const transOnlyLabelId = useId();
  // 選單要指到下方的說明（金鑰提示、已刪除／停用的說明，可能兩個都有），報讀軟體才會把說明一起唸出來
  const apiSelectDescribedBy = [
    keyStatusLabel && keyStatusId,
    staleApiNotice.helperText && staleApiNoticeId,
  ]
    .filter(Boolean)
    .join(" ");
  // 選單裡的項目多了「未填金鑰」的小字，收起來的欄位仍然只顯示服務名稱；
  // 規則選的服務已被刪除或停用時不在 optApis 裡，顯示它補上的標示（同選單裡那一項），不留一片空白
  const renderApiName = (value) => {
    const api = optApis.find((item) => item.key === value);
    if (api) return api.name;
    const stale = staleApis.find((item) => item.slug === value);
    return stale ? formatStaleApiLabel(i18n, stale) : "";
  };

  // 原文語言選項：「auto」顯示成介面語言的「自動偵測」（約 40 項，每次重算即可，i18n 每次渲染都是新函式）
  const fromLangOptions = localizeLangOptions(OPT_LANGS_FROM, i18n);

  // 快捷提取各种交互开关的当前启用状态
  const tranboxEnabled = setting?.tranboxSetting?.transOpen;
  const mouseHoverEnabled = setting?.mouseHoverSetting?.useMouseHover;
  const inputTransEnabled = setting?.inputRule?.transOpen;

  const {
    transOpen,
    apiSlug,
    fromLang,
    toLang,
    textStyle,
    autoScan,
    transOnly,
    transOnlyRevert,
    hasRichText,
    scanAll,
    isPlainText = false,
  } = rule || {};
  // 存檔要等一下才回來：回來之後用這個讀「現在」的樣子，不用按下開關當時的舊值
  transOpenRef.current = transOpen;
  // 「隱藏原文」照規則裡記著的畫，沒在翻譯時也一樣：亮著，按「翻譯」就只留譯文；存規則時存的也是它
  const hidesOriginal = transOnly === "true";
  // 按下去變成什麼。沒在翻譯時不管亮不亮，都是打開並開始翻譯（和快速鍵相同，見 translator.js 的 toggleTransOnly）：
  // 原文這時就在畫面上，亮著的開關按下去只是熄掉的話，網頁完全沒變，像是壞掉
  const nextTransOnly =
    transOpen === "true" && hidesOriginal ? "false" : "true";

  // 「一律翻譯這個網站」什麼時候不能按：沒有可存的網域、還沒讀到儲存裡的狀態，
  // 或這個網站在黑名單裡（黑名單的網站不會啟動翻譯，存了也不會生效）。
  // 正在存的時候不算：變成不能按的那一刻，用鍵盤按的人焦點就掉到網頁上了
  const siteAutoDisabled =
    domainOptions.length === 0 ||
    !siteAuto.ready ||
    isInBlacklist(pageHref, blacklistValue);

  // 它的說明寫哪個範圍：和按下去會改的一樣（見 handleSiteAutoToggle）。選了別的範圍時，還沒開就是要存成它；
  // 開著的話，它自己也開著才會一起關，不然關的只有這個網站套用中的那一條
  const changesPickedScope =
    picksWiderScope &&
    (!siteAuto.transOpen || siteAuto.autoPatterns.includes(selectedDomain));

  // 「更多選項」展開時裡面的東西；收起時整段不畫，Tab 走不到、螢幕閱讀器也念不到
  const moreOptions = (
    <Stack spacing={2.5} sx={{ pt: 1, pb: 1 }}>
      {/* 只管這個網站（這個分頁）的掃描與排版。要下次打開還是這樣，按最下面的「記住本站設定」 */}
      <SwitchGroup title={i18n("popup_section_site")}>
        {/* 开关：网页加载后自动扫描翻译 */}
        <HintedSwitch
          inline
          name="autoScan"
          value={autoScan === "true" ? "false" : "true"}
          checked={autoScan === "true"}
          onChange={handleChange}
          label={i18n("autoscan_alt")}
          hint={i18n("autoscan_hint")}
        />
        {/* 开关：扫描翻译所有 DOM 节点，包括隐藏元素等 */}
        <HintedSwitch
          inline
          name="scanAll"
          value={scanAll === "true" ? "false" : "true"}
          checked={scanAll === "true"}
          onChange={handleChange}
          label={i18n("scan_all_nodes")}
          hint={i18n("scan_all_nodes_hint")}
        />
        {/* 开关：保留排版/富文本翻译 (识别加粗、链接等格式) */}
        <HintedSwitch
          inline
          name="hasRichText"
          value={hasRichText === "true" ? "false" : "true"}
          checked={hasRichText === "true"}
          onChange={handleChange}
          label={i18n("richtext_alt")}
          hint={i18n("richtext_hint")}
        />
        {/* 开关：纯文本扫描翻译模式 (更高性能，但不支持排版保留) */}
        <HintedSwitch
          inline
          name="isPlainText"
          value={!isPlainText}
          checked={isPlainText}
          onChange={handleChange}
          label={i18n("plain_text_translate")}
          hint={i18n("plain_text_hint")}
        />
      </SwitchGroup>

      {/* 所有網站共用的三項功能：按了就存進設定（見 saveFeatureSwitch） */}
      <SwitchGroup title={i18n("popup_section_features")}>
        {/* 开关：开启页面划词翻译框 */}
        <HintedSwitch
          inline
          name="tranboxEnabled"
          value={!tranboxEnabled}
          checked={tranboxEnabled}
          onChange={handleTransboxToggle}
          label={i18n("selection_translate")}
          hint={getSelectionHint(
            i18n,
            setting?.tranboxSetting,
            // 擴充功能的快速鍵由瀏覽器管理；油猴腳本用設定頁裡的那一組
            isExt
              ? commands["openTranbox"]
              : formatShortcut(
                  setting?.tranboxSetting?.tranboxShortcut,
                  shortcutLabels(i18n)
                )
          )}
        />
        {/* 开关：开启鼠标悬浮翻译 */}
        <HintedSwitch
          inline
          name="mouseHoverEnabled"
          value={!mouseHoverEnabled}
          checked={mouseHoverEnabled}
          onChange={handleMousehoverToggle}
          label={i18n("mousehover_translate")}
          hint={getMouseHoverHint(i18n, setting?.mouseHoverSetting)}
        />
        {/* 开关：开启输入框快捷翻译 */}
        <HintedSwitch
          inline
          name="inputTransEnabled"
          value={!inputTransEnabled}
          checked={inputTransEnabled}
          onChange={handleInputTransToggle}
          label={i18n("input_translate")}
          hint={getInputHint(i18n, setting?.inputRule)}
        />
      </SwitchGroup>

      {/* 源语言与译文排版样式选择下拉菜单 */}
      <Stack direction="row" spacing={2}>
        <TextField
          select
          SelectProps={{
            ...SHADOW_SELECT_PROPS,
            renderValue: renderShortLang(fromLangOptions),
          }}
          size="small"
          value={fromLang}
          name="fromLang"
          label={i18n("from_lang")}
          onChange={handleSelectChange}
          fullWidth
        >
          {fromLangOptions.map(([lang, name]) => (
            <MenuItem key={lang} value={lang}>
              {name}
            </MenuItem>
          ))}
        </TextField>

        <TextField
          select
          SelectProps={SHADOW_SELECT_PROPS}
          size="small"
          value={textStyle}
          name="textStyle"
          label={withShortcutHint(
            i18n("text_style_alt"),
            shortcutOf("toggleStyle"),
            uiLang
          )}
          onChange={handleSelectChange}
          fullWidth
        >
          {allTextStyles.map((item) => (
            <MenuItem key={item.styleSlug} value={item.styleSlug}>
              {item.styleName}
            </MenuItem>
          ))}
        </TextField>
      </Stack>

      {/* 域名规则设置与黑名单配置 */}
      <Stack>
        {/* 作用域名选择下拉列表（包含整站、特定子域名等选择项） */}
        <TextField
          select
          SelectProps={SHADOW_SELECT_PROPS}
          size="small"
          value={selectedDomain}
          label={i18n("domain")}
          onChange={handleDomainChange}
          fullWidth
          sx={{ mb: 1 }}
        >
          {domainOptions.map((domain) => (
            <MenuItem key={domain} value={domain} title={domain}>
              {truncateMiddle(domain)}
            </MenuItem>
          ))}
        </TextField>
        {/* 规则相关的操作按钮：保存、黑名单操作、清理缓存 */}
        <Stack
          direction="row"
          justifyContent="space-between"
          alignItems="center"
          flexWrap="wrap" // 英文、日文放不下一列：整顆按鈕換到下一列，名稱不拆成兩行
          sx={{
            mx: -1, // 左右都和上面的選單切齊（同「更多選項」）
            "& .MuiButton-root": { whiteSpace: "nowrap" },
          }}
        >
          <Button
            variant="text"
            onClick={handleSaveRule}
            disabled={domainOptions.length === 0}
          >
            {i18n("save_rule")}
          </Button>
          <Button
            variant="text"
            onClick={
              isInCurrentBlacklist
                ? handleRemoveFromBlacklist
                : handleAddToBlacklist
            }
            disabled={domainOptions.length === 0}
          >
            {i18n(
              isInCurrentBlacklist
                ? "remove_from_blacklist"
                : "add_to_blacklist"
            )}
          </Button>
          <Button
            variant="text"
            onClick={() => setConfirmingClearCache(true)}
            disabled={confirmingClearCache}
          >
            {i18n("clear_all_cache")}
          </Button>
        </Stack>
        {confirmingClearCache && (
          <MuiAlert
            severity="warning"
            role="alertdialog"
            aria-label={i18n("clear_all_cache")}
            // 預設焦點在「取消」：多按一下 Enter 不會把快取清掉
            action={
              <Stack direction="row" spacing={0.5} alignItems="center">
                <Button color="inherit" size="small" onClick={handleClearCache}>
                  {i18n("clear_cache_confirm_action")}
                </Button>
                <Button
                  color="inherit"
                  size="small"
                  autoFocus
                  onClick={() => setConfirmingClearCache(false)}
                >
                  {i18n("cancel")}
                </Button>
              </Stack>
            }
          >
            {i18n("clear_cache_confirm")}
          </MuiAlert>
        )}
      </Stack>
    </Stack>
  );

  // 面板太矮時會捲動的部分。只放平常會用到的，其他收進「更多選項」。
  // 按這裡面的東西就收掉前一則提示，不會一直蓋著「更多選項」：工具列面板本來就會（MUI 的「點別的地方」），
  // 網頁上的面板把點擊攔在面板裡（Action/Draggable.js），MUI 收不到。
  // 不能用 onClickCapture：點擊才進行到一半就重畫，開關會被還原成原來的樣子，按了沒有反應
  const content = (
    <Box sx={{ px: 2, pt: 1.5, pb: 1 }} onClick={closeSnackbar}>
      {/* 用 gap 排：Stack 平常的排法會把每一列的 margin 清成 0，開關就沒辦法往左拉齊 */}
      <Stack useFlexGap spacing={1} alignItems="flex-start">
        {/* 开关：双语网页翻译 (支持快捷键提示) */}
        <FormControlLabel
          control={
            <Switch
              checked={transOpen === "true"}
              onChange={handleTransToggle}
            />
          }
          label={withShortcutHint(
            i18n("translate_alt"),
            shortcutOf("toggleTranslate"),
            uiLang
          )}
          sx={MAIN_SWITCH_SX}
        />
        {/* 开关：這個網站每次打開都自動翻譯（寫進個人規則；上面的「翻譯」只管這個分頁這一次） */}
        <HintedSwitch
          name="siteAuto"
          checked={siteAuto.transOpen}
          disabled={siteAutoDisabled}
          onChange={handleSiteAutoToggle}
          label={i18n("site_auto_translate")}
          hint={fillDomain(
            i18n("site_auto_translate_hint"),
            (!changesPickedScope && siteAuto.pattern) || selectedDomain
          )}
        />
        {/* 开关：仅显示译文 (不保留原文) */}
        <FormControlLabel
          control={
            <Switch
              size="small"
              name="transOnly"
              value={nextTransOnly}
              checked={hidesOriginal}
              onChange={handleHideOriginalChange}
            />
          }
          label={i18n("transonly_alt")}
          componentsProps={{ typography: { id: transOnlyLabelId } }}
          sx={SMALL_SWITCH_SX}
        />
        {/* 「隱藏原文」打開時才出現：滑鼠停在譯文上暫時顯示那一段的原文（規則的 transOnlyRevert）。
            緊接在「隱藏原文」下面、往右縮，群組名稱指向它：看得出、也念得出是哪個開關底下的選項 */}
        {hidesOriginal && (
          <Box role="group" aria-labelledby={transOnlyLabelId} sx={{ pl: 3 }}>
            <HintedSwitch
              name="transOnlyRevert"
              value={transOnlyRevert === "true" ? "false" : "true"}
              checked={transOnlyRevert === "true"}
              onChange={handleHideOriginalChange}
              label={i18n("transonly_revert")}
              hint={i18n("transonly_revert_hint")}
            />
          </Box>
        )}
      </Stack>

      {/* 目标语言与翻译引擎服务商选择；服務沒有金鑰時，下面整列寬標出實際的處理 */}
      <Stack spacing={0.5} sx={{ mt: 2.5 }}>
        <Stack direction="row" spacing={2}>
          <TextField
            select
            SelectProps={{
              ...SHADOW_SELECT_PROPS,
              renderValue: renderShortLang(OPT_LANGS_TO),
            }}
            size="small"
            value={toLang}
            name="toLang"
            label={i18n("to_lang")}
            onChange={handleSelectChange}
            fullWidth
          >
            {OPT_LANGS_TO.map(([lang, name]) => (
              <MenuItem key={lang} value={lang}>
                {name}
              </MenuItem>
            ))}
          </TextField>

          <TextField
            select
            SelectProps={{
              ...SHADOW_SELECT_PROPS,
              renderValue: renderApiName,
              SelectDisplayProps: apiSelectDescribedBy
                ? { "aria-describedby": apiSelectDescribedBy }
                : undefined,
            }}
            size="small"
            value={apiSlug}
            name="apiSlug"
            label={i18n("translate_service")}
            onChange={handleSelectChange}
            error={
              keyStatus?.status === KEY_STATUS_MISSING || staleApiNotice.error
            }
            fullWidth
          >
            {readyApis.map(({ key, name }) => (
              <MenuItem key={key} value={key}>
                {name}
              </MenuItem>
            ))}
            {/* 規則選的服務已被刪除或停用：補一個標示用的選項（排在「未填金鑰」小標題前面，不歸進那一組） */}
            {staleApis.map((stale) => (
              <MenuItem
                key={stale.slug}
                value={stale.slug}
                disabled={stale.status === STALE_API_MISSING}
              >
                {formatStaleApiLabel(i18n, stale)}
              </MenuItem>
            ))}
            {/* 兩組都有才需要小標題；全部都沒填金鑰時，每一項自己的標示就夠了 */}
            {readyApis.length > 0 && keylessApis.length > 0 && (
              <ApiGroupHeader>{i18n("popup_api_no_key_group")}</ApiGroupHeader>
            )}
            {/* 沒填金鑰的照樣能選：選了之後下面那一行會說明實際怎麼處理，旁邊有「填入金鑰」 */}
            {keylessApis.map(({ key, name }) => (
              <MenuItem key={key} value={key}>
                {name}{" "}
                <Typography
                  component="span"
                  variant="caption"
                  color="text.secondary"
                  sx={{ ml: 0.5 }}
                >
                  {i18n("popup_api_no_key_tag")}
                </Typography>
              </MenuItem>
            ))}
          </TextField>
        </Stack>
        {keyStatusLabel && (
          <Typography
            id={keyStatusId}
            variant="caption"
            color={
              keyStatus.status === KEY_STATUS_MISSING
                ? "error"
                : "text.secondary"
            }
            sx={{ px: 1.75 }}
          >
            {keyStatusLabel}{" "}
            <Link
              component="button"
              type="button"
              variant="caption"
              onClick={handleOpenApiSetting}
              sx={{ verticalAlign: "baseline", fontWeight: 600 }}
            >
              {i18n("key_missing_fix")}
            </Link>
          </Typography>
        )}
        {staleApiNotice.helperText && (
          <Typography
            id={staleApiNoticeId}
            variant="caption"
            color={staleApiNotice.error ? "error" : "text.secondary"}
            sx={{ px: 1.75 }}
          >
            {staleApiNotice.helperText}{" "}
            <Link
              component="button"
              type="button"
              variant="caption"
              onClick={handleOpenApiSetting}
              sx={{ verticalAlign: "baseline", fontWeight: 600 }}
            >
              {i18n("apis_setting")}
            </Link>
          </Typography>
        )}
      </Stack>

      <Box sx={{ mt: 1 }}>
        {/* 重新翻譯畫面上的段落：翻譯開著才能按。說明（會重新送出、AI 服務再計費、譯文可能一樣）
            滑鼠移上去時顯示（停用時也看得到），螢幕閱讀器經 aria-describedby 念出來（同 HintedSwitch）。
            Tooltip 包在 span 外：停用的按鈕收不到滑鼠事件 */}
        <HintTooltip
          title={i18n("retranslate_visible_hint")}
          describeChild
          placement="top" // 往上長，不蓋住正下方的「更多選項」
        >
          <span>
            <Button
              variant="text"
              onClick={handleRetranslateVisible}
              disabled={transOpen !== "true"}
              aria-describedby={retranslateHintId}
              sx={{ ml: -1 }} // 按鈕自己有 8px 內距，往外拉，文字才會和上面切齊
            >
              {i18n("retranslate_visible")}
            </Button>
          </span>
        </HintTooltip>
        <span id={retranslateHintId} hidden>
          {i18n("retranslate_visible_hint")}
        </span>

        {/* 不常用的收在這裡面，展開還是收起會記住（見 useMoreOptions.js） */}
        <Button
          ref={moreButton.buttonRef}
          variant="text"
          aria-expanded={moreOpen}
          aria-controls={moreOptionsId}
          onClick={moreButton.handleToggle}
          endIcon={
            <ExpandMoreIcon
              sx={{
                transform: moreOpen ? "rotate(180deg)" : "none",
                transition: "transform .2s",
              }}
            />
          }
          sx={{
            display: "flex",
            justifyContent: "space-between",
            width: "calc(100% + 16px)",
            mx: -1,
          }}
        >
          {i18n("popup_more_options")}
        </Button>
        {/* 外框一直都在，aria-controls 才指得到東西 */}
        <Box id={moreOptionsId} hidden={!moreOpen}>
          {moreOpen && moreOptions}
        </Box>
      </Box>
    </Box>
  );

  // 固定在最下面、一定看得到的部分
  const footer = (
    <>
      {/* 底部支持連結及通用设置入口（與無法使用狀態共用） */}
      <PopupFooter onOpenSetting={handleOpenSetting} apiSlug={ruleApiSlug} />
      {/* 操作成功提示气泡提示条 */}
      <Snackbar
        key={snackbar.id}
        open={snackbar.open}
        // 一般訊息 3 秒；錯誤要讀完、照著做，留 10 秒（與設定頁 hooks/Alert.js 相同）
        autoHideDuration={snackbar.severity === "error" ? 10000 : 3000}
        onClose={closeSnackbar}
        anchorOrigin={{ vertical: "bottom", horizontal: "center" }}
        style={SNACKBAR_STYLE}
      >
        <MuiAlert
          // 點哪裡都能收，不必對準叉叉：滑鼠停在提示上時 MUI 會停止倒數，
          // 去按被它蓋住的「更多選項」，提示就一直不走
          onClick={closeSnackbar}
          onClose={closeSnackbar}
          closeText={i18n("close")}
          severity={snackbar.severity}
          variant="filled"
          sx={SNACKBAR_ALERT_SX}
        >
          {snackbar.message}
        </MuiAlert>
      </Snackbar>
    </>
  );

  return (
    <PopupPane footer={footer} {...moreButton.guardProps}>
      {content}
    </PopupPane>
  );
}
