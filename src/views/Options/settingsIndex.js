/**
 * @file settingsIndex.js
 * @description 設定頁「搜尋設定」的索引：每一筆寫明在哪一頁、標籤的 i18n key、跳過去要標出哪一格。
 * 比對與排序在 searchSettings.js，跳過去之後怎麼標在 SettingFocus.js。
 *
 * 新增、改名、搬動欄位時這裡要跟著改。settingsIndex.pages.test.js 會真的渲染每一頁，
 * 檢查欄位代號還在、旁邊的標籤也對得上，忘了改會被擋下來。
 */

import DarkModeIcon from "@mui/icons-material/DarkMode";
import {
  OPTIONS_API_PATH,
  OPTIONS_FOCUS_PARAM,
  buildApiSettingPath,
} from "../../libs/optionsLink";
import { NAV_GROUPS } from "./Navigator";

/**
 * 一格設定。
 * @param {string} name 欄位的 name，或沒有 name 的地方用的固定錨點（data-setting）
 * @param {string} label 標籤的 i18n key
 * @param {...string} words 同義詞的 i18n key（search_words_*，也可以借用既有的說明文字）
 */
const field = (name, label, ...words) => ({ name, label, words });

// 每一頁的欄位。先後順序就是同分時的先後：越常找的頁、越常找的欄位越前面。
// rareFields 是一般不用改的欄位：打名稱找得到，但排在其他結果後面，不會把常用的擠出清單
// （見 searchSettings.js）。
// parent 是「這一格現在不在畫面上時，改標哪一格」：通常是控制它出不出現的那個選項；
// 連它也不在的話，就標那一頁寫的 parent。
// 「API 設定」的欄位要看選了哪個服務，沒有的時候標出服務清單，讓人先選服務
const PAGE_FIELDS = [
  {
    path: OPTIONS_API_PATH,
    parent: "apiList",
    words: ["search_words_service"],
    fields: [
      field("key", "api_key", "search_words_api_key"),
      field("model", "api_model"),
      field("url", "api_url"),
      field("tone", "translation_style", "search_words_prompt"),
      field("temperature", "api_temperature"),
      field("thinkingMode", "thinking_mode"),
      field("useContext", "use_context", "search_words_context"),
      field("useStream", "use_stream"),
      field("fetchLimit", "fetch_limit"),
      field("fetchInterval", "fetch_interval"),
    ],
    rareFields: [
      field("transAllnow", "trigger_mode"),
      field("rootMargin", "pagescroll_root_margin"),
      field("useBatchFetch", "use_batch_fetch"),
      field("batchInterval", "batch_interval"),
      field("batchSize", "batch_size"),
      field("batchLength", "batch_length"),
      // 開了串流傳輸才有；有的服務連串流傳輸都沒有
      {
        ...field("streamRenderMode", "stream_render_mode"),
        parent: "useStream",
      },
      field("contextSize", "context_size", "search_words_context"),
      field("httpTimeout", "http_timeout"),
      field("maxTokens", "api_max_tokens"),
      field("aiTerms", "ai_terms", "search_words_terms"),
      field("batchPromptSlug", "batch_prompt", "search_words_prompt"),
      field("nobatchPromptSlug", "nobatch_prompt", "search_words_prompt"),
      field("subtitlePromptSlug", "subtitle_prompt", "search_words_prompt"),
      field("dictPromptSlug", "ai_dict_prompt", "search_words_prompt"),
      field("apiName", "api_name", "search_words_service"),
      field("isDisabled", "is_disabled", "search_words_service"),
      field("modelListUrl", "model_list_url"),
      field("customHeader", "custom_header"),
      field("customBody", "custom_body"),
      field("placeholder", "api_placeholder"),
      field("placetag", "api_placetag"),
      field("placetagFormat", "placetag_format"),
    ],
  },
  {
    path: "/",
    fields: [
      field("uiLang", "ui_lang", "search_words_ui_language"),
      field("isHide", "fab_button", "search_words_floating_button"),
      field(
        "fabClickAction",
        "fab_click_action",
        "search_words_floating_button",
        "fab_click_menu"
      ),
      field("blacklist", "translate_blacklist", "search_words_no_translate"),
      field("skipLangs", "skip_langs", "search_words_no_translate"),
      field("shortcuts", "settings_section_shortcuts", "search_words_shortcut"),
      field("backup", "settings_section_backup", "search_words_backup"),
      // 油猴腳本版沒有背景頁，沒有這兩格（見 Setting.js 的 isExt）
      {
        ...field("cacheDays", "cache_days", "search_words_cache"),
        extOnly: true,
      },
      {
        ...field(
          "clearCache",
          "if_clear_cache",
          "search_words_cache",
          "clear_all_cache_now"
        ),
        extOnly: true,
      },
      field("contextMenuType", "context_menus"),
      field("touchModes", "touch_translate_shortcut"),
      field("fallbackOnMissingKey", "key_fallback_switch"),
      field(
        "thirdPartyConsent",
        "third_party_consent_switch",
        "search_words_third_party",
        "settings_section_privacy"
      ),
      field("langDetector", "detected_lang"),
      field("httpTimeout", "http_timeout"),
      field("transInterval", "translate_interval"),
      field("minLength", "min_translate_length"),
      field("maxLength", "max_translate_length"),
      field("newlineLength", "num_of_newline_characters"),
      field("preInit", "if_pre_init"),
      field("logLevel", "log_level"),
      field("orilist", "disabled_orilist"),
    ],
  },
  // 「單字本」要先列這一頁，再列規則設定的「醒目標示收藏詞彙」
  {
    path: "/words",
    words: ["search_words_favorites", "vocabulary_book", "search_words_backup"],
    fields: [],
  },
  {
    path: "/rules",
    fields: [
      field(
        "transOnly",
        "show_only_translations",
        "search_words_hide_original",
        "search_words_bilingual"
      ),
      field("textStyle", "text_style", "search_words_style"),
      field("transOpen", "translate_switch", "search_words_auto_translate"),
      field("apiSlug", "translate_service", "search_words_service"),
      field("toLang", "to_lang", "search_words_target_language"),
      field("fromLang", "from_lang"),
      field("transOrder", "trans_order", "search_words_bilingual"),
      field("transOnlyRevert", "transonly_revert"),
      field("transOnlyRevertDelay", "transonly_revert_delay"),
      field("highlightWords", "highlight_words", "search_words_favorites"),
      field("transTitle", "translate_page_title"),
      field("terms", "terms", "search_words_terms"),
      field("aiTerms", "ai_terms", "search_words_terms"),
      // 全域規則的「比對網址」固定是 *，要填別的網址得在個人規則裡
      field(
        "personalRules",
        "personal_rules",
        "search_words_site_rule",
        "pattern"
      ),
      field("subscribeRules", "subscribe_rules"),
      field("splitParagraph", "split_paragraph"),
      field("splitLength", "split_length"),
      field("autoScan", "auto_scan_page"),
      field("scanAll", "scan_all_nodes"),
      field("hasRichText", "has_rich_text"),
      field("hasShadowroot", "has_shadowroot"),
      field("rootsSelector", "root_selector"),
      field("ignoreSelector", "ignore_selector"),
      field("selector", "target_selector"),
      field("keepSelector", "keep_selector"),
      field("blockSelector", "block_selector"),
      field("transTag", "translation_element_tag"),
      field("termsStyle", "terms_style"),
      field("highlightStyle", "highlight_style"),
      field("textExtStyle", "text_ext_style"),
      field("injectCss", "inject_css"),
    ],
    rareFields: [
      field("selectStyle", "selector_style"),
      field("parentStyle", "selector_parent_style"),
      field("grandStyle", "selector_grand_style"),
    ],
  },
  {
    path: "/styles",
    words: ["search_words_style"],
    fields: [],
  },
  {
    path: "/tranbox",
    words: ["search_words_selection"],
    fields: [
      field("aiDictApiSlug", "ai_dict_api", "search_words_dictionary"),
      field(
        "enDict",
        "english_dict",
        "search_words_dictionary",
        "search_words_pronunciation",
        "default_dict",
        "dict_name_bing",
        "dict_name_youdao"
      ),
      field(
        "aiDictPromptSlug",
        "ai_dict_prompt",
        "search_words_dictionary",
        "search_words_prompt"
      ),
      field("textSize", "tranbox_text_size", "search_words_text_size"),
      field("transOpen", "toggle_selection_translate"),
      field("triggerMode", "trigger_mode", "search_words_selection"),
      field(
        "apiSlugs",
        "translate_service_multiple",
        "search_words_service",
        "search_words_selection"
      ),
      field("toLang", "to_lang", "search_words_target_language"),
      field("toLang2", "to_lang2", "search_words_target_language"),
      field("fromLang", "from_lang"),
      field("singleWordNoTrans", "single_word_no_trans"),
      field("enSug", "english_suggest"),
      field(
        "btnPositionMode",
        "tranbtn_position_mode",
        "search_words_position"
      ),
      field("hideTranBtn", "hide_tran_button"),
      field("followSelection", "follow_selection", "search_words_position"),
      field("hideClickAway", "hide_click_away"),
      field("simpleStyle", "use_simple_style"),
      field("autoHeight", "tranbox_auto_height"),
      field("tranboxInteractMode", "tranbox_interact_mode"),
      field("btnOffsetX", "tranbtn_offset_x", "search_words_position"),
      field("btnOffsetY", "tranbtn_offset_y", "search_words_position"),
      field("boxOffsetX", "tranbox_offset_x", "search_words_position"),
      field("boxOffsetY", "tranbox_offset_y", "search_words_position"),
      // 擴充功能版的這個快速鍵由瀏覽器管理，在「基本設定」（見 Tranbox.js 的 isExt）
      {
        ...field(
          "tranboxShortcut",
          "trigger_tranbox_shortcut",
          "search_words_shortcut"
        ),
        userscriptOnly: true,
      },
      field("blacklist", "blacklist", "search_words_no_translate"),
    ],
  },
  {
    path: "/subtitle",
    words: ["search_words_video", "search_words_subtitle_position"],
    fields: [
      field("enabled", "toggle_subtitle_translate"),
      field("apiSlug", "translate_service", "search_words_service"),
      field("segSlug", "ai_segmentation", "search_words_sentence"),
      // 沒選斷句服務時這一格不在畫面上，改標出控制它的那一格
      {
        ...field("segPromptSlug", "seg_prompt_mode", "search_words_sentence"),
        parent: "segSlug",
      },
      field("aiContextSlug", "ai_enhanced_context", "search_words_context"),
      field(
        "hoverLookupMode",
        "subtitle_hover_lookup",
        "search_words_dictionary"
      ),
      field(
        "isBilingual",
        "is_bilingual_view",
        "search_words_hide_original",
        "search_words_bilingual"
      ),
      field("toLang", "to_lang", "search_words_target_language"),
      field(
        "originTextStyle",
        "origin_styles",
        "search_words_subtitle_text",
        "search_words_text_size",
        "search_words_style",
        "font_color"
      ),
      field(
        "translationTextStyle",
        "translation_styles",
        "search_words_subtitle_text",
        "search_words_text_size",
        "search_words_style",
        "font_color"
      ),
      field(
        "backgroundStyle",
        "background_styles",
        "search_words_subtitle_background",
        "search_words_style",
        "opacity",
        "line_height",
        "padding",
        "text_shadow"
      ),
      field(
        "prevLineShortcut",
        "subtitle_prev_line_shortcut",
        "search_words_shortcut"
      ),
      field(
        "replayLineShortcut",
        "subtitle_replay_line_shortcut",
        "search_words_shortcut"
      ),
      field(
        "nextLineShortcut",
        "subtitle_next_line_shortcut",
        "search_words_shortcut"
      ),
      field("displayOrder", "trans_order"),
      field("blurTranslation", "is_blur_translation"),
      field("showList", "show_subtitle_list"),
      field("skipAd", "is_skip_ad"),
      field(
        "useAlgorithmBreaker",
        "builtin_sentence_break",
        "search_words_sentence"
      ),
      field(
        "longSentenceThreshold",
        "long_sentence_threshold",
        "search_words_sentence"
      ),
      field("chunkLength", "ai_chunk_length"),
      field("preTrans", "pre_trans_seconds"),
      field("throttleTrans", "throttle_trans_interval"),
      field("forceSubtitleRetranslate", "force_subtitle_retranslate"),
      field("showLoadNotification", "subtitle_loading_notification"),
      field("hideSubtitleButton", "hide_subtitle_button"),
      field("subtitleCss", "advanced_css"),
    ],
  },
  {
    path: "/mousehover",
    fields: [
      field("useMouseHover", "use_mousehover_translation"),
      field("mouseHoverKey", "trigger_trans_shortcut", "search_words_shortcut"),
      field(
        "mouseHoverKey2",
        "trigger_trans_shortcut_alt",
        "search_words_shortcut"
      ),
      field("displayMode", "mousehover_display_mode"),
      // 只有選「氣泡」時才有
      {
        ...field(
          "bubbleStyle",
          "mousehover_bubble_style",
          "search_words_style"
        ),
        parent: "displayMode",
      },
      field("blacklist", "blacklist", "search_words_no_translate"),
    ],
  },
  {
    path: "/input",
    fields: [
      field("transOpen", "use_input_box_translation"),
      field("apiSlug", "translate_service", "search_words_service"),
      field("toLang", "to_lang", "search_words_target_language"),
      field("fromLang", "from_lang"),
      field(
        "triggerShortcut",
        "trigger_trans_shortcut",
        "search_words_shortcut"
      ),
      field("triggerCount", "shortcut_press_count", "search_words_shortcut"),
      field("triggerTime", "combo_timeout"),
      field("transSign", "input_trans_start_sign"),
      field("showDot", "show_translation_dot"),
      field("blacklist", "blacklist", "search_words_no_translate"),
    ],
  },
  {
    path: "/prompts",
    words: ["search_words_prompt"],
    fields: [],
  },
  {
    path: "/sync",
    words: ["search_words_sync"],
    fields: [
      field("syncType", "data_sync_type"),
      { ...field("syncUrl", "data_sync_url"), parent: "syncType" },
      { ...field("syncUser", "data_sync_user"), parent: "syncType" },
      field("syncKey", "data_sync_key"),
      field("syncEncryptKey", "data_sync_encrypt_key"),
    ],
  },
  { path: "/playground", fields: [] },
  { path: "/about", fields: [] },
];

