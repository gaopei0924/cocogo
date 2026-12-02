// 把品牌標記（config/brandMark.json 的 SVG 路徑）畫成 PNG／ICO 的最小向量光柵器。零依賴，只用 Node 內建的 zlib。
// 用 CommonJS 寫，讓 zx 腳本（scripts/gen-icons.mjs）與 Jest 測試都能直接載入。
//
// 只支援品牌標記用得到的 SVG 子集：絕對座標的 M、L、C、Z 與圓形。遇到其他指令直接丟錯，
// 不會默默畫錯（換標記時若用了 H、V、Q、A 或相對座標，要先在這裡補上）。
// 填色規則是 nonzero（SVG 預設）。抗鋸齒用超取樣：每個像素取 ss x ss 個點，
// 每個點看「最上面一層蓋到它的形狀」是什麼顏色，再平均成像素（和舊版的方塊產生器相同做法）。
const { deflateSync } = require("zlib");

// 每段三次貝茲曲線切成幾條直線；192px 以內的圖示 32 段就看不出折角
const CURVE_SEGMENTS = 32;
const CIRCLE_SEGMENTS = 96;

/**
 * 解析 SVG 路徑，把曲線切成折線。
 * @param {string} d 只含絕對座標 M、L、C、Z 的路徑
 * @returns {Array<Array<[number, number]>>} 每個子路徑的頂點（封閉，最後一點不重複第一點）
 */
function parsePath(d) {
  const tokens = String(d).match(/[A-Za-z]|-?\d*\.?\d+(?:e[-+]?\d+)?/g) || [];
  const polygons = [];
  let current = null;
  let x = 0;
  let y = 0;
  let command = null;
  let i = 0;
  const next = () => {
    const value = Number(tokens[i++]);
    if (!Number.isFinite(value)) throw new Error(`路徑的數字不完整：${d}`);
    return value;
  };
  const close = () => {
    if (current && current.length > 2) polygons.push(current);
    current = null;
  };

  while (i < tokens.length) {
    if (/^[A-Za-z]$/.test(tokens[i])) {
      command = tokens[i++];
      if (!"MLCZ".includes(command)) {
        throw new Error(
          `不支援的路徑指令「${command}」，只支援絕對座標的 M、L、C、Z`
        );
      }
      if (command === "Z") {
        close();
        continue;
      }
    }
    if (command === "M") {
      close();
      x = next();
      y = next();
      current = [[x, y]];
      command = "L"; // M 後面接著的座標視為 L
    } else if (command === "L") {
      x = next();
      y = next();
      current.push([x, y]);
    } else if (command === "C") {
      const [x1, y1, x2, y2, x3, y3] = [
        next(),
        next(),
        next(),
        next(),
        next(),
        next(),
      ];
      for (let k = 1; k <= CURVE_SEGMENTS; k++) {
        const t = k / CURVE_SEGMENTS;
        const u = 1 - t;
        current.push([
          u * u * u * x +
            3 * u * u * t * x1 +
            3 * u * t * t * x2 +
            t * t * t * x3,
          u * u * u * y +
            3 * u * u * t * y1 +
            3 * u * t * t * y2 +
            t * t * t * y3,
        ]);
      }
      x = x3;
      y = y3;
    } else {
      throw new Error(`路徑要用 M 開頭：${d}`);
    }
  }
  close();
  return polygons;
}

/** 圓形轉成多邊形 */
function circlePolygon(cx, cy, r) {
  const points = [];
  for (let k = 0; k < CIRCLE_SEGMENTS; k++) {
    const angle = (k / CIRCLE_SEGMENTS) * Math.PI * 2;
    points.push([cx + r * Math.cos(angle), cy + r * Math.sin(angle)]);
  }
  return [points];
}

