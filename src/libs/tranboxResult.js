/**
 * 劃詞框譯文閱讀區塊的標記。
 *
 * 在譯文裡選字通常是為了閱讀或複製，劃詞流程看到這個標記就要略過，
 * 比照舊版的 textarea，否則「劃詞即翻譯」會把譯文換掉、跟著選區移動的框會跳走。
 * 只在翻譯框自己的 Shadow DOM 裡使用，不屬於注入網頁的 DOM 契約。
 */
export const TRANBOX_RESULT_ATTR = "data-tranbox-result";

// 直接展開到譯文元素上的屬性
export const TRANBOX_RESULT_PROPS = Object.freeze({ [TRANBOX_RESULT_ATTR]: "" });

/**
 * 判斷節點（元素或文字節點）是否位於譯文閱讀區塊內。
 *
 * @param {Node|null|undefined} node 事件目標或選區端點。
 * @returns {boolean} 是否在譯文閱讀區塊內。
 */
export function isInTranboxResult(node) {
  const element =
    node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
  return Boolean(element?.closest?.(`[${TRANBOX_RESULT_ATTR}]`));
}

/**
 * 判斷選區的起點或終點是否落在譯文閱讀區塊內（涵蓋拖曳超出區塊才放開滑鼠的情況）。
 *
 * @param {Selection|null|undefined} selection 目前的選區。
 * @returns {boolean} 選區是否從譯文閱讀區塊開始或結束。
 */
export function isSelectionInTranboxResult(selection) {
  return [selection?.anchorNode, selection?.focusNode].some(isInTranboxResult);
}
