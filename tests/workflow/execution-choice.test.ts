import { LocalDeliveryRepository } from '../../src/storage/local-repositories.js';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { ArtifactStore, sha256 } from '../../src/artifacts/artifact-store.js';
import { runCli } from '../../src/cli.js';
import { createSddService } from '../../src/workflow/service.js';
import { createToolHandlers } from '../../src/mcp/tools.js';
import { createAgentContextService } from '../../src/workflow/agent-context-service.js';
import { independentReviewClause } from '../../src/runtime/review-policy.js';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'sdd-choice-'));
  roots.push(root);
  const service = createSddService({ root });
  await service.init();
  await service.createDelivery({ id: 'DLV-001', title: 'Backend records', type: 'FEATURE_CHANGE' });
  return { root, service };
}

it('records a human Delivery choice once and resolves it above changed project defaults through MCP', async () => {
  const { root, service } = await setup();
  const tools = createToolHandlers();
  await expect(tools.sdd_select_execution({
    root, deliveryId: 'DLV-001', method: 'native', delegation: 'inline', selectedBy: 'developer',
  })).resolves.toMatchObject({ ok: true });
  await service.setExecutionDefaults({ method: 'superpowers', delegation: 'subagent' });
  await expect(service.getStatus({ deliveryId: 'DLV-001' })).resolves.toMatchObject({
    delivery: { execution: { method: 'native', delegation: 'inline', selectedBy: 'developer' } },
  });
  const context = await createAgentContextService(service).getContext({ deliveryId: 'DLV-001', capabilities: { subagents: true } });
  expect(context.executionChoice).toMatchObject({ method: 'native', delegation: 'inline', source: 'delivery' });
  // Execution settings must not replace the Requirement skill.
  expect(context.skillRuntime.instructions).toContain('Read .agents/skills/requirement/SKILL.md (or the installed team-sdd:requirement Skill).');
  await expect(service.selectExecution({ deliveryId: 'DLV-001', method: 'superpowers', delegation: 'inline', selectedBy: 'developer' }))
    .rejects.toMatchObject({ code: 'EXECUTION_ALREADY_SELECTED' });
  expect((await service.events({ deliveryId: 'DLV-001' })).filter(event => event.type === 'execution.selected')).toHaveLength(1);
});

it('records at most one execution selection across concurrent services', async () => {
  const { root, service } = await setup();
  const choice = { deliveryId: 'DLV-001', method: 'native', delegation: 'inline', selectedBy: 'developer' } as const;
  const calls = await Promise.allSettled([service.selectExecution(choice), createSddService({ root }).selectExecution(choice)]);
  expect(calls.some(result => result.status === 'fulfilled')).toBe(true);
  for (const result of calls) {
    if (result.status === 'rejected') expect(result.reason).toMatchObject({ code: 'EXECUTION_SELECTION_IN_PROGRESS' });
  }
  await expect(service.selectExecution(choice)).resolves.toEqual({ ok: true });
  expect((await service.events({ deliveryId: choice.deliveryId })).filter(event => event.type === 'execution.selected')).toHaveLength(1);
});

