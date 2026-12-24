const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { projectRoot, dataDir } = require('./paths');
const { runPowerShell } = require('./ps');

async function isUiWindowRunning(port) {
  try {
    const scope = port ? `':${Number(port)}'` : `'--app=http'`;
    const out = await runPowerShell(`
$needle = ${scope}
$procs = @(Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine.Contains('--app=') -and $_.CommandLine.Contains('127.0.0.1') })
$hasWindow = $false
foreach ($pr in $procs) {
  $cmd = [string]$pr.CommandLine
  if ($needle -ne '--app=http' -and $cmd.IndexOf($needle, [StringComparison]::OrdinalIgnoreCase) -lt 0) { continue }
  $gp = Get-Process -Id $pr.ProcessId -ErrorAction SilentlyContinue
  if ($gp -and $gp.MainWindowHandle -ne 0) { $hasWindow = $true; break }
}
if ($hasWindow) { '1' } else { '0' }
`, { timeoutMs: 10000 });
    return out.trim() === '1';
  } catch {
    return true;
  }
}

async function ensureUiWindowOpen(port) {
  if (await isUiWindowRunning(port)) return { opened: false };
  const scriptPath = path.join(projectRoot, 'scripts', 'open-ui.ps1');
  if (!fs.existsSync(scriptPath)) return { opened: false };
  const child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', scriptPath], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  child.unref();
  return { opened: true };
}

module.exports = { isUiWindowRunning, ensureUiWindowOpen };
