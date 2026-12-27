(() => {
  'use strict';

  let token = '';
  try {
    if (location.hash.startsWith('#t=')) {
      token = decodeURIComponent(location.hash.slice(3));
      sessionStorage.setItem('login_hub_token', token);
      history.replaceState(null, '', location.pathname + location.search);
    } else {
      token = sessionStorage.getItem('login_hub_token') || '';
    }
  } catch {}

  const S = {
    data: null,
    view: 'matrix',
    matrixMode: 'rows',
    search: '',
    filter: 'all',
    busy: new Set(),
    modal: null,
    captureSel: {},
    harvestSel: {},
    browserImportSessionId: null,
    pickSel: {},
    pickLabels: {},
    authFailed: false,
    expandedTargets: new Set(),
    rowSelections: {},
    lastSig: null,
  };
  try { (JSON.parse(sessionStorage.getItem('login_hub_expanded_rows') || '[]') || []).forEach(id => S.expandedTargets.add(id)); } catch {}

  const $ = s => document.querySelector(s);
  const esc = v => String(v == null ? '' : v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

  document.addEventListener('error', e => {
    if (e.target && e.target.tagName === 'IMG') e.target.style.opacity = '0';
  }, true);

  async function api(path, method = 'GET', body) {
    const res = await fetch(path, {
      method,
      headers: { 'X-Hub-Token': token, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
    if (!res.ok || data.ok === false) {
      if (res.status === 401) S.authFailed = true;
      const err = new Error(data.error || `请求失败 (${res.status})`);
      err.code = data.code || 'ERROR';
      throw err;
    }
    return data;
  }

  function applyAppearance(settings) {
    let saved = settings;
    try { saved = saved || JSON.parse(sessionStorage.getItem('login_hub_appearance') || 'null'); } catch {}
    saved = saved || { theme: 'system', textSize: 100, reduceMotion: false };
    const sysDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    const theme = saved.theme === 'system' ? (sysDark ? 'dark' : 'light') : saved.theme;
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.setProperty('--zoom', String((saved.textSize || 100) / 100));
    if (saved.reduceMotion) document.documentElement.dataset.motion = 'reduce';
    else delete document.documentElement.dataset.motion;
    if (settings) {
      try { sessionStorage.setItem('login_hub_appearance', JSON.stringify({ theme: saved.theme, textSize: saved.textSize, reduceMotion: saved.reduceMotion })); } catch {}
    }
  }

  const qp = new URLSearchParams(location.search);
  applyAppearance(qp.get('theme') ? { theme: qp.get('theme'), textSize: 100, reduceMotion: qp.get('reduce') === '1' } : null);
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => {
    const st = S.data?.settings;
    if (!st || st.theme === 'system') applyAppearance(st || null);
  });

  function toast(message, type = 'info', duration = 3600) {
    const root = $('#toastRoot');
    const el = document.createElement('div');
    el.className = 'toast ' + (type === 'error' ? 'error' : '');
    el.innerHTML = `<span>${type === 'error' ? '!' : type === 'success' ? '✓' : '•'}</span><span>${esc(message)}</span>`;
    root.appendChild(el);
    while (root.children.length > 3) root.removeChild(root.firstChild);
    setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 350); }, duration);
  }

  function saveExpandedRows() {
    try { sessionStorage.setItem('login_hub_expanded_rows', JSON.stringify([...S.expandedTargets])); } catch {}
  }

  async function copyTextToClipboard(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch {}
    try {
      const ta = document.createElement('textarea');
      ta.value = text; document.body.appendChild(ta); ta.select();
      const ok = document.execCommand('copy'); ta.remove();
      return ok;
    } catch { return false; }
  }

  async function openAiPromptModal({ kind, browserId, targetId }) {
    if (S.modal && S.modal.cleanup) { try { S.modal.cleanup(); } catch {} }
    openModal({
      title: '生成给 AI 的提示词',
      bodyHtml: '<div class="loading-state"><div class="spinner"></div><span>正在生成提示词…</span></div>',
      footHtml: '<button class="btn" data-action="close-modal">关闭</button>',
    });
    try {
      const r = await api('/api/ai-prompt', 'POST', { kind, browserId, targetId });
      openModal({
        title: kind === 'connect-target' ? '交给你的 AI 排查实时接入' : '交给你的 AI 完成插件加载',
        sub: '复制下面整段发给你电脑里任意一个 AI（让它用本机操作/终端能力执行），执行完它会告诉你结果。',
        wide: true,
        bodyHtml: `<textarea readonly id="aiPromptText" class="prompt-box">${esc(r.prompt)}</textarea>`,
        footHtml: '<button class="btn" data-action="close-modal">关闭</button><button class="btn primary" id="copyPromptBtn">一键复制提示词</button>',
        onMount: () => {
          document.getElementById('copyPromptBtn').addEventListener('click', async ev => {
            const ok = await copyTextToClipboard(r.prompt);
            if (ok) { ev.currentTarget.textContent = '已复制 ✓'; toast('提示词已复制，直接发给你的 AI 即可', 'success'); }
            else { toast('自动复制失败，请框选文本 Ctrl+C', 'error'); }
          });
        },
      });
    } catch (e) {
      closeModal(true);
      toast(e.message, 'error');
    }
  }

  function fmtTime(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    const p = n => String(n).padStart(2, '0');
    return `${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  function stateSignature(s) {
    return JSON.stringify([
      s.revision,
      (s.targets || []).map(t => [t.id, t.mode, t.online, t.debugPort, t.switchesEnabledCount, t.variantCount]),
      s.cells || {},
      (s.sites || []).length,
      s.settings || {},
      s.extension && [s.extension.lastPingAt, s.extension.recentSyncs?.[0]?.at],
      s.capture && s.capture.running,
    ]);
  }

  async function refresh(render = true) {
    try {
      const data = await api('/api/state');
      S.data = data;
      S.lastSig = stateSignature(data);
      S.authFailed = false;
      applyAppearance(data.settings);
      if (render && !S.modal) renderApp();
    } catch {
      if (S.authFailed) showAuthError();
    }
  }

  function showAuthError() {
    $('#content').innerHTML = `<div class="card empty-state"><div class="empty-title">本地令牌校验未通过</div><div class="empty-desc">后台服务可能已重启。请双击桌面的「登录态网关」快捷方式重新打开窗口。</div></div>`;
    $('#topActions').innerHTML = '';
  }

  const PAGE_META = {
    matrix: ['开关总览', '开 = 放入登录态，关 = 全部取出；也可单独控制某个网站'],
    vault: ['登录态仓库', '集中保管已导入的网站账号（自动识别网站名，可重命名）'],
    targets: ['AI 与接入', '管理本机识别到的 AI 与它的内置浏览器接入方式'],
    settings: ['设置', '外观、自动化、安全与开源信息'],
  };

  function iconStackHtml(iconUrl, color, letter) {
    return `<div class="icon-stack">
      <div class="agent-monogram" style="background:linear-gradient(135deg, ${esc(color || '#007aff')}, ${esc(color || '#007aff')}cc)">${esc(letter || 'A')}</div>
      ${iconUrl ? `<img class="agent-logo" src="${esc(iconUrl)}" alt="" loading="lazy">` : ''}
    </div>`;
  }

  function renderApp() {
    if (!S.data) return;
    document.querySelectorAll('[data-nav]').forEach(btn => btn.classList.toggle('active', btn.dataset.nav === S.view));
    const settingsBtn = document.querySelector('[data-nav="settings"]');
    if (settingsBtn) {
      let dot = settingsBtn.querySelector('.update-dot');
      const hasUpd = Boolean(S.data.updateInfo && S.data.updateInfo.updateAvailable);
      if (hasUpd && !dot) {
        dot = document.createElement('span');
        dot.className = 'update-dot badge orange';
        dot.style.cssText = 'margin-left:auto;padding:1px 6px;font-size:0.68rem';
        dot.textContent = '新版';
        settingsBtn.appendChild(dot);
      } else if (!hasUpd && dot) {
        dot.remove();
      }
    }
    const [title, sub] = PAGE_META[S.view] || PAGE_META.matrix;
    $('#pageTitle').textContent = title;
    $('#pageSubtitle').textContent = sub;
    renderTopActions();
    renderViewBody();
  }

  function renderViewBody() {
    if (S.view === 'matrix') renderMatrixPage();
    else if (S.view === 'vault') renderVaultPage();
    else if (S.view === 'targets') renderTargetsPage();
    else renderSettingsPage();
  }

  function renderTopActions() {
    const host = $('#topActions');
    if (S.view === 'matrix') {
      host.innerHTML = `
        <input type="text" class="search-input" id="matrixSearch" placeholder="搜索网站或 AI…" value="${esc(S.search)}" aria-label="搜索">
        <div class="seg">
          <button data-action="set-matrix-mode" data-value="rows" class="${S.matrixMode === 'rows' ? 'active' : ''}">AI 行</button>
          <button data-action="set-matrix-mode" data-value="grid" class="${S.matrixMode === 'grid' ? 'active' : ''}">矩阵</button>
        </div>
        <button class="btn" data-action="scan-targets">扫描新 AI</button>
        <button class="btn primary" data-action="open-browser-import">导入登录态</button>`;
    } else if (S.view === 'vault') {
      host.innerHTML = `
        ${S.data.sites.length ? '<button class="btn" data-action="prune-trackers">清理广告分组</button>' : ''}
        <button class="btn primary" data-action="open-browser-import">导入登录态</button>`;
    } else if (S.view === 'targets') {
      host.innerHTML = `
        <button class="btn" data-action="manual-target">手动添加目录</button>
        <button class="btn primary" data-action="scan-targets">扫描新 AI</button>`;
    } else {
      host.innerHTML = '';
    }
  }

  function cellCaption(siteId, targetId, on) {
    const key = `${siteId}|${targetId}`;
    if (S.busy.has(key)) return { cls: '', text: '处理中…' };
    const st = S.data.cells[key];
    if (st) {
      const cls = st.state === 'error' ? 'error' : (st.state === 'pending' || st.state === 'pending_off' ? 'pending' : st.state === 'ok' ? 'ok' : '');
      return { cls, text: st.text, detail: st.detail || '', state: st.state };
    }
    return { cls: on ? 'ok' : '', text: on ? '开启' : '关', state: on ? 'ok' : 'off' };
  }

  function renderMatrixPage() {
    $('#content').innerHTML = `
      <div class="unified-bar">
        <div style="font-size:0.88rem;color:var(--text-2)">已导入 <strong style="color:var(--text)">${S.data.sites.length}</strong> 个网站账号 · 已识别 <strong style="color:var(--text)">${S.data.targets.length}</strong> 个 AI 浏览器</div>
        <div class="unified-actions">
          <button class="btn small ghost" data-action="expand-all-rows">${S.expandedTargets.size ? '全部收起' : '全部展开'}</button>
          <span style="font-size:0.84rem;color:var(--text-2)">统一总开关：</span>
          <button class="btn small soft" data-action="global-master" data-on="1">统一开（全部放入）</button>
          <button class="btn small danger-soft" data-action="global-master" data-on="0">统一关（全部取出）</button>
        </div>
      </div>
      <div id="matrixTableHost"></div>`;
    renderMatrixTable();
  }

  function renderMatrixTable() {
    const host = $('#matrixTableHost');
    if (!host || !S.data) return;
    host.innerHTML = S.matrixMode === 'rows' ? renderAgentRowsHtml() : renderClassicGridHtml();
  }

  function renderAgentRowsHtml() {
    const d = S.data;
    const targets = d.targets;
    const q = S.search.trim().toLowerCase();
    if (!targets.length) {
      return `<div class="card empty-state"><div class="empty-title">还没有识别到 AI 的内置浏览器</div><div class="empty-desc">点击右上角「扫描新 AI」自动查找本机已安装的 AI，或者到「AI 与接入」手动添加目录。</div><button class="btn primary" data-action="scan-targets">扫描新 AI</button></div>`;
    }

    const matchTarget = t => t.name.toLowerCase().includes(q) || (t.folderName || '').toLowerCase().includes(q) || (t.groupFolders || []).join(' ').toLowerCase().includes(q) || (t.rootDir || '').toLowerCase().includes(q);
    const shownTargets = targets.filter(t => !q || matchTarget(t) || d.sites.some(s => s.label.toLowerCase().includes(q)));

    const rows = shownTargets.map(t => {
      const sites = d.sites.filter(s => !q || matchTarget(t) || s.label.toLowerCase().includes(q) || s.domain.toLowerCase().includes(q));
      const onCount = d.sites.filter(s => d.switches[s.id]?.[t.id]).length;
      const totalCount = d.sites.length;
      const someOn = onCount > 0;
      const expanded = S.expandedTargets.has(t.id) || Boolean(q);
      const modeText = t.online ? '实时已连接' : t.mode === 'closed' ? '离线可用' : t.mode === 'running_uncontrolled' ? (t.offlineOnly ? '浏览器运行中' : '运行中未接入') : '检测中';
      const sel = S.rowSelections[t.id] || (S.rowSelections[t.id] = {});

      const pendingItems = d.sites.filter(s => {
        const c = d.cells[`${s.id}|${t.id}`];
        return c && (c.state === 'pending' || c.state === 'pending_off' || c.state === 'error');
      });

      let expandedHtml = '';
      if (expanded) {
        const validIds = new Set(sites.map(s => s.id));
        Object.keys(sel).forEach(id => { if (!validIds.has(id)) delete sel[id]; });
        const selCount = Object.values(sel).filter(Boolean).length;
        const allSelected = sites.length > 0 && selCount === sites.length;

        const pills = totalCount ? sites.map(s => {
          const on = Boolean(d.switches[s.id]?.[t.id]);
          const cap = cellCaption(s.id, t.id, on);
          const key = `${s.id}|${t.id}`;
          const checked = Boolean(sel[s.id]);
          const dotColor = cap.state === 'error' ? 'var(--red)' : (cap.state === 'pending' || cap.state === 'pending_off') ? 'var(--orange)' : on ? 'var(--green)' : 'var(--text-3)';
          const pillTitle = `${cap.detail || cap.text || s.label}（点名称勾选，拨右侧小开关单独开关）`;
          return `<div class="site-pill ${on ? 'on' : ''} ${checked ? 'selected' : ''}" title="${esc(pillTitle)}" data-action="site-select" data-target="${esc(t.id)}" data-site="${esc(s.id)}">
            <input type="checkbox" class="site-check" ${checked ? 'checked' : ''} aria-label="选择 ${esc(s.label)}">
            <span class="pill-dot" style="background:${dotColor}"></span>
            <span class="mini-name">${esc(s.shortLabel || s.label)}</span>
            <button class="ios-switch mini ${S.busy.has(key) ? 'busy' : ''}" role="switch" aria-checked="${on}" data-action="toggle" data-site="${esc(s.id)}" data-target="${esc(t.id)}" data-on="${on ? '0' : '1'}" ${S.busy.has(key) ? 'disabled' : ''}><span class="knob"></span></button>
          </div>`;
        }).join('') : `<div style="font-size:0.82rem;color:var(--text-3)">还没有网站账号可放入 — 点击右上角「导入登录态」一次批量收拢浏览器里的登录网站。</div>`;

        expandedHtml = `<div class="agent-sites-wrap">
          ${sites.length ? `<div class="row-batch-bar">
            <label class="select-all-label"><input type="checkbox" class="site-check" data-action="row-select-all" data-id="${esc(t.id)}" ${allSelected ? 'checked' : ''}> 全选</label>
            <span style="font-size:0.78rem;color:var(--text-2)">已选 ${selCount} 项</span>
            <button class="btn small soft" data-action="agent-batch" data-id="${esc(t.id)}" data-on="1" ${!selCount ? 'disabled' : ''}>放入所选</button>
            <button class="btn small" data-action="agent-batch" data-id="${esc(t.id)}" data-on="0" ${!selCount ? 'disabled' : ''}>取出所选</button>
          </div>` : ''}
          <div class="agent-sites">${pills}</div>
          ${pendingItems.length ? `<div style="margin-top:8px;font-size:0.76rem;color:var(--text-2)">待处理：${pendingItems.map(s => esc(s.shortLabel || s.label)).join('、')}（AI 关闭后自动完成；也可单独拨关再拨开重试）</div>` : ''}
        </div>`;
      }

      return `<div class="agent-row ${expanded ? 'expanded' : ''}">
        <div class="agent-row-top">
          ${iconStackHtml(t.iconUrl, t.iconColor, t.iconLetter)}
          <div style="flex:1;min-width:0">
            <div class="agent-title">
              <span>${esc(t.name)}</span>
              <span class="badge ${t.online ? 'green' : t.mode === 'closed' ? 'blue' : t.mode === 'running_uncontrolled' ? 'orange' : 'gray'}">${esc(modeText)}</span>
              ${pendingItems.length && !expanded ? `<span class="badge orange" style="font-weight:500">待生效 ${pendingItems.length}</span>` : ''}
            </div>
            <div class="agent-meta" style="flex-wrap:wrap;row-gap:6px">
              ${variantSelectHtml(t)}
              <span>已开启 ${onCount} / ${totalCount} 个网站</span>
              ${t.otherVariantsSwitches ? `<span style="font-size:0.75rem;color:var(--text-3)">（其他分区另有 ${t.otherVariantsSwitches} 项已开启）</span>` : ''}
              ${!t.online && t.mode === 'running_uncontrolled' && !t.offlinePreferred && !t.offlineOnly ? `<button class="btn small ghost" style="padding:0 4px;font-size:0.75rem" data-action="connect-target" data-id="${esc(t.id)}">点此接入实时控制</button>` : ''}
              ${t.offlineOnly ? '<span style="font-size:0.76rem;color:var(--text-2)">· 独立浏览器引擎，空闲退出或关闭后自动写入</span>' : t.offlinePreferred ? '<span style="font-size:0.76rem;color:var(--text-2)">· 独立内核，关闭内置浏览器后自动写入</span>' : ''}
            </div>
          </div>
          <div class="agent-master">
            <div class="row-quick-btns">
              <button class="btn small soft" data-action="agent-master" data-id="${esc(t.id)}" data-on="1" ${!totalCount ? 'disabled' : ''}>一键开</button>
              <button class="btn small ghost" data-action="agent-master" data-id="${esc(t.id)}" data-on="0" ${!someOn ? 'disabled' : ''}>一键关</button>
            </div>
            <button class="btn small collapse-btn" data-action="toggle-row-expand" data-id="${esc(t.id)}" aria-expanded="${expanded}">${expanded ? '收起 ▴' : `网站 ${totalCount} ▾`}</button>
          </div>
        </div>
        ${expandedHtml}
      </div>`;
    }).join('');

    return `<div class="agent-list">${rows}</div>`;
  }

  function renderClassicGridHtml() {
    const d = S.data;
    const targets = d.targets;
    let sites = d.sites.filter(s => !S.search || s.label.toLowerCase().includes(S.search.toLowerCase()) || s.domain.toLowerCase().includes(S.search.toLowerCase()));
    if (!sites.length || !targets.length) {
      return `<div class="card empty-state"><div class="empty-title">${!sites.length ? '没有匹配的网站账号' : '没有识别到 AI'}</div><div class="empty-desc">你可以通过「导入登录态」批量同步或扫码添加网站；已识别的 AI 可在「AI 行」视图下直接查看。</div><button class="btn primary" data-action="open-browser-import">导入登录态</button></div>`;
    }
    const headCells = targets.map(t => `<th><div class="col-head"><div class="col-head-top">${esc(t.name)}</div><div class="col-sub">${t.online ? '实时控制' : t.mode === 'closed' ? '离线直写' : t.mode === 'running_uncontrolled' ? (t.offlineOnly ? '离线直写（运行中）' : t.offlinePreferred ? '关闭后写入' : '运行未接入') : '检测中'}</div></div></th>`).join('');
    const bodyRows = sites.map(s => {
      const tds = targets.map(t => {
        const on = Boolean(d.switches[s.id]?.[t.id]);
        const cap = cellCaption(s.id, t.id, on);
        const key = `${s.id}|${t.id}`;
        return `<td><div class="cell-box">
          <button class="ios-switch" role="switch" aria-checked="${on}" data-action="toggle" data-site="${esc(s.id)}" data-target="${esc(t.id)}" data-on="${on ? '0' : '1'}" ${S.busy.has(key) ? 'disabled' : ''}><span class="knob"></span></button>
          <button class="cell-caption ${cap.cls}" data-action="cell-detail" data-site="${esc(s.id)}" data-target="${esc(t.id)}">${esc(cap.text)}</button>
        </div></td>`;
      }).join('');
      return `<tr><td><div class="site-cell">
        <div class="avatar" style="background:${esc(s.color)}">${esc(s.letter)}</div>
        <div><div class="site-name">${esc(s.label)}</div><div class="site-meta">${esc(s.domain)}<span class="count-pill">${s.cookieCount}</span></div></div>
      </div></td>${tds}</tr>`;
    }).join('');
    return `<div class="card matrix-wrap"><table class="matrix"><thead><tr><th>网站 / AI</th>${headCells}</tr></thead><tbody>${bodyRows}</tbody></table></div>`;
  }

  // ---------- Vault & Targets & Settings views ----------
  function renderVaultPage() {
    const d = S.data;
    const cards = d.sites.map(s => {
      const chips = d.targets.filter(t => d.switches[s.id]?.[t.id]).map(t => `<span class="chip">${esc(t.name)}</span>`).join('') || '<span class="chip muted">当前未分配给任何 AI</span>';
      return `<div class="info-card">
        <div class="card-head">
          <div class="avatar" style="background:${esc(s.color)}">${esc(s.letter)}</div>
          <div style="flex:1;min-width:0">
            <div class="card-title">${esc(s.label)}</div>
            <div class="card-sub">${esc(s.domain)} · ${s.cookieCount} 个 Cookie · 更新于 ${fmtTime(s.updatedAt)}</div>
          </div>
        </div>
        <div class="chip-row">${chips}</div>
        <div class="card-actions">
          <button class="btn small soft" data-action="verify-site" data-id="${esc(s.id)}">验证在位情况</button>
          <button class="btn small" data-action="rename-site" data-id="${esc(s.id)}" data-label="${esc(s.label)}">重命名</button>
          <button class="btn small danger-soft" data-action="delete-site" data-id="${esc(s.id)}" data-label="${esc(s.label)}">删除</button>
        </div>
      </div>`;
    }).join('');
    $('#content').innerHTML = d.sites.length ? `<div class="grid-cards">${cards}</div>` : `<div class="card empty-state"><div class="empty-title">仓库空空如也</div><div class="empty-desc">点「导入登录态」，浏览器插件、免插件批量直读、扫码添加和从 AI 提取都在这一个面板里。</div><button class="btn primary" data-action="open-browser-import">导入登录态</button></div>`;
  }

  function variantSelectHtml(t) {
    if (!t.variants || t.variants.length < 2) return '';
    return `<select class="select" style="font-size:0.76rem;padding:2px 8px;height:auto;max-width:300px" data-change="group-variant" data-group="${esc(t.groupKey)}" title="选择该 AI 使用的内置浏览器分区/配置（多个分区归属同一 AI，只占一行）">` +
      t.variants.map(v => {
        const st = v.online ? '实时已连接' : v.mode === 'closed' ? '离线可用' : v.mode === 'running_uncontrolled' ? '运行中' : '检测中';
        const ck = v.cookieCount != null ? `${v.cookieCount} Cookie` : '占用中';
        return `<option value="${esc(v.id)}" ${v.id === t.id ? 'selected' : ''}>${esc(v.label)} · ${ck} · ${st}</option>`;
      }).join('') +
      `</select>`;
  }

  function renderTargetsPage() {
    const d = S.data;
    const cards = d.targets.map(t => {
      const badge = t.online ? '<span class="badge green">● 实时控制已连接</span>'
        : t.mode === 'closed' ? `<span class="badge blue">${t.offlinePreferred ? '独立浏览器已关闭 · 可离线写入' : '支持离线直写'}</span>`
        : t.mode === 'running_uncontrolled' ? `<span class="badge orange">${t.offlineOnly ? '内置浏览器运行中 · 空闲后自动写入' : t.offlinePreferred ? '内置浏览器运行中 · 关闭后自动写入' : '运行中 · 未接入实时控制'}</span>`
        : '<span class="badge gray">检测中</span>';
      const curVar = (t.variants || []).find(v => v.id === t.id);
      const partLabel = curVar ? curVar.label : (t.partition ? t.partition : t.profileDir ? `${t.profileDir}（配置目录）` : '默认会话');
      return `<div class="info-card">
        <div class="card-head">
          ${iconStackHtml(t.iconUrl, t.iconColor, t.iconLetter)}
          <div style="flex:1;min-width:0">
            <div class="card-title">${esc(t.name)}</div>
            <div class="card-sub">当前分区：${esc(partLabel)}</div>
          </div>
          ${badge}
        </div>
        ${t.variants && t.variants.length > 1 ? `<div style="margin:8px 0"><div style="font-size:0.75rem;color:var(--text-3);margin-bottom:4px">切换内置浏览器分区（${t.variants.length} 个已识别）</div>${variantSelectHtml(t)}</div>` : ''}
        <div style="font-size:0.76rem;color:var(--text-3);word-break:break-all;margin-bottom:4px">${esc(t.rootDir || '')}</div>
        <div style="font-size:0.78rem;color:var(--text-2)">主程序：${t.exePath ? esc(t.exePath) : '<span style="color:var(--orange)">未自动定位（离线直写仍可用）</span>'}</div>
        <div class="card-actions">
          ${!t.online && !t.offlinePreferred && !t.offlineOnly ? `<button class="btn small primary" data-action="connect-target" data-id="${esc(t.id)}">接入实时控制</button>` : t.online ? `<span class="chip">实时端口 ${t.debugPort || ''}</span>` : t.offlineOnly ? '<span class="chip">离线直写</span>' : '<span class="chip">独立内核 · 关闭后自动写入</span>'}
          <button class="btn small" data-action="agent-master" data-id="${esc(t.id)}" data-on="0">收回当前分区开关</button>
          <button class="btn small" data-action="rename-target" data-id="${esc(t.id)}" data-group="${esc(t.groupKey || '')}" data-label="${esc(t.name)}" data-exe="${esc(t.exePath)}">重命名 / exe</button>
          <button class="btn small ghost" data-action="ignore-target" data-id="${esc(t.id)}">忽略当前分区</button>
        </div>
      </div>`;
    }).join('');
    const ignored = (d.ignoredTargets || []).map(t => `<div class="group-item">
      <div style="flex:1;min-width:0"><div class="card-title" style="font-size:0.88rem">${esc(t.groupName || t.name)}${t.variantLabel && t.groupName ? ` · ${esc(t.variantLabel)}` : ''}</div><div class="card-sub">${esc(t.rootDir)}</div></div>
      <button class="btn small" data-action="unignore-target" data-id="${esc(t.id)}">恢复显示</button>
    </div>`).join('');
    $('#content').innerHTML = `
      <div class="callout">默认只列出本机仍存在的 AI 程序。卸载残留或找不到主程序的目录自动放入下方「已忽略」，你可以随时恢复。</div>
      <div class="grid-cards">${cards || '<div class="card empty-state" style="grid-column:1/-1"><div class="empty-title">尚未识别到内置浏览器</div><button class="btn primary" data-action="scan-targets">扫描新 AI</button></div>'}</div>
      ${ignored ? `<div class="settings-group" style="margin-top:22px"><div class="settings-group-title">已忽略或疑似卸载残留的分区（默认不放进列表）</div><div style="padding:0 16px 14px">${ignored}</div></div>` : ''}`;
  }

  function iosSwitchHtml(id, on) {
    return `<button class="ios-switch" role="switch" aria-checked="${on}" data-action="setting-switch" data-field="${esc(id)}"><span class="knob"></span></button>`;
  }

  function progressBarHtml(u) {
    const pct = typeof u.progress === 'number' ? Math.max(0, Math.min(100, u.progress)) : null;
    const mb = b => (Number(b || 0) / (1024 * 1024)).toFixed(1);
    const spd = u.speedBps > 0 ? `${(u.speedBps / (1024 * 1024)).toFixed(1)} MB/s` : '';
    return `<div style="background:var(--bg-3,#eef0f5);border-radius:999px;height:8px;overflow:hidden;margin:8px 0 6px">
        <div style="height:100%;background:var(--accent,#4f7cff);width:${pct !== null ? pct : 8}%;transition:width .25s"></div>
      </div>
      <div style="font-size:0.76rem;color:var(--text-3)">${pct !== null ? `${pct}% · ` : ''}${mb(u.downloadedBytes)}${u.totalBytes ? '/' + mb(u.totalBytes) : ''} MB${spd ? ' · ' + spd : ''}${u.mirrorUsed ? ' · 当前源：' + esc(u.mirrorUsed) : ''}</div>`;
  }

  function lastResultHtml(u) {
    const r = u.lastResult;
    if (!r || r.state === 'installing') return '';
    if (r.state === 'failed') return `<div style="color:var(--orange);font-size:0.78rem;margin-bottom:6px">上次后台更新未完成：${esc(r.message || '未知原因')}（已尽量恢复原程序；详情见 data/update.log）</div>`;
    if (r.state === 'success') return `<div style="color:var(--text-3);font-size:0.76rem;margin-bottom:6px">上次更新已于 ${r.time ? esc(fmtTime(r.time)) : ''} 完成文件替换${r.version ? '（v' + esc(r.version) + '）' : ''}</div>`;
    return '';
  }

  function updateBoxHtml() {
    const u = (S.data && S.data.updateInfo) || {};
    const lastHtml = lastResultHtml(u);
    if (u.stage) return `<div class="callout" style="margin:0">${esc(u.stage)}${progressBarHtml(u)}</div>${lastHtml}`;
    if (u.checking) return '<span style="color:var(--text-2)">正在查询最新版本（GitHub 官方与镜像源并发查询）…</span>';
    if (u.error) {
      return `<span style="color:var(--orange)">上次检查未完成：${esc(u.error)}</span><div style="font-size:0.76rem;color:var(--text-3);margin-top:4px">可再点一次「检查更新」；若 GitHub 直连受限，默认会自动尝试镜像元数据，也可切换下方下载源偏好。</div>${lastHtml}`;
    }
    if (u.updateAvailable) {
      const assetNote = u.hasPackageAsset
        ? (u.assetDigestTrusted === false
          ? '该 Release 的安装包暂时无法获得可信的 SHA-256 摘要（官方源与镜像交叉核对不足），为避免安装被篡改的包，一键更新已禁用；请稍后重新检查或前往 Releases 页面手动下载。'
          : '便携安装包已就绪，点击右侧「一键更新」会自动测速选择最快可用镜像下载、强校验 SHA-256 后覆盖更新（保留全部登录态数据）。')
        : '该 Release 暂未上传 Windows 便携安装包，请点下方链接前往 Releases 页面查看。';
      return `<div style="color:var(--green);font-weight:600;margin-bottom:4px">发现新版本 v${esc(u.latestVersion)}（当前 v${esc(u.currentVersion || '')}）</div>
        <div style="color:var(--text-2);margin-bottom:6px">${esc(assetNote)}</div>
        ${u.sourceLabel ? `<div style="font-size:0.76rem;color:var(--text-3);margin-bottom:6px">版本信息来源：${esc(u.sourceLabel)}</div>` : ''}
        <div><a href="${esc(u.releaseUrl || 'https://github.com/mengyuruxing/login-hub/releases/latest')}" target="_blank" rel="noreferrer">查看 Release 更新日志 ↗</a></div>${lastHtml}`;
    }
    if (u.checkedAt) {
      return `<span style="color:var(--green)">✓ 当前已是最新版本</span><span style="font-size:0.78rem;color:var(--text-3);margin-left:8px">检查时间 ${esc(fmtTime(u.checkedAt))}</span>
        ${u.sourceLabel ? `<div style="font-size:0.76rem;color:var(--text-3);margin-top:4px">检查来源：${esc(u.sourceLabel)}</div>` : ''}${lastHtml}`;
    }
    return `<span>尚未检查过更新。你可以随时点击右侧「检查更新」手动查询。</span>${lastHtml}`;
  }

  function renderUpdateBox() {
    const box = document.getElementById('updateBox');
    if (!box || !S.data) return;
    box.innerHTML = updateBoxHtml();
    const u = S.data.updateInfo || {};
    const btnApply = document.getElementById('btnApplyUpdate');
    const canApply = Boolean(u.updateAvailable && u.hasPackageAsset && u.assetDigestTrusted !== false);
    if (btnApply) btnApply.style.display = canApply ? '' : 'none';
    if (!btnApply && canApply && S.view === 'settings') {
      // 让右侧出现「一键更新」按钮
      renderSettingsPage();
    }
  }

  function startApplyUpdateFlow(u) {
    openModal({
      title: `一键更新到 v${u.latestVersion} 并重启网关？`,
      bodyHtml: `
        <p style="color:var(--text-2);line-height:1.7">网关会自动测速选择可用下载源（官方或镜像）下载安装包并强校验 SHA-256（校验失败会自动换源），替换程序文件后重启后台服务，并<strong>自动关闭旧界面窗口、打开带新令牌的新窗口</strong>。</p>
        <div class="callout" style="margin:10px 0">你的保险库（<code>vault.dpapi</code>）、插件配对令牌、已导入的网站账号、AI 开关配置和待生效队列都在 <code>data/</code> 目录中，<strong>完全不受影响</strong>；旧代码也会自动备份到 <code>data/update-backup-*</code>。</div>
        <div id="applyLiveProgress" style="margin:8px 0;min-height:22px;font-size:0.84rem;color:var(--text-2)"></div>
        <label class="check-line"><input type="checkbox" id="updConfirmCheck"><span>我已了解更新过程中后台会短暂重启并自动重开界面</span></label>`,
      footHtml: `<button class="btn" data-action="close-modal">取消</button><button class="btn primary" id="applyUpdateOk">立即更新</button>`,
      onMount: () => {
        const okBtn = document.getElementById('applyUpdateOk');
        let pollTimer = null;
        const stopPoll = () => { if (pollTimer) { clearInterval(pollTimer); pollTimer = null; } };
        okBtn.addEventListener('click', async () => {
          if (!document.getElementById('updConfirmCheck').checked) { toast('请先勾选确认项', 'error'); return; }
          okBtn.disabled = true;
          okBtn.textContent = '正在自动选源下载并校验…';
          const box = document.getElementById('applyLiveProgress');
          if (box) box.textContent = '正在获取版本信息并测速选择最快下载源…';
          stopPoll();
          pollTimer = setInterval(async () => {
            try {
              const r = await api('/api/update/status');
              const pu = r.updateInfo || {};
              const b = document.getElementById('applyLiveProgress');
              if (b) b.innerHTML = `<div>${esc(pu.stage || '正在准备更新…')}</div>${pu.downloadedBytes || pu.progress ? progressBarHtml(pu) : ''}`;
            } catch {}
          }, 700);
          try {
            const r = await api('/api/update/apply', 'POST', { confirmed: true });
            stopPoll();
            openModal({
              title: `正在更新到 v${r.version} 并重启`,
              bodyHtml: `<div class="loading-state"><div class="spinner"></div><span>${esc(r.message || '网关正在重启…')}</span></div>
                <p style="font-size:0.84rem;color:var(--text-2);margin-top:10px">${r.mirrorUsed ? `实际下载源：${esc(r.mirrorUsed)}。` : ''}旧窗口会自动关闭并弹出新的网关窗口；若几秒后没有弹出，请双击桌面的「登录态网关」图标。</p>`,
              footHtml: '<button class="btn" data-action="close-modal">知道了</button>',
            });
          } catch (err) {
            stopPoll();
            if (S.data.updateInfo) { S.data.updateInfo.stage = ''; S.data.updateInfo.progress = null; }
            okBtn.disabled = false;
            okBtn.textContent = '重试更新';
            const b = document.getElementById('applyLiveProgress');
            if (b) b.innerHTML = `<div style="color:var(--orange)">${esc(err.message || '更新失败')}</div>`;
            toast(err.message || '更新失败', 'error', 8000);
          }
        });
      },
    });
  }

  function renderSettingsPage() {
    const s = S.data.settings;
    $('#content').innerHTML = `
      <div class="settings-group">
        <div class="settings-group-title">外观与动态效果</div>
        <div class="setting-row">
          <div><div class="setting-label">主题</div><div class="setting-desc">支持跟随系统、浅色或深色</div></div>
          <div class="seg">
            <button data-action="set-theme" data-value="system" class="${s.theme === 'system' ? 'active' : ''}">跟随系统</button>
            <button data-action="set-theme" data-value="light" class="${s.theme === 'light' ? 'active' : ''}">浅色</button>
            <button data-action="set-theme" data-value="dark" class="${s.theme === 'dark' ? 'active' : ''}">深色</button>
          </div>
        </div>
        <div class="setting-row">
          <div><div class="setting-label">文字大小</div><div class="setting-desc">调整整个界面的缩放比例</div></div>
          <div style="display:flex;align-items:center;gap:10px"><input type="range" min="85" max="120" step="5" value="${s.textSize}" data-input="textSize"><span id="tsVal" style="width:38px;text-align:right">${s.textSize}%</span></div>
        </div>
        <div class="setting-row">
          <div><div class="setting-label">减少动态效果</div><div class="setting-desc">关闭弹簧与渐变动画</div></div>
          ${iosSwitchHtml('reduceMotion', s.reduceMotion)}
        </div>
      </div>
      <div class="settings-group">
        <div class="settings-group-title">自动化与启动</div>
        <div class="setting-row">
          <div><div class="setting-label">自动扫描新 AI</div><div class="setting-desc">新发现的 AI 一律默认关闭所有开关</div></div>
          <select class="select" data-change="autoScanMinutes">
            <option value="0" ${s.autoScanMinutes === 0 ? 'selected' : ''}>关闭自动扫描</option>
            <option value="2" ${s.autoScanMinutes === 2 ? 'selected' : ''}>每 2 分钟</option>
            <option value="5" ${s.autoScanMinutes === 5 ? 'selected' : ''}>每 5 分钟</option>
            <option value="15" ${s.autoScanMinutes === 15 ? 'selected' : ''}>每 15 分钟</option>
          </select>
        </div>
        <div class="setting-row">
          <div><div class="setting-label">关闭 AI 后自动执行待生效更改</div><div class="setting-desc">挂起的开关会在对应 AI 关闭后自动完成</div></div>
          ${iosSwitchHtml('autoApplyWhenClosed', s.autoApplyWhenClosed)}
        </div>
        <div class="setting-row">
          <div><div class="setting-label">开机自动启动后台网关</div><div class="setting-desc">登录 Windows 后静默启动，不自动弹出界面</div></div>
          ${iosSwitchHtml('autostart', Boolean(S.data.autostartEnabled))}
        </div>
      </div>
      <div class="settings-group">
        <div class="settings-group-title">安全与隐私</div>
        <div class="setting-row"><div><div class="setting-label">本地加密保险库</div><div class="setting-desc">所有 Cookie 使用 Windows 当前账户 DPAPI 整体加密存储；界面接口永不返回 Cookie 明文。后台只监听 127.0.0.1，带随机令牌与来源校验。</div></div></div>
        <div class="setting-row"><div><div class="setting-label">浏览器同步安全机制</div><div class="setting-desc">Edge/Chrome 的防拷贝 Cookie 通过官方插件在后台用 chrome.cookies 官方接口读取并发送给本机回环网关，不重启浏览器、不用 UAC、无窗口打扰；Firefox 与未加密浏览器支持只读复制临时副本读取，不改原文件。</div></div></div>
      </div>
      <div class="settings-group">
        <div class="settings-group-title">兼容性与自定义（不写死 · 灵活配置）</div>
        <div class="setting-row">
          <div><div class="setting-label">插件自动配对与推送策略</div><div class="setting-desc">默认「仅内置固定 ID」最安全（只认可本插件公钥 ID 的配对与 Cookie 推送）；若使用商店版/自打包不同 ID 的插件，请切「仅白名单内扩展 ID」并填入扩展 ID</div></div>
          <select class="select" data-change="autoPairPolicy">
            <option value="fixed-only" ${s.autoPairPolicy === 'fixed-only' ? 'selected' : ''}>仅内置固定 ID（推荐·默认）</option>
            <option value="allowlist" ${s.autoPairPolicy === 'allowlist' ? 'selected' : ''}>仅白名单内扩展 ID（商店版/多扩展）</option>
            <option value="any-extension" ${s.autoPairPolicy === 'any-extension' ? 'selected' : ''}>允许所有扩展来源（不推荐）</option>
          </select>
        </div>
        <div class="setting-row">
          <div><div class="setting-label">额外允许的扩展 ID 白名单</div><div class="setting-desc">用逗号分隔（白名单策略下生效，内置固定 ID 始终包含）</div></div>
          <input type="text" class="select" style="min-width:240px" id="allowIdsInput" value="${esc((s.allowedExtensionIds || []).join(', '))}" placeholder="扩展ID1, 扩展ID2">
        </div>
        <div class="setting-row">
          <div><div class="setting-label">额外 AI 扫描根目录</div><div class="setting-desc">每行一个路径：可填便携版 AI 的父文件夹或它的 userData 数据目录，保存后自动重新扫描</div></div>
          <div style="display:flex;flex-direction:column;gap:6px;align-items:flex-end">
            <textarea id="extraScanInput" rows="2" class="select" style="min-width:280px" placeholder="D:\绿色软件\某AI">${esc((s.extraScanRoots || []).join('\n'))}</textarea>
            <button class="btn small primary" data-action="save-compat">保存并重新扫描</button>
          </div>
        </div>
      </div>

      <div class="settings-group" id="updateGroup">
        <div class="settings-group-title">版本与更新</div>
        <div class="setting-row">
          <div><div class="setting-label">启动时自动检查新版本</div><div class="setting-desc">只读查询官方与镜像源判断有无更新（API 限流时自动切换官方网页 / 镜像），绝不自动下载或安装；只有你确认后才下载并更新</div></div>
          ${iosSwitchHtml('autoCheckUpdate', s.autoCheckUpdate !== false)}
        </div>
        <div class="setting-row" style="align-items:flex-start">
          <div style="flex:1;min-width:0">
            <div class="setting-label">下载源与镜像策略</div>
            <div class="setting-desc">默认自动测速选择最快可用源；任一源超时或 SHA-256 不一致会自动换下一个源，绝不安装未通过校验的包</div>
          </div>
          <div style="display:flex;flex-direction:column;gap:6px;align-items:flex-end;min-width:230px">
            <select class="select" data-change="updateMirror" style="min-width:210px">
              <option value="auto" ${(!s.updateMirror || s.updateMirror === 'auto') ? 'selected' : ''}>自动选择镜像（推荐）</option>
              <option value="official" ${s.updateMirror === 'official' ? 'selected' : ''}>仅 GitHub 官方直连</option>
              <option value="custom" ${(s.updateMirror && s.updateMirror !== 'auto' && s.updateMirror !== 'official') ? 'selected' : ''}>自定义镜像优先</option>
            </select>
            <div style="display:${(s.updateMirror && s.updateMirror !== 'auto' && s.updateMirror !== 'official') ? 'flex' : 'none'};gap:6px" id="customMirrorRow">
              <input class="input" id="customMirrorInput" style="width:170px;font-size:0.76rem" placeholder="https://..." value="${(s.updateMirror && s.updateMirror !== 'auto' && s.updateMirror !== 'official') ? esc(s.updateMirror) : ''}" />
              <button class="btn small" data-action="save-custom-mirror">保存</button>
            </div>
          </div>
        </div>
        <div class="setting-row" style="align-items:flex-start">
          <div style="flex:1;min-width:0">
            <div class="setting-label">当前版本：<span style="font-weight:600">v${esc(S.data.version || '')}</span></div>
            <div id="updateBox" style="margin-top:8px;font-size:0.84rem;color:var(--text-2);line-height:1.6">${updateBoxHtml()}</div>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end">
            <button class="btn small" data-action="check-update" id="btnCheckUpdate">检查更新</button>
            ${S.data.updateInfo && S.data.updateInfo.updateAvailable && S.data.updateInfo.hasPackageAsset ? `<button class="btn small primary" data-action="apply-update" id="btnApplyUpdate">一键更新到 v${esc(S.data.updateInfo.latestVersion)}</button>` : ''}
          </div>
        </div>
      </div>

      <div class="settings-group">
        <div class="settings-group-title">开源与诊断</div>
        <div class="setting-row"><div><div class="setting-label">完全开源 · MIT License</div><div class="setting-desc">源代码完全开放，不含任何用户数据。官方仓库：<a href="https://github.com/mengyuruxing/login-hub" target="_blank" rel="noreferrer">github.com/mengyuruxing/login-hub</a></div></div></div>
        <div class="setting-row">
          <div><div class="setting-label">工具</div><div class="setting-desc">诊断报告不含任何 Cookie 值</div></div>
          <div style="display:flex;gap:8px"><button class="btn" data-action="download-diag">下载脱敏诊断报告</button><button class="btn danger-soft" data-action="shutdown-hub">停止后台服务</button></div>
        </div>
      </div>`;
  }

  // ---------- Modal helpers ----------
  function openModal({ title, sub = '', bodyHtml = '', footHtml = '', wide = false, onMount }) {
    if (!S.modal) S.modal = { type: 'generic' };
    $('#modalRoot').innerHTML = `
      <div class="modal-backdrop" data-backdrop="1">
        <div class="modal ${wide ? 'wide' : ''}" role="dialog" aria-modal="true">
          <div class="modal-head">
            <div><h2 class="modal-title">${esc(title)}</h2>${sub ? `<p class="modal-sub">${esc(sub)}</p>` : ''}</div>
            <button class="icon-btn" data-action="close-modal" aria-label="关闭">✕</button>
          </div>
          <div class="modal-body" id="modalBody">${bodyHtml}</div>
          <div class="modal-foot" id="modalFoot">${footHtml || '<button class="btn" data-action="close-modal">关闭</button>'}</div>
        </div>
      </div>`;
    if (onMount) onMount();
  }

  function closeModal(silent = false) {
    if (S.modal) {
      if (S.modal.cleanup) { try { S.modal.cleanup(); } catch {} }
    }
    S.modal = null;
    $('#modalRoot').innerHTML = '';
    if (!silent) refresh(false);
  }

  function confirmModal({ title, bodyHtml, okText = '确定', danger = false, onOk }) {
    const id = 'm_' + Math.random().toString(36).slice(2);
    openModal({
      title, bodyHtml,
      footHtml: `<button class="btn" data-action="close-modal">取消</button><button class="btn ${danger ? 'danger-soft' : 'primary'}" id="${id}">${esc(okText)}</button>`,
      onMount: () => {
        document.getElementById(id).addEventListener('click', async e => {
          const b = e.currentTarget; b.disabled = true;
          try { await onOk(b); closeModal(); } catch (err) { b.disabled = false; toast(err.message, 'error', 6000); }
        });
      },
    });
  }

  // ---------- Browser Import & Official Extension Bridge ----------
  async function openBrowserImportModal() {
    if (S.modal && S.modal.cleanup) { try { S.modal.cleanup(); } catch {} }
    S.importTab = 'plugin';
    S.directLoaded = false;
    S.modal = { type: 'browserImportHub' };
    openModal({
      title: '导入登录态',
      sub: '把浏览器里已登录的网站收进网关仓库，再去给各个 AI 拨开关。',
      wide: true,
      bodyHtml: '<div class="loading-state"><div class="spinner"></div><span>正在准备…</span></div>',
      footHtml: '<button class="btn" data-action="close-modal">关闭</button>',
    });
    try {
      const [bRes, pairInfo] = await Promise.all([api('/api/browsers'), api('/api/ext/pair-info')]);
      if (!S.modal || S.modal.type !== 'browserImportHub') return;
      S.modal.pairInfo = pairInfo;
      S.modal.browsers = bRes.browsers || [];
      renderBrowserImportHub();
    } catch (e) {
      S.modal = null;
      $('#modalRoot').innerHTML = '';
      toast(e.message, 'error');
    }
  }

  function renderBrowserImportHub() {
    if (!S.modal || S.modal.type !== 'browserImportHub') return;
    const pairInfo = S.modal.pairInfo;
    const allBrowsers = S.modal.browsers || [];
    const chromiums = allBrowsers.filter(b => b.family === 'chromium');
    const recent = (S.data.extension && S.data.extension.recentSyncs && S.data.extension.recentSyncs[0]) || null;
    const tab = S.importTab || 'plugin';

    const tabsHtml = `<div class="seg" style="margin-bottom:14px">
      <button data-action="import-tab" data-tab="plugin" class="${tab === 'plugin' ? 'active' : ''}">浏览器插件（推荐）</button>
      <button data-action="import-tab" data-tab="direct" class="${tab === 'direct' ? 'active' : ''}">免插件批量直读</button>
      <button data-action="import-tab" data-tab="more" class="${tab === 'more' ? 'active' : ''}">扫码 / 从 AI 提取</button>
    </div>`;

    let body = '';
    let foot = '<button class="btn" data-action="close-modal">关闭</button>';

    if (tab === 'plugin') {
      const opts = chromiums.map(b => `<option value="${esc(b.id)}" ${b.id === 'chrome' ? 'selected' : ''}>${esc(b.name)}</option>`).join('');
      body = `
        <div class="plugin-hero">
          <div style="font-weight:700;font-size:1.02rem">插件后台同步：自动配对令牌，首次同步由你确认</div>
          <div style="font-size:0.84rem;color:var(--text-2);margin-top:6px;line-height:1.6">适合 Edge、Chrome 等带防拷贝加密的浏览器。插件只在本机回环通信。加载后会自动换取配对令牌（不自动上传 Cookie）；默认「指定网站」白名单模式，首次同步请在插件弹窗勾选网站后点「立即同步到网关」。</div>
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-top:14px">
            <select class="select" id="oneClickBrowserSel" style="min-width:230px">${opts || '<option value="edge">Microsoft Edge</option>'}</select>
            <button class="btn primary" style="padding:10px 20px;font-size:0.95rem" data-action="ext-oneclick-go">一键安装插件并导入</button>
            <button class="btn" data-action="ai-prompt" data-kind="install-extension" data-from-sel="1" title="把剩下需手动点击的步骤整理成提示词，发给你电脑里的 AI 执行">交给 AI 装（复制提示词）</button>
          </div>
          <div style="margin-top:12px;font-size:0.8rem;background:var(--surface-solid);border-radius:10px;padding:8px 12px;border:1px solid var(--hairline)">
            ${recent ? '最近插件同步：' + esc(fmtTime(recent.at)) + ' · ' + recent.cookieCount + ' 个 Cookie → ' + recent.siteCount + ' 个网站分组' : (S.data.extension?.lastPingAt ? '插件已连上网关（最近活动 ' + esc(fmtTime(S.data.extension.lastPingAt)) + '）' : '尚未收到插件信号')}
          </div>
        </div>
        <details style="margin-top:12px;font-size:0.82rem;color:var(--text-2)">
          <summary style="cursor:pointer;padding:4px 0">更多选项（手动配对码 / 自定义浏览器）</summary>
          <div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:8px">
            <button class="btn small" data-action="copy-pair">复制配对信息</button>
            <button class="btn small" data-action="ext-open-folder">打开插件文件夹</button>
            ${chromiums.length ? `<select class="select" id="extPageBrowserSel" style="font-size:0.76rem">${chromiums.map(b => `<option value="${esc(b.id)}">${esc(b.name)}</option>`).join('')}</select><button class="btn small" data-action="ext-open-selected">打开扩展页</button>` : ''}
          </div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:12px">
            <input type="text" class="select" id="cbName" placeholder="自定义浏览器名称">
            <input type="text" class="select" id="cbProc" placeholder="进程名（如 msedge）">
            <input type="text" class="select" id="cbExe" placeholder="主程序 exe 完整路径" style="grid-column:1/-1">
            <input type="text" class="select" id="cbUd" placeholder="用户数据目录（含 Local State）" style="grid-column:1/-1">
          </div>
          <button class="btn small primary" style="margin-top:8px" data-action="add-custom-browser">添加自定义浏览器</button>
          <div style="margin-top:8px;font-size:0.75rem;color:var(--text-3)">网关地址：${esc(pairInfo.bridgeUrl)}</div>
        </details>`;
    } else if (tab === 'direct') {
      const selCount = Object.values(S.pickSel || {}).filter(Boolean).length;
      if (S.directLoading || !S.directLoaded) {
        body = `<div class="loading-state"><div class="spinner"></div><span>${S.directLoading ? '正在一次性读取所有可直读的浏览器（只读副本，不改原文件）…' : '正在准备…'}</span></div>`;
        foot = '<button class="btn" data-action="close-modal">关闭</button>';
      } else {
        const groups = S.directGroups || [];
        const srcText = (S.directResult?.sources || []).map(s => `${esc(s.name)}（${s.cookieCount}）`).join('、');
        if (!groups.length) {
          body = `<div class="card empty-state" style="padding:22px 18px">
            <div class="empty-title" style="font-size:1rem">当前没有可免插件直读的浏览器来源</div>
            <div class="empty-desc" style="margin:8px 0 16px">免插件直读只支持 Firefox 和未开启防拷贝加密（ABE）的浏览器。本机的 Edge / Chrome 都受防拷贝保护，请改用插件同步（不会破坏原浏览器数据）。</div>
            <div style="display:flex;gap:8px;justify-content:center"><button class="btn primary" data-action="import-tab" data-tab="plugin">去用插件同步</button><button class="btn" data-action="direct-reload">重新检测</button></div>
          </div>`;
          foot = '<button class="btn" data-action="close-modal">关闭</button>';
        } else {
          const skipText = (S.directResult?.skipped || []).length ? `<div style="font-size:0.78rem;color:var(--text-3);margin-top:6px">${S.directResult.skipped.map(s => `${esc(s.name)}：${esc(s.reason)}`).join('；')}</div>` : '';
          body = `<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;gap:10px;flex-wrap:wrap">
              <div style="font-size:0.84rem;color:var(--text-2)">已一次性合并读取：${srcText || '已读来源'}，共 ${groups.length} 个网站。勾选后下面一次入库。</div>
              <div style="display:flex;gap:6px"><button class="btn small ghost" data-action="pick-all" data-on="1">全选</button><button class="btn small ghost" data-action="pick-all" data-on="0">全不选</button><button class="btn small" data-action="direct-reload">重新读取</button></div>
            </div>
            ${skipText}
            <div id="pickListHost" style="margin-top:8px">${renderDirectPickHtml(groups)}</div>`;
          foot = `<button class="btn" data-action="close-modal">取消</button><button class="btn primary" id="pickCommitBtn" data-action="browser-import-commit" ${selCount ? '' : 'disabled'}>导入所选网站（${selCount}）</button>`;
        }
      }
    } else {
      body = `<div class="grid-cards" style="grid-template-columns:1fr 1fr;gap:12px">
        <div class="card" style="margin:0">
          <div class="card-title">扫码 / 网页登录添加</div>
          <div class="card-sub" style="margin:8px 0 14px">打开一个干净的登录窗口，登录指定网站（支持扫码）后只导入该网站，不碰日常浏览器。</div>
          <button class="btn primary" data-action="open-capture">打开登录添加</button>
        </div>
        <div class="card" style="margin:0">
          <div class="card-title">从 AI 内置浏览器提取</div>
          <div class="card-sub" style="margin:8px 0 14px">某个 AI 里面已经登录好了网站？直接把它的登录态收回保险库再分给其他 AI。</div>
          <button class="btn primary" data-action="open-harvest">选择 AI 并读取</button>
        </div>
      </div>`;
    }

    openModal({
      title: '导入登录态',
      sub: '合并同站多域，一次勾选入库；不创建任何桌面浏览器快捷方式。',
      wide: true,
      bodyHtml: tabsHtml + body,
      footHtml: foot,
    });
    S.modal.type = 'browserImportHub';
    S.modal.pairInfo = pairInfo;
  }

  async function loadDirectAll() {
    if (!S.modal || S.modal.type !== 'browserImportHub') return;
    S.directLoading = true;
    renderBrowserImportHub();
    try {
      const r = await api('/api/browser-import/prepare-all', 'POST', {});
      if (!S.modal || S.modal.type !== 'browserImportHub') return;
      S.browserImportSessionId = r.sessionId;
      S.directResult = r;
      S.directGroups = r.groups || [];
      S.pickSel = {}; S.pickLabels = {};
      S.directGroups.forEach(g => { S.pickSel[g.groupKey] = true; S.pickLabels[g.groupKey] = g.label; });
      S.directLoaded = true;
    } catch (e) {
      toast(e.message, 'error', 6000);
      S.directLoaded = false;
    } finally {
      S.directLoading = false;
    }
    if (S.modal && S.modal.type === 'browserImportHub') renderBrowserImportHub();
  }

  function promptOneClickConfirm(b) {
    const bodyHtml = `
      <div class="callout warn">点确认后网关会自动完成大部分步骤，<strong>不会在你桌面新建任何快捷方式</strong>：<br>
        1. 短暂关闭并重新打开 <strong>${esc(b.name)}</strong>（原标签页自动恢复），自动开启「开发人员模式」并打开扩展管理页。<br>
        2. 插件路径自动放入剪贴板。你在扩展页点一下<strong>「加载解压缩的扩展程序」</strong>→ 按 <strong>Ctrl+V</strong> → 回车。<br>
        3. 装好后永久留在该浏览器里，插件会<strong>自动配对令牌</strong>；首次同步需你点扩展图标勾选网站后点「立即同步到网关」（默认白名单，不自动全量上传）。</div>
      <label class="check-line"><input type="checkbox" id="oneClickAgree"><span>我已保存浏览器里正在编辑的内容，同意重启一次 ${esc(b.name)} 完成准备</span></label>
    `;
    openModal({
      title: `给 ${b.name} 安装同步插件`,
      bodyHtml,
      wide: true,
      footHtml: `<button class="btn" data-action="close-modal">取消</button><button class="btn primary" id="ocConfirmBtn">开始自动准备</button>`,
      onMount: () => {
        document.getElementById('ocConfirmBtn').addEventListener('click', () => {
          if (!document.getElementById('oneClickAgree').checked) { toast('请先勾选确认项', 'error'); return; }
          startOneClickRun(b, 'auto');
        });
      },
    });
  }

  function startOneClickRun(b, mode) {
    S.modal = { type: 'oneClickProgress' };
    openModal({
      title: mode === 'developer-mode' ? '正在准备自动加载…' : '正在一键自动安装插件…',
      sub: '网关正在自动执行，完成后这里会自动变成结果报告，不需要你盯着。',
      wide: true,
      bodyHtml: `
        <div id="ocStatusText" style="font-weight:600">正在关闭并重启浏览器…</div>
        <div class="progress-track"><div class="progress-bar" id="ocProgBar" style="width:15%"></div></div>
        <div id="ocHintText" style="font-size:0.82rem;color:var(--text-2);line-height:1.6"></div>`,
      footHtml: '<button class="btn" data-action="close-modal">后台继续（关闭提示）</button>',
    });

    const baselineRecentAt = (S.data.extension?.recentSyncs?.[0]?.at) || 0;
    let startedAt = Date.now();
    let method = mode;
    let setupDone = false;

    const pollTimer = setInterval(async () => {
      try {
        const st = await api('/api/state');
        S.data = st;
        const latestAt = st.extension?.recentSyncs?.[0]?.at || 0;
        const syncHappened = latestAt >= startedAt - 3000 && latestAt > baselineRecentAt;
        const pingHappened = (st.extension?.lastPingAt || 0) >= startedAt - 3000;

        if (setupDone && method === 'developer-mode-guided') {
          if ($('#ocHintText')) $('#ocHintText').innerHTML = `已完成自动开启开发者模式和打开扩展页。<strong>插件路径已放入剪贴板</strong>：请在扩展页点「加载解压缩的扩展程序」→ 按 Ctrl+V → 回车。<br>嫌麻烦也可以直接点下方「交给 AI 装」复制提示词发给你电脑里的 AI。<br>装好后插件自动配对令牌；首次同步请点扩展图标，勾选白名单网站后点「立即同步到网关」（未经确认不推送 Cookie）。`;
          if ($('#modalFoot') && !document.getElementById('ocPromptBtn')) {
            $('#modalFoot').innerHTML = `<button class="btn" data-action="close-modal">后台继续（关闭提示）</button><button class="btn primary" id="ocPromptBtn" data-action="ai-prompt" data-kind="install-extension" data-browser-id="${esc(b.id)}">交给 AI 装（复制提示词）</button>`;
          }
        }
        if (setupDone && method === 'launch-flag' && !syncHappened) {
          const elapsed = Date.now() - startedAt;
          if ($('#ocStatusText')) $('#ocStatusText').textContent = pingHappened ? '插件已自动配对令牌，等待你确认首次同步…' : `浏览器已重启挂接，正在等待插件自动配对（已等待 ${Math.round(elapsed / 1000)} 秒）…`;
          if ($('#ocProgBar')) $('#ocProgBar').style.width = pingHappened ? '85%' : '55%';
          if ($('#ocHintText')) $('#ocHintText').textContent = pingHappened
            ? '插件已连上网关且不会自动上传 Cookie。请点浏览器右上角「登录态网关」插件图标 → 勾选要同步的网站（默认白名单）→ 点「立即同步到网关」；本页会自动检测入库结果。'
            : '';
          if (elapsed > 38000 && !pingHappened) {
            clearInterval(pollTimer);
            openModal({
              title: '暂未检测到插件回连',
              sub: '可能是该浏览器版本不支持命令行挂接插件参数。可以一键改用开发者模式自动方案。',
              wide: true,
              bodyHtml: '<div class="callout warn">原浏览器已保持正常打开，未被修改全局配置。是否一键改用开发者模式自动准备方案？</div>',
              footHtml: `<button class="btn" data-action="open-browser-import">返回</button><button class="btn primary" id="switchDevBtn">一键改用开发者模式方案</button>`,
              onMount: () => { document.getElementById('switchDevBtn').addEventListener('click', () => startOneClickRun(b, 'developer-mode')); },
            });
          }
        }

        if (syncHappened) {
          clearInterval(pollTimer);
          const recent = st.extension.recentSyncs[0];
          const siteBadges = st.sites.slice(0, 30).map(s => `<span class="chip">${esc(s.label)}（${s.cookieCount}）</span>`).join(' ');
          openModal({
            title: '完成：插件已装好并同步入库！',
            sub: `配对成功，本次同步 ${recent.cookieCount} 个 Cookie；当前仓库共 ${st.sites.length} 个网站分组。`,
            wide: true,
            bodyHtml: `<div style="margin-bottom:10px;color:var(--text-2);font-size:0.85rem">已自动识别以下网站：</div><div class="chip-row">${siteBadges || '<span class="chip muted">本次未新增网站</span>'}</div>`,
            footHtml: `<button class="btn" data-action="close-modal">继续留在本页</button><button class="btn primary" id="goMatrixBtn">去给 AI 拨开关</button>`,
            onMount: () => { document.getElementById('goMatrixBtn').addEventListener('click', () => { closeModal(true); S.view = 'matrix'; renderApp(); }); },
          });
        }
      } catch {}
    }, 1000);
    S.modal.cleanup = () => clearInterval(pollTimer);

    (async () => {
      try {
        const r = await api('/api/ext/one-click-setup', 'POST', { browserId: b.id, mode });
        setupDone = true;
        method = r.method;
        if (r.startedAt) startedAt = r.startedAt;
        if ($('#ocProgBar')) $('#ocProgBar').style.width = '45%';
      } catch (err) {
        clearInterval(pollTimer);
        openModal({
          title: '自动安装未完成', wide: true,
          bodyHtml: `<div class="callout error">${esc(err.message)}</div>`,
          footHtml: '<button class="btn" data-action="open-browser-import">返回</button><button class="btn primary" data-action="close-modal">关闭</button>',
        });
      }
    })();
  }

  function renderDirectPickHtml(groups) {
    return groups.map(g => `<div class="group-item">
      <input type="checkbox" data-pick-check="${esc(g.groupKey)}" ${S.pickSel[g.groupKey] ? 'checked' : ''}>
      <div class="avatar" style="width:34px;height:34px;font-size:0.85rem;border-radius:10px;background:${esc(g.color)}">${esc(g.letter)}</div>
      <input class="lbl-input" type="text" data-pick-label="${esc(g.groupKey)}" value="${esc(S.pickLabels[g.groupKey] || g.label)}">
      <span class="count-pill" style="white-space:nowrap">${g.cookieCount} Cookie</span>
    </div>`).join('') || '<div class="callout">未识别到有效登录 Cookie。</div>';
  }

  function refreshPickBtnCount() {
    const btn = $('#pickCommitBtn');
    const n = Object.values(S.pickSel || {}).filter(Boolean).length;
    if (btn) { btn.textContent = `导入所选网站（${n}）`; btn.disabled = !n; }
  }

  // ---------- Capture modal ----------
  function openCaptureModal() {
    S.captureSel = {};
    S.modal = { type: 'capture', step: 'input' };
    renderCaptureModal();
    const timerId = setInterval(async () => {
      if (!S.modal || S.modal.type !== 'capture' || S.modal.step !== 'pick' || S.captureLoading) return;
      S.captureLoading = true;
      try { updateCaptureGroups(await api('/api/capture/preview'), true); } catch {} finally { S.captureLoading = false; }
    }, 3500);
    S.modal.timer = timerId;
    S.modal.cleanup = () => clearInterval(timerId);
  }

  function renderCaptureModal() {
    if (S.modal.step === 'input') {
      openModal({
        title: '扫码添加网站',
        sub: '适用于少数需要全新扫码登录的网站；已有登录态推荐在「导入登录态」里批量收拢。',
        wide: true,
        bodyHtml: `
          <div class="form-field"><label>网站网址</label><input type="url" id="capUrl" value="https://www.bilibili.com/"></div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px">
            <button class="btn small" data-action="cap-quick" data-url="https://www.bilibili.com/">B站</button>
            <button class="btn small" data-action="cap-quick" data-url="https://mail.qq.com/">QQ邮箱</button>
            <button class="btn small" data-action="cap-quick" data-url="https://www.zhihu.com/">知乎</button>
            <button class="btn small" data-action="cap-quick" data-url="https://changjiang.yuketang.cn/">雨课堂</button>
          </div>`,
        footHtml: `<button class="btn" data-action="close-modal">取消</button><button class="btn primary" data-action="cap-open">打开登录窗口，下一步</button>`,
      });
    } else {
      openModal({
        title: '选择要存入的网站', wide: true,
        sub: '已自动识别登录窗口里的网站。',
        bodyHtml: '<div id="capPreviewBody"><div class="loading-state"><div class="spinner"></div><span>正在识别…</span></div></div>',
        footHtml: `<button class="btn danger-soft" style="margin-right:auto" data-action="cap-cancel">放弃并关闭</button><button class="btn" data-action="cap-refresh">重新识别</button><button class="btn primary" id="capImportBtn" data-action="cap-import">存入保险库</button>`,
      });
      loadCapturePreview();
    }
  }

  function collectCaptureSel() {
    document.querySelectorAll('[data-cap-group]').forEach(el => {
      const k = el.dataset.capGroup;
      S.captureSel[k] = { ...(S.captureSel[k] || { checked: true }), label: el.value };
    });
    document.querySelectorAll('[data-cap-check]').forEach(el => {
      const k = el.dataset.capCheck;
      S.captureSel[k] = { ...(S.captureSel[k] || { label: k }), checked: el.checked };
    });
  }

  async function loadCapturePreview() {
    try { updateCaptureGroups(await api('/api/capture/preview'), false); } catch (e) {
      if ($('#capPreviewBody')) $('#capPreviewBody').innerHTML = `<div class="callout error">${esc(e.message)}</div>`;
    }
  }

  function updateCaptureGroups(preview, keepForm) {
    if (!S.modal || S.modal.type !== 'capture' || S.modal.step !== 'pick') return;
    if (keepForm) collectCaptureSel();
    for (const g of preview.groups) if (!S.captureSel[g.groupKey]) S.captureSel[g.groupKey] = { checked: true, label: g.label };
    const groups = preview.groups.filter(g => S.captureSel[g.groupKey]);
    const count = groups.filter(g => S.captureSel[g.groupKey].checked).length;
    if ($('#capImportBtn')) $('#capImportBtn').textContent = `存入保险库（${count}）`;
    if ($('#capPreviewBody')) {
      $('#capPreviewBody').innerHTML = groups.length ? groups.map(g => {
        const st = S.captureSel[g.groupKey];
        return `<div class="group-item">
          <input type="checkbox" data-cap-check="${esc(g.groupKey)}" ${st.checked ? 'checked' : ''}>
          <div class="avatar" style="width:32px;height:32px;font-size:0.85rem;background:${esc(g.color)}">${esc(g.letter)}</div>
          <input class="lbl-input" type="text" data-cap-group="${esc(g.groupKey)}" value="${esc(st.label)}">
          <span class="count-pill">${g.cookieCount}</span>
        </div>`;
      }).join('') : '<div class="callout">尚未识别到 Cookie，请在登录窗口完成登录后点「重新识别」。</div>';
    }
  }

  // ---------- Harvest modal ----------
  function openHarvestModal() {
    const ts = S.data.targets;
    if (!ts.length) { toast('还没有可提取的目标 AI', 'error'); return; }
    S.harvestSel = {};
    S.harvestTargetId = ts[0].id;
    openModal({
      title: '从 AI 的内置浏览器提取登录态',
      sub: '读取某个 AI 已登录的内置浏览器（无需扫码），自动识别网站。',
      wide: true,
      bodyHtml: `
        <div class="form-field"><label>选择来源 AI</label><select class="select" id="harvestTargetSel" style="width:100%">
          ${ts.map(t => `<option value="${esc(t.id)}">${esc(t.name)}（${t.online ? '实时可读' : t.mode === 'closed' ? '离线可读' : '运行未接入'}）</option>`).join('')}
        </select></div>
        <div id="harvestBody"><div class="callout">选好来源后点下方「读取并识别网站」。</div></div>`,
      footHtml: `<button class="btn" style="margin-right:auto" data-action="harvest-preview">读取并识别网站</button><button class="btn" data-action="close-modal">关闭</button><button class="btn primary" id="harvestGoBtn" data-action="harvest-import" disabled>导入选中网站</button>`,
      onMount: () => {
        document.getElementById('harvestTargetSel').addEventListener('change', e => { S.harvestTargetId = e.target.value; });
      },
    });
  }

  async function runHarvestPreview() {
    const body = $('#harvestBody');
    body.innerHTML = '<div class="loading-state"><div class="spinner"></div><span>正在读取…</span></div>';
    try {
      const r = await api('/api/harvest/preview', 'POST', { targetId: S.harvestTargetId });
      S.harvestSel = {};
      r.groups.forEach(g => { S.harvestSel[g.groupKey] = true; });
      body.innerHTML = r.groups.length ? r.groups.map(g => `
        <label class="group-item" style="cursor:pointer"><input type="checkbox" data-hv-check="${esc(g.groupKey)}" checked>
          <div class="avatar" style="width:32px;height:32px;font-size:0.85rem;background:${esc(g.color)}">${esc(g.letter)}</div>
          <div style="flex:1"><div style="font-weight:600">${esc(g.label)}</div><div style="font-size:0.76rem;color:var(--text-3)">${esc(g.domain)}</div></div>
          <span class="count-pill">${g.cookieCount}</span></label>`).join('') : '<div class="callout">该浏览器内暂无 Cookie。</div>';
      $('#harvestGoBtn').disabled = !r.groups.length;
    } catch (e) {
      body.innerHTML = `<div class="callout error">${esc(e.message)}</div>`;
      $('#harvestGoBtn').disabled = true;
    }
  }

  async function doToggleCell(siteId, targetId, on, immediateRestart = false) {
    const key = `${siteId}|${targetId}`;
    S.busy.add(key);
    renderMatrixTable();
    try {
      const r = await api('/api/toggle', 'POST', { siteId, targetId, on, immediateRestart });
      toast(r.pending ? (r.message || '已加入自动执行队列') : (on ? '已放入登录态' : '已移出登录态'), r.pending ? 'info' : 'success', r.pending ? 4500 : 2200);
    } catch (err) {
      toast(err.message, 'error', 6000);
    } finally {
      S.busy.delete(key);
      await refresh(false);
      renderMatrixTable();
    }
  }

  // ---------- Global event delegation ----------
  document.addEventListener('click', async e => {
    const navBtn = e.target.closest('[data-nav]');
    if (navBtn) { S.view = navBtn.dataset.nav; renderApp(); return; }

    if (e.target.classList.contains('modal-backdrop') && e.target.dataset.backdrop) {
      closeModal();
      return;
    }

    const el = e.target.closest('[data-action]');
    if (!el) return;
    const action = el.dataset.action;

    try {
      if (action === 'close-modal') {
        return closeModal();
      }
      if (action === 'set-matrix-mode') { S.matrixMode = el.dataset.value; renderTopActions(); renderMatrixTable(); return; }
      if (action === 'set-theme') { await api('/api/settings', 'POST', { theme: el.dataset.value }); await refresh(true); return; }

      if (action === 'toggle') {
        return doToggleCell(el.dataset.site, el.dataset.target, el.dataset.on === '1');
      }

      if (action === 'toggle-row-expand') {
        const id = el.dataset.id;
        if (S.expandedTargets.has(id)) S.expandedTargets.delete(id); else S.expandedTargets.add(id);
        saveExpandedRows();
        renderApp();
        return;
      }
      if (action === 'expand-all-rows') {
        if (S.expandedTargets.size) S.expandedTargets.clear();
        else S.data.targets.forEach(t => S.expandedTargets.add(t.id));
        saveExpandedRows();
        renderApp();
        return;
      }
      if (action === 'site-select') {
        const sel = S.rowSelections[el.dataset.target] || (S.rowSelections[el.dataset.target] = {});
        sel[el.dataset.site] = !sel[el.dataset.site];
        renderMatrixTable();
        return;
      }
      if (action === 'row-select-all') {
        const t = S.data.targets.find(x => x.id === el.dataset.id);
        if (!t) return;
        const sel = S.rowSelections[t.id] || (S.rowSelections[t.id] = {});
        const on = el.checked;
        S.data.sites.forEach(s => { sel[s.id] = on; });
        renderMatrixTable();
        return;
      }
      if (action === 'agent-batch') {
        const on = el.dataset.on === '1';
        const t = S.data.targets.find(x => x.id === el.dataset.id);
        if (!t) return;
        const sel = S.rowSelections[t.id] || {};
        const ids = S.data.sites.filter(s => sel[s.id]).map(s => s.id);
        if (!ids.length) return toast('请先勾选要批量控制的网站', 'info');
        confirmModal({
          title: on ? `放入 ${ids.length} 个网站到「${t.name}」？` : `从「${t.name}」取出这 ${ids.length} 个网站？`,
          bodyHtml: `<p>${on ? '将把所选网站的登录态放入该 AI 的内置浏览器。' : '将从该 AI 的内置浏览器移出所选网站的登录态。'}</p>`,
          okText: on ? '放入所选' : '取出所选',
          onOk: async () => {
            const r = await api('/api/agent-master', 'POST', { targetId: t.id, on, siteIds: ids });
            ids.forEach(sid => { sel[sid] = false; });
            await refresh(true);
            toast(on ? `已放入 ${r.okCount} 项${r.pendingCount ? `，${r.pendingCount} 项待 AI 关闭后自动完成` : ''}` : `已取出 ${r.okCount} 项`, 'success');
          },
        });
        return;
      }
      if (action === 'ai-prompt') {
        let browserId = el.dataset.browserId;
        if (el.dataset.fromSel === '1') browserId = $('#oneClickBrowserSel')?.value || browserId;
        return openAiPromptModal({ kind: el.dataset.kind || 'install-extension', browserId, targetId: el.dataset.targetId });
      }

      if (action === 'agent-master') {
        const on = el.dataset.on === '1';
        const btnCount = on ? S.data.sites.length : 0;
        if (on && !btnCount) { toast('请先用右上角「导入登录态」导入网站账号', 'info'); return; }
        confirmModal({
          title: on ? '一键放入全部网站到该 AI？' : '全部取出该 AI 的所有登录态？',
          bodyHtml: `<p>${on ? `将把保险库里 ${btnCount} 个网站账号全部放入该 AI 的内置浏览器。` : '将关闭该 AI 的所有网站开关，并把已放入的登录态全部移出。'}</p>`,
          okText: on ? '全部放入' : '全部取出',
          onOk: async () => {
            const r = await api('/api/agent-master', 'POST', { targetId: el.dataset.id, on });
            await refresh(true);
            toast(on ? `已全部放入（${r.okCount} 项${r.pendingCount ? `，${r.pendingCount} 项待自动完成` : ''}）` : '已全部取出', 'success');
          },
        });
        return;
      }

      if (action === 'global-master') {
        const on = el.dataset.on === '1';
        if (on && !S.data.sites.length) { toast('仓库里还没有网站，请先点右上角「导入登录态」', 'info', 4500); return; }
        confirmModal({
          title: on ? '统一开：全部 AI 放入全部网站？' : '统一关：全部取出？',
          bodyHtml: `<p>${on ? `将把全部 ${S.data.sites.length} 个网站账号放入列表中的所有 AI 内置浏览器。` : '将关闭所有 AI 的所有网站开关并移出登录态。'}</p>`,
          okText: on ? '全部放入' : '全部取出',
          danger: !on,
          onOk: async () => {
            await api('/api/global-master', 'POST', { on });
            await refresh(true);
            toast(on ? '已统一放入全部网站' : '已全部取出', 'success');
          },
        });
        return;
      }

      if (action === 'cell-detail') {
        const site = S.data.sites.find(s => s.id === el.dataset.site);
        const target = S.data.targets.find(t => t.id === el.dataset.target);
        const st = S.data.cells[`${el.dataset.site}|${el.dataset.target}`] || {};
        const on = Boolean(S.data.switches[el.dataset.site]?.[el.dataset.target]);
        if (target?.offlinePreferred) {
          openModal({
            title: `${site?.label || ''} × ${target?.name || ''}`,
            sub: `当前开关：${on ? '开启' : '关闭'} · 状态：${st.text || '—'}`,
            bodyHtml: `<p style="color:var(--text-2)">${esc(st.detail || '')}</p>
              <div class="callout" style="margin-top:10px">这是该 AI 的<strong>独立内置浏览器内核</strong>（由宿主按需拉起，不使用外部调试端口）。保持开关为「开」，当你<strong>在该 AI 里关闭内置浏览器（或直接退出该 AI）</strong>后，网关会在几秒内自动完成写入。</div>`,
            footHtml: `<button class="btn" data-action="verify-one" data-site="${esc(el.dataset.site)}" data-target="${esc(el.dataset.target)}">验证 Cookie</button>
              <button class="btn" data-action="close-modal">关闭</button>
              <button class="btn primary" data-action="ai-prompt" data-kind="connect-target" data-target-id="${esc(target.id)}">交给 AI 排查</button>`,
          });
          return;
        }
        openModal({
          title: `${site?.label || ''} × ${target?.name || ''}`,
          sub: `当前开关：${on ? '开启' : '关闭'} · 状态：${st.text || '—'}`,
          bodyHtml: `<p style="color:var(--text-2)">${esc(st.detail || '点击开关即可放入或移出该网站登录态。')}</p>
            <label class="check-line"><input type="checkbox" id="cellRestartCheck"><span>若需重启：我已保存该 AI 里正在编辑的内容，同意立即关闭并重启它</span></label>`,
          footHtml: `<button class="btn" data-action="verify-one" data-site="${esc(el.dataset.site)}" data-target="${esc(el.dataset.target)}">验证 Cookie</button>
            <button class="btn" data-action="close-modal">关闭</button>
            <button class="btn primary" id="cellImmBtn">立即重启生效</button>`,
          onMount: () => {
            document.getElementById('cellImmBtn').addEventListener('click', async () => {
              if (!document.getElementById('cellRestartCheck').checked) { toast('请先勾选确认项', 'error'); return; }
              const sid = el.dataset.site, tid = el.dataset.target;
              closeModal(true);
              await doToggleCell(sid, tid, on, true);
            });
          },
        });
        return;
      }

      if (action === 'verify-one' || action === 'verify-site') {
        const id = el.dataset.site || el.dataset.id;
        const r = await api(`/api/sites/${encodeURIComponent(id)}/verify`, 'POST', {});
        if (!r.results.length) { toast('当前没有已开启到目标 AI 的授权'); if (S.modal) closeModal(); return; }
        toast(r.results.map(x => `${x.targetName}: ${x.status === 'ok' ? '在位' : x.status === 'missing' ? '缺失' : '未知'}`).join('；'), 'info', 5000);
        if (S.modal) closeModal();
        return;
      }


      if (action === 'scan-targets') {
        el.disabled = true;
        try {
          const r = await api('/api/scan', 'POST', {});
          S.view = S.view === 'settings' ? 'matrix' : S.view;
          await refresh(false);
          renderApp();
          toast(r.newCount > 0 ? `新识别到 ${r.newCount} 个浏览器分区（已默认关闭权限）` : `扫描完成：当前显示 ${S.data.targets.length} 个 AI`, 'success', 4500);
        } finally { el.disabled = false; }
        return;
      }

      // Browser import & extension actions
      if (action === 'open-browser-import') return openBrowserImportModal();
      if (action === 'prune-trackers') {
        confirmModal({
          title: '清理广告与统计跟踪分组？',
          bodyHtml: '<p>将删除纯广告/统计厂商域名（如 doubleclick、33across、rubiconproject 等）的卡片，并收回它们在各 AI 上的开关。<strong>不会删除任何真实网站账号</strong>；以后同步也会自动过滤这些跟踪域名。</p>',
          okText: '清理广告分组', danger: true,
          onOk: async () => {
            const r = await api('/api/sites/prune-trackers', 'POST', { revoke: true });
            await refresh(true);
            toast(`已清理 ${r.removedCount} 个广告跟踪分组，真实账号已保留`, 'success', 5000);
          },
        });
        return;
      }
      if (action === 'import-tab') {
        if (!S.modal || S.modal.type !== 'browserImportHub') return;
        S.importTab = el.dataset.tab || 'plugin';
        renderBrowserImportHub();
        if (S.importTab === 'direct' && !S.directLoaded && !S.directLoading) loadDirectAll();
        return;
      }
      if (action === 'direct-reload') return loadDirectAll();
      if (action === 'ext-oneclick-go') {
        const sel = document.querySelector('#oneClickBrowserSel');
        const b = (S.modal.browsers || []).find(x => x.id === (sel ? sel.value : 'edge')) || (S.modal.browsers || [])[0];
        if (!b) return toast('未找到浏览器', 'error');
        if (b.family === 'firefox') { return toast('Firefox 请直接用下方只读导入或 Firefox 插件包', 'info', 4500); }
        return promptOneClickConfirm(b);
      }
      if (action === 'copy-pair') {
        const txt = S.modal?.pairInfo?.pairString || '';
        if (!txt) return;
        try { await navigator.clipboard.writeText(txt); } catch {
          const ta = document.createElement('textarea'); ta.value = txt; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove();
        }
        el.textContent = '已复制 ✓';
        setTimeout(() => { el.textContent = '复制配对信息'; }, 2000);
        toast('配对信息已复制到剪贴板，去浏览器插件里粘贴即可', 'success');
        return;
      }
      if (action === 'ext-open-folder') { await api('/api/ext/open-folder', 'POST', {}); return; }
      if (action === 'ext-open-edge') { await api('/api/ext/open-extensions-page', 'POST', { browserId: 'edge' }); return; }
      if (action === 'ext-open-selected') {
        const id = $('#extPageBrowserSel')?.value || 'edge';
        await api('/api/ext/open-extensions-page', 'POST', { browserId: id });
        return;
      }
      if (action === 'ext-open-chrome') { await api('/api/ext/open-extensions-page', 'POST', { browserId: 'chrome' }); return; }
      if (action === 'refresh-ext-status') { await refresh(false); toast('状态已刷新'); renderBrowserImportHub(); return; }
      if (action === 'pick-all') {
        document.querySelectorAll('[data-pick-check]').forEach(c => { c.checked = el.dataset.on === '1'; });
        S.pickSel = {};
        document.querySelectorAll('[data-pick-check]').forEach(c => { S.pickSel[c.dataset.pickCheck] = c.checked; });
        refreshPickBtnCount();
        return;
      }
      if (action === 'browser-import-commit') {
        const labels = {};
        document.querySelectorAll('[data-pick-label]').forEach(i => { labels[i.dataset.pickLabel] = i.value; S.pickLabels[i.dataset.pickLabel] = i.value; });
        document.querySelectorAll('[data-pick-check]').forEach(c => { S.pickSel[c.dataset.pickCheck] = c.checked; });
        const keys = Object.entries(S.pickSel).filter(([, on]) => on).map(([k]) => k);
        if (!keys.length) { toast('请至少勾选一个网站', 'error'); return; }
        if (!S.browserImportSessionId) { toast('导入会话已失效，请重新读取', 'error'); return; }
        el.disabled = true;
        try {
          const r = await api('/api/browser-import/commit', 'POST', { sessionId: S.browserImportSessionId, keys, labels });
          closeModal(true);
          S.view = 'matrix';
          await refresh(true);
          toast(`已导入 ${r.imported.length} 个网站登录态，现在可以拨动各 AI 的开关了`, 'success', 5000);
        } catch (err) { el.disabled = false; toast(err.message, 'error'); }
        return;
      }

      if (action === 'open-capture') return openCaptureModal();
      if (action === 'cap-quick') { if ($('#capUrl')) $('#capUrl').value = el.dataset.url; return; }
      if (action === 'cap-open') {
        await api('/api/capture/open', 'POST', { url: $('#capUrl')?.value || 'https://www.bilibili.com/' });
        S.modal.step = 'pick'; renderCaptureModal(); return;
      }
      if (action === 'cap-refresh') return loadCapturePreview();
      if (action === 'cap-cancel') { await api('/api/capture/close', 'POST', {}).catch(() => {}); closeModal(); return; }
      if (action === 'cap-import') {
        collectCaptureSel();
        const keys = Object.entries(S.captureSel).filter(([, v]) => v.checked).map(([k]) => k);
        if (!keys.length) { toast('请至少勾选一个网站', 'error'); return; }
        const labels = {}; keys.forEach(k => { labels[k] = S.captureSel[k].label; });
        const r = await api('/api/capture/import', 'POST', { keys, labels, closeAfter: true });
        closeModal(true); await refresh(true);
        toast(`已存入 ${r.imported.length} 个网站`, 'success');
        return;
      }

      if (action === 'open-harvest') return openHarvestModal();
      if (action === 'harvest-preview') return runHarvestPreview();
      if (action === 'harvest-import') {
        const keys = [...document.querySelectorAll('[data-hv-check]')].filter(x => x.checked).map(x => x.dataset.hvCheck);
        if (!keys.length) { toast('请勾选要导入的网站', 'error'); return; }
        const r = await api('/api/harvest/import', 'POST', { targetId: S.harvestTargetId, keys });
        closeModal(true); await refresh(true); toast(`已提取 ${r.imported.length} 个网站`, 'success');
        return;
      }

      if (action === 'rename-site') {
        openModal({
          title: '重命名网站账号',
          bodyHtml: `<div class="form-field"><input type="text" id="renameVal" value="${esc(el.dataset.label)}"></div>`,
          footHtml: `<button class="btn" data-action="close-modal">取消</button><button class="btn primary" id="rnOk">保存</button>`,
          onMount: () => {
            document.getElementById('rnOk').addEventListener('click', async () => {
              await api(`/api/sites/${encodeURIComponent(el.dataset.id)}/rename`, 'POST', { label: $('#renameVal').value });
              closeModal(true); await refresh(true);
            });
          },
        });
        return;
      }

      if (action === 'delete-site') {
        confirmModal({
          title: `删除「${el.dataset.label}」？`, bodyHtml: '<p>删除前会先收回它在各 AI 里的开关。</p>', okText: '收回并删除', danger: true,
          onOk: async () => { await api(`/api/sites/${encodeURIComponent(el.dataset.id)}/delete`, 'POST', {}); await refresh(true); toast('已删除', 'success'); },
        });
        return;
      }

      if (action === 'connect-target') {
        const t = S.data.targets.find(x => x.id === el.dataset.id);
        if (!t) return;
        if (t.offlinePreferred) {
          openModal({
            title: `${t.name}：独立内核浏览器说明`,
            bodyHtml: '<p style="color:var(--text-2)">该内置浏览器由宿主 AI 通过内部通道按需启动，不支持外部带调试端口重启（强行重启宿主主程序也无法带上它的内置浏览器）。</p><div class="callout" style="margin-top:10px">正确用法：直接在「开关总览」打开需要的网站开关，开关会显示「待生效」；当你在该 AI 内<strong>关闭内置浏览器</strong>后，网关会自动完成写入。</div>',
            footHtml: `<button class="btn" data-action="close-modal">知道了</button><button class="btn primary" data-action="ai-prompt" data-kind="connect-target" data-target-id="${esc(t.id)}">交给 AI 排查（提示词）</button>`,
          });
          return;
        }
        openModal({
          title: `接入实时控制：${t.name}`,
          bodyHtml: `
            ${t.running ? '<div class="callout warn">该 AI 当前正在运行。首次开启实时控制需要<strong>关闭并重新启动它一次</strong>。请确认已保存它的工作内容。</div>' : '<p style="color:var(--text-2)">该 AI 当前未运行，将直接以开启内部端口的方式启动。</p>'}
            <label class="check-line"><input type="checkbox" id="connCheck"><span>我已保存该 AI 中的工作内容，同意${t.running ? '关闭并重启' : '启动'}它</span></label>`,
          footHtml: `<button class="btn" style="margin-right:auto" data-action="ai-prompt" data-kind="connect-target" data-target-id="${esc(t.id)}">交给 AI 排查（提示词）</button><button class="btn" data-action="close-modal">取消</button><button class="btn primary" id="connOk">开始接入</button>`,
          onMount: () => {
            document.getElementById('connOk').addEventListener('click', async ev => {
              if (!document.getElementById('connCheck').checked) { toast('请先勾选确认项', 'error'); return; }
              ev.currentTarget.disabled = true;
              closeModal(true);
              try {
                await api(`/api/targets/${encodeURIComponent(t.id)}/connect`, 'POST', { confirmedRestart: true });
                toast(`${t.name} 实时控制已接通`, 'success');
              } catch (err) {
                openModal({
                  title: `「${t.name}」实时接入未完成`,
                  bodyHtml: `<div class="callout warn">${esc(err.message)}</div><p style="font-size:0.84rem;color:var(--text-2);margin-top:10px">这不影响「离线直写」（开关保持开，AI 关闭后自动写入）。如果希望实时生效，可生成提示词交给你的 AI 在本机排查。</p>`,
                  footHtml: `<button class="btn" data-action="close-modal">知道了</button><button class="btn primary" data-action="ai-prompt" data-kind="connect-target" data-target-id="${esc(t.id)}">交给 AI 排查（复制提示词）</button>`,
                });
              }
              await refresh(true);
            });
          },
        });
        return;
      }

      if (action === 'rename-target') {
        openModal({
          title: '编辑目标名称与主程序',
          bodyHtml: `<div class="form-field"><label>显示名称</label><input type="text" id="rtName" value="${esc(el.dataset.label)}"></div><div class="form-field"><label>主程序 exe</label><input type="text" id="rtExe" value="${esc(el.dataset.exe)}"></div>`,
          footHtml: `<button class="btn" data-action="close-modal">取消</button><button class="btn primary" id="rtOk">保存</button>`,
          onMount: () => {
            document.getElementById('rtOk').addEventListener('click', async () => {
              try {
                await api(`/api/targets/${encodeURIComponent(el.dataset.id)}/rename`, 'POST', { name: $('#rtName').value, exePath: $('#rtExe').value, groupKey: el.dataset.group || '' });
                closeModal(true); await refresh(true);
                toast('已保存', 'success');
              } catch (err) { toast(err.message || '保存失败', 'error', 6500); }
            });
          },
        });
        return;
      }

      if (action === 'ignore-target') { await api(`/api/targets/${encodeURIComponent(el.dataset.id)}/ignore`, 'POST', { ignored: true }); await refresh(true); toast('已隐藏到忽略列表'); return; }
      if (action === 'unignore-target') { await api(`/api/targets/${encodeURIComponent(el.dataset.id)}/ignore`, 'POST', { ignored: false }); await refresh(true); toast('已恢复显示', 'success'); return; }

      if (action === 'manual-target') {
        openModal({
          title: '手动添加 AI 浏览器目录',
          bodyHtml: `<div class="form-field"><label>数据目录（支持 Partitions、Default / Profile、EBWebView、User Data 或直接 Cookies 所在目录）</label><input type="text" id="mtRoot" placeholder="例如 C:\\Users\\<用户名>\\AppData\\Local\\某AI\\User Data"></div><div class="form-field"><label>名称（可选，不填则自动识别）</label><input type="text" id="mtName" placeholder="例如：某AI 内置浏览器"></div><div class="form-field"><label>主程序 exe（可选）</label><input type="text" id="mtExe"></div>`,
          footHtml: `<button class="btn" data-action="close-modal">取消</button><button class="btn primary" id="mtOk">查找并添加</button>`,
          onMount: () => {
            document.getElementById('mtOk').addEventListener('click', async ev => {
              const btn = ev.currentTarget;
              btn.disabled = true;
              try {
                const payload = { rootDir: $('#mtRoot').value, name: $('#mtName').value, exePath: $('#mtExe').value };
                const r = await api('/api/targets/manual', 'POST', payload);
                if (r.needPick && Array.isArray(r.candidates)) {
                  openModal({
                    title: '该目录下有多个浏览器配置/分区',
                    sub: '请选择该 AI 内置浏览器实际使用的那一个（也可全部添加后在开关页对比）：',
                    wide: true,
                    bodyHtml: r.candidates.map((c, i) => `<label class="group-item" style="cursor:pointer"><input type="radio" name="mtPick" value="${i}" ${i === 0 ? 'checked' : ''}><div style="flex:1;min-width:0"><div style="font-weight:600">${esc(c.name)}</div><div style="font-size:0.76rem;color:var(--text-3);word-break:break-all">${esc(c.cookieDb)}</div></div></label>`).join(''),
                    footHtml: `<button class="btn" data-action="close-modal">取消</button><button class="btn" id="mtAddAll">全部添加</button><button class="btn primary" id="mtPickOk">添加所选</button>`,
                    onMount: () => {
                      const finish = async (extra, label) => {
                        try {
                          const rr = await api('/api/targets/manual', 'POST', { ...payload, ...extra });
                          closeModal(true);
                          await refresh(true);
                          toast(`已添加：${label}`, 'success');
                        } catch (e) { toast(e.message || '添加失败', 'error', 6500); }
                      };
                      document.getElementById('mtPickOk').addEventListener('click', () => {
                        const sel = document.querySelector('input[name="mtPick"]:checked');
                        const idx = sel ? Number(sel.value) : 0;
                        const chosen = r.candidates[idx];
                        finish({ cookieDb: chosen.cookieDb }, chosen.name);
                      });
                      document.getElementById('mtAddAll').addEventListener('click', () => {
                        finish({ allCandidates: true }, `所选 ${r.candidates.length} 个配置`);
                      });
                    },
                  });
                  return;
                }
                closeModal(true);
                await refresh(true);
                toast(r.alreadyExists ? '该目录已在列表中（已为你恢复显示）' : '已添加目录', 'success');
              } catch (err) {
                toast(err.message || '添加失败', 'error', 7000);
                btn.disabled = false;
              }
            });
          },
        });
        return;
      }

      if (action === 'check-update') {
        S.data.updateInfo = { ...(S.data.updateInfo || {}), checking: true, error: '' };
        renderUpdateBox();
        const btn = document.getElementById('btnCheckUpdate');
        if (btn) { btn.disabled = true; btn.textContent = '检查中…'; }
        try {
          const r = await api('/api/update/check?force=1');
          S.data.updateInfo = r.updateInfo;
        } catch (err) {
          S.data.updateInfo = { ...(S.data.updateInfo || {}), checking: false, error: err.message };
        } finally {
          if (S.data.updateInfo) S.data.updateInfo.checking = false;
          renderApp();
        }
        return;
      }

      if (action === 'save-custom-mirror') {
        const v = ($('#customMirrorInput')?.value || '').trim();
        if (!v) { toast('请填写镜像前缀地址，例如 https://gh-proxy.com/', 'error'); return; }
        await api('/api/settings', 'POST', { updateMirror: v });
        toast('自定义镜像已保存（失效时会自动回退官方与其他镜像）', 'success');
        await refresh(true);
        return;
      }
      if (action === 'apply-update') {
        const u = S.data.updateInfo || {};
        if (!u.updateAvailable) { toast('当前没有检测到新版本，请先点「检查更新」', 'info'); return; }
        if (u.hasPackageAsset && u.assetDigestTrusted === false) { toast('暂时无法获得可信的 SHA-256 摘要，已拒绝一键更新；请稍后重新检查或前往 Releases 手动下载', 'error', 7000); return; }
        startApplyUpdateFlow(u);
        return;
      }

      if (action === 'save-compat') {
        const lines = ($('#extraScanInput')?.value || '').split(/[\n,，]+/).map(x => x.trim()).filter(Boolean);
        const ids = ($('#allowIdsInput')?.value || '').split(/[,，\s]+/).map(x => x.trim()).filter(Boolean);
        await api('/api/settings', 'POST', { extraScanRoots: lines, allowedExtensionIds: ids });
        toast('兼容性设置已保存，正在后台重新扫描', 'success');
        setTimeout(() => refresh(true), 2500);
        return;
      }
      if (action === 'add-custom-browser') {
        await api('/api/custom-browsers', 'POST', { name: $('#cbName')?.value, exePath: $('#cbExe')?.value, userDataDir: $('#cbUd')?.value, processName: $('#cbProc')?.value });
        toast('已添加自定义浏览器', 'success');
        return openBrowserImportModal();
      }
      if (action === 'remove-custom-browser') {
        await api('/api/custom-browsers/remove', 'POST', { id: el.dataset.id });
        return openBrowserImportModal();
      }
      if (action === 'setting-switch') {
        const field = el.dataset.field;
        const next = !(el.getAttribute('aria-checked') === 'true');
        if (field === 'autostart') await api('/api/autostart', 'POST', { enabled: next });
        else await api('/api/settings', 'POST', { [field]: next });
        await refresh(true);
        return;
      }

      if (action === 'download-diag') {
        const res = await fetch('/api/diagnostics', { headers: { 'X-Hub-Token': token } });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(await res.blob()); a.download = 'login-hub-diagnostics.json'; a.click();
        URL.revokeObjectURL(a.href);
        return;
      }

      if (action === 'shutdown-hub') {
        confirmModal({
          title: '停止后台网关服务？', bodyHtml: '<p>停止后后台服务与当前界面窗口都会关闭；下次双击桌面「登录态网关」图标会一并重新启动。</p>', okText: '停止服务', danger: true,
          onOk: async () => {
            await api('/api/shutdown', 'POST', {}).catch(() => {});
            $('#content').innerHTML = '<div class="card empty-state"><div class="empty-title">后台服务已停止</div></div>';
            setTimeout(() => { try { window.close(); } catch {} }, 600);
          },
        });
        return;
      }
    } catch (err) {
      toast(err.message || '操作失败', 'error', 6500);
    }
  });

  document.addEventListener('change', async e => {
    const el = e.target;
    try {
      if (el.dataset.change === 'group-variant') {
        await api('/api/targets/select-variant', 'POST', { groupKey: el.dataset.group, targetId: el.value });
        await refresh(true);
        return;
      }
      if (el.dataset.change === 'autoPairPolicy') {
        await api('/api/settings', 'POST', { autoPairPolicy: el.value });
        await refresh(true);
        return;
      }
      if (el.dataset.change === 'autoScanMinutes') {
        await api('/api/settings', 'POST', { autoScanMinutes: Number(el.value) });
        await refresh(true);
      } else if (el.dataset.change === 'updateMirror') {
        if (el.value === 'custom') {
          const row = document.getElementById('customMirrorRow');
          if (row) row.style.display = 'flex';
          document.getElementById('customMirrorInput')?.focus();
          return;
        }
        const row = document.getElementById('customMirrorRow');
        if (row) row.style.display = 'none';
        await api('/api/settings', 'POST', { updateMirror: el.value });
        toast('下载源偏好已保存', 'success');
        await refresh(true);
      } else if (el.hasAttribute('data-pick-check')) {
        S.pickSel[el.dataset.pickCheck] = el.checked;
        refreshPickBtnCount();
      }
    } catch (err) { toast(err.message, 'error'); }
  });

  document.addEventListener('input', async e => {
    if (e.target.hasAttribute('data-pick-label')) {
      S.pickLabels[e.target.dataset.pickLabel] = e.target.value;
    }
    if (e.target.id === 'matrixSearch') {
      S.search = e.target.value;
      renderMatrixTable();
    }
    if (e.target.dataset?.input === 'textSize') {
      $('#tsVal').textContent = e.target.value + '%';
      document.documentElement.style.setProperty('--zoom', String(Number(e.target.value) / 100));
      clearTimeout(S._tsTimer);
      S._tsTimer = setTimeout(() => api('/api/settings', 'POST', { textSize: Number(e.target.value) }).catch(() => {}), 350);
    }
  });

  setInterval(async () => {
    if (document.visibilityState !== 'visible') return;
    if (S.modal || S.busy.size) return;
    try {
      const st = await api('/api/state');
      const sig = stateSignature(st);
      if (sig === S.lastSig) return;
      S.lastSig = sig;
      S.data = st;
      applyAppearance(st.settings);
      if (S.view === 'matrix') renderMatrixTable();
      else if (S.view === 'targets') renderTargetsPage();
      else if (S.view === 'vault') renderVaultPage();
    } catch {}
  }, 5000);

  refresh(true);
})();
