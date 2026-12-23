import { useState, useEffect, useMemo } from "react";
import Stack from "@mui/material/Stack";
import TextField from "@mui/material/TextField";
import CodeField from "./CodeField";
import RefreshHint from "./RefreshHint";
import Button from "@mui/material/Button";
import { useI18n } from "../../hooks/I18n";
import Typography from "@mui/material/Typography";
import Accordion from "@mui/material/Accordion";
import AccordionSummary from "@mui/material/AccordionSummary";
import AccordionDetails from "@mui/material/AccordionDetails";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import AddIcon from "@mui/icons-material/Add";
import { useConfirm } from "../../hooks/Confirm";
import Box from "@mui/material/Box";
import { useAllTextStyles, useStyleList } from "../../hooks/CustomStyles";
import { css } from "@emotion/css";
import { getRandomQuote } from "../../config/quotes";
import { useSetting } from "../../hooks/Setting";
import Chip from "@mui/material/Chip";
import { GLOBAL_KEY, GLOBLA_RULE } from "../../config";
import { getRulesWithDefault } from "../../libs/storage";
import { kissLog } from "../../libs/log";

// 介面語言對應範例譯文的 lang 屬性，讓瀏覽器挑對中文字形（繁中用 zh-TW）
const PREVIEW_LANGS = {
  zh_TW: "zh-TW",
  zh: "zh-CN",
  en: "en",
  ja: "ja",
  ko: "ko",
};

/**
 * 範例的原文與譯文語言：英文介面時原文是中文、譯文是英文，其他介面都是英文原文配該語言譯文
 * @param {string} uiLang 介面語言
 * @returns {{ source: string, translation: string }}
 */
const getPreviewLangs = (uiLang) => ({
  source: uiLang === "en" ? PREVIEW_LANGS.zh_TW : PREVIEW_LANGS.en,
  translation: PREVIEW_LANGS[uiLang] || PREVIEW_LANGS.zh_TW,
});

/**
 * 從規則清單找出全域規則目前用的樣式。欄位缺漏時跟 matchRule 一樣退回程式內的全域規則
 * @param {Array} rules 個人規則清單
 * @returns {string}
 */
const pickGlobalTextStyle = (rules) =>
  (Array.isArray(rules)
    ? rules.find((rule) => rule.pattern === GLOBAL_KEY)?.textStyle
    : undefined) ?? GLOBLA_RULE.textStyle;

/**
 * 讀一次全域規則目前用的樣式，只讀不寫。
 * 不用 useRules：它底下的 useStorage 會把讀到的規則寫回儲存，在設定頁還會排程雲端同步。
 * @returns {string|null|undefined} undefined 表示還在讀；null 表示讀取失敗
 */
function useGlobalTextStyle() {
  const [globalTextStyle, setGlobalTextStyle] = useState(undefined);

  useEffect(() => {
    let isMounted = true;
    getRulesWithDefault()
      .then((rules) => {
        if (isMounted) setGlobalTextStyle(pickGlobalTextStyle(rules));
      })
      .catch((err) => {
        kissLog("styles setting: load rules", err);
        if (isMounted) setGlobalTextStyle(null);
      });
    return () => {
      isMounted = false;
    };
  }, []);

  return globalTextStyle;
}

/**
 * 樣式即時預覽：模擬網頁上「英文段落 + 換行 + 譯文」的實際插入方式，
 * 譯文那一行套用該樣式的 CSS。純視覺示意，對螢幕閱讀器隱藏，避免每個項目都唸一次範例句。
 *
 * @param {Object} props
 * @param {string} props.styleSlug - 樣式代號
 * @param {string} props.styleCode - 樣式 CSS
 */
