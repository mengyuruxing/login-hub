const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { runPowerShell } = require('./ps');
const { shortHash } = require('./paths');
const { DatabaseSync } = require('node:sqlite');

const OPENCODE_EXE = path.join(process.env.LOCALAPPDATA || '', 'Programs', 'ai.opencode.desktop', 'opencode-desktop.exe');

// 只读快速统计 Cookie 数（被进程独占锁定时返回 null，绝不抛错或修改数据库）
function safeCookieCount(cookieDb) {
  let db = null;
  try {
    const fd = fs.openSync(cookieDb, 'r');
    fs.closeSync(fd);
    db = new DatabaseSync(cookieDb, { readOnly: true });
    db.exec('PRAGMA busy_timeout = 200');
    const row = db.prepare('SELECT count(*) AS c FROM cookies').get();
    return Number(row.c || 0);
  } catch {
    return null;
  } finally {
    try { if (db) db.close(); } catch {}
  }
}

// 可选「精修覆盖层」：只用于美化已知软件的分组名/图标提示、特殊内核进程匹配参数或默认浏览器分区。
// 注意：APP_NAME_MAP 不再是「能不能被发现/能不能上首页」的门槛！未列出的 AI 软件由下方通用规则自动识别。
// 仅用于 ~/.workbuddy/app/session 特殊目录的元数据：该目录下只有 agent-browser-preview-webview 是内置浏览器分区，
// 其余 webview 是账号级组件；正常 Roaming\WorkBuddy 不使用此限制，避免误删正常安装的分区。
const WORKBUDDY_PARTITION_ALLOW = new RegExp('^' + ['agent', 'browser', 'preview', 'webview'].join('-') + '$', 'i');
const WORKBUDDY_HOME_META = { name: 'WorkBuddy', group: 'workbuddy', groupName: 'WorkBuddy', keywords: ['workbuddy'], friendlyAliases: ['WorkBuddy'], partitionAllow: WORKBUDDY_PARTITION_ALLOW };
const APP_NAME_MAP = {
  'com.qodercn.app.stable': { name: 'Qoder CN', group: 'qoder-cn', groupName: 'Qoder CN', keywords: ['qoder'], exeHints: ['C:\\Qoder CN\\Qoder CN.exe', 'D:\\Qoder CN\\Qoder CN.exe', 'E:\\Qoder CN\\Qoder CN.exe'] },
  'qoder': { name: 'Qoder', group: 'qoder', groupName: 'Qoder', keywords: ['qoder'] },
  'qoder cn': { name: 'Qoder CN', group: 'qoder-cn', groupName: 'Qoder CN', keywords: ['qoder'] },
  'zcode': { name: 'ZCode', group: 'zcode', groupName: 'ZCode', keywords: ['zcode', 'z code'], friendlyAliases: ['ZCode', 'Z Code'] },
  'dev.zcode.app': { name: 'ZCode', group: 'zcode', groupName: 'ZCode', keywords: ['zcode', 'z code'], friendlyAliases: ['ZCode', 'Z Code'] },
  'kimi-code-app': { name: 'Kimi Code', group: 'kimi-code', groupName: 'Kimi Code', keywords: ['kimi'], friendlyAliases: ['Kimi Code'] },
  'kimi-desktop': { name: 'Kimi', group: 'kimi', groupName: 'Kimi', keywords: ['kimi', 'moonshot'], friendlyAliases: ['Kimi'] },
  'kimi': { name: 'Kimi', group: 'kimi', groupName: 'Kimi', keywords: ['kimi', 'moonshot'], friendlyAliases: ['Kimi'] },
  'minimax': { name: 'MiniMax Code', group: 'minimax', groupName: 'MiniMax Code', keywords: ['minimax'], friendlyAliases: ['MiniMax'] },
  'minimax code': { name: 'MiniMax Code', group: 'minimax', groupName: 'MiniMax Code', keywords: ['minimax'], friendlyAliases: ['MiniMax'] },
  'codebuddy cn': { name: 'CodeBuddy CN', group: 'codebuddy-cn', groupName: 'CodeBuddy CN', preferredPart: 'genie-webview', keywords: ['codebuddy'], exeNameHints: ['codebuddy cn.exe', 'codebuddy.exe'], friendlyAliases: ['CodeBuddy CN'] },
  'codebuddy': { name: 'CodeBuddy', group: 'codebuddy', groupName: 'CodeBuddy', preferredPart: 'genie-webview', keywords: ['codebuddy'], exeNameHints: ['codebuddy.exe'], friendlyAliases: ['CodeBuddy'] },
  'workbuddy': { name: 'WorkBuddy', group: 'workbuddy', groupName: 'WorkBuddy', keywords: ['workbuddy'], friendlyAliases: ['WorkBuddy'] },
  'workbuddy cn': { name: 'WorkBuddy', group: 'workbuddy', groupName: 'WorkBuddy', keywords: ['workbuddy'], friendlyAliases: ['WorkBuddy CN', 'WorkBuddy'] },
  'workbuddy code': { name: 'WorkBuddy', group: 'workbuddy', groupName: 'WorkBuddy', keywords: ['workbuddy'], friendlyAliases: ['WorkBuddy Code', 'WorkBuddy'] },
  'workbuddy-code': { name: 'WorkBuddy', group: 'workbuddy', groupName: 'WorkBuddy', keywords: ['workbuddy'], friendlyAliases: ['WorkBuddy Code', 'WorkBuddy'] },
  'trae cn': { name: 'Trae CN', group: 'trae-cn', groupName: 'Trae CN', keywords: ['trae'], friendlyAliases: ['Trae CN'] },
  'trae': { name: 'Trae', group: 'trae', groupName: 'Trae', keywords: ['trae'] },
  'ai.opencode.desktop': { name: 'OpenCode', group: 'opencode', groupName: 'OpenCode', keywords: ['opencode'] },
  'co.anomaly.opencode': {
    name: 'OpenCode', group: 'opencode', groupName: 'OpenCode', keywords: ['opencode'],
    // 独立 CEF 引擎（opencode-browser-engine.exe）由宿主通过 IPC socket 拉起，不适合外部带端口强启
    exeHints: [OPENCODE_EXE], offlinePreferred: true, processMatchMode: 'userDataOnly', tagHint: '独立浏览器',
    runtimeProcessNames: ['opencode-browser-engine.exe'], offlineOnly: true,
  },
  'opencode': { name: 'OpenCode', group: 'opencode', groupName: 'OpenCode', keywords: ['opencode'], exeHints: [OPENCODE_EXE] },
  'qoderwork cn': { name: 'QoderWork', group: 'qoderwork', groupName: 'QoderWork', keywords: ['qoderwork', 'qoder'], friendlyAliases: ['QoderWork'] },
  'qoderwork': { name: 'QoderWork', group: 'qoderwork', groupName: 'QoderWork', keywords: ['qoderwork', 'qoder'], friendlyAliases: ['QoderWork'] },
  '@deepseek-ai': { name: 'DeepSeek Harness', group: 'deepseek-harness', groupName: 'DeepSeek Harness', keywords: ['deepseek'], friendlyAliases: ['DeepSeek'] },
  'deepseekharness': { name: 'DeepSeek Harness', group: 'deepseek-harness', groupName: 'DeepSeek Harness', keywords: ['deepseek'], friendlyAliases: ['DeepSeek'] },
  'dsh-agent-browser': { name: 'DeepSeek Harness', group: 'deepseek-harness', groupName: 'DeepSeek Harness', variantHint: 'Agent 浏览器', keywords: ['deepseek', 'dsh'], offlinePreferred: true },
  'doubao': {
    name: '豆包', group: 'doubao', groupName: '豆包', keywords: ['doubao', '豆包'], friendlyAliases: ['豆包', 'Doubao'],
    excludeKeywords: ['doubaowork', '豆包工作', 'doubao work'],
    exeHintsLocal: ['Doubao\\Application\\Doubao.exe', 'Doubao\\Application\\app\\Doubao.exe'],
  },
  '豆包': {
    name: '豆包', group: 'doubao', groupName: '豆包', keywords: ['doubao', '豆包'], friendlyAliases: ['豆包', 'Doubao'],
    excludeKeywords: ['doubaowork', '豆包工作', 'doubao work'],
    exeHintsLocal: ['Doubao\\Application\\Doubao.exe', 'Doubao\\Application\\app\\Doubao.exe'],
  },
  'doubaowork': { name: '豆包工作', group: 'doubao-work', groupName: '豆包工作', keywords: ['doubaowork', '豆包工作'], friendlyAliases: ['豆包工作', 'DoubaoWork'], excludeKeywords: [], exeHintsLocal: ['DoubaoWork\\Application\\DoubaoWork.exe', 'DoubaoWork\\Application\\app\\DoubaoWork.exe'] },
  'doubao work': { name: '豆包工作', group: 'doubao-work', groupName: '豆包工作', keywords: ['doubaowork', '豆包工作'], friendlyAliases: ['豆包工作', 'DoubaoWork'] },
  '豆包工作': { name: '豆包工作', group: 'doubao-work', groupName: '豆包工作', keywords: ['doubaowork', '豆包工作'], friendlyAliases: ['豆包工作', 'DoubaoWork'] },
  'codex': { name: 'Codex', group: 'codex', groupName: 'Codex', keywords: ['codex', 'chatgpt'], friendlyAliases: ['Codex'] },
  'chatgpt': { name: 'ChatGPT', group: 'chatgpt', groupName: 'ChatGPT', keywords: ['chatgpt'], excludeKeywords: ['codex'], friendlyAliases: ['ChatGPT'] },
  'claude': { name: 'Claude', group: 'claude', groupName: 'Claude', keywords: ['claude'], friendlyAliases: ['Claude'] },
  'claude-data': { name: 'Claude', group: 'claude', groupName: 'Claude', keywords: ['claude'], friendlyAliases: ['Claude'] },
  'claude-3p': { name: 'Claude', group: 'claude', groupName: 'Claude', keywords: ['claude'], friendlyAliases: ['Claude'] },
  'cursor': { name: 'Cursor', group: 'cursor', groupName: 'Cursor', keywords: ['cursor'], friendlyAliases: ['Cursor'] },
  'windsurf': { name: 'Windsurf', group: 'windsurf', groupName: 'Windsurf', keywords: ['windsurf'], friendlyAliases: ['Windsurf'] },
  'cherry studio': { name: 'Cherry Studio', group: 'cherry-studio', groupName: 'Cherry Studio', keywords: ['cherry'], friendlyAliases: ['Cherry Studio'] },
  'chatbox': { name: 'Chatbox', group: 'chatbox', groupName: 'Chatbox', keywords: ['chatbox'], friendlyAliases: ['Chatbox'] },
  'capy': { name: 'Capy', group: 'capy', groupName: 'Capy', keywords: ['capy'], friendlyAliases: ['Capy'] },
};

