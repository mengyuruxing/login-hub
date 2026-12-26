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
// 内置实测可用的 GitHub 加速镜像前缀（2026-12 实测 gh-proxy.com / ghproxy.net 支持 API、HTML 与 206 分片下载）；
// 所有经镜像下载的文件都必须与官方 SHA-256 摘要匹配，镜像本身不被信任为内容来源。
const DEFAULT_MIRRORS = ['https://gh-proxy.com/', 'https://ghproxy.net/'];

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

// ───────────────────────────── 镜像与 URL 安全校验 ─────────────────────────────

function isLoopbackHost(host) {
  const h = String(host || '').toLowerCase().replace(/^\[|\]$/g, '');
  return h === '127.0.0.1' || h === 'localhost' || h === '::1';
}

function isOfficialGithubHost(host) {
  const h = String(host || '').toLowerCase();
  return h === 'api.github.com' || h === 'github.com' || h === 'objects.githubusercontent.com'
    || h === 'release-assets.githubusercontent.com' || h.endsWith('.githubusercontent.com');
}

function isOfficialGithubUrl(url) {
  try {
    const u = new URL(String(url));
    return u.protocol === 'https:' && !u.username && !u.password && isOfficialGithubHost(u.hostname);
  } catch { return false; }
}

function assertTrustedGitHubUrl(url) {
  const u = new URL(String(url));
  if (u.protocol !== 'https:') throw new Error('更新源必须是 HTTPS');
  if (u.username || u.password) throw new Error('更新源地址不允许包含凭据');
  if (!isOfficialGithubHost(u.hostname)) throw new Error(`拒绝从非 GitHub 域名下载更新：${u.hostname}`);
  return u.toString();
}

// mirrorPref: 'auto'（自动选镜像） | 'official'（仅官方直连） | 自定义镜像前缀 URL
function normalizeMirrorPref(mirrorPref) {
  const raw = String(mirrorPref || 'auto').trim();
  if (!raw || raw === 'auto') return { mode: 'auto', prefix: '' };
  if (raw === 'official') return { mode: 'official', prefix: '' };
  const u = new URL(raw); // 非合法 URL 直接抛错
  const isLocalHttp = u.protocol === 'http:' && isLoopbackHost(u.hostname);
  if (u.protocol !== 'https:' && !isLocalHttp) throw new Error('自定义镜像必须是 HTTPS 地址');
  if (u.username || u.password) throw new Error('镜像地址不允许包含账号密码');
  if (isOfficialGithubHost(u.hostname)) return { mode: 'official', prefix: '' };
  let prefix = u.toString();
  if (!prefix.endsWith('/')) prefix += '/';
  return { mode: 'custom', prefix };
}

function activeMirrorPrefixes(mirrorPref) {
  const norm = normalizeMirrorPref(mirrorPref);
  if (norm.mode === 'official') return [];
  const list = norm.mode === 'custom' ? [norm.prefix, ...DEFAULT_MIRRORS] : [...DEFAULT_MIRRORS];
  return [...new Set(list)];
}

function buildDownloadCandidates(officialUrl, mirrorPref = 'auto') {
  const official = assertTrustedGitHubUrl(officialUrl);
  const norm = normalizeMirrorPref(mirrorPref);
  const prefixes = activeMirrorPrefixes(norm.mode === 'custom' ? norm.prefix : norm.mode);
  const list = [];
  const seen = new Set();
  const push = (url, label) => {
    if (seen.has(url)) return;
    seen.add(url);
    list.push({ url, label });
  };
  if (norm.mode === 'custom') {
    for (const p of prefixes) push(p + official, labelOfMirror(p));
    push(official, 'GitHub 官方直连');
  } else {
    push(official, 'GitHub 官方直连');
    for (const p of prefixes) push(p + official, labelOfMirror(p));
  }
  return list;
}

function labelOfMirror(prefix) {
  try {
    const host = new URL(prefix).hostname;
    if (isOfficialGithubHost(host)) return 'GitHub 官方直连';
    return host;
  } catch { return '镜像源'; }
}

function assertDownloadUrlAllowed(url, mirrorPref = 'auto') {
  const u = new URL(String(url));
  if (u.username || u.password) throw new Error('下载地址不允许包含凭据');
  if (u.protocol === 'https:' && isOfficialGithubHost(u.hostname)) return u.toString();
  const prefixes = activeMirrorPrefixes(mirrorPref);
  for (const p of prefixes) {
    if (u.toString().startsWith(p)) {
      if (u.protocol !== 'https:' && !isLoopbackHost(u.hostname)) throw new Error('镜像下载地址必须是 HTTPS');
      const rest = u.toString().slice(p.length);
      if (!rest.startsWith('https://github.com/') && !rest.startsWith('https://api.github.com/')) {
        throw new Error('镜像下载地址只允许指向 GitHub 官方 Release / API 路径');
      }
      return u.toString();
    }
  }
  throw new Error(`拒绝从未受信任的域名下载更新：${u.hostname}`);
}

// ───────────────────────────── 元数据多源解析（绕过 API 60次/小时 限流） ─────────────────────────────

function canonicalAssetUrl(tag, name) {
  return `https://github.com/${REPO}/releases/download/${encodeURIComponent(String(tag).replace(/^v/i, 'v'))}/${encodeURIComponent(name)}`;
}

