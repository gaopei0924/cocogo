import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Link as RouterLink } from "react-router-dom";
import Box from "@mui/material/Box";
import IconButton from "@mui/material/IconButton";
import InputBase from "@mui/material/InputBase";
import Paper from "@mui/material/Paper";
import Typography from "@mui/material/Typography";
import { alpha } from "@mui/material/styles";
import ClearIcon from "@mui/icons-material/Clear";
import CloseIcon from "@mui/icons-material/Close";
import SearchIcon from "@mui/icons-material/Search";
import { newI18n } from "../../config";
import { useI18n } from "../../hooks/I18n";
import { useSetting } from "../../hooks/Setting";
import { isExt } from "../../libs/client";
import { revealSetting } from "./revealSetting";
import { createSettingsSearch, matchRange } from "./searchSettings";
import { settingPath, staysOnPage } from "./settingsIndex";

// 正在打字或正在操作選單、對話框時，「/」就只是一個字，不拿來叫出搜尋
const TYPING_SELECTOR = [
  "textarea",
  "select",
  "[contenteditable='']",
  "[contenteditable='true']",
  "[role='dialog']",
  "[role='listbox']",
  "[role='menu']",
  "input:not([type='checkbox']):not([type='radio']):not([type='button'])",
].join(",");

// 只給螢幕閱讀器念、畫面上看不到的文字
const SCREEN_READER_ONLY_SX = {
  position: "absolute",
  width: "1px",
  height: "1px",
  overflow: "hidden",
  clipPath: "inset(50%)",
  whiteSpace: "nowrap",
};

const INPUT_SX = (theme) => ({
  flex: 1,
  minWidth: 0,
  height: 34,
  px: 1.25,
  fontSize: 14,
  borderRadius: "8px",
  border: `1px solid ${theme.palette.divider}`,
  backgroundColor: alpha(theme.palette.text.primary, 0.04),
  transition: "border-color .2s ease, background-color .2s ease",
  "&:hover": { borderColor: theme.palette.primary.main },
  "&.Mui-focused": {
    borderColor: theme.palette.primary.main,
    backgroundColor: theme.palette.background.paper,
  },
  // 外框已經用邊線顯示焦點，裡面的輸入框不用再畫一圈
  "& input:focus-visible": { outline: "none" },
});

const RESULT_SX = (theme) => ({
  display: "flex",
  alignItems: "center",
  gap: 1.5,
  px: 1.25,
  py: 0.75,
  borderRadius: "8px",
  color: "text.primary",
  textDecoration: "none",
  cursor: "pointer",
  "&[aria-selected='true']": {
    backgroundColor: alpha(
      theme.palette.primary.main,
      theme.palette.mode === "dark" ? 0.18 : 0.1
    ),
  },
});

/**
 * 是不是「/」。注音輸入法開著時，同一顆鍵的 key 是「ㄥ」，改看按的是哪一顆。
 * @param {KeyboardEvent} event
 * @returns {boolean}
 */
const isSlashKey = ({ key, code }) =>
  key === "/" || (code === "Slash" && key?.length === 1 && key > "\u007f");

/**
 * 選字中的按鍵（注音、拼音）：Enter 是選字，方向鍵是換候選字，都不是在操作清單。
 * @param {React.KeyboardEvent} event
 * @returns {boolean}
 */
const isComposing = (event) =>
  event.nativeEvent.isComposing || event.keyCode === 229;

