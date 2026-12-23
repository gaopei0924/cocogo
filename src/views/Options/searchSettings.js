/**
 * @file searchSettings.js
 * @description 設定頁「搜尋設定」的比對與排序。索引（有哪些設定、在哪一頁）在 settingsIndex.js。
 */

import { I18N, OPT_ADDABLE_TRANS_TYPES } from "../../config";
import { OPTIONS_API_PATH, isLinkableApiSlug } from "../../libs/optionsLink";
import { SETTING_ENTRIES } from "./settingsIndex";

// 一次最多列幾筆：多了要捲動，不如再多打一個字
export const MAX_SEARCH_RESULTS = 8;

// 打「AI」「Google」這類字時，符合的服務名稱很多，不能把設定擠出清單
const MAX_SERVICE_RESULTS = 3;

// 使用者會這樣打，但介面文字不用的說法（繁中的用字見 config/i18n.zhTW.test.js、i18n.wording.test.js），
// 以及不分語言的品牌名稱。只拿來比對，不會顯示。用標籤的 key 的，是那一格以前的名稱
const EXTRA_WORDS = {
  search_words_service: [
    ...OPT_ADDABLE_TRANS_TYPES,
    "ChatGPT",
    "Anthropic",
    "Azure",
    "Cloudflare",
    "LLM",
    "微軟翻譯",
    "谷歌翻譯",
    "翻譯引擎",
  ],
  search_words_shortcut: ["快捷鍵", "捷徑"],
  search_words_cache: ["緩存"],
  search_words_api_key: ["密鑰"],
  search_words_hide_original: [
    "只顯示譯文",
    "僅顯示譯文",
    "純譯文",
    "只要中文",
    "不要英文",
    "隱藏英文",
  ],
  search_words_selection: ["劃詞", "選字翻譯"],
  search_words_ui_language: ["界面語言"],
  search_words_text_size: ["字號"],
  search_words_dark_mode: ["暗黑模式"],
  dict_name_bing: ["必应", "必應"],
  is_disabled: ["停用服務", "停用翻譯服務", "禁用服务", "禁用翻译服务"],
  auto_scan_page: [
    "自動掃描頁面",
    "自动扫描页面",
    "auto scan page",
    "ページを自動スキャン",
    "페이지 자동 스캔",
  ],
  has_rich_text: [
    "保留富文字",
    "富文字",
    "保留富文本",
    "富文本",
    "rich text",
    "リッチテキスト",
    "리치 텍스트",
  ],
};

/**
 * 比對用的形式：全形轉半形、不分大小寫，去掉空白與標點。
 * 「ＡＩ 字典」和「ai字典」、「font size」和「Font-size」都算一樣。
 * @param {*} text
 * @returns {string}
 */
export const foldText = (text) =>
  String(text ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, "");