function parseSha256Sums(text) {
  const map = new Map();
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = line.trim().match(/^([a-fA-F0-9]{64})\s+\*?(.+?)\s*$/);
    if (m) map.set(m[2].replace(/^\.\//, ''), m[1].toLowerCase());
  }
  return map;
}

// 解析 GitHub /releases/expanded_assets/<tag> HTML 片段：提取资产名、下载链接、sha256 摘要与大小
function parseExpandedAssetsHtml(html, tag) {
  const s = String(html || '');
  const hrefRe = /href="([^"]*\/releases\/download\/[^"]+)"/g;
  const matches = [];
  let m;
  while ((m = hrefRe.exec(s))) {
    const cleanHref = m[1].replace(/&amp;/g, '&');
    const parts = cleanHref.split('/');
    const name = decodeURIComponent(parts[parts.length - 1] || '');
    if (name) matches.push({ name, index: m.index });
  }
  const assets = [];
  const seen = new Set();
  for (let i = 0; i < matches.length; i++) {
    const { name, index } = matches[i];
    if (seen.has(name)) continue;
    const end = i + 1 < matches.length ? matches[i + 1].index : s.length;
    const block = s.slice(index, end);
    const shaM = block.match(/sha256:([a-f0-9]{64})/i);
    let size = 0;
    const sizeM = block.match(/>\s*([\d.]+)\s*(B|KB|MB|GB)\s*</i);
    if (sizeM) {
      const mult = { B: 1, KB: 1024, MB: 1024 ** 2, GB: 1024 ** 3 }[sizeM[2].toUpperCase()] || 1;
      size = Math.round(Number(sizeM[1]) * mult);
    }
    seen.add(name);
    assets.push({
      name,
      size,
      digest: shaM ? `sha256:${shaM[1].toLowerCase()}` : '',
      browser_download_url: canonicalAssetUrl(tag, name),
    });
  }
  return assets;
}

function extractTagFromLocation(locOrUrl) {
  const m = String(locOrUrl || '').match(/\/releases\/tag\/([^/?#]+)/);
  return m ? decodeURIComponent(m[1]) : '';
}

async function fetchJsonWithTimeout(url, { timeoutMs = 9000, fetchImpl } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const fn = fetchImpl || fetch;
    const res = await fn(url, {
      headers: { 'User-Agent': 'login-hub-updater', Accept: 'application/vnd.github+json' },
      redirect: 'follow',
      signal: ctrl.signal,
    });
    const txt = await res.text();
    if (!res.ok) {
      const err = new Error(res.status === 404 ? 'GitHub 上暂未找到正式发布的版本' : (res.status === 403 || res.status === 429 ? `GitHub API 限流或拒绝访问（HTTP ${res.status}）` : `GitHub HTTP ${res.status}`));
      err.status = res.status;
      throw err;
    }
    try { return JSON.parse(txt); } catch { throw new Error('返回的更新信息不是有效 JSON'); }
  } finally {
    clearTimeout(timer);
  }
}

function normalizeApiAssets(rel, tag) {
  return (Array.isArray(rel?.assets) ? rel.assets : []).map(a => ({
    name: String(a?.name || ''),
    size: Number(a?.size || 0),
    digest: expectedSha256FromAsset(a),
    browser_download_url: (a?.browser_download_url && isOfficialGithubUrl(a.browser_download_url)) ? a.browser_download_url : canonicalAssetUrl(tag, String(a?.name || '')),
  })).filter(a => a.name);
}

async function fetchHtmlTag(baseReleaseLatestUrl, { timeoutMs = 9000, fetchImpl } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const fn = fetchImpl || fetch;
    const res = await fn(baseReleaseLatestUrl, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; login-hub-updater)' }, redirect: 'manual', signal: ctrl.signal });
    const loc = res.headers?.get ? res.headers.get('location') : '';
    let tag = extractTagFromLocation(loc) || extractTagFromLocation(res.url);
    if (res.body?.cancel) await res.body.cancel().catch(() => {});
    if (!tag) {
      // 个别镜像已自动跟随跳转并返回 200 HTML，从 canonical / title 中提取
      const html = await fn(baseReleaseLatestUrl, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; login-hub-updater)' }, redirect: 'follow', signal: ctrl.signal }).then(r => r.text());
      const can = html.match(/<link[^>]+rel="canonical"[^>]+href="([^"]+)"/i);
      tag = extractTagFromLocation(can ? can[1] : '') || (html.match(/\/releases\/tag\/(v?\d+\.\d+\.\d+[^"'\s<]+)/) || [])[1] || '';
    }
    if (!tag) throw new Error('无法从 Release 页面解析最新版本号');
    return tag;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchHtmlExpandedAssets(baseExpandedUrl, tag, { timeoutMs = 9000, fetchImpl } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const fn = fetchImpl || fetch;
    const res = await fn(baseExpandedUrl, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; login-hub-updater)' }, redirect: 'follow', signal: ctrl.signal });
    const txt = await res.text();
    if (!res.ok) throw new Error(`Release 资产列表 HTTP ${res.status}`);
    const assets = parseExpandedAssetsHtml(txt, tag);
    if (!assets.length) throw new Error('Release 资产列表为空');
    return assets;
  } finally {
    clearTimeout(timer);
  }
}

// 多源并发拉取最新 Release 元数据 + 交叉核对 SHA-256：
// - 官方 GitHub API、官方 Release 网页（不受 API 60次/小时 限流影响）、镜像 API 同时并发，谁先有效用谁补充合并；
// - 选包 SHA-256 必须来自官方源一致结果，或 ≥2 个不同镜像主机交叉一致（或镜像与官方 SHA256SUMS 一致），绝不盲装。
async function resolveLatestRelease({ mirrorPref = 'auto', timeoutMs = 9000, fetchImpl } = {}) {
  const prefixes = activeMirrorPrefixes(mirrorPref);
  const tasks = [];

  tasks.push((async () => {
    const rel = await fetchJsonWithTimeout(LATEST_RELEASE_API, { timeoutMs, fetchImpl });
    const tag = String(rel.tag_name || '').trim();
    if (!tag) throw new Error('官方 API 返回空版本号');
    return { sourceKey: 'official-api', trust: 'official', mirrorHost: 'github.com', label: 'GitHub 官方接口', tag, htmlUrl: rel.html_url || RELEASES_PAGE, body: String(rel.body || ''), publishedAt: rel.published_at || '', assets: normalizeApiAssets(rel, tag) };
  })());

  tasks.push((async () => {
    const tag = await fetchHtmlTag(RELEASES_PAGE, { timeoutMs, fetchImpl });
    const base = `https://github.com/${REPO}/releases/expanded_assets/${encodeURIComponent(tag)}`;
    const assets = await fetchHtmlExpandedAssets(base, tag, { timeoutMs, fetchImpl });
    return { sourceKey: 'official-html', trust: 'official', mirrorHost: 'github.com', label: 'GitHub 官方网页', tag, htmlUrl: `https://github.com/${REPO}/releases/tag/${tag}`, body: '', publishedAt: '', assets };
  })());

  for (const p of prefixes) {
    const host = labelOfMirror(p);
    tasks.push((async () => {
      const rel = await fetchJsonWithTimeout(p + LATEST_RELEASE_API, { timeoutMs, fetchImpl });
      const tag = String(rel.tag_name || '').trim();
      if (!tag) throw new Error('镜像 API 返回空版本号');
      return { sourceKey: `mirror-api:${host}`, trust: 'mirror', mirrorHost: host, label: `镜像 ${host}`, tag, htmlUrl: `https://github.com/${REPO}/releases/tag/${tag}`, body: String(rel.body || ''), publishedAt: rel.published_at || '', assets: normalizeApiAssets(rel, tag) };
    })());
    // 镜像网页备用（部分镜像 API 也限流，但网页可用）
    tasks.push((async () => {
      const tag = await fetchHtmlTag(p + RELEASES_PAGE, { timeoutMs, fetchImpl });
      const base = `${p}https://github.com/${REPO}/releases/expanded_assets/${encodeURIComponent(tag)}`;
      const assets = await fetchHtmlExpandedAssets(base, tag, { timeoutMs, fetchImpl });
      return { sourceKey: `mirror-html:${host}`, trust: 'mirror-html', mirrorHost: host, label: `镜像网页 ${host}`, tag, htmlUrl: `https://github.com/${REPO}/releases/tag/${tag}`, body: '', publishedAt: '', assets };
    })());
  }

  const settledPromise = Promise.allSettled(tasks);
  // 官方源（API 或网页）任一成功即立刻采用，不必等慢镜像/被墙源拖到超时；官方全失败时才等待全部镜像结果做交叉核对
  const firstOfficial = Promise.any([tasks[0], tasks[1]]).then(v => ({ official: v }), () => new Promise(() => {}));
  const winner = await Promise.race([firstOfficial, settledPromise.then(r => ({ settled: r }))]);
  const sources = [];
  const errors = [];
  if (winner && winner.official) {
    sources.push(winner.official);
  } else if (winner && winner.settled) {
    winner.settled.forEach((r, i) => {
      if (r.status === 'fulfilled' && r.value && r.value.tag) sources.push(r.value);
      else errors.push(String(r.reason?.message || r.reason || '失败').slice(0, 80));
    });
  }
  if (!sources.length) {
    throw new Error(`无法获取最新版本信息（官方接口/网页与镜像均不可达：${errors.slice(0, 4).join('；')}）`);
  }

  // 1) 确定最新 tag：官方源优先；仅镜像可达时取「被最多不同镜像主机支持」的 tag
  let chosenTag = '';
  const officialSources = sources.filter(s => s.trust === 'official');
  if (officialSources.length) {
    const api = officialSources.find(s => s.sourceKey === 'official-api');
    chosenTag = (api || officialSources[0]).tag;
  } else {
    const tagHosts = new Map();
    for (const s of sources) {
      if (!tagHosts.has(s.tag)) tagHosts.set(s.tag, new Set());
      tagHosts.get(s.tag).add(s.mirrorHost);
    }
    const ranked = [...tagHosts.entries()].sort((a, b) => b[1].size - a[1].size || compareVersions(b[0], a[0]));
    chosenTag = ranked[0][0];
  }

  const sameTagSources = sources.filter(s => s.tag === chosenTag);
  const mergeAssetsFor = list => {
    const byName = new Map();
    for (const s of [...list.filter(x => x.trust === 'official'), ...list.filter(x => x.trust !== 'official')]) {
      for (const a of s.assets || []) {
        if (!byName.has(a.name)) byName.set(a.name, { name: a.name, size: a.size || 0, browser_download_url: canonicalAssetUrl(chosenTag, a.name) });
        else if (!byName.get(a.name).size && a.size) byName.get(a.name).size = a.size;
      }
    }
    return [...byName.values()];
  };
  const officialShaFor = name => {
    const vals = new Set();
    for (const s of sameTagSources) {
      if (s.trust !== 'official') continue;
      const hit = (s.assets || []).find(a => a.name === name);
      const sha = shaOfAsset(hit);
      if (sha) vals.add(sha);
    }
    return vals.size === 1 ? [...vals][0] : '';
  };
  let mergedAssets = mergeAssetsFor(sameTagSources);

  // 官方 API/网页的资产摘要不全时（含任一资产缺官方摘要，例如 HTML 结构变动漏解析），并发补拉官方与各镜像的 SHA256SUMS.txt
  if (mergedAssets.some(a => !officialShaFor(a.name))) {
    const sumsUrls = [{ url: `https://github.com/${REPO}/releases/download/${encodeURIComponent(chosenTag)}/SHA256SUMS.txt`, trust: 'official', sourceKey: 'official-sums', mirrorHost: 'github.com', label: 'GitHub 官方 SHA256SUMS' }];
    for (const p of prefixes) {
      const host = labelOfMirror(p);
      sumsUrls.push({ url: `${p}https://github.com/${REPO}/releases/download/${encodeURIComponent(chosenTag)}/SHA256SUMS.txt`, trust: 'mirror', sourceKey: `mirror-sums:${host}`, mirrorHost: host, label: `镜像 ${host} SHA256SUMS` });
    }
    const sumsSettled = await Promise.allSettled(sumsUrls.map(async item => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), Math.min(timeoutMs, 7000));
      try {
        const fn = fetchImpl || fetch;
        const res = await fn(item.url, { headers: { 'User-Agent': 'login-hub-updater' }, redirect: 'follow', signal: ctrl.signal });
        const txt = await res.text();
        if (!res.ok) throw new Error(`SHA256SUMS HTTP ${res.status}`);
        const map = parseSha256Sums(txt);
        if (!map.size) throw new Error('SHA256SUMS 为空');
        return {
          sourceKey: item.sourceKey, trust: item.trust, mirrorHost: item.mirrorHost, label: item.label, tag: chosenTag,
          assets: [...map.entries()].map(([name, sha]) => ({ name, size: 0, digest: `sha256:${sha}` })),
        };
      } finally {
        clearTimeout(timer);
      }
    }));
    let added = false;
    for (const r of sumsSettled) {
      if (r.status === 'fulfilled') { sameTagSources.push(r.value); sources.push(r.value); added = true; }
    }
    if (added) mergedAssets = mergeAssetsFor(sameTagSources);
  }

  // 为每个资产计算可信 SHA-256
  for (const asset of mergedAssets) {
    const resolved = resolveTrustedShaForAsset(asset.name, sameTagSources);
    asset.digest = resolved.sha ? `sha256:${resolved.sha}` : '';
    asset.hashTrust = resolved.trust;
  }

  const body = sameTagSources.find(s => s.body)?.body || '';
  const officialUsed = sameTagSources.some(s => s.trust === 'official');
  const sourceLabel = officialUsed
    ? (sameTagSources.some(s => s.sourceKey === 'official-api') ? 'GitHub 官方接口' : 'GitHub 官方网页（API 限流/直连自动切换）')
    : `镜像元数据交叉核对（${[...new Set(sameTagSources.filter(s => s.trust !== 'official').map(s => s.mirrorHost))].join(' + ')}）`;
  const mirrorTagHosts = new Set(sameTagSources.filter(s => s.trust !== 'official').map(s => s.mirrorHost));
  const tagCrossChecked = officialUsed || mirrorTagHosts.size >= 2;

  return {
    tag_name: chosenTag,
    html_url: `https://github.com/${REPO}/releases/tag/${encodeURIComponent(chosenTag)}`,
    body,
    assets: mergedAssets,
    sourceLabel,
    tagCrossChecked,
    releaseNotes: body.slice(0, 4000),
    publishedAt: sameTagSources.find(s => s.publishedAt)?.publishedAt || '',
  };
}

function shaOfAsset(a) {
  if (!a) return '';
  const raw = String(a.sha256 || a.digest || '').trim();
  const m = raw.match(/^(?:sha256:)?([a-f0-9]{64})$/i);
  return m ? m[1].toLowerCase() : '';
}

// 资产级可信 SHA-256 判定（纯函数，便于测试）
function resolveTrustedShaForAsset(assetName, sources) {
  const officialVals = new Set();
  for (const s of sources || []) {
    if (s.trust !== 'official') continue;
    const hit = (s.assets || []).find(a => a.name === assetName);
    const sha = shaOfAsset(hit);
    if (sha) officialVals.add(sha);
  }
  if (officialVals.size === 1) return { sha: [...officialVals][0], trust: 'official' };
  if (officialVals.size > 1) return { sha: '', trust: 'conflict' };

  const byShaHosts = new Map();
  for (const s of sources || []) {
    if (s.trust === 'official') continue;
    const hit = (s.assets || []).find(a => a.name === assetName);
    const sha = shaOfAsset(hit);
    if (!sha) continue;
    if (!byShaHosts.has(sha)) byShaHosts.set(sha, new Set());
    byShaHosts.get(sha).add(s.mirrorHost || s.sourceKey || s.label);
  }
  const ranked = [...byShaHosts.entries()].sort((a, b) => b[1].size - a[1].size);
  if (ranked.length && ranked[0][1].size >= 2) {
    // 若有两个不同 sha 都各被 ≥2 个镜像支持（极少数不一致），拒绝安装
    const topCount = ranked[0][1].size;
    const contenders = ranked.filter(r => r[1].size >= 2);
    if (contenders.length > 1) return { sha: '', trust: 'conflict' };
    return { sha: ranked[0][0], trust: topCount >= 2 ? 'mirror-cross-checked' : 'mirror' };
  }
  return { sha: '', trust: 'none' };
}

// ───────────────────────────── 镜像测速与自动选源下载 ─────────────────────────────

async function probeOneCandidate(cand, { timeoutMs = 6000, fetchImpl } = {}) {
  const fn = fetchImpl || fetch;
  const ctrl = new AbortController();
  const t0 = Date.now();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fn(cand.url, {
      headers: { 'User-Agent': 'login-hub-updater', Range: 'bytes=0-1023', Accept: 'application/octet-stream' },
      redirect: 'follow',
      signal: ctrl.signal,
    });
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
    const reader = res.body.getReader();
    const first = await reader.read();
    const bytes = first?.value || new Uint8Array(0);
    await reader.cancel().catch(() => {});
    if (!bytes.length) throw new Error('首包为空');
    // ZIP 魔数 PK 快速拦截 HTML 拦截页（镜像把 HTML 错误页当 200 返回时直接判为不可用）
    if (!cand.allowAnyContent && /\.zip(\?|$)/i.test(cand.url) && bytes.length >= 2 && !(bytes[0] === 0x50 && bytes[1] === 0x4b)) {
      throw new Error('响应不是有效 ZIP 文件');
    }
    let total = 0;
    const cr = res.headers?.get ? res.headers.get('content-range') : '';
    const crm = cr && cr.match(/\/(\d+)\s*$/);
    if (crm) total = Number(crm[1]);
    else if (res.status === 200 && res.headers?.get) total = Number(res.headers.get('content-length') || 0);
    return { ...cand, ok: true, latencyMs: Math.max(1, Date.now() - t0), probedTotal: total };
  } finally {
    clearTimeout(timer);
    ctrl.abort();
  }
}

async function probeAndSortCandidates(candidates, { timeoutMs = 6000, fetchImpl, probeImpl } = {}) {
  const probe = probeImpl || ((cand, o) => probeOneCandidate(cand, { ...o, fetchImpl }));
  const settled = await Promise.allSettled(candidates.map(c => probe(c, { timeoutMs })));
  const ok = [], failed = [];
  settled.forEach((r, i) => {
    if (r.status === 'fulfilled' && r.value?.ok) ok.push(r.value);
    else failed.push({ ...candidates[i], ok: false, error: String(r.reason?.message || r.reason || '探测失败') });
  });
  ok.sort((a, b) => a.latencyMs - b.latencyMs);
  // 探测失败的源排在最后作为兜底（有的代理不支持 Range 头但仍能完整下载）
  return [...ok, ...failed];
}

// 带连接超时 + 流停滞超时 + 持续低速换源 + 进度回调的单源下载
async function downloadStreamFromUrl(url, destFile, { connectMs = 12000, stallMs = 20000, maxMs = 240000, totalHint = 0, minSpeedBps = 0, speedGraceMs = 20000, onProgress, fetchImpl } = {}) {
  const fn = fetchImpl || fetch;
  const ctrl = new AbortController();
  const part = `${destFile}.part`;
  let timer = null;
  let stageTimer = null;
  const clearAll = () => { if (timer) clearTimeout(timer); if (stageTimer) clearInterval(stageTimer); };
  let abortErr = null;
  const abortWith = (label, code = 'DOWNLOAD_TIMEOUT') => {
    if (abortErr) return;
    abortErr = Object.assign(new Error(label), { code });
    try { ctrl.abort(abortErr); } catch { ctrl.abort(); }
  };
  timer = setTimeout(() => abortWith(`连接超时（${Math.round(connectMs / 1000)} 秒未收到响应）`), connectMs);
  // 单源总时长上限：至少 maxMs；若包较大则按最低 16KB/s 放宽，避免慢网正常下载被误杀（停滞 20 秒仍会立即换源）
  const sizeAwareMaxMs = totalHint > 0 ? Math.round((totalHint / (16 * 1024)) * 1000) + 60000 : 0;
  const overallTimer = setTimeout(() => abortWith('单源下载总时长超限'), Math.min(45 * 60 * 1000, Math.max(maxMs, sizeAwareMaxMs)));
  let fileHandle = null;
  let writeErr = null;
  try {
    const res = await fn(url, {
      headers: { 'User-Agent': 'login-hub-updater', Accept: 'application/octet-stream' },
      redirect: 'follow',
      signal: ctrl.signal,
    });
    if (abortErr) throw abortErr;
    if (!res.ok || !res.body) throw new Error(`下载失败（HTTP ${res.status}）`);
    const finalUrl = res.url || url;
    // 拒绝明文 HTTP 最终跳转（loopback 测试源除外）
    if (String(finalUrl).startsWith('http:') && !isLoopbackHost(new URL(finalUrl).hostname)) {
      throw new Error('下载被重定向到非加密 HTTP，已拒绝');
    }
    if (timer) { clearTimeout(timer); timer = null; }
    const cl = Number(res.headers?.get ? res.headers.get('content-length') : 0) || 0;
    let total = res.status === 206 ? totalHint : (cl || totalHint);
    const cr = res.headers?.get ? res.headers.get('content-range') : '';
    const crm = cr && cr.match(/\/(\d+)\s*$/);
    if (crm) total = Number(crm[1]);

    const writeStream = fs.createWriteStream(part);
    // 磁盘写满/权限错误等异步写入错误必须在此接管，否则会成为未捕获的 'error' 事件直接崩掉网关进程
    writeStream.on('error', e => { writeErr = e; abortWith('写入安装包到临时目录失败'); });
    fileHandle = writeStream;
    let received = 0;
    let lastTime = Date.now();
    let lastBytes = 0;
    let speedBps = 0;
    let lastReport = 0;
    let lastChunkAt = Date.now();
    let firstByteAt = 0;
    const monitorMs = minSpeedBps > 0 ? Math.min(2000, Math.max(50, Math.floor(speedGraceMs / 2))) : 2000;
    stageTimer = setInterval(() => {
      const now = Date.now();
      if (now - lastChunkAt > stallMs) { abortWith(`下载停滞（${Math.round(stallMs / 1000)} 秒无新数据）`); return; }
      // 持续低速换源：首字节后宽限 speedGraceMs，平均速度仍低于 minSpeedBps 则放弃当前源（只在还有备选源时启用）
      if (minSpeedBps > 0 && firstByteAt && now - firstByteAt > speedGraceMs) {
        const avg = received / ((now - firstByteAt) / 1000);
        if (avg < minSpeedBps) abortWith(`下载速度持续过慢（平均 ${Math.max(1, Math.round(avg / 1024))} KB/s）`, 'DOWNLOAD_SLOW');
      }
    }, monitorMs);

    const reader = res.body.getReader();
    const flushProgress = (force = false) => {
      const now = Date.now();
      if (!force && now - lastReport < 300) return;
      const dt = Math.max(0.001, (now - lastTime) / 1000);
      speedBps = lastBytes ? (received - lastBytes) / dt : 0;
      lastTime = now; lastBytes = received; lastReport = now;
      onProgress?.({ downloadedBytes: received, totalBytes: total, speedBps });
    };
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (abortErr) throw abortErr;
        if (done) break;
        lastChunkAt = Date.now();
        if (!value || !value.length) continue;
        if (!firstByteAt) firstByteAt = lastChunkAt;
        received += value.length;
        if (!writeStream.write(Buffer.from(value))) {
          await new Promise(resolve => writeStream.once('drain', resolve));
        }
        flushProgress(false);
      }
    } finally {
      try { reader.releaseLock(); } catch {}
    }
    await new Promise((resolve, reject) => { writeStream.end(resolve); writeStream.once('error', reject); });
    fileHandle = null;
    if (writeErr) throw new Error(`写入安装包失败：${writeErr.code || writeErr.message}`);
    flushProgress(true);
    fs.renameSync(part, destFile);
    return { path: destFile, size: received, totalBytes: total };
  } catch (err) {
    try { fileHandle?.destroy(); } catch {}
    try { fs.rmSync(part, { force: true }); } catch {}
    try { fs.rmSync(destFile, { force: true }); } catch {}
    if (err && (err.code === 'DOWNLOAD_TIMEOUT' || err.code === 'DOWNLOAD_SLOW')) throw err;
    const causeMsg = err?.cause?.code || err?.cause?.message || err?.message || String(err);
    if (err?.name === 'AbortError') {
      const c = err?.cause?.code === 'DOWNLOAD_SLOW' ? 'DOWNLOAD_SLOW' : 'DOWNLOAD_TIMEOUT';
      throw Object.assign(new Error(err?.cause?.message || '下载连接超时或被中止'), { code: c });
    }
    throw new Error(`下载出错：${causeMsg}`);
  } finally {
    clearTimeout(overallTimer);
    clearAll();
  }
}

