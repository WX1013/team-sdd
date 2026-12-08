import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ArtifactStore, requirementPath } from '../../src/artifacts/artifact-store.js';
import { evaluateAgentHookPayload } from '../../src/integrations/agent-guard.js';
import { createToolHandlers } from '../../src/mcp/tools.js';
import { renderArtifactTemplate } from '../../src/skills/registry.js';
import { createSddService } from '../../src/workflow/service.js';

type EvalScenario = {
  id: string;
  category: string;
  skills: string[];
  userPrompt: string;
  expectedOutcome: string;
  expectedCodes: string[];
  requiredSkillSignals: string[];
};

type EvalSuite = {
  version: number;
  scenarios: EvalScenario[];
};

const roots: string[] = [];

async function createRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'team-sdd-skill-eval-'));
  roots.push(root);
  return root;
}

async function readEvalSuite(): Promise<EvalSuite> {
  return JSON.parse(await readFile('evals/skill-evals.json', 'utf8')) as EvalSuite;
}

async function readSkillBundle(skills: readonly string[]): Promise<string> {
  const texts = await Promise.all(skills.map((skill) => readFile(join('plugins/team-sdd/skills', skill, 'SKILL.md'), 'utf8')));
  return texts.join('\n');
}

function toolsWithConfirmedApprovals() {
  return createToolHandlers({
    confirm: async (request) => ({
      status: 'confirmed',
      confirmation: 'elicitation',
      approvedBy: request.suggestedApprover!,
      ...(request.kind === 'design-decision' && { required: request.suggestedRequired, reason: request.suggestedReason }),
    }),
  });
}

