import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import CircularProgress from "@mui/material/CircularProgress";
import Typography from "@mui/material/Typography";
import { useEffect, useState } from "react";
import ReactMarkdown from "react-markdown";
import { apiDict } from "../../apis";
import { useI18n } from "../../hooks/I18n";
import { kissLog } from "../../libs/log";
import {
  formatServiceErrorLog,
  formatServiceErrorText,
} from "../../libs/pageErrorText";
import { canRetryServiceError } from "../../libs/serviceRetry";
import { BrowserTtsBtn } from "./AudioBtn";
import CopyBtn from "./CopyBtn";
import RetryBtn from "./RetryBtn";

const pendingRequests = new Map();

/**
 * 某個元件不再等這個請求時呼叫：等這一輪 effect 跑完，沒有任何元件在等了才取消。
 * React 換字、關框時先跑舊 effect 的清理、再跑新的 effect（StrictMode 也會連跑兩次），
 * 同一個請求被下一次 effect 接手時不能取消，否則接手的元件只會拿到取消、什麼都不顯示。
 * 取消後立刻從 pendingRequests 拿掉，之後同一個字再查會重新送出。
 * 取消代表還沒生成完的字典不會存進快取；有人還在等時照舊跑完。
 *
 * @param {string} requestKey 請求去重 Key
 * @param {Object} pending pendingRequests 裡的項目
 */
function releasePending(requestKey, pending) {
  queueMicrotask(() => {
    if (pending.settled || pending.subscribers.size > 0) {
      return;
    }
    if (pendingRequests.get(requestKey) === pending) {
      pendingRequests.delete(requestKey);
    }
    pending.controller.abort();
  });
}

/**
 * 生成 AI 词典请求去重 Key。
 *
 * 同一翻译框在 React 重渲染或 StrictMode 下可能短时间触发重复请求。
 * 用完整输入、语言、接口配置和上下文共同参与去重，避免串用不同语境结果。
 */
function getRequestKey({ text, fromLang, toLang, apiSettingKey, context }) {
  return JSON.stringify({
    text,
    fromLang,
    toLang,
    apiSettingKey,
    context,
  });
}

/**
 * AI 词典结果展示组件。
 *
 * 组件负责请求去重、流式 Markdown 增量展示、错误提示、复制按钮和发音按钮。
 * 具体词典生成逻辑统一委托给 `apiDict`，保持 UI 层只处理展示状态。
 */
export default function AiDictCont({
  text,
  fromLang,
  speechLang,
  toLang,
  apiSetting,
  context = "",
}) {
  const i18n = useI18n();
  const [markdown, setMarkdown] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  // 按「重試」時加一，讓下面的 effect 再送一次（失敗的請求已經從 pendingRequests 拿掉，也不會進快取）
  const [retryNonce, setRetryNonce] = useState(0);
  const apiSettingKey = JSON.stringify(apiSetting || {});

  useEffect(() => {
    if (!text?.trim() || !apiSetting?.apiSlug) {
      setMarkdown("");
      setLoading(false);
      setError("");
      return;
    }

    let active = true;
    const requestKey = getRequestKey({
      text,
      fromLang,
      toLang,
      apiSettingKey,
      context,
    });

    const handleStreamChunk = ({ markdown: chunkMarkdown }) => {
      if (active && chunkMarkdown) {
        setMarkdown(chunkMarkdown);
      }
    };

    setLoading(true);
    setMarkdown("");
    setError("");

    // 多个相同组件实例共享同一个进行中请求，减少 AI 接口重复调用。
    // 在 effect 裡同步登記：清理時才找得到這次登記的請求（見 releasePending）
    let pending = pendingRequests.get(requestKey);
    if (!pending) {
      const created = {
        subscribers: new Set(),
        promise: null,
        controller: new AbortController(),
        settled: false,
      };
      let request;
      try {
        request = Promise.resolve(
          apiDict({
            text,
            fromLang,
            toLang,
            apiSetting,
            context,
            onStreamChunk: (chunk) => {
              created.subscribers.forEach((subscriber) => subscriber(chunk));
            },
            // 換字或關框、而且沒有別的元件在等時取消，不讓舊的字典繼續生成、繼續花額度
            signal: created.controller.signal,
          })
        );
      } catch (err) {
        request = Promise.reject(err);
      }
      created.promise = request.finally(() => {
        created.settled = true;
        if (pendingRequests.get(requestKey) === created) {
          pendingRequests.delete(requestKey);
        }
      });
      pendingRequests.set(requestKey, created);
      pending = created;
    }
    pending.subscribers.add(handleStreamChunk);

    (async () => {
      try {
        const result = await pending.promise;

        if (active) {
          setMarkdown(result);
        }
      } catch (err) {
        if (err?.name === "AbortError") {
          return;
        }

        if (active) {
          kissLog(
            "ai dict error: ",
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
      pending.subscribers.delete(handleStreamChunk);
      releasePending(requestKey, pending);
    };
  }, [text, fromLang, toLang, apiSettingKey, context, retryNonce]); // eslint-disable-line react-hooks/exhaustive-deps

  // 🔒 詞典顯示在網頁讀得到的 open shadow root 裡：只顯示狀態碼與簡短說明，細節已記到 kissLog
  if (error) {
    return (
      <>
        <Alert severity="error">
          {formatServiceErrorText(error, { i18n, apiSetting })}
        </Alert>
        {canRetryServiceError(error) && (
          <RetryBtn
            onRetry={() => {
              // 同一次渲染就收起按鈕、顯示載入中：連按兩下也只會再送一次
              setError("");
              setLoading(true);
              setRetryNonce((nonce) => nonce + 1);
            }}
          />
        )}
      </>
    );
  }

  if (loading && !markdown) {
    return <CircularProgress size={16} />;
  }

  if (!markdown) {
    return null;
  }

  return (
    <Box
      sx={{
        position: "relative",
        pr: 8,
        "& > :first-of-type": { mt: 0 },
        "& > :last-child": { mb: 0 },
        "& h1, & h2, & h3, & h4, & h5, & h6": {
          fontSize: "1em",
          fontWeight: 700,
          lineHeight: 1.55,
          mt: 1.25,
          mb: 0.75,
        },
        "& p": { my: 1 },
        "& ul, & ol": { pl: 3, my: 1 },
        "& blockquote": {
          m: 0,
          pl: 1.5,
          borderLeft: "3px solid",
          borderColor: "divider",
          color: "text.secondary",
        },
        "& code": {
          px: 0.5,
          py: 0.1,
          borderRadius: 0.5,
          bgcolor: "action.hover",
        },
      }}
    >
      <Box
        sx={{
          position: "absolute",
          top: 0,
          right: 0,
          zIndex: 1,
          display: "flex",
          alignItems: "center",
        }}
      >
        <BrowserTtsBtn text={text} lang={speechLang || fromLang || "en-US"} />
        <CopyBtn text={markdown} title={i18n("copy")} />
      </Box>
      {loading && <CircularProgress size={12} sx={{ mr: 1 }} />}
      <Typography component="div">
        <ReactMarkdown>{markdown}</ReactMarkdown>
      </Typography>
    </Box>
  );
}
