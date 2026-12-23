import { createContext } from "react";

/**
 * 網頁上的面板讓裡面的內容知道「現在在哪裡」，也能請它移到指定的地方（見 Draggable.js）。
 * 工具列面板不會自己移動，值是 null。
 *
 * 「更多選項」用得到：展開後放不下，面板會整個往上移；使用者在原地再按一次把它收起來時，
 * 要連面板一起放回原來的地方（見 Popup/useRepeatPress.js）。
 *
 * @type {React.Context<{
 *   getPosition: () => { x: number, y: number },
 *   moveTo: (position: { x: number, y: number }) => void,
 * }|null>}
 */
const PanelMoveContext = createContext(null);

export default PanelMoveContext;
