const fs = require('node:fs');
const processCtl = require('./processCtl');
const sqliteStore = require('./sqliteStore');
const { CdpClient, isPortCdp, getVersion } = require('./cdp');
const { normalizeCookie } = require('./siteCatalog');

function cleanCdpCookie(c) {
  const out = {
    name: c.name,
    value: String(c.value),
    domain: c.domain,
    path: c.path || '/',
    secure: Boolean(c.secure),
    httpOnly: Boolean(c.httpOnly),
    sameSite: c.sameSite || 'Lax',
  };
  if (out.sameSite === 'None') out.secure = true;
  if (c.expires && c.expires > 0) out.expires = Math.floor(c.expires);
  if (c.priority) out.priority = c.priority;
  return out;
}

class Adapter {
  constructor({ dpapi, state }) {
    this.dpapi = dpapi;
    this.state = state;
    this.keyCache = new Map();
    this.targetWsCache = new Map();
    this.locks = new Map();
  }

  async withLock(key, fn) {
    while (this.locks.get(key)) await this.locks.get(key);
    let done;
    const p = new Promise(r => { done = r; });
    this.locks.set(key, p);
    try { return await fn(); } finally { this.locks.delete(key); done(); }
  }

  async aesKeyFor(target) {
    const file = target.localStatePath;
    if (!file || !fs.existsSync(file)) return null;
    const mtime = fs.statSync(file).mtimeMs;
    const cached = this.keyCache.get(file);
    if (cached && cached.mtime === mtime) return cached.key;
    const obj = JSON.parse(fs.readFileSync(file, 'utf8'));
    const key = await this.dpapi.keyFromLocalState(obj);
    this.keyCache.set(file, { mtime, key });
    return key;
  }

  async runtime(target, opts = {}) {
    // 调试端口能响应即视为在线，避免进程快照缓存滞后把在线目标误判为未运行
    if (!target.offlineOnly && target.debugPort && await isPortCdp(target.debugPort)) {
      return { mode: 'online', label: '实时控制已连接', running: true, online: true };
    }
    const procs = opts.procs || null;
    let running = false;
    if (target.runtimeProcessNames && target.runtimeProcessNames.length) {
      // 独立引擎进程（如 OpenCode 的 opencode-browser-engine.exe）：只跟踪引擎进程，常驻主程序不算运行中
      running = procs
        ? processCtl.selectRuntimeProcesses(procs, target).length > 0
        : await processCtl.isRuntimeRunning(target);
    } else if (procs) {
      running = processCtl.selectTargetProcesses(procs, target).length > 0;
    } else {
      running = await processCtl.isRunning(target);
    }
    if (!running) {
      // 兜底：部分独立引擎子进程以更高权限运行（普通权限 CIM 读不到命令行）或短暂抖动，
      // 但 Cookies 文件处于 Windows 独占锁（EBUSY）——说明它确实正在使用，按“运行中未接入”走待生效，不误报“未运行”。
      try {
        const fd = fs.openSync(target.cookieDb, 'r');
        fs.closeSync(fd);
      } catch (e) {
        if (e && e.code === 'EBUSY') {
          return {
            mode: 'running_uncontrolled',
            label: target.offlineOnly ? '内置浏览器占用中（关闭后自动写入）' : (target.offlinePreferred ? '内置浏览器占用中（关闭后自动写入）' : '运行中（未接入实时控制）'),
            running: true, online: false, lockedOnly: true,
          };
        }
      }
      return {
        mode: 'closed',
        label: target.offlineOnly ? '未运行（支持离线直写）' : (target.offlinePreferred ? '内置浏览器已关闭（可离线直写）' : '未运行（支持离线直写）'),
        running: false, online: false,
      };
    }
    return {
      mode: 'running_uncontrolled',
      label: target.offlineOnly ? '内置浏览器运行中（空闲退出后自动写入）' : (target.offlinePreferred ? '内置浏览器运行中（关闭后自动写入）' : '运行中（未接入实时控制）'),
      running: true, online: false,
    };
  }

