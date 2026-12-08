import { lstat, mkdir, readFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { ArtifactStore, renderInitialSpec, sha256, specDirectory } from '../artifacts/artifact-store.js';
import { parseSpecId, type DeliveryId, type SpecId, type SpecSummary, type WorkflowEvent } from '../domain/types.js';
import { visibleMarkdown } from '../markdown/structure.js';
import { replaceTextFile } from '../storage/atomic-write.js';
import { assertProjectPath } from '../storage/project-paths.js';

function specMarkdownWithTitle(markdown: string, spec: SpecSummary): string {
  const label = `Spec Pack: ${spec.id} · ${spec.title}`;
  const firstSection = /^##[ \t]/m.exec(markdown)?.index ?? markdown.length;
  const preamble = markdown.slice(0, firstSection);
  const header = /^Spec Pack: [^\r\n]*$/m;
  return header.test(preamble)
    ? preamble.replace(header, () => label) + markdown.slice(firstSection)
    : label + '\n\n' + markdown;
}

export function specMarkdownWithMetadata(
  markdown: string, spec: SpecSummary, options: { rewriteTitle?: boolean; rewriteDependencies?: boolean },
): string {
  let updated = options.rewriteTitle ? specMarkdownWithTitle(markdown, spec) : markdown;
  if (!options.rewriteDependencies) return updated;

  const visible = visibleMarkdown(updated).split('\n');
  const start = visible.findIndex((line) => /^ {0,3}##[ \t]+Dependencies(?:[ \t]+#+)?[ \t]*$/.test(line));
  if (start === -1) return updated;
  const next = visible.findIndex((line, index) => index > start && /^ {0,3}#{1,2}[ \t]/.test(line));
  const end = next === -1 ? visible.length : next;
  const current = new Set(visible.slice(start + 1, end).join('\n').match(/\bSP-[A-Za-z0-9][A-Za-z0-9_-]*\b/g) ?? []);
  if (current.size === spec.dependencies.length && spec.dependencies.every((id) => current.has(id))) return updated;

  const separator = updated.includes('\r\n') ? '\r\n' : '\n';
  const lines = updated.split(/\r?\n/);
  const keptIds = new Set<string>();
  const preserved = lines.slice(start + 1, end).filter((_line, index) => {
    const content = visible[start + 1 + index] ?? '';
    const ids = content.match(/\bSP-[A-Za-z0-9][A-Za-z0-9_-]*\b/g) ?? [];
    const keep = content.trim() !== 'None' && ids.every((id) => spec.dependencies.includes(id as SpecId));
    if (keep) ids.forEach((id) => keptIds.add(id));
    return keep;
  });
  const added = spec.dependencies.filter((id) => !keptIds.has(id)).map((id) => `- ${id}`);
  const dependencyLines = spec.dependencies.length ? added : ['None'];
  updated = [...lines.slice(0, start + 1), '', ...dependencyLines, ...preserved, ...lines.slice(end)].join(separator);
  return updated;
}

async function missing(path: string): Promise<boolean> {
  return lstat(path).then(() => false, (error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true;
    throw error;
  });
}

export async function applySpecMutationArtifacts(
  root: string, deliveryId: DeliveryId, batch: readonly WorkflowEvent[], apply: boolean,
): Promise<{ pendingRemoval?: SpecId } | undefined> {
  const event = batch.find(({ type }) => type === 'spec.created' || type === 'spec.updated' || type === 'spec.removed');
  if (!event) return {};
  const metadata = event.metadata ?? {};
  const specId = parseSpecId(String(metadata.specId));
  const reference = { deliveryId, specId, kind: 'spec' } as const;
  const artifacts = new ArtifactStore(root);
  const directory = specDirectory(root, deliveryId, specId);
  await assertProjectPath(root, directory, 'directory');

  if (event.type === 'spec.removed') {
    const name = String(metadata.archivedId);
    if (!name.startsWith(specId + '-') || !/^SP-[A-Za-z0-9_-]+$/.test(name)) return undefined;
    const archive = join(directory, '..', '.removed', name);
    await assertProjectPath(root, archive, 'directory');
    const liveMissing = await missing(directory);
    const archiveMissing = await missing(archive);
    if (liveMissing === archiveMissing) return undefined;
    if (apply && archiveMissing) {
      await mkdir(join(archive, '..'), { recursive: true });
      await rename(directory, archive);
    }
    return archiveMissing ? { pendingRemoval: specId } : {};
  }

  const path = artifacts.path(reference);
  await assertProjectPath(root, path, 'file');
  const spec = metadata.spec as SpecSummary;
  if (event.type === 'spec.created') {
    const expected = renderInitialSpec(spec.acceptanceCriteria, spec.dependencies);
    if (await missing(path)) {
      if (apply) await artifacts.createSpecTemplate(deliveryId, specId, spec.acceptanceCriteria, spec.dependencies);
    } else if (await readFile(path, 'utf8') !== expected) return undefined;
    return {};
  }

  if (metadata.artifactHash === undefined) return {};
  const markdown = await readFile(path, 'utf8');
  if (sha256(markdown) === metadata.artifactHash) return {};
  if (sha256(markdown) !== metadata.previousArtifactHash) return undefined;
  const updated = specMarkdownWithMetadata(markdown, spec, {
    rewriteTitle: metadata.rewriteTitle === true, rewriteDependencies: metadata.rewriteDependencies === true,
  });
  if (sha256(updated) !== metadata.artifactHash) return undefined;
  if (apply) await replaceTextFile(path, updated);
  return {};
}
