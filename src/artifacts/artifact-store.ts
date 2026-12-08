import { markdownSections, visibleMarkdown } from '../markdown/structure.js';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DomainError } from '../domain/errors.js';
import { independentReviewClause } from '../runtime/review-policy.js';
import { parseDeliveryId, parseSpecId, type ApprovalArtifact, type DeliveryId, type DeliveryMetadata, type SpecId } from '../domain/types.js';
import { assertProjectPath } from '../storage/project-paths.js';

export type ArtifactKind = ApprovalArtifact | 'plan' | 'check';

export type ArtifactReference = {
  deliveryId: DeliveryId;
  specId?: SpecId;
  kind: ArtifactKind;
};

export function deliveryDirectory(root: string, deliveryId: DeliveryId): string {
  return join(root, 'sdd', 'deliveries', parseDeliveryId(deliveryId));
}

export function requirementPath(root: string, deliveryId: DeliveryId): string {
  return join(deliveryDirectory(root, deliveryId), 'requirement.md');
}

export function designPath(root: string, deliveryId: DeliveryId): string {
  return join(deliveryDirectory(root, deliveryId), 'design.md');
}

export function deliveryCheckPath(root: string, deliveryId: DeliveryId): string {
  return join(deliveryDirectory(root, deliveryId), 'check.md');
}

export function specDirectory(root: string, deliveryId: DeliveryId, specId: SpecId): string {
  return join(deliveryDirectory(root, deliveryId), 'specs', parseSpecId(specId));
}

function specArtifactPath(root: string, deliveryId: DeliveryId, specId: SpecId, file: 'spec.md' | 'plan.md' | 'check.md'): string {
  return join(specDirectory(root, deliveryId, specId), file);
}

export function validateRequiredSections(markdown: string, sections: readonly string[]): string[] {
  const visible = visibleMarkdown(markdown);
  const headings = new Set(markdownSections(visible, () => true).map(({ title }) => title));
  const findings = sections.filter((section) => !headings.has(section)).map((section) => `Missing required section: ${section}`);
  const placeholder = visible.match(/\b(TBD|TODO)\b/i)?.[1];
  if (placeholder) {
    findings.push(`Artifact contains prohibited placeholder: ${placeholder.toUpperCase()}`);
  }
  return findings;
}

export function sha256(content: string): `sha256:${string}` {
  return `sha256:${createHash('sha256').update(content, 'utf8').digest('hex')}`;
}

export class ArtifactStore {
  constructor(private readonly root: string) {}

  path(reference: ArtifactReference): string {
    if (!['requirement', 'design', 'spec', 'plan', 'check'].includes(reference.kind)) {
      throw new DomainError('ARTIFACT_KIND_INVALID', 'Unsupported workflow artifact kind.');
    }
    if (reference.specId !== undefined) parseSpecId(reference.specId);
    if (reference.kind === 'requirement') return requirementPath(this.root, reference.deliveryId);
    if (reference.kind === 'design') return designPath(this.root, reference.deliveryId);
    if (reference.kind === 'check' && !reference.specId) return deliveryCheckPath(this.root, reference.deliveryId);
    if (!reference.specId) {
      throw new DomainError('SPEC_ID_REQUIRED', `Artifact ${reference.kind} requires a Spec Pack ID`);
    }
    return specArtifactPath(this.root, reference.deliveryId, reference.specId, `${reference.kind}.md` as 'spec.md' | 'plan.md' | 'check.md');
  }

  async read(reference: ArtifactReference): Promise<string> {
    const path = this.path(reference);
    await assertProjectPath(this.root, path, 'file');
    try {
      return await readFile(path, 'utf8');
    } catch (error) {
      throw new DomainError('ARTIFACT_MISSING', `Unable to read ${reference.kind} artifact: ${String(error)}`);
    }
  }

  async hash(reference: ArtifactReference): Promise<`sha256:${string}`> {
    return sha256(await this.read(reference));
  }

  async hasCurrentHash(reference: ArtifactReference, approvedHash: `sha256:${string}`): Promise<boolean> {
    return (await this.hash(reference)) === approvedHash;
  }

  private async specHashParts(delivery: DeliveryMetadata) {
    if (delivery.specs.length === 0) throw new DomainError('SPEC_PACK_MISSING', 'No Spec Packs to hash.');
    return Promise.all(delivery.specs.map(async ({ id }) => ({ id, hash: await this.hash({ deliveryId: delivery.id, specId: id, kind: 'spec' }) })));
  }

  async hashSpecSet(delivery: DeliveryMetadata): Promise<`sha256:${string}`> {
    return this.hashSortedSpecParts(await this.specHashParts(delivery));
  }

  private hashSortedSpecParts(parts: { id: SpecId; hash: string }[], compare: (a: string, b: string) => number = (a, b) => a < b ? -1 : a > b ? 1 : 0) {
    return sha256([...parts].sort((a, b) => compare(a.id, b.id)).map(({ id, hash }) => `${id}:${hash}`).join('\n'));
  }

  async hasCurrentSpecSetHash(delivery: DeliveryMetadata, approvedHash: string): Promise<boolean> {
    const parts = await this.specHashParts(delivery);
    if (this.hashSortedSpecParts(parts) === approvedHash) return true;
    // Verify legacy approvals without silently rewriting their recorded hashes.
    return this.hashSortedSpecParts(parts, (a, b) => a.localeCompare(b, 'en')) === approvedHash
      || this.hashSortedSpecParts(parts, (a, b) => a.localeCompare(b)) === approvedHash;
  }

  async createSpecTemplate(deliveryId: DeliveryId, specId: SpecId, acceptanceCriteria: readonly string[], dependencies: readonly SpecId[] = []): Promise<void> {
    const path = specArtifactPath(this.root, deliveryId, specId, 'spec.md');
    await assertProjectPath(this.root, path, 'file');
    await mkdir(join(path, '..'), { recursive: true });
    await assertProjectPath(this.root, path, 'file');
    await writeFile(path, renderInitialSpec(acceptanceCriteria, dependencies), { encoding: 'utf8', flag: 'wx' });
  }
}


export function renderInitialSpec(acceptanceCriteria: readonly string[], dependencies: readonly SpecId[]): string {
  const criteria = acceptanceCriteria.map((criterion) => `- ${criterion}`).join('\n');
  const dependencyList = dependencies.length ? dependencies.map((id) => `- ${parseSpecId(id)}`).join('\n') : 'None';
  return `# Spec\n\n## Goal\n\n\n## Requirement Sources\n\n\n## Scope\n\n\n## Out of Scope\n\n\n## Acceptance Criteria\n\n${criteria}\n\n## Dependencies\n\n${dependencyList}\n\n## Constraints\n\n${independentReviewClause}\n\n## Expected Impact\n\n`;
}
