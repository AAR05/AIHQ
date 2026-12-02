/**
 * Shared icon drawing + encoders.
 *
 * The mark is described in a unit square (0..1) and sampled with supersampling,
 * so the same code produces the app icon, the phone home-screen icons and the
 * Windows Store tiles at any size — no image dependencies.
 */
import zlib from 'node:zlib';

const INDIGO = [124, 140, 255];
const MINT = [78, 225, 176];
const MARK = [10, 13, 20];

function sdRoundRect(x, y, cx, cy, hw, hh, r) {
  const qx = Math.abs(x - cx) - hw + r;
  const qy = Math.abs(y - cy) - hh + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

/** One sample of the unit-square mark → [r, g, b, a] with a in 0..1. */
export function sampleMark(x, y) {
  if (sdRoundRect(x, y, 0.5, 0.5, 0.5, 0.5, 0.235) > 0) return [0, 0, 0, 0];
  const t = Math.min(1, Math.max(0, (x * 0.35 + y * 0.65 - 0.05) / 0.9));
  const bg = [
    INDIGO[0] + (MINT[0] - INDIGO[0]) * t,
    INDIGO[1] + (MINT[1] - INDIGO[1]) * t,
    INDIGO[2] + (MINT[2] - INDIGO[2]) * t,
  ];
  const vertical = sdRoundRect(x, y, 0.5, 0.5, 0.078, 0.295, 0.078);
  const horizontal = sdRoundRect(x, y, 0.5, 0.5, 0.295, 0.078, 0.078);
  if (Math.min(vertical, horizontal) <= 0) return [...MARK, 1];
  return [bg[0], bg[1], bg[2], 1];
}

/**
 * Draw the mark into a width×height RGBA buffer.
 *
 * `scale` is the fraction of the shorter side the mark occupies; the rest stays
 * transparent, or is filled with `background` ([r, g, b]) when one is given.
 */
export function renderCanvas(width, height, { scale = 1, samples = 4, background = null } = {}) {
  const side = Math.min(width, height) * scale;
  const originX = (width - side) / 2;
  const originY = (height - side) / 2;
  const pixels = Buffer.alloc(width * height * 4);
  const grid = samples * samples;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = (y * width + x) * 4;
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sy = 0; sy < samples; sy += 1) {
        for (let sx = 0; sx < samples; sx += 1) {
          const u = (x + (sx + 0.5) / samples - originX) / side;
          const v = (y + (sy + 0.5) / samples - originY) / side;
          if (u < 0 || u > 1 || v < 0 || v > 1) continue;
          const [cr, cg, cb, ca] = sampleMark(u, v);
          r += cr * ca;
          g += cg * ca;
          b += cb * ca;
          a += ca;
        }
      }
      if (a > 0) {
        pixels[index] = Math.round(r / a);
        pixels[index + 1] = Math.round(g / a);
        pixels[index + 2] = Math.round(b / a);
      }
      pixels[index + 3] = Math.round((a / grid) * 255);
      if (background && pixels[index + 3] < 255) {
        // Composite the mark over a solid ground (splash screens, promo art).
        const alpha = pixels[index + 3] / 255;
        pixels[index] = Math.round(pixels[index] * alpha + background[0] * (1 - alpha));
        pixels[index + 1] = Math.round(pixels[index + 1] * alpha + background[1] * (1 - alpha));
        pixels[index + 2] = Math.round(pixels[index + 2] * alpha + background[2] * (1 - alpha));
        pixels[index + 3] = 255;
      }
    }
  }
  return pixels;
}

/** Square icon with no padding — the app icon as it appears in a window. */
export function renderSquare(size, samples = 4) {
  return renderCanvas(size, size, { samples });
}

/* --- minimal PNG encoder --- */

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buffer) {
  let crc = -1;
  for (let i = 0; i < buffer.length; i += 1) crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ -1) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typeAndData = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typeAndData), 0);
  return Buffer.concat([length, typeAndData, crc]);
}

export function toPng(width, height, rgba) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 6; // RGBA
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0; // filter: none
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, y * stride + stride);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

export function toIco(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2); // icon
  header.writeUInt16LE(images.length, 4);
  const entries = [];
  let offset = 6 + images.length * 16;
  for (const { size, png } of images) {
    const entry = Buffer.alloc(16);
    entry[0] = size >= 256 ? 0 : size;
    entry[1] = size >= 256 ? 0 : size;
    entry[2] = 0;
    entry[3] = 0;
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(png.length, 8);
    entry.writeUInt32LE(offset, 12);
    offset += png.length;
    entries.push(entry);
  }
  return Buffer.concat([header, ...entries, ...images.map((image) => image.png)]);
}
