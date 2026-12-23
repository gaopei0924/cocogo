import Accordion from "@mui/material/Accordion";
import AccordionDetails from "@mui/material/AccordionDetails";
import AccordionSummary from "@mui/material/AccordionSummary";
import Box from "@mui/material/Box";
import Stack from "@mui/material/Stack";
import Typography from "@mui/material/Typography";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";

const sectionBorderSx = {
  border: 1,
  borderColor: "divider",
  borderRadius: 1,
};

/**
 * API 設定表單的一個段落：標題加上一組直向排列的欄位。
 *
 * @param {object} props
 * @param {string} props.title 段落標題
 * @param {string} [props.anchor] 整個段落的固定代號，讓搜尋可以跳到這裡（見 settingsIndex.js）
 * @param {React.ReactNode} props.children 段落內的欄位
 */
export function ApiFormSection({ title, anchor, children }) {
  return (
    <Box
      component="section"
      data-setting={anchor}
      sx={{ ...sectionBorderSx, p: 2 }}
    >
      <Typography
        variant="subtitle2"
        component="h3"
        color="text.secondary"
        sx={{ mb: 2 }}
      >
        {title}
      </Typography>
      <Stack spacing={2}>{children}</Stack>
    </Box>
  );
}

/**
 * 可收合的 API 設定段落，給不常調整的效能與進階欄位使用。
 *
 * @param {object} props
 * @param {string} props.title 段落標題
 * @param {boolean} props.expanded 是否展開
 * @param {(expanded: boolean) => void} props.onExpandedChange 展開狀態改變時呼叫
 * @param {boolean} [props.unmountOnExit] 收合時不渲染內容（欄位較重時使用）
 * @param {React.ReactNode} props.children 段落內的欄位
 */
export function ApiFormAccordion({
  title,
  expanded,
  onExpandedChange,
  unmountOnExit = false,
  children,
}) {
  return (
    <Accordion
      disableGutters
      elevation={0}
      expanded={expanded}
      onChange={(_, nextExpanded) => onExpandedChange(nextExpanded)}
      TransitionProps={{ unmountOnExit }}
      sx={{ ...sectionBorderSx, "&:before": { display: "none" } }}
    >
      {/* 收合時沒有渲染內容的，要先打開才找得到裡面的欄位（見 revealSetting.js） */}
      <AccordionSummary
        expandIcon={<ExpandMoreIcon />}
        data-setting-gate={unmountOnExit ? "" : undefined}
      >
        <Typography variant="subtitle2" component="h3" color="text.secondary">
          {title}
        </Typography>
      </AccordionSummary>
      <AccordionDetails sx={{ pt: 0 }}>
        <Stack spacing={2}>{children}</Stack>
      </AccordionDetails>
    </Accordion>
  );
}
