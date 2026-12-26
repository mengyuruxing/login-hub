const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { execFileSync } = require('node:child_process');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { runPowerShell } = require('./ps');

const REPO = 'mengyuruxing/login-hub';
const LATEST_RELEASE_API = `https://api.github.com/repos/${REPO}/releases/latest`;
const RELEASES_PAGE = `https://github.com/${REPO}/releases/latest`;
const CHECK_CACHE_MS = 10 * 60 * 1000;

function parseVersion(v) {
  const s = String(v || '').trim().replace(/^v/i, '').split('+')[0];
  const [core, pre] = s.split('-');
  const nums = String(core || '0').split('.').map(n => {
    const m = String(n).match(/^\d+/);
    return m ? parseInt(m[0], 10) : 0;
  });
  while (nums.length < 3) nums.push(0);
  return { nums: nums.slice(0, 3), pre: pre !== undefined ? pre.split('.') : null };
}

// 语义化版本比较：a < b 返回负数，a > b 返回正数，相等返回 0
function compareVersions(a, b) {
  const va = parseVersion(a);
  const vb = parseVersion(b);
  for (let i = 0; i < 3; i++) {
    if (va.nums[i] !== vb.nums[i]) return va.nums[i] - vb.nums[i];
  }
  if (!va.pre && !vb.pre) return 0;
  if (!va.pre) return 1; // 正式版高于预发布版
  if (!vb.pre) return -1;
  const len = Math.max(va.pre.length, vb.pre.length);
  for (let i = 0; i < len; i++) {
    const x = va.pre[i], y = vb.pre[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (x === y) continue;
    const nx = /^\d+$/.test(x), ny = /^\d+$/.test(y);
    if (nx && ny) return Number(x) - Number(y);
    if (nx) return -1;
    if (ny) return 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

// 只挑选网关 Windows 便携本体包（排除 extension 插件包与源码 zip）
function pickAppAsset(assets) {
  const list = Array.isArray(assets) ? assets : [];
  const patterns = [
    /^login-hub-windows-x64-v\d+\.\d+\.\d+(?:[-+][\w.]+)?\.zip$/i,
    /^login-hub-win-x64-v\d+\.\d+\.\d+(?:[-+][\w.]+)?\.zip$/i,
    /^login-hub-windows-x64\.zip$/i,
  ];
  for (const rx of patterns) {
    const hit = list.find(a => a && typeof a.name === 'string' && rx.test(a.name));
    if (hit) return hit;
  }
  return null;
}

function expectedSha256FromAsset(asset) {
  const d = String(asset?.digest || '');
  const m = d.match(/^sha256:([a-f0-9]{64})$/i);
  return m ? m[1].toLowerCase() : '';
}

function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    const s = fs.createReadStream(file);
    s.on('error', reject);
    s.on('data', chunk => h.update(chunk));
    s.on('end', () => resolve(h.digest('hex')));
  });
}

function assertTrustedGitHubUrl(url) {
  const u = new URL(String(url));
  if (u.protocol !== 'https:') throw new Error('更新源必须是 HTTPS');
  const host = u.hostname.toLowerCase();
  const ok = host === 'api.github.com' || host === 'github.com' || host === 'objects.githubusercontent.com'
    || host.endsWith('.githubusercontent.com') || host === `github.com`;
  if (!ok) throw new Error(`拒绝从非 GitHub 域名下载更新：${host}`);
  return u.toString();
}

