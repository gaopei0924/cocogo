/**
 * @file youtubeMessages.js
 * @description YouTube 頁面上 window message 的驗證（字幕攔截資料、跳轉播放時間）。
 *
 * 🔒 只收同一個視窗送出的訊息（擋掉嵌入的 iframe 與其他視窗），並嚴格檢查欄位型別與大小，
 * 格式不對就整則忽略。
 *
 * 殘留風險：timedtext 資料來自注入到「頁面環境」的 XHR 攔截器（injectors/xmlhttp.js），
 * 網頁本身的腳本也在同一個視窗，照樣能送出通過檢查的假訊息；拿得到「頁面環境」的通訊管道
 * 網頁都看得到，沒有便宜又可靠的 nonce 做法。影響只限 youtube.com：顯示假字幕、
 * 讓播放器跳到某個時間，並用使用者的額度翻譯那些假字幕。網址限定 youtube.com，
 * 擴充功能不會因此替網頁去抓其他網站（Firefox MV2 的內容腳本 fetch 帶有主機權限）。
 */
import { MSG_XHR_DATA_YOUTUBE } from "../config";

export const JUMP_MESSAGE_TYPE = "KISS_TRANSLATOR_JUMP_TO_TIME";

// timedtext 網址含簽章與 pot 權杖，實際約 1～2 KB
export const MAX_TIMEDTEXT_URL_LENGTH = 16 * 1024;
// json3 字幕：12 小時的自動字幕約 5～6 MB，留足餘裕
export const MAX_TIMEDTEXT_RESPONSE_LENGTH = 32 * 1024 * 1024;
// 跳轉時間上限 7 天（毫秒）：只是合理範圍檢查，遠超過 YouTube 影片與直播回放的長度
export const MAX_JUMP_TIME_MS = 7 * 24 * 60 * 60 * 1000;

const isPlainObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const isBoundedString = (value, maxLength) =>
  typeof value === "string" && value.length > 0 && value.length <= maxLength;

/**
 * 訊息是否由目前這個視窗送出。
 * 油猴沙箱裡的 window 可能是代理物件，頁面送出的訊息 source 是真正的頁面 window（unsafeWindow）。
 * @param {MessageEvent} event
 * @returns {boolean}
 */
const isOwnWindowMessage = (event) => {
  const source = event?.source;
  if (!source) return false;
  const pageWindow =
    typeof unsafeWindow !== "undefined" ? unsafeWindow : undefined;
  return source === window || (!!pageWindow && source === pageWindow);
};

const isYouTubeHttpsUrl = (value) => {
  try {
    const { protocol, hostname } = new URL(value);
    return (
      protocol === "https:" &&
      (hostname === "youtube.com" || hostname.endsWith(".youtube.com"))
    );
  } catch {
    return false;
  }
};

/**
 * 解析 XHR 攔截器送來的 timedtext 字幕資料。
 * @param {MessageEvent} event
 * @returns {{url: string, response: string}|null} 不合格時回傳 null
 */
export function parseTimedTextMessage(event) {
  if (!isOwnWindowMessage(event)) return null;
  const { data } = event;
  if (!isPlainObject(data) || data.type !== MSG_XHR_DATA_YOUTUBE) return null;
  const { url, response } = data;
  if (
    !isBoundedString(url, MAX_TIMEDTEXT_URL_LENGTH) ||
    !isBoundedString(response, MAX_TIMEDTEXT_RESPONSE_LENGTH) ||
    !isYouTubeHttpsUrl(url)
  ) {
    return null;
  }
  return { url, response };
}

/**
 * 解析跳轉播放時間的訊息。
 * @param {MessageEvent} event
 * @returns {{time: number}|null} time 為毫秒；不合格時回傳 null
 */
export function parseJumpMessage(event) {
  if (!isOwnWindowMessage(event)) return null;
  const { data } = event;
  if (!isPlainObject(data) || data.type !== JUMP_MESSAGE_TYPE) return null;
  const { time } = data;
  const valid =
    typeof time === "number" &&
    Number.isFinite(time) &&
    time >= 0 &&
    time <= MAX_JUMP_TIME_MS;
  return valid ? { time } : null;
}
