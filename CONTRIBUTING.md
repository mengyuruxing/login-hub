# 贡献指南（Contributing）

欢迎为 Login Hub（登录态网关）做贡献！本项目采用 **MIT License** 完全开源。

## 治理与审阅流程（主管负责制）

本仓库实行 **主管负责制（Maintainer-in-Chief）**，保障代码安全与质量：

- **唯一主管**：`@mengyuruxing`。主管拥有 `main` 分支最终合并权限，并对所有进入主分支的改动负责。
- **贡献方式（任何人都可以参与，但不能直接改主分支）**：
  1. Fork 本仓库（或由协作者在权限范围内新建分支，命名建议 `feat/…`、`fix/…`、`docs/…`）；
  2. 在分支提交改动，按模板填写 `.github/pull_request_template.md`；
  3. 向 `main` 发起 Pull Request。
- **两段必审流程（缺一不可）**：
  1. **AI 初审**：提交者本人或其 AI 助手先按 `HANDOFF.md` 的安全红线与审查清单检查 diff、测试结果与隐私边界，把结论贴到 PR 的「AI 初审记录」；维护者的 AI 助手也会独立复核一次（架构一致性、安全红线、测试是否通过、有无未证实宣称）。
  2. **主管本人批准**：所有 PR 必须经 `@mengyuruxing` 审阅并批准（`CODEOWNERS` 全仓库指向主管）。`main` 已开启分支保护：禁止直接推送、禁止强推、禁止删除；要求 PR、至少 1 个批准（代码所有者审阅）、新提交后旧批准自动失效、所有讨论须解决后才能合并。
- **主分支维护**：主管本人做重要改动也遵循「先跑三套测试 → 改动留痕 → AI 复核」，稳妥后再合并；协作者与其他 AI Agent 无论权限如何，均不得绕过 PR 审阅直接推送或合并 `main`。
- **合并前最低门槛**：三套测试（`npm test` / `npm run test:integration` / `npm run test:extension`）通过或说明客观无法运行原因 + AI 初审记录 + 主管批准 + 安全红线确认。

## 开发环境

- Windows 10/11
- Node.js >= 22（推荐 Node 24，使用内置 `node:sqlite` 与全局 `WebSocket`）
- 无需安装任何第三方 npm 运行时依赖

## 常用命令

```bash
npm start                # 启动本地开发服务（数据写入项目根 data/，该目录已 gitignore）
npm test                 # 单元测试（可在无 GUI 的 CI 环境运行）
npm run test:integration # 真实环境集成测试（需要本机有 Edge 且允许短暂拉起测试浏览器）
npm run deploy           # 部署到 D:\apps\登录态网关\ 并创建桌面快捷方式
```

## 代码与提交规范

1. **绝不提交任何用户数据**：`data/`、`output/`、`vault.dpapi`、`*.log` 必须保持在 `.gitignore` 中。
2. **安全红线不可退让**：
   - 任何 HTTP 响应不得返回 Cookie 明文值或 DPAPI 密钥。
   - 服务端只监听 `127.0.0.1`，所有非健康检查 API 必须校验 `X-Hub-Token` 与 `Origin`。
   - 处理第三方浏览器原配置时，必须遵循“原路径启动 / 只读副本 / 操作前文件备份 / `finally` 恢复策略”原则。禁止对用户的真实浏览器配置目录使用 Junction/别名改变 `--user-data-dir` 字符串路径（会触发 Chromium App-Bound 加密清库）。
3. **PowerShell 编码注意**：Windows PowerShell 5.1 会把无 BOM 的 `.ps1` 当 ANSI 读取。项目内：
   - 所有 `.ps1` 保持纯 ASCII，或
   - 包含非 ASCII 字符的 `.ps1` 必须以 UTF-8 with BOM 保存。
4. 修改了行为或功能时，同步更新 `README.md` 和 `docs/` 下对应文档。

## 新增一个 AI 适配器

大多数 Electron AI 不需要改代码即可被自动扫描识别。只有当某家 AI 的内置浏览器分区结构特殊时，才需要在 `src/server/lib/discovery.js` 的 `APP_NAME_MAP` 与适配器中增加描述，并在 `docs/` 记录其分区名称与验证结果。

## 官方浏览器插件（`extension/`）开发规范

- 使用纯原生 JavaScript（Manifest V3），无构建步骤、无第三方框架，保证商店审核可读且完全开源。
- 读取 Cookie 只使用 `chrome.cookies` 官方 API；**禁止使用 `chrome.debugger`**（避免黄色调试横幅与高危权限），禁止注入 `content_scripts` 或混淆代码。
- 扩展 CSP `connect-src` 必须保持仅允许 `127.0.0.1` / `localhost`；`background.js` 中的请求地址必须经过 `LHShared.normalizeBridgeUrl` 校验回环地址。
- 修改插件后请运行 `npm run test:extension`，该测试会在隔离的临时 Edge 中真实加载插件、操作 popup 配对与同步，验证 Cookie 正确进入 DPAPI 保险库且公共 API 无泄漏。
