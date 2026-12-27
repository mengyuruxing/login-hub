const path = require('node:path');
const { DpapiWorker } = require('./lib/cryptoV10');
const { Vault } = require('./lib/vault');
const { StateStore } = require('./lib/stateStore');
const { Adapter } = require('./lib/adapter');
const { CaptureManager } = require('./lib/capture');
const { scanTargets } = require('./lib/discovery');
const { siteInfoForHost, isTrackerDomain } = require('./lib/siteCatalog');
const { runPowerShell } = require('./lib/ps');
const { BrowserImporter } = require('./lib/browserImport');
const processCtl = require('./lib/processCtl');
const { extractIconsBatch } = require('./lib/icons');
const fs = require('node:fs');
const crypto = require('node:crypto');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { Updater } = require('./lib/updater');

const PKG_VERSION = (() => {
  try { return String(require(path.resolve(__dirname, '..', '..', 'package.json')).version || '1.0.0'); } catch { return '1.0.0'; }
})();

function isPendingErrorCode(code) {
  return code === 'RUNNING_UNCONTROLLED' || code === 'NO_PARTITION_VIEW' || code === 'DB_LOCKED';
}

// 与 state.data.pending 实时同步的 Map：所有现有 saveConfig() 落盘时自动带上待生效队列
class PendingMap extends Map {
  constructor(onSync) {
    super();
    this._onSync = onSync;
  }
  set(k, v) {
    super.set(k, v);
    this._onSync();
    return this;
  }
  delete(k) {
    const had = super.delete(k);
    if (had) this._onSync();
    return had;
  }
  clear() {
    if (this.size) {
      super.clear();
      this._onSync();
    }
  }
}

