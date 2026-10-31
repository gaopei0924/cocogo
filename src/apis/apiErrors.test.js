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

  test.each([
    [
      "zh_TW",
      "模型 gpt-4 已停用或不存在，請到 設定 > API 設定 重新選擇（服務商訊息：no access）",
    ],
    [
      "zh",
      "模型 gpt-4 已停用或不存在，请到 设置 > 接口设置 重新选择（服务商返回：no access）",
    ],
    [
      "en",
      "Model gpt-4 has been retired or does not exist. Please choose another model in Settings > API Settings. (Provider message: no access)",
    ],
  ])("appends the provider message in %s", (uiLang, expected) => {
    expect(formatModelUnavailableMessage(uiLang, "gpt-4", "no access")).toBe(
      expected
    );
  });

  test("inserts provider messages literally", () => {
    expect(formatModelUnavailableMessage("en", "gpt-4", "$& $1")).toContain(
      "(Provider message: $& $1)"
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
      "模型 gpt-4 已停用或不存在，請到 設定 > API 設定 重新選擇（服務商訊息：The model `gpt-4` does not exist）"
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
      "模型 gpt-4 已停用或不存在，請到 設定 > API 設定 重新選擇（服務商訊息：The model `gpt-4` does not exist）"
    );
  });

  // OpenAI 對未驗證組織或權限不足也回 model_not_found，只看提示會以為模型停用，要附上原因
  test("keeps the provider's reason visible for an ambiguous 404", async () => {
    const error = await toFriendlyApiError(
      httpError(404, {
        error: {
          message:
            "The model `gpt-5.5` does not exist or you do not have access to it.",
          code: "model_not_found",
        },
      }),
      { apiType: OPT_TRANS_OPENAI, model: "gpt-5.5" }
    );

    expect(error.name).toBe(MODEL_UNAVAILABLE_ERROR);
    expect(error.message).toContain(
      "（服務商訊息：The model `gpt-5.5` does not exist or you do not have access to it.）"
    );
  });

  test("shows only the hint when the provider gives no message", async () => {
    const error = await toFriendlyApiError(
      httpError(404, { error: { code: "model_not_found" } }),
      openAiSetting
    );

    expect(error.name).toBe(MODEL_UNAVAILABLE_ERROR);
    expect(error.message).toBe(
      "模型 gpt-4 已停用或不存在，請到 設定 > API 設定 重新選擇"
    );
  });

  test("keeps an OpenRouter data-policy error as is", async () => {
    const original = httpError(404, {
      error: {
        message:
          "No endpoints found matching your data policy (Free model publication). Configure: https://openrouter.ai/settings/privacy",
        code: 404,
      },
    });

    await expect(
      toFriendlyApiError(original, { apiType: OPT_TRANS_OPENAI, model: "x" })
    ).resolves.toBe(original);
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
