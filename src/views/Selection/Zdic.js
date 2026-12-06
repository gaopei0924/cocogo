import { useEffect, useState } from "react";
import {
  Typography,
  Stack,
  Divider,
  CircularProgress,
  Box,
} from "@mui/material";
import { apiZdic } from "../../apis/zdic";
import { AudioBtn } from "./AudioBtn";
import { useI18n } from "../../hooks/I18n";
import { kissLog } from "../../libs/log";

// 欄位名稱跟著介面語言（漢典的字典內容本身照原樣顯示）。用函式替換，內容裡的 $& 不會被當成替換語法
const fillLabel = (i18n, key, value) => i18n(key).replace("{0}", () => value);

/**
 * 汉典释义渲染组件 (用于在查询单个中文字符时提供拼音、部首、五笔、繁体及字义释义)
 *
 * @param {Object} props
 * @param {string} props.text - 查询的汉字
 */
export default function Zdic({ text }) {
  const i18n = useI18n();
  // 存放汉典接口返回的数据
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);

  // 监听 text 变化，发起汉典查询
  useEffect(() => {
    if (!text) return;

    // NOTE: 此处引入 active 控制标记，能极好地避免 React 组件在异步请求未返回就被卸载（Unmount）后抛出 setState 警告，同时也能有效防范竞态条件（Race Condition）。
    let active = true;
    // 換字時先清掉上一個字的資料：這次查詢失敗也不會留著上一個字的解釋
    setData(null);
    setFailed(false);
    setLoading(true);

    apiZdic(text)
      .then((res) => {
        if (active) {
          setData(res);
          setLoading(false);
        }
      })
      .catch((err) => {
        if (active) {
          kissLog("zdic lookup error: ", err);
          setFailed(true);
          setLoading(false);
        }
      });

    // 清理函数：将 active 置为 false
    return () => {
      active = false;
    };
  }, [text]);

  if (loading) {
    return (
      <Stack alignItems="center" justifyContent="center" py={2}>
        <CircularProgress size={24} />
      </Stack>
    );
  }

  // 无汉典数据时的备用占位显示
  if (!data) {
    return (
      <Stack spacing={1}>
        <Typography variant="subtitle1" style={{ fontWeight: "bold" }}>
          {text}
        </Typography>
        <Divider />
        <Typography variant="body2" color="text.secondary">
          {i18n(failed ? "dict_lookup_failed" : "dict_not_found")}
        </Typography>
      </Stack>
    );
  }

  return (
    <Stack spacing={1}>
      {/* 汉字标题 */}
      <Typography variant="subtitle1" style={{ fontWeight: "bold" }}>
        {data.text}
      </Typography>
      <Divider />

      {/* 部首与五笔信息 */}
      {(data.bushou || data.wubi) && (
        <Typography variant="body2" color="text.secondary">
          {[
            data.bushou && fillLabel(i18n, "zdic_bushou", data.bushou),
            data.wubi && fillLabel(i18n, "zdic_wubi", data.wubi),
          ]
            .filter(Boolean)
            .join(" · ")}
        </Typography>
      )}

      {/* 繁体与异体字信息 */}
      {(data.fanti || data.yiti) && (
        <Typography variant="body2" color="text.secondary">
          {[
            data.fanti && fillLabel(i18n, "zdic_fanti", data.fanti),
            data.yiti && fillLabel(i18n, "zdic_yiti", data.yiti),
          ]
            .filter(Boolean)
            .join(" · ")}
        </Typography>
      )}

      {/* 字音、拼音发音以及汉典释义多分支 */}
      {data.results && data.results.length > 0 && (
        <Stack spacing={1} mt={1}>
          {data.results.map((res, idx) => (
            <Box key={idx}>
              <Stack direction="row" alignItems="center" spacing={1}>
                {/* 拼音 */}
                <Typography
                  variant="body2"
                  color="primary"
                  style={{ fontWeight: "bold" }}
                >
                  [{res.pinyin}]
                </Typography>
                {/* 汉字发音音频按钮 */}
                {res.audioUrl && <AudioBtn src={res.audioUrl} />}
              </Stack>
              {/* 字义解释列表 */}
              <Box component="ol" sx={{ pl: 3, m: 0, mt: 0.5 }}>
                {res.definitions &&
                  res.definitions.map((def, i) => (
                    <Typography
                      component="li"
                      key={i}
                      variant="body2"
                      sx={{ mb: 0.5 }}
                    >
                      {def}
                    </Typography>
                  ))}
              </Box>
            </Box>
          ))}
        </Stack>
      )}

      {/* 外语英法德翻译对照 (若有) */}
      {(data.en || data.de || data.fr) && (
        <Stack spacing={0.5} mt={1}>
          {data.en && (
            <Typography variant="body2" sx={{ wordBreak: "break-word" }}>
              {fillLabel(i18n, "zdic_en", data.en)}
            </Typography>
          )}
          {data.de && (
            <Typography variant="body2" sx={{ wordBreak: "break-word" }}>
              {fillLabel(i18n, "zdic_de", data.de)}
            </Typography>
          )}
          {data.fr && (
            <Typography variant="body2" sx={{ wordBreak: "break-word" }}>
              {fillLabel(i18n, "zdic_fr", data.fr)}
            </Typography>
          )}
        </Stack>
      )}
    </Stack>
  );
}
