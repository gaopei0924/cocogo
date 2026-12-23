/**
 * @file revealSetting.js
 * @description 跳到某一格設定：打開收著它的區塊、捲到畫面中間、畫一圈外框讓人一眼看到。
 * 外框的樣式與「什麼時候要跳」在 SettingFocus.js。
 *
 * 各頁用四個標記配合（都是 data- 屬性，不影響外觀）：
 * - data-setting="代號"：沒有固定 name 的地方（整個區塊、快速鍵欄位、分頁鈕）
 * - data-setting-skip：裡面的欄位不算。每一條規則的表單都有同名的欄位，搜尋指的是全域規則那一份
 * - data-setting-gate：要先按它，後面的欄位才會畫出來（分頁、「更多」、收合時不保留內容的區塊）
 * - data-setting-unlock：表單要先按它才能改（規則表單的「編輯」）
 */

import { sleep } from "../../libs/utils";

// 加在標出來的那一格上；值是 "on"，淡出時換成 "leaving"
export const FOCUS_ATTRIBUTE = "data-setting-focus";
// 焦點暫時停在整格上的期間
export const LANDING_ATTRIBUTE = "data-setting-landing";

// 以下都是毫秒
const LOOK_EVERY = 50;
const LOOK_FOR = 1500; // 欄位最多等這麼久（剛換頁、規則還在讀）；還是沒有就停在那一頁
const PARENT_AFTER = 600; // 剛換頁時，等這麼久欄位還沒出現，才改標控制它的那一格
const SETTLE_FOR = 600; // 展開區塊、版面跳動最多等這麼久
const SCROLL_FOR = 1000; // 平滑捲動最多給這麼久，還沒到就直接跳過去
const VISIBLE_EVERY = 100;
const COVERED_FOR = 120000; // 被第一次使用的說明蓋住時，最多等這麼久
const MARK_FOR = 2200;
const FADE_FOR = 400;

const ACCORDION = ".MuiAccordion-root";
const ACCORDION_SUMMARY = ".MuiAccordionSummary-root";
// 一格設定的外框：開關連同旁邊的文字，輸入框與選單連同標籤與說明
const FIELD_FRAME = ".MuiFormControlLabel-root, .MuiFormControl-root";

const isClosed = (element) =>
  element.getAttribute("aria-expanded") === "false" ||
  element.getAttribute("aria-selected") === "false";

/** 代號對應的那個東西（代號一定是索引裡有的，才放得進選擇器） */
export const findTarget = (name, everyPage) => {
  const area = everyPage ? "header" : "main";
  const found = document.querySelectorAll(
    `${area} [data-setting="${name}"], ${area} [name="${name}"]`
  );
  return [...found].find((element) => !element.closest("[data-setting-skip]"));
};

/** 按一個還關著的入口，讓後面的欄位畫出來；回傳按了哪一個 */
export const openNextGate = () => {
  const gate = [...document.querySelectorAll("main [data-setting-gate]")].find(
    isClosed
  );
  gate?.click();
  return gate;
};

// 按了入口卻沒打開，跳出了對話框：換分頁會丟掉還沒儲存的規則，頁面正在問使用者（見 Rules.js）
const isAsking = (gate) =>
  isClosed(gate) && Boolean(document.querySelector('[role="dialog"]'));

/**
 * @param {Object} entry
 * @param {boolean} samePage
 * @param {() => boolean} isStopped
 * @param {(gate: Element) => Promise<boolean>} letThrough 按了入口之後等它打開；false 是使用者選了取消
 */
const lookForTarget = async (entry, samePage, isStopped, letThrough) => {
  const { name, parents = [], everyPage } = entry;
  // 已經在這一頁時沒有東西要等載入，打開該打開的還是沒有，就是現在的設定用不到它
  const parentAfter = samePage ? LOOK_EVERY * 4 : PARENT_AFTER;
  for (let waited = 0; waited <= LOOK_FOR; waited += LOOK_EVERY) {
    if (isStopped()) {
      return null;
    }
    const target = [name, ...(waited >= parentAfter ? parents : [])]
      .map((each) => findTarget(each, everyPage))
      .find(Boolean);
    if (target) {
      return target;
    }
    const gate = !everyPage && openNextGate();
    await sleep(LOOK_EVERY);
    if (gate && !(await letThrough(gate))) {
      return null;
    }
  }
  return null;
};

