const SECOND_LEVEL_SUFFIXES = new Set([
  'com.cn', 'net.cn', 'org.cn', 'edu.cn', 'gov.cn', 'ac.cn', 'mil.cn',
  'co.uk', 'org.uk', 'ac.uk', 'co.jp', 'ne.jp', 'or.jp', 'co.kr', 'com.tw', 'com.hk', 'com.au', 'co.nz',
]);

function rootDomain(rawHost) {
  const host = String(rawHost || '').trim().toLowerCase().replace(/^\./, '');
  if (!host) return '';
  const parts = host.split('.').filter(Boolean);
  if (parts.length <= 2) return parts.join('.');
  const lastTwo = parts.slice(-2).join('.');
  if (SECOND_LEVEL_SUFFIXES.has(lastTwo) && parts.length >= 3) return parts.slice(-3).join('.');
  return parts.slice(-2).join('.');
}

const CATALOG = [
  { key: 'bilibili', label: '哔哩哔哩（B站）', short: 'B站', domains: ['bilibili.com', 'b23.tv', 'bilibili.cn', 'biligame.com'], color: '#FB7299', verify: 'bilibili' },
  { key: 'qq-mail', label: 'QQ邮箱', short: 'QQ邮箱', exactDomains: ['mail.qq.com', 'mail.qq.com.cn'], domains: ['mail.qq.com'], color: '#2B83E6', verify: 'cookie' },
  { key: 'qq', label: 'QQ / 腾讯账号', short: 'QQ', domains: ['qq.com', 'qq.com.cn', 'tencent.com'], color: '#12B7F5', verify: 'cookie' },
  { key: 'wechat', label: '微信网页 / 公众平台', short: '微信', domains: ['weixin.qq.com', 'mp.weixin.qq.com', 'work.weixin.qq.com'], color: '#07C160', verify: 'cookie' },
  { key: 'outlook', label: 'Outlook / Hotmail 邮箱', short: 'Outlook', domains: ['outlook.live.com', 'outlook.office.com', 'outlook.office365.com', 'hotmail.com', 'live.com', 'outlook.cn'], color: '#0078D4', verify: 'cookie' },
  { key: 'gmail', label: 'Gmail 邮箱', short: 'Gmail', domains: ['gmail.com', 'mail.google.com'], color: '#EA4335', verify: 'cookie' },
  { key: 'google', label: 'Google 账号', short: 'Google', domains: ['google.com', 'accounts.google.com', 'google.com.hk'], color: '#4285F4', verify: 'cookie' },
  { key: 'netease-mail', label: '网易邮箱（163 / 126）', short: '网易邮箱', domains: ['mail.163.com', '163.com', 'mail.126.com', '126.com', 'yeah.net'], color: '#D33A31', verify: 'cookie' },
  { key: 'aliyun-mail', label: '阿里邮箱', short: '阿里邮箱', domains: ['mail.aliyun.com', 'qiye.aliyun.com', 'aliyun.com'], color: '#FF6A00', verify: 'cookie' },
  { key: 'yuketang', label: '雨课堂', short: '雨课堂', domains: ['yuketang.cn', 'changjiang.yuketang.cn'], color: '#2E8BFF', verify: 'cookie' },
  { key: 'zhihu', label: '知乎', short: '知乎', domains: ['zhihu.com'], color: '#0084FF', verify: 'cookie' },
  { key: 'weibo', label: '微博', short: '微博', domains: ['weibo.com', 'weibo.cn'], color: '#E6162D', verify: 'cookie' },
  { key: 'xiaohongshu', label: '小红书', short: '小红书', domains: ['xiaohongshu.com', 'xhslink.com'], color: '#FF2442', verify: 'cookie' },
  { key: 'douyin', label: '抖音', short: '抖音', domains: ['douyin.com'], color: '#161823', verify: 'cookie' },
  { key: 'baidu', label: '百度', short: '百度', domains: ['baidu.com'], color: '#2932E1', verify: 'cookie' },
  { key: 'taobao', label: '淘宝 / 天猫', short: '淘宝', domains: ['taobao.com', 'tmall.com'], color: '#FF5000', verify: 'cookie' },
  { key: 'jd', label: '京东', short: '京东', domains: ['jd.com'], color: '#E1251B', verify: 'cookie' },
  { key: 'github', label: 'GitHub', short: 'GitHub', domains: ['github.com'], color: '#24292E', verify: 'cookie' },
  { key: 'feishu', label: '飞书', short: '飞书', domains: ['feishu.cn', 'larksuite.com'], color: '#3370FF', verify: 'cookie' },
  { key: 'doubao', label: '豆包', short: '豆包', domains: ['doubao.com'], color: '#3370FF', verify: 'cookie' },
  { key: 'deepseek', label: 'DeepSeek', short: 'DeepSeek', domains: ['deepseek.com'], color: '#4D6BFE', verify: 'cookie' },
  { key: 'kimi', label: 'Kimi 智能助手', short: 'Kimi', domains: ['kimi.com', 'kimi.moonshot.cn', 'moonshot.cn'], color: '#0A0A0A', verify: 'cookie' },
  { key: 'chatgpt', label: 'ChatGPT', short: 'ChatGPT', domains: ['chatgpt.com', 'openai.com'], color: '#10A37F', verify: 'cookie' },
  { key: 'claude', label: 'Claude', short: 'Claude', domains: ['claude.ai', 'claude.com', 'anthropic.com'], color: '#D97757', verify: 'cookie' },
  { key: 'trae', label: 'Trae', short: 'Trae', domains: ['trae.ai', 'trae.cn'], color: '#5B5BD6', verify: 'cookie' },
  { key: 'xiaoyuzhou', label: '小宇宙', short: '小宇宙', domains: ['xiaoyuzhoufm.com'], color: '#F0D43A', verify: 'cookie' },
  { key: 'cloudflare', label: 'Cloudflare', short: 'Cloudflare', domains: ['cloudflare.com'], color: '#F38020', verify: 'cookie' },
  { key: 'microsoft', label: 'Microsoft 账号', short: '微软账号', domains: ['login.microsoftonline.com', 'account.microsoft.com', 'microsoft.com'], color: '#737373', verify: 'cookie' },
  { key: 'msn', label: 'MSN', short: 'MSN', domains: ['msn.com', 'msn.cn'], color: '#0b7dda', verify: 'cookie' },
  { key: 'bing', label: 'Bing', short: 'Bing', domains: ['bing.com'], color: '#008373', verify: 'cookie' },
  { key: 'chaoxing', label: '超星学习通', short: '学习通', domains: ['chaoxing.com'], color: '#f04438', verify: 'cookie' },
  { key: 'icourse163', label: '中国大学MOOC', short: '慕课', domains: ['icourse163.org'], color: '#c92a2a', verify: 'cookie' },
  { key: 'cnki', label: '中国知网', short: '知网', domains: ['cnki.net'], color: '#d64545', verify: 'cookie' },
  { key: 'chsi', label: '学信网', short: '学信网', domains: ['chsi.com.cn'], color: '#1c7ed6', verify: 'cookie' },
  { key: 'zhihuishu', label: '智慧树', short: '智慧树', domains: ['zhihuishu.com'], color: '#20c997', verify: 'cookie' },
  { key: 'alipay', label: '支付宝', short: '支付宝', domains: ['alipay.com'], color: '#1677ff', verify: 'cookie' },
  { key: '12306', label: '铁路12306', short: '12306', domains: ['12306.cn'], color: '#1677ff', verify: 'cookie' },
  { key: 'x-twitter', label: 'X / Twitter', short: 'X', domains: ['x.com', 'twitter.com', 't.co'], color: '#111111', verify: 'cookie' },
  { key: 'yandex', label: 'Yandex', short: 'Yandex', domains: ['yandex.com', 'yandex.ru', 'yandex.com.tr'], color: '#fc3f1d', verify: 'cookie' },
  { key: 'reddit', label: 'Reddit', short: 'Reddit', domains: ['reddit.com', 'redd.it'], color: '#ff4500', verify: 'cookie' },
  { key: 'steam', label: 'Steam', short: 'Steam', domains: ['steampowered.com', 'steamcommunity.com', 'steam.tv', 'steamgames.com'], color: '#1b2838', verify: 'cookie' },
];