// 深色模式的按鈕在頁首、每一頁都有：留在目前這一頁，標出那顆按鈕
const HEADER_ENTRIES = [
  {
    ...field(
      "darkMode",
      "settings_search_color_mode",
      "search_words_dark_mode"
    ),
    everyPage: true,
    placeLabel: "settings_search_every_page",
    Icon: DarkModeIcon,
  },
];

const NAV_ITEM_BY_PATH = new Map(
  NAV_GROUPS.flatMap(({ label: groupLabel, items }) =>
    items.map((item) => [item.url, { ...item, groupLabel }])
  )
);

const fieldEntries = ({ path, parent, words: pageWords }, fields = []) => {
  const { label, Icon } = NAV_ITEM_BY_PATH.get(path);
  return fields.map((item) => ({
    id: `${path}:${item.name}`,
    path,
    // 由近到遠
    parents: [item.parent, parent].filter(Boolean),
    placeLabel: label,
    pageWords,
    Icon,
    ...item,
  }));
};

/**
 * 索引裡的全部項目：每一頁自己一筆，接著是那一頁的欄位；各頁不常用的欄位集中在最後面。
 * placeLabel 是結果下面那行「在哪裡」：欄位寫頁名，頁面本身寫它在側欄的哪一組。
 */
export const SETTING_ENTRIES = [
  ...PAGE_FIELDS.flatMap((page) => {
    const { path, words = [], fields } = page;
    const { label, groupLabel, Icon } = NAV_ITEM_BY_PATH.get(path);
    return [
      { id: path, path, name: "", label, words, placeLabel: groupLabel, Icon },
      ...fieldEntries(page, fields),
    ];
  }),
  ...HEADER_ENTRIES.map((item) => ({
    id: `*:${item.name}`,
    path: "",
    ...item,
  })),
  ...PAGE_FIELDS.flatMap((page) =>
    fieldEntries(page, page.rareFields).map((item) => ({ ...item, rare: true }))
  ),
];

