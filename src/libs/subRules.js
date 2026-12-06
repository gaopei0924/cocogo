import { COCOGO_ONLY_RULES, GLOBAL_KEY } from "../config";
import {
  getSyncWithDefault,
  putSync,
  setSubRules,
  getSubRules,
} from "./storage";
import { apiFetch } from "../apis";
import { checkRules } from "./rules";
import { isAllchar } from "./utils";
import { kissLog } from "./log";

/**
 * 預設的三個訂閱源，以及補上 Cocogo 規則時要套用的 transOpen。
 * 基本版不覆寫（undefined，沿用規則本身的值）；ON / OFF 版與遠端檔案一致，強制開或關。
 * 每次呼叫才讀 env，未設定（空字串或 undefined）的網址不算預設訂閱源。
 * @returns {Array<[string, string|undefined]>} [網址, transOpen] 清單
 */
const defaultSubUrls = () =>
  [
    [process.env.REACT_APP_RULESURL, undefined],
    [process.env.REACT_APP_RULESURL_ON, "true"],
    [process.env.REACT_APP_RULESURL_OFF, "false"],
  ].filter(([subUrl]) => typeof subUrl === "string" && subUrl.trim() !== "");

const trimPattern = (pattern) =>
  typeof pattern === "string" ? pattern.trim() : "";

/**
 * 依訂閱源的開關版本產生 Cocogo 規則，並經過 checkRules 讓欄位形狀與遠端規則一致。
 * 必須在函式內呼叫 checkRules：rules.js 與本檔互相 import，模組頂層呼叫會碰到還沒初始化的匯出。
 * @param {string|undefined} transOpen 要套用的 transOpen，undefined 表示不覆寫
 * @returns {Array<Object>} 新的規則陣列（不變更 COCOGO_ONLY_RULES）
 */
const cocogoRulesFor = (transOpen) =>
  checkRules(
    transOpen === undefined
      ? COCOGO_ONLY_RULES
      : COCOGO_ONLY_RULES.map((rule) => ({ ...rule, transOpen }))
  );

/**
 * 在預設訂閱源的規則後面補上遠端沒有的 Cocogo 規則（COCOGO_ONLY_RULES，例如 Kobo）。
 *
 * Cocogo 規則是預設訂閱源的退路層：遠端檔案只收上游的規則，Cocogo 自己加的規則不在裡面，
 * 而快取一律只存遠端下載的原始資料，所以每次讀取時才補上。
 * 只補 COCOGO_ONLY_RULES，不補 BUILTIN_RULES 裡上游規則的本機副本：那些遠端都有，
 * 補了會讓遠端刪掉或改名的規則又跑回來。
 * 同 pattern（去除前後空白後比對）一律以遠端為準；使用者自己加的訂閱源原樣回傳。
 *
 * Cocogo 規則之間的先後順序要維持：findMatchingRule 取第一條比對到的規則，比較專門的
 * （readnow.kobo.com）一定要排在比較寬的（*.kobo.com）前面。清單裡已經有後面那條時，
 * 缺的這條插在它前面，不能補在最後。會遇到這種清單的情況：舊版建置把當時的內建規則
 * （只有 *.kobo.com）寫進快取初值，之後一直沒同步成功就升級；或遠端檔案日後只收了其中一條。
 *
 * @param {string} url 訂閱規則的 URL
 * @param {Array<Object>} rules 遠端（或快取）的規則清單
 * @returns {Array<Object>} 預設訂閱源回傳新陣列；其他訂閱源回傳原清單
 */
export const withBuiltinRules = (url, rules) => {
  const defaultSub = defaultSubUrls().find(([subUrl]) => subUrl === url);
  if (!defaultSub) {
    return rules;
  }

  const merged = Array.isArray(rules) ? [...rules] : [];
  const indexOfPattern = (pattern) =>
    merged.findIndex(
      (rule) => trimPattern(rule?.pattern) === trimPattern(pattern)
    );
  const cocogoRules = cocogoRulesFor(defaultSub[1]);

  // 從最後一條往前補：輪到某一條時，排在它後面的 Cocogo 規則都已經在清單裡了
  for (let i = cocogoRules.length - 1; i >= 0; i -= 1) {
    const rule = cocogoRules[i];
    if (indexOfPattern(rule.pattern) !== -1) {
      continue;
    }
    const laterIndexes = cocogoRules
      .slice(i + 1)
      .map(({ pattern }) => indexOfPattern(pattern))
      .filter((index) => index !== -1);
    const insertAt = laterIndexes.length
      ? Math.min(...laterIndexes)
      : merged.length;
    merged.splice(insertAt, 0, rule);
  }
  return merged;
};

