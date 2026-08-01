/**
 * Cocogo 圖示產生器 — 零依賴（只用 Node 內建 zlib）。
 *
 * 設計：圓角方塊底 + 兩條橫線（上長下短）。
 *   兩條線 = 原文一行、譯文一行，呼應「雙語對照閱讀」。
 *   形狀極簡，16px 仍可辨識。
 *
 * 兩種狀態（對應 background.js 的 updateIcon）：
 *   logoN.png         停用中 — 石板灰，低調但仍可見
 *   logoN_active.png  翻譯中 — 品牌青藍漸層（與 hooks/Theme.js 同色票）
 */
import { deflateSync } from "node:zlib";
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const OUT = process.argv[2];
if (!OUT) {
  console.error("用法: node gen-icons.mjs <輸出目錄>");
  process.exit(1);
}
mkdirSync(OUT, { recursive: true });

const SIZES = [16, 32, 48, 128, 192];
const SS = 4; // 超取樣倍率（抗鋸齒）

// 色票與 hooks/Theme.js 一致
const PALETTE = {
  active: { top: [0x06, 0xb6, 0xd4], bottom: [0x02, 0x84, 0xc7] }, // cyan-500 → sky-600
  idle: { top: [0x94, 0xa3, 0xb8], bottom: [0x64, 0x74, 0x8b] }, // slate-400 → slate-500
};

/** 點是否落在圓角矩形內（角落用圓形距離判定） */
const inRoundRect = (x, y, x0, y0, x1, y1, r) => {
  const cx = Math.min(Math.max(x, x0 + r), x1 - r);
  const cy = Math.min(Math.max(y, y0 + r), y1 - r);
  const dx = x - cx;
  const dy = y - cy;
  return dx * dx + dy * dy <= r * r;
};

/** 以超取樣渲染單一尺寸，回傳 RGBA buffer */
function render(size, palette) {
  const S = size * SS;
  const acc = new Float64Array(size * size * 4);

  // 幾何（相對於邊長的比例）
  const pad = 0.045 * S; // 圖示邊界留白，避免貼齊工具列邊緣
  const x0 = pad;
  const y0 = pad;
  const x1 = S - pad;
  const y1 = S - pad;
  const radius = 0.235 * S; // 圓角

  const barH = 0.108 * S;
  const barR = barH / 2;
  const barX0 = 0.245 * S;
  const barTopY = 0.335 * S; // 上線（原文）
  const barBotY = 0.565 * S; // 下線（譯文）
  const barTopX1 = 0.775 * S; // 上線較長
  const barBotX1 = 0.605 * S; // 下線較短

  for (let py = 0; py < S; py++) {
    for (let px = 0; px < S; px++) {
      const x = px + 0.5;
      const y = py + 0.5;

      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;

      if (inRoundRect(x, y, x0, y0, x1, y1, radius)) {
        // 垂直線性漸層
        const t = Math.min(Math.max((y - y0) / (y1 - y0), 0), 1);
        r = palette.top[0] + (palette.bottom[0] - palette.top[0]) * t;
        g = palette.top[1] + (palette.bottom[1] - palette.top[1]) * t;
        b = palette.top[2] + (palette.bottom[2] - palette.top[2]) * t;
        a = 255;

        // 兩條橫線：白色覆蓋。下線半透明，讓「譯文」在視覺上次於原文。
        const onTop = inRoundRect(
          x,
          y,
          barX0,
          barTopY,
          barTopX1,
          barTopY + barH,
          barR
        );
        const onBot = inRoundRect(
          x,
          y,
          barX0,
          barBotY,
          barBotX1,
          barBotY + barH,
          barR
        );
        if (onTop || onBot) {
          const alpha = onTop ? 1 : 0.78;
          r = r + (255 - r) * alpha;
          g = g + (255 - g) * alpha;
          b = b + (255 - b) * alpha;
        }
      }

      // box filter 降取樣
      const oi = (Math.floor(py / SS) * size + Math.floor(px / SS)) * 4;
      acc[oi] += r * a;
      acc[oi + 1] += g * a;
      acc[oi + 2] += b * a;
      acc[oi + 3] += a;
    }
  }

  const n = SS * SS;
  const out = Buffer.alloc(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    const aSum = acc[i * 4 + 3];
    const alpha = aSum / n;
    // 還原為非預乘色值
    out[i * 4] = aSum > 0 ? Math.round(acc[i * 4] / aSum) : 0;
    out[i * 4 + 1] = aSum > 0 ? Math.round(acc[i * 4 + 1] / aSum) : 0;
    out[i * 4 + 2] = aSum > 0 ? Math.round(acc[i * 4 + 2] / aSum) : 0;
    out[i * 4 + 3] = Math.round(alpha);
  }
  return out;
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
    dir.writeUInt32BE(0, o + 8);
    dir.writeUInt32LE(e.png.length, o + 8);
    dir.writeUInt32LE(offset, o + 12);
    offset += e.png.length;
  });

  return Buffer.concat([header, dir, ...entries.map((e) => e.png)]);
}

// ---- 產生 ----
const made = [];
for (const size of SIZES) {
  for (const [state, palette] of [
    ["", PALETTE.idle],
    ["_active", PALETTE.active],
  ]) {
    const png = encodePNG(render(size, palette), size);
    const name = `logo${size}${state}.png`;
    writeFileSync(join(OUT, name), png);
    made.push(`${name} (${png.length}B)`);
  }
}

// favicon.ico：用啟用色（設定頁分頁圖示，應為品牌色）
const icoEntries = [16, 32, 48].map((size) => ({
  size,
  png: encodePNG(render(size, PALETTE.active), size),
}));
writeFileSync(join(OUT, "favicon.ico"), encodeICO(icoEntries));
made.push("favicon.ico");

console.log(made.join("\n"));