async function fetchJson(url, { timeoutMs = 12000 } = {}) {
  const safeUrl = assertTrustedGitHubUrl(url);
  try {
    const res = await fetch(safeUrl, {
      headers: { 'User-Agent': 'login-hub-updater', Accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(timeoutMs),
      redirect: 'follow',
    });
    if (!res.ok) {
      const err = new Error(res.status === 404 ? 'GitHub 上暂未找到正式发布的版本' : `检查更新失败（GitHub HTTP ${res.status}）`);
      err.status = res.status;
      throw err;
    }
    return await res.json();
  } catch (err) {
    if (err && err.status) throw err;
    // Node 自带 CA 证书库在企业代理/杀软 TLS 拦截下可能失败，回退 PowerShell（走 Windows 系统证书与代理）
    const script = `
$u = $env:LH_REQ_URL
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$r = Invoke-RestMethod -Uri $u -Headers @{ 'User-Agent' = 'login-hub-updater'; 'Accept' = 'application/vnd.github+json' } -TimeoutSec 20 -ErrorAction Stop
$r | ConvertTo-Json -Depth 10 -Compress
`;
    try {
      const out = await runPowerShell(script, { timeoutMs: 28000, env: { ...process.env, LH_REQ_URL: safeUrl } });
      return JSON.parse(out.trim());
    } catch (psErr) {
      throw new Error(`无法连接 GitHub 检查更新：${err.message || err}`);
    }
  }
}

async function downloadFile(url, destFile, { timeoutMs = 300000 } = {}) {
  const safeUrl = assertTrustedGitHubUrl(url);
  fs.mkdirSync(path.dirname(destFile), { recursive: true });
  const tmp = `${destFile}.part`;
  try {
    const res = await fetch(safeUrl, {
      headers: { 'User-Agent': 'login-hub-updater', Accept: 'application/octet-stream' },
      signal: AbortSignal.timeout(timeoutMs),
      redirect: 'follow',
    });
    if (!res.ok || !res.body) throw new Error(`下载失败（HTTP ${res.status}）`);
    await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(tmp));
    fs.renameSync(tmp, destFile);
    return destFile;
  } catch (err) {
    try { fs.rmSync(tmp, { force: true }); } catch {}
    // 回退 PowerShell 下载（Windows Schannel + 系统代理）
    const script = `
$u = $env:LH_DL_URL
$out = $env:LH_DL_OUT
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
Invoke-WebRequest -Uri $u -OutFile $out -UseBasicParsing -TimeoutSec 300 -Headers @{ 'User-Agent' = 'login-hub-updater'; 'Accept' = 'application/octet-stream' } -ErrorAction Stop
`;
    try {
      await runPowerShell(script, { timeoutMs: timeoutMs + 15000, env: { ...process.env, LH_DL_URL: safeUrl, LH_DL_OUT: tmp } });
      fs.renameSync(tmp, destFile);
      return destFile;
    } catch (psErr) {
      try { fs.rmSync(tmp, { force: true }); } catch {}
      throw new Error(`下载更新包失败：${err.message || err}`);
    }
  }
}