/**
 * 網址要求標出的欄位是不是索引裡有的（只認這裡列的代號，網址裡亂寫的字不會被拿去找畫面上的東西）。
 * @param {string} path 目前在哪一頁
 * @param {string} name 欄位代號
 * @returns {Object|null}
 */
export const findSettingEntry = (path, name) =>
  (name &&
    SETTING_ENTRIES.find(
      (entry) => entry.name === name && (entry.everyPage || entry.path === path)
    )) ||
  null;

/**
 * 選了這一筆要去哪裡。每一段都是寫死的路徑與代號；服務代號只有英數、底線與連字號
 * （optionsLink.js 的 isLinkableApiSlug），不會變成別的網址。
 * @param {Object} entry 索引的項目或搜尋結果
 * @returns {string} 例如 "/tranbox?focus=aiDictApiSlug"
 */
export const settingPath = ({ path, name, apiSlug }) => {
  if (apiSlug) {
    return buildApiSettingPath(apiSlug);
  }
  return name ? `${path}?${OPTIONS_FOCUS_PARAM}=${name}` : path;
};

/**
 * 選了這一筆是不是留在原地、直接標出來：頁首的按鈕，以及人已經在「API 設定」時那一頁的欄位。
 * 後者換了網址就會被當成要離開，跳出「還沒儲存」；其實標的就是正在改的那個服務。
 * @param {Object} entry 索引的項目或搜尋結果
 * @param {string} pathname 目前在哪一頁
 * @returns {boolean}
 */
export const staysOnPage = ({ path, name, everyPage }, pathname) =>
  Boolean(
    everyPage ||
      (name && path === OPTIONS_API_PATH && pathname === OPTIONS_API_PATH)
  );
