/**
 * @file setting.js
 * @description 应用默认全局设置定义模块。定义快捷键、默认输入框即时翻译规则、划词翻译与词典面板配置、字幕样式及同步 WebDAV 基础结构。
 */

import { LogLevel } from "../libs/log";
import { DEFAULT_UI_LANG } from "../libs/uiLanguage";
import {
  OPT_DICT_BING,
  OPT_SUG_YOUDAO,
  DEFAULT_HTTP_TIMEOUT,
  OPT_TRANS_OPENAI,
  DEFAULT_API_LIST,
} from "./api";
import {
  CURRENT_SETTINGS_VERSION,
  DEFAULT_SUBTITLE_PROMPT_SLUG,
  PROMPT_MODE_FOLLOW_API,
} from "./prompt";
import { DEFAULT_CUSTOM_STYLES } from "./styles";
import { BRAND_COLOR, SURFACE_DARK } from "./brand";

// --- 默认系统快捷键映射 ---
export const OPT_SHORTCUT_TRANSLATE = "toggleTranslate"; // 切换整页双语翻译
export const OPT_SHORTCUT_TRANSONLY = "toggleTransOnly"; // 切换仅显示译文
export const OPT_SHORTCUT_STYLE = "toggleStyle"; // 切换译文呈现样式
export const OPT_SHORTCUT_POPUP = "togglePopup"; // 切换打开划词翻译弹窗
export const OPT_SHORTCUT_SETTING = "openSetting"; // 打开设置页面
export const DEFAULT_SHORTCUTS = {
  [OPT_SHORTCUT_TRANSLATE]: ["AltLeft", "KeyQ"], // Alt + Q 翻译整页
  [OPT_SHORTCUT_STYLE]: ["AltLeft", "KeyC"], // Alt + C 切换样式
  [OPT_SHORTCUT_POPUP]: ["AltLeft", "KeyK"], // Alt + K 显隐弹窗
  [OPT_SHORTCUT_SETTING]: ["AltLeft", "KeyO"], // Alt + O 打开设置
};

export const TRANS_MIN_LENGTH = 2; // 触发网页翻译的最小文本字符数 (过短字符如单个字母不予处理)
export const TRANS_MAX_LENGTH = 100000; // 单次翻译的最大字符数
export const TRANS_NEWLINE_LENGTH = 20; // 文本被认定为需要单独换行的长度限制

// 默认不参与整页翻译的网站黑名单 (例如翻译工具本身、特定系统页，避免死循环翻译)
export const DEFAULT_BLACKLIST = [
  // 走环境变量而非写死：确保挡掉的是「本产品自己的」线上设定页，
  // 否则换品牌后会变成挡上游的页面、自家设定页反而会被翻译（无限循环）。
  process.env.REACT_APP_OPTIONSPAGE,
  "https://translate.google.com",
  "https://www.deepl.com/translator",
].filter(Boolean);
export const DEFAULT_ORILIST = ["https://dict.youdao.com"]; // 默认在跨域请求中需要重写 Origin 请求头的域名

// --- 配置同步设置 ---
// ⚠️ 此值同时是下拉选单的显示文字与存进 setting 的值（原设计两者共用同一字串）。
//    改动等同变更既有使用者已存的 syncType 值 —— 本 fork 尚未对外发布，故可安全更名。
export const OPT_SYNCTYPE_WORKER = "Cocogo Sync"; // 自建 Cloudflare Worker 同步方案
export const OPT_SYNCTYPE_WEBDAV = "WebDAV"; // 通用 WebDAV 网盘同步方案
export const OPT_SYNCTYPE_GIST = "GitHub Gist"; // GitHub Gist 同步方案
// 分享字串的格式前缀（`<前缀><base64 设定>`）。写入与读取两侧都引用此常量，
// 故改动是原子的；但它是**资料格式契约** —— 上线后改动会让旧分享字串无法汇入。
export const OPT_SYNCTOKEN_PERFIX = "cg_"; // 自建同步服务的 Token 前缀
export const OPT_SYNCTYPE_ALL = [
  OPT_SYNCTYPE_WORKER,
  OPT_SYNCTYPE_WEBDAV,
  OPT_SYNCTYPE_GIST,
];
export const DEFAULT_SYNC = {
  syncType: OPT_SYNCTYPE_WORKER, // 默认同步方式
  syncUrl: "", // 数据同步服务器端点
  syncUser: "", // 同步用户名
  syncKey: "", // 同步密码或 Token
  syncEncryptKey: "", // 同步数据端到端加密口令
  syncMeta: {}, // 存储同步的元信息 (如文件 ETag/修改时间等)
  subRulesSyncAt: 0, // 上一次订阅规则同步的时间戳
  dataCaches: {}, // 各类缓存项的最近同步时间
};

