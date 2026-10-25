import { fromGoogle2Text, toGoogle2Text } from "./google2Text";

describe("Google2 plain-text helpers", () => {
  test("line breaks survive the HTML endpoint", () => {
    expect(toGoogle2Text("line one\nline two\r\nthree")).toBe(
      "line one<br>line two<br>three"
    );
  });

  test.each(["請按 <Enter> 繼續", "如果 a<b and c>d 則", "Q&A", "使用 <div> 標籤"])(
    "%s survives the round trip",
    (text) => {
      // translateHtml 原樣回傳跳脫後的文字時，還原後必須與原文相同
      expect(fromGoogle2Text(toGoogle2Text(text))).toBe(text);
    }
  );

  test("responses are turned back into plain text", () => {
    expect(fromGoogle2Text("it&#39;s Q&amp;A<br>next line")).toBe(
      "it's Q&A\nnext line"
    );
  });
});
