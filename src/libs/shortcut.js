import { isSameSet } from "./utils";
import { isTrustedEvent } from "./trustedEvent";

// 按著快捷鍵時算「在做別的事」的滑鼠／觸控／滾輪事件（見 shortcutRegister）。
// 只觀察、不取消預設動作：passive 讓滾輪捲動不必等這個監聽器
const POINTER_EVENT_TYPES = ["pointerdown", "mousedown", "wheel"];
const POINTER_LISTENER_OPTIONS = { capture: true, passive: true };
// 兩次滾輪事件相隔不到這麼久，算同一陣捲動：觸控板放手之後的慣性捲動、還在轉的滾輪，
// 事件是一格畫面一個連著來的，中間不會停這麼久
const WHEEL_STREAM_GAP_MS = 150;

/**
 * 键盘快捷键状态监听器。
 * 跟踪当前页面上按下并保持的所有物理按键，支持高精度组合键状态监听。
 * @param {(pressedKeys: Set<string>, event: KeyboardEvent) => void} onKeyDown - 任意物理键按下（非重复）时的回调
 * @param {(pressedKeys: Set<string>, event: KeyboardEvent) => void} onKeyUp - 任意物理键松开时的回调
 * @param {EventTarget} target - 事件监听的目标 DOM 节点，默认为 window
 * @param {Object} [hooks]
 * @param {(pressedKeys: Set<string>, event: Event) => void} [hooks.onPointer] - 按著鍵的時候按下滑鼠／觸控、或滾動滾輪
 * @param {() => void} [hooks.onReset] - 按鍵狀態被整個清掉（視窗失焦、開了右鍵選單）
 * @returns {() => void} - 用于注销事件监听和清空内存状态的清理函数
 *
 * 🔒 只認使用者真實的按鍵（isTrusted）：網頁能 dispatchEvent 造出 keydown／keyup，
 * 不擋的話任何網頁都能「按」滑鼠懸停翻譯的 Ctrl、輸入框翻譯的 Alt+I，
 * 拿使用者的金鑰翻譯網頁指定的段落或輸入框，再從 DOM 讀走譯文。
 * 偽造的按鍵也不會記進 pressedKeys，混不進真實的組合鍵。
 * 滑鼠、滾輪、右鍵選單也只認真實的：否則網頁能用偽造的事件讓使用者的快捷鍵失靈。
 */
export const shortcutListener = (
  onKeyDown = () => {},
  onKeyUp = () => {},
  target = window,
  { onPointer = () => {}, onReset = () => {} } = {}
) => {
  const pressedKeys = new Set(); // 用于缓存当前所有正被按下的按键 (e.code)
  let lastWheelAt = -Infinity; // 上一次真實滾輪事件的時間
  let isWheelCarriedOver = false; // 按下第一個鍵的時候，頁面是不是還在捲（見 handlePointer）

  const handleKeyDown = (e) => {
    // 忽略网页伪造的按键，以及没有物理按键 code 的异常事件
    if (!isTrustedEvent(e) || !e.code) {
      return;
    }

    // 屏蔽操作系统级别的 keydown 自动连续重复触发机制
    if (pressedKeys.has(e.code)) return;
    if (pressedKeys.size === 0) {
      isWheelCarriedOver = Date.now() - lastWheelAt < WHEEL_STREAM_GAP_MS;
    }
    pressedKeys.add(e.code);
    onKeyDown(new Set(pressedKeys), e);
  };

  const handleKeyUp = (e) => {
    if (!isTrustedEvent(e) || !e.code) {
      return;
    }

    // REVIEW: 必须在将 key 从 pressedKeys 移除前先触发 onKeyUp，
    // 以便在回调执行时，pressedKeys 内部依然能保持松开瞬间的完整多键组合状态。
    onKeyUp(new Set(pressedKeys), e);
    pressedKeys.delete(e.code);
  };

  // REVIEW: 极具鲁棒性的设计。当窗口失焦时，浏览器可能无法捕获到后续的 keyup 事件，
  // 导致某些按键状态被永久卡死在 pressedKeys 中。通过监听 blur 及时清除可完美规避该 Bug。
  const handleBlur = () => {
    pressedKeys.clear();
    onReset();
  };

  // 按著鍵的時候按下滑鼠、觸控或滾動滾輪。沒有按著任何鍵時，點擊什麼都不做，滾輪只記下時間
  const handlePointer = (e) => {
    const isWheel = e.type === "wheel";
    if ((pressedKeys.size === 0 && !isWheel) || !isTrustedEvent(e)) return;

    if (isWheel) {
      // 按鍵之前就開始、還沒停下來的那一陣捲動不算：用觸控板捲完頁面，畫面還在滑的時候按一下快捷鍵，
      // 慣性捲動的滾輪事件會落在按著鍵的這段時間裡，算進去的話這一下就被吃掉。
      // 那一陣停了之後再滾（按著 Ctrl 滾輪縮放）才算
      const now = Date.now();
      const isSameStream = now - lastWheelAt < WHEEL_STREAM_GAP_MS;
      lastWheelAt = now;
      if (isWheelCarriedOver && isSameStream) return;
      isWheelCarriedOver = false;
      if (pressedKeys.size === 0) return;
    }

    onPointer(new Set(pressedKeys), e);
  };

  // 右鍵選單打開之後，放開按鍵的 keyup 常常被選單收走（macOS 的 Ctrl+點擊就是右鍵），
  // 按鍵會一直卡在 pressedKeys 裡，下一次按快捷鍵就對不上。和失焦一樣整個清掉
  const handleContextMenu = (e) => {
    if (!isTrustedEvent(e)) return;
    pressedKeys.clear();
    onReset();
  };

  // 使用事件捕获机制 (true) 确保能优先拦截快捷键，而不受页面表单、动态组件阻止冒泡的影响
  target.addEventListener("keydown", handleKeyDown, true);
  target.addEventListener("keyup", handleKeyUp, true);
  window.addEventListener("blur", handleBlur);
  // pointerdown 與 mousedown 都聽：網頁在 pointerdown 呼叫 preventDefault() 的話，不會再有 mousedown
  POINTER_EVENT_TYPES.forEach((type) =>
    target.addEventListener(type, handlePointer, POINTER_LISTENER_OPTIONS)
  );
  target.addEventListener("contextmenu", handleContextMenu, true);

  return () => {
    target.removeEventListener("keydown", handleKeyDown, true);
    target.removeEventListener("keyup", handleKeyUp, true);
    window.removeEventListener("blur", handleBlur);
    POINTER_EVENT_TYPES.forEach((type) =>
      target.removeEventListener(type, handlePointer, POINTER_LISTENER_OPTIONS)
    );
    target.removeEventListener("contextmenu", handleContextMenu, true);
    pressedKeys.clear();
  };
};

