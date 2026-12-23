import Stack from "@mui/material/Stack";
import TextField from "@mui/material/TextField";
import Tabs from "@mui/material/Tabs";
import Tab from "@mui/material/Tab";
import MenuItem from "@mui/material/MenuItem";
import Grid from "@mui/material/Grid";
import Box from "@mui/material/Box";
import IconButton from "@mui/material/IconButton";
import DoneIcon from "@mui/icons-material/Done";
import CircularProgress from "@mui/material/CircularProgress";
import ContentPasteIcon from "@mui/icons-material/ContentPaste";
import { useI18n } from "../../hooks/I18n";
import {
  OPT_LANGS_FROM_REVERSED as OPT_LANGS_FROM,
  OPT_LANGS_TO_REVERSED as OPT_LANGS_TO,
  OPT_LANGDETECTOR_ALL,
  normalizeLangDetector,
  OPT_DICT_ALL,
  OPT_SUG_ALL,
  OPT_LANGS_MAP,
  OPT_DICT_MAP,
  OPT_SUG_MAP,
  PROMPT_MODE_FOLLOW_API,
  findPromptBySlug,
  hasThirdPartyConsent,
  isThirdPartyConsentPending,
  getTranboxTextZoom,
} from "../../config";
import { useSetting } from "../../hooks/Setting";
import { useState, useMemo, useEffect, useRef } from "react";
import TranCont from "./TranCont";
import DictCont from "./DictCont";
import AiDictCont from "./AiDictCont";
import SugCont from "./SugCont";
import CopyBtn from "./CopyBtn";
import FavBtn from "./FavBtn";
import Zdic from "./Zdic";
import { isValidWord, isSingleChineseChar } from "../../libs/utils";
import { publishAddWord } from "../../libs/addWordChannel";
import { kissLog } from "../../libs/log";
import { tryDetectLang } from "../../libs/detect";
import { ignoreSelectAutofill, isTrustedEvent } from "../../libs/trustedEvent";
import { localizeLangOptions, renderShortLang } from "../../libs/langOptions";
import { isMacPlatform } from "../../libs/shortcutLabel";
import { SHADOW_SELECT_PROPS } from "../../libs/shadowMenu";

// 原文欄位的送出快速鍵：Enter 單獨按是換行，Ctrl／⌘ + Enter 翻譯。
// 🔒 欄位裡的字只有使用者按這個快速鍵或點 ✓ 才送去翻譯，點框外（失焦）不送出：
//    網頁拿得到翻譯框的 open shadow root，能對欄位 focus()、用 execCommand 塞字再 blur()，
//    這些都是瀏覽器發的可信事件，失焦就送出的話網頁能自己叫框翻譯任何文字（見 libs/tranbox.js）
const SUBMIT_HINT = isMacPlatform() ? "⌘ + Enter" : "Ctrl + Enter";
const isSubmitKey = (e) =>
  e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.nativeEvent?.isComposing;

// 上方的選單與原文欄位帶這個標記：調整「翻譯框文字大小」時不跟著縮放
const FORM_HEAD_PROPS = { "data-tranform-head": "" };

/**
 * 翻译交互核心表单组件 (集成源/目标语言选择、多引擎翻译、词典展示、汉典展示、语言检测与文本输入)
 */
