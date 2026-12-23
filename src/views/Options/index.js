import { Routes, Route, HashRouter, useLocation } from "react-router-dom";
import About from "./About";
import Rules from "./Rules";
import Setting from "./Setting";
import Layout from "./Layout";
import ContentShell, { HEADER_HEIGHT } from "./ContentShell";
import SyncSetting from "./SyncSetting";
import { SettingProvider } from "../../hooks/Setting";
import ThemeProvider from "../../hooks/Theme";
import { useEffect, useState } from "react";
import { isGm } from "../../libs/client";
import { sleep } from "../../libs/utils";
import { trySyncRules, trySyncSetting, trySyncWords } from "../../libs/sync";
import { AlertProvider } from "../../hooks/Alert";
import { ConfirmProvider } from "../../hooks/Confirm";
import Link from "@mui/material/Link";
import Divider from "@mui/material/Divider";
import Stack from "@mui/material/Stack";
import { adaptScript } from "../../libs/gm";
import Alert from "@mui/material/Alert";
import Apis from "./Apis";
import Prompts from "./Prompts";
import InputSetting from "./InputSetting";
import Tranbox from "./Tranbox";
import FavWords from "./FavWords";
import Playgound from "./Playground";
import MouseHoverSetting from "./MouseHover";
import SubtitleSetting from "./Subtitle";
import StylesSetting from "./StylesSetting";
import Backdrop from "@mui/material/Backdrop";
import CircularProgress from "@mui/material/CircularProgress";
import { kissLog } from "../../libs/log";
import { runDataMigration } from "../../libs/storage";
import { useDocumentLang, useLangMap } from "../../hooks/I18n";
import { mapBrowserLangToUiLang } from "../../libs/uiLanguage";

