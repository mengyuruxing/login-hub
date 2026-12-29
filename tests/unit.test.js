const test = require('node:test');
const assert = require('node:assert/strict');
const { encryptV10, decryptV10, toChromeTime, DpapiWorker } = require('../src/server/lib/cryptoV10');
const { rootDomain, siteInfoForHost, groupCookies, matchCookiesToGroup, normalizeCookie } = require('../src/server/lib/siteCatalog');
const { cleanCdpCookie } = require('../src/server/lib/adapter');

test('v10 AES-GCM encrypt/decrypt roundtrip', () => {
  const key = Buffer.alloc(32, 7);
  for (const text of ['hello', '中文 Cookie 值 123', '', 'a'.repeat(5000)]) {
    const enc = encryptV10(text, key);
    assert.equal(enc.subarray(0, 3).toString('ascii'), 'v10');
    assert.equal(decryptV10(enc, key), text);
  }
  const bad = encryptV10('abc', key);
  bad[bad.length - 1] ^= 1;
  assert.throws(() => decryptV10(bad, key));
});

test('Chromium timestamp conversion', () => {
  const nowMs = Date.now();
  const ct = toChromeTime(nowMs);
  assert.ok(typeof ct === 'bigint');
  assert.equal(toChromeTime(0), 0n);
});

test('site domain grouping and recognition', () => {
  assert.equal(rootDomain('space.bilibili.com'), 'bilibili.com');
  assert.equal(rootDomain('mail.qq.com'), 'qq.com');
  assert.equal(rootDomain('a.b.changjiang.yuketang.com.cn'), 'yuketang.com.cn');

  const infoBili = siteInfoForHost('space.bilibili.com');
  assert.equal(infoBili.shortLabel, 'B站');

  const groups = groupCookies([
    { domain: '.bilibili.com', name: 'SESSDATA', value: 'secret1' },
    { domain: 'api.bilibili.com', name: 'sid', value: 's2' },
    { domain: 'mail.qq.com', name: 'qm_sess', value: 'qqval' },
    { domain: '.qq.com', name: 'skey', value: 'qqval2' },
    { domain: '.custom-example.org', name: 'token', value: 'v' },
  ]);
  const bili = groups.find(g => g.shortLabel === 'B站');
  assert.ok(bili);
  assert.equal(bili.cookieCount, 2);
  assert.ok(groups.some(g => g.label === 'QQ邮箱' && g.domain === 'mail.qq.com'));
  assert.ok(groups.some(g => g.domain === 'custom-example.org' && g.label === 'Custom-example'));

  const biliCookies = matchCookiesToGroup(groups.flatMap(g => g.cookies), bili);
  assert.equal(biliCookies.length, 2);
});

test('normalizeCookie handles CDP and sqlite timestamp forms and SameSiteNone secure', () => {
  const c = normalizeCookie({ domain: '.x.com', name: 'n', value: 'v', expires_utc: 13390000000000000, sameSite: -1 });
  assert.equal(c.sameSite, 'None');
  assert.ok(c.expires > 1700000000);
  const cdp = cleanCdpCookie(c);
  assert.equal(cdp.secure, true);
  assert.equal(cdp.sameSite, 'None');
});

test('DPAPI worker protect/unprotect roundtrip (real Windows DPAPI)', async t => {
  const dp = new DpapiWorker();
  t.after(() => dp.dispose());
  const blob = Buffer.from('加密保险库测试字符串🔒');
  const enc = await dp.protect(blob);
  assert.ok(enc && enc.length > 100);
  const dec = await dp.unprotect(enc);
  assert.equal(dec.toString('utf8'), blob.toString('utf8'));
  assert.notEqual(Buffer.compare(enc, blob), 0);
});

test('extension shared helpers: loopback enforcement & pairing & whitelist', () => {
  const shared = require('../extension/shared.js');
  assert.throws(() => shared.normalizeBridgeUrl('http://evil.example.com:8080'));
  assert.throws(() => shared.normalizeBridgeUrl('https://127.0.0.1:8080'));
  assert.equal(shared.normalizeBridgeUrl('127.0.0.1:18765'), 'http://127.0.0.1:18765');

  const pair = shared.parsePairString('LOGINHUB|18765|abcdef1234567890abcdef');
  assert.equal(pair.bridgeUrl, 'http://127.0.0.1:18765');
  assert.equal(pair.pairToken, 'abcdef1234567890abcdef');

  const cookies = [
    { domain: '.bilibili.com', name: 'SESSDATA', value: 'a' },
    { domain: 'api.bilibili.com', name: 'b', value: 'b' },
    { domain: '.qq.com', name: 'c', value: 'c' },
  ];
  assert.equal(shared.filterCookiesByScope(cookies, 'whitelist', []).length, 0);
  const filtered = shared.filterCookiesByScope(cookies, 'whitelist', ['bilibili.com']);
  assert.equal(filtered.length, 2);
  assert.equal(shared.filterCookiesByScope(cookies, 'all', []).length, 3);
});

test("fixed extension ID from manifest key is deterministic", () => {
  const { fixedExtensionIdFromDir } = require("../src/server/lib/extensionId");
  const id = fixedExtensionIdFromDir(require("path").join(__dirname, "..", "extension"));
  assert.ok(id && id.length === 32 && /^[a-p]+$/.test(id));
});

test("auto-pair policy: fixed-only by default, explicit opt-in for loose modes, web origins always blocked", () => {
  const { isAutoPairOriginAllowed, isBridgeOriginAllowed } = require("../src/server/lib/autoPairPolicy");
  const fixedId = "baghapahpcmigfjebbhimncecidhhlnn";
  const otherExt = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";
  for (const policy of ["any-extension", "fixed-only", "allowlist"]) {
    assert.equal(isAutoPairOriginAllowed("https://evil.com", { autoPairPolicy: policy, allowedExtensionIds: [] }, fixedId), false);
    assert.equal(isAutoPairOriginAllowed("http://127.0.0.1:8080", { autoPairPolicy: policy }, fixedId), false);
    assert.equal(isAutoPairOriginAllowed("chrome-extension://baghapahpcmigfjebbhimncecidhhlnn/extra", { autoPairPolicy: policy }, fixedId), false);
  }
  // Default when settings omit policy must be fixed-only
  assert.equal(isAutoPairOriginAllowed(otherExt, {}, fixedId), false);
  assert.equal(isAutoPairOriginAllowed("chrome-extension://" + fixedId, {}, fixedId), true);
  assert.equal(isAutoPairOriginAllowed(otherExt, { autoPairPolicy: "any-extension" }, fixedId), true);
  assert.equal(isAutoPairOriginAllowed("moz-extension://moz-123-id", { autoPairPolicy: "any-extension" }, fixedId), true);
  assert.equal(isAutoPairOriginAllowed(otherExt, { autoPairPolicy: "fixed-only" }, fixedId), false);
  assert.equal(isAutoPairOriginAllowed(otherExt, { autoPairPolicy: "allowlist", allowedExtensionIds: ["abcdefghijklmnopabcdefghijklmnop"] }, fixedId), true);

  // Push/ping origin check: arbitrary chrome-extension:// is NOT enough even with valid token
  const fixedOrigin = "chrome-extension://" + fixedId;
  assert.equal(isBridgeOriginAllowed(otherExt, {}, fixedId, 18765, { allowEmptyOrigin: true }), false);
  assert.equal(isBridgeOriginAllowed(otherExt, { autoPairPolicy: "fixed-only" }, fixedId, 18765, { allowEmptyOrigin: true }), false);
  assert.equal(isBridgeOriginAllowed(fixedOrigin, {}, fixedId, 18765, { allowEmptyOrigin: true }), true);
  assert.equal(isBridgeOriginAllowed("https://evil.com", { autoPairPolicy: "any-extension" }, fixedId, 18765, { allowEmptyOrigin: true }), false);
  assert.equal(isBridgeOriginAllowed("http://127.0.0.1.evil.com:18765", {}, fixedId, 18765, { allowEmptyOrigin: true }), false);
  assert.equal(isBridgeOriginAllowed("http://127.0.0.1:9999", {}, fixedId, 18765), false);
  assert.equal(isBridgeOriginAllowed("http://127.0.0.1:18765", {}, fixedId, 18765), true);
  // Empty origin only allowed for non-browser local tools on real requests, never preflight
  assert.equal(isBridgeOriginAllowed("", {}, fixedId, 18765, { allowEmptyOrigin: true }), true);
  assert.equal(isBridgeOriginAllowed("", {}, fixedId, 18765, { allowEmptyOrigin: false }), false);
});

