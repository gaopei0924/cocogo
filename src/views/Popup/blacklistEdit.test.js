import {
  BLACKLIST_JOINER,
  appendBlacklistEntry,
  hasBlacklistEntry,
  planBlacklistRemoval,
  removeBlacklistEntries,
  splitBlacklist,
} from "./blacklistEdit";

describe("splitBlacklist", () => {
  test("splits on commas and newlines and drops blanks", () => {
    expect(splitBlacklist("a.com,\n\n, b.com\nc.com ")).toEqual([
      "a.com",
      "b.com",
      "c.com",
    ]);
  });

  test("tolerates empty values", () => {
    expect(splitBlacklist("")).toEqual([]);
    expect(splitBlacklist(undefined)).toEqual([]);
    expect(splitBlacklist(null)).toEqual([]);
  });
});

describe("appendBlacklistEntry / removeBlacklistEntries", () => {
  test("both write the same format as the default blacklist", () => {
    expect(BLACKLIST_JOINER).toBe(",\n");
    expect(appendBlacklistEntry("a.com\nb.com", "c.com")).toBe(
      "a.com,\nb.com,\nc.com"
    );
    expect(removeBlacklistEntries("a.com\nb.com\nc.com", ["b.com"])).toBe(
      "a.com,\nc.com"
    );
  });

  test("appending to an empty list gives just the entry", () => {
    expect(appendBlacklistEntry("", "a.com")).toBe("a.com");
    expect(appendBlacklistEntry(undefined, "a.com")).toBe("a.com");
  });

  test("does not add the same entry twice", () => {
    expect(appendBlacklistEntry("a.com,\nb.com", "b.com")).toBe(
      "a.com,\nb.com"
    );
  });

  test("removes only the exact entries it was given", () => {
    expect(
      removeBlacklistEntries("*.google.com,\ndocs.google.com", [
        "docs.google.com",
      ])
    ).toBe("*.google.com");
  });
});

describe("hasBlacklistEntry", () => {
  test("checks for an exact entry, not a pattern match", () => {
    expect(hasBlacklistEntry("*.google.com", "docs.google.com")).toBe(false);
    expect(hasBlacklistEntry("a.com,\n*.google.com", "*.google.com")).toBe(
      true
    );
    expect(hasBlacklistEntry("", "a.com")).toBe(false);
  });
});

describe("planBlacklistRemoval", () => {
  test("an entry for this host alone can be removed without asking", () => {
    expect(
      planBlacklistRemoval(
        "https://translate.google.com,\nexample.com",
        "https://example.com/a"
      )
    ).toEqual({ siteEntries: ["example.com"], sharedEntries: [] });
  });

  test("full URLs on the same host count as this site", () => {
    expect(
      planBlacklistRemoval(
        "https://www.deepl.com/translator",
        "https://www.deepl.com/translator#en/zh/hi"
      )
    ).toEqual({
      siteEntries: ["https://www.deepl.com/translator"],
      sharedEntries: [],
    });
  });

  test("wildcards and parent domains are flagged as shared with other sites", () => {
    expect(
      planBlacklistRemoval(
        "*.google.com,\ndocs.google.com,\ngoogle.com,\nexample.com",
        "https://docs.google.com/document/d/1"
      )
    ).toEqual({
      siteEntries: ["docs.google.com"],
      sharedEntries: ["*.google.com", "google.com"],
    });
  });

  test("a local file's own path counts as this site", () => {
    expect(
      planBlacklistRemoval(
        "/C:/docs/article.txt,\n*.txt",
        "file:///C:/docs/article.txt"
      )
    ).toEqual({
      siteEntries: ["/C:/docs/article.txt"],
      sharedEntries: ["*.txt"],
    });
  });

  test("returns nothing when no entry matches", () => {
    expect(planBlacklistRemoval("a.com", "https://b.com/")).toEqual({
      siteEntries: [],
      sharedEntries: [],
    });
    expect(planBlacklistRemoval(undefined, "https://b.com/")).toEqual({
      siteEntries: [],
      sharedEntries: [],
    });
  });
});
