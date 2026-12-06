import MenuItem from "@mui/material/MenuItem";
import {
  STALE_API_MISSING,
  describeStaleApiValues,
  findStaleApiValues,
  formatStaleApiLabel,
} from "../../libs/apiUsage";

/**
 * 翻譯服務選單存著「選項以外的服務」時要補的東西。
 *
 * 選單只列啟用中的服務；存的值如果是已經刪除或停用的服務，MUI 會顯示成一片空白，
 * 看不出哪裡出問題。這裡替每一個這樣的值補一個選項（「（已刪除或不存在的服務）」或「名稱（已停用）」），
 * 並回傳欄位要不要標成錯誤、下方要顯示的說明。只是標示，不會改動已儲存的值。
 *
 * MUI 的 Select 只認直接放在裡面的 MenuItem，所以回傳元素陣列讓呼叫端直接放進選單，不包成元件。
 *
 * @param {Object} params
 * @param {string|string[]} params.value 選單目前的值（多選時是陣列）
 * @param {Array<{apiSlug: string}>} params.options 選單列出的服務
 * @param {Array<Object>} params.transApis 設定裡全部的翻譯服務（含停用的）
 * @param {Function} params.i18n 介面文字函式
 * @returns {{items: React.ReactNode[], error: boolean, helperText: string}}
 */
export function getStaleApiSelect({ value, options, transApis, i18n }) {
  const stales = findStaleApiValues(value, { options, transApis });
  // 單選時「找不到的服務」不能再被選回來；多選時要留著可以點，才能把它從清單裡拿掉
  const multiple = Array.isArray(value);
  const items = stales.map((stale) => (
    <MenuItem
      key={stale.slug}
      value={stale.slug}
      disabled={!multiple && stale.status === STALE_API_MISSING}
    >
      {formatStaleApiLabel(i18n, stale)}
    </MenuItem>
  ));
  return { items, ...describeStaleApiValues(i18n, stales) };
}
