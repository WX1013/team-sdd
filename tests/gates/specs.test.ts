import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ArtifactStore, requirementPath, specDirectory } from '../../src/artifacts/artifact-store.js';
import type { DeliveryMetadata } from '../../src/domain/types.js';
import { evaluateCheckGate, evaluateDeliveryCheckGate, evaluatePlanGate, evaluateSpecGate } from '../../src/gates/specs.js';
import { independentReviewClause } from '../../src/runtime/review-policy.js';
import { renderArtifactTemplate } from '../../src/skills/registry.js';

const roots: string[] = [];
const requiredSpec = (dependencies: string, criteria = '- AC-001 Create record\n- AC-002 Validate record') => `# Spec\n\n## Goal\n\nDeliver capability\n\n## Requirement Sources\n\nRequirement Baseline\n\n## Scope\n\nIncluded\n\n## Out of Scope\n\nExcluded\n\n## Acceptance Criteria\n\n${criteria}\n\n## Dependencies\n\n${dependencies}\n\n## Constraints\n\nNone\n\n## Expected Impact\n\nLocal`;

async function createRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'team-sdd-spec-gates-'));
  roots.push(root);
  return root;
}

async function writeSpec(root: string, specId: 'SP-001' | 'SP-002', content: string): Promise<void> {
  const path = join(specDirectory(root, 'DLV-001', specId), 'spec.md');
  await mkdir(join(path, '..'), { recursive: true });
  await writeFile(path, content);
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const delivery: DeliveryMetadata = {
  id: 'DLV-001',
  title: 'Student records',
  type: 'APPLICATION_INIT',
  state: 'SPEC',
  approvals: {},
  specs: [
    { id: 'SP-001', title: 'Records', state: 'READY', dependencies: [], acceptanceCriteria: ['AC-001', 'AC-002'] },
    { id: 'SP-002', title: 'Validation', state: 'READY', dependencies: [], acceptanceCriteria: ['AC-001', 'AC-002'] },
  ],
};

describe('Spec Gates', () => {
  it('requires active Spec AC IDs to match metadata and preserves completed Packs', async () => {
    const root = await createRoot();
    await writeSpec(root, 'SP-001', requiredSpec('None', '- AC-001 record'));
    const artifacts = new ArtifactStore(root);
    const spec = delivery.specs[0]!;
    const run = (state: typeof spec.state) => evaluateSpecGate({ delivery: { ...delivery, specs: [{ ...spec, state }] }, artifacts });
    expect(await run('READY')).toMatchObject({ findings: expect.arrayContaining([
      expect.objectContaining({ code: 'SPEC_AC_METADATA_MISMATCH' }),
    ]) });
    expect(await run('DONE')).not.toMatchObject({ findings: expect.arrayContaining([
      expect.objectContaining({ code: 'SPEC_AC_METADATA_MISMATCH' }),
    ]) });
  });

  it('recognizes every generated Check prompt as unfilled', async () => {
    const root = await createRoot();
    const spec = delivery.specs[0]!;
    await writeSpec(root, 'SP-001', requiredSpec('None'));
    const checkSnapshot = renderArtifactTemplate({ kind: 'check', delivery, spec });
    const placeholders = checkSnapshot.match(/<[^>]+>/g) ?? [];
    expect(placeholders.length).toBeGreaterThan(10);
    for (const placeholder of placeholders) {
      const result = await evaluateCheckGate({ delivery, specId: spec.id, artifacts: new ArtifactStore(root), checkSnapshot: placeholder });
      expect(result).toMatchObject({ ok: false, findings: expect.arrayContaining([
        expect.objectContaining({ code: 'CHECK_TEMPLATE_UNFILLED' }),
      ]) });
    }
  });

  it('rejects cyclic Spec Pack dependencies', async () => {
    const root = await createRoot();
    await writeSpec(root, 'SP-001', requiredSpec('- SP-002'));
    await writeSpec(root, 'SP-002', requiredSpec('- SP-001'));

    const cyclic = { ...delivery, specs: [
      { ...delivery.specs[0]!, dependencies: ['SP-002' as const] },
      { ...delivery.specs[1]!, dependencies: ['SP-001' as const] },
    ] };
    const result = await evaluateSpecGate({ delivery: cyclic, artifacts: new ArtifactStore(root) });

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('Expected Spec Gate to be blocked');
    expect(result.findings).toContainEqual(expect.objectContaining({ code: 'SPEC_DEPENDENCY_CYCLE' }));
  });

  it('rejects a Plan that omits an acceptance criterion', async () => {
    const root = await createRoot();
    await writeSpec(root, 'SP-001', requiredSpec('None'));
    const planPath = join(specDirectory(root, 'DLV-001', 'SP-001'), 'plan.md');
    await writeFile(planPath, '# Plan\n\n### Task 1: Create record\n\nCovers AC-001\n\nVerification: unit test');

    const result = await evaluatePlanGate({ delivery, specId: 'SP-001', artifacts: new ArtifactStore(root) });

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('Expected Plan Gate to be blocked');
    expect(result.findings).toContainEqual(expect.objectContaining({ code: 'PLAN_AC_UNCOVERED' }));
  });

  it('requires Test, Implementation, and Verification in every Plan task and completed dependencies', async () => {
    const root = await createRoot();
    await writeSpec(root, 'SP-001', requiredSpec('None'));
    const dependent = { ...delivery, specs: [{ ...delivery.specs[0]!, dependencies: ['SP-002' as const] }, delivery.specs[1]!] };
    await writeFile(join(specDirectory(root, 'DLV-001', 'SP-001'), 'plan.md'), '# Plan\n\n### Task 1: Records\n\nCovers AC-001\n\n#### Test\n\n- [ ] test\n\n#### Verification\n\n- [ ] verify');
    const result = await evaluatePlanGate({ delivery: dependent, specId: 'SP-001', artifacts: new ArtifactStore(root) });
    expect(result).toMatchObject({ ok: false, findings: expect.arrayContaining([
      expect.objectContaining({ code: 'PLAN_TASK_IMPLEMENTATION_MISSING' }),
      expect.objectContaining({ code: 'PLAN_DEPENDENCY_NOT_DONE' }),
      expect.objectContaining({ code: 'SPEC_DEPENDENCIES_MISMATCH' }),
    ]) });
  });

  it('rejects a Spec Pack set that leaves a Requirement identifier uncovered', async () => {
    const root = await createRoot();
    const requirement = requirementPath(root, 'DLV-001');
    await mkdir(join(requirement, '..'), { recursive: true });
    await writeFile(requirement, '# Requirement\n\n## Source\n\nPRD\n\n## Scope\n\n- REQ-001 Records\n- REQ-002 Search\n\n## Business Rules\n\n- BR-001 Isolate tenants\n\n## Baseline\n\nApproved');
    await writeSpec(root, 'SP-001', requiredSpec('None').replace('Requirement Baseline', 'REQ-001'));
    await writeSpec(root, 'SP-002', requiredSpec('None').replace('Requirement Baseline', 'BR-001'));

    const result = await evaluateSpecGate({ delivery, artifacts: new ArtifactStore(root) });

    expect(result).toMatchObject({ ok: false, findings: expect.arrayContaining([
      expect.objectContaining({ code: 'SPEC_REQUIREMENT_COVERAGE_MISSING', message: expect.stringContaining('REQ-002') }),
    ]) });
  });

  it('reports a missing Spec artifact without throwing while checking approval', async () => {
    const root = await createRoot();
    const deliveryWithApproval: DeliveryMetadata = {
      ...delivery,
      approvals: {
        spec: {
          artifact: 'spec',
          hash: `sha256:${'0'.repeat(64)}`,
          actorType: 'human',
          approvedBy: 'reviewer',
          approvedAt: new Date().toISOString(),
        },
      },
    };

    const result = await evaluateSpecGate({ delivery: deliveryWithApproval, artifacts: new ArtifactStore(root) });

    expect(result).toMatchObject({ ok: false, findings: expect.arrayContaining([
      expect.objectContaining({ code: 'SPEC_ARTIFACT_MISSING' }),
    ]) });
  });

  it('rejects Check evidence without each AC PASS, clean review, and fresh verification evidence', async () => {
    const root = await createRoot();
    await writeSpec(root, 'SP-001', requiredSpec('None'));
    await writeFile(join(specDirectory(root, 'DLV-001', 'SP-001'), 'check.md'), '# Check\n\n## Automated Verification\n\nTests PASS\n\n## Acceptance Criteria\n\n- AC-001 PASS\n\n## Code Review\n\nCritical Issues: 1\nImportant Issues: 0\n\n## Fresh Verification Evidence\n\n');

    const result = await evaluateCheckGate({ delivery, specId: 'SP-001', artifacts: new ArtifactStore(root) });

    expect(result).toMatchObject({ ok: false, findings: expect.arrayContaining([
      expect.objectContaining({ code: 'CHECK_AC_UNCOVERED', message: expect.stringContaining('AC-002') }),
      expect.objectContaining({ code: 'CHECK_REVIEW_NOT_CLEAN' }),
      expect.objectContaining({ code: 'CHECK_FRESH_EVIDENCE_MISSING' }),
    ]) });
  });

  it('only accepts official Delivery Check results in visible Markdown and explicit evidence', async () => {
    const root = await createRoot();
    const artifacts = new ArtifactStore(root);
    const completed: DeliveryMetadata = { ...delivery, state: 'CHECK', specs: [] };
    const path = artifacts.path({ deliveryId: completed.id, kind: 'check' });
    await mkdir(join(path, '..'), { recursive: true });
    const writeCheck = (integration: string, summary = '') => writeFile(path, [
      '# Delivery Check', 'Requirement Coverage: 100%', summary, '',
      '## Integration Verification', integration, '',
      '## Regression Verification', 'Regression: PASS', '',
      '## Delivery Level Acceptance', 'Delivery Level Acceptance: PASS',
    ].join('\n'));
    const input = { delivery: completed, artifacts };
    const missingIntegration = {
      ok: false,
      findings: expect.arrayContaining([expect.objectContaining({ code: 'DELIVERY_INTEGRATION_EVIDENCE_MISSING' })]),
    };

    await writeCheck([
      '```markdown', 'Integration: PASS', '```',
      '~~~~text', '```', 'Integration: PASS', '~~~~',
      '<!--', 'Integration: PASS', '-->',
      '', '    Integration: PASS',
      '', 'Integration: 未执行',
    ].join('\n'));
    await expect(evaluateDeliveryCheckGate(input)).resolves.toMatchObject(missingIntegration);
    await expect(evaluateDeliveryCheckGate({
      ...input, evidence: { integration: ['Mock PASS', 'Regression: PASS', '```\nIntegration: PASS\n```'] },
    })).resolves.toMatchObject(missingIntegration);
    await expect(evaluateDeliveryCheckGate({
      ...input, evidence: { integration: ['Integration: PASS (Java ERROR responses match the contract)'] },
    })).resolves.toEqual({ ok: true });

    await writeCheck(['<!-- Integration: FAIL -->', 'Integration: PASS', '~~~text', 'Integration: FAIL', '~~~'].join('\n'));
    await expect(evaluateDeliveryCheckGate({
      ...input, evidence: { integration: ['The expected ERROR response was observed'] },
    })).resolves.toEqual({ ok: true });
    await expect(evaluateDeliveryCheckGate({
      ...input, evidence: { integration: ['Result: FAIL', 'PASS'] },
    })).resolves.toMatchObject(missingIntegration);
    await writeCheck('Integration: PASS', 'Integration FAIL');
    await expect(evaluateDeliveryCheckGate(input)).resolves.toMatchObject(missingIntegration);
    await writeCheck('- Evidence summary:\n  - Checks:\n    - Integration: PASS');
    await expect(evaluateDeliveryCheckGate(input)).resolves.toEqual({ ok: true });
  });

  it('rejects an unfilled Plan template and accepts a Check template once placeholders are replaced with PASS values', async () => {
    const root = await createRoot();
    const specContent = requiredSpec('None').replace('## Constraints\n\nNone', `## Constraints\n\n${independentReviewClause}`);
    await writeSpec(root, 'SP-001', specContent);
    const artifacts = new ArtifactStore(root);
    const approvedDelivery: DeliveryMetadata = {
      ...delivery,
      state: 'EXECUTION',
      execution: { method: 'native', delegation: 'inline', selectedBy: 'dev', selectedAt: new Date().toISOString() },
      specs: [{ id: 'SP-001', title: 'Records', state: 'READY', dependencies: [], acceptanceCriteria: ['AC-001', 'AC-002'] }],
      approvals: {},
    };
    approvedDelivery.approvals.spec = {
      artifact: 'spec',
      hash: await artifacts.hashSpecSet(approvedDelivery),
      actorType: 'human',
      approvedBy: 'lead',
      approvedAt: new Date().toISOString(),
    };

    for (const empty of ['', '   \n']) {
      await writeFile(artifacts.path({ deliveryId: approvedDelivery.id, specId: 'SP-001', kind: 'plan' }), empty);
      await expect(evaluatePlanGate({ delivery: approvedDelivery, specId: 'SP-001', artifacts })).resolves.toMatchObject({
        ok: false, findings: [expect.objectContaining({ code: 'PLAN_CONTENT_INVALID' })],
      });
    }

    const blankPlan = renderArtifactTemplate({
      kind: 'plan',
      delivery: approvedDelivery,
      spec: approvedDelivery.specs[0]!,
      specMarkdown: specContent,
    });
    await writeFile(join(specDirectory(root, 'DLV-001', 'SP-001'), 'plan.md'), blankPlan);
    await expect(evaluatePlanGate({ delivery: approvedDelivery, specId: 'SP-001', artifacts })).resolves.toMatchObject({
      ok: false,
      findings: expect.arrayContaining([expect.objectContaining({ code: 'PLAN_CONTENT_INVALID' })]),
    });

    const filledPlan = blankPlan.replaceAll(/\[\[SDD_TEMPLATE:[^\]]+\]\]/g, 'Verify Promise<void> and UI提示 <请说明原因> cleanly.');
    await writeFile(join(specDirectory(root, 'DLV-001', 'SP-001'), 'plan.md'), filledPlan);
    await expect(evaluatePlanGate({ delivery: approvedDelivery, specId: 'SP-001', artifacts })).resolves.toEqual({ ok: true });
    const planRef = { deliveryId: approvedDelivery.id, specId: 'SP-001', kind: 'plan' } as const;
    await writeFile(artifacts.path(planRef), `<!--\n${filledPlan}\n-->`);
    await expect(evaluatePlanGate({ delivery: approvedDelivery, specId: 'SP-001', artifacts })).resolves.toMatchObject({ ok: false });
    const splitTask = filledPlan.replace('#### Verification', '### Notes\n\n#### Verification');
    await writeFile(artifacts.path(planRef), splitTask);
    await expect(evaluatePlanGate({ delivery: approvedDelivery, specId: 'SP-001', artifacts })).resolves.toMatchObject({
      ok: false, findings: expect.arrayContaining([expect.objectContaining({ code: 'PLAN_TASK_VERIFICATION_MISSING' })]),
    });

    // Deleting placeholder lines without writing real steps must still fail Plan Gate.
    const strippedPlan = blankPlan.replaceAll(/- \[\[SDD_TEMPLATE:[^\]]+\]\]/g, '');
    await writeFile(join(specDirectory(root, 'DLV-001', 'SP-001'), 'plan.md'), strippedPlan);
    await expect(evaluatePlanGate({ delivery: approvedDelivery, specId: 'SP-001', artifacts })).resolves.toMatchObject({
      ok: false,
      findings: expect.arrayContaining([
        expect.objectContaining({ code: 'PLAN_TASK_TEST_MISSING' }),
        expect.objectContaining({ code: 'PLAN_TASK_IMPLEMENTATION_MISSING' }),
        expect.objectContaining({ code: 'PLAN_TASK_VERIFICATION_MISSING' }),
      ]),
    });

    // An empty Verification subsection followed by a higher-level ## Notes section must still fail Plan Gate.
    const planWithTrailingSection = [
      '# Plan',
      '',
      '### Task 1: Implement AC-1',
      '',
      'Covers AC-1',
      '',
      '#### Test',
      '',
      '- Write failing unit test for AC-1',
      '',
      '#### Implementation',
      '',
      '- Implement record endpoint',
      '',
      '#### Verification',
      '',
      '## Notes',
      '',
      '- Unrelated trailing notes outside Task 1',
    ].join('\n');
    await writeFile(join(specDirectory(root, 'DLV-001', 'SP-001'), 'plan.md'), planWithTrailingSection);
    await expect(evaluatePlanGate({ delivery: approvedDelivery, specId: 'SP-001', artifacts })).resolves.toMatchObject({
      ok: false,
      findings: expect.arrayContaining([
        expect.objectContaining({ code: 'PLAN_TASK_VERIFICATION_MISSING' }),
      ]),
    });

    // Delivery Check must not treat a later section's PASS as Integration PASS.
    const doneDelivery: DeliveryMetadata = {
      ...approvedDelivery,
      state: 'CHECK',
      specs: [{ ...approvedDelivery.specs[0]!, state: 'DONE' }],
    };
    await writeFile(join(root, 'sdd/deliveries/DLV-001/check.md'), [
      '# Delivery Check',
      '',
      'Requirement Coverage: 100%',
      '',
      '## Integration Verification',
      '',
      '- Mock: PASS',
      '- Integration: FAIL',
      '',
      '## Regression Verification',
      '',
      '- Regression: PASS',
      '',
      '## Delivery Level Acceptance',
      '',
      '- Delivery Level Acceptance: PASS',
    ].join('\n'));
    await expect(evaluateDeliveryCheckGate({ delivery: doneDelivery, artifacts })).resolves.toMatchObject({
      ok: false,
      findings: expect.arrayContaining([
        expect.objectContaining({ code: 'DELIVERY_INTEGRATION_EVIDENCE_MISSING' }),
      ]),
    });
    // Explicit FAIL in check.md must not be overridden by partial PASS evidence either.
    await expect(evaluateDeliveryCheckGate({
      delivery: doneDelivery,
      artifacts,
      evidence: { integration: ['Mock PASS', 'Integration FAIL'] },
    })).resolves.toMatchObject({
      ok: false,
      findings: expect.arrayContaining([
        expect.objectContaining({ code: 'DELIVERY_INTEGRATION_EVIDENCE_MISSING' }),
      ]),
    });

    // Remark lines with PASS (e.g. Mock PASS) do not count as official Integration PASS,
    // while prose remarks mentioning "error" do not falsely fail an official Integration: PASS line.
    await writeFile(join(root, 'sdd/deliveries/DLV-001/check.md'), [
      '# Delivery Check',
      '',
      'Requirement Coverage: 100%',
      '',
      '## Integration Verification',
      '',
      '- 备注：仅本地 Mock PASS，真实联调尚未执行',
      '',
      '## Regression Verification',
      '',
      '- Regression: PASS',
      '',
      '## Delivery Level Acceptance',
      '',
      '- Delivery Level Acceptance: PASS',
    ].join('\n'));
    await expect(evaluateDeliveryCheckGate({ delivery: doneDelivery, artifacts })).resolves.toMatchObject({
      ok: false,
      findings: expect.arrayContaining([
        expect.objectContaining({ code: 'DELIVERY_INTEGRATION_EVIDENCE_MISSING' }),
      ]),
    });

    await writeFile(join(root, 'sdd/deliveries/DLV-001/check.md'), [
      '# Delivery Check',
      '',
      'Requirement Coverage: 100%',
      '',
      '## Integration Verification',
      '',
      '- Local Integration: PASS',
      '- Integration: FAIL（对端未联通）',
      '',
      '## Regression Verification',
      '',
      '- Regression: PASS',
      '',
      '## Delivery Level Acceptance',
      '',
      '- Delivery Level Acceptance: PASS',
    ].join('\n'));
    await expect(evaluateDeliveryCheckGate({ delivery: doneDelivery, artifacts })).resolves.toMatchObject({
      ok: false,
      findings: expect.arrayContaining([
        expect.objectContaining({ code: 'DELIVERY_INTEGRATION_EVIDENCE_MISSING' }),
      ]),
    });

    await writeFile(join(root, 'sdd/deliveries/DLV-001/check.md'), [
      '# Delivery Check',
      '',
      'Requirement Coverage: 100%',
      '',
      '## Integration Verification',
      '',
      '- Integration: PASS（本地联调通过）',
      '- 备注：已验证 404 error 和 failed login 异常路径',
      '',
      '## Regression Verification',
      '',
      '- Regression: PASS(all green)',
      '',
      '## Delivery Level Acceptance',
      '',
      '- Delivery Level Acceptance: PASS',
    ].join('\n'));
    await expect(evaluateDeliveryCheckGate({ delivery: doneDelivery, artifacts })).resolves.toEqual({ ok: true });

    const blankCheck = renderArtifactTemplate({
      kind: 'check',
      delivery: approvedDelivery,
      spec: approvedDelivery.specs[0]!,
      specMarkdown: specContent,
    });
    const filledCheck = blankCheck
      .replaceAll(/<运行 [^>\n]+>/g, 'PASS')
      .replaceAll(/<核验完成后[^>\n]+>/g, 'PASS')
      .replaceAll(/<审查后填写真实数量>/g, '0')
      .replace('<真实审查者标识>', 'review-agent-1')
      .replace('<所审查的提交、工作树快照或其他可定位版本>', 'commit abc123')
      .replace('<本 Spec 的实现、需求和兼容性审查范围>', 'SP-001 full scope')
      .replace('<真实宿主调用标识或可查询记录引用>', 'dispatch-001')
      .replace('<审查完成后填写真实结论>', 'PASS')
      .replace('<阻塞问题数>', '0')
      .replace('<修复后的复审经过，或说明无阻塞修复>', 'No blocking fixes')
      .replace('<最后一次实际执行的验证命令>', 'npm test')
      .replace('<ISO-8601 执行时间>', '2026-12-02T16:00:00Z')
      .replace('<运行完成后填写真实结论>', 'PASS')
      .replaceAll(/<(?:说明本 Spec|说明接口或|仅当 AC)[^>\n]*>/g, 'No external integration applies.');
    await writeFile(join(specDirectory(root, 'DLV-001', 'SP-001'), 'check.md'), filledCheck);
    await expect(evaluateCheckGate({ delivery: approvedDelivery, specId: 'SP-001', artifacts })).resolves.toEqual({ ok: true });
    const checkRef = { deliveryId: approvedDelivery.id, specId: 'SP-001', kind: 'check' } as const;
    const passed = await artifacts.read(checkRef);
    for (const [heading, line, code] of [
      ['Automated Verification', 'Tests: FAILED (latest run)', 'CHECK_EVIDENCE_MISSING'],
      ['Acceptance Criteria', '- AC-001 FAIL', 'CHECK_AC_UNCOVERED'],
      ['Fresh Verification Evidence', '- Result: FAIL', 'CHECK_FRESH_EVIDENCE_MISSING'],
      ['Independent Review', 'Result: FAIL', 'CHECK_INDEPENDENT_REVIEW_MISSING'],
    ]) {
      await writeFile(artifacts.path(checkRef), passed.replace(`## ${heading}\n`, `## ${heading}\n${line}\n`));
      await expect(evaluateCheckGate({ delivery: approvedDelivery, specId: 'SP-001', artifacts })).resolves.toMatchObject({
        ok: false, findings: expect.arrayContaining([expect.objectContaining({ code })]),
      });
    }
    await writeFile(artifacts.path(checkRef), `${passed}\n## Independent Review\nResult: FAIL\n`);
    await expect(evaluateCheckGate({ delivery: approvedDelivery, specId: 'SP-001', artifacts })).resolves.toMatchObject({
      ok: false, findings: expect.arrayContaining([expect.objectContaining({ code: 'CHECK_INDEPENDENT_REVIEW_MISSING' })]),
    });
  });
});
