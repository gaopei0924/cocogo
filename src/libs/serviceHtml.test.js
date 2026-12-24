import { cleanServiceHtml, hasVisibleText, RESTORE_ATTR } from "./serviceHtml";
import { trustedTypesHelper } from "./trustedTypes";
import { wrapWordsWithSpans } from "../subtitle/wordHover";

// wordHover 會載入整組連線程式（裡面有 Jest 讀不了的套件），這裡只用到它拆字的那一個函式
jest.mock("../apis", () => ({ apiMicrosoftDict: jest.fn() }));

// 會讓瀏覽器去抓檔案的寫法。DOMPurify 的預設設定大多照樣留著，因為它們不能執行程式碼
const PICTURE = "https://pics.example.test/pixel.png?q=secret";
const LOADING_REPLIES = {
  img: `<img src="${PICTURE}">`,
  "img srcset": `<img srcset="${PICTURE} 2x">`,
  "img（大寫、沒有引號）": `<IMG SRC=${PICTURE}>`,
  picture: `<picture><source srcset="${PICTURE}"><img></picture>`,
  "video poster": `<video poster="${PICTURE}">影片</video>`,
  "video src": `<video src="${PICTURE}" autoplay></video>`,
  audio: `<audio src="${PICTURE}" autoplay></audio>`,
  "input image": `<input type="image" src="${PICTURE}">`,
  "style 屬性": `<b style="background:url(${PICTURE})">海港</b>`,
  "style 標籤": `<style>@import url(${PICTURE});</style>`,
  "style 標籤（前面有字）": `港<style>b{background:url(${PICTURE})}</style>口`,
  "background 屬性": `<table background="${PICTURE}"><tr><td background="${PICTURE}">港</td></tr></table>`,
  "svg image": `<svg><image href="${PICTURE}"></image></svg>`,
  "svg use": `<svg><use href="${PICTURE}#x"></use></svg>`,
  "svg filter": `<svg><filter><feImage href="${PICTURE}"></feImage></filter></svg>`,
  link: `<link rel="stylesheet" href="${PICTURE}">`,
  iframe: `<iframe src="${PICTURE}"></iframe>`,
  object: `<object data="${PICTURE}"></object>`,
  embed: `<embed src="${PICTURE}">`,
  // 網頁自己的延遲載入程式看到這種標記就會去抓
  "class 加 data-*": `<span class="lazyload" data-bg="${PICTURE}">港</span>`,
  "data-hx-get": `<div data-hx-get="${PICTURE}" data-hx-trigger="load">港</div>`,
  包在文字格式裡: `<p>安靜的<b>海<img src="${PICTURE}">港</b></p>`,
};

const parse = (html) =>
  new DOMParser().parseFromString(
    trustedTypesHelper.createHTML(html),
    "text/html"
  ).body;

