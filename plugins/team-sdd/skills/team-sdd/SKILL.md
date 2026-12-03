---
name: team-sdd
description: 使用 Team SDD 创建、继续或检查受治理的 Delivery。用户说“按 Team SDD 开始交付”“继续 DLV-…”，或需要查看审批、阻塞、产物和下一步时使用。支持仅有终端和文件访问的 Agent，也可通过已配置的 MCP 操作。
---

# Team SDD 工作流

Core 是状态、审批和门禁的唯一权威；Skill 负责解释下一步、编写产物和执行验证。更换 Agent 时继续使用同一项目、同一 Delivery ID，不重复建单、审批或选择执行方式。

## 开始或继续

1. 通用入口是在项目根目录使用 `npx sdd`。查看已有交付列表可用 `npx sdd list`（或 MCP `sdd_list`）。创建前核对 Delivery ID、标题和类型，再运行 `npx sdd new <Delivery ID> --title "<标题>" --type <APPLICATION_INIT|FEATURE_CHANGE>`。已有 ID 时先读状态，不再创建。
2. 用 `npx sdd agent context <Delivery ID> --json` 获取当前阶段、规范产物路径、模板、执行指引和阻塞项；也可用 `npx sdd status <Delivery ID>` 或 `npx sdd next <Delivery ID>` 检查状态。只有确认宿主支持时才加 `--subagents`；明确不支持时用 `--no-subagents`。不确定就不传。
3. 如果已配置并可调用 Team SDD MCP，可以改用 `sdd_list`、`sdd_new`、`sdd_spec_create`、`sdd_get_context`、`sdd_next`、`sdd_status`、`sdd_inspect`、`sdd_template`、`sdd_doctor` 等工具。传入真实的宿主能力和当前项目绝对路径。MCP 不可用时走 CLI。文件已安装不等于宿主已发现或验证。
4. 写入前说清当前阶段、要处理的产物和预期结果。按 Context 的路径和当前阶段工作；“缺少当前产物”通常表示要先编写它，不等于可以跳过尚未满足的前置条件或人工决定。Context 指向以下阶段 Skill 时，只读相关文件：
   - [需求分析](../requirement/SKILL.md)
   - [技术设计](../technical-design/SKILL.md)
   - [Spec 拆分](../spec-split/SKILL.md)
5. 对 Requirement、Design 和整组 Spec，**先澄清并定稿 → 审批当前版本 → 提交推进**。先把写好的文件交给负责人查看（这是“请审批”，不是运行 `submit`）。仅在明确授权后记录审批：CLI `npx sdd approve <Delivery ID> <requirement|design|spec> --by "<确认人>"`，或 MCP `sdd_approve`。用 `npx sdd inspect <Delivery ID> --json` 或 MCP `sdd_inspect` 的 `approvalsCurrent` 核对已有审批是否仍绑定当前内容；已有有效审批就复用，审批后改了文件就重新请批。`FEATURE_CHANGE` 还需人工决定是否进入技术设计，由 CLI `npx sdd design decide` 或对应 MCP 工具记录；缺少决定时不提交 Requirement。前置条件齐备后才按 Context 运行 `npx sdd submit` 或 MCP `sdd_submit_artifact`。批准不等于已提交，门禁拒绝也不等于状态已推进。
6. 进入执行前，向开发者说明 `native`（无需 Superpowers）与 `superpowers` 的选择及实际委派能力；取得确认后按 Context 保存选择。后续遵守 Core 返回的 Plan、Code、Check 指引。无法完成独立审查时，写明阻塞，用支持该能力的宿主继续同一 Delivery；不能以自审替代，也不能编造证据。
7. 提交后重新读取 Context。不要直接修改 `.sdd`、`delivery.yaml`、审批或事件日志，也不要在 Core 未成功时称已完成。

## 平台接入（可选，项目中已安装时按需阅读）

- 正元一站式表单、流程或审批：[一站式对接 Skill](../zbp-aio-integration/SKILL.md)。
- 正元消息引擎发送通知：[消息引擎对接 Skill](../zbp-message-integration/SKILL.md)。

平台指引补充当前阶段，不替代 Core 门禁。本方完成、契约兼容证据和真实联调分别记录，Mock 不等于联调。

## 向用户汇报

先给易读的摘要：**当前阶段 → 本次做了什么 → 哪些产物可以打开 → 下一步**。使用 Context 给出的规范路径并确认文件确实存在。**每个汇报的产物都始终显示可复制的项目相对路径**，用行内代码写在链接外；即使链接看起来能点击，也不能省略路径。工作区链接可选，不必猜测宿主是否支持点击。例如：

- [需求草案](sdd/deliveries/DLV-001/requirement.md) — `sdd/deliveries/DLV-001/requirement.md`

把示例 ID 换成实际 ID，链接目标内不要加首尾空格。文件未生成时，标注“预期路径”并展示相对路径，不加链接。

区分**草案、已写入待审批、当前版本已审批、已提交并推进**。例如：需求已审批但还缺设计决定，就写“需求已批准，仍处于需求阶段；请开发负责人确认是否需要技术设计并提供理由”，不要让用户重复审批。测试没跑就写没跑。若阻塞，保留必要的错误码，用中文说明原因、由谁处理及下一步；不直接贴原始 JSON 或工具响应。
