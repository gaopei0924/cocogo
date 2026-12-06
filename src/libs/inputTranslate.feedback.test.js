/**
 * 輸入框翻譯沒翻成時要說明原因（以前只有載入點消失、什麼都沒發生）：
 * 金鑰不對、額度用完、連不上、文字已經是目標語言、編輯器寫不進去，輸入框旁都會出現一行白話說明；
 * 使用者已經換到別的欄位或繼續打字時不打擾。
 * 多段譯文寫回富文本編輯器時不會變成兩份；XHTML 文件裡的小寫 nodeName 也照樣寫得回去。
 */
jest.mock("../apis", () => ({ apiTranslate: jest.fn() }));
jest.mock("./shortcut", () => ({
  stepShortcutRegister: jest.fn(() => jest.fn()),
}));

const { apiTranslate } = require("../apis");
const {
  DEFAULT_API_LIST,
  DEFAULT_INPUT_RULE,
  OPT_TRANS_OPENAI,
} = require("../config");
const { createHttpError } = require("./httpError");
const { InputTranslator } = require("./inputTranslate");

const NOTICE_SELECTOR = '[role="status"]';
const OPENAI_KEY = "sk-proj-INPUTNOTICEKEY0123456789";

const openai = () => ({
  ...DEFAULT_API_LIST.find((api) => api.apiType === OPT_TRANS_OPENAI),
  key: OPENAI_KEY,
});

const createTranslator = (update = {}) =>
  new InputTranslator({
    inputRule: {
      ...DEFAULT_INPUT_RULE,
      transOpen: false,
      apiSlug: OPT_TRANS_OPENAI,
    },
    transApis: [openai()],
    prompts: [],
    subtitleSetting: {},
    uiLang: "zh_TW",
    ...update,
  });

const focusInput = (value = "hello") => {
  const input = document.createElement("textarea");
  input.value = value;
  document.body.appendChild(input);
  input.focus();
  return input;
};

const getNotice = () => document.querySelector(NOTICE_SELECTOR);

// 服務商回 401，網址與回應裡都帶著金鑰（請求層會遮掉，這裡模擬沒遮乾淨的舊格式）
const unauthorized = () =>
  new Error(
    JSON.stringify({
      url: `https://api.openai.com/v1/chat/completions?key=${OPENAI_KEY}`,
      status: 401,
      statusText: "",
      response: {
        error: { message: `Incorrect API key provided: ${OPENAI_KEY}` },
      },
    })
  );

