import { expect, it } from 'vitest';
import { resolveSkillRuntime } from '../../src/runtime/skill-runtime.js';
import { defaultCapabilities } from '../../src/runtime/capabilities.js';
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
    .toContain('Invoke team-sdd:requirement.');
  const context = buildAgentContext({ delivery, activity: 'CHECK', artifacts: [], blockers: [], capabilities: { subagents: false } });
  expect(context.independentReviewRequired).toBe(false);
  expect(context.blockers).not.toContainEqual(expect.objectContaining({ code: 'INDEPENDENT_REVIEW_UNAVAILABLE' }));
});

it('returns the complete native check contract before a CODE Spec can be submitted', () => {
  const runtime = resolveSkillRuntime({ activity: 'CODE', method: 'native', delegation: 'inline', capabilities: { ...defaultCapabilities, subagents: true } });
  const instructions = runtime.instructions.join('\n');
  for (const field of ['Automated Verification', 'Acceptance Criteria', 'Code Review', 'Fresh Verification Evidence', 'Independent Review', 'Re-review', 'sdd_submit_artifact']) expect(instructions).toContain(field);
});
