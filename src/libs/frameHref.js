/**
 * @file frameHref.js
 * @description 決定 frame 比對規則與黑名單時使用的網址。
 *
 * srcdoc / about:blank / blob: 的 frame 自己的網址比對不到任何網址規則
 * （例如 Kobo 閱讀器的章節 iframe 是 about:srcdoc），所以改用嵌入它的頁面網址：
 * 書的內文才會套到 Kobo 規則與使用者存的個人規則，黑名單網站裡的 srcdoc / blank frame 也不再啟動。
 *
 * 這是刻意的行為：每個網站的規則（含個人規則的 injectJs / injectCss）
 * 現在也會套用到該網站的 about:blank / srcdoc frame。
 *
 * 🔒 絕不採用 document.baseURI 或 document.referrer：前者網頁能用 <base> 改，
 *    後者由導覽來源決定，都可能讓 frame 冒充別的網站去套規則或躲過黑名單。
 *    只讀瀏覽器給的 location.href（同源才讀得到）、location.ancestorOrigins 與 blob: 網址內含的來源。
 */

// 最多往上走幾層 frame，避免異常的 parent 鏈造成無窮迴圈
const MAX_FRAME_DEPTH = 32;

const WEB_HREF_PATTERN = /^(https?|file):/i;

const isWebHref = (href) =>
  typeof href === "string" && WEB_HREF_PATTERN.test(href);

// 跨源的 location 讀取會丟 SecurityError，讀不到時回傳 undefined
const readLocation = (win) => {
  try {
    return win?.location;
  } catch {
    return undefined;
  }
};

const readHref = (win) => {
  try {
    const href = readLocation(win)?.href;
    return typeof href === "string" ? href : undefined;
  } catch {
    return undefined;
  }
};

const readParent = (win) => {
  try {
    return win?.parent;
  } catch {
    return undefined;
  }
};

/**
 * 往上找第一個讀得到、而且是網頁網址的上層 frame。
 * 遇到讀不到的上層（跨源、沒有 allow-same-origin 的沙盒）就停。
 * @param {Window} win
 * @returns {string|undefined}
 */
const findParentWebHref = (win) => {
  let current = win;
  for (let depth = 0; depth < MAX_FRAME_DEPTH; depth += 1) {
    const parent = readParent(current);
    if (!parent || parent === current) return undefined;
    const href = readHref(parent);
    if (href === undefined) return undefined;
    if (isWebHref(href)) return href;
    current = parent;
  }
  return undefined;
};

/**
 * blob: 網址內含建立它的來源（blob:https://host/uuid → https://host）。
 * @param {string} href
 * @returns {string|undefined}
 */
const blobOrigin = (href) => {
  if (!href.startsWith("blob:")) return undefined;
  try {
    const { origin } = new URL(href.slice("blob:".length));
    return isWebHref(origin) ? origin : undefined;
  } catch {
    return undefined;
  }
};

/**
 * 最近一層上層 frame 的來源（只有 Chrome 系有 location.ancestorOrigins，Firefox 沒有）。
 * opaque 來源（"null"）不採用。
 * @param {Window} win
 * @returns {string|undefined}
 */
const nearestAncestorOrigin = (win) => {
  try {
    const origin = readLocation(win)?.ancestorOrigins?.[0];
    return isWebHref(origin) ? origin : undefined;
  } catch {
    return undefined;
  }
};

/**
 * 決定 frame 比對規則與黑名單用的網址。
 *
 * 1. 自己的網址是 http(s) / file：原樣回傳。
 * 2. 往上找讀得到的上層 frame，回傳第一個 http(s) / file 網址。
 * 3. blob: 網址：用網址內含的來源（加上結尾的 /）。
 * 4. 上層讀不到（例如沙盒 srcdoc）：用 location.ancestorOrigins[0]（加上結尾的 /）。
 * 5. 都沒有：回傳自己的網址。
 *
 * @param {Window} [win] 要判斷的 window，預設為目前的 window
 * @returns {string} 比對用的網址；連自己的網址都讀不到時為空字串
 */
export const resolveFrameHref = (win = window) => {
  const ownHref = readHref(win) || "";
  if (isWebHref(ownHref)) return ownHref;

  const parentHref = findParentWebHref(win);
  if (parentHref) return parentHref;

  const origin = blobOrigin(ownHref) || nearestAncestorOrigin(win);
  return origin ? `${origin}/` : ownHref;
};
