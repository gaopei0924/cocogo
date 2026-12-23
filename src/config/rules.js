/**
 * @file rules.js
 * @description 网页翻译规则相关的配置参数。定义匹配选择器、翻译时机、段落切分、生词高亮策略以及兜底和内置的定制网站翻译规则。
 */

import { OPT_TRANS_OPENAI } from "./api";
import { OPT_STYLE_NONE, OPT_STYLE_READING } from "./styles";

// --- 规则模式关键字 ---
export const GLOBAL_KEY = "*"; // 全局匹配键名，表示继承全局设置
export const REMAIN_KEY = "-"; // 保留/排除键名，表示不执行继承
export const SHADOW_KEY = ">>>"; // 用于深度穿透 Shadow DOM 的 CSS 选择器分隔符

export const DEFAULT_COLOR = "#0891B2"; // 默认的生词高亮背景色/波浪线颜色

export const DEFAULT_TRANS_TAG = "font"; // 默认翻译译文所外包的 HTML 标签名
export const DEFAULT_SELECT_STYLE =
  "-webkit-line-clamp: unset; max-height: none; height: auto;"; // 默认放开高度限制的 CSS，防止翻译后因译文变长导致文本截断或溢出

// --- 网页翻译的触发时机常量 ---
export const OPT_TIMING_PAGESCROLL = "mk_pagescroll"; // 智能滚动加载翻译：仅翻译当前视口内的可见段落
export const OPT_TIMING_PAGEOPEN = "mk_pageopen"; // 页面打开时立即翻译：全网页从头到尾一次性自动翻译
export const OPT_TIMING_MOUSEOVER = "mk_mouseover"; // 鼠标悬停翻译：鼠标滑过某个段落时，单独翻译当前段落
export const OPT_TIMING_CONTROL = "mk_ctrlKey"; // Control 键 + 鼠标悬停触发翻译
export const OPT_TIMING_SHIFT = "mk_shiftKey"; // Shift 键 + 鼠标悬停触发翻译
export const OPT_TIMING_ALT = "mk_altKey"; // Alt 键 + 鼠标悬停触发翻译
export const OPT_TIMING_ALL = [
  OPT_TIMING_PAGESCROLL,
  OPT_TIMING_PAGEOPEN,
  OPT_TIMING_MOUSEOVER,
  OPT_TIMING_CONTROL,
  OPT_TIMING_SHIFT,
  OPT_TIMING_ALT,
];

// --- 文本段落切分拆分策略 (避免单个段落过长导致大模型翻译效果差或报错) ---
export const OPT_SPLIT_PARAGRAPH_DISABLE = "split_disable"; // 禁用段落切分
export const OPT_SPLIT_PARAGRAPH_TEXTLENGTH = "split_textlength"; // 仅根据字符长度限制进行强制切分
export const OPT_SPLIT_PARAGRAPH_PUNCTUATION = "split_punctuation"; // 优先根据标点符号（如句号等）进行切分，使句子更完整
export const OPT_SPLIT_PARAGRAPH_ALL = [
  OPT_SPLIT_PARAGRAPH_DISABLE,
  OPT_SPLIT_PARAGRAPH_PUNCTUATION,
  OPT_SPLIT_PARAGRAPH_TEXTLENGTH,
];

// --- 生词本生词高亮高频词的高亮策略 ---
export const OPT_HIGHLIGHT_WORDS_DISABLE = "highlight_disable"; // 不对生词进行高亮
export const OPT_HIGHLIGHT_WORDS_BEFORETRANS = "highlight_beforetrans"; // 在翻译前（即原文中）高亮生词
export const OPT_HIGHLIGHT_WORDS_AFTERTRANS = "highlight_aftertrans"; // 在翻译后（即译文中）高亮生词
export const OPT_HIGHLIGHT_WORDS_ALL = [
  OPT_HIGHLIGHT_WORDS_DISABLE,
  OPT_HIGHLIGHT_WORDS_BEFORETRANS,
  OPT_HIGHLIGHT_WORDS_AFTERTRANS,
];