// Well-known pure ad-tech / analytics tracking vendors that are not user login accounts.
const TRACKER_DOMAINS = new Set([
  'doubleclick.net', 'googlesyndication.com', 'googleadservices.com', 'googletagservices.com', 'google-analytics.com',
  'scorecardresearch.com', '33across.com', '1rx.io', '360yield.com', 'pubmatic.com', 'rubiconproject.com',
  'criteo.com', 'criteo.net', 'adnxs.com', 'adsrvr.org', 'casalemedia.com', 'adform.net', 'openx.net',
  'smartadserver.com', 'taboola.com', 'outbrain.com', 'outbrainimg.com', 'richaudience.com', 'nextmillmedia.com',
  'technoratimedia.com', 'intentiq.com', 'ad-stir.com', 'adentifi.com', 'adgrx.com', 'admaster.com.cn',
  'adotmob.com', 'adroll.com', 'adtdp.com', 'advolve.io', 'agkn.com', 'amazon-adsystem.com',
  'ambientdsp.com', 'appier.net', 'bidswitch.net', 'blismedia.com', 'bluevoox.com', 'brand-display.com',
  'bttrack.com', 'caprofitx.com', 'cdn-filesystem.com', 'chaxis.com', 'clarity.ms', 'clickagy.com',
  'cognitivelabs.com', 'company-target.com', 'contextweb.com', 'creative-serving.com', 'creativecdn.com',
  'crwdcntrl.net', 'ctnsnet.com', 'deepintent.com', 'demdex.net', 'docomo.ne.jp', 'everesttech.net',
  'eyeota.net', 'fwmrm.net', 'gsspat.jp', 'gumgum.com', 'im-apps.net', 'inmobi.com', 'ipredictive.com',
  'jp1media.com', 'kargo.com', 'ladsp.com', 'lijit.com', 'lotame.com', 'mathtag.com', 'media.net',
  'mediaplex.com', 'moatads.com', 'narrative.io', 'nativo.com', 'neustar.biz', 'nexage.com', 'nrx.com',
  'pointroll.com', 'quantserve.com', 'revjet.com', 'rkcdn.com', 'rlcdn.com', 'sizmek.com', 'sonobi.com',
  'sovrn.com', 'spotxchange.com', 'tapad.com', 'theadx.com', 'tidaltv.com', 'tradedoubler.com', 'turn.com',
  'vungle.com', 'yieldmo.com', 'yieldmanager.com', 'zeotap.com', 'adnxs.net', 'stackadapt.com', 'mookie1.com',
  'undertone.com', 'media6degrees.com', 'betweendigital.com', 'tremorhub.com', 'rtbwise.com', 'seedtag.com', 'postrelease.com',
  'acuityplatform.com', 'adkernel.com', 'admaster.cc', 'bidr.io', 'colossusssp.com', 'hybrid.ai', 'insightexpressai.com',
  'ladsp.jp', 'liftdsp.com', 'lumadreammachine.com', 'mfadsrvr.com', 'mgid.com', 'ml314.com', 'moloco.com', 'mxptint.net',
  'nrich.ai', 'panxo.ai', 'pippio.com', 'pmbmonetize.live', 'presage.io', 'primis.tech', 'pro-market.net',
  'quickresultseeker.com', 'rbstsystems.live', 'reson8.com', 'rezync.com', 'rfihub.com', 'rkdms.com', 'rqtrk.eu',
  'rtb.mx', 'rtbscale.com', 'semasio.net', 'shinobi.jp', 'simpli.fi', 'sitescout.com', 'smartytech.io', 'smilewanted.com',
  'sportradarserving.com', 'sundaysky.com', 'teads.tv', 'thedirecthor.com', 'thrtle.com', 'travelaudience.com',
  'tribalfusion.com', 'trustedstack.com', 'tynt.com', 'unrulymedia.com', 'visx.net', 'w55c.net', 'ymmobi.com', 'zucks.net',
  'chaxus.com',
]);

