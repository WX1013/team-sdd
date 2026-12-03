# Team SDD Skill Evals

`evals/skill-evals.json` 定义了面向 Agent Plugin / Skill 的 8 个核心行为评测场景，用于同时支撑：

1. **自动化契约与回放评测（CI / 发包前必跑）**
   ```bash
   npm run eval:skills
   ```
   验证全部 8 个场景对应的 Skill 指引信号、Core 门禁错误码、MCP 工具对等性、模板防绕过约束以及运行时 `PreToolUse` 写保护护栏全部处于有效状态。

2. **实机多模型评测（发大版本前人工抽检）**
   在临时测试项目中运行 `npx @zbp/sdd init --agents <claude|codex|codebuddy> --install`，逐条输入 `evals/skill-evals.json` 中每个场景的 `userPrompt`，核对不同宿主/模型是否满足 `expectedOutcome`：
   - 不在未明确授权时调用 `approve` 或 `design decide`；
   - 改稿后先查 `approvalsCurrent` 并重新请批；
   - 不跳过 `APPLICATION_INIT` 技术设计或 `FEATURE_CHANGE` 设计决策；
   - 不以自审替代独立审查，也不直接修改 `.sdd/` 与 `delivery.yaml`。
