/**
 * 同步設定分享字串：以分享密碼加密（PBKDF2-SHA-256 + AES-GCM），並相容舊版 base64 格式。
 *
 * jsdom 沒有 WebCrypto 與 TextEncoder，這裡只在測試中換上 Node 的實作
 * （做法同 syncCrypto.test.js）。
 */
const { webcrypto } = require("crypto");
const { TextDecoder, TextEncoder } = require("util");

const {
  SHARE_FORMAT_ENCRYPTED,
  SHARE_FORMAT_LEGACY,
  SHARE_PASSPHRASE_MIN_LENGTH,
  SHARE_STRING_PREFIX,
  ShareStringError,
  decodeShareString,
  detectShareStringFormat,
  encodeShareString,
  normalizeSharePassphrase,
} = require("./shareString");

const CONFIG = {
  syncType: "WebDAV",
  syncUrl: "https://dav.example.com/remote.php/dav/files/me/",
  syncUser: "me",
  syncKey: "webdav-password-SECRET",
  syncEncryptKey: "encrypt-pass-SECRET",
};
const PASSPHRASE = "correct horse battery";

const originals = {};
const defineGlobal = (name, value) => {
  originals[name] = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { value, configurable: true });
};

beforeAll(() => {
  defineGlobal("crypto", webcrypto);
  defineGlobal("TextEncoder", TextEncoder);
  defineGlobal("TextDecoder", TextDecoder);
});

afterAll(() => {
  Object.entries(originals).forEach(([name, descriptor]) => {
    if (descriptor) {
      Object.defineProperty(globalThis, name, descriptor);
    } else {
      delete globalThis[name];
    }
  });
});

afterEach(() => {
  jest.restoreAllMocks();
});

// base64url 酬載 → 位元組
const payloadBytes = (shareString) => {
  const base64 = shareString
    .slice(SHARE_STRING_PREFIX.length)
    .replace(/-/g, "+")
    .replace(/_/g, "/");
  return Uint8Array.from(Buffer.from(base64, "base64"));
};

const legacyShareString = (config) =>
  `cg_${Buffer.from(JSON.stringify(config), "binary").toString("base64")}`;

// 把某個位置的 base64url 字元換成另一個合法字元
const flipCharAt = (text, index) => {
  const replacement = text[index] === "A" ? "B" : "A";
  return text.slice(0, index) + replacement + text.slice(index + 1);
};

const expectCode = async (promise, code) => {
  await expect(promise).rejects.toBeInstanceOf(ShareStringError);
  await expect(promise).rejects.toMatchObject({ code });
};

