import { useCallback, useMemo, useState } from "react";
import { alpha } from "@mui/material/styles";
import { API_SPE_TYPES } from "../config";
import { BRAND_COLOR } from "../config/brand";

// 選單疊在影片上方的深色底，強調色一律取自品牌色票（取代殘留的舊 KISS 藍）
const SWITCH_TRACK_ON = alpha(BRAND_COLOR, 0.8);
const OPTION_SELECTED_BG = alpha(BRAND_COLOR, 0.3);
// 不會送出翻譯的提示：深色半透明底上看得清楚的淺紅
const KEY_NOTICE_ERROR_COLOR = "#ffb4ab";
// 選單疊在影片上，畫面全白時也要讀得清楚（對比至少 4.5:1）：底色夠深，文字不再靠半透明變淡
const MENU_BG = "rgba(0,0,0,.85)";
// 下拉選單目前選的值：比標題淡一點的淺灰，不透明
const SELECT_VALUE_COLOR = "#c8c8c8";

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
  const handleClick = useCallback(() => {
    if (disabled) return;

    // 点击时状态取反派发
    onChange({ name, value: !value });
  }, [disabled, onChange, name, value]);

  // 鍵盤使用者也要能切換（例如按了字幕清單的「×」之後，從這裡再打開清單）：
  // Enter／空白鍵和點一下一樣。按鍵不再往外傳，否則空白鍵也會被 YouTube 當成播放／暫停
  const handleKeyDown = useCallback(
    (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      event.stopPropagation();
      handleClick();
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

  // 切换下拉菜单展开收起
  const handleToggle = useCallback(() => {
    if (disabled) return;
    setIsOpen((prev) => !prev);
  }, [disabled]);

  // 选中下拉具体选项时，派发 onChange 事件，随后关闭下拉选择面板
  const handleSelect = useCallback(
    (optionValue) => {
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
              onClick={() => handleSelect(option.value)}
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

/**
 * Menus 组件 - 视频字幕设置快捷快捷菜单浮动面板组件
 * 用于在视频网页播放器上层叠展示，控制 AI 智能分句、AI 上下文增强、双语显示等配置项
 *
 * @param {object} props
 * @param {Function} props.i18n - 国际化翻译转换函数
 * @param {object} props.formData - 表单绑定配置数据对象
 * @param {number} [props.progressed=0] - 字幕处理/下载进度百分比数值 (0 - 100)
 * @param {Function} props.updateSetting - 更新全局/字幕配置项的回调函数
 * @param {Array<object>} props.transApis - 系统当前配置的翻译 API 列表
 * @param {{text: string, isError: boolean}|null} [props.keyNotice] - 字幕翻譯的服務沒有金鑰時的標示：
 *   改用 Google 翻譯（isError false）或不送出（isError true），文字由 YouTubeCaptionProvider 產生
 */
export function Menus({
  i18n,
  formData,
  progressed = 0,
  updateSetting,
  transApis,
  keyNotice = null,
}) {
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

  // 根据当前字幕处理/翻译进度值，动态计算快捷菜单底部的下载按钮状态文案
  const status = useMemo(() => {
    if (progressed === 0) return i18n("waiting_subtitles");
    if (progressed === 100) return i18n("subtitles_ready");
    return i18n("processing_subtitles");
  }, [progressed, i18n]);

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
      style={{
        position: "absolute",
        left: 0,
        bottom: 100,
        background: MENU_BG,
        width: 250,
        lineHeight: "40px",
        fontSize: 16,
        padding: 8,
        borderRadius: 5,
      }}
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
      {/* 字幕處理進度。原本這行是「下載字幕」按鈕：Chrome 線上應用程式商店可能把下載字幕
          視為協助下載受著作權保護的內容，2026-12 起只顯示進度、不提供下載 */}
      <div role="status" style={{ padding: "0px 8px", opacity: 0.8 }}>
        <Label>{`${status} [${progressed}%]`}</Label>
      </div>
    </div>
  );
}
