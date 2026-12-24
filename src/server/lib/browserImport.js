const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { groupCookies } = require('./siteCatalog');
const sqliteStore = require('./sqliteStore');
const { extractIconsBatch } = require('./icons');
const { browserMajorVersion, loadFlagSupportFor } = require('./browserSetup');

function firstExisting(paths) {
  for (const p of paths) if (p && fs.existsSync(p)) return p;
  return null;
}

function firstDir(paths) {
  for (const p of paths) if (p && fs.existsSync(p) && fs.statSync(p).isDirectory()) return p;
  return null;
}

const LA = process.env.LOCALAPPDATA || '';
const RA = process.env.APPDATA || '';
const PF = process.env.ProgramFiles || 'C:\\Program Files';
const PF86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';

function findArcUserData() {
  const pkgs = path.join(LA, 'Packages');
  if (!fs.existsSync(pkgs)) return null;
  try {
    const dirs = fs.readdirSync(pkgs).filter(n => n.startsWith('TheBrowserCompany.Arc_'));
    for (const d of dirs) {
      const ud = path.join(pkgs, d, 'LocalCache', 'Local', 'Arc', 'User Data');
      if (fs.existsSync(path.join(ud, 'Local State'))) return ud;
    }
  } catch {}
  return null;
}

const BROWSER_DEFS = [
  {
    id: 'edge', name: 'Microsoft Edge', extScheme: 'edge://extensions', family: 'chromium', processName: 'msedge',
    exes: [path.join(PF86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'), path.join(PF, 'Microsoft', 'Edge', 'Application', 'msedge.exe')],
    userDatas: [path.join(LA, 'Microsoft', 'Edge', 'User Data')],
  },
  {
    id: 'chrome', name: 'Google Chrome', extScheme: 'chrome://extensions', family: 'chromium', processName: 'chrome',
    exes: [path.join(PF, 'Google', 'Chrome', 'Application', 'chrome.exe'), path.join(PF86, 'Google', 'Chrome', 'Application', 'chrome.exe')],
    userDatas: [path.join(LA, 'Google', 'Chrome', 'User Data')],
  },
  {
    id: 'brave', name: 'Brave 浏览器', extScheme: 'brave://extensions', family: 'chromium', processName: 'brave',
    exes: [path.join(LA, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'), path.join(PF, 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe')],
    userDatas: [path.join(LA, 'BraveSoftware', 'Brave-Browser', 'User Data')],
  },
  {
    id: 'vivaldi', name: 'Vivaldi 浏览器', extScheme: 'vivaldi://extensions', family: 'chromium', processName: 'vivaldi',
    exes: [path.join(LA, 'Vivaldi', 'Application', 'vivaldi.exe'), path.join(PF86, 'Vivaldi', 'Application', 'vivaldi.exe')],
    userDatas: [path.join(LA, 'Vivaldi', 'User Data')],
  },
  {
    id: 'opera', name: 'Opera 浏览器', extScheme: 'opera://extensions', family: 'chromium', processName: 'opera',
    exes: [path.join(LA, 'Programs', 'Opera', 'opera.exe'), path.join(PF86, 'Opera', 'opera.exe'), path.join(PF, 'Opera', 'opera.exe')],
    userDatas: [path.join(RA, 'Opera Software', 'Opera Stable')],
  },
  {
    id: '360se', name: '360 安全浏览器', extScheme: 'chrome://extensions', family: 'chromium', processName: '360se',
    exes: [path.join(RA, '360se6', 'Application', '360se.exe'), path.join(PF86, '360', '360se6', 'Application', '360se.exe'), path.join(PF, '360', '360se6', 'Application', '360se.exe')],
    userDatas: [path.join(RA, '360se6', 'User Data')],
  },
  {
    id: '360chrome', name: '360 极速浏览器（含 X 版）', extScheme: 'chrome://extensions', family: 'chromium', processName: '360chrome',
    exes: [path.join(LA, '360Chrome', 'Chrome', 'Application', '360chrome.exe'), path.join(LA, '360ChromeX', 'Chrome', 'Application', '360chromex.exe'), path.join(PF86, '360Chrome', 'Chrome', 'Application', '360chrome.exe')],
    userDatas: [path.join(LA, '360Chrome', 'Chrome', 'User Data'), path.join(LA, '360ChromeX', 'Chrome', 'User Data'), path.join(RA, '360Chrome', 'Chrome', 'User Data')],
  },
  {
    id: 'qqbrowser', name: 'QQ 浏览器', extScheme: 'chrome://extensions', family: 'chromium', processName: 'QQBrowser',
    exes: [path.join(PF86, 'Tencent', 'QQBrowser', 'QQBrowser.exe'), path.join(PF, 'Tencent', 'QQBrowser', 'QQBrowser.exe')],
    userDatas: [path.join(RA, 'Tencent', 'QQBrowser', 'User Data'), path.join(LA, 'Tencent', 'QQBrowser', 'User Data')],
  },
  {
    id: 'sogou', name: '搜狗高速浏览器', extScheme: 'chrome://extensions', family: 'chromium', processName: 'SogouExplorer',
    exes: [path.join(PF86, 'SogouExplorer', 'SogouExplorer.exe'), path.join(PF, 'SogouExplorer', 'SogouExplorer.exe')],
    userDatas: [path.join(RA, 'SogouExplorer'), path.join(RA, 'Tencent', 'SogouExplorer', 'User Data')],
  },
  {
    id: 'quark', name: '夸克浏览器（PC 版）', extScheme: 'chrome://extensions', family: 'chromium', processName: 'quark',
    exes: [path.join(LA, 'Programs', 'Quark', 'quark.exe'), path.join(PF, 'Quark', 'quark.exe')],
    userDatas: [path.join(LA, 'Quark', 'User Data'), path.join(RA, 'Quark', 'User Data')],
  },
  {
    id: 'arc', name: 'Arc 浏览器（Windows 版）', extScheme: 'chrome://extensions', family: 'chromium', processName: 'Arc',
    exes: [path.join(LA, 'Programs', 'Arc', 'Arc.exe')],
    userDatas: [findArcUserData()].filter(Boolean),
  },
  {
    id: 'firefox', name: 'Mozilla Firefox（含开发者版）', extScheme: 'about:debugging#/runtime/this-firefox', family: 'firefox', processName: 'firefox',
    exes: [path.join(PF, 'Mozilla Firefox', 'firefox.exe'), path.join(PF86, 'Mozilla Firefox', 'firefox.exe')],
    profilesRoot: path.join(RA, 'Mozilla', 'Firefox', 'Profiles'),
  },
];

function chromiumProfilesIn(ud) {
  const out = [];
  if (!fs.existsSync(ud)) return out;
  for (const d of fs.readdirSync(ud, { withFileTypes: true })) {
    if (!d.isDirectory()) continue;
    if (d.name === 'Default' || /^Profile \d+$/.test(d.name)) {
      if (fs.existsSync(path.join(ud, d.name, 'Network', 'Cookies'))) out.push(d.name);
    }
  }
  if (!out.length && fs.existsSync(path.join(ud, 'Network', 'Cookies'))) out.push('');
  return out;
}

class BrowserImporter {
  constructor({ dpapi, vault, dataDir }) {
    this.dpapi = dpapi;
    this.vault = vault;
    this.dataDir = dataDir;
    this.sessions = new Map();
  }

  iconsDir() { return path.join(this.dataDir, 'icons'); }

  allDefs() { return [...BROWSER_DEFS, ...(this.getCustomBrowsers ? this.getCustomBrowsers() : [])]; }
  findDef(id) { return this.allDefs().find(b => b.id === id); }

  async listBrowsers() {
    const pairs = [];
    const result = [];
    for (const def of this.allDefs()) {
      const iconFile = `browser_${def.id}.png`;
      const iconSrc = firstExisting(def.exes);

      if (def.family === 'chromium') {
        const ud = firstDir((def.userDatas || []).filter(p => fs.existsSync(path.join(p, 'Local State'))));
        if (!ud) continue;
        const profiles = chromiumProfilesIn(ud);
        if (!profiles.length) continue;
        let abeProtected = false;
        try {
          const ls = JSON.parse(fs.readFileSync(path.join(ud, 'Local State'), 'utf8'));
          abeProtected = Boolean(ls?.os_crypt?.app_bound_encrypted_key);
        } catch {}
        if (iconSrc) pairs.push({ src: iconSrc, out: path.join(this.iconsDir(), iconFile) });
        const major = await browserMajorVersion(iconSrc);
        result.push({
          id: def.id, name: def.name, family: def.family, abeProtected,
          loadFlagSupported: loadFlagSupportFor(def, major), majorVersion: major,
          iconUrl: `/icons/${iconFile}`, extScheme: def.extScheme,
          profiles: profiles.map(p => ({ name: p })), supportsDirectCopy: !abeProtected,
          pluginCompatible: true, custom: Boolean(def.custom),
        });
      } else if (def.family === 'firefox') {
        if (!def.profilesRoot || !fs.existsSync(def.profilesRoot)) continue;
        const profiles = [];
        try {
          for (const d of fs.readdirSync(def.profilesRoot, { withFileTypes: true })) {
            if (!d.isDirectory()) continue;
            if (fs.existsSync(path.join(def.profilesRoot, d.name, 'cookies.sqlite'))) profiles.push({ name: d.name });
          }
        } catch {}
        if (!profiles.length) continue;
        if (iconSrc) pairs.push({ src: iconSrc, out: path.join(this.iconsDir(), iconFile) });
        result.push({
          id: def.id, name: def.name, family: def.family, abeProtected: false,
          loadFlagSupported: false,
          iconUrl: `/icons/${iconFile}`, extScheme: def.extScheme,
          profiles, supportsDirectCopy: true, pluginCompatible: true, custom: Boolean(def.custom),
        });
      }
    }
    await extractIconsBatch(pairs).catch(() => {});
    return result;
  }

  rememberSession(cookies, method) {
    const id = crypto.randomBytes(12).toString('hex');
    this.sessions.set(id, { cookies, method, createdAt: Date.now() });
    for (const [k, v] of this.sessions) if (Date.now() - v.createdAt > 15 * 60000) this.sessions.delete(k);
    return id;
  }

  publicGroups(cookies) {
    return groupCookies(cookies)
      .filter(g => g.cookies.some(c => c.value && c.value.length > 1))
      .map(g => ({
        groupKey: g.groupKey, label: g.label, shortLabel: g.shortLabel, domain: g.domain,
        color: g.color, letter: g.letter, cookieCount: g.cookieCount,
      }));
  }

  async prepare({ browserId, profileName }) {
    const def = this.findDef(browserId);
    if (!def) throw new Error('不支持的浏览器');

    if (def.family === 'firefox') {
      const cookies = await this.readFirefoxCopyOnly(profileName);
      return this.finishSession(cookies, 'firefox-copy');
    }

    const userDataDir = firstDir((def.userDatas || []).filter(p => fs.existsSync(path.join(p, 'Local State'))));
    if (!userDataDir) throw new Error('未找到该浏览器的用户数据目录');
    const profile = profileName || 'Default';
    const ckDir = profile ? path.join(userDataDir, profile) : userDataDir;
    const ls = JSON.parse(fs.readFileSync(path.join(userDataDir, 'Local State'), 'utf8'));
    if (ls?.os_crypt?.app_bound_encrypted_key) {
      throw new Error('该浏览器配置启用了防拷贝加密，请使用上方官方插件后台同步（更安全，也无需关闭浏览器）。');
    }

    const ck = path.join(ckDir, 'Network', 'Cookies');
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lh-ck-'));
    const tmpDb = path.join(tmpDir, 'Cookies');
    try {
      try { fs.copyFileSync(ck, tmpDb); }
      catch {
        throw new Error('Cookie 数据库正被浏览器锁定。请关闭该浏览器后再点只读导入（不会修改原文件），或直接使用上方官方插件同步（无需关闭浏览器）。');
      }
      const aesKey = await this.dpapi.keyFromLocalState(ls);
      const cookies = sqliteStore.readAllCookiesPlain(tmpDb, aesKey);
      return this.finishSession(cookies, 'offline-copy');
    } finally {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
    }
  }

  async readFirefoxCopyOnly(profileDirName) {
    const def = this.findDef('firefox');
    const dir = path.join(def.profilesRoot, profileDirName);
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lh-ff-'));
    try {
      for (const fn of ['cookies.sqlite', 'cookies.sqlite-wal', 'cookies.sqlite-shm']) {
        const s = path.join(dir, fn);
        if (!fs.existsSync(s)) continue;
        try { fs.copyFileSync(s, path.join(tmpDir, fn)); } catch {
          throw new Error('Firefox Cookie 文件正被占用，请关闭 Firefox 后重试（不会修改原文件），或使用 Firefox 版插件同步。');
        }
      }
      const db = new DatabaseSync(path.join(tmpDir, 'cookies.sqlite'), { readOnly: true });
      const rows = db.prepare('SELECT host, name, value, path, expiry, isSecure, isHttpOnly, sameSite FROM moz_cookies').all();
      db.close();
      return rows.map(r => ({
        domain: String(r.host), name: String(r.name), value: String(r.value || ''), path: r.path || '/',
        expires: Number(r.expiry || 0), secure: Number(r.isSecure) === 1, httpOnly: Number(r.isHttpOnly) === 1,
        sameSite: Number(r.sameSite) === 2 ? 'Strict' : Number(r.sameSite) === 0 ? 'None' : 'Lax',
      })).filter(c => c.name && c.domain);
    } finally {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
    }
  }

  async prepareAllDirect() {
    const list = await this.listBrowsers();
    const direct = list.filter(b => b.supportsDirectCopy);
    const allCookies = [];
    const sources = [];
    const skipped = [];
    for (const b of direct) {
      try {
        const prep = await this.prepare({ browserId: b.id, profileName: b.profiles[0]?.name });
        const sess = this.sessions.get(prep.sessionId);
        const cs = sess ? sess.cookies : [];
        this.sessions.delete(prep.sessionId);
        allCookies.push(...cs);
        sources.push({ id: b.id, name: b.name, cookieCount: cs.length });
      } catch (err) {
        skipped.push({ name: b.name, reason: err.message || String(err) });
      }
    }
    const map = new Map();
    for (const c of allCookies) map.set(`${c.domain}|${c.path || '/'}|${c.name}`, c);
    const merged = [...map.values()];
    const sessionId = this.rememberSession(merged, 'multi-direct');
    return { sessionId, groups: this.publicGroups(merged), sources, skipped, totalCookies: merged.length };
  }

  finishSession(cookies, method) {
    const sessionId = this.rememberSession(cookies, method);
    return { sessionId, method, groups: this.publicGroups(cookies) };
  }

  async commit({ sessionId, keys, labels, mode = 'merge' }) {
    const sess = this.sessions.get(sessionId);
    if (!sess) throw new Error('导入会话已过期，请重新读取');
    const items = await this.vault.upsertFromCookies(sess.cookies, { groupKeyFilter: keys, labels, mode });
    this.sessions.delete(sessionId);
    return items;
  }

  async openExtensionsPageFor(browserId) {
    const def = this.findDef(browserId) || BROWSER_DEFS[0];
    const exe = firstExisting(def.exes) || firstExisting(BROWSER_DEFS[0].exes);
    const { spawn } = require('node:child_process');
    spawn(exe, [def.extScheme || 'chrome://extensions'], { detached: true, stdio: 'ignore' }).unref();
    return { ok: true };
  }
}

module.exports = { BrowserImporter, BROWSER_DEFS };
