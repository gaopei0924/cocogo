/**
 * 設定頁外框的新版本提示：只有遠端版本比目前新才顯示；
 * 讀取失敗、404 頁面、版本檔網址留空時都不顯示；Releases 網址留空就不放「下載更新」連結。
 * 從商店安裝（會自己更新）時不顯示，也不讀版本檔。
 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import Layout from "./Layout";
import { kissLog } from "../../libs/log";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const MOCK_TEXTS = {
  version_warning: "目前版本（v{0}）不是最新版本（v{1}），請手動",
  download_update: "下載更新",
};

jest.mock("../../hooks/I18n", () => ({
  useI18n: () => (key) => MOCK_TEXTS[key] ?? key,
}));

jest.mock("../../libs/log", () => ({
  kissLog: jest.fn(),
}));

const mockLocation = { pathname: "/" };
jest.mock("react-router-dom", () => ({
  useLocation: () => mockLocation,
  Outlet: () => null,
}));

jest.mock("./Navigator", () => () => null);
jest.mock("./Header", () => () => null);
// 第三方服務的說明視窗另外在 ThirdPartyConsent.test.js 測
jest.mock("./ThirdPartyConsentDialog", () => () => null);

const VERSION_URL = "https://example.com/cocogo/version.txt";
const RELEASES_URL = "https://example.com/cocogo/releases";
const NOT_FOUND_HTML =
  "<!DOCTYPE html>\n<html><head><title>Page not found · GitHub Pages</title></head></html>";

const ENV_KEYS = [
  "REACT_APP_VERSION",
  "REACT_APP_VERSION_URL",
  "REACT_APP_RELEASES_URL",
];

let savedEnv;
let savedFetch;
let savedChrome;
let container;
let root;

const respond = ({ ok = true, status = 200, body = "" } = {}) =>
  Promise.resolve({ ok, status, text: () => Promise.resolve(body) });

beforeEach(() => {
  savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
  process.env.REACT_APP_VERSION = "2.0.28";
  process.env.REACT_APP_VERSION_URL = VERSION_URL;
  process.env.REACT_APP_RELEASES_URL = RELEASES_URL;
  savedFetch = global.fetch;
  global.fetch = jest.fn();
  savedChrome = globalThis.chrome;
  kissLog.mockReset();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  global.fetch = savedFetch;
  if (savedChrome === undefined) {
    delete globalThis.chrome;
  } else {
    globalThis.chrome = savedChrome;
  }
  ENV_KEYS.forEach((key) => {
    if (savedEnv[key] === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = savedEnv[key];
    }
  });
});

async function renderLayout() {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  // root.render 是 react-dom 的 API，不是 Testing Library 的工具；這條規則在這裡是誤判
  // eslint-disable-next-line testing-library/no-unnecessary-act
  await act(async () => {
    root.render(<Layout />);
    // 等版本檢查的 fetch 與 res.text() 都完成
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

const banner = () => container.querySelector('[role="alert"]');
const downloadLink = () =>
  [...container.querySelectorAll("a")].find(
    (link) => link.textContent === "下載更新"
  );

describe("Options Layout update banner", () => {
  test("shows the banner with a download link when the remote version is newer", async () => {
    global.fetch.mockImplementation(() => respond({ body: "2.0.29\n" }));
    await renderLayout();

    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(global.fetch.mock.calls[0][0]).toMatch(
      /^https:\/\/example\.com\/cocogo\/version\.txt\?t=\d+$/
    );
    expect(banner().textContent).toContain(
      "目前版本（v2.0.28）不是最新版本（v2.0.29），請手動"
    );
    const link = downloadLink();
    expect(link.getAttribute("href")).toBe(RELEASES_URL);
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
  });

  test.each([
    ["the same", "2.0.28"],
    ["older", "2.0.27"],
  ])("shows no banner when the remote version is %s", async (label, body) => {
    global.fetch.mockImplementation(() => respond({ body }));
    await renderLayout();

    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(banner()).toBeNull();
  });

  test("shows no banner when the version file returns a 404 page", async () => {
    global.fetch.mockImplementation(() =>
      respond({ ok: false, status: 404, body: NOT_FOUND_HTML })
    );
    await renderLayout();

    expect(banner()).toBeNull();
    expect(container.innerHTML).not.toContain("Page not found");
  });

  test("shows no banner when the version file is an HTML page", async () => {
    global.fetch.mockImplementation(() => respond({ body: NOT_FOUND_HTML }));
    await renderLayout();

    expect(banner()).toBeNull();
    expect(container.innerHTML).not.toContain("Page not found");
  });

  test("shows no banner and logs when the request fails", async () => {
    global.fetch.mockImplementation(() => Promise.reject(new Error("offline")));
    await renderLayout();

    expect(banner()).toBeNull();
    expect(kissLog).toHaveBeenCalled();
  });

  test("does not check at all when the version url is empty", async () => {
    process.env.REACT_APP_VERSION_URL = "";
    global.fetch.mockImplementation(() => respond({ body: "9.9.9" }));
    await renderLayout();

    expect(global.fetch).not.toHaveBeenCalled();
    expect(banner()).toBeNull();
  });

  test("leaves out the download link when the releases url is empty", async () => {
    process.env.REACT_APP_RELEASES_URL = "";
    global.fetch.mockImplementation(() => respond({ body: "2.0.29" }));
    await renderLayout();

    expect(banner()).not.toBeNull();
    expect(downloadLink()).toBeUndefined();
    expect(container.querySelector('[role="alert"] a')).toBeNull();
    // 沒有連結時「下載更新」改成一般文字，句子才不會停在「請手動」
    expect(banner().textContent).toMatch(/請手動下載更新$/);
  });

  test("does not check or show the banner when installed from the store", async () => {
    globalThis.chrome = {
      management: {
        getSelf: jest.fn(() => Promise.resolve({ installType: "normal" })),
      },
    };
    global.fetch.mockImplementation(() => respond({ body: "9.9.9" }));
    await renderLayout();

    expect(globalThis.chrome.management.getSelf).toHaveBeenCalledTimes(1);
    expect(global.fetch).not.toHaveBeenCalled();
    expect(banner()).toBeNull();
  });

  test("still checks for an unpacked install", async () => {
    globalThis.chrome = {
      management: {
        getSelf: jest.fn(() => Promise.resolve({ installType: "development" })),
      },
    };
    global.fetch.mockImplementation(() => respond({ body: "2.0.29" }));
    await renderLayout();

    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(banner().textContent).toContain("（v2.0.29）");
  });
});
