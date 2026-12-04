import { useCallback, useMemo } from "react";
import { useSetting } from "./Setting";
import { DEFAULT_CUSTOM_STYLES, OPT_STYLE_ALL } from "../config/styles";
import { builtinStylesMap } from "../libs/style";
import { useI18n } from "./I18n";

// 内部状态 Hook，解构并提供用户自定义样式列表和更新方法
function useStyleState() {
  const { setting, updateSetting } = useSetting();
  const customStyles = setting?.customStyles || [];

  return { customStyles, updateSetting };
}

// 預設的自訂樣式在安裝時以英文名「Custom Style」存進設定；沒改過名字的照介面語言顯示
// （中文介面原本會在樣式清單、Popup 與規則的樣式選單裡露出一個英文名稱）
export const DEFAULT_CUSTOM_STYLE_NAME = DEFAULT_CUSTOM_STYLES[0].styleName;

/**
 * 沒改過名字的預設自訂樣式換成介面語言的名稱；其他樣式原樣回傳。
 * @param {{styleName?: string}} style
 * @param {Function} i18n
 */
export const localizeCustomStyle = (style, i18n) =>
  style?.styleName === DEFAULT_CUSTOM_STYLE_NAME
    ? {
        ...style,
        styleName: i18n("custom_style_default_name", DEFAULT_CUSTOM_STYLE_NAME),
      }
    : style;

/**
 * 用户自定义样式列表管理的自定义 Hook
 */
export function useStyleList() {
  const { customStyles: storedStyles, updateSetting } = useStyleState();
  const i18n = useI18n();
  const customStyles = useMemo(
    () => (storedStyles || []).map((style) => localizeCustomStyle(style, i18n)),
    [storedStyles, i18n]
  );

  // 添加新的自定义 CSS 样式项，预设为样式模版中的第一个样式并生成新的 UUID 作为标识
  const addStyle = useCallback(() => {
    const defaultStyle = DEFAULT_CUSTOM_STYLES[0];
    const uuid = crypto.randomUUID();
    const styleSlug = `custom_${crypto.randomUUID()}`;
    const styleName = `Style_${uuid.slice(0, 8)}`;
    const newStyle = {
      ...defaultStyle,
      styleSlug,
      styleName,
    };
    updateSetting((prev) => ({
      ...prev,
      customStyles: [...(prev?.customStyles || []), newStyle],
    }));
  }, [updateSetting]);

  // 删除特定的自定义 CSS 样式项
  const deleteStyle = useCallback(
    (styleSlug) => {
      updateSetting((prev) => ({
        ...prev,
        customStyles: (prev?.customStyles || []).filter(
          (item) => item.styleSlug !== styleSlug
        ),
      }));
    },
    [updateSetting]
  );

  // 更新特定自定义样式的属性数据（例如 styleName 或 styleCode 等）
  const updateStyle = useCallback(
    (styleSlug, updateData) => {
      updateSetting((prev) => ({
        ...prev,
        customStyles: (prev?.customStyles || []).map((item) =>
          item.styleSlug === styleSlug ? { ...item, ...updateData } : item
        ),
      }));
    },
    [updateSetting]
  );

  return {
    customStyles,
    addStyle,
    deleteStyle,
    updateStyle,
  };
}

/**
 * 获取系统内置及用户自定义所有文本样式的自定义 Hook
 */
export function useAllTextStyles() {
  const { customStyles } = useStyleList();
  const i18n = useI18n();

  // 获取本地化的系统内置文本样式列表
  const builtinStyles = useMemo(
    () =>
      OPT_STYLE_ALL.map((styleSlug) => ({
        styleSlug,
        styleName: i18n(styleSlug),
        styleCode: builtinStylesMap[styleSlug] || "",
      })),
    [i18n]
  );

  // 拼接系统内置和用户自定义样式，生成用于界面展示的所有文本样式集合
  const allTextStyles = useMemo(() => {
    return [...builtinStyles, ...customStyles];
  }, [builtinStyles, customStyles]);

  return { builtinStyles, customStyles, allTextStyles };
}
