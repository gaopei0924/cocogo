/**
 * @jest-environment node
 */
// public/THIRD-PARTY-LICENSES.txt 會隨擴充功能一起出貨，用來履行 MIT、BSD、Apache 等授權
// 「散布時須附上著作權與授權聲明」的義務。這份檔案由 gen-third-party-licenses.mjs 產生，
// 依賴一升級就會過期，所以這裡直接拿 pnpm-lock.yaml 比對，過期就變紅。
// 修正方式：pnpm licenses:gen
import fs from "fs";
import path from "path";
import {
  BUNDLED_FONTS,
  PREBUILT_BUNDLES,
  extractCopyrightLines,
  extractReadmeNotices,
  pickLicenseFiles,
  listProdPackages,
  parseListedPackages,
  collectPackages,
  buildReport,
} from "./thirdPartyLicenses";

const ROOT_DIR = path.resolve(__dirname, "../..");
const readRootFile = (name) =>
  fs.readFileSync(path.join(ROOT_DIR, name), "utf8");

const MIT_TEXT = `MIT License

Copyright (c) 2020 Jane Doe
Copyright (c) 2021 Example Corp.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software, to deal in the Software without restriction.

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS". IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT
HOLDERS BE LIABLE FOR ANY CLAIM.
`;

const APACHE_FRAGMENT = `                                 Apache License
   2. Grant of Copyright License. Subject to the terms and conditions of
      copyright license to reproduce, prepare Derivative Works of,
      (c) You must retain, in the Source form of any Derivative Works
   Copyright [yyyy] [name of copyright owner]
   Copyright 2018 Google Inc.
`;

const LOCK_FIXTURE = `lockfileVersion: '9.0'

importers:

  .:
    dependencies:
      '@scope/a':
        specifier: ^1.0.0
        version: 1.0.0(peer@1.0.0)
      shared:
        specifier: ^2.0.0
        version: 2.0.0
    devDependencies:
      dev-only:
        specifier: ^4.0.0
        version: 4.0.0

packages:

  '@scope/a@1.0.0':
    resolution: {integrity: sha512-a}

snapshots:

  '@scope/a@1.0.0(peer@1.0.0)':
    dependencies:
      peer: 1.0.0
      shared: 2.0.0
    optionalDependencies:
      opt: 3.0.0

  dev-only@4.0.0:
    dependencies:
      dev-child: 5.0.0

  dev-child@5.0.0: {}

  opt@3.0.0: {}

  peer@1.0.0: {}

  shared@2.0.0: {}
`;

describe("extractCopyrightLines", () => {
  test("只取以 Copyright／©／(c) 開頭的著作權行，不取授權條文本身", () => {
    expect(extractCopyrightLines(MIT_TEXT)).toEqual([
      "Copyright (c) 2020 Jane Doe",
      "Copyright (c) 2021 Example Corp.",
    ]);
  });

  test("略過 Apache 條文裡的樣板行與換行斷出來的條文片段", () => {
    expect(extractCopyrightLines(APACHE_FRAGMENT)).toEqual([
      "Copyright 2018 Google Inc.",
    ]);
  });

  test("© 與 (c) 開頭的聲明也算", () => {
    expect(
      extractCopyrightLines("© 2016 Sebastian Mayr\n(c) 2014 Someone\n")
    ).toEqual(["© 2016 Sebastian Mayr", "(c) 2014 Someone"]);
  });

  test("去掉行首的註解與 Markdown 標記（nested-property、process-nextick-args 的寫法）", () => {
    const text = `/**
* Copyright (c) 2014-2020 Olivier Scherrer <pode.fr@gmail.com>
 * The above copyright notice and this permission notice shall be included
*/
# Copyright (c) 2015 Calvin Metcalf
Copyright (c) 2013 Julian Gruber &lt;julian@juliangruber.com&gt;
`;
    expect(extractCopyrightLines(text)).toEqual([
      "Copyright (c) 2014-2020 Olivier Scherrer <pode.fr@gmail.com>",
      "Copyright (c) 2015 Calvin Metcalf",
      "Copyright (c) 2013 Julian Gruber <julian@juliangruber.com>",
    ]);
  });
});

describe("extractReadmeNotices", () => {
  test("只看 README 的 License 段落，並拿掉 Markdown 連結語法", () => {
    const readme = `# pkg

Copyright is mentioned here but this is not the license section.

## License

[MIT][license] © [Titus Wormer][author]

## Other

Copyright (c) not this one
`;
    expect(extractReadmeNotices(readme)).toEqual(["MIT © Titus Wormer"]);
  });

  test("License 段落裡的 Copyright 行照原樣保留", () => {
    const readme =
      "# x\n\n## LICENSE\n\nMIT\n\nCopyright Fedor Indutny, 2014.\n";
    expect(extractReadmeNotices(readme)).toEqual([
      "Copyright Fedor Indutny, 2014.",
    ]);
  });

  test("不收 README 裡貼的授權條文句子，並解開粗體、引言與 HTML 跳脫", () => {
    const readme = `## License

> **Copyright © 2016 Maël Nison**
>
> The above copyright notice and this permission notice shall be included
IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY
* Redistributions of source code must retain the above copyright
EJS Embedded JavaScript templates copyright 2112 mde@fleegix.org.
Copyright (c) 2012 LearnBoost &lt;tj@learnboost.com&gt;
`;
    expect(extractReadmeNotices(readme)).toEqual([
      "Copyright © 2016 Maël Nison",
      "Copyright (c) 2012 LearnBoost <tj@learnboost.com>",
    ]);
  });
});

