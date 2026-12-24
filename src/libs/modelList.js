import {
  DEFAULT_API_LIST,
  INPUT_PLACE_MODEL,
  KEYLESS_MODEL_LIST_URLS,
  OPT_TRANS_CLAUDE,
  OPT_TRANS_GEMINI,
  PUBLIC_MODEL_LIST_TYPES,
} from "../config/api";

// 模型列表 URL 中可显式放置该占位符；存在占位符时不会额外注入 Authorization 头。
const MODEL_KEY_PLACEHOLDER = "{{key}}";

// 與翻譯請求（apis/trans.js genClaude）使用同一個 API 版本
const ANTHROPIC_VERSION = "2023-06-01";

/**
 * 去掉 Gemini 原生模型列表返回的资源名前缀。
 *
 * Gemini `models.list` 返回的 `name` 通常是 `models/gemini-xxx`，但生成接口里
 * 实际填写的是 `gemini-xxx`，因此下拉选项需要展示可直接用于配置的模型 ID。
 *
 * @param {string} model 原始模型名称。
 * @returns {string} 去除 `models/` 前缀后的模型名称。
 */
const stripGeminiModelPrefix = (model) =>
  typeof model === "string" && model.startsWith("models/")
    ? model.slice("models/".length)
    : model;

/**
 * 标准化模型名并追加到结果列表，同时保持原始返回顺序和去重。
 *
 * @param {string[]} models 已收集的模型名称列表。
 * @param {Set<string>} seen 已出现过的模型名称集合。
 * @param {unknown} model 候选模型名称。
 * @returns {void}
 */
const addUniqueModel = (models, seen, model) => {
  const normalizedModel = stripGeminiModelPrefix(
    typeof model === "string" ? model.trim() : ""
  );

  // 空字符串或重复模型不进入下拉列表，避免出现无效选项。
  if (!normalizedModel || seen.has(normalizedModel)) {
    return;
  }

  seen.add(normalizedModel);
  models.push(normalizedModel);
};

/**
 * 从不同供应商的模型列表响应中提取可填入 `model` 字段的模型名称。
 *
 * 目前兼容三类常见结构：
 * - OpenAI 兼容接口：`{ data: [{ id: "model-id", name?: "顯示名稱" }] }`
 * - Gemini 原生接口：`{ models: [{ name: "models/xxx", baseModelId: "xxx" }] }`
 * - Ollama 本地接口：`{ models: [{ name: "model:tag" }] }`
 *
 * @param {unknown} data 模型列表接口返回的 JSON 数据。
 * @returns {string[]} 标准化、去重后的模型名称列表。
 */
export function parseModelListResponse(data) {
  if (!data || typeof data !== "object") {
    return [];
  }

  const models = [];
  const seen = new Set();
  // 兼容 OpenAI-compatible 的 `data` 和 Gemini/Ollama 的 `models` 两种列表字段。
  const lists = [data.data, data.models].filter(Array.isArray);

  lists.forEach((list) => {
    list.forEach((item) => {
      if (typeof item === "string") {
        addUniqueModel(models, seen, item);
        return;
      }

      // 部分接口可能混入 null 或非对象项，直接忽略即可。
      if (!item || typeof item !== "object") {
        return;
      }

      // 每個項目只取一個識別碼：OpenAI 相容格式的 `name` 是顯示名稱
      // （Cerebras 公開清單、OpenRouter），選了會讓翻譯請求找不到模型；
      // 沒有 `id` 的 Gemini 原生與 Ollama 格式，`name` 才是模型 ID。
      addUniqueModel(models, seen, item.id ?? item.name ?? item.baseModelId);
    });
  });

  return models;
}

/**
 * 取出第一把金鑰。多金鑰服務以換行或逗號分隔（同 trans.js keyPick），
 * 整串直接放進 header 會變成無效的請求頭；列模型只需要其中一把。
 *
 * @param {string} key 使用者填寫的 Key 欄位。
 * @returns {string} 第一把非空金鑰；沒有時回傳空字串。
 */
const pickFirstKey = (key) =>
  String(key || "")
    .split(/\n|,/)
    .map((item) => item.trim())
    .find(Boolean) || "";

