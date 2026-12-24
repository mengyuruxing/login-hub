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
  if (cfg.scopeMode === 'whitelist') await saveWhitelist();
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
  cfg.autoSync = next;
  applyConfigToUi();
  await sendMsg({ type: 'SAVE_SETTINGS', patch: { autoSync: next } });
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
