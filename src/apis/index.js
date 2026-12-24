import queryString from "query-string";
import { fetchData } from "../libs/fetch";
import {
  URL_CACHE_TRAN,
  URL_CACHE_BINGDICT,
  URL_CACHE_DICT,
  KV_SALT_SYNC,
  OPT_LANGS_TO_SPEC,
  OPT_LANGS_SPEC_DEFAULT,
  API_SPE_TYPES,
  DEFAULT_API_SETTING,
  MSG_BUILTINAI_DETECT,
  MSG_BUILTINAI_TRANSLATE,
  OPT_TRANS_BUILTINAI,
  OPT_TRANS_OLLAMA,
  URL_CACHE_SUBTITLE,
  URL_CACHE_CONTEXT,
  OPT_LANGS_TO_CODE,
  TRANS_CACHE_REVISIONS,
  TRANS_CACHE_VERSION,
  defaultNobatchUserPrompt,
  defaultDictUserPrompt,
} from "../config";
import { sha256, withTimeout } from "../libs/utils";
import { getCacheDigest } from "../libs/cacheDigest";
import {
  handleTranslate,
  handleDict,
  handleSubtitle,
  handleSummarize,
} from "./trans";
import { resolveDictPromptSetting } from "./dictPrompt";
import { getHttpCachePolyfill, putHttpCachePolyfill } from "../libs/cache";
import { getBatchQueue } from "../libs/batchQueue";
import { apiQueueSig } from "../libs/liveSetting";
import { isBuiltinAIAvailable } from "../libs/browser";
import { chromeDetect, chromeTranslate } from "../libs/builtinAI";
import { fnPolyfill } from "../libs/fetch";
import { normalizeHttpTimeout } from "../libs/request";
import { getFetchPool } from "../libs/pool";
import { trustedTypesHelper } from "../libs/trustedTypes";
import { getDocInfo } from "../libs/docInfo";
import {
  adaptFallbackParams,
  adaptFallbackResult,
  createMissingApiKeyError,
  markKeyFallbackResult,
  needsKeyFallback,
  resolveKeyFallbackSetting,
} from "./keyFallback";
import { TEXT_FORMAT_TEXT, TEXT_FORMATS } from "./textFormat";
import { createMissingTranslationError } from "../libs/httpError";

const PROMPT_CACHE_SALT = "prompt-cache";
const PROMPT_CACHE_SCOPE_BATCH = "batch";
const PROMPT_CACHE_SCOPE_NOBATCH = "nobatch";
const PROMPT_CACHE_SCOPE_SUBTITLE = "subtitle";
const PROMPT_CACHE_SCOPE_DICT = "dict";
const PROMPT_CACHE_SCOPE_PLAIN = "plain";

function getTranslatePromptCacheScope(apiSetting = {}) {
  if (!API_SPE_TYPES.ai.has(apiSetting.apiType)) {
    return PROMPT_CACHE_SCOPE_PLAIN;
  }

  return apiSetting.useBatchFetch && API_SPE_TYPES.batch.has(apiSetting.apiType)
    ? PROMPT_CACHE_SCOPE_BATCH
    : PROMPT_CACHE_SCOPE_NOBATCH;
}

function getPromptCacheFields(apiSetting = {}, promptScope) {
  if (promptScope === PROMPT_CACHE_SCOPE_BATCH) {
    return [apiSetting.systemPrompt || ""];
  }

  if (promptScope === PROMPT_CACHE_SCOPE_NOBATCH) {
    return [
      apiSetting.nobatchPrompt || "",
      apiSetting.nobatchUserPrompt ?? defaultNobatchUserPrompt,
    ];
  }

  if (promptScope === PROMPT_CACHE_SCOPE_SUBTITLE) {
    return [apiSetting.subtitlePrompt || ""];
  }

  if (promptScope === PROMPT_CACHE_SCOPE_DICT) {
    return [
      apiSetting.dictPrompt || "",
      apiSetting.dictUserPrompt ?? defaultDictUserPrompt,
    ];
  }

  return [];
}

// 規則術語表依詞條排序後序列化，順序不同不算改動；空的術語表與沒給一樣
function serializeGlossary(glossary) {
  if (!glossary || typeof glossary !== "object" || Array.isArray(glossary)) {
    return "";
  }
  const entries = Object.entries(glossary).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0
  );
  return entries.length ? JSON.stringify(entries) : "";
}

/**
 * AI 譯文除了提示詞，還取決於模型、語氣與術語（服務設定的 AI 術語與規則的術語表）。
 * 這些改了，已讀過的頁面要重新翻譯；批次佇列鍵也用同一個簽章，不同模型的段落才不會併進同一個請求。
 * 只加在 AI 的範圍：Google、DeepL、Microsoft 這類引擎（plain）的簽章維持原樣，舊快取照常可用。
 * 注意：這會讓既有的 AI 快取全部失效一次，回頭看讀過的頁面時會重新翻譯（並重新計費）。
 *
 * @param {Object} apiSetting 翻譯服務設定
 * @param {string} promptScope 提示詞範圍
 * @param {Object} [glossary] 規則的術語表
 * @returns {string[]} 要一起簽章的欄位
 */
function getPromptCacheSettingFields(apiSetting, promptScope, glossary) {
  if (
    promptScope !== PROMPT_CACHE_SCOPE_BATCH &&
    promptScope !== PROMPT_CACHE_SCOPE_NOBATCH &&
    promptScope !== PROMPT_CACHE_SCOPE_DICT
  ) {
    return [];
  }

  return [
    String(apiSetting.model ?? ""),
    String(apiSetting.tone ?? ""),
    String(apiSetting.aiTerms ?? ""),
    serializeGlossary(glossary),
  ];
}

