/**
 * @file url.js
 * @description 应用链接与接口 URL 常量定义模块。定义本地 CacheStorage 所需的伪 HTTP URL 作为拦截 Key，以及 GitHub 仓库相关的外部文档链接。
 */

import { DOM_PREFIX } from "./brand";

// --- 缓存拦截用的虚拟伪 URL，用于本地 Cache 系统的键名区分 ---
export const URL_CACHE_TRAN = `https://${DOM_PREFIX}/translate`; // 网页正文翻译结果缓存 Key
export const URL_CACHE_SUBTITLE = `https://${DOM_PREFIX}/subtitle`; // 字幕翻译结果缓存 Key
export const URL_CACHE_DELANG = `https://${DOM_PREFIX}/detectlang`; // 语言判定结果缓存 Key
export const URL_CACHE_BINGDICT = `https://${DOM_PREFIX}/bingdict`; // 必应词典查询结果缓存 Key
export const URL_CACHE_DICT = `https://${DOM_PREFIX}/dict`; // AI 词典结果缓存 Key
export const URL_CACHE_CONTEXT = `https://${DOM_PREFIX}/context`; // 智能上下文分析结果缓存 Key

// --- 外部相关的开源仓库及文档地址 ---
// 全部指向 Cocogo 自有的公开 assets repo（gaopei0924/cocogo-rules）。
// 主程式码 repo 目前为私人，其连结不可放在使用者可见处（会 404）。
export const URL_COCOGO_ASSETS = "https://github.com/gaopei0924/cocogo-rules"; // 公开资源库（规则、版本档、说明文件）
export const URL_KISS_WORKER = `${URL_COCOGO_ASSETS}#cocogo-sync`; // Cocogo Sync 自建同步服务说明
export const URL_GITHUB_GIST_TOKEN =
  "https://github.com/settings/personal-access-tokens"; // GitHub Fine-grained Token 设置页
export const URL_KISS_PROXY = `${URL_COCOGO_ASSETS}#proxy`; // 翻译 API 跨域中转代理说明
export const URL_KISS_RULES = URL_COCOGO_ASSETS; // 网页翻译适配规则项目地址
export const URL_KISS_RULES_NEW_ISSUE = `${URL_COCOGO_ASSETS}/issues/new`; // 反馈网页翻译规则故障的 Issue 链接
export const URL_RAW_PREFIX =
  "https://raw.githubusercontent.com/gaopei0924/cocogo-rules/main"; // 访问 GitHub 原始文件的 URL 前缀 (用于拉取「关于」页的 README 等)
