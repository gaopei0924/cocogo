/**
 * YouTube 頁面 window message 的驗證：只收同一個視窗送出的訊息，且欄位型別與大小都要合理。
 */
import {
  JUMP_MESSAGE_TYPE,
  MAX_JUMP_TIME_MS,
  MAX_TIMEDTEXT_RESPONSE_LENGTH,
  MAX_TIMEDTEXT_URL_LENGTH,
  parseJumpMessage,
  parseTimedTextMessage,
} from "./youtubeMessages";
import { MSG_XHR_DATA_YOUTUBE } from "../config";

const TIMEDTEXT_URL =
  "https://www.youtube.com/api/timedtext?v=abc123&lang=en&fmt=json3";
const RESPONSE = '{"events":[]}';

const messageEvent = (data, source = window) =>
  new MessageEvent("message", { data, source });

const otherWindow = () => {
  const frame = document.createElement("iframe");
  document.body.appendChild(frame);
  return frame.contentWindow;
};

afterEach(() => {
  document.body.innerHTML = "";
  delete globalThis.unsafeWindow;
});

describe("parseTimedTextMessage", () => {
  const timedText = (overrides = {}) => ({
    type: MSG_XHR_DATA_YOUTUBE,
    url: TIMEDTEXT_URL,
    response: RESPONSE,
    ...overrides,
  });

  test("accepts a timedtext message posted by this window", () => {
    expect(parseTimedTextMessage(messageEvent(timedText()))).toEqual({
      url: TIMEDTEXT_URL,
      response: RESPONSE,
    });
  });

  test("accepts youtube.com and its subdomains over https", () => {
    for (const url of [
      "https://youtube.com/api/timedtext?v=a&lang=en",
      "https://m.youtube.com/api/timedtext?v=a&lang=en",
    ]) {
      expect(parseTimedTextMessage(messageEvent(timedText({ url })))).toEqual({
        url,
        response: RESPONSE,
      });
    }
  });

  test("ignores messages from another window or with no source", () => {
    expect(
      parseTimedTextMessage(messageEvent(timedText(), otherWindow()))
    ).toBeNull();
    expect(parseTimedTextMessage(messageEvent(timedText(), null))).toBeNull();
  });

  // 油猴沙箱裡的 window 可能是代理物件，頁面送出的訊息 source 是真正的頁面 window
  test("accepts the real page window in the userscript sandbox", () => {
    const pageWindow = otherWindow();
    globalThis.unsafeWindow = pageWindow;

    expect(
      parseTimedTextMessage(messageEvent(timedText(), pageWindow))
    ).not.toBeNull();
  });

  test.each([
    ["no data", null],
    ["a string", "COCOGO_XHR_DATA_YOUTUBE"],
    ["an array", [MSG_XHR_DATA_YOUTUBE]],
    ["another type", { type: "SOMETHING_ELSE", url: TIMEDTEXT_URL }],
  ])("ignores %s", (_, data) => {
    expect(parseTimedTextMessage(messageEvent(data))).toBeNull();
  });

  test.each([
    ["a non-string url", { url: { href: TIMEDTEXT_URL } }],
    ["an empty url", { url: "" }],
    ["an unparsable url", { url: "not a url" }],
    ["a plain-http url", { url: TIMEDTEXT_URL.replace("https", "http") }],
    [
      "another host",
      { url: "https://evil.example/api/timedtext?v=abc123&lang=en" },
    ],
    [
      "a look-alike host",
      { url: "https://notyoutube.com/api/timedtext?v=abc123&lang=en" },
    ],
    [
      "an oversized url",
      {
        url: `${TIMEDTEXT_URL}&pad=${"x".repeat(MAX_TIMEDTEXT_URL_LENGTH)}`,
      },
    ],
    ["a non-string response", { response: { events: [] } }],
    ["an empty response", { response: "" }],
    [
      "an oversized response",
      { response: "x".repeat(MAX_TIMEDTEXT_RESPONSE_LENGTH + 1) },
    ],
  ])("ignores %s", (_, overrides) => {
    expect(
      parseTimedTextMessage(messageEvent(timedText(overrides)))
    ).toBeNull();
  });
});

describe("parseJumpMessage", () => {
  const jump = (time) => ({ type: JUMP_MESSAGE_TYPE, time });

  test("accepts a jump posted by this window", () => {
    expect(parseJumpMessage(messageEvent(jump(33000)))).toEqual({
      time: 33000,
    });
    expect(parseJumpMessage(messageEvent(jump(0)))).toEqual({ time: 0 });
  });

  test("ignores jumps from another window or with no source", () => {
    expect(
      parseJumpMessage(messageEvent(jump(1000), otherWindow()))
    ).toBeNull();
    expect(parseJumpMessage(messageEvent(jump(1000), null))).toBeNull();
  });

  test.each([
    ["a string time", "33000"],
    ["NaN", NaN],
    ["Infinity", Infinity],
    ["a negative time", -1],
    ["a time past the limit", MAX_JUMP_TIME_MS + 1],
    ["no time", undefined],
  ])("ignores %s", (_, time) => {
    expect(parseJumpMessage(messageEvent(jump(time)))).toBeNull();
  });

  test("ignores other shapes", () => {
    expect(parseJumpMessage(messageEvent(null))).toBeNull();
    expect(parseJumpMessage(messageEvent([JUMP_MESSAGE_TYPE, 1]))).toBeNull();
    expect(
      parseJumpMessage(messageEvent({ type: "OTHER", time: 1000 }))
    ).toBeNull();
  });
});