beforeAll(() => {
  // jsdom 沒有 ResizeObserver；懸浮按鈕會用到
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

describe("InputTranslator explains a failed translation", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    document.body.innerHTML = "";
  });

  afterEach(() => {
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
  });

  test("a wrong key: plain-language notice with the status, no key or URL, shown for 10 seconds", async () => {
    const input = focusInput("hello");
    apiTranslate.mockRejectedValueOnce(unauthorized());

    await createTranslator().handleTranslate({ isBtnTrigger: true });

    expect(input.value).toBe("hello");
    const notice = getNotice();
    expect(notice).not.toBeNull();
    expect(notice.textContent).toContain("HTTP 401");
    expect(notice.textContent).toContain("API 金鑰不正確或已失效");
    expect(notice.textContent).not.toContain(OPENAI_KEY.slice(0, 12));
    expect(notice.textContent).not.toContain("api.openai.com");
    // 白話說明與服務商訊息分行顯示
    expect(notice.style.whiteSpace).toBe("pre-line");

    // 錯誤說明比一般提示（6 秒）多留幾秒
    jest.advanceTimersByTime(7000);
    expect(getNotice()).not.toBeNull();
    jest.advanceTimersByTime(3000);
    expect(getNotice()).toBeNull();
  });

  test("a request built by the request layer (already redacted) shows the same hint", async () => {
    focusInput("hello");
    apiTranslate.mockRejectedValueOnce(
      await createHttpError(
        {
          url: "https://api.openai.com/v1/chat/completions",
          status: 429,
          statusText: "",
          text: () =>
            Promise.resolve(
              JSON.stringify({ error: { message: "Rate limit reached" } })
            ),
        },
        { secrets: [OPENAI_KEY] }
      )
    );

    await createTranslator().handleTranslate({ isBtnTrigger: true });

    expect(getNotice().textContent).toContain("HTTP 429");
  });

  test("no connection: says so next to the input", async () => {
    focusInput("hello");
    apiTranslate.mockRejectedValueOnce(new TypeError("Failed to fetch"));

    await createTranslator().handleTranslate({ isBtnTrigger: true });

    expect(getNotice().textContent).toMatch(/^翻譯失敗/);
    expect(getNotice().textContent).toContain(
      "連不上翻譯服務，請檢查網路連線。"
    );
  });

  test("a cancelled request (page closing) stays quiet", async () => {
    focusInput("hello");
    apiTranslate.mockRejectedValueOnce(
      new DOMException("The user aborted a request.", "AbortError")
    );

    await createTranslator().handleTranslate({ isBtnTrigger: true });

    expect(getNotice()).toBeNull();
  });

  test("the user moved to another field while waiting: no notice there", async () => {
    focusInput("hello");
    let fail;
    apiTranslate.mockReturnValueOnce(
      new Promise((_, reject) => {
        fail = reject;
      })
    );

    const pending = createTranslator().handleTranslate({ isBtnTrigger: true });
    const other = document.createElement("input");
    document.body.appendChild(other);
    other.focus();
    fail(unauthorized());
    await pending;

    expect(getNotice()).toBeNull();
  });

  test("the user kept typing while waiting: no notice", async () => {
    const input = focusInput("hello");
    let fail;
    apiTranslate.mockReturnValueOnce(
      new Promise((_, reject) => {
        fail = reject;
      })
    );

    const pending = createTranslator().handleTranslate({ isBtnTrigger: true });
    input.value = "hello there";
    fail(unauthorized());
    await pending;

    expect(getNotice()).toBeNull();
  });

  test("already in the target language: says nothing needed translating", async () => {
    const input = focusInput("你好");
    apiTranslate.mockResolvedValueOnce({ trText: "你好", isSame: true });

    await createTranslator().handleTranslate({ isBtnTrigger: true });

    expect(input.value).toBe("你好");
    expect(getNotice().textContent).toBe(
      "這段文字已經是目標語言，不需要翻譯。"
    );
  });

  test("already in the target language but the user kept typing: no notice", async () => {
    const input = focusInput("你好");
    let finish;
    apiTranslate.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      })
    );

    const pending = createTranslator().handleTranslate({ isBtnTrigger: true });
    input.value = "你好嗎";
    finish({ trText: "你好", isSame: true });
    await pending;

    expect(getNotice()).toBeNull();
  });

  test("an empty result stays quiet as before", async () => {
    focusInput("hello");
    apiTranslate.mockResolvedValueOnce({ trText: "", isSame: false });

    await createTranslator().handleTranslate({ isBtnTrigger: true });

    expect(getNotice()).toBeNull();
  });
});

