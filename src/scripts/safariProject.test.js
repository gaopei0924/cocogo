/**
 * @jest-environment node
 */
import fs from "fs";
import path from "path";
import {
  SAFARI_CONFIG,
  normalizeDevelopmentTeam,
  parseProjectVersion,
  patchInfoPlist,
  patchPbxproj,
  patchSafariManifest,
} from "./safariProject";

const SCRIPTS_DIR = __dirname;
const ROOT_DIR = path.resolve(__dirname, "../..");

// 節錄自 xcrun safari-web-extension-converter（26.6）以 --app-name Cocogo 產生的 project.pbxproj。
// 名稱沒有空白時，Xcode 不會替 CFBundleDisplayName 加引號。
const PBXPROJ_FIXTURE = `
		E9E433C230944011000F25C8 /* Debug */ = {
			isa = XCBuildConfiguration;
			buildSettings = {
				COPY_PHASE_STRIP = NO;
				DEBUG_INFORMATION_FORMAT = dwarf;
			};
		};
		E9E433B830944011000F25C8 /* Debug */ = {
			isa = XCBuildConfiguration;
			buildSettings = {
				CURRENT_PROJECT_VERSION = 1;
				INFOPLIST_KEY_CFBundleDisplayName = "Cocogo Extension";
				MARKETING_VERSION = 1.0;
				PRODUCT_BUNDLE_IDENTIFIER = io.github.gaopei0924.cocogo.Extension;
				PRODUCT_NAME = "Cocogo Extension";
			};
		};
		E9E433BC30944011000F25C8 /* Debug */ = {
			isa = XCBuildConfiguration;
			buildSettings = {
				CURRENT_PROJECT_VERSION = 1;
				INFOPLIST_KEY_CFBundleDisplayName = Cocogo;
				MARKETING_VERSION = 1.0;
				PRODUCT_BUNDLE_IDENTIFIER = io.github.gaopei0924.cocogo;
				PRODUCT_NAME = Cocogo;
			};
		};
		E9E433BD30944011000F25C8 /* Release */ = {
			isa = XCBuildConfiguration;
			buildSettings = {
				CURRENT_PROJECT_VERSION = 1;
				INFOPLIST_KEY_CFBundleDisplayName = Cocogo;
				MARKETING_VERSION = 1.0;
				PRODUCT_BUNDLE_IDENTIFIER = io.github.gaopei0924.cocogo;
				PRODUCT_NAME = Cocogo;
			};
		};
`;

const PLIST_FIXTURE = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>SFSafariWebExtensionConverterVersion</key>
	<string>26.6</string>