// 提示詞簽章：同一份輸入記住雜湊的 Promise。整頁翻譯每一段都要算一次，
// http:// 網頁沒有 Web Crypto，每次都得請背景頁代算（見 libs/cacheDigest.js）。
// 最多記 PROMPT_SIG_MEMO_SIZE 份，滿了先丟最早記的；算失敗的不記，下次重算
const PROMPT_SIG_MEMO_SIZE = 50;
const promptSigMemo = new Map();

/**
 * 清掉記住的提示詞簽章（測試用：各測試換了雜湊的替身，不能沿用前一個測試算的結果）。
 */
export const clearPromptCacheSigMemo = () => promptSigMemo.clear();

const digestPromptText = async (promptText) =>
  (await getCacheDigest(promptText, PROMPT_CACHE_SALT)).slice(0, 16);

async function getPromptCacheSig(apiSetting = {}, promptScope, glossary) {
  const promptText = [
    promptScope,
    ...getPromptCacheFields(apiSetting, promptScope),
    ...getPromptCacheSettingFields(apiSetting, promptScope, glossary),
  ].join("\n");

  let sig = promptSigMemo.get(promptText);
  if (!sig) {
    sig = digestPromptText(promptText);
    if (promptSigMemo.size >= PROMPT_SIG_MEMO_SIZE) {
      promptSigMemo.delete(promptSigMemo.keys().next().value);
    }
    promptSigMemo.set(promptText, sig);
    sig.catch(() => {
      if (promptSigMemo.get(promptText) === sig) {
        promptSigMemo.delete(promptText);
      }
    });
  }
  return sig;
}

/**
 * 同步数据
 * @param {*} url
 * @param {*} key
 * @param {*} data
 * @return/**
 * 跨端/多终端规则与设置数据同步接口。
 * @param {string} url 同步接口的服务器 URL
 * @param {string} key 同步密钥
 * @param {Object} data 待同步的最新设置与规则数据
 * @returns {Promise<Object>} 接口返回的同步判定结果
 */
export const apiSyncData = async (url, key, data) =>
  fetchData(url, {
    headers: {
      "Content-type": "application/json",
      // 对密钥进行 sha256 签名，保障同步的鉴权安全
      Authorization: `Bearer ${await sha256(key, KV_SALT_SYNC)}`,
    },
    method: "POST",
    body: JSON.stringify(data),
  });

const GITHUB_GIST_API = "https://api.github.com/gists";

const getGistHeaders = (token) => ({
  Accept: "application/vnd.github+json",
  Authorization: `Bearer ${token}`,
  "Content-type": "application/json",
  "X-GitHub-Api-Version": "2022-11-28",
});

export const apiListGists = async (token) =>
  fetchData(`${GITHUB_GIST_API}?per_page=100`, {
    method: "GET",
    headers: getGistHeaders(token),
  });

export const apiCreateGist = async (token, file, description) =>
  fetchData(GITHUB_GIST_API, {
    method: "POST",
    headers: getGistHeaders(token),
    body: JSON.stringify({
      description,
      public: false,
      files: {
        [file.key]: {
          content: file.content,
        },
      },
    }),
  });

export const apiGetGist = async (gistId, token) =>
  fetchData(`${GITHUB_GIST_API}/${gistId}`, {
    method: "GET",
    headers: getGistHeaders(token),
  });

export const apiUpdateGistFile = async (gistId, token, key, content) =>
  fetchData(`${GITHUB_GIST_API}/${gistId}`, {
    method: "PATCH",
    headers: getGistHeaders(token),
    body: JSON.stringify({
      files: {
        [key]: {
          content,
        },
      },
    }),
  });

/**
 * 通用轻量数据拉取函数。
 * @param {string} url 目标 URL
 * @returns {Promise<*>} 拉取的数据内容
 */
export const apiFetch = (url) => fetchData(url);
export const apiFetchText = (url) =>
  fetchData(url, undefined, { expect: "text" });

/**
 * 微软 Edge 在线词典检索（Bing 词典 HTML 爬取解析）。
 * 支持对划词选中的单词进行拼音、音标（英/美）、词意、时态及双语例句等多维度的解析。
 * @param {string} text 待检索查询的单词
 * @returns {Promise<Object|null>} 结构化后的 Bing 词典卡片数据
 */