// --- 输入框即时翻译图标(点)的显示策略 ---
export const OPT_INPUT_DOT_DISABLE = "-"; // 彻底不显示图标
export const OPT_INPUT_DOT_MOBILE = "mobile"; // 仅在移动端浏览器中显示
export const OPT_INPUT_DOT_ALWAYS = "always"; // 始终显示在输入框边缘

// --- 输入框即时翻译配置 ---
export const OPT_INPUT_TRANS_SIGNS = ["/", "//", "\\", "\\\\", ">", ">>"]; // 支持的触发翻译符号
export const DEFAULT_INPUT_SHORTCUT = ["AltLeft", "KeyI"]; // 触发输入框翻译的键盘快捷键
export const DEFAULT_INPUT_RULE = {
  transOpen: true, // 是否开启输入框翻译功能
  blacklist: "", // 禁用输入框翻译的域名列表
  apiSlug: OPT_TRANS_OPENAI, // 默认使用的翻译服务 API 标识
  fromLang: "auto", // 默认自动检测输入源语言
  toLang: "en", // 默认翻译目标语言为英文
  triggerShortcut: DEFAULT_INPUT_SHORTCUT, // 快捷键组合
  triggerCount: 1, // 快捷键连续敲击次数
  triggerTime: 200, // 敲击时间间隔 (毫秒)
  transSign: OPT_INPUT_TRANS_SIGNS[0], // 默认以斜杠（"/"）结尾时触发翻译
  showDot: OPT_INPUT_DOT_MOBILE, // 图标指示器显示策略
};

// --- 划词/选区翻译配置 ---
export const PHONIC_MAP = {
  en_phonic: ["英", "uk"], // 英国英语发音
  us_phonic: ["美", "en"], // 美国英语发音
};
// 划词翻译框的触发时机常量
export const OPT_TRANBOX_TRIGGER_CLICK = "click"; // 划词后，点击出现的翻译悬浮球图标再触发翻译
export const OPT_TRANBOX_TRIGGER_HOVER = "hover"; // 划词后，鼠标悬停在悬浮球上触发翻译
export const OPT_TRANBOX_TRIGGER_SELECT = "select"; // 划词后直接开始翻译并展现结果面板
export const OPT_TRANBOX_TRIGGER_ALL = [
  OPT_TRANBOX_TRIGGER_CLICK,
  OPT_TRANBOX_TRIGGER_HOVER,
  OPT_TRANBOX_TRIGGER_SELECT,
];
// 划词后弹出按钮的定位模式
export const OPT_TRANBOX_BTN_POSITION_FIXED = "fixed"; // 沿用当前逻辑，固定显示在选区右下角
export const OPT_TRANBOX_BTN_POSITION_MOUSE = "mouse"; // 跟随鼠标或触摸结束位置显示
export const OPT_TRANBOX_BTN_POSITION_ALL = [
  OPT_TRANBOX_BTN_POSITION_FIXED,
  OPT_TRANBOX_BTN_POSITION_MOUSE,
];
export const OPT_TRANBOX_INTERACT_CLICK = "click"; // 单击翻译框内选中文本触发新翻译
export const OPT_TRANBOX_INTERACT_DBLCLICK = "dblclick"; // 双击翻译框内选中文本触发新翻译
// 翻譯框裡譯文與字典的文字大小：值對應放大倍數。上方的服務、語言選單與原文欄位不跟著放大
export const OPT_TRANBOX_TEXT_SIZE_STANDARD = "standard";
const TRANBOX_TEXT_ZOOM = new Map([
  ["small", 0.9],
  [OPT_TRANBOX_TEXT_SIZE_STANDARD, 1],
  ["large", 1.15],
  ["xlarge", 1.3],
]);
export const OPT_TRANBOX_TEXT_SIZE_ALL = [...TRANBOX_TEXT_ZOOM.keys()];
/**
 * 翻譯框閱讀區的放大倍數。舊設定沒有這個欄位、或匯入了之後版本才有的值時，一律當成標準大小。
 *
 * @param {string} [textSize] tranboxSetting.textSize
 * @returns {number}
 */
