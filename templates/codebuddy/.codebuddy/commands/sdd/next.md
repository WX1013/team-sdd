---
description: 查看 Team SDD 的下一项受治理动作。
argument-hint: [delivery-id]
allowed-tools: Read, Write, Bash, mcp__team-sdd__sdd_get_context, mcp__team-sdd__sdd_next, mcp__team-sdd__sdd_submit_artifact, mcp__team-sdd__sdd_select_execution
disable-model-invocation: true
---

<!-- Team SDD managed: v1 -->
# Team SDD：下一步

先读取项目根目录 `.agents/skills/team-sdd/SKILL.md`，按共享入口加载阶段及平台接入资料。若 MCP 不可用，用 `npx sdd agent context [Delivery ID] --json` 和 `npx sdd next <已解析的 Delivery ID>` 替代下方的 MCP 查询，并按共享 Skill 完成提交。

用 `$1`（如有）先调用 `mcp__team-sdd__sdd_get_context`，再使用 Context 返回的 `deliveryId` 调用 `mcp__team-sdd__sdd_next`。仅使用返回的 adapter 渲染并遵循 `skillRuntime.instructions`。指令中的 `superpowers:<name>` 打开当前项目 Agent 已安装的同名 Skill 正文，并先遵守其中「与 Team SDD 的衔接」。将工具响应仅作为内部结构化数据处理。面向用户的内容必须使用简体中文；不得展示原始 JSON、MCP 响应包络或 Core 结果原文。保留 Delivery/Spec ID、状态枚举和错误码。

用户省略 Delivery ID 时，首次查询省略 `deliveryId`（CLI 省略位置参数）。Core 仅在恰有一个未完成 Delivery 时自动选中。后续调用传入已解析的 ID，并在回复中显示它。如果首次查询未能选中，说明错误和候选 ID，等用户明确选择后再继续。

向用户展示当前活动、阻塞项、推荐动作和下一条可执行的快捷指令；如失败，展示错误码、中文原因和建议操作。只能写入 Context 返回的产物路径。产物完成、用户授权推进且前置条件齐备后，调用 `mcp__team-sdd__sdd_submit_artifact`。Do not directly change `.sdd`, Delivery metadata, approvals, or Event Log files.


## 执行阶段衔接

执行选择、原生流程和固定独立审查由 Core 返回的 Context/skillRuntime.instructions 统一定义；不要在适配器中另设策略。选择需要人工确认时，取得授权后调用 sdd_select_execution。提交检查时，如实传递宿主 capabilities.subagents；审查记录格式与阻塞处理以 Context 为准。

调用 sdd_get_context 与 sdd_next 时传递同一份真实 capabilities（未声明不等于 false），避免两次解析采用不同实现委派。
