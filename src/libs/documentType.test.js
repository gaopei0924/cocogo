import { isPdfContentType, isTranslatableContentType } from "./documentType";

describe("isTranslatableContentType", () => {
  test.each([
    "text/html",
    "TEXT/HTML",
    "text/plain",
    "text/xml",
    "application/xhtml+xml",
    "application/pdf",
  ])("lets the content script run on %s", (type) => {
    expect(isTranslatableContentType(type)).toBe(true);
  });

  test.each([
    "application/json",
    "application/xml",
    "image/png",
    "image/svg+xml",
    "video/mp4",
    "audio/mpeg",
    "",
    undefined,
    null,
  ])("skips %p", (type) => {
    expect(isTranslatableContentType(type)).toBe(false);
  });
});

describe("isPdfContentType", () => {
  test("recognises PDF documents in any case", () => {
    expect(isPdfContentType("application/pdf")).toBe(true);
    expect(isPdfContentType("Application/PDF")).toBe(true);
  });

  test("is false for everything else", () => {
    expect(isPdfContentType("text/html")).toBe(false);
    expect(isPdfContentType(undefined)).toBe(false);
  });
});
