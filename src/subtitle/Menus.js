import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { alpha } from "@mui/material/styles";
import { API_SPE_TYPES } from "../config";
import { BRAND_COLOR } from "../config/brand";
import { isTrustedEvent } from "../libs/trustedEvent.js";
import { toDocumentLang } from "../libs/uiLanguage.js";
import { formatCaptionZoom, stepCaptionZoom } from "./captionZoom.js";
import {
  CAPTION_CC_OFF,
  CAPTION_FAILED,
  CAPTION_NONE,
  CAPTION_PROCESSING,
  CAPTION_READY,
  CAPTION_SAME_LANG,
  CAPTION_STOPPED,
  CAPTION_WAITING,
} from "./captionStatus.js";

// 選單疊在影片上方的深色底，強調色一律取自品牌色票（取代殘留的舊 KISS 藍）
const SWITCH_TRACK_ON = alpha(BRAND_COLOR, 0.8);
const OPTION_SELECTED_BG = alpha(BRAND_COLOR, 0.3);
// 不會送出翻譯的提示：深色半透明底上看得清楚的淺紅
const KEY_NOTICE_ERROR_COLOR = "#ffb4ab";
// 選單疊在影片上，畫面全白時也要讀得清楚（對比至少 4.5:1）：底色夠深，文字不再靠半透明變淡
const MENU_BG = "rgba(0,0,0,.85)";
// 下拉選單目前選的值：比標題淡一點的淺灰，不透明
const SELECT_VALUE_COLOR = "#c8c8c8";
// 選單裡的按鈕：品牌色底、白字，滑鼠移上去或鍵盤走到時亮一點（再亮的話白字的對比就不到 4.5:1）
const ACTION_BG = alpha(BRAND_COLOR, 0.7);
const ACTION_BG_ACTIVE = alpha(BRAND_COLOR, 0.85);

const MENU_WIDTH = 250;
const MENU_PADDING = 8;
const ROW_HEIGHT = 40;
const MIN_ROW_HEIGHT = 26; // 開關與 −、＋ 高 24，再矮就擠在一起
// 選單下緣離控制列底部的距離：平常讓出進度條上方的預覽圖；播放器矮的時候靠近一點，高度留給選單
const MENU_BOTTOM = 100;
const MENU_BOTTOM_SHORT = 60;
const MENU_GAP = 8; // 選單和播放器的邊至少隔這麼遠

/**
 * 算出選單怎麼擺才放得進播放器。播放器夠大時和原本一樣（離控制列 100、每列高 40）；
 * 視窗窄的時候播放器只有三百多高，以前選單上面幾列被切掉、按不到：先往下靠、把每一列壓矮，
 * 還是放不下才讓上面幾列用捲的，最下面那一行（CC 沒開、為什麼沒有字幕）一直看得到。
 *
 * @param {object} size
 * @param {{top: number, right: number, height: number}} size.player 播放器的外框。
 * @param {{left: number, bottom: number}} size.anchor 選單定位用的外框（控制列上的 Cocogo 按鈕）。
 * @param {number} size.footerHeight 最下面幾行（金鑰提示、字幕狀況）的高度。
 * @param {number} size.rowCount 上面有幾列。
 * @returns {{left: number, bottom: number, rowHeight: number, rowsMaxHeight: number|null}}
 */
export function fitMenuInPlayer({ player, anchor, footerHeight, rowCount }) {
  const natural = {
    left: 0,
    bottom: MENU_BOTTOM,
    rowHeight: ROW_HEIGHT,
    rowsMaxHeight: null,
  };
  if (!player.height) return natural;

  // Cocogo 按鈕太靠右時往左移，不會被播放器的右邊切掉
  const left = Math.min(
    0,
    player.right - MENU_GAP - MENU_WIDTH - MENU_PADDING * 2 - anchor.left
  );
  const spaceForRows = (bottom) =>
    anchor.bottom -
    bottom -
    player.top -
    MENU_GAP -
    MENU_PADDING * 2 -
    footerHeight;
  if (spaceForRows(MENU_BOTTOM) >= rowCount * ROW_HEIGHT) {
    return { ...natural, left };
  }

  const space = spaceForRows(MENU_BOTTOM_SHORT);
  const rowHeight = Math.min(
    ROW_HEIGHT,
    Math.max(MIN_ROW_HEIGHT, Math.floor(space / rowCount))
  );
  return {
    left,
    bottom: MENU_BOTTOM_SHORT,
    rowHeight,
    // 至少留兩列，播放器再小也看得出可以捲
    rowsMaxHeight:
      rowHeight * rowCount > space ? Math.max(rowHeight * 2, space) : null,
  };
}

