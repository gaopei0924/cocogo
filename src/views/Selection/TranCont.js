import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import CircularProgress from "@mui/material/CircularProgress";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";
import { useEffect, useMemo, useState } from "react";
import { apiTranslate } from "../../apis";
import { getKeyFallbackInfo, needsKeyFallback } from "../../apis/keyFallback";
import {
  API_SPE_TYPES,
  OPT_TRANS_BUILTINAI,
  OPT_TRANS_GOOGLE,
  OPT_TRANS_GOOGLE_2,
  isKeyFallbackActive,
} from "../../config";
import { useI18n } from "../../hooks/I18n";
import { useSetting } from "../../hooks/Setting";
import { fromGoogle2Text, toGoogle2Text } from "../../libs/google2Text";
import { TRANBOX_RESULT_PROPS } from "../../libs/tranboxResult";
import { kissLog } from "../../libs/log";
import {
  formatServiceErrorLog,
  formatServiceErrorText,
} from "../../libs/pageErrorText";
import { canRetryServiceError } from "../../libs/serviceRetry";
import CopyBtn from "./CopyBtn";
import RetryBtn from "./RetryBtn";

/**
 * 判断划词翻译结果是否允许进行可见的流式渲染。
 *
 * @param {Object} apiSetting 翻译接口配置。
 * @returns {boolean} 当前接口是否应把增量 chunk 直接写入划词翻译输出框。
 */
const canRenderStream = (apiSetting) =>
  Boolean(
    apiSetting?.useStream &&
      API_SPE_TYPES.stream.has(apiSetting.apiType) &&
      (apiSetting.streamRenderMode || "disabled") !== "disabled"
  );

/**
 * 归一化流式回调中的文本载荷。
 *
 * @param {string|string[]} text 流式回调返回的局部文本或最终翻译结果。
 * @returns {string} 可直接写入 UI 的译文字符串。
 */
const normalizeChunkText = (text) => {
  if (Array.isArray(text)) {
    return text[0] || "";
  }

  return text || "";
};

/**
 * Google2 使用 translateHtml，原始换行会被当作普通 HTML 空白折叠。
 * 文本翻译场景用显式 br 标签保留换行数量。
 *
 * @param {string} text 原始待翻译文本。
 * @param {string} apiType 翻译接口类型。
 * @returns {string} 发送给翻译接口的文本。
 */
const normalizeRequestText = (text, apiType) =>
  apiType === OPT_TRANS_GOOGLE_2 ? toGoogle2Text(text) : text;

/**
 * 依各家接口的回傳格式整理譯文（實體解碼、換行還原等）。
 *
 * @param {string} text 翻译接口返回的文本。
 * @param {string} apiType 翻译接口类型。
 * @param {string} sourceText 原始待翻译文本。
 * @returns {string} 整理後的译文。
 */
const normalizeApiTranslationText = (text, apiType, sourceText) => {
  const normalizedText = normalizeChunkText(text);
  if (apiType === OPT_TRANS_GOOGLE_2) {
    return fromGoogle2Text(normalizedText);
  }

  if (apiType === OPT_TRANS_GOOGLE) {
    return normalizedText.replace(/[\t ]*(\r\n|\r|\n)[\t ]*/g, "\n");
  }

  if (API_SPE_TYPES.ai.has(apiType) && /\r\n|\r|\n/.test(sourceText)) {
    return normalizedText.replace(/\\r\\n|\\n|\\r/g, "\n");
  }

  return normalizedText;
};

/**
 * 把 \r\n 與單獨的 \r 統一成 \n。
 * 譯文改用一般區塊顯示後，CSS 會把 \r 當成空白，不會換行；
 * 舊的 textarea 會自動正規化，所以這裡要自己做，畫面與複製內容才會一致。
 *
 * @param {string} text 譯文。
 * @returns {string} 換行統一為 \n 的譯文。
 */
