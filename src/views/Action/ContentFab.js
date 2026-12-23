import Fab from "@mui/material/Fab";
import TranslateIcon from "@mui/icons-material/Translate";
import ThemeProvider from "../../hooks/Theme";
import Draggable from "./Draggable";
import { useMemo, useCallback } from "react";
import { SettingProvider } from "../../hooks/Setting";
import { MSG_TRANS_TOGGLE, MSG_POPUP_TOGGLE } from "../../config";
import useWindowSize from "../../hooks/WindowSize";
import { useI18n } from "../../hooks/I18n";
import { putFab } from "../../libs/storage";
import { runDetached } from "../../libs/extContext";
import { getSavedFabPosition } from "./fabPosition";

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
 *
 * @param {object} props
 * @param {object} props.fabConfig 載入網頁時讀到的懸浮球設定（位置、點擊行為）
 * @param {Function} props.processActions 動作執行處理器
 * @param {Function} [props.onMoved] 使用者把球拖到新的地方之後呼叫，帶著存下來的位置
 */
export default function ContentFab({ fabConfig, processActions, onMoved }) {
  const { fabClickAction = 0 } = fabConfig ?? {};
  const fabWidth = 44; // 悬浮球的固定宽度 44px（满足最小可触控目标 44x44）
  const windowSize = useWindowSize();

  // 处理点击事件。拖動過之後放開的那一次 click 到不了這裡（見 Draggable 的 handleClickCapture）
  const handleClick = useCallback(() => {
    if (isToggleAction(fabClickAction)) {
      // 直接触发全文翻译切换
      processActions({ action: MSG_TRANS_TOGGLE });
    } else {
      // 弹出悬浮 Popup 控制面板
      processActions({ action: MSG_POPUP_TOGGLE });
    }
  }, [fabClickAction, processActions]);

  // 只有使用者拖動、放開之後才存，而且只寫一次。putFab 是合併寫入，設定頁存的
  // 「隱藏懸浮球」「點擊行為」不會被蓋掉。沒有人等結果：擴充功能更新後舊分頁寫不進去時
  // 安靜略過（見 libs/extContext.js 的 runDetached）
  const handleDragEnd = useCallback(
    (position) => {
      runDetached(() => putFab(position));
      onMoved?.(position);
    },
    [onMoved]
  );

  // 一開始的位置：照上次拖到的地方換算成這個視窗裡的座標；沒拖過就貼在左邊、上下置中
  const fabProps = useMemo(() => {
    const { x, y, edge } = getSavedFabPosition({
      saved: fabConfig ?? undefined,
      size: fabWidth,
      windowWidth: windowSize.w,
      windowHeight: windowSize.h,
    });
    return {
      windowSize,
      width: fabWidth,
      height: fabWidth,
      left: x,
      top: y,
      edge,
    };
  }, [windowSize, fabWidth, fabConfig]);

  return (
    <SettingProvider context="fab">
      <ThemeProvider>
        <Draggable
          key="fab"
          snapEdge // 启用贴边吸附隐藏效果
          {...fabProps}
          onDragEnd={handleDragEnd}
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
