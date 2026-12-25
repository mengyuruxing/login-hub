/* global importScripts, chrome, fetch, AbortController, setTimeout, clearTimeout, LHShared */
if (typeof LHShared === 'undefined' && typeof importScripts === 'function') {
  importScripts('shared.js');
}

const DEFAULTS = {
  bridgeUrl: 'http://127.0.0.1:18765',
  pairToken: '',
  scopeMode: 'whitelist',
  whitelist: [],
  customWhitelistText: '',
  autoSync: false,
  autoSyncMinutes: 15,
  consentGiven: false,
};

let inflightSync = null;
let lastCookieChangeTimer = null;
let lastAutoSyncAt = 0;

function getConfig() {
  return new Promise(resolve => {
    chrome.storage.local.get(DEFAULTS, items => {
      const merged = { ...DEFAULTS, ...items };
      // 旧版用户若此前已手动同步过（有 lastSyncAt），视为已确认过范围；全新安装默认未确认。
      if (items.consentGiven === undefined) merged.consentGiven = Boolean(items.lastSyncAt);
      resolve(merged);
    });
  });
}

function saveConfig(patch) {
  return new Promise(resolve => chrome.storage.local.set(patch, resolve));
}

function hasSyncScope(cfg) {
  return Boolean(cfg.pairToken) && (cfg.scopeMode !== 'whitelist' || (Array.isArray(cfg.whitelist) && cfg.whitelist.length > 0));
}

function fetchWithTimeout(url, options, timeoutMs = 12000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  return fetch(url, { ...options, signal: ctrl.signal }).finally(() => clearTimeout(t));
}

async function discoverBridgeBase(cfg) {
  const urls = LHShared.bridgeCandidateUrls(cfg);
  const results = await Promise.all(urls.map(async u => {
    try {
      const res = await fetchWithTimeout(`${u}/api/health`, { method: 'GET' }, 900);
      const j = await res.json().catch(() => null);
      if (res.ok && j && j.ok && j.service === 'login-hub') return u;
    } catch {}
    return null;
  }));
  return results.find(Boolean) || null;
}

async function autoPairFromGateway(reason = 'auto') {
  const cfg = await getConfig();
  let base = LHShared.normalizeBridgeUrl(cfg.bridgeUrl);
  const doFetch = url => fetchWithTimeout(`${url}/api/ext/auto-pair`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client: 'login-hub-extension', reason }),
  }, 8000);

  let res = await doFetch(base).catch(() => null);
  if (!res || !res.ok) {
    const discovered = await discoverBridgeBase(cfg);
    if (discovered) { base = discovered; res = await doFetch(base); }
  }
  const data = res ? await res.json().catch(() => ({})) : {};
  if (!res || !res.ok || !data.ok || !data.pairToken) throw new Error(data.error || '自动配对未获网关许可');
  await saveConfig({ bridgeUrl: data.bridgeUrl || base, pairToken: data.pairToken, lastStatus: 'paired', lastMessage: '' });
  return data;
}

async function ensureAutoPairAndMaybeSync() {
  let cfg = await getConfig();
  if (!cfg.pairToken) {
    try { await autoPairFromGateway('startup'); cfg = await getConfig(); } catch {}
  }
  // 安全默认：自动配对仅换取令牌，不向网关推送任何 Cookie。
  // 自动推送必须同时满足：用户开启自动同步 + 已确认范围（consentGiven）+ 范围非空。
  if (cfg.autoSync && cfg.consentGiven && hasSyncScope(cfg) && Date.now() - (cfg.lastSyncAt || 0) > 60000) {
    try { await syncCookies('auto-consented'); } catch {}
  }
}

async function pingBridge(cfgOverride) {
  const cfg = cfgOverride || await getConfig();
  const base = LHShared.normalizeBridgeUrl(cfg.bridgeUrl);
  const res = await fetchWithTimeout(`${base}/api/ext/ping`, {
    method: 'GET',
    headers: { 'X-Ext-Token': cfg.pairToken },
  }, 6000);
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) throw new Error(data.error || '无法连接网关，请确认网关正在运行且配对码正确');
  return data;
}

function syncCookies(reason = 'manual') {
  if (inflightSync) return inflightSync;
  inflightSync = performSyncCookies(reason).finally(() => { inflightSync = null; });
  return inflightSync;
}