// 通用 AI 品牌/模型/产品特征词（不依赖「必须在名单里」；任何陌生 AI 也会凭独立 AI/LLM/GPT 词、包描述、关键词得分放行）
const AI_BRAND_RE = /doubao|豆包|zcode|codebuddy|workbuddy|opencode|qoder|trae|kimi|moonshot|minimax|deepseek|claude|anthropic|chatgpt|openai|codex|cursor|windsurf|codeium|augment|tabnine|supermaven|qwen|通义|千问|lingma|灵码|tongyi|comate|codegeex|ernie|wenxin|文心|hunyuan|混元|yuanbao|元宝|chatglm|zhipu|智谱|perplexity|\bpoe\b|grok|mistral|\bgroq\b|ollama|lmstudio|lm-studio|anythingllm|msty|cherry\s*studio|chatbox|lobechat|lobe-chat|lobehub|nextchat|fastgpt|dify|\bcoze\b|扣子|monica|sider|\bcline\b|roo[- ]?code|openhands|devin|manus|flowith|skywork|天工|秘塔|metaso|codeium|\bkiro\b|codebuddy|workbuddy|copilot|fellou|genspark|boltai|bolt\.new|lovable|replit|aider|huggingface|lmarena|deepchat|chatwise|typingmind|mindmac|opencat|macgpt|boltai|aionui|siliconflow|硅基流动|modelscope|魔搭/i;
// 独立成词的 AI / LLM / GPT / AIGC / Chatbot 标识（严格词边界，避免 mail、main、detail 等普通单词误判）
const AI_STANDALONE_WORD_RE = /(^|[^a-z0-9])(ai|llms?|gpt|chatbots?|aigc|copilot)([^a-z0-9]|$)/i;
const AI_GPT_VER_RE = /(^|[^a-z0-9])gpt[-_ ]?\d/i;
// package.json 描述 / 软件 FileDescription 中的明确 AI 语境短语
const AI_DESC_PHRASE_RE = /artificial intelligence|\bai[- ]powered\b|\bai\s+(assistant|agent|chatbot|copilot|browser|coding|ide|model|app|client|desktop|tool)\b|powered by ai|large language models?|\bllms?\b|coding agents?|ai code assistant|\bchatgpt\b|\bclaude\b|\bgemini\b|\bcopilot\b|人工智能|大语言模型|大模型|智能体|ai助手/i;
const AI_DESC_LOOSE_RE = /\bai\b|人工智能|智能对话|ai驱动/i;
const AI_DESC_CONTEXT_RE = /assistant|agent|chat|gpt|llm|model|bot|prompt|copilot|model|助手|聊天|机器人|模型|智能/i;
const AI_KEYWORDS_SET = new Set(['ai', 'llm', 'llms', 'gpt', 'chatgpt', 'claude', 'agent', 'agents', 'ai-agent', 'ai-agents', 'chatbot', 'chatbots', 'copilot', 'aigc', 'openai', 'anthropic', 'deepseek', 'gemini']);

// 名字本身暗示非浏览器用途或内部组件的文件夹（即使含 AI 关键词也默认收进可恢复的「已忽略」）
const NON_BROWSER_HINT_DIR = /cowork|vm-bundle|vm_bundles|sandbox|webview2?$|^[a-z0-9_. -]+\.exe$/i;

// 明确非 AI 软件 / 通用系统 WebView2 壳目录（负向兜底，防止非 AI 软件靠描述里偶尔提到 AI 混进首页）
const NON_AI_FOLDER = new Set([
  'lx-music-desktop', 'qq', 'qqex', 'wechat', 'weixin', 'tencent', 'microsoft teams', 'slack', 'teams',
  'plumedrive', 'plumedrive 云羽', 'plumedrive-desktop', '@plumedrive',
  'biubiu', 'windowsapphost', 'windowsoobeapphost', 'localstate', 'localcache', 'webview2', 'ebwebview',
  'wechatappex', 'xwechat', 'dingtalk', '钉钉', 'feishu', '飞书', 'lark', 'discord', 'telegram', 'whatsapp',
  'spotify', 'cloudmusic', 'netease cloud music', 'qqmusic', 'kugou', 'kuwo', 'bilibili', '哔哩哔哩',
  'notion', 'obsidian', 'figma', 'postman', 'apifox', 'docker', 'clash', 'clash verge', 'v2rayn', 'steam',
  '腾讯会议', 'tencent meeting', 'wps', 'wpsoffice', 'magpie', 'mangodisk', 'app.mangodisk.desktop',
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
const NON_BROWSER_PART = /mcp-app%3a|mcp-app:|telemetry|rewards|miniapp|plugin-sandbox|coding-plan|^main$|plume-login|qqnt_|devtools|login-hub|service-worker/i;
const NON_AI_PACKAGE = /^(microsoft|windows|system|defaultdomain)|microsoftwindows/i;
const SKIP_DESCEND_NAMES = /^(partitions|default|guest profile|network|cache|code cache|gpucache|node_modules|service worker|indexeddb|local storage|session storage|dawngraphitecache|dawnwebgpuCache|shadercache)$/i;

// 品牌归组时剥离的「包装形态/平台」通用词（不改变软件核心名字，只去掉 desktop/app/electron 这类外壳词）
const BRAND_STOP_TOKENS = new Set(['desktop', 'app', 'client', 'electron', 'win', 'windows', 'x64', 'x86', 'stable', 'release', 'official', 'portable', 'setup', 'launcher', 'for', 'cn-desktop']);
// 目录名末尾常见数据/会话后缀（Claude-Data -> claude，Foo-Session -> foo）
const BRAND_TAIL_VARIANT_TOKENS = new Set(['data', 'session', 'userdata', 'cache', 'profile']);
// 不能单独作为「同品牌合并依据」的泛化单词（防止两个不同的 AI 助手因为 slug 都叫 ai/agent 被错误合并）
const GENERIC_SINGLE_SLUGS = new Set(['ai', 'agent', 'browser', 'web', 'chat', 'app', 'desktop', 'client', 'user', 'data', 'default', 'session', 'llm', 'gpt', 'cn', 'com', 'net', 'org', 'io', 'inc', 'labs']);
const TLD_SEGMENTS = new Set(['com', 'co', 'org', 'net', 'io', 'ai', 'dev', 'app', 'me', 'cc', 'so', 'cn', 'tech', 'xyz', 'in', 'jp', 'us', 'uk', 'online', 'site', 'cloud', 'im']);
// 多个软件共用的宿主/运行时二进制：不能仅凭 exe 相同就合并成同一个软件
const SHARED_GENERIC_EXES = new Set(['electron.exe', 'chrome.exe', 'msedge.exe', 'msedgewebview2.exe', 'webview2.exe', 'applicationframehost.exe', 'node.exe', 'explorer.exe', 'brave.exe', 'crashpad_handler.exe']);
const EXCLUDE_TARGET_EXES = /^(unins\d*|uninstall.*|.*-unins.*|update|updater|.*-updater|crashpad.*|elevate|notification_helper|chrome_proxy|chrome_pwa_launcher|msedgewebview2)\.exe$/i;

function normKey(p) {
  return String(p || '').toLowerCase().replace(/\//g, '\\').replace(/\\+$/, '');
}

function normCompact(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9一-龥]/g, '');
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

function safeExeFiles(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter(d => d.isFile() && /\.exe$/i.test(d.name) && !EXCLUDE_TARGET_EXES.test(d.name))
      .map(d => path.join(dir, d.name));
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

function slugifyKey(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9一-龥]+/g, '-').replace(/^-+|-+$/g, '');
}

function hasCjk(s) {
  return /[一-龥]/.test(String(s || ''));
}

// 反向域名（com.xxx.yyy）或 scoped npm 名（@scope/desktop）中提取核心品牌段（保留原始大小写）
function extractBrandSegment(raw) {
  let s = String(raw || '').trim();
  if (!s) return '';
  if (s.startsWith('@') && s.includes('/')) {
    const [scope, rest] = s.slice(1).split('/', 2);
    const restParts = String(rest || '').split(/[^a-zA-Z0-9一-龥-]+/).filter(t => t && !BRAND_STOP_TOKENS.has(t.toLowerCase()));
    if (restParts.length) return restParts.join('-');
    return scope || '';
  }
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(s)) {
    const origParts = s.split('.');
    let parts = origParts.slice();
    if (parts.length >= 2 && TLD_SEGMENTS.has(parts[0].toLowerCase())) parts = parts.slice(1);
    for (let i = parts.length - 1; i >= 0; i--) {
      const low = parts[i].toLowerCase();
      if (!BRAND_STOP_TOKENS.has(low) && !TLD_SEGMENTS.has(low)) return parts[i];
    }
    return parts[parts.length - 1] || '';
  }
  return s;
}

function brandSlugFromString(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(s) || s.startsWith('@')) {
    return slugifyKey(extractBrandSegment(s));
  }
  let tokens = s.toLowerCase().split(/[^a-z0-9一-龥]+/).filter(t => t && !BRAND_STOP_TOKENS.has(t));
  while (tokens.length > 1 && BRAND_TAIL_VARIANT_TOKENS.has(tokens[tokens.length - 1])) tokens = tokens.slice(0, -1);
  return tokens.join('-');
}

function companyCoreToken(raw) {
  const CORP_WORDS = new Set(['inc', 'ltd', 'llc', 'corp', 'corporation', 'co', 'company', 'limited', 'technology', 'technologies', 'tech', 'software', 'labs', 'lab', 'studio', 'studios', 'team', 'group', 'ai', 'the', 'by', 'networks', 'systems']);
  const words = String(raw || '').toLowerCase().split(/[^a-z0-9一-龥]+/).filter(w => w && !CORP_WORDS.has(w));
  return normCompact(words.join(''));
}

function isUsableBrandSlug(slug) {
  if (!slug || GENERIC_SINGLE_SLUGS.has(slug)) return false;
  const len = hasCjk(slug) ? slug.replace(/[^一-龥]/g, '').length : slug.length;
  return len >= (hasCjk(slug) ? 2 : 3);
}

function humanizeBrandSegment(seg) {
  const s = String(seg || '').trim();
  if (!s) return '';
  if (hasCjk(s)) return s.replace(/[-_]+/g, ' ').trim();
  // 原本就含大写驼峰（如 OpenCode、MiniMax）保留原样；否则把连字符/下划线转成空格并首字母大写
  if (/[A-Z]/.test(s)) return s;
  return s.split(/[-_\s]+/).filter(Boolean).map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}

function humanizeFolderName(folder) {
  const seg = extractBrandSegment(folder);
  if (seg !== String(folder).trim()) return humanizeBrandSegment(seg);
  const cleaned = String(folder || '').replace(/[-_]+/g, ' ').trim();
  if (hasCjk(cleaned) || /[A-Z]/.test(cleaned)) return cleaned || String(folder || '');
  return humanizeBrandSegment(cleaned);
}

