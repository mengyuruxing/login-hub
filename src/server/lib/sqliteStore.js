const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');
const { encryptV10, decryptV10, nowChromeTime, toChromeTime } = require('./cryptoV10');
const { normalizeCookie } = require('./siteCatalog');

function isLockError(err) {
  const msg = String(err?.message || err || '');
  return err?.code === 'DB_LOCKED' || err?.code === 'EBUSY' || err?.code === 'EPERM'
    || err?.errcode === 5 || err?.errcode === 6
    || /database is locked|database table is locked|SQLITE_BUSY|unable to open database file|resource busy or locked|sharing violation/i.test(msg);
}

function toDbLockedError(err) {
  if (isLockError(err)) {
    const e = new Error('Cookie 数据库正被目标进程独占占用（关闭该 AI 或对应内置浏览器后自动写入）');
    e.code = 'DB_LOCKED';
    e.cause = err;
    return e;
  }
  return err;
}

function open(file, writable = false) {
  if (!fs.existsSync(file)) throw new Error(`Cookie 数据库不存在: ${file}`);
  try {
    // Windows 下部分 AI（ZCode、WorkBuddy 默认会话等）运行时对 Cookies 加独占文件锁，
    // 打开即抛 EBUSY / unable to open database file；统一转 DB_LOCKED 供上层进入待生效队列。
    const fd = fs.openSync(file, writable ? 'r+' : 'r');
    fs.closeSync(fd);
    const db = new DatabaseSync(file, { readOnly: !writable });
    db.exec('PRAGMA busy_timeout = 3000');
    return db;
  } catch (err) {
    throw toDbLockedError(err);
  }
}

function domainSummary(cookieDb) {
  const db = open(cookieDb, false);
  try {
    const rows = db.prepare('SELECT host_key AS host, count(*) AS n FROM cookies GROUP BY host_key').all();
    let total = 0;
    for (const r of rows) total += Number(r.n);
    return { totalCookies: total, domains: rows.map(r => ({ host: String(r.host), count: Number(r.n) })) };
  } finally {
    db.close();
  }
}

function sampleDomains(cookieDb, limit = 8) {
  const db = open(cookieDb, false);
  try {
    return db.prepare('SELECT host_key AS h FROM cookies GROUP BY host_key ORDER BY count(*) DESC LIMIT ?').all(limit).map(r => String(r.h).replace(/^\./, '')).filter(Boolean);
  } finally {
    db.close();
  }
}

function inspectFormat(db) {
  const row = db.prepare('SELECT count(*) AS total, sum(CASE WHEN length(encrypted_value) > 0 THEN 1 ELSE 0 END) AS enc FROM cookies').get();
  const total = Number(row.total), enc = Number(row.enc || 0);
  return { useV10: total > 0 && enc >= total / 2 };
}

function chromeSameSite(c) {
  if (c.sameSite === 'None') return -1;
  if (c.sameSite === 'Strict') return 2;
  if (c.sameSite === 'Lax') return 1;
  return 0;
}

function chromePriority(p) {
  const s = String(p).toLowerCase();
  if (s === 'low') return 0;
  if (s === 'high') return 2;
  return 1;
}

function buildRowValues(colDefs, cookie, encryptedBlob, useV10) {
  const now = nowChromeTime();
  const hasExp = cookie.expires && cookie.expires > 0 ? 1 : 0;
  const exp = hasExp ? toChromeTime(cookie.expires) : 0n;
  const map = {
    creation_utc: now,
    host_key: cookie.domain,
    top_frame_site_key: '',
    top_frame_party: '',
    name: cookie.name,
    value: useV10 ? '' : String(cookie.value),
    encrypted_value: useV10 ? encryptedBlob : Buffer.alloc(0),
    path: cookie.path || '/',
    expires_utc: exp,
    is_secure: cookie.secure ? 1 : 0,
    is_httponly: cookie.httpOnly ? 1 : 0,
    last_access_utc: now,
    has_expires: hasExp,
    is_persistent: hasExp,
    priority: chromePriority(cookie.priority),
    samesite: chromeSameSite(cookie),
    source_scheme: cookie.secure ? 2 : 1,
    source_port: cookie.secure ? 443 : 80,
    last_update_utc: now,
    source_type: 1,
    has_cross_site_ancestor: 1,
  };
  const outCols = [];
  const outVals = [];
  for (const c of colDefs) {
    if (Object.prototype.hasOwnProperty.call(map, c.name)) {
      outCols.push(c.name);
      outVals.push(map[c.name]);
    } else if (c.dflt_value !== null && c.dflt_value !== undefined) {
      continue;
    } else if (!c.notnull) {
      continue;
    } else if (String(c.type).toUpperCase() === 'BLOB') {
      outCols.push(c.name);
      outVals.push(Buffer.alloc(0));
    } else if (/TEXT/i.test(c.type)) {
      outCols.push(c.name);
      outVals.push('');
    } else {
      outCols.push(c.name);
      outVals.push(0);
    }
  }
  return { cols: outCols, vals: outVals };
}

