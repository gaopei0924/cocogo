import { logger } from "../libs/log.js";

/**
 * YouTube 字幕轨道数据层。
 * 只负责识别、选择和拉取 YouTube timedtext/captionTrack 数据，不参与字幕断句、翻译或页面渲染。
 */

/**
 * 简易判断两种语言编码是否属于同一语言大类。
 *
 * @param {string} lang1 第一种语言编码，如 zh-CN。
 * @param {string} lang2 第二种语言编码，如 zh-TW。
 * @returns {boolean} 前两个字符一致时返回 true。
 */
export function isSameLang(lang1, lang2) {
  if (!lang1 || !lang2) return false;
  return lang1.slice(0, 2) === lang2.slice(0, 2);
}

/**
 * 检测字幕轨是否是 Live Chat（弹幕）类型。
 *
 * @param {object|null} track YouTube captionTrack 配置项。
 * @returns {boolean} 是弹幕轨时返回 true。
 */
export function isChatCaptionTrack(track) {
  if (!track) return false;
  const name = track.name?.simpleText || track.name?.runs?.[0]?.text || "";
  return /chat/i.test(name);
}

/**
 * 根据 timedtext URL 查询参数生成字幕轨唯一 Key。
 *
 * @param {URL} potUrl 当前拦截到的 YouTube timedtext 请求 URL。
 * @returns {string} 由视频、语言、轨道类型等字段拼接的轨道标识。
 */
export function buildTrackKey(potUrl) {
  const p = potUrl.searchParams;
  return [
    p.get("v") || "",
    p.get("lang") || "",
    p.get("kind") || "",
    p.get("name") || "",
    p.get("tlang") || "",
  ].join("|");
}

/**
 * 寻找与当前拦截请求最匹配的 YouTube 字幕轨。
 *
 * @param {Array<object>} captionTracks YouTube 页面提供的字幕轨配置列表。
 * @param {string} lang 当前 timedtext 请求的语言编码。
 * @param {string|null} kind 当前 timedtext 请求的轨道类型。
 * @returns {object|null} 匹配到的 captionTrack；无法匹配时返回 null。
 */
export function findCaptionTrack(captionTracks, lang, kind) {
  logger.debug("Youtube Provider: find caption track", {
    captionTracks,
    lang,
    kind,
  });

  if (!captionTracks?.length) {
    return null;
  }

  // 优先匹配用户选择的字幕轨（语言 + kind 完全一致）。
  // 手动字幕没有 kind 字段，统一转成 null，避免 undefined !== null 导致无法匹配。
  let captionTrack = captionTracks.find(
    (item) =>
      item.languageCode === lang && (item.kind || null) === (kind || null)
  );
  if (!captionTrack) {
    captionTrack = captionTracks.find((item) => item.languageCode === lang);
  }
  if (!captionTrack) {
    const asrTrack = captionTracks.find((item) => item.kind === "asr");
    if (asrTrack) {
      captionTrack = captionTracks.find(
        (item) =>
          item.kind !== "asr" &&
          isSameLang(item.languageCode, asrTrack.languageCode)
      );
      if (!captionTrack) {
        captionTrack = asrTrack;
      }
    }
  }

  if (!captionTrack) {
    // Keep cached track metadata immutable.
    captionTrack = captionTracks[captionTracks.length - 1];
  }

  // Chat/弹幕字幕轨道自动降级为正常字幕轨道。
  if (captionTrack && isChatCaptionTrack(captionTrack)) {
    logger.debug(
      "Youtube Provider: detected chat subtitle track, switching to normal subtitle"
    );

    const nonChatSameLang = captionTracks.find(
      (item) => isSameLang(item.languageCode, lang) && !isChatCaptionTrack(item)
    );

    if (nonChatSameLang) {
      logger.debug(
        "Youtube Provider: switched to same-language non-chat track"
      );
      captionTrack = nonChatSameLang;
    } else {
      const anyNonChat = captionTracks.find(
        (item) => !isChatCaptionTrack(item)
      );
      if (anyNonChat) {
        logger.debug("Youtube Provider: switched to fallback non-chat track");
        captionTrack = anyNonChat;
      }
    }
  }

  return captionTrack;
}

/**
 * 拿不到字幕軌清單時，把攔截到的請求本身當作原文字幕軌：
 * 去掉 tlang（YouTube 自動翻譯）與 name，lang、kind 照原本的請求。
 * 回傳新的 URL，不改動傳進來的 potUrl。
 *
 * @param {URL} potUrl 當前攔截到的 timedtext 請求 URL。
 * @returns {URL} 原文字幕軌的 URL，交給 getSubtitleEvents 當 capUrl。
 */
export function getInterceptedSourceUrl(potUrl) {
  const url = new URL(potUrl.href);
  url.searchParams.delete("tlang");
  url.searchParams.delete("name");
  return url;
}

// 同一頁可能有好幾處寫到 ytInitialPlayerResponse，最多試這麼多處，避免異常頁面掃太久
const MAX_PLAYER_RESPONSE_ATTEMPTS = 5;

