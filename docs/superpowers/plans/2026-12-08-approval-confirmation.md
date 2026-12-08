# 人工审批确认 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**目标：** 让 Requirement / Design / Spec 审批和 Design 决定必须经过人的显式确认，同时保留"在 Agent 对话里完成审批"的体验。模型可以发起审批请求，但不能代替人完成确认。

**架构：**

- Core 新增"审批确认方式"（`confirmation`），每条审批和 Design 决定都记录它是怎么被人确认的。
- MCP `sdd_approve` / `sdd_decide_design` 优先通过 MCP elicitation 由宿主向用户弹出确认表单，表单回复不经过模型。宿主不支持 elicitation 时，退回到宿主的工具调用权限确认，并如实记录为较弱的 `host-permission`。
- CLI `sdd approve` 在交互式终端要求输入 hash 前缀确认；非交互调用必须显式加 `--yes`，并记录为 `cli-non-tty`。
- 审批写入时绑定"人看到的 hash"（`expectedHash`），确认后文件若被改动则拒绝写入。
- 项目配置可设定最低确认强度，低于它的审批在写入时被拒绝；默认只记录不拦截。

**技术栈：** TypeScript、`@modelcontextprotocol/sdk` 1.30（`Server.elicitInput`、`getClientCapabilities`）、zod、Vitest。

## 全局约束

- 不强制用户切换到 CLI；对话内审批是主路径。
- 已有审批（无 `confirmation` 字段）保持有效，不改写历史 hash，不让存量仓库 CI 变红。
- 审批人身份默认取 `git config user.name`，用户可在确认表单或 `--by` 中修改。
- 模型提交的 `approvedBy` 只作为表单默认值，最终值以人的表单回复为准。
- 不在本计划内：UI 页面上的审批按钮（依赖先修复 UI 的 Host 校验与 CSRF）、签名 commit、PR 平台审批、`selectExecution` 的确认改造。

## 确认方式与强度

| `confirmation` | 产生方式 | 强度 |
|---|---|---|
| `elicitation` | 宿主弹出 MCP 表单，人点击批准 | strong |
| `cli-tty` | 交互式终端中输入 hash 前缀 | strong |
| `host-permission` | 宿主不支持 elicitation，靠工具调用权限确认 | medium |
| `cli-non-tty` | 非交互 CLI 加 `--yes` | weak |
| 字段缺失 | 本计划之前的历史审批 | legacy（不参与强度校验） |

---

### Task 0：验证各宿主的 elicitation 支持（Spike，先做）

**产出：** `docs/superpowers/notes/2026-12-08-elicitation-host-support.md`，记录结论。

- [x] 写一个临时 MCP 工具（不合入），调用 `elicitInput` 请求一个含 enum 和 string 字段的表单。
- [ ] 分别在 Claude Code、Codex、CodeBuddy、Cursor 中调用，记录：`getClientCapabilities().elicitation` 是否存在；表单是否弹出；accept / decline / cancel 三种结果是否正确返回；模型是否能看到或伪造回复。
- [x] 记录各宿主"工具调用前询问用户"的配置方式（Claude 的 `permissions.ask`，其余宿主的对应机制或"无"）。
- [x] 根据结论确定 Task 5 需要覆盖哪些宿主的权限配置。若某宿主两者都不支持，在笔记中标明它的审批只能落到 `cli-tty` 才算 strong。

### Task 1：领域模型与存储

**文件：**
- 修改：`src/domain/types.ts`
- 修改：`src/storage/local-repositories.ts`
- 测试：`tests/storage/local-repositories.test.ts`

- [x] 在 `types.ts` 新增：

```ts
export const approvalConfirmations = ['elicitation', 'cli-tty', 'host-permission', 'cli-non-tty'] as const;
export type ApprovalConfirmation = (typeof approvalConfirmations)[number];
export type ConfirmationStrength = 'strong' | 'medium' | 'weak';
export function confirmationStrength(value: ApprovalConfirmation): ConfirmationStrength;
```

- [x] `Approval` 增加可选字段 `confirmation?: ApprovalConfirmation`；`DeliveryMetadata.design` 增加可选 `confirmation?: ApprovalConfirmation` 和 `approvedBy?: string`。
- [x] `local-repositories.ts` 的 zod schema 同步：字段可选，取值限定为枚举。
- [x] 测试：带 / 不带 `confirmation` 的 `delivery.yaml` 都能读写；非法取值被拒绝。

### Task 2：Core 服务——确认方式、hash 绑定、强度策略

**文件：**
- 修改：`src/workflow/service.ts`
- 修改：`src/config/project-config.ts`
- 测试：`tests/workflow/service.test.ts`、`tests/config/project-config.test.ts`

