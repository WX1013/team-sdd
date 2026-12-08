---
description: 在用户明确授权后批准 Team SDD 工件。
argument-hint: <delivery-id> <artifact> [approved-by] [--submit]
allowed-tools: Read, Bash(npx sdd *), mcp__team-sdd__sdd_get_context, mcp__team-sdd__sdd_inspect, mcp__team-sdd__sdd_submit_artifact
disable-model-invocation: true
---

<!-- Team SDD managed: v1 -->
# Team SDD：审批

只有用户在本次对话中明确表达对指定工件的批准意图后，才可发起审批确认。

先读取 `.agents/skills/team-sdd/SKILL.md` 的「审批与提交」。MCP 可用时，为 `$1`调用 `mcp__team-sdd__sdd_get_context`，核对 Delivery 和工件。从 `$2` 读取工件。用户通过 `$3` 提供姓名时，仅将它用作建议值。`--submit` 是推进选项。需要新审批时，调用 `mcp__team-sdd__sdd_approve`，提示「请在弹出的确认框中核对 hash 并确认」。以确认记录中的实际姓名汇报，Agent 不得编造审批人。结果为 `host-permission` 时，说明本次采用较弱的宿主权限确认。用户拒绝或取消时如实汇报，无需重试。收到 `APPROVAL_CONFIRMATION_TIMEOUT` 时，告知用户核对当前版本后重新发起。

若 MCP 不可用，或返回 `APPROVAL_CONFIRMATION_UNAVAILABLE`，请用户本人在交互终端运行 `npx sdd approve <Delivery ID> <artifact>`。Agent 不得代加 `--yes`。

带 `--submit` 或明确要求推进时，审批后按共享流程确认前置条件，再调用 `mcp__team-sdd__sdd_submit_artifact` 或对应 CLI 命令。只要求审批时，完成审批即可。

向用户展示“审批结果”、工件、审批人、实际状态，以及提交结果或阻塞（如适用）。面向用户的内容必须使用简体中文；不得展示原始 JSON、MCP 响应包络或 Core 结果原文。保留 Delivery/Spec ID、状态枚举和错误码。Do not directly change `.sdd`, Delivery metadata, approvals, or Event Log files.
