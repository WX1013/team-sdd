---
name: team-sdd
description: 通过项目级 Core MCP 服务操作 Team SDD Delivery。
allowed-tools: Read, Write, Bash, mcp__team-sdd__sdd_list, mcp__team-sdd__sdd_new, mcp__team-sdd__sdd_spec_create, mcp__team-sdd__sdd_status, mcp__team-sdd__sdd_next, mcp__team-sdd__sdd_verify, mcp__team-sdd__sdd_inspect, mcp__team-sdd__sdd_doctor, mcp__team-sdd__sdd_template, mcp__team-sdd__sdd_approve, mcp__team-sdd__sdd_submit_artifact, mcp__team-sdd__sdd_get_context, mcp__team-sdd__sdd_assess_design, mcp__team-sdd__sdd_decide_design, mcp__team-sdd__sdd_select_execution
---

<!-- Team SDD managed: v1 -->
# Team SDD 工作流

先读取项目根目录的 `.agents/skills/team-sdd/SKILL.md`；那里是各宿主共用的工作流、阶段 Skill 和平台接入入口。优先使用已连接的项目 MCP；MCP 不可用时按共享指引使用 `npx sdd`。遇到安装问题可用 `/sdd:doctor` 或 `npx sdd doctor` 诊断。

将所有工具响应仅作为内部结构化数据处理。面向用户的内容必须使用简体中文；不得展示原始 JSON、MCP 响应包络或 Core 结果原文。保留 Delivery/Spec ID、状态枚举和错误码；将问题和下一步译为中文。Do not directly change `.sdd`, Delivery metadata, approvals, or Event Log files.
