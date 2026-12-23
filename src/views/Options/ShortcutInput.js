import Stack from "@mui/material/Stack";
import TextField from "@mui/material/TextField";
import IconButton from "@mui/material/IconButton";
import Tooltip from "@mui/material/Tooltip";
import EditIcon from "@mui/icons-material/Edit";
import CheckIcon from "@mui/icons-material/Check";
import ClearIcon from "@mui/icons-material/Clear";
import { useEffect, useState, useRef } from "react";
import { shortcutListener } from "../../libs/shortcut";
import { formatShortcut, shortcutLabels } from "../../libs/shortcutLabel";
import { useI18n } from "../../hooks/I18n";

/**
 * 快捷键录入输入框组件 (ShortcutInput)
 * 允许用户点击编辑按钮后，直接在键盘上按下对应的组合键，自动捕获并录入为快捷键配置
 *
 * 沒按任何鍵就離開（點旁邊、按勾勾）或按 Esc 都保留原本的快速鍵；要清空請按「清除」。
 * 以前按鉛筆會先清空，點旁邊就存成空的；滑鼠懸停翻譯的快速鍵空著代表游標經過就翻譯，
 * 一不小心就會讓每段經過的文字都送去翻譯、花掉 API 額度。
 *
 * 輸入框的 name 是翻譯過的標籤，會跟著介面語言變；要讓搜尋跳得到這一格，用 anchor 給固定的代號
 * （見 settingsIndex.js）。
 */
export default function ShortcutInput({
  value: keys,
  onChange,
  label,
  helperText,
  anchor,
}) {
  // 控制是否处于快捷键录入编辑状态
  const [isEditing, setIsEditing] = useState(false);
  // 录入编辑状态下，临时捕获的组合按键列表
  const [editingKeys, setEditingKeys] = useState([]);
  // 失焦、按勾勾、Esc 可能在同一個事件裡接連發生，用 ref 讀最新的狀態，避免拿到舊的按鍵
  const isEditingRef = useRef(false);
  const editingKeysRef = useRef([]);
  const inputRef = useRef(null);
  const i18n = useI18n();

  const stopEditing = () => {
    isEditingRef.current = false;
    editingKeysRef.current = [];
    setIsEditing(false);
    setEditingKeys([]);
  };

  // 提交录入的快捷键组合并退出编辑；没按任何键就当作取消，保留原本的值
  const commitChanges = () => {
    if (!isEditingRef.current) {
      return;
    }
    const captured = editingKeysRef.current;
    stopEditing();
    if (captured.length > 0) {
      onChange(captured);
    }
  };

  // 失去焦点时，自动将当前录入的键值提交保存
  const handleBlur = () => {
    commitChanges();
  };

  // 点击编辑图标：开始监听键盘输入并聚焦到输入框（原本的值先保留，录到新按键才替换）
  const handleEditClick = () => {
    editingKeysRef.current = [];
    isEditingRef.current = true;
    setEditingKeys([]);
    setIsEditing(true);
  };

  const handleClear = () => {
    onChange([]);
  };

  // 仅在编辑状态下，注册并启动全局快捷键捕获监听器
  useEffect(() => {
    if (!isEditing) {
      return;
    }
    const inputElement = inputRef.current;
    if (inputElement) {
      inputElement.focus();
    }
    // 捕获用户键盘按下的物理键名
    const clearShortcut = shortcutListener((pressedKeys, event) => {
      event.preventDefault();
      event.stopPropagation();
      // 只按 Esc：取消，不把 Esc 錄成快速鍵
      if (pressedKeys.size === 1 && pressedKeys.has("Escape")) {
        stopEditing();
        return;
      }
      editingKeysRef.current = [...pressedKeys];
      setEditingKeys([...pressedKeys]);
    });

    return () => {
      // 退出编辑时必须注销全局监听器，以防影响网页本身的键盘交互
      clearShortcut();
    };
  }, [isEditing]);

  const displayValue = isEditing ? editingKeys : keys || [];
  const formattedValue = formatShortcut(displayValue, shortcutLabels(i18n));
  const hasKeys = Array.isArray(keys) && keys.length > 0;

  return (
    <Stack direction="row" alignItems="flex-start" data-setting={anchor}>
      <TextField
        size="small"
        label={label}
        name={label}
        value={formattedValue}
        placeholder={isEditing ? "" : i18n("shortcut_unset")}
        InputLabelProps={{ shrink: true }}
        fullWidth
        inputRef={inputRef}
        disabled={!isEditing}
        onBlur={handleBlur}
        helperText={isEditing ? i18n("pls_press_shortcut") : helperText}
      />
      {isEditing ? (
        // 编辑中，显示确认保存的 CheckIcon
        <Tooltip title={i18n("shortcut_done")}>
          <IconButton
            onClick={commitChanges}
            color="primary"
            aria-label={i18n("shortcut_done")}
          >
            <CheckIcon />
          </IconButton>
        </Tooltip>
      ) : (
        <>
          {/* 未编辑，显示铅笔 EditIcon 按钮 */}
          <Tooltip title={i18n("shortcut_edit")}>
            <IconButton
              onClick={handleEditClick}
              aria-label={`${i18n("shortcut_edit")}：${label}`}
            >
              <EditIcon />
            </IconButton>
          </Tooltip>
          {hasKeys && (
            <Tooltip title={i18n("shortcut_clear")}>
              <IconButton
                onClick={handleClear}
                aria-label={`${i18n("shortcut_clear")}：${label}`}
              >
                <ClearIcon />
              </IconButton>
            </Tooltip>
          )}
        </>
      )}
    </Stack>
  );
}