const getOptionsStartupSyncTasks = () => {
  // 連結可能帶參數（"#/rules?focus=transOnly"），只看是哪一頁
  const hashPath = window.location.hash.replace(/^#/, "").split("?")[0] || "/";
  if (hashPath === "/rules" || hashPath.startsWith("/rules/")) {
    return {
      requiredSync: trySyncRules,
      backgroundSyncs: [trySyncSetting, trySyncWords],
    };
  }

  if (hashPath === "/words" || hashPath.startsWith("/words/")) {
    return {
      requiredSync: trySyncWords,
      backgroundSyncs: [trySyncSetting, trySyncRules],
    };
  }

  return {
    requiredSync: trySyncSetting,
    backgroundSyncs: [trySyncRules, trySyncWords],
  };
};

/**
 * 讓設定頁的 <html lang> 跟著使用者選的介面語言（必須放在 SettingProvider 裡面）。
 */
function OptionsDocumentLang() {
  useDocumentLang();
  return null;
}

/**
 * 「API 設定」：把目前的路由交給頁面。人已經在這一頁時又點了「?api=」的連結
 * （頁首搜尋到的翻譯服務），頁面才知道要換到那個服務。
 */
function ApisRoute() {
  return <Apis location={useLocation()} />;
}

/**
 * 选项设置中心 (Options) 根入口组件
 */
export default function Options() {
  // 這一層還在 SettingProvider 外面，讀不到使用者的介面語言，先依瀏覽器語系顯示
  const startupI18n = useLangMap(
    mapBrowserLangToUiLang(globalThis.navigator?.language)
  );
  const [error, setError] = useState("");
  const [gmBridgeReady, setGmBridgeReady] = useState(!isGm); // 是否已建立油猴 GM 桥接，若是则允许页面其他部分访问 GM 接口
  const [syncingRequiredData, setSyncingRequiredData] = useState(true); // 是否正在同步当前页面必须的数据 (setting/rules/words)，若是则阻塞页面其他部分访问 storage 接口

  useEffect(() => {
    // 检查油猴脚本版本与内置扩展打包版本的前两位主次版本号是否匹配
    const isValidVersion = (v1Str, v2Str) => {
      if (!v1Str || !v2Str) {
        return false;
      }

      const v1 = v1Str.split(".");
      const v2 = v2Str.split(".");

      return v1[0] === v2[0] && v1[1] === v2[1];
    };

    (async () => {
      if (isGm) {
        // 油猴脚本环境运行：轮询等待 GM_info 与 window.APP_INFO 被成功注入并初始化完毕
        let i = 0;
        for (;;) {
          if (window?.APP_INFO?.name === process.env.REACT_APP_NAME) {
            const { version, eventName } = window.APP_INFO;

            // 检查油猴端脚本版本是否需要更新升级
            if (!isValidVersion(version, process.env.REACT_APP_VERSION)) {
              setError(
                `The version of the local script(v${version}) is not the latest version(v${process.env.REACT_APP_VERSION}). 本地脚本之版本(v${version})非最新版(v${process.env.REACT_APP_VERSION})。`
              );
              return;
            }

            if (eventName) {
              // 绑定跨作用域油猴 GM 通信接口方法
              adaptScript(eventName);
            }

            // 连接成功，继续执行后续数据迁移与同步准备工作
            await runDataMigration();

            // GM 桥接准备就绪，允许页面其他部分开始正常访问 GM 接口
            setGmBridgeReady(true);

            break;
          }

          // 循环轮询 8 次 (共 8 秒) 后判定为连接油猴后台超时
          if (++i > 8) {
            // 该提示渲染于 SettingProvider 之外（useI18n 依赖 useSetting，此处不可用），
            // 故沿用中英双语内联文案，仅品牌名走构建期环境变量。
            setError(
              `Time out. Please confirm whether to install or enable ${process.env.REACT_APP_NAME} GreaseMonkey script? 连接超时，请检查是否安装或启用${process.env.REACT_APP_NAME_CN}油猴脚本。`
            );
            return;
          }

          await sleep(1000);
        }
      }

      // 只等待当前入口页必须的数据，其他同步任务放到后台继续执行。
      const { requiredSync, backgroundSyncs } = getOptionsStartupSyncTasks();
      await requiredSync();

      // 所有必须数据同步完成后，允许页面其他部分开始访问 storage 接口
      setSyncingRequiredData(false);

      void Promise.all(backgroundSyncs.map((sync) => sync())).catch((err) => {
        kissLog("sync options background", err?.message || err);
      });
    })();
  }, []);

  // 展示版本不匹配或连接超时时的致命错误提示引导区
  if (error) {
    return (
      <center>
        <Divider>
          <Link
            href={process.env.REACT_APP_HOMEPAGE}
          >{`${process.env.REACT_APP_NAME} v${process.env.REACT_APP_VERSION}`}</Link>
        </Divider>
        <Alert severity="error">{error}</Alert>
        <Stack spacing={2}>
          <Link href={process.env.REACT_APP_USERSCRIPT_DOWNLOADURL}>
            Install/Update Userscript for Tampermonkey/Violentmonkey
          </Link>
          <Link href={process.env.REACT_APP_USERSCRIPT_IOS_DOWNLOADURL}>
            Install/Update Userscript for iOS Safari
          </Link>
        </Stack>
      </center>
    );
  }

  if (!gmBridgeReady) {
    return (
      <Backdrop
        data-testid="options-sync-backdrop"
        aria-label={startupI18n("options_syncing_data")}
        open
        sx={(theme) => ({
          color: "#fff",
          zIndex: theme.zIndex.modal + 1,
        })}
      >
        <CircularProgress color="inherit" size={72} />
      </Backdrop>
    );
  }

  return (
    <SettingProvider context="options">
      <OptionsDocumentLang />
      <ThemeProvider>
        {/* 提示放在頁首下面，不蓋住裡面的搜尋框 */}
        <AlertProvider top={HEADER_HEIGHT + 8}>
          <ConfirmProvider>
            {/* React 页面端路由管理 */}
            <HashRouter>
              <Routes>
                <Route path="/" element={<Layout />}>
                  {/* 內容外殼：最大寬度、首次使用引導、API 頁滿版外框 */}
                  <Route element={<ContentShell />}>
                    {/* 子页面路由注册 */}
                    <Route index element={<Setting />} />
                    <Route path="rules" element={<Rules />} />
                    <Route path="styles" element={<StylesSetting />} />
                    <Route path="input" element={<InputSetting />} />
                    <Route path="tranbox" element={<Tranbox />} />
                    <Route path="mousehover" element={<MouseHoverSetting />} />
                    <Route path="subtitle" element={<SubtitleSetting />} />
                    <Route path="apis" element={<ApisRoute />} />
                    <Route path="prompts" element={<Prompts />} />
                    <Route path="sync" element={<SyncSetting />} />
                    <Route path="words" element={<FavWords />} />
                    <Route path="playground" element={<Playgound />} />
                    <Route path="about" element={<About />} />
                  </Route>
                </Route>
              </Routes>
            </HashRouter>
            <Backdrop
              data-testid="options-sync-backdrop"
              aria-label={startupI18n("options_syncing_data")}
              open={syncingRequiredData}
              sx={(theme) => ({
                color: "#fff",
                zIndex: theme.zIndex.modal + 1,
              })}
            >
              <CircularProgress color="inherit" size={72} />
            </Backdrop>
          </ConfirmProvider>
        </AlertProvider>
      </ThemeProvider>
    </SettingProvider>
  );
}
