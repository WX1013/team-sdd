import { describe, expect, it } from 'vitest';
import { capabilityGapsFor, defaultCapabilities, executionStrategyFor } from '../../src/runtime/capabilities.js';
import { logicalSkillFor } from '../../src/runtime/logical-skills.js';
import { buildAgentContext } from '../../src/runtime/agent-context.js';

describe('Agent Runtime', () => {
  it('maps PLAN to an implementation plan skill and selects a subagent only when supported', () => {
    expect(logicalSkillFor('PLAN')).toBe('implementation-plan');
    expect(executionStrategyFor({ ...defaultCapabilities, subagents: true })).toBe('subagent');
    expect(executionStrategyFor(defaultCapabilities)).toBe('inline');
  });

  it('reports missing shell and write capabilities needed to execute work', () => {
    expect(capabilityGapsFor({ ...defaultCapabilities, shell: false, fileWrite: false })).toEqual([
      'shell',
      'fileWrite',
    ]);
  });

  it('builds a portable prompt with rules, blockers, and capability gaps', () => {
    const context = buildAgentContext({
      delivery: { id: 'DLV-001', title: 'Records', state: 'SPEC' },
      activity: 'PLAN',
      artifacts: ['sdd/deliveries/DLV-001/specs/SP-001/plan.md'],
      blockers: [{ code: 'PLAN_ARTIFACT_MISSING', message: 'Plan artifact is missing.', artifact: 'plan.md', nextStep: 'Create plan.md.' }],
      capabilities: { ...defaultCapabilities, fileWrite: false },
    });

    expect(context).toMatchObject({ logicalSkill: 'implementation-plan', execution: 'inline', capabilityGaps: ['fileWrite'] });
    expect(context.prompt).toContain('Do not modify delivery.yaml state directly.');
    expect(context.prompt).toContain('Plan artifact is missing.');
    expect(context.prompt).toContain('fileWrite');
  });

  it('adds the registered Requirement template and submission command to Agent Context', () => {
    const context = buildAgentContext({
      delivery: { id: 'DLV-001', title: 'Records', state: 'REQUIREMENT' },
      activity: 'REQUIREMENT',
      artifacts: [],
      blockers: [],
      capabilities: defaultCapabilities,
    });

    expect(context.prompt).toContain('## Artifact Template');
    expect(context.prompt).toContain('## 需求理解');
    expect(context.prompt).toContain('sdd submit DLV-001 requirement');
    expect(context.prompt).toContain('After writing an Artifact, submit only when authorized by the user');
  });

  it('does not add a template for implementation planning', () => {
    const context = buildAgentContext({
      delivery: { id: 'DLV-001', title: 'Records', state: 'EXECUTION' },
      activity: 'PLAN',
      artifacts: [],
      blockers: [],
      capabilities: defaultCapabilities,
    });

    expect(context.prompt).not.toContain('## Artifact Template');
  });

  it('includes the resolved Provider-backed Skill runtime in portable context', () => {
    const context = buildAgentContext({
      delivery: { id: 'DLV-001', title: 'Records', state: 'EXECUTION' },
      activity: 'PLAN', artifacts: [], blockers: [],
      strategy: 'inline',
      capabilities: { ...defaultCapabilities, skills: true },
    });

    expect(context.skillRuntime).toMatchObject({
      provider: 'superpowers', skills: ['writing-plans'], adapter: 'native-skill', execution: 'inline',
    });
    expect(context.prompt).toContain('## Skill Runtime');
    expect(context.prompt).toContain('superpowers:writing-plans');
  });

  it('includes Plan and Check templates in Agent Context for native execution', () => {
    const spec = { id: 'SP-001' as const, title: 'Records', state: 'READY' as const, dependencies: [], acceptanceCriteria: ['AC-001'] };
    const planContext = buildAgentContext({
      delivery: { id: 'DLV-001', title: 'Records', state: 'EXECUTION', specs: [spec] },
      activity: 'PLAN',
      artifacts: ['sdd/deliveries/DLV-001/specs/SP-001/plan.md'],
      blockers: [],
      method: 'native',
      capabilities: defaultCapabilities,
    });
    const checkContext = buildAgentContext({
      delivery: { id: 'DLV-001', title: 'Records', state: 'EXECUTION', specs: [{ ...spec, state: 'CODE' }] },
      activity: 'CODE',
      artifacts: ['sdd/deliveries/DLV-001/specs/SP-001/check.md'],
      blockers: [],
      method: 'native',
      capabilities: defaultCapabilities,
    });
    const deliveryCheckContext = buildAgentContext({
      delivery: { id: 'DLV-001', title: 'Records', state: 'CHECK', specs: [{ ...spec, state: 'DONE' }] },
      activity: 'CHECK',
      artifacts: ['sdd/deliveries/DLV-001/check.md'],
      blockers: [],
      method: 'native',
      capabilities: defaultCapabilities,
    });

    expect(planContext.prompt).toContain('## Artifact Template');
    expect(planContext.prompt).toContain('#### Verification');
    expect(planContext.prompt).toContain('npx sdd submit DLV-001 plan --spec SP-001');
    expect(checkContext.prompt).toContain('## Artifact Template');
    expect(checkContext.prompt).toContain('## Independent Review');
    expect(checkContext.prompt).toContain('npx sdd submit DLV-001 check --spec SP-001 --tests "<测试命令>: PASS" --build "<构建命令>: PASS" --static-check "<静态检查命令>: PASS"');
    expect(deliveryCheckContext.prompt).toContain('## Artifact Template');
    expect(deliveryCheckContext.prompt).toContain('# Delivery Check');
    expect(deliveryCheckContext.prompt).toContain('npx sdd submit DLV-001 check');
  });

  it('threads non-Node check presets into native instructions and templates', () => {
    const spec = { id: 'SP-001' as const, title: 'Records', state: 'CODE' as const, dependencies: [], acceptanceCriteria: ['AC-001'] };
    const ctx = buildAgentContext({
      delivery: { id: 'DLV-001', title: 'Records', state: 'EXECUTION', specs: [spec] },
      activity: 'CODE',
      artifacts: ['sdd/deliveries/DLV-001/specs/SP-001/check.md'],
      blockers: [],
      method: 'native',
      projectChecks: {
        test: ['mvn', 'test'],
        typecheck: ['mvn', 'test-compile'],
        build: ['mvn', 'package', '-DskipTests'],
      },
      capabilities: defaultCapabilities,
    });

    expect(ctx.prompt).toContain('mvn test');
    expect(ctx.prompt).toContain('mvn test-compile');
    expect(ctx.prompt).toContain('mvn package -DskipTests');
    expect(ctx.prompt).not.toContain('npm test');
  });

  it('renders MCP sdd_submit_artifact instructions instead of CLI submit commands for MCP-only Agents without shell', () => {
    const spec = { id: 'SP-001' as const, title: 'Records', state: 'CODE' as const, dependencies: [], acceptanceCriteria: ['AC-001'] };
    const reqCtx = buildAgentContext({
      delivery: { id: 'DLV-001', title: 'Records', state: 'REQUIREMENT' },
      activity: 'REQUIREMENT',
      artifacts: ['sdd/deliveries/DLV-001/requirement.md'],
      blockers: [],
      capabilities: { ...defaultCapabilities, mcp: true, shell: false },
    });
    const checkCtx = buildAgentContext({
      delivery: { id: 'DLV-001', title: 'Records', state: 'EXECUTION', specs: [spec] },
      activity: 'CODE',
      artifacts: ['sdd/deliveries/DLV-001/specs/SP-001/check.md'],
      blockers: [],
      method: 'native',
      capabilities: { ...defaultCapabilities, mcp: true, shell: false },
    });

    expect(reqCtx.prompt).toContain('sdd_submit_artifact');
    expect(reqCtx.prompt).not.toContain('sdd submit DLV-001');
    expect(checkCtx.prompt).toContain('sdd_submit_artifact');
    expect(checkCtx.prompt).toContain('evidence: { tests: ["<测试命令>: PASS"], build: "<构建命令>: PASS", staticChecks: ["<静态检查命令>: PASS"] }');
    expect(checkCtx.prompt).not.toContain('sdd submit DLV-001');
  });

  it.each(['PLAN', 'CHECK'] as const)('allows MCP-only %s submission with file access', (activity) => {
    const spec = { id: 'SP-001' as const, title: 'Records', state: 'READY' as const, dependencies: [], acceptanceCriteria: ['AC-001'] };
    const context = buildAgentContext({
      delivery: { id: 'DLV-001', title: 'Records', state: activity === 'PLAN' ? 'EXECUTION' : 'CHECK', specs: activity === 'PLAN' ? [spec] : [] },
      activity, artifacts: [], blockers: [], method: 'native',
      capabilities: { ...defaultCapabilities, mcp: true, shell: false },
    });
    expect(context.prompt).toContain('sdd_submit_artifact');
    expect(context.blockers).not.toEqual(expect.arrayContaining([expect.objectContaining({ code: 'SKILL_RUNTIME_CAPABILITY_MISSING' })]));
  });

  it('uses one MCP submission route even when the host has Shell', () => {
    const context = buildAgentContext({
      delivery: { id: 'DLV-001', title: 'Records', state: 'CHECK' },
      activity: 'CHECK', artifacts: [], blockers: [], method: 'native',
      capabilities: { mcp: true, shell: true },
    });
    expect(context.prompt).toContain('sdd_submit_artifact');
    expect(context.prompt).not.toContain('npx sdd submit');
  });

  it('does not treat undeclared subagents as unavailable for a recorded choice', () => {
    const context = buildAgentContext({
      delivery: { id: 'DLV-001', title: 'Records', state: 'EXECUTION', execution: { method: 'native', delegation: 'subagent', selectedBy: 'dev', selectedAt: new Date().toISOString() } },
      activity: 'CODE', artifacts: [], blockers: [],
    });
    expect(context.reviewCapability).toBe('unknown');
    expect(context.execution).toBe('subagent');
    expect(context.prompt).toContain('Confirm this host can dispatch subagents');
    expect(context.blockers).not.toContainEqual(expect.objectContaining({ code: 'EXECUTION_STRATEGY_UNAVAILABLE' }));
  });
});
