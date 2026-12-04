import { useState, useEffect } from "react";
import TextField from "@mui/material/TextField";
import { limitNumber, limitFloat } from "../libs/utils";
import { useI18n } from "./I18n";

/**
 * 带输入数值验证的文本框 React 组件
 * 用于限制设置面板中的数字配置项（如字体大小、翻译延时等）输入范围
 */
function ValidationInput({
  value, // 外部传入绑定的值
  onChange, // 状态变更回调
  name, // 字段键名
  min, // 最小值约束
  max, // 最大值约束
  isFloat = false, // 是否允许输入浮点数（默认为整数）
  helperText, // 平常的說明文字；數值被調整時暫時換成提示
  ...props // 其他传递给 TextField 的属性
}) {
  const i18n = useI18n();
  // 輸入超出範圍、被調整成上下限時顯示的提示；再次修改就收起來
  const [clampNotice, setClampNotice] = useState("");
  // 使用本地局部状态管理输入框的即时显示文本，防止每次输入都触发全页重绘或校验导致输入卡顿
  const [localValue, setLocalValue] = useState(value);

  // 监听外部 prop value 的改变，保证本地输入框状态与之同步
  useEffect(() => {
    setLocalValue(value);
  }, [value]);

  // 处理本地输入框的值变更
  const handleLocalChange = (e) => {
    setLocalValue(e.target.value);
    setClampNotice("");
  };

  // 核心校验逻辑：在输入框失去焦点 (onBlur) 时触发
  const handleBlur = () => {
    // 清空欄位不代表要用最小值：Number("") 是 0，以前會被調成下限直接存起來
    //（例如逾時清空就變 1 秒，AI 翻譯全部逾時），改成恢復原本的值
    if (String(localValue ?? "").trim() === "") {
      setLocalValue(value);
      return;
    }
    const numValue = Number(localValue);

    // 如果输入的不是一个合法的数字，则自动回滚为原有的 prop value
    if (isNaN(numValue)) {
      setLocalValue(value);
      return;
    }

    // 限制数字大小在指定的 min ~ max 范围内
    const validatedValue = isFloat
      ? limitFloat(numValue, min, max)
      : limitNumber(numValue, min, max);

    // 如果校验后被截断或调整，更新本地显示的值
    if (validatedValue !== numValue) {
      setLocalValue(validatedValue);
    }
    // 超出範圍被調成上下限時說一聲，不然使用者不知道存進去的不是自己打的數字
    if (
      (min !== undefined && numValue < min) ||
      (max !== undefined && numValue > max)
    ) {
      setClampNotice(
        i18n("number_clamped")
          .replace("{min}", String(min ?? ""))
          .replace("{max}", String(max ?? ""))
      );
    }

    // 将最终经过范围校验的数值分发给外部 onChange 回调函数
    onChange({
      target: {
        name: name,
        value: validatedValue,
      },
      preventDefault: () => {},
    });
  };

  return (
    <TextField
      {...props}
      type="number"
      name={name}
      value={localValue}
      onChange={handleLocalChange}
      onBlur={handleBlur}
      helperText={clampNotice || helperText}
    />
  );
}

export default ValidationInput;