// 通用 AI 证据打分：不依赖 APP_NAME_MAP，任何新出现的 AI 软件都能凭自身名称、包描述、关键词或分区特征自动得分
function scoreAiEvidence({ folder = '', productName = '', pkgName = '', description = '', keywords = [], exeName = '', shortcutLabels = [], partitionNames = [], meta = null } = {}) {
  if (meta && meta.name) return { score: 100, isAi: true, reasons: ['curated'] };
  let score = 0;
  const reasons = [];

  const identityStrings = [folder, extractBrandSegment(folder), productName, pkgName, exeName, ...shortcutLabels].filter(Boolean).map(String);
  let identityScore = 0;
  for (const raw of identityStrings) {
    let sScore = 0;
    const reasonsLocal = [];
    if (AI_BRAND_RE.test(raw)) { sScore += 60; reasonsLocal.push('ai-brand'); }
    if (AI_STANDALONE_WORD_RE.test(raw) || AI_GPT_VER_RE.test(raw)) { sScore += 55; reasonsLocal.push('ai-token'); }
    // 驼峰末尾 AI（NovaAI / OpenAI）与 AI 前缀（AiWriter）：严格排除 EMAIL、DETAIL、THAI 等词
    if (/[a-z0-9]AI(?![a-zA-Z])/.test(raw) || /(^|[^a-zA-Z])Ai[A-Z]/.test(raw)) { sScore += 55; reasonsLocal.push('camel-ai'); }
    if (/(^|[^a-z0-9])[^.]{0,40}ai$/i.test(raw) && !/(thai|chai|openapi|email|detail)$/i.test(raw) && !/^(main|said|again)$/i.test(raw)) {
      // 仅匹配确实以字母+ai 结尾的词（如 novaai、boltai），再排除少量以 ai 结尾的普通英文词
      if (/[a-z]ai$/i.test(raw)) { sScore += 50; reasonsLocal.push('ai-suffix'); }
    }
    if (sScore > identityScore) {
      identityScore = sScore;
      if (sScore > 0) reasons.push(...reasonsLocal);
    }
  }

  let textScore = 0;
  const desc = String(description || '').trim();
  if (desc) {
    if (AI_DESC_PHRASE_RE.test(desc)) textScore += 50;
    else if (AI_DESC_LOOSE_RE.test(desc) && AI_DESC_CONTEXT_RE.test(desc)) textScore += 40;
  }
  const kwList = (Array.isArray(keywords) ? keywords : []).map(k => String(k || '').trim().toLowerCase()).filter(Boolean);
  const aiKwCount = kwList.filter(k => AI_KEYWORDS_SET.has(k)).length;
  if (aiKwCount >= 2) textScore += 45;
  else if (aiKwCount === 1) textScore += 25;
  if (textScore > 0) reasons.push('ai-desc-or-keywords');

  let partScore = 0;
  for (const p of partitionNames || []) {
    if (/agent-browser|ai-browser|ai-webview|llm-browser/i.test(String(p))) partScore += 30;
  }

  score = Math.max(identityScore, partScore) + Math.min(textScore, 55);
  return { score, isAi: score >= 40, reasons };
}

// 判断一个目录本身是否直接包含 Chromium 系 Cookie 布局（不依赖 Local State，兼容只保留分区库的 CEF/WebView 应用）
function hasChromiumCookieLayout(dir) {
  try {
    if (fs.existsSync(path.join(dir, 'Network', 'Cookies'))) return true;
    if (fs.existsSync(path.join(dir, 'Default', 'Network', 'Cookies'))) return true;
    for (const part of safeDirs(path.join(dir, 'Partitions'))) {
      if (fs.existsSync(path.join(part, 'Network', 'Cookies'))) return true;
    }
  } catch {}
  return false;
}