describe("pickLicenseFiles", () => {
  test("認得各種授權檔名，排除 README 與其他檔案", () => {
    expect(
      pickLicenseFiles([
        "README.md",
        "index.js",
        "LICENSE-MIT.txt",
        "COPYING",
        "LICENCE",
        "license.md",
        "LICENSE",
        "package.json",
      ])
    ).toEqual([
      "COPYING",
      "LICENCE",
      "LICENSE",
      "LICENSE-MIT.txt",
      "license.md",
    ]);
  });
});

describe("listProdPackages", () => {
  test("從 importers 的 dependencies 走完整個相依樹，不含 devDependencies", () => {
    expect(listProdPackages(LOCK_FIXTURE)).toEqual([
      "@scope/a@1.0.0",
      "opt@3.0.0",
      "peer@1.0.0",
      "shared@2.0.0",
    ]);
  });

  test("鎖定檔格式不認得時直接報錯，而不是回傳空清單", () => {
    expect(() => listProdPackages("lockfileVersion: '9.0'\n")).toThrow(
      /importers|snapshots/
    );
  });
});

describe("parseListedPackages", () => {
  test("分開讀出 PART 1（相依樹）與 PART 3（內嵌於預先打包檔）的套件", () => {
    const text = `PART 1 — PACKAGES BY LICENSE
* @scope/a@1.0.0, 1.2.0
    Author:    A
* plain@2.0.0
PART 2 — FULL LICENSE TEXTS
* not-an-entry@9.9.9 inside a license text
PART 3 — PACKAGES BUNDLED INSIDE PREBUILT FILES
* inner@0.1.0
    License:   MIT
`;
    const { installed, bundled } = parseListedPackages(text);
    expect([...installed].sort()).toEqual([
      "@scope/a@1.0.0",
      "@scope/a@1.2.0",
      "plain@2.0.0",
    ]);
    expect([...bundled]).toEqual(["inner@0.1.0"]);
  });
});

/**
 * 假的檔案系統：{ 目錄: { 檔名: 內容 } }
 *
 * @param {Record<string, Record<string, string>>} tree
 */
const fakeFs = (tree) => ({
  readdir: (dir) => Object.keys(tree[dir] || {}),
  readFile: (file) => {
    const dir = path.dirname(file);
    const name = path.basename(file);
    if (!tree[dir] || tree[dir][name] === undefined) {
      throw new Error(`ENOENT ${file}`);
    }
    return tree[dir][name];
  },
});

const PNPM_FIXTURE = {
  MIT: [
    {
      name: "alpha",
      versions: ["1.0.0", "2.0.0"],
      paths: ["/nm/alpha1", "/nm/alpha2"],
      license: "MIT",
      author: "Jane Doe",
      homepage: "https://example.com/alpha",
    },
    {
      name: "readme-only",
      versions: ["0.1.0"],
      paths: ["/nm/readme-only"],
      license: "MIT",
    },
  ],
  ISC: [
    {
      name: "beta",
      versions: ["3.0.0"],
      paths: ["/nm/beta"],
      license: "ISC",
    },
  ],
};

const FS_FIXTURE = fakeFs({
  "/nm/alpha1": { LICENSE: MIT_TEXT, "index.js": "" },
  "/nm/alpha2": { LICENSE: MIT_TEXT.replace("2021", "2022") },
  "/nm/readme-only": { "README.md": "# r\n\n## License\n\nMIT © Someone\n" },
  "/nm/beta": { "README.md": "# beta\n" },
});

describe("collectPackages", () => {
  const groups = collectPackages(PNPM_FIXTURE, FS_FIXTURE);

  test("合併同一套件各版本的著作權行並去重", () => {
    const alpha = groups[0].packages[0];
    expect(alpha.notices).toEqual([
      "Copyright (c) 2020 Jane Doe",
      "Copyright (c) 2021 Example Corp.",
      "Copyright (c) 2022 Example Corp.",
    ]);
    expect(alpha.licenseTexts).toHaveLength(2);
  });

  test("沒有授權檔時改看 README 的 License 段落", () => {
    expect(groups[0].packages[1].notices).toEqual(["MIT © Someone"]);
  });

  test("授權群組依套件數由多到少排序", () => {
    expect(groups.map((group) => group.license)).toEqual(["MIT", "ISC"]);
  });
});

