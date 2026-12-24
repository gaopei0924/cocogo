import {
  forwardRef,
  useState,
  useEffect,
  useImperativeHandle,
  useMemo,
  useCallback,
  useLayoutEffect,
  useRef,
} from "react";
import Stack from "@mui/material/Stack";
import TextField from "@mui/material/TextField";
import CodeField from "./CodeField";
import Button from "@mui/material/Button";
import LoadingButton from "@mui/lab/LoadingButton";
import MenuItem from "@mui/material/MenuItem";
import Checkbox from "@mui/material/Checkbox";
import { useI18n } from "../../hooks/I18n";
import Typography from "@mui/material/Typography";
import StarIcon from "@mui/icons-material/Star";
import AddIcon from "@mui/icons-material/Add";
import SwapVertIcon from "@mui/icons-material/SwapVert";
import PushPinIcon from "@mui/icons-material/PushPin";
import DeleteIcon from "@mui/icons-material/Delete";
import BlockIcon from "@mui/icons-material/Block";
import CheckCircleOutlineIcon from "@mui/icons-material/CheckCircleOutline";
import Alert from "@mui/material/Alert";
import Chip from "@mui/material/Chip";
import Menu from "@mui/material/Menu";
import List from "@mui/material/List";
import ListItem from "@mui/material/ListItem";
import ListItemButton from "@mui/material/ListItemButton";
import Tooltip from "@mui/material/Tooltip";
import Grid from "@mui/material/Grid";
import KeyboardArrowDownIcon from "@mui/icons-material/KeyboardArrowDown";
import DragIndicatorIcon from "@mui/icons-material/DragIndicator";
import ApiIcon from "@mui/icons-material/Api";
import Link from "@mui/material/Link";
import { useSetting } from "../../hooks/Setting";
import { useAlert } from "../../hooks/Alert";
import { useApiList, useApiItem } from "../../hooks/Api";
import { useConfirm } from "../../hooks/Confirm";
import { resolveApiPromptSettings } from "../../config/prompt";
import { apiTranslate } from "../../apis";
import {
  canFetchModelList,
  fetchModelList,
  isHttpUrl,
  resolveModelListUrl,
} from "../../libs/modelList";
import Box from "@mui/material/Box";
import ReusableAutocomplete from "./ReusableAutocomplete";
import AiTermsHelper from "./AiTermsHelper";
import ApiActionBar from "./ApiActionBar";
import { ApiFormAccordion, ApiFormSection } from "./ApiFormSection";
import UnsavedChangesDialog from "./UnsavedChangesDialog";
import useInAppLinkGuard from "./useInAppLinkGuard";
import { FILL_COLUMN_SX, FILL_ITEM_SX } from "./fillViewport";
import useFieldsAboveBar from "./useFieldsAboveBar";
import { hasUserApiKey, isConfiguredApi } from "./apiKeyOnboarding";
import { buildApiDeleteMessage } from "./apiDeleteConfirm";
import { findApiUsages } from "../../libs/apiUsage";
import {
  KEY_STATUS_FALLBACK,
  describeMissingKey,
  needsKeyFallback,
} from "../../apis/keyFallback";
import {
  pickInitialApiSlug,
  readRequestedApiSlug,
} from "../../libs/optionsLink";
import {
  debounceSyncMeta,
  getRulesWithDefault,
  setRules,
} from "../../libs/storage";
import { kissLog } from "../../libs/log";
import {
  formatServiceErrorLog,
  formatServiceErrorText,
} from "../../libs/pageErrorText";
import {
  GLOBAL_KEY,
  KV_RULES_KEY,
  OPT_TRANS_DEEPLX,
  // OPT_TRANS_OLLAMA,
  OPT_TRANS_EPHONEAI,
  OPT_TRANS_BUILTINAI,
  OPT_TRANS_GOOGLE,
  OPT_TRANS_GOOGLE_2,
  OPT_TRANS_MICROSOFT,
  OPT_TRANS_DEEPSEEK,
  OPT_TRANS_OPENCODEGO,
  OPT_TRANS_SILICONFLOW,
  OPT_TRANS_XIAOMIMIMO,
  OPT_TRANS_ALIYUNBAILIAN,
  OPT_TRANS_CEREBRAS,
  OPT_TRANS_ZAI,
  OPT_TRANS_DEEPL,
  OPT_TRANS_DEEPLFREE,
  OPT_TRANS_BAIDU,
  OPT_TRANS_TENCENT,
  OPT_TRANS_VOLCENGINE,
  OPT_TRANS_OPENAI,
  OPT_TRANS_GEMINI,
  OPT_TRANS_GEMINI_2,
  OPT_TRANS_CLAUDE,
  OPT_TRANS_CLOUDFLAREAI,
  OPT_TRANS_OLLAMA,
  OPT_TRANS_OPENROUTER,
  DEFAULT_FETCH_LIMIT,
  DEFAULT_FETCH_INTERVAL,
  DEFAULT_HTTP_TIMEOUT,
  DEFAULT_BATCH_INTERVAL,
  DEFAULT_BATCH_SIZE,
  DEFAULT_BATCH_LENGTH,
  DEFAULT_CONTEXT_SIZE,
  OPT_ADDABLE_TRANS_TYPES,
  OPT_LANGS_LIST,
  API_SPE_TYPES,
  BUILTIN_STONES,
  BUILTIN_PLACEHOLDERS,
  BUILTIN_PLACETAGS,
  OPT_TRANS_AZUREAI,
  THINKING_PARAM_MAP,
  DEFAULT_NOBATCH_PROMPT_SLUG,
  DEFAULT_BATCH_PROMPT_SLUG,
  DEFAULT_SUBTITLE_PROMPT_SLUG,
  DEFAULT_DICTIONARY_PROMPT_SLUG,
  getBatchPromptOptions,
  getDictionaryPromptOptions,
  getNobatchPromptOptions,
  getPromptDisplayName,
  getSubtitlePromptOptions,
  MODEL_SUGGESTIONS,
  isKeyFallbackActive,
} from "../../config";
import ValidationInput from "../../hooks/ValidationInput";
import { usePromptList } from "../../hooks/Prompt";

const API_ICON_SIZE = 22;
const API_LIST_CONTROL_SIZE = 24;
const API_LIST_CONTROL_GAP = 0.5;

const apiListControlSx = {
  width: API_LIST_CONTROL_SIZE,
  height: API_LIST_CONTROL_SIZE,
  flex: `0 0 ${API_LIST_CONTROL_SIZE}px`,
};

// Keep icon paths tied to apiType because apiName is user editable.
const API_ICON_FILES = {
  [OPT_TRANS_BUILTINAI]: "BuiltinAI.svg",
  [OPT_TRANS_GOOGLE]: "Google.svg",
  [OPT_TRANS_GOOGLE_2]: "Google.svg",
  [OPT_TRANS_MICROSOFT]: "Microsoft.svg",
  [OPT_TRANS_AZUREAI]: "AzureAI.svg",
  [OPT_TRANS_DEEPSEEK]: "DeepSeek.svg",
  [OPT_TRANS_OPENCODEGO]: "OpenCodeGo.svg",
  [OPT_TRANS_SILICONFLOW]: "SiliconFlow.svg",
  [OPT_TRANS_XIAOMIMIMO]: "XiaomiMimo.svg",
  [OPT_TRANS_ALIYUNBAILIAN]: "AliyunBailian.svg",
  [OPT_TRANS_CEREBRAS]: "Cerebras.svg",
  [OPT_TRANS_ZAI]: "Zai.svg",
  [OPT_TRANS_DEEPL]: "DeepL.svg",
  [OPT_TRANS_DEEPLFREE]: "DeepL.svg",
  [OPT_TRANS_DEEPLX]: "DeepL.svg",
  [OPT_TRANS_BAIDU]: "Baidu.svg",
  [OPT_TRANS_TENCENT]: "Tencent.svg",
  [OPT_TRANS_VOLCENGINE]: "Volcengine.svg",
  [OPT_TRANS_EPHONEAI]: "ePhoneAI.png",
  [OPT_TRANS_OPENAI]: "OpenAI.svg",
  [OPT_TRANS_GEMINI]: "Gemini.svg",
  [OPT_TRANS_GEMINI_2]: "Gemini.svg",
  [OPT_TRANS_CLAUDE]: "Claude.svg",
  [OPT_TRANS_CLOUDFLAREAI]: "CloudflareAI.svg",
  [OPT_TRANS_OLLAMA]: "Ollama.svg",
  [OPT_TRANS_OPENROUTER]: "OpenRouter.svg",
};

// 無法使用的引擎在詳細設定頂端顯示的原因說明
const UNAVAILABLE_NOTICE_KEYS = {
  [OPT_TRANS_TENCENT]: "engine_unavailable_tencent",
  [OPT_TRANS_OPENCODEGO]: "engine_unavailable_opencodego",
  [OPT_TRANS_MICROSOFT]: "engine_unavailable_microsoft",
  [OPT_TRANS_DEEPLFREE]: "engine_unavailable_unofficial",
  [OPT_TRANS_GOOGLE]: "engine_unavailable_unofficial",
};

