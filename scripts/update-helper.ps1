# Login Hub one-time migration helper (for v1.0.0 users upgrading to v1.1.0+).
# Pure ASCII script on purpose so Windows PowerShell 5.1 can run it with any default file encoding.
# Never touches or deletes <InstallDir>\data\vault.dpapi, ext-token.dpapi or state.json.
param(
  [string]$InstallDir = '',
  [string]$Version = ''
)
$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

function From-B64Utf8 {
  param([string]$B64)
  return [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($B64))
}

function Get-LatestRelease {
  param($Tag = '')
  $headers = @{ 'User-Agent' = 'login-hub-updater'; 'Accept' = 'application/vnd.github+json' }
  if ($Tag) {
    return Invoke-RestMethod -Uri "https://api.github.com/repos/mengyuruxing/login-hub/releases/tags/$Tag" -Headers $headers -TimeoutSec 30
  }
  return Invoke-RestMethod -Uri 'https://api.github.com/repos/mengyuruxing/login-hub/releases/latest' -Headers $headers -TimeoutSec 30
}

function Resolve-InstallDir {
  param($Given)
  if ($Given -and (Test-Path -LiteralPath (Join-Path $Given 'src\server\index.js'))) {
    return (Resolve-Path -LiteralPath $Given).Path
  }
  # 1) Detect from running gateway node process command line
  $procs = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue)
  foreach ($p in $procs) {
    $cmd = [string]$p.CommandLine
    if ($cmd -and $cmd.ToLower().Contains('src\server\index.js') -and -not $cmd.ToLower().Contains('login-hub-manual-update')) {
      $m = [regex]::Match($cmd, '([a-zA-Z]:\\[^"]+?)\\src\\server\\index\.js', [System.Text.RegularExpressions.RegexOptions]::IgnoreCase)
      if ($m.Success) {
        $candidate = $m.Groups[1].Value.Trim()
        if (Test-Path -LiteralPath (Join-Path $candidate 'src\server\index.js')) { return $candidate }
      }
    }
  }
  # 2) Detect from Desktop shortcut (name decoded from base64 UTF-8 to keep script pure ASCII)
  $lnkName = From-B64Utf8 '55m75b2V5oCB572R5YWzLmxuaw=='
  $lnkPath = Join-Path ([Environment]::GetFolderPath('Desktop')) $lnkName
  if (Test-Path -LiteralPath $lnkPath) {
    try {
      $ws = New-Object -ComObject WScript.Shell
      $sc = $ws.CreateShortcut($lnkPath)
      $m = [regex]::Match([string]$sc.Arguments, '"([^"]+\.vbs)"')
      if ($m.Success) {
        $candidate = Split-Path -Parent $m.Groups[1].Value
        if (Test-Path -LiteralPath (Join-Path $candidate 'src\server\index.js')) { return $candidate }
      }
    } catch {}
  }
  # 3) Default install location used by scripts/deploy.ps1 (decoded from base64 UTF-8)
  $defaultPath = (From-B64Utf8 'RDpcYXBwc1w=') + (From-B64Utf8 '55m75b2V5oCB572R5YWz')
  if (Test-Path -LiteralPath (Join-Path $defaultPath 'src\server\index.js')) { return $defaultPath }

  throw 'Could not auto-detect your Login Hub install folder. Run with: powershell -ExecutionPolicy Bypass -File Update-LoginHub.ps1 -InstallDir "D:\apps\..."'
}

Write-Output '=== Login Hub updater ==='
$targetDir = Resolve-InstallDir $InstallDir
Write-Output ("Install folder: " + $targetDir)

$rel = Get-LatestRelease $Version
$asset = @($rel.assets | Where-Object { $_.name -match '^login-hub-windows-x64-v.+\.zip$' }) | Select-Object -First 1
if (-not $asset) {
  throw ("Release " + $rel.tag_name + " does not contain a portable package asset (login-hub-windows-x64-v*.zip).")
}
Write-Output ("Downloading " + $asset.name + " (tag " + $rel.tag_name + ") ...")