// 目標自己是分頁鈕就切過去；在收合的區塊裡就一層一層打開；表單鎖著就先解鎖，跳過去馬上能改。
// 回傳 false：分頁沒有切過去（使用者選了取消）
const openUp = async (target, letThrough) => {
  if (target.getAttribute("aria-selected") === "false") {
    target.click();
    await sleep(LOOK_EVERY);
    if (!(await letThrough(target))) {
      return false;
    }
  }
  for (
    let box = target.closest(ACCORDION);
    box;
    box = box.parentElement?.closest(ACCORDION)
  ) {
    const summary = box.querySelector(ACCORDION_SUMMARY);
    if (summary && isClosed(summary)) {
      summary.click();
    }
  }
  if (target.disabled) {
    target.closest("form")?.querySelector("[data-setting-unlock]")?.click();
  }
  return true;
};

/** 外框要框住哪裡：整格，連同標籤與說明 */
export const frameOf = (target) =>
  target.hasAttribute("data-setting")
    ? target
    : target.closest(FIELD_FRAME) || target;

// 裡裡外外每一層現在多高
const heightsAround = (frame) => {
  const heights = [];
  for (let box = frame; box; box = box.parentElement) {
    heights.push(box.scrollHeight);
  }
  return heights;
};

// 區塊展開時外面一直在變長，等它停下來再捲，不然捲不到畫面中間。
// 只看整頁不夠：「API 設定」寬螢幕時是右欄自己捲動，整頁的高度、那一格的位置都沒有變
const waitUntilSettled = async (frame) => {
  let last = "";
  for (let waited = 0; waited < SETTLE_FOR; waited += LOOK_EVERY) {
    const { top, height } = frame.getBoundingClientRect();
    const now = [
      Math.round(top + window.scrollY),
      Math.round(height),
      ...heightsAround(frame),
    ].join();
    if (height > 0 && now === last) {
      return;
    }
    last = now;
    await sleep(LOOK_EVERY);
  }
};

const prefersReducedMotion = () =>
  Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);

const scrollToFrame = (frame, smooth) => {
  const { height } = frame.getBoundingClientRect();
  frame.scrollIntoView?.({
    // 比半個畫面還高的區塊從開頭看起，標題才不會被捲到外面
    block: height > window.innerHeight / 2 ? "start" : "center",
    behavior: smooth && !prefersReducedMotion() ? "smooth" : "auto",
  });
};

// 在畫面上，而且沒有被別的東西（同意視窗、同步中的遮罩、還沒收起來的側欄）蓋住
const isVisible = (frame) => {
  if (typeof document.elementFromPoint !== "function") {
    return true;
  }
  const { left, width, top, bottom } = frame.getBoundingClientRect();
  const onTop = document.elementFromPoint(
    left + width / 2,
    (Math.max(top, 0) + Math.min(bottom, window.innerHeight)) / 2
  );
  return Boolean(onTop) && (frame.contains(onTop) || onTop.contains(frame));
};

const isOutsideViewport = (frame) => {
  const { top, bottom } = frame.getBoundingClientRect();
  return bottom <= 0 || top >= window.innerHeight;
};

// 看得到才開始算時間
const waitUntilVisible = async (frame, isStopped) => {
  let jumped = false;
  for (let waited = 0; waited < COVERED_FOR; waited += VISIBLE_EVERY) {
    if (isStopped() || !frame.isConnected) {
      return false;
    }
    if (isVisible(frame)) {
      return true;
    }
    if (!jumped && waited >= SCROLL_FOR && isOutsideViewport(frame)) {
      jumped = true;
      scrollToFrame(frame, false);
    }
    await sleep(VISIBLE_EVERY);
  }
  return false;
};

