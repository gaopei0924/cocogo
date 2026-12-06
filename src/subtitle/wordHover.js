import { apiMicrosoftDict } from "../apis/index.js";
import { logger } from "../libs/log.js";
import { trustedTypesHelper } from "../libs/trustedTypes.js";
import { BRAND_COLOR } from "../config/brand.js";
import { publishAddWord } from "../libs/addWordChannel.js";
import { isTrustedEvent } from "../libs/trustedEvent";
import { newI18n } from "../config/i18n.js";
import { DEFAULT_UI_LANG } from "../libs/uiLanguage.js";
import { escapeHTML } from "../libs/html.js";

/**
 * 动态向网页 document.head 中注入生词 hover 及详情气泡弹窗所需的 CSS 样式
 */
export const addWordHoverStyles = () => {
  // 如果已经注入过该样式表，直接返回，避免重复创建
  if (document.getElementById("kiss-word-hover-styles")) return;

  const style = document.createElement("style");
  style.id = "kiss-word-hover-styles";
  // 強調色取自品牌色票（取代殘留的舊淺藍）；在 90% 黑的氣泡底上對比約 4.7:1 以上，符合 AA
  style.textContent = `
    /* 鼠标 hover 的单词样式：呈现下划线，指示可点击查词 */
    .kiss-word-hover {
      cursor: pointer;
      text-decoration: underline;
      text-decoration-color: ${BRAND_COLOR};
      text-decoration-thickness: 2px;
    }

    /* 查词气泡弹窗主体样式 */
    .kiss-word-tooltip {
      position: fixed;
      background: rgba(0, 0, 0, 0.9);
      color: white;
      border-radius: 6px;
      padding: 12px;
      font-size: 14px;
      z-index: 2147483647;
      max-width: 300px;
      word-wrap: break-word;
      box-shadow: 0 4px 12px rgba(0, 0, 0, 0.4);
      backdrop-filter: blur(4px);
      border: 1px solid rgba(255, 255, 255, 0.1);
      font-family: Arial, sans-serif;
    }

    /* 气泡弹窗头部（包含单词名和关闭按钮） */
    .kiss-word-tooltip-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 8px;
      font-weight: bold;
      font-size: 16px;
      color: ${BRAND_COLOR};
    }

    /* 关闭气泡弹窗的 X 按钮 */
    .kiss-word-tooltip-close {
      background: none;
      border: none;
      color: #aaa;
      cursor: pointer;
      font-size: 18px;
      padding: 0;
      margin-left: 10px;
      width: 24px;
      height: 24px;
      display: flex;
      align-items: center;
      justify-content: center;
    }

    .kiss-word-tooltip-close:hover {
      color: white;
      background: rgba(255, 255, 255, 0.1);
      border-radius: 50%;
    }

    /* 释义加载中状态文案 */
    .kiss-word-loading {
      color: #bbb;
      font-style: italic;
    }

    /* 单词词性释义行 */
    .kiss-word-definition {
      margin: 4px 0;
    }

    /* 词性前缀标记（如 n. / v. 等） */
    .kiss-word-pos {
      color: ${BRAND_COLOR};
      font-weight: bold;
    }

    /* 音标字符样式 */
    .kiss-word-phonetic {
      color: #bbb;
      font-style: italic;
      margin-right: 10px;
    }

    /* 例句包裹区 */
    .kiss-word-example {
      margin-top: 10px;
      padding-top: 8px;
      border-top: 1px solid #444;
    }

    .kiss-word-example-title {
      font-weight: bold;
      margin-bottom: 5px;
    }

    /* 例句英文正文 */
    .kiss-word-example-sentence {
      margin-bottom: 3px;
    }

    /* 例句中文翻译 */
    .kiss-word-example-translation {
      color: #bbb;
      font-style: italic;
    }
  `;
  document.head.appendChild(style);
};

/**
 * 使用正则表达式，将英文字幕文本中的每一个独立英文单词（包括带单引号/撇号的如 it's）使用 span 标签包裹。
 *
 * @param {string} text - 原文字幕字符串
 * @returns {string} 替换为带 span 标签的 HTML 字符串
 */
