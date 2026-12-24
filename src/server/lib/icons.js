const fs = require('node:fs');
const path = require('node:path');
const { runPowerShell } = require('./ps');

function psQuote(s) {
  return `'${String(s).replace(/'/g, "''")}'`;
}

async function extractIconsBatch(pairs) {
  const needed = pairs.filter(p => p.src && p.out && fs.existsSync(p.src) && !fs.existsSync(p.out));
  if (!needed.length) return;
  const listJson = JSON.stringify(needed.map(p => ({ src: p.src, out: p.out })));
  const b64 = Buffer.from(listJson, 'utf8').toString('base64');
  const script = `
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms
$jsonBytes = [Convert]::FromBase64String('${b64}')
$items = [Text.Encoding]::UTF8.GetString($jsonBytes) | ConvertFrom-Json
foreach ($it in $items) {
  try {
    $src = [string]$it.src
    $out = [string]$it.out
    $dir = Split-Path -Parent $out
    if ($dir -and -not (Test-Path $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
    $icon = $null
    if ($src.ToLower().EndsWith('.ico')) {
      $icon = New-Object System.Drawing.Icon($src)
    } else {
      $icon = [System.Drawing.Icon]::ExtractAssociatedIcon($src)
    }
    if ($icon -ne $null) {
      $bmp = New-Object System.Drawing.Bitmap 64, 64
      $g = [System.Drawing.Graphics]::FromImage($bmp)
      $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
      $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
      $g.DrawImage($icon.ToBitmap(), 0, 0, 64, 64)
      $bmp.Save($out, [System.Drawing.Imaging.ImageFormat]::Png)
      $g.Dispose(); $bmp.Dispose(); $icon.Dispose()
    }
  } catch {}
}
`;
  await runPowerShell(script, { timeoutMs: 25000 }).catch(() => {});
}

function iconFileFor(iconsDir, id) {
  return path.join(iconsDir, `${id}.png`);
}

module.exports = { extractIconsBatch, iconFileFor };