/**
 * 選單開著時照播放器的大小擺（進出全螢幕、縮放視窗時重算）。
 *
 * @returns {{menuRef: object, rowsRef: object, footerRef: object, fit: object}}
 */
function useFitInPlayer() {
  const menuRef = useRef(null);
  const rowsRef = useRef(null);
  const footerRef = useRef(null);
  const [fit, setFit] = useState(() =>
    fitMenuInPlayer({ player: { height: 0 } })
  );

  const measure = useCallback(() => {
    const player = menuRef.current?.closest(".html5-video-player");
    const anchor = menuRef.current?.closest(".kiss-subtitle-controls");
    if (!player || !anchor) return;
    const next = fitMenuInPlayer({
      player: player.getBoundingClientRect(),
      anchor: anchor.getBoundingClientRect(),
      footerHeight: footerRef.current.getBoundingClientRect().height,
      rowCount: rowsRef.current.children.length,
    });
    // 一樣就不重畫：這個函式每次畫完都會跑一次
    setFit((prev) =>
      Object.keys(next).every((key) => next[key] === prev[key]) ? prev : next
    );
  }, []);

  // 最下面那幾行的字變長、變短時也要重算
  useLayoutEffect(measure);

  useLayoutEffect(() => {
    const player = menuRef.current?.closest(".html5-video-player");
    if (!player || typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(player);
    return () => observer.disconnect();
  }, [measure]);

  return { menuRef, rowsRef, footerRef, fit };
}

/**
 * Label 组件 - 单行文本溢出省略包装标签
 *
 * @param {object} props
 * @param {React.ReactNode} props.children - 标签子节点文本内容
 */
function Label({ children }) {
  return (
    <div
      style={{
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
      }}
    >
      {children}
    </div>
  );
}

/**
 * MenuItem 组件 - 菜单单项卡片包装器
 * 支持鼠标悬浮 (hover) 时的背景色渐变高亮（文字維持不透明，滑鼠移上去只換底色）
 *
 * @param {object} props
 * @param {React.ReactNode} props.children - 子元素内容
 * @param {Function} props.onClick - 点击事件回调
 * @param {boolean} [props.disabled=false] - 是否禁用点击
 * @param {string} [props.role] - 輔助技術看到的角色（開關列是 "switch"）
 * @param {boolean} [props.ariaChecked] - 開關目前的狀態
 * @param {Function} [props.onKeyDown] - 鍵盤操作；有給才放進 Tab 順序（見 Switch）
 */
function MenuItem({
  children,
  onClick,
  disabled = false,
  role,
  ariaChecked,
  onKeyDown,
}) {
  const [hover, setHover] = useState(false);
  // 可以用鍵盤操作的列：Tab 走得到，焦點停在上面時和滑鼠移上去一樣換底色
  const keyboard = typeof onKeyDown === "function";

  return (
    <div
      role={role}
      aria-checked={ariaChecked}
      aria-disabled={keyboard && disabled ? true : undefined}
      tabIndex={keyboard ? (disabled ? -1 : 0) : undefined}
      onKeyDown={onKeyDown}
      onFocus={keyboard ? () => setHover(true) : undefined}
      onBlur={keyboard ? () => setHover(false) : undefined}
      style={{
        display: "flex",
        justifyContent: "space-between",
        alignItems: "center",
        padding: "0px 8px",
        background: `rgba(255, 255, 255, ${hover ? 0.1 : 0})`,
        cursor: disabled ? "default" : "pointer",
        transition: "background 0.2s",
        borderRadius: 5,
      }}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      onClick={onClick}
    >
      {children}
    </div>
  );
}

/**
 * Switch 组件 - 开关 (Toggle Switch) 菜单组件
 *
 * @param {object} props
 * @param {string} props.label - 开关文本标题
 * @param {string} props.name - 配置表单中的字段 Key 名
 * @param {boolean} props.value - 当前开关状态值 (true 为开启，false 为关闭)
 * @param {Function} props.onChange - 开关改变时的回调通知
 * @param {boolean} props.disabled - 是否禁用该开关
 */
function Switch({ label, name, value, onChange, disabled }) {
  // REVIEW: 这里的 handleClick 依赖了 value。当每次开关被点击切换时，value 会随之改变，
  // 导致该 useCallback 重新生成并返回新的函数引用，使得 useCallback 并没有起到缓存函数引用的效果。
  // 🔒 只認使用者真的按的（滑鼠或鍵盤）：網頁自己派送的假事件不能改設定
  const handleClick = useCallback(
    (event) => {
      if (disabled || !isTrustedEvent(event)) return;

      // 点击时状态取反派发
      onChange({ name, value: !value });
    },
    [disabled, onChange, name, value]
  );

  // 鍵盤使用者也要能切換（例如按了字幕清單的「×」之後，從這裡再打開清單）：
  // Enter／空白鍵和點一下一樣。按鍵不再往外傳，否則空白鍵也會被 YouTube 當成播放／暫停
  const handleKeyDown = useCallback(
    (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      event.stopPropagation();
      handleClick(event);
    },
    [handleClick]
  );

  return (
    <MenuItem
      onClick={handleClick}
      disabled={disabled}
      role="switch"
      ariaChecked={Boolean(value)}
      onKeyDown={handleKeyDown}
    >
      <Label>{label}</Label>
      {/* 开关轨道 (Track) */}
      <div
        style={{
          width: 40,
          height: 24,
          borderRadius: 12,
          background: value ? SWITCH_TRACK_ON : "rgba(255,255,255,.3)",
          position: "relative",
        }}
      >
        {/* 开关滑块 (Thumb) */}
        <div
          style={{
            width: 20,
            height: 20,
            borderRadius: 10,
            position: "absolute",
            left: 2,
            top: 2,
            background: "rgba(255,255,255,.9)",
            transform: `translateX(${value ? 16 : 0}px)`,
          }}
        ></div>
      </div>
    </MenuItem>
  );
}

/**
 * Select 组件 - 下拉选择菜单组件 (Select Component)
 *
 * @param {object} props
 * @param {string} props.label - 下拉标题文本
 * @param {string} props.name - 表单字段 Key 名
 * @param {*} props.value - 当前选中的值
 * @param {Array<object>} props.options - 下拉选项数组，每一项为 { value, label }
 * @param {Function} props.onChange - 选项改变时的回调
 * @param {boolean} props.disabled - 是否禁用下拉框
 */
function Select({ label, name, value, options, onChange, disabled }) {
  const [isOpen, setIsOpen] = useState(false); // 控制下拉菜单面板的展开/收起状态

  // 查找当前被选中的选项，若没匹配到则回退至第一个可选项以做安全兜底
  const selectedOption = useMemo(
    () => options.find((opt) => opt.value === value) || options[0],
    [options, value]
  );

  // 切换下拉菜单展开收起。🔒 只認使用者真的按的：選了 AI 服務會馬上送出請求，用的是使用者的金鑰
  const handleToggle = useCallback(
    (event) => {
      if (disabled || !isTrustedEvent(event)) return;
      setIsOpen((prev) => !prev);
    },
    [disabled]
  );

  // 选中下拉具体选项时，派发 onChange 事件，随后关闭下拉选择面板
  const handleSelect = useCallback(
    (event, optionValue) => {
      if (!isTrustedEvent(event)) return;
      onChange({ name, value: optionValue });
      setIsOpen(false);
    },
    [onChange, name]
  );

  return (
    <div style={{ position: "relative" }}>
      <MenuItem onClick={handleToggle} disabled={disabled}>
        <Label>{label}</Label>
        <div
          style={{
            fontSize: 12,
            color: SELECT_VALUE_COLOR,
            maxWidth: 130,
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
          }}
        >
          {selectedOption?.label || ""}
        </div>
      </MenuItem>
      {/* 下拉浮出面板 */}
      {isOpen && (
        <div
          style={{
            position: "absolute",
            right: 0,
            top: "100%",
            background: "rgba(0,0,0,.8)",
            borderRadius: 5,
            minWidth: 250,
            maxHeight: 200,
            overflow: "auto",
            zIndex: 1000,
            marginTop: 4,
          }}
        >
          {options.map((option) => (
            <div
              key={option.value}
              onClick={(event) => handleSelect(event, option.value)}
              style={{
                padding: "8px 12px",
                cursor: "pointer",
                background:
                  option.value === value ? OPTION_SELECTED_BG : "transparent",
                opacity: option.value === value ? 1 : 0.8,
                transition: "all 0.2s",
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.background = "rgba(255,255,255,.1)";
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.background =
                  option.value === value ? OPTION_SELECTED_BG : "transparent";
              }}
            >
              {option.label}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// 只攔 Enter 與空白鍵：按鈕按下去的動作由瀏覽器自己送出 click，這裡不取消；
// 但不能再往外傳，否則空白鍵也會被 YouTube 當成播放／暫停。其他按鍵（F、M…）照常給 YouTube
const keepPressFromPlayer = (event) => {
  if (event.key === "Enter" || event.key === " ") event.stopPropagation();
};

/**
 * ActionButton 组件 - 選單裡一整列的按鈕（目前只有「CC 沒開，按這裡打開」）。
 *
 * @param {object} props
 * @param {React.ReactNode} props.children - 按鈕文字
 * @param {Function} props.onPress - 使用者真的按下去時呼叫；網頁自己派送的假點擊不算
 */
function ActionButton({ children, onPress }) {
  const [active, setActive] = useState(false);

  return (
    <button
      type="button"
      onClick={(event) => {
        if (isTrustedEvent(event)) onPress?.();
      }}
      onKeyDown={keepPressFromPlayer}
      onKeyUp={keepPressFromPlayer}
      onMouseEnter={() => setActive(true)}
      onMouseLeave={() => setActive(false)}
      onFocus={() => setActive(true)}
      onBlur={() => setActive(false)}
      style={{
        display: "block",
        width: "100%",
        margin: 0,
        padding: "10px 8px",
        border: 0,
        borderRadius: 5,
        background: active ? ACTION_BG_ACTIVE : ACTION_BG,
        color: "#fff",
        cursor: "pointer",
        font: "inherit",
        lineHeight: "20px",
        textAlign: "center",
        transition: "background 0.2s",
      }}
    >
      {children}
    </button>
  );
}

/**
 * StepButton 组件 - 「字幕大小」左右的 −、＋。
 * 到頂、到底時用 aria-disabled 而不是 disabled：按到最後一格的那一刻按鈕變成 disabled 的話，
 * 瀏覽器會把焦點丟掉，鍵盤使用者不知道自己在哪裡。
 *
 * @param {object} props
 * @param {string} props.label - 念給螢幕閱讀器聽的名稱
 * @param {string} props.path - 圖示的 SVG 路徑
 * @param {boolean} props.disabled - 沒有下一格了
 * @param {Function} props.onPress - 使用者真的按下去時呼叫；網頁自己派送的假點擊不算
 */
function StepButton({ label, path, disabled, onPress }) {
  const [active, setActive] = useState(false);

  return (
    <button
      type="button"
      aria-label={label}
      aria-disabled={disabled || undefined}
      onClick={(event) => {
        if (!disabled && isTrustedEvent(event)) onPress();
      }}
      onKeyDown={keepPressFromPlayer}
      onKeyUp={keepPressFromPlayer}
      onMouseEnter={() => setActive(true)}
      onMouseLeave={() => setActive(false)}
      onFocus={() => setActive(true)}
      onBlur={() => setActive(false)}
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        width: 36,
        height: 24,
        margin: 0,
        padding: 0,
        border: 0,
        borderRadius: 12,
        background: `rgba(255,255,255,${active && !disabled ? 0.35 : 0.2})`,
        color: "#fff",
        cursor: disabled ? "default" : "pointer",
        opacity: disabled ? 0.4 : 1,
        transition: "background 0.2s",
      }}
    >
      <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
        <path
          d={path}
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
        />
      </svg>
    </button>
  );
}

/**
 * CaptionSize 组件 - 調字幕大小：按一下畫面上的字幕馬上變，中間寫出現在的大小。
 *
 * @param {object} props
 * @param {Function} props.i18n - 介面文字函式
 * @param {number} props.zoom - 現在的倍率（見 captionZoom.js）
 * @param {Function} props.onChange - 換成新的倍率
 */
function CaptionSize({ i18n, zoom, onChange }) {
  const smaller = stepCaptionZoom(zoom, -1);
  const larger = stepCaptionZoom(zoom, 1);

  return (
    <div
      role="group"
      aria-label={i18n("subtitle_size")}
      style={{
        display: "flex",
        justifyContent: "space-between",
        alignItems: "center",
        padding: "0px 8px",
      }}
    >
      <Label>{i18n("subtitle_size")}</Label>
      <div style={{ display: "flex", alignItems: "center", flexShrink: 0 }}>
        <StepButton
          label={i18n("subtitle_size_smaller")}
          path="M3 8h10"
          disabled={smaller === null}
          onPress={() => onChange?.(smaller)}
        />
        <span
          aria-live="polite"
          style={{ minWidth: 48, textAlign: "center", fontSize: 14 }}
        >
          {formatCaptionZoom(zoom)}
        </span>
        <StepButton
          label={i18n("subtitle_size_larger")}
          path="M3 8h10M8 3v10"
          disabled={larger === null}
          onPress={() => onChange?.(larger)}
        />
      </div>
    </div>
  );
}

/**
 * 沒有給狀況時，照進度推出要說哪一句。
 *
 * @param {number} progressed 處理進度百分比。
 * @returns {{kind: string}}
 */
const statusFromProgress = (progressed) => {
  if (progressed >= 100) return { kind: CAPTION_READY };
  return { kind: progressed > 0 ? CAPTION_PROCESSING : CAPTION_WAITING };
};

/**
 * 可能比選單寬的說明怎麼換行：兩行長短接近，只在標點和空白換，不把「中文」「있습니다」拆成兩半。
 * 日文沒有空白、句子又長，這樣會從詞的中間斷開，改成請瀏覽器照詞換行（選單要標 lang 才有用）。
 *
 * @param {string} [uiLang] 介面語言代碼，例如 "zh_TW"。
 * @returns {object} 行內樣式；會傳給裡面的按鈕。
 */
const wrapStyle = (uiLang) => ({
  textWrap: "balance",
  wordBreak: uiLang === "ja" ? "auto-phrase" : "keep-all",
  overflowWrap: "anywhere",
});

/**
 * CaptionStatus 组件 - 選單最下面那一行：雙語字幕準備好了沒有；沒有的話說清楚原因，
 * CC 沒開時直接做成按鈕。只有真的在處理時才帶百分比（以前「等待字幕中 [0%]」看起來像還在跑）。
 * 說明可能比選單寬，允許換行。
 *
 * @param {object} props
 * @param {Function} props.i18n - 介面文字函式
 * @param {string} [props.uiLang] - 介面語言代碼，換行的方式跟著它
 * @param {{kind: string, lang?: string, hasOtherLang?: boolean, reasonKey?: string, lines?: string[]}} [props.status]
 *   現在的狀況（見 captionStatus.js）
 * @param {number} props.progressed - 處理進度百分比 (0 - 100)
 * @param {Function} [props.onTurnOnCc] - 使用者按了「按這裡打開」
 */
function CaptionStatus({ i18n, uiLang, status, progressed, onTurnOnCc }) {
  const { kind, lang, hasOtherLang, reasonKey, lines } =
    status || statusFromProgress(progressed);
  const isError = kind === CAPTION_FAILED || kind === CAPTION_STOPPED;

  let content;
  if (kind === CAPTION_CC_OFF) {
    content = (
      <ActionButton onPress={onTurnOnCc}>
        {i18n("subtitles_cc_off")}
      </ActionButton>
    );
  } else if (kind === CAPTION_NONE) {
    content = i18n("subtitles_none");
  } else if (kind === CAPTION_SAME_LANG) {
    content = (
      <>
        <div>
          {lang
            ? i18n("subtitles_already_target_lang").replace(
                "{lang}",
                () => lang
              )
            : i18n("subtitle_same_lang")}
        </div>
        {hasOtherLang && <div>{i18n("subtitles_pick_other_lang")}</div>}
      </>
    );
  } else if (kind === CAPTION_FAILED) {
    content = (
      <>
        <div>{i18n("subtitle_load_failed")}</div>
        {reasonKey && <div>{i18n(reasonKey)}</div>}
      </>
    );
  } else if (kind === CAPTION_STOPPED) {
    content = lines.map((line) => <div key={line}>{line}</div>);
  } else if (kind === CAPTION_PROCESSING) {
    content = `${i18n("processing_subtitles")} [${progressed}%]`;
  } else if (kind === CAPTION_READY) {
    content = i18n("subtitles_ready");
  } else {
    content = i18n("waiting_subtitles");
  }

  return (
    <div
      role="status"
      style={{
        ...wrapStyle(uiLang),
        ...(kind === CAPTION_CC_OFF
          ? { marginTop: 4 }
          : { padding: "10px 8px", lineHeight: "20px", opacity: 0.8 }),
        ...(isError && { color: KEY_NOTICE_ERROR_COLOR }),
      }}
    >
      {content}
    </div>
  );
}

/**
 * Menus 组件 - 视频字幕设置快捷快捷菜单浮动面板组件
 * 用于在视频网页播放器上层叠展示，控制 AI 智能分句、AI 上下文增强、双语显示等配置项
 *
 * @param {object} props
 * @param {Function} props.i18n - 国际化翻译转换函数
 * @param {string} [props.uiLang] - 介面語言代碼：標在選單上，字型、換行與螢幕閱讀器的發音才對
 * @param {object} props.formData - 表单绑定配置数据对象
 * @param {number} [props.progressed=0] - 字幕处理/下载进度百分比数值 (0 - 100)
 * @param {Function} props.updateSetting - 更新全局/字幕配置项的回调函数
 * @param {Array<object>} props.transApis - 系统当前配置的翻译 API 列表
 * @param {{text: string, isError: boolean}|null} [props.keyNotice] - 字幕翻譯的服務沒有金鑰時的標示：
 *   改用 Google 翻譯（isError false）或不送出（isError true），文字由 YouTubeCaptionProvider 產生
 * @param {object} [props.captionStatus] - 雙語字幕現在的狀況（見 CaptionStatus 的 status）
 * @param {Function} [props.onTurnOnCc] - 使用者按了「CC 字幕沒開，按這裡打開」
 * @param {number} [props.captionZoom] - 字幕現在的大小（倍率，見 captionZoom.js）
 * @param {Function} [props.onCaptionZoomChange] - 使用者按了「字幕大小」的 − 或 ＋，參數是新的倍率
 */
export function Menus({
  i18n,
  uiLang,
  formData,
  progressed = 0,
  updateSetting,
  transApis,
  keyNotice = null,
  captionStatus,
  onTurnOnCc,
  captionZoom,
  onCaptionZoomChange,
}) {
  const { menuRef, rowsRef, footerRef, fit } = useFitInPlayer();

  // 当快捷菜单的任何子选项发生更改时，统一向上层派发更新事件
  const handleChange = useCallback(
    ({ name, value }) => {
      updateSetting({ name, value });
    },
    [updateSetting]
  );

  // 过滤并计算出当前所有未禁用的翻译 API 列表，用于 UI 下拉列表展示
  const enabledApis = useMemo(
    () => (transApis || []).filter((api) => !api.isDisabled),
    [transApis]
  );

  // 进一步过滤出其中属于 AI 大语言模型翻译类型的 API
  const aiEnabledApis = useMemo(
    () => enabledApis.filter((api) => API_SPE_TYPES.ai.has(api.apiType)),
    [enabledApis]
  );

  // 构造 AI 智能断句服务下拉列表选项 (若没有启用的 AI 接口，则下拉项仅有禁用)
  const segOptions = useMemo(() => {
    const options = [{ value: "-", label: i18n("disable") || "禁用" }];
    aiEnabledApis.forEach((api) => {
      options.push({ value: api.apiSlug, label: api.apiName });
    });
    return options;
  }, [aiEnabledApis, i18n]);

  // 构造 AI 视频上下文增强服务下拉列表选项 (若没有启用的 AI 接口，则下拉项仅有禁用)
  const aiContextOptions = useMemo(() => {
    const options = [{ value: "-", label: i18n("disable") || "禁用" }];
    aiEnabledApis.forEach((api) => {
      options.push({ value: api.apiSlug, label: api.apiName });
    });
    return options;
  }, [aiEnabledApis, i18n]);

  // 从表单配置对象中解构出字幕交互相关的控制值
  const {
    segSlug, // 选中的智能断句大模型 apiSlug
    skipAd, // 是否开启自动跳过广告
    isBilingual, // 是否采用双语对照视图显示
    blurTranslation, // 是否启用模糊隐藏译文，悬浮时显示的背词模式
    showOrigin, // 是否显示视频平台原生字幕（即关闭本插件的双语字幕渲染模式）
    aiContextSlug, // 选中的上下文增强服务 apiSlug
    listVisible, // 影片旁的字幕清單現在有沒有顯示
  } = formData;

  return (
    <div
      ref={menuRef}
      lang={toDocumentLang(uiLang)}
      style={{
        position: "absolute",
        left: fit.left,
        bottom: fit.bottom,
        background: MENU_BG,
        width: MENU_WIDTH,
        lineHeight: `${fit.rowHeight}px`,
        fontSize: 16,
        padding: MENU_PADDING,
        borderRadius: 5,
      }}
    >
      <div
        ref={rowsRef}
        style={
          fit.rowsMaxHeight === null
            ? undefined
            : {
                maxHeight: fit.rowsMaxHeight,
                overflowX: "hidden",
                overflowY: "auto",
                // 捲到底時不要換成捲網頁
                overscrollBehavior: "contain",
              }
        }
      >
        {/* 智能断句下拉项：若可用 AI 大模型数量为 0 时禁用下拉 */}
        <Select
          onChange={handleChange}
          name="segSlug"
          value={segSlug || "-"}
          options={segOptions}
          label={i18n("ai_segmentation")}
          disabled={segOptions.length <= 1}
        />
        {/* 视频上下文增强下拉项：通过 AI 预分析视频内容，帮助更准确地进行专业词汇翻译 */}
        <Select
          onChange={handleChange}
          name="aiContextSlug"
          value={aiContextSlug || "-"}
          options={aiContextOptions}
          label={i18n("ai_enhanced_context")}
          disabled={aiContextOptions.length <= 1}
        />
        {/* 双语对照显示开关 */}
        <Switch
          onChange={handleChange}
          name="isBilingual"
          value={isBilingual}
          label={i18n("is_bilingual_view")}
        />
        {/* 译文模糊背词开关 */}
        <Switch
          onChange={handleChange}
          name="blurTranslation"
          value={blurTranslation}
          label={i18n("is_blur_translation")}
        />
        {/* 字幕大小：和拖好的位置一起只記在這台裝置，不寫進設定 */}
        <CaptionSize
          i18n={i18n}
          zoom={captionZoom}
          onChange={onCaptionZoomChange}
        />
        {/* 是否还原原生字幕显示开关 */}
        <Switch
          onChange={handleChange}
          name="showOrigin"
          value={showOrigin}
          label={i18n("show_origin_subtitle")}
        />
        {/* 字幕清單開關：按了清單的「×」之後從這裡再打開。只記在這個分頁，不寫進設定 */}
        <Switch
          onChange={handleChange}
          name="listVisible"
          value={listVisible}
          label={i18n("show_subtitle_list")}
        />
        {/* 广告跳过开关 */}
        <Switch
          onChange={handleChange}
          name="skipAd"
          value={skipAd}
          label={i18n("is_skip_ad")}
        />
      </div>
      {/* flow-root：把裡面的外距算進高度，useFitInPlayer 才量得準 */}
      <div ref={footerRef} style={{ display: "flow-root" }}>
        {/* 字幕翻譯的服務沒有金鑰：標出實際改用 Google 翻譯，或文字不會送出。可能比選單寬，允許換行 */}
        {keyNotice && (
          <div
            role="note"
            style={{
              padding: "4px 8px",
              lineHeight: "20px",
              fontSize: 14,
              opacity: 0.9,
              // 一般情況沿用選單的白字；不會送出時才改成淺紅
              ...(keyNotice.isError && { color: KEY_NOTICE_ERROR_COLOR }),
            }}
          >
            {keyNotice.text}
          </div>
        )}
        {/* 字幕的狀況。原本這行是「下載字幕」按鈕：Chrome 線上應用程式商店可能把下載字幕
            視為協助下載受著作權保護的內容，2026-12 起只說明狀況、不提供下載 */}
        <CaptionStatus
          i18n={i18n}
          uiLang={uiLang}
          status={captionStatus}
          progressed={progressed}
          onTurnOnCc={onTurnOnCc}
        />
      </div>
    </div>
  );
}