test("stateStore defaults to fixed-only and migrates legacy non-explicit any-extension once", async () => {
  const fs = require("node:fs");
  const os = require("node:os");
  const path = require("node:path");
  const { StateStore } = require("../src/server/lib/stateStore");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lh-state-unit-"));
  try {
    const s1 = new StateStore(tmp).load();
    assert.equal(s1.data.settings.autoPairPolicy, "fixed-only");
    // Legacy persisted default (without explicit user flag) migrates to fixed-only
    fs.writeFileSync(path.join(tmp, "state.json"), JSON.stringify({ settings: { autoPairPolicy: "any-extension" } }), "utf8");
    const s2 = new StateStore(tmp).load();
    assert.equal(s2.data.settings.autoPairPolicy, "fixed-only");
    // Explicit user choice of any-extension via updateSettings is respected and marked explicit
    s2.updateSettings({ autoPairPolicy: "any-extension" });
    await s2.saveConfig();
    const s3 = new StateStore(tmp).load();
    assert.equal(s3.data.settings.autoPairPolicy, "any-extension");
    assert.equal(s3.data.settings.autoPairPolicyExplicit, true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("updateSettings keeps bridgePort inside 1-65535 and ignores invalid values", async () => {
  const fs = require("node:fs");
  const os = require("node:os");
  const path = require("node:path");
  const { StateStore } = require("../src/server/lib/stateStore");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lh-port-unit-"));
  try {
    const s = new StateStore(tmp).load();
    assert.equal(s.data.settings.bridgePort, 18765);
    for (const bad of [0, -1, 70000, "abc", " ", null]) {
      s.updateSettings({ bridgePort: bad });
      assert.equal(s.data.settings.bridgePort, 18765, `invalid port ${String(bad)} must not overwrite the current value`);
    }
    s.updateSettings({ bridgePort: 23456 });
    assert.equal(s.data.settings.bridgePort, 23456);
    await s.saveConfig();
    const reloaded = new StateStore(tmp).load();
    assert.equal(reloaded.data.settings.bridgePort, 23456);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("extension background defaults to whitelist and never auto-pushes cookies before consent", async () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const vm = require("node:vm");
  const LHShared = require("../extension/shared.js");
  const store = {};
  const timers = new Map();
  let timerSeq = 1;
  let pushCalls = 0;
  let autoPairCalls = 0;
  const listeners = {};

  const chromeMock = {
    storage: {
      local: {
        get(defaults, cb) {
          const out = {};
          for (const k of Object.keys(defaults)) out[k] = store[k] !== undefined ? store[k] : defaults[k];
          setImmediate(() => cb(out));
        },
        set(patch, cb) {
          Object.assign(store, patch);
          if (cb) setImmediate(cb);
        },
      },
    },
    alarms: { clear(_n, cb) { if (cb) cb(); }, create() {}, onAlarm: { addListener(fn) { listeners.alarm = fn; } } },
    runtime: {
      lastError: null,
      onInstalled: { addListener(fn) { (listeners.installed ||= []).push(fn); } },
      onStartup: { addListener(fn) { (listeners.startup ||= []).push(fn); } },
      onMessage: { addListener(fn) { listeners.message = fn; } },
    },
    cookies: {
      onChanged: { addListener() {} },
      getAll(_q, cb) {
        cb([
          { domain: ".bilibili.com", name: "sess", value: "v1" },
          { domain: ".bank.example", name: "auth", value: "v2" },
        ]);
      },
    },
  };

  const fakeFetch = async (url) => {
    if (String(url).endsWith("/api/ext/auto-pair")) {
      autoPairCalls++;
      return { ok: true, json: async () => ({ ok: true, bridgeUrl: "http://127.0.0.1:18765", pairToken: "t".repeat(48) }) };
    }
    if (String(url).endsWith("/api/ext/push")) {
      pushCalls++;
      return { ok: true, json: async () => ({ ok: true, siteCount: 1, message: "ok" }) };
    }
    throw new Error("unexpected fetch " + url);
  };

  const sandbox = {
    chrome: chromeMock,
    LHShared,
    fetch: fakeFetch,
    AbortController,
    setTimeout: (fn) => { const id = timerSeq++; timers.set(id, fn); return id; },
    clearTimeout: (id) => { timers.delete(id); },
    setImmediate,
    console,
  };
  const code = fs.readFileSync(path.join(__dirname, "..", "extension", "background.js"), "utf8");
  vm.runInNewContext(code, sandbox);

  const flushTimers = async () => {
    for (const [id, fn] of [...timers]) { timers.delete(id); fn(); }
    await new Promise(r => setTimeout(r, 50));
  };
  const send = (msg) => new Promise(resolve => listeners.message(msg, {}, resolve));

  await flushTimers(); // startup auto-pair timer (800ms)
  assert.ok(autoPairCalls >= 1, "should auto-pair token");
  assert.ok(store.pairToken, "pair token saved");
  assert.equal(pushCalls, 0, "no cookie push without user consent");

  // Opening popup triggers GET_CONFIG, still zero push
  const cfgRes = await send({ type: "GET_CONFIG" });
  assert.equal(cfgRes.ok, true);
  assert.equal(cfgRes.config.scopeMode, "whitelist", "scopeMode default is whitelist");
  assert.equal(pushCalls, 0, "GET_CONFIG does not push cookies");

  // Manual sync with empty whitelist fails safely without pushing anything
  const emptyRes = await send({ type: "SYNC_NOW" });
  assert.equal(emptyRes.ok, false);
  assert.equal(pushCalls, 0, "empty whitelist never pushes");

  // User selects a domain and confirms sync -> only that domain pushed
  await send({ type: "SAVE_SETTINGS", patch: { whitelist: ["bilibili.com"] } });
  const okRes = await send({ type: "SYNC_NOW" });
  assert.equal(okRes.ok, true);
  assert.equal(pushCalls, 1);
  assert.equal(okRes.cookieCount, 1, "only whitelisted cookie pushed");
  assert.equal(store.consentGiven, true);
});

test("extension bridgePortCandidates includes stored port plus fallback range deduped", () => {
  const s = require("../extension/shared.js");
  const c = s.bridgePortCandidates({ bridgeUrl: "http://127.0.0.1:18768" });
  assert.equal(c[0], 18768);
  assert.ok(c.includes(18765));
  assert.equal(new Set(c).size, c.length);
});

test("extension bridgeCandidateUrls prefers stored port then fallbacks, loopback only", () => {
  const s = require("../extension/shared.js");
  const urls = s.bridgeCandidateUrls({ bridgeUrl: "http://127.0.0.1:18770" });
  assert.equal(urls[0], "http://127.0.0.1:18770");
  assert.ok(urls.includes("http://127.0.0.1:18765"));
  assert.ok(urls.every(u => u.startsWith("http://127.0.0.1:")));
  assert.equal(new Set(urls).size, urls.length);
});

test("procGuard protects gateway UI shell, data dir and server process from process sweeps", () => {
  const path = require('node:path');
  const { dataDir, projectRoot } = require('../src/server/lib/paths');
  const { isProtectedCommandLine, filterUnprotected, protectedMarkers } = require('../src/server/lib/procGuard');
  const uiShell = path.join(dataDir, 'ui-shell');
  const uiCmd = `"C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe" --user-data-dir="${uiShell}" --app=http://127.0.0.1:18765/`;
  const uiRenderer = `"C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe" --type=renderer --user-data-dir=${uiShell} --lang=zh-CN`;
  const serverCmd = `"C:\\Program Files\\nodejs\\node.exe" "${path.join(projectRoot, 'src', 'server', 'index.js')}"`;
  const userEdge = `"C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe" --load-extension=D:\\some\\ext --restore-last-session`;

  assert.equal(isProtectedCommandLine(uiCmd), true);
  assert.equal(isProtectedCommandLine(uiRenderer), true);
  assert.equal(isProtectedCommandLine(serverCmd), true);
  assert.equal(isProtectedCommandLine(userEdge), false);

  const kept = filterUnprotected([
    { ProcessId: 1, CommandLine: uiCmd },
    { ProcessId: 2, CommandLine: userEdge },
    { ProcessId: 3, CommandLine: uiRenderer },
  ], protectedMarkers);
  assert.deepEqual(kept.map(r => r.ProcessId), [2]);
});

test("same brand across country domains merges into one site group", () => {
  const groups = groupCookies([
    { domain: '.msn.cn', name: 'a', value: '1' },
    { domain: '.msn.com', name: 'b', value: '2' },
    { domain: 'ntp.msn.cn', name: 'c', value: '3' },
  ]);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].label, 'MSN');
  assert.equal(groups[0].cookieCount, 3);
  assert.equal(siteInfoForHost('msn.cn').groupKey, siteInfoForHost('msn.com').groupKey);
});

test("aiPrompt generates actionable prompts with exact paths and safety guardrails, no secrets", () => {
  const { buildExtensionPrompt, buildConnectPrompt } = require('../src/server/lib/aiPrompt');
  const extP = buildExtensionPrompt({
    browserName: 'Google Chrome', extScheme: 'chrome://extensions',
    extensionDir: 'D:\\apps\\登录态网关\\extension', fixedId: 'baghapahpcmigfjebbhimncecidhhlnn',
    bridgeUrl: 'http://127.0.0.1:18765', userDataDir: 'C:\\Users\\x\\AppData\\Local\\Google\\Chrome\\User Data',
  });
  assert.ok(extP.includes('D:\\apps\\登录态网关\\extension'));
  assert.ok(extP.includes('baghapahpcmigfjebbhimncecidhhlnn'));
  assert.ok(extP.includes('Secure Preferences'));
  assert.ok(extP.includes('不要手动编辑'));
  assert.ok(extP.includes('ui-shell'));
  assert.ok(!extP.includes('pairToken'));

  const connP = buildConnectPrompt({ name: '测试AI', exePath: 'C:\\ai\\app.exe', rootDir: 'C:\\ai\\data', partition: 'persist:browser', cookieDb: 'C:\\ai\\data\\Partitions\\persist_browser\\Network\\Cookies', debugPort: 9345, bridgeUrl: 'http://127.0.0.1:18765' });
  assert.ok(connP.includes('C:\\ai\\app.exe'));
  assert.ok(connP.includes('9345'));
  assert.ok(connP.includes('ui-shell'));
});

test("tracker domains are filtered from grouping without touching real SSO or site domains", () => {
  const { isTrackerDomain } = require('../src/server/lib/siteCatalog');
  assert.equal(isTrackerDomain('.doubleclick.net'), true);
  assert.equal(isTrackerDomain('a.b.pubmatic.com'), true);
  assert.equal(isTrackerDomain('.bilibili.com'), false);
  assert.equal(isTrackerDomain('login.alibaba-inc.com'), false);
  assert.equal(isTrackerDomain('chsi.com.cn'), false);

  const groups = groupCookies([
    { domain: '.bilibili.com', name: 'SESSDATA', value: 'v' },
    { domain: '.doubleclick.net', name: 'IDE', value: 't1' },
    { domain: '.pubmatic.com', name: 'p', value: 't2' },
  ]);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].shortLabel, 'B站');
});

test("Vault upsert merges same site with rootDomain precision and filters trackers", async t => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { Vault } = require('../src/server/lib/vault');
  const tmpFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lh-vault-unit-')), 'vault.dpapi');
  const vault = new Vault({ protect: async b => b, unprotect: async b => b }, tmpFile);
  t.after(() => fs.rmSync(path.dirname(tmpFile), { recursive: true, force: true }));
  await vault.load();

  await vault.upsertFromCookies([
    { domain: '.msn.cn', name: 'a', value: '1' },
    { domain: '.doubleclick.net', name: 'IDE', value: 'ad' },
  ]);
  assert.equal(vault.data.sites.length, 1);
  assert.equal(vault.data.sites[0].groupKey, 'msn');
  assert.equal(vault.data.sites[0].cookies.length, 1);

  await vault.upsertFromCookies([
    { domain: '.msn.com', name: 'b', value: '2' },
    { domain: '.msn.cn', name: 'a', value: '1-updated' },
  ]);
  assert.equal(vault.data.sites.length, 1);
  const vals = vault.data.sites[0].cookies.map(c => c.value).sort();
  assert.deepEqual(vals, ['1-updated', '2']);
});

test("process selection recovers elevated/blank-metadata main process by children and name", () => {
  const { selectTargetProcesses } = require('../src/server/lib/processCtl');
  const target = {
    exePath: 'C:\\Users\\u\\AppData\\Local\\Programs\\Capy\\Capy.exe',
    appDir: 'C:\\Users\\u\\AppData\\Roaming\\Capy',
    userDataDir: 'C:\\Users\\u\\AppData\\Roaming\\Capy',
  };
  const all = [
    { ProcessId: 100, ParentProcessId: 1, Name: 'explorer.exe', ExecutablePath: 'C:\\Windows\\explorer.exe', CommandLine: 'explorer' },
    { ProcessId: 500, ParentProcessId: 1, Name: 'Capy.exe', ExecutablePath: '', CommandLine: '' },
    { ProcessId: 501, ParentProcessId: 500, Name: 'Capy.exe', ExecutablePath: target.exePath, CommandLine: '"Capy.exe" --type=renderer --user-data-dir="' + target.userDataDir + '"' },
  ];
  const matched = selectTargetProcesses(all, target);
  const ids = matched.map(p => p.ProcessId).sort((a, b) => a - b);
  assert.deepEqual(ids, [500, 501]);

  // Only-name fallback for blank metadata main process before children appear
  const onlyMain = selectTargetProcesses([all[1]], target);
  assert.deepEqual(onlyMain.map(p => p.ProcessId), [500]);
});

test("runtime process probe for CEF-based built-in browser ignores always-on main app", async () => {
  const { selectRuntimeProcesses } = require('../src/server/lib/processCtl');
  const { Adapter } = require('../src/server/lib/adapter');
  const target = {
    exePath: 'C:\\Users\\u\\AppData\\Local\\Programs\\ai.opencode.desktop\\opencode-desktop.exe',
    rootDir: 'C:\\Users\\u\\AppData\\Local\\co.anomaly.opencode\\browser-profile-x',
    offlineOnly: true,
    runtimeProcessNames: ['opencode-browser-engine.exe'],
  };
  const desktop = { ProcessId: 100, Name: 'opencode-desktop.exe', ExecutablePath: target.exePath, CommandLine: '"opencode-desktop.exe"' };
  const engine = { ProcessId: 101, Name: 'opencode-browser-engine.exe', ExecutablePath: 'C:\\x\\opencode-browser-engine.exe', CommandLine: '"opencode-browser-engine.exe" --user-data-dir=...' };
  assert.equal(selectRuntimeProcesses([desktop], target).length, 0);
  assert.deepEqual(selectRuntimeProcesses([desktop, engine], target).map(p => p.ProcessId), [101]);
  const adapter = new Adapter({ dpapi: null, state: null });
  const closed = await adapter.runtime(target, { procs: [desktop] });
  assert.equal(closed.mode, 'closed');
  const running = await adapter.runtime(target, { procs: [desktop, engine] });
  assert.equal(running.mode, 'running_uncontrolled');
  assert.equal(running.online, false);
  await assert.rejects(() => adapter.connectTarget(target), err => err.code === 'OFFLINE_ONLY');
});

test("runtime refresh awaits in-flight probe and keeps last known status", async () => {
  const { LoginHubCore } = require('../src/server/core');
  const processCtl = require('../src/server/lib/processCtl');
  const core = Object.create(LoginHubCore.prototype);
  core.runtimeCache = new Map([['t1', { mode: 'running_uncontrolled', label: '运行中（未接入实时控制）', running: true, online: false }]]);
  core.runtimeCacheAt = Date.now() - 7000;
  core.runtimeRefreshing = null;
  core.state = { visibleTargets: () => [{ id: 't1' }] };
  core.adapter = { runtime: async () => ({ mode: 'closed', label: '', running: false, online: false }) };
  const original = processCtl.listProcesses;
  let release;
  processCtl.listProcesses = () => new Promise(resolve => { release = resolve; });
  try {
    // 缓存过期但仍有最近一次成功探测结果时，不应回退为“未知/未运行”
    assert.equal(core.targetRuntime({ id: 't1' }).mode, 'running_uncontrolled');
    const first = core.refreshRuntimes(false);
    let secondDone = false;
    const second = core.refreshRuntimes(false).then(v => { secondDone = true; return v; });
    await new Promise(r => setImmediate(r));
    assert.equal(secondDone, false);
    release([]);
    const [, secondResult] = await Promise.all([first, second]);
    assert.equal(secondDone, true);
    assert.equal(secondResult.get('t1').mode, 'closed');
    assert.equal(core.targetRuntime({ id: 't1' }).mode, 'closed');
  } finally {
    processCtl.listProcesses = original;
  }
});

test("pending queue is restored from persisted cell status after gateway restart", () => {
  const { LoginHubCore } = require('../src/server/core');
  const core = Object.create(LoginHubCore.prototype);
  core.pending = new Map();
  core.pendingRetryAt = new Map();
  core.vault = { getInternal: id => (id.startsWith('s') ? { id } : null) };
  const targets = { t1: { id: 't1', ignored: false }, ti: { id: 'ti', ignored: true } };
  const cellStatus = {
    's1|t1': { state: 'pending' },
    's2|t1': { state: 'ok' },
    's3|t1': { state: 'pending_off' },
    's4|ti': { state: 'pending' },
    'missing|t1': { state: 'pending' },
  };
  core.state = {
    data: {
      targets,
      cellStatus,
      switches: {},
    },
    getTarget: id => targets[id],
    getCellStatus: (sid, tid) => cellStatus[`${sid}|${tid}`],
    setCellStatus: (sid, tid, val) => { cellStatus[`${sid}|${tid}`] = val; },
    getApplied: () => null,
  };
  core.restorePendingFromState();
  assert.deepEqual([...core.pending.keys()].sort(), ['s1|t1', 's3|t1']);
});

test("same brand aliases merge into one site group (bilibili.cn / steam / x-twitter)", () => {
  const { siteInfoForHost, groupCookies } = require('../src/server/lib/siteCatalog');
  assert.equal(siteInfoForHost('bilibili.cn').groupKey, siteInfoForHost('bilibili.com').groupKey);
  assert.equal(siteInfoForHost('biligame.com').groupKey, siteInfoForHost('bilibili.com').groupKey);
  assert.equal(siteInfoForHost('steamcommunity.com').groupKey, siteInfoForHost('steampowered.com').groupKey);
  assert.equal(siteInfoForHost('t.co').groupKey, siteInfoForHost('x.com').groupKey);
  const g = groupCookies([
    { domain: '.bilibili.com', name: 'SESSDATA', value: 'a' },
    { domain: '.bilibili.cn', name: 'DedeUserID', value: 'b' },
    { domain: '.biligame.com', name: 'x', value: 'c' },
  ]);
  assert.equal(g.length, 1);
  assert.equal(g[0].label, '哔哩哔哩（B站）');
  assert.equal(g[0].cookieCount, 3);
  assert.equal(require('../src/server/lib/siteCatalog').isTrackerDomain('acuityplatform.com'), true);
});

test("findFreePort skips excluded ports", async () => {
  const net = require('node:net');
  const { findFreePort } = require('../src/server/lib/cdp');
  const probe = net.createServer();
  await new Promise(r => probe.listen(0, '127.0.0.1', r));
  const busy = probe.address().port;
  await new Promise(r => probe.close(r));
  const p = await findFreePort(busy, busy + 5, [busy]);
  assert.notEqual(p, busy);
  assert.ok(p > busy && p <= busy + 5);
});

function makeTempDir(prefix) {
  const os = require('node:os');
  const fs = require('node:fs');
  const path = require('node:path');
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeCookiesDb(file) {
  const fs = require('node:fs');
  const path = require('node:path');
  const { DatabaseSync } = require('node:sqlite');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE IF NOT EXISTS cookies (
    creation_utc INTEGER NOT NULL DEFAULT 0, host_key TEXT NOT NULL, top_frame_site_key TEXT NOT NULL DEFAULT '',
    top_frame_party TEXT NOT NULL DEFAULT '', name TEXT NOT NULL, value TEXT NOT NULL,
    encrypted_value BLOB NOT NULL DEFAULT X'', path TEXT NOT NULL, expires_utc INTEGER NOT NULL DEFAULT 0,
    is_secure INTEGER NOT NULL DEFAULT 0, is_httponly INTEGER NOT NULL DEFAULT 0,
    last_access_utc INTEGER NOT NULL DEFAULT 0, has_expires INTEGER NOT NULL DEFAULT 0,
    is_persistent INTEGER NOT NULL DEFAULT 0, priority INTEGER NOT NULL DEFAULT 1,
    samesite INTEGER NOT NULL DEFAULT 0, source_scheme INTEGER NOT NULL DEFAULT 0,
    source_port INTEGER NOT NULL DEFAULT -1, last_update_utc INTEGER NOT NULL DEFAULT 0,
    source_type INTEGER NOT NULL DEFAULT 1, has_cross_site_ancestor INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (host_key, name, path)
  )`);
  db.close();
}

function makeProfileTree(rootDir, cookieRelPaths, prefsByProf = {}) {
  const fs = require('node:fs');
  const path = require('node:path');
  fs.mkdirSync(rootDir, { recursive: true });
  fs.writeFileSync(path.join(rootDir, 'Local State'), JSON.stringify({ os_crypt: {} }), 'utf8');
  for (const rel of cookieRelPaths) makeCookiesDb(path.join(rootDir, ...rel.split('/')));
  for (const [prof, name] of Object.entries(prefsByProf)) {
    const pdir = path.join(rootDir, prof);
    fs.mkdirSync(pdir, { recursive: true });
    fs.writeFileSync(path.join(pdir, 'Preferences'), JSON.stringify({ profile: { name } }), 'utf8');
  }
}

test("discovery scans Local+Default+root sessions for CodeBuddy CN/ZCode/OpenCode/DoubaoWork, hides non-AI noise and honours hasExe=false", async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const { scanTargets, resolveManualTargetEntries } = require('../src/server/lib/discovery');
  const tmp = makeTempDir('lh-disc-');
  try {
    const roaming = path.join(tmp, 'Roaming');
    const local = path.join(tmp, 'Local');
    makeProfileTree(path.join(local, 'DoubaoWork', 'User Data'),
      ['Default/Network/Cookies', 'Profile 2/Network/Cookies', 'Partitions/telemetry/Network/Cookies'],
      { Default: '您的 豆包工作浏览器', 'Profile 2': 'Saman Login Sandbox' });
    makeProfileTree(path.join(local, 'co.anomaly.opencode', 'browser-profile-abc'), ['Default/Network/Cookies']);
    makeProfileTree(path.join(roaming, 'CodeBuddy CN'),
      ['Network/Cookies', 'Partitions/genie-webview/Network/Cookies', 'Partitions/main/Network/Cookies']);
    makeProfileTree(path.join(roaming, 'ZCode', 'session'),
      ['Network/Cookies', 'Partitions/zcode-embedded-browser/Network/Cookies', 'Partitions/plugin-sandbox-v2-1/Network/Cookies', 'Partitions/zcode-rewards/Network/Cookies']);
    makeProfileTree(path.join(roaming, 'dev.zcode.app'), ['Network/Cookies']);
    makeProfileTree(path.join(local, 'WindowsOobeAppHost', 'EBWebView'), ['Default/Network/Cookies']);
    makeProfileTree(path.join(local, 'RandomNonAiTool'), ['Default/Network/Cookies']);
    makeProfileTree(path.join(local, 'MyCustomIDE'), ['Default/Network/Cookies']);

    const customRoot = path.join(local, 'DoubaoWork', 'User Data');
    const state = {
      data: {
        targets: {},
        customTargets: [{ id: 't_custom_x', name: '我的自定义', folderName: 'custom', rootDir: customRoot, appDir: customRoot, userDataDir: customRoot, localStatePath: path.join(customRoot, 'Local State'), cookieDb: path.join(customRoot, 'Default', 'Network', 'Cookies'), ignored: false, ignoredExplicit: false }],
        settings: {},
      },
      async saveConfig() {},
    };
    const all = await scanTargets(state, { appData: roaming, localAppData: local, packagesRoot: path.join(tmp, 'Packages'), shortcuts: [], skipProcessRoots: true, extraScanRoots: [path.join(local, 'MyCustomIDE')] });
    const findBySuffix = suffix => all.find(t => t.cookieDb.toLowerCase().endsWith(suffix.toLowerCase()) && !t.custom);

    const dwDefault = findBySuffix('DoubaoWork\\User Data\\Default\\Network\\Cookies');
    assert.ok(dwDefault, 'DoubaoWork Default cookie DB should be discovered');
    assert.equal(dwDefault.defaultIgnored, false);
    assert.equal(dwDefault.ignored, false);
    assert.ok(dwDefault.name.includes('豆包工作'));
    assert.equal(dwDefault.hasExe, false); // 无快捷方式不再被默认藏进忽略区

    const dwSandbox = findBySuffix('Profile 2\\Network\\Cookies');
    assert.equal(dwSandbox.defaultIgnored, true, 'sandbox profile must be defaultIgnored');
    assert.equal(findBySuffix('telemetry\\Network\\Cookies').defaultIgnored, true);

    const ocNew = findBySuffix('browser-profile-abc\\Default\\Network\\Cookies');
    assert.equal(ocNew.defaultIgnored, false);
    assert.equal(ocNew.offlinePreferred, true);
    assert.equal(ocNew.processMatchMode, 'userDataOnly');
    assert.equal(ocNew.name, 'OpenCode · 独立浏览器');

    const wbRoot = findBySuffix('CodeBuddy CN\\Network\\Cookies');
    assert.equal(wbRoot.defaultIgnored, false);
    assert.equal(wbRoot.isRootSession, true);
    assert.equal(wbRoot.groupName, 'CodeBuddy CN', 'CodeBuddy CN folder displays real CodeBuddy CN name, not WorkBuddy');
    assert.equal(wbRoot.groupKey, 'codebuddy-cn');
    assert.equal(findBySuffix('genie-webview\\Network\\Cookies').defaultIgnored, false);
    assert.equal(findBySuffix('CodeBuddy CN\\Partitions\\main\\Network\\Cookies').defaultIgnored, true);

    const zcRoot = findBySuffix('ZCode\\session\\Network\\Cookies');
    assert.equal(zcRoot.defaultIgnored, false);
    assert.equal(zcRoot.appDir.toLowerCase(), path.join(roaming, 'ZCode').toLowerCase());
    assert.equal(findBySuffix('zcode-embedded-browser\\Network\\Cookies').defaultIgnored, false);
    assert.equal(findBySuffix('plugin-sandbox-v2-1\\Network\\Cookies').defaultIgnored, true);
    assert.equal(findBySuffix('zcode-rewards\\Network\\Cookies').defaultIgnored, true);
    assert.ok(findBySuffix('dev.zcode.app\\Network\\Cookies').name.startsWith('ZCode · 默认会话'));

    assert.equal(findBySuffix('WindowsOobeAppHost\\EBWebView\\Default\\Network\\Cookies'), undefined, 'blocklisted system cache is not even scanned');
    const nonAi = findBySuffix('RandomNonAiTool\\Default\\Network\\Cookies');
    assert.ok(nonAi && nonAi.defaultIgnored && nonAi.ignored, 'unknown non-AI folder goes to ignored list instead of home');
    assert.equal(findBySuffix('MyCustomIDE\\Default\\Network\\Cookies').defaultIgnored, false, 'extraScanRoots forces visibility');

    // 手动添加解析：只含 Default\Network\Cookies（无 Partitions）的目录也能解析出来
    const manual = resolveManualTargetEntries(path.join(local, 'DoubaoWork', 'User Data'), { shortcuts: [] });
    assert.ok(manual.found.some(f => f.profileDir === 'Default' && !f.defaultIgnored));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("process selection userDataOnly matches CEF engine by user-data-dir only and never matches host desktop app", () => {
  const { selectTargetProcesses } = require('../src/server/lib/processCtl');
  const target = {
    processMatchMode: 'userDataOnly',
    userDataDir: 'C:\\Users\\a\\AppData\\Local\\co.anomaly.opencode\\browser-profile-1',
    rootDir: 'C:\\Users\\a\\AppData\\Local\\co.anomaly.opencode\\browser-profile-1',
    exePath: 'C:\\Programs\\opencode-desktop.exe',
  };
  const all = [
    { ProcessId: 11, Name: 'opencode-desktop.exe', ExecutablePath: 'C:\\Programs\\opencode-desktop.exe', CommandLine: '"C:\\Programs\\opencode-desktop.exe"' },
    { ProcessId: 12, Name: 'opencode-browser-engine.exe', ExecutablePath: 'C:\\Tools\\opencode-browser-engine.exe', CommandLine: 'opencode-browser-engine.exe --user-data-dir="C:\\Users\\a\\AppData\\Local\\co.anomaly.opencode\\browser-profile-1"' },
    { ProcessId: 13, Name: 'chrome.exe', ExecutablePath: 'C:\\Chrome\\chrome.exe', CommandLine: 'chrome.exe --user-data-dir="C:\\Other\\profile"' },
  ];
  const m = selectTargetProcesses(all, target);
  assert.deepEqual(m.map(p => p.ProcessId), [12]);
});

test("sqliteStore converts locked/busy Cookie DB errors into DB_LOCKED and writes cleanly after release", () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const { DatabaseSync } = require('node:sqlite');
  const sqliteStore = require('../src/server/lib/sqliteStore');
  const tmp = makeTempDir('lh-lock-');
  const file = path.join(tmp, 'Cookies');
  try {
    makeCookiesDb(file);
    const locker = new DatabaseSync(file);
    try {
      locker.exec('PRAGMA journal_mode = DELETE');
      locker.exec('BEGIN EXCLUSIVE');
      assert.throws(
        () => sqliteStore.applyOffline(file, [{ domain: '.example.com', name: 'k1', value: 'v1', path: '/' }]),
        err => err && err.code === 'DB_LOCKED',
      );
      assert.throws(() => sqliteStore.revokeOffline(file, [{ domain: '.example.com', name: 'k1', path: '/' }]), err => err && err.code === 'DB_LOCKED');
    } finally {
      try { locker.exec('ROLLBACK'); } catch {}
      locker.close();
    }
    const r = sqliteStore.applyOffline(file, [{ domain: '.example.com', name: 'k1', value: 'v1', path: '/' }]);
    assert.equal(r.appliedCount, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("pending queue persists into state.json and restores from persisted pending, cellStatus and unapplied switches", async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const { LoginHubCore } = require('../src/server/core');
  const { StateStore } = require('../src/server/lib/stateStore');
  const tmp = makeTempDir('lh-pend-');
  const core = new LoginHubCore(tmp);
  try {
    core.vault.data.sites = [
      { id: 's1', domain: 'a.com', cookies: [{ domain: '.a.com', name: 'c', value: '1', path: '/' }] },
      { id: 's2', domain: 'b.com', cookies: [{ domain: '.b.com', name: 'c', value: '2', path: '/' }] },
      { id: 's3', domain: 'c.com', cookies: [{ domain: '.c.com', name: 'c', value: '3', path: '/' }] },
    ];
    core.state.data.targets = {
      t1: { id: 't1', name: 'T1', ignored: false },
      tIgnored: { id: 'tIgnored', name: 'TI', ignored: true },
    };
    core.state.data.pending = { 's1|t1': { siteId: 's1', targetId: 't1' }, 'sGone|t1': { siteId: 'sGone', targetId: 't1' }, 's1|tIgnored': { siteId: 's1', targetId: 'tIgnored' } };
    core.state.data.cellStatus = { 's2|t1': { state: 'pending_off', text: '待移出' } };
    core.state.data.switches = { s3: { t1: true } }; // 老版本重启丢失 pending：开关开、未 applied
    core.state.data.applied = {};
    await core.state.saveConfig();

    const fresh = new StateStore(tmp).load();
    assert.ok(fresh.data.pending['s1|t1'], 'pending persisted on disk');

    const count = core.restorePendingFromState();
    assert.equal(count, 3);
    assert.ok(core.pending.has('s1|t1'));
    assert.ok(core.pending.has('s2|t1'));
    assert.ok(core.pending.has('s3|t1'));
    assert.ok(!core.pending.has('sGone|t1'));
    assert.ok(!core.pending.has('s1|tIgnored'));
    assert.equal(core.state.data.pending['s3|t1'].targetId, 't1');
  } finally {
    core.dpapi.dispose();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("tick keeps pending items on DB_LOCKED/transient failures instead of dropping them, clears only deleted targets/sites", async () => {
  const fs = require('node:fs');
  const { LoginHubCore } = require('../src/server/core');
  const tmp = makeTempDir('lh-tick-');
  const core = new LoginHubCore(tmp);
  try {
    core.vault.data.sites = [{ id: 's1', domain: 'a.com', cookies: [{ domain: '.a.com', name: 'c', value: '1', path: '/' }] }];
    core.state.data.targets = { t1: { id: 't1', name: 'T1', ignored: false } };
    core.state.data.settings.autoApplyWhenClosed = true;
    core.state.data.settings.autoScanMinutes = 0;
    core.refreshRuntimes = async () => {};
    core.state.setSwitch('s1', 't1', true);
    core.pending.set('s1|t1', { siteId: 's1', targetId: 't1' });

    core.adapter.applySite = async () => { const e = new Error('locked'); e.code = 'DB_LOCKED'; throw e; };
    await core.tick();
    assert.equal(core.pending.has('s1|t1'), true);
    assert.ok(core.state.data.pending['s1|t1']);

    core.pendingRetryAt.clear();
    core.adapter.applySite = async () => { throw new Error('temporary io glitch'); };
    await core.tick();
    assert.equal(core.pending.has('s1|t1'), true, 'transient error must not drop pending queue item');

    // 目标关闭且可写后自动完成并移出队列
    core.pendingRetryAt.clear();
    core.adapter.applySite = async () => ({ ok: true, appliedCount: 1, appliedKeys: [{ name: 'c', domain: '.a.com', path: '/' }], mode: 'offline' });
    await core.tick();
    assert.equal(core.pending.has('s1|t1'), false);
    assert.equal(core.state.isSwitchOn('s1', 't1'), true);
    assert.ok(core.state.getApplied('s1', 't1'));
  } finally {
    core.dpapi.dispose();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("refreshRuntimes single-flights concurrent callers, keeps last known state on probe failure and never expires to unknown", async () => {
  const fs = require('node:fs');
  const { LoginHubCore } = require('../src/server/core');
  const processCtl = require('../src/server/lib/processCtl');
  const origList = processCtl.listProcesses;
  const tmp = makeTempDir('lh-rt-');
  const core = new LoginHubCore(tmp);
  try {
    core.state.data.targets = { t1: { id: 't1', name: 'T1', ignored: false } };
    const t = core.state.data.targets.t1;
    core.runtimeCache.set('t1', { mode: 'running_uncontrolled', label: '运行中（未接入实时控制）', running: true, online: false });
    core.runtimeCacheAt = Date.now() - 60000; // 早已超过旧的 6 秒阈值
    assert.equal(core.targetRuntime(t).mode, 'running_uncontrolled', 'stale runtime must not fall back to unknown');
    assert.equal(core.targetRuntime(t).stale, true);

    // 探测异常保留上次已知状态，绝不写成 closed
    processCtl.listProcesses = async () => [];
    core.adapter.runtime = async () => { throw new Error('probe failed'); };
    await core.refreshRuntimes(true);
    assert.equal(core.targetRuntime(t).mode, 'running_uncontrolled');

    // 并发调用单飞去重：在途刷新时非 force 调用方也等待新结果而不是拿旧缓存
    let listCalls = 0, rtCalls = 0;
    let release;
    const gate = new Promise(r => { release = r; });
    processCtl.listProcesses = async () => { listCalls++; await gate; return []; };
    core.adapter.runtime = async () => { rtCalls++; return { mode: 'running_uncontrolled', label: '运行中（未接入实时控制）', running: true, online: false }; };
    const p1 = core.refreshRuntimes(true);
    const p2 = core.refreshRuntimes(false);
    release();
    const [r1, r2] = await Promise.all([p1, p2]);
    assert.equal(listCalls, 1);
    assert.equal(rtCalls, 1);
    assert.equal(r1, r2);
    assert.equal(core.targetRuntime(t).mode, 'running_uncontrolled');
  } finally {
    processCtl.listProcesses = origList;
    core.dpapi.dispose();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("updater version compare, asset selection, pure-Node zip extract (deflate + STORE + Chinese names) and traversal defense", () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const crypto = require('node:crypto');
  const { createZip } = require('../scripts/package-extension');
  const { compareVersions, pickAppAsset, extractZip, findPackageRoot, safeJoinInside } = require('../src/server/lib/updater');

  assert.ok(compareVersions('1.1.0', '1.0.0') > 0);
  assert.ok(compareVersions('v1.10.0', '1.2.0') > 0);
  assert.ok(compareVersions('1.1.0-beta.1', '1.1.0') < 0);
  assert.equal(compareVersions('1.1.0', 'v1.1.0'), 0);

  const asset = pickAppAsset([
    { name: 'login-hub-extension-chromium-v1.2.0.zip' },
    { name: 'SHA256SUMS.txt' },
    { name: 'login-hub-windows-x64-v1.2.0.zip', digest: 'sha256:abc' },
  ]);
  assert.equal(asset && asset.name, 'login-hub-windows-x64-v1.2.0.zip');
  assert.equal(pickAppAsset([{ name: 'login-hub-extension-firefox-v1.2.0.zip' }]), null);

  const tmp = makeTempDir('lh-zip-');
  try {
    const zipBuf = createZip([
      { name: 'package.json', data: JSON.stringify({ name: 'login-hub', version: '1.2.0' }) },
      { name: 'src/server/index.js', data: 'console.log("hi");' },
      { name: '登录态网关.vbs', data: 'Set fso = CreateObject("Scripting.FileSystemObject")' },
    ], { compress: true });
    const dest = path.join(tmp, 'out');
    const r = extractZip(zipBuf, dest);
    assert.equal(r.extracted, 3);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dest, 'package.json'), 'utf8')).version, '1.2.0');
    assert.equal(fs.existsSync(path.join(dest, '登录态网关.vbs')), true, 'Chinese filename extracted verbatim');
    assert.equal(findPackageRoot(dest, '1.2.0').version, '1.2.0');
    assert.throws(() => findPackageRoot(dest, '9.9.9'), /版本.*不符/);

    // 防目录穿越与绝对路径
    const evilZip = createZip([{ name: '../evil.txt', data: 'bad' }]);
    assert.throws(() => extractZip(evilZip, path.join(tmp, 'evil')), /穿越|越界/);
    assert.throws(() => safeJoinInside(dest, 'C:\\Windows\\evil.dll'), /绝对路径/);
    assert.throws(() => safeJoinInside(dest, '/etc/passwd'), /绝对路径/);
    assert.ok(crypto.createHash('sha256').update('abc').digest('hex').length === 64);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("manual target resolution supports Default-only, Partitions and root session directories without requiring Partitions", () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const { resolveManualTargetEntries } = require('../src/server/lib/discovery');
  const tmp = makeTempDir('lh-man-');
  try {
    const d1 = path.join(tmp, 'OnlyDefault');
    makeProfileTree(d1, ['Default/Network/Cookies']);
    const r1 = resolveManualTargetEntries(d1, { shortcuts: [] });
    assert.ok(r1.found.some(f => f.profileDir === 'Default' && f.cookieDb.endsWith('Cookies')));

    const d2 = path.join(tmp, 'OnlyRoot');
    makeProfileTree(d2, ['Network/Cookies']);
    const r2 = resolveManualTargetEntries(d2, { shortcuts: [] });
    assert.ok(r2.found.some(f => f.isRootSession));

    assert.throws(() => resolveManualTargetEntries(path.join(tmp, 'missing-dir'), { shortcuts: [] }), /目录不存在/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("updater apply script is pure ASCII, splits file list without PS5.1 ConvertFrom-Json nesting and decodes Chinese paths via UTF-8 base64", () => {
  const { buildApplyScript } = require('../src/server/lib/updater');
  const { execFileSync } = require('node:child_process');
  const installDir = 'D:\\测试目录\\登录态网关';
  const dataDir = installDir + '\\data';
  const copyList = ['package.json', 'LICENSE', 'README.md', '登录态网关.vbs', '后台运行.vbs'];
  const text = buildApplyScript({
    installDir, stagingDir: installDir + '\\staging', oldPid: '12345', dataDir,
    logFile: dataDir + '\\update.log', copyFilesJoined: copyList.join('\n'),
  });
  assert.ok(![...text].some(c => c.charCodeAt(0) > 127), 'script must be pure ASCII');
  assert.ok(!text.includes('ConvertFrom-Json'), 'must not use PS5.1 ConvertFrom-Json array wrapping');
  assert.ok(text.includes('.Split([char]10)'), 'uses Split([char]10) for flat string array');

  const cut = text.indexOf('$logFile = $env:LH_UPDATE_LOG') + '$logFile = $env:LH_UPDATE_LOG'.length;
  const header = text.slice(0, cut);
  const psScript = '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8\n' + header + '\n[PSCustomObject]@{ i=$install; s=$staging; o=$oldPid; d=$dataDir; l=$logFile; c=$copyFiles } | ConvertTo-Json -Compress';
  const enc = Buffer.from(psScript, 'utf16le').toString('base64');
  const out = execFileSync('powershell.exe', ['-NoProfile', '-EncodedCommand', enc], { encoding: 'utf8', timeout: 20000 }).trim();
  const j = JSON.parse(out);
  assert.equal(j.i, installDir);
  assert.equal(j.d, dataDir);
  assert.equal(j.o, 12345);
  assert.equal(j.l, dataDir + '\\update.log');
  assert.equal(j.c.length, 5);
  assert.deepEqual(j.c, copyList);
});

test("scan groups same AI into one groupKey and never merges real WorkBuddy with CodeBuddy CN, while ignoring non-AI process caches", async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const { scanTargets } = require('../src/server/lib/discovery');
  const tmp = makeTempDir('lh-grp-');
  try {
    const roaming = path.join(tmp, 'Roaming');
    const local = path.join(tmp, 'Local');
    // Same app: WorkBuddy's real CodeBuddy CN install on user's machine vs a genuine WorkBuddy install on another machine
    makeProfileTree(path.join(roaming, 'CodeBuddy CN'), ['Network/Cookies', 'Partitions/genie-webview/Network/Cookies']);
    makeProfileTree(path.join(roaming, 'WorkBuddy'), ['Network/Cookies', 'Partitions/workbuddy-browser/Network/Cookies']);
    makeProfileTree(path.join(roaming, 'ai.opencode.desktop'), ['Network/Cookies', 'Partitions/opencode-browser/Network/Cookies']);
    makeProfileTree(path.join(local, 'co.anomaly.opencode', 'browser-profile-abc'), ['Default/Network/Cookies']);
    // Non-AI caches (system CBS WebView2, mango disk, exe-named WebView2 folder)
    makeProfileTree(path.join(local, 'Packages', 'MicrosoftWindows.Client.CBS_abc', 'LocalState', 'EBWebView'), ['Default/Network/Cookies']);
    makeProfileTree(path.join(local, 'app.mangodisk.desktop', 'EBWebView'), ['Default/Network/Cookies']);
    makeProfileTree(path.join(roaming, 'ollama app.exe', 'EBWebView'), ['Default/Network/Cookies']);

    const state = { data: { targets: {}, customTargets: [], settings: {} }, async saveConfig() {} };
    const all = await scanTargets(state, { appData: roaming, localAppData: local, packagesRoot: null, shortcuts: [], skipProcessRoots: true });
    const nonIgnored = all.filter(t => !t.ignored);
    const groupKeys = new Set(nonIgnored.map(t => t.groupKey));

    assert.ok(groupKeys.has('codebuddy-cn'), 'CodeBuddy CN group present');
    assert.ok(groupKeys.has('workbuddy'), 'genuine WorkBuddy group present separately');
    const cbGroups = new Set(nonIgnored.filter(t => t.groupKey === 'codebuddy-cn').map(t => t.groupName));
    assert.deepEqual([...cbGroups], ['CodeBuddy CN']);
    const wbGroups = new Set(nonIgnored.filter(t => t.groupKey === 'workbuddy').map(t => t.groupName));
    assert.deepEqual([...wbGroups], ['WorkBuddy']);

    // OpenCode old Electron and new CEF share ONE groupKey 'opencode' so UI renders one row with switchable variants
    const ocVariants = nonIgnored.filter(t => t.groupKey === 'opencode');
    assert.equal(ocVariants.length, 3);
    assert.equal(new Set(ocVariants.map(t => t.groupName)).size, 1);
    assert.equal(ocVariants[0].groupName, 'OpenCode');

    // Non-AI caches never appear among non-ignored variants
    assert.ok(!nonIgnored.some(t => /mangodisk|MicrosoftWindows\.Client|ollama/i.test(t.rootDir)), 'system/webview/exe-named caches must be defaultIgnored');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("core snapshot collapses each AI group to one row with variants dropdown and selectVariant switches active target without losing switches", async () => {
  const fs = require('node:fs');
  const { LoginHubCore } = require('../src/server/core');
  const tmp = makeTempDir('lh-snap-grp-');
  const core = new LoginHubCore(tmp);
  try {
    core.vault.data.sites = [{ id: 's1', domain: 'a.com', label: 'A', cookies: [{ domain: '.a.com', name: 'c', value: '1', path: '/' }] }];
    core.state.data.targets = {
      tRoot: { id: 'tRoot', name: 'OpenCode · 默认会话', groupKey: 'opencode', groupName: 'OpenCode', variantLabel: '默认会话', partition: '', rootDir: 'C:\\oc', exePath: 'C:\\oc\\app.exe', isRootSession: true, cookieCount: 0, ignored: false },
      tBrowser: { id: 'tBrowser', name: 'OpenCode · 内置浏览器', groupKey: 'opencode', groupName: 'OpenCode', variantLabel: '内置浏览器', partition: 'opencode-browser', rootDir: 'C:\\oc', exePath: 'C:\\oc\\app.exe', cookieCount: 90, ignored: false },
      tCef: { id: 'tCef', name: 'OpenCode · 独立浏览器', groupKey: 'opencode', groupName: 'OpenCode', variantLabel: '独立浏览器', partition: 'Default', offlinePreferred: true, rootDir: 'C:\\cef', exePath: 'C:\\cef\\app.exe', cookieCount: 141, ignored: false },
      tZcode: { id: 'tZcode', name: 'ZCode', groupKey: 'zcode', groupName: 'ZCode', variantLabel: '内置浏览器', partition: 'zcode-embedded-browser', rootDir: 'C:\\zcode', ignored: false },
    };
    core.state.setSwitch('s1', 'tRoot', true); // existing switch on root session

    const snap = core.snapshot();
    assert.equal(snap.targets.length, 2, 'two AI groups render as exactly two rows');
    const ocRow = snap.targets.find(t => t.groupKey === 'opencode');
    assert.equal(ocRow.name, 'OpenCode');
    assert.equal(ocRow.variantCount, 3);
    assert.equal(ocRow.id, 'tRoot', 'variant with existing enabled switch is preferred by default');
    assert.equal(ocRow.switchesEnabledCount, 1);

    // Switch row to CEF independent browser via groupSelections
    core.state.data.groupSelections['opencode'] = 'tCef';
    const snap2 = core.snapshot();
    const ocRow2 = snap2.targets.find(t => t.groupKey === 'opencode');
    assert.equal(ocRow2.id, 'tCef');
    assert.equal(ocRow2.offlinePreferred, true);
    assert.equal(ocRow2.otherVariantsSwitches, 1, 'surfaces switches enabled in other partitions');
    assert.equal(core.state.data.switches.s1.tRoot, true, 'underlying switch on root variant preserved');
  } finally {
    core.dpapi.dispose();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

function buildTestAsar(filesMap) {
  const header = { files: {} };
  let offset = 0;
  const chunks = [];
  for (const [name, content] of Object.entries(filesMap)) {
    const buf = Buffer.isBuffer(content) ? content : Buffer.from(typeof content === 'string' ? content : JSON.stringify(content), 'utf8');
    header.files[name] = { size: buf.length, offset: String(offset) };
    offset += buf.length;
    chunks.push(buf);
  }
  const jsonBuf = Buffer.from(JSON.stringify(header), 'utf8');
  const jsonLen = jsonBuf.length;
  const strPadded = Math.ceil(jsonLen / 4) * 4;
  const headerPicklePayload = 4 + strPadded;
  const head = Buffer.alloc(16 + headerPicklePayload);
  head.writeUInt32LE(4, 0);
  head.writeUInt32LE(4 + headerPicklePayload, 4);
  head.writeUInt32LE(headerPicklePayload, 8);
  head.writeUInt32LE(jsonLen, 12);
  jsonBuf.copy(head, 16);
  return Buffer.concat([head, ...chunks]);
}

test("generic discovery reads real ASAR package.json and auto-discovers unknown AI apps never in APP_NAME_MAP", async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const { scanTargets, readElectronMeta, __clearDiscoveryCaches } = require('../src/server/lib/discovery');
  const { LoginHubCore } = require('../src/server/core');
  const { shortHash } = require('../src/server/lib/paths');
  const tmp = makeTempDir('lh-generic-asar-');
  __clearDiscoveryCaches();
  try {
    const roaming = path.join(tmp, 'Roaming');
    const local = path.join(tmp, 'Local');
    const programs = path.join(tmp, 'Programs');
    const appInstall = path.join(programs, 'QuillForge');
    fs.mkdirSync(path.join(appInstall, 'resources'), { recursive: true });
    const fakeExe = path.join(appInstall, 'QuillForge.exe');
    fs.writeFileSync(fakeExe, 'MZ fake exe for path existence only');
    fs.writeFileSync(path.join(appInstall, 'resources', 'app.asar'), buildTestAsar({
      'package.json': { name: 'quillforge-shell', productName: 'QuillForge', description: 'QuillForge is an AI agent workspace for research teams', keywords: ['ai-agent', 'workspace'] },
    }));

    // Folder name is a neutral reverse-DNS bundle id with NO AI word in it — only package.json description gives AI evidence
    makeProfileTree(path.join(roaming, 'com.quillforge.nebula'), ['Network/Cookies', 'Partitions/agent-browser/Network/Cookies', 'Default/Network/Cookies']);

    // Another unknown AI named purely by a new brand ending in AI (no package.json, no shortcut)
    makeProfileTree(path.join(roaming, 'NebulaAI'), ['Partitions/nebula-web/Network/Cookies']);
    makeProfileTree(path.join(roaming, 'Flux AI'), ['Default/Network/Cookies']);

    // Two different non-AI apps / WebView2 cache shells must stay OFF the homepage
    makeProfileTree(path.join(roaming, 'DiskSweepFolder'), ['Default/Network/Cookies']);
    const dsDir = path.join(tmp, 'ds-install');
    fs.mkdirSync(path.join(dsDir, 'resources', 'app'), { recursive: true });
    fs.writeFileSync(path.join(dsDir, 'DiskSweep.exe'), 'MZ');
    fs.writeFileSync(path.join(dsDir, 'resources', 'app', 'package.json'), JSON.stringify({ name: 'disksweep', productName: 'DiskSweep', description: 'Fast disk cleanup utility' }));
    makeProfileTree(path.join(roaming, 'DiskSweep'), ['Default/Network/Cookies']);
    makeProfileTree(path.join(local, 'ollama app.exe', 'EBWebView'), ['Default/Network/Cookies']);

    const core = new LoginHubCore(tmp);
    try {
      core.state.data.customTargets = [];
      core.state.data.settings = {};
      const all = await scanTargets(core.state, {
        appData: roaming, localAppData: local, packagesRoot: null, shortcuts: [],
        skipProcessRoots: true, programsRoots: [programs], includeUninstall: false, scanInstallDirs: true,
      });

      const qfItems = all.filter(t => !t.ignored && t.appDir.toLowerCase().startsWith(path.join(roaming, 'com.quillforge.nebula').toLowerCase()));
      assert.ok(qfItems.length >= 2, 'unknown AI discovered from package.json description despite neutral bundle folder name');
      assert.ok(qfItems.every(t => t.groupName === 'QuillForge'), 'groupName comes from productName in app.asar package.json: ' + qfItems.map(t => t.groupName).join(','));
      assert.equal(new Set(qfItems.map(t => t.groupKey)).size, 1, 'all QuillForge partitions share ONE groupKey');
      assert.ok(qfItems.every(t => t.exePath && t.exePath.toLowerCase() === fakeExe.toLowerCase()), 'exePath points to real product exe');
      assert.ok(!qfItems.some(t => t.variantLabel.match(/[0-9a-f]{4}/i)), 'no raw hex hash suffix in labels');

      // Pre-existing switch on one physical target id must survive generic grouping and be auto-selected
      const switchedId = qfItems[0].id;
      core.vault.data.sites = [{ id: 's-ai', domain: 'a.com', label: 'A', cookies: [{ domain: '.a.com', name: 'c', value: '1', path: '/' }] }];
      core.state.setSwitch('s-ai', switchedId, true);

      const snap = core.snapshot();
      const names = snap.targets.map(t => t.name);
      assert.ok(names.includes('QuillForge'), 'QuillForge appears on homepage by real productName');
      assert.ok(names.includes('NebulaAI'), 'NebulaAI auto-detected by AI suffix name');
      assert.ok(names.includes('Flux AI'), 'Flux AI auto-detected by standalone AI word');
      assert.ok(!names.some(n => /DiskSweep|ollama/i.test(n)), 'non-AI cleaner and ollama webview cache stay off homepage');

      const qfRow = snap.targets.find(t => t.name === 'QuillForge');
      assert.equal(qfRow.id, switchedId, 'variant with existing enabled switch is auto-selected after grouping');
      assert.equal(qfRow.switchesEnabledCount, 1);
      const nbRow = snap.targets.find(t => t.name === 'NebulaAI');
      assert.notEqual(nbRow.groupKey, qfRow.groupKey, 'different unknown AIs get distinct groupKeys');
      void shortHash;
    } finally {
      core.dpapi.dispose();
    }
  } finally {
    __clearDiscoveryCaches();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("non-standard AI data locations: home dot dirs, WorkBuddy partition filter, portable exe-adjacent data and ProgramData are auto-discovered", async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const { scanTargets, __clearDiscoveryCaches } = require('../src/server/lib/discovery');
  const tmp = makeTempDir('lh-nonstandard-');
  __clearDiscoveryCaches();
  try {
    const roaming = path.join(tmp, 'Roaming');
    const local = path.join(tmp, 'Local');
    const home = path.join(tmp, 'Home');
    const programData = path.join(tmp, 'ProgramData');
    const programs = path.join(tmp, 'Programs');
    for (const d of [roaming, local, home, programData, programs]) fs.mkdirSync(d, { recursive: true });

    // WorkBuddy 非 Roaming 数据目录：~/.workbuddy/app/session；只保留内置浏览器分区，账号级 webview 被过滤
    makeProfileTree(path.join(home, '.workbuddy', 'app', 'session'), [
      'Partitions/agent-browser-preview-webview/Network/Cookies',
      'Partitions/account-webview/Network/Cookies',
    ]);
    // 任意陌生 AI 的非标准 home 隐藏目录（不在 APP_NAME_MAP）
    makeProfileTree(path.join(home, '.lumen-ai', 'app', 'session'), ['Network/Cookies', 'Default/Network/Cookies']);
    // 非隐藏但名称带 AI 证据的 home 目录 + ~/.config 下子目录
    makeProfileTree(path.join(home, 'StellarAI'), ['Default/Network/Cookies']);
    makeProfileTree(path.join(home, '.config', 'Flux AI', 'data', 'session'), ['Default/Network/Cookies']);
    // 便携版：exe 同目录 data/ 下放 Chromium 数据（不依赖 APP_NAME_MAP，名称/自报元数据带 AI 证据）
    const portableDir = path.join(programs, 'NovaAI');
    fs.mkdirSync(path.join(portableDir, 'resources', 'app'), { recursive: true });
    fs.writeFileSync(path.join(portableDir, 'NovaAI.exe'), 'MZ fake portable exe');
    fs.writeFileSync(path.join(portableDir, 'resources', 'app', 'package.json'), JSON.stringify({ name: 'novaai-desktop', productName: 'NovaAI', description: 'NovaAI desktop assistant' }));
    makeProfileTree(path.join(portableDir, 'data'), ['Network/Cookies']);
    // ProgramData 下 AI 应用数据
    makeProfileTree(path.join(programData, 'QuasarAI'), ['Default/Network/Cookies']);
    // 非 AI 隐藏目录应进入已忽略而非首页
    makeProfileTree(path.join(home, '.random-cache-app'), ['Default/Network/Cookies']);
    // 只有分区 Cookie 布局、没有 Local State 的 CEF 目录也应被发现
    makeCookiesDb(path.join(home, '.cobalt-ai', 'Partitions', 'cobalt-browser', 'Network', 'Cookies'));

    const state = {
      data: { targets: {}, customTargets: [], settings: {} },
      async saveConfig() {},
    };
    const all = await scanTargets(state, {
      appData: roaming, localAppData: local, packagesRoot: null, shortcuts: [], skipProcessRoots: true,
      programsRoots: [programs], includeUninstall: false, scanInstallDirs: true,
      homeDir: home, programData,
    });
    const visible = all.filter(t => !t.ignored);
    const findDb = suffix => all.find(t => t.cookieDb.toLowerCase().endsWith(suffix.toLowerCase()));
    const visibleDb = suffix => visible.find(t => t.cookieDb.toLowerCase().endsWith(suffix.toLowerCase()));

    const wb = visibleDb('Partitions\\agent-browser-preview-webview\\Network\\Cookies');
    assert.ok(wb, 'WorkBuddy ~/.workbuddy/app/session built-in browser partition should be discovered and visible');
    assert.equal(wb.groupName, 'WorkBuddy');
    assert.equal(wb.groupKey, 'workbuddy');
    assert.equal(findDb('Partitions\\account-webview\\Network\\Cookies'), undefined, 'WorkBuddy account-level webview partition must be filtered out');

    const nova = visibleDb('.lumen-ai\\app\\session\\Default\\Network\\Cookies');
    assert.ok(nova, 'unknown AI in home dot directory should be discovered');
    assert.equal(nova.groupName, 'Lumen Ai');
    assert.equal(new Set(visible.filter(t => t.appDir.toLowerCase().includes('.lumen-ai')).map(t => t.groupKey)).size, 1, 'partitions of one unknown AI merge into one group');
    assert.ok(visibleDb('.config\\Flux AI\\data\\session\\Default\\Network\\Cookies'), 'unknown AI under ~/.config should be discovered');
    assert.ok(visibleDb('StellarAI\\Default\\Network\\Cookies'), 'AI-named home directory should be discovered');
    assert.ok(visibleDb('NovaAI\\data\\Network\\Cookies'), 'portable exe-adjacent data directory should be discovered');
    assert.ok(visibleDb('QuasarAI\\Default\\Network\\Cookies'), 'ProgramData AI data should be discovered');
    assert.ok(visibleDb('.cobalt-ai\\Partitions\\cobalt-browser\\Network\\Cookies'), 'CEF partition without Local State should be discovered');

    const random = findDb('.random-cache-app\\Default\\Network\\Cookies');
    assert.ok(random, 'non-AI hidden dir may be scanned as ignored candidate');
    assert.equal(random.ignored, true, 'non-AI hidden dir stays ignored');
    assert.ok(!visible.some(t => t.cookieDb.toLowerCase().includes('.random-cache-app')));
  } finally {
    __clearDiscoveryCaches();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("generic AI scoring keeps word boundaries tight and handles camel/standalone AI tokens", () => {
  const { scoreAiEvidence } = require('../src/server/lib/discovery');
  for (const s of ['email-client', 'detail-viewer', 'main', 'THAI', 'openapi-tools', 'magpie', 'app.mangodisk.desktop', 'plumedrive']) {
    assert.equal(scoreAiEvidence({ folder: s }).isAi, false, s + ' must NOT score as AI');
  }
  for (const s of ['NovaAI', 'Foo AI', 'boltai', 'ai.stellar.desktop', 'AiWriter', 'StellarAI']) {
    assert.equal(scoreAiEvidence({ folder: s }).isAi, true, s + ' must score as AI');
  }
});

test("updater mirror preference, URL allowlist and loopback/HTTPS rules", () => {
  const { normalizeMirrorPref, buildDownloadCandidates, assertDownloadUrlAllowed, DEFAULT_MIRRORS } = require('../src/server/lib/updater');
  const official = 'https://github.com/mengyuruxing/login-hub/releases/download/v1.1.4/login-hub-windows-x64-v1.1.4.zip';
  assert.equal(normalizeMirrorPref('auto').mode, 'auto');
  assert.equal(normalizeMirrorPref('official').mode, 'official');
  assert.equal(normalizeMirrorPref('https://my-mirror.example.com').prefix, 'https://my-mirror.example.com/');
  assert.throws(() => normalizeMirrorPref('http://evil.example.com/'), /HTTPS/);
  assert.throws(() => normalizeMirrorPref('https://user:{{PASSWORD_rhaqm5gj}}@mirror.example.com/'), /密码|凭据/);

  assert.equal(buildDownloadCandidates(official, 'official').length, 1);
  assert.equal(buildDownloadCandidates(official, 'auto').length, 1 + DEFAULT_MIRRORS.length);
  assert.ok(buildDownloadCandidates(official, 'https://my-mirror.example.com/')[0].url.startsWith('https://my-mirror.example.com/'));

  assert.equal(assertDownloadUrlAllowed(official, 'auto'), official);
  assert.throws(() => assertDownloadUrlAllowed('https://gh-proxy.com/https://evil.com/x.zip', 'auto'), /GitHub/);
  assert.throws(() => assertDownloadUrlAllowed('https://evil.example.com/https://github.com/a.zip', 'auto'), /域名|受信任/);
  assert.throws(() => assertDownloadUrlAllowed('http://gh-proxy.com/https://github.com/a.zip', 'auto'), /HTTPS|受信任/);
});

test("updater SHA256SUMS and expanded_assets HTML parsing keeps each asset digest separate", () => {
  const { parseSha256Sums, parseExpandedAssetsHtml, extractTagFromLocation } = require('../src/server/lib/updater');
  const sums = parseSha256Sums(`${'a'.repeat(64)}  login-hub-windows-x64-v1.1.4.zip\r\n${'b'.repeat(64)} *Update-LoginHub.ps1\r\n`);
  assert.equal(sums.get('login-hub-windows-x64-v1.1.4.zip'), 'a'.repeat(64));
  assert.equal(sums.get('Update-LoginHub.ps1'), 'b'.repeat(64));
  assert.equal(extractTagFromLocation('https://github.com/mengyuruxing/login-hub/releases/tag/v1.1.4?x=1'), 'v1.1.4');

  const html = `
    <div><a href="/mengyuruxing/login-hub/releases/download/v1.1.4/login-hub-windows-x64-v1.1.4.zip"><span>zip</span></a>
      <span>35.03 MB</span><span value="sha256:${'c'.repeat(64)}">sha256:${'c'.repeat(64)}</span></div>
    <div><a href="/mengyuruxing/login-hub/releases/download/v1.1.4/login-hub-extension-chromium-v1.1.4.zip"><span>ext</span></a>
      <span>sha256:${'d'.repeat(64)}</span></div>`;
  const assets = parseExpandedAssetsHtml(html, 'v1.1.4');
  assert.equal(assets.length, 2);
  assert.equal(assets[0].digest, `sha256:${'c'.repeat(64)}`);
  assert.equal(assets[1].digest, `sha256:${'d'.repeat(64)}`);

  // 最后一个资产后面跟很长一段 HTML 时，摘要仍必须被解析到（不能只向后看固定 6000 字符）
  const longHtml = `<a href="/mengyuruxing/login-hub/releases/download/v1.1.4/login-hub-windows-x64-v1.1.4.zip">zip</a><span>${'x'.repeat(7000)}</span><span>sha256:${'e'.repeat(64)}</span>`;
  assert.equal(parseExpandedAssetsHtml(longHtml, 'v1.1.4')[0].digest, `sha256:${'e'.repeat(64)}`);
});

test("updater trusted SHA-256 requires official agreement or >=2 distinct mirrors, never trusts a single mirror", () => {
  const { resolveTrustedShaForAsset } = require('../src/server/lib/updater');
  const assetName = 'login-hub-windows-x64-v1.1.4.zip';
  const src = (trust, host, sha) => ({ trust, mirrorHost: host, assets: [{ name: assetName, digest: `sha256:${sha}` }] });
  const shaA = 'a'.repeat(64), shaB = 'b'.repeat(64), shaC = 'c'.repeat(64);

  // Official digest wins even if a mirror disagrees
  assert.deepEqual(resolveTrustedShaForAsset(assetName, [src('official', 'github.com', shaA), src('mirror', 'm1', shaB)]), { sha: shaA, trust: 'official' });
  // Two different mirrors agreeing is cross-checked
  const cross = resolveTrustedShaForAsset(assetName, [src('mirror', 'm1', shaA), src('mirror', 'm2', shaA), src('mirror', 'm3', shaB)]);
  assert.equal(cross.sha, shaA);
  // Single mirror alone is NOT trusted
  assert.equal(resolveTrustedShaForAsset(assetName, [src('mirror', 'm1', shaA), src('mirror', 'm2', shaB)]).sha, '');
  assert.equal(resolveTrustedShaForAsset(assetName, [src('mirror', 'm1', shaA)]).sha, '');
  // Two conflicting sha groups each with >=2 mirrors -> conflict (refuse)
  const conflict = resolveTrustedShaForAsset(assetName, [src('mirror', 'm1', shaC), src('mirror', 'm2', shaC), src('mirror', 'm3', shaA), src('mirror', 'm4', shaA)]);
  assert.equal(conflict.sha, '');
});

test("resolveLatestRelease falls back from GitHub API 403 to official HTML page digests", async () => {
  const { resolveLatestRelease } = require('../src/server/lib/updater');
  const sha = 'e'.repeat(64);
  const fetchImpl = async (url, opts = {}) => {
    if (url.includes('api.github.com')) return new Response('{"message":"API rate limit exceeded"}', { status: 403 });
    if (url === 'https://github.com/mengyuruxing/login-hub/releases/latest' && opts.redirect === 'manual') {
      return new Response('', { status: 302, headers: { location: 'https://github.com/mengyuruxing/login-hub/releases/tag/v1.1.4' } });
    }
    if (url.includes('/releases/expanded_assets/v1.1.4')) {
      return new Response(`<a href="/mengyuruxing/login-hub/releases/download/v1.1.4/login-hub-windows-x64-v1.1.4.zip">zip</a><span>sha256:${sha}</span>`, { status: 200 });
    }
    // mirrors fail in this scenario
    return new Response('bad gateway', { status: 502 });
  };
  const rel = await resolveLatestRelease({ mirrorPref: 'auto', fetchImpl, timeoutMs: 3000 });
  assert.equal(rel.tag_name, 'v1.1.4');
  assert.equal(rel.tagCrossChecked, true);
  assert.ok(rel.sourceLabel.includes('官方网页'));
  const asset = rel.assets.find(a => a.name === 'login-hub-windows-x64-v1.1.4.zip');
  assert.ok(asset);
  assert.equal(asset.digest, `sha256:${sha}`);
});

test("resolveLatestRelease fetches SHA256SUMS when official HTML page is missing an asset digest", async () => {
  const { resolveLatestRelease } = require('../src/server/lib/updater');
  const sha = 'a1'.repeat(32);
  const fetchImpl = async (url, opts = {}) => {
    if (url.includes('api.github.com')) return new Response('{"message":"rate limited"}', { status: 403 });
    if (url === 'https://github.com/mengyuruxing/login-hub/releases/latest' && opts.redirect === 'manual') {
      return new Response('', { status: 302, headers: { location: 'https://github.com/mengyuruxing/login-hub/releases/tag/v1.1.4' } });
    }
    if (url.includes('/releases/expanded_assets/v1.1.4')) {
      // 模拟 GitHub 页面结构变动导致该资产没有解析出 sha256
      return new Response('<a href="/mengyuruxing/login-hub/releases/download/v1.1.4/login-hub-windows-x64-v1.1.4.zip">zip</a><span>35.03 MB</span>', { status: 200 });
    }
    if (url === 'https://github.com/mengyuruxing/login-hub/releases/download/v1.1.4/SHA256SUMS.txt') {
      return new Response(`${sha}  login-hub-windows-x64-v1.1.4.zip\n`, { status: 200 });
    }
    return new Response('bad gateway', { status: 502 });
  };
  const rel = await resolveLatestRelease({ mirrorPref: 'auto', fetchImpl, timeoutMs: 3000 });
  const asset = rel.assets.find(a => a.name === 'login-hub-windows-x64-v1.1.4.zip');
  assert.ok(asset);
  assert.equal(asset.digest, `sha256:${sha}`);
  assert.equal(asset.hashTrust, 'official');
});

test("resolveLatestRelease falls back to mirrors when both official sources fail, and withholds digest if only one mirror responds", async () => {
  const { resolveLatestRelease } = require('../src/server/lib/updater');
  const sha = 'f'.repeat(64);
  const makeFetch = includeSecond => async (url) => {
    if (url.includes('api.github.com/repos/') && url.includes('gh-proxy.com')) {
      return new Response(JSON.stringify({ tag_name: 'v1.1.4', assets: [{ name: 'login-hub-windows-x64-v1.1.4.zip', digest: `sha256:${sha}`, size: 1234 }] }), { status: 200 });
    }
    if (includeSecond && url.includes('api.github.com/repos/') && url.includes('ghproxy.net')) {
      return new Response(JSON.stringify({ tag_name: 'v1.1.4', assets: [{ name: 'login-hub-windows-x64-v1.1.4.zip', digest: `sha256:${sha}`, size: 1234 }] }), { status: 200 });
    }
    return new Response('unreachable', { status: 502 });
  };
  const rel2 = await resolveLatestRelease({ mirrorPref: 'auto', fetchImpl: makeFetch(true), timeoutMs: 3000 });
  assert.equal(rel2.tagCrossChecked, true);
  assert.equal(rel2.assets[0].hashTrust, 'mirror-cross-checked');
  assert.equal(rel2.assets[0].digest, `sha256:${sha}`);

  const rel1 = await resolveLatestRelease({ mirrorPref: 'auto', fetchImpl: makeFetch(false), timeoutMs: 3000 });
  assert.equal(rel1.tagCrossChecked, false);
  assert.equal(rel1.assets[0].digest, '', 'single-mirror-only digest must NOT be trusted for installation');
});

test("downloadVerifiedAsset auto-selects mirror and falls back to next source on corrupt hash or HTTP failure", async () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { downloadVerifiedAsset, sha256Buffer } = require('../src/server/lib/updater');
  const goodBuf = Buffer.concat([Buffer.from('PK\x03\x04'), Buffer.alloc(2048, 7)]);
  const expectedSha = sha256Buffer(goodBuf);
  const asset = { name: 'login-hub-windows-x64-v1.1.4.zip', size: goodBuf.length, browser_download_url: 'https://github.com/mengyuruxing/login-hub/releases/download/v1.1.4/login-hub-windows-x64-v1.1.4.zip' };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lh-mirror-dl-'));
  try {
    // Case 1: fastest mirror serves garbage -> discard -> next mirror succeeds
    const probeImpl = async cand => ({
      ...cand, ok: true,
      latencyMs: cand.label === 'gh-proxy.com' ? 5 : cand.label === 'ghproxy.net' ? 10 : 100,
      probedTotal: goodBuf.length,
    });
    const badBig = Buffer.concat([Buffer.from('PK\x03\x04'), Buffer.alloc(2048, 9)]);
    const fetchImpl = async (url) => {
      if (url.includes('gh-proxy.com')) return new Response(badBig, { status: 200 });
      if (url.includes('ghproxy.net')) return new Response(goodBuf, { status: 200 });
      throw new Error('official should not even be needed');
    };
    const r1 = await downloadVerifiedAsset(asset, path.join(tmp, 'ok1.zip'), { sha256: expectedSha, mirrorPref: 'auto', fetchImpl, probeImpl, probeTimeoutMs: 1000 });
    assert.equal(r1.verified, true);
    assert.equal(r1.mirrorUsed, 'ghproxy.net');
    assert.equal(r1.attempts, 2);

    // Case 2: all mirrors return wrong bytes -> rejects, leaves no installed file
    const badFetch = async () => new Response(badBig, { status: 200 });
    await assert.rejects(
      downloadVerifiedAsset(asset, path.join(tmp, 'bad.zip'), { sha256: expectedSha, mirrorPref: 'auto', fetchImpl: badFetch, probeImpl, probeTimeoutMs: 1000 }),
      /所有下载源均失败/
    );
    assert.equal(fs.existsSync(path.join(tmp, 'bad.zip')), false);

    // Case 3: missing sha256 is refused outright
    await assert.rejects(downloadVerifiedAsset(asset, path.join(tmp, 'nosha.zip'), { sha256: '' }), err => err.code === 'PACKAGE_DIGEST_MISSING');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("downloadVerifiedAsset switches away from a mirror that answers fast but trickles bytes (sustained low speed)", async () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { downloadVerifiedAsset, sha256Buffer } = require('../src/server/lib/updater');
  const goodBuf = Buffer.concat([Buffer.from('PK\x03\x04'), Buffer.alloc(4096, 3)]);
  const expectedSha = sha256Buffer(goodBuf);
  const asset = { name: 'login-hub-windows-x64-v1.1.4.zip', size: goodBuf.length, browser_download_url: 'https://github.com/mengyuruxing/login-hub/releases/download/v1.1.4/login-hub-windows-x64-v1.1.4.zip' };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lh-slow-dl-'));
  try {
    const probeImpl = async cand => ({ ...cand, ok: true, latencyMs: cand.label === 'gh-proxy.com' ? 5 : cand.label === 'ghproxy.net' ? 20 : 100, probedTotal: goodBuf.length });
    const slowFetch = async (url) => {
      if (url.includes('gh-proxy.com')) {
        let sent = 0;
        const stream = new ReadableStream({
          async pull(controller) {
            await new Promise(r => setTimeout(r, 15));
            if (sent >= goodBuf.length) { controller.close(); return; }
            const n = Math.min(512, goodBuf.length - sent);
            controller.enqueue(new Uint8Array(goodBuf.subarray(sent, sent + n)));
            sent += n;
          },
        });
        return new Response(stream, { status: 200, headers: { 'content-length': String(goodBuf.length) } });
      }
      if (url.includes('ghproxy.net')) return new Response(goodBuf, { status: 200 });
      throw new Error('unused');
    };
    const r = await downloadVerifiedAsset(asset, path.join(tmp, 'ok.zip'), { sha256: expectedSha, mirrorPref: 'auto', fetchImpl: slowFetch, probeImpl, probeTimeoutMs: 500, minSpeedBps: 100 * 1024, speedGraceMs: 80 });
    assert.equal(r.verified, true);
    assert.equal(r.mirrorUsed, 'ghproxy.net');
    assert.equal(r.attempts, 2);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("buildApplyScript 的 Write-UpdStatus 在真实 PowerShell 中写出 4 行 key=value（修复逗号优先级把多行拼成一行）", () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { execFileSync } = require('node:child_process');
  const { buildApplyScript } = require('../src/server/lib/updater');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lh-status-ps-'));
  try {
    const statusFile = path.join(tmp, 'update-status.txt');
    const script = buildApplyScript({ installDir: tmp, stagingDir: tmp, oldPid: '1', dataDir: tmp, logFile: path.join(tmp, 'update.log'), copyFilesJoined: 'package.json', statusFile, expectedVersion: '1.1.7' });
    const m = script.match(/function Write-UpdStatus\([\s\S]*?\r?\n\}/);
    assert.ok(m, 'Write-UpdStatus function present in generated script');
    const msg = '覆盖失败：拒绝访问（权限不足）';
    const msgB64 = Buffer.from(msg, 'utf8').toString('base64');
    const harness = [
      `$statusFile = '${statusFile.replace(/'/g, "''")}'`,
      "$targetVersion = '1.1.7'",
      m[0],
      `Write-UpdStatus 'failed' ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${msgB64}')))`,
    ].join('\n');
    const harnessFile = path.join(tmp, 'harness.ps1');
    fs.writeFileSync(harnessFile, harness, 'ascii');
    execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', harnessFile], { windowsHide: true, timeout: 30000 });
    const lines = fs.readFileSync(statusFile, 'utf8').split(/\r?\n/).filter(Boolean);
    assert.equal(lines.length, 4, 'status file must have 4 lines, got: ' + lines.join(' | '));
    assert.equal(lines[0], 'state=failed');
    assert.equal(lines[1], 'version=1.1.7');
    assert.ok(/^time=\d+$/.test(lines[2]));
    assert.equal(lines[3], 'messageB64=' + msgB64);
    assert.equal(Buffer.from(lines[3].slice('messageB64='.length), 'base64').toString('utf8'), msg);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Updater snapshot exposes mirror mode and decodes Chinese failure message from update-status.txt", () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { Updater } = require('../src/server/lib/updater');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lh-upd-state-'));
  try {
    const msg = '覆盖失败：拒绝访问（权限不足）';
    const b64 = Buffer.from(msg, 'utf8').toString('base64');
    fs.writeFileSync(path.join(tmp, 'update-status.txt'), ['state=failed', 'version=1.1.4', `time=${Date.now()}`, `messageB64=${b64}`].join('\r\n'));
    const u = new Updater({ currentVersion: '1.1.3', installRoot: tmp, dataDir: tmp, getSettings: () => ({ updateMirror: 'auto' }) });
    const s = u.snapshot();
    assert.equal(s.checking, false);
    assert.equal(s.mirrorMode, 'auto');
    assert.equal(s.lastResult.state, 'failed');
    assert.equal(s.lastResult.message, msg);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
