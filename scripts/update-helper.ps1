# Login Hub one-time migration / mirror updater helper.
# Pure ASCII script on purpose so Windows PowerShell 5.1 can run it with any default file encoding.
# Never touches or deletes <InstallDir>\data\vault.dpapi, ext-token.dpapi or state.json.
# Security: requires SHA-256 confirmed by official GitHub SHA256SUMS or by >=2 distinct mirror hosts; never installs unverified bytes.
# Note: inside functions use Write-Host for console logs (Write-Output would pollute return values).
param(
  [string]$InstallDir = '',
  [string]$Version = '',
  [string]$Mirror = ''
)
$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

function From-B64Utf8 {
  param([string]$B64)
  return [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($B64))
}

function Get-MirrorBases {
  $list = @()
  if ($Mirror -and $Mirror.Trim()) {
    $m = $Mirror.Trim()
    if (-not $m.EndsWith('/')) { $m += '/' }
    $mu = $null
    try { $mu = [Uri]$m } catch { throw ('Invalid mirror URL: ' + $m) }
    $isLoop = ($mu.Host -eq '127.0.0.1' -or $mu.Host -eq 'localhost' -or $mu.Host -eq '::1')
    if ($mu.Scheme -ne 'https' -and -not ($mu.Scheme -eq 'http' -and $isLoop)) { throw 'Custom mirror must use HTTPS (http is only allowed for 127.0.0.1/localhost).' }
    if ($mu.UserInfo) { throw 'Mirror URL must not contain credentials.' }
    $list += @{ url = $m; host = $mu.Host }
  }
  $list += @{ url = 'https://gh-proxy.com/'; host = 'gh-proxy.com' }
  $list += @{ url = 'https://ghproxy.net/'; host = 'ghproxy.net' }
  return $list
}

function Get-SumsEntries {
  param($Sources, [string]$Tag = '')
  $results = @()
  foreach ($s in $Sources) {
    $relPath = 'mengyuruxing/login-hub/releases/'
    if ($Tag) { $relPath += ('download/' + $Tag + '/SHA256SUMS.txt') } else { $relPath += 'latest/download/SHA256SUMS.txt' }
    $url = ''
    if ($s.official) { $url = 'https://github.com/' + $relPath } else { $url = $s.url + 'https://github.com/' + $relPath }
    try {
      $resp = Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 18 -Headers @{ 'User-Agent' = 'login-hub-updater' }
      $txt = ''
      if ($resp.Content -is [byte[]]) { $txt = [Text.Encoding]::UTF8.GetString($resp.Content) } else { $txt = [string]$resp.Content }
      $pairs = @{}
      foreach ($line in ($txt -split "`n")) {
        $t = $line.Trim()
        if ($t -match '^([a-fA-F0-9]{64})\s+\*?([^\s]+)\s*$') { $pairs[$Matches[2]] = $Matches[1].ToLowerInvariant() }
      }
      if ($pairs.Count -gt 0) {
        $results += @{ host = $s.host; official = [bool]$s.official; pairs = $pairs }
        Write-Host ("  [OK] SHA256SUMS from " + $s.host)
      }
    } catch {
      $msg = $_.Exception.Message
      if ($msg) { $msg = $msg.Split([char]10)[0] }
      Write-Host ("  [--] SHA256SUMS failed from " + $s.host + ": " + $msg)
    }
  }
  return $results
}

function Resolve-InstallDir {
  param($Given)
  if ($Given -and (Test-Path -LiteralPath (Join-Path $Given 'src\server\index.js'))) {
    return (Resolve-Path -LiteralPath $Given).Path
  }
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
  $defaultPath = (From-B64Utf8 'RDpcYXBwc1w=') + (From-B64Utf8 '55m75b2V5oCB572R5YWz')
  if (Test-Path -LiteralPath (Join-Path $defaultPath 'src\server\index.js')) { return $defaultPath }
  throw 'Could not auto-detect your Login Hub install folder. Run with: powershell -ExecutionPolicy Bypass -File Update-LoginHub.ps1 -InstallDir "D:\apps\..."'
}

