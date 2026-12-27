const path = require('node:path');
const { spawn } = require('node:child_process');
const { runPowerShell } = require('./ps');
const { isProtectedCommandLine } = require('./procGuard');

let cache = { at: 0, list: [] };
const GENERIC_EXE_NAMES = new Set(['electron.exe', 'chrome.exe', 'msedge.exe', 'node.exe', 'firefox.exe', 'webview2.exe', 'msedgewebview2.exe']);

async function listProcesses(force = false) {
  if (!force && Date.now() - cache.at < 2000) return cache.list;
  const script = `
$items = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, Name, ExecutablePath, CommandLine
$result = @($items)
if ($result.Count -eq 0) { '[]' } else { ConvertTo-Json $result -Compress -Depth 3 }
`;
  try {
    const out = await runPowerShell(script, { timeoutMs: 25000 });
    let list = JSON.parse(out || '[]');
    if (!Array.isArray(list)) list = [list];
    cache = { at: Date.now(), list };
    return list;
  } catch (err) {
    // 查询失败（超时/权限/WMI 抖动）时绝不用空数组冒充“全部关闭”：有旧快照就沿用，否则抛错让上层保留上次状态
    if (cache.list && cache.list.length) {
      cache.at = Date.now();
      return cache.list;
    }
    throw err;
  }
}