export const getTranboxTextZoom = (textSize) =>
  TRANBOX_TEXT_ZOOM.get(textSize) ?? 1;
export const DEFAULT_TRANBOX_SHORTCUT = ["AltLeft", "KeyS"]; // 呼出划词翻译面板的键盘快捷键
export const DEFAULT_TRANBOX_SETTING = {
  transOpen: true, // 是否启用划词翻译功能
  blacklist: "", // 划词翻译禁用的域名列表
  apiSlugs: [OPT_TRANS_OPENAI], // 启用的翻译 API (支持多选)
  singleWordNoTrans: false, // 划词为单个单词时是否仅查询词典，不请求整句翻译服务
  fromLang: "auto",
  toLang: "zh-TW", // 與整頁翻譯、字幕一致，預設翻成繁體中文（Popup 文字翻譯也讀這個值）
  toLang2: "en", // 第二目标语言，用于自动反向互译
  tranboxShortcut: DEFAULT_TRANBOX_SHORTCUT,
  btnOffsetX: 0, // 翻译触发球相对光标的横向偏移像素
  btnOffsetY: 0, // 翻译触发球相对光标的纵向偏移像素
  boxOffsetX: 0, // 翻译结果框的横向偏移像素
  boxOffsetY: 10, // 翻译结果框的纵向偏移像素
  hideTranBtn: false, // 是否隐藏翻译悬浮球（即直接展示框或通过快捷键开启）
  hideClickAway: false, // 鼠标点击页面空白处时，是否关闭翻译框
  simpleStyle: false, // 是否启用极简无边框设计风格
  followSelection: false, // 翻译结果框位置是否贴紧选中文本中心
  // 翻譯框高度跟著內容（2026-12 起新安裝預設開啟）：關閉時框固定約 800x600，短句翻譯下面整片空白。
  // 已經存過設定的安裝維持原本的值
  autoHeight: true,
  textSize: OPT_TRANBOX_TEXT_SIZE_STANDARD, // 譯文與字典的文字大小（舊設定沒有這個欄位時同標準）
  triggerMode: OPT_TRANBOX_TRIGGER_CLICK, // 划词触发翻译的行为模式
  btnPositionMode: OPT_TRANBOX_BTN_POSITION_FIXED, // 划词后弹出按钮的定位模式
  tranboxInteractMode: "-", // 翻译框内交互模式（"-"表示禁用）
  // extStyles: "", // 附加样式
  enDict: OPT_DICT_BING, // 默认英文网络词典数据源
  enSug: OPT_SUG_YOUDAO, // 英文输入联想建议源
  aiDictApiSlug: "-",
  aiDictPromptSlug: PROMPT_MODE_FOLLOW_API,
};

// --- 字幕默认样式属性 ---
// 字幕預設底色。0.72 讓白字在雪景、白板等亮畫面上仍約有 9:1 對比（0.5 時不到 4:1）
export const SUBTITLE_WINDOW_BG = "rgba(0, 0, 0, 0.72)";
const SUBTITLE_WINDOW_STYLE = `padding: 0.5em 1em;
background-color: ${SUBTITLE_WINDOW_BG};
color: white;
line-height: 1.3;
text-shadow: 1px 1px 2px black;
display: inline-block`; // 字幕外層視窗的預設 CSS