// 「API 網址」結尾的端點：換成 /models 就是同一家的模型清單。
// OpenAI 相容格式是 chat/completions，Claude 是 messages，Gemini 原生是 models/<模型>:generateContent
const API_ENDPOINT_RE =
  /\/(?:chat\/completions|messages|models\/[^/]+:\w+)\/?$/;

/**
 * 取出 http(s) 網址的來源（協定、主機、連接埠）；不是網址時回傳空字串。
 *
 * @param {string} url 使用者填的網址。
 * @returns {string} 例如 `https://api.openai.com`。
 */
const httpOrigin = (url) => {
  try {
    const { protocol, origin } = new URL(url);
    return /^https?:$/.test(protocol) ? origin : "";
  } catch {
    return "";
  }
};

/**
 * 使用者填的是不是完整的 http(s) 網址；空白、還沒填完、不是網址時都不算。
 *
 * @param {string} url 使用者填的網址。
 * @returns {boolean}
 */
export const isHttpUrl = (url) => Boolean(httpOrigin((url || "").trim()));

/**
 * 決定模型清單實際要從哪裡讀。
 *
 * 🔒 金鑰只能送給它所屬的服務，也就是「API 網址」那一家（隱私權政策的承諾）。新增服務時「模型清單網址」已經填好
 * 那個類型的預設值；使用者把「API 網址」改成別家（例如類型選 OpenAI、網址填別家的相容服務）、沒動清單網址的話，
 * 照著它讀就會把別家的金鑰送給原本那一家。這時改從「API 網址」推算同一家的清單；推算不出來就不讀。
 * 使用者自己填的清單網址照用。
 *
 * @param {Object} params 参数对象。
 * @param {string} params.apiType 当前 API 类型。
 * @param {string} params.url 使用者填的「API 網址」。
 * @param {string} params.modelListUrl 使用者填的「模型清單網址」。
 * @returns {string} 實際要讀的網址；不該讀時是空字串。
 */
