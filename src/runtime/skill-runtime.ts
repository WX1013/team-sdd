import type { ReviewCapability } from './capabilities.js';
import type { ExecutionDelegation, ExecutionMethod } from '../domain/types.js';
import type { ProjectChecks, ProjectExecutionStrategy } from '../config/project-config.js';
import type { GateFinding } from '../gates/types.js';
import type { Activity } from './next-context.js';
import { logicalSkillFor, type LogicalSkill } from './logical-skills.js';
import type { AgentCapabilities, ExecutionStrategy } from './capabilities.js';
import { nativeExecutionInstructions, isNativeExecutionSkill, implementationDispatchInstruction, deliveryCheckInstructions } from './native-execution.js';
import { independentReviewInstructions, requiresIndependentReview } from './review-policy.js';
import { executionSelectionInstructions, type ExecutionChoiceSource } from './execution-choice.js';
import {
  defaultLogicalSkillRoutes,
  effectiveRouteSkills,
  nativeLogicalSkillRoutes,
  type LogicalSkillRoutes,
  type SkillProvider,
} from './skill-routes.js';

export type SkillAdapter = 'native-skill' | 'mcp' | 'prompt';

export type ResolvedSkillRuntime = {
  logicalSkill: LogicalSkill;
  provider: SkillProvider;
  skills: readonly string[];
  adapter: SkillAdapter;
  execution: ExecutionStrategy;
  method: ExecutionMethod;
  delegation: ExecutionDelegation;
  executionSource: ExecutionChoiceSource;
  implementationDispatch: 'none' | 'allowed';
  independentReviewRequired: boolean;
  instructions: readonly string[];
  blockers: readonly GateFinding[];
};

export type ResolveSkillRuntimeInput = {
  activity: Activity;
  routes?: LogicalSkillRoutes;
  /** Legacy name for the delegation axis, still accepted from existing project configuration. */
  strategy?: ProjectExecutionStrategy;
  method?: ExecutionMethod;
  delegation?: ExecutionDelegation;
  executionSource?: ExecutionChoiceSource;
  specReview?: boolean;
  deliveryCheck?: boolean;
  checks?: ProjectChecks;
  capabilities: AgentCapabilities;
  subagentCapability?: ReviewCapability;
};

function routeInstructions(provider: SkillProvider, skills: readonly string[]): string[] {
  return skills.map((skill) => provider === 'team-sdd'
    ? `Read .agents/skills/${skill}/SKILL.md (or the installed team-sdd:${skill} Skill).`
    : `Read the installed ${provider}:${skill} Skill. If it is unavailable, report the missing Skill; do not silently replace the recorded execution method.`);
}

export function resolveSkillRuntime(input: ResolveSkillRuntimeInput): ResolvedSkillRuntime {
  const logicalSkill = logicalSkillFor(input.activity);
  const completed = input.activity === 'DONE';
  const method: ExecutionMethod = input.method ?? 'superpowers';
  const delegation: ExecutionDelegation = input.delegation ?? input.strategy ?? 'auto';
  const executionSource: ExecutionChoiceSource = input.executionSource ?? 'project';
  const routes = method === 'native' ? nativeLogicalSkillRoutes : input.routes ?? defaultLogicalSkillRoutes;
  const route = routes[logicalSkill];
  const blockers: GateFinding[] = [];
  const subagentCapability = input.subagentCapability ?? (input.capabilities.subagents ? 'supported' : 'unsupported');
  const execution: ExecutionStrategy = logicalSkill !== 'implementation' || delegation === 'inline'
    ? 'inline'
    : subagentCapability === 'supported' || (delegation === 'subagent' && subagentCapability === 'unknown') ? 'subagent' : 'inline';
  if (logicalSkill === 'implementation' && delegation === 'subagent' && subagentCapability === 'unsupported') {
    blockers.push({
      code: 'EXECUTION_STRATEGY_UNAVAILABLE',
      message: 'Project configuration requires subagent execution, but this Agent does not support subagents.',
      artifact: 'execution.strategy',
      nextStep: executionSource === 'delivery'
        ? 'Continue in an Agent with subagent capability; project defaults do not override the recorded Delivery choice.'
        : 'Use an Agent with subagent capability or set the project execution.delegation to auto or inline.',
    });
  }

  const nativeExecution = method === 'native' && isNativeExecutionSkill(logicalSkill);
  const adapter: SkillAdapter = nativeExecution ? 'prompt' : input.capabilities.skills
    ? 'native-skill'
    : input.capabilities.mcp
      ? 'mcp'
      : 'prompt';
  if (!completed && adapter === 'prompt') {
    const canSubmitWithoutShell = input.capabilities.mcp && (input.activity === 'PLAN' || input.deliveryCheck);
    const missing = (['shell', 'fileRead', 'fileWrite'] as const).filter(
      (capability) => !input.capabilities[capability] && (capability !== 'shell' || !canSubmitWithoutShell),
    );
    if (missing.length > 0) {
      blockers.push({
        code: 'SKILL_RUNTIME_CAPABILITY_MISSING',
        message: `Prompt fallback requires: ${missing.join(', ')}.`,
        artifact: 'agent.capabilities',
        nextStep: `Enable ${missing.join(', ')} or use an Agent with Skill or MCP support.`,
      });
    }
  }

  const skills = completed ? [] : method === 'native' ? [...route.skills] : effectiveRouteSkills(logicalSkill, route, execution);
  const independentReviewRequired = input.specReview ?? requiresIndependentReview(input.activity);
  let instructions = completed ? ['Delivery is complete. No further action is required.'] : input.deliveryCheck ? deliveryCheckInstructions(input.capabilities.mcp) : nativeExecution
    ? nativeExecutionInstructions(logicalSkill, execution, input.capabilities.mcp, input.checks)
    : [
        ...routeInstructions(route.provider, skills),
        ...(logicalSkill === 'implementation' ? [implementationDispatchInstruction(execution)] : []),
        ...(isNativeExecutionSkill(logicalSkill) ? [
          '与 Team SDD 的衔接：只产出 Context 指定路径的文件；不另起审批、平行设计或自动合并发布。按完整 Spec 集中独立审查，不按微任务启动重复审查者。',
          '计划只写 AC 对应步骤、测试意图与验证，不预写完整实现；PLAN 由当前模型完成，独立实现审查留到整个 Spec 完成之后。',
        ] : []),
        ...(independentReviewRequired ? independentReviewInstructions : []),
      ];

  if (!completed && logicalSkill === 'implementation' && delegation === 'subagent' && subagentCapability === 'unknown') {
    instructions = ['Confirm this host can dispatch subagents before implementation; do not silently change the recorded delegation.', ...instructions];
  }

  return {
    logicalSkill,
    provider: route.provider,
    skills,
    adapter,
    execution,
    method,
    delegation,
    executionSource,
    implementationDispatch: execution === 'inline' ? 'none' : 'allowed',
    independentReviewRequired,
    instructions: !completed && isNativeExecutionSkill(logicalSkill) && executionSource === 'project' && !input.deliveryCheck ? [...executionSelectionInstructions(input.capabilities.mcp), ...instructions] : instructions,
    blockers,
  };
}
