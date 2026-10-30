import Fab from "@mui/material/Fab";
import TranslateIcon from "@mui/icons-material/Translate";
import ThemeProvider from "../../hooks/Theme";
import Draggable from "./Draggable";
import { useState, useMemo, useCallback } from "react";
import { SettingProvider } from "../../hooks/Setting";
import { MSG_TRANS_TOGGLE, MSG_POPUP_TOGGLE } from "../../config";
import useWindowSize from "../../hooks/WindowSize";
import { useI18n } from "../../hooks/I18n";

// fabClickAction 為 1 時點擊直接切換整頁翻譯，其他值都是開控制面板。
// 點擊行為與可讀名稱共用這個判斷，避免兩邊對不上。
const isToggleAction = (fabClickAction) => fabClickAction === 1;

/**
 * 懸浮球按鈕本體。需要放在 SettingProvider 裡面才拿得到介面語言。
 * @param {object} props
 * @param {number} props.size 按鈕邊長（px）
 * @param {number} props.fabClickAction 點擊行為設定
 * @param {Function} props.onClick 點擊回呼
 */
function FabButton({ size, fabClickAction, onClick }) {
  const i18n = useI18n();
  const label = isToggleAction(fabClickAction)
    ? i18n("fab_toggle_translate")
    : i18n("fab_open_panel");

  return (
    <Fab
      size="small"
      color="primary"
      onClick={onClick}
      aria-label={label}
      sx={{ width: size, height: size }}
    >
      <TranslateIcon
        sx={{
          width: 24,
          height: 24,
        }}
      />
    </Fab>
  );
}

/**
 * 内容页悬浮翻译球 (Floating Action Button) 组件
 * 支持拖拽、贴边吸附隐藏以及点击事件
 */
export default function ContentFab({
  fabConfig: { x: fabX, y: fabY, fabClickAction = 0 } = {},
  processActions,
}) {
  const fabWidth = 44; // 悬浮球的固定宽度 44px（满足最小可触控目标 44x44）
  const windowSize = useWindowSize();
  const [moved, setMoved] = useState(false); // 标记是否发生了拖动

  // 拖拽开始时的回调
  const handleStart = useCallback(() => {
    setMoved(false);
  }, []);

  // 拖拽移动中的回调
  const handleMove = useCallback(() => {
    setMoved(true);
  }, []);

  // 处理点击事件。如果拖拽移动过，则忽略该次点击，防止误触
  const handleClick = useCallback(() => {
    if (!moved) {
      if (isToggleAction(fabClickAction)) {
        // 直接触发全文翻译切换
        processActions({ action: MSG_TRANS_TOGGLE });
      } else {
        // 弹出悬浮 Popup 控制面板
        processActions({ action: MSG_POPUP_TOGGLE });
      }
    }
  }, [moved, fabClickAction, processActions]);

  // 计算悬浮球的位置参数，如果是初次加载则放置在视口垂直居中、贴在边缘的位置
  const fabProps = useMemo(
    () => ({
      windowSize,
      width: fabWidth,
      height: fabWidth,
      left: fabX ?? -fabWidth,
      top: fabY ?? windowSize.h / 2,
    }),
    [windowSize, fabWidth, fabX, fabY]
  );

  return (
    <SettingProvider context="fab">
      <ThemeProvider>
        <Draggable
          key="fab"
          snapEdge // 启用贴边吸附隐藏效果
          {...fabProps}
          onStart={handleStart}
          onMove={handleMove}
          handler={
            <FabButton
              size={fabWidth}
              fabClickAction={fabClickAction}
              onClick={handleClick}
            />
          }
        />
      </ThemeProvider>
    </SettingProvider>
  );
}
