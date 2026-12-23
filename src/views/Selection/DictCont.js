import { useState, useEffect, useMemo } from "react";
import Stack from "@mui/material/Stack";
import FavBtn from "./FavBtn";
import Typography from "@mui/material/Typography";
import CircularProgress from "@mui/material/CircularProgress";
import Divider from "@mui/material/Divider";
import CopyBtn from "./CopyBtn";
import DictError from "./DictError";
import { useAsyncNow } from "../../hooks/Fetch";
import { dictHandlers } from "./DictHandler";
import { useI18n } from "../../hooks/I18n";
import { kissLog } from "../../libs/log";

/**
 * 词典释义主体渲染组件
 *
 * @param {Object} props
 * @param {string} props.text - 查询词汇文本
 * @param {Function} props.setCopyText - 设置复制文本内容的回调
 * @param {Function} props.setRealWord - 记录词典中解析出来的真实词形原型
 * @param {Function} [props.onRealWord] - 見 DictCont
 * @param {Object} props.dict - 当前选中的词典处理器配置项
 */
function DictBody({ text, setCopyText, setRealWord, onRealWord, dict }) {
  const i18n = useI18n();
  // 使用 useAsyncNow 发起即时的异步词典查询请求
  // （useAsyncNow 只回傳這一次 text 的結果，換字時不會把上一個字的 data 套到新字上）
  const { loading, error, data, retry } = useAsyncNow(dict.apiFn, text);

  // 🔒 翻譯框在網頁讀得到的 open shadow root 裡：原始錯誤只寫進 kissLog，畫面只放一句說明
  useEffect(() => {
    if (error) {
      kissLog("dict lookup error: ", error);
    }
  }, [error]);

  // 当词典查询数据返回后，触发对原形词及待复制内容的回调更新
  useEffect(() => {
    if (!data) {
      return;
    }

    const realWord = dict.reWord(data) || text;
    const copyText = [realWord, dict.toText(data).join("\n")].join("\n");
    setRealWord(realWord);
    setCopyText(copyText);
    onRealWord?.({ text, realWord });
  }, [data, text, dict, setCopyText, setRealWord, onRealWord]);

  // 计算音频及翻译组件的渲染节点
  const uiAudio = useMemo(() => dict.uiAudio(data), [data, dict]);
  const uiTrans = useMemo(() => dict.uiTrans(data), [data, dict]);

  if (loading) {
    return <CircularProgress size={16} />;
  }

  if (error) {
    return <DictError nameKey={dict.nameKey} onRetry={retry} />;
  }

  if (!data) {
    return <Typography>{i18n("dict_not_found")}</Typography>;
  }

  return (
    <Typography component="div">
      {uiAudio}
      {uiTrans}
    </Typography>
  );
}

/**
 * 一個字、一個字典的查詢結果 (管理复制、收藏生词及词条顶栏)
 *
 * @param {Object} props
 * @param {string} props.text - 输入查询的单词或文本
 * @param {string} props.enDict - 选用的词典服务标识 (例如 "bing", "youdao")
 * @param {Function} [props.onRealWord] - 見 DictCont
 */
function DictPanel({ text, enDict, onRealWord }) {
  const i18n = useI18n();
  const [copyText, setCopyText] = useState(text);
  const [realWord, setRealWord] = useState(text);
  // 获取词典匹配处理器
  const dict = dictHandlers[enDict];

  return (
    <Stack spacing={1}>
      {text && (
        <Stack direction="row" justifyContent="space-between">
          {/* 显示还原原形后的词语标题 */}
          <Typography variant="subtitle1" style={{ fontWeight: "bold" }}>
            {realWord}
          </Typography>
          <Stack direction="row" justifyContent="space-between">
            {/* 复制按钮 */}
            <CopyBtn text={copyText} title={i18n("copy")} />
            {/* 收藏生词按钮 */}
            <FavBtn word={realWord} alias={text} title={i18n("collect")} />
          </Stack>
        </Stack>
      )}

      <Divider />

      {/* 词典渲染主体 */}
      {dict && (
        <DictBody
          text={text}
          setCopyText={setCopyText}
          setRealWord={setRealWord}
          onRealWord={onRealWord}
          dict={dict}
        />
      )}
    </Stack>
  );
}

/**
 * 词典整体外壳容器组件
 *
 * 每個字、每個字典各掛一份 DictPanel：翻譯框開著連查好幾個字時，標題、複製與收藏都從這一次查詢的字重新開始，
 * 查不到的字顯示的是自己，不會留著上一個字（也就不會收藏、複製到上一個字）。設定頁的生詞本也用這個元件。
 *
 * @param {Object} props
 * @param {string} props.text - 输入查询的单词或文本
 * @param {string} props.enDict - 选用的词典服务标识 (例如 "bing", "youdao")
 * @param {({text: string, realWord: string}) => void} [props.onRealWord] - 查到時告訴外層還原成原形的字
 *   （habits → habit），外層的收藏按鈕才會收同一個字。要給固定的函式，不要每次渲染都換新的
 */
export default function DictCont({ text, enDict, onRealWord }) {
  return (
    <DictPanel
      key={`${enDict}\n${text}`}
      text={text}
      enDict={enDict}
      onRealWord={onRealWord}
    />
  );
}
