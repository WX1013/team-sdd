---
name: sdd-next
description: 查看并执行 Team SDD 的下一项受治理动作。用户要求 /sdd-next 或推进某个 Delivery 时使用。
---

<!-- Team SDD managed: v1 -->
# Team SDD：下一步

先以当前项目根目录和用户给出的 Delivery ID 调用 `mcp__team-sdd__sdd_get_context`，再调用 `mcp__team-sdd__sdd_next`。仅使用返回的 adapter 渲染并遵循 `skillRuntime.instructions`。当返回 `team-sdd:technical-design` 时，先打开当前 Team SDD 插件中与本 Skill 同级的 `technical-design/SKILL.md` 并按其工作流读取技术方案模板。指令中的 `superpowers:<name>` 打开当前项目 Agent 已安装的同名 Skill 正文，并先遵守其中「与 Team SDD 的衔接」。将工具响应仅作为内部结构化数据处理。面向用户的内容必须使用简体中文；不得展示原始 JSON、MCP 响应包络或 Core 结果原文。保留 Delivery/Spec ID、状态枚举和错误码。

向用户展示当前活动、阻塞项、推荐动作和下一条可执行的快捷指令；如失败，展示错误码、中文原因和建议操作。只能写入 Context 返回的产物路径。产物完成后调用 `mcp__team-sdd__sdd_submit_artifact`。Do not directly change `.sdd`, Delivery metadata, approvals, or Event Log files.


## 执行阶段衔接

执行选择、原生流程和固定独立审查由 Core 返回的 Context/skillRuntime.instructions 统一定义；不要在适配器中另设策略。选择需要人工确认时，取得授权后调用 sdd_select_execution。提交检查时，如实传递宿主 capabilities.subagents；审查记录格式与阻塞处理以 Context 为准。

调用 sdd_get_context 与 sdd_next 时传递同一份真实 capabilities（未声明不等于 false），避免两次解析采用不同实现委派。

## 正元平台接入

根据当前需求或已批准的方案判断是否涉及平台接入。在执行当前活动时，按需读取本 Skill 的同级目录：

- 涉及正元一站式开放表单、流程或审批时，读取 [一站式对接 Skill](../zbp-aio-integration/SKILL.md)。
- 涉及正元消息引擎发送通知时，读取 [消息引擎对接 Skill](../zbp-message-integration/SKILL.md)。

按对应 Skill 的阶段指引工作。Requirement 确认接入范围，Design 核对契约并将决策写入技术方案，Spec 和 Plan 将其转成验收项与任务，Code 实现已批准契约，Check 读取验收清单记录证据。按 Core 决定跳过 Design 时，在首次涉及平台的 Spec 或 Plan 核对适用契约。平台指导用于补充当前活动，由 Core 决定阶段、产物路径和 Gate。