function StylePreview({ styleSlug, styleCode }) {
  const i18n = useI18n();
  const {
    setting: { uiLang },
  } = useSetting();
  const langs = getPreviewLangs(uiLang);
  const previewClass = useMemo(
    () => css`
      ${styleCode}
    `,
    [styleCode]
  );

  return (
    <Box
      data-style-preview={styleSlug}
      aria-hidden="true"
      sx={{
        mt: 1,
        fontSize: 15,
        lineHeight: 1.5,
        color: "text.primary",
        overflowWrap: "anywhere",
      }}
    >
      <span lang={langs.source}>{i18n("style_preview_source")}</span>
      <br />
      <span lang={langs.translation} className={previewClass}>
        {i18n("style_preview_translation")}
      </span>
    </Box>
  );
}

/**
 * 单个自定义 CSS 样式编辑表单区域
 *
 * @param {Object} props
 * @param {Object} props.customStyle - 样式对象配置
 * @param {Function} props.deleteStyle - 删除样式回调
 * @param {Function} props.updateStyle - 保存/更新样式回调
 * @param {boolean} props.isBuiltin - 是否是系统内置的只读样式 (内置样式不允许修改和删除)
 */
function StyleFields({ customStyle, deleteStyle, updateStyle, isBuiltin }) {
  const i18n = useI18n();
  const {
    setting: { uiLang },
  } = useSetting();
  // 暂存表单输入值的状态
  const [formData, setFormData] = useState({});
  // 用于判定当前输入是否发生改变以控制保存按钮
  const [isModified, setIsModified] = useState(false);
  const confirm = useConfirm();

  // 监听外部样式更新，重置表单
  useEffect(() => {
    if (customStyle) {
      setFormData(customStyle);
    }
  }, [customStyle]);

  // 比对是否发生过修改以激活保存按钮
  useEffect(() => {
    if (!customStyle) return;
    const hasChanged = JSON.stringify(customStyle) !== JSON.stringify(formData);
    setIsModified(hasChanged);
  }, [customStyle, formData]);

  // 表单字段输入改变处理
  const handleChange = (e) => {
    e.preventDefault();
    let { name, value } = e.target;

    setFormData((prevData) => ({
      ...prevData,
      [name]: value,
    }));
  };

  // 触发样式规则更新
  const handleSave = () => {
    updateStyle(customStyle.styleSlug, formData);
  };

  // 二次确认删除自定义样式
  const handleDelete = async () => {
    const isConfirmed = await confirm({
      message: i18n("delete_style_confirm").replace(
        "{name}",
        formData?.styleName || customStyle.styleName || ""
      ),
      confirmText: i18n("delete"),
      cancelText: i18n("cancel"),
      danger: true,
    });

    if (isConfirmed) {
      deleteStyle(customStyle.styleSlug);
    }
  };

  const { styleName = "", styleCode = "" } = formData;

  // 使用 @emotion/css 动态把用户手写的 CSS 转换为随机类名挂载到预览框上展示样式效果
  const textClass = useMemo(
    () => css`
      ${styleCode}
    `,
    [styleCode]
  );

  // 动态生成一句预览文字
  const quote = useMemo(() => {
    const q = getRandomQuote();
    if (uiLang === "en") {
      return [q.zh, q.en];
    }
    return [q.en, q[uiLang]];
  }, [uiLang]);

  return (
    <Stack spacing={3}>
      {/* 实时 CSS 渲染预览展示区 */}
      <Box>
        {quote[0]}
        <br />
        <span className={textClass}>{quote[1]}</span>
      </Box>

      {/* 样式名称输入框 */}
      <TextField
        size="small"
        label={i18n("style_name")}
        name="styleName"
        value={styleName}
        onChange={handleChange}
        disabled={isBuiltin}
      />
      {/* CSS 源码编辑器 */}
      <CodeField
        size="small"
        label={i18n("style_code")}
        name="styleCode"
        value={styleCode}
        onChange={handleChange}
        maxRows={10}
        disabled={isBuiltin}
      />

      {/* 非只读的自定义样式，提供保存和删除动作按钮 */}
      {!isBuiltin && (
        <Stack
          direction="row"
          alignItems="center"
          spacing={2}
          useFlexGap
          flexWrap="wrap"
        >
          <Button
            size="small"
            variant="contained"
            onClick={handleSave}
            disabled={!isModified}
          >
            {i18n("save")}
          </Button>
          <Button
            size="small"
            variant="outlined"
            color="error"
            onClick={handleDelete}
          >
            {i18n("delete")}
          </Button>
        </Stack>
      )}
    </Stack>
  );
}