// 默认的待翻译元素选择器：包含主要的标题、列表、段落及引用块
export const DEFAULT_SELECTOR =
  "h1, h2, h3, h4, h5, h6, li, p, dd, blockquote, figcaption, label, legend";
// 默认被忽略、不参与翻译的选择器：包含按钮、页脚、导航栏、代码块、矢量图以及带“logo”属性的元素
export const DEFAULT_IGNORE_SELECTOR =
  "button, footer, pre, mark, nav, svg, img[src*='.svg'], [class*='logo'] svg, [id*='logo'] svg";
// 默认保留原样、不破坏内部结构的特殊行内元素选择器（如行内代码、公式等）
export const DEFAULT_KEEP_SELECTOR = `code, cite, math, .math, a:has(code)`;

// 网页匹配翻译规则的空对象结构模板（属性全览）
export const DEFAULT_RULE = {
  pattern: "", // 匹配网址的正则/通配符字符串
  enabled: true, // 该条个人/订阅规则是否参与匹配
  selector: "", // 核心待翻译元素 CSS 选择器
  keepSelector: "", // 保留原文的行内元素 CSS 选择器
  blockSelector: "", // 自定义块级元素 CSS 选择器
  terms: "", // 本地化专有名词/术语表字典 (格式：原文=译文)
  aiTerms: "", // 发送给大模型的专有名词/术语表
  apiSlug: GLOBAL_KEY, // 本网页指定的翻译 API 标识名 (继承/覆盖全局)
  fromLang: GLOBAL_KEY, // 网页源语言代码 (继承/覆盖全局)
  toLang: GLOBAL_KEY, // 目标语言代码 (继承/覆盖全局)
  textStyle: GLOBAL_KEY, // 译文样式类型 (继承/覆盖全局)
  transOpen: GLOBAL_KEY, // 是否自动开启翻译 (继承/覆盖全局)
  // bgColor: "", // 译文颜色 (作废)
  // textDiyStyle: "", // 自定义译文样式 (作废)
  textExtStyle: "", // 附加到译文元素上的 CSS 样式字符串
  termsStyle: "", // 匹配到专有名词时的自定义高亮样式
  highlightStyle: "", // 生词本生词的高亮样式
  selectStyle: "", // 改变翻译目标节点本身的 CSS 样式 (如清除行高限制等)
  parentStyle: "", // 改变翻译目标节点父级的 CSS 样式
  grandStyle: "", // 改变翻译目标节点祖父级的 CSS 样式
  injectJs: "", // 页面翻译开始时注入并运行的 JS 脚本
  // injectCss: "", // 注入CSS (作废)
  transOnly: GLOBAL_KEY, // 是否仅显示译文而不显示原文 (单语翻译)
  transOnlyRevert: GLOBAL_KEY, // 仅译文模式下，鼠标悬浮时是否临时恢复显示原文
  transOnlyRevertDelay: GLOBAL_KEY, // 悬浮恢复原文的延迟时间 (秒)
  transOrder: GLOBAL_KEY, // 文本顺序：原文在上 ("original-first") 或 译文在上 ("translation-first")
  // transTiming: GLOBAL_KEY, // 翻译时机/鼠标悬停翻译 (暂时作废)
  transTag: GLOBAL_KEY, // 译文嵌套的 HTML 标签 (如 font, span 等)
  transTitle: GLOBAL_KEY, // 是否翻译网页的 document.title
  // transSelected: GLOBAL_KEY, // 是否启用划词翻译 (移回setting)
  // detectRemote: GLOBAL_KEY, // 是否使用远程语言检测 (移回setting)
  // skipLangs: [], // 不翻译的语言 (移回setting)
  // fixerSelector: "", // 修复函数选择器 (暂时作废)
  // fixerFunc: GLOBAL_KEY, // 修复函数 (暂时作废)
  // 舊版的翻譯開始／結束 Hook 腳本：2026-12 拿掉 Sval 後不再執行，設定頁也不再顯示；
  // 保留欄位讓舊規則的形狀不變（遠端、匯入、執行期更新仍照樣剝除，見 libs/ruleSecurity.js）
  transStartHook: "",
  transEndHook: "",
  // transRemoveHook: "", // 钩子函数 (暂时作废)
  autoScan: GLOBAL_KEY, // 是否启用智能文本节点扫描 (扫描未匹配选择器的裸文本)
  hasRichText: GLOBAL_KEY, // 是否启用富文本(包含嵌套 HTML 标签)翻译而非仅纯文本
  hasShadowroot: GLOBAL_KEY, // 页面是否包含 Shadow DOM，若为 true 会递归穿透扫描
  scanAll: GLOBAL_KEY, // 是否强行扫描页面中的所有节点 (不推荐，性能损耗大)
  rootsSelector: "", // 限制翻译仅在特定的根节点容器内进行
  ignoreSelector: "", // 额外指定不进行翻译的 CSS 屏蔽选择器
  splitParagraph: GLOBAL_KEY, // 拆分长段落的策略
  splitLength: 0, // 段落切分触发字符长度阈值
  highlightWords: GLOBAL_KEY, // 生词高亮的触发时机
};