function shortMirrorLabel(urlOrPrefix, mirrorPref = 'auto') {
  try {
    const u = new URL(urlOrPrefix);
    if (isOfficialGithubHost(u.hostname)) return 'GitHub 官方直连';
    return u.hostname;
  } catch { return String(urlOrPrefix || '镜像'); }
}

// 自动测速选源 + 失败自动换镜像 + 每个源都强校验 SHA-256（坏包/篡改包/持续低速直接换下一个源，绝不安装）
async function downloadVerifiedAsset(asset, destFile, { sha256 = '', onProgress, onDetail, mirrorPref = 'auto', fetchImpl, probeImpl, probeTimeoutMs = 6000, stallMs = 20000, minSpeedBps = 64 * 1024, speedGraceMs = 20000 } = {}) {
  const expected = String(sha256 || shaOfAsset(asset) || '').toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(expected)) {
    const err = new Error('未能获得可信的 SHA-256 摘要（官方源与镜像交叉核对均不足），已拒绝下载安装，请前往 Releases 手动下载');
    err.code = 'PACKAGE_DIGEST_MISSING';
    throw err;
  }
  const canonical = (asset?.browser_download_url && isOfficialGithubUrl(asset.browser_download_url)) ? asset.browser_download_url : assertTrustedGitHubUrl(asset?.browser_download_url || '');
  const candidates = buildDownloadCandidates(canonical, mirrorPref);
  const sorted = await probeAndSortCandidates(candidates, { timeoutMs: probeTimeoutMs, fetchImpl, probeImpl });

  const failures = [];
  let idx = 0;
  for (const cand of sorted) {
    idx++;
    const label = cand.label || shortMirrorLabel(cand.url, mirrorPref);
    const progressPrefix = `源 ${idx}/${sorted.length} · ${label}`;
    try {
      assertDownloadUrlAllowed(cand.url, mirrorPref);
      onProgress?.(`${progressPrefix}：正在连接…`);
      const dl = await downloadStreamFromUrl(cand.url, destFile, {
        fetchImpl, stallMs, totalHint: cand.probedTotal || Number(asset?.size || 0),
        // 还有后续备选源时才启用「持续低速换源」；最后一个源允许慢速跑完（仍受停滞/总时长上限约束）
        minSpeedBps: idx < sorted.length ? minSpeedBps : 0, speedGraceMs,
        onProgress: p => {
          const mb = b => (b / (1024 * 1024)).toFixed(1);
          const pct = p.totalBytes > 0 ? Math.min(100, Math.round((p.downloadedBytes / p.totalBytes) * 100)) : null;
          const spd = p.speedBps > 0 ? `，${(p.speedBps / (1024 * 1024)).toFixed(1)} MB/s` : '';
          const sizeTxt = p.totalBytes > 0 ? `${mb(p.downloadedBytes)}/${mb(p.totalBytes)} MB` : `${mb(p.downloadedBytes)} MB`;
          const stage = `${progressPrefix}：已下载 ${sizeTxt}${pct !== null ? `（${pct}%）` : ''}${spd}`;
          onProgress?.(stage);
          onDetail?.({ ...p, percent: pct, mirrorHost: label, stage });
        },
      });
      if (dl.size < 1024) throw new Error('下载文件过小，不是有效安装包');
      onProgress?.(`${progressPrefix}：正在校验 SHA-256…`);
      const actual = await sha256File(destFile);
      if (actual !== expected) {
        try { fs.rmSync(destFile, { force: true }); } catch {}
        failures.push(`${label}：SHA-256 不一致（已丢弃并换源）`);
        continue; // 换下一个镜像源，不中断整个更新
      }
      onProgress?.(`SHA-256 校验通过（下载源：${label}）`);
      return { path: destFile, sha256: actual, verified: true, mirrorUsed: label, attempts: failures.length + 1 };
    } catch (err) {
      try { fs.rmSync(destFile, { force: true }); } catch {}
      failures.push(`${label}：${String(err?.message || err).slice(0, 80)}`);
    }
  }
  throw new Error(`所有下载源均失败（已自动尝试 ${sorted.length} 个源）：${failures.slice(0, 4).join('；')}`);
}