Write-Host '=== Login Hub mirror updater ==='
$targetDir = Resolve-InstallDir $InstallDir
Write-Host ("Install folder: " + $targetDir)
$resolvedBefore = ''
try { $resolvedBefore = [string](Get-Content -LiteralPath (Join-Path $targetDir 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json).version } catch {}
Write-Host ("Current installed version: " + $resolvedBefore)

$tag = ''
if ($Version) { $tag = $Version.Trim(); if (-not $tag.StartsWith('v')) { $tag = 'v' + $tag } }

$mirrorBases = @(Get-MirrorBases)
$allSources = @(@{ url = 'https://github.com/'; host = 'github.com'; official = $true }) + $mirrorBases

Write-Host 'Fetching SHA256SUMS.txt from official GitHub and mirrors...'
$entries = @(Get-SumsEntries -Sources $allSources -Tag $tag)
if ($entries.Count -eq 0) {
  throw 'Could not fetch SHA256SUMS.txt from official GitHub or any mirror. Check your network or specify -Mirror https://your-mirror/'
}

$assetName = ''
$expected = ''
$officialEntry = $null
foreach ($e in $entries) { if ($e.ContainsKey('official') -and $e.official) { $officialEntry = $e; break } }
if ($officialEntry) {
  $cands = @($officialEntry.pairs.Keys | Where-Object { $_ -match '^login-hub-windows-x64-v.+\.zip$' -and ((-not $tag) -or ($tag -eq 'latest') -or ($_ -like ('*' + $tag + '.zip'))) })
  if ($cands.Count -gt 0) { $assetName = $cands[0]; $expected = $officialEntry.pairs[$assetName] }
}
if (-not $assetName) {
  $fnHosts = @{}
  foreach ($e in $entries) {
    if (-not ($e -is [hashtable])) { continue }
    foreach ($k in $e.pairs.Keys) {
      if ($k -notmatch '^login-hub-windows-x64-v.+\.zip$') { continue }
      if ($tag -and $tag -ne 'latest' -and $k -notlike ('*' + $tag + '.zip')) { continue }
      if (-not $fnHosts.ContainsKey($k)) { $fnHosts[$k] = @{} }
      $fnHosts[$k][$e.host] = $e.pairs[$k]
    }
  }
  $bestFn = $null
  $conflict = $false
  foreach ($fn in $fnHosts.Keys) {
    $bySha = @{}
    foreach ($h in $fnHosts[$fn].Keys) {
      $sh = $fnHosts[$fn][$h]
      if (-not $bySha.ContainsKey($sh)) { $bySha[$sh] = @() }
      $bySha[$sh] += $h
    }
    $qualified = @($bySha.Keys | Where-Object { $bySha[$_].Count -ge 2 })
    if ($qualified.Count -gt 1) { $conflict = $true; break }
    if ($qualified.Count -eq 1) { $bestFn = $fn; $expected = [string]$qualified[0]; break }
  }
  if ($conflict) { throw 'Conflicting SHA-256 values each backed by >=2 mirror hosts. Refusing unverified download.' }
  if (-not $bestFn) { throw 'Could not cross-check package SHA-256 across >=2 mirror hosts. Refusing unverified download.' }
  $assetName = $bestFn
}
Write-Host ("Selected package: " + $assetName + " (SHA-256 " + $expected.Substring(0, 16) + "...)")

$verPart = [regex]::Match($assetName, '^login-hub-windows-x64-(v.+)\.zip$').Groups[1].Value
$officialDownload = 'https://github.com/mengyuruxing/login-hub/releases/download/' + $verPart + '/' + $assetName
$downloadUrls = @()
if ($Mirror -and $Mirror.Trim()) {
  $cm = $Mirror.Trim(); if (-not $cm.EndsWith('/')) { $cm += '/' }
  $downloadUrls += $cm + $officialDownload
}
foreach ($mb in $mirrorBases) { $u = $mb.url + $officialDownload; if ($downloadUrls -notcontains $u) { $downloadUrls += $u } }
if ($downloadUrls -notcontains $officialDownload) { $downloadUrls += $officialDownload }

$work = Join-Path $env:TEMP ('login-hub-manual-update-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $work -Force | Out-Null
$zipFile = Join-Path $work $assetName
$downloaded = $false
foreach ($u in $downloadUrls) {
  $hostLabel = ([Uri]$u).Host
  Write-Host ("Trying download source: " + $hostLabel + " ...")
  try {
    Invoke-WebRequest -Uri $u -OutFile $zipFile -UseBasicParsing -TimeoutSec 240 -Headers @{ 'User-Agent' = 'login-hub-updater' }
    $actual = (Get-FileHash -LiteralPath $zipFile -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actual -eq $expected) {
      $downloaded = $true
      Write-Host ("Downloaded from " + $hostLabel + " and SHA-256 verified.")
      break
    }
    Write-Host ("SHA-256 mismatch from " + $hostLabel + " (got " + $actual.Substring(0, 12) + "...), discarding and trying next source...")
    Remove-Item -LiteralPath $zipFile -Force -ErrorAction SilentlyContinue
  } catch {
    $msg = $_.Exception.Message
    if ($msg) { $msg = $msg.Split([char]10)[0] }
    Write-Host ("Source " + $hostLabel + " failed: " + $msg)
  }
}
if (-not $downloaded) { throw 'All download sources failed SHA-256 verification or network download. Nothing was changed.' }

$extractDir = Join-Path $work 'extract'
Expand-Archive -LiteralPath $zipFile -DestinationPath $extractDir -Force
if (-not (Test-Path -LiteralPath (Join-Path $extractDir 'src\server\index.js'))) {
  throw 'Extracted archive layout is invalid (src\server\index.js missing).'
}
$pkgVer = [string](Get-Content -LiteralPath (Join-Path $extractDir 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json).version
if ($verPart -and $pkgVer -ne $verPart.TrimStart('v')) {
  throw ("Package internal version mismatch: expected " + $verPart.TrimStart('v') + ", got " + $pkgVer)
}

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
$dataDirFull = Join-Path $targetDir 'data'
$uiProcs = @(Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -and $_.CommandLine.Contains((Join-Path $dataDirFull 'ui-shell')) })
foreach ($u in $uiProcs) { try { Stop-Process -Id $u.ProcessId -Force -ErrorAction SilentlyContinue } catch {} }
Start-Sleep -Seconds 1

$backupRoot = Join-Path $dataDirFull ('pre-update-backup-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
New-Item -ItemType Directory -Path $backupRoot -Force | Out-Null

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

Write-Host 'Files updated. data\ vault, tokens, switches and site logins were NOT modified.'
Write-Host 'Starting gateway and opening UI window...'
& powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File (Join-Path $targetDir 'scripts\open-ui.ps1')
Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
Write-Host 'Done! Login Hub is now running the new version.'