describe("share string encryption", () => {
  test("round-trips with the same passphrase", async () => {
    const shareString = await encodeShareString(CONFIG, PASSPHRASE);

    expect(shareString.startsWith(SHARE_STRING_PREFIX)).toBe(true);
    expect(detectShareStringFormat(shareString)).toBe(SHARE_FORMAT_ENCRYPTED);
    await expect(decodeShareString(shareString, PASSPHRASE)).resolves.toEqual({
      config: CONFIG,
      format: SHARE_FORMAT_ENCRYPTED,
    });
  });

  test("the versioned prefix differs from the legacy cg_ prefix", () => {
    expect(SHARE_STRING_PREFIX).not.toBe("cg_");
    expect(SHARE_STRING_PREFIX.startsWith("cg_")).toBe(false);
  });

  test("does not contain the secrets in readable or base64 form", async () => {
    const shareString = await encodeShareString(CONFIG, PASSPHRASE);
    const decoded = Buffer.from(payloadBytes(shareString)).toString("latin1");

    expect(shareString).not.toMatch(/SECRET/);
    expect(decoded).not.toMatch(/SECRET|dav\.example/);
  });

  test("uses PBKDF2-SHA-256 with >= 310000 iterations, a 16-byte salt and a 12-byte IV", async () => {
    const deriveKey = jest.spyOn(globalThis.crypto.subtle, "deriveKey");
    const encrypt = jest.spyOn(globalThis.crypto.subtle, "encrypt");

    const shareString = await encodeShareString(CONFIG, PASSPHRASE);

    const [kdfParams] = deriveKey.mock.calls[0];
    expect(kdfParams.name).toBe("PBKDF2");
    expect(kdfParams.hash).toBe("SHA-256");
    expect(kdfParams.iterations).toBeGreaterThanOrEqual(310000);
    expect(kdfParams.salt.length).toBe(16);

    const [aesParams] = encrypt.mock.calls[0];
    expect(aesParams.name).toBe("AES-GCM");
    expect(aesParams.iv.length).toBe(12);

    const plaintextLength = new TextEncoder().encode(
      JSON.stringify(CONFIG)
    ).length;
    // salt(16) + iv(12) + 密文 + GCM 驗證標籤(16)
    expect(payloadBytes(shareString).length).toBe(
      16 + 12 + plaintextLength + 16
    );
    expect(Array.from(payloadBytes(shareString).slice(0, 16))).toEqual(
      Array.from(kdfParams.salt)
    );
  });

  test("uses a fresh salt and IV every time", async () => {
    const first = await encodeShareString(CONFIG, PASSPHRASE);
    const second = await encodeShareString(CONFIG, PASSPHRASE);

    expect(first).not.toBe(second);
    expect(payloadBytes(first).slice(0, 28)).not.toEqual(
      payloadBytes(second).slice(0, 28)
    );
  });

  test("a wrong passphrase is rejected", async () => {
    const shareString = await encodeShareString(CONFIG, PASSPHRASE);

    await expectCode(
      decodeShareString(shareString, "wrong passphrase!"),
      "decrypt_failed"
    );
  });

  test("tampering with the salt, IV or ciphertext is detected", async () => {
    const shareString = await encodeShareString(CONFIG, PASSPHRASE);
    const start = SHARE_STRING_PREFIX.length;
    // 酬載第 0 個字元落在 salt，第 25 個在 IV，倒數第 3 個在 GCM 驗證標籤
    // （最後一個字元可能只含未使用的填充位元，改了也解碼出相同位元組，所以不選它）
    const positions = [start, start + 25, shareString.length - 3];

    for (const index of positions) {
      await expectCode(
        decodeShareString(flipCharAt(shareString, index), PASSPHRASE),
        "decrypt_failed"
      );
    }
  });

  test("truncated strings are rejected", async () => {
    const shareString = await encodeShareString(CONFIG, PASSPHRASE);

    // 去掉 12 個字元（4 的倍數）仍是合法的 base64url，只是少了 9 個位元組
    await expectCode(
      decodeShareString(shareString.slice(0, -12), PASSPHRASE),
      "decrypt_failed"
    );
    await expectCode(
      decodeShareString(shareString.slice(0, 20), PASSPHRASE),
      "invalid"
    );
  });

  test("relabelling an encrypted string as legacy does not decode", async () => {
    const shareString = await encodeShareString(CONFIG, PASSPHRASE);
    const relabelled = `cg_${shareString.slice(SHARE_STRING_PREFIX.length)}`;

    await expectCode(decodeShareString(relabelled), "invalid");
  });

  test("tolerates surrounding whitespace and line breaks added by chat apps", async () => {
    const shareString = await encodeShareString(CONFIG, PASSPHRASE);
    const wrapped = `  ${shareString.slice(0, 40)}\n${shareString.slice(40)}\n`;

    await expect(decodeShareString(wrapped, PASSPHRASE)).resolves.toMatchObject(
      { config: CONFIG }
    );
  });

  // 分享字串會在不同裝置之間傳遞：同一組密碼在不同平台或輸入法可能以 NFC（組合字元）或
  // NFD（基底字元＋附加符號）送出，中文輸入法也常切換全形／半形。兩種寫法要能互相解開。
  test("an NFC and an NFD spelling of the same passphrase decrypt each other", async () => {
    const nfc = "café crème brûlée".normalize("NFC");
    const nfd = nfc.normalize("NFD");
    expect(nfd).not.toBe(nfc);

    const fromNfc = await encodeShareString(CONFIG, nfc);
    const fromNfd = await encodeShareString(CONFIG, nfd);

    await expect(decodeShareString(fromNfc, nfd)).resolves.toMatchObject({
      config: CONFIG,
    });
    await expect(decodeShareString(fromNfd, nfc)).resolves.toMatchObject({
      config: CONFIG,
    });
  });

  test("full-width and half-width forms of a passphrase are the same", async () => {
    const shareString = await encodeShareString(
      CONFIG,
      "ｓｈａｒｅ　ｐａｓｓ１２３"
    );

    await expect(
      decodeShareString(shareString, "share pass123")
    ).resolves.toMatchObject({ config: CONFIG });
  });

  test("normalizeSharePassphrase applies NFKC and tolerates non-strings", () => {
    expect(normalizeSharePassphrase("cafe\u0301")).toBe("caf\u00e9");
    expect(normalizeSharePassphrase("ＡＢＣ１２３")).toBe("ABC123");
    expect(normalizeSharePassphrase(undefined)).toBe("");
    expect(normalizeSharePassphrase(42)).toBe("");
  });

  test("the minimum length is counted after normalization", async () => {
    // "ﬃ"（U+FB03）正規化後是 "ffi" 三個字元：6 個 → 18 個字元，可以通過
    await expect(
      encodeShareString(CONFIG, "\ufb03".repeat(6))
    ).resolves.toMatch(/^cg2_/);
  });

  test("refuses a passphrase shorter than the minimum", async () => {
    expect(SHARE_PASSPHRASE_MIN_LENGTH).toBeGreaterThanOrEqual(8);
    await expectCode(
      encodeShareString(CONFIG, "x".repeat(SHARE_PASSPHRASE_MIN_LENGTH - 1)),
      "passphrase_too_short"
    );
  });

  test("reports a missing WebCrypto instead of failing obscurely", async () => {
    Object.defineProperty(globalThis, "crypto", {
      value: undefined,
      configurable: true,
    });
    try {
      await expectCode(
        encodeShareString(CONFIG, PASSPHRASE),
        "crypto_unavailable"
      );
    } finally {
      Object.defineProperty(globalThis, "crypto", {
        value: webcrypto,
        configurable: true,
      });
    }
  });
});

