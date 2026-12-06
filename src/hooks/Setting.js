import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useEffect,
} from "react";
import Alert from "@mui/material/Alert";
import {
  STOKEY_SETTING,
  DEFAULT_SETTING,
  KV_SETTING_KEY,
  MSG_SET_LOGLEVEL,
  SETTINGS_VERSION_V2,
  getSettingVersion,
  migrateSettingPromptsToV2,
  normalizeTransApis,
} from "../config";
import { useStorage } from "./Storage";
import { debounceSyncMeta } from "../libs/storage";
import Loading from "./Loading";
import { logger } from "../libs/log";
import { sendBgMsg } from "../libs/msg";
import { isExt } from "../libs/client";

// 创建全局设置 Context，用于在子组件中访问配置数据和更新、重载方法
const SettingContext = createContext({
  setting: DEFAULT_SETTING,
  updateSetting: () => {},
  reloadSetting: () => {},
});

/**
 * 全局设置 Provider 组件，负责统筹配置的读取、升级、同步与副作用执行（深色模式、日志级别等）
 */
export function SettingProvider({ children, context }) {
  // 判断当前运行上下文是否为扩展的配置后台选项页 (options)
  const isOptionsPage = useMemo(() => context === "options", [context]);

  // 从本地 Storage 中持久化加载/读写全局设置项
  const {
    data: setting,
    isLoading,
    update,
    updateFresh,
    reload,
  } = useStorage(STOKEY_SETTING, DEFAULT_SETTING, KV_SETTING_KEY);
  // 設定頁以外的畫面（工具列面板、網頁上的面板、翻譯框、懸浮球）可能已經開了很久：
  // 寫入一律先讀儲存裡最新的設定、只改要改的欄位（updateFresh），不把手上整份舊設定寫回去
  // 蓋掉之後才填的金鑰、換的模型或其他修改。設定頁的表單會連續快速修改、要立刻反映在畫面上，
  // 維持直接改記憶體裡那一份（別處的修改它會即時接手，見 hooks/Storage.js）
  const applyUpdate = isOptionsPage ? update : updateFresh;
  const hasSetting = !!setting;
  const settingVersion = getSettingVersion(setting);
  const logLevel = setting?.logLevel;

  // 兼容直接从 Storage 或云同步回填进来的旧版设置，确保进入界面的配置已经升级到 V2。
  useEffect(() => {
    if (!hasSetting || settingVersion >= SETTINGS_VERSION_V2) {
      return;
    }

    applyUpdate((currentSetting) => {
      if (
        !currentSetting ||
        getSettingVersion(currentSetting) >= SETTINGS_VERSION_V2
      ) {
        return currentSetting;
      }

      return migrateSettingPromptsToV2(currentSetting);
    });
  }, [hasSetting, settingVersion, applyUpdate]);

  // 对设置项中老版本可能存在的 boolean 类型 darkMode 进行自动平滑升级为三种模式类型 (dark, light, auto)
  useEffect(() => {
    if (typeof setting?.darkMode === "boolean") {
      // 先讀最新設定的畫面，讀到的可能已經被別處升級過：只在還是 boolean 時才改
      applyUpdate((currentSetting) =>
        typeof currentSetting?.darkMode === "boolean"
          ? {
              ...currentSetting,
              darkMode: currentSetting.darkMode ? "dark" : "light",
            }
          : currentSetting
      );
    }
  }, [setting?.darkMode, applyUpdate]);

  // 副作用：当日志等级 (logLevel) 发生变化时，同步更新 logger 配置。
  // 若在浏览器扩展环境下，需额外发送消息通知 background 页面更改对应的 logLevel 保持一致。
  useEffect(() => {
    if (!isOptionsPage) return;

    (async () => {
      try {
        logger.setLevel(logLevel);
        if (isExt) {
          await sendBgMsg(MSG_SET_LOGLEVEL, logLevel);
        }
      } catch (error) {
        logger.error("Failed to fetch log level, using default.", error);
      }
    })();
  }, [isOptionsPage, logLevel]);

  // 包装后的更新设置项函数，更新状态的同时异步触发防抖的云端同步机制 (KV 同步)
  // 設定頁以外是「先讀再寫」，要等讀寫完成：回傳的 Promise 表示有沒有真的寫入，
  // 寫入了才更新同步時間（內容沒變或讀寫失敗時，不能把這份設定標成比雲端新）。
  // syncMeta: false：只存在這台電腦、不更新同步時間（例如彈出視窗的功能開關），
  // 免得一個小開關讓這台的整份設定比雲端新，下次同步把別台改好的設定蓋掉
  const updateSetting = useCallback(
    (objOrFn, { syncMeta = true } = {}) => {
      if (isOptionsPage) {
        update(objOrFn);
        if (syncMeta) {
          debounceSyncMeta(KV_SETTING_KEY);
        }
        return Promise.resolve(true);
      }
      return updateFresh(objOrFn).then((changed) => {
        if (changed && syncMeta) {
          debounceSyncMeta(KV_SETTING_KEY);
        }
        return changed;
      });
    },
    [isOptionsPage, update, updateFresh]
  );

  // 快捷更新特定子对象键的方法（如仅更新 customStyles 或是 shortcuts 字段）
  // REVIEW: 此处 `async (obj)` 声明为了异步函数，但其内部并无任何使用 `await` 的异步处理。
  // 这种多余的 async 声明是不必要的，应当去除以保证代码精简纯净（为维持原业务逻辑一致性，此处只做 review 标识，不做代码精细修改）。
  const updateChild = useCallback(
    (key) => async (obj) => {
      updateSetting((prev) => ({
        ...prev,
        [key]: { ...(prev?.[key] || {}), ...obj },
      }));
    },
    [updateSetting]
  );

  // 讀取端一律套用模型遷移：Popup、Playground 等直接使用 transApis 的頁面，
  // 在模型過了停用日、儲存尚未改寫前，也能拿到替代模型。
  // 只依 transApis 重算，其他設定變動時遷移後的物件保持同一個引用（避免設定頁表單被重設）
  const rawTransApis = setting?.transApis;
  const normalizedTransApis = useMemo(
    () => normalizeTransApis(rawTransApis),
    [rawTransApis]
  );
  const normalizedSetting = useMemo(
    () =>
      !setting || normalizedTransApis === setting.transApis
        ? setting
        : { ...setting, transApis: normalizedTransApis },
    [setting, normalizedTransApis]
  );

  // 設定頁負責把遷移結果寫回儲存，讓設定頁顯示的就是實際使用的模型
  const needsTransApisWriteBack =
    isOptionsPage && normalizedTransApis !== rawTransApis;
  useEffect(() => {
    if (!needsTransApisWriteBack) return;
    update((currentSetting) => {
      const transApis = normalizeTransApis(currentSetting?.transApis);
      return transApis === currentSetting?.transApis
        ? currentSetting
        : { ...currentSetting, transApis };
    });
  }, [needsTransApisWriteBack, update]);

  // 缓存导出的 Context Value
  const value = useMemo(
    () => ({
      context,
      setting: normalizedSetting,
      updateSetting,
      updateChild,
      reloadSetting: reload,
    }),
    [context, normalizedSetting, updateSetting, updateChild, reload]
  );

  // 如果仍处于 Storage 的初次异步加载状态，在配置页显示 Loading 组件，其他页面默认返回 null 防止白屏
  if (isLoading) {
    return isOptionsPage ? <Loading /> : null;
  }

  // 容错处理：如果无法加载设置，在 Options 选项页弹出警示提示，其他页面返回 null
  if (!setting) {
    return isOptionsPage ? (
      <center>
        <Alert severity="error" sx={{ maxWidth: 600, margin: "60px auto" }}>
          <p>数据加载出错，请刷新页面或卸载后重新安装。</p>
          <p>
            Data loading error, please refresh the page or uninstall and
            reinstall.
          </p>
        </Alert>
      </center>
    ) : null;
  }

  return (
    <SettingContext.Provider value={value}>{children}</SettingContext.Provider>
  );
}

// 导出 Hook，方便子组件快速获取全局设置
export function useSetting() {
  return useContext(SettingContext);
}
