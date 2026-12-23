import { useId } from "react";
import Box from "@mui/material/Box";
import FormControlLabel from "@mui/material/FormControlLabel";
import Switch from "@mui/material/Switch";
import Typography from "@mui/material/Typography";
import HintTooltip from "./HintTooltip";

// 小開關的圖形離元件左緣還有 4px：往左拉回來，開關才會和下面的選單、按鈕切齊
export const SMALL_SWITCH_SX = { ml: "-4px", mr: 0 };
// 開關名稱從這裡開始（開關寬 40px，減掉上面拉回去的 4px）。寫在下面的說明照它縮排
const LABEL_INDENT = "36px";

/**
 * 面板上帶說明的小開關。說明有兩種放法：
 * - 預設：滑鼠停一下或鍵盤聚焦時，用 Tooltip 顯示（面板上常用的開關）。
 * - inline：直接寫在開關下面（「更多選項」裡不常用、名稱看不出用途的開關），不用先知道要停在上面才看得到。
 *
 * 兩種都用 aria-describedby 把說明接在開關的 <input> 上，聚焦開關時螢幕閱讀器才念得到
 * （Tooltip 只能描述外層的 <label>）。用 Tooltip 時說明另外放在 hidden 的 span：
 * 被 aria-describedby 指到仍然念得出來，瀏覽模式下也不會多念一次。
 *
 * @param {Object} props
 * @param {string} props.label 開關名稱
 * @param {string} props.hint 開關說明
 * @param {boolean} [props.inline] 說明直接寫在開關下面
 * 其餘屬性（name、value、checked、onChange）直接交給 Switch
 */
export default function HintedSwitch({
  label,
  hint,
  inline = false,
  ...switchProps
}) {
  const hintId = useId();
  const control = (
    <FormControlLabel
      control={
        <Switch
          size="small"
          inputProps={{ "aria-describedby": hintId }}
          {...switchProps}
        />
      }
      label={label}
      sx={SMALL_SWITCH_SX}
    />
  );

  if (inline) {
    return (
      <Box>
        {control}
        <Typography
          id={hintId}
          component="p"
          variant="caption"
          color="text.secondary"
          sx={{ pl: LABEL_INDENT }}
        >
          {hint}
        </Typography>
      </Box>
    );
  }

  return (
    <>
      {/* describeChild：說明當描述，不要用 aria-label 蓋掉開關原本的名稱 */}
      <HintTooltip title={hint} describeChild>
        {control}
      </HintTooltip>
      <span id={hintId} hidden>
        {hint}
      </span>
    </>
  );
}