async function downloadVerifiedAsset(asset, destFile, { sha256 = '', onProgress } = {}) {
  const expected = (sha256 || expectedSha256FromAsset(asset) || '').toLowerCase();
  const urls = [];
  if (asset.url && String(asset.url).startsWith(`https://api.github.com/repos/${REPO}/releases/assets/`)) urls.push(asset.url);
  if (asset.browser_download_url) urls.push(asset.browser_download_url);
  if (!urls.length) throw new Error('该版本没有可下载的便携安装包地址');

  let lastErr = null;
  for (const u of urls) {
    try {
      if (onProgress) onProgress('正在下载更新包…');
      await downloadFile(u, destFile);
      if (expected) {
        if (onProgress) onProgress('正在校验安装包完整性（SHA-256）…');
        const actual = await sha256File(destFile);
        if (actual !== expected) {
          try { fs.rmSync(destFile, { force: true }); } catch {}
          throw new Error(`安装包 SHA-256 校验不一致（期望 ${expected.slice(0, 12)}…，实际 ${actual.slice(0, 12)}…），已拒绝安装`);
        }
      }
      return { path: destFile, sha256: expected || await sha256File(destFile), verified: Boolean(expected) };
    } catch (err) {
      lastErr = err;
      if (/SHA-256/.test(err.message || '')) throw err;
    }
  }
  throw lastErr || new Error('下载更新包失败');
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function safeJoinInside(destDir, entryName) {
  const clean = String(entryName).replace(/\\/g, '/');
  if (!clean || clean.includes('\0')) throw new Error('ZIP 内包含非法空文件名');
  if (clean.startsWith('/') || /^[a-zA-Z]:/.test(clean)) throw new Error(`拒绝解压绝对路径/盘符条目：${clean}`);
  const parts = clean.split('/');
  if (parts.some(p => p === '..')) throw new Error(`拒绝 ZIP 目录穿越条目：${clean}`);
  const base = path.resolve(destDir);
  const full = path.resolve(base, ...parts.filter(Boolean));
  if (full !== base && !full.startsWith(base + path.sep)) throw new Error(`拒绝解压越界路径：${clean}`);
  return { full, isDir: clean.endsWith('/') };
}

// 纯 Node 解压 ZIP（支持 STORE 0 与 deflate 8，校验 CRC32，防止 zip-slip 与盘符绝对路径，避免 PS 5.1 中文文件名乱码）
function extractZip(zipSource, destDir, { maxEntryBytes = 512 * 1024 * 1024, maxTotalBytes = 2 * 1024 * 1024 * 1024 } = {}) {
  const buf = Buffer.isBuffer(zipSource) ? zipSource : fs.readFileSync(zipSource);
  if (buf.length < 22) throw new Error('安装包不是有效的 ZIP 文件（文件过小）');
  let eocd = -1;
  const minPos = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= minPos; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('ZIP 目录结构损坏（找不到中央目录结尾）');
  const count = buf.readUInt16LE(eocd + 10);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdOffset === 0xffffffff) throw new Error('暂不支持 ZIP64 超大分包格式');
  if (cdOffset + count * 46 > buf.length) throw new Error('ZIP 中央目录越界');

  fs.mkdirSync(destDir, { recursive: true });
  let pos = cdOffset;
  let totalBytes = 0;
  let extracted = 0;

  for (let n = 0; n < count; n++) {
    if (pos + 46 > buf.length || buf.readUInt32LE(pos) !== 0x02014b50) throw new Error('ZIP 中央目录条目损坏');
    const method = buf.readUInt16LE(pos + 10);
    const crc = buf.readUInt32LE(pos + 16);
    const compSize = buf.readUInt32LE(pos + 20);
    const uncompSize = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const localOff = buf.readUInt32LE(pos + 42);
    const name = buf.toString('utf8', pos + 46, pos + 46 + nameLen);
    pos += 46 + nameLen + extraLen + commentLen;

    const { full, isDir } = safeJoinInside(destDir, name);
    if (isDir) {
      fs.mkdirSync(full, { recursive: true });
      continue;
    }
    if (uncompSize > maxEntryBytes) throw new Error(`ZIP 单文件过大，拒绝解压：${name}`);
    totalBytes += uncompSize;
    if (totalBytes > maxTotalBytes) throw new Error('ZIP 解压总体积超限，已中止');
    if (localOff + 30 > buf.length || buf.readUInt32LE(localOff) !== 0x04034b50) throw new Error('ZIP 本地文件头损坏');
    const lNameLen = buf.readUInt16LE(localOff + 26);
    const lExtraLen = buf.readUInt16LE(localOff + 28);
    const dataStart = localOff + 30 + lNameLen + lExtraLen;
    const dataEnd = dataStart + compSize;
    if (dataEnd > buf.length) throw new Error('ZIP 压缩数据越界');

    const comp = buf.subarray(dataStart, dataEnd);
    let data;
    if (method === 0) data = comp;
    else if (method === 8) data = zlib.inflateRawSync(comp, { maxOutputLength: maxEntryBytes });
    else throw new Error(`不支持的 ZIP 压缩方式 ${method}：${name}`);

    if (data.length !== uncompSize) throw new Error(`ZIP 解压大小不匹配：${name}`);
    if (crc !== 0 && crc32(data) !== crc) throw new Error(`ZIP CRC32 校验失败：${name}`);

    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, data);
    extracted++;
  }
  return { extracted, totalBytes };
}

