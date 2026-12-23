/**
 * 跳到某一格設定：找到它、打開收著它的東西、捲過去、畫外框，約兩秒後拿掉。
 * 用最小的 DOM 測流程；真正的頁面上每一格都找得到，見 settingsIndex.pages.test.js。
 */
import {
  FOCUS_ATTRIBUTE,
  LANDING_ATTRIBUTE,
  revealSetting,
  stopRevealing,
} from "./revealSetting";

const scrollIntoView = jest.fn();
const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
const originalMatchMedia = window.matchMedia;
const originalElementFromPoint = document.elementFromPoint;

const render = (html) => {
  document.body.innerHTML = html;
};
const $ = (selector) => document.querySelector(selector);
const marked = () => [...document.querySelectorAll(`[${FOCUS_ATTRIBUTE}]`)];
const isMarked = (selector) => marked().includes($(selector));

const textField = (name, { id = name, attributes = "" } = {}) =>
  `<div id="${id}" class="MuiFormControl-root">
     <label>標籤</label><input name="${name}" ${attributes} /><p>說明</p>
   </div>`;

const accordion = (id, content) =>
  `<div class="MuiAccordion-root">
     <div id="${id}" class="MuiAccordionSummary-root" aria-expanded="false"></div>
     ${content}
   </div>`;

// 按了就切換開合，像 MUI 的 AccordionSummary 與「更多」
const makeToggle = (element, onOpen = () => {}) => {
  element.addEventListener("click", () => {
    const open = element.getAttribute("aria-expanded") !== "true";
    element.setAttribute("aria-expanded", String(open));
    if (open) {
      onOpen();
    }
  });
};

// 一步一步往前走，中間的 Promise 才有機會接著跑
const wait = async (ms) => {
  for (let passed = 0; passed < ms; passed += 50) {
    jest.advanceTimersByTime(50);
    for (let i = 0; i < 5; i += 1) {
      await Promise.resolve();
    }
  }
};

beforeEach(() => {
  jest.useFakeTimers();
  scrollIntoView.mockReset();
  HTMLElement.prototype.scrollIntoView = scrollIntoView;
  document.activeElement?.blur?.();
});

afterEach(() => {
  stopRevealing();
  jest.useRealTimers();
  HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
  window.matchMedia = originalMatchMedia;
  document.elementFromPoint = originalElementFromPoint;
  document.body.innerHTML = "";
});

