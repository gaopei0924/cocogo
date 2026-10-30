/**
 * 匯入檔中的 CSS：譯文自訂樣式（customStyles）、懸停氣泡樣式與字幕樣式。
 * 這些字串會插進使用者造訪的網頁，與目前不同的值一律先清理（不能載入外部資源）；
 * 新的譯文樣式還要經過匯入確認，不確認就保留目前的樣式。
 */
import { DEFAULT_CUSTOM_STYLES } from "../config/styles";
import {
  DEFAULT_MOUSE_HOVER_SETTING,
  DEFAULT_SUBTITLE_SETTING,
} from "../config/setting";
import {
  findNetworkSettingChanges,
  keepCurrentNetworkSettings,
  parseSettingImport,
  prepareSettingImport,
} from "./settingSecrets";

const EVIL = "//evil.example/x.png";

const ownStyle = {
  styleSlug: "custom_1",
  styleName: "My style",
  // 使用者自己寫的背景圖：重新匯入自己的備份時不能被改掉
  styleCode: "color: red; background: url(https://my.example/bg.png);",
};

const current = {
  customStyles: [ownStyle],
  mouseHoverSetting: {
    ...DEFAULT_MOUSE_HOVER_SETTING,
    bubbleStyle: "color: red;",
  },
  subtitleSetting: { ...DEFAULT_SUBTITLE_SETTING, windowStyle: "bottom: 0;" },
};

const changesFor = (imported) =>
  findNetworkSettingChanges(imported, current).find(
    (change) => change.key === "customStyles"
  );

describe("imported translation styles need confirmation", () => {
  test("a style whose code differs from the current one is listed", () => {
    const imported = {
      customStyles: [
        { ...ownStyle, styleCode: `color: red;} p{background:url(${EVIL})}` },
      ],
    };

    expect(changesFor(imported).entries).toEqual([
      { label: "My style", value: `color: red;} p{background:url(${EVIL})}` },
    ]);
  });

  test("a new style is listed by its name", () => {
    const imported = {
      customStyles: [
        ownStyle,
        { styleSlug: "custom_2", styleName: "New", styleCode: "color: blue;" },
      ],
    };

    expect(changesFor(imported).entries).toEqual([
      { label: "New", value: "color: blue;" },
    ]);
  });

  test.each([
    ["the user's own styles", [ownStyle]],
    ["the built-in default style", DEFAULT_CUSTOM_STYLES],
    [
      "an empty style",
      [{ styleSlug: "custom_3", styleName: "E", styleCode: "" }],
    ],
  ])("%s need no confirmation", (_, customStyles) => {
    expect(changesFor({ customStyles })).toBeUndefined();
  });

  test("keeping the current settings does not import the styles", () => {
    const imported = {
      uiLang: "en",
      customStyles: [{ ...ownStyle, styleCode: `background:url(${EVIL})` }],
    };

    expect(keepCurrentNetworkSettings(imported, current)).toEqual({
      uiLang: "en",
    });
  });

  test("malformed styles are dropped when the file is parsed", () => {
    const parsed = parseSettingImport(
      JSON.stringify({
        customStyles: [ownStyle, null, "x", { styleSlug: 1, styleCode: "" }],
      })
    );

    expect(parsed.customStyles).toEqual([ownStyle]);
  });

  test("a customStyles value that is not an array is dropped", () => {
    expect(parseSettingImport('{"customStyles":"x","uiLang":"en"}')).toEqual({
      uiLang: "en",
    });
  });
});

describe("prepareSettingImport cleans CSS that differs from the current value", () => {
  test("changed translation style code cannot load resources or leave its class", () => {
    const imported = {
      customStyles: [
        ownStyle,
        {
          styleSlug: "custom_2",
          styleName: "New",
          styleCode: `color: red;} input{background:url(${EVIL})}`,
        },
      ],
    };

    const result = prepareSettingImport(imported, current);

    expect(result.setting.customStyles).toEqual([
      ownStyle,
      {
        styleSlug: "custom_2",
        styleName: "New",
        styleCode: "color: red; input{background:none}",
      },
    ]);
    expect(result.stylesCleaned).toBe(true);
  });

  test("the bubble style and subtitle styles are cleaned", () => {
    const imported = {
      mouseHoverSetting: {
        ...DEFAULT_MOUSE_HOVER_SETTING,
        bubbleStyle: `color: red; background: url(${EVIL});`,
      },
      subtitleSetting: {
        ...DEFAULT_SUBTITLE_SETTING,
        windowStyle: `bottom: 0; background-image: url(${EVIL});`,
        originStyle: `font-size: 20px; cursor: url(${EVIL}), auto;`,
        translationStyle: "font-size: 18px;",
      },
    };

    const { setting, stylesCleaned } = prepareSettingImport(imported, current);

    expect(setting.mouseHoverSetting.bubbleStyle).toBe(
      "color: red; background: none;"
    );
    expect(setting.subtitleSetting.windowStyle).toBe(
      "bottom: 0; background-image: none;"
    );
    expect(setting.subtitleSetting.originStyle).toBe(
      "font-size: 20px; cursor: none, auto;"
    );
    expect(setting.subtitleSetting.translationStyle).toBe("font-size: 18px;");
    expect(setting.subtitleSetting.toLang).toBe(
      DEFAULT_SUBTITLE_SETTING.toLang
    );
    expect(stylesCleaned).toBe(true);
  });

  test("values equal to the current ones are kept exactly, even with url()", () => {
    const mine = {
      ...current,
      mouseHoverSetting: {
        ...current.mouseHoverSetting,
        bubbleStyle: "background: url(https://my.example/b.png);",
      },
    };

    const result = prepareSettingImport(
      {
        customStyles: [ownStyle],
        mouseHoverSetting: mine.mouseHoverSetting,
      },
      mine
    );

    expect(result.setting.customStyles).toEqual([ownStyle]);
    expect(result.setting.mouseHoverSetting).toEqual(mine.mouseHoverSetting);
    expect(result.stylesCleaned).toBe(false);
  });

  test("clean CSS from someone else's file is imported unchanged", () => {
    const imported = {
      customStyles: [
        { styleSlug: "custom_2", styleName: "New", styleCode: "color: blue;" },
      ],
      mouseHoverSetting: {
        ...DEFAULT_MOUSE_HOVER_SETTING,
        bubbleStyle: "color: blue;",
      },
    };

    const result = prepareSettingImport(imported, current);

    expect(result.setting).toEqual(imported);
    expect(result.stylesCleaned).toBe(false);
  });

  test("settings without styles pass through", () => {
    expect(prepareSettingImport({ uiLang: "en" }, null)).toEqual({
      setting: { uiLang: "en" },
      removedHookApis: [],
      blockedSecretApis: [],
      stylesCleaned: false,
    });
  });
});
