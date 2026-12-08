import { appendFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { requirementPath } from '../../src/artifacts/artifact-store.js';
import { defaultProjectConfig, writeProjectConfig } from '../../src/config/project-config.js';
import { LocalDeliveryRepository } from '../../src/storage/local-repositories.js';
import { createSddService } from '../../src/workflow/service.js';

const roots: string[] = [];

async function createRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'team-sdd-audit-'));
  roots.push(root);
  return root;
}

async function createDelivery(root: string) {
  const service = createSddService({ root });
  await service.init();
  await service.createDelivery({ id: 'DLV-001', title: 'Student records', type: 'APPLICATION_INIT' });
  return service;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('read-only repository audit', () => {
  it('reports an interrupted metadata save and repairs only the recorded operation', async () => {
    const root = await createRoot();
    const service = await createDelivery(root);
    const deliveryId = 'DLV-001';
    const requirement = requirementPath(root, deliveryId);
    await writeFile(requirement, '# Requirement\n\n## Source\n\nPRD\n\n## Scope\n\nRecords\n\n## Baseline\n\nApproved.');
    await service.approve({ confirmation: 'cli-tty', deliveryId, artifact: 'requirement', approvedBy: 'reviewer' });
    const save = vi.spyOn(LocalDeliveryRepository.prototype, 'save').mockRejectedValueOnce(new Error('interrupted'));
    try {
      await expect(service.submitArtifact({ deliveryId, kind: 'requirement' })).rejects.toThrow('interrupted');
    } finally {
      save.mockRestore();
    }
    const history = await service.events({ deliveryId });
    await expect(service.verifyRepository({ mode: 'hook' })).resolves.toMatchObject({
      ok: false, findings: [expect.objectContaining({ code: 'WORKFLOW_WRITE_INTERRUPTED', nextStep: expect.stringContaining('repair DLV-001 --apply') })],
    });
    await expect(service.getStatus({ deliveryId })).resolves.toMatchObject({ delivery: { state: 'REQUIREMENT' } });
    await expect(service.repair({ deliveryId })).resolves.toMatchObject({ applied: false, actions: expect.arrayContaining(['Reconcile delivery.yaml with the recorded workflow operation.']) });
    await service.repair({ deliveryId, apply: true });
    await expect(service.getStatus({ deliveryId })).resolves.toMatchObject({ delivery: { state: 'DESIGN' } });
    await expect(service.verifyRepository({ mode: 'hook' })).resolves.toEqual({ ok: true, findings: [] });
    await expect(service.events({ deliveryId })).resolves.toEqual(history);
  });

  it('rejects a completed snapshot with missing required artifacts and approvals', async () => {
    const root = await createRoot();
    const service = await createDelivery(root);
    const repository = new LocalDeliveryRepository(root);
    const delivery = await repository.read('DLV-001');
    await repository.save({ ...delivery, state: 'DONE' });
    const result = await service.verifyRepository({ mode: 'ci' });
    expect(result.findings.map(({ code }) => code)).toEqual(expect.arrayContaining([
      'DELIVERY_APPROVAL_MISSING', 'SPEC_PACK_MISSING', 'DELIVERY_CHECK_RECORD_STALE', 'REQUIREMENT_ARTIFACT_MISSING',
    ]));
  });

  it('detects metadata that no longer agrees with the human approval and Design events', async () => {
    const root = await createRoot();
    const service = createSddService({ root });
    await service.init();
    const deliveryId = 'DLV-001';
    await service.createDelivery({ id: deliveryId, title: 'Feature', type: 'FEATURE_CHANGE' });
    await service.decideDesign({ confirmation: 'cli-tty', deliveryId, reason: 'Design is needed', required: true, approvedBy: 'reviewer' });
    await writeFile(requirementPath(root, deliveryId), 'draft');
    await service.approve({ confirmation: 'cli-tty', deliveryId, artifact: 'requirement', approvedBy: 'reviewer' });
    await expect(service.verifyRepository({ mode: 'hook' })).resolves.toEqual({ ok: true, findings: [] });
    const repository = new LocalDeliveryRepository(root);
    const delivery = await repository.read(deliveryId);
    await repository.save({
      ...delivery,
      approvals: { requirement: { ...delivery.approvals.requirement!, confirmation: 'elicitation' } },
      design: { ...delivery.design!, confirmation: 'elicitation' },
    });
    const result = await service.verifyRepository({ mode: 'hook' });
    expect(result.findings.map(({ code }) => code)).toEqual(expect.arrayContaining(['APPROVAL_EVENT_MISMATCH', 'DESIGN_DECISION_EVENT_MISMATCH']));
  });

  it('checks confirmation strength in CI and accepts legacy records', async () => {
    const root = await createRoot();
    const service = createSddService({ root });
    const { deliveryId } = await service.createDelivery({ title: 'Feature', type: 'FEATURE_CHANGE' });
    await writeFile(requirementPath(root, deliveryId), '# Draft');
    await writeProjectConfig(root, { ...defaultProjectConfig, approval: { minimumConfirmation: 'weak' } });
    await service.approve({ deliveryId, artifact: 'requirement', approvedBy: 'Reviewer', confirmation: 'cli-non-tty' });
    await service.decideDesign({ deliveryId, required: false, reason: 'Reviewed', approvedBy: 'Reviewer', confirmation: 'host-permission' });
    await writeProjectConfig(root, { ...defaultProjectConfig, approval: { minimumConfirmation: 'strong' } });
    const weakFindings = async () => (await service.verifyRepository({ mode: 'ci' })).findings
      .filter(({ code }) => code === 'APPROVAL_CONFIRMATION_TOO_WEAK');
    expect(await weakFindings()).toHaveLength(2);
    await expect(service.verifyRepository({ mode: 'hook' })).resolves.toEqual({ ok: true, findings: [] });

    const repository = new LocalDeliveryRepository(root);
    const delivery = await repository.read(deliveryId);
    await repository.save({ ...delivery, state: 'SPEC' });
    expect(await weakFindings()).toEqual([expect.objectContaining({ message: expect.stringContaining('requirement') })]);
    await repository.save({ ...delivery, state: 'DONE' });
    const completedFindings = (await service.verifyRepository({ mode: 'ci' })).findings.map(({ code }) => code);
    expect(completedFindings).not.toContain('APPROVAL_CONFIRMATION_TOO_WEAK');
    expect(completedFindings).toContain('DELIVERY_CHECK_RECORD_STALE');
    delete delivery.approvals.requirement?.confirmation;
    delete delivery.design?.confirmation;
    delete delivery.design?.approvedBy;
    await repository.save(delivery);
    const history = await service.events({ deliveryId });
    for (const event of history) delete event.metadata?.confirmation;
    const log = join(root, '.sdd/events', `${deliveryId}.jsonl`);
    await writeFile(log, history.map((event) => JSON.stringify(event)).join('\n') + '\n');
    expect(await weakFindings()).toEqual([]);
    await expect(service.verifyRepository({ mode: 'hook' })).resolves.toEqual({ ok: true, findings: [] });
  });

  it.each(['requirement.approved', 'design.decided'])('rejects an unknown confirmation on %s', async (type) => {
    const root = await createRoot();
    const service = createSddService({ root });
    const { deliveryId } = await service.createDelivery({ title: 'Feature', type: 'FEATURE_CHANGE' });
    await writeFile(requirementPath(root, deliveryId), '# Draft');
    await service.approve({ deliveryId, artifact: 'requirement', approvedBy: 'Reviewer', confirmation: 'cli-tty' });
    await service.decideDesign({ deliveryId, required: false, reason: 'Reviewed', approvedBy: 'Reviewer', confirmation: 'cli-tty' });
    const history = await service.events({ deliveryId });
    history.find((event) => event.type === type)!.metadata!.confirmation = 'agent';
    await writeFile(join(root, '.sdd/events', `${deliveryId}.jsonl`), history.map((event) => JSON.stringify(event)).join('\n') + '\n');
    const { findings } = await service.verifyRepository({ mode: 'hook' });
    expect(findings).toContainEqual(expect.objectContaining({ code: 'EVENT_FIELDS_INVALID', message: expect.stringContaining(type) }));
  });

  it('reports symbolic links in Delivery and Spec enumeration', async () => {
    const root = await createRoot();
    const external = await createRoot();
    const service = await createDelivery(root);
    const deliveryDir = join(root, 'sdd/deliveries');
    const specsDir = join(deliveryDir, 'DLV-001', 'specs');
    await mkdir(specsDir);
    const linkType = process.platform === 'win32' ? 'junction' : 'dir';
    await symlink(external, join(deliveryDir, 'DLV-002'), linkType);
    await symlink(external, join(specsDir, 'SP-001'), linkType);
    const result = await service.verifyRepository({ mode: 'hook' });
    expect(result.findings.map(({ code }) => code)).toEqual(expect.arrayContaining(['DELIVERY_METADATA_INVALID', 'SPEC_DIRECTORY_INVALID']));
    await expect(service.getStatus({ deliveryId: 'DLV-002' })).rejects.toMatchObject({ code: 'PROJECT_PATH_UNSAFE' });
    await expect(service.listDeliveries()).resolves.toMatchObject({ invalid: [expect.objectContaining({ id: 'DLV-002', code: 'PROJECT_PATH_UNSAFE' })] });
  });

  it('reports a malformed event row without changing metadata or events', async () => {
    const root = await createRoot();
    const service = await createDelivery(root);
    const metadataPath = join(root, 'sdd/deliveries/DLV-001/delivery.yaml');
    const eventsPath = join(root, '.sdd/events/DLV-001.jsonl');
    await appendFile(eventsPath, 'not-json\n');
    const metadataBefore = await readFile(metadataPath, 'utf8');
    const eventsBefore = await readFile(eventsPath, 'utf8');

    await expect(service.verifyRepository({ mode: 'hook' })).resolves.toMatchObject({
      ok: false,
      findings: expect.arrayContaining([expect.objectContaining({ code: 'EVENT_LOG_INVALID' })]),
    });
    await expect(readFile(metadataPath, 'utf8')).resolves.toBe(metadataBefore);
    await expect(readFile(eventsPath, 'utf8')).resolves.toBe(eventsBefore);
  });

  it('reports a Delivery transition event that disagrees with metadata', async () => {
    const root = await createRoot();
    const service = await createDelivery(root);
    const eventsPath = join(root, '.sdd/events/DLV-001.jsonl');
    await appendFile(eventsPath, `${JSON.stringify({
      type: 'delivery.transitioned',
      deliveryId: 'DLV-001',
      occurredAt: new Date().toISOString(),
      previousState: 'REQUIREMENT',
      nextState: 'DONE',
    })}\n`);

    await expect(service.verifyRepository({ mode: 'hook' })).resolves.toMatchObject({
      ok: false,
      findings: expect.arrayContaining([expect.objectContaining({ code: 'EVENT_DELIVERY_TRANSITION_INVALID' })]),
    });
  });

  it('reports an illegal Spec transition described by event metadata', async () => {
    const root = await createRoot();
    const service = await createDelivery(root);
    const eventsPath = join(root, '.sdd/events/DLV-001.jsonl');
    await appendFile(eventsPath, `${JSON.stringify({
      type: 'spec.transitioned',
      deliveryId: 'DLV-001',
      occurredAt: new Date().toISOString(),
      metadata: { specId: 'SP-001', previousState: 'READY', nextState: 'DONE' },
    })}\n`);

    await expect(service.verifyRepository({ mode: 'ci' })).resolves.toMatchObject({
      ok: false,
      findings: expect.arrayContaining([expect.objectContaining({ code: 'EVENT_SPEC_TRANSITION_INVALID' })]),
    });
  });

  it('handles large CI output and reports the failure tail', async () => {
    const root = await createRoot();
    const service = createSddService({ root });
    await service.init();
    const scripts = { test: 'node fixture.cjs', typecheck: 'node -v', build: 'node -v' };
    await writeFile(join(root, 'package.json'), JSON.stringify({ scripts }));
    const fixture = join(root, 'fixture.cjs');
    await writeFile(fixture, "process.stdout.write('x'.repeat(2 * 1024 * 1024));");
    await expect(service.verifyRepository({ mode: 'ci' })).resolves.toMatchObject({ ok: true });
    await appendFile(fixture, "process.stdout.write('fixture failure tail'); process.exitCode = 3;");
    await expect(service.verifyRepository({ mode: 'ci' })).resolves.toMatchObject({ ok: false, findings: [
      expect.objectContaining({ code: 'CI_CHECK_FAILED', message: expect.stringContaining('fixture failure tail') }),
    ] });
  }, 15000);

  it('runs the active Gate for every Delivery in CI mode', async () => {
    const root = await createRoot();
    const service = await createDelivery(root);
    await service.createDelivery({ id: 'DLV-002', title: 'Accounts', type: 'APPLICATION_INIT' });

    await writeFile(join(root, 'package.json'), JSON.stringify({ scripts: {
      test: 'node -v', typecheck: 'node -v', build: 'node -v',
    } }));
    const result = await service.verifyRepository({ mode: 'ci' });

    expect(result).toMatchObject({ ok: true });
    for (const code of ['REQUIREMENT_ARTIFACT_MISSING', 'REQUIREMENT_APPROVAL_MISSING']) {
      const matching = result.findings.filter((entry) => entry.code === code);
      expect(matching).toHaveLength(2);
      expect(matching.every((entry) => entry.severity === 'info')).toBe(true);
    }
    await expect(service.verifyRepository({ mode: 'ci', strictActive: true })).resolves.toMatchObject({
      ok: false,
      findings: expect.arrayContaining([expect.objectContaining({ code: 'REQUIREMENT_ARTIFACT_MISSING', severity: 'error' })]),
    });
    await writeFile(join(root, 'package.json'), JSON.stringify({ scripts: {
      test: 'node -e "process.exit(17)"', typecheck: 'node -v', build: 'node -v',
    } }));
    await expect(service.verifyRepository({ mode: 'ci' })).resolves.toMatchObject({
      ok: false,
      findings: expect.arrayContaining([expect.objectContaining({ code: 'CI_CHECK_FAILED', severity: 'error' })]),
    });
  });

  it('reports an event whose Delivery ID does not match its log', async () => {
    const root = await createRoot();
    const service = await createDelivery(root);
    await appendFile(join(root, '.sdd/events/DLV-001.jsonl'), `${JSON.stringify({
      type: 'artifact.submitted',
      deliveryId: 'DLV-002',
      occurredAt: new Date().toISOString(),
    })}\n`);

    await expect(service.verifyRepository({ mode: 'hook' })).resolves.toMatchObject({
      ok: false,
      findings: expect.arrayContaining([expect.objectContaining({ code: 'EVENT_DELIVERY_ID_INVALID' })]),
    });
  });

  it('reports an unknown event type instead of silently accepting it', async () => {
    const root = await createRoot();
    const service = await createDelivery(root);
    await appendFile(join(root, '.sdd/events/DLV-001.jsonl'), `${JSON.stringify({
      type: 'made.up',
      deliveryId: 'DLV-001',
      occurredAt: new Date().toISOString(),
    })}\n`);

    await expect(service.verifyRepository({ mode: 'hook' })).resolves.toMatchObject({
      ok: false,
      findings: expect.arrayContaining([expect.objectContaining({ code: 'EVENT_TYPE_UNKNOWN' })]),
    });
  });

  it('reports an event with a non-ISO timestamp', async () => {
    const root = await createRoot();
    const service = await createDelivery(root);
    await appendFile(join(root, '.sdd/events/DLV-001.jsonl'), `${JSON.stringify({
      type: 'artifact.submitted',
      deliveryId: 'DLV-001',
      occurredAt: 'yesterday',
    })}\n`);

    await expect(service.verifyRepository({ mode: 'hook' })).resolves.toMatchObject({
      ok: false,
      findings: expect.arrayContaining([expect.objectContaining({ code: 'EVENT_LOG_INVALID' })]),
    });
  });

  it('reconciles metadata against the last valid Delivery transition', async () => {
    const root = await createRoot();
    const service = await createDelivery(root);
    const deliveries = new LocalDeliveryRepository(root);
    const delivery = await deliveries.read('DLV-001');
    await deliveries.save({ ...delivery, state: 'SPEC' });
    const eventsPath = join(root, '.sdd/events/DLV-001.jsonl');
    await appendFile(eventsPath, `${JSON.stringify({
      type: 'delivery.transitioned',
      deliveryId: 'DLV-001',
      occurredAt: new Date().toISOString(),
      previousState: 'REQUIREMENT',
      nextState: 'DESIGN',
    })}\n`);
    await appendFile(eventsPath, `${JSON.stringify({
      type: 'delivery.transitioned',
      deliveryId: 'DLV-001',
      occurredAt: new Date().toISOString(),
      previousState: 'DESIGN',
      nextState: 'DONE',
    })}\n`);

    await expect(service.verifyRepository({ mode: 'hook' })).resolves.toMatchObject({
      ok: false,
      findings: expect.arrayContaining([expect.objectContaining({
        code: 'EVENT_DELIVERY_TRANSITION_INVALID',
        message: 'Latest Delivery transition ends in DESIGN, but metadata is SPEC.',
      })]),
    });
  });

  it('reports stale approval hashes in hook mode', async () => {
    const root = await createRoot();
    const service = await createDelivery(root);
    const path = requirementPath(root, 'DLV-001');
    await mkdir(join(path, '..'), { recursive: true });
    await writeFile(path, '# Requirement\n\n## Source\n\nPRD\n\n## Scope\n\nRecords\n\n## Baseline\n\nApproved scope');
    await service.approve({ confirmation: 'cli-tty', deliveryId: 'DLV-001', artifact: 'requirement', approvedBy: 'reviewer' });
    await appendFile(path, '\nChanged after approval.\n');

    await expect(service.verifyRepository({ mode: 'hook' })).resolves.toMatchObject({
      ok: false,
      findings: expect.arrayContaining([expect.objectContaining({ code: 'REQUIREMENT_APPROVAL_STALE' })]),
    });
  });

  it('converts invalid project configuration into a finding', async () => {
    const root = await createRoot();
    const service = await createDelivery(root);
    await writeFile(join(root, '.sdd/config.yaml'), 'version: 1\nexecution:\n  strategy: remote\n');

    await expect(service.verifyRepository({ mode: 'hook' })).resolves.toMatchObject({
      ok: false,
      findings: expect.arrayContaining([expect.objectContaining({ code: 'PROJECT_CONFIG_INVALID' })]),
    });
  });

  it('keeps normal verification compatible for one Delivery and includes audit findings', async () => {
    const root = await createRoot();
    const service = await createDelivery(root);
    await appendFile(join(root, '.sdd/events/DLV-001.jsonl'), 'not-json\n');

    await expect(service.verify({ deliveryId: 'DLV-001' })).resolves.toMatchObject({
      activity: 'REQUIREMENT',
      ok: false,
      findings: expect.arrayContaining([
        expect.objectContaining({ code: 'REQUIREMENT_ARTIFACT_MISSING' }),
        expect.objectContaining({ code: 'EVENT_LOG_INVALID' }),
      ]),
    });
  });

  it('rejects a legal Delivery edge that is disconnected from the derived event state', async () => {
    const root = await createRoot();
    const service = await createDelivery(root);
    await appendFile(join(root, '.sdd/events/DLV-001.jsonl'), `${JSON.stringify({
      type: 'delivery.transitioned',
      deliveryId: 'DLV-001',
      occurredAt: new Date().toISOString(),
      previousState: 'DESIGN',
      nextState: 'SPEC',
    })}\n`);

    await expect(service.verifyRepository({ mode: 'hook' })).resolves.toMatchObject({
      findings: expect.arrayContaining([expect.objectContaining({
        code: 'EVENT_DELIVERY_HISTORY_INVALID',
        message: expect.stringContaining('expected REQUIREMENT'),
      })]),
    });
  });

  it('rejects duplicate Delivery transitions even when each individual edge is legal', async () => {
    const root = await createRoot();
    const service = await createDelivery(root);
    const deliveries = new LocalDeliveryRepository(root);
    const delivery = await deliveries.read('DLV-001');
    await deliveries.save({ ...delivery, state: 'DESIGN' });
    const eventsPath = join(root, '.sdd/events/DLV-001.jsonl');
    const transition = { type: 'delivery.transitioned', deliveryId: 'DLV-001', occurredAt: new Date().toISOString(), previousState: 'REQUIREMENT', nextState: 'DESIGN' };
    await appendFile(eventsPath, `${JSON.stringify(transition)}\n${JSON.stringify({ ...transition, occurredAt: new Date(Date.now() + 1).toISOString() })}\n`);

    await expect(service.verifyRepository({ mode: 'hook' })).resolves.toMatchObject({
      findings: expect.arrayContaining([expect.objectContaining({ code: 'EVENT_DELIVERY_HISTORY_INVALID' })]),
    });
  });

  it('rejects a Spec transition without a preceding spec.created anchor', async () => {
    const root = await createRoot();
    const service = await createDelivery(root);
    const deliveries = new LocalDeliveryRepository(root);
    const delivery = await deliveries.read('DLV-001');
    await deliveries.save({ ...delivery, specs: [{ id: 'SP-001', title: 'Records', state: 'PLAN', dependencies: [], acceptanceCriteria: ['AC-1'] }] });
    await appendFile(join(root, '.sdd/events/DLV-001.jsonl'), `${JSON.stringify({
      type: 'spec.transitioned',
      deliveryId: 'DLV-001',
      occurredAt: new Date().toISOString(),
      metadata: { specId: 'SP-001', previousState: 'READY', nextState: 'PLAN' },
    })}\n`);

    await expect(service.verifyRepository({ mode: 'hook' })).resolves.toMatchObject({
      findings: expect.arrayContaining([expect.objectContaining({ code: 'EVENT_SPEC_HISTORY_INVALID' })]),
    });
  });

  it('rejects duplicate legal Spec transitions after the READY anchor', async () => {
    const root = await createRoot();
    const service = await createDelivery(root);
    const deliveries = new LocalDeliveryRepository(root);
    const delivery = await deliveries.read('DLV-001');
    await deliveries.save({ ...delivery, specs: [{ id: 'SP-001', title: 'Records', state: 'PLAN', dependencies: [], acceptanceCriteria: ['AC-1'] }] });
    const eventsPath = join(root, '.sdd/events/DLV-001.jsonl');
    const transition = { type: 'spec.transitioned', deliveryId: 'DLV-001', occurredAt: new Date().toISOString(), metadata: { specId: 'SP-001', previousState: 'READY', nextState: 'PLAN' } };
    await appendFile(eventsPath, `${JSON.stringify({ type: 'spec.created', deliveryId: 'DLV-001', occurredAt: new Date().toISOString(), metadata: { specId: 'SP-001' } })}\n${JSON.stringify(transition)}\n${JSON.stringify({ ...transition, occurredAt: new Date(Date.now() + 1).toISOString() })}\n`);

    await expect(service.verifyRepository({ mode: 'hook' })).resolves.toMatchObject({
      findings: expect.arrayContaining([expect.objectContaining({ code: 'EVENT_SPEC_HISTORY_INVALID' })]),
    });
  });

  it('rejects a Spec Pack declared in metadata without its spec.created anchor', async () => {
    const root = await createRoot();
    const service = await createDelivery(root);
    const deliveries = new LocalDeliveryRepository(root);
    const delivery = await deliveries.read('DLV-001');
    await deliveries.save({ ...delivery, specs: [{ id: 'SP-001', title: 'Records', state: 'READY', dependencies: [], acceptanceCriteria: ['AC-1'] }] });

    await expect(service.verifyRepository({ mode: 'hook' })).resolves.toMatchObject({
      findings: expect.arrayContaining([expect.objectContaining({
        code: 'EVENT_SPEC_HISTORY_INVALID',
        message: expect.stringContaining('missing its spec.created'),
      })]),
    });
  });

  it('rejects an event log without its delivery.created REQUIREMENT anchor', async () => {
    const root = await createRoot();
    const service = await createDelivery(root);
    await writeFile(join(root, '.sdd/events/DLV-001.jsonl'), '');

    await expect(service.verifyRepository({ mode: 'hook' })).resolves.toMatchObject({
      findings: expect.arrayContaining([expect.objectContaining({
        code: 'EVENT_DELIVERY_HISTORY_INVALID',
        message: expect.stringContaining('missing its delivery.created'),
      })]),
    });
  });

  it('rejects metadata whose embedded Delivery ID differs from its directory', async () => {
    const root = await createRoot();
    const service = await createDelivery(root);
    const metadataPath = join(root, 'sdd/deliveries/DLV-001/delivery.yaml');
    const metadata = await readFile(metadataPath, 'utf8');
    await writeFile(metadataPath, metadata.replace('id: DLV-001', 'id: DLV-002'));

    await expect(service.verifyRepository({ mode: 'hook' })).resolves.toMatchObject({
      findings: expect.arrayContaining([expect.objectContaining({
        code: 'DELIVERY_METADATA_INVALID',
        message: expect.stringContaining('does not match requested Delivery ID'),
      })]),
    });
  });

  it('reports inconsistent Spec dependencies and approval metadata', async () => {
    const root = await createRoot();
    const service = await createDelivery(root);
    const deliveries = new LocalDeliveryRepository(root);
    const delivery = await deliveries.read('DLV-001');
    await deliveries.save({
      ...delivery,
      state: 'DONE',
      approvals: {
        requirement: {
          artifact: 'design', hash: `sha256:${'0'.repeat(64)}`, actorType: 'human', approvedBy: 'reviewer', approvedAt: new Date().toISOString(),
        },
      },
      specs: [
        { id: 'SP-001', title: 'Records', state: 'READY', dependencies: ['SP-001', 'SP-999'], acceptanceCriteria: ['AC-001'] },
        { id: 'SP-001', title: 'Duplicate', state: 'READY', dependencies: [], acceptanceCriteria: ['AC-002'] },
      ],
    });

    await expect(service.verifyRepository({ mode: 'hook' })).resolves.toMatchObject({
      ok: false,
      findings: expect.arrayContaining([
        expect.objectContaining({ code: 'DELIVERY_SPEC_ID_DUPLICATE' }),
        expect.objectContaining({ code: 'DELIVERY_SPEC_SELF_DEPENDENCY' }),
        expect.objectContaining({ code: 'DELIVERY_SPEC_DEPENDENCY_UNKNOWN' }),
        expect.objectContaining({ code: 'DELIVERY_APPROVAL_ARTIFACT_MISMATCH' }),
        expect.objectContaining({ code: 'DELIVERY_DONE_WITH_INCOMPLETE_SPECS' }),
      ]),
    });
  });

  it('reports an unregistered Spec directory on disk', async () => {
    const root = await createRoot();
    const service = await createDelivery(root);
    await mkdir(join(root, 'sdd/deliveries/DLV-001/specs/SP-999'), { recursive: true });

    await expect(service.verifyRepository({ mode: 'hook' })).resolves.toMatchObject({
      ok: false,
      findings: expect.arrayContaining([expect.objectContaining({ code: 'SPEC_DIRECTORY_UNREGISTERED' })]),
    });
  });

  it('reports event fields that do not match the event type', async () => {
    const root = await createRoot();
    const service = await createDelivery(root);
    await appendFile(join(root, '.sdd/events/DLV-001.jsonl'), `${JSON.stringify({
      type: 'spec.created',
      deliveryId: 'DLV-001',
      occurredAt: new Date().toISOString(),
      metadata: {},
    })}\n`);

    await expect(service.verifyRepository({ mode: 'hook' })).resolves.toMatchObject({
      ok: false,
      findings: expect.arrayContaining([expect.objectContaining({ code: 'EVENT_FIELDS_INVALID' })]),
    });
  });
});
