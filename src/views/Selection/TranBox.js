import { SettingProvider } from "../../hooks/Setting";
import ThemeProvider from "../../hooks/Theme";
import DraggableResizable from "./DraggableResizable";
import Stack from "@mui/material/Stack";
import Box from "@mui/material/Box";
import IconButton from "@mui/material/IconButton";
import UnfoldLessIcon from "@mui/icons-material/UnfoldLess";
import UnfoldMoreIcon from "@mui/icons-material/UnfoldMore";
import OpenInNewIcon from "@mui/icons-material/OpenInNew";
import PushPinIcon from "@mui/icons-material/PushPin";
import PushPinOutlinedIcon from "@mui/icons-material/PushPinOutlined";
import LockIcon from "@mui/icons-material/Lock";
import LockOpenIcon from "@mui/icons-material/LockOpen";
import CloseIcon from "@mui/icons-material/Close";
import LightModeIcon from "@mui/icons-material/LightMode";
import DarkModeIcon from "@mui/icons-material/DarkMode";
import BrightnessAutoIcon from "@mui/icons-material/BrightnessAuto";
import Typography from "@mui/material/Typography";
import { useI18n } from "../../hooks/I18n";
import { useCallback, useState } from "react";
import TranForm from "./TranForm.js";
import { MSG_OPEN_SEPARATE_WINDOW } from "../../config/msg.js";
import { sendBgMsg } from "../../libs/msg.js";
import { runDetached } from "../../libs/extContext";
import { isExt } from "../../libs/client.js";
import { useTheme, alpha } from "@mui/material/styles";
import Logo from "../../components/Logo";
import { isValidWord } from "../../libs/utils";
import { useDarkMode } from "../../hooks/ColorMode";
import { BRAND_NAME } from "../../config/brand";

/**
 * 標頭按鈕的共用樣式。hover 一律用中性的 action.hover，不再每顆按鈕各自一種顏色；
 * 透明度一律交給 alpha() 計算，避免 `rgb(...)` + "20" 這種瀏覽器會整條丟掉的無效值。
 *
 * @param {import("@mui/material/styles").Theme} theme MUI 主題。
 * @returns {Object} sx 樣式物件。
 */
const getHeaderBtnSx = (theme) => ({
  borderRadius: "6px",
  padding: "5px",
  minWidth: "30px",
  minHeight: "30px",
  color: theme.palette.text.secondary,
  backgroundColor: "transparent",
  transition: "background-color .2s ease, color .2s ease",
  "&:hover": {
    backgroundColor: theme.palette.action.hover,
  },
});

/**
 * 切換鈕樣式：只有「已啟用」時才用主色加淡底，未啟用維持次要文字色。
 *
 * @param {import("@mui/material/styles").Theme} theme MUI 主題。
 * @param {boolean} pressed 是否為啟用狀態。
 * @returns {Object} sx 樣式物件。
 */
const getToggleBtnSx = (theme, pressed) => {
  const baseSx = getHeaderBtnSx(theme);
  if (!pressed) {
    return baseSx;
  }

  return {
    ...baseSx,
    color: theme.palette.primary.main,
    backgroundColor: alpha(theme.palette.primary.main, 0.12),
    "&:hover": {
      backgroundColor: alpha(theme.palette.primary.main, 0.2),
    },
  };
};

/**
 * 關閉鈕樣式：唯一帶語意色的按鈕，hover 時轉為錯誤色提示「會關掉」。
 *
 * @param {import("@mui/material/styles").Theme} theme MUI 主題。
 * @returns {Object} sx 樣式物件。
 */
const getCloseBtnSx = (theme) => ({
  ...getHeaderBtnSx(theme),
  "&:hover": {
    backgroundColor: alpha(theme.palette.error.main, 0.12),
    color: theme.palette.error.main,
  },
});

const HEADER_ICON_SX = { width: 16, height: 16 };

// 送出查詢、擺好框之後這麼久以內（毫秒），標題列不理連點的第二下（見 TranBoxHeader 的 onClickCapture）
const DOUBLE_CLICK_GUARD_MS = 600;

// 滑鼠移出按鈕後取消焦點，避免點完後一直停留在焦點樣式
const blurOnLeave = (e) => e.currentTarget.blur();

