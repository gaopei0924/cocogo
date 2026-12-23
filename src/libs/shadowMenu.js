import { coverViewport } from "./fixedFrame";

/**
 * 畫在網頁裡（Shadow DOM）的下拉選單共用的 SelectProps：Cocogo 面板與翻譯框的 <TextField select>。
 *
 * MUI 用 document.activeElement 判斷焦點在哪裡，但焦點在 shadow root 裡時，它只看得到外面的 host。
 * 不處理的話，選單打開後按 Esc 會連整個面板一起關掉，也不能用上下鍵選。
 */

// 選單留在欄位裡面（disablePortal），所以「在欄位上按下、在選單上放開」對瀏覽器來說是點了整個欄位，
// MUI 就把焦點搶回欄位。選單開著時不讓它收到這一下，焦點才會留在選單裡
const keepFocusInMenu = (event) => {
  const field = event.currentTarget;
  if (event.target === field && field.querySelector('[role="listbox"]')) {
    event.stopPropagation();
  }
};

// 上下鍵：MUI 以為焦點在 host，每次都從頭數起，按幾次都停在第一個。其他按鍵（Home、End、打字找）MUI 做得到
const moveInMenu = (event) => {
  const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
  if (!step) return;
  event.preventDefault();
  event.stopPropagation();

  const menu = event.currentTarget;
  const options = [
    ...menu.querySelectorAll('[role="option"]:not([aria-disabled="true"])'),
  ];
  const current = options.indexOf(menu.getRootNode().activeElement);
  options[current + step]?.focus();
};

// 打開清單之前，網頁捲到哪裡
let pageScroll = null;
const rememberPageScroll = () => {
  pageScroll = { left: window.scrollX, top: window.scrollY };
};

// 算清單的位置與高度之前，先確定它的外層蓋著整個視窗（見 fixedFrame.js）。
// 外層不在視窗上的網頁，清單裡的項目一拿到焦點，瀏覽器就把網頁捲過去找它：先捲回原來的地方
const placeLayer = (list) => {
  if (
    pageScroll &&
    (window.scrollX !== pageScroll.left || window.scrollY !== pageScroll.top)
  ) {
    window.scrollTo({ ...pageScroll, behavior: "instant" });
  }
  coverViewport(list.parentElement);
};

export const SHADOW_SELECT_PROPS = {
  onClickCapture: keepFocusInMenu,
  onOpen: rememberPageScroll,
  MenuProps: {
    // 選單留在 Cocogo 自己的 shadow root 裡。照預設畫到網頁的 <body>，會沒有樣式
    disablePortal: true,
    // 焦點管理交給選單自己：打開時清單自己會取得焦點，關閉後焦點回到原本的欄位。
    // 不關掉的話，MUI 以為焦點跑出去了，把它拉到選單外層的容器，按鍵就都沒有反應
    disableAutoFocus: true,
    disableEnforceFocus: true,
    MenuListProps: { onKeyDownCapture: moveInMenu },
    TransitionProps: { onEntering: placeLayer },
  },
};