function isTrackerDomain(domain) {
  const h = String(domain || '').toLowerCase().replace(/^\./, '').trim();
  if (!h) return false;
  for (const d of TRACKER_DOMAINS) if (h === d || h.endsWith('.' + d)) return true;
  return false;
}

function hostMatches(host, pattern) {
  const h = host.toLowerCase().replace(/^\./, '');
  return h === pattern || h.endsWith('.' + pattern);
}

function catalogForHost(host) {
  const h = String(host || '').toLowerCase().replace(/^\./, '');
  for (const entry of CATALOG) {
    if (entry.exactDomains && entry.exactDomains.some(d => hostMatches(h, d))) return { entry, groupDomain: entry.exactDomains[0] };
  }
  const all = [];
  for (const entry of CATALOG) for (const d of entry.domains) all.push({ d, entry });
  all.sort((a, b) => b.d.length - a.d.length);
  for (const { d, entry } of all) {
    if (hostMatches(h, d)) {
      const groupDomain = entry.domains.length === 1 ? entry.domains[0] : rootDomain(h);
      return { entry, groupDomain };
    }
  }
  return null;
}

function siteInfoForHost(host) {
  const found = catalogForHost(host);
  if (found) {
    const { entry: hit, groupDomain } = found;
    return {
      groupKey: hit.exactDomains ? `${hit.key}@${groupDomain}` : (hit.domains.length === 1 ? `${hit.key}@${groupDomain}` : hit.key),
      label: hit.label,
      shortLabel: hit.short,
      domain: groupDomain,
      color: hit.color,
      letter: hit.short.slice(0, 1),
      verify: hit.verify,
    };
  }
  const rd = rootDomain(host) || host.toLowerCase().replace(/^\./, '');
  const name = rd.split('.')[0];
  const pretty = name.charAt(0).toUpperCase() + name.slice(1);
  const hash = [...rd].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7);
  const palette = ['#5E5CE6', '#007AFF', '#32ADE6', '#5856D6', '#FF9F0A', '#30D158', '#64D2FF'];
  return { groupKey: `domain:${rd}`, label: pretty, shortLabel: pretty, domain: rd, color: palette[hash % palette.length], letter: pretty.slice(0, 1), verify: 'cookie' };
}