// 在解压目录内定位网关包根（含 package.json 与 src/server/index.js），核对包内版本号
function findPackageRoot(extractDir, expectedVersion = '') {
  const found = [];
  const walk = (dir, depth) => {
    if (depth > 3) return;
    const pj = path.join(dir, 'package.json');
    const entryJs = path.join(dir, 'src', 'server', 'index.js');
    if (fs.existsSync(pj) && fs.existsSync(entryJs)) {
      try {
        const meta = JSON.parse(fs.readFileSync(pj, 'utf8'));
        if (meta.name === 'login-hub' || !meta.name) found.push({ dir, version: String(meta.version || '') });
      } catch {}
    }
    let subs = [];
    try { subs = fs.readdirSync(dir, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => path.join(dir, e.name)); } catch {}
    for (const s of subs) walk(s, depth + 1);
  };
  walk(extractDir, 0);
  if (!found.length) throw new Error('压缩包内未找到网关程序目录（缺少 src/server/index.js 或 package.json）');
  const exact = expectedVersion ? found.find(f => f.version === String(expectedVersion)) : found[0];
  if (!exact) {
    throw new Error(`安装包版本与目标版本不符（期望 ${expectedVersion}，包内为 ${found.map(f => f.version).join(', ')}），已中止`);
  }
  return exact;
}

