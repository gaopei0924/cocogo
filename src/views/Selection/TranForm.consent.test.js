/**
 * 翻譯框開著的時候在設定頁撤回「使用第三方服務」：之後選的新字不再向 Bing 字典、
 * 有道（輸入建議）或漢典查詢（隱私權政策承諾的行為）。
 *
 * TranForm.test.js 把字典元件換成假的、只用固定的同意值渲染；這裡用真的 DictCont、SugCont、Zdic
 * 與 apis 裡真的查詢函式，只把最底層的 fetchData 換成記錄網址，看實際會不會有請求送出去。
 * 設定頁撤回同意後，翻譯框的 useSetting 會收到新的設定（storage hook 採用別處寫入的值），
 * 這裡用換掉 useSetting 回傳值再重新渲染來模擬。
 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import TranForm from "./TranForm";
import { fetchData } from "../../libs/fetch";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

// query-string 是 ESM 套件，CRA 的 Jest 不轉譯；apis 只用 stringify 組網址（同 apis/index.test.js）
jest.mock("query-string", () => ({
  stringify: (obj) => new URLSearchParams(obj).toString(),
}));

jest.mock("../../libs/fetch", () => ({
  fetchData: jest.fn(),
  fnPolyfill: jest.fn(),
}));

// 字典與建議的快取：一律沒有，才會真的去查
jest.mock("../../libs/cache", () => ({
  getHttpCachePolyfill: jest.fn(),
  putHttpCachePolyfill: jest.fn(),
}));

jest.mock("../../hooks/I18n", () => ({
  useI18n: () => (key, fallback) => fallback || key,
}));

jest.mock("../../libs/detect", () => ({
  tryDetectLang: jest.fn(async () => "en"),
}));

jest.mock("react-markdown", () => {
  const React = require("react");
  return ({ children }) => React.createElement("div", null, children);
});

// 譯文本身走使用者自己選的翻譯服務，不在這裡測
jest.mock("./TranCont", () => () => null);
jest.mock("./FavBtn", () => () => null);
jest.mock("./CopyBtn", () => () => null);
jest.mock("./AudioBtn", () => ({
  AudioBtn: () => null,
  BrowserTtsBtn: () => null,
}));

let mockSetting = { thirdPartyConsent: "granted" };
jest.mock("../../hooks/Setting", () => ({
  useSetting: () => ({ setting: mockSetting }),
}));

const THIRD_PARTY_HOSTS = ["bing.com", "dict.youdao.com", "zdic.net"];

const requestedUrls = () => fetchData.mock.calls.map(([url]) => String(url));
const requestedHosts = (urls) =>
  THIRD_PARTY_HOSTS.filter((host) => urls.some((url) => url.includes(host)));

async function flushEffects() {
  await act(async () => {
    for (let i = 0; i < 5; i += 1) {
      await Promise.resolve();
    }
  });
}

describe("TranForm after third-party consent is withdrawn while the box is open", () => {
  let container;
  let root;

  const render = (text) =>
    act(() => {
      root.render(
        <TranForm
          text={text}
          setText={jest.fn()}
          apiSlugs={[]}
          fromLang="en"
          toLang="zh-TW"
          toLang2="-"
          transApis={[]}
          simpleStyle
          langDetector="-"
          enDict="Bing"
          enSug="Youdao"
          aiDictApiSlug="-"
          autoFocus={false}
        />
      );
    });

  beforeEach(() => {
    mockSetting = { thirdPartyConsent: "granted" };
    // 回應內容不重要：只看有沒有送出去
    fetchData.mockImplementation(async () => null);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    mockSetting = { thirdPartyConsent: "granted" };
  });

  test("new words are no longer looked up on Bing, Youdao or Zdic", async () => {
    // 同意時：英文單字查 Bing 字典與有道的輸入建議，單一個漢字查漢典
    render("library");
    await flushEffects();
    render("書");
    await flushEffects();
    expect(requestedHosts(requestedUrls())).toEqual(THIRD_PARTY_HOSTS);

    // 設定頁撤回同意，翻譯框還開著：接著選的新字
    const sentBefore = fetchData.mock.calls.length;
    mockSetting = { thirdPartyConsent: "denied" };
    render("harbour");
    await flushEffects();
    render("館");
    await flushEffects();

    expect(fetchData.mock.calls.length).toBe(sentBefore);
    expect(requestedHosts(requestedUrls().slice(sentBefore))).toEqual([]);
    // 拒絕過的人不再看到「要同意才查」的提示（那是給還沒決定的人的，見 TranForm.test.js）
    expect(container.textContent).not.toContain("third_party_lookup_paused");
  });

  test("a box opened before the user decided shows why nothing is looked up, then stays quiet after the refusal", async () => {
    mockSetting = { thirdPartyConsent: "unset" };
    render("library");
    await flushEffects();
    expect(fetchData).not.toHaveBeenCalled();
    expect(container.textContent).toContain("third_party_lookup_paused");

    mockSetting = { thirdPartyConsent: "denied" };
    render("harbour");
    await flushEffects();
    expect(fetchData).not.toHaveBeenCalled();
    expect(container.textContent).not.toContain("third_party_lookup_paused");
  });
});