describe("標出來", () => {
  test("框住整格（連同標籤與說明），約兩秒後淡出、拿掉", async () => {
    render(`<main>${textField("textSize")}${textField("other")}</main>`);
    revealSetting({ name: "textSize" });

    await wait(1000);
    expect(marked()).toEqual([$("#textSize")]);
    expect($("#textSize").getAttribute(FOCUS_ATTRIBUTE)).toBe("on");
    expect(scrollIntoView).toHaveBeenCalledTimes(1);

    await wait(2000);
    expect($("#textSize").getAttribute(FOCUS_ATTRIBUTE)).toBe("leaving");
    await wait(600);
    expect(marked()).toEqual([]);
  });

  test("焦點放在整格上：按 Tab 就到裡面的欄位，不會不小心改到值", async () => {
    render(`<main>${textField("textSize")}</main>`);
    revealSetting({ name: "textSize" });
    await wait(1000);

    const frame = $("#textSize");
    expect(document.activeElement).toBe(frame);
    expect(frame.getAttribute("tabindex")).toBe("-1");
    expect(frame.hasAttribute(LANDING_ATTRIBUTE)).toBe(true);

    $("input").focus();
    expect(frame.hasAttribute("tabindex")).toBe(false);
    expect(frame.hasAttribute(LANDING_ATTRIBUTE)).toBe(false);
  });

  test("使用者已經在操作這一頁的欄位時不搶焦點", async () => {
    render(`<main>${textField("textSize")}${textField("other")}</main>`);
    $("#other input").focus();
    revealSetting({ name: "textSize" });
    await wait(1000);

    expect(isMarked("#textSize")).toBe(true);
    expect(document.activeElement).toBe($("#other input"));
  });

  test.each([
    ["用滑鼠點", "pointerdown"],
    ["按「/」", "keydown"],
  ])(
    "還在捲過去時又%s搜尋框、再找一次：焦點留在搜尋框，字才不會打到一半不見",
    async (_how, type) => {
      render(
        `<header><input id="search" /></header>
         <main>${textField("textSize")}</main>`
      );
      let onTop = $("header"); // 還沒捲到，那個位置上是別的東西
      document.elementFromPoint = () => onTop;
      revealSetting({ name: "textSize" }, { samePage: true });
      await wait(800);
      $("#search").dispatchEvent(new Event(type, { bubbles: true }));
      $("#search").focus();

      onTop = $("#textSize");
      await wait(1000);
      expect(isMarked("#textSize")).toBe(true);
      expect(document.activeElement).toBe($("#search"));
    }
  );

  test("問完「還沒儲存」後焦點自己回到搜尋框：不是使用者按的，照樣移到那一格", async () => {
    render(
      `<header><input id="search" /></header>
       <main>${textField("textSize")}</main>`
    );
    $("#search").focus();
    revealSetting({ name: "textSize" });
    await wait(1000);

    expect(document.activeElement).toBe($("#textSize"));
  });

  test("開關框住旁邊的文字；固定錨點框住整個區塊", async () => {
    render(
      `<main>
         <label id="switch" class="MuiFormControlLabel-root">
           <input type="checkbox" name="enabled" /> 啟用
         </label>
         <section data-setting="shortcuts" id="section">${textField("a")}</section>
       </main>`
    );
    revealSetting({ name: "enabled" });
    await wait(1000);
    expect(marked()).toEqual([$("#switch")]);

    revealSetting({ name: "shortcuts" });
    await wait(1000);
    expect(marked()).toEqual([$("#section")]);
  });

  test("頁首的按鈕只在頁首找；別的欄位只在內容區找", async () => {
    render(
      `<header><button data-setting="darkMode"></button><input name="uiLang" /></header>
       <main>${textField("darkMode")}${textField("uiLang")}</main>`
    );
    revealSetting({ name: "darkMode", everyPage: true });
    await wait(1000);
    expect(marked()).toEqual([$("header button")]);
    expect(document.activeElement).toBe($("header button"));

    revealSetting({ name: "uiLang" });
    await wait(1000);
    expect(marked()).toEqual([$("#uiLang")]);
  });

  test("一次只標一格：又選了別的，前一格馬上拿掉", async () => {
    render(`<main>${textField("a")}${textField("b")}</main>`);
    revealSetting({ name: "a" });
    await wait(1000);
    revealSetting({ name: "b" });
    expect(marked()).toEqual([]);
    await wait(1000);
    expect(marked()).toEqual([$("#b")]);
  });

  test("同一格再選一次，會重新標滿兩秒", async () => {
    render(`<main>${textField("a")}</main>`);
    revealSetting({ name: "a" });
    await wait(2000);
    revealSetting({ name: "a" });
    await wait(2000);

    expect($("#a").getAttribute(FOCUS_ATTRIBUTE)).toBe("on");
  });

  test("換頁時停下來：外框拿掉，之後也不會再出現", async () => {
    render(`<main>${textField("a")}</main>`);
    revealSetting({ name: "a" });
    await wait(1000);
    stopRevealing();
    expect(marked()).toEqual([]);

    revealSetting({ name: "a" });
    stopRevealing();
    await wait(4000);
    expect(marked()).toEqual([]);
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
  });
});