// 生成纯 ASCII 的 PowerShell 更新脚本内容：路径与中文文件名全部以 UTF-8 Base64 内嵌解码，
// 既兼容纯 ASCII 编码（PowerShell 5.1 任意默认编码都能跑），又不依赖继承环境变量（WMI 拉起的进程不继承父进程环境变量）。
function buildApplyScript(values = null) {
  const header = values
    ? `
function Read-Utf8B64($s) { return [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($s)) }
$env:LH_INSTALL_DIR = Read-Utf8B64 '${Buffer.from(String(values.installDir || ''), 'utf8').toString('base64')}'
$env:LH_STAGING_DIR = Read-Utf8B64 '${Buffer.from(String(values.stagingDir || ''), 'utf8').toString('base64')}'
$env:LH_OLD_PID = Read-Utf8B64 '${Buffer.from(String(values.oldPid || '0'), 'utf8').toString('base64')}'
$env:LH_DATA_DIR = Read-Utf8B64 '${Buffer.from(String(values.dataDir || ''), 'utf8').toString('base64')}'
$env:LH_UPDATE_LOG = Read-Utf8B64 '${Buffer.from(String(values.logFile || ''), 'utf8').toString('base64')}'
$copyFiles = @((Read-Utf8B64 '${Buffer.from(String(values.copyFilesJoined || ''), 'utf8').toString('base64')}').Split([char]10) | Where-Object { $_ -ne '' })
`
    : '$copyFiles = @()\n';
  return `${header}
$ErrorActionPreference = 'Stop'
$install = $env:LH_INSTALL_DIR
$staging = $env:LH_STAGING_DIR
$oldPid = [int]$env:LH_OLD_PID
$dataDir = $env:LH_DATA_DIR
$logFile = $env:LH_UPDATE_LOG
function Write-UpdLog($msg) {
  try { Add-Content -LiteralPath $logFile -Value ((Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + ' ' + $msg) -Encoding UTF8 } catch {}
}
try {
  Write-UpdLog "update started, waiting for old pid $oldPid"
  $deadline = (Get-Date).AddSeconds(45)
  while ((Get-Date) -lt $deadline) {
    $p = Get-Process -Id $oldPid -ErrorAction SilentlyContinue
    if (-not $p) { break }
    Start-Sleep -Milliseconds 500
  }
  $p = Get-Process -Id $oldPid -ErrorAction SilentlyContinue
  if ($p) {
    $cim = Get-CimInstance Win32_Process -Filter ("ProcessId=" + $oldPid) -ErrorAction SilentlyContinue
    if ($cim -and $cim.CommandLine -and $cim.CommandLine.ToLower().Contains('src\\server\\index.js')) {
      Stop-Process -Id $oldPid -Force -ErrorAction SilentlyContinue
      Start-Sleep -Seconds 2
      Write-UpdLog "old process force-stopped after timeout"
    } else {
      Write-UpdLog "pid still alive but command line not matched; aborting file replacement"
      exit 2
    }
  }

  # Close old gateway UI shell windows so open-ui.ps1 opens a fresh window with the new token
  $uiProfile = Join-Path $dataDir 'ui-shell'
  $uiProcs = @(Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($uiProfile) })
  foreach ($u in $uiProcs) { try { Stop-Process -Id $u.ProcessId -Force -ErrorAction SilentlyContinue } catch {} }

  $backupDir = Join-Path $dataDir ('update-backup-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
  New-Item -ItemType Directory -Path $backupDir -Force | Out-Null

  foreach ($dir in @('src', 'scripts', 'extension', 'assets')) {
    $srcDir = Join-Path $staging $dir
    if (Test-Path -LiteralPath $srcDir) {
      $dstDir = Join-Path $install $dir
      if (Test-Path -LiteralPath $dstDir) {
        Copy-Item -LiteralPath $dstDir -Destination (Join-Path $backupDir $dir) -Recurse -Force -ErrorAction SilentlyContinue
        Get-ChildItem -LiteralPath $dstDir -Force -ErrorAction SilentlyContinue | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
      }
      New-Item -ItemType Directory -Path $dstDir -Force | Out-Null
      Copy-Item -Path (Join-Path $srcDir '*') -Destination $dstDir -Recurse -Force
      Write-UpdLog ("updated dir: " + $dir)
    }
  }

  if (Test-Path -LiteralPath (Join-Path $staging 'runtime')) {
    $rtDst = Join-Path $install 'runtime'
    New-Item -ItemType Directory -Path $rtDst -Force | Out-Null
    Copy-Item -Path (Join-Path $staging 'runtime\\*') -Destination $rtDst -Recurse -Force
    Write-UpdLog "updated runtime"
  }

  foreach ($rel in $copyFiles) {
    $s = Join-Path $staging ([string]$rel)
    $d = Join-Path $install ([string]$rel)
    if (Test-Path -LiteralPath $s) {
      $dParent = Split-Path -Parent $d
      if ($dParent -and -not (Test-Path -LiteralPath $dParent)) { New-Item -ItemType Directory -Path $dParent -Force | Out-Null }
      Copy-Item -LiteralPath $s -Destination $d -Force
    }
  }
  Write-UpdLog "files replaced; launching open-ui.ps1"

  $openUi = Join-Path $install 'scripts\\open-ui.ps1'
  $psExe = Join-Path $env:WINDIR 'System32\\WindowsPowerShell\\v1.0\\powershell.exe'
  if (-not (Test-Path -LiteralPath $psExe)) { $psExe = 'powershell.exe' }
  if (Test-Path -LiteralPath $openUi) {
    & $psExe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File $openUi
  }
  Write-UpdLog "update complete"
} catch {
  Write-UpdLog ("update failed: " + $_.Exception.Message)
  # Best-effort relaunch of whatever is in install dir so user is never left without gateway
  try {
    $openUi2 = Join-Path $install 'scripts\\open-ui.ps1'
    if (Test-Path -LiteralPath $openUi2) {
      & $psExe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File $openUi2
    }
  } catch {}
}
`;
}

