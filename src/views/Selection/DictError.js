import Alert from "@mui/material/Alert";
import { useI18n } from "../../hooks/I18n";
import RetryBtn from "./RetryBtn";

/**
 * 字典連不上時的說明：寫出是哪一個字典（同一個框裡還有翻譯、AI 字典與英文建議），下面放「重試」。
 * 原始錯誤由查詢的元件寫進 kissLog，不放到畫面上（翻譯框在網頁讀得到的 open shadow root 裡）。
 * 不多包一層元素：按下「重試」後焦點會移到外層（見 RetryBtn），那一層在重新查詢時要還在。
 *
 * @param {Object} props
 * @param {string} props.nameKey 字典名稱的文案 key
 * @param {Function} props.onRetry 按下「重試」時呼叫
 */
export default function DictError({ nameKey, onRetry }) {
  const i18n = useI18n();
  const name = i18n(nameKey);
  return (
    <>
      <Alert severity="error">
        {i18n("dict_source_failed").replace("{0}", () => name)}
      </Alert>
      <RetryBtn onRetry={onRetry} serviceName={name} />
    </>
  );
}