function norm(p) {
  return String(p || '').toLowerCase().replace(/\//g, '\\');
}

function isCaptureProc(p) {
  return p.CommandLine && p.CommandLine.includes('login-hub') && p.CommandLine.includes('capture-profile');
}

// 纯函数：从一次进程快照中筛选属于 target 的全部进程（含元数据不可读的主进程）。
// 某些应用（如提权/受保护的主进程）在 WMI 里 ExecutablePath/CommandLine 为空，
// 需通过「已匹配子进程的 ParentProcessId」或「进程名精确等于目标 exe 文件名」补回主进程。
function selectTargetProcesses(all, target) {
  const exe = norm(target.exePath);
  const exeBase = exe ? path.basename(exe) : '';
  const installDir = exe ? path.dirname(exe).toLowerCase().replace(/\//g, '\\') : '';
  const appDir = norm(target.appDir);
  const userDataDir = norm(target.userDataDir || target.rootDir);
  const portFlag = target.debugPort ? `--remote-debugging-port=${target.debugPort}` : null;
  const genericDir = ['desktop', 'programs', 'program files', 'program files (x86)', 'bin', 'app', 'win-unpacked', 'current', 'application', ''].includes(path.basename(installDir).toLowerCase());
  const matched = [];
  const matchedIds = new Set();
  const parentIds = new Set();

  // 独立浏览器引擎（如 OpenCode 新 CEF 引擎，由宿主通过 IPC 拉起）：只看命令行里带该配置目录的进程，
  // 绝不能因 exe/appDir 匹配到常驻的桌面主程序（否则内置浏览器关了还一直显示“运行中”）。
  if (target.processMatchMode === 'userDataOnly') {
    if (!userDataDir || userDataDir.length < 8) return matched;
    for (const p of all || []) {
      if (!p || !p.ProcessId || p.ProcessId === process.pid) continue;
      if (isCaptureProc(p) || isProtectedCommandLine(p.CommandLine)) continue;
      if (norm(p.CommandLine).includes(userDataDir)) matched.push(p);
    }
    return matched;
  }

  for (const p of all || []) {
    if (!p || !p.ProcessId || p.ProcessId === process.pid) continue;
    if (isCaptureProc(p) || isProtectedCommandLine(p.CommandLine)) continue;
    const ep = norm(p.ExecutablePath);
    const cmd = norm(p.CommandLine);
    const pName = norm(p.Name);
    let hit = false;
    if (exe && ep === exe) hit = true;
    else if (!genericDir && installDir && !installDir.endsWith('launcher') && ep.startsWith(installDir + '\\')) hit = true;
    else if (userDataDir && cmd.includes(userDataDir)) hit = true;
    else if (appDir && cmd.includes(appDir) && appDir.length > 12) hit = true;
    else if (portFlag && cmd.includes(portFlag) && (!target.exeName || pName === norm(target.exeName) || ep.endsWith(norm(target.exeName || '')))) hit = true;
    else if (!ep && !cmd && exeBase && !GENERIC_EXE_NAMES.has(exeBase) && pName === exeBase) hit = true;
    if (hit) {
      matched.push(p);
      matchedIds.add(p.ProcessId);
      if (p.ParentProcessId && !matchedIds.has(p.ParentProcessId)) parentIds.add(p.ParentProcessId);
    }
  }
  if (parentIds.size) {
    for (const p of all || []) {
      if (!p || matchedIds.has(p.ProcessId) || p.ProcessId === process.pid) continue;
      if (!parentIds.has(p.ProcessId)) continue;
      if (isCaptureProc(p) || isProtectedCommandLine(p.CommandLine)) continue;
      const pName = norm(p.Name);
      const ep = norm(p.ExecutablePath);
      if (!exeBase || pName === exeBase || (exe && ep === exe)) {
        matched.push(p);
        matchedIds.add(p.ProcessId);
      }
    }
  }
  return matched;
}

// 部分 AI 的内置浏览器由独立引擎进程承载（如 OpenCode 的 opencode-browser-engine.exe）。
// 这类目标只按引擎进程名判断运行状态，避免主程序常驻导致离线直写被永久阻塞。
function selectRuntimeProcesses(all, target) {
  const names = Array.isArray(target.runtimeProcessNames) ? target.runtimeProcessNames.map(norm).filter(Boolean) : [];
  if (!names.length) return selectTargetProcesses(all, target);
  const matched = [];
  for (const p of all || []) {
    if (!p || !p.ProcessId || p.ProcessId === process.pid) continue;
    if (isCaptureProc(p) || isProtectedCommandLine(p.CommandLine)) continue;
    const pName = norm(p.Name || path.basename(String(p.ExecutablePath || '')));
    if (names.includes(pName)) matched.push(p);
  }
  return matched;
}

async function findTargetProcesses(target, { procs = null, force = false } = {}) {
  const all = procs || await listProcesses(force);
  return selectTargetProcesses(all, target);
}

async function isRunning(target, { procs = null } = {}) {
  try {
    const list = await findTargetProcesses(target, { procs });
    return list.length > 0;
  } catch {
    return false;
  }
}

async function isRuntimeRunning(target, { procs = null, force = false } = {}) {
  try {
    const names = Array.isArray(target.runtimeProcessNames) ? target.runtimeProcessNames.map(norm).filter(Boolean) : [];
    if (!names.length) return await isRunning(target, { procs });
    const all = procs || await listProcesses(force);
    return selectRuntimeProcesses(all, target).length > 0;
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
  return await new Promise((resolve, reject) => {
    const child = spawn(exe, args, { detached: true, stdio: 'ignore', windowsHide: false });
    child.once('error', err => reject(err));
    child.once('spawn', () => {
      child.unref();
      cache.at = 0;
      resolve(child.pid);
    });
  });
}

async function closeGracefully(target, { timeoutMs = 12000, forceAfter = true } = {}) {
  const procs = await findTargetProcesses(target, { force: true });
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
    await new Promise(r => setTimeout(r, 800));
    cache.at = 0;
    const still = await findTargetProcesses(target, { force: true });
    if (!still.length) return { closed: true, forced: false };
  }
  if (!forceAfter) return { closed: false };
  const still = await findTargetProcesses(target, { force: true });
  const stopIds = still.map(p => p.ProcessId).join(',');
  if (stopIds) {
    await runPowerShell(`Stop-Process -Id ${stopIds} -Force -ErrorAction SilentlyContinue`, { timeoutMs: 10000 }).catch(() => {});
  }
  await new Promise(r => setTimeout(r, 1200));
  cache.at = 0;
  return { closed: true, forced: true };
}

module.exports = { listProcesses, selectTargetProcesses, selectRuntimeProcesses, findTargetProcesses, isRunning, isRuntimeRunning, launch, closeGracefully };