// 全局兜底规则：当网页没有匹配的特定规则时，采用此默认规则
export const GLOBLA_RULE = {
  pattern: "*", // 匹配任意网址
  enabled: true,
  selector: DEFAULT_SELECTOR, // 默认的翻译元素
  keepSelector: DEFAULT_KEEP_SELECTOR, // 保留不动的行内元素
  blockSelector: "",
  terms: "",
  aiTerms: "",
  apiSlug: OPT_TRANS_OPENAI, // 默认采用 OpenAI（可在设置页随时切换引擎）
  fromLang: "auto", // 默认自动识别原文语言
  toLang: "zh-TW", // 默认翻译为繁体中文（台湾）
  // 程式內的退路：儲存裡沒有規則時用「無」，從沒存過規則的舊使用者不會被默默換樣式。
  // 新安裝的「閱讀（推薦）」另外放在 INSTALL_DEFAULT_RULES，只在安裝時寫進儲存
  textStyle: OPT_STYLE_NONE,
  transOpen: "false", // 默认不自动开始翻译网页 (需要手动点击或快捷键)
  // bgColor: DEFAULT_COLOR, // 译文颜色 (作废)
  // textDiyStyle: DEFAULT_DIY_STYLE, // 自定义译文样式 (作废)
  textExtStyle: "",
  termsStyle: "font-weight: bold;", // 专业术语默认加粗
  highlightStyle: "color: red;", // 高亮生词默认标红
  selectStyle: DEFAULT_SELECT_STYLE,
  parentStyle: "",
  grandStyle: "",
  injectJs: "",
  injectCss: "",
  transOnly: "false", // 默认保留原文，呈现双语对比形式
  transOnlyRevert: "false",
  transOnlyRevertDelay: "0.5",
  // transTiming: OPT_TIMING_PAGESCROLL, // 翻译时机/鼠标悬停翻译 (暂时作废)
  transTag: DEFAULT_TRANS_TAG,
  transTitle: "false", // 默认不自动翻译网页 Tab 标题
  // transSelected: "true", // 是否启用划词翻译 (移回setting)
  // detectRemote: "true", // 是否使用远程语言检测 (移回setting)
  // skipLangs: [], // 不翻译的语言 (移回setting)
  // fixerSelector: "", // 修复函数选择器 (暂时作废)
  // fixerFunc: "-", // 修复函数 (暂时作废)
  transStartHook: "",
  transEndHook: "",
  // transRemoveHook: "", // 钩子函数 (暂时作废)
  autoScan: "true", // 默认自动扫描文本节点，确保漏网之鱼也被翻译
  hasRichText: "true", // 默认进行富文本标签翻译，以保证链接等样式不会在翻译后破损
  hasShadowroot: "false", // 默认不主动穿透 Shadow DOM (因性能开销，仅在特定页面开启)
  scanAll: "false",
  rootsSelector: "body",
  ignoreSelector: DEFAULT_IGNORE_SELECTOR,
  splitParagraph: OPT_SPLIT_PARAGRAPH_DISABLE,
  splitLength: 100,
  highlightWords: OPT_HIGHLIGHT_WORDS_DISABLE,
  transOrder: "original-first", // 文本顺序：原文在上 ("original-first") 或 译文在上 ("translation-first")
};

