#!/usr/bin/env node
// webdav web 版實測：載入真正出貨的 node_modules/webdav/dist/web/index.js，
// 對本機的假 WebDAV 伺服器跑一輪與 src/libs/sync.js syncByWebdav 相同的呼叫。
// 用法：pnpm smoke:webdav [另一份 webdav/dist/web/index.js 的路徑]
//   例如拿舊版的 web 版來比對：pnpm smoke:webdav /tmp/webdav-5.8.0/package/dist/web/index.js
// 結果以 JSON 輸出到 stdout；任何一項不符預期時 exit code 為 1。webdav-smoke.test.js 會在 pnpm test 時執行它。
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../.."
);
const DEFAULT_TARGET = path.join(
  ROOT_DIR,
  "node_modules/webdav/dist/web/index.js"
);
const BASE_PATH = "/dav";
const CREDENTIALS = Object.freeze({
  username: "cocogo",
  password: "app-token",
});
const EXPECTED_AUTH = `Basic ${Buffer.from(
  `${CREDENTIALS.username}:${CREDENTIALS.password}`
).toString("base64")}`;
const LAST_MODIFIED = "Thu, 30 Oct 2026 01:02:03 GMT";
// syncByWebdav 寫的是 /cocogo/<KV_*_KEY>；檔名加上空白、中文與 & 測試編碼
const SYNC_DIR = "/cocogo";
const SYNC_FILE = `${SYNC_DIR}/cocogo-rules_v2 測試 & x.json`;
const ENTITY_LEVELS = 6;
const MAX_DISPLAYNAME_LENGTH = 1000;

const encodeHref = (davPath, isDir) =>
  `${BASE_PATH}${davPath
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/")}${isDir && davPath !== "/" ? "/" : ""}`;

const davProps = (prefix, { isDir, size }) => {
  const tag = (name, body = "") =>
    body
      ? `<${prefix}${name}>${body}</${prefix}${name}>`
      : `<${prefix}${name}/>`;
  const resourcetype = isDir
    ? tag("resourcetype", tag("collection"))
    : tag("resourcetype");
  const fileProps = isDir
    ? ""
    : tag("getcontentlength", String(size)) +
      tag("getcontenttype", "application/json") +
      tag("getetag", `"etag-${size}"`);
  return tag("getlastmodified", LAST_MODIFIED) + resourcetype + fileProps;
};

// 三種常見寫法：Nextcloud／SabreDAV 的 d:、Apache mod_dav 的 D:、預設命名空間
const MULTISTATUS_STYLES = Object.freeze({
  d: (href, item) =>
    `<?xml version="1.0" encoding="utf-8"?><d:multistatus xmlns:d="DAV:" xmlns:s="http://sabredav.org/ns" xmlns:oc="http://owncloud.org/ns"><d:response><d:href>${href}</d:href><d:propstat><d:prop>${davProps("d:", item)}<oc:id>00000123</oc:id></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat><d:propstat><d:prop><d:quota-used-bytes/></d:prop><d:status>HTTP/1.1 404 Not Found</d:status></d:propstat></d:response></d:multistatus>`,
  D: (href, item) =>
    `<?xml version="1.0" encoding="UTF-8"?>\n<D:multistatus xmlns:D="DAV:">\n <D:response>\n  <D:href>${href}</D:href>\n  <D:propstat>\n   <D:prop>\n    ${davProps("D:", item)}\n   </D:prop>\n   <D:status>HTTP/1.1 200 OK</D:status>\n  </D:propstat>\n </D:response>\n</D:multistatus>\n`,
  default: (href, item) =>
    `<?xml version="1.0"?><multistatus xmlns="DAV:"><response><href>${href}</href><propstat><prop>${davProps("", item)}</prop><status>HTTP/1.1 200 OK</status></propstat></response></multistatus>`,
});

const readBody = (req) =>
  new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });

const toDavPath = (url) => {
  const pathname = decodeURIComponent(
    new URL(url, "http://localhost").pathname
  );
  const relative = pathname.slice(BASE_PATH.length).replace(/\/$/, "");
  return relative || "/";
};

/**
 * 記憶體裡的最小 WebDAV 伺服器：PROPFIND（Depth 0）、MKCOL、PUT、GET，並檢查 Basic 驗證。
 *
 * @param {(href: string, item: {isDir: boolean, size?: number}) => string} renderMultistatus
 */
const createDavHandler = (renderMultistatus) => {
  const dirs = new Set(["/"]);
  const files = new Map();
  const stats = { requests: 0 };
  const respond = (res, status, headers = {}, body = "") => {
    res.writeHead(status, headers);
    res.end(body);
  };
  const handle = async (req, res) => {
    stats.requests += 1;
    const body = await readBody(req);
    if (req.headers.authorization !== EXPECTED_AUTH) return respond(res, 401);
    const davPath = toDavPath(req.url);
    if (req.method === "PROPFIND") {
      const isDir = dirs.has(davPath);
      if (!isDir && !files.has(davPath)) return respond(res, 404);
      const item = {
        isDir,
        size: isDir ? 0 : Buffer.byteLength(files.get(davPath)),
      };
      const xml = renderMultistatus(encodeHref(davPath, isDir), item);
      return respond(
        res,
        207,
        { "Content-Type": "application/xml; charset=utf-8" },
        xml
      );
    }
    if (req.method === "MKCOL") {
      dirs.add(davPath);
      return respond(res, 201);
    }
    if (req.method === "PUT") {
      files.set(davPath, body);
      return respond(res, 201);
    }
    if (req.method === "GET" && files.has(davPath)) {
      return respond(
        res,
        200,
        { "Content-Type": "application/json" },
        files.get(davPath)
      );
    }
    return respond(res, req.method === "GET" ? 404 : 405);
  };
  return { handle, stats };
};