- [x] 新增只读方法 `previewApproval({ deliveryId, artifact })`，返回 `{ artifact, hash, paths, deliveryTitle, state, existing?: Approval, existingCurrent: boolean }`，供 MCP 表单和 CLI 提示展示。复用 `approve` 里现有的前置校验（状态非 DONE、Spec 至少一个）。
- [x] `ApproveInput` 增加必填 `confirmation: ApprovalConfirmation` 和可选 `expectedHash`。在锁内重新计算 hash：若提供了 `expectedHash` 且不相等，抛 `APPROVAL_HASH_CHANGED`（人确认的版本与当前文件不一致）。
- [x] `DecideDesignInput` 增加必填 `confirmation`；写入 `design.confirmation`、`design.approvedBy`。
- [x] 审批事件与 `design.decided` 事件的 `metadata` 写入 `confirmation`。
- [x] `project-config.ts` 增加可选配置：

```yaml
approval:
  minimumConfirmation: strong   # strong | medium | weak，默认 weak（即不拦截）
```

- [x] `approve` / `decideDesign` 在写入前比较强度，低于 `minimumConfirmation` 时抛 `APPROVAL_CONFIRMATION_TOO_WEAK`，错误信息说明可用的更强方式。
- [x] 测试：hash 变化被拒；强度策略三档；事件含 `confirmation`；未配置 `approval` 的旧配置文件仍能读取。

### Task 3：MCP——通过 elicitation 由人确认

**文件：**
- 修改：`src/mcp/tools.ts`、`src/mcp/server.ts`
- 新建：`src/mcp/confirmation.ts`
- 测试：`tests/mcp/tools.test.ts`、`tests/mcp/server.test.ts`

- [x] `confirmation.ts` 定义端口，便于测试替换：

```ts
export type HumanConfirmationRequest =
  | { kind: 'approval'; preview: ApprovalPreview; suggestedApprover?: string }
  | { kind: 'design-decision'; deliveryId: DeliveryId; title: string; suggestedRequired?: boolean; suggestedReason?: string; suggestedApprover?: string };
export type HumanConfirmationResult =
  | { status: 'confirmed'; confirmation: 'elicitation'; approvedBy: string; required?: boolean; reason?: string }
  | { status: 'declined' | 'cancelled' }
  | { status: 'unsupported' };
export type HumanConfirmer = (request: HumanConfirmationRequest) => Promise<HumanConfirmationResult>;
```

- [x] `server.ts` 实现基于 `server.server.getClientCapabilities()?.elicitation` 与 `elicitInput` 的 `HumanConfirmer`。审批表单的 `message` 包含：Delivery ID 与标题、工件、文件路径、hash 前 8 位、是否已有有效审批。表单字段：`decision`（`approve` / `reject`）、`approvedBy`（默认 Git 用户名或模型给的建议值）。Design 决定表单额外含 `required`（布尔）与 `reason`。
- [x] `createToolHandlers({ confirm })` 接收端口。`sdd_approve` 流程：`previewApproval` → `confirm` → 根据结果：
  - `confirmed`：调用 `approve({ confirmation: 'elicitation', approvedBy: 表单值, expectedHash: preview.hash })`。
  - `declined` / `cancelled`：返回 `ok: false`，错误码 `APPROVAL_DECLINED`，不写入任何东西。
  - `unsupported`：要求入参有 `approvedBy`，以 `confirmation: 'host-permission'` 写入，并在返回中带 `confirmation` 字段，让 Agent 如实告诉用户这是较弱的确认。
- [x] `approveInputSchema` / `decideDesignInputSchema` 中 `approvedBy` 改为可选（elicitation 路径下由表单提供）。
- [x] 更新两个工具的 `description`：说明调用后会向用户弹出确认，模型不得在用户未表达批准意图时调用。
- [x] 测试（`tools.test.ts` 用假 `confirm`）：确认、拒绝、取消、不支持四条路径；表单回复的 `approvedBy` 覆盖模型建议值；确认期间文件被改动时返回 `APPROVAL_HASH_CHANGED`。
- [x] 测试（`server.test.ts`）：用声明了 `elicitation` 能力的 SDK `Client` 并注册 `ElicitRequestSchema` 处理器，端到端验证表单内容和写入结果；再用未声明能力的 Client 验证 `host-permission` 回退。

### Task 4：CLI——终端确认

**文件：**
- 修改：`src/cli.ts`
- 测试：`tests/cli.test.ts`

- [x] `sdd approve <deliveryId> <artifact>`：`--by` 改为可选，默认 `git config user.name`；取不到时报错要求 `--by`。
- [x] 交互式终端（`process.stdin.isTTY && process.stdout.isTTY`）：打印 preview（工件、路径、hash 前 8 位），提示"输入 hash 前 6 位确认审批"，匹配后以 `cli-tty` 写入，带 `expectedHash`。
- [x] 非交互：必须带 `--yes`，否则报 `APPROVAL_CONFIRMATION_REQUIRED`；带 `--yes` 时以 `cli-non-tty` 写入。
- [x] `sdd design decide` 同样处理。
- [x] 通过 `CliDependencies` 注入 `isInteractive` 与 `prompt`，测试无需真实 TTY。
- [x] 测试：TTY 输入正确 / 错误前缀；非 TTY 无 `--yes` 被拒；`--yes` 记录为 `cli-non-tty`；`minimumConfirmation: strong` 时 `--yes` 被拒。