export const apiMicrosoftDict = async (text) => {
  const cacheOpts = { text };
  const cacheInput = `${URL_CACHE_BINGDICT}?${queryString.stringify(cacheOpts)}`;

  // 1. 读取词典缓存，避免高频划词重复爬取 Bing 网站
  const cache = await getHttpCachePolyfill(cacheInput);
  if (cache) {
    return cache;
  }

  const host = "https://www.bing.com";
  // 單字要編碼：沒編碼時 & 或 # 會把網址切斷、多出別的查詢參數
  const url = `${host}/dict/search?q=${encodeURIComponent(text)}&FORM=BDVSP6&cc=cn`;
  // 🔒 不附 bing.com 的 Cookie（2026-12）：附上的話，查過的字可能跟你的 Microsoft 帳號連在一起。
  //    以前註解說附 Cookie 是為了避免人機驗證；2026-12-02 不附 Cookie 連查三次都正常拿到詞條
  const str = await fetchData(
    url,
    { credentials: "omit" },
    { useCache: false }
  );
  if (!str) {
    return null;
  }

  // 2. 利用客户端 DOMParser 提取 HTML 中高度复杂的页面数据
  const parser = new DOMParser();
  const doc = parser.parseFromString(
    trustedTypesHelper.createHTML(str),
    "text/html"
  );

  const word = doc.querySelector("#headword > h1")?.textContent.trim();
  if (!word) {
    return null;
  }

  // 3. 提取基本释义列表 (trs)
  const trs = [];
  doc.querySelectorAll("div.qdef > ul > li").forEach(($li) => {
    const pos = $li.querySelector(".pos")?.textContent?.trim();
    const def = $li.querySelector(".def")?.textContent?.trim();
    trs.push({ pos, def });
  });

  // 4. 提取单词的时态变形 (presents)
  const presents = [];
  doc.querySelectorAll("div.hd_div1>.hd_if>.p1-5").forEach(($li) => {
    const present = $li.textContent?.trim();
    presents.push(present);
  });

  // 5. 提取英汉双解详细释义 (ecs)
  const ecs = [];
  doc.querySelectorAll(".each_seg>.li_pos").forEach(($li) => {
    const pos = $li.querySelector(".pos_lin>.pos")?.textContent?.trim();
    const lis = [];
    $li.querySelectorAll(".de_seg>.se_lis").forEach(($l) => {
      lis.push($l.querySelector(".de_co")?.textContent?.trim());
    });
    ecs.push({ pos, lis });
  });

  // 6. 提取双语例句信息 (sentences)
  const sentences = [];
  doc.querySelectorAll("#sentenceSeg .se_li").forEach(($li) => {
    const eng = $li.querySelector(".sen_en")?.textContent?.trim();
    const chs = $li.querySelector(".sen_cn")?.textContent?.trim();
    if (eng && chs) {
      sentences.push({ eng, chs });
    }
  });

  // 🔒 發音檔的網址是網頁寫的：只向 Bing 要，寫成別的網站就當作沒有
  const toAudioUrl = (link) => {
    if (!link) return "";
    try {
      const { origin, href } = new URL(link, host);
      return origin === host ? href : "";
    } catch {
      return "";
    }
  };

  // 7. 提取英汉真人发音音频和国际音标 (aus)
  const aus = [];
  const $audioUK = doc.querySelector("#bigaud_uk");
  const $audioUS = doc.querySelector("#bigaud_us");

  // 提取英国音标与发音 mp3 路径
  if ($audioUK) {
    const audioUK = toAudioUrl($audioUK.dataset?.mp3link);
    const $phoneticUK = $audioUK.parentElement?.previousElementSibling;
    const phoneticUK = $phoneticUK?.textContent
      ?.trim()
      ?.match(/\[(.*?)\]/)?.[1];
    aus.push({ key: "英", audio: audioUK, phonetic: phoneticUK });
  }

  // 提取美国音标与发音 mp3 路径
  if ($audioUS) {
    const audioUS = toAudioUrl($audioUS.dataset?.mp3link);
    const $phoneticUS = $audioUS.parentElement?.previousElementSibling;
    const phoneticUS = $phoneticUS?.textContent
      ?.trim()
      ?.match(/\[(.*?)\]/)?.[1];
    aus.push({ key: "美", audio: audioUS, phonetic: phoneticUS });
  }

  // 若上述选择器失效，尝试用备选选择器提取纯文本音标
  if (aus.length === 0) {
    const $pronInfo = doc.querySelector(".hd_pr");
    const $pronInfoUS = doc.querySelector(".hd_prUS");

    if ($pronInfo) {
      const phoneticText = $pronInfo.textContent?.trim();
      const phoneticMatch = phoneticText?.match(/\[([^\]]+)\]/);
      if (phoneticMatch) {
        aus.push({ key: "英", phonetic: phoneticMatch[1] });
      }
    }

    if ($pronInfoUS) {
      const phoneticText = $pronInfoUS.textContent?.trim();
      const phoneticMatch = phoneticText?.match(/\[([^\]]+)\]/);
      if (phoneticMatch) {
        aus.push({ key: "美", phonetic: phoneticMatch[1] });
      }
    }
  }

  const res = { word, trs, aus, ecs, sentences, presents };
  // 存入词典本地缓存
  putHttpCachePolyfill(cacheInput, null, res);

  return res;
};

/**
 * 百度语言识别 API。
 * @param {string} text 待识别的原文文本
 * @returns {Promise<string>} 语言简写代码
 */
export const apiBaiduLangdetect = async (text) => {
  const input = "https://fanyi.baidu.com/langdetect";
  const init = {
    headers: {
      "Content-type": "application/json",
    },
    method: "POST",
    body: JSON.stringify({
      query: text,
    }),
  };
  const res = await fetchData(input, init, { useCache: true });

  if (res?.error === 0) {
    await putHttpCachePolyfill(input, init, res);
    return res.lan;
  }

  return "";
};

/**
 * 百度输入建议 API (用于输入翻译功能)。
 * @param {string} text 输入的关键词
 * @returns {Promise<Array<Object>>} 建议列表
 */
export const apiBaiduSuggest = async (text) => {
  const input = "https://fanyi.baidu.com/sug";
  const init = {
    headers: {
      "Content-type": "application/json",
    },
    method: "POST",
    body: JSON.stringify({
      kw: text,
    }),
  };
  const res = await fetchData(input, init, { useCache: true });

  if (res?.errno === 0) {
    await putHttpCachePolyfill(input, init, res);
    return res.data;
  }

  return [];
};

/**
 * 有道输入建议 API。
 * @param {string} text 关键词
 * @returns {Promise<Array<Object>>} 有道联想建议数据
 */
export const apiYoudaoSuggest = async (text) => {
  const params = {
    num: 5,
    ver: 3.0,
    doctype: "json",
    cache: false,
    le: "en",
    q: text,
  };
  const input = `https://dict.youdao.com/suggest?${queryString.stringify(params)}`;
  const init = {
    headers: {
      accept: "application/json, text/plain, */*",
      "accept-language": "en-US,en;q=0.9,zh-CN;q=0.8,zh;q=0.7,ja;q=0.6",
      "content-type": "application/x-www-form-urlencoded",
    },
    method: "GET",
  };
  const res = await fetchData(input, init, { useCache: true });

  if (res?.result?.code === 200) {
    await putHttpCachePolyfill(input, init, res);
    return res.data.entries;
  }

  return [];
};

