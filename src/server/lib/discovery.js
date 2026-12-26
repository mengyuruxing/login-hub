const fs = require('node:fs');
const path = require('node:path');
const { runPowerShell } = require('./ps');
const { shortHash } = require('./paths');

const APP_NAME_MAP = {
  'com.qodercn.app.stable': { name: 'Qoder CN', keywords: ['qoder'], exeHints: ['C:\\Qoder CN\\Qoder CN.exe', 'D:\\Qoder CN\\Qoder CN.exe', 'E:\\Qoder CN\\Qoder CN.exe'] },
  'qoder': { name: 'Qoder', keywords: ['qoder'] },
  'zcode': { name: 'ZCode', keywords: ['zcode', 'z code'], friendlyAliases: ['ZCode', 'Z Code'] },
  'dev.zcode.app': { name: 'ZCode', keywords: ['zcode', 'z code'], friendlyAliases: ['ZCode', 'Z Code'] },
  'kimi-code-app': { name: 'Kimi Code', keywords: ['kimi'], friendlyAliases: ['Kimi Code'] },
  'kimi-desktop': { name: 'Kimi 桌面版', keywords: ['kimi', 'moonshot'], friendlyAliases: ['Kimi'] },
  'kimi': { name: 'Kimi', keywords: ['kimi', 'moonshot'], friendlyAliases: ['Kimi'] },
  'minimax': { name: 'MiniMax Code', keywords: ['minimax'], friendlyAliases: ['MiniMax'] },
  'minimax code': { name: 'MiniMax Code', keywords: ['minimax'], friendlyAliases: ['MiniMax'] },
  'codebuddy cn': { name: 'WorkBuddy', keywords: ['workbuddy', 'codebuddy'], friendlyAliases: ['WorkBuddy', 'CodeBuddy', 'CodeBuddy CN'] },
  'codebuddy': { name: 'WorkBuddy', keywords: ['workbuddy', 'codebuddy'], friendlyAliases: ['WorkBuddy', 'CodeBuddy'] },
  'workbuddy': { name: 'WorkBuddy', keywords: ['workbuddy', 'codebuddy'], friendlyAliases: ['WorkBuddy', 'CodeBuddy'] },
  'trae cn': { name: 'Trae CN', keywords: ['trae'], friendlyAliases: ['Trae'] },
  'trae': { name: 'Trae', keywords: ['trae'] },
  'ai.opencode.desktop': { name: 'OpenCode', keywords: ['opencode'] },
  'co.anomaly.opencode': {
    name: 'OpenCode', keywords: ['opencode'],
    // 独立 CEF 引擎（opencode-browser-engine.exe）由宿主通过 IPC socket 拉起，不适合外部带端口强启
    offlinePreferred: true, processMatchMode: 'userDataOnly', tagHint: '独立浏览器',
  },
  'qoderwork cn': { name: 'QoderWork', keywords: ['qoderwork', 'qoder'], friendlyAliases: ['QoderWork'] },
  'qoderwork': { name: 'QoderWork', keywords: ['qoderwork', 'qoder'], friendlyAliases: ['QoderWork'] },
  '@deepseek-ai': { name: 'DeepSeek Harness', keywords: ['deepseek'], friendlyAliases: ['DeepSeek'] },
  'deepseekharness': { name: 'DeepSeek Harness', keywords: ['deepseek'], friendlyAliases: ['DeepSeek'] },
  'dsh-agent-browser': { name: 'DeepSeek Harness 浏览器', keywords: ['deepseek', 'dsh'], offlinePreferred: true },
  'doubao': {
    name: '豆包', keywords: ['doubao', '豆包'], friendlyAliases: ['豆包', 'Doubao'],
    excludeKeywords: ['doubaowork', '豆包工作', 'doubao work'],
    exeHintsLocal: ['Doubao\\Application\\Doubao.exe', 'Doubao\\Application\\app\\Doubao.exe'],
  },
  '豆包': {
    name: '豆包', keywords: ['doubao', '豆包'], friendlyAliases: ['豆包', 'Doubao'],
    excludeKeywords: ['doubaowork', '豆包工作', 'doubao work'],
    exeHintsLocal: ['Doubao\\Application\\Doubao.exe', 'Doubao\\Application\\app\\Doubao.exe'],
  },
  'doubaowork': { name: '豆包工作', keywords: ['doubaowork', '豆包工作'], friendlyAliases: ['豆包工作', 'DoubaoWork'], excludeKeywords: [], exeHintsLocal: ['DoubaoWork\\Application\\DoubaoWork.exe', 'DoubaoWork\\Application\\app\\DoubaoWork.exe'] },
  'doubao work': { name: '豆包工作', keywords: ['doubaowork', '豆包工作'], friendlyAliases: ['豆包工作', 'DoubaoWork'] },
  '豆包工作': { name: '豆包工作', keywords: ['doubaowork', '豆包工作'], friendlyAliases: ['豆包工作', 'DoubaoWork'] },
  'codex': { name: 'OpenAI Codex', keywords: ['codex', 'chatgpt'], friendlyAliases: ['Codex'] },
  'chatgpt': { name: 'ChatGPT', keywords: ['chatgpt', 'openai'], friendlyAliases: ['ChatGPT'] },
  'claude': { name: 'Claude', keywords: ['claude'], friendlyAliases: ['Claude'] },
  'cursor': { name: 'Cursor', keywords: ['cursor'], friendlyAliases: ['Cursor'] },
  'windsurf': { name: 'Windsurf', keywords: ['windsurf'], friendlyAliases: ['Windsurf'] },
  'cherry studio': { name: 'Cherry Studio', keywords: ['cherry'], friendlyAliases: ['Cherry Studio'] },
  'chatbox': { name: 'Chatbox', keywords: ['chatbox'], friendlyAliases: ['Chatbox'] },
};