/**
 * 注册特定的组合物理快捷键。
 * @param {string[]} targetKeys - 目标快捷键名称数组 (e.g. ['ControlLeft', 'KeyC'])
 * @param {() => void} fn - 快捷键匹配触发成功后的回调函数
 * @param {EventTarget} target - 监听目标，默认为 window
 * @returns {() => void} - 销毁注销函数
 */
export const shortcutRegister = (targetKeys = [], fn, target = window) => {
  if (targetKeys.length === 0) return () => {};

  const targetKeySet = new Set(targetKeys);
  let hasInterference = false; // 抗干扰标志，标识本次按键过程中是否混入了非目标按键

  const onKeyDown = (pressedKeys, event) => {
    // REVIEW: 若按下了任何不属于目标快捷键集合的其它干扰按键，则立刻将干扰状态置为 true，
    // 防止用户乱按一气或输入普通文本时误触发快捷动作。
    if (!targetKeySet.has(event.code)) {
      hasInterference = true;
    }
  };

  const onKeyUp = (pressedKeys, event) => {
    // 只有在按下组合完全一致，且中途没有任何其它按键干扰时才判定成功触发
    if (isSameSet(targetKeySet, pressedKeys) && !hasInterference) {
      fn();
    }
    // 当所有按键陆续松开到只剩最后一个按键时，重置抗干扰标志，准备下一轮按键判定
    if (pressedKeys.size === 1) {
      hasInterference = false;
    }
  };

  // 按著快捷鍵的時候點了滑鼠或滾了滾輪，是在操作瀏覽器，不是在按快捷鍵：
  // Ctrl+點擊開連結、macOS 的 Ctrl+點擊（右鍵）、Ctrl+滾輪縮放。和混進別的按鍵一樣，這一輪不觸發。
  // 以前只看鍵盤，放開 Ctrl 時滑鼠懸停翻譯就把游標下那一段拿去翻（或把已經翻好的譯文收掉）
  const onPointer = () => {
    hasInterference = true;
  };

  // 按鍵狀態被整個清掉（失焦、右鍵選單）之後不會再有「放開最後一個鍵」來重置，這裡一起重置，
  // 否則下一次乾乾淨淨地按快捷鍵會被吃掉一次
  const onReset = () => {
    hasInterference = false;
  };

  return shortcutListener(onKeyDown, onKeyUp, target, { onPointer, onReset });
};

/**
 * 高阶包装函数：为目标函数提供连击次数限制与连击超时重置功能。
 * @param {() => void} fn - 被包装的目标回调函数
 * @param {number} step - 需要连续触发的次数 (如双击为 2)
 * @param {number} timeout - 连击间隔的最大超时时间 (毫秒)
 * @returns {() => void} - 具备连击计数拦截能力的新函数
 */
const withStepCounter = (fn, step, timeout) => {
  let count = 0;
  let timer = null;

  return () => {
    // 每次点击都更新超时重置定时器
    timer && clearTimeout(timer);
    timer = setTimeout(() => {
      count = 0; // 超时未完成连击则重置计数为 0
    }, timeout);

    count++;
    if (count === step) {
      count = 0;
      clearTimeout(timer);
      fn(); // 达到连续触发阈值，执行真实业务回调
    }
  };
};

/**
 * 注册连击快捷键 (例如双击 Alt/Option 键)。
 * @param {string[]} targetKeys - 目标连击的按键组合数组 (通常为单个控制物理键如 ['AltLeft'])
 * @param {() => void} fn - 成功连击后的回调函数
 * @param {number} step - 连击的次数，默认 2 次
 * @param {number} timeout - 每次连击间许的最大超时，默认 500ms
 * @param {EventTarget} target - 监听目标对象
 * @returns {() => void} - 销毁注销函数
 */
export const stepShortcutRegister = (
  targetKeys = [],
  fn,
  step = 2,
  timeout = 500,
  target = window
) => {
  const steppedFn = withStepCounter(fn, step, timeout);
  return shortcutRegister(targetKeys, steppedFn, target);
};
