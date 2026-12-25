const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { CdpClient, findFreePort, listTargets } = require('../src/server/lib/cdp');
const { DpapiWorker } = require('../src/server/lib/cryptoV10');
const { runPowerShell } = require('../src/server/lib/ps');

const sleep = ms => new Promise(r => setTimeout(r, ms));
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lh-ext-e2e-'));
const results = [];

function record(name, pass, detail) {
  results.push({ name, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'} ${name}:`, JSON.stringify(detail));
}

async function safeRm(target) {
  for (let i = 0; i < 8; i++) {
    try { fs.rmSync(target, { recursive: true, force: true }); return; } catch {}
    await sleep(400);
  }
}

async function evalInClient(client, expression) {
  const r = await client.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, 20000);
  if (r.exceptionDetails) throw new Error('脚本异常: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
  return r.result ? r.result.value : undefined;
}

(async () => {
  const hubPort = await findFreePort(21050, 21250);
  const edgeDebugPort = await findFreePort(19950, 19990);
  const dataDir = path.join(tmpRoot, 'hub-data');
  const profileDir = path.join(tmpRoot, 'edge-profile');
  fs.mkdirSync(dataDir, { recursive: true });

  const hub = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server', 'index.js')], {
    env: { ...process.env, LOGIN_HUB_DATA_DIR: dataDir, LOGIN_HUB_PORT: String(hubPort) },
    stdio: 'ignore', windowsHide: true,
  });

  try {
    let hubRt = null;
    for (let i = 0; i < 50; i++) {
      await sleep(300);
      const f = path.join(dataDir, 'runtime.json');
      if (fs.existsSync(f)) {
        hubRt = JSON.parse(fs.readFileSync(f, 'utf8'));
        try { const r = await fetch(`http://127.0.0.1:${hubRt.port}/api/health`); if (r.ok) break; } catch {}
      }
    }
    if (!hubRt) throw new Error('临时网关启动失败');

    const dp = new DpapiWorker();
    let extToken = '';
    try { extToken = (await dp.unprotect(fs.readFileSync(path.join(dataDir, 'ext-token.dpapi')))).toString('utf8'); } finally { dp.dispose(); }
    const realHubPort = hubRt.port;

    const extDir = path.join(__dirname, '..', 'extension');
    const edgeExe = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
    const args = [
      `--user-data-dir=${profileDir}`, `--remote-debugging-port=${edgeDebugPort}`, '--remote-allow-origins=*',
      `--load-extension=${extDir}`, `--disable-extensions-except=${extDir}`,
      '--no-first-run', '--no-default-browser-check',
      '--window-size=1100,820', '--headless=new', 'about:blank',
    ];
    spawn(edgeExe, args, { detached: true, stdio: 'ignore', windowsHide: true });

    // Find our extension's service worker via its unique global LHShared (Edge built-ins also have background.js)
    let wc = null, extOrigin = '';
    for (let i = 0; i < 40 && !wc; i++) {
      await sleep(500);
      try {
        const list = await listTargets(edgeDebugPort);
        for (const t of list.filter(x => x.type === 'service_worker' && x.url.endsWith('/background.js'))) {
          const client = await CdpClient.connect(t.webSocketDebuggerUrl, 2500).catch(() => null);
          if (!client) continue;
          const chk = await client.send('Runtime.evaluate', { expression: `typeof LHShared === 'object'`, returnByValue: true }).catch(() => null);
          if (chk?.result?.value === true) { wc = client; extOrigin = String(t.url).split('/').slice(0, 3).join('/'); break; }
          client.close();
        }
      } catch {}
    }
    const { fixedExtensionIdFromDir } = require('../src/server/lib/extensionId');
    const expectedFixedId = fixedExtensionIdFromDir(extDir);
    record('自研插件加载并识别其专属 Service Worker', Boolean(wc) && extOrigin === 'chrome-extension://' + expectedFixedId, { extOrigin, expectedFixedId });
    if (!wc) throw new Error('未找到自研插件 Service Worker');
    await wc.send('Runtime.enable');

    // Let the service worker's startup auto-pair settle before pointing storage at the isolated test hub.
    // Otherwise a delayed startup save can overwrite bridgeUrl back to the default 18765 and hit a real gateway.
    for (let i = 0; i < 20; i++) {
      const cur = await evalInClient(wc, `chrome.storage.local.get(['pairToken']).then(x => x)`).catch(() => ({}));
      if (cur.pairToken) break;
      await sleep(300);
    }

    // Point bridgeUrl to temporary test server and clear pairToken to verify ZERO-TOUCH auto pairing
    await evalInClient(wc, `chrome.storage.local.set({ bridgeUrl: ${JSON.stringify('http://127.0.0.1:' + realHubPort)}, pairToken: '', lastSyncAt: 0 })`);

    // Open the real popup.html page and simulate pasting pairing string + clicking button
    await fetch(`http://127.0.0.1:${edgeDebugPort}/json/new?${encodeURIComponent(extOrigin + '/popup.html')}`, { method: 'PUT' });
    await sleep(1500);
    let pc = null;
    for (let i = 0; i < 20 && !pc; i++) {
      const list = await listTargets(edgeDebugPort);
      const pt = list.find(t => t.type === 'page' && t.url.endsWith('/popup.html'));
      if (pt) pc = await CdpClient.connect(pt.webSocketDebuggerUrl).catch(() => null);
      if (!pc) await sleep(300);
    }
    if (!pc) throw new Error('未找到插件 popup 页面');
    await pc.send('Runtime.enable');

    // Trigger popup GET_CONFIG which runs ensureAutoPairAndSync() — NO pasted pair string at all
    await evalInClient(pc, `new Promise(r => chrome.runtime.sendMessage({ type: 'GET_CONFIG' }, r))`);

    let paired = false;
    for (let i = 0; i < 20; i++) {
      await sleep(400);
      const st = await evalInClient(pc, `({ pill: document.querySelector('#connPill').textContent, res: document.querySelector('#resultBox').textContent, err: document.querySelector('#resultBox').classList.contains('err') })`);
      if (st.pill === '已配对') { paired = true; break; }
      if (st.err && st.res) { console.log('Pair error shown in popup:', st.res); break; }
    }
    const scopeCheck = await evalInClient(wc, `chrome.storage.local.get(['scopeMode', 'autoSync']).then(x => x)`);
    const stPre = await (await fetch(`http://127.0.0.1:${realHubPort}/api/state`, { headers: { 'X-Hub-Token': hubRt.token } })).json();
    record('零粘贴自动配对令牌（默认白名单且安装后未自动推送 Cookie）', paired && scopeCheck.scopeMode === 'whitelist' && scopeCheck.autoSync === false && (stPre.extension?.recentSyncs?.length || 0) === 0, { paired, scopeCheck, recentSyncs: stPre.extension?.recentSyncs?.length || 0 });

    // Seed cookies through official chrome.cookies API in the temporary browser
    const cookieSet = await evalInClient(wc, `Promise.all([
      chrome.cookies.set({ url: 'https://bilibili.com/', name: 'e2e_sess_test', value: 'E2E_COOKIE_SECRET_XYZ', domain: '.bilibili.com', path: '/', secure: true }),
      chrome.cookies.set({ url: 'https://mail.qq.com/', name: 'e2e_mail_test', value: 'E2E_MAIL_SECRET_ABC', path: '/' })
    ]).then(x => x.filter(Boolean).length)`);
    record('扩展调用官方 chrome.cookies.set 写入测试 Cookie', cookieSet === 2, { count: cookieSet });

    // 1) Empty whitelist sync click must be blocked locally and push nothing
    await evalInClient(pc, `document.querySelector('#syncBtn').click()`);
    await sleep(800);
    const emptyBlockText = await evalInClient(pc, `document.querySelector('#resultBox').textContent`);
    const stEmpty = await (await fetch(`http://127.0.0.1:${realHubPort}/api/state`, { headers: { 'X-Hub-Token': hubRt.token } })).json();
    // 2) Other extension origin with the REAL token must be rejected on push and preflight must not echo CORS
    const otherExtPush = await fetch(`http://127.0.0.1:${realHubPort}/api/ext/push`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Ext-Token': extToken, Origin: 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' }, body: JSON.stringify({ cookies: [{ domain: '.bilibili.com', name: 'forged', value: 'x' }] }) });
    const otherPre = await fetch(`http://127.0.0.1:${realHubPort}/api/ext/push`, { method: 'OPTIONS', headers: { Origin: 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' } });

    // 3) Check only bilibili.com in whitelist and click real sync button in popup
    await evalInClient(pc, `(() => { const cb = document.querySelector('#siteChecks input[data-domain="bilibili.com"]'); cb.checked = true; cb.dispatchEvent(new Event('change', { bubbles: true })); })()`);
    await sleep(300);
    await evalInClient(pc, `document.querySelector('#syncBtn').click()`);
    let syncText = '', syncErr = false;
    for (let i = 0; i < 25; i++) {
      await sleep(400);
      const r = await evalInClient(pc, `({ txt: document.querySelector('#resultBox').textContent, err: document.querySelector('#resultBox').classList.contains('err'), hidden: document.querySelector('#resultBox').classList.contains('hidden') })`);
      if (!r.hidden && r.txt && !r.txt.includes('白名单为空')) { syncText = r.txt; syncErr = r.err; break; }
    }
    record('空白名单拦截推送 + 持真令牌非固定扩展被拒，勾选白名单后手动确认推送', emptyBlockText.includes('白名单为空') && (stEmpty.extension?.recentSyncs?.length || 0) === 0 && otherExtPush.status === 401 && otherPre.status === 403 && !otherPre.headers.get('access-control-allow-origin') && !syncErr && syncText.includes('已同步'), { emptyBlockText, recentBeforeManual: stEmpty.extension?.recentSyncs?.length || 0, otherExtPush: otherExtPush.status, otherPre: otherPre.status, syncText });

    const st = await (await fetch(`http://127.0.0.1:${realHubPort}/api/state`, { headers: { 'X-Hub-Token': hubRt.token } })).json();
    const bili = st.sites.find(s => s.label.includes('B站'));
    const mail = st.sites.find(s => s.domain === 'mail.qq.com' || s.label.includes('QQ邮箱'));
    const leak = JSON.stringify(st).includes('E2E_COOKIE_SECRET_XYZ') || JSON.stringify(st).includes('E2E_MAIL_SECRET_ABC');
    record('网关仅收到白名单内网站（未勾选 QQ 邮箱未入库）且无接口明文泄漏', Boolean(bili && !mail) && !leak, { labels: st.sites.map(s => s.label), lastSyncReason: st.extension?.recentSyncs?.[0]?.reason });

    const vaultPath = path.join(dataDir, 'vault.dpapi');
    const vaultRaw = fs.existsSync(vaultPath) ? fs.readFileSync(vaultPath).toString('latin1') : '';
    record('保险库文件为 DPAPI 密文（不含 Cookie 明文）', vaultRaw.length > 0 && !vaultRaw.includes('E2E_COOKIE_SECRET_XYZ'), { bytes: vaultRaw.length });

    wc.close();
    pc.close();

    // ---- Extra E2E: test backend setupOneClick('launch-flag') on an isolated temp browser profile ----
    await runPowerShell(`
$procs = Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine.Contains('lh-ext-e2e-') }
foreach ($p in $procs) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }
Start-Sleep -Seconds 2
`).catch(() => {});
    try { process.kill(hub.pid); } catch {}
    await sleep(800);

    const { setupOneClick } = require('../src/server/lib/browserSetup');
    const { BROWSER_DEFS } = require('../src/server/lib/browserImport');
    const hub2Port = await findFreePort(20250, 20350);
    const dataDir2 = path.join(tmpRoot, 'hub-data2');
    const prof2 = path.join(tmpRoot, 'profile2');
    fs.mkdirSync(dataDir2, { recursive: true });
    const hub2 = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server', 'index.js')], {
      env: { ...process.env, LOGIN_HUB_DATA_DIR: dataDir2, LOGIN_HUB_PORT: String(hub2Port) },
      stdio: 'ignore', windowsHide: true,
    });

    // Stage extension copy pointing at hub2 (keeps same manifest key => same fixed ID)
    const extCopy = path.join(tmpRoot, 'ext-copy');
    fs.cpSync(extDir, extCopy, { recursive: true });
    const bgFile = path.join(extCopy, 'background.js');
    fs.writeFileSync(bgFile, fs.readFileSync(bgFile, 'utf8').replaceAll("'http://127.0.0.1:18765'", JSON.stringify(`http://127.0.0.1:${hub2Port}`)), 'utf8');

    try {
      let rt2 = null;
      for (let i = 0; i < 40; i++) {
        await sleep(300);
        if (fs.existsSync(path.join(dataDir2, 'runtime.json'))) { rt2 = JSON.parse(fs.readFileSync(path.join(dataDir2, 'runtime.json'), 'utf8')); try { if ((await fetch(`http://127.0.0.1:${rt2.port}/api/health`)).ok) break; } catch {} }
      }

      // Pre-seed one cookie on prof2 while browser runs with CDP, then close
      const seedPort = await findFreePort(20380, 20450);
      spawn(edgeExe, [`--user-data-dir=${prof2}`, `--remote-debugging-port=${seedPort}`, '--no-first-run', '--headless=new', 'https://example-oneclick.test/'], { detached: true, stdio: 'ignore' }).unref();
      let seeded = false;
      for (let i = 0; i < 30; i++) {
        await sleep(500);
        try {
          const list = await listTargets(seedPort);
          const pg = list.find(t => t.type === 'page');
          if (pg) {
            const sc = await CdpClient.connect(pg.webSocketDebuggerUrl);
            await sc.send('Network.setCookie', { name: 'oc_cookie', value: 'OC_SECRET_VALUE_1', url: 'https://example-oneclick.test/', expires: Math.floor(Date.now() / 1000) + 86400 });
            const ck = await sc.send('Network.getCookies', { urls: ['https://example-oneclick.test/'] });
            await sc.close();
            if ((ck.cookies || []).length) { seeded = true; break; }
          }
        } catch {}
      }
      // Graceful shutdown via CDP Browser.close so Chromium flushes cookie DB to disk
      try {
        const { getVersion } = require('../src/server/lib/cdp');
        const v = await getVersion(seedPort);
        const bwc = await CdpClient.connect(v.webSocketDebuggerUrl);
        await bwc.send('Browser.close').catch(() => {});
        bwc.close();
      } catch {}
      await sleep(4000);
      await runPowerShell(`
$procs = Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine.Contains('lh-ext-e2e-') }
foreach ($p in $procs) { $gp = Get-Process -Id $p.ProcessId -ErrorAction SilentlyContinue; if ($gp -and $gp.MainWindowHandle -ne 0) { try { $gp.CloseMainWindow() | Out-Null } catch {} } }
Start-Sleep -Seconds 2
$rem = Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine.Contains('lh-ext-e2e-') }
foreach ($p in $rem) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }
`).catch(() => {});
      record('后端一键测试预置 Cookie 到隔离浏览器配置', seeded, { seeded });

      const edgeDef = BROWSER_DEFS.find(b => b.id === 'edge');
      const ocDebugPort = await findFreePort(20460, 20520);
      const setupRes = await setupOneClick({ def: edgeDef, extensionDir: extCopy, mode: 'launch-flag', testOverride: { exe: edgeExe, userDataDir: prof2, extraArgs: ['--headless=new', `--remote-debugging-port=${ocDebugPort}`, '--remote-allow-origins=*'] } });

      // New secure default: extension auto-pairs token ONLY, never auto-pushes cookies after setupOneClick
      let ocWc = null, ocExtOrigin = '';
      for (let i = 0; i < 40 && !ocWc; i++) {
        await sleep(500);
        try {
          const list = await listTargets(ocDebugPort);
          for (const t of list.filter(x => x.type === 'service_worker' && x.url.endsWith('/background.js'))) {
            const client = await CdpClient.connect(t.webSocketDebuggerUrl, 2500).catch(() => null);
            if (!client) continue;
            const chk = await client.send('Runtime.evaluate', { expression: `typeof LHShared === 'object'`, returnByValue: true }).catch(() => null);
            if (chk?.result?.value === true) { ocWc = client; ocExtOrigin = String(t.url).split('/').slice(0, 3).join('/'); break; }
            client.close();
          }
        } catch {}
      }
      let pairedOnlyNoPush = false, pairTok = '', sitesFound = [], userConfirmedSynced = false;
      if (ocWc) {
        for (let i = 0; i < 20; i++) {
          const stored = await evalInClient(ocWc, `chrome.storage.local.get(['pairToken']).then(x => x)`).catch(() => ({}));
          if (stored.pairToken) { pairTok = stored.pairToken; break; }
          await sleep(400);
        }
        await sleep(4000);
        const stNoPush = await (await fetch(`http://127.0.0.1:${rt2.port}/api/state`, { headers: { 'X-Hub-Token': rt2.token } })).json().catch(() => ({ sites: [] }));
        pairedOnlyNoPush = Boolean(pairTok) && (stNoPush.extension?.recentSyncs?.length || 0) === 0 && stNoPush.sites.length === 0;

        // Simulate user opening popup, entering whitelist domain and clicking sync
        if (pairedOnlyNoPush) {
          await fetch(`http://127.0.0.1:${ocDebugPort}/json/new?${encodeURIComponent(ocExtOrigin + '/popup.html')}`, { method: 'PUT' });
          await sleep(1500);
          let opc = null;
          for (let i = 0; i < 20 && !opc; i++) {
            const list = await listTargets(ocDebugPort);
            const pt = list.find(t => t.type === 'page' && t.url.endsWith('/popup.html'));
            if (pt) opc = await CdpClient.connect(pt.webSocketDebuggerUrl).catch(() => null);
            if (!opc) await sleep(300);
          }
          if (opc) {
            await evalInClient(opc, `(() => { const el = document.querySelector('#customDomains'); el.value = 'example-oneclick.test'; el.dispatchEvent(new Event('change', { bubbles: true })); })()`);
            await sleep(300);
            await evalInClient(opc, `document.querySelector('#syncBtn').click()`);
            for (let i = 0; i < 25; i++) {
              await sleep(500);
              const st2 = await (await fetch(`http://127.0.0.1:${rt2.port}/api/state`, { headers: { 'X-Hub-Token': rt2.token } })).json().catch(() => ({ sites: [] }));
              sitesFound = st2.sites.map(s => s.domain);
              if (sitesFound.some(d => d.includes('example-oneclick.test'))) { userConfirmedSynced = true; break; }
            }
            opc.close();
          }
        }
        ocWc.close();
      }
      record('后端一键启动插件只自动配对令牌不自动回传，用户确认白名单后才入库', pairedOnlyNoPush && userConfirmedSynced && sitesFound.some(d => d.includes('example-oneclick.test')), { method: setupRes.method, pairedOnlyNoPush, userConfirmedSynced, sitesFound });
    } finally {
      try { process.kill(hub2.pid); } catch {}
    }
  } catch (e) {
    record('插件端到端测试异常', false, { message: e.message });
  } finally {
    try { process.kill(hub.pid); } catch {}
    await runPowerShell(`
$procs = Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine.Contains('lh-ext-e2e-') }
foreach ($p in $procs) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }
`).catch(() => {});
    await sleep(1500);
    await safeRm(tmpRoot);
    const allPass = results.every(r => r.pass);
    console.log(`\nEXTENSION E2E SUMMARY: ${results.filter(r => r.pass).length}/${results.length} passed`);
    process.exit(allPass ? 0 : 1);
  }
})();