const SUBTITLE_ORIGIN_STYLE = `font-size: clamp(1rem, 2cqw, 3rem);`; // 字幕原文的默认 CSS 样式
const SUBTITLE_TRANSLATION_STYLE = `font-size: clamp(1rem, 2cqw, 3rem);`; // 字幕译文的默认 CSS 样式

export const OPT_ENHANCE_ON = "on";
export const OPT_ENHANCE_OFF = "off";
export const OPT_ENHANCE_MOBILE_OFF = "mobile_off"; // 移动端浏览器中默认禁用

// --- 字幕翻译核心配置 ---
export const DEFAULT_SUBTITLE_SETTING = {
  enabled: true, // 是否自动开启视频字幕翻译功能
  // 預設的字幕翻譯服務。不用微軟免費翻譯，原因不是限流（舊註解寫的 429 已過時）：
  // 它靠 edge.microsoft.com/translate/auth 取得 token，這條路由已被移除、固定回 404，
  // 取不到 token 就無法翻譯；改打的 translatetext 是未公開端點，穩定性沒有保證。
  apiSlug: OPT_TRANS_OPENAI,
  segSlug: "-", // 智能 AI 断句/字幕合并的算法选择 ("-" 表示禁用 AI 段落合并)
  forceSubtitleRetranslate: false, // AI 断句服务与翻译服务不同时，是否强制使用翻译服务重翻译文
  chunkLength: 2000, // 触发 AI 翻译的单包最大字幕字符数
  longSentenceThreshold: 100, // 启用基于标点规则拆分的长句判定字符长度限制
  useAlgorithmBreaker: "rule", // 字幕断句断行处理器类型 ("rule" 规则断行，"statistical" 基于时间统计特征断行)
  preTrans: 90, // 字幕翻译提前发送的时长 (毫秒)，防止接口网络延迟导致字幕不同步
  throttleTrans: 30, // 节流延迟：两次翻译请求的最小时间间隔 (毫秒)
  // fromLang: "en",
  toLang: "zh-TW", // 字幕译文的目标语言（繁体中文）
  isBilingual: true, // 字幕是否启用双语对照显示
  displayOrder: "original-first", // 字幕双语显示顺序：原文在前或译文在前
  blurTranslation: false, // 是否模糊显示译文 (用于听力/口语训练)
  skipAd: false, // 是否在识别到 YouTube 广告字幕时进行特殊快进
  windowStyle: SUBTITLE_WINDOW_STYLE, // 字幕背景及定位样式
  originStyle: SUBTITLE_ORIGIN_STYLE, // 原文字体大小及字重样式
  translationStyle: SUBTITLE_TRANSLATION_STYLE, // 译文字体大小样式
  hoverLookupMode: OPT_ENHANCE_MOBILE_OFF, // 鼠标悬停到字幕单词上时是否弹出查词面板
  showList: OPT_ENHANCE_MOBILE_OFF, // 是否在侧边/右侧显示字幕全文滚动历史面板
  hideSubtitleButton: false, // 是否隐藏 YouTube 播放器中的字幕功能按钮
  // 句子快速鍵（上一句、重聽這一句、下一句），ShortcutInput 錄下的 e.code 陣列。
  // 預設不設定：單一字母鍵可能和 YouTube 或其他擴充功能的按鍵衝突，由使用者自己選
  prevLineShortcut: [],
  replayLineShortcut: [],
  nextLineShortcut: [],
  aiContextSlug: "-", // 是否为字幕启用智能上下文，以获取更好的代词翻译效果
  segPromptMode: PROMPT_MODE_FOLLOW_API, // AI 断句提示词来源：接口默认或指定 subtitle prompt
  segPromptSlug: DEFAULT_SUBTITLE_PROMPT_SLUG, // 指定的 subtitle prompt slug，仅在指定提示词模式下生效
};

