class CdpClient {
  constructor() {
    this.ws = null;
    this.seq = 0;
    this.pending = new Map();
  }

  static async connect(wsUrl, timeoutMs = 8000) {
    const client = new CdpClient();
    const ws = new WebSocket(wsUrl);
    client.ws = ws;
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('CDP WebSocket 连接超时')), timeoutMs);
      ws.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
      ws.addEventListener('error', () => { clearTimeout(timer); reject(new Error('CDP WebSocket 连接失败')); }, { once: true });
    });
    ws.addEventListener('message', ev => {
      let msg;
      try { msg = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data)); } catch { return; }
      if (msg.id && client.pending.has(msg.id)) {
        const p = client.pending.get(msg.id);
        client.pending.delete(msg.id);
        clearTimeout(p.timer);
        if (msg.error) p.reject(new Error(msg.error.message || 'CDP error'));
        else p.resolve(msg.result || {});
      }
    });
    ws.addEventListener('close', () => {
      for (const [, p] of client.pending) {
        clearTimeout(p.timer);
        p.reject(new Error('CDP 连接已断开'));
      }
      client.pending.clear();
    });
    return client;
  }

  send(method, params = {}, sessionId, timeoutMs = 12000) {
    if (typeof sessionId === 'number') { timeoutMs = sessionId; sessionId = undefined; }
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return Promise.reject(new Error('CDP 未连接'));
    const id = ++this.seq;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP ${method} 超时`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify(payload));
    });
  }

  close() {
    if (this.ws) {
      try { this.ws.close(); } catch {}
      this.ws = null;
    }
  }
}

async function fetchJson(url, timeoutMs = 2500) {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function isPortCdp(port) {
  try {
    const j = await fetchJson(`http://127.0.0.1:${port}/json/version`, 1200);
    return Boolean(j && j.webSocketDebuggerUrl);
  } catch {
    return false;
  }
}

async function getVersion(port) {
  return fetchJson(`http://127.0.0.1:${port}/json/version`, 2500);
}

async function listTargets(port) {
  return fetchJson(`http://127.0.0.1:${port}/json/list`, 2500);
}

async function findFreePort(start, end = start + 200, exclude = []) {
  const net = require('node:net');
  const skip = new Set((exclude || []).map(Number));
  for (let p = start; p <= end; p++) {
    if (skip.has(p)) continue;
    const free = await new Promise(resolve => {
      const srv = net.createServer();
      srv.once('error', () => resolve(false));
      srv.once('listening', () => srv.close(() => resolve(true)));
      srv.listen(p, '127.0.0.1');
    });
    if (free) return p;
  }
  throw new Error('没有可用的本地端口');
}

module.exports = { CdpClient, isPortCdp, getVersion, listTargets, findFreePort };
