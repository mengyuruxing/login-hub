/* global chrome, LHShared */
const $ = s => document.querySelector(s);

function sendMsg(msg) {
  return new Promise(resolve => chrome.runtime.sendMessage(msg, r => {
    const err = chrome.runtime.lastError;
    if (err) resolve({ ok: false, error: err.message });
    else resolve(r || { ok: false, error: '无响应' });
  }));
}

function fmtTime(ts) {
  if (!ts) return '从未';
  const d = new Date(ts);
  const p = n => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

let cfg = null;

function showResult(text, isErr = false) {
  const box = $('#resultBox');
  box.textContent = text;
  box.classList.remove('hidden', 'err');
  if (isErr) box.classList.add('err');
}

function renderSiteChecks(selected) {
  const set = new Set((selected || []).map(x => x.toLowerCase()));
  $('#siteChecks').innerHTML = LHShared.COMMON_SITES.map(s =>
    `<label><input type="checkbox" data-domain="${s.domain}" ${set.has(s.domain) ? 'checked' : ''}>${s.label}</label>`
  ).join('');
}

function collectWhitelist() {
  const list = [...document.querySelectorAll('#siteChecks input:checked')].map(x => x.dataset.domain);
  const extra = $('#customDomains').value.split(/[,，\s]+/).map(x => x.trim()).filter(Boolean);
  return [...new Set([...list, ...extra])];
}

async function saveWhitelist() {
  const list = collectWhitelist();
  await sendMsg({ type: 'SAVE_SETTINGS', patch: { whitelist: list, customWhitelistText: $('#customDomains').value } });
}

function applyConfigToUi() {
  $('#connPill').textContent = cfg.pairToken ? '已配对' : '未配对';
  $('#connPill').classList.toggle('ok', Boolean(cfg.pairToken));
  $('#pairFields').classList.toggle('hidden', Boolean(cfg.pairToken));
  $('#pairBtn').classList.toggle('hidden', Boolean(cfg.pairToken));
  $('#toggleManualBtn').classList.toggle('hidden', Boolean(cfg.pairToken));
  $('#pairTitle').textContent = cfg.pairToken ? '已连接到本机网关' : '连接到本地网关';
  $('#pairDesc').textContent = cfg.pairToken ? '配对信息保存在浏览器本地存储中。如需更换网关，可点击下方「重新配对」。' : '在桌面打开「登录态网关」→ 右上角「插件配对」，点击「复制配对信息」，粘贴到这里：';
  $('#bridgeAddr').textContent = cfg.bridgeUrl;
  $('#segAll').classList.toggle('active', cfg.scopeMode !== 'whitelist');
  $('#segWhite').classList.toggle('active', cfg.scopeMode === 'whitelist');
  $('#whiteBox').classList.toggle('hidden', cfg.scopeMode !== 'whitelist');
  $('#segWhite').title = '默认模式：只同步勾选网站，白名单为空时不会推送任何 Cookie';
  $('#autoSwitch').setAttribute('aria-checked', String(Boolean(cfg.autoSync)));
  $('#intervalSel').value = String(cfg.autoSyncMinutes || 15);
  $('#lastInfo').textContent = cfg.lastSyncAt
    ? `最近同步：${fmtTime(cfg.lastSyncAt)} · ${cfg.lastCookieCount || 0} 个 Cookie → ${cfg.lastSiteCount || 0} 个网站`
    : '最近同步：从未';
}

async function load() {
  const r = await sendMsg({ type: 'GET_CONFIG' });
  cfg = r.config || { bridgeUrl: 'http://127.0.0.1:18765', pairToken: '' };
  renderSiteChecks(cfg.whitelist);
  const commonDomains = new Set(LHShared.COMMON_SITES.map(s => s.domain));
  const extras = (cfg.whitelist || []).filter(d => !commonDomains.has(d));
  $('#customDomains').value = cfg.customWhitelistText && !extras.length ? cfg.customWhitelistText : extras.join(', ');
  applyConfigToUi();
  if (cfg.pairToken) sendMsg({ type: 'PING' }).catch(() => {});
}

$('#pairBtn').addEventListener('click', async () => {
  const b = $('#pairBtn'); b.disabled = true; b.textContent = '正在配对…';
  try {
    const r = await sendMsg({ type: 'PAIR', pairText: $('#pairInput').value });
    if (!r.ok) throw new Error(r.error);
    showResult('配对成功！现在可以一键同步登录态了。');
    await load();
  } catch (e) { showResult(e.message, true); }
  finally { b.disabled = false; b.textContent = '一键配对'; }
});

$('#manualPairBtn').addEventListener('click', async () => {
  try {
    const r = await sendMsg({ type: 'PAIR', bridgeUrl: $('#manualUrl').value, pairToken: $('#manualToken').value });
    if (!r.ok) throw new Error(r.error);
    showResult('配对成功！');
    await load();
  } catch (e) { showResult(e.message, true); }
});

$('#toggleManualBtn').addEventListener('click', () => $('#manualFields').classList.toggle('hidden'));

$('#segAll').addEventListener('click', async () => {
  if (cfg.scopeMode !== 'all' && typeof confirm === 'function') {
    const ok = confirm('切换到「全部网站」模式？\n\n开启后，手动同步或已开启的自动同步会把当前浏览器所有网站的 Cookie 推送给本机网关（127.0.0.1）。\n\n更建议保持「指定网站」白名单模式，只勾选需要的网站。');
    if (!ok) { applyConfigToUi(); return; }
  }
  await sendMsg({ type: 'SAVE_SETTINGS', patch: { scopeMode: 'all' } });
  cfg.scopeMode = 'all'; applyConfigToUi();
});
$('#segWhite').addEventListener('click', async () => {
  const list = collectWhitelist();
  await sendMsg({ type: 'SAVE_SETTINGS', patch: { scopeMode: 'whitelist', whitelist: list } });
  cfg.scopeMode = 'whitelist'; cfg.whitelist = list; applyConfigToUi();
});
$('#siteChecks').addEventListener('change', saveWhitelist);
$('#customDomains').addEventListener('change', saveWhitelist);

$('#syncBtn').addEventListener('click', async () => {
  if (cfg.scopeMode === 'whitelist') {
    await saveWhitelist();
    cfg.whitelist = collectWhitelist();
    if (!cfg.whitelist.length) {
      showResult('当前为「指定网站」模式但白名单为空：请先勾选至少一个要同步的网站，或点「全部网站」并确认后再同步（本次未发送任何 Cookie）。', true);
      return;
    }
  } else if (!cfg.consentGiven && typeof confirm === 'function') {
    const ok = confirm('确认将当前浏览器全部网站的 Cookie 同步到本机网关吗？\n\n仅发送到 127.0.0.1 本机网关，不上传外网。');
    if (!ok) return;
  }
  const b = $('#syncBtn'); b.disabled = true; b.textContent = '正在同步…';
  try {
    const r = await sendMsg({ type: 'SYNC_NOW' });
    if (!r.ok) throw new Error(r.error);
    showResult(`✓ 已同步 ${r.cookieCount} 个 Cookie，网关已更新为 ${r.siteCount} 个网站账号。去桌面网关拨动 AI 开关吧！`);
    await load();
  } catch (e) { showResult(e.message, true); }
  finally { b.disabled = false; b.textContent = '立即同步到网关'; }
});

$('#autoSwitch').addEventListener('click', async () => {
  const next = !(cfg.autoSync === true);
  if (next && cfg.scopeMode === 'whitelist' && !collectWhitelist().length) {
    showResult('请先勾选自动同步要覆盖的网站（白名单为空不会自动同步任何 Cookie），或切到「全部网站」后再开启。', true);
    applyConfigToUi();
    return;
  }
  if (next && !cfg.consentGiven && typeof confirm === 'function') {
    const ok = confirm('开启后，插件将按当前「范围模式」（' + (cfg.scopeMode === 'whitelist' ? '指定网站白名单' : '全部网站') + '）在后台定时/随登录变化同步到本机网关。\n\n确认开启自动后台同步吗？');
    if (!ok) { applyConfigToUi(); return; }
  }
  cfg.autoSync = next;
  if (next) cfg.consentGiven = true;
  applyConfigToUi();
  await sendMsg({ type: 'SAVE_SETTINGS', patch: { autoSync: next, ...(next ? { consentGiven: true } : {}) } });
});

$('#intervalSel').addEventListener('change', async () => {
  const mins = Number($('#intervalSel').value);
  cfg.autoSyncMinutes = mins;
  await sendMsg({ type: 'SAVE_SETTINGS', patch: { autoSyncMinutes: mins } });
});

$('#editPairLink').addEventListener('click', e => {
  e.preventDefault();
  cfg.pairToken = '';
  applyConfigToUi();
  $('#pairFields').classList.remove('hidden');
  $('#pairBtn').classList.remove('hidden');
});

$('#privLink').addEventListener('click', e => { e.preventDefault(); $('#privText').classList.toggle('hidden'); });

load();
