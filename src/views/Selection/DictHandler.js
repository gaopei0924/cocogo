import Typography from "@mui/material/Typography";
import Box from "@mui/material/Box";
import { AudioBtn, BrowserTtsBtn } from "./AudioBtn";
import { OPT_DICT_BING, OPT_DICT_YOUDAO } from "../../config";
import { apiMicrosoftDict, apiYoudaoDict } from "../../apis";
import { useI18n } from "../../hooks/I18n";

/**
 * 例句中被查詢的字：用主題主色加粗。
 * 主色亮色是 #0E7490（白底 5.36:1）、暗色是 #22D3EE；原本寫死的 MUI 預設藍在白底只有 3.68:1，
 * 而且跟設定頁的品牌色不同，看起來像兩套產品。
 */
function HighlightWord({ children }) {
  return (
    <Box component="span" sx={{ fontWeight: "bold", color: "primary.main" }}>
      {children}
    </Box>
  );
}

/**
 * 詞典區塊的小標題（英漢雙解、例句），跟著介面語言顯示
 * @param {object} props
 * @param {string} props.i18nKey 文案 key
 */
function SectionTitle({ i18nKey }) {
  const i18n = useI18n();
  return (
    <Typography
      component="div"
      style={{ fontWeight: "bold", marginBottom: "5px" }}
    >
      {i18n(i18nKey)}
    </Typography>
  );
}

/**
 * 各种英文词典的解析与渲染处理器策略映射表
 */
