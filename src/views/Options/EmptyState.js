import Box from "@mui/material/Box";
import Typography from "@mui/material/Typography";

/**
 * 清單是空的時候顯示的說明：告訴使用者這裡會放什麼、怎麼加進來。
 * 原本清單空著就是一片空白，看不出是還沒載入、出錯，還是本來就沒有東西。
 *
 * @param {object} props
 * @param {string} props.text 說明文字
 */
export default function EmptyState({ text }) {
  return (
    <Box
      role="status"
      sx={{
        border: "1px dashed",
        borderColor: "divider",
        borderRadius: "10px",
        px: 3,
        py: 4,
        textAlign: "center",
      }}
    >
      <Typography variant="body2" color="text.secondary">
        {text}
      </Typography>
    </Box>
  );
}
