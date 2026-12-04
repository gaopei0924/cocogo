import AppBar from "@mui/material/AppBar";
import IconButton from "@mui/material/IconButton";
import MenuIcon from "@mui/icons-material/Menu";
import Toolbar from "@mui/material/Toolbar";
import Box from "@mui/material/Box";
import Link from "@mui/material/Link";
import { useI18n } from "../../hooks/I18n";
import DarkModeButton from "./DarkModeButton";
import Typography from "@mui/material/Typography";
import Logo from "../../components/Logo";

/**
 * 设置页面的导航头部组件 (AppBar)
 *
 * @param {Object} props
 * @param {Function} props.onDrawerToggle - 点击菜单按钮切换侧边栏展开/收起的回调函数 (移动端临时抽屉)
 */
function Header(props) {
  const i18n = useI18n();
  const { onDrawerToggle } = props;
  // 建置時由 build-task.mjs 帶入「日期 + commit」，用來分辨每台電腦裝的是哪一次建置
  const buildId = process.env.REACT_APP_BUILD_ID;
  const version = `v${process.env.REACT_APP_VERSION}`;

  return (
    <AppBar
      color="primary"
      position="sticky"
      sx={{
        zIndex: 1300, // 确保 Header 在侧边栏和抽屉之上的层级
      }}
    >
      <Toolbar variant="dense">
        {/* 仅在 sm 分批以下 (xs 移动端) 显示菜单图标按钮以展开临时 Navigator */}
        <Box sx={{ display: { sm: "none", xs: "block" } }}>
          <IconButton
            color="inherit"
            aria-label={i18n("options_open_navigation")}
            onClick={onDrawerToggle}
            edge="start"
          >
            <MenuIcon />
          </IconButton>
        </Box>
        {/* 设置页左侧标题：品牌標記＋名稱，版本與建置識別用小字（和 Popup 標題一致）；点击可跳转回项目主页 */}
        <Typography component="div" sx={{ flexGrow: 1, minWidth: 0 }}>
          <Link
            underline="none"
            color="inherit"
            href={process.env.REACT_APP_HOMEPAGE}
            target="_blank"
            rel="noopener noreferrer"
            sx={{ display: "inline-flex", alignItems: "center", gap: 1 }}
          >
            <Logo size={22} alt="" />
            {/* 名稱與版本包在同一個 span：拆成兩個 flex 項目的話，頁面文字會變成兩行
                （複製、螢幕閱讀器與 E2E 讀到的是「Cocogo」和「v2.2.0…」兩段） */}
            <Box
              component="span"
              sx={{
                minWidth: 0,
                whiteSpace: "nowrap",
                overflow: "hidden",
                textOverflow: "ellipsis",
              }}
            >
              <Box component="span" sx={{ fontWeight: 700 }}>
                {i18n("app_name")}
              </Box>{" "}
              <Box
                component="span"
                sx={{ fontSize: "0.75rem", color: "text.secondary" }}
              >
                {buildId ? `${version} · ${buildId}` : version}
              </Box>
            </Box>
          </Link>
        </Typography>
        {/* 深色模式/浅色模式切换按钮 */}
        <DarkModeButton />
      </Toolbar>
    </AppBar>
  );
}

export default Header;
