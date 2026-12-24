const fs = require('node:fs');
const path = require('node:path');
const { runPowerShell } = require('./ps');
const { shortHash } = require('./paths');

const APP_NAME_MAP = {
  'com.qodercn.app.stable': { name: 'Qoder CN', keyword: 'qoder', exeHints: ['C:\\Qoder CN\\Qoder CN.exe', 'D:\\Qoder CN\\Qoder CN.exe', 'E:\\Qoder CN\\Qoder CN.exe'] },
  'zcode': { name: 'ZCode', keyword: 'zcode' },
  'kimi-code-app': { name: 'Kimi Code', keyword: 'kimi' },
  'kimi-desktop': { name: 'Kimi 桌面版', keyword: 'kimi' },
  'minimax': { name: 'MiniMax Code', keyword: 'minimax' },
  'codebuddy cn': { name: 'CodeBuddy CN', keyword: 'codebuddy', friendlyAliases: ['CodeBuddy', 'WorkBuddy'] },
  'trae cn': { name: 'Trae CN', keyword: 'trae' },
  'ai.opencode.desktop': { name: 'OpenCode', keyword: 'opencode' },
  'qoderwork cn': { name: 'QoderWork', keyword: 'qoderwork' },
  '@deepseek-ai': { name: 'DeepSeek Harness', keyword: 'deepseek', allowRootSession: true },
};

const NON_BROWSER_PART = /mcp-app%3a|telemetry|rewards|miniapp|coding-plan|^main$|^session$|^win-main$|plume-login|qqnt_|devtools|login-hub/i;
const NON_AI_FOLDER = new Set(['lx-music-desktop', 'qq', 'wechat', 'tencent', 'microsoft teams', 'slack']);

function safeDirs(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => path.join(dir, d.name));
  } catch {
    return [];
  }
}

function findLocalStateDirs(appDir) {
  const found = [];
  const pushIf = d => {
    const ls = path.join(d, 'Local State');
    try {
      if (fs.existsSync(ls)) {
        const obj = JSON.parse(fs.readFileSync(ls, 'utf8'));
        if (obj?.os_crypt?.encrypted_key) found.push({ dir: d, localStatePath: ls });
      }
    } catch {}
  };
  pushIf(appDir);
  for (const sub of safeDirs(appDir)) {
    pushIf(sub);
    for (const sub2 of safeDirs(sub)) pushIf(sub2);
  }
  return found;
}

async function loadShortcutApps() {
  const script = `
$sh = New-Object -ComObject WScript.Shell
$dirs = @(
  [Environment]::GetFolderPath('StartMenu'),
  'C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs',
  [Environment]::GetFolderPath('Desktop')
)
$out = @()
foreach ($d in $dirs) {
  if ($d -and (Test-Path $d)) {
    Get-ChildItem $d -Recurse -Filter '*.lnk' -ErrorAction SilentlyContinue | ForEach-Object {
      try {
        $s = $sh.CreateShortcut($_.FullName)
        if ($s.TargetPath -and $s.TargetPath -like '*.exe') {
          $out += [PSCustomObject]@{ name = $_.BaseName; target = $s.TargetPath; args = $s.Arguments }
        }
      } catch {}
    }
  }
}
if ($out.Count -eq 0) { '[]' } else { ConvertTo-Json $out -Compress }
`;
  try {
    const txt = await runPowerShell(script, { timeoutMs: 20000 });
    const arr = JSON.parse(txt || '[]');
    return Array.isArray(arr) ? arr : [arr];
  } catch {
    return [];
  }
}

function matchExeForApp(appFolderName, friendlyName, shortcuts) {
  const meta = APP_NAME_MAP[appFolderName.toLowerCase()] || {};
  for (const hint of (meta.exeHints || [])) if (fs.existsSync(hint)) return hint;
  const candidates = [];
  for (const s of shortcuts) {
    const label = `${s.name}`.toLowerCase();
    const targetBase = path.basename(s.target || '').toLowerCase();
    if (!fs.existsSync(s.target)) continue;
    if (/unins|卸载|^uninstall/.test(targetBase) || targetBase.endsWith('launcher.exe')) continue;
    const scoreStr = label + ' ' + targetBase;
    let score = 0;
    if (meta.keyword && scoreStr.includes(meta.keyword.toLowerCase())) score += 10;
    if (friendlyName && scoreStr.includes(friendlyName.toLowerCase())) score += 8;
    if (meta.friendlyAliases) for (const al of meta.friendlyAliases) if (scoreStr.includes(al.toLowerCase())) score += 9;
    if (label === friendlyName.toLowerCase()) score += 10;
    if (label.includes(appFolderName.toLowerCase().slice(0, 6)) && appFolderName.length >= 4) score += 4;
    if (score > 0) candidates.push({ score, target: s.target });
  }
  if (!candidates.length && meta.keyword) {
    for (const s of shortcuts) {
      if (!fs.existsSync(s.target)) continue;
      if (`${s.name} ${path.basename(s.target)}`.toLowerCase().includes(meta.keyword.toLowerCase()) && !/unins|launcher\.exe/i.test(s.target)) {
        candidates.push({ score: 3, target: s.target });
      }
    }
  }
  if (!candidates.length) return null;
  candidates.sort((a, b) => b.score - a.score);
  return candidates[0].target;
}