/**
 * 样式的折叠手风琴壳组件
 * 摺疊時就顯示樣式名稱與即時預覽；目前全域規則使用中的樣式加上「全域預設」標記
 */
function StyleAccordion({
  customStyle,
  deleteStyle,
  updateStyle,
  isBuiltin,
  isGlobalDefault,
}) {
  const i18n = useI18n();
  const [expanded, setExpanded] = useState(false);

  const handleChange = (e) => {
    setExpanded((pre) => !pre);
  };

  return (
    <Accordion expanded={expanded} onChange={handleChange}>
      <AccordionSummary expandIcon={<ExpandMoreIcon />}>
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Stack direction="row" spacing={1} alignItems="center">
            <Typography
              sx={{
                overflowWrap: "anywhere",
              }}
            >
              {`${customStyle.styleName}`}
            </Typography>
            {isGlobalDefault && (
              <Chip
                size="small"
                color="primary"
                variant="outlined"
                label={i18n("style_global_default")}
                data-style-default={customStyle.styleSlug}
              />
            )}
          </Stack>
          <StylePreview
            styleSlug={customStyle.styleSlug}
            styleCode={customStyle.styleCode}
          />
        </Box>
      </AccordionSummary>
      <AccordionDetails>
        {expanded && (
          <StyleFields
            customStyle={customStyle}
            deleteStyle={deleteStyle}
            updateStyle={updateStyle}
            isBuiltin={isBuiltin}
          />
        )}
      </AccordionDetails>
    </Accordion>
  );
}

/**
 * 译文展现样式设置主页面组件 (StylesSetting)
 */
export default function StylesSetting() {
  const i18n = useI18n();
  // 自定义 CSS 列表 Hook
  const { customStyles, addStyle, deleteStyle, updateStyle } = useStyleList();
  // 系统内置的只读样式配置列表
  const { builtinStyles } = useAllTextStyles();
  // 全域規則目前使用的樣式。讀完之前（undefined）或讀取失敗（null）都不標「全域預設」，
  // 免得先標在預設值上、讀到使用者的設定後又跳走
  const globalTextStyle = useGlobalTextStyle();

  // 添加新 CSS 样式
  const handleClick = (e) => {
    e.preventDefault();
    addStyle();
  };

  return (
    <Box>
      <Stack spacing={3}>
        <RefreshHint kind="save" />

        {/* 新增样式按钮 */}
        <Box>
          <Button
            size="small"
            id="add-style-button"
            variant="contained"
            onClick={handleClick}
            startIcon={<AddIcon />}
          >
            {i18n("add")}
          </Button>
        </Box>

        {/* 用户自定义的可修改样式列表 */}
        <Box>
          {customStyles.map((customStyle) => (
            <StyleAccordion
              key={customStyle.styleSlug}
              customStyle={customStyle}
              deleteStyle={deleteStyle}
              updateStyle={updateStyle}
              isGlobalDefault={customStyle.styleSlug === globalTextStyle}
            />
          ))}
        </Box>
        {/* 插件内置的只读系统样式列表 */}
        <Box>
          {builtinStyles.map((customStyle) => (
            <StyleAccordion
              key={customStyle.styleSlug}
              customStyle={customStyle}
              deleteStyle={deleteStyle}
              updateStyle={updateStyle}
              isBuiltin={true}
              isGlobalDefault={customStyle.styleSlug === globalTextStyle}
            />
          ))}
        </Box>
      </Stack>
    </Box>
  );
}