  async findPartitionPage(target, hintDomains = []) {
    const cacheKey = target.id + ':' + target.debugPort;
    const cachedWs = this.targetWsCache.get(cacheKey);
    const tryWs = async (wsUrl) => {
      const client = await CdpClient.connect(wsUrl);
      try {
        await client.send('Network.enable');
        return client;
      } catch (e) { client.close(); throw e; }
    };
    if (cachedWs) {
      try { return await tryWs(cachedWs); } catch { this.targetWsCache.delete(cacheKey); }
    }

    const { listTargets } = require('./cdp');
    const candidates = (await listTargets(target.debugPort)).filter(t =>
      (t.type === 'page' || t.type === 'webview') && t.webSocketDebuggerUrl && !String(t.url).startsWith('devtools://')
    );

    const domainSet = new Set();
    for (const d of hintDomains) if (d) domainSet.add(String(d).replace(/^\./, '').toLowerCase());
    try { for (const d of sqliteStore.sampleDomains(target.cookieDb, 20)) if (d) domainSet.add(String(d).toLowerCase()); } catch {}
    const domains = [...domainSet];

    for (const t of candidates) {
      const client = await CdpClient.connect(t.webSocketDebuggerUrl).catch(() => null);
      if (!client) continue;
      try {
        await client.send('Network.enable');
        let jar = null;
        try {
          const r = await client.send('Network.getAllCookies', {}, 4000);
          if (Array.isArray(r.cookies)) jar = r.cookies;
        } catch {}

        let matched = false;
        if (jar) {
          const bare = new Set(jar.map(c => String(c.domain).replace(/^\./, '').toLowerCase()));
          for (const d of domains) {
            if ([...bare].some(h => h === d || h.endsWith('.' + d))) { matched = true; break; }
          }
          if (!matched && domains.length === 0) {
            // Empty partition DB: accept if this candidate has non-empty jar cookies for its own page origin
            const url = String(t.url || '');
            if (/^https?:/.test(url)) {
              const host = new URL(url).hostname.toLowerCase();
              matched = [...bare].some(h => host === h || host.endsWith('.' + h) || h.endsWith('.' + host));
            }
          }
        } else {
          const probeUrls = domains.slice(0, 12).map(d => 'https://' + d + '/');
          if (String(t.url || '').startsWith('http')) probeUrls.unshift(new URL(t.url).origin + '/');
          for (const u of probeUrls.slice(0, 12)) {
            const r = await client.send('Network.getCookies', { urls: [u] });
            if ((r.cookies || []).length > 0) { matched = true; break; }
          }
        }

        if (matched) {
          this.targetWsCache.set(cacheKey, t.webSocketDebuggerUrl);
          return client;
        }
      } catch {}
      client.close();
    }
    const err = new Error('暂未找到该内置浏览器已打开的页面。你可以先在该 AI 里打开一次内置浏览器，或关闭该 AI 让网关自动离线写入。');
    err.code = 'NO_PARTITION_VIEW';
    throw err;
  }

  async applySite(target, site) {
    return this.withLock(`t:${target.id}`, async () => {
      const rt = await this.runtime(target);
      if (rt.mode === 'online') {
        const client = await this.findPartitionPage(target, [site.domain]);
        try {
          const params = site.cookies.map(normalizeCookie).map(cleanCdpCookie);
          if (!params.length) throw new Error('该网站保险库内没有 Cookie');
          const res = await client.send('Network.setCookies', { cookies: params });
          if (res && Array.isArray(res.results) && res.results.some(r => r && r.success === false)) {
            throw new Error('部分 Cookie 被 Chromium 拒绝写入（请检查 SameSite 与安全标记）');
          }
          const check = await client.send('Network.getAllCookies', {});
          const jar = (check.cookies || []).map(c => ({ name: c.name, domain: String(c.domain || '').replace(/^\./, '').toLowerCase() }));
          const present = site.cookies.filter(c => {
            const wantDom = c.domain.replace(/^\./, '').toLowerCase();
            return jar.some(j => j.name === c.name && (j.domain === wantDom || j.domain.endsWith('.' + wantDom)));
          }).length;
          const appliedKeys = site.cookies.map(c => ({ name: c.name, domain: c.domain, path: c.path || '/' }));
          return { ok: true, mode: 'online', appliedCount: params.length, presentCount: present, appliedKeys };
        } finally {
          client.close();
        }
      }
      if (rt.mode === 'closed') {
        const aesKey = await this.aesKeyFor(target);
        const r = sqliteStore.applyOffline(target.cookieDb, site.cookies, aesKey);
        return { ok: true, ...r, presentCount: r.appliedCount };
      }
      const err = new Error('RUNNING_UNCONTROLLED');
      err.code = 'RUNNING_UNCONTROLLED';
      throw err;
    });
  }

