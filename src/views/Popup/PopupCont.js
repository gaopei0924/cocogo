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
import Tooltip from "@mui/material/Tooltip";
import Button from "@mui/material/Button";
import Grid from "@mui/material/Grid";
import Snackbar from "@mui/material/Snackbar";
import MuiAlert from "@mui/material/Alert";
import Typography from "@mui/material/Typography";
import Link from "@mui/material/Link";
import { sendBgMsg, sendTabMsg, getCurTab } from "../../libs/msg";
import { isExt } from "../../libs/client";
import { useI18n, withShortcutHint } from "../../hooks/I18n";
import TextField from "@mui/material/TextField";
import {
  MSG_TRANS_TOGGLE,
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
import { useAllTextStyles } from "../../hooks/CustomStyles";
import { useSetting } from "../../hooks/Setting";
import PopupFooter from "./PopupFooter";
import {
  appendBlacklistEntry,
  hasBlacklistEntry,
  removeBlacklistEntries,
} from "./blacklistEdit";
import { isInBlacklist } from "../../libs/blacklist";

const SNACKBAR_CLOSED = { open: false, message: "", severity: "success" };

// 把網域填進提示文字的 {0}。用函式當替換值：file:// 頁面的網域是本機路徑，
// 裡面的 $&、$$ 不能被 String.replace 當成替換樣式
const fillDomain = (template, domain) => template.replace("{0}", () => domain);

// 網頁內浮動面板跑在 Shadow DOM 裡，Tooltip 不能 portal 到宿主頁面的 body
const TOOLTIP_POPPER_PROPS = { disablePortal: true };

/**
 * 帶說明的規則小開關：滑鼠移上去或鍵盤聚焦時用 Tooltip 顯示說明。
 *
 * 螢幕閱讀器的說明直接用 aria-describedby 接在開關的 <input> 上：
 * Tooltip 只能描述外層的 <label>，聚焦開關時念不到。說明文字放在 hidden 的 span，
 * 被 aria-describedby 指到仍然念得出來，瀏覽模式下也不會多念一次。
 *
 * @param {Object} props
 * @param {string} props.label 開關名稱
 * @param {string} props.hint 開關說明
 * 其餘屬性（name、value、checked、onChange）直接交給 Switch
 */
function HintedSwitch({ label, hint, ...switchProps }) {
  const hintId = useId();
  return (
    <>
      {/* describeChild：說明當描述，不要用 aria-label 蓋掉開關原本的名稱 */}
      <Tooltip title={hint} PopperProps={TOOLTIP_POPPER_PROPS} describeChild>
        <FormControlLabel
          control={
            <Switch
              size="small"
              inputProps={{ "aria-describedby": hintId }}
              {...switchProps}
            />
          }
          label={label}
        />
      </Tooltip>
      <span id={hintId} hidden>
        {hint}
      </span>
    </>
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

// 「一律翻譯這個網站」開關還沒讀到儲存裡的狀態時
const SITE_AUTO_UNKNOWN = { ready: false, transOpen: false, pattern: "" };

/**
 * Popup 弹窗内容主组件
 *
 * @param {Object} props
 * @param {Object} props.rule - 当前网页的翻译规则（包含启用状态、源/目标语言、样式、各种开关）
 * @param {Object} props.setting - 全局通用设置（包含快捷键、API服务列表、划词/悬浮翻译等配置）
 * @param {Function} props.setRule - 更新当前网页规则状态的 React setter
 * @param {Function} props.setSetting - 更新全局设置状态的 React setter
 * @param {Function} props.handleOpenSetting - 打开配置中心页面的回调函数
 * @param {Function} [props.handleOpenApiSetting] - 打開設定頁的 API 設定（沒有金鑰時「填入金鑰」按鈕用）
 * @param {Function} [props.processActions] - 自定义动作处理器（若在非标准扩展环境，如 Shadow DOM 内部运行）
 * @param {boolean} [props.isContent=false] - 标识是否直接运行在页面 Content Script 上（如油猴脚本环境）
 */
export default function PopupCont({
  rule,
  setting,
  setRule,
  setSetting,
  handleOpenSetting,
  handleOpenApiSetting,
  processActions,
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
  const [savingSiteAuto, setSavingSiteAuto] = useState(false);
  // 分頁目前有沒有在翻譯（每次渲染更新，見下方）
  const transOpenRef = useRef(rule?.transOpen);
  // 全局轻量提示条提示状态
  const [snackbar, setSnackbar] = useState(SNACKBAR_CLOSED);
  // 關閉時只收起來、內容留著：淡出動畫期間才不會從紅色的錯誤變成一條空白的綠色提示
  const closeSnackbar = () => setSnackbar((prev) => ({ ...prev, open: false }));
  // 可用的译文显示样式列表
  const { allTextStyles } = useAllTextStyles();

  // 从全局配置中读取黑名单字符串数据（多域名用换行或逗号分隔）
  const blacklistValue = contextSetting?.blacklist || "";
  // 介面語言：決定快捷鍵提示用全形或半形括號
  const uiLang = contextSetting?.uiLang;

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
      setSnackbar({
        open: true,
        severity: done ? "success" : "error",
        message: fillDomain(
          i18n(done ? messageKey : "popup_blacklist_save_failed"),
          domain
        ),
      });
    },
    [i18n]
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

  // 切换“网页双语翻译”开启/关闭状态
  const handleTransToggle = async (e) => {
    try {
      setRule({ ...rule, transOpen: e.target.checked ? "true" : "false" });

      if (!processActions) {
        await sendTabMsg(MSG_TRANS_TOGGLE);
      } else {
        processActions({ action: MSG_TRANS_TOGGLE });
      }
    } catch (err) {
      kissLog("toggle trans", err);
    }
  };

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
      setSnackbar({
        open: true,
        severity: "info",
        message: fillDomain(i18n("popup_feature_tab_only"), label),
      });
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
    setSnackbar({
      open: true,
      severity: done ? "success" : "error",
      message: fillDomain(i18n(messageKey), label),
    });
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

  // 统一处理翻译规则通用设置项的更新（如自动扫描、扫描全部节点、保留排版、仅显示译文等）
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

  // 🔒 下拉選單專用：網頁能從 open shadow root 改 MUI 隱藏的自動填入輸入框並派送 input 事件，
  //    在使用者沒操作時換掉語言、翻譯服務或譯文樣式（見 libs/trustedEvent.js isSelectAutofillEvent）
  const handleSelectChange = ignoreSelectAutofill(handleChange);
  const handleDomainChange = ignoreSelectAutofill((e) =>
    setSelectedDomain(e.target.value)
  );

  // 清除快取會清掉所有網站的譯文，AI 服務重新翻譯要再付費：先在面板裡問一次
  const [confirmingClearCache, setConfirmingClearCache] = useState(false);

  // 手动清除本地的网页翻译缓存数据，依實際結果給使用者回饋
  const handleClearCache = async () => {
    setConfirmingClearCache(false);
    const cleared = await tryClearCaches();
    setSnackbar({
      open: true,
      severity: cleared ? "success" : "error",
      message: i18n(
        cleared ? "popup_cache_cleared" : "popup_cache_clear_failed"
      ),
    });
  };

  // 重新翻譯畫面上的段落：AI 翻壞一段時不必清掉全部快取，只重送眼前這幾段（不讀快取，AI 服務會再計費）。
  // Popup 廣播給分頁的每個 frame（Kobo 畫面上的段落在章節 iframe 裡，各自重送自己畫面上的）；
  // 網頁面板交給管理器，由它經背景頁轉發給子 frame
  const retranslateHintId = useId();
  const handleRetranslateVisible = async () => {
    try {
      if (!processActions) {
        await sendTabMsg(MSG_TRANS_REFRESH);
      } else {
        processActions({ action: MSG_TRANS_REFRESH });
      }
      // 只說「已要求」：各 frame 有沒有真的重送（畫面上沒有翻好的段落、還在等回應、已凍結）這裡不知道
      setSnackbar({
        open: true,
        severity: "info",
        message: i18n("popup_retranslate_sent"),
      });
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
      });
    } catch (err) {
      kissLog("read site rule", err);
      setSiteAuto({ ...SITE_AUTO_UNKNOWN, ready: true });
    }
  }, [pageHref]);

  useEffect(() => {
    refreshSiteAuto();
  }, [refreshSiteAuto]);

  // 把面板上的修改存成個人規則：「儲存本站規則」與「一律翻譯這個網站」走同一條路（libs/rules.js saveRule）。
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
    setSnackbar({
      open: true,
      severity: "error",
      message:
        err?.message === SAVE_RULE_DISABLED_ERROR
          ? fillDomain(i18n("popup_rule_disabled_exists"), selectedDomain)
          : i18n("popup_rule_save_failed"),
    });
  };

  // 「一律翻譯這個網站」：只改個人規則的 transOpen，其他欄位不動
  const handleSiteAutoToggle = async (e) => {
    const enabled = e.target.checked;
    if (!selectedDomain) {
      return;
    }

    setSavingSiteAuto(true);
    try {
      const pattern = await saveSiteRule(
        { transOpen: enabled ? "true" : "false" },
        true
      );
      setSnackbar({
        open: true,
        severity: "success",
        message: fillDomain(
          i18n(enabled ? "popup_site_auto_on" : "popup_site_auto_off"),
          pattern
        ),
      });
    } catch (err) {
      kissLog("save site auto translate", err);
      showSaveRuleError(err);
      return;
    } finally {
      setSavingSiteAuto(false);
    }

    // 打開時這一頁還沒在翻譯，就順便開始翻，不用再按一次「翻譯」。
    // MSG_TRANS_TOGGLE 是「切換」：已經在翻譯時不能送，否則反而把翻譯關掉
    if (enabled && transOpenRef.current !== "true") {
      try {
        setRule((pre) => ({ ...pre, transOpen: "true" }));
        if (!processActions) {
          await sendTabMsg(MSG_TRANS_TOGGLE);
        } else {
          processActions({ action: MSG_TRANS_TOGGLE });
        }
      } catch (err) {
        kissLog("toggle trans", err);
      }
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
      const values = Object.fromEntries(
        SITE_RULE_KEYS.filter((key) => rule?.[key] != null).map((key) => [
          key,
          rule[key],
        ])
      );
      await saveSiteRule(values);
      setSnackbar({
        open: true,
        severity: "success",
        message: fillDomain(i18n("popup_rule_saved"), selectedDomain),
      });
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

  // 监听全局快捷键配置变更，将其转为前端显示的文本字符串形式（如 "Alt+T"）
  useEffect(() => {
    (async () => {
      try {
        const commands = {};
        if (isExt) {
          // 扩展环境：向后台 Background 发送消息查询系统级绑定的快捷键
          const res = await sendBgMsg(MSG_COMMAND_SHORTCUTS);
          res.forEach(({ name, shortcut }) => {
            commands[name] = shortcut;
          });
        } else {
          // 油猴脚本等非扩展环境：从传入的全局 settings.shortcuts 中读取并格式化
          const shortcuts = setting?.shortcuts;
          if (shortcuts) {
            Object.entries(shortcuts).forEach(([key, val]) => {
              commands[key] = val.join("+");
            });
          }
        }
        setCommands(commands);
      } catch (err) {
        kissLog("query cmds", err);
      }
    })();
  }, [setting?.shortcuts]);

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
  // 存檔要等一下才回來：回來之後用這個讀「現在」分頁有沒有在翻譯，不用按下開關當時的舊值
  transOpenRef.current = transOpen;

  // 「一律翻譯這個網站」什麼時候不能按：沒有可存的網域、還沒讀到儲存裡的狀態、正在存，
  // 或這個網站在黑名單裡（黑名單的網站不會啟動翻譯，存了也不會生效）
  const siteAutoDisabled =
    domainOptions.length === 0 ||
    !siteAuto.ready ||
    savingSiteAuto ||
    isInBlacklist(pageHref, blacklistValue);

  return (
    <Stack sx={{ p: 2 }} spacing={2}>
      {/* 翻译功能及高级开关的网格布局布局 */}
      <Grid container columns={12} spacing={1}>
        {/* 开关：双语网页翻译 (支持快捷键提示) */}
        <Grid item xs={12}>
          <FormControlLabel
            control={
              <Switch
                checked={transOpen === "true"}
                onChange={handleTransToggle}
              />
            }
            label={withShortcutHint(
              i18n("translate_alt"),
              commands["toggleTranslate"],
              uiLang
            )}
          />
        </Grid>
        {/* 开关：這個網站每次打開都自動翻譯（寫進個人規則；上面的「翻譯」只管這個分頁這一次） */}
        <Grid item xs={12}>
          <HintedSwitch
            name="siteAuto"
            checked={siteAuto.transOpen}
            disabled={siteAutoDisabled}
            onChange={handleSiteAutoToggle}
            label={i18n("site_auto_translate")}
            hint={fillDomain(
              i18n("site_auto_translate_hint"),
              siteAuto.pattern || selectedDomain
            )}
          />
        </Grid>
        {/* 开关：网页加载后自动扫描翻译 */}
        <Grid item xs={6}>
          <HintedSwitch
            name="autoScan"
            value={autoScan === "true" ? "false" : "true"}
            checked={autoScan === "true"}
            onChange={handleChange}
            label={i18n("autoscan_alt")}
            hint={i18n("autoscan_hint")}
          />
        </Grid>
        {/* 开关：扫描翻译所有 DOM 节点，包括隐藏元素等 */}
        <Grid item xs={6}>
          <HintedSwitch
            name="scanAll"
            value={scanAll === "true" ? "false" : "true"}
            checked={scanAll === "true"}
            onChange={handleChange}
            label={i18n("scan_all_nodes")}
            hint={i18n("scan_all_nodes_hint")}
          />
        </Grid>
        {/* 开关：仅显示译文 (不保留原文)。排在左邊：打開時底下的小開關才會在它正下方 */}
        <Grid item xs={6}>
          <FormControlLabel
            control={
              <Switch
                size="small"
                name="transOnly"
                value={transOnly === "true" ? "false" : "true"}
                checked={transOnly === "true"}
                onChange={handleChange}
              />
            }
            label={i18n("transonly_alt")}
            componentsProps={{ typography: { id: transOnlyLabelId } }}
          />
          {/* 「隱藏原文」打開時才出現：滑鼠停在譯文上暫時顯示那一段的原文（規則的 transOnlyRevert，
              和上面的開關一樣只改這個分頁，「儲存本站規則」才存起來）。
              放在同一格裡：鍵盤 Tab 的順序和螢幕閱讀器念的順序都緊接在「隱藏原文」後面，
              群組名稱指向「隱藏原文」，念得出它是哪個開關底下的選項；右邊「保留排版」的位置也不動 */}
          {transOnly === "true" && (
            <Box role="group" aria-labelledby={transOnlyLabelId} sx={{ pl: 3 }}>
              <HintedSwitch
                name="transOnlyRevert"
                value={transOnlyRevert === "true" ? "false" : "true"}
                checked={transOnlyRevert === "true"}
                onChange={handleChange}
                label={i18n("transonly_revert")}
                hint={i18n("transonly_revert_hint")}
              />
            </Box>
          )}
        </Grid>
        {/* 开关：保留排版/富文本翻译 (识别加粗、链接等格式) */}
        <Grid item xs={6}>
          <HintedSwitch
            name="hasRichText"
            value={hasRichText === "true" ? "false" : "true"}
            checked={hasRichText === "true"}
            onChange={handleChange}
            label={i18n("richtext_alt")}
            hint={i18n("richtext_hint")}
          />
        </Grid>
        {/* 开关：开启页面划词翻译框 */}
        <Grid item xs={6}>
          <FormControlLabel
            control={
              <Switch
                size="small"
                name="tranboxEnabled"
                value={!tranboxEnabled}
                checked={tranboxEnabled}
                onChange={handleTransboxToggle}
              />
            }
            label={i18n("selection_translate")}
          />
        </Grid>
        {/* 开关：开启鼠标悬浮翻译 */}
        <Grid item xs={6}>
          <FormControlLabel
            control={
              <Switch
                size="small"
                name="mouseHoverEnabled"
                value={!mouseHoverEnabled}
                checked={mouseHoverEnabled}
                onChange={handleMousehoverToggle}
              />
            }
            label={i18n("mousehover_translate")}
          />
        </Grid>
        {/* 开关：开启输入框快捷翻译 */}
        <Grid item xs={6}>
          <FormControlLabel
            control={
              <Switch
                size="small"
                name="inputTransEnabled"
                value={!inputTransEnabled}
                checked={inputTransEnabled}
                onChange={handleInputTransToggle}
              />
            }
            label={i18n("input_translate")}
          />
        </Grid>
        {/* 开关：纯文本扫描翻译模式 (更高性能，但不支持排版保留) */}
        <Grid item xs={6}>
          <HintedSwitch
            name="isPlainText"
            value={!isPlainText}
            checked={isPlainText}
            onChange={handleChange}
            label={i18n("plain_text_translate")}
            hint={i18n("plain_text_hint")}
          />
        </Grid>
      </Grid>

      {/* 源语言与目标语言选择下拉菜单 */}
      <Stack direction="row" spacing={2}>
        <TextField
          select
          SelectProps={{
            MenuProps: { disablePortal: true },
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
          SelectProps={{
            MenuProps: { disablePortal: true },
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
      </Stack>

      {/* 翻译引擎服务商与译文排版样式选择；服務沒有金鑰時，下面整列寬標出實際的處理 */}
      <Stack spacing={0.5}>
        <Stack direction="row" spacing={2}>
          <TextField
            select
            SelectProps={{
              MenuProps: { disablePortal: true },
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

          <TextField
            select
            SelectProps={{ MenuProps: { disablePortal: true } }}
            size="small"
            value={textStyle}
            name="textStyle"
            label={withShortcutHint(
              i18n("text_style_alt"),
              commands["toggleStyle"],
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
            {keyStatusLabel}
            {handleOpenApiSetting && (
              <>
                {" "}
                <Link
                  component="button"
                  type="button"
                  variant="caption"
                  onClick={() => handleOpenApiSetting(ruleApiSlug)}
                  sx={{ verticalAlign: "baseline", fontWeight: 600 }}
                >
                  {i18n("key_missing_fix")}
                </Link>
              </>
            )}
          </Typography>
        )}
        {staleApiNotice.helperText && (
          <Typography
            id={staleApiNoticeId}
            variant="caption"
            color={staleApiNotice.error ? "error" : "text.secondary"}
            sx={{ px: 1.75 }}
          >
            {staleApiNotice.helperText}
            {handleOpenApiSetting && (
              <>
                {" "}
                <Link
                  component="button"
                  type="button"
                  variant="caption"
                  onClick={() => handleOpenApiSetting(ruleApiSlug)}
                  sx={{ verticalAlign: "baseline", fontWeight: 600 }}
                >
                  {i18n("apis_setting")}
                </Link>
              </>
            )}
          </Typography>
        )}
      </Stack>

      {/* 域名规则设置与黑名单配置 */}
      <Stack>
        {/* 作用域名选择下拉列表（包含整站、特定子域名等选择项） */}
        <TextField
          select
          SelectProps={{ MenuProps: { disablePortal: true } }}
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
        {/* 重新翻譯畫面上的段落：翻譯開著才能按。說明（會重新送出、AI 服務再計費、譯文可能一樣）
            滑鼠移上去時顯示（停用時也看得到），螢幕閱讀器經 aria-describedby 念出來（同 HintedSwitch）。
            Tooltip 包在 span 外：停用的按鈕收不到滑鼠事件。
            放在「清除全部快取」的確認訊息下面，確認訊息才會緊接著按出它的那一列 */}
        <Stack direction="row" justifyContent="flex-start">
          <Tooltip
            title={i18n("retranslate_visible_hint")}
            PopperProps={TOOLTIP_POPPER_PROPS}
            describeChild
          >
            <span>
              <Button
                variant="text"
                onClick={handleRetranslateVisible}
                disabled={transOpen !== "true"}
                aria-describedby={retranslateHintId}
              >
                {i18n("retranslate_visible")}
              </Button>
            </span>
          </Tooltip>
          <span id={retranslateHintId} hidden>
            {i18n("retranslate_visible_hint")}
          </span>
        </Stack>
        {/* 底部支持連結及通用设置入口（與無法使用狀態共用） */}
        <PopupFooter onOpenSetting={handleOpenSetting} />
      </Stack>
      {/* 操作成功提示气泡提示条 */}
      <Snackbar
        open={snackbar.open}
        // 一般訊息 3 秒；錯誤要讀完、照著做，留 10 秒（與設定頁 hooks/Alert.js 相同）
        autoHideDuration={snackbar.severity === "error" ? 10000 : 3000}
        onClose={closeSnackbar}
        anchorOrigin={{ vertical: "top", horizontal: "center" }}
      >
        <MuiAlert
          onClose={closeSnackbar}
          severity={snackbar.severity}
          variant="filled"
          sx={{ width: "100%" }}
        >
          {snackbar.message}
        </MuiAlert>
      </Snackbar>
    </Stack>
  );
}
