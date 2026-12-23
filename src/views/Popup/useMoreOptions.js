import { useEffect, useState } from "react";
import { runDetached } from "../../libs/extContext";
import { kissLog } from "../../libs/log";
import { getPanelState, putPanelState } from "../../libs/storage";

// 這個網頁（或這次打開的工具列面板）最後知道的狀態。網頁上的面板關掉再開是整個重建，
// 記在模組裡，再打開時第一個畫面就是對的高度，不會先收著再長高
let remembered = false;
// 使用者按過幾次。讀取比較慢才回來時，用它判斷這段期間有沒有按過
let toggleCount = 0;

/**
 * 從儲存讀「更多選項」上次是不是展開的，記在記憶體裡。
 * 面板一打開就先呼叫（Action/index.js、Popup/index.js），等設定讀好、內容畫出來時已經有答案。
 * 讀不到、或存了不認得的值，都當成收起；讀取期間使用者已經按過，就以他按的為準。
 * @returns {Promise<boolean>} 現在應該是展開還是收起；不會失敗
 */
export const loadMoreOptions = async () => {
  const before = toggleCount;
  try {
    const state = await getPanelState();
    if (toggleCount === before) {
      remembered = state?.moreOptions === true;
    }
  } catch (err) {
    kissLog("read panel state", err);
  }
  return remembered;
};

/**
 * 面板的「更多選項」展開還是收起：使用者上次怎麼放，下次打開就是那樣。
 * 只記在這台電腦，不進雲端同步與設定匯出（config/storage.js 的 STOKEY_PANEL）。
 *
 * @returns {[boolean, () => void]} 目前是不是展開、切換
 */
export default function useMoreOptions() {
  const [open, setOpen] = useState(remembered);

  // 可能在別的分頁改過：每次打開面板都再讀一次
  useEffect(() => {
    let cancelled = false;
    loadMoreOptions().then((stored) => {
      if (!cancelled) setOpen(stored);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const toggle = () => {
    toggleCount += 1;
    remembered = !open;
    setOpen(remembered);
    // 沒有人等結果；擴充功能更新後的舊分頁寫不進去時安靜略過，這一頁照樣能展開、收起
    const moreOptions = remembered;
    runDetached(() => putPanelState({ moreOptions }));
  };

  return [open, toggle];
}