const isUnavailableApi = (apiType) => API_SPE_TYPES.unavailable.has(apiType);

// 網頁翻譯（全域規則）選的服務已經不在清單裡（被刪除，或規則是從別台電腦匯入的）
const PAGES_STATUS_GONE = "gone";

/**
 * 刪除前讀一次最新的規則，查這些服務被哪些地方選用。只讀不寫：這一頁不掛 useRules，
 * 它的 useStorage 會把資料寫回去並排一次同步。讀不到規則時只看設定裡的用途，照樣可以刪。
 *
 * @param {Array<{apiSlug: string, name: string}>} apis 要刪除的服務
 * @param {Object} setting 全域設定
 * @returns {Promise<Array<{name: string, usages: Array}>>}
 */
const readApiUsages = async (apis, setting) => {
  let rules = [];
  try {
    rules = (await getRulesWithDefault()) || [];
  } catch (err) {
    kissLog("read rules for api usage", err);
  }
  return apis.map(({ apiSlug, name }) => ({
    name,
    usages: findApiUsages(apiSlug, { rules, setting }),
  }));
};

function getApiIconSrc(apiType) {
  const iconFile = API_ICON_FILES[apiType];

  if (!iconFile) {
    return "";
  }

  return `${process.env.PUBLIC_URL || "."}/api/${iconFile}`;
}

function ApiProviderIcon({ apiType, disabled = false, sx = {} }) {
  const iconSrc = getApiIconSrc(apiType);

  return (
    <Box
      sx={{
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        width: API_ICON_SIZE,
        height: API_ICON_SIZE,
        flex: "0 0 auto",
        opacity: disabled ? 0.5 : 1,
        ...sx,
      }}
    >
      {iconSrc ? (
        <Box
          component="img"
          src={iconSrc}
          alt=""
          aria-hidden="true"
          sx={(theme) => ({
            width: API_ICON_SIZE,
            height: API_ICON_SIZE,
            objectFit: "contain",
            display: "block",
            filter:
              theme.palette.mode === "dark" &&
              API_SPE_TYPES.darkIcon.has(apiType)
                ? "invert(100%)"
                : "none",
          })}
        />
      ) : (
        <ApiIcon fontSize="small" color="action" />
      )}
    </Box>
  );
}

