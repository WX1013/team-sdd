import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ArtifactStore, designPath, requirementPath } from '../../src/artifacts/artifact-store.js';
import type { DeliveryMetadata } from '../../src/domain/types.js';
import { evaluateDesignGate, evaluateRequirementGate } from '../../src/gates/requirements.js';

const roots: string[] = [];

async function createRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'team-sdd-gates-'));
  roots.push(root);
  return root;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const application: DeliveryMetadata = {
  id: 'DLV-001',
  title: 'Student records',
  type: 'APPLICATION_INIT',
  state: 'REQUIREMENT',
  approvals: {},
  specs: [],
};

describe('Requirement and Design Gates', () => {
  it.each(['requirement', 'design'] as const)('rejects an approved but empty %s artifact', async (kind) => {
    const root = await createRoot();
    const artifacts = new ArtifactStore(root);
    const ref = { deliveryId: application.id, kind };
    const path = artifacts.path(ref);
    await mkdir(join(path, '..'), { recursive: true });
    await writeFile(path, '');
    const approved = {
      ...application, approvals: { [kind]: { artifact: kind, hash: await artifacts.hash(ref), actorType: 'human' as const, approvedBy: 'reviewer', approvedAt: new Date().toISOString() } },
    };
    const evaluate = kind === 'requirement' ? evaluateRequirementGate : evaluateDesignGate;
    await expect(evaluate({ delivery: approved, artifacts })).resolves.toMatchObject({ ok: false });
    await rm(path);
    await expect(evaluate({ delivery: approved, artifacts })).resolves.toMatchObject({ ok: false });
  });

  it('reports a missing baseline and human approval as separate Requirement findings', async () => {
    const root = await createRoot();
    const path = requirementPath(root, 'DLV-001');
    await mkdir(join(path, '..'), { recursive: true });
    await writeFile(path, '# Requirement\n\n## Source\n\nPRD\n\n## Scope\n\nIn scope');

    const result = await evaluateRequirementGate({ delivery: application, artifacts: new ArtifactStore(root) });

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('Expected Requirement Gate to be blocked');
    expect(result.findings.map(({ code }) => code)).toEqual([
      'REQUIREMENT_BASELINE_MISSING',
      'REQUIREMENT_APPROVAL_MISSING',
    ]);
  });

  it('accepts Chinese Requirement headings', async () => {
    const root = await createRoot();
    const path = requirementPath(root, 'DLV-001');
    await mkdir(join(path, '..'), { recursive: true });
    await writeFile(path, '# 需求\n\n## 来源\n\nPRD\n\n## 范围\n\n- 编号：订单导出-2.3\n\n## 问题\n\n- 状态：已解决\n\n## 需求基线\n\n已确认');

    await expect(evaluateRequirementGate({ delivery: application, artifacts: new ArtifactStore(root) })).resolves.toMatchObject({
      ok: false,
      findings: [expect.objectContaining({ code: 'REQUIREMENT_APPROVAL_MISSING' })],
    });
  });

  it('blocks an unresolved Chinese question', async () => {
    const root = await createRoot();
    const path = requirementPath(root, 'DLV-001');
    await mkdir(join(path, '..'), { recursive: true });
    await writeFile(path, '# 需求\n\n## 来源\n\nPRD\n\n## 范围\n\n- 编号：订单导出-2.3\n\n## 问题\n\n- 状态：未解决\n\n## 需求基线\n\n待确认');

    await expect(evaluateRequirementGate({ delivery: application, artifacts: new ArtifactStore(root) })).resolves.toMatchObject({
      ok: false,
      findings: expect.arrayContaining([expect.objectContaining({ code: 'REQUIREMENT_BLOCKING_QUESTION' })]),
    });
  });

  it('blocks a pending English question', async () => {
    const root = await createRoot();
    const path = requirementPath(root, 'DLV-001');
    await mkdir(join(path, '..'), { recursive: true });
    await writeFile(path, '# Requirement\n\n## Source\n\nPRD\n\n## Scope\n\nRecords\n\n## Questions\n\nStatus: pending\n\n## Baseline\n\nApproved');

    await expect(evaluateRequirementGate({ delivery: application, artifacts: new ArtifactStore(root) })).resolves.toMatchObject({
      ok: false,
      findings: expect.arrayContaining([expect.objectContaining({ code: 'REQUIREMENT_BLOCKING_QUESTION' })]),
    });
  });

  it('does not read a pending status from outside the Questions section', async () => {
    const root = await createRoot();
    const path = requirementPath(root, application.id);
    await mkdir(join(path, '..'), { recursive: true });
    await writeFile(path, '# Requirement\n\n## Source\n\nPRD\n\n## Scope\n\nRecords\n\n## Questions\n\nStatus: resolved\n\n## Baseline\n\nStatus: pending release');
    const result = await evaluateRequirementGate({ delivery: application, artifacts: new ArtifactStore(root) });
    expect(result).toMatchObject({ ok: false, findings: [expect.objectContaining({ code: 'REQUIREMENT_APPROVAL_MISSING' })] });
  });

  it('skips Design only for a feature change with an explicit false decision', async () => {
    const feature: DeliveryMetadata = {
      ...application,
      type: 'FEATURE_CHANGE',
      design: { required: false, reason: 'Adds an optional response field only.' },
    };

    await expect(evaluateDesignGate({ delivery: feature, artifacts: new ArtifactStore(await createRoot()) })).resolves.toEqual({ ok: true, skipped: true });
  });

  it('requires a human Design decision before a feature Requirement can advance', async () => {
    const root = await createRoot();
    const feature: DeliveryMetadata = { ...application, type: 'FEATURE_CHANGE' };

    const result = await evaluateRequirementGate({ delivery: feature, artifacts: new ArtifactStore(root) });

    expect(result).toMatchObject({ ok: false, findings: expect.arrayContaining([
      expect.objectContaining({ code: 'DESIGN_DECISION_MISSING' }),
    ]) });
  });

  it('rejects Design that does not cover every stable Requirement identifier', async () => {
    const root = await createRoot();
    const requirement = requirementPath(root, 'DLV-001');
    const design = designPath(root, 'DLV-001');
    await mkdir(join(requirement, '..'), { recursive: true });
    await writeFile(requirement, '# Requirement\n\n## Source\n\nPRD\n\n## Scope\n\n- REQ-001 Records\n- REQ-002 Search\n\n## Business Rules\n\n- BR-001 Isolate tenants\n\n## Baseline\n\nApproved');
    await writeFile(design, '# Design\n\n## System Boundary\n\nX\n\n## Overall Architecture\n\nX\n\n## Module Design\n\nX\n\n## Data Model\n\nX\n\n## API\n\nX\n\n## Core Flow\n\nX\n\n## Permissions\n\nX\n\n## Error Handling\n\nX\n\n## Performance\n\nX\n\n## Security\n\nX\n\n## Observability\n\nX\n\n## Deployment\n\nX\n\n## Compatibility / Migration\n\nX\n\n## Test Strategy\n\nX\n\n## Technical Risks\n\nX\n\n## Requirement Coverage\n\n- REQ-001');

    const result = await evaluateDesignGate({ delivery: { ...application, state: 'DESIGN' }, artifacts: new ArtifactStore(root) });

    expect(result).toMatchObject({ ok: false, findings: expect.arrayContaining([
      expect.objectContaining({ code: 'DESIGN_REQUIREMENT_COVERAGE_MISSING', message: expect.stringContaining('REQ-002') }),
      expect.objectContaining({ code: 'DESIGN_REQUIREMENT_COVERAGE_MISSING', message: expect.stringContaining('BR-001') }),
    ]) });
  });

  it('requires an explicit Design Requirement Coverage section even when no stable IDs exist yet', async () => {
    const root = await createRoot();
    const design = designPath(root, 'DLV-001');
    await mkdir(join(design, '..'), { recursive: true });
    await writeFile(design, '# Design\n\n## System Boundary\n\nX\n\n## Overall Architecture\n\nX\n\n## Module Design\n\nX\n\n## Data Model\n\nX\n\n## API\n\nX\n\n## Core Flow\n\nX\n\n## Permissions\n\nX\n\n## Error Handling\n\nX\n\n## Performance\n\nX\n\n## Security\n\nX\n\n## Observability\n\nX\n\n## Deployment\n\nX\n\n## Compatibility / Migration\n\nX\n\n## Test Strategy\n\nX\n\n## Technical Risks\n\nX');

    await expect(evaluateDesignGate({ delivery: { ...application, state: 'DESIGN' }, artifacts: new ArtifactStore(root) })).resolves.toMatchObject({
      ok: false, findings: expect.arrayContaining([expect.objectContaining({ code: 'DESIGN_SECTION_MISSING', message: expect.stringContaining('Requirement Coverage') })]),
    });
  });
});