const withServer = async (handler, run) => {
  const server = http.createServer((req, res) => {
    handler(req, res).catch(() => {
      res.writeHead(500);
      res.end();
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    return await run(`http://127.0.0.1:${server.address().port}${BASE_PATH}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
};

/**
 * 與 sync.js ensureWebdavRequestPatched() 相同的補丁形狀，多記一個呼叫次數。
 * patch 是全域的，所以每次換新的計數器重新安裝。
 */
const installRequestPatch = (webdav) => {
  const counter = { calls: 0 };
  webdav.getPatcher().patch("request", (opts) => {
    counter.calls += 1;
    return fetch(opts.url, {
      method: opts.method,
      headers: opts.headers,
      body: opts.data,
      cache: "no-store",
    });
  });
  return counter;
};

const runSyncFlow = async (webdav, baseUrl) => {
  const client = webdav.createClient(baseUrl, CREDENTIALS);
  const data = {
    key: "cocogo-rules_v2.json",
    value: 'cipher:{"中文":"<b>&</b>"}',
    updateAt: 123,
  };
  const result = { dirExistsBefore: await client.exists(SYNC_DIR) };
  if (result.dirExistsBefore === false) await client.createDirectory(SYNC_DIR);
  result.dirExistsAfter = await client.exists(SYNC_DIR);
  result.fileExistsBefore = await client.exists(SYNC_FILE);
  await client.putFileContents(SYNC_FILE, JSON.stringify(data, null, 2));
  result.fileExistsAfter = await client.exists(SYNC_FILE);
  const text = await client.getFileContents(SYNC_FILE, { format: "text" });
  result.roundTripEqual =
    JSON.stringify(JSON.parse(text)) === JSON.stringify(data);
  const stat = await client.stat(SYNC_FILE);
  result.stat = { type: stat.type, size: stat.size, basename: stat.basename };
  return result;
};

const checkStyle = async (webdav, renderMultistatus) => {
  const { handle, stats } = createDavHandler(renderMultistatus);
  const counter = installRequestPatch(webdav);
  try {
    const flow = await withServer(handle, (baseUrl) =>
      runSyncFlow(webdav, baseUrl)
    );
    return {
      ...flow,
      patchedRequests: counter.calls,
      serverRequests: stats.requests,
    };
  } catch (error) {
    return { error: String((error && error.message) || error) };
  }
};

const isStyleOk = (result) =>
  !result.error &&
  result.dirExistsBefore === false &&
  result.dirExistsAfter === true &&
  result.fileExistsBefore === false &&
  result.fileExistsAfter === true &&
  result.roundTripEqual === true &&
  result.stat.type === "file" &&
  result.stat.size > 0 &&
  result.patchedRequests > 0 &&
  result.patchedRequests === result.serverRequests;

// 十億笑聲（billion laughs）：每一層把上一層重複 10 次，展開後 displayname 會有 10^(層數+1) 字元
const entityBombXml = () => {
  const entities = Array.from(
    { length: ENTITY_LEVELS },
    (_, i) => i + 1
  ).reduce(
    (decl, level) =>
      `${decl}<!ENTITY a${level} "${`&a${level - 1};`.repeat(10)}">`,
    '<!ENTITY a0 "AAAAAAAAAA">'
  );
  return `<?xml version="1.0"?><!DOCTYPE d:multistatus [${entities}]><d:multistatus xmlns:d="DAV:"><d:response><d:href>${BASE_PATH}/f</d:href><d:propstat><d:prop><d:displayname>&a${ENTITY_LEVELS};</d:displayname><d:resourcetype/><d:getcontentlength>1</d:getcontentlength></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>`;
};

const checkEntityExpansion = async (webdav) => {
  installRequestPatch(webdav);
  const handle = async (req, res) => {
    await readBody(req);
    res.writeHead(207, { "Content-Type": "application/xml" });
    res.end(entityBombXml());
  };
  const startedAt = Date.now();
  try {
    const { data } = await withServer(handle, (baseUrl) =>
      webdav.createClient(baseUrl, CREDENTIALS).stat("/f", { details: true })
    );
    const displayname = String((data.props && data.props.displayname) ?? "");
    return {
      displaynameLength: displayname.length,
      ms: Date.now() - startedAt,
    };
  } catch (error) {
    // 解析器直接拒絕也算安全，只要不是展開後才出錯
    return {
      rejected: String((error && error.message) || error).slice(0, 200),
    };
  }
};

const readWebdavVersion = (target) => {
  const packageJson = path.resolve(path.dirname(target), "../../package.json");
  try {
    return JSON.parse(fs.readFileSync(packageJson, "utf8")).version;
  } catch (error) {
    return `unknown (${error.message})`;
  }
};

const main = async () => {
  const target = path.resolve(process.argv[2] || DEFAULT_TARGET);
  const webdav = await import(pathToFileURL(target).href);
  const styles = {};
  for (const [name, render] of Object.entries(MULTISTATUS_STYLES)) {
    styles[name] = await checkStyle(webdav, render);
  }
  const entityExpansion = await checkEntityExpansion(webdav);
  const entityOk =
    entityExpansion.rejected !== undefined ||
    entityExpansion.displaynameLength < MAX_DISPLAYNAME_LENGTH;
  const ok = Object.values(styles).every(isStyleOk) && entityOk;
  const report = {
    target,
    webdavVersion: readWebdavVersion(target),
    ok,
    styles,
    entityExpansion,
  };
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  process.exitCode = ok ? 0 : 1;
};

main().catch((error) => {
  process.stderr.write(
    `webdav smoke test 無法執行：${(error && error.stack) || error}\n`
  );
  process.exitCode = 1;
});