function defaultIgnoredPartition(part, folder) {
  return NON_AI_FOLDER.has(String(folder || '').toLowerCase()) || NON_BROWSER_PART.test(part) || part.startsWith('qoder-mcp-app');
}

async function scanTargets(state) {
  const shortcuts = await loadShortcutApps();
  const prevTargets = state.data.targets || {};
  const candidates = new Map();
  const roots = [process.env.APPDATA].filter(Boolean);
  const packagesRoot = path.join(process.env.LOCALAPPDATA || '', 'Packages');
  for (const pkg of safeDirs(packagesRoot)) {
    const roaming = path.join(pkg, 'LocalCache', 'Roaming');
    if (fs.existsSync(roaming)) roots.push(roaming);
  }

  const appDirs = [];
  for (const root of roots) appDirs.push(...safeDirs(root));
  for (const extra of (state.data.settings?.extraScanRoots || [])) {
    if (!extra || !fs.existsSync(extra)) continue;
    appDirs.push(...safeDirs(extra));
    if (fs.existsSync(path.join(extra, 'Local State'))) appDirs.push(extra);
  }

  for (const appDir of appDirs) {
    const folder = path.basename(appDir);
    if (folder.toLowerCase().includes('login-hub')) continue;

    for (const lsInfo of findLocalStateDirs(appDir)) {
      const entries = [];
      for (const partDir of safeDirs(path.join(lsInfo.dir, 'Partitions'))) {
        const ck = path.join(partDir, 'Network', 'Cookies');
        if (fs.existsSync(ck)) entries.push({ partName: path.basename(partDir), cookieDb: ck, isRootSession: false });
      }
      const meta = APP_NAME_MAP[folder.toLowerCase()] || {};
      const rootCk = path.join(lsInfo.dir, 'Network', 'Cookies');
      if (meta.allowRootSession && fs.existsSync(rootCk) && lsInfo.dir !== appDir) {
        entries.push({ partName: path.basename(lsInfo.dir), cookieDb: rootCk, isRootSession: true });
      }

      for (const item of entries) {
        const { partName, cookieDb, isRootSession } = item;
        const id = 't_' + shortHash(cookieDb.toLowerCase());
        const subName = path.basename(lsInfo.dir);
        let baseName = meta.name || folder;
        if (subName !== folder && !/^(session|userdata|user data)$/i.test(subName)) baseName += `（${subName}）`;

        let name = baseName;
        if (!isRootSession && partName && partName !== 'default' && partName !== 'main') {
          if (/browser/i.test(partName)) name = `${baseName} · 内置浏览器`;
          else if (/crawler/i.test(partName)) name = `${baseName} · 网页会话`;
          else if (/webview/i.test(partName)) name = `${baseName} · 网页视图`;
        }

        const exePath = candidates.get(id)?.exePath || matchExeForApp(folder, meta.name || folder, shortcuts);
        const iconSource = (meta.exeHints || []).find(p => fs.existsSync(p)) || exePath;
        const hasExe = Boolean(exePath && fs.existsSync(exePath) && !/unins/i.test(exePath));

        candidates.set(id, {
          id, name, folderName: folder,
          rootDir: lsInfo.dir, appDir, userDataDir: lsInfo.dir,
          localStatePath: lsInfo.localStatePath,
          cookieDb,
          partition: isRootSession ? '' : partName,
          isRootSession, exePath, iconSource, hasExe,
          defaultIgnored: defaultIgnoredPartition(partName, folder) || !hasExe,
          custom: false,
        });
      }
    }
  }

  for (const ct of state.data.customTargets || []) {
    candidates.set(ct.id, {
      ...ct,
      custom: true,
      defaultIgnored: false,
      hasExe: Boolean(ct.exePath && fs.existsSync(ct.exePath)),
      iconSource: ct.exePath,
    });
  }

  const visibleCountByFolder = {};
  for (const t of candidates.values()) {
    if (!t.defaultIgnored) visibleCountByFolder[t.folderName] = (visibleCountByFolder[t.folderName] || 0) + 1;
  }

  const nextTargets = {};
  for (const t of candidates.values()) {
    const saved = prevTargets[t.id] || {};
    let cleanName = t.name;
    if (visibleCountByFolder[t.folderName] === 1) {
      cleanName = APP_NAME_MAP[t.folderName.toLowerCase()]?.name || t.folderName;
    }
    nextTargets[t.id] = {
      ...t,
      name: saved.customName && saved.name ? saved.name : cleanName,
      customName: Boolean(saved.customName),
      exePath: saved.exePath !== undefined && saved.exePath !== '' ? saved.exePath : t.exePath,
      launchArgs: saved.launchArgs || t.launchArgs || [],
      debugPort: saved.debugPort || null,
      ignored: saved.ignoredExplicit ? saved.ignored : t.defaultIgnored,
      ignoredExplicit: Boolean(saved.ignoredExplicit),
    };
  }
  state.data.targets = nextTargets;

  await state.saveConfig();
  return Object.values(nextTargets);
}

module.exports = { scanTargets, findLocalStateDirs };
