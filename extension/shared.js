(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.LHShared = api;
})(typeof self !== 'undefined' ? self : this, function () {
  function isLoopbackHost(hostname) {
    const h = String(hostname || '').toLowerCase();
    return h === '127.0.0.1' || h === 'localhost';
  }

  function normalizeBridgeUrl(input) {
    let raw = String(input || '').trim();
    if (!raw) raw = 'http://127.0.0.1:18765';
    if (!/^https?:\/\//i.test(raw)) raw = 'http://' + raw;
    const u = new URL(raw);
    if (u.protocol !== 'http:') throw new Error('只允许连接本机 http://127.0.0.1 或 http://localhost 地址');
    if (!isLoopbackHost(u.hostname)) throw new Error('安全限制：网关地址只能是 127.0.0.1 或 localhost，拒绝发往外部网络');
    const port = Number(u.port || 80);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('端口号不合法');
    return `http://127.0.0.1:${port}`;
  }

  function parsePairString(text) {
    const raw = String(text || '').trim();
    if (!raw) throw new Error('请粘贴网关界面里复制的配对信息');
    if (raw.startsWith('{')) {
      const j = JSON.parse(raw);
      return { bridgeUrl: normalizeBridgeUrl(j.bridgeUrl || ('http://127.0.0.1:' + j.port)), pairToken: String(j.pairToken || j.token || '').trim() };
    }
    const parts = raw.split('|').map(s => s.trim());
    if (parts[0] === 'LOGINHUB' && parts.length >= 3) {
      return { bridgeUrl: normalizeBridgeUrl('http://127.0.0.1:' + parts[1]), pairToken: parts[2] };
    }
    if (parts.length === 2) {
      const hostOrPort = parts[0].includes('.') || parts[0].includes('localhost') ? parts[0] : '127.0.0.1:' + parts[0];
      return { bridgeUrl: normalizeBridgeUrl(hostOrPort), pairToken: parts[1] };
    }
    throw new Error('配对信息格式不对，请完整复制 LOGINHUB|端口|令牌 整行内容');
  }

  function domainMatches(host, suffix) {
    const h = String(host || '').toLowerCase().replace(/^\./, '');
    const s = String(suffix || '').toLowerCase().replace(/^\./, '').trim();
    if (!s) return false;
    return h === s || h.endsWith('.' + s);
  }

  function filterCookiesByScope(cookies, scopeMode, whitelist) {
    if (scopeMode !== 'whitelist') return Array.isArray(cookies) ? cookies : [];
    const list = Array.isArray(whitelist) ? whitelist.map(x => String(x).trim()).filter(Boolean) : [];
    if (!list.length) return [];
    return (cookies || []).filter(c => list.some(d => domainMatches(c.domain || c.host, d)));
  }

  const COMMON_SITES = [
    { label: 'B站', domain: 'bilibili.com' },
    { label: 'QQ邮箱', domain: 'mail.qq.com' },
    { label: 'QQ/腾讯', domain: 'qq.com' },
    { label: '网易邮箱', domain: '163.com' },
    { label: 'Outlook邮箱', domain: 'outlook.live.com' },
    { label: 'Gmail', domain: 'gmail.com' },
    { label: '雨课堂', domain: 'yuketang.cn' },
    { label: '知乎', domain: 'zhihu.com' },
    { label: '微博', domain: 'weibo.com' },
    { label: '小红书', domain: 'xiaohongshu.com' },
    { label: '飞书', domain: 'feishu.cn' },
    { label: 'GitHub', domain: 'github.com' },
    { label: '百度', domain: 'baidu.com' },
    { label: '豆包', domain: 'doubao.com' },
  ];

  function bridgePortCandidates(cfg) {
    const list = [];
    const add = p => {
      const n = Number(p);
      if (Number.isInteger(n) && n >= 1 && n <= 65535 && !list.includes(n)) list.push(n);
    };
    try { add(new URL(normalizeBridgeUrl(cfg && cfg.bridgeUrl)).port); } catch {}
    add(18765);
    for (let p = 18766; p <= 18772; p++) add(p);
    return list;
  }

  function bridgeCandidateUrls(cfg) {
    return bridgePortCandidates(cfg).map(p => 'http://127.0.0.1:' + p);
  }

  return { isLoopbackHost, normalizeBridgeUrl, parsePairString, domainMatches, filterCookiesByScope, bridgePortCandidates, bridgeCandidateUrls, COMMON_SITES };
});
