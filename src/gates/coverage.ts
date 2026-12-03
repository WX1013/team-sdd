import { visibleMarkdown } from '../markdown/structure.js';

const markerPattern = /^[ \t]*-[ \t]+编号[ \t]*[:：][ \t]*(\S(?:[^\n]*?\S)?)[ \t]*$/gm;
const legacyIdentifierPattern = /\b(?:REQ|BR)-\d+\b/g;

function identifiers(markdown: string): string[] {
  const visible = visibleMarkdown(markdown);
  return [...new Set([
    ...[...visible.matchAll(markerPattern)].map((match) => match[1]!.trim()),
    ...(visible.match(legacyIdentifierPattern) ?? []),
  ])];
}

export function requirementIds(markdown: string): string[] {
  return identifiers(markdown);
}

export function coverageFindingIds(required: readonly string[], coveredText: string): string[] {
  const covered = new Set(identifiers(coveredText));
  return required.filter((id) => !covered.has(id));
}