const unifyLineBreaks = (text) => text.replace(/\r\n?/g, "\n");

/**
 * 将接口响应转换为可直接显示和复制的纯文本。
 *
 * @param {string} text 翻译接口返回的文本。
 * @param {string} apiType 翻译接口类型。
 * @param {string} sourceText 原始待翻译文本。
 * @returns {string} 供文本 UI 使用的译文。
 */
const normalizeTranslationText = (text, apiType, sourceText) =>
  unifyLineBreaks(normalizeApiTranslationText(text, apiType, sourceText));

/**
 * BuiltinAI does not preserve input line breaks reliably. Translate each
 * non-empty text fragment separately, then rejoin the original separators.
 *
 * @param {string} text Original text to translate.
 * @param {Function} translate Translation function for one text fragment.
 * @returns {Promise<{trText: string}>} Rejoined translated text.
 */
const translateBuiltinText = async (text, translate) => {
  const parts = text.split(/(\r\n|\r|\n)/);
  const translatedParts = await Promise.all(
    parts.map(async (part, index) => {
      if (index % 2 === 1 || !part.trim()) {
        return part;
      }

      const result = await translate(part);
      return result.trText;
    })
  );

  return { trText: translatedParts.join("") };
};

/**
 * 改用 Google 翻譯備援時的服務說明，例如「Google 翻譯（OpenAI 尚未設定金鑰）」。
 * 用函式替換，服務名稱裡的 $& 之類字元才不會被當成替換語法。
 *
 * @param {Function} i18n 介面文案函式。
 * @param {{fromApiName: string}} keyFallback getKeyFallbackInfo 回傳的備援說明。
 * @returns {string} 服務說明。
 */
const formatKeyFallbackLabel = (i18n, keyFallback) =>
  i18n("key_fallback_service").replace("{name}", () => keyFallback.fromApiName);

// 服務說明的文字樣式（與上方的服務名稱一致）
const SERVICE_LABEL_SX = { fontSize: 12, color: "text.secondary" };

// 譯文閱讀區塊的文字樣式：中文需要比預設寬鬆的行高；pre-wrap 保留換行與空白，
// 讓畫面上看到的內容和複製出去的完全一致。
const TRANSLATION_TEXT_SX = {
  fontSize: 15,
  lineHeight: 1.75,
  whiteSpace: "pre-wrap",
  wordBreak: "break-word",
};

/**
 * 譯文閱讀區塊。帶上標記，劃詞流程才會把這裡的選字當成閱讀或複製而略過。
 *
 * @param {Object} props 组件参数。
 * @param {string} props.text 譯文。
 * @param {string} props.lang 目標語言代碼。
 * @returns {JSX.Element} 譯文區塊。
 */
function TranslationText({ text, lang }) {
  return (
    <Typography
      component="div"
      lang={lang}
      sx={TRANSLATION_TEXT_SX}
      {...TRANBOX_RESULT_PROPS}
    >
      {text}
    </Typography>
  );
}

/**
 * 单个划词翻译结果组件，负责发起指定服务商的翻译请求并渲染译文。
 *
 * @param {Object} props 组件参数。
 * @param {string} props.text 需要翻译的原始文本。
 * @param {string} props.fromLang 源语言代码。
 * @param {string} props.toLang 目标语言代码。
 * @param {string} props.apiSlug 选用的翻译 API 唯一标识。
 * @param {Array<Object>} props.transApis 可用翻译 API 配置列表。
 * @param {boolean} [props.simpleStyle=false] 是否使用极简文本样式渲染。
 * @returns {JSX.Element|null} 单个翻译服务商的结果视图。
 */