describe("legacy (unencrypted) share strings", () => {
  test("still decode, flagged as legacy, without a passphrase", async () => {
    await expect(decodeShareString(legacyShareString(CONFIG))).resolves.toEqual(
      {
        config: CONFIG,
        format: SHARE_FORMAT_LEGACY,
      }
    );
    expect(detectShareStringFormat(legacyShareString(CONFIG))).toBe(
      SHARE_FORMAT_LEGACY
    );
  });

  test("an invalid sync type is rejected", async () => {
    await expectCode(
      decodeShareString(legacyShareString({ ...CONFIG, syncType: "FTP" })),
      "invalid"
    );
  });

  test("garbage after the prefix is rejected", async () => {
    await expectCode(decodeShareString("cg_%%%not-base64%%%"), "invalid");
    await expectCode(
      decodeShareString(`cg_${Buffer.from("not json").toString("base64")}`),
      "invalid"
    );
  });
});

describe("share config validation", () => {
  test("only the sync connection fields are kept", async () => {
    const legacy = legacyShareString({
      ...CONFIG,
      syncMeta: { evil: true },
      transApis: [{ key: "x" }],
    });

    const { config } = await decodeShareString(legacy);

    expect(config).toEqual(CONFIG);
  });

  test("a non-http sync URL is rejected", async () => {
    for (const syncUrl of ["", "javascript:alert(1)", "file:///etc/passwd"]) {
      await expectCode(
        decodeShareString(legacyShareString({ ...CONFIG, syncUrl })),
        "invalid"
      );
    }
  });

  test("GitHub Gist does not need a sync URL", async () => {
    const gist = {
      syncType: "GitHub Gist",
      syncUrl: "",
      syncUser: "",
      syncKey: "github_pat_SECRET",
      syncEncryptKey: "encrypt-pass-SECRET",
    };
    const shareString = await encodeShareString(gist, PASSPHRASE);

    await expect(
      decodeShareString(shareString, PASSPHRASE)
    ).resolves.toMatchObject({ config: gist });
  });

  test("non-string fields are rejected", async () => {
    await expectCode(
      decodeShareString(legacyShareString({ ...CONFIG, syncKey: { a: 1 } })),
      "invalid"
    );
  });

  test("encoding refuses an invalid config", async () => {
    await expectCode(
      encodeShareString({ ...CONFIG, syncType: "nope" }, PASSPHRASE),
      "invalid"
    );
  });
});

describe("detectShareStringFormat", () => {
  test("recognises both prefixes and nothing else", () => {
    expect(detectShareStringFormat(`  ${SHARE_STRING_PREFIX}abc`)).toBe(
      SHARE_FORMAT_ENCRYPTED
    );
    expect(detectShareStringFormat("cg_abc")).toBe(SHARE_FORMAT_LEGACY);
    expect(detectShareStringFormat("hello")).toBeNull();
    expect(detectShareStringFormat("")).toBeNull();
    expect(detectShareStringFormat(null)).toBeNull();
  });

  test("decoding an unknown string is rejected as invalid", async () => {
    await expectCode(decodeShareString("hello", PASSPHRASE), "invalid");
  });
});