// 预设规则列表：儲存裡沒有規則時的退路（getRulesWithDefault、useRules 的預設值）
export const DEFAULT_RULES = [GLOBLA_RULE];

// 新安裝時寫進儲存的規則：只有這份把全域樣式設成「閱讀（推薦）」。
// 由擴充功能的安裝事件（tryInitDefaultData）與油猴腳本的第一次執行（tryInitFirstRunRules）寫入
export const INSTALL_DEFAULT_RULES = [
  { ...GLOBLA_RULE, textStyle: OPT_STYLE_READING },
];

// REVIEW: 针对特定高频复杂网页做特殊定制的内置规则映射表。
// 这些预置规则解决了各大平台（如维基百科、黑客新闻、X/Twitter、YouTube直播、GitHub）由于动态加载、复杂的 CSS 结构、大量的干扰元素所导致的翻译错位或不完整问题。
const RULES_MAP = {
  // "www.google.com/search": {
  //   rootsSelector: `#rcnt`,
  // },
  "en.wikipedia.org": {
    ignoreSelector: `.button, code, footer, form, mark, pre, .mwe-math-element, .mw-editsection`,
  },
  "news.ycombinator.com": {
    selector: `p, .titleline, .commtext, .hn-item-title, .hn-comment-text, .hn-story-title`,
    keepSelector: `code, img, svg, pre, .sitebit`,
    ignoreSelector: `button, code, footer, form, header, mark, nav, pre, .reply`,
    autoScan: `false`,
  },
  "twitter.com, https://x.com": {
    selector: `[data-testid='tweetText'], [data-testid='twitter-article-title'], [data-testid='UserDescription'], .public-DraftStyleDefault-block, span.text-body, div.css-175oi2r.r-3pj75a div.css-175oi2r>span, div.css-175oi2r.r-3pj75a li>span, div.r-1s2bzr4>div.r-16dba41, div.r-16y2uox>div.r-1jeg54m`,
    keepSelector: `img, svg, a, span:has(a), div:has(a)`,
    ignoreSelector: `[data-testid='videoPlayer'], [data-testid^='tweetTextarea']`,
    autoScan: `false`,
    selectStyle: `-webkit-line-clamp: unset; max-height: none; height: auto;`,
  },
  "www.youtube.com/live_chat": {
    rootsSelector: `div#items`,
    selector: `span.yt-live-chat-text-message-renderer`,
    autoScan: `false`,
  },
  "www.youtube.com": {
    rootsSelector: `ytd-page-manager`,
    ignoreSelector: `aside, button, footer, form, header, pre, mark, nav, #player, #container, .caption-window, .ytp-settings-menu, #kiss-youtube-subtitle-list-container`,
    selectStyle: `-webkit-line-clamp: unset; max-height: none; height: auto;`,
    parentStyle: `-webkit-line-clamp: unset; max-height: none; height: auto;`,
    grandStyle: `-webkit-line-clamp: unset; max-height: none; height: auto;`,
  },
  "web.telegram.org": {
    autoScan: `false`,
    selector: ".text-content, .embedded-text-wrapper",
    rootsSelector: ".Transition",
  },
  "github.com": {
    autoScan: `false`,
    selector: `h1, h2, h3, h4, h5, h6, .markdown-body li, p, dd, blockquote, figcaption, label, legend, .user-profile-bio>div, [data-testid="results-list"] .search-match, .Subhead-description, [class^="prc-SelectPanel-Subtitle-"], [class^="prc-ActionList-ItemLabel-"], [role="dialog"] .overflow-auto, .h4, .repos-list-description, .discussion-title, [class*="PinnedIssue-module__Link"] span, .js-wiki-sidebar-page-container :is(.Truncate-text, .Link--primary)`,
    ignoreSelector: `button, p.pinned-item-desc+p`,
  },
};

