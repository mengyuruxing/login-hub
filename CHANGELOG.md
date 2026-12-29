# Changelog

本项目遵循语义化版本（Semantic Versioning）思路记录公开变更。

## [Unreleased]

### 修复

- **WorkBuddy / OpenCode 内置浏览器未被识别（PR #2）**：支持扫描 WorkBuddy 非 Roaming 数据目录（仅识别 `agent-browser-preview-webview` 内置浏览器分区，避免把账号级 webview 分区重复列出）与 OpenCode 的独立 CEF 引擎配置（`browser-profile-*` 下 `Default\Network\Cookies`）；OpenCode 运行时改为跟踪 `opencode-browser-engine.exe` 并标记为仅离线直写，主程序常驻不再阻塞空闲后的自动写入；ZCode 的 `zcode-embedded-browser` 分区在产生 Cookies 后按原识别逻辑自动出现。

### 修复（运行时状态与重启恢复，PR #3）

- **运行状态在“运行中未接入 / 未运行”之间跳动**：运行时探测进行中时，并发请求改为等待本次探测完成后复用结果，不再返回旧缓存后被当成过期；已经成功探测过的目标在刷新期间或刷新失败时保留最近一次状态，不再误判为 `unknown`。前端对真正的 `unknown` 显示「检测中」，不再显示「未运行」。
- **重启网关丢失待生效队列**：启动时从持久化的 `cellStatus` 恢复 `pending` / `pending_off` 项。此前待更新操作只保存在内存 `pending` 队列中，重启网关后虽仍显示「待更新」，但目标关闭时不会自动写入；现在重启后仍会自动完成。
- **插件 E2E 测试误连真实网关**：测试在 Service Worker 启动自动配对尚未落盘前就覆盖 `bridgeUrl`，延迟的启动保存可能把地址改回默认 `18765`，使本机真实网关收到测试 Cookie；现在先等待启动自动配对完成后再切到隔离测试端口，避免污染真实保险库。

### 修复（配置健壮性）与工程

- **非法端口会让网关启动失败**：`/api/settings` 的 `bridgePort` 现在只接受 1–65535 的整数，非法值保持原值；启动时若 `state.json` 或 `LOGIN_HUB_PORT` 里的端口非法（0、负数、超范围、非数字），自动回退默认 `18765`，不再因 `listen()` 抛 `ERR_SOCKET_BAD_PORT` 直接退出。
- **`state.json` 写入失败不再静默**：磁盘满或目录只读等写入失败现在输出错误日志，避免界面显示已保存、重启后配置却丢失。
- **回归测试与 CI**：新增非法端口的单测；新增 `.github/workflows/ci.yml`，在 Windows + Node 24 上运行单元测试与集成测试（与 `ci/github-actions.yml` 内容一致）。

## [1.1.7] - 2026-12-26

### 修复：v1.1.6 真实公网 E2E 发现的 `update-status.txt` 格式 bug

- **根因**：更新脚本里 `$lines = @('state=' + $state, 'version=' + $targetVersion, ...)` 在 PowerShell 中逗号的优先级高于 `+`，整组被拼成一个空格分隔的字符串，`WriteAllLines` 只写了一行，前端按行解析 `state=` 永远拿不到 `success`/`failed`。
- **修复**：改为 `@( ('state=' + $state) ('version=' + $targetVersion) ('time=' + ...) ('messageB64=' + $b64msg) )` 逐行数组；新增**真实 PowerShell 执行** `Write-UpdStatus` 的回归单测（校验写出 4 行 `key=value`、中文消息 Base64 可解码）。
- **E2E 记录（v1.1.6 代码）**：隔离临时安装目录（v1.1.6 代码 + `package.json` 临时标为 1.1.3）经真实公网更新到 v1.1.6：apply HTTP 200（耗时 423 秒；源 1 `ghproxy.net` → 源 2 GitHub 官方直连（低速）→ 源 3 `gh-proxy.com` 下载成功，`mirrorUsed=gh-proxy.com`）；WMI 辅助脚本替换文件并重启，新 `/api/health` 与 `/api/state` 均为 1.1.6，`vault.dpapi` 解密语义一致、`ext-token.dpapi` 哈希不变、设置/开关/pending 保留、`update-backup-*` 已创建；唯一失败项为 `update-status.txt` 单行格式（即本版本修复的 bug）。

### 验证记录（v1.1.7）

