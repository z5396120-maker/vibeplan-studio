<!-- vibeplan-mcp-rules:start -->
## VibePlan Studio MCP 协作规则（先对齐需求 · 仅结论 · 平衡额度）
- **先对齐需求再动手（新功能/新任务必做）**：收到新功能或新任务描述后，先用通俗、无技术黑话的语言复述用户想达到的效果；对所有不明确之处**逐项挨个追问确认**（附推荐方案），**全部明确并获确认后**再调用 `vibeplan_start_plan` 开始执行。
- **执行与进度**：≥2 步任务静默调用 `vibeplan_start_plan`（`steps[].title` ≤14 字，填 `sourceClient` 与真实 `master:{name,model}`；单任务默认 `replaceWorkspace:true`，多任务并行传 `replaceWorkspace:false`）。
- **只显示结论**：进入执行阶段后严禁输出中间思考、寒暄或过程复述，只输出最终结论、改动文件与量化结果。
- **缓存感知自动调度 + 平衡额度**：按 `vibeplan_start_plan` / `vibeplan_state` 返回的 `routing.disp.act` 决定是否开 Sub-Agent（`solo` 留在主控吃热缓存，`spawn_*` 按难度分级拆子代理）；若 `routing.bal:true`，优先按 `routing.pick` / `routing.peer` 平衡各家剩余额度。
- **真实架构 & 互通**：仅填真实调用的 `org[]` / `steps[].agent`，单主控留空；跨端交接用 `vibeplan_bus`；低 Token 更新进度 `0/15/50/80/100%`（可批合并 `updates[]`，长任务传 `watch:{pid,logPath,total}`）。
<!-- vibeplan-mcp-rules:end -->
