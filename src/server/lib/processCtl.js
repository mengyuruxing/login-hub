const path = require('node:path');
const { spawn } = require('node:child_process');
const { runPowerShell } = require('./ps');
const { isProtectedCommandLine } = require('./procGuard');

let cache = { at: 0, list: [] };

async function listProcesses(force = false) {
  if (!force && Date.now() - cache.at < 1800) return cache.list;
  const script = `
$items = Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath } | Select-Object ProcessId, Name, ExecutablePath, CommandLine
$result = @($items)
if ($result.Count -eq 0) { '[]' } else { ConvertTo-Json $result -Compress -Depth 3 }
`;
  const out = await runPowerShell(script, { timeoutMs: 25000 });
  let list = [];
  try { list = JSON.parse(out || '[]'); } catch { list = []; }
  if (!Array.isArray(list)) list = [list];
  cache = { at: Date.now(), list };
  return list;
}

function norm(p) {
  return String(p || '').toLowerCase().replace(/\//g, '\\');
}

function isCaptureProc(p) {
  return p.CommandLine && p.CommandLine.includes('login-hub') && p.CommandLine.includes('capture-profile');
}

async function findTargetProcesses(target) {
  const all = await listProcesses(true);
  const exe = norm(target.exePath);
  const installDir = exe ? path.dirname(exe).toLowerCase().replace(/\//g, '\\') : '';
  const appDir = norm(target.appDir);
  const userDataDir = norm(target.userDataDir || target.rootDir);
  const portFlag = target.debugPort ? `--remote-debugging-port=${target.debugPort}` : null;
  return all.filter(p => {
    if (!p.ProcessId || p.ProcessId === process.pid || isCaptureProc(p) || isProtectedCommandLine(p.CommandLine)) return false;
    const ep = norm(p.ExecutablePath);
    const cmd = norm(p.CommandLine);
    const pName = norm(p.Name);
    const baseInstall = path.basename(installDir).toLowerCase();
    const genericDir = ['desktop', 'programs', 'program files', 'program files (x86)', 'bin', 'app', 'win-unpacked', 'current', 'application', ''].includes(baseInstall);
    if (exe && ep === exe) return true;
    if (!genericDir && installDir && !installDir.endsWith('launcher') && ep.startsWith(installDir + '\\')) return true;
    if (userDataDir && cmd.includes(userDataDir)) return true;
    if (appDir && cmd.includes(appDir) && appDir.length > 12) return true;
    if (portFlag && cmd.includes(portFlag) && (!target.exeName || pName === norm(target.exeName) || ep.endsWith(norm(target.exeName || '')))) return true;
    return false;
  });
}

async function isRunning(target) {
  try {
    const procs = await findTargetProcesses(target);
    return procs.length > 0;
  } catch {
    return false;
  }
}

async function launch(target, { debugPort, extraArgs = [] } = {}) {
  if (!target.exePath) throw new Error('未设置该 AI 的主程序路径，请在“AI 与接入”里手动指定 exe');
  const exe = target.exePath;
  const args = [];
  if (debugPort) args.push(`--remote-debugging-port=${debugPort}`, '--remote-allow-origins=*');
  args.push(...extraArgs, ...(target.launchArgs || []));
  const child = spawn(exe, args, { detached: true, stdio: 'ignore', windowsHide: false });
  child.unref();
  cache.at = 0;
  return child.pid;
}

async function closeGracefully(target, { timeoutMs = 12000, forceAfter = true } = {}) {
  const procs = await findTargetProcesses(target);
  const pids = procs.map(p => p.ProcessId);
  if (!pids.length) return { closed: true };
  const ids = pids.join(',');
  const script = `
$ids = @(${ids})
foreach ($id in $ids) {
  $gp = Get-Process -Id $id -ErrorAction SilentlyContinue
  if ($gp -and $gp.MainWindowHandle -ne 0) { try { $gp.CloseMainWindow() | Out-Null } catch {} }
}
`;
  await runPowerShell(script, { timeoutMs: 15000 }).catch(() => {});
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await new Promise(r => setTimeout(r, 600));
    cache.at = 0;
    const still = await findTargetProcesses(target);
    if (!still.length) return { closed: true, forced: false };
  }
  if (!forceAfter) return { closed: false };
  const still = await findTargetProcesses(target);
  const stopIds = still.map(p => p.ProcessId).join(',');
  if (stopIds) {
    await runPowerShell(`Stop-Process -Id ${stopIds} -Force -ErrorAction SilentlyContinue`, { timeoutMs: 10000 }).catch(() => {});
  }
  await new Promise(r => setTimeout(r, 1200));
  cache.at = 0;
  return { closed: true, forced: true };
}

module.exports = { listProcesses, findTargetProcesses, isRunning, launch, closeGracefully };
