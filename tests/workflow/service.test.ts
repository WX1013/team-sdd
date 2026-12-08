import { access, mkdir, mkdtemp, readFile, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { deliveryCheckPath, requirementPath } from '../../src/artifacts/artifact-store.js';
import { defaultProjectConfig, writeProjectConfig } from '../../src/config/project-config.js';
import { createSddService } from '../../src/workflow/service.js';

const roots: string[] = [];

async function createRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'team-sdd-service-'));
  roots.push(root);
  return root;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('Team SDD workflow service', () => {
  it('reclaims only an expired lock owned by a dead PID on this host', async () => {
    const root = await createRoot();
    const service = createSddService({ root });
    const { deliveryId } = await service.createDelivery({ title: 'Recovery', type: 'FEATURE_CHANGE' });
    const lock = join(root, 'sdd/deliveries', deliveryId, '.workflow-mutation.lock');
    await mkdir(lock);
    const owner = join(lock, 'owner.json');
    const old = new Date(Date.now() - 70_000).toISOString();
    await writeFile(owner, JSON.stringify({ pid: 2147483647, hostname: hostname(), createdAt: new Date().toISOString() }));
    await expect(service.repair({ deliveryId, apply: true })).rejects.toMatchObject({ code: 'DELIVERY_MUTATION_IN_PROGRESS' });
    await expect(access(owner)).resolves.toBeUndefined();
    await writeFile(owner, JSON.stringify({ pid: process.pid, hostname: hostname(), createdAt: old }));
    await expect(service.repair({ deliveryId, apply: true })).rejects.toMatchObject({ code: 'DELIVERY_MUTATION_IN_PROGRESS' });
    await writeFile(owner, JSON.stringify({ pid: 2147483647, hostname: hostname(), createdAt: old }));
    await expect(service.decideDesign({ deliveryId, required: false, reason: 'Test', approvedBy: 'reviewer', confirmation: 'cli-tty' }))
      .rejects.toMatchObject({ code: 'DELIVERY_MUTATION_IN_PROGRESS', message: expect.stringContaining('repair ' + deliveryId + ' --apply') });
    await mkdir(join(lock, '.repair-claim'));
    await expect(service.repair({ deliveryId, apply: true })).resolves.toMatchObject({ applied: true });
    await expect(access(lock)).rejects.toMatchObject({ code: 'ENOENT' });
  }, 15000);

  it('repairs an empty legacy lock after the initialization window expires', async () => {
    const root = await createRoot();
    const service = createSddService({ root });
    const { deliveryId } = await service.createDelivery({ title: 'Legacy lock', type: 'FEATURE_CHANGE' });
    const directory = join(root, 'sdd/deliveries', deliveryId);
    const lock = join(directory, '.workflow-mutation.lock');
    await mkdir(join(directory, 'specs'));
    await mkdir(lock);
    await expect(service.repair({ deliveryId })).resolves.toMatchObject({ actions: [] });
    const old = new Date(Date.now() - 70_000);
    await utimes(lock, old, old);
    await expect(service.repair({ deliveryId })).resolves.toMatchObject({ actions: ['Clear the expired workflow lock.'] });
    await expect(service.repair({ deliveryId, apply: true })).resolves.toMatchObject({
      applied: true,
      actions: ['Clear the expired workflow lock.'],
    });
    await expect(access(lock)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('previews and removes abandoned mutation staging directories older than 60 seconds', async () => {
    const root = await createRoot();
    const service = createSddService({ root });
    const { deliveryId } = await service.createDelivery({ title: 'Staging cleanup', type: 'FEATURE_CHANGE' });
    const directory = join(root, 'sdd/deliveries', deliveryId);
    await mkdir(join(directory, 'specs'));
    const old = new Date(Date.now() - 70_000);
    const empty = '.workflow-mutation.pending-empty';
    const abandoned = '.workflow-mutation.pending-abandoned';
    const fresh = '.workflow-mutation.pending-fresh';
    const live = '.workflow-mutation.pending-live';
    const linked = '.workflow-mutation.pending-linked';
    for (const name of [empty, abandoned, fresh, live]) {
      await mkdir(join(directory, name));
    }
    for (const [name, pid] of [[abandoned, 2147483647], [live, process.pid]] as const) {
      const prepared = join(directory, name, '.workflow-mutation.lock');
      await mkdir(prepared);
      await writeFile(join(prepared, 'owner.json'), JSON.stringify({ pid, hostname: hostname(), createdAt: old.toISOString() }));
    }
    await symlink(join(directory, 'specs'), join(directory, linked), 'dir');
    for (const name of [empty, abandoned, live]) await utimes(join(directory, name), old, old);

    const actions = [abandoned, empty].map((name) => 'Remove abandoned workflow lock staging directory ' + name + '.');
    await expect(service.repair({ deliveryId })).resolves.toMatchObject({ applied: false, actions });
    await expect(access(join(directory, abandoned))).resolves.toBeUndefined();
    await expect(access(join(directory, empty))).resolves.toBeUndefined();
    await expect(service.repair({ deliveryId, apply: true })).resolves.toMatchObject({ applied: true, actions });
    for (const name of [empty, abandoned]) {
      await expect(access(join(directory, name))).rejects.toMatchObject({ code: 'ENOENT' });
    }
    for (const name of [fresh, live, linked]) {
      await expect(access(join(directory, name))).resolves.toBeUndefined();
    }
    await expect(service.repair({ deliveryId })).resolves.toMatchObject({ actions: [] });
  });

  it('binds approval to the previewed hash and records how it was confirmed', async () => {
    const root = await createRoot();
    const service = createSddService({ root });
    const { deliveryId } = await service.createDelivery({ title: 'Records', type: 'FEATURE_CHANGE' });
    const path = requirementPath(root, deliveryId);
    const request = { deliveryId, artifact: 'requirement', approvedBy: 'Reviewer', confirmation: 'elicitation' } as const;
    await writeFile(path, '# Version one');
    const preview = await service.previewApproval(request);
    expect(preview).toMatchObject({ deliveryId, deliveryTitle: 'Records', state: 'REQUIREMENT', paths: [path], existingCurrent: false });
    await writeFile(path, '# Version two');
    await expect(service.approve({ ...request, expectedHash: preview.hash })).rejects.toMatchObject({ code: 'APPROVAL_HASH_CHANGED' });
    expect((await service.getStatus({ deliveryId })).delivery.approvals).toEqual({});
    const current = await service.previewApproval(request);
    await service.approve({ ...request, expectedHash: current.hash });
    await expect(service.previewApproval(request)).resolves.toMatchObject({ existingCurrent: true, existing: { confirmation: 'elicitation' } });
    expect(await service.events({ deliveryId })).toContainEqual(expect.objectContaining({
      type: 'requirement.approved', metadata: expect.objectContaining({ approvedBy: 'Reviewer', hash: current.hash, confirmation: 'elicitation' }),
    }));
  });

  it.each([
    ['weak', 'cli-non-tty', 'host-permission'],
    ['medium', 'host-permission', 'cli-tty'],
    ['strong', 'elicitation', 'cli-tty'],
  ] as const)('enforces minimum %s for approval and Design decisions', async (minimumConfirmation, confirmation, decisionConfirmation) => {
    const root = await createRoot();
    await writeProjectConfig(root, { ...defaultProjectConfig, approval: { minimumConfirmation } });
    const service = createSddService({ root });
    const { deliveryId } = await service.createDelivery({ title: 'Records', type: 'FEATURE_CHANGE' });
    await writeFile(requirementPath(root, deliveryId), '# Requirement');
    const approval = { deliveryId, artifact: 'requirement', approvedBy: 'Reviewer' } as const;
    const decision = { deliveryId, required: false, reason: 'Reviewed', approvedBy: 'Reviewer' };
    const weaker = minimumConfirmation === 'strong' ? 'host-permission' : 'cli-non-tty';
    if (minimumConfirmation !== 'weak') {
      await expect(service.approve({ ...approval, confirmation: weaker })).rejects.toMatchObject({ code: 'APPROVAL_CONFIRMATION_TOO_WEAK' });
      await expect(service.decideDesign({ ...decision, confirmation: weaker })).rejects.toMatchObject({ code: 'APPROVAL_CONFIRMATION_TOO_WEAK' });
    }
    await service.approve({ ...approval, confirmation });
    await service.decideDesign({ ...decision, confirmation: decisionConfirmation });
    expect((await service.getStatus({ deliveryId })).delivery.design).toMatchObject({ approvedBy: 'Reviewer', confirmation: decisionConfirmation });
    expect(await service.events({ deliveryId })).toContainEqual(expect.objectContaining({
      type: 'design.decided', metadata: expect.objectContaining({ confirmation: decisionConfirmation }),
    }));
  });

  it('allocates distinct IDs for simultaneous creates above existing numeric IDs', async () => {
    const root = await createRoot();
    const service = createSddService({ root });
    await service.createDelivery({ id: 'DLV-009', title: 'Old', type: 'APPLICATION_INIT' });
    await service.createDelivery({ id: 'DLV-FEATURE', title: 'Named', type: 'FEATURE_CHANGE' });
    const results = await Promise.all(['First', 'Second'].map((title) => createSddService({ root }).createDelivery({ title, type: 'FEATURE_CHANGE' })));
    expect(results.map(({ deliveryId }) => deliveryId).sort()).toEqual(['DLV-010', 'DLV-011']);
    for (const { deliveryId } of results) {
      await expect(service.events({ deliveryId })).resolves.toEqual([expect.objectContaining({ type: 'delivery.created', deliveryId })]);
    }
  });

  it('excludes completed Deliveries from implicit selection and reports ambiguities', async () => {
    const root = await createRoot();
    const service = createSddService({ root });
    await service.createDelivery({ id: 'DLV-001', title: 'Closed', type: 'APPLICATION_INIT' });
    const path = join(root, 'sdd/deliveries/DLV-001/delivery.yaml');
    await writeFile(path, (await readFile(path, 'utf8')).replace('state: REQUIREMENT', 'state: DONE'));
    await expect(service.getStatus({})).rejects.toMatchObject({ code: 'NO_ACTIVE_DELIVERY' });
    await service.createDelivery({ id: 'DLV-002', title: 'Active', type: 'FEATURE_CHANGE' });
    await expect(service.getStatus({})).resolves.toMatchObject({ delivery: { id: 'DLV-002' } });
    await service.createDelivery({ id: 'DLV-003', title: 'Also active', type: 'FEATURE_CHANGE' });
    await expect(service.getStatus({})).rejects.toMatchObject({ code: 'AMBIGUOUS_ACTIVE_DELIVERY', message: expect.stringMatching(/DLV-002.*DLV-003/) });
    await expect(service.getStatus({ deliveryId: 'DLV-001' })).resolves.toMatchObject({ delivery: { state: 'DONE' } });
  });

  it('preserves historical numeric reservations and asks for an explicit ID if metadata is unreadable', async () => {
    const root = await createRoot();
    const service = createSddService({ root });
    await service.createDelivery({ id: 'DLV-999', title: 'Archived', type: 'APPLICATION_INIT' });
    await rm(join(root, 'sdd/deliveries/DLV-999'), { recursive: true });
    await mkdir(join(root, 'sdd/deliveries/DLV-1000'));
    await expect(service.createDelivery({ title: 'New', type: 'FEATURE_CHANGE' })).resolves.toMatchObject({ deliveryId: 'DLV-1001' });
    await expect(service.getNext({})).rejects.toMatchObject({ code: 'ACTIVE_DELIVERY_UNDETERMINED', message: expect.stringContaining('DLV-1000') });
    await expect(service.getNext({ deliveryId: 'DLV-1001' })).resolves.toMatchObject({ deliveryId: 'DLV-1001' });
  });

  it('initializes a repository and creates a Delivery in REQUIREMENT', async () => {
    const root = await createRoot();
    const service = createSddService({ root });

    await service.init();
    await service.createDelivery({ id: 'DLV-001', title: 'Student records', type: 'APPLICATION_INIT' });

    await expect(access(join(root, '.sdd/config.yaml'))).resolves.toBeUndefined();
    await expect(service.getStatus({ deliveryId: 'DLV-001' })).resolves.toMatchObject({
      delivery: { id: 'DLV-001', state: 'REQUIREMENT' },
    });
  });

  it('records a current human Requirement approval against the artifact hash', async () => {
    const root = await createRoot();
    const service = createSddService({ root });
    await service.createDelivery({ id: 'DLV-001', title: 'Student records', type: 'APPLICATION_INIT' });
    const path = requirementPath(root, 'DLV-001');
    await mkdir(join(path, '..'), { recursive: true });
    await writeFile(path, '# Requirement\n\n## Source\n\nPRD\n\n## Scope\n\nRecords\n\n## Baseline\n\nApproved scope');

    await service.approve({ confirmation: 'cli-tty', deliveryId: 'DLV-001', artifact: 'requirement', approvedBy: 'wangxin' });

    await expect(service.getStatus({ deliveryId: 'DLV-001' })).resolves.toMatchObject({
      delivery: { approvals: { requirement: { actorType: 'human', approvedBy: 'wangxin' } } },
    });
  });

  it('returns the current activity and actionable blockers without changing state', async () => {
    const root = await createRoot();
    const service = createSddService({ root });
    await service.createDelivery({ id: 'DLV-001', title: 'Student records', type: 'APPLICATION_INIT' });

    await expect(service.getNext({ deliveryId: 'DLV-001' })).resolves.toMatchObject({
      activity: 'REQUIREMENT',
      skillRuntime: {
        provider: 'team-sdd',
        skills: ['requirement'],
        adapter: 'prompt',
      },
      blockers: expect.arrayContaining([expect.objectContaining({ code: 'REQUIREMENT_ARTIFACT_MISSING' })]),
    });
    await expect(service.getStatus({ deliveryId: 'DLV-001' })).resolves.toMatchObject({ delivery: { state: 'REQUIREMENT' } });
  });

  it('evaluates the Delivery Check Gate when CHECK has no active Spec Pack', async () => {
    const root = await createRoot();
    const service = createSddService({ root });
    await service.createDelivery({ id: 'DLV-001', title: 'Student records', type: 'APPLICATION_INIT' });
    const metadataPath = join(root, 'sdd/deliveries/DLV-001/delivery.yaml');
    await writeFile(metadataPath, (await readFile(metadataPath, 'utf8')).replace('state: REQUIREMENT', 'state: CHECK'));
    const checkPath = deliveryCheckPath(root, 'DLV-001');
    await mkdir(join(checkPath, '..'), { recursive: true });
    await writeFile(checkPath, '# Delivery Check\n\nRequirement Coverage: 100%\n\nIntegration PASS\nRegression PASS\nDelivery Acceptance PASS');

    await expect(service.getNext({ deliveryId: 'DLV-001' })).resolves.toMatchObject({ activity: 'CHECK', blockers: [], requiredArtifacts: [join('sdd', 'deliveries', 'DLV-001', 'check.md')] });
  });

  it('advances an application Delivery only after the Requirement Gate passes', async () => {
    const root = await createRoot();
    const service = createSddService({ root });
    await service.createDelivery({ id: 'DLV-001', title: 'Student records', type: 'APPLICATION_INIT' });
    const path = requirementPath(root, 'DLV-001');
    await mkdir(join(path, '..'), { recursive: true });
    await writeFile(path, '# Requirement\n\n## Source\n\nPRD\n\n## Scope\n\nRecords\n\n## Baseline\n\nApproved scope');
    await service.approve({ confirmation: 'cli-tty', deliveryId: 'DLV-001', artifact: 'requirement', approvedBy: 'wangxin' });

    await expect(service.submitArtifact({ deliveryId: 'DLV-001', kind: 'requirement' })).resolves.toMatchObject({
      advanced: true,
      deliveryState: 'DESIGN',
    });
    await expect(service.getStatus({ deliveryId: 'DLV-001' })).resolves.toMatchObject({ delivery: { state: 'DESIGN' } });
  });

  it('recommends Design for a feature impact without changing Delivery state', async () => {
    const service = createSddService({ root: await createRoot() });
    await service.createDelivery({ id: 'DLV-001', title: 'Records API', type: 'FEATURE_CHANGE' });

    await expect(service.assessDesign({
      deliveryId: 'DLV-001', impacts: ['public_api_change'], reason: 'Adds a public endpoint',
    })).resolves.toMatchObject({ required: false, recommendation: 'RECOMMENDED', impacts: ['public_api_change'] });
    await expect(service.getStatus({ deliveryId: 'DLV-001' })).resolves.toMatchObject({ delivery: { state: 'REQUIREMENT' } });
  });

  it('normalizes and validates Design assessment input for application initialization', async () => {
    const root = await createRoot();
    const service = createSddService({ root });
    const { deliveryId } = await service.createDelivery({ title: 'Application', type: 'APPLICATION_INIT' });
    await expect(service.assessDesign({ deliveryId, impacts: [], reason: '   ' })).rejects.toMatchObject({ code: 'DESIGN_ASSESSMENT_REASON_REQUIRED' });
    await expect(service.assessDesign({ deliveryId, impacts: ['invalid' as never], reason: 'Reason' })).rejects.toMatchObject({ code: 'DESIGN_IMPACT_INVALID' });
    await expect(service.assessDesign({ deliveryId, impacts: [], reason: '  Initial design  ' }))
      .resolves.toMatchObject({ required: true, reason: 'Initial design' });
  });

  it('records a human Design decision as an auditable event', async () => {
    const service = createSddService({ root: await createRoot() });
    await service.createDelivery({ id: 'DLV-001', title: 'Records API', type: 'FEATURE_CHANGE' });

    await service.decideDesign({
      confirmation: 'cli-tty',
      deliveryId: 'DLV-001', required: true, reason: 'Reviewed API impact', approvedBy: 'reviewer',
    });

    await expect(service.getStatus({ deliveryId: 'DLV-001' })).resolves.toMatchObject({
      delivery: { design: { required: true, reason: 'Reviewed API impact' } },
    });
    await expect(service.events({ deliveryId: 'DLV-001' })).resolves.toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'design.decided', metadata: expect.objectContaining({ approvedBy: 'reviewer' }) }),
    ]));
  });

  it('rejects duplicate Delivery creation without overwriting the original', async () => {
    const root = await createRoot();
    const service = createSddService({ root });
    await service.createDelivery({ id: 'DLV-001', title: 'Original', type: 'APPLICATION_INIT' });

    await expect(service.createDelivery({ id: 'DLV-001', title: 'Replacement', type: 'APPLICATION_INIT' })).rejects.toMatchObject({ code: 'DELIVERY_ALREADY_EXISTS' });
    await expect(service.getStatus({ deliveryId: 'DLV-001' })).resolves.toMatchObject({ delivery: { title: 'Original' } });
    await expect(service.events({ deliveryId: 'DLV-001' })).resolves.toHaveLength(1);
  });

});
