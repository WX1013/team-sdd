import type { DeliveryMetadata } from '../domain/types.js';
import type { GateFinding } from '../gates/types.js';
import {
  capabilityGapsFor,
  defaultCapabilities,
  reviewCapabilityFor,
  type AgentCapabilities,
  type ExecutionStrategy,
  type ReviewCapability,
} from './capabilities.js';
import { logicalSkillFor, type LogicalSkill } from './logical-skills.js';
import type { Activity } from './next-context.js';
import { getSkillDefinition } from '../skills/registry.js';
import { defaultLogicalSkillRoutes, mergeLogicalSkillRoutes, type LogicalSkillRouteOverrides } from './skill-routes.js';
import { resolveSkillRuntime, type ResolvedSkillRuntime } from './skill-runtime.js';
import { resolveExecutionChoice, type ExecutionChoiceSource } from './execution-choice.js';
import { requiresIndependentReview } from './review-policy.js';
import type { ExecutionDelegation, ExecutionMethod } from '../domain/types.js';
import type { ProjectExecutionStrategy } from '../config/project-config.js';

export type AgentContext = {
  activity: Activity;
  logicalSkill: LogicalSkill;
  execution: ExecutionStrategy;
  executionChoice: {
    method: ExecutionMethod;
    delegation: ExecutionDelegation;
    source: ExecutionChoiceSource;
    implementationDispatch: 'none' | 'allowed';
  };
  reviewCapability: ReviewCapability;
  independentReviewRequired: boolean;
  skillRuntime: ResolvedSkillRuntime;
  artifacts: string[];
  blockers: GateFinding[];
  constraints: string[];
  capabilityGaps: string[];
  prompt: string;
};

export type BuildAgentContextInput = {
  delivery: Pick<DeliveryMetadata, 'id' | 'title' | 'state'> & Partial<Pick<DeliveryMetadata, 'type' | 'design' | 'approvals' | 'specs' | 'execution'>>;
  activity: Activity;
  artifacts: string[];
  blockers: GateFinding[];
  /** Only capabilities the caller actually declared; unspecified entries stay unknown. */
  capabilities?: Partial<AgentCapabilities>;
  strategy?: ProjectExecutionStrategy;
  method?: ExecutionMethod;
  delegation?: ExecutionDelegation;
  executionSource?: ExecutionChoiceSource;
  projectExecution?: { method: ExecutionMethod; delegation: ExecutionDelegation };
  logicalSkillOverrides?: LogicalSkillRouteOverrides;
};

const constraints = [
  'Do not modify delivery.yaml state directly.',
  'Do not append workflow events directly.',
  'Write only to canonical Team SDD Artifact paths.',
  'After writing an Artifact, invoke sdd submit for the correct Artifact kind.',
  'Self-review never replaces the mandatory independent Spec review recorded in check.md.',
];

function lines(items: readonly string[]): string {
  return items.length === 0 ? 'None' : items.map((item) => `- ${item}`).join('\n');
}

function executionResourceLines(input: {
  implementationDispatch: 'none' | 'allowed';
  independentReviewRequired: boolean;
  reviewCapability: ReviewCapability;
}): string[] {
  return [
    `- Implementation dispatch: ${input.implementationDispatch === 'none' ? '0 (the current model implements)' : 'allowed (propose the count and concurrency for the developer-confirmed arrangement)'}`,
    `- Independent review dispatch: ${input.independentReviewRequired ? 'at least 1 per Spec Pack, plus re-review after blocking fixes' : 'not required in this activity'}`,
    '- Total dispatches and maximum concurrency are separate quantities and must be reported separately.',
    '- Core does not start subagents and does not read host dispatch statistics. Without host records, record `unknown`; never invent call counts or claim a hard budget.',
    `- Review capability reported by this Agent: ${input.reviewCapability}.`,
  ];
}

