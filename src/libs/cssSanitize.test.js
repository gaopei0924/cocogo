import { sanitizeRemoteCss } from "./cssSanitize";

// 預設訂閱規則（cocogo-rules_v2.json）實際使用的 injectCss：只有版面修正，不可被改動
const DEFAULT_SUBSCRIPTION_CSS = `.ytLockupMetadataViewModelStandard.ytLockupMetadataViewModelRichGridLegacyTypography .ytLockupMetadataViewModelTitle {
  -webkit-line-clamp: unset;
  max-height: none;
  height: auto;
}

.yt-horizontal-list-renderer+cocogo-t {
  display: none;
}`;

// 解開 CSS 跳脫字元後，是否還留有會載入外部資源的寫法
const loadsResources = (css) => {
  const decoded = css
    .replace(/\\([0-9a-f]{1,6})\s?/gi, (_, hex) =>
      String.fromCodePoint(parseInt(hex, 16))
    )
    .replace(/\\(.)/g, "$1")
    .replace(/\/\*[\s\S]*?\*\//g, "");
  return /(?:url|src|image|image-set)\s*\(|@import/i.test(decoded);
};

describe("sanitizeRemoteCss keeps plain CSS", () => {
  test("the default subscription's layout fixes are untouched", () => {
    expect(sanitizeRemoteCss(DEFAULT_SUBSCRIPTION_CSS)).toBe(
      DEFAULT_SUBSCRIPTION_CSS
    );
  });

  test.each([
    "p { line-height: 1.8; }",
    ".md\\:flex { display: flex; }",
    'q::before { content: "\\201C"; }',
    'a::after { content: "see url(x) for details"; }',
    "@media (max-width: 600px) { .a { color: red !important; } }",
    "@font-face { font-family: X; src: local(Arial); }",
    ".a { background-image: linear-gradient(red, blue); }",
    "/* url(https://example.com/a.png) */ .a { color: red; }",
    ".a { transform: translate(1px, 2px); --gap: calc(1em + 2px); }",
  ])("%s is kept as is", (css) => {
    expect(sanitizeRemoteCss(css)).toBe(css);
  });
});

describe("sanitizeRemoteCss removes external resources", () => {
  test.each([
    [".a { background: url(https://evil.example/a.png) no-repeat; }"],
    ['.a { background: url("https://evil.example/a.png"); }'],
    [".a { background: url( 'https://evil.example/a.png' ); }"],
    [".a { background: URL(https://evil.example/a.png); }"],
    ['input[value^="a"] { background: url(https://evil.example/?v=a); }'],
    [".a { list-style: url(data:image/png;base64,AAAA); }"],
    ['.a { background: image-set("a.png" 1x, "b.png" 2x); }'],
    [".a { background: -webkit-image-set(url(a.png) 1x); }"],
    ['.a { background: image("https://evil.example/a.png"); }'],
    ['.a { background: src("https://evil.example/a.png"); }'],
    ["@font-face { font-family: X; src: url(https://evil.example/f.woff2); }"],
    [".a { cursor: url(https://evil.example/c.cur), auto; }"],
    [".a { --bg: url(https://evil.example/a.png); }"],
    [".a { mask: url(#local-svg-mask); }"],
  ])("%s", (css) => {
    const result = sanitizeRemoteCss(css);

    expect(loadsResources(result)).toBe(false);
    expect(result).not.toContain("evil.example");
    // 選擇器與其他宣告保留
    expect(result.split("{")[0]).toBe(css.split("{")[0]);
  });

  test("a resource is replaced with none so the rest of the declaration stays valid", () => {
    expect(
      sanitizeRemoteCss(".a { background: url(x.png) no-repeat; color: red; }")
    ).toBe(".a { background: none no-repeat; color: red; }");
  });

  test.each([
    '@import "https://evil.example/a.css";\n.a { color: red; }',
    "@import url(https://evil.example/a.css) screen;\n.a { color: red; }",
    "@IMPORT 'https://evil.example/a.css';\n.a { color: red; }",
    '@import/**/"https://evil.example/a.css";\n.a { color: red; }',
  ])("drops the @import statement: %p", (css) => {
    expect(sanitizeRemoteCss(css)).toBe("\n.a { color: red; }");
  });

  test("an @import without a semicolon is dropped to the end", () => {
    expect(sanitizeRemoteCss('.a { color: red; }\n@import "x.css"')).toBe(
      ".a { color: red; }\n"
    );
  });
});

describe("sanitizeRemoteCss is not fooled by escapes, comments or broken syntax", () => {
  test.each([
    ".a { background: u\\72l(https://evil.example/a.png); }",
    ".a { background: \\75 rl(https://evil.example/a.png); }",
    ".a { background: \\url(https://evil.example/a.png); }",
    ".a { background: ur\\l(https://evil.example/a.png); }",
    ".a { background: image\\2d set('https://evil.example/a.png' 1x); }",
    '@\\69mport "https://evil.example/a.css";',
    '@\\49 MPORT "https://evil.example/a.css";',
  ])("escaped names: %p", (css) => {
    const result = sanitizeRemoteCss(css);

    expect(loadsResources(result)).toBe(false);
    expect(result).not.toContain("evil.example");
  });

  test("an escaped quote does not hide a resource after the string", () => {
    const css =
      'q::before { content: "\\""; } .a { background: u\\72l(https://evil.example/a.png); }';

    expect(sanitizeRemoteCss(css)).not.toContain("evil.example");
  });

  test("a comment between letters cannot be removed to form url(", () => {
    const css = ".a { background: ur/**/l(https://evil.example/a.png); }";
    const result = sanitizeRemoteCss(css);

    // 註解原樣保留：瀏覽器把 ur 與 l( 視為兩個記號，不會載入任何東西
    expect(result).toBe(css);
  });

  test("removing one url( cannot assemble another", () => {
    const result = sanitizeRemoteCss(
      ".a { background: url(x)url(https://evil.example/a.png); }"
    );

    expect(result).toBe(".a { background: nonenone; }");
  });

  test("a longer name that merely contains url is an unknown function and stays", () => {
    // 瀏覽器把 uurl( 與 rl( 都視為不認得的函式，不會載入任何東西
    const css = ".a { background: uurl(x)rl(https://evil.example/a.png); }";

    expect(sanitizeRemoteCss(css)).toBe(css);
  });

  test("an unterminated url( removes everything after it", () => {
    expect(
      sanitizeRemoteCss(".a { color: red; background: url(https://evil.example")
    ).toBe(".a { color: red; background: none");
  });

  test.each([undefined, null, 42, {}])("treats %p as no CSS", (value) => {
    expect(sanitizeRemoteCss(value)).toBe("");
  });
});
