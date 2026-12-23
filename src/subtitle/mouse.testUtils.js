/**
 * 測試用的滑鼠。事件的順序、時間和座標照 Chrome 量過的：滑鼠真的移進一個元素時，「進來」和「移動」是同一次輸入，
 * 時間一樣；元素自己跑到沒有動的滑鼠底下時只有「進來」。「進來」「離開」不會往外傳，其他的會。
 *
 * jsdom 無法把事件設成 isTrusted：帶 mockTrusted 標記的視為真的滑鼠，要由測試檔自己換掉 libs/trustedEvent。
 */
let time = 0;
let clientX = 0;

export const sendMouse = (element, type, { trusted = true, ...init } = {}) => {
  const event = new Event(type, { bubbles: !/(enter|leave)$/.test(type) });
  Object.assign(event, { clientX, clientY: 0, buttons: 0, ...init });
  Object.defineProperty(event, "timeStamp", { value: time });
  if (trusted) event.mockTrusted = true;
  element.dispatchEvent(event);
  return event;
};

/** 滑鼠從別的地方移到元素上。kind 是 "pointer" 或 "mouse" 事件。 */
export const moveMouseOnto = (element, { kind = "pointer", ...init } = {}) => {
  time += 1;
  clientX += 100;
  sendMouse(element, `${kind}enter`, init);
  return sendMouse(element, `${kind}move`, { movementX: 100, ...init });
};

/** 滑鼠在元素上移動 px 這麼遠。 */
export const moveMouseBy = (
  element,
  px,
  { kind = "pointer", ...init } = {}
) => {
  time += 1;
  clientX += px;
  return sendMouse(element, `${kind}move`, { movementX: px, ...init });
};

/** 滑鼠沒有動，元素自己跑到它底下。 */
export const slideUnderMouse = (element, { kind = "pointer" } = {}) => {
  time += 1;
  return sendMouse(element, `${kind}enter`);
};