export function resolveModelListUrl({ apiType, url, modelListUrl }) {
  const listUrl = (modelListUrl || "").trim();
  const defaults = DEFAULT_API_LIST.find((api) => api.apiType === apiType);
  if (!listUrl || listUrl !== defaults?.modelListUrl) {
    return listUrl;
  }

  const apiUrl = (url || "").trim();
  const apiOrigin = httpOrigin(apiUrl);
  if (apiOrigin === httpOrigin(defaults.url)) {
    return listUrl;
  }

  const endpoint = apiUrl.replace(/[?#].*$/, "");
  if (!apiOrigin || !API_ENDPOINT_RE.test(endpoint)) {
    return "";
  }
  // 預設清單網址帶的參數（一次取滿、只列對話模型）照樣帶上，同一種 API 都認得
  const sameServiceUrl =
    endpoint.replace(API_ENDPOINT_RE, "/models") + new URL(listUrl).search;
  return sameServiceUrl.includes(INPUT_PLACE_MODEL) ? "" : sameServiceUrl;
}

/**
 * 沒填金鑰時的模型列表請求：只對公開清單（或本機服務）發出，不帶任何驗證資訊。
 *
 * @param {string} apiType 当前 API 类型。
 * @param {string} url 已去除空白的模型列表 URL。
 * @returns {{input: string, init: Object}|null} 無法免金鑰取得時回傳 null。
 */
const createKeylessRequest = (apiType, url) => {
  // URL 需要填入金鑰才能使用時，沒有金鑰就不發請求
  if (url.includes(MODEL_KEY_PLACEHOLDER)) {
    return null;
  }

  const keylessUrl = PUBLIC_MODEL_LIST_TYPES.has(apiType)
    ? url
    : KEYLESS_MODEL_LIST_URLS[apiType]?.[url];

  return keylessUrl ? { input: keylessUrl, init: { method: "GET" } } : null;
};

/**
 * 根据 API 类型和用户配置生成模型列表请求参数。
 *
 * 鉴权规则：
 * - URL 包含 `{{key}}` 时，将 key 写入 URL，不再添加请求头，兼容特殊服务。
 * - Gemini 原生模型列表用 `x-goog-api-key` 標頭帶金鑰（跟翻譯請求一樣），
 *   不放進網址：網址會留在瀏覽紀錄、代理伺服器與錯誤訊息裡。
 * - Claude 使用 Anthropic 規定的 `x-api-key`、`anthropic-version`，並帶上
 *   允許瀏覽器直接呼叫的 `anthropic-dangerous-direct-browser-access`。
 * - 其他接口默认使用 OpenAI 兼容的 `Authorization: Bearer ...`。
 * - 沒填 Key 時，只有公開清單（Ollama、OpenRouter、OpenCodeGo）或有免金鑰
 *   公開清單的服務（Cerebras）會發出請求。
 *
 * @param {Object} params 参数对象。
 * @param {string} params.apiType 当前 API 类型。
 * @param {string} params.modelListUrl 模型列表接口地址。
 * @param {string} params.key API Key（可含多把，以換行或逗號分隔）。
 * @returns {{input: string, init: Object}|null} 可传给请求层的参数；配置不足时返回 null。
 */
export function createModelListRequest({ apiType, modelListUrl, key }) {
  const trimmedUrl = (modelListUrl || "").trim();
  const firstKey = pickFirstKey(key);

  if (!trimmedUrl) {
    return null;
  }

  if (!firstKey) {
    return createKeylessRequest(apiType, trimmedUrl);
  }

  // 显式占位符优先，允许用户自行决定 key 位于 path、query 或其他自定义位置。
  if (trimmedUrl.includes(MODEL_KEY_PLACEHOLDER)) {
    return {
      input: trimmedUrl.replaceAll(
        MODEL_KEY_PLACEHOLDER,
        encodeURIComponent(firstKey)
      ),
      init: {
        method: "GET",
      },
    };
  }

  // Google Gemini 原生 REST API 不收 Bearer，金鑰放在 x-goog-api-key 標頭。
  // Google 也接受 ?key= 參數，但金鑰不該出現在網址裡（商店政策也不允許）
  if (apiType === OPT_TRANS_GEMINI) {
    return {
      input: trimmedUrl,
      init: {
        method: "GET",
        headers: {
          "x-goog-api-key": firstKey,
        },
      },
    };
  }

  if (apiType === OPT_TRANS_CLAUDE) {
    return {
      input: trimmedUrl,
      init: {
        method: "GET",
        headers: {
          "x-api-key": firstKey,
          "anthropic-version": ANTHROPIC_VERSION,
          "anthropic-dangerous-direct-browser-access": "true",
        },
      },
    };
  }

  // 大多数模型供应商兼容 OpenAI 风格的 Bearer 鉴权。
  return {
    input: trimmedUrl,
    init: {
      method: "GET",
      headers: {
        Authorization: `Bearer ${firstKey}`,
      },
    },
  };
}

/**
 * 目前的設定是否足以拉取模型列表（設定頁用來決定聚焦時要不要發請求）。
 *
 * @param {Object} params 同 createModelListRequest。
 * @returns {boolean} 可以發出請求時為 true。
 */
export function canFetchModelList(params) {
  return createModelListRequest(params) !== null;
}

/**
 * 拉取并解析当前 API 配置对应的模型列表。
 *
 * 这里使用项目统一的普通请求代理层，确保 WebExtension、userscript、background
 * 等运行环境都能复用已有的跨域、超时和错误解析逻辑。
 *
 * @param {Object} params 参数对象。
 * @param {string} params.apiType 当前 API 类型。
 * @param {string} params.modelListUrl 模型列表接口地址。
 * @param {string} params.key API Key。
 * @param {number} [params.httpTimeout] 请求超时时间配置。
 * @returns {Promise<string[]>} 可用于模型下拉选项的模型名称列表。
 */
export async function fetchModelList({
  apiType,
  modelListUrl,
  key,
  httpTimeout,
}) {
  // 动态 import 保持请求层延迟加载，避免纯解析单测导入本模块时牵出流式解析的 ESM 依赖。
  const { fetchHandle, fnPolyfill } = await import("./request");
  const request = createModelListRequest({ apiType, modelListUrl, key });

  if (!request) {
    return [];
  }

  const data = await fnPolyfill({
    fn: fetchHandle,
    input: request.input,
    init: request.init,
    opts: {
      httpTimeout,
      // 模型列表接口按 JSON 响应处理，非 JSON 或 HTTP 错误交给统一请求层抛错。
      expect: "json",
    },
  });

  return parseModelListResponse(data);
}
