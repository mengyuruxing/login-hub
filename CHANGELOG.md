# Changelog

本项目遵循语义化版本（Semantic Versioning）思路记录公开变更。

## [Unreleased]

### 安全加固（4 项收紧，保护默认配置与最小权限原则）

- **自动配对默认改为 `fixed-only`**：新配置默认 `autoPairPolicy = 'fixed-only'`；旧版本已持久化 `any-extension` 但用户未显式选择过的（无 `autoPairPolicyExplicit` 标记）在启动加载时一次性迁移为 `fixed-only`。用户显式在设置中选择 `any-extension` 仍会尊重。
- **`/api/ext/push` 与 `/api/ext/ping` 不再接受「任意扩展 Origin + 令牌」**：除常量时间校验 `X-Ext-Token` 外，还要求 `Origin` 满足当前扩展策略（默认仅固定 ID）或精确匹配网关本机端口号的回环来源（封堵 `http://127.0.0.1.evil.com` 前缀伪造与任意本机端口网页）。
- **预检（OPTIONS）只回显允许的 Origin**：`/api/ext/auto-pair`、`/api/ext/ping`、`/api/ext/push` 的 CORS 预检只在来源被允许时返回 `Access-Control-Allow-Origin: <origin>` 与 `Access-Control-Allow-Private-Network: true`（带 `Vary: Origin`），未允许来源返回 403 且不携带放行头。
- **插件首次默认改为白名单 + 先确认再同步**：`scopeMode` 默认 `'whitelist'`、新增 `consentGiven`（旧用户已同步过的视为已确认）；安装/启动/打开弹窗只自动配对令牌，不再未经确认自动推送 Cookie；白名单为空时点击同步直接本地拦截并提示；切换到「全部网站」或首次开启自动后台同步均弹窗确认。网关界面「一键安装」轮询与「交给 AI 装」提示词同步改为引导用户在弹窗确认首次同步。

### 修复

- **WorkBuddy / OpenCode 内置浏览器未被识别**：支持扫描 WorkBuddy 非 Roaming 数据目录（仅识别 `agent-browser-preview-webview` 内置浏览器分区，避免把账号级 webview 分区重复列出）与 OpenCode 的独立 CEF 引擎配置（`browser-profile-*` 下 `Default\Network\Cookies`）；OpenCode 运行时改为跟踪 `opencode-browser-engine.exe` 并标记为仅离线直写，主程序常驻不再阻塞空闲后的自动写入；ZCode 的 `zcode-embedded-browser` 分区在产生 Cookies 后按原识别逻辑自动出现。

## [1.0.0] - 2026-12-24

首个开源候选版本（MIT License）。

### 新增

- **按 AI 分行的直观开关视图（默认）**：每个自动识别到的 AI 一行，展示从主程序提取的真实软件图标与名称；支持行总开关（开 = 全部放入，关 = 全部取出）、行内单网站小开关、顶部统一总开关；同时保留经典矩阵视图切换。
- **网站自动识别与中文归类**：内置常见中英文站点目录（B站、QQ邮箱、网易邮箱、Outlook、Gmail、雨课堂、知乎、微博、小红书、飞书、GitHub、豆包、DeepSeek 等），自动将子域名 Cookie 归并为网站卡片并支持重命名。
- **自研官方浏览器插件（`extension/`，MV3 原生 JS 零构建）**：
  - 基于 `chrome.cookies` 官方接口后台读取 Cookie 并推送给本机回环网关，无需重启浏览器、无需 UAC、不弹外部窗口、无黄色调试横幅；
  - 支持手动一键同步、可选自动后台同步、网站域名白名单；
  - **免粘贴自动配对**：固定公钥锁定 ID（本地/自打包场景），启动时凭浏览器原生 `Origin` 自动向网关换取令牌并自动完成初次同步；同时支持端口自动发现（不写死单一端口）。
- **双通道 AI 内置浏览器适配**：目标关闭时按分区数据库存储习惯离线直写（明文 `value` / `v10` AES-256-GCM 自适应，原子事务，不动 `meta` 版本）；接入 CDP 后在线实时写入/移出；运行未接入时挂起队列在目标关闭后自动完成。
- **统一「导入登录态」面板**：原「一键导入浏览器 / 扫码添加 / 从 AI 提取 / 只读导入」收拢为一个入口三个标签页；免插件直读支持一次性合并所有可读浏览器为一张勾选清单批量入库，同站多域（如 `msn.com` / `msn.cn`）自动合并为一张网站卡并自动迁移旧分组。
- **多浏览器兼容**：自动识别 Edge、Chrome、Brave、Vivaldi、Opera、Arc、360 安全/极速、QQ、搜狗、夸克 PC、Firefox 等 12 类浏览器；支持自定义浏览器添加和 Firefox 独立商店打包格式。
- **高自由度配置**：自动配对策略三档可调（任意扩展来源 / 仅固定 ID / ID 白名单）、插件端口自动探测（候选段自动识别真实服务）、额外 AI 扫描根目录自定义、自定义浏览器添加，无需改源码。
- **开源工程配套**：MIT `LICENSE`、`CONTRIBUTING.md`、GitHub Actions CI 工作流模板（`ci/github-actions.yml`，`windows-latest` + Node 24 单元与集成测试）、零依赖商店 ZIP 打包脚本（`npm run package:ext`）与完整测试套件（单元 / 集成 / 真插件 E2E）。