  async applySitesBatch(target, sites) {
    return this.withLock(`t:${target.id}`, async () => {
      const list = (sites || []).filter(s => s && s.cookies && s.cookies.length);
      if (!list.length) return { ok: true, mode: 'offline', appliedCount: 0 };
      const rt = await this.runtime(target);
      if (rt.mode === 'online') {
        const client = await this.findPartitionPage(target, list.map(s => s.domain));
        let total = 0;
        try {
          const params = list.flatMap(s => s.cookies.map(normalizeCookie).map(cleanCdpCookie));
          if (params.length) {
            const res = await client.send('Network.setCookies', { cookies: params });
            if (res && Array.isArray(res.results) && res.results.some(r => r && r.success === false)) {
              throw new Error('部分 Cookie 被 Chromium 拒绝写入（请检查 SameSite 与安全标记）');
            }
            total = params.length;
          }
          return { ok: true, mode: 'online', appliedCount: total };
        } finally {
          client.close();
        }
      }
      if (rt.mode === 'closed') {
        const aesKey = await this.aesKeyFor(target);
        const all = list.flatMap(s => s.cookies);
        const r = sqliteStore.applyOffline(target.cookieDb, all, aesKey);
        return { ok: true, mode: 'offline', appliedCount: r.appliedCount };
      }
      const err = new Error('RUNNING_UNCONTROLLED');
      err.code = 'RUNNING_UNCONTROLLED';
      throw err;
    });
  }

  async revokeSitesBatch(target, sites, recordedBySite = {}) {
    return this.withLock(`t:${target.id}`, async () => {
      const tuples = [];
      for (const s of sites || []) {
        const keys = recordedBySite[s.id]?.length ? recordedBySite[s.id] : s.cookies.map(c => ({ name: c.name, domain: c.domain, path: c.path || '/' }));
        tuples.push(...keys);
      }
      if (!tuples.length) return { ok: true, mode: 'offline', removedCount: 0 };
      const rt = await this.runtime(target);
      if (rt.mode === 'online') {
        const client = await this.findPartitionPage(target, (sites || []).map(s => s.domain));
        try {
          for (const t of tuples) await client.send('Network.deleteCookies', { name: t.name, domain: t.domain, path: t.path || '/' });
          return { ok: true, mode: 'online', removedCount: tuples.length };
        } finally {
          client.close();
        }
      }
      if (rt.mode === 'closed') {
        const r = sqliteStore.revokeOffline(target.cookieDb, tuples);
        return { ok: true, mode: 'offline', ...r };
      }
      const err = new Error('RUNNING_UNCONTROLLED');
      err.code = 'RUNNING_UNCONTROLLED';
      throw err;
    });
  }

  async revokeSite(target, site, recordedKeys) {
    return this.withLock(`t:${target.id}`, async () => {
      const tuples = recordedKeys?.length ? recordedKeys : site.cookies.map(c => ({ name: c.name, domain: c.domain, path: c.path || '/' }));
      const rt = await this.runtime(target);
      if (rt.mode === 'online') {
        const client = await this.findPartitionPage(target, site.domain ? [site.domain] : []);
        try {
          for (const t of tuples) {
            await client.send('Network.deleteCookies', { name: t.name, domain: t.domain, path: t.path || '/' });
          }
          return { ok: true, mode: 'online', removedCount: tuples.length };
        } finally {
          client.close();
        }
      }
      if (rt.mode === 'closed') {
        const r = sqliteStore.revokeOffline(target.cookieDb, tuples);
        return { ok: true, ...r };
      }
      const err = new Error('RUNNING_UNCONTROLLED');
      err.code = 'RUNNING_UNCONTROLLED';
      throw err;
    });
  }

  async verifyOnTarget(target, site) {
    const rt = await this.runtime(target);
    const tuples = site.cookies.map(c => ({ name: c.name, domain: c.domain, path: c.path || '/' }));
    if (rt.mode === 'online') {
      const client = await this.findPartitionPage(target, [site.domain]);
      try {
        const r = await client.send('Network.getAllCookies', {});
        const jar = (r.cookies || []).map(c => ({ name: c.name, domain: String(c.domain || '').replace(/^\./, '').toLowerCase(), path: c.path || '/' }));
        const wantDomains = new Set(site.cookies.map(c => c.domain.replace(/^\./, '').toLowerCase()));
        const hit = site.cookies.filter(c => {
          const wantDom = c.domain.replace(/^\./, '').toLowerCase();
          return jar.some(j => j.name === c.name && (j.domain === wantDom || j.domain.endsWith('.' + wantDom)) && wantDomains.has(wantDom));
        }).length;
        return { mode: 'online', present: hit, total: site.cookies.length, status: hit > 0 ? 'ok' : 'missing' };
      } finally {
        client.close();
      }
    }
    if (rt.mode === 'closed') {
      const present = sqliteStore.countKeysPresentOffline(target.cookieDb, tuples);
      return { mode: 'offline', present, total: tuples.length, status: present > 0 ? 'ok' : 'missing' };
    }
    return { mode: 'running_uncontrolled', present: 0, total: tuples.length, status: 'unknown' };
  }

