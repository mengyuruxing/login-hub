# 维护与交接说明（HANDOFF）

写给下一个接手维护本仓库的对话 / AI Agent / 贡献者。先读本文件，再读 `README.md`、`CONTRIBUTING.md`、`CHANGELOG.md`，并先跑一遍测试再改代码。

> 本文件是**公开仓库文档**，只写通用工程与维护信息，不包含任何维护者个人账号、私人路径或凭据。本机专属的部署路径与发布账号信息请由维护者保存在仓库外的本地私有记录里，不要提交进仓库。

## 1. 项目概览

- **项目**：登录态网关 · Login Hub（Windows 本地开源网关，MIT）。
- **仓库**：<https://github.com/mengyuruxing/login-hub>（默认分支 `main`，版本 `1.1.7`）。
- **一句话**：像 Magpie 管理模型接口那样，用按 AI 分行的开关面板，把网站登录态按需「放入 / 取出」各个 AI 软件**自己的内置浏览器分区**，不用所有 AI 挤在同一个浏览器里。
- **演示视频（已发布 B 站）**：<https://www.bilibili.com/video/BV1MXSYzSE7L/>（约 2 分 29 秒；演示数据全部为虚构测试 Cookie 与本地演示站点 `demo.test`，画面常驻「测试环境 · 虚构测试 Cookie」角标，B 站创作声明已勾选「含AI生成内容」）。
- **核心特性**：官方 MV3 插件后台同步与零粘贴自动配对、按 AI 折叠行（一键开/关 + 展开多选批量）、同站多域归并与广告跟踪过滤、离线/在线双通道适配、运行中待生效队列、DPAPI 加密保险库、仅回环监听、提示词交给 AI、自动发现新 AI 且默认零授权。

## 2. 代码地图