/**
 * 有道词典 API。
 * @param {string} text 查询单词
 * @returns {Promise<Object|null>} 有道词典的 JSON 响应数据
 */
export const apiYoudaoDict = async (text) => {
  const params = {
    doctype: "json",
    jsonversion: 4,
  };
  const input = `https://dict.youdao.com/jsonapi_s?${queryString.stringify(params)}`;
  const body = queryString.stringify({
    q: text,
    le: "en",
    t: 3,
    client: "web",
    keyfrom: "webdict",
  });
  const init = {
    headers: {
      accept: "application/json, text/plain, */*",
      "accept-language": "en-US,en;q=0.9,zh-CN;q=0.8,zh;q=0.7,ja;q=0.6",
      "content-type": "application/x-www-form-urlencoded",
    },
    method: "POST",
    body,
  };
  const res = await fetchData(input, init, { useCache: true });

  if (res) {
    await putHttpCachePolyfill(input, init, res);
    return res;
  }

  return null;
};

/**
 * 现代浏览器 (Chrome 127+) 内置 Gemini Nano AI 本地语言识别 API。
 * 依靠扩展 runtime/polyfill 桥接特权页面 API 实现。
 * @param {string} text 待测原文
 * @returns {Promise<string>} 检测出的语言
 */
export const apiBuiltinAIDetect = async (text) => {
  if (!isBuiltinAIAvailable) {
    return "";
  }

  // 跨运行环境调用 chrome.translation.canDetectLanguage() 垫片包装
  const [lang, error] = await fnPolyfill({
    fn: chromeDetect,
    msg: MSG_BUILTINAI_DETECT,
    text,
  });
  if (!error) {
    return lang;
  }

  return "";
};

/**
 * 浏览器内置 Gemini Nano AI 翻译 API。
 * 整合了超时管理与内置并发频率池（FetchPool），保证前台调用不易发生死锁。
 */
const apiBuiltinAITranslate = async ({ text, from, to, apiSetting }) => {
  if (!isBuiltinAIAvailable) {
    return ["", true];
  }

  const { fetchInterval, fetchLimit, httpTimeout } = apiSetting;
  // 1. 获取限制并发的频率控制池，保障不频繁打爆本地 AI 进程
  const fetchPool = getFetchPool(fetchInterval, fetchLimit);

  // 2. 执行带有超时机制 (withTimeout) 的本地 AI 翻译
  const result = await withTimeout(
    fetchPool.push(fnPolyfill, {
      fn: chromeTranslate,
      msg: MSG_BUILTINAI_TRANSLATE,
      text,
      from,
      to,
    }),
    normalizeHttpTimeout(httpTimeout)
  );

  if (!result) {
    throw new Error("apiBuiltinAITranslate got null reault");
  }

  const [trText, srLang, error] = result;
  if (error) {
    throw new Error(`apiBuiltinAITranslate got error: ${error}`);
  }

  return [trText, srLang];
};

// AI 服務的批次佇列最多同時送出幾批（見 getBatchConcurrency）
const AI_BATCH_CONCURRENCY = 2;

/**
 * 同一條批次佇列最多同時有幾批在等回應。
 * AI 一批常要好幾秒到十幾秒，長頁面一批等一批太慢，所以最多同時兩批；
 * 只有已經湊滿的批次才提早送出，同時到齊的段落請求數不變（見 libs/batchQueue.js）。以下情況維持一批接一批：
 * - 開了上下文：前一批的問答要帶進下一批，同時送就帶不到
 * - Ollama：本機的模型多半一次只跑一個請求，提早送的那一批只是在那邊排隊，排太久會逾時
 * - Google、DeepL 這類引擎：本來就回得快，照原樣
 *
 * @param {Object} apiSetting 翻譯服務設定
 * @returns {number} 1 或 AI_BATCH_CONCURRENCY
 */
const getBatchConcurrency = ({ apiType, useContext }) =>
  API_SPE_TYPES.ai.has(apiType) && apiType !== OPT_TRANS_OLLAMA && !useContext
    ? AI_BATCH_CONCURRENCY
    : 1;

// 同一句正在翻的時候，後面一模一樣的請求等同一個結果，不再各送一次、各算一次費用
// （留言底下每則都有的「Reply」、表格裡重複的欄位）。鍵是快取鍵加文字格式：
// 服務、語言、提示詞簽章與原文都相同才算同一句。只記還沒回來的請求，
// 回來（成功或失敗）就移除：失敗不會被記住，下一次照常重送
const inflightTranslations = new Map();

/**
 * 等別人發起的那一筆翻譯，自己的取消訊號照樣有效：自己被取消時馬上以 AbortError 結束，
 * 不會取消發起的那一筆，也不影響其他在等的呼叫端。
 *
 * @param {Promise<Object>} promise 發起的那一筆的結果
 * @param {AbortSignal} [signal] 這個呼叫端自己的取消訊號
 * @returns {Promise<Object>}
 */
const waitForInflight = (promise, signal) => {
  if (!signal) {
    return promise;
  }
  return new Promise((resolve, reject) => {
    const onAbort = () =>
      reject(new DOMException("The operation was aborted.", "AbortError"));
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
    const stopListening = () => signal.removeEventListener("abort", onAbort);
    promise.then(
      (result) => {
        stopListening();
        resolve(result);
      },
      (err) => {
        stopListening();
        reject(err);
      }
    );
  });
};

