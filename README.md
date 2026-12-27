# 登录态网关 · Login Hub

> 像 Magpie 管理模型接口一样，集中管理你本机的“网站登录态”——通过矩阵开关，把某个网站的登录态按需放入或移出各个 AI 软件**自己的内置浏览器**，而不是要求所有 AI 挤在一个浏览器里。

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
![Platform: Windows](https://img.shields.io/badge/Platform-Windows%2010%2F11-blue)
![Runtime: Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.14-green)

仓库地址：<https://github.com/mengyuruxing/login-hub> · 环境要求：Windows 10/11。**下载官方便携包（内置 `runtime/node.exe`）无需安装 Node 即可直接运行**；从源码运行或 `npm start` 需 Node.js `>= 22.14`（推荐 24，自带 `node:sqlite`，零第三方运行时依赖）。

**English summary:** Login Hub is an open-source, local-only Windows gateway for sharing cookie-based login sessions across AI applications' built-in Chromium/Electron browsers. A matrix of switches mounts (injects) or unmounts (revokes) specific site credentials into each AI's own browser partition. Credentials live in a Windows DPAPI-encrypted vault on disk, the UI never receives raw cookie values, and newly discovered AI browsers are disabled by default.

## 演示视频

[![登录态网关演示](assets/demo.gif)](https://www.bilibili.com/video/BV1MXSYzSE7L/)

- **B站完整演示（约 2 分 29 秒）**：<https://www.bilibili.com/video/BV1MXSYzSE7L/>
- **下载最新便携包 / 一键升级脚本 / 插件包 / 成片**：见 [GitHub Releases 最新版](https://github.com/mengyuruxing/login-hub/releases/latest)（历史成片与演示素材见 [v1.0.0](https://github.com/mengyuruxing/login-hub/releases/tag/v1.0.0)）
- 演示说明：全片演示数据均为**虚构测试 Cookie + 本地演示站点 `demo.test`**，不含任何真实账号，画面常驻「测试环境 · 虚构测试 Cookie」角标。旁白由本地 IndexTTS-2 合成（参考音色为公开非商用二创音色 `X-D-Lab/TTS-GPT_SoVITS-sunshine_girl`），BGM 与音效由代码合成，B站投稿已如实标注「含AI生成内容」。

## 功能特性

- **按 AI 分行 + 默认折叠 + 多选批量开关（默认视图）**：每行一个自动识别到的 AI（带真实软件图标），默认折叠只展示 **`一键开` / `一键关`** 和网站总数，一屏看完全部 AI。
  - **展开多选批量操作**：点 `网站 N ▾` 展开后，支持勾选框/全选若干网站，一键「放入所选 / 取出所选」（底层单次运行时检测 + 单事务批量写入，几十上百个网站也能一次完成）；每个网站胶囊右侧仍有独立小开关。
  - **顶部统一总开关**：支持一键「全部展开/收起」以及「统一开 / 统一关」。另可切换为经典「矩阵」视图。
- **「交给 AI」提示词生成**：遇到浏览器强制要求手动点击的步骤（如扩展页加载解压插件）或启动器参数转发失败时，一键生成包含精确路径、执行步骤、验证标准与进程安全边界的提示词，复制发给本机任意 AI Agent 执行。提示词不含任何令牌密钥，接口需 UI 令牌鉴权。
- **广告跟踪过滤与智能归组**：内置常见广告/统计跟踪厂商域名过滤（自动跳过 `doubleclick`、`33across`、`rubiconproject` 等非登录 Cookie，避免刷屏），同一网站多国家域名（如 `msn.com` / `msn.cn`）自动合并为一张卡；仓库页提供「清理广告分组」一键清理历史跟踪卡片（真实账号不动）。
- **一键安装插件 + 零粘贴自动配对（令牌）+ 确认后按范围同步（主打方式）**：自带完全开源的 MV3 扩展（`extension/`），写入固定公钥 `key` 使本地加载扩展 ID 恒定；默认 `fixed-only` 策略仅允许固定 ID 的 `chrome-extension://` 来源凭浏览器原生 Origin 自动配对换取令牌（普通网页与其他扩展一律拒绝，也可在设置调整为 `allowlist` 或显式选 `any-extension`）。**安全默认下插件只自动配对令牌、不自动推送 Cookie**：默认「指定网站」白名单模式，需你在插件弹窗勾选网站后点「立即同步到网关」确认后才会推送并识别网站：
  - **Edge / Chrome 等 Chromium 浏览器**：在「导入登录态 → 浏览器插件」选浏览器一键准备——自动重启一次目标浏览器、开启开发者模式、打开扩展页并把插件路径放进剪贴板；你只需在扩展页点一次「加载已解压的扩展程序」→ `Ctrl+V` → 回车，插件即长期装在原浏览器配置中，正常重启不会掉，之后自动配对令牌，首次同步在弹窗确认范围后一键完成。**全程不创建任何浏览器桌面快捷方式**。
  - **免插件批量直读**：对 Firefox 和未启用 ABE 的 Chromium 浏览器，自动一次性并行/串行合并读取所有可读来源，合并成一张网站勾选清单，一次入库（不再逐浏览器分批操作）。
  - **Chrome 137+ 品牌版（谷歌移除了命令行加载参数）**：网关自动备份并开启开发者模式、打开扩展页、复制插件路径到剪贴板——因系统强制限制，你只需在扩展页点「加载解压缩的扩展程序」按 `Ctrl+V` 回车这两下，之后自动配对令牌，同步按你在弹窗确认的范围执行。
  - **手动/商店备用**：弹窗内折叠提供「复制配对信息 / 手动选文件夹」入口；`npm run package:ext` 生成商店 ZIP 时自动剔除本地 `key`，商店正式分发后用户商店一键安装 + 粘贴一次配对码即可。
  - 支持可选「自动后台同步」与「网站域名白名单」；新 Cookie 入库时若某网站开关在某 AI 上已开启，自动把最新 Cookie 刷新到该 AI 的内置浏览器。
- **只读直读导入（辅助方式）**：对 Firefox 与未开启防拷贝加密的 Chromium 浏览器，可只读复制临时 Cookie 数据库解析入库（明文列与标准 `v10` 自动识别），不改原浏览器文件；开启 `v20` 防拷贝加密的浏览器请用上方官方插件。
- **网站自动识别与归类**：内置常见中英文站点目录（B站、QQ邮箱、网易邮箱、Outlook、Gmail、雨课堂、知乎、微博、小红书、飞书、GitHub、抖音、豆包、DeepSeek 等），自动把子域名 Cookie 归并为可读的网站账号卡片，支持自定义名称。
- **双通道适配（在线实时 + 离线直写）**：
  - AI 已接入实时控制端口（CDP）时，运行中也能实时写入/删除 Cookie；
  - AI 完全关闭时，直接按其数据库存储习惯（明文 `value` 或 `v10` AES-256-GCM 加密列）原子写入其分区 Cookie 库（自动保留原 schema 与 `meta` 版本）。
  - AI 正在运行但未接入实时端口时，开关进入「待生效 / 待移出」队列，在目标 AI 关闭后**自动完成**，绝不未经确认强杀你正在用的软件；也可由你确认后「立即重启生效」。
- **采集窗口登录入库**：一键打开专属登录窗口（不会自动关闭你的日常浏览器），扫码/登录一次后点「识别网站」，自动列出识别到的网站卡片供勾选入库。也可以在登录态网关的采集窗口里同时开多个标签页批量登录多个网站。
- **从已登录的 AI 提取**：如果某个 AI 的内置浏览器已经登录了网站，可以直接从它身上提取并识别网站入库，其他 AI 就能复用。
- **自动发现新 AI（默认零权限、广兼容多内核布局）**：同时扫描 `AppData\Roaming`、`AppData\Local`、匹配的微软商店/MSIX 应用目录、运行进程自定义 `--user-data-dir` 与额外扫描根目录，以及 WorkBuddy（`~/.workbuddy/app/session`，仅识别 `agent-browser-preview-webview` 内置浏览器分区）、OpenCode（`%LOCALAPPDATA%\co.anomaly.opencode\browser-profile-*` 的独立 CEF 默认配置）等已知非 Roaming 目录；同时识别 `Partitions\*\Network\Cookies`、`Default/Profile *\Network\Cookies`、根会话 `Network\Cookies` 与 `EBWebView` 布局。**通用自报身份识别，不靠固定名单**：自动读取 Electron `package.json`（含直接解析 `app.asar`）与 `product.json`、exe `ProductName`/`FileDescription`、快捷方式、卸载注册表与运行进程，按通用 AI 特征词（严格词边界）、包描述与关键词打分识别任意新旧 AI 软件，再用并查集把同一软件的不同目录/分区合并成一行；CodeBuddy CN（区分独立 WorkBuddy）、OpenCode（多内核合并一行）、豆包与豆包工作、DeepSeek Harness、Qoder、MiniMax、Trae、Kimi、Claude 等开箱即用；找不到快捷方式或目录名是反向域名也能识别，认不准的非 AI 软件一律放进底部可一键恢复的「已忽略」。**所有开关默认关闭**；游戏/系统 WebView2 缓存与内部遥测/MCP/`plugin-sandbox`/沙盒配置默认归入底部可一键恢复的「已忽略」分组，不刷屏。
  - 对于运行中独占锁定 Cookie 库的 AI（如 ZCode、WorkBuddy 默认会话）以及新版 OpenCode 独立 CEF 引擎，开关会自动进入「待生效」队列，在目标内置浏览器关闭后几秒内自动离线写入（明文 `value` 与 `v10` 自适应），绝不强杀宿主进程。
- **Magpie 骨架 + Apple Dynamic Design**：左侧毛玻璃导航栏（底部网关状态胶囊 + 底部设置入口）、iOS 胶囊弹簧开关、浅/深/跟随系统主题、字号缩放、减少动态效果模式、流畅的卡片与弹窗过渡。
- **零第三方运行时依赖**：后端只使用 Node.js 内置模块（`http`、`crypto`、`node:sqlite`、`WebSocket`、`child_process`），前端为原生 HTML/CSS/JS。

## 支持的浏览器兼容性

- **官方插件**：标准 Manifest V3 + `chrome.cookies`，兼容 Edge、Chrome、Brave、Vivaldi、Opera、Arc 以及 360 安全/极速、QQ、搜狗、夸克等 Chromium 系浏览器；Firefox 有独立打包构建（自动适配 `moz-extension://` 来源与 Cookie 枚举格式）。
- **网关自动检测**：自动识别上述 12 类常见浏览器的本地配置目录与官方图标，自动判断是否存在防拷贝加密并提示合适方式（插件同步或只读副本导入）。
- **商店上架打包**：运行 `npm run package:ext` 可零依赖生成 Chromium/Edge 商店 ZIP 与 Firefox AMO ZIP（位于 `output/release/`）。详见 [插件安装与上架指南](docs/插件安装与上架指南.md)。
- **灵活可配置、不写死**（均在「设置」或弹窗内可视化修改，无需改源码）：
  - 插件自动配对与推送策略三档可调（默认 `fixed-only`：仅内置固定 ID 可配对与推送 Cookie，网页与其他扩展均被拒；`allowlist` 指定 ID 白名单（适合商店版/不同 ID 插件）；`any-extension` 允许任意扩展来源——需显式选择，不推荐）；
  - 插件自动端口发现：优先尝试已配置的地址，不通时自动探测本机候选端口段识别真正的 login-hub 服务，端口冲突变化也不怕；
  - 支持手动「添加自定义浏览器」（名称、主程序路径、userData 目录）以及「额外 AI 扫描根目录」（适配绿色/便携版 AI）。

## 安全模型与隐私红线

1. **磁盘只存密文**：保险库 `data/vault.dpapi` 与插件配对令牌 `data/ext-token.dpapi` 都使用 Windows 当前用户范围的 DPAPI 整体加密，拷贝到其他机器或账户无法解密。
2. **界面与公共 API 永不返回 Cookie 明文**：UI 接口只返回网站名称、域名、Cookie 数量和开关状态。`/api/ext/push` 仅接收 Cookie 写入保险库，不回传任何已有 Cookie。
3. **本机回环 + 双令牌隔离**：
   - UI 控制令牌：每次启动随机生成，走 URL `#fragment` 传给界面后立即用 `history.replaceState` 抹除；API 校验 `X-Hub-Token` 与同源 `Origin`。
   - 插件配对令牌：独立生成并以 DPAPI 加密持久化，存放在插件本地 `chrome.storage.local`，每次推送带 `X-Ext-Token` 并做常量时间比较；`/api/ext/push` 与 `/api/ext/ping` 同时校验扩展 `Origin`（默认仅固定扩展 ID，非任意 `chrome-extension://`）或精确匹配本服务端口号的回环 `Origin`（拒绝 `http://127.0.0.1.evil.com` 之类前缀伪造）；预检 `OPTIONS` 只在来源被允许时回显该 `Origin` 与 `Access-Control-Allow-Private-Network: true`，未允许来源一律 403 且不带 CORS 放行头。
4. **插件网络出站硬锁死**：扩展 `manifest.json` 中通过 CSP `connect-src` 把插件代码允许连接的网络地址限制为 `http://127.0.0.1:*`、`http://localhost:*`（及对应 WebSocket 地址）；插件代码里没有任何外部服务器域名，也没有 `content_scripts` 注入页面或 `chrome.debugger` 权限。
   - 诚实说明权限模型：MV3 中 `chrome.cookies` 要读取所有网站的 Cookie 必须声明 `<all_urls>` 的 `host_permissions`（这同时赋予网络层面对该域名的访问能力），因此本项目用 **代码零外网地址 + `connect-src` 严格回环限制** 双重约束，并把源码完全公开供审查。
5. **更新器网络边界（仅网关后端、非插件）**：插件 CSP 仍锁死回环、绝不连外网；网关后端的更新检查只连接 GitHub 官方域名（`api.github.com`、`github.com`、`*.githubusercontent.com`，强制 HTTPS 且拒绝其他域名），下载后强校验 GitHub 返回的 `asset.digest`（SHA-256），不执行任何未经哈希校验的文件，且安装前必须有用户在界面显式确认。
6. **日志与诊断脱敏**：`data/` 目录已加入 `.gitignore`，不会进入开源仓库；日志与可下载诊断报告不含 Cookie 值。
7. **新 AI 默认零授权**：新发现的 AI 列默认关闭全部网站开关。
8. **不动 AI 全局规则**：不修改任何 AI 的全局提示词或规则配置。

## 下载与升级（普通用户最快路径）

### 新用户：下载 Windows 便携包（免装 Node）
1. 打开 [GitHub Releases](https://github.com/mengyuruxing/login-hub/releases/latest)，下载 `login-hub-windows-x64-v*.zip`（约 35 MB，已内置 Node 运行时）。
2. 解压到一个固定目录（例如 `D:\apps\登录态网关`，不要放 `Downloads` 里用完即删）。
3. 双击目录里的 **`登录态网关.vbs`** 即可启动后台并打开网关小窗口；再点「设置 → 开机自动启动后台网关」可按需开机自启。
4. 加载同步插件时请选**解压目录下的 `extension/` 文件夹**（或 Release 里的 `login-hub-extension-local-fixed-id-v*.zip` 解压后加载）——它们带固定公钥 `key`，扩展 ID 恒定，开箱即符合默认 `fixed-only` 安全策略。商店包 `*-chromium-*.zip` 是剥离 `key` 的商店上架包，不建议本地直接加载。

### 老用户：已经下载过 v1.0.0（或更早源码）怎么升级到新版？
**实话实说**：v1.0.0 没有任何更新检查代码，网关只监听本机回环、也不连任何推送服务器，**我们无法隔空向已下载的电脑推送新版本**；而且 v1.0.0 的 Release 里当时只传了插件包、没传网关本体包。所以**这一次需要最后手动升级一次**，装好新版以后，后续新版本都能在软件内一键更新，不用再跑 GitHub。

你的保险库 `data\vault.dpapi`、插件配对令牌 `data\ext-token.dpapi`、开关与待生效配置 `data\state.json` 全在 **`data/` 目录**里，升级只覆盖程序代码，**不碰 `data/`**（覆盖脚本还会先自动备份旧代码）：

- **方式 A（最省事，一键脚本，推荐）**：从最新 Release 下载 `Update-LoginHub.cmd`（单独这一个文件即可）双击运行。它会自动从官方 GitHub Releases 拉取最新便携包、用 SHA-256 校验完整性、自动定位原安装目录、保留 `data/` 覆盖代码、并重启网关打开新界面。
- **方式 B（手动覆盖）**：下载便携包 `login-hub-windows-x64-v*.zip` 解压，把里面的 `src`、`scripts`、`extension`、`runtime`、`package.json` 复制到你原来的安装目录覆盖（**不要复制或删除 `data/`**），然后双击原来的 `登录态网关.vbs`。
  - 如果之前把扩展加载的是安装目录下的 `extension/` 文件夹，覆盖后扩展 ID 不变；在扩展管理页点一次「重新加载」（或重启浏览器）即可用上新版插件。同步策略默认更收紧为 `fixed-only`，若你用的是商店 ID 不同的插件，请在「设置 → 插件自动配对与推送策略」切到「仅白名单内扩展 ID」并填入扩展 ID。

### 升级之后：以后的新版本怎么更新？
进入网关界面 **「设置 → 版本与更新」**：
- 点击 **「检查更新」** 查询官方仓库最新 Release；
- 有新版本时点击 **「一键更新到 vX.Y.Z」** 并勾选确认：网关自动下载安装包、校验 SHA-256、备份旧代码到 `data/update-backup-*`、覆盖代码并重启后台、自动关闭旧界面窗口并弹出带新令牌的新窗口。保险库、账号和开关全部保留。
- 隐私说明：开启「启动时自动检查新版本」（默认开，可关）时，网关后端只会在启动约 10 秒后经 HTTPS 向 `api.github.com` 发起一次**只读版本查询**，不上传任何数据、不下载文件；只有手动点「检查更新」或确认「一键更新」时才会请求 GitHub 并下载官方安装包。

## 安装与使用（Windows）

### 方式一（源码部署）：安装到 `D:\apps` 并创建桌面快捷方式

在项目目录执行：

```powershell
npm run deploy
```

脚本会把运行所需文件复制到 `D:\apps\登录态网关\`（**保留已有 `data/` 保险库数据**），并在你的桌面创建「登录态网关」快捷方式。

双击桌面快捷方式即可打开小窗口；未运行后台时会自动静默拉起。

> 也可以直接双击项目根目录的 `登录态网关.vbs` 启动。

### 方式二：命令行开发启动

```powershell
npm start
```

启动后控制台会打印端口；在浏览器访问 `data/runtime.json` 中记录的地址并携带 `#t=<token>` 打开，或直接执行 `npm run deploy` 后用桌面图标。

## 使用流程（大白话）

1. **存账号（三选一）**：点右上角 **「导入登录态」** → ①「浏览器插件」一键安装官方插件后自动配对令牌，在弹窗勾选范围并点同步入库；②「免插件批量直读」一次性合并所有可读浏览器为一张勾选清单批量入库；③「扫码 / 从 AI 提取」单独登录某网站，或把某个 AI 已登录的账号反向收回仓库。
2. **给权限**：在「开关总览」找到对应 AI 行，直接点 **「一键开」** 放入全部，或点 **`网站 N ▾`** 展开勾选若干网站后点 **「放入所选」**。
   - AI 已接入实时控制时立即在线生效；AI 处于关闭状态时直接离线事务写入 Cookie 库；
   - AI 正在运行但未接入实时端口时显示「待生效」，将在该 AI 关闭后自动完成（绝不未经确认强杀你的软件）。
3. **收权限**：点 **「一键关」** 清空该 AI 所有登录态，或在展开面板中「取出所选」精准收回部分网站。顶部「统一关」一键收回所有 AI 的授权。

## 开源、构建与测试

本项目以 **MIT License** 完全开源（见 [LICENSE](LICENSE)），不包含任何用户数据或凭证。

打包发布产物：
- `npm run package:ext`：生成商店上架插件 ZIP（自动剥离 `manifest.key`）。
- `npm run package:app`：生成带内置 Node 运行时的 `login-hub-windows-x64-v*.zip` 便携包、保留 `key` 的本地固定 ID 插件 ZIP、`Update-LoginHub.cmd` / `Update-LoginHub.ps1` 老用户升级脚本与 `SHA256SUMS.txt`（均输出到 `output/release/`）。

```bash
# 运行单元测试（含真实 DPAPI 与 AES-256-GCM 测试）
npm test

# 运行集成测试（沙盒离线双分支 + 真实 CDP 在线放入移出 + HTTP API 鉴权测试）
npm run test:integration

# 运行自研插件真机端到端测试（在隔离临时 Edge 中加载扩展并模拟真实点击配对/同步）
npm run test:extension

# 重新生成图标
npm run icon
```

GitHub Actions 工作流模板随附在 [`ci/github-actions.yml`](ci/github-actions.yml)（含单元与自包含集成测试）。由于 OAuth 令牌若不含 `workflow` 权限会被 GitHub 拒绝写入 `.github/workflows/`，仓库默认把模板放在 `ci/` 下；你有 `workflow` 权限或直接在 GitHub 网页操作时可将其复制为 `.github/workflows/ci.yml` 一键启用。

### 目录结构

```
login-hub/
├── LICENSE / package.json / .gitignore / README.md / CONTRIBUTING.md
├── extension/             # 完全开源的官方浏览器插件（MV3 原生 JS，无构建步骤）
├── assets/                # 图标资源
├── docs/                  # PRD、架构设计、测试报告与使用指南
├── scripts/               # 部署、静默启动、图标生成与集成测试脚本
├── src/
│   ├── server/
│   │   ├── index.js       # HTTP 服务与鉴权路由
│   │   ├── core.js        # 业务编排、挂起队列、验证、自启动
│   │   └── lib/           # DPAPI/v10、保险库、扫描、CDP、SQLite、采集、适配器
│   └── ui/                # 原生 HTML/CSS/JS 界面（零框架）
└── tests/                 # Node 内置 node:test 单元测试
```

## 开源说明

仓库中的 `src/`、`scripts/`、`docs/`、`tests/` 均为完全公开的源代码。欢迎审查、修改、Fork 与提交改进。测试规模：34 条单元测试 + 10 条自包含集成测试 + 8 条真插件 E2E。

- **贡献与治理（主管负责制）**：任何改动请走分支 + Pull Request；合并前必须经过 **AI 初审 + 主管 @mengyuruxing 本人批准**（`main` 已开启分支保护，禁止直接推送/强推），详见 [CONTRIBUTING.md](CONTRIBUTING.md) 与 PR 模板。
- **接手维护**请看 **[HANDOFF.md](HANDOFF.md)**（代码地图、安全红线、发布流程、治理规则、已知限制与 Backlog）。

如果你的目标平台是 macOS/Linux，主要替换 `src/server/lib/cryptoV10.js` 中的 DPAPI 封装（`DpapiWorker`）、`ps.js` 与 `processCtl.js` 的 Windows 进程控制即可（Chromium `v10` AES-GCM 加解密、CDP 和 SQLite 逻辑本身跨平台）。

## License

[MIT License](LICENSE) — Copyright (c) 2026 login-hub contributors.