/**
 * 從 start 位置的「{」開始，找出與它配對的「}」。
 * 會跳過雙引號字串裡的內容（含跳脫字元），影片說明裡的「}」「};」不會被當成結尾。
 *
 * @param {string} text 原始文字。
 * @param {number} start 「{」所在的位置。
 * @returns {number} 配對的「}」位置；找不到時回傳 -1。
 */
function findJsonObjectEnd(text, start) {
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (ch === "\\") {
        i += 1;
      } else if (ch === '"') {
        inString = false;
      }
    } else if (ch === '"') {
      inString = true;
    } else if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * 從影片頁的 HTML 取出 ytInitialPlayerResponse 物件。
 * 以前用正規表示式抓到第一個「};」為止：影片說明裡只要出現「};」（例如貼了程式碼）就會在半路截斷，
 * 解析失敗後整部影片拿不到字幕軌清單。這裡改成照括號與字串配對找結尾，並依序嘗試頁面上的每一處寫入。
 *
 * @param {string} html 影片頁的 HTML。
 * @returns {object|null} 解析出的物件；找不到或都解析失敗時回傳 null。
 */
export function extractPlayerResponse(html) {
  if (typeof html !== "string") return null;

  const re = /ytInitialPlayerResponse\s*=\s*\{/g;
  for (let attempt = 0; attempt < MAX_PLAYER_RESPONSE_ATTEMPTS; attempt += 1) {
    if (!re.exec(html)) return null;
    // 比對到的最後一個字元就是物件開頭的「{」；解析失敗時下一輪從它後面繼續找
    const start = re.lastIndex - 1;
    const end = findJsonObjectEnd(html, start);
    // 配不到結尾（例如這一處其實在別的字串裡）：換下一處
    if (end < 0) continue;
    try {
      return JSON.parse(html.slice(start, end + 1));
    } catch (err) {
      logger.debug("Youtube Provider: parse ytInitialPlayerResponse", err);
    }
  }
  return null;
}

let captionTracksCache = null;

async function fetchCaptionTracks(videoId) {
  try {
    const url = `https://www.youtube.com/watch?v=${videoId}`;
    const html = await fetch(url).then((r) => r.text());
    const data = extractPlayerResponse(html);
    if (!data) return {};
    return {
      captionTracks:
        data.captions?.playerCaptionsTracklistRenderer?.captionTracks,
      fullDescription: data.videoDetails?.shortDescription || "",
    };
  } catch (err) {
    logger.info("Youtube Provider: get captionTracks", err);
    return {};
  }
}

/**
 * Fetch and cache the current video's caption metadata.
 * Reuses an in-flight request when multiple tracks arrive for the same video.
 *
 * @param {string} videoId Current video ID.
 * @returns {Promise<{captionTracks?: Array<object>, fullDescription?: string}>}
 */
export async function getCaptionTracks(videoId) {
  if (captionTracksCache?.videoId === videoId) {
    return captionTracksCache.promise;
  }

  const promise = fetchCaptionTracks(videoId);
  captionTracksCache = { videoId, promise };
  const result = await promise;

  // Do not retain failed or incomplete metadata; a later request can retry.
  if (
    !result.captionTracks?.length &&
    captionTracksCache?.promise === promise
  ) {
    captionTracksCache = null;
  }

  return result;
}

/**
 * 获取字幕详细事件数组。
 * 当前拦截响应已经是目标原文字幕时直接解析，否则按选中轨道重新请求 JSON3 字幕。
 *
 * @param {URL} capUrl 最终选中的字幕轨 baseUrl。
 * @param {URL} potUrl 当前拦截到的 timedtext 请求 URL。
 * @param {string} responseText 当前拦截请求的响应文本。
 * @returns {Promise<Array<object>|null>} YouTube json3 events 数组。
 */
export async function getSubtitleEvents(capUrl, potUrl, responseText) {
  if (
    !potUrl.searchParams.get("tlang") &&
    potUrl.searchParams.get("kind") === capUrl.searchParams.get("kind") &&
    isSameLang(potUrl.searchParams.get("lang"), capUrl.searchParams.get("lang"))
  ) {
    try {
      const json = JSON.parse(responseText);
      return json?.events;
    } catch (err) {
      logger.info("Youtube Provider: parse responseText", err);
      return null;
    }
  }

  try {
    // REVIEW: 这里沿用原有就地修改 potUrl.searchParams 的行为。
    // 如果 potUrl 被其他调用方共享，可能产生副作用；本次拆分不改变该行为。
    potUrl.searchParams.delete("tlang");
    potUrl.searchParams.delete("name");
    potUrl.searchParams.set("lang", capUrl.searchParams.get("lang"));
    potUrl.searchParams.set("fmt", "json3");
    if (capUrl.searchParams.get("kind")) {
      potUrl.searchParams.set("kind", capUrl.searchParams.get("kind"));
    } else {
      potUrl.searchParams.delete("kind");
    }

    const res = await fetch(potUrl.href);
    if (res?.ok) {
      const json = await res.json();
      return json?.events;
    }
    logger.info(`Youtube Provider: Failed to fetch subtitles: ${res.status}`);
    return null;
  } catch (error) {
    logger.info("Youtube Provider: fetching subtitles error", error);
    return null;
  }
}
