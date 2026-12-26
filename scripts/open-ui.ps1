param([switch]$NoWindow)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$dataDir = if ($env:LOGIN_HUB_DATA_DIR) { $env:LOGIN_HUB_DATA_DIR } else { Join-Path $root 'data' }
$runtimeFile = Join-Path $dataDir 'runtime.json'

function Test-HubRunning {
  param($port)
  try {
    $r = Invoke-WebRequest -Uri "http://127.0.0.1:$port/api/health" -UseBasicParsing -TimeoutSec 2
    return ($r.StatusCode -eq 200)
  } catch { return $false }
}

$ready = $false
if (Test-Path -LiteralPath $runtimeFile) {
  try {
    $rt = Get-Content -LiteralPath $runtimeFile -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($rt.port -and (Test-HubRunning $rt.port)) { $ready = $true }
  } catch {}
}

if (-not $ready) {
  $node = Join-Path $root 'runtime\node.exe'
  if (-not (Test-Path -LiteralPath $node)) { $node = 'C:\Program Files\nodejs\node.exe' }
  if (-not (Test-Path -LiteralPath $node)) { $node = 'node.exe' }
  $entry = Join-Path $root 'src\server\index.js'
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = $node
  $psi.Arguments = '"' + $entry + '"'
  $psi.WorkingDirectory = $root
  $psi.UseShellExecute = $true
  $psi.WindowStyle = [System.Diagnostics.ProcessWindowStyle]::Hidden
  $null = [System.Diagnostics.Process]::Start($psi)
  $deadline = (Get-Date).AddSeconds(25)
  while ((Get-Date) -lt $deadline) {
    Start-Sleep -Milliseconds 400
    if (Test-Path -LiteralPath $runtimeFile) {
      try {
        $rt = Get-Content -LiteralPath $runtimeFile -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($rt.port -and (Test-HubRunning $rt.port)) { $ready = $true; break }
      } catch {}
    }
  }
  if (-not $ready) { exit 1 }
}

if (-not $NoWindow) {
  $rt = Get-Content -LiteralPath $runtimeFile -Raw -Encoding UTF8 | ConvertFrom-Json
  $uiProfile = Join-Path $dataDir 'ui-shell'
  $existingList = @(Get-CimInstance Win32_Process -Filter "Name='msedge.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($uiProfile) })
  foreach ($e in $existingList) {
    $gp = Get-Process -Id $e.ProcessId -ErrorAction SilentlyContinue
    if ($gp -and $gp.MainWindowHandle -ne 0) { try { $gp.CloseMainWindow() | Out-Null } catch {} }
  }
  Start-Sleep -Seconds 2
  $url = 'http://127.0.0.1:' + $rt.port + '/#t=' + $rt.token
  $edge = 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'
  if (-not (Test-Path -LiteralPath $edge)) { $edge = 'C:\Program Files\Microsoft\Edge\Application\msedge.exe' }
  Add-Type -AssemblyName System.Windows.Forms
  $area = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
  $winW = [Math]::Min(1260, [Math]::Max(1000, $area.Width - 140))
  $winH = [Math]::Min(860, [Math]::Max(700, $area.Height - 80))
  $posX = [Math]::Max($area.X, [int]($area.X + ($area.Width - $winW) / 2))
  $posY = [Math]::Max($area.Y, [int]($area.Y + ($area.Height - $winH) / 2))

  $p = Start-Process -FilePath $edge -ArgumentList @("--user-data-dir=$uiProfile", "--app=$url", '--no-first-run', '--no-default-browser-check', "--window-size=$winW,$winH", "--window-position=$posX,$posY") -PassThru
  Start-Sleep -Seconds 2
  # Move the app window to a clean centered size
  Add-Type @"
using System;
using System.Runtime.InteropServices;
public class HubWin {
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
}
"@
  $proc = Get-Process -Id $p.Id -ErrorAction SilentlyContinue
  $hwnd = if ($proc) { $proc.MainWindowHandle } else { 0 }
  if ($hwnd -and $hwnd -ne 0) { [HubWin]::SetWindowPos($hwnd, [IntPtr]::Zero, $posX, $posY, $winW, $winH, 0x0040) | Out-Null }
}