describe("cleanServiceHtml", () => {
  test.each(Object.entries(LOADING_REPLIES))(
    "%s：不留下任何網址",
    (name, reply) => {
      const cleaned = cleanServiceHtml(`開頭${reply}結尾`);

      expect(cleaned).not.toContain("pics.example.test");
      // 前後的文字都在，沒有因為清理而少一截
      expect(cleaned).toMatch(/^開頭[\s\S]*結尾$/);
      parse(cleaned)
        .querySelectorAll("*")
        .forEach((node) => expect(node.attributes).toHaveLength(0));
    }
  );

  test("預設的清理擋不住：這些寫法多半會留著網址", () => {
    const survived = Object.keys(LOADING_REPLIES).filter((name) =>
      trustedTypesHelper
        .createHTML(LOADING_REPLIES[name])
        .includes("pics.example.test")
    );
    expect(survived.length).toBeGreaterThan(10);
  });

  test("文字格式和要換回網頁標籤的記號都留著", () => {
    const reply = `<p>安靜的<b>海港</b>，<i>很</i><strong>美</strong><sup>1</sup><br>第二行</p><span ${RESTORE_ATTR}="2">連結</span>`;
    expect(cleanServiceHtml(reply)).toBe(reply);
  });

  test("不認得的標籤拿掉，裡面的字留著", () => {
    expect(
      cleanServiceHtml(
        '請看<a href="https://example.test/">這一頁</a><x7>！</x7>'
      )
    ).toBe("請看這一頁！");
  });

  test("表格還是表格，表頭和標題的字都在", () => {
    const cleaned = cleanServiceHtml(
      `<table background="${PICTURE}"><caption>價目表</caption><thead><tr><th>名稱</th><th>價格</th></tr></thead><tbody><tr><td>船</td><td>五</td></tr></tbody></table>`
    );
    expect(cleaned).toBe(
      "<table>價目表<thead><tr><th>名稱</th><th>價格</th></tr></thead><tbody><tr><td>船</td><td>五</td></tr></tbody></table>"
    );
  });

  test("公式的字留著，給程式看的那一份不重複顯示", () => {
    expect(
      cleanServiceHtml(
        '公式 <math><semantics><mrow><mi>x</mi><mo>=</mo><mn>2</mn></mrow><annotation encoding="application/x-tex">x=2</annotation></semantics></math> 完'
      )
    ).toBe("公式 x=2 完");
  });

  // 教人寫 HTML 的網頁：畫面上的「<title>」是文字，有的模型會把它還原成真的標籤。
  // 沒有收尾的話，瀏覽器會把後面整段話都當成標籤的內容
  test.each([
    ["title", "使用 <title> 元素來設定網頁的標題。"],
    ["title（放在開頭）", "<title> 元素設定網頁的標題。"],
    ["textarea", "使用 <textarea> 讓人打字。"],
    ["script", "把程式放進 <script> 裡。"],
    ["style", "把樣式放進 <style type='text/css'> 裡。"],
    ["兩個影音標籤", "用 <video> 和 <AUDIO controls> 放影音。"],
    ["svg", "用 <svg> 畫圖。"],
    ["iframe", "用 <iframe src='/a'> 放別的網頁。"],
    ["annotation-xml", "用 <annotation-xml encoding='x'> 寫另一種公式。"],
  ])("沒有收尾的標籤當成文字，後面的話不會不見：%s", (name, reply) => {
    const body = parse(cleanServiceHtml(reply));
    expect(body.textContent).toBe(reply);
    expect(body.children).toHaveLength(0);
  });

  // 有收尾時連字一起拿掉的
  const HIDDEN_TAGS = [
    ...["annotation", "annotation-xml", "audio", "desc", "foreignObject"],
    ...["iframe", "noembed", "noframes", "noscript", "script"],
    ...["selectedcontent", "style", "svg", "template", "title", "video", "xmp"],
  ];
  // 有收尾時字留著的
  const SHOWN_TAGS = ["math", "select", "textarea"];
  test.each([...HIDDEN_TAGS, ...SHOWN_TAGS, "plaintext"])(
    "單獨寫的 <%s>：後面的話都在，網頁的連結也還是連結",
    (name) => {
      const body = parse(
        cleanServiceHtml(
          `使用 <${name}> 元素，見<span ${RESTORE_ATTR}="1">說明</span>。`
        )
      );
      expect(body.textContent).toBe(`使用 <${name}> 元素，見說明。`);
      expect(body.querySelector(`[${RESTORE_ATTR}="1"]`).textContent).toBe(
        "說明"
      );
    }
  );

  test.each(HIDDEN_TAGS)("有頭有尾的 <%s>：連裡面的字一起拿掉", (name) => {
    expect(cleanServiceHtml(`港<${name}>看不到</${name}>口`)).toBe("港口");
  });

  test.each(SHOWN_TAGS)("有頭有尾的 <%s>：裡面的字留著", (name) => {
    expect(
      parse(cleanServiceHtml(`港<${name}>灣</${name}>口`)).textContent
    ).toBe("港灣口");
  });

  // 注音、拼音的標籤可以不寫收尾，那是正確的寫法，不能變成文字
  test("沒寫收尾的 <rp>、<rt> 還是注音", () => {
    const body = parse(
      cleanServiceHtml("<ruby>港<rp>(<rt>ㄍㄤˇ<rp>)</ruby>口")
    );
    expect(body.textContent).toBe("港(ㄍㄤˇ)口");
    expect(body.querySelector("ruby rt").textContent).toBe("ㄍㄤˇ");
  });

  test("很長、寫滿標籤的回覆也很快：找收尾只掃兩遍，不會每個標籤都從頭找到尾", () => {
    const reply = `</svg>${"<svg>字".repeat(60000)}`;
    const start = performance.now();
    const cleaned = cleanServiceHtml(reply);
    // 每個標籤都找一遍的話要十幾秒
    expect(performance.now() - start).toBeLessThan(4000);
    expect(cleaned.match(/字/g)).toHaveLength(60000);
  });

  test("表頭的標籤沒有收尾時，後面的話也都在", () => {
    expect(
      parse(
        cleanServiceHtml("把名稱放在 <table><thead><tr><th> 裡，讀者才找得到。")
      ).textContent
    ).toBe("把名稱放在  裡，讀者才找得到。");
  });

  test("有收尾的程式和樣式照舊連內容一起拿掉", () => {
    expect(
      cleanServiceHtml(
        "港<script>alert(1)</script><style>b{color:red}</style>口"
      )
    ).toBe("港口");
  });

  // 內容跟著標籤移動位置，清理後再解析一次才變成圖片的那一類寫法
  test.each([
    `<math><mtext><table><mglyph><style><!--</style><img title="--&gt;&lt;img src=${PICTURE}&gt;">`,
    `<svg></p><style><a id="</style><img src=${PICTURE}>">`,
    `<table><caption><svg><title><b><style><img src=${PICTURE}></style></b></title></svg></caption></table>`,
    `<form><math><mtext></form><form><mglyph><style></math><img src=${PICTURE}>`,
    `<table><thead><math><mi><table><img src=${PICTURE}></table></mi></math></thead></table>`,
    `<title><svg></title><img src=${PICTURE}></svg>`,
    `<select><template><img src=${PICTURE}></template></select>`,
    `<noscript><p title="</noscript><img src=${PICTURE}>">`,
  ])("再解析一次也不會冒出圖片：%s", (reply) => {
    const once = parse(cleanServiceHtml(reply));
    const twice = parse(once.innerHTML);
    [once, twice].forEach((body) => {
      body.querySelectorAll("*").forEach((node) => {
        expect(node.attributes).toHaveLength(0);
      });
      expect(body.querySelector("img, svg, math, style, form")).toBeNull();
    });
  });

  // 換回 {1} 是整串文字一起換，連屬性裡的也會換；換進去的引號會讓屬性提早結束
  test("記號的內容只能是編號，服務照著寫的不留", () => {
    expect(
      cleanServiceHtml(`<b ${RESTORE_ATTR}='{1}<img src="${PICTURE}">'>x</b>`)
    ).toBe("<b>x</b>");
    expect(cleanServiceHtml(`<span ${RESTORE_ATTR}="{1}">x</span>`)).toBe(
      "<span>x</span>"
    );
  });

  test("當成文字顯示的標籤還是文字", () => {
    const reply = `在網頁裡寫 &lt;img src="${PICTURE}"&gt; &amp; 儲存`;
    expect(cleanServiceHtml(reply)).toBe(reply);
  });

  test("沒有內容時是空字串", () => {
    expect(cleanServiceHtml("")).toBe("");
    expect(cleanServiceHtml(undefined)).toBe("");
    expect(cleanServiceHtml(null)).toBe("");
  });
});

