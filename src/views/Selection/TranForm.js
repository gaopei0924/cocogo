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
import Zdic from "./Zdic";
import { isValidWord, isSingleChineseChar } from "../../libs/utils";
import { publishAddWord } from "../../libs/addWordChannel";
import { kissLog } from "../../libs/log";
import { tryDetectLang } from "../../libs/detect";
import { ignoreSelectAutofill } from "../../libs/trustedEvent";
import { localizeLangOptions, renderShortLang } from "../../libs/langOptions";
import { isMacPlatform } from "../../libs/shortcutLabel";

// 原文欄位的送出快速鍵：Enter 單獨按是換行，Ctrl／⌘ + Enter 直接翻譯，不用移開游標或點勾勾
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
  langDetector: initLangDetector = "-",
  enDict: initEnDict = "-",
  enSug: initEnSug = "-",
  aiDictApiSlug = "-",
  aiDictPromptSlug = PROMPT_MODE_FOLLOW_API,
  prompts = [],
  selectionContext = "",
  isPlaygound = false,
  autoFocus = true,
  textSize,
}) {
  const i18n = useI18n();
  // Bing／有道字典、漢典與輸入建議都是使用者沒有選的第三方服務：同意後才查（見 config/setting.js）
  const { setting } = useSetting();
  const allowLookups = hasThirdPartyConsent(setting);

  // 当前是否处于文本框获取焦点的编辑提交模式
  const [editMode, setEditMode] = useState(false);
  // 输入框中临时编辑的文本，在失焦或点击提交时同步至外层全局 text 状态
  const [editText, setEditText] = useState(text);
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
  const [dictTab, setDictTab] = useState("default");
  const hasUserChangedDictTabRef = useRef(false);
  // 打開過 AI 字典分頁的那一次查詢（見下面 AI 字典的渲染）
  const [aiDictShownKey, setAiDictShownKey] = useState(null);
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

  // 如果没有处于编辑态，输入框显示内容需要实时同步外部 text
  useEffect(() => {
    if (!editMode) {
      setEditText(text);
    }
  }, [text, editMode]);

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
  const xs = useMemo(() => (isPlaygound ? 6 : 4), [isPlaygound]);
  const md = useMemo(() => (isPlaygound ? 3 : 4), [isPlaygound]);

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

  useEffect(() => {
    if (hasUserChangedDictTabRef.current) {
      return;
    }

    // 默认词典可用时优先展示更快、更稳定的本地/在线词典；否则自动切到 AI 词典。
    if (defaultDictAvailable) {
      setDictTab("default");
      return;
    }

    if (aiDictAvailable) {
      setDictTab("ai");
    }
  }, [text, defaultDictAvailable, aiDictAvailable]);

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
  const aiDictTabShown = !defaultDictAvailable || dictTab === "ai";
  useEffect(() => {
    if (aiDictAvailable && aiDictTabShown) {
      setAiDictShownKey(aiDictKey);
    }
  }, [aiDictKey, aiDictAvailable, aiDictTabShown]);

  // 網頁上的翻譯框可以放大譯文與字典（設定的「翻譯框文字大小」）。MUI 的字級用 rem，
  // 外層改 font-size 不會跟著變，所以譯文、字典、聯想詞各區塊用 CSS zoom 整塊縮放；
  // 上方的選單與原文欄位不動。標準大小不加任何樣式，版面與以前完全一樣。
  // 字典的分頁列反向縮回原大小：MUI Tabs 用 getBoundingClientRect 算底線位置，
  // 在 zoom 裡量到的是放大後的值、再設回去又被放大一次，底線會歪掉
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
              "& .MuiTabs-root": { zoom: 1 / readingZoom },
            }
          : undefined
      }
    >
      {/* 极简模式下不展示任何语言、服务商配置栏以及原始文本框 */}
      {!simpleStyle && (
        <>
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
                    MenuProps: { disablePortal: !isPlaygound },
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
                    MenuProps: { disablePortal: !isPlaygound },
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
                    MenuProps: { disablePortal: !isPlaygound },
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
                      SelectProps={{
                        MenuProps: { disablePortal: !isPlaygound },
                      }}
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
                      SelectProps={{
                        MenuProps: { disablePortal: !isPlaygound },
                      }}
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
                      SelectProps={{
                        MenuProps: { disablePortal: !isPlaygound },
                      }}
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
                      SelectProps={{
                        MenuProps: { disablePortal: !isPlaygound },
                      }}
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
              onChange={(e) => {
                setEditText(e.target.value);
              }}
              onKeyDown={(e) => {
                if (isSubmitKey(e)) {
                  e.preventDefault();
                  setText(editText.trim());
                }
              }}
              onFocus={() => {
                setEditMode(true);
              }}
              // REVIEW: TextField 的 onBlur 会立即触发 setEditMode(false) 并提交数据，而 DoneIcon 的 onClick 也会执行相同逻辑。这会在点击提交按钮时产生多余重入。更关键的是，在某些系统或移动端环境下，onBlur 优先于 click 触发会使 EditMode 瞬间置为 false，导致 DoneIcon 被提早销毁而无法正常响应 onClick 事件。建议在图标按钮上改用 onMouseDown + preventDefault，或使用 onCommit 统一提交通道。
              onBlur={() => {
                setEditMode(false);
                setText(editText.trim());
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
                    {editMode ? (
                      /* 编辑模式：显示提交勾选图标 */
                      <IconButton
                        size="small"
                        onClick={(e) => {
                          e.stopPropagation();
                          setEditMode(false);
                          setText(editText.trim());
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
          apiSlug={slug}
          transApis={transApis}
        />
      ))}

      {/* 2. 根据可用能力在默认词典与 AI 词典之间分流展示 */}
      {(defaultDictAvailable || aiDictAvailable) && (
        <Box>
          {aiDictAvailable ? (
            <>
              <Tabs
                value={defaultDictAvailable ? dictTab : "ai"}
                onChange={(_, value) => {
                  hasUserChangedDictTabRef.current = true;
                  setDictTab(value);
                }}
                variant="scrollable"
                allowScrollButtonsMobile
                sx={{ minHeight: 36, mb: 1 }}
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
              {defaultDictAvailable && dictTab === "default" && (
                <>
                  {isWord && OPT_DICT_MAP.has(enDict) && (
                    <DictCont text={text} enDict={enDict} />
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
          sx={{ fontSize: "0.8125rem", color: "text.secondary" }}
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