- **AI 行默认折叠与批量多选**：每个 AI 一行默认折叠只展示「一键开 / 一键关」与网站总数；展开后可逐个点选或全选网站进行「放入所选 / 取出所选」，单站小开关保留。
- **「交给 AI」提示词生成**：对浏览器强制要求手动点击的扩展加载步骤、以及启动器参数转发导致实时接入失败场景，一键生成含精确路径、验证方法与进程安全边界的提示词，复制发给本机任意 AI Agent 执行（不含令牌密钥，需界面令牌鉴权获取）。

### 发布与演示（2026-12-25）
- 演示视频发布于 B 站：<https://www.bilibili.com/video/BV1MXSYzSE7L/>（含 30 秒短片与 README GIF，演示数据均为虚构测试 Cookie）。
- GitHub Release `v1.0.0` 归档 Chromium/Edge 与 Firefox 插件商店 ZIP、演示 GIF、主片与短片 MP4；新增 `HANDOFF.md` 维护交接说明。
- 新增广告跟踪域名过滤与「清理广告分组」、同站多域合并迁移、批量开关单事务写入、AI 行折叠与多选批量、`/api/ai-prompt` 提示词生成、插件并发同步合并等优化。

### 修复（2026-12-25 后续）
- **页面卡顿**：运行时检测从「每个 AI 各起一次 PowerShell 枚举进程」改为「单次进程快照 + 5 秒缓存 + 并发去重」，状态接口首包从秒级降到约 30ms；前端轮询降为 5 秒且仅在状态签名变化时重绘。
- **实时接入失败（Capy / DeepSeek Harness 等）**：补全 WMI 中 `ExecutablePath/CommandLine` 为空的管理员主进程识别（通过子进程父 PID 与进程名匹配）；在线判断改为直接探测 CDP 端口；调试端口分配排除已被其他 AI 占用的端口；无法关闭管理员权限目标时给出明确可操作提示而非模糊超时。
- **两个浏览器重叠账号未合并**：扩充站点目录（B站合并 `bilibili.cn`/`biligame.com`，Outlook 加 `outlook.cn`，Steam 合并 steamcommunity/steampowered/steam.tv，X/Twitter 加 `t.co`）并继续扩充 `TRACKER_DOMAINS` 广告跟踪过滤；升级后自动合并旧分组并清理跟踪卡。

### 安全与隐私

- 保险库 `vault.dpapi` 与插件配对令牌 `ext-token.dpapi` 均以 Windows DPAPI（当前用户）加密落盘；`data/` 与 `output/` 被 `.gitignore` 排除。
- UI 与公共 API 永不返回 Cookie 明文；服务端仅监听 `127.0.0.1`，UI 令牌与插件配对令牌隔离并校验来源。
- 插件网络出站通过 CSP `connect-src` 硬限制在 `127.0.0.1` / `localhost`；禁用 `chrome.debugger`、无 content script 注入、无外部脚本或混淆代码。

### 修复

- 修复「一键自动装插件」和「改用开发者模式」按进程名无差别关闭 `msedge.exe` 时把网关自身的界面窗口一并关闭、且完成后不重新打开的问题：现在统一排除网关界面配置目录、本机回环应用窗口与服务端入口进程，并在装完后自检、必要时自动恢复界面窗口。
- 修复测试模式（`testOverride`）下重启逻辑未限定临时 `user-data-dir`、可能影响本机日常浏览器的问题；目标 AI 重启接入调试端口失败时自动兜底正常拉起目标应用。
- 移除一键装插件时自动创建桌面「带网关插件」快捷方式的行为；默认统一走开发者模式正式加载一次插件（长期保存在浏览器原配置中，正常重启不丢），桌面只保留「登录态网关」一个图标。
- 界面窗口已存在时先以最新令牌重开自有窗口，避免后端重启后旧窗口持有过期令牌导致 401；“停止后台服务”确认后一并关闭界面窗口。

### 已知边界

- 当前仅支持 Windows 10/11；OS 相关调用已尽量收敛在独立模块便于后续移植。
- Edge/Chrome 日常 Cookie 因 `v20` 防拷贝加密必须经插件或官方调试通道读取，纯离线拷文件无法解密。
- Chrome 137+ 官方品牌版不支持 `--load-extension` 静默挂接，需扩展页两次系统原生确认（之后配对与同步仍全自动）；正式商店分发后可通过商店一键安装消除该步骤与开发者模式提示。
