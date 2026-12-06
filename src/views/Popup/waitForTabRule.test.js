/**
 * Popup 打開時分頁還在載入：先等內容腳本啟動，不急著說「要重新整理」。
 * 計時用假的 sleep／now，一次跑完不用真的等。
 */
import { TAB_RULE_WAIT, waitForTabRule } from "./waitForTabRule";

const RULE = { rule: { transOpen: "false" }, setting: {} };
const PAGE = "https://example.com/a";

/**
 * @param {Object} options
 * @param {Array<unknown>} options.answers 每次問規則的回覆（用完之後一律 undefined）
 * @param {Array<Object|null>} options.tabs 每次取分頁的結果（用完之後沿用最後一個）
 */
function setup({ answers = [], tabs = [] } = {}) {
  let clock = 0;
  const log = [];
  const queryRule = jest.fn(async () => {
    log.push(`rule@${clock}`);
    return answers.shift();
  });
  let lastTab = null;
  const queryTab = jest.fn(async () => {
    if (tabs.length) {
      lastTab = tabs.shift();
    }
    return lastTab;
  });
  const sleep = jest.fn(async (ms) => {
    clock += ms;
  });
  const onPageLoading = jest.fn();
  const run = (extra = {}) =>
    waitForTabRule({
      queryRule,
      queryTab,
      sleep,
      now: () => clock,
      onPageLoading,
      ...extra,
    });
  return { queryRule, queryTab, sleep, onPageLoading, log, run };
}

describe("waitForTabRule", () => {
  test("returns right away when the page answers the first time", async () => {
    const t = setup({ answers: [RULE] });

    await expect(t.run()).resolves.toEqual({ res: RULE });

    expect(t.queryTab).not.toHaveBeenCalled();
    expect(t.sleep).not.toHaveBeenCalled();
  });

  test.each([
    ["a browser page", { url: "chrome://newtab/", status: "loading" }],
    ["the extension store", { url: "https://chromewebstore.google.com/x" }],
    ["a tab without url", { status: "loading" }],
    ["a tab whose status is unknown", { url: PAGE }],
  ])("does not wait on %s", async (_, tab) => {
    const t = setup({ tabs: [tab] });

    await expect(t.run()).resolves.toEqual({ tab });

    expect(t.sleep).not.toHaveBeenCalled();
    expect(t.onPageLoading).not.toHaveBeenCalled();
  });

  test("a page that already finished loading gets one more try", async () => {
    const t = setup({
      answers: [undefined, RULE],
      tabs: [{ url: PAGE, status: "complete" }],
    });

    await expect(t.run()).resolves.toEqual({ res: RULE });

    expect(t.log).toEqual([
      "rule@0",
      `rule@${TAB_RULE_WAIT.COMPLETE_RETRY_MS}`,
    ]);
    expect(t.onPageLoading).not.toHaveBeenCalled();
  });

  test("a finished page that still does not answer is handed back for diagnosis", async () => {
    const tab = { url: PAGE, status: "complete" };
    const t = setup({ tabs: [tab] });

    await expect(t.run()).resolves.toEqual({ tab });

    expect(t.queryRule).toHaveBeenCalledTimes(2);
  });

  test("while the page loads it says so and keeps asking until the page answers", async () => {
    const t = setup({
      answers: [undefined, undefined, { error: "not yet" }, RULE],
      tabs: [{ url: PAGE, status: "loading" }],
    });

    await expect(t.run()).resolves.toEqual({ res: RULE });

    expect(t.onPageLoading).toHaveBeenCalledTimes(1);
    expect(t.log).toEqual(["rule@0", "rule@500", "rule@1000", "rule@1500"]);
  });

  test("after the page finishes loading it asks once more and then gives up", async () => {
    const done = { url: PAGE, status: "complete" };
    const t = setup({
      tabs: [
        { url: PAGE, status: "loading" },
        { url: PAGE, status: "loading" },
        done,
      ],
    });

    await expect(t.run()).resolves.toEqual({ tab: done });

    // 0：第一次；500：還在載入；1000：看到載入完；再過 1 秒問最後一次
    expect(t.log).toEqual(["rule@0", "rule@500", "rule@1000", "rule@2000"]);
  });

  test("stops after the time limit when the page never finishes", async () => {
    const t = setup({ tabs: [{ url: PAGE, status: "loading" }] });

    const result = await t.run();

    expect(result.tab.status).toBe("loading");
    const last = t.log[t.log.length - 1];
    expect(last).toBe(`rule@${TAB_RULE_WAIT.MAX_MS}`);
    expect(t.queryRule).toHaveBeenCalledTimes(
      TAB_RULE_WAIT.MAX_MS / TAB_RULE_WAIT.POLL_MS + 1
    );
  });

  test("uses the newest tab when the page redirects to a page without content scripts", async () => {
    const moved = { url: "chrome://settings/", status: "complete" };
    const t = setup({ tabs: [{ url: PAGE, status: "loading" }, moved] });

    await expect(t.run()).resolves.toEqual({ tab: moved });

    expect(t.queryRule).toHaveBeenCalledTimes(2);
  });

  test.each(["loading", "complete"])(
    "does not wait when skipWait says so (a %s page on the blacklist)",
    async (status) => {
      const tab = { url: PAGE, status };
      const t = setup({ tabs: [tab] });
      const skipWait = jest.fn(() => true);

      await expect(t.run({ skipWait })).resolves.toEqual({ tab });

      expect(skipWait).toHaveBeenCalledWith(tab);
      expect(t.queryRule).toHaveBeenCalledTimes(1);
      expect(t.sleep).not.toHaveBeenCalled();
      expect(t.onPageLoading).not.toHaveBeenCalled();
    }
  );

  test("stops waiting when the page redirects to a site that skipWait rejects", async () => {
    const moved = { url: "https://blocked.example/b", status: "loading" };
    const t = setup({ tabs: [{ url: PAGE, status: "loading" }, moved] });

    await expect(
      t.run({ skipWait: (tab) => tab.url === moved.url })
    ).resolves.toEqual({ tab: moved });

    expect(t.queryRule).toHaveBeenCalledTimes(2);
  });

  test("stops asking once the popup is closed", async () => {
    let cancelled = false;
    const t = setup({ tabs: [{ url: PAGE, status: "loading" }] });
    t.sleep.mockImplementation(async () => {
      cancelled = true;
    });

    await expect(t.run({ isCancelled: () => cancelled })).resolves.toEqual({
      cancelled: true,
    });

    expect(t.queryRule).toHaveBeenCalledTimes(1);
  });
});