export const dictHandlers = {
  // ------------------ 必应词典 (Bing Dictionary) ------------------
  [OPT_DICT_BING]: {
    // 异步查询 API 函数
    apiFn: apiMicrosoftDict,
    // 从返回数据中读取单词原型
    reWord: (data) => data?.word,
    // 将词典解释转换为纯文本数组（用于快速复制）
    toText: (data) =>
      data?.trs?.map(({ pos, def }) => `${pos ? `[${pos}] ` : ""}${def}`) || [],
    // 渲染发音部分 (包含音标及发音按钮，包含英音、美音等)
    uiAudio: (data) => (
      <Typography component="div">
        {data?.aus?.map(({ key, audio, phonetic }) => (
          <Typography
            component="div"
            key={key}
            style={{ display: "inline-block", paddingRight: "1em" }}
          >
            <Typography component="span">{`${key} [${phonetic || ""}]`}</Typography>
            {/* 音频发音按钮 */}
            <AudioBtn src={audio} />
          </Typography>
        ))}
      </Typography>
    ),
    // 渲染词典主体翻译与例句部分
    uiTrans: (data) => (
      <Typography component="div">
        {/* 词性及基本释义列表 */}
        <Typography component="ul">
          {data?.trs?.map(({ pos, def }, idx) => (
            <Typography component="li" key={idx}>
              {pos && `[${pos}] `}
              {def}
            </Typography>
          ))}
        </Typography>

        {/* 单词的时态/变形展示 */}
        {data?.presents?.length > 0 && (
          <Typography component="div" style={{ marginTop: "10px" }}>
            {data.presents.join(", ")}
          </Typography>
        )}

        {/* 英汉双解详细释义 */}
        {data?.ecs?.length > 0 && (
          <Typography component="div" style={{ marginTop: "10px" }}>
            <SectionTitle i18nKey="dict_bilingual_defs" />
            {data.ecs.map(({ pos, lis }) => (
              <Typography component="div" key={pos}>
                <Typography component="div">{pos}</Typography>
                <Typography component="ul">
                  {lis.map((item, idx) => (
                    <Typography component="li" key={idx}>
                      {item}
                    </Typography>
                  ))}
                </Typography>
              </Typography>
            ))}
          </Typography>
        )}

        {/* 显示相关双语例句 */}
        {data?.sentences?.length > 0 && (
          <Typography component="div" style={{ marginTop: "10px" }}>
            <SectionTitle i18nKey="dict_examples" />
            {/* 仅截取前 2 条例句显示 */}
            {data.sentences.slice(0, 2).map((sentence, idx) => (
              <Typography
                component="div"
                key={idx}
                style={{ marginBottom: "5px" }}
              >
                {/* 英文例句中对查询单词进行高亮处理 */}
                <Typography component="div">
                  {/* REVIEW: 使用 split(data.word) 进行单词拆分高亮可能会失效，若例句中单词由于首字母大写或时态变化（例如 "Word" 或 "words"）而与 data.word 不完全相等时，将无法高亮。建议使用不区分大小写的正则匹配进行替换和高亮。 */}
                  {sentence.eng?.split(data.word)?.map((part, i, arr) => (
                    <span key={i}>
                      {i > 0 && <HighlightWord>{data.word}</HighlightWord>}
                      {part}
                    </span>
                  ))}
                </Typography>
                {/* 中文例句对照 */}
                <Typography
                  component="div"
                  style={{ opacity: "0.6", fontStyle: "italic" }}
                >
                  {sentence.chs}
                </Typography>
              </Typography>
            ))}
          </Typography>
        )}
      </Typography>
    ),
  },

  // ------------------ 有道词典 (Youdao Dictionary) ------------------
  [OPT_DICT_YOUDAO]: {
    // 异步查询 API 函数
    apiFn: apiYoudaoDict,
    // 获取原型词汇
    reWord: (data) => data?.ec?.word?.["return-phrase"],
    // 词义纯文本转换
    toText: (data) =>
      data?.ec?.word?.trs?.map(
        ({ pos, tran }) => `${pos ? `[${pos}] ` : ""}${tran}`
      ) || [],
    // 渲染英音/美音音标。發音用瀏覽器內建的語音，不連網：以前會把單字放在網址裡送到
    // 百度朗讀（卡片一出現就先下載音檔），百度不在第三方服務的說明裡（2026-12 拿掉）
    uiAudio: (data) => (
      <Typography component="div">
        <Typography
          component="div"
          style={{ display: "inline-block", paddingRight: "1em" }}
        >
          <Typography component="span">{`英 ${data?.ec?.word?.ukphone ? `[${data?.ec?.word?.ukphone}]` : ""}`}</Typography>
          <BrowserTtsBtn
            text={data?.ec?.word?.["return-phrase"]}
            lang="en-GB"
          />
        </Typography>
        <Typography
          component="div"
          style={{ display: "inline-block", paddingRight: "1em" }}
        >
          <Typography component="span">{`美 ${data?.ec?.word?.usphone ? `[${data?.ec?.word?.usphone}]` : ""}`}</Typography>
          <BrowserTtsBtn
            text={data?.ec?.word?.["return-phrase"]}
            lang="en-US"
          />
        </Typography>
      </Typography>
    ),
    // 渲染有道的中文翻译与例句
    uiTrans: (data) => (
      <Typography component="div">
        <Typography component="ul">
          {data?.ec?.word?.trs?.map(({ pos, tran }, idx) => (
            <Typography component="li" key={idx}>
              {pos && `[${pos}] `}
              {tran}
            </Typography>
          ))}
        </Typography>

        {/* 例句显示 */}
        {data?.blng_sents_part?.["sentence-pair"]?.length > 0 && (
          <Typography component="div" style={{ marginTop: "10px" }}>
            <SectionTitle i18nKey="dict_examples" />
            {data.blng_sents_part["sentence-pair"]
              .slice(0, 2)
              .map((sentence, idx) => (
                <Typography
                  component="div"
                  key={idx}
                  style={{ marginBottom: "5px" }}
                >
                  <Typography component="div">
                    {/* 同样在英文例句中高亮当前词汇 */}
                    {/* REVIEW: 同样存在大小写不同导致 split 无法高亮的问题。 */}
                    {sentence.sentence
                      ?.split(data.ec?.word?.["return-phrase"])
                      ?.map((part, i, arr) => (
                        <span key={i}>
                          {i > 0 && data.ec?.word?.["return-phrase"] && (
                            <HighlightWord>
                              {data.ec.word["return-phrase"]}
                            </HighlightWord>
                          )}
                          {part}
                        </span>
                      ))}
                  </Typography>
                  <Typography
                    component="div"
                    style={{ opacity: "0.6", fontStyle: "italic" }}
                  >
                    {sentence["sentence-translation"]}
                  </Typography>
                </Typography>
              ))}
          </Typography>
        )}
      </Typography>
    ),
  },
};