/** "#RRGGBB" → [r, g, b] */
function hexToRgb(hex) {
  const match = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!match) throw new Error(`顏色要是 #RRGGBB：${hex}`);
  const n = parseInt(match[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/**
 * 把幾層多邊形畫成 RGBA（非預乘），背景透明。
 * @param {Object} options
 * @param {number} options.size 輸出的邊長（像素）
 * @param {{x: number, y: number, side: number}} options.view 要畫的正方形範圍（使用者座標）
 * @param {Array<{polygons: Array<Array<[number, number]>>, color: [number, number, number]}>} options.layers
 *   由下往上的圖層
 * @param {number} [options.ss] 超取樣倍率
 * @returns {Buffer} size x size x 4 的 RGBA
 */
function rasterize({ size, view, layers, ss = 8 }) {
  const S = size * ss;
  const top = new Uint8Array(S * S); // 每個取樣點最上面那一層的編號（從 1 開始，0 是沒有）
  const scale = S / view.side;

  layers.forEach(({ polygons }, index) => {
    const edges = [];
    for (const polygon of polygons) {
      for (let k = 0; k < polygon.length; k++) {
        const [px, py] = polygon[k];
        const [qx, qy] = polygon[(k + 1) % polygon.length];
        if (py !== qy) edges.push([px, py, qx, qy]);
      }
    }
    for (let row = 0; row < S; row++) {
      const uy = view.y + (row + 0.5) / scale;
      const crossings = [];
      for (const [px, py, qx, qy] of edges) {
        // 半開區間，頂點剛好落在掃描線上時不會算兩次
        if ((uy >= py && uy < qy) || (uy >= qy && uy < py)) {
          crossings.push([
            px + ((uy - py) * (qx - px)) / (qy - py),
            qy > py ? 1 : -1,
          ]);
        }
      }
      crossings.sort((a, b) => a[0] - b[0]);
      let winding = 0;
      for (let c = 0; c < crossings.length - 1; c++) {
        winding += crossings[c][1];
        if (winding === 0) continue;
        // 取樣點中心落在 [a, b) 的欄
        const a = (crossings[c][0] - view.x) * scale;
        const b = (crossings[c + 1][0] - view.x) * scale;
        const from = Math.max(0, Math.ceil(a - 0.5));
        const to = Math.min(S, Math.ceil(b - 0.5));
        top.fill(index + 1, row * S + from, row * S + Math.max(from, to));
      }
    }
  });

  const out = Buffer.alloc(size * size * 4);
  const n = ss * ss;
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let covered = 0;
      for (let sy = 0; sy < ss; sy++) {
        const base = (py * ss + sy) * S + px * ss;
        for (let sx = 0; sx < ss; sx++) {
          const layer = top[base + sx];
          if (!layer) continue;
          const [lr, lg, lb] = layers[layer - 1].color;
          r += lr;
          g += lg;
          b += lb;
          covered += 1;
        }
      }
      const o = (py * size + px) * 4;
      if (covered) {
        out[o] = Math.round(r / covered);
        out[o + 1] = Math.round(g / covered);
        out[o + 2] = Math.round(b / covered);
        out[o + 3] = Math.round((covered / n) * 255);
      }
    }
  }
  return out;
}

/**
 * 品牌標記的正方形取景：讓標記較長的一邊佔邊長的 fill 比例，置中。
 * @param {{x: number, y: number, width: number, height: number}} bounds 標記的外框
 * @param {number} fill 0～1
 */
function viewForFill(bounds, fill) {
  const side = Math.max(bounds.width, bounds.height) / fill;
  return {
    x: bounds.x + bounds.width / 2 - side / 2,
    y: bounds.y + bounds.height / 2 - side / 2,
    side,
  };
}

/**
 * 把品牌標記（config/brandMark.json）畫成 RGBA。
 * @param {Object} mark brandMark.json 的內容
 * @param {Object} options
 * @param {number} options.size 邊長（像素）
 * @param {"active"|"idle"} options.state 翻譯中（彩色）或停用（灰色）
 * @param {number} options.fill 標記佔邊長的比例
 */