/**
 * 標頭的圖示按鈕。aria-label 與 title 用同一段文字，螢幕閱讀器與滑鼠提示一致。
 *
 * @param {Object} props
 * @param {string} props.label 按鈕的可讀名稱。
 * @param {Function} props.onClick 點擊回呼。
 * @param {Object} props.sx 按鈕樣式。
 * @param {boolean} [props.pressed] 切換鈕的啟用狀態；一般按鈕不傳。
 * @param {React.ReactNode} props.children 圖示。
 */
function HeaderIconButton({ label, onClick, sx, pressed, children }) {
  return (
    <IconButton
      size="small"
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      onClick={onClick}
      onMouseLeave={blurOnLeave}
      sx={sx}
    >
      {children}
    </IconButton>
  );
}

/**
 * 依目前主題模式挑選圖示（三段循環，不是開關，所以不加 aria-pressed）。
 *
 * @param {string} darkMode "dark" | "auto" | "light"
 * @returns {JSX.Element} 對應的圖示。
 */
function DarkModeStateIcon({ darkMode }) {
  if (darkMode === "dark") {
    return <DarkModeIcon sx={HEADER_ICON_SX} />;
  }
  if (darkMode === "auto") {
    return <BrightnessAutoIcon sx={HEADER_ICON_SX} />;
  }
  return <LightModeIcon sx={HEADER_ICON_SX} />;
}

/**
 * 划词翻译框的顶部导航栏组件
 *
 * 狀態語意（容易搞反，集中寫在這裡）：
 * - hideClickAway=false 代表點外面不會關閉，也就是「已鎖定」。
 * - followSelection=false 代表翻譯框停在原地，也就是「已釘住」。
 *
 * @param {Object} props
 * @param {Function} props.setShowBox - 控制划词翻译框显隐的 React setter
 * @param {boolean} props.simpleStyle - 极简模式开关状态
 * @param {Function} props.setSimpleStyle - 控制极简模式开关的 React setter
 * @param {boolean} props.hideClickAway - 点击外部是否自动隐藏划词框
 * @param {Function} props.setHideClickAway - 对应的 React setter
 * @param {boolean} props.followSelection - 划词框是否跟随选区移动
 * @param {Function} props.setFollowSelection - 对应的 React setter
 * @param {number} [props.openedAt] - 上一次送出查詢、重新擺框的時間（Date.now()）
 */
