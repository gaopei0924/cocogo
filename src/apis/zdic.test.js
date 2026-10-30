jest.mock("../libs/fetch", () => ({
  fetchData: jest.fn(),
}));

import { apiZdic } from "./zdic";
import { fetchData } from "../libs/fetch";

const ZDIC_PAGE = `
  <html><body>
    <div id="jbjs">
      <div class="jbjs-reading">
        <span class="jbjs-reading__py">hǎo</span>
        <span class="audio-btn" data-audio="/audio/hao3.mp3"></span>
        <ol class="jbjs-list"><li>優點多的；使人滿意的。</li></ol>
      </div>
    </div>
  </body></html>
`;

describe("apiZdic", () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  // www.zdic.net 會 301 轉址到裸網域，直接打 zdic.net 省一次轉址
  test("requests the bare zdic.net host", async () => {
    fetchData.mockResolvedValueOnce(ZDIC_PAGE);

    await apiZdic("好");

    expect(fetchData).toHaveBeenCalledWith(
      `https://zdic.net/hans/${encodeURIComponent("好")}`,
      { credentials: "omit" },
      { useCache: false }
    );
  });

  test("resolves relative audio links against zdic.net", async () => {
    fetchData.mockResolvedValueOnce(ZDIC_PAGE);

    const entry = await apiZdic("好");

    expect(entry.results[0]).toEqual({
      pinyin: "hǎo",
      audioUrl: "https://zdic.net/audio/hao3.mp3",
      definitions: ["優點多的；使人滿意的。"],
    });
  });

  test("returns null for an empty page", async () => {
    fetchData.mockResolvedValueOnce("");

    await expect(apiZdic("好")).resolves.toBeNull();
  });
});
