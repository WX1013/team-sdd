import { defaultProjectConfig, resolveProjectCheckCommands, type ProjectChecks } from '../config/project-config.js';
import type { ExecutionDelegation } from '../domain/types.js';
import type { LogicalSkill } from './logical-skills.js';
import { independentReviewInstructions, independentReviewSection } from './review-policy.js';

export type NativeExecutionSkill = 'implementation-plan' | 'implementation' | 'verification';

const nativePlanInstructions: readonly string[] = [
  '读取已批准的 spec.md，以及存在且适用的已批准 design.md，编写 plan.md：每个可独立交付、独立验证的结果一个 `### Task`。',
  '每个 Task 必须包含 `#### Test`、`#### Implementation`、`#### Verification` 三个子节，并在正文标注它覆盖的 `AC-<数字>`。',
  '只写实施步骤、测试意图与验证方式，不把完整实现代码提前写进计划。',
  '只规划 Spec `Scope` 覆盖的内容；依赖与约束沿用 spec.md，不新增范围。',
];

function formatProjectChecks(checks: ProjectChecks = defaultProjectConfig.checks): string {
  const commands = resolveProjectCheckCommands(checks);
  return `${commands.test.join(' ')}、${commands.typecheck.join(' ')}、${commands.build.join(' ')}`;
}

function nativeImplementationInstructions(checks?: ProjectChecks): readonly string[] {
  return [
    '按 plan.md 的 Task 逐项实现，只改本 Spec `Scope` 覆盖的代码，并遵守它的 `Constraints`。',
    '每个 Task 先写或补测试再实现（RED → GREEN），不要跳过失败步骤。',
    `运行项目固定检查：${formatProjectChecks(checks)}；不适用或无法运行的项要说明原因，不得直接写 PASS。`,
    '不得修改 delivery.yaml、事件日志或审批记录。',
  ];
}

function nativeCheckInstructions(checks?: ProjectChecks): readonly string[] {
  return [
    `运行项目固定检查并记录真实结果：${formatProjectChecks(checks)}。`,
    `在 check.md 记录 ## Automated Verification 的 Tests/Build/Static Checks PASS、## Acceptance Criteria 的逐条 AC-<数字> PASS、## Code Review 的 Critical Issues: 0 与 Important Issues: 0、## Fresh Verification Evidence 的 Command/Occurred At/Result。`,
    `在 ## ${independentReviewSection} 记录独立审查的 Reviewer、Reviewed Version、Scope、Dispatch、Result、Blocking Issues、Re-review；Dispatch 必须是真实宿主记录引用，只有未知的派发次数可以写 unknown。`,
    '本方完成、接口契约兼容证据、真实联调分别记录；只有 Acceptance Criteria 明确包含真实联调时才必须等真实联调证据，Mock 通过不得冒充联调通过。',
  ];
}

export function implementationDispatchInstruction(delegation: ExecutionDelegation): string {
  return delegation === 'inline'
    ? '实现由当前模型完成：不要派发实现子智能体（实现派发 0 次）。'
    : '实现可以按开发者已确认的安排派发子智能体：先说明预计实现/审查次数与最大并发，不自动为每个微任务增加实现者或审查者；在 check.md 如实记录，总派发次数与最大并发分开。';
}

export function nativeExecutionInstructions(
  logicalSkill: LogicalSkill,
  delegation: ExecutionDelegation,
  mcp: boolean,
  checks?: ProjectChecks,
): readonly string[] {
  const submitPlan = mcp
    ? '完成后调用 sdd_submit_artifact，提交 kind=plan 和当前 Spec ID。'
    : '完成后运行 `npx sdd submit <Delivery ID> plan --spec <Spec ID>`。';
  const submitCheck = mcp
    ? '完成后调用 sdd_submit_artifact，提交 kind=check、当前 Spec ID 及 tests、build、staticChecks 证据。每条证据填写实际通过的命令，格式为「命令: PASS」。'
    : '完成后运行 `npx sdd submit <Delivery ID> check --spec <Spec ID> --tests "<测试命令>: PASS" --build "<构建命令>: PASS" --static-check "<静态检查命令>: PASS"`，用实际通过的命令替换占位项。';
  switch (logicalSkill) {
    case 'implementation-plan':
      return [...nativePlanInstructions, submitPlan];
    case 'implementation':
      return [...nativeImplementationInstructions(checks), implementationDispatchInstruction(delegation), ...independentReviewInstructions, ...nativeCheckInstructions(checks), submitCheck];
    case 'verification':
      return [...nativeCheckInstructions(checks), submitCheck];
    default:
      return [];
  }
}

export function isNativeExecutionSkill(logicalSkill: LogicalSkill): logicalSkill is NativeExecutionSkill {
  return logicalSkill === 'implementation-plan' || logicalSkill === 'implementation' || logicalSkill === 'verification';
}

export const deliveryCheckInstructions = (mcp: boolean): readonly string[] => [
  '汇总所有 Spec 的独立审查记录，不再逐个重复审查已经通过的实现。',
  '执行本方范围内的集成、回归和交付验收，记录真实 PASS 证据与 Requirement Coverage: 100%。',
  '把本方完成、契约兼容证据和对端真实联调分别记录。对端不在批准范围时记为未验证或范围外；只有 AC 明确包含的真实联调才阻塞，Mock 不得冒充真实联调。',
  mcp
    ? '将交付检查写入 Delivery check.md，再调用 sdd_submit_artifact 提交 kind=check（不传 Spec ID），不手改状态或事件。'
    : '将交付检查写入 Delivery check.md，再运行 `npx sdd submit <Delivery ID> check`（不传 --spec），不手改状态或事件。',
];