// 括號裡是補充說明（「（可多選）」「（1–100）」「（Google 翻譯備援、字典……）」），不算名稱
const labelName = (label) => {
  const name = String(label || "").replace(/\s*[（(].*$/u, "");
  return name || String(label || "");
};

const splitWords = (text) => String(text || "").split(/[,、，]/u);

const textsInAllLanguages = (key) => Object.values(I18N[key] || {});

const unique = (list) => [...new Set(list.filter(Boolean))];

// 拆成兩段比對時用的文字（見 rankHalves）。不含英文：英文會打空白，用不到；
// 也免得「LINE翻譯」拿英文說法裡的 line 去配頁名的「翻譯」
const textsWithoutEnglish = (key) =>
  Object.entries(I18N[key] || {})
    .filter(([lang]) => lang !== "en")
    .map(([, text]) => text);

const buildHalves = ({ label, words, placeLabel, pageWords = [] }) => {
  const foldWords = (keys) =>
    keys
      .flatMap((key) => [
        ...textsWithoutEnglish(key).flatMap(splitWords),
        ...(EXTRA_WORDS[key] || []),
      ])
      .map(foldText);
  const names = textsWithoutEnglish(label).map(labelName).map(foldText);
  const places = textsWithoutEnglish(placeLabel).map(foldText);
  return {
    names: unique(names),
    own: unique([...names, ...foldWords(words), ...places]),
    page: unique(foldWords(pageWords)),
  };
};

// 每一筆要比對的文字。各種語言都收：介面是繁中時打簡體、英文也找得到
const buildSearchable = (entry, i18n) => {
  const label = i18n(entry.label);
  return {
    ...entry,
    title: label,
    place: i18n(entry.placeLabel),
    foldedName: foldText(labelName(label)),
    foldedWords: unique(
      [
        ...textsInAllLanguages(entry.label).flatMap((text) => [
          labelName(text),
          text,
        ]),
        ...(EXTRA_WORDS[entry.label] || []),
        ...entry.words.flatMap((key) => [
          ...textsInAllLanguages(key).flatMap(splitWords),
          ...(EXTRA_WORDS[key] || []),
        ]),
      ].map(foldText)
    ),
    foldedPlaces: unique(textsInAllLanguages(entry.placeLabel).map(foldText)),
    halves: buildHalves(entry),
  };
};

const API_PAGE = SETTING_ENTRIES.find(({ id }) => id === OPTIONS_API_PATH);

const buildServiceSearchable = (api, i18n) => {
  const name = api.apiName || api.apiSlug;
  return {
    id: `api:${api.apiSlug}`,
    path: OPTIONS_API_PATH,
    apiSlug: api.apiSlug,
    name: "",
    title: api.isDisabled
      ? i18n("api_option_disabled").replace("{name}", () => name)
      : name,
    place: i18n(API_PAGE.label),
    Icon: API_PAGE.Icon,
    foldedName: foldText(name),
    foldedWords: unique([foldText(api.apiType)]),
    foldedPlaces: [],
  };
};

// 分數越小越前面：標籤開頭相同＞標籤包含＞同義詞＞頁名＞分開的每個詞都有＞拆成兩段都有
const RANK_LABEL_START = 0;
const RANK_LABEL_INCLUDES = 1;
const RANK_WORD = 2;
const RANK_PLACE = 3;
const RANK_EVERY_PART = 4;
const RANK_HALVES = 5;

// 再長就是一句話了，不拆（見 isMentioned）
const MAX_SPLIT_LENGTH = 20;

const LATIN_OR_DIGIT = /[\p{Script=Latin}\d]/u;

// 中文、日文不打空白：「字幕大小」是在找「字幕翻譯」那一頁的「字型大小」，整串找不到。
// 把它拆成前後兩段（中間的「的」「の」不算），一段至少兩個字，不從英文單字中間切開
const splitInTwo = (query) => {
  const chars = [...query];
  const pairs = [];
  if (chars.length > MAX_SPLIT_LENGTH) return pairs;
  for (let at = 2; at < chars.length; at += 1) {
    const last = chars
      .slice(at)
      .join("")
      .replace(/^[的の]/u, "");
    const isInWord = [chars[at - 1], chars[at]].every((char) =>
      LATIN_OR_DIGIT.test(char)
    );
    if (last.length >= 2 && !isInWord) {
      pairs.push([chars.slice(0, at).join(""), last]);
    }
  }
  return pairs;
};

// 後面那一段才是要找的東西（「字幕」的「大小」），名稱裡就有它的排前面；這時前面那一段也可以是
// 那一頁的說法（「OpenAI模型」）。名稱裡沒有的，兩段都要是這一筆自己的
const rankHalves = ({ names, own, page }, pairs) => {
  const has = (texts, part) => texts.some((text) => text.includes(part));
  const best = [
    ([first, last]) => has(names, last) && has(own, first),
    ([first, last]) => has(names, last) && has(page, first),
    ([first, last]) => has(own, last) && has(own, first),
  ].findIndex((matches) => pairs.some(matches));
  return best < 0 ? -1 : RANK_HALVES + best;
};

const rankText = (item, query, parts, pairs) => {
  const { foldedName, foldedWords, foldedPlaces } = item;
  if (foldedName.startsWith(query)) return RANK_LABEL_START;
  // 整個就是常見說法（「黑名單」之於「停用翻譯名單」）和標籤裡有這個字一樣準
  if (foldedName.includes(query) || foldedWords.includes(query)) {
    return RANK_LABEL_INCLUDES;
  }
  if (foldedWords.some((word) => word.includes(query))) return RANK_WORD;
  if (foldedPlaces.some((place) => place.includes(query))) return RANK_PLACE;
  if (parts.length > 1) {
    const haystack = [foldedName, ...foldedWords, ...foldedPlaces];
    if (parts.every((part) => haystack.some((text) => text.includes(part)))) {
      return RANK_EVERY_PART;
    }
  }
  return item.halves ? rankHalves(item.halves, pairs) : -1;
};

// 一般不用改的欄位（settingsIndex.js 的 rareFields）排在其他結果後面；打出完整的名稱就是在找它
const RANK_RARE = 10;

const rank = (item, query, parts, pairs) => {
  const score = rankText(item, query, parts, pairs);
  return item.rare && score >= 0 && item.foldedName !== query
    ? score + RANK_RARE
    : score;
};

// 要對設定做什麼（「關閉字幕翻譯」「新增提示詞」）不算線索，要找的是那個東西
const ACTIONS = [
  ..."開啟、打開、啟用、關閉、關掉、停用、取消、不要、新增、加入、刪除、移除、更改、更換、修改、調整".split(
    "、"
  ),
  ..."开启、打开、启用、关闭、关掉、禁用、添加、删除、更换、调整".split("、"),
  ..."turn on,turn off,enable,disable,add,delete,remove,change,edit".split(","),
  ..."有効、無効、オン、オフ、追加、削除、変更".split("、"),
  ..."켜기,끄기,활성화,비활성화,추가,삭제,변경".split(","),
];

// 打成一句話時（「怎麼把字體大小調大」）：句子裡有某一筆的名稱或常見說法就算。
// 太短的詞（中文一個字、英文三個字母以內）到處都有，不拿來比；「API 設定」裡有一格就叫「停用」，也不算
const ACTION_NAMES = new Set(ACTIONS.map(foldText));
const isTelling = (word) =>
  !ACTION_NAMES.has(word.replace(/に?する$/u, "")) &&
  (/[^\p{Script=Latin}\d]/u.test(word) ? word.length >= 2 : word.length >= 4);

const isMentioned = ({ foldedName, foldedWords }, query) =>
  [foldedName, ...foldedWords].some(
    (word) => isTelling(word) && query.includes(word)
  );

// 「字幕設定」「subtitle settings」要找的是「字幕」：這裡每一筆都是設定，「設定」不算線索。
// 剩下的太短就照原樣找（「AI 設定」）
const SETTING_WORD =
  /^\s*(?:設定|设置|설정|settings?\s)|(?:[的の]?(?:設定|设置)|설정|\ssettings?)\s*$/iu;

// 「關閉字幕翻譯」「浮動按鈕關閉」「字幕をオフにする」要找的是字幕翻譯、浮動按鈕；
// 「模型名稱」要找的就是「模型」。英文要是完整的一個字（address 不是 add）
const ANY_ACTION = `(?<!\\p{Script=Latin})(?:${ACTIONS.join("|")})(?!\\p{Script=Latin})`;
const ACTION_WORD = new RegExp(
  `^\\s*${ANY_ACTION}|を?${ANY_ACTION}(?:に?する)?\\s*$|(?:名稱|名称|の?名前|\\snames?|\\s이름)\\s*$`,
  "iu"
);

const drop = (pattern, query) => {
  const rest = query.replace(pattern, "");
  return isTelling(foldText(rest)) ? rest : query;
};

/**
 * 建立搜尋函式。要比對的文字只跟介面語言、執行環境與服務清單有關：第一次搜尋時才準備，
 * 之後重複使用（打開設定頁但沒有搜尋的人不必等它；呼叫端用 useMemo 留著，不必每打一個字重來）。
 *
 * @param {Object} options
 * @param {(key: string) => string} options.i18n 介面文字
 * @param {boolean} options.isExt 是不是擴充功能版（油猴腳本版的欄位不同）
 * @param {Array<Object>} [options.transApis] 設定裡的翻譯服務：打服務名稱可以直接跳到它的設定
 * @returns {(query: string, options?: {guess?: boolean}) => Array<Object>} guess：都沒有符合時，
 *   要不要改找句子裡提到的說法（預設要）
 */
export const createSettingsSearch = ({ i18n, isExt, transApis }) => {
  let searchable = null;
  const load = () => ({
    settings: SETTING_ENTRIES.filter(({ extOnly, userscriptOnly }) =>
      isExt ? !userscriptOnly : !extOnly
    ).map((entry) => buildSearchable(entry, i18n)),
    services: (Array.isArray(transApis) ? transApis : [])
      .filter((api) => isLinkableApiSlug(api?.apiSlug))
      .map((api) => buildServiceSearchable(api, i18n)),
  });

  return (query, { guess = true } = {}) => {
    let text = String(query ?? "");
    if (!foldText(text)) {
      return [];
    }
    searchable = searchable || load();
    const { settings, services } = searchable;
    // sort 是穩定排序：同分的維持索引裡的先後
    const byScore = (a, b) => a.score - b.score;
    const find = (folded, parts, pairs = []) => {
      const ranked = (items) =>
        items
          .map((item) => ({ item, score: rank(item, folded, parts, pairs) }))
          .filter(({ score }) => score >= 0);
      return [
        ...ranked(settings),
        ...ranked(services).sort(byScore).slice(0, MAX_SERVICE_RESULTS),
      ]
        .sort(byScore)
        .map(({ item }) => item);
    };

    // 「API 設定」是頁名，整串就找得到，照原樣找
    if (find(foldText(text), []).length === 0) {
      text = drop(SETTING_WORD, text);
    }
    const splitParts = (words) =>
      words.split(/\s+/u).map(foldText).filter(Boolean);
    const folded = foldText(text);

    let found = find(folded, splitParts(text));
    if (found.length === 0) {
      const thing = drop(ACTION_WORD, text);
      found = find(foldText(thing), splitParts(thing), [
        ...splitInTwo(folded),
        ...splitInTwo(foldText(thing)),
      ]);
    }
    if (found.length === 0 && guess) {
      found = settings.filter((item) => isMentioned(item, folded));
    }
    return found.slice(0, MAX_SEARCH_RESULTS);
  };
};

/**
 * 標題裡符合查詢的那一段，畫面上加粗用；靠同義詞找到的沒有對應的字，回傳 null。
 * @param {string} title
 * @param {string} query
 * @returns {[number, number]|null} 起點與終點（字串索引）
 */
export const matchRange = (title, query) => {
  const folded = foldText(query);
  if (!folded) {
    return null;
  }
  // 逐字轉換並記下每個字對到標題的哪裡：全形轉半形、去掉空白之後長度會變
  let text = "";
  const starts = [];
  const ends = [];
  let index = 0;
  for (const char of String(title)) {
    const part = foldText(char);
    for (let i = 0; i < part.length; i += 1) {
      starts.push(index);
      ends.push(index + char.length);
    }
    text += part;
    index += char.length;
  }
  const from = text.indexOf(folded);
  return from < 0 ? null : [starts[from], ends[from + folded.length - 1]];
};
