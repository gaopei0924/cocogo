import ReactMarkdown from "react-markdown";

// 連結開新分頁：在原本的分頁打開的話，正在讀的網頁或設定頁就不見了。
// 相對路徑、# 這類在這裡沒有地方可去（AI 自己寫的），只留文字
const Link = ({ href = "", title, children }) => {
  if (!/^(?:https?|mailto|tel):/i.test(href)) return <>{children}</>;
  const newTab = /^http/i.test(href)
    ? { target: "_blank", rel: "noopener noreferrer" }
    : {};
  return (
    <a href={href} title={title} {...newTab}>
      {children}
    </a>
  );
};

// 圖片只顯示它的說明文字
const COMPONENTS = { a: Link, img: ({ alt }) => alt || null };

/**
 * 🔒 顯示外面來的 Markdown（AI 字典的回覆、「關於」頁的說明文件）：不載入裡面的圖片。
 *
 * 圖片的網址是寫內容的那一方決定的。瀏覽器一載入，那個網站就會收到使用者在那裡的 Cookie，
 * 網址裡還能夾帶查過的字；隱私權政策寫的是只連到列出的對象、而且不附 Cookie。
 * 要顯示 Markdown 一律用這個元件（libs/noCookies.guard.test.js 會檢查）。
 *
 * @param {Object} props
 * @param {string} props.children Markdown 文字
 */
export default function SafeMarkdown({ children }) {
  return <ReactMarkdown components={COMPONENTS}>{children}</ReactMarkdown>;
}
