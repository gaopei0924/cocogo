import { useCallback, useEffect, useRef, useState } from "react";
import { storage, onStorageKeyChanged } from "../libs/storage";
import { kissLog } from "../libs/log";
// 本檔會被打包進 content.js，經由 syncPolyfill 同步，不直接 import sync.js（會連同 webdav 打包）
import { syncDataPolyfill } from "../libs/syncPolyfill";
import { useDebouncedCallback } from "./DebouncedCallback";
import { isOptions } from "../libs/browser";

function isSameStorageValue(a, b) {
  if (Object.is(a, b)) return true;

  if (
    a &&
    b &&
    typeof a === "object" &&
    typeof b === "object" &&
    Array.isArray(a) === Array.isArray(b)
  ) {
    try {
      return JSON.stringify(a) === JSON.stringify(b);
    } catch (err) {
      return false;
    }
  }

  return false;
}

const isPlainObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const toJson = (value) => {
  try {
    return JSON.stringify(value);
  } catch (err) {
    return undefined;
  }
};

// 往下比對幾層：設定是「物件 → transApis 陣列 → 各個服務」，規則是「陣列 → 各條規則」，兩層就夠
const REUSE_DEPTH = 2;

/**
 * 接手別處寫入的新值時，內容沒變的部分沿用原本的物件引用。
 * 設定頁的表單用物件引用判斷「是不是換了一筆資料」（API 表單的 api、規則表單的 rule），
 * 引用一變就會把還沒儲存的修改重設；別處只改了不相干的欄位時不該影響它們。
 * @param {*} prev 目前的狀態
 * @param {*} next 儲存裡的新值
 * @param {number} [depth=0]
 * @returns {*} 內容完全相同時回傳 prev 本身
 */
function reuseUnchanged(prev, next, depth = 0) {
  if (isSameStorageValue(prev, next)) return prev;
  if (depth >= REUSE_DEPTH) return next;

  if (Array.isArray(prev) && Array.isArray(next)) {
    // 依內容找回原本的項目，不依位置：清單前面多一筆或少一筆時，後面每一筆的位置都會變
    const prevItems = new Map();
    prev.forEach((item) => {
      if (item !== null && typeof item === "object") {
        const json = toJson(item);
        if (json !== undefined && !prevItems.has(json)) {
          prevItems.set(json, item);
        }
      }
    });
    return next.map((item) =>
      item !== null && typeof item === "object"
        ? (prevItems.get(toJson(item)) ?? item)
        : item
    );
  }

  if (isPlainObject(prev) && isPlainObject(next)) {
    // 用 fromEntries 建立：鍵名剛好是 __proto__ 時也只是一般欄位
    return Object.fromEntries(
      Object.keys(next).map((name) => [
        name,
        reuseUnchanged(
          Object.prototype.hasOwnProperty.call(prev, name)
            ? prev[name]
            : undefined,
          next[name],
          depth + 1
        ),
      ])
    );
  }

  return next;
}

// hook 的狀態是 { value, stored }：值，連同「這個值是不是從儲存來的」。
// stored 為 true（載入、接手別處的寫入）：儲存裡本來就是它，寫盤 effect 不寫回、也不排程雲端同步。
// 來源跟著值一起放進 React 的狀態，每一次 render 的 effect 看到的就是那一次 render 自己的來源。
// 不能另外用一個 ref 記「最近一次從儲存來的值」：畫面 render 比較久時，effect 會晚一點才跑，
// 這段期間再收到一個儲存事件，ref 就被換成更新的值，前一個值的 effect 會把它當成自己改的寫回去
// 已經是同一個從儲存來的物件時沿用原本的狀態，不重新 render
const storedState = (prev, value) =>
  prev.stored && Object.is(value, prev.value) ? prev : { value, stored: true };

// 這個畫面自己改出來的值（save、update、雲端同步拿回來的值）：照常寫入與同步。
// 值沒有換（同一個物件）時沿用原本的狀態，和直接 setState 同一個值一樣不重新 render；
// 接手之後緊接著一次沒有變化的存檔，也就不會把接手的值寫回去
const localState = (prev, value) =>
  Object.is(value, prev.value) ? prev : { value, stored: false };

// 同一個儲存事件會送到同一個 frame 裡用同一個鍵的每個 hook（翻譯框、懸浮球、面板各有一份設定，
// 約 30 KB），只解析一次
let lastParsedChange = null;

/**
 * 解析儲存事件帶來的原始值（JSON 字串）。沒有值或解析失敗時回傳 null，與 storage.getObj 相同。
 * @param {string|undefined} raw
 * @returns {*}
 */
