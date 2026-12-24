const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const CHROME_EPOCH_OFFSET_MS = 11644473600000;

function toChromeTime(msEpoch) {
  if (!msEpoch || msEpoch <= 0) return 0n;
  return BigInt(Math.round(msEpoch + CHROME_EPOCH_OFFSET_MS)) * 1000n;
}

function nowChromeTime() {
  return toChromeTime(Date.now());
}

function encryptV10(plainText, key) {
  const nonce = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce);
  const ct = Buffer.concat([cipher.update(Buffer.from(String(plainText), 'utf8')), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([Buffer.from('v10', 'ascii'), nonce, ct, tag]);
}

function decryptV10(blob, key) {
  if (!Buffer.isBuffer(blob) || blob.length < 31 || blob.subarray(0, 3).toString('ascii') !== 'v10') {
    throw new Error('Not a v10 cookie blob');
  }
  const nonce = blob.subarray(3, 15);
  const tag = blob.subarray(blob.length - 16);
  const ct = blob.subarray(15, blob.length - 16);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, nonce);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
}

class DpapiWorker {
  constructor() {
    this.proc = null;
    this.seq = 0;
    this.pending = new Map();
    this.buffer = '';
  }

  ensure() {
    if (this.proc && this.proc.exitCode === null) return;
    const script = `
Add-Type -AssemblyName System.Security
$reader = [Console]::In
while (($line = $reader.ReadLine()) -ne $null) {
  if ([string]::IsNullOrWhiteSpace($line)) { continue }
  try {
    $req = $line | ConvertFrom-Json
    $res = @()
    foreach ($item in $req.items) {
      $bytes = [Convert]::FromBase64String($item.data)
      try {
        if ($item.op -eq 'protect') {
          $out = [System.Security.Cryptography.ProtectedData]::Protect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
        } else {
          $out = [System.Security.Cryptography.ProtectedData]::Unprotect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
        }
        $res += [Convert]::ToBase64String($out)
      } catch { $res += '' }
    }
    $obj = New-Object PSObject -Property @{ id = $req.id; results = $res }
    $json = $obj | ConvertTo-Json -Compress -Depth 4
    [Console]::Out.WriteLine($json)
  } catch {
    [Console]::Out.WriteLine('{"id":-1,"results":[],"error":"bad_request"}')
  }
}
`;
    const b64 = Buffer.from(script, 'utf16le').toString('base64');
    this.proc = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', b64], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.proc.stdout.setEncoding('utf8');
    this.proc.stdout.on('data', chunk => {
      this.buffer += chunk;
      let idx;
      while ((idx = this.buffer.indexOf('\n')) >= 0) {
        const line = this.buffer.slice(0, idx).replace(/\r$/, '');
        this.buffer = this.buffer.slice(idx + 1);
        if (!line.trim()) continue;
        try {
          const msg = JSON.parse(line);
          const p = this.pending.get(msg.id);
          if (p) {
            this.pending.delete(msg.id);
            clearTimeout(p.timer);
            p.resolve(msg.results || []);
          }
        } catch {}
      }
    });
    const failAll = err => {
      for (const [, p] of this.pending) {
        clearTimeout(p.timer);
        p.reject(err);
      }
      this.pending.clear();
      this.proc = null;
    };
    this.proc.on('exit', () => failAll(new Error('DPAPI 加密进程已退出')));
    this.proc.on('error', e => failAll(e));
  }

  transform(op, buffers) {
    this.ensure();
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('DPAPI 操作超时'));
      }, 20000);
      this.pending.set(id, {
        timer,
        resolve: list => resolve(list.map(s => (s ? Buffer.from(s, 'base64') : null))),
        reject,
      });
      this.proc.stdin.write(JSON.stringify({ id, items: buffers.map(b => ({ op, data: Buffer.from(b).toString('base64') })) }) + '\n');
    });
  }

  async protect(buf) {
    const [r] = await this.transform('protect', [buf]);
    return r;
  }

  async unprotect(buf) {
    const [r] = await this.transform('unprotect', [buf]);
    return r;
  }

  async keyFromLocalState(localStateObj) {
    const b64 = localStateObj?.os_crypt?.encrypted_key;
    if (!b64) return null;
    const raw = Buffer.from(b64, 'base64');
    if (raw.length <= 5 || raw.subarray(0, 5).toString('ascii') !== 'DPAPI') return null;
    const key = await this.unprotect(raw.subarray(5));
    return key && key.length === 32 ? key : null;
  }

  dispose() {
    if (this.proc) {
      try { this.proc.kill(); } catch {}
      this.proc = null;
    }
  }
}

module.exports = { toChromeTime, nowChromeTime, encryptV10, decryptV10, DpapiWorker };