it('requires the selected method and a real review record, preserving Spec approvals during execution', async () => {
  const { root, service } = await setup();
  await service.decideDesign({ deliveryId: 'DLV-001', required: false, reason: 'Existing architecture', approvedBy: 'developer' });
  const base = join(root, 'sdd/deliveries/DLV-001');
  await writeFile(join(base, 'requirement.md'), '# Requirement\n\n## Source\n\nPRD\n\n## Scope\n\nBackend only\n\n## Baseline\n\nRecords');
  await service.approve({ deliveryId: 'DLV-001', artifact: 'requirement', approvedBy: 'developer' });
  await service.submitArtifact({ deliveryId: 'DLV-001', kind: 'requirement' });
  await service.createSpecPack({ deliveryId: 'DLV-001', id: 'SP-001', title: 'Records API', acceptanceCriteria: ['AC-001'] });
  const pack = join(base, 'specs/SP-001');
  const spec = '# Spec\n\n## Goal\n\nRecords API\n\n## Requirement Sources\n\nBaseline\n\n## Scope\n\nBackend only\n\n## Out of Scope\n\nFrontend implementation\n\n## Acceptance Criteria\n\n- AC-001 Records endpoint\n\n## Dependencies\n\nNone\n\n## Constraints\n\n' + independentReviewClause + '\n\n## Expected Impact\n\nAPI';
  await writeFile(join(pack, 'spec.md'), spec);
  await service.approve({ deliveryId: 'DLV-001', artifact: 'spec', approvedBy: 'developer' });
  await service.submitArtifact({ deliveryId: 'DLV-001', kind: 'spec', specId: 'SP-001' });
  await writeFile(join(pack, 'plan.md'), '# Plan\n\n### Task 1: Records\n\nAC-001\n\n#### Test\n\nEndpoint test\n\n#### Implementation\n\nImplement API\n\n#### Verification\n\nRun checks');
  const submitPlan = () => service.submitArtifact({ deliveryId: 'DLV-001', kind: 'plan', specId: 'SP-001' });
  await expect(submitPlan()).resolves.toMatchObject({ accepted: false, findings: expect.arrayContaining([expect.objectContaining({ code: 'EXECUTION_CHOICE_MISSING' })]) });
  await service.selectExecution({ deliveryId: 'DLV-001', method: 'native', delegation: 'inline', selectedBy: 'developer' });
  await expect(submitPlan()).resolves.toMatchObject({ accepted: true, specState: 'CODE' });
  const context = await createAgentContextService(service).getContext({ deliveryId: 'DLV-001', capabilities: { subagents: false } });
  expect(context.blockers).toContainEqual(expect.objectContaining({ code: 'INDEPENDENT_REVIEW_UNAVAILABLE' }));
  const check = '# Check\n\n## Automated Verification\n\nTests PASS\nBuild PASS\nStatic Checks PASS\n\n## Acceptance Criteria\n\nAC-001 PASS\n\n## Code Review\n\nCritical Issues: 0\nImportant Issues: 0\n\n## Fresh Verification Evidence\n\nCommand: npm test\nOccurred At: 2026-11-13T00:00:00Z\nResult: PASS';
  await writeFile(join(pack, 'check.md'), check);
  const submitCheck = (subagents?: boolean) => service.submitArtifact({
    deliveryId: 'DLV-001', kind: 'check', specId: 'SP-001',
    capabilities: subagents === undefined ? undefined : { subagents },
    evidence: { tests: ['unit PASS'], build: 'build PASS', staticChecks: ['types PASS'] },
  });
  await expect(submitCheck()).resolves.toMatchObject({ accepted: false, findings: expect.arrayContaining([expect.objectContaining({ code: 'CHECK_INDEPENDENT_REVIEW_MISSING' })]) });
  const review = '\n\n## Independent Review\n\nReviewer: independent-subagent reviewer-1\nReviewed Version: revision-123\nScope: SP-001 implementation, requirements and API compatibility\nDispatch: host-tool-call-123\nResult: PASS\nBlocking Issues: 0\nRe-review: No blocking fixes required';
  for (const invalid of [review.replace('independent-subagent reviewer-1', 'self implementer'), review.replace('host-tool-call-123', 'unknown'), review.replace('Blocking Issues: 0', 'Blocking Issues: 1'), review.replace('Re-review: No blocking fixes required', '')]) {
    await writeFile(join(pack, 'check.md'), check + invalid);
    await expect(submitCheck(true)).resolves.toMatchObject({ accepted: false, findings: expect.arrayContaining([expect.objectContaining({ code: 'CHECK_INDEPENDENT_REVIEW_MISSING' })]) });
  }
  await writeFile(join(pack, 'check.md'), check + review);
  await expect(submitCheck(false)).resolves.toMatchObject({ accepted: false, findings: expect.arrayContaining([expect.objectContaining({ code: 'INDEPENDENT_REVIEW_UNAVAILABLE' })]) });
  await writeFile(join(pack, 'spec.md'), spec + '\nChanged after approval');
  await expect(submitCheck(true)).resolves.toMatchObject({ accepted: false, findings: expect.arrayContaining([expect.objectContaining({ code: 'SPEC_APPROVAL_MISSING' })]) });
  await writeFile(join(pack, 'spec.md'), spec);
  const readArtifact = ArtifactStore.prototype.read;
  let checkReads = 0;
  const readSpy = vi.spyOn(ArtifactStore.prototype, 'read').mockImplementation(function (this: ArtifactStore, reference) {
    if (reference.specId === 'SP-001' && reference.kind === 'check' && ++checkReads > 1) return Promise.resolve(check);
    return readArtifact.call(this, reference);
  });
  try {
    await expect(submitCheck(true)).resolves.toMatchObject({ accepted: true, specState: 'DONE' });
    expect(checkReads).toBe(1);
  } finally {
    readSpy.mockRestore();
  }
  expect((await service.getStatus({ deliveryId: 'DLV-001' })).delivery.specs[0]?.reviewCheckHash).toBe(sha256(check + review));
  // A backend-only Delivery may finish without pretending that the frontend was tested.
  await writeFile(join(base, 'check.md'), '# Delivery Check\n\nRequirement Coverage: 100%\n\nLocal integration PASS\nRegression PASS\nDelivery Acceptance PASS\n\nExternal E2E: not in scope, frontend owned by another developer');
  const submitDeliveryCheck = () => service.submitArtifact({ deliveryId: 'DLV-001', kind: 'check' });
  const eventsBefore = await service.events({ deliveryId: 'DLV-001' });
  await writeFile(join(pack, 'check.md'), check);
  await expect(submitDeliveryCheck()).resolves.toMatchObject({ accepted: false, deliveryState: 'CHECK', findings: expect.arrayContaining([expect.objectContaining({ code: 'SPEC_REVIEW_RECORD_STALE' })]) });
  await rm(join(pack, 'check.md'));
  await expect(submitDeliveryCheck()).resolves.toMatchObject({ accepted: false, deliveryState: 'CHECK', findings: expect.arrayContaining([expect.objectContaining({ code: 'SPEC_REVIEW_RECORD_STALE' })]) });
  expect(await service.events({ deliveryId: 'DLV-001' })).toEqual(eventsBefore);
  await writeFile(join(pack, 'check.md'), check + review);
  await expect(submitDeliveryCheck()).resolves.toMatchObject({ accepted: true, deliveryState: 'DONE' });
  await writeFile(join(pack, 'check.md'), check);
  const audit = await service.verify({ deliveryId: 'DLV-001' });
  expect(audit).toMatchObject({ ok: false, findings: expect.arrayContaining([expect.objectContaining({ code: 'SPEC_REVIEW_RECORD_STALE' })]) });
  expect((await readFile(join(base, 'delivery.yaml'), 'utf8'))).toContain('state: DONE');
});

