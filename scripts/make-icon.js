const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

function insideRoundRect(x, y, x0, y0, x1, y1, r) {
  const cx = Math.max(x0 + r, Math.min(x, x1 - r));
  const cy = Math.max(y0 + r, Math.min(y, y1 - r));
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
}

function crc32(buf) {
  let c = ~0;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (~c) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

function renderPng(size) {
  const W = size, H = size, s = size / 128;
  const raw = Buffer.alloc((W * 4 + 1) * H);
  for (let y = 0; y < H; y++) {
    const row = y * (W * 4 + 1);
    raw[row] = 0;
    for (let x = 0; x < W; x++) {
      const off = row + 1 + x * 4;
      let r = 0, g = 122, b = 255, a = 0;
      const px = x + 0.5, py = y + 0.5;
      if (insideRoundRect(px, py, 4 * s, 4 * s, W - 5 * s, H - 5 * s, 30 * s)) {
        a = 255;
        const t = y / H;
        r = Math.round(10 + 20 * t); g = Math.round(122 + 10 * t); b = 255;
        if (insideRoundRect(px, py, 20 * s, 42 * s, 108 * s, 86 * s, 22 * s)) { r = 255; g = 255; b = 255; }
        const dx = px - 86 * s, dy = py - 64 * s;
        if (dx * dx + dy * dy <= (18 * s) * (18 * s)) { r = 10; g = 132; b = 255; }
      }
      raw[off] = r; raw[off + 1] = g; raw[off + 2] = b; raw[off + 3] = a;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4);
  ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function main() {
  const root = path.join(__dirname, '..');
  const png = renderPng(128);
  const outDir = path.join(root, 'assets');
  fs.mkdirSync(outDir, { recursive: true });
  const header = Buffer.alloc(6);
  header.writeUInt16LE(1, 2); header.writeUInt16LE(1, 4);
  const entry = Buffer.alloc(16);
  entry.writeUInt16LE(1, 4); entry.writeUInt16LE(32, 6);
  entry.writeUInt32LE(png.length, 8); entry.writeUInt32LE(22, 12);
  fs.writeFileSync(path.join(outDir, 'icon.ico'), Buffer.concat([header, entry, png]));

  const extIcons = path.join(root, 'extension', 'icons');
  fs.mkdirSync(extIcons, { recursive: true });
  for (const size of [16, 48, 128]) fs.writeFileSync(path.join(extIcons, `icon${size}.png`), renderPng(size));
  console.log('Generated app icon.ico and extension icons (16/48/128).');
}

if (require.main === module) main();

module.exports = { renderPng };
