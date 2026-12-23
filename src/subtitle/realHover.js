import { isTrustedEvent } from "../libs/trustedEvent";

// 手指和觸控筆碰到就算：按著不動時沒有「移動」，等下去就查不了字
const DIRECT_POINTERS = new Set(["touch", "pen"]);

// 本來就停在上面的滑鼠，要動超過這麼遠才算：手還放在滑鼠上、碰到桌子時，滑鼠會自己動個一兩 px
const REST_TOLERANCE_PX = 8;

// 滑鼠停著沒動：從哪個元素上、什麼時候開始，停在哪裡（下一次移動才知道）。使用者正在用滑鼠時是 null。
// 滑鼠只有一隻，字幕、清單和裡面的每個單字一起看：手抖剛好滑到旁邊的字也不算
let resting = null;

const markResting = (element, since) => {
  // 最外面那一層說了算：裡面換了一個字，滑鼠一樣是停著。被拿掉的元素不會收到「離開」，不算數
  if (resting?.element !== element && resting?.element.isConnected) return;
  resting = { element, since, point: null };
};

// 同一個移動事件會先後經過單字、整句、外框，只判斷一次
const verdicts = new WeakMap();

/**
 * 滑鼠動了：是使用者真的在用，還是停著的滑鼠被碰了一下。
 *
 * @param {Event} event
 * @returns {{isReal: boolean, wasResting: boolean}} wasResting：不是從外面移進來的，本來就停在上面
 */
const judgeMove = (event) => {
  if (verdicts.has(event)) return verdicts.get(event);

  // 真的移進來時，「進來」和「移動」是同一次輸入，時間一樣（在 Chrome 量過）
  const wasResting = resting !== null && resting.since !== event.timeStamp;
  let isReal = true;
  if (wasResting) {
    const { clientX, clientY, movementX = 0, movementY = 0 } = event;
    resting.point ??= { x: clientX - movementX, y: clientY - movementY };
    const { x, y } = resting.point;
    isReal = Math.hypot(clientX - x, clientY - y) > REST_TOLERANCE_PX;
  }
  if (isReal) resting = null;
  const verdict = { isReal, wasResting };
  verdicts.set(event, verdict);
  return verdict;
};

/**
 * 滑鼠真的移到一個元素上，才算停在上面。
 *
 * 字幕和清單會自己移動：換了一句、控制列出現或收起、清單跟著播放捲動。它們跑到沒有動的滑鼠底下時，
 * 瀏覽器一樣會送出「滑鼠進來」（isTrusted 也是 true，isTrustedEvent 擋不掉）。以前就這樣被當成
 * 使用者移過來：影片自己停住、自己查字、清單不再跟著播放走。
 *
 * 分得出來的地方：滑鼠真的移進來時，「進來」後面在同一次移動裡馬上有「移動」；東西自己跑過來時沒有
 * （在 Chrome 量過）。所以真的移過來的一樣馬上有反應，自己跑過來的等使用者移動滑鼠；
 * 只動一兩 px 也不算（REST_TOLERANCE_PX）。監聽都掛在元素上，元素拿掉就跟著沒了，
 * 不用在整個網頁上記滑鼠的位置。
 *
 * @param {HTMLElement} element
 * @param {object} options
 * @param {Function} options.onEnter 停到上面了；第二個參數的 wasResting 表示滑鼠本來就在上面，不是移進來的
 * @param {Function} options.onLeave 離開了；進來以後一直沒算的也會通知
 * @param {string} [options.type="pointer"] 聽 pointer 事件，或 "mouse" 事件
 * @returns {{isOver: boolean, rest: Function, stop: Function}} isOver：滑鼠現在在不在上面，沒算的也是；
 *   rest：還在上面的先不算，移動滑鼠才又算；stop：不再監聽
 */
export function watchRealHover(
  element,
  { onEnter, onLeave, type = "pointer" }
) {
  let isOver = false;

  const handleMove = (event) => {
    if (!isTrustedEvent(event)) return; // 網頁腳本派送的，不是使用者動了滑鼠
    const { isReal, wasResting } = judgeMove(event);
    if (!isReal) return;
    stopWaiting();
    onEnter(event, { wasResting });
  };
  const waitForMove = (since) => {
    markResting(element, since);
    element.addEventListener(`${type}move`, handleMove);
  };
  const stopWaiting = () =>
    element.removeEventListener(`${type}move`, handleMove);

  const handleEnter = (event) => {
    isOver = true;
    if (DIRECT_POINTERS.has(event.pointerType)) {
      onEnter(event, { wasResting: false });
    } else waitForMove(event.timeStamp);
  };
  const handleLeave = (event) => {
    isOver = false;
    stopWaiting();
    if (resting?.element === element) resting = null;
    onLeave(event);
  };

  element.addEventListener(`${type}enter`, handleEnter);
  element.addEventListener(`${type}leave`, handleLeave);

  return {
    get isOver() {
      return isOver;
    },
    rest() {
      if (isOver) waitForMove(performance.now());
    },
    stop() {
      stopWaiting();
      element.removeEventListener(`${type}enter`, handleEnter);
      element.removeEventListener(`${type}leave`, handleLeave);
    },
  };
}
