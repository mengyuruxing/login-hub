const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const projectRoot = path.resolve(__dirname, '..', '..', '..');
const dataDir = path.resolve(process.env.LOGIN_HUB_DATA_DIR || path.join(projectRoot, 'data'));

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function writeJsonAtomic(file, obj) {
  ensureDir(path.dirname(file));
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function sha1(text) {
  return crypto.createHash('sha1').update(text).digest('hex');
}

function shortHash(text, len = 10) {
  return sha1(text).slice(0, len);
}

module.exports = { projectRoot, dataDir, ensureDir, writeJsonAtomic, readJson, sha1, shortHash };
