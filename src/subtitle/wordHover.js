import { apiMicrosoftDict } from "../apis/index.js";
import { logger } from "../libs/log.js";
import { trustedTypesHelper } from "../libs/trustedTypes.js";
import { BRAND_COLOR } from "../config/brand.js";
import { publishAddWord } from "../libs/addWordChannel.js";
import { isTrustedEvent } from "../libs/trustedEvent";
import { newI18n } from "../config/i18n.js";
import { DEFAULT_UI_LANG } from "../libs/uiLanguage.js";
import { escapeHTML } from "../libs/html.js";
import { watchRealHover } from "./realHover.js";

// 滑鼠停在單字上這麼久才查，只是經過的不查
const LOOKUP_DELAY_MS = 300;
// 按著滑鼠鍵滑到說明外面時，從這些事件看出放開了沒有
const RELEASE_EVENTS = ["pointerup", "pointermove"];
// 滑鼠離開字幕、離開說明後，等這麼久才關：斜著移過去、稍微滑出去一下都不會中斷
const CLOSE_DELAY_MS = 300;

const TOOLTIP_WIDTH = 320;
const TOOLTIP_MAX_HEIGHT = 400;
// 上方有這麼高就放上方（看得到解釋和一個例句，再多的在裡面捲）；沒有的話放上下比較空的那一邊
const TOOLTIP_COMFORT_HEIGHT = 260;
const TOOLTIP_GAP = 6; // 說明和字幕之間看起來的間隔
const VIEWPORT_MARGIN = 8; // 說明離視窗邊緣至少這麼遠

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

    /* 查词气泡弹窗的外層：只管位置，看不見。
       說明和字幕之間看起來的間隔是它的內距，滑鼠移過來時已經算在說明裡面，不會中斷。
       游標、對齊、選字另外寫明：全螢幕時掛在播放器裡，播放器收起控制列時會把游標藏起來 */
    .kiss-word-tooltip {
      position: fixed;
      z-index: 2147483647;
      box-sizing: border-box;
      width: ${TOOLTIP_WIDTH}px;
      max-width: calc(100vw - ${VIEWPORT_MARGIN * 2}px);
      cursor: auto;
      text-align: start;
      user-select: text;
    }
    .kiss-word-tooltip[data-side="above"] {
      padding-bottom: ${TOOLTIP_GAP}px;
    }
    .kiss-word-tooltip[data-side="below"] {
      padding-top: ${TOOLTIP_GAP}px;
    }
    .kiss-word-tooltip[data-side="left"] {
      padding-right: ${TOOLTIP_GAP}px;
    }

    /* 查词气泡弹窗主体样式 */
    .kiss-word-tooltip-card {
      display: flex;
      flex-direction: column;
      box-sizing: border-box;
      background: rgba(0, 0, 0, 0.9);
      color: white;
      border-radius: 6px;
      padding: 12px;
      font-size: 14px;
      line-height: 1.4;
      word-wrap: break-word;
      box-shadow: 0 4px 12px rgba(0, 0, 0, 0.4);
      backdrop-filter: blur(4px);
      border: 1px solid rgba(255, 255, 255, 0.1);
      font-family: Arial, sans-serif;
    }

    /* 內容太長時只捲這一塊，單字和關閉鈕一直看得到 */
    .kiss-word-tooltip-body {
      min-height: 0;
      overflow-y: auto;
      overscroll-behavior: contain;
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

    /* 例句中文翻译：中文沒有斜體字形，不用斜體；和下一個例句隔開一點 */
    .kiss-word-example-translation {
      color: #bbb;
      margin-bottom: 6px;
    }
    .kiss-word-example-translation:last-child {
      margin-bottom: 0;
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

// 說明要掛在哪裡：全螢幕時只看得到全螢幕的那個元素。YouTube 網頁是整個頁面一起全螢幕，
// 嵌在別的網站裡的播放器是播放器自己，掛在 body 的話會被它蓋住
const getTooltipHost = () => {
  const fullscreenEl = document.fullscreenElement;
  return fullscreenEl && !fullscreenEl.contains(document.body)
    ? fullscreenEl
    : document.body;
};

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

// 畫面上這個位置現在是不是這個字；是的話回傳它的節點
const findWordAt = (word, x, y) => {
  const el = document.elementFromPoint(x, y)?.closest(".kiss-subtitle-word");
  return el?.dataset.word === word ? el : null;
};

// 正在某個說明裡按著滑鼠鍵選例句，已經滑到外面。字幕和清單各有一個 WordTooltipController，兩邊都要知道
let isDraggingOutside = false;

// 按下在說明裡、放開在外面，瀏覽器會算成點在兩邊共同的上層。播放器自己全螢幕時那是播放器，會變成播放或暫停。
// 點擊緊接在放開之後，不會動到下一次的
const stopClick = (event) => event.stopPropagation();
const skipClickOfThisRelease = () => {
  window.addEventListener("click", stopClick, true);
  setTimeout(() => window.removeEventListener("click", stopClick, true));
};

export class WordTooltipController {
  // 氣泡裡的文字跟著介面語言（以前寫死英文的 Looking up... 與中文的「例句」）
  #i18n;
  #getArea;
  #besideArea;
  #closeDelay;
  #onClose;
  #wordEl = null; // 說明在講的那個字。滑鼠可能已經移到說明裡，和 activeWordEl（有底線的字）不一定一樣
  #anchor = null; // 說明打開時那個字與整塊字幕的位置：查到結果、說明變高時照同樣的位置再放一次
  #wordHover = null; // 滑鼠最後停上去的那個字（watchRealHover），見 rest
  #isPointerInside = false; // 滑鼠在說明裡面；按著滑鼠鍵選例句、滑到外面時也算
  #isPressedInside = false; // 滑鼠鍵是在說明裡按下的，還沒放開
  #restoreHost = null; // 按著滑鼠鍵滑到說明外面時，讓旁邊的字又能選（見 #watchRelease）；沒在等放開時是 null
  #lookupCount = 0; // 第幾次查詢，用來認出比較晚回來的舊結果
  #closeOnResize = () => this.clearHoverState();

  /**
   * @param {object} options
   * @param {Function} [options.getArea] 單字所在的整塊字（字幕框、清單），說明不蓋住它
   * @param {boolean} [options.besideArea] 說明放在那一塊的左邊，不放上下（清單用：上下都是正在看的句子）
   * @param {number} [options.closeDelay] 滑鼠離開字幕、離開說明後多久才關（毫秒）
   * @param {Function} [options.getTimestamp] 取得目前字幕的時間（毫秒），收進生詞本用
   * @param {Function} [options.onClose] 說明關掉時呼叫；換成別的字不算
   * @param {string} [options.uiLang] 介面語言；沒給時用預設的繁體中文
   */
  constructor({
    getArea,
    besideArea = false,
    closeDelay = CLOSE_DELAY_MS,
    getTimestamp,
    onClose,
    uiLang,
  } = {}) {
    this.#getArea = getArea;
    this.#besideArea = besideArea;
    this.#closeDelay = closeDelay;
    this.#onClose = onClose;
    this.getTimestamp = getTimestamp;
    this.#i18n = newI18n(uiLang || DEFAULT_UI_LANG);
    this.tooltipEl = null;
    this.hoverTimeout = null;
    this.closeTimeout = null;
    this.activeWordEl = null;
  }

  /** 說明正開著（包括還在查的時候）。 */
  get isOpen() {
    return this.tooltipEl !== null;
  }

  /**
   * 讓一句字幕（字幕框，或清單的一列）裡的單字可以停留查字。
   * 說明在滑鼠離開整句之後才關，不是一離開那個字就關：字在第二行、譯文排在上面的時候，
   * 要先經過其他的字才到得了說明，移得慢也不能中斷。
   */
  attachSpanListeners(root, getTimestamp = this.getTimestamp) {
    if (!root) return;

    // 換一句時字幕框還是同一個，只綁一次
    if (!root.dataset.kissListenerAttached) {
      watchRealHover(root, {
        onEnter: () => {
          // 清單裡移到別句的話，原來那句的說明照常關掉
          if (root.contains(this.#wordEl)) this.#cancelClose();
        },
        onLeave: () => {
          // 等著查的時候重畫過的話，拿掉的那個字不會再收到「離開」
          this.#cancelLookup();
          this.#scheduleClose();
        },
      });
      root.dataset.kissListenerAttached = "1";
    }

    const spans = root.querySelectorAll(".kiss-subtitle-word");
    spans.forEach((span) => {
      if (span.dataset.kissListenerAttached) return;
      // 字幕換了一句、清單捲動時，字會自己跑到沒有動的滑鼠底下：不算停在上面，不查
      const hover = watchRealHover(span, {
        onEnter: (event) => {
          // 拖曳選例句時經過的字：查了說明就換成別的字，選到的就不見了。放開之後再移動才算
          if (isDraggingOutside) {
            hover.rest();
            return;
          }
          this.#wordHover = hover;
          this.#handleWordHover(event, getTimestamp);
        },
        onLeave: (event) => this.#handleWordHoverOut(event),
      });
      span.dataset.kissListenerAttached = "1";
    });
  }

  destroy() {
    this.clearHoverState();
  }

  clearHoverState() {
    this.#cancelLookup();
    this.#cancelClose();
    this.#underline(null);
    this.hideWordTooltip();
  }

  /** 使用者看完了（停在字幕上自己按了播放）：收掉說明；滑鼠還在字上，真的再移動才又查。 */
  rest() {
    this.clearHoverState();
    this.#wordHover?.rest();
  }

  /** 單字從滑鼠底下捲走了（清單捲動）：收掉說明；滑鼠已經移進說明裡看的，留到移出來才關。 */
  closeUnlessReading() {
    if (!this.#isPointerInside) this.clearHoverState();
  }

  /**
   * 字幕、清單重畫過了：說明在講的那個字可能已經拿掉，拿掉的節點不會再收到「滑鼠離開」。
   * 同一句重畫（譯文剛回來）時說明留著，跟到換上的那個字；換了一句就關掉，正在說明裡看的留到移出來。
   */
  handleWordsReplaced({ isSameLine = false } = {}) {
    if (!this.isOpen || this.#wordEl?.isConnected) return;
    if (isSameLine) this.#followWord();
    else if (!this.#isPointerInside) this.#scheduleClose();
  }

  #cancelLookup() {
    clearTimeout(this.hoverTimeout);
    this.hoverTimeout = null;
  }

  #cancelClose() {
    clearTimeout(this.closeTimeout);
    this.closeTimeout = null;
  }

  // 同一時間只有一個字有底線
  #underline(wordEl) {
    this.activeWordEl?.classList.remove("kiss-word-hover");
    wordEl?.classList.add("kiss-word-hover");
    this.activeWordEl = wordEl;
  }

  #scheduleClose() {
    this.#cancelClose();
    if (!this.isOpen || this.#isPointerInside) return;
    this.closeTimeout = setTimeout(
      () => this.hideWordTooltip(),
      this.#closeDelay
    );
  }

  /**
   * 按著滑鼠鍵滑到說明外面：放開的時候不在說明裡才關。收不到放開時，看下一次移動有沒有按著鍵。
   *
   * 這段時間說明旁邊的字都不能選，瀏覽器才不會改選到影片、清單和整頁的字（說明自己寫明可以選）。
   * 改的是說明掛著的那一層，不是固定改 body：瀏覽器會把全螢幕的元素設成可以選字，播放器自己全螢幕時改 body 沒有用。
   */
  #watchRelease() {
    if (this.#restoreHost) return; // 拖回說明裡，又滑出去
    isDraggingOutside = true;
    const { style } = this.tooltipEl.parentElement;
    const { userSelect } = style;
    style.userSelect = "none";
    this.#restoreHost = () => {
      style.userSelect = userSelect;
    };
    RELEASE_EVENTS.forEach((type) =>
      window.addEventListener(type, this.#handleRelease, true)
    );
  }

  #stopWatchingRelease() {
    if (!this.#restoreHost) return;
    isDraggingOutside = false;
    this.#restoreHost();
    this.#restoreHost = null;
    RELEASE_EVENTS.forEach((type) =>
      window.removeEventListener(type, this.#handleRelease, true)
    );
  }

  #handleRelease = (event) => {
    if (event.buttons) return;
    this.#stopWatchingRelease();
    if (this.tooltipEl.contains(event.target)) return;
    if (event.type === "pointerup") skipClickOfThisRelease();
    this.#isPointerInside = false;
    this.#isPressedInside = false;
    this.#scheduleClose();
  };

  // 🔒 只認真實的滑鼠移入：字幕單字掛在 YouTube 頁面 DOM，網頁腳本能派送偽造的
  //    pointerenter 讓 Cocogo 逐字查字典（對外網路請求）
  #handleWordHover(event, getTimestamp) {
    if (!isTrustedEvent(event)) return;
    const target = event.target;
    if (!target.classList.contains("kiss-subtitle-word")) return;

    this.#cancelLookup();
    this.#underline(target);
    // 從說明移回同一個字：說明還開著，不用再查一次
    if (target === this.#wordEl) return;

    const { word } = target.dataset;
    const { clientX, clientY } = event;
    const { fullscreenElement } = document;
    this.hoverTimeout = setTimeout(() => {
      // 等的時候進出了全螢幕：字已經不在滑鼠底下，瀏覽器不會送「離開」，說明打開只會擋在影片中間
      if (document.fullscreenElement !== fullscreenElement) return;
      // 等的時候字幕重畫過（譯文剛回來），這個節點已經拿掉了：滑鼠底下換上的還是同一個字就查它
      const wordEl = target.isConnected
        ? target
        : findWordAt(word, clientX, clientY);
      if (!wordEl) return;
      this.#underline(wordEl);
      this.showWordTooltip(word, {
        timestamp: getTimestamp?.() ?? 0,
        wordEl,
      });
    }, LOOKUP_DELAY_MS);
  }

  #handleWordHoverOut(event) {
    const target = event.target;
    if (!target.classList.contains("kiss-subtitle-word")) return;

    this.#cancelLookup();
    // 說明還開著的話，底線留在它講的那個字上，看得出是哪個字
    this.#underline(this.#wordEl);
  }

  async showWordTooltip(word, { timestamp = 0, wordEl = null } = {}) {
    this.#lookupCount += 1;
    const lookup = this.#lookupCount;
    this.#openTooltip(wordEl);
    // 查得比較慢、回來時已經停在別的字上：只收進生詞本，不改畫面
    const isCurrent = () => lookup === this.#lookupCount;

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
      if (isCurrent()) this.#renderDictionaryResult(word, dictResult);
    } catch (error) {
      logger.info("Dictionary lookup failed for word:", word, error);
      this.#dispatchAddWord({
        word,
        phonetic: "",
        definition: "",
        examples: [],
        timestamp,
      });

      if (isCurrent())
        this.#setTooltipContent(
          word,
          `<div class="kiss-word-definition">${this.#text("dict_lookup_failed")}</div>`
        );
    }
  }

  /** 關掉說明，並通知用字幕的人（影片可以接著播、清單可以接著跟）。 */
  hideWordTooltip() {
    if (!this.isOpen) return;
    this.#removeTooltip();
    this.#underline(null);
    this.#onClose?.();
  }

  #openTooltip(wordEl) {
    this.#removeTooltip();
    if (wordEl) this.#attachToWord(wordEl);

    const tooltip = document.createElement("div");
    // notranslate：掛在網頁上，整頁翻譯不能把它當成原文送去翻
    tooltip.className = "kiss-word-tooltip notranslate";
    const card = document.createElement("div");
    card.className = "kiss-word-tooltip-card";
    const loadingEl = document.createElement("div");
    loadingEl.className = "kiss-word-loading";
    loadingEl.textContent = this.#i18n("dict_looking_up");
    card.appendChild(loadingEl);
    tooltip.appendChild(card);

    tooltip.addEventListener("pointerenter", (event) => {
      this.#isPointerInside = true;
      if (!event.buttons) this.#isPressedInside = false;
      this.#cancelClose();
    });
    tooltip.addEventListener("pointerdown", () => {
      this.#isPressedInside = true;
    });
    tooltip.addEventListener("pointerup", () => {
      this.#isPressedInside = false;
    });
    tooltip.addEventListener("pointerleave", (event) => {
      // 按著滑鼠鍵拖曳選例句時常常滑出邊緣：還在選，不關。
      // 在清單裡拖著選一句、拖過頭碰到說明的不算：那是在選清單的字，旁邊的字要照樣能選
      if (event.buttons && this.#isPressedInside) {
        this.#watchRelease();
        return;
      }
      this.#isPointerInside = false;
      this.#scheduleClose();
    });
    // 掛在播放器裡時，點說明不能變成播放、暫停或離開全螢幕
    tooltip.addEventListener("click", (event) => event.stopPropagation());
    tooltip.addEventListener("dblclick", (event) => event.stopPropagation());
    tooltip.addEventListener("wheel", (event) => this.#handleWheel(event), {
      passive: false,
    });
    // 位置是照打開時的畫面算的，畫面變了就對不到那個字
    window.addEventListener("resize", this.#closeOnResize);
    document.addEventListener("fullscreenchange", this.#closeOnResize);

    this.tooltipEl = tooltip;
    getTooltipHost().appendChild(tooltip);
    this.#placeTooltip();
  }

  /** 記住說明在講哪個字、那時候字和整塊字幕在哪裡。 */
  #attachToWord(wordEl) {
    this.#wordEl = wordEl;
    this.#anchor = {
      word: wordEl.getBoundingClientRect(),
      area: (this.#getArea?.() || wordEl).getBoundingClientRect(),
    };
  }

  /**
   * 跟到同一句重畫後換上的那個字，再放一次：譯文折成兩行時字幕會變高，不移開會蓋住字。
   */
  #followWord() {
    const areaEl = this.#getArea?.();
    if (!areaEl || !this.#wordEl) return;

    // 同一句裡有兩個一樣的字時，取離原來位置最近的
    const { left, top } = this.#anchor.word;
    const distance = (wordEl) => {
      const box = wordEl.getBoundingClientRect();
      return Math.hypot(box.left - left, box.top - top);
    };
    const [wordEl] = Array.from(areaEl.querySelectorAll(".kiss-subtitle-word"))
      .filter((el) => el.dataset.word === this.#wordEl.dataset.word)
      .sort((a, b) => distance(a) - distance(b));

    if (wordEl) {
      this.#attachToWord(wordEl);
      this.#underline(wordEl);
    } else {
      // 只看譯文時，譯文一到原文就整行換掉：字不在了，只避開變高的字幕
      this.#anchor.area = areaEl.getBoundingClientRect();
    }
    this.#placeTooltip();
  }

  #removeTooltip() {
    this.#cancelClose();
    this.tooltipEl?.remove();
    this.tooltipEl = null;
    this.#wordEl = null;
    this.#anchor = null;
    this.#isPointerInside = false;
    this.#isPressedInside = false;
    this.#stopWatchingRelease();
    window.removeEventListener("resize", this.#closeOnResize);
    document.removeEventListener("fullscreenchange", this.#closeOnResize);
  }

  /**
   * 滾輪只捲說明裡的內容。捲到底、內容不用捲、轉在標題上的時候也不往外傳：
   * 網頁不會跟著捲，播放器也不會改音量。
   */
  #handleWheel(event) {
    event.stopPropagation();
    if (event.ctrlKey) return; // 縮放網頁
    const body = event.target.closest(".kiss-word-tooltip-body");
    let room = 0; // 往滾的方向還能捲多少
    if (body) {
      room =
        event.deltaY > 0
          ? body.scrollHeight - body.clientHeight - body.scrollTop
          : body.scrollTop;
    }
    if (room < 1) event.preventDefault();
  }

  /**
   * 把說明放在單字上方，放不下才放下方，左右收在視窗內。
   * 上下是以整塊字幕為準：折成兩行、譯文排在上面的時候，說明也不會蓋住這一句的字。
   * 清單裡的單字放在清單旁邊、和單字同高，放上下會蓋住正在看的前後幾句；旁邊放不下才放上下。
   */
  #placeTooltip() {
    if (!this.#anchor) return;
    const { word, area } = this.#anchor;
    const { clientWidth: viewWidth, clientHeight: viewHeight } =
      document.documentElement;
    const tooltip = this.tooltipEl;
    const { style } = tooltip;
    const cardStyle = tooltip.firstElementChild.style;
    const width = Math.min(TOOLTIP_WIDTH, viewWidth - VIEWPORT_MARGIN * 2);
    const setMaxHeight = (room) => {
      cardStyle.maxHeight = `${Math.min(TOOLTIP_MAX_HEIGHT, room)}px`;
    };

    if (this.#besideArea && area.left - VIEWPORT_MARGIN >= width) {
      tooltip.dataset.side = "left";
      setMaxHeight(viewHeight - VIEWPORT_MARGIN * 2);
      const height = tooltip.offsetHeight;
      const top = clamp(
        (word.top + word.bottom - height) / 2,
        VIEWPORT_MARGIN,
        viewHeight - VIEWPORT_MARGIN - height
      );
      style.left = `${area.left - width}px`;
      style.top = `${top}px`;
      return;
    }

    const block = this.#besideArea ? word : area;
    const margin = VIEWPORT_MARGIN + TOOLTIP_GAP;
    const above = block.top - margin;
    const below = viewHeight - block.bottom - margin;
    const isAbove = above >= TOOLTIP_COMFORT_HEIGHT || above >= below;
    tooltip.dataset.side = isAbove ? "above" : "below";
    setMaxHeight(isAbove ? above : below);
    const left = clamp(
      (word.left + word.right - width) / 2,
      VIEWPORT_MARGIN,
      viewWidth - VIEWPORT_MARGIN - width
    );
    style.left = `${left}px`;
    // 放上方時固定底邊：查到結果後往上長，不會離開字幕
    style.top = isAbove ? "" : `${block.bottom}px`;
    style.bottom = isAbove ? `${viewHeight - block.top}px` : "";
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
      let content = "";
      // 字典網頁上的文字：先跳脫，裡面寫到的 <img …> 才不會變成真的標籤（瀏覽器會去載那張圖）
      const plain = (text) => escapeHTML(text || "");

      if (dictResult.aus && dictResult.aus.length > 0) {
        content += "<div>";
        dictResult.aus.forEach((au) => {
          if (au.phonetic) {
            content += `<span class="kiss-word-phonetic">${plain(au.phonetic)}</span>`;
          }
        });
        content += "</div>";
      }

      if (dictResult.trs) {
        dictResult.trs.slice(0, 3).forEach((tr) => {
          content += `<div class="kiss-word-definition">${tr.pos ? '<span class="kiss-word-pos">' + plain(tr.pos) + "</span> " : ""}${plain(tr.def)}</div>`;
        });
      }

      if (dictResult.sentences && dictResult.sentences.length > 0) {
        content += `<div class="kiss-word-example">
            <div class="kiss-word-example-title">${this.#text("dict_examples")}</div>`;
        dictResult.sentences.slice(0, 2).forEach((sentence) => {
          content += `<div class="kiss-word-example-sentence">${plain(sentence.eng)}</div>
              <div class="kiss-word-example-translation">${plain(sentence.chs)}</div>`;
        });
        content += "</div>";
      }

      this.#setTooltipContent(word, content);
      return;
    }

    this.#setTooltipContent(
      word,
      `<div class="kiss-word-definition">${this.#text("dict_not_found")}</div>`
    );
  }

  // 介面文案要拼進 HTML 字串：先跳脫，譯者寫的 < 或 & 才不會被當成標籤（也不會被 DOMPurify 吃掉）
  #text(key) {
    return escapeHTML(this.#i18n(key));
  }

  // 寫入氣泡內容並綁定關閉鈕；查詢期間氣泡已被關閉（tooltipEl 為 null）時直接略過
  #setTooltipContent(word, bodyHtml) {
    if (!this.tooltipEl) return;
    this.tooltipEl.firstElementChild.innerHTML = trustedTypesHelper.createHTML(
      `${tooltipHeaderHtml(word)}<div class="kiss-word-tooltip-body">${bodyHtml}</div>`
    );
    const closeButton = this.tooltipEl.querySelector(
      ".kiss-word-tooltip-close"
    );
    // 「×」念不出意思：名稱在清洗之後才補上，DOMPurify 的設定怎麼改都不會把它拿掉
    closeButton?.setAttribute("aria-label", this.#i18n("close"));
    closeButton?.addEventListener("click", () => this.hideWordTooltip());
    // 內容變高了，放在清單旁邊的要重新對齊單字
    this.#placeTooltip();
  }
}
