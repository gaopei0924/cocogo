/**
 * 品牌圖示的光柵器（gen-icons.mjs 用它把 config/brandMark.json 的鸚鵡畫成 PNG／ICO）。
 * 最後一組測試確認 public/ 裡的圖示和產生器的輸出一模一樣：改了標記卻忘了重跑
 * `node src/scripts/gen-icons.mjs public`，工具列、擴充功能頁和介面裡的標誌就會對不上。
 */
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const {
  parsePath,
  circlePolygon,
  hexToRgb,
  rasterize,
  viewForFill,
  drawBrandMark,
  brandIconFiles,
  buildBrandIconFile,
  encodePNG,
  encodeICO,
} = require("./iconRaster");
const BRAND_MARK = require("../config/brandMark.json");

const PUBLIC_DIR = path.join(__dirname, "../../public");

const pixel = (rgba, size, x, y) => {
  const o = (y * size + x) * 4;
  return [rgba[o], rgba[o + 1], rgba[o + 2], rgba[o + 3]];
};

describe("parsePath", () => {
  test("直線組成的封閉路徑", () => {
    expect(parsePath("M0 0L10 0L10 10L0 10Z")).toEqual([
      [
        [0, 0],
        [10, 0],
        [10, 10],
        [0, 10],
      ],
    ]);
  });

  test("M 後面連續的座標當成 L", () => {
    expect(parsePath("M0 0 10 0 10 10Z")[0]).toHaveLength(3);
  });

  test("三次貝茲曲線切成折線，終點落在指定的點", () => {
    const [polygon] = parsePath("M0 0C0 10 10 10 10 0Z");
    expect(polygon.length).toBeGreaterThan(10);
    expect(polygon[polygon.length - 1]).toEqual([10, 0]);
    // 曲線往上拱到 y=7.5
    expect(Math.max(...polygon.map(([, y]) => y))).toBeCloseTo(7.5, 1);
  });

  test("兩個子路徑分開", () => {
    expect(parsePath("M0 0L1 0L1 1ZM5 5L6 5L6 6Z")).toHaveLength(2);
  });

  test.each(["M0 0H10V10Z", "M0 0l10 0l0 10z", "M0 0Q5 5 10 0Z", "L0 0"])(
    "不支援的寫法直接丟錯，不會默默畫錯：%s",
    (d) => {
      expect(() => parsePath(d)).toThrow();
    }
  );

  test("品牌標記的四個形狀都解析得出來", () => {
    for (const key of ["head", "face", "beak"]) {
      expect(parsePath(BRAND_MARK[key]).length).toBeGreaterThan(0);
    }
  });
});

describe("rasterize", () => {
  const square = parsePath("M0 0L10 0L10 10L0 10Z");

  test("完全蓋住的像素不透明，顏色正確", () => {
    const rgba = rasterize({
      size: 4,
      view: { x: 0, y: 0, side: 10 },
      layers: [{ polygons: square, color: [8, 145, 178] }],
    });
    expect(pixel(rgba, 4, 1, 1)).toEqual([8, 145, 178, 255]);
  });

  test("沒有蓋到的地方透明", () => {
    const rgba = rasterize({
      size: 4,
      view: { x: -10, y: 0, side: 20 },
      layers: [{ polygons: square, color: [255, 0, 0] }],
    });
    expect(pixel(rgba, 4, 0, 0)[3]).toBe(0);
    expect(pixel(rgba, 4, 3, 0)[3]).toBe(255);
  });

  test("邊緣只蓋到一部分的像素是半透明（抗鋸齒）", () => {
    // 取景 x、y 各從 -2、-3 開始，每個像素 4 個單位寬：
    // 正方形左緣 x=0 落在第 0 欄（-2～2）的正中間，蓋到一半；上緣 y=0 只蓋到第 0 列（-3～1）的四分之一；
    // 右緣 x=10 剛好落在第 2、3 欄的分界，第 2 欄全蓋、第 3 欄沒蓋
    const rgba = rasterize({
      size: 4,
      view: { x: -2, y: -3, side: 16 },
      layers: [{ polygons: square, color: [0, 0, 0] }],
    });
    expect(pixel(rgba, 4, 0, 1)[3]).toBe(128);
    expect(pixel(rgba, 4, 1, 0)[3]).toBe(64);
    expect(pixel(rgba, 4, 2, 1)[3]).toBe(255);
    expect(pixel(rgba, 4, 3, 1)[3]).toBe(0);
  });

  test("後面的圖層蓋在前面的上面", () => {
    const rgba = rasterize({
      size: 2,
      view: { x: 0, y: 0, side: 10 },
      layers: [
        { polygons: square, color: [255, 0, 0] },
        { polygons: parsePath("M0 0L5 0L5 5L0 5Z"), color: [0, 0, 255] },
      ],
    });
    expect(pixel(rgba, 2, 0, 0)).toEqual([0, 0, 255, 255]);
    expect(pixel(rgba, 2, 1, 1)).toEqual([255, 0, 0, 255]);
  });

  test("圓形", () => {
    const rgba = rasterize({
      size: 8,
      view: { x: 0, y: 0, side: 8 },
      layers: [{ polygons: circlePolygon(4, 4, 3), color: [1, 2, 3] }],
    });
    expect(pixel(rgba, 8, 4, 4)[3]).toBe(255);
    expect(pixel(rgba, 8, 0, 0)[3]).toBe(0);
  });
});