/**
 * 同一個鍵已經有請求在路上就等它的結果，沒有才真的送出（並登記成發起的那一筆）。
 * 跟著等的呼叫端拿不到串流的中間態，只拿到最後的譯文（跟讀快取一樣）。
 *
 * @param {string} key 這一句的識別（快取鍵加文字格式）
 * @param {AbortSignal} [signal] 這個呼叫端自己的取消訊號
 * @param {Function} request 真的送出請求，回傳翻譯結果的 Promise
 * @param {Function} retry 發起的那一筆被取消時，這個呼叫端自己從頭再來一次
 * @param {boolean} [refresh=false] 「重新翻譯」的請求（見 translateWithApi 的 refreshCache）
 * @returns {Promise<Object>} 翻譯結果
 */
const shareInflightTranslation = (
  key,
  signal,
  request,
  retry,
  refresh = false
) => {
  const pending = inflightTranslations.get(key);
  // 發起的那一筆已經被它自己的呼叫端取消了：不跟，自己送。
  // 「重新翻譯」只跟同樣是重新翻譯的那一筆（畫面上一模一樣的句子）：一般請求可能就是送出舊譯文的那一輪，
  // 跟了等於沒有重送。自己送的話會登記成發起的那一筆，之後一模一樣的一般請求改跟它、拿到新的譯文
  if (pending && !pending.signal?.aborted && (!refresh || pending.refresh)) {
    return waitForInflight(pending.promise, signal).then(
      (result) => ({ ...result }),
      (err) => {
        // 發起的那一筆是被它自己的呼叫端取消的（例如劃詞框關掉了），這裡沒有被取消：自己再翻一次。
        // 其他失敗原樣回報：關掉翻譯時請求池被清空也是 AbortError，那時不能再送
        if (pending.signal?.aborted && !signal?.aborted) {
          return retry();
        }
        throw err;
      }
    );
  }

  // 先登記再開始：request 一開始就丟錯時，finally 才找得到這一筆
  const entry = { signal, promise: null, refresh };
  inflightTranslations.set(key, entry);
  entry.promise = (async () => {
    try {
      return await request();
    } finally {
      if (inflightTranslations.get(key) === entry) {
        inflightTranslations.delete(key);
      }
    }
  })();
  return entry.promise;
};

/**
 * 實際執行翻譯：快取、批次佇列與串流輸出（參數同 apiTranslate，不含 fallbackOnMissingKey）。
 * textFormat 會一路傳到 AI 回覆的解析：html 譯文要保留 <i1> 這類佔位標籤與實體，不能解碼。
 */
const translateWithApi = async ({
  text,
  fromLang = "auto",
  toLang,
  apiSetting = DEFAULT_API_SETTING,
  glossary,
  onStreamChunk,
  docInfo,
  useCache = true,
  refreshCache = false,
  isUrgent,
  usePool = true,
  signal,
  textFormat = TEXT_FORMAT_TEXT,
}) => {
  if (!text) {
    throw new Error("The text cannot be empty.");
  }
  if (signal?.aborted) {
    throw new DOMException("The operation was aborted.", "AbortError");
  }

  const { apiType, apiSlug } = apiSetting;
  const langMap = OPT_LANGS_TO_SPEC[apiType] || OPT_LANGS_SPEC_DEFAULT;
  const from = langMap.get(fromLang);
  const to = langMap.get(toLang);
  if (!to) {
    throw new Error(`The target lang: ${toLang} not support`);
  }

  // REVIEW: 极其精妙的缓存 Key (cacheOpts) 构造。
  // 鍵裡的版本固定為 TRANS_CACHE_VERSION（"2.2"）：升版不再讓譯文快取作廢、AI 服務重新計費。
  // 提示詞或術語表改了由 promptSig 區分，個別引擎的請求改了由 TRANS_CACHE_REVISIONS 區分（見 config/api.js）。
  // 此外，如果当前是视频字幕翻译，还会缓存前 50 字符的上下文视频摘要信息，使上下文关联缓存更智能。
  const promptSig = await getPromptCacheSig(
    apiSetting,
    getTranslatePromptCacheScope(apiSetting),
    glossary
  );
  const cacheOpts = {
    apiSlug,
    text,
    fromLang,
    toLang,
    version: TRANS_CACHE_VERSION,
    promptSig,
    ...(TRANS_CACHE_REVISIONS[apiType] && {
      rev: TRANS_CACHE_REVISIONS[apiType],
    }),
    ...(docInfo?.summary && { ctx: docInfo.summary.slice(0, 50) }),
  };
  const cacheInput = `${URL_CACHE_TRAN}?${queryString.stringify(cacheOpts)}`;

  // 1. 查询本地 HTTP/CacheStorage 缓存
  // 「重新翻譯」（refreshCache）不讀快取、照樣送出，新的譯文還是寫回快取，蓋掉舊的那一筆
  if (useCache && !refreshCache) {
    const cache = await getHttpCachePolyfill(cacheInput);
    if (cache?.trText) {
      return cache;
    }
  }
  if (signal?.aborted) {
    throw new DOMException("The operation was aborted.", "AbortError");
  }

  const request = () =>
    requestTranslation({
      text,
      fromLang,
      toLang,
      from,
      to,
      langMap,
      apiSetting,
      glossary,
      onStreamChunk,
      docInfo,
      useCache,
      refresh: refreshCache,
      isUrgent,
      usePool,
      signal,
      textFormat,
      promptSig,
      cacheInput,
    });
  if (!useCache) {
    // 不讀快取的呼叫（設定頁的測試按鈕）要的是一筆真的請求，不跟別人共用
    return request();
  }
  return shareInflightTranslation(
    `${cacheInput}|${textFormat}`,
    signal,
    request,
    () =>
      translateWithApi({
        text,
        fromLang,
        toLang,
        apiSetting,
        glossary,
        onStreamChunk,
        docInfo,
        useCache,
        refreshCache,
        isUrgent,
        usePool,
        signal,
        textFormat,
      }),
    refreshCache
  );
};

