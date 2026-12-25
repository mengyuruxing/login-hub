function buildExtensionPrompt({ browserName, extScheme, extensionDir, fixedId, bridgeUrl, userDataDir }) {
  const page = extScheme || 'chrome://extensions';
  const securePrefs = userDataDir ? `${String(userDataDir).replace(/[\\/]$/, '')}\\Default\\Secure Preferences` : '';
  return [
    `请帮我在本机「${browserName}」里完成「登录态网关」同步插件的最后一步加载并验证同步（网关已自动开启开发者模式并打开了扩展页，只差浏览器强制要求手动点击的一步）。`,
    '',
    '已知信息（已核实，直接按此路径操作，不要自行猜测别的目录）：',
    `- 插件文件夹（未压缩扩展目录）：${extensionDir}`,
    `- 浏览器扩展管理页：${page}`,
    `- 预期扩展 ID（manifest 固定公钥推导）：${fixedId}`,
    `- 插件名称关键字：登录态网关 · 同步助手`,
    `- 本地网关地址：${bridgeUrl}`,
    userDataDir ? `- 浏览器配置目录：${userDataDir}（扩展列表持久化在 ${securePrefs}）` : '',
    '',
    '请执行：',
    `1. 打开或聚焦「${page}」标签页。若列表里已经有「登录态网关 · 同步助手」且开关已启用，直接跳到第 4 步验证。`,
    '2. 确认页面右上角「开发者模式」开关已开启；未开启则点开。',
    `3. 点击左上角「加载已解压的扩展程序」（Load unpacked）。在系统文件夹选择窗口里，地址栏输入或粘贴上面给出的插件文件夹完整路径后按回车（或点「选择文件夹」）。若系统弹出「开发者模式扩展」提示，选择允许/保留。注意用系统原生窗口操作（Computer Use / UI Automation），不要往页面里注入脚本去伪造点击。`,
    '4. 验证安装与自动同步：',
    userDataDir
      ? `   - 只读解析 JSON 文件「${securePrefs}」，在 extensions.settings 下确认存在 path 指向「${extensionDir}」且 state 为 1 的条目。`
      : '   - 在扩展管理页确认「登录态网关 · 同步助手」卡片存在且已启用。',
    `   - 请求 ${bridgeUrl}/api/health 确认返回 ok 且 service 为 login-hub。`,
    '   - 插件会自动向网关配对令牌（安全默认不会自动推送 Cookie）。如需完成首次同步：打开该扩展的弹窗（popup），默认是「指定网站」白名单模式，请征得用户同意后由用户勾选网站并点击「立即同步到网关」；未经用户明确确认不要自行切到「全部网站」。',
    '5. 完成后回复「已装好并配对」；若用户已手动点击同步，可补充「已同步」，我会回网关看「登录态仓库」确认网站数量。',
    '',
    '安全红线（务必遵守）：',
    '- 不要手动编辑或注入 Preferences / Secure Preferences 的扩展列表（Chromium 有 HMAC 签名校验，乱写会导致配置失效）；一切安装都走扩展页官方 UI。',
    '- 不要结束或重启「登录态网关」后台进程，也不要关闭任何带 --app=http://127.0.0.1 或 ui-shell 参数的网关界面窗口；不要关闭除当前目标浏览器外的无关软件。',
    '- 不要读取、复制或外传任何 Cookie 值；本任务全部在本机完成。',
  ].filter(Boolean).join('\n');
}

function buildConnectPrompt({ name, exePath, rootDir, partition, cookieDb, debugPort, bridgeUrl }) {
  const port = Number(debugPort) || 9390;
  return [
    `请帮我排查并把本机 AI「${name}」接入「登录态网关」的实时控制（网关普通命令行拉起时没连上它的内部调试端口，通常是启动器转发参数的问题）。`,
    '',
    '已核实的信息：',
    `- AI 主程序路径：${exePath || '（未知，请先定位真实内层 Electron 主程序）'}`,
    `- 内置浏览器用户数据根目录（含 Local State）：${rootDir}`,
    `- 目标分区名称：${partition}，Cookie 数据库：${cookieDb}`,
    `- 建议调试端口：${port}（只监听本机回环）`,
    `- 本地网关健康检查：${bridgeUrl}/api/health`,
    '',
    '请执行：',
    '1. 先用 `Get-CimInstance Win32_Process` 查这个 AI 当前真实运行的进程树（ExecutablePath 和 CommandLine），找出真正承载内置浏览器的 Electron 主程序（启动器常叫 *Launcher.exe，参数只传给内层子进程）。确认它的用户数据根目录对应上面给的路径（不要新造 --user-data-dir，否则登录态不在这个配置里）。',
    `2. 若当前实例没带 --remote-debugging-port：先告诉我需要重启一次该 AI 并让我保存好工作内容；经我同意后，只优雅关闭这一个 AI 自身进程，再用内层真实主程序加参数 \`--user-data-dir="${rootDir}" --remote-debugging-port=${port} --remote-allow-origins=*\` 启动（若原本就用默认配置目录且显式传它会改变分区根路径，则不要传 --user-data-dir，只加调试端口参数，确保 Local State 与 Partitions 位置不变）。`,
    `3. 验证 \`http://127.0.0.1:${port}/json/version\` 能返回 webSocketDebuggerUrl，并确认进程的用户数据目录仍是上面那个配置目录。`,
    '4. 如果它是套壳启动器、无法带调试参数启动，不要硬改注册表策略或折腾加密配置，直接如实告诉我原因。网关本身支持「离线直写」：只要这个 AI 完全退出，网关开关开着就会在关闭后自动写入/移出登录态，平时用它完全够用。',
    `5. 排查期间保持网关运行；成功后回我「调试端口已就绪，端口 ${port}」，我去网关「开关总览」里重新点「点此接入实时控制」确认实时生效。`,
    '',
    '安全红线（务必遵守）：',
    '- 绝不杀或关闭命令行里带 --app=http://127.0.0.1 或 ui-shell 的网关界面窗口，也不杀登录态网关的 node 进程或无关软件（包括日常 Edge/Chrome）。',
    '- 不要往它的 Cookies SQLite 文件里手动插数据或删除 Cookie，不要改动 Local State 密钥；注入由网关按事务安全完成。',
    '- 不要修改任何 AI 的全局规则文件。',
  ].join('\n');
}

module.exports = { buildExtensionPrompt, buildConnectPrompt };