// 预设配置规则的在线订阅 URL 地址列表 (从服务器拉取全球主流网站的最优适配 CSS 选择器规则)
export const DEFAULT_SUBRULES_LIST = [
  {
    url: process.env.REACT_APP_RULESURL, // 默认官方稳定版规则库
    selected: true,
  },
  {
    url: process.env.REACT_APP_RULESURL_ON, // 默认全部翻译规则库
    selected: false,
  },
  {
    url: process.env.REACT_APP_RULESURL_OFF, // 默认关闭翻译规则库
    selected: false,
  },
];

export const DEFAULT_MOUSEHOVER_KEY = ["ControlLeft"]; // 默认触发悬停翻译的触发按键 (左 Ctrl 键)
export const OPT_MOUSE_HOVER_DISPLAY_BILINGUAL = "bilingual"; // 鼠标悬停翻译：把译文插入页面形成双语对照
export const OPT_MOUSE_HOVER_DISPLAY_BUBBLE = "bubble"; // 鼠标悬停翻译：用悬浮气泡展示译文，不改变页面布局
export const DEFAULT_MOUSE_HOVER_BUBBLE_STYLE = `max-width: min(420px, calc(100vw - 32px));
padding: 10px 12px;
border-radius: 8px;
background: ${SURFACE_DARK};
border-left: 3px solid ${BRAND_COLOR};
color: #fff;
font-size: 14px;
line-height: 1.5;
box-shadow: 0 10px 30px rgba(0, 0, 0, 0.25);`; // 中性深色底不搶網頁配色，品牌色只留在左邊框；既有使用者已存的樣式不受影響
export const DEFAULT_MOUSE_HOVER_SETTING = {
  useMouseHover: true, // 是否开启鼠标悬停翻译（默认开启：按住 Ctrl + 悬停段落即翻，对齐沉浸式翻译体验）
  blacklist: "", // 鼠标悬停翻译禁用的网页黑名单
  mouseHoverKey: DEFAULT_MOUSEHOVER_KEY, // 主按键
  mouseHoverKey2: [], // 备用快捷按键
  displayMode: OPT_MOUSE_HOVER_DISPLAY_BILINGUAL, // 鼠标悬停翻译展示模式
  bubbleStyle: DEFAULT_MOUSE_HOVER_BUBBLE_STYLE, // 气泡模式的容器 CSS
};

// 翻譯快取可以保留幾天。預設 7 天（與 config/storage.js 的 DEFAULT_CACHE_TIMEOUT 相同）
export const DEFAULT_CACHE_DAYS = 7;
export const CACHE_DAYS_OPTIONS = [DEFAULT_CACHE_DAYS, 30, 90];

/**
 * 設定裡的快取保留天數。選項以外的值（舊設定沒有這個欄位、匯入或同步來的怪值）一律當成預設的 7 天，
 * 快取不會因為一個壞掉的設定值就被立刻清光或永遠留著。
 *
 * @param {*} cacheDays 設定裡的 cacheDays
 * @returns {number} 7、30 或 90
 */
export const normalizeCacheDays = (cacheDays) =>
  CACHE_DAYS_OPTIONS.includes(cacheDays) ? cacheDays : DEFAULT_CACHE_DAYS;

/**
 * 快取保留天數換成秒（libs/cache.js 判斷過期用秒）。
 *
 * @param {*} cacheDays 設定裡的 cacheDays
 * @returns {number}
 */
export const cacheDaysToSeconds = (cacheDays) =>
  normalizeCacheDays(cacheDays) * 24 * 3600;

