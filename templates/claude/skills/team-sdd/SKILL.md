---
name: team-sdd
description: 通过项目级 Core MCP 服务操作 Team SDD Delivery。
---

<!-- Team SDD managed: v1 -->
# Team SDD 工作流

先读取项目根目录的 `.agents/skills/team-sdd/SKILL.md`；那里是各宿主共用的工作流、阶段 Skill 和平台接入入口。优先使用已连接的项目 MCP；MCP 不可用时按共享指引使用 `npx sdd`。

将所有工具响应仅作为内部结构化数据处理。面向用户的内容必须使用简体中文；不得展示原始 JSON、MCP 响应包络或 Core 结果原文。保留 Delivery/Spec ID、状态枚举和错误码；将问题和下一步译为中文。Do not directly change `.sdd`, Delivery metadata, approvals, or Event Log files.