// 用 WMI Win32_Process.Create 拉起独立更新进程：父进程挂在系统 WmiPrvSE 服务下，
// 不受 Node 退出、终端 Job Object 或 detached:true 对 powershell.exe 的 DETACHED_PROCESS 副作用影响。
function launchUpdaterProcess(scriptPath, workDir) {
  const psExe = path.join(process.env.WINDIR || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const psCmd = fs.existsSync(psExe) ? psExe : 'powershell.exe';
  const cmdLine = `"${psCmd}" -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "${scriptPath}"`;
  const cmdB64 = Buffer.from(cmdLine, 'utf8').toString('base64');
  const cwdB64 = Buffer.from(workDir, 'utf8').toString('base64');
  const launcherScript = [
    `$ProgressPreference = 'SilentlyContinue'`,
    `$cmd = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${cmdB64}'))`,
    `$cwd = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${cwdB64}'))`,
    `$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $cmd; CurrentDirectory = $cwd }`,
    `if ($r.ReturnValue -ne 0) { throw ('WMI create failed: ' + $r.ReturnValue) }`,
    `Write-Output ('PID=' + $r.ProcessId)`,
  ].join('\n');
  const encoded = Buffer.from(launcherScript, 'utf16le').toString('base64');
  const out = execFileSync(psCmd, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], {
    encoding: 'utf8', timeout: 25000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
  const m = out.match(/PID=(\d+)/);
  const pid = m ? Number(m[1]) : 0;
  if (!pid) throw new Error('更新辅助进程启动失败（未获取到进程 ID）');
  return pid;
}

class Updater {
  constructor({ currentVersion, installRoot, dataDir, getSettings, pidToStop }) {
    this.currentVersion = String(currentVersion || '1.0.0');
    this.installRoot = installRoot;
    this.dataDir = dataDir;
    this.pidToStop = Number(pidToStop) || process.pid;
    this.getSettings = getSettings || (() => ({}));
    this.state = {
      checking: false,
      checkedAt: null,
      latestVersion: '',
      updateAvailable: false,
      assetName: '',
      assetSize: 0,
      hasPackageAsset: false,
      releaseUrl: RELEASES_PAGE,
      notes: '',
      error: '',
      stage: '',
    };
    this._checkPromise = null;
  }

  snapshot() {
    return {
      currentVersion: this.currentVersion,
      latestVersion: this.state.latestVersion || '',
      updateAvailable: Boolean(this.state.updateAvailable),
      checkedAt: this.state.checkedAt || null,
      checking: Boolean(this.state.checking),
      assetName: this.state.assetName || '',
      hasPackageAsset: Boolean(this.state.hasPackageAsset),
      releaseUrl: this.state.releaseUrl || RELEASES_PAGE,
      error: this.state.error || '',
      stage: this.state.stage || '',
    };
  }

  async check({ force = false } = {}) {
    const now = Date.now();
    if (!force && !this._checkPromise && this.state.checkedAt && now - this.state.checkedAt < CHECK_CACHE_MS) {
      return this.snapshot();
    }
    if (this._checkPromise) return this._checkPromise;
    this.state.checking = true;
    this.state.error = '';
    this._checkPromise = (async () => {
      try {
        const rel = await fetchJson(LATEST_RELEASE_API);
        const tag = String(rel.tag_name || '');
        const latestVersion = tag.replace(/^v/i, '');
        if (!latestVersion) throw new Error('GitHub 返回的版本号为空');
        const asset = pickAppAsset(rel.assets);
        this.state.latestVersion = latestVersion;
        this.state.updateAvailable = compareVersions(latestVersion, this.currentVersion) > 0;
        this.state.assetName = asset ? asset.name : '';
        this.state.assetSize = asset ? Number(asset.size || 0) : 0;
        this.state.hasPackageAsset = Boolean(asset);
        this.state.releaseUrl = rel.html_url || RELEASES_PAGE;
        this.state.notes = String(rel.body || '').slice(0, 4000);
        this.state.checkedAt = Date.now();
        this.state.error = '';
        this.state.checking = false;
        return this.snapshot();
      } catch (err) {
        this.state.error = err.message || String(err);
        this.state.checkedAt = Date.now();
        this.state.checking = false;
        return this.snapshot();
      } finally {
        this.state.checking = false;
        this._checkPromise = null;
      }
    })();
    return this._checkPromise;
  }

  async apply({ confirmed = false, onRestartScheduled } = {}) {
    if (!confirmed) {
      const err = new Error('一键更新需要用户确认后执行');
      err.code = 'CONFIRM_REQUIRED';
      throw err;
    }
    if (this._applying) throw new Error('正在更新中，请勿重复点击');
    this._applying = true;
    const workRoot = path.join(os.tmpdir(), `login-hub-update-${process.pid}-${Date.now()}`);
    fs.mkdirSync(workRoot, { recursive: true });
    try {
      this.state.stage = '正在获取最新版本信息…';
      const rel = await fetchJson(LATEST_RELEASE_API);
      const expectedVersion = String(rel.tag_name || '').replace(/^v/i, '');
      this.state.latestVersion = expectedVersion;
      this.state.releaseUrl = rel.html_url || RELEASES_PAGE;
      this.state.updateAvailable = compareVersions(expectedVersion, this.currentVersion) > 0;
      this.state.checkedAt = Date.now();
      if (this.state.updateAvailable === false) {
        const err = new Error(`当前已是最新版本（${this.currentVersion}）`);
        err.code = 'ALREADY_UP_TO_DATE';
        throw err;
      }

      const asset = pickAppAsset(rel.assets);
      if (!asset) {
        const err = new Error('该 Release 尚未上传 Windows 便携安装包（login-hub-windows-x64-v*.zip），请稍后再试或前往 Releases 页面查看。');
        err.code = 'NO_PACKAGE_ASSET';
        throw err;
      }

      const zipPath = path.join(workRoot, asset.name);
      this.state.stage = `正在下载 ${asset.name}…`;
      await downloadVerifiedAsset(asset, zipPath, {
        onProgress: s => { this.state.stage = s; },
      });

      this.state.stage = '正在解压并核对版本…';
      const extractDir = path.join(workRoot, 'extracted');
      extractZip(zipPath, extractDir);
      const pkg = findPackageRoot(extractDir, expectedVersion);

      const logFile = path.join(this.dataDir, 'update.log');
      const copyFiles = ['package.json', 'LICENSE', 'README.md', 'CHANGELOG.md', 'HANDOFF.md', '登录态网关.vbs', '后台运行.vbs'];
      const scriptText = buildApplyScript({
        installDir: path.resolve(this.installRoot),
        stagingDir: path.resolve(pkg.dir),
        oldPid: String(this.pidToStop),
        dataDir: path.resolve(this.dataDir),
        logFile: path.resolve(logFile),
        copyFilesJoined: copyFiles.join('\n'),
      });
      // eslint-disable-next-line no-control-regex
      if (/[^\x00-\x7F]/.test(scriptText)) throw new Error('内部更新脚本必须保持纯 ASCII');
      const scriptFile = path.join(workRoot, 'apply-update.ps1');
      fs.writeFileSync(scriptFile, scriptText, { encoding: 'ascii' });

      // 同步确认外部更新进程已由 WMI 拉起（返回真实 PID），避免“返回成功但脚本根本没启动”
      const helperPid = launchUpdaterProcess(scriptFile, workRoot);

      this.state.stage = '更新包已就绪，即将重启网关并自动重开界面…';
      // 延时执行重启回调，确保 HTTP 200 响应先完整返回给前端
      setTimeout(() => {
        try { if (onRestartScheduled) onRestartScheduled(); } catch {}
      }, 1200).unref?.();
      // 外部脚本完成后再由独立清理任务清理临时解压目录与压缩包（不在运行中的脚本内删自己）
      setTimeout(() => {
        try {
          if (fs.existsSync(workRoot)) fs.rmSync(workRoot, { recursive: true, force: true });
        } catch {}
      }, 3 * 60 * 1000).unref?.();
      void helperPid;

      return { ok: true, restarting: true, version: expectedVersion, message: '更新包已下载并校验通过，网关将在数秒内重启并自动打开新界面（保险库与账号数据保持不变）。' };
    } catch (err) {
      this.state.stage = '';
      this._applying = false;
      try { fs.rmSync(workRoot, { recursive: true, force: true }); } catch {}
      throw err;
    }
  }
}

module.exports = {
  Updater,
  REPO,
  LATEST_RELEASE_API,
  RELEASES_PAGE,
  compareVersions,
  pickAppAsset,
  extractZip,
  findPackageRoot,
  safeJoinInside,
  buildApplyScript,
  sha256Buffer,
  sha256File,
  downloadVerifiedAsset,
  fetchJson,
};