async function performSyncCookies(reason) {
  const cfg = await getConfig();
  if (!cfg.pairToken) throw new Error('尚未配对，请先粘贴网关里的配对信息完成配对');
  const base = LHShared.normalizeBridgeUrl(cfg.bridgeUrl);
  try {
    if (cfg.scopeMode === 'whitelist' && !cfg.whitelist.length) {
      throw new Error('白名单为空：请先勾选至少一个要同步的网站（或点击「全部网站」并确认），不会同步任何 Cookie');
    }
    const allCookies = await new Promise((resolve, reject) => {
      chrome.cookies.getAll({}, cs => {
        if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
        else resolve(cs || []);
      });
    });
    const scoped = LHShared.filterCookiesByScope(allCookies, cfg.scopeMode, cfg.whitelist);
    if (cfg.scopeMode === 'whitelist' && !scoped.length) {
      throw new Error('当前「指定网站」白名单内的域名在该浏览器暂无已登录 Cookie，请确认已登录或调整白名单');
    }

    const res = await fetchWithTimeout(`${base}/api/ext/push`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Ext-Token': cfg.pairToken },
      body: JSON.stringify({ cookies: scoped, reason }),
    }, 20000);
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw new Error(data.error || `网关拒绝了同步请求（HTTP ${res.status}）`);

    const now = Date.now();
    if (reason !== 'manual') lastAutoSyncAt = now;
    await saveConfig({
      consentGiven: true,
      lastSyncAt: now,
      lastStatus: 'ok',
      lastCookieCount: scoped.length,
      lastSiteCount: data.siteCount || 0,
      lastMessage: data.message || '',
    });
    return { ok: true, cookieCount: scoped.length, siteCount: data.siteCount, message: data.message };
  } catch (err) {
    await saveConfig({ lastStatus: 'error', lastMessage: err.message || String(err) });
    throw err;
  }
}

function rebuildAlarm() {
  chrome.alarms.clear('lhAutoSync', () => {
    getConfig().then(cfg => {
      if (cfg.autoSync) chrome.alarms.create('lhAutoSync', { periodInMinutes: Math.max(5, Number(cfg.autoSyncMinutes) || 15) });
      if (cfg.pairToken) chrome.alarms.clear('lhAutoPair', () => {});
      else chrome.alarms.create('lhAutoPair', { periodInMinutes: 1 });
    });
  });
}

chrome.runtime.onInstalled.addListener(() => { setTimeout(() => ensureAutoPairAndMaybeSync().then(rebuildAlarm), 1200); });
setTimeout(() => ensureAutoPairAndMaybeSync().then(rebuildAlarm), 800);

chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.local.get(['bridgeUrl'], items => {
    if (!items.bridgeUrl) saveConfig(DEFAULTS);
    rebuildAlarm();
  });
});

chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === 'lhAutoPair') {
    getConfig().then(cfg => {
      if (cfg.pairToken) chrome.alarms.clear('lhAutoPair', () => {});
      else ensureAutoPairAndMaybeSync().then(rebuildAlarm).catch(() => {});
    });
    return;
  }
  if (alarm.name !== 'lhAutoSync') return;
  getConfig().then(cfg => {
    if (cfg.autoSync && cfg.consentGiven && hasSyncScope(cfg) && Date.now() - lastAutoSyncAt > 60000) {
      syncCookies('alarm').catch(() => {});
    }
  });
});

chrome.cookies.onChanged.addListener(() => {
  getConfig().then(cfg => {
    if (!cfg.autoSync || !cfg.consentGiven || !hasSyncScope(cfg)) return;
    clearTimeout(lastCookieChangeTimer);
    lastCookieChangeTimer = setTimeout(() => {
      getConfig().then(c => {
        if (c.autoSync && c.consentGiven && hasSyncScope(c) && Date.now() - lastAutoSyncAt > 60000) syncCookies('auto').catch(() => {});
      });
    }, 20000);
  });
});

chrome.runtime.onStartup.addListener(() => {
  setTimeout(() => ensureAutoPairAndMaybeSync().then(rebuildAlarm).catch(() => {}), 1500);
  getConfig().then(cfg => {
    rebuildAlarm();
    if (cfg.autoSync && cfg.consentGiven && hasSyncScope(cfg)) setTimeout(() => {
      getConfig().then(c => { if (c.autoSync && c.consentGiven && hasSyncScope(c)) syncCookies('startup').catch(() => {}); });
    }, 5000);
  });
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  (async () => {
    try {
      if (msg.type === 'PAIR') {
        const pairText = msg.pairText;
        let parsed;
        if (pairText && String(pairText).trim()) parsed = LHShared.parsePairString(pairText);
        else parsed = { bridgeUrl: LHShared.normalizeBridgeUrl(msg.bridgeUrl), pairToken: String(msg.pairToken || '').trim() };
        if (!parsed.pairToken || parsed.pairToken.length < 16) throw new Error('配对令牌为空或格式不正确');
        const check = await pingBridge(parsed);
        await saveConfig({ bridgeUrl: parsed.bridgeUrl, pairToken: parsed.pairToken, lastStatus: 'paired', lastMessage: '' });
        return sendResponse({ ok: true, gatewayName: check.name || '登录态网关' });
      }
      if (msg.type === 'PING') {
        const r = await pingBridge();
        await saveConfig({ lastStatus: 'ok' });
        return sendResponse({ ok: true, info: r });
      }
      if (msg.type === 'SYNC_NOW') {
        await saveConfig({ consentGiven: true });
        const r = await syncCookies('manual');
        return sendResponse(r);
      }
      if (msg.type === 'SAVE_SETTINGS') {
        await saveConfig(msg.patch || {});
        rebuildAlarm();
        return sendResponse({ ok: true });
      }
      if (msg.type === 'GET_CONFIG') {
        await ensureAutoPairAndMaybeSync().catch(() => {});
        return sendResponse({ ok: true, config: await getConfig() });
      }
      return sendResponse({ ok: false, error: '未知指令' });
    } catch (err) {
      return sendResponse({ ok: false, error: err.message || String(err) });
    }
  })();
  return true;
});
