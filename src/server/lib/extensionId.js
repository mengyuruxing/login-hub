const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function publicKeyToExtensionId(spkiDer) {
  const hex = crypto.createHash('sha256').update(spkiDer).digest('hex').slice(0, 32);
  let id = '';
  for (const ch of hex) id += String.fromCharCode('a'.charCodeAt(0) + parseInt(ch, 16));
  return id;
}

function fixedExtensionIdFromDir(extensionDir) {
  try {
    const mf = JSON.parse(fs.readFileSync(path.join(extensionDir, 'manifest.json'), 'utf8'));
    if (mf.key) return publicKeyToExtensionId(Buffer.from(mf.key, 'base64'));
  } catch {}
  return null;
}

module.exports = { publicKeyToExtensionId, fixedExtensionIdFromDir };