| 路径 | 作用 |
|---|---|
| `src/server/index.js` | HTTP 服务（仅监听 `127.0.0.1`）、路由与鉴权（UI `X-Hub-Token` + 同源校验；插件 `X-Ext-Token`） |
| `src/server/lib/stateStore.js` | `state.json` 持久化（开关/applied/cellStatus/`pending`/`groupSelections`/`groupCustomNames`） |
| `src/server/core.js` | 业务编排：`toggle`、`setAgentAll`（单次运行时检测 + 单事务批量）、`pruneTrackers`、`consolidateVaultGroups`、从 AI 提取、自启动；`pending` 通过 `PendingMap` 同步持久化到 `state.data.pending`，`init` 调 `restorePendingFromState()` 三路恢复；`refreshRuntimes` 单飞且异常保留上次状态 |
| `src/server/lib/vault.js` | DPAPI 加密保险库 `vault.dpapi`；站点按 `rootDomain` 归并 |
| `src/server/lib/siteCatalog.js` | 站点目录（含学习通/知网/学信网/慕课等）、`TRACKER_DOMAINS` 广告跟踪过滤、Cookie 归一化分组 |
| `src/server/lib/sqliteStore.js` | Electron 分区 `Cookies` SQLite 离线读写（明文 / `v10` AES-256-GCM 自适应、BigInt Chromium 时间、单事务批量） |
| `src/server/lib/adapter.js` | 双通道：在线 CDP（`Network.setCookies`/`getAllCookies`）与离线 SQLite，`applySitesBatch`/`revokeSitesBatch` |
| `src/server/lib/updater.js` | 在线检查与一键更新：多源并发（官方 API / 官方 Release 网页 `expanded_assets` HTML / 内置镜像 API+网页）解析最新 tag 与每资产 SHA-256，官方源成功即采用，官方全挂时要求 ≥2 个不同镜像主机确认 tag 与摘要；可信摘要规则为官方一致或 ≥2 个不同镜像主机交叉一致（单镜像/冲突拒绝 `PACKAGE_DIGEST_MISSING`）；`downloadVerifiedAsset` 并发 `Range` 探测测速（ZIP 魔数拦截）→ 逐源流式下载（连接 12s/停滞 20s 换源、有备选源时平均低于 64KB/s 持续低速也换源、最后一个源总时长下限按 16KB/s 放宽）→ 每源强校验 SHA-256；纯 Node `extractZip`（STORE/deflate、UTF-8 文件名、防 zip-slip）、`buildApplyScript`（纯 ASCII、路径与列表用 UTF-8 Base64 内嵌解码 + `.Split([char]10)`，严禁 `ConvertFrom-Json` 管道包数组；用 WMI `Win32_Process.Create` 独立拉起，严禁 `detached: true` 启动 powershell -File，否则 PS 5.1 在 DETACHED_PROCESS 下静默退出；备份旧代码到 `data/update-backup-*`，绝不碰 `data/` 其余文件，写 `data/update-status.txt` 供重启后显示结果，最后调 `open-ui.ps1` 重开新窗口）；`updateMirror` 设置 `'auto'`/`'official'`/HTTPS 自定义前缀 |
| `src/server/lib/processCtl.js` / `procGuard.js` | 目标 AI 进程查找/关闭/拉起（支持 `processMatchMode: "userDataOnly"` 只按配置目录匹配独立引擎）；`listProcesses` 失败沿用最近快照；`procGuard` 保护网关自身 `ui-shell` 窗口、数据目录与服务端进程 |
| `src/server/lib/discovery.js` | 通用 AI 发现：读取 `package.json`（含 `app.asar` 纯 Node 解析）/`product.json` + PE VersionInfo + 快捷方式/卸载/运行进程建自报索引 → `scoreAiEvidence` 通用 AI 特征打分（≥40 分）→ 并查集（同 exe / 品牌 slug / curated group）归组为每组一行；`APP_NAME_MAP` 仅作可选精修覆盖；未达标目录进「已忽略」；`resolveManualTargetEntries` 供手动添加复用 |
| `src/server/lib/browserImport.js` | 12 类内置浏览器 + 自定义浏览器；ABE 检测、只读直读、`prepareAllDirect` 批量直读 |
| `src/server/lib/browserSetup.js` | 插件安装辅助：默认 `developer-mode`（开开发者模式、复制插件路径、打开扩展页），**不创建桌面浏览器快捷方式** |
| `src/server/lib/autoPairPolicy.js` | 自动配对与桥接推送来源策略：`fixed-only`（默认）/`allowlist`/`any-extension`（显式选才生效）；`http(s)` 网页来源永远拒绝，push/ping 同样校验来源，预检只回显允许来源 |
| `src/server/lib/aiPrompt.js` + `/api/ai-prompt` | 为手动步骤（扩展加载、启动器不转发参数）生成给 AI 的提示词，不含令牌密钥，需 UI 令牌鉴权 |
| `src/server/lib/uiWindow.js` + `scripts/open-ui.ps1` | 网关界面窗口守护（`--app=` 模式、按最新令牌重开、单实例） |
| `extension/` | 零构建 MV3 插件：`chrome.cookies` 后台同步、自动配对、端口探测、并发同步合并、CSP 出站锁死回环；`manifest.key` 固定本地 ID |
| `src/ui/` | 原生 HTML/CSS/JS 界面（Magpie 骨架 + 苹果风）：折叠 AI 行、一键开/关、多选批量、统一「导入登录态」三标签页、设置项 |
| `scripts/` | `deploy.ps1`、`open-ui.ps1`（优先用随包 `runtime\node.exe`）、`make-icon.js`、`package-extension.js`（支持可选 deflate）、`package-app.js`（便携本体包+固定 ID 扩展包+SHA256SUMS+迁移脚本）、`update-helper.ps1` / `update-helper.cmd`（纯 ASCII 老用户一次性迁移脚本）、`integration-test.js`、`extension-e2e.js` |
| `tests/unit.test.js` | 44 条单元测试（v10 加解密、站点归并、跟踪过滤、procGuard、aiPrompt、自动配对策略、多布局扫描降噪、home 隐藏目录 / 便携目录 / ProgramData 非标准路径、`userDataOnly` 进程匹配、`DB_LOCKED` 映射、`pending` 持久化恢复、`tick` 队列保留、运行时单飞保留旧态、updater 版本/选包/解压防穿越、镜像偏好与 URL 白名单、可信 SHA-256 判定、多源元数据回退、测速选源与坏包换源、`update-status.txt` 解码等） |
| `ci/github-actions.yml` | CI 模板（windows-latest + Node 24 单元与集成测试）；因 OAuth 令牌缺 `workflow` scope 暂存 `ci/`，在 GitHub 网页复制到 `.github/workflows/ci.yml` 即可启用 |
| `assets/demo.gif` | README 演示 GIF（960px / 12fps / 9.5 秒） |

## 3. 安全红线与不变量（必须遵守）

1. **绝不修改或删除日常浏览器的 Cookie 文件 / 配置**。浏览器测试必须使用独立临时 `user-data-dir`；Chromium ABE 校验失败会自行清空不可解密的 Cookie，绝不能把测试别名/调试参数指向用户默认配置。
2. **绝不把网关界面窗口当普通 Edge 进程杀掉**：界面为 `msedge.exe --user-data-dir=...\ui-shell --app=http://127.0.0.1:...`；改动进程相关逻辑必须保留 `procGuard` 保护并通过 `npm test`。
3. **绝不打印、提交、外传任何 Cookie 值、配对令牌、UI 令牌或 GitHub 凭据**。`data/`、`output/` 已被 `.gitignore`；保险库与插件令牌必须保持 DPAPI 密文；接口不回传 Cookie 明文。
4. **PowerShell / 扩展编码坑**：Windows PowerShell 5.1 下含中文的 `.ps1` 必须 UTF-8 **带 BOM**；纯 ASCII 脚本无需 BOM；`extension/manifest.json` 必须 UTF-8 **不带 BOM**。
5. **Git 提交规范**：使用 GitHub noreply 邮箱提交；不要修改全局 git config、不 force push、不重写已推送历史；提交前先 `git status` 与隐私扫描，确保 `data/`、`output/`、`.env`、私人路径/账号未混入。
6. **不修改任何 AI 的全局规则文件**；仓库外个人资料不写入本仓库。
7. **演示与素材**：宣传演示统一用虚构测试 Cookie；音色/素材保留来源与许可记录（见 B 站简介声明）；文案不使用「最强/神器/吊打/重复造轮子」等词，不编造未经证实的数字。

