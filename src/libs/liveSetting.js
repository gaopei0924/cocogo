/**
 * @file liveSetting.js
 * @description 設定頁存檔後，開著的分頁不必重新整理就換上的設定欄位：翻譯服務清單（金鑰、模型、網址都在裡面）、
 * 提示詞、字幕設定裡決定字幕提示詞的兩項（resolveApiPromptSettings 會讀），以及「沒有金鑰時改用 Google」
 * 實際生效要看的兩項（isKeyFallbackActive 會讀）。其他設定（黑名單、快速鍵、翻譯框版面、觸控手勢等）
 * 照舊要重新整理才會套用。
 *
 * 只放純函式、不讀儲存：Translator 也用這份清單把關（見 Translator.updateSetting），
 * 載入這裡不能把儲存相關的模組一起帶進來。
 */

// 換上新值時整個欄位取代的設定（字幕設定例外，只換下面那兩項）
export const LIVE_SETTING_KEYS = [
  "transApis",
  "prompts",
  "subtitleSetting",
  "fallbackOnMissingKey",
  "thirdPartyConsent",
];

// 字幕設定裡會影響翻譯請求的只有這兩項（字幕提示詞用全域的還是各服務自己的）
const LIVE_SUBTITLE_KEYS = ["segPromptMode", "segPromptSlug"];

const pickSubtitle = (subtitleSetting) =>
  Object.fromEntries(
    LIVE_SUBTITLE_KEYS.map((key) => [key, subtitleSetting?.[key]])
  );

/**
 * 取出用來比對的欄位。順序固定，才能直接比 JSON；沒有的欄位是 undefined，JSON 裡會略過。
 * @param {Object} [setting] 全域設定
 * @returns {Object}
 */
const pickLiveSetting = (setting) => ({
  transApis: setting?.transApis,
  prompts: setting?.prompts,
  subtitleSetting: pickSubtitle(setting?.subtitleSetting),
  fallbackOnMissingKey: setting?.fallbackOnMissingKey,
  thirdPartyConsent: setting?.thirdPartyConsent,
});

/**
 * 從剛讀到的設定算出開著的分頁要換上的欄位。
 * 設定頁每改一個開關都會把整份設定寫回去：這幾個欄位和手上的一樣時回傳 null，什麼都不必做。
 * 字幕設定只換上那兩項，其他字幕欄位維持 current 的值。
 * @param {Object} current 分頁手上的設定
 * @param {Object} latest 儲存裡最新的設定（getSettingWithDefault 讀出來的）
 * @returns {Object|null} 要換上的欄位（LIVE_SETTING_KEYS），沒有不同時是 null
 */
export const diffLiveSetting = (current, latest) => {
  const next = pickLiveSetting(latest);
  if (JSON.stringify(pickLiveSetting(current)) === JSON.stringify(next)) {
    return null;
  }
  return {
    ...next,
    transApis: Array.isArray(next.transApis) ? next.transApis : [],
    subtitleSetting: {
      ...(current?.subtitleSetting || {}),
      ...next.subtitleSetting,
    },
  };
};

/**
 * 只取出 LIVE_SETTING_KEYS 裡、patch 真的有給的欄位。
 * @param {Object} [patch]
 * @returns {Object}
 */
export const pickLiveSettingPatch = (patch) =>
  Object.fromEntries(
    LIVE_SETTING_KEYS.filter((key) =>
      Object.prototype.hasOwnProperty.call(patch || {}, key)
    ).map((key) => [key, patch[key]])
  );

// 決定請求送去哪裡、怎麼送的服務欄位（提示詞另由提示詞簽章區分，見 apis/index.js 的 promptSig）
const QUEUE_SETTING_KEYS = [
  "url",
  "key",
  "model",
  "region",
  "customHeader",
  "customBody",
  "temperature",
  "maxTokens",
  "thinkingMode",
  "thinkingEffort",
  "httpTimeout",
  "batchInterval",
  "batchSize",
  "batchLength",
];

/**
 * 批次佇列鍵用的服務設定簽章。一個批次只用第一筆任務的設定送出，佇列也沿用建立時的批次大小：
 * 開著的分頁換上新的金鑰、網址、模型或批次設定後，新的段落要排進新的佇列，
 * 不能搭上換設定前就排著的那一批、被送到舊的網址。
 * 只是記憶體裡區分佇列用的短雜湊（不是加密），鍵裡不會出現金鑰本身。
 * @param {Object} [apiSetting] 這次請求的服務設定
 * @returns {string} 8 個十六進位字元
 */
export const apiQueueSig = (apiSetting) => {
  const text = JSON.stringify(
    QUEUE_SETTING_KEYS.map((key) => apiSetting?.[key] ?? null)
  );
  // FNV-1a 32 位元
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
};
