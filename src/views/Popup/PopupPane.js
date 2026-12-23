import Box from "@mui/material/Box";

// 捲軸寬 10px（見 hooks/Theme.js 的 ::-webkit-scrollbar）。一律留著它的位置，再把內容往右拉回同樣的寬度，
// 讓捲軸疊在內容右邊的內距上：捲軸出現或消失時（例如按了「隱藏原文」）開關不會左右移動，也和頁尾對齊。
// 不能自訂捲軸寬度的瀏覽器照原本的方式排
const SCROLLBAR_WIDTH = 10;
const STABLE_SCROLLBAR =
  "@supports selector(::-webkit-scrollbar) and (scrollbar-gutter: stable)";

/**
 * Cocogo 面板頁首以下的部分：內容太長時只有中間會捲動，頁尾（「設定」）固定在最下面，一定看得到。
 * 工具列面板與網頁上的面板共用。
 *
 * 外層是直向的 flex，最高高度定在那裡（工具列見 Popup/index.js，網頁上見 Action/Draggable.js），
 * 這裡把剩下的高度分給內容與頁尾。
 *
 * 捲動區不能加 position、transform 這類樣式：下拉選單（fixed）和說明泡泡（absolute）畫在它裡面，
 * 現在是以外面的面板或視窗為準，加了就會被捲動區切掉。
 *
 * @param {Object} props
 * @param {React.ReactNode} props.children 可以捲動的內容（自己決定內距）
 * @param {React.ReactNode} [props.footer] 固定在最下面的頁尾；不傳就沒有
 * 其餘屬性（事件）放在最外層，連頁尾一起涵蓋（見 useRepeatPress.js）
 */
export default function PopupPane({ children, footer, ...events }) {
  return (
    <Box
      {...events}
      sx={{
        display: "flex",
        flexDirection: "column",
        flex: "1 1 auto",
        minHeight: 0,
      }}
    >
      <Box
        sx={{
          flex: "1 1 auto",
          minHeight: 0,
          overflowX: "hidden",
          overflowY: "auto",
          // 捲到底時停住，不要接著捲後面的網頁
          overscrollBehavior: "contain",
          [STABLE_SCROLLBAR]: { scrollbarGutter: "stable" },
        }}
      >
        <Box sx={{ [STABLE_SCROLLBAR]: { mr: `-${SCROLLBAR_WIDTH}px` } }}>
          {children}
        </Box>
      </Box>
      {footer && (
        <Box
          sx={{
            // 操作後的提示以頁尾為準，往上長（見 PopupCont.js 的 SNACKBAR_STYLE）
            position: "relative",
            flexShrink: 0,
            px: 2,
            pt: 1,
            pb: 1.5,
            borderTop: 1,
            borderColor: "divider",
          }}
        >
          {footer}
        </Box>
      )}
    </Box>
  );
}
