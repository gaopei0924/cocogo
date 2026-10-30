import React from "react";
import ReactDOM from "react-dom/client";
import {
  applyDocumentLang,
  mapBrowserLangToUiLang,
} from "./libs/uiLanguage";
import { SettingProvider } from "./hooks/Setting";
import ThemeProvider from "./hooks/Theme";
import Popup from "./views/Popup";

// 标记当前上下文为 "popup"，方便其他共享库得知当前处于浏览器插件弹窗面板环境
globalThis.__KISS_CONTEXT__ = "popup";

// 設定還沒讀進來之前，先依瀏覽器語系設定 <html lang>；
// 讀到使用者選的介面語言後，useDocumentLang 會再改成正確的值
applyDocumentLang(mapBrowserLangToUiLang(globalThis.navigator?.language));

const root = ReactDOM.createRoot(document.getElementById("root"));
root.render(
  <React.StrictMode>
    {/* 注入全局设置 Context 和主题 Context */}
    <SettingProvider context="popup">
      <ThemeProvider>
        <Popup />
      </ThemeProvider>
    </SettingProvider>
  </React.StrictMode>
);