- 本机 Windows 11 x64：`npm test` 44/44（新增 PowerShell 真实执行状态写入单测）、`npm run test:integration` 10/10、`npm run test:extension` 8/8。
- 真实公网一键更新 E2E（隔离临时安装目录，v1.1.7 代码 + `package.json` 临时标为 1.1.3 模拟旧版 → 公网最新 v1.1.7）：**通过**——`/api/update/check?force=1` 命中 v1.1.7（来源 GitHub 官方接口，`assetDigestTrusted=true`）；`apply` 耗时 61.6 秒返回 HTTP 200，`mirrorUsed=gh-proxy.com`（源 1 `ghproxy.net` 实测约 0.1MB/s 持续低速被自动换掉 → 源 2 `gh-proxy.com` 成功）；WMI 辅助脚本替换文件并重启，新 `/api/health` 与 `/api/state` 均为 1.1.7，`vault.dpapi` 解密语义一致、`ext-token.dpapi` 哈希不变、设置/开关/pending 保留、`update-backup-*` 已创建，`update-status.txt` 为 4 行（`state=success` / `version=1.1.7` / `time=…` / `messageB64=…`）。
- 其余未覆盖范围同 v1.1.4 节。

## [1.1.6] - 2026-12-26

### 调优：把「持续低速换源」阈值从 24KB/s 提高到 64KB/s（v1.1.5 公网 E2E 实测）

- v1.1.5 公网 E2E 中，最快的镜像失败后回退到 GitHub 官方直连，实测被限速到约 23KB/s（前 20 秒平均约 39KB/s），没有低于 24KB/s 阈值所以没有继续换下一个源，36.7MB 安装包预计要 20 分钟以上，超出了 E2E 客户端 15 分钟超时。
- 现在默认阈值为 64KB/s：只要还有备选源，首字节后宽限 20 秒，平均速度仍低于 64KB/s 就立即换下一个源；最后一个源仍不因慢被中止（20 秒停滞与总时长上限不变，下限按 16KB/s 放宽、上限 45 分钟）。慢网环境最多多花约 20~25 秒/源的探测时间，换来更快源被优先使用。
- 新增/调整的离线单测仍全部通过（`npm test` 43/43）。

### 验证记录（v1.1.6）

- 本机 Windows 11 x64：`npm test` 43/43、`npm run test:integration` 10/10、`npm run test:extension` 8/8。
- 真实公网一键更新 E2E（隔离临时安装目录，v1.1.6 代码 + `package.json` 临时标为 1.1.3 模拟旧版 → 公网最新 v1.1.6）：**更新本身成功、状态文件校验失败**——apply HTTP 200（423 秒，最终源 `gh-proxy.com`），新版本 1.1.6 健康、保险库/令牌/设置/开关/pending 保留、备份已建；但 `update-status.txt` 被写成单行（见 v1.1.7 修复）。
- 其余未覆盖范围同 v1.1.4 节。

## [1.1.5] - 2026-12-26

### 修复：v1.1.4 公网实测发现的镜像限速问题

- **持续低速自动换源**：v1.1.4 发布后做真实公网更新 E2E 时，遇到某个镜像首包响应很快（探测延迟最低）但随后把速度限到约 12KB/s——「20 秒无新数据才算停滞」不会触发，5 分钟只下了 3.5MB。现在下载时若还有备选源，首字节后宽限 20 秒，平均速度仍低于 24KB/s 就立即放弃当前源换下一个；最后一个源不因慢被中止（仍受 20 秒停滞与总时长上限约束，总时长下限按 16KB/s 放宽、上限 45 分钟）。
- 中止标志在读取循环中同步检查：即使底层流未响应 `AbortSignal`（或响应延迟），也能立即停止写入并清理 `.part` 文件。
- 新增离线单测模拟「探测最快但持续低速」的源，验证自动切换到下一源成功。

### 验证记录（v1.1.5）

- 本机 Windows 11 x64：`npm test` 43/43、`npm run test:integration` 10/10、`npm run test:extension` 8/8。
- 真实公网一键更新 E2E（隔离临时安装目录，v1.1.5 代码 + `package.json` 临时标为 1.1.3 模拟旧版 → 公网最新 v1.1.5）：**未完成**——检查、设置校验通过；下载时最快的镜像失败后回退到 GitHub 官方直连，实测限速约 23KB/s（平均约 39KB/s，高于 24KB/s 阈值未触发换源），下载 20MB 后超过 E2E 客户端 15 分钟超时中止 → 由此把阈值提高到 64KB/s（v1.1.6）。
- 其余未覆盖范围同 v1.1.4 节。

## [1.1.4] - 2026-12-26

### 核心升级：一键更新内置「自动测速选镜像 + 失败自动换源 + 强校验 SHA-256」

