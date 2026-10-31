import * as msg from "./msg";

describe("message types", () => {
  test("dead message types stay removed", () => {
    // MSG_INJECT_JS 的背景處理器會在目前分頁所有 frame 的 MAIN world 執行任意字串程式碼，
    // 但從來沒有任何地方發送它；留著只會增加攻擊面，並可能被 MV3 審查視為遠端程式碼。
    // 其餘三個沒有任何引用。
    [
      "MSG_INJECT_JS",
      "MSG_TRANS_CURRULE",
      "MSG_MENUS_PROGRESSED",
      "MSG_MENUS_UPDATEFORM",
    ].forEach((name) => {
      expect(msg).not.toHaveProperty(name);
    });
  });

  test("every message action and command has a distinct value", () => {
    const values = Object.entries(msg)
      .filter(([name]) => /^(MSG|CMD|PORT|EVENT)_/.test(name))
      .map(([, value]) => value);

    expect(new Set(values).size).toBe(values.length);
  });
});