function drawBrandMark(mark, { size, state, fill }) {
  const colors = mark.colors[state];
  if (!colors) throw new Error(`沒有這個狀態的配色：${state}`);
  return rasterize({
    size,
    view: viewForFill(mark.bounds, fill),
    layers: [
      { polygons: parsePath(mark.head), color: hexToRgb(colors.head) },
      { polygons: parsePath(mark.face), color: hexToRgb(colors.face) },
      {
        polygons: circlePolygon(mark.eye.cx, mark.eye.cy, mark.eye.r),
        color: hexToRgb(colors.eye),
      },
      { polygons: parsePath(mark.beak), color: hexToRgb(colors.beak) },
    ],
  });
}

// 工具列圖示：鸚鵡佔邊長 96%，留一點邊讓抗鋸齒的邊緣不被切掉
const TOOLBAR_FILL = 0.96;
// 擴充功能頁與商店的 128 圖示：商店規格是圖案 96x96、四周各 16px 透明
const STORE_FILL = 96 / 128;

/**
 * gen-icons.mjs 要產生、放在 public/ 底下的所有圖示（路徑相對於 public/）。
 * - images/logoN.png：工具列，停用中（灰色），background.js 的 updateIcon 會切換
 * - images/logoN_active.png：工具列，翻譯中（彩色）；manifest 的 icons 16／32／48 也用它
 * - images/logo128_store.png：manifest 的 icons 128，擴充功能頁與商店圖示
 * - favicon.ico：設定頁與 Popup 的分頁圖示（彩色，內含 16／32／48）
 * @returns {Array<{path: string, state: "active"|"idle", fill: number, size?: number, icoSizes?: number[]}>}
 */
function brandIconFiles() {
  const files = [];
  for (const size of [16, 32, 48, 128, 192]) {
    files.push({
      path: `images/logo${size}.png`,
      size,
      state: "idle",
      fill: TOOLBAR_FILL,
    });
    files.push({
      path: `images/logo${size}_active.png`,
      size,
      state: "active",
      fill: TOOLBAR_FILL,
    });
  }
  files.push({
    path: "images/logo128_store.png",
    size: 128,
    state: "active",
    fill: STORE_FILL,
  });
  files.push({
    path: "favicon.ico",
    icoSizes: [16, 32, 48],
    state: "active",
    fill: TOOLBAR_FILL,
  });
  return files;
}

/** 產生 brandIconFiles() 其中一個檔案的內容 */
function buildBrandIconFile(mark, { size, icoSizes, state, fill }) {
  const png = (s) =>
    encodePNG(drawBrandMark(mark, { size: s, state, fill }), s);
  if (icoSizes)
    return encodeICO(icoSizes.map((s) => ({ size: s, png: png(s) })));
  return png(size);
}

// ---- 最小 PNG 編碼器 ----
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

const crc32 = (buf) => {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++)
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
};

/** RGBA → PNG */
function encodePNG(rgba, size) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  // 10-12: compression / filter / interlace = 0

  // 每條掃描線前加 filter byte 0
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** ICO 容器（內嵌 PNG，Vista 以後支援） */
function encodeICO(entries) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(entries.length, 4);

  const dir = Buffer.alloc(16 * entries.length);
  let offset = 6 + dir.length;
  entries.forEach((e, i) => {
    const o = i * 16;
    dir[o] = e.size >= 256 ? 0 : e.size;
    dir[o + 1] = e.size >= 256 ? 0 : e.size;
    dir[o + 2] = 0; // palette
    dir[o + 3] = 0; // reserved
    dir.writeUInt16LE(1, o + 4); // color planes
    dir.writeUInt16LE(32, o + 6); // bpp
    dir.writeUInt32LE(e.png.length, o + 8);
    dir.writeUInt32LE(offset, o + 12);
    offset += e.png.length;
  });

  return Buffer.concat([header, dir, ...entries.map((e) => e.png)]);
}

module.exports = {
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
};
