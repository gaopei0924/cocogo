import IconButton from "@mui/material/IconButton";
import VolumeUpIcon from "@mui/icons-material/VolumeUp";
import { useState } from "react";
import { useAudio } from "../../hooks/Audio";
import { useI18n } from "../../hooks/I18n";
import { canSpeak, speak } from "../../libs/speech";

/**
 * 基础发音/音频播放按钮组件
 *
 * @param {Object} props
 * @param {string} props.src - 音频源的 URL 地址
 */
export function AudioBtn({ src }) {
  // 使用自定义的 useAudio 控制音频加载与播放状态
  const { error, ready, playing, onPlay } = useAudio(src);
  // 只有喇叭圖示，螢幕閱讀器原本只念「按鈕」；滑鼠停上去也沒有說明
  const i18n = useI18n();
  const label = i18n("read_aloud");

  // 如果加载音频出错或音频尚未准备就绪，显示禁用的发音图标
  if (error || !ready) {
    return (
      <IconButton disabled size="small" aria-label={label}>
        <VolumeUpIcon fontSize="inherit" />
      </IconButton>
    );
  }

  // 如果当前音频正在播放，图标高亮为 primary 主题色
  if (playing) {
    return (
      <IconButton color="primary" size="small" aria-label={label} title={label}>
        <VolumeUpIcon fontSize="inherit" />
      </IconButton>
    );
  }

  // 默认正常就绪状态，点击时调用 onPlay 开始播放
  return (
    <IconButton onClick={onPlay} size="small" aria-label={label} title={label}>
      <VolumeUpIcon fontSize="inherit" />
    </IconButton>
  );
}

export function BrowserTtsBtn({ text, lang = "en-US" }) {
  const [speaking, setSpeaking] = useState(false);
  const i18n = useI18n();
  const label = i18n("read_aloud");

  if (!text?.trim() || !canSpeak()) return null;

  const handleSpeak = () => {
    if (speaking) return;

    // 浏览器内置 TTS 没有 audio 元素，因此由按钮自身维护播放状态。
    setSpeaking(true);
    const started = speak(text, lang, {
      onEnd: () => setSpeaking(false),
    });

    if (!started) {
      setSpeaking(false);
    }
  };

  return (
    <IconButton
      color={speaking ? "primary" : "default"}
      // 对齐默认词典按钮：播放中高亮，并忽略重复点击。
      onClick={speaking ? undefined : handleSpeak}
      size="small"
      sx={{ ml: 0.5, verticalAlign: "middle" }}
      aria-label={label}
      title={label}
    >
      <VolumeUpIcon fontSize="inherit" />
    </IconButton>
  );
}
