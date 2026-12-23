import IconButton from "@mui/material/IconButton";
import Tooltip from "@mui/material/Tooltip";
import { useDarkMode } from "../../hooks/ColorMode";
import { useI18n } from "../../hooks/I18n";
import LightModeIcon from "@mui/icons-material/LightMode";
import DarkModeIcon from "@mui/icons-material/DarkMode";
import BrightnessAutoIcon from "@mui/icons-material/BrightnessAuto";

// 各模式對應的圖示與可讀名稱（名稱同時說明「這顆按鈕做什麼」和「現在是哪個模式」）
const MODE_DISPLAY = {
  dark: { Icon: DarkModeIcon, labelKey: "color_mode_now_dark" },
  light: { Icon: LightModeIcon, labelKey: "color_mode_now_light" },
  auto: { Icon: BrightnessAutoIcon, labelKey: "color_mode_now_auto" },
};

/**
 * 深浅色主题切换按钮组件
 */
export default function DarkModeButton() {
  // 获取全局深色模式状态及其切换方法
  const { darkMode, toggleDarkMode } = useDarkMode();
  const i18n = useI18n();
  // 未知值（例如舊版的布林值尚未遷移）一律當成跟隨系統顯示
  const { Icon, labelKey } = MODE_DISPLAY[darkMode] || MODE_DISPLAY.auto;
  const label = i18n(labelKey);

  return (
    <Tooltip title={label}>
      <IconButton
        onClick={toggleDarkMode}
        color="inherit"
        aria-label={label}
        data-setting="darkMode"
      >
        <Icon />
      </IconButton>
    </Tooltip>
  );
}