  async connectTarget(target, { restartIfNeeded = false } = {}) {
    if (target.offlineOnly) {
      const err = new Error('该内置浏览器由独立浏览器引擎承载，暂不支持接入实时控制；关闭内置浏览器或等待其空闲退出后会自动离线写入。');
      err.code = 'OFFLINE_ONLY';
      throw err;
    }
    if (target.offlinePreferred) {
      const err = new Error('该内置浏览器是独立内核（由宿主 AI 按需拉起），不能用重启主程序的方式接入实时控制。请直接在开关页打开需要的网站开关——它们会进入「待生效」队列，当你在该 AI 里关闭内置浏览器（或退出该 AI）后会自动写入。若仍未生效，可点「交给 AI 排查」。');
      err.code = 'OFFLINE_PREFERRED';
      throw err;
    }
    const { findFreePort } = require('./cdp');
    if (!target.exePath) throw new Error('未找到主程序 exe，请先手动指定');
    const allTargets = this.state && this.state.data && this.state.data.targets ? Object.values(this.state.data.targets) : [];
    const usedPorts = new Set(allTargets.filter(t => t && t.id !== target.id && t.debugPort).map(t => Number(t.debugPort)));
    let port = Number(target.debugPort) || 0;
    if (!port || usedPorts.has(port)) {
      port = await findFreePort(9310, 9499, [...usedPorts]);
      this.state.setTargetDebugPort(target.id, port);
    }
    target.debugPort = port;
    const rt = await this.runtime(target);
    if (rt.mode === 'online') return { ok: true, alreadyConnected: true, port };
    if (rt.mode === 'running_uncontrolled' && !restartIfNeeded) {
      const err = new Error('该 AI 当前正在运行但未开启内部控制端口。接入实时控制需要关闭并重启它一次；你也可以选择“不重启，等它关闭后自动生效”。');
      err.code = 'NEED_CONFIRM_RESTART';
      throw err;
    }
    if (rt.mode === 'running_uncontrolled') {
      await processCtl.closeGracefully(target, { timeoutMs: 12000, forceAfter: true });
      let left = await processCtl.findTargetProcesses(target, { force: true });
      if (left.length) {
        await new Promise(r => setTimeout(r, 800));
        await processCtl.closeGracefully(target, { timeoutMs: 4000, forceAfter: true });
        left = await processCtl.findTargetProcesses(target, { force: true });
      }
      if (left.length) {
        const err = new Error(`无法关闭「${target.name || '该 AI'}」：它可能正以管理员权限运行，而网关当前是普通权限（Windows 不允许普通权限结束管理员进程），因此没法重启它来开启实时控制。解决办法：① 完全退出该应用（含托盘图标）后，用普通方式重新打开它（不要选“以管理员身份运行”），再回来点接入；② 或者以管理员身份运行「登录态网关」后再点接入。也可以直接使用“关闭后自动写入”的离线方式，功能完全够用。`);
        err.code = 'TARGET_ELEVATED_OR_LOCKED';
        throw err;
      }
    }
    try {
      await processCtl.launch(target, { debugPort: port });
    } catch (e) {
      const err = new Error(`无法启动「${target.name || '该 AI'}」并附加调试端口：${e.message || e}。如果该应用需要管理员权限，请以管理员身份运行网关，或改用关闭后自动写入。`);
      err.code = 'LAUNCH_FAILED';
      throw err;
    }
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 600));
      if (await isPortCdp(port)) return { ok: true, port };
    }
    let restored = false;
    try {
      if (!(await processCtl.isRunning(target))) {
        await processCtl.launch(target, {});
        restored = true;
      }
    } catch {}
    const err = new Error(`重启后未检测到内部控制端口（该应用可能不支持调试参数或启动器未转发）。${restored ? '已为你正常重新打开该应用；' : ''}你也可以使用“关闭后自动写入”的离线方式。`);
    err.code = 'CDP_START_TIMEOUT';
    throw err;
  }

  async harvestFromTarget(target) {
    const rt = await this.runtime(target);
    if (rt.mode === 'online') {
      const client = await this.findPartitionPage(target);
      try {
        const r = await client.send('Storage.getCookies', {});
        if (r.cookies && r.cookies.length) return r.cookies;
        const r2 = await client.send('Network.getAllCookies', {});
        return r2.cookies || [];
      } finally {
        client.close();
      }
    }
    if (rt.mode === 'closed') {
      const aesKey = await this.aesKeyFor(target);
      return sqliteStore.readAllCookiesPlain(target.cookieDb, aesKey);
    }
    const err = new Error('该 AI 正在运行但未接入实时控制，暂时无法读取其内置浏览器 Cookie');
    err.code = 'RUNNING_UNCONTROLLED';
    throw err;
  }

  async disconnectTarget(target) {
    this.targetWsCache.delete(target.id + ':' + target.debugPort);
    return { ok: true };
  }
}

module.exports = { Adapter, cleanCdpCookie };
