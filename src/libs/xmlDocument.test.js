/**
 * xmlDocument.js：把譯文寫進 XML 文件（XHTML 的電子書章節）。
 */
const { isXmlDocument, setElementHtml } = require("./xmlDocument");

const XHTML_NS = "http://www.w3.org/1999/xhtml";

// jsdom 的測試文件是 HTML 文件；XML 文件要另外用 DOMParser 產生
const createXhtmlDocument = () =>
  new DOMParser().parseFromString(
    `<html xmlns="${XHTML_NS}"><head><title>c</title></head><body><p id="host">old text</p></body></html>`,
    "application/xhtml+xml"
  );

describe("isXmlDocument", () => {
  test("the regular page document is an HTML document", () => {
    expect(document.contentType).toBe("text/html");
    expect(isXmlDocument(document)).toBe(false);
  });

  test("an XHTML document is an XML document", () => {
    expect(isXmlDocument(createXhtmlDocument())).toBe(true);
  });

  test.each([
    ["application/xhtml+xml", true],
    ["application/xml", true],
    ["text/xml", true],
    ["image/svg+xml", true],
    ["APPLICATION/XHTML+XML", true],
    ["text/html", false],
    ["text/plain", false],
    ["application/json", false],
    ["application/xmlfoo", false],
    ["text/xml-external-parsed-entity", false],
  ])("content type %s → %s", (contentType, expected) => {
    expect(isXmlDocument({ contentType })).toBe(expected);
  });

  test.each([[null], [undefined], [{}], [{ contentType: 5 }]])(
    "a missing document or content type (%p) is not XML",
    (doc) => {
      expect(isXmlDocument(doc)).toBe(false);
    }
  );
});

describe("setElementHtml", () => {
  test("an XML document rejects HTML-syntax markup written through innerHTML", () => {
    // 這就是需要 setElementHtml 的原因：譯文經 DOMPurify 輸出的是 HTML 語法
    const host = createXhtmlDocument().getElementById("host");
    expect(host.tagName).toBe("p"); // XML 文件的 tagName 不轉大寫

    expect(() => {
      host.innerHTML = "first line<br>second line";
    }).toThrow();
    expect(() => {
      host.innerHTML = '<img src="map.png" alt="map">';
    }).toThrow();
  });

  test("writes line breaks, images and named entities into an XML document", () => {
    const doc = createXhtmlDocument();
    const host = doc.getElementById("host");

    setElementHtml(
      host,
      '譯：first line<br>second&nbsp;line <img src="map.png" alt="map"> <i>blue ink</i> &amp; sealed'
    );

    expect(host.querySelector("br")).not.toBeNull();
    expect(host.querySelector("img").getAttribute("src")).toBe("map.png");
    expect(host.querySelector("i").textContent).toBe("blue ink");
    expect(host.textContent).toBe(
      "譯：first linesecond line  blue ink & sealed"
    );
    // 匯入後的節點屬於目標文件，元素仍在 HTML 命名空間（XHTML 裡才會照 HTML 元素顯示）
    host.querySelectorAll("*").forEach((el) => {
      expect(el.ownerDocument).toBe(doc);
      expect(el.namespaceURI).toBe(XHTML_NS);
    });
  });

  test("drops xmlns and other colon-named attributes the HTML parser left without a namespace", () => {
    // 原文的副本在 XML 文件裡序列化時會帶 xmlns（例如 <sup xmlns="...">1</sup>）
    const doc = createXhtmlDocument();
    const host = doc.getElementById("host");

    setElementHtml(
      host,
      `dated 1815<sup xmlns="${XHTML_NS}" xml:space="preserve" class="ref" data-n="1"><a href="#fn1">1</a></sup>`
    );

    const sup = host.querySelector("sup");
    expect(sup.getAttributeNames().sort()).toEqual(["class", "data-n"]);
    expect(sup.querySelector("a").getAttribute("href")).toBe("#fn1");
    // 寫進去之後整份文件還能序列化、再當成 XML 解析回來
    const xml = new XMLSerializer().serializeToString(doc);
    const reparsed = new DOMParser().parseFromString(
      xml,
      "application/xhtml+xml"
    );
    expect(reparsed.querySelector("parsererror")).toBeNull();
    expect(reparsed.getElementById("host").textContent).toBe("dated 18151");
  });

  test("keeps the namespaced attributes of inline SVG", () => {
    const host = createXhtmlDocument().getElementById("host");

    setElementHtml(
      host,
      '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 8 8"><use xlink:href="#dot"></use></svg>'
    );

    const svg = host.querySelector("svg");
    expect(svg.namespaceURI).toBe("http://www.w3.org/2000/svg");
    expect(svg.getAttribute("viewBox")).toBe("0 0 8 8");
    expect(
      svg
        .querySelector("use")
        .getAttributeNS("http://www.w3.org/1999/xlink", "href")
    ).toBe("#dot");
  });

  test("replaces whatever the element contained before", () => {
    const host = createXhtmlDocument().getElementById("host");

    setElementHtml(host, "<b>new</b> text");

    expect(host.textContent).toBe("new text");
    expect(host.childNodes).toHaveLength(2);
  });

  test("an empty string empties the element", () => {
    const host = createXhtmlDocument().getElementById("host");

    setElementHtml(host, "");

    expect(host.childNodes).toHaveLength(0);
  });

  test("an HTML document still gets the value through innerHTML, untouched", () => {
    // Trusted Types 生效的網頁只收 TrustedHTML 物件，不能先轉成字串
    const el = document.createElement("div");
    const received = [];
    Object.defineProperty(el, "innerHTML", {
      configurable: true,
      set: (value) => received.push(value),
    });
    const trusted = { toString: () => "<b>x</b>" };

    setElementHtml(el, trusted);

    expect(received).toEqual([trusted]);
    expect(received[0]).toBe(trusted);
  });

  test("an HTML document ends up with the same nodes as before", () => {
    const el = document.createElement("div");

    setElementHtml(el, 'a<br>b <img src="x.png">');

    expect(el.innerHTML).toBe('a<br>b <img src="x.png">');
  });
});