</dict>
</plist>
`;

// Safari 版和 Chrome 版從同一份 public/manifest.json 建置
const publicManifest = JSON.parse(
  fs.readFileSync(path.join(ROOT_DIR, "public/manifest.json"), "utf8")
);

function readBuildScript() {
  return fs.readFileSync(path.join(SCRIPTS_DIR, "build-safari.mjs"), "utf8");
}

const baseOptions = {
  projectName: SAFARI_CONFIG.projectName,
  appCategory: SAFARI_CONFIG.appCategory,
  version: "2.0.28",
};

function countOf(text, needle) {
  return text.split(needle).length - 1;
}

describe("SAFARI_CONFIG", () => {
  test("產品名稱與 Bundle ID 使用 Cocogo，不再沿用上游", () => {
    expect(SAFARI_CONFIG.projectName).toBe("Cocogo");
    expect(SAFARI_CONFIG.identifier).toBe("io.github.gaopei0924.cocogo");
  });
});

describe("normalizeDevelopmentTeam", () => {
  test.each([undefined, null, ""])("%p 視為沒有設定", (value) => {
    expect(normalizeDevelopmentTeam(value)).toBeUndefined();
  });

  test("10 碼大寫英數字原樣回傳", () => {
    expect(normalizeDevelopmentTeam("AB12CD34EF")).toBe("AB12CD34EF");
  });

  test.each([
    "abcde12345",
    "AB12CD34E",
    "AB12CD34EF1",
    "bad; value",
    " AB12CD34EF",
  ])("%p 格式不對時明確報錯", (value) => {
    expect(() => normalizeDevelopmentTeam(value)).toThrow(/DEVELOPMENT_TEAM/);
  });
});

describe("parseProjectVersion", () => {
  test.each([
    ["2.0.28", 20028],
    ["1.2.3", 10203],
    ["3", 30000],
    ["x.y.z", 0],
  ])("%s → %i", (version, expected) => {
    expect(parseProjectVersion(version)).toBe(expected);
  });
});

describe("patchPbxproj", () => {
  test("名稱沒加引號時，仍只在 App 目標注入分類與加密宣告", () => {
    const patched = patchPbxproj(PBXPROJ_FIXTURE, baseOptions);

    expect(
      countOf(
        patched,
        'INFOPLIST_KEY_LSApplicationCategoryType = "public.app-category.productivity";'
      )
    ).toBe(2);
    expect(
      countOf(patched, "INFOPLIST_KEY_ITSAppUsesNonExemptEncryption = NO;")
    ).toBe(2);
    // Extension 目標不應被注入
    const extensionBlock = patched.split("E9E433BC30944011000F25C8")[0];
    expect(extensionBlock).not.toMatch(/LSApplicationCategoryType/);
  });

  test("名稱有加引號時也能注入", () => {
    const quoted = PBXPROJ_FIXTURE.replaceAll(
      "INFOPLIST_KEY_CFBundleDisplayName = Cocogo;",
      'INFOPLIST_KEY_CFBundleDisplayName = "Cocogo";'
    );
    expect(
      countOf(patchPbxproj(quoted, baseOptions), "LSApplicationCategoryType")
    ).toBe(2);
  });

  test("寫入版本號", () => {
    const patched = patchPbxproj(PBXPROJ_FIXTURE, baseOptions);

    expect(countOf(patched, "MARKETING_VERSION = 2.0.28;")).toBe(3);
    expect(countOf(patched, "CURRENT_PROJECT_VERSION = 20028;")).toBe(3);
    expect(patched).not.toMatch(/MARKETING_VERSION = 1\.0;/);
  });

  test("有 DEVELOPMENT_TEAM 才注入，沒有就不動", () => {
    expect(patchPbxproj(PBXPROJ_FIXTURE, baseOptions)).not.toMatch(
      /DEVELOPMENT_TEAM/
    );
    const patched = patchPbxproj(PBXPROJ_FIXTURE, {
      ...baseOptions,
      developmentTeam: "AB12CD34EF",
    });
    expect(countOf(patched, "DEVELOPMENT_TEAM = AB12CD34EF;")).toBe(1);
  });

  test("DEVELOPMENT_TEAM 格式不對時明確報錯，不寫進工程檔", () => {
    expect(() =>
      patchPbxproj(PBXPROJ_FIXTURE, {
        ...baseOptions,
        developmentTeam: "bad; value",
      })
    ).toThrow(/DEVELOPMENT_TEAM/);
  });

  test("工程檔已經有 DEVELOPMENT_TEAM（含空字串）時，改成 .env.local 的值，不會被略過", () => {
    const withTeams = PBXPROJ_FIXTURE.replace(
      "COPY_PHASE_STRIP = NO;",
      'COPY_PHASE_STRIP = NO;\n\t\t\t\tDEVELOPMENT_TEAM = "";'
    ).replace(
      "PRODUCT_NAME = Cocogo;",
      "PRODUCT_NAME = Cocogo;\n\t\t\t\tDEVELOPMENT_TEAM = ZZ99YY88XX;"
    );

    const patched = patchPbxproj(withTeams, {
      ...baseOptions,
      developmentTeam: "AB12CD34EF",
    });

    expect(countOf(patched, "DEVELOPMENT_TEAM = AB12CD34EF;")).toBe(2);
    expect(countOf(patched, "DEVELOPMENT_TEAM = ")).toBe(2);
  });

  test("工程檔已經有 DEVELOPMENT_TEAM 時，格式不對的值一樣報錯", () => {
    const withTeam = PBXPROJ_FIXTURE.replace(
      "COPY_PHASE_STRIP = NO;",
      "COPY_PHASE_STRIP = NO;\n\t\t\t\tDEVELOPMENT_TEAM = ZZ99YY88XX;"
    );
    expect(() =>
      patchPbxproj(withTeam, { ...baseOptions, developmentTeam: "abcde12345" })
    ).toThrow(/DEVELOPMENT_TEAM/);
  });

  test("找不到可以寫入 DEVELOPMENT_TEAM 的位置時明確報錯，不默默略過", () => {
    const withoutAnchor = PBXPROJ_FIXTURE.replace("COPY_PHASE_STRIP = NO;", "");
    expect(() =>
      patchPbxproj(withoutAnchor, {
        ...baseOptions,
        developmentTeam: "AB12CD34EF",
      })
    ).toThrow(/DEVELOPMENT_TEAM/);
  });

  test("重複執行不會重複注入", () => {
    const options = { ...baseOptions, developmentTeam: "AB12CD34EF" };
    const once = patchPbxproj(PBXPROJ_FIXTURE, options);
    expect(patchPbxproj(once, options)).toBe(once);
  });
});

describe("patchSafariManifest", () => {
  test("補回 declarativeNetRequest，Safari 15.4～15.x 才拿得到 DNR 動態規則", () => {
    const patched = patchSafariManifest(publicManifest);

    expect(patched.permissions).toEqual(
      expect.arrayContaining([
        "declarativeNetRequest",
        "declarativeNetRequestWithHostAccess",
      ])
    );
    expect(patched.host_permissions).toEqual(publicManifest.host_permissions);
    expect(patched.version).toBe(publicManifest.version);
  });

  test("不修改傳入的 manifest", () => {
    const before = JSON.stringify(publicManifest);
    patchSafariManifest(publicManifest);
    expect(JSON.stringify(publicManifest)).toBe(before);
  });

  test("重複執行不會重複加入", () => {
    const once = patchSafariManifest(publicManifest);
    expect(patchSafariManifest(once)).toEqual(once);
    expect(
      once.permissions.filter((name) => name === "declarativeNetRequest")
    ).toHaveLength(1);
  });

  test("manifest 沒有 permissions 陣列時明確報錯", () => {
    expect(() => patchSafariManifest({ manifest_version: 3 })).toThrow(
      /permissions/
    );
  });
});

describe("patchInfoPlist", () => {
  test("在 </dict> 前補上 CFBundleVersion", () => {
    const patched = patchInfoPlist(PLIST_FIXTURE);
    expect(patched).toMatch(
      /<key>CFBundleVersion<\/key>\s*<string>\$\(CURRENT_PROJECT_VERSION\)<\/string>\s*<\/dict>\s*<\/plist>\s*$/
    );
  });

  test("已經有 CFBundleVersion 就原樣回傳", () => {
    const once = patchInfoPlist(PLIST_FIXTURE);
    expect(patchInfoPlist(once)).toBe(once);
  });
});

describe("Safari 建置腳本", () => {
  test("只保留一支建置腳本，且 package.json 指向的檔案存在", () => {
    const pkg = JSON.parse(
      fs.readFileSync(path.join(ROOT_DIR, "package.json"), "utf8")
    );
    const scriptPath = pkg.scripts["build:safari"].split(" ").pop();

    expect(fs.existsSync(path.join(ROOT_DIR, scriptPath))).toBe(true);
    expect(fs.existsSync(path.join(SCRIPTS_DIR, "build-safari.js"))).toBe(
      false
    );
  });

  test("建置腳本使用共用設定，並明確指定 App 名稱", () => {
    const source = readBuildScript();

    expect(source).not.toMatch(/kiss.translator|fishjar/i);
    expect(source).toMatch(/SAFARI_CONFIG/);
    expect(source).toMatch(/--app-name/);
  });

  test("開始建置前就檢查 DEVELOPMENT_TEAM，格式不對不用等建置跑完才報錯", () => {
    const source = readBuildScript();
    const loadConfigStart = source.indexOf("async function loadConfig");
    const loadConfigBody = source.slice(
      loadConfigStart,
      source.indexOf("\n}\n", loadConfigStart)
    );

    expect(loadConfigBody).toMatch(
      /normalizeDevelopmentTeam\(\s*process\.env\.DEVELOPMENT_TEAM\s*\)/
    );
    expect(source.indexOf("await loadConfig()")).toBeGreaterThan(-1);
    expect(source.indexOf("await loadConfig()")).toBeLessThan(
      source.indexOf("pnpm build:safari-output")
    );
  });

  test("轉成 Xcode 工程前，先替 Safari 的 manifest 補上權限", () => {
    const source = readBuildScript();
    const build = source.indexOf("pnpm build:safari-output");
    const patch = source.indexOf("await updateSafariManifest(config)");
    const convert = source.indexOf("safari-web-extension-converter");

    expect(build).toBeGreaterThan(-1);
    expect(patch).toBeGreaterThan(build);
    expect(convert).toBeGreaterThan(patch);
    expect(source).toMatch(/patchSafariManifest\(/);
  });
});
