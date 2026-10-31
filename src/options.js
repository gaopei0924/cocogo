import React from "react";
import ReactDOM from "react-dom/client";
import {
  applyDocumentLang,
  mapBrowserLangToUiLang,
} from "./libs/uiLanguage";
import Options from "./views/Options";

// 标记当前上下文为 "options"，方便其他共享库得知当前处于设置选项页环境
globalThis.__KISS_CONTEXT__ = "options";

// 設定還沒讀進來之前，先依瀏覽器語系設定 <html lang>；
// 讀到使用者選的介面語言後，useDocumentLang 會再改成正確的值
applyDocumentLang(mapBrowserLangToUiLang(globalThis.navigator?.language));

const root = ReactDOM.createRoot(document.getElementById("root"));
root.render(
  <React.StrictMode>
    <Options />
  </React.StrictMode>
);
