import type { DeliveryMetadata } from '../../src/domain/types.js';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ArtifactStore, requirementPath, sha256, validateRequiredSections } from '../../src/artifacts/artifact-store.js';

const roots: string[] = [];

async function createRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'team-sdd-artifacts-'));
  roots.push(root);
  return root;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('artifact store', () => {
  it('uses deterministic Spec ordering while verifying legacy approvals', async () => {
    const artifacts = new ArtifactStore(await createRoot());
    const delivery: DeliveryMetadata = {
      id: 'DLV-001', type: 'APPLICATION_INIT', title: 'Records', state: 'SPEC', approvals: {}, specs: [
        { id: 'SP-a', title: 'Lower', state: 'READY', dependencies: [], acceptanceCriteria: [] },
        { id: 'SP-A', title: 'Upper', state: 'READY', dependencies: [], acceptanceCriteria: [] },
      ],
    };
    // On case-insensitive file systems both IDs cannot coexist as distinct paths. Stub only the
    // per-artifact hash to test the serialized set order independently of the file system.
    artifacts.hash = async ({ specId }) => sha256(specId!);
    const parts = (ids: string[]) => sha256(ids.map((id) => `${id}:${sha256(id)}`).join('\n'));
    await expect(artifacts.hashSpecSet(delivery)).resolves.toBe(parts(['SP-A', 'SP-a']));
    await expect(artifacts.hashSpecSet({ ...delivery, specs: [...delivery.specs].reverse() })).resolves.toBe(parts(['SP-A', 'SP-a']));
    await expect(artifacts.hasCurrentSpecSetHash(delivery, parts(['SP-a', 'SP-A']))).resolves.toBe(true);
    await expect(artifacts.hashSpecSet({ ...delivery, specs: [] })).rejects.toMatchObject({ code: 'SPEC_PACK_MISSING' });
  });

  it('uses the canonical requirement artifact path', () => {
    expect(requirementPath('/repo', 'DLV-001')).toBe(join('/repo', 'sdd', 'deliveries', 'DLV-001', 'requirement.md'));
  });

  it('invalidates an approval hash when artifact content changes', async () => {
    const root = await createRoot();
    const path = requirementPath(root, 'DLV-001');
    await mkdir(join(path, '..'), { recursive: true });
    await writeFile(path, '# Requirement\n\n## Source\n\nOriginal');
    const store = new ArtifactStore(root);
    const firstHash = await store.hash({ deliveryId: 'DLV-001', kind: 'requirement' });
    await writeFile(path, '# Requirement\n\n## Source\n\nChanged');

    await expect(store.hasCurrentHash({ deliveryId: 'DLV-001', kind: 'requirement' }, firstHash)).resolves.toBe(false);
  });

  it('reports missing sections and prohibited placeholder tokens', () => {
    expect(validateRequiredSections('# Requirement\n\n## Source\n\nTBD', ['Source', 'Scope'])).toEqual([
      'Missing required section: Scope',
      'Artifact contains prohibited placeholder: TBD',
    ]);
  });
});
