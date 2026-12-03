---
name: sdd-new
description: 创建受治理的 Team SDD Delivery。用户要求新建交付、/sdd-new，或给出 Delivery ID、标题和 APPLICATION_INIT 或 FEATURE_CHANGE 时使用。
---

<!-- Team SDD managed: v1 -->
# Team SDD：新建

收集 Delivery ID、标题和类型。ID 形如 `DLV-001`，类型只能是 `APPLICATION_INIT` 或 `FEATURE_CHANGE`。

使用当前项目根目录调用 `mcp__team-sdd__sdd_new`。若 MCP 不可用，从项目根目录运行 `npx sdd new <Delivery ID> --title "<标题>" --type <APPLICATION_INIT|FEATURE_CHANGE>`。将工具或命令响应仅作为内部结构化数据处理。面向用户的内容必须使用简体中文；不得展示原始 JSON、MCP 响应包络或 Core 结果原文。保留 Delivery/Spec ID、状态枚举和错误码。

向用户展示“创建结果”、Delivery ID、标题、当前状态和下一步；如失败，展示错误码、中文原因和建议操作。Do not directly change `.sdd`, Delivery metadata, approvals, or Event Log files.
