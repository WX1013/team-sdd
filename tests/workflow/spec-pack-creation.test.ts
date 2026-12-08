import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { requirementPath } from '../../src/artifacts/artifact-store.js';
import { LocalEventRepository } from '../../src/storage/local-repositories.js';
import { createSddService } from '../../src/workflow/service.js';
import { mkdir, writeFile } from 'node:fs/promises';

const roots: string[] = [];

async function createRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'team-sdd-spec-pack-'));
  roots.push(root);
  return root;
}

async function enterSpec(service: ReturnType<typeof createSddService>, root: string): Promise<void> {
  await service.createDelivery({
    id: 'DLV-001',
    title: 'Records',
    type: 'FEATURE_CHANGE',
  });
  await service.decideDesign({ confirmation: 'cli-tty', deliveryId: 'DLV-001', required: false, reason: 'Adds one optional field.', approvedBy: 'reviewer' });
  const path = requirementPath(root, 'DLV-001');
  await mkdir(join(path, '..'), { recursive: true });
  await writeFile(path, '# Requirement\n\n## Source\n\nPRD\n\n## Scope\n\nRecords\n\n## Baseline\n\nApproved scope');
  await service.approve({ confirmation: 'cli-tty', deliveryId: 'DLV-001', artifact: 'requirement', approvedBy: 'wangxin' });
  await service.submitArtifact({ deliveryId: 'DLV-001', kind: 'requirement' });
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('Spec Pack creation', () => {
  it('creates a READY Spec Pack and structured Spec artifact only during SPEC', async () => {
    const root = await createRoot();
    const service = createSddService({ root });
    await enterSpec(service, root);

    await service.createSpecPack({ deliveryId: 'DLV-001', id: 'SP-001', title: 'Records', acceptanceCriteria: ['AC-001'] });

    await expect(service.getStatus({ deliveryId: 'DLV-001' })).resolves.toMatchObject({
      delivery: { specs: [{ id: 'SP-001', state: 'READY', dependencies: [], acceptanceCriteria: ['AC-001'] }] },
    });
    await expect(readFile(join(root, 'sdd/deliveries/DLV-001/specs/SP-001/spec.md'), 'utf8')).resolves.toContain('## Acceptance Criteria');
  });

  it('updates and archives Packs in SPEC without breaking history', async () => {
    const root = await createRoot();
    const service = createSddService({ root });
    await service.init();
    await enterSpec(service, root);
    const deliveryId = 'DLV-001';
    const reference = { deliveryId, id: 'SP-001' } as const;
    await service.createSpecPack({ ...reference, title: 'Base' });
    await service.createSpecPack({ deliveryId, id: 'SP-002', title: 'Dependent', dependencies: ['SP-001'] });
    await expect(service.removeSpecPack(reference)).rejects.toMatchObject({ code: 'SPEC_HAS_DEPENDENTS' });
    const path = join(root, 'sdd/deliveries', deliveryId, 'specs');
    const child = join(path, 'SP-002/spec.md');
    await writeFile(child, (await readFile(child, 'utf8')).replace('- AC-001', '- AC-002 Retain the authored text'));
    await service.updateSpecPack({ deliveryId, id: 'SP-002', title: 'Revised', dependencies: [], acceptanceCriteria: ['AC-002'] });
    await expect(readFile(child, 'utf8')).resolves.toContain('AC-002 Retain the authored text');
    await expect(readFile(child, 'utf8')).resolves.toContain('## Dependencies\n\nNone');
    await service.removeSpecPack(reference);
    const archive = (await readdir(join(path, '.removed')))[0]!;
    expect(archive).toMatch(/^SP-001-/);
    await expect(readFile(join(path, '.removed', archive, 'spec.md'), 'utf8')).resolves.toContain('## Goal');
    await expect(service.getStatus({ deliveryId })).resolves.toMatchObject({ delivery: { specs: [
      { id: 'SP-002', title: 'Revised', dependencies: [], acceptanceCriteria: ['AC-002'] },
    ] } });
    await expect(service.verifyRepository({ mode: 'hook' })).resolves.toMatchObject({ ok: true });
    const { deliveryId: early } = await service.createDelivery({ title: 'Early', type: 'APPLICATION_INIT' });
    await expect(service.updateSpecPack({ deliveryId: early, id: 'SP-001', title: 'Rejected' })).rejects.toMatchObject({ code: 'SPEC_UPDATE_NOT_ALLOWED' });
    await expect(service.removeSpecPack({ deliveryId: early, id: 'SP-001' })).rejects.toMatchObject({ code: 'SPEC_REMOVAL_NOT_ALLOWED' });
  });

  it('leaves Spec files untouched when appending the mutation fails', async () => {
    const root = await createRoot();
    const service = createSddService({ root });
    await enterSpec(service, root);
    const reference = { deliveryId: 'DLV-001', id: 'SP-001' } as const;
    const path = join(root, 'sdd/deliveries/DLV-001/specs/SP-001/spec.md');
    const append = vi.spyOn(LocalEventRepository.prototype, 'appendMany');
    try {
      append.mockRejectedValueOnce(new Error('append failed'));
      await expect(service.createSpecPack({ ...reference, title: 'Base' })).rejects.toThrow('append failed');
      await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' });
      await service.createSpecPack({ ...reference, title: 'Base' });
      append.mockRejectedValueOnce(new Error('append failed'));
      await expect(service.removeSpecPack(reference)).rejects.toThrow('append failed');
      await expect(readFile(path, 'utf8')).resolves.toContain('## Goal');
      await service.removeSpecPack(reference);
    } finally {
      append.mockRestore();
    }
  });

  it('writes declared dependencies and never overwrites a pre-existing Spec', async () => {
    const root = await createRoot();
    const service = createSddService({ root });
    await enterSpec(service, root);
    const deliveryId = 'DLV-001';
    await service.createSpecPack({ deliveryId, id: 'SP-001', title: 'Base' });
    await service.createSpecPack({ deliveryId, id: 'SP-002', title: 'Dependent', dependencies: ['SP-001'] });
    const path = (id: string) => join(root, 'sdd/deliveries', deliveryId, 'specs', id, 'spec.md');
    await expect(readFile(path('SP-002'), 'utf8')).resolves.toContain('## Dependencies\n\n- SP-001');
    await mkdir(join(path('SP-003'), '..'), { recursive: true });
    await writeFile(path('SP-003'), '# Existing draft');
    await expect(service.createSpecPack({ deliveryId, id: 'SP-003', title: 'Existing' })).rejects.toMatchObject({ code: 'EEXIST' });
    await expect(readFile(path('SP-003'), 'utf8')).resolves.toBe('# Existing draft');
    expect((await service.getStatus({ deliveryId })).delivery.specs).toHaveLength(2);
  });
});