describe("找那一格", () => {
  test("剛換頁還沒畫出來時會等它", async () => {
    render("<main></main>");
    revealSetting({ name: "late" });
    await wait(800);
    $("main").innerHTML = textField("late");
    await wait(1000);

    expect(isMarked("#late")).toBe(true);
  });

  test("等了約一秒半還是沒有就放棄，停在那一頁", async () => {
    render("<main></main>");
    revealSetting({ name: "never" });
    await wait(2000);
    $("main").innerHTML = textField("never");
    await wait(2000);

    expect(marked()).toEqual([]);
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  test("別的表單也有同名的欄位時不標那一份，先打開真正要標的", async () => {
    render(
      `<main>
         <button id="tab" data-setting-gate aria-selected="false"></button>
         <form id="panel" data-setting-skip>${textField("transOnly", { id: "personal" })}</form>
       </main>`
    );
    $("#tab").addEventListener("click", () => {
      $("#tab").setAttribute("aria-selected", "true");
      $("#panel").outerHTML =
        `<form>${textField("transOnly", { id: "global" })}</form>`;
    });
    revealSetting({ name: "transOnly" }, { samePage: true });
    await wait(1000);

    expect(marked()).toEqual([$("#global")]);
  });

  test("現在的設定用不到它時，改標控制它的那一格", async () => {
    render(`<main>${textField("segSlug")}</main>`);
    revealSetting({ name: "segPromptSlug", parents: ["segSlug"] });
    await wait(400);
    expect(marked()).toEqual([]); // 剛換頁，先等它
    await wait(1200);
    expect(marked()).toEqual([$("#segSlug")]);

    // 原本就在這一頁：沒有東西要等，早一點標
    revealSetting(
      { name: "segPromptSlug", parents: ["segSlug"] },
      { samePage: true }
    );
    await wait(900);
    expect(marked()).toEqual([$("#segSlug")]);
  });

  test("控制它的那一格也不在時，改標再外面的：沒有串流的服務標服務清單", async () => {
    const pick = async () => {
      revealSetting(
        { name: "streamRenderMode", parents: ["useStream", "apiList"] },
        { samePage: true }
      );
      await wait(900);
    };
    const list = `<ul id="list" data-setting="apiList"></ul>`;
    render(`<main>${list}</main>`);
    await pick();
    expect(marked()).toEqual([$("#list")]);

    // 兩個都在時標近的那一個
    render(`<main>${list}${textField("useStream")}</main>`);
    await pick();
    expect(marked()).toEqual([$("#useStream")]);
  });
});

describe("打開收著它的東西", () => {
  test("在收合的區塊裡：一層一層打開，原本開著的不會被關掉", async () => {
    render(
      `<main>${accordion("outer", accordion("inner", textField("cacheDays")))}</main>`
    );
    makeToggle($("#outer"));
    makeToggle($("#inner"));
    $("#outer").click();
    revealSetting({ name: "cacheDays" });
    await wait(1000);

    expect($("#outer").getAttribute("aria-expanded")).toBe("true");
    expect($("#inner").getAttribute("aria-expanded")).toBe("true");
    expect(isMarked("#cacheDays")).toBe(true);
  });

  test("要先按入口才會畫出來的欄位：照順序打開每一個入口", async () => {
    render(
      `<main>
         <button id="tab" data-setting-gate aria-selected="false"></button>
         <div id="panel"></div>
       </main>`
    );
    $("#tab").addEventListener("click", () => {
      $("#tab").setAttribute("aria-selected", "true");
      $("#panel").innerHTML =
        `<button id="more" data-setting-gate aria-expanded="false"></button>`;
      makeToggle($("#more"), () =>
        $("#panel").insertAdjacentHTML("beforeend", textField("terms"))
      );
    });
    revealSetting({ name: "terms" });
    await wait(1000);

    expect($("#more").getAttribute("aria-expanded")).toBe("true");
    expect(isMarked("#terms")).toBe(true);
  });

  test("要標的就是分頁鈕：切過去", async () => {
    render(
      `<main><button data-setting="personalRules" aria-selected="false"></button></main>`
    );
    const clicked = jest.fn();
    $("button").addEventListener("click", clicked);
    revealSetting({ name: "personalRules" });
    await wait(1000);

    expect(clicked).toHaveBeenCalledTimes(1);
  });

  test("表單鎖著時按「編輯」解鎖；沒鎖就不碰", async () => {
    render(
      `<main>
         <form>
           ${textField("toLang", { attributes: "disabled" })}
           <button type="button" data-setting-unlock></button>
         </form>
         <form>
           ${textField("fromLang")}
           <button type="button" data-setting-unlock></button>
         </form>
       </main>`
    );
    const [locked, unlocked] = [
      ...document.querySelectorAll("[data-setting-unlock]"),
    ];
    const clicks = [];
    locked.addEventListener("click", () => clicks.push("locked"));
    unlocked.addEventListener("click", () => clicks.push("unlocked"));

    revealSetting({ name: "toLang" });
    await wait(1000);
    revealSetting({ name: "fromLang" });
    await wait(1000);

    expect(clicks).toEqual(["locked"]);
  });
});

// 規則改到一半時，按分頁會先問「有尚未儲存的變更」（見 Rules.js）
describe("按入口時頁面先問使用者", () => {
  const dialog = () => $('[role="dialog"]');
  let asked;

  // 按了不會馬上打開，先跳出對話框
  const askFirst = (tab) => {
    asked = 0;
    tab.addEventListener("click", () => {
      asked += 1;
      document.body.insertAdjacentHTML(
        "beforeend",
        '<div role="dialog"></div>'
      );
    });
  };
  // 使用者按了對話框裡的按鈕：對話框關掉，焦點自己回到搜尋框
  const answer = (onAnswer = () => {}) => {
    dialog().dispatchEvent(new Event("pointerdown", { bubbles: true }));
    onAnswer();
    dialog().remove();
    $("#search").focus();
  };

  // 從搜尋框選了一筆，頁面上的兩個分頁都會先問
  const pick = (name) => {
    render(
      `<header><input id="search" /></header>
       <main>
         <button id="tab" data-setting-gate aria-selected="false"></button>
         <button id="other" data-setting="personalRules" aria-selected="false"></button>
         <div id="panel"></div>
       </main>`
    );
    askFirst($("#tab"));
    askFirst($("#other"));
    $("#search").focus();
    revealSetting({ name }, { samePage: true });
  };

  test("想多久都等，只問一次；換過去之後接著標出那一格", async () => {
    pick("terms");
    await wait(10000);
    expect(asked).toBe(1);
    expect(marked()).toEqual([]);

    answer(() => {
      $("#tab").setAttribute("aria-selected", "true");
      $("#panel").innerHTML = textField("terms");
    });
    await wait(1000);
    expect(asked).toBe(1);
    expect(marked()).toEqual([$("#terms")]);
    expect(document.activeElement).toBe($("#terms"));
  });

  test("選了取消：停在原地，不再按、什麼都不標", async () => {
    pick("terms");
    await wait(500);
    answer();
    await wait(4000);

    expect(asked).toBe(1);
    expect(marked()).toEqual([]);
    expect(scrollIntoView).not.toHaveBeenCalled();
    expect(document.activeElement).toBe($("#search"));
  });

  test("要標的就是分頁鈕時也一樣：選了取消就不標", async () => {
    pick("personalRules");
    await wait(500);
    expect(asked).toBe(1);
    expect(marked()).toEqual([]);

    answer();
    await wait(4000);
    expect(asked).toBe(1);
    expect(marked()).toEqual([]);
  });
});

describe("捲過去", () => {
  const setHeight = (selector, height) => {
    $(selector).getBoundingClientRect = () => ({
      top: 0,
      bottom: height,
      left: 0,
      width: 100,
      height,
    });
  };

  test("換頁直接到位；原本就在這一頁用平滑捲動，看得出往哪裡去", async () => {
    render(`<main>${textField("a")}</main>`);
    revealSetting({ name: "a" });
    await wait(1000);
    revealSetting({ name: "a" }, { samePage: true });
    await wait(1000);

    expect(scrollIntoView.mock.calls).toEqual([
      [{ block: "center", behavior: "auto" }],
      [{ block: "center", behavior: "smooth" }],
    ]);
  });

  test("系統設定減少動態效果時不用平滑捲動", async () => {
    window.matchMedia = () => ({ matches: true });
    render(`<main>${textField("a")}</main>`);
    revealSetting({ name: "a" }, { samePage: true });
    await wait(1000);

    expect(scrollIntoView).toHaveBeenCalledWith({
      block: "center",
      behavior: "auto",
    });
  });

  // 「API 設定」寬螢幕時是右欄自己捲動：「進階」還在展開時，整頁的高度、那一格的位置都沒有變
  test("在自己捲動的欄位裡展開區塊：等它展開完才捲，不然那一格會被推到畫面外", async () => {
    render(
      `<main>
         <div id="column">${accordion("advanced", textField("customBody"))}</div>
       </main>`
    );
    makeToggle($("#advanced"), () => {
      const opened = Date.now();
      Object.defineProperty($("#column"), "scrollHeight", {
        get: () => 900 + Math.min(Date.now() - opened, 350),
      });
    });
    setHeight("#customBody", 60);
    revealSetting({ name: "customBody" });
    await wait(300);
    expect(scrollIntoView).not.toHaveBeenCalled();

    await wait(300);
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(isMarked("#customBody")).toBe(true);
  });

  test("比半個畫面高的區塊從開頭看起", async () => {
    render(`<main>${textField("a")}</main>`);
    setHeight("#a", window.innerHeight);
    revealSetting({ name: "a" });
    await wait(300);

    expect(scrollIntoView).toHaveBeenCalledWith({
      block: "start",
      behavior: "auto",
    });
  });

  test("被第一次使用的說明蓋住時，等看得到了才開始算兩秒", async () => {
    render(`<main>${textField("a")}</main><div role="dialog"></div>`);
    setHeight("#a", 60);
    let onTop = $('[role="dialog"]');
    document.elementFromPoint = () => onTop;
    revealSetting({ name: "a" });
    await wait(10000);
    expect($("#a").getAttribute(FOCUS_ATTRIBUTE)).toBe("on");
    expect(document.activeElement).toBe(document.body);

    // 按了說明裡的按鈕，說明關掉
    onTop.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    onTop = $("#a input");
    await wait(1500);
    expect($("#a").getAttribute(FOCUS_ATTRIBUTE)).toBe("on");
    expect(document.activeElement).toBe($("#a"));
    await wait(1500);
    expect(marked()).toEqual([]);
  });
});
