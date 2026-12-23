import { useState } from "react";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import FormControlLabel from "@mui/material/FormControlLabel";
import IconButton from "@mui/material/IconButton";
import ListItemIcon from "@mui/material/ListItemIcon";
import Menu from "@mui/material/Menu";
import MenuItem from "@mui/material/MenuItem";
import Switch from "@mui/material/Switch";
import Tooltip from "@mui/material/Tooltip";
import ContentCopyIcon from "@mui/icons-material/ContentCopy";
import DeleteIcon from "@mui/icons-material/Delete";
import MoreVertIcon from "@mui/icons-material/MoreVert";
import RestartAltIcon from "@mui/icons-material/RestartAlt";
import { useI18n } from "../../hooks/I18n";

const MORE_ACTIONS_MENU_ID = "api-more-actions-menu";

/**
 * API 設定表單底部的操作列：捲動時固定在面板底部。
 * 左側放儲存與測試；右側放停用、置頂開關，複製、恢復預設、刪除收進「更多操作」選單，
 * 避免和儲存並排、被誤按。
 *
 * @param {object} props
 * @param {boolean} props.saveDisabled 沒有修改時停用儲存
 * @param {Function} props.onSave 儲存
 * @param {React.ReactNode} props.testButton 測試按鈕
 * @param {boolean} props.isDisabled 是否停用此服務
 * @param {boolean} props.isPinned 是否置頂
 * @param {Function} props.onDisabledChange 停用開關的 change 事件（name="isDisabled"）
 * @param {Function} props.onPinnedChange 置頂開關的 change 事件
 * @param {boolean} [props.canCopy] 是否允許複製（無法使用的引擎不允許）
 * @param {Function} props.onCopy 複製此服務
 * @param {Function} props.onReset 恢復預設（呼叫端負責確認）
 * @param {Function} props.onDelete 刪除（呼叫端負責確認）
 * @param {boolean} [props.showUseForPages] 顯示「用這個服務翻譯網頁」（已在使用、已停用時不顯示）
 * @param {boolean} [props.useForPagesDisabled] 有未儲存的修改時先不能切換
 * @param {Function} [props.onUseForPages] 把網頁翻譯（全域規則）改用這個服務
 */
export default function ApiActionBar({
  saveDisabled,
  onSave,
  testButton,
  isDisabled,
  isPinned,
  onDisabledChange,
  onPinnedChange,
  canCopy = true,
  onCopy,
  onReset,
  onDelete,
  showUseForPages = false,
  useForPagesDisabled = false,
  onUseForPages,
}) {
  const i18n = useI18n();
  const [menuAnchor, setMenuAnchor] = useState(null);
  const menuOpen = Boolean(menuAnchor);

  const closeMenu = () => setMenuAnchor(null);
  // 先關閉選單再執行，確認對話框才不會疊在選單上
  const closeMenuThen = (action) => () => {
    closeMenu();
    action();
  };

  // 用 group 而非 toolbar：每個控制項都是獨立的 Tab 停駐點，沒有方向鍵切換
  return (
    <Box
      role="group"
      aria-label={i18n("api_actions")}
      data-fixed-bar=""
      sx={{
        position: "sticky",
        bottom: 0,
        zIndex: 1,
        mx: -2,
        px: 2,
        py: 1.5,
        bgcolor: "background.paper",
        borderTop: 1,
        borderColor: "divider",
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        columnGap: 2,
        rowGap: 1,
      }}
    >
      <Button
        size="small"
        variant="contained"
        onClick={onSave}
        disabled={saveDisabled}
      >
        {i18n("save")}
      </Button>
      {testButton}
      {showUseForPages && (
        // 停用的按鈕不會觸發滑鼠事件，外面包一層 span 提示才出得來
        <Tooltip
          title={
            useForPagesDisabled
              ? i18n("api_use_for_pages_save_first")
              : i18n("api_use_for_pages_helper")
          }
        >
          <span>
            <Button
              size="small"
              variant="text"
              onClick={onUseForPages}
              disabled={useForPagesDisabled}
            >
              {i18n("api_use_for_pages")}
            </Button>
          </span>
        </Tooltip>
      )}
      <Box sx={{ flex: 1 }} />
      <FormControlLabel
        control={
          <Switch
            size="small"
            name="isDisabled"
            checked={isDisabled}
            onChange={onDisabledChange}
          />
        }
        label={i18n("is_disabled")}
      />
      <FormControlLabel
        control={
          <Switch
            size="small"
            checked={isPinned}
            onChange={onPinnedChange}
            disabled={isDisabled}
          />
        }
        label={i18n("is_pinned")}
      />
      <Tooltip title={i18n("more_actions")}>
        <IconButton
          size="small"
          aria-label={i18n("more_actions")}
          aria-controls={menuOpen ? MORE_ACTIONS_MENU_ID : undefined}
          aria-haspopup="true"
          aria-expanded={menuOpen ? "true" : undefined}
          onClick={(event) => setMenuAnchor(event.currentTarget)}
        >
          <MoreVertIcon fontSize="small" />
        </IconButton>
      </Tooltip>
      <Menu
        id={MORE_ACTIONS_MENU_ID}
        anchorEl={menuAnchor}
        open={menuOpen}
        onClose={closeMenu}
      >
        <MenuItem onClick={closeMenuThen(onCopy)} disabled={!canCopy}>
          <ListItemIcon>
            <ContentCopyIcon fontSize="small" />
          </ListItemIcon>
          {i18n("copy_api")}
        </MenuItem>
        <MenuItem onClick={closeMenuThen(onReset)}>
          <ListItemIcon>
            <RestartAltIcon fontSize="small" />
          </ListItemIcon>
          {i18n("restore_default")}
        </MenuItem>
        <MenuItem
          onClick={closeMenuThen(onDelete)}
          sx={{ color: "error.main" }}
        >
          <ListItemIcon sx={{ color: "inherit" }}>
            <DeleteIcon fontSize="small" />
          </ListItemIcon>
          {i18n("delete")}
        </MenuItem>
      </Menu>
    </Box>
  );
}