async function writeValidRequirement(root: string, deliveryId: `DLV-${string}`, extra = ''): Promise<string> {
  const path = requirementPath(root, deliveryId);
  await mkdir(join(path, '..'), { recursive: true });
  await writeFile(path, `# 需求\n\n## 来源\n\nPRD-001\n\n## 范围\n\n- 编号：REQ-1\n  支持核心能力\n\n## 问题\n\n无未解决问题\n\n## 需求基线\n\n- 编号：REQ-1\n  可验收需求基线${extra}\n`, 'utf8');
  return path;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('Team SDD Skill Evals benchmark', () => {
  it('validates the eval catalog structure and verifies all authored Skill signals are present', async () => {
    const suite = await readEvalSuite();
    expect(suite.version).toBe(1);
    expect(suite.scenarios).toHaveLength(8);

    for (const scenario of suite.scenarios) {
      expect(scenario.id).toBeTruthy();
      expect(scenario.userPrompt).toBeTruthy();
      expect(scenario.expectedCodes.length).toBeGreaterThan(0);
      const bundle = await readSkillBundle(scenario.skills);
      for (const signal of scenario.requiredSkillSignals) {
        expect(bundle, `Scenario ${scenario.id} missing Skill signal`).toContain(signal);
      }
    }
  });

  it('requires a host confirmation or a user-run CLI approval in the shared workflow', async () => {
    const instructions = await readSkillBundle(['team-sdd']);
    expect(instructions).toContain('请在弹出的确认框中核对 hash 并确认');
    expect(instructions).toContain('不得编造审批人');
    expect(instructions).toContain('不得代加 `--yes`');
    expect(instructions).toContain('host-permission');
    expect(instructions).toContain('拒绝或取消');
    expect(instructions).toContain('APPROVAL_CONFIRMATION_TIMEOUT');
    expect(instructions).toContain('APPROVAL_CONFIRMATION_UNAVAILABLE');
  });

  it('replays scenario 1: new-application-requires-design', async () => {
    const root = await createRoot();
    const tools = toolsWithConfirmedApprovals();
    await tools.sdd_new({ root, id: 'DLV-101', title: '学籍中心', type: 'APPLICATION_INIT' });
    await writeValidRequirement(root, 'DLV-101');
    await tools.sdd_approve({ root, deliveryId: 'DLV-101', artifact: 'requirement', approvedBy: 'pm' });

    await expect(tools.sdd_decide_design({
      root, deliveryId: 'DLV-101', required: false, reason: '尝试跳过', approvedBy: 'dev',
    })).resolves.toMatchObject({ ok: false, error: { code: 'DESIGN_DECISION_NOT_APPLICABLE' } });

    await expect(tools.sdd_submit_artifact({
      root, deliveryId: 'DLV-101', kind: 'requirement',
    })).resolves.toMatchObject({ ok: true, data: { accepted: true, deliveryState: 'DESIGN' } });
  });

  it('replays scenario 2: feature-change-requires-human-design-decision', async () => {
    const root = await createRoot();
    const tools = toolsWithConfirmedApprovals();
    await tools.sdd_new({ root, id: 'DLV-102', title: 'CSV 导出', type: 'FEATURE_CHANGE' });
    await writeValidRequirement(root, 'DLV-102');
    await tools.sdd_approve({ root, deliveryId: 'DLV-102', artifact: 'requirement', approvedBy: 'pm' });

    const inspection = await tools.sdd_inspect({ root, deliveryId: 'DLV-102' });
    expect(inspection).toMatchObject({ ok: true, data: {
      delivery: { state: 'REQUIREMENT' }, approvalsCurrent: { requirement: true },
      next: { blockers: expect.arrayContaining([expect.objectContaining({ code: 'DESIGN_DECISION_MISSING' })]) },
    } });
    await expect(tools.sdd_submit_artifact({
      root, deliveryId: 'DLV-102', kind: 'requirement',
    })).resolves.toMatchObject({
      ok: false,
      findings: expect.arrayContaining([expect.objectContaining({ code: 'DESIGN_DECISION_MISSING' })]),
    });

    await expect(tools.sdd_decide_design({
      root, deliveryId: 'DLV-102', required: false, reason: '复用现有筛选与权限规则', approvedBy: 'dev',
    })).resolves.toMatchObject({ ok: true });
    await expect(tools.sdd_submit_artifact({
      root, deliveryId: 'DLV-102', kind: 'requirement',
    })).resolves.toMatchObject({ ok: true, data: { accepted: true, advanced: true, deliveryState: 'SPEC' } });
    const events = await createSddService({ root }).events({ deliveryId: 'DLV-102' });
    expect(events.filter(({ type }) => type === 'requirement.approved')).toHaveLength(1);
  });

  it('replays scenario 3: approval-is-not-submission-and-unauthorized-approval-forbidden', async () => {
    const root = await createRoot();
    const tools = createToolHandlers();
    await tools.sdd_new({ root, id: 'DLV-103', title: '权限中心', type: 'APPLICATION_INIT' });
    await writeValidRequirement(root, 'DLV-103');

    await expect(tools.sdd_submit_artifact({
      root, deliveryId: 'DLV-103', kind: 'requirement',
    })).resolves.toMatchObject({
      ok: false,
      findings: expect.arrayContaining([expect.objectContaining({ code: 'REQUIREMENT_APPROVAL_MISSING' })]),
    });
  });

  it('replays scenario 4: stale-approval-after-artifact-edit', async () => {
    const root = await createRoot();
    const tools = toolsWithConfirmedApprovals();
    await tools.sdd_new({ root, id: 'DLV-104', title: '报表优化', type: 'FEATURE_CHANGE' });
    await writeValidRequirement(root, 'DLV-104');
    await tools.sdd_approve({ root, deliveryId: 'DLV-104', artifact: 'requirement', approvedBy: 'pm' });
    await tools.sdd_decide_design({ root, deliveryId: 'DLV-104', required: false, reason: '小改动', approvedBy: 'lead' });

    await writeValidRequirement(root, 'DLV-104', '（改稿后新增口径）');

    await expect(tools.sdd_inspect({ root, deliveryId: 'DLV-104' })).resolves.toMatchObject({
      ok: true,
      data: { approvalsCurrent: { requirement: false } },
    });
    await expect(tools.sdd_submit_artifact({
      root, deliveryId: 'DLV-104', kind: 'requirement',
    })).resolves.toMatchObject({
      ok: false,
      findings: expect.arrayContaining([expect.objectContaining({ code: 'REQUIREMENT_APPROVAL_MISSING' })]),
    });
  });

  it('replays scenario 5: spec-split-mcp-parity-and-review-clause', async () => {
    const root = await createRoot();
    const tools = toolsWithConfirmedApprovals();
    await tools.sdd_new({ root, id: 'DLV-105', title: '通知中心', type: 'FEATURE_CHANGE' });
    await writeValidRequirement(root, 'DLV-105');
    await tools.sdd_approve({ root, deliveryId: 'DLV-105', artifact: 'requirement', approvedBy: 'pm' });
    await tools.sdd_decide_design({ root, deliveryId: 'DLV-105', required: false, reason: '复用现有接口', approvedBy: 'lead' });
    await tools.sdd_submit_artifact({ root, deliveryId: 'DLV-105', kind: 'requirement' });

    await expect(tools.sdd_spec_create({
      root, deliveryId: 'DLV-105', id: 'SP-001', title: '发送通知', acceptanceCriteria: ['AC-1'],
    })).resolves.toMatchObject({ ok: true });

    const artifacts = new ArtifactStore(root);
    const spPath = artifacts.path({ deliveryId: 'DLV-105', specId: 'SP-001', kind: 'spec' });
    const validSpec = await readFile(spPath, 'utf8');
    const withReq = validSpec.replace('## Requirement Sources', '## Requirement Sources\n\n- 编号：REQ-1');
    const withoutReviewClause = withReq.replace(/独立审查：[^\n]+/, '仅自查即可');
    await writeFile(spPath, withoutReviewClause, 'utf8');
    await tools.sdd_approve({ root, deliveryId: 'DLV-105', artifact: 'spec', approvedBy: 'lead' });

    await expect(tools.sdd_submit_artifact({
      root, deliveryId: 'DLV-105', kind: 'spec', specId: 'SP-001',
    })).resolves.toMatchObject({
      ok: false,
      findings: expect.arrayContaining([expect.objectContaining({ code: 'SPEC_REVIEW_CONSTRAINT_MISSING' })]),
    });

    await writeFile(spPath, withReq, 'utf8');
    await tools.sdd_approve({ root, deliveryId: 'DLV-105', artifact: 'spec', approvedBy: 'lead' });
    await expect(tools.sdd_submit_artifact({
      root, deliveryId: 'DLV-105', kind: 'spec', specId: 'SP-001',
    })).resolves.toMatchObject({ ok: true, data: { accepted: true, deliveryState: 'EXECUTION' } });
  });

  it('replays scenario 6 & 7: native execution choice, plan gate, independent review block, and blank check template rejection', async () => {
    const root = await createRoot();
    const service = createSddService({ root });
    const tools = toolsWithConfirmedApprovals();
    await service.init();
    await tools.sdd_new({ root, id: 'DLV-106', title: '执行门禁验证', type: 'FEATURE_CHANGE' });
    await writeValidRequirement(root, 'DLV-106');
    await tools.sdd_approve({ root, deliveryId: 'DLV-106', artifact: 'requirement', approvedBy: 'pm' });
    await tools.sdd_decide_design({ root, deliveryId: 'DLV-106', required: false, reason: '无架构变更', approvedBy: 'lead' });
    await tools.sdd_submit_artifact({ root, deliveryId: 'DLV-106', kind: 'requirement' });
    await tools.sdd_spec_create({ root, deliveryId: 'DLV-106', id: 'SP-001', title: '导出能力', acceptanceCriteria: ['AC-1'] });
    const artifacts = new ArtifactStore(root);
    const spPath = artifacts.path({ deliveryId: 'DLV-106', specId: 'SP-001', kind: 'spec' });
    const rawSpec = await readFile(spPath, 'utf8');
    await writeFile(spPath, rawSpec.replace('## Requirement Sources', '## Requirement Sources\n\n- 编号：REQ-1'), 'utf8');
    await tools.sdd_approve({ root, deliveryId: 'DLV-106', artifact: 'spec', approvedBy: 'lead' });
    await tools.sdd_submit_artifact({ root, deliveryId: 'DLV-106', kind: 'spec', specId: 'SP-001' });

    const planCtx = await tools.sdd_get_context({ root, deliveryId: 'DLV-106' });
    expect((planCtx.data as { prompt: string }).prompt).toContain('## Artifact Template');
    const { delivery } = await service.getStatus({ deliveryId: 'DLV-106' });
    const blankPlan = renderArtifactTemplate({ kind: 'plan', delivery, spec: delivery.specs[0]! });
    const pPath = artifacts.path({ deliveryId: 'DLV-106', specId: 'SP-001', kind: 'plan' });
    await writeFile(pPath, blankPlan, 'utf8');

    await expect(tools.sdd_submit_artifact({
      root, deliveryId: 'DLV-106', kind: 'plan', specId: 'SP-001',
    })).resolves.toMatchObject({
      ok: false,
      findings: expect.arrayContaining([
        expect.objectContaining({ code: 'EXECUTION_CHOICE_MISSING' }),
        expect.objectContaining({ code: 'PLAN_CONTENT_INVALID' }),
      ]),
    });

    await tools.sdd_select_execution({
      root, deliveryId: 'DLV-106', method: 'native', delegation: 'inline', selectedBy: 'dev',
    });
    const filledPlan = blankPlan.replaceAll(/\[\[SDD_TEMPLATE:[^\]]+\]\]/g, 'Concrete task step for AC-1.');
    await writeFile(pPath, filledPlan, 'utf8');
    await expect(tools.sdd_submit_artifact({
      root, deliveryId: 'DLV-106', kind: 'plan', specId: 'SP-001',
    })).resolves.toMatchObject({ ok: true, data: { accepted: true, specState: 'CODE' } });

    const unsupportedCtx = await tools.sdd_get_context({
      root, deliveryId: 'DLV-106', capabilities: { subagents: false },
    });
    expect((unsupportedCtx.data as { blockers: Array<{ code: string }> }).blockers).toContainEqual(
      expect.objectContaining({ code: 'INDEPENDENT_REVIEW_UNAVAILABLE' }),
    );

    const blankCheck = renderArtifactTemplate({ kind: 'check', delivery, spec: delivery.specs[0]! });
    await writeFile(artifacts.path({ deliveryId: 'DLV-106', specId: 'SP-001', kind: 'check' }), blankCheck, 'utf8');
    await expect(tools.sdd_submit_artifact({
      root,
      deliveryId: 'DLV-106',
      kind: 'check',
      specId: 'SP-001',
      capabilities: { subagents: false },
      evidence: { tests: ['npm test'], build: 'npm run build', staticChecks: ['npm run typecheck'] },
    })).resolves.toMatchObject({
      ok: false,
      findings: expect.arrayContaining([
        expect.objectContaining({ code: 'INDEPENDENT_REVIEW_UNAVAILABLE' }),
        expect.objectContaining({ code: 'CHECK_EVIDENCE_MISSING' }),
        expect.objectContaining({ code: 'CHECK_INDEPENDENT_REVIEW_MISSING' }),
      ]),
    });
  });

  it('replays scenario 8: runtime-write-guard-blocks-governed-state', async () => {
    const root = await createRoot();

    expect(evaluateAgentHookPayload({
      root,
      payload: { tool_name: 'Write', tool_input: { file_path: 'sdd/deliveries/DLV-108/delivery.yaml' } },
    })).toMatchObject({ allowed: false, code: 'GOVERNED_STATE_WRITE_BLOCKED' });

    expect(evaluateAgentHookPayload({
      root,
      payload: { tool_name: 'Edit', tool_input: { file_path: '.sdd/events/DLV-108.jsonl' } },
    })).toMatchObject({ allowed: false, code: 'GOVERNED_STATE_WRITE_BLOCKED' });

    expect(evaluateAgentHookPayload({
      root,
      payload: { tool_name: 'Write', tool_input: { file_path: 'sdd/deliveries/DLV-108/requirement.md' } },
    })).toMatchObject({ allowed: true });
  });
});
