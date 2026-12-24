const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { CdpClient, isPortCdp, getVersion, findFreePort, listTargets } = require('./cdp');
const { groupCookies } = require('./siteCatalog');
const { runPowerShell } = require('./ps');

class CaptureManager {
  constructor({ dataDir, vault, state }) {
    this.dataDir = dataDir;
    this.vault = vault;
    this.state = state;
    this.port = null;
  }

  browserExe() {
    const candidates = [
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    ];
    for (const p of candidates) if (fs.existsSync(p)) return p;
    throw new Error('未找到 Edge 或 Chrome 浏览器');
  }

  profileDir() {
    return path.join(this.dataDir, 'capture-profile');
  }

  async running() {
    if (!this.port) {
      if (this.state.data.capturePort && await isPortCdp(this.state.data.capturePort)) {
        // verify belongs to capture profile via target process check below in open
      }
      this.port = this.state.data.capturePort || null;
    }
    if (!this.port) return false;
    return isPortCdp(this.port);
  }

  async open(url) {
    const targetUrl = url && /^https?:\/\//i.test(url) ? url : (url || 'https://www.bilibili.com/');
    if (this.port && await isPortCdp(this.port)) {
      try {
        const targets = await listTargets(this.port);
        const t = targets.find(x => x.type === 'page');
        if (t && targetUrl !== 'about:blank') {
          await fetch(`http://127.0.0.1:${this.port}/json/new?${encodeURIComponent(targetUrl)}`, { method: 'PUT', signal: AbortSignal.timeout(4000) }).catch(() => {});
        }
      } catch {}
      return { ok: true, alreadyOpen: true, port: this.port };
    }
    this.port = await findFreePort(9340, 9380);
    this.state.data.capturePort = this.port;
    await this.state.saveConfig();
    const profile = this.profileDir();
    fs.mkdirSync(profile, { recursive: true });
    const center = await this.screenCenter(1040, 800);
    const args = [
      `--user-data-dir=${profile}`,
      `--remote-debugging-port=${this.port}`,
      '--remote-allow-origins=*',
      '--no-first-run',
      '--no-default-browser-check',
      `--window-position=${center.x},${center.y}`,
      '--window-size=1040,800',
      '--new-window',
      targetUrl,
    ];
    const child = spawn(this.browserExe(), args, { detached: true, stdio: 'ignore', windowsHide: false });
    child.unref();
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 500));
      if (await isPortCdp(this.port)) return { ok: true, port: this.port };
    }
    throw new Error('采集窗口启动超时');
  }

  async screenCenter(w, h) {
    try {
      const out = await runPowerShell(`Add-Type -AssemblyName System.Windows.Forms; $a=[System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea; "$($a.X),$($a.Y),$($a.Width),$($a.Height)"`);
      const [x, y, sw, sh] = String(out).trim().split(',').map(Number);
      if (sw > 0 && sh > 0) return { x: Math.round(x + (sw - w) / 2), y: Math.round(y + (sh - h) / 2) };
    } catch {}
    return { x: 240, y: 90 };
  }

  async rawCookies() {
    if (!this.port || !(await isPortCdp(this.port))) throw new Error('采集窗口尚未打开');
    const info = await getVersion(this.port);
    const client = await CdpClient.connect(info.webSocketDebuggerUrl);
    try {
      const r = await client.send('Storage.getCookies', {});
      if (r.cookies && r.cookies.length) return r.cookies;
    } finally {
      client.close();
    }
    // Fallback via active page target
    const targets = await listTargets(this.port);
    const page = targets.find(t => t.type === 'page');
    if (!page) return [];
    const c2 = await CdpClient.connect(page.webSocketDebuggerUrl);
    try {
      const r2 = await c2.send('Network.getCookies', {});
      return r2.cookies || [];
    } finally {
      c2.close();
    }
  }

  async preview() {
    if (!this.port || !(await isPortCdp(this.port))) return { running: false, groups: [], tabs: [] };
    const raw = await this.rawCookies();
    const groups = groupCookies(raw).filter(g => g.cookies.some(c => c.value && c.value.length > 2));
    const targets = await listTargets(this.port).catch(() => []);
    const tabs = targets.filter(t => t.type === 'page' && /^https?:/.test(t.url || '')).slice(0, 20).map(t => ({ title: t.title, url: t.url }));
    return {
      running: true,
      port: this.port,
      groups: groups.map(g => ({
        groupKey: g.groupKey, label: g.label, shortLabel: g.shortLabel, domain: g.domain,
        color: g.color, letter: g.letter, cookieCount: g.cookieCount, domains: g.domains,
      })),
      tabs,
    };
  }

  async importGroups(keys, labels, mode = 'merge') {
    const raw = await this.rawCookies();
    const imported = await this.vault.upsertFromCookies(raw, { groupKeyFilter: keys, labels, mode });
    return imported;
  }

  async close() {
    if (!this.port) return { ok: true };
    try {
      await runPowerShell(`
$procs = Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine.Contains('capture-profile') }
foreach ($p in $procs) {
  $gp = Get-Process -Id $p.ProcessId -ErrorAction SilentlyContinue
  if ($gp -and $gp.MainWindowHandle -ne 0) { try { $gp.CloseMainWindow() | Out-Null } catch {} }
}
Start-Sleep -Seconds 2
$rem = Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine.Contains('capture-profile') }
foreach ($p in $rem) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }
`, { timeoutMs: 15000 }).catch(() => {});
    } finally {
      this.port = null;
    }
    return { ok: true };
  }
}

module.exports = { CaptureManager };
