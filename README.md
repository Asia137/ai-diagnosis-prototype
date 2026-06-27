# 企业AI诊断智能体界面原型

这是一个纯静态网页原型项目，包含 3 个页面：

- `index.html`：首页
- `diagnosis-form.html`：信息填写页
- `diagnosis-report.html`：诊断结果页

## 本地预览

直接双击 `index.html` 可以预览。

如果希望用本地服务预览，可在本目录运行：

```bash
npx serve .
```

## 本地真实诊断（Codex 集成）

上面的静态预览只是界面原型，报告页是写死的示例数据。若要让"用户填表 → 点击 → 本机后端调用 `codex exec` 做真实 AI 诊断 → 真实结果渲染到报告页"跑通，请使用本机后端 `server.js`。

### 环境前置

- 已安装 [Node.js](https://nodejs.org/)（仅用 Node 内置模块，**零外部依赖**，无需 `npm install`）。
- 已安装 OpenAI **Codex CLI**（命令行可执行 `codex`），并准备好 API Key。
- Windows 与 Linux 均可运行。

### 1. 配置 .env

复制示例文件并填写密钥：

```bash
cp .env.example .env
```

`.env` 中各项说明：

- `CODEX_API_KEY`：Codex / OpenAI 接口密钥（留空则后端兜底读取 `OPENAI_API_KEY`）。
- `PORT`：后端端口，默认 `8799`（仅监听 `127.0.0.1`）。注意 `8787` 在部分 Windows 机器上属保留端口段（`netsh excludedportrange`），会报 `EACCES`，故默认改用 `8799`。
- `CODEX_BIN`：codex 可执行名，默认 `codex`（测试时可替换为 mock 脚本）。

> `.env`、`.runs/`、`node_modules/` 已加入 `.gitignore`，密钥不会进入 git，也不会回传前端。

### 2. 启动后端

```bash
node server.js
# 或
npm run server
```

后端同时提供静态页面与 `/api/*` 接口（前后端同源，无需跨域）。

### 3. 访问

浏览器打开 <http://127.0.0.1:8799>，进入"信息填写页"填表并提交：

- 前端会订阅 SSE 实时展示"分析中"进度，诊断完成后自动跳转到报告页渲染真实结果。
- 可访问 `GET /api/health` 自检 codex 是否可用、当前模型与联网检索模式。

### 4. Codex 控制台（配置页）

打开 `codex-console.html` 可在线管理：

- **Skills**：读写 `.codex/skills/<name>/SKILL.md`（含 `name` / `description` frontmatter），仓库已内置示例 `ai-diagnosis-consultant`。
- **运行配置**：读写 `.codex/config.toml`，可切换 `web_search`（`live` / `cached` / `disabled`）、设置 `model` / `sandbox`，以及增删 `[mcp_servers.<name>]`。

## 部署方式

### Vercel

1. 把本文件夹上传到 GitHub 仓库。
2. 在 Vercel 中导入该仓库。
3. Framework Preset 选择 `Other`。
4. Build Command 留空。
5. Output Directory 留空或填写 `.`。
6. 部署完成后访问 Vercel 生成的公网地址。

### Netlify

1. 把本文件夹上传到 GitHub 仓库。
2. 在 Netlify 中选择 `Add new site`。
3. Build command 留空。
4. Publish directory 填写 `.`。
5. 部署完成后访问 Netlify 生成的公网地址。

### GitHub Pages

1. 把本文件夹内容提交到 GitHub 仓库。
2. 打开仓库 Settings。
3. 进入 Pages。
4. Source 选择当前分支，目录选择 root。
5. 保存后等待 GitHub 生成访问地址。