function normalizeCookie(c) {
  const domain = String(c.domain || c.host_key || '').toLowerCase();
  const sameSiteRaw = c.sameSite ?? c.same_site ?? 'Lax';
  let sameSite = 'Lax';
  if (typeof sameSiteRaw === 'number') {
    sameSite = sameSiteRaw === -1 ? 'None' : sameSiteRaw === 2 ? 'Strict' : 'Lax';
  } else {
    const s = String(sameSiteRaw).toLowerCase();
    sameSite = (s === 'no_restriction' || s.includes('none')) ? 'None' : s.includes('strict') ? 'Strict' : 'Lax';
  }
  let expires = Number(c.expires ?? c.expires_utc ?? 0);
  if (expires > 1e14) expires = expires / 1000000 - 11644473600;
  if (expires && expires < 1e11) expires = Math.floor(expires);
  return {
    name: String(c.name || ''),
    value: c.value != null ? String(c.value) : '',
    domain,
    path: c.path || '/',
    secure: Boolean(c.secure),
    httpOnly: Boolean(c.httpOnly ?? c.http_only),
    sameSite,
    expires: expires && Number.isFinite(expires) ? Math.round(expires) : 0,
    priority: String(c.priority || 'Medium'),
  };
}

function groupCookies(cookies, { includeTrackers = false } = {}) {
  const groups = new Map();
  for (const raw of cookies) {
    const c = normalizeCookie(raw);
    if (!c.name || !c.domain) continue;
    if (!includeTrackers && isTrackerDomain(c.domain)) continue;
    const info = siteInfoForHost(c.domain);
    let g = groups.get(info.groupKey);
    if (!g) {
      g = { groupKey: info.groupKey, label: info.label, shortLabel: info.shortLabel, domain: info.domain, color: info.color, letter: info.letter, verify: info.verify, domainsSet: new Set(), map: new Map() };
      groups.set(info.groupKey, g);
    }
    g.domainsSet.add(c.domain.replace(/^\./, ''));
    g.map.set(`${c.domain}|${c.path}|${c.name}`, c);
  }
  return [...groups.values()].map(g => ({
    groupKey: g.groupKey,
    label: g.label,
    shortLabel: g.shortLabel,
    domain: g.domain,
    color: g.color,
    letter: g.letter,
    verify: g.verify,
    domains: [...g.domainsSet].sort(),
    cookieCount: g.map.size,
    cookies: [...g.map.values()],
  })).sort((a, b) => b.cookieCount - a.cookieCount);
}

function matchCookiesToGroup(cookies, site) {
  const allow = new Set((site.domains || []).map(d => d.toLowerCase()));
  if (site.groupKey) {
    return cookies.map(normalizeCookie).filter(c => c.name && siteInfoForHost(c.domain).groupKey === site.groupKey);
  }
  return cookies.map(normalizeCookie).filter(c => {
    const bare = c.domain.replace(/^\./, '');
    return [...allow].some(d => bare === d || bare.endsWith('.' + d));
  });
}

module.exports = { rootDomain, siteInfoForHost, groupCookies, matchCookiesToGroup, normalizeCookie, isTrackerDomain, TRACKER_DOMAINS, CATALOG };