// 兼容保留：纯 JSON API 查询（供外部脚本/测试调用）
async function fetchJson(url, { timeoutMs = 12000 } = {}) {
  const safeUrl = assertTrustedGitHubUrl(url);
  return fetchJsonWithTimeout(safeUrl, { timeoutMs });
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
  if (parts.some(p => p === '..' || p.includes(':'))) throw new Error(`拒绝 ZIP 目录穿越条目：${clean}`);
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
// 注意：保留 $env:LH_* 头部赋值行不变（单元测试依赖 header 片段），额外参数放在 $copyFiles 之后。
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
$statusFile = Read-Utf8B64 '${Buffer.from(String(values.statusFile || ''), 'utf8').toString('base64')}'
$targetVersion = Read-Utf8B64 '${Buffer.from(String(values.expectedVersion || ''), 'utf8').toString('base64')}'
`
    : '$copyFiles = @()\n$statusFile = ""\n$targetVersion = ""\n';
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
function Write-UpdStatus($state, $msg) {
  if (-not $statusFile) { return }
  try {
    $b64msg = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$msg))
    # NOTE: PowerShell comma operator binds tighter than '+', so each 'key=' + value MUST be parenthesized
    $lines = @(
      ('state=' + $state)
      ('version=' + $targetVersion)
      ('time=' + [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds())
      ('messageB64=' + $b64msg)
    )
    [IO.File]::WriteAllLines($statusFile, $lines, (New-Object System.Text.UTF8Encoding($false)))
  } catch {}
}
try {
  Write-UpdStatus 'installing' 'files replacing'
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
      Write-UpdStatus 'failed' 'old gateway process did not exit cleanly'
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
  # Verify package.json version after replacement
  if ($targetVersion -and (Test-Path -LiteralPath (Join-Path $install 'package.json'))) {
    $rawPkg = Get-Content -LiteralPath (Join-Path $install 'package.json') -Raw -Encoding UTF8
    if ($rawPkg -notmatch ('"version"\\s*:\\s*"' + [regex]::Escape($targetVersion) + '"')) {
      throw ('post-update package.json version mismatch, expected ' + $targetVersion)
    }
  }
  Write-UpdLog "files replaced; launching open-ui.ps1"

  $openUi = Join-Path $install 'scripts\\open-ui.ps1'
  $psExe = Join-Path $env:WINDIR 'System32\\WindowsPowerShell\\v1.0\\powershell.exe'
  if (-not (Test-Path -LiteralPath $psExe)) { $psExe = 'powershell.exe' }
  Write-UpdStatus 'success' 'files replaced; relaunching gateway'
  if (Test-Path -LiteralPath $openUi) {
    & $psExe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File $openUi
  }
  Write-UpdLog "update complete"
} catch {
  $errText = $_.Exception.Message
  Write-UpdLog ("update failed: " + $errText)
  Write-UpdStatus 'failed' $errText
  # Best-effort relaunch of whatever is in install dir so user is never left without gateway
  try {
    $openUi2 = Join-Path $install 'scripts\\open-ui.ps1'
    if (Test-Path -LiteralPath $openUi2) {
      $psExe2 = Join-Path $env:WINDIR 'System32\\WindowsPowerShell\\v1.0\\powershell.exe'
      if (-not (Test-Path -LiteralPath $psExe2)) { $psExe2 = 'powershell.exe' }
      & $psExe2 -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File $openUi2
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

// 清理上次更新残留的临时工作目录（仅清理 24 小时前、前缀固定为 login-hub-update- 的目录，避免误删其他程序文件）
function cleanupStaleUpdateWorkDirs() {
  try {
    const root = os.tmpdir();
    for (const name of fs.readdirSync(root)) {
      if (!name.startsWith('login-hub-update-')) continue;
      const p = path.join(root, name);
      try {
        const st = fs.statSync(p);
        if (st.isDirectory() && Date.now() - st.mtimeMs > 24 * 60 * 60 * 1000) fs.rmSync(p, { recursive: true, force: true });
      } catch {}
    }
  } catch {}
}

class Updater {
  constructor({ currentVersion, installRoot, dataDir, getSettings, pidToStop }) {
    this.currentVersion = String(currentVersion || '1.0.0');
    this.installRoot = installRoot;
    this.dataDir = dataDir;
    this.pidToStop = Number(pidToStop) || process.pid;
    this.getSettings = getSettings || (() => ({}));
    this._applying = false;
    cleanupStaleUpdateWorkDirs();
    this.state = {
      checking: false,
      checkedAt: null,
      latestVersion: '',
      updateAvailable: false,
      assetName: '',
      assetSize: 0,
      hasPackageAsset: false,
      assetDigestTrusted: false,
      releaseUrl: RELEASES_PAGE,
      notes: '',
      sourceLabel: '',
      mirrorUsed: '',
      progress: null,
      downloadedBytes: 0,
      totalBytes: 0,
      speedBps: 0,
      error: '',
      stage: '',
    };
    this._checkPromise = null;
    this._lastStatusRead = 0;
    this._cachedStatus = null;
  }

  mirrorPref() {
    try { return String(this.getSettings()?.updateMirror || 'auto'); } catch { return 'auto'; }
  }

  readLastUpdateResult() {
    const now = Date.now();
    if (this._cachedStatus && now - this._lastStatusRead < 2000) return this._cachedStatus;
    this._lastStatusRead = now;
    this._cachedStatus = null;
    try {
      const f = path.join(this.dataDir, 'update-status.txt');
      if (!fs.existsSync(f)) return null;
      const lines = fs.readFileSync(f, 'utf8').split(/\r?\n/);
      const kv = {};
      for (const l of lines) {
        const i = l.indexOf('=');
        if (i > 0) kv[l.slice(0, i)] = l.slice(i + 1);
      }
      if (!kv.state) return null;
      let message = '';
      if (kv.messageB64) { try { message = Buffer.from(kv.messageB64, 'base64').toString('utf8'); } catch {} }
      const time = Number(kv.time || 0);
      // 超过 15 分钟仍处于 installing 说明辅助脚本异常退出
      if (kv.state === 'installing' && Date.now() - time > 15 * 60 * 1000) {
        this._cachedStatus = { state: 'failed', version: kv.version || '', message: '更新辅助脚本超时未完成，请检查网络/权限或查看 update.log', time };
      } else {
        this._cachedStatus = { state: kv.state, version: kv.version || '', message, time };
      }
      return this._cachedStatus;
    } catch { return null; }
  }

  snapshot() {
    return {
      currentVersion: this.currentVersion,
      latestVersion: this.state.latestVersion || '',
      updateAvailable: Boolean(this.state.updateAvailable),
      checkedAt: this.state.checkedAt || null,
      checking: Boolean(this.state.checking),
      assetName: this.state.assetName || '',
      assetSize: this.state.assetSize || 0,
      hasPackageAsset: Boolean(this.state.hasPackageAsset),
      assetDigestTrusted: Boolean(this.state.assetDigestTrusted),
      releaseUrl: this.state.releaseUrl || RELEASES_PAGE,
      sourceLabel: this.state.sourceLabel || '',
      mirrorUsed: this.state.mirrorUsed || '',
      progress: this.state.progress === undefined ? null : this.state.progress,
      downloadedBytes: this.state.downloadedBytes || 0,
      totalBytes: this.state.totalBytes || 0,
      speedBps: Math.round(this.state.speedBps || 0),
      lastResult: this.readLastUpdateResult(),
      error: this.state.error || '',
      stage: this.state.stage || '',
      mirrorMode: this.mirrorPref(),
    };
  }

  async check({ force = false } = {}) {
    if (this._applying) return this.snapshot();
    const now = Date.now();
    // 上次检查失败（error 非空）时不走缓存，允许下一次点击/刷新立即重试
    if (!force && !this._checkPromise && !this.state.error && this.state.checkedAt && now - this.state.checkedAt < CHECK_CACHE_MS) {
      return this.snapshot();
    }
    if (this._checkPromise) return this._checkPromise;
    this.state.checking = true;
    this.state.error = '';
    this._checkPromise = (async () => {
      try {
        const rel = await resolveLatestRelease({ mirrorPref: this.mirrorPref() });
        const tag = String(rel.tag_name || '');
        const latestVersion = tag.replace(/^v/i, '');
        if (!latestVersion) throw new Error('GitHub 返回的版本号为空');
        const asset = pickAppAsset(rel.assets);
        this.state.latestVersion = latestVersion;
        this.state.updateAvailable = compareVersions(latestVersion, this.currentVersion) > 0;
        this.state.assetName = asset ? asset.name : '';
        this.state.assetSize = asset ? Number(asset.size || 0) : 0;
        this.state.hasPackageAsset = Boolean(asset);
        this.state.assetDigestTrusted = Boolean(asset && shaOfAsset(asset));
        this.state.releaseUrl = rel.html_url || RELEASES_PAGE;
        this.state.notes = String(rel.releaseNotes || '').slice(0, 4000);
        this.state.sourceLabel = rel.sourceLabel || '';
        this.state.checkedAt = Date.now();
        this.state.error = '';
        this.state.checking = false;
        return this.snapshot();
      } catch (err) {
        this.state.error = err?.message || String(err);
        this.state.checkedAt = Date.now();
        this.state.updateAvailable = false;
        this.state.hasPackageAsset = false;
        this.state.assetDigestTrusted = false;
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
    if (this._applying) throw Object.assign(new Error('正在更新中，请勿重复点击'), { code: 'UPDATE_IN_PROGRESS' });
    this._applying = true;
    const mirrorPref = this.mirrorPref();
    const workRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'login-hub-update-'));
    try {
      this.state.error = '';
      this.state.progress = 0;
      this.state.downloadedBytes = 0;
      this.state.totalBytes = 0;
      this.state.speedBps = 0;
      this.state.mirrorUsed = '';
      this.state.stage = '正在获取最新版本信息（自动切换官方/镜像源）…';
      const rel = await resolveLatestRelease({ mirrorPref });
      const expectedVersion = String(rel.tag_name || '').replace(/^v/i, '');
      this.state.latestVersion = expectedVersion;
      this.state.releaseUrl = rel.html_url || RELEASES_PAGE;
      this.state.sourceLabel = rel.sourceLabel || '';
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
      await downloadVerifiedAsset(asset, zipPath, {
        mirrorPref,
        onProgress: s => { this.state.stage = s; },
        onDetail: d => {
          this.state.progress = d.percent;
          this.state.downloadedBytes = d.downloadedBytes;
          this.state.totalBytes = d.totalBytes;
          this.state.speedBps = d.speedBps;
          this.state.mirrorUsed = d.mirrorHost || '';
        },
      });
      this.state.progress = 100;

      this.state.stage = '正在解压并核对版本…';
      const extractDir = path.join(workRoot, 'extracted');
      extractZip(zipPath, extractDir);
      const pkg = findPackageRoot(extractDir, expectedVersion);

      const logFile = path.join(this.dataDir, 'update.log');
      const statusFile = path.join(this.dataDir, 'update-status.txt');
      const copyFiles = ['package.json', 'LICENSE', 'README.md', 'CHANGELOG.md', 'HANDOFF.md', '登录态网关.vbs', '后台运行.vbs'];
      const scriptText = buildApplyScript({
        installDir: path.resolve(this.installRoot),
        stagingDir: path.resolve(pkg.dir),
        oldPid: String(this.pidToStop),
        dataDir: path.resolve(this.dataDir),
        logFile: path.resolve(logFile),
        copyFilesJoined: copyFiles.join('\n'),
        statusFile: path.resolve(statusFile),
        expectedVersion: String(expectedVersion),
      });
      // eslint-disable-next-line no-control-regex
      if (/[^\x00-\x7F]/.test(scriptText)) throw new Error('内部更新脚本必须保持纯 ASCII');
      const scriptFile = path.join(workRoot, 'apply-update.ps1');
      fs.writeFileSync(scriptFile, scriptText, { encoding: 'ascii' });

      // 同步确认外部更新进程已由 WMI 拉起（返回真实 PID），避免“返回成功但脚本根本没启动”
      const helperPid = launchUpdaterProcess(scriptFile, workRoot);
      void helperPid;

      this.state.stage = '更新包已就绪，即将重启网关并自动重开界面…';
      // 延时执行重启回调，确保 HTTP 200 响应先完整返回给前端
      setTimeout(() => {
        try { if (onRestartScheduled) onRestartScheduled(); } catch {}
      }, 1200).unref?.();
      // 外部脚本完成后再由独立清理任务清理临时解压目录与压缩包（不在运行中的脚本内删自己）；
      // 给足 10 分钟，避免旧进程退出等待/杀软扫描较慢时误删正在被辅助脚本复制的暂存目录
      setTimeout(() => {
        try {
          if (fs.existsSync(workRoot)) fs.rmSync(workRoot, { recursive: true, force: true });
        } catch {}
      }, 10 * 60 * 1000).unref?.();

      return { ok: true, restarting: true, version: expectedVersion, mirrorUsed: this.state.mirrorUsed, message: '更新包已下载并校验通过，网关将在数秒内重启并自动打开新界面（保险库与账号数据保持不变）。' };
    } catch (err) {
      this.state.stage = '';
      this.state.progress = null;
      this.state.error = err?.message || String(err);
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
  DEFAULT_MIRRORS,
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
  normalizeMirrorPref,
  activeMirrorPrefixes,
  buildDownloadCandidates,
  assertDownloadUrlAllowed,
  parseSha256Sums,
  parseExpandedAssetsHtml,
  extractTagFromLocation,
  resolveTrustedShaForAsset,
  resolveLatestRelease,
};


