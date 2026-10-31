import IconButton from "@mui/material/IconButton";
import Tooltip from "@mui/material/Tooltip";
import CloseIcon from "@mui/icons-material/Close";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";
import TranslateIcon from "@mui/icons-material/Translate";
import OpenInNewIcon from "@mui/icons-material/OpenInNew";
import Logo from "../../components/Logo";
import { useI18n } from "../../hooks/I18n";
import { BRAND_NAME } from "../../config/brand";

// 網頁內浮動面板跑在 Shadow DOM 裡，Tooltip 不能 portal 到宿主頁面的 body
const TOOLTIP_POPPER_PROPS = { disablePortal: true };

/**
 * 帶 Tooltip 與 aria-label 的圖示按鈕，確保螢幕閱讀器念得出用途。
 *
 * @param {Object} props
 * @param {string} props.label 按鈕用途（同時作為 Tooltip 與 aria-label）
 * @param {boolean} [props.pressed] 切換鈕的狀態；有傳才輸出 aria-pressed
 */
function HeaderIconButton({ label, pressed, children, ...props }) {
  return (
    <Tooltip title={label} PopperProps={TOOLTIP_POPPER_PROPS}>
      <IconButton aria-label={label} aria-pressed={pressed} {...props}>
        {children}
      </IconButton>
    </Tooltip>
  );
}

/**
 * Popup 弹窗页面头部组件
 *
 * @param {Object} props
 * @param {Function} [props.onClose] - 关闭弹窗的回调函数（仅在作为内嵌组件展示时有值）
 * @param {Function} props.toggleTab - 切换“网页翻译设置”与“文本翻译面板”的函数
 * @param {Function} props.openSeparateWindow - 在独立小窗口中打开翻译界面的函数
 * @param {boolean} [props.trantabActive=false] - 目前是否顯示文字翻譯面板
 */
export default function Header({
  onClose,
  toggleTab,
  openSeparateWindow,
  trantabActive = false,
}) {
  const i18n = useI18n();

  // 打开项目主页/官方网站
  const handleHomepage = () => {
    window.open(process.env.REACT_APP_HOMEPAGE, "_blank", "noopener,noreferrer");
  };

  return (
    <Stack
      direction="row"
      justifyContent="space-between"
      alignItems="center"
      spacing={2}
    >
      {/* 头部左侧：品牌標記（點擊開啟專案首頁）與插件名称/版本号 */}
      <Stack direction="row" justifyContent="flex-start" alignItems="center">
        <HeaderIconButton
          label={i18n("popup_open_homepage")}
          onClick={handleHomepage}
        >
          {/* 按鈕本身已有 aria-label，圖片設為裝飾避免重複朗讀 */}
          <Logo size={20} alt="" />
        </HeaderIconButton>
        <Typography
          component="div"
          sx={{
            userSelect: "none",
            WebkitUserSelect: "none",
            fontWeight: 700,
            fontSize: 15,
            display: "flex",
            alignItems: "baseline",
            gap: 0.75,
          }}
        >
          {BRAND_NAME}
          <Typography
            component="span"
            sx={{ fontSize: 11, fontWeight: 500, color: "text.secondary" }}
          >
            {`v${process.env.REACT_APP_VERSION}`}
          </Typography>
        </Typography>
      </Stack>

      {/* 头部右侧：根据 onClose 是否存在，渲染关闭按钮，或者功能控制按钮（切换面板、新窗口打开） */}
      {onClose ? (
        <HeaderIconButton label={i18n("close")} onClick={() => onClose()}>
          <CloseIcon />
        </HeaderIconButton>
      ) : (
        <Stack direction="row" alignItems="center">
          {/* 切換文字翻譯面板：啟用時上品牌色，並以 aria-pressed 告知狀態 */}
          <HeaderIconButton
            label={i18n("popup_text_translate")}
            pressed={trantabActive}
            color={trantabActive ? "primary" : "default"}
            onClick={toggleTab}
          >
            <TranslateIcon />
          </HeaderIconButton>
          {/* 独立窗口打开 */}
          <HeaderIconButton
            label={i18n("open_separate_window")}
            onClick={openSeparateWindow}
          >
            <OpenInNewIcon />
          </HeaderIconButton>
        </Stack>
      )}
    </Stack>
  );
}
