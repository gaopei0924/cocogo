import { useState, useEffect, useMemo, useCallback, useId } from "react";
import Stack from "@mui/material/Stack";
import MenuItem from "@mui/material/MenuItem";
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
  OPT_LANGS_FROM_REVERSED as OPT_LANGS_FROM,
  OPT_LANGS_TO_REVERSED as OPT_LANGS_TO,
  isKeyFallbackActive,
} from "../../config";
import { saveRule } from "../../libs/rules";
import {
  KEY_STATUS_MISSING,
  describeMissingKey,
  formatMissingKeyLabel,
} from "../../apis/keyFallback";
import { tryClearCaches } from "../../libs/cache";
import { kissLog } from "../../libs/log";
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
  // 全局轻量提示条提示状态
  const [snackbar, setSnackbar] = useState(SNACKBAR_CLOSED);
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

  // 将当前选中域名加入黑名单的逻辑
  const handleAddToBlacklist = useCallback(() => {
    if (!selectedDomain) return;
    updateSetting((pre) => ({
      ...pre,
      blacklist: appendBlacklistEntry(pre?.blacklist, selectedDomain),
    }));
    setSnackbar({
      open: true,
      severity: "success",
      message: fillDomain(i18n("popup_blacklist_added"), selectedDomain),
    });
  }, [selectedDomain, updateSetting, i18n]);

  // 将当前选中域名从黑名单中移除的逻辑（只移除這一筆）
  const handleRemoveFromBlacklist = useCallback(() => {
    if (!selectedDomain) return;
    updateSetting((pre) => ({
      ...pre,
      blacklist: removeBlacklistEntries(pre?.blacklist, [selectedDomain]),
    }));
    setSnackbar({
      open: true,
      severity: "success",
      message: fillDomain(i18n("popup_blacklist_removed_one"), selectedDomain),
    });
  }, [selectedDomain, updateSetting, i18n]);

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

  // 切换“划词翻译框”的开启/关闭状态
  const handleTransboxToggle = async (e) => {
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
  };

  // 切换“鼠标悬停翻译”的开启/关闭状态
  const handleMousehoverToggle = async (e) => {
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
  };

  // 切换“输入框快捷翻译”的开启/关闭状态
  const handleInputTransToggle = async (e) => {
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

  // 把目前網頁的網域規則存進設定：等真的存好才說成功，失敗要讓使用者知道
  const handleSaveRule = async () => {
    if (!selectedDomain) {
      return;
    }

    try {
      const curRule = { ...rule, pattern: selectedDomain };
      if (isExt && isContent) {
        // 如果是扩展内容脚本，需要向 Background 消息管道请求保存规则
        await sendBgMsg(MSG_SAVE_RULE, curRule);
      } else {
        // 否則直接在本地呼叫 saveRule 儲存
        await saveRule(curRule);
      }
      setSnackbar({
        open: true,
        severity: "success",
        message: fillDomain(i18n("popup_rule_saved"), selectedDomain),
      });
    } catch (err) {
      kissLog("save rule", err);
      setSnackbar({
        open: true,
        severity: "error",
        message: i18n("popup_rule_save_failed"),
      });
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
        })),
    [setting?.transApis]
  );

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
    hasRichText,
    scanAll,
    isPlainText = false,
  } = rule || {};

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
        {/* 开关：仅显示译文 (不保留原文) */}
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
              SelectDisplayProps: keyStatusLabel
                ? { "aria-describedby": keyStatusId }
                : undefined,
            }}
            size="small"
            value={apiSlug}
            name="apiSlug"
            label={i18n("translate_service")}
            onChange={handleSelectChange}
            error={keyStatus?.status === KEY_STATUS_MISSING}
            fullWidth
          >
            {optApis.map(({ key, name }) => (
              <MenuItem key={key} value={key}>
                {name}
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
        {/* 底部支持連結及通用设置入口（與無法使用狀態共用） */}
        <PopupFooter onOpenSetting={handleOpenSetting} />
      </Stack>
      {/* 操作成功提示气泡提示条 */}
      <Snackbar
        open={snackbar.open}
        autoHideDuration={3000}
        onClose={() => setSnackbar(SNACKBAR_CLOSED)}
        anchorOrigin={{ vertical: "top", horizontal: "center" }}
      >
        <MuiAlert
          onClose={() => setSnackbar(SNACKBAR_CLOSED)}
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
