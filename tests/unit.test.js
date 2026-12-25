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
  core.vault = { getInternal: id => (id.startsWith('s') ? { id } : null) };
  core.state = {
    data: {
      targets: { t1: { id: 't1', ignored: false }, ti: { id: 'ti', ignored: true } },
      cellStatus: {
        's1|t1': { state: 'pending' },
        's2|t1': { state: 'ok' },
        's3|t1': { state: 'pending_off' },
        's4|ti': { state: 'pending' },
        'missing|t1': { state: 'pending' },
      },
    },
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
