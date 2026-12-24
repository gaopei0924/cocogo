import { useEffect, useState } from "react";
import Box from "@mui/material/Box";
import IconButton from "@mui/material/IconButton";
import EditIcon from "@mui/icons-material/Edit";
import Stack from "@mui/material/Stack";
import TextField from "@mui/material/TextField";
import MenuItem from "@mui/material/MenuItem";
import Link from "@mui/material/Link";
import Tooltip from "@mui/material/Tooltip";
import FormHelperText from "@mui/material/FormHelperText";
import { useSetting } from "../../hooks/Setting";
import { useI18n } from "../../hooks/I18n";
import { useAlert } from "../../hooks/Alert";
import { useConfirm } from "../../hooks/Confirm";
import { isExt } from "../../libs/client";
import { browser } from "../../libs/browser";
import Grid from "@mui/material/Grid";

import {
  UI_LANGS,
  TRANS_NEWLINE_LENGTH,
  OPT_LANGDETECTOR_ALL,
  normalizeLangDetector,
  OPT_SHORTCUT_TRANSLATE,
  OPT_SHORTCUT_TRANSONLY,
  OPT_SHORTCUT_STYLE,
  OPT_SHORTCUT_POPUP,
  OPT_SHORTCUT_SETTING,
  DEFAULT_BLACKLIST,
  DEFAULT_ORILIST,
  MSG_CONTEXT_MENUS,
  MSG_UPDATE_CSP,
  DEFAULT_HTTP_TIMEOUT,
  OPT_LANGS_TO_REVERSED as OPT_LANGS_TO,
  CACHE_DAYS_OPTIONS,
  DEFAULT_CACHE_DAYS,
  normalizeCacheDays,
} from "../../config";
import { useShortcut } from "../../hooks/Shortcut";
import ShortcutInput from "./ShortcutInput";
import { useFab } from "../../hooks/Fab";
import { sendBgMsg } from "../../libs/msg";
import { LogLevel } from "../../libs/log";
import { tryClearCaches, tryGetCacheUsage } from "../../libs/cache";
import { formatCacheUsage } from "./cacheUsageText";
import SettingBackup from "./SettingBackup";
import NetworkListField from "./NetworkListField";
import KeyFallbackSwitch from "./KeyFallbackSwitch";
import ThirdPartyConsentSwitch from "./ThirdPartyConsentSwitch";
import ValidationInput from "../../hooks/ValidationInput";
import { ApiFormAccordion, ApiFormSection } from "./ApiFormSection";
import { renderShortLang } from "../../libs/langOptions";

/**
 * 包装单个快捷键录入表单项组件
 */
function ShortcutItem({ action, label }) {
  const { shortcut, setShortcut } = useShortcut(action);
  return (
    <ShortcutInput value={shortcut} onChange={setShortcut} label={label} />
  );
}

/**
 * 展示扩展版快捷键的组件 (仅 Extension 模式)
 */
function ExtCommands() {
  const i18n = useI18n();
  const [commands, setCommands] = useState([]);

  useEffect(() => {
    if (browser?.commands?.getAll) {
      browser.commands
        .getAll()
        .then((cmds) => {
          if (cmds) {
            setCommands(cmds.filter((c) => c.description));
          }
        })
        .catch((err) => {
          console.error("fetch commands error:", err);
        });
    }
  }, []);

  if (!commands || commands.length === 0) return null;

  const handleEdit = () => {
    let url = "chrome://extensions/shortcuts";
    const ua = navigator.userAgent;
    if (ua.includes("Edg/")) {
      url = "edge://extensions/shortcuts";
    } else if (ua.includes("Firefox/")) {
      url = "about:addons"; // Firefox 目前没有直接进入扩展快捷键的 URI
    } else if (ua.includes("OPR/")) {
      url = "opera://extensions/shortcuts";
    } else if (ua.includes("Brave/")) {
      url = "brave://extensions/shortcuts";
    }

    if (browser?.tabs?.create) {
      browser.tabs.create({ url });
    } else {
      window.open(url, "_blank");
    }
  };

  // 沒設定的快捷鍵寫「未設定」：空白欄位會讓標題落在框裡，看起來像是已經設好的值
  return (
    <Box>
      <Grid container spacing={2} columns={12}>
        {commands.map((cmd) => (
          <Grid item xs={12} sm={6} lg={3} key={cmd.name}>
            <Stack direction="row" alignItems="flex-start">
              <TextField
                size="small"
                label={cmd.description}
                value={cmd.shortcut || i18n("shortcut_unset")}
                fullWidth
                disabled
              />
              <Tooltip title={i18n("shortcut_edit")}>
                <IconButton
                  onClick={handleEdit}
                  aria-label={`${i18n("shortcut_edit")}：${cmd.description}`}
                >
                  <EditIcon />
                </IconButton>
              </Tooltip>
            </Stack>
          </Grid>
        ))}
      </Grid>
      <FormHelperText sx={{ mt: 1 }}>
        {i18n("shortcut_edit_helper")}
      </FormHelperText>
    </Box>
  );
}

