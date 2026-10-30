import { useCallback, useState } from "react";
import { useSetting } from "../../hooks/Setting";
import { planBlacklistRemoval, removeBlacklistEntries } from "./blacklistEdit";

export const BLACKLIST_STEP = {
  IDLE: "idle",
  // 擋到本頁的規則也套用到其他網站，先讓使用者確認
  CONFIRM: "confirm",
  // 已移除，等使用者重新整理
  REMOVED: "removed",
};

const IDLE_STATE = { step: BLACKLIST_STEP.IDLE, entries: [], sharedEntries: [] };

/**
 * 「移出黑名單」的流程：只針對本站的項目直接移除；
 * 碰到萬用字元或上層網域時先列出來問過，避免連其他網站一起解除封鎖。
 *
 * @param {string} tabUrl 目前分頁的網址
 * @returns {{
 *   state: { step: string, entries: string[], sharedEntries: string[] },
 *   request: Function,
 *   confirm: Function,
 *   cancel: Function,
 * }}
 */
export function useBlacklistRemoval(tabUrl) {
  const { setting, updateSetting } = useSetting();
  const [state, setState] = useState(IDLE_STATE);

  const applyRemoval = useCallback(
    (entries) => {
      updateSetting((pre) => ({
        ...pre,
        blacklist: removeBlacklistEntries(pre?.blacklist, entries),
      }));
      setState({ step: BLACKLIST_STEP.REMOVED, entries, sharedEntries: [] });
    },
    [updateSetting]
  );

  const request = useCallback(() => {
    const { siteEntries, sharedEntries } = planBlacklistRemoval(
      setting?.blacklist,
      tabUrl
    );
    if (sharedEntries.length > 0) {
      setState({
        step: BLACKLIST_STEP.CONFIRM,
        entries: [...siteEntries, ...sharedEntries],
        sharedEntries,
      });
      return;
    }
    applyRemoval(siteEntries);
  }, [applyRemoval, setting?.blacklist, tabUrl]);

  const confirm = useCallback(
    () => applyRemoval(state.entries),
    [applyRemoval, state.entries]
  );

  const cancel = useCallback(() => setState(IDLE_STATE), []);

  return { state, request, confirm, cancel };
}