// 通用 AI 客户端 / AI 浏览器关键词（未在 APP_NAME_MAP 中精确列出的目录，命中这些也认为是 AI 内置浏览器）
const AI_FOLDER_RE = /doubao|豆包|zcode|z-code|codebuddy|workbuddy|opencode|qoder|trae|kimi|moonshot|minimax|deepseek|claude|anthropic|chatgpt|openai|codex|cursor|windsurf|codeium|copilot|qwen|通义|tongyi|文心|wenxin|ernie|hunyuan|混元|讯飞|iflytek|ollama|lmstudio|lm-studio|cherry|chatbox|lobechat|lobe-chat|nextchat|anythingllm|fastgpt|dify|coze|扣子|perplexity|poe\.|grok|gemini|cline|roo.?code|augment|tabnine|openhands|devin|manus|flowith|skywork|天工|agent-browser|browser-use|browseruse|chrome-mcp|playwright-mcp|dsh-agent|mcode|magpie|acp-ide|lingma|通义灵码|comate|文心快码|codegeex|insCode|ai-ide|aibot/i;

// 明确非 AI 桌面端/非本工具目标的文件夹，即使存在 Chromium 配置也默认忽略
const NON_AI_FOLDER = new Set([
  'lx-music-desktop', 'qq', 'qqex', 'wechat', 'weixin', 'tencent', 'microsoft teams', 'slack', 'teams',
  'plumedrive', 'plumedrive 云羽', 'plumedrive-desktop', '@plumedrive',
  'biubiu', 'windowsapphost', 'windowsoobeapphost',
]);

// 顶层遍历 Roaming / Local 时不进入的系统、普通浏览器、网盘或游戏平台目录（不影响手动/额外目录指定）
const SKIP_TOP_FOLDERS = new Set([
  ...NON_AI_FOLDER,
  'temp', 'tmp', 'programs', 'packages', 'microsoft', 'windows', 'windowsapps', 'microsoftedge', 'edgeupdate',
  'google', 'bravesoftware', 'vivaldi', 'vivaldi snapshot', 'opera software', 'mozilla', 'firefox',
  '360se6', '360chrome', '360chromex', '360safe', 'qqbrowser', 'sogouexplorer', '2345explorer', '2345pic',
  'quark', 'quarkclouddrive', 'the quark authors', 'the quarkclouddrive authors', 'ucbrowser', 'liebao',
  'steam', 'epic games', 'epicgames', 'epicgameslauncher', 'ubisoft', 'origin', 'ea games', 'ea',
  'nvidia', 'nvidia corporation', 'amd', 'intel', 'adobe', 'autodesk', 'jetbrains',
  'npm', 'npm-cache', 'node-gyp', 'pnpm', 'pnpm-cache', 'pnpm-state', 'yarn', 'pip', 'uv', 'cargo', 'go', 'nuget',
  'cache', 'caches', 'crashpad', 'd3dscache', 'fontconfig', 'dotnet', 'assembly', 'deployment', 'packagemanagement',
  'connecteddevicesplatform', 'comms', 'crashdumps', 'crashreportclient', 'sentry', 'unrealengine', 'epic',
  'asus_framework', 'asus', 'microstar', 'blender foundation', 'obs-studio', 'godot',
  'live2d', 'maxon', 'code', 'visual studio', 'visual studio setup', 'nikon', 'nikon nx studio',
]);

