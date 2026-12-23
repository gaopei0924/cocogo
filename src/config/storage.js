/**
 * @file storage.js
 * @description 存储相关的常量配置模块。定义保存在本地（如 chrome.storage.local）和云端同步（如 WebDAV）中的键名 (Key) 及版本化规则。
 */

import { APP_VERSION } from "./app";
import { STORAGE_PREFIX, SYNC_FILE_PREFIX } from "./brand";

// --- 云端同步时的 JSON 数据文件名 (包含主版本号做兼容性隔离) ---
export const KV_RULES_KEY = `${SYNC_FILE_PREFIX}-rules_v${APP_VERSION[0]}.json`; // 同步的自定义规则文件名
export const KV_WORDS_KEY = `${SYNC_FILE_PREFIX}-words.json`; // 同步的生词本文件名
export const KV_RULES_SHARE_KEY = `${SYNC_FILE_PREFIX}-rules-share_v${APP_VERSION[0]}.json`; // 共享/订阅规则文件名
export const KV_SETTING_KEY = `${SYNC_FILE_PREFIX}-setting_v${APP_VERSION[0]}.json`; // 同步的全局设置文件名

// ⚠️ 以下两个 Salt 是导出/同步配置的「加解密盐值」，不是品牌字串。
//    改动会导致既有的加密备份与分享连结全部无法解密（资料完整性问题，非品牌问题）。
//    它只存在于原始码，使用者永远看不到 —— 一律原样保留，不要动。
export const KV_SALT_SYNC = "KISS-Translator-SYNC"; // 导出同步配置加密时的 Salt
export const KV_SALT_SHARE = "KISS-Translator-SHARE"; // 导出共享配置加密时的 Salt

// --- 浏览器本地存储 (chrome.storage 或 localStorage) 的键名 ---
// 舊版微軟翻譯的授權 Token 快取鍵名。現在的微軟翻譯不取 token，程式已不讀寫它；
// 舊使用者的儲存裡可能還留著這筆資料，保留鍵名以免日後被挪作他用
export const STOKEY_MSAUTH = `${STORAGE_PREFIX}_msauth`;
export const STOKEY_BDAUTH = `${STORAGE_PREFIX}_bdauth`; // 百度翻译授权 Token 缓存键名
export const STOKEY_SETTING_OLD = `${STORAGE_PREFIX}_setting`; // 旧版全局配置的缓存键名
export const STOKEY_RULES_OLD = `${STORAGE_PREFIX}_rules`; // 旧版网页规则的缓存键名
export const STOKEY_SETTING = `${STORAGE_PREFIX}_setting_v${APP_VERSION[0]}`; // 当前大版本全局配置缓存键名
export const STOKEY_SETTING_BACKUP_V1_BEFORE_V2 = `${STOKEY_SETTING}_backup_v1_before_v2`; // settings v1 升级 v2 前的完整备份
export const STOKEY_RULES = `${STORAGE_PREFIX}_rules_v${APP_VERSION[0]}`; // 当前大版本网页规则缓存键名
export const STOKEY_WORDS = `${STORAGE_PREFIX}_words`; // 用户生词本 (高亮词汇) 缓存键名
export const STOKEY_SYNC = `${STORAGE_PREFIX}_sync`; // 同步接口及凭证配置缓存键名
export const STOKEY_FAB = `${STORAGE_PREFIX}_fab`; // 网页翻译悬浮球最近一次位置等配置缓存键名
export const STOKEY_TRANBOX = `${STORAGE_PREFIX}_tranbox`; // 划词翻译框的最后状态缓存键名
export const STOKEY_SEPARATE_WINDOW = `${STORAGE_PREFIX}_separate_window`; // 划词翻译独立小窗口的最后边界尺寸(坐标及宽高)缓存键名
export const STOKEY_SUBTITLE_POS = `${STORAGE_PREFIX}_subtitle_pos`; // 使用者拖過的影片字幕框位置（距離播放器底部的高度比例），以及在 YouTube 選單裡調的字幕大小，只存在這台裝置
export const STOKEY_PANEL = `${STORAGE_PREFIX}_panel`; // Cocogo 面板的「更多選項」展開還是收起，只存在這台裝置，不進雲端同步與設定匯出
export const STOKEY_RULESCACHE_PREFIX = `${STORAGE_PREFIX}_rulescache_`; // 网页规则匹配缓存键名前缀
export const STOKEY_DISABLED_SUB_RULES = `${STORAGE_PREFIX}_disabled_sub_rules`; // 被用户手动禁用的订阅规则 ID 集合的缓存键名
export const STOKEY_HOUSEKEEPING_AT = `${STORAGE_PREFIX}_housekeeping_at`; // 背景頁上次每日整理（清過期快取、更新訂閱規則）的時間（毫秒），只存在這台裝置，不進雲端同步

// --- 翻译 HTTP 请求的缓存配置 ---
export const CACHE_NAME = `${STORAGE_PREFIX}_cache`; // 翻译接口响应缓存的 CacheStorage 名称
export const DEFAULT_CACHE_TIMEOUT = 3600 * 24 * 7; // 默认翻译请求缓存有效期 (单位：秒，即 7 天)
