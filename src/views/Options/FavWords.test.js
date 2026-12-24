/**
 * 設定頁「收藏詞彙」：單字刪除與復原、搜尋、排序、字數、匯入結果，
 * 以及「匯出釋義」要先同意使用第三方服務（會把每個收藏的字送到 Bing／有道字典）。
 * useFavWords 換成替身；它和儲存之間的行為由 hooks/FavWords.test.js 負責。
 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import FavWords from "./FavWords";
import UploadButton from "./UploadButton";
import { useFavWords } from "../../hooks/FavWords";
import { downloadBlobFile } from "../../libs/utils";
import { getSetting } from "../../libs/storage";
import {
  DEFAULT_SETTING,
  DEFAULT_TRANBOX_SETTING,
  I18N,
  OPT_DICT_BING,
  OPT_SUG_YOUDAO,
  OPT_TRANS_OPENAI,
} from "../../config";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

// 這個檔案每個測試都渲染整頁 MUI 元件，機器忙時可能超過 Jest 預設的 5 秒
jest.setTimeout(30000);

// 用真正的繁中文案：畫面上的提示要能代入字數、單字
jest.mock("../../hooks/I18n", () => {
  const { I18N: texts } = jest.requireActual("../../config/i18n");
  return { useI18n: () => (key) => texts[key]?.zh_TW ?? key };
});

let mockSetting;
jest.mock("../../hooks/Setting", () => ({
  useSetting: () => ({ setting: mockSetting, updateSetting: jest.fn() }),
}));

const mockAlert = {
  success: jest.fn(),
  error: jest.fn(),
  warning: jest.fn(),
  info: jest.fn(),
};
jest.mock("../../hooks/Alert", () => ({
  useAlert: () => mockAlert,
}));

const mockConfirm = jest.fn();
jest.mock("../../hooks/Confirm", () => ({
  useConfirm: () => mockConfirm,
}));

jest.mock("../../hooks/FavWords", () => ({
  useFavWords: jest.fn(),
}));

jest.mock("../../libs/utils", () => ({
  ...jest.requireActual("../../libs/utils"),
  downloadBlobFile: jest.fn(),
}));

// 匯出釋義每查一個字前都重讀儲存裡的同意狀態：這裡讓它讀到測試當下的 mockSetting
// （真正的 libs/storage 會載入只能在擴充功能裡跑的 webextension-polyfill，所以整個換掉）
jest.mock("../../libs/storage", () => ({
  getSetting: jest.fn(),
}));

jest.mock("../../libs/log", () => ({
  ...jest.requireActual("../../libs/log"),
  kissLog: jest.fn(),
}));

// 字典查詢的替身：記錄有沒有真的去查（真正的 apiFn 會連到 Bing／有道）
const mockApiFn = jest.fn();
jest.mock("../Selection/DictHandler", () => {
  const { OPT_DICT_BING: bing } = jest.requireActual("../../config");
  return {
    dictHandlers: {
      [bing]: {
        apiFn: (...args) => mockApiFn(...args),
        reWord: (data) => data?.word,
        toText: (data) => data?.defs || [],
      },
    },
  };
});

// 展開單字後才會出現的字典、AI 字典與輸入建議：這裡不測它們，換成替身。輸入建議的替身寫出它要拿去問的字。
// AI 字典的替身只記下掛載、卸載幾次：真正的元件卸載時會取消還在生成的查詢（releasePending）
const mockAiDictLife = { mounts: 0, unmounts: 0 };
jest.mock("../Selection/DictCont", () => () => null);
jest.mock("../Selection/AiDictCont", () => {
  const React = jest.requireActual("react");
  return function MockAiDictCont() {
    React.useEffect(() => {
      mockAiDictLife.mounts += 1;
      return () => {
        mockAiDictLife.unmounts += 1;
      };
    }, []);
    return React.createElement("div", { "data-mock": "ai-dict" });
  };
});
jest.mock("../Selection/SugCont", () => {
  const React = jest.requireActual("react");
  return function MockSugCont({ text, enSug }) {
    return React.createElement(
      "div",
      { "data-mock": "suggest" },
      `${enSug}: ${text}`
    );
  };
});
jest.mock("../Selection/Zdic", () => () => null);

const zh = (key) => I18N[key].zh_TW;

let favWords;
const fav = {
  mergeWords: jest.fn(),
  removeWord: jest.fn(),
  restoreWord: jest.fn(),
  clearWords: jest.fn(),
};

// 和真正的 useFavWords 一樣：favList 照字母排序
function setFavWords(words) {
  favWords = words;
  const favList = Object.entries(words).sort((a, b) =>
    a[0].localeCompare(b[0])
  );
  useFavWords.mockImplementation(() => ({
    favWords,
    favList,
    wordList: favList.map(([word]) => word),
    toggleFav: jest.fn(),
    ...fav,
  }));
}

let container;
let root;

async function flush() {
  for (let i = 0; i < 5; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

async function render(element = <FavWords />) {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root.render(element);
  });
  await flush();
}

const buttons = () => [...document.querySelectorAll("button")];
const buttonByText = (text) =>
  buttons().find((button) => button.textContent === text);
const buttonByLabel = (label) =>
  buttons().find((button) => button.getAttribute("aria-label") === label);

async function click(element) {
  await act(async () => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await flush();
}

// 畫面上的單字順序（摺疊面板標題「1. apple」）
const shownWords = () =>
  [...container.querySelectorAll(".MuiAccordionSummary-content p")].map(
    (p) => p.textContent
  );

// 刪除後的復原提示（頁面最上面的使用說明也是 role="alert"，用文字區分）
const undoNotice = () =>
  [...container.querySelectorAll('[role="alert"]')].find((alert) =>
    alert.textContent.startsWith("已刪除")
  ) ?? null;

const summaryOf = (word) =>
  [...container.querySelectorAll(".MuiAccordionSummary-root")].find((summary) =>
    summary.textContent.includes(`. ${word}`)
  );

async function typeInto(input, value) {
  const setValue = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value"
  ).set;
  await act(async () => {
    setValue.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await flush();
}

async function chooseSort(value) {
  const combobox = container
    .querySelector('input[name="favWordsSort"]')
    .closest(".MuiInputBase-root")
    .querySelector('[role="combobox"]');
  await act(async () => {
    combobox.dispatchEvent(
      new MouseEvent("mousedown", { bubbles: true, button: 0 })
    );
  });
  await click(document.querySelector(`[role="option"][data-value="${value}"]`));
}

// 選一個檔案給「匯入」按鈕，等 FileReader 讀完、匯入流程跑完
async function importFile(content, name, type) {
  const input = container.querySelector('input[type="file"]');
  const file = new File([content], name, { type });
  Object.defineProperty(input, "files", { value: [file], configurable: true });
  await act(async () => {
    input.dispatchEvent(new Event("change", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
  await flush();
}

beforeEach(() => {
  jest.clearAllMocks();
  mockSetting = {
    ...DEFAULT_SETTING,
    uiLang: "zh_TW",
    thirdPartyConsent: "granted",
    tranboxSetting: { ...DEFAULT_TRANBOX_SETTING, enDict: OPT_DICT_BING },
  };
  getSetting.mockImplementation(async () => mockSetting);
  fav.mergeWords.mockResolvedValue({ added: 0, ok: true });
  fav.removeWord.mockImplementation(async (word) => ({
    removed: favWords[word] || null,
    ok: true,
  }));
  fav.restoreWord.mockResolvedValue(true);
  setFavWords({
    banana: { createdAt: 300 },
    apple: { createdAt: 100, definition: "fruit" },
    cherry: { createdAt: 200 },
  });
});

afterEach(() => {
  act(() => {
    root?.unmount();
  });
  container?.remove();
  document.body.innerHTML = "";
});

describe("刪除單一個字", () => {
  test("每個字旁邊有刪除鈕，名稱帶著那個字；按下去刪掉它，不會順便展開面板", async () => {
    await render();
    const deleteApple = buttonByLabel("刪除「apple」");
    expect(deleteApple).toBeDefined();

    await click(deleteApple);

    expect(fav.removeWord).toHaveBeenCalledTimes(1);
    expect(fav.removeWord).toHaveBeenCalledWith("apple");
    expect(summaryOf("apple").getAttribute("aria-expanded")).toBe("false");
    // 對照：點面板標題本身會展開，上面那個斷言才有意義
    await click(summaryOf("apple"));
    expect(summaryOf("apple").getAttribute("aria-expanded")).toBe("true");
  });

  test("刪掉後可以復原：放回去的是原本的資料", async () => {
    await render();
    await click(buttonByLabel("刪除「apple」"));

    const notice = undoNotice();
    expect(notice.textContent).toContain("已刪除「apple」。");

    await click(buttonByText(zh("fav_word_undo")));

    expect(fav.restoreWord).toHaveBeenCalledWith("apple", {
      createdAt: 100,
      definition: "fruit",
    });
    expect(undoNotice()).toBeNull();
  });

  test("復原提示可以關掉，關掉後不會放回去", async () => {
    await render();
    await click(buttonByLabel("刪除「apple」"));
    await click(buttonByLabel(zh("close")));

    expect(undoNotice()).toBeNull();
    expect(fav.restoreWord).not.toHaveBeenCalled();
  });

  test("別處已經刪掉：不出現復原提示，也不算錯誤", async () => {
    fav.removeWord.mockResolvedValue({ removed: null, ok: true });
    await render();
    await click(buttonByLabel("刪除「apple」"));

    expect(undoNotice()).toBeNull();
    expect(mockAlert.error).not.toHaveBeenCalled();
  });

  test("刪除寫不進儲存：告訴使用者，不出現復原提示", async () => {
    fav.removeWord.mockResolvedValue({ removed: null, ok: false });
    await render();
    await click(buttonByLabel("刪除「apple」"));

    expect(undoNotice()).toBeNull();
    expect(mockAlert.error).toHaveBeenCalledWith(zh("fav_word_save_failed"));
  });

  test("復原寫不進儲存：告訴使用者，復原提示留著可以再試一次", async () => {
    fav.restoreWord.mockResolvedValue(false);
    await render();
    await click(buttonByLabel("刪除「apple」"));
    await click(buttonByText(zh("fav_word_undo")));

    expect(mockAlert.error).toHaveBeenCalledWith(zh("fav_word_save_failed"));
    expect(undoNotice().textContent).toContain("已刪除「apple」。");

    fav.restoreWord.mockResolvedValue(true);
    await click(buttonByText(zh("fav_word_undo")));
    expect(fav.restoreWord).toHaveBeenCalledTimes(2);
    expect(undoNotice()).toBeNull();
  });

  test("鍵盤操作：刪除後焦點在「復原」，關掉提示後回到搜尋框", async () => {
    await render();
    await click(buttonByLabel("刪除「apple」"));
    expect(document.activeElement).toBe(buttonByText(zh("fav_word_undo")));

    await click(buttonByLabel(zh("close")));
    expect(document.activeElement).toBe(
      container.querySelector('input[type="search"]')
    );
  });

  test("清除全部之後，不再提供單一個字的復原", async () => {
    mockConfirm.mockResolvedValue(true);
    await render();
    await click(buttonByLabel("刪除「apple」"));
    expect(undoNotice()).not.toBeNull();

    await click(buttonByText(zh("clear_all")));

    expect(fav.clearWords).toHaveBeenCalledTimes(1);
    expect(undoNotice()).toBeNull();
  });
});

describe("搜尋、排序與字數", () => {
  test("預設照字母排，顯示總字數", async () => {
    await render();
    expect(shownWords()).toEqual(["1. apple", "2. banana", "3. cherry"]);
    expect(
      container.querySelector('[data-testid="fav-words-count"]').textContent
    ).toBe("共 3 個詞彙");
  });

  test("搜尋不分大小寫，比對字的任一部分；字數顯示找到幾個", async () => {
    await render();
    await typeInto(container.querySelector('input[type="search"]'), "AN");

    expect(shownWords()).toEqual(["1. banana"]);
    expect(
      container.querySelector('[data-testid="fav-words-count"]').textContent
    ).toBe("找到 1 個，共 3 個");
  });

  test("搜尋不到時說明沒有符合的字", async () => {
    await render();
    await typeInto(container.querySelector('input[type="search"]'), "zzz");

    expect(shownWords()).toEqual([]);
    expect(container.textContent).toContain("沒有符合「zzz」的詞彙。");
  });

  test("最新收藏在前：照收藏時間，沒有時間的排最後，同時間的照字母", async () => {
    setFavWords({
      apple: { createdAt: 100 },
      old: {},
      banana: { createdAt: 300 },
      zebra: { createdAt: 200 },
      cherry: { createdAt: 200 },
    });
    await render();
    await chooseSort("newest");

    expect(shownWords()).toEqual([
      "1. banana",
      "2. cherry",
      "3. zebra",
      "4. apple",
      "5. old",
    ]);

    await chooseSort("az");
    expect(shownWords()).toEqual([
      "1. apple",
      "2. banana",
      "3. cherry",
      "4. old",
      "5. zebra",
    ]);
  });

  test("還沒有收藏任何字：只顯示說明，不顯示搜尋列", async () => {
    setFavWords({});
    await render();

    expect(container.textContent).toContain(zh("words_empty"));
    expect(container.querySelector('input[type="search"]')).toBeNull();
  });
});

// 匯出按鈕後面的檔案格式：繁中介面用全形括號，和設定頁其他標籤一致
describe("匯出按鈕的格式名稱", () => {
  test("繁中介面寫成「匯出（CSV）」，不用半形括號", async () => {
    await render();

    ["TXT", "CSV", "MD"].forEach((format) => {
      expect(buttonByText(`${zh("export")}（${format}）`)).toBeTruthy();
    });
    const labels = Array.from(container.querySelectorAll("button")).map(
      (button) => button.textContent
    );
    expect(labels.filter((label) => /[()]/.test(label))).toEqual([]);
  });

  test("英文介面照英文習慣用半形括號加空格", async () => {
    mockSetting = { ...mockSetting, uiLang: "en" };
    await render();

    expect(buttonByText(`${zh("export")} (CSV)`)).toBeTruthy();
  });
});

describe("匯入", () => {
  test("自己匯出的 CSV 匯得回來，並告訴使用者加入幾個、略過幾個", async () => {
    await render();
    await click(buttonByText(`${zh("export")}（CSV）`));
    expect(downloadBlobFile).toHaveBeenCalledTimes(1);
    const [csv] = downloadBlobFile.mock.calls[0];

    fav.mergeWords.mockResolvedValue({ added: 3, ok: true });
    // Windows 裝了 Excel 時 .csv 的類型常是這個，不是 text/*
    await importFile(csv, "cocogo-words.csv", "application/vnd.ms-excel");

    expect(fav.mergeWords).toHaveBeenCalledWith(["apple", "banana", "cherry"]);
    expect(mockAlert.success).toHaveBeenCalledWith(
      "已加入 3 個詞彙，略過 0 個（已經收藏過、重複，或不是單字）。"
    );
  });

  test("txt 每一行一個字（Windows 換行）：不是單字的行算在略過裡", async () => {
    await render();
    fav.mergeWords.mockResolvedValue({ added: 2, ok: true });
    await importFile(
      "apple\r\nhello world\r\n你好\r\nkiwi\r\napple\r\n",
      "words.txt",
      "text/plain"
    );

    expect(fav.mergeWords).toHaveBeenCalledWith(["apple", "kiwi"]);
    expect(mockAlert.success).toHaveBeenCalledWith(
      "已加入 2 個詞彙，略過 3 個（已經收藏過、重複，或不是單字）。"
    );
  });

  test("一個字都沒加入時用警告提示", async () => {
    await render();
    await importFile("apple\n", "words.txt", "text/plain");

    expect(mockAlert.success).not.toHaveBeenCalled();
    expect(mockAlert.warning).toHaveBeenCalledWith(
      "已加入 0 個詞彙，略過 1 個（已經收藏過、重複，或不是單字）。"
    );
  });

  test("檔案裡沒有任何項目：說明要用什麼檔案，不去合併", async () => {
    await render();
    await importFile("\n\n", "words.txt", "text/plain");

    expect(fav.mergeWords).not.toHaveBeenCalled();
    expect(mockAlert.warning).toHaveBeenCalledWith(zh("import_words_none"));
  });

  test("寫入失敗時告訴使用者匯入失敗", async () => {
    fav.mergeWords.mockResolvedValue({ added: 0, ok: false });
    await render();
    await importFile("kiwi\n", "words.txt", "text/plain");

    expect(mockAlert.error).toHaveBeenCalledWith(zh("import_words_failed"));
    expect(mockAlert.success).not.toHaveBeenCalled();
  });

  test("檔案類型不對：用頁面裡的提示，不跳瀏覽器原生的對話框", async () => {
    const nativeAlert = jest.spyOn(window, "alert").mockImplementation();
    await render();
    await importFile("x", "photo.png", "image/png");

    expect(mockAlert.error).toHaveBeenCalledWith(zh("error_wrong_file_type"));
    expect(nativeAlert).not.toHaveBeenCalled();
    expect(fav.mergeWords).not.toHaveBeenCalled();
    nativeAlert.mockRestore();
  });
});

describe("UploadButton 的檔案檢查（設定、規則、收藏詞彙匯入共用）", () => {
  test("系統沒給類型、但副檔名是按鈕列出的：照樣讀檔", async () => {
    const handleImport = jest.fn();
    await render(<UploadButton text="import" handleImport={handleImport} />);
    await importFile('{"a":1}', "backup.JSON", "");

    expect(handleImport).toHaveBeenCalledWith('{"a":1}');
    expect(mockAlert.error).not.toHaveBeenCalled();
  });

  test("類型和副檔名都不是按鈕列出的：不讀檔，顯示錯誤", async () => {
    const handleImport = jest.fn();
    await render(<UploadButton text="import" handleImport={handleImport} />);
    await importFile("hello", "notes.txt", "text/plain");

    expect(handleImport).not.toHaveBeenCalled();
    expect(mockAlert.error).toHaveBeenCalledWith(zh("error_wrong_file_type"));
  });
});

describe("匯出釋義要先同意使用第三方服務", () => {
  test.each([["denied"], ["unset"]])(
    "thirdPartyConsent=%s：按鈕停用並說明原因，完全不去查字典",
    async (consent) => {
      mockSetting.thirdPartyConsent = consent;
      await render();

      const button = buttonByText(zh("export_translation"));
      expect(button.disabled).toBe(true);
      // 原因直接寫在頁面上（不是只有滑鼠提示），按鈕也指向這段說明
      const reason = document.getElementById(
        button.getAttribute("aria-describedby")
      );
      expect(reason.textContent).toBe(zh("export_translation_need_consent"));

      await click(button);
      expect(mockApiFn).not.toHaveBeenCalled();
      expect(downloadBlobFile).not.toHaveBeenCalled();
    }
  );

  test("同意後可以匯出：每個字查一次，查不到的字數會告訴使用者", async () => {
    mockApiFn.mockImplementation(async (word) => {
      if (word === "banana") throw new Error("network");
      if (word === "cherry") return { word };
      return { word, defs: ["n. 蘋果"] };
    });
    await render();

    const button = buttonByText(zh("export_translation"));
    expect(button.disabled).toBe(false);
    await click(button);

    expect(mockApiFn.mock.calls.map(([word]) => word)).toEqual([
      "apple",
      "banana",
      "cherry",
    ]);
    expect(downloadBlobFile).toHaveBeenCalledTimes(1);
    expect(downloadBlobFile.mock.calls[0][0]).toContain("## apple\n- n. 蘋果");
    expect(mockAlert.warning).toHaveBeenCalledWith("有 2 個單字查不到釋義。");
  });

  test("同意時說明文字不出現", async () => {
    await render();
    expect(container.textContent).not.toContain(
      zh("export_translation_need_consent")
    );
  });

  test("匯出途中撤回同意：剩下的字不再去查，也不下載", async () => {
    mockApiFn.mockImplementation(async (word) => {
      // 查完第一個字時，使用者在「基本設定」或別的分頁關掉了「使用第三方服務」
      mockSetting = { ...mockSetting, thirdPartyConsent: "denied" };
      return { word, defs: ["n. 蘋果"] };
    });
    await render();

    await click(buttonByText(zh("export_translation")));

    expect(mockApiFn.mock.calls.map(([word]) => word)).toEqual(["apple"]);
    expect(downloadBlobFile).not.toHaveBeenCalled();
  });
});

describe("展開的單字切換字典分頁", () => {
  const tabByText = (text) =>
    [...container.querySelectorAll('[role="tab"]')].find(
      (tab) => tab.textContent === text
    );
  const aiDictBox = () => container.querySelector('[data-mock="ai-dict"]');
  const aiDictHidden = () =>
    window.getComputedStyle(aiDictBox().parentElement).display === "none";

  beforeEach(() => {
    mockAiDictLife.mounts = 0;
    mockAiDictLife.unmounts = 0;
    const aiApi = DEFAULT_SETTING.transApis.find(
      (api) => api.apiType === OPT_TRANS_OPENAI
    );
    mockSetting.transApis = [{ ...aiApi, dictPrompt: "Explain {{text}}" }];
    mockSetting.tranboxSetting = {
      ...mockSetting.tranboxSetting,
      aiDictApiSlug: aiApi.apiSlug,
    };
  });

  test("AI 字典切到預設字典只藏起來，還在查的不會被取消、切回來也不重查", async () => {
    await render();
    await click(summaryOf("apple"));
    // 先停在預設字典：還沒打開過 AI 字典，不在背景查
    expect(mockAiDictLife.mounts).toBe(0);

    await click(tabByText(zh("ai_dict")));
    expect(mockAiDictLife.mounts).toBe(1);

    await click(tabByText(zh("default_dict")));
    expect(mockAiDictLife.unmounts).toBe(0);
    expect(aiDictHidden()).toBe(true);

    await click(tabByText(zh("ai_dict")));
    expect(mockAiDictLife).toEqual({ mounts: 1, unmounts: 0 });
    expect(aiDictHidden()).toBe(false);
  });

  test("收起面板時照舊卸載；再展開停在預設字典時不在背景重查", async () => {
    await render();
    await click(summaryOf("apple"));
    await click(tabByText(zh("ai_dict")));
    await click(tabByText(zh("default_dict")));

    await click(summaryOf("apple"));
    expect(mockAiDictLife).toEqual({ mounts: 1, unmounts: 1 });

    await click(summaryOf("apple"));
    expect(mockAiDictLife).toEqual({ mounts: 1, unmounts: 1 });
    expect(aiDictBox()).toBeNull();
  });
});

// 🔒 隱私權政策寫的是英文單字才查輸入建議。以前這一頁不分中英文，展開收藏的中文字會把它送到有道或百度
describe("展開的單字查輸入建議", () => {
  const suggested = () =>
    [...container.querySelectorAll('[data-mock="suggest"]')].map(
      (node) => node.textContent
    );

  beforeEach(() => {
    setFavWords({
      apple: { createdAt: 1 },
      "ice cream": { createdAt: 2 },
      港: { createdAt: 3 },
    });
  });

  test("只有單一英文單字才查，中文字和片語都不查", async () => {
    await render();
    await click(summaryOf("港"));
    await click(summaryOf("ice cream"));
    expect(suggested()).toEqual([]);

    // 對照：英文單字照舊查，上面的斷言才有意義
    await click(summaryOf("apple"));
    expect(suggested()).toEqual([`${OPT_SUG_YOUDAO}: apple`]);
  });

  test("沒同意使用第三方服務，或把輸入建議停用時，英文單字也不查", async () => {
    mockSetting.thirdPartyConsent = "denied";
    await render();
    await click(summaryOf("apple"));
    expect(suggested()).toEqual([]);

    act(() => {
      root.unmount();
    });
    container.remove();
    mockSetting = {
      ...mockSetting,
      thirdPartyConsent: "granted",
      tranboxSetting: { ...mockSetting.tranboxSetting, enSug: "-" },
    };
    await render();
    await click(summaryOf("apple"));
    expect(suggested()).toEqual([]);
  });
});

// 展開之後沒有任何字典可以查時要說原因：以前是一塊空白，看起來像壞掉
describe("展開的單字沒有字典可以查", () => {
  const panelText = (word) =>
    summaryOf(word)
      .closest(".MuiAccordion-root")
      .querySelector(".MuiAccordionDetails-root").textContent;

  beforeEach(() => {
    setFavWords({
      apple: { createdAt: 1 },
      "ice cream": { createdAt: 2 },
      港: { createdAt: 3 },
      港口: { createdAt: 4 },
    });
  });

  test("片語和兩個字以上的中文：內建字典查不到", async () => {
    await render();
    await click(summaryOf("ice cream"));
    await click(summaryOf("港口"));
    expect(panelText("ice cream")).toBe(zh("dict_not_found"));
    expect(panelText("港口")).toBe(zh("dict_not_found"));

    // 查得到的不顯示
    await click(summaryOf("港"));
    await click(summaryOf("apple"));
    expect(panelText("港")).toBe("");
    expect(panelText("apple")).not.toContain(zh("dict_not_found"));
  });

  // 還沒同意時也一樣：都停用了，同意之後也沒有東西可以查，不必請使用者去同意
  test.each(["granted", "unset"])(
    "英文字典和輸入建議都停用：英文單字說查不到，不留空白（第三方服務 %s）",
    async (thirdPartyConsent) => {
      mockSetting.thirdPartyConsent = thirdPartyConsent;
      mockSetting.tranboxSetting = {
        ...mockSetting.tranboxSetting,
        enDict: "-",
        enSug: "-",
      };
      await render();
      await click(summaryOf("apple"));
      await click(summaryOf("港"));
      expect(panelText("apple")).toBe(zh("dict_not_found"));
      // 單一中文字查漢典，和這兩個設定無關
      expect(panelText("港")).toBe(
        thirdPartyConsent === "granted" ? "" : zh("third_party_lookup_paused")
      );
    }
  );

  test("只停用英文字典：照舊查輸入建議，不說查不到", async () => {
    mockSetting.tranboxSetting = { ...mockSetting.tranboxSetting, enDict: "-" };
    await render();
    await click(summaryOf("apple"));
    expect(panelText("apple")).toBe(`${OPT_SUG_YOUDAO}: apple`);
  });

  test("還沒同意使用第三方服務：說要先同意，不說查不到", async () => {
    mockSetting.thirdPartyConsent = "unset";
    await render();
    await click(summaryOf("apple"));
    await click(summaryOf("港"));
    expect(panelText("apple")).toBe(zh("third_party_lookup_paused"));
    expect(panelText("港")).toBe(zh("third_party_lookup_paused"));
  });

  test("設定了 AI 字典就直接查，不顯示說明", async () => {
    const aiApi = DEFAULT_SETTING.transApis.find(
      (api) => api.apiType === OPT_TRANS_OPENAI
    );
    mockSetting.transApis = [{ ...aiApi, dictPrompt: "Explain {{text}}" }];
    mockSetting.tranboxSetting = {
      ...mockSetting.tranboxSetting,
      aiDictApiSlug: aiApi.apiSlug,
    };
    await render();
    await click(summaryOf("ice cream"));
    expect(container.querySelector('[data-mock="ai-dict"]')).not.toBeNull();
    expect(panelText("ice cream")).not.toContain(zh("dict_not_found"));
  });
});

describe("新文案", () => {
  const NEW_KEYS = [
    "export_translation_need_consent",
    "export_translation_missing",
    "fav_words_search",
    "fav_words_sort",
    "fav_words_sort_az",
    "fav_words_sort_newest",
    "fav_words_count",
    "fav_words_count_filtered",
    "fav_words_no_match",
    "fav_word_delete_label",
    "fav_word_deleted",
    "fav_word_undo",
    "fav_word_save_failed",
    "import_words_result",
    "import_words_none",
    "import_words_failed",
    "favorite_words_helper",
  ];
  const PLACEHOLDERS = {
    export_translation_missing: ["{count}"],
    fav_words_count: ["{count}"],
    fav_words_count_filtered: ["{shown}", "{count}"],
    fav_words_no_match: ["{query}"],
    fav_word_delete_label: ["{word}"],
    fav_word_deleted: ["{word}"],
    import_words_result: ["{added}", "{skipped}"],
  };

  test.each(NEW_KEYS)("%s 五種介面語言都有文字", (key) => {
    ["zh", "en", "zh_TW", "ja", "ko"].forEach((lang) => {
      expect([lang, typeof I18N[key]?.[lang]]).toEqual([lang, "string"]);
      expect(I18N[key][lang].trim()).not.toBe("");
      (PLACEHOLDERS[key] || []).forEach((placeholder) => {
        expect([lang, I18N[key][lang]]).toEqual([
          lang,
          expect.stringContaining(placeholder),
        ]);
      });
    });
  });

  test.each(NEW_KEYS)("%s 的繁中用全形標點", (key) => {
    expect(I18N[key].zh_TW).not.toMatch(/[:;,!?()"]/);
  });

  test("匯入說明提到 CSV 也可以", () => {
    expect(I18N.favorite_words_helper.zh_TW).toContain("CSV");
  });
});
