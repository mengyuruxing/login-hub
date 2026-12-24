const path = require('node:path');
const { dataDir } = require('./paths');

function normCmd(s) {
  return String(s || '').toLowerCase().replace(/\//g, '\\');
}

const protectedMarkers = [
  normCmd(path.join(dataDir, 'ui-shell')),
  normCmd(dataDir.endsWith(path.sep) ? dataDir : dataDir + path.sep),
].filter(Boolean);

function isProtectedCommandLine(cmd) {
  const c = normCmd(cmd);
  if (!c) return false;
  if (c.includes('--app=http://127.0.0.1:') || c.includes('--app=http://localhost:')) return true;
  if (c.includes('--user-data-dir') && c.includes('\\ui-shell')) return true;
  if (c.includes('src\\server\\index.js')) return true;
  return protectedMarkers.some(m => c.includes(m));
}

const PROTECTED_PS_FILTER = `
$cmdLower = ([string]$pr.CommandLine).ToLower().Replace('/', '\\')
$skip = ($cmdLower.Contains('--app=http://127.0.0.1:') -or $cmdLower.Contains('--app=http://localhost:') -or ($cmdLower.Contains('--user-data-dir') -and $cmdLower.Contains('\\ui-shell')) -or $cmdLower.Contains('src\\server\\index.js'))
if (-not $skip) {
  foreach ($m in $markers) { if ($m -and $cmdLower.Contains($m)) { $skip = $true; break } }
}
`;

function filterUnprotected(rows, markers = protectedMarkers) {
  const ms = markers.map(normCmd).filter(Boolean);
  return (rows || []).filter(r => {
    const c = normCmd(r && r.CommandLine);
    if (c.includes('--app=http://127.0.0.1:') || c.includes('--app=http://localhost:')) return false;
    if (c.includes('--user-data-dir') && c.includes('\\ui-shell')) return false;
    if (c.includes('src\\server\\index.js')) return false;
    return !ms.some(m => c.includes(m));
  });
}

module.exports = { protectedMarkers, isProtectedCommandLine, filterUnprotected, PROTECTED_PS_FILTER };