## 4. 日常维护

```powershell
# 改代码后先跑全量测试（默认需要 Windows + Node >= 22.14，推荐 24）
npm test                     # 44 条单元测试
npm run test:integration     # 10 条集成测试（自带合成 Chromium SQLite 沙盒与 HTTP 接口测试，不依赖本机预装软件）
npm run test:extension       # 8 条真插件 E2E（隔离临时 Edge、隔离端口，不碰生产环境）

# 部署到本机（保留 data/ 保险库）
npm run deploy

# 生成商店扩展 ZIP（输出 output/release/，自动剥离 manifest.key）
npm run package:ext

# 生成网关 Windows 便携包（内置 runtime/node.exe，保留固定 key 的本地扩展包、SHA256SUMS 与 Update-LoginHub 迁移脚本）
npm run package:app
```

- **检查社区提交**：GitHub API 查看 `issues?state=all`、`pulls?state=all`、`notifications`；本机若 TLS 被拦截，Node 24 可加 `--use-system-ca`。
- **发布新版本**：更新 `package.json` 与 `extension/manifest.json` 版本号（`manifest.json` 必须 UTF-8 无 BOM、不动 `key`）并更新 `CHANGELOG.md` → 三套测试全过 → `npm run package:app` 和 `npm run package:ext` → `git add` 指定文件并确认不含 `data/`、`output/` → commit → 开 PR（附 AI 初审记录）→ 主管合并后打 `git tag vX.Y.Z` 并 push tag（若 `git push` 直连超时，可用 `api.github.com` Git Data API 上传 blob/tree/commit/ref，GitHub Release 资产下载走 `releases/assets/<id>` + `Accept: application/octet-stream` 最稳）。
  - **GitHub Release 必须上传的资产文件名（更新器按名字匹配，切勿改名）**：
    1. `login-hub-windows-x64-vX.Y.Z.zip`（**一键更新与迁移脚本必需**；网关本体便携包）
    2. `SHA256SUMS.txt`（SHA-256 清单）
    3. `Update-LoginHub.cmd` 与 `Update-LoginHub.ps1`（给老版本用户最后手动迁移用）
    4. `login-hub-extension-local-fixed-id-vX.Y.Z.zip`（保留固定 `key` 的本地加载插件包，默认 `fixed-only` 可直接配对）
    5. `login-hub-extension-chromium-vX.Y.Z.zip`、`login-hub-extension-firefox-vX.Y.Z.zip`（商店上架包，已剥离 `key`，发布说明里提醒本地加载请用前一种或源码 `extension/`）
  - **编码红线提醒**：`scripts/update-helper.ps1`、`scripts/update-helper.cmd`、`scripts/open-ui.ps1` 必须保持**纯 ASCII 无 BOM**（路径与中文快捷方式名用 Base64 UTF-8 解码或环境变量传入）；`scripts/deploy.ps1` 含中文路径必须保持 **UTF-8 带 BOM**；改完含中文 `.ps1` 后建议用 `[System.Management.Automation.Language.Parser]::ParseFile` 验证语法。
- **上架官方扩展商店（可选）**：用 `output/release/` 的 Chromium ZIP 提 Edge Add-ons / Chrome Web Store，Firefox ZIP 提 AMO。注意 `cookies` + `<all_urls>` 审核较严，可能需把 `host_permissions` 收窄到常用网站白名单并在 README 说明；商店版扩展 ID 不同，需在设置中把扩展 ID 加入 `allowlist`（`fixed-only` 为默认策略，不在其中）。

## 5. 已知限制与 Backlog