class LoginHubCore {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.dpapi = new DpapiWorker();
    this.vault = new Vault(this.dpapi, path.join(dataDir, 'vault.dpapi'));
    this.state = new StateStore(dataDir).load();
    this.adapter = new Adapter({ dpapi: this.dpapi, state: this.state });
    this.capture = new CaptureManager({ dataDir, vault: this.vault, state: this.state });
    this.importer = new BrowserImporter({ dpapi: this.dpapi, vault: this.vault, dataDir });
    this.importer.getCustomBrowsers = () => this.state.data.customBrowsers || [];
    this.iconsDir = path.join(dataDir, 'icons');
    this.extToken = '';
    this.recentExtSyncs = [];
    this.dirtySiteIds = new Set();
    this.refreshingExtSites = false;
    this.runtimeCache = new Map();
    this.runtimeCacheAt = 0;
    this.pending = new PendingMap(() => {
      if (this.state && this.state.data) {
        this.state.data.pending = Object.fromEntries(this.pending);
      }
    });
    this.pendingRetryAt = new Map();
    this.scanning = false;
    this.ticking = false;
    this.runtimeRefreshing = null;
    this.updater = new Updater({
      currentVersion: PKG_VERSION,
      installRoot: path.resolve(__dirname, '..', '..'),
      dataDir,
      getSettings: () => this.state.data.settings,
    });
  }

  async loadOrCreateExtToken() {
    const file = path.join(this.dataDir, 'ext-token.dpapi');
    if (fs.existsSync(file)) {
      const plain = await this.dpapi.unprotect(fs.readFileSync(file));
      this.extToken = plain.toString('utf8');
      return;
    }
    this.extToken = crypto.randomBytes(24).toString('hex');
    const enc = await this.dpapi.protect(Buffer.from(this.extToken, 'utf8'));
    fs.writeFileSync(file, enc);
  }

  resolveExtensionDir() {
    return path.join(path.resolve(__dirname, '..', '..'), 'extension');
  }

  getExtensionPairInfo(port) {
    const bridgeUrl = `http://127.0.0.1:${port}`;
    return {
      bridgeUrl,
      pairToken: this.extToken,
      pairString: `LOGINHUB|${port}|${this.extToken}`,
      extensionDir: this.resolveExtensionDir(),
    };
  }

  async openExtensionFolder() {
    const dir = this.resolveExtensionDir();
    spawn(path.join(process.env.WINDIR || 'C:\\Windows', 'explorer.exe'), [dir], { detached: true, stdio: 'ignore' }).unref();
    return { ok: true, extensionDir: dir };
  }

  async handleExtensionPush(rawCookies, reason = 'manual') {
    if (!Array.isArray(rawCookies)) throw new Error('Cookie 数据格式不正确');
    if (rawCookies.length > 50000) throw new Error('单次 Cookie 数量超出合理上限');
    const safe = rawCookies.filter(c => c && typeof c.name === 'string' && typeof c.domain === 'string' && c.name.length < 512).map(c => ({
      name: c.name,
      value: typeof c.value === 'string' ? c.value : '',
      domain: c.domain,
      path: typeof c.path === 'string' ? c.path : '/',
      secure: Boolean(c.secure),
      httpOnly: Boolean(c.httpOnly),
      sameSite: typeof c.sameSite === 'string' ? c.sameSite : 'Lax',
      expires: typeof c.expirationDate === 'number' ? Math.floor(c.expirationDate) : (typeof c.expires === 'number' ? Math.floor(c.expires) : 0),
      priority: typeof c.priority === 'string' ? c.priority : 'Medium',
    }));
    const items = await this.vault.upsertFromCookies(safe, { mode: 'merge' });
    this.recentExtSyncs.unshift({ at: Date.now(), reason: String(reason).slice(0, 24), cookieCount: safe.length, siteCount: items.length });
    if (this.recentExtSyncs.length > 10) this.recentExtSyncs.length = 10;
    for (const it of items) this.dirtySiteIds.add(it.id);
    this.state.bump();
    this.flushExtRefresh().catch(() => {});
    return { ok: true, cookieCount: safe.length, siteCount: items.length, message: '已加密保存并自动识别网站' };
  }

  async flushExtRefresh() {
    if (this.refreshingExtSites) return;
    this.refreshingExtSites = true;
    try {
      while (this.dirtySiteIds.size) {
        const ids = [...this.dirtySiteIds];
        this.dirtySiteIds.clear();
        for (const sid of ids) {
          const site = this.vault.getInternal(sid);
          if (!site) continue;
          for (const target of this.state.visibleTargets()) {
            if (!this.state.isSwitchOn(sid, target.id)) continue;
            const pkey = `${sid}|${target.id}`;
            try {
              const r = await this.adapter.applySite(target, site);
              this.state.setApplied(sid, target.id, { appliedAt: Date.now(), keys: r.appliedKeys || [], mode: r.mode });
              this.state.setCellStatus(sid, target.id, { state: 'ok', text: r.mode === 'online' ? '实时已更新' : '已更新', detail: '插件同步已自动更新最新 Cookie' });
              this.pending.delete(pkey);
            } catch (err) {
              if (isPendingErrorCode(err.code)) {
                this.pending.set(pkey, { siteId: sid, targetId: target.id });
                this.state.setCellStatus(sid, target.id, { state: 'pending', text: '待更新', detail: target.offlineOnly ? '新 Cookie 已入保险库，内置浏览器空闲退出或关闭后自动更新' : '新 Cookie 已入保险库，目标关闭后将自动更新' });
              }
            }
          }
        }
        await this.state.saveConfig();
        this.state.bump();
      }
    } finally {
      this.refreshingExtSites = false;
    }
  }

  async ensureIcons() {
    fs.mkdirSync(this.iconsDir, { recursive: true });
    const pairs = this.state.visibleTargets()
      .map(t => ({ src: t.iconSource || t.exePath, out: path.join(this.iconsDir, `${t.id}.png`) }))
      .filter(p => p.src && fs.existsSync(p.src));
    await extractIconsBatch(pairs).catch(() => {});
  }

  async consolidateVaultGroups() {
    const sites = this.vault.data.sites || [];
    if (!sites.length) return;
    const byCanon = new Map();
    for (const s of sites) {
      const host = (s.domains && s.domains[0]) || s.domain || '';
      const canon = siteInfoForHost(host).groupKey;
      if (!byCanon.has(canon)) byCanon.set(canon, []);
      byCanon.get(canon).push(s);
    }
    let changed = false;
    const removedIds = [];
    for (const [canon, list] of byCanon) {
      if (!list.length) continue;
      if (list.length === 1 && list[0].groupKey === canon) continue;
      const keep = list[0];
      const cmap = new Map(keep.cookies.map(c => [`${c.domain}|${c.path || '/'}|${c.name}`, c]));
      const doms = new Set([...(keep.domains || []), keep.domain].filter(Boolean));
      for (const other of list.slice(1)) {
        for (const c of other.cookies || []) cmap.set(`${c.domain}|${c.path || '/'}|${c.name}`, c);
        for (const d of (other.domains || [])) doms.add(d);
        for (const [tid, on] of Object.entries(this.state.data.switches[other.id] || {})) {
          if (on) this.state.setSwitch(keep.id, tid, true);
        }
        delete this.state.data.switches[other.id];
        for (const key of Object.keys(this.state.data.cellStatus || {})) {
          if (key.startsWith(other.id + '|')) {
            const nk = keep.id + key.slice(other.id.length);
            if (!this.state.data.cellStatus[nk]) this.state.data.cellStatus[nk] = this.state.data.cellStatus[key];
            delete this.state.data.cellStatus[key];
          }
        }
        removedIds.push(other.id);
      }
      keep.cookies = [...cmap.values()];
      keep.domains = [...doms];
      keep.groupKey = canon;
      changed = true;
    }
    if (removedIds.length) {
      this.vault.data.sites = sites.filter(s => !removedIds.includes(s.id));
    }
    if (changed) {
      await this.vault.save();
      await this.state.saveConfig();
    }
  }

  async pruneTrackers({ revoke = false } = {}) {
    const targetsToRemove = this.vault.data.sites.filter(s => (s.cookies || []).length > 0 && s.cookies.every(c => isTrackerDomain(c.domain)));
    if (!targetsToRemove.length) return { ok: true, removedCount: 0, labels: [] };
    const ids = targetsToRemove.map(s => s.id);

    if (revoke) {
      for (const t of this.state.visibleTargets()) {
        const onIds = targetsToRemove.filter(s => this.state.isSwitchOn(s.id, t.id));
        if (!onIds.length) continue;
        const recMap = {};
        onIds.forEach(s => { recMap[s.id] = this.state.getApplied(s.id, t.id)?.keys || []; });
        try {
          await this.adapter.revokeSitesBatch(t, onIds, recMap);
        } catch {
          onIds.forEach(s => { this.pending.set(`${s.id}|${t.id}`, { siteId: s.id, targetId: t.id }); });
        }
      }
    }

    for (const sid of ids) {
      delete this.state.data.switches[sid];
      if (this.state.data.applied) delete this.state.data.applied[sid];
      for (const k of Object.keys(this.state.data.cellStatus || {})) if (k.startsWith(sid + '|')) delete this.state.data.cellStatus[k];
    }
    await this.vault.removeMany(ids);
    await this.state.saveConfig();
    this.state.bump();
    return { ok: true, removedCount: ids.length, labels: targetsToRemove.slice(0, 20).map(s => s.label) };
  }

  async init() {
    await this.vault.load();
    await this.consolidateVaultGroups();
    await this.pruneTrackers({ revoke: false });
    await this.loadOrCreateExtToken();
    await scanTargets(this.state);
    await this.ensureIcons();
    for (const key of Object.keys(this.state.data.switches)) {
      if (!this.vault.getInternal(key)) delete this.state.data.switches[key];
    }
    const restoredPending = this.restorePendingFromState();
    await this.state.saveConfig();
    await this.refreshRuntimes(true);
    // Clean stale setup backups older than 2 hours from system temp (never touch active ones)
    try {
      const tmp = os.tmpdir();
      for (const name of fs.readdirSync(tmp)) {
        if (name.startsWith('lh-setup-bak-')) {
          const p = path.join(tmp, name);
          try { if (Date.now() - fs.statSync(p).mtimeMs > 2 * 3600000) fs.rmSync(p, { recursive: true, force: true }); } catch {}
        }
      }
    } catch {}

    this.timer = setInterval(() => this.tick().catch(() => {}), 5000);
    this.timer.unref?.();

    // 启动后静默检查一次新版本元数据（只读 GitHub API，不自动下载、不自动安装，可在设置关闭）
    if (process.env.LOGIN_HUB_DISABLE_UPDATE_CHECK !== '1') {
      const t = setTimeout(() => {
        if (this.state.data.settings.autoCheckUpdate !== false) this.updater.check().catch(() => {});
      }, 10000);
      t.unref?.();
    }
    return this;
  }

  // 重启恢复待生效队列（借鉴社区反馈修复，并增强兼容老版本）：
  // 来源 1：state.json 持久化的 pending；
  // 来源 2：cellStatus 中仍为 pending / pending_off 的单元格；
  // 来源 3：开关处于开启但 applied 中从未写入成功的条目（覆盖 v1.0.0 重启丢队列的历史数据）。
  restorePendingFromState() {
    this.pending.clear();
    this.pendingRetryAt.clear();
    const addCandidate = (siteId, targetId, reason) => {
      if (!siteId || !targetId) return false;
      const site = this.vault.getInternal(siteId);
      const target = this.state.getTarget(targetId);
      if (!site || !target || target.ignored) return false;
      const pkey = `${siteId}|${targetId}`;
      const isNew = !this.pending.has(pkey);
      if (isNew) this.pending.set(pkey, { siteId, targetId });
      const cs = this.state.getCellStatus(siteId, targetId);
      if (isNew && (!cs || (cs.state !== 'pending' && cs.state !== 'pending_off'))) {
        this.state.setCellStatus(siteId, targetId, {
          state: reason === 'pending_off' ? 'pending_off' : 'pending',
          text: reason === 'pending_off' ? '待移出' : '待生效',
          detail: '已从本地配置恢复待生效队列，将在该目标关闭或可用后自动完成',
        });
      }
      return isNew;
    };

    let count = 0;
    const persisted = this.state.data.pending || {};
    for (const [pkey, val] of Object.entries(persisted)) {
      const [sidFromKey, tidFromKey] = pkey.split('|');
      const siteId = (val && typeof val === 'object' && val.siteId) || sidFromKey;
      const targetId = (val && typeof val === 'object' && val.targetId) || tidFromKey;
      if (addCandidate(siteId, targetId, 'persisted')) count++;
    }

    for (const [key, st] of Object.entries(this.state.data.cellStatus || {})) {
      if (!st || (st.state !== 'pending' && st.state !== 'pending_off')) continue;
      const sep = key.indexOf('|');
      if (sep < 0) continue;
      const siteId = key.slice(0, sep), targetId = key.slice(sep + 1);
      if (addCandidate(siteId, targetId, st.state)) count++;
    }

    for (const [siteId, map] of Object.entries(this.state.data.switches || {})) {
      for (const [targetId, on] of Object.entries(map || {})) {
        if (!on) continue;
        if (this.state.getApplied(siteId, targetId)) continue;
        if (addCandidate(siteId, targetId, 'switch_not_applied')) count++;
      }
    }
    // 同步一次干净后的 pending 回 state.data.pending（剔除已失效项）
    this.state.data.pending = Object.fromEntries(this.pending);
    return count;
  }

  async refreshRuntimes(force = false) {
    // 单飞去重：只要有刷新在跑，后续请求（无论是否 force）都等待这次在途刷新完成，绝不返回半旧缓存导致状态来回跳
    if (this.runtimeRefreshing) return this.runtimeRefreshing;
    if (!force && Date.now() - this.runtimeCacheAt < 5000) return this.runtimeCache;

    const task = (async () => {
      let procs = null;
      let procsOk = false;
      try {
        procs = await processCtl.listProcesses(true);
        procsOk = Array.isArray(procs);
      } catch {
        procsOk = false;
      }
      const map = new Map();
      for (const t of this.state.visibleTargets()) {
        try {
          const rt = await this.adapter.runtime(t, procsOk ? { procs } : {});
          if (rt && rt.mode) {
            map.set(t.id, { ...rt, checkedAt: Date.now() });
            continue;
          }
          throw new Error('empty runtime result');
        } catch {
          // 单次探测失败：保留上一次已知状态，绝不把异常写成 mode:'closed'
          const prev = this.runtimeCache.get(t.id);
          if (prev) map.set(t.id, prev);
        }
      }
      this.runtimeCache = map;
      this.runtimeCacheAt = Date.now();
      return map;
    })();
    this.runtimeRefreshing = task;
    try {
      return await task;
    } finally {
      if (this.runtimeRefreshing === task) this.runtimeRefreshing = null;
    }
  }

  targetRuntime(t) {
    // 只要缓存里有已知状态就继续使用（超时只标 stale 供诊断，不回退成 unknown 触发前端“未运行”闪烁）
    if (this.runtimeCache.has(t.id)) {
      const cached = this.runtimeCache.get(t.id);
      const stale = Date.now() - this.runtimeCacheAt > 20000;
      return stale ? { ...cached, stale: true } : cached;
    }
    return { mode: 'unknown', label: '检测中', running: false, online: false };
  }

  // 给分组内候选分区打分：优先有已开启开关的、用户偏好的浏览器分区，其次有 Cookie / 正被占用的库；空默认会话靠后
  _variantScore(t) {
    const swCount = Object.entries(this.state.data.switches).filter(([sid, m]) => m && m[t.id] && this.vault.getInternal(sid)).length;
    let score = 0;
    if (swCount > 0) score += 10000 + Math.min(swCount, 999);
    if (t.preferredPart && t.partition === t.preferredPart) score += 5000;
    if (t.partition && /browser/i.test(t.partition)) score += 60; // 通用内置浏览器分区优先于普通 Default 配置
    if (t.cookieCount === null || t.cookieCount === undefined) score += 200; // 独占锁：正被 AI 使用
    else if (t.cookieCount > 0) score += 100 + Math.min(t.cookieCount, 500);
    else score -= 50; // 0 条 Cookie 的空壳默认会话
    if (t.offlinePreferred) score -= 150; // 独立引擎默认不抢主浏览器分区的位置，但在下拉框可见
    if (t.isRootSession) score -= 30;
    return score;
  }

  snapshot() {
    const vis = this.state.visibleTargets();
    const rtMap = new Map();
    for (const t of vis) rtMap.set(t.id, this.targetRuntime(t));
    const swCountOf = t => Object.entries(this.state.data.switches).filter(([sid, m]) => m && m[t.id] && this.vault.getInternal(sid)).length;
    const groups = new Map();
    for (const t of vis) {
      const gk = t.groupKey || ('solo:' + t.id);
      if (!groups.has(gk)) groups.set(gk, []);
      groups.get(gk).push(t);
    }
    const selMap = this.state.data.groupSelections || {};
    const customNames = this.state.data.groupCustomNames || {};
    const targets = [];
    for (const [gk, members] of groups.entries()) {
      const sorted = [...members].sort((a, b) => (this._variantScore(b) - this._variantScore(a)) || String(a.name).localeCompare(String(b.name), 'zh-CN'));
      const chosen = sorted.find(m => m.id === selMap[gk]) || sorted[0];
      const rt = rtMap.get(chosen.id) || this.targetRuntime(chosen);
      const groupName = customNames[gk] || chosen.groupName || chosen.name;
      const variants = sorted.map(v => ({
        id: v.id,
        label: v.variantLabel || v.partition || (v.isRootSession ? '默认会话' : '内置浏览器'),
        mode: (rtMap.get(v.id) || {}).mode || 'unknown',
        online: Boolean((rtMap.get(v.id) || {}).online),
        offlinePreferred: Boolean(v.offlinePreferred),
        offlineOnly: Boolean(v.offlineOnly),
        cookieCount: v.cookieCount,
        switchesEnabledCount: swCountOf(v),
        rootDir: v.rootDir,
        partition: v.partition || '',
        profileDir: v.profileDir || '',
      }));
      targets.push({
        id: chosen.id,
        name: groupName,
        groupKey: gk,
        groupName,
        variantCount: variants.length,
        variants,
        otherVariantsSwitches: variants.filter(v => v.id !== chosen.id).reduce((sum, v) => sum + v.switchesEnabledCount, 0),
        groupFolders: [...new Set(members.map(m => m.folderName).filter(Boolean))],
        partition: chosen.partition, profileDir: chosen.profileDir || '', folderName: chosen.folderName || '', exePath: chosen.exePath || '',
        iconUrl: `/icons/${chosen.id}.png`,
        iconColor: colorFromString(groupName), iconLetter: (groupName || 'A').replace(/[（(].*/, '').slice(0, 1),
        rootDir: chosen.rootDir, debugPort: chosen.debugPort || null, ignored: chosen.ignored, custom: Boolean(chosen.custom),
        offlinePreferred: Boolean(chosen.offlinePreferred),
        offlineOnly: Boolean(chosen.offlineOnly),
        mode: rt.mode, modeLabel: rt.label, running: rt.running, online: rt.online,
        switchesEnabledCount: swCountOf(chosen),
      });
    }
    targets.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
    const ignoredTargets = this.state.ignoredTargets().map(t => ({ id: t.id, name: t.name, groupName: t.groupName || '', variantLabel: t.variantLabel || t.partition || '默认会话', folderName: t.folderName || '', partition: t.partition, rootDir: t.rootDir, exePath: t.exePath || '' }));
    return {
      ok: true,
      version: PKG_VERSION,
      revision: this.state.revision,
      settings: this.state.data.settings,
      sites: this.vault.listPublic(),
      targets,
      ignoredTargets,
      switches: this.state.data.switches,
      cells: this.state.data.cellStatus,
      pendingCount: this.pending.size,
      updateInfo: this.updater ? this.updater.snapshot() : null,
      capture: { running: Boolean(this.capture.port) },
      extension: { recentSyncs: this.recentExtSyncs.slice(0, 5), bridgePort: this.state.data.settings.bridgePort, lastPingAt: this.extLastPingAt || null },
    };
  }

  async toggle(siteId, targetId, on, { immediateRestart = false } = {}) {
    const site = this.vault.getInternal(siteId);
    const target = this.state.getTarget(targetId);
    if (!site || !target) throw new Error('网站或目标 AI 不存在');
    const pkey = `${siteId}|${targetId}`;

    if (immediateRestart) {
      await this.adapter.connectTarget(target, { restartIfNeeded: true });
      // refresh local target reference debugPort
      target.debugPort = this.state.getTarget(targetId)?.debugPort || target.debugPort;
    }

    const prevSwitch = this.state.isSwitchOn(siteId, targetId);
    try {
      if (on) {
        const r = await this.adapter.applySite(target, site);
        this.state.setSwitch(siteId, targetId, true);
        this.state.setApplied(siteId, targetId, { appliedAt: Date.now(), keys: r.appliedKeys || [], mode: r.mode });
        this.state.setCellStatus(siteId, targetId, { state: 'ok', text: r.mode === 'online' ? '实时已生效' : '已写入', detail: `已放入 ${r.presentCount ?? r.appliedCount} 个 Cookie` });
        this.pending.delete(pkey);
      } else {
        const rec = this.state.getApplied(siteId, targetId);
        await this.adapter.revokeSite(target, site, rec ? rec.keys : undefined);
        this.state.setSwitch(siteId, targetId, false);
        this.state.clearApplied(siteId, targetId);
        this.state.setCellStatus(siteId, targetId, { state: 'off', text: '已移出', detail: '' });
        this.pending.delete(pkey);
      }
    } catch (err) {
      if (isPendingErrorCode(err.code)) {
        this.state.setSwitch(siteId, targetId, on);
        this.pending.set(pkey, { siteId, targetId });
        const detail = err.code === 'NO_PARTITION_VIEW'
          ? err.message
          : err.code === 'DB_LOCKED'
            ? (on ? 'Cookie 数据库正被占用，将在该内置浏览器关闭后自动写入。' : 'Cookie 数据库正被占用，将在该内置浏览器关闭后自动移出。')
            : target.offlineOnly
              ? (on ? '将在内置浏览器空闲退出或关闭后自动写入。' : '将在内置浏览器空闲退出或关闭后自动删除凭证。')
            : target.offlinePreferred
              ? (on ? '独立内置浏览器运行中，关闭该内置浏览器后将自动写入。' : '独立内置浏览器运行中，关闭该内置浏览器后将自动移出。')
              : (on ? '将在该 AI 关闭时自动写入；也可点“立即重启生效”。' : '将在该 AI 关闭时自动删除凭证；也可点“立即重启移出”。');
        this.state.setCellStatus(siteId, targetId, {
          state: on ? 'pending' : 'pending_off',
          text: on ? '待生效' : '待移出',
          detail,
        });
        await this.state.saveConfig();
        this.state.bump();
        return { ok: true, pending: true, message: this.state.getCellStatus(siteId, targetId).detail };
      }
      this.state.setSwitch(siteId, targetId, prevSwitch);
      this.state.setCellStatus(siteId, targetId, { state: 'error', text: '失败', detail: err.message });
      await this.state.saveConfig();
      this.state.bump();
      throw err;
    }
    this.state.revision++;
    await this.state.saveConfig();
    this.state.bump();
    return { ok: true, pending: false };
  }

  async revokeAll() {
    let ok = 0, pending = 0, failed = 0;
    for (const [siteId, map] of Object.entries(this.state.data.switches)) {
      for (const [targetId, on] of Object.entries(map || {})) {
        if (on) {
          try {
            const r = await this.toggle(siteId, targetId, false);
            if (r.pending) pending++; else ok++;
          } catch { failed++; }
        }
      }
    }
    return { ok, pending, failed };
  }

  async tick() {
    if (this.ticking) return;
    this.ticking = true;
    try {
      await this.refreshRuntimes(false);
      let changed = false;
      if (this.state.data.settings.autoApplyWhenClosed !== false) {
        for (const pkey of [...this.pending.keys()]) {
          const nextRetryAt = this.pendingRetryAt.get(pkey) || 0;
          if (Date.now() < nextRetryAt) continue;
          const item = this.pending.get(pkey);
          if (!item) continue;
          const { siteId, targetId } = item;
          const site = this.vault.getInternal(siteId);
          const target = this.state.getTarget(targetId);
          // 仅当网站或目标已被删除/忽略时才清理队列；运行中/锁占用/瞬时错误一律保留重试
          if (!site || !target || target.ignored) {
            this.pending.delete(pkey);
            this.pendingRetryAt.delete(pkey);
            changed = true;
            continue;
          }
          const wantOn = this.state.isSwitchOn(siteId, targetId);
          try {
            if (wantOn) {
              const r = await this.adapter.applySite(target, site);
              this.state.setApplied(siteId, targetId, { appliedAt: Date.now(), keys: r.appliedKeys || [], mode: r.mode });
              this.state.setCellStatus(siteId, targetId, { state: 'ok', text: r.mode === 'online' ? '实时已生效' : '已写入', detail: '已完成挂起的开启操作' });
            } else {
              const rec = this.state.getApplied(siteId, targetId);
              await this.adapter.revokeSite(target, site, rec ? rec.keys : undefined);
              this.state.clearApplied(siteId, targetId);
              this.state.setCellStatus(siteId, targetId, { state: 'off', text: '已移出', detail: '' });
            }
            this.pending.delete(pkey);
            this.pendingRetryAt.delete(pkey);
            changed = true;
          } catch (err) {
            this.pendingRetryAt.set(pkey, Date.now() + (isPendingErrorCode(err.code) ? 5000 : 15000));
            if (!isPendingErrorCode(err.code)) {
              const prev = this.state.getCellStatus(siteId, targetId);
              if (!prev || prev.state !== 'error' || prev.detail !== (err.message || '')) {
                this.state.setCellStatus(siteId, targetId, { state: 'error', text: '稍后重试', detail: err.message });
                changed = true;
              }
            }
          }
        }
      }
      const mins = Number(this.state.data.settings.autoScanMinutes || 0);
      if (mins > 0 && (!this.lastScanAt || Date.now() - this.lastScanAt > mins * 60000)) {
        await this.runScan(true);
      }
      if (changed) {
        await this.state.saveConfig();
        this.state.bump();
      }
    } finally {
      this.ticking = false;
    }
  }

  async runScan(silent = false) {
    if (this.scanning) return { ok: true, busy: true, newCount: 0 };
    this.scanning = true;
    try {
      const before = new Set(Object.keys(this.state.data.targets));
      this.lastScanAt = Date.now();
      await scanTargets(this.state);
      const after = Object.keys(this.state.data.targets);
      const newIds = after.filter(id => !before.has(id) && !this.state.data.targets[id].ignored);
      await this.ensureIcons();
      if (newIds.length || !silent) await this.refreshRuntimes(true).catch(() => {});
      if (!silent || newIds.length) this.state.bump();
      return { ok: true, total: after.length, newIds, newCount: newIds.length };
    } finally {
      this.scanning = false;
    }
  }

  async connectTargetAndApply(targetId, confirmedRestart) {
    const target = this.state.getTarget(targetId);
    if (!target) throw new Error('目标不存在');
    const r = await this.adapter.connectTarget(target, { restartIfNeeded: confirmedRestart });
    this.state.data.targets[targetId].debugPort = r.port || target.debugPort;
    await this.state.saveConfig();
    await this.refreshRuntimes(true);
    const results = [];
    for (const [siteId, map] of Object.entries(this.state.data.switches)) {
      if (map && map[targetId]) {
        try {
          const sr = await this.toggle(siteId, targetId, true);
          results.push({ siteId, ...sr });
        } catch (e) { results.push({ siteId, error: e.message }); }
      }
    }
    this.state.bump();
    return { ...r, applied: results };
  }

  async deleteSite(siteId) {
    const site = this.vault.getInternal(siteId);
    if (!site) throw new Error('网站不存在');
    const rev = await this.revokeAllForSite(siteId);
    await this.vault.remove(siteId);
    for (const tid of Object.keys(this.state.data.switches[siteId] || {})) {
      this.state.clearSwitch(siteId, tid);
    }
    delete this.state.data.switches[siteId];
    delete this.state.data.applied[siteId];
    await this.state.saveConfig();
    this.state.bump();
    return { ok: true, revokeSummary: rev };
  }

  async revokeAllForSite(siteId) {
    let revoked = 0;
    const map = this.state.data.switches[siteId] || {};
    for (const [tid, on] of Object.entries(map)) {
      if (on) {
        try { await this.toggle(siteId, tid, false); revoked++; } catch {}
      }
    }
    return revoked;
  }

  async verifySite(siteId) {
    const site = this.vault.getInternal(siteId);
    if (!site) throw new Error('网站不存在');
    const out = [];
    for (const t of this.state.visibleTargets()) {
      const isOn = this.state.isSwitchOn(siteId, t.id);
      if (!isOn && !this.state.getApplied(siteId, t.id)) continue;
      try {
        const r = await this.adapter.verifyOnTarget(t, site);
        const prev = this.state.getCellStatus(siteId, t.id);
        this.state.setCellStatus(siteId, t.id, { ...prev, detail: `验证：${r.present}/${r.total} 个 Cookie 在位` });
        out.push({ targetId: t.id, targetName: t.name, ...r });
      } catch (e) {
        out.push({ targetId: t.id, targetName: t.name, status: 'error', detail: e.message });
      }
    }
    this.state.bump();
    return out;
  }

  autostartEnabled() {
    const lnk = process.env.APPDATA + '\\Microsoft\\Windows\\Start Menu\\Programs\\Startup\\登录态网关后台.lnk';
    return fs.existsSync(lnk);
  }

  async setAgentAll(targetId, on, onlySiteIds = null) {
    const target = this.state.getTarget(targetId);
    if (!target) throw new Error('目标不存在');
    const candidates = this.vault.data.sites.filter(s => !onlySiteIds || onlySiteIds.includes(s.id));
    const todo = candidates.filter(s => on
      ? !this.state.isSwitchOn(s.id, targetId)
      : (this.state.isSwitchOn(s.id, targetId) || Boolean(this.state.getApplied(s.id, targetId))));
    if (!todo.length) return { ok: true, okCount: 0, pendingCount: 0, failedCount: 0 };

    const recMap = {};
    todo.forEach(s => { recMap[s.id] = this.state.getApplied(s.id, targetId)?.keys || []; });
    let okCount = 0, pendingCount = 0, failedCount = 0;
    try {
      const r = on
        ? await this.adapter.applySitesBatch(target, todo)
        : await this.adapter.revokeSitesBatch(target, todo, recMap);
      for (const s of todo) {
        const pkey = `${s.id}|${targetId}`;
        this.pending.delete(pkey);
        if (on) {
          this.state.setSwitch(s.id, targetId, true);
          const keys = s.cookies.map(c => ({ name: c.name, domain: c.domain, path: c.path || '/' }));
          this.state.setApplied(s.id, targetId, { appliedAt: Date.now(), keys, mode: r.mode });
          this.state.setCellStatus(s.id, targetId, { state: 'ok', text: r.mode === 'online' ? '实时已生效' : '已写入', detail: r.mode === 'online' ? '实时批量写入完成' : '已离线批量写入（重启该 AI 后读取）' });
        } else {
          this.state.setSwitch(s.id, targetId, false);
          this.state.clearApplied(s.id, targetId);
          this.state.setCellStatus(s.id, targetId, { state: 'off', text: '已移出', detail: '' });
        }
      }
      okCount = todo.length;
    } catch (err) {
      if (isPendingErrorCode(err.code)) {
        for (const s of todo) {
          const pkey = `${s.id}|${targetId}`;
          this.state.setSwitch(s.id, targetId, on);
          this.pending.set(pkey, { siteId: s.id, targetId });
          this.state.setCellStatus(s.id, targetId, { state: on ? 'pending' : 'pending_off', text: on ? '待生效' : '待移出', detail: target.offlineOnly ? '已批量加入队列，将在内置浏览器空闲退出或关闭后自动完成' : '已批量加入队列，将在该 AI 关闭时自动完成' });
        }
        pendingCount = todo.length;
      } else {
        for (const s of todo) {
          try { const r = await this.toggle(s.id, targetId, on); if (r.pending) pendingCount++; else okCount++; } catch { failedCount++; }
        }
      }
    }
    await this.state.saveConfig();
    this.state.bump();
    return { ok: true, okCount, pendingCount, failedCount };
  }

  async setGlobalAll(on) {
    let ok = 0, pending = 0;
    for (const t of this.snapshot().targets) {
      if (on) {
        const r = await this.setAgentAll(t.id, true);
        ok += r.okCount; pending += r.pendingCount;
      } else {
        const r = await this.setAgentAll(t.id, false);
        ok += r.okCount; pending += r.pendingCount;
      }
    }
    await this.state.saveConfig();
    this.state.bump();
    return { ok, pending };
  }

  async setAutoStart(enabled) {
    const startupDir = process.env.APPDATA + '\\Microsoft\\Windows\\Start Menu\\Programs\\Startup';
    const lnk = `${startupDir}\\登录态网关后台.lnk`;
    const q = s => `'${String(s).replace(/'/g, "''")}'`;
    if (enabled) {
      fs.mkdirSync(startupDir, { recursive: true });
      const installRoot = path.resolve(__dirname, '..', '..');
      const vbs = path.join(installRoot, '后台运行.vbs');
      await runPowerShell(`
$ws = New-Object -ComObject WScript.Shell
$s = $ws.CreateShortcut(${q(lnk)})
$s.TargetPath = 'wscript.exe'
$s.Arguments = ${q('"' + vbs + '"')}
$s.Save()
`);
    } else {
      await runPowerShell(`Remove-Item -LiteralPath ${q(lnk)} -Force -ErrorAction SilentlyContinue`);
    }
    return { enabled: this.autostartEnabled() };
  }
}

function colorFromString(s) {
  const palette = ['#007AFF', '#5E5CE6', '#0A84FF', '#30B0C7', '#5856D6', '#32ADE6', '#FF375F', '#FF9F0A'];
  let h = 0;
  for (const ch of String(s)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return palette[h % palette.length];
}

module.exports = { LoginHubCore };
