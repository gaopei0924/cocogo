import Stack from "@mui/material/Stack";
import { useEffect, useMemo, useRef, useState } from "react";
import Typography from "@mui/material/Typography";
import Accordion from "@mui/material/Accordion";
import AccordionSummary from "@mui/material/AccordionSummary";
import AccordionDetails from "@mui/material/AccordionDetails";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import Tabs from "@mui/material/Tabs";
import Tab from "@mui/material/Tab";
import { useI18n } from "../../hooks/I18n";
import Box from "@mui/material/Box";
import { useFavWords } from "../../hooks/FavWords";
import DictCont from "../Selection/DictCont";
import AiDictCont from "../Selection/AiDictCont";
import SugCont from "../Selection/SugCont";
import Zdic from "../Selection/Zdic";
import DownloadButton from "./DownloadButton";
import UploadButton from "./UploadButton";
import Button from "@mui/material/Button";
import ClearAllIcon from "@mui/icons-material/ClearAll";
import Alert from "@mui/material/Alert";
import IconButton from "@mui/material/IconButton";
import DeleteIcon from "@mui/icons-material/Delete";
import CloseIcon from "@mui/icons-material/Close";
import FileDownloadIcon from "@mui/icons-material/FileDownload";
import TextField from "@mui/material/TextField";
import MenuItem from "@mui/material/MenuItem";
import Tooltip from "@mui/material/Tooltip";
import { isSingleChineseChar, isValidWord } from "../../libs/utils";
import { kissLog } from "../../libs/log";
import { getSetting } from "../../libs/storage";
import { useConfirm } from "../../hooks/Confirm";
import { useSetting } from "../../hooks/Setting";
import { useAlert } from "../../hooks/Alert";
import EmptyState from "./EmptyState";
import { parseWordsImport, WORDS_CSV_HEADER } from "../../libs/wordImport";
import {
  exportColon,
  exportLabels,
  exportLine,
  formatExportTime,
} from "../../libs/wordExport";
import { dictHandlers } from "../Selection/DictHandler";
import { usesFullwidthPunctuation } from "../../libs/uiLanguage";
import {
  DEFAULT_SETTING,
  DEFAULT_TRANBOX_SETTING,
  OPT_DICT_MAP,
  OPT_SUG_MAP,
  PROMPT_MODE_FOLLOW_API,
  SYNC_FILE_PREFIX,
  findPromptBySlug,
  resolveApiPromptList,
  hasThirdPartyConsent,
} from "../../config";

function resolveAiDictApiSetting({
  aiDictApiSlug,
  aiDictPromptSlug = PROMPT_MODE_FOLLOW_API,
  prompts = [],
  transApis = [],
}) {
  if (!aiDictApiSlug || aiDictApiSlug === "-") {
    return null;
  }

  const apiSetting = transApis.find((api) => api.apiSlug === aiDictApiSlug);
  if (!apiSetting) {
    return null;
  }

  if (aiDictPromptSlug === PROMPT_MODE_FOLLOW_API) {
    return apiSetting.dictPrompt ? apiSetting : null;
  }

  const prompt = findPromptBySlug(prompts, aiDictPromptSlug);
  if (!prompt) {
    return null;
  }

  return {
    ...apiSetting,
    dictPromptSlug: prompt.slug,
    dictPrompt: prompt.systemPrompt,
    dictUserPrompt: prompt.userPrompt,
  };
}

// 收藏詞彙清單的排序：預設照字母（跟原本一樣），也可以讓最新收藏的排前面
const FAV_SORT_AZ = "az";
const FAV_SORT_NEWEST = "newest";

// 最新收藏在前：沒有收藏時間的舊資料排最後；同一次匯入的字收藏時間相同，再照字母排
const compareNewest = ([wordA, dataA], [wordB, dataB]) =>
  (Number(dataB?.createdAt) || 0) - (Number(dataA?.createdAt) || 0) ||
  wordA.localeCompare(wordB);