// Cocogo 自己加的內建規則：上游與遠端訂閱檔（cocogo-rules）都沒有。
// 只有這一組會在讀取預設訂閱源時由 libs/subRules.js 的 withBuiltinRules 補進去；
// 上面 RULES_MAP 的上游規則遠端都有，補本機副本只會讓遠端刪掉或改名的規則又跑回來。
const COCOGO_ONLY_RULES_MAP = {
  // === Kobo 網頁閱讀器（readnow.kobo.com）===
  // 書的內文在閱讀器外殼裡的章節 iframe，iframe 的網址是 blob:（見下面的查證紀錄）。
  // 章節 frame 比對規則時改用嵌入它的頁面網址（見 libs/frameHref.js），
  // 所以這條規則會同時套到外殼與每一章的內文。
  // 必須排在下面的 *.kobo.com 規則前面：findMatchingRule 取第一條比對到的規則。
  // 不固定 selector、不關 autoScan：沿用全域的自動掃描，章節裡用 div 排的段落、
  //   包在 <header> 裡的章節標題才不會漏翻（下面那條 POC 規則只翻固定標籤，並忽略 header）。
  // ignoreSelector 用 + 追加，保留全域忽略清單；#root 是閱讀器外殼的根節點，忽略後只翻章節內文。
  // apiSlug / toLang / transOpen 未列出 → 繼承全域；選用 ON / OFF 訂閱源時 transOpen 會被設成 "true" / "false"。
  // 查證紀錄（2026-11-19）：沒有登入、沒有開書，只讀 https://readnow.kobo.com/ 的外殼頁面
  //   與它載入的 JS／CSS（頁面標題「Kobo Reader v1.16.2」）。
  //   - <body> 底下是 div#root 與 div#splash-screen，外殼掛在 #root 底下。
  //   - 每一章是 .ReadingOrderView 裡的 div.ReadingItem，內含一個
  //     sandbox="allow-same-origin allow-scripts"、scrolling="no" 的 iframe（與外殼同源），
  //     iframe 上有 data-chapterURL 屬性。
  //   - 章節不是 srcdoc：閱讀器先放進空的 iframe，再設定 src。內容經閱讀器處理過（解密、轉換）時
  //     包成 Blob，src 是 blob: 網址；程式也留了直接拿章節網址當 src 的路徑。
  //     Blob 的型別用書裡登記的型別，沒有才用 text/html；EPUB 內文是 application/xhtml+xml，
  //     所以章節很可能是 XML 文件（tagName 小寫、innerHTML 走 XML 解析，見 libs/xmlDocument.js）。
  //   - 程式裡有處理 span.koboSpan（Kobo 書籍每一句外面的定位標記，見 Translator.MARKER_SELECTOR）。
  //   - 分頁用 CSS 多欄：body 定高定寬加 column-width，內容往右排成一欄一欄。章節內容載入後量頁數
  //     （內容的右邊界除以頁寬，連高度 0 的區塊也算），再把 .ReadingItem 與 iframe 的寬度定成
  //     「頁數 x 頁寬」。iframe 不能捲動，之後才變長的內容（例如插入的譯文）超出這個寬度就看不到。
  //     垂直捲動模式是同一套做法，只是定的是高度。
  //   - 重新排版（relayout）會把已經載入的章節原地重量一次，不重新載入，譯文還在。會重新排版的時機：
  //     改字級、字型、行距、字距、邊界、版面設定，或閱讀器容器的大小改變。主程式裡沒有監看章節內容的
  //     MutationObserver／ResizeObserver，內容自己變長不會觸發。
  //   之前照第三方資料（castreader.com 的說明頁）寫成 srcdoc iframe，v1.16.2 載入章節的主程式裡沒有
  //   srcdoc。GitHub rudolfolah/kobo-reader-extension 用的 `.ReadingItem iframe[data-chapterurl]`
  //   則和程式對得上。
  // 再查證（2026-11-30，頁面標題變成「Kobo Reader v1.17.0」，一樣沒有登入、沒有開書）：
  //   - 上面的結構沒變：章節 iframe 仍是 sandbox="allow-same-origin allow-scripts"，無障礙模式以外都設
  //     scrolling="no"；多欄樣式是 body 定寬加 column-width，column-gap 是兩倍邊界，所以
  //     column-width + column-gap 就是頁寬。量頁數取 body 內容範圍每個方塊的右邊界減掉 body 左緣。
  //   - 頂層視窗的 resize 會重新排版，尺寸沒變也一樣：100ms 防抖後送出 app/windowResize，EPub 元件更新
  //     size 狀態，副作用呼叫 updatePageSpread → forceSinglePageMode → bookView.relayout()，
  //     200ms 後每個已載入的章節重設樣式、重新量頁數（已載入的不會重新載入），再跳回原本的閱讀位置。
  //     垂直捲動模式例外：forceSinglePageMode 直接拒絕，尺寸沒變就不會重排。
  //   所以譯文把章節撐長（或關掉翻譯讓它變短）之後，由章節 frame 對外殼送 resize 請它重排
  //   （libs/hostRelayout.js，網站名單是下面的 HOST_RELAYOUT_ORIGINS）。
  // 用真書看過（2026-12，最後一次是 12-16 的 v1.17.1）：章節內文會翻；開著「隱藏原文」翻頁時下一頁已經翻好，
  //   從目錄跳過去標題也在畫面上；標題中間夾著空錨點時整句翻。
  // v1.17.1 的程式另外查到兩件事（2026-12-19，一樣沒有登入、沒有開書；字級 12-16 在真書上量過）：
  //   - 每一章都加上 body *:not([class^="mjx-"]) { font-size: 1rem; }，和 body 不一樣大的元素再用行內樣式寫明字級。
  //     所以 Cocogo 加進章節的元素也要自己寫（見 libs/translator.js 的 #fontSizeStyle）。
  //   - 焦點不在輸入欄位時，外殼在 <html> 的冒泡階段攔下每一次 Esc（停止冒泡加 preventDefault），
  //     document 收不到（見 hooks/useTranboxShortcuts.js 的 useEscapeToClose）。
  // ⚠️ 真書上還沒確認：很長的一章一路翻到最後一頁、重新排版時畫面會不會閃、劃線有沒有跑掉。
  //   e2e 第 10 組在照程式重寫的仿製排版上只確認得到第一項（一路翻到最後一頁）。
  //   若章節文件裡也有 id="root" 的元素，內文會被整段忽略。
  "https://readnow.kobo.com/": {
    keepSelector: `code, cite, a:has(code)`,
    ignoreSelector: `+#root, +[role='navigation'], +[role='toolbar'], +[aria-hidden='true']`,
  },
  // === Kobo 电子书 Web Reader ===
  // 让 Kobo 网页阅读器（kobo.com 登入后在线阅读）的原文书内文逐段双语翻译。
  // apiSlug / toLang 未列出 → 继承全局（OpenAI + zh-TW）。
  // 選用 ON / OFF 訂閱源時，transOpen 會跟著被設成 "true" / "false"。
  // pattern 只比對 Kobo 自己的網域：isMatch 是子字串比對（兩端自動補 *），寫成裸的 "kobo.com"
  //   連 google.com/search?q=kobo.com 這種只是提到 kobo.com 的網址都會套到這條規則。
  //   注意 * 仍會跨過斜線，網址參數裡帶完整的 https://www.kobo.com/ 時還是會比對成功。
  // ignoreSelector 用 + 追加（補丁模式），保留全域的忽略清單（pre、mark、svg 等）。
  // TODO(POC): selector / pattern 为暂定值，待用真书按 F12 确认后收窄；
  //   确认阅读器专属网址后，把 pattern 收窄到该路径，并将 transOpen 设为 "true" 以进书自动翻译。
  //   在那之前，商店、說明中心等 *.kobo.com 頁面也會套用這條規則。
  "https://*.kobo.com/, https://kobo.com/, https://read.kobobooks.com/": {
    selector: `p, h1, h2, h3, h4, h5, h6, blockquote, li, figcaption`,
    keepSelector: `code, cite, a:has(code)`,
    ignoreSelector: `+button, +nav, +header, +footer, +[role='navigation'], +[role='toolbar'], +[aria-hidden='true']`,
    autoScan: `false`,
    hasShadowroot: `true`,
    selectStyle: `-webkit-line-clamp: unset; max-height: none; height: auto;`,
  },
  // === 英文以外各語言的維基百科 ===
  // 上游與遠端訂閱檔只有 en.wikipedia.org 一條規則，其他語言版沒有規則、沿用全域的忽略清單，
  // 清單裡有 nav；維基百科（Vector 2022 外觀）的側欄目錄整個包在 <nav id="mw-panel-toc"> 裡，
  // 所以日文、德文、法文版的目錄一個字都不翻，英文版卻會翻。
  // ignoreSelector 和英文版那條一模一樣（不帶 +/-，整份取代全域清單），各語言版的行為就和英文版相同。
  // 排在最後，而且 Cocogo 規則是補在遠端規則後面：en.wikipedia.org 仍先比對到遠端那一條。
  // 選用 ON / OFF 訂閱源時 transOpen 會跟著被設成 "true" / "false"，和遠端檔案對英文版的做法一樣。
  // isMatch 是子字串比對：手機版（xx.m.wikipedia.org）與網址裡帶完整維基網址的頁面也會套到這條。
  "https://*.wikipedia.org/": {
    ignoreSelector: `.button, code, footer, form, mark, pre, .mwe-math-element, .mw-editsection`,
  },
};