export default function TranCont({
  text,
  fromLang,
  toLang,
  apiSlug,
  transApis,
  simpleStyle = false,
}) {
  const i18n = useI18n();
  const { setting } = useSetting();
  // 使用者在基本設定關掉、或還沒同意使用第三方服務時，沒填金鑰的服務直接報錯，不把文字改送 Google
  const fallbackOnMissingKey = isKeyFallbackActive(setting);
  const [trText, setTrText] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  // 按「重試」時加一，讓下面的翻譯 effect 用同一個服務、同一段文字再送一次（失敗的結果不會進快取）
  const [retryNonce, setRetryNonce] = useState(0);

  // 根据 slug 找到当前组件实例负责调用的翻译接口配置。
  const apiSetting = useMemo(
    () => transApis.find((api) => api.apiSlug === apiSlug),
    [transApis, apiSlug]
  );
  // 🔒 翻譯框在網頁讀得到的 open shadow root 裡：error 存原始錯誤，畫面只顯示狀態碼與簡短說明
  const errorText = error
    ? formatServiceErrorText(error, { i18n, apiSetting })
    : "";
  const retryButton =
    error && canRetryServiceError(error) ? (
      <RetryBtn
        serviceName={apiSetting?.apiName}
        onRetry={() => {
          // 同一次渲染就收起按鈕、顯示載入中：連按兩下也只會再送一次
          setError("");
          setLoading(true);
          setRetryNonce((nonce) => nonce + 1);
        }}
      />
    ) : null;

  // 送出前就決定會不會改用 Google 翻譯（與 apiTranslate 同一個判斷），
  // 文字一送出就往 Google 去了，載入中與翻譯失敗時也要標出實際送往的服務
  const keyFallback = useMemo(
    () => getKeyFallbackInfo(apiSetting, fallbackOnMissingKey),
    [apiSetting, fallbackOnMissingKey]
  );
  // 設定頁改了任何一個服務，開著的翻譯框整份 transApis 都會換成新的物件（見 libs/tranbox.js）：
  // 翻譯只看這一欄服務的設定內容有沒有變，別的服務改了設定時，這一欄不重新送出（不重複計費）
  const apiSettingKey = JSON.stringify(apiSetting || {});
  // 「缺金鑰時改用 Google」只影響沒填金鑰的服務：設定頁切換「使用第三方服務」或這個開關時，
  // 有金鑰的欄位送出的內容完全一樣，不中斷、不重送（串流不會被切斷重新計費）；
  // 沒填金鑰的欄位會改送 Google 或改成不送出，才重新翻譯
  const fallbackRouteKey = needsKeyFallback(apiSetting)
    ? Boolean(fallbackOnMissingKey)
    : null;

  useEffect(() => {
    if (!text?.trim() || !apiSetting) {
      setTrText("");
      setLoading(false);
      setError("");
      return;
    }

    let active = true;
    const controller = new AbortController();
    const enableStreamRender = canRenderStream(apiSetting);

    /**
     * 接收底层翻译队列吐出的流式增量文本，并同步到当前输出框。
     *
     * @param {Object} chunk 流式翻译分块。
     * @param {string|string[]} chunk.text 当前分块中已经解析出的译文。
     */
    const handleStreamChunk = enableStreamRender
      ? ({ text: chunkText }) => {
          // 旧请求被切换或取消后，晚到的流式分块不能再覆盖当前划词结果。
          if (!active || controller.signal.aborted) {
            return;
          }

          const nextText = normalizeTranslationText(
            chunkText,
            apiSetting.apiType,
            text
          );
          if (nextText) {
            setTrText(nextText);
          }
        }
      : undefined;

    (async () => {
      try {
        setLoading(true);
        setTrText("");
        setError("");

        const translate = (requestText) =>
          apiTranslate({
            text: requestText,
            fromLang,
            toLang,
            apiSetting,
            fallbackOnMissingKey,
            onStreamChunk: handleStreamChunk,
            // 将组件生命周期的取消信号下传，避免划词内容变化后旧请求继续占用网络与回写 UI。
            signal: controller.signal,
          });
        const { trText } =
          apiSetting.apiType === OPT_TRANS_BUILTINAI
            ? await translateBuiltinText(text, translate)
            : await translate(normalizeRequestText(text, apiSetting.apiType));

        if (active) {
          setTrText(normalizeTranslationText(trText, apiSetting.apiType, text));
        }
      } catch (err) {
        if (err?.name === "AbortError") {
          return;
        }

        if (active) {
          kissLog(
            "selection translate error: ",
            formatServiceErrorLog(err, { apiSetting })
          );
          // 沒帶內容的 rejection 也要顯示「翻譯失敗」
          setError(err || new Error());
        }
      } finally {
        if (active) {
          setLoading(false);
        }
      }
    })();

    return () => {
      active = false;
      // 组件卸载或依赖变化时主动中止请求，确保后台流式连接不会继续为旧划词结果推送数据。
      controller.abort();
    };
    // apiSetting 本身不放進依賴：內容一樣、只是換了新物件時不重送（見上面的 apiSettingKey）；
    // fallbackOnMissingKey 也只在這一欄真的會改走別的路時才重送（見上面的 fallbackRouteKey）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, fromLang, toLang, apiSettingKey, fallbackRouteKey, retryNonce]);

  if (!apiSetting) {
    return null;
  }

  const fallbackLabel = keyFallback
    ? formatKeyFallbackLabel(i18n, keyFallback)
    : "";
  const serviceLabel = `${i18n("translated_text")} · ${
    fallbackLabel || apiSetting.apiName
  }`;

  // 串流中途失敗時保留已收到的譯文，錯誤提示接在下方，畫面與複製內容才一致
  if (simpleStyle) {
    return (
      <Box>
        {trText ? (
          <Stack direction="row" spacing={1} alignItems="flex-start">
            {loading && (
              <CircularProgress
                size={12}
                sx={{ flex: "0 0 auto", mt: "0.45em" }} // 對齊 1.75 行高的第一行中線
              />
            )}
            <TranslationText text={trText} lang={toLang} />
          </Stack>
        ) : loading ? (
          <CircularProgress size={16} />
        ) : null}
        {/* 精簡樣式不顯示服務名稱，但文字改送 Google 時仍要讓使用者知道 */}
        {fallbackLabel && (
          <Typography
            variant="caption"
            component="div"
            sx={{ ...SERVICE_LABEL_SX, mt: 0.5 }}
          >
            {fallbackLabel}
          </Typography>
        )}
        {error && (
          <Alert severity="error" sx={{ mt: trText ? 1 : 0 }}>
            {errorText}
          </Alert>
        )}
        {retryButton}
      </Box>
    );
  }

  return (
    <Box
      sx={{
        border: 1,
        borderColor: "divider",
        borderRadius: "10px",
        px: 1.5,
        pt: 0.5,
        pb: 1.5,
      }}
    >
      {/* 上方一列：服務名稱與載入狀態，右邊放複製鈕 */}
      <Stack
        direction="row"
        alignItems="center"
        justifyContent="space-between"
        spacing={1}
        sx={{ minHeight: 32 }}
      >
        <Stack
          direction="row"
          alignItems="center"
          spacing={1}
          sx={{ minWidth: 0 }}
        >
          {/* 改用 Google 翻譯備援時標出實際翻譯的服務；太長被截斷時滑過可看完整說明 */}
          <Typography
            variant="caption"
            noWrap
            title={serviceLabel}
            sx={SERVICE_LABEL_SX}
          >
            {serviceLabel}
          </Typography>
          {loading && <CircularProgress size={12} />}
        </Stack>
        {/* 复制当前译文；流式渲染期间复制到的是已经到达的部分文本。 */}
        <CopyBtn text={trText} title={i18n("copy")} />
      </Stack>

      {trText && <TranslationText text={trText} lang={toLang} />}
      {error && (
        <Alert severity="error" sx={{ py: 0, mt: trText ? 1 : 0 }}>
          {errorText}
        </Alert>
      )}
      {retryButton}
    </Box>
  );
}
