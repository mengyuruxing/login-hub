param([string]$InstallDir = 'D:\apps\登录态网关')
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot

# Stop a running instance of this installation (via runtime.json pid, never touch other apps)
$dataDir = Join-Path $InstallDir 'data'
$runtimeFile = Join-Path $dataDir 'runtime.json'
if (Test-Path -LiteralPath $runtimeFile) {
  try {
    $rt = Get-Content -LiteralPath $runtimeFile -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($rt.pid) {
      $p = Get-Process -Id $rt.pid -ErrorAction SilentlyContinue
      if ($p -and $p.ProcessName -eq 'node') {
        Stop-Process -Id $rt.pid -Force -ErrorAction SilentlyContinue
        Start-Sleep -Seconds 1
      }
    }
  } catch {}
}

New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null
New-Item -ItemType Directory -Path (Join-Path $InstallDir 'data') -Force | Out-Null

foreach ($dir in @('src', 'scripts', 'runtime')) {
  $dst = Join-Path $InstallDir $dir
  $srcDir = Join-Path $root $dir
  if (-not (Test-Path -LiteralPath $srcDir)) { continue }
  if (Test-Path -LiteralPath $dst) { Remove-Item -LiteralPath $dst -Recurse -Force }
  Copy-Item -LiteralPath $srcDir -Destination $dst -Recurse -Force
}
foreach ($dir in @('extension')) {
  $srcDir = Join-Path $root $dir
  $dstDir = Join-Path $InstallDir $dir
  if (Test-Path -LiteralPath $srcDir) {
    New-Item -ItemType Directory -Path $dstDir -Force | Out-Null
    Copy-Item -Path (Join-Path $srcDir '*') -Destination $dstDir -Recurse -Force
  }
}
foreach ($f in @('package.json', 'LICENSE', 'README.md', 'CHANGELOG.md', '登录态网关.vbs', '后台运行.vbs', 'assets')) {
  $src = Join-Path $root $f
  if (Test-Path -LiteralPath $src) {
    $dst = Join-Path $InstallDir $f
    if ($f -eq 'assets' -and (Test-Path -LiteralPath $dst)) { Remove-Item -LiteralPath $dst -Recurse -Force }
    Copy-Item -LiteralPath $src -Destination $dst -Recurse -Force
  }
}

# Create desktop shortcut via Windows Script Host
$desktop = [Environment]::GetFolderPath('Desktop')
$ws = New-Object -ComObject WScript.Shell
$lnkPath = Join-Path $desktop '登录态网关.lnk'
$sc = $ws.CreateShortcut($lnkPath)
$sc.TargetPath = 'wscript.exe'
$sc.Arguments = '"' + (Join-Path $InstallDir '登录态网关.vbs') + '"'
$sc.WorkingDirectory = $InstallDir
$sc.IconLocation = (Join-Path $InstallDir 'assets\icon.ico') + ',0'
$sc.Description = '登录态网关（本地加密，MIT 开源）'
$sc.Save()

Write-Output "Deployed to $InstallDir"
Write-Output "Desktop shortcut: $lnkPath"