// --- 全局默认设置对象，存储于 local storage ---
export const DEFAULT_SETTING = {
  version: CURRENT_SETTINGS_VERSION,
  darkMode: "auto", // 主题外观模式 ("light" 浅色, "dark" 深色, "auto" 跟随浏览器系统)
  // 设置面板界面语言的备援值（首次安装会依浏览器语系覆写，见 libs/uiLanguage.js）。
  // 注意 "zh" 在本项目代表简体中文，繁体中文的代码是 "zh_TW"。
  uiLang: DEFAULT_UI_LANG,
  // fetchLimit: DEFAULT_FETCH_LIMIT, // 最大任务数量(移至rule，作废)
  // fetchInterval: DEFAULT_FETCH_INTERVAL, // 任务间隔时间(移至rule，作废)
  minLength: TRANS_MIN_LENGTH, // 整页翻译的段落最小有效长度限制
  maxLength: TRANS_MAX_LENGTH, // 整页翻译的段落最大有效长度限制
  newlineLength: TRANS_NEWLINE_LENGTH,
  httpTimeout: DEFAULT_HTTP_TIMEOUT, // 接口请求超时时间
  clearCache: false, // 每次浏览器重启时，是否自动清空翻译结果的本地网络缓存
  cacheDays: DEFAULT_CACHE_DAYS, // 翻譯快取保留幾天（7／30／90）；只有擴充功能的背景頁會讀，油猴與網頁版固定 7 天
  injectRules: true, // 页面加载时是否自动匹配并注入云端订阅的翻译规则
  fabClickAction: 1, // 悬浮球单击行为：1=直接切换整页翻译（对齐沉浸式翻译的点球即翻体验），0=弹出控制面板
  // injectWebfix: true, // 是否注入修复补丁(作废)
  // detectRemote: false, // 是否使用远程语言检测 （从rule移回）
  // contextMenus: true, // 是否添加右键菜单(作废)
  contextMenuType: 1, // 鼠标右键上下文菜单形式 (0: 禁用, 1: 精简, 2: 完整菜单)
  // transTag: DEFAULT_TRANS_TAG, // 译文元素标签(移至rule，作废)
  // transOnly: false, // 是否仅显示译文(移至rule，作废)
  // transTitle: false, // 是否同时翻译页面标题(移至rule，作废)
  subrulesList: DEFAULT_SUBRULES_LIST, // 订阅的在线翻译规则列表
  // owSubrule: DEFAULT_OW_RULE, // 覆写订阅规则 (作废)
  transApis: DEFAULT_API_LIST, // 缓存的全部可用翻译 API 配置列表（数组格式）
  prompts: [], // 用户自定义提示词；预设提示词由 config/prompt.js 提供，不写入本地配置
  deletedTransApiSlugs: [], // 用户手动删除的默认翻译接口标识
  // mouseKey: OPT_TIMING_PAGESCROLL, // 翻译时机/鼠标悬停翻译(移至rule，作废)
  shortcuts: DEFAULT_SHORTCUTS, // 键盘快捷键配置对象
  inputRule: DEFAULT_INPUT_RULE, // 输入框即时翻译相关配置
  tranboxSetting: DEFAULT_TRANBOX_SETTING, // 划词翻译及字典结果面板配置
  // touchTranslate: 2, // 触屏翻译 {5:单指双击，6:单指三击，7:双指双击} (作废)
  touchModes: [2], // 触屏移动端翻译触发行为配置 (数组，支持多选，如单指双击/三击)
  blacklist: DEFAULT_BLACKLIST.join(",\n"), // 禁用整页双语翻译的网址/黑名单列表
  // 「停用 CSP 名單」csplist 2026-12 拿掉：移除網站的 CSP 回應標頭會拿掉網站自己的安全防護。
  // 舊設定裡留著的值不套用（背景頁每次都清掉舊規則），匯入時也丟掉
  orilist: DEFAULT_ORILIST.join(",\n"), // 需要改写或删除 Cross-Origin HTTP 请求头的网址列表
  // disableLangs: [], // 不翻译的语言(移至rule，作废)
  skipLangs: [], // 忽略翻译的语种代码列表 (即如果网页检测到是这些语言，则不触发自动整页翻译)
  transInterval: 100, // 两次段落翻译执行之间的等待延迟
  langDetector: "-", // 主动检测源语言的外部 API 服务选择 ("-" 表示由翻译 API 本身自动判定)
  mouseHoverSetting: DEFAULT_MOUSE_HOVER_SETTING, // 鼠标悬浮段落翻译的详细配置
  preInit: true, // 是否在 DOMContentLoaded 之前预先加载核心拦截脚本以加快翻译响应
  transAllnow: false, // 兜底机制：无匹配规则下是否强行全页面立即翻译
  subtitleSetting: DEFAULT_SUBTITLE_SETTING, // 字幕翻译模块的具体参数设置
  logLevel: LogLevel.INFO.value, // 扩展运行时的全局调试日志级别
  rootMargin: 500, // 滚动翻译机制触发时，段落距离屏幕视口边界的触发高度 (px)
  customStyles: DEFAULT_CUSTOM_STYLES, // 用于个性化译文表现的自定义 CSS 样式规则列表
  // 選用的服務（OpenAI、Claude、DeepL…）還沒填金鑰時，是否改用免金鑰的 Google 翻譯。
  // 預設開啟讓新安裝開箱就能翻；輸入框翻譯一律不備援，見 libs/inputTranslate.js。
  // 實際生效還要使用者同意使用第三方服務（thirdPartyConsent，見 isKeyFallbackActive）
  fallbackOnMissingKey: true,
  // 是否同意使用「使用者沒有選的第三方服務」：Google 翻譯備援、Bing／有道／漢典字典、
  // 有道／百度輸入建議、字幕查字。還沒決定（"unset"）前一律暫停，設定頁會先問一次。
  thirdPartyConsent: "unset",
};