// 下面寫回譯文的流程中間有幾段 sleep，用真的計時器直接等它跑完
describe("InputTranslator writing back into an editor", () => {
  const restore = [];

  // 換掉 jsdom 沒有的瀏覽器 API；測試結束後還原
  const stub = (target, key, value) => {
    const had = Object.prototype.hasOwnProperty.call(target, key);
    const previous = target[key];
    restore.push(() => {
      if (had) target[key] = previous;
      else delete target[key];
    });
    target[key] = value;
  };

  /**
   * 模擬的富文本編輯器：每一行排成一個 <p>，innerText 段落之間是空行（和瀏覽器一樣）。
   * onPaste 決定編輯器怎麼處理合成的貼上；insertText 在全選時取代內容，選取收合時接在最後面。
   */
  const createEditor = ({
    initial = "hello\nworld",
    onPaste,
    onInsert = (text) => text,
  } = {}) => {
    const editor = document.createElement("div");
    editor.setAttribute("contenteditable", "true");
    const setLines = (text) => {
      editor.replaceChildren(
        ...text.split("\n").map((line) => {
          const p = document.createElement("p");
          p.textContent = line;
          return p;
        })
      );
    };
    setLines(initial);
    Object.defineProperty(editor, "innerText", {
      configurable: true,
      get: () =>
        Array.from(editor.children)
          .map((p) => p.textContent)
          .join("\n\n"),
    });
    document.body.appendChild(editor);
    editor.focus();

    const state = { allSelected: false, commands: [] };
    const lines = () => Array.from(editor.children).map((p) => p.textContent);

    stub(document, "execCommand", (command, _, value) => {
      state.commands.push(command);
      if (command === "selectAll") {
        state.allSelected = true;
        return true;
      }
      if (command === "insertText") {
        const inserted = onInsert(value);
        setLines(
          state.allSelected ? inserted : [...lines(), inserted].join("\n")
        );
        state.allSelected = false;
        return true;
      }
      return false;
    });

    if (onPaste) {
      editor.addEventListener("paste", (event) => {
        event.preventDefault();
        setLines(onPaste(event.clipboardData.getData("text/plain")));
        // 貼上後游標停在新內容最後面，選取收合
        state.allSelected = false;
      });
    }

    return { editor, state, lines };
  };

  beforeEach(() => {
    jest.useRealTimers();
    jest.clearAllMocks();
    document.body.innerHTML = "";

    // jsdom 沒有 DataTransfer 與 ClipboardEvent，換成最小的替身
    stub(
      global,
      "DataTransfer",
      class {
        #data = new Map();
        setData(type, value) {
          this.#data.set(type, value);
        }
        getData(type) {
          return this.#data.get(type) ?? "";
        }
      }
    );
    stub(
      global,
      "ClipboardEvent",
      class extends Event {
        constructor(type, init = {}) {
          super(type, init);
          this.clipboardData = init.clipboardData;
        }
      }
    );
  });

  afterEach(() => {
    while (restore.length) restore.pop()();
  });

  test("a multi-line translation the editor accepted as paragraphs is written once", async () => {
    const { state, lines } = createEditor({ onPaste: (text) => text });
    apiTranslate.mockResolvedValueOnce({
      trText: "第一行\n第二行",
      isSame: false,
    });

    await createTranslator().handleTranslate({ isBtnTrigger: true });

    expect(lines()).toEqual(["第一行", "第二行"]);
    expect(state.commands).not.toContain("insertText");
    expect(getNotice()).toBeNull();
  });

  test("an editor that rewrites the paste: selects everything again so the fallback replaces instead of appending", async () => {
    // 例如自動在每一行前面加編號，內容變了卻對不上譯文
    const { state, lines } = createEditor({
      onPaste: (text) =>
        text
          .split("\n")
          .map((line, index) => `${index + 1}. ${line}`)
          .join("\n"),
    });
    apiTranslate.mockResolvedValueOnce({
      trText: "第一行\n第二行",
      isSame: false,
    });

    await createTranslator().handleTranslate({ isBtnTrigger: true });

    expect(state.commands).toEqual(["selectAll", "selectAll", "insertText"]);
    expect(lines()).toEqual(["第一行", "第二行"]);
  });

  test("an editor that ignores the synthetic paste keeps the original selection", async () => {
    const { state, lines } = createEditor();
    apiTranslate.mockResolvedValueOnce({ trText: "你好", isSame: false });

    await createTranslator().handleTranslate({ isBtnTrigger: true });

    expect(state.commands).toEqual(["selectAll", "insertText"]);
    expect(lines()).toEqual(["你好"]);
  });

  test("an editor that takes nothing: explains that the translation could not be written", async () => {
    const { lines } = createEditor();
    // 這個編輯器連 insertText 也不收
    document.execCommand = () => false;
    apiTranslate.mockResolvedValueOnce({ trText: "你好", isSame: false });

    await createTranslator().handleTranslate({ isBtnTrigger: true });

    expect(lines()).toEqual(["hello", "world"]);
    expect(getNotice().textContent).toBe(
      "譯文寫不進這個輸入框，請改用選取文字翻譯。"
    );
  });

  test("an editor that keeps the translation but restyles it (curly quotes): no write-failed notice", async () => {
    // 檢查對不上，但譯文其實已經在框裡，不能說寫不進去
    const curly = (text) => text.replace(/"/g, "\u201d");
    const { lines } = createEditor({ onPaste: curly, onInsert: curly });
    apiTranslate.mockResolvedValueOnce({
      trText: '他說 "你好"',
      isSame: false,
    });

    await createTranslator().handleTranslate({ isBtnTrigger: true });

    expect(lines()).toEqual(["他說 \u201d你好\u201d"]);
    expect(getNotice()).toBeNull();
  });

  test("a textarea in an XHTML chapter (lower-case nodeName) still gets the translation", async () => {
    const input = document.createElement("textarea");
    Object.defineProperty(input, "nodeName", { value: "textarea" });
    input.value = "hello";
    document.body.appendChild(input);
    input.focus();
    // insertText 不可用時改用原生 value setter 寫回
    stub(document, "execCommand", () => false);
    apiTranslate.mockResolvedValueOnce({ trText: "你好", isSame: false });

    await createTranslator().handleTranslate({ isBtnTrigger: true });

    expect(input.value).toBe("你好");
    expect(getNotice()).toBeNull();
  });
});