function applyOffline(cookieDb, cookies, aesKey = null) {
  const normalized = cookies.map(normalizeCookie).filter(c => c.name && c.domain);
  const db = open(cookieDb, true);
  const appliedKeys = [];
  try {
    try {
      const colDefs = db.prepare('PRAGMA table_info(cookies)').all();
      const { useV10 } = inspectFormat(db);
      if (useV10 && !aesKey) throw new Error('该 AI 的分区使用 v10 加密 Cookie，但未能解出密钥');
      const insertStmts = new Map();
      const del = db.prepare('DELETE FROM cookies WHERE host_key = ? AND name = ? AND path = ?');
      db.exec('BEGIN IMMEDIATE');
      try {
        for (const c of normalized) {
          del.run(c.domain, c.name, c.path || '/');
          const blob = useV10 ? encryptV10(c.value, aesKey) : Buffer.alloc(0);
          const { cols, vals } = buildRowValues(colDefs, c, blob, useV10);
          const sql = `INSERT INTO cookies (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`;
          if (!insertStmts.has(sql)) insertStmts.set(sql, db.prepare(sql));
          insertStmts.get(sql).run(...vals);
          appliedKeys.push({ name: c.name, domain: c.domain, path: c.path || '/' });
        }
        db.exec('COMMIT');
      } catch (e) {
        try { db.exec('ROLLBACK'); } catch {}
        throw e;
      }
      return { appliedCount: appliedKeys.length, appliedKeys, mode: 'offline' };
    } catch (e) {
      throw toDbLockedError(e);
    }
  } finally {
    db.close();
  }
}

function revokeOffline(cookieDb, keyTuples) {
  const db = open(cookieDb, true);
  let removed = 0;
  try {
    try {
      const del = db.prepare('DELETE FROM cookies WHERE host_key = ? AND name = ? AND path = ?');
      db.exec('BEGIN IMMEDIATE');
      try {
        for (const t of keyTuples) {
          const info = del.run(t.domain, t.name, t.path || '/');
          removed += Number(info.changes || 0);
        }
        db.exec('COMMIT');
      } catch (e) {
        try { db.exec('ROLLBACK'); } catch {}
        throw e;
      }
      return { removedCount: removed, mode: 'offline' };
    } catch (e) {
      throw toDbLockedError(e);
    }
  } finally {
    db.close();
  }
}

function countKeysPresentOffline(cookieDb, keyTuples, aesKey = null) {
  const db = open(cookieDb, false);
  try {
    let present = 0;
    const stmt = db.prepare('SELECT value, encrypted_value FROM cookies WHERE host_key = ? AND name = ? AND path = ?');
    for (const t of keyTuples) {
      const r = stmt.get(t.domain, t.name, t.path || '/');
      if (r) present++;
    }
    return present;
  } finally {
    db.close();
  }
}

function readAllCookiesPlain(cookieDb, aesKey = null) {
  const db = open(cookieDb, false);
  try {
    const rows = db.prepare('SELECT host_key, name, value, encrypted_value, path, CAST(expires_utc AS REAL) AS exp, is_secure, is_httponly, samesite, priority FROM cookies').all();
    const out = [];
    for (const r of rows) {
      const blob = Buffer.from(r.encrypted_value || []);
      let value = r.value || '';
      if (blob.length > 3 && blob.subarray(0, 3).toString('ascii') === 'v10') {
        if (!aesKey) continue;
        try { value = decryptV10(blob, aesKey); } catch { continue; }
      }
      out.push(normalizeCookie({
        domain: String(r.host_key), name: String(r.name), value, path: r.path,
        expires: r.exp ? Number(r.exp) : 0, secure: Number(r.is_secure) === 1,
        httpOnly: Number(r.is_httponly) === 1, sameSite: Number(r.samesite),
        priority: Number(r.priority) === 0 ? 'Low' : Number(r.priority) === 2 ? 'High' : 'Medium',
      }));
    }
    return out;
  } finally {
    db.close();
  }
}

module.exports = { domainSummary, sampleDomains, applyOffline, revokeOffline, countKeysPresentOffline, readAllCookiesPlain, isLockError };