// thirdPartyConsent 的三種值
export const THIRD_PARTY_CONSENT_UNSET = "unset";
export const THIRD_PARTY_CONSENT_GRANTED = "granted";
export const THIRD_PARTY_CONSENT_DENIED = "denied";

/**
 * 使用者是否同意使用他沒有選的第三方服務（Google 翻譯備援、字典、輸入建議、字幕查字）。
 * Chrome 線上應用程式商店要求：把使用者的資料送給他沒有選的對象之前，要先清楚告知並取得同意，
 * 只寫在商店頁不算數。所以只有明確同意（"granted"）才算，沒有這個欄位的舊設定也還沒同意。
 *
 * @param {{thirdPartyConsent?: string}|null|undefined} setting 全域設定
 * @returns {boolean}
 */
export const hasThirdPartyConsent = (setting) =>
  setting?.thirdPartyConsent === THIRD_PARTY_CONSENT_GRANTED;

/**
 * 還沒問過使用者（設定頁要跳出說明、Popup 要提示）。同意或拒絕過都不算。
 *
 * @param {{thirdPartyConsent?: string}|null|undefined} setting 全域設定
 * @returns {boolean}
 */
export const isThirdPartyConsentPending = (setting) =>
  setting?.thirdPartyConsent !== THIRD_PARTY_CONSENT_GRANTED &&
  setting?.thirdPartyConsent !== THIRD_PARTY_CONSENT_DENIED;

/**
 * 是否允許「沒有金鑰時改用 Google 翻譯」。
 * 舊版存下的設定沒有這個欄位，視同開啟（與 DEFAULT_SETTING 一致）；只有明確關閉才停用。
 * 字幕設定物件也帶著同名欄位，可以直接傳進來。
 *
 * @param {{fallbackOnMissingKey?: boolean}|null|undefined} setting 全域設定或帶有該欄位的設定物件
 * @returns {boolean}
 */
export const isKeyFallbackEnabled = (setting) =>
  setting?.fallbackOnMissingKey !== false;

/**
 * 這一次翻譯真的會改用 Google 嗎：開關打開，而且使用者同意使用第三方服務。
 * 送翻譯的地方都用這個；設定頁的開關本身顯示的是使用者的選擇（isKeyFallbackEnabled）。
 *
 * @param {{fallbackOnMissingKey?: boolean, thirdPartyConsent?: string}|null|undefined} setting 全域設定
 * @returns {boolean}
 */
export const isKeyFallbackActive = (setting) =>
  isKeyFallbackEnabled(setting) && hasThirdPartyConsent(setting);