function parseChangedValue(raw) {
  if (raw === undefined || raw === null) return null;
  if (lastParsedChange && lastParsedChange.raw === raw) {
    return lastParsedChange.value;
  }

  let value = null;
  try {
    value = JSON.parse(raw);
  } catch (err) {
    kissLog("parse json in storage change err");
  }
  lastParsedChange = { raw, value };
  return value;
}

/**
 * 自定义 Storage 同步 Hook，用于在 React 组件生命周期中存取本地 Storage 状态
 *
 * 兩件事讓開了很久的畫面不會用舊資料蓋掉別處後來的修改（金鑰、模型、規則、收藏的單字）：
 * 1. 擴充功能裡，同一個鍵被別處寫入時（別的分頁、設定頁、背景頁、同一頁的另一個元件）會收到通知，
 *    把新值接手成目前的狀態。接手的值本來就在儲存裡，不寫回、也不排程雲端同步。
 *    判斷方式一律是「儲存裡的值和目前的狀態一不一樣」，不去猜事件是不是自己剛才那次寫入的回音：
 *    猜錯會讓畫面和儲存對不上。
 * 2. save / update 寫的是記憶體裡的整份資料，只適合設定頁（表單連續快速修改、要立刻反映在畫面上）。
 *    其他畫面用 saveFresh / updateFresh：先讀儲存裡最新的值、只改要改的部分再寫回，
 *    就算這個畫面漏接了通知（油猴腳本沒有通知；分頁被凍結）也不會把舊資料寫回去。
 * 不同分頁在同一瞬間改同一個鍵，仍然是後寫的贏。
 *
 * @param {string} key 用于在 Storage 中存取值的键
 * @param {*} defaultVal 默认值。建议在组件外定义为常量。
 * @param {string} [syncKey=""] 用于远端同步的可选键名
 * @returns {{
 * data: *,
 * save: (valueOrFn: any | ((prevData: any) => any)) => void,
 * update: (partialDataOrFn: object | ((prevData: object) => object)) => void,
 * saveFresh: (valueOrFn: any | ((storedData: any) => any)) => Promise<boolean>,
 * updateFresh: (partialDataOrFn: object | ((storedData: object) => object)) => Promise<boolean>,
 * remove: () => Promise<void>,
 * reload: () => Promise<void>,
 * isLoading: boolean
 * }}
 */
