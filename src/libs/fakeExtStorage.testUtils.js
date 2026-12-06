/* eslint-env jest */
/**
 * 測試用：chrome.storage.local 的替身（含 onChanged），讓測試跑真正的 libs/storage.js。
 *
 * 行為照 Chrome：值是字串（setObj 寫入的是 JSON）；內容沒變的寫入不發事件；
 * 事件送給同一個擴充功能的每個畫面，包括寫入的那一個。
 *
 * 用法（jest.mock 的工廠裡不能參照外面的變數，所以在工廠裡 require）：
 *   jest.mock("webextension-polyfill", () =>
 *     require("../libs/fakeExtStorage.testUtils").fakeBrowser);
 *   jest.mock("../libs/client", () => ({ isExt: true, isGm: false }));
 */
const values = new Map();
const listeners = new Set();
let queuedEvents = [];
// 被測程式呼叫 local.set 的紀錄。不用 jest.fn：CRA 的 Jest 設定（resetMocks）會在每個測試前
// 把 jest.fn 的實作清掉
let setCalls = [];
let addListenerCalls = 0;

/**
 * 測試可以調整的開關，每個測試開始前用 resetFakeStorage() 還原。
 */
export const fakeControl = {
  // true：事件先排隊，呼叫 flushEvents() 才送出（模擬通知比寫入的回應晚到）
  holdEvents: false,
  // true：事件直接丟掉（模擬沒收到通知的畫面，例如被凍結的分頁）
  dropEvents: false,
  // 設成 Error：讀寫都失敗（模擬擴充功能重新載入後的舊分頁）
  failWith: null,
  // 設成函式：每次讀取前先等它回傳的 Promise（模擬讀取比較慢）
  beforeGet: null,
  // 設成函式：讀到值之後、交回去之前先等它（模擬讀取的回應晚到，這段期間別處又寫入了）
  afterGet: null,
  // 設成函式：每次寫入前先等它回傳的 Promise（模擬寫入比較慢）
  beforeSet: null,
  // 設成函式：寫進去之後、回應之前先等它（模擬寫入的回應晚到）
  afterSet: null,
  // 設成 Error：onChanged.addListener / removeListener 丟出這個錯（執行環境已失效）
  failAddListener: null,
  failRemoveListener: null,
};

const deliver = (changes) => {
  Array.from(listeners).forEach((listener) => listener(changes, "local"));
};

const emit = (changes) => {
  if (Object.keys(changes).length === 0 || fakeControl.dropEvents) return;
  if (fakeControl.holdEvents) {
    queuedEvents.push(changes);
    return;
  }
  deliver(changes);
};

const applySet = (items) => {
  const changes = {};
  Object.entries(items).forEach(([key, newValue]) => {
    const oldValue = values.get(key);
    if (oldValue === newValue) return;
    values.set(key, newValue);
    changes[key] =
      oldValue === undefined ? { newValue } : { oldValue, newValue };
  });
  emit(changes);
};

const applyRemove = (keys) => {
  const changes = {};
  [].concat(keys).forEach((key) => {
    if (!values.has(key)) return;
    changes[key] = { oldValue: values.get(key) };
    values.delete(key);
  });
  emit(changes);
};

const local = {
  async get(keys) {
    if (fakeControl.beforeGet) await fakeControl.beforeGet();
    if (fakeControl.failWith) throw fakeControl.failWith;
    const result = {};
    [].concat(keys).forEach((key) => {
      if (values.has(key)) result[key] = values.get(key);
    });
    if (fakeControl.afterGet) await fakeControl.afterGet();
    return result;
  },
  async set(items) {
    setCalls.push(items);
    if (fakeControl.beforeSet) await fakeControl.beforeSet();
    if (fakeControl.failWith) throw fakeControl.failWith;
    applySet(items);
    if (fakeControl.afterSet) await fakeControl.afterSet();
  },
  async remove(keys) {
    if (fakeControl.failWith) throw fakeControl.failWith;
    applyRemove(keys);
  },
};

const onChanged = {
  addListener(listener) {
    addListenerCalls += 1;
    if (fakeControl.failAddListener) throw fakeControl.failAddListener;
    listeners.add(listener);
  },
  removeListener(listener) {
    if (fakeControl.failRemoveListener) throw fakeControl.failRemoveListener;
    listeners.delete(listener);
  },
};

/** 交給 jest.mock("webextension-polyfill") 的替身 */
export const fakeBrowser = {
  runtime: { id: "fake-extension-id" },
  storage: { local, onChanged },
};

/** 清空儲存、監聽函式與開關（放在 beforeEach） */
export const resetFakeStorage = () => {
  values.clear();
  listeners.clear();
  queuedEvents = [];
  setCalls = [];
  addListenerCalls = 0;
  Object.assign(fakeControl, {
    holdEvents: false,
    dropEvents: false,
    failWith: null,
    beforeGet: null,
    afterGet: null,
    beforeSet: null,
    afterSet: null,
    failAddListener: null,
    failRemoveListener: null,
  });
};

/**
 * 送出排隊中的事件（holdEvents 為 true 時累積的），照寫入的順序。
 * @param {number} [count] 只送前幾個；不給就全部送出
 */
export const flushEvents = (count = queuedEvents.length) => {
  const events = queuedEvents.slice(0, count);
  queuedEvents = queuedEvents.slice(count);
  events.forEach(deliver);
};

/** 可以從外面放行的閘門，配合 fakeControl 的 before／after 開關使用 */
export const createGate = () => {
  let open;
  const promise = new Promise((resolve) => {
    open = resolve;
  });
  return { promise, open };
};

/** 目前有幾個 onChanged 監聽函式 */
export const listenerCount = () => listeners.size;

/** 被測程式呼叫過幾次 onChanged.addListener */
export const subscribeCount = () => addListenerCalls;

/** 直接對每個監聽函式送一個事件（測試別的儲存區、奇怪的事件內容） */
export const emitRaw = (changes, areaName) => {
  Array.from(listeners).forEach((listener) => listener(changes, areaName));
};

/** 讀出某個鍵目前存的物件（沒有時是 undefined） */
export const peekStored = (key) =>
  values.has(key) ? JSON.parse(values.get(key)) : undefined;

/** 不經過被測程式直接放進儲存，也不發事件（測試的起始資料） */
export const seedStored = (key, obj) => {
  values.set(key, JSON.stringify(obj));
};

/** 模擬別的畫面（另一個分頁、設定頁、背景頁）寫入：會發事件，但不算在 writesTo() 的紀錄裡 */
export const writeElsewhere = (key, obj) => {
  applySet({ [key]: JSON.stringify(obj) });
};

/** 模擬別的畫面寫進一段原始字串（例如壞掉、不是 JSON 的內容） */
export const writeRawElsewhere = (key, raw) => {
  applySet({ [key]: raw });
};

/** 模擬別的畫面刪掉某個鍵 */
export const removeElsewhere = (key) => {
  applyRemove(key);
};

/** 被測程式對某個鍵寫入過的物件，照順序 */
export const writesTo = (key) =>
  setCalls
    .filter((items) => Object.prototype.hasOwnProperty.call(items, key))
    .map((items) => JSON.parse(items[key]));
