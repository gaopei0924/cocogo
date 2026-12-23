import Typography from "@mui/material/Typography";
import CircularProgress from "@mui/material/CircularProgress";
import Divider from "@mui/material/Divider";
import { apiBaiduSuggest, apiYoudaoSuggest } from "../../apis";
import Stack from "@mui/material/Stack";
import { useEffect } from "react";
import { OPT_SUG_BAIDU, OPT_SUG_YOUDAO } from "../../config";
import { useAsyncNow } from "../../hooks/Fetch";
import { useI18n } from "../../hooks/I18n";
import { kissLog } from "../../libs/log";

/**
 * 聯想詞查詢失敗：建議只是附帶的，用一行小字帶過，不跳紅框（字典也失敗時會疊成兩個紅框）。
 * 原始錯誤只寫進 kissLog（翻譯框在網頁讀得到的 open shadow root 裡）。
 *
 * @param {Object} props
 * @param {string} props.error useAsyncNow 回傳的錯誤訊息
 */
function SugError({ error }) {
  const i18n = useI18n();
  useEffect(() => {
    kissLog("suggest lookup error: ", error);
  }, [error]);
  return (
    <Typography variant="caption" component="div" color="text.secondary">
      {i18n("dict_source_failed").replace("{0}", () => i18n("english_suggest"))}
    </Typography>
  );
}

/**
 * 百度输入建议/联想词列表组件
 */
function SugBaidu({ text }) {
  // 使用 useAsyncNow 即时查询百度建议接口
  const { loading, error, data } = useAsyncNow(apiBaiduSuggest, text);

  if (loading) {
    return <CircularProgress size={16} />;
  }

  if (error) {
    return <SugError error={error} />;
  }

  if (!data) {
    return null;
  }

  return (
    <>
      {data.map(({ k, v }) => (
        <Typography component="div" key={k}>
          <Typography>{k}</Typography>
          <Typography component="ul" style={{ margin: "0" }}>
            <Typography component="li">{v}</Typography>
          </Typography>
        </Typography>
      ))}
    </>
  );
}

/**
 * 有道输入建议/联想词列表组件
 */
function SugYoudao({ text }) {
  // 使用 useAsyncNow 即时查询有道建议接口
  const { loading, error, data } = useAsyncNow(apiYoudaoSuggest, text);

  if (loading) {
    return <CircularProgress size={16} />;
  }

  if (error) {
    return <SugError error={error} />;
  }

  if (!data) {
    return null;
  }

  return (
    <>
      {data.map(({ entry, explain }) => (
        <Typography component="div" key={entry}>
          <Typography>{entry}</Typography>
          <Typography component="ul" style={{ margin: "0" }}>
            <Typography component="li">{explain}</Typography>
          </Typography>
        </Typography>
      ))}
    </>
  );
}

/**
 * 输入联想面板容器组件
 *
 * @param {Object} props
 * @param {string} props.text - 当前输入的搜索文本
 * @param {string} props.enSug - 选择的建议联想服务类型 (OPT_SUG_BAIDU 或 OPT_SUG_YOUDAO)
 */
export default function SugCont({ text, enSug }) {
  const i18n = useI18n();

  // 依來源直接條件渲染，不再先為每種來源都建立 React 元素
  const renderSug = () => {
    if (enSug === OPT_SUG_BAIDU) {
      return <SugBaidu text={text} />;
    }
    if (enSug === OPT_SUG_YOUDAO) {
      return <SugYoudao text={text} />;
    }
    return <Typography>{i18n("sug_not_supported")}</Typography>;
  };

  return (
    <Stack spacing={1}>
      <Divider />
      {renderSug()}
    </Stack>
  );
}