/**
 * 快取沒有、也沒有同一句正在翻時，真的送出翻譯請求並把結果寫進快取
 * （translateWithApi 的後半段；參數是它已經算好的語言代碼、提示詞簽章與快取鍵）。
 */
const requestTranslation = async ({
  text,
  fromLang,
  toLang,
  from,
  to,
  langMap,
  apiSetting,
  glossary,
  onStreamChunk,
  docInfo,
  useCache,
  refresh = false,
  isUrgent,
  usePool,
  signal,
  textFormat,
  promptSig,
  cacheInput,
}) => {
  const { apiType, useBatchFetch } = apiSetting;

  // 2. 缓存未命中，分发执行翻译请求
  let translation = [];
  if (apiType === OPT_TRANS_BUILTINAI) {
    // 2.1 浏览器本地 AI 翻译路径
    translation = await apiBuiltinAITranslate({
      text,
      from,
      to,
      apiSetting,
    });
  } else if (useBatchFetch && API_SPE_TYPES.batch.has(apiType)) {
    // 2.2 支持批量翻译的传统接口 (如 Google/Microsoft/DeepL 等)
    // 使用 BatchQueue 进行零散文本大合并，节省网络交互次数，大幅提升网页整页翻译的载入速度
    const { apiSlug, batchInterval, batchSize, batchLength, useStream } =
      apiSetting;
    const enableStream = useStream && API_SPE_TYPES.stream.has(apiType);
    // 同時幾批是建立佇列時決定的，所以也放進鍵裡：開關上下文之後換一條佇列，不沿用舊的設定
    const maxConcurrent = getBatchConcurrency(apiSetting);
    // 一個批次只用第一筆任務的參數送出與解析，格式不同（整頁 html、劃詞框 text）要分開排隊
    // 開著的分頁換上新的金鑰、網址、模型或批次設定時也換一條佇列（s 段，見 libs/liveSetting.js）
    const key = `${apiSlug}_${fromLang}_${toLang}_${enableStream ? "stream" : "batch"}_${promptSig}_${textFormat}_c${maxConcurrent}_s${apiQueueSig(apiSetting)}`;
    const queue = getBatchQueue(key, handleTranslate, {
      batchInterval,
      batchSize,
      batchLength,
      maxConcurrent,
    });

    translation = await queue.addTask(text, {
      from,
      to,
      fromLang,
      toLang,
      langMap,
      glossary,
      apiSetting,
      usePool,
      onStreamChunk,
      docInfo,
      signal,
      textFormat,
      // 組下一批時畫面上的段落先放（見 libs/batchQueue.js）；只影響先後，送出的內容不變
      isUrgent,
      // 重新翻譯的段落：這一批的上下文不帶含有這一段的回合（見 apis/trans.js 的 refreshIds）
      ...(refresh && { refresh: true }),
    });
  } else {
    // 2.3 不支持批量翻译、需要单个请求执行的 API (如某些流式大模型 API)
    const generator = handleTranslate([text], {
      from,
      to,
      fromLang,
      toLang,
      langMap,
      glossary,
      apiSetting,
      usePool,
      docInfo,
      onStreamChunk,
      signal,
      textFormat,
      // 重新翻譯：上下文不帶含有這一句的回合（見 apis/trans.js 的 refreshIds）
      ...(refresh && { refreshIds: [0] }),
    });

    for await (const item of generator) {
      if (item.id !== 0) {
        continue;
      }

      const isComplete = item.isComplete !== false;
      if (!isComplete) {
        if (onStreamChunk) {
          onStreamChunk({
            id: item.id,
            text: item.partialText,
            isComplete: false,
          });
        }
        continue;
      }

      if (onStreamChunk) {
        onStreamChunk({
          id: item.id,
          text: item.result,
          isComplete: true,
        });
      }
      translation = item.result;
    }
  }

  // 3. 对翻译引擎返回的数据格式进行规范化处理
  let trText = "";
  let srLang = "";
  let srCode = "";
  if (Array.isArray(translation)) {
    [trText, srLang = ""] = translation;
    if (srLang) {
      srCode = OPT_LANGS_TO_CODE[apiType].get(srLang) || "";
    }
  } else if (typeof translation === "string") {
    trText = translation;
  }

  if (!trText) {
    throw createMissingTranslationError("tanslate api got empty trtext");
  }

  // 判断是否发生了“源语言与目标语言相同”的无效翻译情况 (如英文网页翻译为英文)
  // 也比較語言代碼：DeepL 偵測到的中文一律是 ZH，目標卻分 ZH-HANS / ZH-HANT
  const isSame =
    fromLang === "auto" && (srLang === to || (!!srCode && srCode === toLang));

  // 4. 将成功的结果写入本地网络缓存中
  if (useCache) {
    putHttpCachePolyfill(cacheInput, null, { trText, isSame, srLang, srCode });
  }

  return { trText, srLang, srCode, isSame };
};

/**
 * AI 詞典、AI 斷句、上下文增強送出前的金鑰檢查：需要金鑰卻沒填就丟 MISSING_API_KEY_ERROR，
 * 文字不會離開電腦（翻譯本身的檢查在 apiTranslate，那裡還能改用 Google）。
 *
 * @param {Object} apiSetting 這次要用的服務設定
 */
const assertApiKeyBeforeSend = (apiSetting) => {
  if (needsKeyFallback(apiSetting)) {
    throw createMissingApiKeyError(apiSetting, { canFallback: false });
  }
};

