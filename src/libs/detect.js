/**
 * @file detect.js
 * @description 语言检测服务模块。整合了本地浏览器端检测与远程 API 检测服务（百度、浏览器内置 AI），为划词和整页翻译提供基础语言代码匹配。
 * 微軟、騰訊偵測已失效並移除，Google 線上偵測（文字放在網址參數）2026-12 也拿掉；
 * 舊設定存了這些值時，讀取時改成只用瀏覽器內建的偵測（見 normalizeLangDetector）。
 */

import {
  OPT_TRANS_BAIDU,
  OPT_LANGS_TO_CODE,
  OPT_LANGS_MAP,
  OPT_TRANS_BUILTINAI,
  OPT_LANGDETECTOR_MAP,
  normalizeLangDetector,
} from "../config";
import { browser } from "./browser";
import { apiBaiduLangdetect, apiBuiltinAIDetect } from "../apis";
import { kissLog } from "./log";

// 各个平台的语言检测函数映射表
const langdetectFns = {
  [OPT_TRANS_BAIDU]: apiBaiduLangdetect,
  [OPT_TRANS_BUILTINAI]: apiBuiltinAIDetect,
};

// 假名：平假名、片假名（含半形與擴充）。不算「・」「ー」（中文的外國人名、擬聲詞也會用）
// 和濁點這類符號，才不會把中文句子裡的標點當成日文的證據
const KANA_REGEX =
  /[\u3041-\u3096\u30a1-\u30fa\u31f0-\u31ff\uff66-\uff6f\uff71-\uff9d]/g;
// 漢字（含相容表意文字）
const HAN_REGEX = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/g;
// 假名要多到什麼程度才算「看得出是日文」：至少兩個，而且占假名加漢字的一成五以上。
// 繁體中文的店名、標題常夾一個「の」，不能因此整句送去翻譯
const KANA_MIN_COUNT = 2;
const KANA_MIN_RATIO = 0.15;
// 連在一起的一串假名（中間的「・」「ー」算同一串）。沒有標示語言的頁面還要看假名分成幾串：
// 日文句子的助詞、語尾把假名拆成好幾段（「東京都の歴史を見る」）；中文標題裡夾的日文作品名、
// 品牌名只有一串（「ドラえもん 大雄的新恐龍」「ウマ娘 新角色」），不能因此整句當成日文
const KANA_RUN_REGEX =
  /[\u3041-\u3096\u30a1-\u30fc\u31f0-\u31ff\uff66-\uff9d]+/g;
const KANA_MIN_RUNS = 2;
// 頁面標示日文時，完全沒有假名的短詞最多幾個漢字還當成日文
// （「歴史」「第一章」「東京都千代田区」）。
// 再長的多半真的是中文（標錯語言的中文網頁、日文書裡引用的漢文），照偵測結果處理
const JA_SHORT_HAN_MAX = 20;

/**
 * 偵測結果是中文時，用文字裡的假名與頁面標示的語言再確認一次，回傳修正後的語言代碼。
 *
 * 瀏覽器的偵測對短文字不可靠：只有漢字的日文短詞（「歴史」「概要」）一律被猜成中文，
 * 譯文語言是中文時整段就被當成「已經是中文」跳過。改判只有一個方向（中文 → 日文），
 * 而且寧可保守：頁面標示中文或日文以外的語言（很多中文網站的範本寫著 lang="en"）時完全不動，
 * 中文網頁不會因此把中文送去翻成中文。
 *
 * @param {string} text 偵測的文字
 * @param {string} deLang 原本的偵測結果
 * @param {string} hintLang 段落所在位置標示的語言（lang / xml:lang），不知道時是空字串
 * @returns {string} "ja" 或原本的結果
 */
