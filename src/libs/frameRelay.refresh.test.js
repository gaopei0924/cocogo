/**
 * 🔒 「重新翻譯畫面上的段落」（MSG_TRANS_REFRESH）的跨 frame 轉發。
 *
 * Kobo 畫面上的段落在章節 iframe 裡，網頁面板（頂層）按下去要經背景頁轉發給 iframe；
 * 但這個動作不讀快取、每次都重新計費，不走油猴模式的 postMessage：
 * 父頁面的網頁腳本也送得進 postMessage，收下的話網頁就能一直叫 iframe 重送、花使用者的額度。
 */
jest.mock("./log", () => ({
  ...jest.requireActual("./log"),
  kissLog: jest.fn(),
}));

const {
  MSG_HOVERNODE_TOGGLE,
  MSG_MOUSEHOVER_TOGGLE,
  MSG_OPEN_TRANBOX,
  MSG_POPUP_TOGGLE,
  MSG_TRANS_PUTRULE,
  MSG_TRANS_REFRESH,
  MSG_TRANS_TOGGLE,
  MSG_TRANS_TOGGLE_ONLY,
  MSG_TRANS_TOGGLE_STYLE,
  MSG_TRANSBOX_TOGGLE,
  MSG_TRANSINPUT_TOGGLE,
} = require("../config");
const {
  isFrameRelayAction,
  isPostMessageRelayAction,
  buildFrameRelayMessage,
  relayToFrames,
} = require("./frameRelay");

describe("重新翻譯畫面上的段落（MSG_TRANS_REFRESH）", () => {
  test("經背景頁轉發給子 frame，不帶任何參數", async () => {
    expect(isFrameRelayAction(MSG_TRANS_REFRESH)).toBe(true);
    expect(
      buildFrameRelayMessage({
        action: MSG_TRANS_REFRESH,
        args: { text: "secret", refreshCache: true },
      })
    ).toEqual({ action: MSG_TRANS_REFRESH, args: undefined, frameRelay: true });

    const sendToTab = jest.fn().mockResolvedValue(undefined);
    await expect(
      relayToFrames(
        { action: MSG_TRANS_REFRESH },
        { tab: { id: 7 }, frameId: 0 },
        sendToTab
      )
    ).resolves.toBe(true);
    expect(sendToTab).toHaveBeenCalledWith(7, {
      action: MSG_TRANS_REFRESH,
      args: undefined,
      frameRelay: true,
    });
  });

  test("把 iframe 回報的段數交回給發起的面板；🔒 只交回段數，不照轉其他內容", async () => {
    const relay = (reply) =>
      relayToFrames(
        { action: MSG_TRANS_REFRESH },
        { tab: { id: 7 }, frameId: 0 },
        jest.fn().mockResolvedValue(reply)
      );

    await expect(
      relay({ retranslated: 3, setting: { key: "secret" } })
    ).resolves.toEqual({ retranslated: 3 });
    // 沒有 frame 重送時沒有人回覆；看不懂的回覆當成沒有
    await expect(relay(undefined)).resolves.toBe(true);
    await expect(relay({ retranslated: 0 })).resolves.toBe(true);
    await expect(relay({ retranslated: "many" })).resolves.toBe(true);
  });

  test("不走油猴模式的 postMessage", () => {
    expect(isPostMessageRelayAction(MSG_TRANS_REFRESH)).toBe(false);
  });

  test("其他可轉發的動作照舊可以走 postMessage，不可轉發的照舊不行", () => {
    [
      MSG_TRANS_TOGGLE,
      MSG_TRANS_TOGGLE_ONLY,
      MSG_TRANS_TOGGLE_STYLE,
      MSG_TRANS_PUTRULE,
      MSG_TRANSBOX_TOGGLE,
      MSG_MOUSEHOVER_TOGGLE,
      MSG_TRANSINPUT_TOGGLE,
      MSG_HOVERNODE_TOGGLE,
    ].forEach((action) => expect(isPostMessageRelayAction(action)).toBe(true));
    [MSG_OPEN_TRANBOX, MSG_POPUP_TOGGLE, "kiss_fetch", undefined].forEach(
      (action) => expect(isPostMessageRelayAction(action)).toBe(false)
    );
  });
});