// 刪除鈕放在折疊面板的標題列裡：點它不要順便展開／收起面板
const stopSummaryToggle = (e) => {
  e.stopPropagation();
};

/**
 * 单个生词的折叠手风琴面板组件
 *
 * @param {Object} props
 * @param {string} props.word - 生词/词组文本
 * @param {number} props.index - 单词在生词表中的序号
 * @param {number} [props.createdAt] - 收藏生词的创建时间戳
 * @param {number} [props.timestamp] - 关联的视频播放时间戳 (毫秒)
 * @param {(word: string) => void} props.onRemove - 按下這個字的刪除鈕
 */
function FavAccordion({
  word,
  index,
  createdAt,
  timestamp,
  tranboxSetting,
  transApis,
  prompts,
  onRemove,
}) {
  // 控制当前手风琴展开与收起状态
  const [expanded, setExpanded] = useState(false);
  // 提取配置中用户选择的查词词典 (enDict) 和联想源 (enSug)
  const { enDict, enSug, aiDictApiSlug, aiDictPromptSlug, fromLang, toLang } =
    tranboxSetting || DEFAULT_TRANBOX_SETTING;
  const i18n = useI18n();
  // Bing／有道字典、漢典與輸入建議是第三方服務：使用者同意後才查（見 config/setting.js）
  const { setting } = useSetting();
  const allowLookups = hasThirdPartyConsent(setting);
  const [dictTab, setDictTab] = useState("default");
  const isWord = useMemo(() => isValidWord(word), [word]);
  const isChineseChar = useMemo(() => isSingleChineseChar(word), [word]);
  const defaultDictAvailable =
    allowLookups && ((isWord && OPT_DICT_MAP.has(enDict)) || isChineseChar);
  const aiDictApiSetting = useMemo(
    () =>
      resolveAiDictApiSetting({
        aiDictApiSlug,
        aiDictPromptSlug,
        prompts,
        transApis,
      }),
    [aiDictApiSlug, aiDictPromptSlug, prompts, transApis]
  );
  const aiDictAvailable = Boolean(word?.trim() && aiDictApiSetting);
  // 什麼都沒得查時說明原因，不留一塊空白：片語這類內建字典查不到，或英文字典和輸入建議都停用了；
  // 有得查、只是還沒同意使用第三方服務的，說要先同意
  const lookupHint = (() => {
    if (aiDictAvailable) return "";
    const canAskWord =
      isWord && (OPT_DICT_MAP.has(enDict) || OPT_SUG_MAP.has(enSug));
    if (!canAskWord && !isChineseChar) return "dict_not_found";
    return allowLookups ? "" : "third_party_lookup_paused";
  })();
  // AI 字典打開過一次之後，切到預設字典只藏起來、不卸載（同 Selection/TranForm.js）：
  // 卸載會取消還在生成的查詢（見 AiDictCont 的 releasePending），切回來又要重送、多花一次額度。
  // 這些值變了就卸載，舊的查詢才會取消，也不在背景替沒打開的分頁送請求
  const aiDictKey = JSON.stringify([word, fromLang, toLang, aiDictApiSetting]);
  const aiDictTabShown = !defaultDictAvailable || dictTab === "ai";
  const [aiDictShownKey, setAiDictShownKey] = useState("");
  useEffect(() => {
    if (!expanded) {
      // 收起面板時 AI 字典跟著卸載；再展開時停在預設字典的話，不在背景重新查
      setAiDictShownKey("");
    } else if (aiDictAvailable && aiDictTabShown) {
      setAiDictShownKey(aiDictKey);
    }
  }, [expanded, aiDictKey, aiDictAvailable, aiDictTabShown]);

  // 展开折叠切换处理
  const handleChange = (e) => {
    setExpanded((pre) => !pre);
  };

  // 将时间戳 (毫秒数) 格式化为 MM:SS 格式，方便视频时间跳转提示展示
  const formatTime = (milliseconds) => {
    if (!milliseconds) return "";
    const totalSeconds = Math.floor(milliseconds / 1000);
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${minutes}:${seconds.toString().padStart(2, "0")}`;
  };

  // 处理点击跳转到视频指定时间点的事件
  const jumpToTime = (e) => {
    e.stopPropagation();
    if (timestamp) {
      // 通过 window.postMessage 向主页面发送跨文档消息，通知视频播放器跳转到对应时间
      window.postMessage(
        {
          type: "KISS_TRANSLATOR_JUMP_TO_TIME",
          time: timestamp,
        },
        "*"
      );
    }
  };

  return (
    <Accordion expanded={expanded} onChange={handleChange}>
      <AccordionSummary expandIcon={<ExpandMoreIcon />}>
        <Stack
          direction="row"
          alignItems="center"
          spacing={1}
          sx={{ width: "100%", minWidth: 0 }}
        >
          <Typography sx={{ flexGrow: 1, minWidth: 0 }}>
            {/* 序号与生词本身 */}
            {`${index + 1}. ${word}`}
            {/* 若带有视频时间戳，展示可点击跳转的时间按钮 */}
            {timestamp && (
              <Button
                size="small"
                onClick={jumpToTime}
                style={{
                  minWidth: "auto",
                  padding: "0 4px",
                  marginLeft: "10px",
                  fontSize: "0.9rem",
                  textTransform: "none",
                }}
              >
                {formatTime(timestamp)}
              </Button>
            )}
          </Typography>
          {/* 刪掉這一個字（原本只能「清除全部」，或回到網頁上重新選這個字再按一次愛心） */}
          <Tooltip title={i18n("delete")}>
            <IconButton
              size="small"
              aria-label={i18n("fav_word_delete_label").replace(
                "{word}",
                () => word
              )}
              onPointerDown={stopSummaryToggle}
              onClick={(e) => {
                stopSummaryToggle(e);
                onRemove(word);
              }}
            >
              <DeleteIcon fontSize="small" />
            </IconButton>
          </Tooltip>
        </Stack>
      </AccordionSummary>
      <AccordionDetails>
        {/* 仅在展开时懒加载渲染词典解释与联想提示组件，以提升长列表性能 */}
        {expanded && (
          <Stack spacing={2}>
            {(defaultDictAvailable || aiDictAvailable) && (
              <Box>
                {aiDictAvailable ? (
                  <>
                    <Tabs
                      value={defaultDictAvailable ? dictTab : "ai"}
                      onChange={(_, value) => setDictTab(value)}
                      variant="scrollable"
                      allowScrollButtonsMobile
                      sx={{ minHeight: 36, mb: 1 }}
                    >
                      {defaultDictAvailable && (
                        <Tab
                          value="default"
                          label={i18n("default_dict", "默认词典")}
                          sx={{ minHeight: 36, py: 0.5 }}
                        />
                      )}
                      <Tab
                        value="ai"
                        label={i18n("ai_dict", "AI词典")}
                        sx={{ minHeight: 36, py: 0.5 }}
                      />
                    </Tabs>
                    {defaultDictAvailable && dictTab === "default" && (
                      <>
                        {isWord && OPT_DICT_MAP.has(enDict) && (
                          <DictCont text={word} enDict={enDict} />
                        )}
                        {isChineseChar && <Zdic text={word} />}
                      </>
                    )}
                    {(aiDictTabShown || aiDictShownKey === aiDictKey) && (
                      <Box
                        sx={aiDictTabShown ? undefined : { display: "none" }}
                      >
                        <AiDictCont
                          text={word}
                          fromLang={fromLang}
                          speechLang={fromLang}
                          toLang={toLang}
                          apiSetting={aiDictApiSetting}
                        />
                      </Box>
                    )}
                  </>
                ) : (
                  <>
                    {isWord && OPT_DICT_MAP.has(enDict) && (
                      <DictCont text={word} enDict={enDict} />
                    )}
                    {isChineseChar && <Zdic text={word} />}
                  </>
                )}
              </Box>
            )}
            {/* 🔒 和選字翻譯框一樣，只有單一英文單字才查輸入建議：中文字送過去沒有用，隱私權政策也是這樣寫的 */}
            {allowLookups && isWord && OPT_SUG_MAP.has(enSug) && (
              <SugCont text={word} enSug={enSug} />
            )}
            {lookupHint && (
              <Typography variant="body2" color="text.secondary">
                {i18n(lookupHint)}
              </Typography>
            )}
          </Stack>
        )}
      </AccordionDetails>
    </Accordion>
  );
}

/**
 * 生词本管理器主页面组件 (用于查看、检索、清空和导入导出收藏的词汇)
 */
export default function FavWords() {
  const i18n = useI18n();
  // 全局生词管理 Hook，提供生词字典、单纯单词列表、合并导入、單字刪除與復原、清空方法
  const { favList, wordList, mergeWords, removeWord, restoreWord, clearWords } =
    useFavWords();
  const { setting } = useSetting();
  const { transApis, prompts, subtitleSetting, tranboxSetting } =
    setting || DEFAULT_SETTING;
  const resolvedTransApis = useMemo(
    () => resolveApiPromptList(transApis, prompts, subtitleSetting),
    [prompts, subtitleSetting, transApis]
  );
  const confirm = useConfirm();
  const alert = useAlert();
  // 「匯出釋義」會把每個收藏的字送到 Bing／有道字典：跟單字面板的字典一樣，同意使用第三方服務才能用
  const allowLookups = hasThirdPartyConsent(setting);
  // 匯出按鈕後面的檔案格式：中日文介面用全形括號，和設定頁其他標籤一致（「匯出（CSV）」）
  const exportAs = (format) =>
    usesFullwidthPunctuation(setting?.uiLang)
      ? `${i18n("export")}（${format}）`
      : `${i18n("export")} (${format})`;
  const [query, setQuery] = useState("");
  const [sortBy, setSortBy] = useState(FAV_SORT_AZ);
  // 剛刪掉的字與它原本的資料，給「復原」用
  const [deleted, setDeleted] = useState(null);
  // 鍵盤操作：刪除後焦點移到「復原」；復原或關掉提示後回到搜尋框，不會掉回頁面最上面
  const undoRef = useRef(null);
  const searchRef = useRef(null);
  const focusSearchRef = useRef(false);

  useEffect(() => {
    if (deleted) {
      undoRef.current?.focus();
    }
  }, [deleted]);

  useEffect(() => {
    // 復原的字要等儲存更新後才回到清單（清單原本是空的時，搜尋框也要等那時才出現）
    if (focusSearchRef.current && !deleted && favList.length > 0) {
      focusSearchRef.current = false;
      searchRef.current?.focus();
    }
  }, [deleted, favList.length]);

  // 畫面上顯示的清單：搜尋（不分大小寫，比對字的任一部分）後再排序；匯出仍然是全部的字
  const trimmedQuery = query.trim();
  const shownList = useMemo(() => {
    const needle = trimmedQuery.toLowerCase();
    const list = needle
      ? favList.filter(([word]) => word.toLowerCase().includes(needle))
      : favList;
    return sortBy === FAV_SORT_NEWEST ? [...list].sort(compareNewest) : list;
  }, [favList, trimmedQuery, sortBy]);

  // 导入解析方法：txt 每一行一個字，CSV 取第一欄（認得這裡匯出的 CSV），匯入後告訴使用者結果
  const handleImport = async (data) => {
    try {
      const { words, total } = parseWordsImport(data);
      if (total === 0) {
        alert.warning(i18n("import_words_none"));
        return;
      }
      const { added, ok } = await mergeWords(words);
      if (!ok) {
        alert.error(i18n("import_words_failed"));
        return;
      }
      const message = i18n("import_words_result")
        .replace("{added}", added)
        .replace("{skipped}", total - added);
      if (added > 0) {
        alert.success(message);
      } else {
        alert.warning(message);
      }
    } catch (err) {
      kissLog("import words", err);
      alert.error(i18n("import_words_failed"));
    }
  };

  // 刪掉一個字；畫面上留一個「復原」，按錯了可以放回去（連同原本的收藏時間等資料）
  const handleRemoveWord = async (word) => {
    const { removed, ok } = await removeWord(word);
    if (!ok) {
      // 沒存到：字還在清單裡，要告訴使用者，不能按了沒反應
      alert.error(i18n("fav_word_save_failed"));
      return;
    }
    // removed 是 null 表示別處已經刪掉了，沒有東西可以復原
    if (removed) {
      focusSearchRef.current = false;
      setDeleted({ word, data: removed });
    }
  };

  const handleUndoRemove = async () => {
    if (!deleted) return;
    const target = deleted;
    focusSearchRef.current = true;
    setDeleted(null);
    const ok = await restoreWord(target.word, target.data);
    if (!ok) {
      // 沒放回去：把「復原」留著讓使用者再試一次，不能讓這個字就這樣不見
      focusSearchRef.current = false;
      setDeleted(target);
      alert.error(i18n("fav_word_save_failed"));
    }
  };

  const handleCloseUndo = () => {
    focusSearchRef.current = true;
    setDeleted(null);
  };

  // 清空整个生词库的二次确认对话框
  const handleClearWords = async () => {
    const isConfirmed = await confirm({
      message: i18n("clear_words_confirm").replace(
        "{count}",
        (wordList || []).length
      ),
      confirmText: i18n("delete_all"),
      cancelText: i18n("cancel"),
      danger: true,
    });
    if (isConfirmed) {
      // 全部清掉之後，不再提供單一個字的「復原」
      focusSearchRef.current = false;
      setDeleted(null);
      clearWords();
    }
  };

  // 导出为格式化纯文本 (.txt) 格式方法
  const handleExportTxt = async () => {
    const fullWordData = [];

    // 从全局内存的 map / map 数据结构中读取收藏的完整释义字段
    for (const [word, data] of favList) {
      fullWordData.push({
        word,
        phonetic: data.phonetic || "",
        definition: data.definition || "",
        examples: data.examples || [],
        timestamp: data.timestamp || null,
      });
    }

    // 標題與欄位名稱跟著介面語言（原本固定簡體中文）
    const uiLang = setting?.uiLang;
    const labels = exportLabels(i18n);
    const lines = [];
    lines.push(labels.title);
    lines.push(exportLine(labels.time, formatExportTime(uiLang), uiLang));
    lines.push("");

    fullWordData.forEach((item, index) => {
      lines.push(`${index + 1}. ${item.word}`);

      // 提取并展示包裹方括号的干净音标
      const cleanPhonetic = item.phonetic;
      if (cleanPhonetic) {
        lines.push(
          `   ${exportLine(labels.phonetic, `[${cleanPhonetic}]`, uiLang)}`
        );
      }

      if (item.definition) {
        lines.push(
          `   ${exportLine(labels.definition, item.definition, uiLang)}`
        );
      }

      // 如果有保存的例句，最多导出 2 条
      if (item.examples && item.examples.length > 0) {
        lines.push(`   ${labels.examples}${exportColon(uiLang)}`);
        item.examples.slice(0, 2).forEach((example, exIndex) => {
          lines.push(`   ${exIndex + 1}. ${example.eng}`);
          if (example.chs) {
            lines.push(`      ${example.chs}`);
          }
        });
      }

      // 导出关联的 YouTube 视频定位播放 URL
      if (item.timestamp) {
        const totalSeconds = Math.floor(item.timestamp / 1000);
        const videoLink = `https://www.youtube.com/watch?t=${totalSeconds}`;
        lines.push(`   ${exportLine(labels.videoLink, videoLink, uiLang)}`);
      }

      lines.push(""); // 空行分隔
    });

    return lines.join("\n");
  };

  // 导出为适合 Excel/Anki 导入的 CSV 电子表格格式方法
  const handleExportCsv = async () => {
    const fullWordData = [];

    for (const [word, data] of favList) {
      fullWordData.push({
        word,
        phonetic: data.phonetic || "",
        definition: data.definition || "",
        examples: data.examples || [],
        timestamp: data.timestamp || null,
      });
    }

    // 表头定义，包含音标、基本释义、例句与译文、视频跳链（匯入時靠這一列認出表頭，見 libs/wordImport.js）
    const header = WORDS_CSV_HEADER;
    const rows = fullWordData.map((item) => {
      // 转义 CSV 字段以防逗号与双引号断句冲突
      const escapeCSVField = (field) => {
        if (!field) return '""';
        return `"${field.toString().replace(/"/g, '""')}"`;
      };

      const cleanPhonetic = item.phonetic;
      const phonetic = cleanPhonetic ? `[${cleanPhonetic}]` : "";
      const definition = item.definition || "";

      let example1 = "";
      let translation1 = "";
      let example2 = "";
      let translation2 = "";

      // 提取最多两个例句
      if (item.examples && item.examples.length > 0) {
        example1 = item.examples[0].eng || "";
        translation1 = item.examples[0].chs || "";
      }

      if (item.examples && item.examples.length > 1) {
        example2 = item.examples[1].eng || "";
        translation2 = item.examples[1].chs || "";
      }

      let videoLink = "";
      if (item.timestamp) {
        const totalSeconds = Math.floor(item.timestamp / 1000);
        videoLink = `https://www.youtube.com/watch?t=${totalSeconds}`;
      }

      return `${escapeCSVField(item.word)},${escapeCSVField(phonetic)},${escapeCSVField(definition)},${escapeCSVField(example1)},${escapeCSVField(translation1)},${escapeCSVField(example2)},${escapeCSVField(translation2)},${escapeCSVField(videoLink)}`;
    });

    const csvContent = [
      `"${exportLabels(i18n).title.replace(/"/g, '""')}",,,,,,,`,
      `,,,,,,,,`,
      header,
      ...rows,
    ].join("\n");

    // 添加 BOM 字节头 (\uFEFF) 强行让 Windows 记事本与 Excel 使用 UTF-8 编码解析中文，杜绝乱码
    return "\uFEFF" + csvContent;
  };

  // 导出为格式美观的 Markdown (.md) 电子学习笔记格式
  const handleExportMd = async () => {
    const fullWordData = [];

    for (const [word, data] of favList) {
      fullWordData.push({
        word,
        phonetic: data.phonetic || "",
        definition: data.definition || "",
        examples: data.examples || [],
        timestamp: data.timestamp || null,
      });
    }

    const uiLang = setting?.uiLang;
    const labels = exportLabels(i18n);
    const colon = exportColon(uiLang);
    const lines = [];
    lines.push(`# ${labels.title}`);
    lines.push(
      `_${exportLine(labels.time, formatExportTime(uiLang), uiLang)}_`
    );
    lines.push("");

    fullWordData.forEach((item, index) => {
      lines.push(`${index + 1}. **${item.word}**`);

      const cleanPhonetic = item.phonetic;
      if (cleanPhonetic) {
        lines.push(`   *${labels.phonetic}${colon}* [${cleanPhonetic}]`);
      }

      if (item.definition) {
        lines.push(`   *${labels.definition}${colon}* ${item.definition}`);
      }

      if (item.examples && item.examples.length > 0) {
        lines.push(`   *${labels.examples}${colon}*`);
        item.examples.slice(0, 2).forEach((example, exIndex) => {
          lines.push(`   ${exIndex + 1}. ${example.eng}`);
          if (example.chs) {
            lines.push(`      ${example.chs}`);
          }
        });
      }

      if (item.timestamp) {
        const totalSeconds = Math.floor(item.timestamp / 1000);
        const videoLink = `https://www.youtube.com/watch?t=${totalSeconds}`;
        lines.push(
          `   *${labels.videoLink}${colon}* [${labels.jumpToTime}](${videoLink})`
        );
      }

      lines.push("");
    });

    return lines.join("\n");
  };

  // 实时调用词典 API 生成包含完整第三方释义的导出文本
  const handleTranslation = async () => {
    // 按鈕在沒同意時已經停用；這裡再擋一次，任何情況下都不會在沒同意時連到 Bing／有道
    if (!hasThirdPartyConsent(setting)) {
      throw new Error("third-party services are not allowed");
    }
    const { enDict } = setting?.tranboxSetting;
    const dict = dictHandlers[enDict];
    if (!dict) return "";

    // 一個字一個字查，字多時要好幾分鐘：每查一個字之前都重讀儲存裡的同意狀態。
    // 中途在「基本設定」（這一頁會關掉，但查詢還在跑）或別的分頁撤回同意，剩下的字就不再送出，也不下載
    const stillAllowed = async () => {
      try {
        return hasThirdPartyConsent(await getSetting());
      } catch (err) {
        kissLog("export translation consent", err);
        return false;
      }
    };

    const tranList = [];
    // 查不到釋義（查詢失敗或沒有結果）的字數，匯出完告訴使用者
    let missing = 0;
    // REVIEW: 循环中串行 await 查词请求。若生词本中存在大量单词，这会导致严重的 HTTP 请求堆积、耗时极长乃至超时。建议改为并发限制（Pool分批）请求，以提升生成速度。
    for (const word of wordList) {
      if (!(await stillAllowed())) {
        throw new Error("third-party services are no longer allowed");
      }
      try {
        const data = await dict.apiFn(word);
        const title = `## ${dict.reWord(data) || word}`;
        const lines = dict.toText(data);
        if (lines.length === 0) {
          missing += 1;
        }
        const tran = lines.map((line) => `- ${line}`).join("\n");
        tranList.push([title, tran].join("\n"));
      } catch (err) {
        missing += 1;
        kissLog("export translation", err);
      }
    }

    if (missing > 0) {
      alert.warning(
        i18n("export_translation_missing").replace("{count}", missing)
      );
    }
    return tranList.join("\n\n");
  };

  return (
    <Box>
      <Stack spacing={3}>
        {/* 生词本操作说明提示条 */}
        <Alert severity="info">{i18n("favorite_words_helper")}</Alert>

        {/* 导入、导出以及清空控制操作按钮栏 */}
        <Stack
          direction="row"
          alignItems="center"
          spacing={2}
          useFlexGap
          flexWrap="wrap"
        >
          {/* 上传导入纯文本生词本按钮 */}
          <UploadButton
            text={i18n("import")}
            handleImport={handleImport}
            fileType="text"
            fileExts={[".txt", ".csv"]}
          />

          {/* 默认纯单词行导出 (.txt) 按钮 */}
          <DownloadButton
            handleData={() => wordList.join("\n")}
            text={i18n("export")}
            fileName={`${SYNC_FILE_PREFIX}-words_${Date.now()}.txt`}
          />

          {/* 格式化带释义与例句的 TXT 导出按钮 */}
          <DownloadButton
            handleData={handleExportTxt}
            text={exportAs("TXT")}
            fileName={`${SYNC_FILE_PREFIX}-words_${Date.now()}.txt`}
          />

          {/* 带释义与例句的 CSV 导出按钮 */}
          <DownloadButton
            handleData={handleExportCsv}
            text={exportAs("CSV")}
            fileName={`${SYNC_FILE_PREFIX}-words_${Date.now()}.csv`}
          />

          {/* 带释义与例句的 Markdown 导出按钮 */}
          <DownloadButton
            handleData={handleExportMd}
            text={exportAs("MD")}
            fileName={`${SYNC_FILE_PREFIX}-words_${Date.now()}.md`}
          />

          {/* 第三方词典翻译释义 Markdown 导出按钮：沒同意使用第三方服務時停用，原因寫在按鈕列下面 */}
          {allowLookups ? (
            <DownloadButton
              handleData={handleTranslation}
              text={i18n("export_translation")}
              fileName={`${SYNC_FILE_PREFIX}-words_${Date.now()}.md`}
            />
          ) : (
            <Button
              size="small"
              variant="outlined"
              disabled
              startIcon={<FileDownloadIcon />}
              aria-describedby="export-translation-need-consent"
            >
              {i18n("export_translation")}
            </Button>
          )}
          {/* 一键清空所有生词 */}
          <Button
            size="small"
            variant="outlined"
            onClick={handleClearWords}
            startIcon={<ClearAllIcon />}
          >
            {i18n("clear_all")}
          </Button>
        </Stack>

        {/* 「匯出釋義」停用的原因：直接寫出來，鍵盤、螢幕報讀與觸控也看得到（停用的按鈕拿不到焦點，滑鼠提示只有滑鼠看得到） */}
        {!allowLookups && (
          <Typography
            id="export-translation-need-consent"
            variant="body2"
            color="text.secondary"
          >
            {i18n("export_translation_need_consent")}
          </Typography>
        )}

        {/* 還沒有收藏任何詞彙：說明怎麼收藏 */}
        {favList.length === 0 && <EmptyState text={i18n("words_empty")} />}

        {/* 搜尋、排序與字數 */}
        {favList.length > 0 && (
          <Stack
            direction="row"
            alignItems="center"
            spacing={2}
            useFlexGap
            flexWrap="wrap"
          >
            <TextField
              size="small"
              type="search"
              label={i18n("fav_words_search")}
              inputRef={searchRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              sx={{ minWidth: 220 }}
            />
            <TextField
              select
              size="small"
              name="favWordsSort"
              label={i18n("fav_words_sort")}
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value)}
              sx={{ minWidth: 160 }}
            >
              <MenuItem value={FAV_SORT_AZ}>
                {i18n("fav_words_sort_az")}
              </MenuItem>
              <MenuItem value={FAV_SORT_NEWEST}>
                {i18n("fav_words_sort_newest")}
              </MenuItem>
            </TextField>
            <Typography
              variant="body2"
              color="text.secondary"
              data-testid="fav-words-count"
            >
              {trimmedQuery
                ? i18n("fav_words_count_filtered")
                    .replace("{shown}", shownList.length)
                    .replace("{count}", favList.length)
                : i18n("fav_words_count").replace("{count}", favList.length)}
            </Typography>
          </Stack>
        )}

        {/* 剛刪掉一個字：可以復原 */}
        {deleted && (
          <Alert
            severity="info"
            action={
              <>
                <Button
                  ref={undoRef}
                  color="inherit"
                  size="small"
                  onClick={handleUndoRemove}
                >
                  {i18n("fav_word_undo")}
                </Button>
                <IconButton
                  color="inherit"
                  size="small"
                  aria-label={i18n("close")}
                  onClick={handleCloseUndo}
                >
                  <CloseIcon fontSize="small" />
                </IconButton>
              </>
            }
          >
            {i18n("fav_word_deleted").replace("{word}", () => deleted.word)}
          </Alert>
        )}

        {/* 搜尋不到 */}
        {favList.length > 0 && shownList.length === 0 && (
          <EmptyState
            text={i18n("fav_words_no_match").replace(
              "{query}",
              // 用函式代入：搜尋字裡的 $& 之類不會被 replace 當成特殊符號
              () => trimmedQuery
            )}
          />
        )}

        {/* 手风琴风折叠的生词列表区域 */}
        <Box>
          {shownList.map(([word, { createdAt, timestamp }], index) => (
            <FavAccordion
              key={word}
              index={index}
              word={word}
              createdAt={createdAt}
              timestamp={timestamp}
              tranboxSetting={tranboxSetting}
              transApis={resolvedTransApis}
              prompts={prompts}
              onRemove={handleRemoveWord}
            />
          ))}
        </Box>
      </Stack>
    </Box>
  );
}
