---
description: 创建受治理的 Team SDD Delivery。
argument-hint: [delivery-id] <title> <APPLICATION_INIT|FEATURE_CHANGE>
allowed-tools: mcp__team-sdd__sdd_new, Bash(npx sdd *)
disable-model-invocation: true
---

<!-- Team SDD managed: v1 -->
# Team SDD：新建

收集标题和类型（`APPLICATION_INIT` 或 `FEATURE_CHANGE`）。三项参数时按 Delivery ID、标题、类型解析。两项参数时按标题、类型解析。以当前项目根目录调用 `mcp__team-sdd__sdd_new`，用户没有指定 ID 时省略 `id`，使用 Core 返回的 `deliveryId`。若 MCP 不可用，从项目根目录运行 `npx sdd new [Delivery ID] --title "<标题>" --type <APPLICATION_INIT|FEATURE_CHANGE>`，省略 ID 时去掉对应位置参数。将工具或命令响应仅作为内部结构化数据处理。面向用户的内容必须使用简体中文；不得展示原始 JSON、MCP 响应包络或 Core 结果原文。保留 Delivery/Spec ID、状态枚举和错误码。

向用户展示“创建结果”、Delivery ID、标题、当前状态和下一步；如创建失败，展示错误码、中文原因和建议操作。Do not directly change `.sdd`, Delivery metadata, approvals, or Event Log files.