/**
 * 把規則映射表轉成規則陣列（pattern 放進每條規則）。
 * @param {Object<string, Object>} rulesMap pattern → 規則欄位
 * @returns {Array<Object>} 新的規則陣列
 */
const toRuleList = (rulesMap) =>
  Object.entries(rulesMap).map(([pattern, rule]) => ({
    // ...DEFAULT_RULE,
    ...rule,
    pattern,
  }));

// 遠端訂閱檔沒有的 Cocogo 規則，是三個預設訂閱源（REACT_APP_RULESURL / _ON / _OFF）的退路層：
//   快取只存遠端下載的原始資料；讀取預設訂閱源時，libs/subRules.js 的 withBuiltinRules
//   才把這裡的規則補在遠端規則後面，同 pattern 以遠端為準。使用者自己加的訂閱源不補。
//   這裡的先後順序會被保留（比較專門的排前面），就算清單裡原本只有後面那一條也一樣。
export const COCOGO_ONLY_RULES = toRuleList(COCOGO_ONLY_RULES_MAP);

// 全部內建規則（上游規則 + Cocogo 規則）：安裝時寫進基本版訂閱的快取初值，
// 建置時也輸出成 kiss-translator-rules.json（見 src/rules.js）。
// 上游規則的 pattern 遠端都有，第一次同步後就以遠端為準，改這裡不會生效。
export const BUILTIN_RULES = [...toRuleList(RULES_MAP), ...COCOGO_ONLY_RULES];

// 章節 iframe 被譯文撐長（或縮短）之後，要請閱讀器重新排版的網站來源（見 libs/hostRelayout.js）。
// 只列查證過「對頂層視窗送 resize 就會重新量頁數」的閱讀器（查證紀錄在上面的 Kobo 規則）。
// 比對的是嵌入章節 iframe 的頁面來源，完全相同才算，不走規則的萬用字元比對。
export const HOST_RELAYOUT_ORIGINS = ["https://readnow.kobo.com"];