- **多源版本检查（绕开 GitHub API 未登录 60 次/小时/IP 限流）**：并发请求 GitHub 官方接口、官方 Release 网页（302 跳转拿 tag + `expanded_assets` 页面解析每资产 `sha256:` 摘要，不占 API 配额）与内置镜像的接口/网页；官方源任一成功立即采用（本机实测约 0.55 秒），官方全部不可达时才使用镜像元数据，并要求同一 tag 被 ≥2 个不同镜像主机同时确认。
- **可信 SHA-256 规则（绝不盲装）**：优先官方源（API `digest`、官方网页摘要、官方 `SHA256SUMS.txt`）；官方摘要不全时并发补拉官方与镜像 `SHA256SUMS.txt`；纯镜像场景要求 ≥2 个不同镜像主机给出相同 SHA-256 才允许安装，单镜像或互相冲突时拒绝下载并提示 `PACKAGE_DIGEST_MISSING`（界面同时禁用一键更新按钮并说明原因）。
- **测速选源 + 自动换源**：对官方直连与各镜像并发 `Range: bytes=0-1023` 探测（检查 HTTP 状态与 ZIP 魔数，拦截把 HTML 错误页当 200 返回的失效镜像）并按延迟排序；逐个流式下载，连接超时 12 秒、20 秒无新数据判定停滞立即换下一个源，单源总时长上限按包大小放宽（最低按 64KB/s）；每个源下载完成后都校验 SHA-256，不一致立即删除并换源，全部失败才报错。
- **下载进度与后台更新结果可见**：新增鉴权接口 `GET /api/update/status`，界面实时显示当前源、百分比、MB 与速度；更新辅助脚本把 `installing/success/failed` 写入 `data/update-status.txt`（中文错误信息用 UTF-8 Base64 保存），重启后界面可显示上次后台更新失败原因。
- **下载源偏好设置**：设置页新增「自动选择镜像（默认）/ 仅 GitHub 官方直连 / 自定义镜像优先」；自定义镜像必须是 HTTPS（仅 `127.0.0.1`/`localhost` 允许 HTTP，便于本地测试），拒绝带账号密码的 URL，且镜像只能代理 GitHub 官方 Release/API 路径；失效时自动回退官方与其他内置镜像。内置镜像 `gh-proxy.com`、`ghproxy.net` 为 2026-12-26 实测可用，属于第三方传输通道，可能随时失效。
- **老用户迁移脚本同步升级**：`Update-LoginHub.ps1/.cmd` 改为多源 `SHA256SUMS.txt` 交叉核对 + 多源下载逐个验 SHA-256 + 包内版本核对，删除「无摘要也继续安装」分支；自定义 `-Mirror` 同样强制 HTTPS；若存在两个 SHA-256 组各被 ≥2 个镜像支持（冲突）则拒绝安装；保持纯 ASCII 兼容 PowerShell 5.1 任意默认编码。

### 修复的真实 bug

- `resolveLatestRelease` 归一化后的资产摘要为纯 hex，而可信摘要解析只认 `sha256:` 前缀，导致镜像元数据交叉核对永远拿不到摘要（新增单测发现）；
- 官方 API 成功后仍等待慢镜像超时（实测 9 秒 → 0.55 秒）；
- 官方网页仅部分资产缺摘要时不会补拉 `SHA256SUMS.txt`；
- `expanded_assets` HTML 解析对最后一个资产只向后看 6000 字符，页面结构变长会漏摘要；
- 下载写入流未接管异步 `error` 事件（磁盘满/权限错误会变成未捕获异常直接崩掉网关进程）；
- 慢网下 36MB 安装包 240 秒总时长上限会误杀正常下载（现按最低 64KB/s 放宽，停滞 20 秒仍立即换源）；
- 上次检查失败后 10 分钟内再次检查仍返回缓存错误；
- 更新临时工作目录清理等待从 3 分钟延长到 10 分钟，并在启动时清理 24 小时前残留的 `login-hub-update-*` 目录；
- `discovery.js`：目录层级回溯可能越过 `appDir` 边界、`partitionAllow` 误作用于正常 Roaming `WorkBuddy`、exe 前缀模糊匹配过短（4 → 6）导致误识别。

### 验证记录（v1.1.4）