export function buildAgentContext(input: BuildAgentContextInput): AgentContext {
  const logicalSkill = logicalSkillFor(input.activity);
  const capabilities: AgentCapabilities = { ...defaultCapabilities, ...input.capabilities };
  const reviewCapability = reviewCapabilityFor(input.capabilities);
  const choice = resolveExecutionChoice({
    delivery: input.delivery.execution,
    project: input.projectExecution ?? {
      method: input.method ?? 'superpowers',
      delegation: input.delegation ?? input.strategy ?? 'auto',
    },
  });
  const activeSpec = input.delivery.specs?.find(candidate => candidate.state !== 'DONE');
  const deliveryCheck = input.activity === 'CHECK' && input.delivery.state === 'CHECK';
  const reviewRequired = requiresIndependentReview(input.activity) && !deliveryCheck;
  const skillRuntime = resolveSkillRuntime({
    activity: input.activity,
    routes: mergeLogicalSkillRoutes(input.logicalSkillOverrides ?? defaultLogicalSkillRoutes),
    strategy: input.strategy,
    method: choice.method,
    delegation: choice.delegation,
    executionSource: choice.source,
    specReview: reviewRequired,
    deliveryCheck,
    capabilities,
  });
  const execution = skillRuntime.execution;
  const capabilityGaps = capabilityGapsFor(capabilities);
  const reviewBlockers: GateFinding[] = reviewRequired && reviewCapability === 'unsupported'
    ? [{
        code: 'INDEPENDENT_REVIEW_UNAVAILABLE',
        message: 'This Agent reports no subagent capability, but every Spec Pack requires an independent review subagent before it can complete.',
        artifact: 'agent.capabilities',
        nextStep: 'Continue in a host that can dispatch an independent review subagent, or declare the capability before implementing this Spec Pack.',
      }]
    : [];
  const blockerFindings = [...new Map([...input.blockers, ...skillRuntime.blockers, ...reviewBlockers].map(item => [`${item.code}:${item.artifact}:${item.message}`, item])).values()];
  const blockers = blockerFindings.map((blocker) => `${blocker.message} → ${blocker.nextStep}`);
  const definition = getSkillDefinition(logicalSkill);
  const spec = activeSpec ?? input.delivery.specs?.[0];
  const skillSections = definition && (definition.artifactKind !== 'spec' || spec)
    ? ['', '## Artifact Template', definition.renderTemplate({ delivery: input.delivery as DeliveryMetadata, spec }), '', '## Submission', definition.submissionCommand({ deliveryId: input.delivery.id, specId: spec?.id })]
    : [];
  const prompt = [
    '## Team SDD Context',
    `Delivery: ${input.delivery.id} · ${input.delivery.title}`,
    `State: ${input.delivery.state}`,
    `Activity: ${input.activity}`,
    '',
    '## Task',
    `Logical skill: ${logicalSkill}`,
    `Execution: ${execution}`,
    '',
    '## Execution choice',
    `Method: ${choice.method} (${choice.source === 'delivery' ? 'recorded on this Delivery' : 'project default'})`,
    `Delegation: ${choice.delegation}`,
    `Implementation dispatch: ${skillRuntime.implementationDispatch}`,
    'A recorded Delivery choice wins over the project default. Recommend a change with reasons instead of assuming it, and never derive the choice from task size.',
    '',
    '## Resources',
    ...executionResourceLines({
      implementationDispatch: skillRuntime.implementationDispatch,
      independentReviewRequired: reviewRequired,
      reviewCapability,
    }),
    '',
    '## Skill Runtime',
    `Provider: ${skillRuntime.provider}`,
    `Skills: ${skillRuntime.skills.join(', ')}`,
    `Adapter: ${skillRuntime.adapter}`,
    ...skillRuntime.instructions,
    '',
    '## Artifacts',
    lines(input.artifacts),
    '',
    '## Rules',
    lines(constraints),
    ...skillSections,
    '',
    '## Blockers',
    lines(blockers),
    '',
    '## Capability gaps',
    lines(capabilityGaps),
  ].join('\n');
  return {
    activity: input.activity,
    logicalSkill,
    execution,
    executionChoice: {
      method: choice.method,
      delegation: choice.delegation,
      source: choice.source,
      implementationDispatch: skillRuntime.implementationDispatch,
    },
    reviewCapability,
    independentReviewRequired: reviewRequired,
    skillRuntime,
    artifacts: [...input.artifacts],
    blockers: blockerFindings,
    constraints: [...constraints],
    capabilityGaps,
    prompt,
  };
}
