/**
 * 🔒 跨 frame 指令轉發（擴充功能模式經背景頁廣播）。
 *
 * 背景頁只接受分頁內容腳本送來、在可轉發清單內的動作，規則更新再過一次白名單，
 * 然後用 tabs.sendMessage（不帶 frameId）送到同分頁的每個 frame。
 */
jest.mock("./log", () => ({
  ...jest.requireActual("./log"),
  kissLog: jest.fn(),
}));

const {
  MSG_HOVERNODE_TOGGLE,
  MSG_INPUT_TRANSLATE,
  MSG_MOUSEHOVER_TOGGLE,
  MSG_OPEN_TRANBOX,
  MSG_POPUP_TOGGLE,
  MSG_TRANS_GETRULE,
  MSG_TRANS_PUTRULE,
  MSG_TRANS_TOGGLE,
  MSG_TRANS_TOGGLE_ONLY,
  MSG_TRANS_TOGGLE_STYLE,
  MSG_TRANSBOX_TOGGLE,
  MSG_TRANSINPUT_TOGGLE,
} = require("../config");
const {
  isFrameRelayAction,
  sanitizeFrameRelayArgs,
  buildFrameRelayMessage,
  relayToFrames,
} = require("./frameRelay");
const { kissLog } = require("./log");

const TOP_FRAME = { tab: { id: 7 }, frameId: 0 };

describe("isFrameRelayAction", () => {
  test.each([
    MSG_TRANS_TOGGLE,
    MSG_TRANS_TOGGLE_ONLY,
    MSG_TRANS_TOGGLE_STYLE,
    MSG_TRANS_PUTRULE,
    MSG_TRANSBOX_TOGGLE,
    MSG_MOUSEHOVER_TOGGLE,
    MSG_TRANSINPUT_TOGGLE,
    MSG_HOVERNODE_TOGGLE,
  ])("%s 會轉發給子 frame", (action) => {
    expect(isFrameRelayAction(action)).toBe(true);
  });

  test.each([
    MSG_OPEN_TRANBOX,
    MSG_POPUP_TOGGLE,
    MSG_INPUT_TRANSLATE,
    MSG_TRANS_GETRULE,
    "kiss_fetch",
    "",
    undefined,
    null,
    42,
    { toString: () => MSG_TRANS_TOGGLE },
  ])("%p 不轉發（介面專屬、可帶自由文字或格式不符）", (action) => {
    expect(isFrameRelayAction(action)).toBe(false);
  });
});

describe("sanitizeFrameRelayArgs", () => {
  test("規則更新只留白名單欄位", () => {
    expect(
      sanitizeFrameRelayArgs(MSG_TRANS_PUTRULE, {
        toLang: "ja",
        transStartHook: "() => {}",
        injectCss: "body{display:none}",
        selector: "script",
      })
    ).toEqual({ toLang: "ja" });
  });

  test("其他動作一律不帶參數", () => {
    expect(
      sanitizeFrameRelayArgs(MSG_TRANS_TOGGLE, { text: "secret" })
    ).toBeUndefined();
  });
});

describe("buildFrameRelayMessage", () => {
  test("合格的動作加上 frameRelay 標記並清理參數", () => {
    expect(
      buildFrameRelayMessage({
        action: MSG_TRANS_PUTRULE,
        args: { apiSlug: "OpenAI", injectJs: "alert(1)" },
      })
    ).toEqual({
      action: MSG_TRANS_PUTRULE,
      args: { apiSlug: "OpenAI" },
      frameRelay: true,
    });
    expect(buildFrameRelayMessage({ action: MSG_TRANS_TOGGLE })).toEqual({
      action: MSG_TRANS_TOGGLE,
      args: undefined,
      frameRelay: true,
    });
  });

  test("不可轉發或格式不符時回傳 null", () => {
    expect(
      buildFrameRelayMessage({ action: MSG_OPEN_TRANBOX, args: { text: "x" } })
    ).toBeNull();
    expect(buildFrameRelayMessage(null)).toBeNull();
    expect(buildFrameRelayMessage(undefined)).toBeNull();
    expect(buildFrameRelayMessage("toggle_translate")).toBeNull();
  });
});

describe("relayToFrames", () => {
  test("把頂層 frame 的指令送到同一個分頁的所有 frame", async () => {
    const sendToTab = jest.fn().mockResolvedValue(undefined);

    await expect(
      relayToFrames(
        { action: MSG_TRANS_PUTRULE, args: { toLang: "ja", injectJs: "x" } },
        TOP_FRAME,
        sendToTab
      )
    ).resolves.toBe(true);

    expect(sendToTab).toHaveBeenCalledTimes(1);
    expect(sendToTab).toHaveBeenCalledWith(7, {
      action: MSG_TRANS_PUTRULE,
      args: { toLang: "ja" },
      frameRelay: true,
    });
  });

  test.each([
    ["沒有分頁（擴充功能頁面送來）", {}],
    ["分頁編號不合法", { tab: { id: -1 }, frameId: 0 }],
    ["分頁編號不是整數", { tab: { id: "7" }, frameId: 0 }],
    ["sender 不存在", undefined],
  ])("%s時忽略", async (_label, sender) => {
    const sendToTab = jest.fn();

    await expect(
      relayToFrames({ action: MSG_TRANS_TOGGLE }, sender, sendToTab)
    ).resolves.toBe(false);
    expect(sendToTab).not.toHaveBeenCalled();
  });

  test("不要求 frameId 為 0：預先轉譯頁面的主 frame frameId 不是 0", async () => {
    const sendToTab = jest.fn().mockResolvedValue(undefined);

    await expect(
      relayToFrames(
        { action: MSG_TRANS_TOGGLE },
        { tab: { id: 7 }, frameId: 12 },
        sendToTab
      )
    ).resolves.toBe(true);
    expect(sendToTab).toHaveBeenCalledWith(7, {
      action: MSG_TRANS_TOGGLE,
      args: undefined,
      frameRelay: true,
    });
  });

  test("不在可轉發清單內的動作忽略", async () => {
    const sendToTab = jest.fn();

    for (const action of [MSG_OPEN_TRANBOX, MSG_POPUP_TOGGLE, "kiss_fetch"]) {
      await expect(
        relayToFrames({ action, args: { text: "spend quota" } }, TOP_FRAME, sendToTab)
      ).resolves.toBe(false);
    }
    await expect(relayToFrames(undefined, TOP_FRAME, sendToTab)).resolves.toBe(
      false
    );
    expect(sendToTab).not.toHaveBeenCalled();
  });

  test("送不出去時只記錄，不丟錯", async () => {
    const error = new Error("Receiving end does not exist.");
    const sendToTab = jest.fn().mockRejectedValue(error);

    await expect(
      relayToFrames({ action: MSG_TRANS_TOGGLE }, TOP_FRAME, sendToTab)
    ).resolves.toBe(false);
    expect(kissLog).toHaveBeenCalledWith("relay to frames", error);
  });

  test("同步丟出的錯誤也接住", async () => {
    const sendToTab = jest.fn(() => {
      throw new Error("tabs API unavailable");
    });

    await expect(
      relayToFrames({ action: MSG_TRANS_TOGGLE }, TOP_FRAME, sendToTab)
    ).resolves.toBe(false);
  });
});
