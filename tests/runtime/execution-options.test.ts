import { expect, it } from 'vitest';
import { resolveSkillRuntime } from '../../src/runtime/skill-runtime.js';
import { defaultCapabilities } from '../../src/runtime/capabilities.js';
import { defaultLogicalSkillRoutes } from '../../src/runtime/skill-routes.js';
import { buildAgentContext } from '../../src/runtime/agent-context.js';

it.each(['superpowers', 'native'] as const)('keeps inline %s implementation separate from mandatory review', method => {
  for (const activity of ['PLAN', 'CODE', 'CHECK'] as const) {
    const runtime = resolveSkillRuntime({ activity, method, delegation: 'inline', capabilities: { ...defaultCapabilities, subagents: true } });
    expect(runtime.instructions.join('\n')).not.toContain('Invoke superpowers:subagent-driven-development');
    expect(runtime.instructions.length).toBeGreaterThan(0);
    if (activity === 'CODE') expect(runtime.instructions.join('\n')).toContain('实现派发 0');
    if (activity === 'CODE' || activity === 'CHECK') expect(runtime.independentReviewRequired).toBe(true);
  }
});

it('native method does not erase pre-execution instructions, and Delivery CHECK does not start another Spec review', () => {
  const delivery = { id: 'DLV-001' as const, title: 'Records', state: 'CHECK' as const, specs: [] };
  expect(resolveSkillRuntime({ activity: 'REQUIREMENT', method: 'native', capabilities: defaultCapabilities }).instructions)
    .toContain('Read .agents/skills/requirement/SKILL.md (or the installed team-sdd:requirement Skill).');
  const context = buildAgentContext({ delivery, activity: 'CHECK', artifacts: [], blockers: [], capabilities: { subagents: false } });
  expect(context.independentReviewRequired).toBe(false);
  expect(context.blockers).not.toContainEqual(expect.objectContaining({ code: 'INDEPENDENT_REVIEW_UNAVAILABLE' }));
});

it.each([false, true])('returns the native check contract with the right transport (MCP: %s)', (mcp) => {
  const runtime = resolveSkillRuntime({ activity: 'CODE', method: 'native', delegation: 'auto', capabilities: { ...defaultCapabilities, mcp } });
  const instructions = runtime.instructions.join('\n');
  for (const field of ['Automated Verification', 'Acceptance Criteria', 'Code Review', 'Fresh Verification Evidence', 'Independent Review', 'Re-review']) expect(instructions).toContain(field);
  expect(instructions).toContain('实现派发 0');
  expect(runtime.implementationDispatch).toBe('none');
  expect(instructions).toContain(mcp ? 'sdd_submit_artifact' : 'sdd submit <Delivery ID> check');
  expect(instructions).toContain(mcp ? 'sdd_select_execution' : 'sdd execution select');
  if (!mcp) expect(instructions).not.toContain('sdd_submit_artifact');
});

it('uses the delegating executor even when the custom route only lists the inline executor', () => {
  const routes = { ...defaultLogicalSkillRoutes, implementation: { provider: 'superpowers' as const, skills: ['executing-plans'] } };
  const runtime = resolveSkillRuntime({ activity: 'CODE', delegation: 'subagent', routes, capabilities: { ...defaultCapabilities, subagents: true } });
  expect(runtime.skills).toEqual(['subagent-driven-development']);
  expect(runtime.implementationDispatch).toBe('allowed');
});

it('does not start a new check or ask for an execution choice on a completed Delivery', () => {
  const runtime = resolveSkillRuntime({ activity: 'DONE', method: 'native', capabilities: defaultCapabilities });
  expect(runtime.skills).toEqual([]);
  expect(runtime.instructions).toEqual(['Delivery is complete. No further action is required.']);
  expect(runtime.independentReviewRequired).toBe(false);
});
