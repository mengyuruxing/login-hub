const path = require('node:path');
const { writeJsonAtomic, readJson } = require('./paths');

const DEFAULT_SETTINGS = {
  theme: 'system',
  textSize: 100,
  reduceMotion: false,
  autoScanMinutes: 5,
  autoApplyWhenClosed: true,
  bridgePort: 18765,
  autoPairPolicy: 'fixed-only',
  autoPairPolicyExplicit: false,
  allowedExtensionIds: [],
  extraScanRoots: [],
  autoCheckUpdate: true,
  updateMirror: 'auto',
};

class StateStore {
  constructor(dataDir) {
    this.file = path.join(dataDir, 'state.json');
    this.data = {
      settings: { ...DEFAULT_SETTINGS },
      targets: {},
      customTargets: [],
      customBrowsers: [],
      switches: {},
      applied: {},
      cellStatus: {},
      pending: {},
      groupSelections: {},
      groupCustomNames: {},
      capturePort: null,
    };
    this.revision = 1;
    this.listeners = new Set();
    this.saveChain = Promise.resolve();
  }

  load() {
    const loaded = readJson(this.file, {});
    const settings = { ...DEFAULT_SETTINGS, ...(loaded.settings || {}) };
    // 安全默认值一次性迁移：旧版本把 any-extension 当作默认写入配置；
    // 未由用户在设置中显式选择过的（无 autoPairPolicyExplicit），收紧为 fixed-only。
    if (settings.autoPairPolicy === 'any-extension' && !loaded.settings?.autoPairPolicyExplicit) {
      settings.autoPairPolicy = 'fixed-only';
      settings.autoPairPolicyExplicit = false;
    }
    this.data = {
      ...this.data,
      ...loaded,
      settings,
      targets: loaded.targets || {},
      customTargets: loaded.customTargets || [],
      customBrowsers: loaded.customBrowsers || [],
      switches: loaded.switches || {},
      applied: loaded.applied || {},
      cellStatus: loaded.cellStatus || {},
      pending: loaded.pending || {},
      groupSelections: loaded.groupSelections || {},
      groupCustomNames: loaded.groupCustomNames || {},
    };
    return this;
  }

  async saveConfig() {
    const snapshot = JSON.parse(JSON.stringify(this.data));
    this.saveChain = this.saveChain.then(() => {
      try { writeJsonAtomic(this.file, snapshot); } catch (err) {
        // 磁盘满 / 目录只读等写入失败不能静默：否则界面上开关看起来已保存，重启后全部丢失。
        console.error('[login-hub] state.json 写入失败：', err && err.message ? err.message : String(err));
      }
    });
    return this.saveChain;
  }

  bump() {
    this.revision++;
    for (const fn of this.listeners) {
      try { fn(this.revision); } catch {}
    }
  }

  onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }

  getTarget(id) { return this.data.targets[id] || null; }

  visibleTargets() {
    return Object.values(this.data.targets).filter(t => !t.ignored).sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
  }

  ignoredTargets() {
    return Object.values(this.data.targets).filter(t => t.ignored).sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
  }

  isSwitchOn(siteId, targetId) {
    return Boolean(this.data.switches[siteId] && this.data.switches[siteId][targetId]);
  }

  setSwitch(siteId, targetId, on) {
    if (!this.data.switches[siteId]) this.data.switches[siteId] = {};
    this.data.switches[siteId][targetId] = Boolean(on);
  }

  clearSwitch(siteId, targetId) {
    if (this.data.switches[siteId]) delete this.data.switches[siteId][targetId];
    if (this.data.applied[siteId]) delete this.data.applied[siteId][targetId];
    delete this.data.cellStatus[`${siteId}|${targetId}`];
  }

  setApplied(siteId, targetId, info) {
    if (!this.data.applied[siteId]) this.data.applied[siteId] = {};
    this.data.applied[siteId][targetId] = info;
  }

  getApplied(siteId, targetId) {
    return (this.data.applied[siteId] || {})[targetId] || null;
  }

  clearApplied(siteId, targetId) {
    if (this.data.applied[siteId]) delete this.data.applied[siteId][targetId];
  }

  setCellStatus(siteId, targetId, st) {
    this.data.cellStatus[`${siteId}|${targetId}`] = { ...st, at: Date.now() };
  }

  getCellStatus(siteId, targetId) {
    return this.data.cellStatus[`${siteId}|${targetId}`] || null;
  }

  setTargetDebugPort(targetId, port) {
    if (this.data.targets[targetId]) this.data.targets[targetId].debugPort = port;
    for (const ct of this.data.customTargets) if (ct.id === targetId) ct.debugPort = port;
    this.saveConfig();
  }

  updateSettings(partial) {
    const s = this.data.settings;
    if (partial.theme !== undefined && ['system', 'light', 'dark'].includes(partial.theme)) s.theme = partial.theme;
    if (partial.textSize !== undefined) s.textSize = Math.min(120, Math.max(85, Number(partial.textSize) || 100));
    if (partial.reduceMotion !== undefined) s.reduceMotion = Boolean(partial.reduceMotion);
    if (partial.autoCheckUpdate !== undefined) s.autoCheckUpdate = Boolean(partial.autoCheckUpdate);
    if (partial.updateMirror !== undefined) {
      const { normalizeMirrorPref } = require('./updater');
      const norm = normalizeMirrorPref(String(partial.updateMirror));
      s.updateMirror = norm.mode === 'custom' ? norm.prefix : norm.mode;
    }
    if (partial.autoScanMinutes !== undefined) s.autoScanMinutes = Math.max(0, Number(partial.autoScanMinutes) || 0);
    if (partial.autoApplyWhenClosed !== undefined) s.autoApplyWhenClosed = Boolean(partial.autoApplyWhenClosed);
    if (partial.bridgePort !== undefined) {
      // 端口必须落在 1–65535 的整数区间：非法值（0/负数/超范围/非数字）保持原值，
      // 否则下次启动 listen() 会直接抛异常，网关无法启动且用户无从排查。
      const port = Number(partial.bridgePort);
      if (Number.isInteger(port) && port >= 1 && port <= 65535) s.bridgePort = port;
    }
    if (partial.autoPairPolicy !== undefined && ['any-extension', 'fixed-only', 'allowlist'].includes(partial.autoPairPolicy)) {
      s.autoPairPolicy = partial.autoPairPolicy;
      s.autoPairPolicyExplicit = true;
    }
    if (Array.isArray(partial.allowedExtensionIds)) {
      s.allowedExtensionIds = partial.allowedExtensionIds.map(x => String(x).replace(/^(chrome|moz)-extension:\/\//i, '').replace(/\/.*$/, '').toLowerCase().trim()).filter(x => /^[a-z0-9_-]{1,64}$/.test(x));
    }
    if (Array.isArray(partial.extraScanRoots)) {
      s.extraScanRoots = partial.extraScanRoots.map(x => String(x).trim()).filter(Boolean).slice(0, 20);
    }
    this.saveConfig();
    this.bump();
    return s;
  }
}

module.exports = { StateStore };
