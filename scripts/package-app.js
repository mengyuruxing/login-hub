const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { createZip, collectDir } = require('./package-extension');
const { extractZip, findPackageRoot } = require('../src/server/lib/updater');

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function assertAsciiNoBom(file, label) {
  const b = fs.readFileSync(file);
  for (const byte of b) {
    if (byte > 0x7f) throw new Error(`${label} 必须为纯 ASCII（发现字节 0x${byte.toString(16)}）`);
  }
  return b;
}

function main() {
  const root = path.resolve(__dirname, '..');
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const version = String(pkg.version);

  const [maj, min] = process.versions.node.split('.').map(Number);
  if (maj < 22 || (maj === 22 && min < 14)) {
    throw new Error(`打包运行时 Node 版本需 >= 22.14（当前 ${process.version}），否则内置 node:sqlite 不可用`);
  }
  require('node:sqlite'); // 确认内置 sqlite 模块可用

  const files = [];
  const pushDir = (relDir) => {
    const abs = path.join(root, relDir);
    for (const f of collectDir(abs)) {
      if (f.name.endsWith('.map') || f.name.endsWith('.log')) continue;
      files.push({ name: `${relDir}/${f.name}`, data: fs.readFileSync(f.full) });
    }
  };

  pushDir('src');
  pushDir('scripts');
  pushDir('extension'); // 注意：保留 manifest.key 固定公钥，确保本地加载扩展 ID 固定、符合默认 fixed-only 配对策略
  pushDir('assets');

  for (const f of ['package.json', 'LICENSE', 'README.md', 'CHANGELOG.md', '登录态网关.vbs', '后台运行.vbs']) {
    const full = path.join(root, f);
    if (fs.existsSync(full)) files.push({ name: f, data: fs.readFileSync(full) });
  }

  // 内置便携 Node 运行时（用户电脑无需预装 Node 也能双击运行）
  const nodeSrc = process.execPath;
  files.push({ name: 'runtime/node.exe', data: fs.readFileSync(nodeSrc) });
  files.push({
    name: 'runtime/NOTICE.txt',
    data: [
      `Bundled Node.js runtime: ${process.version} (win-x64)`,
      `Copied from: ${nodeSrc}`,
      'Node.js is licensed under the MIT License (with third-party licenses bundled in the binary).',
      'Project homepage: https://nodejs.org/  |  License: https://github.com/nodejs/node/blob/main/LICENSE',
      'login-hub itself is MIT licensed (see ../LICENSE). Your personal data in ../data/ is never included in this archive.',
      '',
    ].join('\r\n'),
  });

  const outDir = path.join(root, 'output', 'release');
  fs.mkdirSync(outDir, { recursive: true });

  const appZipName = `login-hub-windows-x64-v${version}.zip`;
  const appZipPath = path.join(outDir, appZipName);
  const appZip = createZip(files, { compress: true });
  fs.writeFileSync(appZipPath, appZip);

  // 本地加载版扩展包（保留 manifest.key 固定公钥；区别于剥离 key 的商店上架包）
  const extDir = path.join(root, 'extension');
  const extFiles = collectDir(extDir)
    .filter(f => !f.name.endsWith('.map'))
    .map(f => ({ name: f.name, data: fs.readFileSync(f.full) }));
  const localExtZipName = `login-hub-extension-local-fixed-id-v${version}.zip`;
  const localExtZipPath = path.join(outDir, localExtZipName);
  fs.writeFileSync(localExtZipPath, createZip(extFiles));

  // 老用户一键迁移脚本（独立附件；也可单独双击 Update-LoginHub.cmd）
  const helperPs1 = assertAsciiNoBom(path.join(root, 'scripts', 'update-helper.ps1'), 'update-helper.ps1');
  const helperCmd = assertAsciiNoBom(path.join(root, 'scripts', 'update-helper.cmd'), 'update-helper.cmd');
  const helperPs1Path = path.join(outDir, 'Update-LoginHub.ps1');
  const helperCmdPath = path.join(outDir, 'Update-LoginHub.cmd');
  fs.writeFileSync(helperPs1Path, helperPs1);
  fs.writeFileSync(helperCmdPath, helperCmd);

  const sums = [
    `${sha256(appZip)}  ${appZipName}`,
    `${sha256(fs.readFileSync(localExtZipPath))}  ${localExtZipName}`,
    `${sha256(helperPs1)}  Update-LoginHub.ps1`,
    `${sha256(helperCmd)}  Update-LoginHub.cmd`,
    '',
  ].join('\n');
  const sumsPath = path.join(outDir, 'SHA256SUMS.txt');
  fs.writeFileSync(sumsPath, sums, 'utf8');

  // 自测：用更新器的纯 Node 解压器解到临时目录，核对包根、版本、关键文件与 manifest.key（不触碰真实 data/）
  const verifyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'login-hub-pkg-verify-'));
  try {
    extractZip(appZip, verifyDir);
    const found = findPackageRoot(verifyDir, version);
    for (const must of [
      'src/server/index.js', 'src/server/core.js', 'src/server/lib/updater.js', 'src/server/lib/discovery.js',
      'src/ui/app.js', 'src/ui/index.html', 'scripts/open-ui.ps1', 'scripts/deploy.ps1',
      'extension/manifest.json', 'extension/background.js', 'runtime/node.exe', '登录态网关.vbs', '后台运行.vbs',
    ]) {
      if (!fs.existsSync(path.join(found.dir, must))) throw new Error(`便携包自测失败：缺少 ${must}`);
    }
    const mfBuf = fs.readFileSync(path.join(found.dir, 'extension', 'manifest.json'));
    if (mfBuf[0] === 0xef) throw new Error('便携包 manifest.json 带 BOM');
    const mf = JSON.parse(mfBuf.toString('utf8'));
    if (!mf.key || mf.version !== version) throw new Error('便携包 manifest.json key 或版本异常');
    if (fs.existsSync(path.join(found.dir, 'data'))) {
      throw new Error('便携包内不应包含 data/ 目录');
    }
  } finally {
    fs.rmSync(verifyDir, { recursive: true, force: true });
  }

  console.log(`Packaged Windows portable app ZIP: ${appZipPath} (${(appZip.length / 1024 / 1024).toFixed(2)} MB, ${files.length} files)`);
  console.log(`Packaged local fixed-ID extension ZIP: ${localExtZipPath}`);
  console.log(`Packaged one-time migration scripts: ${helperCmdPath}, ${helperPs1Path}`);
  console.log(`SHA256SUMS: ${sumsPath}`);
  console.log(sums.trim());
}

if (require.main === module) main();

module.exports = { main };