function findLocalStateDirs(appDir, maxDepth = 2, { allowLoose = false } = {}) {
  const found = [];
  const seen = new Set();
  const pushIf = d => {
    const key = canonicalPath(d);
    if (seen.has(key)) return;
    const ls = path.join(d, 'Local State');
    try {
      const hasLs = fs.existsSync(ls);
      if (!hasLs && !(allowLoose && hasChromiumCookieLayout(d))) return;
      const obj = hasLs ? (safeFileJson(ls) || {}) : {};
      seen.add(key);
      found.push({ dir: d, localStatePath: hasLs ? ls : '', hasEncryptedKey: Boolean(obj?.os_crypt?.encrypted_key) });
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

// 通用目录层级：用户数据经常嵌套在 app/session/data/profile/EBWebView 等通用容器目录中，
// 向上回溯到真正的软件目录，避免把 .workbuddy/app/session 误命名成 "app" 或把便携版 data 误命名成 "data"
const GENERIC_CONTAINER_DIR_RE = /^(app|apps|data|userdata|user data|session|ebwebview|profile|profiles|runtime|storage|resources)$/i;

function deriveEffectiveAppDir(lsDir, appDir) {
  if (!GENERIC_CONTAINER_DIR_RE.test(path.basename(lsDir))) return appDir;
  const baseNorm = normKey(appDir);
  let cur = lsDir;
  for (let i = 0; i < 4 && normKey(cur) !== baseNorm && GENERIC_CONTAINER_DIR_RE.test(path.basename(cur)); i++) {
    const parent = path.dirname(cur);
    if (!parent || parent === cur) break;
    const pNorm = normKey(parent);
    // 绝不向上越过传入的扫描根目录 appDir（防止名叫 data/session 的目录回溯到 Roaming 根）
    if (pNorm !== baseNorm && !pNorm.startsWith(baseNorm + '\\')) break;
    cur = parent;
  }
  return cur;
}

const HOME_SKIP_DIRS = new Set([
  'appdata', 'application data', 'local settings', 'desktop', 'documents', 'downloads', 'pictures', 'music', 'videos',
  'favorites', 'contacts', 'links', 'searches', 'saved games', 'onedrive', 'node_modules', '.git', '.npm', '.pnpm-store',
  '.yarn', '.gradle', '.m2', '.nuget', '.cargo', '.rustup', '.venv', 'venv', '__pycache__', '.ssh', '.gnupg', '.aws',
  '.azure', '.kube', '.docker', 'login-hub',
]);

// 扫描用户主目录下的隐藏配置目录（如 ~/.workbuddy、~/.config/<app>、~/.local/share/<app>、~/.cache/<app>）
// 以及名称本身带 AI 证据的非隐藏目录。只把找到的目录交给后续 Local State / AI 特征打分，不直接判定为 AI。
function collectHomeProfileAppDirs(homeDir) {
  const dirs = [];
  if (!homeDir || !fs.existsSync(homeDir)) return dirs;
  for (const top of safeDirs(homeDir)) {
    const name = path.basename(top);
    const low = name.toLowerCase();
    if (HOME_SKIP_DIRS.has(low) || low.startsWith('onedrive')) continue;
    if (low === '.config' || low === '.local') {
      const container = low === '.local' ? path.join(top, 'share') : top;
      for (const sub of safeDirs(container)) {
        if (HOME_SKIP_DIRS.has(path.basename(sub).toLowerCase())) continue;
        dirs.push(sub);
      }
      continue;
    }
    if (low === '.cache') {
      for (const sub of safeDirs(top)) {
        if (HOME_SKIP_DIRS.has(path.basename(sub).toLowerCase())) continue;
        dirs.push(sub);
      }
      continue;
    }
    if (low.startsWith('.')) {
      dirs.push(top);
      continue;
    }
    // 非隐藏的 home 顶层目录仅在其名称本身具有 AI 证据时扫描（避免误扫 Documents/Downloads 等大目录）
    if (scoreAiEvidence({ folder: name }).isAi) dirs.push(top);
  }
  return dirs;
}

function collectProgramDataAppDirs(programData) {
  if (!programData || !fs.existsSync(programData)) return [];
  const skip = new Set(['microsoft', 'windows', 'windows defender', 'windows nt', 'package cache', 'application data', 'usoshared', 'microsoft update', 'microsoft help', 'temp', 'system32', 'packages']);
  return safeDirs(programData).filter(d => !skip.has(path.basename(d).toLowerCase()));
}

// 便携版 / 绿色版 AI 常把 Chromium 用户数据放在 exe 同目录或 data/userdata/profile 子目录中
function collectExeAdjacentDataDirs(exeInfos, dirExeHintMap) {
  const out = [];
  const seen = new Set();
  for (const info of exeInfos || []) {
    const exe = info && info.exePath;
    if (!exe || isSharedOrUnsuitableExe(exe)) continue;
    const exeDir = path.dirname(exe);
    for (const cand of [exeDir, path.join(exeDir, 'data'), path.join(exeDir, 'userdata'), path.join(exeDir, 'user-data'), path.join(exeDir, 'profile'), path.join(exeDir, 'resources', 'data')]) {
      const key = normKey(cand);
      if (seen.has(key)) continue;
      seen.add(key);
      try {
        if (!fs.existsSync(cand) || !fs.statSync(cand).isDirectory() || isSystemWebView2Path(cand)) continue;
        const marker = fs.existsSync(path.join(cand, 'Local State')) || fs.existsSync(path.join(cand, 'EBWebView')) || hasChromiumCookieLayout(cand);
        if (!marker) continue;
        out.push(cand);
        if (dirExeHintMap) dirExeHintMap.set(key, info);
      } catch {}
    }
  }
  return out;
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
if ($out.Count -eq 0) { '[]' } else { ConvertTo-Json -InputObject $out -Compress }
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

// ---------- Electron 元数据自报读取（package.json / product.json，纯 Node 直接读 app.asar 头部，零第三方依赖） ----------

function findResourcesDirs(exePath) {
  if (!exePath) return [];
  const d1 = path.dirname(exePath);
  const d2 = path.dirname(d1);
  const out = [path.join(d1, 'resources'), path.join(d2, 'resources')];
  return [...new Set(out.map(normKey))].map(k => out.find(p => normKey(p) === k));
}

function readAsarJsonEntries(asarPath, wantedNames) {
  let fd = null;
  try {
    fd = fs.openSync(asarPath, 'r');
    const pre = Buffer.alloc(16);
    if (fs.readSync(fd, pre, 0, 16, 0) < 16) return {};
    const jsonLen = pre.readUInt32LE(12);
    const headerPicklePayload = pre.readUInt32LE(8);
    if (pre.readUInt32LE(0) !== 4 || jsonLen <= 0 || jsonLen > 32 * 1024 * 1024 || headerPicklePayload < 4) return {};
    const jbuf = Buffer.alloc(jsonLen);
    if (fs.readSync(fd, jbuf, 0, jsonLen, 16) < jsonLen) return {};
    const header = JSON.parse(jbuf.toString('utf8'));
    const dataOffset = 16 + headerPicklePayload;
    const result = {};
    for (const name of wantedNames) {
      const entry = header?.files?.[name];
      if (!entry) continue;
      try {
        if (entry.unpacked) {
          const up = `${asarPath}.unpacked\\${name}`;
          if (fs.existsSync(up)) result[name] = JSON.parse(fs.readFileSync(up, 'utf8'));
          continue;
        }
        const size = Number(entry.size);
        if (!Number.isFinite(size) || size <= 0 || size > 5 * 1024 * 1024) continue;
        const pbuf = Buffer.alloc(size);
        if (fs.readSync(fd, pbuf, 0, size, dataOffset + Number(entry.offset)) < size) continue;
        result[name] = JSON.parse(pbuf.toString('utf8'));
      } catch {}
    }
    return result;
  } catch {
    return {};
  } finally {
    try { if (fd !== null) fs.closeSync(fd); } catch {}
  }
}

const electronMetaCache = new Map();
function readElectronMeta(exePath) {
  const key = normKey(exePath);
  if (!key) return null;
  const cached = electronMetaCache.get(key);
  if (cached && Date.now() - cached.at < 5 * 60 * 1000) return cached.info;
  const baseName = path.basename(exePath);
  const info = { exePath, baseName, isElectron: false, resourcesDir: '', pkgName: '', barePkgName: '', scopeName: '', productName: '', shortName: '', dataFolderName: '', description: '', keywords: [], appId: '', author: '' };
  try {
    for (const resDir of findResourcesDirs(exePath)) {
      const plainPkg = path.join(resDir, 'app', 'package.json');
      const asarPath = path.join(resDir, 'app.asar');
      let pkg = null;
      let prod = null;
      if (fs.existsSync(plainPkg)) {
        info.resourcesDir = resDir;
        info.isElectron = true;
        pkg = safeFileJson(plainPkg);
        prod = safeFileJson(path.join(resDir, 'app', 'product.json'));
      } else if (fs.existsSync(asarPath)) {
        info.resourcesDir = resDir;
        info.isElectron = true;
        const entries = readAsarJsonEntries(asarPath, ['package.json', 'product.json']);
        pkg = entries['package.json'] || null;
        prod = entries['product.json'] || null;
      }
      if (!info.isElectron) continue;
      if (pkg && typeof pkg === 'object') {
        info.pkgName = String(pkg.name || '');
        info.author = typeof pkg.author === 'string' ? pkg.author : ((pkg.author && pkg.author.name) || '');
        info.description = String(pkg.description || '');
        info.keywords = Array.isArray(pkg.keywords) ? pkg.keywords.map(String) : (typeof pkg.keywords === 'string' ? pkg.keywords.split(/[\s,]+/) : []);
        if (typeof pkg.productName === 'string' && pkg.productName.trim()) info.productName = pkg.productName.trim();
        if (typeof pkg.desktopName === 'string' && pkg.desktopName.trim()) info.appId = pkg.desktopName.trim();
        if (info.pkgName.startsWith('@') && info.pkgName.includes('/')) {
          const [scope, rest] = info.pkgName.slice(1).split('/', 2);
          info.scopeName = scope || '';
          info.barePkgName = rest || '';
        } else {
          info.barePkgName = info.pkgName;
        }
      }
      if (prod && typeof prod === 'object') {
        if (prod.nameShort && typeof prod.nameShort === 'string') info.shortName = prod.nameShort.trim();
        if (!info.productName && prod.nameShort) info.productName = prod.nameShort.trim();
        if (!info.description && prod.appTitle) info.description = String(prod.appTitle);
        if (prod.dataFolderName) info.dataFolderName = String(prod.dataFolderName);
        if (!info.appId && prod.applicationName) info.appId = String(prod.applicationName);
      }
      break;
    }
  } catch {}
  electronMetaCache.set(key, { at: Date.now(), info });
  return info;
}

// ---------- PE VersionInfo / 卸载注册表批量元数据（只读 PowerShell，带缓存与超时兜底） ----------

const viCache = new Map(); // lowerPath -> { at, vi }
const VI_TTL = 5 * 60 * 1000;

async function queryVersionInfoBatch(paths) {
  if (!paths.length) return {};
  const b64 = Buffer.from(JSON.stringify(paths), 'utf8').toString('base64');
  const script = `
$p = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64}')) | ConvertFrom-Json
$res = @()
foreach ($item in $p) {
  $path = [string]$item
  try {
    if (Test-Path -LiteralPath $path) {
      $vi = (Get-Item -LiteralPath $path).VersionInfo
      $res += [PSCustomObject]@{
        path = $path
        productName = [string]$vi.ProductName
        fileDescription = [string]$vi.FileDescription
        companyName = [string]$vi.CompanyName
      }
    }
  } catch {}
}
ConvertTo-Json -InputObject $res -Compress
`;
  const txt = await runPowerShell(script, { timeoutMs: 22000 });
  const arr = JSON.parse(txt || '[]');
  const out = {};
  for (const it of (Array.isArray(arr) ? arr : [arr])) {
    if (it && it.path) out[normKey(it.path)] = it;
  }
  return out;
}

async function getVersionInfoForPaths(exePaths, force = false) {
  const uniq = [...new Set(exePaths.filter(Boolean).map(p => String(p)))];
  const result = {};
  const missing = [];
  for (const p of uniq) {
    const k = normKey(p);
    const c = viCache.get(k);
    if (!force && c && Date.now() - c.at < VI_TTL) result[k] = c.vi;
    else missing.push(p);
  }
  for (let i = 0; i < missing.length; i += 200) {
    const chunk = missing.slice(i, i + 200);
    try {
      const got = await queryVersionInfoBatch(chunk);
      for (const p of chunk) {
        const vi = got[normKey(p)] || null;
        viCache.set(normKey(p), { at: Date.now(), vi });
        result[normKey(p)] = vi;
      }
    } catch {
      for (const p of chunk) {
        const prev = viCache.get(normKey(p))?.vi || null;
        result[normKey(p)] = prev;
      }
    }
  }
  return result;
}

let uninstallCache = { at: 0, list: [] };
async function queryUninstallApps(force = false) {
  if (!force && Date.now() - uninstallCache.at < VI_TTL) return uninstallCache.list;
  const script = `
$roots = @(
  'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',
  'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',
  'HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'
)
$out = @()
foreach ($r in $roots) {
  try {
    Get-ItemProperty $r -ErrorAction SilentlyContinue | ForEach-Object {
      if ($_.DisplayIcon -and $_.DisplayName) {
        $ic = [string]$_.DisplayIcon
        if ($ic.StartsWith('"')) { $ic = $ic.Trim('"') }
        if ($ic -match '^(.*?\\.exe)(?:,\\d+)?$') { $ic = $Matches[1] }
        $out += [PSCustomObject]@{ name = [string]$_.DisplayName; icon = $ic; install = [string]$_.InstallLocation }
      }
    }
  } catch {}
}
ConvertTo-Json -InputObject $out -Compress
`;
  try {
    const txt = await runPowerShell(script, { timeoutMs: 18000 });
    const arr = JSON.parse(txt || '[]');
    const list = Array.isArray(arr) ? arr : [arr];
    uninstallCache = { at: Date.now(), list };
    return list;
  } catch {
    return uninstallCache.list || [];
  }
}

function cleanProductName(raw, baseName = '') {
  let s = String(raw || '').trim();
  if (!s) return '';
  s = s.replace(/\.exe$/i, '').trim();
  if (!s || /^(electron|electron app|chromium|chrome|microsoft edge|msedge|windows|microsoft|default app)$/i.test(s)) return '';
  if (s.length > 64 || /[\\/]/.test(s)) return '';
  return s;
}

// 非 Electron 软件从快捷方式/exe 名同步推一个可读显示名（用于没有 package.json 的 CEF / 原生壳软件）
function isSharedOrUnsuitableExe(exePath) {
  if (!exePath) return true;
  const b = path.basename(exePath).toLowerCase();
  return SHARED_GENERIC_EXES.has(b) || EXCLUDE_TARGET_EXES.test(b);
}

// 在 exeIndex 中为一个用户数据目录匹配最贴切的真实程序 exe 与自报身份
function findBestExeInfoForFolder(exeInfos, { folder, effectiveFolder, brandSlug, processExePath, byExePath }) {
  if (processExePath) {
    const direct = byExePath.get(normKey(processExePath));
    if (direct) return { info: direct, score: 200 };
  }
  const folderKeys = new Set([
    normCompact(folder),
    normCompact(effectiveFolder),
    normCompact(extractBrandSegment(folder)),
    normCompact(extractBrandSegment(effectiveFolder)),
  ].filter(Boolean));
  const folderBrand = brandSlugFromString(effectiveFolder);
  const dotSegs = new Set();
  for (const s of [folder, effectiveFolder]) {
    for (const seg of String(s || '').split('.')) {
      const low = seg.toLowerCase();
      const ck = normCompact(seg);
      if (ck.length >= 3 && !TLD_SEGMENTS.has(low) && !BRAND_STOP_TOKENS.has(low)) dotSegs.add(ck);
    }
  }
  let best = null;
  let bestScore = 0;

  for (const info of exeInfos) {
    let s = 0;
    const keys = [info.prodKey, info.pkgKey, info.shortKey, info.baseKey, info.peProdKey, info.dataFolderKey].filter(k => k && k.length >= 2);
    for (const fk of folderKeys) {
      if (fk.length < 2) continue;
      for (const k of keys) {
        if (fk === k) s = Math.max(s, 95);
        else if (fk.length >= 6 && k.length >= 6 && (fk.startsWith(k) || k.startsWith(fk))) s = Math.max(s, 58);
      }
    }
    // 反向域名任意非通用分段命中产品名/包名/exe 主名（如 com.quillforge.nebula 的中间段 quillforge 对应 QuillForge.exe）
    const dk = [
      info.prodKey, info.shortKey, info.baseKey, normCompact(info.brand),
      (info.pkgKey && !['desktop', 'app', 'client', 'electron'].includes(info.pkgKey)) ? info.pkgKey : '',
    ].filter(k => k && k.length >= 3);
    for (const seg of dotSegs) {
      if (dk.includes(seg)) s = Math.max(s, 86);
    }
    if (info.companyCore && info.companyCore.length >= 4 && dotSegs.has(info.companyCore)) s = Math.max(s, 72);
    if (info.brand && isUsableBrandSlug(info.brand)) {
      if (folderBrand && folderBrand === info.brand) s = Math.max(s, 80);
      else if (brandSlug && brandSlug === info.brand) s = Math.max(s, 75);
    }
    // 反向域名核心段与包名一致（如 co.anomaly.opencode 的 opencode 对应 pkg.name = opencode）
    const segCompact = normCompact(extractBrandSegment(effectiveFolder));
    if (segCompact.length >= 3 && (segCompact === info.pkgKey || segCompact === info.prodKey || segCompact === info.baseKey)) s = Math.max(s, 92);
    if (s > 0 && info.priorityBoost) s += info.priorityBoost;
    if (s > bestScore) {
      bestScore = s;
      best = info;
    }
  }
  return bestScore >= 55 ? { info: best, score: bestScore } : null;
}

async function buildExeIndex({ shortcuts = [], procs = [], processHints = new Map(), localAppData = '', appData = '', programsRoots = [], includeUninstall = false, forceMetadata = false, extraExes = [] }) {
  const pathMap = new Map(); // normKey -> { path, fromShortcut, fromRunning, fromUninstallName }
  const addPath = (p, flags = {}) => {
    if (!p || typeof p !== 'string') return;
    p = p.trim().replace(/^"|"$/g, '');
    if (!/\.exe$/i.test(p) || EXCLUDE_TARGET_EXES.test(path.basename(p))) return;
    const k = normKey(p);
    if (!fs.existsSync(p)) return;
    const prev = pathMap.get(k);
    if (prev) {
      prev.fromShortcut = prev.fromShortcut || Boolean(flags.fromShortcut);
      prev.fromRunning = prev.fromRunning || Boolean(flags.fromRunning);
      if (flags.label) prev.labels.add(flags.label);
      if (flags.uninstallName) prev.uninstallName = flags.uninstallName;
      return;
    }
    pathMap.set(k, { path: p, fromShortcut: Boolean(flags.fromShortcut), fromRunning: Boolean(flags.fromRunning), labels: new Set(flags.label ? [flags.label] : []), uninstallName: flags.uninstallName || '' });
  };

  for (const s of shortcuts || []) if (s && s.target) addPath(s.target, { fromShortcut: true, label: s.name });
  for (const h of (processHints || new Map()).values()) addPath(h.exePath, { fromRunning: true });
  for (const p of procs || []) {
    const ep = p && p.ExecutablePath;
    if (!ep || /^c:\\windows\\/i.test(ep)) continue;
    const base = path.basename(ep);
    if (EXCLUDE_TARGET_EXES.test(base)) continue;
    // 只把 Electron 应用的运行进程纳入自报元数据，避免把几百个系统进程全查一遍 VersionInfo
    if (findResourcesDirs(ep).some(r => fs.existsSync(path.join(r, 'app.asar')) || fs.existsSync(path.join(r, 'app', 'package.json')))) {
      addPath(ep, { fromRunning: true });
    }
  }
  for (const p of extraExes || []) addPath(p, { fromShortcut: true });

  // 扫描标准安装目录（NSIS 的 ...\Programs\<App>\<App>.exe、安装版 Program Files、Squirrel app-x.y.z 目录）
  for (const root of programsRoots || []) {
    if (!root || !fs.existsSync(root)) continue;
    const candidateDirs = [root];
    for (const sub of safeDirs(root)) {
      candidateDirs.push(sub);
      for (const sub2 of safeDirs(sub)) {
        if (/^app-[\d.]+$/i.test(path.basename(sub2))) candidateDirs.push(sub2);
      }
    }
    for (const d of candidateDirs) {
      // 快速过滤非 Electron 目录：只看有 resources\app.asar 或 resources\app\package.json 的目录
      const isEl = fs.existsSync(path.join(d, 'resources', 'app.asar')) || fs.existsSync(path.join(d, 'resources', 'app', 'package.json'));
      if (!isEl) continue;
      for (const exe of safeExeFiles(d)) addPath(exe, {});
    }
  }

  let uninstallApps = [];
  if (includeUninstall) {
    try { uninstallApps = await queryUninstallApps(forceMetadata); } catch { uninstallApps = []; }
    for (const u of uninstallApps) {
      if (u && u.icon) addPath(u.icon, { uninstallName: u.name });
    }
  }

  const allPaths = [...pathMap.values()];
  const viMap = await getVersionInfoForPaths(allPaths.map(x => x.path), forceMetadata);

  const byExePath = new Map();
  const byUninstallKey = [];
  const infos = [];
  for (const rec of allPaths) {
    const em = readElectronMeta(rec.path);
    const vi = viMap[normKey(rec.path)] || {};
    const baseNoExt = path.basename(rec.path).replace(/\.exe$/i, '');
    const peProd = cleanProductName(vi.productName, baseNoExt);
    const peDesc = cleanProductName(vi.fileDescription, baseNoExt);
    const uninstallProd = cleanProductName(rec.uninstallName ? rec.uninstallName.split(/[-–—|]/)[0].trim() : '', baseNoExt);
    const productName = (em.productName && cleanProductName(em.productName, baseNoExt)) || peProd || em.shortName || '';
    const shortName = em.shortName || '';
    const pkgClean = em.barePkgName && !/^(desktop|app|client|electron)$/i.test(em.barePkgName) ? em.barePkgName : (em.scopeName || em.barePkgName || '');

    const info = {
      ...em,
      vi,
      productName: productName || '',
      shortName,
      peDesc,
      uninstallProd,
      companyCore: companyCoreToken(em.author || vi.companyName || em.scopeName || ''),
      labels: [...rec.labels],
      baseKey: normCompact(baseNoExt),
      prodKey: normCompact(productName),
      shortKey: normCompact(shortName),
      pkgKey: normCompact(pkgClean || em.pkgName),
      peProdKey: normCompact(peProd),
      dataFolderKey: normCompact(em.dataFolderName),
      brand: '',
      priorityBoost: (rec.fromRunning ? 6 : 0) + (rec.fromShortcut ? 4 : 0),
    };
    info.brand = brandSlugFromString(productName || shortName || pkgClean || peProd || rec.uninstallName || '');
    byExePath.set(normKey(rec.path), info);
    infos.push(info);
    if (rec.uninstallName) byUninstallKey.push({ key: normCompact(rec.uninstallName), info });
  }

  return { infos, byExePath, uninstallEntries: byUninstallKey };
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

  const exeNameHints = (meta.exeNameHints || []).map(s => s.toLowerCase());
  const keywords = (meta.keywords || (meta.keyword ? [meta.keyword] : [])).map(k => k.toLowerCase()).filter(Boolean);
  const compactFolder = normCompact(appFolderName);
  if (!keywords.length && compactFolder.length >= 2) keywords.push(compactFolder);
  const excludeKeywords = (meta.excludeKeywords || []).map(k => k.toLowerCase()).filter(Boolean);
  const aliases = [meta.name, friendlyName, ...(meta.friendlyAliases || [])].filter(Boolean).map(a => String(a).toLowerCase());
  const candidates = [];

  for (const s of shortcuts || []) {
    if (!s || !s.target || !fs.existsSync(s.target)) continue;
    const label = String(s.name || '').toLowerCase();
    const targetBase = path.basename(s.target || '').toLowerCase();
    if (EXCLUDE_TARGET_EXES.test(targetBase) || /uninstall|卸载/.test(label)) continue;
    const scoreStr = label + ' ' + targetBase;
    if (excludeKeywords.some(k => label.includes(k) || (targetBase.includes(k) && !keywords.some(kw => label.includes(kw))))) continue;
    let score = 0;
    if (exeNameHints.includes(targetBase)) score += 40;
    for (const k of keywords) {
      if (label.includes(k)) score += 16;
      else if (scoreStr.includes(k)) score += 10;
    }
    for (const al of aliases) {
      if (al && label === al) score += 14;
      else if (al && label.includes(al)) score += 8;
      else if (al && scoreStr.includes(al)) score += 4;
    }
    const compactTargetBase = normCompact(targetBase.replace(/\.exe$/i, ''));
    if (compactFolder.length >= 2 && compactTargetBase === compactFolder) score += 24;
    if (folderLower.length >= 4 && label.includes(folderLower.slice(0, Math.min(6, folderLower.length)))) score += 4;
    if (/launcher\.exe$/.test(targetBase)) score -= 4;
    if (score > 0) candidates.push({ score, target: s.target });
  }
  if (!candidates.length) return null;
  candidates.sort((a, b) => b.score - a.score);
  return candidates[0].target;
}

function defaultIgnoredEntry(entry, folder, { isAiFolder = true, forcedVisible = false } = {}) {
  const part = entry.partName || '';
  if (NON_AI_FOLDER.has(String(folder || '').toLowerCase()) && !forcedVisible) return true;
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

function cleanVariantLabel(entry, meta = {}, groupMeta = {}) {
  if (entry.isRootSession) return '默认会话';
  if (entry.profileDir === 'Default') return meta.tagHint || '内置浏览器';
  if (entry.profileDir && entry.profileDir !== 'Default') {
    const pn = entry.profileName || '';
    return (pn && !/^[a-z]+\s+profile$/i.test(pn) && !/sandbox|your chrome|person \d+/i.test(pn)) ? pn : entry.profileDir;
  }
  const partName = entry.partName || '';
  if (!partName) return '内置浏览器';
  if (groupMeta.variantHint) return groupMeta.variantHint;
  if (groupMeta.preferredPart && partName === groupMeta.preferredPart) return '内置浏览器';
  if (/browser/i.test(partName)) return '内置浏览器';
  if (/agent/i.test(partName)) return 'Agent 浏览器';
  if (/webview|genie/i.test(partName)) return '网页视图';
  if (/crawler/i.test(partName)) return '网页会话';
  try { return decodeURIComponent(partName).slice(0, 40); } catch { return partName.slice(0, 40); }
}

// 从运行中进程命令行提取自定义 --user-data-dir / --root-cache-path / --profile-dir / --data-dir（便携版、绿色版、AI 独立拉起的浏览器配置）
function extractUserDataDirsFromProcesses(procs) {
  const hints = new Map();
  for (const p of procs || []) {
    const cmd = String(p?.CommandLine || '');
    if (!cmd || /login-hub|ui-shell|capture-profile/i.test(cmd)) continue;
    const rx = /--(?:user-data-dir|root-cache-path|profile-dir|data-dir)(?:=|\s+)"([^"]+)"|--(?:user-data-dir|root-cache-path|profile-dir|data-dir)(?:=|\s+)([^"\s]+)/gi;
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

function isSystemWebView2Path(dir) {
  const s = String(dir || '');
  return /\\Packages\\(Microsoft|Windows)/i.test(s) || /MicrosoftWindows\./i.test(s) || /\\ui-shell(\\|$)/i.test(s);
}

function collectAppDirsToScan({ appData, localAppData, packagesRoot, extraScanRoots, processHints, extraUserDataDirs = [] }) {
  const appDirs = [];
  const forcedAppDirs = new Set();
  const seen = new Set();
  const pushAppDir = (d, forced = false) => {
    if (!d) return;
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

  // 应用商店（MSIX/UWP）应用：不再靠名字名单强行置顶，而是把非微软/非系统包的 Chromium 目录作为普通候选纳入，统一走 AI 特征打分
  const packageMetaByDir = new Map();
  if (packagesRoot) {
    for (const pkg of safeDirs(packagesRoot)) {
      const pkgName = path.basename(pkg);
      const basePkg = pkgName.split('_')[0];
      if (NON_AI_PACKAGE.test(pkgName) || isSystemWebView2Path(pkg)) continue;
      for (const cand of [
        path.join(pkg, 'LocalCache', 'Roaming'),
        path.join(pkg, 'LocalCache', 'Local'),
        path.join(pkg, 'LocalState'),
      ]) {
        if (!fs.existsSync(cand)) continue;
        if (path.basename(cand).toLowerCase() === 'localstate' && fs.existsSync(path.join(cand, 'Local State'))) {
          pushAppDir(cand, false);
          packageMetaByDir.set(normKey(cand), basePkg);
        } else {
          pushAppDir(cand, false);
          packageMetaByDir.set(normKey(cand), basePkg);
          for (const sub of safeDirs(cand)) {
            pushAppDir(sub, false);
            packageMetaByDir.set(normKey(sub), basePkg);
          }
        }
      }
    }
  }

  for (const extra of extraScanRoots || []) {
    if (!extra || !fs.existsSync(extra)) continue;
    pushAppDir(extra, true);
    for (const sub of safeDirs(extra)) pushAppDir(sub, true);
  }

  // 运行中进程的 --user-data-dir 只作为「补充候选路径」帮助发现非标准位置的 AI，
  // 绝不强制 visible（否则 Windows 系统 WebView2、磁盘工具、缩放工具等 WebView2 缓存会混进首页）。
  for (const hint of (processHints || new Map()).values()) {
    const dir = hint.dir;
    if (!fs.existsSync(dir) || isSystemWebView2Path(dir)) continue;
    const base = path.basename(dir).toLowerCase();
    const parent = path.basename(path.dirname(dir));
    const appDir = /^(user data|ebwebview|profile|userdata|session)$/.test(base) && parent ? path.dirname(dir) : dir;
    pushAppDir(appDir, false);
    pushAppDir(dir, false);
  }

  for (const d of extraUserDataDirs) pushAppDir(d, false);
  return { appDirs, forcedAppDirs, packageMetaByDir };
}

// 并查集：把同一个软件的不同物理目录/分区/内核合并到同一个 groupKey（物理 target id 不变，开关和待生效队列完全保留）
class UnionFind {
  constructor() { this.parent = new Map(); }
  find(x) {
    if (!this.parent.has(x)) { this.parent.set(x, x); return x; }
    let r = x;
    while (this.parent.get(r) !== r) r = this.parent.get(r);
    let cur = x;
    while (this.parent.get(cur) !== cur) { const next = this.parent.get(cur); this.parent.set(cur, r); cur = next; }
    return r;
  }
  union(a, b) {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra !== rb) this.parent.set(rb, ra);
  }
}

function pickGroupPresentation(members, clusterMeta) {
  // 1. 组键：优先显式 group 覆盖，其次成员共享的品牌 slug
  const curatedCounts = new Map();
  for (const m of members) {
    const cg = clusterMeta.get(m.id)?.curatedGroup;
    if (cg) curatedCounts.set(cg, (curatedCounts.get(cg) || 0) + 1);
  }
  let finalGroupKey = '';
  let curatedWinner = '';
  if (curatedCounts.size) {
    const sorted = [...curatedCounts.entries()].sort((a, b) => (b[1] - a[1]) || a[0].localeCompare(b[0]));
    curatedWinner = sorted[0][0];
    finalGroupKey = slugifyKey(curatedWinner) || 'group-' + shortHash(members[0].id);
  }

  // 2. 组名：优先 curated groupName -> 软件自报 productName -> PE ProductName -> 简洁 meta.name -> 目录名
  const curatedNameOf = m => {
    if (curatedWinner) {
      const cm = clusterMeta.get(m.id)?.curatedGroup;
      if (cm === curatedWinner) return m.curatedGroupName || m.curatedName || '';
    }
    return '';
  };
  let finalGroupName = '';
  const fromCurated = members.map(curatedNameOf).filter(Boolean);
  if (fromCurated.length) {
    finalGroupName = fromCurated.sort((a, b) => a.length - b.length || a.localeCompare(b))[0];
  }

  const nameCandidates = [];
  for (const m of members) {
    const info = clusterMeta.get(m.id)?.exeInfo;
    if (info?.productName) nameCandidates.push(info.productName);
    else if (m.exeProductName) nameCandidates.push(m.exeProductName);
  }
  if (!finalGroupName && nameCandidates.length) {
    const freq = new Map();
    for (const n of nameCandidates) freq.set(n, (freq.get(n) || 0) + 1);
    finalGroupName = [...freq.entries()].sort((a, b) => (b[1] - a[1]) || (a[0].length - b[0].length))[0][0];
  }
  if (!finalGroupName) {
    const metaNames = members.map(m => m.curatedName).filter(Boolean);
    if (metaNames.length) finalGroupName = metaNames.sort((a, b) => a.length - b.length)[0];
  }
  if (!finalGroupName) {
    // 选一个最干净、最短的目录名来展示（避免拿 LocalState / browser-profile-xxx 当软件名）
    const folderNames = members.map(m => m.displayFolderName || m.folderName).filter(f => f && !/^(localstate|session|user data|userdata|ebwebview)$/i.test(f));
    const chosenFolder = (folderNames.length ? folderNames : [members[0].folderName]).sort((a, b) => a.length - b.length)[0];
    finalGroupName = humanizeFolderName(String(chosenFolder || '').replace(/^\.+/, ''));
  }

  if (!finalGroupKey) {
    const brandCounts = new Map();
    for (const m of members) {
      const b = clusterMeta.get(m.id)?.brandSlug;
      if (isUsableBrandSlug(b)) brandCounts.set(b, (brandCounts.get(b) || 0) + 1);
    }
    if (brandCounts.size) {
      const bestBrand = [...brandCounts.entries()].sort((a, b) => (b[1] - a[1]) || (a[0].length - b[0].length) || a[0].localeCompare(b[0]))[0][0];
      finalGroupKey = bestBrand;
    } else {
      const ids = members.map(m => m.id).sort();
      finalGroupKey = 'grp_' + shortHash(ids[0]);
    }
  }
  return { finalGroupKey, finalGroupName };
}

// 可读的下拉分区标签去重：绝不暴露「（362f）」这类哈希尾缀，优先用子目录名/目录位置，仍重名时用（2）（3）编号
function disambiguateVariantLabels(nextTargets, appData, localAppData) {
  const buckets = new Map();
  for (const t of Object.values(nextTargets)) {
    if (t.ignored || t.custom) continue;
    const k = `${t.groupKey}|${t.variantLabel}`;
    if (!buckets.has(k)) buckets.set(k, []);
    buckets.get(k).push(t);
  }
  const normRootApp = normKey(appData || '');
  const normRootLocal = normKey(localAppData || '');
  for (const list of buckets.values()) {
    if (list.length < 2) continue;
    const sorted = [...list].sort((a, b) => String(a.cookieDb).localeCompare(String(b.cookieDb)));
    const baseLabel = sorted[0].variantLabel;
    const getHints = t => {
      const hints = [];
      const cleanSub = t.subLabel && !/^browser-profile-/i.test(t.subLabel) ? t.subLabel : (t.subLabel ? t.subLabel.replace(/^browser-profile-/i, '浏览器配置 ') : '');
      if (cleanSub && cleanSub.length <= 40) hints.push(cleanSub);
      if (/[\\/]Packages[\\/]/i.test(t.cookieDb)) hints.push('商店包');
      else if (normRootApp && normKey(t.appDir).startsWith(normRootApp + '\\')) hints.push('Roaming 目录');
      else if (normRootLocal && normKey(t.appDir).startsWith(normRootLocal + '\\')) hints.push('Local 目录');
      else hints.push('自定义目录');
      if (t.folderName && slugifyKey(t.folderName) !== slugifyKey(t.groupName)) {
        hints.push(humanizeFolderName(String(t.folderName || '').replace(/^\.+/, '')));
      }
      return [...new Set(hints.filter(Boolean))];
    };
    const allHints = sorted.map(getHints);
    const assigned = new Array(sorted.length).fill('');
    for (let hIdx = 0; hIdx < 4; hIdx++) {
      const counts = new Map();
      for (let i = 0; i < sorted.length; i++) {
        if (assigned[i]) continue;
        const h = allHints[i][hIdx];
        if (h) counts.set(h, (counts.get(h) || 0) + 1);
      }
      for (let i = 0; i < sorted.length; i++) {
        if (assigned[i]) continue;
        const h = allHints[i][hIdx];
        if (h && counts.get(h) === 1) assigned[i] = h;
      }
    }
    // 剩余仍重名的按路径排序编号（2）（3）…
    const tailGroups = new Map();
    for (let i = 0; i < sorted.length; i++) {
      if (assigned[i]) continue;
      const key = allHints[i].slice(0, 2).join('|');
      if (!tailGroups.has(key)) tailGroups.set(key, []);
      tailGroups.get(key).push(i);
    }
    for (const idxs of tailGroups.values()) {
      idxs.forEach((idx, n) => {
        assigned[idx] = n === 0 ? (allHints[idx][1] || allHints[idx][0] || '目录') : `${allHints[idx][1] || allHints[idx][0] || '目录'} ${n + 1}`;
      });
    }
    // 兜底确保最终标签在组内唯一
    const usedLabels = new Set();
    sorted.forEach((t, i) => {
      let lbl = assigned[i] || (i === 0 ? '' : String(i + 1));
      let candidate = lbl ? `${baseLabel}（${lbl}）` : baseLabel;
      let n = 2;
      while (usedLabels.has(candidate)) candidate = `${baseLabel}（${lbl || '配置'} ${n++}）`;
      usedLabels.add(candidate);
      t.variantLabel = candidate;
      if (!t.customName) t.name = `${t.groupName} · ${candidate}`;
    });
  }
}

async function scanTargets(state, opts = {}) {
  const env = opts.env || process.env;
  const appData = opts.appData !== undefined ? opts.appData : env.APPDATA;
  const localAppData = opts.localAppData !== undefined ? opts.localAppData : env.LOCALAPPDATA;
  const isDefaultAppData = opts.appData === undefined && opts.localAppData === undefined;
  // 仅在真实默认环境（或测试显式传入）时扫描用户主目录隐藏配置与 ProgramData；测试使用临时 appData 时不会误扫本机真实数据
  const homeDir = opts.homeDir !== undefined ? opts.homeDir : (isDefaultAppData ? (env.USERPROFILE || env.HOME || os.homedir()) : '');
  const programData = opts.programData !== undefined ? opts.programData : (isDefaultAppData ? (env.ProgramData || env.PROGRAMDATA || 'C:\\ProgramData') : '');
  const packagesRoot = opts.packagesRoot !== undefined ? opts.packagesRoot : (localAppData ? path.join(localAppData, 'Packages') : null);
  const shortcuts = opts.shortcuts !== undefined ? opts.shortcuts : await loadShortcutApps(Boolean(opts.forceShortcutReload));

  let procs = opts.procs || null;
  if (!procs && !opts.skipProcessRoots) {
    try {
      const processCtl = require('./processCtl');
      procs = await processCtl.listProcesses(false);
    } catch { procs = []; }
  }
  let processHints = opts.processHints;
  if (!processHints) {
    processHints = (!opts.skipProcessRoots && procs) ? extractUserDataDirsFromProcesses(procs) : new Map();
  }

  const scanInstallDirs = opts.scanInstallDirs !== undefined ? Boolean(opts.scanInstallDirs) : isDefaultAppData;
  let programsRoots = opts.programsRoots;
  if (programsRoots === undefined) {
    programsRoots = scanInstallDirs ? [
      localAppData ? path.join(localAppData, 'Programs') : '',
      env.ProgramFiles || 'C:\\Program Files',
      env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)',
    ].filter(Boolean) : [];
  }
  const includeUninstall = opts.includeUninstall !== undefined ? Boolean(opts.includeUninstall) : scanInstallDirs;

  // 构建软件自报元数据索引（失败绝不阻断扫描）
  let exeIndex = { infos: [], byExePath: new Map() };
  try {
    exeIndex = await buildExeIndex({
      shortcuts,
      procs: procs || [],
      processHints,
      localAppData,
      appData,
      programsRoots,
      includeUninstall,
      forceMetadata: Boolean(opts.forceMetadataReload),
      extraExes: opts.extraExes || [],
    });
  } catch {}

  // 依据每个 Electron 软件自报的 productName / name 直接推导默认 userData 目录位置（Electron 的 userData 默认就是 appData\app.name）
  const extraUserDataDirs = [];
  const dirExeHintMap = new Map();
  const topLevelCache = new Map();
  const getTopDirs = root => {
    const k = normKey(root);
    if (!topLevelCache.has(k)) topLevelCache.set(k, safeDirs(root || ''));
    return topLevelCache.get(k);
  };
  for (const info of exeIndex.infos) {
    if (!info.isElectron) continue;
    const names = [...new Set([info.productName, info.shortName, info.barePkgName, info.pkgName, info.peProdKey && info.vi?.productName, info.dataFolderName]
      .filter(n => n && typeof n === 'string' && !/[\\/:*?"<>|]/.test(n) && n.length <= 80))];
    for (const n of names) {
      for (const baseRoot of [appData, localAppData].filter(Boolean)) {
        const direct = path.join(baseRoot, n);
        for (const cand of [direct, path.join(direct, 'User Data')]) {
          const ls = path.join(cand, 'Local State');
          if (!fs.existsSync(ls)) continue;
          extraUserDataDirs.push(cand);
          dirExeHintMap.set(normKey(cand), info);
        }
        // 大小写/标点轻微差异的同名目录匹配（如 productName "Cherry Studio" 对应实际目录 "cherry-studio"）
        const targetCompact = normCompact(n);
        if (targetCompact.length >= 2) {
          for (const actual of getTopDirs(baseRoot)) {
            const b = path.basename(actual);
            if (b.toLowerCase().includes('login-hub')) continue;
            if (normCompact(b) === targetCompact) {
              if (fs.existsSync(path.join(actual, 'Local State'))) {
                extraUserDataDirs.push(actual);
                dirExeHintMap.set(normKey(actual), info);
              }
              for (const sub of safeDirs(actual)) {
                if (fs.existsSync(path.join(sub, 'Local State')) && /^(user data|ebwebview|session|userdata)$/i.test(path.basename(sub))) {
                  extraUserDataDirs.push(sub);
                  dirExeHintMap.set(normKey(sub), info);
                }
              }
            }
          }
        }
      }
    }
  }

  // 其他电脑上的 AI 不一定把数据放在 AppData\Roaming / Local 顶层：补扫
  // 1) 用户主目录隐藏配置（~/.workbuddy/app/session、~/.config/<app>、~/.local/share/<app> 等）
  // 2) ProgramData 下应用目录
  // 3) 便携版 exe 同目录 / data / userdata / profile 子目录
  const looseScanRoots = new Set();
  const addLooseRoot = d => {
    if (!d) return;
    const key = normKey(d);
    if (looseScanRoots.has(key)) return;
    try { if (!fs.existsSync(d) || !fs.statSync(d).isDirectory()) return; } catch { return; }
    looseScanRoots.add(key);
    extraUserDataDirs.push(d);
  };
  for (const d of collectHomeProfileAppDirs(homeDir)) addLooseRoot(d);
  for (const d of collectProgramDataAppDirs(programData)) addLooseRoot(d);
  for (const d of collectExeAdjacentDataDirs(exeIndex.infos, dirExeHintMap)) addLooseRoot(d);

  const prevTargets = state.data.targets || {};
  const candidates = new Map();
  const physicalOwner = new Map();
  const clusterMeta = new Map();
  const extraScanList = opts.extraScanRoots || state.data.settings?.extraScanRoots || [];
  const { appDirs, forcedAppDirs, packageMetaByDir } = collectAppDirsToScan({
    appData,
    localAppData,
    packagesRoot,
    extraScanRoots: extraScanList,
    processHints,
    extraUserDataDirs,
  });

  const extraNorm = new Set(extraScanList.map(normKey));

  // 从候选目录名里找可能的运行进程 exe（主进程，非 --type= 子进程，非 WebView2 运行时本体）
  const findProcessExeForDir = lsDir => {
    for (const h of (processHints || new Map()).values()) {
      if (normKey(h.dir) !== normKey(lsDir) && normKey(h.dir) !== normKey(path.dirname(lsDir))) continue;
      if (!h.isMainProcess || !h.exePath || isSharedOrUnsuitableExe(h.exePath)) continue;
      return h.exePath;
    }
    for (const p of procs || []) {
      if (!p || !p.ExecutablePath || /--type=/.test(String(p.CommandLine || ''))) continue;
      if (isSharedOrUnsuitableExe(p.ExecutablePath)) continue;
      if (normKey(p.CommandLine).includes(normKey(lsDir))) return p.ExecutablePath;
    }
    return '';
  };

  const homeWbNorm = homeDir ? normKey(path.join(homeDir, '.workbuddy')) : '';
  for (const appDir of appDirs) {
    const folder = path.basename(appDir);
    const folderKey = folder.toLowerCase().replace(/^\.+/, '');
    if (folder.toLowerCase().includes('login-hub')) continue;
    const meta = (homeWbNorm && (normKey(appDir) === homeWbNorm || normKey(appDir).startsWith(homeWbNorm + '\\')))
      ? WORKBUDDY_HOME_META
      : (APP_NAME_MAP[folder.toLowerCase()] || APP_NAME_MAP[folderKey] || {});
    const loose = looseScanRoots.has(normKey(appDir));

    for (const lsInfo of findLocalStateDirs(appDir, loose ? 3 : 2, { allowLoose: loose })) {
      if (isSystemWebView2Path(lsInfo.dir)) continue;
      const lsBase = path.basename(lsInfo.dir).toLowerCase();
      let effectiveAppDir = appDir;
      let effectiveFolder = folder;
      let displayFolderName = folder;
      if (lsBase === 'localstate') {
        // MSIX 包的 ...\Packages\<PkgFamily>\LocalState
        effectiveAppDir = path.dirname(lsInfo.dir);
        const pkgBase = path.basename(effectiveAppDir).split('_')[0];
        effectiveFolder = pkgBase;
        displayFolderName = pkgBase;
      } else if (GENERIC_CONTAINER_DIR_RE.test(lsBase)) {
        const derived = deriveEffectiveAppDir(lsInfo.dir, appDir);
        if (normKey(derived) !== normKey(appDir)) {
          effectiveAppDir = derived;
          const derivedFolder = path.basename(derived);
          if (derivedFolder && derivedFolder.toLowerCase() !== folder.toLowerCase()) {
            effectiveFolder = derivedFolder;
            displayFolderName = derivedFolder;
          }
        }
      }

      const lsUnderWbHome = Boolean(homeWbNorm) && (normKey(lsInfo.dir) === homeWbNorm || normKey(lsInfo.dir).startsWith(homeWbNorm + '\\'));
      const effMeta = lsUnderWbHome
        ? WORKBUDDY_HOME_META
        : (APP_NAME_MAP[effectiveFolder.toLowerCase()] || APP_NAME_MAP[effectiveFolder.toLowerCase().replace(/^\.+/, '')] || meta);
      const groupMeta = effMeta.group ? effMeta : (meta.group ? meta : effMeta);
      const pkgHintName = packageMetaByDir.get(normKey(appDir)) || packageMetaByDir.get(normKey(lsInfo.dir)) || (lsBase === 'localstate' ? displayFolderName : '');

      const extraForced = extraNorm.has(normKey(appDir))
        || extraNorm.has(normKey(lsInfo.dir))
        || extraNorm.has(normKey(effectiveAppDir));
      const forcedByRoot = extraForced || forcedAppDirs.has(normKey(appDir));

      // 匹配软件自身 exe 与自报身份（package.json / product.json / VersionInfo）
      const procExe = findProcessExeForDir(lsInfo.dir);
      const dirHintInfo = dirExeHintMap.get(normKey(lsInfo.dir)) || dirExeHintMap.get(normKey(appDir)) || dirExeHintMap.get(normKey(effectiveAppDir));
      const bestMatch = dirHintInfo
        ? { info: dirHintInfo, score: 220 }
        : findBestExeInfoForFolder(exeIndex.infos, {
            folder, effectiveFolder,
            brandSlug: brandSlugFromString(effectiveFolder),
            processExePath: procExe,
            byExePath: exeIndex.byExePath,
          });

      const folderBrandSlug = brandSlugFromString(effectiveFolder);
      const descInfo = bestMatch?.info || null;
      const partAllow = (effMeta && effMeta.partitionAllow) || (meta && meta.partitionAllow) || null;
      const partitionNames = safeDirs(path.join(lsInfo.dir, 'Partitions')).map(d => path.basename(d)).filter(n => !partAllow || partAllow.test(n));
      const aiResult = scoreAiEvidence({
        folder: pkgHintName && (lsBase === 'localstate' || /^packages$/i.test(path.basename(path.dirname(appDir)))) ? pkgHintName : folder,
        productName: descInfo?.productName || '',
        pkgName: descInfo?.pkgName || '',
        description: [descInfo?.description, descInfo?.peDesc].filter(Boolean).join(' '),
        keywords: descInfo?.keywords || [],
        exeName: descInfo ? descInfo.baseName.replace(/\.exe$/i, '') : (procExe ? path.basename(procExe, '.exe') : ''),
        shortcutLabels: descInfo?.labels || [],
        partitionNames,
        meta: effMeta.name ? effMeta : (meta.name ? meta : null),
      });

      let isAiFolder = Boolean(meta.name || effMeta.name) || aiResult.isAi;
      if ((NON_AI_FOLDER.has(effectiveFolder.toLowerCase()) || NON_AI_FOLDER.has(folder.toLowerCase())) && !(meta.name || effMeta.name)) isAiFolder = false;
      // 「xxx.exe」目录或通用 webview2/localstate 壳目录是 WebView2 默认缓存壳，不是 AI 应用本体（除非用户显式加入 extraScanRoots）
      if ((/\.exe$/i.test(effectiveFolder) || NON_BROWSER_HINT_DIR.test(effectiveFolder) || lsBase === 'webview2') && !extraForced && !(meta.name || effMeta.name)) {
        isAiFolder = false;
      }

      // 解析主程序路径 exePath：保证 icon / 重启 / 进程匹配拿到的是宿主软件自己的 exe，而不是 WebView2 运行时
      let exePath = '';
      if (effMeta.name || meta.name) {
        const usedMeta = { ...(effMeta.name ? effMeta : meta) };
        const mFolder = effMeta.name ? effectiveFolder : folder;
        exePath = matchExeForApp(mFolder, usedMeta.name, shortcuts, localAppData, appData, usedMeta) || '';
        if (!exePath && bestMatch?.info && !isSharedOrUnsuitableExe(bestMatch.info.exePath)) exePath = bestMatch.info.exePath;
        if (!exePath && descInfo?.uninstallProd) {
          // 通过卸载信息兜底匹配（已包含在 bestMatch 中）
        }
      } else {
        if (bestMatch?.info && !isSharedOrUnsuitableExe(bestMatch.info.exePath)) exePath = bestMatch.info.exePath;
        if (!exePath && !isSharedOrUnsuitableExe(procExe)) exePath = procExe;
        if (!exePath) exePath = matchExeForApp(effectiveFolder, '', shortcuts, localAppData, appData, { keywords: [folderBrandSlug || effectiveFolder], name: humanizeFolderName(effectiveFolder) }) || '';
      }
      if (!isSharedOrUnsuitableExe(procExe) && !exePath) exePath = procExe;

      const peVi = (descInfo && descInfo.vi) || (exePath ? (exeIndex.byExePath.get(normKey(exePath))?.vi || viCache.get(normKey(exePath))?.vi || null) : null);
      const exeProductName = cleanProductName(descInfo?.productName || '', '') || cleanProductName(peVi?.productName || '', '') || '';
      const peDescOnly = descInfo?.peDesc || cleanProductName(peVi?.fileDescription || '', '');

      let appLabel = '';
      if (effMeta.name || meta.name) appLabel = (effMeta.name || meta.name);
      else if (descInfo?.productName) appLabel = descInfo.productName;
      else if (exeProductName) appLabel = exeProductName;
      else {
        // 尝试匹配卸载项里的软件显示名（对非 Electron 原生壳 AI 特别有用）
        const fCompact = normCompact(effectiveFolder);
        const unHit = (exeIndex.uninstallEntries || []).find(u => u.key && u.key.length >= 3 && (u.key === fCompact || u.info.baseKey === fCompact));
        appLabel = unHit ? unHit.info.uninstallProd : (peDescOnly || humanizeFolderName(String(displayFolderName || '').replace(/^\.+/, '')));
      }
      if (!appLabel) appLabel = humanizeFolderName(effectiveFolder) || effectiveFolder;

      // 品牌 slug：有自报身份优先用自报品牌，保证同一 exe 的不同目录归为一组
      const primaryBrandSlug = (descInfo?.brand && isUsableBrandSlug(descInfo.brand) ? descInfo.brand : '') || folderBrandSlug;

      const iconSource = (effMeta.exeHints || []).find(p => fs.existsSync(p))
        || (effMeta.exeHintsLocal || []).map(r => localAppData ? path.join(localAppData, r) : '').find(p => p && fs.existsSync(p))
        || exePath;

      for (const entry of collectCookieDbEntries(lsInfo.dir)) {
        const { partName, cookieDb, isRootSession } = entry;
        if (partAllow && (isRootSession || entry.profileDir || !partName || !partAllow.test(partName))) continue;
        const id = 't_' + shortHash(cookieDb.toLowerCase());
        const physKey = canonicalPath(cookieDb);

        if (physicalOwner.has(physKey)) {
          const prev = physicalOwner.get(physKey);
          const prevScore = (APP_NAME_MAP[prev.folderName.toLowerCase()] ? 2 : 0) + (!/[\\/]Packages[\\/]/i.test(prev.cookieDb) ? 2 : 0) + (prev.forcedVisible ? 1 : 0);
          const curScore = (effMeta.name ? 2 : 0) + (!/[\\/]Packages[\\/]/i.test(cookieDb) ? 2 : 0) + (forcedByRoot ? 1 : 0);
          if (prevScore >= curScore) continue;
          candidates.delete(prev.id);
        }

        const subName = path.basename(lsInfo.dir);
        let baseName = appLabel;
        if (!entry.profileDir && subName !== folder && !/^(session|userdata|user data|ebwebview|localstate)$/i.test(subName) && !/^browser-profile/i.test(subName)) {
          baseName = `${appLabel}（${subName}）`;
        }

        const name = partitionDisplayName(baseName, entry, effMeta);
        const hasExe = Boolean(exePath && fs.existsSync(exePath) && !/unins/i.test(exePath));
        const defaultIgnored = defaultIgnoredEntry(entry, effectiveFolder, { isAiFolder, forcedVisible: extraForced });
        const variantLabel = cleanVariantLabel(entry, effMeta, groupMeta);
        const relLsDir = path.relative(effectiveAppDir, lsInfo.dir).replace(/[\\/]+/g, '/');
        const subLabel = (relLsDir && relLsDir !== '.' && !/^(user data|session|userdata|ebwebview|localstate)$/i.test(relLsDir)) ? relLsDir : '';
        const curatedGroup = groupMeta.group || '';

        const item = {
          id,
          name,
          groupKey: curatedGroup || slugifyKey(primaryBrandSlug) || ('custom-folder-' + id.slice(-8)),
          groupName: (groupMeta.groupName || groupMeta.name || '') || appLabel,
          variantLabel,
          subLabel,
          preferredPart: groupMeta.preferredPart || '',
          cookieCount: safeCookieCount(cookieDb),
          folderName: effectiveFolder,
          displayFolderName,
          rootDir: lsInfo.dir,
          appDir: effectiveAppDir,
          userDataDir: lsInfo.dir,
          localStatePath: lsInfo.localStatePath,
          cookieDb,
          partition: isRootSession ? '' : partName,
          isRootSession,
          profileDir: entry.profileDir || '',
          exePath,
          exeProductName,
          iconSource,
          hasExe,
          offlinePreferred: Boolean(effMeta.offlinePreferred),
          processMatchMode: effMeta.processMatchMode || undefined,
          runtimeProcessNames: effMeta.runtimeProcessNames || undefined,
          offlineOnly: Boolean(effMeta.offlineOnly),
          defaultIgnored,
          forcedVisible: forcedByRoot,
          custom: false,
          curatedGroup,
          curatedGroupName: groupMeta.groupName || '',
          curatedName: effMeta.name || meta.name || '',
        };
        candidates.set(id, item);
        physicalOwner.set(physKey, item);
        clusterMeta.set(id, {
          curatedGroup,
          brandSlug: primaryBrandSlug,
          exeNorm: (exePath && !isSharedOrUnsuitableExe(exePath)) ? normKey(exePath) : '',
          exeInfo: descInfo,
        });
      }
    }
  }

  // 并查集归组：curated group、同一个真实主程序 exe、同一个非泛化品牌 slug 任一相同即归为同一个软件一行。
  // 注意：两个不同 curatedGroup（如 Qoder 与 Qoder CN）绝不通过 brand/exe 跨组串联；物理 target id 保持不变。
  const uf = new UnionFind();
  const nonCustomItems = [...candidates.values()].filter(t => !t.custom);
  for (const t of nonCustomItems) uf.find(t.id);
  const keyOwner = new Map();
  const linkKey = (key, id, curatedGroup) => {
    if (!key) return;
    if (keyOwner.has(key)) {
      const prev = keyOwner.get(key);
      if (!prev.curatedGroup || !curatedGroup || prev.curatedGroup === curatedGroup) uf.union(prev.id, id);
    } else {
      keyOwner.set(key, { id, curatedGroup: curatedGroup || '' });
    }
  };
  for (const t of nonCustomItems) {
    const cm = clusterMeta.get(t.id);
    if (!cm) continue;
    linkKey(cm.curatedGroup ? `cg:${cm.curatedGroup}` : '', t.id, cm.curatedGroup);
    linkKey(cm.exeNorm ? `exe:${cm.exeNorm}` : '', t.id, cm.curatedGroup);
    linkKey(isUsableBrandSlug(cm.brandSlug) ? `brand:${cm.brandSlug}` : '', t.id, cm.curatedGroup);
  }
  const components = new Map();
  for (const t of nonCustomItems) {
    const r = uf.find(t.id);
    if (!components.has(r)) components.set(r, []);
    components.get(r).push(t);
  }

  for (const members of components.values()) {
    const { finalGroupKey, finalGroupName } = pickGroupPresentation(members, clusterMeta);
    for (const m of members) {
      m.groupKey = finalGroupKey;
      m.groupName = finalGroupName;
      if (!m.customName) m.name = `${finalGroupName} · ${m.variantLabel}`;
    }
  }

  for (const ct of state.data.customTargets || []) {
    const mergedCt = {
      ...ct,
      groupKey: ct.groupKey || `custom:${ct.id}`,
      groupName: ct.customName ? ct.name : (ct.groupName || ct.name),
      variantLabel: ct.variantLabel || ct.partition || (ct.profileDir ? ct.profileDir : '默认会话'),
      cookieCount: safeCookieCount(ct.cookieDb),
      custom: true,
      defaultIgnored: Boolean(ct.ignored),
      hasExe: Boolean(ct.exePath && fs.existsSync(ct.exePath)),
      iconSource: ct.exePath,
    };
    delete mergedCt.displayFolderName;
    candidates.set(mergedCt.id, mergedCt);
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
    if (merged.customName && saved.name) merged.name = saved.name;
    for (const k of ['curatedGroup', 'curatedGroupName', 'curatedName', 'exeProductName', 'displayFolderName']) delete merged[k];
    nextTargets[t.id] = merged;
  }

  disambiguateVariantLabels(nextTargets, appData, localAppData);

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
    const exePath = matchExeForApp(folder, effMeta.name || folder, shortcuts, localAppData, appData, effMeta) || '';
    const em = exePath ? readElectronMeta(exePath) : null;
    const appLabel = effMeta.name || (em && (em.productName || em.shortName)) || humanizeFolderName(folder) || folder;
    const groupName = effMeta.groupName || effMeta.name || appLabel;
    const groupKey = effMeta.group || slugifyKey(brandSlugFromString(appLabel)) || undefined;
    for (const entry of entries) {
      const cookieDb = entry.cookieDb;
      const variantLabel = cleanVariantLabel(entry, effMeta, effMeta);
      const baseLabel = `${groupName} · ${variantLabel}`;
      found.push({
        lsDir: ls.dir,
        localStatePath: ls.localStatePath || (fs.existsSync(path.join(ls.dir, 'Local State')) ? path.join(ls.dir, 'Local State') : ''),
        folder,
        folderName: folder,
        appDir: effectiveAppDir,
        userDataDir: ls.dir,
        rootDir: ls.dir,
        appLabel: groupName,
        groupKey,
        groupName,
        variantLabel,
        name: baseLabel,
        cookieDb,
        partition: entry.isRootSession ? '' : entry.partName,
        isRootSession: entry.isRootSession,
        profileDir: entry.profileDir || '',
        offlinePreferred: Boolean(effMeta.offlinePreferred),
        processMatchMode: effMeta.processMatchMode || undefined,
        runtimeProcessNames: effMeta.runtimeProcessNames || undefined,
        offlineOnly: Boolean(effMeta.offlineOnly),
        defaultIgnored: defaultIgnoredEntry(entry, folder, { isAiFolder: true }),
        exePath,
        isDefaultPreferred: (!entry.profileDir && /^(default|webv)/i.test(entry.partName)) || /browser/i.test(entry.partName) || entry.profileDir === 'Default',
      });
    }
  }
  return { root, lsDirs, found };
}

function __clearDiscoveryCaches() {
  electronMetaCache.clear();
  viCache.clear();
  shortcutCache = { at: 0, list: [] };
  uninstallCache = { at: 0, list: [] };
}

module.exports = {
  scanTargets,
  findLocalStateDirs,
  collectCookieDbEntries,
  resolveManualTargetEntries,
  loadShortcutApps,
  matchExeForApp,
  APP_NAME_MAP,
  scoreAiEvidence,
  brandSlugFromString,
  readElectronMeta,
  readAsarJsonEntries,
  __clearDiscoveryCaches,
};