/**
 * 全局统一翻译分发控制网关。
 * 承载了翻译缓存命中判断、并发批量队列合并、流式文本输出处理等最核心的工程化细节。
 * @param {Object} params
 * @param {string} params.text 待翻译的原文字符串 (如果是网页翻译，为被分割出的 DOM 文本块)
 * @param {string} params.fromLang 源语言，默认为 "auto"
 * @param {string} params.toLang 目标翻译语言
 * @param {Object} params.apiSetting 翻译接口的配置参数项
 * @param {string} params.glossary 自定义词汇术语替换表
 * @param {Function} params.onStreamChunk 流式响应增量回调函数 (用于 SSE/LLM 翻译)
 * @param {Object} params.docInfo 视频/文档摘要等额外上下文环境数据
 * @param {boolean} params.useCache 是否应用本地请求缓存 (默认 true)
 * @param {boolean} [params.refreshCache=false] 重新翻譯：不讀快取、不跟正在路上的一般請求共用，
 *   一定送出；新的譯文照樣寫回快取（useCache 為 false 時兩者都不做）
 * @param {Function} [params.isUrgent] 批次佇列組下一批時問「這一段現在急不急」（整頁翻譯：還在畫面上），
 *   急的先放進下一批，只影響先後（見 libs/batchQueue.js）
 * @param {boolean} params.usePool 是否应用限制连接池 (默认 true)
 * @param {AbortSignal} params.signal AbortController 传导的取消控制信号
 * @param {boolean} params.fallbackOnMissingKey 選用的服務缺少 API 金鑰時改用免金鑰的預設服務（Google 2）。
 *   預設 false：沒有明確允許就不改送 Google。呼叫端傳 isKeyFallbackActive(setting)（開關打開、而且
 *   同意使用第三方服務）；設定頁的測試按鈕與輸入框翻譯一律傳 false
 * @param {string} params.textFormat text 的格式：純文字 "text"（預設）或整頁翻譯序列化後的 "html"，
 *   決定改用備援服務時要不要跳脫 HTML，以及 AI 譯文要不要解碼實體（html 不解碼，保留佔位標籤）
 * @returns {Promise<Object>} 最终解析出的翻译响应数据 (trText, srLang, srCode, isSame)；
 *   改用備援服務時另有 keyFallback: { fromApiSlug, fromApiName, apiSlug, apiName }（見 markKeyFallbackResult）
 */
export const apiTranslate = async ({
  // 🔒 預設不改送 Google：之後新增的呼叫端忘了傳，也不會繞過使用者的同意
  fallbackOnMissingKey = false,
  textFormat = TEXT_FORMAT_TEXT,
  ...params
}) => {
  if (!TEXT_FORMATS.has(textFormat)) {
    throw new Error(`Unsupported text format: ${String(textFormat)}`);
  }

  const { apiSetting = DEFAULT_API_SETTING } = params;
  // 🔒 需要金鑰卻沒填、又不准改用 Google：送出前就停下，文字不離開電腦
  //    （以前會照樣送到選用的服務、再被拒絕，見 createMissingApiKeyError）
  if (!fallbackOnMissingKey && needsKeyFallback(apiSetting)) {
    throw createMissingApiKeyError(apiSetting);
  }
  const fallbackSetting = fallbackOnMissingKey
    ? resolveKeyFallbackSetting(apiSetting)
    : apiSetting;
  if (fallbackSetting === apiSetting) {
    return translateWithApi({ ...params, apiSetting, textFormat });
  }

  // 新安裝還沒填金鑰時改用免金鑰的預設服務，避免懸停翻譯一直跳錯誤（不改動已儲存的設定）
  const result = await translateWithApi({
    ...adaptFallbackParams(params, fallbackSetting, textFormat),
    textFormat,
  });
  // 附上實際翻譯的服務，讓介面告訴使用者文字其實送到了哪裡（快取只存譯文，不受影響）
  return markKeyFallbackResult(
    adaptFallbackResult(result, fallbackSetting, textFormat),
    apiSetting,
    fallbackSetting
  );
};

/**
 * AI 词典查询入口。
 *
 * 该函数负责完成参数校验、语言名映射、缓存 Key 构造与上下文签名计算，
 * 真正的模型请求由 `handleDict` 处理，避免 UI 层直接接触不同 AI 接口差异。
 *
 * @param {Object} params 查询参数
 * @param {string} params.text 待解析的单词、短语或长文本
 * @param {string} [params.fromLang="auto"] 源语言代码
 * @param {string} params.toLang 目标语言代码
 * @param {Object} [params.apiSetting] 已解析出提示词的 API 配置
 * @param {Object} [params.docInfo] 外部传入的页面上下文信息
 * @param {string} [params.context] 当前选区所在段落上下文
 * @param {Function} [params.onStreamChunk] 流式增量 Markdown 回调
 * @param {boolean} [params.useCache=true] 是否读写本地缓存
 * @param {AbortSignal} [params.signal] 取消信号
 * @returns {Promise<string>} AI 词典返回的 Markdown 文本
 */
