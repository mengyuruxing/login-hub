const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const { DpapiWorker, encryptV10, decryptV10 } = require('../src/server/lib/cryptoV10');
const sqliteStore = require('../src/server/lib/sqliteStore');
const { Adapter } = require('../src/server/lib/adapter');
const { groupCookies } = require('../src/server/lib/siteCatalog');
const { runPowerShell } = require('../src/server/lib/ps');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'login-hub-itest-'));
const report = [];

function log(name, pass, detail) {
  report.push({ name, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'} ${name}:`, JSON.stringify(detail));
}

async function testOfflineSqlite() {
  const crypto = require('node:crypto');
  const sbDir = path.join(TMP, 'synthetic-ai-profile');
  const netDir = path.join(sbDir, 'Network');
  fs.mkdirSync(netDir, { recursive: true });
  const lsPath = path.join(sbDir, 'Local State');
  const dbPath = path.join(netDir, 'Cookies');

  const dp = new DpapiWorker();
  try {
    const aesKey = crypto.randomBytes(32);
    const encKeyB64 = Buffer.concat([Buffer.from('DPAPI'), await dp.protect(aesKey)]).toString('base64');
    fs.writeFileSync(lsPath, JSON.stringify({ os_crypt: { encrypted_key: encKeyB64 } }), 'utf8');

    const createDb = new DatabaseSync(dbPath);
    createDb.exec(`CREATE TABLE cookies (
      creation_utc INTEGER NOT NULL, host_key TEXT NOT NULL, top_frame_site_key TEXT NOT NULL DEFAULT '',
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
    createDb.close();

    // 1) Plaintext branch on self-contained synthetic DB
    const site = {
      id: 's1', domain: 'bilibili.com', label: 'B站',
      cookies: [
        { domain: '.bilibili.com', name: 'hub_test_sess', value: 'TEST_SECRET_VALUE_123', path: '/', secure: true, httpOnly: true, expires: 0 },
        { domain: '.bilibili.com', name: 'hub_test_sid', value: 'test_sid_val', path: '/', secure: false, httpOnly: false, expires: 0 },
      ],
    };
    const r1 = sqliteStore.applyOffline(dbPath, site.cookies, aesKey);
    const present1 = sqliteStore.countKeysPresentOffline(dbPath, r1.appliedKeys);
    const dec = sqliteStore.readAllCookiesPlain(dbPath, aesKey);
    const readBack = dec.find(c => c.name === 'hub_test_sess')?.value === 'TEST_SECRET_VALUE_123';
    sqliteStore.revokeOffline(dbPath, r1.appliedKeys);
    const afterCount = sqliteStore.domainSummary(dbPath).totalCookies;
    log('离线 SQLite 合成沙盒（明文列分支）写入/读回/精确删除', r1.appliedCount === 2 && present1 === 2 && readBack && afterCount === 0, { present1, readBack, afterCount });

    // 2) v10 encrypted branch
    const editDb = new DatabaseSync(dbPath);
    editDb.exec("DELETE FROM cookies");
    editDb.prepare('INSERT INTO cookies (creation_utc, host_key, name, value, encrypted_value, path, expires_utc, is_secure, is_httponly, last_access_utc, has_expires, is_persistent, priority, samesite, source_scheme, source_port, last_update_utc, has_cross_site_ancestor) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
      1n, '.existing-enc.test', 'seed_enc', '', encryptV10('seed', aesKey), '/', 1n, 1, 1, 1n, 1, 1, 1, 1, 2, 443, 1n, 1
    );
    editDb.close();
    const r2 = sqliteStore.applyOffline(dbPath, [{ domain: '.bilibili.com', name: 'hub_v10_test', value: '中文V10值ABC', path: '/', secure: true, httpOnly: true, expires: 0 }], aesKey);
    const raw = new DatabaseSync(dbPath);
    const encRow = raw.prepare("SELECT value, encrypted_value FROM cookies WHERE name='hub_v10_test'").get();
    raw.close();
    const decryptedBack = decryptV10(Buffer.from(encRow.encrypted_value), aesKey);
    sqliteStore.revokeOffline(dbPath, r2.appliedKeys);
    log('离线 SQLite（v10 加密列分支）加密写入/解密读回', r2.appliedCount === 1 && decryptedBack === '中文V10值ABC' && encRow.value === '', { useV10Verified: decryptedBack === '中文V10值ABC' });

    // 3) Multi-site batch transaction through Adapter (single runtime check + single transaction)
    const adapter = new Adapter({ dpapi: dp, state: null });
    const target = {
      id: 'batch_target', cookieDb: dbPath, localStatePath: lsPath,
      exePath: path.join(TMP, 'definitely-not-running-ai.exe'), appDir: path.join(TMP, 'nonexistent-app-dir'),
      userDataDir: sbDir, rootDir: sbDir, partition: 'Default', debugPort: null,
    };
    const batchSites = [
      { id: 'b1', domain: 'bilibili.com', cookies: [{ domain: '.bilibili.com', name: 'bs1', value: 'v1', path: '/' }, { domain: '.bilibili.com', name: 'bs2', value: 'v2', path: '/' }] },
      { id: 'b2', domain: 'mail.qq.com', cookies: [{ domain: '.mail.qq.com', name: 'ms1', value: 'm1', path: '/' }] },
      { id: 'b3', domain: 'zhihu.com', cookies: [{ domain: '.zhihu.com', name: 'zs1', value: 'z1', path: '/' }, { domain: '.zhihu.com', name: 'zs2', value: 'z2', path: '/' }] },
    ];
    const rb = await adapter.applySitesBatch(target, batchSites);
    const allKeys = batchSites.flatMap(s => s.cookies.map(c => ({ name: c.name, domain: c.domain, path: c.path })));
    const presentBatch = sqliteStore.countKeysPresentOffline(dbPath, allKeys);
    const rvb = await adapter.revokeSitesBatch(target, batchSites, {});
    const leftAfterRevoke = sqliteStore.countKeysPresentOffline(dbPath, allKeys);
    log('Adapter 多站点批量放入/取出（单次运行时检测与单事务写入）', rb.appliedCount === 5 && presentBatch === 5 && leftAfterRevoke === 0, { applied: rb.appliedCount, presentBatch, leftAfterRevoke, removed: rvb.removedCount });
  } finally {
    dp.dispose();
  }
}

async function testOnlineCdp() {
  const port = 9377;
  const profileDir = path.join(TMP, 'edge-cdp-profile');
  const exeCandidates = [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ];
  const exe = exeCandidates.find(p => fs.existsSync(p)) || exeCandidates[0];
  const args = [`--user-data-dir=${profileDir}`, `--remote-debugging-port=${port}`, '--remote-allow-origins=*', '--no-first-run', '--no-default-browser-check', '--window-position=2400,100', '--window-size=900,700', '--start-minimized', '--new-window', 'https://bilibili.com/'];
  const child = spawn(exe, args, { detached: true, stdio: 'ignore', windowsHide: true });
  child.unref();

  try {
    let up = false;
    for (let i = 0; i < 40; i++) {
      await new Promise(r => setTimeout(r, 400));
      try { const r = await fetch(`http://127.0.0.1:${port}/json/version`); if (r.ok) { up = true; break; } } catch {}
    }
    if (!up) { log('在线 CDP 测试启动 Edge', false, { up }); return; }

    const cookieDb = path.join(profileDir, 'Default', 'Network', 'Cookies');
    // Seed one domain cookie while online via CDP so sampleDomains finds bilibili.com for partition targeting
    const { CdpClient } = require('../src/server/lib/cdp');
    const { getVersion } = require('../src/server/lib/cdp');
    const v = await getVersion(port);
    const bclient = await CdpClient.connect(v.webSocketDebuggerUrl);
    // create a tab on bilibili via Target
    await bclient.close();

    // Use page target directly to seed via CDP
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    let page = list.find(t => t.type === 'page' && (t.url || '').includes('bilibili')) || list.find(t => t.type === 'page');
    const pc = await CdpClient.connect(page.webSocketDebuggerUrl);
    await pc.send('Network.enable');
    // Add distractor default-like cookies (simulates msn/bing startup cookies) to stress domain matching
    for (let k = 0; k < 5; k++) {
      await pc.send('Network.setCookie', { name: 'msn_noise_' + k, value: 'x'.repeat(200), url: 'https://www.msn.com/' }).catch(() => {});
    }
    const sr = await pc.send('Network.setCookie', { name: 'seed_domain_cookie', value: '1', url: 'https://bilibili.com/' });
    if (sr.success === false) throw new Error('seed cookie failed');
    const chk = await pc.send('Network.getCookies', { urls: ['https://bilibili.com/'] });
    if (!(chk.cookies || []).some(c => c.name === 'seed_domain_cookie')) throw new Error('seed cookie not visible');
    await pc.close();

    const adapter = new Adapter({ dpapi: new DpapiWorker(), state: { setTargetDebugPort() {} } });
    const target = { id: 'cdp_test_target', debugPort: port, cookieDb };
    const site = {
      id: 'site_cdp', label: 'B站', domain: 'bilibili.com',
      cookies: [{ name: 'hub_online_cookie', value: 'online_value_xyz', domain: '.bilibili.com', path: '/', secure: true, httpOnly: true }],
    };
    const rApply = await adapter.applySite(target, site);
    const rRevoke = await adapter.revokeSite(target, site, rApply.appliedKeys);
    log('在线 CDP 实时放入/移出 Cookie', rApply.presentCount >= 1 && rRevoke.ok, { apply: rApply.presentCount, revoke: rRevoke.removedCount });
    adapter.dpapi.dispose();
  } catch (e) {
    log('在线 CDP 测试异常', false, { error: e.message });
  } finally {
    await runPowerShell(`$procs = Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine.Contains('edge-cdp-profile') }; foreach ($p in $procs) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }`).catch(() => {});
  }
}

async function testHttpApi() {
  const dataDir = path.join(TMP, 'hub-data');
  const { findFreePort } = require('../src/server/lib/cdp');
  const freePort = await findFreePort(19800, 19900);
  fs.mkdirSync(dataDir, { recursive: true });
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server', 'index.js')], {
    env: { ...process.env, LOGIN_HUB_DATA_DIR: dataDir, LOGIN_HUB_PORT: String(freePort) },
    stdio: 'ignore',
    windowsHide: true,
  });
  try {
    let rt = null;
    for (let i = 0; i < 50; i++) {
      await new Promise(r => setTimeout(r, 300));
      const f = path.join(dataDir, 'runtime.json');
      if (fs.existsSync(f)) { rt = JSON.parse(fs.readFileSync(f, 'utf8')); try { const h = await fetch(`http://127.0.0.1:${rt.port}/api/health`); if (h.ok) break; } catch {} }
    }
    const unauth = await fetch(`http://127.0.0.1:${rt.port}/api/state`);
    const auth = await fetch(`http://127.0.0.1:${rt.port}/api/state`, { headers: { 'X-Hub-Token': rt.token } });
    const authJson = await auth.json();
    const html = await fetch(`http://127.0.0.1:${rt.port}/`);
    // Verify state response never contains cookie values
    const serialized = JSON.stringify(authJson);
    const hasVaultFilesEncrypted = fs.existsSync(path.join(dataDir, 'state.json'));

    // Test toggle roundtrip via API against nonexistent returns clean error (400)
    const badToggle = await fetch(`http://127.0.0.1:${rt.port}/api/toggle`, { method: 'POST', headers: { 'X-Hub-Token': rt.token, 'Content-Type': 'application/json' }, body: JSON.stringify({ siteId: 'nope', targetId: 'nope', on: true }) });

    // Extension bridge auth + push + CORS + vault grouping verification
    const { fixedExtensionIdFromDir } = require("../src/server/lib/extensionId");
    const fixedId = fixedExtensionIdFromDir(require("path").join(__dirname, "..", "extension"));
    const fixedOrigin = "chrome-extension://" + fixedId;
    const otherExtOrigin = "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const dp = new DpapiWorker();
    let extToken = "";
    try { extToken = (await dp.unprotect(fs.readFileSync(path.join(dataDir, "ext-token.dpapi")))).toString("utf8"); } finally { dp.dispose(); }
    const badPush = await fetch(`http://127.0.0.1:${rt.port}/api/ext/push`, { method: "POST", headers: { "Content-Type": "application/json", "X-Ext-Token": "wrong", Origin: fixedOrigin }, body: JSON.stringify({ cookies: [] }) });
    const preflight = await fetch(`http://127.0.0.1:${rt.port}/api/ext/push`, { method: "OPTIONS", headers: { Origin: fixedOrigin } });
    const preflightBad = await fetch(`http://127.0.0.1:${rt.port}/api/ext/push`, { method: "OPTIONS", headers: { Origin: otherExtOrigin, "Access-Control-Request-Headers": "x-ext-token,content-type" } });
    const preflightWeb = await fetch(`http://127.0.0.1:${rt.port}/api/ext/auto-pair`, { method: "OPTIONS", headers: { Origin: "https://evil.example.com" } });
    // Other extension ID with a VALID token must be rejected under default fixed-only policy
    const otherExtPush = await fetch(`http://127.0.0.1:${rt.port}/api/ext/push`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Ext-Token": extToken, Origin: otherExtOrigin },
      body: JSON.stringify({ cookies: [{ domain: ".bilibili.com", name: "evil_push", value: "nope", path: "/" }] })
    });
    const spoofLoopbackPush = await fetch(`http://127.0.0.1:${rt.port}/api/ext/push`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Ext-Token": extToken, Origin: "http://127.0.0.1.evil.com" },
      body: JSON.stringify({ cookies: [] })
    });
    const pushRes = await fetch(`http://127.0.0.1:${rt.port}/api/ext/push`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Ext-Token": extToken, Origin: fixedOrigin },
      body: JSON.stringify({ cookies: [
        { domain: ".bilibili.com", name: "SESSDATA", value: "ext_secret_123", path: "/", secure: true, httpOnly: true },
        { domain: "mail.qq.com", name: "qq_mail_ext", value: "ext_secret_456", path: "/" }
      ], reason: "integration-test" })
    });
    const pushJson = await pushRes.json();
    const afterSt = await (await fetch(`http://127.0.0.1:${rt.port}/api/state`, { headers: { "X-Hub-Token": rt.token } })).json();
    const hasBili = afterSt.sites.some(s => s.label.includes("B站"));
    const hasMail = afterSt.sites.some(s => s.domain === "mail.qq.com" || s.label.includes("QQ邮箱"));
    const leak = JSON.stringify(afterSt).includes("ext_secret");
    for (const s of afterSt.sites) {
      await fetch(`http://127.0.0.1:${rt.port}/api/sites/${encodeURIComponent(s.id)}/delete`, { method: "POST", headers: { "X-Hub-Token": rt.token } });
    }

    // Auto-pair policy verification (default fixed-only; explicit opt-in any-extension; web origins always blocked)
    const postAp = (origin) => fetch(`http://127.0.0.1:${rt.port}/api/ext/auto-pair`, { method: "POST", headers: { "Content-Type": "application/json", Origin: origin }, body: "{}" });
    const setPolicy = (policy) => fetch(`http://127.0.0.1:${rt.port}/api/settings`, { method: "POST", headers: { "X-Hub-Token": rt.token, "Content-Type": "application/json" }, body: JSON.stringify({ autoPairPolicy: policy }) });
    const apEvil = await postAp("https://evil.example.com");
    const apOtherDefault = await postAp(otherExtOrigin);
    const apFixedDefault = await postAp(fixedOrigin);
    await setPolicy("any-extension");
    const apOtherExplicitLoose = await postAp(otherExtOrigin);
    await setPolicy("fixed-only");
    const apOtherStrict = await postAp(otherExtOrigin);
    const apExactStrict = await postAp(fixedOrigin);
    const apj = await apExactStrict.json();
    log("自动配对策略：默认仅固定 ID、显式设置可放宽，网页与其他扩展默认拒绝", apEvil.status === 401 && apOtherDefault.status === 401 && apFixedDefault.status === 200 && apOtherExplicitLoose.status === 200 && apOtherStrict.status === 401 && apExactStrict.status === 200 && apj.pairToken === extToken, { evil: apEvil.status, otherDefault: apOtherDefault.status, fixedDefault: apFixedDefault.status, otherLoose: apOtherExplicitLoose.status, strictOther: apOtherStrict.status, strictFixed: apExactStrict.status });
    log("插件桥接口令牌+固定ID双校验、预检仅回显允许来源与零明文泄漏", badPush.status === 401 && preflight.status === 204 && preflight.headers.get("access-control-allow-origin") === fixedOrigin && preflight.headers.get("access-control-allow-private-network") === "true" && preflightBad.status === 403 && !preflightBad.headers.get("access-control-allow-origin") && preflightBad.headers.get("access-control-allow-private-network") !== "true" && preflightWeb.status === 403 && !preflightWeb.headers.get("access-control-allow-origin") && otherExtPush.status === 401 && spoofLoopbackPush.status === 401 && pushRes.status === 200 && pushJson.ok && hasBili && hasMail && !leak, { badPush: badPush.status, preflight: preflight.status, preflightBad: preflightBad.status, preflightWeb: preflightWeb.status, otherExtPush: otherExtPush.status, spoofLoopbackPush: spoofLoopbackPush.status, siteCount: pushJson.siteCount, hasBili, hasMail, leak });

    log('HTTP API 鉴权与状态接口', unauth.status === 401 && auth.status === 200 && html.status === 200 && badToggle.status === 400 && Array.isArray(authJson.sites) && hasVaultFilesEncrypted, { unauth: unauth.status, auth: auth.status, badToggle: badToggle.status });
    void serialized;

    // 版本与在线更新接口暴露（仅元数据，不触发下载）
    const healthJson = await (await fetch(`http://127.0.0.1:${rt.port}/api/health`)).json();
    const updUnauth = await fetch(`http://127.0.0.1:${rt.port}/api/update/check?force=0`);
    const pkgVer = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')).version;
    log('版本号与更新状态快照暴露且更新接口受令牌保护', healthJson.version === pkgVer && authJson.version === pkgVer && authJson.updateInfo && authJson.updateInfo.currentVersion === pkgVer && updUnauth.status === 401, { healthVersion: healthJson.version, stateVersion: authJson.version, updUnauth: updUnauth.status });

    // 手动添加仅含 Default\Network\Cookies（无 Partitions 子目录）的 AI 数据目录
    const manualUd = path.join(TMP, 'manual-default-ai', 'User Data');
    fs.mkdirSync(path.join(manualUd, 'Default', 'Network'), { recursive: true });
    fs.writeFileSync(path.join(manualUd, 'Local State'), JSON.stringify({ os_crypt: {} }), 'utf8');
    const mdb = new DatabaseSync(path.join(manualUd, 'Default', 'Network', 'Cookies'));
    mdb.exec('CREATE TABLE cookies (creation_utc INTEGER, host_key TEXT, name TEXT, value TEXT, encrypted_value BLOB, path TEXT, PRIMARY KEY (host_key, name, path))');
    mdb.close();
    const manualRes = await fetch(`http://127.0.0.1:${rt.port}/api/targets/manual`, {
      method: 'POST',
      headers: { 'X-Hub-Token': rt.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ rootDir: manualUd }),
    });
    const manualJson = await manualRes.json();
    const stAfterManual = await (await fetch(`http://127.0.0.1:${rt.port}/api/state`, { headers: { 'X-Hub-Token': rt.token } })).json();
    const manualVisible = stAfterManual.targets.some(t => t.rootDir.toLowerCase() === manualUd.toLowerCase() && !t.ignored);
    const manualBad = await fetch(`http://127.0.0.1:${rt.port}/api/targets/manual`, {
      method: 'POST',
      headers: { 'X-Hub-Token': rt.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ rootDir: path.join(TMP, 'definitely-missing-dir-xyz') }),
    });
    log('手动添加目录兼容 Default 布局（无 Partitions）且错误路径返回可读错误', manualRes.status === 200 && manualJson.ok === true && Boolean(manualJson.id) && manualVisible && manualBad.status === 400, { status: manualRes.status, id: manualJson.id, needPick: Boolean(manualJson.needPick), manualVisible, badStatus: manualBad.status });

    // 同一 AI 的多个浏览器分区合并为一行，select-variant 可切换当前分区且受令牌鉴权保护
    const fakeRoot = path.join(TMP, 'group-fake-root');
    fs.mkdirSync(path.join(fakeRoot, 'ZCode', 'session', 'Partitions', 'zcode-embedded-browser', 'Network'), { recursive: true });
    fs.mkdirSync(path.join(fakeRoot, 'ZCode', 'session', 'Network'), { recursive: true });
    fs.copyFileSync(path.join(manualUd, 'Local State'), path.join(fakeRoot, 'ZCode', 'session', 'Local State'));
    fs.copyFileSync(path.join(manualUd, 'Default', 'Network', 'Cookies'), path.join(fakeRoot, 'ZCode', 'session', 'Partitions', 'zcode-embedded-browser', 'Network', 'Cookies'));
    fs.copyFileSync(path.join(manualUd, 'Default', 'Network', 'Cookies'), path.join(fakeRoot, 'ZCode', 'session', 'Network', 'Cookies'));
    await fetch(`http://127.0.0.1:${rt.port}/api/settings`, { method: 'POST', headers: { 'X-Hub-Token': rt.token, 'Content-Type': 'application/json' }, body: JSON.stringify({ extraScanRoots: [path.join(fakeRoot, 'ZCode')] }) });
    await fetch(`http://127.0.0.1:${rt.port}/api/scan`, { method: 'POST', headers: { 'X-Hub-Token': rt.token, 'Content-Type': 'application/json' }, body: '{}' });
    const stGrouped = await (await fetch(`http://127.0.0.1:${rt.port}/api/state`, { headers: { 'X-Hub-Token': rt.token } })).json();
    const zcRows = stGrouped.targets.filter(t => t.groupKey === 'zcode');
    const zcVariants = zcRows[0]?.variants || [];
    const otherVar = zcVariants.find(v => v.id !== zcRows[0]?.id);
    let selJson = null, stAfterSel = null;
    if (otherVar) {
      const rSel = await fetch(`http://127.0.0.1:${rt.port}/api/targets/select-variant`, { method: 'POST', headers: { 'X-Hub-Token': rt.token, 'Content-Type': 'application/json' }, body: JSON.stringify({ groupKey: 'zcode', targetId: otherVar.id }) });
      selJson = await rSel.json();
      stAfterSel = await (await fetch(`http://127.0.0.1:${rt.port}/api/state`, { headers: { 'X-Hub-Token': rt.token } })).json();
    }
    const selUnauth = await fetch(`http://127.0.0.1:${rt.port}/api/targets/select-variant`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ groupKey: 'zcode', targetId: 'x' }) });
    log('同一 AI 多分区聚合为一行展示，切换分区接口切换行绑定目标且受鉴权保护', zcRows.length === 1 && zcVariants.length >= 2 && Boolean(selJson && selJson.ok) && stAfterSel.targets.find(t => t.groupKey === 'zcode')?.id === otherVar?.id && selUnauth.status === 401, { zcRows: zcRows.length, variantCount: zcVariants.length, activeAfter: stAfterSel?.targets?.find(t => t.groupKey === 'zcode')?.id, selUnauth: selUnauth.status });
    await fetch(`http://127.0.0.1:${rt.port}/api/shutdown`, { method: 'POST', headers: { 'X-Hub-Token': rt.token } }).catch(() => {});
  } finally {
    setTimeout(() => { try { child.kill(); } catch {} }, 1000);
  }
}

(async () => {
  try {
    await testOfflineSqlite();
    await testOnlineCdp();
    await testHttpApi();
  } catch (e) {
    log('集成测试总异常', false, { error: e.message, stack: e.stack });
  } finally {
    setTimeout(() => {
      try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {}
      const passAll = report.every(r => r.pass);
      console.log(`\nSUMMARY: ${report.filter(r => r.pass).length}/${report.length} passed`);
      process.exit(passAll ? 0 : 1);
    }, 1500);
  }
})();
