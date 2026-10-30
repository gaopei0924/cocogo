jest.mock("../libs/storage", () => ({
  getSettingWithDefault: jest.fn(),
}));

import {
  MODEL_UNAVAILABLE_ERROR,
  formatModelUnavailableMessage,
  toFriendlyApiError,
} from "./apiErrors";
import { getSettingWithDefault } from "../libs/storage";
import { OPT_TRANS_DEEPL, OPT_TRANS_OPENAI } from "../config";

const httpError = (status, response) =>
  new Error(JSON.stringify({ url: "", status, statusText: "", response }));

const modelGone = () =>
  httpError(404, {
    error: {
      message: "The model `gpt-4` does not exist",
      code: "model_not_found",
    },
  });

const openAiSetting = { apiType: OPT_TRANS_OPENAI, model: "gpt-4" };

describe("formatModelUnavailableMessage", () => {
  test.each([
    ["zh_TW", "模型 gpt-4 已停用或不存在，請到 設定 > API 設定 重新選擇"],
    ["zh", "模型 gpt-4 已停用或不存在，请到 设置 > 接口设置 重新选择"],
    [
      "en",
      "Model gpt-4 has been retired or does not exist. Please choose another model in Settings > API Settings.",
    ],
  ])("formats the %s message", (uiLang, expected) => {
    expect(formatModelUnavailableMessage(uiLang, "gpt-4")).toBe(expected);
  });

  test("falls back to Traditional Chinese for an unknown UI language", () => {
    expect(formatModelUnavailableMessage("xx", "gpt-4")).toBe(
      "模型 gpt-4 已停用或不存在，請到 設定 > API 設定 重新選擇"
    );
  });

  test("inserts model names literally", () => {
    expect(formatModelUnavailableMessage("en", "$&-model")).toContain(
      "Model $&-model has"
    );
  });
});

describe("toFriendlyApiError", () => {
  beforeEach(() => {
    getSettingWithDefault.mockResolvedValue({ uiLang: "zh_TW" });
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  test("turns a retired-model error into an actionable message", async () => {
    const original = modelGone();

    const error = await toFriendlyApiError(original, openAiSetting);

    expect(error).not.toBe(original);
    expect(error.name).toBe(MODEL_UNAVAILABLE_ERROR);
    expect(error.message).toBe(
      "模型 gpt-4 已停用或不存在，請到 設定 > API 設定 重新選擇"
    );
    expect(error.cause).toBe(original);
  });

  test("uses the UI language from the settings", async () => {
    getSettingWithDefault.mockResolvedValueOnce({ uiLang: "en" });

    const error = await toFriendlyApiError(modelGone(), openAiSetting);

    expect(error.message).toMatch(/^Model gpt-4 has been retired/);
  });

  test("falls back to Traditional Chinese when settings cannot be read", async () => {
    getSettingWithDefault.mockRejectedValueOnce(new Error("storage down"));

    const error = await toFriendlyApiError(modelGone(), openAiSetting);

    expect(error.message).toBe(
      "模型 gpt-4 已停用或不存在，請到 設定 > API 設定 重新選擇"
    );
  });

  test.each([
    ["an unrelated HTTP error", httpError(401, { error: "Invalid API key" })],
    ["a non-HTTP error", new Error("translate got empty response")],
    ["an abort", new DOMException("The operation was aborted.", "AbortError")],
  ])("keeps %s unchanged", async (_, original) => {
    await expect(toFriendlyApiError(original, openAiSetting)).resolves.toBe(
      original
    );
  });

  test("keeps errors from non-AI services unchanged", async () => {
    const original = modelGone();

    await expect(
      toFriendlyApiError(original, { apiType: OPT_TRANS_DEEPL, model: "x" })
    ).resolves.toBe(original);
  });

  test("keeps errors unchanged when no model is configured", async () => {
    const original = modelGone();

    await expect(
      toFriendlyApiError(original, { apiType: OPT_TRANS_OPENAI, model: "" })
    ).resolves.toBe(original);
  });

  test("does not wrap an already friendly error twice", async () => {
    const friendly = await toFriendlyApiError(modelGone(), openAiSetting);

    await expect(toFriendlyApiError(friendly, openAiSetting)).resolves.toBe(
      friendly
    );
  });
});