- 仅支持 Windows 10/11（DPAPI 与 PowerShell 进程控制为 Windows 实现；`v10` AES-GCM、CDP、SQLite 逻辑跨平台，可移植）。
- Chrome 137+ 等浏览器首次装插件需在扩展页手动点一次「加载已解压的扩展程序」（可生成提示词交给本地 AI 代做）；上架商店后可一键安装。
- 目标 AI 运行中且未接入实时控制端口（或 Cookie DB 被独占锁 `DB_LOCKED`）时，网关不强行重启，开关进入「待生效」队列（持久化在 `state.json`，重启不丢），目标关闭后自动离线写入；接入 CDP 受启动器是否转发 `--remote-debugging-port` 影响。独立内核目标（如新版 OpenCode 的 `opencode-browser-engine.exe`）标记 `offlinePreferred`，不开放外部调试端口重启，走「关闭内置浏览器后自动写入」；若用户只用 OpenCode CLI 命令行而未用桌面端内置浏览器，CLI 本身不产生 Chromium Cookie SQLite，不会扫出浏览器库属正常边界。
- 广告跟踪过滤为内置静态清单 `TRACKER_DOMAINS`，站点目录可继续扩充。
- 宣传片 Movie/视频工程（HyperFrames、配音脚本、分镜、素材）体积较大，不随本仓库分发；如需公开可另建仓库或使用 Git LFS。
- 可选后续：把 `ci/github-actions.yml` 复制到 `.github/workflows/ci.yml` 启用网页 CI（需要 `workflow` 权限的令牌或在 GitHub 网页操作）；上架官方扩展商店。

## 6. 治理制度：主管负责制（Maintainer-in-Chief）

本仓库实行**主管负责制**，不是「谁都能直接改主分支」：

- **唯一主管**：`@mengyuruxing`。`main` 已启用分支保护：禁止直接推送 / 强推 / 删除；必须通过 Pull Request、至少 1 个代码所有者批准、新提交后旧批准失效、所有讨论解决后才能合并。
- **贡献者（人类或 AI Agent）**：Fork 或新建功能分支（`feat/…`、`fix/…`、`docs/…`）→ 提交 PR（按 `.github/pull_request_template.md` 填写）→ 附上 **AI 初审记录**（按本文件第 3 节安全红线逐项核查 + 三套测试结果）→ 等待主管本人批准。不得直接推 `main`、不得绕过审阅合并。
- **维护者 AI 助手的职责**：收到 PR/Issue 先做初审：读 diff 及相关文件、核对是否触碰 `data/`/`output/`/Cookie/令牌/私人信息、核对或运行三套测试、检查 PowerShell BOM 与插件 CSP 等红线，把「可合并 / 需修改 / 有风险」结论与理由写入 PR 评论；**主管本人未明确批准前不得合并任何外部 PR**，禁止 force push 或改写已推送历史。
- **主管本人**：最终复核并批准合并；重要改动同样先跑三套测试 + AI 复查留痕；紧急情况下可自行处理，但需在 PR / CHANGELOG 说明。
- 配套文件：`.github/CODEOWNERS`（全仓库 `* @mengyuruxing`）、`.github/pull_request_template.md`、`.github/ISSUE_TEMPLATE/`、GitHub `main` 分支保护规则。

## 7. 交接检查清单

- [x] 代码开源并推送 `mengyuruxing/login-hub`（`main`）
- [x] 单元 / 集成 / 插件 E2E 全部通过（44 / 10 / 8）
- [x] GitHub Release `v1.0.0`（Chromium ZIP、Firefox ZIP、演示 GIF、30 秒短片、主片）
- [x] GitHub Release `v1.1.2` 已发布：Windows 便携包、一键更新包、三套扩展包、迁移脚本与 `SHA256SUMS.txt`
- [x] GitHub Release `v1.1.3` 已发布：非标准目录 / 便携版 / WorkBuddy 通用发现增强与新版便携包、扩展包
- [x] GitHub Release `v1.1.4` 已发布：一键更新多源元数据 + 自动测速选镜像 + 失败自动换源 + 强校验 SHA-256 + 下载进度/后台结果可见 + 下载源偏好
- [x] GitHub Release `v1.1.5` 已发布：持续低速镜像自动换源（v1.1.4 公网 E2E 发现并修复）
- [x] GitHub Release `v1.1.6` 已发布：持续低速换源阈值提高到 64KB/s（v1.1.5 公网 E2E 实测 GitHub 直连限速 23KB/s 发现）
- [x] GitHub Release `v1.1.7` 已发布：修复 `update-status.txt` 在 PowerShell 逗号优先级下被写成单行的 bug（v1.1.6 公网 E2E 发现）
- [x] B 站演示视频已发布：<https://www.bilibili.com/video/BV1MXSYzSE7L/>
- [x] 维护交接说明（本文件）；本机部署与私人发布账号等记录由维护者保存在本地私有文件
- [x] 主管负责制治理文件（CONTRIBUTING、CODEOWNERS、PR/Issue 模板）与 `main` 分支保护
- [ ] 关注 B 站评论区 / GitHub issue 反馈并迭代
- [ ] 可选：启用 GitHub Actions、上架官方扩展商店