export function useStorage(key, defaultVal = null, syncKey = "") {
  const [isLoading, setIsLoading] = useState(true);
  // 剛從儲存讀到（或剛寫入的預設值）、以及從別處接手的值標成 stored（見 storedState），寫盤 effect
  // 不寫回、也不排程雲端同步：設定約 30 KB，每個 frame、Popup、設定頁載入時都會讀一次。
  // 存檔與 update() 的遷移都會產生新物件，照常寫入與同步
  const [state, setState] = useState(() => ({
    value: defaultVal,
    stored: false,
  }));
  const data = state.value;
  // 最新的狀態：儲存變動時拿它比對，不必每次資料一變就重新訂閱
  const dataRef = useRef(data);
  dataRef.current = data;
  const mountedRef = useRef(false);
  // 正在進行的「初次載入」與「自己的整份寫入」數量。這段期間收到的儲存事件帶的可能是
  // 比手上還舊的值（例如連續改兩次，第一次寫入的通知晚到），先不接手，把最後一個事件的原始值
  // 記在 deferredChangeRef（{ raw }），等都結束後再比對
  const busyCountRef = useRef(0);
  const deferredChangeRef = useRef(null);
  // 收到過幾次這個鍵的儲存事件：用來判斷「等待讀寫的這段期間有沒有別的變動進來」
  const changeSeqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  /**
   * 把儲存裡的值接手成目前的狀態（內容相同就什麼都不做）。
   * 接手的值標成 stored，寫盤 effect 不會寫回、也不會排程雲端同步。
   * 儲存裡沒有值時用預設值，同樣不寫入。
   */
  const adoptStored = useCallback(
    (storedVal) => {
      const current = dataRef.current;
      const isMissing = storedVal === undefined || storedVal === null;
      // remove() 之後狀態是 null、儲存裡也沒有值：維持 null，不換成預設值
      if (current === null && isMissing) return;

      const next = reuseUnchanged(current, isMissing ? defaultVal : storedVal);
      if (Object.is(next, current)) return;

      dataRef.current = next;
      setState((prev) => storedState(prev, next));
    },
    [defaultVal]
  );

  // 忙完之後補做的比對。最後收到的事件和目前的狀態一字不差（平常都是：那是自己寫入的通知）
  // 就沒事；否則直接讀儲存，不拿事件帶的值來用（那可能已經不是最新的）
  const recheckStored = useCallback(async () => {
    const deferred = deferredChangeRef.current;
    deferredChangeRef.current = null;
    if (
      typeof deferred?.raw === "string" &&
      deferred.raw === toJson(dataRef.current)
    ) {
      return;
    }
    try {
      let storedVal;
      // 讀取期間又有變動進來時，讀到的值和事件誰新誰舊無法確定，再讀一次
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const seq = changeSeqRef.current;
        storedVal = await storage.getObj(key);
        if (seq === changeSeqRef.current) break;
      }
      if (!mountedRef.current) return;
      if (busyCountRef.current > 0) {
        deferredChangeRef.current = deferredChangeRef.current ?? {};
        return;
      }
      adoptStored(storedVal);
    } catch (err) {
      kissLog(`storage recheck error for key: ${key}`, err);
    }
  }, [key, adoptStored]);

  // 經由 ref 呼叫，releaseBusy 才能保持同一個函式：它是載入與寫盤 effect 的相依，不能跟著預設值變動
  const recheckStoredRef = useRef(recheckStored);
  recheckStoredRef.current = recheckStored;
  const releaseBusy = useCallback(() => {
    busyCountRef.current -= 1;
    if (
      busyCountRef.current === 0 &&
      deferredChangeRef.current &&
      mountedRef.current
    ) {
      recheckStoredRef.current();
    }
  }, []);

  // 別處寫入這個鍵時接手新值（只有擴充功能有這個事件）
  useEffect(
    () =>
      onStorageKeyChanged(key, ({ newValue }) => {
        changeSeqRef.current += 1;
        if (busyCountRef.current > 0) {
          deferredChangeRef.current = { raw: newValue };
          return;
        }
        // 和目前的狀態一字不差（多半是自己剛寫入的那一份）：不必解析
        if (
          typeof newValue === "string" &&
          newValue === toJson(dataRef.current)
        ) {
          return;
        }
        adoptStored(parseChangedValue(newValue));
      }),
    [key, adoptStored]
  );

  // 首次挂载时从本地存储异步加载初始数据
  useEffect(() => {
    let isMounted = true;

    const loadInitialData = async () => {
      busyCountRef.current += 1;
      try {
        const storedVal = await storage.getObj(key);
        if (storedVal === undefined || storedVal === null) {
          // 如果存储中没有该值，写入初始默认值
          await storage.setObj(key, defaultVal);
          if (isMounted) {
            // 預設值剛寫進去了；這段期間使用者已經改過的話，維持他改的那一份
            setState((prev) =>
              Object.is(prev.value, defaultVal)
                ? storedState(prev, defaultVal)
                : prev
            );
          }
        } else if (isMounted) {
          dataRef.current = storedVal;
          setState((prev) => storedState(prev, storedVal));
        }
      } catch (err) {
        kissLog(`storage load error for key: ${key}`, err);
      } finally {
        if (isMounted) {
          setIsLoading(false);
        }
        releaseBusy();
      }
    };

    loadInitialData();

    return () => {
      isMounted = false;
    };
  }, [key, defaultVal, releaseBusy]);

  // 远端同步处理器
  const runSync = useCallback(async (keyToSync, valueToSync) => {
    try {
      const res = await syncDataPolyfill(keyToSync, valueToSync);
      if (res?.isNew) {
        setState((prev) => localState(prev, res.value));
      }
    } catch (error) {
      kissLog("Sync failed", keyToSync);
    }
  }, []);

  // 对远端同步逻辑进行防抖，防止高频触发写盘和网络请求
  const debouncedSync = useDebouncedCallback(runSync, 3000);

  // 数据发生改变时触发本地写盘及远端同步
  useEffect(() => {
    if (isLoading) {
      return;
    }

    const { value, stored } = state;
    if (value === null) {
      return;
    }

    // 從儲存來的值（剛載入、或從別處接手）：儲存裡本來就是它，不必再寫一次或同步。
    // 自己改過之後又換回原本載入的那個物件，是一次新的修改（stored 為 false），照常寫入
    if (stored) {
      return;
    }

    busyCountRef.current += 1;
    storage
      .setObj(key, value)
      .catch((err) => {
        kissLog(`storage save error for key: ${key}`, err);
      })
      .finally(releaseBusy);

    // 仅在配置后台页面中触发远端同步
    if (syncKey && isOptions()) {
      debouncedSync(syncKey, value);
    }
  }, [key, syncKey, isLoading, state, debouncedSync, releaseBusy]);

  /**
   * 全量替换状态值并自动触发写盘副作用
   * @param {any | ((prevData: any) => any)} valueOrFn 新的值或一个返回新值的函数。
   */
  const save = useCallback((valueOrFn) => {
    setState((prev) =>
      localState(
        prev,
        typeof valueOrFn === "function" ? valueOrFn(prev.value) : valueOrFn
      )
    );
  }, []);

  /**
   * 合并部分对象到当前状态（假设状态是一个对象）。
   * @param {object | ((prevData: object) => object)} partialDataOrFn 要合并的对象或一个返回该对象的函数。
   */
  const update = useCallback((partialDataOrFn) => {
    setState((prev) => {
      const prevData = prev.value;
      const partialData =
        typeof partialDataOrFn === "function"
          ? partialDataOrFn(prevData)
          : partialDataOrFn;
      // 确保 preData 是一个对象，避免展开 null 或 undefined
      const baseObj =
        typeof prevData === "object" && prevData !== null ? prevData : {};
      return localState(prev, { ...baseObj, ...partialData });
    });
  }, []);

  /**
   * 先讀儲存裡最新的值，算出新值寫回，再把結果接手成目前的狀態。
   * @param {(storedData: any) => any} updater 收到儲存裡的值（沒有時是預設值），回傳要存的新值
   * @returns {Promise<boolean>} 有沒有真的寫入（內容沒變、或讀寫失敗時是 false）
   */
  const writeFresh = useCallback(
    async (updater) => {
      const seq = changeSeqRef.current;
      try {
        const { value, changed } = await storage.updateObj(key, (storedVal) =>
          updater(storedVal ?? defaultVal)
        );
        if (mountedRef.current) {
          // 擴充功能裡這次寫入的通知多半已經到了、狀態也跟著換好；
          // 還沒有任何通知進來（油猴、網頁版沒有通知，或內容根本沒變）才自己接手
          if (seq === changeSeqRef.current) {
            adoptStored(value);
          }
          // 這是使用者的修改，和 save / update 一樣在設定頁排程雲端同步
          if (changed && syncKey && isOptions()) {
            debouncedSync(syncKey, value);
          }
        }
        return changed;
      } catch (err) {
        // 擴充功能重新載入後的舊分頁讀寫都會失敗：維持目前的狀態，不往外丟
        kissLog(`storage fresh save error for key: ${key}`, err);
        return false;
      }
    },
    [key, defaultVal, syncKey, adoptStored, debouncedSync]
  );

  /**
   * 以儲存裡最新的值為準，全量替換（給清單型資料用：收藏的單字）。
   * @param {any | ((storedData: any) => any)} valueOrFn 新的值，或由儲存裡的值算出新值的函式
   * @returns {Promise<boolean>} 有沒有真的寫入
   */
  const saveFresh = useCallback(
    (valueOrFn) =>
      writeFresh((storedData) =>
        typeof valueOrFn === "function" ? valueOrFn(storedData) : valueOrFn
      ),
    [writeFresh]
  );

  /**
   * 以儲存裡最新的值為準，合併部分欄位：只有傳進來的欄位會變，其他欄位維持儲存裡的值。
   * @param {object | ((storedData: object) => object)} partialDataOrFn 要合併的物件，或由儲存裡的值算出它的函式
   * @returns {Promise<boolean>} 有沒有真的寫入
   */
  const updateFresh = useCallback(
    (partialDataOrFn) =>
      writeFresh((storedData) => {
        const partialData =
          typeof partialDataOrFn === "function"
            ? partialDataOrFn(storedData)
            : partialDataOrFn;
        const baseObj =
          typeof storedData === "object" && storedData !== null
            ? storedData
            : {};
        return { ...baseObj, ...partialData };
      }),
    [writeFresh]
  );

  /**
   * 从 Storage 中删除该值，并将状态重置为 null。
   */
  const remove = useCallback(async () => {
    try {
      await storage.del(key);
      dataRef.current = null;
      setState((prev) => localState(prev, null));
    } catch (err) {
      kissLog(`storage remove error for key: ${key}`, err);
    }
  }, [key]);

  /**
   * 从 Storage 重新加载数据以覆盖当前状态。
   */
  const reload = useCallback(async () => {
    try {
      adoptStored(await storage.getObj(key));
    } catch (err) {
      kissLog(`storage reload error for key: ${key}`, err);
    }
  }, [key, adoptStored]);

  return {
    data,
    save,
    update,
    saveFresh,
    updateFresh,
    remove,
    reload,
    isLoading,
  };
}
