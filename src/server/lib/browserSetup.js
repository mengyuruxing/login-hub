const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { runPowerShell } = require('./ps');
const { protectedMarkers, PROTECTED_PS_FILTER } = require('./procGuard');

function psQuote(s) { return `'${String(s).replace(/'/g, "''")}'`; }

async function browserMajorVersion(exePath) {
  if (!exePath || !fs.existsSync(exePath)) return 0;
  try {
    const out = await runPowerShell(`(Get-Item -LiteralPath ${psQuote(exePath)}).VersionInfo.ProductVersion`);
    const m = String(out).match(/^(\d+)\./);
    return m ? Number(m[1]) : 0;
  } catch {
    return 0;
  }
}

function loadFlagSupportFor(def, major) {
  if (def.family !== 'chromium') return false;
  if (def.id === 'chrome' && major >= 137) return false; // Chrome branded 137+ removed --load-extension
  return true;
}

async function closeBrowserProcesses(procName, { graceMs = 4500, onlyUserDataDir = null } = {}) {
  const p = String(procName).replace(/[^a-zA-Z0-9_-]/g, '');
  if (!p) return;
  const markersPs = '@(' + protectedMarkers.map(m => psQuote(m)).join(', ') + ')';
  const scopeLine = onlyUserDataDir ? `$scope = ${psQuote(String(onlyUserDataDir))}` : '$scope = $null';
  const filterBlock = `
$markers = ${markersPs}
${scopeLine}
function Get-UnprotectedBrowserProcs {
  $all = @(Get-CimInstance Win32_Process -Filter "Name='${p}.exe'")
  $keep = @()
  foreach ($pr in $all) {
${PROTECTED_PS_FILTER}
    if (-not $skip -and $scope -and ([string]$pr.CommandLine).IndexOf($scope, [StringComparison]::OrdinalIgnoreCase) -lt 0) { $skip = $true }
    if (-not $skip) { $keep += $pr }
  }
  return $keep
}
`;
  await runPowerShell(`
${filterBlock}
$procs = @(Get-UnprotectedBrowserProcs)
foreach ($pr in $procs) {
  $gp = Get-Process -Id $pr.ProcessId -ErrorAction SilentlyContinue
  if ($gp -and $gp.MainWindowHandle -ne 0) { try { $gp.CloseMainWindow() | Out-Null } catch {} }
}
Start-Sleep -Milliseconds ${Math.round(graceMs)}
$rem = @(Get-UnprotectedBrowserProcs)
foreach ($pr in $rem) { Stop-Process -Id $pr.ProcessId -Force -ErrorAction SilentlyContinue }
Start-Sleep -Seconds 1
`, { timeoutMs: 20000 }).catch(() => {});
}

async function backupProfileCookies(profileDir) {
  const src = path.join(profileDir, 'Network', 'Cookies');
  if (!fs.existsSync(src)) return { backupDir: null, cookieFile: null, existed: false };
  const bakDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lh-setup-bak-'));
  fs.copyFileSync(src, path.join(bakDir, 'Cookies'));
  return { backupDir: bakDir, cookieFile: path.join(bakDir, 'Cookies'), existed: true, dest: src };
}

async function setupOneClick({ def, extensionDir, mode = 'auto', testOverride = null }) {
  let chosen = mode;
  if (chosen === 'auto') chosen = def.family === 'firefox' ? 'firefox-info' : 'developer-mode';

  if (chosen === 'firefox-info') {
    return { ok: true, method: 'firefox-manual', needsManual: true };
  }

  const exe = testOverride?.exe || firstExeOf(def);
  if (!exe || !fs.existsSync(exe)) throw new Error(`未找到 ${def.name} 的主程序`);
  const userDataDir = testOverride?.userDataDir || defaultUserDataDir(def);
  const defaultProf = path.join(userDataDir, 'Default');

  if (chosen === 'developer-mode') {
    await closeBrowserProcesses(def.processName, { onlyUserDataDir: testOverride ? testOverride.userDataDir : null });
    const prefPath = path.join(defaultProf, 'Preferences');
    if (fs.existsSync(prefPath)) {
      const raw = fs.readFileSync(prefPath, 'utf8');
      let prefs;
      try { prefs = JSON.parse(raw); } catch { throw new Error('Preferences 解析失败，未做修改'); }
      prefs.extensions = prefs.extensions || {};
      prefs.extensions.ui = prefs.extensions.ui || {};
      prefs.extensions.ui.developer_mode = true;
      const tmp = prefPath + '.lh.tmp';
      fs.writeFileSync(tmp, JSON.stringify(prefs), 'utf8');
      fs.renameSync(tmp, prefPath);
    }
    await runPowerShell(`Set-Clipboard -Value ${psQuote(extensionDir)}`).catch(() => {});
    const pageUrl = def.extScheme || 'chrome://extensions';
    const args = testOverride ? [...(testOverride.extraArgs || []), `--user-data-dir=${userDataDir}`, pageUrl] : [pageUrl];
    const child = spawn(exe, args, { detached: true, stdio: 'ignore', windowsHide: false });
    child.unref();
    return { ok: true, method: 'developer-mode-guided', clipboardPath: extensionDir, needsManualClicks: 2 };
  }

  // launch-flag: backup cookies first, then launch normal default profile with --load-extension only
  await closeBrowserProcesses(def.processName, { onlyUserDataDir: testOverride ? testOverride.userDataDir : null });
  const profDir = testOverride?.profileName ? path.join(userDataDir, testOverride.profileName) : defaultProf;
  const bak = testOverride?.skipBackup ? null : await backupProfileCookies(profDir);

  const args = [`--load-extension=${extensionDir}`, '--restore-last-session', '--no-first-run'];
  if (testOverride) args.push(`--user-data-dir=${userDataDir}`, ...(testOverride.extraArgs || []));
  const child = spawn(exe, args, { detached: true, stdio: 'ignore', windowsHide: false });
  child.unref();

  return { ok: true, method: 'launch-flag', startedAt: Date.now(), backupKeptAt: bak?.backupDir || null };
}

function firstExeOf(def) {
  return (def.exes || []).find(p => fs.existsSync(p)) || null;
}

function defaultUserDataDir(def) {
  if (def.family === 'firefox') return def.profilesRoot;
  return (def.userDatas || []).find(p => fs.existsSync(p)) || (def.userDatas || [])[0];
}

module.exports = { setupOneClick, closeBrowserProcesses, loadFlagSupportFor, browserMajorVersion };