// 開始跳之後，使用者有沒有按過滑鼠或鍵盤
const watchUser = () => {
  const events = ["pointerdown", "keydown"];
  let acted = false;
  const note = () => {
    acted = true;
  };
  events.forEach((type) => document.addEventListener(type, note, true));
  return {
    hasActed: () => acted,
    forget: () => {
      acted = false;
    },
    stop: () =>
      events.forEach((type) => document.removeEventListener(type, note, true)),
  };
};

// 使用者已經在用別的東西：這一頁的欄位，或還在捲過去時又點了搜尋框再找一次。
// 只看焦點在哪裡不夠：問完「還沒儲存」之後，焦點會自己回到搜尋框，那不是使用者按的
const isBusyElsewhere = (user) => {
  const { activeElement, body } = document;
  return (
    Boolean(activeElement?.closest?.("main")) ||
    (user.hasActed() && Boolean(activeElement) && activeElement !== body)
  );
};

// 焦點放在整格上：按 Tab 就到裡面的欄位，螢幕閱讀器也會念出是哪一格。
// 不直接放進輸入框，不然滾輪、隨手按到的鍵就會改到值
const focusFrame = (frame) => {
  if (!frame.matches("button")) {
    frame.setAttribute("tabindex", "-1");
    frame.setAttribute(LANDING_ATTRIBUTE, "");
    frame.addEventListener(
      "blur",
      () => {
        frame.removeAttribute("tabindex");
        frame.removeAttribute(LANDING_ATTRIBUTE);
      },
      { once: true }
    );
  }
  frame.focus({ preventScroll: true });
};

let stopCurrent = () => {};

/** 不再找，並拿掉外框（換頁、又選了別的設定時呼叫） */
export const stopRevealing = () => stopCurrent();

/**
 * 跳到某一格並標出來，一次只標一格。找不到就什麼都不做，人就停在那一頁。
 *
 * @param {Object} entry settingsIndex.js 的項目（代號一定是索引裡有的，才放得進選擇器）
 * @param {{samePage?: boolean}} [options] 原本就在這一頁：用捲的過去，看得出往哪裡去；換頁則直接到位
 * @returns {Promise<void>} 外框淡出、或中途停止之後完成
 */
export const revealSetting = async (entry, { samePage = false } = {}) => {
  stopRevealing();
  let stopped = false;
  let frame = null;
  const user = watchUser();
  const isStopped = () => stopped;
  stopCurrent = () => {
    stopped = true;
    user.stop();
    frame?.removeAttribute(FOCUS_ATTRIBUTE);
  };

  // 頁面在問「還沒儲存」時等使用者決定，想多久都可以；那時按的是對話框，不算去用別的東西
  const letThrough = async (gate) => {
    if (!isAsking(gate)) {
      return true;
    }
    while (isAsking(gate) && !stopped) {
      await sleep(VISIBLE_EVERY);
    }
    user.forget();
    return !isClosed(gate);
  };

  const target = await lookForTarget(entry, samePage, isStopped, letThrough);
  if (!target || !(await openUp(target, letThrough))) {
    user.stop();
    return;
  }
  frame = frameOf(target);
  await waitUntilSettled(frame);
  if (stopped) {
    return;
  }
  frame.setAttribute(FOCUS_ATTRIBUTE, "on");
  scrollToFrame(frame, samePage);
  const visible = await waitUntilVisible(frame, isStopped);
  user.stop();
  if (visible) {
    if (!isBusyElsewhere(user)) {
      focusFrame(frame);
    }
    await sleep(MARK_FOR);
  }
  if (!stopped) {
    frame.setAttribute(FOCUS_ATTRIBUTE, "leaving");
    await sleep(FADE_FOR);
  }
  if (!stopped) {
    frame.removeAttribute(FOCUS_ATTRIBUTE);
  }
};
