const fs = require('node:fs');
const { ensureDir, shortHash } = require('./paths');
const { groupCookies, matchCookiesToGroup, rootDomain } = require('./siteCatalog');

class Vault {
  constructor(dpapi, filePath) {
    this.dpapi = dpapi;
    this.filePath = filePath;
    this.data = { version: 1, sites: [] };
    this.loaded = false;
  }

  async load() {
    ensureDir(require('node:path').dirname(this.filePath));
    if (fs.existsSync(this.filePath)) {
      const enc = fs.readFileSync(this.filePath);
      const plain = await this.dpapi.unprotect(enc);
      if (!plain) throw new Error('保险库解密失败（可能不是当前 Windows 账户加密的）');
      this.data = JSON.parse(plain.toString('utf8'));
    }
    this.loaded = true;
    return this;
  }

  async save() {
    const buf = Buffer.from(JSON.stringify(this.data), 'utf8');
    const enc = await this.dpapi.protect(buf);
    if (!enc) throw new Error('保险库加密失败');
    ensureDir(require('node:path').dirname(this.filePath));
    const tmp = `${this.filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, enc);
    fs.renameSync(tmp, this.filePath);
  }

  listPublic() {
    return this.data.sites.map(s => ({
      id: s.id,
      groupKey: s.groupKey,
      label: s.label,
      shortLabel: s.shortLabel,
      domain: s.domain,
      color: s.color,
      letter: s.letter,
      verify: s.verify || 'cookie',
      cookieCount: s.cookies.length,
      domains: s.domains,
      updatedAt: s.updatedAt,
    })).sort((a, b) => a.label.localeCompare(b.label, 'zh-CN'));
  }

  getInternal(id) {
    return this.data.sites.find(s => s.id === id) || null;
  }

  async upsertFromCookies(rawCookies, { groupKeyFilter, label, labels, mode = 'merge' } = {}) {
    let groups = groupCookies(rawCookies);
    if (groupKeyFilter && groupKeyFilter.length) {
      groups = groups.filter(g => groupKeyFilter.includes(g.groupKey));
    }
    const out = [];
    for (const g of groups) {
      if (!g.cookies.length) continue;
      const customLbl = (labels && labels[g.groupKey]) || (label && groups.length === 1 ? label : '');
      const lbl = customLbl ? customLbl.trim() : g.label;
      let target = mode === 'merge' ? this.data.sites.find(s => s.groupKey === g.groupKey) : null;
      if (!target) {
        target = {
          id: 'site_' + shortHash(g.groupKey + ':' + (mode === 'new' ? Date.now() + ':' + Math.random() : '')),
          groupKey: g.groupKey,
          label: lbl || g.label,
          shortLabel: g.shortLabel,
          domain: g.domain,
          color: g.color,
          letter: g.letter,
          verify: g.verify,
          domains: g.domains,
          cookies: g.cookies,
          updatedAt: Date.now(),
        };
        this.data.sites.push(target);
      } else {
        const newRoots = new Set(g.cookies.map(c => rootDomain(c.domain)));
        const kept = target.cookies.filter(c => !newRoots.has(rootDomain(c.domain)));
        target.cookies = [...kept, ...g.cookies];
        target.domains = [...new Set([...target.domains, ...g.domains])];
        if (customLbl && customLbl.trim()) target.label = lbl;
        target.updatedAt = Date.now();
      }
      out.push({ id: target.id, label: target.label, cookieCount: target.cookies.length });
    }
    await this.save();
    return out;
  }

  async upsertDirectSite(siteObj) {
    this.data.sites.push(siteObj);
    await this.save();
  }

  async rename(id, label) {
    const s = this.getInternal(id);
    if (!s) throw new Error('未找到该网站账号');
    s.label = String(label || '').trim() || s.label;
    await this.save();
  }

  async remove(id) {
    await this.removeMany([id]);
  }

  async removeMany(ids) {
    const set = new Set(ids);
    this.data.sites = this.data.sites.filter(s => !set.has(s.id));
    await this.save();
  }

  matchFromRaw(id, rawCookies) {
    const s = this.getInternal(id);
    if (!s) return [];
    return matchCookiesToGroup(rawCookies, s);
  }
}

module.exports = { Vault };
