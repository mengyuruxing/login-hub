# 贡献指南（Contributing）

欢迎为 Login Hub（登录态网关）做贡献！本项目采用 **MIT License** 完全开源。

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