export function wrapWordsWithSpans(text) {
  return String(text || "").replace(
    /\b([a-zA-Z]+(?:'[a-zA-Z]+)?)\b/g,
    '<span class="kiss-subtitle-word" data-word="$1">$1</span>'
  );
}

// 氣泡標題列：單字與關閉鈕。
// 不能寫行內 onclick：HTML 會先經過 DOMPurify（trustedTypesHelper.createHTML），事件屬性會被拿掉，
// 關閉鈕的點擊與念給螢幕閱讀器聽的名稱改由 #setTooltipContent 在寫入內容後另外補上
const tooltipHeaderHtml = (word) => `<div class="kiss-word-tooltip-header">
          <span>${word}</span>
          <button type="button" class="kiss-word-tooltip-close">×</button>
        </div>`;

export class WordTooltipController {
  // 氣泡裡的文字跟著介面語言（以前寫死英文的 Looking up... 與中文的「例句」）
  #i18n;

  /**
   * @param {object} options
   * @param {Function} [options.getVideoContainer] 取得播放器容器，用來決定氣泡位置
   * @param {Function} [options.getTimestamp] 取得目前字幕的時間（毫秒），收進生詞本用
   * @param {string} [options.uiLang] 介面語言；沒給時用預設的繁體中文
   */
  constructor({ getVideoContainer, getTimestamp, uiLang } = {}) {
    this.getVideoContainer = getVideoContainer;
    this.getTimestamp = getTimestamp;
    this.#i18n = newI18n(uiLang || DEFAULT_UI_LANG);
    this.tooltipEl = null;
    this.hoverTimeout = null;
    this.activeWordEl = null;
  }

  attachSpanListeners(root, getTimestamp = this.getTimestamp) {
    if (!root) return;

    const spans = root.querySelectorAll(".kiss-subtitle-word");
    spans.forEach((span) => {
      if (span.dataset.kissListenerAttached) return;
      const enterHandler = (event) =>
        this.#handleWordHover(event, getTimestamp);
      const leaveHandler = (event) => this.#handleWordHoverOut(event);
      span.addEventListener("pointerenter", enterHandler);
      span.addEventListener("pointerleave", leaveHandler);
      span.dataset.kissListenerAttached = "1";
    });
  }

  destroy() {
    this.clearHoverState();
  }

  clearHoverState() {
    if (this.hoverTimeout) {
      clearTimeout(this.hoverTimeout);
      this.hoverTimeout = null;
    }
    this.activeWordEl?.classList.remove("kiss-word-hover");
    this.activeWordEl = null;
    this.hideWordTooltip();
  }

  // 🔒 只認真實的滑鼠移入：字幕單字掛在 YouTube 頁面 DOM，網頁腳本能派送偽造的
  //    pointerenter 讓 Cocogo 逐字查字典（對外網路請求）
  #handleWordHover(event, getTimestamp) {
    if (!isTrustedEvent(event)) return;
    const target = event.target;
    if (!target.classList.contains("kiss-subtitle-word")) return;

    if (this.hoverTimeout) {
      clearTimeout(this.hoverTimeout);
      this.hoverTimeout = null;
    }

    target.classList.add("kiss-word-hover");
    this.activeWordEl = target;

    this.hoverTimeout = setTimeout(() => {
      this.showWordTooltip(target.dataset.word, {
        timestamp: getTimestamp?.() ?? 0,
      });
    }, 300);
  }

  #handleWordHoverOut(event) {
    const target = event.target;
    if (!target.classList.contains("kiss-subtitle-word")) return;

    target.classList.remove("kiss-word-hover");
    if (this.activeWordEl === target) {
      this.activeWordEl = null;
    }

    if (this.hoverTimeout) {
      clearTimeout(this.hoverTimeout);
      this.hoverTimeout = null;
    }

    this.hoverTimeout = setTimeout(() => {
      this.hideWordTooltip();
    }, 100);
  }

  async showWordTooltip(word, { timestamp = 0 } = {}) {
    if (this.tooltipEl) {
      this.tooltipEl.remove();
    }

    this.tooltipEl = document.createElement("div");
    this.tooltipEl.className = "kiss-word-tooltip";
    const loadingEl = document.createElement("div");
    loadingEl.className = "kiss-word-loading";
    loadingEl.textContent = this.#i18n("dict_looking_up");
    this.tooltipEl.appendChild(loadingEl);

    const videoContainer = this.getVideoContainer?.();
    if (videoContainer) {
      const containerRect = videoContainer.getBoundingClientRect();
      const tooltipWidth = 300;
      const tooltipHeight = 400;

      const left = containerRect.right - tooltipWidth - 45;
      const top = containerRect.top + 20;

      const maxLeft = window.innerWidth - tooltipWidth - 10;
      this.tooltipEl.style.left = Math.min(maxLeft, Math.max(10, left)) + "px";
      this.tooltipEl.style.top = Math.max(10, top) + "px";
      this.tooltipEl.style.maxWidth = tooltipWidth + "px";
      this.tooltipEl.style.maxHeight = tooltipHeight + "px";
      this.tooltipEl.style.overflow = "auto";
    }

    document.body.appendChild(this.tooltipEl);

    try {
      const dictResult = await apiMicrosoftDict(word);
      const { phonetic, definition, examples } =
        this.#extractDictionaryData(dictResult);

      this.#dispatchAddWord({
        word,
        phonetic,
        definition,
        examples,
        timestamp,
      });
      this.#renderDictionaryResult(word, dictResult);
    } catch (error) {
      logger.info("Dictionary lookup failed for word:", word, error);
      this.#dispatchAddWord({
        word,
        phonetic: "",
        definition: "",
        examples: [],
        timestamp,
      });

      this.#setTooltipContent(`${tooltipHeaderHtml(word)}
      <div class="kiss-word-definition">${this.#text("dict_lookup_failed")}</div>`);
    }
  }

  hideWordTooltip() {
    if (this.tooltipEl) {
      this.tooltipEl.remove();
      this.tooltipEl = null;
    }
  }

  #extractDictionaryData(dictResult) {
    let phonetic = "";
    if (dictResult && dictResult.aus) {
      const usPhonetic = dictResult.aus.find((au) => au.key === "美");
      if (usPhonetic && usPhonetic.phonetic) {
        phonetic = usPhonetic.phonetic;
      } else if (dictResult.aus.length > 0 && dictResult.aus[0].phonetic) {
        phonetic = dictResult.aus[0].phonetic;
      }
    }

    let definition = "";
    if (dictResult && dictResult.trs) {
      definition = dictResult.trs
        .slice(0, 3)
        .map((tr) => `${tr.pos ? tr.pos + " " : ""}${tr.def}`)
        .join("; ");
    }

    let examples = [];
    if (dictResult && dictResult.sentences) {
      examples = dictResult.sentences.slice(0, 2).map((sentence) => ({
        eng: sentence.eng,
        chs: sentence.chs,
      }));
    }

    return { phonetic, definition, examples };
  }

  // 🔒 走模組內的生詞通道，不在 document 上派送事件（見 libs/addWordChannel.js）
  #dispatchAddWord(detail) {
    publishAddWord(detail);
  }

  #renderDictionaryResult(word, dictResult) {
    if (
      dictResult &&
      (dictResult.trs || dictResult.aus || dictResult.sentences)
    ) {
      let content = tooltipHeaderHtml(word);

      if (dictResult.aus && dictResult.aus.length > 0) {
        content += "<div>";
        dictResult.aus.forEach((au) => {
          if (au.phonetic) {
            content += `<span class="kiss-word-phonetic">${au.phonetic}</span>`;
          }
        });
        content += "</div>";
      }

      if (dictResult.trs) {
        dictResult.trs.slice(0, 3).forEach((tr) => {
          content += `<div class="kiss-word-definition">${tr.pos ? '<span class="kiss-word-pos">' + tr.pos + "</span> " : ""}${tr.def}</div>`;
        });
      }

      if (dictResult.sentences && dictResult.sentences.length > 0) {
        content += `<div class="kiss-word-example">
            <div class="kiss-word-example-title">${this.#text("dict_examples")}</div>`;
        dictResult.sentences.slice(0, 2).forEach((sentence) => {
          content += `<div class="kiss-word-example-sentence">${sentence.eng}</div>
              <div class="kiss-word-example-translation">${sentence.chs}</div>`;
        });
        content += "</div>";
      }

      this.#setTooltipContent(content);
      return;
    }

    this.#setTooltipContent(`${tooltipHeaderHtml(word)}
        <div class="kiss-word-definition">${this.#text("dict_not_found")}</div>`);
  }

  // 介面文案要拼進 HTML 字串：先跳脫，譯者寫的 < 或 & 才不會被當成標籤（也不會被 DOMPurify 吃掉）
  #text(key) {
    return escapeHTML(this.#i18n(key));
  }

  // 寫入氣泡內容並綁定關閉鈕；查詢期間氣泡已被關閉（tooltipEl 為 null）時直接略過
  #setTooltipContent(html) {
    if (!this.tooltipEl) return;
    this.tooltipEl.innerHTML = trustedTypesHelper.createHTML(html);
    const closeButton = this.tooltipEl.querySelector(
      ".kiss-word-tooltip-close"
    );
    if (!closeButton) return;
    // 「×」念不出意思：名稱在清洗之後才補上，DOMPurify 的設定怎麼改都不會把它拿掉
    closeButton.setAttribute("aria-label", this.#i18n("close"));
    closeButton.addEventListener("click", () => this.hideWordTooltip());
  }
}