export function TranBoxHeader({
  setShowBox,
  simpleStyle,
  setSimpleStyle,
  hideClickAway,
  setHideClickAway,
  followSelection,
  setFollowSelection,
  openedAt = 0,
}) {
  const theme = useTheme();
  const i18n = useI18n();
  const { darkMode, toggleDarkMode } = useDarkMode();

  const locked = !hideClickAway;
  const pinned = !followSelection;

  // 框開在字的下面時，標題列的按鈕剛好疊在翻譯按鈕原本的位置：習慣連點兩下的人，
  // 第二下會按到它們（框馬上關掉、解除固定，或整個擴充功能換成淺色）。
  // 框本來就開著、換查下一個字時也一樣，所以看的是上一次擺框的時間，不是框打開的時間
  const ignoreDoubleClick = (e) => {
    if (e.detail > 1 && Date.now() - openedAt < DOUBLE_CLICK_GUARD_MS) {
      e.stopPropagation();
    }
  };

  // 请求在独立的无边框小窗口中打开翻译框
  const openSeparateWindow = useCallback(() => {
    // 擴充功能更新後舊分頁送不出去：不丟錯，改由頁面上方提示重新整理（見 libs/extContext.js 的 runDetached）
    runDetached(() => sendBgMsg(MSG_OPEN_SEPARATE_WINDOW), { inUse: true });
    // REVIEW: 在独立小窗口中打开翻译后，并未同时调用 setShowBox(false) 来隐藏当前页面上的划词翻译框，这可能导致页面上残留已打开的翻译框，体验上可进一步优化。
  }, []);

  return (
    <Box
      onMouseUp={(e) => e.stopPropagation()}
      onTouchEnd={(e) => e.stopPropagation()}
      onClickCapture={ignoreDoubleClick}
      sx={{
        backgroundColor: theme.palette.background.default,
        // 淺色模式的標題列和內文底色只差一點，加一條分隔線才看得出是標題列
        borderBottom: `1px solid ${theme.palette.divider}`,
        padding: "4px 8px 4px 12px",
        height: "36px",
        // 網頁自己沒有設 border-box 時會繼承到 content-box，標題列變成 45px，
        // 算好剛好放得下的框就超出視窗（libs/tranboxPosition.js 用 36px 算）
        boxSizing: "border-box",
        display: "flex",
        alignItems: "center",
        minHeight: "auto",
      }}
    >
      <Stack
        direction="row"
        justifyContent="space-between"
        alignItems="center"
        spacing={1}
        sx={{
          width: "100%",
          height: "100%",
          minWidth: 0,
        }}
      >
        {/* 左側：Logo 與品牌名。Logo 不可點，所以不給 hover 效果；版本號對讀者沒有用，拿掉 */}
        <Stack
          direction="row"
          alignItems="center"
          spacing={1}
          sx={{ minWidth: 0, flex: "1 1 auto", overflow: "hidden" }}
        >
          <Box
            sx={{
              width: 18,
              height: 18,
              flexShrink: 0,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              borderRadius: "4px",
              backgroundColor: theme.palette.background.paper,
              border: `1px solid ${theme.palette.divider}`,
            }}
          >
            {/* 右邊已經寫出品牌名，圖片設為裝飾，螢幕閱讀器才不會念兩次 */}
            <Logo size={16} alt="" />
          </Box>

          <Typography
            variant="caption"
            sx={{
              minWidth: 0,
              fontWeight: 500,
              fontSize: "12px",
              color: theme.palette.text.secondary,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {BRAND_NAME}
          </Typography>
        </Stack>

        {/* 右侧：功能控制按钮组 */}
        <Stack
          direction="row"
          alignItems="center"
          spacing={0.5}
          sx={{ flexShrink: 0 }}
        >
          {/* 独立窗口打开 */}
          {isExt && (
            <HeaderIconButton
              label={i18n("open_separate_window")}
              onClick={openSeparateWindow}
              sx={getHeaderBtnSx(theme)}
            >
              <OpenInNewIcon sx={HEADER_ICON_SX} />
            </HeaderIconButton>
          )}

          {/* 鎖定：點翻譯框外面也不會關閉 */}
          <HeaderIconButton
            label={i18n("tranbox_lock")}
            pressed={locked}
            onClick={() => setHideClickAway((pre) => !pre)}
            sx={getToggleBtnSx(theme, locked)}
          >
            {locked ? (
              <LockIcon sx={HEADER_ICON_SX} />
            ) : (
              <LockOpenIcon sx={HEADER_ICON_SX} />
            )}
          </HeaderIconButton>

          {/* 釘住：翻譯框停在原地，不跟著選取文字移動 */}
          <HeaderIconButton
            label={i18n("tranbox_pin")}
            pressed={pinned}
            onClick={() => setFollowSelection((pre) => !pre)}
            sx={getToggleBtnSx(theme, pinned)}
          >
            {pinned ? (
              <PushPinIcon sx={HEADER_ICON_SX} />
            ) : (
              <PushPinOutlinedIcon sx={HEADER_ICON_SX} />
            )}
          </HeaderIconButton>

          {/* 精簡模式 */}
          <HeaderIconButton
            label={i18n("tranbox_compact")}
            pressed={Boolean(simpleStyle)}
            onClick={() => setSimpleStyle((pre) => !pre)}
            sx={getToggleBtnSx(theme, Boolean(simpleStyle))}
          >
            {simpleStyle ? (
              <UnfoldMoreIcon sx={HEADER_ICON_SX} />
            ) : (
              <UnfoldLessIcon sx={HEADER_ICON_SX} />
            )}
          </HeaderIconButton>

          {/* 深色/浅色/自动主题模式切换 */}
          <HeaderIconButton
            label={i18n("btn_tip_dark_mode")}
            onClick={toggleDarkMode}
            sx={getHeaderBtnSx(theme)}
          >
            <DarkModeStateIcon darkMode={darkMode} />
          </HeaderIconButton>

          {/* 关闭翻译框 */}
          <HeaderIconButton
            label={i18n("close")}
            onClick={() => setShowBox(false)}
            sx={getCloseBtnSx(theme)}
          >
            <CloseIcon sx={HEADER_ICON_SX} />
          </HeaderIconButton>
        </Stack>
      </Stack>
    </Box>
  );
}

/**
 * 划词翻译框的内部表单内容渲染容器组件
 */
function TranBoxContent({
  simpleStyle,
  autoCompact,
  autoFocus,
  textSize,
  text,
  setText,
  draft,
  apiSlugs,
  fromLang,
  toLang,
  toLang2,
  transApis,
  langDetector,
  enDict,
  enSug,
  aiDictApiSlug,
  aiDictPromptSlug,
  prompts,
  selectionContext,
}) {
  const theme = useTheme();
  const isDark = theme.palette.mode === "dark";
  // 捲軸軌道跟底板同色；深色模式不再另用一套 #1f1f23，和主題的石板藍底板對齊
  const scrollbarTrackColor = theme.palette.background.paper;
  const scrollbarThumbColor =
    theme.palette.mode === "dark"
      ? alpha(theme.palette.text.primary, 0.28)
      : alpha(theme.palette.text.primary, 0.24);

  return (
    <Box
      sx={{
        p: simpleStyle ? 1 : 2,
        backgroundColor: theme.palette.background.paper,

        "&::-webkit-scrollbar": {
          width: 10,
          height: 10,
        },
        "&::-webkit-scrollbar-track": {
          background: scrollbarTrackColor,
        },
        "&::-webkit-scrollbar-thumb": {
          backgroundColor: scrollbarThumbColor,
          borderRadius: 8,
          border: `2px solid ${theme.palette.background.paper}`,
        },
        "&::-webkit-scrollbar-thumb:hover": {
          backgroundColor: alpha(theme.palette.text.primary, 0.36),
        },
        // Firefox
        scrollbarWidth: "thin",
        scrollbarColor: `${scrollbarThumbColor} ${scrollbarTrackColor}`,

        color: isDark
          ? "rgba(255,255,255,0.82)" // 柔白字体, 避免极暗背景下过于刺眼
          : theme.palette.text.primary,

        lineHeight: 1.55,
      }}
    >
      {/* 嵌入实际的翻译表单 */}
      <TranForm
        autoFocus={autoFocus}
        textSize={textSize}
        text={text}
        setText={setText}
        draft={draft}
        apiSlugs={apiSlugs}
        fromLang={fromLang}
        toLang={toLang}
        toLang2={toLang2}
        transApis={transApis}
        prompts={prompts}
        simpleStyle={simpleStyle}
        autoCompact={autoCompact}
        langDetector={langDetector}
        enDict={enDict}
        enSug={enSug}
        aiDictApiSlug={aiDictApiSlug}
        aiDictPromptSlug={aiDictPromptSlug}
        selectionContext={selectionContext}
      />
    </Box>
  );
}

/**
 * 翻譯框的外框：以具名的 role="dialog" 呈現，螢幕閱讀器才念得出這是 Cocogo 翻譯框。
 * 不加 aria-modal、不鎖焦點，網頁照樣能用。要放在 SettingProvider 裡面，名稱才會跟著介面語言。
 * role 與 aria-label 由 DraggableResizable 放到最外框。
 *
 * @param {Object} props 原樣傳給 DraggableResizable。
 */
// 框裡打字、按按鍵不傳到網頁。按鍵事件穿出 Shadow DOM 後，網頁看到的 target 是外層的 div，
// 不知道使用者其實在輸入框裡，網頁自己的快速鍵就會跟著動作
// （例如 YouTube 按 k 暫停、j／l 快轉、空白鍵捲動）。
// Cocogo 自己的快速鍵都在 capture 階段聽（libs/shortcut.js），不受影響。
// Esc 例外、照常往外傳：按 Esc 關閉翻譯框靠它從框裡冒泡出來（見 useEscapeToClose），
// 網頁（例如 Kobo 閱讀器）本來也收得到這個 Esc
const stopKeyFromReachingPage = (e) => {
  if (e.key === "Escape") return;
  e.stopPropagation();
};

function TranBoxFrame(props) {
  const i18n = useI18n();

  return (
    <DraggableResizable
      role="dialog"
      aria-label={i18n("tranbox_dialog_label")}
      onKeyDown={stopKeyFromReachingPage}
      onKeyUp={stopKeyFromReachingPage}
      onKeyPress={stopKeyFromReachingPage}
      {...props}
    />
  );
}

/**
 * 划词翻译框的主容器入口组件 (控制拖拽外壳及规则分发)
 */
export default function TranBox(props) {
  const [mouseHover, setMouseHover] = useState(false);

  // 為了避開選取的字而暫時縮矮的框，上方的選單與原文欄位會佔掉大半，字典的解釋要捲動才看得到：
  // 先用精簡模式打開。使用者按過標題列的「精簡模式」之後就照他選的，不再自動切換
  const [styleChosen, setStyleChosen] = useState(false);
  const autoCompact =
    Boolean(props.boxTight) && !styleChosen && !props.simpleStyle;
  const simpleStyle = props.simpleStyle || autoCompact;
  const setSimpleStyle = (updater) => {
    setStyleChosen(true);
    props.setSimpleStyle(updater(simpleStyle));
  };
  const hideClickAway = props.hideClickAway;
  const setHideClickAway = props.setHideClickAway;
  const followSelection = props.followSelection;
  const setFollowSelection = props.setFollowSelection;

  let realApiSlugs = props.tranboxSetting.apiSlugs;
  // 检查是否开启了“如果是单字，则不进行全文大模型/机器翻译，仅展示词典与建议”的性能优化设置
  if (props.tranboxSetting.singleWordNoTrans && isValidWord(props.text)) {
    // 强制清空要调用的翻译引擎 API slugs
    realApiSlugs = [];
  }

  return (
    // 为子组件提供独立翻译框专属的 Setting 上下文
    <SettingProvider context="tranbox">
      {/* 提供独立翻译框专属的自定义样式 CSS 作用的主题 */}
      <ThemeProvider styles={props.extStyles}>
        {props.showBox && (
          // 渲染可拖动可缩放的外壳
          <TranBoxFrame
            position={props.boxPosition}
            size={props.boxSize}
            maxHeight={props.boxMaxHeight}
            heightLimit={props.boxHeightLimit}
            onMove={props.onMoveBox}
            onResize={props.onResizeBox}
            autoHeight={props.tranboxSetting.autoHeight}
            header={
              <TranBoxHeader
                setShowBox={props.setShowBox}
                simpleStyle={simpleStyle}
                setSimpleStyle={setSimpleStyle}
                hideClickAway={hideClickAway}
                setHideClickAway={setHideClickAway}
                followSelection={followSelection}
                setFollowSelection={setFollowSelection}
                openedAt={props.openedAt}
                mouseHover={mouseHover}
              />
            }
            onClick={(e) => e.stopPropagation()}
            onMouseEnter={() => setMouseHover(true)}
            onMouseLeave={() => setMouseHover(false)}
          >
            <TranBoxContent
              simpleStyle={simpleStyle}
              autoCompact={autoCompact}
              // 用滑鼠選字開的框不搶鍵盤焦點（見 hooks/useSelectionController.js 的 boxAutoFocus）
              autoFocus={Boolean(props.autoFocus)}
              // 譯文與字典的文字大小；Popup 與設定頁的試用區不放大（Popup 寬度固定，放大會被擠出去）
              textSize={props.tranboxSetting.textSize}
              text={props.text}
              setText={props.setText}
              // 快速鍵開框、選取不是使用者自己選的：字先填進原文欄位、不翻譯
              draft={props.draft}
              apiSlugs={realApiSlugs}
              fromLang={props.tranboxSetting.fromLang}
              toLang={props.tranboxSetting.toLang}
              toLang2={props.tranboxSetting.toLang2}
              transApis={props.transApis}
              prompts={props.prompts}
              langDetector={props.langDetector}
              enDict={props.tranboxSetting.enDict}
              enSug={props.tranboxSetting.enSug}
              aiDictApiSlug={props.tranboxSetting.aiDictApiSlug}
              aiDictPromptSlug={props.tranboxSetting.aiDictPromptSlug}
              selectionContext={props.selectionContext}
            />
          </TranBoxFrame>
        )}
      </ThemeProvider>
    </SettingProvider>
  );
}