export default function TranForm({
  text,
  setText,
  apiSlugs: initApiSlugs,
  fromLang: initFromLang,
  toLang: initToLang,
  toLang2: initToLang2,
  transApis,
  simpleStyle = false,
  // 框太矮才自動用的精簡模式（見 TranBox.js 的 autoCompact），不是使用者選的
  autoCompact = false,
  langDetector: initLangDetector = "-",
  enDict: initEnDict = "-",
  enSug: initEnSug = "-",
  aiDictApiSlug = "-",
  aiDictPromptSlug = PROMPT_MODE_FOLLOW_API,
  prompts = [],
  selectionContext = "",
  // 還沒送出的草稿：快速鍵開框時選取的字不是使用者自己選的，先填進欄位、不翻譯
  // （見 hooks/useSelectionController.js 的 openDraft）
  draft = "",
  isPlaygound = false,
  autoFocus = true,
  textSize,
}) {
  const i18n = useI18n();
  // Bing／有道字典、漢典與輸入建議都是使用者沒有選的第三方服務：同意後才查（見 config/setting.js）
  const { setting } = useSetting();
  const allowLookups = hasThirdPartyConsent(setting);

  // 原文欄位有沒有焦點（有的話顯示 ✓）
  const [editMode, setEditMode] = useState(false);
  // 原文欄位裡的字。按 ⌘/Ctrl + Enter 或點 ✓ 才送到外層的 text 去翻譯（見 submitEditText）
  const [editText, setEditText] = useState(draft || text);
  const [apiSlugs, setApiSlugs] = useState(initApiSlugs);
  const [hasUserChangedApiSlugs, setHasUserChangedApiSlugs] = useState(false);
  const [fromLang, setFromLang] = useState(initFromLang);
  const [toLang, setToLang] = useState(initToLang);
  const [toLang2, setToLang2] = useState(initToLang2);
  const [langDetector, setLangDetector] = useState(() =>
    normalizeLangDetector(initLangDetector)
  );
  const [enDict, setEnDict] = useState(initEnDict);
  const [enSug, setEnSug] = useState(initEnSug);
  // 使用者在這個翻譯框裡點選過的字典分頁；沒選過是 null（見下面 dictTab）
  const [chosenDictTab, setChosenDictTab] = useState(null);
  // 打開過 AI 字典分頁的那一次查詢（見下面 AI 字典的渲染）
  const [aiDictShownKey, setAiDictShownKey] = useState(null);
  // 預設字典查到的原形 { text, realWord }（見下面 favWord）
  const [dictFound, setDictFound] = useState(null);
  // 异步自动检测到的源文本语言代码 (例如 "en", "zh")
  const [deLang, setDeLang] = useState("");
  const [deLoading, setDeLoading] = useState(false);
  const inputRef = useRef(null);
  // 網頁上的劃詞翻譯框用滑鼠選字打開時（autoFocus 為 false 而且已經帶著文字）不搶焦點：
  // 焦點在框裡時按鍵不會傳到網頁（見 TranBox.js 的 stopKeyFromReachingPage），
  // 讀者查完字得先點一下書頁，方向鍵、空白鍵才能再翻頁或捲動。
  // 空白的框、從鍵盤打開的框、Popup 與設定頁的試用區照舊直接可以打字。
  // 只記掛載當下的值：框開著時再選別的字，不會中途把焦點搶走
  const focusOnMountRef = useRef(autoFocus || !text);

  // 挂载时：输入框自动获取焦点，并将光标定位在文本尾部
  useEffect(() => {
    const input = inputRef.current;
    if (!input || !focusOnMountRef.current) return;

    input.focus();

    const len = input.value.length;
    input.setSelectionRange(len, len);
  }, []);

  // 精簡模式平常不顯示原文欄位；有還沒送出的草稿時例外，不然框打開是空的，使用者不知道要按什麼。
  // 框太矮才自動精簡、又是從鍵盤打開的：留著欄位，焦點才有地方去（使用者自己選的精簡模式照舊）
  const showsField =
    !simpleStyle || Boolean(draft) || (autoCompact && focusOnMountRef.current);
  // 欄位收起來時收不到失焦事件（React 自己拿掉的元素不觸發），編輯狀態要在這裡收：
  // 不然之後切回一般模式，欄位沒有焦點、也沒有要送的字，右邊卻是 ✓ 而不是複製
  useEffect(() => {
    if (!showsField) setEditMode(false);
  }, [showsField]);

  // 框已經開著時來了新的草稿（按快速鍵）：一樣把游標移進原文欄位，看過就能按快速鍵送出
  useEffect(() => {
    if (draft) inputRef.current?.focus();
  }, [draft]);

  // 劃詞或輸入的文字是合法的英文單字時，送進生詞通道，讓 YouTube 字幕清單的生詞本收錄。
  // 🔒 走模組內的通道，不在 document 上派送事件，網頁無法偽造生詞（見 libs/addWordChannel.js）
  useEffect(() => {
    if (isValidWord(text)) {
      publishAddWord({ word: text });
    }
  }, [text]);

  // 同步外层传入的 API 启用列表状态
  useEffect(() => {
    if (!hasUserChangedApiSlugs) {
      setApiSlugs(initApiSlugs);
    }
  }, [initApiSlugs, hasUserChangedApiSlugs]);

  // 外層換了要翻的字（選了別的字、貼上、送出）或帶來新的草稿時，欄位才跟著換。
  // 失焦不會蓋掉使用者打好、還沒送出的字。送出的就是欄位裡的字（只差頭尾空白）時照舊，
  // 剛打的空白與換行不會被吃掉
  const syncedRef = useRef({ text, draft });
  useEffect(() => {
    const prev = syncedRef.current;
    syncedRef.current = { text, draft };
    if (draft && draft !== prev.draft) {
      setEditText(draft);
    } else if (text !== prev.text) {
      setEditText((current) => (current.trim() === text ? current : text));
    }
  }, [text, draft]);

  // 欄位裡有還沒送去翻譯的字：✓ 一直留著，下面提示要按快速鍵或 ✓
  const hasUnsentText = editText.trim() !== text;
  const submitEditText = () => {
    setText(editText.trim());
  };

  // 文本改变或配置切换时，发起异步语种检测
  useEffect(() => {
    if (!text.trim()) {
      setDeLang("");
      return;
    }

    (async () => {
      try {
        setDeLoading(true);
        const deLang = await tryDetectLang(text, langDetector);
        if (deLang) {
          setDeLang(deLang);
        }
      } catch (err) {
        kissLog("tranbox: detect lang", err);
      } finally {
        setDeLoading(false);
      }
    })();
  }, [text, langDetector, setDeLang, setDeLoading]);

  // 从剪贴板粘贴文本到翻译框
  const handlePaste = async () => {
    try {
      const text = await navigator.clipboard.readText();
      setText(text.trim());
    } catch (err) {
      //
    }
  };

  // 智能决策最终翻译的目标语言（实现源语种与主目标语种相同时，自动降级切换翻译到第二备用目标语种的逻辑）
  const realToLang = useMemo(() => {
    if (
      fromLang === "auto" &&
      toLang !== toLang2 &&
      toLang2 !== "-" &&
      deLang === toLang
    ) {
      return toLang2;
    }

    return toLang;
  }, [fromLang, toLang, toLang2, deLang]);

  // 过滤出未被禁用的翻译服务商
  const optApis = useMemo(
    () =>
      transApis
        .filter((api) => !api.isDisabled)
        .map((api) => ({
          key: api.apiSlug,
          name: api.apiName || api.apiSlug,
        })),
    [transApis]
  );

  // 原文語言選項：「auto」顯示成「自動偵測」（i18n 每次渲染都是新函式，不用 useMemo）
  const fromLangOptions = localizeLangOptions(OPT_LANGS_FROM, i18n);

  const isWord = useMemo(() => isValidWord(text), [text]);
  // AI 字典分頁的收藏按鈕收哪個字：和預設字典收的一樣，查到原形就用原形（habits → habit），
  // 還沒查過就用選的字，不為了收藏多查一次。連同是查哪個字記下來，換字後不會拿上一個字的來用
  const favWord = dictFound?.text === text ? dictFound.realWord : text;
  const xs = useMemo(() => (isPlaygound ? 6 : 4), [isPlaygound]);
  const md = useMemo(() => (isPlaygound ? 3 : 4), [isPlaygound]);
  // 設定頁的試用區是一般網頁，選單照 MUI 的預設；翻譯框畫在網頁的 shadow root 裡
  const selectProps = isPlaygound ? undefined : SHADOW_SELECT_PROPS;

  const activeApiSlugs = useMemo(() => {
    const validSlugs = new Set(optApis.map((api) => api.key));
    return apiSlugs.filter((slug) => validSlugs.has(slug));
  }, [apiSlugs, optApis]);

  // 默认词典覆盖英文单词和单个汉字：英文走 Bing/有道，单字走汉典。
  const wantsDefaultDict =
    (isWord && OPT_DICT_MAP.has(enDict)) || isSingleChineseChar(text);
  const defaultDictAvailable = allowLookups && wantsDefaultDict;
  // 還沒問過使用者時說一聲字典為什麼沒出現；明確拒絕過就不再提
  const showLookupPausedNotice =
    wantsDefaultDict && isThirdPartyConsentPending(setting);
  const aiDictApiSetting = useMemo(() => {
    if (!aiDictApiSlug || aiDictApiSlug === "-") {
      return null;
    }

    const apiSetting = transApis.find((api) => api.apiSlug === aiDictApiSlug);
    if (!apiSetting) {
      return null;
    }

    // 跟随接口时必须确保 API 配置已经解析出了 dictPrompt，否则 AI 词典不可用。
    if (aiDictPromptSlug === PROMPT_MODE_FOLLOW_API) {
      return apiSetting.dictPrompt ? apiSetting : null;
    }

    // 指定全局词典提示词时，用该提示词覆盖接口内置词典提示词。
    const prompt = findPromptBySlug(prompts, aiDictPromptSlug);
    if (!prompt) {
      return null;
    }

    return {
      ...apiSetting,
      dictPromptSlug: prompt.slug,
      dictPrompt: prompt.systemPrompt,
      dictUserPrompt: prompt.userPrompt,
    };
  }, [aiDictApiSlug, aiDictPromptSlug, prompts, transApis]);
  const aiDictAvailable = Boolean(text?.trim() && aiDictApiSetting);

  // 顯示哪個字典分頁，渲染時就決定，不等 effect：沒有預設字典時只有 AI 字典；
  // 有的話，使用者在這個框裡選過哪個分頁就顯示哪個，沒選過先顯示預設字典（比較快、不花 AI 額度）。
  // 以前是 effect 才切回預設字典：上一個查詢（例如整句話）自動打開 AI 字典之後，
  // 緊接著查的單字會先以 AI 字典分頁渲染一次，AiDictCont 一掛上就送出請求，畫面才切回預設字典
  const dictTab = defaultDictAvailable ? chosenDictTab || "default" : "ai";

  // 只在段落上下文确实包含当前文本时传入，避免手动输入内容复用旧划词上下文。
  const aiDictContext =
    selectionContext && selectionContext.includes(text) ? selectionContext : "";
  // AiDictCont 會因為這些值改變而重新查詢：藏起來時任何一個變了就卸載，不在背景替沒打開的分頁送請求
  const aiDictKey = JSON.stringify([
    text,
    fromLang,
    realToLang,
    aiDictApiSetting,
    aiDictContext,
  ]);
  const aiDictTabShown = dictTab === "ai";
  useEffect(() => {
    if (aiDictAvailable && aiDictTabShown) {
      setAiDictShownKey(aiDictKey);
    }
  }, [aiDictKey, aiDictAvailable, aiDictTabShown]);

  // 網頁上的翻譯框可以放大譯文與字典（設定的「翻譯框文字大小」）。MUI 的字級用 rem，
  // 外層改 font-size 不會跟著變，所以譯文、字典、聯想詞各區塊用 CSS zoom 整塊縮放；
  // 上方的選單與原文欄位不動。標準大小不加任何樣式，版面與以前完全一樣。
  // 字典的分頁列（連同旁邊的收藏按鈕）反向縮回原大小：MUI Tabs 用 getBoundingClientRect
  // 算底線位置，在 zoom 裡量到的是放大後的值、再設回去又被放大一次，底線會歪掉
  const readingZoom = getTranboxTextZoom(textSize);
  const zoomed = readingZoom !== 1;

  return (
    <Stack
      spacing={simpleStyle ? 1 : 2}
      data-text-size={zoomed ? textSize : undefined}
      sx={
        zoomed
          ? {
              "& > :not([data-tranform-head])": { zoom: readingZoom },
              "& [data-dict-tabs]": { zoom: 1 / readingZoom },
            }
          : undefined
      }
    >
      {/* 极简模式下不展示任何语言、服务商配置栏以及原始文本框。
          有草稿（還沒送出的字）時例外，留著原文欄位（見 showsField） */}
      {showsField && (
        <>
          {!simpleStyle && (
            <Box {...FORM_HEAD_PROPS}>
              {/* 各类服务参数、语种设置下拉菜单网格 */}
              {/* 🔒 劃詞翻譯框掛在 open shadow root，每個下拉選單的 onChange 都用 ignoreSelectAutofill 包住，
                網頁改 MUI 隱藏的自動填入輸入框換不掉服務或語言（見 libs/trustedEvent.js） */}
              <Grid container spacing={2} columns={12}>
                {/* 多选框：允许同时勾选多个翻译引擎进行结果对比 */}
                <Grid item xs={xs} md={md}>
                  <TextField
                    select
                    SelectProps={{
                      multiple: true,
                      ...selectProps,
                    }}
                    fullWidth
                    size="small"
                    value={activeApiSlugs}
                    name="apiSlugs"
                    label={i18n("translate_service_multiple")}
                    onChange={ignoreSelectAutofill((e) => {
                      setHasUserChangedApiSlugs(true);
                      setApiSlugs(e.target.value);
                    })}
                  >
                    {optApis.map(({ key, name }) => (
                      <MenuItem key={key} value={key}>
                        {name}
                      </MenuItem>
                    ))}
                  </TextField>
                </Grid>
                {/* 源语言 */}
                <Grid item xs={xs} md={md}>
                  <TextField
                    select
                    SelectProps={{
                      ...selectProps,
                      renderValue: renderShortLang(fromLangOptions),
                    }}
                    fullWidth
                    size="small"
                    name="fromLang"
                    value={fromLang}
                    label={i18n("from_lang")}
                    onChange={ignoreSelectAutofill((e) => {
                      setFromLang(e.target.value);
                    })}
                  >
                    {fromLangOptions.map(([lang, name]) => (
                      <MenuItem key={lang} value={lang}>
                        {name}
                      </MenuItem>
                    ))}
                  </TextField>
                </Grid>
                {/* 目标语言 */}
                <Grid item xs={xs} md={md}>
                  <TextField
                    select
                    SelectProps={{
                      ...selectProps,
                      renderValue: renderShortLang(OPT_LANGS_TO),
                    }}
                    fullWidth
                    size="small"
                    name="toLang"
                    value={toLang}
                    label={i18n("to_lang")}
                    onChange={ignoreSelectAutofill((e) => {
                      setToLang(e.target.value);
                    })}
                  >
                    {OPT_LANGS_TO.map(([lang, name]) => (
                      <MenuItem key={lang} value={lang}>
                        {name}
                      </MenuItem>
                    ))}
                  </TextField>
                </Grid>

                {/* 如果是 Playground 设置测试环境，展示更丰富的参数调节滑块 */}
                {isPlaygound && (
                  <>
                    {/* 第二备用目标语言 */}
                    <Grid item xs={xs} md={md}>
                      <TextField
                        select
                        SelectProps={selectProps}
                        fullWidth
                        size="small"
                        name="toLang2"
                        value={toLang2}
                        label={i18n("to_lang2")}
                        onChange={ignoreSelectAutofill((e) => {
                          setToLang2(e.target.value);
                        })}
                      >
                        {OPT_LANGS_TO.map(([lang, name]) => (
                          <MenuItem key={lang} value={lang}>
                            {name}
                          </MenuItem>
                        ))}
                      </TextField>
                    </Grid>
                    {/* 查词所用英语词典 */}
                    <Grid item xs={xs} md={md}>
                      <TextField
                        select
                        SelectProps={selectProps}
                        fullWidth
                        size="small"
                        name="enDict"
                        value={enDict}
                        label={i18n("english_dict")}
                        onChange={ignoreSelectAutofill((e) => {
                          setEnDict(e.target.value);
                        })}
                      >
                        <MenuItem value={"-"}>{i18n("disable")}</MenuItem>
                        {OPT_DICT_ALL.map((item) => (
                          <MenuItem value={item} key={item}>
                            {item}
                          </MenuItem>
                        ))}
                      </TextField>
                    </Grid>
                    {/* 输入建议联想服务 */}
                    <Grid item xs={xs} md={md}>
                      <TextField
                        select
                        SelectProps={selectProps}
                        fullWidth
                        size="small"
                        name="enSug"
                        value={enSug}
                        label={i18n("english_suggest")}
                        onChange={ignoreSelectAutofill((e) => {
                          setEnSug(e.target.value);
                        })}
                      >
                        <MenuItem value={"-"}>{i18n("disable")}</MenuItem>
                        {OPT_SUG_ALL.map((item) => (
                          <MenuItem value={item} key={item}>
                            {item}
                          </MenuItem>
                        ))}
                      </TextField>
                    </Grid>
                    {/* 语种检测引擎选择 */}
                    <Grid item xs={xs} md={md}>
                      <TextField
                        select
                        SelectProps={selectProps}
                        fullWidth
                        size="small"
                        name="langDetector"
                        value={langDetector}
                        label={i18n("detected_lang")}
                        onChange={ignoreSelectAutofill((e) => {
                          setLangDetector(e.target.value);
                        })}
                      >
                        <MenuItem value={"-"}>{i18n("disable")}</MenuItem>
                        {OPT_LANGDETECTOR_ALL.map((item) => (
                          <MenuItem value={item} key={item}>
                            {item}
                          </MenuItem>
                        ))}
                      </TextField>
                    </Grid>
                    {/* 语种检测的实时计算结果展示 (只读) */}
                    <Grid item xs={xs} md={md}>
                      <TextField
                        fullWidth
                        size="small"
                        name="deLang"
                        value={deLang && OPT_LANGS_MAP.get(deLang)}
                        label={i18n("detected_result")}
                        disabled
                        InputProps={{
                          startAdornment: deLoading ? (
                            <CircularProgress size={16} />
                          ) : null,
                        }}
                      />
                    </Grid>
                  </>
                )}
              </Grid>
            </Box>
          )}

          {/* 原始文本输入区域 */}
          <Box {...FORM_HEAD_PROPS}>
            <TextField
              size="small"
              label={i18n("original_text")}
              fullWidth
              multiline
              inputRef={inputRef}
              minRows={isPlaygound ? 2 : 1}
              maxRows={10}
              sx={{
                "& textarea": {
                  resize: "vertical",
                },
              }}
              value={editText}
              placeholder={i18n("tranbox_input_placeholder").replace(
                "{0}",
                SUBMIT_HINT
              )}
              helperText={
                hasUnsentText && editText.trim()
                  ? i18n("tranbox_unsent_hint").replace("{0}", SUBMIT_HINT)
                  : undefined
              }
              onChange={(e) => {
                setEditText(e.target.value);
              }}
              onKeyDown={(e) => {
                if (isSubmitKey(e) && isTrustedEvent(e)) {
                  e.preventDefault();
                  submitEditText();
                }
              }}
              onFocus={() => {
                setEditMode(true);
              }}
              // 🔒 失焦只收起編輯狀態，不送出（見檔案開頭 SUBMIT_HINT 的說明）
              onBlur={() => {
                setEditMode(false);
              }}
              InputProps={{
                endAdornment: (
                  <Stack
                    direction="row"
                    sx={{
                      position: "absolute",
                      right: 0,
                      top: 0,
                    }}
                  >
                    {editMode || hasUnsentText ? (
                      /* 欄位有焦點、或有還沒送出的字：顯示送出用的 ✓ */
                      <IconButton
                        size="small"
                        // 按下去時欄位不失焦：✓ 不會在 click 之前就收起來，送出後可以接著改字
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (!isTrustedEvent(e)) return;
                          submitEditText();
                        }}
                        title={i18n("tranbox_submit").replace(
                          "{0}",
                          SUBMIT_HINT
                        )}
                        aria-label={i18n("tranbox_submit").replace(
                          "{0}",
                          SUBMIT_HINT
                        )}
                      >
                        <DoneIcon fontSize="inherit" />
                      </IconButton>
                    ) : text ? (
                      /* 有内容时：显示一键复制按钮 */
                      <CopyBtn text={text} title={i18n("copy")} />
                    ) : (
                      /* 无内容时：显示一键粘贴按钮 */
                      <IconButton
                        size="small"
                        onClick={handlePaste}
                        title={i18n("paste")}
                      >
                        <ContentPasteIcon fontSize="inherit" />
                      </IconButton>
                    )}
                  </Stack>
                ),
              }}
            />
          </Box>
        </>
      )}

      {/* ---------------- 翻译及释义面板的按需渲染分发 ---------------- */}
      {/* 1. 分别为每一个选定的翻译服务引擎渲染对应的 TranCont 内容翻译器 */}
      {activeApiSlugs.map((slug) => (
        <TranCont
          key={slug}
          text={text}
          fromLang={fromLang}
          toLang={realToLang}
          simpleStyle={simpleStyle}
          // 使用者沒有選精簡模式，只是框太矮：譯文的「複製」不能跟著不見
          showCopy={autoCompact}
          apiSlug={slug}
          transApis={transApis}
        />
      ))}

      {/* 2. 根据可用能力在默认词典与 AI 词典之间分流展示 */}
      {(defaultDictAvailable || aiDictAvailable) && (
        <Box>
          {aiDictAvailable ? (
            <>
              <Stack
                direction="row"
                alignItems="center"
                data-dict-tabs=""
                sx={{ mb: 1 }}
              >
                <Tabs
                  value={dictTab}
                  onChange={(_, value) => {
                    setChosenDictTab(value);
                  }}
                  variant="scrollable"
                  allowScrollButtonsMobile
                  sx={{ flex: 1, minWidth: 0, minHeight: 36 }}
                >
                  {defaultDictAvailable && (
                    <Tab
                      value="default"
                      label={i18n("default_dict", "默认词典")}
                      sx={{ minHeight: 36, py: 0.5 }}
                    />
                  )}
                  <Tab
                    value="ai"
                    label={i18n("ai_dict", "AI词典")}
                    sx={{ minHeight: 36, py: 0.5 }}
                  />
                </Tabs>
                {/* 預設字典的內容裡自己有收藏按鈕，AI 字典沒有，才在這裡補一顆。
                    放在分頁列而不是 AI 字典裡：還在寫、查詢失敗時也按得到 */}
                {aiDictTabShown && (isWord || isSingleChineseChar(text)) && (
                  <FavBtn word={favWord} alias={text} title={i18n("collect")} />
                )}
              </Stack>
              {defaultDictAvailable && dictTab === "default" && (
                <>
                  {isWord && OPT_DICT_MAP.has(enDict) && (
                    <DictCont
                      text={text}
                      enDict={enDict}
                      onRealWord={setDictFound}
                    />
                  )}
                  {isSingleChineseChar(text) && <Zdic text={text} />}
                </>
              )}
              {/* 同一個字切到預設字典時 AI 字典只藏起來、不卸載：卸載會被當成關框，
                  還在生成的查詢被取消，切回來又要重送、多花一次額度（見 AiDictCont 的 releasePending）。
                  換字（或換服務、語言）時照舊卸載，舊的查詢才會取消 */}
              {(aiDictTabShown || aiDictShownKey === aiDictKey) && (
                <Box sx={aiDictTabShown ? undefined : { display: "none" }}>
                  <AiDictCont
                    text={text}
                    fromLang={fromLang}
                    speechLang={fromLang === "auto" ? deLang : fromLang}
                    toLang={realToLang}
                    apiSetting={aiDictApiSetting}
                    context={aiDictContext}
                  />
                </Box>
              )}
            </>
          ) : (
            <>
              {isWord && OPT_DICT_MAP.has(enDict) && (
                <DictCont text={text} enDict={enDict} />
              )}
              {isSingleChineseChar(text) && <Zdic text={text} />}
            </>
          )}
        </Box>
      )}

      {showLookupPausedNotice && (
        <Box
          role="note"
          sx={{
            // 用主題換算：直接寫 rem 會跟著網頁的根字級走，在 Kobo 的書上變成大字
            fontSize: (theme) => theme.typography.pxToRem(13),
            color: "text.secondary",
          }}
        >
          {i18n("third_party_lookup_paused")}
        </Box>
      )}

      {/* 3. 如果是合法的英文单词且启用了输入建议，渲染联想建议组件（同樣要先同意使用第三方服務） */}
      {allowLookups && isWord && OPT_SUG_MAP.has(enSug) && (
        <SugCont text={text} enSug={enSug} />
      )}
    </Stack>
  );
}
