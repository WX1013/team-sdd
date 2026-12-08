import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ArtifactStore, designPath, requirementPath, specDirectory } from '../../src/artifacts/artifact-store.js';
import { LocalDeliveryRepository } from '../../src/storage/local-repositories.js';
import { independentReviewClause } from '../../src/runtime/review-policy.js';
import { createSddService } from '../../src/workflow/service.js';

const roots: string[] = [];
const validSpecBase = '# Spec\n\n## Goal\n\nRecords\n\n## Requirement Sources\n\nBaseline\n\n## Scope\n\nRecords\n\n## Out of Scope\n\nNone\n\n## Acceptance Criteria\n\n- AC-001 Create record\n\n## Dependencies\n\nNone\n\n## Constraints\n\nNone\n\n## Expected Impact\n\nLocal';
const validSpec = validSpecBase.replace('## Constraints\n\nNone', '## Constraints\n\n' + independentReviewClause);
const validDesign = '# Design\n\n## System Boundary\n\nLocal service\n\n## Overall Architecture\n\nSingle module\n\n## Module Design\n\nWorkflow service\n\n## Data Model\n\nDelivery metadata\n\n## API\n\nCLI\n\n## Core Flow\n\nApproved submissions\n\n## Permissions\n\nHuman approvals\n\n## Error Handling\n\nStructured findings\n\n## Performance\n\nLocal files\n\n## Security\n\nValidated paths\n\n## Observability\n\nEvent log\n\n## Deployment\n\nPackage install\n\n## Compatibility / Migration\n\nNone\n\n## Test Strategy\n\nIntegration tests\n\n## Technical Risks\n\nArtifact drift\n\n## Requirement Coverage\n\nNo stable requirement identifiers are present.';
const validPlan = '# Plan\n\n### Task 1: Create record\n\nCovers AC-001\n\n#### Test\n\n- [ ] unit test\n\n#### Implementation\n\n- [ ] create record\n\n#### Verification\n\n- [ ] npm test';
const validCheckBase = '# Check\n\n## Automated Verification\n\nTests PASS\nBuild PASS\nStatic Checks PASS\n\n## Acceptance Criteria\n\n- AC-001 PASS\n\n## Code Review\n\nCritical Issues: 0\nImportant Issues: 0\n\n## Fresh Verification Evidence\n\nCommand: npm test\nOccurred At: 2026-08-19T00:00:00Z\nResult: PASS';

const validCheck = validCheckBase + '\n\n## Independent Review\n\nReviewer: independent-subagent test-reviewer\nReviewed Version: fixture-revision\nScope: SP-001 requirements and implementation\nDispatch: test-host-record\nResult: PASS\nBlocking Issues: 0\nRe-review: No blocking fixes required';

async function createRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'team-sdd-execution-'));
  roots.push(root);
  return root;
}

async function setupExecution(service: ReturnType<typeof createSddService>, root: string, { submit = true, secondSpec = false } = {}): Promise<void> {
  await service.createDelivery({ id: 'DLV-001', title: 'Records', type: 'FEATURE_CHANGE' });
  await service.selectExecution({ deliveryId: 'DLV-001', method: 'native', delegation: 'inline', selectedBy: 'developer' });
  await service.decideDesign({ confirmation: 'cli-tty', deliveryId: 'DLV-001', required: false, reason: 'Small change', approvedBy: 'reviewer' });
  const requirement = requirementPath(root, 'DLV-001');
  await mkdir(join(requirement, '..'), { recursive: true });
  await writeFile(requirement, '# Requirement\n\n## Source\n\nPRD\n\n## Scope\n\nRecords\n\n## Baseline\n\nApproved');
  await service.approve({ confirmation: 'cli-tty', deliveryId: 'DLV-001', artifact: 'requirement', approvedBy: 'wangxin' });
  await service.submitArtifact({ deliveryId: 'DLV-001', kind: 'requirement' });
  await service.createSpecPack({ deliveryId: 'DLV-001', id: 'SP-001', title: 'Records', acceptanceCriteria: ['AC-001'] });
  const directory = specDirectory(root, 'DLV-001', 'SP-001');
  await writeFile(join(directory, 'spec.md'), validSpec);
  if (secondSpec) {
    await service.createSpecPack({ deliveryId: 'DLV-001', id: 'SP-002', title: 'More records', acceptanceCriteria: ['AC-001'] });
    await writeFile(join(specDirectory(root, 'DLV-001', 'SP-002'), 'spec.md'), validSpec);
  }
  await service.approve({ confirmation: 'cli-tty', deliveryId: 'DLV-001', artifact: 'spec', approvedBy: 'wangxin' });
  if (submit) await service.submitArtifact({ deliveryId: 'DLV-001', kind: 'spec', specId: 'SP-001' });
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })));
});