describe("viewForFill", () => {
  test("較長的一邊佔指定比例，標記置中", () => {
    const view = viewForFill({ x: 100, y: 200, width: 80, height: 40 }, 0.8);
    expect(view.side).toBeCloseTo(100);
    expect(view.x).toBeCloseTo(90);
    expect(view.y).toBeCloseTo(170);
  });
});

describe("drawBrandMark", () => {
  const colorsOf = (rgba) => {
    const seen = new Set();
    for (let i = 0; i < rgba.length; i += 4) {
      if (rgba[i + 3] === 255)
        seen.add(`${rgba[i]},${rgba[i + 1]},${rgba[i + 2]}`);
    }
    return seen;
  };

  test("翻譯中是彩色：青藍的頭、白臉、橘色的嘴都畫得出來", () => {
    const seen = colorsOf(
      drawBrandMark(BRAND_MARK, { size: 48, state: "active", fill: 0.96 })
    );
    for (const hex of Object.values(BRAND_MARK.colors.active)) {
      expect(seen.has(hexToRgb(hex).join(","))).toBe(true);
    }
  });

  test("停用是灰色，沒有品牌色", () => {
    const seen = colorsOf(
      drawBrandMark(BRAND_MARK, { size: 48, state: "idle", fill: 0.96 })
    );
    expect(seen.has(hexToRgb(BRAND_MARK.colors.active.head).join(","))).toBe(
      false
    );
    expect(seen.has(hexToRgb(BRAND_MARK.colors.idle.head).join(","))).toBe(
      true
    );
  });

  test("商店圖示：鸚鵡只在中央 96x96，四周 16px 透明", () => {
    const rgba = drawBrandMark(BRAND_MARK, {
      size: 128,
      state: "active",
      fill: 96 / 128,
    });
    let outside = 0;
    let inside = 0;
    for (let y = 0; y < 128; y++) {
      for (let x = 0; x < 128; x++) {
        const alpha = pixel(rgba, 128, x, y)[3];
        if (x < 16 || x >= 112 || y < 16 || y >= 112) outside += alpha;
        else inside += alpha;
      }
    }
    expect(outside).toBe(0);
    expect(inside).toBeGreaterThan(0);
  });

  test("沒有這個狀態就丟錯", () => {
    expect(() =>
      drawBrandMark(BRAND_MARK, { size: 16, state: "busy", fill: 1 })
    ).toThrow();
  });
});

describe("encodePNG / encodeICO", () => {
  test("PNG 的簽章、尺寸與像素都對", () => {
    const rgba = Buffer.from([
      1, 2, 3, 255, 4, 5, 6, 0, 7, 8, 9, 128, 0, 0, 0, 0,
    ]);
    const png = encodePNG(rgba, 2);
    expect(png.subarray(0, 8)).toEqual(
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    );
    expect(png.readUInt32BE(16)).toBe(2);
    expect(png.readUInt32BE(20)).toBe(2);
    const idatLength = png.readUInt32BE(33);
    const raw = zlib.inflateSync(png.subarray(41, 41 + idatLength));
    expect([...raw]).toEqual([
      0, 1, 2, 3, 255, 4, 5, 6, 0, 0, 7, 8, 9, 128, 0, 0, 0, 0,
    ]);
  });

  test("ICO 標頭的張數、尺寸與偏移", () => {
    const pngs = [16, 32].map((size) => ({
      size,
      png: Buffer.alloc(10 + size),
    }));
    const ico = encodeICO(pngs);
    expect(ico.readUInt16LE(2)).toBe(1);
    expect(ico.readUInt16LE(4)).toBe(2);
    expect(ico[6]).toBe(16);
    expect(ico[22]).toBe(32);
    expect(ico.readUInt32LE(6 + 8)).toBe(26);
    expect(ico.readUInt32LE(6 + 12)).toBe(6 + 32);
    expect(ico.readUInt32LE(22 + 12)).toBe(6 + 32 + 26);
  });
});

describe("public/ 的圖示和 brandMark.json 一致", () => {
  test.each(brandIconFiles().map((file) => [file.path, file]))(
    "%s 和產生器的輸出一模一樣（不一致就重跑 node src/scripts/gen-icons.mjs public）",
    (filePath, file) => {
      const committed = fs.readFileSync(path.join(PUBLIC_DIR, filePath));
      expect(committed.equals(buildBrandIconFile(BRAND_MARK, file))).toBe(true);
    }
  );

  test("manifest 用到的圖示都在清單裡", () => {
    const listed = new Set(brandIconFiles().map((file) => file.path));
    for (const name of [
      "manifest.json",
      "manifest.firefox.json",
      "manifest.thunderbird.json",
    ]) {
      const manifest = JSON.parse(
        fs.readFileSync(path.join(PUBLIC_DIR, name), "utf8")
      );
      const action = manifest.action || manifest.browser_action;
      for (const icon of [
        ...Object.values(manifest.icons),
        ...Object.values(action.default_icon),
      ]) {
        expect(listed.has(icon)).toBe(true);
      }
    }
  });

  test("擴充功能頁與商店用彩色圖示，工具列預設是停用的灰色", () => {
    const manifest = JSON.parse(
      fs.readFileSync(path.join(PUBLIC_DIR, "manifest.json"), "utf8")
    );
    expect(manifest.icons["128"]).toBe("images/logo128_store.png");
    expect(manifest.icons["16"]).toBe("images/logo16_active.png");
    expect(manifest.action.default_icon["16"]).toBe("images/logo16.png");
  });
});