export const apiDict = async ({
  text,
  fromLang = "auto",
  toLang,
  apiSetting = DEFAULT_API_SETTING,
  docInfo,
  context = "",
  onStreamChunk,
  useCache = true,
  signal,
}) => {
  if (!text) {
    throw new Error("The text cannot be empty.");
  }
  if (signal?.aborted) {
    throw new DOMException("The operation was aborted.", "AbortError");
  }

  const { apiType } = apiSetting;
  if (!API_SPE_TYPES.ai.has(apiType)) {
    throw new Error("AI dictionary only supports AI APIs.");
  }
  // 目標語言是 zh-TW 而且還在用內建的簡體詞典提示詞時，改用臺灣繁體中文版。
  // 放在算快取簽章之前：換了提示詞的查詢要重新查一次，才不會拿到以前的簡體釋義；
  // 其他語言與自訂提示詞拿回原本的設定，快取鍵不變
  apiSetting = resolveDictPromptSetting(apiSetting, toLang);

  // 复用翻译接口的语言规格映射，确保词典提示词中 {{from}}/{{to}} 与该模型兼容。
  const langMap = OPT_LANGS_TO_SPEC[apiType] || OPT_LANGS_SPEC_DEFAULT;
  const from = langMap.get(fromLang);
  const to = langMap.get(toLang);
  if (!to) {
    throw new Error(`The target lang: ${toLang} not support`);
  }

  const effectiveDocInfo = docInfo || getDocInfo();
  // 缓存需要区分页面信息和选区段落，否则同一个词在不同语境下会错误复用释义。
  const contextSig = await getCacheDigest(
    [
      effectiveDocInfo?.title || "",
      effectiveDocInfo?.description || "",
      effectiveDocInfo?.summary || "",
      context || "",
    ].join("\n"),
    PROMPT_CACHE_SALT
  );
  const cacheOpts = {
    apiSlug: apiSetting.apiSlug,
    text,
    fromLang,
    toLang,
    version: TRANS_CACHE_VERSION,
    promptSig: await getPromptCacheSig(apiSetting, PROMPT_CACHE_SCOPE_DICT),
    contextSig: contextSig.slice(0, 16),
  };
  const cacheInput = `${URL_CACHE_DICT}?${queryString.stringify(cacheOpts)}`;

  if (useCache) {
    const cache = await getHttpCachePolyfill(cacheInput);
    if (cache?.markdown) {
      return cache.markdown;
    }
  }
  if (signal?.aborted) {
    throw new DOMException("The operation was aborted.", "AbortError");
  }
  // 🔒 選的 AI 服務沒填金鑰：送出前就停下（AI 詞典不能改用 Google）
  assertApiKeyBeforeSend(apiSetting);

  const markdown = await handleDict({
    text,
    from,
    to,
    fromLang,
    toLang,
    apiSetting,
    docInfo: effectiveDocInfo,
    context,
    onStreamChunk,
    signal,
  });

  if (useCache) {
    putHttpCachePolyfill(cacheInput, null, { markdown });
  }

  return markdown;
};

/**
 * 专为视频外挂字幕 (Subtitle Segment) 订制的翻译处理函数。
 * 融合了视频上下文摘要，使得大模型字幕翻译语义更加贴合剧情，不会产生传统断句翻译的突兀感。
 * @param {Object} params 包含视频 ID、字幕块标识、当前切片字幕数组、上一句和下一句字幕上下文等。
 * @param {Function} [params.onSubtitleChunk] 字幕断句流式输出完整句子时触发的增量回调。
 * @param {AbortSignal} [params.signal] 当前字幕处理生命周期的取消信号，会下传到请求层。
 * @returns {Promise<Array<Object>>} 完整字幕断句与翻译结果。
 */
export const apiSubtitle = async ({
  videoId,
  chunkSign,
  fromLang = "auto",
  toLang,
  events = [],
  apiSetting,
  docInfo,
  prevContext = "",
  nextContext = "",
  onSubtitleChunk,
  signal,
}) => {
  if (!events?.length) return [];
  const cacheOpts = {
    apiSlug: apiSetting.apiSlug,
    videoId,
    chunkSign,
    fromLang,
    toLang,
    segVer: 3,
    promptSig: await getPromptCacheSig(apiSetting, PROMPT_CACHE_SCOPE_SUBTITLE),
    ctx: docInfo?.summary?.slice(0, 50) || "",
  };
  const cacheInput = `${URL_CACHE_SUBTITLE}?${queryString.stringify(cacheOpts)}`;

  // 1. 读取视频字幕缓存
  const cache = await getHttpCachePolyfill(cacheInput);
  if (cache) {
    return cache;
  }

  // 🔒 AI 斷句的服務沒填金鑰：送出前就停下，呼叫端會改用一般斷句
  assertApiKeyBeforeSend(apiSetting);

  // 2. 发起含有剧本前后文语义的字幕翻译请求
  const subtitles = await handleSubtitle({
    events,
    from: fromLang,
    to: toLang,
    apiSetting,
    docInfo,
    prevContext,
    nextContext,
    onSubtitleChunk,
    signal,
  });
  if (subtitles?.length) {
    putHttpCachePolyfill(cacheInput, null, subtitles);
    return subtitles;
  }

  return [];
};

/**
 * 对视频标题、简介和原始字幕轨进行长文本上下文的总结与归纳，提取视频核心大纲 (Video Context Summary)。
 * 归纳出的 summary 会反馈给字幕翻译 API，以便提供语义支撑。
 */
export const apiSummarizeContext = async ({
  videoId,
  title,
  description,
  transcript,
  apiSetting,
}) => {
  const cacheOpts = { apiSlug: apiSetting.apiSlug, videoId };
  const cacheInput = `${URL_CACHE_CONTEXT}?${queryString.stringify(cacheOpts)}`;

  // 1. 读取总结摘要缓存，避免每次打开同一视频重复对长文本请求总结
  const cache = await getHttpCachePolyfill(cacheInput);
  if (cache) {
    return cache;
  }

  // 🔒 上下文增強的服務沒填金鑰：送出前就停下，字幕照常翻譯、只是沒有影片摘要
  assertApiKeyBeforeSend(apiSetting);

  // 2. 调用大模型/特定接口生成视频提炼大纲
  const summary = await handleSummarize({
    title,
    description,
    transcript,
    apiSetting,
  });

  if (summary) {
    putHttpCachePolyfill(cacheInput, null, summary);
    return summary;
  }

  return "";
};
