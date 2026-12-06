# VibePlan Studio 1.0

**VibePlan Studio** 是一个面向多 AI Agent 协作开发的 **暗夜毛玻璃（Midnight Dark-Glass）工程指挥台**，集成了常驻侧边悬浮小窗、团队组织架构图与版本化路线图谱。

## 核心特性

- **极简侧边悬浮书签（SideDock Widget）**：低占用贴边展示主控 Agent 对话入口、部门与从属进度树、以及多模型配额与近期 Token 用量。
- **团队组织架构图（Org Chart）**：可视化呈现 Master 主控、部门分组、汇报关系与跨部门通讯通道（单向/双向约束）。
- **版本化路线图谱（Roadmap Graph）**：按 Epic 与 Track 追踪开发计划与子任务状态，支持分支 Fork/作废/恢复与一键导出 Markdown。
- **实时外部 Agent 进度上报**：提供内置 CLI 与 REST API，外部编码 Agent（如 Claude Code、Gemini CLI、Codex 等）可实时回传任务状态与 Token 消耗。

## 快速开始

### 1. 安装依赖、构建并启动服务

```bash
npm install
npm run build
npm start
```

服务默认运行在 `http://127.0.0.1:3456/`。

### 2. 编译为原生 macOS 桌面应用（`VibePlan Studio.app`）

```bash
npm run build:app
open "dist-app/VibePlan Studio.app"
```

构建为原生 Swift (`AppKit` + `WKWebView` + `NSStatusItem`) 透明贴边置顶悬浮窗与独立工作台，支持空白区域鼠标穿透与菜单栏快捷切换；若仅需用浏览器 `--app` 模式打开，也可运行 `npm run desktop`。

## 外部 AI Agent 实时进度上报

VibePlan Studio 提供轻量 CLI (`bin/vibeplan-cli.mjs`) 与 HTTP API，方便任意外部 Agent 实时同步执行进度：

### 使用 CLI 上报

```bash
# 上报任务进度与输出摘要
node bin/vibeplan-cli.mjs report-task <taskId> --status running --progress 50 --summary "正在实现核心模块"

# 上报完成与 Token 消耗
node bin/vibeplan-cli.mjs report-task <taskId> --status done --progress 100 --summary "已完成并验证通过" --tokens 16000
```

### HTTP API 接口

- `POST /api/workspace/init` — 初始化或重置当前工程的组织架构、Track 与 Task 列表
- `POST /api/tasks/:id/progress` — 上报指定子任务的 `status`、`progress`、`outputSummary` 与 `tokens`
- `POST /api/master/report` — 以主控 Agent 身份发送全局播报或决策请求
- `POST /api/plans/quick-start` — 一键发布包含多步骤的工程计划并生成 Track / Task
- `POST /api/tracks/:id/tasks` — 动态向指定条线追加子任务
- `GET /api/export?format=md` — 导出当前工程路线图为 Markdown 文档（也可在顶栏点击 **导出 MD** 一键下载）

## 接入 Claude Code 与 Codex App（MCP）

一行命令即可将 `vibeplan` 标准 stdio MCP 服务自动注册到本机 **Claude Code** 与 **Codex App**（`~/.codex/config.toml`）：

```bash
npm run install:mcp
```

注册后无需手动启动后端——任意工具首次调用 `vibeplan_*` MCP 工具时会自动唤醒本地 `127.0.0.1:3456` 服务。内置 8 个 MCP 工具：

- `vibeplan_start_plan`：在开发前一键将拆解计划同步到看板
- `vibeplan_update_task`：实时上报步骤状态、百分比、产出摘要与 Token 消耗
- `vibeplan_add_task`：执行过程中动态追加后续子任务
- `vibeplan_fork_plan`：变更方案时分叉新版本条线并作废旧方案
- `vibeplan_master_report`：发送主控阶段汇报或请求人工拍板
- `vibeplan_check_human_response`：读取或轮询等待你在网页端的回复/验收结果
- `vibeplan_get_state` / `vibeplan_export_markdown`：读取当前看板状态或导出 Markdown

> 在 Claude Code 或 Codex App 中只需提示一句：**“先用 vibeplan MCP 把计划同步到看板，并在每一步推进时实时更新进度”** 即可在桌面端实时可视化追踪。

## 运行测试

```bash
npm test
```

使用 Node 原生测试运行器执行 `tests/e2e-verify.mjs` 端到端校验。

全局量化进度与静默结果规范见 [docs/VIBEPLAN_AGENT_RULES.md](docs/VIBEPLAN_AGENT_RULES.md)。

## License

[MIT](LICENSE)
