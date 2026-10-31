/**
 * 擴充功能頁面外殼：Popup 與設定頁要用專屬的 src/extension.html（繁中 lang、品牌標題、
 * 不載入任何遠端資源），public/index.html 留給 web 版首頁。
 *
 * 範本放在 src/ 而不是 public/：public/ 會被原封不動複製到每一個建置輸出，
 * 未經替換的 %REACT_APP_NAME% 範本就會跟著上架。
 */
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const TEMPLATE_PATH = path.join(ROOT, "src", "extension.html");

describe("src/extension.html", () => {
  const html = fs.readFileSync(TEMPLATE_PATH, "utf8");

  test("declares Traditional Chinese (Taiwan) as the page language", () => {
    expect(html).toMatch(/<html lang="zh-Hant-TW">/);
  });

  test("uses the brand name as the tab title", () => {
    expect(html).toMatch(/<title>%REACT_APP_NAME%<\/title>/);
    expect(html).not.toMatch(/kiss/i);
  });

  test("loads nothing from the network", () => {
    expect(html).not.toMatch(/https?:\/\//);
    expect(html).not.toMatch(/%REACT_APP_SITEURL%/);
  });

  test("provides the React mount point", () => {
    expect(html).toContain('<div id="root"></div>');
  });

  test("is not kept in public/, which is copied verbatim into every build", () => {
    expect(fs.existsSync(path.join(ROOT, "public", "extension.html"))).toBe(
      false
    );
  });
});

describe("config-overrides (extension build)", () => {
  const loadExtensionConfig = () => {
    let config;
    jest.isolateModules(() => {
      jest.doMock(
        "react-scripts/config/paths",
        () => ({
          appSrc: "/app/src",
          appHtml: "/app/public/index.html",
          appPublic: "/app/public",
          appIndexJs: "/app/src/index.js",
        }),
        { virtual: true }
      );
      jest.doMock(
        "html-webpack-plugin",
        () =>
          class HtmlWebpackPlugin {
            constructor(options) {
              this.options = options;
            }
          },
        { virtual: true }
      );
      jest.doMock(
        "webpack-manifest-plugin",
        () => ({ WebpackManifestPlugin: class WebpackManifestPlugin {} }),
        { virtual: true }
      );
      jest.doMock(
        "mini-css-extract-plugin",
        () => class MiniCssExtractPlugin {},
        { virtual: true }
      );
      jest.doMock("terser-webpack-plugin", () => class TerserPlugin {}, {
        virtual: true,
      });

      const previousClient = process.env.REACT_APP_CLIENT;
      delete process.env.REACT_APP_CLIENT;
      try {
        const overrides = require("../config-overrides");
        config = overrides.webpack(
          { entry: {}, output: {}, optimization: {}, plugins: [] },
          "production"
        );
      } finally {
        if (previousClient !== undefined) {
          process.env.REACT_APP_CLIENT = previousClient;
        }
      }
    });
    return config;
  };

  test("builds popup.html and options.html from extension.html", () => {
    const config = loadExtensionConfig();
    const templates = Object.fromEntries(
      config.plugins
        .filter((plugin) => plugin.options?.filename)
        .map((plugin) => [plugin.options.filename, plugin.options.template])
    );

    expect(templates).toEqual({
      "options.html": "/app/src/extension.html",
      "popup.html": "/app/src/extension.html",
    });
  });
});