// 内部非通用网页浏览分区：默认折叠到“已忽略”，不删数据，用户可随时恢复
const NON_BROWSER_PART = /mcp-app%3a|telemetry|rewards|miniapp|plugin-sandbox|coding-plan|^main$|plume-login|qqnt_|devtools|login-hub|service-worker/i;
const NON_AI_PACKAGE = /microsoft|windows|system|defaultdomain/i;
const AI_PACKAGE_HINT = /doubao|bytedance|openai|chatgpt|claude|anthropic|moonshot|kimi|deepseek|qoder|trae|codebuddy|workbuddy|opencode|zcode|codex/i;
const SKIP_DESCEND_NAMES = /^(partitions|default|guest profile|network|cache|code cache|gpucache|node_modules|service worker|indexeddb|local storage|session storage|dawngraphitecache|dawnwebgpuCache|shadercache)$/i;

function normKey(p) {
  return String(p || '').toLowerCase().replace(/\//g, '\\').replace(/\\+$/, '');
}

function canonicalPath(p) {
  try { return normKey(fs.realpathSync(p)); } catch { return normKey(p); }
}

function safeDirs(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => path.join(dir, d.name));
  } catch {
    return [];
  }
}

function safeFileJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function findLocalStateDirs(appDir, maxDepth = 2) {
  const found = [];
  const seen = new Set();
  const pushIf = d => {
    const key = canonicalPath(d);
    if (seen.has(key)) return;
    const ls = path.join(d, 'Local State');
    try {
      if (!fs.existsSync(ls)) return;
      const obj = safeFileJson(ls) || {};
      seen.add(key);
      found.push({ dir: d, localStatePath: ls, hasEncryptedKey: Boolean(obj?.os_crypt?.encrypted_key) });
    } catch {}
  };
  const walk = (dir, depth) => {
    pushIf(dir);
    if (depth >= maxDepth) return;
    for (const sub of safeDirs(dir)) {
      const base = path.basename(sub);
      if (SKIP_DESCEND_NAMES.test(base) || /^profile /i.test(base)) continue;
      walk(sub, depth + 1);
    }
  };
  walk(appDir, 0);
  return found;
}

// 收集一个 Chromium user-data 根目录（含 Local State 的目录）下的所有可写 Cookie 会话：
// 1) Partitions/<分区>/Network/Cookies（Electron partition）
// 2) Default 或 Profile */Network/Cookies（标准 Chromium / CEF / WebView2 配置目录）
// 3) 根 Network/Cookies（Electron 默认 session）
function collectCookieDbEntries(lsDir) {
  const out = [];
  const seenDb = new Set();
  const push = item => {
    const key = canonicalPath(item.cookieDb);
    if (seenDb.has(key)) return;
    try { if (!fs.existsSync(item.cookieDb)) return; } catch { return; }
    seenDb.add(key);
    out.push(item);
  };

  const rootCk = path.join(lsDir, 'Network', 'Cookies');
  push({ partName: '', partitionLabel: '默认会话', cookieDb: rootCk, isRootSession: true, profileDir: '', profileName: '' });

  for (const partDir of safeDirs(path.join(lsDir, 'Partitions'))) {
    const partName = path.basename(partDir);
    push({
      partName,
      partitionLabel: partName,
      cookieDb: path.join(partDir, 'Network', 'Cookies'),
      isRootSession: false,
      profileDir: '',
      profileName: '',
    });
  }

  for (const profDir of safeDirs(lsDir)) {
    const profBase = path.basename(profDir);
    if (!/^(Default|Guest Profile|Profile .+)$/i.test(profBase)) continue;
    let profileName = '';
    const pref = safeFileJson(path.join(profDir, 'Preferences'));
    if (pref?.profile?.name) profileName = String(pref.profile.name);
    push({
      partName: profBase,
      partitionLabel: profBase === 'Default' ? 'Default（默认浏览器配置）' : profBase,
      cookieDb: path.join(profDir, 'Network', 'Cookies'),
      isRootSession: false,
      profileDir: profBase,
      profileName,
    });
  }
  return out;
}