describe("buildReport", () => {
  const groups = collectPackages(PNPM_FIXTURE, FS_FIXTURE);
  const bundles = [
    {
      host: "alpha",
      hostVersion: "2.0.0",
      file: "dist/web/index.js",
      source: "fixture",
      licenseFileName: "index.js.LICENSE.txt",
      licenseFileText: "/*! inner notice */\n",
      packages: [{ name: "beta", version: "2.9.0" }],
    },
  ];
  const report = buildReport({ groups, bundles, generatedAt: "2026-10-30" });

  test("每個套件都有條目，沒有著作權聲明時明確註記", () => {
    expect(report).toContain("* alpha@1.0.0, 2.0.0");
    expect(report).toContain("    Author:    Jane Doe");
    expect(report).toContain("* beta@3.0.0");
    expect(report).toContain(
      "(no copyright notice found in the files distributed with this package)"
    );
  });

  test("彙總數字與實際列出的套件一致", () => {
    expect(report).toContain("Packages listed: 3");
    expect(report).toMatch(/^ {6}2 {2}MIT$/m);
    expect(report).toMatch(/^ {6}3 {2}TOTAL$/m);
  });

  test("說明文字斷行，每行不超過 80 字元（授權原文照原樣，不在此限）", () => {
    const longBundle = {
      ...bundles[0],
      source: "word ".repeat(60).trim(),
    };
    const text = buildReport({
      groups,
      bundles: [longBundle],
      generatedAt: "2026-10-30",
    });
    const sourceLines = text
      .split("\n")
      .filter((line) => /^(Source of this list:|word)/.test(line));
    expect(sourceLines.length).toBeGreaterThan(1);
    sourceLines.forEach((line) => expect(line.length).toBeLessThanOrEqual(80));
  });

  test("PART 3 列出內嵌套件與預先打包檔自帶的 LICENSE.txt 原文", () => {
    const part3 = report.slice(report.indexOf("PART 3"));
    expect(part3).toContain("alpha@2.0.0 — dist/web/index.js");
    expect(part3).toContain("* beta@2.9.0");
    expect(part3).toContain("    License:   ISC");
    expect(part3).toContain("/*! inner notice */");
    expect(parseListedPackages(report).bundled).toEqual(
      new Set(["beta@2.9.0"])
    );
  });

  test("PART 4 列出隨附字型的授權、著作權與來源", () => {
    const part4 = report.slice(report.indexOf("PART 4"));
    expect(report).toContain("Bundled fonts (non-npm): 1 — see PART 4");
    expect(part4).toContain("* Inter 4.001 (variable font, Latin subset)");
    expect(part4).toContain("    License text: fonts/Inter-OFL.txt");
    expect(part4).toContain(
      "    Copyright:  Copyright 2020 The Inter Project Authors"
    );
    expect(part4.indexOf("PART 4")).toBeLessThan(
      part4.indexOf("End of THIRD-PARTY LICENSES")
    );
  });

  test("內嵌套件在相依樹裡找不到時直接報錯，避免默默漏列", () => {
    expect(() =>
      buildReport({
        groups,
        bundles: [
          { ...bundles[0], packages: [{ name: "ghost", version: "1.0.0" }] },
        ],
        generatedAt: "2026-10-30",
      })
    ).toThrow(/ghost/);
  });
});

describe("public/THIRD-PARTY-LICENSES.txt 與 pnpm-lock.yaml 同步（過期請執行 pnpm licenses:gen）", () => {
  const prodPackages = listProdPackages(readRootFile("pnpm-lock.yaml"));
  const { installed, bundled } = parseListedPackages(
    readRootFile("public/THIRD-PARTY-LICENSES.txt")
  );

  test("鎖定檔裡每一個 production 套件版本都有列出", () => {
    expect(prodPackages.length).toBeGreaterThan(100);
    expect(prodPackages.filter((key) => !installed.has(key))).toEqual([]);
  });

  test("沒有殘留已不在鎖定檔裡的舊版本", () => {
    const locked = new Set(prodPackages);
    expect([...installed].filter((key) => !locked.has(key))).toEqual([]);
  });

  test.each(PREBUILT_BUNDLES)(
    "$host@$hostVersion 的 $file 內含套件都列在 PART 3",
    (bundle) => {
      // host 升版後內嵌的套件與版本都會變，要回頭重新核對 PREBUILT_BUNDLES
      expect(prodPackages).toContain(`${bundle.host}@${bundle.hostVersion}`);
      const missing = bundle.packages
        .map(({ name, version }) => `${name}@${version}`)
        .filter((key) => !bundled.has(key));
      expect(missing).toEqual([]);
    }
  );
});

describe("BUNDLED_FONTS 與 public/fonts 同步", () => {
  const FONT_FILE = /\.(woff2?|ttf|otf)$/i;

  test("public/fonts 裡的每個字型檔都列在 BUNDLED_FONTS", () => {
    const shipped = fs
      .readdirSync(path.join(ROOT_DIR, "public/fonts"))
      .filter((name) => FONT_FILE.test(name))
      .map((name) => `fonts/${name}`)
      .sort();
    expect(BUNDLED_FONTS.map((font) => font.file).sort()).toEqual(shipped);
  });

  test("每個字型的授權全文都和字型檔一起出貨", () => {
    BUNDLED_FONTS.forEach((font) => {
      expect(fs.existsSync(path.join(ROOT_DIR, "public", font.licenseFile))).toBe(
        true
      );
    });
  });
});