$work = Join-Path $env:TEMP ('login-hub-manual-update-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $work -Force | Out-Null
$zipFile = Join-Path $work $asset.name
Invoke-WebRequest -Uri $asset.browser_download_url -OutFile $zipFile -UseBasicParsing -TimeoutSec 600 -Headers @{ 'User-Agent' = 'login-hub-updater' }

# Verify SHA-256 against GitHub asset digest (sha256:<hex>) or SHA256SUMS.txt
$expected = ''
if ($asset.digest -and $asset.digest.StartsWith('sha256:')) { $expected = $asset.digest.Substring(7).ToLowerInvariant() }
if (-not $expected) {
  $sums = @($rel.assets | Where-Object { $_.name -eq 'SHA256SUMS.txt' }) | Select-Object -First 1
  if ($sums) {
    $txt = (Invoke-WebRequest -Uri $sums.browser_download_url -UseBasicParsing -TimeoutSec 30).Content
    foreach ($line in ($txt -split "`n")) {
      $trimLine = $line.Trim()
      if ($trimLine -match ('^([a-fA-F0-9]{64})\s+' + [regex]::Escape($asset.name) + '$')) { $expected = $Matches[1].ToLowerInvariant() }
    }
  }
}
if ($expected) {
  $actual = (Get-FileHash -LiteralPath $zipFile -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($actual -ne $expected) { throw 'SHA-256 verification failed. Update aborted (nothing was changed).' }
  Write-Output 'SHA-256 verified.'
} else {
  Write-Output 'WARNING: Release has no digest metadata; continuing without SHA-256 pin.'
}

$extractDir = Join-Path $work 'extract'
Expand-Archive -LiteralPath $zipFile -DestinationPath $extractDir -Force
if (-not (Test-Path -LiteralPath (Join-Path $extractDir 'src\server\index.js'))) {
  throw 'Extracted archive layout is invalid (src\server\index.js missing).'
}

# Stop running gateway backend of THIS install (only if command line matches src\server\index.js)
$runtimeFile = Join-Path $targetDir 'data\runtime.json'
$oldPid = 0
if (Test-Path -LiteralPath $runtimeFile) {
  try {
    $rt = Get-Content -LiteralPath $runtimeFile -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($rt.pid) { $oldPid = [int]$rt.pid }
  } catch {}
}
if ($oldPid -gt 0) {
  $cim = Get-CimInstance Win32_Process -Filter ("ProcessId=" + $oldPid) -ErrorAction SilentlyContinue
  if ($cim -and $cim.CommandLine -and $cim.CommandLine.ToLower().Contains('src\server\index.js')) {
    Stop-Process -Id $oldPid -Force -ErrorAction SilentlyContinue
  }
}
# Also close old gateway UI shell window (open-ui.ps1 will reopen it with the new token)
$dataDirFull = Join-Path $targetDir 'data'
$uiProcs = @(Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -and $_.CommandLine.Contains((Join-Path $dataDirFull 'ui-shell')) })
foreach ($u in $uiProcs) { try { Stop-Process -Id $u.ProcessId -Force -ErrorAction SilentlyContinue } catch {} }
Start-Sleep -Seconds 1

$backupRoot = Join-Path $dataDirFull ('pre-update-backup-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
New-Item -ItemType Directory -Path $backupRoot -Force | Out-Null

# Copy ONLY ASCII-named paths so PowerShell 5.1 Expand-Archive Chinese filename quirks cannot affect us.
# Existing .vbs launchers stay untouched and keep working (they call scripts\open-ui.ps1).
foreach ($item in @('src', 'scripts', 'extension', 'assets', 'runtime')) {
  $src = Join-Path $extractDir $item
  if (-not (Test-Path -LiteralPath $src)) { continue }
  $dst = Join-Path $targetDir $item
  if (Test-Path -LiteralPath $dst) {
    if ($item -ne 'extension') {
      Copy-Item -LiteralPath $dst -Destination (Join-Path $backupRoot $item) -Recurse -Force -ErrorAction SilentlyContinue
      Get-ChildItem -LiteralPath $dst -Force -ErrorAction SilentlyContinue | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
    }
  }
  New-Item -ItemType Directory -Path $dst -Force | Out-Null
  Copy-Item -Path (Join-Path $src '*') -Destination $dst -Recurse -Force
}
foreach ($f in @('package.json', 'LICENSE', 'README.md', 'CHANGELOG.md')) {
  $s = Join-Path $extractDir $f
  if (Test-Path -LiteralPath $s) { Copy-Item -LiteralPath $s -Destination (Join-Path $targetDir $f) -Force }
}

Write-Output 'Files updated. data\ vault, tokens, switches and site logins were NOT modified.'
Write-Output 'Starting gateway and opening UI window...'
& powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File (Join-Path $targetDir 'scripts\open-ui.ps1')
Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
Write-Output 'Done! Login Hub is now running the new version.'
