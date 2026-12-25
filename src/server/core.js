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
    this.pending = new Map();
    this.scanning = false;
    this.ticking = false;
    this.runtimeRefreshing = null;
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
              if (err.code === 'RUNNING_UNCONTROLLED' || err.code === 'NO_PARTITION_VIEW') {
                this.pending.set(pkey, { siteId: sid, targetId: target.id });
                this.state.setCellStatus(sid, target.id, { state: 'pending', text: '待更新', detail: '新 Cookie 已入保险库，目标关闭后将自动更新' });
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

  restorePendingFromState() {
    this.pending.clear();
    const targets = this.state.data.targets || {};
    for (const [key, status] of Object.entries(this.state.data.cellStatus || {})) {
      if (!status || (status.state !== 'pending' && status.state !== 'pending_off')) continue;
      const sep = key.indexOf('|');
      if (sep <= 0) continue;
      const siteId = key.slice(0, sep);
      const targetId = key.slice(sep + 1);
      const target = targets[targetId];
      if (!target || target.ignored || !this.vault.getInternal(siteId)) continue;
      this.pending.set(key, { siteId, targetId });
    }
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
    this.restorePendingFromState();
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
    return this;
  }

  async refreshRuntimes(force = false) {
    if (!force && Date.now() - this.runtimeCacheAt < 5000) return this.runtimeCache;
    if (this.runtimeRefreshing) {
      // 等待正在进行的刷新完成，避免并发请求返回旧缓存后被 targetRuntime 误判为“未知/未运行”
      await this.runtimeRefreshing.catch(() => {});
      if (!force) return this.runtimeCache;
    }
    const task = (async () => {
      const procs = await processCtl.listProcesses(true);
      const map = new Map();
      for (const t of this.state.visibleTargets()) {
        try {
          map.set(t.id, await this.adapter.runtime(t, { procs }));
        } catch {
          map.set(t.id, { mode: 'closed', label: '状态未知', running: false, online: false });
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
    // 只要曾经成功探测过就返回最近一次结果；刷新失败或进行中时保持状态稳定，避免误显示“未运行”
    if (this.runtimeCache.has(t.id)) return this.runtimeCache.get(t.id);
    return { mode: 'unknown', label: '检测中', running: false, online: false };
  }

  snapshot() {
    const targets = this.state.visibleTargets().map(t => {
      const rt = this.targetRuntime(t);
      return {
        id: t.id, name: t.name, partition: t.partition, exePath: t.exePath || '',
        iconUrl: `/icons/${t.id}.png`,
        iconColor: colorFromString(t.name), iconLetter: (t.name || 'A').replace(/[（(].*/, '').slice(0, 1),
        rootDir: t.rootDir, debugPort: t.debugPort || null, ignored: t.ignored, custom: Boolean(t.custom),
        mode: rt.mode, modeLabel: rt.label, running: rt.running, online: rt.online,
        switchesEnabledCount: Object.entries(this.state.data.switches).filter(([sid, m]) => m && m[t.id] && this.vault.getInternal(sid)).length,
      };
    });
    const ignoredTargets = this.state.ignoredTargets().map(t => ({ id: t.id, name: t.name, partition: t.partition, rootDir: t.rootDir, exePath: t.exePath || '' }));
    return {
      ok: true,
      revision: this.state.revision,
      settings: this.state.data.settings,
      sites: this.vault.listPublic(),
      targets,
      ignoredTargets,
      switches: this.state.data.switches,
      cells: this.state.data.cellStatus,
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
      if (err.code === 'RUNNING_UNCONTROLLED' || err.code === 'NO_PARTITION_VIEW') {
        this.state.setSwitch(siteId, targetId, on);
        this.pending.set(pkey, { siteId, targetId });
        this.state.setCellStatus(siteId, targetId, {
          state: on ? 'pending' : 'pending_off',
          text: on ? '待生效' : '待移出',
          detail: err.code === 'NO_PARTITION_VIEW' ? err.message : (on ? '将在该 AI 关闭时自动写入；也可点“立即重启生效”。' : '将在该 AI 关闭时自动删除凭证；也可点“立即重启移出”。'),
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
          const { siteId, targetId } = this.pending.get(pkey);
          const site = this.vault.getInternal(siteId);
          const target = this.state.getTarget(targetId);
          if (!site || !target) { this.pending.delete(pkey); continue; }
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
            changed = true;
          } catch (err) {
            if (err.code !== 'RUNNING_UNCONTROLLED' && err.code !== 'NO_PARTITION_VIEW') {
              this.state.setCellStatus(siteId, targetId, { state: 'error', text: '执行失败', detail: err.message });
              this.pending.delete(pkey);
              changed = true;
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
      if (err.code === 'RUNNING_UNCONTROLLED' || err.code === 'NO_PARTITION_VIEW') {
        for (const s of todo) {
          const pkey = `${s.id}|${targetId}`;
          this.state.setSwitch(s.id, targetId, on);
          this.pending.set(pkey, { siteId: s.id, targetId });
          this.state.setCellStatus(s.id, targetId, { state: on ? 'pending' : 'pending_off', text: on ? '待生效' : '待移出', detail: '已批量加入队列，将在该 AI 关闭时自动完成' });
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
    for (const t of this.state.visibleTargets()) {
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