describe('Spec execution submission', () => {
  it.each([undefined, 'SP-001'] as const)('submits and audits the entire Spec set with optional legacy ID %s', async (specId) => {
    const root = await createRoot();
    const service = createSddService({ root });
    await service.init();
    await setupExecution(service, root, { submit: false });
    const deliveryId = 'DLV-001';
    const { delivery } = await service.getStatus({ deliveryId });
    await expect(service.submitArtifact({ deliveryId, kind: 'spec', specId })).resolves.toMatchObject({ deliveryState: 'EXECUTION' });
    const event = (await service.events({ deliveryId })).find((row) => row.metadata?.kind === 'spec');
    expect(event?.metadata).toMatchObject({ hash: await new ArtifactStore(root).hashSpecSet(delivery) });
    expect(event?.metadata).not.toHaveProperty('specId');
    await expect(service.verifyRepository({ mode: 'hook' })).resolves.toMatchObject({ ok: true });
    const path = join(root, '.sdd/events/DLV-001.jsonl');
    const oldEvent = { ...event, metadata: { kind: 'spec', specId: 'SP-001', hash: await new ArtifactStore(root).hash({ deliveryId, specId: 'SP-001', kind: 'spec' }) } };
    await writeFile(path, (await readFile(path, 'utf8')).replace(JSON.stringify(event), JSON.stringify(oldEvent)));
    await expect(service.verifyRepository({ mode: 'hook' })).resolves.toMatchObject({ ok: true });
  });

  it('rejects Check from persisted PLAN and requires explicit PASS evidence in CODE', async () => {
    const root = await createRoot();
    const service = createSddService({ root });
    await setupExecution(service, root);
    const deliveryId = 'DLV-001';
    const specId = 'SP-001';
    const repo = new LocalDeliveryRepository(root);
    const delivery = await repo.read(deliveryId);
    const pack = delivery.specs[0]!;
    const request = { deliveryId, specId, kind: 'check' } as const;
    await repo.save({ ...delivery, specs: [{ ...pack, state: 'PLAN' }] });
    await expect(service.submitArtifact(request)).rejects.toMatchObject({ code: 'CHECK_SUBMISSION_NOT_ALLOWED' });
    await repo.save({ ...delivery, specs: [{ ...pack, state: 'CODE' }] });
    await writeFile(join(specDirectory(root, deliveryId, specId), 'check.md'), validCheck);
    await expect(service.submitArtifact({ ...request, evidence: {
      tests: ['looks fine'], build: 'npm run build PASS', staticChecks: ['PASS: 42 tests'],
    } })).resolves.toMatchObject({ accepted: false, findings: expect.arrayContaining([
      expect.objectContaining({ code: 'CHECK_TEST_EVIDENCE_MISSING' }),
    ]) });
    await expect(service.submitArtifact({ ...request, evidence: {
      tests: ['npm test PASS'], build: 'Tests: PASS', staticChecks: ['PASS: 42 tests'],
    } })).resolves.toMatchObject({ accepted: true, specState: 'DONE' });
  });

  it('rejects invalid approvals and late Design changes before recording any state', async () => {
    const root = await createRoot();
    const service = createSddService({ root });
    const deliveryId = 'DLV-001';
    await service.createDelivery({ id: deliveryId, title: 'Feature', type: 'FEATURE_CHANGE' });
    const start = await service.events({ deliveryId });
    await expect(service.approve({ confirmation: 'cli-tty', deliveryId, artifact: 'check' as never, approvedBy: 'reviewer' })).rejects.toMatchObject({ code: 'APPROVAL_ARTIFACT_INVALID' });
    await expect(service.approve({ confirmation: 'cli-tty', deliveryId, artifact: 'requirement', approvedBy: ' ' })).rejects.toMatchObject({ code: 'APPROVER_REQUIRED' });
    await expect(service.approve({ confirmation: 'cli-tty', deliveryId, artifact: 'spec', approvedBy: 'reviewer' })).rejects.toMatchObject({ code: 'SPEC_PACK_MISSING' });
    await expect(service.events({ deliveryId })).resolves.toEqual(start);
    await service.decideDesign({ confirmation: 'cli-tty', deliveryId, required: true, reason: 'Needs design', approvedBy: 'reviewer' });
    await writeFile(requirementPath(root, deliveryId), '# Requirement\n\n## Source\n\nPRD\n\n## Scope\n\nRecords\n\n## Baseline\n\nApproved');
    await service.approve({ confirmation: 'cli-tty', deliveryId, artifact: 'requirement', approvedBy: 'reviewer' });
    await service.submitArtifact({ deliveryId, kind: 'requirement' });
    const design = await service.events({ deliveryId });
    await expect(service.decideDesign({ confirmation: 'cli-tty', deliveryId, required: false, reason: 'Too late', approvedBy: 'reviewer' })).rejects.toMatchObject({ code: 'DESIGN_DECISION_NOT_ALLOWED' });
    await expect(service.events({ deliveryId })).resolves.toEqual(design);
  });

  it('rejects out-of-phase submissions without changing state or events', async () => {
    const root = await createRoot();
    const service = createSddService({ root });
    await setupExecution(service, root, { submit: false });
    const request = { deliveryId: 'DLV-001', specId: 'SP-001' } as const;
    await writeFile(join(specDirectory(root, request.deliveryId, request.specId), 'plan.md'), validPlan);
    const before = await service.events(request);
    await expect(service.submitArtifact({ ...request, kind: 'plan' })).rejects.toMatchObject({ code: 'PLAN_SUBMISSION_NOT_ALLOWED' });
    await expect(service.submitArtifact({ ...request, kind: 'check' })).rejects.toMatchObject({ code: 'CHECK_SUBMISSION_NOT_ALLOWED' });
    await expect(service.events(request)).resolves.toEqual(before);
    await expect(service.getStatus(request)).resolves.toMatchObject({ delivery: { state: 'SPEC', specs: [{ state: 'READY' }] } });
  });

  it('serializes simultaneous Spec Check submissions from independent services', async () => {
    const root = await createRoot();
    const service = createSddService({ root });
    await setupExecution(service, root, { secondSpec: true });
    const deliveryId = 'DLV-001';
    const evidence = { tests: ['npm test: PASS'], build: 'npm run build: PASS', staticChecks: ['npm run typecheck: PASS'] };
    const specIds = ['SP-001', 'SP-002'] as const;
    for (const specId of specIds) {
      const directory = specDirectory(root, deliveryId, specId);
      await writeFile(join(directory, 'plan.md'), validPlan);
      await service.submitArtifact({ deliveryId, specId, kind: 'plan' });
      await writeFile(join(directory, 'check.md'), validCheck.replaceAll('SP-001', specId));
    }
    const results = await Promise.all(specIds.map((specId) => createSddService({ root }).submitArtifact({ deliveryId, specId, kind: 'check', evidence })));
    expect(results.every((result) => result.accepted)).toBe(true);
    const { delivery } = await service.getStatus({ deliveryId });
    expect(delivery.state).toBe('CHECK');
    expect(delivery.specs.map(({ state }) => state)).toEqual(['DONE', 'DONE']);
    const log = await service.events({ deliveryId });
    expect(log.filter((event) => event.type === 'spec.reviewed')).toHaveLength(2);
    expect(log.filter((event) => event.type === 'delivery.transitioned' && event.nextState === 'CHECK')).toHaveLength(1);
  });

  it('moves a planned Spec Pack through CODE and DONE then enters Delivery CHECK', async () => {
    const root = await createRoot();
    const service = createSddService({ root });
    await setupExecution(service, root);
    const directory = specDirectory(root, 'DLV-001', 'SP-001');
    await writeFile(join(directory, 'plan.md'), validPlan);

    await expect(service.submitArtifact({ deliveryId: 'DLV-001', kind: 'plan', specId: 'SP-001' })).resolves.toMatchObject({ advanced: true, specState: 'CODE' });
    await writeFile(join(directory, 'check.md'), validCheck);
    await expect(service.submitArtifact({ deliveryId: 'DLV-001', kind: 'check', specId: 'SP-001', evidence: { tests: ['npm test: PASS'], build: 'npm run build: PASS', staticChecks: ['npm run typecheck: PASS'] } })).resolves.toMatchObject({ advanced: true, specState: 'DONE', deliveryState: 'CHECK' });

    await writeFile(join(root, 'sdd/deliveries/DLV-001/check.md'), '# Delivery Check\n\nRequirement Coverage: 100%');
       await expect(service.submitArtifact({ deliveryId: 'DLV-001', kind: 'check', evidence: { integration: ['integration PASS'], regression: ['regression PASS'], deliveryAcceptance: ['acceptance PASS'] } })).resolves.toMatchObject({ advanced: true, deliveryState: 'DONE' });
  });

  it('returns a failed Spec Check from CODE to CODE with actionable evidence findings', async () => {
    const root = await createRoot();
    const service = createSddService({ root });
    await setupExecution(service, root);
    const directory = specDirectory(root, 'DLV-001', 'SP-001');
    await writeFile(join(directory, 'plan.md'), validPlan);
    await service.submitArtifact({ deliveryId: 'DLV-001', kind: 'plan', specId: 'SP-001' });
    const request = { deliveryId: 'DLV-001', kind: 'check', specId: 'SP-001' } as const;
    const submittedBefore = (await service.events(request)).filter((event) => event.type === 'artifact.submitted');
    await expect(service.submitArtifact(request)).resolves.toMatchObject({ accepted: false, findings: expect.arrayContaining([expect.objectContaining({ code: 'CHECK_ARTIFACT_MISSING' })]) });
    await writeFile(join(directory, 'check.md'), validCheck);

    await expect(service.submitArtifact({ deliveryId: 'DLV-001', kind: 'check', specId: 'SP-001', evidence: { tests: ['npm test → 42 passed'], build: '<构建命令>: PASS', staticChecks: [''] } })).resolves.toMatchObject({
      accepted: false,
      advanced: false,
      specState: 'CODE',
      findings: expect.arrayContaining([expect.objectContaining({ code: 'CHECK_TEST_EVIDENCE_MISSING', message: expect.stringContaining('PASS'), nextStep: expect.stringContaining('npm test: PASS') }),
        expect.objectContaining({ code: 'CHECK_BUILD_EVIDENCE_MISSING', message: expect.stringContaining('PASS') }),
        expect.objectContaining({ code: 'CHECK_STATIC_EVIDENCE_MISSING', message: expect.stringContaining('PASS') }),
      ]),
    });

    const failedCheck = (await service.events({ deliveryId: 'DLV-001' })).filter((event) => event.type === 'check.failed').at(-1);
    expect(failedCheck).toMatchObject({ type: 'check.failed', metadata: { specId: 'SP-001' } });
    expect(failedCheck?.metadata).not.toHaveProperty('previousState');
    expect(failedCheck?.metadata).not.toHaveProperty('nextState');
    expect((await service.events(request)).filter((event) => event.type === 'artifact.submitted')).toEqual(submittedBefore);
  });

  it('rejects Delivery Check without PASS evidence or completed Spec Packs', async () => {
    const root = await createRoot();
    const service = createSddService({ root });
    await service.createDelivery({ id: 'DLV-001', title: 'Records', type: 'APPLICATION_INIT' });
    const deliveries = join(root, 'sdd/deliveries/DLV-001');
    await mkdir(join(deliveries, 'specs/SP-001'), { recursive: true });
    await writeFile(join(deliveries, 'check.md'), '# Delivery Check\n\nRequirement Coverage: 100%');
    const deliveryPath = join(deliveries, 'delivery.yaml');
    await writeFile(deliveryPath, (await readFile(deliveryPath, 'utf8')).replace('state: REQUIREMENT', 'state: CHECK').replace('specs: []', 'specs:\n  - id: SP-001\n    title: Records\n    state: READY\n    dependencies: []\n    acceptanceCriteria: [AC-001]'));

    await expect(service.submitArtifact({ deliveryId: 'DLV-001', kind: 'check', evidence: { integration: ['integration'], regression: ['regression'], deliveryAcceptance: ['acceptance'] } })).resolves.toMatchObject({
      accepted: false,
      findings: expect.arrayContaining([
        expect.objectContaining({ code: 'DELIVERY_SPECS_NOT_DONE' }),
        expect.objectContaining({ code: 'DELIVERY_INTEGRATION_EVIDENCE_MISSING' }),
      ]),
    });
  });

  it('keeps a completed Delivery event history auditable after successful Spec and Delivery Checks', async () => {
    const root = await createRoot();
    const service = createSddService({ root });
    await service.init();
    await writeFile(join(root, 'package.json'), JSON.stringify({
      scripts: {
        test: 'node -e "process.exit(0)"',
        typecheck: 'node -e "process.exit(0)"',
        build: 'node -e "process.exit(0)"',
      },
    }));

    await service.createDelivery({ id: 'DLV-001', title: 'Records', type: 'APPLICATION_INIT' });
    const requirement = requirementPath(root, 'DLV-001');
    await mkdir(join(requirement, '..'), { recursive: true });
    await writeFile(requirement, '# Requirement\n\n## Source\n\nPRD\n\n## Scope\n\nRecords\n\n## Baseline\n\nApproved');
    await service.approve({ confirmation: 'cli-tty', deliveryId: 'DLV-001', artifact: 'requirement', approvedBy: 'wangxin' });
    await service.submitArtifact({ deliveryId: 'DLV-001', kind: 'requirement' });
    await writeFile(designPath(root, 'DLV-001'), validDesign);
    await service.approve({ confirmation: 'cli-tty', deliveryId: 'DLV-001', artifact: 'design', approvedBy: 'wangxin' });
    await service.submitArtifact({ deliveryId: 'DLV-001', kind: 'design' });
    await service.createSpecPack({ deliveryId: 'DLV-001', id: 'SP-001', title: 'Records', acceptanceCriteria: ['AC-001'] });
    await service.selectExecution({ deliveryId: 'DLV-001', method: 'native', delegation: 'inline', selectedBy: 'developer' });
    const directory = specDirectory(root, 'DLV-001', 'SP-001');
    await writeFile(join(directory, 'spec.md'), validSpec);
    await service.approve({ confirmation: 'cli-tty', deliveryId: 'DLV-001', artifact: 'spec', approvedBy: 'wangxin' });
    await service.submitArtifact({ deliveryId: 'DLV-001', kind: 'spec', specId: 'SP-001' });
    await writeFile(join(directory, 'plan.md'), validPlan);
    await service.submitArtifact({ deliveryId: 'DLV-001', kind: 'plan', specId: 'SP-001' });
    await writeFile(join(directory, 'check.md'), validCheck);
    await service.submitArtifact({ deliveryId: 'DLV-001', kind: 'check', specId: 'SP-001', evidence: { tests: ['npm test: PASS'], build: 'npm run build: PASS', staticChecks: ['npm run typecheck: PASS'] } });
    await writeFile(join(root, 'sdd/deliveries/DLV-001/check.md'), '# Delivery Check\n\nRequirement Coverage: 100%');
    await service.submitArtifact({ deliveryId: 'DLV-001', kind: 'check', evidence: { integration: ['integration PASS'], regression: ['regression PASS'], deliveryAcceptance: ['acceptance PASS'] } });

    const events = await service.events({ deliveryId: 'DLV-001' });
    const successfulSpecTransitions = events.filter((event) => event.type === 'spec.transitioned' && event.metadata?.specId === 'SP-001' && ['CODE', 'CHECK'].includes(String(event.metadata?.previousState)));
    expect(successfulSpecTransitions.map((event) => event.metadata)).toEqual([
      { specId: 'SP-001', previousState: 'CODE', nextState: 'CHECK' },
      { specId: 'SP-001', previousState: 'CHECK', nextState: 'DONE' },
    ]);
    const specDoneIndex = events.findIndex((event) => event.type === 'spec.transitioned' && event.metadata?.specId === 'SP-001' && event.metadata?.nextState === 'DONE');
    const deliveryCheckIndex = events.findIndex((event) => event.type === 'delivery.transitioned' && event.previousState === 'EXECUTION' && event.nextState === 'CHECK');
    expect(deliveryCheckIndex).toBeGreaterThan(specDoneIndex);
    await expect(service.verifyRepository({ mode: 'ci' })).resolves.toEqual({ ok: true, findings: [] });
    await expect(service.approve({ confirmation: 'cli-tty', deliveryId: 'DLV-001', artifact: 'requirement', approvedBy: 'reviewer' })).rejects.toMatchObject({ code: 'APPROVAL_NOT_ALLOWED' });
    await writeFile(join(root, 'sdd/deliveries/DLV-001/check.md'), '# Changed after completion');
    await expect(service.verifyRepository({ mode: 'hook' })).resolves.toMatchObject({
      ok: false, findings: expect.arrayContaining([expect.objectContaining({ code: 'DELIVERY_CHECK_RECORD_STALE' })]),
    });
  }, 20000);
});
