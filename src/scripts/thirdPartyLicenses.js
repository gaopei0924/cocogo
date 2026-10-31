// 產生 public/THIRD-PARTY-LICENSES.txt 的純邏輯（讀檔與執行 pnpm 交給 gen-third-party-licenses.mjs）。
// 用 CommonJS 寫，讓 .mjs 腳本與 Jest 測試都能直接載入。

const path = require("path");

const RULE = "=".repeat(80);
const THIN_RULE = "-".repeat(80);
const NO_NOTICE =
  "(no copyright notice found in the files distributed with this package)";

// LICENSE、LICENSE.md、LICENSE-MIT.txt、LICENSE.BSD、LICENCE、COPYING、License……
const LICENSE_FILE_PATTERN = /^(licen[cs]e|copying)([-._].*)?$/i;
// 優先挑主要的 README，README.ru.md 這類翻譯版排後面
const README_FILE_PATTERN = /^readme(\.(md|markdown|mdown|mkd|txt))?$/i;
const NOTICE_START_PATTERN = /^(copyright\b|©|\(c\))/i;
// 授權條文本身或換行斷出來的片段，看起來像著作權行但其實不是
const BOILERPLATE_PATTERNS = [
  /^copyright\s*:?\s*$/i,
  /^copyright\s*(license|notice|statement|holders?|owners?|law|claims?|and\b|or\b|--)/i,
  /\[yyyy\]|\{yyyy\}|<year>|\[name of copyright owner\]|<copyright holders?>/i,
  /^\(c\)\s+(you|under|the|any|if|to|in|a|an|such|its|each|for)\b/i,
];
// 行首的註解符號、Markdown 標題／引言／清單符號與粗體（"* Copyright"、"# Copyright"、"> **Copyright"）
const LEADING_MARKUP_PATTERN = /^(?:[*#>/!-]+\s*)+/;
const MARKDOWN_HEADING_PATTERN = /^#{1,6}\s/;
const LICENSE_HEADING_PATTERN = /^#{1,6}\s*licen[cs]e\b/i;
const HTML_ENTITIES = Object.freeze({
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&amp;": "&",
});
// "* name@1.0.0, 2.0.0"：版本一定以數字開頭，避免把授權原文裡的 "* @license ..." 當成條目
const ENTRY_PATTERN =
  /^\* ((?:@[^@/\s]+\/)?[^@\s,]+)@(\d[^\s,]*(?:, \d[^\s,]*)*)$/;
const PART_PATTERN = /^PART (\d+) — /;

/**
 * 有些套件發佈時附的是作者自己用 webpack 打包好的單檔，別的套件的程式碼直接內嵌在裡面，
 * pnpm 的相依樹看不出來。webpack 依 exports 的 "browser" 條件載入這些檔案，
 * 所以內嵌的套件也跟著擴充功能出貨，要另外列出。
 *
 * host 升版後內嵌的套件與版本都會變：thirdPartyLicenses.test.js 會在 hostVersion
 * 與 pnpm-lock.yaml 不符時變紅，提醒回頭重新核對這份清單。
 */
const PREBUILT_BUNDLES = Object.freeze([
  Object.freeze({
    host: "webdav",
    hostVersion: "5.11.0",
    file: "dist/web/index.js",
    licenseFileName: "dist/web/index.js.LICENSE.txt",
    source:
      "webdav v5.11.0 tag: production dependency tree from package-lock.json, minus the modules " +
      "webpack.config.cjs replaces with stubs for the web build (entities, node-fetch and " +
      "node-fetch's own dependencies). Tree-shaking may have dropped parts of some packages; " +
      "the list errs on the side of inclusion.",
    packages: Object.freeze(
      [
        ["@buttercup/fetch", "0.2.1"],
        ["@nodable/entities", "3.0.0"],
        ["anynum", "1.0.1"],
        ["balanced-match", "1.0.0"],
        ["base-64", "1.0.0"],
        ["brace-expansion", "2.1.4"],
        ["byte-length", "1.0.2"],
        ["charenc", "0.0.2"],
        ["crypt", "0.0.2"],
        ["fast-xml-builder", "1.3.1"],
        ["fast-xml-parser", "5.11.1"],
        ["hot-patcher", "2.0.1"],
        ["is-buffer", "1.1.6"],
        ["is-unsafe", "2.0.2"],
        ["layerr", "3.0.0"],
        ["md5", "2.3.0"],
        ["minimatch", "9.0.9"],
        ["nested-property", "4.0.0"],
        ["path-expression-matcher", "1.6.2"],
        ["path-posix", "1.0.0"],
        ["querystringify", "2.2.0"],
        ["requires-port", "1.0.0"],
        ["strnum", "2.4.2"],
        ["url-join", "5.0.0"],
        ["url-parse", "1.5.10"],
        ["xml-naming", "0.3.0"],
      ].map(([name, version]) => Object.freeze({ name, version }))
    ),
  }),
]);

const WRAP_WIDTH = 76;

const unique = (items) => [...new Set(items)];

/**
 * 依空白把一段英文斷成每行不超過 width 字元（單字本身超長時保留整個單字）。
 *
 * @param {string} text
 * @param {number} [width]
 * @returns {string[]}
 */
const wrapText = (text, width = WRAP_WIDTH) =>
  text
    .split(/\s+/)
    .filter(Boolean)
    .reduce((lines, word) => {
      const last = lines[lines.length - 1];
      if (last !== undefined && `${last} ${word}`.length <= width) {
        return [...lines.slice(0, -1), `${last} ${word}`];
      }
      return [...lines, word];
    }, []);
const pluralize = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;
const asciiCompare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const toLines = (text) => text.replace(/\r\n?/g, "\n").split("\n");

/**
 * 去掉行首的註解／Markdown 符號、粗體與行尾的註解結尾。
 *
 * @param {string} line
 * @returns {string}
 */
const stripLineMarkup = (line) =>
  line
    .trim()
    .replace(LEADING_MARKUP_PATTERN, "")
    .replace(/\*\//g, "")
    .replace(/\*\*/g, "")
    .replace(/&(lt|gt|quot|#39|amp);/g, (entity) => HTML_ENTITIES[entity])
    .trim();

const isBoilerplate = (line) =>
  BOILERPLATE_PATTERNS.some((re) => re.test(line));

/**
 * 從授權檔取出著作權行（以 Copyright、©、(c) 開頭），略過授權條文本身的句子。
 *
 * @param {string} text
 * @returns {string[]}
 */
const extractCopyrightLines = (text) =>
  unique(
    toLines(text)
      .map(stripLineMarkup)
      .filter((line) => NOTICE_START_PATTERN.test(line) && !isBoilerplate(line))
  );

/**
 * 把 Markdown 連結 [文字][ref]、[文字](url) 換成純文字，並解開常見的 HTML 跳脫字元。
 *
 * @param {string} line
 * @returns {string}
 */
const toPlainText = (line) =>
  stripLineMarkup(line)
    .replace(/\[([^\]]*)\](\[[^\]]*\]|\([^)]*\))/g, "$1")
    .replace(/\s+/g, " ")
    .trim();

/**
 * 沒有授權檔的套件，著作權聲明通常寫在 README 的 License 段落，
 * 例如 "Copyright Fedor Indutny, 2014." 或 "[MIT][license] © [Titus Wormer][author]"。
 *
 * @param {string} readme
 * @returns {string[]}
 */
const extractReadmeNotices = (readme) => {
  const lines = toLines(readme);
  const start = lines.findIndex((line) => LICENSE_HEADING_PATTERN.test(line));
  if (start === -1) return [];
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => MARKDOWN_HEADING_PATTERN.test(line));
  const section = end === -1 ? rest : rest.slice(0, end);
  return unique(
    section
      .map(toPlainText)
      .filter((line) => NOTICE_START_PATTERN.test(line) || line.includes("©"))
      .filter((line) => !isBoilerplate(line))
  );
};

/**
 * @param {string[]} fileNames 套件目錄下的檔名
 * @returns {string[]} 授權檔，依檔名排序
 */
const pickLicenseFiles = (fileNames) =>
  fileNames
    .filter((name) => LICENSE_FILE_PATTERN.test(name))
    .sort(asciiCompare);

const unquote = (value) => value.replace(/^'(.*)'$/, "$1");

/**
 * 讀出 importers 下根專案的 production 相依（不含 devDependencies）。
 *
 * @param {string[]} lines
 * @returns {string[]} snapshot 鍵，例如 "react-dom@18.3.1(react@18.3.1)"
 */
const readRootDependencies = (lines) => {
  const start = lines.indexOf("importers:");
  if (start === -1) throw new Error("pnpm-lock.yaml 找不到 importers: 區段");
  const roots = [];
  let importer = null;
  let section = null;
  let name = null;
  for (const line of lines.slice(start + 1)) {
    if (/^\S/.test(line)) break;
    const importerMatch = line.match(/^ {2}(\S+):$/);
    const sectionMatch = line.match(/^ {4}(\w+):$/);
    const nameMatch = line.match(/^ {6}(\S+):$/);
    const versionMatch = line.match(/^ {8}version: (\S+)$/);
    if (importerMatch) importer = unquote(importerMatch[1]);
    else if (sectionMatch) section = sectionMatch[1];
    else if (importer !== "." || section !== "dependencies") continue;
    else if (nameMatch) name = unquote(nameMatch[1]);
    else if (versionMatch && name) roots.push(`${name}@${versionMatch[1]}`);
  }
  if (roots.length === 0) {
    throw new Error(
      "pnpm-lock.yaml 的 importers: 裡找不到根專案的 dependencies"
    );
  }
  return roots;
};

/**
 * 讀出 snapshots: 區段：每個 snapshot 鍵對應的 dependencies 與 optionalDependencies。
 *
 * @param {string[]} lines
 * @returns {Map<string, string[]>}
 */
const readSnapshots = (lines) => {
  const start = lines.indexOf("snapshots:");
  if (start === -1) throw new Error("pnpm-lock.yaml 找不到 snapshots: 區段");
  const snapshots = new Map();
  let deps = null;
  let section = null;
  for (const line of lines.slice(start + 1)) {
    const keyMatch = line.match(/^ {2}(\S.*?):( \{\})?$/);
    const sectionMatch = line.match(/^ {4}(\w+):$/);
    const depMatch = line.match(/^ {6}(\S+): (\S+)$/);
    if (keyMatch) {
      deps = [];
      snapshots.set(unquote(keyMatch[1]), deps);
    } else if (sectionMatch) {
      section = sectionMatch[1];
    } else if (depMatch && deps && /^(optionalD|d)ependencies$/.test(section)) {
      deps.push(`${unquote(depMatch[1])}@${depMatch[2]}`);
    }
  }
  return snapshots;
};

/**
 * 依 pnpm-lock.yaml（v9）算出 production 相依樹裡所有的 name@version，
 * 範圍與 `pnpm licenses list --prod` 相同。
 *
 * @param {string} lockText
 * @returns {string[]} 去掉 peer 後綴、排序過的 name@version
 */
const listProdPackages = (lockText) => {
  const lines = toLines(lockText);
  const snapshots = readSnapshots(lines);
  const seen = new Set();
  const pending = readRootDependencies(lines);
  while (pending.length > 0) {
    const key = pending.pop();
    if (seen.has(key)) continue;
    if (!snapshots.has(key)) {
      throw new Error(`pnpm-lock.yaml 的 snapshots: 找不到 ${key}`);
    }
    seen.add(key);
    pending.push(...snapshots.get(key));
  }
  return unique([...seen].map((key) => key.replace(/\(.*$/, ""))).sort(
    asciiCompare
  );
};

/**
 * 讀出 THIRD-PARTY-LICENSES.txt 列了哪些套件。
 *
 * @param {string} text
 * @returns {{installed: Set<string>, bundled: Set<string>}}
 *   installed：PART 1（相依樹）；bundled：PART 3（內嵌於預先打包檔）
 */
const parseListedPackages = (text) => {
  const installed = new Set();
  const bundled = new Set();
  let part = null;
  for (const line of toLines(text)) {
    const partMatch = line.match(PART_PATTERN);
    const entryMatch = line.match(ENTRY_PATTERN);
    if (partMatch) part = partMatch[1];
    if (!entryMatch || (part !== "1" && part !== "3")) continue;
    const target = part === "1" ? installed : bundled;
    entryMatch[2]
      .split(", ")
      .forEach((version) => target.add(`${entryMatch[1]}@${version}`));
  }
  return { installed, bundled };
};

/**
 * 讀一份已安裝副本的授權檔與 README。
 *
 * @param {string} dir
 * @param {string} version
 * @param {{readdir: (dir: string) => string[], readFile: (file: string) => string}} fsLike
 */
const readCopy = (dir, version, fsLike) => {
  const names = fsLike.readdir(dir);
  const licenseTexts = pickLicenseFiles(names).map((file) => ({
    version,
    file,
    text: fsLike.readFile(path.join(dir, file)),
  }));
  const readme = names
    .filter((name) => /^readme/i.test(name))
    .sort(
      (a, b) => README_FILE_PATTERN.test(b) - README_FILE_PATTERN.test(a)
    )[0];
  const readmeNotices = readme
    ? extractReadmeNotices(fsLike.readFile(path.join(dir, readme)))
    : [];
  return { licenseTexts, readmeNotices };
};

/**
 * @param {{name: string, versions: string[], paths: string[], author?: string, homepage?: string}} entry
 *   `pnpm licenses list --json` 的一筆
 * @param {object} fsLike
 */
const collectPackage = (entry, fsLike) => {
  if (entry.paths.length !== entry.versions.length) {
    throw new Error(`${entry.name}：pnpm 回傳的 versions 與 paths 數量不一致`);
  }
  const copies = entry.versions.map((version, index) =>
    readCopy(entry.paths[index], version, fsLike)
  );
  const licenseTexts = copies.flatMap((copy) => copy.licenseTexts);
  const fromLicense = unique(
    licenseTexts.flatMap(({ text }) => extractCopyrightLines(text))
  );
  const notices =
    fromLicense.length > 0
      ? fromLicense
      : unique(copies.flatMap((copy) => copy.readmeNotices));
  return {
    name: entry.name,
    versions: [...entry.versions],
    author: entry.author || "",
    homepage: entry.homepage || "",
    notices,
    licenseTexts,
  };
};

/**
 * 把 `pnpm licenses list --prod --json` 的結果整理成依授權分組的資料。
 *
 * @param {Record<string, object[]>} pnpmJson
 * @param {{readdir: (dir: string) => string[], readFile: (file: string) => string}} fsLike
 * @returns {{license: string, packages: object[]}[]} 依套件數由多到少、授權名稱排序
 */
const collectPackages = (pnpmJson, fsLike) =>
  Object.entries(pnpmJson)
    .map(([license, entries]) => ({
      license,
      packages: entries.map((entry) => collectPackage(entry, fsLike)),
    }))
    .sort(
      (a, b) =>
        b.packages.length - a.packages.length ||
        asciiCompare(a.license, b.license)
    );

const banner = (title) => [RULE, title, RULE];

const renderHeader = (groups, generatedAt, fonts) => {
  const total = groups.reduce((sum, group) => sum + group.packages.length, 0);
  return [
    ...banner("THIRD-PARTY LICENSES — Cocogo\n第三方相依套件授權摘要"),
    "",
    "【繁體中文】",
    "",
    "本檔案列出 Cocogo 所使用之第三方開放原始碼相依套件及其授權條款。",
    "這些套件各自依其原授權條款散布，與 Cocogo 本體的 GPL-3.0 授權是",
    "彼此獨立的義務 —— 本檔案的存在是為了履行 MIT、Apache-2.0、BSD 等",
    "授權「須隨附授權副本與著作權聲明」的要求，並不影響、也不變更",
    "Cocogo 本體的 GPL-3.0 授權（見專案根目錄 `LICENSE` 與 `NOTICE`）。",
    "",
    "【English】",
    "",
    "This file lists the third-party open source dependencies used by Cocogo",
    "and the licenses they are distributed under. Each dependency remains",
    "governed by its own license. Those obligations are independent of the",
    "GPL-3.0 that covers Cocogo itself: this file exists to satisfy the",
    "requirement in MIT, Apache-2.0, BSD and similar licenses that a copy of",
    "the license and the copyright notice be included with distributions. It",
    "does not affect or alter Cocogo's own GPL-3.0 license (see `LICENSE` and",
    "`NOTICE` at the project root).",
    "",
    THIN_RULE,
    `Generated: ${generatedAt}`,
    "Source of data: `pnpm licenses list --prod --json`, plus the prebuilt",
    "  bundles listed in PART 3",
    "Regenerate with: `pnpm licenses:gen` (src/scripts/gen-third-party-licenses.mjs)",
    `Distinct license identifiers: ${groups.length}`,
    `Packages listed: ${total}`,
    `Bundled fonts (non-npm): ${fonts.length} — see PART 4 / 隨附字型見 PART 4`,
    THIN_RULE,
    "",
    "NOTE / 說明：此清單涵蓋所有 production 相依樹中的套件（含建置期",
    "工具鏈，例如 react-scripts 所引入的相依），採寧多勿漏的原則列出。",
    "並非所有列出的套件都會被打包進最終發佈的擴充功能。另有少數套件",
    "是內嵌在其他套件預先打包好的檔案裡一起出貨，另列於 PART 3。",
    "",
    "This listing covers the entire production dependency tree (including",
    "build-time toolchain packages pulled in via react-scripts) and is",
    "deliberately over-inclusive. Not every package listed here is bundled",
    "into the shipped extension. A few packages ship embedded inside another",
    "package's prebuilt file; they are listed separately in PART 3.",
    "",
  ];
};

const renderSummary = (groups) => {
  const total = groups.reduce((sum, group) => sum + group.packages.length, 0);
  const row = (count, label) => `${String(count).padStart(7)}  ${label}`;
  return [
    "",
    ...banner("SUMMARY / 授權彙總"),
    "",
    ...groups.map((group) => row(group.packages.length, group.license)),
    "",
    row(total, "TOTAL"),
    "",
  ];
};

const renderEntry = (pkg, heading, extraLines = []) => [
  `* ${heading}`,
  ...extraLines,
  ...(pkg.author ? [`    Author:    ${pkg.author}`] : []),
  ...(pkg.homepage ? [`    Homepage:  ${pkg.homepage}`] : []),
  ...(pkg.notices.length > 0 ? pkg.notices : [NO_NOTICE]).map(
    (line) => `    ${line}`
  ),
  "",
];

const renderPart1 = (groups) => [
  "",
  ...banner("PART 1 — PACKAGES BY LICENSE / 依授權分組之套件清單"),
  "",
  ...groups.flatMap((group) => [
    "",
    ...banner(
      `LICENSE: ${group.license}   (${pluralize(group.packages.length, "package")})`
    ),
    "",
    ...group.packages.flatMap((pkg) =>
      renderEntry(pkg, `${pkg.name}@${pkg.versions.join(", ")}`)
    ),
  ]),
];

/**
 * 把授權原文正規化成「去掉著作權行與空白差異」的比較鍵。
 *
 * @param {string} text
 * @returns {string}
 */
const licenseVariantKey = (text) =>
  toLines(text)
    .filter((line) => !NOTICE_START_PATTERN.test(stripLineMarkup(line)))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();

/**
 * 找出同一授權裡最多套件共用的原文版本，取第一個使用它的套件當代表。
 *
 * @param {object[]} packages
 * @returns {{pkg: object, texts: object[], sharedBy: number} | null}
 */
const pickRepresentativeText = (packages) => {
  const variants = new Map();
  for (const pkg of packages) {
    for (const licenseText of pkg.licenseTexts) {
      const key = licenseVariantKey(licenseText.text);
      const variant = variants.get(key) || { users: [], texts: [] };
      if (!variant.users.includes(pkg)) variant.users.push(pkg);
      if (variant.users[0] === pkg) variant.texts.push(licenseText);
      variants.set(key, variant);
    }
  }
  const best = [...variants.values()].reduce(
    (top, variant) =>
      !top || variant.users.length > top.users.length ? variant : top,
    null
  );
  return best
    ? { pkg: best.users[0], texts: best.texts, sharedBy: best.users.length }
    : null;
};

const trimBlankLines = (text) =>
  text
    .replace(/\r\n?/g, "\n")
    .replace(/^\s*\n/, "")
    .replace(/\s+$/, "");

const renderFullText = (group) => {
  const picked = pickRepresentativeText(group.packages);
  if (!picked) {
    return [
      "",
      ...banner(`FULL TEXT — ${group.license}`),
      "",
      "(no license file was distributed with the packages under this license)",
      "",
    ];
  }
  const versions = unique(picked.texts.map((text) => text.version));
  const files = unique(picked.texts.map((text) => text.file));
  return [
    "",
    ...banner(`FULL TEXT — ${group.license}`),
    "",
    `Reproduced from: ${picked.pkg.name}@${versions.join(", ")} (${files.join(", ")}) — ` +
      `this exact text is shared by ${pluralize(picked.sharedBy, "package")} in this tree.`,
    "",
    THIN_RULE,
    trimBlankLines(picked.texts[0].text),
    THIN_RULE,
    "",
  ];
};

const renderPart2 = (groups) => [
  "",
  ...banner("PART 2 — FULL LICENSE TEXTS / 授權條文全文"),
  "",
  "【繁體中文】以下為各授權識別碼之完整條文。對於 MIT、ISC、BSD 等",
  "以「著作權人」為變數的樣板式授權，此處收錄的是該授權在本相依樹中",
  "最常見的版本全文（並註明取自哪一個套件隨附的授權檔）；各套件實際的",
  "著作權聲明已逐一列於 PART 1。",
  "",
  "【English】The full text of each license identifier follows. For",
  "template-style licenses such as MIT, ISC and BSD — where the copyright",
  "holder is a variable — the text reproduced here is the most common",
  "variant found in this dependency tree, with the package it was taken",
  "from noted. The actual copyright notice for each individual package is",
  "listed in PART 1 above.",
  "",
  ...groups.flatMap(renderFullText),
];

/**
 * 在相依樹裡找內嵌套件的同名套件，取它的授權與著作權資料；同名有多份時優先找同主版號。
 *
 * @param {object[]} groups
 * @param {{name: string, version: string}} bundled
 */
const findInstalledCopy = (groups, bundled) => {
  const matches = groups.flatMap((group) =>
    group.packages
      .filter((pkg) => pkg.name === bundled.name)
      .map((pkg) => ({ license: group.license, pkg }))
  );
  if (matches.length === 0) {
    throw new Error(
      `PREBUILT_BUNDLES 裡的 ${bundled.name}@${bundled.version} 不在 production 相依樹裡，` +
        "找不到它的授權資料；請改從該版本的原始碼確認授權後再補上"
    );
  }
  const major = bundled.version.split(".")[0];
  return (
    matches.find(({ pkg }) =>
      pkg.versions.some((version) => version.split(".")[0] === major)
    ) || matches[0]
  );
};

const renderBundle = (groups, bundle) => [
  "",
  THIN_RULE,
  `${bundle.host}@${bundle.hostVersion} — ${bundle.file}`,
  THIN_RULE,
  "",
  ...wrapText(`Source of this list: ${bundle.source}`),
  "",
  ...bundle.packages.flatMap((bundled) => {
    const { license, pkg } = findInstalledCopy(groups, bundled);
    return renderEntry(pkg, `${bundled.name}@${bundled.version}`, [
      `    License:   ${license}`,
    ]);
  }),
  `Contents of ${bundle.host}@${bundle.hostVersion} ${bundle.licenseFileName}`,
  `(this is the "index.js.LICENSE.txt" that the "For license information please`,
  `see index.js.LICENSE.txt" comment in the shipped *.js.LICENSE.txt files refers to):`,
  "",
  THIN_RULE,
  trimBlankLines(bundle.licenseFileText),
  THIN_RULE,
  "",
];

const renderPart3 = (groups, bundles) => [
  "",
  ...banner(
    "PART 3 — PACKAGES BUNDLED INSIDE PREBUILT FILES / 內嵌於預先打包檔案的套件"
  ),
  "",
  "【繁體中文】部分相依套件發佈時附的是作者自己打包好的單一檔案，裡面直接",
  "內嵌了其他套件的程式碼。Cocogo 建置時會把這些檔案打包進擴充功能，內嵌的",
  "套件也就跟著散布。下列版本是該檔案打包時使用的版本，可能和 PART 1 所列、",
  "實際安裝在相依樹中的版本不同；授權與著作權聲明取自相依樹中同名套件隨附",
  "的檔案，授權條文全文見 PART 2。",
  "",
  "【English】Some dependencies are published as a single file their authors",
  "prebuilt with a bundler, with other packages' code embedded in it. Cocogo",
  "bundles those files into the extension, so the embedded packages ship as",
  "well. The versions below are the ones used when that file was built and",
  "may differ from the installed versions in PART 1; the license and copyright",
  "notice are taken from the installed copy of the same package, and the full",
  "license texts are in PART 2.",
  "",
  ...bundles.flatMap((bundle) => renderBundle(groups, bundle)),
];

// 不是 npm 套件、直接放在 public/ 隨擴充功能發佈的字型；新增或更換字型時一併更新這裡
const BUNDLED_FONTS = Object.freeze([
  Object.freeze({
    name: "Inter 4.001 (variable font, Latin subset)",
    file: "fonts/InterVariable-latin.woff2",
    license: "SIL Open Font License, Version 1.1 (OFL-1.1)",
    licenseFile: "fonts/Inter-OFL.txt",
    copyright:
      "Copyright 2020 The Inter Project Authors (https://github.com/rsms/inter)",
    homepage: "https://github.com/rsms/inter",
    source: [
      'Google Fonts "Inter" family download (https://fonts.google.com/specimen/Inter),',
      'file Inter-VariableFont_opsz,wght.ttf, "Version 4.001;git-66647c0bb",',
      "SHA-256 0be2399ea925f1f83ff974764761da9860ec50742ed29a5d4c1ffd0c5c7ac3a8",
    ],
    changes: [
      "opsz fixed at 14, wght limited to 400–700, Latin subset only,",
      "hinting removed, converted to WOFF2. Font names unchanged",
      "(the OFL notice declares no Reserved Font Name).",
    ],
    build: "src/scripts/fonts/make_inter_subset.py",
  }),
]);

const FIELD_INDENT = " ".repeat(16);

const renderFont = (font) => [
  `* ${font.name}`,
  `    File:       ${font.file}`,
  `    License:    ${font.license}`,
  `    License text: ${font.licenseFile}`,
  `    Copyright:  ${font.copyright}`,
  `    Homepage:   ${font.homepage}`,
  ...font.source.map(
    (line, index) => `${index === 0 ? "    Source:     " : FIELD_INDENT}${line}`
  ),
  ...font.changes.map(
    (line, index) => `${index === 0 ? "    Changes:    " : FIELD_INDENT}${line}`
  ),
  `    Build:      ${font.build}`,
  THIN_RULE,
  "",
];

const renderPart4 = (fonts) => [
  "",
  ...banner("PART 4 — BUNDLED FONTS (NON-NPM) / 隨附字型（非 npm 套件）"),
  "",
  "【繁體中文】",
  "",
  "以下字型不是透過 npm 安裝，而是直接放在 public/ 隨擴充功能一起發佈。",
  "依 SIL Open Font License 1.1，授權全文與著作權聲明和字型檔放在同一資料夾。",
  "這份子集可用 repo 裡的腳本從下列來源檔重建，產物雜湊記錄在腳本的 OUTPUT_SHA256。",
  "",
  "【English】",
  "",
  "The font below is not an npm dependency; it ships as-is under public/.",
  "As required by the SIL Open Font License 1.1, the license text and the",
  "copyright notice sit next to the font file. The subset can be rebuilt from",
  "the source file listed below with the script in this repository; the",
  "expected output hash is recorded as OUTPUT_SHA256 in that script.",
  "",
  ...fonts.flatMap(renderFont),
];

/**
 * 組出完整的 THIRD-PARTY-LICENSES.txt。
 *
 * @param {{groups: object[], bundles: object[], generatedAt: string, fonts?: object[]}} input
 *   bundles 每一項是 PREBUILT_BUNDLES 的一筆，加上 licenseFileText（預先打包檔自帶的 LICENSE.txt 原文）
 * @returns {string}
 */
const buildReport = ({ groups, bundles, generatedAt, fonts = BUNDLED_FONTS }) =>
  [
    ...renderHeader(groups, generatedAt, fonts),
    ...renderSummary(groups),
    ...renderPart1(groups),
    ...renderPart2(groups),
    ...renderPart3(groups, bundles),
    ...renderPart4(fonts),
    "",
    ...banner("End of THIRD-PARTY LICENSES"),
    "",
  ].join("\n");

module.exports = {
  BUNDLED_FONTS,
  PREBUILT_BUNDLES,
  extractCopyrightLines,
  extractReadmeNotices,
  pickLicenseFiles,
  listProdPackages,
  parseListedPackages,
  collectPackages,
  buildReport,
};
