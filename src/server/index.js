const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { LoginHubCore } = require('./core');
const { dataDir, ensureDir, writeJsonAtomic } = require('./lib/paths');
const { runPowerShell } = require('./lib/ps');
const { fixedExtensionIdFromDir } = require('./lib/extensionId');
const { setupOneClick } = require('./lib/browserSetup');
const { ensureUiWindowOpen } = require('./lib/uiWindow');
const { buildExtensionPrompt, buildConnectPrompt } = require('./lib/aiPrompt');
const { isAutoPairOriginAllowed, isBridgeOriginAllowed } = require('./lib/autoPairPolicy');
const cryptoMod = require('node:crypto');

const uiDir = path.join(__dirname, '..', 'ui');
const STATIC_FILES = {
  '/': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/index.html': { file: 'index.html', type: 'text/html; charset=utf-8' },
  '/styles.css': { file: 'styles.css', type: 'text/css; charset=utf-8' },
  '/app.js': { file: 'app.js', type: 'application/javascript; charset=utf-8' },
};

function readBody(req, limit = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > limit) { reject(new Error('请求体过大')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { reject(new Error('JSON 格式错误')); }
    });
    req.on('error', reject);
  });
}

async function main() {
  ensureDir(dataDir);
  const core = await new LoginHubCore(dataDir).init();
  const token = crypto.randomBytes(24).toString('hex');
  let server = null;
  let cachedFixedId = undefined;
  const getFixedExtensionId = () => {
    if (cachedFixedId === undefined) cachedFixedId = fixedExtensionIdFromDir(core.resolveExtensionDir());
    return cachedFixedId;
  };

  server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const sendJson = (code, obj) => {
      res.writeHead(code, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(JSON.stringify(obj));
    };

    try {
      if (url.pathname === '/api/health') return sendJson(200, { ok: true, service: 'login-hub', name: '登录态网关' });

      // Auto-pair handshake: browser-enforced Origin header must match our fixed manifest-key extension ID
      if (url.pathname === '/api/ext/auto-pair') {
        const origin = String(req.headers.origin || '').trim();
        const expectedId = getFixedExtensionId();
        if (req.method === 'OPTIONS') {
          // Only echo Origin (and allow Private Network) when the origin is allowed by the current policy.
          if (!origin || !isAutoPairOriginAllowed(origin, core.state.data.settings, expectedId)) {
            return sendJson(403, { ok: false, error: '来源不在自动配对允许范围内，预检不放行' });
          }
          res.writeHead(204, {
            'Access-Control-Allow-Origin': origin,
            'Access-Control-Allow-Methods': 'POST, OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type',
            'Access-Control-Allow-Private-Network': 'true',
            'Vary': 'Origin',
          });
          return res.end();
        }
        if (req.method !== 'POST' || !isAutoPairOriginAllowed(origin, core.state.data.settings, expectedId)) {
          return sendJson(401, { ok: false, error: '来源扩展身份不符合当前自动配对策略' });
        }
        const bridgeUrl = `http://127.0.0.1:${server.address().port}`;
        core.extLastPingAt = Date.now();
        return sendJson(200, { ok: true, bridgeUrl, pairToken: core.extToken });
      }

      // Browser extension bridge endpoints (token + policy-checked extension origin, never arbitrary chrome-extension:// with token)
      if (url.pathname === '/api/ext/ping' || url.pathname === '/api/ext/push') {
        const origin = String(req.headers.origin || '').trim();
        const port = server.address().port;
        if (req.method === 'OPTIONS') {
          if (!isBridgeOriginAllowed(origin, core.state.data.settings, getFixedExtensionId(), port, { allowEmptyOrigin: false })) {
            return sendJson(403, { ok: false, error: '来源不在桥接允许范围内，预检不放行' });
          }
          res.writeHead(204, {
            'Access-Control-Allow-Origin': origin,
            'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type, X-Ext-Token',
            'Access-Control-Allow-Private-Network': 'true',
            'Vary': 'Origin',
          });
          return res.end();
        }
        const originOk = isBridgeOriginAllowed(origin, core.state.data.settings, getFixedExtensionId(), port, { allowEmptyOrigin: true });
        const given = Buffer.from(String(req.headers['x-ext-token'] || ''), 'utf8');
        const expected = Buffer.from(String(core.extToken || ''), 'utf8');
        const tokenOk = given.length === expected.length && given.length > 0 && crypto.timingSafeEqual(given, expected);
        if (!originOk || !tokenOk) return sendJson(401, { ok: false, error: '配对令牌无效或来源不允许' });

        if (url.pathname === '/api/ext/ping' && req.method === 'GET') {
          core.extLastPingAt = Date.now();
          return sendJson(200, { ok: true, name: '登录态网关', version: '1.0.0' });
        }
        if (url.pathname === '/api/ext/push' && req.method === 'POST') {
          const body = await readBody(req, 10 * 1024 * 1024);
          const result = await core.handleExtensionPush(body.cookies, body.reason);
          return sendJson(200, result);
        }
        return sendJson(404, { ok: false, error: '接口不存在' });
      }

      if (req.method === 'GET' && /^\/icons\/[A-Za-z0-9_-]+\.png$/.test(url.pathname)) {
        const fp = path.join(core.iconsDir, path.basename(url.pathname));
        if (!fs.existsSync(fp)) { res.writeHead(404); return res.end(); }
        res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=3600' });
        return fs.createReadStream(fp).pipe(res);
      }

      if (url.pathname.startsWith('/api/')) {
        const port = server.address().port;
        const origin = req.headers.origin;
        const originOk = !origin || origin === `http://127.0.0.1:${port}` || origin === `http://localhost:${port}`;
        if (!originOk || req.headers['x-hub-token'] !== token) {
          return sendJson(401, { ok: false, error: '未授权访问（本地令牌校验失败）' });
        }
      }

      if (url.pathname === '/api/state' && req.method === 'GET') {
        await core.refreshRuntimes(false);
        const snap = core.snapshot();
        snap.autostartEnabled = core.autostartEnabled();
        return sendJson(200, snap);
      }

      const body = req.method === 'POST' || req.method === 'PATCH' ? await readBody(req) : {};
      const match = (pattern, method) => {
        if (req.method !== method) return null;
        const keys = [];
        const rx = new RegExp('^' + pattern.replace(/:[^/]+/g, m => { keys.push(m.slice(1)); return '([^/]+)'; }) + '$');
        const m = url.pathname.match(rx);
        if (!m) return null;
        const params = {};
        keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]); });
        return params;
      };

      let m;
      if (url.pathname === '/api/toggle' && req.method === 'POST') return sendJson(200, await core.toggle(body.siteId, body.targetId, Boolean(body.on), { immediateRestart: Boolean(body.immediateRestart) }));
      if (url.pathname === '/api/revoke-all' && req.method === 'POST') return sendJson(200, await core.revokeAll());
      if (url.pathname === '/api/agent-master' && req.method === 'POST') return sendJson(200, await core.setAgentAll(body.targetId, Boolean(body.on), Array.isArray(body.siteIds) ? body.siteIds : null));
      if (url.pathname === '/api/sites/prune-trackers' && req.method === 'POST') return sendJson(200, await core.pruneTrackers({ revoke: body.revoke !== false }));
      if (url.pathname === '/api/global-master' && req.method === 'POST') return sendJson(200, await core.setGlobalAll(Boolean(body.on)));
      if (url.pathname === '/api/browsers' && req.method === 'GET') return sendJson(200, { ok: true, browsers: await core.importer.listBrowsers() });
      if (url.pathname === '/api/browser-import/prepare' && req.method === 'POST') return sendJson(200, await core.importer.prepare(body));
      if (url.pathname === '/api/browser-import/prepare-all' && req.method === 'POST') return sendJson(200, await core.importer.prepareAllDirect());
      if (url.pathname === '/api/browser-import/commit' && req.method === 'POST') {
        const items = await core.importer.commit(body);
        core.state.bump();
        return sendJson(200, { ok: true, imported: items });
      }
      if (url.pathname === '/api/browser-import/cancel' && req.method === 'POST') { return sendJson(200, { ok: true }); }
      if (url.pathname === '/api/ext/pair-info' && req.method === 'GET') return sendJson(200, { ok: true, ...core.getExtensionPairInfo(server.address().port), fixedId: fixedExtensionIdFromDir(core.resolveExtensionDir()) });
      if (url.pathname === '/api/ai-prompt' && req.method === 'POST') {
        const bridgeUrl = `http://127.0.0.1:${server.address().port}`;
        if (body.kind === 'connect-target') {
          const t = core.state.getTarget(body.targetId);
          if (!t) throw new Error('目标 AI 不存在');
          return sendJson(200, { ok: true, prompt: buildConnectPrompt({ name: t.name, exePath: t.exePath, rootDir: t.rootDir || t.userDataDir, partition: t.partition, cookieDb: t.cookieDb, debugPort: t.debugPort, bridgeUrl }) });
        }
        const def = core.importer.findDef(body.browserId || 'chrome') || core.importer.findDef('edge');
        if (!def) throw new Error('未找到目标浏览器');
        const userDataDir = (def.userDatas || []).find(p => fs.existsSync(path.join(p, 'Local State'))) || '';
        return sendJson(200, {
          ok: true,
          prompt: buildExtensionPrompt({
            browserName: def.name,
            extScheme: def.extScheme || 'chrome://extensions',
            extensionDir: core.resolveExtensionDir(),
            fixedId: fixedExtensionIdFromDir(core.resolveExtensionDir()),
            bridgeUrl,
            userDataDir,
          }),
        });
      }
      if (url.pathname === '/api/ext/one-click-setup' && req.method === 'POST') {
        const def = core.importer.findDef(body.browserId);
        if (!def) throw new Error('不支持的目标浏览器');
        const r = await setupOneClick({ def, extensionDir: core.resolveExtensionDir(), mode: body.mode || 'auto' });
        setTimeout(() => ensureUiWindowOpen(server.address().port).catch(() => {}), 1500).unref();
        return sendJson(200, r);
      }
      if (url.pathname === '/api/custom-browsers' && req.method === 'POST') {
        const name = String(body.name || '').trim();
        const exePath = String(body.exePath || '').trim();
        const userDataDir = String(body.userDataDir || '').trim();
        if (!name || !exePath || !userDataDir) throw new Error('名称、主程序路径、数据目录均为必填');
        if (!fs.existsSync(exePath)) throw new Error('主程序文件不存在，请检查路径');
        if (!fs.existsSync(userDataDir)) throw new Error('用户数据目录不存在，请检查路径');
        const list = core.state.data.customBrowsers;
        const id = body.id || 'cb_' + cryptoMod.createHash('sha1').update(exePath.toLowerCase()).digest('hex').slice(0, 10);
        const def = {
          id, name, family: body.family === 'firefox' ? 'firefox' : 'chromium',
          processName: String(body.processName || '').trim() || path.basename(exePath, '.exe'),
          exes: [exePath],
          userDatas: [userDataDir],
          extScheme: String(body.extScheme || 'chrome://extensions').trim(),
          custom: true,
        };
        const idx = list.findIndex(x => x.id === id);
        if (idx >= 0) list[idx] = def; else list.push(def);
        await core.state.saveConfig(); core.state.bump();
        return sendJson(200, { ok: true, id });
      }
      if (url.pathname === '/api/custom-browsers/remove' && req.method === 'POST') {
        core.state.data.customBrowsers = core.state.data.customBrowsers.filter(b => b.id !== body.id);
        await core.state.saveConfig(); core.state.bump();
        return sendJson(200, { ok: true });
      }
      if (url.pathname === '/api/ext/open-folder' && req.method === 'POST') return sendJson(200, await core.openExtensionFolder());
      if (url.pathname === '/api/ext/open-extensions-page' && req.method === 'POST') return sendJson(200, await core.importer.openExtensionsPageFor(body.browserId));
      if (url.pathname === '/api/scan' && req.method === 'POST') return sendJson(200, await core.runScan(false));
      if ((m = match('/api/targets/:id/connect', 'POST'))) return sendJson(200, await core.connectTargetAndApply(m.id, Boolean(body.confirmedRestart)));
      if ((m = match('/api/targets/:id/rename', 'POST'))) {
        const t = core.state.getTarget(m.id);
        if (!t) throw new Error('目标不存在');
        if (body.name && String(body.name).trim()) {
          core.state.data.targets[m.id].name = String(body.name).trim();
          core.state.data.targets[m.id].customName = true;
        }
        if (body.exePath !== undefined) core.state.data.targets[m.id].exePath = String(body.exePath).trim();
        if (t.custom) {
          const ct = core.state.data.customTargets.find(x => x.id === m.id);
          if (ct) { if (body.name) ct.name = core.state.data.targets[m.id].name; if (body.exePath !== undefined) ct.exePath = core.state.data.targets[m.id].exePath; }
        }
        await core.state.saveConfig(); core.state.bump();
        return sendJson(200, { ok: true });
      }
      if ((m = match('/api/targets/:id/ignore', 'POST'))) {
        const t = core.state.getTarget(m.id);
        if (!t) throw new Error('目标不存在');
        core.state.data.targets[m.id].ignored = Boolean(body.ignored);
        core.state.data.targets[m.id].ignoredExplicit = true;
        await core.state.saveConfig(); core.state.bump();
        await core.refreshRuntimes(true);
        return sendJson(200, { ok: true });
      }
      if (url.pathname === '/api/targets/manual' && req.method === 'POST') {
        const fsMod = require('node:fs');
        const pathMod = require('node:path');
        const rootDir = String(body.rootDir || '').trim();
        const lsPath = pathMod.join(rootDir, 'Local State');
        if (!rootDir || !fsMod.existsSync(lsPath)) throw new Error('该目录下没有 Local State 文件，请选择 AI 的数据目录（如 ...\\AppData\\Roaming\\xxx）');
        const partRoot = pathMod.join(rootDir, 'Partitions');
        const parts = fsMod.existsSync(partRoot) ? fsMod.readdirSync(partRoot, { withFileTypes: true }).filter(d => d.isDirectory() && fsMod.existsSync(pathMod.join(partRoot, d.name, 'Network', 'Cookies'))).map(d => d.name) : [];
        if (!parts.length) throw new Error('该目录 Partitions 下未找到浏览器 Cookie 数据库');
        const partName = body.partition && parts.includes(body.partition) ? body.partition : (parts.find(p => /browser/i.test(p)) || parts[0]);
        const cookieDb = pathMod.join(partRoot, partName, 'Network', 'Cookies');
        const id = 't_custom_' + require('node:crypto').createHash('sha1').update(cookieDb.toLowerCase()).digest('hex').slice(0, 10);
        const ct = {
          id, name: body.name || `自定义（${partName}）`, folderName: 'custom', rootDir, appDir: rootDir, userDataDir: rootDir,
          localStatePath: lsPath, cookieDb, partition: partName, exePath: body.exePath || '', launchArgs: [],
        };
        const idx = core.state.data.customTargets.findIndex(x => x.id === id);
        if (idx >= 0) core.state.data.customTargets[idx] = { ...core.state.data.customTargets[idx], ...ct };
        else core.state.data.customTargets.push(ct);
        core.state.data.targets[id] = { ...ct, debugPort: core.state.data.targets[id]?.debugPort || null, ignored: false };
        await core.state.saveConfig(); core.state.bump();
        await core.refreshRuntimes(true);
        return sendJson(200, { ok: true, id });
      }
      if ((m = match('/api/sites/:id/rename', 'POST'))) { await core.vault.rename(m.id, body.label); core.state.bump(); return sendJson(200, { ok: true }); }
      if ((m = match('/api/sites/:id/delete', 'POST'))) return sendJson(200, await core.deleteSite(m.id));
      if ((m = match('/api/sites/:id/verify', 'POST'))) return sendJson(200, { ok: true, results: await core.verifySite(m.id) });
      if (url.pathname === '/api/capture/open' && req.method === 'POST') return sendJson(200, await core.capture.open(body.url));
      if (url.pathname === '/api/capture/preview' && req.method === 'GET') return sendJson(200, await core.capture.preview());
      if (url.pathname === '/api/capture/import' && req.method === 'POST') {
        const items = await core.capture.importGroups(Array.isArray(body.keys) ? body.keys : [], body.labels || {}, body.mode === 'new' ? 'new' : 'merge');
        if (body.closeAfter !== false) await core.capture.close();
        core.state.bump();
        return sendJson(200, { ok: true, imported: items });
      }
      if (url.pathname === '/api/capture/close' && req.method === 'POST') return sendJson(200, await core.capture.close());
      if (url.pathname === '/api/harvest/preview' && req.method === 'POST') {
        const t = core.state.getTarget(body.targetId);
        if (!t) throw new Error('目标不存在');
        const raw = await core.adapter.harvestFromTarget(t);
        const { groupCookies } = require('./lib/siteCatalog');
        const groups = groupCookies(raw).filter(g => g.cookieCount > 0);
        return sendJson(200, { ok: true, groups: groups.map(g => ({ groupKey: g.groupKey, label: g.label, domain: g.domain, color: g.color, letter: g.letter, cookieCount: g.cookieCount })) });
      }
      if (url.pathname === '/api/harvest/import' && req.method === 'POST') {
        const t = core.state.getTarget(body.targetId);
        if (!t) throw new Error('目标不存在');
        const raw = await core.adapter.harvestFromTarget(t);
        const imported = await core.vault.upsertFromCookies(raw, { groupKeyFilter: Array.isArray(body.keys) ? body.keys : [], labels: body.labels || {}, mode: body.mode === 'new' ? 'new' : 'merge' });
        core.state.bump();
        return sendJson(200, { ok: true, imported });
      }
      if (url.pathname === '/api/settings' && req.method === 'POST') {
        const s = core.state.updateSettings(body);
        if (Array.isArray(body.extraScanRoots)) core.runScan(true).catch(() => {});
        return sendJson(200, { ok: true, settings: s });
      }
      if (url.pathname === '/api/autostart' && req.method === 'POST') return sendJson(200, { ok: true, ...(await core.setAutoStart(Boolean(body.enabled))) });
      if (url.pathname === '/api/diagnostics' && req.method === 'GET') {
        const snap = core.snapshot();
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': 'attachment; filename="login-hub-diagnostics.json"' });
        return res.end(JSON.stringify({ ...snap, note: '脱敏诊断报告，不含任何 Cookie 值' }, null, 2));
      }
      if (url.pathname === '/api/shutdown' && req.method === 'POST') {
        sendJson(200, { ok: true });
        setTimeout(() => shutdown(0), 150);
        return;
      }

      if (req.method === 'GET' && STATIC_FILES[url.pathname]) {
        const spec = STATIC_FILES[url.pathname];
        const fp = path.join(uiDir, spec.file);
        if (!fs.existsSync(fp)) return sendJson(404, { ok: false, error: '文件不存在' });
        res.writeHead(200, {
          'Content-Type': spec.type,
          'Cache-Control': 'no-cache',
          'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; script-src 'self'; connect-src 'self'",
          'X-Frame-Options': 'DENY',
        });
        return fs.createReadStream(fp).pipe(res);
      }

      return sendJson(404, { ok: false, error: '接口不存在' });
    } catch (err) {
      const code = err.code === 'NEED_CONFIRM_RESTART' ? 409 : 400;
      return sendJson(code, { ok: false, error: err.message || String(err), code: err.code || 'ERROR' });
    }
  });

  const preferredPort = Number(process.env.LOGIN_HUB_PORT || core.state.data.settings.bridgePort || 18765);
  const onListening = () => {
    const port = server.address().port;
    if (port !== core.state.data.settings.bridgePort && !process.env.LOGIN_HUB_PORT) {
      core.state.updateSettings({ bridgePort: port });
    }
    writeJsonAtomic(path.join(dataDir, 'runtime.json'), { pid: process.pid, port, token, startedAt: Date.now() });
    console.log(`login-hub listening on http://127.0.0.1:${port} (data: ${dataDir})`);
  };
  server.on('listening', onListening);
  let fellBack = false;
  server.on('error', err => {
    if (err && err.code === 'EADDRINUSE' && !fellBack && !process.env.LOGIN_HUB_PORT) {
      fellBack = true;
      server.listen(0, '127.0.0.1');
    } else {
      console.error('login-hub listen error:', err.message);
      process.exit(1);
    }
  });
  server.listen(preferredPort, '127.0.0.1');

  let shutting = false;
  function shutdown(code) {
    if (shutting) return;
    shutting = true;
    try { clearInterval(core.timer); } catch {}
    try { core.dpapi.dispose(); } catch {}
    try {
      const rt = path.join(dataDir, 'runtime.json');
      if (fs.existsSync(rt)) {
        const j = JSON.parse(fs.readFileSync(rt, 'utf8'));
        if (j.pid === process.pid) fs.unlinkSync(rt);
      }
    } catch {}
    try { server.close(() => process.exit(code)); } catch { process.exit(code); }
    setTimeout(() => process.exit(code), 1500).unref();
  }

  process.on('SIGINT', () => shutdown(0));
  process.on('SIGTERM', () => shutdown(0));
  process.on('uncaughtException', err => { console.error('uncaughtException:', err.message); });
}

main().catch(err => { console.error('login-hub failed to start:', err); process.exit(1); });
