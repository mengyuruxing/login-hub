const fs = require('node:fs');
const path = require('node:path');

// Minimal dependency-free ZIP writer using STORE (method 0) and UTF-8 names.
function crc32(buf) {
  let c = ~0;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (~c) >>> 0;
}

function createZip(files, { compress = false } = {}) {
  const zlib = require('node:zlib');
  const chunks = [];
  const central = [];
  let offset = 0;

  for (const f of files) {
    const nameBuf = Buffer.from(f.name.replace(/\\/g, '/'), 'utf8');
    const data = Buffer.isBuffer(f.data) ? f.data : Buffer.from(f.data, 'utf8');
    const crc = crc32(data);
    const method = compress ? 8 : 0;
    const stored = compress ? zlib.deflateRawSync(data, { level: 6 }) : data;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0x5021, 12); // fixed DOS date (2026-01-01) for reproducible zips
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(stored.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);

    chunks.push(local, nameBuf, stored);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt16LE(0, 12);
    cd.writeUInt16LE(0x5021, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(stored.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    central.push(Buffer.concat([cd, nameBuf]));
    offset += local.length + nameBuf.length + stored.length;
  }

  const cdBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cdBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, cdBuf, end]);
}

function collectDir(dir, prefix = '') {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...collectDir(full, rel));
    else out.push({ name: rel, full });
  }
  return out;
}

function main() {
  const root = path.resolve(__dirname, '..');
  const extDir = path.join(root, 'extension');
  const manifest = JSON.parse(fs.readFileSync(path.join(extDir, 'manifest.json'), 'utf8'));
  const baseFiles = collectDir(extDir)
    .filter(f => !f.name.endsWith('.map'))
    .map(f => ({ name: f.name, data: fs.readFileSync(f.full) }));

  const chromiumManifest = { ...manifest };
  delete chromiumManifest.key; // Store signing assigns its own extension ID
  const chromiumZip = createZip(baseFiles.map(f => ({
    name: f.name,
    data: f.name === 'manifest.json' ? JSON.stringify(chromiumManifest, null, 2) : f.data,
  })));

  const firefoxManifest = {
    ...manifest,
    background: { scripts: ['shared.js', 'background.js'] },
    browser_specific_settings: {
      gecko: { id: 'login-hub-sync@opensource.local', strict_min_version: '109.0' },
    },
  };
  delete firefoxManifest.key;
  const firefoxZip = createZip(baseFiles.map(f => ({
    name: f.name,
    data: f.name === 'manifest.json' ? JSON.stringify(firefoxManifest, null, 2) : f.data,
  })));

  const outDir = path.join(root, 'output', 'release');
  fs.mkdirSync(outDir, { recursive: true });
  const v = manifest.version || '1.0.0';
  const p1 = path.join(outDir, `login-hub-extension-chromium-v${v}.zip`);
  const p2 = path.join(outDir, `login-hub-extension-firefox-v${v}.zip`);
  fs.writeFileSync(p1, chromiumZip);
  fs.writeFileSync(p2, firefoxZip);
  console.log('Packaged Chromium/Edge ZIP:', p1, `(${chromiumZip.length} bytes)`);
  console.log('Packaged Firefox AMO ZIP:  ', p2, `(${firefoxZip.length} bytes)`);
}

if (require.main === module) main();

module.exports = { createZip, collectDir };