/**
 * 基本查词/运行设置中心页面 (Settings)
 */
export default function Settings() {
  const i18n = useI18n();
  // 设置 Hook
  const { setting, updateSetting } = useSetting();
  const alert = useAlert();
  const confirm = useConfirm();
  // 悬浮查词 FAB 浮球设置 Hook
  const { fab, updateFab } = useFab();

  // 基础表单输入状态更改回调
  const handleChange = (e) => {
    e.preventDefault();
    let { name, value } = e.target;

    // 特定联动：若是浏览器扩展模式，且修改了右键菜单或CSP规则列表，立即向后台 content script / background 发送同步消息
    switch (name) {
      case "contextMenuType":
        isExt && sendBgMsg(MSG_CONTEXT_MENUS, value);
        break;
      case "orilist":
        isExt && sendBgMsg(MSG_UPDATE_CSP, { orilist: value });
        break;
      default:
    }
    updateSetting({
      [name]: value,
    });
  };

  // 清除本機的翻譯請求快取：等清除完成，依實際結果顯示成功或失敗
  // （tryClearCaches 自己會記錄錯誤，失敗時回傳 false）
  const handleClearCache = async () => {
    // 清掉的是所有網站的譯文，AI 服務重新翻譯要再付費，先確認
    const isConfirmed = await confirm({
      message: i18n("clear_cache_confirm"),
      confirmText: i18n("clear_cache_confirm_action"),
      cancelText: i18n("cancel"),
      danger: true,
    });
    if (!isConfirmed) {
      return;
    }
    const cleared = await tryClearCaches();
    if (cleared) {
      alert.success(i18n("popup_cache_cleared"));
      // 下方的用量說明跟著更新，不會還寫著清除前的筆數
      setCacheUsage(await tryGetCacheUsage());
    } else {
      alert.error(i18n("popup_cache_clear_failed"));
    }
  };

  // 解构当前基础查词偏好设置
  const {
    uiLang,
    minLength,
    maxLength,
    clearCache,
    cacheDays,
    newlineLength = TRANS_NEWLINE_LENGTH,
    httpTimeout = DEFAULT_HTTP_TIMEOUT,
    contextMenuType = 1,
    touchModes = [2],
    blacklist = DEFAULT_BLACKLIST.join(",\n"),
    orilist = DEFAULT_ORILIST.join(",\n"),
    transInterval = 100,
    langDetector = "-",
    logLevel = 1,
    preInit = true,
    skipLangs = [],
  } = setting;
  // 解构 FAB 悬浮球的显隐状态及点击后的默认交互行为
  const { isHide = false, fabClickAction = 0 } = fab || {};

  // 進階設定預設收合：大部分人不需要調整，展開狀態只在這次打開設定頁時記得
  const [advancedOpen, setAdvancedOpen] = useState(false);

  // 翻譯快取目前的用量。要請背景頁把快取的 key 全部列出來，快取很大時並不便宜，
  // 所以展開「進階」時才查（每次展開重查一次），清除快取後再更新
  const [cacheUsage, setCacheUsage] = useState(null);
  useEffect(() => {
    if (!isExt || !advancedOpen) {
      return undefined;
    }
    let active = true;
    tryGetCacheUsage().then((usage) => {
      if (active) {
        setCacheUsage(usage);
      }
    });
    return () => {
      active = false;
    };
  }, [advancedOpen]);
  const cacheUsageText = formatCacheUsage(i18n, cacheUsage);

  return (
    <Box>
      <Stack spacing={3}>
        {/* 一般：最常調整的幾項 */}
        <ApiFormSection title={i18n("settings_section_general")}>
          {/* Grid 外面包 Box：段落的 Stack 會把子元素的 margin 歸零，Grid 的負邊距不見會整排右偏 */}
          <Box>
            <Grid container spacing={2} columns={12}>
              {/* 设置面板用户界面语言 */}
              <Grid item xs={12} sm={6} lg={3}>
                <TextField
                  select
                  fullWidth
                  size="small"
                  name="uiLang"
                  value={uiLang}
                  label={i18n("ui_lang")}
                  onChange={handleChange}
                >
                  {UI_LANGS.map(([lang, name]) => (
                    <MenuItem key={lang} value={lang}>
                      {name}
                    </MenuItem>
                  ))}
                </TextField>
              </Grid>
              {/* 網頁上的浮動按鈕：顯示或隱藏（原本的標題「隱藏浮動按鈕」配上「隱藏」選項是雙重否定） */}
              <Grid item xs={12} sm={6} lg={3}>
                <TextField
                  select
                  fullWidth
                  size="small"
                  name="isHide"
                  value={isHide}
                  label={i18n("fab_button")}
                  onChange={(e) => {
                    updateFab({ isHide: e.target.value });
                  }}
                >
                  <MenuItem value={false}>{i18n("show")}</MenuItem>
                  <MenuItem value={true}>{i18n("hide")}</MenuItem>
                </TextField>
              </Grid>
              {/* 点击悬浮球时触发的行为 (直接展示菜单或立即启动全文双语翻译) */}
              <Grid item xs={12} sm={6} lg={3}>
                <TextField
                  select
                  fullWidth
                  size="small"
                  name="fabClickAction"
                  value={fabClickAction}
                  label={i18n("fab_click_action")}
                  onChange={(e) =>
                    updateFab({ fabClickAction: e.target.value })
                  }
                >
                  <MenuItem value={0}>{i18n("fab_click_menu")}</MenuItem>
                  <MenuItem value={1}>{i18n("fab_click_translate")}</MenuItem>
                </TextField>
              </Grid>
              {/* 浏览器右键上下文菜单的展示层级 */}
              <Grid item xs={12} sm={6} lg={3}>
                <TextField
                  select
                  fullWidth
                  size="small"
                  name="contextMenuType"
                  value={contextMenuType}
                  label={i18n("context_menus")}
                  onChange={handleChange}
                >
                  <MenuItem value={0}>{i18n("hide_context_menus")}</MenuItem>
                  <MenuItem value={1}>{i18n("simple_context_menus")}</MenuItem>
                  <MenuItem value={2}>
                    {i18n("secondary_context_menus")}
                  </MenuItem>
                </TextField>
              </Grid>
              {/* 移动端/触屏端特定的触摸手势快捷翻译触发方式 */}
              <Grid item xs={12} sm={6} lg={3}>
                <TextField
                  select
                  fullWidth
                  size="small"
                  name="touchModes"
                  value={touchModes}
                  label={i18n("touch_translate_shortcut")}
                  onChange={handleChange}
                  SelectProps={{
                    multiple: true,
                  }}
                >
                  {[0, 2, 3, 4, 5, 6, 7].map((item) => (
                    <MenuItem key={item} value={item}>
                      {i18n(`touch_tap_${item}`)}
                    </MenuItem>
                  ))}
                </TextField>
              </Grid>
            </Grid>
          </Box>
        </ApiFormSection>

        {/* 隱私：是否使用第三方服務（第一次打開設定頁時會先問）、沒填金鑰時是否改用 Google 翻譯 */}
        <ApiFormSection title={i18n("settings_section_privacy")}>
          <ThirdPartyConsentSwitch />
          <KeyFallbackSwitch />
        </ApiFormSection>

        {/* 不翻譯的語言與網站 */}
        <ApiFormSection title={i18n("settings_section_skip")}>
          {/* 翻译跳过语言：遇到选中的目标语言时跳过自动网页翻译 */}
          <TextField
            select
            size="small"
            label={i18n("skip_langs")}
            helperText={i18n("skip_langs_helper")}
            name="skipLangs"
            value={skipLangs}
            onChange={handleChange}
            SelectProps={{
              multiple: true,
              renderValue: renderShortLang(OPT_LANGS_TO),
            }}
          >
            {OPT_LANGS_TO.map(([langKey, langName]) => (
              <MenuItem key={langKey} value={langKey}>
                {langName}
              </MenuItem>
            ))}
          </TextField>

          {/* 网页翻译的黑名单域名正则排除列表 (一行一条) */}
          <TextField
            size="small"
            label={i18n("translate_blacklist")}
            helperText={i18n("pattern_helper")}
            name="blacklist"
            value={blacklist}
            onChange={handleChange}
            maxRows={10}
            multiline
          />
        </ApiFormSection>

        {/* 快捷鍵：擴充功能版列出瀏覽器的快捷鍵（到瀏覽器的設定頁修改）；油猴版直接在這裡錄 */}
        <ApiFormSection
          title={i18n("settings_section_shortcuts")}
          anchor="shortcuts"
        >
          {isExt ? (
            <ExtCommands />
          ) : (
            <Box>
              <Grid container spacing={2} columns={12}>
                <Grid item xs={12} sm={6} lg={3}>
                  <ShortcutItem
                    action={OPT_SHORTCUT_TRANSLATE}
                    label={i18n("toggle_translate_shortcut")}
                  />
                </Grid>
                <Grid item xs={12} sm={6} lg={3}>
                  <ShortcutItem
                    action={OPT_SHORTCUT_TRANSONLY}
                    label={i18n("toggle_transonly_shortcut")}
                  />
                </Grid>
                <Grid item xs={12} sm={6} lg={3}>
                  <ShortcutItem
                    action={OPT_SHORTCUT_STYLE}
                    label={i18n("toggle_style_shortcut")}
                  />
                </Grid>
                <Grid item xs={12} sm={6} lg={3}>
                  <ShortcutItem
                    action={OPT_SHORTCUT_POPUP}
                    label={i18n("toggle_popup_shortcut")}
                  />
                </Grid>
                <Grid item xs={12} sm={6} lg={3}>
                  <ShortcutItem
                    action={OPT_SHORTCUT_SETTING}
                    label={i18n("open_setting_shortcut")}
                  />
                </Grid>
              </Grid>
            </Box>
          )}
        </ApiFormSection>

        {/* 資料匯入匯出（🔒 匯出預設不含金鑰，見 SettingBackup） */}
        <ApiFormSection title={i18n("settings_section_backup")} anchor="backup">
          <SettingBackup />
        </ApiFormSection>

        {/* 進階：效能與除錯參數、快取、網路名單。收合時內容仍在頁面上（只是隱藏），表單狀態不會遺失 */}
        <ApiFormAccordion
          title={i18n("settings_section_advanced")}
          expanded={advancedOpen}
          onExpandedChange={setAdvancedOpen}
        >
          <Box>
            <Grid container spacing={2} columns={12}>
              {/* 页面打开时是否预先初始化运行环境 */}
              <Grid item xs={12} sm={6} lg={3}>
                <TextField
                  select
                  fullWidth
                  size="small"
                  name="preInit"
                  value={preInit}
                  label={i18n("if_pre_init")}
                  onChange={handleChange}
                >
                  <MenuItem value={true}>{i18n("enable")}</MenuItem>
                  <MenuItem value={false}>{i18n("disable")}</MenuItem>
                </TextField>
              </Grid>
              {/* 单个 DOM 文本块触发网页翻译的最小有效文本长度 */}
              <Grid item xs={12} sm={6} lg={3}>
                <ValidationInput
                  fullWidth
                  size="small"
                  label={i18n("min_translate_length")}
                  type="number"
                  name="minLength"
                  value={minLength}
                  onChange={handleChange}
                  min={1}
                  max={100}
                />
              </Grid>
              {/* 允许发起单次网页段落翻译的最长文本限制 */}
              <Grid item xs={12} sm={6} lg={3}>
                <ValidationInput
                  fullWidth
                  size="small"
                  label={i18n("max_translate_length")}
                  type="number"
                  name="maxLength"
                  value={maxLength}
                  onChange={handleChange}
                  min={100}
                  max={100000}
                />
              </Grid>
              {/* 网页中单个纯文本换行符被当作真换行截断句子的数量 */}
              <Grid item xs={12} sm={6} lg={3}>
                <ValidationInput
                  fullWidth
                  size="small"
                  label={i18n("num_of_newline_characters")}
                  type="number"
                  name="newlineLength"
                  value={newlineLength}
                  onChange={handleChange}
                  min={1}
                  max={1000}
                />
              </Grid>
              {/* DOM 段落网页翻译扫描定时查询轮询间隔时间 (ms) */}
              <Grid item xs={12} sm={6} lg={3}>
                <ValidationInput
                  fullWidth
                  size="small"
                  label={i18n("translate_interval")}
                  type="number"
                  name="transInterval"
                  value={transInterval}
                  onChange={handleChange}
                  min={1}
                  max={2000}
                />
              </Grid>
              {/* 全局接口 HTTP 网络请求超时阈值 (s) */}
              <Grid item xs={12} sm={6} lg={3}>
                <ValidationInput
                  fullWidth
                  size="small"
                  label={i18n("http_timeout")}
                  type="number"
                  name="httpTimeout"
                  value={httpTimeout}
                  onChange={handleChange}
                  min={1}
                  max={600}
                />
              </Grid>
              {/* 語言偵測："-" 是瀏覽器內建的偵測（不是停用），另外可以選 AI 或線上服務 */}
              <Grid item xs={12} sm={6} lg={3}>
                <TextField
                  select
                  fullWidth
                  size="small"
                  name="langDetector"
                  value={normalizeLangDetector(langDetector)}
                  label={i18n("detected_lang")}
                  onChange={handleChange}
                >
                  <MenuItem value={"-"}>
                    {i18n("lang_detector_browser")}
                  </MenuItem>
                  {OPT_LANGDETECTOR_ALL.map((item) => (
                    <MenuItem value={item} key={item}>
                      {item}
                    </MenuItem>
                  ))}
                </TextField>
              </Grid>
              {/* 日志记录详细层级 (Error/Info/Debug 等) */}
              <Grid item xs={12} sm={6} lg={3}>
                <TextField
                  select
                  fullWidth
                  size="small"
                  name="logLevel"
                  value={logLevel}
                  label={i18n("log_level")}
                  onChange={handleChange}
                >
                  {Object.values(LogLevel).map(({ value, name }) => (
                    <MenuItem value={value} key={value}>
                      {name}
                    </MenuItem>
                  ))}
                </TextField>
              </Grid>
            </Grid>
          </Box>

          {/* 扩展专属的高级网络设置 (只在 Extension 模式下展示) */}
          {isExt && (
            <>
              {/* 是否在浏览器关闭/重启时自动清空网页翻译的已缓存译文 */}
              <TextField
                select
                fullWidth
                size="small"
                name="clearCache"
                value={clearCache}
                label={i18n("if_clear_cache")}
                onChange={handleChange}
                helperText={
                  <Link component="button" onClick={handleClearCache}>
                    {i18n("clear_all_cache_now")}
                  </Link>
                }
              >
                <MenuItem value={false}>{i18n("clear_cache_never")}</MenuItem>
                <MenuItem value={true}>{i18n("clear_cache_restart")}</MenuItem>
              </TextField>

              {/* 翻譯快取保留幾天（預設 7 天）。選了「下次開啟瀏覽器時清除」就用不到，所以停用。
                  選項以外的舊值顯示成預設，和背景頁實際採用的一致（config/setting.js normalizeCacheDays） */}
              <TextField
                select
                fullWidth
                size="small"
                name="cacheDays"
                value={normalizeCacheDays(cacheDays)}
                label={i18n("cache_days")}
                onChange={handleChange}
                disabled={clearCache === true}
                helperText={
                  <>
                    {i18n("cache_days_helper")}
                    {cacheUsageText && (
                      <Box component="span" sx={{ display: "block" }}>
                        {cacheUsageText}
                      </Box>
                    )}
                  </>
                }
              >
                {CACHE_DAYS_OPTIONS.map((days) => (
                  <MenuItem key={days} value={days}>
                    {i18n(
                      days === DEFAULT_CACHE_DAYS
                        ? "cache_days_default"
                        : "cache_days_option"
                    ).replace("{0}", days)}
                  </MenuItem>
                ))}
              </TextField>

              {/* 改寫 Origin 的網址名單（有道字典需要）。「停用 CSP 名單」2026-12 拿掉：
                  移除網站的 CSP 回應標頭會拿掉網站自己的安全防護 */}
              <NetworkListField
                label={i18n("disabled_orilist")}
                helperText={i18n("network_list_helper")}
                name="orilist"
                value={orilist}
                onChange={handleChange}
              />
            </>
          )}
        </ApiFormAccordion>
      </Stack>
    </Box>
  );
}