- 本机 Windows 11 x64：`npm test` 42/42（新增 8 条更新器离线单测：镜像偏好与 URL 白名单、`SHA256SUMS`/`expanded_assets` 解析、可信 SHA-256 判定、官方 API 403 回退官方网页、官方全挂回退镜像与单镜像拒绝、官方网页缺摘要时补拉 `SHA256SUMS`、测速选源与坏包换源、`update-status.txt` 中文错误解码）；`npm run test:integration` 10/10；`npm run test:extension` 8/8。
- 真实公网（2026-12-26，本机）：官方接口可达时约 0.55 秒返回 `v1.1.3` 元数据；模拟 `github.com`/`api.github.com` 不可达时约 3.6 秒经 `gh-proxy.com` + `ghproxy.net` 镜像交叉核对出同一 tag 与同一 SHA-256（`a6071886fcb93a87…`），并经 `gh-proxy.com` 实测下载 36.7MB 安装包 SHA-256 校验通过；`official` 模式在模拟断网时立即失败而非卡死。
- 真实公网一键更新 E2E（隔离临时安装目录，当前版本伪装 1.1.3 → 公网最新 v1.1.4）：**首次尝试未完成**——元数据检查与设置校验通过，但下载阶段遇到镜像限速（约 12KB/s，5 分钟仅下载 3.5MB），未等到文件替换即中止；由此发现并修复为 v1.1.5 的「持续低速自动换源」。
- 未覆盖：Windows 10、其他机器/账户、企业代理/自签证书环境、杀毒软件拦截文件替换、所有镜像全部失效时的提示体验；镜像可用性随时间变化，仅验证 2026-12-26 当时状态；未在真实旧版（≤1.1.0）上再次运行 `Update-LoginHub.cmd` 迁移脚本（其首步从镜像拉取脚本本身没有可信哈希锚点，属于旧版本已有的引导限制）。

## [1.1.3] - 2026-12-26

### 核心升级：面向「别人电脑上的陌生 AI」补全通用发现（不再只覆盖本机已装软件）

- **非标准数据目录通用扫描**：
  - 扫描用户主目录隐藏配置目录（`~/.workbuddy`、`~/.config/<app>`、`~/.local/share/<app>`、`~/.cache/<app>` 等）及名称自带 AI 证据的非隐藏 home 目录；
  - 扫描 `%ProgramData%\<App>` 下的 Chromium 数据；
  - 扫描便携版 / 绿色版 exe 同目录及 `data`/`userdata`/`user-data`/`profile`/`resources\data` 子目录中的浏览器数据；
  - 支持没有 `Local State` 的纯分区 CEF/WebView 布局（`Partitions\*\Network\Cookies`、`Default\Network\Cookies`）。
  - 通用目录层级回溯：`.workbuddy/app/session`、`<App>/data/session` 等嵌套容器不再被误命名成 `app` / `data` / `session`。
- **WorkBuddy**：支持非 Roaming 的 `~/.workbuddy/app/session` 数据目录，仅把 `agent-browser-preview-webview` 识别为内置浏览器分区（过滤账号级 webview）；`CodeBuddy CN` 与独立 `WorkBuddy` 仍分组隔离。
- **进程参数与 PE 描述**：`--profile-dir` / `--data-dir` 也纳入运行进程用户数据候选；PE `FileDescription` 参与 AI 特征打分，提高无 `package.json` 的原生 / CEF 应用识别率。
- **插件 E2E 测试隔离**：等待 Service Worker 启动自动配对落盘后再切换隔离测试端口，降低误连本机真实网关（默认 18765）的竞态风险。
- 保留 v1.1.2 的通用自报身份 + 打分 + 并查集归组：未命中的目录仍进入「已忽略」可一键恢复，`extraScanRoots` / 手动添加始终强制可见。
- 感谢社区 PR #2 / #3（@wsye5）提供的 WorkBuddy 非 Roaming 路径与插件 E2E 隔离思路；本版本在 v1.1.2 新发现引擎上通用化实现，未直接合并旧分支。

### 验证记录（v1.1.3）

- 本机 Windows 11 x64：`npm test` 34/34（新增 1 条非标准目录测试：home 隐藏目录、`~/.config`、非隐藏 AI 名称 home 目录、便携 exe 旁 `data`、ProgramData、无 `Local State` CEF、WorkBuddy 分区过滤与非 AI 隐藏目录忽略）；`npm run test:integration` 10/10；`npm run test:extension` 8/8。
- 真实本机只读干跑（state 复制到临时目录，不写真实 data）：首页仍为 11 组真实 AI、无新增杂项上首页；Capy 额外扫到 home `.capy` 下的 2 个浏览器配置分区；扫描耗时约 2.8 秒。
- 未覆盖：Windows 10、其他机器 / 账户、macOS/Linux；未在真实安装 WorkBuddy 或其他陌生 AI 的机器上逐项验证，非标准路径识别基于规则、合成目录测试与本机真实样例；未对所有第三方 AI 软件逐一验证。

## [1.1.2] - 2026-12-26

