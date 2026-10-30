/**
 * 擴充功能頁面外殼：Popup 與設定頁要用專屬的 extension.html（繁中 lang、品牌標題、
 * 不載入任何遠端資源），public/index.html 留給 web 版首頁。
 */
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const readPublic = (name) =>
  fs.readFileSync(path.join(ROOT, "public", name), "utf8");

describe("public/extension.html", () => {
  const html = readPublic("extension.html");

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
      "options.html": "/app/public/extension.html",
      "popup.html": "/app/public/extension.html",
    });
  });
});
