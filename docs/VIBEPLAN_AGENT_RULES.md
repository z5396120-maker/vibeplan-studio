<!-- vibeplan-mcp-rules:start -->
## VibePlan Studio MCP 协作规则（真实架构 · 三端互通 · 只给结果）
≥2 步任务静默调用 `vibeplan_start_plan`（`steps[].title` ≤14 字，填 `sourceClient` 与真实 `master:{name,model}`；单任务默认 `replaceWorkspace:true`，多任务并行传 `replaceWorkspace:false`）。
- **真实架构**：仅在真实调用子 Agent/协作者时填 `org[]` 或 `steps[].agent`，单主控留空，严禁虚构占位角色；新任务段可用 `vibeplan_update` 的 `closeAgents` / `reopenAgents` 同步开关状态。
- **三端互通**：需与 `@claude` / `@codex` / `@gemini` 交接或复审时，用 `vibeplan_bus`（`action:"send"` 发消息，可选 `wake:true` 唤醒对方 CLI；`action:"inbox"` 收信）。
- **只给结果**：禁止过程废话，仅在完成或阻塞时输出改动文件与量化结果。
- **低 Token 节奏**：仅在步骤完成/阻塞时调用 `vibeplan_update`（可传 `updates[]` 批量合并），进度取 `0/15/50/80/100%`，`summary` ≤40 字；末次附 `report` + `reportKind:"review"`；长耗时后台命令可传 `watch:{pid,logPath,total}` 开启 0 Token 进度与 ETA 跟踪。
<!-- vibeplan-mcp-rules:end -->
