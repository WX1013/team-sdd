import { validateRequiredSections, type ArtifactStore } from '../artifacts/artifact-store.js';
import type { DeliveryMetadata, SpecId } from '../domain/types.js';
import type { GateFinding, GateResult } from './types.js';
import { coverageFindingIds, requirementIds } from './coverage.js';
import { independentReviewClause, independentReviewErrors } from '../runtime/review-policy.js';
import { findUnfilledTemplatePlaceholder } from '../skills/templates.js';

type SpecGateInput = { delivery: DeliveryMetadata; artifacts: ArtifactStore };
type PackGateInput = SpecGateInput & { specId: SpecId };
export type DeliveryCheckEvidence = {
  integration?: string[];
  regression?: string[];
  deliveryAcceptance?: string[];
};

const specSections = [
  'Goal', 'Requirement Sources', 'Scope', 'Out of Scope', 'Acceptance Criteria',
  'Dependencies', 'Constraints', 'Expected Impact',
] as const;

function finding(code: string, message: string, artifact: string, nextStep: string): GateFinding {
  return { code, message, artifact, nextStep };
}

function section(markdown: string, heading: string): string {
  const headings = [...markdown.matchAll(/^##\s+(.+)$/gm)];
  const index = headings.findIndex((match) => match[1]?.trim() === heading);
  if (index < 0) return '';
  const current = headings[index]!;
  const start = (current.index ?? 0) + current[0].length;
  const end = headings[index + 1]?.index ?? markdown.length;
  return markdown.slice(start, end);
}

export function extractSpecAcceptanceCriteria(markdown: string): string[] {
  return [...new Set(section(markdown, 'Acceptance Criteria').match(/\bAC-\d+\b/g) ?? [])];
}

function acceptanceCriteria(markdown: string): string[] {
  return extractSpecAcceptanceCriteria(markdown);
}

function dependencies(markdown: string): string[] {
  const value = section(markdown, 'Dependencies');
  if (/^\s*(none|n\/a|-)?\s*$/i.test(value)) return [];
  return [...new Set(value.match(/\bSP-[A-Za-z0-9][A-Za-z0-9_-]*\b/g) ?? [])];
}

function taskSubsectionBody(taskBody: string, heading: string): string | undefined {
  const headings = [...taskBody.matchAll(/^(#{1,4})\s+(.+)$/gm)];
  const index = headings.findIndex(
    (match) => match[1] === '####' && match[2]?.trim().toLowerCase() === heading.toLowerCase(),
  );
  if (index < 0) return undefined;
  const current = headings[index]!;
  const start = (current.index ?? 0) + current[0].length;
  const end = headings[index + 1]?.index ?? taskBody.length;
  return taskBody.slice(start, end);
}

function hasSubstantiveContent(markdown: string): boolean {
  const cleaned = markdown
    .replace(/<!--[\s\S]*?-->/g, '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .filter((line) => !/^[-*+]\s*(?:\[[ xX]\]\s*)?$/.test(line));
  return cleaned.length > 0;
}

type DeliveryCheckKey = 'integration' | 'regression' | 'deliveryAcceptance';
type CheckStatus = 'PASS' | 'FAIL';
type CheckOutcome = { passed: boolean; failed: boolean };

function deliveryResultMarkdown(markdown: string): string {
  let fence: string | undefined;
  let inComment = false;
  return markdown.split(/\r?\n/).map((line) => {
    if (fence) {
      const closing = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)?.[1];
      if (closing && closing[0] === fence[0] && closing.length >= fence.length) fence = undefined;
      return '';
    }
    if (!inComment) {
      const opening = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
      if (opening) {
        fence = opening;
        return '';
      }
    }
    if (!inComment && /^(?: {4}|\t)/.test(line)) return '';
    let visible = '';
    let offset = 0;
    while (offset < line.length) {
      if (inComment) {
        const end = line.indexOf('-->', offset);
        if (end === -1) break;
        inComment = false;
        offset = end + 3;
      } else {
        const start = line.indexOf('<!--', offset);
        if (start === -1) {
          visible += line.slice(offset);
          break;
        }
        visible += line.slice(offset, start);
        inComment = true;
        offset = start + 4;
      }
    }
    return visible;
  }).join('\n');
}

function deliverySectionBodies(markdown: string, key: DeliveryCheckKey): string[] {
  const headingPattern = key === 'deliveryAcceptance'
    ? /^Delivery\s+(?:Level\s+)?Acceptance\b/i
    : new RegExp(`^${key}\\b`, 'i');
  const headings = [...markdown.matchAll(/^##\s+(.+)$/gm)];
  const bodies: string[] = [];
  for (const [index, match] of headings.entries()) {
    const heading = match[1]?.trim() ?? '';
    if (!headingPattern.test(heading)) continue;
    const start = (match.index ?? 0) + match[0].length;
    const end = headings[index + 1]?.index ?? markdown.length;
    bodies.push(markdown.slice(start, end));
  }
  return bodies;
}

function officialStatusFromLine(
  line: string,
  key: DeliveryCheckKey,
  source: 'section' | 'legacy' | 'explicit',
): CheckStatus | undefined {
  const keyLabel = key === 'deliveryAcceptance'
    ? 'Delivery\\s+(?:Level\\s+)?Acceptance'
    : key === 'integration'
      ? '(?:Local\\s+)?Integration(?:\\s+Verification)?'
      : 'Regression(?:\\s+Verification)?';
  const separator = '(?:\\s*[:：]\\s*|\\s+)';
  const status = '(PASS|FAIL|FAILED|ERROR|BLOCKED)(?![A-Za-z0-9_-])';
  const label = source === 'legacy' ? keyLabel : `(?:${keyLabel}|Result)`;
  // Explicit per-key arguments can also start with a bare status or the legacy "acceptance PASS".
  const prefix = source === 'explicit'
    ? `(?:(?:${label}${key === 'deliveryAcceptance' ? '|Acceptance' : ''})${separator})?`
    : `${label}${separator}`;
  const match = line.match(new RegExp(`^\\s*(?:[-*+]\\s*)?(?:\\[[ xX]\\]\\s*)?${prefix}${status}`, 'i'));
  if (!match?.[1]) return undefined;
  return match[1].toUpperCase() === 'PASS' ? 'PASS' : 'FAIL';
}

function evaluateDeliveryResultLines(
  lines: readonly string[],
  key: DeliveryCheckKey,
  source: 'section' | 'legacy' | 'explicit',
): CheckOutcome {
  let hasPass = false;
  let hasFail = false;
  for (const line of lines) {
    const status = officialStatusFromLine(line, key, source);
    if (status === 'PASS') hasPass = true;
    else if (status === 'FAIL') hasFail = true;
  }
  return { passed: hasPass && !hasFail, failed: hasFail };
}

function evaluateDeliveryMarkdownEvidence(markdown: string, key: DeliveryCheckKey): CheckOutcome {
  const bodies = deliverySectionBodies(markdown, key);
  return bodies.length > 0
    ? evaluateDeliveryResultLines(bodies.flatMap((body) => body.split('\n')), key, 'section')
    : evaluateDeliveryResultLines(markdown.split('\n'), key, 'legacy');
}

function planTasks(markdown: string): Array<{ title: string; body: string }> {
  const matches = [...markdown.matchAll(/^###\s+Task\s+(.+)$/gm)];
  return matches.map((match, index) => {
    const start = (match.index ?? 0) + match[0].length;
    const end = matches[index + 1]?.index ?? markdown.length;
    return { title: match[1]?.trim() ?? '', body: markdown.slice(start, end) };
  });
}

export function findDependencyCycle(graph: ReadonlyMap<string, readonly string[]>): string[] | undefined {
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const trail: string[] = [];

  const visit = (node: string): string[] | undefined => {
    if (visiting.has(node)) return [...trail.slice(trail.indexOf(node)), node];
    if (visited.has(node)) return undefined;
    visiting.add(node);
    trail.push(node);
    for (const dependency of graph.get(node) ?? []) {
      const cycle = visit(dependency);
      if (cycle) return cycle;
    }
    trail.pop();
    visiting.delete(node);
    visited.add(node);
    return undefined;
  };

  for (const node of graph.keys()) {
    const cycle = visit(node);
    if (cycle) return cycle;
  }
  return undefined;
}

export async function evaluateSpecGate(input: SpecGateInput): Promise<GateResult> {
  const findings: GateFinding[] = [];
  let requirement = '';
  try {
    requirement = await input.artifacts.read({ deliveryId: input.delivery.id, kind: 'requirement' });
  } catch {
    // Requirement Gate reports its missing source artifact separately.
  }
  const sourceText: string[] = [];
  if (input.delivery.specs.length === 0) {
    findings.push(finding('SPEC_PACK_MISSING', 'At least one Spec Pack is required.', 'delivery.yaml', 'Create a Spec Pack with a spec.md artifact.'));
  }

  const ids = new Set<string>(input.delivery.specs.map(({ id }) => id));
  const graph = new Map<string, readonly string[]>();
  for (const spec of input.delivery.specs) {
    let markdown: string;
    try {
      markdown = await input.artifacts.read({ deliveryId: input.delivery.id, specId: spec.id, kind: 'spec' });
    } catch {
      findings.push(finding('SPEC_ARTIFACT_MISSING', `Spec artifact is missing for ${spec.id}.`, `${spec.id}/spec.md`, 'Create the required Spec Pack artifact.'));
      continue;
    }
    for (const issue of validateRequiredSections(markdown, specSections)) {
      findings.push(finding('SPEC_CONTENT_INVALID', `${spec.id}: ${issue}`, `${spec.id}/spec.md`, 'Complete the Spec Pack content contract.'));
    }
    if (spec.state !== 'DONE' && !section(markdown, 'Constraints').includes(independentReviewClause)) {
      findings.push(finding('SPEC_REVIEW_CONSTRAINT_MISSING', `${spec.id} must include the mandatory independent review clause in Constraints.`, `${spec.id}/spec.md`, 'Copy the canonical review clause from the Spec template and request a current Spec approval.'));
    }
    sourceText.push(section(markdown, 'Requirement Sources'));
    const deps = dependencies(markdown);
    for (const dependency of deps) {
      if (!ids.has(dependency)) {
        findings.push(finding('SPEC_DEPENDENCY_INVALID', `${spec.id} depends on unknown Spec Pack ${dependency}.`, `${spec.id}/spec.md`, 'Reference an existing Spec Pack or remove the dependency.'));
      }
    }
    graph.set(spec.id, deps);
  }

  for (const id of coverageFindingIds(requirementIds(requirement), sourceText.join('\n'))) {
    findings.push(finding(
      'SPEC_REQUIREMENT_COVERAGE_MISSING',
      `Spec Pack set does not cover Requirement identifier ${id}.`,
      'specs/',
      `Reference ${id} from at least one Spec Pack Requirement Sources section.`,
    ));
  }

  const cycle = findDependencyCycle(graph);
  if (cycle) {
    findings.push(finding('SPEC_DEPENDENCY_CYCLE', `Spec dependencies contain a cycle: ${cycle.join(' -> ')}.`, 'specs/', 'Remove one dependency from the cycle.'));
  }

  const approval = input.delivery.approvals.spec;
  let hasCurrentApproval = false;
  if (approval && findings.every(({ code }) => code !== 'SPEC_ARTIFACT_MISSING')) {
    hasCurrentApproval = approval.hash === await input.artifacts.hashSpecSet(input.delivery);
  }
  if (!hasCurrentApproval) {
    findings.push(finding('SPEC_APPROVAL_MISSING', 'Spec Pack set has no current human approval.', 'specs/', 'Request a human approval for the current Spec Pack set.'));
  }

  return findings.length === 0 ? { ok: true } : { ok: false, findings };
}

export async function evaluatePlanGate(input: PackGateInput): Promise<GateResult> {
  const sourceGate = await evaluateSpecGate(input);
  const findings: GateFinding[] = sourceGate.ok ? [] : [...sourceGate.findings];
  if (!input.delivery.execution) findings.push(finding('EXECUTION_CHOICE_MISSING', 'Select the Delivery execution method and implementation delegation before planning.', 'delivery.yaml', 'Ask the developer once, then use sdd execution select or sdd_select_execution.'));
  const specSummary = input.delivery.specs.find((candidate) => candidate.id === input.specId);
  let spec = '';
  let plan = '';
  try {
    spec = await input.artifacts.read({ deliveryId: input.delivery.id, specId: input.specId, kind: 'spec' });
  } catch {
    findings.push(finding('SPEC_ARTIFACT_MISSING', 'Spec artifact is missing.', `${input.specId}/spec.md`, 'Create spec.md before planning.'));
  }
  try {
    plan = await input.artifacts.read({ deliveryId: input.delivery.id, specId: input.specId, kind: 'plan' });
  } catch {
    findings.push(finding('PLAN_ARTIFACT_MISSING', 'Plan artifact is missing.', `${input.specId}/plan.md`, 'Create plan.md with test, implementation, and verification tasks.'));
  }
  if (plan) {
    for (const issue of validateRequiredSections(plan, [])) {
      findings.push(finding('PLAN_CONTENT_INVALID', issue, `${input.specId}/plan.md`, 'Remove the placeholder from the plan.'));
    }
    const templatePlaceholder = findUnfilledTemplatePlaceholder(plan);
    if (templatePlaceholder) {
      findings.push(finding('PLAN_CONTENT_INVALID', `Plan still contains unfilled template placeholder: ${templatePlaceholder}`, `${input.specId}/plan.md`, 'Replace all template placeholders with concrete test, implementation, and verification steps.'));
    }
    for (const criterion of acceptanceCriteria(spec)) {
      if (!new RegExp(`(?:Covers\\s+)?${criterion}\\b`, 'i').test(plan)) {
        findings.push(finding('PLAN_AC_UNCOVERED', `Plan does not cover ${criterion}.`, `${input.specId}/plan.md`, `Add a task and verification for ${criterion}.`));
      }
    }
    const tasks = planTasks(plan);
    if (tasks.length === 0) {
      findings.push(finding('PLAN_TASK_MISSING', 'Plan requires at least one ### Task section.', `${input.specId}/plan.md`, 'Add a Task with Test, Implementation, and Verification subsections.'));
    }
    for (const task of tasks) {
      for (const [heading, code] of [
        ['Test', 'PLAN_TASK_TEST_MISSING'],
        ['Implementation', 'PLAN_TASK_IMPLEMENTATION_MISSING'],
        ['Verification', 'PLAN_TASK_VERIFICATION_MISSING'],
      ] as const) {
        const body = taskSubsectionBody(task.body, heading);
        if (body === undefined || !hasSubstantiveContent(body)) {
          findings.push(finding(
            code,
            body === undefined
              ? `Plan task ${task.title} is missing its ${heading} subsection.`
              : `Plan task ${task.title} has an empty ${heading} subsection.`,
            `${input.specId}/plan.md`,
            `Add concrete ${heading} steps to Task ${task.title}.`,
          ));
        }
      }
    }
  }
  if (specSummary) {
    for (const dependency of dependencies(spec)) {
      const dependencySpec = input.delivery.specs.find((candidate) => candidate.id === dependency);
      if (!dependencySpec || dependencySpec.state !== 'DONE') {
        findings.push(finding('PLAN_DEPENDENCY_NOT_DONE', `Plan dependency ${dependency} is not DONE.`, `${input.specId}/plan.md`, `Complete dependency ${dependency} before submitting this plan.`));
      }
    }
  }
  return findings.length === 0 ? { ok: true } : { ok: false, findings };
}

export async function evaluateCheckGate(input: PackGateInput & { checkSnapshot?: string }): Promise<GateResult> {
  let check = '';
  try {
    check = input.checkSnapshot ?? await input.artifacts.read({ deliveryId: input.delivery.id, specId: input.specId, kind: 'check' });
  } catch {
    return { ok: false, findings: [finding('CHECK_ARTIFACT_MISSING', 'Check artifact is missing.', `${input.specId}/check.md`, 'Create check.md with fresh verification evidence.')] };
  }
  let spec = '';
  try {
    spec = await input.artifacts.read({ deliveryId: input.delivery.id, specId: input.specId, kind: 'spec' });
  } catch {
    return { ok: false, findings: [finding('SPEC_ARTIFACT_MISSING', 'Spec artifact is missing.', `${input.specId}/spec.md`, 'Create spec.md before submitting Check.')] };
  }
  const sourceGate = await evaluateSpecGate(input);
  const requiredEvidence = ['Tests PASS', 'Build PASS', 'Static Checks PASS'];
  const findings = requiredEvidence
    .filter((evidence) => !check.includes(evidence))
    .map((evidence) => finding('CHECK_EVIDENCE_MISSING', `Check is missing evidence: ${evidence}.`, `${input.specId}/check.md`, `Record fresh ${evidence} evidence.`));
  findings.push(...(sourceGate.ok ? [] : sourceGate.findings));
  if (!input.delivery.execution) findings.push(finding('EXECUTION_CHOICE_MISSING', 'This Delivery has no recorded execution choice.', 'delivery.yaml', 'Ask the developer and use sdd execution select before completing the Spec.'));
  for (const error of independentReviewErrors(check)) {
    findings.push(finding('CHECK_INDEPENDENT_REVIEW_MISSING', error, `${input.specId}/check.md`, 'Run one independent Spec review, resolve blocking findings and record its real host reference and reviewed version.'));
  }
  for (const criterion of acceptanceCriteria(spec)) {
    if (!new RegExp(`\\b${criterion}\\s+PASS\\b`, 'i').test(section(check, 'Acceptance Criteria'))) {
      findings.push(finding('CHECK_AC_UNCOVERED', `Check does not record ${criterion} PASS.`, `${input.specId}/check.md`, `Record fresh PASS evidence for ${criterion}.`));
    }
  }
  const review = section(check, 'Code Review');
  if (!/\bCritical Issues:\s*0\b/i.test(review) || !/\bImportant Issues:\s*0\b/i.test(review)) {
    findings.push(finding('CHECK_REVIEW_NOT_CLEAN', 'Check Code Review must record Critical Issues: 0 and Important Issues: 0.', `${input.specId}/check.md`, 'Resolve review findings and record zero Critical and Important issues.'));
  }
  const freshEvidence = section(check, 'Fresh Verification Evidence');
  if (!/\bCommand\s*:/i.test(freshEvidence) || !/\bOccurred At\s*:/i.test(freshEvidence) || !/\bResult\s*:\s*PASS\b/i.test(freshEvidence)) {
    findings.push(finding('CHECK_FRESH_EVIDENCE_MISSING', 'Check requires fresh verification evidence.', `${input.specId}/check.md`, 'Record command, time, and result in Fresh Verification Evidence.'));
  }
  return findings.length === 0 ? { ok: true } : { ok: false, findings };
}

export async function acceptedReviewFindings({ delivery, artifacts }: SpecGateInput): Promise<GateFinding[]> {
  const findings: GateFinding[] = [];
  for (const spec of delivery.specs) {
    // Pre-existing DONE Specs may not have an accepted-report marker.
    if (!spec.reviewCheckHash) continue;
    const reference = { deliveryId: delivery.id, specId: spec.id, kind: 'check' } as const;
    try {
      if (await artifacts.hasCurrentHash(reference, spec.reviewCheckHash)) continue;
      findings.push(finding('SPEC_REVIEW_RECORD_STALE', `${spec.id} review report changed after acceptance.`, `${spec.id}/check.md`, 'Restore the exact accepted review report.'));
    } catch {
      findings.push(finding('SPEC_REVIEW_RECORD_STALE', `${spec.id} accepted review report could not be read.`, `${spec.id}/check.md`, 'Restore the exact accepted review report.'));
    }
  }
  return findings;
}

export async function evaluateDeliveryCheckGate(input: SpecGateInput & { evidence?: DeliveryCheckEvidence }): Promise<GateResult> {
  const findings = await acceptedReviewFindings(input);
  let check = '';
  try {
    check = await input.artifacts.read({ deliveryId: input.delivery.id, kind: 'check' });
  } catch {
    findings.push(finding('DELIVERY_CHECK_ARTIFACT_MISSING', 'Delivery Check artifact is missing.', 'check.md', 'Create check.md with Delivery-level verification evidence.'));
  }

  if (input.delivery.specs.some((spec) => spec.state !== 'DONE')) {
    findings.push(finding('DELIVERY_SPECS_NOT_DONE', 'All Spec Packs must be DONE before Delivery Check.', 'delivery.yaml', 'Complete every Spec Pack before submitting Delivery Check.'));
  }
  const visibleCheck = deliveryResultMarkdown(check);
  if (!visibleCheck.includes('Requirement Coverage: 100%')) {
    findings.push(finding('DELIVERY_COVERAGE_MISSING', 'Delivery Check must record 100% Requirement Coverage.', 'check.md', 'Record Requirement Coverage: 100% after verification.'));
  }

  const evidence = input.evidence;
  for (const [key, code, label] of [
    ['integration', 'DELIVERY_INTEGRATION_EVIDENCE_MISSING', 'integration'],
    ['regression', 'DELIVERY_REGRESSION_EVIDENCE_MISSING', 'regression'],
    ['deliveryAcceptance', 'DELIVERY_ACCEPTANCE_EVIDENCE_MISSING', 'delivery acceptance'],
  ] as const) {
    const evidenceLines = (evidence?.[key] ?? []).flatMap((value) => deliveryResultMarkdown(value).split('\n'));
    const explicitEvidence = evaluateDeliveryResultLines(evidenceLines, key, 'explicit');
    const markdownEvidence = evaluateDeliveryMarkdownEvidence(visibleCheck, key);
    if (explicitEvidence.failed || markdownEvidence.failed || (!explicitEvidence.passed && !markdownEvidence.passed)) {
      findings.push(finding(code, `Delivery Check requires ${label} PASS evidence.`, 'check.md', `Provide ${label} verification evidence with PASS result.`));
    }
  }

  return findings.length === 0 ? { ok: true } : { ok: false, findings };
}