function TestButton({ api, isModified = false }) {
  const i18n = useI18n();
  const alert = useAlert();
  const { setting: { prompts, subtitleSetting, uiLang } = {} } = useSetting();
  const [loading, setLoading] = useState(false);
  const handleApiTest = async () => {
    try {
      setLoading(true);
      const text = "The quick brown fox jumps over the lazy dog.";

      const apiSetting = resolveApiPromptSettings(
        { ...api },
        prompts,
        subtitleSetting
      );

      // 测试译文目标语言跟随界面语言；界面语言为英文（与原文相同）时回退到简体中文
      const fromLang = "en";
      const UI_LANG_TO_TRANS = { zh: "zh-CN", zh_TW: "zh-TW" };
      let toLang = UI_LANG_TO_TRANS[uiLang] || uiLang;
      if (!OPT_LANGS_LIST.includes(toLang) || toLang === fromLang) {
        toLang = "zh-CN";
      }

      const { trText } = await apiTranslate({
        text,
        fromLang,
        toLang,
        apiSetting,
        useCache: false,
        usePool: false,
        // 測試的是這個服務本身：沒填金鑰要如實報錯，不能被 Google 2 備援掩蓋
        fallbackOnMissingKey: false,
      });
      if (!trText) {
        throw new Error(i18n("test_empty_result"));
      }
      alert.success(
        <>
          <div>{i18n("test_success")}</div>
          <div>{text}</div>
          <div>{trText}</div>
          {/* 測試用的是還沒儲存的表單內容，網頁翻譯還在用舊的設定 */}
          {isModified && <div>{i18n("test_success_unsaved")}</div>}
        </>
      );
    } catch (err) {
      // 跟網頁上的錯誤一樣：狀態碼、下一步提示與服務商的簡短訊息，金鑰遮掉；
      // 原始回應（JSON、網址）只寫進記錄，不在畫面上倒出一整段
      kissLog("api test", formatServiceErrorLog(err, { apiSetting: api }));
      alert.error(
        <>
          <div>{i18n("test_failed")}</div>
          <Box component="div" sx={{ whiteSpace: "pre-line" }}>
            {formatServiceErrorText(err, { i18n, apiSetting: api })}
          </Box>
        </>
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <LoadingButton
      size="small"
      variant="outlined"
      onClick={handleApiTest}
      loading={loading}
    >
      {i18n("click_test")}
    </LoadingButton>
  );
}

/**
 * 敏感文本输入框。
 * 失焦时仅展示圆点，避免 API 密钥在配置页面长期明文暴露；
 * 聚焦编辑时恢复真实值，确保保存、测试和多行密钥逻辑仍使用原始字段值。
 */
function SensitiveTextField({ value = "", onChange, inputProps, ...props }) {
  const [editing, setEditing] = useState(false);
  const displayValue = editing
    ? value
    : String(value)
        .split("\n")
        .map((line) => (line ? "•".repeat(Math.min(line.length, 24)) : ""))
        .join("\n");

  return (
    <TextField
      {...props}
      value={displayValue}
      onFocus={() => setEditing(true)}
      onBlur={() => setEditing(false)}
      onChange={editing ? onChange : undefined}
      inputProps={{
        ...inputProps,
        readOnly: !editing,
      }}
    />
  );
}

const ApiFields = forwardRef(function ApiFields(
  {
    apiSlug,
    deleteApi,
    copyApi,
    onCollapse,
    inUse = false,
    onUseForPages,
    pagesStatus = null,
  },
  ref
) {
  const { api, update, reset } = useApiItem(apiSlug);
  const { prompts } = usePromptList();
  const { setting } = useSetting();
  const i18n = useI18n();
  const alert = useAlert();
  const [formData, setFormData] = useState(() => api || {});
  const [performanceOpen, setPerformanceOpen] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [modelOptions, setModelOptions] = useState([]);
  const [modelListStatus, setModelListStatus] = useState("idle");
  const [modelListError, setModelListError] = useState("");
  const requestedModelListKeyRef = useRef("");
  const confirm = useConfirm();
  const fieldEvents = useFieldsAboveBar();

  useLayoutEffect(() => {
    setFormData(api || {});
  }, [api]);

  useLayoutEffect(() => {
    setPerformanceOpen(false);
    setAdvancedOpen(false);
    setModelOptions([]);
    setModelListStatus("idle");
    setModelListError("");
    requestedModelListKeyRef.current = "";
  }, [apiSlug]);

  const activeFormData = useMemo(
    () => (formData?.apiSlug === apiSlug ? formData : api || {}),
    [api, apiSlug, formData]
  );

  const isModified = useMemo(() => {
    if (!api || activeFormData?.apiSlug !== apiSlug) {
      return false;
    }

    return JSON.stringify(api) !== JSON.stringify(activeFormData);
  }, [api, apiSlug, activeFormData]);

  const handleChange = (e) => {
    e?.preventDefault();
    let { name, value, type, checked } = e.target;

    if (type === "checkbox" || type === "switch") {
      value = checked;
    }

    setFormData((prevData) => {
      const baseData = prevData?.apiSlug === apiSlug ? prevData : api || {};
      const newData = {
        ...baseData,
        [name]: value,
      };

      if (name === "useStream" && value === false) {
        newData.streamRenderMode = "disabled";
      }

      if (name === "isDisabled") {
        newData.sortOrder = value ? 999 : 0;
      }

      return newData;
    });
  };

  const handlePromptChange = (e) => {
    e?.preventDefault();
    const { name, value } = e.target;
    const prompt = prompts.find((item) => item.slug === value);

    setFormData((prevData) => {
      const baseData = prevData?.apiSlug === apiSlug ? prevData : api || {};
      const newData = {
        ...baseData,
        [name]: value,
      };

      if (name === "batchPromptSlug" && prompt) {
        newData.systemPrompt = prompt.systemPrompt;
      }

      if (name === "nobatchPromptSlug" && prompt) {
        newData.nobatchPrompt = prompt.systemPrompt;
        newData.nobatchUserPrompt = prompt.userPrompt;
      }

      if (name === "subtitlePromptSlug" && prompt) {
        newData.subtitlePrompt = prompt.systemPrompt;
      }

      if (name === "dictPromptSlug" && prompt) {
        newData.dictPrompt = prompt.systemPrompt;
        newData.dictUserPrompt = prompt.userPrompt;
      }

      return newData;
    });
  };

  const handleSave = () => {
    update(activeFormData);
    alert.success(
      i18n("api_saved").replace(
        "{name}",
        activeFormData?.apiName || activeFormData?.apiSlug || ""
      )
    );
    if (activeFormData.isDisabled || activeFormData.sortOrder === -1) {
      onCollapse?.();
    }
  };

  // 讓外層在切換服務、重排清單前，先確認有沒有未儲存的修改
  useImperativeHandle(ref, () => ({
    isModified: () => isModified,
    save: handleSave,
    apiName: activeFormData?.apiName || activeFormData?.apiType || "",
  }));

  // 有未儲存的修改時，關閉或重新整理頁面前先讓瀏覽器詢問
  useEffect(() => {
    if (!isModified) {
      return undefined;
    }
    const handleBeforeUnload = (event) => {
      event.preventDefault();
      // 舊版 Chrome 需要設定 returnValue 才會跳出詢問
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [isModified]);

  // 恢復預設會覆蓋金鑰以外的所有設定，先確認
  const handleReset = async () => {
    const isConfirmed = await confirm({
      message: i18n("restore_default_confirm"),
      confirmText: i18n("restore_default"),
      cancelText: i18n("cancel"),
    });

    if (isConfirmed) {
      reset();
    }
  };

  // 無法使用的引擎已從新增選單隱藏，也不能用複製產生新的項目
  const canCopy = !isUnavailableApi(activeFormData?.apiType);

  const handleCopy = () => {
    if (!canCopy) {
      return;
    }
    copyApi(activeFormData);
  };

  const handleDelete = async () => {
    const name = activeFormData?.apiName || apiSlug;
    // 正在使用的服務：確認框列出哪些地方在用、刪除後會怎樣；沒人用的維持原本那一句
    const targets = await readApiUsages([{ apiSlug, name }], setting);
    const isConfirmed = await confirm({
      message: buildApiDeleteMessage({
        i18n,
        question: i18n("delete_api_confirm").replace("{name}", name),
        targets,
        fallbackActive: isKeyFallbackActive(setting),
      }),
      confirmText: i18n("delete"),
      cancelText: i18n("cancel"),
      danger: true,
    });

    if (isConfirmed) {
      deleteApi(apiSlug);
    }
  };

  const {
    url = "",
    key = "",
    model = "",
    modelListUrl = "",
    apiType,
    // userPrompt = "",
    customHeader = "",
    customBody = "",
    // think = false,
    // thinkIgnore = "",
    fetchLimit = DEFAULT_FETCH_LIMIT,
    fetchInterval = DEFAULT_FETCH_INTERVAL,
    httpTimeout = DEFAULT_HTTP_TIMEOUT,
    temperature = 0,
    maxTokens = 20480,
    apiName = "",
    isDisabled = false,
    useBatchFetch = false,
    useStream = false,
    streamRenderMode = "disabled",
    transAllnow = false,
    rootMargin = 500,
    batchInterval = DEFAULT_BATCH_INTERVAL,
    batchSize = DEFAULT_BATCH_SIZE,
    batchLength = DEFAULT_BATCH_LENGTH,
    useContext = false,
    contextSize = DEFAULT_CONTEXT_SIZE,
    tone = "neutral",
    placeholder = BUILTIN_PLACEHOLDERS[0],
    placetag = BUILTIN_PLACETAGS[0],
    placetagFormat = "compact",
    region = "",
    sortOrder = 0,
    aiTerms = "",
    thinkingMode = "auto",
    thinkingEffort = "_default",
    batchPromptSlug = "",
    nobatchPromptSlug = "",
    subtitlePromptSlug = "",
    dictPromptSlug = "",
  } = activeFormData;

  // 「API 網址」改成別家、「模型清單網址」還留著預設值時，不能照欄位裡寫的讀：會把金鑰送給原本那一家
  const listUrl = resolveModelListUrl({ apiType, url, modelListUrl });

  // 換了一家或換了金鑰，上一次讀到的型號就不算數了；還沒回來的那一次也不要（看下面的 requestKey）
  useEffect(() => {
    setModelOptions([]);
    setModelListStatus("idle");
    setModelListError("");
    requestedModelListKeyRef.current = "";
  }, [listUrl, key]);

  const thinkingParam = THINKING_PARAM_MAP[apiType];
  const selectedBatchPromptSlug = Object.prototype.hasOwnProperty.call(
    activeFormData,
    "batchPromptSlug"
  )
    ? batchPromptSlug
    : DEFAULT_BATCH_PROMPT_SLUG;
  const selectedNobatchPromptSlug = Object.prototype.hasOwnProperty.call(
    activeFormData,
    "nobatchPromptSlug"
  )
    ? nobatchPromptSlug
    : DEFAULT_NOBATCH_PROMPT_SLUG;
  const selectedSubtitlePromptSlug = Object.prototype.hasOwnProperty.call(
    activeFormData,
    "subtitlePromptSlug"
  )
    ? subtitlePromptSlug
    : DEFAULT_SUBTITLE_PROMPT_SLUG;
  const selectedDictPromptSlug = Object.prototype.hasOwnProperty.call(
    activeFormData,
    "dictPromptSlug"
  )
    ? dictPromptSlug
    : DEFAULT_DICTIONARY_PROMPT_SLUG;
  const nobatchPromptOptions = useMemo(
    () => getNobatchPromptOptions(prompts),
    [prompts]
  );
  const batchPromptOptions = useMemo(
    () => getBatchPromptOptions(prompts),
    [prompts]
  );
  const subtitlePromptOptions = useMemo(
    () => getSubtitlePromptOptions(prompts),
    [prompts]
  );
  const dictionaryPromptOptions = useMemo(
    () => getDictionaryPromptOptions(prompts),
    [prompts]
  );

  const keyHelper = useMemo(
    () => (API_SPE_TYPES.mulkeys.has(apiType) ? i18n("mulkeys_help") : ""),
    [apiType, i18n]
  );

  const allModelOptions = useMemo(() => {
    // 实时拉取成功后，以服务商返回的真实模型列表为准（用户 Key 实际可用的模型，
    // 避免从静态建议中选到不存在的型号导致 404）；未拉取前退回内置建议清单。
    if (modelOptions.length > 0) {
      return modelOptions;
    }
    return MODEL_SUGGESTIONS[apiType] || [];
  }, [apiType, modelOptions]);

  const modelListHelperText = useMemo(() => {
    if (modelListStatus === "loading") {
      return i18n("model_list_loading");
    }

    if (modelListStatus === "empty") {
      return i18n("model_list_empty");
    }

    if (modelListStatus === "error") {
      return `${i18n("model_list_fetch_failed")}: ${modelListError}`;
    }

    return "";
  }, [i18n, modelListError, modelListStatus]);

  // 欄位裡寫的和實際讀的不一樣時說清楚：清單從哪裡讀，或是要自己填。
  // 「API 網址」空著或還沒填完時不說：這時還不知道要連去哪裡
  const modelListUrlHelperText =
    !isHttpUrl(url) || listUrl === (modelListUrl || "").trim()
      ? ""
      : i18n(
          listUrl ? "model_list_url_other_api" : "model_list_url_unknown"
        ).replace("{url}", () => listUrl);

  const handleLoadModelList = useCallback(async () => {
    const requestKey = `${apiSlug}|${listUrl}|${key}`;
    // 公開清單（Ollama、OpenRouter 等）沒填 Key 也能拉取，由 modelList 判斷
    if (
      !canFetchModelList({ apiType, modelListUrl: listUrl, key }) ||
      requestedModelListKeyRef.current === requestKey ||
      modelListStatus === "loading"
    ) {
      return;
    }

    requestedModelListKeyRef.current = requestKey;
    setModelListStatus("loading");
    setModelListError("");

    try {
      const nextModelOptions = await fetchModelList({
        apiType,
        modelListUrl: listUrl,
        key,
        httpTimeout,
      });
      if (requestedModelListKeyRef.current !== requestKey) return;
      setModelOptions(nextModelOptions);
      setModelListStatus(nextModelOptions.length > 0 ? "success" : "empty");
    } catch (err) {
      if (requestedModelListKeyRef.current !== requestKey) return;
      setModelListStatus("error");
      setModelListError(err?.message || String(err));
    }
  }, [apiSlug, apiType, httpTimeout, key, listUrl, modelListStatus]);

  // 網頁翻譯（全域規則）選的服務還沒有金鑰、或已經不在清單裡，而眼前這個服務可以用：
  // 在表單最上面提醒，並給一個明顯的按鈕直接改用。一律看「已儲存」的設定（api），不看還沒存的表單內容。
  // 免費服務（Google…）沒有東西可設定，不會每選一個就被建議改用；
  // 全域規則指到不存在的服務時則任何能用的服務都可以換上去
  const pagesGone = pagesStatus?.status === PAGES_STATUS_GONE;
  const savedApiReady =
    Boolean(api) && !api.isDisabled && !isUnavailableApi(api.apiType);
  const canUseForPages =
    Boolean(onUseForPages) &&
    !inUse &&
    savedApiReady &&
    (pagesGone ? !needsKeyFallback(api) : isConfiguredApi(api));
  const showPagesNotice =
    Boolean(pagesStatus) &&
    Boolean(onUseForPages) &&
    !inUse &&
    (pagesGone || canUseForPages);
  const pagesNoticeText = () => {
    if (pagesGone) {
      return i18n(
        pagesStatus.fallback
          ? "api_pages_notice_gone_fallback"
          : "api_pages_notice_gone_missing"
      );
    }
    // 沒有金鑰時實際怎麼處理要看使用者同不同意改用 Google：不能一律說「改用 Google 翻譯」
    return i18n(
      pagesStatus.status === KEY_STATUS_FALLBACK
        ? "api_pages_notice_fallback"
        : "api_pages_notice_missing"
    ).replace("{inUse}", () => pagesStatus.inUseName || "");
  };
  const handleUseForPages = () =>
    onUseForPages?.(apiSlug, activeFormData?.apiName || apiSlug);

  const isAiApi = API_SPE_TYPES.ai.has(apiType);
  const hasUrlAndKey =
    !API_SPE_TYPES.machine.has(apiType) && apiType !== OPT_TRANS_BUILTINAI;
  // 請求／回應 Hook（reqHook、resHook）的欄位已拿掉：Sval 移除後不再執行（見 apis/trans.js）。
  // 舊設定裡的值留在 formValues 裡，儲存時原樣保留

  return (
    <Stack {...fieldEvents} spacing={2}>
      {isUnavailableApi(apiType) && (
        <Alert severity="warning">
          {i18n(UNAVAILABLE_NOTICE_KEYS[apiType] || "engine_unavailable")}
        </Alert>
      )}

      {showPagesNotice && (
        <Alert
          severity={
            pagesStatus.status === KEY_STATUS_FALLBACK ? "info" : "warning"
          }
        >
          {pagesNoticeText()}
          <Box sx={{ mt: 0.5 }}>
            {canUseForPages
              ? i18n("api_pages_notice_switch").replace(
                  "{name}",
                  () => activeFormData?.apiName || apiSlug
                )
              : i18n("api_pages_notice_pick")}
          </Box>
          {canUseForPages && (
            // 停用的按鈕不會觸發滑鼠事件，外面包一層 span 提示才出得來
            <Tooltip
              title={isModified ? i18n("api_use_for_pages_save_first") : ""}
            >
              <Box component="span" sx={{ display: "inline-block", mt: 1 }}>
                <Button
                  size="small"
                  variant="contained"
                  onClick={handleUseForPages}
                  disabled={isModified}
                >
                  {i18n("api_use_for_pages")}
                </Button>
              </Box>
            </Tooltip>
          )}
        </Alert>
      )}

      {/* 連線：使用者最常來改的欄位放最前面 */}
      <ApiFormSection title={i18n("api_section_connection")}>
        <TextField
          size="small"
          fullWidth
          label={i18n("api_name")}
          name="apiName"
          value={apiName}
          onChange={handleChange}
        />

        {hasUrlAndKey && (
          <>
            <TextField
              size="small"
              label={i18n("api_url")}
              name="url"
              value={url}
              onChange={handleChange}
              multiline={apiType === OPT_TRANS_DEEPLX}
              maxRows={10}
              helperText={
                apiType === OPT_TRANS_DEEPLX ? i18n("mulkeys_help") : ""
              }
            />
            <SensitiveTextField
              size="small"
              label={i18n("api_key")}
              name="key"
              value={key}
              onChange={handleChange}
              multiline={API_SPE_TYPES.mulkeys.has(apiType)}
              maxRows={10}
              helperText={keyHelper}
            />
          </>
        )}

        {apiType === OPT_TRANS_AZUREAI && (
          <TextField
            size="small"
            label={i18n("api_region")}
            name="region"
            value={region}
            onChange={handleChange}
          />
        )}

        {isAiApi && (
          <>
            <TextField
              size="small"
              fullWidth
              label={i18n("model_list_url")}
              name="modelListUrl"
              value={modelListUrl}
              onChange={handleChange}
              helperText={modelListUrlHelperText}
            />
            <ReusableAutocomplete
              freeSolo
              size="small"
              fullWidth
              options={allModelOptions}
              name="model"
              label={i18n("api_model")}
              value={model}
              onChange={handleChange}
              // 搜尋跳過來時焦點先停在整格的外框上（revealSetting.js），那次的焦點事件也會傳到
              // 這裡；使用者自己點進或按 Tab 進到輸入框，才帶著金鑰去讀清單
              onFocus={(event) => {
                if (event.target.name === "model") {
                  handleLoadModelList();
                }
              }}
              loading={modelListStatus === "loading"}
              loadingText={i18n("model_list_loading")}
              noOptionsText={i18n("model_list_empty")}
              textFieldProps={{
                helperText: modelListHelperText,
                error: modelListStatus === "error",
              }}
            />
          </>
        )}
      </ApiFormSection>

      {(isAiApi || thinkingParam) && (
        <ApiFormSection title={i18n("api_section_translation")}>
          {isAiApi && (
            <Box>
              <Grid container spacing={2} columns={12}>
                <Grid item xs={12} sm={12} md={6} lg={4}>
                  <ReusableAutocomplete
                    freeSolo
                    size="small"
                    fullWidth
                    options={BUILTIN_STONES}
                    name="tone"
                    label={i18n("translation_style")}
                    value={tone}
                    onChange={handleChange}
                  />
                </Grid>
                <Grid item xs={12} sm={12} md={6} lg={4}>
                  <ValidationInput
                    size="small"
                    fullWidth
                    label={i18n("api_temperature")}
                    type="number"
                    name="temperature"
                    value={temperature}
                    onChange={handleChange}
                    min={0.0}
                    max={2.0}
                    isFloat={true}
                    inputProps={{
                      step: 0.1,
                    }}
                  />
                </Grid>
                <Grid item xs={12} sm={12} md={6} lg={4}>
                  <ValidationInput
                    size="small"
                    fullWidth
                    label={i18n("api_max_tokens")}
                    type="number"
                    name="maxTokens"
                    value={maxTokens}
                    onChange={handleChange}
                    min={0}
                    max={1000000}
                  />
                </Grid>
              </Grid>
            </Box>
          )}

          {thinkingParam && (
            <Box>
              <Grid container spacing={2} columns={12}>
                <Grid item xs={12} sm={12} md={6} lg={4}>
                  <TextField
                    select
                    fullWidth
                    size="small"
                    name="thinkingMode"
                    value={thinkingMode}
                    label={i18n("thinking_mode")}
                    onChange={handleChange}
                    helperText={i18n("thinking_mode_helper")}
                  >
                    <MenuItem value="auto">
                      {i18n("thinking_mode_default")}
                    </MenuItem>
                    <MenuItem value="enabled">
                      {i18n("thinking_mode_enabled")}
                    </MenuItem>
                    {thinkingParam.disableSupported !== false && (
                      <MenuItem value="disabled">
                        {i18n("thinking_mode_disabled")}
                      </MenuItem>
                    )}
                  </TextField>
                </Grid>
                {thinkingMode === "enabled" && thinkingParam.efforts && (
                  <Grid item xs={12} sm={12} md={6} lg={4}>
                    <TextField
                      select
                      fullWidth
                      size="small"
                      name="thinkingEffort"
                      value={thinkingEffort}
                      label={i18n("thinking_effort")}
                      onChange={handleChange}
                    >
                      {thinkingParam.efforts.map((e) => (
                        <MenuItem key={e.value} value={e.value}>
                          {e.label}
                        </MenuItem>
                      ))}
                      <MenuItem value="_default">
                        {i18n("thinking_effort_default")}
                      </MenuItem>
                    </TextField>
                  </Grid>
                )}
              </Grid>
            </Box>
          )}

          {isAiApi && (
            <Box>
              <Grid container spacing={2} columns={12}>
                <Grid item xs={12} sm={12} md={6} lg={3}>
                  <TextField
                    select
                    fullWidth
                    size="small"
                    name="nobatchPromptSlug"
                    value={selectedNobatchPromptSlug}
                    label={i18n("nobatch_prompt", "非聚合翻译提示词")}
                    onChange={handlePromptChange}
                  >
                    {nobatchPromptOptions.map((prompt) => (
                      <MenuItem key={prompt.slug} value={prompt.slug}>
                        {getPromptDisplayName(prompt, i18n)}
                      </MenuItem>
                    ))}
                  </TextField>
                </Grid>
                <Grid item xs={12} sm={12} md={6} lg={3}>
                  {/* AI 词典使用独立提示词，避免复用普通翻译提示词时输出格式不可控。 */}
                  <TextField
                    select
                    fullWidth
                    size="small"
                    name="batchPromptSlug"
                    value={selectedBatchPromptSlug}
                    label={i18n("batch_prompt", "聚合翻译提示词")}
                    onChange={handlePromptChange}
                  >
                    {batchPromptOptions.map((prompt) => (
                      <MenuItem key={prompt.slug} value={prompt.slug}>
                        {getPromptDisplayName(prompt, i18n)}
                      </MenuItem>
                    ))}
                  </TextField>
                </Grid>
                <Grid item xs={12} sm={12} md={6} lg={3}>
                  <TextField
                    select
                    fullWidth
                    size="small"
                    name="subtitlePromptSlug"
                    value={selectedSubtitlePromptSlug}
                    label={i18n("subtitle_prompt", "AI断句提示词")}
                    onChange={handlePromptChange}
                  >
                    {subtitlePromptOptions.map((prompt) => (
                      <MenuItem key={prompt.slug} value={prompt.slug}>
                        {getPromptDisplayName(prompt, i18n)}
                      </MenuItem>
                    ))}
                  </TextField>
                </Grid>
                <Grid item xs={12} sm={12} md={6} lg={3}>
                  <TextField
                    select
                    fullWidth
                    size="small"
                    name="dictPromptSlug"
                    value={selectedDictPromptSlug}
                    label={i18n("ai_dict_prompt", "AI词典提示词")}
                    onChange={handlePromptChange}
                  >
                    {dictionaryPromptOptions.map((prompt) => (
                      <MenuItem key={prompt.slug} value={prompt.slug}>
                        {getPromptDisplayName(prompt, i18n)}
                      </MenuItem>
                    ))}
                  </TextField>
                </Grid>
              </Grid>
            </Box>
          )}
        </ApiFormSection>
      )}

      {/* 效能與批次：預設收合，內容仍保留在頁面中 */}
      <ApiFormAccordion
        title={i18n("api_section_performance")}
        expanded={performanceOpen}
        onExpandedChange={setPerformanceOpen}
      >
        <Box>
          <Grid container spacing={2} columns={12}>
            <Grid item xs={12} sm={12} md={6} lg={3}>
              <TextField
                select
                fullWidth
                size="small"
                name="transAllnow"
                value={transAllnow}
                label={i18n("trigger_mode")}
                onChange={handleChange}
              >
                <MenuItem value={false}>{i18n("mk_pagescroll")}</MenuItem>
                <MenuItem value={true}>{i18n("mk_pageopen")}</MenuItem>
              </TextField>
            </Grid>
            <Grid item xs={12} sm={12} md={6} lg={3}>
              <ValidationInput
                fullWidth
                size="small"
                label={i18n("pagescroll_root_margin")}
                type="number"
                name="rootMargin"
                value={rootMargin}
                onChange={handleChange}
                min={0}
                max={10000}
              />
            </Grid>
          </Grid>
        </Box>

        {API_SPE_TYPES.batch.has(apiType) && (
          <Box>
            <Grid container spacing={2} columns={12}>
              <Grid item xs={12} sm={12} md={6} lg={3}>
                <TextField
                  select
                  fullWidth
                  size="small"
                  name="useBatchFetch"
                  value={useBatchFetch}
                  label={i18n("use_batch_fetch")}
                  onChange={handleChange}
                >
                  <MenuItem value={false}>{i18n("disable")}</MenuItem>
                  <MenuItem value={true}>{i18n("enable")}</MenuItem>
                </TextField>
              </Grid>
              <Grid item xs={12} sm={12} md={6} lg={3}>
                <ValidationInput
                  size="small"
                  fullWidth
                  label={i18n("batch_interval")}
                  type="number"
                  name="batchInterval"
                  value={batchInterval}
                  onChange={handleChange}
                  min={10}
                  max={10000}
                />
              </Grid>
              <Grid item xs={12} sm={12} md={6} lg={3}>
                <ValidationInput
                  size="small"
                  fullWidth
                  label={i18n("batch_size")}
                  type="number"
                  name="batchSize"
                  value={batchSize}
                  onChange={handleChange}
                  min={1}
                  max={100}
                />
              </Grid>
              <Grid item xs={12} sm={12} md={6} lg={3}>
                <ValidationInput
                  size="small"
                  fullWidth
                  label={i18n("batch_length")}
                  type="number"
                  name="batchLength"
                  value={batchLength}
                  onChange={handleChange}
                  min={1000}
                  max={100000}
                />
              </Grid>
            </Grid>
          </Box>
        )}

        {(API_SPE_TYPES.stream.has(apiType) ||
          API_SPE_TYPES.context.has(apiType)) && (
          <Box>
            <Grid container spacing={2} columns={12}>
              {API_SPE_TYPES.stream.has(apiType) && (
                <Grid item xs={12} sm={12} md={6} lg={3}>
                  <TextField
                    select
                    fullWidth
                    size="small"
                    name="useStream"
                    value={useStream}
                    label={i18n("use_stream")}
                    onChange={handleChange}
                  >
                    <MenuItem value={false}>{i18n("disable")}</MenuItem>
                    <MenuItem value={true}>{i18n("enable")}</MenuItem>
                  </TextField>
                </Grid>
              )}

              {API_SPE_TYPES.stream.has(apiType) && useStream && (
                <Grid item xs={12} sm={12} md={6} lg={3}>
                  <TextField
                    select
                    fullWidth
                    size="small"
                    name="streamRenderMode"
                    value={streamRenderMode}
                    label={i18n("stream_render_mode")}
                    onChange={handleChange}
                  >
                    <MenuItem value="disabled">{i18n("disable")}</MenuItem>
                    <MenuItem value="realtime">
                      {i18n("stream_render_realtime")}
                    </MenuItem>
                    <MenuItem value="segment">
                      {i18n("stream_render_segment")}
                    </MenuItem>
                  </TextField>
                </Grid>
              )}

              {API_SPE_TYPES.context.has(apiType) && (
                <>
                  <Grid item xs={12} sm={12} md={6} lg={3}>
                    <TextField
                      select
                      size="small"
                      fullWidth
                      name="useContext"
                      value={useContext}
                      label={i18n("use_context")}
                      helperText={i18n("use_context_helper")}
                      onChange={handleChange}
                    >
                      <MenuItem value={false}>{i18n("disable")}</MenuItem>
                      <MenuItem value={true}>{i18n("enable")}</MenuItem>
                    </TextField>
                  </Grid>
                  <Grid item xs={12} sm={12} md={6} lg={3}>
                    <TextField
                      size="small"
                      fullWidth
                      label={i18n("context_size")}
                      type="number"
                      name="contextSize"
                      value={contextSize}
                      onChange={handleChange}
                      min={1}
                      max={20}
                    />
                  </Grid>
                </>
              )}
            </Grid>
          </Box>
        )}

        <Box>
          <Grid container spacing={2} columns={12}>
            <Grid item xs={12} sm={12} md={6} lg={3}>
              <ValidationInput
                size="small"
                fullWidth
                label={i18n("fetch_limit")}
                type="number"
                name="fetchLimit"
                value={fetchLimit}
                onChange={handleChange}
                min={1}
                max={100}
              />
            </Grid>
            <Grid item xs={12} sm={12} md={6} lg={3}>
              <ValidationInput
                size="small"
                fullWidth
                label={i18n("fetch_interval")}
                type="number"
                name="fetchInterval"
                value={fetchInterval}
                onChange={handleChange}
                min={0}
                max={5000}
              />
            </Grid>
            <Grid item xs={12} sm={12} md={6} lg={3}>
              <ValidationInput
                size="small"
                fullWidth
                label={i18n("http_timeout")}
                type="number"
                name="httpTimeout"
                value={httpTimeout}
                onChange={handleChange}
                min={1}
                max={600}
              />
            </Grid>
          </Grid>
        </Box>
      </ApiFormAccordion>

      {/* 進階：佔位符、術語、自訂 Header/Body 與 Hook，收合時不渲染 */}
      <ApiFormAccordion
        title={i18n("api_section_advanced")}
        expanded={advancedOpen}
        onExpandedChange={setAdvancedOpen}
        unmountOnExit
      >
        <Box>
          <Grid container spacing={2} columns={12}>
            <Grid item xs={12} sm={12} md={6} lg={3}>
              <TextField
                select
                fullWidth
                size="small"
                name="placeholder"
                value={placeholder}
                label={i18n("api_placeholder")}
                onChange={handleChange}
              >
                {BUILTIN_PLACEHOLDERS.map((item) => (
                  <MenuItem key={item} value={item}>
                    {item}
                  </MenuItem>
                ))}
              </TextField>
            </Grid>
            <Grid item xs={12} sm={12} md={6} lg={3}>
              <TextField
                select
                fullWidth
                size="small"
                name="placetag"
                value={placetag}
                label={i18n("api_placetag")}
                onChange={handleChange}
              >
                {BUILTIN_PLACETAGS.map((item) => (
                  <MenuItem key={item} value={item}>
                    {`<${item}>`}
                  </MenuItem>
                ))}
              </TextField>
            </Grid>
            <Grid item xs={12} sm={12} md={6} lg={3}>
              <TextField
                select
                fullWidth
                size="small"
                name="placetagFormat"
                value={placetagFormat}
                label={i18n("placetag_format") || "占位符格式"}
                onChange={handleChange}
              >
                <MenuItem value="compact">
                  {i18n("format_compact") || "简洁格式 <a1>"}
                </MenuItem>
                <MenuItem value="attribute">
                  {i18n("format_attribute") || "属性格式 <a i=1>"}
                </MenuItem>
              </TextField>
            </Grid>
          </Grid>
        </Box>

        {isAiApi && (
          <TextField
            size="small"
            label={i18n("ai_terms")}
            helperText={<AiTermsHelper value={aiTerms} />}
            name="aiTerms"
            value={aiTerms}
            onChange={handleChange}
            multiline
            maxRows={10}
          />
        )}

        {apiType !== OPT_TRANS_BUILTINAI && (
          <>
            <CodeField
              size="small"
              label={i18n("custom_header")}
              name="customHeader"
              value={customHeader}
              onChange={handleChange}
              maxRows={10}
              helperText={i18n("custom_header_help")}
            />
            <CodeField
              size="small"
              label={i18n("custom_body")}
              name="customBody"
              value={customBody}
              onChange={handleChange}
              maxRows={10}
              helperText={i18n("custom_body_help")}
            />
          </>
        )}
      </ApiFormAccordion>

      <ApiActionBar
        saveDisabled={!isModified}
        onSave={handleSave}
        testButton={<TestButton api={activeFormData} isModified={isModified} />}
        isDisabled={isDisabled}
        isPinned={sortOrder === -1}
        onDisabledChange={handleChange}
        onPinnedChange={(e) => {
          setFormData((prev) => ({
            ...(prev?.apiSlug === apiSlug ? prev : api || {}),
            sortOrder: e.target.checked ? -1 : 0,
          }));
        }}
        canCopy={canCopy}
        onCopy={handleCopy}
        onReset={handleReset}
        onDelete={handleDelete}
        // 上面的提醒已經有同一個按鈕時，這裡不再放第二個
        showUseForPages={
          Boolean(onUseForPages) &&
          !inUse &&
          !isDisabled &&
          !(showPagesNotice && canUseForPages)
        }
        useForPagesDisabled={isModified}
        onUseForPages={handleUseForPages}
      />
    </Stack>
  );
});

function ApiListItem({
  api,
  selected,
  inUse,
  hasKey = false,
  bulkMode,
  checked,
  dragging,
  dragOver,
  onSelect,
  onCheck,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
}) {
  const i18n = useI18n();
  const handleContentClick = (event) => {
    if (bulkMode) {
      onCheck(event, api.apiSlug);
      return;
    }

    onSelect();
  };

  return (
    <ListItem
      disablePadding
      data-api-slug={api.apiSlug}
      onDragOver={onDragOver}
      onDragEnter={onDragOver}
      onDrop={onDrop}
      sx={(theme) => ({
        display: "grid",
        gridTemplateColumns: bulkMode
          ? `${API_LIST_CONTROL_SIZE}px minmax(0, 1fr)`
          : "minmax(0, 1fr)",
        columnGap: API_LIST_CONTROL_GAP,
        alignItems: "center",
        minHeight: 44,
        px: 1,
        opacity: dragging ? 0.45 : 1,
        borderTop: dragOver
          ? `2px solid ${theme.palette.primary.main}`
          : "2px solid transparent",
      })}
    >
      {bulkMode && (
        <Checkbox
          size="small"
          checked={checked}
          onClick={(e) => e.stopPropagation()}
          onChange={(event) => onCheck(event, api.apiSlug)}
          inputProps={{
            "aria-label": api.apiName || api.apiType,
          }}
          sx={{
            ...apiListControlSx,
            p: 0,
            alignSelf: "center",
          }}
        />
      )}
      <ListItemButton
        selected={bulkMode ? checked : selected}
        onClick={handleContentClick}
        sx={{
          gap: 0.5,
          minWidth: 0,
          minHeight: 40,
          py: 0.75,
          px: 0.5,
          borderRadius: 0.5,
        }}
      >
        <Tooltip title={i18n("api_drag_to_reorder")}>
          <Box
            draggable
            onDragStart={onDragStart}
            onDragEnd={onDragEnd}
            onClick={(e) => e.stopPropagation()}
            sx={{
              ...apiListControlSx,
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              color: "text.secondary",
              cursor: "grab",
              "&:active": {
                cursor: "grabbing",
              },
            }}
          >
            <DragIndicatorIcon fontSize="small" />
          </Box>
        </Tooltip>
        <ApiProviderIcon apiType={api.apiType} disabled={api.isDisabled} />
        {/* 標籤放在名稱下方，避免窄清單把名稱擠到斷行 */}
        <Box sx={{ minWidth: 0, flex: 1 }}>
          <Typography
            sx={{
              opacity: api.isDisabled ? 0.5 : 1,
              overflowWrap: "anywhere",
            }}
          >
            {api.apiName || api.apiType}
          </Typography>
          {inUse && (
            <Chip
              size="small"
              color="primary"
              variant="outlined"
              label={i18n("api_in_use")}
              sx={{ mt: 0.5, height: 20, fontSize: "0.75rem" }}
            />
          )}
          {/* 已經填了自己的金鑰：一眼看出哪些服務設定過。只標有沒有，不顯示金鑰內容或長度 */}
          {hasKey && (
            <Chip
              size="small"
              variant="outlined"
              label={i18n("api_has_key")}
              sx={{
                mt: 0.5,
                ml: inUse ? 0.5 : 0,
                mr: 0.5,
                height: 20,
                fontSize: "0.75rem",
              }}
            />
          )}
          {isUnavailableApi(api.apiType) && (
            <Chip
              size="small"
              color="warning"
              variant="outlined"
              label={i18n("engine_unavailable")}
              sx={{ mt: 0.5, height: 20, fontSize: "0.75rem" }}
            />
          )}
        </Box>
      </ListItemButton>
    </ListItem>
  );
}

/**
 * 「API 設定」頁。
 *
 * @param {object} props
 * @param {{search: string}} [props.location] 目前的路由；每次點連結都是新的物件
 */
export default function Apis({ location }) {
  const i18n = useI18n();
  const {
    transApis,
    addApi,
    deleteApi,
    deleteApis,
    pinApis,
    disableApis,
    enableApis,
    copyApi,
    alphaSortApis,
    reorderApis,
  } = useApiList();
  const confirm = useConfirm();

  const [alphaSortDir, setAlphaSortDir] = useState("asc");
  const [detailKey, setDetailKey] = useState(0);
  const [selectedApiSlug, setSelectedApiSlug] = useState("");
  const [bulkMode, setBulkMode] = useState(false);
  const [checkedApiSlugs, setCheckedApiSlugs] = useState([]);
  const [draggingApiSlug, setDraggingApiSlug] = useState("");
  const [dragOverApiSlug, setDragOverApiSlug] = useState("");
  // 待確認的操作；open 關掉後保留其餘內容，對話框淡出時文字才不會跳動
  const [pendingAction, setPendingAction] = useState({
    open: false,
    action: null,
    kind: "switch",
    apiName: "",
  });
  const detailPanelRef = useRef(null);
  const apiFieldsRef = useRef(null);
  const apiListRef = useRef(null);
  // 自動選好的服務（「填入金鑰」或正在用的）可能在清單很下面，選好後捲到看得見的位置一次。
  // 值是 "list" 或 "form"：連結指定的服務是要去填表單，見 scrollToSelected
  const scrollToSelectedRef = useRef("");

  // 表單有未儲存的修改時，先詢問「儲存並繼續／捨棄／取消」，再執行會重載表單的操作
  const runAfterUnsavedCheck = useCallback((action, kind = "continue") => {
    const fields = apiFieldsRef.current;
    if (!fields?.isModified()) {
      action();
      return;
    }
    setPendingAction({ open: true, action, kind, apiName: fields.apiName });
  }, []);

  const closePendingAction = () => {
    setPendingAction((prev) => ({ ...prev, open: false, action: null }));
  };

  const handlePendingSave = () => {
    apiFieldsRef.current?.save();
    pendingAction.action?.();
    closePendingAction();
  };

  const handlePendingDiscard = () => {
    pendingAction.action?.();
    closePendingAction();
  };

  const handlePendingCancel = () => {
    scrollToSelectedRef.current = "";
    closePendingAction();
  };

  // 側欄等頁內連結會直接卸載這一頁，表單有未儲存的修改時同樣先詢問
  const linkConfirmedRef = useRef(false);
  const guardInAppLink = useCallback(
    (proceed) => {
      if (!apiFieldsRef.current?.isModified()) {
        return false;
      }
      runAfterUnsavedCheck(() => {
        linkConfirmedRef.current = true;
        proceed();
      });
      return true;
    },
    [runAfterUnsavedCheck]
  );
  useInAppLinkGuard(guardInAppLink);

  // 目前無法使用的引擎不提供新增；已存在的項目仍會出現在清單中
  const apiTypes = useMemo(
    () =>
      OPT_ADDABLE_TRANS_TYPES.map((type) => ({
        type,
        label: type,
      })),
    []
  );

  const apiItems = useMemo(
    () => transApis.map((api) => ({ api })),
    [transApis]
  );

  const apiSlugList = useMemo(
    () => apiItems.map(({ api }) => api.apiSlug),
    [apiItems]
  );

  const checkedApiSlugSet = useMemo(
    () => new Set(checkedApiSlugs),
    [checkedApiSlugs]
  );

  const checkedApiCount = checkedApiSlugs.length;
  const hasCheckedApis = checkedApiCount > 0;
  const allApisChecked =
    apiItems.length > 0 && checkedApiCount === apiItems.length;

  // 一打開先選：網址指定的服務（「填入金鑰」帶來的 ?api=）> 全域規則正在用的 > 清單第一個。
  // 全域規則從 storage 讀（一次、很快）；讀到之前除非網址有指定，先不選，避免先跳到第一個再跳走
  const [requestedApiSlug] = useState(() =>
    readRequestedApiSlug(window.location.hash)
  );
  const [inUseApiSlug, setInUseApiSlug] = useState(null);
  const alert = useAlert();
  const { setting } = useSetting();
  const fallbackActive = isKeyFallbackActive(setting);

  // 網頁翻譯（全域規則）選的服務現在的狀況，給表單上方的提醒用：
  // 還沒有金鑰（改用 Google 翻譯，或不送出）、或已經不在清單裡。一切正常、還沒讀到規則時是 null
  const pagesStatus = useMemo(() => {
    if (!inUseApiSlug || transApis.length === 0) {
      return null;
    }
    const inUseApi = transApis.find((api) => api.apiSlug === inUseApiSlug);
    if (!inUseApi) {
      return { status: PAGES_STATUS_GONE, fallback: fallbackActive };
    }
    const keyStatus = describeMissingKey(inUseApi, fallbackActive);
    if (!keyStatus) {
      return null;
    }
    return {
      status: keyStatus.status,
      inUseName:
        keyStatus.status === KEY_STATUS_FALLBACK
          ? keyStatus.fromApiName
          : keyStatus.apiName,
    };
  }, [fallbackActive, inUseApiSlug, transApis]);

  // 「用這個服務翻譯網頁」：把全域規則（*）的翻譯服務換成這個；個人規則、訂閱規則不動
  const handleUseForPages = useCallback(
    async (apiSlug, apiName) => {
      try {
        const rules = (await getRulesWithDefault()) || [];
        let found = false;
        const next = rules.map((rule) => {
          if (rule?.pattern !== GLOBAL_KEY) {
            return rule;
          }
          found = true;
          return { ...rule, apiSlug };
        });
        if (!found) {
          throw new Error("global rule not found");
        }
        await setRules(next);
        debounceSyncMeta(KV_RULES_KEY);
        setInUseApiSlug(apiSlug);
        alert.success(
          i18n("api_use_for_pages_done").replace("{name}", apiName)
        );
      } catch (err) {
        kissLog("use api for pages", err);
        alert.error(i18n("api_use_for_pages_failed"));
      }
    },
    [alert, i18n]
  );
  useEffect(() => {
    let alive = true;
    // 包一層 Promise：讀取同步丟錯或回傳非 Promise 時一樣走 catch，不會讓整頁壞掉
    Promise.resolve()
      .then(() => getRulesWithDefault())
      .then((rules) => {
        const globalRule = (rules || []).find(
          (rule) => rule?.pattern === GLOBAL_KEY
        );
        alive && setInUseApiSlug(globalRule?.apiSlug || "");
      })
      .catch(() => alive && setInUseApiSlug(""));
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (apiItems.length === 0) {
      setSelectedApiSlug("");
      return;
    }

    const selectedApiExists = apiItems.some(
      ({ api }) => api.apiSlug === selectedApiSlug
    );
    if (selectedApiExists) {
      return;
    }
    const requestedExists = apiSlugList.includes(requestedApiSlug);
    if (inUseApiSlug === null && !requestedExists) {
      return;
    }
    scrollToSelectedRef.current = requestedExists ? "form" : "list";
    setSelectedApiSlug(
      pickInitialApiSlug(apiSlugList, {
        requested: requestedApiSlug,
        inUse: inUseApiSlug || "",
      })
    );
  }, [apiItems, apiSlugList, selectedApiSlug, requestedApiSlug, inUseApiSlug]);

  const scrollToSelected = useCallback((apiSlug) => {
    const target = scrollToSelectedRef.current;
    const list = apiListRef.current;
    const form = detailPanelRef.current;
    if (!target || !list || !form) {
      return;
    }
    scrollToSelectedRef.current = "";
    Array.from(list.querySelectorAll("[data-api-slug]"))
      .find((el) => el.getAttribute("data-api-slug") === apiSlug)
      ?.scrollIntoView?.({ block: "nearest" });
    // 視窗窄時表單排在整份清單下面：只捲清單的話，看不出已經換成那個服務、也找不到要填的欄位
    const formIsBelowList =
      form.getBoundingClientRect().top >= list.getBoundingClientRect().bottom;
    if (target === "form" && formIsBelowList) {
      form.scrollIntoView?.({ block: "start" });
    }
  }, []);

  useEffect(() => {
    if (selectedApiSlug) {
      scrollToSelected(selectedApiSlug);
    }
  }, [selectedApiSlug, scrollToSelected]);

  useEffect(() => {
    setCheckedApiSlugs((prev) => {
      if (prev.length === 0) {
        return prev;
      }

      const apiSlugSet = new Set(apiSlugList);
      const next = prev.filter((apiSlug) => apiSlugSet.has(apiSlug));

      return next.length === prev.length ? prev : next;
    });
  }, [apiSlugList]);

  const selectedApiItem = useMemo(
    () => apiItems.find(({ api }) => api.apiSlug === selectedApiSlug),
    [apiItems, selectedApiSlug]
  );

  useLayoutEffect(() => {
    detailPanelRef.current?.scrollTo({ top: 0 });
  }, [selectedApiSlug]);

  const handleSelectApi = useCallback(
    (apiSlug) => {
      if (apiSlug === selectedApiSlug) {
        return;
      }
      runAfterUnsavedCheck(() => setSelectedApiSlug(apiSlug), "switch");
    },
    [runAfterUnsavedCheck, selectedApiSlug]
  );

  // 人已經在這一頁時又點了「?api=」的連結（頁首搜尋到的翻譯服務）：換到那個服務。
  // 一打開就帶著的那一次由上面的「一打開先選」處理
  const handledLocationRef = useRef(location);
  useEffect(() => {
    if (handledLocationRef.current === location) {
      return;
    }
    handledLocationRef.current = location;
    const confirmed = linkConfirmedRef.current;
    linkConfirmedRef.current = false;
    const apiSlug = readRequestedApiSlug(location?.search);
    if (!apiSlugList.includes(apiSlug)) {
      return;
    }
    scrollToSelectedRef.current = "form";
    if (confirmed) {
      // 已經問過「還沒儲存」了，不再問第二次；表單重新載入，選了「捨棄」的修改才會真的不見
      setSelectedApiSlug(apiSlug);
      setDetailKey((key) => key + 1);
    } else {
      handleSelectApi(apiSlug);
    }
    // 本來就選著它：上面沒有東西會變，直接捲過去
    if (apiSlug === selectedApiSlug) {
      scrollToSelected(apiSlug);
    }
  }, [
    location,
    apiSlugList,
    selectedApiSlug,
    handleSelectApi,
    scrollToSelected,
  ]);

  const [anchorEl, setAnchorEl] = useState(null);
  const open = Boolean(anchorEl);

  const handleClick = (event) => {
    setAnchorEl(event.currentTarget);
  };

  const handleClose = () => {
    setAnchorEl(null);
  };

  const handleMenuItemClick = (apiType) => {
    addApi(apiType);
    handleClose();
  };

  const handleCheckApi = useCallback((event, apiSlug) => {
    event.stopPropagation();
    setCheckedApiSlugs((prev) =>
      prev.includes(apiSlug)
        ? prev.filter((item) => item !== apiSlug)
        : [...prev, apiSlug]
    );
  }, []);

  const handleToggleAllApis = useCallback(() => {
    setCheckedApiSlugs((prev) =>
      apiSlugList.length > 0 && prev.length === apiSlugList.length
        ? []
        : apiSlugList
    );
  }, [apiSlugList]);

  const handleToggleBulkMode = useCallback(() => {
    setBulkMode((prev) => {
      if (prev) {
        setCheckedApiSlugs([]);
      }

      return !prev;
    });
  }, []);

  // 批次操作會重載右側表單，未儲存的修改要先詢問
  const handlePinCheckedApis = useCallback(() => {
    runAfterUnsavedCheck(() => {
      pinApis(checkedApiSlugs);
      setDetailKey((key) => key + 1);
    });
  }, [checkedApiSlugs, pinApis, runAfterUnsavedCheck]);

  const handleEnableCheckedApis = useCallback(() => {
    runAfterUnsavedCheck(() => {
      enableApis(checkedApiSlugs);
      setDetailKey((key) => key + 1);
    });
  }, [checkedApiSlugs, enableApis, runAfterUnsavedCheck]);

  const handleDisableCheckedApis = useCallback(() => {
    runAfterUnsavedCheck(() => {
      disableApis(checkedApiSlugs);
      setDetailKey((key) => key + 1);
    });
  }, [checkedApiSlugs, disableApis, runAfterUnsavedCheck]);

  const confirmDeleteCheckedApis = useCallback(async () => {
    // 選取的服務裡有正在使用的：確認框逐一列出哪些地方在用、刪除後會怎樣
    const targets = await readApiUsages(
      transApis
        .filter((api) => checkedApiSlugs.includes(api.apiSlug))
        .map((api) => ({
          apiSlug: api.apiSlug,
          name: api.apiName || api.apiSlug,
        })),
      setting
    );
    const isConfirmed = await confirm({
      message: buildApiDeleteMessage({
        i18n,
        question: i18n(
          "delete_selected_apis_confirm",
          "Delete {count} selected interfaces?"
        ).replace("{count}", checkedApiCount),
        targets,
        fallbackActive,
      }),
      confirmText: i18n("delete"),
      cancelText: i18n("cancel"),
      danger: true,
    });

    if (isConfirmed) {
      deleteApis(checkedApiSlugs);
      setCheckedApiSlugs([]);
      setDetailKey((key) => key + 1);
    }
  }, [
    checkedApiCount,
    checkedApiSlugs,
    confirm,
    deleteApis,
    fallbackActive,
    i18n,
    setting,
    transApis,
  ]);

  const handleDeleteCheckedApis = useCallback(() => {
    runAfterUnsavedCheck(confirmDeleteCheckedApis);
  }, [confirmDeleteCheckedApis, runAfterUnsavedCheck]);

  const handleAlphaSort = useCallback(() => {
    runAfterUnsavedCheck(() => {
      const newDir = alphaSortDir === "asc" ? "desc" : "asc";
      setAlphaSortDir(newDir);
      setDetailKey((k) => k + 1);
      alphaSortApis(newDir);
    });
  }, [alphaSortApis, alphaSortDir, runAfterUnsavedCheck]);

  const handleDragStart = useCallback((event, apiSlug) => {
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", apiSlug);
    setDraggingApiSlug(apiSlug);
  }, []);

  const handleDragOver = useCallback(
    (event, apiSlug) => {
      if (!draggingApiSlug || draggingApiSlug === apiSlug) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      setDragOverApiSlug(apiSlug);
    },
    [draggingApiSlug]
  );

  const handleDrop = useCallback(
    (event, apiSlug) => {
      event.preventDefault();
      const activeSlug =
        draggingApiSlug || event.dataTransfer.getData("text/plain");

      // 重排會重建每個 api 物件，右側表單隨之重設，未儲存的修改要先詢問
      if (activeSlug && activeSlug !== apiSlug) {
        runAfterUnsavedCheck(() => reorderApis(activeSlug, apiSlug));
      }

      setDraggingApiSlug("");
      setDragOverApiSlug("");
    },
    [draggingApiSlug, reorderApis, runAfterUnsavedCheck]
  );

  const handleDragEnd = useCallback(() => {
    setDraggingApiSlug("");
    setDragOverApiSlug("");
  }, []);

  return (
    // md 以上撐滿 ContentShell 的外框（見 fillViewport.js），md 以下維持整頁捲動
    <Box sx={FILL_COLUMN_SX}>
      <Stack spacing={3} sx={FILL_ITEM_SX}>
        <Alert severity="info">
          {/* 第一次來的人最需要的是步驟，放在最前面加粗；其餘是給進階使用者的補充 */}
          <Typography
            variant="body2"
            component="p"
            sx={{ fontWeight: 600, mb: 0.5 }}
          >
            {i18n("api_quick_start")}
          </Typography>
          {i18n("about_api")}
          <br />
          {i18n("about_api_2")}
          <br />
          {i18n("about_api_3")}
          <Link
            href="https://github.com/gaopei0924/cocogo/blob/dev/custom-api_v2.md"
            target="_blank"
          >
            {i18n("goto_custom_api_example")}
          </Link>
        </Alert>

        <Box>
          <Stack
            direction="row"
            alignItems="center"
            spacing={2}
            useFlexGap
            flexWrap="wrap"
          >
            <Button
              size="small"
              id="add-api-button"
              variant="contained"
              onClick={handleClick}
              aria-controls={open ? "add-api-menu" : undefined}
              aria-haspopup="true"
              aria-expanded={open ? "true" : undefined}
              endIcon={<KeyboardArrowDownIcon />}
              startIcon={<AddIcon />}
            >
              {i18n("add")}
            </Button>
            <Button
              size="small"
              variant="outlined"
              onClick={handleAlphaSort}
              startIcon={<SwapVertIcon />}
            >
              {i18n("sort_alphabetically")}
            </Button>
            <Button
              size="small"
              variant={bulkMode ? "contained" : "outlined"}
              onClick={handleToggleBulkMode}
            >
              {i18n("bulk_actions")}
            </Button>
            {bulkMode && (
              <Stack direction="row" spacing={1} useFlexGap flexWrap="wrap">
                <Button
                  size="small"
                  variant="outlined"
                  disabled={apiItems.length === 0}
                  onClick={handleToggleAllApis}
                >
                  {allApisChecked ? i18n("deselect_all") : i18n("select_all")}
                </Button>
                <Button
                  size="small"
                  variant="outlined"
                  disabled={!hasCheckedApis}
                  onClick={handlePinCheckedApis}
                  startIcon={<PushPinIcon />}
                >
                  {i18n("pin_to_top")}
                </Button>
                <Button
                  size="small"
                  variant="outlined"
                  disabled={!hasCheckedApis}
                  onClick={handleEnableCheckedApis}
                  startIcon={<CheckCircleOutlineIcon />}
                >
                  {i18n("enable")}
                </Button>
                <Button
                  size="small"
                  variant="outlined"
                  disabled={!hasCheckedApis}
                  onClick={handleDisableCheckedApis}
                  startIcon={<BlockIcon />}
                >
                  {i18n("disable")}
                </Button>
                <Button
                  size="small"
                  variant="outlined"
                  color="error"
                  disabled={!hasCheckedApis}
                  onClick={handleDeleteCheckedApis}
                  startIcon={<DeleteIcon />}
                >
                  {i18n("delete")}
                </Button>
              </Stack>
            )}
          </Stack>
          <Menu
            id="add-api-menu"
            anchorEl={anchorEl}
            open={open}
            onClose={handleClose}
            MenuListProps={{
              "aria-labelledby": "add-api-button",
            }}
          >
            {apiTypes.map((apiOption) => (
              <MenuItem
                key={apiOption.type}
                onClick={() => handleMenuItemClick(apiOption.type)}
                sx={{ gap: 1 }}
              >
                <ApiProviderIcon apiType={apiOption.type} />
                <Box component="span" sx={{ flex: 1 }}>
                  {apiOption.label}
                </Box>
                {API_SPE_TYPES.sponsors.has(apiOption.type) && (
                  <StarIcon color="warning" sx={{ marginLeft: "0.2em" }} />
                )}
              </MenuItem>
            ))}
          </Menu>
        </Box>

        <Box
          sx={{
            display: "flex",
            flexDirection: { xs: "column", md: "row" },
            border: 1,
            borderColor: "divider",
            borderRadius: 1,
            overflow: "hidden",
            // 高度交給 ContentShell 的外框：吃下剩餘高度，左右兩欄各自捲動
            ...FILL_ITEM_SX,
          }}
        >
          <Box
            sx={(theme) => ({
              width: { xs: "100%", md: 280 },
              flex: { xs: "0 0 auto", md: "0 0 280px" },
              height: { md: "100%" },
              overflowY: "auto",
              borderRight: {
                xs: 0,
                md: `1px solid ${theme.palette.divider}`,
              },
              borderBottom: {
                xs: `1px solid ${theme.palette.divider}`,
                md: 0,
              },
            })}
          >
            <List disablePadding ref={apiListRef} data-setting="apiList">
              {apiItems.map(({ api }) => (
                <ApiListItem
                  key={api.apiSlug}
                  api={api}
                  selected={api.apiSlug === selectedApiSlug}
                  inUse={api.apiSlug === inUseApiSlug}
                  hasKey={hasUserApiKey(api)}
                  bulkMode={bulkMode}
                  checked={checkedApiSlugSet.has(api.apiSlug)}
                  dragging={api.apiSlug === draggingApiSlug}
                  dragOver={api.apiSlug === dragOverApiSlug}
                  onSelect={() => handleSelectApi(api.apiSlug)}
                  onCheck={handleCheckApi}
                  onDragStart={(event) => handleDragStart(event, api.apiSlug)}
                  onDragOver={(event) => handleDragOver(event, api.apiSlug)}
                  onDrop={(event) => handleDrop(event, api.apiSlug)}
                  onDragEnd={handleDragEnd}
                />
              ))}
            </List>
          </Box>
          <Box
            ref={detailPanelRef}
            sx={{
              flex: 1,
              minWidth: 0,
              // 底部不留內距，讓固定在底部的操作列貼齊面板邊緣
              px: 2,
              pt: 2,
              pb: 0,
              scrollMarginTop: 48, // 捲到表單時不要被固定的頁首蓋住
              boxSizing: "border-box",
              height: { md: "100%" },
              overflowY: { md: "auto" },
              scrollbarGutter: { md: "stable" },
              overscrollBehavior: "contain",
            }}
          >
            {selectedApiItem && (
              <ApiFields
                ref={apiFieldsRef}
                key={detailKey}
                apiSlug={selectedApiItem.api.apiSlug}
                deleteApi={deleteApi}
                copyApi={copyApi}
                inUse={selectedApiItem.api.apiSlug === inUseApiSlug}
                onUseForPages={
                  inUseApiSlug === null ? undefined : handleUseForPages
                }
                pagesStatus={pagesStatus}
              />
            )}
          </Box>
        </Box>
      </Stack>
      <UnsavedChangesDialog
        open={pendingAction.open}
        apiName={pendingAction.apiName}
        kind={pendingAction.kind}
        onSave={handlePendingSave}
        onDiscard={handlePendingDiscard}
        onCancel={handlePendingCancel}
      />
    </Box>
  );
}
