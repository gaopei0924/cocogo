/**
 * @file app.js
 * @description 定义应用的基本信息与全局 UI 常量，例如 DOM 注入元素的 ID、版本解析以及主题名称。
 */

import { DOM_PREFIX } from "./brand";

// 统一格式化应用名称，将空格替换为 "-"
// ⚠️ 这三个常量属于「显示层」，仅用于 UI 文案与日志前缀。
//    DOM 元素 ID、CSS class、注入标签名、储存键一律改用 config/brand.js 的契约层常量，
//    不得再由 APP_NAME / APP_LCNAME 衍生（详见 brand.js 的说明）。
export const APP_NAME = process.env.REACT_APP_NAME.trim()
  .split(/\s+/)
  .join("-");
export const APP_LCNAME = APP_NAME.toLowerCase(); // 应用名称小写
export const APP_UPNAME = APP_NAME.toUpperCase(); // 应用名称大写

// 注入到网页 DOM 中的特定元素 ID，使用契约层前缀防冲突
export const APP_CONSTS = {
  fabID: `${DOM_PREFIX}-fab`, // 悬浮翻译球元素的 ID
  boxID: `${DOM_PREFIX}-box`, // 划词/查词翻译面板元素的 ID
  popupID: `${DOM_PREFIX}-popup`, // 弹出页/提示框的 ID
};

// 当前应用的版本，按点号拆分成数组 (例如: "1.0.2" -> ["1", "0", "2"])
export const APP_VERSION = process.env.REACT_APP_VERSION.split(".");

// 主题模式常量
export const THEME_LIGHT = "light"; // 浅色模式
export const THEME_DARK = "dark"; // 深色模式