describe("hasVisibleText", () => {
  test.each([
    ["港口", true],
    ["<p><b>港</b></p>", true],
    ['<img src="/map.png">', false],
    ["<p>&nbsp;</p>\n<br>", false],
    ["&#10;<br>&#9;", false],
    ["", false],
  ])("%s → %s", (html, expected) => {
    expect(hasVisibleText(html)).toBe(expected);
  });
});

// 字幕的譯文不經過 cleanServiceHtml：每個英文字都會包進 <span>（停在字上查字用），標籤名稱和屬性名稱也一樣，
// 所以拼不出能用的標籤。這裡確認真的是這樣
describe("字幕", () => {
  test.each(Object.entries(LOADING_REPLIES))(
    "%s：不會變成真的標籤",
    (name, reply) => {
      const body = parse(wrapWordsWithSpans(`開頭${reply}結尾`));

      expect(
        body.querySelector(
          "img, picture, source, video, audio, input, style, svg, link, iframe, object, embed, table"
        )
      ).toBeNull();
      body.querySelectorAll("*").forEach((node) => {
        [...node.attributes].forEach(({ value }) =>
          expect(value).not.toContain("pics.example.test")
        );
      });
    }
  );

  test("標籤名稱帶數字時也一樣", () => {
    const body = parse(
      wrapWordsWithSpans(`<h1 style="background:url(${PICTURE})">港</h1>`)
    );
    expect(body.querySelector("[style]")).toBeNull();
  });
});
