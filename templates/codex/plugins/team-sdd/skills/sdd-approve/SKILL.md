---
name: sdd-approve
description: 在用户明确授权后批准 Team SDD 工件。用户要求 /sdd-approve，并给出 Delivery、requirement/design/spec 和审批人时使用。
---

<!-- Team SDD managed: v1 -->
# Team SDD：审批

只有用户在本次对话中明确授权并给出审批人和工件时，才可调用 `sdd_approve` 或 `npx sdd approve`。

先读取 `.agents/skills/team-sdd/SKILL.md` 的「审批与提交」。MCP 可用时，以项目根目录调用 `mcp__team-sdd__sdd_get_context`。若 MCP 不可用，先运行 `npx sdd agent context <Delivery ID> --json`，后续按共享流程运行 `npx sdd`。用用户给出的 Delivery、工件（`requirement`、`design` 或 `spec`）和审批人按共享流程核对或记录审批（`mcp__team-sdd__sdd_approve`）。只询问缺少或有歧义的信息。

带 `--submit` 或明确要求推进时，审批后按共享流程确认前置条件，再调用 `mcp__team-sdd__sdd_submit_artifact` 或对应 CLI 命令。只要求审批时，完成审批即可。

向用户展示“审批结果”、工件、审批人、实际状态，以及提交结果或阻塞（如适用）。面向用户的内容必须使用简体中文；不得展示原始 JSON、MCP 响应包络或 Core 结果原文。保留 Delivery/Spec ID、状态枚举和错误码。Do not directly change `.sdd`, Delivery metadata, approvals, or Event Log files.
