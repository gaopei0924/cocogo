import Drawer from "@mui/material/Drawer";
import List from "@mui/material/List";
import ListItem from "@mui/material/ListItem";
import ListSubheader from "@mui/material/ListSubheader";
import ListItemButton from "@mui/material/ListItemButton";
import ListItemIcon from "@mui/material/ListItemIcon";
import ListItemText from "@mui/material/ListItemText";
import Toolbar from "@mui/material/Toolbar";
import { NavLink, useMatch } from "react-router-dom";
import SettingsIcon from "@mui/icons-material/Settings";
import InfoIcon from "@mui/icons-material/Info";
import DesignServicesIcon from "@mui/icons-material/DesignServices";
import { useI18n } from "../../hooks/I18n";
import SyncIcon from "@mui/icons-material/Sync";
import ApiIcon from "@mui/icons-material/Api";
import InputIcon from "@mui/icons-material/Input";
import SelectAllIcon from "@mui/icons-material/SelectAll";
import EventNoteIcon from "@mui/icons-material/EventNote";
import MouseIcon from "@mui/icons-material/Mouse";
import SubtitlesIcon from "@mui/icons-material/Subtitles";
import FormatColorText from "@mui/icons-material/FormatColorText";
import BugReportIcon from "@mui/icons-material/BugReport";
import TextSnippetIcon from "@mui/icons-material/TextSnippet";

/**
 * 設定頁導覽分組。
 *
 * 依使用頻率排序：新手最需要的「API 設定」緊接在基本設定之後，
 * 開發者工具與關於頁放在最後。
 */
export const NAV_GROUPS = [
  {
    id: "start",
    label: "nav_group_start",
    items: [
      { id: "basic_setting", label: "basic_setting", url: "/", Icon: SettingsIcon },
      { id: "apis_setting", label: "apis_setting", url: "/apis", Icon: ApiIcon },
      {
        id: "prompt_management",
        label: "prompt_management",
        url: "/prompts",
        Icon: TextSnippetIcon,
      },
    ],
  },
  {
    id: "webpage",
    label: "nav_group_webpage",
    items: [
      {
        id: "rules_setting",
        label: "rules_setting",
        url: "/rules",
        Icon: DesignServicesIcon,
      },
      {
        id: "styles_setting",
        label: "styles_setting",
        url: "/styles",
        Icon: FormatColorText,
      },
    ],
  },
  {
    id: "other_modes",
    label: "nav_group_other_modes",
    items: [
      {
        id: "selection_translate",
        label: "selection_translate",
        url: "/tranbox",
        Icon: SelectAllIcon,
      },
      {
        id: "mousehover_translate",
        label: "mousehover_translate",
        url: "/mousehover",
        Icon: MouseIcon,
      },
      {
        id: "input_translate",
        label: "input_translate",
        url: "/input",
        Icon: InputIcon,
      },
      {
        id: "subtitle_translate",
        label: "subtitle_translate",
        url: "/subtitle",
        Icon: SubtitlesIcon,
      },
    ],
  },
  {
    id: "data",
    label: "nav_group_data",
    items: [
      { id: "words", label: "favorite_words", url: "/words", Icon: EventNoteIcon },
      { id: "sync", label: "sync_setting", url: "/sync", Icon: SyncIcon },
    ],
  },
  {
    id: "more",
    label: "nav_group_more",
    items: [
      {
        id: "playground",
        label: "nav_playground",
        url: "/playground",
        Icon: BugReportIcon,
      },
      { id: "about", label: "about", url: "/about", Icon: InfoIcon },
    ],
  },
];

// 分組小標：12px、次要文字色，不黏頂（避免捲動時蓋住選項）
const SUBHEADER_SX = {
  mt: 1,
  fontSize: 12,
  lineHeight: "32px",
  color: "text.secondary",
  bgcolor: "transparent",
};

/**
 * 单个侧边栏路由导航菜单项组件
 *
 * 外層包一個 <li>：每組是 <ul>，連結不能直接當 <ul> 的子元素，
 * 否則螢幕閱讀器會把整組念成「只有 1 個項目的清單」。
 */
function LinkItem({ label, url, icon }) {
  // 检查当前 URL 路由是否与该菜单项匹配，匹配的会被激活高亮显示
  const match = useMatch(url);
  return (
    <ListItem disablePadding>
      <ListItemButton component={NavLink} to={url} selected={!!match}>
        <ListItemIcon>{icon}</ListItemIcon>
        <ListItemText>{label}</ListItemText>
      </ListItemButton>
    </ListItem>
  );
}

/**
 * 侧边栏导航列表栏组件 (Navigator)
 */
export default function Navigator(props) {
  const i18n = useI18n();

  return (
    <Drawer {...props}>
      <Toolbar variant="dense" />
      <nav aria-label={i18n("nav_aria_label")}>
        {NAV_GROUPS.map((group) => (
          <List
            key={group.id}
            dense
            aria-labelledby={`nav-group-${group.id}`}
            subheader={
              <ListSubheader
                id={`nav-group-${group.id}`}
                disableSticky
                sx={SUBHEADER_SX}
              >
                {i18n(group.label)}
              </ListSubheader>
            }
          >
            {group.items.map(({ id, label, url, Icon }) => (
              <LinkItem key={id} label={i18n(label)} url={url} icon={<Icon />} />
            ))}
          </List>
        ))}
      </nav>
    </Drawer>
  );
}