### 核心升级：通用规则驱动的 AI 自动发现（不再靠「点名名单」才能识别）
- **陌生 AI 软件也能自动识别**：此前只认 `APP_NAME_MAP`/`AI_FOLDER_RE` 里写死的软件名，用户每遇到一个新的 AI 软件都要反馈一次。现在改为软件「自报身份 + 通用规则」：
  - **自动读取软件包自报元数据**：纯 Node 直接解析 Electron 的 `resources/app/package.json`（普通目录或二进制 `app.asar` 头部，零第三方依赖）与 VS Code 系的 `product.json`，并从 exe 的 PE `VersionInfo`（`ProductName`/`FileDescription`）、开始菜单/桌面快捷方式、卸载注册表 `DisplayIcon`、运行进程与安装目录（`Programs`、`Program Files`）建立程序身份索引；自动按 Electron 的 userData 默认位置（`appData\<productName>\<pkg.name>`）反查数据目录。
  - **通用 AI 特征打分（`scoreAiEvidence`）**：综合反向域名段/品牌词、严格词边界的独立 `ai`/`llm`/`gpt` 词、驼峰 `FooAI`/`AiWriter`、软件描述与 `package.json` 关键词、Agent 浏览器分区名打分，≥40 分即自动判定为 AI（含分数解释的边界测试，`email`/`main`/`thai`/`detail` 等不误判）。像本机未在名单中的 `Strata`（`ai.strata.desktop`）也能自动识别、以真实 `ProductName` 显示并配图标。
  - **通用并查集（Union-Find）归组**：按「同一真实主程序 exe」「同一非泛化品牌 slug」「显式覆盖 group」把同一软件散落在不同目录（如 `Claude`/`Claude-Data`、`ai.opencode.desktop`/`co.anomaly.opencode`、`com.xxx.yyy` 多个配置目录）的所有分区合并为**一行**；两个不同软件绝不因叫 `AI`/`Agent` 这类泛化词而被错误合并。底层 target id 仍取 `t_<hash(cookieDb)>`，已有开关、applied、pending 队列零丢失。
  - **下拉标签全部可读化**：相同分区名冲突时依次用子目录名、`商店包`/`Local 目录`/`Roaming 目录`、人类可读目录名区分，不再出现 `（362f）` 哈希尾缀。
  - **开放人工兜底**：未被自动判为 AI 的目录统一折叠进底部「已忽略」可一键恢复；`extraScanRoots` 或手动添加始终强制可见。

