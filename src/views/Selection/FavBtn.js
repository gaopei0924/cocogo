import IconButton from "@mui/material/IconButton";
import FavoriteIcon from "@mui/icons-material/Favorite";
import FavoriteBorderIcon from "@mui/icons-material/FavoriteBorder";
import { useMemo, useState } from "react";
import { useFavWords } from "../../hooks/FavWords";
import { kissLog } from "../../libs/log";
import { useI18n } from "../../hooks/I18n";

/**
 * 收藏的字裡，哪幾筆是同一個字。不分大小寫（句首的 Harbor 和句中的 harbor）。
 * 只看物件自己的鍵：constructor、toString 這類字不會被當成已收藏
 */
const findSaved = (favWords, forms) => {
  const wanted = new Set(
    forms.filter(Boolean).map((form) => form.toLowerCase())
  );
  return Object.keys(favWords || {}).filter((saved) =>
    wanted.has(saved.toLowerCase())
  );
};

/**
 * 收藏生词按钮组件 (红心图标)
 *
 * @param {Object} props
 * @param {string} props.word - 需要被收藏或取消收藏的单词
 * @param {string} [props.alias] - 同一個字的另一種寫法：字典把選到的 habits 還原成 habit 時是 habits。
 *   哪一種收藏過都算已收藏，取消時一起拿掉
 * @param {string} props.title - 鼠标悬停提示文本
 */
export default function FavBtn({ word, alias, title }) {
  // 使用自定义的 useFavWords 获取收藏的生词列表及切换收藏状态的方法
  const { favWords, toggleFav } = useFavWords();
  const [loading, setLoading] = useState(false);
  const i18n = useI18n();
  // 收藏後提示改成「已收藏（再按一次取消收藏）」，愛心用主題色；aria-pressed 讓螢幕閱讀器念出目前狀態
  const savedForms = useMemo(
    () => findSaved(favWords, [word, alias]),
    [favWords, word, alias]
  );
  const saved = savedForms.length > 0;
  const label = saved ? i18n("collected") : title || i18n("collect");

  // 点击触发收藏/取消收藏
  const handleClick = () => {
    try {
      setLoading(true);
      // REVIEW: toggleFav(word) 极有可能是涉及本地存储或后台同步的异步操作，但在 handleClick 中未对其进行 await (函数也未声明为 async)。这导致 finally 块中的 setLoading(false) 会同步瞬间执行，使防连击的 loading 状态形同虚设。建议将其改为 async 函数，并对 toggleFav(word) 加上 await。
      // 寫入會排隊（見 libs/storage.js 的 updateObj），一次拿掉兩筆不會互相蓋掉
      (saved ? savedForms : [word]).forEach((form) => toggleFav(form));
    } catch (err) {
      kissLog("set fav", err);
    } finally {
      setLoading(false);
    }
  };

  return (
    <IconButton
      disabled={loading}
      size="small"
      onClick={handleClick}
      title={label}
      aria-label={label}
      aria-pressed={saved}
      color={saved ? "primary" : "default"}
    >
      {/* 如果单词已存在于生词本中，渲染实心红心，否则为空心红心 */}
      {saved ? (
        <FavoriteIcon fontSize="inherit" />
      ) : (
        <FavoriteBorderIcon fontSize="inherit" />
      )}
    </IconButton>
  );
}