function isSandboxProfile(entry) {
  return Boolean(entry.profileName && /sandbox/i.test(entry.profileName));
}

let shortcutCache = { at: 0, list: [] };
async function loadShortcutApps(force = false) {
  if (!force && Date.now() - shortcutCache.at < 60000 && shortcutCache.list.length) return shortcutCache.list;
  const script = `
$sh = New-Object -ComObject WScript.Shell
$dirs = @(
  [Environment]::GetFolderPath('StartMenu'),
  'C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs',
  [Environment]::GetFolderPath('Desktop'),
  'C:\\Users\\Public\\Desktop'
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
    const txt = await runPowerShell(script, { timeoutMs: 18000 });
    const arr = JSON.parse(txt || '[]');
    const list = Array.isArray(arr) ? arr : [arr];
    shortcutCache = { at: Date.now(), list };
    return list;
  } catch {
    return shortcutCache.list || [];
  }
}

function matchExeForApp(appFolderName, friendlyName, shortcuts, localAppData = process.env.LOCALAPPDATA || '', appData = process.env.APPDATA || '', extraMeta = null) {
  const folderLower = String(appFolderName || '').toLowerCase();
  const meta = extraMeta || APP_NAME_MAP[folderLower] || {};
  for (const hint of (meta.exeHints || [])) if (fs.existsSync(hint)) return hint;
  for (const rel of (meta.exeHintsLocal || [])) {
    for (const base of [localAppData, appData].filter(Boolean)) {
      const p = path.join(base, rel);
      if (fs.existsSync(p)) return p;
    }
  }

  const keywords = (meta.keywords || (meta.keyword ? [meta.keyword] : [])).map(k => k.toLowerCase()).filter(Boolean);
  if (!keywords.length && appFolderName && folderLower.length >= 3) keywords.push(folderLower);
  const excludeKeywords = (meta.excludeKeywords || []).map(k => k.toLowerCase()).filter(Boolean);
  const aliases = [meta.name, friendlyName, ...(meta.friendlyAliases || [])].filter(Boolean).map(a => String(a).toLowerCase());
  const candidates = [];

  for (const s of shortcuts || []) {
    if (!s || !s.target || !fs.existsSync(s.target)) continue;
    const label = String(s.name || '').toLowerCase();
    const targetBase = path.basename(s.target || '').toLowerCase();
    if (/unins|卸载|^uninstall|^update\.exe$|\.updater/.test(targetBase) || /uninstall|卸载/.test(label)) continue;
    const scoreStr = label + ' ' + targetBase;
    if (excludeKeywords.some(k => scoreStr.includes(k))) continue;
    let score = 0;
    for (const k of keywords) {
      if (label.includes(k)) score += 16;
      else if (scoreStr.includes(k)) score += 10;
    }
    for (const al of aliases) {
      if (al && label === al) score += 14;
      else if (al && label.includes(al)) score += 8;
      else if (al && scoreStr.includes(al)) score += 4;
    }
    if (folderLower.length >= 4 && label.includes(folderLower.slice(0, Math.min(6, folderLower.length)))) score += 4;
    if (/launcher\.exe$/.test(targetBase)) score -= 4;
    if (score > 0) candidates.push({ score, target: s.target });
  }
  if (!candidates.length) return null;
  candidates.sort((a, b) => b.score - a.score);
  return candidates[0].target;
}

function isLikelyAiFolder(effectiveFolder, lsDir, effMeta, forcedVisible) {
  if (forcedVisible) return true;
  if (NON_AI_FOLDER.has(String(effectiveFolder || '').toLowerCase())) return false;
  if (effMeta && effMeta.name) return true;
  if (AI_FOLDER_RE.test(effectiveFolder || '')) return true;
  if (AI_FOLDER_RE.test(path.basename(path.dirname(lsDir || '')) || '')) return true;
  return false;
}

function defaultIgnoredEntry(entry, folder, { isAiFolder = true, forcedVisible = false } = {}) {
  const part = entry.partName || '';
  if (NON_AI_FOLDER.has(String(folder || '').toLowerCase())) return true;
  if (isSandboxProfile(entry)) return true;
  if (!entry.profileDir && part && NON_BROWSER_PART.test(part)) return true;
  if (part.startsWith('qoder-mcp-app')) return true;
  if (!isAiFolder && !forcedVisible) return true;
  return false;
}

function partitionDisplayName(appLabel, entry, meta = {}) {
  if (entry.isRootSession) return `${appLabel} · 默认会话`;
  if (entry.profileDir) {
    if (entry.profileDir.toLowerCase() === 'default') {
      return meta.tagHint ? `${appLabel} · ${meta.tagHint}` : `${appLabel} · 内置浏览器`;
    }
    const cleanProf = (entry.profileName && !/^[a-z]+\s+profile$/i.test(entry.profileName)) ? entry.profileName : entry.profileDir;
    return `${appLabel}（${cleanProf}）`;
  }
  const partName = entry.partName || '';
  if (/browser/i.test(partName)) return `${appLabel} · 内置浏览器`;
  if (/webview|genie/i.test(partName)) return `${appLabel} · 网页视图`;
  if (/crawler/i.test(partName)) return `${appLabel} · 网页会话`;
  return `${appLabel}（${partName}）`;
}

// 从运行中进程命令行提取自定义 --user-data-dir / --root-cache-path（便携版、绿色版、AI 独立拉起的浏览器配置）
function extractUserDataDirsFromProcesses(procs) {
  const hints = new Map();
  for (const p of procs || []) {
    const cmd = String(p?.CommandLine || '');
    if (!cmd || /login-hub|ui-shell|capture-profile/i.test(cmd)) continue;
    const rx = /--(?:user-data-dir|root-cache-path)(?:=|\s+)"([^"]+)"|--(?:user-data-dir|--root-cache-path)(?:=|\s+)([^"\s]+)/gi;
    let m;
    while ((m = rx.exec(cmd))) {
      const dir = (m[1] || m[2] || '').trim();
      if (!dir || dir.length < 4 || !/^[a-zA-Z]:[\\/]/.test(dir)) continue;
      const norm = normKey(dir);
      if (/(^|\\)(ui-shell|capture-profile)(\\|$)/i.test(dir)) continue;
      if (/\\(google\\chrome|microsoft\\edge|bravesoftware|mozilla\\firefox|360se6|qqbrowser)\\/i.test(norm)) continue;
      const isMainProcess = !/--type=/.test(cmd);
      const prev = hints.get(norm);
      if (!prev || (isMainProcess && !prev.isMainProcess)) {
        hints.set(norm, { dir, exePath: p.ExecutablePath || '', isMainProcess });
      }
    }
  }
  return hints;
}

function collectAppDirsToScan({ appData, localAppData, packagesRoot, extraScanRoots, processHints }) {
  const appDirs = [];
  const forcedAppDirs = new Set();
  const seen = new Set();
  const pushAppDir = (d, forced = false) => {
    const key = normKey(d);
    if (forced) forcedAppDirs.add(key);
    if (seen.has(key)) return;
    try { if (!fs.existsSync(d) || !fs.statSync(d).isDirectory()) return; } catch { return; }
    seen.add(key);
    appDirs.push(d);
  };

  for (const root of [appData, localAppData].filter(Boolean)) {
    for (const d of safeDirs(root)) {
      const name = path.basename(d).toLowerCase();
      if (name.includes('login-hub') || SKIP_TOP_FOLDERS.has(name)) continue;
      pushAppDir(d, false);
    }
  }

  // 应用商店（MSIX/UWP）打包的 AI：数据在 LocalCache\Roaming、LocalCache\Local 或 LocalState 下
  if (packagesRoot) {
    for (const pkg of safeDirs(packagesRoot)) {
      const pkgName = path.basename(pkg);
      if (!AI_PACKAGE_HINT.test(pkgName) || NON_AI_PACKAGE.test(pkgName)) continue;
      for (const cand of [
        path.join(pkg, 'LocalCache', 'Roaming'),
        path.join(pkg, 'LocalCache', 'Local'),
        path.join(pkg, 'LocalState'),
      ]) {
        if (!fs.existsSync(cand)) continue;
        if (path.basename(cand) === 'LocalState' && fs.existsSync(path.join(cand, 'Local State'))) {
          pushAppDir(pkg, true);
        } else {
          pushAppDir(cand, true);
          for (const sub of safeDirs(cand)) pushAppDir(sub, true);
        }
      }
    }
  }

  for (const extra of extraScanRoots || []) {
    if (!extra || !fs.existsSync(extra)) continue;
    pushAppDir(extra, true);
    for (const sub of safeDirs(extra)) pushAppDir(sub, true);
  }

  for (const hint of (processHints || new Map()).values()) {
    const dir = hint.dir;
    if (!fs.existsSync(dir)) continue;
    const base = path.basename(dir).toLowerCase();
    const parent = path.basename(path.dirname(dir));
    const appDir = /^(user data|ebwebview|profile|userdata|session)$/.test(base) && parent ? path.dirname(dir) : dir;
    pushAppDir(appDir, true);
    pushAppDir(dir, true);
  }
  return { appDirs, forcedAppDirs };
}

async function scanTargets(state, opts = {}) {
  const env = opts.env || process.env;
  const appData = opts.appData !== undefined ? opts.appData : env.APPDATA;
  const localAppData = opts.localAppData !== undefined ? opts.localAppData : env.LOCALAPPDATA;
  const packagesRoot = opts.packagesRoot !== undefined ? opts.packagesRoot : (localAppData ? path.join(localAppData, 'Packages') : null);
  const shortcuts = opts.shortcuts !== undefined ? opts.shortcuts : await loadShortcutApps(Boolean(opts.forceShortcutReload));

  let processHints = opts.processHints;
  if (!processHints) {
    processHints = new Map();
    if (!opts.skipProcessRoots) {
      try {
        const processCtl = require('./processCtl');
        const procs = opts.procs || await processCtl.listProcesses(false);
        processHints = extractUserDataDirsFromProcesses(procs);
      } catch {}
    }
  }

  const prevTargets = state.data.targets || {};
  const candidates = new Map();
  const physicalOwner = new Map();
  const extraScanList = opts.extraScanRoots || state.data.settings?.extraScanRoots || [];
  const { appDirs, forcedAppDirs } = collectAppDirsToScan({
    appData,
    localAppData,
    packagesRoot,
    extraScanRoots: extraScanList,
    processHints,
  });

  const extraNorm = new Set(extraScanList.map(normKey));

  for (const appDir of appDirs) {
    const folder = path.basename(appDir);
    if (folder.toLowerCase().includes('login-hub')) continue;
    const meta = APP_NAME_MAP[folder.toLowerCase()] || {};

    for (const lsInfo of findLocalStateDirs(appDir, 2)) {
      const lsBase = path.basename(lsInfo.dir).toLowerCase();
      const isContainerSubdir = /^(user data|session|ebwebview|userdata)$/.test(lsBase);
      const effectiveAppDir = isContainerSubdir ? path.dirname(lsInfo.dir) : appDir;
      const effectiveFolder = isContainerSubdir && path.basename(effectiveAppDir).toLowerCase() !== folder.toLowerCase()
        ? path.basename(effectiveAppDir)
        : folder;
      const effMeta = APP_NAME_MAP[effectiveFolder.toLowerCase()] || (APP_NAME_MAP[folder.toLowerCase()] || meta);

      // ZCode 特例：Local State 在 ZCode\session，但进程 --user-data-dir 与 exe 属于上一级 ZCode（effectiveAppDir 已处理）
      const forcedByRoot = forcedAppDirs.has(normKey(appDir))
        || extraNorm.has(normKey(appDir))
        || extraNorm.has(normKey(lsInfo.dir))
        || extraNorm.has(normKey(effectiveAppDir));

      const isAi = isLikelyAiFolder(effectiveFolder, lsInfo.dir, effMeta, forcedByRoot);
      const entries = collectCookieDbEntries(lsInfo.dir);

      for (const entry of entries) {
        const { partName, cookieDb, isRootSession } = entry;
        const id = 't_' + shortHash(cookieDb.toLowerCase());
        const physKey = canonicalPath(cookieDb);

        // 若同一个物理 Cookie 库从多条路径扫到（如 UWP 重定向或 junction），优先保留已知 AI 名/非 Packages 路径
        if (physicalOwner.has(physKey)) {
          const prev = physicalOwner.get(physKey);
          const prevScore = (APP_NAME_MAP[prev.folderName.toLowerCase()] ? 2 : 0) + (!/[\\/]Packages[\\/]/i.test(prev.cookieDb) ? 2 : 0) + (prev.forcedVisible ? 1 : 0);
          const curScore = (effMeta.name ? 2 : 0) + (!/[\\/]Packages[\\/]/i.test(cookieDb) ? 2 : 0) + (forcedByRoot ? 1 : 0);
          if (prevScore >= curScore) continue;
          candidates.delete(prev.id);
        }

        const subName = path.basename(lsInfo.dir);
        const baseAppName = effMeta.name || meta.name || effectiveFolder;
        let baseName = baseAppName;
        if (!entry.profileDir && subName !== folder && !/^(session|userdata|user data|ebwebview)$/i.test(subName) && !/^browser-profile/i.test(subName)) {
          baseName = `${baseAppName}（${subName}）`;
        }

        const name = partitionDisplayName(baseName, entry, effMeta);
        const exePath = matchExeForApp(effectiveFolder, effMeta.name || baseAppName, shortcuts, localAppData, appData, effMeta)
          || processHints.get(normKey(lsInfo.dir))?.exePath
          || processHints.get(normKey(effectiveAppDir))?.exePath
          || '';
        const iconSource = (effMeta.exeHints || []).find(p => fs.existsSync(p))
          || (effMeta.exeHintsLocal || []).map(r => localAppData ? path.join(localAppData, r) : '').find(p => p && fs.existsSync(p))
          || exePath;
        const hasExe = Boolean(exePath && fs.existsSync(exePath) && !/unins/i.test(exePath));

        const defaultIgnored = defaultIgnoredEntry(entry, effectiveFolder, { isAiFolder: isAi, forcedVisible: forcedByRoot });
        const item = {
          id,
          name,
          folderName: effectiveFolder,
          rootDir: lsInfo.dir,
          appDir: effectiveAppDir,
          userDataDir: lsInfo.dir,
          localStatePath: lsInfo.localStatePath,
          cookieDb,
          partition: isRootSession ? '' : partName,
          isRootSession,
          profileDir: entry.profileDir || '',
          exePath,
          iconSource,
          hasExe,
          offlinePreferred: Boolean(effMeta.offlinePreferred),
          processMatchMode: effMeta.processMatchMode || undefined,
          defaultIgnored,
          forcedVisible: forcedByRoot,
          custom: false,
        };
        candidates.set(id, item);
        physicalOwner.set(physKey, item);
      }
    }
  }

  for (const ct of state.data.customTargets || []) {
    candidates.set(ct.id, {
      ...ct,
      custom: true,
      defaultIgnored: Boolean(ct.ignored),
      hasExe: Boolean(ct.exePath && fs.existsSync(ct.exePath)),
      iconSource: ct.exePath,
    });
  }

  // 同名可见目标自动补区分后缀，避免两行名字一模一样
  const visibleByName = new Map();
  for (const t of candidates.values()) {
    if (t.defaultIgnored) continue;
    if (!visibleByName.has(t.name)) visibleByName.set(t.name, []);
    visibleByName.get(t.name).push(t);
  }
  for (const group of visibleByName.values()) {
    if (group.length < 2) continue;
    const used = new Set();
    for (const t of group) {
      const suffix = (t.profileDir === 'Default' ? path.basename(path.dirname(t.rootDir)) || path.basename(t.rootDir) : (t.partition || t.profileDir || path.basename(t.rootDir)));
      let nextName = `${t.name}（${suffix}）`;
      if (used.has(nextName)) nextName = `${t.name}（${suffix}-${t.id.slice(-4)}）`;
      used.add(nextName);
      t.name = nextName;
    }
  }

  const nextTargets = {};
  for (const t of candidates.values()) {
    const saved = prevTargets[t.id] || {};
    const merged = {
      ...t,
      name: saved.customName && saved.name ? saved.name : t.name,
      customName: Boolean(saved.customName),
      exePath: saved.exePath !== undefined && saved.exePath !== '' ? saved.exePath : t.exePath,
      launchArgs: saved.launchArgs || t.launchArgs || [],
      debugPort: t.offlinePreferred ? null : (saved.debugPort || null),
      ignored: saved.ignoredExplicit ? saved.ignored : t.defaultIgnored,
      ignoredExplicit: Boolean(saved.ignoredExplicit),
    };
    nextTargets[t.id] = merged;
  }
  state.data.targets = nextTargets;

  await state.saveConfig();
  return Object.values(nextTargets);
}

// 供手动添加目录接口复用：给定用户输入目录（应用目录、userData 目录、Default/Profile 目录，或直接 Cookies 文件），找出可添加的 Cookie 数据库
function resolveManualTargetEntries(inputDir, { appData = process.env.APPDATA, localAppData = process.env.LOCALAPPDATA, shortcuts = [] } = {}) {
  let input = String(inputDir || '').trim().replace(/^"|"$/g, '');
  if (!input) throw new Error('请填写 AI 的数据目录路径');
  let root;
  try { root = path.resolve(input); } catch { throw new Error('目录路径格式不正确'); }
  if (fs.existsSync(root) && fs.statSync(root).isFile() && path.basename(root).toLowerCase() === 'cookies') {
    root = path.dirname(path.dirname(root));
  }
  if (!root || !fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    throw new Error('目录不存在，请填写 AI 的数据目录（例如 ...\\AppData\\Local\\某AI\\User Data 或 ...\\AppData\\Roaming\\某AI）');
  }
  if (/\\network$/i.test(root) && fs.existsSync(path.join(root, 'Cookies'))) {
    root = path.dirname(path.dirname(root));
  }

  let lsDirs = [];
  let probe = root;
  for (let i = 0; i < 4; i++) {
    if (fs.existsSync(path.join(probe, 'Local State'))) {
      lsDirs = [{ dir: probe, localStatePath: path.join(probe, 'Local State') }];
      break;
    }
    const parent = path.dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }
  if (!lsDirs.length) lsDirs = findLocalStateDirs(root, 3).map(x => ({ dir: x.dir, localStatePath: x.localStatePath }));

  // 兼容少数极简绿色软件：目录本身就有 Default\Network\Cookies 或 Network\Cookies，但还没生成 Local State（明文存储）
  if (!lsDirs.length) {
    const fallbackEntries = collectCookieDbEntries(root);
    if (fallbackEntries.length) lsDirs = [{ dir: root, localStatePath: fs.existsSync(path.join(root, 'Local State')) ? path.join(root, 'Local State') : '' }];
  }
  if (!lsDirs.length) {
    throw new Error('该目录及其附近未找到 Local State 或 Cookies 数据库，请确认选择 AI 的 Chromium 数据目录');
  }

  const found = [];
  for (const ls of lsDirs) {
    const entries = collectCookieDbEntries(ls.dir);
    const lsBase = path.basename(ls.dir).toLowerCase();
    const folder = /^(user data|session|ebwebview|userdata)$/.test(lsBase) ? path.basename(path.dirname(ls.dir)) : path.basename(ls.dir);
    const effectiveAppDir = /^(user data|session|ebwebview|userdata)$/.test(lsBase) ? path.dirname(ls.dir) : ls.dir;
    const effMeta = APP_NAME_MAP[folder.toLowerCase()] || APP_NAME_MAP[path.basename(root).toLowerCase()] || {};
    const appLabel = effMeta.name || folder || path.basename(root);
    const exePath = matchExeForApp(folder, appLabel, shortcuts, localAppData, appData, effMeta) || '';
    for (const entry of entries) {
      const cookieDb = entry.cookieDb;
      const baseLabel = partitionDisplayName(appLabel, entry, effMeta);
      found.push({
        lsDir: ls.dir,
        localStatePath: ls.localStatePath || (fs.existsSync(path.join(ls.dir, 'Local State')) ? path.join(ls.dir, 'Local State') : ''),
        folder,
        folderName: folder,
        appDir: effectiveAppDir,
        userDataDir: ls.dir,
        rootDir: ls.dir,
        appLabel,
        name: baseLabel,
        cookieDb,
        partition: entry.isRootSession ? '' : entry.partName,
        isRootSession: entry.isRootSession,
        profileDir: entry.profileDir || '',
        offlinePreferred: Boolean(effMeta.offlinePreferred),
        processMatchMode: effMeta.processMatchMode || undefined,
        defaultIgnored: defaultIgnoredEntry(entry, folder, { isAiFolder: true }),
        exePath,
        isDefaultPreferred: (!entry.profileDir && /^(default|webv)/i.test(entry.partName)) || /browser/i.test(entry.partName) || entry.profileDir === 'Default',
      });
    }
  }
  return { root, lsDirs, found };
}

module.exports = {
  scanTargets,
  findLocalStateDirs,
  collectCookieDbEntries,
  resolveManualTargetEntries,
  loadShortcutApps,
  matchExeForApp,
  APP_NAME_MAP,
};