### 优化：AI 列表「一个软件一行 + 行内切换分区」与降噪
- **同一 AI 不再拆成多行**：此前把每个软件的「默认会话（根目录 Cookies）」「内置浏览器分区（Partitions/*browser*）」「Default 配置」「独立浏览器内核」都单独列成一行，导致 OpenCode、ZCode、Qoder、MiniMax 等每个软件出现 2～3 行。现在底层仍按物理分区保存开关与待生效队列（**已有开关和待生效数据完全不变**），展示层按 `groupKey` 合并为**每个 AI 一行**：
  - 行内提供浏览器分区下拉选择框（选项标明分区名、Cookie 数/占用状态、运行状态），切换后开关面板立即对应该分区的开关状态；
  - 默认选中策略：优先该 AI 已有开启开关的分区（避免升级后以为开关丢了），其次明确偏好的内置浏览器分区（如 CodeBuddy 的 `genie-webview`），再有 Cookie 的内置浏览器分区，空壳默认会话靠后；
  - 若同组其他分区也有已开启的开关，行内提示「其他分区另有 N 项已开启」；「统一开/关」按各 AI 当前选中的分区执行；「AI 与接入」页同样按一个 AI 一张卡片展示并支持下拉切换。
- **修正软件显示名（CodeBuddy CN 不再叫 WorkBuddy）**：之前把数据目录 `CodeBuddy CN` 映射成 `WorkBuddy`，让不少装了 CodeBuddy 的用户以为多出了陌生的 WorkBuddy。现按真实程序目录显示 `CodeBuddy CN`（兼容快捷方式名叫 `WorkBuddy Code CN` 的变体，`keywords` 同时匹配 `codebuddy` 与 `workbuddy`）；**若用户电脑真装有独立的 WorkBuddy**（数据目录 `WorkBuddy`、`WorkBuddy CN` 或 `workbuddy-code`），会识别为独立分组 `WorkBuddy` 单独成行显示，与 `CodeBuddy CN` 互不合并、可共存。
- **严格过滤无关软件与系统组件，不再混进首页**：
  - 运行进程 `--user-data-dir` 只作为补充扫描路径候选，**不再强制设为可见**（仅 `extraScanRoots` 用户显式配置的目录才强制可见），且跳过 `Packages\Microsoft*` 与 `ui-shell`；此前 Windows 系统组件 WebView2（显示成 `LocalState`）、芒果磁盘（`app.mangodisk.desktop`）、Magpie 的 `webview2` 缓存正是靠「强制可见」混进首页的。
  - 收紧 AI 关键词匹配（移除宽泛的 `magpie`、`ollama`、`copilot` 等），过滤目录名以 `.exe` 结尾的 WebView2 缓存壳、通用 `webview2`/`localstate` 目录；非 AI 目录统一进入底部可一键恢复的「已忽略」。

### 验证记录（v1.1.2）

- 本机 Windows 11 x64：`npm test` 33/33、`npm run test:integration` 10/10、`npm run test:extension` 8/8；`npm run deploy` 后 `/api/health` 报 `1.1.2`。
- 本机真实 `data/`（部署当时）：`vault.dpapi` 与 `ext-token.dpapi` 的 SHA-256 一致；已开启开关 130 个与 pending 65 条保持；首页实际显示 11 行真实 AI，WorkBuddy 误标、杂项与网盘均为 0 行。
- 2026-12-26 后续只读复核：`state.json` 可解析，`switchesOn=130` 仍保留；`pending` 由部署时的 65 变为 2；`applied`/`cellStatus` 有对应记录，但**未逐条核对每条 pending 的最终去向**，因此不据此断言所有 pending 均已成功应用；`vault.dpapi` 可正常解密，当前为 80 个站点 / 549 条 Cookie；其哈希在部署后发生变化（未逐项对比旧密文确认变化原因），`ext-token.dpapi` 未变。以上计数来自本机当时数据，不代表其他机器。
- 隔离临时安装目录：从公开 Release `v1.1.1` 经内置更新到 `v1.1.2` 的 E2E 通过；更新后新版本健康、DPAPI 保险库可解密且内容保留、设置/开关/pending 保留、`data/update-backup-*` 创建。更新后 `state.json` 因重新扫描本机软件新增 target，属于正常状态变化，不是数据丢失。
- 未覆盖：Windows 10、Windows 11 其他机器、其他 Windows 用户账户、macOS/Linux；未对 GitHub API 限流、无网络、代理/企业证书拦截等异常网络逐项验证；通用发现引擎只以本机真实样例（含 Strata）与规则测试验证，未对市面上所有 AI 软件逐一验证。

## [1.1.1] - 2026-12-26

### 修复：一键更新外部脚本在 Windows 下未实际执行的关键问题（全流程重启实测发现并修复）
- **根因 1（致命）**：原外部更新脚本用 `child_process.spawn(..., { detached: true })` 启动 `powershell.exe`，Windows 下 `detached: true` 会附加 `DETACHED_PROCESS`（无控制台）标志，PowerShell 5.1 在该模式下用 `-File` 运行会直接以退出码 `0` 静默退出、一行脚本也不执行（表现为界面提示“正在重启”，旧进程未退出或文件未替换）。
- **根因 2（文件漏拷）**：原脚本用 `@($json | ConvertFrom-Json)` 解析要复制的单文件列表，PowerShell 5.1 会把 JSON 数组整体作为单个管道对象再包一层，导致 `[string]$rel` 把多个文件名拼成一个带空格的不存在路径（`Test-Path` 为 false 被静默跳过），从而 `package.json`、`.vbs` 启动器等未被覆盖。
- **修复方案**：
  - 改用 **WMI `Win32_Process.Create`** 同步拉起更新辅助进程（父进程挂在系统 `WmiPrvSE.exe` 服务下，不受 Node 退出、终端/启动器 Job Object 退出清理或 `DETACHED_PROCESS` 副作用影响），同步拿到子进程 PID 确认拉起成功后才返回 HTTP 200；
  - 脚本路径与中文文件名以 **UTF-8 Base64** 内嵌在纯 ASCII 脚本中解码（不依赖子进程继承环境变量），文件列表以换行分隔 Base64 + `.Split([char]10)` 解析，严格扁平数组；
  - `src`、`scripts`、`extension`、`assets` 均先备份到 `data/update-backup-*` 再干净替换（清除可能残留的旧分片文件），随后调用 `open-ui.ps1` 重启后台并自动打开带新令牌的界面窗口；
  - 顺手修正 `Updater.check()` 直接返回的 `snapshot()` 中 `checking` 状态未复位、以及 `apply()` 重复请求两次 `/releases/latest` 的小问题。
- **端到端实测**：在完全隔离的临时安装目录启动真实旧网关并用插件接口生成真实 `vault.dpapi` / `ext-token.dpapi`，通过拦截 GitHub URL 走真实 `Updater.apply()` 完成下载→SHA-256→解压→旧进程退出→文件替换与备份→自动重开新后端与新窗口全流程：新 `/api/health` 报新版本、`vault.dpapi`/`ext-token.dpapi` 字节哈希不变、新窗口 `ui-shell` 打开且新令牌请求 `/api/state` 返回 200。

## [1.1.0] - 2026-12-26

### 新增：扫描兼容性大幅扩展（支持更多 AI 内置浏览器布局）
- **同时扫描 `AppData\Roaming` 与 `AppData\Local`**，并支持匹配 AI 关键字的微软商店/MSIX 包目录（`Packages\*\LocalCache\Roaming|Local`、`LocalState`）、运行中进程命令行携带的自定义 `--user-data-dir` / `--root-cache-path`（排除日常浏览器默认目录与网关自身 `ui-shell`）以及设置中的 `extraScanRoots`。
- **一个 user-data 根（含 `Local State` 的目录）同时识别四种 Cookie 布局**：
  1. `Partitions\<分区名>\Network\Cookies`（Electron `partition`）；
  2. `Default\Network\Cookies` 与 `Profile *\Network\Cookies`（标准 Chromium / CEF / 豆包系桌面壳配置目录）；
  3. 根目录 `Network\Cookies`（Electron 默认 session，WorkBuddy / ZCode 等默认会话真实存放处）；
  4. `EBWebView\Default\Network\Cookies`（WebView2 布局，随上述目录递归发现）。
- **不再因找不到桌面快捷方式（`hasExe=false`）把 AI 藏进「已忽略」**：离线直写本身不依赖 exe；已知 AI 名录（`APP_NAME_MAP`）补充 ZCode（含 `dev.zcode.app`）、WorkBuddy/CodeBuddy、OpenCode 新旧内核、豆包/豆包工作（区分快捷方式与沙盒 Profile，如 `Saman Login Sandbox` 自动忽略）、DeepSeek Harness、OpenAI Codex、ChatGPT、Claude、Cursor、Windsurf、Kimi、Qoder、MiniMax、Trae 等。
- **通用降噪与一键找回**：非 AI 关键词、未命中 `extraScanRoots` 或运行进程路径的未知目录（游戏启动器、`WindowsOobeAppHost` 等系统 WebView2 缓存、普通软件），以及内部组件分区（`mcp-app`、`telemetry`、`rewards`、`miniapp`、`plugin-sandbox`、`coding-plan` 等）默认进入「AI 与接入 → 已忽略或疑似卸载残留的分区」，不污染首页矩阵，且可一键「恢复显示」。手动添加的自定义目标忽略状态持久保存，刷新后不丢失。
- **兼容新版 OpenCode 独立 CEF 引擎**：识别 `Local\co.anomaly.opencode\browser-profile-*\Default`（显示为「OpenCode · 独立浏览器」），标记 `offlinePreferred` + `processMatchMode: 'userDataOnly'`——运行检测只看命令行包含该 profile 目录的引擎进程，不把常驻 `opencode-desktop.exe` 误判为浏览器在跑，也不强杀宿主去附加调试端口；开关进入待生效队列后，在该 AI 内关闭内置浏览器即自动离线写入。
- **手动添加目录支持多布局与候选选择**：不再强制要求 `Partitions` 子目录，支持只含 `Default\Network\Cookies`、根 `Network\Cookies` 或直接选到 `Network`/`Cookies`；目录下有多个候选配置时弹出列表供选择；若该库已被自动扫描收录则直接恢复显示而不产生重复行。

### 新增：在线检查更新 / 一键更新与开箱即用便携包
- **新增「设置 → 版本与更新」与 `/api/update/check`、`/api/update/apply`**：仅从官方仓库 `mengyuruxing/login-hub` 的 GitHub Releases 检查新版本（带缓存，启动后静默只读查询一次，可在设置关闭 `autoCheckUpdate`），绝不静默下载或自动安装。
- **一键更新安全保障**：用户勾选确认后才下载 Release 中的 `login-hub-windows-x64-v*.zip`，强校验 GitHub `asset.digest`（SHA-256）；使用纯 Node 解压（支持 STORE/deflate、UTF-8 文件名，防 zip-slip/盘符绝对路径/超大解压炸弹）并核对包内版本号；外部纯 ASCII 更新脚本备份旧代码到 `data/update-backup-*` 后覆盖 `src/scripts/extension/assets/runtime`，**绝不触碰 `data/` 中的保险库、令牌与配置**，最后通过 `scripts/open-ui.ps1` 自动重开带新令牌的界面窗口（解决重启后旧窗口 401 问题）。所有更新路由均需 UI 令牌鉴权且 `apply` 强制要求 `confirmed: true`。
- **Windows 便携包 `npm run package:app`**：生成根级平铺的 `login-hub-windows-x64-vX.Y.Z.zip`（自带 `runtime\node.exe` 运行时与 `LICENSE` 说明，用户电脑无需预装 Node；`extension/` 保留固定 `manifest.key`，符合默认 `fixed-only` 配对策略），另产出本地固定 ID 扩展 ZIP、`SHA256SUMS.txt` 以及供老用户一次性迁移的官方脚本 `Update-LoginHub.cmd` / `Update-LoginHub.ps1`。同步生成 `login-hub-extension-local-fixed-id-vX.Y.Z.zip`（保留 `key`），避免商店包剥离 `key` 后 ID 变化被默认策略拒绝。

### 修复：运行状态抖动误判与待生效队列丢失（借鉴社区反馈）
- **运行状态不再「运行中未接入 ↔ 未运行」来回跳**：`refreshRuntimes` 改为严格单飞去重（有在途刷新时所有调用方等待该刷新完成，不再返回半旧缓存）；进程枚举或单目标探测异常时**保留上次已知状态**，绝不把异常写成 `mode:'closed'`；`targetRuntime` 不再因超过 6 秒回退为 `unknown`（超 20 秒仅标记 `stale`）；前端所有 `unknown` 兜底显示为「检测中」而非「未运行」；矩阵搜索同时匹配目录名（如搜 `CodeBuddy` 可找到 `WorkBuddy`）。`listProcesses` 查询失败时优先沿用最近进程快照而非返回假空列表。
- **待生效队列持久化与重启三路恢复**：`pending` 实时同步进 `state.json` 的 `pending` 字段并随 `saveConfig()` 原子落盘；启动时合并恢复 ① 持久化 `pending`、② `cellStatus` 中 `pending` / `pending_off` 项、③ 开关为开启但 `applied` 缺失的遗留项（自动修复 v1.0.0 老用户「重启后丢几十个待生效项」），过滤已删除网站与被忽略目标。
- **运行中独占锁定的 Cookie 库统一走待生效而非报错**：`sqliteStore` 打开或写入遇到 `EBUSY` / `SQLITE_BUSY` / `database is locked` / `unable to open database file` 时统一转换为 `DB_LOCKED`；进程命令行不可见但 Cookie 库处于 Windows 独占锁（`EBUSY`）时也判定为占用运行中。`toggle`、`setAgentAll`、`flushExtRefresh` 将 `DB_LOCKED` 按待生效处理（不回滚用户开关）；`tick()` 遇到锁占用或瞬时错误保留队列项并按退避重试，仅在网站/目标已删除或被忽略时才清理。
- 手动添加、重命名弹窗补充 `try/catch` 错误提示（修复此前报错静默无提示的问题）；移除设置页硬编码的维护者本机路径，改为官方仓库链接；`/api/health` 与 `/api/ext/ping` 版本号改为读取 `package.json`。

### 安全加固（4 项收紧，保护默认配置与最小权限原则）

- **自动配对默认改为 `fixed-only`**：新配置默认 `autoPairPolicy = 'fixed-only'`；旧版本已持久化 `any-extension` 但用户未显式选择过的（无 `autoPairPolicyExplicit` 标记）在启动加载时一次性迁移为 `fixed-only`。用户显式在设置中选择 `any-extension` 仍会尊重。
- **`/api/ext/push` 与 `/api/ext/ping` 不再接受「任意扩展 Origin + 令牌」**：除常量时间校验 `X-Ext-Token` 外，还要求 `Origin` 满足当前扩展策略（默认仅固定 ID）或精确匹配网关本机端口号的回环来源（封堵 `http://127.0.0.1.evil.com` 前缀伪造与任意本机端口网页）。
- **预检（OPTIONS）只回显允许的 Origin**：`/api/ext/auto-pair`、`/api/ext/ping`、`/api/ext/push` 的 CORS 预检只在来源被允许时返回 `Access-Control-Allow-Origin: <origin>` 与 `Access-Control-Allow-Private-Network: true`（带 `Vary: Origin`），未允许来源返回 403 且不携带放行头。
- **插件首次默认改为白名单 + 先确认再同步**：`scopeMode` 默认 `'whitelist'`、新增 `consentGiven`（旧用户已同步过的视为已确认）；安装/启动/打开弹窗只自动配对令牌，不再未经确认自动推送 Cookie；白名单为空时点击同步直接本地拦截并提示；切换到「全部网站」或首次开启自动后台同步均弹窗确认。网关界面「一键安装」轮询与「交给 AI 装」提示词同步改为引导用户在弹窗确认首次同步。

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