it('supports explicit CLI selection and the legacy project strategy alias without changing the Delivery choice', async () => {
  const { root, service } = await setup();
  expect((await runCli(['config', 'set', 'execution.method', 'native'], root)).exitCode).toBe(0);
  expect((await runCli(['config', 'set', 'execution.strategy', 'inline'], root)).exitCode).toBe(0);
  expect((await runCli(['execution', 'select', 'DLV-001', '--method', 'native', '--delegation', 'inline', '--by', 'developer'], root)).exitCode).toBe(0);
  expect((await runCli(['config', 'show'], root)).stdout).toContain('execution.method: native');
  await expect(service.getStatus({ deliveryId: 'DLV-001' })).resolves.toMatchObject({ delivery: { execution: { method: 'native', delegation: 'inline' } } });
});

it('keeps Context and next on identical host capabilities and preserves unknown CLI capability', async () => {
  const { root, service } = await setup();
  await service.selectExecution({ deliveryId: 'DLV-001', method: 'superpowers', delegation: 'subagent', selectedBy: 'developer' });
  const repository = new LocalDeliveryRepository(root);
  const delivery = await repository.read('DLV-001');
  await repository.save({ ...delivery, state: 'EXECUTION', specs: [{ id: 'SP-001', title: 'Records', state: 'CODE', dependencies: [], acceptanceCriteria: ['AC-001'] }] });
  const tools = createToolHandlers();
  for (const subagents of [true, false]) {
    const args = { root, deliveryId: 'DLV-001', capabilities: { subagents } };
    for (const result of [await tools.sdd_get_context(args), await tools.sdd_next(args)]) {
      expect(result).toMatchObject({ ok: true, data: { skillRuntime: { execution: subagents ? 'subagent' : 'inline' } } });
      if (subagents) expect(result).toMatchObject({ data: { skillRuntime: { skills: expect.arrayContaining(['subagent-driven-development']) } } });
      else expect(result).toMatchObject({ data: { blockers: expect.arrayContaining([expect.objectContaining({ code: 'INDEPENDENT_REVIEW_UNAVAILABLE' })]) } });
    }
  }
  expect((await runCli(['next', 'DLV-001', '--subagents'], root)).stdout).toContain('Execution: subagent');
  const unknown = JSON.parse((await runCli(['agent', 'context', 'DLV-001', '--json'], root)).stdout);
  expect(unknown.reviewCapability).toBe('unknown');
  const unsupported = JSON.parse((await runCli(['agent', 'context', 'DLV-001', '--json', '--no-subagents'], root)).stdout);
  expect(unsupported.reviewCapability).toBe('unsupported');
});
