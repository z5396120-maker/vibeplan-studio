# VibePlan Studio 1.0

**VibePlan Studio** 是一个面向多 AI Agent 协作开发的 **暗夜毛玻璃（Midnight Dark-Glass）工程指挥台**。将 Claude Code、Codex App、Gemini CLI 以及本地 Ollama / 自研 Agent 的真实计划、进度树、供应商实测额度与三方通信总线收拢在极简贴边悬浮窗中。

<p align="center">
  <img src="docs/screenshots/sidebar-preview.png" alt="VibePlan Studio Floating Sidebar" width="380" />
</p>

## 核心特性

- **多主控并行贴边悬浮窗**：收起态按主控 Agent 显示标签；点开自动下拉当前计划与步骤；多个主控并行时顶部一键切换各自的任务与 Sub-Agent。
- **工作中动态呼吸闪烁**：正在执行的任务、主控与 Sub-Agent 呈现呼吸光晕与脉动指示点；新任务段未调用或已关闭的 Sub-Agent 自动折叠隐藏。
- **真实主控驱动架构**：完全由主控 Agent 的实际调用动态生成组织与分工，无占位假角色；支持单主控直属执行与 Sub-Agent 生命周期管理。
- **供应商实测额度（零虚构）**：直接读取本地会话日志——OpenAI Codex 展示官方 `rate_limits` 实返剩余百分比，Anthropic / Gemini 本地会话展示实测 5h/1h Token 用量，内置 API 请求自动解析 `anthropic-ratelimit-*` / `x-ratelimit-*` 响应头。
- **跨端通信总线（`vibeplan_bus`）**：支持 Claude、Codex、Gemini 与任意本地 Agent 定向发信、收件箱轮询、全员广播及可选 CLI / HTTP 自动唤醒。
- **原生 macOS 透明悬浮窗**：基于 Swift（`AppKit` + `WKWebView` + `NSStatusItem`）构建，零 Electron，支持空白区鼠标穿透与丝滑侧滑过渡。

---

## 快速开始

### 1. 安装依赖、构建并启动服务

```bash
git clone https://github.com/z5396120-maker/vibeplan-studio.git
cd vibeplan-studio
npm install
npm run build
npm start
```

服务默认运行在 `http://127.0.0.1:3456/`。

### 2. 编译为原生 macOS 桌面应用（可选）

```bash
npm run build:app
open "dist-app/VibePlan Studio.app"
```

---

## 多端 Agent 配置指南

### 方式一：Claude Code / Codex App / Gemini (Antigravity) 一键接入

```bash
npm run install:mcp
```

脚本会自动检测本机已安装的客户端，安全合并注册 `vibeplan` 标准 stdio MCP（不覆盖原有配置），并同步极简量化规则（[docs/VIBEPLAN_AGENT_RULES.md](docs/VIBEPLAN_AGENT_RULES.md)）：
- **Claude Code**：注册至 `~/.claude.json`（用户级全局可用）并同步 `~/.claude/CLAUDE.md`
- **Codex App**：注册至 `~/.codex/config.toml` 并同步 `~/.codex/AGENTS.md`
- **Gemini / Antigravity**：合并注册至 `~/.gemini/config/mcp_config.json`

### 方式二：Cursor / Windsurf / Cline / Continue 等 MCP 客户端

在客户端的 MCP 配置中添加一段标准 stdio 配置（替换为你的实际克隆目录）：

```json
{
  "mcpServers": {
    "vibeplan": {
      "command": "node",
      "args": ["/path/to/vibeplan-studio/bin/vibeplan-mcp.mjs"]
    }
  }
}
```

### 方式三：本地模型与自研 Agent 接入（Ollama / LM Studio / vLLM / Aider / Python）

1. **接入 `vibeplan_bus` 并支持 `wake: true` 自动唤醒**：
   复制模板 [docs/peers.example.json](docs/peers.example.json) 为 `data/peers.json`，按需填写你的本地模型端点或 CLI 命令：
   - `"type": "ollama"` 或 `"openai"`：填写 `baseUrl`（如 `http://127.0.0.1:11434/v1`）与 `model`（密钥支持 `${ENV_VAR}` 环境变量引用）
   - `"type": "cli"`：填写 `command` 与 `args`（使用 `{{prompt}}` 占位符）
   - 也可通过 `POST /api/bus/peers` 动态写入自定义节点。

2. **HTTP REST API / CLI 直连（无需 MCP）**：
   - 同步计划：`POST /api/plans/quick-start`
   - 上报进度：`POST /api/tasks/:id/progress` 或 `node bin/vibeplan-cli.mjs report-task <taskId> --status done --progress 100 --summary "完成"`
   - 跨端发信/收信：`POST /api/bus/send`、`POST /api/bus/inbox`、`GET /api/bus/messages`
   - 导出 Markdown：`GET /api/export?format=md`

---

## 精简 5 工具 MCP 清单

为降低 Agent 上下文 Token 占用，MCP 接口已整合为 5 个低开销工具：

- `vibeplan_start_plan`：立项并同步真实主控、动态 Sub-Agent 与有序步骤
- `vibeplan_update`：支持单步或 `updates[]` 批量更新进度（`0/15/50/80/100`）、动态追加任务、汇报与开关 Sub-Agent（`closeAgents` / `reopenAgents`）
- `vibeplan_fork_plan`：变更方案时分叉新版本条线
- `vibeplan_state`：获取精简状态、轮询人工回复或导出 Markdown
- `vibeplan_bus`：跨端消息总线（`send` / `inbox` / `list`，支持 `wake: true` 唤醒目标 CLI 或本地模型）

---

## 运行测试

```bash
npm test
```

使用 Node 原生测试运行器执行隔离端到端测试（[tests/e2e-verify.mjs](tests/e2e-verify.mjs)），不会影响本机真实数据或外部会话。

## License

[MIT](LICENSE)