### Task 5：宿主权限配置（`host-permission` 回退的前提）

**文件：**
- 修改：`src/agents/project-agent-installer.ts`、`src/workflow/service.ts`（`doctor`）
- 测试：`tests/agents/project-agent-installer.test.ts`、`tests/workflow/diagnostics.test.ts`

- [x] Claude：安装 / 同步时在 `.claude/settings.json` 的 `permissions.ask` 中加入 `mcp__team-sdd__sdd_approve`、`mcp__team-sdd__sdd_decide_design`；卸载时只移除这两项；保留用户原有配置。
- [x] 其余宿主按 Task 0 结论处理；没有等价机制的宿主不写配置。
- [x] `doctor` 新增 `APPROVAL_TOOL_AUTO_ALLOWED`：发现上述工具出现在 `permissions.allow`（或宿主等价的自动允许配置）时报告。
- [x] 测试：安装、重复同步、卸载对 `permissions` 的影响；`doctor` 识别自动允许。

### Task 6：审计

**文件：**
- 修改：`src/audit/repository-audit.ts`
- 测试：`tests/audit/repository-audit.test.ts`

- [x] `eventFieldError`：审批事件与 `design.decided` 若带 `confirmation`，取值必须属于枚举。
- [x] `latestApprovals` 记录 `confirmation`；`delivery.yaml` 中审批的 `confirmation` 与最新事件不一致时报 `APPROVAL_EVENT_MISMATCH`（复用现有码）。Design 决定同理，复用 `DESIGN_DECISION_EVENT_MISMATCH`。
- [x] 配置了 `minimumConfirmation` 时，CI 模式下对非 legacy、低于要求的审批报 `APPROVAL_CONFIRMATION_TOO_WEAK`（防止有人手改配置前后的审批混入）。legacy 审批不报。
- [x] 测试：一致 / 不一致；非法枚举；legacy 不报；强度不足报。

### Task 7：展示层——inspect 与 UI

**文件：**
- 修改：`src/cli.ts`（`inspect` 输出）、`src/ui/read-model.ts`、`src/ui/frontend-js.ts`
- 测试：`tests/cli.test.ts`、`tests/ui.test.ts`

- [x] `sdd inspect` 的"Approval validity"每行加上确认方式与强度，如 `requirement: current · 王鑫 · elicitation`。legacy 显示为"历史审批（未记录确认方式）"。
- [x] UI 审批卡片显示确认方式；`host-permission` 与 `cli-non-tty` 用提示色。顺带修复审查中发现的审批事件名匹配问题（`${artifact}.approved`），否则时间线看不到这些信息。
- [x] 测试：两种输出都包含确认方式。

### Task 8：Skill 与命令模板

**文件：**
- 修改：`plugins/team-sdd/skills/team-sdd/SKILL.md`、`templates/claude/commands/sdd/approve.md`、`templates/codebuddy/.codebuddy/commands/sdd/approve.md`、`templates/codebuddy/.codebuddy/skills/team-sdd/SKILL.md`、`templates/codex/plugins/team-sdd/skills/sdd-approve/SKILL.md`
- 测试：`tests/agents/template-contract.test.ts`、`tests/evals/skill-evals.test.ts`

- [x] 文案改为：用户表达批准意图后调用 `sdd_approve`，告诉用户"请在弹出的确认框中核对 hash 并确认"；不要替用户编造审批人；用户在表单中拒绝或取消时如实汇报，不重试。
- [x] 返回 `confirmation: host-permission` 时，告知用户本次是较弱确认。
- [x] MCP 不可用时的 CLI 回退：提示用户本人在终端运行 `npx sdd approve ...`，Agent 不得自行加 `--yes`。
- [x] 测试：模板契约包含上述要求，且不再出现"直接调用并填写审批人"的写法。

### Task 9：文档与收尾

- [x] 更新 `README.md` 审批章节与 `docs/prd/Team SDD V1 Design Spec.md` 第 26 节：说明确认方式、强度和 `approval.minimumConfirmation`。
- [x] 运行 `npm test`、`npm run typecheck`、`npm run build`。
- [ ] 在 Task 0 验证过的宿主中手动走一遍：对话中批准 Requirement → 弹窗 → 确认 → `sdd inspect` 显示 `elicitation`。

Claude Code 和 Codex 已用真实宿主自动验证表单协议。Codex App Server 已通过实际 MCP 工具完成临时 Requirement 审批，随后由 `sdd inspect` 核对。人工界面验收与 CodeBuddy、Cursor 客户端实测仍待完成。详见[宿主验证记录](../notes/2026-12-08-elicitation-host-support.md)。

## 依赖顺序

Task 0 → Task 1 → Task 2 → Task 3 / Task 4（可并行）→ Task 5 → Task 6 → Task 7 / Task 8（可并行）→ Task 9。