const refineChineseGuess = (text, deLang, hintLang) => {
  if (!deLang.startsWith("zh") || typeof text !== "string") return deLang;

  const hint = String(hintLang || "")
    .trim()
    .toLowerCase()
    .split(/[-_]/)[0];
  if (hint === "zh") return deLang;

  const kana = text.match(KANA_REGEX)?.length || 0;
  const han = text.match(HAN_REGEX)?.length || 0;

  // 頁面標示日文：有假名就是日文，只有漢字的短詞也當成日文
  if (hint === "ja") {
    return kana > 0 || (han > 0 && han <= JA_SHORT_HAN_MAX) ? "ja" : deLang;
  }

  // 標示了其他語言：照偵測結果
  if (hint) return deLang;

  // 沒有標示：假名要明顯是日文句子才改判。夠多、占得夠重，而且分成好幾串（一串「の」不算）
  const kanaRuns = (text.match(KANA_RUN_REGEX) || []).filter(
    (run) => run !== "の" && /[^\u30fb\u30fc\uff70]/.test(run)
  ).length;
  if (
    kana >= KANA_MIN_COUNT &&
    kana / (kana + han) >= KANA_MIN_RATIO &&
    kanaRuns >= KANA_MIN_RUNS
  ) {
    return "ja";
  }

  return deLang;
};

/**
 * 尝试检测给定文本的源语言代码
 * @param {string} text 待检测的文本内容
 * @param {string} [storedLangDetector="-"] 设定中保存的检测服务 ("-" 表示仅使用本地检测；已停用的服务也改成只用本地检测)
 * @param {object} [options]
 * @param {string} [options.hintLang] 文字所在位置標示的語言（lang / xml:lang），不知道時給空字串。
 *   有給（空字串也算）、而且 toLang 是中文時，才會在結果是中文時用假名與這個標示再確認一次
 *   （見 refineChineseGuess），遠端偵測服務的結果也一樣；不給就和以前完全相同（劃詞翻譯框、網頁標題）。
 * @param {string} [options.toLang] 譯文語言。不是中文時不改判
 * @returns {Promise<string>} 语言代码（如 "en", "zh-CN", 若检测失败返回空字符串 ""）
 *
 * REVIEW:
 * 在第 52 行调用的 `browser?.i18n?.detectLanguage` 接口，仅在标准的 WebExtension 扩展环境中有效。
 * 在油猴脚本（Tampermonkey等）环境中，由于无法直接访问完整的 WebExtension 级 API，本地检测必然会报错并进入 catch 分支。
 * 针对油猴客户端，检测工作基本完全依赖远程语言识别服务。因此这套兜底设计是非常合理且必要的。
 */
export const tryDetectLang = async (
  text,
  storedLangDetector = "-",
  { hintLang, toLang } = {}
) => {
  let deLang = "";
  // 舊設定可能存了已停用的偵測服務，這裡統一換成可用的服務
  const langDetector = normalizeLangDetector(storedLangDetector);

  // 1. 如果配置了特定的远程/内置 AI 语言检测服务，则首选该服务进行识别
  if (OPT_LANGDETECTOR_MAP.has(langDetector)) {
    try {
      const lang = await langdetectFns[langDetector](text);
      if (lang) {
        // 转换成翻译器统一的语言代码格式
        deLang = OPT_LANGS_TO_CODE[langDetector].get(lang) || "";
      }
    } catch (err) {
      kissLog("detect lang remote", err);
    }
  }

  // 2. 如果远程识别没有得出结果，采用浏览器的 i18n API 执行本地原生识别作为兜底
  if (!deLang) {
    try {
      const res = await browser?.i18n?.detectLanguage(text);
      const lang = res?.languages?.[0]?.language;
      // 仅当识别置信度高 (isReliable) 且被当前插件支持时采纳
      if (res?.isReliable && lang && OPT_LANGS_MAP.has(lang)) {
        deLang = lang;
      } else if (lang?.startsWith("zh")) {
        deLang = "zh-CN";
      }
    } catch (err) {
      kissLog("detect lang local", err);
    }
  }

  // 只在譯文是中文時改判：這時猜成中文才會被當成「已經是中文」跳過。
  // 譯文是日文的使用者若也改判，日文頁面上引用的中文短句反而會被當成日文跳過
  if (
    deLang &&
    hintLang !== undefined &&
    String(toLang || "")
      .toLowerCase()
      .startsWith("zh")
  ) {
    deLang = refineChineseGuess(text, deLang, hintLang);
  }

  return deLang;
};