/**
 * 更新指定订阅源的本地缓存同步时间戳。
 * @param {string} url 订阅规则的 URL
 */
const updateSyncDataCache = async (url) => {
  const { dataCaches = {} } = await getSyncWithDefault();
  await putSync({ dataCaches: { ...dataCaches, [url]: Date.now() } });
};

/**
 * 从远程 URL 同步/下载订阅规则，校验合法性后存入本地。
 * 快取只存遠端下載的原始資料；回傳值是補上 Cocogo 規則後的清單（見 withBuiltinRules）。
 * @param {string} url 订阅规则的远程地址
 * @returns {Promise<Array<Object>>} 过滤清洗后的规则列表
 */
export const syncSubRules = async (url) => {
  // 从远程拉取规则数据
  const res = await apiFetch(url);
  // 校验规则格式，并过滤掉 pattern 为全局匹配星号 "*" 的规则，以防止订阅规则劫持用户的全局设置
  const rules = checkRules(res).filter(
    ({ pattern }) => !isAllchar(pattern, GLOBAL_KEY)
  );
  if (rules.length > 0) {
    await setSubRules(url, rules);
  }
  return withBuiltinRules(url, rules);
};

/**
 * 遍历并同步所有订阅规则源。
 * @param {Array<Object>} subrulesList 包含订阅信息的列表，每项需有 url 字段
 * @returns {Promise<number>} 成功同步了幾個訂閱源
 */
export const syncAllSubRules = async (subrulesList) => {
  let synced = 0;
  for (const subrules of subrulesList) {
    try {
      await syncSubRules(subrules.url);
      await updateSyncDataCache(subrules.url);
      synced += 1;
    } catch (err) {
      // 记录单个订阅源同步失败的日志，不影响后续其他订阅源同步
      kissLog(`sync subrule error: ${subrules.url}`, err);
    }
  }
  return synced;
};

// 自動同步訂閱規則的間隔：一天
export const SUB_RULES_SYNC_INTERVAL = 24 * 60 * 60 * 1000;
// 每個訂閱源都失敗（多半是剛好離線）時，多久之後可以再試
export const SUB_RULES_RETRY_AFTER = 60 * 60 * 1000;
// 背景頁的每日整理滿一天就呼叫這裡，而上次記下的同步時間會比上次整理晚一點（先清快取才同步）：
// 放寬幾分鐘，才不會因為差幾秒就拖到後天
const SUB_RULES_SYNC_SLACK = 5 * 60 * 1000;

/**
 * 根据时间间隔（目前为24小时）尝试增量同步所有选中的订阅规则。
 * 以前每個訂閱源都失敗時也記成剛同步過，離線時開的瀏覽器要等到隔天以後才會再試；
 * 現在一個都沒成功時記成「差一小時滿一天」，大約一小時後的下一次呼叫就會再試。
 * @param {Object} params
 * @param {Array<Object>} params.subrulesList 订阅列表
 */
export const trySyncAllSubRules = async ({ subrulesList }) => {
  try {
    const { subRulesSyncAt } = await getSyncWithDefault();
    const now = Date.now();
    const interval = SUB_RULES_SYNC_INTERVAL;

    if (now - subRulesSyncAt > interval - SUB_RULES_SYNC_SLACK) {
      // 同步订阅规则
      const synced = await syncAllSubRules(subrulesList);
      const failedAll = synced === 0 && subrulesList.length > 0;
      await putSync({
        subRulesSyncAt: failedAll
          ? now - interval + SUB_RULES_RETRY_AFTER
          : now,
      });
    }
  } catch (err) {
    kissLog("try sync all subrules", err);
  }
};

/**
 * 优先从本地缓存加载订阅规则，缓存不存在或为空时再发起网络同步。
 * 預設訂閱源一律補上 Cocogo 規則；沒有快取又下載失敗時（例如離線的全新安裝）記錄錯誤後
 * 只回傳 Cocogo 規則，不拋錯，Kobo 規則仍然有效。
 * @param {string} url 订阅规则的 URL
 * @returns {Promise<Array<Object>>} 订阅规则数组；自訂訂閱源报错或为空时返回空数组 `[]`
 */
export const loadOrFetchSubRules = async (url) => {
  const cached = await getSubRules(url);
  if (Array.isArray(cached) && cached.length > 0) {
    return withBuiltinRules(url, cached);
  }

  // 如果本地没有缓存，或者缓存数据为空，则请求网络拉取
  let rules;
  try {
    rules = await syncSubRules(url);
  } catch (err) {
    kissLog(`load subrules error: ${url}`, err);
    return withBuiltinRules(url, []);
  }
  // 只有下載成功才記錄同步時間，離線時下次讀取會再試
  await updateSyncDataCache(url);
  return rules;
};
