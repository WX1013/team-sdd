import type { ExecutionMethod } from '../domain/types.js';
import type { LogicalSkill } from './logical-skills.js';

export const skillProviders = ['team-sdd', 'superpowers'] as const;
export type SkillProvider = (typeof skillProviders)[number];

export interface LogicalSkillRoute {
  provider: SkillProvider;
  skills: readonly string[];
}

export type LogicalSkillRouteOverrides = Partial<Record<LogicalSkill, LogicalSkillRoute>>;
export type LogicalSkillRoutes = Readonly<Record<LogicalSkill, LogicalSkillRoute>>;

const logicalSkills: readonly LogicalSkill[] = [
  'requirement-analysis',
  'technical-design',
  'spec-split',
  'implementation-plan',
  'implementation',
  'verification',
];

export const defaultLogicalSkillRoutes: LogicalSkillRoutes = {
  'requirement-analysis': {
    provider: 'team-sdd',
    skills: ['requirement'],
  },
  'technical-design': {
    provider: 'team-sdd',
    skills: ['technical-design'],
  },
  'spec-split': {
    provider: 'team-sdd',
    skills: ['spec-split'],
  },
  'implementation-plan': {
    provider: 'superpowers',
    skills: ['writing-plans'],
  },
  implementation: {
    provider: 'superpowers',
    skills: ['test-driven-development', 'subagent-driven-development'],
  },
  verification: {
    provider: 'superpowers',
    skills: ['requesting-code-review', 'verification-before-completion'],
  },
};

/**
 * The `native` execution method replaces the Superpowers routes for the execution activities
 * only. Requirement, Technical Design, and Spec Split stay on the Team SDD Logical Skills,
 * because those artifacts are governed by Core Gates either way.
 */
export const nativeLogicalSkillRoutes: LogicalSkillRoutes = {
  ...defaultLogicalSkillRoutes,
  'implementation-plan': {
    provider: 'team-sdd',
    skills: [],
  },
  implementation: {
    provider: 'team-sdd',
    skills: [],
  },
  verification: {
    provider: 'team-sdd',
    skills: [],
  },
};

/**
 * Skills a project may select inside the PRD route of each Logical Skill. `executing-plans` is
 * the non-delegating Superpowers executor named by the PRD for inline execution, so it is
 * selectable for implementation even though it is not part of the default route.
 */
export const selectableLogicalSkillSkills: Readonly<Record<LogicalSkill, readonly string[]>> = {
  ...logicalSkills.reduce<Record<LogicalSkill, readonly string[]>>((selectable, logicalSkill) => {
    selectable[logicalSkill] = [...defaultLogicalSkillRoutes[logicalSkill].skills];
    return selectable;
  }, {} as Record<LogicalSkill, readonly string[]>),
  implementation: [...defaultLogicalSkillRoutes.implementation.skills, 'executing-plans'],
};

export function routesForMethod(method: ExecutionMethod): LogicalSkillRoutes {
  return method === 'native' ? nativeLogicalSkillRoutes : defaultLogicalSkillRoutes;
}

export function mergeLogicalSkillRoutes(
  overrides: LogicalSkillRouteOverrides | undefined,
): LogicalSkillRoutes {
  const merged = { ...defaultLogicalSkillRoutes, ...overrides };

  return logicalSkills.reduce<Partial<Record<LogicalSkill, LogicalSkillRoute>>>((routes, logicalSkill) => {
    const route = merged[logicalSkill];
    routes[logicalSkill] = { ...route, skills: [...route.skills] };
    return routes;
  }, {}) as LogicalSkillRoutes;
}

/**
 * Resolves the executor set actually invoked for a Logical Skill. The delegating executor is
 * swapped for the non-delegating one when implementation is not delegated, so resolved
 * instructions never contradict the resolved execution choice.
 */
export function effectiveRouteSkills(
  logicalSkill: LogicalSkill,
  route: LogicalSkillRoute,
  execution: 'inline' | 'subagent',
): readonly string[] {
  if (logicalSkill !== 'implementation' || route.provider !== 'superpowers') return [...route.skills];
  if (execution === 'inline') {
    const remaining = route.skills.filter((skill) => skill !== 'subagent-driven-development');
    return route.skills.includes('subagent-driven-development') && !remaining.includes('executing-plans')
      ? [...remaining, 'executing-plans']
      : remaining;
  }
  const remaining = route.skills.filter((skill) => skill !== 'executing-plans');
  return route.skills.includes('executing-plans') && !remaining.includes('subagent-driven-development')
    ? [...remaining, 'subagent-driven-development']
    : remaining;
}
