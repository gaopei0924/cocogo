/**
 * 內建提示詞的文字是譯文快取簽章（promptSig）的一部分：改一個字，使用者讀過的頁面就全部
 * 重新翻譯、重新計費。臺灣用語的補充只能在送出請求時加上（apis/trans.js），不能寫進這些字串。
 * 這裡用雜湊鎖住 2.2.2 的內容，並檢查新增的臺灣繁體中文版詞典提示詞。
 */
import { createHash } from "crypto";
import {
  defaultDictPrompt,
  defaultDictPromptZhTW,
  defaultDictUserPrompt,
  defaultDictUserPromptZhTW,
  defaultNobatchPrompt,
  defaultNobatchUserPrompt,
  defaultSubtitlePrompt,
  defaultSystemPrompt,
  defaultSystemPromptLines,
  defaultSystemPromptXml,
  promptStyleNoteZhTW,
} from "./api";
import { PRESET_PROMPTS } from "./prompt";

const sha256 = (text) =>
  createHash("sha256").update(text, "utf8").digest("hex");

describe("built-in prompts stay byte-identical to 2.2.2", () => {
  test.each([
    [
      "defaultNobatchPrompt",
      defaultNobatchPrompt,
      "91b37ac4f359a4a4acf9f22d2eabc9d9cb15a468bceb446c4ff208ec09318123",
    ],
    [
      "defaultNobatchUserPrompt",
      defaultNobatchUserPrompt,
      "a8b39d531d2d8566acc1700c720a7b29bffacd62c52888f60dfe9fe70a3bde58",
    ],
    [
      "defaultSystemPrompt",
      defaultSystemPrompt,
      "abe32cb2583c8e35b4e1b516234d9a7e7f390922f962f30119b7360cd4f27011",
    ],
    [
      "defaultSystemPromptXml",
      defaultSystemPromptXml,
      "b2cdcf27c29f2c48879821f78806f629d0798c678cc62d8445e7634114eb52b3",
    ],
    [
      "defaultSystemPromptLines",
      defaultSystemPromptLines,
      "f703d346193d9b519c31f631ad31ae01d3f56544b3cd523fc89994b59e85154c",
    ],
    [
      "defaultSubtitlePrompt",
      defaultSubtitlePrompt,
      "8c02854edc0b0792a4223bb9304076b57a68b076c99fa1ac33ef5c94f0a7a477",
    ],
    [
      "defaultDictPrompt",
      defaultDictPrompt,
      "aca570c5fc2b548dc26f0cf6a8cfc37a3fd20df714a14936e58059aad3e313fa",
    ],
    [
      "defaultDictUserPrompt",
      defaultDictUserPrompt,
      "41d67102ae5de1ed812a295ea6f13ad39da094c3b26bd50ce0215c26b5f057e6",
    ],
  ])("%s", (_, text, digest) => {
    expect(sha256(text)).toBe(digest);
  });

  test("the Taiwan note is not baked into any preset", () => {
    PRESET_PROMPTS.forEach((prompt) => {
      expect(prompt.systemPrompt).not.toContain(promptStyleNoteZhTW);
      expect(prompt.userPrompt).not.toContain(promptStyleNoteZhTW);
    });
  });

  // 繁體版詞典只在請求時替換，不是可以選的預設提示詞
  test("the Traditional dictionary template is not a selectable preset", () => {
    PRESET_PROMPTS.forEach((prompt) => {
      expect(prompt.systemPrompt).not.toBe(defaultDictPromptZhTW);
      expect(prompt.userPrompt).not.toBe(defaultDictUserPromptZhTW);
    });
  });
});

describe("Taiwan Traditional Chinese dictionary template", () => {
  // 只在簡體出現的常用字（繁體寫法不同）。提示詞裡出現任何一個，就代表有沒轉乾淨的地方
  const SIMPLIFIED_ONLY =
    "词条语译释标请专级严谨视觉优质输这应仅态义项码实当现锁给为确调书场业换变构记忆锚点历联频观习惯轻库双闻写务邮头档题据触对类别说话没问简体认证录汇总结时间长处过滤选择设显网络软数";
  const HEADING_RE = /^#{1,3} .+$/gm;
  const structureOf = (text) =>
    (text.match(HEADING_RE) || []).map((line) => line.match(/^#+/)[0].length);

  test.each([
    ["system prompt", defaultDictPromptZhTW],
    ["user prompt", defaultDictUserPromptZhTW],
  ])("the %s has no Simplified-only characters", (_, text) => {
    const found = [...new Set(text)].filter((char) =>
      SIMPLIFIED_ONLY.includes(char)
    );
    expect(found).toEqual([]);
  });

  test("the check list itself catches the Simplified template", () => {
    const found = [...new Set(defaultDictPrompt)].filter((char) =>
      SIMPLIFIED_ONLY.includes(char)
    );
    expect(found.length).toBeGreaterThan(20);
  });

  test("says explicitly that explanations are in Taiwan Traditional Chinese", () => {
    expect(defaultDictPromptZhTW).toContain("臺灣繁體中文");
    expect(defaultDictPromptZhTW).toContain("不要輸出簡體字");
    expect(defaultDictPromptZhTW).toContain("全形");
  });

  // 劃詞翻譯框把回覆當 Markdown 顯示：四個小節與標題層級要跟簡體版一致
  test("keeps the same sections as the built-in template", () => {
    const original = structureOf(defaultDictPrompt);
    const traditional = structureOf(defaultDictPromptZhTW);

    // 多了一個「# Language」區塊（一級標題），其餘層級與順序相同
    expect(traditional.filter((level) => level !== 1)).toEqual(
      original.filter((level) => level !== 1)
    );
    expect(traditional.filter((level) => level === 1)).toHaveLength(
      original.filter((level) => level === 1).length + 1
    );
    ["(Essentials)", "(Contextual Mapping)", "(Deep Dive)", "(Corpus Examples)"]
      .concat(["🇺🇸", "💡", "📌", "➔", "---"])
      .forEach((marker) => {
        expect(defaultDictPromptZhTW).toContain(marker);
        expect(defaultDictPrompt).toContain(marker);
      });
    expect(defaultDictPromptZhTW).toContain("## 詞條：");
  });

  test("the user prompt keeps every placeholder of the built-in one", () => {
    const placeholders = (text) => (text.match(/\{\{\w+\}\}/g) || []).sort();

    expect(placeholders(defaultDictUserPromptZhTW)).toEqual(
      placeholders(defaultDictUserPrompt)
    );
    expect(placeholders(defaultDictPromptZhTW)).toEqual(
      placeholders(defaultDictPrompt)
    );
    expect(structureOf(defaultDictUserPromptZhTW)).toEqual(
      structureOf(defaultDictUserPrompt)
    );
  });

  test("uses Taiwan wording, not Mainland wording", () => {
    const text = defaultDictPromptZhTW + defaultDictUserPromptZhTW;
    ["當前", "內置", "質量", "信息", "視頻", "文檔", "用戶"].forEach((term) => {
      expect(text).not.toContain(term);
    });
  });
});
