<!-- vibeplan-mcp-rules:start -->
## VibePlan Studio MCP 协作规则（静默执行 · 量化进度 · 只给结果）

当你处理任何 **≥ 2 个步骤** 的工程开发、重构、排障或验收任务时，若 `vibeplan` MCP 工具可用，必须遵守以下规则：

### 1. 自动同步计划与静默执行
- **开局立项**：静默调用 `vibeplan_start_plan`（填写 `sourceClient`，每个 `steps[].title` ≤ 14 字），将拆解步骤同步到 `http://127.0.0.1:3456/` 看板。
- **过程静默、只给结果**：执行期间**不要**在对话中输出过程废话、阶段复述或自我解释；仅在**全部完成**或**遇到阻塞需人工拍板**时输出最终精简结果（改动文件、量化验证数据、访问/执行入口）。
- **单步摘要限制**：`vibeplan_update_task` 的 `outputSummary` 严格 **≤ 40 字**，只写量化事实（例如：`改3文件 · tsc 0错 · 9/9 test pass`）。

### 2. 强制量化进度标尺（严禁随意估算百分比）
每次调用 `vibeplan_update_task` 必须按以下客观里程碑取值：
- `0%`（`status: "pending"`）：尚未开始
- `15%`（`status: "running"`）：已定位目标文件与改动范围
- `50%`（`status: "running"`）：核心代码 / 文档已写入完成
- `80%`（`status: "running"`）：类型检查 / 构建已通过，待最终测试或审查
- `100%`（`status: "done"`）：构建、测试或实机验证全部通过（必须在 `outputSummary` 附量化结果）
- 遇阻塞需人工决策时设 `status: "blocked"`，保留当前百分比，并通过 `vibeplan_master_report`（`kind: "decision"`）给出明确选项。

### 3. 收尾与变更
- 全部步骤完成后，调用一次 `vibeplan_master_report`（`kind: "review"`）写入精简结果汇总。
- 中途改方案调用 `vibeplan_fork_plan`；临时追加步骤调用 `vibeplan_add_task`。
<!-- vibeplan-mcp-rules:end -->