// 目前在哪一頁（HashRouter）。直接讀網址，沒有結果時就不必依賴路由元件
const readPathname = () =>
  window.location.hash.replace(/^#/, "").split("?")[0] || "/";

/**
 * 結果的標題，符合的字加粗。靠同義詞找到的沒有對應的字，照原樣顯示。
 */
function ResultTitle({ title, query }) {
  const range = matchRange(title, query);
  if (!range) {
    return title;
  }
  const [from, to] = range;
  return (
    <>
      {title.slice(0, from)}
      <Box
        component="mark"
        sx={{ color: "primary.main", bgcolor: "transparent", fontWeight: 700 }}
      >
        {title.slice(from, to)}
      </Box>
      {title.slice(to)}
    </>
  );
}

/**
 * 一筆結果：圖示、名稱、它在哪裡。
 *
 * 平常是真的連結，Enter 也是點那個連結：「API 設定」還沒儲存時的提醒（useInAppLinkGuard.js）只攔得到
 * 連結的點擊，也才能按著 ⌘／Ctrl 開到新分頁。留在原地就能標出來的（staysOnPage）則不換網址。
 */
function SearchResult({ item, query, staysHere, ...optionProps }) {
  const { Icon, title, place } = item;
  const content = (
    <>
      <Icon fontSize="small" sx={{ color: "text.secondary" }} />
      <Box sx={{ minWidth: 0, flex: 1 }}>
        <Typography variant="body2" sx={{ overflowWrap: "anywhere" }}>
          <ResultTitle title={title} query={query} />
        </Typography>
        <Typography variant="caption" component="div" color="text.secondary">
          {place}
        </Typography>
      </Box>
    </>
  );
  const props = { ...optionProps, role: "option", tabIndex: -1, sx: RESULT_SX };

  return staysHere ? (
    <Box {...props}>{content}</Box>
  ) : (
    <Box {...props} component={RouterLink} to={settingPath(item)}>
      {content}
    </Box>
  );
}

/**
 * 設定頁頁首的「搜尋設定」：打字就列出符合的設定與它在哪一頁，選了就跳過去
 * （捲過去並標出那一格見 SettingFocus.js）。打的字只留在畫面上，不儲存也不送出。
 */
export default function SettingsSearch() {
  const i18n = useI18n();
  const {
    setting: { uiLang, transApis },
  } = useSetting();
  const search = useMemo(
    () => createSettingsSearch({ i18n: newI18n(uiLang), isExt, transApis }),
    [uiLang, transApis]
  );

  // text 是輸入框裡的字，query 是拿去找的字；選字還沒完成時兩個會不一樣
  const [text, setText] = useState("");
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  // 視窗很窄時平常只有放大鏡，按了才展開成蓋住頁首的一列
  const [expanded, setExpanded] = useState(false);

  const rootRef = useRef(null);
  const inputRef = useRef(null);
  const toggleRef = useRef(null);
  const listId = useId();

  const hasQuery = Boolean(query.trim());
  const results = useMemo(() => search(query), [search, query]);
  const showResults = open && results.length > 0;
  const optionId = (index) => `${listId}-${index}`;
  const pathname = readPathname();

  const startSearch = (value) => {
    setQuery(value);
    setActiveIndex(0);
    setOpen(true);
  };

  const handleChange = (event) => {
    const { value } = event.target;
    setText(value);
    // 選字還沒完成（後面還有注音符號、拼音字母）時清單先不動，免得一直跳；
    // 已經看得出要找什麼（注音自動選好字了）就直接列出來，不用先按 Enter
    if (
      !event.nativeEvent.isComposing ||
      search(value, { guess: false }).length > 0
    ) {
      startSearch(value);
    }
  };

  const handleClear = () => {
    setText("");
    startSearch("");
    inputRef.current?.focus();
  };

  const collapse = () => {
    setOpen(false);
    setExpanded(false);
  };

  // 換頁由連結自己處理，這裡只收起清單
  const handleSelect = (item) => {
    collapse();
    // 跳過去之後焦點會移到那一格；只是換頁的話就把焦點放掉，按「/」才能再叫出搜尋
    inputRef.current?.blur();
    if (staysOnPage(item, pathname)) {
      revealSetting(item, { samePage: true });
    }
  };

  const handleArrow = (event) => {
    if (results.length === 0) {
      return;
    }
    event.preventDefault();
    if (!open) {
      setOpen(true);
      return;
    }
    const step = event.key === "ArrowDown" ? 1 : -1;
    setActiveIndex((index) => (index + step + results.length) % results.length);
  };

  const handleEnter = (event) => {
    if (showResults) {
      event.preventDefault();
      document.getElementById(optionId(activeIndex))?.click();
    } else if (hasQuery) {
      setOpen(true);
    }
  };

  // 一次退一步：先收清單，再清掉字，最後離開搜尋框；窄視窗直接收回放大鏡
  const handleEscape = () => {
    if (expanded) {
      collapse();
      toggleRef.current?.focus();
    } else if (open && hasQuery) {
      setOpen(false);
    } else if (text) {
      handleClear();
    } else {
      inputRef.current?.blur();
    }
  };

  const handleKeyDown = (event) => {
    if (isComposing(event)) {
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      handleArrow(event);
    } else if (event.key === "Enter") {
      handleEnter(event);
    } else if (event.key === "Escape") {
      handleEscape();
    }
  };

  // 離開搜尋框（點旁邊、按 Tab、跳出對話框）就收起清單；只是切到別的視窗不算
  const handleBlur = (event) => {
    if (
      document.activeElement !== inputRef.current &&
      !rootRef.current?.contains(event.relatedTarget)
    ) {
      collapse();
    }
  };

  // 上次打的字還留著：清單收著時點進來先全選，直接打就是重新找，不打也能再看一次剛才的結果
  const handleInputClick = (event) => {
    const { selectionStart, selectionEnd } = event.target;
    if (!open && selectionStart === selectionEnd) {
      inputRef.current?.select();
    }
    setOpen(true);
  };

  const showSearch = () => {
    setExpanded(true);
    setOpen(true);
  };

  // 展開之後輸入框才看得到，才放得進焦點
  useEffect(() => {
    if (expanded) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [expanded]);

  // 用方向鍵選到看不見的那一筆時捲過去
  useEffect(() => {
    if (showResults) {
      document
        .getElementById(`${listId}-${activeIndex}`)
        ?.scrollIntoView?.({ block: "nearest" });
    }
  }, [showResults, activeIndex, listId]);

  // 在設定頁任何地方按「/」就到搜尋框
  useEffect(() => {
    const handleSlash = (event) => {
      if (
        !isSlashKey(event) ||
        event.defaultPrevented ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.target?.closest?.(TYPING_SELECTOR)
      ) {
        return;
      }
      event.preventDefault();
      showSearch();
      inputRef.current?.focus();
      inputRef.current?.select();
    };
    document.addEventListener("keydown", handleSlash);
    return () => document.removeEventListener("keydown", handleSlash);
  }, []);

  return (
    <>
      <IconButton
        ref={toggleRef}
        color="inherit"
        aria-label={i18n("settings_search")}
        aria-expanded={expanded}
        onClick={showSearch}
        sx={{ display: { xs: "inline-flex", sm: "none" } }}
      >
        <SearchIcon />
      </IconButton>
      <Box
        ref={rootRef}
        role="search"
        onBlur={handleBlur}
        sx={{
          display: { xs: expanded ? "flex" : "none", sm: "flex" },
          alignItems: "center",
          flex: { sm: "0 1 240px", md: "0 1 420px" },
          position: { xs: "absolute", sm: "relative" },
          inset: { xs: 0, sm: "auto" },
          zIndex: 1,
          px: { xs: 1, sm: 0 },
          bgcolor: { xs: "background.paper", sm: "transparent" },
        }}
      >
        <InputBase
          inputRef={inputRef}
          value={text}
          placeholder={i18n("settings_search")}
          onChange={handleChange}
          onCompositionEnd={(event) => startSearch(event.target.value)}
          onKeyDown={handleKeyDown}
          onClick={handleInputClick}
          startAdornment={
            <SearchIcon
              fontSize="small"
              sx={{ mr: 1, color: "text.secondary" }}
            />
          }
          endAdornment={
            text && (
              <IconButton
                size="small"
                edge="end"
                aria-label={i18n("clear_cache_confirm_action")}
                onClick={handleClear}
              >
                <ClearIcon fontSize="small" />
              </IconButton>
            )
          }
          inputProps={{
            role: "combobox",
            "aria-label": i18n("settings_search"),
            "aria-autocomplete": "list",
            "aria-expanded": showResults,
            "aria-controls": results.length > 0 ? listId : undefined,
            "aria-activedescendant": showResults
              ? optionId(activeIndex)
              : undefined,
            "aria-keyshortcuts": "/",
            autoComplete: "off",
            autoCapitalize: "off",
            spellCheck: false,
            enterKeyHint: "go",
          }}
          sx={INPUT_SX}
        />
        <IconButton
          color="inherit"
          aria-label={i18n("close")}
          onClick={() => {
            collapse();
            toggleRef.current?.focus();
          }}
          sx={{ ml: 0.5, display: { sm: "none" } }}
        >
          <CloseIcon />
        </IconButton>

        {/* 結果有幾筆、沒有結果時的說明，念給螢幕閱讀器聽 */}
        <Box role="status" sx={SCREEN_READER_ONLY_SX}>
          {open &&
            hasQuery &&
            (results.length > 0
              ? i18n("settings_search_count").replace(
                  "{count}",
                  String(results.length)
                )
              : i18n("settings_search_empty"))}
        </Box>

        {/* 收起來時只是藏起來：「還沒儲存」的提醒問完之後，會再點一次同一個連結 */}
        {hasQuery && (
          <Paper
            elevation={8}
            // 按清單（含捲軸）時焦點留在輸入框，清單才不會先收起來
            onMouseDown={(event) => event.preventDefault()}
            sx={{
              display: open ? "block" : "none",
              position: "absolute",
              top: "100%",
              mt: { xs: 0.5, sm: 1 },
              left: { xs: 8, sm: "auto" },
              right: { xs: 8, sm: 0 },
              width: { sm: "100%" },
              minWidth: { sm: 320 },
              maxHeight: "min(70vh, 460px)",
              overflowY: "auto",
              overscrollBehavior: "contain",
              border: 1,
              borderColor: "divider",
            }}
          >
            {results.length > 0 ? (
              <Box
                id={listId}
                role="listbox"
                aria-label={i18n("settings_search")}
                sx={{ p: 0.5 }}
              >
                {results.map((item, index) => (
                  <SearchResult
                    key={item.id}
                    id={optionId(index)}
                    item={item}
                    query={query}
                    staysHere={staysOnPage(item, pathname)}
                    aria-selected={index === activeIndex}
                    onClick={() => handleSelect(item)}
                    onMouseMove={() => setActiveIndex(index)}
                  />
                ))}
              </Box>
            ) : (
              <Typography
                variant="body2"
                color="text.secondary"
                aria-hidden="true"
                sx={{ px: 2, py: 1.5 }}
              >
                {i18n("settings_search_empty")}
              </Typography>
            )}
          </Paper>
        )}
      </Box>
    </>
  );
}
